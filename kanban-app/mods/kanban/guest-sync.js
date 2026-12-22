import { isPushedKey, isSyncedKey } from "./protocol.js";

// Keeps the shared settings of the guest panels in step between the two windows. Each window has its own
// shared.json. This file has no import of "herdr", so a Node script can test it.

const ECHO_MS = 8000; // the main window can take this long to write a pushed value to its file
const text = value => JSON.stringify(value ?? null);
const isMap = value => !!value && typeof value === "object" && !Array.isArray(value);

export const sameView = (a, b) => a?.space === b?.space && a?.pane === b?.pane;

/**
 * The companion shows another space or terminal than before. `view` is what the main window shows.
 * "tell": a click in the companion, so the main window shows it too. "back": the companion returns to `view`.
 * "wait": decide after the settle time. "none": nothing to do.
 * Only a click in an active companion counts: the spaces also load and change on their own, and Herdr chooses the
 * next terminal when one closes (`gone`). `drifted`: the change came in the settle time, so it is not a click.
 */
export function planView({ before, now, view, settling, drifted, active, gone }) {
  // Before the first view of the main window, every change is the start of the companion.
  if (!before || !view || sameView(now, view)) return "none";
  // Still on the wrong view: a minimized window can lose the command that takes it back. An active window does not
  // try again, because that could take the keyboard from a text field.
  if (!drifted && sameView(now, before)) return active || settling ? "none" : "back";
  if (settling) return "wait";
  return active && !gone && !drifted ? "tell" : "back";
}

/** Both windows changed the value: keep the changes of each to different fields. The main window wins the rest. */
export function mergeValue(base, theirs, mine) {
  if (!isMap(theirs) || !isMap(mine)) return theirs;
  const from = isMap(base) ? base : {}, out = { ...theirs };
  for (const key of new Set([...Object.keys(from), ...Object.keys(mine)])) {
    if (text(mine[key]) === text(from[key]) || text(theirs[key]) !== text(from[key])) continue;
    if (key in mine) out[key] = mine[key];
    else delete out[key];
  }
  return out;
}

/**
 * Compares the keys of the main window (`theirs`) and of the companion (`mine`) with the last common values
 * (`base`; null on the first run: the main window wins). `pending` maps a pushed key to { value, until }: until
 * the file of the main window has the value, its old value is not a change.
 */
export function planSync({ base, theirs, mine, pending = new Map(), now = Date.now() }) {
  const first = !base, next = {}, pull = {}, push = {};
  for (const key of new Set([...Object.keys(theirs), ...Object.keys(mine), ...Object.keys(base || {})])) {
    if (!isSyncedKey(key)) continue;
    const t = theirs[key] ?? null, m = mine[key] ?? null, b = (first ? m : base[key]) ?? null;
    const sent = pending.get(key);
    if (sent) {
      if (text(t) === text(sent.value) || now > sent.until) pending.delete(key);
      else { next[key] = b; continue; }
    }
    if (text(t) === text(m)) { next[key] = t; continue; }
    if (text(m) === text(b) || !isPushedKey(key)) { pull[key] = next[key] = t; continue; }
    const value = text(t) === text(b) ? m : mergeValue(b, t, m);
    if (text(value) !== text(m)) pull[key] = value;
    if (text(value) !== text(t)) push[key] = value;
    next[key] = value;
  }
  return { base: next, pull, push };
}

export function createGuestSync({ primaryAppHome, readTextFile, shared, setShared, send, nowFn = Date.now }) {
  const file = primaryAppHome.replace(/[\\/]+$/, "") + "/shared.json";
  const pending = new Map(), known = new Set();
  let base = null, running = null;

  async function step() {
    let theirs;
    try { theirs = JSON.parse(await readTextFile(file)); } catch { return; } // read again on the next beat
    if (!isMap(theirs)) return;
    const mine = {};
    // shared() has no list of its keys. The keys of the main window and the last common keys cover the settings.
    for (const key of new Set([...Object.keys(theirs), ...Object.keys(base || {}), ...known]))
      if (isSyncedKey(key)) mine[key] = shared(key);
    const plan = planSync({ base, theirs, mine, pending, now: nowFn() });
    for (const [key, value] of Object.entries(plan.pull)) setShared(key, value);
    const requests = shared("automations.requests");
    const runs = Array.isArray(requests) && requests.length ? requests : null;
    if (runs || Object.keys(plan.push).length) {
      const result = await send({ entries: plan.push, ...(runs ? { requests: runs } : {}) });
      if (result?.ok) {
        for (const [key, value] of Object.entries(plan.push)) pending.set(key, { value, until: nowFn() + ECHO_MS });
        // "Run now" is an event: the runner of the main window takes it once.
        if (runs) {
          const sent = new Set(runs.map(text));
          setShared("automations.requests", (shared("automations.requests") || []).filter(r => !sent.has(text(r))));
        }
      } else for (const key of Object.keys(plan.push)) plan.base[key] = base?.[key] ?? theirs[key] ?? null;
    }
    base = plan.base;
  }

  return {
    /** Adds the keys of the companion's own file: a key that only the companion has. */
    async run(ownFile) {
      while (running) await running;
      running = (async () => {
        try { for (const key of Object.keys(JSON.parse(await readTextFile(ownFile)))) known.add(key); } catch {}
        await step();
      })();
      try { await running; } finally { running = null; }
    },
  };
}

/** The main window applies what the companion sent. */
export function applyPushed({ shared, setShared }, payload = {}) {
  for (const [key, value] of Object.entries(payload.entries || {})) if (isPushedKey(key)) setShared(key, value);
  if (Array.isArray(payload.requests) && payload.requests.length)
    setShared("automations.requests", [...(shared("automations.requests") || []), ...payload.requests]);
}
