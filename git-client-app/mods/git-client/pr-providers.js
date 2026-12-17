// Provider-extensible Pull Requests data, filtering, and command builders.
// Pure module (no herdr or gpui-kit imports) so Node unit tests can import it directly.

const SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TRANSIENT = /HTTP 50[234]|Gateway Time-?out|Bad Gateway|Service Unavailable/i;
const PASS = new Set(["SUCCESS", "NEUTRAL", "SKIPPED"]);
const FAIL = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE", "ERROR"]);

const GH_FIELDS = `number title author { login } assignees(first: 20) { nodes { login } } headRefName baseRefName
  isDraft reviewDecision reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { name } } } }
  additions deletions updatedAt url state isCrossRepository
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts {
    checkRunCountsByState { state count } statusContextCountsByState { state count } } } } } }`;

const GH_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes { ${GH_FIELDS} }
    }
  }
}`;

/** Extracts "owner/repo" from a GitHub remote URL (HTTPS, SSH, or SCP), or null. */
export function parseGitHubSlug(url) {
  const s = String(url ?? "").trim();
  if (!s) return null;
  let host = "", path = "";
  const scp = /^[^@]+@([^:/]+):(.+)$/.exec(s);
  if (scp) {
    host = scp[1].toLowerCase();
    path = scp[2];
  } else {
    try {
      const u = new URL(s);
      host = u.hostname.toLowerCase();
      path = u.pathname;
    } catch {
      return null;
    }
  }
  if (host !== "github.com" && !host.endsWith(".github.com")) return null;
  const clean = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  const parts = clean.split("/").filter(Boolean);
  if (parts.length !== 2) return null;
  const slug = `${parts[0]}/${parts[1]}`;
  return SLUG_RE.test(slug) ? slug : null;
}

/** Resolves { provider, repo, remote } from space-links or git remotes, or null when unsupported. */
export function resolvePrTarget({ remotes = [], spaceLink = null } = {}) {
  const list = Array.isArray(remotes) ? remotes : [];
  const linked = String(spaceLink?.github ?? "").trim();
  if (linked && SLUG_RE.test(linked)) {
    const match = list.find((r) => parseGitHubSlug(r?.url || r?.pushUrl)?.toLowerCase() === linked.toLowerCase());
    return { provider: "github", repo: linked, remote: match?.name ?? (list.some((r) => r?.name === "origin") ? "origin" : list[0]?.name ?? "origin") };
  }
  const origin = list.find((r) => r?.name === "origin");
  const originSlug = origin ? parseGitHubSlug(origin.url || origin.pushUrl) : null;
  if (originSlug) return { provider: "github", repo: originSlug, remote: origin.name };
  for (const r of list) {
    const slug = parseGitHubSlug(r?.url || r?.pushUrl);
    if (slug) return { provider: "github", repo: slug, remote: r.name };
  }
  return null;
}

/** Aggregates GraphQL statusCheckRollup counts into { pass, fail, pending }. */
export function countChecks(rollup) {
  const n = { pass: 0, fail: 0, pending: 0 };
  for (const { state, count } of [...(rollup?.checkRunCountsByState ?? []), ...(rollup?.statusContextCountsByState ?? [])]) {
    if (!count) continue;
    n[PASS.has(state) ? "pass" : FAIL.has(state) ? "fail" : "pending"] += count;
  }
  return n;
}

/** Normalizes a GitHub GraphQL pull request node for list rendering and prs overlay handoff. */
export function normalizeGitHubPr(node, login = null) {
  const rollup = node?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts;
  const reviewRequests = (node?.reviewRequests?.nodes ?? [])
    .map((r) => r?.requestedReviewer ?? {})
    .filter((r) => r.login || r.name)
    .map((r) => ({ login: r.login ?? null, name: r.name ?? null }));
  const authorLogin = node?.author?.login ?? null;
  const checks = countChecks(rollup);
  const mine = Boolean(login && authorLogin === login);
  const reviewRequested = Boolean(login && !mine && reviewRequests.some((r) => r.login === login));
  return {
    number: node.number,
    title: String(node.title ?? "").trim(),
    author: { login: authorLogin },
    assignees: (node?.assignees?.nodes ?? []).map((a) => a.login).filter(Boolean),
    headRefName: node.headRefName ?? "",
    baseRefName: node.baseRefName ?? "",
    isDraft: Boolean(node.isDraft),
    reviewDecision: node.reviewDecision ?? "",
    reviewRequests,
    checks,
    additions: node.additions ?? 0,
    deletions: node.deletions ?? 0,
    updatedAt: node.updatedAt ?? "",
    url: node.url ?? "",
    state: node.state ?? "OPEN",
    fork: Boolean(node.isCrossRepository),
    mine,
    reviewRequested,
  };
}

/** Computes tone and compact badges for a PR row. */
export function prStatusInfo(pr) {
  const checks = pr?.checks ?? { pass: 0, fail: 0, pending: 0 };
  const totalChecks = checks.pass + checks.fail + checks.pending;
  const review = pr?.reviewDecision ?? "";
  let tone = "open";
  if (pr?.isDraft) tone = "draft";
  else if (review === "CHANGES_REQUESTED" || checks.fail > 0) tone = "fail";
  else if (review === "APPROVED" && checks.fail === 0 && checks.pending === 0) tone = "ready";

  const reviewPill = pr?.isDraft
    ? { text: "draft", kind: "draft", tip: "Draft pull request" }
    : review === "APPROVED"
      ? { text: "approved", kind: "approved", tip: "Changes approved" }
      : review === "CHANGES_REQUESTED"
        ? { text: "changes", kind: "changes", tip: "Changes requested" }
        : pr?.reviewRequested
          ? { text: "review", kind: "review", tip: "Review requested from you" }
          : null;

  let ciPill = null;
  if (totalChecks > 0) {
    if (checks.fail > 0) ciPill = { text: `✕${checks.fail}`, kind: "fail", tip: `${checks.fail} failing check(s)` };
    else if (checks.pending > 0) ciPill = { text: `…${checks.pending}`, kind: "pending", tip: `${checks.pending} pending check(s)` };
    else ciPill = { text: `✓${checks.pass}`, kind: "pass", tip: `${checks.pass} passing check(s)` };
  }

  return { tone, reviewPill, ciPill };
}

/** Counts quick-filter buckets { all, mine, review }. */
export function prQuickCounts(prs = []) {
  let mine = 0, review = 0;
  for (const pr of prs) {
    if (pr?.mine) mine++;
    if (pr?.reviewRequested) review++;
  }
  return { all: prs.length, mine, review };
}

/** Filters PRs by quick-filter bucket ("all" | "mine" | "review") and sidebar search text. */
export function filterPrs(prs = [], { quickFilter = "all", query = "" } = {}) {
  const q = String(query ?? "").trim().toLowerCase();
  return prs.filter((pr) => {
    if (quickFilter === "mine" && !pr.mine) return false;
    if (quickFilter === "review" && !pr.reviewRequested) return false;
    if (!q) return true;
    const hay = `#${pr.number} ${pr.title} ${pr.author?.login ?? ""} ${pr.headRefName} ${pr.baseRefName}`.toLowerCase();
    return hay.includes(q);
  });
}

