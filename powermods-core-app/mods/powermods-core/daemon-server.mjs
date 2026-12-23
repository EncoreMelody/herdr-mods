// PowerMods Core local HTTP helper daemon.
// Pure Node.js ESM (built-ins only). Bound strictly to 127.0.0.1:0 with per-instance random token.
//
// Usage: node daemon-server.mjs <dataDir>

import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCachedIo, runContextProbe } from "./context-probe.mjs";

const PROTOCOL = 1;
const ROUTES = ["/context/probe"];
const MAX_BODY_BYTES = 512 * 1024;
const MAX_PROBE_ITEMS = 64;
const MAX_LOG_BYTES = 256 * 1024;
const MAX_CONCURRENT_PROBES = 2;
const MAX_QUEUED_PROBES = 4;

const LEASE_TTL_MS = Math.max(100, Number(process.env.POWERMODS_LEASE_TTL_MS) || 90_000);
const STARTUP_TTL_MS = Math.max(100, Number(process.env.POWERMODS_STARTUP_TTL_MS) || 90_000);
const EMPTY_GRACE_MS = process.env.POWERMODS_GRACE_MS !== undefined
  ? Math.max(0, Number(process.env.POWERMODS_GRACE_MS))
  : 10_000;
const STALE_POLL_MS = process.env.POWERMODS_STALE_POLL_MS !== undefined
  ? Math.max(0, Number(process.env.POWERMODS_STALE_POLL_MS))
  : 1_000;

const dataDir = process.argv[2];
if (!dataDir) {
  process.stderr.write("Usage: node daemon-server.mjs <dataDir>\n");
  process.exit(2);
}

fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
// Never hold a repository folder open as cwd on Windows.
process.chdir(dataDir);

const discoveryPath = path.join(dataDir, "daemon.json");
const lockPath = path.join(dataDir, "daemon.lock");
const logPath = path.join(dataDir, "daemon.log");

const selfFile = fileURLToPath(import.meta.url);
const selfDir = path.dirname(selfFile);
const helperCorePath = process.env.POWERMODS_POWER_DOCK_HELPER ||
  path.join(selfDir, "..", "power-dock", "helper-core.mjs");
let helper, helperStats, helperStale = false;
const watchFiles = [
  selfFile,
  path.join(selfDir, "context-probe.mjs"),
  ...(process.env.POWERMODS_WATCH_FILE ? [process.env.POWERMODS_WATCH_FILE] : []),
];

const startedAt = Date.now();
const instanceId = crypto.randomBytes(12).toString("hex");
const token = crypto.randomBytes(32).toString("hex");
const tokenBuf = Buffer.from(token, "utf8");

function log(msg) {
  try {
    const line = `${new Date().toISOString()} [${instanceId.slice(0, 6)}] ${msg}\n`;
    let size = 0;
    try { size = fs.statSync(logPath).size; } catch {}
    if (size > MAX_LOG_BYTES) {
      fs.writeFileSync(logPath, line, { mode: 0o600 });
    } else {
      fs.appendFileSync(logPath, line, { mode: 0o600 });
    }
  } catch {}
}

function statSnapshot(file) {
  try {
    const s = fs.statSync(file);
    return { mtimeMs: s.mtimeMs, size: s.size };
  } catch {
    return null;
  }
}

const initialStats = new Map(watchFiles.map((f) => [f, statSnapshot(f)]));
let stale = false;
let lastStaleCheck = Date.now();
let retiring = false;
let exiting = false;

