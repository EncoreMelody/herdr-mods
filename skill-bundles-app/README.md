# Skill Bundles for the Herdr app

The agent skills of the focused project, as links to one clone of your skill Catalog. Only the clone has the skill files and version control. Each project has one link for each skill: a directory junction on Windows, a symbolic link on macOS and Linux. A change in the clone shows in every project at once, and no project needs an update.

![Skill Bundles panel](preview.png)

One mod, `skill-bundles`, with 2 places:

| Place | What it shows | How to add it |
| --- | --- | --- |
| **Dock panel** | The skills of the focused project, grouped by Bundle, with their state and buttons. | An entry in `dock/panels.json` (the **Skills** button of the `main-dock` and `kanban` bars). |
| **Status bar** | `skills ✓` when all skills are linked, else the number of skills that ask for action. A click opens the panel as a dialog. | A block in the `status-row` of your layout. |

The words of this README (Catalog, Channel, Clone, Bundle, Manifest, Source, Link, Extra skill, Local skill, Copy, Backup, Context footprint, Always-loaded, On-demand, Manual skill) are defined in [CONTEXT.md](CONTEXT.md). The decisions are in [docs/adr/0002](docs/adr/0002-links-to-the-clone.md) and [docs/adr/0005](docs/adr/0005-catalog-channels.md).

## The Catalog and the Clone

A Catalog is a Git repository of agent skills with a `bundles.yaml` at its root:

```yaml
repo: your-org/agent-skills

bundles:
  core:
    description: Every project.
    skills:
      - commit
      - grill-me
  dotnet:
    description: .NET projects.
    skills:
      - csharp-tests
```

