// Single source of truth for the agent context probe (Claude Code, Codex, Antigravity).
// Pure Node.js built-ins only.
//
// `node tools/sync-context-probe.mjs [--check]` extracts the marked PROBE-CORE and DIRECT-IO
// blocks below into `agent-cards-app/mods/agent-cards/context-probe-script.js` for the one-shot
// `node -e` fallback and remote SSH probes.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";

const esmRequire = createRequire(import.meta.url);
function loadSqliteCjs() {
  try {
    return esmRequire("node:sqlite").DatabaseSync || null;
  } catch {
    return null;
  }
}

// --- DIRECT-IO-START ---
function createDirectIoFromDeps({ fs, path, os, execFile, loadSqlite }) {
  const safeList = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
  const statFile = (p) => {
    try {
      const s = fs.statSync(p);
      return s.isFile() ? { mtimeMs: s.mtimeMs || 0, size: s.size || 0 } : null;
    } catch {
      return null;
    }
  };
  const isFile = (p) => statFile(p) !== null;
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const readText = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };

  const readTail = (filePath, maxBytes) => {
    let fd = null;
    try {
      fd = fs.openSync(filePath, "r");
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, maxBytes);
      if (len <= 0) return "";
      const buf = Buffer.allocUnsafe(len);
      const read = fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString("utf8", 0, read);
    } catch {
      return "";
    } finally {
      if (fd !== null) try { fs.closeSync(fd); } catch {}
    }
  };

  const readFirstLine = (filePath, maxBytes) => {
    let fd = null;
    try {
      fd = fs.openSync(filePath, "r");
      const size = fs.fstatSync(fd).size;
      const limit = Math.min(size, maxBytes || 262144);
      const chunks = [];
      let offset = 0;
      while (offset < limit) {
        const toRead = Math.min(32768, limit - offset);
        const buf = Buffer.allocUnsafe(toRead);
        const read = fs.readSync(fd, buf, 0, toRead, offset);
        if (read <= 0) break;
        const slice = read === toRead ? buf : buf.subarray(0, read);
        const nl = slice.indexOf(10);
        if (nl >= 0) {
          chunks.push(slice.subarray(0, nl));
          break;
        }
        chunks.push(slice);
        offset += read;
      }
      return Buffer.concat(chunks).toString("utf8");
    } catch {
      return "";
    } finally {
      if (fd !== null) try { fs.closeSync(fd); } catch {}
    }
  };

  const execLsof = (pid) => new Promise((resolve) => {
    execFile("lsof", ["-Fn", "-p", String(pid)], { encoding: "utf8", timeout: 1500, windowsHide: true }, (err, stdout) => {
      resolve(err ? "" : (stdout || ""));
    });
  });

  const findOpenFiles = async (pids, predicate) => {
    if (!Array.isArray(pids) || !pids.length || process.platform === "win32") return [];
    const found = [];
    for (const pid of pids) {
      if (!Number.isInteger(pid) || pid <= 0) continue;
      if (process.platform === "linux") {
        for (const name of safeList("/proc/" + pid + "/fd")) {
          try {
            const target = fs.readlinkSync("/proc/" + pid + "/fd/" + name);
            if (predicate(target)) found.push(target);
          } catch {}
        }
      } else if (process.platform === "darwin") {
        const out = await execLsof(pid);
        for (const line of out.split(/\r?\n/)) {
          if (line.startsWith("n")) {
            const target = line.slice(1);
            if (predicate(target)) found.push(target);
          }
        }
      }
    }
    return found;
  };

  let sqliteChecked = false;
  let sqliteCtor = null;
  const getSqlite = () => {
    if (!sqliteChecked) {
      sqliteChecked = true;
      sqliteCtor = loadSqlite();
    }
    return sqliteCtor;
  };

  return {
    home: os.homedir(),
    env: process.env,
    platform: process.platform,
    path,
    safeList,
    statFile,
    isFile,
    isDir,
    readText,
    readTail,
    readFirstLine,
    findOpenFiles,
    hasSqlite: () => getSqlite() !== null,
    openSqliteReadOnly: (dbPath) => {
      const DatabaseSync = getSqlite();
      if (!DatabaseSync) return null;
      return new DatabaseSync(dbPath, { readOnly: true });
    },
    getCachedCodexHeader: () => null,
    setCachedCodexHeader: () => {},
  };
}
// --- DIRECT-IO-END ---

