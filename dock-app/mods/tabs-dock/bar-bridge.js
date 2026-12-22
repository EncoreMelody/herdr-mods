import { MOD_BY_PANEL_ID, classifyContext, hashId, isGuest, projectId } from "./protocol.js";

export function atEvent(e) {
  const p = e?.position;
  return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : "pointer";
}

export function block(root, id) {
  if (root?.id === id) return root;
  for (const child of root?.children || []) {
    const hit = block(child, id);
    if (hit) return hit;
  }
}

export const powerDockOff = disabled => Array.isArray(disabled) && disabled.includes("power-dock");
export const panelKey = id => ["group-git", "git-changes"].includes(id) ? "changes" : id;
// The children of the Git stack of the side panel.
const GIT_CHILD = { changes: "git-changes", repos: "git-dashboard", prs: "git-pull-requests" };
const own = (map, id) => Object.prototype.hasOwnProperty.call(map, id) ? map[id] : undefined;
const gitStack = root => {
  const node = block(root, "panel-body")?.children?.find(c => c.id === "changes");
  return node?.type === "stack" ? node : null;
};

export function panelBlock(root, id) {
  const child = own(GIT_CHILD, id);
  return (child && gitStack(root)?.children.find(c => c.id === child)) ||
    block(root, "panel-body")?.children?.find(c => c.id === id && !(child && c.type === "stack"));
}

export const powerDockReady = (mods, disabled) => !powerDockOff(disabled) && !!mods?.has("power-dock");

export function isPowerDockEligible(id, options) {
  const { root, mods, disabled, routing, entries } = options;
  const mod = own(MOD_BY_PANEL_ID, id);
  if (!mod || disabled?.includes(mod) || !powerDockReady(mods, disabled) || !mods.has(mod)) return false;
  // A guest needs only its entry in dock/panels.json: a tab entry has no block in the layout.
  if (isGuest(id)) return !!entries?.some(e => e.id === id && e.mod === mod && e.opens !== "command");
  const node = panelBlock(root, id);
  if (!node || node.hidden) return false;
  return node.content?.mod === mod || (id === "changes" && node.content?.props?.role === "moved-placeholder" &&
    routing?.panels?.changes?.owner === "companion");
}

/** The panel that a title row shows. `child`: the shown child of the Git stack. */
export const shownPanel = (id, child) =>
  id === "changes" ? Object.keys(GIT_CHILD).find(key => GIT_CHILD[key] === child) || id : id;

// The title rows are other copies of the bar, with no list of entries: the bar tells them which panels can move.
export function publishMovable(api, options) {
  const ids = Object.keys(MOD_BY_PANEL_ID).filter(id => isPowerDockEligible(id, options) &&
    (options.routing?.panels?.[id]?.state || "local") === "local");
  if (JSON.stringify(api.shared("power-dock.movable") || []) !== JSON.stringify(ids)) api.setShared("power-dock.movable", ids);
}

/** True when the title row of `id` shows the button that moves the panel to PowerDock. */
export const canMove = (api, id) => !!api.shared("power-dock.movable")?.includes(id);

// The dialog and the stack show a Git panel as a child of "changes".
const dialogShows = (dialog, id) => own(GIT_CHILD, id) && dialog?.panel === "changes" ?
  (dialog.active || "git-changes") === GIT_CHILD[id] : dialog?.panel === id;

export function visiblePanel(api, id) {
  if (dialogShows(api.shared("kanban.panelDialog"), id)) return true;
  const root = api.layout(), body = block(root, "panel-body");
  if (block(root, "panel")?.hidden) return false;
  const git = own(GIT_CHILD, id) && gitStack(root);
  return git ? body.active === "changes" && git.active === GIT_CHILD[id] : body?.active === id;
}

export function panelStatusLabel(panel) {
  return ({ "in-companion": "In companion", "moving-to-companion": "Moving…",
    "moving-to-primary": "Returning…", uncertain: "Uncertain" })[panel?.state] || "";
}

