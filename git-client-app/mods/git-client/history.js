// The History tab: Git Graph's table (graph, description, date, author, commit)
// for the repository of the panel. Labels take double-clicks (checkout) and
// right-clicks (menus). It is also the one reader of the repository: its log,
// refs and status feed the header and the Changes tab (host.onRead).
//
// Based on graph.js of Git Graph for Herdr by rabeeh-ta (MIT license).
import { WatchTracker } from "./panel-bridge.js";
import { div, svg, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, v_virtual_list, VirtualListScrollHandle, InputState, Input, v_resizable, h_resizable, resizable_panel } from "gpui-base";
import { spaces, panes, exec, watchFolder, readTextFile, theme, settings, shared, setShared, openOverlay, updates, run, window as appWindow } from "herdr";
import { layoutLanes } from "./lanes.js";
import { READ, STATUS, TRACKING, UNCOMMITTED, LABEL, REFS_COL, logArgs, commitArgs, parseFilter, parseLog, parseStatus, parseBranch, parseShowRef, sameBranchInfo, shouldReloadDependents, shouldAcceptChangeEvent, withUncommitted, labelsOf, hitLabel, canDropRef,
  remoteProvidersMap, refsColumnLayout, hitRefsColumn, refHintRows, parseTracking, textWidth, menuFor, menuHeight, fileArgs, joinFiles, diffArgs, diffRows, compareFileArgs, compareDiffArgs } from "./git.js";
import { classifyRefresh, samePath, parseRemotes } from "./refs.js";
import { perform, openDialog, atEvent } from "./act.js";
import { icon } from "./menu.js";
import { dialogSize } from "./ui.js";
import { segment } from "./ui.js";
import { DiffView, VIEW_KEY, WS_KEY, currentView, ignoreWhitespace } from "./diffview.js";
import { clickCommit, orderCommits, stepIndex, visualReviewSelection } from "./selection.js";
import { ensureAvatars, renderAvatar, sweepAvatars } from "./avatars.js";
import { refsPopoverHeight } from "./refs-popover.js";
import { hiddenColumns, columnsMenuHeight } from "./columns-menu.js";
import { fileToolbar, fileEntries, statusIcon, viewAllFiles, TreeState } from "./filelist.js";
import { FileFilter } from "./filefilter.js";

// ROW_FULL 27: 30 screen px at zoom 1.1 (rowPx rounds base × zoom).
const INITIAL_PAGE = 100, PAGE = 300, ROW_COMPACT = 24, ROW_FULL = 27, LANE_COMPACT = 12, LANE_FULL = 26, PAD = 6, PAD_FULL = 14, DIFF_ROW = 20;
// The compact graph column (Full style): small dots on narrow lanes, the avatars in their own column after it.
const LANE_COLUMN = 12, PAD_COLUMN = 8, AVATAR_COL = 30;
const AVATAR_RADIUS = 12, AVATAR_BORDER = 2;

function graphAvatar(commit, color, t) {
  return div().size(AVATAR_RADIUS * 2).flex_none().rounded_full().bg(t.background).border(AVATAR_BORDER).border_color(color)
    .flex().items_center().justify_center().overflow_hidden()
    .child(renderAvatar(commit.author, commit.email, t, (AVATAR_RADIUS - AVATAR_BORDER) * 2, avatarsEnabled()));
}
const graphStyle = () => (shared("git-client.graphStyle") === "compact" ? "compact" : "full");
const compactGraphColumn = () => shared("git-client.compactGraph") === true;
const avatarsEnabled = () => shared("git-client.avatars") !== false;
const tint = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);
const DETAILS_DEFAULT = 320, DETAILS_MIN = 120, LIST_MIN = 80;
const savedDetailsHeight = () => {
  const h = Number(shared("git-client.detailsHeight"));
  return Number.isFinite(h) && h >= DETAILS_MIN ? Math.round(h) : DETAILS_DEFAULT;
};
// a newer than b, for "x.y.z" versions.
function newer(a, b) {
  const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  return false;
}
// Herdr 0.1.12 zooms a list itself ("Lists in mods follow the zoom"): its row
// heights and the lines painted in its rows are layout units there, where before
// they were screen pixels. Asked once: the version doesn't change while running.
let zoomedLists;
// settings() is a host read that copies every setting. A graph row needs the zoom several times (row height,
// cells), and reading it each time took a tall list's render past Herdr's time limit, which then draws no rows
// at all; so list() reads it once per render and the rows reuse it.
let frameZoom = null;
const zoomNow = () => frameZoom ?? settings()?.zoom ?? 1;
const listsZoom = () => zoomedLists ??= (() => { try { const v = updates()?.app?.version; return Boolean(v) && !newer("0.1.12", v); } catch { return false; } })();
// The graph column's default keeps room for its "Graph" heading (and a lane or two) in narrow repos.
const GRAPH_MIN = 56;
// side: which way a drag widens it. Refs and Graph handles sit on their right edge, the others' on their left.
const COLUMNS = { refs: { width: REFS_COL.DEFAULT, min: REFS_COL.MIN, max: REFS_COL.MAX, side: 1 },
  graph: { width: null, min: 24, side: 1 }, graphColumn: { width: null, min: 24, side: 1 }, date: { width: 62, min: 36, max: 240, side: -1 },
  author: { width: 120, min: 50, max: 400, side: -1 }, hash: { width: 66, min: 40, max: 200, side: -1 } };
const withDefaults = (saved) => ({ ...Object.fromEntries(Object.entries(COLUMNS).map(([k, c]) => [k, c.width])), ...saved });
// The column widths: git-client's own, else what git-graph saved (read once, as a first value).
const savedColumns = () => shared("git-client.columns") ?? shared("git-graph.columns") ?? null;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad2 = (n) => String(n).padStart(2, "0");
const laneColors = (t) => [t.ansi6, t.ansi4, t.ansi5, t.ansi13, t.ansi2, t.ansi3, t.ansi1, t.ansi14, t.ansi12, t.ansi10, t.ansi11, t.ansi9];
const isRefChange = (p) => /\/(HEAD|packed-refs)$|\/refs\//.test(p);
const inGitDir = (p) => p.includes("/.git/") || p.endsWith("/.git");

function ago(seconds) {
  const s = Date.now() / 1000 - seconds;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 30) return `${Math.round(s / 86400)}d`;
  const d = new Date(seconds * 1000);
  return d.getFullYear() === new Date().getFullYear() ? `${MONTHS[d.getMonth()]} ${d.getDate()}` : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

