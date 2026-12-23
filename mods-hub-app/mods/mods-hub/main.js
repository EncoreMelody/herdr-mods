// PowerMods (mods-hub): the central dialog of the Herdr mods of
// https://github.com/dougcunha/herdr-mods.
//
// In the status row of a layout, it compares the version of SETUP-PROMPT.md
// on GitHub with the version of the last run of the prompt on this machine
// (data/herdr-mods-setup.json). When GitHub has a newer version, it shows an
// "Update mods" button and posts 1 toast. The button (or `mod.open`) opens
// this mod as a dialog with 5 tabs: Mods (the installed mods, where they come
// from, errors, local changes and, for third-party mods, a newer version on
// GitHub), Settings, Worktrees (the last worktrees of PowerMods Core; only
// while the core runs), What's new (whats-new/<version>.md) and Update (the person
// chooses an agent, and the mod starts it in a new space with the prompt of
// SETUP-PROMPT.md, or with its section for 1 third-party mod).

import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, TextView, InputState, Input } from "gpui-base";
import { theme, props, run, notify, closeOverlay, knownAgents, panes, appHome, nextCommand, pickFolder, exec, window, playSound, openOverlay } from "herdr";
import { toggle, segmented, stepper, textButton, kbd } from "./ui.js";
import { boundKeys, actionOf, prettyKeys, chordOf, bindKey } from "./keys.js";
import { readField, writeField, sameFolder, normFolder } from "./fields.js";
import {
  MOD, REPO, CHECK_EVERY, icon, download, downloadNotes, downloadReadme, noteVersions, installedVersion, readRecord,
  writePrompt, state, setState, updateAvailable,
} from "./setup.js";
import { scanMods, checkChanges, checkThird, thirdStatus, compareUrl, installedThird } from "./mods.js";
import { canTurnOff, isOn, setOn } from "./onoff.js";
import { renderWorktrees, coreLoaded } from "./worktrees.js";
import { agentStart } from "./core.js";

/** Opens a web page in the browser of this computer. */
function openUrl(url) {
  const platform = window()?.platform;
  const [cmd, args] = platform === "windows" ? ["explorer", [url]] : platform === "macos" ? ["open", [url]] : ["xdg-open", [url]];
  exec(cmd, args).catch(() => null);
}

/** A short form of a commit date: "2026-11-07". */
const day = (iso) => String(iso ?? "").slice(0, 10);

const TABS = [["mods", "Mods"], ["settings", "Settings"], ["worktrees", "Worktrees"], ["news", "What's new"], ["update", "Update"]];
/** The tabs that the dialog shows now: Worktrees only while PowerMods Core runs. */
const shownTabs = () => TABS.filter(([k]) => k !== "worktrees" || coreLoaded());
/** The mod whose `settings` make the "Kit" section: the settings of the whole kit. */
const KIT_SECTION = MOD;
const ORIGINS = [["kit", "Kit"], ["third", "Third-party"], ["manual", "Manual"], ["herdr", "Herdr"]];

