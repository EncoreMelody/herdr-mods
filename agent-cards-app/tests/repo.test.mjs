import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { repoName, RepoTracker } from "../mods/agent-cards/repo.js";

test("repoName: a checkout, a subfolder and a worktree take the main repository's name", () => {
  assert.equal(repoName("C:/src/herdr-mods", "C:/src/herdr-mods/.git"), "herdr-mods");
  assert.equal(repoName("C:/src/herdr-mods-sel", "C:/src/herdr-mods/.git"), "herdr-mods");
  assert.equal(repoName("/home/me/wt/api/fix-auth", "/home/me/src/api/.git"), "api");
});

test("repoName: bare repositories, submodules and relative common dirs", () => {
  assert.equal(repoName("/srv/wt/feature", "/srv/repos/tool.git"), "tool");
  assert.equal(repoName("/home/me/app/vendor/lib", "/home/me/app/.git/modules/vendor/lib"), "lib");
  assert.equal(repoName("C:/src/proj", ".git"), "proj");
  assert.equal(repoName("C:\\src\\proj\\", "C:\\src\\proj\\.git"), "proj");
  assert.equal(repoName("", ""), null);
});

// An exec like the one of Herdr, over the local git.
const localExec = async (cmd, args, { cwd }) => {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
};

const gitOk = spawnSync("git", ["--version"]).status === 0;

test("RepoTracker: tags a repository and its worktree, not a plain folder", { skip: !gitOk && "no git" }, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ac-repo-"));
  try {
    const repo = path.join(root, "my-repo");
    const plain = path.join(root, "plain");
    const wt = path.join(root, "my-repo-feature");
    fs.mkdirSync(repo);
    fs.mkdirSync(plain);
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: repo, stdio: "pipe" });
    git("init", "-q", "-b", "main");
    git("commit", "-q", "--allow-empty", "-m", "init");
    git("worktree", "add", "-q", "-b", "feature", wt);
    fs.mkdirSync(path.join(repo, "sub"));

    const tracker = new RepoTracker({ exec: localExec });
    const items = [
      { machine: null, cwd: repo, branch: "main" },
      { machine: null, cwd: path.join(repo, "sub"), branch: "main" },
      { machine: null, cwd: wt, branch: "feature" },
      { machine: null, cwd: plain, branch: null },
    ];
    assert.equal(await tracker.refresh(items), true);
    assert.equal(tracker.get(null, repo)?.name, "my-repo");
    assert.equal(tracker.get(null, path.join(repo, "sub"))?.name, "my-repo");
    assert.equal(tracker.get(null, wt)?.name, "my-repo");
    assert.equal(tracker.get(null, plain), null);
    assert.equal(tracker.get(null, null), null);

    // Nothing changed: no new git call and no change.
    let calls = 0;
    tracker.exec = async (...a) => { calls++; return localExec(...a); };
    assert.equal(await tracker.refresh(items), false);
    assert.equal(calls, 0);

    // `git init` in the plain folder: its branch shows, so it is checked again.
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: plain });
    items[3].branch = "main";
    assert.equal(await tracker.refresh(items), true);
    assert.equal(calls, 1);
    assert.equal(tracker.get(null, plain)?.name, "plain");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("RepoTracker: a failed exec gives no tag and is tried again after a minute", async () => {
  let calls = 0;
  let fail = true;
  const tracker = new RepoTracker({
    exec: async () => {
      calls++;
      if (fail) throw new Error("machine offline");
      return { code: 0, stdout: "/home/me/api\n/home/me/api/.git\n", stderr: "" };
    },
  });
  const items = [{ machine: "vps", cwd: "/home/me/api", branch: "main" }];
  assert.equal(await tracker.refresh(items, 1000), false);
  assert.equal(tracker.get("vps", "/home/me/api"), null);
  await tracker.refresh(items, 30000);
  assert.equal(calls, 1);
  fail = false;
  assert.equal(await tracker.refresh(items, 61000), true);
  assert.equal(calls, 2);
  assert.deepEqual(tracker.get("vps", "/home/me/api"), { name: "api", top: "/home/me/api" });
  // A folder that no agent uses any more leaves the cache.
  await tracker.refresh([], 62000);
  assert.equal(tracker.folders.size, 0);
});