function stamp(seconds) {
  const d = new Date(seconds * 1000);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

const brief = (c) => ({ hash: c.hash, subject: c.subject, parents: c.parents });
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const sameFiles = (a, b) => a.length === b.length && a.every((f, i) => f.path === b[i].path && f.x === b[i].x && f.y === b[i].y);
const scopeOf = ({ all, remotes, filterKey, branchFilter }) => `${all} ${remotes} ${filterKey ?? ""} ${branchFilter ?? ""}`;
// Folders kept as they were last read, and commits' details (a commit never changes).
const SEEN = 24, DETAILS = 200;
const FILES_SHOWN = 500; // rows of changed files in the details
const keep = (map, key, value, max) => { map.delete(key); map.set(key, value); if (map.size > max) map.delete(map.keys().next().value); };

// What belongs to one folder: a new folder starts from this, and leaving one keeps it.
const folderState = () => ({
  state: "loading", root: null, commonDir: null, on: null, cwd: null, error: null,
  base: [], commits: [], rows: [], lanes: 1, labels: new Map(), index: new Map(), hasMore: false, limit: INITIAL_PAGE, files: [], ctx: null,
  head: null, current: null, branches: [], remoteNames: [], parsedRemotes: [], remoteProviders: new Map(), tracking: null, branchInfo: parseBranch(""), signature: null, scope: null, moreAsked: null,
  selected: null, compare: null, compareAnchor: null, details: null, diff: null,
  // Built row geometry (rowGeom): it belongs to this folder's history, so a folder switch never reuses another's.
  geomCache: null,
});

// Everything the table shows for a folder, in one round of git calls: each
// answers from any subfolder, and status names paths from the repository root.
// status: false leaves the working tree unread. `git status` runs the clean
// filters a repository's own config defines, so a folder is only read ahead
// (warm) for its history and refs; its uncommitted row comes when it's shown.
async function readFolder(cwd, on, { all, remotes, limit, filter = null, branch = null, status: withStatus = true }) {
  const git = (args) => exec("git", [...READ, ...args], { cwd, on });
  const [rev, refsRes, log, remoteRes, status, found, trackRes] = await Promise.all([
    exec("git", ["rev-parse", "--show-toplevel", "--git-common-dir"], { cwd, on }),
    git(["show-ref", "--head", "--heads"]),
    git(logArgs({ all, remotes, limit: limit + 1, filter, branch })),
    git(["remote", "-v"]),
    withStatus ? git(STATUS) : null,
    // A hash typed in the search: that commit too, if it exists.
    filter?.hash ? git(commitArgs(filter.hash)) : null,
    // What each branch tracks and how far apart they are: the refs' hints.
    git(TRACKING),
  ]);
  if (rev.code !== 0) return { state: "norepo", cwd, on };
  const [rootLine, commonLine] = rev.stdout.trim().split(/\r?\n/);
  const root = rootLine?.trim() || cwd;
  const commonDir = commonLine?.trim() || ".git";
  const { head, branches } = refsRes.code === 0 ? parseShowRef(refsRes.stdout) : { head: null, branches: [] };
  // A log that fails without a HEAD is a repository with no commits yet.
  if (log.code !== 0 && head) throw new Error(log.stderr.trim());
  let base = log.code === 0 ? parseLog(log.stdout) : [];
  if (found?.code === 0) {
    const extra = parseLog(found.stdout).filter((c) => !base.some((b) => b.hash === c.hash));
    base = [...extra, ...base];
  }
  const statusText = status?.code === 0 ? status.stdout : "";
  const branchInfo = parseBranch(statusText);
  const current = withStatus
    ? (branchInfo.detached ? null : branchInfo.branch)
    : (base.find((c) => c.head)?.refs?.find((r) => r.kind === "branch" && r.head)?.name ?? null);
  const parsedRemotes = parseRemotes(remoteRes.stdout);
  return {
    root, commonDir, on, cwd, base: base.slice(0, limit), limit, hasMore: base.length > limit,
    head, current,
    branches,
    remoteNames: parsedRemotes.map((r) => r.name),
    parsedRemotes,
    remoteProviders: remoteProvidersMap(parsedRemotes),
    tracking: trackRes?.code === 0 ? parseTracking(trackRes.stdout) : null,
    files: status?.code === 0 ? parseStatus(statusText) : [],
    branchInfo,
    signature: [log.stdout, head ?? "", current ?? "", branches.join("\0"), remoteRes.stdout, found?.stdout ?? "", trackRes?.stdout ?? ""].join("\0"),
    scope: scopeOf({ all, remotes, filterKey: filter ? JSON.stringify(filter) : "", branchFilter: branch ?? "" }),
  };
}

export class History {
  constructor(host) { this.host = host; }

  init(cx) {
    // A scrollbar finds its list by name: each copy (panel, pane) needs its own.
    this.listId = `gc-rows-${Math.random().toString(36).slice(2)}`;
    this.diffId = `${this.listId}-diff`;
    this.splitId = `${this.listId}-split`;
    this.detailsSplitId = `${this.listId}-wsplit`;
    this.detailsDiffView = new DiffView(`${this.listId}-wdiff`);
    this.listScroll = VirtualListScrollHandle.new();
    this.detailsScroll = ScrollHandle.new();
    this.scrollCheckPending = false;
    this.splitGen = 0; this.detailsOpen = false; this.detailsHeight = savedDetailsHeight();
    this.all = true; this.remotes = true; this.wide = false; this.graphMax = 160; this.scale = null;
    this.filter = null; this.filterKey = "";
    this.branchFilter = null; this.highlightHash = null; this.branchNotice = null;
    this.watchToken = 0;
    this.lastActionAt = 0; this.lastActionTarget = null; this.lastActionType = null;
    this.seenWs = ignoreWhitespace();
    const initChanged = shared("git-client.changed");
    this.seenChange = initChanged && typeof initChanged === "object" ? initChanged.at : initChanged;
    this.cols = withDefaults(savedColumns() ?? undefined); this.drag = null;
    this.seen = new Map(); this.commitDetails = new Map();
    this.search = InputState.new({ placeholder: "Search: text, hash, author:, path:, code:" });
    this.search.on("submit", (_e, cx) => this.applySearch(cx));
    this.search.on("change", (_e, cx) => { if (!this.search.value().trim() && this.filter) this.applySearch(cx); });
    this.search.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    // The filter of the files of the shown commit or comparison. It stays when another commit is picked.
    this.fileFilter = new FileFilter("gc-hf");
    this.fileFilter.init();
    this.watches = new WatchTracker();
    this.reset();
    if (this.host.isSuspended?.()) { this.resumeDue = true; return; }
    sweepAvatars();
    this.refresh(cx);
    this.startTimers(cx);
  }

  suspend() {
    this.resumeDue = true;
    this.loading = null;
    this.loadSeq = (this.loadSeq || 0) + 1;
    this.watchToken++;
    this.watches?.cancelAll();
    this.watching = null;
    this.poll?.cancel();
    this.warmTimer?.cancel();
    this.poll = this.warmTimer = null;
  }

  startTimers(cx) {
    if (this.poll || this.host.companion || this.host.isSuspended?.()) return;
    // Modals skip background warming, folder watching, and periodic polling for zero UI lag.
    if (!this.host.isModal) {
      this.warmTimer = cx.timer.after(1500, (cx) => this.warm(cx));
      this.poll = cx.timer.every(15000, (cx) => {
        if (this.host.isSuspended?.()) { this.suspend(); return; }
        if (this.host.off()) return;
        if (appWindow()?.visible === false) { this.resumeDue = true; return; }
        if (!this.watching) this.refresh(cx, true);
        this.warm(cx);
      });
    }
  }

  key() { return JSON.stringify(this.host.location()); }

  reset() {
    this.press = this.refDrag = this.refsHint = null;
    this.watches?.cancelAll();
    this.fileFilter?.reset();
    Object.assign(this, folderState());
    this.watchToken++; this.watching = null;
  }

  // Leaving a folder keeps it as it was; coming back shows that at once, while refresh reads it again.
  enter(context) {
    if (this.context && ["ready", "empty", "norepo"].includes(this.state)) {
      keep(this.seen, this.context, Object.fromEntries(Object.keys(folderState()).map((k) => [k, this[k]])), SEEN);
    }
    this.context = context; this.reset(); this.loading = null;
    this.branchFilter = null; this.highlightHash = null; this.branchNotice = null;
    const kept = this.seen.get(context);
    if (kept && (kept.state === "norepo" ? !kept.warmed : kept.scope === scopeOf(this))) {
      Object.assign(this, kept);
      // A folder read ahead has its history but no table yet.
      if (this.root && !this.commits.length) this.build();
    }
  }

  // Like manygit: read the folders open in other spaces ahead, one at a time, so switching to one shows it at once.
  warm(cx) {
    if (this.host.isSuspended?.() || this.host.companion || this.host.folder || this.warming || this.filter) return;
    const machineOf = new Map(spaces().flatMap((s) => s.tabs.map((tab) => [tab.id, s.machine ?? null])));
    const todo = new Map();
    for (const p of panes()) {
      if (!p.cwd) continue;
      const where = { cwd: p.cwd, on: machineOf.get(p.tab) ?? null };
      todo.set(JSON.stringify(where), where);
    }
    // Other machines answer slower, and may not answer at all: last.
    const order = [...todo].filter(([key]) => key !== this.context && !this.seen.has(key)).sort(([, a], [, b]) => (a.on ? 1 : 0) - (b.on ? 1 : 0));
    if (!order.length) return;
    this.warming = true;
    cx.spawn(async () => {
      try {
        for (const [key, { cwd, on }] of order) {
          if (this.host.isSuspended?.()) return;
          const scope = scopeOf(this);
          const read = await readFolder(cwd, on, { all: this.all, remotes: this.remotes, limit: INITIAL_PAGE, status: false }).catch(() => null);
          if (read && key !== this.context && !this.seen.has(key) && scope === scopeOf(this)) {
            keep(this.seen, key, { ...folderState(), state: read.state ?? "ready", ...read, warmed: read.state === "norepo" }, SEEN);
          }
        }
      } finally { this.warming = false; }
    });
  }

  // A load belongs to its folder: a new folder starts at once, and a slower
  // load for the old one finds itself stale and drops its result.
  // full: the history and the refs too; else only the status.
  refresh(cx, full = true, { target = "full", force = false } = {}) {
    if (this.host.isSuspended?.()) return;
    const { cwd, on } = this.host.location(), context = this.key();
    if (context !== this.context) {
      this.enter(context); full = true; target = "full";
      if (this.root) this.host.onRead(cx, "full");
    }
    if (!cwd) { this.state = "nofolder"; this.host.refreshing = false; return; }
    const { all, remotes, limit, filter, branchFilter } = this;
    if (this.loading?.key === context) {
      this.again = this.again === "full" || full ? "full" : "status";
      this.againTarget = this.againTarget === "full" || target === "full" ? "full" : target;
      this.againForce = this.againForce || force;
      return;
    }
    // Each load has its own id: an older one can't win over a newer one.
    const id = this.loadSeq = (this.loadSeq ?? 0) + 1;
    this.loading = { key: context, id }; this.again = null; this.againTarget = null; this.againForce = false;
    this.host.refreshing = true;
    const stale = () => this.host.isSuspended?.() || this.loadSeq !== id || this.key() !== context;
    const firstLoad = !this.root;
    cx.spawn(async (cx) => {
      let changed = false;
      try {
        if (full || !this.root) {
          // A search runs in the repository's top folder, so path: names a path from there.
          const r = await readFolder(filter && this.root ? this.root : cwd, on, { all, remotes, limit, filter, branch: branchFilter });
          if (stale()) return;
          if (r.state === "norepo") { this.reset(); Object.assign(this, { state: "norepo", cwd, on }); changed = true; return; }
          if (!on && !this.host.isModal && !this.host.companion && !this.host.isSuspended?.()) this.watch(r.root, r.commonDir, context, cx);
          // A second look that finds nothing new leaves the table as it is.
          const shown = this.state === "ready" || this.state === "empty";
          const same = shown && r.signature === this.signature && r.scope === this.scope
            && sameFiles(r.files, this.files) && sameBranchInfo(r.branchInfo, this.branchInfo);
          this.branchInfo = r.branchInfo;
          if (same) return;
          Object.assign(this, r);
          changed = true;
        } else {
          const status = await exec("git", [...READ, ...STATUS], { cwd: this.root, on: this.on });
          if (stale()) return;
          if (status.code !== 0) return;
          const nextBranch = parseBranch(status.stdout);
          const files = parseStatus(status.stdout);
          if (sameFiles(files, this.files) && sameBranchInfo(nextBranch, this.branchInfo)) return;
          this.branchInfo = nextBranch;
          this.files = files;
          changed = true;
        }
        this.build(cx);
        if (this.selected === UNCOMMITTED && this.details) this.loadDetails(this.commits[0], cx);
      } catch (e) {
        if (!stale()) { this.state = "error"; this.error = String(e?.message ?? e); }
      } finally {
        if (this.loading?.id === id) {
          this.loading = null;
          this.host.refreshing = false;
          // Only cascade into Changes/Branches/Stash/Submodules when state actually changed or forced.
          if (shouldReloadDependents({ changed, force, target, firstLoad, isError: this.state === "error" })) {
            this.host.onRead(cx, target);
          }
          cx.notify();
          if (this.again) {
            const nextFull = this.again === "full", nextTarget = this.againTarget ?? (nextFull ? "full" : "status"), nextForce = this.againForce;
            this.refresh(cx, nextFull, { target: nextTarget, force: nextForce });
          }
        }
      }
    });
  }

  build(cx = null) {
    // A search shows the commits it found, newest first, without lanes: their parents may not be in the list.
    const flat = Boolean(this.filter);
    const commits = flat ? this.base : withUncommitted(this.base, this.files.length, this.head);
    const { rows, width } = flat ? { rows: commits.map(() => ({ lane: 0, color: 0, segments: [] })), width: 1 } : layoutLanes(commits);
    this.commits = commits; this.rows = rows; this.lanes = width;
    this.labels = new Map(commits.map((c) => [c.hash, labelsOf(c, this.remotes, this.remoteProviders, this.tracking)]));
    this.geomCache = null;
    this.index = new Map(commits.map((c, i) => [c.hash, i]));
    this.ctx = { root: this.root, on: this.on, current: this.current, head: this.head, branches: this.branches, remotes: this.remoteNames };
    this.state = commits.length ? "ready" : "empty"; this.error = null;
    if (this.selected && !this.index.has(this.selected)) { this.selected = null; this.details = null; this.diff = null; this.detailsDiffView?.setRows([]); }
    if (this.compare && (!this.index.has(this.compare.base) || !this.index.has(this.compare.target))) {
      this.compare = null; this.compareAnchor = null; this.details = null; this.diff = null; this.detailsDiffView?.setRows([]);
    }
    if (cx && this.isFull() && avatarsEnabled() && commits.length) {
      cx.spawn(async (cx) => ensureAvatars(commits, () => { try { cx.notify(); } catch { /* view closed */ } }));
    }
  }

  // Ref moves reload the history (debounced 250 ms); other edits only the status, at most every 1.5 s.
  watch(root, commonDir, context, cx) {
    if (this.watching === root || this.host.isSuspended?.()) return;
    this.watches.cancelAll();
    this.watchToken++;
    this.watching = root;
    const token = this.watchToken;
    const loop = (dir, gitDir) => cx.spawn(async (cx) => {
      try {
        while (token === this.watchToken) {
          // Windows reports backslashes; the ref checks read slashes.
          const events = await this.watches.wait(watchFolder, dir);
          if (!events || this.host.isSuspended?.()) {
            if (token === this.watchToken) this.watching = null;
            return;
          }
          const paths = events.map((p) => p.replace(/\\/g, "/"));
          if (token !== this.watchToken) return;
          const selfRecent = Date.now() - (this.lastActionAt ?? 0) < 900;
          if (paths.some((p) => (gitDir || inGitDir(p)) && isRefChange(p))) {
            if (!(selfRecent && this.lastActionTarget === "full")) this.refSoon(cx);
          } else if (paths.some((p) => (!gitDir && !inGitDir(p)) || /\/(index|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD)$|\/rebase-(merge|apply)/.test(p))) {
            if (!selfRecent) this.statusSoon(cx);
          }
        }
      } catch { if (token === this.watchToken) this.watching = null; }
    });
    loop(root, false);
    // A linked worktree keeps its refs in the main checkout's .git.
    const rawCommon = String(commonDir ?? ".git").replace(/\\/g, "/");
    const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
    const dir = /^([a-zA-Z]:)?\//.test(rawCommon) ? rawCommon : `${normRoot}/${rawCommon}`;
    if (token === this.watchToken && this.key() === context && !samePath(dir, normRoot) && !dir.startsWith(`${normRoot}/`)) loop(dir, true);
  }

  refSoon(cx) {
    if (this.host.isSuspended?.() || this.refTimer) return;
    this.refTimer = true;
    cx.timer.after(250, (cx) => {
      this.refTimer = false;
      this.refresh(cx, true);
    });
  }

  statusSoon(cx) {
    if (this.host.isSuspended?.() || this.statusTimer) return;
    this.statusTimer = true;
    cx.timer.after(Math.max(0, 1500 - (Date.now() - (this.lastStatus ?? 0))), (cx) => {
      this.statusTimer = false; this.lastStatus = Date.now(); this.refresh(cx, false);
    });
  }

  loadMore(cx) { this.limit += PAGE; this.refresh(cx); cx.notify(); }
  setScope(all, cx) { if (this.all !== all) { this.all = all; this.limit = INITIAL_PAGE; this.refresh(cx); } cx.notify(); }
  setRemotes(cx) { this.remotes = !this.remotes; this.refresh(cx); cx.notify(); }

  clearSelection() {
    this.selected = null; this.compare = null; this.compareAnchor = null;
    this.details = null; this.diff = null;
    this.detailsDiffView?.setRows([]);
  }

  applySearch(cx) {
    const filter = parseFilter(this.search.value()), key = filter ? JSON.stringify(filter) : "";
    if (key === this.filterKey) return;
    this.filter = filter; this.filterKey = key; this.limit = INITIAL_PAGE;
    this.clearSelection();
    this.signature = null; this.state = "loading";
    this.refresh(cx); cx.notify();
  }

  clearSearch(cx) { this.search.set_value(""); this.applySearch(cx); }

  isFull() { return graphStyle() === "full"; }
  // Full style with the compact graph column: dots in the graph, avatars in a column of their own.
  isColumn() { return this.isFull() && compactGraphColumn(); }
  // The compact graph column keeps its own width: a Full graph is much wider.
  graphKey() { return this.isColumn() ? "graphColumn" : "graph"; }
  avatarWidth() { return this.isColumn() ? AVATAR_COL : 0; }
  // Where a row's labels start: after the graph (and the avatar column).
  // With no graph, the labels start at the row's left edge: hitLabel adds a gap before the first one.
  leadWidth() { return this.graphShown() ? this.graphWidth() + this.avatarWidth() : -LABEL.GAP; }
  // The header menu hides columns (git-client.hiddenColumns): refs, graph, author, message, date, hash.
  shows(id) { return !hiddenColumns().includes(id); }
  graphShown() { return this.shows("graph"); }
  showRefsCol() { return this.isFull() && this.wide && !this.filter && this.shows("refs"); }
  refsWidth() { return this.showRefsCol() ? this.clampColumn("refs", this.cols.refs ?? REFS_COL.DEFAULT) : 0; }
  laneStep() { return this.isColumn() ? LANE_COLUMN : this.isFull() ? LANE_FULL : LANE_COMPACT; }
  graphPad() { return this.isColumn() ? PAD_COLUMN : this.isFull() ? PAD_FULL : PAD; }

  graphWidth() {
    if (this.filter) return this.isFull() && !this.isColumn() ? 40 : 18;
    const gk = this.graphKey();
    if (this.cols[gk]) return this.clampColumn(gk, this.cols[gk]);
    const min = this.isColumn() ? 40 : this.isFull() ? 80 : GRAPH_MIN;
    return Math.min(Math.max(min, this.graphPad() * 2 + this.lanes * this.laneStep()), this.graphMax);
  }
  trailing() { return (this.wide ? ["date", "author", "hash"] : ["date"]).filter((k) => this.shows(k)); }

  clampColumn(key, w) {
    const { min, max = (this.width ?? Infinity) * 0.7 } = COLUMNS[key];
    return Math.round(Math.max(min, Math.min(max, w)));
  }

  startDrag(key, e, cx) {
    cx.stop_propagation();
    if (e.click_count < 2) {
      const from = key === "graph" || key === "graphColumn" ? this.graphWidth() : key === "refs" ? this.refsWidth() : this.cols[key];
      this.drag = { key, x: e.position.x, from };
      return;
    }
    if (this.cols[key] !== COLUMNS[key].width) { this.cols = { ...this.cols, [key]: COLUMNS[key].width }; this.saveColumns(); cx.notify(); }
  }

  moveDrag(e, cx) {
    const d = this.drag;
    if (!d) return;
    if (e?.pressed_button !== "left") { this.endDrag(cx); return; }
    const w = this.clampColumn(d.key, d.from + COLUMNS[d.key].side * (e.position.x - d.x) / this.unit());
    if (w !== this.cols[d.key]) { this.cols = { ...this.cols, [d.key]: w }; d.moved = true; cx.notify(); }
  }

  endDrag(cx) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.moved) this.saveColumns();
    cx.notify();
  }

  saveColumns() { this.seenCols = JSON.stringify(this.cols); setShared("git-client.columns", this.cols); }
  // Where the description column ends: labels past it are clipped, so not clickable.
  labelLimit() {
    if (!this.width) return Infinity;
    return this.width - 2 - 10 - this.trailing().reduce((n, k) => n + this.cols[k] + LABEL.GAP, 0);
  }
  // Pointer positions come in window units; layout sizes are these units times the zoom.
  unit() { return this.scale ?? zoomNow(); }

  // A row is a whole number of screen pixels (21.6 at zoom 0.9 leaves hairline gaps between rows): rowPx is that,
  // rowH the same in the units an element's h() takes (the zoom scales it back).
  rowBase() { return this.isFull() ? ROW_FULL : ROW_COMPACT; }
  rowPx() { return Math.max(1, Math.round(this.rowBase() * zoomNow())); }
  rowH() { return this.rowPx() / zoomNow(); }
  // The list's row height: units where Herdr zooms lists (rowH, still a whole number
  // of pixels once zoomed), screen pixels before.
  listRow() { return listsZoom() ? this.rowH() : this.rowPx(); }
  // What the lines' coordinates are multiplied by: nothing where Herdr zooms them itself.
  pathScale() { return listsZoom() ? 1 : this.unit(); }

  openRefsPopover(commit, labels, color, at) {
    openOverlay({
      mod: "git-client",
      kind: "popup",
      at: at ?? "pointer",
      width: 260,
      height: refsPopoverHeight(labels),
      props: { role: "refs", commit: brief(commit), labels, color, ctx: this.ctx },
    });
  }

  // The virtual list reports a key only for clicks. During a drag, use the live scroll
  // offset and the same label geometry as the context menu, including inline remotes.
  refAt(x, y) {
    const { width, height } = this.listScroll.viewport_size();
    if (x < 0 || x >= width || y < 0 || y >= height) return null;
    const idx = Math.floor((y + this.listScroll.offset().y) / this.listRow());
    const commit = this.commits[idx];
    if (!commit || commit.uncommitted) return null;
    const labels = this.labels.get(commit.hash);
    if (!labels?.length) return null;
    const refs = this.refsWidth();
    let part = refs ? hitRefsColumn(labels, x, refs)?.part
      : hitLabel(labels, x, this.leadWidth(), this.labelLimit())?.part;
    if (!part && this.graphShown()) {
      const node = refs + this.graphPad() + (this.rows[idx].lane + 0.5) * this.laneStep();
      if (x >= refs && x < refs + this.graphWidth() && Math.abs(x - node) <= this.laneStep() / 2) part = labels[0].parts[0];
    }
    return part && part.kind !== "head" ? { kind: part.kind, name: part.name, hash: commit.hash } : null;
  }

  pressGraph(e, cx) {
    this.host.focusPane = "graph";
    const x = (e.local_position?.x ?? 0) / this.unit(), m = e.modifiers;
    this.press = { x, count: e.click_count, modifiers: m, pos: atEvent(e) };
    this.refDrag = null;
    if (!e.local_position || this.filter || this.drag || m?.control || m?.platform || m?.shift || m?.alt) return;
    const from = this.refAt(x, e.local_position.y / this.unit());
    if (from) {
      this.refDrag = { from, start: e.position };
      this.setRefsHint(null, cx);
    }
  }

  moveRef(e, cx) {
    const d = this.refDrag;
    if (!d) return;
    if (e.pressed_button !== "left" || this.filter) return this.cancelRefDrag(cx);
    if (!d.active && Math.hypot(e.position.x - d.start.x, e.position.y - d.start.y) < 5 * this.unit()) return;
    d.active = true;
    this.press = null;
    d.x = e.local_position.x / this.unit();
    d.y = e.local_position.y / this.unit();
    this.scrollRefDrag(d, cx);
    cx.notify();
  }

  scrollRefDrag(d, cx) {
    if (d.scrolling) return;
    const { width, height } = this.listScroll.viewport_size();
    if (d.x < 0 || d.x >= width || d.y < 0 || d.y >= height) return;
    const direction = () => d.y < 10 ? -1 : d.y > height - 10 ? 1 : 0;
    if (!direction()) return;
    d.scrolling = true;
    cx.timer.after(110, (cx) => {
      d.scrolling = false;
      if (d !== this.refDrag) return;
      const step = direction();
      if (!step || d.x < 0 || d.x >= width || d.y < 0 || d.y >= height) return;
      const top = this.listScroll.offset().y;
      const i = Math.floor((top + (step > 0 ? height - 1 : 0)) / this.listRow()) + step;
      if (i < 0 || i >= this.commits.length) return;
      this.listScroll.scroll_to_item(i);
      this.scrollRefDrag(d, cx);
      cx.notify();
    });
  }

  cancelRefDrag(cx) {
    this.refDrag = null;
    this.press = null;
    cx.notify();
  }

  dropRef(e, cx) {
    const d = this.refDrag;
    this.refDrag = null;
    if (!d?.active) return;
    cx.notify();
    if (!e.local_position || this.filter || !this.ctx) return;
    const to = this.refAt(e.local_position.x / this.unit(), e.local_position.y / this.unit());
    const target = { kind: "refDrop", from: d.from, to };
    const items = menuFor(target, this.ctx);
    if (items.length) openOverlay({ mod: "git-client", kind: "popup", at: atEvent(e), width: 360,
      height: menuHeight(items), props: { role: "menu", target, ctx: this.ctx } });
  }

  // A left press, then on release the list names the row: together, a click on a label.
  clicked(key, cx) {
    if (!this.press) return;
    const press = this.press; this.press = null;
    if (key === "more") return this.loadMore(cx);
    const idx = this.index.get(key);
    const commit = this.commits[idx];
    if (!commit) return;
    const mod = Boolean(press?.modifiers?.control || press?.modifiers?.platform || press?.modifiers?.shift);
    if (this.showRefsCol() && press && press.x < this.refsWidth()) {
      const hit = hitRefsColumn(this.labels.get(key), press.x, this.refsWidth());
      if (hit?.kind === "overflow") {
        const colors = laneColors(theme()), row = this.rows[idx];
        const color = colors[(row?.color ?? row?.lane ?? 0) % colors.length];
        this.openRefsPopover(commit, hit.labels, color, press.pos);
        return;
      }
      if (press.count >= 2 && !mod && hit?.kind === "ref") {
        this.checkout(hit.part, cx);
        return;
      }
    } else if (press?.count >= 2 && !mod) {
      const hit = hitLabel(this.labels.get(key), press.x, this.leadWidth(), this.labelLimit());
      if (hit) this.checkout(hit.part, cx);
      return;
    }
    // The uncommitted row: its files are in Changes (inspector in wide mode, tab in narrow mode).
    if (commit.uncommitted) {
      if (mod) return;
      this.host.focusPane = "graph";
      if (this.host.isWide()) {
        this.clearSelection();
        this.host.openInspector("changes", cx, { focus: "graph" });
      } else this.host.setTab("changes", cx);
      return;
    }
    this.pick(commit, cx, press?.modifiers);
  }

  checkout(part, cx) {
    const ctx = this.ctx;
    if (part.kind === "branch" && part.name !== ctx.current) cx.spawn(async () => { await perform({ type: "checkout", name: part.name }, {}, ctx); });
    else if (part.kind === "remote") {
      const branch = part.name.slice(part.name.indexOf("/") + 1);
      if (ctx.branches.includes(branch)) { if (branch !== ctx.current) cx.spawn(async () => { await perform({ type: "checkout", name: branch }, {}, ctx); }); }
      else openDialog({ type: "checkoutRemote", name: part.name, remote: part.name.slice(0, part.name.indexOf("/")), branch }, ctx);
    }
  }

  contextMenu(key, e, cx) {
    const idx = this.index.get(key);
    const commit = this.commits[idx];
    if (!commit || !this.ctx) return;
    if (e.bounds?.height) this.scale = e.bounds.height / this.rowH();
    const x = (e.local_position?.x ?? 0) / this.unit();
    let hit = null;
    if (this.showRefsCol() && x < this.refsWidth()) {
      const refHit = commit.uncommitted ? null : hitRefsColumn(this.labels.get(key), x, this.refsWidth());
      if (refHit?.kind === "overflow") {
        const colors = laneColors(theme()), row = this.rows[idx];
        const color = colors[(row?.color ?? row?.lane ?? 0) % colors.length];
        this.openRefsPopover(commit, refHit.labels, color, atEvent(e));
        return;
      }
      if (refHit?.kind === "ref") hit = refHit;
    } else if (!this.showRefsCol()) {
      hit = commit.uncommitted ? null : hitLabel(this.labels.get(key), x, this.leadWidth(), this.labelLimit());
    }
    const target = commit.uncommitted ? { kind: "uncommitted", commit: brief(commit) }
      : hit && hit.part.kind !== "head" ? { kind: hit.part.kind, name: hit.part.name, commit: brief(commit) }
      : { kind: "commit", commit: brief(commit) };
    const vrDisabled = shared("herdr-mods.disabled");
    const vrEnabled = !(Array.isArray(vrDisabled) && vrDisabled.includes("visual-review"));
    const selectedCommit = this.selected && this.selected !== UNCOMMITTED
      ? this.selected
      : this.compare ? (this.compareAnchor ?? this.compare.base) : null;
    const compareRange = this.compare ? orderCommits(this.compare.base, this.compare.target, (h) => this.index.get(h)) : null;
    const menuCtx = { ...this.ctx, vrEnabled, selectedCommit, compare: this.compare, compareRange };
    const items = menuFor(target, menuCtx);
    openOverlay({ mod: "git-client", kind: "popup", at: atEvent(e), width: 268, height: menuHeight(items), props: { role: "menu", target, ctx: menuCtx } });
  }

  scrollToCommit(hash, branchName, cx) {
    if (!hash) return;
    this.host.focusPane = "graph";
    const idx = this.index.get(hash);
    if (idx !== undefined) {
      this.highlightHash = hash;
      this.branchNotice = null;
      this.listScroll.scroll_to_item(idx, "center");
    } else {
      this.highlightHash = null;
      this.branchNotice = { hash, branch: branchName };
    }
    cx.notify();
  }

  setBranchFilter(branch, cx) {
    this.branchFilter = branch || null;
    this.branchNotice = null;
    this.limit = INITIAL_PAGE;
    this.refresh(cx, true, { target: "graph" });
    cx.notify();
  }

  commitFileMenu(hash, file, e) {
    if (!this.ctx || !hash || !file?.path) return;
    const target = { kind: "commitFile", hash, path: file.path, status: file.status };
    const items = menuFor(target, this.ctx);
    openOverlay({ mod: "git-client", kind: "popup", at: atEvent(e), width: 240, height: menuHeight(items), props: { role: "menu", target, ctx: this.ctx } });
  }

  pick(commit, cx, modifiers = null) {
    this.host.focusPane = "graph";
    const next = clickCommit(
      { selected: this.selected, compare: this.compare, anchor: this.compareAnchor },
      { hash: commit.hash, indexOf: (h) => this.index.get(h), modifiers, wide: this.host.isWide() },
    );
    if (next.compare) {
      const same = this.compare?.base === next.compare.base && this.compare?.target === next.compare.target;
      if (same && (!this.host.isWide() || this.host.inspector === "commit")) return;
      this.selected = null; this.compare = next.compare; this.compareAnchor = next.anchor;
      this.details = null; this.diff = null; this.detailsDiffView.setRows([]);
      this.loadCompareDetails(next.compare.base, next.compare.target, cx);
      if (this.host.isWide()) this.host.openInspector("commit", cx, { focus: "graph" });
      this.host.handle.focus();
      cx.notify();
      return;
    }
    if (next.selected) {
      if (this.host.isWide() && !this.compare && this.selected === next.selected && this.host.inspector === "commit") return;
      const chosen = this.commits[this.index.get(next.selected)];
      if (!chosen) { this.clearSelection(); cx.notify(); return; }
      this.selected = next.selected; this.compare = null; this.compareAnchor = next.anchor;
      this.details = null; this.diff = null; this.detailsDiffView.setRows([]);
      this.loadDetails(chosen, cx);
      if (this.host.isWide()) this.host.openInspector("commit", cx, { focus: "graph" });
      this.host.handle.focus();
      cx.notify();
      return;
    }
    this.clearSelection();
    if (this.host.isWide() && this.host.inspector === "commit") this.host.closeInspector(cx);
    else cx.notify();
  }

  compareCommits(a, b, cx, { notify = true } = {}) {
    if (!a || !b || a === b) return;
    const pair = orderCommits(a, b, (h) => this.index.get(h));
    this.selected = null; this.compare = pair; this.compareAnchor = a;
    this.details = null; this.diff = null; this.detailsDiffView.setRows([]);
    this.loadCompareDetails(pair.base, pair.target, cx, { notify });
    if (this.host.isWide()) this.host.openInspector("commit", cx, { notify });
    if (notify) cx.notify();
  }

  swapCompare(cx) {
    if (!this.compare) return;
    const preferPath = this.diff?.path ?? null;
    this.compare = { base: this.compare.target, target: this.compare.base };
    this.details = null; this.diff = null; this.detailsDiffView.setRows([]);
    this.loadCompareDetails(this.compare.base, this.compare.target, cx, { preferPath });
    cx.notify();
  }

  loadCompareDetails(base, target, cx, { preferPath = null, notify = true } = {}) {
    const git = (args) => exec("git", [...READ, ...args], { cwd: this.root, on: this.on });
    const key = `${this.on}\0${this.root}\0compare\0${base}\0${target}`, known = this.commitDetails.get(key);
    const autoOpen = (details, c, doNotify) => {
      if (this.autoDiff() && details.files?.length && !this.diff) {
        const file = (preferPath && details.files.find((f) => f.path === preferPath)) ?? this.firstFile(details);
        this.openCompareDiff(base, target, file, c, { notify: doNotify });
      }
    };
    if (known) {
      this.details = known;
      autoOpen(known, cx, notify);
      return;
    }
    cx.spawn(async (cx) => {
      try {
        const args = compareFileArgs(base, target);
        const [status, numstat] = await Promise.all([git(args.status), git(args.numstat)]);
        if (status.code !== 0) throw new Error(status.stderr.trim() || "git diff failed");
        if (numstat.code !== 0) throw new Error(numstat.stderr.trim() || "git diff failed");
        const files = joinFiles(status.stdout, numstat.stdout);
        const details = { files: files.slice(0, FILES_SHOWN), more: Math.max(0, files.length - FILES_SHOWN), all: files };
        keep(this.commitDetails, key, details, DETAILS);
        if (this.compare?.base === base && this.compare?.target === target) {
          this.details = details;
          autoOpen(details, cx, true);
        }
      } catch (e) {
        if (this.compare?.base === base && this.compare?.target === target) this.details = { error: String(e?.message ?? e) };
      }
      cx.notify();
    });
  }

  // The inspector in the right column (vertical): its diffs open in a window, on a click on a file.
  vertical() { return Boolean(this.host.isWide?.() && this.host.inspectorRight?.()); }
  // The wide inspector at the bottom shows the first file's diff at once.
  autoDiff() { return this.host.isWide() && !this.vertical(); }

  // The diff of one file in a window over the panel (the vertical inspector's click on a file).
  popupDiff(path, rows) {
    const side = this.compare ? `${this.compare.base.slice(0, 8)}..${this.compare.target.slice(0, 8)}` : (this.selected ?? "").slice(0, 8);
    openOverlay({ mod: "git-client", kind: "dialog", ...dialogSize(),
      props: { role: "diff", title: path, side, rows, sides: this.diffSides() } });
  }

  openCompareDiff(base, target, file, cx, { notify = true, popup = false } = {}) {
    this.diff = { path: file.path, rows: null, width: 300 };
    this.detailsDiffView.setRows([]);
    const ws = ignoreWhitespace();
    cx.spawn(async (cx) => {
      let rows;
      try {
        const r = await exec("git", [...READ, ...compareDiffArgs(base, target, file.path, { ignoreWhitespace: ws })], { cwd: this.root, on: this.on });
        if (r.code !== 0) throw new Error(r.stderr.trim());
        rows = diffRows(r.stdout) ?? [{ kind: "", text: file.binary ? "Binary file changed" : ws ? "Only whitespace changes" : "No text changes" }];
      } catch (e) { rows = [{ kind: "", text: `Can't show this diff: ${e?.message ?? e}` }]; }
      if (this.compare?.base === base && this.compare?.target === target && this.diff?.path === file.path) {
        this.diff = { path: file.path, rows, width: Math.max(300, ...rows.map((r) => r.text.length * 6.6 + 60)) };
        this.detailsDiffView.setRows(rows);
        if (popup) this.popupDiff(file.path, rows);
      }
      cx.notify();
    });
    if (notify) cx.notify();
  }

  moveCommit(step, cx) {
    if (this.state !== "ready" || !this.commits.length) return false;
    const wide = this.host.isWide();
    const minIdx = !wide && this.commits[0]?.uncommitted ? 1 : 0;
    if (minIdx >= this.commits.length) return false;
    let cur = -1;
    if (this.selected) cur = this.index.get(this.selected) ?? -1;
    else if (this.compare) cur = this.index.get(this.compareAnchor ?? this.compare.target) ?? -1;
    else if (this.highlightHash) cur = this.index.get(this.highlightHash) ?? -1;
    else if (wide && this.host.inspector === "changes" && this.commits[0]?.uncommitted) cur = 0;

    const nextIdx = cur < minIdx || cur >= this.commits.length
      ? (step > 0 ? minIdx : this.commits.length - 1)
      : Math.max(minIdx, Math.min(this.commits.length - 1, cur + step));
    const commit = this.commits[nextIdx];
    if (!commit) return false;
    this.highlightHash = null;
    this.host.focusPane = "graph";
    if (commit.uncommitted) {
      this.clearSelection();
      this.host.openInspector("changes", cx, { focus: "graph" });
      this.listScroll.scroll_to_item(nextIdx);
      cx.notify();
      return true;
    }
    this.selected = commit.hash;
    this.compare = null;
    this.compareAnchor = commit.hash;
    this.details = null;
    this.diff = null;
    this.detailsDiffView.setRows([]);
    this.loadDetails(commit, cx);
    if (wide) this.host.openInspector("commit", cx, { focus: "graph" });
    this.listScroll.scroll_to_item(nextIdx);
    if (nextIdx >= this.commits.length - 4 && this.hasMore && !this.loading && this.moreAsked !== this.limit) {
      this.moreAsked = this.limit;
      cx.spawn(async (cx) => this.loadMore(cx));
    }
    cx.notify();
    return true;
  }

  // The files of the details that show: the first FILES_SHOWN, or with a filter the first ones that match
  // (the filter looks at every file, also those after the limit).
  shownFiles(d = this.details) {
    if (!d?.files) return { files: [], more: 0, matches: 0 };
    if (!this.fileFilter.active) return { files: d.files, more: d.more, matches: d.all.length };
    const hits = this.fileFilter.apply(d.all);
    return { files: hits.slice(0, FILES_SHOWN), more: Math.max(0, hits.length - FILES_SHOWN), matches: hits.length };
  }

  firstFile(d) { return this.shownFiles(d).files[0] ?? d.files[0]; }

  // The filter field over the files. It goes in the first child of the list, so the file rows keep their
  // direct indices 1..N for scroll_to_item.
  filterBar(t, matches = this.shownFiles().matches, total = this.details.all.length) {
    return v_flex().w_full().flex_none()
      .child(this.fileFilter.bar(t, matches, total))
      .when(this.fileFilter.active && !matches, (e) => e.child(div().py(4).text_size(11.5).text_color(t.dim).child("No files match the filter")));
  }

  moveFile(step, cx) {
    const { files } = this.shownFiles();
    if (!files.length) return false;
    const cur = this.diff ? files.findIndex((f) => f.path === this.diff.path) : -1;
    const nextIdx = stepIndex(cur, files.length, step);
    const file = files[nextIdx];
    if (!file) return false;
    if (!this.diff || this.diff.path !== file.path) {
      if (this.compare) this.openCompareDiff(this.compare.base, this.compare.target, file, cx);
      else if (this.selected) {
        const commit = this.commits[this.index.get(this.selected)];
        if (!commit) return false;
        this.openDiff(commit, file, cx);
      } else return false;
    }
    this.detailsScroll.scroll_to_item(nextIdx === 0 && step < 0 ? 0 : nextIdx + 1);
    return true;
  }

  loadDetails(commit, cx) {
    const hash = commit.hash, git = (args) => exec("git", [...READ, ...args], { cwd: this.root, on: this.on });
    const key = `${this.on}\0${this.root}\0${hash}`, known = !commit.uncommitted && this.commitDetails.get(key);
    if (known) {
      this.details = known;
      if (this.autoDiff() && known.files?.length && !this.diff) this.openDiff(commit, this.firstFile(known), cx);
      return;
    }
    cx.spawn(async (cx) => {
      try {
        let details;
        if (commit.uncommitted) {
          const numstat = this.head ? await git(["diff", "--no-renames", "--no-ext-diff", "--numstat", "HEAD"]) : { stdout: "" };
          const stats = joinFiles(this.files.map((f) => `${f.status}\t${f.path}`).join("\n"), numstat.stdout);
          details = { files: stats.slice(0, FILES_SHOWN), more: Math.max(0, stats.length - FILES_SHOWN), all: stats };
        } else {
          const args = fileArgs(commit);
          const [body, status, numstat] = await Promise.all([git(["show", "-s", "--format=%an%x1f%ae%x1f%cn%x1f%ct%x1f%B", hash]), git(args.status), git(args.numstat)]);
          if (body.code !== 0) throw new Error(body.stderr.trim());
          const [author, email, committer, committed, message] = body.stdout.split("\x1f");
          const files = joinFiles(status.stdout, numstat.stdout);
          details = { author, email, committer, committed: Number(committed), message: (message ?? "").trim(), files: files.slice(0, FILES_SHOWN), more: Math.max(0, files.length - FILES_SHOWN), all: files };
          keep(this.commitDetails, key, details, DETAILS);
        }
        if (this.selected === hash) {
          this.details = details;
          if (this.autoDiff() && details.files?.length && !this.diff) this.openDiff(commit, this.firstFile(details), cx);
        }
      } catch (e) { if (this.selected === hash) this.details = { error: String(e?.message ?? e) }; }
      cx.notify();
    });
  }

  openDiff(commit, file, cx, { notify = true, popup = false } = {}) {
    this.diff = { path: file.path, rows: null, width: 300 };
    this.detailsDiffView.setRows([]);
    const hash = commit.hash, ws = ignoreWhitespace();
    cx.spawn(async (cx) => {
      let rows;
      try {
        if (commit.uncommitted && file.untracked) {
          const text = await readTextFile(`${this.root}/${file.path}`, { on: this.on }).catch(() => null);
          rows = text === null || text.includes("\0") ? [{ kind: "", text: "Binary or unreadable file" }]
            : diffRows(`@@ -0,0 +1 @@\n${text.slice(0, 400000).split("\n").slice(0, 3000).map((l) => `+${l}`).join("\n")}`);
        } else {
          const r = await exec("git", [...READ, ...diffArgs(commit, file.path, { ignoreWhitespace: ws })], { cwd: this.root, on: this.on });
          if (r.code !== 0) throw new Error(r.stderr.trim());
          rows = diffRows(r.stdout) ?? [{ kind: "", text: file.binary ? "Binary file changed" : ws ? "Only whitespace changes" : "No text changes" }];
        }
      } catch (e) { rows = [{ kind: "", text: `Can't show this diff: ${e?.message ?? e}` }]; }
      if (this.selected === hash && this.diff?.path === file.path) {
        this.diff = { path: file.path, rows, width: Math.max(300, ...rows.map((r) => r.text.length * 6.6 + 60)) };
        this.detailsDiffView.setRows(rows);
        if (popup) this.popupDiff(file.path, rows);
      }
      cx.notify();
    });
    if (notify) cx.notify();
  }

  // Esc: closes a diff, then the details, then clears the search. False: nothing to close.
  escape(cx) {
    if (this.diff) this.diff = null;
    else if (this.compare || this.selected) this.clearSelection();
    else if (this.filter) this.clearSearch(cx);
    else return false;
    cx.notify();
    return true;
  }

  // ---- drawing

  refsCell(labels, color, t, mono, refsW, marker = null) {
    const rowH = this.rowH(), layout = refsColumnLayout(labels, refsW);
    const cell = div().relative().flex_none().w(refsW).h(rowH).overflow_hidden()
      .when(Boolean(marker), (e) => e.child(div().absolute().left(0).top(0).bottom(0).w(2).bg(marker)));
    if (!layout) return cell;
    const { primary, text, lead, trail, pillX, pillW, badgeText, badgeX, badgeW, connectorStartX, compact } = layout;
    const current = primary.kind === "branch" && primary.head;
    const edge = primary.kind === "tag" ? t.ansi3 : primary.kind === "head" ? t.accent : color;
    const fg = current || primary.kind === "head" ? t.background : primary.kind === "tag" ? t.ansi3 : t.foreground;
    const top = Math.round((rowH - 20) / 2);
    const pill = h_flex().absolute().left(pillX).top(top).w(pillW).h(20).px(compact ? 4 : 5).gap(compact ? REFS_COL.C_GAP : 4).items_center().rounded(4)
      .border_1().border_color(current || primary.kind === "head" ? edge : tint(edge, "88")).overflow_hidden()
      .bg(current || primary.kind === "head" ? edge : tint(edge, "28"))
      // The UI font (proportional): narrower than the terminal's monospace one.
      .when(Boolean(lead), (e) => e.child(svg(icon(lead)).size(10).flex_none().text_color(fg)))
      .when(!compact, (e) => e.child(div().flex_1().min_w(0).truncate().text_size(REFS_COL.FONT).text_color(fg).child(text)))
      .children(trail.map((g) => svg(icon(g)).size(10).flex_none().text_color(fg)));
    const connY = Math.round(rowH / 2), connW = Math.max(0, refsW - connectorStartX);
    return cell
      .when(connW > 0, (e) => e.child(div().absolute().left(connectorStartX).top(connY).w(connW).h(1).bg(tint(edge, "66"))))
      .child(pill)
      .when(Boolean(badgeText), (e) => e.child(
        h_flex().absolute().left(badgeX).top(top).w(badgeW).h(20).items_center().justify_center().rounded(4)
          .bg(tint(edge, "24")).border_1().border_color(tint(edge, "66"))
          .text_size(10).text_color(t.foreground).child(badgeText)));
  }

  // The built geometry of a row (its lanes' paths, its ribbon). Paths and backgrounds are immutable and can be
  // painted again, so a row is built once per history, look and size: building them again on every frame took
  // the list's render past Herdr's time limit with a tall graph, and an interrupted render draws no rows at all.
  rowGeom(id, key, make) {
    if (this.geomCache?.key !== key) this.geomCache = { key, rows: new Map() };
    const rows = this.geomCache.rows;
    let g = rows.get(id);
    if (!g) { g = make(); rows.set(id, g); }
    return g;
  }

  graphCell(row, commit, colors, t, width, marker = null, opts = {}) {
    const full = this.isFull(), rowH = this.rowH(), pad = this.graphPad(), step = this.laneStep();
    const x = (lane) => pad + lane * step + step / 2, y = (v) => v * rowH;
    // Elements are scaled by the zoom; before Herdr 0.1.12 a list's paint_path wasn't, so the lines scale to match the dots.
    const z = this.pathScale(), px = (lane) => x(lane) * z, py = (v) => y(v) * z;
    const column = full && this.isColumn();
    const geomKey = [full, column, rowH, pad, step, z, width, t.dim, t.background, ...colors].join("|");
    const geom = this.rowGeom(commit.hash, geomKey, () => ({ paths: this.lanePaths(row, colors, t, { full, column, z, px, py }), ribbon: new Map() }));
    const color = commit.uncommitted ? t.dim : colors[(row.color ?? row.lane) % colors.length];
    if (!full) {
      const dot = div().absolute().left(x(row.lane) - 4).top(rowH / 2 - 4).size(8).rounded(4);
      return div().relative().flex_none().w(width).h(rowH).overflow_hidden()
        .when(Boolean(marker), (e) => e.child(div().absolute().left(0).top(0).bottom(0).w(2).bg(marker)))
        .children(geom.paths.map(({ path, color }) => window.paint_path(path, color).absolute().top(0).left(0).size_full()))
        // HEAD is a ring, as in Git Graph; uncommitted changes a gray one.
        .child(commit.head || commit.uncommitted ? dot.bg(t.background).border(2).border_color(color) : dot.bg(color));
    }

    const { hasRefs = false, isSelected = false, flat = false } = opts;
    const cx0 = x(row.lane), cy0 = rowH / 2;
    let ribbonEl = null;
    if (!flat && !commit.uncommitted) {
      const rx0 = px(row.lane), rx1 = width * z;
      if (rx1 > rx0) {
        let rb = geom.ribbon.get(isSelected);
        if (!rb) {
          const band = Math.min(rowH - 4, column ? 20 : 22);
          const ry0 = (isSelected ? 0 : (rowH - band) / 2) * z, ry1 = (isSelected ? rowH : (rowH + band) / 2) * z;
          rb = {
            path: PathBuilder.fill().add_polygon([[rx0, ry0], [rx1, ry0], [rx1, ry1], [rx0, ry1]], true).build(),
            bg: Background.linear_gradient(90, tint(color, isSelected ? "58" : "24"), tint(color, isSelected ? "2c" : "0c")),
          };
          geom.ribbon.set(isSelected, rb);
        }
        ribbonEl = window.paint_path(rb.path, rb.bg).absolute().top(0).left(0).size_full();
      }
    }

    let nodeEl;
    if (commit.uncommitted) {
      const r0 = column ? 5 : 9, ncx = cx0 * z, ncy = cy0 * z, rad = r0 * z, k = rad * 0.5523;
      const circle = PathBuilder.stroke(1.5 * z).dash_array([3 * z, 2.5 * z])
        .move_to(ncx, ncy - rad)
        .cubic_bezier_to(ncx + rad, ncy, ncx + k, ncy - rad, ncx + rad, ncy - k)
        .cubic_bezier_to(ncx, ncy + rad, ncx + rad, ncy + k, ncx + k, ncy + rad)
        .cubic_bezier_to(ncx - rad, ncy, ncx - k, ncy + rad, ncx - rad, ncy + k)
        .cubic_bezier_to(ncx, ncy - rad, ncx - rad, ncy - k, ncx - k, ncy - rad)
        .close().build();
      nodeEl = [
        div().absolute().left(cx0 - r0).top(cy0 - r0).size(r0 * 2).rounded(r0).bg(t.background),
        window.paint_path(circle, t.muted).absolute().top(0).left(0).size_full(),
        column ? null : div().absolute().left(cx0 - r0).top(cy0 - r0).size(r0 * 2).flex().items_center().justify_center()
          .child(svg(icon("changes")).size(10).text_color(t.muted)),
      ].filter(Boolean);
    } else if (column) {
      // A dot, as in the classic graph; HEAD is a ring. The avatar has a column of its own.
      nodeEl = [commit.head
        ? div().absolute().left(cx0 - 5.5).top(cy0 - 5.5).size(11).rounded(5.5).bg(t.background).border(2).border_color(color)
        : div().absolute().left(cx0 - 4.5).top(cy0 - 4.5).size(9).rounded(4.5).bg(color)];
    } else {
      const isMerge = commit.parents.length > 1;
      nodeEl = [
        graphAvatar(commit, color, t).absolute().left(cx0 - AVATAR_RADIUS).top(cy0 - AVATAR_RADIUS),
        isMerge ? div().absolute().left(cx0 + 4).top(cy0 + 4).size(9).rounded(4.5).bg(color).border_1().border_color(t.background)
          .flex().items_center().justify_center().child(svg(icon("merge")).size(6).text_color(t.background)) : null,
      ].filter(Boolean);
    }

    const connW = hasRefs && this.showRefsCol() ? Math.max(0, Math.round(cx0 - (column ? 5 : AVATAR_RADIUS))) : 0;
    return div().relative().flex_none().w(width).h(rowH).overflow_hidden()
      .when(Boolean(marker), (e) => e.child(div().absolute().left(0).top(0).bottom(0).w(2).bg(marker)))
      .when(Boolean(ribbonEl), (e) => e.child(ribbonEl))
      .when(connW > 0, (e) => e.child(div().absolute().left(0).top(Math.round(cy0)).w(connW).h(1).bg(tint(color, "66"))))
      .children(geom.paths.map(({ path, color }) => window.paint_path(path, color).absolute().top(0).left(0).size_full()))
      .children(nodeEl)
      .child(div().absolute().right(0).top(0).bottom(0).w(isSelected ? 2 : 1).bg(isSelected ? color : t.border));
  }

  // One stroked path per color: a row is a handful of paints, however many lanes cross it.
  lanePaths(row, colors, t, { full, column, z, px, py }) {
    const paths = new Map(), strokeW = (full && !column ? 2 : 1.5) * z, rBase = (column ? 4 : 6) * z;
    for (const [a, ya, b, yb, c, dashed] of row.segments) {
      const color = dashed ? t.dim : colors[(c ?? 0) % colors.length], key = `${color}${dashed ? "-" : ""}`;
      let p = paths.get(key)?.p ?? (dashed ? PathBuilder.stroke(strokeW).dash_array([3 * z, 3 * z]) : PathBuilder.stroke(strokeW));
      if (a === b) {
        p = p.move_to(px(a), py(ya)).line_to(px(b), py(yb));
      } else if (full && ya === 0 && yb === 0.5) {
        const x0 = px(a), y0 = py(ya), x1 = px(b), y1 = py(yb), dir = x1 > x0 ? 1 : -1;
        const r = Math.min(rBase, Math.abs(x1 - x0) * 0.5, Math.abs(y1 - y0) * 0.45);
        p = p.move_to(x0, y0).line_to(x0, y1 - r).curve_to(x0 + dir * r, y1, x0, y1).line_to(x1, y1);
      } else if (full && ya === 0.5 && yb === 1) {
        const x0 = px(a), y0 = py(ya), x1 = px(b), y1 = py(yb), dir = x1 > x0 ? 1 : -1;
        const r = Math.min(rBase, Math.abs(x1 - x0) * 0.5, Math.abs(y1 - y0) * 0.45);
        p = p.move_to(x0, y0).line_to(x1 - dir * r, y0).curve_to(x1, y0 + r, x1, y0).line_to(x1, y1);
      } else {
        const mid = (py(ya) + py(yb)) / 2;
        p = p.move_to(px(a), py(ya)).cubic_bezier_to(px(b), py(yb), px(a), mid, px(b), mid);
      }
      paths.set(key, { p, color });
    }
    return [...paths.values()].map(({ p, color }) => ({ path: p.build(), color }));
  }

  // The avatar column of the compact graph column: the author's picture in a ring of the lane's color.
  avatarCell(commit, color, t) {
    const rowH = this.rowH(), cell = div().relative().flex_none().w(AVATAR_COL).h(rowH).flex().items_center().justify_center();
    if (commit.uncommitted) return cell;
    return cell.child(graphAvatar(commit, color, t));
  }

  label(label, color, t, mono) {
    const current = label.kind === "branch" && label.head;
    const edge = label.kind === "tag" ? t.ansi3 : label.kind === "head" ? t.accent : color;
    return h_flex().flex_none().w(label.width).h(18).rounded(5).border_1().border_color(edge).overflow_hidden()
      .when(current, (e) => e.bg(color)).when(label.kind === "head", (e) => e.bg(t.accent))
      .children(label.parts.map((part, i) => {
        const fg = current || part.kind === "head" ? t.background : part.kind === "tag" ? t.ansi3 : i > 0 ? t.muted : t.foreground;
        // [lead] text [trail]: a laptop for the local branch, the provider's icon for its remote (no "origin/" text).
        return h_flex().w(part.width).h_full().flex_none().px(LABEL.PAD).gap(3).items_center().overflow_hidden()
          .when(i > 0, (e) => e.border_l(1).border_color(edge).bg(current ? t.background + "33" : edge + "1f"))
          .when(Boolean(part.lead), (e) => e.child(svg(icon(part.lead)).size(10).flex_none().text_color(fg)))
          .when(Boolean(part.text), (e) => e.child(div().flex_none().text_size(LABEL.FONT).text_color(fg).child(part.text)))
          .children((part.trail ?? []).map((g) => svg(icon(g)).size(10).flex_none().text_color(fg)));
      }));
  }

  row(i, t, colors, mono, width) {
    const commit = this.commits[i], row = this.rows[i], color = colors[(row.color ?? row.lane) % colors.length];
    const full = this.isFull(), showRefs = this.showRefsCol(), refsW = this.refsWidth();
    const fg = !commit.head && (commit.uncommitted || commit.parents.length > 1) ? t.muted : t.foreground;
    const isBase = this.compare?.base === commit.hash, isTarget = this.compare?.target === commit.hash;
    const isUncommittedSelected = commit.uncommitted && this.host.isWide() && this.host.inspector === "changes" && !this.selected && !this.compare;
    const isSelected = this.selected === commit.hash || isBase || isTarget || isUncommittedSelected;
    const isHighlighted = !isSelected && this.highlightHash === commit.hash;
    const marker = isBase ? t.ansi1 : isTarget ? t.ansi2 : null;
    const labels = this.labels.get(commit.hash) ?? [];
    const graphEl = this.graphShown() ? this.graphCell(row, commit, colors, t, width, showRefs ? null : marker, {
      hasRefs: labels.length > 0, isSelected, flat: Boolean(this.filter),
    }) : null;
    const graphPart = !graphEl ? null : this.isColumn()
      ? h_flex().flex_none().gap(0).items_center().child(graphEl).child(this.avatarCell(commit, commit.uncommitted ? t.dim : color, t))
      : graphEl;
    const leading = showRefs
      ? h_flex().flex_none().gap(0).items_center().child(this.refsCell(labels, color, t, mono, refsW, marker)).when(Boolean(graphPart), (e) => e.child(graphPart))
      : graphPart;
    return h_flex().id(`c-${commit.hash}`).w_full().h(this.rowH()).flex_none().pr(10).gap(LABEL.GAP).items_center().overflow_hidden()
      .when(commit.head && !isSelected && !isHighlighted, (e) => e.bg(tint(color, "14")))
      .when(isHighlighted, (e) => e.bg(t.accent + "20"))
      .when(isSelected, (e) => e.bg(full && !commit.uncommitted ? tint(color, "22") : t.selected)).hover((s) => s.bg(t.hover))
      .when(Boolean(leading), (e) => e.child(leading))
      // Labels and description clip together, so many labels never push the fixed columns out.
      // Badges sit after subject so label x-offsets (measured from graphWidth) stay exact.
      .child(h_flex().flex_1().min_w(0).h_full().gap(LABEL.GAP).items_center().overflow_hidden()
        .when(!showRefs, (e) => e.children(labels.map((l) => this.label(l, color, t, mono))))
        .when(this.shows("message"), (e) => e.child(div().flex_1().min_w(0).truncate().text_color(fg).child(commit.subject)))
        .when(isBase || isTarget, (e) => {
          const badgeColor = isBase ? t.ansi1 : t.ansi2;
          return e.child(h_flex().flex_none().h(16).px(5).items_center().rounded(4)
            .bg(badgeColor + "24").border_1().border_color(badgeColor + "66")
            .text_size(10).text_color(badgeColor)
            .child(isBase ? "From" : "To"));
        }))
      // The same columns as the header (trailing()): the header menu hides them in both.
      .children(this.trailing().map((k) => k === "date"
        ? div().w(this.cols.date).flex_none().text_right().truncate().text_color(t.muted).child(commit.uncommitted ? "*" : ago(commit.time))
        : k === "author"
          ? div().w(this.cols.author).flex_none().truncate().text_color(t.muted).child(commit.uncommitted ? "*" : commit.author)
          : div().w(this.cols.hash).flex_none().font_family(mono).text_size(11).text_color(t.muted).child(commit.uncommitted ? "*" : commit.hash.slice(0, 8))));
  }

  toolbar(t) {
    const scope = (id, text, on, action) => div().id(id).h(22).px(9).flex().items_center().rounded(5).text_size(11.5).cursor_pointer()
      .bg(on ? t.accent + "20" : t.background).text_color(on ? t.accent : t.muted)
      .hover((s) => s.text_color(t.foreground)).on_click(action).child(text);
    return h_flex().h(34).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
      .child(h_flex().p(2).gap(2).rounded(7).bg(t.background).border_1().border_color(t.border)
        .child(scope("gc-all", "All branches", this.all, (_e, cx) => this.setScope(true, cx)))
        .child(scope("gc-current", "Current", !this.all, (_e, cx) => this.setScope(false, cx))))
      .child(h_flex().id("gc-remotes").h(24).px(6).gap(6).items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.setRemotes(cx))
        .child(div().size(13).rounded(3).border_1().border_color(this.remotes ? t.accent : t.input).when(this.remotes, (e) => e.bg(t.accent)).flex().items_center().justify_center()
          .when(this.remotes, (e) => e.child(svg(icon("check")).size(10).text_color(t.accent_foreground))))
        .child("Remotes"))
      .when(Boolean(this.branchFilter), (e) => e.child(h_flex().id("gc-bfilter").h(22).pl(8).pr(5).gap(5).items_center().rounded(6)
        .bg(t.accent + "22").border_1().border_color(t.accent + "55").text_size(11).text_color(t.accent).cursor_pointer()
        .tooltip("Showing only commits reachable from this branch. Click to clear.")
        .on_click((_e, cx) => this.setBranchFilter(null, cx))
        .child(svg(icon("branch")).size(11).flex_none())
        .child(div().max_w(160).truncate().child(this.branchFilter))
        .child(svg(icon("x")).size(11).flex_none())))
      .child(div().flex_1())
      .when(Boolean(this.head), (e) => e.child(h_flex().id("gc-jump-head").h(24).px(7).gap(4).items_center().rounded(6).cursor_pointer()
        .bg(t.background).border_1().border_color(t.border).text_size(11).text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
        .tooltip("Jump to HEAD commit (Ctrl+G)")
        .on_click((_e, cx) => this.scrollToCommit(this.head, this.current ?? "HEAD", cx))
        .child(svg(icon("commit")).size(11).text_color(t.accent))
        .child("HEAD")))
      .when(!(Array.isArray(shared("herdr-mods.disabled")) && shared("herdr-mods.disabled").includes("visual-review")), (e) => {
        const vr = visualReviewSelection({ compare: this.compare, selected: this.selected, commits: this.commits, index: this.index, uncommittedKey: UNCOMMITTED });
        return e.child(h_flex().id("gc-visual-review").h(24).px(8).gap(5).items_center().rounded(6).cursor_pointer()
          .bg(t.background).border_1().border_color(t.border).text_size(11).text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
          .tooltip(vr.tooltip)
          .on_click(() => run("tab.new", { name: "Visual Review", mod: "visual-review", props: { cwd: this.root, on: this.on ?? null, selection: vr.selection } }))
          .child(svg(icon("graph")).size(12).text_color(t.accent))
          .child("Visual Review"));
      });
  }

  searchBar(t) {
    return h_flex().bg(t.chrome).h(36).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
      .child(h_flex().id("gc-search").flex_1().min_w(0).h(26).px(8).gap(6).items_center().rounded(7).border_1()
        .border_color(this.typing ? t.accent : t.border).bg(t.background).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg(icon("search")).size(12).flex_none().text_color(t.dim))
        .child(Input.new(this.search).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground)))
      .when(Boolean(this.filter), (e) => e
        .child(div().flex_none().text_size(11).text_color(t.dim).child(this.state === "ready" ? count(this.commits.length, "commit") + (this.hasMore ? "+" : "") : ""))
        .child(h_flex().id("gc-search-clear").size(24).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.clearSearch(cx))
          .child(svg(icon("x")).size(12))));
  }

  columns(t, width) {
    const head = (text, w) => div().when(w !== undefined, (e) => e.w(w).flex_none()).truncate().child(text);
    const titles = { date: "Date", author: "Author", hash: "Commit" };
    // Handles stand in for the rows' gaps, 1px wider each side.
    const handle = (key) => div().id(`gc-col-${key}`).w(LABEL.GAP + 2).mx(-1).h_full().flex_none().flex().justify_center().cursor_col_resize()
      .on_mouse_down("left", (e, cx) => this.startDrag(key, e, cx))
      .child(div().w(1).h_full().when(this.drag?.key === key, (e) => e.bg(t.accent)))
      .hover((s) => s.bg(t.border));
    const showRefs = this.showRefsCol(), refsW = this.refsWidth();
    const avatarHead = this.isColumn()
      ? div().w(AVATAR_COL).flex_none().h_full().flex().items_center().justify_center().child(svg(icon("user")).size(12).text_color(t.muted))
      : null;
    const graphHead = !this.graphShown() ? null : avatarHead
      ? h_flex().flex_none().h_full().items_center().child(head(this.filter ? "" : "Graph", width).pl(this.graphPad())).child(avatarHead)
      : head(this.filter ? "" : "Graph", width).pl(this.graphPad());
    const leading = showRefs
      ? h_flex().relative().flex_none().h_full().items_center()
          .child(head("Refs", refsW).pl(REFS_COL.PAD_L))
          .when(Boolean(graphHead), (e) => e.child(graphHead))
          .child(div().id("gc-col-refs").absolute().left(refsW - 4).top(0).bottom(0).w(8).flex().justify_center().cursor_col_resize()
            .on_mouse_down("left", (e, cx) => this.startDrag("refs", e, cx))
            .child(div().w(1).h_full().bg(this.drag?.key === "refs" ? t.accent : t.border))
            .hover((s) => s.bg(t.border)))
      : graphHead;
    // The rows' gap after their leading cells: the graph's resize handle, or a plain gap without a graph.
    const gap = !leading ? null : this.graphShown() && !this.filter ? handle(this.graphKey()) : div().w(LABEL.GAP).flex_none();
    return h_flex().id("gc-col-head").h(24).flex_none().pr(10).items_center().border_b(1).border_color(t.border).bg(t.chrome).text_size(11).text_color(t.muted)
      // A right-click on the header: the menu that shows or hides the columns and the compact graph column.
      .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.columnsMenu(e); })
      .when(Boolean(leading), (e) => e.child(leading)).when(Boolean(gap), (e) => e.child(gap))
      .child(div().flex_1().min_w(0).child(this.shows("message") ? "Description" : ""))
      .children(this.trailing().flatMap((k) => [handle(k), head(titles[k], this.cols[k]).when(k === "date", (e) => e.text_right())]));
  }

  columnsMenu(e) {
    openOverlay({ mod: "git-client", kind: "popup", at: atEvent(e), width: 230, height: columnsMenuHeight(), props: { role: "columns" } });
  }

  scheduleScrollCheck(cx) {
    if (this.scrollCheckPending) return;
    this.scrollCheckPending = true;
    cx.timer.after(80, (cx) => { this.scrollCheckPending = false; cx.notify(); });
  }

  list(t, mono) {
    frameZoom = settings()?.zoom ?? 1;
    const colors = laneColors(t), width = this.graphWidth(), count = this.commits.length + (this.hasMore ? 1 : 0);
    const showTop = (this.listScroll?.offset?.()?.y ?? 0) > 240;
    const listId = `${this.listId}-${graphStyle()}`;
    return div().id("gc-list-wrap").size_full().min_h(0).relative()
      .on_scroll_wheel((_e, cx) => { this.setRefsHint(null, cx); this.scheduleScrollCheck(cx); })
      // The rows of a virtual list can't carry a tooltip (it is a handler, and rows are drawn during layout):
      // the list's box follows the pointer and draws the Refs column's hint itself.
      .on_mouse_move((e, cx) => this.trackRefsHint(e, cx))
      .on_hover((on, cx) => { if (!on) this.setRefsHint(null, cx); })
      .on_mouse_down("left", (e, cx) => this.pressGraph(e, cx))
      .on_window_mouse_move((e, cx) => this.moveRef(e, cx))
      .on_window_mouse_up("left", (e, cx) => this.dropRef(e, cx))
      .child(v_virtual_list(listId, count, this.listRow(), (i) => this.commits[i]?.hash ?? "more",
        (range, cx) => {
          // Scrolling to the end loads the next page, as Git Graph does; the row also takes a click.
          if (range.end > this.commits.length && this.hasMore && !this.loading && this.moreAsked !== this.limit) {
            this.moreAsked = this.limit;
            cx.spawn(async (cx) => this.loadMore(cx));
          }
          return Array.from({ length: range.end - range.start }, (_x, k) => range.start + k).map((i) => i < this.commits.length
            ? this.row(i, t, colors, mono, width)
            : div().id("gc-more").h(this.rowH()).flex_none().px(14).flex().items_center().text_color(t.accent).hover((s) => s.bg(t.hover))
              .child(this.loading ? "Loading more commits…" : `Load ${PAGE} more commits`));
        })
        .track_scroll(this.listScroll)
        // Rows of a virtual list can't hold their own handlers: the list reports the row's key.
        .on_item_click((key, cx) => this.clicked(key, cx))
        .on_item_secondary_click((key, e, cx) => this.contextMenu(key, e, cx))
        .size_full())
      .child(Scrollbar.vertical(listId).viewport_from_layout().absolute().inset_0())
      .when(showTop, (e) => e.child(
        h_flex().id("gc-scroll-top").absolute().right(14).bottom(10).h(24).px(8).gap(4).items_center().rounded(12)
          .bg(t.raised).border_1().border_color(t.border).text_size(11).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
          .tooltip("Back to top")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.listScroll.scroll_to_item(0, "top"); this.scheduleScrollCheck(cx); })
          .child("↑ Top")))
      .when(Boolean(this.refsHint), (e) => e.child(this.refsHintBox(t)))
      .when(Boolean(this.refDrag?.active), (e) => e.child(this.dragHint(t)));
  }

  dragHint(t) {
    const d = this.refDrag, { width, height } = this.listScroll.viewport_size();
    const to = this.refAt(d.x, d.y);
    const valid = canDropRef(d.from, to);
    const text = valid ? `${d.from.name} → ${to.name}` : `Drag ${d.from.name} onto another branch or tag`;
    const w = Math.min(width - 8, textWidth(text, 12) + 42);
    const x = Math.max(4, Math.min(width - w - 4, d.x + 12));
    const y = Math.max(0, Math.min(height - 28, d.y + 44 < height ? d.y + 14 : d.y - 40));
    return div().absolute().inset_0().overflow_hidden()
      .when(valid, (e) => e.child(div().absolute().left(0).right(0)
        .top(this.index.get(to.hash) * this.listRow() - this.listScroll.offset().y).h(this.listRow())
        .bg(tint(t.accent, "20")).border_1().border_color(t.accent)))
      .child(h_flex().absolute().left(x).top(y).w(w).h(28).px(8).gap(6).items_center().rounded(6)
        .bg(t.popover).border_1().border_color(valid ? t.accent : t.border).shadow_md()
        .child(svg(icon(valid ? "merge" : "branch")).size(14).flex_none().text_color(valid ? t.accent : t.muted))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(text)));
  }

  // A ref under the pointer shows its hint: its full name, its icons, and where it stands against its upstream.
  // In the Refs column, the pill or its "+N" names every ref of the row (as GitKraken does); inline, the label
  // under the pointer names itself.
  trackRefsHint(e, cx) {
    if (this.drag || e?.pressed_button || this.filter) return this.setRefsHint(null, cx);
    const u = this.unit(), x = (e.local_position?.x ?? 0) / u, y = (e.local_position?.y ?? 0) / u;
    const rowH = this.listRow(), offset = this.listScroll?.offset?.()?.y ?? 0;
    const idx = Math.floor((y + offset) / rowH), commit = this.commits[idx];
    const labels = commit && !commit.uncommitted ? this.labels.get(commit.hash) : null;
    if (!labels?.length) return this.setRefsHint(null, cx);
    const top = idx * rowH - offset, row = this.rows[idx];
    const colors = laneColors(theme()), color = colors[(row?.color ?? row?.lane ?? 0) % colors.length];
    if (this.showRefsCol()) {
      const refsW = this.refsWidth(), layout = x < refsW ? refsColumnLayout(labels, refsW) : null;
      if (!layout || x < layout.pillX || x >= layout.connectorStartX) return this.setRefsHint(null, cx);
      return this.setRefsHint({ key: commit.hash, top, left: layout.pillX, color, rows: refHintRows(labels) }, cx);
    }
    const hit = hitLabel(labels, x, this.leadWidth(), this.labelLimit());
    if (!hit) return this.setRefsHint(null, cx);
    this.setRefsHint({ key: `${commit.hash}:${labels.indexOf(hit.label)}`, top, left: hit.left, color, rows: refHintRows([hit.label]) }, cx);
  }

  setRefsHint(hint, cx) {
    if ((hint?.key ?? null) === (this.refsHint?.key ?? null) && hint?.top === this.refsHint?.top) return;
    this.refsHint = hint;
    cx.notify();
  }

  // The hint draws each ref as the Refs column's pill (same icons and colors), then its note in muted text.
  refsHintBox(t) {
    const h = this.refsHint, rowH = this.listRow(), ROW = 20, GAP = 3;
    const height = 12 + h.rows.length * ROW + (h.rows.length - 1) * GAP;
    const pillW = (r) => Math.ceil(12 + ((r.lead ? 1 : 0) + r.trail.length) * 14 + textWidth(r.text, 11, r.head));
    const width = 16 + Math.max(...h.rows.map((r) => pillW(r) + (r.note ? 8 + textWidth(r.note, 11) : 0)));
    // Below its row, or above it near the list's bottom edge; never past the list's right edge.
    const below = h.top + rowH + 2, viewH = this.listScroll?.viewport_size?.()?.height ?? 0;
    const top = viewH && below + height > viewH ? Math.max(0, h.top - height - 2) : below;
    const left = Math.max(2, this.width ? Math.min(h.left, this.width - width - 12) : h.left);
    return v_flex().absolute().left(left).top(top).px(6).py(6).gap(GAP).rounded(6)
      .bg(t.popover).border_1().border_color(t.border).shadow_md()
      .children(h.rows.map((r) => {
        const edge = r.kind === "tag" ? t.ansi3 : r.kind === "head" ? t.accent : h.color;
        const filled = r.head || r.kind === "head";
        const fg = filled ? t.background : r.kind === "tag" ? t.ansi3 : t.foreground;
        return h_flex().h(ROW).gap(8).items_center()
          .child(h_flex().flex_none().h(18).px(5).gap(4).items_center().rounded(4)
            .border_1().border_color(filled ? edge : tint(edge, "88")).bg(filled ? edge : tint(edge, "28"))
            .when(Boolean(r.lead), (e) => e.child(svg(icon(r.lead)).size(10).flex_none().text_color(fg)))
            .child(div().flex_none().whitespace_nowrap().text_size(11).text_color(fg).child(r.text))
            .children(r.trail.map((g) => svg(icon(g)).size(10).flex_none().text_color(fg))))
          .when(Boolean(r.note), (e) => e.child(div().flex_none().whitespace_nowrap().text_size(11).text_color(t.muted).child(r.note)));
      }));
  }

  compareSummary(role, hash, color, t, mono) {
    const idx = this.index.get(hash), c = idx !== undefined ? this.commits[idx] : null;
    return v_flex().p(7).gap(2).rounded(6).bg(t.raised).border_1().border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(h_flex().flex_none().h(16).px(5).items_center().rounded(4).bg(color + "24").border_1().border_color(color + "66")
          .text_size(10).text_color(color).child(role))
        .child(div().flex_none().font_family(mono).text_size(11).text_color(t.accent).child(hash.slice(0, 8)))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.foreground).child(c?.subject ?? "Commit")))
      .when(Boolean(c?.author), (e) => e.child(div().text_size(11).text_color(t.dim).truncate().child(`${c.author} · ${ago(c.time)}`)));
  }

  // One changed file of the vertical inspector: its icon (pencil, plus, minus), then folder and name
  // (Path) or the name indented (Tree). An unchanged file (View all files) is dimmed.
  commitFileRow(f, idPrefix, activePath, onPick, t, onMenu, { tree = false, depth = 0 } = {}) {
    const parts = f.path.split("/"), name = parts.pop(), on = activePath === f.path, dim = Boolean(f.unchanged);
    return h_flex().id(`${idPrefix}-${f.path}`).h(24).flex_none().pl(6 + (tree ? depth * 14 + 19 : 0)).pr(6).gap(7).items_center().rounded(6).cursor_pointer()
      .when(on, (s) => s.bg(t.selected)).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onPick(f, cx))
      .when(Boolean(onMenu), (e) => e.on_mouse_down("right", (ev, cx) => { cx.stop_propagation(); onMenu(f, ev); }))
      .child(dim ? div().size(12).flex_none() : statusIcon(t, f.status))
      .child(h_flex().flex_1().min_w(0)
        .when(!tree && parts.length > 0, (e) => e.child(div().flex_none().max_w_full().text_color(t.dim).truncate().child(parts.join("/") + "/")))
        .child(div().min_w(0).truncate().text_color(dim ? t.muted : t.foreground).child(name)))
      .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
      .when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
  }

  // View all files: every path of the commit's tree, read once per commit.
  loadAllFiles(hash, cx) {
    if (this.allFiles?.hash === hash || this.allFilesLoading === hash) return;
    this.allFilesLoading = hash;
    const root = this.root, on = this.on;
    cx.spawn(async (cx) => {
      const r = await exec("git", [...READ, "ls-tree", "-r", "--name-only", "-z", hash], { cwd: root, on }).catch(() => null);
      if (this.allFilesLoading === hash) {
        this.allFilesLoading = null;
        this.allFiles = { hash, paths: r?.code === 0 ? r.stdout.split("\0").filter(Boolean).slice(0, 50000) : [], error: r?.code === 0 ? null : (r?.stderr?.trim() || "git ls-tree failed") };
      }
      cx.notify();
    });
  }

  // A file the commit didn't change (View all files): its text at that commit, in the diff window.
  openPlainFile(commit, file, cx) {
    this.diff = { path: file.path, rows: null, width: 300 };
    const hash = commit.hash;
    cx.spawn(async (cx) => {
      const r = await exec("git", [...READ, "show", `${hash}:${file.path}`], { cwd: this.root, on: this.on }).catch(() => null);
      const text = r?.code === 0 ? r.stdout : null;
      const rows = text === null || text.includes("\0") ? [{ kind: "", text: "Binary or unreadable file" }]
        : text.replace(/\n$/, "").split("\n").slice(0, 5000).map((l, i) => ({ kind: " ", number: i + 1, text: (l.length > 2000 ? l.slice(0, 2000) + "…" : l) || " " }));
      if (this.selected === hash && this.diff?.path === file.path) {
        openOverlay({ mod: "git-client", kind: "dialog", ...dialogSize(), props: { role: "diff", title: file.path, side: `${hash.slice(0, 8)} · unchanged`, rows } });
      }
      cx.notify();
    });
    cx.notify();
  }

  compareFileRows(files, idPrefix, activePath, onPick, t, onMenu = null) {
    return files.map((f, i) => {
      const parts = f.path.split("/"), name = parts.pop(), on = activePath === f.path;
      const sc = f.status === "A" ? t.ansi2 : f.status === "D" || f.status === "U" ? t.ansi1 : t.blocked;
      return h_flex().id(`${idPrefix}-${i}`).h(24).flex_none().px(6).gap(8).items_center().rounded(6).cursor_pointer()
        .when(on, (s) => s.bg(t.selected)).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => onPick(f, cx))
        .when(Boolean(onMenu), (e) => e.on_mouse_down("right", (ev, cx) => { cx.stop_propagation(); onMenu(f, ev); }))
        .child(div().w(12).flex_none().text_size(11).text_color(sc).child(f.status))
        .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().min_w(0).truncate().child(name)))
        .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
        .when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
    });
  }

  detailsPane(t, mono) {
    const d = this.details, shown = this.shownFiles();
    const top = h_flex().h(32).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border).text_size(11.5);
    const close = div().id("gc-details-close").px(6).py(1).rounded(4).text_color(t.dim).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { this.clearSelection(); cx.notify(); }).child("×");
    if (this.diff && (this.compare || this.selected)) {
      const rows = this.diff.rows;
      return v_flex().size_full().min_h(0).border_t(1).border_color(t.border)
        .on_mouse_down("left", () => { this.host.focusPane = "inspector"; })
        .child(top.child(div().id("gc-diff-back").px(6).py(1).rounded(4).text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { this.diff = null; cx.notify(); }).child("← Files"))
          .child(div().flex_1().min_w(0).truncate().font_family(mono).text_color(t.foreground).child(this.diff.path)).child(close))
        .child(div().flex_1().min_h(0).relative().font_family(mono).text_size(11)
          .when(!rows, (e) => e.child(div().p(12).text_color(t.dim).child("Loading diff…")))
          .when(Boolean(rows), (e) => e.child(div().id(`${this.diffId}-x`).size_full().overflow_x_scrollbar()
              .child(div().w_full().min_w(this.diff.width).h_full().child(v_virtual_list(this.diffId, rows.length, DIFF_ROW, (i) => String(i),
                (range) => rows.slice(range.start, range.end).map((r) => this.diffRow(r, t))).size_full())))
            .child(Scrollbar.vertical(this.diffId).viewport_from_layout().absolute().inset_0())));
    }
    const body = v_flex().id("gc-details").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.detailsScroll).px(14).py(10).gap(4);
    const pane = (title, content, extra = null) => v_flex().size_full().min_h(0).border_t(1).border_color(t.border)
      .on_mouse_down("left", () => { this.host.focusPane = "inspector"; })
      .child(top.child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(title)).when(Boolean(extra), (e) => e.child(extra)).child(close))
      .child(content);
    if (this.compare) {
      const { base, target } = this.compare;
      const title = `Compare ${base.slice(0, 8)} → ${target.slice(0, 8)}`;
      const swapBtn = div().id("gc-details-swap").px(7).py(2).rounded(5).border_1().border_color(t.border)
        .bg(t.raised).text_size(11).text_color(t.muted).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Swap comparison direction")
        .on_click((_e, cx) => this.swapCompare(cx)).child("⇄ Swap");
      const header = v_flex().gap(6)
        .child(this.compareSummary("From", base, t.ansi1, t, mono))
        .child(this.compareSummary("To", target, t.ansi2, t, mono));
      if (d?.error) return pane(title, body.child(header.child(div().pt(4).text_color(t.ansi1).child(d.error))), swapBtn);
      if (!d) return pane(title, body.child(header.child(div().pt(6).text_size(11.5).text_color(t.dim).child("Loading files…"))), swapBtn);
      const add = d.files.reduce((n, f) => n + f.add, 0), del = d.files.reduce((n, f) => n + f.del, 0);
      return pane(title, body.gap(6)
        // Direct child 0 holds all header cards + summary so file rows occupy direct indices 1..N for scroll_to_item.
        .child(header
          .child(h_flex().pt(4).pb(2).gap(8).items_center().text_size(11.5)
            .child(div().text_color(t.muted).child(count(d.files.length + d.more, "file")))
            .when(add > 0 || del > 0, (e) => e.child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`−${del}`))))
          .when(d.files.length === 0, (e) => e.child(div().text_size(11.5).text_color(t.dim).child("No differences between these commits.")))
          .when(d.files.length > 0, (e) => e.child(this.filterBar(t))))
        .children(this.compareFileRows(shown.files, "gf", null, (f, cx) => this.openCompareDiff(base, target, f, cx), t, (f, e) => this.commitFileMenu(target, f, e)))
        .when(shown.more > 0, (e) => e.child(div().text_size(11).text_color(t.dim).child(`and ${shown.more} more`))), swapBtn);
    }
    const commit = this.commits[this.index.get(this.selected)];
    if (!commit) return div();
    const title = `Commit ${commit.hash.slice(0, 8)}`;
    const meta = (k, v, color) => h_flex().gap(8).text_size(11.5).child(div().w(64).flex_none().text_color(t.dim).child(k)).child(div().min_w(0).truncate().text_color(color ?? t.muted).child(v));
    // The history already has the header: it shows at once, and what git adds lands below it.
    const head = v_flex().gap(4)
      .child(div().font_bold().child(commit.subject))
      .child(meta("Commit", commit.hash, t.accent).font_family(mono))
      .child(meta("Parents", commit.parents.map((p) => p.slice(0, 8)).join(", ") || "none"))
      .child(meta("Author", `${commit.author} <${commit.email}>`))
      .child(meta("Date", `${stamp(commit.time)} · ${ago(commit.time)}`));
    if (d?.error) return pane(title, body.child(head.child(div().text_color(t.ansi1).child(d.error))));
    if (!d) return pane(title, body.child(head.child(div().pt(8).text_size(11.5).text_color(t.dim).child("Loading files…"))));
    const add = d.files.reduce((n, f) => n + f.add, 0), del = d.files.reduce((n, f) => n + f.del, 0);
    const lines = d.message.split("\n").slice(1).join("\n").trim();
    return pane(title, body
      .child(head
        .when(Boolean(d.committer && d.committer !== d.author), (el) => el.child(meta("Committer", d.committer)))
        .when(Boolean(lines), (el) => el.child(v_flex().pt(6).children(lines.split("\n").map((line) => div().text_color(t.muted).child(line || " ")))))
        .child(h_flex().pt(8).pb(2).gap(8).items_center().text_size(11.5)
          .child(div().text_color(t.muted).child(count(d.files.length + d.more, "file")))
          .when(add > 0 || del > 0, (e) => e.child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`−${del}`))))
        .when(d.files.length > 0, (el) => el.child(this.filterBar(t))))
      .children(this.compareFileRows(shown.files, "gf", null, (f, cx) => this.openDiff(commit, f, cx), t, !commit.uncommitted ? (f, e) => this.commitFileMenu(commit.hash, f, e) : null))
      .when(shown.more > 0, (e) => e.child(div().text_size(11).text_color(t.dim).child(`and ${shown.more} more`))));
  }

  diffRow({ kind, number, text }, t) {
    if (kind === "@") return div().w_full().px(12).h(DIFF_ROW).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(DIFF_ROW).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .child(div().w(34).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  empty(t) {
    const s = this.state;
    const [glyph, title, body] = s === "nofolder" ? ["folder", "No folder", "Focus a terminal to see the history of the repository it's in."]
      : s === "norepo" ? ["folder", "Not a git repository", "Focus a terminal in a git repository."]
      : s === "empty" && this.filter ? ["search", "No commits found", "Change the search, or clear it."]
      : s === "empty" ? ["commit", "No commits yet", "Make the first commit and it shows up here."]
      : s === "error" ? ["graph", "Can't read the history", this.error]
      : ["graph", "Loading history…", ""];
    return v_flex().flex_1().min_h(0).items_center().justify_center().gap(10).px(28).pb(40)
      .child(div().size(46).rounded(12).bg(t.raised).border_1().border_color(t.border).flex().items_center().justify_center()
        .child(svg(icon(glyph)).size(22).text_color(s === "error" ? t.ansi1 : t.muted)))
      .child(div().text_size(14).font_bold().text_color(t.foreground).child(title))
      .when(Boolean(body), (e) => e.child(div().max_w(280).text_center().text_size(12).text_color(t.muted).child(body)));
  }

  // Called on every render of the host, also while another tab shows: shared changes reach the reader.
  sync(cx) {
    if (this.host.isSuspended?.()) { this.suspend(); return; }
    this.startTimers(cx);
    if (!this.host.isModal && this.resumeDue && appWindow()?.visible !== false) {
      this.resumeDue = false;
      if (!this.host.companion) {
        if (!this.watching) this.refresh(cx, true);
        this.warm(cx);
      }
    }
    if (this.key() !== this.context) this.refresh(cx);
    const changed = shared("git-client.changed");
    const sig = changed && typeof changed === "object" ? changed.at : changed;
    if (sig && sig !== this.seenChange) {
      this.seenChange = sig;
      if (this.root && shouldAcceptChangeEvent(changed, { root: this.root, on: this.on })) {
        const target = typeof changed === "object" ? classifyRefresh(changed.type) : "full";
        this.lastActionAt = Date.now();
        this.lastActionTarget = target;
        this.lastActionType = typeof changed === "object" ? changed.type : null;
        if (this.lastActionType?.startsWith?.("pr")) this.host.prs?.reload(cx, { force: true });
        if (target === "status") this.refresh(cx, false, { target: "status" });
        else if (target === "stash") this.refresh(cx, false, { target: "stash" });
        else if (target === "submodules") this.refresh(cx, false, { target: "submodules" });
        else this.refresh(cx, true, { target: "full" });
      }
    }
    const ws = ignoreWhitespace();
    if (ws !== this.seenWs) {
      this.seenWs = ws;
      if (this.diff && (this.compare || this.selected)) {
        const file = this.details?.all?.find((f) => f.path === this.diff.path);
        if (file) {
          if (this.compare) this.openCompareDiff(this.compare.base, this.compare.target, file, cx, { notify: false });
          else if (this.selected) {
            const commit = this.commits[this.index.get(this.selected)];
            if (commit) this.openDiff(commit, file, cx, { notify: false });
          }
        }
      }
      const ch = this.host.changes;
      if (ch?.sel && ch.lastWs !== ws) {
        ch.lastWs = ws;
        const seq = ch.seq;
        cx.spawn(async (cx) => { await ch.loadDiff(cx, seq, true); cx.notify(); });
      }
    }
    if (this.vertical() && viewAllFiles() && this.selected && this.selected !== UNCOMMITTED && this.root) this.loadAllFiles(this.selected, cx);
    const savedCols = savedColumns(), seen = JSON.stringify(savedCols ?? null);
    if (!this.drag && seen !== this.seenCols) { this.seenCols = seen; this.cols = withDefaults(savedCols ?? undefined); }
    const savedH = savedDetailsHeight();
    if (savedH !== this.detailsHeight) this.detailsHeight = savedH;
  }

  diffSides() {
    const refOf = (c) => c?.refs?.find((r) => r.kind === "branch")?.name
      ?? c?.refs?.find((r) => r.kind === "tag")?.name
      ?? c?.refs?.find((r) => r.kind === "remote")?.name
      ?? null;
    if (this.compare) {
      const { base, target } = this.compare;
      const bi = this.index.get(base), ti = this.index.get(target);
      const bc = bi !== undefined ? this.commits[bi] : null;
      const tc = ti !== undefined ? this.commits[ti] : null;
      return {
        left: { badge: "From", ref: refOf(bc), hash: base.slice(0, 8), subject: bc?.subject ?? null, tone: "removed" },
        right: { badge: "To", ref: refOf(tc), hash: target.slice(0, 8), subject: tc?.subject ?? null, tone: "added" },
      };
    }
    const commit = this.commits[this.index.get(this.selected)];
    if (!commit) return null;
    const parentHash = commit.parents[0] ?? null;
    const pi = parentHash ? this.index.get(parentHash) : undefined;
    const pc = pi !== undefined ? this.commits[pi] : null;
    return {
      left: parentHash
        ? { badge: "Parent", ref: refOf(pc), hash: parentHash.slice(0, 8), subject: pc?.subject ?? null, tone: "removed" }
        : { badge: "Empty", ref: null, hash: null, subject: "Initial commit", tone: "removed" },
      right: { badge: "Commit", ref: refOf(commit), hash: commit.hash.slice(0, 8), subject: commit.subject, tone: "added" },
    };
  }

  // Two-column commit inspector for the wide Bottom Inspector: metadata + files on left, diff on right.
  detailsPaneWide(t, mono) {
    const commit = this.compare ? null : this.commits[this.index.get(this.selected)], d = this.details, shown = this.shownFiles();
    if (!this.compare && !commit) {
      return v_flex().flex_1().min_h(0).items_center().justify_center().text_color(t.dim).child("Select a commit in the graph to inspect its changes.");
    }
    const view = currentView();
    const seg = (v, label) => segment(t, `gcw-cd-view-${v}`, view === v).on_click(() => setShared(VIEW_KEY, v)).child(label);
    const meta = (k, v, color) => h_flex().gap(8).text_size(11.5)
      .child(div().w(62).flex_none().text_color(t.dim).child(k))
      .child(div().min_w(0).truncate().text_color(color ?? t.muted).child(v));

    const leftBody = this.compare
      ? v_flex().id("gcw-details-left").size_full().min_h(0).border_r(1).border_color(t.border)
        .child(v_flex().id("gcw-details-scroll").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.detailsScroll).px(12).py(10).gap(6)
          // Direct child 0 holds all header cards + summary so file rows occupy direct indices 1..N for scroll_to_item.
          .child(v_flex().gap(6)
            .child(this.compareSummary("From", this.compare.base, t.ansi1, t, mono))
            .child(this.compareSummary("To", this.compare.target, t.ansi2, t, mono))
            .when(Boolean(d?.error), (el) => el.child(div().pt(4).text_color(t.ansi1).child(d.error)))
            .when(!d, (el) => el.child(div().pt(6).text_size(11.5).text_color(t.dim).child("Loading files…")))
            .when(Boolean(d && !d.error), (el) => {
              const add = d.files.reduce((n, f) => n + f.add, 0), del = d.files.reduce((n, f) => n + f.del, 0);
              return el
                .child(h_flex().pt(4).pb(4).gap(8).items_center().text_size(11.5).border_t(1).border_color(t.border)
                  .child(div().text_color(t.muted).child(count(d.files.length + d.more, "file")))
                  .when(add > 0 || del > 0, (b) => b.child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`−${del}`))))
                .when(d.files.length === 0, (b) => b.child(div().text_size(11.5).text_color(t.dim).child("No differences between these commits.")))
                .when(d.files.length > 0, (b) => b.child(this.filterBar(t)));
            }))
          .when(Boolean(d && !d.error), (el) => {
            const { base, target } = this.compare;
            return el
              .children(this.compareFileRows(shown.files, "gwf", this.diff?.path ?? null, (f, cx) => this.openCompareDiff(base, target, f, cx, { popup: this.vertical() }), t, (f, e) => this.commitFileMenu(target, f, e)))
              .when(shown.more > 0, (b) => b.child(div().pt(4).text_size(11).text_color(t.dim).child(`and ${shown.more} more`)));
          }))
      : v_flex().id("gcw-details-left").size_full().min_h(0).border_r(1).border_color(t.border)
        .child(v_flex().id("gcw-details-scroll").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.detailsScroll).px(12).py(10).gap(4)
          .child(v_flex().gap(4)
            .child(div().font_bold().text_size(12.5).child(commit.subject))
            .child(meta("Commit", commit.hash.slice(0, 12), t.accent).font_family(mono))
            .child(meta("Parents", commit.parents.map((p) => p.slice(0, 8)).join(", ") || "none"))
            .child(meta("Author", `${commit.author} <${commit.email}>`))
            .child(meta("Date", `${stamp(commit.time)} · ${ago(commit.time)}`))
            .when(Boolean(d?.error), (el) => el.child(div().pt(6).text_color(t.ansi1).child(d.error)))
            .when(!d, (el) => el.child(div().pt(8).text_size(11.5).text_color(t.dim).child("Loading files…")))
            .when(Boolean(d && !d.error), (el) => {
              const add = d.files.reduce((n, f) => n + f.add, 0), del = d.files.reduce((n, f) => n + f.del, 0);
              const lines = d.message.split("\n").slice(1).join("\n").trim();
              return el
                .when(Boolean(d.committer && d.committer !== d.author), (b) => b.child(meta("Committer", d.committer)))
                .when(Boolean(lines), (b) => b.child(v_flex().pt(4).pb(4).children(lines.split("\n").map((line) => div().text_size(11.5).text_color(t.muted).child(line || " ")))))
                .child(h_flex().pt(8).pb(4).gap(8).items_center().text_size(11.5).border_t(1).border_color(t.border)
                  .child(div().text_color(t.muted).child(count(d.files.length + d.more, "file")))
                  .when(add > 0 || del > 0, (b) => b.child(div().text_color(t.ansi2).child(`+${add}`)).child(div().text_color(t.ansi1).child(`−${del}`))))
                .when(d.files.length > 0, (b) => b.child(this.filterBar(t)));
            }))
          .when(Boolean(d && !d.error), (el) => el
            .children(this.compareFileRows(shown.files, "gwf", this.diff?.path ?? null, (f, cx) => this.openDiff(commit, f, cx), t, !commit.uncommitted ? (f, e) => this.commitFileMenu(commit.hash, f, e) : null))
            .when(shown.more > 0, (b) => b.child(div().pt(4).text_size(11).text_color(t.dim).child(`and ${shown.more} more`)))));

    // Vertical: no diff beside the files (a click on a file opens it in a window); a commit shows its message on top.
    if (this.vertical()) {
      return div().id("gc-commit-wide").flex_1().min_h(0).w_full()
        .child(this.compare ? leftBody.border_r(0) : this.detailsPaneVertical(commit, t, mono));
    }
    const diffSides = this.diffSides();
    const sideLabel = this.compare ? `${this.compare.base.slice(0, 8)}..${this.compare.target.slice(0, 8)}` : commit.hash.slice(0, 8);
    const ws = ignoreWhitespace();
    const rightDiff = v_flex().id("gcw-details-right").size_full().min_h(0)
      .child(h_flex().h(32).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(11.5).text_color(this.diff ? t.foreground : t.dim).child(this.diff?.path ?? "No file selected"))
        .child(div().id("gcw-cd-ws").h(22).px(6).flex().items_center().rounded(5).border_1()
          .border_color(ws ? t.accent : t.border).bg(ws ? t.selected : t.raised)
          .text_size(10.5).text_color(ws ? t.foreground : t.muted).cursor_pointer()
          .tooltip("Ignore whitespace changes (-w)")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => setShared(WS_KEY, !ws))
          .child("±w"))
        .child(h_flex().flex_none().h(24).p(2).gap(2).rounded(6).border_1().border_color(t.border).child(seg("unified", "Unified")).child(seg("split", "Split")))
        .when(Boolean(this.diff?.rows?.length), (e) => e.child(h_flex().id("gcw-cd-expand").size(22).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Open diff in a wide dialog")
          .on_click(() => openOverlay({ mod: "git-client", kind: "dialog", ...dialogSize(),
            props: { role: "diff", title: this.diff.path, side: sideLabel, rows: this.diff.rows, sides: diffSides } }))
          .child(svg(icon("expand")).size(13)))))
      .child(this.detailsDiffView.render({ empty: this.diff && !this.diff.rows ? "Loading diff…" : "Select a file to view its diff", sides: diffSides }));

    return div().id("gc-commit-wide").flex_1().min_h(0).w_full().child(
      this.host.inspectorSplit(this.detailsSplitId, leftBody, rightDiff, t));
  }

  // The vertical inspector's commit: its message in a box on top, then the author, the parents
  // and the changed files. A click on a file opens its diff in a window (popupDiff).
  detailsPaneVertical(commit, t, mono) {
    const d = this.details, ok = Boolean(d && !d.error);
    const body = ok ? d.message.split("\n").slice(1).join("\n").trim() : "";
    const msgH = Number(shared("git-client.commitMessageHeight"));
    const message = v_flex().size_full().min_h(0).p(10)
      .child(v_flex().id("gcv-message").size_full().min_h(0).overflow_y_scrollbar().px(12).py(10).gap(10)
        .rounded(6).border_1().border_color(t.border).bg(t.background)
        .child(div().text_size(15).text_color(t.foreground).child(commit.subject))
        .when(Boolean(body), (e) => e.child(v_flex().gap(1).children(body.split("\n").map((line) => div().text_size(12).text_color(t.muted).child(line || " "))))));
    const add = ok ? d.files.reduce((n, f) => n + f.add, 0) : 0, del = ok ? d.files.reduce((n, f) => n + f.del, 0) : 0;
    // Direct child 0 holds the author and the summary, so file rows are direct children 1..N for scroll_to_item.
    const header = v_flex().gap(12).pb(4)
      .child(h_flex().gap(10).items_start()
        .child(div().size(36).flex_none().rounded(18).overflow_hidden().child(renderAvatar(commit.author, commit.email, t, 36, avatarsEnabled())))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().text_size(13).text_color(t.foreground).child(commit.author))
          .child(h_flex().gap(5).text_size(11.5).child(div().text_color(t.dim).child("authored")).child(div().text_color(t.muted).child(stamp(commit.time)))))
        .child(v_flex().flex_none().items_end().gap(2).text_size(11.5)
          .children(commit.parents.map((p, i) => h_flex().id(`gcv-parent-${i}`).gap(4).cursor_pointer().tooltip("Select the parent commit")
            .on_click((_e, cx) => { const idx = this.index.get(p); if (idx === undefined) return; this.pick(this.commits[idx], cx); this.listScroll.scroll_to_item(idx, "center"); })
            .child(div().text_color(t.dim).child("parent:"))
            .child(div().font_family(mono).text_color(t.accent).hover((s) => s.text_color(t.foreground)).child(p.slice(0, 7)))))))
      .when(Boolean(d?.error), (e) => e.child(div().text_size(11.5).text_color(t.ansi1).child(d.error)))
      .when(!d, (e) => e.child(div().text_size(11.5).text_color(t.dim).child("Loading files…")))
      .when(ok, (e) => e.child(h_flex().gap(6).items_center().text_size(11.5)
        .child(svg(icon("pencil")).size(12).flex_none().text_color(t.blocked))
        .child(div().text_color(t.muted).child(`${d.files.length + d.more} modified`))
        .when(add > 0, (b) => b.child(div().text_color(t.ansi2).child(`+${add}`)))
        .when(del > 0, (b) => b.child(div().text_color(t.ansi1).child(`−${del}`)))));
    // View all files: the commit's whole tree, the changed files marked (read in sync()).
    const all = viewAllFiles() && !commit.uncommitted, filter = this.fileFilter, filtered = filter.active;
    const tree = filtered ? filter.tree : this.fileTree ??= new TreeState();
    const shown = this.shownFiles();
    let list = shown.files, matches = shown.matches, total = ok ? d.all.length : 0;
    if (ok && all && this.allFiles?.hash === commit.hash) {
      const changed = new Map(d.files.map((f) => [f.path, f]));
      const gone = d.files.filter((f) => f.status === "D" && !this.allFiles.paths.includes(f.path));
      list = [...filter.apply(this.allFiles.paths).map((p) => changed.get(p) ?? { path: p, status: "", unchanged: true, add: 0, del: 0 }), ...filter.apply(gone)];
      matches = list.length; total = this.allFiles.paths.length + gone.length;
    }
    const menu = !commit.uncommitted ? (f, ev) => this.commitFileMenu(commit.hash, f, ev) : null;
    const pickFile = (f, cx) => (f.unchanged ? this.openPlainFile(commit, f, cx) : this.openDiff(commit, f, cx, { popup: true }));
    const files = v_flex().id("gcv-files").size_full().min_h(0).overflow_y_scrollbar().track_scroll(this.detailsScroll).px(10).pt(10).pb(8).gap(1)
      .child(header)
      .when(ok, (e) => e
        .child(v_flex().pb(2).border_b(1).border_color(t.border).child(fileToolbar(t, "gvf-bar", { viewAll: commit.uncommitted ? null : all }))
          .when(total > 0, (b) => b.child(div().px(6).child(this.filterBar(t, matches, total)))))
        .when(all && this.allFiles?.hash !== commit.hash, (b) => b.child(div().p(6).text_size(11.5).text_color(t.dim).child("Reading the files of the commit…")))
        .when(all && this.allFiles?.hash === commit.hash && Boolean(this.allFiles.error), (b) => b.child(div().p(6).text_size(11.5).text_color(t.ansi1).child(this.allFiles.error)))
        .children(fileEntries(list, { t, id: "gvf", row: (f, o) => this.commitFileRow(f, "gvf", this.diff?.path ?? null, pickFile, t, menu, o),
          isOpen: (dir, marked) => tree.isOpen(dir, marked, all && !filtered), toggle: (dir, open, cx) => { tree.toggle(dir, open); cx.notify(); } }))
        .when(shown.more > 0 && !all, (b) => b.child(div().pt(4).text_size(11).text_color(t.dim).child(`and ${shown.more} more`))));
    return v_resizable(`${this.detailsSplitId}-msg-${this.host.inspectorGen}`).size_full()
      .on_resize((sizes) => { const h = Math.round(sizes?.[0] ?? 0); if (h >= 80) setShared("git-client.commitMessageHeight", h); })
      .child(resizable_panel().size(Number.isFinite(msgH) && msgH >= 80 ? msgH : 220).size_range(80).child(message))
      .child(resizable_panel().size_range(120).child(files));
  }

  branchNoticeBar(t) {
    if (!this.branchNotice) return div();
    const { branch } = this.branchNotice;
    const btn = (id, label, onClick) => div().id(id).px(8).py(2).rounded(5).cursor_pointer().border_1().border_color(t.border)
      .bg(t.raised).text_size(11).text_color(t.foreground).hover((s) => s.bg(t.hover))
      .on_click(onClick).child(label);
    return h_flex().flex_none().px(10).py(5).gap(8).items_center().bg(t.accent + "14").border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(`Commit for "${branch}" is outside the loaded ${this.commits.length} commits.`))
      .when(this.hasMore, (e) => e.child(btn("gc-notice-more", `Load ${PAGE} more`, (_e, cx) => this.loadMore(cx))))
      .child(btn("gc-notice-filter", `Filter to ${branch}`, (_e, cx) => this.setBranchFilter(branch, cx)))
      .child(div().id("gc-notice-close").size(20).flex().items_center().justify_center().rounded(4).cursor_pointer()
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { this.branchNotice = null; cx.notify(); }).child(svg(icon("x")).size(12)));
  }

  renderGraph(cx) {
    const t = theme(), mono = settings().font_family ?? "JetBrains Mono", ready = this.state === "ready";
    const repo = ready || this.state === "empty";
    return v_flex().id("gc-history-graph").size_full().min_h(0)
      .on_mouse_down("left", () => { this.host.focusPane = "graph"; })
      .on_window_mouse_move((e, cx) => this.moveDrag(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .on_size_change((size, cx) => {
        const width = size.width / this.unit(), wide = width >= 600, graphMax = Math.max(60, Math.round(width * 0.4));
        this.width = width;
        if (wide !== this.wide || graphMax !== this.graphMax) { this.wide = wide; this.graphMax = graphMax; cx.notify(); }
      })
      .when(repo || Boolean(this.filter) || Boolean(this.branchFilter), (e) => e.child(this.searchBar(t)).when(!this.filter, (el) => el.child(this.toolbar(t))))
      .when(Boolean(this.branchNotice), (e) => e.child(this.branchNoticeBar(t)))
      .when(ready, (e) => e.child(this.columns(t, this.graphWidth())).child(div().flex_1().min_h(0).w_full().child(this.list(t, mono))))
      .when(!ready, (e) => e.child(this.empty(t)));
  }

  render(cx) {
    const t = theme(), mono = settings().font_family ?? "JetBrains Mono", ready = this.state === "ready";
    const repo = ready || this.state === "empty";
    const open = ready && Boolean(this.selected || this.compare);
    // Workaround: a resizable group whose panel was hidden reopens it shrunk, so each open gets a fresh group id.
    if (open && !this.detailsOpen) {
      this.splitGen++;
      this.detailsHeight = savedDetailsHeight();
    }
    this.detailsOpen = open;
    return v_flex().id("gc-history").flex_1().min_h(0).w_full()
      .on_window_mouse_move((e, cx) => this.moveDrag(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .on_size_change((size, cx) => {
        const width = size.width / this.unit(), wide = width >= 600, graphMax = Math.max(60, Math.round(width * 0.4));
        this.width = width;
        if (wide !== this.wide || graphMax !== this.graphMax) { this.wide = wide; this.graphMax = graphMax; cx.notify(); }
      })
      .when(repo || Boolean(this.filter), (e) => e.child(this.searchBar(t)).when(!this.filter, (el) => el.child(this.toolbar(t))))
      .when(ready, (e) => e.child(this.columns(t, this.graphWidth()))
        .child(div().flex_1().min_h(0).w_full().child(
          v_resizable(`${this.splitId}-${this.splitGen}`).size_full()
            .on_resize((sizes) => {
              const h = Math.round(sizes[1] ?? 0);
              if (!this.detailsOpen || h < DETAILS_MIN) return;
              this.detailsHeight = h;
              setShared("git-client.detailsHeight", h);
            })
            .child(resizable_panel().size_range(LIST_MIN).child(this.list(t, mono)))
            .child(resizable_panel().visible(open).size(this.detailsHeight).size_range(DETAILS_MIN)
              .child(open ? this.detailsPane(t, mono) : div())))))
      .when(!ready, (e) => e.child(this.empty(t)));
  }
}
