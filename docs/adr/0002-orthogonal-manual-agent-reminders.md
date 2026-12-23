# Keep Agent Reminders Orthogonal to OSC 7501 Status

Agent Reminders are stored independently from `AgentInfo.status` and never overwrite an agent's reported status, move Kanban cards out of their status column, or auto-complete when the user focuses the pane or the agent enters `working`.

## Considered Options

- **Move due reminders into Kanban's `Needs you` column or override status:** Rejected because it hides the session's real OSC 7501 state (such as `Idle`/`Sleeping` vs. `Working`) and risks confusion with blocked tool approvals.
- **Auto-complete reminders on pane focus or `working` status:** Rejected because briefly checking a sleeping session or triggering a small command would silently erase a follow-up before the user finished handling it.

## Consequences

- Due reminders promote cards to the top of `agent-cards` (including above the divider in `Needs you first`) and to the top of their own column in `kanban`, preserving honest status reporting while keeping due items prominent.
- Clearing a reminder requires an explicit `Complete` action (`Mark done`) or closing the agent's terminal (while reminders for agents on temporarily unavailable remote machines are preserved).
- If an agent is in `Hidden` when its reminder becomes due, it is automatically restored to the main list so the persistent card highlight is never hidden out of sight.
