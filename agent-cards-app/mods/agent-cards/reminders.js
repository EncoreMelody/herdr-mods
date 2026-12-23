// Shared Agent Reminders helpers for agent-cards.
// Reads shared("herdr-mods.agentReminders") maintained by powermods-core, with a lightweight
// fallback ticker when powermods-core is not mounted in the current layout.

import { agents, checking, machines, notify, openOverlay, panes, playSound, setShared, shared, spaces } from "herdr";

export const KEY_REMINDERS = "herdr-mods.agentReminders";
const KEY_HIDDEN_AGENTS = "herdr-mods.hiddenAgents";
const KEY_SOUND = "powermods-core.reminderSound";

export function allReminders() {
  const v = shared(KEY_REMINDERS);
  return v && typeof v === "object" && !Array.isArray(v) ? v : {};
}

export function reminderOf(address) {
  if (!address) return null;
  const r = allReminders()[address];
  return r && typeof r === "object" ? r : null;
}

export function hasActiveReminders() {
  return Object.keys(allReminders()).length > 0;
}

export function completeReminder(address) {
  const cur = allReminders();
  if (!address || !Object.prototype.hasOwnProperty.call(cur, address)) return false;
  const next = { ...cur };
  delete next[address];
  setShared(KEY_REMINDERS, next);
  return true;
}

export function openReminderDialog(a, label) {
  if (!a?.address || a.demo) return;
  const api = globalThis.powermods?.reminders;
  if (api?.open) {
    api.open({ address: a.address, label, space_name: a.space_name || "" });
    return;
  }
  openOverlay({
    mod: "powermods-core",
    kind: "dialog",
    width: 420,
    props: { part: "reminder", address: a.address, label, spaceName: a.space_name || "" },
  });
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

/** Fallback tick used only when powermods-core's status bar ticker is not running. */
export function fallbackTickReminders() {
  if (checking()) return;
  if (globalThis.powermods?.reminders?.alive?.()) return;
  const map = allReminders();
  const keys = Object.keys(map);
  if (!keys.length) return;

  const now = Date.now();
  const canPrune = spaces().length > 0;
  const liveAgents = agents();
  const liveMap = new Map(liveAgents.map((a) => [a.address, a]));
  const liveTerms = new Set(panes().map((p) => p.terminal).filter(Boolean));
  const offlineSet = new Set((machines() ?? []).filter((m) => m.name && m.layout === "unavailable").map((m) => m.name));

  const nextMap = {};
  const newlyDue = [];
  let changed = false;

  for (const addr of keys) {
    const r = map[addr];
    if (!r || typeof r !== "object") { changed = true; continue; }
    const isRemoteOffline = addr.includes("/") && offlineSet.has(addr.split("/")[0]);
    if (canPrune && !liveMap.has(addr) && !liveTerms.has(addr) && !isRemoteOffline) {
      changed = true;
      continue;
    }
    if (r.status === "scheduled" && typeof r.dueAt === "number" && now >= r.dueAt) {
      const updated = { ...r, status: "due", firedAt: now };
      nextMap[addr] = updated;
      newlyDue.push(updated);
      changed = true;
    } else {
      nextMap[addr] = r;
    }
  }

  if (changed) setShared(KEY_REMINDERS, nextMap);
  if (!newlyDue.length) return;

  const rawHidden = shared(KEY_HIDDEN_AGENTS);
  if (Array.isArray(rawHidden) && rawHidden.length) {
    const restore = new Set(newlyDue.map((d) => d.address));
    const kept = rawHidden.filter((addr) => typeof addr === "string" && !restore.has(addr));
    if (kept.length !== rawHidden.length) setShared(KEY_HIDDEN_AGENTS, kept);
  }

  const first = newlyDue[0];
  const live = liveMap.get(first.address);
  const action = live?.pane ? { name: "pane.focus", args: { pane: live.pane } } : { name: "pane.focus", args: { terminal: first.address } };
  if (newlyDue.length === 1) {
    notify({ title: `Reminder: ${first.label || first.address}`, body: first.note || "Agent reminder is due.", level: "warning", timeout: 10000, action });
  } else {
    const summary = newlyDue.map((d) => (d.note ? `${d.label || d.address}: ${d.note}` : (d.label || d.address))).join(" · ");
    notify({ title: `${newlyDue.length} agent reminders due`, body: summary.slice(0, 240), level: "warning", timeout: 10000, action });
  }
  if (shared(KEY_SOUND) !== false) playSound("blocked");
}
