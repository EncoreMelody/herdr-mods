// agent-resume: starts the sessions of coding agents again after a reboot.
// Agents: Claude Code, Codex, Antigravity (agy) and OpenCode (see AGENTS in resume.js).
//
// A hook or a plugin of each agent writes labels on its herdr-core terminal:
//   resume.agent, resume.session (the session id), resume.pid (the shell pid), resume.args (the flags)
// After a reboot, herdr-core gives each kept terminal a new shell in its last folder.
// The new shell has a different pid. When this mod sees a labeled terminal with a
// different pid and no agent in it, it types the resume command of that agent in the shell.
// Before it types, it writes resume.tried=<shell pid>, so a failed resume is not repeated.
//
// The mod also:
//   - removes the labels when an agent exits in the same shell (no reboot), and
//   - records agents that have no hook (mode without a hook): no session id, so it
//     resumes the last session in the folder.
//
// This file has 2 roles:
//   - In the layout (the status bar): the indicator and the scanner.
//   - As a popup (props.panel): the panel with the config and the sessions (panel.js).

import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { notify, theme, props, openOverlay, nextCommand, agents, terminals, hc, run, shared, closeOverlay } from "herdr";
import {
  AGENTS, config, labeled, inspect, sessionState, resumeNow, forget,
  agentForApp, recordWithoutHook, refreshPid,
} from "./resume.js";
import { codexSessions, matchCodex, sameFolder } from "./codex.js";
import { Panel } from "./panel.js";
import { SCAN_MS, ResumeScanner } from "./scanner.js";

// The mods-hub can turn this mod off (shared "herdr-mods.disabled", a list of mod names). Then the mod draws
// nothing, closes its dialog and skips its timed work. The bars hide its blocks and buttons.
const kitOff = () => { const v = shared("herdr-mods.disabled"); return Array.isArray(v) && v.includes("agent-resume"); };
const offView = () => { const o = props()?.overlay; if (o) closeOverlay(o); return div(); };

// May the mod resume this terminal on its own? Not when a limiting flag is missing. With no session
// id, the "last" command opens the last session of the folder: with 2 agents of the same kind in a
// folder, or a session from elsewhere, that is the wrong one. Then only a person resumes it (the panel).
export function autoResume(t, list, c) {
  const l = t.labels;
  if (!c.enabled || l["resume.hold"]) return false;
  if (l["resume.session"]) return true;
  if (!c.autoLast) return false;
  return list.filter((o) => o.labels["resume.agent"] === l["resume.agent"] && sameFolder(o.cwd, t.cwd)).length === 1;
}

export default class AgentResume extends View {
  init(_p, cx) {
    // An overlay gets its props from props(), not from the init argument.
    if (props()?.panel) {
      this.panel = new Panel(cx);
      return;
    }
    this.scanner = new ResumeScanner();
    this.busy = false;
    this.waiting = 0; // sessions that wait for a person in the panel
    this.lastCount = 0; // sessions resumed in the last scan that resumed any
    cx.timer.every(SCAN_MS, (cx) => kitOff() || this.scan(cx));
    this.scan(cx);
    // "agent-resume.panel" (a key in keys.json, or herdr-app do) opens the panel.
    cx.spawn(async () => {
      for (;;) {
        const c = await nextCommand();
        if (c === "panel") this.openPanel(false);
      }
    });
  }

