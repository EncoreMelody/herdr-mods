// Git side of the Git Dash mod: finds repositories under a folder and reads
// their pending work. Port of git-pendencias.py.
import { exec, home, readTextFile, writeTextFile } from "herdr";
import { worktrees } from "./core.js";

// A mod may read files only inside the Herdr home, so the folder search runs
// as a program (`exec`): PowerShell on Windows, `find` and `sh` elsewhere.

// Folders that are never opened during the search: big, and they hold no repositories.
const SKIP = [
  "node_modules", ".venv", "venv", "__pycache__", "bin", "obj", "dist", "build",
  "target", "packages", ".idea", ".vs", ".vscode", ".gradle", ".next", ".cache",
];

// A file in the Git folder that proves an operation is running.
const OPERATIONS = {
  MERGE_HEAD: "merge",
  "rebase-merge": "rebase",
  "rebase-apply": "rebase",
  CHERRY_PICK_HEAD: "cherry-pick",
  REVERT_HEAD: "revert",
  BISECT_LOG: "bisect",
};

export const MAX_REPOS = 400;

// Long-lived branches. The panel never offers to delete them, here or on a remote.
const PROTECTED = new Set([
  "main", "master", "develop", "development", "dev", "trunk", "staging", "production", "prod", "release",
  "stable", "qa", "homolog",
]);
export const isProtected = (name) => PROTECTED.has(String(name ?? "").toLowerCase());
const MAX_MERGED = 20; // merged-branch candidates checked per repository

const isWin = () => /^[A-Za-z]:[\\/]/.test(home());
const slash = (p) => p.replace(/\\/g, "/");
/** A path in one form, to compare paths: forward slashes, no trailing slash, lower case. */
export const samePath = (p) => slash(String(p || "")).replace(/\/+$/, "").toLowerCase();

const PS_SCAN = (root, depth) => `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$root = '${root.replace(/['\u2018-\u201B]/g, "$&$&")}'
$depth = ${depth}
$max = ${MAX_REPOS}
$skip = @{}
foreach ($n in '${SKIP.join("','")}') { $skip[$n] = $true }
$marks = '${Object.keys(OPERATIONS).join("','")}'.Split(',')
if (-not [IO.Directory]::Exists($root)) { [Console]::Error.WriteLine("Folder not found: $root"); exit 2 }
$stack = New-Object System.Collections.Stack
$stack.Push(@([IO.Path]::GetFullPath($root), 0))
$count = 0
while ($stack.Count -gt 0 -and $count -lt $max) {
  $item = $stack.Pop(); $dir = $item[0]; $level = $item[1]
  $subs = @(); $git = $null
  try {
    foreach ($e in ([IO.DirectoryInfo]$dir).EnumerateFileSystemInfos()) {
      if ($e.Name -eq '.git') { $git = $e; continue }
      if ($level -lt $depth -and $e -is [IO.DirectoryInfo] -and -not $skip.ContainsKey($e.Name) -and -not ($e.Attributes -band [IO.FileAttributes]::ReparsePoint)) { $subs += $e.FullName }
    }
  } catch { if ($level -eq 0) { [Console]::Error.WriteLine($_.Exception.Message); exit 2 }; continue }
  if ($git) {
    $gitdir = $null
    if ($git -is [IO.DirectoryInfo]) { $gitdir = $git.FullName }
    else {
      try {
        $line = ([IO.File]::ReadAllText($git.FullName)).Trim()
        if ($line.StartsWith('gitdir:')) { $gitdir = [IO.Path]::GetFullPath([IO.Path]::Combine($dir, $line.Substring(7).Trim())) }
      } catch {}
    }
    $found = @()
    if ($gitdir) { foreach ($m in $marks) { if (Test-Path -LiteralPath (Join-Path $gitdir $m)) { $found += $m } } }
    [Console]::Out.WriteLine($dir + "\`t" + ($found -join ','))
    $count++
  }
  $next = $level + 1
  foreach ($s in $subs) { $stack.Push(@($s, $next)) }
}
`;

