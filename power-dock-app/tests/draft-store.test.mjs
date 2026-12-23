import test from "node:test";
import assert from "node:assert/strict";

import { CODES, LIMITS, sha256Hex } from "../mods/power-dock/protocol.js";
import {
  draftKey,
  readDraft,
  writeDraft,
  clearDraft,
  checkCapacity,
  listDraftsForWorktree,
  pruneTombstones,
  checkConflict,
  invalidateQuotaCache,
} from "../mods/power-dock/draft-store.js";
import { createDraftWriter } from "../mods/power-dock/draft-writer.js";

function makeMemIo() {
  const files = new Map();
  let failNextWrite = null;
  let casConflictCount = 0;
  let unlinked = [];

  const io = {
    files,
    unlinked,
    setFailNextWrite(msg) {
      failNextWrite = msg;
    },
    setCasConflicts(n) {
      casConflictCount = n;
    },
    async readdir(dir) {
      const prefix = `${String(dir).replace(/[\\/]+$/, "")}/`;
      const out = [];
      for (const k of files.keys()) {
        if (k.startsWith(prefix)) out.push(k.slice(prefix.length));
      }
      return out;
    },
    async mkdir() {},
    async readTextFile(p) {
      if (!files.has(p)) {
        const e = new Error("ENOENT: no such file");
        throw e;
      }
      const v = files.get(p);
      if (v === "__TOO_LARGE__") {
        throw new Error("file too large: exceeds 1 MiB limit");
      }
      return v;
    },
    async writeTextFile(p, text, expected) {
      if (failNextWrite) {
        const msg = failNextWrite;
        failNextWrite = null;
        throw new Error(msg);
      }
      if (casConflictCount > 0) {
        casConflictCount -= 1;
        throw new Error("CAS conflict: file changed since expected snapshot");
      }
      const cur = files.has(p) ? files.get(p) : null;
      if (expected !== undefined && cur !== expected) {
        throw new Error("CAS conflict: expected snapshot mismatch");
      }
      files.set(p, text);
    },
    async unlink(p) {
      files.delete(p);
      unlinked.push(p);
    },
  };
  return io;
}

test("TC-03: distinct keys, exact 512 KiB / 768 KiB caps, and 16 MiB active quota", async () => {
  const dir = "C:/tmp/pd-drafts-tc03";
  invalidateQuotaCache(dir);
  const io = makeMemIo();

  const k1 = draftKey({ worktree: "D:\\RepoA", panelId: "specs", targetRel: "docs/spec.md" });
  const k2 = draftKey({ worktree: "D:\\RepoB", panelId: "specs", targetRel: "docs/spec.md" });
  const k3 = draftKey({ worktree: "D:\\RepoA", panelId: "specs", targetRel: "sub/spec.md" });
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);

  // Exact 512 KiB payload passes
  const exactOk = await writeDraft(io, dir, {
    record: {
      panelId: "specs",
      worktree: "D:\\RepoA",
      targetRel: "docs/spec.md",
      payload: { text: "a".repeat(LIMITS.maxPayloadBytes) },
    },
  });
  assert.equal(exactOk.ok, true);
  assert.equal(exactOk.revision, 1);

  // +1 byte over 512 KiB fails CAPACITY_EXCEEDED
  const overPayload = await writeDraft(io, dir, {
    record: {
      panelId: "specs",
      worktree: "D:\\RepoA",
      targetRel: "docs/spec.md",
      payload: { text: "a".repeat(LIMITS.maxPayloadBytes + 1) },
    },
  });
  assert.equal(overPayload.ok, false);
  assert.equal(overPayload.code, CODES.CAPACITY_EXCEEDED);

  // Over-768 KiB serialized JSON via escaping (<= 512 KiB raw chars? use quote escaping)
  const quoteOver = await writeDraft(io, dir, {
    record: {
      panelId: "specs",
      worktree: "D:\\RepoA",
      targetRel: "docs/escape.md",
      payload: { text: '"'.repeat(400000) },
    },
  });
  assert.equal(quoteOver.ok, false);
  assert.equal(quoteOver.code, CODES.CAPACITY_EXCEEDED);

  // Corrupt + >1 MiB unreadable files count toward 16 MiB cap
  io.files.set(`${dir}/badjson.json`, "{not valid json");
  io.files.set(`${dir}/huge.json`, "__TOO_LARGE__");
  invalidateQuotaCache(dir);
  const full = await checkCapacity(io, dir, { key: "newkey", incomingBytes: LIMITS.maxTotalBytes });
  assert.equal(full.ok, false);
  assert.equal(full.code, CODES.STORE_FULL);

  // Replacing existing active draft subtracts prior size
  const replace = await writeDraft(io, dir, {
    record: {
      panelId: "specs",
      worktree: "D:\\RepoA",
      targetRel: "docs/spec.md",
      payload: { text: "smaller" },
    },
  });
  assert.equal(replace.ok, true);
  assert.equal(replace.revision, 2);

  // Tombstones excluded from active quota and listDraftsForWorktree
  const clr = await clearDraft(io, dir, { key: k1, expectedRevision: 2 });
  assert.equal(clr.ok, true);
  assert.equal(clr.cleared, true);
  assert.equal(clr.record.status, "cleared");
  assert.equal(clr.record.clearedRevision, 2);

  const list = await listDraftsForWorktree(io, dir, "D:\\RepoA");
  assert.equal(list.ok, true);
  assert.equal(list.drafts.length, 0);
  assert.equal(list.unsupported.length, 2);

  // Write after tombstone advances revision monotonically
  const afterTomb = await writeDraft(io, dir, {
    record: {
      panelId: "specs",
      worktree: "D:\\RepoA",
      targetRel: "docs/spec.md",
      payload: { text: "rev3" },
    },
  });
  assert.equal(afterTomb.ok, true);
  assert.equal(afterTomb.revision, 3);
});

