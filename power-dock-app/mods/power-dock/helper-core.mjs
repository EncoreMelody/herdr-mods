import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { CAPABILITIES, PROTOCOL_VERSION, TIMEOUTS, isCompatibleHandshake } from "./protocol.js";
import { pruneTombstones } from "./draft-store.js";
import { recordDiagnostic } from "./diagnostics.js";

const io = { ...fs.promises, readTextFile: file => fs.promises.readFile(file, "utf8"),
  writeTextFile: (file, raw) => fs.promises.writeFile(file, raw, { mode: 0o600 }) };
const targets = ["tabs-dock.pd-sync", "kanban.pd-sync"];
const commands = ["placeTentative", "commitMove", "abortTentative", "prepareReturn",
  "commitReturn", "abortReturn", "selectPanel", "syncContext", "closeCompanion", "companionExited", "syncView", "syncShared"];
const roles = ["primary", "companion"];
const displays = ["auto", "portrait", "secondary"];
const ok = body => ({ status: 200, body: { ok: true, ...body } });
const error = (status, code) => ({ status, body: { ok: false, code } });
const empty = () => ({ commands: [], acks: [] });
const bootstrap = async opts => (await import("./profile.mjs")).bootstrapCompanionProfile(opts);

export function atomicJson(file, value) {
  const temp = file + "." + randomUUID() + ".tmp";
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
  try { fs.renameSync(temp, file); }
  finally { fs.rmSync(temp, { force: true }); }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function inside(root, file) {
  const rel = path.relative(root, file);
  return rel && rel !== ".." && !rel.startsWith(".." + path.sep) && !path.isAbsolute(rel);
}

// Resolve the nearest existing ancestor before accepting a new profile directory.
function profileDir(file) {
  if (typeof file !== "string" || !path.isAbsolute(file) || /^[\\/]{2}/.test(file)) return null;
  let parent = path.resolve(file);
  while (!fs.existsSync(parent)) {
    if (parent === path.dirname(parent)) return null;
    parent = path.dirname(parent);
  }
  const real = path.resolve(fs.realpathSync(parent), path.relative(parent, file));
  return [homedir(), tmpdir()].some(root => inside(fs.realpathSync(root), real)) ? real : null;
}

export function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (err) { return err.code !== "ESRCH"; }
}

