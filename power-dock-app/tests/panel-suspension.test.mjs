import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isPanelSuspended, WatchTracker, shouldDiscardRead, publishReady, unsupportedContextNotice }
  from "../mods/power-dock/panel-bridge.js";

test("dialogs, file panes and standalone views stay independent of sidebar routing", () => {
  const state = { "power-dock.routing": { panels: { files: { owner: "companion" } } } };
  const body = { id: "panel-body", active: "files" };
  const layoutTree = { id: "panel", children: [body] };
  const options = { sharedGet: key => state[key], panelId: "files", layoutTree };
  assert.ok(isPanelSuspended(options));
  for (const propsObj of [{ overlay: "dialog" }, { modal: true }, { openFile: "x" }, { folder: "x" }]) {
    assert.equal(isPanelSuspended({ ...options, propsObj }), false);
  }
  delete state["power-dock.routing"];
  assert.equal(isPanelSuspended(options), false);
  body.active = "specs";
  assert.ok(isPanelSuspended(options));
  const propsObj = { powerDockRole: "companion" };
  state["power-dock.visiblePanels"] = ["files"];
  assert.equal(isPanelSuspended({ ...options, propsObj }), false);
  assert.ok(isPanelSuspended({ ...options, propsObj, windowVisible: false }));
  state["power-dock.panelMode"] = { files: { mode: "suspended" } };
  assert.ok(isPanelSuspended({ ...options, propsObj }));
});

test("twenty cycles release every pending watch and a rejected watch allows timer fallback", async () => {
  const tracker = new WatchTracker();
  let cancelled = 0;
  const watch = () => {
    const { promise, resolve } = Promise.withResolvers();
    promise.cancel = () => { cancelled++; resolve([]); };
    return promise;
  };
  for (let i = 0; i < 20; i++) {
    const pending = tracker.wait(watch, "root");
    assert.equal(tracker.activeCount(), 1);
    tracker.cancelAll();
    assert.equal(await pending, null);
    assert.equal(tracker.activeCount(), 0);
  }
  assert.equal(cancelled, 20);
  assert.equal(await tracker.wait(() => Promise.reject("64 folder cap"), "root"), null);
  const full = Array.from({ length: 64 }, () => tracker.wait(watch, "root"));
  assert.equal(await tracker.wait(watch, "overflow"), null);
  tracker.cancelAll();
  await Promise.all(full);
  assert.equal(tracker.activeCount(), 0);
});

test("only the current project can confirm readiness and stale reads are discarded", () => {
  const values = { "power-dock.panelMode": { files: { reqId: "r", projectRev: 3, mode: "tentative-ro" } } };
  const ran = [];
  const options = { panelId: "files", sharedGet: key => values[key],
    sharedSet: (key, value) => { values[key] = value; }, ok: true, runFn: cmd => ran.push(cmd) };
  publishReady({ ...options, projectRev: 1 });
  assert.equal(values["power-dock.ready"], undefined);
  assert.deepEqual(ran, []);
  publishReady({ ...options, projectRev: 3 });
  assert.equal(values["power-dock.ready"].files.reqId, "r");
  assert.deepEqual(ran, ["power-dock.forward"]);
  assert.ok(shouldDiscardRead(1, 3));
  assert.equal(shouldDiscardRead(3, 3), false);
  for (const reason of ["ssh", "wsl", "unknown"]) assert.match(unsupportedContextNotice({ reason }), /local/i);
  const source = readFileSync("dock-app/mods/files-md/main.js", "utf8");
  for (const pattern of [/await directory[^;]+;\s*if \(!this.current/, /await fileIndex[^;]+; if \(this.current/,
    /this.file !== path \|\| !this.current/, /this.poll\?\.cancel/, /this.watches.cancelAll/, /publishReady\(\{/,
    /this\.loadedKey = null/,
    /this\.companion \|\| this\.loadedKey !== this\.context\?\.key/,
    /if \(this\.companion\) \{\s*if \(JSON\.stringify\(this\.source\(\)\) !== this\.loadedKey\) this\.refresh\(cx, drawing\);\s*return;\s*\}/,
    /if \(!this\.companion\) this\.watch\(cwd, cx\)/,
    /"files-refresh"/])
    assert.match(source, pattern);
});
