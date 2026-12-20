import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  agentKind,
  machineOf,
  normalizePath,
  normalizeThresholds,
  severityOf,
  formatTokens,
  formatContextTooltip,
  inferMaxTokens,
  parseClaudeTail,
  parseCodexTail,
  parseAgyGenMetadataRows,
  sessionFromArgv,
  pickClaudeSession,
  pickCodexSession,
  pickAgySession,
  ContextTracker,
} from "../mods/agent-cards/context.js";

function varint(n) {
  const out = [];
  let v = n;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return out;
}

function pbField(field, wire, payload) {
  const tag = varint(field * 8 + wire);
  if (wire === 0) return [...tag, ...varint(payload)];
  if (wire === 2) return [...tag, ...varint(payload.length), ...payload];
  throw new Error(`Unsupported wire ${wire}`);
}

function makeAgyF1Blob({ uncached, cached, model, modelLabel }) {
  const f4Body = [
    ...pbField(1, 0, 1532),
    ...pbField(2, 0, uncached),
    ...pbField(5, 0, cached),
  ];
  const f1Body = [
    ...pbField(3, 0, 1532),
    ...pbField(4, 2, f4Body),
    ...(model ? pbField(19, 2, [...Buffer.from(model, "utf8")]) : []),
    ...(modelLabel ? pbField(21, 2, [...Buffer.from(modelLabel, "utf8")]) : []),
  ];
  return Uint8Array.from(pbField(1, 2, f1Body));
}

function makeAgyF3SnapshotBlob() {
  const f3Body = [...pbField(1, 0, 1532), ...pbField(6, 0, 262144)];
  return Uint8Array.from(pbField(3, 2, f3Body));
}

test("agentKind and machineOf handle local and remote agents", () => {
  assert.equal(agentKind("claude-code"), "claude");
  assert.equal(agentKind("codex"), "codex");
  assert.equal(agentKind("antigravity"), "agy");
  assert.equal(agentKind("opencode"), null);
  assert.equal(machineOf("t159"), null);
  assert.equal(machineOf("ubuntu/t3"), "ubuntu");
});

test("parseClaudeTail sums input + cache_read + cache_creation, skips sidechains and truncated tail", () => {
  const lines = [
    JSON.stringify({
      type: "assistant",
      isSidechain: false,
      message: {
        model: "claude-sonnet-4-0",
        usage: { input_tokens: 10, cache_read_input_tokens: 80000, cache_creation_input_tokens: 4190 },
      },
    }),
    JSON.stringify({
      type: "assistant",
      isSidechain: true,
      message: {
        model: "claude-haiku-4-5",
        usage: { input_tokens: 500, cache_read_input_tokens: 1000 },
      },
    }),
    '{"type":"assistant","message":{"usage":{"input_tokens":',
  ].join("\n");

  const parsed = parseClaudeTail(lines);
  assert.ok(parsed);
  assert.equal(parsed.model, "claude-sonnet-4-0");
  assert.equal(parsed.usedTokens, 84200);
  assert.equal(parsed.maxTokens, 200_000);
  assert.equal(parsed.percentage, 42.1);
});

test("inferMaxTokens handles 200k, 1M families, [1m] suffix, and >200k auto-upgrade", () => {
  assert.equal(inferMaxTokens("claude", "claude-sonnet-4-0", 50_000), 200_000);
  assert.equal(inferMaxTokens("claude", "claude-sonnet-4-6", 50_000), 1_000_000);
  assert.equal(inferMaxTokens("claude", "claude-opus-4-6", 50_000), 1_000_000);
  assert.equal(inferMaxTokens("claude", "claude-opus-5-5", 50_000), 1_000_000);
  assert.equal(inferMaxTokens("claude", "claude-sonnet-4-0[1m]", 50_000), 1_000_000);
  assert.equal(inferMaxTokens("claude", "claude-sonnet-4-0", 240_000), 1_000_000);
  assert.equal(inferMaxTokens("agy", "gemini-4-neon", 120_000), 1_000_000);
  assert.equal(inferMaxTokens("codex", "gpt-6.2-sol", 18_687, 475_000), 475_000);
  assert.equal(inferMaxTokens("codex", "gpt-6.2-sol", 18_687, null), 200_000);
});

