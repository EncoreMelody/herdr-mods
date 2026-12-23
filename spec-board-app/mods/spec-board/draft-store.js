import {
  CODES,
  LIMITS,
  canonicalPath,
  projectId,
  sha256Hex,
  utf8ByteLength,
} from "./protocol.js";

const SCHEMA_VERSION = 1;
const OVERSIZED_FILE_FALLBACK_BYTES = 1048576;
const quotaCache = new Map();

function joinPath(dir, name) {
  const clean = String(dir || "").replace(/[\\/]+$/, "");
  return `${clean}/${name}`;
}

function cacheKey(dir) {
  return canonicalPath(dir);
}

export function invalidateQuotaCache(dir) {
  if (dir == null) {
    quotaCache.clear();
    return;
  }
  quotaCache.delete(cacheKey(dir));
}

export function draftKey(input = {}) {
  const { worktree = "", machine = null, panelId = "", targetRel = "" } = input;
  const norm = projectId(worktree, machine);
  const rel = String(targetRel).trim().replace(/\\/g, "/");
  return sha256Hex(`${norm}\0${panelId}\0${rel}`).slice(0, 32);
}

export function validatePayload(record) {
  if (!record || typeof record !== "object") {
    return { ok: false, code: CODES.CORRUPT_JSON };
  }
  if (record.status === "cleared") {
    return { ok: true, bytes: 0 };
  }
  const text = record.payload?.text ?? "";
  const payloadBytes = utf8ByteLength(text);
  if (payloadBytes > LIMITS.maxPayloadBytes) {
    return { ok: false, code: CODES.CAPACITY_EXCEEDED, bytes: payloadBytes };
  }
  const recordBytes = utf8ByteLength(JSON.stringify(record));
  if (recordBytes > LIMITS.maxRecordBytes) {
    return { ok: false, code: CODES.CAPACITY_EXCEEDED, bytes: recordBytes };
  }
  return { ok: true, bytes: recordBytes };
}

function isNotFoundError(err) {
  return /ENOENT|not found|no such file/i.test(String(err?.message || err || ""));
}

function isTooLargeError(err) {
  return /too large|exceeds|1\s*mib|max.*size/i.test(String(err?.message || err || ""));
}

function mapWriteError(err) {
  const msg = String(err?.message || err || "");
  if (/conflict|changed|expected|cas|mismatch/i.test(msg)) return CODES.CAS_CONFLICT;
  if (/outside|not allowed|invalid path|permission/i.test(msg)) return CODES.INVALID_PATH;
  return CODES.WRITE_FAILED;
}

export async function readDraft(io, dir, key) {
  const filePath = joinPath(dir, `${key}.json`);
  try {
    const raw = await io.readTextFile(filePath);
    if (raw == null) return { ok: false, code: CODES.NOT_FOUND };
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      void err;
      return { ok: false, code: CODES.CORRUPT_JSON, bytes: utf8ByteLength(raw) };
    }
    if (!parsed || typeof parsed !== "object") {
      return { ok: false, code: CODES.CORRUPT_JSON, bytes: utf8ByteLength(raw) };
    }
    if (parsed.schemaVersion !== SCHEMA_VERSION) {
      return { ok: false, code: CODES.UNSUPPORTED_SCHEMA, bytes: utf8ByteLength(raw), record: parsed };
    }
    return { ok: true, record: parsed, raw, bytes: utf8ByteLength(raw) };
  } catch (err) {
    if (isNotFoundError(err)) return { ok: false, code: CODES.NOT_FOUND };
    if (isTooLargeError(err)) {
      return { ok: false, code: CODES.CORRUPT_JSON, bytes: OVERSIZED_FILE_FALLBACK_BYTES };
    }
    return { ok: false, code: mapWriteError(err) };
  }
}

