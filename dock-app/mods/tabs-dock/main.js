import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, closeOverlay, theme, window, shared, setShared, layout, layouts, settings, props, appHome, readTextFile, watchFolder, nextCommand, notify, keys } from "herdr";
import * as fs from "fs/promises";
import * as api from "herdr";
import { atEvent, buildPlacementMenu, canMove, dispatchPowerDockAction, focusOrTogglePanel, movedContent, openInPowerDock, powerDockReady, panelKey, panelStatusLabel, renderPinMenu, shownPanel } from "./bar-bridge.js";
import { createPrimaryController } from "./primary-controller.js";

// The dock: the tab bar draws one button per entry of dock/panels.json, and adds
// the side panel of each entry to the layout by itself. A new button is one new
// entry in that file: no clone of the tab bar, no edit of the layout.
//
// Entry: { id, label, icon, mod, props?, opens?: "panel" | "tab", name?, group? }
//   opens "panel" (default): a block of the side panel, `mod` with `props`.
//   opens "tab": a tab per space with `mod` as its only pane (focus it, or make it).
//   opens "command": a button that runs a Herdr command: { run: "layout.switch", args: { name: "kanban" } }.
//     A layout.switch first saves the shown layout in shared("layout.previous"), so the
//     target layout can offer a button back (the Kanban layout does).
//   group: the entries with the same group share one button in the bar. A click on it opens a menu with the
//     full name of each entry. Changes is in the "git" group: { "id": "graph", ..., "group": "git" } joins it.
//
// The right end of the bar is the same as in the Kanban bar (mods/kanban), in the same place and
// size, so a layout switch does not move it: the panel group, the layout switch (this layout, then
// the layout.switch entries, the shown one lit) and the window buttons. Below LABELS_WIDE px the
// buttons show only their icons, and the names go to the tooltips.
//
// A panel button (side panel or tab entry) opens its panel in the side panel (a tab entry: in its tab) or in a
// dialog. The first button of the panel group sets where: Auto, Side panel, Dialog or PowerDock (the companion window). Auto opens a dialog when
// the window is narrower than PANEL_NARROW px. The setting and the open dialog are shared with the Kanban bar.
// The side panel has a title row too (props.part "panel-head"): the name of the shown panel and a button that opens
// it in a dialog. The bar adds this block to its layout by itself (see ensureHead).
// This mod has more parts: props.part "panel-title" (the title row of a panel dialog), props.part "group-menu"
// (the menu of a group button, a popup), props.part "gear-menu" (the menu of the gear button, a popup),
// props.part "buttons-menu" (the editor of the order and the visibility of the panel buttons, a popup), and
// props.part "tab-menu" (the right-click menu of a tab pill, a popup).

const LABELS_WIDE = 1280; // the same as in mods/kanban: from this bar width the buttons show their names
const BAR_RIGHT = 10; // padding after the window buttons, the same as in mods/kanban
const RIGHT_GAP = 6; // between the panel group, Apps, gear, the layout switch and the window buttons

// The density of the buttons, shared with the Kanban bar (the same key and the same button):
// "normal" shows the names, "compact" only the icons, "auto" (or absent) the names from LABELS_WIDE px.
const KEY_LANG = "herdr-mods.lang"; // the language of the whole kit, set in the mods-hub; absent: props.lang
const KEY_DENSITY = "kanban.density";
const DENSITIES = ["auto", "compact", "normal"];

// Where the panel buttons open their panel, shared with the Kanban bar (the same keys and values as in mods/kanban).
const KEY_PANEL_OPEN = "kanban.panelOpen"; // "auto" | "side" | "dialog" | "powerdock"; absent: auto
const KEY_AGENT_CARDS = "agent-cards.enabled"; // false: the sidebar shows Herdr's own agents list
const KEY_PANEL_DIALOG = "kanban.panelDialog"; // { id, panel }: the panel dialog that is open now; null: none
const PANEL_OPENS = ["auto", "side", "dialog", "powerdock"];
// The mods that the person turned off in the mods-hub: a list of mod folder names. The same key and the same rules
// as in mods/kanban. The bar shows no button of an entry whose mod is off, hides the blocks of an off mod in its
// layout, and shows Herdr's own mod in a block of an off replacement mod (ORIGINALS). It undoes only what it did.
const KEY_OFF = "herdr-mods.disabled";
const KEY_TOKENHOUND_STATUS = "tokenhound.showStatus"; // false: hide the tokenhound status bar block
const ORIGINALS = { "space-deck": "spaces", "files-md": "files", "git-client": "changes" };
const offMods = () => { const v = shared(KEY_OFF); return new Set(Array.isArray(v) ? v.filter(n => typeof n === "string") : []); };
// The mod of a panels.json entry: its `mod`, the mod of a "<mod>.<command>" or of a mod.open command.
const entryMod = (e) => e.mod ?? (e.run === "mod.open" ? e.args?.name : String(e.run ?? "").includes(".") ? String(e.run).split(".")[0] : null);

// Buttons that a mod hides for now: shared "dock.hiddenEntries" is { "<mod>": [ <panels.json id> ] }. Quick Actions
// hides the button of a pinned action whose filter leaves out the focused terminal. A key still runs the entry.
const hiddenEntries = () => {
  const v = shared("dock.hiddenEntries");
  return new Set(v && typeof v === "object" && !Array.isArray(v) ? Object.values(v).flat().filter((x) => typeof x === "string") : []);
};
const PANEL_NARROW = 1600; // px of window: below it, Auto opens a dialog
const DIALOG_TITLE = 36; // px: the title row of a panel dialog
const PANEL_HEAD = 28; // px: the title row of the side panel (the block "panel-head")
// The dialogs opened since the app started. shared() is saved to disk, so after a restart KEY_PANEL_DIALOG can
// name a dialog that is gone: the bar trusts it only when its id is here. The same registry as in mods/kanban.
const liveDialogs = () => (globalThis.__kanbanPanelDialogs ??= new Set());

// The groups of panel buttons. A group that is not here uses its id as its name and the icon of its first entry.
const GROUPS = { git: { label: "Git", icon: "mods/tabs-dock/git.svg" }, "quick-actions": { label: "Actions", title: "Quick Actions", icon: "mods/quick-actions/actions.svg" } };
const GIT_TABS = { changes: "git-changes", repos: "git-dashboard", prs: "git-pull-requests" };
const isGitEntry = (e) => e.opens === "panel" && e.group === "git" && (e.id === "repos" || e.id === "prs");
const isGitStack = (node) => node?.type === "stack" && node.children?.some((child) => child.id === GIT_TABS.changes);
const MENU_W = 220, APPS_W = 340, MENU_PAD = 5, MENU_HEAD = 24, MENU_ROW = 32, QA_ROW = 28, MENU_SEP = 9; // px: popup menu dimensions
const EDIT_W = 290, EDIT_FOOT = 38; // px: the editor of the bar buttons (its width and its Reset row)
const POPUP_MAX_H = 560; // px: max popup height before scrolling

// The pinned panel buttons on the bar, shared with the Kanban bar (the same key and rules):
// { pinned: [button id] }. Absent (or legacy { order, hidden } without `pinned`): DEFAULT_PINNED.
// A button id is the id of a panel ("files"), or "group-<group>" for a group button ("group-git").
const KEY_BUTTONS = "kanban.barButtons";
const DEFAULT_PINNED = ["files", "group-git"];
// A group of 1 command is a plain button with the id of its group.
const buttonId = (it) => (it.members || (it.group && it.opens === "command") ? `group-${it.group}` : it.id === "changes" ? "group-git" : it.id);
function barButtons() {
  const v = shared(KEY_BUTTONS);
  if (Array.isArray(v?.pinned)) {
    const seen = new Set();
    return { pinned: v.pinned.filter((s) => typeof s === "string" && !seen.has(s) && seen.add(s)), custom: true };
  }
  return { pinned: [...DEFAULT_PINNED], custom: false };
}
function savePinned(list) {
  const seen = new Set();
  setShared(KEY_BUTTONS, { pinned: list.filter((s) => typeof s === "string" && !seen.has(s) && seen.add(s)) });
}
function pinPanel(id) {
  const { pinned } = barButtons();
  if (!pinned.includes(id)) savePinned([...pinned, id]);
}
function unpinPanel(id) {
  const { pinned } = barButtons();
  savePinned(pinned.filter((x) => x !== id));
}
function togglePin(id) {
  const { pinned } = barButtons();
  if (pinned.includes(id)) unpinPanel(id);
  else pinPanel(id);
}

function prettyKeys(chord) {
  if (!chord) return "";
  const mac = window()?.platform === "macos";
  const names = mac
    ? { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘", fn: "fn" }
    : { ctrl: "Ctrl", alt: "Alt", shift: "Shift", cmd: "Super", fn: "Fn" };
  const alias = { secondary: mac ? "cmd" : "ctrl", super: "cmd", win: "cmd", platform: "cmd", control: "ctrl" };
  return chord.trim().split(/\s+/).map((stroke) => {
    const parts = stroke.split("-");
    let key = parts.pop();
    if (key === "") {
      key = "-";
      parts.pop();
    }
    const held = new Set(parts.map((m) => alias[m.toLowerCase()] ?? m.toLowerCase()));
    const label = key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1);
    return [...Object.keys(names).filter((m) => held.has(m)).map((m) => names[m]), label].join(mac ? "" : "+");
  }).join(" ");
}

function shortcutFor(item, prefix) {
  const id = item.entryId ?? item.id;
  const actions = [];
  if (id) actions.push(`${prefix}${id}`);
  if (item.id === "changes" || item.pinId === "group-git") actions.push("tabs-dock.group-git");
  if (item.run === "mod.open" && item.args?.name) {
    actions.push(`mod.open:${item.args.name}`, `${item.args.name}.open`);
  } else if (item.run) {
    actions.push(item.run);
  }
  if (item.mod) actions.push(`mod.open:${item.mod}`, `${item.mod}.open`);

  const all = keys();
  const layoutSec = `layout:${shared("layout")}`;
  const mac = window()?.platform === "macos";
  const hasCmd = (ch) => ch.toLowerCase().split(/\s+/).some((s) => s.split("-").slice(0, -1).includes("cmd"));
  const pick = (list) => {
    if (!list.length) return null;
    if (mac) return list.find((k) => hasCmd(k.keys)) ?? list[0];
    return list.find((k) => !hasCmd(k.keys)) ?? null;
  };
  for (const act of actions) {
    const secHit = pick(all.filter((k) => k.section === layoutSec && k.action === act));
    if (secHit) return prettyKeys(secHit.keys);
    const globHit = pick(all.filter((k) => k.section === "global" && k.action === act));
    if (globHit) return prettyKeys(globHit.keys);
  }
  return null;
}