// Cleanup Dash and Pull requests are tabs of the Git panel, with no button: the menu of Git has their actions.
const gitTabActions = options => ["repos", "prs"].filter(id => isPowerDockEligible(id, options)).flatMap(id => {
  const label = options.entries.find(e => e.id === id).label, p = options.routing?.panels?.[id];
  if (p?.reqId) return [{ panelId: id, action: "cancel", label: "Cancel transfer: " + label }];
  if (p?.owner === "companion") return [{ panelId: id, action: "return", label: "Return " + label }];
  return [{ panelId: id, action: "move-tab", label: label + " in PowerDock" }];
});

export function buildPlacementMenu(panelId, options) {
  const actions = placementActions(panelId, options);
  return panelId === "changes" ? [...actions, ...gitTabActions(options)] : actions;
}

function placementActions(panelId, options) {
  if (!isPowerDockEligible(panelId, options)) return [];
  const p = options.routing?.panels?.[panelId];
  const item = (action, label) => ({ panelId, action, label });
  if (p?.state === "uncertain") return [item("retry", "Check location"), item("open-local", "Open locally")];
  if (p?.reqId) return [item("cancel", "Cancel transfer")];
  if (p?.owner === "companion") return [item("focus", "Focus in companion"), item("return", "Return to main window"),
    { ...item("return", "Return as a dialog"), target: "dialog" }];
  return [item("move-tab", "Move to PowerDock as a tab"), item("move-beside", "Move beside"),
    item("move-below", "Move below"), ...(p?.error ? [item("retry", "Retry move"), item("open-local", "Open locally")] : [])];
}

export const uid = () => Date.now() + "-" + Math.random().toString(36).slice(2);
export function dispatchPowerDockAction(api, action) {
  api.setShared("power-dock.barAction", { ...action, id: uid(), at: Date.now() });
}

/** Opens a local panel in the companion, for the "PowerDock" open mode. False: the bar opens it itself. */
export function openInPowerDock(api, panelId, options) {
  if (!isPowerDockEligible(panelId, options)) return false;
  // Files, Specs and Git cannot show a WSL project there.
  if (!isGuest(panelId) && !liveContext(api).supported) return false;
  dispatchPowerDockAction(api, { panelId, action: "move-tab", direct: true });
  return true;
}

/** The placeholder of a Git stack child (Cleanup Dash, Pull requests) while the companion shows it, else null. */
export const movedContent = (api, id) => {
  if (powerDockOff(api.shared("herdr-mods.disabled")) ||
      api.shared("power-dock.routing")?.panels?.[id]?.owner !== "companion") return null;
  return { mod: "power-dock", props: { role: "moved-placeholder", panelId: id } };
};

export function focusOrTogglePanel(api, panelId) {
  const p = api.shared("power-dock.routing")?.panels?.[panelId];
  if (!p || p.state === "local" || powerDockOff(api.shared("herdr-mods.disabled"))) return false;
  if (!p.reqId) dispatchPowerDockAction(api, { panelId, action: p.state === "uncertain" ? "retry" : "focus" });
  return true;
}

export function liveContext(api) {
  const f = api.focused(), space = api.spaces().find(s => s.active);
  const pane = f?.pane ? api.panes().find(p => p.pane === f.pane) : null;
  // As in the panels: a peek (no pane) can show a terminal of another machine than the space.
  const machine = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) :
    pane?.machine ?? space?.machine ?? null;
  const context = classifyContext({ machine, cwd: pane?.cwd || f?.cwd, wsl: api.settings().wsl });
  // `view` is what the main window shows. Guest panels find their project from it.
  return { ...context, projectHash: context.supported ? hashId(projectId(context.cwd, context.machine)) : null,
    view: { space: space?.id ?? null, pane: f?.pane ?? null } };
}

// Apply a reversible change to the repository child only. Layouts may use different props.
export function reconcileGit(api, root, state, barName) {
  const panel = state.panels.changes, name = api.shared("layout");
  const target = panelBlock(root, "changes"), content = target?.content;
  const saved = panel.originalContentByLayout || {};
  const placeholder = content?.mod === "power-dock" && content.props?.role === "moved-placeholder";
  let replacement;
  if (panel.owner === "companion" && content?.mod === "git-client") {
    panel.originalContentByLayout = { ...saved, [name]: content };
    api.setShared("power-dock.routing", state);
    replacement = { mod: "power-dock", props: { role: "moved-placeholder", panelId: "changes",
      ...(barName ? { targetBar: barName } : {}) } };
  } else if (panel.owner === "primary" && placeholder) {
    replacement = saved[name] || { mod: "git-client" };
  } else return false;
  const tree = JSON.parse(JSON.stringify(root));
  panelBlock(tree, "changes").content = replacement;
  api.run("layout.set", { layout: tree });
  return true;
}

