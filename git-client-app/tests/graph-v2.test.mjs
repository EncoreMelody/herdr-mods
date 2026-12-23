// Tests for the redesigned history graph: branch-lifetime color slots,
// remote provider detection, Refs Column layout/hit-testing, and avatar metadata.
import assert from "node:assert/strict";
import { layoutLanes } from "../mods/git-client/lanes.js";
import {
  detectRemoteProvider,
  remoteProvidersMap,
  labelsOf,
  refsColumnLayout,
  hitRefsColumn,
  parseTracking,
  refsTooltip,
  refHintRows,
  TRACKING,
} from "../mods/git-client/git.js";
import {
  authorInitials,
  authorTintIndex,
  parseGitHubNoReply,
  avatarCacheId,
  avatarUrls,
  isImageMagic,
} from "../mods/git-client/avatar-meta.js";

// ---- Branch-lifetime color slots in lanes.js
{
  // Sequential branches reusing column 1 must get distinct color slots.
  const commits = [
    { hash: "m2", parents: ["c3", "b2"] }, // opens branch B on lane 1 (color 1)
    { hash: "b2", parents: ["c2"] },       // B merges back into c2 -> frees lane 1
    { hash: "c3", parents: ["c2"] },
    { hash: "c2", parents: ["c1", "a1"] }, // opens branch A on lane 1 (must get color 2, not 1!)
    { hash: "a1", parents: ["c1"] },
    { hash: "c1", parents: [] },
  ];
  const { rows } = layoutLanes(commits);
  assert.equal(rows[0].color, 0, "main starts at color 0");
  assert.equal(rows[1].lane, 1, "branch B sits on lane 1");
  assert.equal(rows[1].color, 1, "branch B gets color 1");
  assert.equal(rows[3].color, 0, "main keeps color 0");
  assert.equal(rows[4].lane, 1, "branch A reuses lane 1");
  assert.notEqual(rows[4].color, rows[1].color, "reused column gets a fresh color slot");
  assert.equal(rows[4].color, 2, "branch A gets color 2");
}

// ---- Remote provider detection
{
  assert.equal(detectRemoteProvider("https://github.com/org/repo.git"), "github");
  assert.equal(detectRemoteProvider("git@github.com:org/repo.git"), "github");
  assert.equal(detectRemoteProvider("https://gitlab.com/org/repo.git"), "gitlab");
  assert.equal(detectRemoteProvider("git@gitlab.internal.corp:org/repo.git"), "gitlab");
  assert.equal(detectRemoteProvider("https://bitbucket.org/org/repo.git"), "bitbucket");
  assert.equal(detectRemoteProvider("https://git.example.com/org/repo.git"), "cloud");
  assert.equal(detectRemoteProvider(""), "cloud");

  const map = remoteProvidersMap([
    { name: "origin", url: "git@github.com:a/b.git", pushUrl: "" },
    { name: "mirror", url: "https://gitlab.com/a/b.git", pushUrl: "" },
  ]);
  assert.equal(map.get("origin"), "github");
  assert.equal(map.get("mirror"), "gitlab");

  const labels = labelsOf(
    {
      refs: [
        { kind: "branch", name: "feat", head: true },
        { kind: "remote", name: "origin/feat" },
        { kind: "tag", name: "v1.2.0" },
      ],
    },
    true,
    map,
  );
  assert.equal(labels[0].remoteProvider, "github");
  assert.equal(labels[0].parts[1].provider, "github");
}

// ---- Refs Column layout & hit testing
{
  assert.equal(refsColumnLayout([], 150), null);
  assert.equal(hitRefsColumn([], 20, 150), null);

  const providers = new Map([["origin", "github"]]);
  const labels = labelsOf(
    {
      refs: [
        { kind: "branch", name: "fix-e2e-tests", head: false },
        { kind: "remote", name: "origin/fix-e2e-tests" },
        { kind: "branch", name: "other-branch", head: false },
        { kind: "tag", name: "v2.0" },
      ],
    },
    true,
    providers,
  );
  const lay = refsColumnLayout(labels, 160);
  assert.ok(lay);
  assert.equal(lay.text, "fix-e2e-tests");
  // A local branch: no lead (not checked out), then a laptop (local) and the provider (its remote).
  assert.equal(lay.lead, null);
  assert.deepEqual(lay.trail, ["laptop", "github"]);
  assert.equal(lay.badgeText, "+2");
  assert.ok(lay.pillX + lay.pillW < lay.badgeX);
  assert.ok(lay.connectorStartX > lay.badgeX + lay.badgeW);

  assert.equal(hitRefsColumn(labels, lay.pillX - 2, 160), null);
  assert.equal(hitRefsColumn(labels, lay.pillX + 4, 160).kind, "ref");
  assert.equal(hitRefsColumn(labels, lay.pillX + 4, 160).part.name, "fix-e2e-tests");
  assert.equal(hitRefsColumn(labels, lay.badgeX + 2, 160).kind, "overflow");
  assert.equal(hitRefsColumn(labels, lay.connectorStartX + 2, 160), null);
}

