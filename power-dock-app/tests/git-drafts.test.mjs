import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createDraftWriter } from "../mods/power-dock/draft-writer.js";
import { draftKey, readDraft, invalidateQuotaCache } from "../mods/power-dock/draft-store.js";

const source = name => readFileSync("git-client-app/mods/git-client/" + name + ".js", "utf8");
const changes = source("changes");
const factory = Function("createDraftWriter", "readDraft", "draftKey", "invalidateQuotaCache",
  changes.slice(changes.indexOf("function commitDraftSession"), changes.indexOf("export class Changes")) +
  "return commitDraftSession;")(createDraftWriter, readDraft, draftKey, invalidateQuotaCache);

test("message and flags recover only in their checkout, newer edits survive clear", async () => {
  const files = new Map();
  const io = {
    readTextFile: async file => files.get(file) ?? null,
    readdir: async () => [],
    async writeTextFile(file, value, expected) {
      assert.ok(file.startsWith("C:/app/drafts/"));
      assert.equal(files.get(file) ?? null, expected);
      files.set(file, value);
    },
  };
  const session = factory({ storeIo: io, dir: "C:/app/drafts" });
  const input = { worktree: "D:/a", head: "1234", text: "draft\nmessage", amend: true, all: false };
  session.capture(input);
  await session.flush();
  const before = [...files];
  assert.equal((await session.lookup("D:/b")).code, "NOT_FOUND");
  const found = await session.lookup("D:/a");
  assert.deepEqual(found.record.payload, { text: input.text, amend: true, all: false });
  assert.deepEqual([...files], before);
  session.capture({ ...input, text: "new" });
  assert.equal((await session.clearMatching("D:/a", found.record.revision)).cleared, false);
  assert.equal((await session.lookup("D:/a")).record.payload.text, "new");
  assert.equal((await session.clearMatching("D:/a", 2)).cleared, true);
});

test("a failed flush, a newer edit or a stale context prevents unsafe cleanup", async () => {
  for (const scenario of ["failure", "edited", "switched", "success", "exception"]) {
    const calls = [];
    const editor = {
      host: { locked: () => false, history: { context: "a", key: () => "a" } },
      context: "a", draftWorktree: "D:/a", editSeq: 1, message: "first", canCommit: () => true, ctx: () => ({}),
      setMessage(value) { this.message = value; },
      drafts: {
        async flush() {
          if (scenario === "switched") editor.context = "b";
          return { ok: scenario !== "failure", revision: 7 };
        },
        latestRevision: () => 7,
        async clearMatching() { calls.push("clear"); return { cleared: true }; },
      },
    };
    const perform = async () => {
      calls.push("commit");
      if (scenario === "exception") throw new TypeError("fixture");
      if (scenario === "edited") { editor.editSeq++; editor.message = "new"; }
      return { ok: true };
    };
    const method = changes.slice(changes.indexOf("  commit(cx) {"), changes.indexOf("  generate(cx) {"));
    const commit = Function("perform", "notify", "return ({" + method + "}).commit;")(perform, () => null);
    let task;
    const cx = { notify() {}, spawn(fn) { task = fn(cx); } };
    commit.call(editor, cx);
    if (scenario === "exception") await assert.rejects(task);
    else await task;
    assert.equal(editor.committing, false);
    assert.equal(calls.includes("clear"), scenario === "success");
    assert.equal(calls.includes("commit"), scenario !== "switched");
    assert.equal(editor.message === "", scenario === "success");
  }
});

test("only Client gets props, tentative panels are read-only, watches and timers suspend", () => {
  assert.match(source("main"), /instanceof Client\) this.part.init\(given, cx\);\s*else this.part.init\(cx\)/);
  assert.match(source("client"), /this.loadedRev !== this.projectRev/);
  assert.match(changes, /if \(this.host.locked\(\)\) return div\(\).p\(8\).child\(this.message\)/);
  assert.match(changes, /this.autoFilled = true;\s*this.setMessage/);
  assert.match(changes, /rev !== this.host.projectRev/);
  assert.match(changes, /this.all = !this.all; this.captureDraft/);
  assert.match(source("history"), /this.watches.wait\(watchFolder, dir\)/);
  assert.match(source("prs"), /this.poll\?\.cancel/);
  assert.match(source("client"), /c === "pd-flush"/);
  assert.match(source("client"), /c === "pd-suspend"/);
  assert.match(source("client"), /c === "pd-context"/);
  assert.match(source("client"), /run\("power-dock\.forward"\)/);
  assert.match(source("client"), /if \(!this\.companion\) this\.prs\.startPolling\(cx\)/);
  assert.match(source("client"), /if \(repoChanged \|\| this\.loadedRev !== rev\)/);
  assert.match(source("client"), /else \{\s*this\.history\.resumeDue = false;\s*\}/);
  assert.match(source("history"), /if \(this\.poll \|\| this\.host\.companion \|\| this\.host\.isSuspended\?\.\(\)\) return;/);
  assert.match(source("history"), /!this\.host\.companion && !this\.host\.isSuspended\?\.\(\)\) this\.watch/);
  assert.match(source("history"), /if \(!this\.host\.companion\) \{\s*if \(!this\.watching\) this\.refresh\(cx, true\);\s*this\.warm\(cx\);\s*\}/);
  assert.match(source("client"), /if \(this\.companion && this\.loadedRev === this\.projectRev\)/);
});

test("commit drafts of the same checkout path on two machines stay apart", async () => {
  const files = new Map();
  const session = factory({ dir: "C:/app/ssh-drafts", storeIo: { readdir: async () => [],
    readTextFile: async file => files.get(file) ?? null, writeTextFile: async (file, value) => { files.set(file, value); } } });
  session.capture({ worktree: "D:/a", machine: "vps", text: "remote" });
  await session.flush();
  assert.equal((await session.lookup("D:/a")).code, "NOT_FOUND");
  const { record } = await session.lookup("D:/a", "vps");
  assert.equal(record.payload.text, "remote");
  assert.equal((await session.clearMatching("D:/a", 1, record.machine)).cleared, true);
});
