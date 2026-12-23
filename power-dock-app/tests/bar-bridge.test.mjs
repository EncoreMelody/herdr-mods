import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { atEvent, buildPlacementMenu, canMove, focusOrTogglePanel, liveContext, movedContent, openInPowerDock, panelBlock, switchLocal, panelStatusLabel,
  reconcileGit, shownPanel, visiblePanel } from "../mods/power-dock/bar-bridge.js";
import { dialogHasDraft } from "../mods/power-dock/panel-bridge.js";
import { createPrimaryController } from "../mods/power-dock/primary-controller.js";
import { createControllerState } from "../mods/power-dock/state-machine.js";

function fixture(name = "tabs-dock") {
  const mods = new Set(["power-dock", "files-md", "spec-board", "git-client"]);
  const git = { id: "changes", type: "stack", active: "git-changes", children: [
    { id: "git-dashboard", content: { mod: "git-dash" } },
    { id: "git-changes", content: { mod: "git-client", props: { custom: 42 } } },
    { id: "git-pull-requests", content: { mod: "prs" } },
  ] };
  let root = { id: "panel", hidden: true, children: [{ id: "panel-body", active: "specs", children: [
    git, { id: "files", content: { mod: "files-md" } }, { id: "specs", content: { mod: "spec-board" } },
  ] }] };
  const state = { layout: "test" }, posts = [], jobs = [], timers = [], hosts = [], calls = [];
  const get = key => state["power-dock." + key];
  const put = (key, value) => { state["power-dock." + key] = value; };
  let cwd = "D:/a", reply;
  const api = { appHome: () => "C:/home/main", layout: () => root,
    shared: k => state[k], setShared: (k, v) => { state[k] = structuredClone(v); },
    run(k, body) { calls.push(k); if (k === "layout.set") root = body.layout; },
    openOverlay: args => calls.push(args),
    readTextFile: async path => (typeof state[path] === "string" ? state[path] : null),
    async writeTextFile(path, value, expected) {
      const current = typeof state[path] === "string" ? state[path] : null;
      if (expected !== current) throw new Error("CAS conflict");
      state[path] = value;
    },
    exec: async () => ({ stdout: '{"ok":true,"pid":1,"startTicks":"abc"}' }),
    panes: () => [], focused: () => ({ cwd }), spaces: () => [], settings: () => ({}) };
  const cx = { spawn: fn => jobs.push(fn(cx)), timer: { after(ms, fn) {
    const t = { ms, fire: () => fn(cx), cancel() { this.dead = true; } }; timers.push(t); return t;
  } }, sleep: async () => {
    const request = get("flushRequest")?.specs;
    if (request) put("flushAck", { specs: { ...request, ok: true, draftRevision: 8 } });
  } };
  const client = () => ({ dispose() {}, async resolveHost(pin) { hosts.push(pin); return { host: pin || "core" }; },
    async request({ path, body }) {
      posts.push({ path, body });
      if (body?.command) {
        const c = body.command;
        reply = { reqId: c.reqId, panelId: c.payload.panelId, ok: true, projectRev: c.projectRev,
          kind: c.kind === "prepareReturn" ? "returnReady" : "ready" };
      }
      return { ok: true, primaryPid: 1, primaryStartTicks: "abc", helperInstanceId: "instance",
        companionRunning: true, acks: reply ? [reply] : [], commands: [] };
    } });
  const entries = [
    { id: "quota", label: "Quota", mod: "tokenhound", opens: "panel", props: { lang: "pt" } },
    { id: "prs", label: "Pull requests", mod: "prs", opens: "panel", group: "git" },
    { id: "insights", label: "Insights", name: "Insights", mod: "insights", opens: "tab" },
  ];
  for (const e of entries) mods.add(e.mod);
  const controller = createPrimaryController({ name, api, mods: () => mods, entries: () => entries, client, mkdir: async () => {} });
  const render = () => controller.render(root, cx);
  const drain = async () => { while (jobs.length) await jobs.shift(); };
  const handle = c => controller.handle(c, cx);
  const action = action => { put("barAction", { action, at: Date.now() }); render(); };
  return { mods, entries, api, state, render, drain, handle, action, posts, get, put, timers, calls, hosts,
    close: controller.close, setCwd: value => { cwd = value; } };
}