// ---- Azure DevOps, upstream tracking and the refs' hints
{
  assert.equal(detectRemoteProvider("https://org@dev.azure.com/org/proj/_git/repo"), "azure");
  assert.equal(detectRemoteProvider("git@ssh.dev.azure.com:v3/org/proj/repo"), "azure");
  assert.equal(detectRemoteProvider("https://org.visualstudio.com/proj/_git/repo"), "azure");
  assert.equal(detectRemoteProvider("org@vs-ssh.visualstudio.com:v3/org/proj/repo"), "azure");
  assert.equal(detectRemoteProvider("https://notazure.com/a/b.git"), "cloud");
  assert.ok(TRACKING.includes("refs/heads"));

  const tracking = parseTracking([
    "refs/heads/main\trefs/remotes/origin/main\t",
    "refs/heads/feat\trefs/remotes/origin/feat\t[ahead 2, behind 1]",
    "refs/heads/old\trefs/remotes/origin/old\t[gone]",
    "refs/heads/renamed\trefs/remotes/origin/other-name\t",
    "refs/heads/solo\t\t",
  ].join("\n"));
  assert.deepEqual(tracking.get("main"), { upstream: "origin/main", ahead: 0, behind: 0, gone: false });
  assert.deepEqual(tracking.get("feat"), { upstream: "origin/feat", ahead: 2, behind: 1, gone: false });
  assert.equal(tracking.get("old").gone, true);
  assert.equal(tracking.has("solo"), false, "no upstream: no entry");

  const providers = new Map([["origin", "azure"]]);
  const at = (refs) => labelsOf({ refs }, true, providers, tracking);
  const main = at([{ kind: "branch", name: "main", head: true }, { kind: "remote", name: "origin/main" }]);
  assert.equal(main[0].note, "in sync with origin/main");
  assert.deepEqual(refHintRows(main)[0], { kind: "branch", head: true, lead: "check", text: "main", trail: ["laptop", "azure"], note: "in sync with origin/main" });
  // A branch ahead of its remote is not "local only": it says how far apart they are.
  assert.match(refsTooltip(at([{ kind: "branch", name: "feat", head: false }])), /feat · ↑2 ↓1 vs origin\/feat/);
  assert.equal(at([{ kind: "branch", name: "solo", head: false }])[0].note, "local only (no upstream)");
  assert.equal(at([{ kind: "branch", name: "old", head: false }])[0].note, "upstream origin/old is gone");
  // The tracked remote pairs with its branch even under another name.
  assert.deepEqual(at([{ kind: "branch", name: "renamed", head: false }, { kind: "remote", name: "origin/other-name" }])[0].parts.map((p) => p.name), ["renamed", "origin/other-name"]);
  // A remote alone names the local branch that tracks it, and keeps its "origin/" in the hint.
  const remote = at([{ kind: "remote", name: "origin/feat" }, { kind: "remote", name: "origin/production" }]);
  assert.deepEqual(refHintRows(remote).map((r) => [r.text, r.trail, r.note]),
    [["origin/feat", ["azure"], "local feat is ↑2 ↓1"], ["origin/production", ["azure"], "remote only"]]);
  // Without tracking data the hint claims nothing about upstreams.
  assert.equal(labelsOf({ refs: [{ kind: "branch", name: "x", head: false }] })[0].note, "local");

  // A narrow column keeps the check of the checked-out branch first, then its remote; the laptop goes first.
  assert.deepEqual(refsColumnLayout(main, 32).trail, ["check"]);
  assert.deepEqual(refsColumnLayout(main, 50).trail, ["check", "azure"]);
  assert.deepEqual(refsColumnLayout(main, 60).trail, ["check", "laptop", "azure"]);
  const other = at([{ kind: "branch", name: "feat", head: false }, { kind: "remote", name: "origin/x" }]);
  assert.deepEqual(refsColumnLayout(other, 32).trail, ["laptop"], "another local branch keeps its laptop");
}

// ---- Avatar metadata & magic byte verification
{
  assert.equal(authorInitials("Doug Cunha"), "DC");
  assert.equal(authorInitials("Ana Maria Silva"), "AS");
  assert.equal(authorInitials("Alice"), "AL");
  assert.equal(authorInitials(""), "?");

  assert.equal(authorTintIndex("a@b.com", 6) >= 0 && authorTintIndex("a@b.com", 6) < 6, true);

  assert.equal(parseGitHubNoReply("123456+octocat@users.noreply.github.com"), "octocat");
  assert.equal(parseGitHubNoReply("octo-cat@users.noreply.github.com"), "octo-cat");
  assert.equal(parseGitHubNoReply("dependabot[bot]@users.noreply.github.com"), null);
  assert.equal(parseGitHubNoReply("alice@example.com"), null);

  assert.equal(avatarCacheId("Alice@Example.com "), avatarCacheId("alice@example.com"));
  assert.equal(avatarCacheId("not-an-email"), null);

  assert.deepEqual(avatarUrls("123+octocat@users.noreply.github.com"), ["https://github.com/octocat.png?size=64"]);
  assert.deepEqual(avatarUrls("dependabot[bot]@users.noreply.github.com"), []);
  const grav = avatarUrls("alice@example.com");
  assert.equal(grav.length, 1);
  assert.match(grav[0], /^https:\/\/gravatar\.com\/avatar\/[0-9a-f]{64}\?s=64&d=404$/);

  assert.equal(isImageMagic(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0])), true, "PNG");
  assert.equal(isImageMagic(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), true, "JPEG");
  assert.equal(isImageMagic(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 0, 0, 0, 0])), true, "GIF");
  assert.equal(isImageMagic(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])), true, "WebP");
  assert.equal(isImageMagic(new TextEncoder().encode("<html>404 Not Found</html>")), false, "HTML rejected");
  assert.equal(isImageMagic(new Uint8Array([1, 2, 3])), false, "short buffer rejected");
}

console.log("graph-v2 ok");
