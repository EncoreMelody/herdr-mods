// The API that other mods call: globalThis.powermods. A mod cannot import a file of another mod (Herdr
// refuses a path outside the mod folder), but all mods share globalThis. Herdr does not document this, so
// every caller checks `version` and `alive()` first (see core.js in each mod that uses the core).
//
// Every copy of the core puts the API again in init: a reload replaces the old functions.

import { create, remove, list, locate, pathFor, preview, alive, MISSING } from "./worktree.js";
import { catalog } from "./bases.js";
import { git } from "./paths.js";
import { issueActionsAlive } from "./issue-actions.js";
import { remindersAlive, openReminderDialog, completeReminder } from "./reminders.js";
import { DAEMON_PROTOCOL, available as daemonAvailable, daemonStats, contextProbe } from "./daemon.js";

export const VERSION = 3;

const bases = (repo, on) => catalog((args) => git(repo, args, on, 60000));

export function register() {
  globalThis.powermods = {
    version: VERSION,
    alive,
    missing: MISSING,
    worktree: { bases, create, remove, list, locate, pathFor, preview },
    issueActions: { alive: issueActionsAlive },
    reminders: { alive: remindersAlive, open: openReminderDialog, complete: completeReminder },
    daemon: { protocol: DAEMON_PROTOCOL, available: daemonAvailable, stats: daemonStats, contextProbe },
  };
}
