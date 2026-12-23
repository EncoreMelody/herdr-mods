// Tests for context footprint, frontmatter parsing, inspect/sources ops, and filtering helpers.
// Run: node skill-bundles-app/tests/inspect.test.mjs
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { parseSkillMd, skillMeta } from "../mods/skill-bundles/link-skills.mjs";
import { projectBudget, filterProjectRows, filterCatalogItems, formatTokens, formatBytes } from "../mods/skill-bundles/status.js";

const script = fileURLToPath(new URL("../mods/skill-bundles/link-skills.mjs", import.meta.url));
const base = fs.mkdtempSync(join(os.tmpdir(), "sb-inspect-"));
const clone = join(base, "catalog");
const sourcesRoot = join(base, "sources");
const proj = join(base, "proj");
const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
const w = (p, t) => { fs.mkdirSync(join(p, ".."), { recursive: true }); fs.writeFileSync(p, t); };
const run = (input) => JSON.parse(execFileSync("node", [script, JSON.stringify(input)], { encoding: "utf8" }));
const fail = (input) => { try { run(input); return null; } catch (e) { return String(e.stderr ?? e.message); } };

let fails = 0;
const ok = (cond, label) => { console.log(`${cond ? "ok  " : "FAIL"} ${label}`); if (!cond) fails++; };

// 1. parseSkillMd: multiline scalars, frontmatter flags, metadata
const mdFolded = [
  "---",
  "name: deep-audit",
  "description: >-",
  "  Performs a deep audit",
  "  across modules.",
  "disable-model-invocation: true",
  "argument-hint: <target-dir>",
  "user-invocable: false",
  "compatibility: Claude Code & Codex",
  "metadata:",
  "  author: Jane Doe",
  "  version: \"1.2.0\"",
  "---",
  "",
  "# Deep Audit",
  "Body line 1.",
  "",
].join("\n");
const p1 = parseSkillMd(mdFolded);
ok(p1.name === "deep-audit" && p1.desc === "Performs a deep audit across modules.", "parseSkillMd folds >- multiline description");
ok(p1.manual === true && p1.argumentHint === "<target-dir>" && p1.userInvocable === false, "parseSkillMd extracts disable-model-invocation, argument-hint, user-invocable");
ok(p1.compatibility === "Claude Code & Codex" && p1.metadata.author === "Jane Doe" && p1.metadata.version === "1.2.0", "parseSkillMd extracts compatibility and nested metadata");
ok(p1.body.startsWith("# Deep Audit"), "parseSkillMd isolates markdown body");

const mdPipe = "---\nname: pipe\ndescription: |\n  Line one\n  Line two\n---\nHello\n";
ok(parseSkillMd(mdPipe).desc === "Line one\nLine two", "parseSkillMd preserves newlines for | block scalar");
ok(parseSkillMd("# Plain\nBody only").body === "# Plain\nBody only", "parseSkillMd handles SKILL.md without frontmatter");

// 2. skillMeta: context footprint and folder metrics
const skAuto = join(clone, "SKILLS", "auto-skill");
w(join(skAuto, "SKILL.md"), `---\nname: auto-skill\ndescription: "Runs checks."\n---\n${"x".repeat(40)}\n`);
w(join(skAuto, "scripts", "check.py"), "print('ok')\n");
w(join(skAuto, "references", "guide.md"), "a".repeat(80));
w(join(skAuto, "assets", "logo.bin"), Buffer.from([0, 1, 2, 3, 4]));
w(join(skAuto, "README.md"), "extra file\n");

const mAuto = skillMeta(skAuto, "auto-skill");
ok(mAuto.alwaysTokens === Math.ceil(("auto-skill".length + "Runs checks.".length) / 4), "skillMeta computes alwaysTokens as ceil((name+desc)/4)");
ok(mAuto.bodyTokens === Math.ceil(41 / 4), "skillMeta computes bodyTokens from SKILL.md body");
ok(mAuto.refTokens === 20, "skillMeta computes refTokens from text files in references/");
ok(mAuto.counts.scripts === 1 && mAuto.counts.references === 1 && mAuto.counts.assets === 1 && mAuto.counts.other === 1, "skillMeta counts files per top-level folder excluding SKILL.md from other");
ok(mAuto.hasScripts && mAuto.hasReferences && mAuto.hasAssets && !mAuto.hasAgents, "skillMeta sets boolean folder flags");

