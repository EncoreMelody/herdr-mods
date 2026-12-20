// Reads of the Branches and Stash tabs, with no herdr imports so node can test them: branches,
// remote branches and tags in one for-each-ref, the remotes, the worktrees and the stashes.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "5m", "3h", "2d", "Mar 4", "Mar 2024".
export function ago(seconds, now = Date.now()) {
  if (!seconds) return "";
  const s = now / 1000 - seconds;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d`;
  const d = new Date(seconds * 1000);
  return d.getFullYear() === new Date(now).getFullYear() ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

// One line per ref, its fields split by NUL. creatordate works for commits and annotated tags.
const FIELDS = ["%(refname)", "%(objectname)", "%(upstream:short)", "%(upstream:track)", "%(creatordate:unix)", "%(HEAD)", "%(contents:subject)"];
export const refsArgs = () => ["for-each-ref", "--sort=-creatordate", `--format=${FIELDS.join("%00")}`, "refs/heads", "refs/remotes", "refs/tags"];

export function parseTrack(track) {
  const t = String(track ?? "");
  return { gone: t.includes("gone"), ahead: Number(/ahead (\d+)/.exec(t)?.[1] ?? 0), behind: Number(/behind (\d+)/.exec(t)?.[1] ?? 0) };
}

export function parseRefs(text) {
  const out = { local: [], remote: [], tags: [] };
  for (const line of String(text ?? "").split("\n")) {
    const [ref, hash, upstream, track, time, head, ...subject] = line.split("\0");
    if (!ref || !hash) continue;
    const base = { hash, time: Number(time) || 0, subject: subject.join("\0") };
    if (ref.startsWith("refs/heads/")) out.local.push({ ...base, name: ref.slice(11), upstream: upstream || null, ...parseTrack(track), current: head === "*" });
    else if (ref.startsWith("refs/remotes/")) {
      const name = ref.slice(13), slash = name.indexOf("/");
      if (slash < 0 || name.endsWith("/HEAD")) continue;
      out.remote.push({ ...base, name, remote: name.slice(0, slash), branch: name.slice(slash + 1) });
    } else if (ref.startsWith("refs/tags/")) out.tags.push({ ...base, name: ref.slice(10) });
  }
  // The checked-out branch first, then the newest.
  out.local.sort((a, b) => Number(b.current) - Number(a.current));
  return out;
}

// Tags as folders split on "/": "app/11.2" sits in the folder "app" (named "11.2" there). Folders keep the
// order of their newest tag, the tags keep their order. Each folder counts all the tags under it.
export function buildTagTree(tags = []) {
  const root = { dirs: new Map(), tags: [] };
  for (const tag of tags) {
    const parts = String(tag?.name ?? "").split("/").filter(Boolean);
    if (!parts.length) continue;
    let node = root, path = "";
    for (const part of parts.slice(0, -1)) {
      path = path ? `${path}/${part}` : part;
      let dir = node.dirs.get(part);
      if (!dir) { dir = { name: part, path, dirs: new Map(), tags: [], count: 0 }; node.dirs.set(part, dir); }
      dir.count++;
      node = dir;
    }
    node.tags.push({ tag, leaf: parts[parts.length - 1] });
  }
  return root;
}

// What the Tags tree shows in at most `limit` rows: folders first, then tags, opening the folders in `open`
// (every folder while `filtering`). items: { dir, depth, open } for a folder, { tag, leaf, depth } for a tag.
// hidden: the tags past the limit, which no click can reach (a closed folder's tags are not hidden).
export function tagTreePlan(tags, { open = new Set(), filtering = false, limit = Infinity } = {}) {
  const items = [];
  let hidden = 0;
  const walk = (node, depth) => {
    for (const dir of node.dirs.values()) {
      if (items.length >= limit) { hidden += dir.count; continue; }
      const isOpen = filtering || open.has(dir.path);
      items.push({ dir, depth, open: isOpen });
      if (isOpen) walk(dir, depth + 1);
    }
    for (const x of node.tags) {
      if (items.length >= limit) { hidden++; continue; }
      items.push({ ...x, depth });
    }
  };
  walk(buildTagTree(tags), 0);
  return { items, hidden };
}

// The branches that already hold a commit: `git for-each-ref --contains <hash>` over the local and the
// remote branches. A branch whose tip is in another branch is merged there: deleting it loses no commit.
export const containArgs = (hash) => ["for-each-ref", "--format=%(refname)", "--contains", hash, "refs/heads", "refs/remotes"];
// Fast batch equivalent for a whole repository: one call per target ref (HEAD + default branch).
export const mergedRefsArgs = (targetRef) => ["for-each-ref", "--merged", targetRef, "--format=%(refname:short)", "refs/heads"];

export function defaultBranchTarget(local = [], remote = []) {
  for (const name of ["origin/main", "origin/master"]) {
    if (remote.some((b) => b.name === name)) return name;
  }
  for (const name of ["main", "master"]) {
    if (local.some((b) => b.name === name)) return name;
  }
  return null;
}

// Long-lived branches (the same names that git-dash protects, and the usual environment branches).
// They are often "in" another branch, but that does not make them finished: no "merged" badge for them.
const FIXED_BRANCHES = new Set([
  "main", "master", "develop", "development", "dev", "trunk", "staging", "production", "prod", "release",
  "stable", "qa", "homolog",
]);
export const isFixedBranch = (name) => FIXED_BRANCHES.has(String(name ?? "").toLowerCase());

export function computeMergedMap(localBranches = [], currentBranch = null, mergedTargets = []) {
  const out = new Map();
  for (const b of localBranches) {
    if (b.current || isFixedBranch(b.name)) continue;
    const holders = [];
    for (const { target, merged } of mergedTargets) {
      if (!target || !merged?.has(b.name)) continue;
      if (target === b.name || target === b.upstream) continue;
      const slash = target.indexOf("/");
      if (slash > 0 && target.slice(slash + 1) === b.name) continue;
      const label = target === "HEAD" && currentBranch ? currentBranch : target;
      if (!holders.includes(label)) holders.push(label);
    }
    if (holders.length) out.set(b.name, holders);
  }
  return out;
}

// The names in that answer that count as "another branch" for `branch`: not the branch itself, not its
// upstream and not a remote branch with its name (those are copies of it, not a merge).
export function mergedInto(text, branch, upstream = null) {
  const out = [];
  for (const line of String(text ?? "").split("\n")) {
    const ref = line.trim();
    if (ref.startsWith("refs/heads/")) {
      const name = ref.slice(11);
      if (name !== branch) out.push(name);
    } else if (ref.startsWith("refs/remotes/")) {
      const name = ref.slice(13), slash = name.indexOf("/");
      if (slash < 0 || name.endsWith("/HEAD") || name === upstream || name.slice(slash + 1) === branch) continue;
      out.push(name);
    }
  }
  return out;
}

// `git remote -v`: "name\turl (fetch)" and "name\turl (push)".
export function parseRemotes(text) {
  const map = new Map();
  for (const line of String(text ?? "").split("\n")) {
    const m = /^(\S+)\t(.+?) \((fetch|push)\)$/.exec(line.trim());
    if (!m) continue;
    const r = map.get(m[1]) ?? { name: m[1], url: "", pushUrl: "" };
    if (m[3] === "fetch") r.url = m[2]; else r.pushUrl = m[2];
    map.set(m[1], r);
  }
  return [...map.values()];
}

// `git worktree list --porcelain`: blocks of "worktree <path>", "HEAD <hash>", "branch <ref>",
// "detached", "bare", "locked [reason]", "prunable [reason]", split by an empty line.
export function parseWorktrees(text) {
  const out = [];
  let w = null;
  for (const line of String(text ?? "").split("\n")) {
    if (line.startsWith("worktree ")) { w = { path: line.slice(9).trim(), head: null, branch: null, detached: false, bare: false, locked: false, prunable: false }; out.push(w); continue; }
    if (!w) continue;
    if (line.startsWith("HEAD ")) w.head = line.slice(5).trim();
    else if (line.startsWith("branch ")) w.branch = line.slice(7).trim().replace(/^refs\/heads\//, "");
    else if (line === "detached") w.detached = true;
    else if (line === "bare") w.bare = true;
    else if (line.startsWith("locked")) w.locked = true;
    else if (line.startsWith("prunable")) w.prunable = true;
  }
  out.forEach((x, i) => { x.main = i === 0; });
  return out;
}

const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
export const samePath = (a, b, windows = /^[a-zA-Z]:/.test(String(a ?? ""))) => (windows ? norm(a).toLowerCase() === norm(b).toLowerCase() : norm(a) === norm(b));

// The folder of a new worktree: <repo>-<branch> next to the repository.
export function worktreePath(root, branch) {
  const r = norm(root), slash = r.lastIndexOf("/");
  return `${r.slice(0, slash + 1)}${r.slice(slash + 1)}-${String(branch).replace(/[\\/:*?"<>|\s]+/g, "-")}`;
}

// ---- File history: the commits that changed a file, following renames, each with the path it had there.
export const fileLogArgs = (path, limit = 300) => ["log", "--follow", `-n${limit}`, "--name-only", "--format=%x1e%H%x00%an%x00%at%x00%s", "--", path];
export function parseFileLog(text) {
  return String(text ?? "").split("\x1e").map((block) => {
    const [head, ...rest] = block.split("\n");
    const [hash, author, time, ...subject] = (head ?? "").split("\0");
    if (!/^[0-9a-f]{40,64}$/.test(hash ?? "")) return null;
    return { hash, author, time: Number(time) || 0, subject: subject.join("\0"), path: rest.map((l) => l.trim()).find(Boolean) ?? null };
  }).filter(Boolean);
}

// ---- Blame: `git blame --porcelain`. Each line: "<hash> <orig> <final> [<count>]", then the fields of the
// commit the first time it shows ("author …", "author-time …", "summary …"), then "\t<text>".
export const blameArgs = (path) => ["blame", "--porcelain", "--", path];
export function parseBlame(text) {
  const commits = new Map(), rows = [];
  let cur = null;
  for (const line of String(text ?? "").split("\n")) {
    if (line.startsWith("\t")) {
      if (!cur) continue;
      const c = commits.get(cur.hash);
      const prev = rows[rows.length - 1];
      rows.push({ hash: cur.hash, number: cur.final, text: line.slice(1) || " ", author: c.author, time: c.time, summary: c.summary,
        first: !prev || prev.hash !== cur.hash, uncommitted: /^0+$/.test(cur.hash) });
      cur = null;
      continue;
    }
    const m = /^([0-9a-f]{40,64}) (\d+) (\d+)(?: \d+)?$/.exec(line);
    if (m) { cur = { hash: m[1], final: Number(m[3]) }; if (!commits.has(m[1])) commits.set(m[1], { author: "", time: 0, summary: "" }); continue; }
    if (!cur) continue;
    const c = commits.get(cur.hash), sp = line.indexOf(" "), key = sp < 0 ? line : line.slice(0, sp), value = sp < 0 ? "" : line.slice(sp + 1);
    if (key === "author") c.author = value;
    else if (key === "author-time") c.time = Number(value) || 0;
    else if (key === "summary") c.summary = value;
  }
  return rows;
}

// ---- Submodules: `git submodule status --recursive` ("<state><hash> <path>[ (<describe>)]"; state " " ok,
// "-" not initialized, "+" another commit than the recorded one, "U" in conflict) and the .gitmodules config.
export const submoduleStatusArgs = () => ["submodule", "status", "--recursive"];
export const gitmodulesArgs = () => ["config", "-f", ".gitmodules", "--get-regexp", "^submodule\\..*\\.(path|url|branch)$"];
const STATES = { " ": "ok", "-": "uninitialized", "+": "out of sync", U: "conflict" };
export function parseSubmodules(statusText, configText = "") {
  const config = new Map(); // name → { path, url, branch }
  for (const line of String(configText ?? "").split("\n")) {
    const m = /^submodule\.(.+)\.(path|url|branch) (.*)$/.exec(line.trim());
    if (!m) continue;
    const c = config.get(m[1]) ?? { name: m[1] };
    c[m[2]] = m[3];
    config.set(m[1], c);
  }
  const byPath = new Map([...config.values()].filter((c) => c.path).map((c) => [c.path, c]));
  return String(statusText ?? "").split("\n").map((line) => {
    const m = /^([ +\-U])([0-9a-f]{40,64}) (.+?)(?: \((.*)\))?$/.exec(line);
    if (!m) return null;
    const c = byPath.get(m[3]);
    return { path: m[3], hash: m[2], state: STATES[m[1]], describe: m[4] ?? null, name: c?.name ?? m[3], url: c?.url ?? null, branch: c?.branch ?? null, nested: !byPath.has(m[3]) };
  }).filter(Boolean);
}
// The folder a new submodule gets from its URL: "https://x/y/lib.git" → "lib".
export const submoduleFolder = (url) => String(url ?? "").replace(/[\\/]+$/, "").split(/[\\/:]/).pop().replace(/\.git$/, "") || "submodule";

export const STASH_FORMAT = "%gd%x00%H%x00%ct%x00%gs";
export const stashListArgs = () => ["stash", "list", `--format=${STASH_FORMAT}`];
export function parseStashes(text) {
  return String(text ?? "").split("\n").map((line) => {
    const [ref, hash, time, ...subject] = line.split("\0");
    if (!/^stash@\{\d+\}$/.test(ref ?? "") || !hash) return null;
    const s = subject.join("\0"), m = /^(?:WIP on|On) ([^:]+): (.*)$/.exec(s);
    return { ref, hash, time: Number(time) || 0, branch: m?.[1] ?? null, message: m ? m[2] : s };
  }).filter(Boolean);
}

export const stashShowArgs = (ref, untracked = true) => ["stash", "show", "-p", "--no-color", "--no-ext-diff", "--no-textconv", ...(untracked ? ["--include-untracked"] : []), ref];

// A patch of many files cut into one patch per file, with its counts.
export function splitFiles(text) {
  const files = [];
  let cur = null;
  for (const line of String(text ?? "").split("\n")) {
    if (line.startsWith("diff --git ")) { cur = { path: "", status: "M", add: 0, del: 0, lines: [line] }; files.push(cur); continue; }
    if (!cur) continue;
    cur.lines.push(line);
    if (line.startsWith("new file mode")) cur.status = "A";
    else if (line.startsWith("deleted file mode")) cur.status = "D";
    else if (line.startsWith("+++ ") && line !== "+++ /dev/null") cur.path = line.slice(6);
    else if (line.startsWith("--- ") && line !== "--- /dev/null" && !cur.path) cur.path = line.slice(6);
    else if (line.startsWith("+") && !line.startsWith("+++")) cur.add++;
    else if (line.startsWith("-") && !line.startsWith("---")) cur.del++;
  }
  for (const f of files) {
    if (!f.path) f.path = (/^diff --git a\/(.+) b\//.exec(f.lines[0])?.[1]) ?? "?";
    f.text = f.lines.join("\n"); delete f.lines;
  }
  return files;
}

// Parses `git status --porcelain=v1 -z --no-renames --untracked-files=normal --branch` inside a submodule.
export function parseSubmoduleStatus(statusText) {
  const entries = String(statusText ?? "").split("\0").filter(Boolean);
  const header = entries.find((e) => e.startsWith("## "));
  const changes = entries.filter((e) => !e.startsWith("## ")).length;
  const out = { changes, branch: null, upstream: null, ahead: 0, behind: 0, gone: false, detached: false, unborn: false };
  if (!header) return out;
  let s = header.slice(3);
  if (s.startsWith("No commits yet on ")) { out.unborn = true; out.branch = s.slice(18); return out; }
  if (s.startsWith("HEAD (no branch)")) { out.detached = true; return out; }
  const bracket = s.match(/ \[(.*)\]$/);
  if (bracket) {
    s = s.slice(0, bracket.index);
    out.gone = bracket[1] === "gone";
    out.ahead = Number(/ahead (\d+)/.exec(bracket[1])?.[1] ?? 0);
    out.behind = Number(/behind (\d+)/.exec(bracket[1])?.[1] ?? 0);
  }
  const dots = s.indexOf("...");
  out.branch = dots < 0 ? s : s.slice(0, dots);
  out.upstream = dots < 0 ? null : s.slice(dots + 3);
  return out;
}

// Parses `git rev-list --left-right --count HEAD...<ref>` ("<ahead>\t<behind>").
export function parseRevListCounts(text) {
  const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(String(text ?? ""));
  return m ? { ahead: Number(m[1]), behind: Number(m[2]) } : null;
}

// Whether a submodule is at the latest commit of its branch/upstream, independent of parent-repo pointer sync.
export function submoduleBranchState(s) {
  if (!s || s.state === "uninitialized" || !s.branchChecked) return null;
  const ref = s.branchRef ?? s.upstream ?? null;
  if (s.gone) return { kind: "gone", ref };
  const ahead = s.ahead ?? 0, behind = s.behind ?? 0;
  if (behind > 0 && ahead > 0) return { kind: "diverged", ahead, behind, ref };
  if (behind > 0) return { kind: "behind", behind, ref };
  if (ahead > 0) return { kind: "ahead", ahead, ref };
  if (ref) return { kind: "latest", ref };
  return { kind: "local", ref: null };
}

const STATUS_ONLY_ACTIONS = new Set([
  "stage", "unstage", "discard", "ignore", "ignoreMany", "untrack", "untrackMany",
  "stageHunk", "unstageHunk", "discardHunk", "resolveConflict", "checkoutFile",
]);
const STASH_ACTIONS = new Set(["stash", "stashFiles", "stashApply", "stashPop", "stashDrop"]);
const SUBMODULE_ACTIONS = new Set([
  "submoduleUpdate", "submoduleUpdateRemote", "submoduleSync", "submoduleAdd",
  "submoduleRemove", "submoduleChooseBranch", "submodulePull", "submoduleFetch",
]);

export function classifyRefresh(actionType) {
  if (STATUS_ONLY_ACTIONS.has(actionType)) return "status";
  if (STASH_ACTIONS.has(actionType)) return "stash";
  if (SUBMODULE_ACTIONS.has(actionType)) return "submodules";
  return "full";
}
