// Visual pieces of the Kanban mod: icon buttons, chips, a segmented control and the search box.
import { div, svg, image } from "gpui-kit";
import { h_flex, Input } from "gpui-base";
import { settings } from "herdr";

export const MOD = "kanban"; // folder name under ~/.config/herdr-app/mods
export const icon = (name) => `mods/${MOD}/${name}.svg`;

/** A translucent version of a theme color. Non-hex colors pass through. */
export const tint = (color, alpha = "24") => (/^#[0-9a-f]{6}$/i.test(color || "") ? color + alpha : color);

export const mono = () => settings().font_family ?? "JetBrains Mono";

const stop = (_e, cx) => cx.stop_propagation();

/** A square button that holds an icon. */
export function iconButton(t, id, name, onClick, { active = false, color, tooltip = "", size = 28, glyph = 15 } = {}) {
  const fg = color || (active ? t.accent : t.muted);
  return div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(8)
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .when(active, (e) => e.bg(tint(t.accent, "26")))
    .cursor_pointer().hover((s) => s.bg(active ? tint(t.accent, "40") : t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(icon(name)).size(glyph).text_color(fg));
}

/** A column toggle in the top bar: a colored dot, the name and the card count.
 *  `compact`: no name (the tooltip has it). */
export function columnChip(t, id, { label, color, count, on, tooltip, compact = false }, onClick) {
  return h_flex().id(id).h(28).px(compact ? 8 : 11).gap(compact ? 5 : 7).flex_none().items_center().rounded(14).text_size(12).cursor_pointer()
    .border_1().border_color(on ? tint(color, "66") : t.border)
    .when(on, (e) => e.bg(tint(color, "1c")))
    .text_color(on ? t.foreground : t.dim)
    .hover((s) => s.bg(on ? tint(color, "30") : t.hover))
    .tooltip(tooltip)
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => onClick(cx))
    .child(div().size(7).rounded(4).flex_none().when(on, (e) => e.bg(color)).when(!on, (e) => e.border_1().border_color(t.dim)))
    .when(!compact, (e) => e.child(div().when(!on, (e) => e.line_through()).child(label)))
    .child(div().h(16).px(6).rounded(8).flex().items_center().text_size(10).font_medium()
      .bg(on ? tint(color, "33") : tint(t.foreground, "14")).text_color(on ? color : t.dim).child(String(count)));
}

/** A toggle chip for the temporary Hidden agents column in the top bar. */
export function hiddenAgentsChip(t, id, { label, count, on, alert = false, compact = false, tooltip = "" }, onClick) {
  const color = alert ? t.blocked : t.accent;
  return h_flex().id(id).h(28).px(compact ? 8 : 11).gap(compact ? 5 : 7).flex_none().items_center().rounded(14).text_size(12).cursor_pointer()
    .border_1().border_color(on ? tint(color, "66") : t.border)
    .when(on, (e) => e.bg(tint(color, "1c")))
    .text_color(on ? t.foreground : t.dim)
    .hover((s) => s.bg(on ? tint(color, "30") : t.hover))
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => onClick(cx))
    .child(svg(icon("eye-off")).size(12).flex_none().text_color(on ? color : t.dim))
    .when(!compact, (e) => e.child(div().child(label)))
    .child(div().h(16).px(6).rounded(8).flex().items_center().text_size(10).font_medium()
      .bg(on ? tint(color, "33") : tint(t.foreground, "14")).text_color(on ? color : t.dim).child(String(count)))
    .when(alert, (e) => e.child(div().size(6).rounded(3).flex_none().bg(t.blocked)));
}

/** A pill-shaped switch between a few views. Items: { id, label, symbol, active, tooltip, onClick }.
 *  An item with no label shows only its icon. */