const skManual = join(clone, "SKILLS", "manual-skill");
w(join(skManual, "SKILL.md"), mdFolded);
const mManual = skillMeta(skManual, "manual-skill");
ok(mManual.manual === true && mManual.alwaysTokens === 0, "manual skill contributes 0 alwaysTokens");

// 3. Catalog + read(): meta attached to rows and conflict uses local folder
const skWithScripts = join(clone, "SKILLS", "scripted-skill");
w(join(skWithScripts, "SKILL.md"), "---\nname: scripted-skill\ndescription: Has scripts.\n---\nBody\n");
w(join(skWithScripts, "scripts", "run.sh"), "echo ok\n");
w(join(clone, "bundles.yaml"), "repo: me/cat\n\nbundles:\n  core:\n    skills:\n      - auto-skill\n      - manual-skill\n      - missing-skill\n      - scripted-skill\n");
w(join(clone, "SKILLS", "missing-skill", "SKILL.md"), "---\nname: missing-skill\ndescription: Catalog copy.\n---\nBody\n");
fs.mkdirSync(proj, { recursive: true });
git(proj, "init", "-q");
w(join(proj, "skills.yaml"), "bundles:\n  - core\n");
// Local conflict override for auto-skill
w(join(proj, ".agents", "skills", "auto-skill", "SKILL.md"), "---\nname: auto-skill\ndescription: Local override!\n---\nLocal body\n");
// Local-only skill
w(join(proj, ".claude", "skills", "my-local", "SKILL.md"), "---\nname: my-local\ndescription: Local only.\n---\n");

run({ op: "apply", project: proj, clone, sourcesRoot, link: ["manual-skill", "scripted-skill"] });
const readRes = run({ op: "read", project: proj, clone, sourcesRoot });
const byName = Object.fromEntries(readRes.rows.map((r) => [r.name, r]));
ok(byName["manual-skill"].state === "linked" && byName["manual-skill"].meta?.manual === true, "read attaches meta to linked row");
ok(byName["auto-skill"].state === "conflict" && byName["auto-skill"].meta?.desc === "Local override!" && !byName["auto-skill"].meta?.hasScripts, "read inspects local folder on conflict");
ok(byName["missing-skill"].state === "missing" && byName["missing-skill"].meta?.desc === "Catalog copy.", "read attaches target meta to missing row");
ok(byName["my-local"].state === "local" && byName["my-local"].meta?.desc === "Local only.", "read attaches meta to local row");

// 4. op: "sources" discovers cached source clones
const srcRepo = join(sourcesRoot, "someone", "extra-pack");
fs.mkdirSync(srcRepo, { recursive: true });
git(srcRepo, "init", "-q");
git(srcRepo, "remote", "add", "origin", "https://github.com/someone/extra-pack.git");
w(join(srcRepo, "skills", "cool-skill", "SKILL.md"), "---\nname: cool-skill\ndescription: From another repo.\n---\nCool\n");
const sourcesRes = run({ op: "sources", sourcesRoot });
ok(sourcesRes.sources.length === 1 && sourcesRes.sources[0].repo === "someone/extra-pack" && sourcesRes.sources[0].skills[0].name === "cool-skill", "sources op discovers cloned source repositories");

// 5. op: "inspect" listing, file preview, traversal guard, binary detection, truncation
const insp = run({ op: "inspect", dir: skAuto });
ok(insp.files[0].rel === "SKILL.md" && insp.files.some((f) => f.rel === "scripts/check.py"), "inspect lists SKILL.md first and includes scripts");
const pyPrev = run({ op: "inspect", dir: skAuto, file: "scripts/check.py" });
ok(pyPrev.binary === false && pyPrev.ext === "py" && pyPrev.text.includes("print('ok')"), "inspect previews text script files");
const binPrev = run({ op: "inspect", dir: skAuto, file: "assets/logo.bin" });
ok(binPrev.binary === true && binPrev.text === null, "inspect detects binary files without returning text");
ok(/outside|Invalid/.test(fail({ op: "inspect", dir: skAuto, file: "../../bundles.yaml" }) ?? ""), "inspect blocks path traversal");

