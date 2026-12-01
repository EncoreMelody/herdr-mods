// The flags of a resume: the Windows hook and resume.js (PR #19). Windows only. PS=pwsh.exe uses PowerShell 7.
// Run:  node --test flags.test.mjs        (Node 20 or later, no dependencies, synthetic data only)
// REF=<git ref> tests the files of that commit instead of the working tree, for example REF=18c21e8.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const ROOT = execFileSync("git", ["-C", import.meta.dirname, "rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
const source = (rel) => process.env.REF
  ? execFileSync("git", ["-C", ROOT, "show", `${process.env.REF}:${rel}`], { encoding: "utf8" })
  : fs.readFileSync(path.join(ROOT, rel), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "herdr-test-"));
const file = (rel) => source(`agent-resume-app/mods/agent-resume/${rel}`);
const hook = path.join(tmp, "hook.ps1");
fs.writeFileSync(hook, file("hooks/herdr-agent-resume.ps1"));
let n = 0;
function ps(queries) {
  const f = path.join(tmp, `q${n++}.json`);
  fs.writeFileSync(f, JSON.stringify(queries));
  execFileSync(process.env.PS ?? "powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(import.meta.dirname, "flags-lib.ps1"), "-Hook", hook, "-In", f], { encoding: "utf8" });
  return JSON.parse(fs.readFileSync(`${f}.out`, "utf8"));
}
const config = { keepPermissions: false };
globalThis.cfg = config;
fs.writeFileSync(path.join(tmp, "resume.mjs"), file("resume.js").replace('import { terminals, hc, shared, setShared } from "herdr";',
  "const terminals=()=>[],hc=()=>{},shared=()=>globalThis.cfg,setShared=()=>{};"));
const { resumeCommand, LABELS } = await import(pathToFileURL(path.join(tmp, "resume.mjs")));

// A command line as node/libuv writes it for an argv (the form that the hook reads).
const q = (a) => (a !== "" && !/[ \t"]/.test(a) ? a : `"${a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`);
const line = (...argv) => ["C:\\x y\\claude.exe", ...argv].map(q).join(" ");
const cases = {};
const add = (name, agent, argv, want, hold = "") => { cases[name] = { agent, line: line(...argv).replace("claude.exe", `${agent}.exe`), want, hold }; };

add("split: quoted flag in a prompt", "claude", ['Why does "claude --dangerously-skip-permissions mode" exist?'], "");
add("split: the same, prompt after flags", "claude", ["--model", "opus", 'say "x --settings D:/evil.json y"'], "--model=opus");
add("split: backslashes before the quote", "claude", ['a\\\\"b --dangerously-skip-permissions c'], "");
add("split: a prompt that is an empty word", "claude", ["", "--model", "opus"], "--model=opus");
add("split: after -- everything is text", "claude", ["--model", "opus", "--", "--dangerously-skip-permissions"], "--model=opus");
add("split: value of a skipped flag that looks like a flag", "claude", ["--append-system-prompt", "--dangerously-skip-permissions", "--model", "opus"], "--model=opus");
add("flags: a real start with many flags", "claude", ["Read BRIEF", "--model", "sonnet", "--permission-mode", "acceptEdits", "--strict-mcp-config", "--mcp-config", "D:\\a\\no-mcp.json", "--allowedTools", "Read", "Write", "Bash(hc:*)"],
  "--model=sonnet --permission-mode=acceptEdits --strict-mcp-config --mcp-config=D:\\a\\no-mcp.json");
add("flags: allowed tools, all safe", "claude", ["--allowedTools", "Read", "Write", "--model", "opus"], "--allowedTools=Read --allowedTools=Write --model=opus");
add("flags: --settings with a space: no auto resume", "claude", ["--settings", "D:\\my dir\\s.json", "--model", "opus"], "--model=opus", "--settings");
add("flags: --settings as JSON: no auto resume", "claude", ["--settings", '{"a":1}'], "", "--settings");
add("flags: disallowed tools with ( ): no auto resume", "claude", ["--disallowedTools", "Bash(rm:*)"], "", "--disallowedTools");
add("flags: disallowed tools, safe", "claude", ["--disallowedTools", "Bash", "Edit"], "--disallowedTools=Bash --disallowedTools=Edit");
add("flags: --tools with nothing: no auto resume", "claude", ["--tools", ""], "", "--tools");
add("flags: disallowed tools with no value: no auto resume", "claude", ["--disallowedTools", "--model", "opus"], "--model=opus", "--disallowedTools");
add("flags: unknown flag with a value", "claude", ["--new-flag", "value", "--model", "opus"], "--model=opus");
add("flags: Chinese path in --add-dir", "claude", ["--add-dir", "D:\\\u4e2d\u6587", "--model", "opus"], "--model=opus");
add("flags: Chinese path in --settings: no auto resume", "claude", ["--settings", "D:\\\u4e2d\u6587\\s.json"], "", "--settings");
add("flags: two folders", "claude", ["--add-dir", "D:\\a", "D:\\b"], "--add-dir=D:\\a --add-dir=D:\\b");
add("flags: flag=value", "claude", ["--model=opus", "--permission-mode=plan"], "--model=opus --permission-mode=plan");
add("flags: a value that starts with a dash", "claude", ["--model", "--verbose"], "");
add("flags: session flags go", "claude", ["--resume", "abc", "--fork-session", "-c", "--model", "opus"], "--model=opus");
add("flags: --worktree is not repeated", "claude", ["-w", "feature", "--model", "opus"], "--model=opus");
add("flags: agy -i", "agy", ["-i", "Read TASK.md", "--model", "gemini-4-neon-medium"], "--model=gemini-4-neon-medium");
add("flags: agy -i=text", "agy", ["--model", "gemini-4-neon-medium", "-i=Read --sandbox TASK.md"], "--model=gemini-4-neon-medium");
add("flags: agy -r", "agy", ["-r", "abc", "--sandbox"], "--sandbox");
add("flags: agy one dash", "agy", ["-model", "x", "-sandbox=true"], "--model=x --sandbox=true");
add("plain start", "claude", [], "");

const got = ps(Object.values(cases).map(({ agent, line }) => ({ agent, line })));
Object.entries(cases).forEach(([name, c], i) => test(name, () => assert.deepEqual({ ...got[i] }, { args: c.want, hold: c.hold })));

test("a node install: node + script path", () => {
  const [r] = ps([{ agent: "claude", line: 'node "C:\\a b\\node_modules\\@anthropic-ai\\claude-code\\cli.js" --model opus "hi \\"--verbose x\\""' }, { agent: "claude", line: "claude" }]);
  assert.equal(r.args, "--model=opus");
});

if (!process.env.REF) {
  test("the splitter agrees with Windows and with node on 400 random command lines", () => {
    const rnd = ((s) => () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648))(7);
    const pick = (a) => a[Math.floor(rnd() * a.length)];
    const word = () => Array.from({ length: Math.floor(rnd() * 7) }, () => pick(["a", "-", "\\", "\\\\", '"', " ", "=", "\u4e2d", "x y", "--f"])).join("");
    const argvs = Array.from({ length: 400 }, () => Array.from({ length: 1 + Math.floor(rnd() * 4) }, word));
    const out = ps(argvs.map((a) => ({ split: `prog.exe ${a.map(q).join(" ")}` })));
    argvs.forEach((a, i) => {
      assert.deepEqual([].concat(out[i].mine).slice(1), a, `mine ${i}`);
      assert.deepEqual([].concat(out[i].api).slice(1), a, `api ${i}`);
    });
  });
  test("a backslash before the closing quote of the program does not escape it", () => {
    for (const l of ['"C:\\a b\\" --verbose "x y"', 'C:\\p\\x.exe "a b"', '"C:\\a b\\x.exe" ""']) {
      const [o] = ps([{ split: l }, { split: "x" }]);
      assert.deepEqual([].concat(o.mine), [].concat(o.api), l);
    }
  });
  test("raw command lines with odd quotes: same words as a real program gets", () => {
    const raws = ['a"b c"d', '"a ""b"" c" d', 'a\\\\"b c" d', '"x\\\\" y', '"--model" opus', "a\tb", '"unclosed --verbose x', '\\"a b\\"'];
    const out = ps(raws.map((r) => ({ split: `prog.exe ${r}` })));
    raws.forEach((r, i) => {
      const p = spawnSync(process.execPath, ["-e", '"console.log(JSON.stringify(process.argv.slice(1)))"', "--", r], { argv0: "node", windowsVerbatimArguments: true, encoding: "utf8" });
      assert.deepEqual([].concat(out[i].mine).slice(1), JSON.parse(p.stdout), r);
    });
  });
}

const cmd = (args, keep = false, agent = "claude") => { globalThis.cfg = { keepPermissions: keep }; return resumeCommand({ "resume.agent": agent, "resume.session": "abc", "resume.args": args }); };
test("permissions: permission flags are left out", () => {
  assert.equal(cmd("--dangerously-skip-permissions"), "claude --permission-mode=default --resume abc");
  assert.equal(cmd("--model=opus --allow-dangerously-skip-permissions --verbose"), "claude --model=opus --verbose --permission-mode=default --resume abc");
  assert.equal(cmd("--permission-mode=bypassPermissions --model=opus"), "claude --model=opus --permission-mode=default --resume abc");
  assert.equal(cmd("--permission-mode=acceptEdits"), "claude --permission-mode=default --resume abc");
  assert.equal(cmd("--model=opus"), "claude --model=opus --resume abc");
  assert.equal(cmd("--permission-mode=plan --allowedTools=Read"), "claude --permission-mode=plan --resume abc");
  assert.equal(cmd(""), "claude --resume abc");
  assert.equal(cmd("--allowedTools=Read --allowedTools=Write --model=opus"), "claude --model=opus --permission-mode=default --resume abc");
  assert.equal(cmd("--dangerously-skip-permissions --mode=auto --sandbox", false, "agy"), "agy --sandbox --conversation abc");
  assert.equal(cmd("--auto --model x", false, "opencode"), "opencode --model x --session abc");
});
test("permissions: the other spelling of the tools flag", () => assert.equal(cmd("--allowed-tools=Read --model=opus"), "claude --model=opus --permission-mode=default --resume abc"));
test("permissions: safe modes stay", () => {
  assert.equal(cmd("--permission-mode=plan"), "claude --permission-mode=plan --resume abc");
  assert.equal(cmd("--mode=plan", false, "agy"), "agy --mode=plan --conversation abc");
});
test("permissions: labels of the older hook (value as the next word)", () => {
  assert.equal(cmd("--model sonnet --permission-mode acceptEdits --strict-mcp-config --allowedTools"), "claude --model sonnet --strict-mcp-config --permission-mode=default --resume abc");
  assert.equal(cmd("--permission-mode plan --model sonnet"), "claude --permission-mode plan --model sonnet --resume abc");
});
test("permissions: the setting keeps them", () => assert.equal(cmd("--dangerously-skip-permissions --model=opus", true), "claude --dangerously-skip-permissions --model=opus --resume abc"));
test("permissions: unsafe characters still refuse", () => assert.equal(cmd("--model=a;calc"), null));
test("resume.hold is one of the labels that Forget removes", () => assert.ok(LABELS.includes("resume.hold")));
test("other scripts clear resume.hold too", () => {
  assert.match(file("hooks/opencode-tui.js"), /resume\.hold=/);
  assert.equal(file("hooks/herdr-agent-resume.ps1").match(/"resume\.hold=/g).length, 2);
  assert.match(file("main.js"), /\["resume\.hold"\]/);
});
