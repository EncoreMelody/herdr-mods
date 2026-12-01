// Codex /new: matchCodex() of codex.js (PR #18).
// Run:  node --test codex-new.test.mjs        (Node 20 or later, no dependencies, synthetic data only)
// REF=<git ref> tests the files of that commit instead of the working tree, for example REF=18c21e8.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = execFileSync("git", ["-C", import.meta.dirname, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const source = (rel) => process.env.REF
  ? execFileSync("git", ["-C", ROOT, "show", `${process.env.REF}:${rel}`], { encoding: "utf8" })
  : fs.readFileSync(path.join(ROOT, rel), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-test-"));

fs.writeFileSync(path.join(tmp, "codex.mjs"),
  source("agent-resume-app/mods/agent-resume/codex.js").replace('import { home } from "herdr";', 'const home = () => "X:/none";'));
const { matchCodex } = await import(pathToFileURL(path.join(tmp, "codex.mjs")));
const S = (id, startMs, cwd = "D:/p") => ({ id, cwd, startMs });
const follow = (cur, list, since = 1e6, n = 6) => {
  const seen = [];
  for (let i = 0; i < n; i++) { const c = matchCodex([{ address: "t1", cwd: "D:/p", session: cur, since }], list, []); if (c[0]) cur = c[0].id; seen.push(cur); }
  return seen.join("");
};
test("/new: moves to the newer session and stays", () => assert.equal(follow("A", [S("B", 3e6), S("A", 2e6)]), "BBBBBB"));
test("three sessions: ends on the newest", () => assert.equal(follow("A", [S("C", 4e6), S("B", 3e6), S("A", 2e6)]), "CCCCCC"));
test("no new session: nothing changes", () => assert.equal(follow("A", [S("A", 2e6)]), "AAAAAA"));
test("current session older than the list: a later one is still followed", () => assert.equal(follow("Z", [S("B", 3e6)]), "BBBBBB"));
test("a session from before the agent started is not taken", () => assert.equal(follow("Z", [S("B", 5e5)]), "ZZZZZZ"));
test("a new agent with no session takes the newest", () => assert.equal(follow("", [S("B", 3e6), S("A", 2e6)], 2.5e6, 2), "BB"));
test("two terminals in one folder: no /new guess", () => assert.deepEqual(matchCodex(
  [{ address: "t1", cwd: "D:/p", session: "A", since: 1 }, { address: "t2", cwd: "D:/p", session: "B", since: 1 }], [S("C", 4e6), S("B", 3e6), S("A", 2e6)], []), []));
