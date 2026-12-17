// Popover listing all refs (branches, remotes, tags) on a single commit when
// clicking its "+N" Ref Overflow Badge in the Refs Column.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, shared, settings } from "herdr";
import { menuFor, menuHeight } from "./git.js";
import { perform, openDialog, atEvent } from "./act.js";
import { icon } from "./menu.js";

const ROW_H = 30, HEAD_H = 28, PAD = 10, MAX_LIST_H = 260;

export function flattenRefs(labels) {
  const rows = [];
  for (const label of labels ?? []) {
    for (const part of label.parts ?? []) {
      const glyph = part.kind === "branch" ? (part.head ? "check" : "branch")
        : part.kind === "tag" ? "tag"
        : part.kind === "head" ? "commit"
        : (part.provider ?? "cloud");
      rows.push({ kind: part.kind, name: part.name, head: Boolean(part.head), glyph, labelKind: label.kind });
    }
  }
  return rows;
}

export function refsPopoverHeight(labels) {
  const n = Math.max(1, flattenRefs(labels).length);
  return HEAD_H + Math.min(MAX_LIST_H, n * ROW_H) + PAD;
}

export class RefsPopover {
  init(cx) {
    const p = props();
    this.rows = flattenRefs(p.labels);
    this.at = 0;
    this.busy = false;
    this.pressAt = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  openRefMenu(row, at) {
    const { commit, ctx, overlay } = props();
    const vrDisabled = shared("herdr-mods.disabled");
    const vrEnabled = !(Array.isArray(vrDisabled) && vrDisabled.includes("visual-review"));
    const menuCtx = { ...ctx, vrEnabled };
    const target = row.kind === "head" ? { kind: "commit", commit } : { kind: row.kind, name: row.name, commit };
    const items = menuFor(target, menuCtx);
    closeOverlay(overlay);
    openOverlay({ mod: "git-client", kind: "popup", at: at ?? "pointer", width: 268, height: menuHeight(items), props: { role: "menu", target, ctx: menuCtx } });
  }

  activate(i, cx) {
    const row = this.rows[i];
    const { ctx, overlay } = props();
    if (!row || this.busy || !ctx) return;
    if (row.kind === "branch" && row.name !== ctx.current) {
      this.busy = true;
      cx.spawn(async (cx) => {
        await perform({ type: "checkout", name: row.name }, {}, ctx);
        closeOverlay(overlay);
        cx.notify();
      });
      cx.notify();
      return;
    }
    if (row.kind === "remote") {
      const slash = row.name.indexOf("/");
      const remote = slash > 0 ? row.name.slice(0, slash) : "";
      const branch = slash > 0 ? row.name.slice(slash + 1) : row.name;
      if (ctx.branches?.includes(branch)) {
        if (branch !== ctx.current) {
          this.busy = true;
          cx.spawn(async (cx) => {
            await perform({ type: "checkout", name: branch }, {}, ctx);
            closeOverlay(overlay);
            cx.notify();
          });
          cx.notify();
          return;
        }
      } else {
        closeOverlay(overlay);
        openDialog({ type: "checkoutRemote", name: row.name, remote, branch }, ctx);
        return;
      }
    }
    this.openRefMenu(row, this.pressAt);
  }

  render() {
    const t = theme(), p = props(), mono = settings().font_family ?? "JetBrains Mono";
    const listH = Math.min(MAX_LIST_H, Math.max(1, this.rows.length) * ROW_H);
    const short = p.commit?.hash ? p.commit.hash.slice(0, 7) : "";
    const accent = p.color ?? t.accent;
    return v_flex().id("gc-refs-popover").track_focus(this.handle).w_full().bg(t.popover).text_size(12)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % Math.max(1, this.rows.length);
        else if (e.key === "up") this.at = (this.at - 1 + Math.max(1, this.rows.length)) % Math.max(1, this.rows.length);
        else if (e.key === "enter") this.activate(this.at, cx);
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(HEAD_H).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().size(8).rounded_full().bg(accent))
        .child(div().flex_1().truncate().font_semibold().text_color(t.foreground).child(`Refs (${this.rows.length})`))
        .when(Boolean(short), (e) => e.child(div().font_family(mono).text_size(10.5).text_color(t.muted).child(short))))
      .child(v_flex().id("gc-refs-list").w_full().h(listH).p(5).overflow_y_scrollbar()
        .children(this.rows.map((r, i) => {
          const isTag = r.kind === "tag", isHead = r.head;
          const fg = isTag ? t.ansi3 : isHead ? accent : r.kind === "remote" ? t.muted : t.foreground;
          return h_flex().id(`grp-${i}`).w_full().h(ROW_H).flex_none().px(8).gap(8).rounded(6).items_center().cursor_pointer()
            .when(i === this.at, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover))
            .on_mouse_down("left", (e) => { this.pressAt = atEvent(e); })
            .on_click((_e, cx) => this.activate(i, cx))
            .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.openRefMenu(r, atEvent(e)); })
            .child(svg(icon(r.glyph)).size(13).flex_none().text_color(fg))
            .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(11.5).when(isHead, (e) => e.font_semibold()).text_color(fg).child(r.name))
            .when(isHead, (e) => e.child(div().px(5).h(16).flex().items_center().rounded(4).bg(accent).text_size(10).font_semibold().text_color(t.background).child("HEAD")))
            .child(div().id(`grp-menu-${i}`).size(20).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.muted)
              .hover((s) => s.bg(t.raised).text_color(t.foreground))
              .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.openRefMenu(r, atEvent(e)); })
              .child("⋯"));
        })));
  }
}
