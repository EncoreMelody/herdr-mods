/** Show progress during long scans and leave the final redraw to the caller. */
export function progressUpdates(cx) {
  let last = Date.now();
  return () => {
    const now = Date.now();
    if (now - last < 150) return;
    last = now;
    cx.notify();
  };
}

/** Only Worktrees can reuse recent paths. Repository cards need fresh operation markers. */
export class Discovery {
  constructor(findRepos) {
    this.find = findRepos;
  }

  async scan(roots, depth, maxAge = 0) {
    const key = JSON.stringify([roots, depth]);
    if (this.key === key) {
      if (this.pending) return this.pending;
      if (maxAge && this.last && Date.now() - this.at < maxAge) return this.last;
    }
    this.key = key;
    this.last = null;
    const pending = Promise.all(roots.map((root) => this.find(root, depth)
      .then((list) => ({ root, list }), (e) => ({ root, error: String(e?.message || e) }))));
    this.pending = pending;
    const result = await pending;
    if (this.pending === pending) {
      this.pending = null;
      if (result.every((r) => r.list)) {
        this.last = result;
        this.at = Date.now();
      }
    }
    return result;
  }
}
