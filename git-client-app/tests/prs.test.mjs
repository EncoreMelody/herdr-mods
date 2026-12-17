// Unit tests for Pull Requests provider resolution, filtering, command builders, menus, and dialogs.
import assert from "node:assert/strict";
import {
  parseGitHubSlug,
  resolvePrTarget,
  countChecks,
  normalizeGitHubPr,
  prStatusInfo,
  prQuickCounts,
  filterPrs,
  prCommandsFor,
  formatGhError,
} from "../mods/git-client/pr-providers.js";
import { menuFor, dialogFor, initialValues, doneText } from "../mods/git-client/git.js";

// ---- parseGitHubSlug
{
  assert.equal(parseGitHubSlug("https://github.com/octocat/hello-world.git"), "octocat/hello-world");
  assert.equal(parseGitHubSlug("https://github.com/octocat/hello-world/"), "octocat/hello-world");
  assert.equal(parseGitHubSlug("git@github.com:octocat/hello-world.git"), "octocat/hello-world");
  assert.equal(parseGitHubSlug("ssh://git@github.com/octocat/hello-world.git"), "octocat/hello-world");
  assert.equal(parseGitHubSlug("https://gitlab.com/octocat/hello-world.git"), null);
  assert.equal(parseGitHubSlug("git@bitbucket.org:octocat/hello-world.git"), null);
  assert.equal(parseGitHubSlug("not a url"), null);
}

// ---- resolvePrTarget
{
  const remotes = [
    { name: "upstream", url: "https://github.com/org/repo.git", pushUrl: "" },
    { name: "origin", url: "git@github.com:me/repo.git", pushUrl: "" },
  ];
  assert.deepEqual(
    resolvePrTarget({ remotes, spaceLink: { github: "linked/repo" } }),
    { provider: "github", repo: "linked/repo", remote: "origin" },
  );
  assert.deepEqual(
    resolvePrTarget({ remotes, spaceLink: null }),
    { provider: "github", repo: "me/repo", remote: "origin" },
  );
  assert.deepEqual(
    resolvePrTarget({ remotes: [{ name: "mirror", url: "https://github.com/a/b.git", pushUrl: "" }] }),
    { provider: "github", repo: "a/b", remote: "mirror" },
  );
  assert.equal(
    resolvePrTarget({ remotes: [{ name: "origin", url: "https://gitlab.com/a/b.git", pushUrl: "" }] }),
    null,
  );
  assert.equal(resolvePrTarget({ remotes: [] }), null);
}

// ---- countChecks & normalizeGitHubPr & prStatusInfo
{
  const checks = countChecks({
    checkRunCountsByState: [{ state: "SUCCESS", count: 3 }, { state: "FAILURE", count: 1 }, { state: "IN_PROGRESS", count: 2 }],
    statusContextCountsByState: [{ state: "PENDING", count: 1 }],
  });
  assert.deepEqual(checks, { pass: 3, fail: 1, pending: 3 });

  const node = {
    number: 42,
    title: "  Add PR sidebar section  ",
    author: { login: "alice" },
    assignees: { nodes: [{ login: "alice" }] },
    headRefName: "feat/prs",
    baseRefName: "main",
    isDraft: false,
    reviewDecision: "APPROVED",
    reviewRequests: { nodes: [{ requestedReviewer: { login: "bob" } }] },
    additions: 120,
    deletions: 15,
    updatedAt: "2026-12-17T10:00:00Z",
    url: "https://github.com/org/repo/pull/42",
    state: "OPEN",
    isCrossRepository: false,
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { checkRunCountsByState: [{ state: "SUCCESS", count: 2 }], statusContextCountsByState: [] } } } }] },
  };
  const prBob = normalizeGitHubPr(node, "bob");
  assert.equal(prBob.title, "Add PR sidebar section");
  assert.equal(prBob.mine, false);
  assert.equal(prBob.reviewRequested, true);
  assert.deepEqual(prStatusInfo(prBob), {
    tone: "ready",
    reviewPill: { text: "approved", kind: "approved", tip: "Changes approved" },
    ciPill: { text: "✓2", kind: "pass", tip: "2 passing check(s)" },
  });

  const prAlice = normalizeGitHubPr(node, "alice");
  assert.equal(prAlice.mine, true);
  assert.equal(prAlice.reviewRequested, false);

  const draft = normalizeGitHubPr({ ...node, isDraft: true, reviewDecision: "" }, "alice");
  assert.equal(prStatusInfo(draft).tone, "draft");
  assert.equal(prStatusInfo(draft).reviewPill.kind, "draft");

  const failing = normalizeGitHubPr({
    ...node,
    reviewDecision: "CHANGES_REQUESTED",
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { checkRunCountsByState: [{ state: "FAILURE", count: 2 }], statusContextCountsByState: [] } } } }] },
  }, "alice");
  assert.equal(prStatusInfo(failing).tone, "fail");
  assert.equal(prStatusInfo(failing).ciPill.text, "✕2");
}

