import { View, div } from "gpui-kit";
import { appHome, checking, closeOverlay, exec, focused, nextCommand, panes, props, readTextFile, run, setShared, shared, spaces, themes, window, writeTextFile } from "herdr";
import { activePanels, allPanels, createTree, findGroupOf, placePanel, removePanel, reorderTab, selectTab, swapSides, toHerdrLayout, withSizes } from "./layout-tree.js";
import { DIAG_SOURCES, loadDiagnostics, mergeDiagnostics } from "./diagnostics.js";
import { createGuestSync, planView, sameView } from "./guest-sync.js";
import { applyLook, sameLook } from "./look.js";
import { MOD_BY_PANEL_ID, PROTOCOL_VERSION, hasDrafts, isGuest } from "./protocol.js";
import { createRpcClient } from "./rpc-client.js";
import { renderSurface } from "./ui.js";

const kitOff = () => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes("power-dock"); };
const offView = () => { const o = props()?.overlay; if (o) closeOverlay(o); return div(); };
const get = name => shared("power-dock." + name);
const put = (name, value) => setShared("power-dock." + name, value);
const patch = (name, id, value) => put(name, { ...get(name), [id]: value });
// Guest panels do not know the commands of PowerDock.
const tell = (id, command) => { if (!isGuest(id)) run(MOD_BY_PANEL_ID[id] + "." + command); };
const viewNow = () => ({ space: spaces().find(s => s.active)?.id ?? null, pane: focused()?.pane ?? null });
const SYNC_MS = 2000; // the settings of the guest panels
const WATCH_MS = 1000; // a window that another window covers does not draw: render() alone would miss a change of view
const SETTLE_MS = 1200; // a change of view that the main window asked for ends in this time
const uid = () => Date.now() + "-" + Math.random().toString(36).slice(2);

export default class PowerDock extends View {
  init(given, cx) {
    this.p = props() || given || { role: "empty" };
    this.handle = cx.focus_handle();
    this.cursor = 0;
    if (checking()) return;
    if (this.p.overlay) this.handle.focus();
    if (this.p.role === "diagnostics") this.refresh(cx);
    if (this.p.role !== "bar" || kitOff()) return;
    this.tree = createTree();
    this.sent = new Set();
    this.sessionPath = appHome() + "/data/power-dock/session.json";
    cx.spawn(async cx => {
      try {
        const session = JSON.parse(await readTextFile(this.sessionPath));
        if (session?.protocolVersion !== PROTOCOL_VERSION) {
          this.error = "Incompatible PowerDock session. Close this window and update the kit.";
          cx.notify();
          return;
        }
        this.session = session;
        put("primaryAppHome", session.primaryAppHome);
        put("context", session.context);
        if (session.prefs?.lang) setShared("herdr-mods.lang", session.prefs.lang);
        setShared("herdr-mods.disabled", session.prefs?.disabled || []);
        this.followLook(session.context?.look, cx);
        const saved = get("tree");
        if (saved?.instance === session.helperInstanceId) {
          this.tree = saved.tree;
        } else {
          for (const name of ["ready", "flushRequest", "flushAck", "panelMode", "activeTabs"]) put(name, {});
          put("visiblePanels", []);
          put("uiAction", null);
          put("drag", null);
        }
        this.rpc = createRpcClient({ sessionPath: this.sessionPath, primaryAppHome: session.primaryAppHome,
          companionHome: appHome(), execFn: exec, fetchFn: fetch, readTextFile,
          scheduleFn: (ms, fn) => cx.timer.after(ms, fn) });
        this.guests = createGuestSync({ primaryAppHome: session.primaryAppHome, readTextFile, shared, setShared,
          send: payload => this.tellPrimary("syncShared", payload) });
        this.core = !!(await readTextFile(appHome() + "/mods/powermods-core/mod.json").catch(() => null));
        cx.timer.every(SYNC_MS, cx => {
          if (this.closed || kitOff() || window()?.visible === false) return;
          if (allPanels(this.tree).some(isGuest)) cx.spawn(() => this.syncGuests());
        });
        cx.timer.every(WATCH_MS, cx => { if (!this.closed && !kitOff()) this.watchView(cx); });
        await this.drain(cx);
        cx.notify();
        while (!this.closed) {
          const c = await nextCommand();
          if (kitOff()) continue;
          if (c === "sync") await this.drain(cx);
          if (c === "forward") this.forward(cx);
          if (c === "focus") this.handle.focus();
          cx.notify();
        }
      } catch (err) {
        this.error = "PowerDock could not connect. Return to the main window and retry.";
        cx.notify();
      }
    });
  }