/** Validates and builds `gh` CLI argument arrays for PR actions. */
export function prCommandsFor(action, values = {}) {
  const num = Number(action?.number);
  if (!Number.isInteger(num) || num <= 0) throw new Error("Invalid pull request number");
  const repo = String(action?.repo ?? "").trim();
  if (!SLUG_RE.test(repo)) throw new Error("Invalid repository slug");
  const n = String(num);
  switch (action.type) {
    case "prCheckout":
      return [["pr", "checkout", n, "-R", repo]];
    case "prMerge": {
      const method = values.method ?? "merge";
      if (!["merge", "squash", "rebase"].includes(method)) throw new Error("Invalid merge method");
      return [["pr", "merge", n, "-R", repo, `--${method}`, ...(values.deleteBranch ? ["--delete-branch"] : [])]];
    }
    case "prClose":
      return [["pr", "close", n, "-R", repo, ...(values.deleteBranch ? ["--delete-branch"] : [])]];
    case "prReady":
      return [["pr", "ready", n, "-R", repo]];
    default:
      throw new Error("Unknown pull request action");
  }
}

export function formatGhError(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return "GitHub CLI command failed.";
  if (/not logged|gh auth login|HTTP 401|authentication/i.test(text)) {
    return "GitHub CLI is not signed in. Run `gh auth login` in a terminal.";
  }
  if (/ENOENT|not found|cannot find|recognized/i.test(text)) {
    return "GitHub CLI (gh) is not installed. Install it from cli.github.com.";
  }
  return text.split(/\r?\n/).find(Boolean) || text;
}

const ghLogins = new Map();

async function runGh(args, exec, { cwd, on } = {}) {
  let r;
  try {
    r = await exec("gh", args, { cwd, on });
  } catch (e) {
    throw new Error(formatGhError(e?.message ?? e));
  }
  if (r.code !== 0 && TRANSIENT.test(r.stderr || r.stdout)) {
    r = await exec("gh", args, { cwd, on });
  }
  if (r.code !== 0) throw new Error(formatGhError(r.stderr || r.stdout));
  return r.stdout;
}

export const PROVIDERS = {
  github: {
    id: "github",
    label: "GitHub",
    async me(target, exec, opts = {}) {
      const key = opts.on ?? "";
      if (!ghLogins.has(key)) {
        const login = (await runGh(["api", "user", "--jq", ".login"], exec, opts).catch(() => "")).trim();
        if (login) ghLogins.set(key, login);
        return login || null;
      }
      return ghLogins.get(key) ?? null;
    },
    async list(target, exec, opts = {}) {
      const [owner, name] = target.repo.split("/");
      const login = await this.me(target, exec, opts);
      const raw = await runGh(
        ["api", "graphql", "-f", `query=${GH_QUERY}`, "-f", `owner=${owner}`, "-f", `name=${name}`],
        exec,
        opts,
      );
      const parsed = JSON.parse(raw);
      const nodes = (parsed?.data?.repository?.pullRequests?.nodes ?? []).filter(Boolean);
      return { login, prs: nodes.map((n) => normalizeGitHubPr(n, login)) };
    },
    async createWeb(target, branch, exec, opts = {}) {
      const args = ["pr", "create", "--web", "-R", target.repo, ...(branch ? ["--head", branch] : [])];
      await runGh(args, exec, opts);
    },
    compareUrl(repo, branch) {
      return branch
        ? `https://github.com/${repo}/compare/${encodeURIComponent(branch)}?expand=1`
        : `https://github.com/${repo}/pulls`;
    },
  },
};
