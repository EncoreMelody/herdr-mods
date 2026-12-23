// skill-bundles: the agent skills of the focused project, as links to the Clone of a skill
// Catalog (a repository with bundles.yaml). The Clone is the only place with the skill files
// and with version control: a project has one link for each skill in each agent folder. The
// mod reads the project's Manifest (skills.yaml) and runs link-skills.mjs, which finds the
// state of each skill and makes or removes the links. See docs/adr/0002.
// The words are the ones of CONTEXT.md.
//
// Roles (props.part):
//   (none)    the panel: a Dock panel (dock/panels.json) or a pane.
//   "status"  the status bar item. A click opens the panel in a dialog.
//   "dialog"  the panel in a dialog (the status item and the command skill-bundles.open).
//
// Every copy reads on its own (a node run of link-skills.mjs takes about 0.2 s). The fetch of
// the Catalog and the running action are shared() keys, so that 2 copies do not do them twice.
// A read writes nothing in a project: only a click makes, changes or removes a link.
//
// A project in a space on another machine (`hc machine ls`) has its links, its Clone and its
// Source clones on that machine. The settings come from the Herdr app there (shared.json),
// and a setting that it does not have comes from this computer. this.on is that machine.

import { View, div } from "gpui-kit";
import { InputState } from "gpui-base";
import { theme, props, shared, setShared, focused, spaces, panes, notify, run,openOverlay, nextCommand, settings, closeOverlay, knownAgents, window } from "herdr";
import * as C from "./catalog.js";
import { writeFileOn } from "./remote.js";
import { formatManifest, sameRepo, withSource, withSkills, withoutSource, orderBundles } from "./manifest.js";
import { groupRows, countRows, pending, toLink, toRemove, projectBudget, filterProjectRows, filterCatalogItems } from "./status.js";
import { STR, fill } from "./text.js";
import { panelView, statusView } from "./view.js";
import { agentStart } from "./core.js";

// The mods-hub can turn this mod off (shared "herdr-mods.disabled", a list of mod names). Then the mod draws
// nothing, closes its dialog and skips its timed work. The bars hide its blocks and buttons.
const kitOff = () => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes("skill-bundles"); };
const gitClientOff = () => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes("git-client"); };
const offView = () => { const o = props()?.overlay; if (o) closeOverlay(o); return div(); };

const MOD = "skill-bundles";
const KEY = {
  lang: "herdr-mods.lang", // the kit language, set in mods-hub
  catalog: "skill-bundles.catalog", // "owner/name" of the Catalog
  clone: "skill-bundles.clone", // optional: the person's own clone of the default Catalog
  clones: "skill-bundles.clones", // [{ name: "owner/name", folder }]: the person's own clones, by Catalog
  // { "<machine>|<root>": "owner/name" }: the Catalog chosen for a project that has no skills.yaml yet
  choice: "skill-bundles.choice",
  channels: "skill-bundles.channels", // { "<owner/name in lower case>": "<branch>" }: chosen release channel branch per Catalog
  gitUrl: "skill-bundles.gitUrl", // optional: the URL for `git clone` (default: GitHub SSH)
  minutes: "skill-bundles.fetchMinutes", // minutes between 2 fetches of the Catalog
  fetched: "skill-bundles.fetchedAt", // { "<clone dir>" | "<machine>|<clone dir>": time of the last fetch }
  job: "skill-bundles.job", // { project, label, at } while an action runs, else null
  changed: "skill-bundles.changed", // { project, at }: an action ended; copies read again
  offerUpdate: "skill-bundles.offerUpdate", // false: no toast that offers to make and remove links
  offered: "skill-bundles.offered", // { "<machine>|<root>": signature }: the offers already shown
  offerNow: "skill-bundles.offerNow", // the last offer: { root, machine, name, link, remove, at }
  // The clones of the repositories that are not the Catalog: { "<machine>|<repo in lower case>": { at, dir, behind, error } }
  sources: "skill-bundles.sources",
  listWidth: "skill-bundles.listWidth",
};
const DEFAULT_MINUTES = 15;
const CHECK_MS = 60 * 1000; // the timer: read the project again, and fetch when due
// The copy that runs a job renews its time on the CHECK_MS timer. A job that is not renewed
// for this long is from a copy that stopped (a reload of the mod in the middle of it).
const JOB_STALE_MS = 150 * 1000;

const lastCwd = new Map(); // machine ("" for this computer) → the last folder of a terminal there

/** Where the focused work is: { cwd, machine }. As in ci-dash: the pane, the tab, the space. */
function location() {
  const f = focused();
  const space = spaces().find((s) => s.id === f?.space) || spaces().find((s) => s.active);
  const all = panes();
  const pane = f?.pane ? all.find((p) => p.pane === f.pane) : null;
  const inTab = all.find((p) => p.tab === f?.tab && p.cwd)?.cwd;
  const tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  const inSpace = all.find((p) => tabs.has(p.tab) && p.cwd)?.cwd;
  const machine = space?.machine ?? null;
  const cwd = pane?.cwd || f?.cwd || inTab || inSpace || lastCwd.get(machine ?? "") || space?.folder || null;
  if (pane?.cwd || f?.cwd || inTab || inSpace) lastCwd.set(machine ?? "", cwd);
  return { cwd, machine };
}