  scan(cx) {
    if (this.busy) return;
    const c = config();
    const now = Date.now();
    const list = labeled();
    const plan = this.scanner.plan({
      list,
      terminals: terminals(),
      agents: agents(),
      config: c,
      now,
      agentForApp,
      autoResume,
    });
    if (plan.waiting !== this.waiting) { this.waiting = plan.waiting; cx.notify(); }
    if (!plan.hasAsyncWork) return;

    this.busy = true;
    cx.spawn(async (cx) => {
      const resumed = [];
      try {
        for (const t of plan.toForget) await forget(t.address);
        for (const t of plan.toCheckExit) await this.checkExit(t);
        for (const t of plan.toRefresh) await refreshPid(t.address, t.pid, t.labels?.["resume.pid"]);
        for (const a of plan.toRecord) await recordWithoutHook(a.address, a.agent, a.since);
        if (plan.codexTerms.length > 0) await this.matchCodex(plan.codexTerms, list);
        for (const t of plan.toUnname) {
          run("tab.rename", { id: t.labels["herdr.tab"], name: "" });
          await hc(["label", t.address, "namer.session="]);
        }
        for (const t of plan.toInspect) {
          const info = await inspect(t.address);
          this.scanner.recordInspect(t.address, t, info, Date.now());
          if (info && sessionState(info) === "waiting" && autoResume(t, list, config())) {
            if (await this.tryResume(t, info)) resumed.push(t);
          }
        }
        for (const t of plan.toResume) {
          if (await this.tryResume(t)) resumed.push(t);
        }
      } finally {
        this.busy = false;
      }
      if (resumed.length === 0) return;
      this.lastCount = resumed.length;
      if (config().toast) {
        const names = [...new Set(resumed.map((t) => AGENTS[t.labels["resume.agent"]].name))].join(", ");
        notify({
          title: resumed.length === 1 ? `${names} session resumed` : `${resumed.length} sessions resumed`,
          body: resumed.map((t) => t.labels?.where ?? t.address).join(", "),
          level: "success",
          timeout: 8000,
        });
      }
      cx.notify();
    });
  }

  // Codex: give each Codex terminal its session from the Codex session files.
  async matchCodex(codexTerms, list) {
    const sessions = await codexSessions();
    const terms = codexTerms.map((t) => ({
      address: t.address,
      cwd: t.cwd,
      session: t.labels["resume.session"] ?? "",
      since: this.scanner.agentSince[t.address] ?? 0,
      created: t.created_ms ?? 0,
    }));
    const taken = list
      .filter((t) => t.labels["resume.agent"] === "codex" && !codexTerms.includes(t))
      .map((t) => t.labels["resume.session"])
      .filter(Boolean);
    for (const change of matchCodex(terms, sessions, taken)) {
      await hc(["label", change.address, `resume.session=${change.id}`]);
    }
  }

  // The agent status went away. If the shell is the same, the agent exited: forget it.
  async checkExit(t) {
    this.scanner.markExited(t.address);
    const info = await inspect(t.address);
    if (info && !info.status && sessionState(info) === "stopped") await forget(t.address);
  }

  // Returns true when the mod typed the resume command in the terminal.
  async tryResume(t, prefetched = null) {
    const info = prefetched ?? await inspect(t.address);
    // Only a new shell (other pid) after a loss.
    if (!info || sessionState(info) !== "waiting") return false;
    // Give the new shell time to show its prompt.
    if (!this.scanner.shouldResumeAfterSettle(info, config().settleMs, Date.now())) return false;
    return resumeNow(t.address);
  }

  // From a click: a popup at the pointer. From a key: a dialog in the center.
  openPanel(atPointer = true) {
    openOverlay({
      mod: "agent-resume",
      kind: atPointer ? "popup" : "dialog",
      ...(atPointer ? { at: "pointer" } : {}),
      width: 480,
      height: 680,
      props: { panel: true },
    });
  }

  render(cx) {
    if (kitOff()) return offView();
    if (this.panel) return this.panel.render(cx);
    const t = theme();
    const on = config().enabled;
    const count = labeled().length;
    const text = on
      ? `Resume on · ${this.waiting ? `${this.waiting} waiting` : `${count} ${count === 1 ? "session" : "sessions"}`}`
      : "Resume off";
    return h_flex()
      .id("agent-resume")
      .size_full()
      .pl(14)
      .gap(6)
      .items_center()
      .justify_start()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.8)
      .text_color(t.muted)
      .cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .tooltip(this.tooltip(on))
      .on_click(() => this.openPanel())
      .child(div().flex_none().size(7).rounded(4).bg(!on ? t.dim : this.waiting ? t.blocked : t.ansi2))
      .child(div().truncate().child(text));
  }

  tooltip(on) {
    const last = this.lastCount > 0
      ? ` Last resume: ${this.lastCount} ${this.lastCount === 1 ? "session" : "sessions"}.`
      : "";
    const wait = on && this.waiting > 0 ? ` ${this.waiting} without a known session: resume them in the panel.` : "";
    return (on ? "Agent Resume monitors your agent sessions." : "Agent Resume is off.")
      + wait + last + " Click to open the panel.";
  }
}
