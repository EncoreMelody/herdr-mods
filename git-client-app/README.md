# Git for the Herdr app

![Git](preview.png)

A Herdr app mod: a Git client in one panel, for the daily work with Git. It joins the Changes panel (with a Unified / Split diff) and the commit graph of [Git Graph for Herdr](https://github.com/rabeeh-ta/herdr-git-graph) by rabeeh-ta (MIT license). The panel follows the repository of the focused terminal, also on another machine of Herdr.

The [Kanban](../kanban-app) and [Dock](../dock-app) layouts of this repository show it as their Changes panel.

## What it shows

- **Tabs (narrow side panel) / Two-pane desktop client (modal or wide view >= 820 px):**
  - In a narrow side panel (`< 820 px`), shows **Changes**, **History**, **Branches**, **Stash** and **Submodules** as tabs.
  - In the Dock/Kanban panel modal (`90% × 90%`) or any wide container (`>= 820 px`), switches to a full desktop Git workspace: a resizable left accordion sidebar (**Changes**, **Local**, **Remote**, **Stash**, **Submodules**, plus collapsible **Tags**, **Remotes** and **Worktrees**), the **History** commit graph on the top right, and a resizable two-column **Bottom Inspector** on the bottom right (for **Changes**, **Commit Details** or **Stash**). Click the top-left toggle button or press **Ctrl+B** to collapse/expand the left sidebar so the commit graph fills the full width.
  - **Changed files panel** (Settings tab of PowerMods, or the panel button in the inspector header): **Bottom** (above) or **Right (vertical)**, a column at the right of the graph. On the right, a commit shows its message in a box on top (drag the divider to resize it), then the author, the parents (click one to select it) and its files; **Changes** shows its lists with the commit box at the bottom; **Stash** shows its files. A click on a file opens its diff in a window of 80% of the main window; for Changes, the hunks stage and unstage there (not with ±w on). A bar over the files sorts them A→Z or Z→A and shows them as **Path** (folder and name) or **Tree** (folders that open and close); for a commit, **View all files** shows every file of the commit, the changed ones marked, and a click on an unchanged one shows its text at that commit.
  - In modal mode, background folder watching, periodic polling and background warming are turned off so the UI stays fast; press **F5** (or **Refresh**) for a full local refresh and **Shift+F5** (or **Fetch**) to fetch and refresh. Internal actions automatically refresh only the affected section.
- **Branch bar / Wide top bar:** the repository name in a large chip with a folder icon (and clickable submodule breadcrumb when inside a submodule), current branch, how far it is ahead (↑) and behind (↓) its upstream, and **Fetch**, **Pull**, **Push** and **Refresh** buttons. Right-click **Push** to force push with `--force-with-lease`; it asks first.
  - In a linked worktree, the chip shows the name of the main repository and a **worktree** tag, not the folder of the branch. Click the chip to show the main repository in the panel.
  - When the panel shows another checkout than the folder of the terminal (the main repository or a worktree, opened from the panel), a **Back** button comes before the chip. **Back**, or a move of the terminal focus, returns the panel to the folder of the terminal.

### Changes

- **Lists:** **Conflicts** (only during a merge, a rebase, a cherry-pick or a revert), **Staged** and **Changes** (the files that are not staged, untracked ones too). Point at a file for its buttons: **Stage**, **Unstage**, **Discard** (or **Delete** for an untracked file), **Mark resolved**. The title of a list has **Stage all**, **Unstage all** and **Discard all**. Right-click a file for the same actions, **Open file** and **Copy path**. For an untracked file, the menu also has **Ignore…**. Its dialog asks what to ignore: the file, the files with its extension in its folder only (`logs/*.log`, not in the folders under it), every file with its extension (`*.log`), or one of the folders of the file (the nearest first). The line goes into the `.gitignore` at the top of the repository, which you commit, or into `.git/info/exclude` with **Only on this machine**. For a file that Git tracks, **Stop tracking…** removes the file from Git and keeps it on disk (`git rm --cached`), then adds it to `.gitignore` or to `.git/info/exclude`; the removal is staged, so the next commit deletes the file from the repository. Discard and delete ask first.
- **Filter files:** the field over the lists shows only the files whose path matches (any case; with more words, each one must match). With the **Fuzzy** switch on, the letters match in order with gaps (`chjs` finds `changes.js`); with it off, the text matches exactly. The titles show the matches and the total (`2/12`). While a filter is on, the buttons in the title of a list, the selection and the arrow keys use only the files that match; the commit still takes every staged file. Esc or × clears the filter. In a narrow panel, `Ctrl+F` in **Changes** goes to the field. The files of a commit and of a comparison have the same field, also with **View all files**.
- **Diff:** a click on a file shows its diff under the lists: the diff of the index for a staged file, of the work tree for the others. The **Unified / Split** switch sets the view for every copy of the panel. **Expand** opens the diff in a wide dialog.
- **Hunks:** a click on the `@@` row of a hunk (or a right-click on any of its lines) opens a menu: **Stage hunk**, **Unstage hunk** or **Discard hunk**. An untracked file stages as a whole.
- **Commit box:** the message (more lines grow the box; Ctrl+Enter commits), and **Amend** (an empty box gets the last message), **Commit all** (stages every change first; not with conflicts) and **Push** (pushes after the commit). The button says what it does: `Commit 3 files`, `Amend`, `Commit all & push`.
- **AI:** writes the message from the staged changes (all the changes with Commit all) with Claude Code or Codex. You can edit the message before you commit.
- **Operation in progress:** a bar shows the operation and the number of files in conflict, with **Merge tool** and **Resolve with agent** (while there are conflicts), **Continue** (when no conflict is left) and **Abort** (asks first).
- **Merge tool:** opens the merge tool of your git config (`merge.tool`, for example Beyond Compare, VS Code or Meld) directly, with no terminal, for every file in conflict, or for the files of a right-click (**Resolve in merge tool**). It runs `git mergetool` hidden in the background. Save and close the tool: git stages the file. A file that you close without a save stays in conflict. Without `merge.tool`, a message tells you how to set it. Not for a folder on another machine.
- **Resolve with agent:** a dialog: pick an installed agent, edit the prompt (the operation, the branches and the files in conflict; the agent must not continue, commit or push), and **Start agent** (or Ctrl+Enter). The agent starts in a new tab of the shown space, in the repository. When it is done, check the files, stage them and click **Continue**.
- **File history and Blame:** in the right-click menu of a file. They show over the tabs, with **Back** (or Esc) and a History / Blame switch. History lists the commits that changed the file, also under an older name, and shows the diff of the file in the commit that you click. Blame shows each line with its commit, author and age (`uncommitted` for lines that are not committed); a click on a line shows its commit in History.

### History

- The graph of Git Graph for Herdr: a lane for each branch, labels for branches, remote branches and tags, the details and the diffs of a commit. A double-click on a label checks it out. A right-click on a commit or a label opens its actions: checkout, create branch, tag, merge, rebase, cherry-pick, revert, reset, rename, delete, push, copy.
- **Compare 2 commits:** select one commit and `Ctrl+Click` / `Cmd+Click` (or `Shift+Click`) a second commit — or right-click another commit and choose **Compare with…** — to inspect the changed files and Unified/Split diff between them in the bottom panel (`⇄ Swap` reverses the comparison direction).
- **Drag to merge.** Drag a branch or tag label (or its graph node) onto a local branch. Choose **Merge**, **Fast-forward**, or **Merge with agent…** to pick an agent and edit its instructions before it starts. **Rebase** moves the dragged local branch onto the target, which can also be a remote branch or a tag. Switching branches requires a clean working tree and leaves the updated branch checked out. Drop outside a reference to cancel.
- **All branches / Current** and **Remotes** choose what the graph shows.
- **Labels:** a branch label shows a check when it is checked out, its name, a laptop icon for the local branch and the provider's icon (GitHub, GitLab, Bitbucket, Azure DevOps or a cloud) when its remote, or the upstream it tracks, has it, with no `origin/` text; a remote-only branch shows its name and the provider's icon. The labels use the UI font. Pointing at a label shows its hint: the refs as pills with their full names, and where each branch stands against its upstream (in sync, ↑ ahead / ↓ behind, gone, or local only when it has no upstream). In a narrow Branch / Tag column the checked-out branch keeps its check first, then its remote's icon.
- **Columns:** right-click the column header to show or hide **Branch / Tag**, **Graph**, **Author**, **Commit message**, **Date / Time** and **SHA**, and to turn **Compact Graph Column** on: with the Full graph style, small dots on narrow lanes and the author avatars in a column of their own. With Branch / Tag hidden, the labels show before the message.
- **Search:** type and press Enter. Plain text searches the messages, a hash finds that commit, `author:<name>` and `path:<file>` filter by author and by file (quotes keep spaces: `path:"src/a b.js"`). Git searches the whole history; the list shows the commits without lanes. Esc or × clears it.
- The **Uncommitted changes** row opens the Changes tab.

### Branches

A filter field at the top finds branches and tags by name. Each section opens and closes with a click on its title. A click (or a right-click) on a row opens its menu.

- **Local:** the checked-out branch first (a check mark), its upstream, ↑ and ↓ (or `gone`), a green **merged** badge and its age. **merged** means that another local branch, or a remote branch other than its own copy, already holds its tip: the commits are not alone, so you can delete the branch without losing anything. Point at the badge to see which branches hold it. Menu: **Pull from <upstream>** (the checked-out branch, with the Pull setting), **Fetch <upstream> into <branch>** (another local branch: a fast-forward without a checkout; Git refuses it when the branch has commits that the upstream does not have, or when a worktree has it checked out), Checkout, Create branch from here, Rename, Delete, Merge into the current branch, Rebase the current branch on it, Push, Force push (with lease), Set upstream, Copy name. **+** makes a branch from HEAD.
- **Remote:** the remote branches, by remote. Menu: Checkout (a tracking branch), Merge, Delete on the remote, Copy name.
- **Tags:** tags with a `/` sit in folders, one for each part of the name (`app/11.2` is `11.2` in the folder `app`); a folder opens and closes with a click and shows how many tags it holds. Folders start closed, the open ones are remembered (also in the sidebar of the wide view), and a filter opens them all. Point at a tag in a folder to see its full name. Menu: Delete, Push, Copy name. **+** makes a tag at HEAD (a message makes an annotated tag).
- **Remotes:** each remote and its URL. Menu: Fetch, Rename, Change URL, Remove, Copy URL. **+** adds a remote.
- **Worktrees:** each worktree, its branch, its folder, its number of changed files and the badges `main`, `here`, `locked` and `gone`. A left or right click opens the menu: Open in the client (this panel shows that worktree), Open in a space (the space that shows that folder, else a new space), Lock or Unlock, Remove (asks; Force only when you tick it), Copy path. **+** makes a worktree through [PowerMods Core](../powermods-core-app/README.md): an existing branch, or a new branch from a local or refreshed remote base you select, in the worktree folder of the core (`~/.herdr/worktrees/<repo>/<branch>` by default) unless you type a folder, with the setup of the core, in a new space. Remove also goes through the core: it closes a space that works only in that folder. **×** prunes the worktrees whose folder is gone.

### Stash

The stashes, newest first, with their branch and age. **New stash…** stashes the uncommitted changes (a message, untracked files too). A click on a stash shows its files and the diff of a file, with **Apply**, **Pop** and **Drop…** (asks). Right-click a stash for the same menu.

**Apply only some files:** tick the files in the details of a stash (the box above them ticks all), then click **Apply N files**. Or right-click a file: **Apply this file**, or **Apply the N ticked files**. **Apply files…** in the menu of a stash opens its files. The panel applies one file at a time, so a file that cannot apply does not stop the others (`git stash apply` stops at the first):

- A file that the stash changed: its patch. When the patch does not fit, a 3-way merge, which can leave the file in conflict (fix it and stage it).
- A file that the stash kept untracked: copied, when no file is there.
- A file with changes of yours that the stash changes too is not applied: the message names it. Commit or stash your changes first.

The stash stays: drop it when all is in place.

### Submodules

Each submodule with its folder, its commit, its current branch (or `detached`), `↑`/`↓` counts, the number of changed files, and its state: `ok`, `modified`, `out of sync` (another commit than the recorded one), `uninitialized` or `conflict`. **Update all** initializes and updates every submodule (`--recursive`), **Sync** copies the URLs of `.gitmodules`, **Add…** clones a repository into a folder (the name of the repository unless you type one, and a branch if you want).

In the wide/modal sidebar, a click on a submodule opens it in the client with a clickable breadcrumb (`Parent › lib`) — returning to the parent highlights the changed submodule pointer in **Changes** — while inline row buttons and the right-click menu offer **Pull / update current branch**, **Switch branch…**, **Open in the client**, **Open in a space**, **Update to the recorded commit**, **Update from the configured branch**, **Sync the URL**, **Remove submodule…**, Copy path and Copy URL.

**Switch branch…** lists local and cached remote branches immediately (with an on-demand **Fetch** button inside the picker). Existing local branches are checked out safely and fast-forwarded (preserving unpushed local commits), remote-only branches create a real local tracking branch, and an optional checkbox updates the tracked branch in `.gitmodules`.

## Settings

In the **Settings** tab of PowerMods:

- **Diff view:** Unified or Split (`shared("git-client.view")`).
- **Pull:** Git config (what `pull.rebase` and `pull.ff` say; the default), Fast-forward only, Rebase or Merge.
- **Fetch prunes:** Fetch removes the remote branches that are gone (on by default).
- **AI program:** Auto (Claude Code when it is installed, else Codex), Claude Code or Codex.
- **AI model:** empty means `haiku` for Claude Code and `gpt-6-luna` for Codex.
- **Message format:** the same style as the last 20 commit subjects, Conventional Commits, or free.
- **Extra instructions:** text added to every request, for example `Write in English.`

The first time, the mod takes the Unified / Split choice of `changes-split` and the column widths of `git-graph`, if you had them.

## Commands

`git-client.changes`, `git-client.history`, `git-client.branches`, `git-client.stash`, `git-client.submodules`, `git-client.commit`, `git-client.fetch`, `git-client.pull`, `git-client.push`, `git-client.refresh`, `git-client.split`, `git-client.unified`, `git-client.toggle` and `git-client.toggle-sidebar`, for example from `keys.json`. They reach a copy of the panel that shows. The mod binds no key.

## Install

With an agent (Claude Code or any agent that can read files), paste this prompt:

`Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/dougcunha/herdr-mods/tree/main/git-client-app`

Or copy the folder yourself. The Herdr app must be running. Copy `mod.json` first:

```powershell
$to = "$env:USERPROFILE\.config\herdr-app\mods\git-client"
New-Item -ItemType Directory -Force $to | Out-Null
Copy-Item git-client-app\mods\git-client\mod.json $to
Copy-Item -Recurse -Force git-client-app\mods\git-client\* $to
herdr-app check $to
```

The mod has `"place": "none"`: it adds no panel by itself. In a layout of your own, set `content.mod` of the Changes block to `git-client`. Keep the block id `changes`: the tab bars find the panel by that id.

```json
{ "id": "changes", "type": "block", "content": { "mod": "git-client" } }
```

## What it runs, and its limits

- `git` through the app's `exec`, in the repository of the panel, on its machine. The reads use `--no-optional-locks` and write nothing under `.git`.
- Hunks: `git apply` with a patch. In a local repository the patch goes to a file under `~/.config/herdr-app/data/git-client/`, which the mod deletes at once. On another machine it goes through `sh -c` (a Unix machine).
- **AI:** `claude -p` or `codex exec`, only when you click **AI**. The staged diff (cut to 6,000 characters), its `--stat` and the last 20 commit subjects go to that program.
- **Open file:** the default app of the system, only on this computer.
- **Continue** runs `git <operation> --continue` with `core.editor=true`: Git keeps the message that it prepared.
- Push pushes the current branch to the remote of its upstream (else `origin`).
- Branches runs one `for-each-ref`, `remote -v`, `worktree list` and a `status` in each worktree (the first 20), when the tab shows. **New worktree** and **Remove** call PowerMods Core (its folder, its setup commands, a new space). **Open in a space** opens a Herdr space there.
- Stash shows the untracked files of a stash with git 2.32 or newer.
- The Expand dialog shows the diff only: stage hunks in the panel.
- With **Commit all**, the AI sees the changes of tracked files, not the new untracked files.
- A list shows its first 300 files; the "all" buttons act on every file.
- **Resolve with agent** starts the agent that you pick (`programs.json` `run`), with your account, in a new tab. The mod does not resolve conflicts by itself, and has no interactive rebase and no staging of single lines.
- File history shows the last 300 commits of a file; Blame reads the file as it is in the work tree.
- Submodules runs `git submodule status --recursive` and a `status` in each submodule (the first 20) when its tab shows. A submodule from a local folder needs `protocol.file.allow` in your git config (git refuses it by default).
- A menu opens at the spot of the click, also in the panel dialog of the dock.
- Tested on Windows. The `sh -c` route for another machine is tested on Windows with Git's `sh`.

## Tests

`node tests/graph.test.mjs` runs the tests of Git Graph for Herdr and the tests of the Changes, Branches and Stash tabs (`tests/changes.test.mjs`, `tests/branches.test.mjs`, `tests/phase3.test.mjs`) against throwaway repositories. On Windows, put Git's `usr\bin` in `PATH` first (the tests run `mkdir` and `sh`).

## Credit

The History tab, the menus, the dialogs and the actions are based on [Git Graph for Herdr](https://github.com/rabeeh-ta/herdr-git-graph) by rabeeh-ta, v0.3.2, MIT license (`LICENSE`). The icons are drawn after [Lucide](https://lucide.dev) (ISC license, `icons/LICENSE-lucide.txt`).
