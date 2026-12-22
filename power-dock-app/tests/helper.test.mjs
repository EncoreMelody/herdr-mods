import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { alive, createPowerDockHelper } from "../mods/power-dock/helper-core.mjs";
import { CAPABILITIES } from "../mods/power-dock/protocol.js";

function fixture(t, deferCleanup = false) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "power-dock-"));
  if (!deferCleanup) t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }));
  const primaryAppHome = path.join(root, "primary");
  const companionHome = path.join(root, "companion");
  const draftsDir = path.join(primaryAppHome, "data", "power-dock", "drafts");
  fs.mkdirSync(draftsDir, { recursive: true });
  fs.mkdirSync(companionHome);
  const sessionPath = path.join(companionHome, "session.json");
  const body = { primaryAppHome, companionHome, context: { projectRev: 1 },
    targetCommand: "tabs-dock.pd-sync", capabilities: CAPABILITIES, requiredPanelId: "files" };
  return { root, body, sessionPath, draftsDir };
}

function scenario(t, opts = {}) {
  const f = fixture(t);
  const calls = [], launches = [];
  const child = Object.assign(new EventEmitter(), { pid: 345 });
  const helper = createPowerDockHelper({
    dataDir: f.root, isAlive: () => true, livenessIntervalMs: 20,
    bootstrapFn: async () => ({ ...f, ok: true, capabilities: CAPABILITIES }),
    spawnFn: (exe, args, options) => { launches.push({ exe, args, options }); return child; },
    execFn: async (exe, args, options) => {
      calls.push({ exe, args, home: options.env.HERDR_APP_HOME });
      const action = args[args.indexOf("-Action") + 1];
      const output = action === "identify" ? { pid: 123, startTicks: "111", executablePath: "herdr-app.exe" } :
        { placed: true, closed: true, startTicks: "222" };
      return { stdout: JSON.stringify({ ok: true, ...output }) };
    }, ...opts,
  });
  t.after(() => helper.dispose());
  const post = (name, body) => helper.handleRequest({ method: "POST", url: "/power-dock/" + name, body });
  const drain = role => helper.handleRequest({ method: "GET", url: "/power-dock/inbox?role=" + role });
  return { ...f, child, calls, launches, post, drain, helper };
}

test("a Windows socket entry blocks launch even when the file cannot be statted", async t => {
  const s = scenario(t);
  const socket = path.join(s.body.companionHome, "herdr-app.sock");
  fs.writeFileSync(socket, "");
  const exists = fs.existsSync;
  t.mock.method(fs, "existsSync", file => file !== socket && exists(file));
  const result = await s.post("ensure", s.body);
  assert.equal(result.body.code, "CONFLICTING_TARGET");
  assert.equal(s.launches.length, 0);
});

test("the window opens where it was, and the setting decides the first time and after a change", async t => {
  const target = async (saved, applied, targetDisplay) => {
    const s = scenario(t), dir = path.join(s.body.companionHome, "data", "power-dock"), marker = path.join(dir, "display.json");
    fs.mkdirSync(dir, { recursive: true });
    if (saved) fs.writeFileSync(path.join(s.body.companionHome, "window.json"), "{}");
    if (applied) fs.writeFileSync(marker, JSON.stringify({ target: applied }));
    await s.post("ensure", { ...s.body, targetDisplay });
    const { args } = s.calls.find(c => c.args.includes("place"));
    assert.equal(args[args.indexOf("-PrimaryPid") + 1], "123");
    assert.equal(JSON.parse(fs.readFileSync(marker, "utf8")).target, targetDisplay);
    return args[args.indexOf("-TargetDisplay") + 1];
  };
  assert.equal(await target(false, null, "auto"), "auto");
  assert.equal(await target(true, null, "secondary"), "last");
  assert.equal(await target(true, "auto", "auto"), "last");
  assert.equal(await target(true, "auto", "portrait"), "portrait");
});

