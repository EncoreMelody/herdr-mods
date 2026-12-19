import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { settings } from "herdr";
import { icon } from "./menu.js";

// The main window's size, noted on each render of the panel (window.viewport_size is legal only
// there), so a diff dialog opened from a click can take 80% of it.
let viewport = null;
export function noteViewport() { try { viewport = window.viewport_size(); } catch { /* no window during a check */ } }
/** { width, height } for a diff dialog: 80% of the main window, in the units openOverlay takes. */
export function dialogSize(share = 0.8) {
  const zoom = Number(settings()?.zoom) > 0 ? Number(settings().zoom) : 1;
  const w = viewport?.width ? viewport.width / zoom : 1375, h = viewport?.height ? viewport.height / zoom : 900;
  return { width: Math.max(640, Math.round(w * share)), height: Math.max(420, Math.round(h * share)) };
}

export function countBadge(t, count, color = null) {
  return div().flex_none().px(5).rounded(8).text_size(10.5)
    .bg(color ? color + "20" : t.raised).text_color(color ?? t.muted).child(String(count));
}

export function sectionTitle(t, title, count, color) {
  return [
    div().min_w(0).truncate().text_size(12).font_semibold().text_color(t.foreground).child(title),
    countBadge(t, count, count ? color : null),
  ];
}

/** Expanded / collapsed: a chevron down or right (sidebar sections, tree folders). */
export function chevron(t, open, size = 12) {
  return div().size(size + 2).flex_none().flex().items_center().justify_center()
    .child(svg(icon(open ? "chevron-down" : "chevron-right")).size(size).text_color(open ? t.foreground : t.dim));
}

export function sectionHeader(t, { id, glyph, title, count, open, summary = null, actions = [], first = false, onToggle }) {
  const num = Number(count);
  const positive = Number.isFinite(num) && num > 0;
  return v_flex().flex_none().w_full()
    .when(!first, (e) => e.mt(6).pt(4).border_t(1).border_color(t.border))
    .child(h_flex().id(id).h(30).w_full().px(8).gap(6).items_center().rounded(5).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onToggle?.(cx))
      .child(chevron(t, open))
      .when(Boolean(glyph), (e) => e.child(svg(icon(glyph)).size(13).flex_none().text_color(open ? t.accent : t.muted)))
      .child(div().min_w(0).truncate().text_size(10.5).font_bold().text_color(open ? t.foreground : t.muted).child(String(title).toUpperCase()))
      .when(Boolean(summary), (e) => e.child(summary))
      .child(div().flex_1())
      .children(actions)
      .child(div().flex_none().pl(4).text_size(11).font_semibold().text_color(positive ? t.accent : t.dim).child(String(count))));
}

export function remoteGroupHeader(t, remoteName, provider = "cloud", indent = 20) {
  const glyph = ["github", "gitlab", "bitbucket", "azure"].includes(provider) ? provider : "cloud";
  return h_flex().h(22).flex_none().pl(indent).pr(8).gap(6).items_center()
    .child(svg(icon(glyph)).size(12).flex_none().text_color(t.muted))
    .child(div().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(remoteName));
}

export function segment(t, id, active, large = false) {
  return div().id(id).h_full().px(large ? 8 : 7).flex().items_center().rounded(4).text_size(large ? 11.5 : 11)
    .text_color(active ? t.accent_foreground : t.muted)
    .when(active, (e) => e.bg(t.accent))
    .when(!active, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)));
}
