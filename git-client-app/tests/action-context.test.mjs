// Exercise the execution path used by both dialogs and direct menu actions.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeAction } from "../mods/git-client/execute.js";
import { menuFor, dialogFor, mergePrompt } from "../mods/git-client/git.js";

const repo = mkdtempSync(join(tmpdir(), "graph-action-context-"));
const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid" };
const git = (...args) => execFileSync("git", args, { cwd: repo, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const calls = [];
const exec = async (program, args, options) => {
  assert.equal(program, "git");
  assert.equal(options.cwd, repo);
  assert.equal(options.on, "test-machine");
  calls.push(args);
  const result = spawnSync(program, args, { cwd: options.cwd, env, encoding: "utf8" });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
};
const snapshot = () => ({ root: repo, on: "test-machine", head: git("rev-parse", "HEAD"),
  current: git("symbolic-ref", "--short", "HEAD"), remotes: [] });
try {
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "file"), "original");
  git("add", "file"); git("commit", "-qm", "initial");
  const first = snapshot();
  git("checkout", "-qb", "other");
  writeFileSync(join(repo, "file"), "unsaved");
  const reset = { type: "reset", hash: first.head, short: first.head.slice(0, 8) };
  const staleBranch = await executeAction(reset, { mode: "hard" }, first, exec);
  assert.equal(staleBranch.stale, true, "a branch change at the same commit invalidates the dialog");
  assert.equal(readFileSync(join(repo, "file"), "utf8"), "unsaved");
  assert.equal(calls.some((args) => args[0] === "reset"), false);

  const beforeCommit = snapshot();
  git("commit", "-qam", "next");
  const staleHead = await executeAction(reset, { mode: "hard" }, beforeCommit, exec);
  assert.equal(staleHead.stale, true, "a new commit on the same branch invalidates the dialog");
  assert.notEqual(git("rev-parse", "HEAD"), beforeCommit.head);

  const current = snapshot();
  assert.equal((await executeAction({ type: "createBranch", hash: current.head }, { name: "valid" }, current, exec)).ok, true);
  assert.equal(git("rev-parse", "valid"), current.head);
  git("checkout", "-q", "--detach", current.head);
  assert.equal((await executeAction({ type: "createBranch", hash: current.head }, { name: "detached" },
    { ...current, current: null }, exec)).ok, true);

  // Staging everything mid-conflict would commit the markers: refused, nothing run.
  git("checkout", "-q", "main"); git("checkout", "-qb", "side"); writeFileSync(join(repo, "file"), "side"); git("commit", "-qam", "side");
  git("checkout", "-q", "main"); writeFileSync(join(repo, "file"), "main"); git("commit", "-qam", "main");
  spawnSync("git", ["merge", "-q", "side"], { cwd: repo, env });
  calls.length = 0;
  const midMerge = snapshot(), conflict = await executeAction({ type: "commit" }, { message: "oops", all: true }, midMerge, exec);
  assert.match(conflict.message ?? "", /unresolved merge conflicts/);
  assert.equal(calls.some((args) => args[0] === "add" || args[0] === "commit"), false);
  assert.equal(git("rev-parse", "HEAD"), midMerge.head, "nothing committed");
  assert.equal((await executeAction({ type: "commit" }, { message: "oops", all: false }, midMerge, exec)).ok, false, "git itself refuses unmerged files");
  git("merge", "--abort");

  const ref = (name, kind = "branch") => ({ name, kind, hash: git("rev-parse", name + "^{commit}") });
  const drop = (from, to) => menuFor({ kind: "refDrop", from, to }, snapshot()).map((i) => i.action);
  const main = ref("main"), side = ref("side");
  const [merge, agent, ff, rebase] = drop(side, main);
  assert.deepEqual([merge.type, agent.type, ff.type, rebase.type], ["merge", "mergeAgent", "fastForward", "rebase"]);
  assert.match(dialogFor(merge, snapshot()).detail, /Merge side into main/);
  assert.match(dialogFor(rebase, snapshot()).detail, /Switch to side and rebase side on main/);
  assert.match(mergePrompt(agent, snapshot()), /Merge refs\/heads\/side into refs\/heads\/main/);
  assert.match(mergePrompt(agent, snapshot()), /Do not push/);
  assert.deepEqual(drop(main, main), []);
  git("tag", "-a", "release", "-m", "v1", "other");
  const tag = ref("release", "tag");
  git("update-ref", "refs/remotes/origin/main", main.hash);
  const remote = ref("origin/main", "remote");
  assert.deepEqual(drop(remote, tag), []);
  assert.deepEqual(drop(main, remote).map((a) => a.type), ["rebase"]);
  assert.equal(drop(remote, main)[0].ref, "refs/remotes/origin/main");
  assert.equal((await executeAction(ff, {}, snapshot(), exec)).ok, false, "diverged tips refuse fast-forward");
  assert.equal(git("rev-parse", "HEAD"), main.hash);
  git("branch", "topic", first.head);
  const topic = ref("topic");
  const [mergeTag, , advance] = drop(tag, topic);
  assert.equal(mergeTag.ref, "refs/tags/release");
  writeFileSync(join(repo, "file"), "unsaved");
  assert.equal((await executeAction(mergeTag, {}, snapshot(), exec)).ok, false);
  assert.equal(snapshot().current, "main");
  assert.equal(readFileSync(join(repo, "file"), "utf8"), "unsaved");
  git("restore", "file");
  git("branch", "-f", "topic", side.hash);
  assert.equal((await executeAction(mergeTag, {}, snapshot(), exec)).stale, true);
  assert.equal(snapshot().current, "main");
  git("branch", "-f", "topic", topic.hash);
  assert.equal((await executeAction(advance, {}, snapshot(), exec)).ok, true);
  assert.equal(snapshot().current, "topic");
  assert.equal(snapshot().head, tag.hash);
  assert.equal((await executeAction(drop(topic, main)[0], {}, snapshot(), exec)).stale, true);
  git("branch", "preview", first.head);
  const mergeToPreview = drop(main, ref("preview"))[0];
  assert.equal((await executeAction(mergeToPreview, { noff: true }, snapshot(), exec)).ok, true);
  assert.equal(snapshot().current, "preview");
  assert.equal(git("rev-parse", "HEAD^2"), main.hash);
  git("switch", "main");
  assert.equal((await executeAction(merge, {}, snapshot(), exec)).error.conflict, true);
  git("merge", "--abort");
  const fake = async (code, head = "", branch = "") => {
    const recorded = [];
    const out = await executeAction({ type: "checkout", name: "main" }, {},
      { root: repo, on: null, head: null, current: null }, async (_program, args) => {
        recorded.push(args);
        if (args.includes("rev-parse")) return { code, stdout: head };
        if (args.includes("symbolic-ref")) return { code, stdout: branch };
        return { code: 0, stdout: "" };
      });
    return { out, recorded };
  };
  assert.equal((await fake(1)).out.ok, true, "unborn/detached null snapshots compare correctly");
  const failed = await fake(128);
  assert.equal(failed.out.ok, false, "an unreadable repository must fail closed");
  assert.equal(failed.recorded.some((args) => args[0] === "checkout"), false);
  console.log("action context checks passed");
} finally {
  rmSync(repo, { recursive: true, force: true });
}
