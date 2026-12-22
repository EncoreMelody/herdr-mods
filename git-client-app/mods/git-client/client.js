// The Git panel: the tabs, the branch bar (fetch, pull, push) and the tab that shows. The History
// tab reads the repository (one watcher, one timer) and tells the Changes tab after every read.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, h_resizable, v_resizable, resizable_panel } from "gpui-base";
import { dialogHasDraft, isPanelSuspended, companionContext, publishReady, unsupportedContextNotice } from "./panel-bridge.js";
import { checking, layout, window as appWindow, spaces, panes, focused, exec, theme, settings, props, shared, setShared, openOverlay, closeOverlay, nextCommand, notify, run } from "herdr";
import { READ, menuFor, menuHeight } from "./git.js";
import { perform, openDialog, atEvent } from "./act.js";
import { icon } from "./menu.js";
import { countBadge, noteViewport } from "./ui.js";
import { viewAllFiles } from "./filelist.js";
import { History } from "./history.js";
import { Changes } from "./changes.js";
import { Branches } from "./branches.js";
import { Stash } from "./stash.js";
import { FileView } from "./fileview.js";
import { Submodules } from "./submodules.js";
import { Sidebar } from "./sidebar.js";
import { PullRequests } from "./prs.js";
import { samePath } from "./refs.js";

// The mods-hub can turn this mod off (shared "herdr-mods.disabled", a list of mod names). Then the mod draws
// nothing, closes its dialog and skips its timed work. The bars hide its blocks and buttons.
const kitOff = () => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes("git-client"); };
const offView = () => { const o = props()?.overlay; if (o) closeOverlay(o); return div(); };

// A folder on another machine: a server icon and the machine name, in a hue that no agent status uses.
// (The same chip as in the tabs-dock and kanban bars.)
const machineChip = (t, machine) => {
  const color = t.ansi5 || t.accent;
  const tint = /^#[0-9a-f]{6}$/i.test(color || "") ? (a) => color + a : () => color;
  return h_flex().id("machine-chip").h(20).px(7).gap(4).flex_none().max_w(140).items_center().rounded(6).text_size(11)
    .bg(tint("26")).border_1().border_color(tint("66")).text_color(color)
    .tooltip(`On ${machine}`)
    .child(svg("mods/workspace-chrome/server.svg").size(11).flex_none())
    .child(div().truncate().child(machine));
};
const lastPart = (path) => String(path ?? "").replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || "";
// The repository of a checkout. A linked worktree is named for its branch, so its name comes from the shared
// git folder (git rev-parse --git-common-dir): "D:/x/repo/.git" is "repo", a bare "D:/x/repo.git" is "repo".
// A submodule's shared folder is in its parent's .git/modules: it keeps its own folder name.
const repoOf = (root, commonDir) => {
  const own = lastPart(root) || "repo";
  const norm = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
  const top = norm(root), raw = norm(commonDir || ".git");
  const dir = /^([a-zA-Z]:)?\//.test(raw) ? raw : `${top}/${raw}`;
  const worktree = Boolean(top) && dir.toLowerCase() !== `${top}/.git`.toLowerCase() && !/\/\.git\/modules\//i.test(dir);
  if (!worktree) return { name: own, worktree: false };
  const name = /\/\.(git|bare)$/i.test(dir) ? lastPart(dir.replace(/\/[^/]+$/, "")) : lastPart(dir).replace(/\.git$/i, "");
  // The main checkout: the folder that holds ".git". A bare repository has none.
  const mainRoot = /\/\.git$/i.test(dir) ? dir.replace(/\/\.git$/i, "") : null;
  return { name: name || own, worktree: Boolean(name) && name !== own, folder: own, mainRoot };
};
// The repository chip: a folder icon and the name in large bold text, so the person sees at once which repository
// shows. In a linked worktree, a small "worktree" tag follows the name of the main repository.
const repoChip = (t, id, repo, tip, maxW, onClick = null) => h_flex().id(id).h(26).px(9).gap(6).flex_none().max_w(maxW).items_center().rounded(6)
  .text_color(t.foreground).tooltip(tip)
  .when(Boolean(onClick), (e) => e.cursor_pointer().hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => onClick(cx)))
  .child(svg(icon("folder")).size(14).flex_none().text_color(t.accent))
  .child(div().min_w(0).truncate().text_size(14).font_bold().child(repo.name))
  .when(Boolean(repo.worktree), (e) => e.child(div().flex_none().px(5).rounded(4).border_1().border_color(t.border)
    .text_size(10.5).text_color(t.muted).child("worktree")));
const repoTip = (root, repo) => (repo.worktree
  ? `Worktree ${root} of ${repo.name}${repo.mainRoot ? `. Click: open the main repository ${repo.mainRoot} here` : ""}`
  : root);
// The dialog that shows this panel: its own overlay, or the dock's panel dialog; null in the side panel.
const dialogId = () => props()?.overlay ?? shared("kanban.panelDialog")?.id ?? null;
// A dialog of this mod's own (not a panel dialog of the dock, whose title row has its own ×): the tab bar shows an ×.
const ownDialog = () => { const o = props()?.overlay; return o && shared("kanban.panelDialog")?.id !== o ? o : null; };

const TABS = [
  { id: "changes", label: "Changes", icon: "changes" },
  { id: "history", label: "History", icon: "history" },
  { id: "branches", label: "Branches", icon: "branch" },
  { id: "stash", label: "Stash", icon: "stash" },
  { id: "submodules", label: "Submodules", icon: "package" },
];
// Preferences of the Settings tab of PowerMods.
const pullMode = () => (["config", "ff-only", "rebase", "merge"].includes(shared("git-client.pull")) ? shared("git-client.pull") : "config");
const prune = () => shared("git-client.prune") !== false;
const NARROW = 380, WIDE = 820;
const KEY_SIDEBAR_W = "git-client.sidebarWidth";
const KEY_SIDEBAR_COLLAPSED = "git-client.sidebarCollapsed";
const KEY_CHANGES_H = "git-client.changesHeight";
const KEY_INSP_LEFT_W = "git-client.inspectorLeftWidth";
// Where the wide inspector (changed files, commit details, stash) sits: under the graph, or a column at its right.
const KEY_INSP_POS = "git-client.inspectorPosition", KEY_INSP_W = "git-client.inspectorWidth", KEY_INSP_TOP = "git-client.inspectorTopHeight";

