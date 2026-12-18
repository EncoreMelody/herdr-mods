// Pure helpers for the New Worktree dialog: local/remote branch options,
// and validation before submitting the selection from BasePicker.

export function worktreeBranchOptions({ local = [], remote = [], worktrees = [] } = {}) {
  const used = new Set((worktrees ?? []).map((w) => w.branch).filter(Boolean));
  const localNames = new Set((local ?? []).map((b) => b.name));

  const existing = [
    ...(local ?? []).map((b) => {
      const disabled = used.has(b.name);
      return {
        kind: "local",
        id: `local:${b.name}`,
        name: b.name,
        branch: b.name,
        remote: null,
        localExists: true,
        disabled,
        badge: disabled ? "in worktree" : "local",
        note: disabled
          ? "Already checked out in a worktree."
          : `Checks out existing local branch ${b.name}.`,
      };
    }),
    ...(remote ?? []).map((b) => {
      const hasLocal = localNames.has(b.branch);
      const disabled = hasLocal && used.has(b.branch);
      return {
        kind: "remote",
        id: `remote:${b.name}`,
        name: b.name,
        branch: b.branch,
        remote: b.remote,
        localExists: hasLocal,
        disabled,
        badge: disabled ? "local in worktree" : "remote",
        note: disabled
          ? `Local branch ${b.branch} is already open in a worktree. Switch to New branch and start from ${b.name}.`
          : hasLocal
            ? `Local branch ${b.branch} already exists and will be checked out.`
            : `Creates local branch ${b.branch} tracking ${b.name}.`,
      };
    }),
  ];

  return { existing, localNames };
}

export function worktreeRequest({
  mode = "new",
  branchName = "",
  choice = null,
  pickedExisting = null,
  folder = "",
  open = true,
  localNames = null,
} = {}) {
  const path = String(folder ?? "").trim();
  const select = open !== false;

  if (mode === "existing") {
    if (!pickedExisting) return { ok: false, error: "Pick a local or remote branch." };
    if (pickedExisting.disabled) {
      return { ok: false, error: pickedExisting.note || "That branch is already checked out in a worktree." };
    }
    const name = pickedExisting.branch;
    if (choice?.mode !== "continue" || choice.branch !== name)
      return { ok: false, error: "Confirm the source of this work branch." };
    return { ok: true, values: { name, choice, path, open: select } };
  }

  const name = String(branchName ?? "").trim();
  if (!name) return { ok: false, error: "Branch name is empty." };
  if (name.startsWith("-") || /\s/.test(name)) {
    return { ok: false, error: 'Branch name can\'t start with "-" or contain spaces.' };
  }
  if (localNames?.has(name)) {
    return {
      ok: false,
      error: `Branch ${name} already exists locally. Switch to Existing branch to check it out, or pick another name.`,
    };
  }
  if (choice?.mode !== "new") return { ok: false, error: choice ? "Use Existing branch to continue this branch." : "Choose a base." };
  return { ok: true, values: { name, choice, path, open: select } };
}