  action(action, args = {}, primary = false) {
    put(primary ? "barAction" : "uiAction", { id: uid(), action, ...args, at: Date.now() });
  }

  refresh(cx) {
    cx.spawn(async cx => {
      const root = (get("primaryAppHome") || appHome()) + "/data/power-dock/";
      const logs = await Promise.all(DIAG_SOURCES.map(source =>
        loadDiagnostics({ readTextFile }, root + "diagnostics." + source + ".json")));
      this.rows = mergeDiagnostics(logs.map(log => log.events)).map(e =>
        [new Date(e.ts).toLocaleTimeString(), e.panel, e.role, e.step, e.outcome, e.code,
          e.elapsedMs + " ms", e.draftRevision == null ? "" : "rev " + e.draftRevision].filter(Boolean).join("   "));
      cx.notify();
    });
  }

  async send(path, body) {
    const { port, token, headerName, host } = this.session;
    const result = await this.rpc.request({ host, token, headerName, baseUrl: "http://127.0.0.1:" + port,
      path: "/power-dock/" + path, method: body ? "POST" : "GET", body });
    if (!result.ok) this.error = "Connection interrupted. Check the main window.";
    else this.error = null;
    return result;
  }

  tellPrimary(kind, payload) {
    const id = uid();
    return this.send("command", { to: "primary", command: { id, reqId: id, kind, ts: Date.now(),
      projectRev: get("context")?.projectRev, payload } });
  }

  syncGuests() { return this.guests.run(appHome() + "/shared.json"); }

  // Shows the theme and the colors of the main window. One change at a time: the newest look wins.
  followLook(look, cx) {
    if (!look?.theme || !cx || sameLook(look, this.look)) return;
    this.look = look;
    if (this.styling) return;
    this.styling = true;
    cx.spawn(async cx => {
      try {
        for (let applied; !this.closed && applied !== this.look;) {
          applied = this.look;
          const done = await applyLook(applied, { primaryAppHome: this.session.primaryAppHome, companionHome: appHome(),
            readTextFile, writeTextFile, themes, run, sleep: ms => cx.sleep(ms) }).catch(() => false);
          if (done || this.look !== applied) continue;
          this.look = null; // the next message of the main window tries again
          break;
        }
      } finally { this.styling = false; }
    });
  }

  // Shows the space and the terminal of the main window, so that guest panels find the same project.
  followView(view) {
    if (!view?.space || sameView(view, this.view)) return;
    this.view = view;
    this.viewDue = true;
    this.applyView();
  }

  // The spaces of another machine load some time after the window opens: render() tries again until they are here.
  applyView() {
    const view = this.view, now = viewNow();
    if (!this.viewDue || !view || !spaces().some(s => s.id === view.space)) return;
    if (now.space !== view.space && this.selected !== view) {
      this.selected = view;
      this.settle = Date.now() + SETTLE_MS;
      run("space.select", { id: view.space });
    }
    if (view.pane && !panes().some(p => p.pane === view.pane)) return;
    this.viewDue = false;
    this.settle = Date.now() + SETTLE_MS;
    if (view.pane && now.pane !== view.pane) run("pane.focus", { pane: view.pane });
  }

