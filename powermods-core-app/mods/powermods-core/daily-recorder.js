// The Daily Log recorder: links each agent session to the Herdr tab and space where it runs.
//
// A session file (Claude Code, Codex) knows its folder, not its tab. The labels that agent-resume
// writes on a terminal give the session id (resume.session) and the tab (herdr.tab). Every 5 s
// the status copy of the core writes, for each live terminal with a session:
//   data/daily-log/sessions.json = { version: 1, sessions: { <session id>: {
//     agent, terminal, machine, tab (its name, or null when nobody named it), tabId, space, spaceId,
//     first, last } } }
// The daily-log mod reads the file: the name of the tab of a session, and its terminal while it
// lives. Entries older than 90 days go. Nothing runs when daily-log is not installed or is off.

import { terminals, spaces, shared, appHome, readTextFile, writeTextFile, checking } from "herdr";
import * as fs from "fs/promises";

const EVERY_MS = 5000;
const TOUCH_MS = 60000; // "last" of an unchanged entry moves once a minute, not on every tick
const PRUNE_MS = 3600000;
const KEEP_MS = 90 * 86400000;

// One recorder for the module: only the status copy of the core calls pumpDailyRecorder.
const REC = { map: null, pruneAt: 0, text: null, at: 0, busy: false, installed: null };

const base = () => String(appHome()).replace(/\\/g, "/").replace(/\/+$/, "");

/** Called by the 500 ms timer of the status copy; records at most every 5 s. */
export function pumpDailyRecorder(cx) {
  if (checking() || REC.busy || Date.now() - REC.at < EVERY_MS) return;
  const off = shared("herdr-mods.disabled");
  if (Array.isArray(off) && off.includes("daily-log")) return;
  REC.at = Date.now();
  REC.busy = true;
  cx.spawn(async () => {
    try { await record(); } catch { REC.map = null; REC.pruneAt = 0; } finally { REC.busy = false; }
  });
}

async function record() {
  if (REC.installed === null) REC.installed = (await readTextFile(`${base()}/mods/daily-log/mod.json`)) !== null;
  if (!REC.installed) return;
  const dir = `${base()}/data/daily-log`;
  const path = `${dir}/sessions.json`;
  if (!REC.map) {
    REC.text = await readTextFile(path);
    try { REC.map = JSON.parse(REC.text ?? "{}")?.sessions ?? {}; } catch { REC.map = {}; }
  }

  const tabs = new Map();
  for (const sp of spaces() ?? []) for (const t of sp.tabs ?? []) tabs.set(t.id, { tab: t, space: sp });

  const now = Date.now();
  let changed = false;
  for (const term of terminals() ?? []) {
    if (term.state !== "live") continue;
    const l = term.labels ?? {};
    const session = l["resume.session"];
    const tabId = l["herdr.tab"];
    if (!session || !tabId) continue;
    // A terminal on another machine has the address "<machine>/t7"; its labels hold the bare tab id.
    const addr = String(term.address ?? "");
    const machine = addr.includes("/") ? addr.slice(0, addr.indexOf("/")) : null;
    const hit = tabs.get(machine ? `${machine}/${tabId}` : tabId) ?? tabs.get(tabId);
    if (!hit) continue;
    const old = REC.map[session];
    // Keep the last name after /clear, including when checking for changes.
    const rec = {
      agent: l["resume.agent"] ?? null,
      terminal: addr,
      machine,
      tab: (hit.tab.named ? hit.tab.name : null) ?? old?.tab ?? null,
      tabId: hit.tab.id,
      space: hit.space.name,
      spaceId: hit.space.id,
    };
    const same = old && old.terminal === rec.terminal && old.tab === rec.tab && old.space === rec.space && old.tabId === rec.tabId;
    if (same && now - (old.last ?? 0) < TOUCH_MS) continue;
    REC.map[session] = { ...rec, first: old?.first ?? now, last: now };
    changed = true;
  }
  if (now >= REC.pruneAt) {
    for (const [id, v] of Object.entries(REC.map)) {
      if (now - (Number(v?.last) || 0) > KEEP_MS) { delete REC.map[id]; changed = true; }
    }
    REC.pruneAt = now + PRUNE_MS;
  }
  if (!changed) return;

  await fs.mkdir(dir, { recursive: true });
  const text = JSON.stringify({ version: 1, sessions: REC.map }) + "\n";
  try {
    await writeTextFile(path, text, REC.text ?? null);
    REC.text = text;
  } catch {
    REC.map = null; REC.pruneAt = 0; // the file changed under us: read it again on the next tick
  }
}