const SH_SCAN = `
prune=""
for n in ${SKIP.join(" ")}; do prune="$prune -o -name $n"; done
find "$1" -maxdepth "$2" \\( -false $prune \\) -prune -o -name .git -prune -print 2>/dev/null | head -n ${MAX_REPOS} | while IFS= read -r g; do
  d=$(dirname "$g"); o=""
  if [ -d "$g" ]; then for f in ${Object.keys(OPERATIONS).join(" ")}; do [ -e "$g/$f" ] && o="$o,$f"; done; fi
  printf '%s\\t%s\\n' "$d" "\${o#,}"
done
`;

/** Runs `fn` over `items` with at most `limit` calls at once. */
export async function mapLimit(items, limit, fn) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

/**
 * The folders under `root` (down to `depth` levels) that hold a `.git` folder or file,
 * each with the Git operations it is in the middle of. Rejects when the root is unreadable.
 */
export async function findRepos(root, depth) {
  const r = isWin()
    ? await exec("pwsh", ["-NoProfile", "-NonInteractive", "-Command", PS_SCAN(root, depth)])
    : await exec("sh", ["-c", SH_SCAN, "sh", root, String(depth + 1)]);
  if (r.code !== 0) throw new Error(r.stderr.trim().split("\n")[0] || `Could not read ${root}`);
  const repos = [];
  for (const line of r.stdout.split("\n")) {
    const [path, marks = ""] = line.replace(/\r$/, "").split("\t");
    if (!path) continue;
    const ops = [...new Set(marks.split(",").filter(Boolean).map((m) => OPERATIONS[m]))];
    repos.push({ path, operations: ops });
  }
  return repos.sort((a, b) => a.path.localeCompare(b.path));
}

/** The text after the first `n` spaces of `line` (a path can hold spaces). */
function after(line, n) {
  let at = -1;
  for (let i = 0; i < n; i++) {
    at = line.indexOf(" ", at + 1);
    if (at < 0) return "";
  }
  return line.slice(at + 1);
}

const git = (cwd, args) =>
  exec("git", ["--no-optional-locks", "-c", "core.quotepath=false", ...args], { cwd });

