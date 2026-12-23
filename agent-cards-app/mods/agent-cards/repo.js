// The git repository of each agent's folder, for the repo tag of the cards.
// Herdr gives the live folder and branch of a pane, not its repository, so the mod asks git once
// for each folder (here, or on the agent's machine) and keeps the answer until the folder or its
// branch changes. A folder outside a repository gets no tag.

// A check that could not run (machine offline, git missing) is tried again after this time.
const RETRY_MS = 60000;
const TIMEOUT_MS = 5000;

const norm = (p) => (p ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
const base = (p) => p.slice(p.lastIndexOf("/") + 1);
const absolute = (p) => /^([A-Za-z]:)?\//.test(p);

/** The name of the repository from `git rev-parse --show-toplevel --git-common-dir`. A worktree
 *  (`<dir>/<repo>/<branch>`, `repo-feature`) takes the name of its main repository, not of its folder. */
export function repoName(top, common) {
  const t = norm(top);
  const c = absolute(norm(common)) ? norm(common) : "";
  // A checkout, or a worktree of a checkout: the folder that holds `.git`.
  if (c.endsWith("/.git")) return base(c.slice(0, -5)) || base(t) || null;
  // A worktree of a bare repository: `repo.git`. A submodule (`.git/modules/x`) uses its own folder.
  if (c && !c.includes("/.git/")) return base(c).replace(/\.git$/, "") || base(t) || null;
  return base(t) || null;
}

export class RepoTracker {
  constructor({ exec }) {
    this.exec = exec;
    // "<machine>|<folder>" -> { branch, repo: { name, top } | null, failed, at }
    this.folders = new Map();
  }

  static key(machine, cwd) { return `${machine ?? ""}|${cwd}`; }

  /** `{ name, top }` of the repository of that folder, or null (no repository, or not known yet). */
  get(machine, cwd) {
    return cwd ? this.folders.get(RepoTracker.key(machine, cwd))?.repo ?? null : null;
  }

  /** Checks the folders that are new, whose branch changed (`git init`, a checkout) or whose last
   *  check failed a while ago. `items`: `[{ machine, cwd, branch }]`. Resolves true when a tag changes. */
  async refresh(items, now = Date.now()) {
    const wanted = new Map();
    for (const it of items) if (it.cwd) wanted.set(RepoTracker.key(it.machine, it.cwd), it);
    for (const k of [...this.folders.keys()]) if (!wanted.has(k)) this.folders.delete(k);
    const due = [...wanted].filter(([k, it]) => {
      const f = this.folders.get(k);
      return !f || f.branch !== (it.branch ?? null) || (f.failed && now - f.at >= RETRY_MS);
    });
    let changed = false;
    await Promise.all(due.map(async ([k, it]) => {
      let repo = null;
      let failed = false;
      try {
        const r = await this.exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
          { cwd: it.cwd, on: it.machine ?? null, timeout: TIMEOUT_MS });
        if (r.code === 0) {
          // An old git (before 2.31) prints the unknown `--path-format` back: skip it.
          const [top, common] = r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("--"));
          const name = repoName(top, common);
          repo = name ? { name, top: top.replace(/\//g, /^[A-Za-z]:/.test(top) ? "\\" : "/") } : null;
        }
      } catch {
        failed = true;
      }
      const before = this.folders.get(k)?.repo ?? null;
      this.folders.set(k, { branch: it.branch ?? null, repo, failed, at: now });
      if (before?.name !== repo?.name || before?.top !== repo?.top) changed = true;
    }));
    return changed;
  }
}
