import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { createControllerState } from "../mods/power-dock/state-machine.js";

const root = path.resolve(import.meta.dirname, "../..");
const report = path.join(os.tmpdir(), "power-dock-benchmark.md");
const home = path.join(os.homedir(), ".config/herdr-app");
const cli = (bin, args, options = {}) => execFileSync(bin, args, {
  windowsHide: true, encoding: "utf8", timeout: 15000, ...options,
}).trim();
const ps = script => cli("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script]);
const read = file => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return null; } // A profile can be swapping a file during a sample.
};
const put = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
const alive = pid => {
  try { if (pid) { process.kill(pid, 0); return true; } }
  catch { return false; }
  return false;
};
async function until(label, check, timeout = 16000) {
  const end = Date.now() + timeout;
  do {
    const result = await check();
    if (result) return result;
    await sleep(80);
  } while (Date.now() < end);
  throw new RangeError("Timeout waiting for " + label);
}

function fixture(dir) {
  fs.mkdirSync(dir);
  const git = args => cli("git", args, { cwd: dir, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "NUL" } });
  git(["init", "-q"]);
  for (let n = 0; n < 50; n++) fs.writeFileSync(path.join(dir, n + ".md"), "PowerDock fixture\n");
  git(["add", "."]);
  git(["-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "Fixture"]);
  return dir;
}

// Add counters to disposable copies only. Count entry to refresh, panel timers,
// live WatchTracker handles and finished project loads, independently by profile.
function instrument(dir, id) {
  const edit = (file, transforms) => {
    const target = path.join(dir, file);
    let source = fs.readFileSync(target, "utf8");
    for (const [pattern, replace] of transforms) {
      const changed = source.replace(pattern, replace);
      if (changed === source) throw new TypeError("Instrumentation mismatch in " + id + "/" + file);
      source = changed;
    }
    fs.writeFileSync(target, source);
  };
  edit("panel-bridge.js", [
    [/^/, 'import {shared as metricGet,setShared as metricSet} from "herdr";\n' +
      'export function metric(key,delta=1){ const name="pdBench.' + id + '."+key; metricSet(name,(metricGet(name)||0)+delta); }\n'],
    ["this.handles.clear();", 'metric("handles",-this.handles.size); this.handles.clear();'],
    ["this.handles.add(handle);", 'this.handles.add(handle); metric("handles");'],
    ["this.handles.delete(handle);", 'if(this.handles.delete(handle)) metric("handles",-1);'],
    ["const mode = sharedGet", 'if(ok && metricGet("pdBench.loaded.' + id + '")!==projectRev)metricSet("pdBench.loaded.' + id + '",projectRev); const mode = sharedGet'],
  ]);
  const source = id === "changes" ? "history.js" : "main.js";
  edit(source, [
    [/^/, 'import {metric} from "./panel-bridge.js";\n'],
    [/\n  refresh\(cx, [^\n]+\) \{/, '$& metric("refresh");'],
    [/cx\.timer\.every\(\w+, \(?cx\)? => \{/g, '$& metric("ticks");'],
  ]);
}

function seed(base, host) {
  const primary = path.join(base, "p"), guest = path.join(base, "herdr-power-dock");
  const repos = ["a", "b"].map(id => fixture(path.join(base, id)));
  for (const dir of ["mods", "dock", "layouts", "data/power-dock", "data/powermods-core"])
    fs.mkdirSync(path.join(primary, dir), { recursive: true });
  const panels = { "files-md": "files", "spec-board": "specs", "git-client": "changes" };
  for (const mod of ["power-dock", "tabs-dock", ...Object.keys(panels)]) {
    const src = path.join(home, "mods", mod), dest = path.join(base, mod);
    fs.cpSync(src, dest, { recursive: true, filter: name => !/gpui-kit\.d\.ts|jsconfig\.json/.test(name) });
    if (panels[mod]) instrument(dest, panels[mod]);
    fs.symlinkSync(dest, path.join(primary, "mods", mod), "junction");
  }
  const layout = fs.readFileSync(path.join(root, "dock-app/layouts/main-dock.json"), "utf8");
  fs.writeFileSync(path.join(primary, "layouts/main-dock.json"), layout.replaceAll('"agent-cards"', '"agents"'));
  put(path.join(primary, "dock/panels.json"), { panels: [
    { id: "specs", mod: "spec-board", label: "Specs", icon: "mods/tabs-dock/git.svg" },
  ] });
  put(path.join(primary, "shared.json"), { layout: "main-dock", "agent-cards.enabled": false,
    "frame.welcomed": "finished", "power-dock.helperHost": host === "dedicated" ? host : "auto",
    "power-dock.routing": { ...createControllerState(), firstMoveSeen: true } });
  const env = { ...process.env, HERDR_APP_HOME: primary, HERDR_APP_NO_UPDATE: "1", POWERMODS_STARTUP_TTL_MS: "900000" };
  const app = (...args) => cli("herdr-app", args, { env });
  const run = (...args) => JSON.parse(app("do", ...args));
  return { base, primary, guest, repos, env, app, run };
}

function metrics(dir) {
  const data = read(path.join(dir, "shared.json")) || {};
  return Object.fromEntries(Object.entries(data).filter(([key]) => key.startsWith("pdBench.")));
}

function snapshot(pids) {
  return JSON.parse(ps(`
$ids=@(${pids.join(",")})
$gpu=$null
try {$gpu=(Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage' -ErrorAction Stop).CounterSamples} catch {$gpu=$null}
$rows=foreach($id in $ids){
 $p=Get-CimInstance Win32_Process -Filter "ProcessId=$id"
 if(!$p){throw "Missing process $id"}
 $usage=if($gpu){($gpu|Where-Object InstanceName -like "pid_${"$"}($id)_*"|Measure-Object CookedValue -Sum).Sum}
 [pscustomobject]@{pid=$id;cpu=([double]$p.UserModeTime+[double]$p.KernelModeTime)/1e7;private=[long]$p.PrivatePageCount;ws=[long]$p.WorkingSetSize;handles=$p.HandleCount;gpu=$usage}
}
ConvertTo-Json -Compress -InputObject @($rows)`));
}

async function idle(ctx, pids, settleMs = 5500) {
  console.log(ctx.name, "settling");
  await sleep(settleMs);
  const before = snapshot(pids);
  const counters = () => [metrics(ctx.primary), metrics(ctx.guest)];
  const guestState = () => {
    const data = read(path.join(ctx.guest, "shared.json")) || {};
    return { visible: data["power-dock.visiblePanels"] ?? null, tree: data["power-dock.tree"]?.tree ?? null };
  };
  const start = counters(), startGuest = guestState(), now = performance.now();
  console.log(ctx.name, "idle sample", pids);
  const script = `
$ErrorActionPreference='Stop'
try {
 Register-CimIndicationEvent -Query "SELECT * FROM Win32_ProcessStartTrace" -SourceIdentifier launches |Out-Null
 Start-Sleep -Seconds 60
 $ids=@(${pids.join(",")})
 $starts=foreach($e in Get-Event -SourceIdentifier launches -ErrorAction SilentlyContinue){
  $proc=$e.SourceEventArgs.NewEvent
  if($ids -contains $proc.ParentProcessID){$ids+=$proc.ProcessID;"$($proc.ParentProcessID)/$($proc.ProcessName)"}
 }
 ConvertTo-Json -Compress -InputObject @($starts)
} catch {Write-Output 'null'}`;
  const events = await new Promise(resolve => {
    const child = spawn("pwsh", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
    let result = "";
    child.stdout.on("data", chunk => { result += chunk; });
    child.on("exit", () => resolve(JSON.parse(result || "null")));
  });
  await sleep(Math.max(0, 60000 - (performance.now() - now)));
  const finish = counters(), finishGuest = guestState(), after = snapshot(pids);
  const delta = finish.map((row, i) => Object.fromEntries(Object.entries(row)
    .filter(([k]) => /ticks|refresh/.test(k)).map(([k, v]) => [k, v - (start[i][k] || 0)])));
  return { before, after, seconds: (performance.now() - now) / 1000, start, finish, delta,
    guestVisible: { start: startGuest.visible, finish: finishGuest.visible },
    guestTree: { start: startGuest.tree, finish: finishGuest.tree }, events };
}

async function status(ctx) {
  const file = path.join(ctx.primary, "data/power-dock/status.json");
  const last = read(file)?.ts;
  ctx.run("tabs-dock.pd-status");
  return until("new status", () => {
    const state = read(file);
    return state?.ts && state.ts !== last && state;
  }, 3500);
}

async function move(ctx, panel, returning = false) {
  const start = performance.now(), expected = returning ? "local" : "in-companion";
  const reply = ctx.run("tabs-dock.pd-" + (returning ? "return:" + panel : "move:" + panel + ":tab"));
  if (!reply.ok) throw new TypeError("Bar rejected command");
  const s = await until(panel + " " + expected, async () => {
    const s = await status(ctx), p = s.panels[panel];
    if (p.error && !p.reqId) throw new TypeError(panel + " " + p.error);
    return p.state === expected && s;
  }, 24000);
  if (s.activeHost !== ctx.host) throw new TypeError("Unexpected host " + s.activeHost);
  const elapsed = performance.now() - start;
  console.log(ctx.name, panel, expected, Math.round(elapsed));
  return elapsed;
}

async function start(ctx) {
  const { primary, env, app, run } = ctx;
  if (ctx.host === "core") {
    ctx.core = spawn(process.execPath, [path.join(home, "mods/powermods-core/daemon-server.mjs"),
      path.join(primary, "data/powermods-core")], { env, windowsHide: true, stdio: "ignore" });
  }
  ctx.main = spawn("herdr-app", [], { cwd: primary, env, windowsHide: true, stdio: "ignore" });
  await until("primary socket", () => fs.readdirSync(primary).includes("herdr-app.sock"));
  await sleep(3000);
  for (const repo of ctx.repos) {
    const tab = run("space.new", "--folder", repo, "--name", "PowerDock benchmark");
    if (!tab.terminal) throw new TypeError("No fixture terminal");
    ctx.terminals.push(tab.terminal);
  }
  await sleep(2400);
  ctx.draw = () => app("shot", path.join(ctx.base, "frame.png"));
  ctx.draw();
  await until("fixture context", async () => (await status(ctx)).context?.canonicalCwd === ctx.repos[1].replaceAll("\\", "/").toLowerCase());
  if (fs.existsSync(path.join(primary, "data/power-dock/helper.json"))) throw new TypeError("Dedicated helper before use");
}

async function health(ctx) {
  const core = ctx.host === "core";
  const session = read(path.join(ctx.primary, core ? "data/powermods-core/daemon.json" : "data/power-dock/helper.json"));
  if (!session) return null;
  ctx.helper = session.pid;
  const headers = { [core ? "X-PowerMods-Token" : "X-PowerDock-Token"]: session.token };
  const res = await fetch("http://127.0.0.1:" + session.port + "/power-dock/health", { headers, signal: AbortSignal.timeout(2000) });
  return res.json();
}

async function switchProject(ctx, index) {
  const rev = (await status(ctx)).context.projectRev;
  const start = performance.now();
  ctx.run("pane.focus", "--terminal", ctx.terminals[index]);
  ctx.draw();
  await until("project load", async () => {
    const loaded = metrics(ctx.guest)["pdBench.loaded.files"];
    if (loaded > rev) return true;
    if (performance.now() - start > 1000) ctx.draw();
    return false;
  }, 9000);
  return performance.now() - start;
}

async function stop(ctx, row) {
  if (ctx.main && alive(ctx.main.pid)) {
    ctx.run("window.close");
    await until("primary exit", () => !alive(ctx.main.pid), 8000);
  }
  if (ctx.host !== "baseline") {
    const h = await health(ctx).catch(() => null);
    ctx.child ||= h?.companionPid;
    await until("companion exit", () => !alive(ctx.child), 10000);
    if (ctx.host === "dedicated") await until("helper exit", () => !alive(ctx.helper), 18000);
  }
  row.orphans = [ctx.main?.pid, ctx.child, ctx.host !== "core" && ctx.helper].filter(alive);
}

async function cleanup(ctx) {
  for (const terminal of ctx.terminals) {
    const found = JSON.parse(cli("hc", ["ls"])).terminals.find(t => t.address === terminal);
    if (!found || !ctx.repos.some(repo => path.resolve(found.cwd) === repo)) continue;
    if (found.state === "live") cli("hc", ["kill", terminal]);
    cli("hc", ["rm", terminal]);
  }
  if (ctx.core && alive(ctx.core.pid)) {
    ctx.core.kill();
    await until("Core fixture exit", () => !alive(ctx.core.pid));
  }
  const absolute = path.resolve(ctx.base);
  if (path.dirname(absolute) !== path.resolve(os.tmpdir()) || !/^pd-b-[\w-]{6}$/.test(path.basename(absolute)) ||
      fs.lstatSync(absolute).isSymbolicLink()) throw new TypeError("Unexpected fixture directory");
  for (const profile of ["p", "herdr-power-dock"]) {
    const mods = path.join(absolute, profile, "mods");
    if (!fs.existsSync(mods)) continue;
    for (const entry of fs.readdirSync(mods, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) fs.unlinkSync(path.join(mods, entry.name));
    }
  }
  fs.rmSync(absolute, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 });
}

async function lane(host) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "pd-b-"));
  const ctx = { base, host, name: host, terminals: [] };
  const row = { host, warm: [], returns: [], switches: [] };
  rows.push(row);
  console.log(host, base);
  try {
    Object.assign(ctx, seed(base, host));
    await start(ctx);
    const pids = [ctx.main.pid];
    if (host === "baseline") row.primary = await idle(ctx, pids);
    else {
      row.cold = await move(ctx, "files");
      ctx.child = (await health(ctx)).companionPid;
      pids.push(ctx.child, ctx.helper);
      if (!pids.every(alive)) throw new TypeError("Missing benchmark process");
      row.files = await idle(ctx, pids);
      for (const index of [0, 1, 0, 1]) row.switches.push(await switchProject(ctx, index));
      row.warm.push(await move(ctx, "changes"));
      row.warm.push(await move(ctx, "specs"));
      row.all = await idle(ctx, pids, 16000);
      row.initial = snapshot(pids);
      row.watchStart = [metrics(ctx.primary), metrics(ctx.guest)];
      for (let i = 0; i < 20; i++) {
        row.returns.push(await move(ctx, "specs", true));
        ctx.draw();
        row.warm.push(await move(ctx, "specs"));
        if ((i + 1) % 5 === 0) (row.cycles ||= []).push(snapshot(pids));
      }
      await sleep(2500);
      row.final = snapshot(pids);
      row.watchEnd = [metrics(ctx.primary), metrics(ctx.guest)];
    }
  } catch (err) {
    row.error = err.message.split("\n")[0];
    console.error(host, row.error);
    process.exitCode = 1;
  } finally {
    try { if (ctx.primary) await stop(ctx, row); }
    catch (err) { row.shutdownError = err.message; process.exitCode = 1; }
    await cleanup(ctx);
    row.cleaned = !fs.existsSync(base);
    save();
  }
}

const rows = [];
const hardware = ps('(Get-CimInstance Win32_Processor | Select-Object -First 1).Name; [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory/1GB,1)').split(/\r?\n/);
const version = cli("herdr-app", ["--version"]);
const stats = samples => {
  const sorted = [...samples].sort((a,b) => a-b);
  const at = q => Math.round(sorted[Math.ceil(q * sorted.length)-1]);
  return samples.length ? [samples.length, at(.5), at(.95)].join(" / ") : "unmeasured";
};

const mb = bytes => (bytes / (1024 * 1024)).toFixed(1) + " MB";
const pctVal = (samples, q) => {
  if (!samples?.length) return null;
  const sorted = [...samples].sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(q * sorted.length) - 1]);
};
const sumField = (sample, key, which) => sample[which].reduce((acc, p, i) =>
  acc + (key === "cpu" ? p.cpu - sample.before[i].cpu : p[key]), 0);
