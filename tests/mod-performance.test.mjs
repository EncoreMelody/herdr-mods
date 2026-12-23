// Run with node --test tests/mod-performance.test.mjs. Count work instead of timing the host.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { subagents } from "../agent-cards-app/mods/agent-cards/tree.js";
import { ContextTracker } from "../agent-cards-app/mods/agent-cards/context.js";
import { WaitingTracker } from "../agent-cards-app/mods/agent-cards/waiting.js";
import { readHeaders } from "../agent-resume-app/mods/agent-resume/headers.js";
import { fileOutput, visibleOutput } from "../quick-actions-app/mods/quick-actions/tail.js";
import { Discovery, progressUpdates } from "../git-dash-app/mods/git-dash/refresh.js";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-perf-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "data 'ü'.jsonl");
}

function runNode(cmd, args) {
  assert.equal(cmd, "node");
  return { code: 0, stdout: execFileSync(process.execPath, args, { encoding: "utf8" }) };
}

test("Agent Cards visits each parent once and preserves order, depth and status", () => {
  let reads = 0;
  const term = (address, parent, status) => ({
    address, state: "live", status, get parent() { reads++; return parent; },
  });
  const agents = Array.from({ length: 100 }, (_, i) => term(String(i)));
  const terminals = agents.flatMap((a) => [a, term(a.address + "a", a.address, "error"), term(a.address + "b", a.address, "done")]);
  terminals.push(term("inner", "0a", "working"), { address: "closed", state: "gone", parent: "0" });
  const tree = subagents(agents, terminals);
  assert.equal(reads, 301);
  assert.deepEqual(tree.get("0").map(({ t, depth, last, status }) => [t.address, depth, last, status]), [
    ["0a", 0, false, "blocked"], ["inner", 1, true, "working"], ["0b", 0, true, "idle"],
  ]);
});

test("Working ticks skip idle hosts, retain their metrics and keep Codex peers for matching", async () => {
  const probes = [], lookups = [];
  const tracker = new ContextTracker({
    hc: async ([, address]) => { lookups.push(address); return { code: 0, stdout: "{}" }; },
    exec: async (_, args) => { probes.push(JSON.parse(args[2]).items); return { code: 0, stdout: "{}" }; },
  });
  const agents = ["t1", "t2", "other/t3"].map((address, i) => ({
    address, app: "codex", status: i ? "idle" : "working", cwd: "/same",
  }));
  tracker.metrics.set("other/t3", { usedTokens: 10 });
  await tracker.refresh(agents, { workingOnly: true });
  assert.deepEqual(lookups, ["t1"]);
  assert.equal(probes.length, 1);
  assert.deepEqual(probes[0].filter((i) => !i.matchOnly).map((i) => i.address), ["t1"]);
  assert.ok(probes[0].some((i) => i.address === "t2" && i.matchOnly));
  assert.equal(tracker.metrics.get("other/t3").usedTokens, 10);
  await tracker.refresh([]);
  assert.equal(tracker.metrics.size, 0);
});

test("Agent Resume batches new files and returns metadata only, including long UTF-8 headers", async (t) => {
  const file = fixture(t);
  const partial = file + ".partial";
  const payload = { id: "123", cwd: "ü", originator: "codex-tui", unused: "x".repeat(30000) };
  fs.writeFileSync(file, JSON.stringify({ type: "session_meta", payload }) + "\n" + "x".repeat(1000000));
  fs.writeFileSync(partial, '{"type":');
  let calls = 0;
  const rows = new Map();
  await readHeaders([file, partial], (...args) => { calls++; return runNode(...args); },
    async () => { throw Error("Unexpected fallback"); }, (name, row) => rows.set(name, row));
  assert.equal(calls, 1);
  assert.equal(rows.get(file).payload.cwd, "ü");
  assert.equal(rows.get(file).payload.unused, undefined);
  assert.equal(rows.get(partial), null);
  await readHeaders([file], async () => { throw Error("No Node"); }, fs.promises.readFile, (_, row) => rows.set(file, row));
  assert.equal(rows.get(file).payload.id, "123");
});

