// The filter field over the changed files (the Changes lists, and the files of a commit or a comparison)
// with its Fuzzy switch. Each list has its own text; the switch is one shared preference.
import { div, svg } from "gpui-kit";
import { h_flex, InputState, Input } from "gpui-base";
import { shared, setShared } from "herdr";
import { icon } from "./menu.js";
import { TreeState } from "./filelist.js";
import { filterFiles, queryWords } from "./pathfilter.js";

export const FUZZY_KEY = "git-client.fileFuzzy"; // true (default): fuzzy; false: plain text
export const fileFuzzy = () => shared(FUZZY_KEY) !== false;

export class FileFilter {
  constructor(id) {
    this.id = id; this.text = ""; this.typing = false;
    // The folders of Tree while a filter is on: all open, so no match hides in a closed one.
    this.tree = new TreeState();
    this.cache = new WeakMap();
  }

  /** onChange runs after the text or the switch changed. Needs a live host call (an init). */
  init(onChange = null) {
    this.onChange = onChange;
    this.input = InputState.new({ placeholder: "Filter files" });
    this.input.on("change", (_e, cx) => {
      if (this.quiet || this.input.value() === this.text) return;
      this.text = this.input.value();
      this.changed(cx);
    });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
  }

  changed(cx) { this.tree = new TreeState(); this.onChange?.(cx); cx.notify(); }

  get active() { return queryWords(this.text).length > 0; }

  /** The items that match. The result is kept for each list, as a render asks for it more than once. */
  apply(list) {
    if (!this.active) return list;
    const fuzzy = fileFuzzy(), known = this.cache.get(list);
    if (known && known.text === this.text && known.fuzzy === fuzzy) return known.out;
    const out = filterFiles(list, this.text, fuzzy);
    this.cache.set(list, { text: this.text, fuzzy, out });
    return out;
  }

  /** Empties the field without the change event: it can run during a render (a new folder). */
  reset() {
    if (!this.text) return;
    this.quiet = true;
    try { this.text = ""; this.tree = new TreeState(); this.input.set_value(""); }
    finally { this.quiet = false; }
  }

  clear(cx) { this.reset(); this.changed(cx); }

  /** The field, how many files match, and the switch. */
  bar(t, matches, total) {
    const fuzzy = fileFuzzy(), id = this.id;
    const flip = (cx) => { setShared(FUZZY_KEY, !fuzzy); this.changed(cx); };
    return h_flex().w_full().h(34).flex_none().gap(8).items_center()
      .child(h_flex().id(`${id}-field`).flex_1().min_w(0).h(26).px(8).gap(6).items_center().rounded(7).border_1()
        .border_color(this.typing ? t.accent : t.border).bg(t.background).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(svg(icon("search")).size(12).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
        .when(this.active, (e) => e
          .child(div().flex_none().text_size(11).text_color(matches ? t.dim : t.ansi1).child(`${matches}/${total}`))
          .child(h_flex().id(`${id}-clear`).size(18).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
            .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Clear filter")
            .on_click((_e, cx) => { cx.stop_propagation(); this.clear(cx); })
            .child(svg(icon("x")).size(11)))))
      .child(h_flex().id(`${id}-fuzzy`).h(24).px(4).gap(6).flex_none().items_center().rounded(5).cursor_pointer()
        .text_size(11.5).text_color(fuzzy ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
        .tooltip(fuzzy ? "Fuzzy search is on: the letters match in order, with gaps" : "Fuzzy search is off: the text matches exactly")
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => flip(cx))
        .child("Fuzzy")
        .child(div().relative().w(26).h(15).flex_none().rounded(8).bg(fuzzy ? t.accent : t.input ?? t.border)
          .child(div().id(`${id}-knob`).absolute().top(2).left(fuzzy ? 13 : 2).size(11).rounded(6).bg("#ffffff")
            .transition("left", { duration: 140, easing: "ease-out" }))));
  }
}
