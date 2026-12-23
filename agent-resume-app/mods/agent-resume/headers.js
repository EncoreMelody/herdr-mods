// Herdr has no partial read API. Use one local Node process for a batch of new sessions.
// Return only matching metadata, never instructions or other fields from the first record.
const SCRIPT = String.raw`
const fs = require("node:fs");
function header(file) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.allocUnsafe(16384);
    const parts = [];
    for (;;) {
      const n = fs.readSync(fd, buf);
      if (!n) break;
      const chunk = buf.subarray(0, n);
      const end = chunk.indexOf(10);
      parts.push(Buffer.from(end < 0 ? chunk : chunk.subarray(0, end)));
      if (end >= 0) break;
    }
    const { type, payload } = JSON.parse(Buffer.concat(parts).toString("utf8"));
    const { id, cwd, timestamp, originator, thread_source } = payload;
    return { type, payload: { id, cwd, timestamp, originator, thread_source } };
  } finally { fs.closeSync(fd); }
}
process.stdout.write(JSON.stringify(JSON.parse(process.argv[1]).map((path) => {
  try { return header(path); } catch { return null; }
})));
`;

export const BAD_META_STEPS_MS = [15000, 30000, 60000];

/** Filters candidate rollout files using the header cache and bad-header retry backoff. */
export async function loadCodexHeaders(files, { execFn, readFileFn, cache, badCache, now = Date.now() }) {
  for (const path of [...cache.keys()]) if (!files.has(path)) cache.delete(path);
  for (const path of [...badCache.keys()]) if (!files.has(path)) badCache.delete(path);
  const due = [...files].filter((p) => {
    if (cache.has(p)) return false;
    const bad = badCache.get(p);
    return !bad || now >= bad.nextAt;
  });
  if (due.length === 0) return due;
  const parsed = new Set();
  await readHeaders(due, execFn, readFileFn, (path, first) => {
    const p = first?.payload;
    if (first?.type !== "session_meta" || !p?.id) return;
    cache.set(path, {
      id: p.id,
      cwd: p.cwd,
      startMs: Date.parse(p.timestamp) || 0,
      interactive: p.originator === "codex-tui" && (p.thread_source ?? "user") === "user",
    });
    badCache.delete(path);
    parsed.add(path);
  });
  for (const p of due) {
    if (parsed.has(p)) continue;
    const prev = badCache.get(p);
    const step = prev ? prev.step + 1 : 0;
    const delay = BAD_META_STEPS_MS[Math.min(step, BAD_META_STEPS_MS.length - 1)];
    badCache.set(p, { nextAt: now + delay, step });
  }
  return due;
}

export async function readHeaders(paths, exec, readFile, remember) {
  for (let i = 0; i < paths.length;) {
    const batch = [];
    let length = 0;
    while (i < paths.length && length < 8000) {
      const path = paths[i++];
      batch.push(path);
      length += JSON.stringify(path).length + 1;
    }
    try {
      const result = await exec("node", ["-e", SCRIPT, JSON.stringify(batch)], { timeout: 10000 });
      if (result.code === 0) {
        const rows = JSON.parse(result.stdout);
        batch.forEach((path, index) => remember(path, rows[index]));
        continue;
      }
    } catch { /* Node is optional. */ }
    for (const path of batch) {
      try {
        const text = await readFile(path, "utf8");
        const end = text.indexOf("\n");
        remember(path, JSON.parse(end < 0 ? text : text.slice(0, end)));
      } catch { /* A new file can still be incomplete. */ }
    }
  }
}
