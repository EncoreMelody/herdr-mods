# Require an explicit base for each new work branch

Starting from the main checkout or a cached remote branch can leave an agent several commits behind before work begins. Every mod using PowerMods Core must let the user choose a base for each new work branch, including terminal-only sessions, and fetch a selected remote base without moving the local base branch or touching the main checkout. Existing work branches retain their history and may advance automatically only by fast-forward from their upstream.

## Consequences

- Issues, PRs, Spec Board and Git present the choice in their creation forms. PowerMods Core validates it and returns a clear error if any caller, including an older mod, omits the choice for a new branch.
- Refresh the list when the form opens. Show HEAD and local branches alongside remote branches grouped by remote, with differences visible. Highlight the default branch of `origin` or, if absent, each remote's default. Require a fresh selection each time without a second confirmation.
- At creation, Core fetches the selected remote branch again. Use its latest commit if it advanced normally. If the branch disappeared or its history was rewritten, stop and require a new choice.
- If a fetch fails, offer a retry or show the cached ref and commit for explicit offline approval. Block that choice if no copy exists. A repository without a remote can use local bases with a notice.
- Keep a local work branch that is ahead and stop on divergence. If it has no upstream, offer same-name remote branches or local continuation. Apply the same fast-forward rule to a chosen remote for this creation only, leaving tracking configuration intact. Keep it local if none match.
- Confirm the source before tracking a remote-only work branch. Continuing a branch needs no new base.
- If the selected base lacks the Spec Board specification or contains a different version, offer to change the base or confirm copying the local specification before starting the agent.
