import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, run, setShared, shared, theme, window } from "herdr";
import { allPanels, listGroupIds, splitOf } from "./layout-tree.js";
import { isGuest } from "./protocol.js";

const panels = {
  files: ["Files", "power-dock/files"], specs: ["Specs", "power-dock/specs"], changes: ["Git", "power-dock/git"],
  ci: ["CI", "ci-dash/ci"], repos: ["Cleanup Dash", "git-dash/repos"], prs: ["Pull requests", "prs/pr"],
  issues: ["Issues", "issues/issue"], quota: ["Quota", "tokenhound/gauge"], skills: ["Skills", "skill-bundles/bundles"],
  automations: ["Automations", "automations/zap"], "daily-log": ["Daily", "daily-log/calendar"],
  insights: ["Insights", "insights/insights"], "visual-review": ["Visual Review", "visual-review/icons/graph"],
};
const labels = Object.fromEntries(Object.entries(panels).map(([id, [label]]) => [id, label]));
const panelIcon = id => "mods/" + (panels[id]?.[1] || "power-dock/dock") + ".svg";
const notices = {
  wsl: "Files, Specs and Git do not show WSL projects here.",
  unknown: "Choose a local Windows or SSH project in the main window.",
};
const actions = { "continue-move": "Continue move", "dismiss-notice": "Cancel",
  retry: "Retry", "open-local": "Open locally", cancel: "Cancel", focus: "Focus in companion", return: "Return to main window" };