  // A panel here opened or focused a terminal: the main window has the terminals, so it shows that one.
  watchView(cx) {
    const now = viewNow(), before = this.seen;
    if (this.viewDue) {
      this.seen = now;
      return this.applyView();
    }
    const step = planView({ before, now, view: this.view, settling: Date.now() < (this.settle || 0), drifted: this.drifted,
      active: !!window()?.active && window().visible !== false, gone: !!before?.pane && !panes().some(p => p.pane === before.pane) });
    if (step === "wait") {
      this.drifted = true; // the timer looks again when the change that the main window asked for has ended
      return;
    }
    this.seen = now;
    this.drifted = false;
    if (step === "back") {
      this.viewDue = true;
      this.selected = null;
      this.applyView();
    } else if (step === "tell") {
      this.view = now;
      cx.spawn(() => this.tellPrimary("syncView", now));
    }
  }

  async drain(cx) {
    const result = await this.send("inbox?role=companion");
    if (!result.ok || result.helperInstanceId !== this.session.helperInstanceId) return;
    const rev = result.context?.projectRev;
    this.followView(result.context?.view);
    this.followLook(result.context?.look, cx);
    if (rev > (get("context")?.projectRev ?? -1)) {
      put("context", result.context);
      for (const [id, mode] of Object.entries(get("panelMode") || {})) {
        if (isGuest(id) && mode.reqId) continue; // its transfer does not depend on the project
        if (mode.returning) patch("panelMode", id, { ...mode, mode: "active-rw", returning: false, reqId: null, projectRev: rev });
        else if (mode.mode === "tentative-ro") this.remove(id);
        else patch("panelMode", id, { ...mode, reqId: null, projectRev: rev });
      }
      for (const id of activePanels(this.tree)) tell(id, "pd-context");
    }
    for (const cmd of result.commands) {
      if (cmd.kind === "closeCompanion") { run("window.close"); continue; }
      const { panelId, draftRevision } = cmd.payload || {};
      if (!isGuest(panelId) && cmd.projectRev !== get("context")?.projectRev) continue;
      if (!MOD_BY_PANEL_ID[panelId]) continue;
      const mode = get("panelMode")?.[panelId];
      if (cmd.kind === "placeTentative" && !findGroupOf(this.tree, panelId)) {
        if (isGuest(panelId)) {
          await this.syncGuests(); // the panel reads its settings when it starts
          patch("panelProps", panelId, cmd.payload.props || {});
        }
        await this.keepSizes();
        patch("panelMode", panelId, { mode: "tentative-ro", reqId: cmd.reqId, projectRev: cmd.projectRev, draftRevision });
        this.show(placePanel(this.tree, cmd.payload));
        if (isGuest(panelId)) patch("ready", panelId, { reqId: cmd.reqId, projectRev: cmd.projectRev,
          protocolVersion: PROTOCOL_VERSION, ok: true, draftRevision: 0 });
      } else if (cmd.kind === "prepareReturn" && mode?.mode === "active-rw") {
        const alreadyVisible = activePanels(this.tree).includes(panelId);
        this.select(panelId);
        patch("panelMode", panelId, { ...mode, reqId: cmd.reqId, projectRev: cmd.projectRev, mode: "tentative-ro", returning: true });
        if (isGuest(panelId)) await this.syncGuests();
        if (!hasDrafts(panelId)) patch("flushAck", panelId, { reqId: cmd.reqId, ok: true, draftRevision: 0 });
        patch("flushRequest", panelId, { reqId: cmd.reqId, requestedAt: Date.now() });
        if (alreadyVisible && hasDrafts(panelId)) tell(panelId, "pd-flush");
      } else if (cmd.kind === "selectPanel") this.select(panelId);
      else if (mode?.reqId === cmd.reqId) {
        if ((cmd.kind === "commitMove" && !mode.returning) || (cmd.kind === "abortReturn" && mode.returning))
          patch("panelMode", panelId, { mode: "active-rw", reqId: null, projectRev: rev, draftRevision });
        if ((cmd.kind === "abortTentative" && !mode.returning) || (cmd.kind === "commitReturn" && mode.returning))
          this.remove(panelId);
      }
    }
    if (cx) this.forward(cx);
  }