// ---- filterPrs & prQuickCounts
{
  const prs = [
    { number: 1, title: "Fix login", author: { login: "alice" }, headRefName: "fix/login", baseRefName: "main", mine: true, reviewRequested: false },
    { number: 2, title: "Add search", author: { login: "bob" }, headRefName: "feat/search", baseRefName: "main", mine: false, reviewRequested: true },
    { number: 3, title: "Refactor UI", author: { login: "carol" }, headRefName: "refactor/ui", baseRefName: "main", mine: false, reviewRequested: false },
  ];
  assert.deepEqual(prQuickCounts(prs), { all: 3, mine: 1, review: 1 });
  assert.deepEqual(filterPrs(prs, { quickFilter: "mine" }).map((p) => p.number), [1]);
  assert.deepEqual(filterPrs(prs, { quickFilter: "review" }).map((p) => p.number), [2]);
  assert.deepEqual(filterPrs(prs, { query: "#2" }).map((p) => p.number), [2]);
  assert.deepEqual(filterPrs(prs, { query: "refactor" }).map((p) => p.number), [3]);
}

// ---- prCommandsFor
{
  assert.deepEqual(
    prCommandsFor({ type: "prCheckout", number: 12, repo: "org/repo" }),
    [["pr", "checkout", "12", "-R", "org/repo"]],
  );
  assert.deepEqual(
    prCommandsFor({ type: "prMerge", number: 12, repo: "org/repo" }, { method: "rebase", deleteBranch: true }),
    [["pr", "merge", "12", "-R", "org/repo", "--rebase", "--delete-branch"]],
  );
  assert.deepEqual(
    prCommandsFor({ type: "prMerge", number: 12, repo: "org/repo" }, { method: "squash", deleteBranch: false }),
    [["pr", "merge", "12", "-R", "org/repo", "--squash"]],
  );
  assert.deepEqual(
    prCommandsFor({ type: "prClose", number: 12, repo: "org/repo" }, { deleteBranch: true }),
    [["pr", "close", "12", "-R", "org/repo", "--delete-branch"]],
  );
  assert.deepEqual(
    prCommandsFor({ type: "prReady", number: 12, repo: "org/repo" }),
    [["pr", "ready", "12", "-R", "org/repo"]],
  );

  assert.throws(() => prCommandsFor({ type: "prMerge", number: -1, repo: "org/repo" }, { method: "merge" }));
  assert.throws(() => prCommandsFor({ type: "prMerge", number: 5, repo: "bad repo" }, { method: "merge" }));
  assert.throws(() => prCommandsFor({ type: "prMerge", number: 5, repo: "org/repo" }, { method: "invalid" }));
}

// ---- formatGhError
{
  assert.match(formatGhError("HTTP 401: Bad credentials"), /gh auth login/);
  assert.match(formatGhError("spawn gh ENOENT"), /not installed/i);
}

// ---- menuFor & dialogFor & initialValues & doneText for PRs
{
  const pr = { number: 7, title: "Improve sidebar", headRefName: "feat/sidebar", baseRefName: "main", url: "https://github.com/org/repo/pull/7", isDraft: false, fork: false };
  const target = { provider: "github", repo: "org/repo", remote: "origin" };
  const ctx = { current: "main", remotes: ["origin"], branches: ["main"] };

  const readyItems = menuFor({ kind: "pr", pr, target, hasPrsMod: true, allPrs: [pr], login: "alice" }, ctx);
  assert.ok(readyItems.some((i) => i.action?.type === "openPrDialog"));
  assert.ok(readyItems.some((i) => i.action?.type === "prMerge"));
  assert.ok(readyItems.some((i) => i.action?.type === "prClose"));
  assert.ok(!readyItems.some((i) => i.action?.type === "prReady"));

  const draftItems = menuFor({ kind: "pr", pr: { ...pr, isDraft: true }, target, hasPrsMod: false, allPrs: [pr], login: "alice" }, ctx);
  assert.ok(!draftItems.some((i) => i.action?.type === "openPrDialog"));
  assert.ok(!draftItems.some((i) => i.action?.type === "prMerge"));
  assert.ok(draftItems.some((i) => i.action?.type === "prReady"));
  assert.ok(draftItems.some((i) => i.action?.type === "prClose"));

  const mergeAction = { type: "prMerge", number: 7, repo: "org/repo", title: pr.title, headRefName: pr.headRefName, baseRefName: pr.baseRefName };
  const mergeSpec = dialogFor(mergeAction, ctx);
  assert.equal(mergeSpec.choice.id, "method");
  assert.deepEqual(mergeSpec.choice.options.map((o) => o.value), ["merge", "squash", "rebase"]);
  assert.deepEqual(initialValues(mergeAction, ctx), { method: "merge", deleteBranch: true });

  const closeAction = { type: "prClose", number: 7, repo: "org/repo", title: pr.title, headRefName: pr.headRefName };
  const closeSpec = dialogFor(closeAction, ctx);
  assert.equal(closeSpec.danger, true);
  assert.deepEqual(initialValues(closeAction, ctx), { deleteBranch: false });

  assert.equal(doneText(mergeAction, { method: "rebase" }), "Accepted PR #7 (rebased)");
  assert.equal(doneText(closeAction, {}), "Closed PR #7");
}

console.log("prs ok");
