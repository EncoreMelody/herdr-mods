# Plan: PowerMods Local Helper Daemon & Subprocess Reduction

Status: draft plan for review, no code yet. Date: 2026-12-20.

This plan complements — and does **not** replace —
[`docs/automations-daemon-plan.md`](automations-daemon-plan.md). The
automations daemon is a home-machine scheduler and resident-agent runner meant
to keep running while the Herdr desktop app is closed. This local helper daemon
is a lightweight, per-workstation HTTP/loopback sidecar owned by
`powermods-core` to eliminate high-frequency `CreateProcess` / `exec()` / `hc`
overhead on Windows (and macOS/Linux) **while the Herdr app is open**.

## Problem Statement

In the `main-dock` layout, roughly 24 mod blocks are mounted simultaneously. On
Windows, repeated `CreateProcess` calls (`node.exe -e`, `python.exe -c`,
`git.exe`, `pwsh.exe`, `herdr-core.exe`) are the primary source of CPU spikes
and UI/polling latency.

Measured/audited hotspots in the current repository:

| Mod | Files | Current behavior |
| --- | --- | --- |
| `agent-cards` | `agent-cards-app/mods/agent-cards/main.js` (L273–277), `context.js` (L978–1093) | Every **4s** while any agent is working, `syncContext()` spawns `hc(["get", addr, "--json"])`, `exec("node", ["-e", NODE_PROBE_SCRIPT, ...])`, and optionally `exec("python3" \| "python", ["-c", PY_AGY_SCRIPT, ...])`. **Bug found:** in `ContextTracker.terminalInfo()`, `hasSession = hit && this.resolved.has(candidate.address)` bypasses `INFO_TTL_MS` (20s) whenever an agent has no resolved session yet — causing `hc get <addr> --json` to fire every 4s even over SSH for remote agents (e.g., `dougc-bots/t12`). |
| `agent-resume` | `agent-resume-app/mods/agent-resume/main.js` (L36, L70, L169), `codex.js`, `headers.js` (L38) | `SCAN_MS = 3000` calls `matchCodex()` every **3s** when any Codex terminal is active, spawning `exec("node", ["-e", SCRIPT, ...])` for session headers and `hc` checks even when nothing changed. |
| `space-deck`, `agent-cards`, `git-client`, `spec-board`, `git-dash` | `space-deck/git.js` + `main.js` (10s), `agent-cards/repo.js` (30s), `git-client/history.js` (15s) | Independent sequential or periodic `git` subprocesses querying the same local repositories without shared caching or deduplication. |
| `agent-cards` | `agent-cards-app/mods/agent-cards/main.js` (L235–285) | 7 separate `cx.timer.every` loops (1.5s, 2s, 4s, 15s, 30s, 30s, 60s), including `syncSounds` running every 1.5s without checking `window()?.visible`. |
| `repo-launcher`, `git-dash`, `skill-bundles` | various | Scanning directories outside `$HOME` (e.g., `D:\Projetos`) must spawn `sh`/`pwsh` because Herdr's `fs.readdir` is restricted to `$HOME`. |

## Goals & Non-Goals

### Goals

- Eliminate near-100% of periodic local `node -e`, `python -c`, `pwsh`, and
  redundant `git` subprocess spawns while `powermods-core` is running.
- Fix the `hc get` TTL bypass / retry storm on unresolved and remote agents.
- Keep 100% transparent fallback to existing `exec()` paths when the daemon is
  unavailable, disabled, running without `powermods-core`, or targeting remote
  machines (`on != null`).
- Zero external npm dependencies (fits the existing file-copy install model).
- Zero orphan/zombie processes on Herdr quit, layout switch, or crash.

### Non-Goals

- Replacing `herdr-core` (`hc`) or duplicating terminal management.
- Running automations when the Herdr app is closed (covered by
  `docs/automations-daemon-plan.md`).
- Deploying a helper daemon onto remote SSH hosts in Phase 1.

## Architectural Decisions