// A tab entry of dock/panels.json (Insights) shows in a tab of the space.
const viewPane = (api, mod) => {
  const tabs = new Set((api.spaces().find(s => s.active)?.tabs || []).map(tab => tab.id));
  return api.panes().find(p => p.mod === mod && tabs.has(p.tab));
};

function switchView(api, entry, show) {
  const pane = viewPane(api, entry.mod);
  if (!show) {
    if (pane && api.panes().filter(p => p.tab === pane.tab).length === 1)
      api.run("tab.close", { id: pane.tab, confirmed: true });
    return;
  }
  if (pane) api.run("pane.focus", { pane: pane.pane });
  else api.run("tab.new", { name: entry.name, mod: entry.mod });
  // The Kanban layout shows tabs in its Terminals view.
  if (block(api.layout(), "tabs-view")) api.run("layout.select", { stack: "view", child: "tabs-view" });
}

export function switchLocal(api, id, show, entries) {
  const entry = isGuest(id) && entries?.find(e => e.id === id);
  const dialog = api.shared("kanban.panelDialog"), visible = visiblePanel(api, id);
  if (!show && dialogShows(dialog, id)) {
    api.closeOverlay(dialog.id);
    api.setShared("kanban.panelDialog", null);
  }
  if (entry?.opens === "tab") return switchView(api, entry, show);
  const git = own(GIT_CHILD, id) && gitStack(api.layout());
  if (!show && visible) {
    if (!git && id !== "changes" && block(api.layout(), "panel-body")?.active === id) api.run("layout.hide", { id: "panel" });
  }
  if (show) {
    if (git) api.run("layout.select", { stack: "changes", child: GIT_CHILD[id] });
    api.run("layout.select", { stack: "panel-body", child: git ? "changes" : id });
    api.run("layout.show", { id: "panel" });
    if (!isGuest(id)) api.run(MOD_BY_PANEL_ID[id] + ".focus");
  }
}

export function renderPinMenu(view, t, ui) {
  const { id, pinned, actions = [], pinnable = true } = view.props;
  const rows = [...(pinnable ? [{ pin: true, label: view.s(pinned ? "unpinFromBar" : "pinToBar") }] : []), ...actions];
  const choose = index => {
    if (view.overlay) ui.api.closeOverlay(view.overlay);
    if (rows[index].pin) (pinned ? ui.unpinPanel : ui.pinPanel)(id);
    else dispatchPowerDockAction(ui.api, rows[index]);
  };
  return ui.v_flex().id("pin-menu-root").w_full().p(ui.pad).track_focus(view.handle)
    .on_key_down((e, cx) => {
      const key = e.keystroke?.key ?? e.key;
      if (["up", "down", "tab"].includes(key)) {
        const delta = key === "up" || e.modifiers?.shift ? -1 : 1;
        view.cursor = (view.cursor + delta + rows.length) % rows.length;
        cx.notify();
      } else if (["enter", "return", "space"].includes(key)) choose(view.cursor);
      else return;
      cx.stop_propagation();
    }).children(rows.map((item, i) => ui.h_flex().id("pin-action-" + i).w_full().h(ui.height)
      .px(10).gap(9).items_center().rounded(6).cursor_pointer().text_size(12.5).text_color(t.foreground)
      .when(view.cursor === i, e => e.bg(t.raised)).hover(s => s.bg(t.hover))
      .on_click((_, cx) => { cx.stop_propagation(); choose(i); })
      .when(Boolean(item.pin), e => e.child(ui.svg("mods/" + ui.name + "/" + (pinned ? "pin-off" : "pin") + ".svg")
        .size(14).text_color(t.accent))).child(item.label)));
}
