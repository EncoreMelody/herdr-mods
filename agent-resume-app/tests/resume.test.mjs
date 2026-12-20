import test from "node:test";
import assert from "node:assert/strict";
import {
  EXIT_MS,
  NO_HOOK_MS,
  INSPECT_BACKOFF_MS,
  ResumeScanner,
  refreshPidWith,
  sameFolderNorm,
} from "../mods/agent-resume/scanner.js";
import { BAD_META_STEPS_MS, loadCodexHeaders } from "../mods/agent-resume/headers.js";

const agentForApp = (app) => ({ "claude-code": "claude", codex: "codex", antigravity: "agy", opencode: "opencode" }[app] ?? null);
const autoResume = (t, list, c) => {
  const l = t.labels ?? {};
  if (!c.enabled || l["resume.hold"]) return false;
  if (l["resume.session"]) return true;
  if (!c.autoLast) return false;
  return list.filter((o) => o.labels["resume.agent"] === l["resume.agent"] && sameFolderNorm(o.cwd, t.cwd)).length === 1;
};
const CFG = { enabled: true, settleMs: 4000, toast: true, noHook: true, autoLast: true, keepPermissions: true };

test("Phase 1B: failed and stopped terminals with live pid trigger zero inspect calls across 20 scans", () => {
  const scanner = new ResumeScanner();
  const list = [
    {
      address: "t-failed",
      state: "live",
      status: null,
      pid: 100,
      cwd: "/repo",
      labels: { "resume.agent": "claude", "resume.session": "sid-1", "resume.pid": "50", "resume.tried": "100" },
    },
    {
      address: "t-stopped",
      state: "live",
      status: null,
      pid: 200,
      cwd: "/repo",
      labels: { "resume.agent": "claude", "resume.session": "sid-2", "resume.pid": "200" },
    },
  ];

  for (let i = 0; i < 20; i++) {
    const plan = scanner.plan({
      list,
      terminals: list,
      agents: [],
      config: CFG,
      now: 100_000 + i * 3000,
      agentForApp,
      autoResume,
    });
    assert.equal(plan.toResume.length, 0);
    assert.equal(plan.toInspect.length, 0);
    assert.equal(plan.hasAsyncWork, false);
  }
});

test("Phase 1B: unchanged terminals still advance EXIT_MS, NO_HOOK_MS, and settleMs timers", () => {
  const scanner = new ResumeScanner();
  const activeTerm = {
    address: "t1",
    state: "live",
    status: "idle",
    pid: 100,
    cwd: "/repo",
    labels: { "resume.agent": "claude", "resume.session": "sid-1", "resume.pid": "100" },
  };
  const unlabeledAgent = { address: "t2", app: "claude-code", status: "idle" };
  const unlabeledTerm = { address: "t2", state: "live", status: "idle", pid: 200, cwd: "/repo", labels: {} };

  // Scan 0 marks t1 active and sets unlabeledSince = 0 for t2 (predates mod)
  let p = scanner.plan({
    list: [activeTerm],
    terminals: [activeTerm, unlabeledTerm],
    agents: [unlabeledAgent],
    config: CFG,
    now: 10_000,
    agentForApp,
    autoResume,
  });
  assert.equal(p.toRefresh.length, 0);
  assert.equal(p.toRecord.length, 1); // first scan records immediately

  // Scan 1: brand-new unlabeled agent appears at t=20_000 -> must wait NO_HOOK_MS
  const freshAgent = { address: "t3", app: "claude-code", status: "idle" };
  const freshTerm = { address: "t3", state: "live", status: "idle", pid: 300, cwd: "/repo", labels: {} };
  const stoppedT1 = { ...activeTerm, status: null };
  p = scanner.plan({
    list: [stoppedT1],
    terminals: [stoppedT1, freshTerm],
    agents: [freshAgent],
    config: CFG,
    now: 20_000,
    agentForApp,
    autoResume,
  });
  assert.equal(p.toCheckExit.length, 0);
  assert.equal(p.toRecord.length, 0);
  assert.equal(p.hasAsyncWork, false);

  // Just before EXIT_MS and NO_HOOK_MS
  p = scanner.plan({
    list: [stoppedT1],
    terminals: [stoppedT1, freshTerm],
    agents: [freshAgent],
    config: CFG,
    now: 20_000 + Math.min(EXIT_MS, NO_HOOK_MS) - 1,
    agentForApp,
    autoResume,
  });
  assert.equal(p.toCheckExit.length, 0);
  assert.equal(p.toRecord.length, 0);

  // At EXIT_MS / NO_HOOK_MS: both fire with zero change in terminals()
  p = scanner.plan({
    list: [stoppedT1],
    terminals: [stoppedT1, freshTerm],
    agents: [freshAgent],
    config: CFG,
    now: 20_000 + Math.max(EXIT_MS, NO_HOOK_MS),
    agentForApp,
    autoResume,
  });
  assert.equal(p.toCheckExit.length, 1);
  assert.equal(p.toRecord.length, 1);

  // Settle timer before resume
  const rebootInfo = { address: "t4", pid: 999, labels: { "resume.agent": "claude", "resume.session": "sid-4", "resume.pid": "111" } };
  assert.equal(scanner.shouldResumeAfterSettle(rebootInfo, 4000, 50_000), false);
  assert.equal(scanner.shouldResumeAfterSettle(rebootInfo, 4000, 53_999), false);
  assert.equal(scanner.shouldResumeAfterSettle(rebootInfo, 4000, 54_000), true);
});

