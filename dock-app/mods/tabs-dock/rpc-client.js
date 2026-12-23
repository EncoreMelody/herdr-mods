import { TIMEOUTS, PROTOCOL_VERSION } from "./protocol.js";

const LAUNCHER_SCRIPT = [
  'const { spawn } = require("node:child_process");',
  'if (parseInt(process.versions.node) < 22) process.exit(2);',
  'const child = spawn(process.execPath, process.argv.slice(1), {detached:true,stdio:"ignore",windowsHide:true});',
  'child.unref();',
].join("\n");

export function createRpcClient({
  primaryAppHome, companionHome, getHelperHost, execFn, fetchFn, scheduleFn, readTextFile,
  coreEnabled = () => true, sessionPath,
}) {
  const primary = String(primaryAppHome).replace(/[\\/]+$/, "");
  const directory = primary + "/data/power-dock";
  const discovery = host => sessionPath || (host === "core" ?
    primary + "/data/powermods-core/daemon.json" : directory + "/helper.json");
  const pending = new Set();
  let pump, disposed = false;

  async function readJson(file) {
    try { return JSON.parse(await readTextFile(file)); }
    catch { return null; }
  }

  function tick() {
    pump = null;
    const now = Date.now();
    for (const job of pending) {
      if (job.deadline <= now) job.finish({ ok: false, code: "TIMEOUT" });
    }
    if (pending.size) pump = scheduleFn(25, tick);
  }

  function withDeadline(fn, timeoutMs) {
    if (disposed) return Promise.resolve({ ok: false, code: "TIMEOUT" });
    return new Promise(resolve => {
      const job = { deadline: Date.now() + timeoutMs, finish(value) {
        if (!pending.delete(job)) return;
        if (!pending.size) { pump?.cancel(); pump = null; }
        resolve(value);
      } };
      pending.add(job);
      if (!pump) pump = scheduleFn(25, tick);
      Promise.resolve().then(fn).then(job.finish, () => job.finish({ ok: false, code: "UNREACHABLE" }));
    });
  }

  async function connection(host) {
    const data = await readJson(discovery(host));
    if (!Number.isInteger(data?.port) || data.port < 1 || data.port > 65535 || !data.token) return null;
    return { host, baseUrl: "http://127.0.0.1:" + data.port, token: data.token,
      headerName: host === "core" ? "X-PowerMods-Token" : "X-PowerDock-Token" };
  }

  async function request(options, retry = true) {
    const { baseUrl, headerName, token, path, method = "GET", timeoutMs = TIMEOUTS.rpcMs, body } = options;
    const response = await withDeadline(async () => {
      const headers = { [headerName]: token };
      const init = { method, headers };
      if (body != null) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      const res = await fetchFn(baseUrl + path, init);
      let json;
      try { json = await res.json(); } catch { json = { ok: false, code: "CORRUPT_JSON" }; }
      return { ...json, ok: !!(res.ok && json?.ok), status: res.status };
    }, timeoutMs);
    if (retry && !disposed && (response.status === 401 || response.code === "UNREACHABLE")) {
      const fresh = await connection(options.host || (headerName === "X-PowerMods-Token" ? "core" : "dedicated"));
      if (fresh) return request({ ...options, ...fresh }, false);
    }
    return response;
  }

  async function probe(host) {
    const conn = await connection(host);
    if (!conn) return null;
    const health = await request({ ...conn, path: "/power-dock/health", timeoutMs: 500 });
    if (!health.ok || health.protocolVersion !== PROTOCOL_VERSION ||
        (health.helperStale && !health.companionRunning)) return null;
    return { ...conn, helperInstanceId: health.helperInstanceId, companionRunning: health.companionRunning };
  }

  async function ensureDedicatedHelper() {
    const running = await probe("dedicated");
    if (running || disposed) return running;
    const end = Date.now() + TIMEOUTS.rpcMs;
    const result = await execFn("node", ["-e", LAUNCHER_SCRIPT, primary + "/mods/power-dock/helper-server.mjs",
      "--data-dir", directory, "--primary-home", primary, "--companion-home", companionHome],
      { timeout: TIMEOUTS.rpcMs });
    if (result.code !== 0) return null;
    while (!disposed && Date.now() < end) {
      const conn = await probe("dedicated");
      if (conn) return conn;
      await new Promise(resolve => scheduleFn(50, resolve));
    }
    return null;
  }

  async function resolveHost(pinned) {
    if (pinned) return probe(pinned);
    if (getHelperHost?.() !== "dedicated" && coreEnabled()) {
      const core = await probe("core");
      if (core) return core;
    }
    return ensureDedicatedHelper();
  }

  function dispose() {
    disposed = true;
    for (const job of pending) job.finish({ ok: false, code: "TIMEOUT" });
  }
  return { request, resolveHost, ensureDedicatedHelper, readJson, dispose };
}