export function segmented(t, items) {
  return h_flex().h(32).flex_none().p(3).gap(2).items_center().rounded(10)
    .bg(tint(t.foreground, "0f")).border_1().border_color(t.border)
    .children(items.map((it) =>
      h_flex().id(it.id).h(24).px(it.label ? 9 : 6).gap(6).items_center().rounded(7).text_size(12).cursor_pointer()
        .when(Boolean(it.tooltip), (e) => e.tooltip(it.tooltip))
        .when(it.active, (e) => e.bg(t.raised).border_1().border_color(t.border).text_color(t.foreground))
        .when(!it.active, (e) => e.text_color(t.muted).hover((s) => s.bg(t.hover)))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => it.onClick(cx))
        .child(svg(icon(it.symbol)).size(13).flex_none().text_color(it.active ? t.accent : t.dim))
        .when(Boolean(it.label), (e) => e.child(it.label))));
}

/** A filter box with a magnifier and a clear button. */
export function searchBox(t, id, state, { width = 220, onClear } = {}) {
  const typed = state.value().length > 0;
  return h_flex().id(id).h(32).w(width).flex_none().px(10).gap(8).items_center().rounded(10)
    .bg(tint(t.foreground, "0f")).border_1().border_color(t.border).cursor_text()
    .on_mouse_down("left", stop)
    .child(svg(icon("search")).size(14).flex_none().text_color(t.dim))
    .child(Input.new(state).h_full().flex_1().min_w(0).text_size(12).text_color(t.foreground))
    .when(typed && Boolean(onClear), (e) => e.child(div().id(`${id}-clear`).size(18).flex_none().flex().items_center().justify_center()
      .rounded(5).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClear(cx))
      .child(svg(icon("close")).size(11).text_color(t.muted))));
}

/** A small rounded label with an optional icon. */
export function pill(t, { label, symbol, code = false, color }) {
  return h_flex().h(20).px(7).gap(4).flex_grow(0).flex_shrink(1).min_w(0).max_w(160).items_center().rounded(6).text_size(11)
    .bg(color ? tint(color, "20") : tint(t.foreground, "12")).text_color(color || t.muted)
    .when(code, (e) => e.font_family(mono()))
    .when(Boolean(symbol), (e) => e.child(svg(icon(symbol)).size(11).flex_none()))
    .child(div().truncate().child(label));
}

/** The color of a machine chip: one hue that no agent status uses. */
export const remoteColor = (t) => t.ansi5 || t.accent;

/** The machine of an agent, a pane or a space on another computer: a server icon and the name,
 *  in the remote color, with a border so it stands out from the other pills. */
export function machineChip(t, id, machine, { height = 20, text = 11 } = {}) {
  const color = remoteColor(t);
  return h_flex().id(id).h(height).px(7).gap(4).flex_none().max_w(160).items_center().rounded(6).text_size(text).font_medium()
    .bg(tint(color, "26")).border_1().border_color(tint(color, "66")).text_color(color)
    .tooltip(`Runs on ${machine}`)
    .child(svg(icon("server")).size(11).flex_none())
    .child(div().truncate().child(machine));
}

/** A button for a side panel, a tab or a command: an icon (a path in the Herdr home: `.svg` is tinted,
 *  anything else is a picture) and a name. Lit while `on`. `iconOnly`: no name (the tooltip has it).
 *  `menu`: a small arrow after the name, for a button that opens a menu. */
export function panelButton(t, id, symbolPath, label, on, onClick, tooltip = "", iconOnly = false, spin = false, menu = false) {
  const tip = tooltip || (iconOnly ? label : "");
  const glyph = String(symbolPath).endsWith(".svg") ? svg(symbolPath).size(14).flex_none() : image(symbolPath).size(14).flex_none();
  return h_flex().id(id).h(26).px(iconOnly ? 6 : 9).gap(6).flex_none().items_center().rounded(7).text_size(12).cursor_pointer()
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .when(on, (e) => e.bg(tint(t.accent, "26")).text_color(t.accent))
    .when(!on, (e) => e.text_color(t.muted).hover((s) => s.bg(t.hover)))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => onClick(cx))
    .child(spin ? glyph.spin(900) : glyph)
    .when(!iconOnly, (e) => e.child(label))
    .when(menu, (e) => e.gap(iconOnly ? 2 : 5).child(svg(icon("chevron-down")).size(10).flex_none().text_color(on ? t.accent : t.dim)));
}