test("coalesces launch, pins identity, targets only the correct profile and drains once", async t => {
  const s = scenario(t);
  const old = path.join(s.draftsDir, "old.json");
  fs.writeFileSync(old, JSON.stringify({ schemaVersion: 1, status: "cleared", updatedAt: 1 }));
  const responses = await Promise.all([s.post("ensure", s.body), s.post("ensure", s.body)]);
  assert.equal(responses[0].body.primaryPid, 123);
  assert.equal(responses[1].body.companionStartTicks, "222");
  assert.equal(s.launches.length, 1);
  assert.deepEqual(s.launches[0].args, []);
  assert.equal(s.launches[0].options.cwd, s.body.companionHome);
  assert.equal(s.launches[0].options.env.HERDR_APP_HOME, s.body.companionHome);
  assert.equal(s.launches[0].options.env.HERDR_APP_NO_UPDATE, "1");
  assert.equal(fs.existsSync(old), false);
  const command = { kind: "placeTentative", reqId: "r", id: "a", payload: { text: "private message" } };
  await s.post("command", { to: "companion", command });
  assert.deepEqual((await s.drain("companion")).body.commands, [command]);
  assert.deepEqual((await s.drain("companion")).body.commands, []);
  await s.post("context", { context: { projectRev: 3 }, targetCommand: "kanban.pd-sync" });
  await s.post("context", { context: { projectRev: 2 }, targetCommand: "tabs-dock.pd-sync" });
  assert.equal(JSON.parse(fs.readFileSync(s.sessionPath)).context.projectRev, 3);
  const ack = { reqId: "r", kind: "ready" };
  await s.post("ack", { to: "primary", ack });
  assert.deepEqual((await s.drain("primary")).body.acks, [ack]);
  await sleep(50);
  const pending = s.post("close-companion", { reason: "primary-closing" });
  s.child.emit("exit");
  assert.equal((await pending).body.closed, true);
  assert.equal((await s.drain("primary")).body.commands[0].kind, "companionExited");
  assert.equal(s.helper.hasActiveCompanion(), false);
  assert.deepEqual(s.calls.filter(c => c.args[0] === "do").map(c => [c.args[1], c.home]), [
    ["power-dock.sync", s.body.companionHome], ["kanban.pd-sync", s.body.primaryAppHome],
    ["window.close", s.body.companionHome],
  ]);
  assert.equal(s.calls.filter(c => c.args.includes("identify")).length, 1);
  assert.ok(!JSON.stringify([s.calls, s.launches[0].args]).includes("private message"));
  assert.ok(!fs.readFileSync(path.join(s.root, "diagnostics.helper.json"), "utf8").includes("private message"));
});

test("a restarted primary cannot inherit a live companion with a recycled PID", async t => {
  let ticks = "101";
  const s = scenario(t, { execFn: async () => ({ stdout: JSON.stringify({ ok: true, pid: 123, startTicks: ticks }) }) });
  assert.equal((await s.post("ensure", s.body)).status, 200);
  ticks = "102";
  assert.equal((await s.post("ensure", s.body)).body.code, "PID_MISMATCH");
  assert.equal(s.launches.length, 1);
  s.child.emit("exit");
});

test("incompatible and unsafe requests never spawn", async t => {
  const s = scenario(t);
  for (const companionHome of [path.parse(s.root).root, "../bad", s.body.primaryAppHome]) {
    assert.equal((await s.post("ensure", { ...s.body, companionHome })).status, 400);
  }
  assert.equal((await s.post("ensure", { ...s.body, capabilities: {} })).status, 409);
  assert.equal(s.launches.length, 0);
  assert.equal((await s.post("window", { action: "raise" })).status, 409);
  const diag = JSON.parse(fs.readFileSync(path.join(s.root, "diagnostics.helper.json"), "utf8"));
  assert.equal(diag.events.at(-1).step, "place");
  assert.equal((await s.post("window", { action: "close" })).status, 409);
  const diag2 = JSON.parse(fs.readFileSync(path.join(s.root, "diagnostics.helper.json"), "utf8"));
  assert.equal(diag2.events.at(-1).step, "close");
});

test("primary death closes only the pinned child after grace, even with another Herdr PID alive", async t => {
  const siblings = new Set([345, 456]);
  const s = scenario(t, { isAlive: pid => siblings.has(pid) });
  await s.post("ensure", s.body);
  await sleep(3150);
  const fallback = s.calls.find(c => c.args.includes("close"));
  assert.equal(fallback.args.at(-1), "222");
  assert.ok(fallback.args.includes("345"));
  assert.ok(!s.calls.some(c => c.args.includes("456")));
  assert.equal(s.calls.filter(c => c.args.includes("identify")).length, 1);
  s.child.emit("exit");
});

test("no child handle uses PID polling, permission denial preserves liveness", async t => {
  let running = true;
  const s = scenario(t, { spawnFn: () => ({ pid: 345 }), isAlive: () => running, livenessIntervalMs: 5000 });
  await s.post("ensure", s.body);
  const pending = s.post("close-companion");
  running = false;
  assert.equal((await pending).body.closed, true);
  assert.equal(s.calls.some(c => c.args.includes("close")), false);
  const kill = t.mock.method(process, "kill", () => { throw { code: "EPERM" }; });
  assert.equal(alive(123), true);
  kill.mock.mockImplementation(() => { throw { code: "ESRCH" }; });
  assert.equal(alive(123), false);
});

