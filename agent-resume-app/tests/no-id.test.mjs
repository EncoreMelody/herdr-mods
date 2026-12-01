// No session id: the real scan of main.js runs in a fake Herdr (no app, no terminals).
// Run:  node --test no-id.test.mjs        (Node 20 or later, no dependencies, synthetic data only)
// REF=<git ref> tests the files of that commit instead of the working tree, for example REF=bf6f92f.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = execFileSync("git", ["-C", import.meta.dirname, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const source = (rel) => process.env.REF
  ? execFileSync("git", ["-C", ROOT, "show", `${process.env.REF}:${rel}`], { encoding: "utf8" })
  : fs.readFileSync(path.join(ROOT, rel), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-test-"));
const w = globalThis.W = { terms: new Map(), shared: {}, sent: [], notes: [], sessions: [] };
const stub = {
  "herdr": `const w = globalThis.W; const list = () => [...w.terms.values()];
    export const terminals = () => list().map((t) => ({ ...t })), agents = () => list().filter((t) => t.status && t.state === "live").map((t) => ({ address: t.address, app: t.app }));
    export const shared = (k) => w.shared[k] ?? null, setShared = (k, v) => { w.shared[k] = v; }, notify = (n) => w.notes.push(n), run = () => {}, props = () => ({}), theme = () => ({}),
      openOverlay = () => {}, closeOverlay = () => {}, nextCommand = () => new Promise(() => {}), window = () => ({}), home = () => "X:/none";
    export const hc = async (a) => { const t = w.terms.get(a[1]);
      if (a[0] === "get") return t ? { code: 0, stdout: JSON.stringify({ ...t, foreground: { name: t.status ? "agent.exe" : "pwsh.exe" } }) } : { code: 1 };
      if (a[0] === "label") { for (const kv of a.slice(2)) { const i = kv.indexOf("="); const v = kv.slice(i + 1); if (v) t.labels[kv.slice(0, i)] = v; else delete t.labels[kv.slice(0, i)]; } return { code: 0 }; }
      if (a[0] === "send") { w.sent.push([a[1], a[2]]); return { code: 0 }; } };`,
  "gpui-kit": "export class View {}; export const div = () => {}, svg = div;",
  "gpui-base": "export const h_flex = () => {}, v_flex = h_flex;",
};
for (const [n, t] of Object.entries(stub)) fs.writeFileSync(path.join(tmp, `${n}.mjs`), t);
for (const f of ["main", "resume", "codex", "panel"]) {
  let t = source(`agent-resume-app/mods/agent-resume/${f}.js`);
  t = t.replace(/from "(herdr|gpui-kit|gpui-base)"/g, 'from "./$1.mjs"').replace(/from "\.\/(\w+)\.js"/g, 'from "./$1.mjs"');
  if (f === "codex") t = t.replace('import * as fs from "fs/promises";', "").replace(/export async function codexSessions\(\) \{[\s\S]*?\n\}/, "export async function codexSessions() { return globalThis.W.sessions; }");
  fs.writeFileSync(path.join(tmp, `${f}.mjs`), t);
}
const imp = (f) => import(pathToFileURL(path.join(tmp, `${f}.mjs`)));
const { default: AgentResume } = await imp("main");
const R = await imp("resume");
const { matchCodex } = await imp("codex");

let now = 1e9;
Date.now = () => now;
const APP = { claude: "claude-code", agy: "antigravity", codex: "codex", opencode: "opencode" };
const ID = "1dc47dea-08cf-454a-a4f1-0931ab3aeb46";
function world(terms, config = {}) {
  now = 1e9; w.sent = []; w.notes = []; w.sessions = []; w.shared = { "agent-resume.config": config };
  w.terms = new Map(terms.map((t, i) => [`t${i}`, { address: `t${i}`, state: "live", pid: 100 + i, cwd: "D:/p", labels: {}, argv: ["pwsh"], created_ms: 5e8, status: null, app: null, ...t }]));
}
let cx, mod;
const pending = [];
async function start() { cx = { notify() { cx.n++; }, n: 0, spawn(f) { pending.push(f(cx)); }, timer: { every() {} } }; mod = new AgentResume(); pending.length = 0; mod.init({}, cx); await settle(); }
const settle = async () => { await pending[0]; for (let i = 0; i < 60; i++) await null; pending.length = 0; };
async function scans(n) { for (let i = 0; i < n; i++) { now += 3000; mod.scan(cx); await settle(); } }
// a terminal after a reboot: labels of before, a new shell pid, no status
const lost = (agent, session, o = {}) => ({ labels: { "resume.agent": agent, "resume.pid": "9", ...(session ? { "resume.session": session } : {}), ...o.labels }, ...o.t });
const typed = () => w.sent.map(([a, c]) => `${a}: ${c}`);

test("known session: resumed on its own, once", async () => {
  world([lost("agy", ID)]); await start(); await scans(6);
  assert.deepEqual(typed(), [`t0: agy --conversation ${ID}`]);
});
test("no id: no session: nothing is typed, and it is counted as waiting", async () => {
  world([lost("agy", "")]); await start(); await scans(6);
  assert.deepEqual(typed(), []); assert.equal(mod.waiting, 1);
});
test("no id: two in one folder, no session: nothing is typed", async () => {
  world([lost("claude", ""), lost("claude", "")]); await start(); await scans(6);
  assert.deepEqual(typed(), []); assert.equal(mod.waiting, 2);
});
test("no id: the person resumes it in the panel: the last command is typed", async () => {
  world([lost("claude", "")]); await start(); await scans(3);
  assert.equal(await R.resumeNow("t0"), true); assert.deepEqual(typed(), ["t0: claude --continue"]);
});
test("no id: after that it is not counted any more", async () => {
  world([lost("claude", "")]); await start(); await scans(2); await R.resumeNow("t0"); await scans(1);
  assert.equal(mod.waiting, 0);
});
test("no id: setting on, one agent in the folder: typed on its own", async () => {
  world([lost("claude", "")], { autoLast: true }); await start(); await scans(6);
  assert.deepEqual(typed(), ["t0: claude --continue"]);
});
test("no id: setting on, two in the folder: still nothing without a session", async () => {
  world([lost("claude", ""), lost("claude", ID)], { autoLast: true }); await start(); await scans(6);
  assert.deepEqual(typed(), [`t1: claude --resume ${ID}`]); assert.equal(mod.waiting, 1);
});
test("no id: setting on, other folder or other agent does not count", async () => {
  world([lost("claude", ""), lost("claude", "", { t: { cwd: "D:/q" } }), lost("agy", "")], { autoLast: true }); await start(); await scans(6);
  assert.equal(w.sent.length, 3);
});
test("no id: the same folder in another spelling counts", async () => {
  world([lost("claude", ""), lost("claude", "", { t: { cwd: "d:\\P\\" } })], { autoLast: true }); await start(); await scans(6);
  assert.deepEqual(typed(), []);
});
test("auto resume off: nothing typed, nothing counted... but the panel still has it", async () => {
  world([lost("agy", ID)], { enabled: false }); await start(); await scans(6);
  assert.deepEqual(typed(), []); assert.equal(R.labeled().length, 1);
});
test("a limiting flag is missing: waits, also with a session", async () => {
  world([lost("claude", ID, { labels: { "resume.hold": "--settings" } })]); await start(); await scans(6);
  assert.deepEqual(typed(), []); assert.equal(mod.waiting, 1);
});
test("a running agent is never counted as waiting", async () => {
  world([{ ...lost("agy", ""), status: "idle", app: "antigravity" }]); await start(); await scans(6);
  assert.equal(mod.waiting, 0); assert.deepEqual(typed(), []);
});

const PS = (...words) => ["C:\\x\\pwsh.exe", "-NoExit", "-Command", "& " + words.map((x) => `'${x.replace(/'/g, "''")}'`).join(" ")];
const rec = async (agent, argv, { appears = 3000 } = {}) => {
  world([]); await start(); await scans(1);
  w.terms.set("t9", { address: "t9", state: "live", pid: 500, cwd: "D:/p", labels: {}, argv, created_ms: now, status: null, app: null });
  now += appears - 3000; await scans(1);
  Object.assign(w.terms.get("t9"), { status: "idle", app: APP[agent] });
  await scans(6);
  return w.terms.get("t9").labels;
};
test("no id: no hook, tab opened from a list: the id comes from the command", async () => {
  const l = await rec("agy", PS("agy", "--conversation", ID));
  assert.equal(l["resume.agent"], "agy"); assert.equal(l["resume.session"], ID);
});
test("no id: each agent's own form", async () => {
  assert.equal((await rec("claude", PS("claude", "--resume", ID)))["resume.session"], ID);
  assert.equal((await rec("opencode", PS("opencode", "--session", "ses_dcf41f80dffeVczxn2jeKWj1kA")))["resume.session"], "ses_dcf41f80dffeVczxn2jeKWj1kA");
  assert.equal((await rec("codex", PS("codex", "--no-daemon", "resume", ID)))["resume.session"], ID);
  assert.equal((await rec("agy", ["C:\\b\\agy.exe", "--conversation", ID]))["resume.session"], ID);
});
test("no id: text of a prompt is not an id", async () => {
  assert.equal((await rec("claude", PS("claude", `use --resume ${ID} now`)))["resume.session"], undefined);
  assert.equal((await rec("claude", PS("claude", `it's '--resume' '${ID}'`)))["resume.session"], undefined);
  assert.equal((await rec("claude", ["claude.exe", `--resume ${ID}`]))["resume.session"], undefined);
});
test("no id: quotes in a prompt do not break it into words", async () => {
  assert.equal((await rec("claude", PS("claude", `a'--resume'${ID}'b`)))["resume.session"], undefined);
});
test("no id: the short form of agy", async () => {
  assert.equal((await rec("agy", PS("agy", "-r", ID)))["resume.session"], ID);
});
test("no id: another program, a flag as the id, or a short word", async () => {
  assert.equal((await rec("claude", PS("node", "--resume", ID)))["resume.session"], undefined);
  assert.equal((await rec("claude", PS("claude", "--resume", "--dangerously-skip-permissions")))["resume.session"], undefined);
  assert.equal((await rec("claude", PS("claude", "--resume", "last")))["resume.session"], undefined);
});
test("no id: a shell whose first agent is long gone: its command says nothing", async () => {
  assert.equal((await rec("agy", PS("agy", "--conversation", ID), { appears: 300000 }))["resume.session"], undefined);
});
test("no id: the agent is the terminal's own program: its command always counts", async () => {
  assert.equal((await rec("agy", ["agy", "--conversation", ID], { appears: 300000 }))["resume.session"], ID);
});
test("no id: seen on the first scan (the mod started later): a shell's command is not trusted", async () => {
  world([{ argv: PS("agy", "--conversation", ID), status: "idle", app: "antigravity" }]); await start(); await scans(6);
  assert.equal(w.terms.get("t0").labels["resume.session"], undefined);
});

const S = (id, startMs) => ({ id, cwd: "D:/p", startMs });
const T = (o) => ({ address: "t1", cwd: "D:/p", session: "", since: 0, created: 1000, ...o });
const got = (terms, list) => matchCodex(terms, list, []).map((c) => `${c.address}:${c.id}`).join();
test("Codex before the mod: an old session from elsewhere is not taken", () => assert.equal(got([T()], [S("OLD", 500)]), ""));
test("Codex before the mod: one session after the terminal was made: taken", () => assert.equal(got([T()], [S("A", 2000), S("OLD", 500)]), "t1:A"));
test("Codex before the mod: two possible sessions: left empty", () => assert.equal(got([T()], [S("B", 3000), S("A", 2000)]), ""));
test("Codex before the mod: two such terminals: left empty", () => assert.equal(got([T(), T({ address: "t2" })], [S("A", 2000)]), ""));
test("Codex before the mod: the time of the terminal is not known: left empty", () => assert.equal(got([T({ created: 0 })], [S("A", 2000)]), ""));
test("Codex before the mod: a terminal the mod saw start is as before", () => assert.equal(got([T({ since: 1500 })], [S("B", 3000), S("A", 2000)]), "t1:B"));
test("Codex before the mod: a known terminal beside it does not block", () => assert.equal(got([T(), T({ address: "t2", session: "K", since: 5 })], [S("A", 2000), S("K", 1500)]), "t1:A"));
test("Codex before the mod: in the real scan: one session since the terminal was made is taken", async () => {
  world([{ status: "idle", app: "codex" }]); w.sessions = [S("A", 8e8), S("OLD", 4e8)]; await start(); await scans(4);
  assert.equal(w.terms.get("t0").labels["resume.session"], "A");
});
test("Codex before the mod: in the real scan: Codex that ran before the mod, two sessions in the folder: no session, no resume", async () => {
  world([{ status: "idle", app: "codex" }]); w.sessions = [S("B", 9e8), S("A", 8e8)]; await start(); await scans(4);
  const t = w.terms.get("t0"); assert.equal(t.labels["resume.agent"], "codex"); assert.equal(t.labels["resume.session"], undefined);
  Object.assign(t, { status: null, app: null, pid: 777 }); mod = null; w.sent = []; await start(); await scans(6);
  assert.deepEqual(typed(), []); assert.equal(mod.waiting, 1);
});
