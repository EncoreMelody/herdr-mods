import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createDraftWriter } from "../mods/power-dock/draft-writer.js";
import { draftKey, readDraft, checkConflict } from "../mods/power-dock/draft-store.js";
import { sha256Hex } from "../mods/power-dock/protocol.js";

const source = fs.readFileSync("spec-board-app/mods/spec-board/main.js", "utf8");
const factory = Function("createDraftWriter", "readDraft", "checkConflict", "sha256Hex",
  source.slice(source.indexOf("function specDraftSession"), source.indexOf("export default class")) +
  "\nreturn specDraftSession;")(createDraftWriter, readDraft, checkConflict, sha256Hex);

test("Specs draft navigation, close, conflict and explicit revision-sensitive discard", async () => {
  const files = new Map();
  const storeIo = {
    readTextFile: async file => files.get(file) ?? null,
    readdir: async () => [...files.keys()].map(name => name.split("/").pop()),
    async writeTextFile(file, text, expected) {
      assert.ok(file.startsWith("C:/profile/drafts/"));
      assert.equal(files.get(file) ?? null, expected);
      files.set(file, text);
    },
  };
  const session = factory({ dir: "C:/profile/drafts", storeIo });
  const input = { worktree: "D:/repo", panelId: "specs", targetRel: "tasks/a/prd.md", baseHash: sha256Hex("disk") };
  const key = draftKey(input);
  for (const text of ["switch", "move", "return", "close"]) {
    session.capture({ ...input, payload: { text } }, () => ({ cancel() {} }));
    assert.ok((await session.flush()).ok);
    const before = [...files.entries()];
    const found = await session.lookup(key, "changed");
    assert.ok(found.conflict);
    assert.equal(found.record.payload.text, text);
    assert.deepEqual([...files.entries()], before);
    assert.equal((await session.lookup(key, "disk")).conflict, false);
  }
  assert.equal((await session.clear(key, 3)).cleared, false);
  assert.equal((await session.clear(key, 4)).cleared, true);
  assert.equal((await session.lookup(key, "disk")).record.status, "cleared");
});

test("Specs only clears on explicit discard or successful save", () => {
  assert.equal(source.match(/this\.drafts\.clear\(/g).length, 2);
  assert.match(source, /await writeFileOn[\s\S]+this\.drafts\.clear/);
  assert.match(source, /action === "discard"[\s\S]+this\.drafts\.clear/);
  assert.match(source, /suppressDraftCapture = true;\s*try \{ state.set_value/);
  assert.match(source, /readonly: ed.readonly/);
  assert.match(source, /this\.watches\.cancelAll/);
  assert.match(source, /if \(this.hasDraftChanges\) await this\.drafts\.flush/);
  assert.match(source, /this\.leaveEdit\(cx\);\s*this\.texts\.delete\(path\)/);
  assert.match(source, /c === "pd-flush"/);
  assert.match(source, /c === "pd-suspend"/);
  assert.match(source, /c === "pd-context"/);
  assert.match(source, /run\("power-dock\.forward"\)/);
  assert.match(source, /if \(result\.ok && result\.cleared\) this\.recovery = null/);
  assert.match(source, /r\.error = result\.code \|\| "WRITE_FAILED"/);
  assert.match(source, /this\.checkDraft\(r\.path, r\.disk, cx\)/);
  assert.match(source, /Discard failed · "/);
  assert.match(source, /r\.openOnEmpty = true/);
  assert.match(source, /check\.openOnEmpty && !this\.edit/);
  assert.match(source, /this\.startEdit\(path, cx, \{ skipCheck: true \}\)/);
  assert.match(source, /this\.loadedLoc = ""/);
  assert.match(source, /if \(!this\.companion \|\| this\.loading \|\| this\.loadedLoc !== this\.loc\) this\.loc = ""/);
  assert.match(source, /this\.follow\(cx, drawing\);\s*if \(this\.companion\) return;/);
  assert.match(source, /if \(!this\.companion\) this\.watch\(tasksDirs, cx\)/);
  assert.match(source, /this\.loadedLoc = this\.loc/);
});
