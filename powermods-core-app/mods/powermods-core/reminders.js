// Persistent Agent Reminders service hosted in powermods-core.
// Stores active reminders in shared("herdr-mods.agentReminders") so agent-cards and kanban
// stay synchronized across layouts and restarts.

import { agents, checking, focused, machines, notify, openOverlay, panes, playSound, run, setShared, shared, spaces } from "herdr";

export const KEY_REMINDERS = "herdr-mods.agentReminders";
export const KEY_HIDDEN_AGENTS = "herdr-mods.hiddenAgents";
export const KEY_SOUND = "powermods-core.reminderSound";

export const PRESETS = [5, 15, 30, 60];
export const MAX_MINUTES = 10080; // 7 days

const POLL_MS = 1000;
const STALE_MS = 5000;

const STATE = (globalThis.__powermodsReminders ??= { beat: 0, lastTick: 0, dueCycle: 0 });

export const remindersAlive = () => Date.now() - STATE.beat < STALE_MS;
export const reminderSoundOn = () => shared(KEY_SOUND) !== false;

export function allReminders() {
  const v = shared(KEY_REMINDERS);
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

export function getReminder(address) {
  if (!address) return null;
  const r = allReminders()[address];
  return r && typeof r === "object" ? r : null;
}

export function dueReminders() {
  return Object.values(allReminders())
    .filter((r) => r && r.status === "due")
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
}

export function scheduledReminders() {
  return Object.values(allReminders())
    .filter((r) => r && r.status === "scheduled")
    .sort((a, b) => (a.dueAt ?? 0) - (b.dueAt ?? 0));
}

export function formatRemaining(dueAt, now = Date.now()) {
  const diff = Math.max(0, dueAt - now);
  if (diff < 60000) return "<1m";
  const mins = Math.ceil(diff / 60000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  if (hours < 24) return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remH = hours % 24;
  return remH > 0 ? `${days}d ${remH}h` : `${days}d`;
}

export function formatOverdue(dueAt, now = Date.now()) {
  const diff = Math.max(0, now - dueAt);
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

export function agentLabel(a) {
  if (!a) return "Agent";
  const prog = a.program?.name || a.app || "";
  const tabName = String(a.tab_name ?? "").trim();
  const cleanTitle = String(a.title ?? "").replace(/^[^\p{L}\p{N}]+/u, "").trim();
  const titleTelling = cleanTitle && cleanTitle !== prog && !/^[~/]|^[A-Za-z]:\\/.test(cleanTitle) && !cleanTitle.includes("@")
    && cleanTitle.toLowerCase() !== a.program?.key;
  const tabNamed = tabName && !/^\d+$/.test(tabName) && tabName !== prog;
  if (tabNamed) return tabName;
  if (titleTelling) return cleanTitle;
  return a.space_name || prog || a.address;
}

export function resolveFocusedAgent() {
  const f = focused();
  if (!f) return null;
  const list = agents();
  if (!list.length) return null;
  if (f.agent) {
    const match = list.find((a) => a.address === f.agent);
    if (match) return match;
  }
  if (f.terminal) {
    const match = list.find((a) => a.address === f.terminal);
    if (match) return match;
  }
  if (f.pane) {
    const match = list.find((a) => a.pane === f.pane);
    if (match) return match;
  }
  return null;
}

export function setReminder({ address, minutes, note = "", label = "" }) {
  const addr = String(address ?? "").trim();
  const mins = Number(minutes);
  if (!addr || !Number.isFinite(mins) || mins < 1 || mins > MAX_MINUTES) return null;
  const now = Date.now();
  const cleanNote = String(note ?? "").trim();
  const next = { ...allReminders() };
  next[addr] = {
    address: addr,
    dueAt: now + Math.round(mins * 60000),
    createdAt: now,
    note: cleanNote,
    status: "scheduled",
    firedAt: null,
    label: String(label ?? "").trim() || addr,
  };
  setShared(KEY_REMINDERS, next);
  return next[addr];
}

export function completeReminder(address) {
  const addr = String(address ?? "").trim();
  if (!addr) return false;
  const cur = allReminders();
  if (!Object.prototype.hasOwnProperty.call(cur, addr)) return false;
  const next = { ...cur };
  delete next[addr];
  setShared(KEY_REMINDERS, next);
  return true;
}

export function openReminderDialog(target) {
  if (!target?.address) return null;
  return openOverlay({
    mod: "powermods-core",
    kind: "dialog",
    width: 420,
    props: {
      part: "reminder",
      address: target.address,
      label: target.label || agentLabel(target),
      spaceName: target.space_name || target.spaceName || "",
    },
  });
}

export function focusNextDue() {
  const due = dueReminders();
  if (!due.length) return;
  const idx = STATE.dueCycle % due.length;
  STATE.dueCycle = idx + 1;
  const target = due[idx];
  const live = agents().find((a) => a.address === target.address);
  if (live?.pane) run("pane.focus", { pane: live.pane });
  else run("pane.focus", { terminal: target.address });
}

function restoreHiddenAgents(addresses) {
  if (!addresses.length) return;
  const raw = shared(KEY_HIDDEN_AGENTS);
  if (!Array.isArray(raw) || raw.length === 0) return;
  const toRestore = new Set(addresses);
  const next = raw.filter((addr) => typeof addr === "string" && !toRestore.has(addr));
  if (next.length !== raw.length) setShared(KEY_HIDDEN_AGENTS, next);
}

/** Advances scheduled reminders to due, prunes closed agents, auto-restores hidden due agents,
 *  and emits a consolidated clickable toast and sound once per firing batch. */
export function pumpReminders(_cx) {
  const now = Date.now();
  STATE.beat = now;
  if (checking()) return;
  if (now - STATE.lastTick < POLL_MS) return;
  STATE.lastTick = now;

  const map = allReminders();
  const keys = Object.keys(map);
  if (keys.length === 0) return;

  const canPrune = spaces().length > 0;
  const liveAgents = agents();
  const liveMap = new Map(liveAgents.map((a) => [a.address, a]));
  const offlineSet = new Set((machines() ?? []).filter((m) => m.name && m.layout === "unavailable").map((m) => m.name));
  // Also preserve reminders if pane list still knows the terminal (brief OSC gap).
  const liveTerms = new Set(panes().map((p) => p.terminal).filter(Boolean));

  const nextMap = {};
  const newlyDue = [];
  let changed = false;

  for (const addr of keys) {
    const r = map[addr];
    if (!r || typeof r !== "object") { changed = true; continue; }
    const isRemoteOffline = addr.includes("/") && offlineSet.has(addr.split("/")[0]);
    const isLive = liveMap.has(addr) || liveTerms.has(addr);
    if (canPrune && !isLive && !isRemoteOffline) {
      changed = true;
      continue;
    }

    const liveAgent = liveMap.get(addr);
    const label = liveAgent ? agentLabel(liveAgent) : (r.label || addr);

    if (r.status === "scheduled" && typeof r.dueAt === "number" && now >= r.dueAt) {
      const updated = { ...r, status: "due", firedAt: now, label };
      nextMap[addr] = updated;
      newlyDue.push(updated);
      changed = true;
    } else {
      nextMap[addr] = label !== r.label ? ((changed = true), { ...r, label }) : r;
    }
  }

  if (changed) setShared(KEY_REMINDERS, nextMap);

  if (newlyDue.length > 0) {
    restoreHiddenAgents(newlyDue.map((d) => d.address));
    if (newlyDue.length === 1) {
      const item = newlyDue[0];
      const live = liveMap.get(item.address);
      const action = live?.pane ? { name: "pane.focus", args: { pane: live.pane } } : { name: "pane.focus", args: { terminal: item.address } };
      notify({
        title: `Reminder: ${item.label}`,
        body: item.note || "Agent reminder is due.",
        level: "warning",
        timeout: 10000,
        action,
      });
    } else {
      const first = newlyDue[0];
      const live = liveMap.get(first.address);
      const action = live?.pane ? { name: "pane.focus", args: { pane: live.pane } } : { name: "pane.focus", args: { terminal: first.address } };
      const summary = newlyDue.map((d) => (d.note ? `${d.label}: ${d.note}` : d.label)).join(" · ");
      notify({
        title: `${newlyDue.length} agent reminders due`,
        body: summary.slice(0, 240),
        level: "warning",
        timeout: 10000,
        action,
      });
    }
    if (reminderSoundOn()) playSound("blocked");
  }
}