test("TC-04: CAS conflict, write failure, unknown schema intact, clear reasons, diskMeta", async () => {
  const dir = "C:/tmp/pd-drafts-tc04";
  invalidateQuotaCache(dir);
  const io = makeMemIo();

  // Unknown schema never overwritten or deleted
  io.files.set(`${dir}/future.json`, JSON.stringify({ schemaVersion: 99, payload: { text: "keep" } }));
  const futRead = await readDraft(io, dir, "future");
  assert.equal(futRead.ok, false);
  assert.equal(futRead.code, CODES.UNSUPPORTED_SCHEMA);
  const futClr = await clearDraft(io, dir, { key: "future", expectedRevision: 1 });
  assert.equal(futClr.ok, false);
  assert.equal(futClr.code, CODES.UNSUPPORTED_SCHEMA);
  assert.ok(io.files.has(`${dir}/future.json`));

  // Missing draft clear
  assert.deepEqual(await clearDraft(io, dir, { key: "missing", expectedRevision: 1 }), {
    ok: true,
    cleared: false,
    reason: "not-found",
  });

  // Write failure never reports saved
  io.setFailNextWrite("EACCES disk full");
  const badWrite = await writeDraft(io, dir, {
    record: { panelId: "changes", worktree: "D:\\Repo", targetRel: "commit-message", payload: { text: "msg" } },
  });
  assert.equal(badWrite.ok, false);
  assert.equal(badWrite.code, CODES.WRITE_FAILED);

  // Newer revision survives stale clear
  const w1 = await writeDraft(io, dir, {
    record: { panelId: "changes", worktree: "D:\\Repo", targetRel: "commit-message", payload: { text: "v1" }, baseHash: "h1", baseMtimeMs: 10 },
  });
  const w2 = await writeDraft(io, dir, {
    record: { panelId: "changes", worktree: "D:\\Repo", targetRel: "commit-message", payload: { text: "v2" }, baseHash: "h1", baseMtimeMs: 10 },
  });
  assert.equal(w2.revision, 2);
  const stale = await clearDraft(io, dir, { key: w1.record.key, expectedRevision: 1 });
  assert.equal(stale.ok, true);
  assert.equal(stale.cleared, false);
  assert.equal(stale.reason, "newer-revision-exists");
  const stillThere = await readDraft(io, dir, w1.record.key);
  assert.equal(stillThere.record.payload.text, "v2");

  // Already cleared
  await clearDraft(io, dir, { key: w1.record.key, expectedRevision: 2 });
  const again = await clearDraft(io, dir, { key: w1.record.key, expectedRevision: 2 });
  assert.equal(again.ok, true);
  assert.equal(again.cleared, false);
  assert.equal(again.reason, "already-cleared");

  // Prune old tombstones only
  const tomb = JSON.parse(io.files.get(`${dir}/${w1.record.key}.json`));
  tomb.updatedAt = Date.now() - 86400000 - 1000;
  io.files.set(`${dir}/${w1.record.key}.json`, JSON.stringify(tomb));
  const pruned = await pruneTombstones(io, dir, 86400000);
  assert.equal(pruned.pruned, 1);

  // Conflict rule: equal baseHash with changed mtime is NOT a conflict
  assert.deepEqual(checkConflict({ baseHash: "h1", baseMtimeMs: 10 }, { currentHash: "h1", currentMtimeMs: 999 }), {
    conflict: false,
  });
  assert.equal(
    checkConflict({ baseHash: "h1", baseMtimeMs: 10 }, { currentHash: "h2", currentMtimeMs: 10 }).conflict,
    true,
  );
});

