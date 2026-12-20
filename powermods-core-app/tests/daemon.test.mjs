import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { NODE_PROBE_SCRIPT } from "../../agent-cards-app/mods/agent-cards/context-probe-script.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SERVER_PATH = path.resolve(here, "../mods/powermods-core/daemon-server.mjs");

function tmpDir(prefix = "pm-daemon-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function spawnDaemon(dataDir, env = {}) {
  return spawn(process.execPath, [SERVER_PATH, dataDir], {
    env: { ...process.env, ...env },
    stdio: "ignore",
    windowsHide: true,
  });
}

async function waitForDiscovery(dataDir, timeoutMs = 4000) {
  const file = path.join(dataDir, "daemon.json");
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const data = JSON.parse(fs.readFileSync(file, "utf8"));
      if (data?.port && data?.token) return data;
    } catch {}
    await sleep(40);
  }
  throw new Error(`daemon.json did not appear in ${dataDir}`);
}

async function waitForExit(child, timeoutMs = 4000) {
  if (child.exitCode !== null) return child.exitCode;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`child pid ${child.pid} did not exit in ${timeoutMs}ms`)), timeoutMs);
    child.once("exit", (code) => { clearTimeout(t); resolve(code); });
  });
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; }
}

function rawReq(port, urlPath, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body === null ? null : (typeof body === "string" ? body : JSON.stringify(body));
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: urlPath,
      method,
      headers: {
        Host: `127.0.0.1:${port}`,
        ...(payload !== null ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
        ...headers,
      },
      timeout: 4000,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const text = Buffer.concat(chunks).toString("utf8");
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(new Error("timeout")); });
    if (payload !== null) req.write(payload);
    req.end();
  });
}

