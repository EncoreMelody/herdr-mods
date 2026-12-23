import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalog, planBranch, addBranch } from "../mods/powermods-core/bases.js";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "herdr bases "));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, "local"), source = join(root, "source");
  function run(cwd, args) {
    const p = spawnSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org",
      "-c", "commit.gpgSign=false", ...args], { cwd, encoding: "utf8" });
    return { ok: p.status === 0, out: p.stdout.trim(), err: p.stderr.trim() };
  }
  function git(cwd, ...args) {
    const r = run(cwd, args);
    assert.ok(r.ok, args.join(" ") + " " + r.err);
    return r.out;
  }
  git(root, "init", "-b", "main", source);
  const commit = (where, msg) => git(where, "commit", "--allow-empty", "-m", msg);
  commit(source, "first");
  git(root, "clone", source, repo);
  return { root, repo, source, git, commit, run: (args) => run(repo, args), wt: join(root, "work tree") };
}
const originMain = (data) => data.branches.find((b) => b.ref === "refs/remotes/origin/main");

test("new branch uses latest remote, leaves dirty checkout and tracking alone", async (t) => {
  const { repo, source, git, commit, run, wt } = fixture(t);
  const before = git(repo, "rev-parse", "HEAD");
  writeFileSync(join(repo, "mine.txt"), "local");
  commit(source, "before form");
  const data = await catalog(run);
  assert.equal(originMain(data).highlight, true);
  assert.match(data.branches.find((b) => b.ref === "HEAD").diff, /origin\/main/);
  commit(source, "while form is open");
  const plan = await planBranch(run, "feature/a", { ...originMain(data), mode: "new" });
  await addBranch(run, "feature/a", wt, plan);
  assert.equal(git(wt, "rev-parse", "HEAD"), git(source, "rev-parse", "HEAD"));
  assert.equal(git(repo, "rev-parse", "HEAD"), before);
  assert.equal(git(repo, "status", "--porcelain"), "?? mine.txt");
  assert.equal(git(wt, "for-each-ref", "--format=%(upstream)", "refs/heads/feature/a"), "");
  await assert.rejects(planBranch(run, "other"), /Choose/);
});

test("remote-only work tracks its source, local work advances only by fast-forward", async (t) => {
  const { repo, source, git, commit, run, wt } = fixture(t);
  git(source, "switch", "-c", "topic");
  const item = (await catalog(run)).branches.find((b) => b.remote && b.name === "topic");
  const choice = { ...item, branch: "topic", mode: "continue" };
  await addBranch(run, "topic", wt, await planBranch(run, "topic", choice));
  assert.equal(git(wt, "rev-parse", "--abbrev-ref", "@{u}"), "origin/topic");
  git(repo, "worktree", "remove", wt);
  commit(source, "second");
  choice.localOid = item.oid;
  await addBranch(run, "topic", wt, await planBranch(run, "topic", choice));
  assert.equal(git(wt, "rev-parse", "HEAD"), git(source, "rev-parse", "HEAD"));
  commit(wt, "local only");
  choice.localOid = git(wt, "rev-parse", "HEAD");
  assert.equal((await planBranch(run, "topic", choice)).oid, choice.localOid);
  commit(source, "remote only");
  await assert.rejects(planBranch(run, "topic", choice), /diverged/);
});

test("rejects rewritten or deleted branches, requires approval offline", async (t) => {
  const { root, repo, source, git, commit, run } = fixture(t);
  git(source, "switch", "-c", "topic");
  commit(source, "one");
  const item = (await catalog(run)).branches.find((b) => b.remote && b.name === "topic");
  const choice = { ...item, mode: "new" };
  git(source, "reset", "--hard", "main");
  commit(source, "rewritten");
  await assert.rejects(planBranch(run, "a", choice), /history/);
  git(source, "switch", "main");
  git(source, "branch", "-D", "topic");
  await assert.rejects(planBranch(run, "a", choice), /fetch/);
  assert.ok(!(await catalog(run)).branches.some((b) => b.name === "topic"));
  git(repo, "remote", "set-url", "origin", join(root, "missing"));
  const cached = { ...originMain(await catalog(run)), mode: "new" };
  await assert.rejects(planBranch(run, "a", cached), /cached/);
  assert.equal((await planBranch(run, "a", { ...cached, approved: true })).oid, cached.oid);
  git(repo, "remote", "remove", "origin");
  const data = await catalog(run);
  assert.deepEqual(data.remotes, []);
  const head = data.branches.find((b) => b.ref === "HEAD");
  assert.equal((await planBranch(run, "a", { ...head, mode: "new" })).oid, head.oid);
});

test("multiple remotes and one-time comparison without setting upstream", async (t) => {
  const { repo, source, git, commit, run, wt } = fixture(t);
  git(repo, "remote", "add", "upstream", source);
  git(repo, "branch", "shared");
  git(source, "switch", "-c", "shared");
  commit(source, "remote work");
  const data = await catalog(run);
  const matches = data.branches.filter((b) => b.name === "shared");
  assert.equal(matches.length, 3);
  assert.deepEqual(data.branches.filter((b) => b.highlight).map((b) => b.remote), ["origin"]);
  const localOid = git(repo, "rev-parse", "shared");
  const choice = { ...matches.find((b) => b.remote === "upstream"), localOid, mode: "continue", branch: "shared" };
  await addBranch(run, "shared", wt, await planBranch(run, "shared", choice));
  assert.equal(git(wt, "rev-parse", "HEAD"), git(source, "rev-parse", "HEAD"));
  assert.equal(git(wt, "for-each-ref", "--format=%(upstream)", "refs/heads/shared"), "");
  git(repo, "remote", "rename", "origin", "fork");
  const refreshed = await catalog(run);
  assert.deepEqual(refreshed.branches.filter((b) => b.highlight).map((b) => b.remote).sort(), ["fork", "upstream"]);
});
