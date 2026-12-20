// Real-time context window usage collector and parsers for agent-cards.
// Supports Claude Code (`claude-code`), OpenAI Codex CLI (`codex`), and Antigravity CLI (`antigravity`).
// Pure JS + injected `hc` / `exec` / optional `daemon` so unit tests run directly in Node without Herdr globals.

import { NODE_PROBE_SCRIPT } from "./context-probe-script.js";

export const SUPPORTED_APPS = {
  "claude-code": "claude",
  codex: "codex",
  antigravity: "agy",
};

export const DEFAULT_WARN_AT = 70;
export const DEFAULT_CRIT_AT = 90;

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,99}$/;
const FRESH_MS = 60000;
const INFO_TTL_MS = 20000;
export const UNRESOLVED_STEPS_MS = [4000, 8000, 16000, 32000, 60000];
export const FAIL_STEPS_MS = [20000, 40000, 60000];

export function agentKind(app) {
  return SUPPORTED_APPS[app] ?? null;
}

export function machineOf(address) {
  const s = String(address ?? "");
  const i = s.indexOf("/");
  return i > 0 ? s.slice(0, i) : null;
}

export function normalizePath(p) {
  let s = String(p ?? "").trim();
  if (!s) return "";
  if (s.startsWith("file://")) {
    try { s = decodeURIComponent(s.slice(7)); } catch { s = s.slice(7); }
    if (/^\/[A-Za-z]:[\\/]/.test(s)) s = s.slice(1);
  }
  return s.replace(/\\/g, "/").replace(/([^:/])\/+$/, "$1").toLowerCase();
}

export function normalizeThresholds(warnAt, critAt) {
  const parse = (v, def) => {
    if (v === null || v === undefined || v === "") return def;
    const n = Number(v);
    return Number.isFinite(n) ? Math.min(100, Math.max(1, n)) : def;
  };
  return {
    warn: parse(warnAt, DEFAULT_WARN_AT),
    crit: parse(critAt, DEFAULT_CRIT_AT),
  };
}

export function severityOf(percentage, warnAt = DEFAULT_WARN_AT, critAt = DEFAULT_CRIT_AT) {
  const pct = Number(percentage);
  if (!Number.isFinite(pct)) return "normal";
  const { warn, crit } = normalizeThresholds(warnAt, critAt);
  if (pct >= crit) return "critical";
  if (pct >= warn) return "warning";
  return "normal";
}

