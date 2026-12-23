import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { bootstrapCompanionProfile } from "../mods/power-dock/profile.mjs";
import { createRpcClient } from "../mods/power-dock/rpc-client.js";
import { classifyContext } from "../mods/power-dock/protocol.js";
import {
  createControllerState, beginMove, beginReturn, commitMove, commitReturn, failOrCancelMove,
  onSourceFlushed, onCompanionReady, onCompanionExited, reconcileContext,
} from "../mods/power-dock/state-machine.js";

const move = { panelId: "specs", projectRev: 1, reqId: "a", visible: true, ok: true };
test("a move or return requires a matching flush and destination readiness", () => {
  const initial = createControllerState();
  const start = beginMove(initial, move);
  assert.equal(start.effects[0].timeoutMs, 2000);
  assert.equal(beginMove(initial, { ...move, visible: false }).effects[0].timeoutMs, 300);
  assert.equal(onCompanionReady(start.state, move).state, start.state);
  const flushed = onSourceFlushed(start.state, { ...move, draftRevision: 6 });
  assert.equal(flushed.effects[0].type, "placeTentative");
  assert.equal(commitMove(flushed.state, move).state, flushed.state);
  const ready = onCompanionReady(flushed.state, move);
  assert.equal(ready.state.panels.specs.owner, "primary");
  const moved = commitMove(ready.state, move);
  assert.equal(moved.state.panels.specs.owner, "companion");
  assert.equal(moved.state.panels.specs.draftRevision, 6);
  const back = { ...move, reqId: "b" };
  const returning = beginReturn(moved.state, back);
  assert.equal(returning.effects[0].type, "prepareReturn");
  assert.equal(commitReturn(returning.state, back).state, returning.state);
  assert.equal(failOrCancelMove(returning.state, back).state.panels.specs.owner, "companion");
  const restored = onCompanionReady(onSourceFlushed(returning.state, back).state, back);
  assert.equal(commitReturn(restored.state, back).state.panels.specs.state, "local");
  const restart = onCompanionExited(moved.state);
  assert.equal(restart.state.companionOpen, false);
  assert.deepEqual(restart.effects.map(e => e.type), ["resetRouting"]);
});

test("failure, cancellation, stale and incompatible replies retain the source", () => {
  const pending = beginMove(createControllerState(), move).state;
  const failed = onSourceFlushed(pending, { ...move, ok: false, code: "WRITE_FAILED" });
  assert.equal(failed.state.panels.specs.error, "WRITE_FAILED");
  const waiting = onSourceFlushed(pending, move).state;
  for (const overrides of [{ reqId: "z" }, { projectRev: 0 }, { protocolVersion: 2 }]) {
    assert.equal(onCompanionReady(waiting, { ...move, ...overrides }).state, waiting);
  }
  const cancelled = failOrCancelMove(waiting, move);
  assert.equal(cancelled.effects[0].type, "abortTentative");
  assert.equal(onCompanionReady(cancelled.state, move).state, cancelled.state);
  assert.equal(cancelled.state.panels.specs.owner, "primary");
});

test("the newest context fences older replies, including unsupported projects", () => {
  let state = { ...beginMove(createControllerState(), move).state, companionOpen: true };
  const scheduled = new Map();
  for (const projectRev of [1, 2, 3, 2]) {
    const result = reconcileContext(state, { ...classifyContext({ cwd: "C:/" + projectRev }), projectRev });
    for (const effect of result.effects) if (effect.type === "syncContext") scheduled.set(effect.delayMs, effect);
    state = result.state;
  }
  assert.equal(scheduled.size, 1);
  assert.equal(scheduled.get(80).context.cwd, "C:/3");
  assert.equal(onCompanionReady(state, move).state, state);
  for (const input of [{ machine: "remote" }, { wsl: true }, {}]) {
    const ctx = classifyContext(input);
    assert.equal(ctx.supported, false);
    assert.ok(ctx.reason);
  }
});

test("a new project cancels the transfer of an editor, not the one of a guest", () => {
  let s = createControllerState();
  for (const panelId of ["files", "quota"]) s = beginMove(s, { panelId, reqId: "r-" + panelId, projectRev: 1 }).state;
  s = reconcileContext(s, { projectRev: 2, supported: true }).state;
  assert.equal(s.panels.files.error, "CONFLICTING_TARGET");
  assert.equal(s.panels.quota.state, "moving-to-companion");
  const reply = { panelId: "quota", reqId: "r-quota", projectRev: 1, ok: true };
  s = onCompanionReady(onSourceFlushed(s, reply).state, reply).state;
  assert.equal(commitMove(s, reply).state.panels.quota.owner, "companion");
});