test("only supported installed enabled mods get placement actions, mouse press anchors menu", () => {
  const { mods, api } = fixture(), root = api.layout();
  const menu = (id, disabled) => buildPlacementMenu(id, { root, mods, disabled });
  assert.equal(menu("changes").length, 3);
  for (const id of ["prs", "repos", "git-dashboard"]) assert.deepEqual(menu(id), []);
  assert.deepEqual(menu("files", ["power-dock"]), []);
  assert.deepEqual(menu("specs", ["spec-board"]), []);
  mods.delete("files-md");
  assert.deepEqual(menu("files"), []);
  assert.deepEqual(atEvent({ position: { x: 0, y: 12 } }), { x: 0, y: 12 });
  assert.equal(atEvent({}), "pointer");
});

test("Git rollback preserves custom props, other tabs and order", () => {
  const { api } = fixture(), original = structuredClone(api.layout()), state = createControllerState();
  state.panels.changes.owner = "companion";
  assert.ok(reconcileGit(api, api.layout(), state, "tabs-dock"));
  assert.equal(panelBlock(api.layout(), "changes").content.props.role, "moved-placeholder");
  assert.equal(panelBlock(api.layout(), "changes").content.props.targetBar, "tabs-dock");
  assert.equal(reconcileGit(api, api.layout(), state, "tabs-dock"), false);
  state.panels.changes.owner = "primary";
  reconcileGit(api, api.layout(), state, "tabs-dock");
  assert.deepEqual(api.layout(), original);
});

for (const name of ["tabs-dock", "kanban"]) test(name + " notice, first command before render, flush, ownership and return", async () => {
  const f = fixture(name);
  f.handle("pd-move:specs:below");
  assert.equal(f.calls.at(-1).width, 460);
  f.action("dismiss-notice");
  assert.equal(f.posts.length, 0);
  f.api.layout().hidden = false;
  assert.ok(visiblePanel(f.api, "specs"));
  f.handle("pd-move:specs:tab");
  f.action("continue-move");
  await f.drain();
  const s = f.get("routing");
  assert.equal(s.primaryStartTicks, "abc");
  assert.equal(s.panels.specs.draftRevision, 8);
  assert.equal(panelStatusLabel(s.panels.specs), "In companion");
  assert.ok(focusOrTogglePanel(f.api, "specs"));
  f.render();
  await f.drain();
  assert.equal(f.posts.at(-1).body.command.kind, "selectPanel");
  f.handle("pd-return:specs");
  await f.drain();
  assert.equal(f.get("routing").panels.specs.owner, "primary");
  assert.deepEqual(f.hosts, [null, "core", "core"]);
  assert.ok(f.calls.includes("spec-board.pd-flush"));
  assert.ok(!f.calls.includes("spec-board.pd-suspend"));
  const diag = JSON.parse(f.state["C:/home/main/data/power-dock/diagnostics.primary-bar.json"]);
  assert.equal(diag.events.length, 2);
  assert.ok(diag.events.every(e => e.reqId && e.projectHash));
  f.handle("pd-status");
  await f.drain();
  assert.equal(JSON.parse(f.state["C:/home/main/data/power-dock/status.json"]).targetCommand, name + ".pd-sync");
  f.close();
  assert.equal(f.posts.filter(p => p.path.endsWith("primary-closing")).length, 0);
  const hidden = fixture(name);
  hidden.handle("pd-move:specs:tab");
  hidden.action("continue-move");
  await hidden.drain();
  assert.ok(!hidden.calls.includes("spec-board.pd-flush"));
});

