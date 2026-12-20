// Controller for the PowerMods Core local HTTP helper daemon (`daemon-server.mjs`).
// Keeps one shared loopback Node.js process alive across Herdr windows while a Core status
// block is mounted. All lifecycle calls are no-ops under `herdr-app check` (`checking()`).

import { appHome, checking, exec, readTextFile, shared } from "herdr";

export const DAEMON_PROTOCOL = 1;
const KEY_ENABLED = "powermods-core.daemon";
const HEARTBEAT_MS = 20_000;
const READ_DEADLINE_MS = 2_000;
const RELEASE_DEADLINE_MS = 120;
const MAX_OPEN_REQUESTS = 4;
const MAX_LAUNCH_FAILS = 3;
const LAUNCH_COOLDOWN_MS = 5 * 60_000;
const BREAKER_FAILS = 3;
const BREAKER_MS = 30_000;
const REDISCOVER_MS = 5_000;

const LAUNCHER_SCRIPT = [
  'const { spawn } = require("node:child_process");',
  'const major = Number(String(process.versions.node || "0").split(".")[0]);',
  'if (!Number.isFinite(major) || major < 22) { process.stdout.write("UNSUPPORTED:" + process.version); process.exit(0); }',
  'const child = spawn(process.execPath, [process.argv[1], process.argv[2]], { detached: true, stdio: "ignore", windowsHide: true });',
  'child.unref();',
  'process.stdout.write("PID:" + String(child.pid || 0));',
].join("\n");

const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");

const STATE = {
  status: "off", // "off" | "starting" | "running" | "unavailable" | "backoff"
  reason: null,
  conn: null, // { port, token, instanceId, pid, protocol, routes }
  health: null,
  clientId: null,
  busy: false,
  nextHeartbeatAt: 0,
  nextRetryAt: 0,
  launchFails: 0,
  transportFails: 0,
  breakerUntil: 0,
  fallbacks: 0,
  openRequests: 0,
  inflight: new Map(), // key -> Promise
  deadlines: [], // { resolve, at }
  probeCount: 0,
};

export const daemonEnabled = () => shared(KEY_ENABLED) !== false;

function dataDirPath() {
  return `${norm(appHome())}/data/powermods-core`;
}

function discoveryFilePath() {
  return `${dataDirPath()}/daemon.json`;
}

function serverFilePath() {
  return `${norm(appHome())}/mods/powermods-core/daemon-server.mjs`;
}

function tickDeadlines(now = Date.now()) {
  if (!STATE.deadlines.length) return;
  const keep = [];
  for (const d of STATE.deadlines) {
    if (now >= d.at) d.resolve({ timedOut: true });
    else keep.push(d);
  }
  STATE.deadlines = keep;
}

function withDeadline(ms, promise) {
  let entry = null;
  let settled = false;
  const cancel = () => {
    if (!entry) return;
    const i = STATE.deadlines.indexOf(entry);
    if (i >= 0) STATE.deadlines.splice(i, 1);
    entry = null;
  };
  return new Promise((resolve) => {
    entry = {
      at: Date.now() + ms,
      resolve: (res) => {
        if (settled) return;
        settled = true;
        entry = null;
        resolve(res);
      },
    };
    STATE.deadlines.push(entry);
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cancel();
        resolve({ timedOut: false, value });
      },
      (error) => {
        if (settled) return;
        settled = true;
        cancel();
        resolve({ timedOut: false, error });
      },
    );
  });
}

