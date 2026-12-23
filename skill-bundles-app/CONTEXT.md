# Skill Bundles

The words that the `skill-bundles` mod, its README and the link script use for agent skills in a project.

## Language

### Files

**Catalog**:
A Git repository of agent skills with a `bundles.yaml` at its root. A computer has one default Catalog (a setting). A project uses the default Catalog, or the one that `catalog:` of its Manifest names.
_Avoid_: skills repo, skill store

**Channel**:
A release track of a Catalog, backed by a Git branch. A Catalog can declare named Channels and a default Channel in `bundles.yaml`; without them, its default branch is the default Channel and any remote branch can be selected.
_Avoid_: release branch, stream, track

**Clone**:
The folder with a checkout of the Catalog, on the computer of the project (this computer, or the machine of a remote space). It is the only place where the skills have version control. Each Catalog has one Clone: the person's own clone (a setting for the default Catalog, a row of a table for another one) or, without that, a clone that the mod keeps in its cache (which follows the Catalog's active Channel). A project is never read or changed with the Clone of another Catalog.
_Avoid_: copy, checkout

**Bundle**:
A named group of skills of the Catalog, listed in `bundles.yaml`. The bundle `core` is in every project.
_Avoid_: pack, set

**Manifest**:
The `skills.yaml` of a project: the Bundles and the Sources that the project uses, and its Catalog (`catalog:`) when that is not the default one. It is committed with the project.
_Avoid_: config, skills file

**Source**:
One entry of `sources:` in the Manifest: a repository that is not the Catalog, and skills from it. A skill of the Catalog that is not in a Bundle of the project is in `skills:` of the Manifest (older files have it in `sources:` with the name of the Catalog).
_Avoid_: ad hoc bundle

**Source clone**:
A clone of a repository that is not the Catalog, which a Source (or an Extra skill) names. The mod keeps it in its cache (`cache/skill-bundles/sources/<owner>/<name>`). The mod fetches it on the timer but changes its files only when the person clicks **Update**.
_Avoid_: vendor, mirror

**Link**:
A directory junction (Windows) or a symbolic link (macOS, Linux) in an agent folder of a project (`.agents/skills`, `.claude/skills`, `.windsurf/skills`) that points to the folder of one skill in the Clone (or in a Source clone). A project has no files of a linked skill: it reads the clone.
_Avoid_: shortcut, install, copy

**Exclude block**:
The lines that the mod writes into `.git/info/exclude` of a project, one for each Link. Git does not see the Links, and the block is the record of the Links that the mod made.
_Avoid_: gitignore block

**Link script**:
`link-skills.mjs`: one Node file without dependencies that reads a project and makes its Links. The mod runs it, and a person can run it in a terminal from the Clone.

**Lock**:
The `skills-lock.json` that `npx skills` wrote in a project, before the mod used Links. The mod reads it only to find Copies.

**Curation**:
The changes of the Catalog itself, in the person's own Clone: which skill is in which Bundle, new and removed Bundles, removed skills. The tools change `bundles.yaml` and commit nothing.

**Orphan**:
A skill folder of the Clone that no Bundle lists.

### Skills in a project

**Linked skill**:
A skill that the project gets through a Link.

**Extra skill**:
A Linked skill that is not in the Manifest (a skill added for one task, or a project without a Manifest).
_Avoid_: orphan, ad hoc skill

**Local skill**:
A real skill folder that a person wrote in the project, or a link that the mod did not make. The mod removes it only when the person clicks **Remove** on it.
_Avoid_: custom skill

**Copy**:
A real skill folder that `npx skills` installed (it has a Lock entry). The mod changes it to a Link on the first action in the project.

**Backup**:
`.agents/skills-backup/<skill>`: where the mod moves a real skill folder that it replaces by a Link when it cannot prove that the folder has no changes of the person.

### States

**Linked**: the Links of the skill are there and point to the Clone.

**Missing**: the Manifest asks for the skill, but a Link is not there (or points to another place).

**Stale**: a Link that the mod made, but the Manifest no longer asks for the skill, or the Clone no longer has it. The mod offers to remove it.

**Copy**: see above. It counts as work to do.

**Conflict**: the Manifest asks for the skill, but the project has a Local skill (or a Copy that Git tracks) with that name. The Local skill wins until the person clicks **Replace by link**.

**Not in the Clone**: the Manifest asks for a skill that the Clone does not have.

**Not cloned**: a skill of a repository that is not the Catalog, and the mod has no Source clone of that repository yet (or could not clone it).

### Context

**Context footprint**:
The estimated token cost a skill adds to an agent's context, split into Always-loaded and On-demand.
_Avoid_: context size, token weight

**Always-loaded**:
The portion of a skill (`name` and `description`) included in the agent's prompt on every turn when model invocation is enabled.
_Avoid_: passive cost, header cost

**On-demand**:
The portion of a skill (`SKILL.md` body and `references/`) loaded into context only when the skill is invoked.
_Avoid_: active cost, lazy cost

**Manual skill**:
A skill with `disable-model-invocation` enabled that only enters context when explicitly invoked by the user, contributing zero Always-loaded cost.
_Avoid_: slash-only skill, hidden skill
