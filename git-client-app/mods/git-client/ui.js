import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { icon } from "./menu.js";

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

export function sectionHeader(t, { id, glyph, title, count, open, summary = null, actions = [], first = false, onToggle }) {
  const num = Number(count);
  const positive = Number.isFinite(num) && num > 0;
  return v_flex().flex_none().w_full()
    .when(!first, (e) => e.mt(6).pt(4).border_t(1).border_color(t.border))
    .child(h_flex().id(id).h(30).w_full().px(8).gap(6).items_center().rounded(5).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => onToggle?.(cx))
      .child(div().w(10).flex_none().text_size(11).text_color(open ? t.foreground : t.dim).child(open ? "▾" : "▸"))
      .when(Boolean(glyph), (e) => e.child(svg(icon(glyph)).size(13).flex_none().text_color(open ? t.accent : t.muted)))
      .child(div().min_w(0).truncate().text_size(10.5).font_bold().text_color(open ? t.foreground : t.muted).child(String(title).toUpperCase()))
      .when(Boolean(summary), (e) => e.child(summary))
      .child(div().flex_1())
      .children(actions)
      .child(div().flex_none().pl(4).text_size(11).font_semibold().text_color(positive ? t.accent : t.dim).child(String(count))));
}

export function remoteGroupHeader(t, remoteName, provider = "cloud") {
  const glyph = ["github", "gitlab", "bitbucket"].includes(provider) ? provider : "cloud";
  return h_flex().h(22).flex_none().pl(20).pr(8).gap(6).items_center()
    .child(svg(icon(glyph)).size(12).flex_none().text_color(t.muted))
    .child(div().min_w(0).truncate().text_size(11).font_medium().text_color(t.muted).child(remoteName));
}

export function segment(t, id, active, large = false) {
  return div().id(id).h_full().px(large ? 8 : 7).flex().items_center().rounded(4).text_size(large ? 11.5 : 11)
    .text_color(active ? t.accent_foreground : t.muted)
    .when(active, (e) => e.bg(t.accent))
    .when(!active, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)));
}
