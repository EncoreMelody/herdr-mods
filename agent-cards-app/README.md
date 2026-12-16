# Agent Cards

A Herdr app mod (`agent-cards`) that shows the agents of the sidebar as cards: one card for each agent, with a small robot that acts out the status.

![Agent Cards](preview.png)

## Quick Start

Copy and paste this prompt to your LLM agent:

`Read ~/.config/herdr-app/AGENTS.md, then add this mod: https://github.com/dougcunha/herdr-mods/tree/main/agent-cards-app`

The [Dock](../dock-app) layout (`main-dock`) shows it in its `agents` block. Install this mod before the Dock layout.

## What it shows

| Status | The robot | The pill |
| ------ | --------- | -------- |
| Working | Types on a laptop: the hands move, the head bobs and a gear turns. | `⠋ Working` (a braille spinner) |
| Idle | Sleeps: the eyes are closed and "z" letters rise. | `Sleeping` |
| Blocked | Waves an arm, shakes, and shows a `!` bubble. The card border is red. | `Needs you` |
| Done | Jumps with happy eyes and confetti. | `Done` |
| Waiting | Looks from side to side next to an hourglass. | `Waiting` |

- Each card shows the program icon, the tab (or the agent's title) on the first line, the space on the second line (with the remote machine chip on the right when remote), the time since the last status change, and a compact context window usage meter (micro-bar and percentage) on the status row for Claude Code, Codex and Antigravity sessions. Hover the context meter for the exact percentage, token counts and model. When the agent's folder is in a git repository, a **repo tag** next to the status pill shows the name of the repository (a worktree shows the name of its main repository; hover the tag for the folder). A folder outside a repository has no tag. A tab with only a number shows the name of the agent's program. Click a card to go to the agent.
- The order is the order of Herdr's own list: pinned agents first, then the ones that need you, done, working and idle. `agent.next` and `agent.prev` follow it.
- Put the pointer on a card for the **pin** button. A pinned card stays at the top and shows the pin.
- Put the pointer on a card for the **hide** button (eye-off icon). Hiding an agent moves it out of the **Agents** tab (and out of `agent.next` / `agent.prev` and the narrow rail) into the **Hidden** tab in the panel header without closing its terminal or clearing its pin. Click a hidden card to focus its terminal without restoring it, click the always-visible **eye** button on a hidden card to restore it, or click **Restore all** when 2 or more hidden cards are shown. Restoration is manual: a red dot on the **Hidden** tab alerts you if any hidden agent needs you. Hidden agents persist in `shared("herdr-mods.hiddenAgents")` and stay in sync with `kanban`. A hidden terminal stays hidden across restarts, including while its agent reconnects. Closing the terminal clears that choice.
- Put the pointer on a card for the **close** button (X). It closes the pane of the agent, like the X of a card on the Terminals tab, and ends its terminal.
- Put the pointer on a card for the **duplicate** button, as in the `kanban` mod. It opens the duplicate menu of `kanban`: start a new session of the same agent in a new tab of its space, or in a new worktree. The button shows only when `kanban` is installed and on.
- Sub-agents show under their card, one row each. Click a row to peek at the sub-agent. Click "N sub-agents" to fold them.
- **Waiting**, as in the `kanban` mod: a Claude Code agent that shows as Done or Idle while its background subagents or background shell commands still run gets the **Waiting** status. Next to the pill, the card tells what it waits for ("2 subagents · 1 command"). Put the pointer on the card and click the check to say that the agent does not wait (Claude Code can leave a finished subagent marked as waiting): the card goes back to Done or Idle until the agent takes another turn. The switch is the one of `kanban`: PowerMods → **Settings** → **Waiting status** (or **Waiting column** of `kanban`), saved in `kanban.waiting`. The check of a card also counts in `kanban`.
- A narrow sidebar (the rail) shows a number and a status dot for each agent.
- **Machine filter.** When more than one machine is available, a row of filter chips appears below the header (`All`, `Local`, and each remote machine with its count). Click a machine chip while `All` is active to focus on that machine, click other chips to multi-select several machines, or click `All` to clear the filter. A red dot on an unselected machine chip indicates an agent that needs you there. The selection applies to both the **Agents** and **Terminals** tabs (and `agent.next` / `agent.prev` order), persists in `shared("agent-cards.machines")`, and can be controlled with `herdr-app do agent-cards.machines-next` and `herdr-app do agent-cards.machines-all`.
- **Context window usage meter.** Supported sessions (**Claude Code**, **OpenAI Codex CLI**, and **Antigravity CLI**) show a compact micro-bar and occupancy percentage on the status line (neutral below the warning threshold, amber from the warning threshold, red from the critical threshold). Sessions without recorded usage yet or unsupported agents omit the meter. After `/clear` in Codex, the meter follows the new session. Codex writes nothing for a new session before its first message, so the old value stays until you send one. Then the meter goes away until the first reply, and shows the usage of the new session. When 2 or more Codex terminals work in the same folder, the meter keeps the session that it found first. Configure it in PowerMods → **Settings** → **agent-cards**:
  - **Context usage** (`agent-cards.contextUsage`, default on): turn the context meter and its log collection on or off.
  - **Remote context usage** (`agent-cards.contextRemote`, default on): turn collection and display for agents on remote machines on or off.
  - **Context warning threshold** (`agent-cards.contextWarnAt`, default `70%`, `10`–`95%`): percentage where the meter turns amber.
  - **Context critical threshold** (`agent-cards.contextCritAt`, default `90%`, `20`–`100%`): percentage where the meter turns red.
- **Needs you first.** Click the bell in the header to put the agents that need you at the top. The other cards go to the bottom of the panel, under the line "Other agents", so they do not move when an agent asks for you. Click the bell again to turn it off. The same switch is in PowerMods → **Settings** → **Needs you first**, and `herdr-app do agent-cards.needs-you` flips it.
- **Animation styles.** PowerMods → **Settings** → **Animation** sets the style of the scene on each card:
  - **Robot** (default): the robot of the table above.
  - **Retro (8-bit)**: a pixel robot on a small old screen with scan lines. It moves in hard steps: the eyes blink, the hands type over a loading bar, the "z" letters come one by one, a pixel `!` blinks, and pixel sparks show in turn.
  - **Modern**: a soft orb in the status color. Working: 2 rings turn and the orb breathes. Idle: a dim orb breathes slowly. Blocked: a ring ripples out from a `!` orb. Done: a check orb with dots that fly out. Waiting: a slow ring turns around an hourglass orb.
  - **Mainframe (cards & tape)**: the computer room of the first computers: a tape drive with 2 reels, a row of panel lamps and a punched card in the reader. Working: the reels turn, the tape goes from one reel to the other, the lamps blink and the holes of the card are punched one column at a time. Idle: the reels stand still, only the power lamp glows and "z" letters rise between the reels. Blocked: the card is stuck half out of the reader and shakes, all the lamps blink and a `!` shows. Done: the tape rewinds fast, a light runs along the lamps and the finished card jumps out. Waiting: the tape creeps on slowly next to an hourglass.

    ![The five statuses in the Mainframe style](preview-mainframe.png)

  - **Sheep (fluffy)**: a fluffy little sheep, seen from the side. Its wool stays cream in every theme. Working: it jumps a fence again and again, with dust in the status color where it takes off. Idle: it sleeps lying down in a blue nightcap, breathes slowly, and "z" letters rise. Blocked: it shakes and bleats "baa!" in a speech bubble ("mé!" when the kit language is Portuguese), with wide eyes. Done: it bounces in place with happy `^` eyes, hearts and sparkles. Waiting: it chews a blade of grass and looks from side to side next to an hourglass.

    ![The five statuses in the Sheep style](preview-sheep.png)

  `herdr-app do agent-cards.style` shows the next style.
- A style can bring its own alert sounds. When you pick a style, the cards write its sounds into Herdr's `settings.json` (`sounds.blocked`, `sounds.done`), so Herdr plays them. Every style has its own `blocked` alert sound when an agent needs you: **Robot** (`sounds/robot-blocked.mp3`), **Retro (8-bit)** (`sounds/retro-blocked.mp3`), **Modern** (`sounds/modern-blocked.mp3`), **Mainframe** (`sounds/mainframe-blocked.mp3`) and **Sheep** (`sounds/sheep-blocked.mp3`). Turning the mod off in PowerMods (or picking a style without a sound for a slot) gives the slot back to Herdr's own sound. A sound that you chose yourself (a file outside `mods/agent-cards/sounds/`) is never taken out: only a style with its own sound for that slot replaces it.
- The animations run inside Herdr (no timer redraws the panel).

To see all five robots at once, run `herdr-app do agent-cards.demo`. Run it again to show your agents.

## Where it shows

- **Dock layout.** The `agents` block of `layouts/main-dock.json` shows the cards. Turn them off in PowerMods → **Settings** → **Agent cards**. Off, the sidebar shows Herdr's own Agents list again; on, the cards come back. The Dock tab bar (`tabs-dock`) makes the change in the layout and keeps the size of the block. `tabs-dock.agent-cards` in `keys.json` flips the same setting.
- **Your own layout.** Set the mod of the agents block to `agent-cards`: `{ "id": "agents", "content": { "mod": "agent-cards" } }`. Only the Dock tab bar reads the **Agent cards** setting, so in another layout you change the block by hand.

## What it does on your machine

- It reads the agents, terminals, panes, spaces and layout of Herdr, and sets the order of `agent.next`.
- A click runs Herdr commands: `pane.focus`, `terminal.pin` and `terminal.peek`. The duplicate menu belongs to `kanban`, which runs `hc get` and `tab.new` or opens Herdr's worktree dialog.
- For the **Waiting** status, it runs `hc get <terminal> --json` for the Claude Code agents that are Done or Idle, and reads the Claude Code session files: `~/.claude*/sessions/*.json` and the transcript `~/.claude*/projects/<project>/<session>.jsonl`. It reads a transcript again only when the agent takes a new turn, or every 30 seconds while the agent waits. Turn the setting off and it reads no file.
- For local Waiting checks, a read-only Node.js process reads new transcript records after the last complete line and skips files larger than 96 MiB. Up to two transcripts are read at once per machine. Without Node.js, the mod falls back to reading local files in full.
- For **Context usage**, it runs `hc get <terminal> --json` and a batched read-only probe (`node`, with `python3`/`python` fallback for Antigravity SQLite when `node:sqlite` is absent) on turn/status changes, every 4 seconds for working agents and every 30 seconds for the full list while an agent is working (local, and remote via `exec(..., { on: machine })` when **Remote context usage** is on; paused when the window is hidden). It reads only the tail of Claude Code (`~/.claude*/projects/<project>/<session>.jsonl`) and Codex (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` or `~/.codex/sessions/...`) transcripts, and opens Antigravity conversation SQLite files (`~/.gemini/antigravity-cli/conversations/*.db` / `~/.gemini/antigravity/conversations/*.db` and `conversation_summaries.db`) strictly read-only. Turn **Context usage** off and it reads no files.
- For the **repo tag**, it runs `git rev-parse --show-toplevel --git-common-dir` once in the folder of each agent (on the agent's machine for a remote agent), and again only when the folder or its branch changes. A check that fails (machine offline, no git) is tried again after a minute.
- When you pick an animation style, it writes `sounds.blocked` and `sounds.done` in `~/.config/herdr-app/settings.json` (only those 2 keys, and only when the style changes). The last style that it wrote is in `shared("agent-cards.soundStyle")`.
- It uses no network.

## Limits

- Checked with `herdr-app check` and with screenshots of the five statuses (`agent-cards.demo`), the sub-agents, the pin and **Needs you first**. A click on the pin, on a sub-agent row, on the bell and on the duplicate button was not tested in a real session.
- **Needs you first** looks only at the status of the agent. An agent whose sub-agent needs you stays in the lower part.
- Tested only in the `main-dock` layout, on Windows. Untested: macOS, Linux, a remote machine's window, other layouts.
- `RECIPE.md` has the full brief to build it from scratch.

## Credits

- `sounds/robot-blocked.mp3`: [Alien Notification Sound.wav](https://freesound.org/people/DeVern/sounds/586055/) by DeVern, [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/), on Freesound (trimmed, normalized and made mono).
- `sounds/retro-blocked.mp3`: [8-Bit Coin Or Power Up FX For Retro Video Games](https://freesound.org/people/Cloud-10/sounds/647977/) by Cloud-10, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), on Freesound (trimmed, normalized and made mono).
- `sounds/modern-blocked.mp3`: [Airplane Chime Sound Effect.ogg](https://commons.wikimedia.org/wiki/File:Airplane_Chime_Sound_Effect.ogg) by Sharelk, [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/), on Wikimedia Commons (trimmed, normalized and made mono).
- `sounds/mainframe-blocked.mp3`: [typewriter_electric_return.wav](https://freesound.org/people/magedu/sounds/319945/) by magedu, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), on Freesound (trimmed, normalized and made mono).
- `sounds/sheep-blocked.mp3`: one goat bleat from [Herd of goats bleating.ogg](https://commons.wikimedia.org/wiki/File:Herd_of_goats_bleating.ogg) by stephan, public domain, on Wikimedia Commons (cut, faded and made mono).