test("parseCodexTail reads last_token_usage.input_tokens (not total_token_usage), model_context_window and turn_context.model", () => {
  const lines = [
    JSON.stringify({ type: "turn_context", payload: { model: "gpt-6.2-sol", cwd: "/home/dougc" } }),
    JSON.stringify({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 999999, total_tokens: 999999 },
          last_token_usage: { input_tokens: 18687, cached_input_tokens: 14208 },
          model_context_window: 475000,
        },
      },
    }),
  ].join("\n");

  const parsed = parseCodexTail(lines);
  assert.ok(parsed);
  assert.equal(parsed.model, "gpt-6.2-sol");
  assert.equal(parsed.usedTokens, 18687);
  assert.equal(parsed.maxTokens, 475000);
  assert.equal(parsed.percentage, 3.9);

  const fallback = parseCodexTail(JSON.stringify({
    type: "event_msg",
    payload: { type: "token_count", info: { last_token_usage: { input_tokens: 50000 } } },
  }));
  assert.equal(fallback.model, "codex");
  assert.equal(fallback.maxTokens, 200_000);
  assert.equal(fallback.percentage, 25);
});

test("parseAgyGenMetadataRows skips trailing f3 snapshot and reads f1.f4 tokens + model", () => {
  const snap = makeAgyF3SnapshotBlob();
  const gen = makeAgyF1Blob({
    uncached: 5377,
    cached: 116957,
    model: "gemini-4-neon",
    modelLabel: "Gemini 4 Neon (High)",
  });
  const corrupt = Uint8Array.from([0xff, 0xff, 0xff]);
  const parsed = parseAgyGenMetadataRows([snap, corrupt, gen]);
  assert.ok(parsed);
  assert.equal(parsed.model, "gemini-4-neon");
  assert.equal(parsed.modelLabel, "Gemini 4 Neon (High)");
  assert.equal(parsed.usedTokens, 122334);
  assert.equal(parsed.maxTokens, 1_000_000);
  assert.equal(parsed.percentage, 12.2);
});

test("session matching prioritizes explicit labels/argv/PID and refuses ambiguous CWD matches", () => {
  const sid1 = "dad79568-3e2f-46f6-8875-2ee984d4b750";
  const sid2 = "21aecd40-841a-4f50-ba47-e25d8a417d76";

  const claudePick = pickClaudeSession(
    { pid: 100, cwd: "D:/projetos/app", created_ms: 10000, labels: { "resume.session": sid1 } },
    [{ pid: 200, sessionId: sid2, cwd: "D:\\Projetos\\app", startedAt: 11000 }],
  );
  assert.equal(claudePick?.sessionId, sid1);

  const claudeCaseInsensitive = pickClaudeSession(
    { pid: 100, cwd: "D:/projetos/app", created_ms: 10000, labels: {} },
    [{ pid: 200, sessionId: sid2, cwd: "D:\\Projetos\\app", startedAt: 11000 }],
  );
  assert.equal(claudeCaseInsensitive?.sessionId, sid2);

  assert.equal(
    sessionFromArgv("agy", {
      created_ms: 1000,
      argv: ["pwsh.exe", "-NoExit", "-Command", `& 'agy' '--conversation' '${sid1}'`],
    }, 5000),
    sid1,
  );

  // Ambiguous Codex panes sharing same CWD with no timestamps -> refused
  const codexAmbiguous = pickCodexSession(
    [
      { address: "t1", cwd: "/home/dougc/repo", createdMs: 0 },
      { address: "t2", cwd: "/home/dougc/repo", createdMs: 0 },
    ],
    [{ id: sid1, cwd: "/home/dougc/repo", startMs: 1000 }],
  );
  assert.equal(codexAmbiguous.size, 0);

  // Unambiguous single Agy pane in workspace URI
  const agyMatch = pickAgySession(
    [{ address: "t15d", cwd: "D:\\MyProjects\\herdr-mods", createdMs: 10000 }],
    [{ id: sid1, workspaces: ["file:///D:/MyProjects/herdr-mods"], updatedMs: 12000 }],
  );
  assert.equal(agyMatch.get("t15d")?.id, sid1);
  assert.equal(normalizePath("file:///D:/MyProjects/herdr-mods/"), "d:/myprojects/herdr-mods");
});

