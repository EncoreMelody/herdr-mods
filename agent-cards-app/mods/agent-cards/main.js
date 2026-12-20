// Agent cards: the agents list as cards, each with a small robot that acts out
// the agent's status. Working types on a laptop, idle sleeps, blocked waves
// for attention, done jumps, waiting watches an hourglass. A replacement for the shipped `agents` panel.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { agents, terminals, panes, spaces, machines, run, theme, layout, setAgentOrder, nextCommand, shared, setShared,
  openOverlay, readTextFile, appHome, hc, home, exec, window, checking } from "herdr";
import { stage, STYLES } from "./robot.js";
// A copy of kanban/waiting.js: it finds the Claude Code agents that wait for background work.
import { WaitingTracker } from "./waiting.js";
import { subagents } from "./tree.js";
import { ContextTracker, agentKind, normalizeThresholds, severityOf, formatContextTooltip } from "./context.js";
import { localDaemon } from "./daemon.js";
import { syncStyleSounds } from "./sounds.js";
import { RepoTracker } from "./repo.js";
import {
  reminderOf, hasActiveReminders, completeReminder, openReminderDialog,
  formatRemaining, formatOverdue, fallbackTickReminders,
} from "./reminders.js";

// The mods-hub setting "Animation": the style of the scene on each card.
const KEY_STYLE = "agent-cards.animation";
const animStyle = () => { const v = shared(KEY_STYLE); return STYLES.includes(v) ? v : "robot"; };

// The mods-hub setting "Needs you first": the agents that need you go to the top,
// and the other cards go to the bottom of the panel, under a line.
const KEY_NEEDS_YOU = "agent-cards.needsYouFirst";
const needsYouFirst = () => shared(KEY_NEEDS_YOU) === true;
// Context window usage meter settings (read on every render / timer tick for instant hub updates).
const KEY_CONTEXT = "agent-cards.contextUsage";
const KEY_CONTEXT_REMOTE = "agent-cards.contextRemote";
const KEY_CONTEXT_WARN = "agent-cards.contextWarnAt";
const KEY_CONTEXT_CRIT = "agent-cards.contextCritAt";
const contextUsageOn = () => shared(KEY_CONTEXT) !== false;
const contextRemoteOn = () => shared(KEY_CONTEXT_REMOTE) !== false;
const contextThresholds = () => normalizeThresholds(shared(KEY_CONTEXT_WARN), shared(KEY_CONTEXT_CRIT));
// Synchronized with kanban: addresses of agents hidden manually by the person.
const KEY_HIDDEN_AGENTS = "herdr-mods.hiddenAgents";
const hiddenAgentList = () => {
  const v = shared(KEY_HIDDEN_AGENTS);
  return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
};
const hiddenAgentSet = () => new Set(hiddenAgentList());
// True when the person turned a kit mod off in the mods-hub: tab-namer off, the cards show no pencil;
// kanban off, no duplicate button.
const modOff = (name) => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes(name); };
const namerOff = () => modOff("tab-namer");
const kanbanOff = () => modOff("kanban");

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar rail goes by its width, as in the shipped `agents` mod.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// Collapse/expand of the sidebar panels (`spaces` and `agents`) in `main-dock`.
const KEY_WEIGHTS = "sidebar.collapseWeights";
const COLLAPSED_PX = 38;
const isCollapsed = (id) => {
  const px = find(layout(), id)?.size?.px;
  return typeof px === "number" && px <= 48;
};
function toggleCollapse(selfId, otherId, collapsedPx) {
  const tree = layout();
  const self = find(tree, selfId);
  if (!self) return;
  const saved = { ...(shared(KEY_WEIGHTS) ?? {}) };
  if (isCollapsed(selfId)) {
    run("layout.resize", { id: selfId, weight: Number(saved[selfId]) > 0 ? Number(saved[selfId]) : 1 });
    return;
  }
  if (typeof self.size?.weight === "number" && self.size.weight > 0) {
    saved[selfId] = self.size.weight;
    setShared(KEY_WEIGHTS, saved);
  }
  if (typeof self.min === "number" && self.min > collapsedPx) {
    const clone = JSON.parse(JSON.stringify(tree));
    const node = find(clone, selfId);
    if (node) node.min = collapsedPx;
    run("layout.set", { layout: clone });
  }
  if (otherId && isCollapsed(otherId)) {
    run("layout.resize", { id: otherId, weight: Number(saved[otherId]) > 0 ? Number(saved[otherId]) : 1 });
  }
  run("layout.resize", { id: selfId, px: collapsedPx });
}

// An agent on another machine has the address "<machine>/<terminal>" (the demo gives `machine`).
const machineOf = (a) => a.machine ?? (a.address.includes("/") ? a.address.split("/")[0] : null);
// The color of the machine chip: one hue that no agent status uses.
const remoteColor = (t) => t.ansi5 || t.accent;

// Multi-select machine filter: persisted list of selected machine keys ("" = Local).
// Empty or absent means all machines are shown.
const KEY_MACHINES = "agent-cards.machines";
const machineKey = (m) => (m ? String(m) : "");
const machineLabel = (key) => (key ? key : "Local");