async function scanStore(io, dir) {
  const byKey = new Map();
  let totalActiveBytes = 0;
  let entries = [];
  if (typeof io.readdir === "function") {
    try {
      entries = await io.readdir(dir);
    } catch (err) {
      if (!isNotFoundError(err)) {
        return { ok: false, code: mapWriteError(err), totalActiveBytes: 0, byKey };
      }
      entries = [];
    }
  }
  for (const entry of entries || []) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (!name || !name.endsWith(".json")) continue;
    const key = name.slice(0, -5);
    const res = await readDraft(io, dir, key);
    if (res.ok && res.record.status === "cleared") {
      byKey.set(key, 0);
      continue;
    }
    if (res.ok) {
      byKey.set(key, res.bytes);
      totalActiveBytes += res.bytes;
    } else if (res.code === CODES.CORRUPT_JSON || res.code === CODES.UNSUPPORTED_SCHEMA) {
      const sz = res.bytes || OVERSIZED_FILE_FALLBACK_BYTES;
      byKey.set(key, sz);
      totalActiveBytes += sz;
    }
  }
  quotaCache.set(cacheKey(dir), { totalActiveBytes, byKey });
  return { ok: true, totalActiveBytes, byKey };
}

export async function checkCapacity(io, dir, opts = {}) {
  const { key, incomingBytes = 0, forceRescan = false } = opts;
  const ck = cacheKey(dir);
  let state = forceRescan ? null : quotaCache.get(ck);
  if (!state) {
    const scanned = await scanStore(io, dir);
    if (!scanned.ok) return { ok: false, totalActiveBytes: 0, code: scanned.code };
    state = { totalActiveBytes: scanned.totalActiveBytes, byKey: scanned.byKey };
  }
  const existingBytes = key ? state.byKey.get(key) || 0 : 0;
  const projected = state.totalActiveBytes - existingBytes + incomingBytes;
  if (projected > LIMITS.maxTotalBytes) {
    return { ok: false, totalActiveBytes: state.totalActiveBytes, code: CODES.STORE_FULL };
  }
  return { ok: true, totalActiveBytes: projected };
}

function updateCachedSize(dir, key, newBytes) {
  const state = quotaCache.get(cacheKey(dir));
  if (!state) return;
  const prev = state.byKey.get(key) || 0;
  state.byKey.set(key, newBytes);
  state.totalActiveBytes = Math.max(0, state.totalActiveBytes - prev + newBytes);
}

export async function writeDraft(io, dir, opts = {}) {
  const { record, expectedRaw = null } = opts;
  if (!record || typeof record !== "object") {
    return { ok: false, code: CODES.CORRUPT_JSON };
  }
  const key = record.key || draftKey(record);
  const prior = await readDraft(io, dir, key);
  if (!prior.ok && prior.code !== CODES.NOT_FOUND) return { ok: false, code: prior.code };
  const prevRev = prior.ok
    ? Math.max(Number(prior.record.revision) || 0, Number(prior.record.clearedRevision) || 0)
    : 0;
  const nextRecord = {
    schemaVersion: SCHEMA_VERSION,
    key,
    panelId: record.panelId,
    worktree: record.worktree,
    machine: record.machine || null,
    canonicalWorktree: projectId(record.worktree, record.machine),
    targetRel: String(record.targetRel || "").trim().replace(/\\/g, "/"),
    status: "active",
    revision: prevRev + 1,
    clearedRevision: prior.ok ? Number(prior.record.clearedRevision) || 0 : 0,
    payload: { ...(record.payload || {}) },
    baseHash: record.baseHash ?? null,
    baseMtimeMs: record.baseMtimeMs ?? null,
    head: record.head ?? null,
    updatedAt: Number.isFinite(record.updatedAt) ? record.updatedAt : Date.now(),
  };

  const valid = validatePayload(nextRecord);
  if (!valid.ok) return { ok: false, code: valid.code };

  const cap = await checkCapacity(io, dir, { key, incomingBytes: valid.bytes });
  if (!cap.ok) return { ok: false, code: cap.code };

  const raw = JSON.stringify(nextRecord);
  if (typeof io.mkdir === "function") {
    try {
      await io.mkdir(dir, { recursive: true });
    } catch (err) {
      void err;
    }
  }
  const expected = expectedRaw !== null ? expectedRaw : prior.ok ? prior.raw : null;
  try {
    await io.writeTextFile(joinPath(dir, `${key}.json`), raw, expected);
    updateCachedSize(dir, key, utf8ByteLength(raw));
    return { ok: true, record: nextRecord, raw, revision: nextRecord.revision };
  } catch (err) {
    return { ok: false, code: mapWriteError(err) };
  }
}