test("thresholds, severityOf (including inverted thresholds), formatting and remote filtering", async () => {
  assert.deepEqual(normalizeThresholds(undefined, null), { warn: 70, crit: 90 });
  assert.deepEqual(normalizeThresholds(60, 85), { warn: 60, crit: 85 });

  assert.equal(severityOf(59.9, 60, 85), "normal");
  assert.equal(severityOf(60, 60, 85), "warning");
  assert.equal(severityOf(85, 60, 85), "critical");
  // Inverted thresholds: critical must still win when pct >= crit
  assert.equal(severityOf(82, 90, 80), "critical");

  assert.equal(formatTokens(84200), "84.2k");
  assert.equal(formatTokens(200000), "200k");
  assert.equal(formatTokens(1000000), "1M");
  assert.equal(
    formatContextTooltip({
      agent: "claude",
      model: "claude-sonnet-4-6",
      modelLabel: "claude-sonnet-4-6",
      usedTokens: 84200,
      maxTokens: 200000,
      percentage: 42.1,
    }),
    "Context: 42.1% · 84.2k / 200k tokens · claude-sonnet-4-6",
  );

  // ContextTracker skips remote candidates and clears cached remote metrics when includeRemote is false
  const calls = [];
  const tracker = new ContextTracker({
    hc: async (args) => {
      calls.push({ kind: "hc", args });
      return { code: 0, stdout: JSON.stringify({ pid: 1, cwd: "/tmp", created_ms: 1000, labels: {} }) };
    },
    exec: async (_cmd, args, opts) => {
      calls.push({ kind: "exec", machine: opts?.on ?? null, payload: JSON.parse(args[2]) });
      return {
        code: 0,
        stdout: JSON.stringify({
          claude: {
            t1: {
              sessionId: "dad79568-3e2f-46f6-8875-2ee984d4b750",
              line: JSON.stringify({
                type: "assistant",
                message: { model: "claude-sonnet-4-0", usage: { input_tokens: 100000 } },
              }),
            },
          },
          codex: {
            "ubuntu/t3": {
              sessionId: "01a20581-88ab-7303-8e92-ac0742379990",
              lines: [JSON.stringify({
                type: "event_msg",
                payload: { type: "token_count", info: { last_token_usage: { input_tokens: 50000 }, model_context_window: 200000 } },
              })],
            },
          },
          agy: {},
          needsPythonAgy: [],
        }),
      };
    },
  });

  await tracker.refresh([
    { address: "t1", app: "claude-code", status: "working", turn: 1, cwd: "/tmp" },
    { address: "ubuntu/t3", app: "codex", status: "idle", turn: 2, cwd: "/home/dougc" },
  ], { includeRemote: true, now: 5000 });

  assert.equal(tracker.metrics.get("t1")?.percentage, 50);
  assert.equal(tracker.metrics.get("ubuntu/t3")?.percentage, 25);

  calls.length = 0;
  const changed = await tracker.refresh([
    { address: "t1", app: "claude-code", status: "working", turn: 1, cwd: "/tmp" },
    { address: "ubuntu/t3", app: "codex", status: "idle", turn: 2, cwd: "/home/dougc" },
  ], { includeRemote: false, now: 6000 });

  assert.equal(changed, true);
  assert.equal(tracker.metrics.has("ubuntu/t3"), false);
  assert.equal(calls.some((c) => c.machine === "ubuntu"), false);
});

