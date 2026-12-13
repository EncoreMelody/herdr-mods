import { div } from "gpui-kit";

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

export function segment(t, id, active, large = false) {
  return div().id(id).h_full().px(large ? 8 : 7).flex().items_center().rounded(4).text_size(large ? 11.5 : 11)
    .text_color(active ? t.accent_foreground : t.muted)
    .when(active, (e) => e.bg(t.accent))
    .when(!active, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)));
}
