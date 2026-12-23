import test from "node:test";
import assert from "node:assert/strict";
import { applyPushed, createGuestSync, mergeValue, planSync, planView } from "../mods/power-dock/guest-sync.js";
import { isPushedKey, isSyncedKey } from "../mods/power-dock/protocol.js";

function pair(primary, companion) {
  const store = structuredClone(companion), sent = [];
  let clock = 0, online = true, file = structuredClone(primary);
  const sync = createGuestSync({ primaryAppHome: "C:/main", nowFn: () => clock,
    readTextFile: async path => JSON.stringify(path.startsWith("C:/main/") ? file : store),
    shared: k => store[k] ?? null, setShared: (k, v) => { store[k] = structuredClone(v); },
    send: async payload => { if (online) sent.push(structuredClone(payload)); return { ok: online }; } });
  return { store, sent, run: () => sync.run("C:/guest/shared.json"), tick: ms => { clock += ms; },
    setFile: v => { file = structuredClone(v); }, setOnline: v => { online = v; } };
}

test("runner state, jobs and one-shot actions never cross", () => {
  for (const key of ["issues.actionRuns", "automations.requests", "issues.rowAction", "prs.rowAction",
    "skill-bundles.job", "powermods-core.jobs", "kanban.panelDialog", "power-dock.routing", "spec-board.showDone"])
    assert.equal(isSyncedKey(key), false, key);
  assert.ok(isSyncedKey("automations.running") && !isPushedKey("automations.running"));
  assert.ok(isPushedKey("automations.rev") && isPushedKey("git-dash.roots") && isPushedKey("jira-sites"));
});

test("the first run takes the values of the main window, old companion values included", () => {
  const plan = planSync({ base: null, theirs: { "git-dash.roots": ["D:/a"] },
    mine: { "git-dash.roots": ["D:/old"], "ci-dash.downloadDir": "D:/x" } });
  assert.deepEqual(plan.pull, { "git-dash.roots": ["D:/a"], "ci-dash.downloadDir": null });
  assert.deepEqual(plan.push, {});
});

test("changes of both windows to different fields are kept", () => {
  assert.deepEqual(mergeValue({ a: 1, b: 1, c: 1 }, { a: 2, b: 1, c: 1 }, { a: 1, b: 3 }), { a: 2, b: 3 });
  assert.equal(mergeValue(1, 2, 3), 2);
});

test("a change goes to the main window once and its old file does not undo it", async () => {
  const p = pair({ "git-dash.tab": "list" }, {});
  await p.run();
  assert.equal(p.store["git-dash.tab"], "list");
  p.store["git-dash.tab"] = "worktrees";
  await p.run(); await p.run();
  assert.equal(p.store["git-dash.tab"], "worktrees");
  assert.deepEqual(p.sent, [{ entries: { "git-dash.tab": "worktrees" } }]);
  p.setFile({ "git-dash.tab": "worktrees" });
  await p.run();
  p.setFile({ "git-dash.tab": "list" });
  await p.run();
  assert.equal(p.store["git-dash.tab"], "list");
  assert.equal(p.sent.length, 1);
});

test("a change made again while the first is on its way is not lost", async () => {
  const p = pair({ "git-dash.tab": "a" }, {});
  await p.run();
  p.store["git-dash.tab"] = "b"; await p.run();
  p.store["git-dash.tab"] = "c"; await p.run();
  p.setFile({ "git-dash.tab": "b" }); await p.run();
  assert.equal(p.store["git-dash.tab"], "c");
  assert.deepEqual(p.sent.map(s => s.entries["git-dash.tab"]), ["b", "c"]);
});

test("a failed send is tried again", async () => {
  const p = pair({ "git-dash.tab": "a" }, {});
  await p.run();
  p.store["git-dash.tab"] = "b";
  p.setOnline(false); await p.run();
  assert.equal(p.store["git-dash.tab"], "b");
  p.setOnline(true); await p.run();
  assert.deepEqual(p.sent, [{ entries: { "git-dash.tab": "b" } }]);
});

test("Run now crosses once, and the main window ignores keys that it does not share", async () => {
  const p = pair({}, {});
  await p.run();
  p.store["automations.requests"] = [{ id: "x", at: 1 }];
  await p.run(); await p.run();
  assert.equal(p.sent.length, 1);
  assert.deepEqual(p.store["automations.requests"], []);
  const main = { "automations.requests": [{ id: "y", at: 0 }] };
  applyPushed({ shared: k => main[k], setShared: (k, v) => { main[k] = v; } },
    { requests: p.sent[0].requests, entries: { "herdr-mods.disabled": ["x"], "automations.leader": {}, "issues.repoOn": true } });
  assert.deepEqual(main, { "automations.requests": [{ id: "y", at: 0 }, { id: "x", at: 1 }], "issues.repoOn": true });
});

test("only a click in the active companion moves the main window", () => {
  const at = pane => ({ space: pane && "s", pane }), base = { before: at("a"), now: at("b"), view: at("a"), active: true };
  assert.equal(planView(base), "tell");
  assert.equal(planView({ ...base, active: false }), "back");
  assert.equal(planView({ ...base, gone: true }), "back");
  assert.equal(planView({ ...base, view: at("b") }), "none");
});

test("the start of the companion does not move the main window", () => {
  assert.equal(planView({ before: { space: null, pane: null }, now: { space: "s", pane: "a" }, active: true }), "none");
});

test("a change in the settle time is not lost and goes back", () => {
  const change = { before: { space: "s", pane: "a" }, now: { space: "s", pane: "b" }, view: { space: "s", pane: "a" }, active: true };
  assert.equal(planView({ ...change, settling: true }), "wait");
  assert.equal(planView({ ...change, drifted: true }), "back");
  assert.equal(planView({ ...change, now: change.view, drifted: true }), "none");
});

test("an inactive companion tries again when it did not go back", () => {
  const stuck = { before: { space: "s", pane: "b" }, now: { space: "s", pane: "b" }, view: { space: "s", pane: "a" }, active: false };
  assert.equal(planView(stuck), "back");
  assert.equal(planView({ ...stuck, settling: true }), "none");
  assert.equal(planView({ ...stuck, active: true }), "none");
});
