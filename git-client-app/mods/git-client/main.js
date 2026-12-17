import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, theme, closeOverlay, setShared } from "herdr";
import { Client } from "./client.js";
import { Menu, icon } from "./menu.js";
import { segment } from "./ui.js";
import { Dialog } from "./dialog.js";
import { ErrorDialog } from "./error-dialog.js";
import { WorktreeDialog } from "./worktree-dialog.js";
import { DiffView, VIEW_KEY, currentView } from "./diffview.js";
import { ImageDiffView } from "./imageview.js";
import { AgentDialog } from "./agent.js";
import { SubmoduleBranchDialog } from "./submodule-dialog.js";
import { RefsPopover } from "./refs-popover.js";

// The wide diff of the Changes tab (its Expand button), opened with props { role: "diff", title, side, rows | image }.
class DiffDialog {
  init(cx) {
    const p = props();
    if (p.image) {
      this.imageView = new ImageDiffView(`gc-wide-img-${Math.random().toString(36).slice(2)}`);
      cx.spawn(async (cx) => { await this.imageView.load(p.image); cx.notify(); });
    } else {
      this.view = new DiffView(`gc-wide-${Math.random().toString(36).slice(2)}`);
      this.view.setRows(p.rows ?? []);
    }
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  async close() { await this.imageView?.dispose?.(); }

  render() {
    const t = theme(), p = props(), view = currentView();
    const seg = (v, label) => segment(t, `gcw-view-${v}`, view === v, true).on_click(() => setShared(VIEW_KEY, v)).child(label);
    return v_flex().id("git-client-diff").track_focus(this.handle).size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(p.overlay); cx.stop_propagation(); } })
      .child(h_flex().h(42).flex_none().px(14).gap(10).items_center().border_b(1).border_color(t.border)
        .child(svg(icon("changes")).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(p.title ?? "Diff"))
        .child(div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10.5).text_color(t.muted).child(p.side ?? ""))
        .when(!this.imageView || this.imageView.hasPair(), (e) => e.child(h_flex().flex_none().h(26).p(2).gap(2).rounded(6).border_1().border_color(t.border).child(seg("unified", "Unified")).child(seg("split", "Split"))))
        .child(div().id("gcw-close").size(26).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Close")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => closeOverlay(p.overlay)).child(svg(icon("x")).size(14))))
      .child(this.imageView ? this.imageView.render() : this.view.render({ empty: "No changes", sides: p.sides ?? null }));
  }
}

// One mod, several roles: the panel (a block, a dialog or a pane), and over the window the
// right-click menu, the dialogs its actions ask first and the wide diff (props.role).
export default class GitClient extends View {
  init(_props, cx) {
    const role = props()?.role;
    this.part = role === "menu" ? new Menu() : role === "refs" ? new RefsPopover() : role === "dialog" ? new Dialog() : role === "error" ? new ErrorDialog() : role === "worktree" ? new WorktreeDialog() : role === "submoduleBranch" ? new SubmoduleBranchDialog() : role === "diff" ? new DiffDialog()
      : role === "agent" ? new AgentDialog() : new Client();
    this.part.init(cx);
  }

  async close(cx) { await this.part?.close?.(cx); }

  render(cx) { return this.part.render(cx); }
}
