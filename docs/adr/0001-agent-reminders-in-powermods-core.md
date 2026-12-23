# Host Agent Reminders in PowerMods Core

`powermods-core` hosts the persistent reminder scheduler, the shared reminder state (`shared("herdr-mods.agentReminders")`), and the reminder dialog (`part: "reminder"`), while `agent-cards` and `kanban` remain thin consumers with a lightweight fallback ticker when the core status block is absent.

## Considered Options

- **Duplicate timers and dialogs inside `agent-cards` and `kanban`:** Rejected because switching layouts or running both mods would either duplicate notifications/sounds or drift in UI behavior.
- **Create a standalone `agent-reminders-app` mod:** Rejected because `powermods-core` already runs persistently in the status bar across layouts (`main-dock` and `kanban`), owns shared cross-mod services, and avoids requiring users to add another layout block.

## Consequences

- Reminders fire reliably in any layout that mounts `powermods-core` in its status row, and command-palette actions (`Set Agent Reminder`, `Complete Agent Reminder`) work without opening a sidebar or board.
- If a user runs a custom layout without `powermods-core`, `agent-cards` and `kanban` fall back to ticking `shared("herdr-mods.agentReminders")` locally when mounted, though opening the dialog still relies on `powermods-core` being installed.