test("Phase 1B: terminals without live pid back off inspect and invalidate immediately on label/status change", () => {
  const scanner = new ResumeScanner();
  const baseTerm = {
    address: "t-nopid",
    state: "live",
    status: null,
    cwd: "/repo",
    labels: { "resume.agent": "claude", "resume.session": "sid-1", "resume.pid": "50" },
  };
  let now = 100_000;

  // Initial scan asks to inspect
  let p = scanner.plan({ list: [baseTerm], terminals: [baseTerm], agents: [], config: CFG, now, agentForApp, autoResume });
  assert.deepEqual(p.toInspect.map((t) => t.address), ["t-nopid"]);
  scanner.recordInspect("t-nopid", baseTerm, { address: "t-nopid", pid: 50, status: null, labels: baseTerm.labels }, now);

  // Follow backoff schedule: 3s, 6s, 12s, 24s, 48s, 60s
  for (const stepMs of INSPECT_BACKOFF_MS) {
    p = scanner.plan({ list: [baseTerm], terminals: [baseTerm], agents: [], config: CFG, now: now + stepMs - 1, agentForApp, autoResume });
    assert.equal(p.toInspect.length, 0);
    now += stepMs;
    p = scanner.plan({ list: [baseTerm], terminals: [baseTerm], agents: [], config: CFG, now, agentForApp, autoResume });
    assert.equal(p.toInspect.length, 1);
    scanner.recordInspect("t-nopid", baseTerm, { address: "t-nopid", pid: 50, status: null, labels: baseTerm.labels }, now);
  }

  // Late label change invalidates cache immediately
  const changedTerm = { ...baseTerm, labels: { ...baseTerm.labels, "resume.session": "sid-new" } };
  p = scanner.plan({ list: [changedTerm], terminals: [changedTerm], agents: [], config: CFG, now: now + 100, agentForApp, autoResume });
  assert.equal(p.toInspect.length, 1);
});

test("Phase 1B: late namer.session mismatch queues tab unname immediately", () => {
  const scanner = new ResumeScanner();
  const term = {
    address: "t1",
    state: "live",
    status: "idle",
    pid: 100,
    cwd: "/repo",
    labels: { "resume.agent": "claude", "resume.session": "sid-new", "namer.session": "sid-old", "resume.pid": "100", "herdr.tab": "tb1" },
  };
  const p = scanner.plan({ list: [term], terminals: [term], agents: [], config: CFG, now: 10_000, agentForApp, autoResume });
  assert.deepEqual(p.toUnname.map((t) => t.address), ["t1"]);
  assert.equal(p.hasAsyncWork, true);
});

test("Phase 1B: reboot scenario detects waiting terminal and waits settleMs before resuming", () => {
  const scanner = new ResumeScanner();
  const term = {
    address: "t-reboot",
    state: "live",
    status: null,
    pid: 777, // new shell pid after reboot
    cwd: "/repo",
    labels: { "resume.agent": "claude", "resume.session": "sid-1", "resume.pid": "123" },
  };
  const p = scanner.plan({ list: [term], terminals: [term], agents: [], config: CFG, now: 10_000, agentForApp, autoResume });
  assert.deepEqual(p.toResume.map((t) => t.address), ["t-reboot"]);
  assert.equal(scanner.shouldResumeAfterSettle(term, 4000, 10_000), false);
  assert.equal(scanner.shouldResumeAfterSettle(term, 4000, 14_000), true);
});

test("Phase 1B: refreshPid skips inspect when live pid matches resume.pid and updates when it differs", async () => {
  let inspects = 0;
  const hcCalls = [];
  const inspectFn = async () => {
    inspects++;
    return { address: "t1", status: "idle", pid: 222, labels: { "resume.pid": "111" } };
  };
  const hcFn = async (args) => { hcCalls.push(args); return { code: 0, stdout: "" }; };

  const okSame = await refreshPidWith(inspectFn, hcFn, "t1", 111, "111");
  assert.equal(okSame, true);
  assert.equal(inspects, 0);
  assert.equal(hcCalls.length, 0);

  const okDiff = await refreshPidWith(inspectFn, hcFn, "t1", 222, "111");
  assert.equal(okDiff, true);
  assert.equal(inspects, 1);
  assert.deepEqual(hcCalls, [["label", "t1", "resume.pid=222", "resume.tried="]]);
});

test("Phase 1B: unparseable Codex rollout header backs off 15s, 30s, 60s and recovers when valid", async () => {
  const file = "/codex/rollout-bad.jsonl";
  const files = new Set([file]);
  const cache = new Map();
  const badCache = new Map();
  let reads = 0;
  let content = "{not json";
  const readFileFn = async () => { reads++; return content; };
  const execFn = async () => { throw new Error("skip node"); };
  let now = 1_000_000;

  await loadCodexHeaders(files, { execFn, readFileFn, cache, badCache, now });
  assert.equal(reads, 1);
  assert.equal(cache.size, 0);

  for (const delay of BAD_META_STEPS_MS) {
    await loadCodexHeaders(files, { execFn, readFileFn, cache, badCache, now: now + delay - 1 });
    assert.equal(reads, 1 + (delay === BAD_META_STEPS_MS[0] ? 0 : BAD_META_STEPS_MS.indexOf(delay)));
    now += delay;
    await loadCodexHeaders(files, { execFn, readFileFn, cache, badCache, now });
  }
  assert.equal(reads, 4);

  // Header becomes valid -> next retry parses and removes from badCache
  content = JSON.stringify({
    type: "session_meta",
    payload: { id: "sid-ok", cwd: "/repo", timestamp: "2026-12-20T12:00:00Z", originator: "codex-tui", thread_source: "user" },
  }) + "\n";
  now += 60_000;
  await loadCodexHeaders(files, { execFn, readFileFn, cache, badCache, now });
  assert.equal(cache.get(file)?.id, "sid-ok");
  assert.equal(badCache.size, 0);
});
