# Issues & PRs

![Issues & PRs](preview.png)

2 mods for the Herdr app that show the work of the shown space next to its terminals and agents:

- **`issues`**: the issues of the space from Jira Cloud or GitHub. Each issue opens as a page. **Start agent** opens a coding agent on the issue in a new git worktree and space.
- **`prs`**: the pull requests of the space, grouped by what each one waits for (review requested, yours to fix, ready to merge). Each pull request opens as a page with its checks, files and a merge box. **Agent review** checks it out, builds, tests and reports.

Both mods only read, with five exceptions on a Jira issue page: **Comment** (and **Reply**) adds the comment that you type, **Move** moves the issue to the status that you pick (a Jira transition), **Assign to me** makes you the assignee, a click on the story points sets a new value, and **Fix version…** and **Components…** set the Fix versions and the components. They write nothing else to Jira and nothing to GitHub. **Repository components…** writes one line in `.herdr/jira.toml` of the repository (no commit). **Download** in the **Attachments** tab of a Jira issue saves files into `.jira/<issue key>/` in the folder of the space. The page shows the last 10 comments; older ones are in Jira. **Start agent** makes a local worktree and branch, and pushes nothing.

## Credits

These mods are a copy of `herdr-ranch-issues` and `herdr-ranch-prs` of [Herdr Ranch](https://github.com/jslowack/herdr-ranch) by Jelle Slowack, version 0.5.0 (commit `999eb3e`), under the [MIT license](LICENSE). Thank you, Jelle.

The changes of this kit:

- The mods are called `issues` and `prs`.
- The settings (**Order**, **Page** and the shortcut) are in the **Settings** tab of **PowerMods**, not in the cog. The cog keeps **Link space…** and **Prompts…**. Your settings of Herdr Ranch move over once.
- The kit updates the mods (**PowerMods**), so the update check of Herdr Ranch and its **Update** button are gone.
- The mods are Dock panels (`dock/panels.json`), not buttons of the `mod-buttons` layout. The **Opens in** setting is gone.
- In a dialog of the Dock, the header of the list does not repeat the name and the × of the dialog, and Esc closes the dialog also after a click in the header.
- No Linear: the issues come from Jira Cloud or GitHub.
- Extra Jira fields for the prompts: see below.

## The Jira issue page

- **Key:** the copy button next to the key in the title copies it (`C` also does).
- **Refresh:** the refresh button in the header of the page (or `R`) loads the issue again: its fields, comments and pull requests.
- **Replies:** **Reply** on a comment puts your next comment into the thread of that comment, as in Jira. The replies of a thread show under its first comment. The bar over the comment box shows the comment that you reply to; its × cancels the reply.
- **Mentions:** in the comment box, type `@` and the start of a name. A list shows the people who can see the issue or who can be assigned to it. Pick one with a click, or with ↑ ↓ and Enter or Tab. The comment mentions that person in Jira, and Jira tells them. The list opens only for an `@` at the end of the text, and it searches with the first word of the name.
- **The list:** a right-click on an issue opens a menu with **Move** (Jira only), **Open in Jira** (or GitHub), **Start agent** (when the space has a git repository) and **Copy key**. When issues have a parent (such as an Epic or a parent story), Jira fetches missing parents even when a sprint or JQL filter excludes them; a chevron next to each parent collapses or expands its subtree and shows how many issues are hidden when collapsed (`←` / `→` fold or jump to the parent, the button next to the filters collapses or expands all parents, and search temporarily expands matches). In **By priority** order, children nest under a parent that shares the same priority group; in **Backlog order**, every parent and child share the list.
- **Sprint chips** (Jira only): **Sprint** and **Next sprint**, next to the filters. **Sprint** shows only the issues of the open sprint. **Next sprint** shows only the issues of the future sprint that starts first, also when no sprint is open. A chip loads its own list, so it works when the filter of the link is `sprint in openSprints()`. A click on the chip that is on turns it off. A chip and a filter work together (**Next sprint** and **Assigned**). The commands `issues.sprint` and `issues.next-sprint` do the same from a key.
- **Repo chip** (Jira only): next to the sprint chips, off by default. Its state is global: a click on the chip (or **Repo filter on** in **PowerMods** → **Settings** → **Issues**) keeps it on or off for every space and after a restart. It shows only the open issues of the linked project that have a Jira **component** of the repository of the shown space (OR when there are several). It works with the filters and with the sprint chips, and loads a list of its own. The command `issues.repo` does the same from a key. See [Repository components](#repository-components).
- **Reopened chip and badge** (Jira only): next to the **Repo** chip, with a live count of reopened issues in the current view. Clicking **Reopened** (or running `issues.reopened`) narrows the list to reopened issues inside whichever filter is active (**All**, **Assigned**, **Created**, **Watching**, **Recent**, **Sprint**, **Next sprint**, **Repo**, and text search). An amber `reopened` pill also appears on reopened issue rows and under the title on the issue page even when the filter is off. Jira issues are detected as reopened automatically when their status (now or in history) matches `reopen`/`reabert` or when they passed through any Done-category status. You can optionally add extra status names in **PowerMods** → **Settings** → **Issues** (**Reopened statuses** and **Returned from statuses**, e.g. for QA/Review returns).

- **Under the title:** chips for the status, the type, the priority, the story points, the sprint and the due date. A high priority, the active sprint and a due date that is near or past show in color.
- **Tabs:** **Description**, a tab for each long extra field (for example **Refinement**, see below), **Attachments** (when the issue has files) and **Activity** (the comments, the changes of status, assignee and priority, and the comment box).
- **Move with required fields:** when the workflow asks for fields on a move (for example a **Fix versions** or a **Resolution**), **Move** shows a small form for them before it moves the issue. A list field (versions, resolution…) is a list to pick from; a short text or a number is a text box. A field that the form cannot fill (rich text) is made in Jira.
- **Fix versions:** **Fix version…** in the right-click menu of the Jira list, or a click on the **Fix versions** row of the Details card of a page, opens the versions of the project (in alphabetical order), with a switch **Unreleased** / **Released** / **All** (Unreleased at first) and a box that filters them by text. Check one or more and **Save** (a pick stays when the filter hides its row); unchecking all clears the field. The field must be on the edit screen of the issue in Jira.
- **Components:** **Components…** in the right-click menu of the Jira list, or a click on the **Components** row of the Details card of a page, opens the components of the project (in alphabetical order), with a box that filters them by text. An issue can have many components: check one or more and **Save**; unchecking all clears the field. As with the Fix versions, the field must be on the edit screen of the issue in Jira.
- **Full text:** a long **Description** or extra field (for example **Refinement**) shows its start with a **Show full text** button under it. The button shows the whole text in the tab; **Show less** goes back to the start. A text of up to about 2,000 characters shows whole at once. The full text is drawn in pieces, so that a very long text does not slow the page. The comments still show their start only; the rest is in Jira.
- **Attachments** (a tab, when the issue has files): each file with its size, who added it and when. **Download** saves one file, and **Download all** saves every file, into `.jira/<issue key>/` (for example `.jira/PROJ-123/`) at the root of the checkout where the shown space works now; a worktree space gets its own folder. An archive (`.zip`, `.tar`, `.tar.gz`, `.tgz`, `.tar.bz2`, `.tar.xz`; on Windows and macOS also `.7z` and `.rar`) also has **Extract**, and the tab has **Download all and extract**: the archive is saved and then extracted into a folder with its name, next to it. A file that is there already is replaced. Two files with the same name: the second one gets its Jira id in its name. The command `issues.download` (for a key in `keys.json`) saves every file of the open or the highlighted issue.
  - `curl` downloads the files. It reads your Jira sign-in from a private file that the mod deletes after each file, and sends it only to your Jira site. `tar` extracts (on Linux, `unzip` for a `.zip`).
  - The mod does not change `.gitignore`: add `.jira/` to it (or to `.git/info/exclude`) when you do not want Git to show the folder.
  - Only for a space on this computer. For a space on another machine the tab shows the files, and the buttons are off.
- **Assign to me:** next to the assignee in **Details**, when the issue is not yours. Your Jira account needs the Assign issues permission.
- **Story points:** click the value in **Details**, type a number and press Enter. An empty field clears the estimate. Esc cancels. The value can be changed only when the story points field is on the edit screen of the project.
- **Details:** the assignee, the reporter, the priority, the story points, the sprint, the fix versions, the affected versions, the components, the labels, the due date, the parent, the short extra fields and the dates. A narrow page shows the card above the tabs. A click on **Details** collapses or expands the card; every page keeps that choice.
- **Pictures:** the people show with their Jira picture, in the list too. The mod downloads only the public pictures (Atlassian's avatar host and Gravatar) to `~/.config/herdr-app/data/issues-app/avatars/`, and sends no sign-in for them. A person without a picture shows their initials.

The mod finds the Sprint and the story points fields (`Story Points` or `Story point estimate`) in the field list of the site; you set nothing.

## The pull request page

- **Under the title:** the state, and for an open pull request chips for the review (approved, changes requested, review required), the checks (failing, running, passed), the merge state (conflicts, behind the base, ready to merge) and the size (+/−). A copy button copies `owner/repo#number`.
- **Tabs:** **Description**, **Conversation** (comments, reviews, events and the merge box), **Checks** and **Files**. Keys 1 to 4.
- **Details:** the author, the reviewers with their verdict, the assignees, the labels, the branches (with a copy button), the changes, the commits and the dates. A click on **Details** collapses or expands it.
- **The list:** a right-click on a pull request opens a menu with **Open on GitHub**, **Agent review** (an open pull request, when the space has a git repository), **Copy number** and **Copy branch**. **Open** is selected by default and includes drafts. Select **All** to also see recently closed and merged pull requests.

## Repository components

Jira has no field that links an issue to a repository, so the **Repo** chip uses the **Components** field. Which components belong to a repository:

1. The `components` line in `.herdr/jira.toml` of the main checkout. Before the first `[[project]]` block it is for the whole repository (also when the project comes from **Link space** or the default project); inside a block it is for that project only and wins:

   ```toml
   components = "Billing API, Billing Worker"

   [[project]]
   site = "example.atlassian.net"
   key = "PROJ"
   ```

2. Without that line: the folder name of the main checkout (`D:\MyProjects\herdr-mods` → `herdr-mods`). Case does not matter.

You do not have to edit the file. **Repository components…** (cog of the Issues panel, or **PowerMods** → **Settings** → **Issues** → **Edit…**) lists the components of the Jira project, with search and check boxes, and saves the line. It changes only that line (or creates the file) and makes no commit: commit the file so that the whole team gets it. For a space on another machine the dialog writes with `sh` there; if that fails it shows the line to paste.

- The component list of a project is kept until you press **Reload** in the dialog. A component that is new in Jira shows after **Reload**.
- A name that the project does not have is ignored. When no name matches, the list says which names it looked for.
- With several projects in `jira.toml`, the top line goes to all of them; the dialog shows the components of the first Jira project.

## Default Jira project

A space shows the issues of, first that has one: its own link (**Link space…**), the link of another space of its repository, the repository's `.herdr/jira.toml`, the **default project**, a Jira key in its branch, its GitHub repository.

Set the default project once for all the spaces that have no link of their own:

- In **Link space…**, pick the project and, under **Use it for**, **Every space without a link (default)**. Or:
- In **PowerMods** → **Settings** → **Issues**: **Default Jira site**, **Default Jira project** and **Default JQL filter**.

A space that needs another project gets a link of its own: **Link space…** → **Only <space>**. The list header shows `(default)` when a space follows the default.

## Start agent

The **Start agent** dialog of a Jira issue starts in the **SDD flow** mode. This mode sends only this prompt, with the key of the issue:

```
/sdd-triar --jira <KEY> --modo auto
```

The agent must have the `sdd-triar` skill. The other modes are **Work on it**, **Plan first** and **Investigate only**. A GitHub issue does not have **SDD flow**: it starts in **Work on it**. To change the prompt of a mode, use the cog → **Prompts…**.

The name of the new branch is short: the key of the issue and the first words of the title, without accents (`agent/WIN-3523-pis-vendas-01-fundacao`). For a better name, click **Name with AI** above the **Branch** field. Claude Code (model `haiku`) writes it from the title of the issue; without Claude Code, Codex (model `gpt-6-luna`) writes it. This takes some seconds. **Default name** goes back. You can also type the name.

The dialog also asks where the agent runs:

- **New worktree** (the default): a new branch in a new git worktree of the repository of the shown space, in a new space. [PowerMods Core](../powermods-core-app/README.md) makes it: in its worktree folder (`~/.herdr/worktrees/<repo>/<branch>` by default), with its setup (files to copy, commands in a "setup" tab). The agent starts when the setup ends well. The core must run: its item is in the status row of the Main dock and Kanban layouts.
- **Open space · new tab**: a new tab in an open space that you pick (the shown space first), on the branch that it has now. Nothing is created in git. Pull requests always use a new worktree: their prompts check out and reset the branch.

Choose a local or refreshed remote base for each new branch. For an existing work branch, the core checks its upstream and stops if the histories diverged.

The dialog shows the repository (the main checkout of the shown space) and its branch. For an issue in a **New worktree**, **Repository** starts as the shown space's repository, marked **this space**. **Change…** opens a filter list of the repositories of the [repo-launcher](../repo-launcher-app/README.md) on the same machine (favorites and recent ones first); a click, or Enter for the first one, picks it, and the branch, the base and the `.herdr/prompts.md` follow. **Use this space's** goes back. **Default** of Model and Effort shows what the agent uses: the `model` and `effortLevel` of `~/.claude/settings.json` (Claude Code), the `model` and `model_reasoning_effort` of `~/.codex/config.toml` (Codex), else the documented default (Claude Code: the account's model, usually Opus 5.5, with medium effort). An environment variable such as `ANTHROPIC_MODEL` can still change them.

## Extra Jira fields

A Jira custom field (for example **Refinement**, with the full text of the task) can go into the Start agent prompts:

1. Open **PowerMods** → **Settings** → **Issues**.
2. In **Extra Jira fields**, type the name or the id of each field, split by commas: `Refinement` or `customfield_10545`.

Each field is a placeholder of its own in **Prompts…**: its name in lower case, with `_` for spaces and signs (`Refinement` → `{refinement}`). `{fields}` holds all of them, one `## <name>` section each, and the default prompts include it under the description. On the issue page, a long field (more than 80 characters or more than 1 line) gets a tab of its own; a short one is a row of the Details card.

## Issue Actions

Configurable **Issue Actions** let you run custom agent skills or prompts (such as populating Jira `Refinement` or `Release Notes` fields) on an issue in the current space without creating a git worktree:

- **Personal & repository config:** Personal actions, sequences, and agent defaults live in `~/.config/herdr-app/data/issues-app/actions.json` (editable via cog → **Issue actions…** or **PowerMods** → **Settings** → **Issues** → **Issue actions**). Repositories can optionally commit `.herdr/issue-actions.json`, which requires explicit approval before running and supports local per-`id` overrides without changing git.
- **Environment & skill guards:** Actions can filter by tracker, Jira site/project, issue type, status, required local skill (`SKILL.md`), and target Jira fields (`editmeta`). Actions whose fields or skills do not exist in the current environment are hidden automatically.
- **Background or interactive execution:** Background runs (`hc run --bg`, local spaces) capture output, detect `NEEDS_INPUT:` or missing target fields after completion, and offer **View log**, **Run interactively**, and **Switch to interactive** recovery. On remote spaces, background actions, sequences, and **Run all** automatically open in an interactive tab on the remote space without needing to edit the action. Filled target fields display `✓` and are skipped by **Run all**.
- **Sequences:** Chain multiple actions serially (for example Refinement → Release Notes); Jira fields reload between steps so later steps see earlier updates.

- On Windows, **Connect** in **Link space** stored the token but showed "The credential store refused it". Fixed.
- The **Mods** tab of PowerMods can turn each mod off.
- The `herdr-ranch-reviews` mod is not part of the kit: it runs Unix programs only.

## Install

The setup prompt of this repository installs the mods (item `issues-app`). By hand:

1. Copy `mods/issues/` and `mods/prs/` to `~/.config/herdr-app/mods/`.
2. Add the panels to `~/.config/herdr-app/dock/panels.json`:

   ```json
   { "id": "issues", "label": "Issues", "icon": "mods/issues/issue.svg", "mod": "issues" },
   { "id": "prs", "label": "Pull requests", "icon": "mods/prs/pr.svg", "mod": "prs", "group": "git" }
   ```

3. Add the keys to `~/.config/herdr-app/keys.json`:

   ```json
   "global": {
     "ctrl-shift-j": "mod.open:issues",
     "ctrl-shift-g": "mod.open:prs"
   },
   "mod:issues": { "ctrl-r": "issues.refresh", "ctrl-o": "issues.browser" },
   "mod:prs": { "ctrl-r": "prs.refresh", "ctrl-o": "prs.browser" }
   ```

**Needs:** [`gh`](https://cli.github.com) signed in, and `git`. `curl` for the avatars of the pull requests. A Jira Cloud site (`*.atlassian.net`) with a classic API token, only if you use Jira.

## Connect Jira

1. Create a **classic** API token at <https://id.atlassian.com/manage-profile/security/api-tokens> (not "Create API token with scopes").
2. Open the Issues panel and click the cog, then **Link space…**.
3. Select **Jira**. Type the site, your e-mail and the token, and click **Connect**.
4. Select the project and, if you want, a filter.

The token goes to the credential store of the system (Windows Credential Manager, macOS Keychain, Linux Secret Service), never to the settings of Herdr. The full guide: [Connect Jira](https://github.com/jslowack/herdr-ranch/blob/main/docs/connect-jira.md).

## What it runs

- `git` and `gh` in the folder of the space.
- `curl` for the avatars (GitHub, and the public Jira pictures), `powershell` (Windows), `security` (macOS) or `secret-tool` (Linux) for the token.
- Network: your Jira site, GitHub (through `gh`), and the hosts of the Jira pictures (`*.atl-paas.net`, `secure.gravatar.com`).
- Files: `~/.config/herdr-app/data/issues-app/` (icons, avatars and, for a moment, the token before it goes to the credential store).

More: [RECIPE.md](RECIPE.md).
