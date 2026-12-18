# Herdr worktrees

Herdr mods open worktrees for agents and terminal sessions.

## Language

**Worktree base**:
The commit chosen as the starting point for a new **work branch**. It can differ from the current commit in the main checkout.
_Avoid_: Current branch, latest code

**Work branch**:
The branch that receives commits in the requested worktree. An existing work branch keeps its own history.
_Avoid_: Base branch