const metricVal = (pair, i, key) => pair?.[i]?.[key] ?? 0;

function save() {
  const lines = ["# PowerDock Windows comparison", "", new Date().toISOString() + " · Windows " + os.release() +
    " · " + hardware.join(" · ") + " GiB · " + version + " · Node " + process.version, "",
    "Each lane used two temporary local Git repositories with 50 tracked files and 900 bytes of content each. Herdr ran main-dock with the built-in Agents panel and two idle PowerShell terminals. The guest used the normal display preference. No Files spike was installed.", "",
    "CPU is the change in kernel and user seconds. Memory columns show end-of-sample bytes. Process order is primary, companion, then helper. Idle measurements include snapshot overhead. GPU values are unavailable when the Windows dedicated usage counter returned no matching instance. The timer column counts instrumented panel callbacks, excluding OS scheduler wakeups.", "",
    "## 60-second settled idle sample", "",
    "| Host | Case | PID | Seconds | CPU (s) | Private | Working set | GPU | Handles |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|"];
  for (const row of rows) for (const key of ["primary", "files", "all"]) {
    const sample = row[key];
    if (!sample) continue;
    sample.after.forEach((p, i) => lines.push("| " + [row.host, key, p.pid, sample.seconds.toFixed(2),
      (p.cpu - sample.before[i].cpu).toFixed(4), p.private, p.ws, p.gpu ?? "unavailable", p.handles].join(" | ") + " |"));
  }

  const base = rows.find(r => r.host === "baseline")?.primary;
  const core = rows.find(r => r.host === "core");
  const ded = rows.find(r => r.host === "dedicated");
  if (base && (core?.all || ded?.all)) {
    lines.push("", "### Core vs Dedicated deltas (all 3 panels vs primary-only baseline)", "",
      "| Host | Case | Total CPU (s) | CPU Δ vs baseline (s) | Total Private | Private Δ vs baseline | Helper Private | Total WS |",
      "|---|---|---:|---:|---:|---:|---:|---:|");
    const baseCpu = sumField(base, "cpu", "after");
    const basePriv = sumField(base, "private", "after");
    for (const [host, r] of [["core", core], ["dedicated", ded]]) for (const key of ["files", "all"]) {
      const s = r?.[key];
      if (!s) continue;
      const totCpu = sumField(s, "cpu", "after");
      const totPriv = sumField(s, "private", "after");
      const totWs = sumField(s, "ws", "after");
      const helperPriv = s.after[2]?.private ?? 0;
      lines.push("| " + [host, key, totCpu.toFixed(4), (totCpu - baseCpu).toFixed(4),
        mb(totPriv), mb(totPriv - basePriv), mb(helperPriv), mb(totWs)].join(" | ") + " |");
    }
    if (core?.all && ded?.all) {
      const cPriv = sumField(core.all, "private", "after");
      const dPriv = sumField(ded.all, "private", "after");
      const cHelp = core.all.after[2]?.private ?? 0;
      const dHelp = ded.all.after[2]?.private ?? 0;
      lines.push("", `- Core vs Dedicated total private memory (all 3 panels): **${mb(cPriv - dPriv)}** (Core helper ${mb(cHelp)} vs Dedicated helper ${mb(dHelp)}). Note: Core daemon runs anyway when \`powermods-core.daemon\` is enabled; the dedicated helper is an extra Node process only while the companion is open.`);
    }
  }

  lines.push("", "### Idle zero-work check (inactive/moved copies vs active visible panel)", "",
    "| Host | Case | Inactive primary refreshes | Hidden companion refreshes | Active companion refreshes | Child launches |",
    "|---|---|---:|---:|---:|---|");
  for (const r of [core, ded].filter(Boolean)) for (const key of ["files", "all"]) {
    const s = r[key];
    if (!s) continue;
    const pDelta = s.delta?.[0] || {};
    const gDelta = s.delta?.[1] || {};
    const primaryRefreshes = Object.entries(pDelta).filter(([k]) => k.endsWith(".refresh")).reduce((a, [, v]) => a + v, 0);
    const activeSet = key === "files" ? ["files"] : ["specs"];
    const hiddenCompanion = Object.entries(gDelta)
      .filter(([k]) => k.endsWith(".refresh") && !activeSet.some(id => k.includes("." + id + ".")))
      .reduce((a, [, v]) => a + v, 0);
    const activeCompanion = Object.entries(gDelta)
      .filter(([k]) => k.endsWith(".refresh") && activeSet.some(id => k.includes("." + id + ".")))
      .reduce((a, [, v]) => a + v, 0);
    const launches = s.events === null ? "unavailable (Win32_ProcessStartTrace)" : String(s.events.length);
    lines.push("| " + [r.host, key, primaryRefreshes, hiddenCompanion, activeCompanion, launches].join(" | ") + " |");
  }

  lines.push("", "## 20-cycle memory and watch/handle delta", "",
    "| Host | Initial total Private | Final total Private | Private Δ | Initial total Handles | Final total Handles | Handle Δ | Watch handle Δ (files / specs / changes) |",
    "|---|---:|---:|---:|---:|---:|---:|---|");
  for (const r of [core, ded].filter(Boolean)) {
    if (!r.initial || !r.final || !r.watchStart || !r.watchEnd) {
      lines.push(`| ${r.host} | incomplete | incomplete | — | — | — | — | — |`);
      continue;
    }
    const iPriv = r.initial.reduce((a, p) => a + p.private, 0);
    const fPriv = r.final.reduce((a, p) => a + p.private, 0);
    const iH = r.initial.reduce((a, p) => a + p.handles, 0);
    const fH = r.final.reduce((a, p) => a + p.handles, 0);
    const wDelta = ["files", "specs", "changes"].map(id => {
      const k = "pdBench." + id + ".handles";
      const s = metricVal(r.watchStart, 0, k) + metricVal(r.watchStart, 1, k);
      const e = metricVal(r.watchEnd, 0, k) + metricVal(r.watchEnd, 1, k);
      return `${id}:${e - s}`;
    }).join(" / ");
    lines.push("| " + [r.host, mb(iPriv), mb(fPriv), mb(fPriv - iPriv), iH, fH, fH - iH, wDelta].join(" | ") + " |");
  }

  lines.push("", "## Latencies and cleanup", "",
    "Samples / median / p95 in milliseconds, including CLI and polling. Project switch ends on a Files load at the new revision. The warm set includes the Git and Specs moves and subsequent Specs cycles.", "");
  for (const row of rows) {
    lines.push("- **" + row.host + "** — cold " + stats(row.cold ? [row.cold] : []) +
      ", warm " + stats(row.warm) + ", return " + stats(row.returns) + ", switch " + stats(row.switches) +
      ". Orphans " + (row.orphans?.length ?? "unverified") + ". Fixture removed " + row.cleaned + ".");
    if (row.error || row.shutdownError) lines.push("  - Incomplete. " + [row.error, row.shutdownError].filter(Boolean).join(". "));
  }

  const allCold = [core?.cold, ded?.cold].filter(Number.isFinite);
  const allWarm = [...(core?.warm || []), ...(ded?.warm || [])];
  const allRet = [...(core?.returns || []), ...(ded?.returns || [])];
  const allSw = [...(core?.switches || []), ...(ded?.switches || [])];
  const rec = (val, floor, mult = 1.25) => val == null ? `${floor} ms (unmeasured)` : `${Math.max(floor, Math.ceil((val * mult) / 100) * 100)} ms`;
  lines.push("", "## Calibrated NFR-03 ceiling recommendations (pending HIL 3 sign-off)", "",
    "Hard limits retained unchanged: `0` orphan PowerDock-only processes before first use and after shutdown, `0` leaked watches after 20 cycles, and `0` idle refreshes/scans on moved sources and hidden companion tabs.", "",
    "| Metric | Provisional target | Measured (max / p95) | Recommended ceiling | Status vs provisional |",
    "|---|---:|---:|---:|---|",
    `| Cold companion launch | 5000 ms | ${allCold.length ? pctVal(allCold, 0.95) + " ms" : "unmeasured"} | ${rec(pctVal(allCold, 0.95), 5000)} | ${allCold.length && pctVal(allCold, 0.95) > 5000 ? "Exceeded — calibrate (includes pwsh startup + Win32 handle wait + CLI polling)" : "Within provisional"} |`,
    `| Warm move | 1000 ms | ${allWarm.length ? pctVal(allWarm, 0.95) + " ms" : "unmeasured"} | ${rec(pctVal(allWarm, 0.95), 1000)} | ${allWarm.length && pctVal(allWarm, 0.95) > 1000 ? "Exceeded — calibrate (includes helper identify pwsh + panel load + CLI polling)" : "Within provisional"} |`,
    `| Return to primary | — | ${allRet.length ? pctVal(allRet, 0.95) + " ms" : "unmeasured"} | ${rec(pctVal(allRet, 0.95), 1000)} | Baseline measurement |`,
    `| Project switch | 500 ms | ${allSw.length ? pctVal(allSw, 0.95) + " ms" : "unmeasured"} | ${rec(pctVal(allSw, 0.95), 500)} | ${allSw.length && pctVal(allSw, 0.95) > 500 ? "Exceeded — calibrate (includes 80 ms coalesce + CLI status polling)" : "Within provisional"} |`,
    `| Dedicated helper idle private | 50 MB | ${ded?.all ? mb(ded.all.after[2]?.private ?? 0) : "unmeasured"} | ${ded?.all ? Math.max(50, Math.ceil(((ded.all.after[2]?.private ?? 0) / (1024 * 1024)) * 1.25 / 5) * 5) + " MB" : "50 MB"} | ${ded?.all && (ded.all.after[2]?.private ?? 0) > 50 * 1024 * 1024 ? "Exceeded — Node 26 baseline RSS" : "Within provisional"} |`,
    `| Core helper incremental idle private | 10 MB | see Core vs Dedicated table | 10 MB (if Core already running) / 75 MB standalone | Depends on whether Core daemon is enabled |`,
    `| Idle CPU delta (60 s, moved/inactive) | 0.1 s | see 60 s idle table | Calibrate with owner at HIL 3 | Includes Herdr window & GPUI frame baseline |`,
    "", "## Manual HIL 3 checklist (TC-14)", "",
    "The following items require physical dual-display interaction and remain pending owner verification at HIL 3:", "",
    "- [ ] Dual-display reference journey in Dock: move Files, add Specs as tab, place Git below, switch tabs, resize splits, switch A -> B, return Files, close companion, verify terminal stays usable.",
    "- [ ] Repeat reference journey in Kanban and exercise a side-by-side split.",
    "- [ ] Divider-drag scan check: confirm zero repository scans or Git subprocess launches occur while continuously dragging horizontal and vertical dividers.",
    "- [ ] Interactive terminal-input latency under load: confirm typing stays responsive (< 15 ms p95 target) while panels load in the companion.",
    "- [ ] Keyboard-only operation: move, return, cancel, retry, and recovery banner actions reachable via keyboard; menu keys do not leak to terminal; focus restores on cancel/failure.",
    "- [ ] Immediate normal shutdown after editing a Specs document and Git commit message while an unrelated Herdr session stays alive; verify draft recovery in exact checkout and no bulk reopen.",
    "- [ ] Owner signs off on calibrated NFR-03 ceilings and default `helperHost` (`auto` vs `dedicated`).",
    "", "## Raw measurements", "",
    "The counters in start and finish list the primary then companion. Events report child launches by parent PID and image name. A null events value indicates an unavailable Windows process-start event subscription. Each cycle snapshot covers five additional round trips.", "",
    "```json", JSON.stringify(rows, null, 2), "```", "");
  fs.writeFileSync(report, lines.join("\n"));
}

for (const host of ["baseline", "core", "dedicated"]) await lane(host);
