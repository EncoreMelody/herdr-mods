"""Mutation test: break one condition of the mod at a time; a test must fail. Every file is restored.
Run in a clean checkout: python mutate.py   (Python 3.9 or later, Node 20 or later; a few minutes)"""
import os
import pathlib
import subprocess

T = pathlib.Path(__file__).resolve().parent
M = T.parent / "mods" / "agent-resume"
C, R, N, H = M / "codex.js", M / "resume.js", M / "main.js", M / "hooks" / "herdr-agent-resume.ps1"
new, flg, nid = [T / f"{n}.test.mjs" for n in ("codex-new", "flags", "no-id")]
MUT = [
    # codex.js
    (C, "newest.startMs <= current.startMs", "newest.startMs < current.startMs - 1e9", [new]),
    (C, "if (current && newest", "if (!current || newest", [new]),
    (C, "sameCwd.length !== 1 || !t.since", "!t.since", [new]),
    (C, "!t.since || newest.startMs < t.since) continue;\n      const", "!t.since) continue;\n      const", [new]),
    (C, "unknown.length !== 1 || possible.length !== 1", "possible.length !== 1", [nid]),
    (C, "unknown.length !== 1 || possible.length !== 1", "unknown.length !== 1", [nid]),
    (C, "!o.session && !o.since", "true", [nid]),
    (C, "t.created ? candidates", "true ? candidates", [nid]),
    (C, "s.startMs >= t.created", "true", [nid]),
    (C, "if (!t.since) {", "if (false) {", [nid]),
    # resume.js: permissions
    (R, '"--dangerously-skip-permissions", "--allow', '"--allow', [flg]),
    (R, '"--allow-dangerously-skip-permissions", "--auto"', '"--auto"', [flg]),
    (R, '-permissions", "--auto",', '-permissions",', [flg]),
    (R, '"--allowedTools", "--allowed-tools",\n]', '"--allowed-tools",\n]', [flg]),
    (R, '"--allowedTools", "--allowed-tools",\n]', '"--allowedTools",\n]', [flg]),
    (R, 'new Set(["--permission-mode", "--mode"])', 'new Set(["--mode"])', [flg]),
    (R, 'new Set(["--permission-mode", "--mode"])', 'new Set(["--permission-mode"])', [flg]),
    (R, '["default", "manual", "plan", "dontAsk"]', '["default", "manual", "dontAsk"]', [flg]),
    (R, '["default", "manual", "plan", "dontAsk"]', '["default", "manual", "plan", "dontAsk", "acceptEdits"]', [flg]),
    (R, "if (inline === undefined) while", "if (false) while", [flg]),
    (R, "keep.push(words[i - values.length], ...values)", "keep.push(words[i - values.length])", [flg]),
    (R, "if (!config().keepPermissions) {", "if (true) {", [flg]),
    (R, "if (cut && agent === AGENTS.claude", "if (agent === AGENTS.claude", [flg]),
    (R, "if (cut && agent === AGENTS.claude", "if (cut", [flg]),
    (R, "&& !/(^| )--permission-mode\\b/.test(args)", "", [flg]),
    (R, '"resume.args", "resume.hold", "resume.tried"];', '"resume.args", "resume.tried"];', [flg]),
    # resume.js: the id in the command
    (R, 'if (program !== agentId) return "";', "", [nid]),
    (R, "if (shell && !(since", "if (false && !(since", [nid]),
    (R, "!(since && info.created_ms &&", "!(info.created_ms &&", [nid]),
    (R, "since - info.created_ms <= FRESH_MS", "true", [nid]),
    (R, "{7,}$/.test(id)", "*$/.test(id)", [nid]),
    (R, "/^[A-Za-z0-9][A-Za-z0-9_-]{7,}$/", "/^[A-Za-z0-9_-]{7,}$/", [nid]),
    (R, "((?:[^']|'')*)", "([^']*)", [nid]),
    (R, 'claude: ["--resume", "-r"], codex', 'claude: ["-r"], codex', [nid]),
    (R, 'codex: ["resume"]', 'codex: []', [nid]),
    (R, 'agy: ["--conversation", "--resume", "-r"]', 'agy: ["--resume", "-r"]', [nid]),
    (R, 'agy: ["--conversation", "--resume", "-r"]', 'agy: ["--conversation"]', [nid]),
    (R, 'opencode: ["--session", "-s"]', 'opencode: ["-s"]', [nid]),
    (R, '.replace(/\\.(exe|cmd)$/i, "")', "", [nid]),
    # main.js
    (N, 'if (!c.enabled || l["resume.hold"]) return false;', 'if (!c.enabled) return false;', [nid]),
    (N, 'if (!c.enabled || l["resume.hold"]) return false;', 'if (l["resume.hold"]) return false;', [nid]),
    (N, 'if (l["resume.session"]) return true;', "", [nid]),
    (N, "if (!c.autoLast) return false;", "", [nid]),
    (N, 'o.labels["resume.agent"] === l["resume.agent"] && same', "same", [nid]),
    (N, '=== l["resume.agent"] && sameFolder(o.cwd, t.cwd)', '=== l["resume.agent"]', [nid]),
    (N, 'else if (t.pid && sessionState(t) === "waiting") waiting++', "else waiting++", [nid]),
    (N, "if (waiting !== this.waiting) { this.waiting = waiting;", "if (false) { this.waiting = waiting;", [nid]),
    (N, "a.agent, a.since)", "a.agent, 0)", [nid]),
    (N, "created: t.created_ms ?? 0,", "", [nid]),
    # hook
    (H, "if ($n % 2 -eq 1) {", "if ($false) {", [flg]),
    (H, "[Math]::Floor($n / 2)", "$n", [flg]),
    (H, "-eq '\\' -and -not $first) {", "-eq '\\') {", [flg]),
    (H, "if ($quoted -and -not $first -and $i + 1", "if ($false -and $i + 1", [flg]),
    (H, "if ($tok -eq '--') { break }\n        if ($tok -notmatch", "if ($tok -notmatch", [flg]),
    (H, "if ($def.skip -ccontains $name) {", "if ($false) {", [flg]),
    (H, "if ($Agent -eq 'agy' -and $name", "if ($false -and $name", [flg]),
    (H, "[A-Za-z0-9_.:/\\\\=-]*$'", "[\\w.:/\\\\=-]*$'", [flg]),
    (H, "$safe = '^[A-Za-z0-9_.:/\\\\=]", "$safe = '^[A-Za-z0-9_.:/\\\\=-]", [flg]),
    (H, "if (-not $ok -and -not $hold -and $def.limits", "if ($false -and $def.limits", [flg]),
    (H, "-and -not $hold -and $def.limits -ccontains $name", "-and -not $hold", [flg]),
    (H, "$_ -notmatch $safe }).Count -eq 0", "$false }).Count -eq 0", [flg]),
    (H, "if ($list.Count -gt 0 -and", "if (", [flg]),
    (H, "foreach ($value in $list) { $keep.Add(\"$name=$value\") }", "$keep.Add(\"$name=$($list[0])\")", [flg]),
    (H, "elseif ($inline -match '^(true|false)$')", "elseif ($false)", [flg]),
    (H, '"resume.hold=" "resume.tried="', '"resume.tried="', [flg]),
]
alive = killed = 0
for f, a, b, tests in MUT:
    raw = f.read_bytes()
    t = raw.decode("utf-8").replace("\r\n", "\n")
    assert t.count(a) == 1, (f.name, t.count(a), a)
    try:
        f.write_bytes(t.replace(a, b).encode("utf-8"))
        env = {**os.environ, "PS": os.environ.get("PS", "powershell.exe")}
        r = subprocess.run(["node", "--test", *map(str, tests)], capture_output=True, env=env, timeout=180)
    finally:
        f.write_bytes(raw)
    if r.returncode:
        killed += 1
    else:
        alive += 1
        print("SURVIVED", f.name, "|", a.strip()[:80], "->", b.strip()[:60])
print(f"mutants {killed + alive}: killed {killed}, survived {alive}")
