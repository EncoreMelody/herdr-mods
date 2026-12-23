# daily-log: plan

A mod that shows what the person did in a day: the agent sessions they
started, the repositories they changed, and a short summary of the changes.
The person reads it in the team's Daily, which is at the end of the day.

Status: decisions made on 2026-12-11. All 4 phases built on 2026-12-11: F1 (setup versions 193 and 194), F2 (196), F3 (197), F4 (198).

## Glossary

- **Day**: from 00:00 to 24:00 local time (fixed midnight cut). The panel
  opens on today. The arrows ← → go to an other day.
- **Session**: 1 interactive agent session of Claude Code
  (`~/.claude/projects/<proj>/<id>.jsonl`) or Codex
  (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`) with activity in the day,
  on any configured machine. It includes sessions that ran outside Herdr.
- **Headless session**: a session that a mod or an automation started
  (`claude -p`, `codex exec`), or a subagent (`isSidechain`). Left out by
  default; a setting includes them.
- **Repository group**: the unit of the report. 1 group for each repository,
  keyed by the remote URL (or the folder name when there is no remote).
  Worktrees go into the group of their main repository, with the branch name.
  The same repository on 2 machines is 1 group; every row shows its machine.
- **Other**: the group for sessions in folders that are not in a Git
  repository.
- **Signal**: a fact that puts a repository in the report:
  - a commit of the person (author e-mail of `git config user.email` of that
    repository) in the day, on any branch or worktree;
  - a session whose folder is in the repository.
  PRs are not a signal. Uncommitted changes are not a signal either (changed
  on 2026-12-11: a tool rewrote `.gitignore` in many repositories at once).
  They show, today only, in the checkouts of a repository that is in the day.
- **Recorder**: a small part of `powermods-core` that writes the link
  session → tab title, space name, terminal and machine, which the session
  files do not have. File: `data/daily-log/sessions.json` (1 entry for each
  session, from the `resume.session` label of agent-resume; F3 changed the
  monthly `.jsonl` to 1 file). It deletes entries older than 90 days. The report works without it (the session name
  then comes from the first prompt or Codex `thread_name`).
- **Raw view**: the data of the day without AI. Always shown.
- **Summary**: the text that an agent writes when the person clicks
  **Summarize**. Never automatic.
- **Day file**: `<folder>/YYYY-MM-DD.md` with the summary and the raw view.
  Default folder `~/.config/herdr-app/data/daily-log/`; a setting changes it
  (a folder outside `~/.config/herdr-app` is written with `exec` + pwsh).

## Decisions

### Data

- Rebuild the day from the session files and Git. Herdr keeps no history.
- Find repositories from 3 lists: the folders of the day's sessions, the
  folders that the recorder saw, and the repositories in the folders of
  `repo-launcher` on each machine. No new folder setting.
- Machines: every machine of `machines()` except `temporary`, from the first
  release of the multi-machine phase. A machine that does not answer gives
  1 line `<machine>: not reachable`; the report and the summary go on.
- Remote collection: 1 shell command per machine: `collect.ps1` with pwsh 7
  where it exists (Windows, and Linux with pwsh), else `collect.py` with
  python3 (F4: an sh collector without jq was too fragile; Ubuntu and
  Pop!_OS have python3). It lists the session files changed in the day and returns the first
  and the last lines of each. The mod parses the JSON locally. No Node on the
  remote machine. Git runs with `exec(..., { on })`.
- Ignore list: setting `Ignored repositories` (names or paths). A **Hide**
  button on each group adds the repository to the list.

### Summary

- Agent: a setting (Claude or Codex, and the model). Default `claude -p` with
  a fast model, like `tab-namer`.
- Input, per repository: commit subjects, diffstat, uncommitted files, and for
  each session its title and its last prompt (F2: the AI title of Claude Code
  sums up the session, so the first prompt and the last reply are not read).
  No full diffs.
- Format: 1 sentence about the day at the top. Then, per repository, 1 to 3
  **Done** items and, when there is one, 1 **Pending** item (uncommitted
  change, open session, unmerged worktree).
- Language: `shared("herdr-mods.lang")`, else Portuguese. The UI of the mod
  stays in English.
- When the day file exists, the panel shows the saved summary and the current
  raw view. **Summarize** writes it again.

### UI

- Folder `daily-log-app`, mod `daily-log`, title `Daily Log`.
- An entry in `dock/panels.json` opens the panel. `mod.open {name: "daily-log"}`
  (the palette entry **Daily Log**, or a key) opens it as a dialog.
- Buttons: ← → (day), **Summarize**, **Copy markdown**, **Open file**.
- A click on a session focuses its terminal when it still runs in Herdr.
  Otherwise the row shows the first prompt and the path of the session file.
- Follows the kit rules: `kit.json`, `kitOff()` / `offView()`, settings in
  `shared()`.

## Phases

Each phase ends with a commit (no push).

1. **F1 Local raw view**: panel with the raw view of this machine: sessions,
   commits, uncommitted changes, groups, Other, ignore list, ← →.
2. **F2 Summary**: **Summarize**, agent setting, day file, **Copy markdown**,
   saved summary of past days.
3. **F3 Recorder**: the recorder in `powermods-core`; tab titles and space
   names in the raw view; click a session to focus its terminal.
4. **F4 Machines**: remote collection, 1 group per repository across machines,
   `not reachable` lines.

## Found in F1

- Headless markers: Claude Code `entrypoint` `sdk-cli` (any `sdk*`); Codex
  `originator` `codex_exec`, `source` `exec`, or a `subagent` source.
- Claude Code writes `ai-title`, `last-prompt` and `pr-link` lines near the
  end of a session file: the title, the last prompt and the pull requests
  come from there, not from the first prompt.

## Open points

- How to read the last agent reply of a large Claude session without reading
  the whole file on a remote machine (`tail` of the file is the plan).