test("TC-05: DraftWriter bounds memory to <=2 snapshots across 50 edits + 1 CAS retry", async () => {
  const dir = "C:/tmp/pd-drafts-tc05";
  invalidateQuotaCache(dir);
  const io = makeMemIo();
  const timers = [];
  const writer = createDraftWriter({
    storeIo: io,
    dir,
    debounceMs: 250,
    scheduleFn: (_ms, fn) => {
      const t = { cancelled: false, fn, cancel() { this.cancelled = true; } };
      timers.push(t);
      return t;
    },
  });

  const key = draftKey({ worktree: "D:\\Repo", panelId: "changes", targetRel: "commit-message" });
  for (let i = 1; i <= 50; i += 1) {
    writer.schedule({
      key,
      panelId: "changes",
      worktree: "D:\\Repo",
      targetRel: "commit-message",
      payload: { text: `edit-${i}` },
    });
  }
  io.setCasConflicts(1);
  await writer.flushNow();
  const st = writer.stats();
  assert.ok(st.maxBuffered <= 2);
  assert.equal(st.retries, 1);
  assert.equal(st.writes, 1);
  assert.equal(writer.latestRevision(key), 1);

  const saved = await readDraft(io, dir, key);
  assert.equal(saved.record.payload.text, "edit-50");
  writer.dispose();
});

test("TC-05 concurrent flush waits for disk, retries a failed write and preserves edits newer than a clear", async () => {
  const io = makeMemIo(), dir = "C:/tmp/pd-drain";
  const writer = createDraftWriter({ storeIo: io, dir });
  const base = { worktree: "D:/Repo", panelId: "specs", targetRel: "a.md" };
  const key = writer.schedule({ ...base, payload: { text: "pending" } });
  io.setFailNextWrite("EACCES");
  const first = writer.flushNow(key);
  const second = writer.flushNow(key);
  assert.equal((await first).ok, false);
  assert.equal((await second).ok, false);
  assert.equal((await writer.flushNow(key)).revision, 1);
  writer.schedule({ ...base, payload: { text: "newer" } });
  assert.equal((await writer.clearMatching(key, 1)).cleared, false);
  assert.equal((await readDraft(io, dir, key)).record.payload.text, "newer");
  writer.dispose();
});

test("drafts of the same folder on two machines stay apart, local keys do not change", async () => {
  const dir = "C:/tmp/pd-drafts-ssh", io = makeMemIo();
  invalidateQuotaCache(dir);
  const target = { worktree: "D:/Repo", panelId: "specs", targetRel: "a.md" };
  assert.equal(draftKey(target), sha256Hex("d:/repo\0specs\0a.md").slice(0, 32));
  assert.equal(draftKey({ ...target, machine: null }), draftKey(target));
  const local = await writeDraft(io, dir, { record: { ...target, payload: { text: "local" } } });
  const remote = await writeDraft(io, dir, { record: { ...target, machine: "vps", payload: { text: "remote" } } });
  assert.notEqual(local.record.key, remote.record.key);
  assert.equal(remote.record.machine, "vps");
  const texts = async machine => (await listDraftsForWorktree(io, dir, "D:/Repo", machine)).drafts.map(d => d.payload.text);
  assert.deepEqual(await texts(), ["local"]);
  assert.deepEqual(await texts("vps"), ["remote"]);
  const cleared = await clearDraft(io, dir, { key: remote.record.key, expectedRevision: 1 });
  assert.equal(cleared.record.machine, "vps");
  assert.deepEqual(await texts(), ["local"]);
});
