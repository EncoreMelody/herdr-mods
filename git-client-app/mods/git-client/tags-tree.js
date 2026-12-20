// The Tags sections of the sidebar and the Branches tab as folders split on "/" (buildTagTree in refs.js).
// The open folders are shared by both and closed by default; a filter opens every folder, so its matches show.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { shared, setShared } from "herdr";
import { icon } from "./menu.js";
import { chevron } from "./ui.js";
import { buildTagTree } from "./refs.js";

export const TAG_FOLDERS_KEY = "git-client.tagFolders";
// One folder level: the chevron (14) and its gap (5), so a tag's icon sits under its folder's icon.
export const TAG_STEP = 19;

/**
 * The rows of `tags`: folders first (in the order of their newest tag), then the tags.
 * leafRow(tag, leaf, depth, index) draws a tag (leaf: the part of its name after its folder; indent it
 * by `indent + depth * TAG_STEP`). Returns { rows, cut }: cut is true when `limit` rows were not enough.
 */
export function tagTreeRows(tags, { t, id, indent, filtering, limit, leafRow, rowHeight = 26 }) {
  const saved = shared(TAG_FOLDERS_KEY), open = new Set(Array.isArray(saved) ? saved : []);
  const rows = [];
  let left = limit, n = 0, cut = false;
  const walk = (node, depth) => {
    for (const d of node.dirs.values()) {
      if (left <= 0) { cut = true; return; }
      const isOpen = filtering || open.has(d.path);
      rows.push(h_flex().id(`${id}-f-${d.path}`).h(rowHeight).flex_none().pl(indent + depth * TAG_STEP).pr(8).gap(5).items_center().rounded(6)
        .when(!filtering, (e) => e.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => {
          const next = new Set(open);
          if (isOpen) next.delete(d.path); else next.add(d.path);
          setShared(TAG_FOLDERS_KEY, [...next]);
          cx.notify();
        }))
        .child(chevron(t, isOpen))
        .child(svg(icon("folder")).size(12).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(d.name))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(String(d.count))));
      left--;
      if (isOpen) walk(d, depth + 1);
    }
    for (const { tag, leaf } of node.tags) {
      if (left <= 0) { cut = true; return; }
      rows.push(leafRow(tag, leaf, depth, n++));
      left--;
    }
  };
  walk(buildTagTree(tags), 0);
  return { rows, cut };
}
