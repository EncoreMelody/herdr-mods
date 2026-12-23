import test from "node:test";
import assert from "node:assert/strict";

import {
  PROTOCOL_VERSION,
  CAPABILITIES,
  CODES,
  sha256Hex,
  hashId,
  utf8ByteLength,
  canonicalPath,
  buildCapabilitiesForPanels,
  isCompatibleHandshake,
  classifyContext,
  projectId,
} from "../mods/power-dock/protocol.js";
import {
  createTree,
  placePanel,
  removePanel,
  selectTab,
  findGroupOf,
  activePanels,
  allPanels,
  listGroupIds,
  reorderTab,
  splitOf,
  swapSides,
  withSizes,
  toHerdrLayout,
} from "../mods/power-dock/layout-tree.js";
import {
  DIAG_SOURCES,
  sanitizeEvent,
  appendEvent,
  loadDiagnostics,
  recordDiagnostic,
  mergeDiagnostics,
} from "../mods/power-dock/diagnostics.js";

test("TC-01: protocol hashes, utf8 bytes, canonicalPath, classifyContext, handshake", () => {
  // NIST SHA-256 vector for "abc"
  assert.equal(
    sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
  assert.equal(hashId("abc", 16), "ba7816bf8f01cfea");
  assert.equal(utf8ByteLength("abc"), 3);
  assert.equal(utf8ByteLength("a\u00e9\u20ac"), 6);

  assert.equal(canonicalPath("  C:\\  "), "c:/");
  assert.equal(canonicalPath("D:\\MyProjects\\Repo\\"), "d:/myprojects/repo");
  assert.equal(canonicalPath("d:/myprojects/repo///"), "d:/myprojects/repo");
  assert.equal(canonicalPath("  "), "");

  // 4-branch classifyContext
  assert.deepEqual(classifyContext({ machine: "devbox", cwd: "D:\\repo", wsl: false }), {
    supported: true,
    reason: null,
    machine: "devbox",
    cwd: "D:\\repo",
    canonicalCwd: "d:/repo",
  });
  assert.deepEqual(classifyContext({ machine: null, cwd: "\\\\wsl$\\Ubuntu\\home\\a", wsl: false }), {
    supported: false,
    reason: "wsl",
    machine: null,
    cwd: "\\\\wsl$\\Ubuntu\\home\\a",
    canonicalCwd: null,
  });
  assert.deepEqual(classifyContext({ machine: null, cwd: "\\\\wsl.localhost\\Ubuntu\\home\\user\\repo", wsl: false }), {
    supported: false,
    reason: "wsl",
    machine: null,
    cwd: "\\\\wsl.localhost\\Ubuntu\\home\\user\\repo",
    canonicalCwd: null,
  });
  assert.deepEqual(classifyContext({ machine: null, cwd: "//wsl.localhost/Ubuntu/home/user/repo", wsl: false }), {
    supported: false,
    reason: "wsl",
    machine: null,
    cwd: "//wsl.localhost/Ubuntu/home/user/repo",
    canonicalCwd: null,
  });
  assert.deepEqual(classifyContext({ machine: null, cwd: "//wsl$/Ubuntu/home/user/repo", wsl: false }), {
    supported: false,
    reason: "wsl",
    machine: null,
    cwd: "//wsl$/Ubuntu/home/user/repo",
    canonicalCwd: null,
  });
  assert.deepEqual(classifyContext({ machine: null, cwd: "/home/user/repo", wsl: false }), {
    supported: false,
    reason: "wsl",
    machine: null,
    cwd: "/home/user/repo",
    canonicalCwd: null,
  });
  assert.deepEqual(classifyContext({ machine: null, cwd: "D:\\MyProjects\\A\\", wsl: true }), {
    supported: false,
    reason: "wsl",
    machine: null,
    cwd: "D:\\MyProjects\\A\\",
    canonicalCwd: null,
  });
  assert.deepEqual(classifyContext({ machine: "", cwd: "D:\\MyProjects\\A\\", wsl: false }), {
    supported: true,
    reason: null,
    machine: null,
    cwd: "D:\\MyProjects\\A\\",
    canonicalCwd: "d:/myprojects/a",
  });
  assert.deepEqual(classifyContext({ machine: null, cwd: "", wsl: false }), {
    supported: false,
    reason: "unknown",
    machine: null,
    cwd: "",
    canonicalCwd: null,
  });
  // SSH: Unix paths keep their case, and a machine without a folder has no project.
  const unix = classifyContext({ machine: "vps", cwd: "/home/Me/Repo/", wsl: true });
  assert.equal(unix.supported, true);
  assert.equal(unix.canonicalCwd, "/home/Me/Repo");
  assert.equal(classifyContext({ machine: "vps", cwd: null }).reason, "unknown");
  assert.equal(projectId("D:\\Repo"), "d:/repo");
  assert.notEqual(projectId("/x/Repo", "vps"), projectId("/x/repo", "vps"));
  assert.notEqual(projectId("/x/repo", "vps"), projectId("/x/repo", "other"));
  assert.equal(projectId("/", "vps"), "vps\0/");

  // Handshake: compatible with missing optional git-client
  const noGit = buildCapabilitiesForPanels(["files", "specs"]);
  assert.deepEqual(isCompatibleHandshake(CAPABILITIES, noGit), { ok: true });
  assert.deepEqual(isCompatibleHandshake(CAPABILITIES, noGit, "files"), { ok: true });
  const missingReq = isCompatibleHandshake(CAPABILITIES, noGit, "changes");
  assert.equal(missingReq.ok, false);
  assert.equal(missingReq.code, CODES.INCOMPATIBLE_VERSION);

  const badVer = isCompatibleHandshake(CAPABILITIES, { ...CAPABILITIES, protocolVersion: 99 });
  assert.equal(badVer.ok, false);
  assert.equal(badVer.code, CODES.INCOMPATIBLE_VERSION);
  assert.equal(PROTOCOL_VERSION, 1);

  assert.equal(Object.keys(CODES).length, 19);
});

test("TC-01: layout tree placement, selection, split collapse, and toHerdrLayout", () => {
  let tree = createTree();
  assert.equal(tree.type, "empty");
  assert.deepEqual(allPanels(tree), []);

  tree = placePanel(tree, { panelId: "files", mode: "tab" });
  const g1 = findGroupOf(tree, "files");
  assert.equal(g1, "pd-g-1");

  tree = placePanel(tree, { panelId: "specs", mode: "tab", targetGroupId: g1 });
  assert.equal(findGroupOf(tree, "specs"), g1);
  assert.deepEqual(activePanels(tree), ["specs"]);

  tree = selectTab(tree, "files");
  assert.deepEqual(activePanels(tree), ["files"]);

  tree = placePanel(tree, { panelId: "changes", mode: "below", targetGroupId: g1 });
  assert.equal(tree.type, "split");
  assert.equal(tree.direction, "column");
  assert.deepEqual(allPanels(tree), ["files", "specs", "changes"]);

  const layout = toHerdrLayout(tree);
  assert.equal(layout.children[0].id, "pd-bar");
  assert.deepEqual(layout.children[0].size, { px: 36 });
  assert.equal(toHerdrLayout(createTree()).children[1].type, "block");
  assert.equal(layout.children[0].type, "block");
  const splitNode = layout.children[1];
  assert.equal(splitNode.resizable, true);
  assert.equal(layout.resizable, false);
  assert.equal(layout.titlebar, "none");
  assert.equal(layout.children[0].window_drag, true);
  assert.equal(splitNode.children[1].resizable, false);
  assert.deepEqual(splitNode.children[1].children[0].size, { px: 30 });
  assert.equal(splitNode.children[1].children[0].type, "block");
  assert.deepEqual(splitNode.children.map(child => child.size), [{ weight: 0.5 }, { weight: 0.5 }]);
  const changesBlock = splitNode.children[1].children[1].children[0];
  assert.equal(changesBlock.type, "block");
  assert.deepEqual(changesBlock.content, {
    mod: "git-client",
    props: { powerDockRole: "companion", powerDockPanelId: "changes" },
  });

  // Removing last tab from split collapses it cleanly
  tree = removePanel(tree, "changes");
  assert.equal(tree.type, "group");
  assert.deepEqual(allPanels(tree), ["files", "specs"]);

  tree = removePanel(tree, "files");
  tree = removePanel(tree, "specs");
  assert.equal(tree.type, "empty");
});

test("listGroupIds and reorderTab keep tabs ordered without changing active tab", () => {
  assert.deepEqual(listGroupIds(createTree()), []);
  let tree = placePanel(createTree(), { panelId: "files", mode: "tab" });
  tree = placePanel(tree, { panelId: "specs", mode: "tab", targetGroupId: "pd-g-1" });
  tree = placePanel(tree, { panelId: "changes", mode: "tab", targetGroupId: "pd-g-1" });
  assert.deepEqual(listGroupIds(tree), ["pd-g-1"]);
  assert.deepEqual(tree.tabs, ["files", "specs", "changes"]);

  const moved = reorderTab(tree, "pd-g-1", "changes", "files");
  assert.deepEqual(moved.tabs, ["changes", "files", "specs"]);
  assert.equal(moved.active, "changes");
  assert.equal(reorderTab(moved, "pd-g-1", "files", "files"), moved);
  assert.equal(reorderTab(moved, "pd-g-1", "missing", "files"), moved);
  assert.equal(reorderTab(moved, "missing", "files", "specs"), moved);

  const split = placePanel(moved, { panelId: "specs", mode: "beside", targetGroupId: "pd-g-1" });
  assert.deepEqual(listGroupIds(split), ["pd-g-1", "pd-g-2"]);
  const reorderedInSplit = reorderTab(split, "pd-g-1", "files", "changes");
  assert.deepEqual(reorderedInSplit.first.tabs, ["files", "changes"]);
  assert.deepEqual(reorderedInSplit.second.tabs, ["specs"]);
});

test("swapSides changes the sides of the nearest split only", () => {
  let tree = placePanel(createTree(), { panelId: "changes" });
  assert.equal(swapSides(tree, "pd-g-1"), tree);
  tree = placePanel(tree, { panelId: "files", mode: "beside", targetGroupId: "pd-g-1" });
  const wide = { ...tree, size: 0.75 }, swapped = swapSides(wide, "pd-g-2");
  assert.deepEqual(allPanels(swapped), ["files", "changes"]);
  assert.equal(swapped.size, 0.25);
  assert.deepEqual(swapSides(swapped, "pd-g-1"), wide);

  const dragged = withSizes(tree, { "pd-g-1": { size: { weight: 0.2 } }, "pd-g-2": { size: { weight: 0.8 } } });
  assert.equal(dragged.size, 0.2);
  assert.equal(swapSides(dragged, "pd-g-1").size, 0.8);
  assert.equal(withSizes(tree, undefined).size, 0.5);

  const nested = placePanel(tree, { panelId: "specs", mode: "below", targetGroupId: "pd-g-2" });
  assert.equal(splitOf(nested, "pd-g-3").direction, "column");
  assert.deepEqual(allPanels(swapSides(nested, "pd-g-3")), ["changes", "specs", "files"]);
  assert.deepEqual(allPanels(swapSides(nested, "pd-g-1")), ["files", "specs", "changes"]);
});

test("TC-02: 5-source bounded diagnostics strip sensitive text and cap at 100 / 64 KiB", async () => {
  const dirty = sanitizeEvent({
    ts: 1000,
    reqId: "req/123\\abc",
    projectHash: "abc/def",
    panel: "specs",
    role: "primary",
    step: "draft-write",
    elapsedMs: 12.7,
    outcome: "error",
    code: CODES.STORE_FULL,
    draftRevision: 3,
    rawPath: "D:\\Secret\\file.md",
    token: "super-secret-token",
    draftText: "MY PRIVATE COMMIT MESSAGE",
    args: ["--token=secret"],
  });
  assert.equal(Object.keys(dirty).length, 10);
  assert.equal(dirty.reqId, "req123abc");
  assert.equal(dirty.projectHash, "abcdef");
  assert.equal(dirty.elapsedMs, 13);
  const json = JSON.stringify(dirty);
  assert.equal(json.includes("Secret"), false);
  assert.equal(json.includes("super-secret-token"), false);
  assert.equal(json.includes("MY PRIVATE COMMIT MESSAGE"), false);
  assert.equal(json.includes("--token"), false);

  const mem = new Map();
  const io = {
    async readTextFile(p) {
      if (!mem.has(p)) return null;
      return mem.get(p);
    },
    async writeTextFile(p, text) {
      mem.set(p, text);
    },
    async mkdir() {},
  };

  for (const source of DIAG_SOURCES) {
    const filePath = `C:/tmp/diagnostics.${source}.json`;
    for (let i = 0; i < 30; i += 1) {
      const res = await recordDiagnostic({
        io,
        filePath,
        source,
        rawEvent: {
          ts: i * 10 + DIAG_SOURCES.indexOf(source),
          reqId: `r-${source}-${i}`,
          role: source === "helper" ? "helper" : source === "companion-bar" ? "companion" : "primary",
          step: "context",
          outcome: "ok",
        },
      });
      assert.equal(res.ok, true);
    }
  }

  const lists = [];
  for (const source of DIAG_SOURCES) {
    const loaded = await loadDiagnostics(io, `C:/tmp/diagnostics.${source}.json`);
    assert.equal(loaded.ok, true);
    assert.equal(loaded.events.length, 30);
    lists.push(loaded.events);
  }
  const merged = mergeDiagnostics(lists);
  assert.equal(merged.length, 150);
  for (let i = 1; i < merged.length; i += 1) {
    assert.ok(merged[i - 1].ts >= merged[i].ts);
  }

  // Cap at 100 events / 64 KiB
  let box = { version: 1, source: "helper", events: [] };
  for (let i = 0; i < 150; i += 1) {
    const out = appendEvent(box, {
      ts: i,
      reqId: "x".repeat(80),
      projectHash: "p".repeat(80),
      panel: "files",
      role: "helper",
      step: "ensure",
      elapsedMs: i,
      outcome: "ok",
    });
    box = out.fileObj;
  }
  assert.ok(box.events.length <= 100);
  assert.ok(utf8ByteLength(JSON.stringify(box)) <= 65536);
  assert.equal(box.events[box.events.length - 1].ts, 149);
});