export class Client {
  init(given, cx) {
    this.props = props() || given || {};
    this.companion = this.props.powerDockRole === "companion";
    this.projectRev = companionContext(this.props, shared)?.projectRev;
    this.folder = props()?.folder ?? null;
    this.folderOn = props()?.on ?? null;
    this.tab = TABS.some((t) => t.id === props()?.tab) ? props().tab : "changes";
    this.isModal = Boolean(props()?.modal || props()?.overlay || shared("kanban.panelDialog")?.panel === "changes");
    this.typing = false; this.width = 400; this.height = 600;
    this.focusPane = "graph";
    this.refreshing = false;
    this.inspector = null; this.inspectorGen = 0; this.inspectorAutoSet = false; this.pendingSubFocus = null;
    const uid = Math.random().toString(36).slice(2);
    this.wideSplitId = `gc-wide-${uid}`;
    this.wideSplitGen = 0;
    this.wasSidebarCollapsed = this.sidebarCollapsed();
    this.inspectorSplitId = `gc-insp-${uid}`;
    this.changesSplitId = `gc-chg-${uid}`;
    this.stashSplitId = `gc-sta-${uid}`;
    this.handle = cx.focus_handle();
    // The Unified / Split choice of changes-split, once, so the Settings tab shows the same.
    const old = shared("changes-split.view");
    if (shared("git-client.view") == null && (old === "split" || old === "unified")) setShared("git-client.view", old);
    this.seenShow = shared("git-client.show")?.at;
    this.history = new History(this); this.changes = new Changes(this);
    this.branches = new Branches(this); this.stash = new Stash(this); this.fileView = new FileView(this);
    this.submodules = new Submodules(this); this.sidebar = new Sidebar(this); this.prs = new PullRequests(this);
    // Submodules opened in the client, the last one shown; Back goes to the one before.
    this.subs = [];
    // Another checkout of the repository shown in place of the terminal's folder ({ cwd, on, base }): the main
    // repository or a worktree. It ends with Back, or when the terminal focus moves (base is the location then).
    this.jump = null;
    this.changes.init(cx); this.branches.init(cx); this.stash.init(cx); this.submodules.init(cx); this.sidebar.init(cx); this.prs.init(cx); this.history.init(cx);
    if (checking()) return;
    if (this.isModal) {
      cx.timer.after(50, () => { if (!this.isTyping()) this.handle.focus(); });
    }
    // git-client.<tab>, .commit, .fetch, .pull, .push, .refresh, .split, .unified, .toggle, .toggle-sidebar.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand());
        if (c === "pd-flush") { this.observeFlush(cx); cx.notify(); continue; }
        if (c === "pd-suspend") { if (this.isSuspended()) { this.history.suspend(); this.prs.stopPolling(); } cx.notify(); continue; }
        if (c === "pd-context") {
          if (this.isSuspended()) { this.history.suspend(); this.prs.stopPolling(); }
          else {
            const rev = companionContext(this.props, shared)?.projectRev;
            if (rev !== undefined && (rev !== this.projectRev || this.loadedRev !== rev)) {
              this.projectRev = rev;
              this.loadedRev = null;
              this.history.sync(cx);
            }
            if (!this.companion && !this.history.poll) this.history.startTimers(cx);
          }
          cx.notify();
          continue;
        }
        if (!this.isSuspended() && !this.locked()) { if (c === "focus") this.handle.focus(); else this.command(c, cx); }
        cx.notify();
      }
    });
  }

  isWide() { return this.width >= WIDE; }
  // The files filter that shows now: of the Changes lists, or of the shown commit or comparison.
  fileFilter() {
    const h = this.history, wide = this.isWide();
    if (this.fileView.path) return null;
    if (wide ? this.inspector === "changes" : this.tab === "changes") return h.files?.length ? this.changes.fileFilter : null;
    if (wide ? this.inspector !== "commit" : this.tab !== "history" || h.diff) return null;
    if (!(h.selected || h.compare) || !h.details?.files) return null;
    // View all files shows the field on a commit with no changed files too.
    const all = !h.compare && h.vertical() && viewAllFiles() && h.allFiles?.hash === h.selected && h.allFiles.paths.length > 0;
    return h.details.files.length || all ? h.fileFilter : null;
  }

  isTyping() { return Boolean(this.typing || this.fileFilter()?.typing || this.history.typing || this.branches.typing || (!this.sidebarCollapsed() && this.sidebar.typing)); }

  sidebarCollapsed() { return shared(KEY_SIDEBAR_COLLAPSED) === true; }

  setSidebarCollapsed(collapsed, cx, { notify = true } = {}) {
    const next = Boolean(collapsed);
    const prev = this.sidebarCollapsed();
    setShared(KEY_SIDEBAR_COLLAPSED, next);
    if (next) {
      this.sidebar.typing = false;
      if (this.focusPane !== "inspector") this.focusPane = "graph";
      this.handle.focus();
      cx.timer.after(40, () => { if (!this.isTyping()) this.handle.focus(); });
    } else {
      if (prev) this.wideSplitGen++;
      if (this.branches.dirty) this.branches.reload(cx, true);
      if (this.submodules.dirty) this.submodules.reload(cx, true);
      if (this.sidebar.open.prs && !this.prs.loaded) this.prs.ensureLoaded(cx);
    }
    this.wasSidebarCollapsed = next;
    if (notify) cx.notify();
  }

  toggleSidebar(cx) {
    this.setSidebarCollapsed(!this.sidebarCollapsed(), cx);
  }

  sidebarWidth() {
    const w = Number(shared(KEY_SIDEBAR_W));
    return Number.isFinite(w) && w >= 200 ? Math.min(440, Math.round(w)) : 268;
  }
  saveSidebarWidth(px) {
    if (Number.isFinite(px) && px >= 200) setShared(KEY_SIDEBAR_W, Math.min(440, Math.round(px)));
  }

  inspectorLeftWidth() {
    const w = Number(shared(KEY_INSP_LEFT_W));
    return Number.isFinite(w) && w >= 220 ? Math.min(580, Math.round(w)) : 330;
  }
  saveInspectorLeftWidth(px) {
    if (Number.isFinite(px) && px >= 220) setShared(KEY_INSP_LEFT_W, Math.min(580, Math.round(px)));
  }

  inspectorRight() { return shared(KEY_INSP_POS) === "right"; }
  setInspectorRight(right) { this.inspectorGen++; setShared(KEY_INSP_POS, right ? "right" : "bottom"); }
  inspectorWidth() {
    const w = Number(shared(KEY_INSP_W)), max = Math.max(320, Math.round((this.width ?? 1200) * 0.6));
    return Number.isFinite(w) && w >= 280 ? Math.min(max, Math.round(w)) : Math.min(max, 440);
  }
  saveInspectorWidth(px) { if (this.inspector && Number.isFinite(px) && px >= 280) setShared(KEY_INSP_W, Math.round(px)); }
  // In the right column: the height of the top part (files or details), the diff below it.
  inspectorTopHeight() {
    const h = Number(shared(KEY_INSP_TOP)), avail = Math.max(260, (this.height ?? 600) - 160);
    return Number.isFinite(h) && h >= 120 ? Math.min(avail, Math.round(h)) : Math.max(160, Math.round(avail * 0.45));
  }
  saveInspectorTopHeight(px) { if (Number.isFinite(px) && px >= 120) setShared(KEY_INSP_TOP, Math.round(px)); }
  // An inspector's two parts: side by side under the graph, one above the other in the right column.
  // `first` is files and details (its edge between the parts is drawn here), `second` the diff.
  inspectorSplit(id, first, second, t, { firstMax = 580, secondMin = 260 } = {}) {
    if (this.inspectorRight()) {
      return v_resizable(`${id}-v-${this.inspectorGen}`).size_full()
        .on_resize((sizes) => this.saveInspectorTopHeight(sizes?.[0]))
        .child(resizable_panel().size(this.inspectorTopHeight()).size_range(120).child(first.border_r(0).border_b(1).border_color(t.border)))
        .child(resizable_panel().size_range(120).child(second));
    }
    return h_resizable(id).size_full()
      .on_resize((sizes) => this.saveInspectorLeftWidth(sizes?.[0]))
      .child(resizable_panel().size(this.inspectorLeftWidth()).size_range(240, firstMax).child(first))
      .child(resizable_panel().size_range(secondMin).child(second));
  }

  inspectorHeight() {
    const avail = Math.max(240, this.height - 40);
    if (this.inspector === "changes") {
      const h = Number(shared(KEY_CHANGES_H));
      return Number.isFinite(h) && h >= 180 ? Math.min(avail - 120, Math.round(h)) : Math.max(200, Math.round(avail * 0.52));
    }
    const h = Number(shared("git-client.detailsHeight"));
    return Number.isFinite(h) && h >= 150 ? Math.min(avail - 120, Math.round(h)) : Math.max(160, Math.round(avail * 0.42));
  }
  saveInspectorHeight(px) {
    if (!this.inspector || !Number.isFinite(px) || px < 150) return;
    if (this.inspector === "changes") setShared(KEY_CHANGES_H, Math.round(px));
    else setShared("git-client.detailsHeight", Math.round(px));
  }

  openInspector(kind, cx, { notify = true, focus = null } = {}) {
    const wasOpen = Boolean(this.inspector), wasChanges = this.inspector === "changes", nextChanges = kind === "changes";
    this.inspector = kind;
    this.inspectorAutoSet = true;
    if (focus) this.focusPane = focus;
    if (!wasOpen || wasChanges !== nextChanges) this.inspectorGen++;
    if (notify) cx.notify();
  }

  closeInspector(cx) {
    if (!this.inspector) return;
    this.inspector = null;
    this.focusPane = "graph";
    if (this.history.selected || this.history.compare) this.history.clearSelection();
    cx.notify();
  }

  off() { return kitOff(); }
  isSuspended() {
    return checking() || kitOff() || appWindow()?.visible === false ||
      isPanelSuspended({ panelId: "changes", propsObj: this.props, layoutTree: layout(),
        sharedGet: shared, windowVisible: appWindow()?.visible }) ||
      (this.companion && !companionContext(this.props, shared)?.supported);
  }

  locked() {
    if (this.isSuspended()) return true;
    if (this.companion) return shared("power-dock.panelMode")?.changes?.mode !== "active-rw" ||
      this.projectRev !== companionContext(this.props, shared)?.projectRev || this.loadedRev !== this.projectRev;
    return this.flushLock || shared("power-dock.routing")?.panels?.changes?.state === "uncertain";
  }

  observeFlush(cx) {
    const request = shared("power-dock.flushRequest")?.changes;
    const mode = shared("power-dock.panelMode")?.changes;
    const pending = this.companion ? mode?.returning && mode.reqId : shared("power-dock.routing")?.panels?.changes?.reqId;
    this.flushLock = !!pending && request?.reqId === pending;
    if (!this.flushLock || this.lastFlush === pending || (this.isSuspended() && dialogHasDraft("changes", this.props, shared))) return;
    this.lastFlush = pending;
    cx.spawn(async cx => {
      const result = await this.changes.flushDraft(true);
      if (shared("power-dock.flushRequest")?.changes?.reqId !== pending) return;
      setShared("power-dock.flushAck", { ...shared("power-dock.flushAck"), changes: {
        reqId: pending, ok: result.ok, draftRevision: result.revision || 0, code: result.code } });
      if (this.companion) run("power-dock.forward");
      cx.notify();
    });
  }

  async close() {
    this.history.suspend();
    this.prs.stopPolling();
    await this.changes?.dispose?.();
  }

  // The repository of the panel: props.folder (a pane), else the focused pane's folder and machine.
  location() {
    const sub = this.subs[this.subs.length - 1];
    if (sub) return { cwd: sub.cwd, on: sub.on };
    if (this.jump) return { cwd: this.jump.cwd, on: this.jump.on };
    return this.baseLocation();
  }

  // The folder that the panel shows without a jump: props.folder, else the focused terminal's.
  baseLocation() {
    if (this.companion) {
      const context = companionContext(this.props, shared);
      return { cwd: context?.cwd, on: context?.machine ?? null, projectRev: this.projectRev };
    }
    if (this.folder) return { cwd: this.folder, on: this.folderOn };
    const space = spaces().find((s) => s.active), f = focused();
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
    return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
  }

  ctx() { return this.history.ctx; }
  onRead(cx, target = "full") {
    if (this.isSuspended() || this.history.key() !== this.history.context) return;
    if (this.companion && this.projectRev !== companionContext(this.props, shared)?.projectRev) return;
    this.changes.reload(cx);
    this.loadedRev = this.projectRev;
    if (this.companion) {
      const ok = ["ready", "empty"].includes(this.history.state);
      publishReady({ panelId: "changes", sharedGet: shared, sharedSet: setShared, projectRev: this.projectRev,
        ok, code: ok ? undefined : "NOT_FOUND", runFn: run });
    }
    if (target === "full" || target === "stash") this.stash.reload(cx);
    if (target === "full") this.branches.reload(cx, this.isWide());
    if (target === "full" || target === "submodules") this.submodules.reload(cx, this.isWide());
    this.prs.syncTarget();
    if (target === "full" && (this.prs.isSectionOpen() || this.history.lastActionType?.startsWith?.("pr"))) {
      this.prs.reload(cx, { force: true });
    }
    if (this.history.context !== this.lastAutoContext) {
      this.lastAutoContext = this.history.context;
      this.inspectorAutoSet = false;
    }
    const repoReady = this.history.state === "ready" || this.history.state === "empty";
    if (this.isWide() && repoReady) {
      if (this.pendingSubFocus && this.history.files.some((f) => f.path === this.pendingSubFocus)) {
        const path = this.pendingSubFocus;
        this.pendingSubFocus = null;
        this.inspectorAutoSet = true;
        this.openInspector("changes", cx);
        this.changes.focusPath(path, cx);
      } else if (!this.inspectorAutoSet) {
        this.inspectorAutoSet = true;
        if (this.history.files.length > 0) this.openInspector("changes", cx);
        else if (this.inspector === "changes") this.inspector = null;
      }
    }
  }

  onWideEnter(cx) {
    if (this.branches.dirty) this.branches.reload(cx, true);
    if (this.submodules.dirty) this.submodules.reload(cx, true);
    if (!this.sidebarCollapsed() && this.sidebar.open.prs && !this.prs.loaded) this.prs.ensureLoaded(cx);
    const repoReady = this.history.state === "ready" || this.history.state === "empty";
    if (repoReady && !this.inspectorAutoSet) {
      this.inspectorAutoSet = true;
      if (this.history.files.length > 0) this.openInspector("changes", cx);
      else if (this.inspector === "changes") this.inspector = null;
    }
  }

  enterSubmodule(sub, cx) {
    const h = this.history;
    if (!h.root) return;
    const top = this.subs.length ? null : repoOf(h.root, h.commonDir);
    const parentLabel = top ? top.name : this.subs[this.subs.length - 1].name;
    this.subs.push({ cwd: `${h.root}/${sub.path}`, on: h.on ?? null, name: sub.path, parentRoot: h.root, parentLabel, parentWorktree: top?.worktree ?? false });
    this.inspector = null; this.inspectorAutoSet = false; this.fileView.close();
    this.history.refresh(cx, true, { target: "full" });
    cx.notify();
  }

  backTo(index, cx) {
    if (!this.subs.length) return;
    const popped = index < 0 ? this.subs[0] : this.subs[index + 1];
    this.subs = index < 0 ? [] : this.subs.slice(0, index + 1);
    this.pendingSubFocus = popped?.name ?? null;
    this.inspector = null; this.inspectorAutoSet = false; this.fileView.close();
    this.history.refresh(cx, true, { target: "full" });
    cx.notify();
  }

  // Shows another checkout of the repository (the main one or a worktree) in this panel.
  // load: false when the caller is render(): sync() then sees the new location and loads it.
  jumpTo(cwd, on, cx, { load = true } = {}) {
    const base = this.baseLocation();
    const home = samePath(cwd, base.cwd ?? "") && (on ?? null) === (base.on ?? null);
    this.jump = home ? null : { cwd, on: on ?? null, base: JSON.stringify(base) };
    this.leaveRepo(cx, load);
  }

  // Back from a jump to the folder of the terminal.
  followTerminal(cx, load = true) {
    if (!this.jump) return;
    this.jump = null;
    this.leaveRepo(cx, load);
  }

  leaveRepo(cx, load) {
    this.subs = [];
    this.inspector = null; this.inspectorAutoSet = false; this.fileView.close();
    if (load) { this.history.refresh(cx, true, { target: "full" }); cx.notify(); }
  }

  // Back from a submodule to the repository that holds it.
  back(cx) { this.backTo(this.subs.length - 2, cx); }

  refreshAll(cx) {
    this.history.refresh(cx, true, { target: "full", force: true });
    if (this.isWide()) {
      this.branches.reload(cx, true, { loadWorktrees: this.sidebar.open.worktrees });
      this.stash.reload(cx);
      this.submodules.reload(cx, true);
    }
    if (this.prs.isSectionOpen()) this.prs.reload(cx, { force: true });
    cx.notify();
  }

  fetchAndRefresh(cx) { this.fetch(cx); }

  setTab(tab, cx) {
    if (!TABS.some((t) => t.id === tab)) return;
    this.tab = tab; this.fileView.close();
    if (this.isWide()) {
      if (tab === "changes") this.openInspector("changes", cx);
      else if (tab === "history") this.closeInspector(cx);
      else if (tab === "branches") { this.sidebar.open = { ...this.sidebar.open, local: true }; if (this.sidebarCollapsed()) this.setSidebarCollapsed(false, cx, { notify: false }); }
      else if (tab === "stash") { this.sidebar.open = { ...this.sidebar.open, stash: true }; if (this.sidebarCollapsed()) this.setSidebarCollapsed(false, cx, { notify: false }); }
      else if (tab === "submodules") { this.sidebar.open = { ...this.sidebar.open, submodules: true }; if (this.sidebarCollapsed()) this.setSidebarCollapsed(false, cx, { notify: false }); }
      cx.notify();
      return;
    }
    if (tab === "branches" && this.branches.dirty) this.branches.reload(cx, true);
    if (tab === "branches" && this.branches.open.prs && !this.prs.loaded) this.prs.ensureLoaded(cx);
    if (tab === "stash") this.stash.reload(cx);
    if (tab === "submodules" && this.submodules.dirty) this.submodules.reload(cx, true);
    cx.notify();
  }

  command(c, cx) {
    if (TABS.some((t) => t.id === c)) this.setTab(c, cx);
    else if (c === "fetch") this.fetch(cx);
    else if (c === "pull") this.pull(cx);
    else if (c === "push") this.push(cx);
    else if (c === "refresh") this.refreshAll(cx);
    else if (c === "toggle-sidebar") this.toggleSidebar(cx);
    else if (c === "main-repo") { const r = repoOf(this.history.root, this.history.commonDir); if (r.worktree && r.mainRoot) this.jumpTo(r.mainRoot, this.history.on, cx); }
    else if (c === "follow-terminal") this.followTerminal(cx);
    // Toggles of the Settings tab, for keys: the compact graph column, and the inspector at the right.
    else if (c === "compact-graph") setShared("git-client.compactGraph", shared("git-client.compactGraph") !== true);
    else if (c === "panel-right") this.setInspectorRight(!this.inspectorRight());
    else if (c === "merge-tool") this.changes.resolveInMergeTool(cx);
    else if (c === "stash-files" && this.stash.list[0]) { this.stash.pick(this.stash.list[0], cx, { keepSelected: true }); if (this.isWide()) this.openInspector("stash", cx); else this.setTab("stash", cx); }
    else if (c.startsWith("worktree:")) this.jumpTo(c.slice(9), this.history.on, cx);
    else if (c === "commit") { this.setTab("changes", cx); this.changes.command(c, cx); }
    else this.changes.command(c, cx);
  }

  // ---- fetch, pull, push

  remoteFor(info, remotes) {
    const up = info.upstream ? remotes.find((r) => info.upstream.startsWith(`${r}/`)) : null;
    return up ?? (remotes.includes("origin") ? "origin" : remotes[0] ?? null);
  }

  act(name, action, values, ctx, cx) {
    if (this.busy) return;
    this.busy = name;
    cx.spawn(async (cx) => { await perform(action, values, ctx); this.busy = null; cx.notify(); });
    cx.notify();
  }

  fetch(cx) {
    const ctx = this.ctx();
    if (!ctx?.remotes.length || this.busy) return;
    const hasSubs = Boolean(this.submodules.list?.some((s) => s.state !== "uninitialized"));
    this.busy = "fetch";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await perform({ type: "fetch" }, { prune: prune() }, ctx);
        if (res.ok && hasSubs) {
          await perform({ type: "submoduleFetch" }, { prune: prune() }, ctx, { toast: false, quiet: true });
        }
        if (res.ok && this.prs.isSectionOpen()) this.prs.reload(cx, { force: true });
      } finally {
        this.busy = null;
        cx.notify();
      }
    });
  }

  forcePush() {
    const ctx = this.ctx();
    if (ctx?.current && ctx.remotes.length) openDialog({ type: "forcePush", name: ctx.current }, ctx);
  }

  pull(cx) {
    const ctx = this.ctx(), info = this.history.branchInfo;
    if (!ctx) return;
    if (!info.upstream || info.gone) { notify({ title: "Nothing to pull from", body: `${ctx.current ?? "HEAD"} has no upstream branch. Push it first.`, level: "warning" }); return; }
    this.act("pull", { type: "pull", upstream: info.upstream }, { mode: pullMode() }, ctx, cx);
  }

  pullMenu(e) {
    const ctx = this.ctx(), info = this.history.branchInfo ?? {};
    if (!ctx || !info.upstream || info.gone) return;
    const target = { kind: "pullModes", upstream: info.upstream };
    const items = menuFor(target, ctx);
    openOverlay({ mod: "git-client", kind: "popup", at: atEvent(e), width: 230, height: menuHeight(items), props: { role: "menu", target, ctx } });
  }

  push(cx) {
    if (this.busy) return;
    this.busy = "push"; cx.notify();
    cx.spawn(async (cx) => { await this.pushNow(cx); this.busy = null; cx.notify(); });
  }

  // Pushes the current branch; sets its upstream when it has none. HEAD is read again: a commit may have just moved it.
  async pushNow(cx) {
    const h = this.history, ctx = this.ctx();
    if (!h.root || !ctx) return;
    const git = (args) => exec("git", [...READ, ...args], { cwd: h.root, on: h.on });
    const [head, branch] = await Promise.all([git(["rev-parse", "--verify", "-q", "HEAD"]), git(["symbolic-ref", "-q", "--short", "HEAD"])]);
    const current = branch.code === 0 ? branch.stdout.trim() : null;
    if (!current) { notify({ title: "Nothing to push", body: "You're on a detached HEAD. Create a branch first.", level: "warning" }); return; }
    const remote = this.remoteFor(h.branchInfo, ctx.remotes);
    if (!remote) { notify({ title: "No remote", body: "This repository has no remote to push to.", level: "warning" }); return; }
    await perform({ type: "push", name: current }, { remote, upstream: !h.branchInfo.upstream || h.branchInfo.gone },
      { ...ctx, head: head.code === 0 ? head.stdout.trim() : null, current });
    cx.notify();
  }

  // ---- drawing

  iconButton(id, glyph, text, tip, enabled, action, t) {
    return h_flex().id(id).h(26).px(text ? 7 : 5).gap(5).flex_none().items_center().rounded(6).text_size(11.5)
      .when(Boolean(text), (e) => e.bg(t.background).border_1().border_color(t.border))
      .text_color(enabled ? t.foreground : t.dim).tooltip(tip)
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { if (enabled) action(cx); })
      .child(svg(icon(glyph)).size(14).flex_none().when(enabled && Boolean(text), (e) => e.text_color(t.accent))).when(Boolean(text), (e) => e.child(text));
  }

  tabBar(t) {
    const files = this.history.files?.length ?? 0;
    const counts = { changes: files, stash: this.stash.list.length };
    // Reserve space for both counters before choosing labels, icons, or both.
    const badges = Object.values(counts).reduce((px, n) => px + (n ? 16 + 7 * String(n).length : 0), 0);
    const available = this.width - badges - (ownDialog() ? 26 : 0);
    const narrow = available < NARROW, labelsOnly = !narrow && available < 510;
    return h_flex().h(40).flex_none().bg(t.chrome).px(8).gap(2).items_center().border_b(1).border_color(t.border)
      .children(TABS.map((tab) => {
        const on = this.tab === tab.id, n = counts[tab.id];
        return h_flex().id(`gc-tab-${tab.id}`).h(30).px(labelsOnly ? 5 : narrow ? 8 : 10).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
          .text_size(12.5).text_color(on ? t.accent : t.muted).when(on, (e) => e.bg(t.accent + "20"))
          .when(!on, (e) => e.hover((s) => s.bg(t.hover).text_color(t.foreground)))
          .when(narrow, (e) => e.tooltip(tab.label))
          .on_click((_e, cx) => this.setTab(tab.id, cx))
          .when(!labelsOnly, (e) => e.child(svg(icon(tab.icon)).size(14).flex_none()))
          .when(!narrow, (e) => e.child(tab.label))
          .when(Boolean(n), (e) => e.child(countBadge(t, n, on ? t.accent : null)));
      }))
      .child(div().flex_1())
      .child(this.iconButton("gc-refresh", "refresh", null, "Refresh", this.history.state !== "nofolder", (cx) => this.history.refresh(cx), t))
      .when(Boolean(ownDialog()), (e) => e.child(this.iconButton("gc-close", "x", null, "Close", true, () => closeOverlay(ownDialog()), t)));
  }

  branchBar(t) {
    const h = this.history, info = h.branchInfo ?? {}, ctx = this.ctx(), remotes = ctx?.remotes ?? [];
    if (!h.root) return div();
    const where = h.current ?? (h.head ? `detached at ${h.head.slice(0, 8)}` : info.branch ?? "no commits");
    const busy = this.busy, canPull = Boolean(info.upstream) && !info.gone, canPush = remotes.length > 0 && Boolean(h.current);
    const sub = this.subs[this.subs.length - 1];
    return h_flex().h(34).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
      // In a submodule: Back to the repository that holds it, and the submodule's name.
      .when(Boolean(sub), (e) => e.child(h_flex().id("gc-sub-back").h(22).pl(2).pr(7).gap(3).flex_none().items_center().rounded(6).cursor_pointer()
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Back to the repository that holds this submodule")
          .on_click((_e, cx) => this.back(cx)).child(svg(icon("back")).size(13)).child(div().text_size(11.5).child("Back")))
        .child(h_flex().h(22).px(7).gap(5).flex_none().max_w(160).items_center().rounded(6).bg(t.raised).text_color(t.foreground)
          .child(svg(icon("package")).size(12).flex_none()).child(div().min_w(0).truncate().text_size(11.5).child(sub.name))))
      .when(!sub && Boolean(this.jump), (e) => e.child(this.iconButton("gc-jump-back", "back", null, "Back to the folder of the terminal", true, (cx) => this.followTerminal(cx), t)))
      .when(!sub, (e) => {
        const repo = repoOf(h.root, h.commonDir);
        return e.child(repoChip(t, "gc-repo", repo, repoTip(h.root, repo), 200, repo.worktree && repo.mainRoot ? (cx) => this.jumpTo(repo.mainRoot, h.on, cx) : null));
      })
      .when(Boolean(h.on), (e) => e.child(machineChip(t, h.on)))
      .child(h_flex().h(22).px(7).gap(5).min_w(0).items_center().rounded(6).bg(t.accent + "26").text_color(t.accent)
        .tooltip(info.upstream ? `${where} → ${info.upstream}${info.gone ? " (gone)" : ""}` : `${where} (no upstream)`)
        .child(svg(icon(h.current ? "branch" : "commit")).size(12).flex_none()).child(div().min_w(0).truncate().text_size(11.5).child(where)))
      .when(info.ahead > 0, (e) => e.child(div().flex_none().text_size(11.5).text_color(t.ansi2).child(`↑${info.ahead}`)))
      .when(info.behind > 0, (e) => e.child(div().flex_none().text_size(11.5).text_color(t.ansi1).child(`↓${info.behind}`)))
      .when(info.gone, (e) => e.child(div().flex_none().text_size(11).text_color(t.ansi1).child("gone")))
      .child(div().flex_1())
      .when(remotes.length > 0, (e) => e
        .child(this.iconButton("gc-fetch", "cloud-down", busy === "fetch" ? "…" : null, "Fetch all remotes", !busy, (cx) => this.fetch(cx), t))
        .child(this.iconButton("gc-pull", "pull", busy === "pull" ? "…" : info.behind ? String(info.behind) : null, canPull ? `Pull ${info.upstream} (fast-forward only). Right-click: choose pull mode` : "No upstream to pull from", canPull && !busy, (cx) => this.pull(cx), t)
          .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); if (canPull && !busy) this.pullMenu(e); }))
        .child(this.iconButton("gc-push", "push-line", busy === "push" ? "…" : info.ahead ? String(info.ahead) : null, `${info.upstream && !info.gone ? `Push to ${info.upstream}` : "Push and set the upstream"}. Right-click: force push (with lease)`, canPush && !busy, (cx) => this.push(cx), t)
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); if (canPush && !busy) this.forcePush(); })));
  }

  // Unified top toolbar for the wide/modal workspace: breadcrumb, machine chip, current branch, and git actions.
  wideBar(t) {
    const h = this.history, info = h.branchInfo ?? {}, ctx = this.ctx(), remotes = ctx?.remotes ?? [];
    const where = h.current ?? (h.head ? `detached at ${h.head.slice(0, 8)}` : info.branch ?? "no commits");
    const busy = this.busy, canPull = Boolean(info.upstream) && !info.gone, canPush = remotes.length > 0 && Boolean(h.current);
    const inSub = this.subs.length > 0;
    const rootPath = inSub ? this.subs[0].parentRoot : h.root;
    const rootRepo = inSub ? { name: this.subs[0].parentLabel, worktree: this.subs[0].parentWorktree }
      : h.root ? repoOf(h.root, h.commonDir) : { name: "Repository", worktree: false };

    const collapsed = this.sidebarCollapsed();
    const crumb = (id, label, onClick, isLast) => h_flex().id(id).h(24).px(7).gap(4).flex_none().items_center().rounded(6)
      .text_size(12).when(isLast, (e) => e.text_color(t.foreground))
      .when(!isLast, (e) => e.text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick))
      .child(div().max_w(180).truncate().child(label));

    return h_flex().id("gc-wide-bar").h(40).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border).bg(t.chrome)
      .when(!this.fileView.path, (e) => e.child(h_flex().id("gc-sidebar-toggle").h(26).px(6).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
        .border_1().border_color(collapsed ? t.accent + "66" : t.border)
        .bg(collapsed ? t.accent + "18" : t.background)
        .text_color(collapsed ? t.accent : t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(collapsed ? "Show sidebar (Ctrl+B)" : "Hide sidebar (Ctrl+B)")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.toggleSidebar(cx))
        .child(svg(icon(collapsed ? "panel-left-open" : "panel-left-close")).size(14).flex_none())))
      .when(this.subs.length > 0, (e) => e.child(this.iconButton("gc-sub-back", "back", "Back", "Back to parent repository", true, (cx) => this.back(cx), t)))
      .when(!inSub && Boolean(this.jump), (e) => e.child(this.iconButton("gc-jump-back", "back", "Back", "Back to the folder of the terminal", true, (cx) => this.followTerminal(cx), t)))
      .child(repoChip(t, "gc-bc-root", rootRepo, inSub ? `Back to ${rootPath}` : rootPath ? repoTip(rootPath, rootRepo) : "No repository", 300,
        inSub ? (cx) => this.backTo(-1, cx) : rootRepo.worktree && rootRepo.mainRoot ? (cx) => this.jumpTo(rootRepo.mainRoot, h.on, cx) : null))
      .children(this.subs.flatMap((s, i) => [
        div().flex_none().text_size(11).text_color(t.dim).child("›"),
        crumb(`gc-bc-${i}`, s.name, (_e, cx) => this.backTo(i, cx), i === this.subs.length - 1),
      ]))
      .when(Boolean(h.on), (e) => e.child(machineChip(t, h.on)))
      .when(Boolean(h.root), (e) => e
        .child(h_flex().h(22).px(7).gap(5).min_w(0).items_center().rounded(6).bg(t.accent + "26").text_color(t.accent)
          .tooltip(info.upstream ? `${where} → ${info.upstream}${info.gone ? " (gone)" : ""}` : `${where} (no upstream)`)
          .child(svg(icon(h.current ? "branch" : "commit")).size(12).flex_none())
          .child(div().min_w(0).truncate().text_size(11.5).child(where)))
        .when(info.ahead > 0, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.ansi2).child(`↑${info.ahead}`)))
        .when(info.behind > 0, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.ansi1).child(`↓${info.behind}`)))
        .when(info.gone, (el) => el.child(div().flex_none().text_size(11).text_color(t.ansi1).child("gone"))))
      .child(div().flex_1())
      .when(remotes.length > 0, (e) => e
        .child(this.iconButton("gc-fetch", "cloud-down", busy === "fetch" ? "…" : "Fetch", "Fetch all remotes (Shift+F5)", !busy, (cx) => this.fetchAndRefresh(cx), t))
        .child(this.iconButton("gc-pull", "pull", busy === "pull" ? "…" : info.behind ? `Pull ${info.behind}` : "Pull", canPull ? `Pull ${info.upstream}. Right-click: choose pull mode` : "No upstream to pull from", canPull && !busy, (cx) => this.pull(cx), t)
          .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); if (canPull && !busy) this.pullMenu(e); }))
        .child(this.iconButton("gc-push", "push-line", busy === "push" ? "…" : info.ahead ? `Push ${info.ahead}` : "Push", `${info.upstream && !info.gone ? `Push to ${info.upstream}` : "Push and set the upstream"}. Right-click: force push (with lease)`, canPush && !busy, (cx) => this.push(cx), t)
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); if (canPush && !busy) this.forcePush(); })))
      .child(this.iconButton("gc-refresh", "refresh", this.refreshing ? "…" : "Refresh", "Refresh repository (F5)", h.state !== "nofolder", (cx) => this.refreshAll(cx), t))
      .when(Boolean(ownDialog()), (e) => e.child(this.iconButton("gc-close", "x", null, "Close", true, () => closeOverlay(ownDialog()), t)));
  }

  inspectorHeader(t) {
    const cmp = this.inspector === "commit" ? this.history.compare : null;
    const map = {
      changes: { icon: "changes", title: "Working Tree Changes" },
      commit: cmp
        ? { icon: "changes", title: `Compare ${cmp.base.slice(0, 8)} → ${cmp.target.slice(0, 8)}` }
        : { icon: "commit", title: this.history.selected ? `Commit ${this.history.selected.slice(0, 8)}` : "Commit Details" },
      stash: { icon: "stash", title: this.stash.sel ? `Stash ${this.stash.sel.ref}` : "Stash Details" },
    };
    const info = map[this.inspector] ?? { icon: "changes", title: "Inspector" };
    const showHint = this.inspector === "commit" && !cmp && Boolean(this.history.selected);
    return h_flex().h(28).flex_none().px(10).gap(6).items_center().bg(t.chrome).border_t(1).border_b(1).border_color(t.border)
      .child(svg(icon(info.icon)).size(12).flex_none().text_color(t.accent))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(info.title))
      .when(Boolean(cmp), (e) => e.child(div().id("gc-compare-swap").h(20).px(7).flex().items_center().rounded(5).border_1().border_color(t.border)
        .bg(t.raised).text_size(10.5).text_color(t.muted).cursor_pointer().tooltip("Swap comparison direction")
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => this.history.swapCompare(cx))
        .child("⇄ Swap")))
      .when(showHint, (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child("Ctrl+Click another commit to compare")))
      .child(this.iconButton("gc-insp-pos", this.inspectorRight() ? "panel-bottom" : "panel-right", null,
        this.inspectorRight() ? "Show this panel under the graph" : "Show this panel at the right of the graph (vertical)", true,
        (cx) => { this.setInspectorRight(!this.inspectorRight()); cx.notify(); }, t))
      .child(this.iconButton("gc-insp-close", "x", null, this.inspectorRight() ? "Close panel" : "Close bottom panel", true, (cx) => this.closeInspector(cx), t));
  }

  renderWide(t, cx) {
    const mono = settings().font_family ?? "JetBrains Mono";
    const open = Boolean(this.inspector);
    const collapsed = this.sidebarCollapsed();
    if (this.wasSidebarCollapsed && !collapsed) this.wideSplitGen++;
    this.wasSidebarCollapsed = collapsed;
    const body = this.inspector === "changes" ? this.changes.renderWide(t)
      : this.inspector === "commit" ? this.history.detailsPaneWide(t, mono)
      : this.inspector === "stash" ? this.stash.renderWide(t)
      : div();
    const right = this.inspectorRight();
    const panel = open ? v_flex().size_full().min_h(0)
      .when(right, (e) => e.border_l(1).border_color(t.border))
      .on_mouse_down("left", () => { this.focusPane = "inspector"; })
      .child(this.inspectorHeader(t)).child(body) : div();
    const main = right
      // The vertical option: the inspector is a column at the right of the graph, its parts one above the other.
      ? h_resizable(`${this.inspectorSplitId}-r-${this.inspectorGen}`).size_full()
        .on_resize((sizes) => this.saveInspectorWidth(sizes?.[1]))
        .child(resizable_panel().size_range(300).child(div().size_full().min_h(0).child(this.history.renderGraph(cx))))
        .child(resizable_panel().visible(open).size(this.inspectorWidth()).size_range(280).child(panel))
      : v_resizable(`${this.inspectorSplitId}-${this.inspectorGen}`).size_full()
        .on_resize((sizes) => this.saveInspectorHeight(sizes?.[1]))
        .child(resizable_panel().size_range(120).child(this.history.renderGraph(cx)))
        .child(resizable_panel().visible(open).size(this.inspectorHeight()).size_range(150).child(panel));
    if (collapsed) return div().id("gc-wide-body").flex_1().min_h(0).w_full().child(div().size_full().min_h(0).child(main));
    return div().id("gc-wide-body").flex_1().min_h(0).w_full().child(
      h_resizable(`${this.wideSplitId}-${this.wideSplitGen}`).size_full()
        .on_resize((sizes) => this.saveSidebarWidth(sizes?.[0]))
        .child(resizable_panel().size(this.sidebarWidth()).size_range(200, 440).child(this.sidebar.render(t, cx)))
        .child(resizable_panel().size_range(400).child(div().size_full().min_h(0).child(main))));
  }

  render(cx) {
    if (!checking()) {
      this.observeFlush(cx);
      if (this.isSuspended()) {
        if (!this.suspended) {
          this.suspended = true;
          this.history.suspend();
          this.prs.stopPolling();
          if (this.companion && this.loadedRev === this.projectRev) {
            if (this.changes.dirtyDraft) cx.spawn(async () => { await this.changes.flushDraft(); });
          } else this.changes.suspend(cx);
        }
        if (kitOff()) return offView();
        const message = this.companion && unsupportedContextNotice(companionContext(this.props, shared));
        return message ? div().p(14).text_color(theme().muted).child(message) : div();
      }
      if (!this.companion) this.prs.startPolling(cx);
      const rev = companionContext(this.props, shared)?.projectRev;
      const repoChanged = this.companion && rev !== this.projectRev;
      if (this.suspended || repoChanged) {
        this.suspended = false;
        if (this.companion) {
          if (repoChanged || this.loadedRev !== rev) {
            this.projectRev = rev;
            this.loadedRev = null;
            this.jump = null; this.subs = []; this.fileView.close();
            this.history.context = null;
            this.history.refresh(cx, true, { force: true });
          } else {
            this.history.resumeDue = false;
          }
        } else {
          this.projectRev = rev;
          this.loadedRev = null;
          this.history.context = null;
          this.history.refresh(cx, true, { force: true });
        }
      }
    }
    noteViewport();
    // The signal first: a submodule changes the location, and sync() then reads it.
    const show = shared("git-client.show");
    if (show?.at && show.at !== this.seenShow) {
      this.seenShow = show.at;
      if (show.sub?.cwd) {
        const top = this.subs.length ? null : repoOf(this.history.root, this.history.commonDir);
        const parentLabel = top ? top.name : this.subs[this.subs.length - 1].name;
        this.subs.push({ ...show.sub, parentLabel, parentWorktree: top?.worktree ?? false });
        this.inspector = null; this.inspectorAutoSet = false; this.tab = "changes"; this.fileView.close();
      }
      else if (show.worktree?.cwd) {
        const w = show.worktree;
        if (this.history.root && samePath(this.history.root, w.root ?? "") && (this.history.on ?? null) === (w.on ?? null)) {
          this.jumpTo(w.cwd, w.on, cx, { load: false });
          this.tab = "changes";
        }
      }
      else if (show.stashFiles?.hash) {
        const w = show.stashFiles, s = this.stash.list.find((x) => x.hash === w.hash);
        if (s && this.history.root && samePath(this.history.root, w.root ?? "") && (this.history.on ?? null) === (w.on ?? null)) {
          this.fileView.close();
          this.stash.pick(s, cx, { keepSelected: true });
          if (this.isWide()) this.openInspector("stash", cx, { notify: false });
          else this.tab = "stash";
        }
      }
      else if (show.file && this.history.root) { this.fileView.open(show.file, show.mode, cx); this.fileView.context = this.history.context; }
      else if (show.compare?.a && show.compare?.b) {
        const sameRepo = !show.compare.root || (this.history.root === show.compare.root && (this.history.on ?? null) === (show.compare.on ?? null));
        if (sameRepo) {
          this.fileView.close();
          if (!this.isWide()) this.tab = "history";
          this.history.compareCommits(show.compare.a, show.compare.b, cx, { notify: false });
        }
      }
      else if (show.branchFilter?.branch) {
        const sameRepo = !show.branchFilter.root || (this.history.root === show.branchFilter.root && (this.history.on ?? null) === (show.branchFilter.on ?? null));
        if (sameRepo) {
          this.fileView.close();
          if (!this.isWide()) this.tab = "history";
          this.history.setBranchFilter(show.branchFilter.branch, cx);
        }
      }
      else if (TABS.some((t) => t.id === show.tab)) {
        if (this.isWide()) this.setTab(show.tab, cx);
        else { this.tab = show.tab; this.fileView.close(); }
      }
    }
    // The terminal focus moved: the jump ends and the panel follows the terminal again.
    if (this.jump && JSON.stringify(this.baseLocation()) !== this.jump.base) this.followTerminal(cx, false);
    this.history.sync(cx);
    if (!checking() && this.locked()) return v_flex().size_full().p(14).gap(10)
      .text_color(theme().muted).child("Preparing Git for the current project…")
      .child(div().child(this.changes.message || ""));
    // Another repository: the file of the view is not there.
    if (this.fileView.path && this.fileView.context !== this.history.context) this.fileView.close();
    // A field that left the screen may not get its blur event.
    const filter = this.fileFilter();
    for (const f of [this.changes.fileFilter, this.history.fileFilter]) if (f !== filter) f.typing = false;
    const t = theme(), wide = this.isWide();
    return v_flex().id("git-client").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border)
      .text_color(t.foreground).text_size(12.5).track_focus(this.handle)
      // Give the panel keyboard focus on click (text fields stop their own left mouse down).
      .on_mouse_down("left", () => { this.handle.focus(); })
      .on_size_change((size, cx) => {
        const zoom = Number(settings()?.zoom) > 0 ? Number(settings().zoom) : 1;
        const width = Math.round(size.width / zoom), height = Math.round(size.height / zoom);
        if (width !== this.width || height !== this.height) {
          const wasWide = this.isWide();
          this.width = width; this.height = height;
          if (!wasWide && this.isWide()) this.onWideEnter(cx);
          cx.notify();
        }
      })
      .on_key_down((e, cx) => {
        if (!this.isTyping() && this.changes.recoveryKey(e, cx)) { cx.stop_propagation(); return; }
        if (String(e.key).toLowerCase() === "f5" && !e.modifiers?.control && !e.modifiers?.platform && !e.modifiers?.alt) {
          if (e.modifiers?.shift) this.fetchAndRefresh(cx);
          else this.refreshAll(cx);
          cx.stop_propagation();
          return;
        }
        if ((e.key === "b" || e.key === "B") && (e.modifiers?.control || e.modifiers?.platform) && !e.modifiers?.shift && !e.modifiers?.alt
            && wide && !this.fileView.path) {
          this.toggleSidebar(cx);
          cx.stop_propagation();
          return;
        }
        if ((e.key === "f" || e.key === "F") && (e.modifiers?.control || e.modifiers?.platform) && !e.modifiers?.shift && !e.modifiers?.alt
            && !this.fileView.path) {
          if (wide || this.tab === "history") this.history.search.focus();
          else if (this.tab === "branches") this.branches.search.focus();
          else if (this.tab === "changes") this.fileFilter()?.input.focus();
          cx.stop_propagation();
          cx.notify();
          return;
        }
        if ((e.key === "g" || e.key === "G") && (e.modifiers?.control || e.modifiers?.platform) && !e.modifiers?.shift && !e.modifiers?.alt
            && !this.isTyping() && !this.fileView.path && this.history.head) {
          if (!wide && this.tab !== "history") this.setTab("history", cx);
          this.history.scrollToCommit(this.history.head, this.history.current ?? "HEAD", cx);
          cx.stop_propagation();
          return;
        }
        if ((e.key === "a" || e.key === "A") && (e.modifiers?.control || e.modifiers?.platform) && !e.modifiers?.shift && !e.modifiers?.alt
            && !this.fileView.path) {
          if ((wide ? this.inspector === "changes" : this.tab === "changes") && !this.typing && !this.fileFilter()?.typing) {
            this.changes.selectAllCurrent(cx);
            cx.stop_propagation();
            return;
          }
          if (!wide && this.tab === "branches" && !this.branches.typing) {
            this.branches.selectAllCurrent(cx);
            cx.stop_propagation();
            return;
          }
        }
        if ((e.key === "down" || e.key === "up") && !this.isTyping() && !this.fileView.path
            && !e.modifiers?.control && !e.modifiers?.platform && !e.modifiers?.alt && !e.modifiers?.shift) {
          const step = e.key === "down" ? 1 : -1;
          let handled = false;
          if (wide) {
            if (this.focusPane === "graph") handled = this.history.moveCommit(step, cx);
            else if (this.inspector === "commit") handled = this.history.moveFile(step, cx);
            else if (this.inspector === "changes") handled = this.changes.moveFile(step, cx);
            else handled = this.history.moveCommit(step, cx);
          } else if (this.tab === "history") {
            handled = this.focusPane === "inspector" && (this.history.selected || this.history.compare)
              ? this.history.moveFile(step, cx)
              : this.history.moveCommit(step, cx);
          } else if (this.tab === "changes") {
            handled = this.changes.moveFile(step, cx);
          }
          if (handled) { cx.stop_propagation(); return; }
        }
        if (e.key !== "escape") return;
        if (this.history.refDrag) { this.history.cancelRefDrag(cx); cx.stop_propagation(); return; }
        const dialog = dialogId();
        // A text field has the keyboard: Esc leaves it. In a dialog, an empty field closes the dialog.
        if (this.typing) {
          if (!this.changes.message.trim() && dialog) closeOverlay(dialog);
          else { this.typing = false; if (dialog) this.handle.focus(); else this.changes.input.blur(); cx.notify(); }
        } else if (this.fileFilter()?.typing) {
          const filter = this.fileFilter();
          if (filter.text) filter.clear(cx);
          else if (dialog) closeOverlay(dialog);
          else { filter.typing = false; filter.input.blur(); this.handle.focus(); }
          cx.notify();
        } else if (this.history.typing) {
          if (this.history.search.value().trim()) this.history.clearSearch(cx);
          else if (dialog) closeOverlay(dialog);
          else { this.history.typing = false; this.history.search.blur(); }
          cx.notify();
        } else if (this.branches.typing) {
          if (this.branches.search.value()) { this.branches.search.set_value(""); this.branches.text = ""; }
          else if (dialog) closeOverlay(dialog);
          else { this.branches.typing = false; this.branches.search.blur(); }
          cx.notify();
        } else if (!this.sidebarCollapsed() && this.sidebar.typing) {
          if (this.sidebar.search.value()) this.sidebar.clearSearch(cx);
          else if (dialog) closeOverlay(dialog);
          else { this.sidebar.typing = false; this.sidebar.search.blur(); }
          cx.notify();
        } else if (this.fileView.path) {
          this.fileView.close(); cx.notify();
        } else if (wide) {
          if (this.history.filter) this.history.clearSearch(cx);
          else if (this.history.branchFilter) this.history.setBranchFilter(null, cx);
          else if (this.history.branchNotice) { this.history.branchNotice = null; cx.notify(); }
          else if (this.changes.escape(cx)) { /* cleared multi-file selection */ }
          else if (this.branches.escape(cx)) { /* cleared multi-branch selection */ }
          else if (this.history.compare) { this.closeInspector(cx); }
          else if (dialog) closeOverlay(dialog);
          else return;
        } else if (this.tab === "changes" && this.changes.escape(cx)) {
          // cleared multi-file selection
        } else if (this.tab === "branches" && this.branches.escape(cx)) {
          // cleared multi-branch selection
        } else if (this.tab === "stash" && this.stash.sel) {
          this.stash.clear(); cx.notify();
        } else if (this.tab === "history" && this.history.escape(cx)) {
          // closed a diff, the details or the search
        } else if (dialog) closeOverlay(dialog);
        else return;
        cx.stop_propagation();
      })
      .when(wide, (e) => e.child(this.wideBar(t))
        .when(Boolean(this.fileView.path), (el) => el.child(this.fileView.render(t, cx)))
        .when(!this.fileView.path, (el) => el.child(this.renderWide(t, cx))))
      .when(!wide, (e) => e.child(this.tabBar(t)).child(this.branchBar(t))
        .when(Boolean(this.fileView.path), (el) => el.child(this.fileView.render(t, cx)))
        .when(!this.fileView.path && this.tab === "changes", (el) => el.child(this.changes.render(t)))
        .when(!this.fileView.path && this.tab === "history", (el) => el.child(this.history.render(cx)))
        .when(!this.fileView.path && this.tab === "branches", (el) => el.child(this.branches.render(t, cx)))
        .when(!this.fileView.path && this.tab === "stash", (el) => el.child(this.stash.render(t)))
        .when(!this.fileView.path && this.tab === "submodules", (el) => el.child(this.submodules.render(t))));
  }
}
