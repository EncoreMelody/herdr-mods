// The shown space's issues, from Jira Cloud or GitHub, grouped by priority or in backlog order
// (the `order` setting, chosen with the cog in its header), with a page per issue and "Start agent".
// The Repo chip: the issues with a Jira component of the repository (components.js). Repository components… writes a line in .herdr/jira.toml.
// Read only, with two exceptions on a Jira page: Comment adds a comment, and the Move menu moves the issue (a Jira transition).
// The Attachments tab of a Jira page saves the files of the issue into `.jira/<KEY>/` of the shown space (attachments.js).
// The source: the space's link (Link space; `issues: "github"` picks GitHub, else its Jira
// project), else `.herdr/jira.toml` in its repository, else a Jira guess (the key in the
// branch name or recent commits, on a site another space links to), else the space's
// GitHub repository.
// A selected issue's page takes the list's place; Back (or Esc) shows the list again.
// Based on herdr-ranch-issues of Herdr Ranch by Jelle Slowack (MIT, see ../../LICENSE).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, openOverlay, exec, nextCommand, shared, setShared, spaces, notify, run, window, hc, focused, panes } from "herdr";
import { search, issue, myself, watched, extraFields, addComment, mentionable, metaFields, sprintOf, myAccountId, assignToMe, editable, setNumberField } from "./jira.js";
import { extraFieldNames, placeholderOf } from "./prompts.js";
import { TOKEN_PAGE, STORE, platform } from "./jira-client.js";
import * as github from "./github.js";
import { rows, haystack, words, matches, ago, hash } from "./rows.js";
import { shortSlug, issueBranches } from "./branch-name.js";
import { adfToMarkdown } from "./adf.js";
import { openIssuePage, prepareDescription } from "./page-dialog.js";
import { kit, pageLayout, PAGE_WIDE } from "./page-kit.js";
import { LinkDialog } from "./link-dialog.js";
import { ComponentsDialog } from "./components-dialog.js";
import { projects, isGithub } from "./sources.js";
import { fileComponents, wantedFor, resolveComponents } from "./components.js";
import { AgentDialog, PromptsDialog } from "./agent-dialog.js";
import { ActionsMenu } from "./actions-menu.js";
import { ActionsConfigDialog, ActionLogDialog } from "./actions-dialog.js";
import { ACTIONS_REV, TRUST_ACTIONS, allRuns, dismissRun, getRun, issueRunKey, loadPersonalConfig, loadRepoConfig, matchesCheapGuards, mergeConfigs, setActionModeOrOverride } from "./actions-store.js";
import { cancelActionRun, retryCurrentStepInteractively, tickIssueActionRuns } from "./actions-runner.js";
import { TransitionMenu, CHANGED } from "./transition.js";
import { FieldMenu } from "./field-menu.js";
import { saveAttachments, fileNames, isArchive, sizeText, shownPath, openFolder } from "./attachments.js";
import { RowMenu, rowAction } from "./row-menu.js";
const ROW_ACTION = rowAction("issues");
import { context, activeSpace, knownSites, defaultJira, openLinkDialog, openComponentsDialog, openActionsMenu, openActionsConfigDialog, openActionLogDialog, pref, openSettings, settingsMenu, PAGE, asSplit, pageMode, openPageDialog, pageDialog, splitView, drawn, openAgentDialog, writeIcons, icon, issueKind, kindColor, avatar, segmented, fs, readSizes, openUrl, agentSpaces, agentChip, mostUrgent, liveAgent, AGENT_STATUS, goToSpace, migrateSettings, imagesAsLinks, inDockDialog, iconButton, button, chip, loadPeople, tint } from "./links.js";

// The mods-hub can turn this mod off (shared "herdr-mods.disabled", a list of mod names). Then the mod draws
// nothing, closes its dialog and skips its timed work. The bars hide its blocks and buttons.
const kitOff = () => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes("issues"); };
const offView = () => { const o = props()?.overlay; if (o) closeOverlay(o); return div(); };

// A folder on another machine: a server icon and the machine name, in a hue that no agent status uses.
// (The same chip as in the tabs-dock and kanban bars.)
const machineChip = (t, machine) => {
  const color = t.ansi5 || t.accent;
  const tint = /^#[0-9a-f]{6}$/i.test(color || "") ? (a) => color + a : () => color;
  return h_flex().id("machine-chip").h(20).px(7).gap(4).flex_none().max_w(140).items_center().rounded(6).text_size(11).font_semibold()
    .bg(tint("26")).border_1().border_color(tint("66")).text_color(color)
    .tooltip(`On ${machine}`)
    .child(svg("mods/workspace-chrome/server.svg").size(11).flex_none())
    .child(div().truncate().child(machine));
};

const SPINNER = "mods/workspace-chrome/spinner.svg", COG = "mods/workspace-chrome/settings.svg";
const WEEK = 7 * 24 * 3600 * 1000, WIDE = 720, ROOMY = 520, PAGES = 30, COMMENTS = 10, SHOWN = 300;
const browse = (i) => i.url ?? `https://${i.site}/browse/${i.key}`;
const where = (repo, p) => ({ cwd: repo?.main, on: repo?.on, github: p.repo });
// Jira descriptions and comments are ADF, GitHub's are Markdown already.
const text = (body) => (typeof body === "string" ? body : adfToMarkdown(body));
// The value of an extra Jira field as text: rich text (ADF) as Markdown, an option or a person by
// its name, a list joined with commas.
function fieldText(v) {
  if (v == null) return "";
  if (typeof v !== "object") return String(v);
  if (Array.isArray(v)) return v.map(fieldText).filter(Boolean).join(", ");
  if (v.type === "doc") return adfToMarkdown(v).trim();
  return String(v.value ?? v.name ?? v.displayName ?? v.key ?? "");
}
const home = (i) => (isGithub(i) ? "GitHub" : "Jira");
const keyText = (i) => (isGithub(i) ? `${i.repo}${i.key}` : i.key);
// The Details card of a page, collapsed or expanded: the last choice, the same in every copy
// (the list, the page dialog), so shared (UI state, not a setting of the hub).
const detailsOpen = () => shared("issues.detailsOpen") !== false;
const keepDetails = (open) => setShared("issues.detailsOpen", open);
// Collapsed parent issues in the tree (keyed by site|repo|key): shared across copies and persisted.
const COLLAPSED = "issues.collapsed";
const foldKey = (i) => `${i.site}|${i.repo ?? ""}|${i.key}`;
const collapsedSet = () => { const v = shared(COLLAPSED); return new Set(Array.isArray(v) ? v : []); };
const saveCollapsed = (set) => { const list = [...set].slice(-200); setShared(COLLAPSED, list.length ? list : null); };
// Story points without a long tail (2.5, not 2.5000001).
const points = (n) => String(Math.round(n * 10) / 10);
// A Jira due date ("2026-11-20") with how far it is: { text, late, soon (2 days or less) }.
function dueText(d) {
  const at = Date.parse(`${d}T23:59:59`);
  if (Number.isNaN(at)) return { text: String(d), late: false, soon: false };
  const days = Math.floor((at - Date.now()) / 86400000);
  return { text: `${d} · ${days < 0 ? `${-days}d late` : days === 0 ? "today" : `in ${days}d`}`, late: days < 0, soon: days >= 0 && days <= 2 };
}
// The settings (Settings tab of PowerMods): the list's order (shared "issues.order") and where a page opens ("issues.page").
const split = () => asSplit("issues");
const order = () => (pref("issues", "order") === "backlog" ? "backlog" : "priority");
// The list's space and every link: either changing means another project.
const REPO_ON = "issues.repoOn";
const repoFilter = () => shared(REPO_ON) === true;
const splitCsv = (v) => String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const reopenedOpts = () => ({
  extra: splitCsv(shared("issues.reopenedStatuses")),
  from: splitCsv(shared("issues.reopenedFromStatuses")),
});
const contextKey = (space) => `${space?.id}|${order()}|${repoFilter()}|${shared("issues.reopenedStatuses") ?? ""}|${shared("issues.reopenedFromStatuses") ?? ""}|${JSON.stringify(shared("space-links") ?? {})}|${JSON.stringify(defaultJira())}`;
// The last list per space and order, so a switch or a restart shows it at once while it refreshes.
const remembered = (key) => { try { return JSON.parse(localStorage.getItem(`issues:${key}`) ?? "null"); } catch { return null; } };
const remember = (key, v) => { try { localStorage.setItem(`issues:${key}`, JSON.stringify(v)); } catch { /* best effort */ } };
// The width this list had last time in the same place (panel, tab or window): the first
// render uses it, so the list doesn't draw narrow and then jump to wide once it's measured.
const place = () => (props()?.overlay ? "window" : props()?.space ? "tab" : "panel");
const lastWidth = () => { try { return Number(localStorage.getItem(`width:${place()}`)) || 0; } catch { return 0; } };
const keepWidth = (w) => { try { localStorage.setItem(`width:${place()}`, String(w)); } catch { /* best effort */ } };
// Pages are cached by site, repository and key: `#12` exists in every GitHub repository.
// The extra fields are part of the key: a change in the setting fetches the pages again.
const pageKey = (i) => `${i.site}|${i.repo ?? ""}|${i.key}|${extraFieldNames().join(",")}`;
// What a space's list keeps in memory (the last SPACES spaces), so switching back shows it at once.
const SPACES = 20;
const KEPT = ["repo", "github", "projects", "from", "capped", "issues", "data", "hay", "saved", "meta", "version", "cache", "error", "signIn", "cursor"];

// What a row draws, worked out once per load: the row renderer runs inside layout, twice
// for every frame Herdr draws (hover, scrolling, any spinner on screen), so it only reads.
const rowData = (i) => ({
  key: i.key, title: i.fields.summary, status: i.fields.status?.name ?? "", blocked: i.blocked, reopened: Boolean(i.reopened),
  active: i.fields.status?.statusCategory?.key === "indeterminate", assignee: i.fields.assignee?.displayName ?? null,
  kind: issueKind(i.fields.issuetype?.name, i.fields.labels ?? []),
  points: typeof i.points === "number" ? points(i.points) : null,
  updated: i.fields.updated, age: ago(i.fields.updated),
});