test("daemon enforces token auth, Host check, Origin rejection, and method/route validation", async (t) => {
  const dir = tmpDir();
  const child = spawnDaemon(dir, { POWERMODS_GRACE_MS: "50" });
  t.after(() => { try { child.kill(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  const info = await waitForDiscovery(dir);
  const auth = { "X-PowerMods-Token": info.token };

  assert.equal((await rawReq(info.port, "/health")).status, 401);
  assert.equal((await rawReq(info.port, "/health", { headers: { "X-PowerMods-Token": "wrong" } })).status, 401);
  assert.equal((await rawReq(info.port, "/health", { headers: { ...auth, Origin: "https://evil.example" } })).status, 403);
  assert.equal((await rawReq(info.port, "/health", { headers: { ...auth, Host: "evil.example:80" } })).status, 403);
  assert.equal((await rawReq(info.port, "/health", { method: "POST", headers: auth })).status, 405);
  assert.equal((await rawReq(info.port, "/nope", { headers: auth })).status, 404);

  const ok = await rawReq(info.port, "/health", { headers: auth });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.protocol, 1);
  assert.deepEqual(ok.json.routes, ["/context/probe"]);

  const sd = await rawReq(info.port, "/shutdown", { method: "POST", headers: auth, body: { instanceId: info.instanceId } });
  assert.equal(sd.status, 200);
  await waitForExit(child);
  assert.equal(fs.existsSync(path.join(dir, "daemon.json")), false);
});

test("daemon handles concurrent startup race with a single winning process", async (t) => {
  const dir = tmpDir();
  const c1 = spawnDaemon(dir, { POWERMODS_GRACE_MS: "50" });
  const c2 = spawnDaemon(dir, { POWERMODS_GRACE_MS: "50" });
  t.after(() => {
    for (const c of [c1, c2]) { try { c.kill(); } catch {} }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const info = await waitForDiscovery(dir);
  await sleep(600);
  const alive = [c1, c2].filter((c) => c.exitCode === null);
  assert.equal(alive.length, 1);
  assert.equal(alive[0].pid, info.pid);

  const loser = alive[0] === c1 ? c2 : c1;
  assert.equal(loser.exitCode, 0);

  await rawReq(info.port, "/shutdown", { method: "POST", headers: { "X-PowerMods-Token": info.token }, body: { instanceId: info.instanceId } });
  await waitForExit(alive[0]);
});

test("daemon recovers from an abandoned lock file left by a dead PID", async (t) => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, "daemon.lock"), JSON.stringify({ pid: 999999, startedAt: Date.now() - 20_000, instanceId: "dead" }));
  const child = spawnDaemon(dir, { POWERMODS_GRACE_MS: "50" });
  t.after(() => { try { child.kill(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  const info = await waitForDiscovery(dir);
  assert.equal(info.pid, child.pid);
  await rawReq(info.port, "/shutdown", { method: "POST", headers: { "X-PowerMods-Token": info.token }, body: { instanceId: info.instanceId } });
  await waitForExit(child);
});

test("daemon tracks multi-client leases, grace wait across layout switches, and /shutdown refusal", async (t) => {
  const dir = tmpDir();
  const child = spawnDaemon(dir, { POWERMODS_GRACE_MS: "350" });
  t.after(() => { try { child.kill(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  const info = await waitForDiscovery(dir);
  const auth = { "X-PowerMods-Token": info.token };

  assert.equal((await rawReq(info.port, "/heartbeat", { method: "POST", headers: auth, body: { clientId: "A" } })).status, 200);
  assert.equal((await rawReq(info.port, "/heartbeat", { method: "POST", headers: auth, body: { clientId: "B" } })).status, 200);

  // /shutdown must refuse while leases remain
  const refused = await rawReq(info.port, "/shutdown", { method: "POST", headers: auth, body: { instanceId: info.instanceId } });
  assert.equal(refused.status, 409);

  // Releasing A leaves server alive for B
  assert.equal((await rawReq(info.port, "/release", { method: "POST", headers: auth, body: { clientId: "A", instanceId: info.instanceId } })).status, 200);
  await sleep(150);
  assert.equal((await rawReq(info.port, "/health", { headers: auth })).status, 200);

  // Releasing B starts grace wait (note: /shutdown earlier set retiring=true -> immediate exit!)
  // So test grace on a fresh daemon instance where /shutdown was NOT called.
  await rawReq(info.port, "/release", { method: "POST", headers: auth, body: { clientId: "B", instanceId: info.instanceId } });
  await waitForExit(child);

  const dir2 = tmpDir();
  const c2 = spawnDaemon(dir2, { POWERMODS_GRACE_MS: "400" });
  t.after(() => { try { c2.kill(); } catch {} fs.rmSync(dir2, { recursive: true, force: true }); });
  const i2 = await waitForDiscovery(dir2);
  const auth2 = { "X-PowerMods-Token": i2.token };

  await rawReq(i2.port, "/heartbeat", { method: "POST", headers: auth2, body: { clientId: "old" } });
  await rawReq(i2.port, "/release", { method: "POST", headers: auth2, body: { clientId: "old", instanceId: i2.instanceId } });
  await sleep(120);
  // New copy registers during grace window -> keeps same instanceId alive
  const kept = await rawReq(i2.port, "/heartbeat", { method: "POST", headers: auth2, body: { clientId: "new" } });
  assert.equal(kept.status, 200);
  assert.equal(kept.json.instanceId, i2.instanceId);
  await sleep(450);
  assert.equal(isPidAlive(c2.pid), true);

  // Release last lease -> exits after grace wait and removes discovery file
  await rawReq(i2.port, "/release", { method: "POST", headers: auth2, body: { clientId: "new", instanceId: i2.instanceId } });
  await waitForExit(c2, 2000);
  assert.equal(fs.existsSync(path.join(dir2, "daemon.json")), false);
});

test("daemon exits cleanly when last client lease expires (crash simulation)", async (t) => {
  const dir = tmpDir();
  const child = spawnDaemon(dir, { POWERMODS_LEASE_TTL_MS: "300", POWERMODS_GRACE_MS: "50" });
  t.after(() => { try { child.kill(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  const info = await waitForDiscovery(dir);
  const hb = await rawReq(info.port, "/heartbeat", { method: "POST", headers: { "X-PowerMods-Token": info.token }, body: { clientId: "crash-me" } });
  assert.equal(hb.status, 200);

  await waitForExit(child, 3000);
  assert.equal(fs.existsSync(path.join(dir, "daemon.json")), false);
});

test("daemon detects stale source file, refuses new leases, and exits immediately on last release", async (t) => {
  const dir = tmpDir();
  const watchFile = path.join(dir, "watched.mjs");
  fs.writeFileSync(watchFile, "// v1\n");
  const child = spawnDaemon(dir, {
    POWERMODS_WATCH_FILE: watchFile,
    POWERMODS_STALE_POLL_MS: "0",
    POWERMODS_GRACE_MS: "10000",
  });
  t.after(() => { try { child.kill(); } catch {} fs.rmSync(dir, { recursive: true, force: true }); });

  const info = await waitForDiscovery(dir);
  const auth = { "X-PowerMods-Token": info.token };
  assert.equal((await rawReq(info.port, "/heartbeat", { method: "POST", headers: auth, body: { clientId: "existing" } })).status, 200);

  fs.writeFileSync(watchFile, "// v2 updated!\n");
  const h = await rawReq(info.port, "/health", { headers: auth });
  assert.equal(h.status, 200);
  assert.equal(h.json.stale, true);

  const refused = await rawReq(info.port, "/heartbeat", { method: "POST", headers: auth, body: { clientId: "new-client" } });
  assert.equal(refused.status, 409);
  assert.equal(refused.json.stale, true);

  const t0 = Date.now();
  await rawReq(info.port, "/release", { method: "POST", headers: auth, body: { clientId: "existing", instanceId: info.instanceId } });
  await waitForExit(child, 2000);
  assert.ok(Date.now() - t0 < 2000, "stale server should skip 10s grace wait");
});

test("daemon /context/probe matches one-shot NODE_PROBE_SCRIPT parity and caches by mtime/size", async (t) => {
  const dir = tmpDir("pm-parity-");
  const fakeHome = tmpDir("pm-home-");
  const claudeRoot = path.join(fakeHome, ".claude");
  const claudeSess = path.join(claudeRoot, "sessions");
  const claudeProj = path.join(claudeRoot, "projects", "D--work-app");
  const codexHome = path.join(fakeHome, ".codex");
  const now = Date.now();
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, "0");
  const codexDir = path.join(codexHome, "sessions", String(d.getFullYear()), pad(d.getMonth() + 1), pad(d.getDate()));
  const agyConvDir = path.join(fakeHome, ".gemini", "antigravity-cli", "conversations");
  fs.mkdirSync(claudeSess, { recursive: true });
  fs.mkdirSync(claudeProj, { recursive: true });
  fs.mkdirSync(codexDir, { recursive: true });
  fs.mkdirSync(agyConvDir, { recursive: true });

  // Claude fixture
  const CLAUDE_SID = "dad79568-3e2f-46f6-8875-2ee984d4b750";
  const claudeFile = path.join(claudeProj, `${CLAUDE_SID}.jsonl`);
  fs.writeFileSync(path.join(claudeSess, "1234.json"), JSON.stringify({ pid: 1234, sessionId: CLAUDE_SID, cwd: "D:\\work\\app", startedAt: now - 10_000 }));
  fs.writeFileSync(claudeFile, JSON.stringify({ type: "assistant", isSidechain: false, message: { model: "claude-sonnet-4-0", usage: { input_tokens: 12345 } } }) + "\n");

  // Codex fixture (two terminals in one folder)
  const CODEX_A = "01a26657-0f0c-7c02-9608-b71014460860";
  const CODEX_B = "01a26657-a272-7f12-ab7b-c88af27f23b7";
  const codexFileA = path.join(codexDir, `rollout-a-${CODEX_A}.jsonl`);
  const codexFileB = path.join(codexDir, `rollout-b-${CODEX_B}.jsonl`);
  const mkMeta = (id, ts) => JSON.stringify({ timestamp: new Date(ts).toISOString(), type: "session_meta", payload: { id, session_id: id, timestamp: new Date(ts).toISOString(), cwd: "/work", originator: "codex-tui", thread_source: "user" } });
  const mkTok = (n) => JSON.stringify({ type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: n }, model_context_window: 475000 } } });
  fs.writeFileSync(codexFileA, [mkMeta(CODEX_A, now - 5000), mkTok(11111)].join("\n") + "\n");
  fs.writeFileSync(codexFileB, [mkMeta(CODEX_B, now - 4000), mkTok(22222)].join("\n") + "\n");

  // Antigravity SQLite fixture
  const AGY_SID = "agy-session-001";
  const agySummaryDb = new DatabaseSync(path.join(fakeHome, ".gemini", "antigravity-cli", "conversation_summaries.db"));
  agySummaryDb.exec("CREATE TABLE conversation_summaries (conversation_id TEXT, workspace_uris TEXT, last_modified_time TEXT, parent_conversation_id TEXT, killed INTEGER)");
  agySummaryDb.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, '', 0)").run(AGY_SID, JSON.stringify(["file:///D:/work/agy"]), new Date(now).toISOString());
  agySummaryDb.close();
  const agyDb = new DatabaseSync(path.join(agyConvDir, `${AGY_SID}.db`));
  agyDb.exec("CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB)");
  agyDb.prepare("INSERT INTO gen_metadata VALUES (1, ?)").run(Buffer.from([1, 2, 3, 4]));
  agyDb.close();

  const childEnv = { HOME: fakeHome, USERPROFILE: fakeHome, CLAUDE_CONFIG_DIR: claudeRoot, CODEX_HOME: codexHome, POWERMODS_GRACE_MS: "50" };
  const child = spawnDaemon(dir, childEnv);
  t.after(() => {
    try { child.kill(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(fakeHome, { recursive: true, force: true });
  });

  const info = await waitForDiscovery(dir);
  const auth = { "X-PowerMods-Token": info.token };
  const payload = {
    items: [
      { address: "c1", agent: "claude", pids: [1234], cwd: "D:\\work\\app", createdMs: now - 20_000 },
      { address: "x1", agent: "codex", sessionId: CODEX_A, cwd: "/work", createdMs: now - 20_000 },
      { address: "x2", agent: "codex", sessionId: CODEX_B, cwd: "/work", createdMs: now - 20_000 },
      { address: "a1", agent: "agy", cwd: "D:\\work\\agy", createdMs: now - 20_000 },
    ],
  };

  // Run via daemon
  const r1 = await rawReq(info.port, "/context/probe", { method: "POST", headers: auth, body: payload });
  assert.equal(r1.status, 200);

  // Run via one-shot generated NODE_PROBE_SCRIPT
  const oneshot = JSON.parse(execFileSync(process.execPath, ["-e", NODE_PROBE_SCRIPT, JSON.stringify(payload)], {
    encoding: "utf8",
    env: { ...process.env, ...childEnv },
  }));
  assert.deepEqual(r1.json, oneshot);

  // Second call must record cache hits
  const h1 = (await rawReq(info.port, "/health", { headers: auth })).json.stats.cacheHits;
  const r2 = await rawReq(info.port, "/context/probe", { method: "POST", headers: auth, body: payload });
  assert.equal(r2.status, 200);
  const h2 = (await rawReq(info.port, "/health", { headers: auth })).json.stats.cacheHits;
  assert.ok(h2 > h1, `expected cacheHits to increase (${h1} -> ${h2})`);

  // Append to Claude JSONL -> cache invalidates automatically and returns updated tokens
  fs.appendFileSync(claudeFile, JSON.stringify({ type: "assistant", isSidechain: false, message: { model: "claude-sonnet-4-0", usage: { input_tokens: 54321 } } }) + "\n");
  const r3 = await rawReq(info.port, "/context/probe", { method: "POST", headers: auth, body: payload });
  assert.equal(JSON.parse(r3.json.claude.c1.line).message.usage.input_tokens, 54321);

  await rawReq(info.port, "/shutdown", { method: "POST", headers: auth, body: { instanceId: info.instanceId } });
  await waitForExit(child);
});
