# PowerMods Core

Shared services for the mods of this kit. The first service makes the git worktrees of the kit:

- 1 folder for all new worktrees: `<worktree folder>/<repository>/<branch>`.
- 1 setup for each new worktree: files to copy, then commands to run (for example `npm install`, or `npx` to install plugins).
- 1 place that creates and removes worktrees, used by **Issues**, **PRs**, **Spec Board**, the **Git** panel and **Cleanup Dash**.

It also keeps, for [Daily Log](../daily-log-app), the link between each agent session and the Herdr tab where it runs (see "What it runs").

![PowerMods Core](preview.png)

## Install

1. Copy `mods/powermods-core/` to `~/.config/herdr-app/mods/powermods-core/` (write `mod.json` first).
2. Add its block to the `status-row` of `layouts/main-dock.json` and `layouts/kanban.json`, before the `automations-status` block (else before `repo-launcher-status`, else before `mods-hub`):

   ```json
   { "id": "powermods-core-status", "type": "block", "content": { "mod": "powermods-core", "props": { "part": "status" } }, "size": { "px": 100 } }
   ```

The block keeps the core running. **The core runs only while the shown layout has this block.** In a layout without it (for example Herdr's own `main`), a mod that makes a worktree shows an error that says so, and makes nothing.

## What you see

- **Status bar item:** `ModsCore`, with the number of running setups and background Issue Actions after it. Red after a failed setup. A click opens the **Worktrees** tab of the PowerMods dialog (`mods-hub`).
- **Worktrees** tab of PowerMods: the last worktrees that the core made or removed, with their state, folder, copied files and the output of the setup. The tab shows only while the core runs.
- **Dialog** (`mod.open:powermods-core`): the commands for every new worktree, 1 for each line.
- **Question:** before the commands of a repository run, the core shows them and asks. It asks again when the file changes.

## Settings

In **PowerMods** → **Settings** → **powermods-core**:

| Setting | Default | What it does |
| ------- | ------- | ------------ |
| Worktree folder | `~/.herdr/worktrees` | Every new worktree goes to `<folder>/<repository>/<branch>` (`/` and other signs in the branch become `-`). The default is the folder of Herdr's own worktrees: the Herdr sidebar then shows the space under its repository. On another machine, only a value that starts with `~` applies. |
| Files for every worktree | `~/.herdr/worktree-files` | Every file in this folder goes into each new worktree of this computer, with the same relative path. |
| Setup commands | none | **Edit…** opens the dialog. The commands run in every new worktree, before the commands of the repository. |
| Local helper daemon | on | Runs one shared background Node.js process (`daemon-server.mjs`) on `127.0.0.1` (ephemeral port, random token auth in `data/powermods-core/daemon.json`) to cache local agent context probes for `agent-cards` and avoid spawning `node -e` every 4 seconds. Exits after its last lease releases (10 s grace) or 90 s without heartbeats. Turn off to always use one-shot `exec` calls. |

If you had set the worktree folder of Spec Board (`spec-board.worktreeRoot`), the core moves that value to **Worktree folder** on its first start.

## The setup of a repository

A repository can have `.herdr/worktree.json`:

```json
{
  "copy": [".env", "config/local.json"],
  "run": ["npm install"],
  "runWindows": ["npm install"]
}
```

- `copy`: git-ignored files of the main checkout, as globs. The old `.worktreeinclude` file works too.
- `run`: the commands. On Windows, `runWindows` replaces `run` when it is there.

## What happens when a mod makes a worktree

1. Choose a local or remote base for each new branch. The form refreshes branches on open. The core fetches the selected remote again at creation and uses the latest commit without changing the main checkout. If offline, retry or confirm the cached commit. Rewritten or deleted branches require a new selection. Existing branches advance only by fast-forward. Divergence stops creation.
2. The files of the files folder (this computer only), then the files of `copy` and `.worktreeinclude`. No file in the worktree is overwritten.
3. A new space opens in the worktree.
4. The commands run in a `setup` tab of that space: first the commands of the Settings, then the commands of the repository (PowerShell on Windows, `sh` elsewhere). You see the output and can answer a question of a command.
5. All commands end with code 0: the `setup` tab closes and the agent starts in a new tab. 1 command fails: the next commands do not run, the `setup` tab stays open, and the agent does not start.

Without setup commands, the space opens with the agent at once.

## For mod authors

A mod cannot import a file of another mod. The core puts its API on `globalThis.powermods`. Copy `client/core.js` and `client/base-picker.js` into your mod. Initialize `this.picker = new BasePicker(cx, repo, on)` from the latter module when the form opens and include `this.picker.render(theme(), branch, busy)` in the form. Enable creation when `this.picker.choice(branch)` returns a selection. API v2 rejects requests without one.

```js
import { worktrees } from "./core.js";

const r = await worktrees().create({
  repo, branch, on,            // the repository (any folder in it), the branch, the machine (null: here)
  choice: this.picker.choice(branch),
  path: undefined,             // optional: a folder that the person typed
  name: "my space",            // optional: the name of the space
  select: true,                // optional: false keeps the shown space
  prepare: async ({ path }) => {},                  // optional: runs after the copy, before the setup
  agent: { argv, task, tab },                       // optional: or async ({ path }) => ({ argv, task, tab })
});
// r = { path, spaceId, copied, setup: "none" | "running", done }; await r.done for the end of the setup.

await worktrees().remove({ repo, path, on, force, closeSpace: true });
const list = await worktrees().list({ repo, on });   // [{ path, branch, central, main, locked, prunable, … }]
worktrees().locate(folder, on);                      // { repo, leaf } in the central folder, or null
worktrees().preview({ repo, branch });               // the folder as text, with ~
```

`core()` throws an error with a message for the person when the core is not running. The API uses a behavior of Herdr that its reference does not document (a `globalThis` that all mods share). See [DESIGN.md](DESIGN.md).

## Local helper daemon

When **Local helper daemon** (`powermods-core.daemon`, on by default) is enabled and Node.js 22+ is available, the status block launches one shared `daemon-server.mjs` process per machine:

- **Transport & auth:** HTTP over `127.0.0.1:<ephemeral port>`, requiring `X-PowerMods-Token` (32-byte random hex stored in `~/.config/herdr-app/data/powermods-core/daemon.json` with owner-only permissions on Unix). Requests with an `Origin` header or a different `Host` header are rejected.
- **Data read:** Serves `POST /context/probe` using the single-source `context-probe.mjs` (Claude Code, Codex, and Antigravity local session files and read-only SQLite databases), with bounded `(mtimeMs, size)` caches (2,000 entries, 15 min idle TTL). Remote machines always bypass the helper and keep using `exec`.
- **Lifetime:** Each `powermods-core` status copy renews a client lease every 20 s. On close or opt-out it releases its lease (best effort). After the last release the helper waits 10 s (so layout switches reuse the same process) and exits. If Herdr quits abruptly or crashes, the helper exits automatically within 90 s of the last heartbeat.

## What it runs

`git` (`rev-parse`, `show-ref`, `check-ref-format`, `worktree add | remove | prune | list`, `ls-remote`, `fetch`, `for-each-ref`, `merge-base`, `update-ref`, `config core.longpaths` on Windows, `ls-files` for the copy), PowerShell or `sh` to copy files and to run the setup script, `hc read` for the output of the setup tab, and optionally one detached `node` process running `daemon-server.mjs` (which uses `127.0.0.1` loopback only and `lsof` on macOS). It writes the setup scripts and `daemon.json`/`daemon.lock`/`daemon.log` to `~/.config/herdr-app/data/powermods-core/` (on another machine, `~/.herdr/powermods-core/` for setup scripts) and deletes setup scripts after. It opens and closes spaces and tabs (`space.new`, `tab.new`, `tab.close` of its own setup tab, `space.close` of a space that works only in a removed worktree). When `daily-log` is installed and on, it writes `~/.config/herdr-app/data/daily-log/sessions.json` every 5 s when something changed: for each live terminal with the `resume.session` label of agent-resume, the session id, the name of its tab (when someone named it), its space and its terminal. Entries older than 90 days go. Worktree creation contacts the configured Git remotes.