async function daemonFetch(conn, pathName, { method = "GET", body = null, timeoutMs = READ_DEADLINE_MS } = {}) {
  const url = `http://127.0.0.1:${conn.port}${pathName}`;
  const headers = { "X-PowerMods-Token": conn.token };
  const opts = { method, headers };
  if (body !== null) {
    headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  STATE.openRequests++;
  const rawPromise = fetch(url, opts)
    .then(async (res) => {
      let json = null;
      try { json = await res.json(); } catch {}
      return { ok: res.ok, status: res.status, json };
    })
    .finally(() => {
      STATE.openRequests = Math.max(0, STATE.openRequests - 1);
    });
  return withDeadline(timeoutMs, rawPromise);
}

async function readDiscovery() {
  const raw = await readTextFile(discoveryFilePath()).catch(() => null);
  if (!raw) return null;
  try {
    const info = JSON.parse(raw);
    if (!info || !Number.isInteger(info.port) || typeof info.token !== "string" || !info.token) return null;
    return info;
  } catch {
    return null;
  }
}

function recordTransportFailure(reason) {
  STATE.transportFails++;
  STATE.fallbacks++;
  if (STATE.transportFails >= BREAKER_FAILS) {
    STATE.breakerUntil = Date.now() + BREAKER_MS;
    STATE.reason = reason || "repeated transport failures";
    STATE.conn = null;
    STATE.status = "backoff";
    STATE.nextRetryAt = STATE.breakerUntil;
  }
}

function recordTransportSuccess(health) {
  STATE.transportFails = 0;
  STATE.breakerUntil = 0;
  if (health && typeof health === "object") STATE.health = health;
}

async function attachIfHealthy(info, clientId) {
  const res = await daemonFetch(info, "/health", { method: "GET" });
  if (res.timedOut || res.error || !res.value?.ok || !res.value.json?.ok) {
    return { state: "unreachable" };
  }
  const h = res.value.json;
  if (h.protocol !== DAEMON_PROTOCOL) return { state: "mismatch", health: h };
  if (h.stale) return { state: "stale", health: h };
  const hb = await daemonFetch(info, "/heartbeat", { method: "POST", body: { clientId } });
  if (hb.timedOut || hb.error) return { state: "unreachable" };
  if (hb.value?.status === 409) return { state: "stale", health: hb.value.json };
  if (!hb.value?.ok || !hb.value.json?.ok) return { state: "unreachable" };

  STATE.conn = {
    port: info.port,
    token: info.token,
    instanceId: hb.value.json.instanceId || info.instanceId || "",
    pid: hb.value.json.pid || info.pid || 0,
    protocol: h.protocol,
    routes: Array.isArray(h.routes) ? h.routes : [],
  };
  STATE.health = hb.value.json;
  STATE.status = "running";
  STATE.reason = null;
  STATE.launchFails = 0;
  STATE.nextHeartbeatAt = Date.now() + HEARTBEAT_MS;
  recordTransportSuccess(hb.value.json);
  return { state: "attached" };
}

async function releaseCurrent(conn, clientId, cx = null) {
  if (!conn || !clientId) return;
  const req = fetch(`http://127.0.0.1:${conn.port}/release`, {
    method: "POST",
    headers: { "X-PowerMods-Token": conn.token, "Content-Type": "application/json" },
    body: JSON.stringify({ clientId, instanceId: conn.instanceId || undefined }),
  }).catch(() => null);
  if (cx?.timer?.after) {
    await new Promise((resolve) => {
      let done = false;
      cx.timer.after(RELEASE_DEADLINE_MS, () => { if (!done) { done = true; resolve(); } });
      req.finally(() => { if (!done) { done = true; resolve(); } });
    });
  } else {
    await withDeadline(RELEASE_DEADLINE_MS, req);
  }
}

async function launchServer(cx) {
  const res = await exec("node", ["-e", LAUNCHER_SCRIPT, serverFilePath(), dataDirPath()], { timeout: 5000 })
    .catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message || e) }));
  if (!res || res.code !== 0) {
    STATE.launchFails++;
    const errText = String(res?.stderr || res?.stdout || "").trim();
    if (/ENOENT|not recognized|not found/i.test(errText)) {
      STATE.status = "unavailable";
      STATE.reason = "Node.js not found";
      STATE.nextRetryAt = Date.now() + LAUNCH_COOLDOWN_MS;
      return { ok: false };
    }
    STATE.reason = errText || "failed to launch Node.js";
    return { ok: false };
  }
  const out = String(res.stdout || "").trim();
  if (out.startsWith("UNSUPPORTED:")) {
    STATE.status = "unavailable";
    STATE.reason = `Node.js 22+ required (found ${out.slice(12)})`;
    STATE.nextRetryAt = Date.now() + LAUNCH_COOLDOWN_MS;
    return { ok: false };
  }
  for (let i = 0; i < 6; i++) {
    await new Promise((resolve) => cx.timer.after(250, resolve));
    const info = await readDiscovery();
    if (info) return { ok: true, info };
  }
  STATE.launchFails++;
  STATE.reason = "discovery file did not appear";
  return { ok: false };
}