test("startup updates the pinned helper once for the most recent project and rolls back once on disable", async () => {
  const f = fixture("kanban"), s = createControllerState();
  Object.assign(s, { companionOpen: true, activeHost: "dedicated", primaryPid: 1, primaryStartTicks: "abc", helperInstanceId: "instance" });
  s.panels.changes.owner = "companion";
  f.put("routing", s);
  for (const cwd of ["D:/a", "D:/b", "D:/c"]) { f.setCwd(cwd); f.render(); }
  assert.deepEqual(f.timers.filter(t => !t.dead).map(t => t.ms), [80]);
  f.timers.at(-1).fire();
  await f.drain();
  assert.equal(f.posts[0].body.context.cwd, "D:/c");
  assert.equal(f.posts[0].body.targetCommand, "kanban.pd-sync");
  assert.equal(f.hosts[0], "dedicated");
  f.state["herdr-mods.disabled"] = ["power-dock"];
  f.render(); f.render();
  await f.drain();
  assert.equal(panelBlock(f.api.layout(), "changes").content.mod, "git-client");
  assert.equal(f.posts.filter(p => p.path.endsWith("close-companion")).length, 1);
  assert.equal(f.posts.some(p => p.path.endsWith("ensure")), false);
});

test("cancel leaves the primary in control", async () => {
  const f = fixture();
  f.handle("pd-move:files:tab"); f.action("continue-move");
  f.handle("pd-cancel:files");
  await f.drain();
  assert.equal(f.get("routing").panels.files.state, "local");
  assert.equal(f.posts.length, 0);
});

