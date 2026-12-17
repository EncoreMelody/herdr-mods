// Lays commits out on lanes. Commits come newest first, every child before its
// parents (git log --date-order). A lane is a column waiting for one commit and
// keeps its column until that commit arrives, so lines bend only where
// branches fork or merge. A commit marked `dashed` (uncommitted changes) draws
// its line to its parent dashed.
//
// Each branch lifetime receives a monotonically increasing color slot (`color`),
// so sequential branches that reuse a freed column keep distinct colors. Each
// row gets { lane, color, segments }, where each segment is [fromLane, fromY,
// toLane, toY, colorSlot, dashed], with y 0 = top of the row, 0.5 = dot, 1 = bottom.
export function layoutLanes(commits) {
  const lanes = [], dashed = [], laneColors = []; // lanes[i]: the hash that column waits for, or null
  const free = () => { const i = lanes.indexOf(null); return i < 0 ? lanes.length : i; };
  let nextColor = 0;
  const allocColor = () => nextColor++;
  let width = 1;
  const rows = commits.map((commit) => {
    const before = lanes.slice(), wasDashed = dashed.slice(), wasColors = laneColors.slice(), segments = [];
    let lane = before.indexOf(commit.hash);
    if (lane < 0) {
      lane = free();
      lanes[lane] = commit.hash;
      dashed[lane] = false;
      laneColors[lane] = allocColor();
    } // a branch tip: nothing above it
    const commitColor = laneColors[lane];
    before.forEach((hash, j) => {
      if (hash === null || hash === undefined) return;
      if (hash === commit.hash) {
        segments.push([j, 0, lane, 0.5, wasColors[j], Boolean(wasDashed[j])]);
        if (j !== lane) { lanes[j] = null; dashed[j] = false; laneColors[j] = null; } // branches that end here
      } else segments.push([j, 0, j, 1, wasColors[j], Boolean(wasDashed[j])]);
    });
    const [first, ...rest] = commit.parents;
    lanes[lane] = first ?? null;
    dashed[lane] = Boolean(first && commit.dashed);
    if (first) {
      laneColors[lane] = commitColor;
      segments.push([lane, 0.5, lane, 1, commitColor, dashed[lane]]);
    } else {
      laneColors[lane] = null;
    }
    for (const parent of rest) {
      let k = lanes.indexOf(parent);
      if (k < 0) {
        k = free();
        lanes[k] = parent;
        dashed[k] = Boolean(commit.dashed);
        laneColors[k] = allocColor();
      }
      segments.push([lane, 0.5, k, 1, laneColors[k], dashed[k]]);
    }
    width = Math.max(width, before.length, lanes.length);
    while (lanes.length && lanes[lanes.length - 1] === null) {
      lanes.pop();
      dashed.length = lanes.length;
      laneColors.length = lanes.length;
    }
    return { lane, color: commitColor, segments };
  });
  return { rows, width };
}
