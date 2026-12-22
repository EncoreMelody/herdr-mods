# PowerDock

Keep the terminal on one display and put your panels on another: Files, Specs, Git, CI, Cleanup Dash, Pull requests, Issues, Quota, Skills, Automations, Daily, Insights and Visual Review. PowerDock follows the active terminal of the main window. All panels work with local Windows folders and with projects on another machine over SSH. For WSL or an unknown folder, Files, Specs and Git pause and show a notice.

![Files and Git in PowerDock](preview.png)

## Move and return a panel

1. Install PowerDock with the [kit setup](../SETUP-PROMPT.md) on Windows. Use Node.js 22 or later and PowerShell 7.4 or later. Update the bars and installed panels together.
2. Click **Move to PowerDock** in the title row of an open panel. The side panel and the dialog have this button. The panel moves as a tab. You can also right-click a panel button in Dock or Kanban, or a panel or view in the **Apps** menu. The menu of **Git** also moves Cleanup Dash and Pull requests. Choose **Move to PowerDock as a tab**, **Move beside** or **Move below**. The first move asks for confirmation. Selection, expanded folders, filters and scroll position may reset.
3. Drag a divider to resize a split. Click **Swap left and right** (or **Swap top and bottom**) in the header of a panel to change the sides of a split. Drag a tab to move it to the other side. A click on a moved panel in the main bar brings the companion forward.
4. Click the return arrow in the companion, or **Return to main window** in the panel menu, to show the panel in the side panel (a view goes to its tab). Click **Return as a dialog**, next to the arrow or in the menu, to open it in a dialog. Closing the companion leaves the terminal running and makes panels available locally on demand.

## Open every panel in PowerDock

Click the first button of the Panels dock until it shows **PowerDock** (Auto → Side → Modal → PowerDock), or set **Where panels open** in PowerMods. A click on a panel or a view then opens it in the companion as a tab, with no question. Files, Specs and Git open in the main window, as in Auto, when the project is in WSL or its folder is unknown. The choice shows only on Windows, while PowerDock is installed and on.

For keyboard access, bind commands such as `tabs-dock.pd-menu:files`, `kanban.pd-menu:specs` or `tabs-dock.pd-menu:changes` in Herdr. Use Up, Down or Tab and Enter in the menu. Use Tab and Enter in the confirmation dialog. Escape dismisses the overlay. During a move the menu offers cancellation. A move of Files, Specs or Git can take up to 45 seconds over a slow SSH connection. Retry after a failure, or choose **Open locally**. If ownership is uncertain, close the companion and check again before editing.

## What runs locally

Only the main bar coordinates moves. It asks the companion to open a read-only copy and waits for readiness for the same project before transferring control. An editor must flush its draft before a handoff. Hidden copies suspend watches and background work. Closing the primary ends the companion session. A layout switch keeps it alive.

The default host setting is `auto`. A compatible running PowerMods Core daemon can handle the request when `powermods-core.daemon` is enabled. Otherwise the bar starts a dedicated Node helper. The internal `power-dock.helperHost` override accepts `dedicated` for testing. The active host stays fixed during the session. Requests use authenticated HTTP on the loopback interface. PowerShell identifies the Herdr processes and positions the window.

The second process uses `~/.config/herdr-power-dock`, with NTFS junctions to the installed panel mods. Keep those junctions intact. The companion receives the active path and a snapshot of language and disabled mods. It follows the theme, the light or dark mode and the custom colors of the main window, also while it is open: it copies the theme file and writes these 3 settings in its own `settings.json`. PowerDock opens on the display where you closed it, in front of the other windows. The first time it uses a display that the main window does not use: choose **Auto**, **Portrait secondary** or **First secondary** for **First display** in PowerMods settings. A change of this setting applies to the next start.

Files, Specs and Git have their own handoff. The other panels run unchanged. For them the companion:

- shows the space and the terminal that the main window shows. An action there that opens or focuses a terminal (**Start agent**, **Go to tab**) shows that terminal in the main window. If you leave PowerDock before the terminal opens, for example while a worktree is created, the main window stays where it is.
- keeps their settings in step with the main window every 2 seconds. If both windows change the same value, the main window wins.
- shares the data folders of Issues, Daily and Insights through junctions. Automations and Skills use the folder of the main window.

Automations, issue actions, reminders and jobs stay in the window that started them, so nothing runs twice. Issue actions started in the companion stop being tracked when you close it. Visual Review keeps a cache for each window. Text typed in a form of these panels is lost when the panel moves.

## Drafts and recovery

Specs edits and Git commit messages are stored as local plaintext in `~/.config/herdr-app/data/power-dock/drafts/`. The machine, the worktree and the target identify each draft. Drafts of a project on another machine also stay on this computer. Both windows use the same revision checks. Recovery offers **Restore**, **Keep for later** and **Discard**. Restoring fills the editor. Saving a document or committing still requires your action. Review conflicts before saving.

The payload limit is 512 KiB per draft, with 768 KiB per serialized record and 16 MiB across active records. A full store or failed save can block a transfer. Keep a separate copy of the text if you see a write error. A forced exit can lose edits since the last successful flush. A successful save or commit clears only the matching revision.

## Troubleshooting

Open **Diagnostics** in PowerMods settings for recent outcomes and error codes. Logs keep up to 100 events and 64 KiB per source. They exclude raw paths and draft text. Session files contain local access tokens. Keep those files private.

To roll back, turn off **PowerDock** in PowerMods. The bars restore the local repository view and request companion shutdown. Retain the drafts folder until you have recovered any outstanding edits.

## Verification

Run from the repository root. The Windows benchmark uses isolated profiles and temporary Git repositories. It opens test windows and takes several minutes.

```powershell
node tools/sync-power-dock-client.mjs --check
node tools/sync-core-client.mjs --check
node --test tests/*.test.mjs powermods-core-app/tests/*.test.mjs power-dock-app/tests/*.test.mjs
node power-dock-app/tools/benchmark.mjs
```