const STR = {
  en: { gearTip: "Settings", gearTitle: "Settings", gearHerdr: "Herdr settings", gearMods: "PowerMods", gearDensity: "Density",
    newTab: "New tab", panelTip: "Show or hide {name}", switchTip: "Switch to the {name} layout", layoutHere: "Shown now: the {name} layout",
    density_auto: "Auto", density_compact: "Compact", density_normal: "Normal",
    densityNow: "{mode} (compact now)", densityNowNormal: "{mode} (normal now)",
    densityTip: "Density: {mode}. Click to switch to {next}.",
    opens_auto: "Auto", opens_side: "Side panel", opens_dialog: "Dialog", opens_powerdock: "PowerDock",
    mode_auto: "Auto", mode_side: "Side", mode_dialog: "Modal", mode_powerdock: "PowerDock",
    opensNowDialog: "{mode} (modal now)", opensNowSide: "{mode} (side panel now)",
    opensTip: "Panels open in: {mode}. Click to switch to {next}.",
    appsLabel: "Apps", appsTip: "Apps & tools",
    secPanels: "Panels (Side / Modal)", secViews: "Views", secTools: "Tools & Quick Actions",
    tagOpen: "Open", tagPanel: "Panel", tagTab: "Tab", tagModal: "Modal", tagRun: "Run",
    pinToBar: "Pin to bar", unpinFromBar: "Unpin from bar",
    pinnedSection: "Pinned in bar", unpinnedSection: "In Apps menu", noPinned: "No panels pinned",
    dynamicTip: "{name} (open — click to close, right-click to pin)",
    toSide: "Open in the side panel", toTab: "Open in a tab", toDialog: "Open in a dialog", toDock: "Move to PowerDock", closeDialog: "Close",
    gearButtons: "Bar buttons", buttonsTitle: "Bar buttons (top of the list = left)", moveUp: "Move up", moveDown: "Move down",
    resetButtons: "Reset", tabRename: "Rename", tabClose: "Close" },
  pt: { gearTip: "Configurações", gearTitle: "Configurações", gearHerdr: "Configurações do Herdr", gearMods: "PowerMods", gearDensity: "Densidade",
    newTab: "Nova aba", panelTip: "Mostrar ou ocultar {name}", switchTip: "Trocar para o layout {name}", layoutHere: "Layout atual: {name}",
    density_auto: "Auto", density_compact: "Compacta", density_normal: "Normal",
    densityNow: "{mode} (compacta agora)", densityNowNormal: "{mode} (normal agora)",
    densityTip: "Densidade: {mode}. Clique para mudar para {next}.",
    opens_auto: "Auto", opens_side: "Painel lateral", opens_dialog: "Modal", opens_powerdock: "PowerDock",
    mode_auto: "Auto", mode_side: "Lateral", mode_dialog: "Modal", mode_powerdock: "PowerDock",
    opensNowDialog: "{mode} (modal agora)", opensNowSide: "{mode} (painel lateral agora)",
    opensTip: "Os painéis abrem em: {mode}. Clique para mudar para {next}.",
    appsLabel: "Apps", appsTip: "Apps e ferramentas",
    secPanels: "Painéis (Lateral / Modal)", secViews: "Visualizações", secTools: "Ferramentas e Ações",
    tagOpen: "Aberto", tagPanel: "Painel", tagTab: "Aba", tagModal: "Modal", tagRun: "Executar",
    pinToBar: "Fixar na barra", unpinFromBar: "Desafixar da barra",
    pinnedSection: "Fixados na barra", unpinnedSection: "No menu Apps", noPinned: "Nenhum painel fixado",
    dynamicTip: "{name} (aberto — clique para fechar, clique direito para fixar)",
    toSide: "Abrir no painel lateral", toTab: "Abrir numa aba", toDialog: "Abrir num diálogo", toDock: "Mover para o PowerDock", closeDialog: "Fechar",
    gearButtons: "Botões da barra", buttonsTitle: "Botões da barra (topo da lista = esquerda)", moveUp: "Mover para cima",
    moveDown: "Mover para baixo", resetButtons: "Restaurar",
    tabRename: "Renomear", tabClose: "Fechar" },
};

// A translucent version of a theme color. Non-hex colors pass through. (The same as in mods/kanban/ui.js.)
const tint = (color, alpha = "24") => (/^#[0-9a-f]{6}$/i.test(color || "") ? color + alpha : color);
// The machine of a space on another computer: a server icon and the name, in a hue that no agent
// status uses. (The same as machineChip in mods/kanban/ui.js.)
const machineChip = (t, machine) => {
  const color = t.ansi5 || t.accent;
  return h_flex().id("tab-machine").h(26).px(8).gap(5).flex_none().max_w(160).items_center().rounded(7).text_size(12)
    .bg(tint(color, "26")).border(1).border_color(tint(color, "66")).text_color(color)
    .tooltip(`This space runs on ${machine}`)
    .child(svg("mods/workspace-chrome/server.svg").size(12).flex_none())
    .child(div().truncate().child(machine));
};
// The name of a layout file as a button label: "main-dock" -> "Main dock".
const layoutLabel = (name) => { const s = String(name).replace(/[-_]+/g, " "); return s.charAt(0).toUpperCase() + s.slice(1); };

// A soft surface container that holds dock controls (Panels dock, Layout switch). The same as softDock in mods/kanban/ui.js.
const softDock = (t, children) => h_flex().h(30).flex_none().px(3).gap(2).items_center().rounded(9)
  .bg(t.surface || tint(t.foreground, "0d")).border_1().border_color(tint(t.foreground, "14")).children(children);

// A button inside a softDock: elevated raised surface when active. The same as dockButton in mods/kanban/ui.js.
function dockButton(t, id, symbolPath, label, on, onClick, { tooltip = "", iconOnly = false, menu = false, onRightClick = null, external = null } = {}) {
  const tip = tooltip || (iconOnly ? label : "");
  let press;
  const moving = external === "moving-to-companion" || external === "moving-to-primary";
  const extColor = external === "uncertain" ? (t.blocked || t.ansi3 || t.accent) : t.accent;
  const extGlyph = svg("mods/tabs-dock/open.svg").size(10).flex_none().text_color(extColor);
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
    .when(menu, (e) => e.gap(iconOnly ? 2 : 4).child(svg("mods/tabs-dock/chevron-down.svg").size(10).flex_none().text_color(on ? t.accent : external ? extColor : t.dim)));
}

// Temporary dashed chip for an open unpinned panel inside the Panels softDock. The same as dynamicChip in mods/kanban/ui.js.
function dynamicChip(t, id, symbolPath, label, onClick, onRightClick, { tooltip = "", iconOnly = false, external = null } = {}) {
  const color = t.done || t.accent;
  const moving = external === "moving-to-companion" || external === "moving-to-primary";
  const extColor = external === "uncertain" ? (t.blocked || t.ansi3 || t.accent) : t.accent;
  const extGlyph = svg("mods/tabs-dock/open.svg").size(10).flex_none().text_color(extColor);
  const extIcon = moving ? extGlyph.loop("opacity", { from: 0.35, to: 1, period: 900 }) : extGlyph;
  let press;
  const glyph = String(symbolPath).endsWith(".svg")
    ? svg(symbolPath).size(13).flex_none().text_color(color)
    : image(symbolPath).size(13).flex_none();
  return h_flex().id(id).h(24).px(iconOnly ? 6 : 8).gap(5).flex_none().items_center().rounded(6).text_size(11.5).cursor_pointer()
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

// The mode button at the left of the Panels softDock: Auto / Side / Modal. The same as modeButton in mods/kanban/ui.js.
function modeButton(t, id, label, dialogNow, onClick, { tooltip = "", iconOnly = false, glyph = null } = {}) {
  return h_flex().id(id).h(22).px(iconOnly ? 5 : 7).gap(4).flex_none().items_center().rounded(6).text_size(11).cursor_pointer()
    .bg(dialogNow ? tint(t.accent, "2b") : tint(t.foreground, "0f"))
    .text_color(dialogNow ? t.accent : t.muted)
    .hover((s) => s.bg(dialogNow ? tint(t.accent, "40") : t.hover))
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(`mods/tabs-dock/${glyph ?? (dialogNow ? "dialog" : "panel")}.svg`).size(12).flex_none().text_color(dialogNow ? t.accent : t.muted))
    .when(!iconOnly, (e) => e.child(label));
}

// The Apps launcher button right of the Panels softDock. The same as appsButton in mods/kanban/ui.js.
function appsButton(t, id, label, onClick, { tooltip = "", iconOnly = false } = {}) {
  return h_flex().id(id).h(30).px(iconOnly ? 7 : 9).gap(5).flex_none().items_center().rounded(9).text_size(12).cursor_pointer()
    .bg(t.surface || tint(t.foreground, "0d")).border_1().border_color(tint(t.foreground, "14")).text_color(t.foreground)
    .hover((s) => s.bg(t.raised))
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg("mods/tabs-dock/apps.svg").size(14).flex_none().text_color(t.ansi5 || t.accent))
    .when(!iconOnly, (e) => e.child(label))
    .child(svg("mods/tabs-dock/chevron-down.svg").size(10).flex_none().text_color(t.dim));
}

// An icon of a panel: `.svg` is tinted with `color`, anything else is a picture.
const panelGlyph = (path, size, color) => String(path).endsWith(".svg") ? svg(path).size(size).flex_none().text_color(color) : image(path).size(size).flex_none();

// The panel buttons in the order of the bar, with the entries of a group put together: an item stays as it is,
// and the first entry of a group becomes { group, members: [entry, ...] } in its place.
function foldGroups(items) {
  const out = [], seen = new Map();
  for (const it of items) {
    if (!it.group) { out.push(it); continue; }
    let g = seen.get(it.group);
    if (!g) { g = { group: it.group, members: [] }; seen.set(it.group, g); out.push(g); }
    g.members.push(it);
  }
  return out;
}

// A thin vertical line inside a group. The same as divider(t, true) in mods/kanban/ui.js.
const innerDivider = (t) => div().w(1).h(14).mx(2).flex_none().bg(tint(t.foreground, "26"));

// A square button that holds an icon of this mod. The same as iconButton in mods/kanban/ui.js.
function iconButton(t, id, name, onClick, { active = false, tooltip = "", size = 26, glyph = 14 } = {}) {
  return div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(8)
    .when(Boolean(tooltip), (e) => e.tooltip(tooltip))
    .when(active, (e) => e.bg(tint(t.accent, "26")))
    .cursor_pointer().hover((s) => s.bg(active ? tint(t.accent, "40") : t.hover))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(`mods/tabs-dock/${name}.svg`).size(glyph).text_color(active ? t.accent : t.muted));
}

const BUILTIN = [
  { id: "files", label: "Files", icon: "mods/tabs-dock/files.svg" },
  { id: "changes", label: "Git", icon: "mods/tabs-dock/git.svg" },
];
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Same as Herdr's tabs mod (0.1.16): drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();

// The name of a tab, as in Herdr's tabs mod (0.1.16): a tab that Herdr named (unnamed, or after
// its program) follows the live title of its agent session; a name that the person gave stays.
function tabLabel(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// A value of localStorage as JSON, or `fallback` when it is missing or damaged (a damaged value
// must not make the bar disappear).
function stored(key, fallback, ok) {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    return value !== null && ok(value) ? value : fallback;
  } catch { return fallback; }
}
const isMap = v => typeof v === "object" && !Array.isArray(v);

// The node that has the node `id` as a direct child, or null.
function parentOf(node, id) {
  for (const child of node?.children ?? []) {
    if (child?.id === id) return node;
    const found = parentOf(child, id);
    if (found) return found;
  }
  return null;
}

