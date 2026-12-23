// The model of a day: turns the JSON of collect.ps1 into repository groups.
// No import of "herdr" here, so a plain Node script can test this file.

export const DAY_MS = 86400000;

/** Local midnight of the day of `ms`. */
export function dayStart(ms) {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The midnight of the next or the previous day. Not start ± 24 h: a day with a clock change has 23 or 25 h. */
export function shiftDay(start, days) {
  const d = new Date(start);
  d.setDate(d.getDate() + days);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** A folder path in 1 form: forward slashes, no slash at the end, lower case for a Windows drive path. */
export function normPath(p) {
  if (typeof p !== "string" || !p) return "";
  let s = p.replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^[a-z]:(\/|$)/i.test(s)) s = s.toLowerCase();
  return s;
}

/** The last part of a path. */
export function baseName(p) {
  return String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || String(p ?? "");
}

/**
 * The key and the name of a repository: its origin URL without the protocol, the user and ".git"
 * (`github.com/owner/name`), else its main folder. 2 clones of 1 remote are then 1 group.
 */
export function repoKey(remote, main) {
  const r = typeof remote === "string" ? remote.trim() : "";
  if (r) {
    const key = r
      .replace(/^[a-z+]+:\/\//i, "")
      .replace(/^[^@/]+@/, "")
      .replace(/:(?!\d+\/)/, "/")
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
    const name = r.replace(/\.git$/i, "").replace(/[\\/]+$/, "").split(/[\\/:]/).pop();
    return { key, name: name || baseName(main) };
  }
  return { key: normPath(main), name: baseName(main) };
}

/** A ref of `git log --source` as a short branch name (`refs/heads/x` → `x`, `refs/remotes/origin/x` → `origin/x`). */
export function shortRef(ref) {
  return String(ref ?? "").replace(/^refs\/(heads|remotes|tags)\//, "");
}

/**
 * The commits of a `git log --format=%x1e%h%x1f%ct%x1f%S%x1f%s --shortstat` output:
 * `[{ hash, at, ref, subject, files, add, del }]`. `at` is the commit time, not the author time: `--since`
 * and `--until` filter on it, so a commit amended or rebased today is in today.
 */
export function parseLog(raw) {
  if (typeof raw !== "string" || !raw) return [];
  const out = [];
  for (const rec of raw.split("\x1e")) {
    if (!rec.trim()) continue;
    const [head, ...rest] = rec.split("\n");
    const [hash, at, ref, ...subject] = head.split("\x1f");
    if (!hash) continue;
    const stat = rest.join(" ");
    const num = (re) => Number(stat.match(re)?.[1] ?? 0);
    out.push({
      hash,
      at: Number(at) * 1000,
      ref: shortRef(ref),
      subject: subject.join("\x1f").trim(),
      files: num(/(\d+) files? changed/),
      add: num(/(\d+) insertions?\(\+\)/),
      del: num(/(\d+) deletions?\(-\)/),
    });
  }
  return out;
}

/** The ignore list of the setting: names, paths or remote keys, separated by commas or new lines. */
export function ignoreList(text) {
  if (typeof text !== "string") return [];
  return text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean).map((s) => ({ raw: s, low: s.toLowerCase(), path: normPath(s) }));
}

function ignoredGroup(g, list) {
  return list.some((i) => i.low === g.name.toLowerCase() || i.path === normPath(g.main) || i.low === g.key);
}

function ignoredFolder(folder, list) {
  const f = normPath(folder);
  return list.some((i) => i.path && (f === i.path || f.startsWith(i.path + "/")));
}

/** The text that names a session: the name of its Herdr tab, else its title, else the start of its last prompt. */
export function sessionLabel(s) {
  const tab = (s.tab || "").trim();
  if (tab) return tab;
  const t = (s.title || "").trim();
  if (t) return t;
  const p = (s.prompt || "").replace(/\s+/g, " ").trim();
  if (p) return p.length > 90 ? p.slice(0, 89) + "…" : p;
  return "(no title)";
}

/**
 * The day: `{ groups, other, totals }`.
 * - data: `[{ machine, json }]`, 1 part for each machine (null: this computer), or 1 JSON of
 *   collect.ps1 / collect.py (`sessions`, `folders`, `repos`) for this computer.
 * - opts: `{ start, end, today, ignored (text), headless (bool) }`.
 * A group is 1 repository: its sessions, its commits and (today) its uncommitted changes.
 */
export function buildDay(data, opts) {
  const { start, end, today = false, headless = false } = opts;
  const ignore = ignoreList(opts.ignored);
  // The data of each machine: [{ machine, json }]. A plain JSON of collect.ps1 is this computer.
  const parts = Array.isArray(data) ? data : [{ machine: null, json: data }];
  // Folders and checkouts are keyed by machine too: the same path on 2 machines is 2 folders.
  const at = (m, p) => `${m ?? ""}|${normPath(p)}`;
  const topOf = new Map();
  const missing = new Set();
  const groups = new Map();
  const byTop = new Map();
  const seen = new Set();
  for (const { machine: m, json } of parts) {
    for (const f of json?.folders ?? []) {
      if (!f?.folder) continue;
      topOf.set(at(m, f.folder), f.top ? at(m, f.top) : null);
      if (f.missing) missing.add(at(m, f.folder));
    }
    for (const r of json?.repos ?? []) {
      const rk = repoKey(r.remote, r.main);
      // A repository without a remote is a folder of 1 machine; with a remote it is 1 group on all.
      const key = r.remote ? rk.key : `${m ?? ""}|${rk.key}`;
      let g = groups.get(key);
      if (!g) {
        g = { key, name: rk.name, remote: r.remote || null, main: r.main, machine: m, checkouts: [], sessions: [], commits: [] };
        groups.set(key, g);
      }
      for (const c of r.checkouts ?? []) {
        g.checkouts.push({ top: c.top, machine: m, branch: c.branch || null, dirty: c.dirty ?? null, main: normPath(c.top) === normPath(r.main) });
        byTop.set(at(m, c.top), g);
      }
      for (const c of parseLog(r.log)) {
        if (seen.has(c.hash) || c.at < start || c.at >= end) continue;
        seen.add(c.hash);
        g.commits.push({ ...c, machine: m });
      }
    }
  }

  // A folder that is not in a repository now: a removed worktree (`.../worktrees/<repo>/<branch>`)
  // still names its repository in its path. Only a part before the last one counts.
  const byName = new Map();
  for (const g of groups.values()) if (!byName.has(g.name.toLowerCase())) byName.set(g.name.toLowerCase(), g);
  const guess = (cwd) => {
    const segs = normPath(cwd).toLowerCase().split("/").filter(Boolean).slice(1, -1);
    for (let i = segs.length - 1; i >= 0; i--) if (byName.has(segs[i])) return byName.get(segs[i]);
    return null;
  };

  const other = [];
  for (const { machine: m, json } of parts) {
    for (const raw of json?.sessions ?? []) {
      const s = { ...raw, machine: m };
      if (!(s.start < end && s.end >= start)) continue;
      if (s.headless && !headless) continue;
      // A session with no title and no prompt was opened and left: no work.
      if (!(s.title || "").trim() && !(s.prompt || "").trim()) continue;
      const top = topOf.get(at(m, s.cwd));
      const g = top ? byTop.get(top) : missing.has(at(m, s.cwd)) ? guess(s.cwd) : null;
      if (g) g.sessions.push(s);
      else if (!ignoredFolder(s.cwd, ignore)) other.push(s);
    }
  }

  const list = [];
  for (const g of groups.values()) {
    if (ignoredGroup(g, ignore)) continue;
    let dirtyTotal = 0, dirtyToday = 0;
    if (today) for (const c of g.checkouts) { dirtyTotal += c.dirty?.total ?? 0; dirtyToday += c.dirty?.today ?? 0; }
    g.dirtyTotal = dirtyTotal;
    g.dirtyToday = dirtyToday;
    // Uncommitted changes alone do not put a repository in the day: a tool can change a file in many
    // repositories at once. They show in the checkouts of a repository that is in the day.
    if (!g.commits.length && !g.sessions.length) continue;
    g.sessions.sort((a, b) => a.start - b.start);
    g.commits.sort((a, b) => a.at - b.at);
    // Checkouts to show: the ones with uncommitted changes, or with a session or a commit of the day.
    const used = new Set(g.sessions.map((s) => topOf.get(at(s.machine, s.cwd))));
    g.checkouts = g.checkouts.filter((c) => (today && c.dirty?.total) || used.has(at(c.machine, c.top)) || g.commits.some((k) => k.ref === c.branch));
    g.add = g.commits.reduce((n, c) => n + c.add, 0);
    g.del = g.commits.reduce((n, c) => n + c.del, 0);
    g.last = Math.max(0, ...g.sessions.map((s) => Math.min(s.end, end)), ...g.commits.map((c) => c.at));
    list.push(g);
  }
  list.sort((a, b) => b.last - a.last);
  other.sort((a, b) => a.start - b.start);

  return {
    groups: list,
    other,
    totals: {
      repos: list.length,
      sessions: list.reduce((n, g) => n + g.sessions.length, 0) + other.length,
      commits: list.reduce((n, g) => n + g.commits.length, 0),
      add: list.reduce((n, g) => n + g.add, 0),
      del: list.reduce((n, g) => n + g.del, 0),
    },
  };
}

/** Base64 of the UTF-8 bytes of a string (the runtime of a mod has no Buffer or btoa). */
export function base64Utf8(text) {
  const bytes = [];
  for (const ch of String(text)) {
    let c = ch.codePointAt(0);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b = 0, c = 0] = bytes.slice(i, i + 3);
    const n = (a << 16) | (b << 8) | c;
    out += A[(n >> 18) & 63] + A[(n >> 12) & 63] + (i + 1 < bytes.length ? A[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? A[n & 63] : "=");
  }
  return out;
}