/** Applies a two-digit hex alpha to `#rrggbb` or `#rrggbbaa` theme colors. */
function withAlpha(color, aa) {
  if (typeof color !== "string") return color;
  if (/^#[0-9a-fA-F]{6}$/.test(color)) return color + aa;
  if (/^#[0-9a-fA-F]{8}$/.test(color)) {
    const a = Math.round((parseInt(color.slice(7, 9), 16) * parseInt(aa, 16)) / 255);
    return color.slice(0, 7) + a.toString(16).padStart(2, "0");
  }
  return color;
}

/** Returns the Set of selected machine keys, or null when All machines are active. */
function activeMachineFilter(avail) {
  const raw = shared(KEY_MACHINES);
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const availSet = new Set(avail);
  const filtered = raw.filter((k) => typeof k === "string" && availSet.has(k));
  if (filtered.length === 0 || filtered.length >= avail.length) return null;
  return new Set(filtered);
}

/** Toggles one machine in the filter: 1-click focus from All, multi-select afterwards. */
function toggleMachine(key, avail) {
  const current = activeMachineFilter(avail);
  if (current === null) {
    setShared(KEY_MACHINES, [key]);
    return;
  }
  const next = new Set(current);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  setShared(KEY_MACHINES, next.size === 0 || next.size >= avail.length ? [] : [...next]);
}

// "Waiting", as in the kanban mod: a Claude Code agent that shows as Done or Idle while background
// subagents or shell commands still run. The Herdr app does not report it: the mod reads the
// transcript (waiting.js). It uses the shared keys of kanban, so one switch and one "Not waiting"
// serve both mods.
const WAITING = "waiting";
const KEY_WAITING = "kanban.waiting"; // "on" | "off"; absent: on
const KEY_DISMISSED = "kanban.waiting.dismissed"; // { "<terminal>": turn }: agents the person sent back to Done/Idle
const waitingOn = () => shared(KEY_WAITING) !== "off";

const RANK = { blocked: 4, done: 3, working: 2, waiting: 1.5, idle: 1 };
// The frames of the working spinner, as terminal agents draw it.
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const LABEL = { working: "Working", idle: "Sleeping", blocked: "Needs you", done: "Done", waiting: "Waiting" };

// What a waiting agent waits for: "2 subagents · 1 command", or the description of the only job.
function waitText(wait) {
  const shells = wait.items.filter((p) => p.kind === "shell").length;
  const agents = wait.count - shells;
  const parts = [];
  if (agents > 0) parts.push(agents === 1 ? "1 subagent" : `${agents} subagents`);
  if (shells > 0) parts.push(shells === 1 ? "1 command" : `${shells} commands`);
  const first = wait.items[0]?.description;
  if (first && wait.count === 1) parts.push(first);
  return parts.join(" · ");
}

const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();

// The pane that names a tab: its first agent, else its focused terminal, else its first terminal.
function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

// A tab nobody named takes the agent's own title when the title tells something.
function tabTitle(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  const telling = live && live !== prog && !/^[~/]|^[A-Za-z]:\\/.test(live) && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function shortFolder(cwd) {
  if (!cwd) return "";
  const h = home();
  if (!h) return cwd;
  if (cwd === h) return "~";
  const sep = cwd.startsWith(h + "\\") ? "\\" : cwd.startsWith(h + "/") ? "/" : null;
  return sep ? "~" + cwd.slice(h.length) : cwd;
}

export default class AgentCards extends View {
  init(_props, cx) {
    // Each list keeps its own scroll position across redraws (the panel redraws often with many agents).
    this.scrolls = { list: ScrollHandle.new(), hidden: ScrollHandle.new(), terms: ScrollHandle.new(), rail: ScrollHandle.new() };
    // Active panel tab: "agents" or "terminals".
    this.view = "agents";
    // When each agent last changed its status (ms). Done and idle count as one.
    this.changed = {};
    this.demo = false;
    this.demoPins = new Set(["demo-3"]);
    this.demoHidden = new Set();
    this.demoReminders = new Map();
    this.panelW = null;
    this.pruneSig = null;
    // Cards whose sub-agents are folded.
    this.folded = new Set();
    this.hovered = null;
    // The pencil of a card opens the tab-namer dialog, when that mod is installed. The duplicate
    // button opens the duplicate menu of the kanban mod, when that mod is installed.
    this.namer = false;
    this.kanban = false;
    const installed = async (mod) => { try { return Boolean(await readTextFile(`${appHome()}/mods/${mod}/mod.json`)); } catch { return false; } };
    const findNamer = (cx) => cx.spawn(async (cx) => {
      const [namer, kanban] = [await installed("tab-namer"), await installed("kanban")];
      if (namer !== this.namer || kanban !== this.kanban) { this.namer = namer; this.kanban = kanban; cx.notify(); }
    });
    findNamer(cx);
    cx.timer.every(60000, (cx) => { if (window()?.visible !== false) findNamer(cx); });
    // The sounds of the animation style go into settings.json when the style changes (sounds.js).
    // The hub can change the style while the cards are hidden, so a short timer looks, not render.
    this.soundBusy = false;
    const syncSounds = (cx) => {
      if (this.soundBusy) return;
      this.soundBusy = true;
      cx.spawn(async () => {
        // Turned off in the mods-hub: no style, so the sounds of this mod leave settings.json.
        try { await syncStyleSounds(modOff("agent-cards") ? "off" : animStyle()); } catch {} finally { this.soundBusy = false; }
      });
    };
    syncSounds(cx);
    cx.timer.every(1500, (cx) => syncSounds(cx));
    // The repository of each agent's folder, for the repo tag next to the status pill.
    this.repos = new RepoTracker({ exec });
    this.repoSig = null;
    this.repoBusy = false;
    cx.timer.every(30000, (cx) => {
      if (window()?.visible === false) return;
      this.syncRepos(cx, true);
      if (!checking() && contextUsageOn() && (this.hasMissingContextAgent() || this.hasWorkingContextAgent())) this.syncContext(cx, true);
      cx.notify();
    });
    // Which Claude Code agents wait for background work.
    this.tracker = new WaitingTracker({ hc, home, exec });
    this.waitSig = null;
    this.waitBusy = false;
    // Context window usage collector for Claude Code, Codex and Antigravity.
    this.contextTracker = new ContextTracker({ hc, exec, daemon: localDaemon });
    this.ctxSig = null;
    this.ctxBusy = false;
    this.ctxDue = false;
    if (!checking()) {
      cx.timer.every(2000, () => fallbackTickReminders());
      cx.timer.every(15000, (cx) => {
        if (window()?.visible !== false && (hasActiveReminders() || this.demoReminders.size > 0)) cx.notify();
      });
      cx.timer.every(4000, (cx) => {
        if (!contextUsageOn()) return;
        if (window()?.visible === false) { this.ctxDue = true; return; }
        if (this.hasWorkingContextAgent()) this.syncContext(cx, true, true);
      });
    }
    // The jobs run on their own: look again now and then at the agents known to wait, so a
    // limit of time or a lost session cannot keep a card in Waiting for good.
    cx.timer.every(30000, (cx) => {
      if (window()?.visible === false) { this.waitDue = true; return; }
      if (waitingOn() && this.tracker.waits.size) this.syncWaiting(cx, true);
    });
    // `herdr-app do agent-cards.demo` shows one example card for each status.
    // `agent-cards.needs-you` turns "Needs you first" on or off.
    // `agent-cards.style` shows the next animation style.
    // `agent-cards.tab` / `agent-cards.agents` / `agent-cards.terminals` / `agent-cards.hidden` switches the active tab.
    // `agent-cards.machines-next` / `agent-cards.machines-all` cycles or resets the machine filter.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "demo") this.demo = !this.demo;
        if (c === "demo-reminder") {
          this.demo = true;
          if (this.demoReminders.size > 0) {
            this.demoReminders.clear();
          } else {
            const now = Date.now();
            this.demoReminders.set("demo-1", { address: "demo-1", status: "due", dueAt: now - 3 * 60000, note: "Review PR #42 feedback" });
            this.demoReminders.set("demo-4", { address: "demo-4", status: "scheduled", dueAt: now + 12 * 60000, note: "Run full test suite" });
          }
        }
        if (c === "needs-you") setShared(KEY_NEEDS_YOU, !needsYouFirst());
        if (c === "style") setShared(KEY_STYLE, STYLES[(STYLES.indexOf(animStyle()) + 1) % STYLES.length]);
        if (c === "tab") {
          const order = ["agents", "terminals", "hidden"];
          this.view = order[(order.indexOf(this.view) + 1) % order.length];
        }
        if (c === "agents") this.view = "agents";
        if (c === "terminals") this.view = "terminals";
        if (c === "hidden") this.view = "hidden";
        if (c === "machines-all") setShared(KEY_MACHINES, []);
        if (c === "machines-next") this.cycleMachineFilter();
        if (c === "collapse") toggleCollapse("agents", "spaces", COLLAPSED_PX);
        cx.notify();
      }
    });
  }

  /** The agents with the status the cards show: a Claude Code agent that is Done or Idle while its
   *  background jobs run gets "waiting" and `wait` ({ count, items }). The answer counts only for the
   *  turn it was read in: when the agent works again, the card goes back at once. */
  withWaiting(list) {
    if (!waitingOn() || !this.tracker.waits.size) return list;
    const turns = new Map(terminals().map((x) => [x.address, x.turn]));
    const dismissed = shared(KEY_DISMISSED) ?? {};
    return list.map((a) => {
      const w = a.status === "done" || a.status === "idle" ? this.tracker.waits.get(a.address) : null;
      return w && w.turn === turns.get(a.address) && dismissed[a.address] !== w.turn ? { ...a, status: WAITING, wait: w } : a;
    });
  }

  /** Looks at the Claude Code agents that show as Done or Idle, when one of them changed turn. It runs
   *  off the render and asks for another one when the answer changes. `again`: read the transcripts
   *  of the agents known to wait once more, even if their turn is the same (the timer does). */
  syncWaiting(cx, again = false) {
    if (!waitingOn()) { this.waitSig = null; return; }
    const turns = new Map(terminals().map((x) => [x.address, x.turn]));
    const eligible = agents().filter((a) => a.app === "claude-code" && (a.status === "done" || a.status === "idle"));
    const sig = eligible.map((a) => `${a.address}:${turns.get(a.address)}`).join("|");
    if (sig === this.waitSig && !again) return;
    if (this.waitBusy) { this.waitSig = null; return; } // look again on the next render
    const cwdByPane = new Map(eligible.length ? panes().map((p) => [p.pane, p.cwd]) : []);
    const candidates = eligible.map((a) => ({
      address: a.address, turn: turns.get(a.address), cwd: cwdByPane.get(a.pane) ?? null,
    }));
    this.waitSig = sig;
    this.waitBusy = true;
    const recheck = again ? new Set(this.tracker.waits.keys()) : new Set();
    cx.spawn(async (cx) => {
      let changed = false;
      try { changed = await this.tracker.refresh(candidates, Date.now(), recheck); } catch {}
      this.waitBusy = false;
      if (changed) cx.notify();
      if (this.waitSig === null) this.syncWaiting(cx); // an agent changed turn while this one read
    });
  }

  /** Finds the repository of each agent's folder (repo.js), off the render: when a folder or its
   *  branch changes. `again` (the 30-second timer): also try the folders whose check failed. */
  syncRepos(cx, again = false) {
    if (checking() || this.demo || modOff("agent-cards")) { this.repoSig = null; return; }
    const termMap = new Map(terminals().map((x) => [x.address, x]));
    const paneMap = new Map(panes().map((p) => [p.pane, p]));
    // The live folder is the one of the pane (what its header shows), with the branch there. The
    // terminal's folder can stay where its shell started (`hc` gives D:\x\repo for an agent in D:\x).
    const items = agents().map((a) => {
      const pane = paneMap.get(a.pane);
      return { machine: machineOf(a), cwd: pane?.cwd ?? termMap.get(a.address)?.cwd ?? null, branch: pane?.branch ?? null };
    });
    const sig = items.map((x) => `${x.machine ?? ""}|${x.cwd ?? ""}|${x.branch ?? ""}`).join("\n");
    if (sig === this.repoSig && !again) return;
    if (this.repoBusy) { this.repoSig = null; return; } // look again when this read ends
    this.repoSig = sig;
    this.repoBusy = true;
    cx.spawn(async (cx) => {
      let changed = false;
      try { changed = await this.repos.refresh(items); } catch {}
      this.repoBusy = false;
      if (changed) cx.notify();
      if (this.repoSig === null) this.syncRepos(cx);
    });
  }

  supportedContextAgents() {
    const includeRemote = contextRemoteOn();
    return agents().filter((a) => agentKind(a.app) && (includeRemote || !machineOf(a)));
  }

  hasWorkingContextAgent() {
    return this.supportedContextAgents().some((a) => a.status === "working");
  }

  hasMissingContextAgent() {
    return this.supportedContextAgents().some((a) => !this.contextTracker.metrics.has(a.address));
  }

  /** Refreshes context usage metrics off-render when supported agents, turns, or settings change. */
  syncContext(cx, force = false, workingOnly = false) {
    if (checking() || this.demo || modOff("agent-cards") || !contextUsageOn()) { this.ctxSig = null; return; }
    const includeRemote = contextRemoteOn();
    const termMap = new Map(terminals().map((x) => [x.address, x]));
    const paneMap = new Map(panes().map((p) => [p.pane, p]));
    const candidates = agents()
      .filter((a) => agentKind(a.app) && (includeRemote || !machineOf(a)))
      .map((a) => {
        const term = termMap.get(a.address);
        const cwd = term?.cwd ?? paneMap.get(a.pane)?.cwd ?? null;
        return {
          address: a.address,
          app: a.app,
          status: a.status,
          turn: term?.turn ?? 0,
          cwd,
          labels: term?.labels && typeof term.labels === "object" ? term.labels : null,
          argv: Array.isArray(term?.argv) ? term.argv : null,
          pid: term?.pid ?? null,
          created_ms: term?.created_ms ?? null,
          foreground: term?.foreground && typeof term.foreground === "object" ? term.foreground : null,
        };
      });
    const sig = `${includeRemote ? 1 : 0}|${candidates.map((c) => {
      const resumeSid = c.labels?.["resume.session"] ?? "";
      const namerSid = c.labels?.["namer.session"] ?? "";
      return `${c.address}:${c.status}:${c.turn}:${c.cwd ?? ""}:${resumeSid}:${namerSid}`;
    }).join("|")}`;
    // A change of turn, folder or status also needs one last read for agents that just stopped.
    if (sig !== this.ctxSig) workingOnly = false;
    else if (!force) return;
    if (this.ctxBusy) { this.ctxSig = null; return; }
    this.ctxSig = sig;
    this.ctxBusy = true;
    cx.spawn(async (cx) => {
      let changed = false;
      try { changed = await this.contextTracker.refresh(candidates, { includeRemote, workingOnly }); } catch {}
      this.ctxBusy = false;
      if (changed) cx.notify();
      if (this.ctxSig === null) this.syncContext(cx);
    });
  }

  demoCards(now) {
    const ago = (m) => now - m * 60000;
    const demoCtx = [
      { address: "demo-0", agent: "claude", model: "claude-sonnet-4-6", modelLabel: "claude-sonnet-4-6", usedTokens: 188400, maxTokens: 200000, percentage: 94.2, updatedAt: now },
      { address: "demo-1", agent: "codex", model: "gpt-6.2-sol", modelLabel: "gpt-6.2-sol", usedTokens: 362900, maxTokens: 475000, percentage: 76.4, updatedAt: now },
      { address: "demo-2", agent: "agy", model: "gemini-4-neon", modelLabel: "Gemini 4 Neon (High)", usedTokens: 285000, maxTokens: 1000000, percentage: 28.5, updatedAt: now },
      { address: "demo-3", agent: "claude", model: "claude-opus-5-5", modelLabel: "claude-opus-5-5", usedTokens: 510000, maxTokens: 1000000, percentage: 51.0, updatedAt: now },
      null,
    ];
    // The last card works in a folder outside a repository: it has no repo tag.
    return [
      ["blocked", "api-server", "Approve: run migrations?", 3, "api-server"],
      ["done", "web-app", "Fix the login redirect", 12, "web-app"],
      ["working", "herdr-mods", "Agent cards POC", 1, "herdr-mods"],
      ["waiting", "herdr-mods", "Review the kit", 6, "herdr-mods"],
      ["idle", "docs", "Release notes", 95, null],
    ].map(([status, space, tab, m, repoName], i) => {
      const address = `demo-${i}`;
      const wait = status === WAITING ? { turn: 0, count: 2, items: [{ kind: "agent", description: "review: check the diff" }, { kind: "shell", description: "npm test" }] } : undefined;
      const a = { address, status, wait, ctx: demoCtx[i], space_name: space, focused: i === 2, program: null, demo: true, pinned: this.demoPins.has(address), machine: i === 0 ? "build-box" : null };
      this.changed[a.address] = { s: status, at: ago(m) };
      const kid = (n, name, st, depth, last) => ({ t: { address: `${address}-${n}`, name }, status: st, depth, last });
      const subs = i === 2
        ? [kid(1, "explore: find the panel", "working", 0, false), kid(2, "review: check the diff", "blocked", 0, false), kid(3, "test: run the check", "idle", 1, true), kid(4, "docs: notes", "working", 0, true)]
        : [];
      const repo = repoName ? { name: repoName, top: `D:\\MyProjects\\${repoName}` } : null;
      return { a, info: { name: tab, detail: space, repo }, subs };
    }).sort((x, y) => (y.a.pinned ? 1 : 0) - (x.a.pinned ? 1 : 0));
  }

  // The header button that turns "Needs you first" on or off.
  needsYouButton(t, on) {
    return div()
      .id("ac-needs-you")
      .flex_none()
      .p(3)
      .rounded(5)
      .text_color(on ? t.blocked : t.dim)
      .when(on, (el) => el.bg(t.blocked + "22"))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(on ? t.blocked : t.foreground))
      .tooltip(on ? "Needs you first: on. Click to turn off." : "Needs you first: off. Click to put the agents that need you at the top.")
      .on_click((_e, cx) => {
        setShared(KEY_NEEDS_YOU, !on);
        cx.notify();
      })
      .child(svg("mods/agent-cards/needs-you.svg").size(13));
  }

  track(list, now) {
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s !== s) this.changed[a.address] = { s, at: now };
    }
  }

  /** Collects unique machine keys in display order (Local first). */
  availableMachines(allCards, allTerms) {
    const seen = new Set([""]);
    const add = (m) => { const k = machineKey(m); if (k) seen.add(k); };
    if (!this.demo) {
      for (const m of machines() ?? []) add(m.name);
      for (const s of spaces() ?? []) add(s.machine);
    }
    for (const c of allCards) add(machineOf(c.a));
    for (const item of allTerms) add(item.machine);
    return [...seen];
  }

  /** Cycles through single-machine selections and wraps back to All. */
  cycleMachineFilter() {
    const avail = this.lastAvail ?? [""];
    if (avail.length <= 1) return;
    const selected = activeMachineFilter(avail);
    if (selected === null) {
      setShared(KEY_MACHINES, [avail[0]]);
    } else if (selected.size === 1) {
      const idx = avail.indexOf([...selected][0]);
      setShared(KEY_MACHINES, idx >= 0 && idx + 1 < avail.length ? [avail[idx + 1]] : []);
    } else {
      setShared(KEY_MACHINES, []);
    }
  }

  /** Multi-select machine filter strip rendered below the panel header. */
  machineFilterBar(t, avail, selected, counts, blockedByMachine, offlineSet) {
    const allActive = selected === null;
    const allChip = h_flex()
      .id("ac-mf-all")
      .flex_none()
      .h(22)
      .px(7)
      .rounded(6)
      .items_center()
      .cursor_pointer()
      .border(1)
      .text_size(11)
      .tooltip("Show all machines")
      .when(allActive, (el) => el.bg(t.surface).border_color(t.input).text_color(t.foreground))
      .when(!allActive, (el) => el.border_color("#00000000").text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => {
        setShared(KEY_MACHINES, []);
        cx.notify();
      })
      .child("All");

    const chips = avail.map((key) => {
      const isRemote = Boolean(key);
      const label = machineLabel(key);
      const picked = selected !== null && selected.has(key);
      const hidden = selected !== null && !picked;
      const count = counts.get(key) ?? 0;
      const hasBlocked = hidden && blockedByMachine.has(key);
      const isOffline = isRemote && offlineSet.has(key);
      const accentColor = isRemote ? remoteColor(t) : t.accent;
      const iconPath = isRemote ? "mods/workspace-chrome/server.svg" : "mods/workspace-chrome/monitor.svg";
      const iconColor = picked ? accentColor : allActive && isRemote ? remoteColor(t) : t.dim;
      const textColor = picked ? accentColor : allActive ? t.muted : t.dim;
      const tipAction = allActive ? `Show only ${label}` : picked ? `Hide ${label}` : `Also show ${label}`;
      const tip = `${tipAction}${isOffline ? " (offline)" : ""}${hasBlocked ? " · Needs you" : ""}`;

      return h_flex()
        .id(`ac-mf-m-${key || "local"}`)
        .flex_none()
        .h(22)
        .px(6)
        .gap(4)
        .rounded(6)
        .items_center()
        .cursor_pointer()
        .border(1)
        .tooltip(tip)
        .when(picked, (el) => el.bg(withAlpha(accentColor, "26")).border_color(withAlpha(accentColor, "88")))
        .when(allActive, (el) => el.bg(withAlpha(t.surface, "80")).border_color(t.border).hover((s) => s.bg(t.hover)))
        .when(hidden, (el) => el.border_color(withAlpha(t.border, "66")).hover((s) => s.bg(t.hover))
          .when(isOffline && count === 0, (e) => e.opacity(0.55)))
        .on_click((_e, cx) => {
          toggleMachine(key, avail);
          cx.notify();
        })
        .child(svg(iconPath).size(10.5).flex_none().text_color(iconColor))
        .child(div().text_size(11).text_color(textColor).child(label))
        .when(count > 0, (el) => el.child(div().text_size(10).text_color(picked ? accentColor : t.dim).child(String(count))))
        .when(hasBlocked, (el) => el.child(div().size(5).flex_none().rounded(3).bg(t.blocked)));
    });

    return h_flex()
      .id("ac-machine-filter")
      .flex_none()
      .px(10)
      .pb(6)
      .gap(4)
      .flex_wrap()
      .items_center()
      .child(allChip)
      .children(chips);
  }

  // The machine of an agent on another computer: a server icon and the name, in the remote color.
  machineChip(t, machine, key) {
    const color = remoteColor(t);
    return h_flex()
      .id(`ac-machine-${key}`)
      .flex_none()
      .min_w(0)
      .h(18)
      .px(7)
      .gap(4)
      .rounded(9)
      .items_center()
      .bg(color + "26")
      .border(1)
      .border_color(color + "66")
      .tooltip(`Runs on ${machine}`)
      .child(svg("mods/workspace-chrome/server.svg").size(11).flex_none().text_color(color))
      .child(div().truncate().text_size(10.5).text_color(color).child(machine));
  }

  // The git repository of the agent's folder, next to the status pill. A worktree shows the name of
  // its main repository; the tooltip has the folder.
  repoTag(t, repo, key) {
    return h_flex()
      .id(`ac-repo-${key}`)
      .flex_shrink(1)
      .min_w(0)
      .max_w(150)
      .h(18)
      .px(6)
      .gap(4)
      .rounded(9)
      .items_center()
      .bg(t.hover)
      .tooltip(`Repository ${repo.name} · ${repo.top}`)
      .child(svg("mods/agent-cards/repo.svg").size(11).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().text_size(10.5).text_color(t.muted).child(repo.name));
  }

  pill(t, status) {
    const color = t[status] ?? t.dim;
    const text = div().text_size(10.5).text_color(color);
    return h_flex()
      .flex_none()
      .h(18)
      .px(7)
      .rounded(9)
      .items_center()
      .bg(color + "22")
      // Working: a braille spinner in a box of fixed width before the word, so the pill keeps its
      // width and the repo tag next to it does not move.
      .when(status === "working", (el) => el.gap(3).child(div().w(10).flex_none().text_size(14).text_color(color)
        .frames(SPINNER, 90).child(SPINNER[0])))
      .child(text.child(LABEL[status] ?? status));
  }

  /** Compact micro-bar + percentage badge for context window occupancy. */
  contextBadge(t, ctx, key) {
    const { warn, crit } = contextThresholds();
    const sev = severityOf(ctx.percentage, warn, crit);
    const pct = Math.max(0, Math.min(100, Number(ctx.percentage) || 0));
    const color = sev === "critical" ? (t.blocked || t.ansi1) : sev === "warning" ? (t.ansi3 || t.working) : t.muted;
    const barFill = sev === "normal" ? t.dim : color;
    const barBg = sev === "normal" ? t.border : withAlpha(color, "26");
    const pillBg = sev === "normal" ? t.hover : withAlpha(color, sev === "critical" ? "1f" : "1a");
    const fillPx = pct > 0 ? Math.max(2, Math.round((pct / 100) * 24)) : 0;
    return h_flex()
      .id(`ac-ctx-${key}`)
      .flex_none()
      .h(18)
      .px(6)
      .gap(5)
      .rounded(9)
      .items_center()
      .bg(pillBg)
      .tooltip(formatContextTooltip(ctx))
      .child(div().w(24).h(4).rounded(2).bg(barBg).overflow_hidden()
        .when(fillPx > 0, (bar) => bar.child(div().h(4).w(fillPx).rounded(2).bg(barFill))))
      .child(div().text_size(10.5).text_color(color).child(`${Math.round(pct)}%`));
  }

  // A small status mark for a sub-agent row.
  mark(t, status) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900);
    if (status === "blocked") return div().size(13).flex_none().rounded(4).bg(t.blocked + "26").text_size(10).font_bold()
      .text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(t[status] ?? t.dim);
  }

  // The pin button: shown while the pointer is on the card, or always when the card is pinned.
  pin(t, a) {
    return div()
      .id(`pin-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(a.pinned ? t.accent : t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(a.pinned ? "Unpin" : "Pin to the top")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (a.demo) this.demoPins.has(a.address) ? this.demoPins.delete(a.address) : this.demoPins.add(a.address);
        else run("terminal.pin", { terminal: a.address, pinned: !a.pinned });
        // The card moves away from under the pointer, and no hover-out comes.
        this.hovered = null;
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/${a.pinned && this.hovered === a.address ? "pin-off" : "pin"}.svg`).size(13));
  }

  // The check button of a waiting card: the person says the agent does not wait (Claude Code can leave
  // a finished subagent marked as waiting). The card goes back to Done or Idle until the agent takes another turn.
  notWaiting(t, a) {
    return div()
      .id(`notwait-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Not waiting: show it as Done or Idle")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (!a.demo) setShared(KEY_DISMISSED, { ...(shared(KEY_DISMISSED) ?? {}), [a.address]: a.wait.turn });
        cx.notify();
      })
      .child(svg("mods/workspace-chrome/check.svg").size(13));
  }

  activeReminder(a) {
    return a.demo ? (this.demoReminders.get(a.address) ?? null) : reminderOf(a.address);
  }

  doneReminder(a) {
    if (a.demo) this.demoReminders.delete(a.address);
    else completeReminder(a.address);
  }

  remindButton(t, a, info, rem) {
    const due = rem?.status === "due";
    const sched = rem?.status === "scheduled";
    const color = due ? (t.ansi3 || t.blocked) : sched ? t.accent : t.dim;
    const tip = due ? "Snooze or complete reminder" : sched ? "Edit reminder" : "Set reminder";
    return div()
      .id(`remind-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(color)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(due || sched ? color : t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => {
        cx.stop_propagation();
        openReminderDialog(a, info.name);
      })
      .child(svg("mods/agent-cards/clock.svg").size(13));
  }

  reminderStrip(t, a, info, rem, now) {
    const due = rem.status === "due";
    const alertColor = t.ansi3 || t.blocked;
    if (!due) {
      return h_flex()
        .id(`rem-${a.address}`)
        .mt(6)
        .px(8)
        .py(4)
        .gap(6)
        .rounded(7)
        .items_center()
        .bg(withAlpha(t.accent, "16"))
        .border(1)
        .border_color(withAlpha(t.accent, "44"))
        .cursor_pointer()
        .hover((s) => s.bg(withAlpha(t.accent, "24")))
        .tooltip(rem.note ? `${rem.note} · Click to edit` : "Scheduled reminder · Click to edit")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          openReminderDialog(a, info.name);
        })
        .child(svg("mods/agent-cards/clock.svg").size(11.5).flex_none().text_color(t.accent))
        .child(div().flex_none().text_size(11).text_color(t.accent).child(`in ${formatRemaining(rem.dueAt, now)}`))
        .when(Boolean(rem.note), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(rem.note)))
        .when(!rem.note, (el) => el.child(div().flex_1()))
        .child(div()
          .id(`rem-done-${a.address}`)
          .flex_none()
          .p(2)
          .rounded(4)
          .text_color(t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Mark reminder done")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.doneReminder(a);
            cx.notify();
          })
          .child(svg("mods/workspace-chrome/check.svg").size(12)));
    }
    return h_flex()
      .id(`rem-${a.address}`)
      .mt(6)
      .px(8)
      .py(5)
      .gap(6)
      .rounded(7)
      .items_center()
      .bg(withAlpha(alertColor, "22"))
      .border(1)
      .border_color(withAlpha(alertColor, "77"))
      .tooltip(rem.note ? `${rem.note} (due ${formatOverdue(rem.dueAt, now)})` : `Reminder due ${formatOverdue(rem.dueAt, now)}`)
      .child(svg("mods/agent-cards/clock.svg").size(12).flex_none().text_color(alertColor).loop("opacity", { from: 0.4, to: 1, period: 1000 }))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(5).items_center()
          .child(div().flex_none().text_size(11).font_bold().text_color(alertColor).child("Reminder"))
          .child(div().flex_none().text_size(10.5).text_color(t.muted).child(formatOverdue(rem.dueAt, now))))
        .when(Boolean(rem.note), (el) => el.child(div().truncate().text_size(11.5).text_color(t.foreground).child(rem.note))))
      .child(h_flex().flex_none().gap(4).items_center()
        .child(div()
          .id(`rem-snooze-${a.address}`)
          .flex_none()
          .px(6)
          .py(2)
          .rounded(5)
          .bg(withAlpha(t.foreground, "12"))
          .text_size(10.5)
          .text_color(t.foreground)
          .cursor_pointer()
          .hover((s) => s.bg(withAlpha(t.foreground, "20")))
          .tooltip("Snooze reminder")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            openReminderDialog(a, info.name);
          })
          .child("Snooze"))
        .child(h_flex()
          .id(`rem-done-${a.address}`)
          .flex_none()
          .px(6)
          .py(2)
          .gap(3)
          .rounded(5)
          .items_center()
          .bg(withAlpha(alertColor, "2e"))
          .text_size(10.5)
          .text_color(alertColor)
          .cursor_pointer()
          .hover((s) => s.bg(withAlpha(alertColor, "48")))
          .tooltip("Mark reminder done")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.doneReminder(a);
            cx.notify();
          })
          .child(svg("mods/workspace-chrome/check.svg").size(11))
          .child("Done")));
  }

  // The pencil button: shown while the pointer is on the card. It opens the tab-namer dialog for the agent's tab.
  rename(t, a) {
    return div()
      .id(`rename-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Rename the tab")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (!a.demo) openOverlay({ mod: "tab-namer", kind: "dialog", width: 460, props: { tab: a.tab, terminal: a.address } });
      })
      .child(svg("mods/agent-cards/pencil.svg").size(13));
  }

  // The duplicate button: shown while the pointer is on the card. It opens the duplicate menu of the
  // kanban mod at the pointer: a new session of the same agent in this space, or in a new worktree.
  duplicate(t, a) {
    return div()
      .id(`clone-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Duplicate this agent")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (a.demo) return;
        const name = a.space_name || a.program?.name || a.app || "Agent";
        const pt = shared("herdr-mods.lang") === "pt";
        // The size of the kanban menu: its padding, its title row and 2 rows (see CLONE_W and MENU_* in kanban).
        openOverlay({
          mod: "kanban", kind: "popup", width: 270, height: 5 * 2 + 26 + 2 * 32,
          props: { part: "clone-menu", title: pt ? `Duplicar ${name}` : `Duplicate ${name}`, address: a.address },
        });
      })
      .child(svg("mods/agent-cards/copy.svg").size(13));
  }

  hideAgent(address) {
    if (this.demo) {
      this.demoHidden.add(address);
    } else {
      const list = hiddenAgentList();
      if (!list.includes(address)) setShared(KEY_HIDDEN_AGENTS, [...list, address]);
    }
    this.hovered = null;
  }

  restoreAgent(address) {
    if (this.demo) {
      this.demoHidden.delete(address);
    } else {
      const next = hiddenAgentList().filter((a) => a !== address);
      setShared(KEY_HIDDEN_AGENTS, next);
    }
    this.hovered = null;
  }

  restoreAgents(addresses) {
    const target = new Set(addresses);
    if (this.demo) {
      for (const addr of target) this.demoHidden.delete(addr);
    } else {
      const next = hiddenAgentList().filter((a) => !target.has(a));
      setShared(KEY_HIDDEN_AGENTS, next);
    }
    this.hovered = null;
  }

  // After a reboot Herdr restores the terminal at the same address before the agent reports in.
  syncHiddenAgents(cx, allAgents, allTerminals, paneList, offlineSet) {
    if (this.demo || spaces().length === 0) return;
    const raw = hiddenAgentList();
    if (raw.length === 0) { this.pruneSig = null; return; }
    const live = new Set(allAgents.map((a) => a.address));
    for (const p of paneList) if (p.terminal) live.add(p.terminal);
    for (const t of allTerminals) {
      if (t.state === "live" || t.state === "lost") live.add(t.address);
    }
    const pruned = raw.filter((addr) => live.has(addr) || (addr.includes("/") && offlineSet.has(addr.split("/")[0])));
    if (pruned.length === raw.length) { this.pruneSig = null; return; }
    const sig = `${raw.join(",")}->${pruned.join(",")}`;
    if (sig === this.pruneSig) return;
    this.pruneSig = sig;
    cx.timer.after(0, () => {
      // Another view or a reminder may have changed visibility since render.
      if (this.pruneSig !== sig || hiddenAgentList().join(",") !== raw.join(",")) return;
      setShared(KEY_HIDDEN_AGENTS, pruned);
    });
  }

  // The close button: shown while the pointer is on the card. It closes the pane of the agent, as the
  // X of a terminal card does (this ends the agent's terminal).
  close(t, a) {
    return div()
      .id(`close-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.blocked + "26").text_color(t.blocked))
      .tooltip("Close pane")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (!a.demo && a.pane) run("pane.close", { pane: a.pane });
      })
      .child(svg("mods/workspace-chrome/x.svg").size(13));
  }

  hideButton(t, a) {
    return div()
      .id(`hide-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Hide agent")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.hideAgent(a.address);
        cx.notify();
      })
      .child(svg("mods/agent-cards/eye-off.svg").size(13));
  }

  restoreButton(t, a) {
    return div()
      .id(`restore-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.accent)
      .cursor_pointer()
      .hover((s) => s.bg(t.accent + "22").text_color(t.foreground))
      .tooltip("Restore agent")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.restoreAgent(a.address);
        cx.notify();
      })
      .child(svg("mods/agent-cards/eye.svg").size(13));
  }

  // Open non-agent terminal panes across all spaces, enriched with space/tab metadata.
  openTerminals(agentList) {
    const allSpaces = spaces();
    const tabMeta = new Map();
    allSpaces.forEach((space, spaceIndex) => {
      space.tabs.forEach((tab, tabIndex) => {
        tabMeta.set(tab.id, { space, tab, spaceIndex, tabIndex });
      });
    });
    const agentByAddr = new Set(agentList.map((a) => a.address));
    const items = [];
    for (const p of panes()) {
      if (!p.terminal) continue;
      if (agentByAddr.has(p.terminal) || p.status || p.program?.agent) continue;
      const meta = tabMeta.get(p.tab);
      const space = meta?.space ?? null;
      const tab = meta?.tab ?? null;
      const machine = space?.machine ?? (p.terminal.includes("/") ? p.terminal.split("/")[0] : null);
      const progName = p.program?.name || (p.program?.shell ? "Shell" : "Terminal");
      const spaceName = space?.name || p.title || progName || p.terminal;
      const tabLabel = tab?.named ? tab.name : (space && space.tabs.length > 1 ? `#${tab.index}` : null);
      const liveTitle = clean(p.title);
      const title = liveTitle && liveTitle !== progName && liveTitle !== spaceName && liveTitle !== p.cwd
        && liveTitle.toLowerCase() !== p.program?.key ? liveTitle : null;
      items.push({
        pane: p.pane,
        address: p.terminal,
        spaceId: space?.id ?? null,
        spaceName,
        tabLabel,
        tabId: p.tab,
        cwd: p.cwd || space?.folder || null,
        branch: p.branch || null,
        program: p.program,
        progName,
        title,
        focused: p.focused,
        zoomed: p.zoomed,
        machine,
        demo: false,
        spaceIndex: meta?.spaceIndex ?? 9999,
        tabIndex: meta?.tabIndex ?? 9999,
      });
    }
    items.sort((x, y) => x.spaceIndex - y.spaceIndex || x.tabIndex - y.tabIndex);
    return items;
  }

  demoTerminals() {
    return [
      {
        pane: "demo-t1", address: "t1", spaceId: "s1", spaceName: "herdr-mods", tabLabel: "Dev server",
        cwd: "D:\\MyProjects\\herdr-mods", branch: "main", program: null, progName: "pwsh",
        title: null, focused: true, zoomed: false, machine: null, demo: true,
      },
      {
        pane: "demo-t2", address: "t2", spaceId: "s1", spaceName: "herdr-mods", tabLabel: "#2",
        cwd: "D:\\MyProjects\\herdr-mods", branch: "feat/terminal-cards", program: null, progName: "node",
        title: null, focused: false, zoomed: false, machine: null, demo: true,
      },
      {
        pane: "demo-t3", address: "wsl/t3", spaceId: "s2", spaceName: "api-server", tabLabel: "#1",
        cwd: "/home/user/api-server", branch: "fix/auth", program: null, progName: "bash",
        title: null, focused: false, zoomed: false, machine: "wsl", demo: true,
      },
    ];
  }

  // Duplicates a terminal in a new tab of the same space and working directory.
  duplicateTerminal(item) {
    if (item.demo) return;
    if (item.spaceId) {
      run("tab.new", { space: item.spaceId, ...(item.cwd ? { folder: item.cwd } : {}) });
    } else {
      run("terminal.open", { ...(item.cwd ? { folder: item.cwd } : {}), place: "tab" });
    }
  }

  terminalCard(t, item) {
    const border = item.focused ? t.accent : item.machine ? remoteColor(t) + "88" : t.border;
    const pic = icon(item.program, 14, t.foreground)
      ?? svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(t.muted);
    return v_flex()
      .id(`term-card-${item.pane}`)
      .flex_none()
      .p(item.focused ? 7 : 8)
      .gap(4)
      .rounded(12)
      .bg(item.focused ? t.accent + "40" : t.surface)
      .border(item.focused ? 2 : 1)
      .border_color(border)
      .cursor_pointer()
      .hover((s) => s.bg(item.focused ? t.accent + "55" : t.hover))
      .on_click(() => !item.demo && run("pane.focus", { pane: item.pane }))
      .child(h_flex().gap(6).items_center()
        .child(pic)
        .child(h_flex().flex_1().min_w(0).gap(4).items_center()
          .child(div().truncate().text_color(t.foreground).child(item.spaceName))
          .when(Boolean(item.tabLabel), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`· ${item.tabLabel}`))))
        .child(h_flex().flex_none().gap(2).items_center()
          .child(div()
            .id(`term-dup-${item.pane}`)
            .flex_none()
            .p(3)
            .rounded(4)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip("Duplicate terminal")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              this.duplicateTerminal(item);
            })
            .child(svg("mods/agent-cards/copy.svg").size(13)))
          .child(div()
            .id(`term-close-${item.pane}`)
            .flex_none()
            .p(3)
            .rounded(4)
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.blocked + "26").text_color(t.blocked))
            .tooltip("Close terminal")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              if (!item.demo) run("pane.close", { pane: item.pane });
            })
            .child(svg("mods/workspace-chrome/x.svg").size(13)))))
      .when(Boolean(item.cwd), (el) => el.child(h_flex().gap(4).items_center().min_w(0).tooltip(item.cwd)
        .child(svg("mods/workspace-chrome/folder.svg").size(11).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(shortFolder(item.cwd)))))
      .when(!item.cwd && Boolean(item.title), (el) => el.child(div().truncate().text_size(11.5).text_color(t.dim).child(item.title)))
      .child(h_flex().gap(6).items_center().mt(2)
        .child(h_flex()
          .flex_none()
          .h(18)
          .px(6)
          .gap(4)
          .rounded(9)
          .items_center()
          .bg(t.hover)
          .child(div().text_size(10.5).text_color(t.muted).child(item.progName)))
        .when(Boolean(item.branch), (el) => el.child(h_flex().flex_1().min_w(0).gap(3).items_center().text_color(t.dim).tooltip(`Branch: ${item.branch}`)
          .child(svg("mods/workspace-chrome/git-branch.svg").size(10.5).flex_none())
          .child(div().truncate().text_size(10.5).child(item.branch))))
        .when(!item.branch && Boolean(item.machine), (el) => el.child(div().flex_1()))
        .when(Boolean(item.machine), (el) => el.child(this.machineChip(t, item.machine, `term-${item.pane}`))));
  }

  tabButton(t, id, label, count, collapsed, { alert = false, tooltip = "" } = {}) {
    const active = this.view === id && !collapsed;
    return h_flex()
      .id(`ac-tab-${id}`)
      .flex_none()
      .h(24)
      .px(7)
      .gap(4)
      .rounded(6)
      .items_center()
      .cursor_pointer()
      .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
      .when(active, (el) => el.bg(t.surface).border(1).border_color(t.border))
      .when(!active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        if (collapsed) toggleCollapse("agents", "spaces", COLLAPSED_PX);
        if (this.view !== id) { this.view = id; cx.notify(); }
      })
      .child(div().text_size(11.5).text_color(active ? t.foreground : t.dim).child(label))
      .when(count > 0, (el) => el.child(div().text_size(10.5).text_color(active ? t.muted : t.dim).child(String(count))))
      .when(alert, (el) => el.child(div().size(6).flex_none().rounded(3).bg(t.blocked)));
  }

  collapseButton(t, collapsed) {
    return div()
      .id("ac-collapse")
      .flex_none()
      .p(3)
      .rounded(5)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(collapsed ? "Expand panel" : "Collapse panel")
      .on_click(() => toggleCollapse("agents", "spaces", COLLAPSED_PX))
      .child(svg(`mods/workspace-chrome/chevron-${collapsed ? "right" : "down"}.svg`).size(12));
  }

  // The sub-agents of a card: a header that folds them, then one row for each.
  subs(t, a, subs) {
    const open = !this.folded.has(a.address);
    const top = subs.reduce((m, s) => ((RANK[s.status] ?? 0) > (RANK[m] ?? 0) ? s.status : m), null);
    const header = h_flex()
      .id(`subs-${a.address}`)
      .h(22)
      .px(4)
      .gap(6)
      .rounded(6)
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (open) this.folded.add(a.address);
        else this.folded.delete(a.address);
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
      .child(div().flex_1().child(`${subs.length} sub-agent${subs.length === 1 ? "" : "s"}`))
      .when(!open && Boolean(top), (el) => el.child(this.mark(t, top)));
    const row = (s) => h_flex()
      .id(`sub-${s.t.address}`)
      .h(22)
      .pl(4 + s.depth * 14)
      .pr(4)
      .gap(6)
      .rounded(6)
      .items_center()
      .text_size(11.5)
      .cursor_pointer()
      .hover((el) => el.bg(t.hover))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        if (!a.demo) run("terminal.peek", { terminal: s.t.address });
      })
      .child(div().flex_none().text_color(t.input).child(s.last ? "└" : "├"))
      .when(Boolean(icon(s.t.program, 12, t.foreground)), (el) => el.child(icon(s.t.program, 12, t.foreground)))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(s.t.name || s.t.template || s.t.program?.name || s.t.address))
      .child(this.mark(t, s.status));
    return v_flex().pt(4).mt(6).border_t(1).border_color(t.border)
      .child(header)
      .when(open, (el) => el.children(subs.map(row)));
  }

  card(t, a, info, now, subs = [], isHidden = false) {
    const since = this.changed[a.address]?.at;
    const machine = machineOf(a);
    const showCtx = contextUsageOn() && (!machine || contextRemoteOn());
    const ctx = showCtx ? (a.demo ? a.ctx ?? null : this.contextTracker.metrics.get(a.address) ?? null) : null;
    const rem = this.activeReminder(a);
    const due = rem?.status === "due";
    const alertColor = t.ansi3 || t.blocked;
    const border = a.status === "blocked" ? t.blocked + "99" : due ? withAlpha(alertColor, "cc") : a.focused ? t.accent : machine ? remoteColor(t) + "88" : t.border;
    const hovered = this.hovered === a.address;
    return v_flex()
      .id(`card-${a.address}`)
      .flex_none()
      .p(a.focused ? 7 : 8)
      .rounded(12)
      .bg(a.focused ? t.accent + "40" : t.surface)
      .border(a.focused ? 2 : 1)
      .border_color(border)
      .cursor_pointer()
      .hover((s) => s.bg(a.focused ? t.accent + "55" : t.hover))
      .on_hover((on, cx) => {
        if (on) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })
      .on_click(() => a.pane && run("pane.focus", { pane: a.pane }))
      .child(h_flex().gap(10).items_center()
        .child(stage(t, a.status, animStyle()))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(h_flex().gap(6).items_center()
            .when(Boolean(icon(a.program, 14, t.foreground)), (el) => el.child(icon(a.program, 14, t.foreground)))
            .child(div().flex_1().min_w(0).truncate().text_color(a.status === "idle" ? t.muted : t.foreground).child(info.name))
            .when(Boolean(since) && !hovered && !isHidden, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - since))))
            .when(hovered && Boolean(a.wait), (el) => el.child(this.notWaiting(t, a)))
            .when(hovered, (el) => el.child(this.remindButton(t, a, info, rem)))
            .when(hovered && this.namer && !namerOff(), (el) => el.child(this.rename(t, a)))
            .when(hovered && this.kanban && !kanbanOff(), (el) => el.child(this.duplicate(t, a)))
            .when(hovered && !isHidden, (el) => el.child(this.hideButton(t, a)))
            .when(hovered && Boolean(a.pane), (el) => el.child(this.close(t, a)))
            .when(hovered || a.pinned, (el) => el.child(this.pin(t, a)))
            .when(isHidden, (el) => el.child(this.restoreButton(t, a))))
          .when(Boolean(info.detail) || Boolean(machine), (el) => el.child(h_flex().gap(6).items_center()
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(info.detail || ""))
            .when(Boolean(machine), (row) => row.child(this.machineChip(t, machine, a.address)))))
          .child(h_flex().gap(6).items_center()
            .child(this.pill(t, a.status))
            .when(Boolean(info.repo), (el) => el.child(this.repoTag(t, info.repo, a.address)))
            // A waiting agent tells what it waits for, next to the pill.
            .when(Boolean(a.wait), (el) => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(waitText(a.wait))))
            .when(Boolean(ctx), (el) => el.when(!a.wait, (e) => e.child(div().flex_1())).child(this.contextBadge(t, ctx, a.address))))))
      .when(Boolean(rem), (el) => el.child(this.reminderStrip(t, a, info, rem, now)))
      .when(subs.length > 0, (el) => el.child(this.subs(t, a, subs)));
  }

  // The rail: a number and a status dot for each agent.
  railRow(t, a, i) {
    const rem = this.activeReminder(a);
    const due = rem?.status === "due";
    const alertColor = t.ansi3 || t.blocked;
    const color = due ? alertColor : (t[a.status] ?? t.dim);
    const machine = machineOf(a);
    const showCtx = contextUsageOn() && (!machine || contextRemoteOn());
    const ctx = showCtx ? (a.demo ? a.ctx ?? null : this.contextTracker.metrics.get(a.address) ?? null) : null;
    const tipParts = [];
    if (ctx) tipParts.push(`${a.space_name || a.address} · ${Math.round(ctx.percentage)}% context`);
    if (due) tipParts.push(rem.note ? `Reminder due: ${rem.note}` : "Reminder due");
    return h_flex()
      .id(`rail-${a.address}`)
      .h(26)
      .px(8)
      .flex_none()
      .items_center()
      .gap(4)
      .when(tipParts.length > 0, (el) => el.tooltip(tipParts.join(" · ")))
      .hover((s) => s.bg(t.hover))
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .when(Boolean(machine), (el) => el.child(svg("mods/workspace-chrome/server.svg").size(10).flex_none().text_color(remoteColor(t))))
      .child(div().flex_1().text_right().text_color(t.muted).child(String(i + 1)))
      .child(div().size(8).flex_none().rounded(4).bg(color)
        .when(a.status === "working" || a.status === "blocked" || due, (el) => el.loop("opacity", { from: 0.3, to: 1, period: 900 }))
        .when(a.status === WAITING && !due, (el) => el.loop("opacity", { from: 0.4, to: 1, period: 1800 })));
  }

  render(cx) {
    // "Waiting" has no theme color of its own: it takes the one of the kanban mod.
    const base = theme();
    const t = { ...base, waiting: base.ansi5 || base.accent };
    const now = Date.now();
    const waitForce = Boolean(this.waitDue && window()?.visible !== false);
    if (waitForce) this.waitDue = false;
    this.syncWaiting(cx, waitForce);
    const ctxForce = Boolean(this.ctxDue && window()?.visible !== false);
    if (ctxForce) this.ctxDue = false;
    this.syncContext(cx, ctxForce);
    this.syncRepos(cx);
    const allAgents = this.withWaiting([...agents()]);
    this.track(allAgents, now);
    const all = terminals();
    const subsOf = subagents(allAgents, all);
    // A card ranks by its most urgent status, its sub-agents and due reminders included.
    const isDue = (a) => this.activeReminder(a)?.status === "due";
    const urgency = new Map(allAgents.map((a) => [a.address, Math.max(RANK[a.status] ?? 0, isDue(a) ? RANK.blocked : 0, ...subsOf.get(a.address).map((s) => RANK[s.status] ?? 0))]));
    const since = (a) => this.changed[a.address]?.at ?? 0;
    const first = needsYouFirst();
    const top = (a) => (first && (a.status === "blocked" || isDue(a)) ? 1 : 0);
    allAgents.sort((x, y) => top(y) - top(x) || (y.pinned ? 1 : 0) - (x.pinned ? 1 : 0) || urgency.get(y.address) - urgency.get(x.address) || since(y) - since(x) || y.seq - x.seq);

    // Each card reads its tab (or the agent's title) as the name and its space as the detail.
    // A tab with only a number reads the agent's program name.
    const paneList = panes();
    const leads = leadPanes(paneList);
    const tabs = new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tabTitle(tab, leads.get(tab.id))]));
    // The repo tag: the repository of the agent's live folder, when syncRepos found one.
    const paneCwd = new Map(paneList.map((p) => [p.pane, p.cwd]));
    const termCwd = new Map(all.map((x) => [x.address, x.cwd]));
    const repoOf = (a) => this.repos.get(machineOf(a), paneCwd.get(a.pane) ?? termCwd.get(a.address) ?? null);
    const infoOf = (a) => {
      const tab = tabs.get(a.tab) ?? (a.title || a.program?.name || "");
      const title = /^\d+$/.test(tab) ? a.program?.name || tab : tab;
      const name = title || a.space_name || a.address;
      return { name, detail: a.space_name || null, repo: repoOf(a) };
    };
    const allCards = this.demo ? this.demoCards(now) : allAgents.map((a) => ({ a, info: infoOf(a), subs: subsOf.get(a.address) }));
    const allTerms = this.demo ? this.demoTerminals() : this.openTerminals(allAgents);
    const offlineSet = new Set((machines() ?? []).filter((m) => m.name && m.layout === "unavailable").map((m) => m.name));
    this.syncHiddenAgents(cx, allAgents, all, paneList, offlineSet);
    const hiddenSet = this.demo ? this.demoHidden : hiddenAgentSet();
    const allActiveCards = allCards.filter((c) => !hiddenSet.has(c.a.address));
    const allHiddenCards = allCards.filter((c) => hiddenSet.has(c.a.address));

    const avail = this.availableMachines(allCards, allTerms);
    this.lastAvail = avail;
    const selected = activeMachineFilter(avail);
    const matches = (m) => !selected || selected.has(machineKey(m));
    const cards = selected ? allActiveCards.filter((c) => matches(machineOf(c.a))) : allActiveCards;
    const hiddenCards = selected ? allHiddenCards.filter((c) => matches(machineOf(c.a))) : allHiddenCards;
    const terms = selected ? allTerms.filter((item) => matches(item.machine)) : allTerms;
    const visibleAgents = cards.map((c) => c.a);
    setAgentOrder(visibleAgents.map((a) => a.address));

    if (narrow()) {
      return v_flex().size_full().min_h(0).bg(t.chrome).border_t(1).border_color(t.border).text_size(13)
        .child(v_flex().id("ac-rail").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scrolls.rail).children(visibleAgents.map((a, i) => this.railRow(t, a, i))));
    }

    const busy = cards.filter((c) => c.a.status !== "idle").length;
    const showTerms = this.view === "terminals";
    const showHidden = this.view === "hidden";
    const showAgents = !showTerms && !showHidden;
    const hiddenBlocked = allHiddenCards.filter((c) => c.a.status === "blocked").length;
    const counts = new Map();
    const countSource = showTerms ? allTerms : showHidden ? allHiddenCards : allActiveCards;
    for (const item of countSource) {
      const k = machineKey(showTerms ? item.machine : machineOf(item.a));
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const alertSource = showHidden ? allHiddenCards : allActiveCards;
    const blockedByMachine = new Set(alertSource.filter((c) => c.a.status === "blocked").map((c) => machineKey(machineOf(c.a))));
    const draw = (c) => this.card(t, c.a, c.info, now, c.subs, false);
    const drawHidden = (c) => this.card(t, c.a, c.info, now, c.subs, true);
    // "Needs you first": the blocked and due-reminder cards at the top, a space that grows, a line,
    // and the other cards at the bottom of the panel.
    const body = !first ? cards.map(draw) : (() => {
      const needs = cards.filter((c) => c.a.status === "blocked" || isDue(c.a));
      const rest = cards.filter((c) => c.a.status !== "blocked" && !isDue(c.a));
      return [
        ...needs.map(draw),
        div().id("ac-spacer").flex_1(),
        ...(needs.length && rest.length ? [h_flex().id("ac-divider").flex_none().mx(4).gap(8).items_center()
          .child(div().flex_1().h(1).bg(t.input))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child("Other agents"))
          .child(div().flex_1().h(1).bg(t.input))] : []),
        ...rest.map(draw),
      ];
    })();

    const collapsed = isCollapsed("agents");
    const resetButton = (id) => h_flex()
      .id(id)
      .flex_none()
      .self_start()
      .h(24)
      .px(8)
      .rounded(6)
      .items_center()
      .bg(t.surface)
      .border(1)
      .border_color(t.border)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .text_size(11.5)
      .text_color(t.foreground)
      .on_click((_e, cx) => {
        setShared(KEY_MACHINES, []);
        cx.notify();
      })
      .child("Show all machines");

    const showHiddenButton = h_flex()
      .id("ac-open-hidden")
      .flex_none()
      .self_start()
      .h(24)
      .px(8)
      .gap(5)
      .rounded(6)
      .items_center()
      .bg(t.surface)
      .border(1)
      .border_color(t.border)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .text_size(11.5)
      .text_color(t.foreground)
      .on_click((_e, cx) => {
        this.view = "hidden";
        cx.notify();
      })
      .child(svg("mods/agent-cards/eye.svg").size(12).flex_none().text_color(t.accent))
      .child("Show hidden");

    const restoreAllButton = h_flex()
      .id("ac-restore-all")
      .flex_none()
      .h(24)
      .px(8)
      .gap(5)
      .rounded(6)
      .items_center()
      .bg(t.surface)
      .border(1)
      .border_color(t.border)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .text_size(11.5)
      .text_color(t.foreground)
      .tooltip("Restore all visible hidden agents")
      .on_click((_e, cx) => {
        this.restoreAgents(hiddenCards.map((c) => c.a.address));
        cx.notify();
      })
      .child(svg("mods/agent-cards/eye.svg").size(12).flex_none().text_color(t.accent))
      .child("Restore all");

    const hiddenTabTip = hiddenBlocked > 0
      ? `Hidden agents · ${hiddenBlocked} need you`
      : "Temporarily hidden agents";

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .on_size_change((size, cx) => {
        const w = Math.round(size.width);
        if (w !== this.panelW) { this.panelW = w; cx.notify(); }
      })
      .child(h_flex().px(8).h(collapsed ? 37 : 41).pt(collapsed ? 0 : 10).pb(collapsed ? 0 : 5).flex_none().items_center().justify_between().gap(4)
        .child(h_flex().gap(2).items_center().min_w(0)
          .child(this.collapseButton(t, collapsed))
          .child(this.tabButton(t, "agents", "Agents", cards.length, collapsed))
          .child(this.tabButton(t, "terminals", "Terminals", terms.length, collapsed))
          .child(this.tabButton(t, "hidden", "Hidden", hiddenCards.length, collapsed, { alert: hiddenBlocked > 0, tooltip: hiddenTabTip })))
        .child(h_flex().flex_none().gap(4).items_center()
          .when(this.demo, (el) => el.child(div().text_size(11).text_color(t.accent).child("Demo")))
          .when(!this.demo && showAgents && busy > 0 && !collapsed && (this.panelW === null || this.panelW >= 320),
            (el) => el.child(div().text_size(11).text_color(t.dim).child(`${busy} active`)))
          .when(showAgents && !collapsed, (el) => el.child(this.needsYouButton(t, first)))))
      .when(!collapsed && avail.length > 1, (el) => el.child(this.machineFilterBar(t, avail, selected, counts, blockedByMachine, offlineSet)))
      .when(!collapsed && showAgents && allCards.length === 0, (el) => el.child(div().px(16).text_size(12).text_color(t.dim)
        .child("No agents yet. Agents show up here when they report their status.")))
      .when(!collapsed && showAgents && allCards.length > 0 && allActiveCards.length === 0, (el) => el.child(v_flex().px(16).py(6).gap(6)
        .child(div().text_size(12).text_color(t.dim).child("All agents are hidden."))
        .child(showHiddenButton)))
      .when(!collapsed && showAgents && allActiveCards.length > 0 && cards.length === 0, (el) => el.child(v_flex().px(16).py(6).gap(6)
        .child(div().text_size(12).text_color(t.dim).child("No agents on the selected machines."))
        .child(resetButton("ac-mf-reset"))))
      .when(!collapsed && showAgents && cards.length > 0, (el) => el.child(v_flex().id("ac-list").flex_1().min_h(0).px(10).pb(10).gap(8).overflow_y_scrollbar().track_scroll(this.scrolls.list)
        .children(body)))
      .when(!collapsed && showHidden && allHiddenCards.length === 0, (el) => el.child(div().px(16).py(6).text_size(12).text_color(t.dim)
        .child("No hidden agents. Hover an agent card and click the eye icon to hide it.")))
      .when(!collapsed && showHidden && allHiddenCards.length > 0 && hiddenCards.length === 0, (el) => el.child(v_flex().px(16).py(6).gap(6)
        .child(div().text_size(12).text_color(t.dim).child("No hidden agents on the selected machines."))
        .child(resetButton("ac-hidden-mf-reset"))))
      .when(!collapsed && showHidden && hiddenCards.length > 0, (el) => el.child(v_flex().id("ac-hidden-list").flex_1().min_h(0).px(10).pb(10).gap(8).overflow_y_scrollbar().track_scroll(this.scrolls.hidden)
        .when(hiddenCards.length >= 2, (list) => list.child(h_flex().justify_end().child(restoreAllButton)))
        .children(hiddenCards.map(drawHidden))))
      .when(!collapsed && showTerms && allTerms.length === 0, (el) => el.child(div().px(16).text_size(12).text_color(t.dim)
        .child("No open terminals.")))
      .when(!collapsed && showTerms && allTerms.length > 0 && terms.length === 0, (el) => el.child(v_flex().px(16).py(6).gap(6)
        .child(div().text_size(12).text_color(t.dim).child("No open terminals on the selected machines."))
        .child(resetButton("ac-term-mf-reset"))))
      .when(!collapsed && showTerms && terms.length > 0, (el) => el.child(v_flex().id("ac-term-list").flex_1().min_h(0).px(10).pb(10).gap(8).overflow_y_scrollbar().track_scroll(this.scrolls.terms)
        .children(terms.map((item) => this.terminalCard(t, item)))));
  }
}