// ---- Codex /clear: the real probe script against a CODEX_HOME fixture ----

function codexFixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "agent-cards-codex-"));
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const dir = path.join(home, "sessions", String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
  fs.mkdirSync(dir, { recursive: true });
  return { home, dir };
}

function codexMeta(id, cwd, startMs) {
  const ts = new Date(startMs).toISOString();
  return JSON.stringify({ timestamp: ts, type: "session_meta", payload: { id, session_id: id, timestamp: ts, cwd, originator: "codex-tui", thread_source: "user" } });
}

function codexTokens(used, max = 475000) {
  return JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: used }, model_context_window: max } } });
}

function writeSession(dir, id, lines, mtimeMs) {
  const fp = path.join(dir, `rollout-x-${id}.jsonl`);
  fs.writeFileSync(fp, lines.join("\n") + "\n");
  fs.utimesSync(fp, mtimeMs / 1000, mtimeMs / 1000);
  return fp;
}

function probeTracker(home, infos) {
  return new ContextTracker({
    hc: async (args) => ({ code: 0, stdout: JSON.stringify(infos[args[1]]) }),
    exec: async (cmd, args) => {
      assert.equal(cmd, "node");
      const stdout = execFileSync(process.execPath, args, { encoding: "utf8", env: { ...process.env, CODEX_HOME: home } });
      return { code: 0, stdout };
    },
  });
}

