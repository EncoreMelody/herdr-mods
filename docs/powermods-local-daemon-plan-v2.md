# PowerMods local helper daemon and subprocess reduction (v2)

Draft for review · 2026-12-20 · Based on the [original plan](powermods-local-daemon-plan.md)

PowerMods Core will share a local Node.js process across Herdr windows to
collect agent context and reuse repository reads. Its lifetime follows the
open desktop app. The [automations daemon](automations-daemon-plan.md) owns
scheduling and resident agents that run while Herdr is closed.

**First delivery decision.** Measure process creation, fix the independent
`hc get` retry bug, then measure again. The first daemon consumer is
`agent-cards`. Add Git and Codex integrations only where the measurements
justify them. Keep the existing execution paths for standalone installs,
remote machines and local failures.

## What the current code does

These observations come from source review. CPU cost, latency, process counts
and the expected savings still need a runtime baseline.

| Consumer | Current behavior | Implication |
| --- | --- | --- |
| [Agent Cards context](../agent-cards-app/mods/agent-cards/context.js#L978) | While agents work, the [4-second timer](../agent-cards-app/mods/agent-cards/main.js#L273) can run one Node probe per selected machine, with a Python fallback for Antigravity. An unresolved session bypasses the 20-second terminal info cache. Failed lookups do not advance the retry time. | Fix retries locally and remotely. Move the local probe into the helper first. |
| [Agent Resume](../agent-resume-app/mods/agent-resume/main.js#L81) | Every 3 seconds the mod evaluates pending actions. For active Codex terminals it lists two days of sessions. [Header reads](../agent-resume-app/mods/agent-resume/codex.js#L59) already skip cached files. [Node runs](../agent-resume-app/mods/agent-resume/headers.js#L28) only for new or incomplete batches. | Measure directory and matching costs separately from process starts. Preserve time-based actions. |
| [Space Deck](../space-deck-app/mods/space-deck/git.js#L40) | The 10-second scheduler checks which folders are due. The [refresh setting](../space-deck-app/mods/space-deck/store.js#L78) defaults to 30 seconds. Agent transitions can request an earlier read. | A 5-second cache only helps overlapping reads. A batch still needs Git for each distinct uncached worktree. |
| [Agent Cards repositories](../agent-cards-app/mods/agent-cards/repo.js#L40) | Repository discovery runs for new folders, branch changes and eligible retries. | Count real Git calls before migrating discovery. |
| [Agent Cards sounds](../agent-cards-app/mods/agent-cards/sounds.js#L31) | The 1.5-second timer checks a signature and returns early when unchanged. The hub can change the style while cards are hidden. | Keep hidden sound synchronization and cleanup when the mod is disabled. |

## Phase 0 — Baseline and feasibility

Use the same layout, repositories, agent counts, foreground state and workload
for every comparison. Record OS, Node version, enabled mods and refresh
settings. Capture startup separately, then run three 60-second samples per
scenario after warm-up. Include the daemon's descendants in process counts.

1. Record idle, one working local agent, multiple agents in one folder, an
   unresolved remote agent, and multiple spaces including linked worktrees.
2. Count starts by executable, command family, machine and consumer. Record
   CPU time, peak helper memory, p95 time to show updated context and Git
   status, errors and fallback counts. Keep prompts, tokens and complete
   command lines out of the report.
3. Compare the original build, the retry fix alone and each subsequent
   integration. Report absolute counts when the baseline is zero. Record
   measurements in the implementation PR.

| Process or operation | Proposed acceptance target for the measured workload |
| --- | --- |
| Local Node context probe | Zero periodic `node -e` context probes after startup while the daemon is healthy. Count the launcher separately. |
| Local Python | Zero Antigravity Python probes when the supported SQLite reader works. Report compatibility fallback separately. |
| `hc get` | One initial lookup per terminal and at most one attempt per eligible retry interval for an unchanged turn. Count remote requests separately. |
| Git | One status invocation per simultaneous group of equivalent requests per worktree. Report actual starts, cache hits and peak concurrency. |
| PowerShell and shell scans | Track separately. No reduction target until the follow-up migration. |
| User-visible results | Preserve session identity, resume behavior and Git results. Investigate any p95 regression before expanding rollout. |

### Smoke tests in a live Herdr window

- Use a disposable loopback fixture to verify authenticated `GET /health` and
  JSON `POST /heartbeat` with the custom token header. Check response parsing,
  connection refusal, a stalled response and a late response.
- The installed `ShellFetchOptions` lists method, headers and body. Verify a
  timer-based deadline in Herdr. A timed-out caller may leave an HTTP request
  running. Demonstrate bounded outstanding requests and responsive close.
- Verify that a one-time `exec("node", ["-e", ...])` launcher can spawn
  `process.execPath` with the absolute server path and data directory as
  separate arguments, using `detached: true`, `stdio: "ignore"`,
  `windowsHide: true` and `.unref()`. Measure latency and check for a console
  flash on Windows.
- Treat Node 22.5+ as the candidate baseline. Test the minimum version and the
  installed version. Feature-detect `node:sqlite` and verify a read-only
  Antigravity query on a fixture. Test the missing-module path too.

If loopback, detached startup or bounded failure handling fails, pause the
daemon integration. Phase 1 can ship independently.

## Phase 1 — Bound terminal lookups

In [ContextTracker](../agent-cards-app/mods/agent-cards/context.js#L968),
track the last successful info separately from the last attempt, turn,
failure count and next eligible attempt per terminal.

- Honor `INFO_TTL_MS` even before a session resolves. After an unresolved or
  failed attempt, retry after 20, 40 and then at most 60 seconds. Apply this to
  remote lookups too. A changed turn permits an immediate refresh. Reset
  backoff on resolution and discard state when the terminal disappears.
- Reuse current `terminals()` fields for cwd, labels, PID and creation time
  when available. Request missing foreground details only when needed.
  Do not reuse a previous process's session after a terminal identity change.
- Continue probing session files while terminal metadata is cached. Preserve
  idle Codex peers needed to disambiguate active terminals in the same folder.

Test with a fake clock, including the first failed lookup with no cached
value, repeated 4-second ticks, a new turn, recovery and terminal removal.
Repeat the baseline before starting Phase 2.

## Phase 2 — Core and local HTTP service

### Packaging and API

- Place `daemon-server.mjs` and the Herdr controller `daemon.js` inside
  [the Core mod](../powermods-core-app/mods/powermods-core/). Use Node ESM
  and built-ins only. The normal folder copy installs the server.
- Raise [the Core API](../powermods-core-app/mods/powermods-core/api.js)
  from version 2 to 3. Preserve v1/v2 services. Keep the daemon protocol
  version independent. Expose `globalThis.powermods.daemon` and a nonthrowing
  `maybeDaemon()` in [the client](../powermods-core-app/client/core.js).
  Older or unavailable cores return `null` through this accessor.
- Add consumers to [sync-core-client.mjs](../tools/sync-core-client.mjs)
  as they migrate. Regenerate all copies whenever the shared client changes.
- Add the live boolean setting `powermods-core.daemon` to `kit.json`, enabled
  by default after the feasibility checks pass. Show state, PID, cache hits
  and fallback counts in the existing tooltip. Keep the status bar unchanged.

### Startup, ownership and shutdown

1. Only a [status block](../powermods-core-app/mods/powermods-core/main.js#L56)
   owns a client lease. Dialogs may register the API without starting or
   stopping the service. Under `checking()`, skip discovery writes, locks,
   launches, network calls and timers.
2. Bind to `127.0.0.1:0`. Require a random 32-byte hex token in
   `X-PowerMods-Token` on every endpoint including health. Reject invalid
   credentials with 401. Restrict methods, paths, body sizes and batch sizes.
   Accept typed operations only. Never accept arbitrary shell commands.
3. Publish `{ pid, port, token, version, startedAt, instanceId }` atomically
   under `~/.config/herdr-app/data/powermods-core/daemon.json` after binding.
   Restrict discovery and lock files to the current user. Never log the token.
4. Check authenticated health before launching. Competing server candidates
   must acquire an exclusive startup lock before binding or publishing.
   Recheck discovery under the lock. Losers exit and controllers attach to
   the winner. Record lock ownership and recover abandoned locks only after
   verifying the owner has exited. Bound startup retries. A slow health
   response alone cannot authorize replacement.
5. Each status copy registers its unique `clientId` immediately and renews
   every 20 seconds. Leases expire 90 seconds after the last heartbeat.
   Ordinary API traffic cannot extend a lease. A new server with no initial
   heartbeat also exits within 90 seconds.
6. On close or opt-out, stop renewal and release only that copy's lease.
   Keep close within Herdr's 250 ms budget. The server exits after the last
   release or expiry. Stop accepting work, close watchers, terminate owned
   child processes and remove discovery only if `instanceId` still matches.
   After an app crash, verify exit within 90 seconds of the last heartbeat.
7. On protocol mismatch, request retirement of the old generation. Do not
   terminate a server with active clients. Fall back while incompatible
   clients remain. Rediscover after restart, invalidate cached versions and
   re-register surviving clients. Re-enabling the setting triggers discovery.

### Control routes and failure handling

| Route | Contract |
| --- | --- |
| `GET /health` | Return `ok`, protocol `version`, `instanceId`, PID, uptime and aggregate statistics for requests, cache hits, watchers, leases, Git runs and probes. |
| `POST /heartbeat` | Register or renew one `clientId` and return health data. |
| `POST /release` | Idempotently remove one lease for the expected instance. |
| `POST /shutdown` | Request retirement of the expected instance. Refuse immediate shutdown while leases remain. |

Route only local work through the helper. Remote targets keep their existing
`on` and `hc` behavior. When disabled, absent, incompatible or unhealthy,
use the current consumer path. Treat malformed replies, non-200 responses
and deadline expiry as failures. Keep valid empty results distinct from errors.

Start with a 2-second read deadline and tune it from the baseline. Coalesce
equivalent requests, cap outstanding calls including timed-out requests and
discard late results. After three consecutive transport failures, bypass the
helper for 30 seconds, then allow one health check before resuming. Reserve
capacity for control traffic. Limit server work independently so a timed-out
request cannot leave an unbounded queue. Count fallbacks in the controller
even when the server is unreachable.

## Phase 3 — Agent Cards context

`daemon.contextProbe` calls `POST /context/probe` with one local group of
probe items. Preserve the current matching inputs and return
`{ version, claude, codex, agy, headers, needsPythonAgy }`. Keep the existing
parser and metric updates in the mod. Compare both paths on identical fixtures.

- Cache JSONL reads by path, modification time and size. Cache successfully
  parsed Codex headers. Retry incomplete records. Invalidate on replacement,
  truncation and removal. Query SQLite read-only and preserve the Python
  fallback for unsupported runtimes.
- Keep blocking probe work off the HTTP event loop. In particular, replace
  synchronous macOS `lsof` calls with bounded asynchronous work. Verify that
  health and lease renewal still work during a slow probe.
- Bound caches and watchers across all endpoints. Start with 2,000 file
  entries, 128 watchers and 15 minutes of inactivity before eviction. Close
  evicted watchers. Debounce events and reconcile with `stat` or `readdir`
  after missing events, directory deletion or watcher errors.

Test Claude, Codex and Antigravity fixtures, two terminals in one folder,
session changes after `/clear` or `/new`, missing SQLite and remote bypass.

## Phase 4 — Git reads

| Endpoint | Behavior |
| --- | --- |
| `POST /git/repo-info` | Resolve a local cwd to `{ top, common, name, linked }`. Revalidate on folder or Git metadata changes and expire idle entries. |
| `POST /git/status` | Run `git --no-optional-locks -c core.fsmonitor=false status --porcelain=v2 --branch`. Share in-flight reads and cache results for up to 5 seconds. |
| `POST /git/batch` | Accept local folders and return a result per original cwd, including repository metadata and status, no repository, or a per-folder error. |

Key status by canonical worktree root and equivalent options. Two linked
worktrees can share a common Git directory and have distinct branches and
changes. Watch the resolved worktree Git directory for HEAD and index changes
and the common directory for refs. Keep TTL expiry for working tree edits.
Limit Git concurrency to two processes across all routes.

Batch due local folders in Space Deck. Explicit `soon()` requests bypass
cached status and queue a fresh read if one was already running. Keep the
last good status on transient errors. Clear it on a confirmed non-repository.
Retry only failed entries through the existing queue. Preserve sequential
remote reads. Migrate Agent Cards discovery if the baseline shows overlap.

Test simultaneous requests from subfolders, linked worktrees with different
changes, partial batch failure, forced refresh and the concurrency cap.

## Phase 5 — Agent Resume

Use versioned polling through `POST /codex/sessions`. Watch today and
yesterday under `~/.codex/sessions/YYYY/MM/DD`. Reconcile at midnight and
when a missing directory appears. Return `{ instanceId, version, sessions }`
with the existing interactive-session filters and newest-first ordering.
Advance the version only when membership or matching metadata changes.
Appending conversation content alone leaves it unchanged.

Keep the [three-second state evaluation](../agent-resume-app/mods/agent-resume/main.js#L81).
Check exit, hook grace, resume settling, label cleanup, settings and retries
even when terminal data is unchanged. Compare a known live PID with
`resume.pid` before a redundant refresh. Preserve the final live validation
before sending a resume command.

Poll independently of the terminal signature while Codex terminals are active.
Skip matching only if the daemon instance, session version, terminal inputs
and claimed sessions are unchanged and no retry is pending. Without the helper,
continue local scans so `/new` remains detectable. Skip `cx.spawn` only when
no async work is due.

Test unchanged terminals across `EXIT_MS`, `NO_HOOK_MS` and `settleMs`,
incomplete headers, late labels, midnight rollover, session changes and a
daemon restart that returns the same numeric version.

## Phase 6 — Separate follow-up

Use measured costs to decide whether to migrate Git Client read-only polls
and add `POST /fs/scan-repos` for configured local roots used by Repo
Launcher, Git Dash and Skill Bundles. Keep Git writes in their owning mods.
Exclude remote daemon deployment, terminal management and SSE from this plan.

## Verification and release checklist

Apply this checklist to each independently shipped mod change.

- [ ] Add `powermods-core-app/tests/daemon.test.mjs` for authentication,
      concurrent startup, stale locks, independent releases, last-client crash,
      version mismatch, hung requests, recovery, live opt-out and re-enable.
      Confirm one serving process and no leftover children or watchers.
- [ ] Run `node --test` for affected suites, regenerate client copies with
      `node tools/sync-core-client.mjs` when needed and run its `--check`.
- [ ] Copy all changed mods, including changed client copies, to
      `~/.config/herdr-app/mods/`. Run `herdr-app check` on installed copies.
      Verify that checks never launch the daemon.
- [ ] Exercise multiple windows, layout reload, dialog close, missing Node,
      disabled Core, remote agents and daemon failure in the live app. Repeat
      Phase 0 measurements and report remaining subprocesses by family.
- [ ] Update Core README, design documentation, kit descriptions and
      [setup instructions](../SETUP-PROMPT.md#L122). Disclose the local Node
      process, loopback traffic, discovery file, data access and opt-out.
- [ ] Increment the current setup version once per release commit and add
      the matching English `whats-new/<N>.md`. After pushing, record the
      version, commit, date and changed mod hashes from
      `node tools/record-hashes.mjs` in the installed setup record.

For rollback, disable `powermods-core.daemon` and confirm all consumers use
their existing paths. Keep the independent terminal retry fix enabled.