// --- PROBE-CORE-START ---
async function executeContextProbe(req, io) {
  const path = io.path;
  const items = Array.isArray(req && req.items) ? req.items : [];
  const home = io.home;
  const env = io.env || {};
  const norm = (p) => {
    let s = String(p || "").trim();
    if (!s) return "";
    if (s.startsWith("file://")) {
      try { s = decodeURIComponent(s.slice(7)); } catch { s = s.slice(7); }
      if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
    }
    return s.replace(/\\/g, "/").replace(/([^:/])\/+$/, "$1").toLowerCase();
  };

  // ---- Claude Code ----
  const claudeItems = items.filter((i) => i.agent === "claude");
  const claudeOut = {};
  if (claudeItems.length) {
    const roots = [];
    const envDir = env.CLAUDE_CONFIG_DIR;
    if (envDir && io.isDir(envDir)) roots.push(envDir);
    for (const name of io.safeList(home)) {
      if (!name.startsWith(".claude") || name.endsWith(".json") || name.includes(".bak")) continue;
      const p = path.join(home, name);
      if (!roots.includes(p) && (io.isDir(path.join(p, "projects")) || io.isDir(path.join(p, "sessions")))) roots.push(p);
    }
    const registry = [];
    for (const root of roots) {
      const sdir = path.join(root, "sessions");
      for (const f of io.safeList(sdir)) {
        if (!f.endsWith(".json")) continue;
        try {
          const text = io.readText(path.join(sdir, f));
          if (!text) continue;
          const r = JSON.parse(text);
          if (r && Number.isInteger(r.pid) && typeof r.sessionId === "string") registry.push({ ...r, root });
        } catch {}
      }
    }
    const projectEnc = (cwd) => String(cwd || "").replace(/[^A-Za-z0-9]/g, "-");
    function findClaudeJsonl(sessionId, cwd, prefRoot) {
      const file = sessionId + ".jsonl";
      const order = prefRoot ? [prefRoot, ...roots.filter((r) => r !== prefRoot)] : roots;
      const expected = cwd ? projectEnc(cwd).toLowerCase() : "";
      for (const root of order) {
        const pdir = path.join(root, "projects");
        const dirs = io.safeList(pdir);
        if (expected) {
          const matched = dirs.filter((d) => d.toLowerCase() === expected);
          for (const d of matched) {
            const cand = path.join(pdir, d, file);
            if (io.isFile(cand)) return cand;
          }
        }
        for (const d of dirs) {
          const cand = path.join(pdir, d, file);
          if (io.isFile(cand)) return cand;
        }
      }
      return null;
    }
    for (const item of claudeItems) {
      // An explicit id wins. Then the live registry entry of the process (it can change after /clear),
      // then the id that an earlier probe found, then the folder.
      let sid = item.sessionId || null;
      let prefRoot = null;
      let scwd = item.cwd || null;
      if (!sid) {
        const byPid = registry.find((r) => (item.pids || []).includes(r.pid));
        if (byPid) { sid = byPid.sessionId; prefRoot = byPid.root; scwd = byPid.cwd || scwd; }
        else if (item.hint) { sid = item.hint; }
        else {
          const ncwd = norm(item.cwd);
          const made = Number(item.createdMs) || 0;
          const here = registry.filter((r) => norm(r.cwd) === ncwd && (!made || (r.startedAt || 0) >= made - 2000));
          if (here.length === 1) { sid = here[0].sessionId; prefRoot = here[0].root; scwd = here[0].cwd || scwd; }
        }
      } else {
        const known = registry.find((r) => r.sessionId === sid);
        if (known) { prefRoot = known.root; scwd = known.cwd || scwd; }
      }
      if (!sid) continue;
      const fp = findClaudeJsonl(sid, scwd, prefRoot);
      if (!fp) continue;
      let matchedLine = null;
      for (const sz of [32768, 131072, 524288]) {
        const tail = io.readTail(fp, sz);
        if (!tail) break;
        const lines = tail.split(/\r?\n/);
        for (let i = lines.length - 1; i >= 0; i--) {
          const l = lines[i].trim();
          if (!l || !l.includes('"assistant"') || !l.includes('"usage"')) continue;
          try {
            const d = JSON.parse(l);
            if (d && d.type === "assistant" && d.isSidechain !== true && d.message && d.message.usage) {
              matchedLine = l;
              break;
            }
          } catch {}
        }
        if (matchedLine) break;
      }
      // Also without usage: a new session must replace the usage of the old one.
      claudeOut[item.address] = { sessionId: sid, line: matchedLine };
    }
  }

  // ---- Codex ----
  const codexItems = items.filter((i) => i.agent === "codex");
  const codexOut = {};
  const headers = [];
  if (codexItems.length) {
    const codexRoot = env.CODEX_HOME ? path.join(env.CODEX_HOME, "sessions") : path.join(home, ".codex", "sessions");
    const known = new Map(((req && req.headers) || []).map((h) => [h.name, h]));
    const sessions = [];
    const nowMs = Date.now();
    const pad = (n) => String(n).padStart(2, "0");
    for (let d = 0; d < 7; d++) {
      const dt = new Date(nowMs - d * 86400000);
      const dir = path.join(codexRoot, String(dt.getFullYear()), pad(dt.getMonth() + 1), pad(dt.getDate()));
      for (const name of io.safeList(dir)) {
        if (!name.startsWith("rollout-") || !name.endsWith(".jsonl")) continue;
        const fp = path.join(dir, name);
        const st = io.statFile(fp);
        const mtimeMs = st ? st.mtimeMs : 0;
        // Rollout names are unique. The header is immutable, the modification time is not.
        const hit = known.get(name) || io.getCachedCodexHeader(fp, st);
        if (hit) {
          sessions.push({ ...hit, mtimeMs, filePath: fp });
          continue;
        }
        const firstLine = io.readFirstLine(fp, 262144);
        try {
          const first = JSON.parse(firstLine);
          const p = first && first.payload ? first.payload : {};
          const id = p.session_id || p.id;
          if (first && first.type === "session_meta" && id) {
            const interactive = (p.originator || "codex-tui") === "codex-tui" && (p.thread_source || "user") === "user";
            if (interactive) {
              const hdr = { name, id, cwd: p.cwd || "", startMs: Date.parse(p.timestamp || first.timestamp || "") || 0 };
              io.setCachedCodexHeader(fp, st, hdr);
              sessions.push({ ...hdr, mtimeMs, filePath: fp });
            }
          }
        } catch {}
      }
    }
    sessions.sort((a, b) => (b.mtimeMs - a.mtimeMs) || (b.startMs - a.startMs));
    // Bound the next command line on Windows. Always rediscover new files.
    let budget = 3500;
    for (const { name, id, cwd, startMs } of sessions) {
      const header = { name, id, cwd, startMs };
      budget -= JSON.stringify(header).length;
      if (budget < 0) break;
      headers.push(header);
    }
    // /clear, /new and /resume move a Codex terminal to another session in the same process, so an
    // id from argv, a label or an earlier probe is only a hint. When one Codex terminal works in a
    // folder, the session of that folder with the latest write wins. Codex writes a new session file
    // at the first message after /clear, so the card changes at that moment.
    const byId = (id) => (id ? sessions.find((s) => s.id === id) : null) || null;
    const perFolder = new Map();
    for (const item of codexItems) {
      const f = norm(item.cwd);
      if (f) perFolder.set(f, (perFolder.get(f) || 0) + 1);
    }
    const taken = new Set();
    const resolved = new Map();
    const claim = (item, sess) => { resolved.set(item.address, sess); taken.add(sess.id); };
    // 1. An open session file of the process is certain (Codex versions that write in the TUI process).
    for (const item of codexItems) {
      const fds = await io.findOpenFiles(item.pids, (p) => p.endsWith(".jsonl") && p.includes("codex"));
      for (const f of fds) {
        const hit = sessions.find((s) => s.filePath === f);
        if (hit && !taken.has(hit.id)) { claim(item, hit); break; }
      }
    }
    // 2. Folders with one Codex terminal: the latest session written since the terminal was made.
    for (const item of codexItems) {
      if (resolved.has(item.address)) continue;
      const folder = norm(item.cwd);
      if (!folder || perFolder.get(folder) !== 1) continue;
      const hint = byId(item.sessionId) || byId(item.hint);
      if (hint && norm(hint.cwd) !== folder) {
        if (!taken.has(hint.id)) claim(item, hint);
        continue;
      }
      const made = Number(item.createdMs) || 0;
      const cands = sessions.filter((s) => norm(s.cwd) === folder && !taken.has(s.id));
      const recent = made ? cands.filter((s) => s.mtimeMs >= made - 5000) : cands;
      const pick = recent[0] || (hint && !taken.has(hint.id) ? hint : null) || (cands.length === 1 ? cands[0] : null);
      if (pick) claim(item, pick);
    }
    // 3. Folders with more Codex terminals: keep the hint; else one session that started after the terminal.
    for (const item of codexItems) {
      if (resolved.has(item.address)) continue;
      const hint = byId(item.sessionId) || byId(item.hint);
      if (hint && !taken.has(hint.id)) { claim(item, hint); continue; }
      const folder = norm(item.cwd);
      const made = Number(item.createdMs) || 0;
      if (!folder || !made) continue;
      const valid = sessions.filter((s) => norm(s.cwd) === folder && !taken.has(s.id) && s.startMs >= made - 5000);
      if (valid.length === 1) claim(item, valid[0]);
    }
    const peers = new Set(codexItems.filter((i) => i.matchOnly).map((i) => i.address));
    for (const [addr, sess] of resolved.entries()) {
      if (peers.has(addr)) continue;
      let tokenLine = null;
      let modelLine = null;
      for (const sz of [32768, 131072, 524288]) {
        const tail = io.readTail(sess.filePath, sz);
        if (!tail) break;
        const lines = tail.split(/\r?\n/);
        for (let i = lines.length - 1; i >= 0; i--) {
          const l = lines[i].trim();
          if (!l) continue;
          if (!tokenLine && l.includes('"token_count"')) {
            try {
              const d = JSON.parse(l);
              if (d && d.type === "event_msg" && d.payload && d.payload.type === "token_count" && d.payload.info && d.payload.info.last_token_usage) {
                tokenLine = l;
              }
            } catch {}
          } else if (!modelLine && l.includes('"turn_context"')) {
            try {
              const d = JSON.parse(l);
              if (d && d.type === "turn_context" && d.payload && d.payload.model) modelLine = l;
            } catch {}
          }
          if (tokenLine && modelLine) break;
        }
        if (tokenLine && (modelLine || sz >= 131072)) break;
      }
      // Also without a token count: a new session must replace the usage of the old one.
      codexOut[addr] = { sessionId: sess.id, lines: tokenLine ? [modelLine, tokenLine].filter(Boolean) : [] };
    }
  }

  // ---- Antigravity (agy) ----
  const agyItems = items.filter((i) => i.agent === "agy");
  const agyOut = {};
  const needsPythonAgy = [];
  if (agyItems.length) {
    const agyRoots = [path.join(home, ".gemini", "antigravity-cli"), path.join(home, ".gemini", "antigravity")].filter(io.isDir);
    const sqliteAvailable = io.hasSqlite();
    const enriched = [];
    for (const item of agyItems) {
      let sid = item.sessionId || null;
      if (!sid) {
        const fds = await io.findOpenFiles(item.pids, (p) => p.endsWith(".db") && p.includes("conversations"));
        if (fds.length) sid = path.basename(fds[0], ".db");
      }
      enriched.push({ ...item, sessionId: sid });
    }
    if (!sqliteAvailable) {
      needsPythonAgy.push(...enriched);
    } else {
      const summaries = [];
      for (const root of agyRoots) {
        const sdbPath = path.join(root, "conversation_summaries.db");
        if (!io.isFile(sdbPath)) continue;
        let db = null;
        try {
          db = io.openSqliteReadOnly(sdbPath);
          if (!db) continue;
          const rows = db.prepare("SELECT conversation_id, workspace_uris, last_modified_time FROM conversation_summaries WHERE parent_conversation_id = '' AND killed = 0 ORDER BY last_modified_time DESC LIMIT 40").all();
          for (const r of rows) {
            let uris = [];
            try { uris = JSON.parse(r.workspace_uris || "[]"); } catch {}
            const ts = Date.parse(String(r.last_modified_time || "").replace(" ", "T")) || 0;
            summaries.push({ id: r.conversation_id, workspaces: uris, updatedMs: ts, root });
          }
        } catch {} finally { if (db) try { db.close(); } catch {} }
      }
      const taken = new Set();
      const resolved = new Map();
      for (const item of enriched) {
        if (item.sessionId) { resolved.set(item.address, item.sessionId); taken.add(item.sessionId); }
      }
      const unresolved = enriched.filter((i) => !resolved.has(i.address));
      for (const item of unresolved) {
        const folder = norm(item.cwd);
        if (!folder) continue;
        const sameCwd = unresolved.filter((o) => norm(o.cwd) === folder);
        const cands = summaries.filter((s) => !taken.has(s.id) && s.workspaces.some((w) => norm(w) === folder));
        if (!cands.length) continue;
        const made = Number(item.createdMs) || 0;
        const valid = made ? cands.filter((s) => s.updatedMs >= made - 5000) : [];
        let pick = null;
        if (sameCwd.length === 1) pick = valid.length ? valid[0] : (cands.length === 1 ? cands[0] : null);
        else if (valid.length === 1) pick = valid[0];
        if (pick) { resolved.set(item.address, pick.id); taken.add(pick.id); }
      }
      for (const [addr, sid] of resolved.entries()) {
        for (const root of agyRoots) {
          const dbPath = path.join(root, "conversations", sid + ".db");
          if (!io.isFile(dbPath)) continue;
          let db = null;
          try {
            db = io.openSqliteReadOnly(dbPath);
            if (!db) continue;
            const rows = db.prepare("SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 10").all();
            const b64s = [];
            for (const r of rows) {
              if (r.data && r.data.length > 0 && r.data.length < 65536) {
                b64s.push(Buffer.from(r.data).toString("base64"));
              }
            }
            if (b64s.length) agyOut[addr] = { sessionId: sid, rows: b64s };
            break;
          } catch {} finally { if (db) try { db.close(); } catch {} }
        }
      }
    }
  }

  return { headers, claude: claudeOut, codex: codexOut, agy: agyOut, needsPythonAgy };
}
// --- PROBE-CORE-END ---