test("profile preserves settings, limits junctions and refuses a conflicting directory", t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pd-profile-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const primaryAppHome = path.join(root, "primary"), companionHome = path.join(root, "guest");
  for (const name of ["power-dock", "files-md", "issues", "other"]) {
    const dir = path.join(primaryAppHome, "mods", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "mod.json"), '{"title":"Test","place":"none"}');
    fs.writeFileSync(path.join(dir, "main.js"), "");
    if (name !== "issues") fs.writeFileSync(path.join(dir, "panel-bridge.js"), "");
  }
  fs.mkdirSync(companionHome);
  const file = path.join(companionHome, "shared.json");
  fs.writeFileSync(file, '{"untouched":true}');
  const input = { primaryAppHome, companionHome };
  assert.ok(bootstrapCompanionProfile(input).ok);
  const result = bootstrapCompanionProfile(input);
  assert.ok(result.ok);
  assert.deepEqual(Object.keys(result.capabilities.panels), ["files", "issues"]);
  // A guest needs no bridge file, and its data folder is the one of the main window.
  fs.writeFileSync(path.join(primaryAppHome, "data", "issues-app", "actions.json"), "{}");
  assert.ok(fs.existsSync(path.join(companionHome, "data", "issues-app", "actions.json")));
  assert.equal(JSON.parse(fs.readFileSync(file)).untouched, true);
  assert.equal(JSON.parse(fs.readFileSync(file)).layout, "power-dock");
  assert.equal(JSON.parse(fs.readFileSync(result.layoutPath)).children[0].type, "block");
  assert.deepEqual(fs.readdirSync(path.join(companionHome, "mods")).sort(), ["files-md", "issues", "power-dock"]);
  fs.mkdirSync(path.join(companionHome, "mods", "spec-board"));
  assert.equal(bootstrapCompanionProfile(input).code, "CONFLICTING_TARGET");
});

test("request timers are bounded, refresh discovery once and stop when idle", async () => {
  let active = 0, calls = 0, reads = 0;
  const rpc = createRpcClient({ primaryAppHome: "C:/app",
    scheduleFn() { active++; return { cancel() { active--; } }; },
    readTextFile: async () => { reads++; return '{"port":123,"token":"fresh"}'; },
    fetchFn: async (_, init) => {
      calls++;
      const ok = init.headers.test === "old" ? false : true;
      return { ok, status: ok ? 200 : 401, json: async () => ({ ok }) };
    },
  });
  assert.equal(active, 0);
  const pending = rpc.request({ path: "/power-dock/health", headerName: "test", token: "old" });
  assert.equal(active, 1);
  assert.ok((await pending).ok);
  assert.equal(active, 0);
  assert.equal(calls, 2);
  assert.equal(reads, 1);
  rpc.dispose();
});

test("companion main handles closeCompanion before projectRev check and suspends displaced tabs before layout switch", () => {
  const mainSrc = fs.readFileSync("power-dock-app/mods/power-dock/main.js", "utf8");
  assert.ok(mainSrc.indexOf('cmd.kind === "closeCompanion"') < mainSrc.indexOf('cmd.projectRev !== get("context")?.projectRev'));
  assert.ok(mainSrc.indexOf('.pd-suspend') < mainSrc.indexOf('run("layout.select"'));
});

test("companion header omits Diagnostics/Close and group-tabs use drag-and-drop plus icon buttons with tooltips", () => {
  const uiSrc = fs.readFileSync("power-dock-app/mods/power-dock/ui.js", "utf8");
  const mainSrc = fs.readFileSync("power-dock-app/mods/power-dock/main.js", "utf8");
  const barSection = uiSrc.slice(uiSrc.indexOf('if (role === "bar")'), uiSrc.indexOf('else if (role === "group-tabs")'));
  const tabsSection = uiSrc.slice(uiSrc.indexOf('else if (role === "group-tabs")'), uiSrc.indexOf('else if (role === "diagnostics")'));
  assert.doesNotMatch(barSection, /button\("Diagnostics"/);
  assert.doesNotMatch(barSection, /button\("Close"/);
  assert.match(barSection, /splitPath\(context\.cwd\)/);
  assert.doesNotMatch(tabsSection, /button\("Place"/);
  assert.doesNotMatch(tabsSection, /button\("Return"/);
  for (const needle of ["split-beside", "split-below", "merge-tab", "return", "power-dock.drag", 'view.action("reorder"', "on_window_mouse_move", "on_window_mouse_up"]) {
    assert.ok(tabsSection.includes(needle), "missing " + needle);
  }
  assert.match(mainSrc, /reorder: \(\) => reorderTab\(/);
  assert.match(uiSrc, /else if \(role === "diagnostics"\)/);
});
