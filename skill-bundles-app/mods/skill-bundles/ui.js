// Shared UI primitives for skill-bundles views.

import { div, svg } from "gpui-kit";
import { h_flex, Input } from "gpui-base";
import { props, shared, closeOverlay } from "herdr";

export const ICON = (name) => `mods/skill-bundles/${name}.svg`;
export const MONO = (s) => s?.font_family ?? "JetBrains Mono";
export const tint = (color, alpha = "24") => (/^#[0-9a-f]{6}$/i.test(color || "") ? color + alpha : color);
export const stop = (_e, cx) => cx.stop_propagation();

export const dialogId = () => props()?.overlay ?? shared("kanban.panelDialog")?.id ?? null;
export const ownDialog = () => { const o = props()?.overlay; return o && shared("kanban.panelDialog")?.id !== o ? o : null; };

export function stateColor(t, state) {
  switch (state) {
    case "linked": return t.ansi2;
    case "copy": case "stale": return t.ansi3;
    case "missing": case "conflict": case "absent": return t.ansi1;
    case "extra": return t.ansi5;
    default: return t.dim;
  }
}

export function button(t, id, label, onClick, { kind = "plain", disabled = false, tip = null, icon = null, h = 24 } = {}) {
  const solid = kind === "primary";
  const fg = disabled ? t.dim : solid ? t.solid_foreground : kind === "danger" ? t.ansi1 : t.foreground;
  return h_flex().id(id).h(h).px(9).gap(5).flex_none().items_center().justify_center().rounded(6).text_size(12)
    .bg(solid && !disabled ? t.solid : t.raised).border_1().border_color(solid && !disabled ? t.solid : t.border)
    .text_color(fg)
    .when(!disabled, (e) => e.cursor_pointer().hover((s) => s.bg(solid ? tint(t.solid, "dd") : t.hover)))
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); if (!disabled) onClick(cx); })
    .when(Boolean(icon), (e) => e.child(svg(ICON(icon)).size(13)))
    .child(label);
}

export function iconButton(t, id, icon, tip, onClick, { spin = false } = {}) {
  return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(7).cursor_pointer()
    .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tip)
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(spin ? svg(ICON("spinner")).size(14).spin(900) : svg(ICON(icon)).size(14));
}

export function pill(t, label, color) {
  return h_flex().h(18).px(7).gap(5).flex_none().items_center().rounded(9).text_size(10.5)
    .bg(tint(color, "22")).text_color(color)
    .child(div().size(6).rounded(3).bg(color))
    .child(label);
}

export function badge(t, label, color = t.muted, bg = null) {
  return h_flex().h(16).px(5).flex_none().items_center().rounded(4).text_size(10)
    .bg(bg ?? tint(color, "1c")).text_color(color)
    .child(label);
}

export function chip(t, id, label, active, onClick, { tip = null, accentColor = null } = {}) {
  const c = accentColor ?? t.accent;
  return h_flex().id(id).h(21).px(7).gap(4).flex_none().items_center().rounded(5).text_size(11).cursor_pointer()
    .border_1().border_color(active ? c : t.border)
    .bg(active ? tint(c, "22") : t.raised)
    .text_color(active ? c : t.muted)
    .hover((x) => x.bg(active ? tint(c, "30") : t.hover).text_color(active ? c : t.foreground))
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(label);
}

export function checkBox(t, on) {
  return div().size(16).flex_none().flex().items_center().justify_center().rounded(4).border_1()
    .border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background)
    .text_size(11).text_color(t.accent_foreground).child(on ? "✓" : "");
}

export function field(t, state, icon, onEnter = null, onEscape = null) {
  return h_flex().flex_1().min_w(0).h(26).px(8).gap(6).items_center().rounded(6).bg(t.background).border_1().border_color(t.input)
    .on_mouse_down("left", stop)
    .child(svg(ICON(icon)).size(13).flex_none().text_color(t.dim))
    .child(Input.new(state).flex_1().h_full().text_size(12)
      .on_key_down((e, cx) => {
        if (e.key === "enter" && onEnter) { onEnter(cx); cx.stop_propagation(); return; }
        if (e.key !== "escape") return;
        if (state.value()) { state.set_value(""); cx.stop_propagation(); cx.notify(); }
        else if (onEscape) { onEscape(cx); cx.stop_propagation(); }
        else { const id = dialogId(); if (id) closeOverlay(id); else state.blur(); cx.stop_propagation(); }
      }));
}

export function persistToggle(t, m) {
  return h_flex().id("sb-persist").flex_none().gap(6).items_center().cursor_pointer()
    .tooltip(m.str.persistTip)
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); m.a.persist(cx); })
    .child(div().w(26).h(15).flex_none().rounded(8).p(2).bg(m.persist ? t.accent : t.raised).border_1().border_color(m.persist ? t.accent : t.border)
      .child(div().size(9).rounded(5).bg(m.persist ? t.accent_foreground : t.muted).when(m.persist, (e) => e.ml(11))))
    .child(div().text_size(11).text_color(t.muted).child(m.str.persist));
}
