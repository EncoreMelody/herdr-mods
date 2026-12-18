// The commit grid's header menu (a right-click on the header): show or hide each
// column, and the compact graph column. Each item flips a shared key, so every
// copy of the panel follows; the menu stays open for several flips.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, theme, shared, setShared } from "herdr";
import { icon } from "./menu.js";

export const HIDDEN_KEY = "git-client.hiddenColumns";
export const COMPACT_KEY = "git-client.compactGraph";
/** The columns that are hidden: refs, graph, author, message, date, hash. */
export const hiddenColumns = () => { const h = shared(HIDDEN_KEY); return Array.isArray(h) ? h : []; };

const COLUMNS = [
  { id: "refs", label: "Branch / Tag" },
  { id: "graph", label: "Graph" },
  { id: "author", label: "Author" },
  { id: "message", label: "Commit message" },
  { id: "date", label: "Date / Time" },
  { id: "hash", label: "SHA" },
];
const ROW = 30, PAD = 5, SEP = 9;
export const columnsMenuHeight = () => PAD * 2 + ROW * (COLUMNS.length + 1) + SEP;

export class ColumnsMenu {
  init(cx) {
    this.at = -1;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  items() {
    const full = shared("git-client.graphStyle") !== "compact", hidden = hiddenColumns();
    return [
      ...COLUMNS.map((c) => ({ ...c, on: !hidden.includes(c.id), enabled: c.id !== "refs" || full,
        tip: c.id === "refs" && !full ? "The Branch / Tag column belongs to the Full graph style." : null })),
      { separator: true },
      { id: "compact", label: "Compact Graph Column", on: shared(COMPACT_KEY) === true, enabled: full,
        tip: full ? "Small dots on narrow lanes, the avatars in a column of their own." : "Needs the Full graph style (PowerMods → Settings)." },
    ];
  }

  toggle(it) {
    if (!it || it.separator || !it.enabled) return;
    if (it.id === "compact") { setShared(COMPACT_KEY, !it.on); return; }
    const hidden = hiddenColumns();
    setShared(HIDDEN_KEY, it.on ? [...hidden, it.id] : hidden.filter((h) => h !== it.id));
  }

  move(step, items) {
    const n = items.length;
    for (let k = 1; k <= n; k++) {
      const i = (this.at + step * k + n * 2) % n;
      if (!items[i].separator) { this.at = i; return; }
    }
  }

  render() {
    const t = theme(), items = this.items();
    return v_flex().id("git-client-columns-menu").track_focus(this.handle).w_full().min_h(0).p(PAD).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.move(1, items);
        else if (e.key === "up") this.move(-1, items);
        else if (e.key === "enter" || e.key === "space") this.toggle(items[this.at]);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(items.map((it, i) => it.separator
        ? div().mx(7).my(4).h(1).flex_none().bg(t.border)
        : h_flex().id(`gcm-${it.id}`).h(ROW).flex_none().px(8).gap(9).rounded(7).items_center()
          .text_color(it.enabled ? t.foreground : t.dim)
          .when(it.enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
          .when(i === this.at, (el) => el.bg(t.selected))
          .when(Boolean(it.tip), (el) => el.tooltip(it.tip))
          .on_click((_e, cx) => { this.at = i; this.toggle(it); cx.notify(); })
          .child(div().size(14).flex_none().when(it.on, (el) => el.child(svg(icon("check")).size(14).text_color(it.enabled ? t.muted : t.dim))))
          .child(div().flex_1().min_w(0).truncate().child(it.label))));
  }
}