test("Codex /clear: the card follows the new session file and drops the old usage", async () => {
  const { home, dir } = codexFixture();
  const now = Date.now();
  const made = now - 3600_000;
  const OLD = "01a257d0-420d-7c01-ad0e-87d6ced9e1ac";
  const NEW = "01a2657c-4e03-7a00-b7a2-c70dea820421";
  const info = { pid: 2532, cwd: "/work", created_ms: made, labels: {},
    foreground: { argv: ["codex", "resume", "--last"], cwd: "/work", pid: 13253 } };
  const tracker = probeTracker(home, { "ubuntu/t3": info });
  const cand = [{ address: "ubuntu/t3", app: "codex", status: "idle", turn: 4, cwd: "/work" }];
  try {
    writeSession(dir, OLD, [codexMeta(OLD, "/work", made - 86400_000), codexTokens(410255)], now - 120_000);
    await tracker.refresh(cand, { now });
    assert.equal(tracker.metrics.get("ubuntu/t3")?.percentage, 86.4);

    // First message after /clear: Codex writes the new session file, no token count yet.
    const fp = writeSession(dir, NEW, [codexMeta(NEW, "/work", now - 60_000)], now - 10_000);
    const changed = await tracker.refresh(cand, { now: now + 1 });
    assert.equal(changed, true);
    assert.equal(tracker.metrics.has("ubuntu/t3"), false);

    // The reply comes: the card shows the usage of the new session.
    fs.appendFileSync(fp, codexTokens(69101) + "\n");
    await tracker.refresh(cand, { now: now + 2 });
    assert.equal(tracker.metrics.get("ubuntu/t3")?.percentage, 14.5);
    assert.equal(tracker.metrics.get("ubuntu/t3")?.sessionId, NEW);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Codex: two terminals in one folder keep their own sessions", async () => {
  const { home, dir } = codexFixture();
  const now = Date.now();
  const made = now - 3600_000;
  const A = "01a26657-0f0c-7c02-9608-b71014460860";
  const B = "01a26657-a272-7f12-ab7b-c88af27f23b7";
  const info = (pid) => ({ pid, cwd: "/work", created_ms: made, labels: {}, foreground: { argv: ["codex"], cwd: "/work", pid: pid + 1 } });
  const tracker = probeTracker(home, { t1: info(10), t2: info(20) });
  const cands = [
    { address: "t1", app: "codex", status: "idle", turn: 1, cwd: "/work" },
    { address: "t2", app: "codex", status: "idle", turn: 1, cwd: "/work" },
  ];
  try {
    writeSession(dir, A, [codexMeta(A, "/work", made + 1000), codexTokens(47500)], now - 60_000);
    writeSession(dir, B, [codexMeta(B, "/work", made + 2000), codexTokens(95000)], now - 1000);
    tracker.resolved.set("t1", A);
    tracker.resolved.set("t2", B);
    await tracker.refresh(cands, { now });
    assert.equal(tracker.metrics.get("t1")?.percentage, 10);
    assert.equal(tracker.metrics.get("t2")?.percentage, 20);
    assert.equal(tracker.headers.get(null).length, 2);
    cands[0].status = "working";
    writeSession(dir, A, [codexMeta(A, "/work", made + 1000), codexTokens(142500)], now + 1);
    writeSession(dir, B, [codexMeta(B, "/work", made + 2000), codexTokens(190000)], now + 2);
    await tracker.refresh(cands, { now: now + 3, workingOnly: true });
    assert.equal(tracker.metrics.get("t1")?.percentage, 30);
    assert.equal(tracker.metrics.get("t2")?.percentage, 20);
    await tracker.refresh(cands, { now: now + 4 });
    assert.equal(tracker.metrics.get("t2")?.percentage, 40);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ---- Phase 1A: bounded hc get lookups, live fields, identity & cleanup ----

test("Phase 1A: failed hc get lookups back off 20s, 40s, 60s across 4s ticks (local and remote)", async () => {
  let hcCalls = 0;
  const tracker = new ContextTracker({
    hc: async () => { hcCalls++; return { code: 1, stdout: "", stderr: "unreachable" }; },
    exec: async () => ({ code: 0, stdout: JSON.stringify({ claude: {}, codex: {}, agy: {}, needsPythonAgy: [] }) }),
  });
  const cand = [{ address: "dougc-bots/t12", app: "claude-code", status: "working", turn: 1, cwd: "/repo" }];
  const t0 = 1_000_000;

  await tracker.refresh(cand, { now: t0 });
  assert.equal(hcCalls, 1);

  // Within 20s: zero retries
  for (const dt of [4000, 8000, 12000, 16000, 19999]) {
    await tracker.refresh(cand, { now: t0 + dt });
  }
  assert.equal(hcCalls, 1);

  // At +20s: second attempt (next backoff 40s)
  await tracker.refresh(cand, { now: t0 + 20_000 });
  assert.equal(hcCalls, 2);
  await tracker.refresh(cand, { now: t0 + 59_999 });
  assert.equal(hcCalls, 2);

  // At +60s: third attempt (next backoff 60s)
  await tracker.refresh(cand, { now: t0 + 60_000 });
  assert.equal(hcCalls, 3);
  await tracker.refresh(cand, { now: t0 + 119_999 });
  assert.equal(hcCalls, 3);

  // At +120s: fourth attempt (capped at 60s)
  await tracker.refresh(cand, { now: t0 + 120_000 });
  assert.equal(hcCalls, 4);
  await tracker.refresh(cand, { now: t0 + 179_999 });
  assert.equal(hcCalls, 4);
  await tracker.refresh(cand, { now: t0 + 180_000 });
  assert.equal(hcCalls, 5);
});

test("Phase 1A: unresolved successful hc get retries at 4s, 8s, 16s, 32s, 60s and resets on resolve", async () => {
  let hcCalls = 0;
  let resolveNext = false;
  const sid = "dad79568-3e2f-46f6-8875-2ee984d4b750";
  const tracker = new ContextTracker({
    hc: async () => {
      hcCalls++;
      return {
        code: 0,
        stdout: JSON.stringify({
          pid: 100,
          created_ms: 500,
          cwd: "/repo",
          labels: {},
          foreground: { pid: 200, argv: ["pwsh"], cwd: "/repo" },
        }),
      };
    },
    exec: async () => ({
      code: 0,
      stdout: JSON.stringify({
        claude: resolveNext ? {
          t1: {
            sessionId: sid,
            line: JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-4-0", usage: { input_tokens: 40000 } } }),
          },
        } : {},
        codex: {},
        agy: {},
        needsPythonAgy: [],
      }),
    }),
  });
  const cand = [{ address: "t1", app: "claude-code", status: "working", turn: 1, cwd: "/repo" }];
  let t = 100_000;

  // Attempt 1 -> +4s
  await tracker.refresh(cand, { now: t });
  assert.equal(hcCalls, 1);
  await tracker.refresh(cand, { now: t + 3999 });
  assert.equal(hcCalls, 1);

  // Attempt 2 at +4s -> +8s
  t += 4000;
  await tracker.refresh(cand, { now: t });
  assert.equal(hcCalls, 2);
  await tracker.refresh(cand, { now: t + 7999 });
  assert.equal(hcCalls, 2);

  // Attempt 3 at +8s -> +16s
  t += 8000;
  await tracker.refresh(cand, { now: t });
  assert.equal(hcCalls, 3);
  await tracker.refresh(cand, { now: t + 15_999 });
  assert.equal(hcCalls, 3);

  // Attempt 4 at +16s -> +32s
  t += 16_000;
  await tracker.refresh(cand, { now: t });
  assert.equal(hcCalls, 4);
  await tracker.refresh(cand, { now: t + 31_999 });
  assert.equal(hcCalls, 4);

  // Attempt 5 at +32s -> +60s
  t += 32_000;
  await tracker.refresh(cand, { now: t });
  assert.equal(hcCalls, 5);
  await tracker.refresh(cand, { now: t + 59_999 });
  assert.equal(hcCalls, 5);

  // Attempt 6 at +60s resolves session -> schedule resets to INFO_TTL_MS (20s)
  t += 60_000;
  resolveNext = true;
  await tracker.refresh(cand, { now: t });
  assert.equal(hcCalls, 6);
  assert.equal(tracker.resolved.get("t1"), sid);

  await tracker.refresh(cand, { now: t + 19_999 });
  assert.equal(hcCalls, 6);
  await tracker.refresh(cand, { now: t + 20_000 });
  assert.equal(hcCalls, 7);
});

test("Phase 1A: late resume.session label bypasses hc get and probes immediately", async () => {
  let hcCalls = 0;
  let lastProbeItems = null;
  const sid = "dad79568-3e2f-46f6-8875-2ee984d4b750";
  const tracker = new ContextTracker({
    hc: async () => {
      hcCalls++;
      return { code: 0, stdout: JSON.stringify({ pid: 10, created_ms: 1000, cwd: "/repo", labels: {} }) };
    },
    exec: async (_cmd, args) => {
      lastProbeItems = JSON.parse(args[2]).items;
      return { code: 0, stdout: JSON.stringify({ claude: {}, codex: {}, agy: {}, needsPythonAgy: [] }) };
    },
  });
  const t0 = 500_000;

  // Initial lookup without label -> fails and enters 20s backoff
  const c1 = [{ address: "t1", app: "claude-code", status: "working", turn: 1, cwd: "/repo", pid: 10, created_ms: 1000, labels: {} }];
  await tracker.refresh(c1, { now: t0 });
  assert.equal(hcCalls, 1);

  // Late label appears 1s later -> live-first path skips hc get and sends sessionId immediately
  const c2 = [{ address: "t1", app: "claude-code", status: "working", turn: 1, cwd: "/repo", pid: 10, created_ms: 1000, labels: { "resume.session": sid } }];
  await tracker.refresh(c2, { now: t0 + 1000 });
  assert.equal(hcCalls, 1);
  assert.equal(lastProbeItems?.[0]?.sessionId, sid);
});

test("Phase 1A: shell-wrapped argv requires fresh created_ms", () => {
  const sid = "dad79568-3e2f-46f6-8875-2ee984d4b750";
  const shellArgv = ["pwsh.exe", "-NoExit", "-Command", `& 'agy' '--conversation' '${sid}'`];
  assert.equal(sessionFromArgv("agy", { argv: shellArgv }, 100_000), "");
  assert.equal(sessionFromArgv("agy", { argv: shellArgv, created_ms: 10_000 }, 100_000), "");
  assert.equal(sessionFromArgv("agy", { argv: shellArgv, created_ms: 90_000 }, 100_000), sid);
});

test("Phase 1A: changed turn allows immediate lookup, recovery resets backoff, identity change drops session, removal cleans up", async () => {
  let hcCalls = 0;
  let shouldFail = true;
  let replyInfo = { pid: 10, created_ms: 1000, cwd: "/repo", labels: {} };
  const sid = "dad79568-3e2f-46f6-8875-2ee984d4b750";
  const tracker = new ContextTracker({
    hc: async () => {
      hcCalls++;
      if (shouldFail) return { code: 1, stdout: "" };
      return { code: 0, stdout: JSON.stringify(replyInfo) };
    },
    exec: async () => ({ code: 0, stdout: JSON.stringify({ claude: {}, codex: {}, agy: {}, needsPythonAgy: [] }) }),
  });

  const t0 = 200_000;
  await tracker.refresh([{ address: "t1", app: "claude-code", status: "working", turn: 1, cwd: "/repo" }], { now: t0 });
  assert.equal(hcCalls, 1);

  // Still in 20s fail backoff, but turn changed -> allowed immediately & recovers
  shouldFail = false;
  await tracker.refresh([{ address: "t1", app: "claude-code", status: "working", turn: 2, cwd: "/repo" }], { now: t0 + 1000 });
  assert.equal(hcCalls, 2);
  assert.equal(tracker.lookups.get("t1")?.failSteps, 0);

  // Identity change (new pid + created_ms) drops resolved session and metrics
  tracker.resolved.set("t1", sid);
  tracker.metrics.set("t1", { address: "t1", sessionId: sid, usedTokens: 1000, maxTokens: 200000, percentage: 0.5 });
  replyInfo = { pid: 99, created_ms: 250_000, cwd: "/repo", labels: {} };
  const dropped = await tracker.refresh(
    [{ address: "t1", app: "claude-code", status: "working", turn: 3, cwd: "/repo", pid: 99, created_ms: 250_000, labels: {}, foreground: { pid: 100, argv: ["claude"], cwd: "/repo" } }],
    { now: t0 + 2000 },
  );
  assert.equal(dropped, true);
  assert.equal(tracker.resolved.has("t1"), false);
  assert.equal(tracker.metrics.has("t1"), false);

  // Removal cleans up all maps
  await tracker.refresh([], { now: t0 + 3000 });
  assert.equal(tracker.infos.size, 0);
  assert.equal(tracker.lookups.size, 0);
  assert.equal(tracker.resolved.size, 0);
  assert.equal(tracker.metrics.size, 0);
});

// ---- Phase 3: optional local helper daemon integration & fallback ----

test("Phase 3: local candidate uses daemon.contextProbe with zero exec calls; remote always bypasses daemon", async () => {
  const daemonCalls = [];
  const execCalls = [];
  const sidLocal = "dad79568-3e2f-46f6-8875-2ee984d4b750";
  const sidRemote = "01a20581-88ab-7303-8e92-ac0742379990";
  const tracker = new ContextTracker({
    hc: async () => ({ code: 0, stdout: JSON.stringify({ pid: 1, cwd: "/repo", created_ms: 1000, labels: {} }) }),
    daemon: () => ({
      contextProbe: async (payload) => {
        daemonCalls.push(payload);
        return {
          headers: [],
          claude: {
            t1: {
              sessionId: sidLocal,
              line: JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-4-0", usage: { input_tokens: 60000 } } }),
            },
          },
          codex: {},
          agy: {},
          needsPythonAgy: [],
        };
      },
    }),
    exec: async (cmd, args, opts) => {
      execCalls.push({ cmd, machine: opts?.on ?? null });
      return {
        code: 0,
        stdout: JSON.stringify({
          headers: [],
          claude: {},
          codex: {
            "ubuntu/t2": {
              sessionId: sidRemote,
              lines: [JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 40000 }, model_context_window: 200000 } } })],
            },
          },
          agy: {},
          needsPythonAgy: [],
        }),
      };
    },
  });

  await tracker.refresh([
    { address: "t1", app: "claude-code", status: "working", turn: 1, cwd: "/repo", pid: 1, created_ms: 1000, labels: {}, foreground: { pid: 2, argv: ["claude"], cwd: "/repo" } },
    { address: "ubuntu/t2", app: "codex", status: "working", turn: 1, cwd: "/work", pid: 3, created_ms: 1000, labels: {}, foreground: { pid: 4, argv: ["codex"], cwd: "/work" } },
  ], { now: 5000 });

  assert.equal(daemonCalls.length, 1);
  assert.deepEqual(daemonCalls[0].items.map((i) => i.address), ["t1"]);
  assert.deepEqual(execCalls, [{ cmd: "node", machine: "ubuntu" }]);
  assert.equal(tracker.metrics.get("t1")?.percentage, 30);
  assert.equal(tracker.metrics.get("ubuntu/t2")?.percentage, 20);
});

