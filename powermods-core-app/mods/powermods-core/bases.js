// Each choice carries the object ID displayed in the form. Never resolve a
// short branch name as a revision: a tag or another remote could shadow it.
const rows = (text) => text.split("\n").filter(Boolean);
const localRef = (name) => `refs/heads/${name}`;
const remoteRef = (remote, name) => `refs/remotes/${remote}/${name}`;

async function checked(git, args) {
  const result = await git(args);
  if (!result.ok) throw new Error(result.err || "Cannot read Git references.");
  return result.out;
}

async function refresh(git, remote) {
  const info = await git(["ls-remote", "--symref", "--", remote, "HEAD", "refs/heads/*"]);
  if (!info.ok) return { remote, offline: true };
  const names = new Set();
  let primary;
  for (const line of rows(info.out)) {
    const [value, ref] = line.split("\t");
    if (value.startsWith("ref: refs/heads/")) primary = value.slice(16);
    else if (ref?.startsWith("refs/heads/")) names.add(ref.slice(11));
  }
  if (names.size) {
    const fetched = await git(["fetch", "--no-tags", "--no-write-fetch-head", "--", remote,
      `+refs/heads/*:${remoteRef(remote, "*")}`]);
    if (!fetched.ok) return { remote, offline: true };
  }
  return { remote, names, primary };
}

export async function catalog(git) {
  const remotes = rows(await checked(git, ["remote"]));
  const sources = await Promise.all(remotes.map((remote) => refresh(git, remote)));
  const refs = await checked(git, ["for-each-ref", "--format=%(refname)%09%(objectname)%09%(upstream)%09%(symref)", "refs/heads", "refs/remotes"]);
  const branches = [];
  for (const line of rows(refs)) {
    const [ref, oid, upstream, symbolic] = line.split("\t");
    if (symbolic) continue;
    if (ref.startsWith("refs/heads/")) {
      branches.push({ ref, oid, upstream, name: ref.slice(11) });
      continue;
    }
    const source = sources.find((s) => ref.startsWith(remoteRef(s.remote, "")));
    if (!source) continue;
    const { remote, names, primary, offline } = source;
    const name = ref.slice(remoteRef(remote, "").length);
    if (!offline && !names.has(name)) continue;
    const highlight = name === primary && (remote === "origin" || !remotes.includes("origin"));
    branches.push({ ref, name, remote, oid, offline, highlight });
  }
  const head = await git(["rev-parse", "--verify", "HEAD"]);
  const current = (await git(["symbolic-ref", "-q", "HEAD"])).out;
  const byRef = new Map(branches.map((b) => [b.ref, b]));
  for (const b of branches) {
    if (b.remote) continue;
    const peer = byRef.get(b.upstream) ?? byRef.get(remoteRef("origin", b.name)) ?? branches.find((r) => r.remote && r.name === b.name);
    if (peer && peer.oid !== b.oid) b.diff = `differs from ${peer.remote}/${peer.name}`;
    if (b.upstream && !byRef.has(b.upstream)) b.diff = "upstream missing";
  }
  if (head.ok) branches.push({ ref: "HEAD", name: "HEAD", oid: head.out, diff: byRef.get(current)?.diff });
  return { branches, remotes, offline: sources.filter((s) => s.offline).map((s) => s.remote) };
}

async function ancestor(git, a, b) {
  return a === b || (await git(["merge-base", "--is-ancestor", a, b])).ok;
}

async function resolve(git, choice) {
  const { ref, oid, remote, name, offline } = choice;
  if (!/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(oid)) throw new Error("Refresh and choose a valid commit.");
  if (remote) {
    if (ref !== remoteRef(remote, name) || !rows(await checked(git, ["remote"])).includes(remote))
      throw new Error("The remote changed. Refresh and choose again.");
    if (!offline) {
      const fetch = await git(["fetch", "--no-tags", "--no-write-fetch-head", "--", remote, `+${localRef(name)}:${ref}`]);
      if (!fetch.ok) throw new Error("Cannot fetch the branch. Refresh to retry, check for deletion or confirm a cached copy.");
    } else if (!choice.approved) throw new Error("Confirm the cached commit before continuing offline.");
  } else if (ref !== "HEAD" && ref !== localRef(name)) throw new Error("Invalid local base.");
  const latest = await checked(git, ["rev-parse", "--verify", "--end-of-options", ref]);
  if (latest !== oid && (!remote || offline || !(await ancestor(git, oid, latest))))
    throw new Error("Branch history changed. Refresh and choose again.");
  return latest;
}

// Plan first so that the caller can compare the specification before any
// local branch moves. Existing branches advance with a compare-and-swap.
export async function planBranch(git, branch, choice) {
  if (!choice) throw new Error("Choose a worktree base or confirm an existing branch. Update the calling mod if this option is missing.");
  const ref = localRef(branch);
  const local = await git(["rev-parse", "--verify", "--quiet", ref]);
  if (choice.mode === "new") {
    if (local.ok) throw new Error("The branch exists locally. Refresh and choose again.");
    return { oid: await resolve(git, choice), create: true };
  }
  if (choice.mode !== "continue" || choice.branch !== branch) throw new Error("Confirm the work branch.");
  if (!local.ok) {
    if (!choice.remote || choice.name !== branch || choice.localOid) throw new Error("The branch disappeared. Refresh and choose again.");
    return { oid: await resolve(git, choice), create: true, track: choice.ref };
  }
  if (choice.localOid !== local.out) throw new Error("The local work branch changed. Refresh and choose again.");
  const upstream = await checked(git, ["for-each-ref", "--format=%(upstream)", ref]);
  if ((upstream && choice.ref !== upstream) || (!upstream && choice.name !== branch))
    throw new Error("The upstream changed. Refresh and choose again.");
  const target = await resolve(git, choice);
  if (await ancestor(git, target, local.out)) return { oid: local.out };
  if (!(await ancestor(git, local.out, target))) throw new Error("The work branch and its upstream diverged. Resolve the divergence before continuing.");
  return { oid: target, previous: local.out };
}

export async function addBranch(git, branch, path, plan) {
  if (!plan.create && !plan.previous && (await checked(git, ["rev-parse", "--verify", localRef(branch)])) !== plan.oid)
    throw new Error("The work branch changed. Refresh before creating the worktree.");
  if (plan.previous) await checked(git, ["update-ref", "-m", "Fast-forward work branch", localRef(branch), plan.oid, plan.previous]);
  const args = plan.create ? ["--no-track", "-b", branch, "--", path, plan.oid] : ["--", path, branch];
  await checked(git, ["worktree", "add", ...args]);
  if (plan.track) await checked(git, ["branch", "--set-upstream-to=" + plan.track, "--", branch]);
}