async function ensureConnected(cx, copyId) {
  if (STATE.busy) return;
  STATE.busy = true;
  STATE.clientId = copyId;
  if (STATE.status === "off") STATE.status = "starting";
  try {
    const existing = await readDiscovery();
    if (existing) {
      const att = await attachIfHealthy(existing, copyId);
      if (att.state === "attached") return;
      if (att.state === "stale" || att.state === "mismatch") {
        // Leave stale/mismatched server alive for other windows still using it.
        STATE.conn = null;
        STATE.status = "backoff";
        STATE.reason = att.state === "stale" ? "old helper retiring" : `protocol mismatch (${att.health?.protocol})`;
        STATE.nextRetryAt = Date.now() + REDISCOVER_MS;
        return;
      }
    }

    if (STATE.launchFails >= MAX_LAUNCH_FAILS) {
      STATE.status = "backoff";
      STATE.nextRetryAt = Date.now() + LAUNCH_COOLDOWN_MS;
      return;
    }

    STATE.status = "starting";
    const launched = await launchServer(cx);
    if (!launched.ok) {
      if (STATE.status !== "unavailable") {
        STATE.status = "backoff";
        STATE.nextRetryAt = Date.now() + (STATE.launchFails >= MAX_LAUNCH_FAILS ? LAUNCH_COOLDOWN_MS : REDISCOVER_MS);
      }
      return;
    }
    const att = await attachIfHealthy(launched.info, copyId);
    if (att.state !== "attached") {
      STATE.launchFails++;
      STATE.status = "backoff";
      STATE.reason = `helper ${att.state}`;
      STATE.nextRetryAt = Date.now() + (STATE.launchFails >= MAX_LAUNCH_FAILS ? LAUNCH_COOLDOWN_MS : REDISCOVER_MS);
    }
  } finally {
    STATE.busy = false;
  }
}

async function renewHeartbeat(copyId) {
  if (STATE.busy || !STATE.conn) return;
  STATE.busy = true;
  try {
    const res = await daemonFetch(STATE.conn, "/heartbeat", { method: "POST", body: { clientId: copyId } });
    if (res.timedOut || res.error) {
      recordTransportFailure("heartbeat failed");
      return;
    }
    if (res.value?.status === 409 || res.value?.json?.stale) {
      const oldConn = STATE.conn;
      STATE.conn = null;
      STATE.status = "backoff";
      STATE.reason = "helper retiring";
      STATE.nextRetryAt = Date.now() + REDISCOVER_MS;
      await releaseCurrent(oldConn, copyId);
      return;
    }
    if (!res.value?.ok || !res.value.json?.ok) {
      recordTransportFailure(`heartbeat HTTP ${res.value?.status}`);
      return;
    }
    recordTransportSuccess(res.value.json);
    STATE.nextHeartbeatAt = Date.now() + HEARTBEAT_MS;
  } finally {
    STATE.busy = false;
  }
}

export function initDaemon(cx, copyId) {
  if (checking()) return;
  STATE.clientId = copyId;
  if (!daemonEnabled()) {
    STATE.status = "off";
    STATE.reason = null;
    return;
  }
  cx.spawn(async (cx) => {
    await ensureConnected(cx, copyId);
  });
}