const outsideFile = join(base, "secret.txt");
w(outsideFile, "secret\n");
fs.symlinkSync(outsideFile, join(skAuto, "escape.txt"));
ok(/outside|Invalid/.test(fail({ op: "inspect", dir: skAuto, file: "escape.txt" }) ?? ""), "inspect blocks symlink escape outside skill folder");

w(join(skAuto, "references", "huge.txt"), "z".repeat(300 * 1024));
const bigPrev = run({ op: "inspect", dir: skAuto, file: "references/huge.txt" });
ok(bigPrev.truncated === true && bigPrev.bytes === 300 * 1024 && bigPrev.text.length === 256 * 1024, "inspect truncates previews above 256 KB");

// 6. Pure status.js helpers
ok(formatTokens(0) === "0" && formatTokens(420) === "~420" && formatTokens(1500) === "~1.5k", "formatTokens formats ranges cleanly");
ok(formatBytes(500) === "500 B" && formatBytes(2048) === "2.0 KB" && formatBytes(2 * 1024 * 1024) === "2.0 MB", "formatBytes formats bytes cleanly");

const budget = projectBudget(readRes.rows);
ok(budget.manualCount === 1 && budget.autoCount === 3 && budget.pendingAlwaysTokens === byName["missing-skill"].meta.alwaysTokens, "projectBudget separates active vs pending and auto vs manual");
ok(projectBudget([{ state: "linked", meta: { alwaysTokens: 4500, bodyTokens: 100, refTokens: 0, manual: false } }]).level === "warn", "projectBudget warns above 4000 tokens");
ok(projectBudget([{ state: "linked", meta: { alwaysTokens: 8500, bodyTokens: 100, refTokens: 0, manual: false } }]).level === "alert", "projectBudget alerts above 8000 tokens");

const onlyScripts = filterProjectRows(readRes.rows, { attrs: ["scripts"] });
ok(onlyScripts.length === 1 && onlyScripts[0].name === "scripted-skill", "filterProjectRows filters by scripts attribute");
const pendingOnly = filterProjectRows(readRes.rows, { stateFilter: "pending", sort: "name" });
ok(pendingOnly.map((r) => r.name).join() === "auto-skill,missing-skill", "filterProjectRows filters pending states and sorts by name");

const catItems = [
  { key: "c:a", name: "a", sourceKind: "catalog", repo: "me/cat", bundles: ["core"], alwaysTokens: 10, bodyTokens: 100, totalBytes: 500, hasScripts: false, hasReferences: false, hasAssets: false, manual: false, desc: "Alpha" },
  { key: "c:b", name: "b", sourceKind: "catalog", repo: "me/cat", bundles: [], alwaysTokens: 0, bodyTokens: 300, totalBytes: 2000, hasScripts: true, hasReferences: false, hasAssets: false, manual: true, desc: "Beta" },
  { key: "s:x", name: "x", sourceKind: "source", repo: "someone/repo", bundles: [], alwaysTokens: 50, bodyTokens: 50, totalBytes: 900, hasScripts: false, hasReferences: true, hasAssets: false, manual: false, desc: "Gamma" },
];
ok(filterCatalogItems(catItems, { bundleFilter: "orphans" }).map((x) => x.name).join() === "b", "filterCatalogItems orphans excludes Source skills");
ok(filterCatalogItems(catItems, { projFilter: "in" }, new Set(["a", "x"])).map((x) => x.name).join() === "a,x", "filterCatalogItems filters by project presence");
ok(filterCatalogItems(catItems, { sort: "size" }).map((x) => x.name).join() === "b,x,a", "filterCatalogItems sorts by folder size descending");

fs.rmSync(base, { recursive: true, force: true });
console.log(fails ? `${fails} FAILED` : "ALL OK");
process.exit(fails ? 1 : 0);
