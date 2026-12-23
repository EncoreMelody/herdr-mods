// Test of release channels (`channels:` in bundles.yaml, op: "channels", curate safety, and CLI --channel/--branch).
// Run: node skill-bundles-app/tests/channels.test.mjs [path of link-skills.mjs]
import fs from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";

const script = process.argv[2] ?? fileURLToPath(new URL("../mods/skill-bundles/link-skills.mjs", import.meta.url));
const { parseCatalog, validBranch } = await import(pathToFileURL(script).href);
const base = fs.mkdtempSync(join(os.tmpdir(), "sb-channels-"));
const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" });
const w = (p, t) => { fs.mkdirSync(join(p, ".."), { recursive: true }); fs.writeFileSync(p, t); };
const run = (input) => JSON.parse(execFileSync("node", [script, JSON.stringify(input)], { encoding: "utf8" }));
const real = (p) => fs.realpathSync.native(p).toLowerCase();
const fails = [];
const ok = (cond, label) => { console.log(`${cond ? "ok  " : "FAIL"} ${label}`); if (!cond) fails.push(label); };

// 1. validBranch
ok(validBranch("production") && validBranch("feat/new-channel") && validBranch("release_1.0"), "validBranch accepts normal branch names");
for (const bad of ["", " ", "-bad", "/lead", "trail/", "end.", "name.lock", "a..b", "a//b", "a@{b}", "bad space"]) {
  ok(!validBranch(bad), `validBranch rejects "${bad}"`);
}

// 2. parseCatalog with channels: (block, alias, compact, comments, CRLF, invalid branch)
const parsed = parseCatalog([
  "# Header",
  "repo: me/cat",
  "",
  "channels:",
  "  production:   # stable channel",
  "    default: true",
  "    description: \"Stable skills for the team.\"",
  "  master:",
  "    description: Latest skills in development.",
  "  stable:",
  "    branch: production",
  "    description: Alias for production.",
  "  hotfix: release/hotfix",
  "  broken:",
  "    branch: ../bad",
  "",
  "bundles:",
  "  core:",
  "    description: Core.",
  "    skills:",
  "      - commit",
].join("\r\n"));
ok(parsed.repo === "me/cat", "parseCatalog reads repo with CRLF and channels");
ok(parsed.channels.length === 4, "parseCatalog drops channel with invalid branch and keeps 4 valid channels");
ok(parsed.channels[0].name === "production" && parsed.channels[0].branch === "production" && parsed.channels[0].isDefault === true && parsed.channels[0].description === "Stable skills for the team.", "parseCatalog reads default channel metadata");
ok(parsed.channels[1].name === "master" && parsed.channels[1].branch === "master" && parsed.channels[1].isDefault === false, "parseCatalog defaults channel branch to its key");
ok(parsed.channels[2].name === "stable" && parsed.channels[2].branch === "production" && parsed.channels[2].description === "Alias for production.", "parseCatalog reads explicit branch alias");
ok(parsed.channels[3].name === "hotfix" && parsed.channels[3].branch === "release/hotfix", "parseCatalog reads compact channel form");
ok(parsed.bundles.length === 1 && parsed.bundles[0][0] === "core" && parsed.bundles[0][1].join() === "commit", "parseCatalog keeps bundles separate from channels");

// 3. curate safety with channels before AND after bundles (including a channel with same name as a bundle)
const curClone = join(base, "curate");
w(join(curClone, "SKILLS", "commit", "SKILL.md"), "---\nname: commit\n---\n");
w(join(curClone, "SKILLS", "extra", "SKILL.md"), "---\nname: extra\n---\n");
const beforeText = [
  "repo: me/cat",
  "",
  "channels:",
  "  core:",
  "    branch: release/core",
  "    description: Channel named core",
  "  production:",
  "    default: true",
  "",
  "bundles:",
  "  core:",
  "    description: Core bundle.",
  "    skills:",
  "      - commit",
  "",
].join("\n");
w(join(curClone, "bundles.yaml"), beforeText);
let c = run({ op: "curate", clone: curClone, createBundle: [{ name: "web", description: "Web" }], assign: [{ skill: "extra", bundle: "core" }] });
ok(!c.errors.length, "curate succeeds with channels before bundles");
let afterText = fs.readFileSync(join(curClone, "bundles.yaml"), "utf8");
ok(afterText.includes("channels:\n  core:\n    branch: release/core\n    description: Channel named core\n  production:\n    default: true\n"), "curate preserves channels block before bundles byte-for-byte");
ok(parseCatalog(afterText).bundles.find(([n]) => n === "core")[1].join() === "commit,extra", "curate modifies bundle core, not channel core");