const HEADS = "refs/heads/";
const short = (ref) => ref.replace(/^refs\/(heads|remotes)\//, "");

/**
 * The branch that work merges into: the default branch of `origin`, else
 * origin/main, origin/master, main or master. Null when none exists.
 * `local` is the name of the local branch for `git switch`.
 */
export async function findBase(repo) {
  const refs = [];
  const h = await git(repo, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"]);
  if (h.code === 0 && h.stdout.trim()) refs.push(h.stdout.trim());
  refs.push("refs/remotes/origin/main", "refs/remotes/origin/master", "refs/heads/main", "refs/heads/master");
  for (const ref of refs) {
    const v = await git(repo, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (v.code !== 0) continue;
    const name = short(ref);
    return { ref, name, sha: v.stdout.trim(), local: ref.startsWith(HEADS) ? name : name.split("/").slice(1).join("/") };
  }
  return null;
}

/**
 * The worktrees of a repository, the main worktree first:
 * `[{ path, branch, locked, prunable }]` (`branch` is a full ref, or "" when
 * detached). `prunable`: Git knows the worktree, but its folder is gone.
 */
export async function listWorktrees(repo) {
  const w = await git(repo, ["worktree", "list", "--porcelain"]);
  if (w.code !== 0) return [];
  const out = [];
  let cur = null;
  for (const line of w.stdout.split(/\r?\n/)) {
    if (line.startsWith("worktree ")) {
      cur = { path: line.slice("worktree ".length), branch: "", locked: false, prunable: false };
      out.push(cur);
    } else if (!cur) {
      continue;
    } else if (line.startsWith("branch ")) {
      cur.branch = line.slice("branch ".length);
    } else if (line === "locked" || line.startsWith("locked ")) {
      cur.locked = true;
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      cur.prunable = true;
    }
  }
  return out;
}

/**
 * Local branches that are fully merged into `base` and were not deleted.
 * Each is `{ name, sha, current, remote, worktree }`; `remote` is `{ name, branch, sha }`
 * when the branch also exists on a remote and that copy is merged too.
 * `worktree` is `{ path, locked, prunable, dirty }` when the branch is checked
 * out in a linked worktree (not the main one): its delete removes that worktree.
 * `dirty`: the worktree has staged, modified or new files.
 *
 * A branch is left out when it is protected, is the base, is checked out in
 * the main worktree of a linked worktree, or its remote copy has commits that the base does not have.
 * A branch with no commits of its own is an ancestor of the base too. So a
 * branch counts only when it has an upstream, or its reflog shows more than
 * its creation.
 */
async function findMerged(repo, base, worktrees) {
  const linked = new Map(worktrees.slice(1).map((w) => [samePath(w.path), w]));
  const fmt = "%(refname)%09%(objectname)%09%(HEAD)%09%(worktreepath)%09%(upstream)%09%(upstream:track)%09%(upstream:remotename)%09%(upstream:remoteref)";
  const [all, mg] = await Promise.all([
    git(repo, ["for-each-ref", `--format=${fmt}`, "refs/heads", "refs/remotes"]),
    git(repo, ["for-each-ref", `--merged=${base.ref}`, "--format=%(refname)", "refs/heads", "refs/remotes"]),
  ]);
  if (all.code !== 0 || mg.code !== 0) return [];
  const refs = new Map();
  for (const line of all.stdout.split("\n")) {
    const [ref, sha, head, worktree, upstream, track, remote, remoteRef] = line.replace(/\r$/, "").split("\t");
    if (ref) refs.set(ref, { sha, head: head === "*", worktree, upstream, track, remote, remoteRef });
  }
  const merged = new Set(mg.stdout.split(/\r?\n/).filter(Boolean));
  const baseRemote = base.ref.startsWith("refs/remotes/") ? base.name.split("/")[0] : "origin";

  const found = [];
  let reflogs = 0; // reflog reads, at most 2 per possible result
  for (const ref of merged) {
    if (found.length >= MAX_MERGED) break;
    if (!ref.startsWith(HEADS)) continue;
    const name = ref.slice(HEADS.length);
    const b = refs.get(ref);
    if (!b || isProtected(name) || name === base.local || ref === base.ref) continue;
    // Checked out in a linked worktree (this one or another): its delete removes the worktree.
    // Checked out in the main worktree, seen from a linked one: the main worktree stays.
    const wt = b.worktree ? linked.get(samePath(b.worktree)) : null;
    if (b.worktree && !b.head && !wt) continue;

    // The copy of the branch on a remote: its upstream, else a branch with the same name.
    let remote = null, hasUpstream = false;
    if (b.upstream.startsWith("refs/remotes/") && b.remoteRef.startsWith(HEADS)) {
      const branch = b.remoteRef.slice(HEADS.length);
      if (b.upstream === base.ref || isProtected(branch)) {
        // Started from the base (git switch -c x origin/main): no evidence, and never touch the base.
      } else {
        hasUpstream = true;
        if (b.track !== "[gone]" && refs.has(b.upstream)) remote = { name: b.remote, branch, ref: b.upstream };
      }
    } else if (!b.upstream && refs.has(`refs/remotes/${baseRemote}/${name}`)) {
      remote = { name: baseRemote, branch: name, ref: `refs/remotes/${baseRemote}/${name}` };
      hasUpstream = true;
    }
    if (remote) {
      if (!merged.has(remote.ref)) continue; // the remote copy has more work: not finished
      remote.sha = refs.get(remote.ref).sha;
    }

    if (!hasUpstream) {
      if (++reflogs > 2 * MAX_MERGED) continue;
      const rl = await git(repo, ["reflog", "show", "--format=%gs", ref]);
      const entries = rl.code === 0 ? rl.stdout.split(/\r?\n/).filter(Boolean) : [];
      if (entries.length && entries.every((e) => e.startsWith("branch: Created from"))) continue;
    }
    let worktree = null;
    if (wt) {
      let dirty = false;
      if (!wt.prunable) {
        const st = await git(repo, ["-C", wt.path, "status", "--porcelain", "--untracked-files=normal", "--ignore-submodules=dirty"]);
        dirty = st.code !== 0 || st.stdout.trim().length > 0;
      }
      worktree = { path: wt.path, locked: wt.locked, prunable: wt.prunable, dirty };
    }
    found.push({ name, sha: b.sha, current: b.head, worktree, remote: remote && { name: remote.name, branch: remote.branch, sha: remote.sha } });
  }
  return found.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The Git steps that delete merged branch `b` of repository `r`: the remote
 * copy first, so a failed push leaves the local branch. Each delete is guarded:
 * `merge-base --is-ancestor` stops the steps when the branch is not merged
 * any more, and `--force-with-lease` refuses when the remote branch moved.
 * The current branch is left with `git switch <base>` before it is deleted.
 * A branch of a linked worktree removes that worktree first (`git worktree
 * remove`, which refuses when the worktree has changes or is locked; `git
 * worktree prune` when its folder is gone): a failed remove leaves the branch
 * here and on the remote. These steps must run in the main worktree
 * (`fixes` sets `cwd`), because the removed folder can be the card's own.
 */
export function deleteSteps(r, b) {
  const steps = [["merge-base", "--is-ancestor", `${HEADS}${b.name}`, r.base.ref]];
  if (b.worktree) steps.push(b.worktree.prunable ? ["worktree", "prune"] : ["worktree", "remove", b.worktree.path]);
  if (b.remote) {
    steps.push(["push", b.remote.name, "--delete", b.remote.branch, `--force-with-lease=${HEADS}${b.remote.branch}:${b.remote.sha}`]);
  }
  if (b.current && !b.worktree) steps.push(["switch", r.base.local]);
  steps.push(["branch", "-D", b.name]);
  return steps;
}

/**
 * Reads one repository. Never rejects: a failure goes in `error`.
 * Counts follow git-pendencias.py: `unpushed` are commits in no remote.
 */
export async function analyze({ path: repo, operations }, root, { fetch = false } = {}) {
  const rel = slash(repo.slice(root.replace(/[\\/]+$/, "").length)).replace(/^\//, "");
  const r = {
    path: repo,
    name: rel || repo.split(/[\\/]/).pop(),
    branch: "", upstream: "", ahead: 0, behind: 0, hasAb: false, remotes: [],
    unpushed: 0, byBranch: {}, stash: 0, staged: 0, modified: 0, untracked: 0, conflicts: 0,
    operations: [...operations], notes: [], files: [], error: null,
    base: null, merged: [],
    worktree: null, // { main }: this folder is a linked worktree; `main` is the path of the main worktree
  };
  try {
    if (fetch) {
      const f = await git(repo, ["fetch", "--all", "--prune", "--quiet"]).catch(() => null);
      if (!f || f.code !== 0) r.notes.push({ id: "fetchFailed" });
    }

    const st = await git(repo, [
      "status", "--porcelain=v2", "--branch", "--show-stash",
      "--ignore-submodules=dirty", "--untracked-files=normal",
    ]);
    if (st.code !== 0) {
      r.error = st.stderr.trim().split("\n").pop() || `git status exited with code ${st.code}`;
      return r;
    }

    let initial = false, hasAb = false;
    for (const line of st.stdout.split("\n")) {
      if (!line) continue;
      if (line.startsWith("# ")) {
        const p = line.split(" ");
        switch (p[1]) {
          case "branch.oid": initial = p[2] === "(initial)"; break;
          case "branch.head": r.branch = p[2]; break;
          case "branch.upstream": r.upstream = p[2]; break;
          case "branch.ab":
            hasAb = true;
            r.ahead = parseInt(p[2], 10) || 0;
            r.behind = Math.abs(parseInt(p[3], 10)) || 0;
            break;
          case "stash": r.stash = parseInt(p[2], 10) || 0; break;
        }
        continue;
      }
      const kind = line[0];
      if (kind === "1" || kind === "2") {
        const xy = line.slice(2, 4);
        const submodule = line.slice(5, 9).startsWith("S");
        if (xy[0] !== ".") r.staged += 1;
        if (xy[1] !== ".") r.modified += 1;
        let path = after(line, kind === "1" ? 8 : 9);
        if (kind === "2") path = path.split("\t")[0];
        // Only ordinary gitlink modifications can be restored to HEAD.
        const pointer = kind === "1" && submodule && /^(M[.M]|[.]M)$/.test(xy)
          && line.startsWith("160000 160000 160000 ", 10);
        r.files.push({ pointer, state: xy.replace(/\./g, " "), path, submodule });
      } else if (kind === "u") {
        r.conflicts += 1;
        r.files.push({ state: "UU", path: after(line, 10), submodule: false });
      } else if (kind === "?") {
        r.untracked += 1;
        r.files.push({ state: "??", path: line.slice(2), submodule: false });
      }
    }

    const detached = r.branch === "(detached)";
    if (detached) r.branch = "(detached HEAD)";
    const onBranch = !r.branch.startsWith("(");

    // A repository with a tracking branch has a remote. Otherwise ask Git.
    let remote = Boolean(r.upstream);
    if (!remote) {
      const rm = await git(repo, ["remote"]);
      if (rm.code === 0) r.remotes = rm.stdout.split(/\s+/).filter(Boolean);
      remote = rm.code === 0 ? r.remotes.length > 0 : true;
    }
    r.hasAb = hasAb;

    if (!remote) {
      r.notes.push({ id: "noRemote" });
    } else if (!initial) {
      // Commits of every local branch (and HEAD) that no remote branch has, by branch.
      const lg = await git(repo, ["log", "--branches", "HEAD", "--not", "--remotes", "--source", "--format=%S"]);
      if (lg.code === 0) {
        for (const ref of lg.stdout.split(/\s+/).filter(Boolean)) {
          let name = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
          if (name === "HEAD" && onBranch) name = r.branch;
          r.byBranch[name] = (r.byBranch[name] || 0) + 1;
        }
        r.unpushed = Object.values(r.byBranch).reduce((a, b) => a + b, 0);
      } else {
        r.notes.push({ id: "logFailed" });
      }
    }

    if (r.upstream && !hasAb && onBranch) r.notes.push({ id: "upstreamGone" });
    else if (remote && !r.upstream && onBranch && r.byBranch[r.branch]) r.notes.push({ id: "noUpstream" });
    if (!onBranch && r.byBranch.HEAD) r.notes.push({ id: "detachedCommits", n: r.byBranch.HEAD });
    if (r.ahead > (r.byBranch[r.branch] || 0)) r.notes.push({ id: "aheadOfUpstream", n: r.ahead });
    const others = Object.entries(r.byBranch).filter(([k]) => k !== r.branch && k !== "HEAD").sort((a, b) => b[1] - a[1]);
    if (others.length) r.notes.push({ id: "otherBranches", text: others.map(([k, v]) => `${k} (${v})`).join(", ") });

    const worktrees = await listWorktrees(repo);
    if (worktrees.length && samePath(worktrees[0].path) !== samePath(repo)) r.worktree = { main: worktrees[0].path };
    if (!initial) {
      r.base = await findBase(repo);
      if (r.base) r.merged = await findMerged(repo, r.base, worktrees);
    }
  } catch (e) {
    r.error = String(e?.message || e);
  }
  return r;
}

/** True when the repository has something to do. */
export function pending(r) {
  return Boolean(
    r.unpushed || r.stash || r.staged || r.modified || r.untracked || r.conflicts || r.operations.length
    || r.merged.length || r.notes.some((n) => n.id === "noRemote" || n.id === "aheadOfUpstream"),
  );
}

/**
 * What the panel can do for a repository.
 * `auto`: safe fixes the panel runs after a confirmation. Each has `id` and,
 * except `commit` (its steps need a message), the Git `steps` to run.
 * `manual`: problems that need a person; the panel only opens a terminal.
 * A fix is safe when Git refuses on its own instead of losing work:
 * `push` only when the branch is not behind, `pull` only as `--ff-only`.
 * `inUse(path)`: true when a terminal works inside that folder (a worktree
 * that a terminal uses cannot be removed on Windows).
 */
export function fixes(r, inUse = () => false) {
  const auto = [], manual = [];
  if (r.error) return { auto, manual: ["error"], merged: [] };
  // Merged branches: one delete fix per branch. `fix` is null and `blocked`
  // says why when the delete must wait. `cwd`: where the steps run (the main
  // worktree, when this card is a linked worktree). `removes`: the worktree folders that go away.
  const busy = r.conflicts || r.operations.length;
  const merged = r.merged.map((b) => {
    const w = b.worktree;
    const blocked = busy ? "busy"
      : w ? (w.locked ? "locked" : w.dirty ? "dirty" : !w.prunable && inUse(w.path) ? "inUse" : "")
      : b.current && (r.staged || r.modified) ? "dirty" : "";
    const fix = blocked ? null : {
      id: "delete", branch: b.name, worktree: w ? w.path : null,
      cwd: r.worktree ? r.worktree.main : null, removes: w && !w.prunable ? [w.path] : [], steps: deleteSteps(r, b),
    };
    return { branch: b, fix, blocked };
  });
  if (r.conflicts) manual.push("conflicts");
  if (r.operations.length) manual.push("operation");
  const onBranch = Boolean(r.branch) && !r.branch.startsWith("(");
  if (!onBranch) manual.push("detached");
  if (!manual.length) {
    if (r.staged || r.modified || r.untracked) auto.push({ id: "commit" });
    if (r.upstream && r.hasAb) {
      if (r.ahead && r.behind) manual.push("diverged");
      else if (r.ahead) auto.push({ id: "push", steps: [["push"]] });
      else if (r.behind) auto.push({ id: "pull", steps: [["pull", "--ff-only"]] });
    } else if (r.upstream) {
      // A merged branch whose upstream is gone needs no hand work: its delete (or worktree remove) is the fix.
      if (!r.merged.some((b) => b.current)) manual.push("upstreamGone");
    } else if (r.byBranch[r.branch]) {
      const remote = r.remotes.includes("origin") ? "origin" : r.remotes.length === 1 ? r.remotes[0] : "";
      if (remote) auto.push({ id: "publish", remote, steps: [["push", "-u", remote, r.branch]] });
      else manual.push("manyRemotes");
    }
  }
  if (r.notes.some((n) => n.id === "noRemote")) manual.push("noRemote");
  if (r.stash) manual.push("stash");
  if (r.notes.some((n) => n.id === "otherBranches")) manual.push("otherBranches");
  return { auto, manual, merged };
}

/** The Git steps of a commit. `mode`: "staged", "tracked" (git add -u) or "all" (git add -A). */
export function commitSteps(mode, message) {
  const add = mode === "all" ? [["add", "-A"]] : mode === "tracked" ? [["add", "-u"]] : [];
  return [...add, ["commit", "-m", message]];
}

export function pointersOnly(r) {
  return !r.error && !r.behind && !r.ahead && !r.notes.length
    && r.files.length > 0 && r.files.every((f) => f.pointer)
    && !pending({ ...r, staged: 0, modified: 0 });
}

export function resetPointerSteps(files) {
  const pointers = files.filter((f) => f.pointer);
  if (!pointers.length) return [];
  const staged = pointers.filter((f) => f.state[0] === "M").map((f) => f.path);
  return [
    ...(staged.length ? [["--literal-pathspecs", "restore", "--staged", "--", ...staged]] : []),
    ["--literal-pathspecs", "submodule", "update", "--checkout", "--", ...pointers.map((f) => f.path)],
  ];
}

/** Git steps for a submodule pointer: "remote" updates to its remote branch, "reset" returns to the recorded commit. */
export function submoduleSteps(file, mode) {
  if (mode === "remote") return [["submodule", "update", "--init", "--remote", "--recursive", "--", file.path]];
  const staged = file.state[0] !== " ";
  return [
    ...(staged ? [["restore", "--staged", "--", file.path]] : []),
    ["submodule", "update", "--init", "--recursive", "--", file.path],
  ];
}

/** Git steps to discard a tracked file's changes or delete an untracked file/folder. */
export function discardSteps(file) {
  if (file.state === "??") return [["clean", "-f", "-d", "--", file.path]];
  if (file.state[0] === "A") return [["rm", "--cached", "-f", "--", file.path], ["clean", "-f", "-d", "--", file.path]];
  if (file.state[0] !== " ") return [["restore", "--staged", "--worktree", "--", file.path]];
  return [["restore", "--worktree", "--", file.path]];
}

const ignoreEscape = (text) => String(text).replace(/[\\*?[]/g, "\\$&").replace(/ $/, "\\ ");
const ignoreLine = (path, dir = false) => `/${ignoreEscape(path)}${dir ? "/" : ""}`;

/** Ignore patterns offered for an untracked path: the item, its extension (in this folder and everywhere), and parent folders. */
export function ignoreChoices(path) {
  const isDir = String(path).endsWith("/");
  const clean = String(path).replace(/\/+$/, "");
  const parts = clean.split("/"), name = parts.pop(), dir = parts.join("/");
  const dot = !isDir ? name.lastIndexOf(".") : -1, ext = dot > 0 ? name.slice(dot + 1) : "";
  const parents = parts.map((_, i) => parts.slice(0, i + 1).join("/")).reverse();
  return [
    { value: "file", label: isDir ? `${name}/` : name, kind: isDir ? "ignoreFolder" : "ignoreFile", line: ignoreLine(clean, isDir) },
    ...(ext ? [
      { value: "extdir", label: `${dir ? `${dir}/` : "/"}*.${ext}`, kind: "ignoreExtDir", line: `${dir ? ignoreLine(dir) : ""}/*.${ignoreEscape(ext)}` },
      { value: "ext", label: `*.${ext}`, kind: "ignoreExt", line: `*.${ignoreEscape(ext)}` },
    ] : []),
    ...parents.map((d) => ({ value: `dir:${d}`, label: `${d}/`, kind: "ignoreParent", line: ignoreLine(d, true) })),
  ];
}

/** Appends `line` to `<repo>/.gitignore` or the repository's `info/exclude`, skipping duplicates. */
export async function addIgnoreLine(repo, line, where) {
  const shortName = where === "exclude" ? ".git/info/exclude" : ".gitignore";
  let file = `${repo.replace(/[\\/]+$/, "")}/.gitignore`;
  if (where === "exclude") {
    const r = await git(repo, ["rev-parse", "--path-format=absolute", "--git-path", "info/exclude"]);
    if (r.code !== 0 || !r.stdout.trim()) return { ok: false, out: r.stderr.trim() || "Cannot find .git/info/exclude" };
    file = r.stdout.trim();
  }
  try {
    const text = await readTextFile(file).catch(() => null);
    if (text != null && text.split(/\r?\n/).includes(line)) return { ok: true, existed: true, file: shortName };
    const base = text ?? "", eol = base.includes("\r\n") ? "\r\n" : "\n";
    await writeTextFile(file, `${base}${base && !base.endsWith("\n") ? eol : ""}${line}${eol}`, text);
    return { ok: true, existed: false, file: shortName };
  } catch (e) {
    return { ok: false, out: String(e?.message || e) };
  }
}

/** The command line of one step, for the confirmation text. */
export const show = (step) => ["git", ...step.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a))].join(" ");

/**
 * Runs `steps` in `repo`, one after the other, and stops at the first failure.
 * Never rejects. `failed` is the step that failed, so it can run again in a terminal.
 * `done`: how many steps ended well.
 * `exec` gives Git no input and stops it after 30 s: a password prompt fails here.
 */
export async function runSteps(repo, steps) {
  let out = "";
  for (const [i, step] of steps.entries()) {
    // A worktree remove goes through PowerMods Core (see core.js): the one place that removes worktrees.
    const res = step[0] === "worktree" && step[1] === "remove" ? await removeViaCore(repo, step[2])
      : await exec("git", ["-c", "core.quotepath=false", ...step], { cwd: repo })
        .catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message || e) }));
    out = `${res.stdout}\n${res.stderr}`.trim();
    if (res.code !== 0) return { ok: false, out: out || `${show(step)}: exit ${res.code}`, failed: step, done: i };
  }
  return { ok: true, out, done: steps.length };
}

/** `git worktree remove <path>` by PowerMods Core, as an exec result. The panel blocks a folder in use, so no space closes. */
async function removeViaCore(repo, path) {
  try {
    await worktrees().remove({ repo, path, closeSpace: false });
    return { code: 0, stdout: "", stderr: "" };
  } catch (e) {
    return { code: 1, stdout: "", stderr: String(e?.message || e) };
  }
}

/** The worktree folders in `removes` whose `worktree remove` step is among the first `done` steps. */
export function removedBy(steps, done, removes) {
  const ran = steps.slice(0, done).filter((s) => s[0] === "worktree" && s[1] === "remove");
  return removes.filter((p) => ran.some((s) => samePath(s[2]) === samePath(p)));
}

/** Higher is more urgent. */
export function severity(r) {
  if (r.conflicts || r.operations.length) return 5;
  if (r.unpushed) return 4;
  if (r.staged || r.modified) return 3;
  if (r.untracked) return 2;
  if (r.stash || r.merged.length) return 1;
  return 0;
}
