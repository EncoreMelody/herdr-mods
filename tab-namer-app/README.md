# Tab Namer

A Herdr app mod (`tab-namer`) that renames any tab (local or remote). F2,
double-clicking or right-clicking a tab in [tabs-dock](../dock-app), and the
pencil of the agent cards open a small dialog with a text field and a
**Generate with AI** button. The button reads the agent's session (or the
terminal screen via `hc read`) and asks a small, cheap model (Claude Haiku or
Codex Luna) for a name of 2 to 5 words.

![Tab Namer](preview.png)

## Why

With 5 or 6 agents in one space, the title that each agent gives itself is
often a ticket key or a generic text. After a few minutes you cannot tell which
agent does what. A tab name that says what the work is about fixes that, and
the AI writes it for you in about 10 seconds.

## What it does

- **F2** (or double-click / right-click → **Rename** on a tab in `tabs-dock`)
  opens the dialog for the tab. The field shows the tab name (empty when nobody
  named the tab). Enter saves. An empty name gives the tab its number again,
  and the cards show the agent's own title.
- **Generate with AI** reads the local Claude Code / Codex session (the first
  prompt, the last 5 prompts and the last answer, about 6,000 characters), or
  falls back to the last 120 lines of the terminal screen (`hc read`) for remote
  tabs, other agents, and terminals without a recorded session. It asks the
  model for a name and puts it in the field. You can change it before you save.
- **The pencil** on a card of the [Kanban](../kanban-app) board and of
  [Agent Cards](../agent-cards-app) opens the same dialog for that agent's tab.
- **The name stays** until you change it, also when the agent changes its own
  title or starts a new session (`/clear`, `/new`). To show the agent's own
  title again, save an empty name.

The Kanban cards show the tab name as the title of the card when a person
named the tab. The agent's own title is in the tooltip.

## What it needs

- **Agent Resume** *(optional)*: records the session id of each agent on its
  terminal (`resume.session`), which lets Tab Namer read local Claude Code /
  Codex `.jsonl` logs. Without it (or on remote tabs and plain terminals), the AI button
  still works using the terminal screen (`hc read`).
- **Claude Code or Codex** on this machine, logged in. The mod runs one of them
  once for each click:
  - `claude -p <prompt> --model haiku --no-session-persistence --tools ""`
  - `codex exec -m gpt-6-luna --skip-git-repo-check --ephemeral -s read-only <prompt>`

  The call uses your account and costs a few tokens. It does not add a session
  to your history.
- Sessions: on this machine, Claude Code reads
  `~/.claude/projects/<folder>/<session>.jsonl` and Codex reads
  `~/.codex/sessions/…/rollout-…-<session>.jsonl`. For remote tabs, other agents
  (Antigravity, OpenCode), and terminals without a recorded session, the mod
  reads the last 120 lines of the terminal (`hc read`).

## Settings

In the **Settings** tab of PowerMods (`kit.json`, key `tab-namer.settings`):

| Setting | Values | Default |
| --- | --- | --- |
| AI program | Auto, Claude Code, Codex | Auto: Claude Code when it is installed, else Codex |
| Model | any model id of that program | empty: `haiku` (Claude Code), `gpt-6-luna` (Codex) |
| Name language | Same as the session, Kit language | Same as the session |
| Shortcut | a key | F2 |

The model ids of Codex on your machine are in `~/.codex/models_cache.json`
(`slug`).

## Install

Ask your agent:

`Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/dougcunha/herdr-mods/tree/main/tab-namer-app`

Or do it by hand:

1. Copy `mods/tab-namer/` to `~/.config/herdr-app/mods/tab-namer/`. Copy
   `mod.json` first, `main.js` last.
2. Merge `keys.json` into `~/.config/herdr-app/keys.json`: `"f2":
   "mod.open:tab-namer"` in `global`. This replaces Herdr's default F2
   (`tab.rename`). Shift+F2 (`space.rename`) stays.
3. Install [Agent Resume](../agent-resume-app) *(optional)* to read local
   `.jsonl` logs.
4. Run `herdr-app check ~/.config/herdr-app/mods/tab-namer`.

## Limits

- After `/clear` or `/new`, a name about the old work stays. Rename the tab, or
  save an empty name.
- A tab named exactly like its program (for example `Claude Code`) shows the
  agent's own title, as in Herdr.
- Esc closes the dialog without a save.