// Markdown is laid out again on every render, and a long text takes the render past the
// app's time limit ("interrupted"), so pages show the start and link to the rest.
const MAX = 2000;
// The start of a comment as one plain line, for the quote of a reply.
const gist = (md) => {
  const plain = String(md ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*>.*$/gm, "").replace(/[*_`#>~]/g, "").replace(/\s+/g, " ").trim();
  return plain.length > 160 ? `${plain.slice(0, 160).replace(/\s+\S*$/, "")}…` : plain;
};
const short = (text) => {
  const t = imagesAsLinks(text?.trim() ?? "");
  if (t.length <= MAX) return t;
  const cut = t.lastIndexOf("\n", MAX);
  return `${t.slice(0, cut > MAX / 2 ? cut : MAX)}\n\n_… the rest is online._`;
};
// The text of a description or of a long extra field (Refinement): { head (the start, as in short()),
// parts (the whole text in pieces, null when it fits in MAX), size }. The page shows the head and a
// Show full text button; a click draws the pieces, each one as its own Markdown view, so that no
// single view is larger than MAX. A piece ends at a blank line outside a code fence.
const PIECE = MAX;
function longText(text) {
  const t = imagesAsLinks(text?.trim() ?? "");
  if (t.length <= MAX) return { head: t, parts: null, size: t.length };
  const cut = t.lastIndexOf("\n", MAX);
  const head = t.slice(0, cut > MAX / 2 ? cut : MAX).trimEnd();
  const parts = [];
  let part = "", fence = false;
  for (const line of t.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    // Close the piece at a blank line when it is big enough; a fence or a single huge line stays whole.
    if (!fence && line.trim() === "" && part.length >= PIECE / 2) { parts.push(part.trim()); part = ""; continue; }
    part += `${line}\n`;
  }
  if (part.trim()) parts.push(part.trim());
  return { head, parts, size: t.length };
}

// The next sprint of each board: of the future sprints of the issues, the one that starts first
// (a sprint without a start date: the lowest id, the order in which Jira made them). A Set of sprint ids.
function nextSprints(issues) {
  const first = new Map();
  const rank = (s) => [s.start ? Date.parse(s.start) || Infinity : Infinity, Number(s.id) || Infinity];
  for (const { sprint: s } of issues) {
    if (s?.state !== "future") continue;
    const best = first.get(s.board), a = rank(s), b = best && rank(best);
    if (!best || a[0] < b[0] || (a[0] === b[0] && a[1] < b[1])) first.set(s.board, s);
  }
  return new Set([...first.values()].map((s) => s.id ?? s.name));
}

export default class SpaceIssues extends View {
  init(_props, cx) {
    migrateSettings("issues");
    if (props()?.settings) return; // the cog's popup: only settingsMenu
    // Opened as one of its dialogs (Link space, Start agent): only that dialog.
    const dialog = props()?.dialog;
    if (dialog === "page") return this.pageOnly(props(), cx);
    if (dialog) {
      const Cmp = dialog === "link" ? LinkDialog
        : dialog === "components" ? ComponentsDialog
        : dialog === "prompts" ? PromptsDialog
        : dialog === "actions" ? ActionsMenu
        : dialog === "actions-config" ? ActionsConfigDialog
        : dialog === "action-log" ? ActionLogDialog
        : dialog === "transition" ? TransitionMenu
        : dialog === "field" ? FieldMenu
        : dialog === "row" ? RowMenu
        : AgentDialog;
      try {
        this.dialog = cx.new(Cmp, props());
      } catch (e) {
        notify({ title: "Could not open dialog", body: String(e?.message ?? e).slice(0, 300), level: "error", timeout: 6000 });
        const o = props()?.overlay;
        if (o) closeOverlay(o);
        throw e;
      }
      return;
    }
    // This copy's id: Start agent of a row's menu (row-menu.js) comes back only to the list that opened it.
    this.uid = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    this.seenAction = shared(ROW_ACTION)?.at ?? 0;
    // A move made in the Move menu (transition.js) reloads that issue here: the list and an open page.
    this.seenChange = shared(CHANGED)?.at ?? 0;
    this.issues = []; this.projects = []; this.from = null; this.error = null; this.loading = false; this.capped = false;
    this.query = ""; this.searching = false; this.searchCollapsed = new Set(); this.filter = null; this.sprint = null; this.reopened = false; this.repoNames = []; this.repoMiss = null; this.nextSprints = new Set(); this.mentions = null; this.mentionsVersion = 0; this.me = {}; this.open = null; this.page = null; this.pageError = null;
    this.width = lastWidth(); this.cache = null; this.signIn = null; this.version = 0; this.gen = 0;
    this.data = new Map(); this.hay = new Map(); this.saved = null; this.versions = 0; this.kept = new Map();
    // The highlight shows only while the keys move it: a clicked row isn't left marked.
    this.keys = false;
    // Loaded pages (the last PAGES), so opening one again is instant.
    this.pages = new Map();
    this.handle = cx.focus_handle();
    this.listScroll = ScrollHandle.new();
    this.scrollCheckPending = false;
    this.makeCommentBox();
    // The open issue's page is a view of its own: a live change redraws the list only,
    // and a page that loads redraws the page only (one long render was cut off).
    this.pageView = drawn(cx, () => (this.open ? this.detail(theme()) : div()));
    // A list in a tab (props.space, from mod-buttons) shows its own space and does nothing
    // while that space isn't shown; the side panel's list follows the shown space.
    this.home = props()?.space ?? null;
    this.search = InputState.new({ placeholder: "Search issues" });
    this.search.on("focus", () => { this.searching = true; });
    this.search.on("blur", () => { this.searching = false; });
    this.search.on("change", (_e, cx) => {
      const next = this.search.value();
      if (!this.query.trim() && next.trim()) this.searchCollapsed.clear();
      this.query = next;
      cx.notify();
    });
    this.refresh(cx);
    this.actionsSummary = { actions: [], sequences: [], repoUntrusted: false };
    this.actionsSig = "";
    this.runSig = "";
    this.syncActionsSummary(cx);
    cx.spawn(async (cx) => { await writeIcons(); cx.notify(); });
    cx.timer.every(2000, (cx) => {
      if (kitOff()) return;
      tickIssueActionRuns(cx);
    });
    cx.timer.every(120000, (cx) => {
      if (kitOff() || !this.visible()) return;
      if (window()?.visible === false) { this.stale = true; return; }
      this.refresh(cx);
    });
    // Following the link (a space switch is caught in render): a cheap check.
    cx.timer.every(1500, (cx) => {
      if (kitOff() || !this.visible() || window()?.visible === false) return;
      if (this.stale || contextKey(this.space()) !== this.context) this.refresh(cx);
    });
    // Key commands from keys.json ("issues.down"), also reachable with `herdr-app do`.
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const name = await nextCommand();
          try {
            this.command(name, cx);
          } catch (e) {
            notify({ title: `Issues command "${name}" failed`, body: String(e?.message ?? e).slice(0, 300), level: "error", timeout: 5000 });
          }
        }
      } catch { /* the copy is closing */ }
    });
  }

  scheduleScrollCheck(cx) {
    if (this.scrollCheckPending) return;
    this.scrollCheckPending = true;
    cx.timer.after(80, (cx) => { this.scrollCheckPending = false; cx.notify(); });
  }

  // Opened as a page dialog: one issue of `p.list` (the list's issues in its order), stepped
  // with Up/Down. No list, timers or commands here: the list's copy keeps those.
  pageOnly(p, cx) {
    this.seenChange = shared(CHANGED)?.at ?? 0;
    this.only ={ list: p.list ?? [], at: Math.max(0, (p.list ?? []).findIndex((i) => i.key === p.key)) };
    this.repo = p.repo ?? null; this.github = p.github ?? null; this.kidsMap = p.kids ?? {}; this.pageW = 900; this.pages = new Map(); this.open = null; this.page = null; this.pageError = null;
    this.actionsSummary = { actions: [], sequences: [], repoUntrusted: false };
    this.actionsSig = "";
    this.runSig = "";
    this.handle = cx.focus_handle();
    this.makeCommentBox();
    cx.timer.every(2000, (cx) => {
      if (!kitOff()) tickIssueActionRuns(cx);
    });
    // Focus can't move inside a render, so right after: Up/Down then reach the dialog.
    cx.timer.after(0, () => { try { this.handle.focus(); } catch { /* the pointer still works */ } });
    this.pageView = drawn(cx, () => (this.open ? this.detail(theme()) : div()));
    const i = this.only.list[this.only.at];
    if (!i) return;
    if (p.page) this.pages.set(pageKey(i), p.page);
    this.load(i, cx);
  }

  step(by, cx) {
    const at = Math.max(0, Math.min(this.only.list.length - 1, this.only.at + by));
    if (at === this.only.at) return;
    this.only.at = at; this.load(this.only.list[at], cx);
  }

  // Overlay: the page opens in a dialog of its own, with what the list already has.
  openPage(i) {
    const byKey = new Map(this.issues.map((x) => [x.key, x]));
    const list = this.items().items.filter((x) => !x.group).map((x) => byKey.get(x.data.key)).filter(Boolean);
    const kids = {};
    for (const x of this.issues) if (x.fields.parent) (kids[x.fields.parent.key] ??= []).push({ key: x.key, summary: x.fields.summary, done: false });
    const base = { key: i.key, list: list.length ? list : [i], repo: this.repo, github: this.github, kids };
    const cached = this.pages.get(pageKey(i)) ?? null;
    try {
      openIssuePage(openPageDialog, i, base, cached);
    } catch (e) {
      notify({ title: `Could not open ${i.key}`, body: String(e?.message ?? e).slice(0, 300), level: "error", timeout: 6000 });
    }
  }

  command(name, cx) {
    if (name === "refresh") this.refresh(cx);
    else if (name === "back") this.back(cx);
    // The Repository components dialog (Settings tab of PowerMods → Issues, or the cog).
    else if (name === "components") openComponentsDialog("issues");
    // The Issue Actions config dialog (Settings tab of PowerMods → Issues, or the cog).
    else if (name === "actions") openActionsConfigDialog("issues");
    // Saves every attachment of the open or the highlighted issue (Jira), for a key or `herdr-app do issues.download`.
    else if (name === "download") this.downloadCursor(cx);
    else if (this.open) return; // the rest act on the list, which a page covers
    else if (name === "down") this.move(1, cx);
    else if (name === "up") this.move(-1, cx);
    // The sprint chips (Jira only), for a key or `herdr-app do issues.sprint`.
    else if (name === "sprint" || name === "next-sprint") { if (this.projects.some((p) => !isGithub(p))) this.pickSprint(name === "sprint" ? "current" : "next", cx); }
    // The Repo chip (Jira only), for a key or `herdr-app do issues.repo`.
    else if (name === "repo") { if (this.projects.length && this.projects.every((p) => !isGithub(p))) this.pickRepo(cx); }
    // The Reopened chip (Jira only), for a key or `herdr-app do issues.reopened`.
    else if (name === "reopened") { if (this.projects.length && this.projects.every((p) => !isGithub(p))) this.pickReopened(cx); }
    else if (name === "open") this.enter(cx);
    else if (name === "browser") { const i = this.issues.find((x) => x.key === this.cursor); if (i) openUrl(browse(i)); }
    else if (name === "link") openLinkDialog("issues");
    else if (name === "close" && props()?.overlay) closeOverlay(props().overlay);
    // A page dialog that closes hands the keyboard back to the list (else it goes to a terminal).
    else if (name === "focus") { try { this.handle.focus(); } catch { /* not shown */ } }
  }

  space() { return this.home ? spaces().find((s) => s.id === this.home) ?? null : activeSpace(); }
  visible() { return !this.home || Boolean(this.space()?.active); }

  // Each call supersedes a load still running (`gen`), so Refresh and a space switch never
  // wait for an old one; only the latest load's answer is kept.
  // Shows the list of `space` (its project and order: `key`) at once: kept in memory, else
  // stored, else empty while it loads. Never the list of the space shown before.
  show(space, key) {
    if (this.context) { this.kept.delete(this.context); this.kept.set(this.context, Object.fromEntries(KEPT.map((k) => [k, this[k]]))); }
    if (this.kept.size > SPACES) this.kept.delete(this.kept.keys().next().value);
    // A load still running for the space shown before must not land here.
    this.gen++; this.loading = false;
    this.context = key; this.spaceId = space?.id ?? null; this.stale = true;
    this.mentions = null; this.mentionsLoading = false; this.mentionsSeq = (this.mentionsSeq ?? 0) + 1;
    this.error = null; this.signIn = null; this.keys = false; this.open = null; this.shown = null; this.page = null; this.pageError = null;
    this.searchCollapsed.clear();
    const kept = this.kept.get(key);
    if (kept) { Object.assign(this, kept); return; }
    this.restore(space);
  }

  // The stored list of `space` (none: empty).
  restore(space) {
    const last = space && remembered(`${space.id}:${order()}`);
    this.repo = last?.repo ?? null; this.projects = last?.projects ?? []; this.from = last?.from ?? null;
    this.capped = last?.capped ?? false; this.saved = null; this.meta = null; this.cursor = null;
    // The Repo filter is on: the stored list is the one without it, so it is not shown while the filtered list loads.
    this.setIssues(repoFilter() ? [] : last?.issues ?? []);
  }

  refresh(cx) {
    const space = this.space(), key = contextKey(space);
    if (key !== this.context) this.show(space, key);
    this.stale = false;
    const gen = ++this.gen;
    if (!space) { this.loading = false; cx.notify(); return; }
    this.loading = true; cx.notify();
    const current = () => gen === this.gen;
    // The Sprint and Next sprint chips load a list of their own (jira.js search).
    const sprint = this.sprint;
    // The Repo chip loads a list of its own too: the issues of the Jira components of the repository.
    const repoOn = repoFilter();
    cx.spawn(async (cx) => {
      try {
        const c = await context(space);
        if (!current()) return;
        const repoChanged = JSON.stringify(this.repo) !== JSON.stringify(c.repo);
        this.repo = c.repo; this.github = c.github;
        if (repoChanged && this.open) cx.notify(this.pageView);
        const linked = await projects(c);
        if (!current()) return;
        this.projects = linked.projects; this.from = linked.from;
        if (!linked.projects.length) { this.setIssues([]); this.error = null; return; }
        const file = repoOn && !linked.projects.some(isGithub) ? await fileComponents(c.repo) : null;
        const used = new Set(), missed = [];
        const results = await Promise.all(linked.projects.map(async (p) => {
          if (isGithub(p)) {
            this.me[p.site] ??= await github.me(where(c.repo, p));
            return github.search(p, where(c.repo, p));
          }
          this.me[p.site] ??= (await myself(p.site)).accountId;
          let components = null;
          if (file) {
            // Names of this repository that the project has; a project without any adds no issue.
            const wanted = wantedFor(file, p, c.repo).names;
            components = await resolveComponents(p, wanted);
            if (!components.length) { missed.push(...wanted); return { issues: [], capped: false }; }
            for (const n of components) used.add(n);
          }
          return search(p, order(), sprint, components, reopenedOpts());
        }));
        if (!current()) return;
        // Every project missed: the list says which names it looked for.
        this.repoNames = [...used];
        this.repoMiss = file && !used.size ? [...new Set(missed)] : null;
        this.capped = results.some((r) => r.capped); this.error = null; this.signIn = null;
        // Stored when the list or where it comes from changed.
        const meta = JSON.stringify({ repo: this.repo, projects: this.projects, from: this.from, capped: this.capped });
        // The list of a chip is not stored: the stored list is the one without a chip.
        if ((this.setIssues(results.flatMap((r) => r.issues)) || meta !== this.meta) && !sprint && !repoOn) {
          this.meta = meta;
          remember(`${space.id}:${order()}`, { repo: this.repo, issues: this.issues, projects: this.projects, from: this.from, capped: this.capped });
        }
        if (this.filter === "mentioned") this.loadMentions(cx);
        // The pictures of the assignees (Jira; GitHub's come with the page), after the list shows.
        this.people = this.issues.map((x) => x.fields.assignee).filter((a) => a?.pic).map((a) => ({ name: a.displayName, id: a.accountId, url: a.pic }));
      } catch (e) {
        if (!current()) return;
        this.error = String(e?.message ?? e);
        // 401: no sign-in, or one Jira refuses (an expired or a scoped token).
        this.signIn = e?.status === 401 ? e.site ?? this.projects[0]?.site : null;
      }
      finally { if (current()) { this.loading = false; cx.notify(); } }
      if (current() && this.people?.length && await loadPeople(this.people)) cx.notify();
    });
  }

  // The keys for Mentioned (GitHub `mentions:@me`) or Watching (Jira), fetched when that
  // filter is picked and again on each refresh while it stays picked.
  // Mentions have a sequence of their own (`mentionsSeq`): a refresh that bumps `gen` while one
  // loads must not leave mentionsLoading stuck on. The keys land only on the space they were for.
  loadMentions(cx) {
    const context = this.context, projects = this.projects, repo = this.repo;
    if (!projects.length) return;
    const seq = this.mentionsSeq = (this.mentionsSeq ?? 0) + 1;
    this.mentionsLoading = true;
    cx.spawn(async (cx) => {
      try {
        const keys = (await Promise.all(projects.map((p) => (isGithub(p) ? github.mentioned(p, where(repo, p)) : watched(p))))).flat();
        if (seq === this.mentionsSeq && context === this.context) { this.mentions = new Set(keys); this.mentionsVersion++; }
      } catch (e) { if (seq === this.mentionsSeq && context === this.context) this.error = String(e?.message ?? e); }
      finally { if (seq === this.mentionsSeq) { this.mentionsLoading = false; cx.notify(); } }
    });
  }

  // The filters, like GitHub's: Assigned to me, Created by me, Mentioned (Watching on
  // Jira) and Recent activity (updated in the last 7 days). None picked: every issue.
  // A sprint chip narrows first, the Reopened chip narrows further, and the segmented filter narrows what is left.
  keep(i, { ignoreReopened = false } = {}) {
    // Jira only: a GitHub list shows no chip to turn off.
    const sprint = isGithub(i) ? null : this.sprint;
    if (sprint === "current" && i.sprint?.state !== "active") return false;
    if (sprint === "next" && !(i.sprint?.state === "future" && this.nextSprints.has(i.sprint.id ?? i.sprint.name))) return false;
    if (!ignoreReopened && !isGithub(i) && this.reopened && !i.reopened) return false;
    const me = this.me[i.site];
    if (this.filter === "assigned") return (i.assignees ?? [i.fields.assignee?.accountId]).includes(me);
    if (this.filter === "created") return i.author != null && i.author === me;
    if (this.filter === "mentioned") return Boolean(this.mentions?.has(i.key));
    if (this.filter === "recent") return Date.parse(i.fields.updated) > Date.now() - WEEK;
    return true;
  }

  // New issues replace the list only when they differ: an unchanged refresh just updates the
  // ages, so the list isn't regrouped, stored or redrawn for nothing. True when it changed.
  setIssues(issues) {
    const saved = JSON.stringify(issues);
    if (saved === this.saved) {
      for (const d of this.data.values()) d.age = ago(d.updated);
      return false;
    }
    this.saved = saved; this.issues = issues; this.version = ++this.versions;
    this.data = new Map(issues.map((i) => [i.key, rowData(i)]));
    this.hay = new Map(issues.map((i) => [i.key, haystack(i)]));
    this.nextSprints = nextSprints(issues);
    return true;
  }

  // A click on a sprint chip: on, or off when it is on. The list loads again with or without the sprint query.
  pickSprint(id, cx) {
    this.sprint = this.sprint === id ? null : id;
    // No chip: the stored list shows at once, the fresh one loads behind it.
    if (!this.sprint && !repoFilter()) this.restore(this.space());
    this.refresh(cx);
  }

  // A click on the Repo chip: on, or off when it is on. The choice is global (shared "issues.repoOn", also a switch in
  // the Settings tab): every list and every space follows it. The list loads again with or without the components.
  pickRepo(cx) {
    const on = !repoFilter();
    setShared(REPO_ON, on ? true : null);
    if (!on) { this.repoMiss = null; this.repoNames = []; }
    this.refresh(cx);
  }

  // A click on the Reopened chip: on, or off when it is on. Combines with All / Assigned / Created / Watching / Recent.
  pickReopened(cx) {
    this.reopened = !this.reopened;
    cx.notify();
  }

  // An issue's page takes the list's place; the list keeps its search and highlight.
  pick(i, cx) {
    this.cursor = i.key; this.keys = false;
    if (pageMode("issues") === "overlay") { this.openPage(i); cx.notify(); return; }
    this.load(i, cx);
  }
  // The list shows where it was; fresh data loads behind it.
  back(cx) {
    if (this.open) this.forwardIssue = this.open;
    this.open = null; this.page = null; this.pageError = null; this.docSelection = null;
    this.handle.focus(); this.refresh(cx); cx.notify(this.pageView); cx.notify();
  }

  // A page from the cache shows at once and is fetched again behind it.
  load(i, cx) {
    if (this.open?.key !== i.key) this.docSelection = null;
    // Another issue: the comment box starts empty.
    if (this.commentFor !== i.key) { this.commentFor = i.key; this.commentError = ""; this.atUser = null; this.named = new Map(); this.reply = null; try { this.commentBox?.set_value(""); } catch { /* not made yet */ } }
    this.open = i; this.shown = i; this.page = this.pages.get(pageKey(i)) ?? null; this.pageError = null;
    // The refresh button of the page spins until the latest load ends.
    const seq = this.pageSeq = (this.pageSeq ?? 0) + 1;
    this.pageLoading = true;
    cx.spawn(async (cx) => {
      let page = null;
      try {
        page = await this.fetchPage(i);
        if (this.open === i) { this.page = page; this.pageError = null; }
      }
      catch (e) {
        if (this.open === i && !this.page) this.pageError = String(e?.message ?? e);
        // The page stays as it was: a toast tells that the refresh failed.
        else if (this.open === i) notify({ title: `${i.key} did not refresh`, body: String(e?.message ?? e).slice(0, 300), level: "error" });
      }
      if (seq === this.pageSeq) this.pageLoading = false;
      cx.notify(this.pageView);
      // The pictures of the people on the page (Jira), then the page again with them.
      if (page?.people?.length && await loadPeople(page.people)) cx.notify(this.pageView);
    });
    cx.notify(this.pageView); cx.notify();
  }

  async fetchPage(i) {
    // Jira names no pull requests: the space's repository is searched for the key.
    // The extra Jira fields of the setting (a name the site doesn't know, or a failed field list, is left out).
    const wanted = extraFieldNames();
    const defs = !isGithub(i) && wanted.length ? await extraFields(i.site, wanted).catch(() => []) : [];
    // Sprint and story points: custom fields whose ids the site's field list gives.
    const mf = isGithub(i) ? { sprint: null, points: [] } : await metaFields(i.site).catch(() => ({ sprint: null, points: [] }));
    const [page, prs, me, edits] = await Promise.all([
      isGithub(i) ? github.issue(i, where(this.repo, i)) : issue(i.site, i.key, [...defs.map((d) => d.id), ...(mf.sprint ? [mf.sprint] : []), ...mf.points]),
      !isGithub(i) && this.github ? github.prsFor(i.key, this.github, where(this.repo, { repo: this.github })).catch(() => []) : null,
      // Jira: the signed-in account (Assign to me) and the fields it can edit (the story points).
      isGithub(i) ? null : myAccountId(i.site).catch(() => null),
      isGithub(i) || !mf.points.length ? null : editable(i.site, i.key).catch(() => null),
    ]);
    if (prs) page.prs = prs;
    page.me = me;
    // The story points field of this issue's edit screen (a site can have two; a project uses one).
    page.pointsField = edits ? mf.points.find((id) => edits.has(id)) ?? null : null;
    page.sprintField = mf.sprint ?? null;
    // What the Details card and the chips under the title show (Jira; GitHub has none of it).
    const pf = page.fields;
    const points = mf.points.map((id) => pf[id]).find((v) => typeof v === "number");
    page.meta = isGithub(i) ? {} : {
      points: points ?? null,
      sprint: mf.sprint ? sprintOf(pf[mf.sprint]) : null,
      versions: (pf.fixVersions ?? []).map((v) => ({ name: v.name, released: Boolean(v.released) })),
      affects: (pf.versions ?? []).map((v) => v.name),
      components: (pf.components ?? []).map((c) => c.name),
      due: pf.duedate ?? null,
      resolution: pf.resolution?.name ?? null,
    };
    // { name, ph (its placeholder), text (all of it, for the prompt), md (the start, for the page) }.
    page.extra = defs.map((d) => {
      const value = fieldText(page.fields[d.id]);
      delete page.fields[d.id];
      return { name: d.name, ph: placeholderOf(d.wanted), text: value, md: value ? short(value) : "", long: value ? longText(value) : null };
    });
    // Converted once here, not on every render (Herdr renders on any live change): the
    // description, then comments and events in time order.
    const comments = page.fields.comment?.comments ?? [];
    const desc = prepareDescription(page.fields);
    page.md = { description: short(desc), descLong: longText(desc), count: comments.length };
    // A reply (Jira's parentId) goes under the first comment of its thread, in time order.
    // A reply whose thread starts before the shown comments stands alone.
    const shown = comments.slice(-COMMENTS).map((c) => {
      const md = text(c.body);
      return { id: String(c.id), parent: c.parentId != null ? String(c.parentId) : null, who: c.author?.displayName, at: c.created, md: short(md) || " ", gist: gist(md), replies: [] };
    });
    const byId = new Map(shown.map((c) => [c.id, c]));
    const top = [];
    for (const c of shown) {
      let root = c;
      for (let n = 0; root.parent && byId.has(root.parent) && n < 50; n++) root = byId.get(root.parent);
      // Jira threads are one level deep: a reply goes to the top comment of the thread. When that
      // comment is not in the shown list, use the parent id of the reply, never the id of a reply.
      c.root = root.parent ?? root.id;
      if (root === c) top.push(c); else root.replies.push(c);
    }
    page.timeline = [...top, ...(page.events ?? [])].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    delete page.fields.comment; delete page.events;
    this.pages.delete(pageKey(i)); this.pages.set(pageKey(i), page);
    if (this.pages.size > PAGES) this.pages.delete(this.pages.keys().next().value);
    return page;
  }

  // The page of the issue the highlight or the pointer rests on, fetched after 300 ms there.
  prefetch(i, cx) {
    if (this.pages.has(pageKey(i))) return;
    cx.spawn(async (cx) => {
      await cx.sleep(300);
      if ((this.cursor === i.key || this.hovered === i.key) && !this.pages.has(pageKey(i)) && !this.open) await this.fetchPage(i).catch(() => null);
    });
  }

  // Which parents are collapsed right now: during a text search, a temporary set starts empty so
  // every match shows (still allowing clicks inside search results); otherwise the shared set.
  activeCollapsed() {
    const searching = Boolean(this.query.trim());
    const set = searching ? this.searchCollapsed : collapsedSet();
    return { has: (i) => set.has(foldKey(i)), sig: `${searching ? "s:" : ""}${[...set].join(",")}` };
  }

  isDescendant(items, ancestorKey, key) {
    const parentOf = new Map();
    for (const it of items) if (it.key.startsWith("issue-") && it.data) parentOf.set(it.data.key, it.parent);
    let cur = key;
    for (let n = 0; n < 50 && cur; n++) {
      const p = parentOf.get(cur);
      if (p === ancestorKey) return true;
      cur = p;
    }
    return false;
  }

  toggle(i, cx) {
    if (!i) return;
    const fk = foldKey(i), searching = Boolean(this.query.trim());
    const set = searching ? this.searchCollapsed : collapsedSet();
    const collapsing = !set.has(fk);
    if (collapsing) set.add(fk); else set.delete(fk);
    if (!searching) saveCollapsed(set);
    if (collapsing && this.cursor && this.cursor !== i.key && this.isDescendant(this.items().items, i.key, this.cursor)) {
      this.cursor = i.key;
    }
    cx.notify();
  }

  foldAll(collapse, cx) {
    const searching = Boolean(this.query.trim());
    const set = searching ? this.searchCollapsed : collapsedSet();
    if (collapse) {
      const byKey = new Map(this.issues.map((x) => [x.key, x]));
      for (const x of this.issues) {
        const p = x.fields.parent?.key;
        if (p && byKey.has(p)) set.add(foldKey(byKey.get(p)));
      }
      if (this.cursor) {
        const parentOf = new Map();
        for (const it of this.items().items) if (it.key.startsWith("issue-") && it.data) parentOf.set(it.data.key, it.parent);
        let cur = this.cursor;
        for (let n = 0; n < 50 && parentOf.get(cur); n++) cur = parentOf.get(cur);
        this.cursor = cur;
      }
    } else {
      for (const x of this.issues) set.delete(foldKey(x));
    }
    if (!searching) saveCollapsed(set);
    cx.notify();
  }

  treeKey(dir, cx) {
    if (!this.cursor) return false;
    const cur = this.items().items.find((it) => it.key === `issue-${this.cursor}`);
    if (!cur) return false;
    if (dir === "left") {
      if (cur.hasKids && !cur.collapsed) { this.keys = true; this.toggle(cur.issue, cx); return true; }
      if (cur.parent) {
        this.cursor = cur.parent; this.keys = true;
        const p = this.issues.find((x) => x.key === cur.parent);
        if (p) this.prefetch(p, cx);
        cx.notify();
        return true;
      }
      return false;
    }
    if (dir === "right") {
      if (cur.hasKids && cur.collapsed) { this.keys = true; this.toggle(cur.issue, cx); return true; }
      if (cur.hasKids && !cur.collapsed) { this.move(1, cx); return true; }
      return false;
    }
    return false;
  }

  // Grouping hundreds of issues on every render costs too much script time: kept until
  // the issues, the search or the filter change. `items` are the list's rows (headings and
  // issues, with their row data), at most SHOWN issues; `total` is how many match.
  items() {
    const here = this.branchKey();
    const collapsed = this.activeCollapsed();
    const k = `${this.version}|${this.query}|${this.filter}|${this.sprint}|${this.reopened ? 1 : 0}|${this.mentionsVersion}|${here}|${collapsed.sig}`;
    if (this.cache?.k !== k) {
      const ws = words(this.query);
      const reopenedCount = this.issues.reduce((n, i) => (!isGithub(i) && i.reopened && matches(this.hay.get(i.key), ws) && this.keep(i, { ignoreReopened: true }) ? n + 1 : n), 0);
      const groups = rows(this.issues, (i) => matches(this.hay.get(i.key), ws) && this.keep(i), order(), (i) => collapsed.has(i));
      const items = [];
      // The issue the shown branch names, pinned on top (it stays in its own group too).
      // Only when it passes the search and the filter too.
      const hereIssue = here && this.issues.find((x) => x.key === here);
      const mine = hereIssue && matches(this.hay.get(here), ws) && this.keep(hereIssue) ? this.data.get(here) : null;
      if (mine) items.push({ key: "group-here", group: { label: "This branch", count: "1" } }, { key: `here-${here}`, data: mine, issue: hereIssue, depth: 0, hasKids: false, collapsed: false, hidden: 0, parent: null });
      let left = SHOWN;
      for (const g of groups) {
        if (left <= 0) break;
        const shown = g.rows.slice(0, left); left -= shown.length;
        items.push({ key: `group-${g.id}`, group: { label: g.label, count: String(g.total) } },
          ...shown.map((r) => ({ key: `issue-${r.issue.key}`, data: this.data.get(r.issue.key), issue: r.issue, depth: r.depth, hasKids: r.hasKids, collapsed: r.collapsed, hidden: r.hidden, parent: r.parent })));
      }
      const flat = groups.flatMap((g) => g.rows.map((r) => r.issue));
      const tree = groups.some((g) => g.rows.some((r) => r.hasKids));
      const allCollapsed = tree && groups.every((g) => g.rows.every((r) => !r.hasKids || r.collapsed));
      // The key column fits the longest key shown: "#172" needs far less than "ACME0010-1156".
      const longest = items.reduce((n, i) => Math.max(n, i.data?.key.length ?? 0), 0);
      this.cache = { k, items, flat: flat.slice(0, SHOWN), total: flat.length, reopenedCount, tree, allCollapsed, keyW: Math.min(110, Math.max(36, Math.ceil(longest * 6.6) + 8)) };
    }
    return this.cache;
  }

  // The issue key in the shown space's branch: RKT-412 from feature/RKT-412-x or agent/RKT-412-…,
  // #12 from issue-12-x or 12-x on a GitHub-linked space.
  branchKey() {
    const b = this.space()?.branch ?? "";
    const jira = /(?:^|[^A-Za-z0-9_])([A-Z][A-Z0-9_]{1,19}-\d+)(?![0-9])/.exec(b)?.[1];
    if (jira && this.data.has(jira)) return jira;
    const n = /(?:^|[/-])issue-(\d+)(?![0-9])/.exec(b)?.[1];
    return n ? `#${n}` : jira ?? null;
  }

  move(step, cx) {
    const { items, flat } = this.items();
    if (!flat.length) return;
    const at = flat.findIndex((i) => i.key === this.cursor);
    // The keys move the highlight and Enter opens the page.
    const next = flat[Math.max(0, Math.min(flat.length - 1, at < 0 ? 0 : at + step))];
    this.cursor = next.key; this.keys = true; this.prefetch(next, cx);
    const idx = items.findIndex((i) => i.data?.key === this.cursor);
    if (idx >= 0) this.listScroll.scroll_to_item(idx === 1 && items[0]?.group && step < 0 ? 0 : idx);
    this.scheduleScrollCheck(cx);
    cx.notify();
  }

  enter(cx) {
    const i = this.issues.find((x) => x.key === this.cursor);
    if (i) { this.pick(i, cx); this.keys = true; } // opened with the keys: keep the highlight
  }

  dispatch(i, page) {
    if (!this.repo?.main) {
      notify({ title: "Could not open Start agent", body: "No git repository found for this space. Refresh the list and try again.", level: "warning", timeout: 5000 });
      return;
    }
    try {
      const f = page?.fields ?? i?.fields ?? {};
      const title = f.summary ?? "";
      // From a page dialog: the agent's dialog takes its place.
      if (this.only) closeOverlay(props().overlay);
      const branchId = isGithub(i) ? `issue-${i.number}` : i.key;
      // A title without Latin letters or digits gives no slug: a hash takes its place.
      const branches = issueBranches(branchId, shortSlug(title) || hash(`${i.site ?? i.repo}-${branchId}`));
      const tab = `${i.key} ${title}`.slice(0, 60);
      const descMd = text(f.description) || "(no description)";
      const sp = this.fileSpace();
      const slimSpace = sp ? {
        id: sp.id, name: sp.name, folder: sp.folder, machine: sp.machine ?? null,
        branch: sp.branch ?? null, tabs: (sp.tabs ?? []).map((t) => ({ id: t.id })),
      } : null;
      const slimFields = {
        summary: title,
        issuetype: f.issuetype ? { name: f.issuetype.name ?? "" } : null,
        status: f.status ? { name: f.status.name ?? "" } : null,
        priority: f.priority ? { name: f.priority.name ?? "" } : null,
        labels: f.labels ?? [],
      };
      const slimIssue = { key: i.key, site: i.site, repo: i.repo ?? "", url: i.url ?? browse(i), fields: slimFields };
      const slimPage = { fields: { ...slimFields, description: descMd }, extra: (page?.extra ?? []).map((x) => ({ name: x.name, ph: x.ph, text: x.text })) };
      const activeBoards = isGithub(i) ? [] : [...new Set(
        (this.issues ?? this.only?.list ?? [])
          .filter((x) => x?.site === i.site && x.sprint?.state === "active" && x.sprint.board != null)
          .map((x) => x.sprint.board),
      )];
      const issueSprint = page?.meta?.sprint ?? i.sprint ?? null;
      const hintBoard = issueSprint?.board ?? (activeBoards.length === 1 ? activeBoards[0] : null);
      openAgentDialog("issues", {
        kind: "issue", repo: this.repo.main, on: this.repo.on, key: i.key, title, icon: issueKind(f.issuetype?.name, f.labels ?? []),
        jira: isGithub(i) ? null : {
          site: i.site,
          key: i.key,
          url: browse(i),
          me: page?.me ?? null,
          status: f.status?.name ?? "",
          statusCategory: f.status?.statusCategory?.key ?? "",
          assignee: f.assignee ? { accountId: f.assignee.accountId ?? "", name: f.assignee.displayName ?? "" } : null,
          points: page?.meta?.points ?? null,
          pointsField: page?.pointsField ?? null,
          sprint: issueSprint,
          sprintField: page?.sprintField ?? null,
          isSubtask: Boolean(f.issuetype?.subtask),
          hintBoard,
          components: page?.meta?.components ?? [],
          versions: (page?.meta?.versions ?? []).map((v) => v.name),
          actionContext: { repo: this.repo, space: slimSpace, issue: slimIssue, page: slimPage },
        },
        vars: {
          key: isGithub(i) ? `${i.repo}${i.key}` : i.key, title, url: browse(i), type: f.issuetype?.name ?? "", status: f.status?.name ?? "",
          priority: f.priority?.name ?? "", labels: (f.labels ?? []).join(", "), description: descMd, tracker: home(i),
          // The extra fields: each by its placeholder ("none" when empty or not on this issue), and all in {fields}.
          ...Object.fromEntries(extraFieldNames().map((n) => [placeholderOf(n), ""])),
          ...Object.fromEntries((page?.extra ?? []).map((x) => [x.ph, x.text])),
          fields: (page?.extra ?? []).filter((x) => x.text).map((x) => `## ${x.name}\n\n${x.text}`).join("\n\n"),
        },
        // A branch per mode (agent/plan-…, agent/investigate-…), so planning and then working on one issue don't collide.
        // The SDD flow does the work, so it takes the branch of the work.
        branches, branchId, tabs: { sdd: tab, work: tab, plan: `Plan ${tab}`.slice(0, 60), investigate: `Investigate ${tab}`.slice(0, 60) },
      });
    } catch (e) {
      notify({ title: "Could not open Start agent", body: String(e?.message ?? e).slice(0, 300), level: "error", timeout: 6000 });
    }
  }

  // One row from its item and the styles `render` picked once (`s`). Built once per
  // render: hover is a style (no script runs on it), and only entering a row calls back,
  // to fetch its page ahead.
  row(item, s) {
    const { data: d, depth, hasKids, collapsed, hidden, issue } = item;
    const t = s.t;
    const status = div().flex_none().max_w(110).truncate().px(6).py(1).rounded(4).text_size(fs.tiny)
      .bg(d.active ? s.activeBg : t.raised).text_color(d.active ? t.accent : t.muted).child(d.status);
    const blocked = (e) => (d.blocked ? e.child(div().flex_none().px(6).py(1).rounded(4).border_1().border_color(t.border).text_size(fs.tiny).text_color(t.ansi1).child("blocked")) : e);
    const reopened = (e) => (d.reopened
      ? e.child(div().flex_none().px(6).py(1).rounded(4).border_1().border_color(tint(t.ansi3, "66")).bg(tint(t.ansi3, "1a")).text_size(fs.tiny).font_semibold().text_color(t.ansi3)
          .tooltip("This issue was reopened").child("reopened"))
      : e);
    const count = (e) => (collapsed && hidden > 0
      ? e.child(div().flex_none().px(5).py(1).rounded(4).bg(t.raised).text_size(fs.tiny).text_color(t.dim)
          .tooltip(`${hidden} hidden ${hidden === 1 ? "issue" : "issues"}`).child(String(hidden)))
      : e);
    const sp = (e) => (d.points != null
      ? e.child(h_flex().flex_none().gap(3).items_center().px(5).py(1).rounded(4).bg(t.raised).text_size(fs.tiny).text_color(t.muted)
          .tooltip(`Story points: ${d.points}`).child(icon("points", t.dim, 10)).child(d.points))
      : e);
    const chev = !s.tree ? null : hasKids
      ? div().id(`${item.key}-toggle`).w(16).h(20).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
          .hover((x) => x.bg(tint(t.foreground, "16")))
          .tooltip(collapsed ? `Expand (${hidden})` : "Collapse")
          .on_mouse_down("left", (_e, cx) => { try { this.handle.focus(); } catch { /* best effort */ } cx.stop_propagation(); })
          .on_click((_e, cx) => { cx.stop_propagation(); this.toggle(issue, cx); })
          .child(icon(collapsed ? "chevron-right" : "chevron-down", t.dim, 12))
      : div().w(16).flex_none();
    const kind = chev
      ? h_flex().flex_none().gap(4).items_center().child(chev).child(icon(d.kind, kindColor(d.kind, t)))
      : icon(d.kind, kindColor(d.kind, t));
    const key = div().w(s.keyW).flex_none().truncate().text_size(fs.meta).text_color(t.dim).child(d.key);
    const title = div().flex_1().min_w(0).truncate().child(d.title);
    const age = div().w(30).flex_none().text_right().text_size(fs.meta).text_color(t.dim).child(d.age);
    const agent = (e) => { const c = s.agents?.has(d.key) && agentChip(`agent-${depth}-${d.key}`, s.agents.get(d.key), t); return c ? e.child(c) : e; };
    const actRun = s.actionRuns?.[issueRunKey(issue.site, issue.repo, d.key)];
    const actPill = (e) => (actRun && (actRun.status === "running" || actRun.status === "awaiting_verification")
      ? e.child(h_flex().id(`act-pill-${depth}-${d.key}`).flex_none().gap(3).items_center().px(5).py(1).rounded(4)
          .border_1().border_color(tint(t.accent, "66")).bg(tint(t.accent, "14")).text_size(fs.tiny).text_color(t.accent)
          .tooltip(`Running ${actRun.steps?.[actRun.stepIndex]?.name ?? actRun.label ?? "action"}`)
          .child(svg(SPINNER).size(10).flex_none().text_color(t.accent).spin(900)).child("action"))
      : e);
    const base = (e) => e.flex_none().pl(10 + depth * 18).pr(10).rounded(6).cursor_pointer().hover((x) => x.bg(t.hover))
      .when(s.keys && s.cursor === d.key, (e) => e.bg(t.selected));
    // Narrow (the side panel): two lines, so the summary keeps the whole width.
    if (s.two) return base(v_flex()).h(fs.row2).justify_center().gap(3)
      .child(h_flex().gap(8).items_center().child(kind).child(key).child(title).child(age))
      .child(sp(count(actPill(agent(reopened(blocked(h_flex().pl(s.keyW + 30 + (s.tree ? 20 : 0)).gap(6).items_center().child(avatar(d.assignee, t, 16))
        .child(div().flex_1().min_w(0).truncate().text_size(fs.meta).text_color(t.muted).child(d.assignee ?? "Unassigned")))))))).child(status));
    return sp(count(actPill(agent(reopened(blocked(base(h_flex()).h(fs.row).gap(8).items_center().child(kind).child(key).child(title))))))).child(status)
      .child(avatar(d.assignee, t))
      .child(age);
  }

  // Herdr calls this when the copy goes (only on this root view, never on the dialogs made with
  // cx.new). A page dialog or a Link space / Start agent / Prompts dialog (closed with Esc, × or a
  // click beside it) hands the keyboard back to the list, else keys would go to a terminal.
  // A dialog that PowerMods opened has no list to go back to ("issues.focus" would fail).
  async close() { if ((this.only || this.dialog) && props()?.from !== "hub") run("issues.focus"); }

  // Goes to an agent's space; a page dialog closes first, so it doesn't cover that space.
  go(id) {
    if (this.only) closeOverlay(props().overlay);
    goToSpace(id);
  }

  // Sub-tasks: Jira's from the page; GitHub's from the list (its children by parent).
  kids(key) {
    if (this.only) return this.kidsMap[key] ?? [];
    return this.issues.filter((x) => x.fields.parent?.key === key).map((x) => ({ key: x.key, summary: x.fields.summary, done: false }));
  }

  // The page's own keys (Up, Down and Esc are the dialog's or the list's): ⌘↵ Start agent, O open, C copy the key, R refresh.
  pageKey(e, cx) {
    const i = this.open, p = this.page, m = e.modifiers ?? {};
    if (!i || this.typing) return false;
    if (e.key === "enter" && m.platform) { const a = liveAgent(agentSpaces(this.repo?.main).issues.get(i.key)); if (a) this.go(a.id); else if (this.repo && p) this.dispatch(i, p); return true; }
    if (m.platform || m.control || m.alt) return false;
    if (e.key === "o") { openUrl(browse(i)); return true; }
    if (e.key === "c") { this.copyKey(i, cx); return true; }
    if (e.key === "r") { this.load(i, cx); return true; }
    return false;
  }

  // The key as the tracker writes it (GitHub's with its repository: owner/repo#12), on the clipboard.
  copyKey(i, cx) {
    const k = keyText(i);
    cx.write_to_clipboard(k);
    notify({ title: `Copied ${k}`, level: "success", timeout: 2000 });
  }

  // The right-click menu of a row (row-menu.js), under the pointer.
  rowMenu(key) {
    const i = this.issues.find((x) => x.key === key);
    if (!i) return;
    openOverlay({ mod: "issues", kind: "popup", width: 220, props: {
      dialog: "row", mod: "issues", to: this.uid, key: i.key, site: i.site, status: i.fields.status?.name ?? "", url: browse(i),
      open: `Open in ${home(i)}`, copy: keyText(i), copyLabel: "Copy key", jira: !isGithub(i), agent: this.repo ? "Start agent" : null,
      actions: this.hasActionsFor(i),
      actionProps: {
        key: i.key, site: i.site, repo: i.repo ?? "", isGh: isGithub(i), issue: i,
        spaceId: this.fileSpace()?.id ?? null,
        repoMain: this.repo?.main ?? null, repoOn: this.repo?.on ?? null,
      },
    } });
  }
  // Start agent from a row's menu: the shared ROW_ACTION names this copy (`to`). The page is
  // fetched first when the list doesn't have it yet.
  followRowAction(cx) {
    const a = shared(ROW_ACTION);
    if (!a?.at || a.at === this.seenAction || !this.uid || a.to !== this.uid) return;
    this.seenAction = a.at;
    const i = this.issues.find((x) => x.key === a.key);
    if (!i || !this.repo) return;
    try {
      cx.timer.after(0, (cx) => {
        const page = this.pages.get(pageKey(i));
        if (page) { this.dispatch(i, page); return; }
        cx.spawn(async () => {
          try { this.dispatch(i, await this.fetchPage(i)); }
          catch (e) { notify({ title: `${i.key} did not load`, body: String(e?.message ?? e).slice(0, 300), level: "error" }); }
        });
      });
    } catch { /* the next render runs it */ this.seenAction = 0; }
  }

  // GitHub's issue page: header (position, actions, title, state badge, byline), the
  // conversation as a timeline, properties in a sidebar. `i` and `p`: the open issue and its page.
  detail(t, i = this.open, p = this.page) {
    const k = kit(t), f = p?.fields ?? i.fields, gh = isGithub(i);
    const kind = issueKind(f.issuetype?.name, f.labels ?? []);
    const cat = f.status?.statusCategory?.key ?? i.fields.status?.statusCategory?.key;
    const closed = gh && f.status?.name === "Closed";
    const badge = gh ? k.badge(closed ? "Closed" : "Open", closed ? t.ansi5 : t.ansi2, "issue")
      : k.badge(f.status?.name ?? "?", cat === "done" ? t.ansi2 : cat === "indeterminate" ? t.accent : t.muted, cat === "done" ? "done" : cat === "indeterminate" ? "pending" : "circle");
    const reporter = f.reporter?.displayName, created = f.created;
    const full = !this.only && pageMode("issues") === "full";
    const nav = this.only ? h_flex().gap(6).items_center().text_size(fs.meta).text_color(t.muted)
        .child(k.arrow("prev", "↑", (cx) => this.step(-1, cx), this.only.at > 0))
        .child(k.arrow("next", "↓", (cx) => this.step(1, cx), this.only.at < this.only.list.length - 1))
        .child(`${this.only.at + 1} of ${this.only.list.length}`)
      : full ? k.button("issue-back", "← Back", () => run("issues.back")) : null;
    const m = p?.meta ?? {};
    const md = (id, body) => TextView.markdown(id, body).raw_html(false).selectable(true)
      .on_link_click((url) => openUrl(url))
      .on_selection_change((s, cx) => {
        this.docSelection = s ? { key: i.key, text: s.text, markdown: s.range ? body.slice(s.range.start, s.range.end) : s.text } : null;
        cx.notify(this.pageView);
      });
    // A text block (the description, a refinement): the start, then Show full text for a long one. The
    // choice is kept for each issue and field while the page stays open (the same in the list, the dialog).
    const fullPanel = (id, lt, fallback) => {
      if (!lt?.parts) return k.panel(`panel-${id}`, md(id, fallback));
      const open = this.fullText?.has(id);
      const toggle = (cx) => { (this.fullText ??= new Set())[open ? "delete" : "add"](id); cx.notify(this.pageView); };
      const size = `${lt.size.toLocaleString("en-US")} characters`;
      return v_flex().gap(8)
        .child(k.panel(`panel-${id}`, open
          ? v_flex().gap(10).children(lt.parts.map((x, n) => md(`${id}-${n}`, x)))
          : md(id, lt.head)))
        .child(h_flex().gap(8).items_center()
          .child(button(t, `full-${id}`, open ? "Show less" : "Show full text", (cx) => toggle(cx), { kind: "plain", small: true, tooltip: open ? "Show only the start of this text" : `Show all of this text (${size})` })
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation()))
          .child(div().text_size(fs.tiny).text_color(t.dim).child(open ? size : `Showing the start · ${size}`)));
    };
    // A comment card; Jira comments get Reply, and the replies of a thread sit under its first comment.
    const comment = (x, id) => k.card(`c-${i.key}-${id}`, x.who, x.parent ? "replied" : "commented", `${ago(x.at)} ago`, md(`comment-${i.key}-${id}`, x.md),
      !gh && x.id && button(t, `reply-${i.key}-${id}`, "Reply", (cx) => this.replyTo(x, cx), { kind: "link", small: true, tooltip: "Reply in the thread of this comment" }));
    const timeline = p ? p.timeline.map((x, n) => (x.md == null
      ? k.event(`e-${i.key}-${n}`, x.who, x.text, `${ago(x.at)} ago`, x.color && t[x.color])
      : !x.replies?.length ? comment(x, n)
      : v_flex().gap(8).child(comment(x, n))
        .child(v_flex().gap(8).ml(14).pl(24).border_l_2().border_color(t.border).children(x.replies.map((r, m) => comment(r, `${n}-${m}`)))))) : [];
    const sub = p?.sub?.length ? p.sub : this.kids(i.key);
    const prs = p?.prs ?? [];
    const prIcon = (s) => (s === "MERGED" ? "merged" : s === "CLOSED" ? "closed" : s === "DRAFT" ? "draft" : "pr");
    const working = agentSpaces(this.repo?.main).issues.get(i.key) ?? [], lead = liveAgent(working);
    // The extra fields of the setting: a long text (Refinement) gets a tab, a short value a row of Details.
    const extras = (p?.extra ?? []).filter((x) => x.md);
    const long = extras.filter((x) => x.text.length > 80 || x.text.includes("\n")), brief = extras.filter((x) => !long.includes(x));
    const files = !gh && p?.attachments?.length ? p.attachments : [];
    const tabList = [["desc", "Description"], ...long.map((x) => [`x-${x.ph}`, x.name]), ...(files.length ? [["files", "Attachments", files.length]] : []), ["activity", "Activity", p ? p.md.count : null]];
    // The picked tab stays while the issues change; an issue without it shows its description.
    const tab = tabList.some(([id]) => id === this.pageTab) ? this.pageTab : "desc";
    const pickTab = (id, cx) => { this.pageTab = id; this.typing = false; cx.notify(this.pageView); };
    // What matters most gets a color: a high priority, the active sprint, a due date that is near or past.
    const prio = f.priority?.name ?? "", urgent = /highest|blocker|critical|urgent|high|major/i.test(prio);
    const prioColor = /highest|blocker|critical|urgent/i.test(prio) ? t.ansi1 : urgent ? t.ansi3 : /low|minor|trivial/i.test(prio) ? t.ansi4 : t.muted;
    const sprintColor = (s) => (s.state === "active" ? t.ansi2 : s.state === "future" ? t.accent : t.dim);
    const due = m.due ? dueText(m.due) : null, dueColor = due?.late ? t.ansi1 : due?.soon ? t.ansi3 : t.muted;
    const tags = (list, color) => h_flex().flex_wrap().gap(4).children(list.map((x) => k.tag(x, color)));
    const details = ["full", k.facts("Details", [
      ["Assignee", h_flex().gap(6).items_center().min_w(0)
        .child(div().flex_1().min_w(0).child(f.assignee ? k.person(f.assignee.displayName) : div().text_color(t.dim).child("Unassigned")))
        .when(!gh && Boolean(p?.me) && f.assignee?.accountId !== p?.me, (e) => e.child(button(t, "assign-me", this.assigning ? "Assigning…" : "Assign to me",
          (cx) => this.assignMe(i, cx), { kind: "link", small: true, disabled: Boolean(this.assigning), tooltip: "Make you the assignee of this issue" }))), "user"],
      reporter && [gh ? "Author" : "Reporter", k.person(reporter), "user"],
      prio && ["Priority", div().text_color(urgent ? prioColor : t.foreground).when(urgent, (e) => e.font_semibold()).child(prio), "flag"],
      !gh && ["Story points", this.pointsEdit === i.key ? this.pointsEditor(t, i)
        : div().id("points-value").when(Boolean(p?.pointsField), (e) => e.cursor_pointer().tooltip("Click to change the story points")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => this.editPoints(i, m.points, cx)))
          .child(m.points != null
            ? h_flex().gap(5).items_baseline().child(div().text_size(fs.title + 3).font_bold().text_color(t.accent).child(points(m.points))).child(div().text_size(fs.tiny).text_color(t.dim).child(m.points === 1 ? "point" : "points"))
            : div().text_color(t.dim).child(!p ? "…" : p.pointsField ? "Not estimated · click to set" : "Not estimated")), "points"],
      m.sprint && ["Sprint", h_flex().gap(6).items_center().min_w(0).child(div().size(7).flex_none().rounded_full().bg(sprintColor(m.sprint)))
        .child(div().min_w(0).truncate().child(m.sprint.name)), "sprint"],
      // Jira: a click opens the Fix version menu (version-menu.js); GitHub has no versions.
      !gh && ["Fix versions", h_flex().id("fix-versions").flex_wrap().gap(4).items_center().cursor_pointer().tooltip("Click to set the Fix versions")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => this.openField(i, "fixVersions"))
        .children(m.versions?.length ? m.versions.map((v) => k.tag(v.name, v.released ? t.ansi2 : t.accent)) : [div().text_color(t.dim).child(!p ? "…" : "None · click to set")]), "version"],
      m.affects?.length && ["Affects", tags(m.affects, t.muted), "version"],
      // Jira: a click opens the Components menu (field-menu.js).
      !gh && ["Components", h_flex().id("issue-components").flex_wrap().gap(4).items_center().cursor_pointer().tooltip("Click to set the Components")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => this.openField(i, "components"))
        .children(m.components?.length ? m.components.map((c) => k.tag(c, t.ansi5)) : [div().text_color(t.dim).child(!p ? "…" : "None · click to set")]), "component"],
      f.labels?.length && ["Labels", h_flex().flex_wrap().gap(4).children(f.labels.map((l) => k.label(l))), "tag"],
      due && ["Due", div().text_color(due.late || due.soon ? dueColor : t.foreground).child(due.text), "calendar"],
      f.parent?.key && ["Parent", div().text_color(t.muted).child(f.parent.key), "epic"],
      f.milestone && ["Milestone", div().child(f.milestone), "flag"],
      ...brief.map((x) => [x.name, div().child(x.text)]),
      m.resolution && ["Resolution", div().text_color(t.ansi2).child(m.resolution), "done"],
      created && ["Created", div().text_color(t.muted).child(`${ago(created)} ago`), "pending"],
      f.updated && ["Updated", div().text_color(t.muted).child(`${ago(f.updated)} ago`), "refresh"],
    ], { open: detailsOpen(), toggle: (cx) => { keepDetails(!detailsOpen()); cx.notify(this.pageView); } })];
    const side = [
      k.agents(working, (id) => this.go(id)),
      details,
      sub.length > 0 && k.section("Sub-tasks", v_flex().gap(4).children(sub.map((x) => h_flex().gap(6).items_center().text_size(fs.meta).min_w(0)
          .child(icon(x.done ? "done" : "circle", x.done ? t.ansi2 : t.dim, 13))
          .child(div().flex_none().text_color(t.dim).child(x.key))
          .child(div().min_w(0).truncate().when(x.done, (e) => e.line_through().text_color(t.muted)).child(x.summary)))),
        div().text_size(fs.tiny).text_color(t.dim).child(`${sub.filter((x) => x.done).length} of ${sub.length}`)),
      p?.relations?.length > 0 && k.section("Relations", v_flex().gap(4).children(p.relations.map((x, n) => v_flex().id(`rel-${n}`).gap(1).min_w(0).text_size(fs.meta)
          .child(div().text_size(fs.tiny).text_color(/block/.test(x.label) && !x.done ? t.ansi1 : t.dim).child(x.label))
          .child(h_flex().gap(6).items_center().min_w(0)
            .child(icon(x.done ? "done" : "circle", x.done ? t.ansi2 : t.dim, 13))
            .child(div().flex_none().text_color(t.dim).child(x.key))
            .child(div().min_w(0).truncate().when(x.done, (e) => e.line_through().text_color(t.muted)).child(x.summary)))))),
      p && k.section("Development", prs.length ? v_flex().gap(4).children(prs.map((x) => h_flex().id(`pr-${x.number}`).gap(6).items_center().text_size(fs.meta).min_w(0)
          .cursor_pointer().hover((s) => s.text_color(t.accent)).on_click(() => openUrl(x.url))
          .child(icon(prIcon(x.state), kindColor(prIcon(x.state), t), 13))
          .child(div().flex_none().text_color(t.dim).child(`#${x.number}`))
          .child(div().flex_1().min_w(0).truncate().child(x.title))
          .when(Boolean(x.checks && (x.checks.fail || x.checks.pending || x.checks.pass)), (e) => {
            const c = x.checks, st = c.fail ? "x" : c.pending ? "pending" : "check";
            return e.child(h_flex().flex_none().gap(2).items_center().text_color(kindColor(st, t)).child(icon(st, kindColor(st, t), 11)).child(String(c.fail || c.pending || c.pass)));
          })))
        : div().text_size(fs.meta).text_color(t.dim).child(gh ? "No pull request mentions this issue." : this.github ? `No pull request names ${i.key}.` : "Link a GitHub repository to see pull requests.")),
    ];
    const keys = [...(this.only || split() ? [[["↑", "↓"], "previous / next"]] : []), ...(lead ? [[["⌘", "↵"], "go to agent"]] : this.repo && p ? [[["⌘", "↵"], "Start agent"]] : []),
      [["O"], `open in ${home(i)}`], [["C"], "copy key"], [["R"], "refresh"], [["Esc"], this.only ? "close" : "back"]];
    const sel = this.docSelection?.key === i.key ? this.docSelection : null;
    const sendSel = (text, cx) => {
      const f = focused(), all = panes(), active = spaces().find((s) => s.active), tabs = new Set((active?.tabs ?? []).map((tb) => tb.id));
      const term = f?.terminal ?? all.find((pn) => pn.terminal && pn.focused)?.terminal ?? all.find((pn) => pn.terminal && tabs.has(pn.tab))?.terminal ?? null;
      if (!term) { notify({ title: "Issues", body: "No active terminal found.", level: "warning", timeout: 3000 }); return; }
      cx.spawn(async () => {
        try {
          const r = await hc(["send", term, text]);
          if (r.code !== 0) throw new Error(r.stderr || "hc send failed");
          notify({ title: "Issues", body: `Sent selection to ${term}`, level: "success", timeout: 2500 });
        } catch (e) { notify({ title: "Issues", body: String(e?.message ?? e), level: "error", timeout: 5000 }); }
      });
    };
    const selBar = sel ? h_flex().id("issue-selbar").px(10).py(6).gap(6).items_center().rounded(8).bg(t.raised).border_1().border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(fs.meta).text_color(t.muted).child(sel.text.replace(/\s+/g, " ").trim()))
      .child(div().id("issue-sel-copy").px(8).py(2).rounded(5).cursor_pointer().text_size(fs.meta).bg(t.background).border_1().border_color(t.border)
        .text_color(t.foreground).hover((s) => s.bg(t.hover))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.write_to_clipboard(sel.markdown); notify({ title: "Issues", body: "Copied Markdown", level: "info", timeout: 2500 }); })
        .child("Copy Markdown"))
      .child(div().id("issue-sel-send").px(8).py(2).rounded(5).cursor_pointer().text_size(fs.meta).bg(t.accent).text_color(t.accent_foreground)
        .hover((s) => s.opacity(0.9))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => sendSel(sel.markdown, cx))
        .child("Send to terminal")) : null;
    const runKey = issueRunKey(i.site, i.repo, i.key), actRun = getRun(runKey);
    const actRunning = actRun?.status === "running" || actRun?.status === "awaiting_verification";
    const actBtn = () => {
      if (!this.hasActionsFor(i) && !actRun) return null;
      const openAct = () => openActionsMenu("issues", {
        key: i.key, site: i.site, repo: i.repo ?? "", isGh: gh, issue: i,
        spaceId: this.fileSpace()?.id ?? null, repoMain: this.repo?.main ?? null, repoOn: this.repo?.on ?? null,
      });
      if (!actRunning) return k.button("issue-actions", "Actions", openAct, { icon: "zap" });
      const label = (actRun.steps?.length ?? 0) > 1 ? `Actions · ${actRun.stepIndex + 1}/${actRun.steps.length}` : "Actions…";
      return h_flex().id("issue-actions").h(30).px(12).gap(6).flex_none().items_center().rounded(8)
        .text_size(12).font_semibold().text_color(t.accent).border_1().border_color(t.accent).bg(tint(t.accent, "18"))
        .cursor_pointer().hover((s) => s.bg(tint(t.accent, "2e")))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => openAct())
        .child(svg(SPINNER).size(13).flex_none().text_color(t.accent).spin(900))
        .child(label);
    };
    const actBanner = this.actionBanner(t, i, runKey, actRun);
    const mainBody = !p ? [div().p(10).text_color(this.pageError ? t.ansi1 : t.dim).child(this.pageError ?? "Loading the description and comments…")]
      : tab === "activity" ? [
        ...(timeline.length ? timeline : [div().py(6).text_size(fs.meta).text_color(t.dim).child("No comments yet.")]),
        ...(p.md.count > COMMENTS ? [div().pl(38).text_size(fs.meta).text_color(t.dim).child(`Older comments are in ${home(i)}.`)] : []),
        // Jira only: a new comment, posted as the signed-in account.
        ...(!gh ? [this.composer(t, i)] : []),
      ]
      : tab === "files" ? [this.attachments(t, i, files)]
      : tab.startsWith("x-") ? long.filter((x) => `x-${x.ph}` === tab).map((x) => fullPanel(`extra-${i.key}-${x.ph}`, x.long, x.md))
      : [fullPanel(`desc-${i.key}`, p.md.descLong, p.md.description || "_No description._")];
    const actButton = actBtn();
    return pageLayout({
      id: "issue-detail", t, wide: (this.only ? this.pageW : this.width) >= PAGE_WIDE, nav,
      actions: [
        // Fetches this issue again: fields, comments, pull requests.
        iconButton(t, "issue-refresh", "refresh", (cx) => this.load(i, cx), { spin: Boolean(this.pageLoading), tooltip: "Refresh this issue" }),
        // Jira only: the moves of its workflow (the one write of this mod).
        ...(!gh ? [this.moveButton(t, i, f.status?.name)] : []),
        ...(actButton ? [actButton] : []),
        k.button("issue-open", `Open in ${home(i)}`, () => openUrl(browse(i))),
        ...(lead ? [
          ...(this.repo && p ? [k.button("issue-agent", "Start another", () => this.dispatch(i, p))] : []),
          k.button("issue-go", `Go to agent · ${AGENT_STATUS[lead.status]?.[0] ?? "idle"}`, () => this.go(lead.id), { primary: true, icon: "bot" }),
        ] : this.repo && p ? [k.button("issue-agent", "Start agent", () => this.dispatch(i, p), { primary: true, icon: "bot" })] : []),
      ],
      title: f.summary, key: i.key, copy: (cx) => this.copyKey(i, cx),
      // The facts that matter at a glance, as chips under the title.
      status: h_flex().gap(6).items_center().flex_wrap().child(badge)
        .when(Boolean(i.reopened), (e) => e.child(k.chip("alert", "Reopened", t.ansi3, true)))
        .child(k.chip(kind, f.issuetype?.name ?? "Issue", kindColor(kind, t)))
        .when(Boolean(prio), (e) => e.child(k.chip("flag", prio, prioColor, urgent)))
        .when(m.points != null, (e) => e.child(k.chip("points", `${points(m.points)} pts`, t.accent, true)))
        .when(Boolean(m.sprint), (e) => e.child(k.chip("sprint", m.sprint.name, sprintColor(m.sprint), m.sprint.state === "active")))
        .when(Boolean(due), (e) => e.child(k.chip("calendar", due.text, dueColor, due.late)))
        .when(Boolean(reporter), (e) => e.child(div().pl(2).text_size(fs.meta).text_color(t.dim)
          .child(`${reporter} ${gh ? "opened" : "reported"} this${created ? ` ${ago(created)} ago` : ""}`))),
      tabs: k.tabs(tab, tabList, pickTab),
      main: [...(actBanner ? [actBanner] : []), ...(p && selBar ? [selBar] : []), ...mainBody],
      side,
      footer: k.footer(keys),
    });
  }

  // The open page shows its agents' status, but redraws only on its own: a status change
  // (seen here, on the live re-render) redraws it right after this render.
  watchAgents(cx, list) {
    const sig = JSON.stringify(list ?? []);
    if (sig === this.agentSig) return;
    this.agentSig = sig;
    try { cx.timer.after(0, (cx) => cx.notify(this.pageView)); } catch { /* shown on the next page change */ }
  }

  syncActionsSummary(cx) {
    const rev = shared(ACTIONS_REV) ?? 0;
    const trustLen = shared(TRUST_ACTIONS)?.[this.repo?.main]?.text?.length ?? 0;
    const sig = `${rev}|${trustLen}|${this.repo?.main ?? ""}`;
    if (sig === this.actionsSig) return;
    this.actionsSig = sig;
    const repo = this.repo;
    cx.spawn(async (cx) => {
      const [personal, repoCfg] = await Promise.all([loadPersonalConfig(), loadRepoConfig(repo)]);
      const merged = mergeConfigs(personal, repoCfg);
      this.actionsSummary = {
        actions: merged.actions,
        sequences: merged.sequences,
        repoUntrusted: Boolean(repoCfg?.exists && !repoCfg.trusted),
      };
      cx.notify();
      if (this.open) cx.notify(this.pageView);
    });
  }

  hasActionsFor(issue) {
    if (!issue) return false;
    if (this.actionsSummary?.repoUntrusted) return true;
    if (getRun(issueRunKey(issue.site, issue.repo, issue.key))) return true;
    const isGh = isGithub(issue);
    return (this.actionsSummary?.actions ?? []).some((a) => matchesCheapGuards(a, issue, isGh));
  }

  watchActionRuns(cx) {
    const sig = this.open ? JSON.stringify(getRun(issueRunKey(this.open.site, this.open.repo, this.open.key)) ?? null) : "";
    if (sig === this.runSig) return;
    this.runSig = sig;
    try { cx.timer.after(0, (cx) => cx.notify(this.pageView)); } catch { /* shown on next change */ }
  }

  actionBanner(t, i, runKey, r) {
    if (!r) return null;
    if (r.status === "ok") return null;
    const step = r.steps?.[r.stepIndex];
    const stepInfo = (r.steps?.length ?? 0) > 1 ? ` (${r.stepIndex + 1}/${r.steps.length})` : "";
    if (r.status === "running" || r.status === "awaiting_verification") {
      return h_flex().id(`act-banner-${i.key}`).gap(8).items_center().px(12).py(8).rounded(8)
        .border_1().border_color(tint(t.accent, "66")).bg(tint(t.accent, "12"))
        .child(svg(SPINNER).size(14).flex_none().text_color(t.accent).spin(900))
        .child(div().flex_1().min_w(0).text_size(fs.meta).font_semibold()
          .child(r.status === "awaiting_verification" ? `Verifying ${step?.name ?? r.label}${stepInfo}…` : `Running ${step?.name ?? r.label}${stepInfo} in background…`))
        .when(Boolean(r.outputPath), (e) => e.child(button(t, "banner-log", "Log", () => openActionLogDialog("issues", {
          runKey, spaceId: this.fileSpace()?.id ?? null, repoMain: this.repo?.main ?? null, repoOn: this.repo?.on ?? null,
        }), { small: true })))
        .when(r.status === "running", (e) => e.child(button(t, "banner-cancel", "Cancel", (cx) => {
          cx.spawn(async (cx) => { await cancelActionRun(runKey); cx.notify(this.pageView); });
        }, { small: true })));
    }
    const col = r.status === "needs_input" ? t.ansi3 : t.ansi1;
    const heading = r.status === "needs_input" ? `${step?.name ?? r.label}: needs input`
      : r.status === "timed_out" ? `${step?.name ?? r.label}: timed out`
      : `${step?.name ?? r.label}: failed`;
    return v_flex().id(`act-banner-${i.key}`).gap(6).px(12).py(9).rounded(8)
      .border_1().border_color(tint(col, "66")).bg(tint(col, "12"))
      .child(h_flex().gap(6).items_center()
        .child(icon("alert", col, 14))
        .child(div().flex_1().min_w(0).font_semibold().text_size(fs.meta).text_color(col).child(heading))
        .child(button(t, "banner-dismiss", "Dismiss", (cx) => { dismissRun(runKey); cx.notify(this.pageView); }, { kind: "link", small: true })))
      .when(Boolean(r.reason), (e) => e.child(div().text_size(fs.meta).text_color(t.foreground).child(r.reason)))
      .child(h_flex().gap(6).flex_wrap()
        .when(Boolean(r.outputPath), (e) => e.child(button(t, "banner-log", "View log", () => openActionLogDialog("issues", {
          runKey, spaceId: this.fileSpace()?.id ?? null, repoMain: this.repo?.main ?? null, repoOn: this.repo?.on ?? null,
        }), { small: true })))
        .child(button(t, "banner-retry-int", "Run interactively", (cx) => {
          cx.spawn(async (cx) => {
            try { await retryCurrentStepInteractively(runKey, { space: this.fileSpace(), repo: this.repo }); }
            catch (e) { notify({ title: "Interactive retry failed", body: String(e?.message ?? e), level: "error" }); }
            cx.notify(this.pageView);
          });
        }, { kind: "primary", small: true }))
        .child(button(t, "banner-switch-int", "Switch to interactive", (cx) => {
          cx.spawn(async (cx) => {
            try {
              if (step) await setActionModeOrOverride({ id: step.actionId, _source: step.source ?? "personal" }, { mode: "interactive" });
              await retryCurrentStepInteractively(runKey, { space: this.fileSpace(), repo: this.repo });
            } catch (e) { notify({ title: "Switch failed", body: String(e?.message ?? e), level: "error" }); }
            cx.notify(this.pageView);
          });
        }, { small: true })));
  }

  // After a move (shared CHANGED, set by the Move menu): that issue's pages are fetched again, an open
  // one at once, and the list (not a page dialog) refreshes.
  followChanges(cx) {
    const ch = shared(CHANGED);
    if (!this.pages || !ch?.at || ch.at === this.seenChange) return;
    this.seenChange = ch.at;
    try {
      cx.timer.after(0, (cx) => {
        for (const k of [...this.pages.keys()]) if (k.split("|")[2] === ch.key) this.pages.delete(k);
        if (this.open?.key === ch.key) this.load(this.open, cx);
        if (!this.only) this.refresh(cx);
      });
    } catch { /* the 2-minute refresh catches it */ }
  }

  // The comment box of a Jira page: a text area and Comment (Ctrl+Enter). Kept per copy.
  makeCommentBox() {
    this.commentBox = TextareaState.new({ placeholder: "Add a comment…", value: "", rows: 4 });
    this.commenting = false; this.commentError = ""; this.typing = false;
    // The downloads of the Attachments tab: Map("<KEY>:<id>" -> { state, note }), the folder of each issue, one batch at a time.
    this.dl = new Map(); this.dlDirs = new Map(); this.dlBusy = false;
    // While the box has the keyboard, the page's keys (O, C, ↑ ↓) leave the keys to it.
    this.commentBox.on("focus", () => { this.typing = true; });
    this.commentBox.on("blur", () => { this.typing = false; });
    // "@" and a name at the end of the text: a list of Jira people to mention.
    this.atUser = null; this.named = new Map(); this.atSeq = 0; this.reply = null;
    // The story points editor of the Details card: Enter saves, Esc cancels.
    this.pointsEdit = null; this.pointsError = ""; this.savingPoints = false; this.assigning = false;
    this.pointsBox = InputState.new({ placeholder: "Points" });
    this.pointsBox.on("focus", () => { this.typing = true; });
    this.pointsBox.on("blur", () => { this.typing = false; });
    this.pointsBox.on("submit", (_e, cx) => { if (this.open) this.savePoints(this.open, cx); });
    this.commentBox.on("change", (_e, cx) => this.followMention(cx));
  }

  // Reply to a comment: the next comment goes into the thread of that comment (Jira's parentId,
  // the first comment of the thread). The box gets the keyboard.
  replyTo(x, cx) {
    this.reply = { id: x.root ?? x.id, who: x.who ?? "", text: x.gist ?? "" };
    this.atUser = null; this.atSeq++;
    const refocus = () => { try { this.commentBox.focus(); } catch { /* not shown */ } };
    refocus();
    try { cx.timer.after(40, refocus); } catch { /* the first focus stays */ }
    cx.notify(this.pageView);
  }

  // The "@name" that ends the text opens the list of people; each change searches again after 250 ms.
  followMention(cx) {
    const i = this.open;
    if (!i || isGithub(i)) return;
    const text = this.commentBox.value();
    const m = /(^|\s)@([^\s@]{0,30})$/u.exec(text);
    if (!m) { if (this.atUser) { this.atUser = null; this.atSeq++; cx.notify(this.pageView); } return; }
    const q = m[2];
    if (this.atUser?.q === q) return;
    const seq = ++this.atSeq;
    // While the search runs, the list keeps only the names that still match.
    const lq = q.toLowerCase();
    const kept = this.atUser?.users?.filter((u) => u.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(lq))) ?? [];
    this.atUser = { q, start: m.index + m[1].length, end: text.length, users: kept.length ? kept : null, error: "", at: 0 };
    cx.notify(this.pageView);
    cx.spawn(async (cx) => {
      await cx.sleep(250);
      if (seq !== this.atSeq) return;
      let users = [], error = "";
      try { users = await mentionable(i.site, i.key, q); } catch (e) { error = String(e?.message ?? e).slice(0, 200); }
      if (seq !== this.atSeq || !this.atUser) return;
      this.atUser.users = users; this.atUser.error = error; this.atUser.at = 0; cx.notify(this.pageView);
    });
  }
  // Puts "@Name " in the place of the typed "@name"; Comment sends it as a Jira mention.
  pickMention(u, cx) {
    const m = this.atUser;
    if (!m) return;
    const text = this.commentBox.value();
    this.atUser = null; this.atSeq++;
    this.named.set(u.name, u.id);
    this.commentBox.set_value(`${text.slice(0, m.start)}@${u.name} ${text.slice(m.end)}`);
    // A click on a row takes the keyboard from the box: give it back after the click.
    const refocus = () => { try { this.commentBox.focus(); } catch { /* not shown */ } };
    refocus();
    try { cx.timer.after(40, refocus); } catch { /* the first focus stays */ }
    cx.notify(this.pageView);
  }
  // The text with each picked "@Name" as "\0<index>\0", and the people of those indexes.
  withMentions(text) {
    const people = [];
    const names = [...this.named.keys()].sort((a, b) => b.length - a.length);
    if (!names.length) return { text, people };
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`@(${names.map(esc).join("|")})(?![\\p{L}\\p{N}_])`, "gu");
    const out = text.replace(re, (_all, name) => {
      let n = people.findIndex((p) => p.name === name);
      if (n < 0) n = people.push({ id: this.named.get(name), name }) - 1;
      return `\0${n}\0`;
    });
    return { text: out, people };
  }
  mentionList(t) {
    const m = this.atUser, users = m.users ?? [];
    const box = v_flex().id("mention-list").gap(1).p(4).rounded(8).border_1().border_color(t.border).bg(t.background).text_size(fs.meta);
    if (!users.length) return box.child(div().px(6).py(3).text_color(m.error ? t.ansi1 : t.dim)
      .child(m.error ? `The search failed: ${m.error}` : m.users ? `No one matches @${m.q}.` : "Searching people…"));
    return box.children(users.map((u, n) => h_flex().id(`mention-${n}`).gap(6).items_center().px(6).py(3).rounded(6).min_w(0)
      .when(n === m.at, (e) => e.bg(t.hover))
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.pickMention(u, cx))
      .child(avatar(u.name, t, 18))
      .child(div().min_w(0).truncate().child(u.name))))
      .child(div().px(6).pt(2).text_size(fs.tiny).text_color(t.dim).child("↑ ↓ pick · ↵ or Tab mention"));
  }
  composer(t, i) {
    const send = (cx) => this.sendComment(i, cx);
    return v_flex().id(`compose-${i.key}`).gap(6).pl(38)
      // The list's press handler must not take the keyboard from the box. Only Ctrl+Enter stops here:
      // a stopped key never reaches the box as text (this.typing keeps the page's keys out).
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_key_down((e, cx) => {
        const md = e.modifiers ?? {}, list = this.atUser?.users ?? [];
        // The list of people takes ↑ ↓, Enter, Tab and Esc while it shows names.
        if (list.length && !md.control && !md.platform && !md.alt) {
          const m = this.atUser;
          if (e.key === "down" || e.key === "up") { m.at = (m.at + (e.key === "down" ? 1 : list.length - 1)) % list.length; cx.notify(this.pageView); cx.stop_propagation(); return; }
          if (e.key === "enter" || e.key === "tab") { this.pickMention(list[m.at], cx); cx.stop_propagation(); return; }
          if (e.key === "escape") { this.atUser = null; this.atSeq++; cx.notify(this.pageView); cx.stop_propagation(); return; }
        }
        if (e.key === "enter" && (md.control || md.platform)) { send(cx); cx.stop_propagation(); }
      })
      .when(Boolean(this.reply), (e) => e.child(h_flex().gap(6).items_center().min_w(0).px(8).py(4).rounded(6).bg(tint(t.accent, "14")).text_size(fs.meta)
        .child(div().flex_none().text_color(t.accent).child(`Reply to ${this.reply.who || "comment"}`))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(this.reply.text ? `“${this.reply.text}”` : ""))
        .child(iconButton(t, "reply-cancel", "x", (cx) => { this.reply = null; cx.notify(this.pageView); }, { size: 20, tooltip: "Cancel the reply" }))))
      .child(div().h(96).px(8).py(5).rounded(8).border_1().border_color(t.input).bg(t.background).text_size(fs.meta).child(Textarea.new(this.commentBox)))
      .when(Boolean(this.atUser), (e) => e.child(this.mentionList(t)))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(fs.tiny).text_color(this.commentError ? t.ansi1 : t.dim)
          .child(this.commentError || "Posted to Jira as you. Type @ to mention a person. A blank line starts a new paragraph."))
        .child(button(t, "comment-send", this.commenting ? "Posting…" : this.reply ? "Reply" : "Comment", send, { kind: "primary", disabled: this.commenting })));
  }
  // The space whose folder gets the files: the shown one (a page dialog closes on a space switch).
  fileSpace() { return this.only ? activeSpace() : this.space(); }
  // Saves `list` (attachments of `i`, a part of `all`) into `.jira/<KEY>/` of the space; `extract` also extracts the archives.
  download(i, list, all, extract, cx) {
    if (this.dlBusy || !list.length) return;
    const names = fileNames(all), space = this.fileSpace();
    this.dlBusy = true;
    for (const a of list) this.dl.set(`${i.key}:${a.id}`, { state: "waiting", note: "" });
    cx.notify(this.pageView);
    cx.spawn(async (cx) => {
      try {
        const r = await saveAttachments({ site: i.site, key: i.key, space, extract, items: list.map((a) => ({ id: a.id, file: names.get(a.id) })),
          step: (id, state, note = "") => { this.dl.set(`${i.key}:${id}`, { state, note }); cx.notify(this.pageView); } });
        this.dlDirs.set(i.key, r.dir);
        const n = list.length - r.failed;
        notify(r.failed
          ? { title: `${r.failed} of ${list.length} ${list.length === 1 ? "file" : "files"} of ${i.key} failed`, body: shownPath(r.dir), level: "error" }
          : { title: `${n} ${n === 1 ? "file" : "files"} of ${i.key} saved`, body: shownPath(r.dir), level: "success", timeout: 4000 });
      } catch (e) {
        for (const a of list) this.dl.delete(`${i.key}:${a.id}`);
        notify({ title: `The files of ${i.key} were not saved`, body: String(e?.message ?? e).slice(0, 300), level: "error" });
      }
      this.dlBusy = false; cx.notify(this.pageView);
    });
  }
  // The `download` command: every attachment of the open or the highlighted issue (its page is fetched first when needed).
  downloadCursor(cx) {
    const i = this.open ?? this.issues.find((x) => x.key === this.cursor);
    if (!i || isGithub(i)) return;
    cx.spawn(async (cx) => {
      try {
        const page = this.pages.get(pageKey(i)) ?? await this.fetchPage(i);
        if (!page.attachments?.length) { notify({ title: `${i.key} has no attachments`, timeout: 2500 }); return; }
        this.download(i, page.attachments, page.attachments, false, cx);
      } catch (e) { notify({ title: `${i.key} did not load`, body: String(e?.message ?? e).slice(0, 300), level: "error" }); }
    });
  }
  // The Attachments tab: each file with Download (an archive: Extract too), and Download all on top.
  attachments(t, i, list) {
    const space = this.fileSpace(), remote = Boolean(space?.machine);
    const off = this.dlBusy || remote || !space;
    const why = remote ? "Not available for a space on another machine" : "";
    const archives = list.some((a) => isArchive(a.name));
    const total = list.reduce((n, a) => n + a.size, 0), dir = this.dlDirs.get(i.key);
    const act = (id, label, items, extract, tooltip) => button(t, id, label, (cx) => this.download(i, items, list, extract, cx), { small: true, disabled: off, tooltip: why || tooltip });
    const row = (a, n) => {
      const d = this.dl.get(`${i.key}:${a.id}`), busy = d?.state === "loading" || d?.state === "waiting";
      return h_flex().id(`file-${i.key}-${a.id}`).gap(8).items_center().min_w(0).px(12).py(7).when(n > 0, (e) => e.border_t_1().border_color(t.border))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().child(a.name))
          .child(div().truncate().text_size(fs.tiny).text_color(t.dim).child([sizeText(a.size), a.who, a.at && `${ago(a.at)} ago`].filter(Boolean).join(" · ")))
          .when(d?.state === "failed", (e) => e.child(div().text_size(fs.tiny).text_color(t.ansi1).child(d.note || "The download failed."))))
        .when(busy, (e) => e.child(h_flex().flex_none().gap(5).items_center().text_size(fs.tiny).text_color(t.accent)
          .when(d.state === "loading", (x) => x.child(svg(SPINNER).size(12).flex_none().text_color(t.accent).spin(900))).child(d.state === "loading" ? "Downloading…" : "Waiting")))
        .when(d?.state === "done", (e) => e.child(h_flex().flex_none().gap(4).items_center().text_size(fs.tiny).text_color(t.ansi2).child(icon("check", t.ansi2, 12)).child(d.note || "Saved")))
        .when(!busy, (e) => e
          .when(isArchive(a.name), (x) => x.child(act(`file-extract-${a.id}`, "Extract", [a], true, "Download this archive and extract it into a folder with its name")))
          .child(act(`file-get-${a.id}`, "Download", [a], false, "")));
    };
    return v_flex().id(`files-${i.key}`).gap(8).w_full().min_w(0)
      .child(h_flex().gap(6).items_center().flex_wrap()
        .child(div().flex_1().min_w(0).text_size(fs.meta).text_color(t.muted).child(`${list.length} ${list.length === 1 ? "file" : "files"} · ${sizeText(total)}`))
        .when(archives, (e) => e.child(act("files-all-extract", "Download all and extract", list, true, "Download every file and extract each archive into a folder with its name")))
        .child(act("files-all", "Download all", list, false, ""))
        .child(button(t, "files-open", "Open folder", (cx) => cx.spawn(async () => {
          try { await openFolder(space, i.key); }
          catch (e) { notify({ title: `The folder of ${i.key} did not open`, body: String(e?.message ?? e).slice(0, 300), level: "error", timeout: 4000 }); }
        }), { small: true, icon: "folder", disabled: remote || !space, tooltip: why || `Open .jira/${i.key}/ in the file manager` })))
      .child(v_flex().w_full().min_w(0).rounded(10).border_1().border_color(t.border).text_size(fs.meta).children(list.map(row)))
      .child(div().text_size(fs.tiny).text_color(t.dim).child(remote ? "Downloads work only for a space on this computer."
        : dir ? `Saved in ${shownPath(dir)}` : `The files go to .jira/${i.key}/ in the folder of the shown space.`));
  }

  // Assign to me (Jira): the signed-in account becomes the assignee; every copy reloads the issue.
  assignMe(i, cx) {
    if (this.assigning) return;
    this.assigning = true; cx.notify(this.pageView);
    cx.spawn(async (cx) => {
      try {
        await assignToMe(i.site, i.key);
        notify({ title: `${i.key} is assigned to you`, level: "success", timeout: 2500 });
        setShared(CHANGED, { site: i.site, key: i.key, at: Date.now() });
      } catch (e) { notify({ title: `${i.key} was not assigned`, body: String(e?.message ?? e).slice(0, 300), level: "error" }); }
      this.assigning = false; cx.notify(this.pageView);
    });
  }
  editPoints(i, now, cx) {
    this.pointsEdit = i.key; this.pointsError = "";
    this.pointsBox.set_value(now != null ? String(now) : "");
    const focus = () => { try { this.pointsBox.focus(); } catch { /* not shown */ } };
    focus();
    try { cx.timer.after(40, focus); } catch { /* the first focus stays */ }
    cx.notify(this.pageView);
  }
  cancelPoints(cx) {
    this.pointsEdit = null; this.pointsError = ""; this.typing = false;
    try { this.handle.focus(); } catch { /* not shown */ }
    cx.notify(this.pageView);
  }
  // An empty field clears the estimate; else a number of 0 or more (a comma is a decimal point too).
  savePoints(i, cx) {
    const field = this.page?.pointsField;
    if (!field || this.savingPoints || this.pointsEdit !== i.key) return;
    const raw = this.pointsBox.value().trim().replace(",", ".");
    const value = raw === "" ? null : Number(raw);
    if (value !== null && (!Number.isFinite(value) || value < 0)) { this.pointsError = "Type a number, or leave it empty."; cx.notify(this.pageView); return; }
    this.savingPoints = true; this.pointsError = ""; cx.notify(this.pageView);
    cx.spawn(async (cx) => {
      try {
        await setNumberField(i.site, i.key, field, value);
        this.pointsEdit = null; this.typing = false;
        try { this.handle.focus(); } catch { /* not shown */ }
        setShared(CHANGED, { site: i.site, key: i.key, at: Date.now() });
      } catch (e) { this.pointsError = String(e?.message ?? e).slice(0, 200); }
      this.savingPoints = false; cx.notify(this.pageView);
    });
  }
  pointsEditor(t, i) {
    return v_flex().id("points-edit").gap(4).min_w(0)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      // Esc reaches here while the field has the keyboard (the dialog does not close).
      .on_key_down((e, cx) => { if (e.key === "escape") { this.cancelPoints(cx); cx.stop_propagation(); } })
      .child(h_flex().gap(4).items_center()
        .child(div().w(72).h(26).px(6).rounded(6).border_1().border_color(this.pointsError ? t.ansi1 : t.accent).bg(t.background).flex().items_center().child(Input.new(this.pointsBox)))
        .child(iconButton(t, "points-save", "check", (cx) => this.savePoints(i, cx), { size: 24, spin: this.savingPoints, tooltip: "Save (Enter)" }))
        .child(iconButton(t, "points-cancel", "x", (cx) => this.cancelPoints(cx), { size: 24, tooltip: "Cancel (Esc)" })))
      .when(Boolean(this.pointsError), (e) => e.child(div().text_size(fs.tiny).text_color(t.ansi1).child(this.pointsError)));
  }
  sendComment(i, cx) {
    const text = this.commentBox.value().trim();
    if (!text || this.commenting) return;
    this.commenting = true; this.commentError = ""; cx.notify(this.pageView);
    cx.spawn(async (cx) => {
      try {
        const m = this.withMentions(text);
        await addComment(i.site, i.key, m.text, m.people, this.reply?.id ?? null);
        this.commentBox.set_value(""); this.named = new Map(); this.atUser = null; this.reply = null;
        notify({ title: `Comment added to ${i.key}`, level: "success", timeout: 2500 });
        // Every copy reloads the page of this issue (followChanges), this one too.
        setShared(CHANGED, { site: i.site, key: i.key, at: Date.now() });
      } catch (e) { this.commentError = String(e?.message ?? e); }
      this.commenting = false; cx.notify(this.pageView);
    });
  }

  moveButton(t, i, status) {
    // Clicks lack coordinates, and the layout's pointer can be stale inside a dialog.
    const open = () => openOverlay({
      mod: "issues", kind: "popup", width: 300, at: this.moveAt ?? "pointer",
      props: { dialog: "transition", site: i.site, key: i.key, status: status ?? "" },
    });
    return button(t, "issue-move", `Move · ${status ?? "?"}`, open, { icon: "pending" })
      .on_mouse_down("left", ({ bounds, position }, cx) => {
        cx.stop_propagation();
        this.moveAt = bounds ? { x: bounds.x, y: bounds.y + bounds.height + 4 } : position;
      });
  }

  // The Fix versions or Components menu of a Jira issue: a popup of this mod (field-menu.js).
  openField(i, field) {
    openOverlay({ mod: "issues", kind: "popup", width: 300, props: { dialog: "field", field, site: i.site, key: i.key } });
  }

  render(cx) {
    if (kitOff()) return offView();
    if (this.dialog) return this.dialog;
    if (this.stale && this.visible() && window()?.visible !== false) this.refresh(cx);
    this.followChanges(cx);
    this.followRowAction(cx);
    this.syncActionsSummary(cx);
    this.watchActionRuns(cx);
    readSizes();
    if (this.open) this.watchAgents(cx, agentSpaces(this.repo?.main).issues.get(this.open.key));
    if (this.only) {
      // A page belongs to the space it was opened in: a space switch closes it.
      const now = activeSpace()?.id ?? null;
      if (this.onlySpace === undefined) this.onlySpace = now;
      else if (now !== this.onlySpace) { try { cx.timer.after(0, () => closeOverlay(props().overlay)); } catch { /* closes on the next change */ } }
      return pageDialog("issue-dialog", this.handle, this.pageView, { mod: "issues",
        step: (by, cx) => this.step(by, cx), key: (e, cx) => this.pageKey(e, cx), typing: () => this.typing,
        width: (w, cx) => { const was = this.pageW >= PAGE_WIDE; this.pageW = w; if (was !== (w >= PAGE_WIDE)) cx.notify(this.pageView); },
      });
    }
    // Order and Page are in the Settings tab of PowerMods (kit.json): the cog keeps Link space and Prompts.
    if (props()?.settings) return settingsMenu("issues", []);
    // A space switch shows that space's list in this very render, and loads it right after.
    const space = this.space();
    if ((space?.id ?? null) !== this.spaceId) {
      this.show(space, contextKey(space));
      try { cx.timer.after(0, (cx) => { if (this.stale) this.refresh(cx); }); } catch { /* the 1.5 s check loads it */ }
    }
    const inSplit = split(), full = pageMode("issues") === "full";
    if (inSplit !== this.wasSplit) {
      this.wasSplit = inSplit;
      if (this.open) try { cx.timer.after(0, (cx) => cx.notify(this.pageView)); } catch { /* shown on the next page change */ }
    }
    // In a dialog of the dock, the title row of the dialog shows the name and the ×: this header leaves them out.
    const t = theme(), overlay = props()?.overlay, dock = inDockDialog(), wide = this.width >= WIDE;
    const { items, total, reopenedCount, keyW, tree, allCollapsed } = this.projects.length ? this.items() : { items: [], total: 0, reopenedCount: 0, keyW: 36, tree: false, allCollapsed: false };
    const toggle = (id, label, _on, flip) => button(t, id, label, (cx) => { flip(cx); cx.notify(); });
    const unlinked = !this.loading && !this.error && !this.projects.length;
    const repoUi = this.projects.length > 0 && this.projects.every((p) => !isGithub(p)) && repoFilter();
    const empty = this.signIn ? `Jira doesn't accept the sign-in for ${this.signIn}.` : this.error || (this.loading ? "Loading issues…" : unlinked ? "No issues linked to this space: link a Jira project or a GitHub repository." : repoUi && this.repoMiss ? (this.repoMiss.length ? `No Jira component matches ${this.repoMiss.join(", ")}. Set the components of this repository (cog → Repository components…), or press Reload there if the component is new.` : "This space has no git repository, so there is no component to look for.") : repoUi && !this.issues.length && this.repoNames.length ? `No open issues for the Jira component ${this.repoNames.join(", ")}.` : this.issues.length ? (this.filter === "mentioned" && this.mentionsLoading ? "Loading…" : this.reopened ? "No reopened issues match the current filters." : "Nothing matches.") : this.sprint === "current" ? "No open issues in an open sprint." : this.sprint === "next" ? "No open issues in a future sprint." : "No open issues.");
    const source = this.projects.map((p) => (isGithub(p) ? `GitHub ${p.repo}` : p.key)).join(", ")
      + (this.from === "guess" ? " (guessed)" : this.from === "file" ? " (.herdr/jira.toml)" : this.from === "default" ? " (default)" : "");
    const heading = (g) => h_flex().h(fs.head).flex_none().px(10).gap(6).items_end().text_size(fs.meta).text_color(t.dim)
      .child(div().font_semibold().child(g.label)).child(div().child(g.count));
    const s = { t, keyW, activeBg: t.accent + "30", two: this.width < ROOMY, keys: this.keys, cursor: this.cursor, tree, agents: agentSpaces(this.repo?.main).issues, actionRuns: allRuns() };
    const issue = (key) => this.issues.find((x) => x.key === key);
    // A plain list, built once per render. A virtual list calls its row builder for every
    // frame drawn (hovering included), which made hovering lag; this one runs no script
    // between renders. SHOWN caps what a render builds.
    const showTop = items.length > 0 && (this.listScroll?.offset?.()?.y ?? 0) > 240;
    const list = v_flex().flex_1().min_w(0).min_h(0).relative()
      .when(items.length > 0, (e) => e.child(v_flex().id("issue-list").w_full().flex_1().min_h(0).px(6).pb(6).overflow_y_scrollbar().track_scroll(this.listScroll)
        .on_scroll_wheel((_e, cx) => this.scheduleScrollCheck(cx))
        .children(items.map((i) => (i.group ? heading(i.group) : this.row(i, s).id(i.key)
          .on_click((_e, cx) => { const x = issue(i.data.key); if (x) { this.handle.focus(); this.pick(x, cx); } })
          // Right-click: Move, Open, Start agent, Copy key (row-menu.js).
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.rowMenu(i.data.key); })
          .on_hover((on, cx) => {
            if (!on) { if (this.hovered === i.data.key) this.hovered = null; return; }
            this.hovered = i.data.key; const x = issue(i.data.key); if (x) this.prefetch(x, cx);
          }))))))
      .when(showTop, (e) => e.child(
        h_flex().id("issues-scroll-top").absolute().right(14).bottom(10).h(24).px(8).gap(4).items_center().rounded(12)
          .bg(t.raised).border_1().border_color(t.border).text_size(11).text_color(t.muted).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground).border_color(t.accent))
          .tooltip("Back to top")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.keys = false; this.listScroll.scroll_to_item(0); this.scheduleScrollCheck(cx); cx.notify(); })
          .child("↑ Top")))
      .when(total > SHOWN, (e) => e.child(div().px(10).py(4).text_size(fs.meta).text_color(t.dim).child(`Showing ${SHOWN} of ${total}: search to narrow`)))
      .when(this.capped && items.length > 0, (e) => e.child(div().px(10).py(4).text_size(fs.meta).text_color(t.dim).child(order() === "backlog" ? "Showing the first 500 issues of the backlog" : "Showing the 500 most recently updated issues")))
      .when(!items.length, (e) => e.child(v_flex().p(12).gap(8).items_start()
        .child(div().text_color(this.error ? t.ansi1 : t.dim).child(empty))
        .when(unlinked, (e) => e.child(toggle("link-empty", "Link this space", false, () => openLinkDialog("issues"))))
        .when(Boolean(this.signIn), (e) => e
          .child(div().text_size(fs.meta).text_color(t.muted).child(`Connect in Link space (email and a classic API token, stored in ${STORE[platform()]}), or set JIRA_EMAIL and JIRA_API_TOKEN, then Refresh.`))
          .child(h_flex().gap(6)
            .child(toggle("token-page", "API tokens ↗", false, () => openUrl(TOKEN_PAGE)))
            .child(toggle("sign-in-help", "Link space", false, () => openLinkDialog("issues")))))));
    const watching = this.projects.length > 0 && this.projects.every((p) => !isGithub(p));
    const reopenedChip = h_flex().id("reopened").h(26).px(10).gap(5).flex_none().items_center().rounded(13).text_size(12).cursor_pointer().border_1()
      .border_color(this.reopened ? t.ansi3 : reopenedCount > 0 ? tint(t.ansi3, "66") : t.border)
      .bg(this.reopened ? tint(t.ansi3, "26") : t.background)
      .text_color(this.reopened ? t.ansi3 : reopenedCount > 0 ? t.foreground : t.muted)
      .when(this.reopened, (e) => e.font_semibold())
      .hover((s) => s.bg(this.reopened ? tint(t.ansi3, "38") : t.hover))
      .tooltip("Show only reopened Jira issues (works with All, Assigned, Created, Watching, Recent, Sprint and Repo). Configure extra statuses in PowerMods → Settings → Issues.")
      .on_click((_e, cx) => this.pickReopened(cx))
      .child("Reopened")
      .when(reopenedCount > 0, (e) => e.child(div().px(5).rounded(8).bg(tint(t.ansi3, this.reopened ? "33" : "22")).text_size(fs.tiny).font_semibold().text_color(t.ansi3).child(String(reopenedCount))));
    // A wrapped row: the sprint chips go under the filters in a narrow panel. GitHub has no sprints.
    const filters = h_flex().w_full().flex_wrap().gap(6).items_center().child(segmented("filter", [["assigned", "Assigned"], ["created", "Created"], ["mentioned", watching ? "Watching" : "Mentioned"], ["recent", "Recent"]], this.filter, (id, cx) => {
      this.filter = id;
      if (this.filter === "mentioned" && !this.mentions && !this.mentionsLoading) this.loadMentions(cx);
    }, t))
      .when(watching, (e) => e
        .child(chip(t, "sprint-current", "Sprint", this.sprint === "current", (cx) => this.pickSprint("current", cx)))
        .child(chip(t, "sprint-next", "Next sprint", this.sprint === "next", (cx) => this.pickSprint("next", cx)))
        .child(chip(t, "repo", "Repo", repoFilter(), (cx) => this.pickRepo(cx))
          .tooltip(repoFilter() && this.repoNames.length ? `Jira components: ${this.repoNames.join(", ")}` : "Only the issues of this repository: its Jira component (the folder name, or the components line of .herdr/jira.toml)"))
        .child(reopenedChip))
      .when(tree, (e) => e.child(iconButton(t, "tree-fold", allCollapsed ? "chevrons-up-down" : "chevrons-down-up",
        (cx) => this.foldAll(!allCollapsed, cx), { tooltip: allCollapsed ? "Expand all" : "Collapse all" })));
    // Refresh (a spinner while loading), the cog and × in a window: the icon buttons of the kit.
    const search = div().min_w(0).px(8).py(3).rounded(6).border_1().border_color(t.input).text_size(fs.meta)
      .on_mouse_down("left", (_e, cx) => { try { this.search.focus(); } catch { /* best effort */ } cx.stop_propagation(); })
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (this.search.value()) { this.search.set_value(""); this.query = ""; cx.notify(); cx.stop_propagation(); }
        else if (!overlay) { this.search.blur(); cx.stop_propagation(); }
      })
      .child(Input.new(this.search));
    const close = iconButton(t, "close", "x", () => closeOverlay(overlay), { tooltip: "Close" });
    return v_flex().id("issues").relative().overflow_hidden().size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(fs.body)
      .on_size_change((size, cx) => { this.resized(Math.round(size.width), cx); })
      .track_focus(this.handle)
      .on_mouse_down("left", () => { try { this.handle.focus(); } catch { /* best effort */ } })
      .on_key_down((e, cx) => {
        // The comment box has the keyboard: only Esc is the list's.
        if (this.typing && e.key !== "escape") return;
        // Leave editing and navigation keys to the search field while it has focus.
        if (this.searching && e.key !== "escape") return;
        // In a split Up and Down step through the issues, the page following along.
        if (this.open && inSplit && (e.key === "down" || e.key === "up")) { this.move(e.key === "down" ? 1 : -1, cx); const i = this.issues.find((x) => x.key === this.cursor); if (i) this.load(i, cx); }
        else if (this.open) { if (e.key === "escape") this.back(cx); else if (!this.pageKey(e, cx)) return; }
        else if (e.key === "down") this.move(1, cx);
        else if (e.key === "up") this.move(-1, cx);
        else if (!this.searching && (e.key === "left" || e.key === "right")) { if (!this.treeKey(e.key, cx)) return; }
        else if (e.key === "enter") this.enter(cx);
        else if (e.key === "escape" && overlay) closeOverlay(overlay);
        else return;
        cx.stop_propagation();
      })
      .on_mouse_down("back", (_e, cx) => {
        if (!this.open) return;
        this.back(cx);
        cx.stop_propagation();
      })
      .on_mouse_down("forward", (_e, cx) => {
        if (this.open || !this.forwardIssue) return;
        const i = this.forwardIssue;
        this.forwardIssue = null;
        this.open = i;
        this.load(i, cx);
        cx.notify(this.pageView);
        cx.notify();
        cx.stop_propagation();
      })
      .when(Boolean(this.open) && full, (e) => e.child(this.pageView))
      .when(!this.open || !full, (e) => e.child(this.paged(inSplit, t, v_flex().flex_1().min_h(0).w_full()
      .child(v_flex().flex_none().px(12).py(8).gap(6).border_b(1).border_color(t.border)
        // A press here must not drag the window, but the list keeps the keyboard, so Esc still works
        // (the search field stops its own press and keeps it).
        .on_mouse_down("left", (_e, cx) => { try { this.handle.focus(); } catch { /* best effort */ } cx.stop_propagation(); })
        .child(h_flex().gap(8).items_center()
          .when(!dock, (e) => e.child(div().flex_none().font_semibold().child("Issues")))
          .when(Boolean(this.repo?.on), (e) => e.child(machineChip(t, this.repo.on)))
          .child(div().flex_1().min_w(0).text_size(fs.meta).text_color(t.dim).truncate().child(this.loading && this.issues.length ? `${source} · Refreshing…` : source))
          .when(wide, (e) => e.child(search.w(220)))
          .child(iconButton(t, "refresh", "refresh", (cx) => this.refresh(cx), { spin: this.loading, tooltip: "Refresh" }))
          .child(iconButton(t, "settings", "settings", () => openSettings("issues"), { tooltip: "Link space and prompts" }))
          .when(Boolean(overlay) && !dock, (e) => e.child(close)))
        .when(!wide, (e) => e.child(search.w_full()))
        .child(filters))
      .when(Boolean(this.error && this.issues.length), (e) => e.child(div().px(14).py(4).text_size(fs.meta).text_color(t.ansi1).child(this.error)))
      .child(v_flex().flex_1().min_h(0).child(list))
      .child(kit(t).footer([[["↑", "↓"], "move"], ...(tree ? [[["←", "→"], "fold"]] : []), [["↵"], "open"], ...(overlay ? [[["Esc"], "close"]] : [])])))));
  }

  // A new width counts once it has held for 200 ms: a panel that opens or a divider that
  // moves reports every width on the way, and each switch between the narrow and the wide
  // layout made the list jump.
  resized(w, cx) {
    this.nextWidth = w;
    if (this.settling) return;
    this.settling = true;
    const apply = (cx) => { this.settling = false; if (this.nextWidth !== this.width) { this.width = this.nextWidth; keepWidth(this.width); cx.notify(); if (this.open) cx.notify(this.pageView); } };
    try { cx.timer.after(200, apply); } catch { apply(cx); }
  }

  // Split: the list on top and the open issue's page under it, in Herdr's own split.
  paged(inSplit, t, list) {
    return inSplit ? splitView("issue-page", list, this.pageView, Boolean(this.open), (cx) => this.back(cx)) : list;
  }


}