function checkStale() {
  if (stale) return true;
  const now = Date.now();
  if (STALE_POLL_MS > 0 && now - lastStaleCheck < STALE_POLL_MS) return false;
  lastStaleCheck = now;
  for (const [file, snap] of initialStats.entries()) {
    const cur = statSnapshot(file);
    if (!snap && !cur) continue;
    if (!snap || !cur || snap.mtimeMs !== cur.mtimeMs || snap.size !== cur.size) {
      stale = true;
      log(`stale: source changed (${path.basename(file)})`);
      return true;
    }
  }
  return false;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function writeAtomicJson(file, data) {
  const tmp = `${file}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch {}
}

function checkRemoteHealth(info) {
  return new Promise((resolve) => {
    if (!info || !info.port || !info.token) return resolve(null);
    const req = http.request({
      host: "127.0.0.1",
      port: info.port,
      path: "/health",
      method: "GET",
      headers: {
        Host: `127.0.0.1:${info.port}`,
        "X-PowerMods-Token": String(info.token),
      },
      timeout: 1200,
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        if (res.statusCode !== 200) return resolve(null);
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { resolve(null); }
      });
    });
    req.on("error", () => resolve(null));
    req.on("timeout", () => { req.destroy(); resolve(null); });
    req.end();
  });
}

let ownsLock = false;
function releaseLock() {
  if (!ownsLock) return;
  ownsLock = false;
  try {
    const cur = readJsonSafe(lockPath);
    if (!cur || cur.instanceId === instanceId) fs.unlinkSync(lockPath);
  } catch {}
}

async function acquireStartupLock() {
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const fd = fs.openSync(lockPath, "wx", 0o600);
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, startedAt, instanceId }));
      fs.closeSync(fd);
      ownsLock = true;
      return true;
    } catch (e) {
      if (!e || e.code !== "EEXIST") throw e;
      const owner = readJsonSafe(lockPath);
      if (owner && Number.isInteger(owner.pid) && !isPidAlive(owner.pid)) {
        try { fs.unlinkSync(lockPath); } catch {}
        continue;
      }
      if (!owner) {
        let age = 0;
        try { age = Date.now() - fs.statSync(lockPath).mtimeMs; } catch { continue; }
        if (age > 10_000) {
          try { fs.unlinkSync(lockPath); } catch {}
          continue;
        }
      }
      await sleep(80);
    }
  }
  return false;
}

const cachedIo = createCachedIo({ maxFiles: 2000, idleMs: 15 * 60 * 1000 });
const leases = new Map(); // clientId -> expiresAt
let hadLease = false;
let graceTimer = null;
let requests = 0;
let probes = 0;
let runningProbes = 0;
const probeQueue = [];
const inflightProbes = new Map(); // canonicalKey -> Promise<object>
let boundPort = 0;
let server = null;
let sweepTimer = null;

function tokenValid(given) {
  if (typeof given !== "string") return false;
  const givenBuf = Buffer.from(given, "utf8");
  if (givenBuf.length !== tokenBuf.length) return false;
  return crypto.timingSafeEqual(givenBuf, tokenBuf);
}

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        done = true;
        const err = new Error("Payload too large");
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done) return;
      done = true;
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          const err = new Error("Expected JSON object");
          err.statusCode = 400;
          return reject(err);
        }
        resolve(parsed);
      } catch {
        const err = new Error("Invalid JSON");
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function healthPayload() {
  checkStale();
  const ioStats = cachedIo.stats();
  return {
    ok: true,
    protocol: PROTOCOL,
    routes: ROUTES,
    instanceId,
    stale,
    pid: process.pid,
    uptimeMs: Date.now() - startedAt,
    stats: {
      requests,
      cacheHits: ioStats.cacheHits,
      cacheMisses: ioStats.cacheMisses,
      cacheEntries: ioStats.entries,
      leases: leases.size,
      probes,
      gitRuns: 0,
    },
  };
}

function clearGraceTimer() {
  if (graceTimer) {
    clearTimeout(graceTimer);
    graceTimer = null;
  }
}

function scheduleGraceOrExit() {
  clearGraceTimer();
  if (leases.size || helper?.hasActiveCompanion()) return;
  const delay = (stale || retiring || helperStale) ? 0 : EMPTY_GRACE_MS;
  if (delay === 0) {
    shutdownClean("last lease released (immediate)");
    return;
  }
  graceTimer = setTimeout(() => {
    graceTimer = null;
    if (leases.size === 0 && !helper?.hasActiveCompanion()) shutdownClean("empty grace elapsed");
  }, delay);
  graceTimer.unref?.();
}

function sweepLeases() {
  if (exiting) return;
  const now = Date.now();
  checkStale();
  for (const [id, exp] of leases.entries()) {
    if (now >= exp) leases.delete(id);
  }
  checkHelperStale();
  if (helper?.hasActiveCompanion()) return;
  if (hadLease && leases.size === 0 && !graceTimer) {
    shutdownClean("all leases expired");
  } else if (!hadLease && now - startedAt >= STARTUP_TTL_MS) {
    shutdownClean("startup idle timeout");
  }
}

function removeDiscoveryIfMine() {
  try {
    const cur = readJsonSafe(discoveryPath);
    if (cur && cur.instanceId === instanceId) fs.unlinkSync(discoveryPath);
  } catch {}
}

async function shutdownClean(reason) {
  if (exiting) return;
  exiting = true;
  retiring = true;
  clearGraceTimer();
  if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null; }
  const closed = new Promise(resolve => server ? server.close(resolve) : resolve());
  if (helper) {
    try { await Promise.race([helper.dispose(), sleep(4000)]); }
    catch { log("PowerDock cleanup failed"); }
  }
  removeDiscoveryIfMine();
  releaseLock();
  log(`shutdown: ${reason}`);
  await Promise.race([closed, sleep(300)]);
  process.exit(0);
}

function checkHelperStale() {
  if (!helperStats || helperStale) return;
  for (const [file, original] of helperStats) {
    const current = statSnapshot(file);
    if (current?.mtimeMs !== original?.mtimeMs || current?.size !== original?.size) helperStale = true;
  }
}

async function routePowerDock(req, res, urlPath) {
  if (!helper && !statSnapshot(helperCorePath)) return sendJson(res, 404, { ok: false, code: "NOT_FOUND" });
  try {
    const body = req.method === "POST" ? await readJsonBody(req) : {};
    if (!helper) {
      const files = [helperCorePath, path.join(path.dirname(helperCorePath), "protocol.js")];
      helperStats ??= new Map(files.map(file => [file, statSnapshot(file)]));
      const { createPowerDockHelper } = await import(pathToFileURL(helperCorePath).href);
      const root = path.join(path.dirname(dataDir), "power-dock");
      helper ??= createPowerDockHelper({
        host: "core", token, port: boundPort, dataDir: root,
        diagPath: path.join(root, "diagnostics.helper.json"),
        onCompanionExit() {
          checkHelperStale();
          if (leases.size === 0 && (hadLease || retiring || stale || helperStale)) scheduleGraceOrExit();
        },
      });
    }
    checkHelperStale();
    if (exiting || (urlPath === "/power-dock/ensure" && !helper.hasActiveCompanion() &&
        (helperStale || retiring || checkStale()))) {
      return sendJson(res, 409, { ok: false, code: "HELPER_STALE", reason: "helper_stale" });
    }
    const result = await helper.handleRequest({ method: req.method, url: req.url, body });
    if (urlPath === "/power-dock/health") result.body.helperStale = helperStale;
    return sendJson(res, result.status, result.body);
  } catch (err) {
    const status = err.statusCode || 503;
    const code = status === 413 ? "CAPACITY_EXCEEDED" : status === 400 ? "CORRUPT_JSON" : "LAUNCH_FAILED";
    return sendJson(res, status, { ok: false, code });
  }
}

function drainProbeQueue() {
  while (runningProbes < MAX_CONCURRENT_PROBES && probeQueue.length > 0) {
    const job = probeQueue.shift();
    runningProbes++;
    Promise.resolve()
      .then(() => runContextProbe(job.payload, cachedIo))
      .then(job.resolve, job.reject)
      .finally(() => {
        runningProbes--;
        drainProbeQueue();
      });
  }
}

function enqueueProbe(payload) {
  const key = JSON.stringify(payload);
  const existing = inflightProbes.get(key);
  if (existing) return existing;
  if (runningProbes >= MAX_CONCURRENT_PROBES && probeQueue.length >= MAX_QUEUED_PROBES) {
    const err = new Error("Probe queue full");
    err.statusCode = 503;
    return Promise.reject(err);
  }
  probes++;
  const promise = new Promise((resolve, reject) => {
    probeQueue.push({ payload, resolve, reject });
    drainProbeQueue();
  }).finally(() => {
    inflightProbes.delete(key);
  });
  inflightProbes.set(key, promise);
  return promise;
}

async function handleRequest(req, res) {
  requests++;
  if (req.headers.origin !== undefined) {
    sendJson(res, 403, { ok: false, error: "Origin header forbidden" });
    return;
  }
  if (req.headers.host !== `127.0.0.1:${boundPort}`) {
    sendJson(res, 403, { ok: false, error: "Invalid Host header" });
    return;
  }
  if (!tokenValid(req.headers["x-powermods-token"])) {
    sendJson(res, 401, { ok: false, error: "Unauthorized" });
    return;
  }

  const urlPath = String(req.url || "").split("?")[0];
  const method = req.method || "";
  if (urlPath.startsWith("/power-dock/")) return routePowerDock(req, res, urlPath);

  if (urlPath === "/health") {
    if (method !== "GET") return sendJson(res, 405, { ok: false, error: "Method not allowed" });
    return sendJson(res, 200, healthPayload());
  }

  if (urlPath === "/heartbeat") {
    if (method !== "POST") return sendJson(res, 405, { ok: false, error: "Method not allowed" });
    let body;
    try { body = await readJsonBody(req); } catch (e) { return sendJson(res, e.statusCode || 400, { ok: false, error: e.message }); }
    const clientId = typeof body.clientId === "string" && body.clientId.trim() ? body.clientId.trim() : null;
    if (!clientId) return sendJson(res, 400, { ok: false, error: "clientId required" });
    checkStale();
    if (!leases.has(clientId) && (stale || retiring)) {
      return sendJson(res, 409, { ...healthPayload(), ok: false, reason: stale ? "stale" : "retiring" });
    }
    leases.set(clientId, Date.now() + LEASE_TTL_MS);
    hadLease = true;
    clearGraceTimer();
    return sendJson(res, 200, healthPayload());
  }

  if (urlPath === "/release") {
    if (method !== "POST") return sendJson(res, 405, { ok: false, error: "Method not allowed" });
    let body;
    try { body = await readJsonBody(req); } catch (e) { return sendJson(res, e.statusCode || 400, { ok: false, error: e.message }); }
    if (body.instanceId && body.instanceId !== instanceId) {
      return sendJson(res, 409, { ok: false, error: "instanceId mismatch" });
    }
    const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
    if (clientId) leases.delete(clientId);
    const remaining = leases.size;
    sendJson(res, 200, { ok: true, leases: remaining, instanceId });
    if (remaining === 0 && (hadLease || retiring || stale)) scheduleGraceOrExit();
    return;
  }

  if (urlPath === "/shutdown") {
    if (method !== "POST") return sendJson(res, 405, { ok: false, error: "Method not allowed" });
    let body;
    try { body = await readJsonBody(req); } catch (e) { return sendJson(res, e.statusCode || 400, { ok: false, error: e.message }); }
    if (body.instanceId && body.instanceId !== instanceId) {
      return sendJson(res, 409, { ok: false, error: "instanceId mismatch" });
    }
    if (helper?.hasActiveCompanion()) return sendJson(res, 409, { ok: false, reason: "companion_active" });
    retiring = true;
    if (leases.size > 0) {
      return sendJson(res, 409, { ok: false, reason: "leases_active", leases: leases.size });
    }
    sendJson(res, 200, { ok: true });
    setTimeout(() => shutdownClean("shutdown requested"), 20).unref?.();
    return;
  }

  if (urlPath === "/context/probe") {
    if (method !== "POST") return sendJson(res, 405, { ok: false, error: "Method not allowed" });
    if (exiting) return sendJson(res, 503, { ok: false, error: "Server shutting down" });
    let body;
    try { body = await readJsonBody(req); } catch (e) { return sendJson(res, e.statusCode || 400, { ok: false, error: e.message }); }
    if (!Array.isArray(body.items) || body.items.length > MAX_PROBE_ITEMS) {
      return sendJson(res, 400, { ok: false, error: `items must be an array of at most ${MAX_PROBE_ITEMS}` });
    }
    try {
      const result = await enqueueProbe(body);
      return sendJson(res, 200, result);
    } catch (e) {
      return sendJson(res, e.statusCode || 500, { ok: false, error: String(e?.message || e) });
    }
  }

  return sendJson(res, 404, { ok: false, error: "Not found" });
}

async function main() {
  const locked = await acquireStartupLock();
  if (!locked) {
    log("could not acquire startup lock; exiting");
    process.exit(0);
  }

  try {
    const existing = readJsonSafe(discoveryPath);
    if (existing) {
      const h = await checkRemoteHealth(existing);
      if (h && h.ok && h.protocol === PROTOCOL && h.stale === false) {
        log(`existing healthy daemon pid=${existing.pid} port=${existing.port}; exiting`);
        releaseLock();
        process.exit(0);
      }
    }

    server = http.createServer((req, res) => {
      handleRequest(req, res).catch((err) => {
        log(`request error: ${String(err?.message || err)}`);
        try { sendJson(res, 500, { ok: false, error: "Internal error" }); } catch {}
      });
    });

    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    boundPort = server.address().port;

    writeAtomicJson(discoveryPath, {
      pid: process.pid,
      port: boundPort,
      token,
      protocol: PROTOCOL,
      startedAt,
      instanceId,
    });
    releaseLock();
    log(`listening on 127.0.0.1:${boundPort} pid=${process.pid}`);

    const sweepInterval = Math.min(5000, Math.max(50, Math.floor(LEASE_TTL_MS / 4)));
    sweepTimer = setInterval(sweepLeases, sweepInterval);
    sweepTimer.unref?.();

    process.on("SIGINT", () => shutdownClean("SIGINT"));
    process.on("SIGTERM", () => shutdownClean("SIGTERM"));
  } catch (err) {
    releaseLock();
    log(`fatal startup error: ${String(err?.message || err)}`);
    process.exit(1);
  }
}

main();