export function createPowerDockHelper({
  dataDir, diagPath = path.join(dataDir, "diagnostics.helper.json"),
  bootstrapFn = bootstrap, sessionWriter = atomicJson, spawnFn = spawn, execFn = promisify(execFile),
  nowFn = Date.now, livenessIntervalMs = 1000, onCompanionExit, isAlive = alive,
  primaryHome, companionHome, host = "dedicated", port, token, helperInstanceId = randomUUID(),
}) {
  const headerName = host === "core" ? "X-PowerMods-Token" : "X-PowerDock-Token";
  const inbox = { primary: empty(), companion: empty() };
  const wakes = new Map();
  let current, starting, closing, disposed = false;
  const hasActiveCompanion = () => !!(current || starting);
  const protocolVersion = PROTOCOL_VERSION;
  const metadata = () => ({ host, helperInstanceId, protocolVersion,
    capabilities: current?.capabilities ?? CAPABILITIES, companionRunning: !!current?.pid,
    companionPid: current?.pid ?? null });

  async function windowAction(action, state, display = "auto") {
    const profile = action === "identify" ? state.primaryAppHome : state.companionHome;
    const args = ["-NoProfile", "-NonInteractive", "-File", path.join(import.meta.dirname, "win-window.ps1"),
      "-Action", action, "-ProfileDir", profile];
    if (action !== "identify") {
      args.push("-ExpectedPid", String(state.pid), "-TargetDisplay", display);
      if (state.primaryPid) args.push("-PrimaryPid", String(state.primaryPid));
      if (state.ticks) args.push("-ExpectedTicks", state.ticks);
    }
    const { stdout } = await execFn("pwsh", args, { windowsHide: true, timeout: action === "place" ? 10500 : 5000,
      env: { ...process.env, HERDR_APP_HOME: profile } });
    return JSON.parse(stdout);
  }

  function cli(state, role, name) {
    const profile = role === "primary" ? state.primaryAppHome : state.companionHome;
    return execFn(state.executablePath || "herdr-app", ["do", name], {
      env: { ...process.env, HERDR_APP_HOME: profile }, windowsHide: true, timeout: 4000,
    }).catch(() => false);
  }

  function wake(role, state) {
    if (wakes.has(role) || disposed) return;
    wakes.set(role, setTimeout(() => {
      wakes.delete(role);
      void cli(state, role, role === "primary" ? state.targetCommand : "power-dock.sync");
    }, 20));
  }

  function saveSession(state) {
    const { primaryAppHome, targetCommand, context, prefs } = state;
    return sessionWriter(state.sessionPath, { version: 1, host, port, token, headerName,
      helperInstanceId, primaryAppHome, targetCommand, protocolVersion, context, prefs, updatedAt: nowFn() });
  }

  function exited(state) {
    if (current !== state) return;
    current = null;
    clearInterval(state.timer);
    state.finishWait?.();
    clearTimeout(wakes.get("companion"));
    wakes.delete("companion");
    inbox.companion = empty();
    inbox.primary = empty();
    const id = randomUUID();
    inbox.primary.commands.push({ kind: "companionExited", id, reqId: id, ts: nowFn(),
      projectRev: state.context?.projectRev, payload: { reason: "exit" } });
    wake("primary", state);
    void pruneTombstones(io, state.draftsDir).finally(() => onCompanionExit?.());
  }

  async function closeWindow(state) {
    if (!state?.pid) return ok({ closed: true });
    const wait = new Promise(resolve => {
      const timer = setTimeout(resolve, TIMEOUTS.shutdownGraceMs);
      const poll = !state.child?.once && setInterval(() => {
        if (!isAlive(state.pid)) exited(state);
      }, 250);
      state.finishWait = () => { clearTimeout(timer); clearInterval(poll); resolve(); };
    });
    void cli(state, "companion", "window.close");
    await wait;
    state.finishWait();
    if (current !== state || disposed) return ok({ closed: current !== state });
    if (!state.ticks) return error(409, "PID_MISMATCH");
    const result = await windowAction("close", state);
    return result.ok ? ok({ closed: result.closed }) : error(409, "PID_MISMATCH");
  }

  function close() {
    closing ??= closeWindow(current).finally(() => { closing = null; });
    return closing;
  }

  async function launch(input) {
    const primary = await windowAction("identify", input);
    if (!primary.ok || !primary.pid || !primary.startTicks) return error(502, "LAUNCH_FAILED");
    // Windows exposes AF_UNIX sockets in directory listings even when stat fails.
    if (fs.existsSync(input.companionHome) && fs.readdirSync(input.companionHome).includes("herdr-app.sock")) {
      const existing = await windowAction("identify", { primaryAppHome: input.companionHome });
      if (existing.ok) return error(409, "CONFLICTING_TARGET");
    }
    const profile = await bootstrapFn(input);
    if (!profile.ok) return error(409, profile.code || "CONFLICTING_TARGET");
    if (!isCompatibleHandshake(profile.capabilities, input.capabilities, input.requiredPanelId).ok)
      return error(409, "INCOMPATIBLE_VERSION");
    const state = { ...input, ...profile, primaryPid: primary.pid, primaryStartTicks: primary.startTicks,
      executablePath: primary.executablePath || "herdr-app" };
    await pruneTombstones(io, state.draftsDir);
    await saveSession(state);
    if (disposed) return error(502, "LAUNCH_FAILED");
    // Herdr opens a window where it was the last time. The setting decides the first time and after it changes.
    const target = input.targetDisplay ?? "auto", marker = path.join(state.companionHome, "data", "power-dock", "display.json");
    const known = fs.existsSync(path.join(state.companionHome, "window.json")) && (readJson(marker)?.target ?? target) === target;
    const child = spawnFn(state.executablePath, [], { cwd: state.companionHome, stdio: "ignore",
      env: { ...process.env, HERDR_APP_HOME: state.companionHome, HERDR_APP_NO_UPDATE: "1" } });
    child.once?.("error", () => exited(state));
    if (!child.pid) return error(502, "LAUNCH_FAILED");
    current = state;
    inbox.primary = empty();
    state.child = child;
    state.pid = child.pid;
    child.once?.("exit", () => exited(state));
    state.timer = setInterval(() => {
      if (!child.once && !isAlive(state.pid)) exited(state);
      else if (!isAlive(primary.pid)) void close().catch(() => false);
    }, livenessIntervalMs);
    try {
      const placed = await windowAction("place", state, known ? "last" : target);
      if (current !== state) return error(502, "LAUNCH_FAILED");
      state.ticks = placed.startTicks;
      if (placed.ok && state.ticks) {
        state.placed = true;
        try { atomicJson(marker, { target }); } catch {} // the next start uses the saved place anyway
        return details(state);
      }
      return error(502, placed.code || "WINDOW_NOT_READY");
    } finally {
      if (current === state && !state.placed) void close().catch(() => false);
    }
  }

  function details(state) {
    return ok({ ...metadata(), primaryPid: state.primaryPid, primaryStartTicks: state.primaryStartTicks,
      executablePath: state.executablePath, companionStartTicks: state.ticks, placed: true });
  }

  async function ensure(body) {
    const primaryAppHome = profileDir(body.primaryAppHome);
    const companion = profileDir(body.companionHome);
    if (!primaryAppHome || !companion || primaryAppHome === companion ||
        inside(primaryAppHome, companion) || inside(companion, primaryAppHome) ||
        (primaryHome && primaryAppHome !== profileDir(primaryHome)) ||
        (companionHome && companion !== profileDir(companionHome))) return error(400, "INVALID_PATH");
    if (!targets.includes(body.targetCommand) || !displays.includes(body.targetDisplay ?? "auto"))
      return error(400, "INVALID_PATH");
    if (!isCompatibleHandshake(CAPABILITIES, body.capabilities, body.requiredPanelId).ok)
      return error(409, "INCOMPATIBLE_VERSION");
    const active = starting?.input || current;
    if (closing || (active && (active.primaryAppHome !== primaryAppHome || active.companionHome !== companion)))
      return error(409, "CONFLICTING_TARGET");
    if (!active) {
      const input = { ...body, primaryAppHome, companionHome: companion };
      starting = { input, promise: launch(input).finally(() => { starting = null; }) };
      return starting.promise;
    }
    if (starting) {
      const result = await starting.promise;
      if (!result.body.ok || !current) return result;
    } else {
      const state = current;
      const owner = await windowAction("identify", state);
      if (current !== state || owner.pid !== state.primaryPid || owner.startTicks !== state.primaryStartTicks) {
        if (current === state && owner.ok) void close().catch(() => false);
        return error(409, "PID_MISMATCH");
      }
    }
    if (!isCompatibleHandshake(current.capabilities, body.capabilities, body.requiredPanelId).ok)
      return error(409, "INCOMPATIBLE_VERSION");
    return current.placed ? details(current) : error(502, "WINDOW_NOT_READY");
  }

  async function route({ method, url, body = {} }) {
    const [endpoint, query] = url.split("?");
    const name = endpoint.slice("/power-dock/".length);
    if (method === "GET" && name === "health") {
      const pendingCount = roles.reduce((n, r) => n + inbox[r].commands.length + inbox[r].acks.length, 0);
      return ok({ ...metadata(), pendingCount, helperStale: false });
    }
    if (method === "GET" && name === "inbox") {
      const role = new URLSearchParams(query).get("role");
      if (!roles.includes(role)) return error(400, "INVALID_PATH");
      const messages = inbox[role];
      inbox[role] = empty();
      return ok({ ...metadata(), ...messages, context: current?.context ?? null });
    }
    if (method !== "POST" || !body || disposed) return error(400, "INVALID_PATH");
    if (name === "ensure") return ensure(body);
    if (name === "close-companion") {
      if (starting) await starting.promise;
      return close();
    }
    const state = current;
    if (!state) return error(409, "COMPANION_NOT_RUNNING");
    if (name === "window") {
      if (!["place", "raise", "close"].includes(body.action) || !state.ticks ||
          !displays.includes(body.targetDisplay ?? "auto")) return error(400, "INVALID_PATH");
      const result = await windowAction(body.action, state, body.targetDisplay);
      return result.ok ? ok({ action: body.action, result }) :
        error(result.code === "PID_MISMATCH" ? 409 : 502, result.code || "WINDOW_NOT_READY");
    }
    if (name === "context") {
      if (!targets.includes(body.targetCommand) || !Number.isSafeInteger(body.context?.projectRev))
        return error(400, "INVALID_PATH");
      if (body.context.projectRev >= state.context.projectRev) {
        state.context = body.context;
        state.targetCommand = body.targetCommand;
        await saveSession(state);
        const id = randomUUID();
        inbox.companion.commands = inbox.companion.commands.filter(c => c.kind !== "syncContext");
        inbox.companion.commands.push({ kind: "syncContext", reqId: id, id, projectRev: state.context.projectRev,
          ts: nowFn(), payload: state.context });
        wake("companion", state);
      }
      return ok({ projectRev: state.context.projectRev });
    }
    const { to, command, ack } = body;
    if (!roles.includes(to)) return error(400, "INVALID_PATH");
    if (inbox[to].commands.length + inbox[to].acks.length >= 64) return error(429, "CAPACITY_EXCEEDED");
    if (name === "command" && command?.id && command.reqId && commands.includes(command.kind)) {
      inbox[to].commands.push(command);
      wake(to, state);
      return ok({ queued: true, id: command.id });
    }
    if (name === "ack" && ack?.reqId && ["ready", "flushAck", "returnReady", "error"].includes(ack.kind)) {
      inbox[to].acks.push(ack);
      wake(to, state);
      return ok({ queued: true, reqId: ack.reqId });
    }
    return error(400, "INVALID_PATH");
  }

  function diagStep(req) {
    const name = String(req.url || "").split("?")[0].split("/").pop();
    if (name === "close-companion") return "close";
    if (name === "window") return req.body?.action === "close" ? "close" : "place";
    if (name === "context" || name === "inbox") return "context";
    if (name === "ack") return "ready";
    if (name === "command") {
      const k = req.body?.command?.kind;
      if (k === "commitMove" || k === "commitReturn") return "commit";
      if (k === "abortTentative" || k === "abortReturn") return "abort";
      if (k === "prepareReturn") return "return";
      return k === "closeCompanion" ? "close" : "place";
    }
    return "ensure";
  }

  async function handleRequest(req) {
    const start = nowFn();
    const result = await route(req).catch(() => error(502, "LAUNCH_FAILED"));
    if (!result.body.ok || req.url.endsWith("/ensure")) {
      await recordDiagnostic({ io, filePath: diagPath, source: "helper",
        rawEvent: { step: diagStep(req), role: "helper", elapsedMs: nowFn() - start,
          panel: req.body?.requiredPanelId, outcome: result.body.ok ? "ok" : "error", code: result.body.code } });
    }
    return result;
  }

  function dispose() {
    disposed = true;
    clearInterval(current?.timer);
    current?.finishWait?.();
    for (const timer of wakes.values()) clearTimeout(timer);
    current = null;
  }

  return { handleRequest, hasActiveCompanion, dispose };
}