const icon = (name) => "mods/power-dock/" + name + ".svg";
const tint = (color, alpha = "24") => (/^#[0-9a-f]{6}$/i.test(color || "") ? color + alpha : color);

function splitPath(cwd) {
  const norm = String(cwd || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const slash = norm.lastIndexOf("/");
  if (slash < 0) return { name: norm, parent: "" };
  return { name: norm.slice(slash + 1) || norm, parent: norm.slice(0, slash) };
}

export function renderSurface(view) {
  const t = theme(), p = view.p, role = p.role;
  const horizontal = role === "bar" || role === "group-tabs";
  const root = (horizontal ? h_flex().items_center() : v_flex().p(18))
    .id("power-dock").size_full().min_w(0).gap(horizontal ? 4 : 12)
    .bg(role === "bar" || role === "group-tabs" ? t.chrome : t.surface)
    .text_color(t.foreground).text_size(13).track_focus(view.handle);
  const controls = [];

  function button(label, invoke, selected = false) {
    const index = controls.push(invoke) - 1;
    return h_flex().id("pd-control-" + index).px(10).h(26).rounded(6).items_center().cursor_pointer()
      .text_size(12).font_medium()
      .bg(selected ? t.accent : t.raised).text_color(selected ? t.background : t.foreground)
      .border_1().border_color(view.cursor === index && view.handle.is_focused() ? t.accent : t.border)
      .hover(s => s.bg(selected ? t.accent : t.hover))
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); view.handle.focus(); })
      .on_click((_, cx) => { view.cursor = index; invoke(cx); }).child(label);
  }

  function actionIconBtn(id, iconName, tip, invoke, { active = false, dropTarget = false, onDrop = null } = {}) {
    const index = controls.push(invoke) - 1;
    const focused = view.cursor === index && view.handle.is_focused();
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .tooltip(tip)
      .text_color(dropTarget || active ? t.accent : t.muted)
      .when(dropTarget, e => e.bg(tint(t.accent, "1c")).border_1().border_color(tint(t.accent, "66")))
      .when(!dropTarget && focused, e => e.border_1().border_color(t.accent))
      .when(!dropTarget, e => e.hover(s => s.bg(t.hover).text_color(t.foreground)))
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); view.handle.focus(); })
      .on_mouse_up("left", (_e, cx) => {
        if (!dropTarget || !onDrop) return;
        cx.stop_propagation();
        view.press = null;
        onDrop(cx);
        cx.notify();
      })
      .on_click((_e, cx) => { cx.stop_propagation(); view.cursor = index; invoke(cx); })
      .child(svg(icon(iconName)).size(14).flex_none());
  }

  const context = shared("power-dock.context");
  const where = (context?.machine ? context.machine + ": " : "") + (context?.cwd || "");
  const message = context?.supported ? where : notices[context?.reason] || notices.unknown;
  const heading = text => div().text_size(15).font_medium().text_color(t.foreground).child(text);
  const close = () => p.overlay && closeOverlay(p.overlay);

  if (role === "bar") {
    root.px(12).gap(10).border_b(1).border_color(t.border)
      .child(div().size(22).flex_none().flex().items_center().justify_center().rounded(6)
        .bg(tint(t.accent, "22")).text_color(t.accent)
        .child(svg(icon("dock")).size(13).flex_none()))
      .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child("PowerDock"))
      .child(div().w(1).h(14).flex_none().bg(t.border));
    if (view.error) {
      root.child(h_flex().min_w(0).flex_shrink(1).h(22).px(8).gap(6).items_center().rounded(6)
        .bg(tint(t.ansi1, "1a")).border_1().border_color(tint(t.ansi1, "44"))
        .text_size(11.5).text_color(t.ansi1).tooltip(view.error)
        .child(div().min_w(0).truncate().child(view.error))).child(div().flex_1());
    } else if (context?.supported || (context?.cwd && allPanels(shared("power-dock.tree")?.tree).every(isGuest))) {
      const { name, parent } = splitPath(context.cwd);
      root.child(h_flex().min_w(0).flex_1().items_center().gap(6).tooltip(where)
        .child(svg(icon("folder")).size(13).flex_none().text_color(t.accent))
        .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child(name))
        .when(Boolean(context.machine), e => e.child(div().flex_none().text_size(11.5).text_color(t.muted).child("on " + context.machine)))
        .when(Boolean(parent), e => e.child(div().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(parent))));
    } else {
      const warn = t.blocked || t.ansi3 || t.accent;
      root.child(h_flex().min_w(0).flex_shrink(1).h(22).px(8).gap(6).items_center().rounded(6)
        .bg(tint(warn, "1a")).border_1().border_color(tint(warn, "44"))
        .text_size(11.5).text_color(warn).tooltip(message)
        .child(div().min_w(0).truncate().child(message))).child(div().flex_1());
    }
    const w = window();
    const windowBtn = (id, name, tip, command) => div().id(id).size(28).flex_none().flex().items_center().justify_center()
      .rounded(7).cursor_pointer().tooltip(tip).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()) // a press here must not move the window
      .on_click(() => run(command)).child(svg(icon(name)).size(16).flex_none());
    if (w?.buttons) root.pr(6).child(h_flex().flex_none().gap(2).items_center()
      .child(windowBtn("pd-minimize", "win-min", "Minimize", "window.minimize"))
      .child(windowBtn("pd-maximize", w.maximized ? "win-restore" : "win-max", w.maximized ? "Restore" : "Maximize", "window.maximize"))
      .child(windowBtn("pd-close", "win-close", "Close PowerDock", "window.close")));
  } else if (role === "group-tabs") {
    const active = shared("power-dock.activeTabs")?.[p.groupId] || p.active;
    const drag = shared("power-dock.drag");
    const groups = listGroupIds(shared("power-dock.tree")?.tree);
    const otherGroup = groups.find(id => id !== p.groupId) || null;
    const split = splitOf(shared("power-dock.tree")?.tree, p.groupId);
    const canSplit = p.tabs.length > 1;
    const crossDrop = Boolean(drag && drag.fromGroupId !== p.groupId);
    const dragCanSplit = Boolean(drag && (drag.fromGroupId !== p.groupId || p.tabs.length > 1));

    root.px(6).gap(4).border_b(1).border_color(crossDrop ? t.accent : t.border)
      .when(crossDrop, e => e.bg(tint(t.accent, "14")))
      .on_window_mouse_move((e, cx) => {
        if (!view.press) return;
        if (e?.pressed_button !== "left") {
          view.press = null;
          if (shared("power-dock.drag")?.fromGroupId === p.groupId) setShared("power-dock.drag", null);
          cx.notify();
          return;
        }
        if (!view.press.dragging && Math.hypot((e.position?.x ?? 0) - view.press.x, (e.position?.y ?? 0) - view.press.y) > 6) {
          view.press.dragging = true;
          setShared("power-dock.drag", { panelId: view.press.panelId, fromGroupId: p.groupId });
          cx.notify();
        }
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (!view.press) return;
        const gen = view.pressGen;
        cx.timer.after(0, () => {
          if (view.pressGen === gen) {
            view.press = null;
            if (shared("power-dock.drag")?.fromGroupId === p.groupId) setShared("power-dock.drag", null);
            cx.notify();
          }
        });
      })
      .when(crossDrop, e => e.on_mouse_up("left", (_e, cx) => {
        const d = shared("power-dock.drag");
        if (!d || d.fromGroupId === p.groupId) return;
        setShared("power-dock.drag", null);
        view.action("place", { mode: "tab", groupId: p.groupId, panelId: d.panelId });
        cx.stop_propagation();
        cx.notify();
      }));

    const strip = h_flex().id("pd-tab-strip").flex_1().min_w(0).h_full().gap(4).items_center().overflow_x_scrollbar();
    for (const panelId of p.tabs) {
      const isSelected = active === panelId;
      const isDragging = drag?.panelId === panelId;
      const index = controls.push(() => view.action("select-tab", { panelId })) - 1;
      const focused = view.cursor === index && view.handle.is_focused();
      const tip = canSplit || otherGroup
        ? labels[panelId] + " — Drag to reorder, split, or move to another group"
        : labels[panelId];
      strip.child(h_flex().id("pd-tab-" + p.groupId + "-" + panelId)
        .h(22).px(8).gap(6).flex_none().items_center().rounded(5).cursor_pointer()
        .text_size(12).tooltip(tip)
        .when(isSelected, e => e.bg(t.background).border_1().border_color(focused ? t.accent : t.border).text_color(t.foreground).font_medium())
        .when(!isSelected, e => e.text_color(t.muted).when(focused, b => b.border_1().border_color(t.accent)).hover(s => s.bg(t.hover).text_color(t.foreground)))
        .when(isDragging, e => e.opacity(0.45).border_1().border_dashed().border_color(t.accent))
        .on_mouse_down("left", (e, cx) => {
          cx.stop_propagation();
          view.handle.focus();
          view.pressGen = (view.pressGen || 0) + 1;
          view.press = { panelId, fromGroupId: p.groupId, x: e.position?.x ?? 0, y: e.position?.y ?? 0, dragging: false };
        })
        .on_mouse_up("left", (_e, cx) => {
          cx.stop_propagation();
          const d = shared("power-dock.drag");
          const pressed = view.press;
          view.press = null;
          if (d) {
            setShared("power-dock.drag", null);
            if (d.fromGroupId === p.groupId && d.panelId !== panelId) {
              view.action("reorder", { groupId: p.groupId, panelId: d.panelId, targetPanelId: panelId });
            } else if (d.fromGroupId !== p.groupId) {
              view.action("place", { mode: "tab", groupId: p.groupId, panelId: d.panelId });
            }
            cx.notify();
            return;
          }
          if (pressed && pressed.panelId === panelId) {
            view.cursor = index;
            view.action("select-tab", { panelId });
            cx.notify();
          }
        })
        .child(svg(panelIcon(panelId)).size(13).flex_none().text_color(isSelected ? t.accent : t.muted))
        .child(labels[panelId]));
    }

    if (crossDrop) {
      strip.child(div().px(6).flex_none().text_size(11).text_color(t.accent).child("Drop tab here"));
    }
    root.child(strip);

    if (canSplit || dragCanSplit) {
      const dropPlace = (mode) => () => {
        const d = shared("power-dock.drag");
        if (!d) return;
        setShared("power-dock.drag", null);
        view.action("place", { mode, groupId: p.groupId, panelId: d.panelId });
      };
      root
        .child(actionIconBtn("pd-split-beside", "split-beside",
          dragCanSplit ? "Drop to split beside" : "Split beside",
          () => view.action("place", { mode: "beside", groupId: p.groupId, panelId: active }),
          { dropTarget: dragCanSplit, onDrop: dropPlace("beside") }))
        .child(actionIconBtn("pd-split-below", "split-below",
          dragCanSplit ? "Drop to split below" : "Split below",
          () => view.action("place", { mode: "below", groupId: p.groupId, panelId: active }),
          { dropTarget: dragCanSplit, onDrop: dropPlace("below") }));
    }
    if (split) {
      const column = split.direction === "column";
      root.child(actionIconBtn("pd-swap", column ? "swap-vertical" : "swap-sides",
        column ? "Swap top and bottom" : "Swap left and right", () => view.action("swap", { groupId: p.groupId })));
    }
    if (otherGroup) {
      root.child(actionIconBtn("pd-merge-tab", "merge-tab", "Move tab to other group",
        () => view.action("place", { mode: "tab", groupId: otherGroup, panelId: active })));
    }
    if (canSplit || dragCanSplit || otherGroup) {
      root.child(div().w(1).h(14).flex_none().bg(t.border));
    }
    const returnBtn = (id, iconName, where, target) => actionIconBtn(id, iconName,
      (drag ? "Drop to return " : "Return ") + where,
      () => view.action("return", { panelId: active, target }),
      {
        dropTarget: Boolean(drag),
        onDrop: () => {
          const d = shared("power-dock.drag");
          if (!d) return;
          setShared("power-dock.drag", null);
          view.action("return", { panelId: d.panelId, target });
        },
      });
    root.child(returnBtn("pd-return-dialog", "dialog", "as a dialog", "dialog"))
      .child(returnBtn("pd-return", "return", "to main window"));
  } else if (role === "diagnostics") {
    root.child(heading("PowerDock diagnostics"));
    const list = v_flex().id("events").flex_1().min_h(0).overflow_y_scroll().gap(5);
    if (!view.rows?.length) list.child("No recent events.");
    for (const text of view.rows || []) list.child(div().child(text));
    root.child(list).child(h_flex().gap(8)
      .child(button("Refresh", cx => view.refresh(cx)))
      .child(button("Copy summary", cx => cx.write_to_clipboard((view.rows || []).join("\n"))))
      .child(button("Close", close)));
  } else if (role === "notice" || role === "moved-placeholder") {
    const notice = shared("power-dock.pendingNotice") || {};
    const panelId = p.panelId || notice.panelId;
    const uncertain = shared("power-dock.routing")?.panels?.[panelId]?.state === "uncertain";
    const first = notice.kind === "first-move";
    const placeholder = role === "moved-placeholder";
    const choices = placeholder ? (uncertain ? ["open-local"] : ["focus", "return"]) :
      notice.actions || (first ? ["continue-move", "dismiss-notice"] : ["retry", "dismiss-notice"]);
    root.child(heading(placeholder ? (uncertain ? "Confirm panel location" : "Open in PowerDock") :
      first ? "Move " + labels[panelId] + " to PowerDock?" : "PowerDock"))
      .child(div().text_color(t.muted).child(isGuest(panelId) ? where : message));
    if (!placeholder) root.child(div().text_color(t.muted).child(notice.message || (isGuest(panelId) ? "The panel starts again there. Text that you typed in its forms is lost." :
      "Selection, expanded folders, filters and scroll position may reset. Unsaved drafts stay with this checkout.")));
    const row = h_flex().gap(6);
    for (const action of choices) row.child(button(actions[action] || action, () => {
      view.answered = true;
      view.action(action, { panelId }, true);
      close();
    }, action === "continue-move"));
    root.child(row);
  } else {
    root.items_center().justify_center().child(heading("Ready for a panel"))
      .child(div().text_color(t.muted).child("Choose a panel in the main window to move it here."))
      .child(button("Close companion", () => view.action("close-companion")));
  }

  return root.on_mouse_down("left", () => view.handle.focus()).on_key_down((e, cx) => {
    const key = e.key;
    if (role === "group-tabs" && ["left", "right"].includes(key)) {
      const active = shared("power-dock.activeTabs")?.[p.groupId] || p.active;
      view.cursor = (p.tabs.indexOf(active) + (key === "right" ? 1 : -1) + p.tabs.length) % p.tabs.length;
      controls[view.cursor](cx);
    } else if (["tab", "left", "right"].includes(key)) {
      const delta = key === "left" || e.modifiers?.shift ? -1 : 1;
      view.cursor = (view.cursor + delta + controls.length) % controls.length;
    } else if (["enter", "space", "return"].includes(key)) controls[view.cursor]?.(cx);
    else return;
    cx.stop_propagation();
    cx.notify();
  });
}
