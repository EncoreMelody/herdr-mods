# PowerMods local helper daemon and subprocess reduction (v3)

Draft for review · 2026-12-20 · Replaces [v2](powermods-local-daemon-plan-v2.md)
and the [original plan](powermods-local-daemon-plan.md). This file stands
alone: you do not need the older versions to read it.

PowerMods Core can share one local Node.js process across Herdr windows to
collect agent context. Its lifetime follows the open desktop app. The
[automations daemon](automations-daemon-plan.md) owns scheduling and resident
agents that run while Herdr is closed.

**Delivery decision.**

1. Measure process creation (Phase 0).
2. Fix the two lookup loops in the mods. They do not need the helper
   (Phase 1).
3. Measure again. Build the helper only if the numbers still justify it.
4. The first and only planned consumer is the context probe of `agent-cards`.
   Git and Codex integrations have a gate each. By the code, they save few or
   no process starts.

Every consumer keeps its existing path for standalone installs, remote
machines and local failures.

## What the current code does

These observations come from source review. Process counts, CPU cost and the
expected savings still need the Phase 0 baseline.

| Consumer | Current behavior | Implication |
| --- | --- | --- |
| [Agent Cards context](../agent-cards-app/mods/agent-cards/context.js#L978) | While an agent works, the [4-second timer](../agent-cards-app/mods/agent-cards/main.js#L273) runs one `node -e` probe per selected machine, with a Python fallback for Antigravity. An unresolved session bypasses the 20-second terminal info cache, so `hc get` runs on every tick. A failed lookup does not advance the retry time. | The one confirmed periodic process source. Fix the lookups in Phase 1. Move the local probe into the helper in Phase 3. |
| [Agent Resume resume lookups](../agent-resume-app/mods/agent-resume/main.js#L117) | Every 3 seconds, each labeled terminal without an agent goes to `toResume` when auto resume applies. [`tryResume`](../agent-resume-app/mods/agent-resume/main.js#L223) calls [`inspect`](../agent-resume-app/mods/agent-resume/resume.js#L85) (`hc get`) before it tests the state. A terminal in the state `failed` or `stopped` never leaves this path. | One `hc get` per such terminal every 3 seconds, by the code. Not measured. Fix in Phase 1. |
| [Agent Resume Codex sessions](../agent-resume-app/mods/agent-resume/main.js#L168) | For active Codex terminals the mod lists two days of sessions with `fs.readdir`. [Header reads](../agent-resume-app/mods/agent-resume/codex.js#L61) skip cached files. [Node runs](../agent-resume-app/mods/agent-resume/headers.js#L28) only for new or incomplete files. | No periodic process in the steady state. A file whose first line never parses is read again on every scan. |
| [Space Deck](../space-deck-app/mods/space-deck/git.js#L40) | The 10-second scheduler checks which folders are due. The [refresh setting](../space-deck-app/mods/space-deck/store.js#L78) defaults to 30 seconds. An agent transition can ask for an earlier read. One `git` runs at a time. | A 5-second cache helps only reads that overlap. The helper still runs Git for each uncached worktree. |
| [Agent Cards repositories](../agent-cards-app/mods/agent-cards/repo.js#L40) | Repository discovery runs for a new folder, a branch change and a retry after a failure. | No periodic process in the steady state. |
| [Agent Cards sounds](../agent-cards-app/mods/agent-cards/sounds.js#L31) | The 1.5-second timer compares a signature and returns when it did not change. It starts no process. The hub can change the style while the cards are hidden. | Leave as it is. |

## Goals and limits

- Remove the periodic local `node -e` and Python context probes while the
  helper is healthy.
- Bound `hc get` lookups for unresolved, failed and remote terminals.
- Keep every existing path as the fallback.
- Use Node built-ins only. The normal folder copy installs the server.
- No helper process later than 90 seconds after the last heartbeat. A clean
  release ends it sooner. "Zero orphan processes at quit" is not a goal: see
  *Startup, ownership and shutdown*.

Out of scope: a helper on remote machines, terminal management, a change
stream (SSE) and work while Herdr is closed.

## Phase 0 — Baseline and feasibility

### Baseline

Use the same layout, repositories, agent counts, window state and workload
for every comparison. Record the OS, the Node version, the enabled mods and
the refresh settings. Capture startup separately. Then take three 60-second
samples per scenario after warm-up.

Method:

- On Windows, a process-creation trace needs an elevated session. Use
  Process Monitor with the operation `Process Create`: it gives the command
  line and the parent PID. The `Win32_ProcessStartTrace` event gives only the
  name and the parent PID, so it cannot tell `hc get` from `hc label`.
- Record the parent PID of each start. The agents in the terminals start
  `node` and `git` too, and only the parent separates them from Herdr.
  Include the descendants of the helper in the counts.
- A command line does not tell which mod asked for an `hc get`. To attribute
  starts to a consumer, repeat the sample with that mod turned off in the
  hub (`herdr-mods.disabled`).
- Keep prompts, tokens and complete command lines out of the report.

Scenarios:

1. Idle.
2. One working local agent.
3. Several agents in one folder.
4. An unresolved remote agent.
5. A labeled terminal without an agent, in the state `failed` or `stopped`.
6. Several spaces, with linked worktrees.

Report, per scenario: starts by executable and command family, CPU time,
the peak memory of the helper, the p95 time to show a new context value and
a new Git status, errors and fallback counts. Report absolute counts when
the baseline is zero.
Compare the original build, the Phase 1 fixes alone and each later
integration. Put the numbers in the implementation PR.

| Process or operation | Proposed acceptance target for the measured workload |
| --- | --- |
| `hc get` from Agent Cards | One first lookup per terminal. After that, at most one attempt per retry interval for an unchanged turn. Count remote requests separately. |
| `hc get` from Agent Resume | Zero periodic lookups for a terminal whose state did not change. |
| Local Node context probe | Zero periodic `node -e` context probes after startup while the helper is healthy. Count the launcher separately. |
| Local Python | Zero Antigravity Python probes when the SQLite reader of Node works. Report the fallback separately. |
| Git | One status run per group of equal requests for a worktree at the same time. Report real starts, cache hits and peak concurrency. No reduction target. |
| PowerShell and shell scans | Track only. No target before the follow-up. |
| Results that the person sees | Session identity, resume behavior and Git results stay the same. Find the cause of a worse p95 before the next integration. |

### Smoke tests in a live Herdr window

Use a disposable mod and a disposable loopback server. Write the `mod.json`
of the disposable mod, with `"place": "none"`, before its `main.js`.

- **`terminals()` fields.** The type file documents `address`, `argv`,
  `labels`, `parent` and `state`. Confirm whether `pid`, `created_ms` and
  `foreground` are there. Phase 1 depends on the answer.
- **Loopback `fetch`.** Verify `GET /health` and a JSON `POST /heartbeat`
  with the custom token header over plain HTTP to `127.0.0.1`, and the
  parsing of the response. The type file names a `capabilities.network`
  policy. Record the request headers that Herdr sends (`Host`, `Origin`,
  `User-Agent`): the header rules of the server depend on them.
- **Failure timing.** `ShellFetchOptions` has `method`, `headers` and `body`
  only: no timeout and no cancel. Measure a request to a closed port, a
  response that never comes and a late response. Verify a deadline made with
  `cx.timer.after`. A caller that timed out leaves an HTTP request open:
  show that open requests stay bounded.
- **Launch.** A one-time `exec("node", ["-e", ...])` launcher starts
  `process.execPath` with the absolute server path and the data folder as
  separate arguments, with `detached: true`, `stdio: "ignore"`,
  `windowsHide: true` and `.unref()`. Measure the time. Look for a console
  flash on Windows.
- **Survival.** The server keeps running after the launcher exits. Record
  what happens to it when the app quits and when the app is killed. A job
  object of Herdr can end it.
- **Child windows.** A server without a console starts `git`. No window
  shows when every spawn of the server passes `windowsHide: true`.
- **`fetch` in `close()` at quit.** Herdr guarantees that `exec` and
  `terminal.kill` go out during quit. It does not guarantee `fetch`. Record
  whether a release request arrives.
- **SQLite.** Feature-detect `node:sqlite`. Verify a read-only Antigravity
  query on a fixture with the oldest Node to support and with the installed
  Node. Test the path without the module.

If loopback, detached launch or bounded failure handling fails, stop the
helper work. Phase 1 ships in any case.

## Phase 1 — Bound terminal lookups in the mods

These two fixes do not use the helper. Ship them first, each with its own
setup version. Repeat the baseline after them.

### 1A. Agent Cards

In [ContextTracker](../agent-cards-app/mods/agent-cards/context.js#L968),
keep the last good info apart from the last attempt, the turn, the failure
count and the next permitted attempt of each terminal.

- **Live fields first.** [`syncContext`](../agent-cards-app/mods/agent-cards/main.js#L400)
  passes `labels` and `argv` of `terminals()` in each candidate.
  [`explicitSessionId`](../agent-cards-app/mods/agent-cards/context.js#L379)
  reads them from there. Add the session labels to the signature, so a late
  `resume.session` label starts a refresh at once.
- **Why the bypass exists.** It is in the first commit of the meter and
  appears to serve 2 cases: a late session label and a late `foreground.pid`
  of a new agent. Live labels cover the first case. The short first retry
  steps below cover the second.
- **Live `argv` only with `created_ms`.** The session id from a command line
  counts only for a fresh terminal, and the check needs `created_ms`. On
  Windows every terminal command has the shell wrapper. If `terminals()` has
  no `created_ms`, take `argv` from the `hc get` answer, as today.
- **`hc get` only for the rest.** Ask for `pid`, `foreground` and
  `created_ms` only when `terminals()` does not give them (Phase 0).
- **Retry schedule (proposed, tune with the baseline).**
  - Session resolved: `INFO_TTL_MS` (20 seconds), as today.
  - Lookup worked, session not resolved: 4, 8, 16, 32, then 60 seconds. A new
    agent is often not in the foreground on the first lookup; a first step of
    20 seconds delays its context meter.
  - Lookup failed (exit code, timeout, bad output): 20, 40, then 60 seconds.
    This also applies to remote terminals.
  - A changed turn permits one lookup at once. A resolved session resets the
    schedule. A terminal that goes away drops its state.
- Do not reuse the session of an earlier process after the identity of the
  terminal changes.
- Keep probing session files while the terminal info is cached. Keep the
  idle Codex peers that tell apart the active terminals of one folder.

Tests (fake clock, in [`context.test.mjs`](../agent-cards-app/tests/context.test.mjs)):
the first failed lookup with no cached value, repeated 4-second ticks, a new
terminal whose agent is not yet in the foreground, a late label, a new turn,
recovery and terminal removal.

### 1B. Agent Resume

- In [`scan`](../agent-resume-app/mods/agent-resume/main.js#L81), compute
  `sessionState(t)` from the `terminals()` record when it has `pid`. Put only
  a terminal in the state `waiting` into `toResume`.
- When `terminals()` has no `pid`, keep the last `inspect` answer per terminal
  and its time. Ask again after 3, 6, 12, then at most 60 seconds, or at once
  when the status or the labels of the terminal change.
- Keep the `inspect` inside [`resumeNow`](../agent-resume-app/mods/agent-resume/resume.js#L156):
  it is the last live check before the mod types a command.
- In [`refreshPid`](../agent-resume-app/mods/agent-resume/resume.js#L178),
  compare a known live `pid` with `resume.pid` before a lookup.
- Keep the 3-second state evaluation. Exit detection, the grace time for a
  hook, the settle time, the label cleanup and a changed setting take effect
  with no change in `terminals()`. Skip
  `cx.spawn` only when no async work is due.
- Give a rollout file whose first line does not parse a retry interval, so it
  is not read on every scan.

Tests: `agent-resume-app` has no `tests/` folder; create it. Cover unchanged
terminals across `EXIT_MS`, `NO_HOOK_MS` and `settleMs`, the states `failed`
and `stopped` over many scans (zero lookups), a late label and a new shell
after a reboot.

### Gate for Phases 2 and 3

Repeat the baseline. Continue only if the local context probe is still a
large share of the periodic process starts with one working agent. By the
code the expected number is 15 starts per minute and machine. If the person
judges this small, a longer probe interval (4 to 8 seconds) is the cheaper
option and the plan ends here.

## Phase 2 — Core and local HTTP service

### Packaging and API

- Put `daemon-server.mjs` and the Herdr controller `daemon.js` in
  [the Core mod](../powermods-core-app/mods/powermods-core/). Node ESM and
  built-ins only. `tools/record-hashes.mjs` hashes `.mjs` files as text, so
  the hub checks the server file like any other.
- Raise [the Core API](../powermods-core-app/mods/powermods-core/api.js)
  from version 2 to 3 and add `globalThis.powermods.daemon`. Keep the v1 and
  v2 services. The helper protocol has its own number.
- **Client path for the first delivery.** `agent-cards` has no copy of the
  shared client. It already reads the Core through `globalThis`
  ([`reminders.js`](../agent-cards-app/mods/agent-cards/reminders.js#L37)).
  Read `globalThis.powermods?.daemon` the same way, in one small file of the
  mod that never throws. Then delivery 1 does not change
  [the shared client](../powermods-core-app/client/core.js) and its 12 copies.
- `agent-resume` and `space-deck` have no copy of the shared client either.
  If Phases 4 and 5 pass their gates, they use the same small reader.
- Add `maybeDaemon()` to the shared client when a mod that has a copy
  migrates (Phase 6). `maybeDaemon()` tests version 3 itself; `NEED` stays 1.
  That change touches all 12 copies: regenerate, check, copy and hash all of
  them.
- Add the live boolean setting `powermods-core.daemon` to `kit.json`, on by
  default after Phase 0 passes. Show state, PID, cache hits and fallback
  counts in the existing tooltip. The status bar does not change.

### Server rules

- Bind to `127.0.0.1:0`. The automations daemon has no open port; this helper
  needs one, because a call through `hc exec` starts a process and removes the
  gain.
- Require a random 32-byte hex token in `X-PowerMods-Token` on every route,
  health too. Compare it in constant time. Answer 401 to a bad token.
- Reject a request with a `Host` other than `127.0.0.1:<port>`. Reject a
  request with an `Origin` header, if Phase 0 shows that Herdr sends none.
- Limit methods, paths, body sizes and batch sizes. Accept typed operations
  only. Never accept a shell command or a script.
- Set the working folder of the server to its data folder, never to a
  repository: on Windows a process locks its working folder.
- Start every child (`git`, `lsof`) without a shell, with an argument list,
  a timeout and `windowsHide: true`.
- Write a small log file in the data folder, with a size limit. Never log
  the token, a prompt or session content.
- **No file watchers in the first delivery.** Consumers poll, so a watcher
  cannot deliver a change before the next request. Validate caches at request
  time with `stat` and `readdir`. This removes the watcher limits, the missed
  events and the open folder handles on Windows. Add a watcher later only
  with a measured gain, and test it against `worktrees().remove` first.

### Startup, ownership and shutdown

1. Only a [status block](../powermods-core-app/mods/powermods-core/main.js#L57)
   owns a client lease. A dialog registers the API and neither starts nor
   stops the service. Under `checking()`, skip discovery writes, locks,
   launches, network calls and timers.
2. Publish `{ pid, port, token, protocol, startedAt, instanceId }` atomically
   in `~/.config/herdr-app/data/powermods-core/daemon.json` after the bind.
   Limit the discovery file and the lock file to the current user.
3. Check authenticated health before a launch. A server candidate takes an
   exclusive startup lock before it binds or publishes, and reads discovery
   again under the lock. A loser exits and its controller attaches to the
   winner. Record the owner in the lock. Take over an abandoned lock only
   after its owner is confirmed gone. A slow health answer alone does not permit a replacement.
4. Bound the launch retries: 3 attempts, then one attempt every 5 minutes.
   Without Node, or with a Node that is too old, the state is `unavailable`
   and the tooltip says why.
5. Each status copy registers its `clientId` at once and renews every
   20 seconds. A lease ends 90 seconds after its last heartbeat. Other API
   traffic does not extend a lease. A new server without a first heartbeat
   also exits within 90 seconds.
6. On close or opt-out, stop the renewal and release only the lease of that
   copy. The release is best effort: `close()` has 250 ms, and during quit
   Herdr guarantees only `exec` and `terminal.kill`. **The lease expiry is
   the real bound**, also after a normal quit.
7. After the last release the server waits 10 seconds for a new lease, then
   exits. A layout switch closes the old status copy and opens a new one;
   without the wait, each switch restarts the server. At exit the server
   stops taking work, ends its children and removes discovery only if
   `instanceId` still matches.
8. The server records the size and time of every file that it loads (its
   own file and the probe copy) at start. When one changes (a mods update),
   the server is stale. A change of the server code then needs no manual
   version step. A stale server:
   - answers `stale: true` on health and heartbeats;
   - refuses new leases;
   - skips the 10-second wait and exits after the last release or expiry.
9. A controller that sees `stale` or a protocol mismatch releases its own
   lease, uses the fallback and starts discovery again. It does not end a
   server that other clients still use: an old window keeps its old server
   until that window releases. A new server starts when the old one is gone.
   After a restart, drop cached revisions and register the surviving
   clients. Turning the setting on starts discovery.

### Control routes and failure handling

| Route | Contract |
| --- | --- |
| `GET /health` | `ok`, `protocol`, the supported data routes, `instanceId`, `stale`, PID, uptime and totals for requests, cache hits, leases, Git runs and probes. |
| `POST /heartbeat` | Register or renew one `clientId`. Return the health data. |
| `POST /release` | Remove one lease of the expected instance. Safe to repeat. |
| `POST /shutdown` | Ask the expected instance to retire. Refuse an immediate stop while leases remain. |

Names: `protocol` is the number of the HTTP contract. `rev` is a counter of a
data set (sessions). The Core API keeps `version`. Do not use `version` for
the other two.

Send only local work through the helper. Remote targets keep `on` and `hc`.
When the helper is off, absent, stale, unhealthy or lacks a route, use the
current path of the consumer. Treat a malformed reply, a status other than
200 and a passed deadline as failures. Keep a valid empty result apart from
an error.

Start with a read deadline of 2 seconds and tune it from the baseline. Join
equal requests, cap open calls (timed-out ones count) and drop late results.
After 3 transport failures in a row, bypass the helper for 30 seconds, then
permit one health check. Keep capacity for control traffic. Limit the work
of the server too, so a timed-out request cannot leave an unbounded queue.
Count fallbacks in the controller, also when the server does not answer.

## Phase 3 — Agent Cards context

`daemon.contextProbe` calls `POST /context/probe` with one local group of
probe items. Keep the current matching inputs and return
`{ claude, codex, agy, headers, needsPythonAgy }`. The parser and the metric
updates stay in the mod.

- **One source for the probe.** Today the probe is a script text inside
  `agent-cards` (about 390 lines), and a mod cannot import a file of another
  mod. A port into the Core makes 2 copies that drift. Keep one source file.
  A new `tools/sync-context-probe.mjs [--check]` writes the copy for the
  `node -e` fallback of `agent-cards` and the copy that the server imports.
  The probe gets its file access as a parameter: the one-shot script passes
  plain `fs`, the server passes a cached reader.
- **Parity.** Run both paths on the same fixtures and compare the output.
- Cache JSONL reads by path, modification time and size. Cache Codex headers
  that parsed. Retry incomplete records. Drop an entry on replacement,
  truncation and removal. Query SQLite read-only. Keep the Python fallback
  for a Node without the module.
- Keep blocking probe work off the HTTP event loop. Replace the synchronous
  [`lsof` call](../agent-cards-app/mods/agent-cards/context.js#L586) on macOS
  with bounded async work. Health and lease renewal must work during a slow
  probe.
- Bound the caches: start with 2,000 file entries and 15 minutes without use
  before removal.

Tests: Claude, Codex and Antigravity fixtures, two terminals in one folder,
a session change after `/clear` or `/new`, no SQLite, the remote bypass and
an `agent-cards` that asks for a route that an older Core does not have.

## Phase 4 — Git reads (gated)

**Gate.** Continue only if the baseline shows local `git status` starts for
the same worktree within 5 seconds of each other, from different mods, in a
number that matters. By the code, Space Deck reads a folder every 30 seconds
and Agent Cards reads only on a change, so few overlaps are expected.

| Endpoint | Behavior |
| --- | --- |
| `POST /git/repo-info` | Resolve a local folder to `{ top, common, name, linked }`. Check the entry again when `stat` of the folder or of its `.git` entry changes. Remove idle entries. |
| `POST /git/status` | Run `git --no-optional-locks -c core.fsmonitor=false status --porcelain=v2 --branch`. Share a read that is in flight. Cache a result for at most 5 seconds. |
| `POST /git/batch` | Take local folders. Return one result per given folder: repository data and status, no repository, or an error for that folder. |

Key the status by the real worktree root and by equal options. In a linked
worktree `.git` is a file, and two linked worktrees share a common Git
folder with different branches and changes. The 5-second limit is the only
freshness rule: an edit in the working tree changes no file under `.git`.
Limit Git to 2 processes at a time across all routes.

Batch the due local folders in Space Deck. An explicit `soon()` bypasses the
cache and queues a fresh read if one runs. Keep the last good status on a
passing error. Clear it on a confirmed "not a repository". Retry only failed
entries through the existing queue. Remote reads stay in sequence. Move the
repository discovery of Agent Cards to `/git/repo-info` only if the baseline
shows overlap with Space Deck; without it, drop that route.

Tests: `space-deck-app` has no `tests/` folder; create it. Cover requests at
the same time from subfolders, linked worktrees with different changes, a
batch that fails in part, a forced refresh and the process limit.

## Phase 5 — Agent Resume sessions (gated)

**Gate.** The mod already caches headers and lists folders in the app
process. The helper cannot remove process starts here. Continue only if the
baseline shows a real cost of the listing and the matching every 3 seconds.
The `hc get` fix of this mod is in Phase 1B and does not wait for this phase.

If the gate passes: `POST /codex/sessions` lists today and yesterday under
`~/.codex/sessions/YYYY/MM/DD` at request time. It returns
`{ instanceId, rev, sessions }` with the current filters for interactive
sessions, newest first. `rev` goes up only when the set of sessions or their
matching data changes. More conversation text alone does not change it.

Poll while Codex terminals are active. Skip the matching only when the
instance, `rev`, the terminal inputs and the claimed sessions are the same
and no retry is due. Without the helper, keep the local scan, so `/new`
stays visible.

Tests: incomplete headers, late labels, the change of day, session changes
and a server restart that returns the same `rev`.

## Phase 6 — Separate follow-up

Use the measured costs to decide on the read-only polls of Git Client and on
a `POST /fs/scan-repos` for the configured local roots of Repo Launcher, Git
Dash and Skill Bundles. These scans run on demand, not on a timer. Git writes
stay in the mods that own them.

## Verification and release checklist

Apply this list to each mod change that ships on its own.

- [ ] Add `powermods-core-app/tests/daemon.test.mjs`: authentication, the
      `Origin` and `Host` checks, two launches at the same time, an abandoned
      lock, releases that do not affect each other, the wait after the last
      release, a crash of the last client, a protocol mismatch, a stale
      server file, a request that hangs, recovery, opt-out and opt-in while
      running. Confirm one serving process and no child left.
- [ ] Run `node --test` for the affected suites. Run
      `node tools/sync-context-probe.mjs --check`. When the shared client
      changed, run `node tools/sync-core-client.mjs` and its `--check`.
- [ ] Copy every changed mod, with changed client copies, to
      `~/.config/herdr-app/mods/`. Run `herdr-app check` on the installed
      copies. Confirm that a check never launches the helper.
- [ ] In the live app: several windows, a layout switch (the `instanceId`
      stays the same), a dialog close, no Node, Core turned off, remote
      agents, a helper that fails, quit and a killed app (the helper exits
      within 90 seconds). Ask the person to click once where a handler does
      async work.
- [ ] Repeat the Phase 0 samples. Report the processes that remain, by
      family.
- [ ] Update the Core README, `DESIGN.md`, the `kit.json` description and the
      [setup instructions](../SETUP-PROMPT.md#L122). Tell the person about
      the background Node process, the loopback port, the discovery file,
      the data that the helper reads and the opt-out.
- [ ] Increase the setup version by 1 in each release commit and add the
      English `whats-new/<N>.md`. After the push, write the version, the
      commit, the date and the hashes from `node tools/record-hashes.mjs` to
      the installed setup record.

For a rollback, turn `powermods-core.daemon` off and confirm that every
consumer uses its existing path. The Phase 1 fixes stay on.

## Changes from v2

- **New hotspot:** the `hc get` loop of Agent Resume for terminals in the
  state `failed` or `stopped`. It is in the code table, in the baseline
  scenarios, in the acceptance table and in Phase 1B.
- **Phase 1 is now "mod fixes without the helper"** and has a gate after it.
  The `refreshPid` check moved from Phase 5 to Phase 1B.
- **Agent Cards lookups:** labels and `argv` come from `terminals()`. The
  retry schedule has a short first step for a lookup that worked, and the v2
  schedule (20, 40, 60) only for a lookup that failed.
- **Shutdown:** the release at close is best effort and the lease expiry is
  the bound. A 10-second wait after the last release keeps the server through
  a layout switch.
- **No file watchers** in the first delivery. v2 had watchers in Phases 3, 4
  and 5.
- **Client path:** delivery 1 does not change the shared client and its 12
  copies.
- **One source for the probe**, with a sync tool, next to the parity test of
  v2.
- **Gates** with a stated reason at the start of Phases 4 and 5.
- **Phase 0:** a measurement method, the `terminals()` field check, and smoke
  tests for server survival, child windows, a closed port and `fetch` at quit.
- **Server rules:** working folder, child spawn options, `Origin` and `Host`
  checks, a log file, a bound for launch retries.
- **Stale server:** the server finds a change of its own files and retires.
  v2 used a protocol number that a person increases.
- **Names:** `protocol` and `rev` replace two of the meanings of `version`.
- **Corrections:** the header cache anchor (`codex.js#L61`) and the `tests/`
  folders that do not exist in `agent-resume-app` and `space-deck-app`.

## Unverified

Phase 0 must answer these. Nothing here was run in the app.

- Which fields `terminals()` gives besides the documented ones (`pid`,
  `created_ms`, `foreground`). The mods read `pid` and `created_ms` with
  guards.
- The cost of one `hc()` call. The type file says that it runs the `hc`
  program; no number exists.
- The oldest Node where `node:sqlite` loads without a flag. Node 22.5 is the
  candidate from v2; early 22.x versions can need `--experimental-sqlite`.
- How a detached child behaves when the launcher exits and when Herdr quits.
- How long a `fetch` to a closed loopback port takes on Windows.
- Whether the loopback policy of Herdr permits plain HTTP with a custom
  header.
- The Agent Resume loop and every process count: read in the code, not
  measured. The Codex session check ran on one machine with 4 files.