async function server(t, core) {
  const { root, body } = fixture(t, true);
  const script = path.resolve(core ? "powermods-core-app/mods/powermods-core/daemon-server.mjs" :
    "power-dock-app/mods/power-dock/helper-server.mjs");
  const file = path.join(root, core ? "daemon.json" : "helper.json");
  const modulePath = path.join(root, "helper-core.mjs");
  fs.writeFileSync(modulePath, `
    export function createPowerDockHelper({ onCompanionExit }) {
      let active = false;
      return { hasActiveCompanion: () => active,
        handleRequest({ url }) {
          if (url.endsWith("/ensure")) active = true;
          if (url.endsWith("/close-companion")) { active = false; onCompanionExit(); }
          return { status: 200, body: { ok: true, active } };
        },
        async dispose() {
          const fs = await import("node:fs");
          fs.writeFileSync("disposed", String(fs.existsSync("daemon.json")));
        },
      };
    }`);
  if (!core) fs.writeFileSync(path.join(root, "helper.lock"), JSON.stringify({ pid: 2147483646 }));
  const args = core ? [root] : ["--data-dir", root, "--primary-home", body.primaryAppHome,
    "--companion-home", body.companionHome];
  const child = spawn(process.execPath, [script, ...args], { windowsHide: true,
    env: { ...process.env, POWERMODS_POWER_DOCK_HELPER: modulePath, POWERMODS_GRACE_MS: "20" } });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null) child.kill(); await exited; fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 }); });
  for (let i = 0; i < 150 && !fs.existsSync(file); i++) await sleep(20);
  const { port, token } = JSON.parse(fs.readFileSync(file));
  const header = core ? "X-PowerMods-Token" : "X-PowerDock-Token";
  function call(url, payload, headers = {}, rawBody = null) {
    return new Promise((resolve, reject) => {
      const req = http.request({ agent: false, hostname: "127.0.0.1", port, path: url, method: payload || rawBody !== null ? "POST" : "GET",
        headers: { [header]: token, ...headers } }, res => {
        let data = "";
        res.on("data", chunk => data += chunk);
        res.on("end", () => resolve({ status: res.statusCode, ...JSON.parse(data) }));
      });
      req.on("error", reject);
      req.end(rawBody !== null ? rawBody : JSON.stringify(payload));
    });
  }
  const health = "/power-dock/health";
  assert.equal((await call(health, null, { [header]: "" })).status, 401);
  assert.equal((await call(health, null, { [header]: "wrong" })).status, 401);
  assert.equal((await call(health, null, { Origin: "http://example.org" })).status, 403);
  assert.equal((await call(health, null, { Host: "example.org" })).status, 403);
  assert.equal((await call(health)).status, 200);
  return { root, modulePath, call, exited, file };
}

test("dedicated server recovers stale lock, checks token, origin, host, cap and profile", async t => {
  const { call, exited, file } = await server(t, false);
  assert.equal((await call("/power-dock/health")).host, "dedicated");
  assert.equal((await call("/power-dock/command", { value: "a".repeat(524288) })).status, 413);
  assert.equal((await call("/power-dock/ensure", {})).status, 400);
  await exited;
  assert.equal(fs.existsSync(file), false);
});

test("Core protects companion before retiring and isolates helper staleness from leases", async t => {
  const { call, root, modulePath, file, exited } = await server(t, true);
  const badJson = await call("/power-dock/command", null, {}, "{not-json");
  assert.equal(badJson.status, 400);
  assert.equal(badJson.code, "CORRUPT_JSON");
  const tooBig = await call("/power-dock/command", { value: "a".repeat(524288) });
  assert.equal(tooBig.status, 413);
  assert.equal(tooBig.code, "CAPACITY_EXCEEDED");
  const lease = { clientId: "test" };
  assert.deepEqual((await call("/health")).routes, ["/context/probe"]);
  await call("/heartbeat", lease);
  assert.equal((await call("/power-dock/ensure", {})).active, true);
  assert.equal((await call("/shutdown", {})).reason, "companion_active");
  await call("/release", lease);
  await sleep(100);
  fs.appendFileSync(modulePath, "\n// updated");
  assert.equal((await call("/power-dock/health")).helperStale, true);
  assert.equal((await call("/health")).stale, false);
  assert.equal((await call("/heartbeat", { clientId: "other" })).status, 200);
  await call("/power-dock/close-companion", {});
  assert.equal((await call("/power-dock/ensure", {})).code, "HELPER_STALE");
  await call("/release", { clientId: "other" });
  await exited;
  assert.equal(fs.readFileSync(path.join(root, "disposed"), "utf8"), "true");
  assert.equal(fs.existsSync(file), false);
});
