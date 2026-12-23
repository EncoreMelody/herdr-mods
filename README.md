<h1 align="center">Herdr Mods</h1>

<p align="center">
  Mods, layouts, and themes for the <a href="https://github.com/herdrdev/herdr">Herdr desktop app</a>.<br>
  Track coding agents, review changes, and run workflows alongside your terminals.
</p>

<p align="center">
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#base-kit">Base kit</a> ·
  <a href="#optional-mods-and-layouts">Optional mods and layouts</a> ·
  <a href="#themes">Themes</a> ·
  <a href="#updates">Updates</a>
</p>

<p align="center">
  <a href="agent-cards-app/README.md"><img src="agent-cards-app/preview.png" width="32%" alt="Agent Cards showing which sessions need attention"></a>
  <a href="git-client-app/README.md"><img src="git-client-app/preview.png" width="32%" alt="Git commit graph with branches and tags"></a>
  <a href="automations-app/README.md"><img src="automations-app/preview.png" width="32%" alt="Automations with scheduled and event-driven agent runs"></a>
</p>

Using Herdr in the terminal? See [Herdr TUI plugins](https://github.com/dougcunha/herdr-plugins).

## Quick start

### Set up the kit

1. Start the Herdr desktop app. Make sure Git, Node.js, and the [GitHub CLI](https://cli.github.com/) are on your `PATH`. For GitHub features, sign in with `gh auth login`.
2. Copy the prompt from **[SETUP-PROMPT.md](SETUP-PROMPT.md)** into your coding agent. On the first run, replace the repository folder placeholder with the folder that contains your projects, such as `D:/MyProjects`.
3. Choose the optional mods, layouts, and themes when the agent asks. It installs the [base kit](#base-kit) automatically and asks for approval before changing existing files.
4. Press `Ctrl+Shift+L` and select `main-dock`. Open **Apps** to find your panels, then use the gear menu to pin the ones you use most.

### Install a single mod

Follow the guide linked in the tables below. For example, to try [CI Dash](ci-dash-app/README.md#install) on its own, sign in with `gh auth login` and paste this prompt into your agent.

```text
Read ~/.config/herdr-app/AGENTS.md, then follow the installation guide for CI Dash.
https://github.com/dougcunha/herdr-mods/tree/main/ci-dash-app
```

## Base kit

| Component | What you can do |
| --- | --- |
| [Dock](dock-app/README.md) | Keep Files and Git beside your terminal, preview Markdown, and open panels in a sidebar or dialog. |
| [Agent Cards](agent-cards-app/README.md) | See which agents need attention, check context usage, and set or snooze reminders. |
| [Git](git-client-app/README.md) | Stage individual hunks, inspect file history, and drag branches on the commit graph to merge or rebase. |
| [Image Viewer](image-viewer-app/README.md) | Open images from Files or terminal links, fit them to the pane, or zoom in to inspect details. |
| [PowerMods](mods-hub-app/README.md) | Enable or disable mods, change settings, read release notes, and start an update. |
| [PowerMods Core](powermods-core-app/README.md) | Set a shared worktree directory and automate file copying and setup commands for new worktrees. |

Dock uses its own copy of Herdr’s `main` layout. Changes to the built-in layout do not carry over automatically. See the [Dock guide](dock-app/README.md) for compatibility and panel configuration.

## Optional mods and layouts

### Agents and workspaces

| Tool | What you can do |
| --- | --- |
| [Kanban](kanban-app/README.md) | Switch to a board where agents move between status columns. Select a card to open its terminal. |
| [Space Deck](space-deck-app/README.md) | Pin spaces, add notes, check Git status, and reopen recent projects from the sidebar. |
| [Repo Launcher](repo-launcher-app/README.md) | Press `Ctrl+P` to find a repository and open a terminal or agent on the selected machine. |
| [GitHub Clone](github-clone-app/README.md) | Press `Alt+G` to search GitHub and clone a repository into a new space on a local or remote machine. |
| [Agent Resume](agent-resume-app/README.md) | Resume Claude Code, Codex, Antigravity, and OpenCode sessions after a restart. |
| [Tab Namer](tab-namer-app/README.md) | Press `F2` to rename a tab or ask an agent to suggest a name from the session. |
| [TokenHound](tokenhound-app/README.md) | Check provider quotas and reset times. Requires Windows and [TokenHound](https://github.com/dougcunha/TokenHound) 0.1.16 or later. |

### Planning, code review, and CI

| Tool | What you can do |
| --- | --- |
| [Issues & PRs](issues-app/README.md) | Start an agent on a Jira or GitHub issue in a new worktree, or ask it to review a pull request. |
| [Spec Board](spec-board-app/README.md) | Track specs in `tasks/prd-*` across worktrees, edit Markdown, and start or continue a task with an agent. |
| [Visual Review](visual-review-app/README.md) | Map the files and symbols affected by a change, inspect inline diffs, and queue questions for an agent. |
| [CI Dash](ci-dash-app/README.md) | Start GitHub Actions workflows, follow jobs and steps, rerun failures, and download artifacts. |
| [Cleanup Dash](git-dash-app/README.md) | Find repositories with unpushed commits or local changes, then review, merge, or remove worktrees. |
| [Daily Log](daily-log-app/README.md) | Draft standup notes from sessions, commits, and local changes across machines. Guided setup offers Daily Log on Windows only. |

### Automation and shortcuts

| Tool | What you can do |
| --- | --- |
| [Automations](automations-app/README.md) | Run an agent on a schedule or in response to file changes, Git activity, or another agent’s status. |
| [Quick Actions](quick-actions-app/README.md) | Press `Alt+Q` to run a saved script with the current repository, branch, or space as input. |
| [Keybinds](keybinds-app/README.md) | Record shortcuts, resolve conflicts, and assign keys to Quick Actions. |
| [Skill Bundles](skill-bundles-app/README.md) | Link projects to a shared catalog of agent skills and identify missing or stale links. |

## Themes

Pick from [five light themes](light-themes-app/README.md) and [six soft dark themes](dark-themes-app/README.md). Pair one of each in Herdr Settings to follow your system appearance.

<p align="center">
  <a href="light-themes-app/README.md"><img src="light-themes-app/preview.svg" width="52%" alt="Light palettes for One Light, GitHub Light, Solarized Light, Catppuccin Latte, and Gruvbox Light"></a>
  <a href="dark-themes-app/README.md"><img src="dark-themes-app/preview.svg" width="43.5%" alt="Dark palettes for Nord, Catppuccin Frappé, Everforest Dark, Gruvbox Dark Soft, Palenight, and Zenburn"></a>
</p>

## Updates

When **Update mods** appears in the status bar, open it to review **What’s new** and choose an agent. You can also rerun the [setup prompt](SETUP-PROMPT.md) with the repository folder placeholder unchanged.

The agent compares installed files with the previous version, asks about local edits, and backs up files before replacing them. You can browse past [release notes](whats-new/) in this repository.

## License and credits

[MIT](LICENSE) © Douglas Cunha.

The Git panel builds on [Git Graph for Herdr](https://github.com/rabeeh-ta/herdr-git-graph) by rabeeh-ta. Issues & PRs builds on [Herdr Ranch](https://github.com/jslowack/herdr-ranch) by Jelle Slowack. Both projects use the MIT license. Visual Review bundles [elkjs](visual-review-app/mods/visual-review/vendor/ELK-LICENSE.md) under the EPL-2.0.
