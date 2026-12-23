// daily-log: what the person did in a day, for the team's Daily.
//
// The panel rebuilds the day from 2 sources and shows 1 card for each repository:
//   - the agent sessions of Claude Code and Codex (their session files), and
//   - Git: the person's commits of the day and, for today, the uncommitted changes.
// collect.ps1 reads both in 1 run (see its header); model.js groups the result.
// It opens as a Dock panel (dock/panels.json), as its own dialog (mod.open) or as a pane.
//
// Summarize (store.js, summary.js) asks a headless agent for the Daily notes of the day and writes
// them with the raw data to a markdown file for each day; a day with a file shows its saved summary.
//
// Settings (shared, read on every render): "daily-log.ignored" (repositories to leave out),
// "daily-log.headless" (also show sessions that a mod or an automation started), and in store.js
// "daily-log.agent", "daily-log.model" and "daily-log.folder".

import { View, div } from "gpui-kit";
import { theme, props, shared, setShared, panes, machines, checking, closeOverlay, nextCommand, notify, window, terminals, run } from "herdr";
import { buildDay, dayStart, shiftDay, ignoreList } from "./model.js";
import { panelView } from "./view.js";
import { demoData, DEMO_NOTES } from "./demo.js";
import { rawMarkdown, summaryPrompt, languageName, longDate } from "./summary.js";
import { engine, readSaved, summarize, openFile, readRecorder, collect } from "./store.js";

const MOD = "daily-log";
const KEY_IGNORED = "daily-log.ignored";
const KEY_HEADLESS = "daily-log.headless";
// A copy can stay alive between 2 openings (a Dock panel dialog): today is read again when it is older.
const STALE_MS = 5 * 60000;
// The folded cards (repository keys, "other", "notes"): UI state, in localStorage, so it stays.
const FOLD_KEY = "daily-log.folded";
const loadFolded = () => { try { const v = JSON.parse(localStorage.getItem(FOLD_KEY) ?? "[]"); return new Set(Array.isArray(v) ? v : []); } catch { return new Set(); } };

// The mods-hub can turn this mod off (shared "herdr-mods.disabled", a list of mod names). Then the mod draws
// nothing and closes its dialog. The bars hide its button.
const kitOff = () => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes(MOD); };
const offView = () => { const o = props()?.overlay; if (o) closeOverlay(o); return div(); };
const dialogId = () => props()?.overlay ?? shared("kanban.panelDialog")?.id ?? null;

/** The machine of a terminal address: "notebook/t7" → "notebook", "t7" → null (this computer). */
const machineOf = (address) => (typeof address === "string" && address.includes("/") ? address.slice(0, address.indexOf("/")) : null);

/** The folders to check on a machine (null: this computer): its repo-launcher repositories and the folders of its open terminals. */
function knownFolders(machine) {
  const out = new Set();
  for (const r of shared("repo-launcher.cache")?.repos ?? []) if ((r?.machine ?? null) === machine && typeof r?.path === "string") out.add(r.path);
  for (const p of panes() ?? []) if (p?.terminal && machineOf(p.terminal) === machine && typeof p.cwd === "string" && p.cwd) out.add(p.cwd);
  return [...out];
}

/** The other machines of Herdr (not the temporary ones): [{ name, unavailable }]. */
function otherMachines() {
  return (machines() ?? []).filter((m) => m?.name).map((m) => ({ name: m.name, unavailable: m.layout === "unavailable" }));
}