test("both bars route every panel to PowerDock before local guards and preserve dialog cleanup", () => {
  for (const bar of ["dock-app/mods/tabs-dock", "kanban-app/mods/kanban"]) {
    const src = readFileSync(bar + "/main.js", "utf8");
    assert.match(src, /const moving = gitTab === GIT_TABS.changes \? "changes" : id;/);
    assert.match(src, /this.part === "bar" && !api.checking/);
    assert.match(src, /this.pd\?\.close\(\);\s+if \(this.part !== "panel-title"/);
    assert.match(src, /rawContent.props .*modal: true/);
    assert.ok(src.indexOf("this.pd?.render(root, cx)") < src.indexOf("if (!injecting && !heading)"));
  }
});

test("primary bars indicate PowerDock state visually without mutating button text", () => {
  for (const [bar, uiFile] of [
    ["dock-app/mods/tabs-dock", "dock-app/mods/tabs-dock/main.js"],
    ["kanban-app/mods/kanban", "kanban-app/mods/kanban/ui.js"],
  ]) {
    const main = readFileSync(bar + "/main.js", "utf8");
    const ui = readFileSync(uiFile, "utf8");
    assert.doesNotMatch(main, /badge\(it, it\.label\)/);
    assert.doesNotMatch(main, /badge\(it, info\.label\)/);
    assert.doesNotMatch(ui, /label\.includes\(" · "\)/);
    assert.match(main, /external: pdState\(it\)/);
    assert.match(main, /external: pdState\(activeUnpinned\)/);
    assert.match(main, /withStatus\(it,/);
    assert.match(main, /pdStatus: panelStatusLabel\(pdPanel\(it\)\)/);
    assert.match(main, /tag\(it\.pdStatus, extColor, tint\(extColor, "22"\)\)/);
    assert.match(ui, /open\.svg|icon\("open"\)/);
    assert.match(ui, /tint\(extColor, "16"\)/);
    assert.match(ui, /tint\(extColor, "44"\)/);
    assert.match(ui, /\.loop\("opacity", \{ from: 0\.35, to: 1, period: 900 \}\)/);
    assert.match(ui, /external === "uncertain" \? \(t\.blocked \|\| t\.ansi3 \|\| t\.accent\) : t\.accent/);
  }
});

test("guest panels need only their panels.json entry, and Git lists the actions of its tabs", () => {
  const { mods, api, entries } = fixture(), root = api.layout();
  const menu = (id, extra) => buildPlacementMenu(id, { root, mods, entries, ...extra });
  for (const id of ["quota", "insights", "prs"]) assert.equal(menu(id).length, 3, id);
  assert.deepEqual(menu("issues"), []);
  assert.deepEqual(menu("quota", { disabled: ["tokenhound"] }), []);
  assert.deepEqual(menu("changes").at(-1), { panelId: "prs", action: "move-tab", label: "Pull requests in PowerDock" });
  assert.equal(menu("constructor").length, 0);
});

test("a guest moves with its props and no flush, and a routing saved by version 237 still works", async () => {
  const f = fixture(), old = createControllerState();
  old.panels = { files: old.panels.files, specs: old.panels.specs, changes: old.panels.changes };
  f.put("routing", old);
  assert.ok(openInPowerDock(f.api, "quota", { root: f.api.layout(), mods: f.mods, entries: f.entries }));
  f.render();
  await f.drain();
  assert.ok(!f.calls.some(c => c.mod === "power-dock"), "the PowerDock mode asks no question");
  const place = f.posts.find(p => p.body?.command?.kind === "placeTentative").body.command.payload;
  assert.deepEqual(place.props, { lang: "pt" });
  assert.equal(f.get("routing").panels.quota.owner, "companion");
  assert.equal(f.get("routing").firstMoveSeen, false);
  assert.ok(!f.calls.some(c => String(c).startsWith("tokenhound.")));
});

test("in the PowerDock mode Files opens an SSH project there and stays local for WSL", () => {
  const f = fixture(), options = { root: f.api.layout(), mods: f.mods, entries: f.entries };
  f.api.spaces = () => [{ id: "s", active: true, machine: "box", tabs: [] }];
  assert.equal(openInPowerDock(f.api, "files", options), true);
  f.api.spaces = () => [];
  f.setCwd("/home/me/repo");
  assert.equal(openInPowerDock(f.api, "files", options), false);
  assert.equal(openInPowerDock(f.api, "quota", options), true);
});

test("a focus change in the same project moves only the view", async () => {
  const f = fixture(), s = createControllerState();
  Object.assign(s, { companionOpen: true, activeHost: "core", primaryPid: 1, primaryStartTicks: "abc", helperInstanceId: "instance" });
  f.put("routing", s);
  let pane = "p1";
  f.api.focused = () => ({ cwd: "D:/a", pane });
  f.render(); f.timers.at(-1).fire(); await f.drain();
  const rev = f.get("context").projectRev;
  pane = "p2";
  f.render(); f.timers.at(-1).fire(); await f.drain();
  assert.equal(f.get("context").projectRev, rev);
  assert.equal(f.get("context").view.pane, "p2");
  assert.equal(f.posts.filter(p => p.path.endsWith("/context")).at(-1).body.context.view.pane, "p2");
});

test("a theme change goes to the companion and does not make a new project revision", async () => {
  const f = fixture(), s = createControllerState();
  Object.assign(s, { companionOpen: true, activeHost: "core", primaryPid: 1, primaryStartTicks: "abc", helperInstanceId: "instance" });
  f.put("routing", s);
  let theme = "atom-one-dark";
  f.api.settings = () => ({ theme });
  f.render(); f.timers.at(-1).fire(); await f.drain();
  const rev = f.get("context").projectRev;
  theme = "catppuccin-latte";
  f.render(); f.timers.at(-1).fire(); await f.drain();
  assert.equal(f.get("context").projectRev, rev);
  assert.equal(f.get("context").look.theme, "catppuccin-latte");
  assert.equal(f.posts.filter(p => p.path.endsWith("/context")).at(-1).body.context.look.theme, "catppuccin-latte");
});

test("Return shows a Git tab in its stack and a tab entry in a tab, never through the bar button", () => {
  const f = fixture(), ran = [];
  f.api.run = (k, body) => ran.push([k, body]);
  switchLocal(f.api, "prs", true, f.entries);
  assert.deepEqual(ran.slice(0, 2), [["layout.select", { stack: "changes", child: "git-pull-requests" }],
    ["layout.select", { stack: "panel-body", child: "changes" }]]);
  ran.length = 0;
  switchLocal(f.api, "insights", true, f.entries);
  assert.deepEqual(ran, [["tab.new", { name: "Insights", mod: "insights" }]]);
  f.api.spaces = () => [{ id: "s", active: true, tabs: [{ id: "t" }] }];
  f.api.panes = () => [{ pane: "p", tab: "t", mod: "insights" }];
  ran.length = 0;
  switchLocal(f.api, "insights", false, f.entries);
  assert.deepEqual(ran, [["tab.close", { id: "t", confirmed: true }]]);
  f.api.panes = () => [{ pane: "p", tab: "t", mod: "insights" }, { pane: "q", tab: "t", terminal: "x" }];
  ran.length = 0;
  switchLocal(f.api, "insights", false, f.entries);
  assert.deepEqual(ran, [], "a tab with a terminal stays");
});

test("the Git stack shows a placeholder for a moved tab until PowerDock is off", () => {
  const f = fixture(), s = createControllerState();
  assert.equal(movedContent(f.api, "prs"), null);
  s.panels.prs.owner = "companion";
  f.put("routing", s);
  assert.equal(movedContent(f.api, "prs").props.panelId, "prs");
  f.state["herdr-mods.disabled"] = ["power-dock"];
  assert.equal(movedContent(f.api, "prs"), null);
});

test("the context names the machine of the shown terminal, also in a peek", () => {
  const { api } = fixture();
  api.spaces = () => [{ id: "s", active: true, machine: "vps", tabs: [] }];
  api.panes = () => [{ pane: "p", cwd: "/home/me/Repo" }];
  api.focused = () => ({ pane: "p", terminal: "vps/t1" });
  const remote = liveContext(api);
  assert.deepEqual([remote.supported, remote.machine, remote.cwd], [true, "vps", "/home/me/Repo"]);
  api.focused = () => ({ pane: null, terminal: "t1", cwd: "D:/a" });
  const local = liveContext(api);
  assert.deepEqual([local.supported, local.machine], [true, null]);
  api.focused = () => ({ pane: null, terminal: "other/t1", cwd: "D:/a" });
  assert.equal(liveContext(api).machine, "other");
  assert.notEqual(liveContext(api).projectHash, local.projectHash);
});

test("a machine change makes a new project revision, a WSL project does not start a transfer", async () => {
  const f = fixture();
  f.render();
  const rev = f.get("context").projectRev;
  f.api.focused = () => ({ pane: null, terminal: "vps/t1", cwd: "D:/a" });
  f.render(); f.timers.at(-1).fire();
  assert.equal(f.get("context").projectRev, rev + 1);
  assert.equal(f.get("context").machine, "vps");
  f.setCwd("/home/me/repo");
  f.api.focused = () => ({ cwd: "/home/me/repo" });
  f.render(); f.timers.at(-1).fire();
  f.handle("pd-move:specs:tab");
  await f.drain();
  assert.equal(f.get("routing").panels.specs.state, "local");
  assert.equal(f.get("pendingNotice").kind, "error");
  assert.equal(f.posts.length, 0);
});

test("the dialog shows the error message of the bar before the default text", () => {
  const src = readFileSync("power-dock-app/mods/power-dock/ui.js", "utf8");
  assert.match(src, /notice\.message \|\| \(isGuest\(panelId\) \?/);
});

const inCompanion = (f, id) => {
  const s = createControllerState();
  Object.assign(s, { companionOpen: true, activeHost: "core", primaryPid: 1, primaryStartTicks: "abc", helperInstanceId: "instance" });
  Object.assign(s.panels[id], { owner: "companion", state: "in-companion" });
  f.put("routing", s);
};

test("the title rows know which panels can move, also the tabs of Git", () => {
  const f = fixture();
  f.render();
  for (const id of ["files", "specs", "changes", "quota", "prs"]) assert.ok(canMove(f.api, id), id);
  assert.equal(canMove(f.api, "issues"), false);
  assert.deepEqual([shownPanel("changes", "git-pull-requests"), shownPanel("changes", "git-changes"),
    shownPanel("changes"), shownPanel("quota", "x")], ["prs", "changes", "changes", "quota"]);
  inCompanion(f, "quota");
  f.render();
  assert.equal(canMove(f.api, "quota"), false, "a moved panel has no button");
  f.state["herdr-mods.disabled"] = ["power-dock"];
  f.render();
  assert.equal(canMove(f.api, "files"), false);
});

test("a move from a dialog closes the dialog when the companion has the panel", async () => {
  for (const [id, dialog] of [["quota", { panel: "quota" }], ["insights", { panel: "insights" }],
    ["prs", { panel: "changes", active: "git-pull-requests" }]]) {
    const f = fixture(), closed = [];
    f.api.closeOverlay = overlay => closed.push(overlay);
    f.state["kanban.panelDialog"] = { id: "o1", ...dialog };
    f.handle("pd-move:" + id + ":tab");
    f.action("continue-move");
    await f.drain();
    assert.equal(f.get("routing").panels[id].owner, "companion", id);
    assert.deepEqual(closed, ["o1"], id);
    assert.equal(f.state["kanban.panelDialog"], null);
  }
});

test("a return as a dialog opens the dialog, and Git waits for its panel in the layout", async () => {
  for (const id of ["specs", "changes"]) {
    const f = fixture("kanban");
    inCompanion(f, id);
    f.render();
    if (id === "changes") assert.equal(panelBlock(f.api.layout(), id).content.mod, "power-dock");
    const run = f.api.run;
    let shown;
    f.api.run = (k, body) => { if (k.startsWith("kanban.dialog-")) shown = panelBlock(f.api.layout(), id).content.mod; run(k, body); };
    f.handle("pd-return:" + id + ":dialog");
    const jobs = f.drain();
    // The bar renders when the routing changes.
    while (f.get("routing").panels[id].owner === "companion") await Promise.resolve();
    f.render();
    await jobs;
    assert.ok(f.calls.includes("kanban.dialog-" + id));
    assert.ok(!f.calls.includes("layout.show"), "the side panel stays as it is");
    assert.equal(shown, id === "changes" ? "git-client" : "spec-board");
  }
});

test("only the copy in the dialog answers a flush", () => {
  const get = dialog => key => key === "kanban.panelDialog" ? dialog : null;
  assert.equal(dialogHasDraft("specs", {}, get({ panel: "specs" })), true);
  assert.equal(dialogHasDraft("specs", { modal: true }, get({ panel: "specs" })), false);
  assert.equal(dialogHasDraft("specs", { powerDockRole: "companion" }, get({ panel: "specs" })), false);
  assert.equal(dialogHasDraft("changes", {}, get({ panel: "changes", active: "git-pull-requests" })), false);
  assert.equal(dialogHasDraft("specs", {}, get(null)), false);
});

test("no bar class has two methods with the same name", () => {
  for (const bar of ["dock-app/mods/tabs-dock", "kanban-app/mods/kanban"]) {
    const names = [...readFileSync(bar + "/main.js", "utf8").matchAll(/^  (?:async )?(\w+)\([^\n]*\) \{\r?$/gm)].map(m => m[1])
      .filter(name => !["if", "for", "while", "switch"].includes(name));
    assert.ok(names.includes("toDockButton"));
    assert.deepEqual(names.filter((name, i) => names.indexOf(name) !== i), [], bar);
  }
});