`core` is in every project. Each project commits a `skills.yaml` (the Manifest) that names its Bundles. `skills:` (optional) lists skills of the Catalog that are not in its Bundles, and `sources:` (optional) lists skills of other repositories. `catalog:` (optional) names the Catalog of the project (see [More than one Catalog](#more-than-one-catalog)).

```yaml
bundles:
  - core
  - dotnet

skills:
  - code-review

sources:
  - repo: someone/skills
    skills:
      - deslop
```

The Clone is the folder on your computer with a checkout of the Catalog: your own clone (a setting), or a clone that the mod keeps in `~/.config/herdr-app/cache/skill-bundles/`. The mod makes, for each skill of the Manifest, a link in `.agents/skills/`, `.claude/skills/` and `.windsurf/skills/` of the project (Codex, Cursor, GitHub Copilot and OpenCode read `.agents/skills`) that points to the folder of the skill in the Clone.

- The links are not committed. The mod writes one line for each link into `.git/info/exclude` of the project. It does not change `.gitignore`.
- The projects see the Clone as it is: its branch, and also its changes that are not committed. So you can test a change of a skill before you commit it.
- An edit of a skill through a link edits the Clone. In a clone of the mod's cache, the next fetch discards it. Use your own clone to edit skills.
- The Clone and the project must be on local disks of the same computer.

## States

| State | When | Action |
| --- | --- | --- |
| **Linked** | The 3 links are there and point to the Clone. | — |
| **Missing** | The Manifest asks for the skill, but a link is not there, or points to another folder (a new worktree, a new clone, a moved Clone). | **Link** |
| **Copy** | A real folder that `npx skills` installed (it is in `skills-lock.json`). | **Change to a link** (and every other action changes it too) |
| **Stale** | A link that the mod made, but the Manifest no longer asks for the skill, or the Clone no longer has it. | **Remove** |
| **Conflict** | The Manifest asks for the skill, but the project has its own folder with that name, or Git tracks the folder. The folder of the project wins. | **Replace by link** (moves the folder to the Backup, after a second click) |
| **Not in the clone** | The Manifest asks for a skill that the Clone does not have. | — |
| **Extra** | Linked, but not in the Manifest: a skill added for one task, or a project without a Manifest. | **Keep** (adds it to `skills:`, or to `sources:` for another repository), **Remove** |
| **Local** | A skill folder that you wrote in the project, or a link that the mod did not make. | **Remove** (after a second click; a link is only removed, never its target) |
| **Not cloned** | A skill of another repository, and the mod has no clone of that repository yet (it clones it at once), or could not clone it. | The refresh button tries again |

## Skills of other repositories

A Source can name a repository that is not the Catalog (`owner/repo` on GitHub, or a Git URL). The mod keeps one clone of each such repository in `~/.config/herdr-app/cache/skill-bundles/sources/<owner>/<name>` and links the skills to it. All your projects share that clone.

- The mod clones a repository when a project first names it. Until then its skills show as **Not cloned**.
- The skills of a repository have their own group in the panel, with the name of the repository.
- On the fetch interval, the mod runs `git fetch` in the clone and the group title says "N new commit(s) on the remote". The files of the clone do not change, so a skill of another person never changes without your action.
- **Update** on the group title brings the clone to its remote (`git reset --hard origin/HEAD`). Every project that links to it sees the new version.
- **Catalog** → **+ Add repo**: write a repository (`owner/repo` on GitHub, or a Git URL) and click **List skills**. The mod clones it into the cache and lets you browse, filter, inspect and link its skills (as Extra, or into `sources:` with **Keep in skills.yaml**).
- The mod owns these clones: do not edit them.

## Search, filters, Context footprint and detail inspector

The panel uses a responsive master-detail layout (`960×720` dialog; stacked navigation in narrow panes) with two tabs:

- **Project:** Shows the project's **Context footprint** budget (`Always-loaded` token sum of skills currently on disk, auto vs manual count, and pending tokens for `Missing` skills), state pills, search, filters (State, Bundle, Scripts/References/Manual), and sorting (`Grouped`, `Name`, `Always ↓`, `On-demand ↓`).
- **Catalog:** Browses all skills across the Catalog and cached Source clones (`All sources` or per source, even when no Git project is focused), with filters for project presence (`In project` / `Not in project`), Bundle (including `Without a Bundle`), attributes (`Scripts`, `References`, `Assets`, `Manual`), and sorting (`Name`, `Always ↓`, `On-demand ↓`, `Size ↓`).
- **Detail inspector:** Selecting any skill shows a fixed header (status, Bundles, **Open folder**, contextual Link/Remove/Bundles actions) and three sub-tabs:
  - **Overview:** `Always-loaded` (`0` for skills with `disable-model-invocation: true`), `On-demand` (`SKILL.md` body tokens, lines, bytes), `References` tokens, folder size/file count, full description, and frontmatter metadata.
  - **SKILL.md:** Rendered Markdown with a **Source** toggle.
  - **Files:** File list with sizes and inline read-only previews for scripts, references, and other text files.

## The curation of the Catalog

Curation is integrated into the **Catalog** tab and requires **Your own clone** (the mod discards changes in the clone of its cache):

- **Without a Bundle (N):** filter chip in the Catalog tab showing only skills that no Bundle lists.
- **Edit Bundles** and **Delete** in the detail header of a Catalog skill: toggle Bundles for that skill, create a new Bundle inline, or delete the skill folder after a second click.
- **Manage Bundles** in the Catalog source bar: create new Bundles or delete existing Bundles (except `core`).

The mod changes `bundles.yaml` line by line, so comments stay. It commits nothing: the line under the header then says that your clone has changes, with **Commit and push with <agent>**. The projects see the change at once.

## A project on another machine

A project in a space on another machine (`hc machine ls`) works too. A link must point to a folder of the same computer, so the clones are on that machine:

- **Settings:** the mod reads the settings of the Herdr app of that machine (`~/.config/herdr-app/shared.json` there). **Skill Catalog** and **Clone URL** that it does not have come from this computer. **Your own clone** and the table of own clones come only from that machine.
- **Clone:** your own clone on that machine, else a clone in `~/.config/herdr-app/cache/skill-bundles/` there. The clones of other repositories are in that cache too.
- **Script:** the mod writes `link-skills.mjs` into that cache and runs it there. That machine needs `git` and `node`; a private Catalog needs `gh auth login` or a Git credential there.
- The header shows `<project> · <machine>`. The refresh button reads the settings of that machine again.

## Release channels

A Catalog can declare release **Channels** in `bundles.yaml`, each backed by a Git branch:

```yaml
repo: your-org/agent-skills

channels:
  production:
    default: true
    description: Stable skills tested for the team.
  master:
    description: Latest skills in development.
  stable:
    branch: production
    description: Alias for production.

bundles:
  core:
    skills:
      - commit
```

- **Default Channel:** When `channels:` marks a Channel with `default: true`, the mod's cache Clone checks out that branch automatically instead of `origin/HEAD` (so pull requests can still target `master` while projects default to `production`). Without `channels:`, any Catalog still works generically using `origin/HEAD` as the default.
- **Switching Channels:** Click the branch badge in the panel header to fetch remote branches, see the Clone path, open the Clone folder or open it directly in the **Git** mod dialog (**Open in Git**, automatically syncing back on branch changes), switch between declared Channels, or expand **Other branches** to test any remote branch (`origin/*`). The choice is saved per Catalog (`skill-bundles.channels`) and shared with remote machines unless overridden there. When a non-default Channel is active, the status bar shows a colored dot next to the icon and includes the Channel in its tooltip.
- **Deleted remote branch:** If a selected branch is deleted on the remote, the mod keeps the current Clone intact, warns in the Catalog header, and offers **Switch to \<default\>**.
- **Your own clone:** The mod never changes your own Clone's branch automatically; it displays the active Channel/branch, suppresses the non-default branch warning when you are on a declared Channel branch, and lets you switch to another local or remote branch from the Channel picker when there are no uncommitted changes.

## More than one Catalog

A computer has one default Catalog (the **Skill Catalog** setting). A project can use another one: its `skills.yaml` names it.

```yaml
catalog: you/agent-skills

bundles:
  - core
```

- **Without `catalog:`** the project uses the default Catalog of the computer.
- **With `catalog:`** the mod uses a clone of that Catalog: your own clone of it (a row of **Your own clones of other Catalogs** in the settings), else a clone that the mod makes in its cache with `gh` or `git`. The name is `owner/name` of a GitHub repository.
- **A new project:** when the settings name more than one Catalog, **Use Bundles** shows them. Choose the Catalog, then its Bundles. The mod writes `catalog:` when the Catalog is not the default one.
- **Safety:** the mod and the link script never read or change a project with the clone of another Catalog. 2 Catalogs can have skills with the same name.
- `catalog:` is in the committed file, so the project uses the same Catalog on another computer and for another person.

### A repository of skills that is not a Catalog yet

A Catalog needs only a `bundles.yaml` at its root. To make one from a repository of skills that you have:

1. Add a row for it in **Your own clones of other Catalogs**: its name (`owner/name`) and the folder of your clone.
2. In a project without `skills.yaml`, click **Use Bundles** and choose that Catalog.
3. The panel says that your clone has no `bundles.yaml`. Click **Create bundles.yaml**. The mod writes the file with an empty `core` Bundle and opens the curation with the skills that have no Bundle.
4. Put each skill in a Bundle (see [The curation of the Catalog](#the-curation-of-the-catalog)), then commit and push the clone. The mod commits nothing.

## A project without `skills.yaml`

A project without a Manifest can have links too. **Add skill** links one skill of the Clone (or of another repository), and the panel shows it as Extra. Without a Catalog, **Add skill** opens the repository view. **Use Bundles** opens the Bundles of the Catalog with check boxes (`core` is always on): **Create skills.yaml and link** writes `skills.yaml` and links the skills. The skills that were linked before stay as Extra.

## Buttons

- **Link all:** makes the Missing links, changes the Copies to links and removes the Stale links. The button is off when there is nothing to do.
- **Bundles:** the Bundles of the Catalog with check boxes. **Save and apply** writes `skills.yaml`, links the skills of the new Bundles and removes the links of the Bundles that you took out.
- **Add skill:** the skills of the Clone that the project does not have, with a search field. **Link** links one skill. With **Keep in skills.yaml** off, the skill shows as Extra; with it on, the skill goes to `skills:` of `skills.yaml`.
- **Remove** on a skill of `skills:` or `sources:`: takes it out of `skills.yaml` and removes its links.
- **Catalog:** see [The curation of the Catalog](#the-curation-of-the-catalog).
- **Another repository** (in **Add skill**): see [Skills of other repositories](#skills-of-other-repositories).
- **Batch buttons on the title of a group:** **Link N** makes the Missing links of the group. The Extra group (2 or more skills) has **Keep all** and **Remove all** (after a second click). The Stale group has **Remove all**. The Local group has **Remove all** (after a second click).
- A click on the title of a group folds or unfolds it. Each copy of the panel keeps its folded groups.
- The refresh button of the header fetches the Catalog at once. The gear opens the Settings of PowerMods, on the row of Skill Bundles.

The mod writes nothing in a project when it only reads it. Only a click makes, changes or removes a link.

### Offer to link

When a project has links to make (Missing skills, Copies) or to remove (Stale links), the mod shows a toast: "Skill links of <project>: N to make, M to remove". A click on the toast applies it, as **Link all** does. The toast shows once for each set of skills. This is how a new worktree or a new clone of a project gets its links. Turn it off with **Offer to make and remove links** in the Settings.

### Copies of `npx skills`

Earlier versions of the mod installed copies with `npx skills`. The first action in a project (a click on the toast or on a button) changes every Copy to a link (a Copy of another repository when the mod has the clone of that repository):

- A Copy whose content is the content of `skills-lock.json` or of the Clone is deleted.
- A Copy with other content (your changes) moves to `.agents/skills-backup/<skill>`. The toast says how many moved.
- A Copy that Git tracks is a Conflict: the mod does not change it without **Replace by link**.
- The mod takes the changed skills out of `skills-lock.json`, and deletes the file when it is empty.
- The old block of the committed `.gitignore` (`.agents/`, `.claude/skills/`, …) stays. The line under the header shows **Remove the old block**: after it, a Local skill can be committed.

### Your own clone

The line under the header shows the Catalog, its commit and `your clone`. When the mod cannot pull your clone, the line says why and shows buttons. A button in red asks for a second click. A clone with a problem does not stop the links.

| Problem | Buttons |
| --- | --- |
| Changes that are not committed | **Stash the changes** (`git stash --include-untracked`), **Discard the changes** (`git reset --hard`, `git clean -fd`), **Commit and push with <agent>** (a new space in the clone; **Open a terminal** when no agent is installed) |
| Commits that are not pushed | **Push** |
| A branch that is not on the remote | **Push the branch** (`git push -u origin <branch>`) |
| New commits in the clone and on the remote | **Reset to the remote** (`git reset --hard origin/<branch>`), **Commit and push with <agent>** |

Each action runs in the background. The bottom of the panel shows what runs; a toast says how many skills were linked and removed, or shows the error. One action runs at a time, in all copies of the mod.

## Without Herdr: the link script

`mods/skill-bundles/link-skills.mjs` is one Node file without dependencies. It has all the rules, and the mod only shows what it reads. Its tests are in `tests/` (`node skill-bundles-app/tests/links.test.mjs`, `sources.test.mjs`, `curate.test.mjs`, `catalogs.test.mjs`). Copy it to the root of your Catalog, so that a person without Herdr (or a git hook) can link a project:

```sh
cd my-project
node ../agent-skills/link-skills.mjs            # the clone is the folder of the script
node ../agent-skills/link-skills.mjs --dry-run  # says what it would do
node ../agent-skills/link-skills.mjs --channel production  # safely switch to a channel first
```

It links the Missing skills, changes the Copies to links and removes the Stale links. It does not change a Conflict. When `skills.yaml` names a Catalog (`catalog:`) that is not the one of the clone (its `repo:` in `bundles.yaml`, or its `origin`), it stops and changes nothing: give the clone of that Catalog with `--clone`. For a Source of another repository, it clones that repository with `git clone` into `--sources <dir>` (default: `~/.config/herdr-app/cache/skill-bundles/sources`, the folder of the mod) when it is not there. Pass `--channel <name>` or `--branch <name>` to safely fetch and fast-forward/switch a clean Catalog clone before linking (refuses if there are uncommitted changes or unpushed commits). Options: `--project <dir>`, `--clone <dir>`, `--sources <dir>`, `--channel <name>`, `--branch <name>`.

## What it needs

- `git` and `node` (Node.js) on the PATH. `gh`, logged in, is optional.
- A Catalog that you can clone. A private Catalog needs `gh auth login`, or an SSH key for GitHub, or a clone URL with your credentials.

## What it runs

- `git -C <folder> rev-parse --show-toplevel` in the folder of the focused terminal, to find the project.
- `gh auth status` once, then `gh repo clone <catalog>` (or `git clone <url>`) into `~/.config/herdr-app/cache/skill-bundles/<owner>/<name>`, when you have no clone of your own. Every 15 minutes (a setting): `git fetch --prune origin` and `git reset --hard origin/<channel>` in that folder (defaulting to the Catalog's `default: true` channel branch, or `origin/HEAD`). The mod owns that folder. With your own clone: `git fetch` and, when the clone has no changes, `git merge --ff-only @{u}`.
- `node mods/skill-bundles/link-skills.mjs` on each read: it reads `bundles.yaml`, `skills.yaml`, the agent folders, `skills-lock.json` and `.git/info/exclude`, and runs `git rev-parse --git-path info/exclude` and `git ls-files` in the project. A read writes nothing.
- The same script when you click an action: it makes and removes links, deletes or moves Copies, and writes `.git/info/exclude` and `skills-lock.json`. `.gitignore` only with **Remove the old block**.
- For each repository of a project that is not the Catalog: `gh repo clone` (or `git clone`) into `~/.config/herdr-app/cache/skill-bundles/sources/` once, then `git fetch` on the fetch interval. `git reset --hard origin/HEAD` there only when you click **Update**.
- It reads and writes `skills.yaml` of the project, only when you click an action.
- For a project on another machine, it runs all of the above on that machine. It writes its `link-skills.mjs` into `~/.config/herdr-app/cache/skill-bundles/` there, and reads `~/.config/herdr-app/shared.json` there.

## Install

1. Copy `mods/skill-bundles/` to `~/.config/herdr-app/mods/skill-bundles/`. Copy `mod.json` first and `main.js` last: without `mod.json`, Herdr docks a stray copy of the mod in your layout.
2. Run `herdr-app check ~/.config/herdr-app/mods/skill-bundles`.
3. Add the places that you want (below). Herdr's own layouts are read-only: use `main-dock` and `kanban` of this kit, or clone a layout first (`herdr-app do layout.clone '{"name":"main","as":"my-main"}'`).
4. Write your Catalog (`owner/name`) in PowerMods → **Settings** → **Skill Catalog**, and the folder of your own clone, if you have one.

### Dock panel

Add this entry to `~/.config/herdr-app/dock/panels.json`. The `tabs-dock` and `kanban` bars show a **Skills** button and add the panel block by themselves.

```json
{ "id": "skills", "label": "Skills", "icon": "mods/skill-bundles/bundles.svg", "mod": "skill-bundles" }
```

Without the Dock, open the panel beside a terminal: `herdr-app do pane.split --direction right --mod skill-bundles`.

### Status bar

Add this block to the `children` of `status-row`, after the `status` block:

```json
{ "id": "skill-bundles-status", "type": "block", "content": { "mod": "skill-bundles", "props": { "part": "status" } }, "size": { "px": 90 } }
```

## Settings

The **Settings** tab of the PowerMods dialog (`mods-hub`) shows:

- **Skill Catalog:** `owner/name` of the default Catalog on GitHub. A project uses it when its `skills.yaml` has no `catalog:`.
- **Your own clone of the default Catalog (optional):** a folder with your own clone of the default Catalog. The projects link to this folder. Each time the mod fetches the Catalog, it runs `git fetch` and, when the clone has no changes that are not committed, `git merge --ff-only @{u}`. Empty: the mod keeps a clone of its own in its cache. When you change this setting, the links of each project show as Missing, and the offer points them to the new folder.
- **Your own clones of other Catalogs (optional):** a table with one row for each Catalog: its name (`owner/name`) and the folder of your own clone. Write the name, then click **Add folder…**. A row for the default Catalog wins over the setting above.
- **Clone URL (optional):** the URL for `git clone` of the default Catalog when `gh` is not logged in. Empty: `git@github.com:<owner>/<name>.git`.
- **Fetch the Catalog every:** 15 minutes by default.
- **Offer to make and remove links:** on by default. See [Offer to link](#offer-to-link).
- **Shortcut of the Skill Bundles panel:** a key for `skill-bundles.open`. Only the status bar item listens for it.
- **Language** (the kit language, `herdr-mods.lang`): English or Portuguese.

## Commands

- `skill-bundles.open`: opens the panel as a dialog (the status bar item listens).
- `skill-bundles.sync`: **Link all** in the shown panel.
- `skill-bundles.fetch`: fetches the Catalog now.
- `skill-bundles.add`: opens **Add skill** in the shown panel (the repository view without a Catalog).
- `skill-bundles.catalog`: opens the curation of the Catalog in the shown panel.
- `skill-bundles.update-offered`: applies the last toast (the toast runs it).

## Limits

- A skill is found by the name of its folder. When 2 repositories of a project have a skill with one name, the first one of the Manifest wins.
- A Source clone follows the default branch of its remote. A `#branch` in `repo:` is not used.
- Earlier versions also linked into `.codex/skills`. The next action in a project removes those links.
- The project is the Git root of the focused terminal. A worktree is its own project, with its own links; it shares `.git/info/exclude` with its repository.
- `git clean -fdx` in a project removes its links (not the skill files). The mod offers them again.
- The mod writes `skills.yaml` in its own form: comments in the file are lost.
- macOS and Linux use symbolic links. Only the junctions of Windows are tested.
- A person of your team who has no links sees no skills: they run the link script.