export function pumpDaemon(cx, copyId) {
  if (checking()) return;
  const now = Date.now();
  tickDeadlines(now);
  STATE.clientId = copyId;

  if (!daemonEnabled()) {
    if (STATE.conn) {
      const oldConn = STATE.conn;
      STATE.conn = null;
      STATE.health = null;
      STATE.status = "off";
      STATE.reason = null;
      cx.spawn(async (cx) => { await releaseCurrent(oldConn, copyId, cx); });
    } else if (STATE.status !== "off") {
      STATE.status = "off";
      STATE.reason = null;
    }
    return;
  }

  if (STATE.busy) return;
  if (STATE.status === "running" && STATE.conn) {
    if (now >= STATE.nextHeartbeatAt) {
      cx.spawn(async () => { await renewHeartbeat(copyId); });
    }
    return;
  }
  if (now >= STATE.nextRetryAt) {
    cx.spawn(async (cx) => { await ensureConnected(cx, copyId); });
  }
}

export async function releaseDaemon(copyId, cx = null) {
  if (checking()) return;
  const conn = STATE.conn;
  STATE.conn = null;
  if (STATE.clientId === copyId) STATE.clientId = null;
  STATE.status = "off";
  if (conn) await releaseCurrent(conn, copyId, cx);
}

export function available() {
  if (checking() || !daemonEnabled()) return false;
  if (STATE.status !== "running" || !STATE.conn) return false;
  if (Date.now() < STATE.breakerUntil) return false;
  return STATE.conn.routes.includes("/context/probe");
}

export function daemonStats() {
  return {
    status: STATE.status,
    reason: STATE.reason,
    protocol: DAEMON_PROTOCOL,
    pid: STATE.conn?.pid ?? null,
    instanceId: STATE.conn?.instanceId ?? null,
    cacheHits: STATE.health?.stats?.cacheHits ?? 0,
    cacheMisses: STATE.health?.stats?.cacheMisses ?? 0,
    probes: STATE.probeCount,
    fallbacks: STATE.fallbacks,
    leases: STATE.health?.stats?.leases ?? 0,
  };
}

export function daemonTooltip() {
  if (!daemonEnabled() || STATE.status === "off") return "Helper: off.";
  if (STATE.status === "running" && STATE.conn) {
    const hits = STATE.health?.stats?.cacheHits ?? 0;
    return `Helper: running (pid ${STATE.conn.pid}, ${hits} cache hits, ${STATE.fallbacks} fallbacks).`;
  }
  if (STATE.status === "unavailable") return `Helper: unavailable (${STATE.reason || "missing Node.js"}).`;
  if (STATE.status === "starting") return "Helper: starting…";
  return `Helper: retrying later (${STATE.reason || "unavailable"}).`;
}

export function recordFallback() {
  STATE.fallbacks++;
}

export async function contextProbe(payload) {
  if (!available()) {
    STATE.fallbacks++;
    return null;
  }
  if (STATE.openRequests >= MAX_OPEN_REQUESTS) {
    STATE.fallbacks++;
    return null;
  }
  const key = JSON.stringify(payload ?? {});
  const existing = STATE.inflight.get(key);
  if (existing) return existing;

  const conn = STATE.conn;
  STATE.probeCount++;
  const promise = (async () => {
    const res = await daemonFetch(conn, "/context/probe", { method: "POST", body: payload ?? {}, timeoutMs: READ_DEADLINE_MS });
    if (res.timedOut || res.error) {
      recordTransportFailure(res.timedOut ? "probe timed out" : String(res.error?.message || res.error));
      return null;
    }
    if (!res.value?.ok || !res.value.json || typeof res.value.json !== "object" || res.value.json.error) {
      recordTransportFailure(`probe HTTP ${res.value?.status}`);
      return null;
    }
    recordTransportSuccess(null);
    return res.value.json;
  })().finally(() => {
    STATE.inflight.delete(key);
  });
  STATE.inflight.set(key, promise);
  return promise;
}
