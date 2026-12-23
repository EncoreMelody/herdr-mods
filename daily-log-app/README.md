# Daily Log for the Herdr app

![Daily Log](preview.png)

A Herdr app mod that shows your day for the team's Daily. With many agent sessions open at the same time, it is easy to lose track of what you started and what you changed. Click **Daily** in the Dock bar: the dialog shows the day by repository.

- **Every machine.** The panel reads this computer and every machine of Herdr (`hc machine ls`) at the same time. A repository with the same remote on 2 machines is 1 card; a session, a commit or a checkout of another machine shows its name. A machine that does not answer shows 1 line, and the rest of the day still shows.
- **1 card for each repository.** A repository is in the day when it has a commit of yours or an agent session in its folder. Uncommitted changes alone do not put it there: a tool can change a file (a `.gitignore`) in many repositories at once. Worktrees go into the card of their main repository. The same remote cloned in 2 folders is 1 card.
- **Agent sessions.** The sessions of Claude Code and Codex of the day, also the ones that ran outside Herdr: the start and end time, the name of its Herdr tab (when you named it) and the title (the AI title of Claude Code, the thread name of Codex, else the last prompt), the branch and the pull requests that the session opened. Click a session to see its tab and space, its last prompt, its pull requests, its folder and its session file. **Go to tab** focuses its terminal while it still runs.
- **Your commits.** The commits of the day with the `user.email` of each repository, on every branch and worktree: time, hash, subject, branch and lines added and removed.
- **Uncommitted changes (today).** For each checkout of a repository of the day: the number of uncommitted files and how many of them changed today. Git does not keep the working tree of a past day, so a past day shows only sessions and commits.
- **Other.** Sessions in folders that are not in a Git repository (your home folder, Downloads).
- **Fold.** Click the header of a card (a repository, Other, the Daily notes) to fold it to 1 line or open it again; the button with 2 arrows at the top folds or opens all cards. The folded cards stay folded the next time.
- **Day by day.** ← and → (the buttons or the keys) go to the previous and the next day; **Today** comes back. The day starts at midnight.
- **Hide.** The eye button of a card leaves the repository out of every day (Settings → Daily Log → Ignored repositories). The **Hidden** chips at the end show it again.
- **Summarize.** Asks Claude Code (`claude -p`, Haiku by default) or Codex (`codex exec`) for your Daily notes. **Short** (the default): 1 sentence about the day and 1 line for each repository, with what is pending at its end. **Detailed**: for each repository 1 to 3 **Done** items and a **Pending** item. Your **Extra instructions** go into the prompt too. The agent gets the titles and the last prompts of the sessions, the commit subjects and line counts, and the uncommitted files; it runs headless, with your account, writes only text and makes no session in your history. It takes about 15 to 30 seconds.
- **Day file.** Summarize writes `YYYY-MM-DD.md` (the notes and the raw day) to `~/.config/herdr-app/data/daily-log/`, or to the folder that you set. A day with a file shows its notes when you come back to it. **Open file** opens it with your default app.
- **Copy.** Copies the notes as markdown, ready to paste in a chat; without notes, it copies the raw day.

The mod runs an agent only when you click **Summarize**. It writes only the day files and its prompt file, and uses no network of its own.

[`RECIPE.md`](RECIPE.md) describes the mod in full.

## What it needs

- Git on each machine, and PowerShell 7 (`pwsh`, `collect.ps1`) or `python3` (`collect.py`) to read it. Windows has `pwsh` with Herdr; Ubuntu and Pop!_OS have `python3`. The mod copies the script to `~/.herdr/daily-log/` on another machine.
- Claude Code (`~/.claude/projects/`) and/or Codex (`~/.codex/sessions/`) for the sessions, and one of them logged in for **Summarize**.
- [PowerMods Core](../powermods-core-app) and [Agent Resume](../agent-resume-app) (optional): the core records the Herdr tab of each session from the labels of Agent Resume. Without them, a session shows its title only.
- [Repo Launcher](../repo-launcher-app) (optional): its repositories are checked for commits too, so a commit made outside an agent session shows. Without it, the mod checks the folders of the sessions and of your open terminals.

## Install

With an agent (Claude Code or any agent that can read files), paste this prompt:

`Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/dougcunha/herdr-mods/tree/main/daily-log-app`

Or copy the folder yourself. The Herdr app must be running. Copy `mod.json` first: without it, Herdr docks a stray copy of the mod in your layout.

```sh
cp -r daily-log-app/mods/daily-log ~/.config/herdr-app/mods/daily-log
herdr-app check ~/.config/herdr-app/mods/daily-log
```

For a button in the Dock and Kanban bars, add this entry to `~/.config/herdr-app/dock/panels.json`:

```json
{ "id": "daily-log", "label": "Daily", "icon": "mods/daily-log/calendar.svg", "mod": "daily-log" }
```

Without the button, open it with `herdr-app do mod.open --name daily-log`, or from the command palette (**Daily Log**). A key can open it too: set one in the **Settings** tab of PowerMods.

## Settings

In the **Settings** tab of PowerMods (`mods-hub`):

- **Ignored repositories:** names, folders or remotes (`github.com/owner/name`), separated by commas.
- **Show headless sessions:** also show the sessions that a mod or an automation started (`claude -p`, `codex exec`) and Codex subagents. Off by default.
- **Summary agent:** Claude Code (default) or Codex.
- **Summary model:** empty for `haiku` with Claude Code and the default model of Codex; or a model name (`sonnet`).
- **Notes style:** Short (1 line for each repository) or Detailed (a heading and Done and Pending items for each repository).
- **Extra instructions:** your own words for the agent, for example "Start each line with the Jira key" or "Leave out herdr-mods".
- **Folder of the day files:** empty for `~/.config/herdr-app/data/daily-log/`; or a full path (`~` works), for example a folder of your notes app.

## Next

The decisions are in [`docs/daily-log-plan.md`](../docs/daily-log-plan.md).