/** True when 2 Catalog names ("owner/name") are the same. Null and "" are the same: no Catalog. */
const sameSlug = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
const samePath = (a, b) => String(a ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() === String(b ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
const projectKey = (machine, root) => `${machine ?? ""}|${root}`;

const baseName = (p) => String(p ?? "").replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const errorText = (e) => String(e?.message ?? e);

// One clone at a time for each folder, when 2 copies start together.
const cloning = new Map();
function cloneOnce(slug, dir, gitUrl, on = null) {
  const key = `${on ?? ""}|${dir}`;
  if (!cloning.has(key)) cloning.set(key, C.ensureClone(slug, dir, gitUrl, on).finally(() => cloning.delete(key)));
  return cloning.get(key);
}

// One clone or fetch at a time for each repository that is not the Catalog, in all copies of this window.
const sourcing = new Map();
const repoId = (repo) => String(repo ?? "").split("#")[0].toLowerCase();
/** The key of the clone of a repository on a machine, for KEY.sources and `sourcing`. */
const sourceId = (on, repo) => `${on ?? ""}|${repoId(repo)}`;

export default class SkillBundles extends View {
  init(given, cx) {
    // Read props once: props() in a later callback can answer for another copy.
    this.props = (given && Object.keys(given).length ? given : props()) || {};
    this.part = this.props.part ?? "panel";
    this.cat = { state: "loading" }; // see loadCatalog
    this.on = null; // the machine of this.cat and this.place (null: this computer)
    this.want = null; // the Catalog of the focused project ("owner/name"), when it is not the default one
    this.defaultSlug = null; // the default Catalog of the machine this.on (the setting)
    this.place = null; // the folders of the mod on that machine (C.place)
    this.proj = { state: "loading" }; // see loadProject

    // Navigation & responsive master-detail layout
    this.panelW = 1160;
    this.splitId = `sb-split-${Math.random().toString(36).slice(2)}`;
    this.tab = "project"; // "project" | "catalog"
    this.userChoseTab = false;
    this.subMode = null; // null | "bundles" | "manageBundles"
    this.channelOpen = false;
    this.bundleFilterOpen = null; // null | "project" | "catalog"
    this.showOtherBranches = false;
    this.fetchingChannels = false;

    // Filters & sorting
    this.pf = { state: "all", bundle: "all", attrs: new Set(), sort: "grouped" };
    this.cf = { source: "all", proj: "all", bundle: "all", attrs: new Set(), sort: "name" };

    // Catalog index (Catalog clone + all cached Source clones)
    this.catalogIndex = { state: "idle", items: [], sources: [], orphans: [], error: null };
    this.addingRepo = false;
    this.repoBusy = false;
    this.repoError = null;

    // Selection & Inspector
    this.selected = null; // { key, name, dir, repo, sourceKind }
    this.detailOpen = false; // used on narrow width (< 760px)
    this.detailTab = "overview"; // "overview" | "skillmd" | "files"
    this.mdSource = false;
    this.inspectCache = new Map(); // "<on>|<dir>" -> { state: "loading" | "ready" | "error", data, error }
    this.filePreview = null; // { dir, rel, state: "loading" | "ready" | "error", text, binary, truncated, bytes, ext, error }

    // Inline curation for the selected Catalog skill
    this.curatingSkill = null;
    this.curPick = new Set();

    this.srcErrors = {}; // { "<repo>": text }: a repository that could not be cloned
    this.pick = new Set(); // the Bundles chosen in the "bundles" mode
    this.persist = false; // "Keep in skills.yaml"
    this.error = null; // { text } of the last failed action of this copy
    this.locKey = null;
    this.settingsKey = null;
    this.changedAt = shared(KEY.changed)?.at ?? 0;
    this.gitChangedAt = shared("git-client.changed")?.at ?? 0;
    this.keys = cx.focus_handle();
    this.confirm = null; // { fix, until }: a dangerous action waits for a second click (see armed)
    this.collapsed = new Set(); // the keys of the folded groups of the list (UI state of this copy)
    try { this.collapsed = new Set(JSON.parse(localStorage.getItem("collapsed") ?? "[]")); } catch {}
    this.agents = []; // the installed agents, most picked first, for "Commit and push with an agent"
    if (this.part !== "status") {
      this.projQuery = InputState.new({ placeholder: this.str.search });
      this.projQuery.on("change", (_e, cx) => cx.notify());
      this.catQuery = InputState.new({ placeholder: this.str.search });
      this.catQuery.on("change", (_e, cx) => cx.notify());
      this.repoInput = InputState.new({ placeholder: this.str.repoPlaceholder });
      this.bundleName = InputState.new({ placeholder: this.str.newBundleName });
      this.bundleDesc = InputState.new({ placeholder: this.str.newBundleDesc });
      this.branchQuery = InputState.new({ placeholder: this.str.searchBranches });
      this.branchQuery.on("change", (_e, cx) => cx.notify());
      this.bundleQuery = InputState.new({ placeholder: this.str.searchBundles });
      this.bundleQuery.on("change", (_e, cx) => cx.notify());
      cx.spawn(async (cx) => {
        try { this.agents = (await knownAgents()).filter((a) => a.installed && a.run?.length); } catch {}
        cx.notify();
      });
    }
    cx.timer.every(CHECK_MS, (cx) => {
      if (kitOff()) return;
      if (this.running) setShared(KEY.job, { ...(shared(KEY.job) ?? {}), at: Date.now() });
      if (window()?.visible === false) { this.due = true; return; }
      // The status copy reads at once. A panel copy only asks for a read: render() does it, and
      // Herdr does not draw a hidden copy, so a hidden panel runs no git until it shows again.
      if (this.part === "status") this.reload(cx, false);
      else { this.due = true; cx.notify(); }
    });
    // "skill-bundles.open" (a key, or herdr-app do) opens the panel as a dialog. Only the status
    // copy listens: a command reaches every shown copy, so more listeners open more dialogs.
    // The panel copies listen for "sync" (Link all) and "fetch" (fetch the Catalog now). With
    // a panel and a dialog shown, both get the command: the shared job lets only one act.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        // "update-offered": a click on the toast of offerLinks(). Every shown copy gets it; the
        // shared job lets only one act.
        if (c === "update-offered") { this.applyOffered(cx); continue; }
        if (this.part === "status") { if (c === "open") this.openDialog(); continue; }
        if (c === "fetch") this.reload(cx, true);
        if (c === "add") { this.subMode = null; this.setTab("catalog", cx); }
        if (c === "sync" && this.linkable()) this.syncAll(cx);
        if (c === "catalog") { this.subMode = null; this.setTab("catalog", cx); }
      }
    });
  }

  get lang() {
    const kit = shared(KEY.lang);
    return STR[kit] ? kit : STR[this.props.lang] ? this.props.lang : "en";
  }

  get str() {
    return STR[this.lang];
  }

  listWidth() {
    const w = Number(shared(KEY.listWidth));
    if (Number.isFinite(w) && w >= 340) return Math.min(720, Math.round(w));
    return Math.round(Math.max(380, Math.min(540, this.panelW * 0.44)));
  }

  saveListWidth(px) {
    if (!Number.isFinite(px) || px < 340) return;
    const next = Math.min(720, Math.round(px));
    if (next !== shared(KEY.listWidth)) setShared(KEY.listWidth, next);
  }

  /** True when the mod can make links: a project on this computer. Bundles also need the Catalog. */
  linkable() {
    return this.proj.state === "ready";
  }

  /** The clones for link-skills.mjs: the Clone of the Catalog (and its name, for a bundles.yaml without `repo:`) and the sources cache. */
  cloneInput() {
    const sourcesRoot = this.place?.sourcesRoot ?? null;
    return this.cat.state === "ready" ? { clone: this.cat.dir, catalogRepo: this.cat.catalog.repo, catalogAs: this.cat.slug, sourcesRoot } : { clone: null, sourcesRoot };
  }

  // ---- reading ----------------------------------------------------------------------------

  /** Reads the Catalog (and fetches it when due or forced), then the project. */
  reload(cx, force) {
    if (this.reading) { this.again = { force: force || this.again?.force }; return; }
    this.reading = true;
    if (force) this.inspectCache.clear();
    cx.spawn(async (cx) => {
      try {
        await this.loadCatalog(cx, force);
        await this.loadProject(cx);
        if (this.part !== "status" && (this.tab === "catalog" || this.catalogIndex.state === "ready")) {
          await this.loadCatalogIndex(cx, true);
        }
      } catch (e) {
        if (this.cat.state === "ready" || this.cat.state === "unset") this.proj = { state: "error", error: errorText(e) };
        else this.cat = { state: "error", slug: this.cat.slug, error: errorText(e) };
      } finally {
        this.reading = false;
      }
      cx.notify();
      this.syncSources(cx, force);
      if (this.again) { const { force: f } = this.again; this.again = null; this.reload(cx, f); }
    });
  }

  /**
   * The repositories of the project that are not the Catalog: clones the ones that are not in
   * the sources cache, and fetches the others when the last fetch is older than the interval
   * (or `force`). A fetch only counts the new commits: the person updates a clone with a button.
   */
  syncSources(cx, force) {
    const p = this.proj;
    if (p.state !== "ready") return;
    if (force) this.srcErrors = {};
    const catalog = repoId(p.catalogRepo);
    const minutes = Number(shared(KEY.minutes)) > 0 ? Number(shared(KEY.minutes)) : DEFAULT_MINUTES;
    const repos = new Map();
    for (const r of p.rows) {
      if (!r.repo || r.state === "local" || repoId(r.repo) === catalog) continue;
      const id = repoId(r.repo);
      repos.set(id, { repo: r.repo, missing: (repos.get(id)?.missing ?? false) || r.state === "unsupported" });
    }
    const on = p.machine;
    for (const [name, { repo, missing }] of repos) {
      const id = sourceId(on, name);
      if (sourcing.has(id) || (missing && this.srcErrors[id])) continue;
      const last = (shared(KEY.sources) ?? {})[id];
      if (!missing && !force && last && Date.now() - (last.at ?? 0) < minutes * 60 * 1000) continue;
      const work = (async () => {
        const s = await C.ensureSource(repo, on);
        if (s.error) return { error: s.error, cloned: false };
        const b = await C.sourceBehind(s.dir, on);
        return { dir: s.dir, behind: b.behind, error: b.error, cloned: missing };
      })().finally(() => sourcing.delete(id));
      sourcing.set(id, work);
      cx.notify();
      cx.spawn(async (cx) => {
        const r = await work;
        if (!r.dir) this.srcErrors[id] = r.error;
        else setShared(KEY.sources, { ...(shared(KEY.sources) ?? {}), [id]: { at: Date.now(), dir: r.dir, behind: r.behind, error: r.error } });
        // A new clone changes the state of its skills: every copy reads the project again.
        if (r.cloned) setShared(KEY.changed, { project: p.root, at: Date.now() });
        cx.notify();
      });
    }
  }

  /** Update on a repository group: brings the clone of that repository to its remote. Every project sees the new version. */
  updateSource(cx, repo) {
    const on = this.on;
    const id = sourceId(on, repo);
    const dir = (shared(KEY.sources) ?? {})[id]?.dir;
    if (!dir || this.job()) return;
    setShared(KEY.job, { project: null, label: fill(this.str.busySource, { repo }), at: Date.now() });
    this.running = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let failed = null;
      try { failed = await C.updateOwnClone(dir, on); } catch (e) { failed = errorText(e); }
      this.running = false;
      setShared(KEY.job, null);
      this.inspectCache.clear();
      if (failed) this.error = { text: failed };
      else setShared(KEY.sources, { ...(shared(KEY.sources) ?? {}), [id]: { at: Date.now(), dir, behind: 0, error: null } });
      setShared(KEY.changed, { project: this.proj.root ?? null, at: Date.now() });
      if (this.tab === "catalog" || this.catalogIndex.state === "ready") await this.loadCatalogIndex(cx, true);
      cx.notify();
    });
  }

  /** Reads only the project (a new focus, or an action ended). */
  reloadProject(cx) {
    if (this.reading) { this.again ??= { force: false }; return; }
    this.reading = true;
    cx.spawn(async (cx) => {
      // The focus moved to a space of another machine: the Catalog is the one of that machine.
      try {
        if ((location().machine ?? null) !== this.on) await this.loadCatalog(cx, false);
        await this.loadProject(cx);
        if (this.part !== "status" && (this.tab === "catalog" || this.catalogIndex.state === "ready")) {
          await this.loadCatalogIndex(cx, false);
        }
      } catch (e) { this.proj = { state: "error", error: errorText(e) }; }
      finally { this.reading = false; }
      cx.notify();
      this.syncSources(cx, false);
      if (this.again) { const { force } = this.again; this.again = null; this.reload(cx, force); }
    });
  }

  /** The user's chosen branch for `slug`, from the remote machine's shared.json with fallback to this computer. */
  chosenBranchFor(slug, there = {}) {
    if (!slug) return null;
    const key = slug.toLowerCase();
    const mapThere = there?.[KEY.channels];
    const fromThere = mapThere && typeof mapThere === "object" ? String(mapThere[key] ?? "").trim() : "";
    if (fromThere) return fromThere;
    const mapHere = shared(KEY.channels);
    const fromHere = mapHere && typeof mapHere === "object" ? String(mapHere[key] ?? "").trim() : "";
    return fromHere || null;
  }

  /** Normalized channel metadata for the UI and status indicator. */
  buildChannelState(meta, chosen, missingBranch = null, own = false) {
    const channels = Array.isArray(meta?.channels) ? meta.channels : [];
    const defaultBranch = meta?.defaultBranch ?? meta?.defaultRemoteBranch ?? null;
    const defaultChannel = channels.find((c) => c.isDefault)
      ?? (defaultBranch ? channels.find((c) => c.branch === defaultBranch) : null)
      ?? null;
    const activeBranch = meta?.currentBranch || chosen || defaultBranch || null;
    const activeChannel = activeBranch ? channels.find((c) => c.branch === activeBranch) ?? null : null;
    const isDefault = !defaultBranch || activeBranch === defaultBranch;
    const shortLabel = activeChannel ? activeChannel.name : (activeBranch || "");
    const label = activeChannel && activeChannel.name !== activeChannel.branch
      ? `${activeChannel.name} (${activeChannel.branch})`
      : shortLabel;
    const defaultLabel = defaultChannel ? defaultChannel.name : (defaultBranch || "");
    const remoteBranches = Array.isArray(meta?.remoteBranches) ? meta.remoteBranches : [];
    const localBranches = Array.isArray(meta?.localBranches) ? meta.localBranches : [];
    const allBranches = own ? [...new Set([...localBranches, ...remoteBranches])].sort((a, b) => a.localeCompare(b)) : remoteBranches;
    const channelBranchSet = new Set(channels.map((c) => c.branch));
    const otherBranches = allBranches.filter((b) => !channelBranchSet.has(b));
    return {
      channels,
      defaultBranch,
      defaultChannel,
      defaultLabel,
      defaultRemoteBranch: meta?.defaultRemoteBranch ?? null,
      activeBranch,
      activeChannel,
      isDefault,
      shortLabel,
      label,
      remoteBranches,
      localBranches,
      allBranches,
      otherBranches,
      chosen,
      missingBranch,
    };
  }

  /**
   * this.cat: { state: "unset" } | { state: "cloning", slug } | { state: "error", slug, error } |
   * { state: "ready", slug, dir, own, catalog, commit, ref, channel, fetchError }
   * It is the Catalog of the machine of the focused space (this.on). There, a setting comes from
   * the shared.json of that machine, else from this computer; "Your own clone" only from there.
   * catalog: { repo, bundles: Map<name, skills>, descriptions: Map<name, text>, channels: [...], skills: [every skill of the Clone] }
   */
  async loadCatalog(cx, force) {
    const on = location().machine ?? null;
    // Another machine: the Catalog that a project of the old machine named does not apply there.
    if (on !== this.on) { this.cat = { state: "loading" }; this.want = null; this.channelOpen = false; this.bundleFilterOpen = null; this.showOtherBranches = false; this.catalogIndex = { state: "idle", items: [], sources: [], orphans: [], error: null }; }
    this.on = on;
    this.place = null;
    // The refresh button reads the settings of the other machine again.
    if (force && on) C.forgetPlace(on);
    this.place = await C.place(on);
    const there = this.place.shared;
    const setting = (key) => { const v = String(there[key] ?? "").trim(); return v || String(shared(key) ?? "").trim(); };
    // The Catalog of the focused project (loadProject sets this.want), else the default one of the machine.
    const def = C.repoSlug(setting(KEY.catalog));
    this.defaultSlug = def;
    const slug = this.want ?? def;
    if (!slug) { this.cat = { state: "unset" }; this.channelOpen = false; this.bundleFilterOpen = null; return; }
    if (!sameSlug(this.cat.slug, slug)) { this.cat = { state: "loading" }; this.channelOpen = false; this.bundleFilterOpen = null; this.showOtherBranches = false; }
    // The person's own clone: the row of the table for this Catalog, else the old setting (the default Catalog only).
    const isDefault = sameSlug(slug, def);
    const table = on ? there[KEY.clones] : shared(KEY.clones);
    const row = (Array.isArray(table) ? table : []).find((r) => r && sameSlug(C.repoSlug(r.name), slug) && String(r.folder ?? "").trim());
    const old = isDefault ? (on ? there[KEY.clone] : shared(KEY.clone)) : "";
    const own = String(row?.folder ?? old ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
    const dir = own || `${this.place.cache}/${slug}`;
    const previous = this.cat.dir === dir ? this.cat : null;
    let freshlyCloned = false;
    if (!own) {
      // A failed read is not "no file": it goes to the catch of the caller, which shows it.
      const here = (await C.readOn(`${dir}/bundles.yaml`, on)) !== null;
      if (!here) { this.cat = { state: "cloning", slug }; cx.notify(); freshlyCloned = true; }
      // "Clone URL" is the URL of the default Catalog.
      const error = await cloneOnce(slug, dir, isDefault ? setting(KEY.gitUrl) : "", on);
      if (error) { this.cat = { state: "error", slug, error }; return; }
    }
    let fetchError = previous?.fetchError ?? null;
    const minutes = Number(shared(KEY.minutes)) > 0 ? Number(shared(KEY.minutes)) : DEFAULT_MINUTES;
    const times = shared(KEY.fetched) ?? {};
    const fetchKey = on ? `${on}|${dir}` : dir;
    const due = force || freshlyCloned || Date.now() - (times[fetchKey] ?? 0) > minutes * 60 * 1000;
    const chosen = this.chosenBranchFor(slug, there);
    let missingBranch = null;
    let channelMeta = null;
    if (!own) {
      if (due) {
        setShared(KEY.fetched, { ...times, [fetchKey]: Date.now() });
        if (force) { this.cat = { ...(previous ?? { state: "loading" }), fetching: true }; cx.notify(); }
        fetchError = await C.fetchOrigin(dir, on);
      }
      channelMeta = await C.linkScript({ op: "channels", clone: dir, own: false }, on);
      const targetBranch = chosen || channelMeta?.defaultBranch || channelMeta?.defaultRemoteBranch || null;
      const needsCheckout = due || (targetBranch && channelMeta?.currentBranch !== targetBranch);
      if (needsCheckout) {
        if (!due && targetBranch && !(channelMeta?.remoteBranches ?? []).includes(targetBranch)) {
          const ferr = await C.fetchOrigin(dir, on);
          if (ferr) fetchError = fetchError || ferr;
          channelMeta = await C.linkScript({ op: "channels", clone: dir, own: false }, on);
        }
        const co = await C.checkoutCacheBranch(dir, targetBranch, on);
        if (co.missingBranch) missingBranch = co.missingBranch;
        else if (co.error) fetchError = fetchError || co.error;
        else channelMeta = await C.linkScript({ op: "channels", clone: dir, own: false }, on);
      }
    } else {
      if (due) {
        setShared(KEY.fetched, { ...times, [fetchKey]: Date.now() });
        if (force) { this.cat = { ...(previous ?? { state: "loading" }), fetching: true }; cx.notify(); }
        fetchError = await C.pullOwnClone(dir, on);
      }
      channelMeta = await C.linkScript({ op: "channels", clone: dir, own: true }, on);
    }
    const read = await C.linkScript({ op: "catalog", clone: dir }, on);
    // `missing`: the person's own clone has no bundles.yaml yet (it is not a Catalog yet).
    if (read.error || !read.catalog) { this.cat = { state: "error", slug, dir, own: Boolean(own), missing: Boolean(own) && !read.catalog, error: read.error ?? `${dir}/bundles.yaml was not found.` }; return; }
    const catalog = {
      repo: read.catalog.repo || slug,
      bundles: new Map(read.catalog.bundles),
      descriptions: new Map(Object.entries(read.catalog.descriptions ?? {})),
      channels: read.catalog.channels ?? [],
      skills: read.skills ?? [],
    };
    const channel = this.buildChannelState(channelMeta, chosen, missingBranch, Boolean(own));
    this.cat = {
      state: "ready", slug, dir, own: Boolean(own), catalog, fetchError,
      commit: channelMeta?.commit || await C.headCommit(dir, on),
      ref: own ? await C.ownCloneRef(dir, on, channel.channels.map((c) => c.branch)) : { branch: null },
      channel,
    };
  }

  /**
   * this.proj: { state: "none" } | { state: "remote", name } | { state: "error", error } |
   * { state: "ready", root, name, manifestText, manifest, rows, groups, counts, unknown, info }
   */
  async loadProject(cx) {
    const loc = location();
    const root = await C.gitRoot(loc.cwd, loc.machine);
    if (!root) {
      this.proj = { state: "none" };
      if (this.part !== "status" && !this.userChoseTab) {
        this.tab = "catalog";
        if (this.catalogIndex.state === "idle") await this.loadCatalogIndex(cx, false);
      }
      return;
    }
    const on = loc.machine ?? null;
    // The Catalog of another machine is in this.cat: the next read brings the one of this project.
    if (on !== this.on) { this.proj = { state: "loading" }; return; }
    const manifestText = await C.readOn(`${root}/skills.yaml`, on);
    let clones = this.cloneInput();
    let info = await C.linkScript({ op: "read", project: root, ...clones }, on);
    if (info.error) { this.proj = { state: "error", error: info.error }; return; }
    const invalid = info.catalogProblem?.code === "catalog_invalid";
    const named = !invalid && info.manifest?.catalog ? C.repoSlug(info.manifest.catalog) : null;
    const chosen = info.manifest ? null : C.repoSlug((shared(KEY.choice) ?? {})[projectKey(on, root)]);
    const want = named ?? chosen;
    if (!invalid && !sameSlug(want ?? this.defaultSlug, this.cat.slug)) {
      this.want = want;
      await this.loadCatalog(cx, false);
      if (this.on !== on) { this.proj = { state: "loading" }; return; }
      clones = this.cloneInput();
      info = await C.linkScript({ op: "read", project: root, ...clones }, on);
      if (info.error) { this.proj = { state: "error", error: info.error }; return; }
    }
    const catalogRepo = clones.catalogRepo ?? "";
    if (info.catalogProblem) {
      this.proj = { state: "error", error: fill(this.str[invalid ? "catalogInvalid" : "catalogOther"], { catalog: info.catalogProblem.wanted }) };
      return;
    }
    const projectChanged = this.proj.root !== root || this.proj.machine !== on;
    if (projectChanged) {
      this.pick = new Set();
      this.subMode = null;
      this.error = null;
      this.curatingSkill = null;
      this.filePreview = null;
      if (!this.userChoseTab) this.tab = "project";
      if (this.tab === "project") { this.selected = null; this.detailOpen = false; }
    }
    const rows = info.rows ?? [];
    this.proj = {
      state: "ready", root, machine: on, name: on ? `${baseName(root)} · ${on}` : baseName(root), manifestText, manifest: info.manifest ?? null,
      rows, groups: groupRows(rows, info.manifest, catalogRepo), counts: countRows(rows), unknown: info.unknown ?? [], info,
      clones, catalogRepo, catalogSlug: clones.catalogAs ?? null,
    };
    this.offerLinks();
  }

  /** Loads all skills of the Catalog (with Bundles) plus all Source clones in cache. */
  async loadCatalogIndex(cx, force = false) {
    if (this.part === "status") return;
    if (!force && this.catalogIndex.state === "loading") return;
    const on = this.on;
    const clone = this.cat.state === "ready" ? this.cat.dir : null;
    const catRepo = this.cat.state === "ready" ? (this.cat.catalog.repo || this.cat.slug) : "";
    const sourcesRoot = this.place?.sourcesRoot ?? null;
    if (!this.catalogIndex.items.length) {
      this.catalogIndex = { ...this.catalogIndex, state: "loading" };
      cx.notify();
    }
    const [d, s] = await Promise.all([
      clone ? C.linkScript({ op: "details", clone }, on) : Promise.resolve(null),
      sourcesRoot ? C.linkScript({ op: "sources", sourcesRoot }, on) : Promise.resolve({ sources: [] }),
    ]);
    if (on !== this.on) return;
    const items = [];
    for (const sk of d?.skills ?? []) {
      items.push({ ...sk, key: `catalog:${sk.name}`, sourceKind: "catalog", repo: catRepo, bundles: sk.bundles ?? [] });
    }
    const sources = s?.sources ?? [];
    for (const src of sources) {
      for (const sk of src.skills ?? []) {
        items.push({ ...sk, key: `source:${String(src.repo).toLowerCase()}:${sk.name}`, sourceKind: "source", repo: src.repo, bundles: [] });
      }
    }
    this.catalogIndex = {
      state: "ready",
      items,
      sources,
      orphans: d?.orphans ?? [],
      error: d?.error ?? s?.error ?? null,
    };
  }

  // ---- the offer --------------------------------------------------------------------------

  offerLinks() {
    const p = this.proj;
    if (shared(KEY.offerUpdate) === false || !this.linkable() || this.job()) return;
    const link = toLink(p.rows).sort();
    const remove = toRemove(p.rows).sort();
    const retired = p.info?.retired ?? 0;
    const indexStale = p.info?.skillsIndexStale ? 1 : 0;
    const offered = shared(KEY.offered) ?? {};
    const where = `${p.machine ?? ""}|${p.root}`;
    if (!link.length && !remove.length && !retired && !indexStale) {
      if (offered[where]) { const { [where]: _gone, ...rest } = offered; setShared(KEY.offered, rest); }
      return;
    }
    const signature = `${link.join(",")}|${remove.join(",")}|${retired}|${indexStale}`;
    if (offered[where] === signature) return;
    setShared(KEY.offered, { ...offered, [where]: signature });
    setShared(KEY.offerNow, { root: p.root, machine: p.machine, name: p.name, link, remove, retired, indexStale, clones: p.clones, at: Date.now() });
    const names = [...link, ...remove, ...(retired ? [".codex/skills"] : []), ...(indexStale ? [".agents/skills.json"] : [])];
    const list = names.length > 3 ? `${names.slice(0, 3).join(", ")} +${names.length - 3}` : names.join(", ");
    notify({
      title: fill(this.str.offerTitle, { project: p.catalogSlug && !sameSlug(p.catalogSlug, this.defaultSlug) ? `${p.name} · ${p.catalogSlug}` : p.name }),
      body: fill(this.str.offerBody, { create: link.length + indexStale, remove: remove.length + retired, list }),
      level: "warning",
      timeout: 20000,
      action: { name: `${MOD}.update-offered` },
    });
  }

  applyOffered(cx) {
    const o = shared(KEY.offerNow);
    if (!o?.root || (o.machine ?? null) !== this.on || !((o.link?.length ?? 0) + (o.remove?.length ?? 0) + (o.retired ?? 0) + (o.indexStale ?? 0))) return;
    if (!o.clones?.clone && !o.clones?.sourcesRoot) return;
    const project = { state: "ready", root: o.root, machine: o.machine ?? null, name: o.name, clones: o.clones };
    this.act(cx, this.str.busyLink, (p) => this.apply(p, { link: o.link, remove: o.remove }), project);
  }

  currentSettingsKey() {
    return [shared(KEY.catalog), shared(KEY.clone), shared(KEY.gitUrl), JSON.stringify(shared(KEY.clones) ?? null), JSON.stringify(shared(KEY.choice) ?? null), JSON.stringify(shared(KEY.channels) ?? null)].map((v) => String(v ?? "")).join("|");
  }

  watchChanges(cx) {
    const loc = location();
    const locKey = `${loc.machine ?? ""}|${loc.cwd ?? ""}`;
    const settingsKey = this.currentSettingsKey();
    const changed = shared(KEY.changed)?.at ?? 0;
    const gitEv = shared("git-client.changed");
    if (gitEv?.at && gitEv.at !== this.gitChangedAt) {
      this.gitChangedAt = gitEv.at;
      if (this.cat.state === "ready" && (gitEv.on ?? null) === this.on && samePath(gitEv.root, this.cat.dir)) {
        cx.timer.after(1, (cx) => this.syncFromGitClient(cx));
      }
    }
    if (settingsKey !== this.settingsKey) {
      this.settingsKey = settingsKey;
      this.locKey = locKey;
      cx.timer.after(1, (cx) => this.reload(cx, false));
    } else if (locKey !== this.locKey || changed !== this.changedAt) {
      this.locKey = locKey;
      this.changedAt = changed;
      cx.timer.after(1, (cx) => this.reloadProject(cx));
    }
  }

  // ---- the person's own clone -------------------------------------------------------------

  job() {
    const j = shared(KEY.job);
    return j && Date.now() - (j.at ?? 0) < JOB_STALE_MS ? j : null;
  }

  cloneNote() {
    const ref = this.cat.ref;
    if (!ref?.problem) return null;
    return fill(this.str[`problem_${ref.problem}`], { branch: ref.current ?? "" });
  }

  cloneFixes() {
    const ref = this.cat.ref;
    if (!this.cat.own || !ref?.problem) return [];
    const s = this.str;
    const waiting = this.waiting();
    const git = (id, kind) => ({
      id, kind,
      label: waiting === id ? s.confirmAgain : s[`fix_${id}`],
      tip: fill(s[`fix_${id}Tip`], { branch: ref.current ?? "" }),
      run: (cx) => this.fixClone(cx, id, kind === "danger"),
    });
    const list = [];
    if (ref.problem === "dirty") list.push(git("stash", "plain"), git("discard", "danger"));
    if (ref.problem === "ahead") list.push(git("push", "primary"));
    if (ref.problem === "unpushed") list.push(git("pushBranch", "primary"));
    if (ref.problem === "diverged") list.push(git("reset", "danger"));
    if (ref.problem === "dirty" || ref.problem === "diverged") {
      const agent = this.agents[0];
      list.push({
        id: "agent", kind: "plain",
        label: agent ? fill(s.fix_agent, { agent: agent.name }) : s.fix_terminal,
        tip: agent ? s.fix_agentTip : s.fix_terminalTip,
        run: () => this.agentFix(agent),
      });
    }
    return list;
  }

  waiting() {
    return this.confirm && this.confirm.until > Date.now() ? this.confirm.fix : null;
  }

  armed(cx, key) {
    if (this.waiting() === key) { this.confirm = null; return true; }
    this.confirm = { fix: key, until: Date.now() + 5000 };
    cx.notify();
    cx.timer.after(5100, (cx) => cx.notify());
    return false;
  }

  fixClone(cx, fix, danger) {
    if (this.job() || this.cat.state !== "ready") return;
    if (danger && !this.armed(cx, fix)) return;
    const { dir, ref } = this.cat;
    const on = this.on;
    setShared(KEY.job, { project: null, label: this.str.busyFix, at: Date.now() });
    this.running = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let failed = null;
      try { failed = await C.fixClone(dir, fix, ref?.current ?? "", on); } catch (e) { failed = errorText(e); }
      this.running = false;
      setShared(KEY.job, null);
      if (failed) this.error = { text: failed };
      cx.notify();
      this.reload(cx, true);
    });
  }

  agentFix(agent) {
    const folder = this.on ? this.cat.dir : C.native(this.cat.dir);
    const task = "This folder is a Git clone of a skill Catalog. Commit the changes that are not committed, with a clear message. Then bring in the new commits of the remote with git pull --rebase, and push. Ask me before you discard a change.";
    run("space.new", { name: "Catalog clone", folder, machine: this.on ?? "", ...(agent ? agentStart(agent.run, task) : {}) });
  }

  // ---- actions ----------------------------------------------------------------------------

  act(cx, label, work, project = this.proj) {
    if (this.job() || project.state !== "ready") return;
    setShared(KEY.job, { project: project.root, label, at: Date.now() });
    this.running = true;
    this.error = null;
    this.done = { linked: [], removed: [], converted: [], backedUp: [], deleted: [], retired: [], errors: [] };
    cx.notify();
    cx.spawn(async (cx) => {
      let failed = null;
      try {
        await work(project);
      } catch (e) {
        failed = errorText(e);
      }
      const done = this.done;
      if (!failed && done.errors.length) failed = done.errors.join("\n");
      this.running = false;
      setShared(KEY.job, null);
      try { await this.loadProject(cx); } catch (e) { failed ??= errorText(e); }
      this.changedAt = Date.now();
      setShared(KEY.changed, { project: project.root, at: this.changedAt });
      const s = this.str;
      const title = fill(s.doneTitle, { project: project.name });
      if (failed) {
        this.error = { text: failed };
        notify({ title, body: `${s.failed}: ${failed.split("\n").pop()}`, level: "error", timeout: 8000 });
      } else {
        const parts = [
          [done.linked.length + done.converted.length, s.doneLinked], [done.removed.length + done.retired.length, s.doneRemoved],
          [done.deleted.length, s.doneDeleted], [done.backedUp.length, s.doneBackedUp],
        ].filter(([n]) => n > 0).map(([n, text]) => fill(text, { n }));
        notify({ title, body: parts.join(" ") || s.doneSaved, timeout: done.backedUp.length ? 9000 : 5000 });
        if (this.subMode === "bundles") this.subMode = null;
      }
      cx.notify();
    });
  }

  async apply(p, input = {}) {
    if ((p.machine ?? null) !== this.on) throw new Error(this.str.otherMachine);
    const r = await C.linkScript({ op: "apply", project: p.root, ...(p.clones ?? this.cloneInput()), ...input }, this.on);
    if (r.error) throw new Error(r.error);
    for (const k of Object.keys(this.done)) this.done[k].push(...(r[k] ?? []));
    return r;
  }

  async rowsNow(p) {
    const info = await C.linkScript({ op: "read", project: p.root, ...(p.clones ?? this.cloneInput()) }, this.on);
    if (info.error) throw new Error(info.error);
    return info.rows ?? [];
  }

  async writeManifest(project, manifest) {
    await writeFileOn(project.machine ?? null, `${project.root}/skills.yaml`, formatManifest(manifest), project.manifestText);
  }

  syncAll(cx) {
    const rows = this.proj.rows ?? [];
    const link = toLink(rows);
    const remove = toRemove(rows);
    if (!link.length && !remove.length && !this.proj.info?.retired && !this.proj.info?.skillsIndexStale) return;
    this.act(cx, this.str.busyLink, (p) => this.apply(p, { link, remove }));
  }

  linkOne(cx, row) {
    this.act(cx, this.str.busyLink, (p) => this.apply(p, { link: [row.name] }));
  }

  removeLinks(cx, row) {
    this.act(cx, fill(this.str.busyRemove, { list: row.name }), (p) => this.apply(p, { remove: [row.name] }));
  }

  replace(cx, row) {
    if (row.state !== "conflict" || this.job() || !this.armed(cx, `replace:${row.name}`)) return;
    this.act(cx, this.str.busyLink, (p) => this.apply(p, { replace: [row.name] }));
  }

  removeLocal(cx, row) {
    if (row.state !== "local" || this.job() || !this.armed(cx, `local:${row.name}`)) return;
    this.act(cx, fill(this.str.busyRemove, { list: row.name }), (p) => this.apply(p, { deleteLocal: [row.name] }));
  }

  dropGitignore(cx) {
    this.act(cx, this.str.busyGitignore, (p) => this.apply(p, { dropGitignore: true }));
  }

  // ---- batch actions on a group of the list --------------------------------------------------

  groupRowsOf(key) {
    return this.proj.groups?.find((g) => `${g.kind}:${g.key}` === key)?.rows ?? [];
  }

  linkGroup(cx, key) {
    const link = toLink(this.groupRowsOf(key));
    if (!link.length) return;
    this.act(cx, this.str.busyLink, (p) => this.apply(p, { link }));
  }

  keepAllExtra(cx) {
    const rows = this.groupRowsOf("extra:extra").filter((r) => r.repo);
    if (!rows.length || !this.proj.manifest) return;
    this.act(cx, this.str.busyWrite, async (p) => {
      let next = p.manifest;
      for (const r of rows) next = this.kept(next, r, p);
      await this.writeManifest(p, next);
      await this.apply(p, { link: rows.map((r) => r.name) });
    });
  }

  removeAllLinks(cx, kind) {
    const names = this.groupRowsOf(`${kind}:${kind}`).filter((r) => r.state === "extra" || r.state === "stale").map((r) => r.name);
    if (!names.length || this.job() || (kind === "extra" && !this.armed(cx, "all:extra"))) return;
    this.act(cx, fill(this.str.busyRemove, { list: names.join(", ") }), (p) => this.apply(p, { remove: names }));
  }

  removeAllLocal(cx) {
    const names = this.groupRowsOf("local:local").map((r) => r.name);
    if (!names.length || this.job() || !this.armed(cx, "all:local")) return;
    this.act(cx, fill(this.str.busyRemove, { list: names.join(", ") }), (p) => this.apply(p, { deleteLocal: names }));
  }

  toggleGroup(key, cx) {
    if (this.collapsed.has(key)) this.collapsed.delete(key);
    else this.collapsed.add(key);
    try { localStorage.setItem("collapsed", JSON.stringify([...this.collapsed])); } catch {}
    cx.notify();
  }

  kept(manifest, row, p = this.proj) {
    const catalog = p.catalogRepo;
    return catalog && sameRepo(row.repo, catalog) ? withSkills(manifest, [row.name]) : withSource(manifest, row.repo, [row.name]);
  }

  keepExtra(cx, row) {
    if (!this.proj.manifest || !row.repo) return;
    this.act(cx, this.str.busyWrite, async (p) => {
      await this.writeManifest(p, this.kept(p.manifest, row, p));
      await this.apply(p, { link: [row.name] });
    });
  }

  dropSource(cx, row) {
    this.act(cx, fill(this.str.busyRemove, { list: row.name }), async (p) => {
      await this.writeManifest(p, withoutSource(p.manifest, row.name));
      const now = (await this.rowsNow(p)).find((r) => r.name === row.name);
      if (now && (now.state === "stale" || now.state === "extra")) await this.apply(p, { remove: [row.name] });
    });
  }

  applyBundles(cx) {
    const bundles = orderBundles([...this.pick]);
    this.act(cx, this.str.busyWrite, async (p) => {
      const extra = p.manifest ? [] : (p.rows ?? []).filter((r) => r.state === "extra").map((r) => r.name);
      const catalog = p.manifest?.catalog ?? (p.catalogSlug && !sameSlug(p.catalogSlug, this.defaultSlug) ? p.catalogSlug : null);
      await this.writeManifest(p, { catalog, bundles, skills: p.manifest?.skills ?? [], sources: p.manifest?.sources ?? [] });
      this.forgetChoice(p);
      const rows = await this.rowsNow(p);
      await this.apply(p, { link: toLink(rows), remove: toRemove(rows).filter((n) => !extra.includes(n)), extra });
    });
  }

  knownCatalogs() {
    const table = this.on ? this.place?.shared?.[KEY.clones] : shared(KEY.clones);
    const names = [this.defaultSlug, ...(Array.isArray(table) ? table : []).map((r) => C.repoSlug(r?.name))].filter(Boolean);
    return names.filter((n, i) => names.findIndex((x) => sameSlug(x, n)) === i);
  }

  chooseCatalog(slug, cx) {
    const p = this.proj;
    if (p.state !== "ready" || p.manifest || this.job() || !slug || sameSlug(slug, this.cat.slug)) return;
    const all = { ...(shared(KEY.choice) ?? {}) };
    if (sameSlug(slug, this.defaultSlug)) delete all[projectKey(p.machine, p.root)];
    else all[projectKey(p.machine, p.root)] = slug;
    this.pick = new Set(["core"]);
    setShared(KEY.choice, all);
    cx.notify();
  }

  forgetChoice(p) {
    const all = shared(KEY.choice) ?? {};
    const key = projectKey(p.machine, p.root);
    if (!(key in all)) return;
    const { [key]: _gone, ...rest } = all;
    setShared(KEY.choice, rest);
  }

  addSkill(cx, name) {
    const persist = this.persist && Boolean(this.proj.manifest);
    this.act(cx, this.str.busyLink, async (p) => {
      if (persist) await this.writeManifest(p, withSkills(p.manifest, [name]));
      await this.apply(p, persist ? { link: [name] } : { link: [name], extra: [name] });
    });
  }

  addFromRepo(cx, name, repo) {
    if (!repo) return;
    const persist = this.persist && Boolean(this.proj.manifest);
    this.act(cx, this.str.busyLink, async (p) => {
      if (persist) await this.writeManifest(p, withSource(p.manifest, repo, [name]));
      await this.apply(p, { link: [name], repos: { [name]: repo }, ...(persist ? {} : { extra: [name] }) });
    });
  }

  linkFromCatalog(cx, item) {
    if (!item || !this.linkable()) return;
    if (item.sourceKind === "source") this.addFromRepo(cx, item.name, item.repo);
    else this.addSkill(cx, item.name);
  }

  /** Clones a Source repository entered in the Catalog bar and selects it as the active source filter. */
  cloneAndSelectRepo(cx) {
    const repo = String(this.repoInput?.value?.() ?? "").trim();
    if (!repo || this.repoBusy) return;
    if (!C.validRepo(repo)) { this.repoError = this.str.repoInvalid; cx.notify(); return; }
    this.repoBusy = true;
    this.repoError = null;
    cx.notify();
    const on = this.on;
    cx.spawn(async (cx) => {
      const s = await C.ensureSource(repo, on);
      this.repoBusy = false;
      if (s.error) {
        this.repoError = s.error;
      } else {
        this.repoInput.set_value("");
        this.addingRepo = false;
        this.cf.source = repoId(repo);
        this.cf.bundle = "all";
        this.setTab("catalog", cx);
        await this.loadCatalogIndex(cx, true);
      }
      cx.notify();
    });
  }

  // ---- inspector & folder opening ---------------------------------------------------------

  selectSkill(item, cx, openNarrow = true) {
    if (!item) { this.selected = null; this.detailOpen = false; cx.notify(); return; }
    this.selected = {
      key: item.key ?? `proj:${item.name}`,
      name: item.name,
      dir: item.dir ?? item.meta?.dir ?? null,
      repo: item.repo ?? "",
      sourceKind: item.sourceKind ?? "catalog",
    };
    this.filePreview = null;
    this.curatingSkill = null;
    this.detailOpen = openNarrow;
    if (this.selected.dir) this.loadInspect(cx, this.selected.dir);
    cx.notify();
  }

  loadInspect(cx, dir) {
    if (!dir) return;
    const key = `${this.on ?? ""}|${dir}`;
    const existing = this.inspectCache.get(key);
    if (existing && (existing.state === "loading" || existing.state === "ready")) return;
    this.inspectCache.set(key, { state: "loading" });
    const on = this.on;
    cx.spawn(async (cx) => {
      const r = await C.linkScript({ op: "inspect", dir }, on);
      this.inspectCache.set(key, r.error ? { state: "error", error: r.error } : { state: "ready", data: r });
      cx.notify();
    });
  }

  previewFile(cx, dir, rel) {
    if (!dir || !rel) return;
    this.filePreview = { dir, rel, state: "loading" };
    cx.notify();
    const on = this.on;
    cx.spawn(async (cx) => {
      const r = await C.linkScript({ op: "inspect", dir, file: rel }, on);
      if (this.filePreview?.dir !== dir || this.filePreview?.rel !== rel) return;
      this.filePreview = r.error
        ? { dir, rel, state: "error", error: r.error }
        : { dir, rel, state: "ready", ...r };
      cx.notify();
    });
  }

  openFolder(cx, dir) {
    if (!dir) return;
    if (this.on) {
      run("space.new", { name: baseName(dir), folder: dir, machine: this.on });
      return;
    }
    cx.spawn(async () => {
      const plat = window()?.platform;
      const nativeDir = C.native(dir);
      const [cmd, args] = plat === "windows" ? ["explorer.exe", [nativeDir]] : plat === "darwin" ? ["open", [dir]] : ["xdg-open", [dir]];
      const r = await C.sh(cmd, args);
      if (r.code !== 0 && cmd !== "explorer.exe") {
        notify({ title: this.str.openFolder, body: r.err || r.out || "Failed", level: "error" });
      }
    });
  }

  // ---- the curation of the Catalog ---------------------------------------------------------

  curate(cx, input, after = null) {
    if (this.job() || this.cat.state !== "ready") return;
    if (!this.cat.own) { this.error = { text: this.str.curateOwnOnly }; cx.notify(); return; }
    const { dir } = this.cat;
    const on = this.on;
    setShared(KEY.job, { project: null, label: this.str.busyCurate, at: Date.now() });
    this.running = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let failed = null;
      try {
        const r = await C.linkScript({ op: "curate", clone: dir, ...input }, on);
        failed = r.error ?? (r.errors?.length ? r.errors.join("\n") : null);
      } catch (e) { failed = errorText(e); }
      this.running = false;
      setShared(KEY.job, null);
      this.inspectCache.clear();
      if (failed) this.error = { text: failed };
      else after?.();
      setShared(KEY.changed, { project: this.proj.root ?? null, at: Date.now() });
      await this.loadCatalog(cx, false);
      await this.loadCatalogIndex(cx, true);
      cx.notify();
    });
  }

  createCatalogFile(cx) {
    const c = this.cat;
    if (this.job() || c.state !== "error" || !c.missing || !c.own) return;
    const on = this.on;
    setShared(KEY.job, { project: null, label: this.str.busyCurate, at: Date.now() });
    this.running = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let failed = null;
      try {
        const r = await C.linkScript({ op: "init", clone: c.dir, repo: c.slug }, on);
        failed = r.error ?? null;
        if (!failed) { await this.loadCatalog(cx, false); await this.loadProject(cx); }
      } catch (e) { failed = errorText(e); }
      this.running = false;
      setShared(KEY.job, null);
      if (failed) this.error = { text: failed };
      setShared(KEY.changed, { project: this.proj.root ?? null, at: Date.now() });
      if (!failed && this.cat.state === "ready") {
        this.cf.bundle = "orphans";
        this.setTab("catalog", cx);
        await this.loadCatalogIndex(cx, true);
      }
      cx.notify();
    });
  }

  startEditSkillBundles(skill, cx) {
    if (!skill) { this.curatingSkill = null; cx.notify(); return; }
    this.curatingSkill = skill.name;
    this.curPick = new Set(skill.bundles ?? []);
    this.error = null;
    cx.notify();
  }

  saveSkillBundles(cx) {
    const item = this.catalogIndex.items.find((s) => s.sourceKind === "catalog" && s.name === this.curatingSkill);
    if (!item) return;
    const assign = [...this.curPick].filter((b) => !item.bundles.includes(b)).map((bundle) => ({ skill: item.name, bundle }));
    const unassign = item.bundles.filter((b) => !this.curPick.has(b)).map((bundle) => ({ skill: item.name, bundle }));
    if (!assign.length && !unassign.length) { this.curatingSkill = null; cx.notify(); return; }
    this.curate(cx, { assign, unassign }, () => { this.curatingSkill = null; });
  }

  createBundle(cx) {
    const name = String(this.bundleName?.value?.() ?? "").trim();
    const description = String(this.bundleDesc?.value?.() ?? "").trim();
    if (!name) return;
    this.curate(cx, { createBundle: [{ name, description }] }, () => {
      if (this.curatingSkill) this.curPick.add(name);
      this.bundleName.set_value("");
      this.bundleDesc.set_value("");
    });
  }

  curateDelete(cx, kind, name) {
    if (this.job() || !this.armed(cx, `${kind}:${name}`)) return;
    this.curate(cx, kind === "bundle" ? { deleteBundle: [name] } : { deleteSkill: [name] }, () => {
      if (kind === "skill" && this.selected?.name === name) {
        this.selected = null;
        this.detailOpen = false;
      }
    });
  }

  /** Opens the active Catalog clone in the git-client mod in dialog mode (on the Branches tab). */
  openInGit() {
    if (this.cat.state !== "ready" || !this.cat.dir || gitClientOff()) return;
    this.channelOpen = false;
    this.branchQuery?.set_value?.("");
    openOverlay({
      mod: "git-client",
      kind: "dialog",
      width: 0.82,
      height: 0.85,
      props: { folder: this.cat.dir, on: this.on, tab: "branches", modal: true },
    });
  }

  /** Fetches origin in the background when the channel picker opens so remote branches are up to date. */
  refreshChannels(cx) {
    if (this.cat.state !== "ready" || !this.cat.dir || this.fetchingChannels || this.job()) return;
    const { slug, dir, own } = this.cat;
    const on = this.on;
    this.fetchingChannels = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await C.fetchOrigin(dir, on);
        const meta = await C.linkScript({ op: "channels", clone: dir, own }, on);
        if (this.cat.state === "ready" && this.cat.dir === dir && this.on === on && !meta?.error) {
          const chosen = this.chosenBranchFor(slug, this.place?.shared ?? {});
          const channel = this.buildChannelState(meta, chosen, this.cat.channel?.missingBranch ?? null, own);
          const ref = own ? await C.ownCloneRef(dir, on, channel.channels.map((c) => c.branch)) : this.cat.ref;
          this.cat = { ...this.cat, commit: meta.commit || this.cat.commit, ref, channel };
        }
      } catch {}
      this.fetchingChannels = false;
      cx.notify();
    });
  }

  /** Syncs skill-bundles after git-client modifies or switches branches in the active Catalog clone. */
  syncFromGitClient(cx) {
    if (this.reading || this.job() || this.cat.state !== "ready") return;
    const { slug, dir, own, channel } = this.cat;
    const on = this.on;
    this.inspectCache.clear();
    cx.spawn(async (cx) => {
      try {
        if (!own) {
          const meta = await C.linkScript({ op: "channels", clone: dir, own: false }, on);
          if (meta?.currentBranch && meta.currentBranch !== channel?.activeBranch) {
            const def = meta.defaultBranch ?? meta.defaultRemoteBranch ?? channel?.defaultBranch ?? null;
            const all = { ...(shared(KEY.channels) ?? {}) };
            const slugKey = slug.toLowerCase();
            if (def && meta.currentBranch === def) delete all[slugKey];
            else all[slugKey] = meta.currentBranch;
            setShared(KEY.channels, Object.keys(all).length ? all : null);
            this.settingsKey = this.currentSettingsKey();
          }
        }
      } catch {}
      this.reload(cx, false);
    });
  }

  /** Switches the active Catalog clone (cache or clean own clone) to another release channel or branch. */
  switchChannel(cx, branchOrNull) {
    if (this.job() || this.cat.state !== "ready") return;
    const { slug, dir, own, channel, ref } = this.cat;
    const on = this.on;
    const defaultBranch = channel?.defaultBranch ?? channel?.defaultRemoteBranch ?? null;
    if (own) {
      if (ref?.problem === "dirty") { this.error = { text: this.str.channelOwnDirty }; cx.notify(); return; }
      const target = branchOrNull || defaultBranch;
      if (!target) return;
      this.channelOpen = false;
      this.branchQuery?.set_value?.("");
      setShared(KEY.job, { project: null, label: fill(this.str.busyChannel, { channel: target }), at: Date.now() });
      this.running = true;
      this.error = null;
      cx.notify();
      cx.spawn(async (cx) => {
        let failed = null;
        try {
          failed = await C.checkoutOwnBranch(dir, target, on);
        } catch (e) {
          failed = errorText(e);
        }
        this.inspectCache.clear();
        this.running = false;
        setShared(KEY.job, null);
        if (failed) this.error = { text: failed };
        this.changedAt = Date.now();
        setShared(KEY.changed, { project: this.proj.root ?? null, at: this.changedAt });
        try {
          await this.loadCatalog(cx, false);
          await this.loadProject(cx);
          if (this.tab === "catalog" || this.catalogIndex.state === "ready") await this.loadCatalogIndex(cx, true);
        } catch (e) {
          this.error ??= { text: errorText(e) };
        }
        cx.notify();
      });
      return;
    }
    const slugKey = slug.toLowerCase();
    this.channelOpen = false;
    this.branchQuery?.set_value?.("");
    const label = branchOrNull || channel?.defaultLabel || defaultBranch || "default";
    setShared(KEY.job, { project: null, label: fill(this.str.busyChannel, { channel: label }), at: Date.now() });
    this.running = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let failed = null;
      try {
        const ferr = await C.fetchOrigin(dir, on);
        const meta = await C.linkScript({ op: "channels", clone: dir, own: false }, on);
        const def = meta?.defaultBranch ?? meta?.defaultRemoteBranch ?? defaultBranch ?? null;
        const target = branchOrNull || def || null;
        const co = await C.checkoutCacheBranch(dir, target, on);
        if (co.missingBranch) {
          failed = fill(this.str.channelMissing, { branch: co.missingBranch });
        } else if (co.error) {
          failed = co.error;
        } else {
          if (ferr) failed = ferr;
          const all = { ...(shared(KEY.channels) ?? {}) };
          if (!branchOrNull || branchOrNull === def) delete all[slugKey];
          else all[slugKey] = branchOrNull;
          setShared(KEY.channels, Object.keys(all).length ? all : null);
          this.settingsKey = this.currentSettingsKey();
        }
        const times = shared(KEY.fetched) ?? {};
        const fetchKey = on ? `${on}|${dir}` : dir;
        setShared(KEY.fetched, { ...times, [fetchKey]: Date.now() });
      } catch (e) {
        failed = errorText(e);
      }
      this.inspectCache.clear();
      this.running = false;
      setShared(KEY.job, null);
      if (failed) this.error = { text: failed };
      this.changedAt = Date.now();
      setShared(KEY.changed, { project: this.proj.root ?? null, at: this.changedAt });
      try {
        await this.loadCatalog(cx, false);
        await this.loadProject(cx);
        if (this.tab === "catalog" || this.catalogIndex.state === "ready") await this.loadCatalogIndex(cx, true);
      } catch (e) {
        this.error ??= { text: errorText(e) };
      }
      cx.notify();
    });
  }

  // ---- views & navigation -----------------------------------------------------------------

  openDialog() {
    openOverlay({ mod: MOD, kind: "dialog", width: 0.82, height: 0.85, props: { part: "dialog", lang: this.lang } });
  }

  openSettings() {
    setShared("mods-hub", { ...(shared("mods-hub") ?? {}), tab: "settings", section: MOD });
    run("mod.open", { name: "mods-hub" });
  }

  setTab(tab, cx) {
    this.tab = tab;
    this.userChoseTab = true;
    this.subMode = null;
    this.bundleFilterOpen = null;
    this.bundleQuery?.set_value?.("");
    this.error = null;
    if (tab === "catalog") {
      cx.spawn(async (cx) => { await this.loadCatalogIndex(cx, false); cx.notify(); });
    }
    cx.notify();
  }

  setSubMode(sub, cx) {
    this.subMode = sub;
    this.bundleFilterOpen = null;
    this.bundleQuery?.set_value?.("");
    this.error = null;
    if (sub === "bundles") {
      this.pick = new Set((this.proj.manifest?.bundles ?? ["core"]).filter((b) => b === "core" || this.cat.catalog?.bundles.has(b)));
    }
    if (sub === "manageBundles") {
      cx.spawn(async (cx) => { await this.loadCatalogIndex(cx, false); cx.notify(); });
    }
    cx.notify();
  }

  togglePick(name, cx) {
    if (name === "core") return;
    if (this.pick.has(name)) this.pick.delete(name);
    else this.pick.add(name);
    cx.notify();
  }

  toggleAttr(target, attr, cx) {
    if (target.attrs.has(attr)) target.attrs.delete(attr);
    else target.attrs.add(attr);
    cx.notify();
  }

  clearFilters(which, cx) {
    this.bundleFilterOpen = null;
    this.bundleQuery?.set_value?.("");
    if (which === "project") {
      this.projQuery?.set_value?.("");
      this.pf = { state: "all", bundle: "all", attrs: new Set(), sort: "grouped" };
    } else {
      this.catQuery?.set_value?.("");
      this.cf = { source: "all", proj: "all", bundle: "all", attrs: new Set(), sort: "name" };
    }
    cx.notify();
  }

  model() {
    const p = this.proj;
    const ready = p.state === "ready";
    const projQueryText = String(this.projQuery?.value?.() ?? "").trim();
    const catQueryText = String(this.catQuery?.value?.() ?? "").trim();

    const filteredProjRows = ready ? filterProjectRows(p.rows, {
      query: projQueryText,
      stateFilter: this.pf.state,
      bundleFilter: this.pf.bundle,
      attrs: this.pf.attrs,
      sort: this.pf.sort,
    }, p.catalogRepo) : [];
    const filteredGroups = ready && this.pf.sort === "grouped"
      ? groupRows(filteredProjRows, p.manifest, p.catalogRepo)
      : [];

    const inProjectMap = new Map(ready ? p.rows.map((r) => [r.name, r]) : []);
    const filteredCatalog = filterCatalogItems(this.catalogIndex.items, {
      query: catQueryText,
      sourceFilter: this.cf.source,
      projFilter: this.cf.proj,
      bundleFilter: this.cf.bundle,
      attrs: this.cf.attrs,
      sort: this.cf.sort,
    }, new Set(inProjectMap.keys()));

    // Resolve live selected item + inspect state
    let sel = null;
    if (this.selected) {
      const row = inProjectMap.get(this.selected.name) ?? null;
      const catItem = this.catalogIndex.items.find((it) => it.key === this.selected.key)
        ?? this.catalogIndex.items.find((it) => it.name === this.selected.name && (!this.selected.repo || sameRepo(it.repo, this.selected.repo)))
        ?? null;
      const dir = row?.meta?.dir ?? catItem?.dir ?? this.selected.dir ?? null;
      const inspectKey = dir ? `${this.on ?? ""}|${dir}` : null;
      const inspect = inspectKey ? (this.inspectCache.get(inspectKey) ?? null) : null;
      sel = {
        ...this.selected,
        dir,
        row,
        catItem,
        meta: row?.meta ?? catItem ?? null,
        bundles: catItem?.bundles ?? (row?.from ?? []).filter((f) => f !== "sources"),
        inspect,
      };
    }

    return {
      str: this.str,
      lang: this.lang,
      part: this.part,
      wide: this.panelW >= 760,
      panelW: this.panelW,
      splitId: this.splitId,
      listWidth: this.listWidth(),
      cat: this.cat,
      proj: p,
      job: this.job(),
      error: this.error,
      tab: this.tab,
      subMode: this.subMode,
      pick: this.pick,
      persist: this.persist,
      projQuery: this.projQuery,
      catQuery: this.catQuery,
      projQueryText,
      catQueryText,
      pf: this.pf,
      cf: this.cf,
      filteredProjRows,
      filteredGroups,
      budget: ready ? projectBudget(p.rows) : null,
      inProjectMap,
      catalogIndex: this.catalogIndex,
      filteredCatalog,
      addingRepo: this.addingRepo,
      repoBusy: this.repoBusy,
      repoError: this.repoError,
      repoInput: this.repoInput,
      bundleName: this.bundleName,
      bundleDesc: this.bundleDesc,
      hasCatalog: this.cat.state === "ready",
      sources: shared(KEY.sources) ?? {},
      sourcing: new Set(sourcing.keys()),
      srcErrors: this.srcErrors,
      srcId: (repo) => sourceId(this.on, repo),
      plain: ready && !p.manifest,
      linkable: this.linkable(),
      work: ready ? toLink(p.rows).length + toRemove(p.rows).length + (p.info?.retired ?? 0) + (p.info?.skillsIndexStale ? 1 : 0) : 0,
      pending: ready ? pending(p.counts) : 0,
      cloneNote: this.cloneNote(),
      fixes: this.cloneFixes(),
      waiting: this.waiting(),
      collapsed: this.collapsed,
      settingSlug: this.cat.slug ?? null,
      catalogs: ready && !p.manifest ? this.knownCatalogs() : [],
      defaultSlug: this.defaultSlug,
      sel,
      detailOpen: this.detailOpen,
      detailTab: this.detailTab,
      mdSource: this.mdSource,
      filePreview: this.filePreview,
      curatingSkill: this.curatingSkill,
      curPick: this.curPick,
      channelOpen: this.channelOpen,
      bundleFilterOpen: this.bundleFilterOpen,
      bundleQuery: this.bundleQuery,
      bundleQueryText: String(this.bundleQuery?.value?.() ?? "").trim(),
      showOtherBranches: this.showOtherBranches,
      fetchingChannels: this.fetchingChannels,
      canOpenGit: !gitClientOff(),
      branchQuery: this.branchQuery,
      branchQueryText: String(this.branchQuery?.value?.() ?? "").trim(),
      a: {
        resize: (w, cx) => { if (Math.abs(this.panelW - w) > 4) { this.panelW = w; cx.notify(); } },
        saveListWidth: (px) => this.saveListWidth(px),
        reload: (cx) => this.reload(cx, true),
        settings: () => this.openSettings(),
        tab: (t, cx) => this.setTab(t, cx),
        subMode: (s, cx) => this.setSubMode(s, cx),
        toggle: (name, cx) => this.togglePick(name, cx),
        chooseCatalog: (slug, cx) => this.chooseCatalog(slug, cx),
        persist: (cx) => { this.persist = !this.persist; cx.notify(); },
        dismiss: (cx) => { this.error = null; cx.notify(); },
        syncAll: (cx) => this.syncAll(cx),
        linkOne: (row, cx) => this.linkOne(cx, row),
        removeLinks: (row, cx) => this.removeLinks(cx, row),
        replace: (row, cx) => this.replace(cx, row),
        keepExtra: (row, cx) => this.keepExtra(cx, row),
        removeLocal: (row, cx) => this.removeLocal(cx, row),
        toggleGroup: (key, cx) => this.toggleGroup(key, cx),
        linkGroup: (key, cx) => this.linkGroup(cx, key),
        keepAllExtra: (cx) => this.keepAllExtra(cx),
        removeAllLinks: (kind, cx) => this.removeAllLinks(cx, kind),
        removeAllLocal: (cx) => this.removeAllLocal(cx),
        dropSource: (row, cx) => this.dropSource(cx, row),
        applyBundles: (cx) => this.applyBundles(cx),
        linkFromCatalog: (item, cx) => this.linkFromCatalog(cx, item),
        toggleAddRepo: (cx) => { this.addingRepo = !this.addingRepo; this.repoError = null; cx.notify(); },
        cloneRepo: (cx) => this.cloneAndSelectRepo(cx),
        updateSource: (repo, cx) => this.updateSource(cx, repo),
        pfState: (v, cx) => { this.pf.state = v; cx.notify(); },
        pfBundle: (v, cx) => { this.pf.bundle = v; this.bundleFilterOpen = null; this.bundleQuery?.set_value?.(""); cx.notify(); },
        pfAttr: (v, cx) => this.toggleAttr(this.pf, v, cx),
        pfSort: (v, cx) => { this.pf.sort = v; cx.notify(); },
        cfSource: (v, cx) => { this.cf.source = v; cx.notify(); },
        cfProj: (v, cx) => { this.cf.proj = v; cx.notify(); },
        cfBundle: (v, cx) => { this.cf.bundle = v; this.bundleFilterOpen = null; this.bundleQuery?.set_value?.(""); cx.notify(); },
        toggleBundleFilter: (which, cx) => {
          this.bundleFilterOpen = this.bundleFilterOpen === which ? null : which;
          this.bundleQuery?.set_value?.("");
          cx.notify();
        },
        closeBundleFilter: (cx) => {
          if (!this.bundleFilterOpen) return;
          this.bundleFilterOpen = null;
          this.bundleQuery?.set_value?.("");
          cx.notify();
        },
        cfAttr: (v, cx) => this.toggleAttr(this.cf, v, cx),
        cfSort: (v, cx) => { this.cf.sort = v; cx.notify(); },
        clearFilters: (w, cx) => this.clearFilters(w, cx),
        select: (item, cx) => this.selectSkill(item, cx, true),
        closeDetail: (cx) => { this.detailOpen = false; cx.notify(); },
        detailTab: (t, cx) => { this.detailTab = t; cx.notify(); },
        toggleMdSource: (cx) => { this.mdSource = !this.mdSource; cx.notify(); },
        previewFile: (dir, rel, cx) => this.previewFile(cx, dir, rel),
        closePreview: (cx) => { this.filePreview = null; cx.notify(); },
        openFolder: (dir, cx) => this.openFolder(cx, dir),
        editSkillBundles: (skill, cx) => this.startEditSkillBundles(skill, cx),
        curPick: (b, cx) => { if (this.curPick.has(b)) this.curPick.delete(b); else this.curPick.add(b); cx.notify(); },
        saveSkillBundles: (cx) => this.saveSkillBundles(cx),
        createBundle: (cx) => this.createBundle(cx),
        createCatalogFile: (cx) => this.createCatalogFile(cx),
        curateDelete: (kind, name, cx) => this.curateDelete(cx, kind, name),
        dropGitignore: (cx) => this.dropGitignore(cx),
        toggleChannel: (cx) => {
          this.channelOpen = !this.channelOpen;
          if (this.channelOpen) this.refreshChannels(cx);
          else this.branchQuery?.set_value?.("");
          cx.notify();
        },
        toggleOtherBranches: (cx) => { this.showOtherBranches = !this.showOtherBranches; cx.notify(); },
        switchChannel: (branch, cx) => this.switchChannel(cx, branch),
        openInGit: (cx) => { this.openInGit(); cx.notify(); },
        open: () => this.openDialog(),
      },
    };
  }

  render(cx) {
    if (kitOff()) return offView();
    if (this.due && window()?.visible !== false) { this.due = false; this.reload(cx, false); }
    this.watchChanges(cx);
    const t = theme();
    const m = this.model();
    if (this.part === "status") return statusView(t, m);
    return panelView(t, m, this.keys, settings());
  }
}