// channels AFTER bundles
const afterLayout = [
  "repo: me/cat",
  "",
  "bundles:",
  "  core:",
  "    description: Core bundle.",
  "    skills:",
  "      - commit",
  "",
  "channels:",
  "  production:",
  "    default: true",
  "    description: Stable",
  "  master:",
  "    description: Latest",
  "",
].join("\n");
w(join(curClone, "bundles.yaml"), afterLayout);
c = run({ op: "curate", clone: curClone, createBundle: [{ name: "data", description: "Data" }], deleteBundle: ["master"] });
ok(c.errors.length === 1 && c.problems[0]?.code === "no_bundle", "curate refuses to delete channel master as a bundle");
afterText = fs.readFileSync(join(curClone, "bundles.yaml"), "utf8");
ok(afterText.includes("  data:\n    description: \"Data\"\n    skills: []\n\nchannels:\n  production:\n    default: true\n    description: Stable\n  master:\n    description: Latest\n"), "createBundle inserts before trailing channels section");

// 4. Git remote setup: bare origin with master (default HEAD), production (older commit WITHOUT channels:), and feat/extra
const origin = join(base, "origin.git");
git(base, "init", "--bare", "-q", "-b", "master", origin);
const seed = join(base, "seed");
git(base, "clone", "-q", origin, seed);
git(seed, "config", "user.email", "test@example.com");
git(seed, "config", "user.name", "Test");

// Commit 1 (on production): no channels: key yet, skill `prod-skill`
w(join(seed, "bundles.yaml"), "repo: me/cat\n\nbundles:\n  core:\n    skills:\n      - a\n");
w(join(seed, "SKILLS", "a", "SKILL.md"), "---\nname: a\n---\nv1 production\n");
git(seed, "add", ".");
git(seed, "commit", "-q", "-m", "v1 production");
git(seed, "branch", "production");
git(seed, "push", "-q", "-u", "origin", "production");

// Commit 2 (on master): adds channels: declaring production as default, plus new skill `b`
w(join(seed, "bundles.yaml"), [
  "repo: me/cat",
  "",
  "channels:",
  "  production:",
  "    default: true",
  "    description: Stable skills",
  "  master:",
  "    description: Latest skills",
  "",
  "bundles:",
  "  core:",
  "    skills:",
  "      - a",
  "      - b",
].join("\n"));
w(join(seed, "SKILLS", "b", "SKILL.md"), "---\nname: b\n---\nv2 master\n");
git(seed, "add", ".");
git(seed, "commit", "-q", "-m", "v2 master with channels");
git(seed, "push", "-q", "-u", "origin", "master");
git(origin, "symbolic-ref", "HEAD", "refs/heads/master");

// Commit 3 (on feat/extra): feature branch with skill `c`
git(seed, "checkout", "-q", "-b", "feat/extra");
w(join(seed, "bundles.yaml"), "repo: me/cat\n\nbundles:\n  core:\n    skills:\n      - a\n      - c\n");
w(join(seed, "SKILLS", "c", "SKILL.md"), "---\nname: c\n---\nfeat extra\n");
git(seed, "add", ".");
git(seed, "commit", "-q", "-m", "feat extra");
git(seed, "push", "-q", "-u", "origin", "feat/extra");

// Clone into cacheClone and test op: "channels"
const cacheClone = join(base, "cache-clone");
git(base, "clone", "-q", origin, cacheClone);
git(cacheClone, "config", "user.email", "test@example.com");
git(cacheClone, "config", "user.name", "Test");

let ch = run({ op: "channels", clone: cacheClone, own: false });
ok(ch.defaultRemoteBranch === "master" && ch.defaultBranch === "production" && ch.currentBranch === "master", "channels resolves defaultBranch=production even while on master");
ok(ch.remoteBranches.join() === "feat/extra,master,production", "remoteBranches lists all origin branches without HEAD");
git(cacheClone, "branch", "local-only");
ch = run({ op: "channels", clone: cacheClone, own: true });
ok(ch.localBranches.join() === "local-only,master", "localBranches lists local branches including branches not on origin");
git(cacheClone, "branch", "-D", "local-only");

// Switch cacheClone to production (which has no channels: in its working tree) and verify own:false still reads origin/HEAD
git(cacheClone, "checkout", "-q", "production");
ch = run({ op: "channels", clone: cacheClone, own: false });
ok(ch.channels.length === 2 && ch.defaultBranch === "production", "cache clone (own:false) reads channels from origin/HEAD:bundles.yaml so production stays default");
ch = run({ op: "channels", clone: cacheClone, own: true });
ok(ch.channels.length === 2 && ch.defaultBranch === "production", "own clone falls back to origin/HEAD when working tree has no channels");

// Local edit in own clone overrides origin/HEAD when own:true
w(join(cacheClone, "bundles.yaml"), "repo: me/cat\n\nchannels:\n  local:\n    branch: master\n    default: true\n\nbundles:\n  core:\n    skills:\n      - a\n");
ch = run({ op: "channels", clone: cacheClone, own: true });
ok(ch.channels.length === 1 && ch.channels[0].name === "local" && ch.defaultBranch === "master", "own clone (own:true) prefers local working tree channels");
git(cacheClone, "checkout", "-q", "--", "bundles.yaml");

