import { PROTOCOL_VERSION } from "./protocol.js";

export const companionContext = (propsObj, get) =>
  propsObj?.powerDockRole === "companion" ? get("power-dock.context") : null;

export const panelOwnership = (panelId, get) => get("power-dock.routing")?.panels?.[panelId];

export const draftsDir = (home, get) =>
  (get("power-dock.primaryAppHome") || home).replace(/[\\/]+$/, "") + "/data/power-dock/drafts";

export function blockById(tree, id) {
  if (tree?.id === id) return tree;
  for (const child of tree?.children || []) {
    const found = blockById(child, id);
    if (found) return found;
  }
  return null;
}

export function isPanelSuspended(options) {
  const { panelId, propsObj: p, sharedGet: get, layoutTree, windowVisible } = options;
  if (p?.overlay || p?.modal || p?.openFile || (p?.folder && p.powerDockRole !== "companion")) return false;
  if (p?.powerDockRole === "companion") {
    return windowVisible === false || !(get("power-dock.visiblePanels") || []).includes(panelId) ||
      get("power-dock.panelMode")?.[panelId]?.mode === "suspended";
  }
  const body = blockById(layoutTree, "panel-body");
  if (!body) return false;
  const changes = panelId === "changes" && blockById(body, "changes");
  return panelOwnership(panelId, get)?.owner === "companion" || !!blockById(layoutTree, "panel")?.hidden ||
    body.active !== panelId || !!(changes?.type === "stack" && changes.active !== "git-changes");
}

/** While a dialog shows the panel, the hidden copy in the side panel must not answer a flush: the dialog has the text. */
export function dialogHasDraft(panelId, propsObj, get) {
  const dialog = get("kanban.panelDialog");
  return !propsObj?.modal && propsObj?.powerDockRole !== "companion" && dialog?.panel === panelId &&
    (panelId !== "changes" || (dialog.active || "git-changes") === "git-changes");
}

export class WatchTracker {
  constructor() { this.handles = new Set(); }
  activeCount() { return this.handles.size; }
  cancelAll() {
    for (const handle of this.handles) handle.cancel();
    this.handles.clear();
  }
  async wait(watch, folder) {
    if (this.handles.size >= 64) return null;
    let handle;
    try {
      handle = watch(folder);
      this.handles.add(handle);
      const events = await handle;
      return this.handles.has(handle) ? events : null;
    } catch {
      // Herdr can reclaim an idle watch. The active panel's refresh timer retries.
      return null;
    } finally {
      this.handles.delete(handle);
    }
  }
}

export function publishReady({ panelId, sharedGet, sharedSet, projectRev, ok, code, draftRevision = 0, runFn }) {
  const mode = sharedGet("power-dock.panelMode")?.[panelId];
  if (mode?.mode !== "tentative-ro" || mode.returning || !mode.reqId || mode.projectRev !== projectRev) return;
  const all = sharedGet("power-dock.ready") || {};
  if (all[panelId]?.reqId === mode.reqId) return;
  sharedSet("power-dock.ready", { ...all, [panelId]: { reqId: mode.reqId,
    projectRev, protocolVersion: PROTOCOL_VERSION, ok, code, draftRevision } });
  runFn?.("power-dock.forward");
}

export function shouldDiscardRead(startedRev, currentProjectRev) {
  return startedRev !== currentProjectRev;
}

export function unsupportedContextNotice(context) {
  if (context?.supported) return null;
  if (context?.reason === "wsl") return "WSL projects are unavailable in PowerDock. Choose a local Windows or SSH project.";
  return "Choose a local Windows or SSH project in the main window.";
}

export function formatRecoveryBanner(record, conflict = false) {
  const target = record.targetRel || "Git commit message";
  const base = record.baseHash || record.baseHead || "unknown";
  return (conflict ? "The file changed on disk. Review both versions. " : "Unsaved draft · ") +
    [(record.machine ? record.machine + ": " : "") + record.worktree, target, new Date(record.updatedAt).toLocaleString(), "Base " + base.slice(0, 12)].join(" · ");
}
