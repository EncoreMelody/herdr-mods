// A sub-agent without a pane is not in agents(): take its raw word, with error as
// blocked. It is never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};

/** Group live children once, preserving sibling order and the tree connectors. */
export function subagents(agents, terminals) {
  const listed = new Map(agents.map((a) => [a.address, a.status]));
  const children = new Map();
  for (const t of terminals) {
    if (t.state !== "live") continue;
    const parent = t.parent;
    if (!parent) continue;
    if (!children.has(parent)) children.set(parent, []);
    children.get(parent).push(t);
  }
  function visit(addr, rows, depth) {
    const kids = children.get(addr) ?? [];
    kids.forEach((t, i) => {
      rows.push({ t, status: kidStatus(t, listed), depth, last: i === kids.length - 1 });
      visit(t.address, rows, depth + 1);
    });
    return rows;
  }
  return new Map(agents.map((a) => [a.address, visit(a.address, [], 0)]));
}