test("Local waiting scans resume between launch and completion, retry partial lines and reset on truncation", async (t) => {
  const file = fixture(t);
  const tracker = new WaitingTracker({ exec: runNode });
  tracker.terminalInfo = async () => ({ pid: 1 });
  tracker.transcriptPath = async () => file;
  const read = () => tracker.pending({ address: "a", turn: 1 }, [], [{ pid: 1, sessionId: "s" }], Date.now(), true);
  const record = (block) => JSON.stringify({ message: { content: [block] } }) + "\n";
  const launch = record({ type: "tool_use", id: "u", name: "Bash", input: { run_in_background: true, description: "test" } });
  const result = record({ type: "tool_result", tool_use_id: "u", content: "Command running in background with ID: abc" });
  fs.writeFileSync(file, launch + result.slice(0, 20));
  assert.deepEqual(await read(), []);
  assert.equal(tracker.scans.get("a").cursor.pos, Buffer.byteLength(launch));
  fs.appendFileSync(file, result.slice(20));
  const running = await read();
  assert.equal(running[0].description, "test");
  assert.equal(tracker.scans.get("a").cursor.pos, fs.statSync(file).size);
  const state = tracker.scans.get("a").state;
  assert.deepEqual(await read(), running);
  assert.equal(tracker.scans.get("a").state, state);
  fs.appendFileSync(file, record({ type: "tool_use", name: "TaskStop", input: { task_id: "abc" } }));
  assert.deepEqual(await read(), []);
  fs.writeFileSync(file, launch + result);
  assert.equal((await read()).length, 1);
  fs.truncateSync(file, 97 * 1024 * 1024);
  assert.deepEqual(await read(), []);
  assert.equal(tracker.scans.get("a").cursor.pos, 0);
});

test("Both waiting trackers use the same scanner and cap local concurrency", async () => {
  const source = (m) => fs.readFileSync(new URL(`../${m}-app/mods/${m}/waiting.js`, import.meta.url), "utf8");
  assert.equal(source("kanban"), source("agent-cards"));
  const tracker = new WaitingTracker({});
  tracker.configRoots = tracker.registry = async () => [];
  let busy = 0, peak = 0, seen = 0;
  tracker.pending = async () => {
    peak = Math.max(++busy, peak);
    await Promise.resolve();
    busy--;
    seen++;
    return [];
  };
  await tracker.refresh(Array.from({ length: 30 }, (_, i) => ({ address: "t" + i })));
  assert.equal(peak, 2);
  assert.equal(seen, 30);
});

test("Quick Actions keeps 600 rows and tracks unchanged, appended and replaced logs", async (t) => {
  const file = fixture(t);
  let out;
  const read = async () => {
    out = await fileOutput(file, out, runNode, async () => { throw Error("Unexpected fallback"); });
    const full = visibleOutput(fs.readFileSync(file, "utf8"));
    assert.equal(out.cut, full.cut);
    assert.deepEqual(out.lines, full.lines);
    return out;
  };
  fs.writeFileSync(file, Array.from({ length: 10000 }, (_, i) => "line ü " + i).join("\r\n"));
  const first = await read();
  assert.equal(first.cut, 9400);
  assert.ok(first.cursor.pos > fs.statSync(file).size * 0.9);
  assert.equal(await read(), first);
  fs.appendFileSync(file, " continued\r\nlast\r\n");
  await read();
  fs.writeFileSync(file, "long replacement ".repeat(20000) + "\nend");
  await read();
  fs.writeFileSync(file, "new");
  await read();
  fs.writeFileSync(file, "new\n" + "\n".repeat(800));
  await read();
});

test("Git Dash shares active searches, expires paths and refreshes operation markers", async () => {
  let calls = 0;
  const scan = new Discovery(async (root) => [{ path: root, operations: [++calls] }]);
  await Promise.all([scan.scan(["a"], 4), scan.scan(["a"], 4, 300000)]);
  assert.equal(calls, 1);
  await scan.scan(["a"], 4, 300000);
  assert.equal(calls, 1);
  await scan.scan(["a"], 4);
  assert.equal(calls, 2);
  await scan.scan(["b"], 4, 300000);
  scan.at -= 300001;
  await scan.scan(["b"], 4, 300000);
  assert.equal(calls, 4);
});

test("Git Dash coalesces 100 progress events over one second", (t) => {
  let now = 0, draws = 0;
  t.mock.method(Date, "now", () => now);
  const progress = progressUpdates({ notify: () => draws++ });
  for (let i = 0; i < 100; i++) { now += 10; progress(); }
  assert.equal(draws, 6);
});