| Topic | Decision |
| --- | --- |
| Runtime | Pure Node.js ESM (`powermods-core-app/mods/powermods-core/daemon-server.mjs`), zero dependencies, targeting Node 22.5+ (`node:http`, `node:fs`, `node:crypto`, `node:child_process`, `node:sqlite`). Keeps `SETUP-PROMPT.md` file-copy installs working across Windows, macOS, and Linux. |
| Transport | Local HTTP over loopback (`127.0.0.1:0`, ephemeral port) consumed via Herdr's built-in `fetch()` (< 1 ms latency, zero subprocesses). |
| Discovery & Auth | Atomic discovery file at `~/.config/herdr-app/data/powermods-core/daemon.json` (`{ pid, port, token, version, startedAt }`, owner-only permissions on Unix). Every request requires `X-PowerMods-Token: <32-byte-hex>`. Server binds strictly to `127.0.0.1` and rejects non-loopback or missing/invalid-token requests with `401`. |
| Startup | Guarded by `if (checking()) return;`. One-time detached spawn via `exec("node", ["-e", "...spawn(process.execPath, [serverPath, dataDir], { detached: true, stdio: 'ignore', windowsHide: true }).unref()"])` (~50 ms, no console window flash on Windows). |
| Lifecycle & Zombie Prevention | `powermods-core` sends `POST /heartbeat` every 20s while its status block is alive. Server runs a **90s idle watchdog**: if no heartbeat or API request arrives, it closes watchers and calls `process.exit(0)`. On `PowerModsCore.close()`, it sends a bounded, best-effort `POST /shutdown` (never stalling Herdr's 250 ms close budget). If `daemon.json` reports a mismatched `DAEMON_VERSION`, the controller shuts down the old daemon and launches the new one. |
| In-App API | Bump `VERSION` in `powermods-core-app/mods/powermods-core/api.js` from `2` to `3` (backward-compatible with v1/v2 callers). Expose `globalThis.powermods.daemon`. Add `maybeDaemon()` to `powermods-core-app/client/core.js` and add `agent-cards-app`, `agent-resume-app`, and `space-deck-app` to `tools/sync-core-client.mjs`. |
| Opt-out Setting | Add `powermods-core.daemon` boolean setting (default `true`) in `powermods-core-app/mods/powermods-core/kit.json` so users can disable it in PowerMods → Settings. |
| Fallback Rule | Every consumer checks `const d = maybeDaemon();` and calls the daemon only for local targets (`!machine` / `on == null`). On `null`, network error, timeout, or non-200 response, it transparently falls back to its existing `exec()` code path. |

## HTTP Endpoints & Caching Design

All endpoints require `X-PowerMods-Token` (except none — even `/health` requires
the token read from `daemon.json`).

### Control & Observability

- `GET /health`
- `POST /heartbeat`
- `POST /shutdown`

`/health` and `/heartbeat` return:

```json
{
  "ok": true,
  "version": 1,
  "pid": 12345,
  "uptimeMs": 60420,
  "stats": {
    "requests": 142,
    "cacheHits": 118,
    "watchers": 4,
    "gitRuns": 6,
    "probeRuns": 18
  }
}
```

### `POST /context/probe`

Ports `NODE_PROBE_SCRIPT` (Claude `.jsonl`, Codex `.jsonl`, Antigravity
`conversations/*.db` via `node:sqlite`) into the persistent daemon:

- Per-file stat cache keyed by `(filePath, mtimeMs, size)` so unchanged session
  logs return from memory without re-reading disk.
- In-memory cache of immutable Codex rollout first-line headers.
- Lightweight `fs.watch` on session root directories to invalidate directory
  listings when new session files appear.
- Returns `{ version, claude, codex, agy, headers, needsPythonAgy }`.
  `needsPythonAgy` is populated only when the installed Node runtime lacks
  `node:sqlite`.

### `POST /codex/sessions`

- Watches `~/.codex/sessions/YYYY/MM/DD` (today + yesterday).
- Caches parsed first-line `session_meta` headers in memory.
- Increments a monotonic integer `version` only when a rollout file is added or
  removed/changed.
- Returns `{ version, sessions }` so `agent-resume` can skip matching work when
  `version` has not changed.

### `POST /git/repo-info`, `POST /git/status`, `POST /git/batch`

- `repo-info` (`top`, `common`, `name`, `linked`): cached permanently per folder,
  invalidated only if the folder disappears or its `.git` entry changes.
- `status` (`git --no-optional-locks -c core.fsmonitor=false status --porcelain=v2 --branch`):
  - Short TTL cache (e.g., 5s) shared across all mods.
  - **In-flight deduplication**: concurrent requests for the same repo share a
    single `git` invocation.
  - Lightweight `fs.watch` on `.git/HEAD`, `.git/index`, and `.git/refs` (never
    recursive over the working tree).
- `batch`: accepts a list of local `cwd` paths and returns a map of statuses in
  one `fetch()` round-trip (used by `space-deck`).

### Phase 3 (Optional / Follow-Up)

- `POST /fs/scan-repos`: scans configured root folders outside `$HOME` (e.g.,
  `D:\Projetos`) without spawning `sh`/`pwsh` (for `repo-launcher`, `git-dash`,
  and `skill-bundles`).
- Wire `git-client` read-only status polls through `/git/status` (keeping
  `exec("git")` for write operations like stage, commit, checkout, and rebase).

## Complementary Mod Optimizations (Required Alongside the Daemon)

The daemon removes local `node -e`, `python -c`, and redundant `git` spawns,
but three issues inside the mods must be fixed in the same effort:

1. **`agent-cards-app/mods/agent-cards/context.js`**
   - Fix the `terminalInfo()` TTL bypass: respect `INFO_TTL_MS` even when
     `!this.resolved.has(candidate.address)` unless `candidate.turn` changed.
   - Add progressive backoff (e.g., 20s → 60s) on unresolved, failed, or remote
     `hc get` lookups.
   - Reuse fields already present in `terminals()` (`cwd`, `labels`, `pid`,
     `created_ms`), calling `hc get` only when `foreground` data is actually
     needed.

2. **`agent-cards-app/mods/agent-cards/main.js`**
   - Consolidate redundant `cx.timer.every` loops where practical.
   - Guard `syncSounds` with `window()?.visible !== false` (or react to the
     shared style key changing in `render` / on demand) instead of running an
     unconditional 1.5s timer.

3. **`agent-resume-app/mods/agent-resume/main.js` & `resume.js`**
   - Compute a lightweight signature of live `terminals()`, `agents()`, and the
     daemon's `codexVersion` at the start of `scan()`; return immediately
     without calling `cx.spawn` when nothing changed.
   - Only run `matchCodex()` when a Codex terminal has no `resume.session` or
     when `codexVersion` advanced.
   - In `refreshPid()`, compare `String(t.pid) === t.labels?.["resume.pid"]` from
     `terminals()` before spawning `hc get`.

4. **`space-deck-app/mods/space-deck/git.js`**
   - Batch all due local folders into a single `daemon.gitBatch(localCwds)` call
     per refresh cycle.
   - Keep the existing sequential `exec("git")` queue only for remote spaces
     (`on !== null`) or offline fallback.

## Phased Delivery Plan

### Phase 0 — Prerequisite Smoke Tests (Before Coding)

1. Confirm `fetch("http://127.0.0.1:<port>/health", { method: "POST", headers: { "X-PowerMods-Token": ... } })`
   is allowed inside a live Herdr window (verify `gpui-shell` network policy
   does not block plain HTTP loopback).
2. Confirm detached Node spawn with `windowsHide: true` via Herdr `exec()` on
   Windows returns quickly (~50 ms) with no visible console flash.
3. Confirm `node:sqlite` is available and can open Antigravity
   `conversations/*.db` in read-only URI mode under the installed Node version
   (local environment verified on Node `v26.13.1`).

If loopback `fetch()` is blocked by Herdr's policy, stop and re-evaluate the
transport before modifying consumer mods.

### Phase 1 — Daemon & Core Integration

- New: `powermods-core-app/mods/powermods-core/daemon-server.mjs`
- New: `powermods-core-app/mods/powermods-core/daemon.js`
- Edit: `powermods-core-app/mods/powermods-core/api.js` (bump `VERSION` `2` → `3`, expose `daemon`)
- Edit: `powermods-core-app/mods/powermods-core/main.js` (start daemon, heartbeat loop, bounded shutdown in `close()`, tooltip stats)
- Edit: `powermods-core-app/mods/powermods-core/kit.json` (add `powermods-core.daemon` bool setting, default `true`)
- Edit: `powermods-core-app/client/core.js` (add `maybeDaemon()`)
- Edit: `tools/sync-core-client.mjs` (add `agent-cards-app`, `agent-resume-app`, `space-deck-app`)
- New: `powermods-core-app/tests/daemon.test.mjs`

### Phase 2 — Migrate Top 3 Subprocess Generators

- `agent-cards-app`: use `daemon.contextProbe` & `daemon.gitRepoInfo`, fix
  `terminalInfo()` TTL/backoff, clean up `syncSounds` timer.
- `agent-resume-app`: use `daemon.codexSessions`, add `scan()` signature
  short-circuit, avoid redundant `hc get` in `refreshPid()`.
- `space-deck-app`: batch local folders via `daemon.gitBatch`, keep `exec` for
  remote spaces and fallback.
- Add/update unit tests for `agent-cards` (especially `terminalInfo()` TTL and
  backoff behavior) and `agent-resume`.

### Phase 3 — Optional Follow-Up

- Wire `git-client` read-only status polls to `/git/status`.
- Add `POST /fs/scan-repos` and migrate `repo-launcher`, `git-dash`, and
  `skill-bundles` off `sh`/`pwsh` directory scans.

### Phase 4 — Verification & Kit Release Hygiene

1. **Automated tests:**
   - `powermods-core-app/tests/daemon.test.mjs`: spawns `daemon-server.mjs` on an
     ephemeral port; verifies `401` on missing/invalid token, `/health`,
     `/codex/sessions` cache + `version` bump, `/context/probe` with mock
     Claude/Codex JSONL + mtime cache, `/git/status` & `/git/batch`
     in-flight deduplication, and idle watchdog shutdown.
   - Run `node --test` across all touched mods and `node tools/sync-core-client.mjs --check`.
2. **Local install & runtime validation:**
   - Copy updated mods to `~/.config/herdr-app/mods/` (writing `mod.json`
     before `main.js` if adding any new mod folder).
   - Run `herdr-app check` on each installed mod (`powermods-core`,
     `agent-cards`, `agent-resume`, `space-deck`).
   - Confirm `daemon.json` exists and only one daemon `node.exe` process runs.
   - Sample subprocess creation (`node`, `git`, `hc`, `pwsh`) over 60 seconds
     with active agents before vs. after; verify near-100% reduction for local
     agents and repositories.
   - Quit `herdr-app` (and also test toggling `powermods-core.daemon` off) and
     confirm the daemon exits cleanly without leaving an orphan process.
3. **Repository housekeeping (per `AGENTS.md`):**
   - Update `powermods-core-app/README.md` and `DESIGN.md`.
   - Bump `SETUP-PROMPT.md` (`229` → `230`) and create `whats-new/230.md`.
   - Update `~/.config/herdr-app/data/herdr-mods-setup.json` using
     `node tools/record-hashes.mjs`.

## Risks, Limits & Pitfalls

- **`capabilities.network` blocking loopback HTTP:** must be verified first in
  Phase 0.
- **`fs.watch` quirks on Windows and Linux:** duplicate events, `EMFILE`, and
  deleted directories. Mitigate with debouncing, error handlers, and safe
  fallback to `stat`/`readdir`.
- **`git.exe` is still spawned by the daemon on cache misses/invalidations:**
  keep `--no-optional-locks` and `-c core.fsmonitor=false` so status reads never
  mutate `.git`.
- **Multiple Herdr windows or layout reloads:** discovery through `daemon.json`
  must be checked before spawning so multiple `powermods-core` copies attach to
  the single running daemon instead of spawning duplicates.
- **`herdr-app check` executes `init()` for real:** `daemon.js` must guard all
  spawns, heartbeats, and file writes with `if (checking()) return;`.
- **Single-mod installs / layouts without `powermods-core`:** consumer mods must
  continue working via `maybeDaemon()` fallback to `exec()`.
- **Remote machines (`on != null`):** remain on `exec`/`hc`, which is why the
  `terminalInfo()` backoff fix is mandatory alongside the daemon.

## Open Questions for Reviewers

1. Should **Phase 3** (`git-client`, `repo-launcher`, `git-dash`,
   `skill-bundles`) be included in the initial delivery or kept in a separate
   follow-up commit/PR?
2. Should the daemon expose a lightweight SSE / long-poll change stream, or is
   versioned polling via `fetch()` simpler and safer with Herdr's `cx`
   lifecycle?
3. Should the `powermods-core` status bar item display a small indicator when
   the daemon is active vs. fallen back to `exec`, or keep that detail in the
   tooltip only to avoid visual clutter?
4. Should `daemon-server.mjs` live inside
   `powermods-core-app/mods/powermods-core/` (so it travels automatically with
   the mod folder copy in `SETUP-PROMPT.md`) or in a sibling `daemon/` folder
   like `docs/automations-daemon-plan.md`? *(Current recommendation: inside
   `mods/powermods-core/` so no extra install step is needed.)*
