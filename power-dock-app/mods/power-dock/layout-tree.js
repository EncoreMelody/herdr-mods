import { MOD_BY_PANEL_ID } from "./protocol.js";

const DIVIDER = { width: 1, color: "border", hover: "accent" };

export function createTree() {
  return { type: "empty", id: "pd-empty" };
}

function nextId(tree, prefix) {
  let max = 0;
  const visit = (node) => {
    if (!node) return;
    if (typeof node.id === "string" && node.id.startsWith(prefix)) {
      const n = Number.parseInt(node.id.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
    if (node.type === "split") {
      visit(node.first);
      visit(node.second);
    }
  };
  visit(tree);
  return `${prefix}${max + 1}`;
}

export function findGroupOf(tree, panelId) {
  if (!tree || !panelId) return null;
  if (tree.type === "group") {
    return tree.tabs.includes(panelId) ? tree.id : null;
  }
  if (tree.type === "split") {
    return findGroupOf(tree.first, panelId) || findGroupOf(tree.second, panelId);
  }
  return null;
}

function firstGroupId(tree) {
  if (!tree) return null;
  if (tree.type === "group") return tree.id;
  if (tree.type === "split") return firstGroupId(tree.first) || firstGroupId(tree.second);
  return null;
}

export function allPanels(tree) {
  if (!tree) return [];
  if (tree.type === "group") return [...tree.tabs];
  if (tree.type === "split") return [...allPanels(tree.first), ...allPanels(tree.second)];
  return [];
}

export function activePanels(tree) {
  if (!tree) return [];
  if (tree.type === "group") return tree.active ? [tree.active] : [];
  if (tree.type === "split") return [...activePanels(tree.first), ...activePanels(tree.second)];
  return [];
}

export function listGroupIds(tree) {
  if (!tree || tree.type === "empty") return [];
  if (tree.type === "group") return [tree.id];
  if (tree.type === "split") return [...listGroupIds(tree.first), ...listGroupIds(tree.second)];
  return [];
}

/** Puts the sizes that the person dragged (`nodes` of the layout state of Herdr, by node id) in the tree. */
export function withSizes(tree, nodes) {
  if (tree?.type !== "split") return tree;
  const weight = (node, value) => nodes?.[node.id]?.size?.weight ?? value;
  const a = weight(tree.first, tree.size), b = weight(tree.second, 1 - tree.size);
  return { ...tree, size: a > 0 && b > 0 ? a / (a + b) : tree.size,
    first: withSizes(tree.first, nodes), second: withSizes(tree.second, nodes) };
}

/** The split that holds the group directly, or null. */
export function splitOf(tree, groupId) {
  if (tree?.type !== "split") return null;
  if (tree.first.id === groupId || tree.second.id === groupId) return tree;
  return splitOf(tree.first, groupId) || splitOf(tree.second, groupId);
}

/** Changes the sides of the split that holds the group. Each side keeps its share of the space. */
export function swapSides(tree, groupId) {
  const split = splitOf(tree, groupId);
  if (!split) return tree;
  const swap = node => node === split ? { ...node, first: node.second, second: node.first, size: 1 - node.size }
    : node.type === "split" ? { ...node, first: swap(node.first), second: swap(node.second) } : node;
  return swap(tree);
}

export function reorderTab(tree, groupId, fromPanelId, toPanelId) {
  if (!tree || !groupId || !fromPanelId || !toPanelId || fromPanelId === toPanelId) return tree;
  if (tree.type === "group") {
    if (tree.id !== groupId) return tree;
    const fromIdx = tree.tabs.indexOf(fromPanelId);
    const toIdx = tree.tabs.indexOf(toPanelId);
    if (fromIdx < 0 || toIdx < 0) return tree;
    const tabs = [...tree.tabs];
    tabs.splice(fromIdx, 1);
    tabs.splice(toIdx, 0, fromPanelId);
    return { ...tree, tabs };
  }
  if (tree.type === "split") {
    const first = reorderTab(tree.first, groupId, fromPanelId, toPanelId);
    if (first !== tree.first) return { ...tree, first };
    const second = reorderTab(tree.second, groupId, fromPanelId, toPanelId);
    if (second !== tree.second) return { ...tree, second };
  }
  return tree;
}

export function removePanel(tree, panelId) {
  if (!tree || !panelId) return tree;
  if (tree.type === "empty") return tree;
  if (tree.type === "group") {
    if (!tree.tabs.includes(panelId)) return tree;
    const tabs = tree.tabs.filter((t) => t !== panelId);
    if (tabs.length === 0) return createTree();
    const active = tree.active === panelId ? tabs[Math.max(0, tabs.length - 1)] : tree.active;
    return { ...tree, tabs, active };
  }
  const first = removePanel(tree.first, panelId);
  const second = removePanel(tree.second, panelId);
  if (first === tree.first && second === tree.second) return tree;
  if (first.type === "empty" && second.type === "empty") return createTree();
  if (first.type === "empty") return second;
  if (second.type === "empty") return first;
  return { ...tree, first, second };
}

export function selectTab(tree, panelId) {
  if (!tree || !panelId) return tree;
  if (tree.type === "group") {
    if (!tree.tabs.includes(panelId) || tree.active === panelId) return tree;
    return { ...tree, active: panelId };
  }
  if (tree.type === "split") {
    const first = selectTab(tree.first, panelId);
    const second = selectTab(tree.second, panelId);
    if (first === tree.first && second === tree.second) return tree;
    return { ...tree, first, second };
  }
  return tree;
}

function insertInto(node, opts) {
  const { targetGroupId, panelId, mode, newGroupId, newSplitId } = opts;
  if (node.type === "group" && node.id === targetGroupId) {
    if (mode === "tab") {
      const tabs = node.tabs.includes(panelId) ? node.tabs : [...node.tabs, panelId];
      return { ...node, tabs, active: panelId };
    }
    const direction = mode === "below" ? "column" : "row";
    const fresh = { type: "group", id: newGroupId, tabs: [panelId], active: panelId };
    return {
      type: "split",
      id: newSplitId,
      direction,
      size: 0.5,
      first: node,
      second: fresh,
    };
  }
  if (node.type === "split") {
    const first = insertInto(node.first, opts);
    if (first !== node.first) return { ...node, first };
    const second = insertInto(node.second, opts);
    if (second !== node.second) return { ...node, second };
  }
  return node;
}

export function placePanel(tree, opts = {}) {
  const { panelId, mode = "tab", targetGroupId = null } = opts;
  if (!panelId) return tree || createTree();
  const base = removePanel(tree || createTree(), panelId);
  if (base.type === "empty") {
    return { type: "group", id: nextId(base, "pd-g-"), tabs: [panelId], active: panelId };
  }
  const resolvedTarget =
    targetGroupId && hasGroup(base, targetGroupId) ? targetGroupId : firstGroupId(base);
  if (!resolvedTarget) {
    return { type: "group", id: nextId(base, "pd-g-"), tabs: [panelId], active: panelId };
  }
  const normalizedMode = mode === "beside" || mode === "below" ? mode : "tab";
  const newGroupId = nextId(base, "pd-g-");
  const newSplitId = nextId(base, "pd-s-");
  return insertInto(base, {
    targetGroupId: resolvedTarget,
    panelId,
    mode: normalizedMode,
    newGroupId,
    newSplitId,
  });
}

function hasGroup(tree, groupId) {
  if (!tree || !groupId) return false;
  if (tree.type === "group") return tree.id === groupId;
  if (tree.type === "split") return hasGroup(tree.first, groupId) || hasGroup(tree.second, groupId);
  return false;
}

function panelBlock(panelId, panelProps) {
  const modName = MOD_BY_PANEL_ID[panelId] || panelId;
  return {
    id: `pd-panel-${panelId}`,
    type: "block",
    content: {
      mod: modName,
      props: {
        ...panelProps?.[panelId],
        powerDockRole: "companion",
        powerDockPanelId: panelId,
      },
    },
  };
}

function nodeToHerdr(node, panelProps) {
  if (!node || node.type === "empty") {
    return {
      id: "pd-empty",
      type: "block",
      content: { mod: "power-dock", props: { role: "empty" } },
    };
  }
  if (node.type === "group") {
    return {
      id: node.id,
      type: "column",
      resizable: false,
      children: [
        {
          id: `${node.id}-tabs`,
          type: "block",
          size: { px: 30 },
          content: {
            mod: "power-dock",
            props: {
              role: "group-tabs",
              groupId: node.id,
              tabs: [...node.tabs],
              active: node.active,
            },
          },
        },
        {
          id: `${node.id}-stack`,
          type: "stack",
          active: `pd-panel-${node.active}`,
          children: node.tabs.map((id) => panelBlock(id, panelProps)),
        },
      ],
    };
  }
  return {
    id: node.id,
    type: node.direction === "row" ? "row" : "column",
    resizable: true,
    divider: { ...DIVIDER },
    children: [
      { ...nodeToHerdr(node.first, panelProps), size: { weight: node.size } },
      { ...nodeToHerdr(node.second, panelProps), size: { weight: 1 - node.size } },
    ],
  };
}

/** `panelProps`: the props of panels.json by panel id. `core`: adds the worktree service of PowerMods Core. */
export function toHerdrLayout(tree, { panelProps = {}, core = false } = {}) {
  return {
    id: "pd-root",
    type: "column",
    titlebar: "none", // the bar is the title bar: it moves the window and has its buttons
    resizable: false, // the default is true: a drag would change the height of the bar
    children: [
      {
        id: "pd-bar",
        type: "block",
        size: { px: 36 },
        window_drag: true,
        content: { mod: "power-dock", props: { role: "bar" } },
      },
      nodeToHerdr(tree || createTree(), panelProps),
      ...(core ? [{ id: "pd-core", type: "block", size: { px: 1 },
        content: { mod: "powermods-core", props: { part: "service" } } }] : []),
    ],
  };
}