export function formatTokens(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "0";
  if (v >= 1_000_000) {
    const m = v / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${Number(m.toFixed(2))}M`;
  }
  if (v >= 1000) {
    const k = v / 1000;
    return k >= 100 ? `${Math.round(k)}k` : `${Number(k.toFixed(1))}k`;
  }
  return String(Math.round(v));
}

export function formatContextTooltip(metrics) {
  if (!metrics) return "";
  const pct = Number(metrics.percentage ?? 0).toFixed(1);
  const used = formatTokens(metrics.usedTokens);
  const max = formatTokens(metrics.maxTokens);
  const model = metrics.modelLabel || metrics.model || metrics.agent || "unknown";
  return `Context: ${pct}% · ${used} / ${max} tokens · ${model}`;
}

/**
 * Determines context window size in tokens for a model/agent, upgrading from 200k to 1M
 * if observed `usedTokens` already exceeds 200k.
 */
export function inferMaxTokens(agent, model, usedTokens = 0, reportedMax = null) {
  let max = Number(reportedMax);
  if (!Number.isFinite(max) || max <= 0) {
    const m = String(model ?? "").toLowerCase();
    if (agent === "codex") {
      max = 200_000;
    } else if (m.includes("[1m]")) {
      max = 1_000_000;
    } else if (agent === "agy" || m.startsWith("gemini-")) {
      max = 1_000_000;
    } else if (/^claude-(opus|sonnet)-4-6\b/.test(m) || /^claude-[a-z]+-5-/.test(m)) {
      max = 1_000_000;
    } else {
      max = 200_000;
    }
  }
  if (max <= 200_000 && Number(usedTokens) > 200_000) {
    max = 1_000_000;
  }
  return max;
}

function calcPercentage(usedTokens, maxTokens) {
  if (!Number.isFinite(usedTokens) || usedTokens < 0 || !Number.isFinite(maxTokens) || maxTokens <= 0) return 0;
  return Math.min(100, Math.round((usedTokens / maxTokens) * 1000) / 10);
}

/**
 * Parses a Claude Code transcript tail for the latest non-sidechain assistant usage record.
 */
export function parseClaudeTail(text) {
  if (!text) return null;
  const lines = String(text).split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line || !line.includes('"assistant"') || !line.includes('"usage"')) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec?.type !== "assistant" || rec?.isSidechain === true) continue;
    const usage = rec?.message?.usage;
    if (!usage || typeof usage !== "object") continue;
    const input = Number(usage.input_tokens ?? 0);
    const cacheRead = Number(usage.cache_read_input_tokens ?? 0);
    const cacheCreate = Number(usage.cache_creation_input_tokens ?? 0);
    if (!Number.isFinite(input) || !Number.isFinite(cacheRead) || !Number.isFinite(cacheCreate)) continue;
    const usedTokens = Math.max(0, input + cacheRead + cacheCreate);
    const model = typeof rec.message?.model === "string" && rec.message.model ? rec.message.model : null;
    const maxTokens = inferMaxTokens("claude", model, usedTokens, null);
    return {
      model,
      modelLabel: model,
      usedTokens,
      maxTokens,
      percentage: calcPercentage(usedTokens, maxTokens),
    };
  }
  return null;
}

/**
 * Parses an OpenAI Codex CLI rollout tail for the latest `token_count` event and `turn_context` model.
 * Uses `last_token_usage.input_tokens` (never cumulative `total_token_usage`).
 */
export function parseCodexTail(text) {
  if (!text) return null;
  const lines = String(text).split(/\r?\n/);
  let tokenInfo = null;
  let model = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line) continue;
    if (!tokenInfo && line.includes('"token_count"')) {
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec?.type === "event_msg" && rec?.payload?.type === "token_count" && rec?.payload?.info?.last_token_usage) {
        tokenInfo = rec.payload.info;
        if (model) break;
      }
    } else if (!model && line.includes('"turn_context"')) {
      let rec;
      try { rec = JSON.parse(line); } catch { continue; }
      if (rec?.type === "turn_context" && typeof rec?.payload?.model === "string" && rec.payload.model) {
        model = rec.payload.model;
        if (tokenInfo) break;
      }
    }
  }
  if (!tokenInfo) return null;
  const usedTokens = Number(tokenInfo.last_token_usage?.input_tokens);
  if (!Number.isFinite(usedTokens) || usedTokens < 0) return null;
  const reportedMax = Number(tokenInfo.model_context_window);
  const maxTokens = inferMaxTokens("codex", model, usedTokens, Number.isFinite(reportedMax) && reportedMax > 0 ? reportedMax : null);
  return {
    model: model || "codex",
    modelLabel: model || "codex",
    usedTokens,
    maxTokens,
    percentage: calcPercentage(usedTokens, maxTokens),
  };
}

export function decodeBase64(b64) {
  const str = String(b64 ?? "").replace(/[^A-Za-z0-9+/=]/g, "");
  if (!str) return new Uint8Array(0);
  if (typeof Buffer !== "undefined") return new Uint8Array(Buffer.from(str, "base64"));
  if (typeof atob === "function") {
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes = [];
  for (let i = 0; i < str.length; i += 4) {
    const c0 = chars.indexOf(str[i]);
    const c1 = chars.indexOf(str[i + 1]);
    const c2 = str[i + 2] === "=" ? -1 : chars.indexOf(str[i + 2]);
    const c3 = str[i + 3] === "=" ? -1 : chars.indexOf(str[i + 3]);
    if (c0 < 0 || c1 < 0) break;
    bytes.push((c0 << 2) | (c1 >> 4));
    if (c2 >= 0) bytes.push(((c1 & 15) << 4) | (c2 >> 2));
    if (c3 >= 0) bytes.push(((c2 & 3) << 6) | c3);
  }
  return new Uint8Array(bytes);
}

function readVarint(buf, pos) {
  let val = 0;
  let mul = 1;
  let i = pos;
  while (i < buf.length) {
    const b = buf[i++];
    val += (b & 0x7f) * mul;
    if ((b & 0x80) === 0) return { val, next: i };
    mul *= 128;
    if (mul > 2 ** 53) return null;
  }
  return null;
}

/**
 * Decodes raw protobuf wire fields (varint, 64-bit, length-delimited bytes, 32-bit).
 * Returns null if truncated or malformed.
 */
export function decodeProtobufFields(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf ?? 0);
  const fields = [];
  let i = 0;
  while (i < bytes.length) {
    const tag = readVarint(bytes, i);
    if (!tag) return null;
    i = tag.next;
    const field = Math.floor(tag.val / 8);
    const wire = tag.val & 7;
    if (field <= 0) return null;
    if (wire === 0) {
      const v = readVarint(bytes, i);
      if (!v) return null;
      i = v.next;
      fields.push({ field, wire, value: v.val });
    } else if (wire === 1) {
      if (i + 8 > bytes.length) return null;
      fields.push({ field, wire, value: bytes.subarray(i, i + 8) });
      i += 8;
    } else if (wire === 2) {
      const ln = readVarint(bytes, i);
      if (!ln || ln.val < 0 || ln.next + ln.val > bytes.length) return null;
      fields.push({ field, wire, value: bytes.subarray(ln.next, ln.next + ln.val) });
      i = ln.next + ln.val;
    } else if (wire === 5) {
      if (i + 4 > bytes.length) return null;
      fields.push({ field, wire, value: bytes.subarray(i, i + 4) });
      i += 4;
    } else {
      return null;
    }
  }
  return fields;
}

function decodeAsciiUtf8(bytes) {
  if (!bytes || bytes.length === 0) return "";
  if (typeof TextDecoder !== "undefined") {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return ""; }
  }
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

/**
 * Extracts token usage (`f1.f4.f2 + f1.f4.f5`) and model (`f1.f19`, `f1.f21`) from one
 * Antigravity `gen_metadata.data` protobuf row. Returns null for `f3` request snapshots.
 */
export function parseAgyGenMetadataRow(buf) {
  const root = decodeProtobufFields(buf);
  if (!root) return null;
  const f1Entry = root.find((f) => f.field === 1 && f.wire === 2);
  if (!f1Entry) return null;
  const f1 = decodeProtobufFields(f1Entry.value);
  if (!f1) return null;
  const f4Entry = f1.find((f) => f.field === 4 && f.wire === 2);
  if (!f4Entry) return null;
  const f4 = decodeProtobufFields(f4Entry.value);
  if (!f4) return null;

  let uncached = 0;
  let cached = 0;
  let seenTokenField = false;
  for (const item of f4) {
    if (item.wire !== 0) continue;
    if (item.field === 2) { uncached = item.value; seenTokenField = true; }
    if (item.field === 5) { cached = item.value; seenTokenField = true; }
  }
  if (!seenTokenField) return null;
  const usedTokens = uncached + cached;
  const f19 = f1.find((f) => f.field === 19 && f.wire === 2);
  const f21 = f1.find((f) => f.field === 21 && f.wire === 2);
  const model = f19 ? decodeAsciiUtf8(f19.value) || null : null;
  const modelLabel = f21 ? decodeAsciiUtf8(f21.value) || model : model;
  return { model, modelLabel, usedTokens };
}

/**
 * Scans an ordered (newest-first) list of `gen_metadata.data` buffers and returns normalized usage metrics.
 */
export function parseAgyGenMetadataRows(rows) {
  if (!Array.isArray(rows)) return null;
  for (const raw of rows) {
    const bytes = typeof raw === "string" ? decodeBase64(raw) : raw;
    const parsed = parseAgyGenMetadataRow(bytes);
    if (!parsed) continue;
    const maxTokens = inferMaxTokens("agy", parsed.model, parsed.usedTokens, null);
    return {
      model: parsed.model || "antigravity",
      modelLabel: parsed.modelLabel || parsed.model || "Antigravity",
      usedTokens: parsed.usedTokens,
      maxTokens,
      percentage: calcPercentage(parsed.usedTokens, maxTokens),
    };
  }
  return null;
}

const ID_FLAGS = {
  claude: ["--resume", "-r"],
  codex: ["resume"],
  agy: ["--conversation", "--resume", "-r"],
};

function commandWords(argv) {
  const list = Array.isArray(argv) ? argv.map(String) : [];
  const line = list[list.length - 1] ?? "";
  if (!list.includes("-Command") || !line.startsWith("& '")) return { words: list, shell: false };
  return { words: [...line.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'")), shell: true };
}

function extractIdFromWords(agent, words) {
  if (!words.length) return "";
  const prog = (words[0] ?? "").split(/[\\/]/).pop().replace(/\.(exe|cmd)$/i, "").toLowerCase();
  if (prog !== agent && !(agent === "claude" && words.some((w) => w.includes("claude-code")))) return "";
  const flags = ID_FLAGS[agent] ?? [];
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (flags.includes(w)) {
      const next = words[i + 1] ?? "";
      if (SAFE_ID.test(next) && next !== "continue" && next !== "last") return next;
    } else {
      for (const fl of flags) {
        if (fl.startsWith("-") && w.startsWith(`${fl}=`)) {
          const val = w.slice(fl.length + 1);
          if (SAFE_ID.test(val)) return val;
        }
      }
    }
  }
  return "";
}

/**
 * Extracts an explicit session ID from terminal command arguments (`foreground.argv` or `argv`).
 */
export function sessionFromArgv(agent, info, now = Date.now()) {
  const fgWords = info?.foreground?.argv;
  if (Array.isArray(fgWords) && fgWords.length) {
    const id = extractIdFromWords(agent, fgWords.map(String));
    if (id) return id;
  }
  const { words, shell } = commandWords(info?.argv);
  if (shell && !(info?.created_ms && now - Number(info.created_ms) <= FRESH_MS)) return "";
  return extractIdFromWords(agent, words);
}

export function explicitSessionId(agent, info, now = Date.now()) {
  const labels = info?.labels ?? {};
  for (const key of ["resume.session", "namer.session"]) {
    const v = labels[key];
    if (typeof v === "string" && SAFE_ID.test(v)) return v;
  }
  return sessionFromArgv(agent, info, now) || null;
}

/**
 * Matches one Claude Code terminal (`info`) against live session records (`[{ pid, sessionId, cwd, startedAt, root }]`).
 */
export function pickClaudeSession(info, registry) {
  const explicit = explicitSessionId("claude", info);
  if (explicit) {
    const known = registry.find((r) => r.sessionId === explicit);
    return { sessionId: explicit, root: known?.root ?? null, cwd: known?.cwd ?? info?.cwd ?? null };
  }
  const pids = [info?.pid, info?.foreground?.pid, Number(info?.labels?.["resume.pid"])]
    .filter((n) => Number.isInteger(n) && n > 0);
  const byPid = registry.find((r) => pids.includes(r.pid));
  if (byPid) return { sessionId: byPid.sessionId, root: byPid.root ?? null, cwd: byPid.cwd };

  const folders = new Set([info?.cwd, info?.foreground?.cwd].filter(Boolean).map(normalizePath));
  const made = Number(info?.created_ms) || 0;
  const here = registry.filter((r) => folders.has(normalizePath(r.cwd)) && (!made || (r.startedAt ?? 0) >= made - 2000));
  return here.length === 1 ? { sessionId: here[0].sessionId, root: here[0].root ?? null, cwd: here[0].cwd } : null;
}

/**
 * Matches Codex terminals (`[{ address, cwd, createdMs, sessionId }]`) against session metadata
 * (`[{ id, cwd, startMs, filePath }]`) without guessing when multiple panes share a CWD ambiguously.
 */
export function pickCodexSession(items, sessions) {
  const matches = new Map();
  const taken = new Set();
  for (const item of items) {
    if (item.sessionId) {
      const hit = sessions.find((s) => s.id === item.sessionId);
      if (hit) {
        matches.set(item.address, hit);
        taken.add(hit.id);
      }
    }
  }
  const unresolved = items.filter((item) => !matches.has(item.address));
  for (const item of unresolved) {
    const folder = normalizePath(item.cwd);
    if (!folder) continue;
    const sameCwd = unresolved.filter((o) => normalizePath(o.cwd) === folder);
    const candidates = sessions.filter((s) => normalizePath(s.cwd) === folder && !taken.has(s.id));
    if (!candidates.length) continue;
    if (sameCwd.length === 1) {
      const made = Number(item.createdMs) || 0;
      const valid = made ? candidates.filter((s) => (s.startMs || 0) >= made - 5000) : [];
      const pick = valid.length ? valid[0] : (candidates.length === 1 ? candidates[0] : null);
      if (pick) {
        matches.set(item.address, pick);
        taken.add(pick.id);
      }
    } else {
      const made = Number(item.createdMs) || 0;
      if (!made) continue;
      const valid = candidates.filter((s) => (s.startMs || 0) >= made - 5000);
      if (valid.length === 1) {
        matches.set(item.address, valid[0]);
        taken.add(valid[0].id);
      }
    }
  }
  return matches;
}

/**
 * Matches Antigravity terminals against `conversation_summaries` rows (`[{ id, workspaces, updatedMs }]`).
 */
export function pickAgySession(items, summaries) {
  const matches = new Map();
  const taken = new Set();
  for (const item of items) {
    if (item.sessionId) {
      matches.set(item.address, { id: item.sessionId });
      taken.add(item.sessionId);
    }
  }
  const unresolved = items.filter((item) => !matches.has(item.address));
  for (const item of unresolved) {
    const folder = normalizePath(item.cwd);
    if (!folder) continue;
    const sameCwd = unresolved.filter((o) => normalizePath(o.cwd) === folder);
    const candidates = summaries.filter((s) => !taken.has(s.id) && (s.workspaces ?? []).some((w) => normalizePath(w) === folder));
    if (!candidates.length) continue;
    const made = Number(item.createdMs) || 0;
    const valid = made ? candidates.filter((s) => (s.updatedMs || 0) >= made - 5000) : [];
    if (sameCwd.length === 1) {
      const pick = valid.length ? valid[0] : (candidates.length === 1 ? candidates[0] : null);
      if (pick) {
        matches.set(item.address, pick);
        taken.add(pick.id);
      }
    } else if (valid.length === 1) {
      matches.set(item.address, valid[0]);
      taken.add(valid[0].id);
    }
  }
  return matches;
}

export function buildMetrics(address, agent, parsed, now = Date.now()) {
  if (!parsed) return null;
  return {
    address,
    agent,
    model: parsed.model ?? null,
    modelLabel: parsed.modelLabel ?? parsed.model ?? null,
    usedTokens: parsed.usedTokens,
    maxTokens: parsed.maxTokens,
    percentage: parsed.percentage,
    updatedAt: now,
  };
}

// `NODE_PROBE_SCRIPT` is imported from `./context-probe-script.js`, generated by
// `node tools/sync-context-probe.mjs` from `powermods-core-app/mods/powermods-core/context-probe.mjs`.

// Fallback Python script for Antigravity SQLite reads when a remote host has Node < 22.5 (no node:sqlite).
const PY_AGY_SCRIPT = `
import sys, os, json, sqlite3, base64
from urllib.parse import unquote

req = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
items = req.get("items", [])
home = os.path.expanduser("~")
roots = [p for p in [os.path.join(home, ".gemini", "antigravity-cli"), os.path.join(home, ".gemini", "antigravity")] if os.path.isdir(p)]

def norm(p):
    s = str(p or "").strip()
    if s.startswith("file://"):
        s = unquote(s[7:])
        if len(s) >= 3 and s[0] == "/" and s[2] == ":":
            s = s[1:]
    return s.replace("\\\\", "/").rstrip("/").lower()

summaries = []
for root in roots:
    sdb = os.path.join(root, "conversation_summaries.db")
    if not os.path.isfile(sdb): continue
    try:
        con = sqlite3.connect("file:" + sdb + "?mode=ro", uri=True, timeout=1.0)
        for cid, wjson, lmt in con.execute("SELECT conversation_id, workspace_uris, last_modified_time FROM conversation_summaries WHERE parent_conversation_id = '' AND killed = 0 ORDER BY last_modified_time DESC LIMIT 40"):
            try: uris = json.loads(wjson or "[]")
            except Exception: uris = []
            summaries.append({"id": cid, "workspaces": uris, "lmt": str(lmt or "")})
        con.close()
    except Exception:
        pass

taken = set()
resolved = {}
for item in items:
    sid = item.get("sessionId")
    if sid:
        resolved[item["address"]] = sid
        taken.add(sid)

unresolved = [i for i in items if i["address"] not in resolved]
for item in unresolved:
    folder = norm(item.get("cwd"))
    if not folder: continue
    same = [o for o in unresolved if norm(o.get("cwd")) == folder]
    cands = [s for s in summaries if s["id"] not in taken and any(norm(w) == folder for w in s["workspaces"])]
    if not cands: continue
    if len(same) == 1 and len(cands) >= 1:
        resolved[item["address"]] = cands[0]["id"]
        taken.add(cands[0]["id"])

out = {}
for addr, sid in resolved.items():
    for root in roots:
        dbp = os.path.join(root, "conversations", sid + ".db")
        if not os.path.isfile(dbp): continue
        try:
            con = sqlite3.connect("file:" + dbp + "?mode=ro", uri=True, timeout=1.0)
            rows = con.execute("SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 10").fetchall()
            b64s = [base64.b64encode(d).decode("ascii") for _, d in rows if d and len(d) < 65536]
            con.close()
            if b64s:
                out[addr] = {"sessionId": sid, "rows": b64s}
            break
        except Exception:
            pass
sys.stdout.write(json.dumps(out))
`;

function terminalIdentity(info) {
  if (!info || typeof info !== "object") return null;
  if (info.pid == null && info.created_ms == null) return null;
  return `${info.pid ?? ""}|${info.created_ms ?? ""}`;
}

function mergeTerminalInfo(cachedInfo, candidate) {
  const base = cachedInfo && typeof cachedInfo === "object" ? { ...cachedInfo } : {};
  if (!candidate || typeof candidate !== "object") return Object.keys(base).length ? base : null;
  if (candidate.cwd != null) base.cwd = candidate.cwd;
  if (candidate.pid != null) base.pid = candidate.pid;
  if (candidate.created_ms != null) base.created_ms = candidate.created_ms;
  if (candidate.foreground && typeof candidate.foreground === "object") base.foreground = candidate.foreground;
  if (candidate.labels && typeof candidate.labels === "object") {
    base.labels = { ...(base.labels && typeof base.labels === "object" ? base.labels : {}), ...candidate.labels };
  }
  if (Array.isArray(candidate.argv) && (candidate.created_ms != null || base.created_ms != null)) {
    base.argv = candidate.argv;
  }
  return Object.keys(base).length ? base : null;
}

/**
 * Tracks real-time context window usage across local and remote machines using batched probes.
 */
export class ContextTracker {
  constructor({ hc, exec, daemon = null }) {
    this.hc = hc;
    this.exec = exec;
    this.daemon = daemon;
    this.metrics = new Map(); // address -> ContextUsageMetrics
    this.infos = new Map(); // address -> { at, turn, info }
    this.lookups = new Map(); // address -> { turn, unresolvedSteps, failSteps, nextAt, identity }
    this.resolved = new Map(); // address -> sessionId
    this.headers = new Map(); // machine -> recent immutable Codex headers
  }

  lookupState(address, turn) {
    let state = this.lookups.get(address);
    if (!state) {
      state = { turn, unresolvedSteps: 0, failSteps: 0, nextAt: 0, identity: null };
      this.lookups.set(address, state);
    }
    return state;
  }

  applyIdentity(address, state, info) {
    const nextId = terminalIdentity(info);
    if (!nextId) return false;
    if (state.identity !== null && state.identity !== nextId) {
      state.identity = nextId;
      state.unresolvedSteps = 0;
      state.failSteps = 0;
      state.nextAt = 0;
      this.resolved.delete(address);
      return this.metrics.delete(address);
    }
    state.identity = nextId;
    return false;
  }

  async terminalInfo(candidate, now = Date.now(), onReset = null) {
    const addr = candidate.address;
    const kind = candidate.kind ?? agentKind(candidate.app);
    const state = this.lookupState(addr, candidate.turn);
    const hit = this.infos.get(addr);
    const mergedCached = mergeTerminalInfo(hit?.info ?? null, candidate);
    const liveMerged = mergeTerminalInfo(null, candidate);

    if (this.applyIdentity(addr, state, liveMerged)) onReset?.();

    const turnChanged = state.turn !== candidate.turn;
    if (turnChanged) {
      state.turn = candidate.turn;
      state.unresolvedSteps = 0;
      state.failSteps = 0;
      state.nextAt = 0;
    }

    const hasLiveCore = candidate.pid != null
      && candidate.created_ms != null
      && candidate.labels != null
      && typeof candidate.labels === "object";
    const hasLiveFg = candidate.foreground != null && typeof candidate.foreground === "object";
    if (hasLiveCore && (hasLiveFg || (kind && explicitSessionId(kind, liveMerged, now)))) {
      this.infos.set(addr, { at: now, turn: candidate.turn, info: liveMerged });
      state.failSteps = 0;
      return liveMerged;
    }

    if (!turnChanged && now < state.nextAt) return mergedCached;
    if (!this.hc) return mergedCached;

    try {
      const res = await this.hc(["get", addr, "--json"]);
      if (res?.code === 0) {
        const info = JSON.parse(res.stdout ?? "");
        if (info && typeof info === "object" && !info.error) {
          this.infos.set(addr, { at: now, turn: candidate.turn, info });
          const merged = mergeTerminalInfo(info, candidate);
          if (this.applyIdentity(addr, state, merged)) onReset?.();
          state.failSteps = 0;
          const hasSess = this.resolved.has(addr) || Boolean(kind && explicitSessionId(kind, merged, now));
          if (hasSess) {
            state.unresolvedSteps = 0;
            state.nextAt = now + INFO_TTL_MS;
          } else {
            const delay = UNRESOLVED_STEPS_MS[Math.min(state.unresolvedSteps, UNRESOLVED_STEPS_MS.length - 1)];
            state.unresolvedSteps += 1;
            state.nextAt = now + delay;
          }
          return merged;
        }
      }
    } catch {}

    const delay = FAIL_STEPS_MS[Math.min(state.failSteps, FAIL_STEPS_MS.length - 1)];
    state.failSteps += 1;
    state.nextAt = now + delay;
    return mergedCached;
  }

  async runPythonAgyFallback(machine, items) {
    if (!items.length || !this.exec) return {};
    const payload = JSON.stringify({ items });
    for (const py of ["python3", "python"]) {
      try {
        const res = await this.exec(py, ["-c", PY_AGY_SCRIPT, payload], { on: machine, timeout: 10000 });
        if (res?.code === 0 && res.stdout) return JSON.parse(res.stdout);
      } catch {}
    }
    return {};
  }

  /**
   * Refreshes context metrics for `candidates` (`[{ address, app, status, turn, cwd }]`).
   * Removes stale entries and remote entries (when `includeRemote` is false).
   * Returns true if `this.metrics` changed.
   */
  async refresh(candidates, { includeRemote = true, workingOnly = false, now = Date.now() } = {}) {
    const active = [];
    for (const c of candidates ?? []) {
      const kind = agentKind(c.app);
      if (!kind) continue;
      if (!includeRemote && machineOf(c.address)) continue;
      active.push({ ...c, kind });
    }

    const activeAddrs = new Set(active.map((c) => c.address));
    const machines = new Set(active.map((c) => machineOf(c.address)));
    for (const m of this.headers.keys()) if (!machines.has(m)) this.headers.delete(m);
    let changed = false;
    for (const addr of [...this.metrics.keys()]) {
      if (!activeAddrs.has(addr)) {
        this.metrics.delete(addr);
        changed = true;
      }
    }
    for (const addr of [...this.infos.keys()]) {
      if (!activeAddrs.has(addr)) this.infos.delete(addr);
    }
    for (const addr of [...this.lookups.keys()]) {
      if (!activeAddrs.has(addr)) this.lookups.delete(addr);
    }
    for (const addr of [...this.resolved.keys()]) {
      if (!activeAddrs.has(addr)) this.resolved.delete(addr);
    }

    if (!active.length || (!this.exec && !this.daemon)) return changed;

    // Keep idle metrics. Codex session matching still needs all peers on a working Codex
    // machine so two terminals in one folder cannot claim each other's session.
    const working = active.filter((c) => c.status === "working");
    const codexMachines = new Set(working.filter((c) => c.kind === "codex").map((c) => machineOf(c.address)));
    const selected = workingOnly ? active.filter((c) => c.status === "working" ||
      (c.kind === "codex" && codexMachines.has(machineOf(c.address)))) : active;
    const groups = new Map(); // machine (null = local) -> probe items
    await Promise.all(selected.map(async (c) => {
      const matchOnly = workingOnly && c.status !== "working";
      let info;
      if (matchOnly) {
        const state = this.lookupState(c.address, c.turn);
        info = mergeTerminalInfo(this.infos.get(c.address)?.info ?? null, c);
        if (this.applyIdentity(c.address, state, info)) changed = true;
      } else {
        info = await this.terminalInfo(c, now, () => { changed = true; });
      }
      const explicit = explicitSessionId(c.kind, info, now);
      const cachedSid = this.resolved.get(c.address) || null;
      // Claude and Codex get the earlier answer as a hint only: /clear moves the terminal to a new
      // session, and the probe must be free to find it.
      const sessionId = c.kind === "agy" ? explicit || cachedSid : explicit || null;
      const pids = [info?.pid, info?.foreground?.pid, Number(info?.labels?.["resume.pid"])]
        .filter((n) => Number.isInteger(n) && n > 0);
      const machine = machineOf(c.address);
      if (!groups.has(machine)) groups.set(machine, []);
      groups.get(machine).push({
        address: c.address,
        agent: c.kind,
        matchOnly,
        sessionId,
        hint: cachedSid,
        pids,
        cwd: info?.foreground?.cwd || c.cwd || info?.cwd || null,
        createdMs: Number(info?.created_ms) || 0,
      });
    }));

    const updates = new Map();
    const drops = new Set();
    // Records one probe answer. A session without usage yet removes the usage of an other session.
    const take = (addr, agent, sessionId, parsed) => {
      const sid = sessionId || null;
      if (sid) {
        const prevSid = this.resolved.get(addr) ?? null;
        this.resolved.set(addr, sid);
        const state = this.lookups.get(addr);
        if (state && prevSid !== sid) {
          state.unresolvedSteps = 0;
          state.failSteps = 0;
          state.nextAt = now + INFO_TTL_MS;
        }
      }
      const m = buildMetrics(addr, agent, parsed, now);
      if (m) {
        m.sessionId = sid;
        updates.set(addr, m);
      } else if (sid && this.metrics.get(addr)?.sessionId && this.metrics.get(addr).sessionId !== sid) {
        drops.add(addr);
      }
    };
    await Promise.all([...groups].map(async ([machine, groupItems]) => {
      let data = null;
      const items = { items: groupItems };
      if (groupItems.some((i) => i.agent === "codex") && JSON.stringify(groupItems).length < 6000) {
        items.headers = this.headers.get(machine);
      }
      if (machine === null && this.daemon) {
        try {
          const d = typeof this.daemon === "function" ? this.daemon() : this.daemon;
          if (d && typeof d.contextProbe === "function") {
            const res = await d.contextProbe(items);
            if (res && typeof res === "object" && !res.error) data = res;
          }
        } catch {
          data = null;
        }
      }
      if (!data && this.exec) {
        try {
          const res = await this.exec("node", ["-e", NODE_PROBE_SCRIPT, JSON.stringify(items)], {
            on: machine,
            timeout: 10000,
          });
          if (res?.code === 0 && res.stdout) data = JSON.parse(res.stdout);
        } catch {
          data = null;
        }
      }
      if (!data) return;
      if (data.headers?.length) this.headers.set(machine, data.headers);

      const allowed = new Set(groupItems.map((i) => i.address));
      for (const [addr, hit] of Object.entries(data.claude ?? {})) {
        if (!allowed.has(addr)) continue;
        take(addr, "claude", hit.sessionId, parseClaudeTail(hit.line));
      }
      for (const [addr, hit] of Object.entries(data.codex ?? {})) {
        if (!allowed.has(addr)) continue;
        take(addr, "codex", hit.sessionId, parseCodexTail((hit.lines ?? []).join("\n")));
      }

      let agyEntries = data.agy ?? {};
      if (Array.isArray(data.needsPythonAgy) && data.needsPythonAgy.length) {
        agyEntries = { ...agyEntries, ...(await this.runPythonAgyFallback(machine, data.needsPythonAgy)) };
      }
      for (const [addr, hit] of Object.entries(agyEntries)) {
        if (!allowed.has(addr)) continue;
        take(addr, "agy", hit.sessionId, parseAgyGenMetadataRows(hit.rows));
      }
    }));

    for (const addr of drops) {
      if (this.metrics.delete(addr)) changed = true;
    }
    for (const [addr, nextMetric] of updates.entries()) {
      const prev = this.metrics.get(addr);
      if (
        !prev
        || prev.usedTokens !== nextMetric.usedTokens
        || prev.maxTokens !== nextMetric.maxTokens
        || prev.percentage !== nextMetric.percentage
        || prev.model !== nextMetric.model
        || prev.sessionId !== nextMetric.sessionId
      ) {
        this.metrics.set(addr, nextMetric);
        changed = true;
      }
    }

    return changed;
  }
}