  // Herdr forgets the dragged sizes when the layout changes: put them in the tree first.
  async keepSizes() {
    try {
      this.tree = withSizes(this.tree, JSON.parse(await readTextFile(appHome() + "/layouts/.state/power-dock.json")).nodes);
    } catch {} // no size was changed
  }

  remove(id) {
    patch("panelMode", id, { mode: "suspended", reqId: null });
    this.show(removePanel(this.tree, id));
  }

  select(id) {
    const group = findGroupOf(this.tree, id);
    if (!group) return;
    this.show(selectTab(this.tree, id), group);
    tell(id, "focus");
  }

  show(tree, selectGroup) {
    const prevVisible = get("visiblePanels") || [];
    put("drag", null);
    this.tree = tree;
    put("tree", { tree, instance: this.session.helperInstanceId });
    const visible = activePanels(tree);
    put("visiblePanels", visible);
    const tabs = {};
    for (const id of visible) tabs[findGroupOf(tree, id)] = id;
    put("activeTabs", tabs);
    for (const id of prevVisible) {
      if (!visible.includes(id)) tell(id, "pd-suspend");
    }
    if (selectGroup) run("layout.select", { stack: selectGroup + "-stack", child: "pd-panel-" + tabs[selectGroup] });
    else run("layout.set", { layout: toHerdrLayout(tree, { panelProps: get("panelProps") || {},
      core: this.core && !(shared("herdr-mods.disabled") || []).includes("powermods-core") }) });
  }

  processAction(action, cx) {
    const { panelId, groupId, mode, target } = action;
    put("uiAction", null);
    if (action.action === "close-companion") run("window.close");
    if (action.action === "select-tab") this.select(panelId);
    const change = { reorder: () => reorderTab(this.tree, groupId, panelId, action.targetPanelId),
      swap: () => swapSides(this.tree, groupId),
      place: () => placePanel(this.tree, { panelId, targetGroupId: groupId, mode }) }[action.action];
    if (change) cx.spawn(async () => { await this.keepSizes(); this.show(change()); });
    if (action.action === "return") {
      const command = { id: action.id, reqId: action.id, kind: "prepareReturn",
        ts: Date.now(), projectRev: get("context")?.projectRev, payload: { panelId, target } };
      cx.spawn(async cx => { await this.send("command", { to: "primary", command }); cx.notify(); });
    }
  }

  forward(cx) {
    for (const [panelId, mode] of Object.entries(get("panelMode") || {})) {
      if (!mode.reqId || this.sent.has(mode.reqId)) continue;
      const reply = get(mode.returning ? "flushAck" : "ready")?.[panelId];
      if (reply?.reqId !== mode.reqId || (!mode.returning && reply.projectRev !== mode.projectRev)) continue;
      this.sent.add(mode.reqId);
      if (this.sent.size > 64) this.sent.delete(this.sent.values().next().value);
      const ack = { ...reply, panelId, groupId: findGroupOf(this.tree, panelId), projectRev: mode.projectRev, ts: Date.now(),
        kind: !reply.ok ? "error" : mode.returning ? "returnReady" : "ready" };
      cx.spawn(async cx => { await this.send("ack", { to: "primary", ack }); cx.notify(); });
    }
  }

  render(cx) {
    if (kitOff()) return offView();
    if (this.p.role === "bar" && this.rpc) {
      const action = get("uiAction");
      if (action) this.processAction(action, cx);
      this.forward(cx);
      this.watchView(cx);
    }
    return renderSurface(this);
  }

  close() {
    this.closed = true;
    this.rpc?.dispose();
    if (this.p.role === "notice" && !this.answered) this.action("dismiss-notice", {}, true);
  }
}
