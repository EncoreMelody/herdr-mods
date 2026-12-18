import assert from "node:assert/strict";
import { worktreeBranchOptions, worktreeRequest } from "../mods/git-client/worktree-pick.js";

const local = [
  { name: "main", current: true },
  { name: "feat/open-wt", current: false },
  { name: "feat/free", current: false },
];
const remote = [
  { name: "origin/main", remote: "origin", branch: "main" },
  { name: "origin/feat/open-wt", remote: "origin", branch: "feat/open-wt" },
  { name: "origin/feat/remote-only", remote: "origin", branch: "feat/remote-only" },
  { name: "upstream/feat/fork", remote: "upstream", branch: "feat/fork" },
];
const worktrees = [
  { path: "/repo", branch: "main", main: true },
  { path: "/wt/open", branch: "feat/open-wt", main: false },
];

const opts = worktreeBranchOptions({ local, remote, worktrees });

// ---- Existing branch list marks worktree-occupied local (and matching remote) branches as disabled
{
  const byId = new Map(opts.existing.map((x) => [x.id, x]));
  assert.equal(byId.get("local:main").disabled, true);
  assert.equal(byId.get("local:main").badge, "in worktree");
  assert.equal(byId.get("local:feat/open-wt").disabled, true);
  assert.equal(byId.get("local:feat/free").disabled, false);
  assert.equal(byId.get("local:feat/free").badge, "local");

  assert.equal(byId.get("remote:origin/main").disabled, true);
  assert.equal(byId.get("remote:origin/main").badge, "local in worktree");
  assert.equal(byId.get("remote:origin/feat/open-wt").disabled, true);

  assert.equal(byId.get("remote:origin/feat/remote-only").disabled, false);
  assert.equal(byId.get("remote:origin/feat/remote-only").badge, "remote");
  assert.match(byId.get("remote:origin/feat/remote-only").note, /tracking origin\/feat\/remote-only/);
}

// ---- Existing branches require a confirmed source, including non-origin remotes
{
  for (const pickedExisting of opts.existing) {
    const request = { mode: "existing", pickedExisting };
    assert.equal(worktreeRequest(request).ok, false);
    const choice = { mode: "continue", branch: pickedExisting.branch, remote: pickedExisting.remote };
    const result = worktreeRequest({ ...request, choice, folder: " /tmp/wt ", open: false });
    assert.equal(result.ok, !pickedExisting.disabled);
    if (result.ok) assert.deepEqual(result.values, { name: pickedExisting.branch, choice, path: "/tmp/wt", open: false });
  }
}

// ---- New branch mode requests and validation
{
  assert.equal(worktreeRequest({ mode: "new", branchName: "  ", localNames: opts.localNames }).ok, false);
  assert.equal(worktreeRequest({ mode: "new", branchName: "-bad", localNames: opts.localNames }).ok, false);
  assert.equal(worktreeRequest({ mode: "new", branchName: "has space", localNames: opts.localNames }).ok, false);
  assert.match(worktreeRequest({ mode: "new", branchName: "feat/free", localNames: opts.localNames }).error, /already exists locally/);

  assert.equal(worktreeRequest({ branchName: "new-name" }).ok, false);
  const choice = { mode: "new", ref: "refs/remotes/origin/feat/remote-only" };
  const okNew = worktreeRequest({
    mode: "new",
    branchName: "feat/from-remote",
    choice,
    folder: "",
    open: true,
    localNames: opts.localNames,
  });
  assert.deepEqual(okNew, {
    ok: true,
    values: { name: "feat/from-remote", choice, path: "", open: true },
  });
}

console.log("worktree-pick ok");