/** An icon of a panel (a path in the Herdr home): `.svg` is tinted with `color`, anything else is a picture. */
export const panelGlyph = (path, size, color) => String(path).endsWith(".svg")
  ? svg(path).size(size).flex_none().text_color(color) : image(path).size(size).flex_none();

/** A soft surface container that holds dock controls (Panels dock, Layout switch). */
export function softDock(t, children) {
  return h_flex().h(30).flex_none().px(3).gap(2).items_center().rounded(9)
    .bg(t.surface || tint(t.foreground, "0d")).border_1().border_color(tint(t.foreground, "14"))
    .children(children);
}

/** A button inside a softDock: elevated raised surface when active. */
export function dockButton(t, id, symbolPath, label, on, onClick, { tooltip = "", iconOnly = false, menu = false, onRightClick = null, external = null } = {}) {
  const tip = tooltip || (iconOnly ? label : "");
  let press;
  const moving = external === "moving-to-companion" || external === "moving-to-primary";
  const extColor = external === "uncertain" ? (t.blocked || t.ansi3 || t.accent) : t.accent;
  const extGlyph = svg(icon("open")).size(10).flex_none().text_color(extColor);
  const extIcon = moving ? extGlyph.loop("opacity", { from: 0.35, to: 1, period: 900 }) : extGlyph;
  const glyph = String(symbolPath).endsWith(".svg")
    ? svg(symbolPath).size(14).flex_none().text_color(on ? t.accent : external ? extColor : t.muted)
    : image(symbolPath).size(14).flex_none();
  return h_flex().id(id).h(24).px(iconOnly ? 6 : 8).gap(5).flex_none().items_center().rounded(6).text_size(12).cursor_pointer()
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .when(on, (e) => e.bg(t.raised).text_color(t.foreground).when(Boolean(external), (b) => b.border_1().border_color(tint(extColor, "44"))))
    .when(!on && Boolean(external), (e) => e.bg(tint(extColor, "16")).border_1().border_color(tint(extColor, "44")).text_color(t.foreground).hover((s) => s.bg(tint(extColor, "28"))))
    .when(!on && !external, (e) => e.text_color(t.muted).hover((s) => s.bg(t.hover)))
    .on_mouse_down("left", (e, cx) => { press = e; cx.stop_propagation(); })
    .when(Boolean(onRightClick), (e) => e.on_mouse_down("right", (e, cx) => { cx.stop_propagation(); onRightClick(e, cx); }))
    .on_click((_e, cx) => onClick(cx, press))
    .child(glyph)
    .when(!iconOnly, (e) => e.child(label))
    .when(Boolean(external), (e) => e.child(extIcon))
    .when(menu, (e) => e.gap(iconOnly ? 2 : 4).child(svg(icon("chevron-down")).size(10).flex_none().text_color(on ? t.accent : external ? extColor : t.dim)));
}

/** Temporary dashed chip for an open unpinned panel inside the Panels softDock. */
export function dynamicChip(t, id, symbolPath, label, onClick, onRightClick, { tooltip = "", iconOnly = false, external = null } = {}) {
  const color = t.done || t.accent;
  const moving = external === "moving-to-companion" || external === "moving-to-primary";
  const extColor = external === "uncertain" ? (t.blocked || t.ansi3 || t.accent) : t.accent;
  const extGlyph = svg(icon("open")).size(10).flex_none().text_color(extColor);
  const extIcon = moving ? extGlyph.loop("opacity", { from: 0.35, to: 1, period: 900 }) : extGlyph;
  let press;
  const glyph = String(symbolPath).endsWith(".svg")
    ? svg(symbolPath).size(13).flex_none().text_color(color)
    : image(symbolPath).size(13).flex_none();
  return h_flex().id(id).h(24).px(iconOnly ? 6 : 8).gap(5).flex_none().items_center().rounded(6).text_size(11.5).font_medium().cursor_pointer()
    .bg(tint(color, "22")).border_1().border_dashed().border_color(tint(color, "77")).text_color(color)
    .hover((s) => s.bg(tint(color, "36")))
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .on_mouse_down("left", (e, cx) => { press = e; cx.stop_propagation(); })
    .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); onRightClick(e, cx); })
    .on_click((_e, cx) => onClick(cx, press))
    .child(glyph)
    .when(!iconOnly, (e) => e.child(label))
    .when(Boolean(external), (e) => e.child(extIcon));
}