/** A color with an alpha suffix (`"#rrggbb" + "aa"`). Other colors pass through. */
const tint = (color, alpha = "24") => (/^#[0-9a-f]{6}$/i.test(color || "") ? color + alpha : color);

/** How often a copy reads the local record again (the agent writes it at the end of a run). */
const READ_EVERY = 60 * 1000;

const errorText = (e) => String(e?.message ?? e);

export default class ModsUpdate extends View {
  init(_props, cx) {
    this.dialog = !!props()?.overlay;
    this.local = null; // the version of the last run here; null until read
    this.checking = false;
    if (this.dialog) return this.initDialog(cx);

    cx.timer.every(READ_EVERY, (cx) => {
      if (window()?.visible === false) { this.readDue = true; return; }
      this.readLocal(cx);
    });
    cx.timer.every(10 * 60 * 1000, (cx) => {
      if (window()?.visible === false) { this.checkDue = true; return; }
      this.check(cx, false);
    });
    this.readLocal(cx);
    this.check(cx, false);
    // `herdr-app do mods-hub.check` (or a key bound to it) checks GitHub now. `mods-hub.off-<mod>` and
    // `mods-hub.on-<mod>` turn a kit mod off and on, as its switch in the Mods tab does.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = String(await nextCommand());
        if (c === "check") {
          this.readLocal(cx);
          this.check(cx, true);
        }
        // `mods-hub.open-<tab>` (mods, settings, worktrees, news, update) opens the dialog on that tab.
        const tab = c.match(/^open-(.+)$/)?.[1];
        if (tab && TABS.some(([k]) => k === tab)) {
          setState({ tab, newsSeen: state().remote });
          run("mod.open", { name: MOD });
        }
        const turn = c.match(/^(on|off)-(.+)$/);
        if (turn) {
          const mods = await scanMods(await readRecord()).catch(() => []);
          const m = mods.find((x) => x.name === turn[2]);
          if (m && canTurnOff(m)) setOn(m, turn[1] === "on", mods);
          else notify({ title: "PowerMods", body: `${turn[2]} is not a kit mod that can be turned off.`, level: "error" });
        }
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Data

  readLocal(cx) {
    cx.spawn(async (cx) => {
      this.local = await installedVersion();
      this.record = await readRecord();
      this.thirdNames = await installedThird().catch(() => []);
      this.announce();
      cx.notify();
    });
  }

  /** Asks GitHub for the last commit of the installed third-party mods (once a day, or `force`). */
  checkThirdParty(cx, force) {
    cx.spawn(async (cx) => {
      const names = this.thirdNames ?? await installedThird().catch(() => []);
      this.thirdNames = names;
      if (await checkThird(names, force).catch(() => false)) cx.notify();
    });
  }

  /** The installed third-party mods that GitHub has a newer version of. */
  thirdUpdates() {
    return (this.thirdNames ?? []).filter((n) => thirdStatus(n, this.record) === "update");
  }

  /** Downloads SETUP-PROMPT.md when the last check is old (or `force`). */
  check(cx, force) {
    this.checkThirdParty(cx, force);
    if (this.checking) return;
    if (!force && Date.now() - (state().checkedAt ?? 0) < CHECK_EVERY) return;
    // In the dialog, a forced check also downloads the release notes again.
    if (this.dialog && force) this.notes.clear();
    this.checking = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const { version } = await download();
        setState({ remote: version, checkedAt: Date.now(), error: null });
      } catch (e) {
        // Keep the last version that we know.
        setState({ checkedAt: Date.now(), error: errorText(e) });
      }
      this.checking = false;
      this.announce();
      if (this.dialog) this.loadNotes(cx);
      cx.notify();
    });
  }

  /** Downloads the release notes that the "What's new" tab shows and that are not loaded yet. */
  loadNotes(cx) {
    if (this.local == null) return;
    const wanted = noteVersions(this.local, state().remote).filter((n) => !this.notes.has(n));
    if (!wanted.length) return;
    for (const n of wanted) this.notes.set(n, { loading: true });
    cx.notify();
    cx.spawn(async (cx) => {
      await Promise.all(wanted.map(async (n) => {
        try {
          this.notes.set(n, { text: await downloadNotes(n) });
        } catch (e) {
          this.notes.set(n, { error: errorText(e) });
        }
      }));
      cx.notify();
    });
  }

  /** Posts 1 toast for each new version. Only the status copies do it. */
  announce() {
    if (this.dialog || this.local == null || !updateAvailable(this.local)) return;
    const { remote, notified } = state();
    if (notified === remote) return;
    setState({ notified: remote });
    notify({
      title: "Herdr mods update",
      body: `Version ${remote} is available. Click to update.`,
      level: "info",
      icon: icon("update"),
      timeout: 15000,
      action: { name: "mod.open", args: { name: MOD } },
    });
  }

  // ---------------------------------------------------------------------------
  // Dialog

  initDialog(cx) {
    this.agents = null; // installed agents; null until known
    this.busy = null; // the key of the agent that starts
    this.launchError = null;
    this.tab = null; // "mods", "news" or "update"; set when the local version is known
    this.notes = new Map(); // version -> { loading } | { text } (null text: no file) | { error }
    // Mods tab
    this.mods = null; // scanMods() result; null until read
    this.record = null; // the setup record
    this.changes = new Map(); // mod name -> checkChanges() result (null: nothing to compare)
    this.filter = "kit";
    this.openMod = null; // the name of the expanded row
    this.openJob = null; // Worktrees tab: the id of the expanded row
    this.readme = null; // { app, name, loading } | { app, name, text } | { app, name, error }
    // Settings tab
    this.capture = null; // { id, action }: a key field that waits for the new keys
    this.keyAsk = null; // { action, chord, other }: the new keys run another action now
    this.keyError = null;
    this.inputs = new Map(); // field id -> InputState of a text field
    this.query = ""; // the text of the filter field, in lower case
    this.search = InputState.new({ placeholder: "Filter the settings of all mods" });
    this.search.on("change", (_e, cx) => { this.query = this.search.value().trim().toLowerCase(); cx.notify(); });
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.timer.after(40, () => this.handle.focus());
    this.loadMods(cx);
    // The Worktrees tab shows times ("40 s ago"): draw it again every second.
    cx.timer.every(1000, (cx) => { if (this.shownTab() === "worktrees" && window()?.visible !== false) cx.notify(); });
    cx.spawn(async (cx) => {
      this.local = await installedVersion();
      this.tab = this.startTab();
      if (this.tab === "news") setState({ newsSeen: state().remote });
      this.loadNotes(cx);
      cx.notify();
      try {
        this.agents = (await knownAgents()).filter((a) => a.installed && a.run?.length);
      } catch (e) {
        this.agents = [];
        this.launchError = errorText(e);
      }
      cx.notify();
    });
    // The dialog shows the newest state: check again if the last check is older than 5 minutes.
    if (Date.now() - (state().checkedAt ?? 0) > 5 * 60 * 1000) this.check(cx, true);
  }

  close() {
    if (props()?.overlay) closeOverlay(props().overlay);
  }

  launch(agent, cx) {
    if (this.busy) return;
    this.busy = agent.key;
    this.launchError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      let path;
      let version;
      try {
        const setup = await download();
        if (!setup.prompt) throw new Error("SETUP-PROMPT.md has no prompt-start and prompt-end markers");
        version = setup.version;
        setState({ remote: version, checkedAt: Date.now(), error: null });
        path = await writePrompt(setup.prompt);
      } catch (e) {
        this.busy = null;
        this.launchError = errorText(e);
        cx.notify();
        return;
      }
      // The task is 1 short line: the prompt has many lines, quotes and `$`,
      // which a shell or a terminal can change. The agent reads the file.
      // A third-party mod: the agent does only the section of the prompt for 1 mod.
      const third = this.thirdUpdate;
      const task = third
        ? `Read the file ${path}. It is the prompt of SETUP-PROMPT.md, version ${version}, from ${REPO}. Do only its section "Update a third-party mod", for the mod "${third}".`
        : `Read the file ${path} and follow the instructions in it. It is the prompt of SETUP-PROMPT.md, version ${version}, from ${REPO}.`;
      const before = new Set(panes().map((p) => p.terminal).filter(Boolean));
      try {
        // It starts in ~/.config/herdr-app: the AGENTS.md of the Herdr app is there.
        run("space.new", { name: third ? `Update ${third}` : "Mods update", folder: appHome(), machine: "", ...agentStart(agent.run, task) });
      } catch (e) {
        this.busy = null;
        this.launchError = errorText(e);
        cx.notify();
        return;
      }
      // Focus the new terminal, so every layout shows it (the kanban layout
      // follows the focused pane, not the selected space).
      let tries = 0;
      const focusNew = (cx) => {
        const fresh = panes().find((p) => p.terminal && !before.has(p.terminal));
        if (fresh) run("pane.focus", { terminal: fresh.terminal });
        if (fresh || ++tries >= 20) return this.close();
        cx.timer.after(100, focusNew);
      };
      focusNew(cx);
    });
  }

  skip(cx) {
    setState({ skipped: state().remote });
    cx.notify();
  }

  /**
   * The first tab: What's new when an update is available and the dialog did
   * not show its notes yet, else the last tab that the person clicked, else Mods.
   */
  startTab() {
    const s = state();
    if (this.local != null && updateAvailable(this.local) && s.newsSeen !== s.remote) return "news";
    return shownTabs().some(([k]) => k === s.tab) ? s.tab : "mods";
  }

  /** The tab that the dialog shows. */
  shownTab() {
    const tab = this.tab ?? "mods";
    return shownTabs().some(([k]) => k === tab) ? tab : "mods";
  }

  /** Reads the mods folder and the record, then checks the kit mods for local changes. */
  loadMods(cx) {
    this.mods = null;
    this.changes.clear();
    cx.notify();
    cx.spawn(async (cx) => {
      this.record = await readRecord();
      try {
        this.mods = await scanMods(this.record);
      } catch (e) {
        this.mods = [];
        this.modsError = errorText(e);
      }
      this.thirdNames = this.mods.filter((m) => m.origin === "third").map((m) => m.name);
      // If the host refuses the state in a task, a click on the tab or on a section makes it.
      try { this.prepareInputs(); } catch (e) { console.log(`mods-hub: text fields wait for a click (${errorText(e)})`); }
      // Open on the third-party list when one of them has an update (and the kit has none).
      if (this.filter === "kit" && !this.filterSet && this.thirdUpdates().length && !updateAvailable(this.local ?? 0)) this.filter = "third";
      cx.notify();
      this.checkThirdParty(cx, false);
      const files = this.record?.files ?? {}, third = this.record?.third ?? {};
      for (const m of this.mods.filter((m) => m.origin === "kit" || m.origin === "third")) {
        const recorded = m.origin === "kit" ? files[m.name] : third[m.name]?.files;
        this.changes.set(m.name, await checkChanges(m.name, recorded).catch(() => null));
        cx.notify();
      }
    });
  }

  /** Opens the Update tab to update third-party mod `name` with an agent. */
  askThirdUpdate(name, cx) {
    this.thirdUpdate = name;
    this.selectTab("update", cx);
  }

  /** Shows the README of an app folder, downloaded from GitHub. */
  showReadme(mod, cx) {
    const app = mod.app;
    this.readme = { app, name: mod.name, loading: true };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const text = await downloadReadme(app);
        if (this.readme?.app === app) this.readme = { app, name: mod.name, text: text ?? "*This folder has no README.md on GitHub.*" };
      } catch (e) {
        if (this.readme?.app === app) this.readme = { app, name: mod.name, error: errorText(e) };
      }
      cx.notify();
    });
  }

  selectTab(key, cx) {
    this.tab = key;
    this.readme = null;
    this.capture = null;
    this.keyAsk = null;
    setState({ tab: key });
    if (key === "settings") this.prepareInputs();
    if (key === "news") this.loadNotes(cx);
    cx.notify();
  }

  // ---------------------------------------------------------------------------
  // Settings

  /** The sections of the Settings tab: "Kit" (the settings of mods-hub), then each kit mod with settings. */
  sections() {
    const kit = (this.mods ?? []).filter((m) => m.origin === "kit" && m.settings.length);
    const own = kit.find((m) => m.name === KIT_SECTION);
    return [
      ...(own ? [{ id: KIT_SECTION, label: "Kit", fields: own.settings, credit: own.credit }] : []),
      ...kit.filter((m) => m.name !== KIT_SECTION).map((m) => ({ id: m.name, label: m.title || m.name, fields: m.settings, credit: m.credit })),
    ];
  }

  /** The section that the tab shows: the saved one (`section`), else the first. */
  shownSection(list) {
    return list.find((s) => s.id === state().section) ?? list[0] ?? null;
  }

  selectSection(id, cx) {
    this.capture = null;
    this.keyAsk = null;
    // A click on a section while the filter is on shows the whole section.
    if (this.query) {
      this.search.set_value("");
      this.query = "";
    }
    setState({ section: id });
    this.prepareInputs();
    cx.notify();
  }

  /**
   * The sections with the fields that match the filter text, or null when the filter is empty.
   * Each word must be in the label, the hint, the option names or the name of the section.
   * Each field keeps its index `i`: its id (fieldId) must not change.
   */
  filtered(list) {
    const words = this.query.split(/\s+/).filter(Boolean);
    if (!words.length) return null;
    return list.map((s) => ({
      ...s,
      found: s.fields.map((f, i) => ({ f, i })).filter(({ f }) => {
        const text = [s.label, s.id, f.label, f.hint, f.button, f.placeholder, ...(f.options ?? []).map((o) => o.label ?? o.value)]
          .filter((x) => x != null).join(" ").toLowerCase();
        return words.every((w) => text.includes(w));
      }),
    })).filter((s) => s.found.length);
  }

  /** The id of the control of 1 field. fieldRow uses the same id. */
  fieldId(section, f, i) {
    return `mh-${section}-${f.id ?? i}`;
  }

  /**
   * Creates the InputState of each text field that has none yet. InputState.new() cannot run in
   * render, so call this from init, an event handler or a task, before the Settings tab shows.
   */
  prepareInputs() {
    for (const s of this.sections()) {
      s.fields.forEach((f, i) => {
        if (f.type !== "text" && f.type !== "folder-map") return;
        const id = this.fieldId(s.id, f, i);
        if (this.inputs.has(id)) return;
        // The field of a folder-map holds the name of the next row: "Add folder…" reads it.
        const input = InputState.new({ placeholder: f.placeholder ?? "", value: f.type === "text" ? String(readField(f) ?? "") : "" });
        if (f.type === "text") input.on("change", () => writeField(f, input.value()));
        this.inputs.set(id, input);
      });
    }
  }

  /** A folder-map field: adds the row { name of the text field, picked folder }. A row with that name is replaced. */
  addMapRow(f, id, cx) {
    const input = this.inputs.get(id);
    const name = String(input?.value?.() ?? "").trim();
    if (!name) {
      notify({ title: "Write the name first.", body: f.placeholder ?? f.label, level: "info" });
      return;
    }
    cx.spawn(async (cx) => {
      const dir = await pickFolder({ prompt: "Use this folder" }).catch(() => null);
      if (!dir) return;
      const rows = readField(f).filter((r) => r.name.toLowerCase() !== name.toLowerCase());
      writeField(f, [...rows, { name, folder: normFolder(dir) }]);
      input.set_value?.("");
      cx.notify();
    });
  }

  addFolder(f, cx) {
    cx.spawn(async (cx) => {
      const dir = await pickFolder({ prompt: "Use this folder" }).catch(() => null);
      if (!dir) return;
      const list = readField(f);
      if (list.some((p) => sameFolder(p) === sameFolder(dir))) {
        notify({ title: "This folder is in the list already.", body: dir, level: "info" });
        return;
      }
      writeField(f, [...list, normFolder(dir)]);
      cx.notify();
    });
  }

  /** Saves `chord` for the action of a key field. A key of another action needs `replace`. */
  saveKey(action, chord, replace, cx) {
    this.keyError = null;
    cx.spawn(async (cx) => {
      try {
        await bindKey(action, chord, replace);
        this.capture = null;
        this.keyAsk = null;
        // A change of keys.json does not redraw the mods; a change of shared state redraws all of them.
        setState({ keysChanged: Date.now() });
      } catch (e) {
        const text = errorText(e);
        if (text.startsWith("taken:")) this.keyAsk = { action, chord, other: text.slice(6) };
        else this.keyError = text;
      }
      cx.notify();
    });
  }

  onKey(e, cx) {
    if (this.capture && !this.keyAsk) {
      const chord = chordOf(e);
      if (!chord) return;
      const other = actionOf(chord);
      if (other && other !== this.capture.action) this.keyAsk = { action: this.capture.action, chord, other };
      else this.saveKey(this.capture.action, chord, false, cx);
      cx.notify();
      return;
    }
    // A focused text field (a setting) keeps Esc from Herdr: close the dialog here.
    if (e.key === "escape" && props()?.overlay) {
      closeOverlay(props().overlay);
      cx.stop_propagation();
      return;
    }
    // Esc closes the dialog before the mod sees it: Backspace and ← go back from a README.
    if (this.readme && (e.key === "backspace" || e.key === "left")) {
      this.readme = null;
      cx.notify();
      return;
    }
    if (this.shownTab() !== "update") return;
    const n = Number(e.key);
    if (Number.isInteger(n) && n >= 1 && n <= 9 && this.agents?.[n - 1]) this.launch(this.agents[n - 1], cx);
  }

  // ---------------------------------------------------------------------------
  // Drawing

  render(cx) {
    if (!this.dialog && window()?.visible !== false) {
      if (this.readDue) { this.readDue = false; this.readLocal(cx); }
      if (this.checkDue) { this.checkDue = false; this.check(cx, false); }
    }
    return this.dialog ? this.renderDialog(theme()) : this.renderStatus(theme());
  }

  /** The status row item: same bar look as workspace-status (chrome fill, top border, 11.8 px text). */
  renderStatus(t) {
    const s = state();
    const local = this.local ?? 0;
    const update = this.local != null && updateAvailable(local);
    const button = h_flex().id("mu-open").h(20).px(6).gap(6).items_center().rounded(5).cursor_pointer()
      .on_click(() => run("mod.open", { name: MOD }));
    const bar = h_flex().id("mods-hub").size_full().pr(14).items_center().justify_end()
      .bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8);
    if (update) {
      return bar.child(button.px(8).bg(tint(t.accent)).text_color(t.accent).font_medium()
        .hover((st) => st.bg(t.accent).text_color(t.accent_foreground))
        .tooltip(`Version ${s.remote} of the Herdr mods is available (your last setup run: ${local || "none recorded"}). Click to choose an agent.`)
        .child(svg(icon("update")).size(12))
        .child("Update mods"));
    }
    const third = this.thirdUpdates();
    const thirdTip = third.length ? ` Third-party updates: ${third.join(", ")} (Mods tab).` : "";
    const tip = (s.error ? `Could not check GitHub: ${s.error}` : `Herdr mods: setup version ${local || "none recorded"}. Click to open PowerMods.`) + thirdTip;
    return bar.child(button.text_color(t.dim)
      .hover((st) => st.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .child(svg(icon(this.checking ? "refresh" : "check")).size(12))
      .child(local ? `mods v${local}` : "mods")
      // Third-party updates: a small count in the accent color; the kit's "Update mods" button stays for the kit.
      .when(third.length > 0, (el) => el.child(div().text_color(t.accent).font_medium().child(`↑${third.length}`))));
  }

  renderDialog(t) {
    const s = state();
    const local = this.local ?? 0;
    const update = this.local != null && updateAvailable(local);
    const yours = local ? `version ${local}` : "none recorded";

    let status;
    let statusColor = t.muted;
    if (this.checking && s.remote == null) status = "Checking GitHub…";
    else if (s.remote == null) {
      status = `Could not check GitHub${s.error ? `: ${s.error}` : "."}`;
      statusColor = t.blocked;
    } else if (update) {
      status = `Version ${s.remote} is available. Your last setup run: ${yours}.`;
      statusColor = t.foreground;
    } else if (s.remote > local && s.remote === s.skipped) status = `You skipped version ${s.remote}. Your last setup run: ${yours}.`;
    else status = `You have the newest version (${s.remote}).`;

    const agents = this.agents;
    const note = (text) => div().text_size(12).text_color(t.dim).child(text);
    const rows = agents == null ? [note("Looking for installed agents…")]
      : agents.length === 0 ? [note("No installed agent found. Herdr lists the agents of programs.json that have a \"run\" entry.")]
      : agents.slice(0, 9).map((a, i) => {
        const busy = this.busy === a.key;
        return h_flex().id(`mu-agent-${a.key}`).w_full().h(40).px(10).gap(10).items_center().rounded(6)
          .cursor_pointer().hover((st) => st.bg(t.hover))
          .when(busy, (el) => el.bg(t.selected))
          .on_click((_e, cx) => this.launch(a, cx))
          .child(programTile(t, a, 26))
          .child(div().flex_1().truncate().child(a.name))
          .child(div().text_size(11.5).text_color(t.dim).child(busy ? "Starting…" : String(i + 1)));
      });
    const list = v_flex().w_full().gap(2).children(rows);

    const tab = this.shownTab();
    const tabButton = (key, label) => {
      const on = tab === key;
      return h_flex().id(`mu-tab-${key}`).h(28).px(12).items_center().cursor_pointer().text_size(12.5)
        .border_b(2).border_color(on ? t.accent : t.popover)
        .text_color(on ? t.foreground : t.muted).when(on, (el) => el.font_medium())
        .hover((st) => st.text_color(t.foreground))
        .on_click((_e, cx) => { this.thirdUpdate = null; this.selectTab(key, cx); })
        .child(label);
    };
    const tabs = h_flex().w_full().gap(4).border_b(1).border_color(t.border)
      .children(shownTabs().map(([key, label]) => tabButton(key, label)));

    const footButton = (id, label, onClick) =>
      h_flex().id(id).h(28).px(12).items_center().rounded(6).cursor_pointer().text_size(12.5)
        .border_1().border_color(t.border).text_color(t.foreground)
        .hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => onClick(cx))
        .child(label);

    return v_flex().id("mods-hub-dialog").w_full().p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(13)
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.onKey(e, cx))
      .child(h_flex().gap(8).items_center()
        .child(svg(icon("hub")).size(18).text_color(update ? t.accent : t.muted))
        .child(div().text_size(15).font_medium().child("PowerMods")))
      .child(div().text_color(statusColor).child(status))
      .child(tabs)
      .when(tab === "mods", (el) => el.child(this.readme ? this.renderReadme(t) : this.renderMods(t)))
      .when(tab === "settings", (el) => el.child(this.renderSettings(t)))
      .when(tab === "worktrees", (el) => el.child(renderWorktrees(t, this)))
      .when(tab === "update" && !!this.thirdUpdate, (el) => el
        .child(div().text_size(12).text_color(t.dim).child(
          `The agent that you choose updates only the third-party mod ${this.thirdUpdate}, with the rules of SETUP-PROMPT.md: `
          + "it backs up the folder, asks you before it replaces a file that you changed, applies the kit's patches again "
          + "and records the new version."))
        .child(h_flex().gap(8).items_center()
          .child(div().text_size(12).font_medium().text_color(t.muted).child(`Choose an agent to update ${this.thirdUpdate}:`))
          .child(div().flex_1())
          .child(textButton(t, "mu-third-cancel", "Update the kit instead", (cx) => { this.thirdUpdate = null; cx.notify(); }))))
      .when(tab === "update" && !this.thirdUpdate, (el) => el
        .child(div().text_size(12).text_color(t.dim).child(
          "The agent that you choose gets the prompt of SETUP-PROMPT.md in a new space. "
          + "It installs the new mods and updates the ones that you did not change. "
          + "It asks you before it replaces a file that exists."))
        .child(div().text_size(12).font_medium().text_color(t.muted)
          .child(update ? "Choose an agent to update the mods:" : "Choose an agent to run the setup again:")))
      .when(tab === "update", (el) => el
        .child(list)
        .when(!!this.launchError, (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.launchError))))
      .when(tab === "news", (el) => el.child(this.renderNotes(t, local, s.remote)))
      .child(h_flex().w_full().pt(4).gap(8).items_center()
        .child(footButton("mu-check", this.checking ? "Checking…" : "Check now", (cx) => {
          this.check(cx, true);
          if (tab === "mods") this.loadMods(cx);
        }))
        .child(div().flex_1())
        .when(update, (el) => el.child(footButton("mu-skip", `Skip version ${s.remote}`, (cx) => this.skip(cx))))
        .child(footButton("mu-close", "Close", () => this.close())));
  }

  /** The Mods tab: origin chips, a line about the record, and 1 row per mod (a click shows the details). */
  renderMods(t) {
    const box = v_flex().id("mh-mods").w_full().h(330).rounded(6).bg(t.background).border_1().border_color(t.border)
      .overflow_y_scrollbar();
    const message = (text, color = t.dim) => box.child(div().p(12).text_size(12).text_color(color).child(text));
    if (this.mods == null) return message("Reading the mods folder…");
    if (this.modsError && !this.mods.length) return message(`Could not read the mods folder: ${this.modsError}`, t.blocked);

    const counts = Object.fromEntries(ORIGINS.map(([k]) => [k, this.mods.filter((m) => m.origin === k).length]));
    const chip = ([key, label]) => {
      const on = this.filter === key;
      return h_flex().id(`mh-f-${key}`).h(24).px(9).gap(6).items_center().rounded(6).cursor_pointer().text_size(12)
        .bg(on ? t.raised : t.popover).border_1().border_color(on ? t.border : t.popover)
        .text_color(on ? t.foreground : t.muted).hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => { this.filter = key; this.filterSet = true; this.openMod = null; cx.notify(); })
        .child(label)
        .child(div().text_size(10.5).text_color(t.dim).child(String(counts[key])));
    };

    const r = this.record;
    const thirdLine = () => {
      const tp = state().third ?? {}, n = this.thirdUpdates().length;
      const when = tp.checkedAt ? `GitHub checked ${new Date(tp.checkedAt).toLocaleString()}` : "GitHub not checked yet";
      return `${n ? `${n} update${n === 1 ? "" : "s"} on GitHub. ` : ""}${when} (once a day; Check now asks again).`;
    };
    const recordLine = this.filter === "third" ? thirdLine() : !r ?"No setup run recorded. Run the setup (Update tab) to check the kit mods for local changes."
      : r.files ? `Setup version ${r.version ?? "?"}${r.commit ? ` · commit ${String(r.commit).slice(0, 7)}` : ""}. Local changes are compared with that commit.`
      : `Setup version ${r.version ?? "?"}. The record has no file hashes: run the setup again to check for local changes.`;

    const shown = this.mods.filter((m) => m.origin === this.filter);
    const rows = shown.length ? shown.map((m) => this.modRow(t, m))
      : [div().p(12).text_size(12).text_color(t.dim).child("No mod of this kind is installed.")];
    return v_flex().w_full().gap(8)
      .child(h_flex().w_full().gap(4).flex_wrap().children(ORIGINS.map(chip)))
      .child(div().text_size(11.5).text_color(t.dim).child(recordLine))
      .child(box.children(rows));
  }

  /** 1 row of the Mods tab. */
  modRow(t, m) {
    const open = this.openMod === m.name;
    const ch = this.changes.get(m.name);
    const nChanged = ch ? ch.changed.length + ch.missing.length : 0;
    const third = m.origin === "third" ? thirdStatus(m.name, this.record) : null;
    const dot = m.errors.length ? t.blocked
      : third === "update" ? t.accent
      : nChanged ? t.ansi3
      : (m.origin === "kit" && ch) || third === "current" ? t.ansi2
      : t.dim;
    const pill = (label, color) => h_flex().h(18).px(6).flex_none().items_center().rounded(5).text_size(10.5)
      .bg(tint(color, "22")).text_color(color).child(label);
    const line = (label, value, color = t.muted) => h_flex().w_full().gap(6).text_size(11.5)
      .child(div().w(70).flex_none().text_color(t.dim).child(label))
      .child(div().flex_1().min_w(0).text_color(color).child(value));

    // A kit mod has an on/off switch; a part of another mod goes with it (see onoff.js).
    const switchable = canTurnOff(m), on = m.origin !== "kit" || isOn(m);
    const owner = m.partOf ? this.mods.find((x) => x.name === m.partOf) : null;
    const onOff = switchable
      ? div().id(`mh-on-${m.name}`).flex_none()
        .tooltip(on ? `${m.name} is on. Click to turn it off: its buttons and blocks go away, nothing is deleted.` : `${m.name} is off. Click to turn it on.`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(toggle(t, `mh-on-${m.name}-sw`, on, (cx) => { cx.stop_propagation(); setOn(m, !on, this.mods); cx.notify(); }))
      : null;

    const head = h_flex().id(`mh-row-${m.name}`).w_full().h(34).px(10).gap(8).items_center().cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .on_click((_e, cx) => { this.openMod = open ? null : m.name; cx.notify(); })
      .child(div().size(8).flex_none().rounded(4).bg(on ? dot : t.dim))
      .child(div().flex_none().font_medium().text_color(on ? t.foreground : t.dim).child(m.name))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(m.title && m.title !== m.name ? m.title : ""))
      .when(!on, (el) => el.child(pill("off", t.dim)))
      .when(m.errors.length > 0, (el) => el.child(pill("error", t.blocked)))
      .when(third === "update", (el) => el.child(pill("update", t.accent)))
      .when(nChanged > 0, (el) => el.child(pill(`${nChanged} changed`, t.ansi3)))
      .when(Boolean(m.app), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(m.app)))
      .when(Boolean(onOff), (el) => el.child(onOff))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(open ? "▾" : "▸"));

    const details = v_flex().w_full().px(26).pb(10).gap(4)
      .when(Boolean(m.description), (el) => el.child(div().pb(2).text_size(12).text_color(t.muted).child(m.description)))
      .when(switchable && !on, (el) => el.child(line("State", "Off. Its buttons and blocks are hidden and it does no work. Turn it on with the switch.", t.ansi3)))
      .when(Boolean(m.partOf), (el) => el.child(line("State", `Part of ${m.partOf}: it goes on and off with it${owner ? (isOn(owner) ? " (on now)." : " (off now).") : "."}`)))
      .when(m.origin === "kit" && !switchable && !m.partOf, (el) => el.child(line("State", m.required ? "Always on: other mods of the kit need it." : "Always on: it draws a bar of the layouts or this dialog.", t.dim)))
      .when(m.origin === "kit", (el) => {
        if (ch === undefined) return el.child(line("Files", "Checking…", t.dim));
        if (ch === null) return el.child(line("Files", "No hashes in the setup record for this mod.", t.dim));
        const none = !ch.changed.length && !ch.missing.length && !ch.added.length;
        return el
          .when(none, (x) => x.child(line("Files", "Same as the setup run.", t.ansi2)))
          .when(ch.changed.length > 0, (x) => x.child(line("Changed", ch.changed.join(", "), t.ansi3)))
          .when(ch.missing.length > 0, (x) => x.child(line("Missing", ch.missing.join(", "), t.blocked)))
          .when(ch.added.length > 0, (x) => x.child(line("Only here", ch.added.join(", "))));
      })
      .when(m.origin === "herdr", (el) => el.child(line("Origin", "Installed by Herdr. Herdr updates it.")))
      .when(m.origin === "third", (el) => this.thirdDetails(el, t, m, ch, line))
      .when(m.origin === "manual", (el) => el.child(line("Origin", "Not from this kit, a known third party or Herdr.")))
      .children(m.errors.map((er) => line(er.file, er.text || "(empty)", t.blocked)))
      .when(m.origin === "kit" && Boolean(m.app), (el) => el.child(h_flex().pt(4)
        .child(h_flex().id(`mh-readme-${m.name}`).h(24).px(10).items_center().rounded(6).cursor_pointer().text_size(12)
          .border_1().border_color(t.border).text_color(t.foreground).hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => this.showReadme(m, cx))
          .child(`README of ${m.app}`))));

    return v_flex().w_full().flex_none().border_b(1).border_color(t.border)
      .child(head)
      .when(open, (el) => el.child(details));
  }

  /**
   * The details of a third-party mod: its origin, the version that the setup
   * recorded, the newest version on GitHub, the files that changed since the
   * setup run, and the Update and Compare buttons.
   */
  thirdDetails(el, t, m, ch, line) {
    const rec = this.record?.third?.[m.name], st = thirdStatus(m.name, this.record);
    const third = state().third ?? {}, latest = third.latest?.[m.name], error = third.errors?.[m.name];
    const commit = (c) => `${c.sha ?? c.commit ?? ""}`.slice(0, 7) + ` · ${day(c.date)} · ${c.title ?? ""}`;
    const url = compareUrl(m.name, this.record);
    const button = (id, label, fn, tone) => textButton(t, id, label, fn, { tone });
    return el
      .child(line("Origin", m.readme))
      .child(line("Installed", rec?.commit ? commit(rec) : "Version not recorded. Run the setup (Update tab) to record it.", rec?.commit ? t.muted : t.dim))
      .child(line("On GitHub", latest ? commit(latest) : error ? `Could not check: ${error}` : "Checking…",
        st === "update" ? t.accent : error && !latest ? t.blocked : t.muted))
      .when(st === "current", (x) => x.child(line("Status", "Up to date.", t.ansi2)))
      .when(st === "update", (x) => x.child(line("Status", "A newer version is on GitHub.", t.accent)))
      // Files that were not as in that commit when the setup ran: the kit's patches, or changes of yours.
      .when(Boolean(rec?.differs?.length), (x) => x.child(line("Not upstream", `${rec.differs.join(", ")} (at the setup run)`, t.dim)))
      .when(Boolean(ch?.changed.length), (x) => x.child(line("Changed", `${ch.changed.join(", ")} (after the setup run)`, t.ansi3)))
      .when(Boolean(ch?.missing.length), (x) => x.child(line("Missing", ch.missing.join(", "), t.blocked)))
      .child(h_flex().pt(4).gap(6)
        .when(st === "update" || st === "unrecorded", (x) => x.child(button(`mh-third-up-${m.name}`,
          st === "update" ? "Update with an agent" : "Update and record with an agent", (cx) => this.askThirdUpdate(m.name, cx), "primary")))
        .when(Boolean(url) && st === "update", (x) => x.child(button(`mh-third-cmp-${m.name}`, "Compare on GitHub", () => openUrl(url))))
        .child(button(`mh-third-page-${m.name}`, "Open on GitHub", () => openUrl(m.readme))));
  }

  /** The Settings tab: the sections at the left, the fields of the chosen section at the right. */
  renderSettings(t) {
    const frame = h_flex().w_full().h(324).rounded(6).bg(t.background).border_1().border_color(t.border).overflow_hidden();
    const message = (text, color = t.dim) => frame.child(div().p(12).text_size(12).text_color(color).child(text));
    if (this.mods == null) return message("Reading the mods folder…");
    const list = this.sections();
    if (!list.length) return message("No installed kit mod has settings. Run the setup (Update tab) to get the newest mods.");
    const found = this.filtered(list);
    const total = list.reduce((n, s) => n + s.fields.length, 0);
    const hits = found ? found.reduce((n, s) => n + s.found.length, 0) : total;
    const searchRow = h_flex().id("mh-filter").w_full().h(30).px(10).gap(8).flex_none().items_center().rounded(7)
      .bg(t.popover).border_1().border_color(this.query ? t.accent : t.input).cursor_text()
      .child(Input.new(this.search).h_full().flex_1().min_w(0).text_size(12))
      .child(div().flex_none().text_size(11.5).text_color(t.dim).child(found ? `${hits}/${total}` : `${total}`))
      .when(Boolean(this.query), (el) => el.child(div().id("mh-filter-clear").flex_none().px(4).cursor_pointer().text_size(13)
        .text_color(t.muted).hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.search.set_value(""); this.query = ""; cx.notify(); })
        .child("×")));
    const wrap = (el) => v_flex().w_full().gap(6).child(searchRow).child(el);
    if (found) return wrap(this.renderFound(t, frame, found));
    const shown = this.shownSection(list);
    const nav = v_flex().id("mh-sections").w(150).flex_none().h_full().p(4).gap(2).border_r(1).border_color(t.border)
      .overflow_y_scrollbar()
      .children(list.map((s) => {
        const on = s.id === shown.id;
        return h_flex().id(`mh-sec-${s.id}`).w_full().h(28).px(8).flex_none().items_center().rounded(5).cursor_pointer()
          .text_size(12.5).bg(on ? t.selected : t.background).text_color(on ? t.foreground : t.muted)
          .when(on, (el) => el.font_medium())
          .hover((st) => st.bg(on ? t.selected : t.hover))
          .on_click((_e, cx) => this.selectSection(s.id, cx))
          .child(div().truncate().child(s.label));
      }));
    const body = v_flex().id(`mh-fields-${shown.id}`).flex_1().min_w(0).h_full().px(14).pb(10).overflow_y_scrollbar()
      .children(shown.fields.map((f, i) => this.fieldRow(t, shown.id, f, i)))
      // The credit of kit.json: the work that the mod is based on, with a link to it.
      .when(Boolean(shown.credit), (el) => el.child(h_flex().w_full().flex_none().pt(10).gap(8).items_center().text_size(11.5).text_color(t.dim)
        .child(div().flex_1().min_w(0).child(shown.credit.text))
        .when(Boolean(shown.credit.url), (r) => r.child(div().id(`mh-credit-${shown.id}`).flex_none().cursor_pointer().text_color(t.accent)
          .hover((s) => s.opacity(0.8)).on_click(() => openUrl(shown.credit.url)).child("Open ↗")))));
    return wrap(frame.child(nav).child(body));
  }

  /**
   * The Settings tab while the filter is on: the sections with matches at the left (a click shows
   * the whole section), and the matching fields of all sections, under the name of their section.
   */
  renderFound(t, frame, found) {
    if (!found.length) return frame.child(div().p(12).text_size(12).text_color(t.dim).child("No setting matches the filter."));
    const nav = v_flex().id("mh-found-sections").w(150).flex_none().h_full().p(4).gap(2).border_r(1).border_color(t.border)
      .overflow_y_scrollbar()
      .children(found.map((s) => h_flex().id(`mh-found-sec-${s.id}`).w_full().h(28).px(8).gap(6).flex_none().items_center().rounded(5)
        .cursor_pointer().text_size(12.5).text_color(t.muted).hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => this.selectSection(s.id, cx))
        .child(div().flex_1().min_w(0).truncate().child(s.label))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(String(s.found.length)))));
    const body = v_flex().id(`mh-found-${this.query}`).flex_1().min_w(0).h_full().px(14).pb(10).overflow_y_scrollbar()
      .children(found.map((s) => v_flex().w_full().flex_none()
        .child(div().pt(10).pb(2).text_size(11).font_medium().text_color(t.accent).child(s.label))
        .children(s.found.map(({ f, i }) => this.fieldRow(t, s.id, f, i)))));
    return frame.child(nav).child(body);
  }

  /** 1 field: the label and the hint at the left, the control at the right (or below, for the wide ones). */
  fieldRow(t, section, f, i) {
    const id = this.fieldId(section, f, i);
    const wide = ["folder-list", "folder-map", "key", "text", "enum"].includes(f.type);
    const control = this.fieldControl(t, id, f);
    return v_flex().w_full().flex_none().py(9).gap(6).border_b(1).border_color(t.border)
      .child(h_flex().w_full().gap(12).items_center()
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(12.5).child(f.label))
          .when(Boolean(f.hint), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(f.hint))))
        .when(!wide, (el) => el.child(control)))
      .when(wide, (el) => el.child(control));
  }

  fieldControl(t, id, f) {
    switch (f.type) {
      case "bool": {
        const on = readField(f);
        return toggle(t, id, on, (cx) => { writeField(f, !on); cx.notify(); });
      }
      case "enum":
        return segmented(t, id, f.options ?? [], readField(f), (v, cx) => {
          writeField(f, v);
          const sound = (f.options ?? []).find((o) => o.value === v)?.sound;
          if (typeof sound === "string" && sound) { try { playSound(sound); } catch {} }
          cx.notify();
        });
      case "number": {
        const v = readField(f), step = f.step ?? 1, scale = f.scale ?? 1;
        const label = `${Math.round((v / scale) * 100) / 100}${f.unit ? ` ${f.unit}` : ""}`;
        return stepper(t, id, label, (cx) => { writeField(f, v - step); cx.notify(); }, (cx) => { writeField(f, v + step); cx.notify(); });
      }
      case "text": {
        // prepareInputs() makes the state; render must not create it.
        const input = this.inputs.get(id);
        if (!input) return div().text_size(12).text_color(t.dim).child("Loading…");
        return h_flex().id(`${id}-box`).w_full().h(30).px(10).items_center().rounded(7).bg(t.popover).border_1()
          .border_color(t.input).cursor_text()
          .child(Input.new(input).h_full().flex_1().min_w(0).text_size(12));
      }
      case "folder-list": {
        const list = readField(f);
        return v_flex().w_full().gap(4)
          .children(list.map((p, i) => h_flex().w_full().h(30).px(8).gap(8).items_center().rounded(6)
            .bg(t.popover).border_1().border_color(t.border)
            .child(div().flex_1().min_w(0).truncate().text_size(12).child(p.replace(/\//g, appHome().includes("\\") ? "\\" : "/")))
            .child(textButton(t, `${id}-rm-${i}`, "Remove", (cx) => {
              writeField(f, list.filter((x) => sameFolder(x) !== sameFolder(p)));
              cx.notify();
            }))))
          .when(!list.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No folder.")))
          .child(h_flex().pt(2).child(textButton(t, `${id}-add`, "Add folder…", (cx) => this.addFolder(f, cx), { tone: "primary" })));
      }
      case "folder-map": {
        const rows = readField(f);
        const input = this.inputs.get(id);
        const native = (p) => p.replace(/\//g, appHome().includes("\\") ? "\\" : "/");
        return v_flex().w_full().gap(4)
          .children(rows.map((r, i) => h_flex().w_full().min_h(30).px(8).gap(8).items_center().rounded(6)
            .bg(t.popover).border_1().border_color(t.border)
            .child(div().w(150).flex_none().truncate().text_size(12).font_medium().child(r.name))
            .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(native(r.folder)))
            .child(textButton(t, `${id}-rm-${i}`, "Remove", (cx) => {
              writeField(f, rows.filter((x) => x.name.toLowerCase() !== r.name.toLowerCase()));
              cx.notify();
            }))))
          .when(!rows.length, (el) => el.child(div().text_size(12).text_color(t.dim).child("No row.")))
          .child(h_flex().w_full().pt(2).gap(8).items_center()
            .child(input
              ? h_flex().id(`${id}-box`).flex_1().min_w(0).h(30).px(10).items_center().rounded(7).bg(t.popover).border_1()
                .border_color(t.input).cursor_text().child(Input.new(input).h_full().flex_1().min_w(0).text_size(12))
              : div().flex_1().text_size(12).text_color(t.dim).child("Loading…"))
            .child(textButton(t, `${id}-add`, "Add folder…", (cx) => this.addMapRow(f, id, cx), { tone: "primary" })));
      }
      case "key": {
        const bound = boundKeys(f.action);
        const waiting = this.capture?.id === id;
        const ask = waiting && this.keyAsk ? this.keyAsk : null;
        const row = h_flex().w_full().gap(6).items_center().flex_wrap();
        if (ask) {
          return v_flex().w_full().gap(6).p(8).rounded(6).bg(tint(t.blocked, "14")).border_1().border_color(tint(t.blocked, "55"))
            .child(div().text_size(12).text_color(t.foreground).child(`${prettyKeys(ask.chord)} runs “${ask.other}” now.`))
            .child(h_flex().gap(6)
              .child(textButton(t, `${id}-replace`, "Replace", (cx) => this.saveKey(ask.action, ask.chord, true, cx), { tone: "danger" }))
              .child(textButton(t, `${id}-cancel`, "Cancel", (cx) => { this.capture = null; this.keyAsk = null; cx.notify(); })));
        }
        if (waiting) {
          return row
            .child(div().h(24).px(10).flex().items_center().rounded(6).text_size(12).text_color(t.accent)
              .border_1().border_color(t.accent).bg(tint(t.accent, "14")).child("Press the new keys…"))
            .child(textButton(t, `${id}-cancel`, "Cancel", (cx) => { this.capture = null; cx.notify(); }))
            .when(Boolean(this.keyError), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(this.keyError)));
        }
        return row
          .children(bound.length ? bound.map((k) => kbd(t, prettyKeys(k))) : [div().text_size(12).text_color(t.dim).child("No shortcut")])
          .child(textButton(t, `${id}-change`, "Change", (cx) => {
            this.capture = { id, action: f.action };
            this.keyAsk = null;
            this.keyError = null;
            this.handle.focus();
            cx.notify();
          }));
      }
      case "action":
        return textButton(t, id, f.button ?? "Open", () => {
          try {
            if (f.overlay) openOverlay({ kind: "dialog", ...f.overlay });
            else run(f.command, f.args ?? {});
          } catch (e) { notify({ title: "The command failed", body: errorText(e), level: "error" }); }
        });
      default:
        return div();
    }
  }

  /** The README of an app folder, in place of the list, with a back button. */
  renderReadme(t) {
    const rd = this.readme;
    const body = rd.loading ? "*Loading…*" : rd.error ? `*Could not download the README: ${rd.error}*` : rd.text;
    const id = `mh-readme-${rd.app}-${String(body).length}`;
    return v_flex().w_full().gap(8)
      .child(h_flex().w_full().gap(8).items_center()
        .child(h_flex().id("mh-back").h(24).px(10).items_center().rounded(6).cursor_pointer().text_size(12)
          .border_1().border_color(t.border).hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => { this.readme = null; cx.notify(); })
          .child("← Back"))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(`${rd.app}/README.md · Backspace goes back`)))
      .child(div().w_full().h(330).p(12).rounded(6).bg(t.background).border_1().border_color(t.border).text_size(12.5)
        .child(TextView.markdown(id, body).scrollable(true).selectable(true).size_full()));
  }

  /** The "What's new" tab: the notes of each version, newest first, in 1 scrollable box. */
  renderNotes(t, local, remote) {
    const versions = this.local == null ? [] : noteVersions(local, remote);
    const box = div().w_full().h(280).p(12).rounded(6).bg(t.background).border_1().border_color(t.border)
      .text_size(12.5).text_color(t.foreground);
    const message = (text, color = t.dim) => box.child(div().text_size(12).text_color(color).child(text));
    if (this.local == null || (remote == null && this.checking)) return message("Checking GitHub…");
    if (!versions.length) return message("Could not check GitHub, so the release notes are not known.", t.blocked);
    const parts = versions.map((n) => {
      const note = this.notes.get(n);
      const body = !note || note.loading ? "*Loading…*"
        : note.error ? `*Could not download the notes: ${note.error}*`
        : note.text ?? "*No notes for this version.*";
      return `## Version ${n}\n\n${body}`;
    });
    const markdown = parts.join("\n\n");
    // A new id when the text changes makes the view draw the new text.
    const id = `mu-notes-${versions.join("-")}-${markdown.length}`;
    return box.child(TextView.markdown(id, markdown).scrollable(true).selectable(true).size_full());
  }
}

/** The tile of a program from knownAgents(): its icon on its tile color. */
function programTile(t, program, size) {
  const glyph = Math.round(size * 0.56);
  const drawn = !program?.icon
    ? svg(icon("update")).size(glyph).text_color(t.foreground)
    : program.tint
      ? svg(program.icon).size(glyph).text_color(program.color ?? "#ffffff")
      : image(program.icon).size(glyph);
  return h_flex().size(size).flex_none().rounded(Math.round(size * 0.28)).items_center().justify_center()
    .bg(program?.tile ?? t.raised).border_1().border_color(tint("#ffffff", "14"))
    .child(drawn);
}