function ids(node, out = new Set()) {
  if (node?.id) out.add(node.id);
  for (const child of node?.children ?? []) ids(child, out);
  return out;
}

// One tab per space for this mod: focus it if it exists, otherwise create it.
function showTab(mod, name) {
  const active = spaces().find(p => p.active);
  const tabIds = new Set(active?.tabs.map(tab => tab.id) ?? []);
  const open = panes().find(pane => pane.mod === mod && tabIds.has(pane.tab));
  if (open) {
    const zoomed = panes().find(pane => pane.tab === open.tab && pane.zoomed);
    if (zoomed && zoomed.pane !== open.pane) run("pane.zoom", { pane: zoomed.pane });
    return run("pane.focus", { pane: open.pane });
  }
  return run("tab.new", { name, mod });
}

export default class Tabs extends View {
  init(given, cx) {
    // Read props once: props() in a later callback can answer for another copy.
    const p = (given && Object.keys(given).length ? given : props()) || {};
    this.props = p;
    this.part = ["panel-title", "git-tabs", "panel-head", "group-menu", "gear-menu", "buttons-menu", "apps-menu", "pin-menu", "tab-menu"].includes(p.part) ? p.part : "bar";
    if (this.part === "pin-menu") {
      this.cursor = 0;
      this.handle = cx.focus_handle();
      this.handle.focus();
    }
    if (this.part === "bar" && !api.checking()) {
      this.pd = createPrimaryController({ api, name: "tabs-dock", mods: () => window()?.platform === "windows" ? this.pdMods : null, mkdir: fs.mkdir,
        entries: () => this.liveEntries() });
    }
    if (this.part === "panel-head") {
      // The names and the icons of the panels, from dock/panels.json. A save of the file shows at once.
      this.info = new Map(BUILTIN.map(b => [b.id, b]));
      cx.spawn(async (cx) => {
        for (;;) {
          try {
            const list = JSON.parse(await readTextFile(`${appHome()}/dock/panels.json`) ?? "{}")?.panels;
            this.info = new Map([...BUILTIN, ...(Array.isArray(list) ? list : [])].filter(e => e?.id).map(e => [e.id, e]));
          } catch {}
          cx.notify();
          try { await watchFolder(`${appHome()}/dock`); } catch { return; }
        }
      });
      return;
    }
    if (this.part !== "bar") {
      this.overlay = p.overlay ?? props()?.overlay;
      if (this.part === "panel-title") {
        // The title row takes the keyboard when the dialog opens. Else the terminal behind the dialog
        // keeps it and gets Esc. The panel in the dialog can take the keyboard later (a filter field
        // after 40 ms), so this runs at once and once more after 10 ms.
        this.handle = cx.focus_handle();
        this.handle.focus();
        cx.timer.after(10, () => this.handle.focus());
      }
      return;
    }
    this.barW = undefined; // the width of the bar, from on_size_change
    this.pressed = null;
    this.panels = stored("panels", {}, isMap);
    this.entries = [];
    this.injected = new Set(stored("injected", [], Array.isArray));
    // The blocks that this bar hid or swapped for an off mod: { "<layout>|<block id>": "<mod>" }.
    this.kitOff = stored("kitOff", {}, isMap);
    this.scroll = ScrollHandle.new(); // the row of tab pills: it scrolls to the active tab
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 }; // the wheel gesture (see wheel())
    this.version = 0;
    this.lastTry = null;
    this.groups = new Map(); // group id -> its entries, from the last render: the menu of a group button lists them
    this.hasNamer = false;
    const checkNamer = (cx) => cx.spawn(async (cx) => {
      let has = false;
      try { has = Boolean(await readTextFile(`${appHome()}/mods/tab-namer/mod.json`)); } catch {}
      if (has !== this.hasNamer) { this.hasNamer = has; cx.notify(); }
    });
    checkNamer(cx);
    cx.timer.every(60000, (cx) => { if (window()?.visible !== false) checkNamer(cx); });
    const dir = `${appHome()}/dock`;
    cx.spawn(async (cx) => {
      try { await fs.mkdir(dir, { recursive: true }); } catch {}
      await this.load(cx);
      // The file is the whole interface: a save shows up in the bar at once.
      for (;;) {
        try { await watchFolder(dir); } catch { return; }
        await this.load(cx);
      }
    });
    // Keys open a panel as its button does: "ctrl-alt-g": "tabs-dock.graph" in keys.json. "tabs-dock.group-git"
    // opens the menu of the Git button. "tabs-dock.agent-cards" turns the agent cards on or off.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (this.pd?.handle(c, cx)) continue;
        if (String(c).startsWith("pd-menu:")) {
          const id = c.split(":")[1];
          this.openPinMenu({ id }, barButtons().pinned.includes(id));
          continue;
        }
        if (c === "agent-cards") setShared(KEY_AGENT_CARDS, shared(KEY_AGENT_CARDS) === false);
        else this.toggle(c);
        cx.notify();
      }
    });
  }

  // Reads dock/panels.json. A missing file is an empty list. A broken file keeps the last good list.
  async load(cx) {
    let problem = null;
    try {
      const text = await readTextFile(`${appHome()}/dock/panels.json`);
      if (text !== null) {
        const mods = new Set(await fs.readdir(`${appHome()}/mods`));
        this.pdMods = mods;
        const list = JSON.parse(text)?.panels;
        if (!Array.isArray(list)) throw new Error('expected {"panels": [...]}');
        const seen = new Set(), entries = [];
        for (const raw of list) {
          const command = raw?.opens === "command";
          const why = !raw || typeof raw !== "object" ? "not an object"
            : !ID.test(String(raw.id)) ? `bad id "${raw.id}" (use a-z, 0-9, -)`
            : seen.has(raw.id) ? `id "${raw.id}" twice`
            : typeof raw.label !== "string" || !raw.label ? `"${raw.id}" has no label`
            : typeof raw.icon !== "string" || !raw.icon ? `"${raw.id}" has no icon`
            : command && (typeof raw.run !== "string" || !raw.run) ? `"${raw.id}" has no run`
            : !command && (typeof raw.mod !== "string" || !mods.has(raw.mod)) ? `"${raw.id}": mod "${raw.mod}" is not in mods/`
            : raw.group !== undefined && !ID.test(String(raw.group)) ? `"${raw.id}": bad group "${raw.group}" (use a-z, 0-9, -)`
            : null;
          if (why) { problem = problem ?? why; continue; }
          seen.add(raw.id);
          entries.push({ id: raw.id, label: raw.label, icon: raw.icon, mod: raw.mod, props: raw.props, group: raw.group,
            section: typeof raw.section === "string" ? raw.section : undefined,
            run: command ? raw.run : undefined, args: command && raw.args && typeof raw.args === "object" ? raw.args : {},
            opens: command ? "command" : raw.opens === "tab" ? "tab" : "panel", name: typeof raw.name === "string" ? raw.name : raw.label });
        }
        this.entries = entries;
      } else this.entries = [];
    } catch (e) {
      problem = `panels.json: ${e?.message ?? e}`;
    }
    this.version++;
    if (problem && problem !== this.problem) notify({ title: "Dock: panels.json", body: problem, level: "error", timeout: 6000 });
    this.problem = problem;
    cx.notify();
  }

  /** The language: the kit setting `herdr-mods.lang` when it is set, else the `lang` prop, else English. */
  get lang() {
    const kit = shared(KEY_LANG);
    return STR[kit] ? kit : STR[this.props?.lang] ? this.props.lang : "en";
  }

  s(key, vars = {}) {
    return (STR[this.lang][key] ?? key).replace(/\{(\w+)\}/g, (_m, k) => String(vars[k] ?? ""));
  }

  // A command button. Switching layout records where the person came from.
  runEntry(entry) {
    if (entry.run === "layout.switch") {
      if (entry.args?.name === shared("layout")) return;
      setShared("layout.previous", shared("layout"));
    }
    run(entry.run, entry.args ?? {});
  }

  // The layouts of the switch: the shown layout, then the layout.switch entries in the file's order.
  // The Kanban bar draws the same list (there, the first item is the layout to go back to).
  layoutItems() {
    const names = layouts(), here = shared("layout"), items = [];
    const add = (name, label, symbol, entry) => {
      if (typeof name === "string" && names.includes(name) && !items.some(i => i.name === name)) items.push({ name, label, symbol, entry });
    };
    add(here, layoutLabel(here), "mods/tabs-dock/layout-main.svg", { id: "layout-here", run: "layout.switch", args: { name: here } });
    for (const e of this.liveEntries()) if (e.opens === "command" && e.run === "layout.switch") add(e.args?.name, e.label, e.icon, e);
    return items;
  }

  toggle(id) {
    // "tabs-dock.density" steps the density, as the density button does.
    if (id === "density") {
      const d = DENSITIES.includes(shared(KEY_DENSITY)) ? shared(KEY_DENSITY) : "auto";
      return setShared(KEY_DENSITY, DENSITIES[(DENSITIES.indexOf(d) + 1) % DENSITIES.length]);
    }
    // "tabs-dock.panel-open" steps where the panels open, as the first button of the panel group does.
    if (id === "panel-open") return this.stepPanelOpen();
    // "tabs-dock.apps" opens the Apps & Tools launcher popover.
    if (id === "apps") return this.openApps();
    // "tabs-dock.group-<id>" opens the menu of a group button, as a click on it does.
    if (String(id).startsWith("group-")) return this.openGroup(String(id).slice(6));
    // "tabs-dock.gear" does what the gear button does.
    if (id === "gear") return this.openGear();
    // "tabs-dock.buttons" opens the editor of the bar buttons, as the row of the gear menu does.
    if (id === "buttons") return this.openButtons();
    // "tabs-dock.dialog-<id>" moves the panel <id> from the side panel to a dialog, as the button of its title row does.
    if (String(id).startsWith("dialog-")) return this.panelToDialog(String(id).slice(7));
    const live = this.liveEntries();
    // A key of a panel whose mod is off does nothing.
    if (live.length < this.entries.length && this.entries.some(e => e.id === id) && !live.some(e => e.id === id)) return;
    const gitTab = id === "git-changes" ? GIT_TABS.changes
      : live.some((e) => e.id === id && isGitEntry(e)) ? GIT_TABS[id] : null;
    const moving = gitTab === GIT_TABS.changes ? "changes" : id;
    if (this.pd && focusOrTogglePanel(api, moving)) return;
    if (this.panelOpen() === "powerdock" && openInPowerDock(api, moving, this.pdOptions())) return;
    if (gitTab) id = "changes";
    const command = live.find(e => e.id === id && e.opens === "command");
    if (command) return this.runEntry(command);
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    const node = panel ? (body?.children ?? []).find(c => c.id === id && !c.hidden) : null;
    const tab = node ? null : live.find(e => e.id === id && e.opens === "tab");
    if (!node && !tab) return;
    // A click on any panel or view closes the open dialog first; a second click on the open dialog's panel closes it.
    const open = shared(KEY_PANEL_DIALOG);
    if (open?.id) {
      closeOverlay(open.id);
      setShared(KEY_PANEL_DIALOG, null);
      if (!gitTab && !tab && open.panel === id && liveDialogs().has(open.id)) return;
    }
    // Views (opens: "tab") always open in their tab, independent of the panel Side/Modal mode.
    if (tab) return showTab(tab.mod, tab.name);
    // A panel that shows in the side panel now (also one moved there from a dialog) closes, in every mode.
    if (!gitTab && node && !panel.hidden && body.active === id) return run("layout.hide", { id: "panel" });
    if (this.dialogNow()) return this.openDialog(id, node, null, gitTab);
    if (gitTab && isGitStack(node)) run("layout.select", { stack: "changes", child: gitTab });
    run("layout.select", { stack: "panel-body", child: id });
    run("layout.show", { id: "panel" });
  }

  panelOpen() {
    const v = shared(KEY_PANEL_OPEN);
    return this.panelOpens().includes(v) ? v : "auto";
  }

  // "PowerDock" is a choice only on Windows, with the power-dock mod installed and on. Else a saved "powerdock" is Auto.
  panelOpens() {
    const ready = this.pd && window()?.platform === "windows" && powerDockReady(this.pdMods, shared(KEY_OFF));
    return ready ? PANEL_OPENS : PANEL_OPENS.filter((v) => v !== "powerdock");
  }

  pdOptions() {
    return { root: layout(), disabled: shared(KEY_OFF), mods: this.pdMods, routing: shared("power-dock.routing"), entries: this.liveEntries() };
  }

  /** The state and the actions of a panel for the menus: the menus are other copies, with no list of entries. */
  pdInfo(id) {
    const panel = this.panelOpens().includes("powerdock") ? shared("power-dock.routing")?.panels?.[panelKey(id)] : null;
    return { pdState: panel?.state && panel.state !== "local" ? panel.state : null, pdStatus: panelStatusLabel(panel), actions: this.placements(id) };
  }

  stepPanelOpen() {
    const list = this.panelOpens();
    setShared(KEY_PANEL_OPEN, list[(list.indexOf(this.panelOpen()) + 1) % list.length]);
  }

  // True when a panel button opens a dialog now: always in Dialog; in Auto, when the window is narrower than
  // PANEL_NARROW px. The window is this bar and the sidebar beside it (the Kanban bar is the whole window wide).
  dialogNow() {
    const v = this.panelOpen();
    if (v === "side" || v === "dialog") return v === "dialog"; // a panel that PowerDock cannot show opens as in Auto
    if (typeof this.barW !== "number") return false;
    const sidebar = find(layout(), "sidebar");
    return this.barW + (sidebar && !sidebar.hidden ? sidebar.size?.px ?? 0 : 0) < PANEL_NARROW;
  }

  // Opens the panel `id` in a dialog: a title row (this mod, part "panel-title") over `content`, the same mod and
  // props as in the side panel (or in the tab, for a `tab` entry). The same as openDialog in mods/kanban.
  openDialog(id, node, tab = null, gitTab = null) {
    if (!node) return;
    // The native stack header sends layout.select to the main layout. Compose the
    // dialog with its own tab bar and mount only the selected mod.
    const git = isGitStack(node) ? { ...node, active: gitTab ?? GIT_TABS.changes } : null;
    const rawContent = git ? (git.children.find((child) => child.id === git.active) ?? git.children[0]).content : node.content;
    const isGit = id === "changes" || rawContent?.mod === "git-client";
    if (this.pd && (!git || git.active === GIT_TABS.changes) && focusOrTogglePanel(api, id)) return;
    const content = { ...rawContent, props: { ...(rawContent.props ?? {}), modal: true } };
    const entry = [...BUILTIN, ...(this.entries ?? [])].find(e => e.id === id);
    const title = { part: "panel-title", panel: id, label: entry?.label ?? id, icon: entry?.icon ?? "", lang: this.lang,
      ...(tab ? { tab: { mod: tab.mod, name: tab.name } } : {}), ...(git ? { git } : {}) };
    const overlay = openOverlay({
      kind: "dialog", width: isGit ? 0.9 : 0.82, height: isGit ? 0.9 : 0.85,
      layout: { type: "column", children: [
        { id: "panel-dialog-title", type: "block", size: { px: DIALOG_TITLE }, content: { mod: "tabs-dock", props: title } },
        ...(git ? [{
          id: "panel-dialog-tabs", type: "block", size: { px: 32 },
          content: { mod: "tabs-dock", props: { ...title, part: "git-tabs" } },
        }] : []),
        { id: `panel-dialog-${id}`, type: "block", content },
      ] },
    });
    liveDialogs().add(overlay);
    setShared(KEY_PANEL_DIALOG, { id: overlay, panel: id, ...(git ? { active: git.active, mods: git.children.map((child) => child.content.mod) } : {}) });
  }

  // Moves the panel `id` from the side panel to a dialog: hides the side panel and opens the dialog.
  panelToDialog(id) {
    const root = layout(), panel = find(root, "panel") ?? find(root, "panel-body"), body = find(root, "panel-body");
    const entry = this.liveEntries().find(e => e.id === id), tab = entry?.opens === "tab" ? entry : null;
    // A return from PowerDock also asks for a tab of the Git panel, or for a view (a tab entry).
    const gitTab = entry && isGitEntry(entry) ? GIT_TABS[id] ?? null : null;
    const node = tab ? { content: { mod: tab.mod, ...(tab.props ? { props: tab.props } : {}) } }
      : (body?.children ?? []).find(c => c.id === (gitTab ? "changes" : id) && !c.hidden);
    if (!node || (!entry && !BUILTIN.some(b => b.id === id))) return;
    const open = shared(KEY_PANEL_DIALOG);
    if (open?.id) { closeOverlay(open.id); setShared(KEY_PANEL_DIALOG, null); }
    if (panel && !panel.hidden && body.active === node.id) run("layout.hide", { id: panel.id });
    this.openDialog(node.id ?? id, node, tab, gitTab);
  }

  // The button of a title row that moves the shown panel to PowerDock, or null when it cannot move there.
  toDockButton(t, id, child, size, glyph) {
    const panelId = shownPanel(id, child);
    return canMove(api, panelId) ? iconButton(t, "to-dock", "power-dock",
      () => dispatchPowerDockAction(api, { panelId, action: "move-tab" }), { tooltip: this.s("toDock"), size, glyph }) : null;
  }

  // The title row of the side panel: the icon and the name of the shown panel, and a button that opens it in a
  // dialog. The same as panelHead in mods/kanban.
  panelHead(t) {
    const body = find(layout(), "panel-body"), id = body?.active, entry = this.info.get(id);
    const dock = this.toDockButton(t, id, body?.children?.find((c) => c.id === id)?.active, 22, 13);
    const path = String(entry?.icon || "");
    const glyph = !path ? div().size(13) : path.endsWith(".svg") ? svg(path).size(13).text_color(t.accent) : image(path).size(13);
    return h_flex().id("panel-head").size_full().pl(12).pr(4).gap(7).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .child(glyph.flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_bold().text_color(t.foreground).child(String(entry?.label ?? id ?? "")))
      .when(Boolean(dock), (e) => e.child(dock))
      .when(Boolean(id), (e) => e.child(iconButton(t, "head-dialog", "dialog", () => run(`tabs-dock.dialog-${id}`), { tooltip: this.s("toDialog"), size: 22, glyph: 13 })));
  }

  // The panel that shows in a dialog now, or null.
  dialogPanel() {
    const open = shared(KEY_PANEL_DIALOG);
    return open?.id && liveDialogs().has(open.id) ? open.panel : null;
  }

  // The title row of a panel dialog: the icon and name of the panel, a button that moves it to the side panel
  // (to its tab, for a tab entry) and a close button. The same as panelTitle in mods/kanban.
  panelTitle(t) {
    const p = this.props;
    const path = String(p.icon || "");
    const glyph = !path ? div().size(14) : path.endsWith(".svg") ? svg(path).size(14).text_color(t.accent) : image(path).size(14);
    const move = p.tab
      ? iconButton(t, "dlg-tab", "open", () => this.dialogToSide(), { tooltip: this.s("toTab") })
      : iconButton(t, "dlg-side", "panel", () => this.dialogToSide(), { tooltip: this.s("toSide") });
    const dock = this.toDockButton(t, p.panel, p.git?.active, 26, 14);
    return h_flex().id("dlg-title").size_full().pl(14).pr(8).gap(8).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.closeDialog(); } })
      .child(glyph.flex_none())
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_bold().text_color(t.foreground).child(String(p.label ?? "")))
      .when(Boolean(dock), (e) => e.child(dock))
      .child(move)
      .child(iconButton(t, "dlg-close", "close", () => this.closeDialog(), { tooltip: this.s("closeDialog"), glyph: 13 }));
  }

  gitTabs(t) {
    const { git, panel } = this.props;
    return h_flex().size_full().items_center().gap(2).px(6).bg(t.chrome).border_b(1).border_color(t.border)
      .children(git.children.map((tab) => div().id(tab.id).h_full().px(10).flex().items_center().text_size(12)
        .bg(tab.id === git.active ? t.selected : t.chrome)
        .text_color(tab.id === git.active ? t.foreground : t.muted)
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => {
          if (tab.id === git.active) return;
          this.closeDialog();
          this.openDialog(panel, git, null, tab.id);
        }).child(tab.title)));
  }

  closeDialog() {
    const id = this.overlay ?? shared(KEY_PANEL_DIALOG)?.id;
    if (id) closeOverlay(id);
  }

  // The name and the icon of a group button.
  groupInfo(group) {
    const known = GROUPS[group], first = this.groups.get(group)?.[0];
    return { label: known?.label ?? layoutLabel(group), title: known?.title, icon: known?.icon ?? first?.icon ?? "" };
  }

  // Opens the menu of a group button at the pointer: one row per entry of the group, with its full name. The rows
  // come from the last render (lit = open now). A popup is as tall as its content, so the height is set here.
  openGroup(group, event) {
    if (group === "git" && !this.groups?.has(group)) return this.toggle("changes");
    if (group === "quick-actions") return this.openApps();
    const members = this.groups.get(group);
    if (!members?.length) return;
    const info = this.groupInfo(group);
    openOverlay({
      mod: "tabs-dock", kind: "popup", at: atEvent(event), width: MENU_W, height: MENU_PAD * 2 + MENU_HEAD + members.length * MENU_ROW + members.filter((m, i) => i > 0 && (m.section ?? "") !== (members[i - 1].section ?? "")).length * MENU_SEP,
      props: { part: "group-menu", lang: this.lang, title: info.title ?? info.label, items: members.map((m, i) => ({ id: m.id, label: m.label, icon: m.icon, on: m.on, ...this.pdInfo(m.id), sep: i > 0 && (m.section ?? "") !== (members[i - 1].section ?? "") })) },
    });
  }

  // The menu of a group button: the name of the group, then one row per entry (icon, full name, a tick while it is
  // open). A click closes the menu and sends the entry to the bar ("tabs-dock.<id>"), as a click on its button does.
  groupMenu(t) {
    const p = this.props, items = Array.isArray(p.items) ? p.items : [];
    const row = (it) => h_flex().id(`gm-${it.id}`).w_full().h(MENU_ROW).px(10).gap(10).flex_none().items_center().rounded(6).cursor_pointer()
      .text_size(13).text_color(it.on ? t.accent : t.foreground)
      .when(it.on, (e) => e.bg(tint(t.accent, "1a")))
      .hover((s) => s.bg(it.on ? tint(t.accent, "33") : t.hover))
      .on_mouse_down("right", this.placeMenu(it))
      .on_click((_e, cx) => { cx.stop_propagation(); this.pick(it.id); })
      .child(panelGlyph(it.icon, 15, it.on ? t.accent : t.muted))
      .child(div().flex_1().min_w(0).truncate().child(String(it.label ?? it.id)))
      .when(Boolean(it.pdStatus), (e) => e.child(this.pdTag(t, it)))
      .when(it.on, (e) => e.child(svg("mods/tabs-dock/tick.svg").size(13).flex_none().text_color(t.accent)));
    // A row of another section (an entry's "section" in panels.json) starts after a line.
    const sepRow = () => div().w_full().h(MENU_SEP).px(6).flex_none().flex().items_center().child(div().w_full().h(1).bg(t.border));
    return v_flex().id("gm-root").w_full().p(MENU_PAD)
      .child(h_flex().w_full().h(MENU_HEAD).px(10).flex_none().items_center().text_size(11).text_color(t.dim).child(String(p.title ?? "")))
      .children(items.flatMap((it) => (it.sep ? [sepRow(), row(it)] : [row(it)])));
  }

  pick(id) {
    run(`tabs-dock.${id}`);
    if (this.overlay) closeOverlay(this.overlay);
  }

  // The gear button opens a menu: Herdr's settings, Density, the editor of the bar buttons and, with the mods-hub
  // installed, the PowerMods dialog.
  openGear() {
    const open = (hub) => openOverlay({ mod: "tabs-dock", kind: "popup", width: 245,
      height: MENU_PAD * 2 + MENU_HEAD + (hub ? 4 : 3) * MENU_ROW, props: { part: "gear-menu", lang: this.lang, hub } });
    readTextFile(`${appHome()}/mods/mods-hub/mod.json`).then((text) => open(text != null), () => open(false));
  }

  // Opens the categorized Apps & Tools launcher popover: unpinned Panels, Views (tabs), and Tools & Quick Actions.
  openApps() {
    const data = this.appsData ?? { panels: [], views: [], commands: [] };
    const { panels, views, commands } = data;
    const groupedPinned = new Map();
    const topCommands = [];
    for (const c of commands) {
      if (c.section === "pinned" && c.group) {
        if (!groupedPinned.has(c.group)) groupedPinned.set(c.group, []);
        groupedPinned.get(c.group).push(c);
      } else topCommands.push(c);
    }
    const usedPinnedGroups = new Set();
    const cmdRows = [];
    for (const c of topCommands) {
      cmdRows.push({ ...c, nested: false });
      if (c.group && groupedPinned.has(c.group)) {
        usedPinnedGroups.add(c.group);
        for (const sub of groupedPinned.get(c.group)) cmdRows.push({ ...sub, nested: true });
      }
    }
    for (const [grp, subs] of groupedPinned) {
      if (!usedPinnedGroups.has(grp)) for (const sub of subs) cmdRows.push({ ...sub, nested: false });
    }
    const sections = [panels.length > 0, views.length > 0, cmdRows.length > 0].filter(Boolean).length;
    if (!sections) return;
    let h = MENU_PAD * 2 + sections * MENU_HEAD + Math.max(0, sections - 1) * MENU_SEP;
    h += panels.length * MENU_ROW + views.length * MENU_ROW;
    for (const c of cmdRows) h += c.nested ? QA_ROW : MENU_ROW;
    openOverlay({
      mod: "tabs-dock", kind: "popup", width: APPS_W, height: Math.min(POPUP_MAX_H, h),
      props: { part: "apps-menu", lang: this.lang, panels, views, commands: cmdRows },
    });
  }

  appsMenu(t) {
    const p = this.props;
    const panels = Array.isArray(p.panels) ? p.panels : [];
    const views = Array.isArray(p.views) ? p.views : [];
    const commands = Array.isArray(p.commands) ? p.commands : [];
    const pinnedSet = new Set(barButtons().pinned);
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    const openDlg = shared(KEY_PANEL_DIALOG);
    const inDialog = openDlg?.id && liveDialogs().has(openDlg.id) ? openDlg.panel : null;
    const isPanelOn = (id) => Boolean((panel && !panel.hidden && body?.active === id) || inDialog === id);
    const secHead = (label) => h_flex().w_full().h(MENU_HEAD).px(9).flex_none().items_center()
      .text_size(10.5).text_color(t.dim).child(label);
    const sepRow = () => div().w_full().h(MENU_SEP).px(6).flex_none().flex().items_center().child(div().w_full().h(1).bg(t.border));
    const tag = (label, fg, bg) => div().h(18).px(6).flex_none().flex().items_center().rounded(5).text_size(10)
      .bg(bg).text_color(fg).child(label);
    const monoFont = settings().font_family ?? "JetBrains Mono";
    const kbd = (text) => div().h(18).px(5).flex_none().flex().items_center().rounded(4).text_size(10).font_family(monoFont)
      .bg(tint(t.foreground, "0d")).border_1().border_color(tint(t.foreground, "1a")).text_color(t.muted).child(text);
    const amber = t.blocked || t.accent;
    const purple = t.ansi5 || t.accent;

    const panelRow = (it) => {
      const on = isPanelOn(it.id);
      const isPinned = pinnedSet.has(it.pinId);
      const key = shortcutFor(it, "tabs-dock.");
      const extColor = it.pdState === "uncertain" ? (t.blocked || t.ansi3 || t.accent) : t.accent;
      return h_flex().id(`apps-p-${it.id}`).w_full().h(MENU_ROW).pl(9).pr(4).gap(7).flex_none().items_center().rounded(7).cursor_pointer()
        .text_size(12.5).text_color(on ? t.accent : t.foreground)
        .when(on, (e) => e.bg(tint(t.accent, "1c")))
        .hover((s) => s.bg(on ? tint(t.accent, "30") : t.hover))
        .on_mouse_down("right", (e, cx) => {
          cx.stop_propagation();
          if (this.overlay) closeOverlay(this.overlay);
          this.openPinMenu({ id: it.pinId, actions: it.actions }, false, e);
        })
        .on_click((_e, cx) => { cx.stop_propagation(); this.pick(it.entryId ?? it.id); })
        .child(panelGlyph(it.icon, 15, on ? t.accent : t.muted))
        .child(div().flex_1().min_w(0).truncate().child(String(it.label ?? it.id)))
        .when(Boolean(key), (e) => e.child(kbd(key)))
        .when(on, (e) => e.child(tag(this.s("tagOpen"), t.accent, tint(t.accent, "26"))))
        .when(!on && Boolean(it.pdStatus), (e) => e.child(tag(it.pdStatus, extColor, tint(extColor, "22"))).child(svg("mods/tabs-dock/open.svg").size(11).flex_none().text_color(extColor)))
        .when(!on && !it.pdStatus, (e) => e.child(tag(this.s("tagPanel"), t.accent, tint(t.accent, "1c"))))
        .when(on, (e) => e.child(svg("mods/tabs-dock/tick.svg").size(12).flex_none().text_color(t.accent)))
        .child(div().id(`apps-pin-${it.pinId}`).size(22).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .tooltip(this.s(isPinned ? "unpinFromBar" : "pinToBar"))
          .when(isPinned, (e) => e.bg(tint(t.accent, "26")))
          .hover((s) => s.bg(isPinned ? tint(t.accent, "40") : t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); togglePin(it.pinId); })
          .child(svg("mods/tabs-dock/pin.svg").size(12).text_color(isPinned ? t.accent : t.dim)));
    };

    const viewRow = (it) => {
      const key = shortcutFor(it, "tabs-dock.");
      return h_flex().id(`apps-v-${it.id}`).w_full().h(MENU_ROW).px(9).gap(7).flex_none().items_center().rounded(7).cursor_pointer()
        .text_size(12.5).text_color(t.foreground).hover((s) => s.bg(t.hover))
        .on_mouse_down("right", this.placeMenu(it))
        .on_click((_e, cx) => { cx.stop_propagation(); this.pick(it.id); })
        .child(panelGlyph(it.icon, 15, t.muted))
        .child(div().flex_1().min_w(0).truncate().child(String(it.label ?? it.id)))
        .when(Boolean(key), (e) => e.child(kbd(key)))
        .child(this.pdTag(t, it) ?? tag(this.s("tagTab"), amber, tint(amber, "22")));
    };

    const cmdRow = (it) => {
      const isModal = it.run === "mod.open";
      const h = it.nested ? QA_ROW : MENU_ROW;
      const key = shortcutFor(it, "tabs-dock.");
      return h_flex().id(`apps-c-${it.id}`).w_full().h(h).pl(it.nested ? 26 : 9).pr(9).gap(7).flex_none().items_center().rounded(7).cursor_pointer()
        .text_size(it.nested ? 12 : 12.5).text_color(it.nested ? t.muted : t.foreground).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.pick(it.id); })
        .child(panelGlyph(it.icon, it.nested ? 13 : 15, t.muted))
        .child(div().flex_1().min_w(0).truncate().child(String(it.label ?? it.id)))
        .when(Boolean(key), (e) => e.child(kbd(key)))
        .child(isModal ? tag(this.s("tagModal"), purple, tint(purple, "24")) : tag(this.s("tagRun"), t.muted, tint(t.foreground, "12")));
    };

    const children = [];
    if (panels.length) {
      children.push(secHead(this.s("secPanels")), ...panels.map(panelRow));
    }
    if (views.length) {
      if (children.length) children.push(sepRow());
      children.push(secHead(this.s("secViews")), ...views.map(viewRow));
    }
    if (commands.length) {
      if (children.length) children.push(sepRow());
      children.push(secHead(this.s("secTools")), ...commands.map(cmdRow));
    }
    return v_flex().id("apps-root").w_full().max_h(POPUP_MAX_H).overflow_y_scrollbar().p(MENU_PAD).children(children);
  }

  // Right-click menu on a bar panel button or dynamic chip: Pin to bar / Unpin from bar.
  openPinMenu(item, pinned, event, pinnable = true) {
    const actions = item.actions ?? this.placements(item.id);
    openOverlay({
      mod: "tabs-dock", kind: "popup", at: atEvent(event), width: actions.length ? 242 : 185,
      height: MENU_PAD * 2 + MENU_ROW * (actions.length + (pinnable ? 1 : 0)),
      props: { part: "pin-menu", lang: this.lang, id: item.id, pinned, actions, pinnable },
    });
  }

  // The right-click menu of a menu row that has no pin (a view, an entry of a group): the PowerDock actions.
  placeMenu(item) {
    return (e, cx) => {
      cx.stop_propagation();
      if (!item.actions?.length) return;
      if (this.overlay) closeOverlay(this.overlay);
      this.openPinMenu(item, false, e, false);
    };
  }

  // The PowerDock state of a menu row, or null.
  pdTag(t, item) {
    if (!item.pdStatus) return null;
    const color = item.pdState === "uncertain" ? (t.blocked || t.ansi3 || t.accent) : t.accent;
    return div().h(18).px(6).flex_none().flex().items_center().rounded(5).text_size(10)
      .bg(tint(color, "22")).text_color(color).child(item.pdStatus);
  }

  placements(id) {
    return this.pd && window()?.platform === "windows" ? buildPlacementMenu(panelKey(id), this.pdOptions()) : [];
  }

  pinMenu(t) {
    return renderPinMenu(this, t, { api, v_flex, h_flex, svg, pinPanel, unpinPanel,
      name: "tabs-dock", pad: MENU_PAD, height: MENU_ROW });
  }

  useNamer() {
    return this.hasNamer && !offMods().has("tab-namer");
  }

  renameTab(tabId) {
    if (this.useNamer()) openOverlay({ mod: "tab-namer", kind: "dialog", width: 460, props: { tab: tabId } });
    else run("tab.rename", { id: tabId });
  }

  openTabMenu(tabId, spaceId) {
    openOverlay({
      mod: "tabs-dock", kind: "popup", width: 170, height: MENU_PAD * 2 + MENU_ROW * 3,
      props: { part: "tab-menu", lang: this.lang, tabId, spaceId, useNamer: this.useNamer() },
    });
  }

  tabMenu(t) {
    const { tabId, spaceId, useNamer } = this.props;
    const go = (fn) => (_e, cx) => {
      cx.stop_propagation();
      if (this.overlay) closeOverlay(this.overlay);
      fn();
    };
    const row = (id, label, fn) => h_flex().id(id).w_full().h(MENU_ROW).px(10).flex_none().items_center().rounded(6)
      .cursor_pointer().text_size(12.5).text_color(t.foreground).hover((s) => s.bg(t.hover))
      .on_click(go(fn))
      .child(div().flex_1().min_w(0).truncate().child(label));
    return v_flex().id("tab-menu-root").w_full().p(MENU_PAD)
      .child(row("tab-menu-rename", this.s("tabRename"), () => {
        if (useNamer && !offMods().has("tab-namer")) openOverlay({ mod: "tab-namer", kind: "dialog", width: 460, props: { tab: tabId } });
        else run("tab.rename", { id: tabId });
      }))
      .child(row("tab-menu-new", this.s("newTab"), () => run("tab.new", { space: spaceId })))
      .child(row("tab-menu-close", this.s("tabClose"), () => run("tab.close", { id: tabId })));
  }

  // Opens the editor of the bar panels: Pinned in bar (reorder + unpin) and In Apps menu (pin).
  openButtons() {
    const items = this.buttonItems ?? [];
    if (!items.length) return;
    const { pinned } = barButtons();
    const byId = new Map(items.map((it) => [it.id, it]));
    const pinnedCount = Math.max(1, pinned.filter((id) => byId.has(id)).length);
    const unpinnedCount = items.filter((it) => !pinned.includes(it.id)).length;
    const sepH = unpinnedCount > 0 ? MENU_SEP + MENU_HEAD : 0;
    const h = MENU_PAD * 2 + MENU_HEAD + MENU_HEAD + pinnedCount * MENU_ROW + sepH + unpinnedCount * MENU_ROW + EDIT_FOOT;
    openOverlay({ mod: "tabs-dock", kind: "popup", width: EDIT_W, height: Math.min(540, h),
      props: { part: "buttons-menu", lang: this.lang, items } });
  }

  // The editor of the bar panels: Pinned in bar (up/down/unpin) and In Apps menu (pin), plus Reset.
  buttonsMenu(t) {
    const items = Array.isArray(this.props.items) ? this.props.items : [];
    const byId = new Map(items.map((it) => [it.id, it]));
    const prefs = barButtons();
    const pinnedSet = new Set(prefs.pinned);
    const pinnedRows = prefs.pinned.map((id) => byId.get(id)).filter(Boolean);
    const extraIds = prefs.pinned.filter((id) => !byId.has(id));
    const unpinnedRows = items.filter((it) => !pinnedSet.has(it.id));
    const move = (i, step) => {
      const list = pinnedRows.map((r) => r.id), j = i + step;
      if (j < 0 || j >= list.length) return;
      [list[i], list[j]] = [list[j], list[i]];
      savePinned([...list, ...extraIds]);
    };
    const tool = (id, name, tip, fn, enabled = true, color = null) => div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6)
      .tooltip(tip)
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); fn(); }))
      .child(svg(`mods/tabs-dock/${name}.svg`).size(14).text_color(enabled ? (color || t.muted) : t.border));
    const secHead = (label) => h_flex().w_full().h(MENU_HEAD).px(10).flex_none().items_center()
      .text_size(10.5).text_color(t.dim).child(label);
    const pinnedRow = (it, i) => h_flex().id(`bm-p-${it.id}`).w_full().h(MENU_ROW).pl(10).pr(2).gap(8).flex_none().items_center().rounded(6)
      .text_size(13).text_color(t.foreground).hover((s) => s.bg(tint(t.foreground, "0a")))
      .child(panelGlyph(it.icon, 15, t.accent))
      .child(div().flex_1().min_w(0).truncate().child(String(it.label ?? it.id)))
      .child(tool(`bm-up-${it.id}`, "chevron-up", this.s("moveUp"), () => move(i, -1), i > 0))
      .child(tool(`bm-down-${it.id}`, "chevron-down", this.s("moveDown"), () => move(i, 1), i < pinnedRows.length - 1))
      .child(tool(`bm-pin-${it.id}`, "pin", this.s("unpinFromBar"), () => unpinPanel(it.id), true, t.accent));
    const unpinnedRow = (it) => h_flex().id(`bm-u-${it.id}`).w_full().h(MENU_ROW).pl(10).pr(2).gap(8).flex_none().items_center().rounded(6)
      .text_size(13).text_color(t.muted).hover((s) => s.bg(tint(t.foreground, "0a")))
      .child(panelGlyph(it.icon, 15, t.muted))
      .child(div().flex_1().min_w(0).truncate().child(String(it.label ?? it.id)))
      .child(tool(`bm-pin-${it.id}`, "pin", this.s("pinToBar"), () => pinPanel(it.id), true, t.dim));
    const raw = shared(KEY_BUTTONS);
    const changed = raw !== null && raw !== undefined;
    const sepRow = () => div().w_full().h(MENU_SEP).px(6).flex_none().flex().items_center().child(div().w_full().h(1).bg(t.border));
    return v_flex().id("bm-root").w_full().max_h(540).overflow_y_scrollbar().p(MENU_PAD)
      .child(h_flex().w_full().h(MENU_HEAD).px(10).flex_none().items_center().text_size(11).text_color(t.dim).child(this.s("buttonsTitle")))
      .child(secHead(this.s("pinnedSection")))
      .when(pinnedRows.length === 0, (e) => e.child(h_flex().w_full().h(MENU_ROW).px(10).items_center().text_size(12).text_color(t.dim).child(this.s("noPinned"))))
      .children(pinnedRows.map(pinnedRow))
      .when(unpinnedRows.length > 0, (e) => e.child(sepRow()).child(secHead(this.s("unpinnedSection"))).children(unpinnedRows.map(unpinnedRow)))
      .child(h_flex().w_full().h(EDIT_FOOT).px(6).pt(6).flex_none().items_center().justify_end().border_t(1).border_color(t.border)
        .child(h_flex().id("bm-reset").h(24).px(10).flex_none().items_center().rounded(6).text_size(12)
          .border_1().border_color(t.border).text_color(changed ? t.foreground : t.dim)
          .when(changed, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); setShared(KEY_BUTTONS, null); }))
          .child(this.s("resetButtons"))));
  }

  // The menu of the gear button. "Density" cycles Auto -> Compact -> Normal live. "PowerMods" opens the dialog on
  // its Settings tab, on the section of this bar. "Bar buttons" asks the bar for the pin/order editor.
  gearMenu(t) {
    const go = (fn) => { fn(); if (this.overlay) closeOverlay(this.overlay); };
    const density = DENSITIES.includes(shared(KEY_DENSITY)) ? shared(KEY_DENSITY) : "auto";
    const nextDensity = DENSITIES[(DENSITIES.indexOf(density) + 1) % DENSITIES.length];
    const row = (id, icon, label, fn, badge = null) => h_flex().id(`gear-${id}`).w_full().h(MENU_ROW).px(10).gap(10).flex_none().items_center().rounded(6)
      .cursor_pointer().text_size(13).text_color(t.foreground).hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(); })
      .child(svg(`mods/tabs-dock/${icon}.svg`).size(15).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(badge), (e) => e.child(div().h(18).px(6).flex_none().flex().items_center().rounded(5).text_size(10.5)
        .bg(tint(t.accent, "1f")).text_color(t.accent).child(String(badge))));
    return v_flex().id("gear-root").w_full().p(MENU_PAD)
      .child(h_flex().w_full().h(MENU_HEAD).px(10).flex_none().items_center().text_size(11).text_color(t.dim).child(this.s("gearTitle")))
      .child(row("herdr", "settings", this.s("gearHerdr"), () => go(() => run("app.settings"))))
      .child(row("density", "density", this.s("gearDensity"), () => setShared(KEY_DENSITY, nextDensity), this.s(`density_${density}`)))
      .child(row("buttons", "buttons", this.s("gearButtons"), () => go(() => run("tabs-dock.buttons"))))
      .when(this.props.hub !== false, (e) => e.child(row("mods", "mods", this.s("gearMods"), () => go(() => {
        setShared("mods-hub", { ...(shared("mods-hub") ?? {}), tab: "settings", section: "tabs-dock" });
        run("mod.open", { name: "mods-hub" });
      }))));
  }

  dialogToSide() {
    this.closeDialog();
    const tab = this.props.tab;
    if (tab?.mod) return showTab(tab.mod, tab.name);
    const root = layout(), panel = find(root, "panel") ?? find(root, "panel-body");
    if (this.props.git) run("layout.select", { stack: "changes", child: this.props.git.active });
    run("layout.select", { stack: "panel-body", child: this.props.panel });
    if (panel) run("layout.show", { id: panel.id });
  }

  // Herdr calls this when the block goes. For the title row of a dialog: the dialog closed (the close button,
  // Esc or a click beside it), so the bars stop showing its button as lit.
  async close() {
    this.pd?.close();
    if (this.part !== "panel-title") return;
    liveDialogs().delete(this.overlay);
    const open = shared(KEY_PANEL_DIALOG);
    if (open?.id && open.id === this.overlay) setShared(KEY_PANEL_DIALOG, null);
  }

  // Adds the blocks the file asks for to the panel stack, and takes away the ones
  // this bar added before that the file no longer lists. One attempt per file
  // version and layout: a layout that refuses the edit (a shipped one) is not retried.
  syncGit(root, body, live) {
    const current = body?.children.find((node) => node.id === "changes");
    if (!current || (!isGitStack(current) && current.type !== "block")) return false;
    const source = isGitStack(current) ? current.children.find(child => child.id === GIT_TABS.changes).content : current.content;
    if (!source?.mod) return false;
    const entries = ["repos", "prs"].map((id) => live.find((e) => e.id === id && isGitEntry(e))).filter(Boolean);
    const children = [
      { id: GIT_TABS.changes, type: "block", title: "Repository", content: source },
      ...entries.map((e) => ({
        id: GIT_TABS[e.id], type: "block", title: e.label,
        content: movedContent(api, e.id) ?? { mod: e.mod, ...(e.props ? { props: e.props } : {}) },
      })),
    ];
    const active = children.some((child) => child.id === current.active) ? current.active : GIT_TABS.changes;
    if (isGitStack(current) && current.active === active && current.children.length === children.length &&
        children.every((child, i) => {
          const old = current.children[i];
          return old.id === child.id && old.title === child.title && old.content?.mod === child.content.mod &&
            JSON.stringify(old.content?.props) === JSON.stringify(child.content.props);
        })) return false;
    const attempt = JSON.stringify([shared("layout"), current, children, active]);
    if (attempt === this.gitAttempt) return false;
    this.gitAttempt = attempt;
    const tree = JSON.parse(JSON.stringify(root)), target = find(tree, "panel-body");
    const { content, ...outer } = current;
    target.children = target.children.map((node) => node.id === current.id
      ? { ...outer, type: "stack", header: { content: "tabs", height: 32 }, children, active } : node);
    run("layout.set", { layout: tree });
    return true;
  }

  inject(root, body, wanted) {
    const keep = new Set(wanted.map(e => e.id));
    const missing = wanted.filter(e => !body.children.some(c => c.id === e.id));
    const stale = body.children.filter(c => this.injected.has(c.id) && !keep.has(c.id));
    if (!missing.length && !stale.length) { this.since = null; return false; }
    const key = `${shared("layout")}|${this.version}|${[...offMods()].sort().join(",")}`;
    if (key === this.lastTry) return false;
    this.lastTry = key; this.since = Date.now();
    const tree = JSON.parse(JSON.stringify(root)), target = find(tree, "panel-body");
    target.children = target.children.filter(c => !stale.some(s => s.id === c.id));
    if (stale.some(s => s.id === target.active)) target.active = "files";
    for (const e of missing) target.children.push({ id: e.id, type: "block", content: { mod: e.mod, ...(e.props ? { props: e.props } : {}) } });
    // The layout file keeps no marker on a block, so the bar remembers which ones it added.
    for (const s of stale) this.injected.delete(s.id);
    for (const e of missing) this.injected.add(e.id);
    localStorage.setItem("injected", JSON.stringify([...this.injected]));
    run("layout.set", { layout: tree });
    return true;
  }

  // Adds the title row of the side panel (the block "panel-head") over the panel stack, when the layout has none.
  // A layout where Herdr took the column "panel" away (it removes a column that keeps only one child) gets the
  // column again, with the size and the shown state of the stack. One attempt per layout. Returns true when it
  // edits the layout.
  ensureHead(root) {
    if (find(root, "panel-head")) return false;
    const name = shared("layout");
    if (this.headTry === name) return false;
    this.headTry = name;
    const tree = JSON.parse(JSON.stringify(root)), panel = find(tree, "panel"), body = find(tree, "panel-body");
    const lang = this.props?.lang ? { lang: this.props.lang } : {};
    const head = { id: "panel-head", type: "block", size: { px: PANEL_HEAD }, content: { mod: "tabs-dock", props: { part: "panel-head", ...lang } } };
    if (panel?.type === "column" && panel.children?.includes(body)) {
      panel.children.unshift(head);
      panel.resizable = false;
    } else {
      const parent = parentOf(tree, "panel-body");
      if (panel || !parent) return false;
      const column = { id: "panel", type: "column", children: [head, body], resizable: false };
      for (const k of ["size", "min", "max", "hidden"]) if (k in body) { column[k] = body[k]; delete body[k]; }
      parent.children[parent.children.indexOf(body)] = column;
    }
    run("layout.set", { layout: tree });
    return true;
  }

  // The entries of panels.json whose mod is on.
  liveEntries() {
    const off = offMods();
    return off.size ? this.entries.filter(e => !off.has(entryMod(e))) : this.entries;
  }

  // Makes the layout follow the mods that are on. The sidebar block `agents` shows the `agent-cards` mod, or
  // Herdr's own `agents` list when the mods-hub setting `agent-cards.enabled` is off. A block of a mod that is off
  // (shared KEY_OFF) is hidden; a block of an off replacement mod shows Herdr's own mod (ORIGINALS). Also hides the
  // tokenhound status bar block when `tokenhound.showStatus` is false. When the mod or block is on again, the bar
  // shows it again, or puts the mod back. A side panel that shows an off mod closes.
  // One attempt for each layout and wanted change, as in inject(). Returns true when it edits the layout.
  reconcile(root, cx) {
    const name = shared("layout"), off = offMods();
    const hideThStatus = shared(KEY_TOKENHOUND_STATUS) === false;
    const isThStatus = (n) => n?.content?.mod === "tokenhound" && n?.content?.props?.part === "status";
    const tree = JSON.parse(JSON.stringify(root));
    let changed = false;
    const agents = find(tree, "agents");
    if (agents?.content?.mod === "agents" || agents?.content?.mod === "agent-cards") {
      const want = shared(KEY_AGENT_CARDS) === false ? "agents" : "agent-cards";
      if (agents.content.mod !== want) { agents.content = { ...agents.content, mod: want }; changed = true; }
    }
    const walk = (node) => {
      for (const child of node?.children ?? []) walk(child);
      const mod = node?.content?.mod, key = `${name}|${node?.id}`;
      if (!node?.id || typeof mod !== "string") return;
      const mine = this.kitOff[key];
      const thHidden = hideThStatus && isThStatus(node);
      if (mine && !off.has(mine) && !thHidden) {
        // The mod or block is on again: undo what this bar did (only when the block is still as the bar left it).
        if (ORIGINALS[mine] && mod === ORIGINALS[mine]) { node.content = { ...node.content, mod: mine }; changed = true; }
        else if (!ORIGINALS[mine] && mod === mine && node.hidden) { delete node.hidden; changed = true; }
        delete this.kitOff[key];
      } else if (off.has(mod) || thHidden) {
        if (ORIGINALS[mod]) node.content = { ...node.content, mod: ORIGINALS[mod] };
        else if (!node.hidden) node.hidden = true;
        else return;
        this.kitOff[key] = mod;
        changed = true;
      }
    };
    walk(tree);
    // The side panel shows a block that is now hidden: close it.
    const panel = find(tree, "panel"), body = find(tree, "panel-body");
    if (panel && !panel.hidden && (body?.children ?? []).some(c => c.id === body.active && c.hidden)) { panel.hidden = true; changed = true; }
    localStorage.setItem("kitOff", JSON.stringify(this.kitOff));
    if (!changed) { this.reconcileTry = null; return false; }
    const attempt = `${name}|${JSON.stringify(tree)}`;
    if (attempt === this.reconcileTry) return false;
    this.reconcileTry = attempt;
    run("layout.set", { layout: tree });
    return true;
  }

  // As in Herdr's tabs mod (0.1.16): one tab per wheel notch. A touchpad or smooth-scrolling
  // mouse sends many small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at most one every
  // 100 ms so each shows.
  scheduleScrollCheck(cx) {
    if (this.scrollCheckPending) return;
    this.scrollCheckPending = true;
    cx.timer.after(60, (cx) => { this.scrollCheckPending = false; cx.notify(); });
  }

  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The side panel is remembered per space: switching shows that space's choice
  // (closed if it never had one), and opening or closing it records it.
  syncPanel(space, panel, body, enabled) {
    if (!space || !panel) return;
    const now = panel.hidden ? null : body?.active ?? null;
    if (space.id !== this.space) {
      const first = this.space === undefined;
      this.space = space.id; this.pending = null;
      if (!(first && !(space.id in this.panels))) {
        const stored = this.panels[space.id] ?? null, want = enabled.includes(stored) ? stored : null;
        if (want !== now) {
          this.pending = { want, until: Date.now() + 1000 };
          if (want) { run("layout.select", { stack: "panel-body", child: want }); run("layout.show", { id: "panel" }); }
          else run("layout.hide", { id: "panel" });
          return;
        }
      }
    }
    // Until the restore lands (or something else won), the old state isn't a choice.
    if (this.pending) {
      if (this.pending.want !== now && Date.now() < this.pending.until) return;
      this.pending = null;
    }
    if (this.panels[space.id] === now) return;
    this.panels[space.id] = now;
    localStorage.setItem("panels", JSON.stringify(this.panels));
  }

  render(cx) {
    const t = theme();
    if (this.part === "panel-title") return this.panelTitle(t);
    if (this.part === "git-tabs") return this.gitTabs(t);
    if (this.part === "panel-head") return this.panelHead(t);
    if (this.part === "group-menu") return this.groupMenu(t);
    if (this.part === "gear-menu") return this.gearMenu(t);
    if (this.part === "buttons-menu") return this.buttonsMenu(t);
    if (this.part === "apps-menu") return this.appsMenu(t);
    if (this.part === "pin-menu") return this.pinMenu(t);
    if (this.part === "tab-menu") return this.tabMenu(t);
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    // The machine chip is the first child of the row when the space is on another machine.
    const activeItem = active < 0 ? -1 : active + (space?.machine ? 1 : 0);
    const selected = shown[active]?.id;
    if (selected !== this.selected || activeItem !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = activeItem;
      if (activeItem >= 0) this.scroll.scroll_to_item(activeItem);
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const lead = panes().find(p => p.tab === c.id && p.program?.agent) ?? panes().find(p => p.tab === c.id);
      const program = lead?.program;
      const name = tabLabel(c, lead);
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        // A rename or status dot on this or an earlier tab can push the active one out.
        .when(i <= active, el => el.on_size_change((_size, cx) => { this.scroll.scroll_to_item(activeItem); cx.notify(); }))
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          this.pressGen = (this.pressGen ?? 0) + 1;
          if (e.click_count === 2) { this.pressed = null; this.renameTab(c.id); return; }
          this.pressed = i;
        })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.openTabMenu(c.id, space.id); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked" || c.status === "done", el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    const panel = find(root, "panel"), body = find(root, "panel-body");

    // The entries that may use the panel stack: not the id of any other node of the layout.
    const taken = ids(root);
    for (const c of body?.children ?? []) taken.delete(c.id);
    const live = this.liveEntries();
    const wanted = live.filter(e => !isGitEntry(e) && e.opens !== "command" && !taken.has(e.id) && !BUILTIN.some(b => b.id === e.id));
    const hidden = hiddenEntries();
    const commands = live.filter(e => e.opens === "command" && !hidden.has(e.id));
    const panelEntries = wanted.filter(e => e.opens === "panel");
    const routed = this.pd?.render(root, cx);
    const injecting = routed || (panel && body && this.version ? this.syncGit(root, body, live) || this.inject(root, body, panelEntries) : false);
    // One layout edit for each render: the title row of the side panel, the agents swap and the off mods wait
    // for the panel edit.
    const heading = !injecting && body ? this.ensureHead(root) : false;
    if (!injecting && !heading) this.reconcile(root, cx);
    // A panel dialog that shows a mod that is now off closes.
    const openDialog = shared(KEY_PANEL_DIALOG);
    if (openDialog?.id && liveDialogs().has(openDialog.id)) {
      const entry = this.entries.find(e => e.id === openDialog.panel);
      const off = offMods();
      if ((entry && off.has(entryMod(entry))) || openDialog.mods?.some((mod) => off.has(mod))) {
        closeOverlay(openDialog.id);
        setShared(KEY_PANEL_DIALOG, null);
      }
    }

    // Files and Changes follow the welcome's choice (they are in the layout).
    const present = new Set((body?.children ?? []).map(c => c.id));
    const chosen = shared("workspace.panels") ?? ["files", "changes"];
    const builtins = BUILTIN.filter(b => present.has(b.id) && chosen.includes(b.id));
    const panelButtons = [...builtins, ...panelEntries.filter(e => present.has(e.id))];
    // While the panels of the file are being added, a saved choice such as "graph" is not lost.
    const waiting = injecting || (this.since && Date.now() - this.since < 3000 && panelEntries.some(e => !present.has(e.id)));
    if (!waiting) this.syncPanel(space, panel, body, panelButtons.map(b => b.id));

    const density = DENSITIES.includes(shared(KEY_DENSITY)) ? shared(KEY_DENSITY) : "auto";
    const iconOnly = density === "normal" ? false : density === "compact" ? true : !(this.barW >= LABELS_WIDE);
    const gearButton = iconButton(t, "gear", "settings", () => this.openGear(), { tooltip: this.s("gearTip"), size: 28, glyph: 15 });
    const inDialog = this.dialogPanel();
    const lit = (id) => Boolean(panel && !panel.hidden && body?.active === id) || inDialog === id;
    const tip = (name) => this.s("panelTip", { name });
    // Where the panels open: Auto / Side / Modal. Coupled exclusively to the Panels softDock.
    const opens = this.panelOpen(), dialogNow = this.dialogNow();
    const opensList = this.panelOpens(), toDock = opens === "powerdock";
    const nextOpens = opensList[(opensList.indexOf(opens) + 1) % opensList.length];
    const opensName = (x) => this.s(`opens_${x}`);
    const opensMode = opens === "auto" ? this.s(dialogNow ? "opensNowDialog" : "opensNowSide", { mode: opensName(opens) }) : opensName(opens);
    const modeBtn = modeButton(t, "panel-open", this.s(`mode_${opens}`), dialogNow || toDock, () => this.stepPanelOpen(),
      { tooltip: this.s("opensTip", { mode: opensMode, next: opensName(nextOpens) }), iconOnly, glyph: toDock ? "power-dock" : null });

    // Strict 3-category split: Panels (stateful Side/Modal toggles), Views (tab entries), Tools & Quick Actions (commands).
    const rawPanels = [
      ...builtins.map((b) => ({ ...b, key: `panel-${b.id}`, on: lit(b.id), tip: tip(b.label) })),
      ...wanted.filter((e) => e.opens === "panel" && present.has(e.id)).map((e) => ({ ...e, key: `panel-${e.id}`, on: lit(e.id), tip: tip(e.label) })),
    ];
    const allPanels = foldGroups(rawPanels).map((it) => ({ ...it, id: buttonId(it), entryId: it.id }));
    this.groups = new Map(allPanels.filter((it) => it.members).map((g) => [g.group, g.members]));
    this.buttonItems = allPanels.map((it) => (it.members ? { id: it.id, ...this.groupInfo(it.group) } : { id: it.id, label: it.label, icon: it.icon }));

    // A group button shows the state of the first of its panels that is not here.
    const pdPanel = (it) => {
      if (!this.pd || offMods().has("power-dock")) return null;
      const routed = (it.members ? it.members.map((m) => m.id) : [it.id]).map((id) => shared("power-dock.routing")?.panels?.[panelKey(id)]);
      return routed.find((p) => p && p.state !== "local") ?? null;
    };
    const pdState = (it) => {
      const s = pdPanel(it)?.state;
      return s && s !== "local" ? s : null;
    };
    const withStatus = (it, text) => {
      const status = panelStatusLabel(pdPanel(it));
      return status ? text + " · " + status : text;
    };
    const prefs = barButtons(), pinnedSet = new Set(prefs.pinned);
    const byId = new Map(allPanels.map((it) => [it.id, it]));
    const pinnedPanels = prefs.pinned.map((id) => byId.get(id)).filter(Boolean);
    const unpinnedPanels = allPanels.filter((it) => !pinnedSet.has(it.id));
    const isItemOn = (it) => (it.members ? it.members.some((m) => m.on) : Boolean(it.on));
    const activeUnpinned = unpinnedPanels.find(isItemOn) ?? null;

    const views = wanted.filter((e) => e.opens === "tab");
    const appCommands = commands.filter((e) => e.run !== "layout.switch");
    this.appsData = {
      panels: unpinnedPanels.map((it) => {
        const info = it.members ? this.groupInfo(it.group) : it;
        const mod = it.mod ?? (it.id === "files" ? "files-md" : it.id === "group-git" ? "git-client" : undefined);
        return { id: it.members ? (it.members[0]?.id ?? it.id) : it.entryId, pinId: it.id, entryId: it.entryId, actions: this.placements(it.id), label: info.label, pdState: pdState(it), pdStatus: panelStatusLabel(pdPanel(it)), icon: info.icon, mod };
      }),
      views: views.map((e) => ({ id: e.id, label: e.label, icon: e.icon, mod: e.mod, ...this.pdInfo(e.id) })),
      commands: appCommands.map((e) => ({ id: e.id, label: e.label, icon: e.icon, run: e.run, args: e.args, group: e.group, section: e.section })),
    };

    const withKey = (text, item) => {
      const k = shortcutFor(item, "tabs-dock.");
      return k ? (text ? `${text} (${k})` : k) : text;
    };
    const makePinnedBtn = (it) => {
      if (!it.members) {
        return dockButton(t, it.key, it.icon, it.label, it.on, () => this.toggle(it.entryId),
          { tooltip: withKey(withStatus(it, it.tip), { ...it, mod: it.mod ?? (it.id === "files" ? "files-md" : undefined) }), iconOnly, onRightClick: e => this.openPinMenu(it, true, e), external: pdState(it) });
      }
      const info = this.groupInfo(it.group);
      return dockButton(t, `group-${it.group}`, info.icon, info.label, it.members.some((m) => m.on), (_, e) => this.openGroup(it.group, e),
        { tooltip: withKey(withStatus(it, `${info.label}: ${it.members.map((m) => m.label).join(", ")}`), { ...it, mod: "git-client" }), iconOnly, menu: true, onRightClick: e => this.openPinMenu(it, true, e), external: pdState(it) });
    };
    const shownPanelBtns = pinnedPanels.map(makePinnedBtn);
    if (activeUnpinned) {
      const info = activeUnpinned.members ? this.groupInfo(activeUnpinned.group) : activeUnpinned;
      shownPanelBtns.push(dynamicChip(t, `dyn-${activeUnpinned.id}`, info.icon, info.label,
        (_, e) => (activeUnpinned.members ? this.openGroup(activeUnpinned.group, e) : this.toggle(activeUnpinned.entryId)),
        e => this.openPinMenu(activeUnpinned, false, e),
        { tooltip: withStatus(activeUnpinned, this.s("dynamicTip", { name: info.label })), iconOnly, external: pdState(activeUnpinned) }));
    }

    const hasApps = unpinnedPanels.length > 0 || views.length > 0 || appCommands.length > 0;
    const appsBtn = appsButton(t, "apps-btn", this.s("appsLabel"), () => this.openApps(), { tooltip: this.s("appsTip"), iconOnly });

    const here = shared("layout"), targets = this.layoutItems();
    const layoutSwitch = targets.length < 2 ? [] : [softDock(t, targets.map((it) =>
      dockButton(t, `layout-${it.name}`, it.symbol, it.label, it.name === here, () => this.runEntry(it.entry),
        { tooltip: this.s(it.name === here ? "layoutHere" : "switchTip", { name: it.label }), iconOnly })))];
    const wbtn = (id, glyph, action) => div().id(id).size(28).flex_none().flex().items_center().justify_center().rounded(7)
      .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop).on_click(action).child(glyph);
    const win = w?.platform === "windows";
    const right = h_flex().flex_none().gap(RIGHT_GAP).items_center()
      .when(allPanels.length > 0, (el) => el.child(softDock(t, [modeBtn, ...(shownPanelBtns.length ? [innerDivider(t), ...shownPanelBtns] : [])])))
      .when(hasApps, (el) => el.child(appsBtn))
      .child(gearButton)
      .children(layoutSwitch)
      .when(w?.buttons, el => el.child(h_flex().flex_none().gap(2).items_center()
        .child(wbtn("minimize", win ? svg("mods/tabs-dock/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(wbtn("maximize", win ? svg(`mods/tabs-dock/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(wbtn("close-window", win ? svg("mods/tabs-dock/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close")))));
    const scrollOff = this.scroll.offset();
    const scrollContent = this.scroll.content_size();
    const scrollViewport = this.scroll.viewport_size();
    const overflowLeft = scrollViewport.width > 0 && scrollOff.x > 2;
    const overflowRight = scrollViewport.width > 0 && scrollContent.width > scrollViewport.width + 2 && (scrollOff.x + scrollViewport.width) < scrollContent.width - 2;
    const lastItem = shown.length - 1 + (space?.machine ? 1 : 0);
    return h_flex().id("tabs-dock-bar").size_full().min_w(0).pl(lightsPadding).pr(BAR_RIGHT).gap(6).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_size_change((size, cx) => {
        const width = Math.round(size.width);
        if (width !== this.barW) { this.barW = width; cx.notify(); }
      })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_window_mouse_move((e) => {
        if (this.pressed !== null && e?.pressed_button !== "left") this.pressed = null;
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (this.pressed === null) return;
        const gen = this.pressGen;
        cx.timer.after(0, () => {
          if (this.pressGen === gen && this.pressed !== null) this.pressed = null;
        });
      })
      .on_scroll_wheel((e, cx) => { this.wheel(e); this.scheduleScrollCheck(cx); })
      .when(overflowLeft, el => el.child(
        div().id("tabs-overflow-left").w(18).h(24).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_size(13).text_color(t.muted).bg(t.raised).border_1().border_color(t.border)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("More tabs to the left")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); this.scroll.scroll_to_item(0); this.scheduleScrollCheck(cx); })
          .child("‹")))
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (activeItem >= 0) this.scroll.scroll_to_item(activeItem); this.scheduleScrollCheck(cx); cx.notify(); })
        // A space on another machine: its tabs and panes run there. The same chip as in the Kanban bar.
        .when(Boolean(space?.machine), el => el.child(machineChip(t, space.machine)))
        .children(shown.map(item)))
      .when(overflowRight && lastItem >= 0, el => el.child(
        div().id("tabs-overflow-right").w(18).h(24).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
          .text_size(13).text_color(t.muted).bg(t.raised).border_1().border_color(t.border)
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("More tabs to the right")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); this.scroll.scroll_to_item(lastItem); this.scheduleScrollCheck(cx); })
          .child("›")))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })).tooltip(this.s("newTab")))
      .child(right);
  }
}