test("Phase 3: daemon failure/null falls back cleanly to exec NODE_PROBE_SCRIPT and preserves needsPythonAgy", async () => {
  const execCalls = [];
  const sid = "dad79568-3e2f-46f6-8875-2ee984d4b750";
  const tracker = new ContextTracker({
    hc: async () => ({ code: 0, stdout: JSON.stringify({ pid: 1, cwd: "/repo", created_ms: 1000, labels: {} }) }),
    daemon: () => ({ contextProbe: async () => null }),
    exec: async (cmd, args, opts) => {
      execCalls.push({ cmd, machine: opts?.on ?? null });
      return {
        code: 0,
        stdout: JSON.stringify({
          headers: [],
          claude: {
            t1: {
              sessionId: sid,
              line: JSON.stringify({ type: "assistant", message: { model: "claude-sonnet-4-0", usage: { input_tokens: 20000 } } }),
            },
          },
          codex: {},
          agy: {},
          needsPythonAgy: [],
        }),
      };
    },
  });

  await tracker.refresh([
    { address: "t1", app: "claude-code", status: "working", turn: 1, cwd: "/repo", pid: 1, created_ms: 1000, labels: {}, foreground: { pid: 2, argv: ["claude"], cwd: "/repo" } },
  ], { now: 5000 });
  assert.equal(execCalls.length, 1);
  assert.equal(tracker.metrics.get("t1")?.percentage, 10);

  // When daemon returns needsPythonAgy, Python fallback still runs
  const pyCalls = [];
  const pyTracker = new ContextTracker({
    hc: async () => ({ code: 0, stdout: "{}" }),
    daemon: () => ({
      contextProbe: async () => ({
        headers: [],
        claude: {},
        codex: {},
        agy: {},
        needsPythonAgy: [{ address: "a1", agent: "agy", sessionId: "agy-1", cwd: "/repo" }],
      }),
    }),
    exec: async (cmd) => {
      pyCalls.push(cmd);
      return {
        code: 0,
        stdout: JSON.stringify({
          a1: {
            sessionId: "agy-1",
            rows: [Buffer.from(makeAgyF1Blob({ uncached: 1000, cached: 9000, model: "gemini-4-neon" })).toString("base64")],
          },
        }),
      };
    },
  });

  await pyTracker.refresh([
    { address: "a1", app: "antigravity", status: "working", turn: 1, cwd: "/repo", pid: 5, created_ms: 1000, labels: {}, foreground: { pid: 6, argv: ["agy"], cwd: "/repo" } },
  ], { now: 5000 });
  assert.equal(pyCalls[0], "python3");
  assert.equal(pyTracker.metrics.get("a1")?.percentage, 1);
});