export async function clearDraft(io, dir, opts = {}) {
  const { key, expectedRevision } = opts;
  const prior = await readDraft(io, dir, key);
  if (!prior.ok) {
    if (prior.code === CODES.NOT_FOUND) {
      return { ok: true, cleared: false, reason: "not-found" };
    }
    return { ok: false, code: prior.code };
  }
  if (prior.record.status === "cleared") {
    return { ok: true, cleared: false, reason: "already-cleared", record: prior.record };
  }
  if (prior.record.revision !== expectedRevision) {
    return { ok: true, cleared: false, reason: "newer-revision-exists", record: prior.record };
  }
  const tombstone = {
    schemaVersion: SCHEMA_VERSION,
    key,
    panelId: prior.record.panelId,
    worktree: prior.record.worktree,
    machine: prior.record.machine || null,
    canonicalWorktree: prior.record.canonicalWorktree,
    targetRel: prior.record.targetRel,
    status: "cleared",
    revision: expectedRevision,
    clearedRevision: expectedRevision,
    payload: null,
    baseHash: null,
    baseMtimeMs: null,
    head: null,
    updatedAt: Date.now(),
  };
  try {
    await io.writeTextFile(joinPath(dir, `${key}.json`), JSON.stringify(tombstone), prior.raw);
    updateCachedSize(dir, key, 0);
    return { ok: true, cleared: true, record: tombstone };
  } catch (err) {
    return { ok: false, code: mapWriteError(err) };
  }
}

export async function listDraftsForWorktree(io, dir, worktree, machine = null) {
  const target = projectId(worktree, machine);
  const drafts = [];
  const unsupported = [];
  let entries = [];
  if (typeof io.readdir === "function") {
    try {
      entries = await io.readdir(dir);
    } catch (err) {
      if (isNotFoundError(err)) return { ok: true, drafts, unsupported };
      return { ok: false, code: mapWriteError(err), drafts, unsupported };
    }
  }
  for (const entry of entries || []) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (!name || !name.endsWith(".json")) continue;
    const key = name.slice(0, -5);
    const res = await readDraft(io, dir, key);
    if (!res.ok) {
      if (res.code === CODES.UNSUPPORTED_SCHEMA || res.code === CODES.CORRUPT_JSON) {
        unsupported.push({ key, code: res.code });
      }
      continue;
    }
    if (res.record.status !== "active") continue;
    if (projectId(res.record.worktree, res.record.machine) === target) {
      drafts.push(res.record);
    }
  }
  return { ok: true, drafts, unsupported };
}

export async function pruneTombstones(io, dir, maxAgeMs = 86400000) {
  if (!io || typeof io.unlink !== "function" || typeof io.readdir !== "function") {
    return { pruned: 0 };
  }
  const now = Date.now();
  let entries = [];
  try {
    entries = await io.readdir(dir);
  } catch (err) {
    void err;
    return { pruned: 0 };
  }
  let pruned = 0;
  for (const entry of entries || []) {
    const name = typeof entry === "string" ? entry : entry?.name;
    if (!name || !name.endsWith(".json")) continue;
    const key = name.slice(0, -5);
    const res = await readDraft(io, dir, key);
    if (!res.ok || res.record.status !== "cleared") continue;
    if (now - (Number(res.record.updatedAt) || 0) >= maxAgeMs) {
      try {
        await io.unlink(joinPath(dir, name));
        pruned += 1;
      } catch (err) {
        void err;
      }
    }
  }
  return { pruned };
}

export function checkConflict(record, diskMeta = {}) {
  const { currentHash = null, currentMtimeMs = null } = diskMeta;
  if (!record || record.baseHash == null || currentHash == null) {
    return { conflict: false };
  }
  if (record.baseHash !== currentHash) {
    return { conflict: true, reason: "base-hash-mismatch", currentHash, currentMtimeMs };
  }
  return { conflict: false };
}
