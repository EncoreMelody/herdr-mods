import { CODES } from "./protocol.js";
import { clearDraft, draftKey, writeDraft } from "./draft-store.js";

export function createDraftWriter(opts = {}) {
  const {
    storeIo,
    dir,
    debounceMs = 250,
    scheduleFn,
    cancelFn,
    onStatus,
  } = opts;

  const entries = new Map();
  let disposed = false;

  function ensureEntry(key) {
    let entry = entries.get(key);
    if (!entry) {
      entry = {
        inFlight: null,
        pending: null,
        timer: null,
        latestRevision: 0,
        writes: 0,
        retries: 0,
        maxBuffered: 0,
      };
      entries.set(key, entry);
    }
    return entry;
  }

  function clearTimer(entry) {
    if (!entry.timer) return;
    if (typeof entry.timer.cancel === "function") {
      entry.timer.cancel();
    } else if (typeof cancelFn === "function") {
      cancelFn(entry.timer);
    }
    entry.timer = null;
  }

  function report(status) {
    if (typeof onStatus === "function") onStatus(status);
  }

  function bufferedCount(entry) {
    return (entry.inFlight ? 1 : 0) + (entry.pending ? 1 : 0);
  }

  async function runOne(key, entry, record) {
    entry.inFlight = record;
    entry.maxBuffered = Math.max(entry.maxBuffered, bufferedCount(entry));
    const work = (async () => {
      let res = await writeDraft(storeIo, dir, { record });
      if (!res.ok && res.code === CODES.CAS_CONFLICT) {
        entry.retries += 1;
        res = await writeDraft(storeIo, dir, { record });
      }
      return res;
    })();
    entry.inFlightPromise = work;
    const res = await work;
    entry.inFlight = null;
    entry.inFlightPromise = null;
    if (res.ok) {
      entry.writes += 1;
      entry.latestRevision = res.revision;
      report({ ok: true, key, revision: res.revision });
    } else {
      report({ ok: false, key, code: res.code });
    }
    return res;
  }

  async function drainKey(key) {
    const entry = entries.get(key);
    if (!entry) return { ok: true, skipped: true };
    clearTimer(entry);
    let lastRes = { ok: true, skipped: true, revision: entry.latestRevision };
    while (entry.inFlight || entry.pending) {
      if (entry.inFlight) {
        lastRes = await entry.inFlightPromise;
        if (!lastRes.ok) return lastRes;
        continue;
      }
      const next = entry.pending;
      entry.pending = null;
      lastRes = await runOne(key, entry, next);
      if (!lastRes.ok && !entry.pending) {
        entry.pending = next;
        return lastRes;
      }
    }
    return lastRes;
  }

  function schedule(record) {
    if (disposed || !record) return null;
    const key = record.key || draftKey(record);
    const entry = ensureEntry(key);
    entry.pending = { ...record, key };
    entry.maxBuffered = Math.max(entry.maxBuffered, bufferedCount(entry));
    clearTimer(entry);
    if (typeof scheduleFn === "function" && debounceMs > 0) {
      entry.timer = scheduleFn(debounceMs, () => {
        entry.timer = null;
        if (!entry.inFlight) {
          drainKey(key).catch((err) => {
            report({ ok: false, key, code: CODES.WRITE_FAILED, error: String(err?.message || err) });
          });
        }
      });
    }
    return key;
  }

  async function flushNow(targetKey) {
    if (targetKey) return drainKey(targetKey);
    const keys = [...entries.keys()];
    const results = {};
    for (const key of keys) {
      results[key] = await drainKey(key);
    }
    return results;
  }

  async function clearMatching(key, expectedRevision) {
    const entry = entries.get(key);
    if (entry) {
      if (entry.inFlight || entry.pending) {
        const flush = await drainKey(key);
        if (!flush.ok) return flush;
      }
      if (entry.pending || entry.latestRevision > expectedRevision) {
        return { ok: true, cleared: false, reason: "newer-revision-exists" };
      }
    }
    const res = await clearDraft(storeIo, dir, { key, expectedRevision });
    report({ ok: res.ok, key, cleared: Boolean(res.cleared), code: res.code, reason: res.reason });
    return res;
  }

  function latestRevision(key) {
    return entries.get(key)?.latestRevision || 0;
  }

  function stats() {
    let writes = 0;
    let retries = 0;
    let maxBuffered = 0;
    let pendingKeys = 0;
    for (const entry of entries.values()) {
      writes += entry.writes;
      retries += entry.retries;
      maxBuffered = Math.max(maxBuffered, entry.maxBuffered);
      if (entry.pending) pendingKeys += 1;
    }
    return { writes, retries, maxBuffered, pendingKeys };
  }

  function dispose() {
    disposed = true;
    for (const entry of entries.values()) {
      clearTimer(entry);
    }
  }

  return {
    schedule,
    flushNow,
    clearMatching,
    latestRevision,
    stats,
    dispose,
  };
}
