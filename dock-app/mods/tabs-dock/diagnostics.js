import { CODES, LIMITS, MOD_BY_PANEL_ID, utf8ByteLength } from "./protocol.js";

export const DIAG_SOURCES = [
  "primary-bar",
  "companion-bar",
  "helper",
  "spec-board",
  "git-client",
];

const VALID_PANELS = new Set([...Object.keys(MOD_BY_PANEL_ID), "companion"]);
const VALID_ROLES = new Set(["primary", "companion", "helper"]);
const VALID_STEPS = new Set([
  "ensure",
  "flush",
  "place",
  "ready",
  "commit",
  "abort",
  "return",
  "context",
  "close",
  "draft-read",
  "draft-write",
  "draft-clear",
  "recover",
  "rollback",
]);
const VALID_OUTCOMES = new Set(["ok", "error", "timeout", "cancelled", "declined", "conflict"]);
const VALID_CODES = new Set(Object.values(CODES));

function sanitizeShortString(value) {
  if (value == null) return null;
  const cleaned = String(value).replace(/[\\/]/g, "").slice(0, 64);
  return cleaned;
}

export function sanitizeEvent(raw = {}) {
  const ts = Number.isFinite(raw.ts) ? raw.ts : Date.now();
  const reqId = sanitizeShortString(raw.reqId);
  const projectHash = sanitizeShortString(raw.projectHash);
  const panel = raw.panel != null && VALID_PANELS.has(raw.panel) ? raw.panel : null;
  const role = raw.role != null && VALID_ROLES.has(raw.role) ? raw.role : "helper";
  const step = raw.step != null && VALID_STEPS.has(raw.step) ? raw.step : "ensure";
  const elapsedMs =
    Number.isFinite(raw.elapsedMs) && raw.elapsedMs >= 0 ? Math.round(raw.elapsedMs) : 0;
  const outcome = raw.outcome != null && VALID_OUTCOMES.has(raw.outcome) ? raw.outcome : "ok";
  const code = raw.code != null && VALID_CODES.has(raw.code) ? raw.code : null;
  const draftRevision =
    Number.isFinite(raw.draftRevision) && raw.draftRevision >= 0
      ? Math.floor(raw.draftRevision)
      : null;

  return {
    ts,
    reqId,
    projectHash,
    panel,
    role,
    step,
    elapsedMs,
    outcome,
    code,
    draftRevision,
  };
}

export function appendEvent(existing, event) {
  const source =
    existing && typeof existing.source === "string" && DIAG_SOURCES.includes(existing.source)
      ? existing.source
      : "helper";
  const prevEvents = Array.isArray(existing?.events) ? existing.events.map(sanitizeEvent) : [];
  const events = [...prevEvents, sanitizeEvent(event)];
  let dropped = 0;

  while (events.length > LIMITS.maxDiagEvents) {
    events.shift();
    dropped += 1;
  }

  let fileObj = { version: 1, source, events };
  while (events.length > 0 && utf8ByteLength(JSON.stringify(fileObj)) > LIMITS.maxDiagBytes) {
    events.shift();
    dropped += 1;
    fileObj = { version: 1, source, events };
  }

  return { fileObj, dropped };
}

function parentDir(filePath) {
  const s = String(filePath || "");
  const idx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  return idx > 0 ? s.slice(0, idx) : "";
}

export async function loadDiagnostics(io, filePath) {
  if (!io || typeof io.readTextFile !== "function") {
    return { ok: false, events: [] };
  }
  try {
    const raw = await io.readTextFile(filePath);
    if (raw == null || raw === "") return { ok: true, events: [] };
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.events)) {
      return { ok: false, events: [] };
    }
    return { ok: true, events: parsed.events.map(sanitizeEvent) };
  } catch (err) {
    const msg = String(err?.message || err || "");
    if (/ENOENT|not found|no such file/i.test(msg)) {
      return { ok: true, events: [] };
    }
    return { ok: false, events: [] };
  }
}

export async function recordDiagnostic(params = {}) {
  const { io, filePath, source, rawEvent } = params;
  if (!io || typeof io.writeTextFile !== "function" || !filePath) {
    return { ok: false, dropped: 0 };
  }
  const dir = parentDir(filePath);
  if (dir && typeof io.mkdir === "function") {
    try {
      await io.mkdir(dir, { recursive: true });
    } catch (err) {
      void err;
    }
  }
  const loaded = await loadDiagnostics(io, filePath);
  const existing = { version: 1, source, events: loaded.ok ? loaded.events : [] };
  const { fileObj, dropped } = appendEvent(existing, rawEvent);
  const serialized = JSON.stringify(fileObj);
  try {
    await io.writeTextFile(filePath, serialized);
    return { ok: true, dropped };
  } catch (err) {
    void err;
    return { ok: false, dropped };
  }
}

export function mergeDiagnostics(lists) {
  const merged = [];
  for (const list of lists || []) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (item && typeof item === "object") {
        merged.push(sanitizeEvent(item));
      }
    }
  }
  merged.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return merged;
}