export function createDirectIo() {
  return createDirectIoFromDeps({ fs, path, os, execFile, loadSqlite: loadSqliteCjs });
}

function touchCache(map, key, entry, maxEntries) {
  if (map.has(key)) map.delete(key);
  map.set(key, entry);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

function pruneIdle(map, now, idleMs) {
  for (const [k, v] of map.entries()) {
    if (now - v.usedAt > idleMs) map.delete(k);
  }
}

/**
 * Wraps direct I/O with bounded `(mtimeMs, size)` caches for JSONL tails, first lines,
 * session JSON files, and immutable parsed Codex rollout headers.
 */
export function createCachedIo({ maxFiles = 2000, idleMs = 15 * 60 * 1000 } = {}) {
  const base = createDirectIo();
  const tails = new Map(); // `${fp}|${maxBytes}` -> { mtimeMs, size, value, usedAt }
  const firstLines = new Map(); // `${fp}|${maxBytes}` -> { mtimeMs, size, value, usedAt }
  const texts = new Map(); // fp -> { mtimeMs, size, value, usedAt }
  const codexHeaders = new Map(); // fp -> { mtimeMs, size, value, usedAt }
  let cacheHits = 0;
  let cacheMisses = 0;

  const maybePrune = (now) => {
    pruneIdle(tails, now, idleMs);
    pruneIdle(firstLines, now, idleMs);
    pruneIdle(texts, now, idleMs);
    pruneIdle(codexHeaders, now, idleMs);
  };

  const readCached = (map, key, fp, loader) => {
    const now = Date.now();
    maybePrune(now);
    const st = base.statFile(fp);
    if (!st) {
      map.delete(key);
      return null;
    }
    const hit = map.get(key);
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
      cacheHits++;
      hit.usedAt = now;
      touchCache(map, key, hit, maxFiles);
      return hit.value;
    }
    cacheMisses++;
    const value = loader(fp);
    touchCache(map, key, { mtimeMs: st.mtimeMs, size: st.size, value, usedAt: now }, maxFiles);
    return value;
  };

  return {
    ...base,
    readText: (fp) => readCached(texts, fp, fp, base.readText),
    readTail: (fp, maxBytes) => {
      const val = readCached(tails, `${fp}|${maxBytes}`, fp, (p) => base.readTail(p, maxBytes));
      return val === null ? "" : val;
    },
    readFirstLine: (fp, maxBytes) => {
      const val = readCached(firstLines, `${fp}|${maxBytes || 262144}`, fp, (p) => base.readFirstLine(p, maxBytes));
      return val === null ? "" : val;
    },
    getCachedCodexHeader: (fp, st) => {
      const hit = codexHeaders.get(fp);
      if (!hit || !st) return null;
      if (hit.mtimeMs !== st.mtimeMs || hit.size !== st.size) {
        if (st.size < hit.size) {
          codexHeaders.delete(fp);
          return null;
        }
      }
      hit.usedAt = Date.now();
      cacheHits++;
      touchCache(codexHeaders, fp, hit, maxFiles);
      return hit.value;
    },
    setCachedCodexHeader: (fp, st, hdr) => {
      if (!st || !hdr) return;
      cacheMisses++;
      touchCache(codexHeaders, fp, { mtimeMs: st.mtimeMs, size: st.size, value: hdr, usedAt: Date.now() }, maxFiles);
    },
    stats: () => ({
      cacheHits,
      cacheMisses,
      entries: tails.size + firstLines.size + texts.size + codexHeaders.size,
    }),
  };
}

export async function runContextProbe(req, io = createDirectIo()) {
  return executeContextProbe(req, io);
}
