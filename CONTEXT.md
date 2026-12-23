# Herdr Mods

A collection of desktop mods, layouts, and themes that extend the Herdr desktop app with agent cards, Kanban boards, workspace panels, and shared background services.

## Language

**Agent Reminder**:
A timed follow-up attached to a live agent, with a target fire time and an optional note, that remains active until explicitly completed or the agent closes.
_Avoid_: Session timer, alarm, follow-up alert

**Scheduled Reminder**:
An Agent Reminder whose target time has not yet arrived; it counts down on the agent card and can be edited or completed early.
_Avoid_: Pending, armed

**Due Reminder**:
An Agent Reminder whose target time has passed; it alerts the user once and keeps the agent highlighted until completed or snoozed.
_Avoid_: Fired, expired, overdue

**Snooze**:
Rescheduling an active Agent Reminder to a new future time while preserving its note.

**Complete**:
Explicitly clearing a Scheduled or Due Reminder to record that the follow-up is no longer needed.
_Avoid_: Dismiss, cancel

**Day** (Daily Log):
The span from local midnight to the next midnight that the Daily Log shows; a session belongs to every day that its start-to-end span touches.
_Avoid_: Period, workday, shift

**Agent Session** (Daily Log):
One interactive conversation of Claude Code or Codex, read from its session file on a machine, whether or not it ran inside Herdr.
_Avoid_: Chat, run, terminal

**Headless Session**:
An Agent Session that a mod, an automation or a parent agent started without a person (`claude -p`, `codex exec`, a subagent); the Daily Log leaves it out by default.
_Avoid_: Background agent, bot session

**Repository Group**:
The unit of the Daily Log: one repository, keyed by its origin URL, with the sessions, commits and uncommitted changes of the day from all of its worktrees.
_Avoid_: Project, folder, workspace

**Signal**:
A fact that puts a repository into a Day: a commit by the person or an Agent Session in its folder. Uncommitted changes are not a Signal: a tool can change files in many repositories at once.
_Avoid_: Activity, event

**Other**:
The group of Agent Sessions whose folder is not in a Git repository.
_Avoid_: Misc, ungrouped