export default class DailyLog extends View {
  init(_props, cx) {
    this.start = dayStart(Date.now());
    this.data = new Map(); // day start → { json, at, error }
    this.loading = new Set(); // day starts being read
    this.tried = new Map(); // day start → the time of the last read, good or failed (for the stale check)
    this.rec = {}; // the recorder of powermods-core: session id → { tab, space, terminal, ... }
    this.open = new Set(); // sessions with their details shown
    this.folded = loadFolded(); // cards that show only their header
    this.saved = new Map(); // day start → { summary, meta, path } from the day file, or null
    this.summarizing = new Set(); // day starts with a summary on the way
    this.summaryError = new Map(); // day start → the last error of Summarize
    this.keys = cx.focus_handle();
    this.demo = false; // example data instead of the real day (daily-log.demo)
    if (checking()) return;
    this.load(cx, this.start);
    // Commands for keys and tests: herdr-app do daily-log.prev | next | today | refresh | summarize | fold | demo.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "prev") this.go(-1, cx);
        else if (c === "next") this.go(1, cx);
        else if (c === "today") this.today(cx);
        else if (c === "refresh") this.load(cx, this.start, true);
        else if (c === "demo") this.demo = !this.demo;
        else if (c === "summarize") this.summarize(cx);
        else if (c === "fold") {
          const day = this.dayOf(this.start);
          const keys = day ? [...(this.saved.get(this.start)?.summary || this.demo ? ["notes"] : []), ...day.groups.map((g) => g.key), ...(day.other.length ? ["other"] : [])] : [];
          if (keys.length) this.fold(keys, cx);
        }
        cx.notify();
      }
    });
  }

  isToday() {
    return this.start === dayStart(Date.now());
  }

  go(days, cx) {
    const next = shiftDay(this.start, days);
    if (next > dayStart(Date.now())) return;
    this.start = next;
    this.load(cx, next);
    cx.notify();
  }

  today(cx) {
    this.start = dayStart(Date.now());
    this.load(cx, this.start);
    cx.notify();
  }

  /** Reads the day file of a day, for its saved summary (once, or again with force), and the recorder. */
  loadSaved(cx, start, force = false) {
    cx.spawn(async (cx) => { this.rec = await readRecorder(); cx.notify(); });
    if (!force && this.saved.has(start)) return;
    cx.spawn(async (cx) => {
      let saved = null;
      try { saved = await readSaved(start); } catch { saved = null; }
      this.saved.set(start, saved);
      cx.notify();
    });
  }

  /**
   * Reads a day on every machine, unless it is in memory (force: read it again). Each machine runs
   * its collector (store.js) at the same time; the panel shows each part when it comes.
   * this.data: day start → { parts: Map(machine → { json, error }), at }.
   */
  load(cx, start, force = false) {
    this.loadSaved(cx, start, force);
    if (this.loading.has(start) || (!force && this.data.has(start))) return;
    this.loading.add(start);
    this.tried.set(start, Date.now());
    const end = shiftDay(start, 1);
    const today = start === dayStart(Date.now());
    const old = this.data.get(start);
    const entry = { parts: new Map(old?.parts ?? []), at: old?.at ?? null };
    const list = [{ name: null, unavailable: false }, ...otherMachines()];
    let left = list.length;
    for (const m of list) {
      cx.spawn(async (cx) => {
        try {
          if (m.unavailable) throw new Error("not reachable");
          entry.parts.set(m.name, { json: await collect(m.name, start, end, today, knownFolders(m.name)), error: null });
        } catch (e) {
          // A failed read keeps the last data of that machine and shows why.
          entry.parts.set(m.name, { json: entry.parts.get(m.name)?.json ?? null, error: String(e?.message ?? e) });
        }
        this.data.set(start, entry);
        if (--left === 0) { entry.at = Date.now(); this.loading.delete(start); }
        cx.notify();
      });
    }
  }

  /** The day as the panel shows it (the settings applied), or null before the first read. */
  dayOf(start) {
    const parts = this.demo
      ? [{ machine: null, json: demoData(start) }]
      : [...(this.data.get(start)?.parts ?? new Map())].filter(([, p]) => p.json).map(([machine, p]) => ({ machine, json: p.json }));
    if (!parts.length) return null;
    // The tab and the space of each session, from the recorder of powermods-core.
    const rec = this.demo ? {} : this.rec;
    const withTabs = parts.map(({ machine, json }) => ({ machine, json: { ...json, sessions: (json.sessions ?? []).map((s) => {
      const r = rec[s.id];
      return r ? { ...s, tab: r.tab ?? null, space: r.space ?? null, terminal: r.terminal ?? null } : s;
    }) } }));
    return buildDay(withTabs, {
      start, end: shiftDay(start, 1), today: start === dayStart(Date.now()),
      ignored: shared(KEY_IGNORED), headless: shared(KEY_HEADLESS) === true,
    });
  }

  /** Asks the agent for the Daily notes of the shown day and writes the day file. */
  summarize(cx) {
    const start = this.start;
    const day = this.dayOf(start);
    if (!day || this.summarizing.has(start) || this.demo) return;
    const today = start === dayStart(Date.now());
    const prompt = summaryPrompt(day, start, {
      language: languageName(shared("herdr-mods.lang")), today,
      style: shared("daily-log.style") === "detailed" ? "detailed" : "short",
      extra: typeof shared("daily-log.instructions") === "string" ? shared("daily-log.instructions") : "",
    });
    const raw = rawMarkdown(day, start, { today });
    this.summarizing.add(start);
    this.summaryError.delete(start);
    cx.spawn(async (cx) => {
      try {
        this.saved.set(start, await summarize(start, prompt, raw));
      } catch (e) {
        this.summaryError.set(start, String(e?.message ?? e));
      }
      this.summarizing.delete(start);
      cx.notify();
    });
  }

  /** The text that Copy puts on the clipboard: the summary, else the raw data. */
  copyText(start) {
    const saved = this.saved.get(start);
    if (saved?.summary) return `**Daily: ${longDate(start)}**\n\n${saved.summary}\n`;
    const day = this.dayOf(start);
    return day ? `**Daily: ${longDate(start)}**\n\n${rawMarkdown(day, start, { today: start === dayStart(Date.now()) })}\n` : "";
  }

  copy(cx) {
    const text = this.copyText(this.start);
    if (!text) return;
    cx.write_to_clipboard(text);
    notify({ title: "Daily Log", body: this.saved.get(this.start)?.summary ? "Copied the summary as markdown." : "Copied the day as markdown.", level: "info", timeout: 2500 });
  }

  /** Folds or unfolds 1 card; with a list, folds them all, or unfolds them all when all are folded. */
  fold(keys, cx) {
    const list = Array.isArray(keys) ? keys : [keys];
    const unfold = Array.isArray(keys) ? list.every((k) => this.folded.has(k)) : this.folded.has(keys);
    for (const k of list) { if (unfold) this.folded.delete(k); else this.folded.add(k); }
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...this.folded].slice(-300))); } catch { /* the state stays in memory */ }
    cx.notify();
  }

  toggle(key, cx) {
    if (this.open.has(key)) this.open.delete(key);
    else this.open.add(key);
    cx.notify();
  }

  hide(name) {
    const list = ignoreList(shared(KEY_IGNORED)).map((i) => i.raw);
    if (!list.some((x) => x.toLowerCase() === name.toLowerCase())) setShared(KEY_IGNORED, [...list, name].join(", "));
  }

  unhide(name) {
    const list = ignoreList(shared(KEY_IGNORED)).map((i) => i.raw).filter((x) => x.toLowerCase() !== name.toLowerCase());
    setShared(KEY_IGNORED, list.length ? list.join(", ") : null);
  }

  model() {
    const start = this.start;
    const end = shiftDay(start, 1);
    const isToday = this.isToday();
    const entry = this.demo ? { parts: new Map(), at: Date.now() } : this.data.get(start);
    const day = this.dayOf(start);
    // The machines that failed: this computer first ("Could not read the day"), then the others.
    const fails = [...(entry?.parts ?? new Map())].filter(([, p]) => p.error).map(([machine, p]) => ({ machine, error: p.error }));
    const saved = this.demo ? { summary: DEMO_NOTES, meta: "summary by Claude (haiku), example", path: null } : this.saved.get(start) ?? null;
    return {
      start, end, isToday, day,
      loading: !this.demo && this.loading.has(start),
      error: fails.find((f) => f.machine === null)?.error ? `Could not read the day: ${fails.find((f) => f.machine === null).error}` : null,
      machineErrors: fails.filter((f) => f.machine !== null),
      at: entry?.at ?? null,
      open: this.open,
      folded: this.folded,
      hidden: ignoreList(shared(KEY_IGNORED)).map((i) => i.raw),
      summary: {
        text: saved?.summary ?? null,
        meta: saved?.meta ?? null,
        path: saved?.path ?? null,
        running: this.summarizing.has(start),
        error: this.summaryError.get(start) ?? null,
        engine: engine().label,
        canRun: Boolean(day), // in demo the button looks as usual; summarize() does nothing there
      },
      ui: {
        go: (n, cx) => this.go(n, cx),
        today: (cx) => this.today(cx),
        refresh: (cx) => { this.load(cx, start, true); cx.notify(); },
        toggle: (key, cx) => this.toggle(key, cx),
        fold: (keys, cx) => this.fold(keys, cx),
        hide: (name) => this.hide(name),
        unhide: (name) => this.unhide(name),
        close: () => { const id = dialogId(); if (id) closeOverlay(id); },
        summarize: (cx) => { this.summarize(cx); cx.notify(); },
        copy: (cx) => this.copy(cx),
        openFile: () => { const p = this.saved.get(start)?.path; if (p) openFile(p); },
        openUrl: (url, cx) => cx.open_url(url),
        // The live terminal of a session: its recorded address, still live, with the same session.
        liveTerminal: (s) => (s.terminal && terminals().some((t) => t.address === s.terminal && t.state === "live" && t.labels?.["resume.session"] === s.id)) ? s.terminal : null,
        goTo: (terminal) => { run("pane.focus", { terminal }); const id = dialogId(); if (id) closeOverlay(id); },
      },
    };
  }

  /**
   * In a dialog (its own, or a Dock panel dialog), a click gives the panel the keyboard, so Esc
   * closes the dialog and ← → change the day.
   */
  keysOn(el) {
    return el.track_focus(this.keys)
      .on_mouse_down("left", () => { if (dialogId()) this.keys.focus(); })
      .on_key_down((e, cx) => {
        if (e.key === "escape") {
          const id = dialogId();
          if (id) { closeOverlay(id); cx.stop_propagation(); }
        } else if (e.key === "left") { this.go(-1, cx); cx.stop_propagation(); }
        else if (e.key === "right") { this.go(1, cx); cx.stop_propagation(); }
      });
  }

  render(cx) {
    if (kitOff()) return offView();
    // Today goes on: read it again when the data is old (also after midnight, for the new today).
    const now = dayStart(Date.now());
    // The time of the last try, not of the last good read: a failed read must not start again at once.
    if (!this.demo && !checking() && window()?.visible !== false && this.start === now && !this.loading.has(now)) {
      const tried = this.tried.get(now);
      if (!tried || Date.now() - tried > STALE_MS) this.load(cx, now, this.data.has(now));
    }
    return this.keysOn(panelView(theme(), this.model()));
  }
}