// 5. CLI --channel and --branch
const proj = join(base, "proj");
fs.mkdirSync(proj, { recursive: true });
git(proj, "init", "-q");
w(join(proj, "skills.yaml"), "bundles:\n  - core\n");

// Without flags: does not change branch (still on production)
let res = spawnSync("node", [script, "--project", proj, "--clone", cacheClone, "--sources", join(base, "sources")], { encoding: "utf8" });
ok(res.status === 0 && git(cacheClone, "branch", "--show-current").trim() === "production", "CLI without channel/branch leaves clone branch untouched");
ok(real(join(proj, ".agents/skills/a")) === real(join(cacheClone, "SKILLS/a")) && !fs.existsSync(join(proj, ".agents/skills/b")), "links production skills only");

// --branch master switches and links b
res = spawnSync("node", [script, "--project", proj, "--clone", cacheClone, "--sources", join(base, "sources"), "--branch", "master"], { encoding: "utf8" });
ok(res.status === 0 && git(cacheClone, "branch", "--show-current").trim() === "master", "CLI --branch master switches clone to master");
ok(fs.existsSync(join(proj, ".agents/skills/b")), "CLI --branch master links master skill b");

// --channel production switches back and cleans up stale b
res = spawnSync("node", [script, "--project", proj, "--clone", cacheClone, "--sources", join(base, "sources"), "--channel", "production"], { encoding: "utf8" });
ok(res.status === 0 && git(cacheClone, "branch", "--show-current").trim() === "production", "CLI --channel production switches clone back to production");
ok(!fs.existsSync(join(proj, ".agents/skills/b")), "CLI --channel production removes stale skill b");

// --channel feat/extra (undeclared channel falls back to branch name)
res = spawnSync("node", [script, "--project", proj, "--clone", cacheClone, "--sources", join(base, "sources"), "--channel", "feat/extra"], { encoding: "utf8" });
ok(res.status === 0 && git(cacheClone, "branch", "--show-current").trim() === "feat/extra" && fs.existsSync(join(proj, ".agents/skills/c")), "CLI --channel falls back to remote branch name");

// --dry-run does not change branch
res = spawnSync("node", [script, "--project", proj, "--clone", cacheClone, "--sources", join(base, "sources"), "--dry-run", "--channel", "production"], { encoding: "utf8" });
ok(res.status === 0 && git(cacheClone, "branch", "--show-current").trim() === "feat/extra" && /\[dry run\] switch/.test(res.stdout), "CLI --dry-run does not switch branch");

// Dirty clone -> refuses safely
w(join(cacheClone, "dirty.txt"), "keep me\n");
res = spawnSync("node", [script, "--project", proj, "--clone", cacheClone, "--sources", join(base, "sources"), "--channel", "production"], { encoding: "utf8" });
ok(res.status === 1 && /uncommitted changes/.test(res.stderr) && fs.existsSync(join(cacheClone, "dirty.txt")) && git(cacheClone, "branch", "--show-current").trim() === "feat/extra", "CLI refuses dirty clone and preserves edits");
fs.rmSync(join(cacheClone, "dirty.txt"));

// Unpushed commit -> refuses safely
w(join(cacheClone, "local-commit.txt"), "unpushed\n");
git(cacheClone, "add", ".");
git(cacheClone, "commit", "-q", "-m", "unpushed");
res = spawnSync("node", [script, "--project", proj, "--clone", cacheClone, "--sources", join(base, "sources"), "--channel", "production"], { encoding: "utf8" });
ok(res.status === 1 && /unpushed commit/.test(res.stderr) && git(cacheClone, "branch", "--show-current").trim() === "feat/extra", "CLI refuses clone with unpushed commits");

// Missing remote branch -> refuses clearly
git(cacheClone, "reset", "--hard", "-q", "origin/feat/extra");
res = spawnSync("node", [script, "--project", proj, "--clone", cacheClone, "--sources", join(base, "sources"), "--branch", "nope"], { encoding: "utf8" });
ok(res.status === 1 && /not found/.test(res.stderr), "CLI reports missing remote branch clearly");

// Both --channel and --branch -> refuses
res = spawnSync("node", [script, "--project", proj, "--clone", cacheClone, "--sources", join(base, "sources"), "--channel", "production", "--branch", "master"], { encoding: "utf8" });
ok(res.status === 1 && /not both/.test(res.stderr), "CLI rejects passing both --channel and --branch");

fs.rmSync(base, { recursive: true, force: true, maxRetries: 5 });
console.log(fails.length ? `\n${fails.length} FAILED` : "\nall ok");
process.exit(fails.length ? 1 : 0);