/** The mode button at the left of the Panels softDock: Auto / Side / Modal / PowerDock. `glyph`: another icon. */
export function modeButton(t, id, label, dialogNow, onClick, { tooltip = "", iconOnly = false, glyph = null } = {}) {
  return h_flex().id(id).h(22).px(iconOnly ? 5 : 7).gap(4).flex_none().items_center().rounded(6).text_size(11).font_medium().cursor_pointer()
    .bg(dialogNow ? tint(t.accent, "2b") : tint(t.foreground, "0f"))
    .text_color(dialogNow ? t.accent : t.muted)
    .hover((s) => s.bg(dialogNow ? tint(t.accent, "40") : t.hover))
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(icon(glyph ?? (dialogNow ? "dialog" : "panel"))).size(12).flex_none().text_color(dialogNow ? t.accent : t.muted))
    .when(!iconOnly, (e) => e.child(label));
}

/** The Apps launcher button right of the Panels softDock. */
export function appsButton(t, id, label, onClick, { tooltip = "", iconOnly = false } = {}) {
  return h_flex().id(id).h(30).px(iconOnly ? 7 : 9).gap(5).flex_none().items_center().rounded(9).text_size(12).cursor_pointer()
    .bg(t.surface || tint(t.foreground, "0d")).border_1().border_color(tint(t.foreground, "14")).text_color(t.foreground)
    .hover((s) => s.bg(t.raised))
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(icon("apps")).size(14).flex_none().text_color(t.ansi5 || t.accent))
    .when(!iconOnly, (e) => e.child(label))
    .child(svg(icon("chevron-down")).size(10).flex_none().text_color(t.dim));
}

/** A rounded group that holds several buttons. */
export function buttonGroup(t, children) {
  return h_flex().h(32).flex_none().px(3).gap(2).items_center().rounded(10)
    .bg(tint(t.foreground, "0f")).border_1().border_color(t.border)
    .children(children);
}

/** A thin vertical line. Between the sections of the bar, or inside a group (`inner`: shorter). */
export function divider(t, inner = false) {
  return div().w(1).h(inner ? 14 : 20).mx(inner ? 2 : 0).flex_none().bg(tint(t.foreground, "26"));
}

/** A text button. `iconOnly` (with a `symbol`): no label (the tooltip has it). */
export function button(t, id, label, onClick, { primary = false, symbol, tooltip = "", iconOnly = false } = {}) {
  const bare = iconOnly && Boolean(symbol);
  const tip = tooltip || (bare ? label : "");
  return h_flex().id(id).h(32).px(bare ? 9 : 14).gap(7).flex_none().max_w(200).items_center().rounded(9).text_size(12).font_medium()
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .border_1().border_color(primary ? t.accent : t.border)
    .bg(primary ? tint(t.accent, "26") : tint(t.foreground, "0f"))
    .text_color(primary ? t.accent : t.muted)
    .cursor_pointer().hover((s) => s.bg(primary ? tint(t.accent, "40") : t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => onClick(cx))
    .when(Boolean(symbol), (e) => e.child(svg(icon(symbol)).size(14).flex_none()))
    .when(!bare, (e) => e.child(div().truncate().child(label)));
}

export { stop };
