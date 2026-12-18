// The file lists of the vertical inspector (commit, changes, stash): a toolbar with the sort
// order, Path or Tree, and (for a commit) View all files; and the rows in that order, as a flat
// list of paths or as folders that open and close.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { shared, setShared } from "herdr";
import { icon } from "./menu.js";
import { chevron, segment } from "./ui.js";

export const FILE_VIEW_KEY = "git-client.fileView";      // "path" | "tree"
export const FILE_SORT_KEY = "git-client.fileSort";      // "asc" | "desc"
export const VIEW_ALL_KEY = "git-client.viewAllFiles";   // true: every file of the commit
export const fileView = () => (shared(FILE_VIEW_KEY) === "tree" ? "tree" : "path");
export const fileSort = () => (shared(FILE_SORT_KEY) === "desc" ? "desc" : "asc");
export const viewAllFiles = () => shared(VIEW_ALL_KEY) === true;

const INDENT = 14, LIMIT = 2000;
const cmp = (a, b) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });

/** A changed file's mark, as an icon: a pencil (modified), plus (added), minus (deleted), rename. */
export function statusIcon(t, status, size = 12) {
  const s = String(status ?? "").charAt(0);
  const [glyph, color] = s === "A" || s === "?" ? ["plus", t.ansi2] : s === "D" ? ["minus", t.ansi1] : s === "R" || s === "C" ? ["rename", t.accent]
    : s === "U" ? ["alert", t.ansi1] : ["pencil", t.blocked];
  return svg(icon(glyph)).size(size).flex_none().text_color(color);
}

/** The bar over a list: sort (A→Z / Z→A), Path | Tree and, when `viewAll` is given, View all files. */
export function fileToolbar(t, id, { viewAll = null } = {}) {
  const view = fileView(), sort = fileSort();
  const seg = (v, glyph, label) => segment(t, `${id}-${v}`, view === v).gap(4).on_click(() => setShared(FILE_VIEW_KEY, v))
    .child(svg(icon(glyph)).size(12)).child(label);
  return h_flex().h(30).flex_none().px(6).gap(8).items_center()
    .child(h_flex().id(`${id}-sort`).size(24).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(sort === "asc" ? "Sorted A → Z (click for Z → A)" : "Sorted Z → A (click for A → Z)")
      .on_click(() => setShared(FILE_SORT_KEY, sort === "asc" ? "desc" : "asc"))
      .child(svg(icon(sort === "asc" ? "sort-az" : "sort-za")).size(15)))
    .child(div().flex_1())
    .child(h_flex().flex_none().h(24).p(2).gap(2).rounded(6).border_1().border_color(t.border)
      .child(seg("path", "list-path", "Path")).child(seg("tree", "list-tree", "Tree")))
    .child(div().flex_1())
    .when(viewAll !== null, (e) => e.child(h_flex().id(`${id}-all`).h(24).px(4).gap(6).flex_none().items_center().rounded(5).cursor_pointer()
      .text_size(11.5).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Every file of the commit, the changed ones marked")
      .on_click(() => setShared(VIEW_ALL_KEY, !viewAll))
      .child(div().size(13).rounded(3).border_1().border_color(viewAll ? t.accent : t.input).when(viewAll, (el) => el.bg(t.accent))
        .flex().items_center().justify_center()
        .when(viewAll, (el) => el.child(svg(icon("check")).size(9).text_color(t.accent_foreground))))
      .child("View all files")));
}

// Folders of the paths; a folder with one folder and no file joins it ("docs/design").
function buildTree(files) {
  const root = { name: "", path: "", dirs: new Map(), files: [], marked: 0 };
  for (const f of files) {
    const parts = f.path.split("/");
    let node = root, at = "";
    for (const p of parts.slice(0, -1)) {
      at = at ? `${at}/${p}` : p;
      if (!node.dirs.has(p)) node.dirs.set(p, { name: p, path: at, dirs: new Map(), files: [], marked: 0 });
      node = node.dirs.get(p);
    }
    node.files.push(f);
  }
  const fold = (node) => {
    for (const [key, child] of node.dirs) {
      let c = child;
      while (c.files.length === 0 && c.dirs.size === 1) {
        const only = [...c.dirs.values()][0];
        c = { ...only, name: `${c.name}/${only.name}` };
      }
      node.dirs.set(key, c);
      fold(c);
      node.marked += c.marked;
    }
    node.marked += node.files.filter((f) => !f.unchanged).length;
    node.count = node.files.length + [...node.dirs.values()].reduce((n, d) => n + d.count, 0);
    return node;
  };
  return fold(root);
}

/**
 * The rows of `files` in the toolbar's order. row(f, { tree, depth }) draws a file; in Tree mode
 * it shows the name only, indented by depth. isOpen(dir) and toggle(dir, cx) keep the folders'
 * state; `marked` is how many changed files a folder holds (for View all files).
 */
export function fileEntries(files, { t, id, row, isOpen, toggle, limit = LIMIT }) {
  const sort = fileSort(), dir = sort === "desc" ? -1 : 1, out = [];
  let left = limit, more = 0;
  const push = (el) => { if (left > 0) { out.push(el); left--; } else more++; };
  if (fileView() === "path") {
    for (const f of [...files].sort((a, b) => dir * cmp(a.path, b.path))) push(row(f, { tree: false, depth: 0 }));
  } else {
    const walk = (node, depth) => {
      for (const d of [...node.dirs.values()].sort((a, b) => dir * cmp(a.name, b.name))) {
        const open = isOpen(d.path, d.marked);
        push(h_flex().id(`${id}-d-${d.path}`).h(24).flex_none().pl(4 + depth * INDENT).pr(8).gap(5).items_center().rounded(6).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => toggle(d.path, open, cx))
          .child(chevron(t, open))
          .child(svg(icon("folder")).size(13).flex_none().text_color(d.marked ? t.blocked : t.muted))
          .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(d.name))
          .child(div().flex_none().text_size(10.5).text_color(t.dim).child(String(d.marked && d.marked !== d.count ? `${d.marked}/${d.count}` : d.count))));
        if (open) walk(d, depth + 1);
      }
      for (const f of [...node.files].sort((a, b) => dir * cmp(a.path.split("/").pop(), b.path.split("/").pop()))) push(row(f, { tree: true, depth }));
    };
    walk(buildTree(files), 0);
  }
  if (more > 0) out.push(div().h(24).flex_none().px(10).flex().items_center().text_size(11).text_color(t.dim).child(`and ${more} more`));
  return out;
}

/** A folder-state keeper: open unless closed; with View all files, open only when it holds a change. */
export class TreeState {
  constructor() { this.map = new Map(); }
  isOpen(key, marked, viewAll = false) { return this.map.has(key) ? this.map.get(key) : (viewAll ? marked > 0 : true); }
  toggle(key, open) { this.map.set(key, !open); }
}
