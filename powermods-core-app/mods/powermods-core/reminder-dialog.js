// Lightweight dialog for creating, editing, snoozing, or completing an Agent Reminder.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  PRESETS,
  MAX_MINUTES,
  getReminder,
  setReminder,
  completeReminder,
  formatRemaining,
  formatOverdue,
} from "./reminders.js";

const CLOCK = "mods/powermods-core/clock.svg";

function presetLabel(m) {
  return m >= 60 && m % 60 === 0 ? `${m / 60}h` : `${m}m`;
}

export function initReminderDialog(view, cx) {
  const address = String(view.props?.address ?? "").trim();
  const existing = getReminder(address);
  const defaultMinutes = existing?.status === "scheduled" && typeof existing.dueAt === "number"
    ? String(Math.max(1, Math.ceil((existing.dueAt - Date.now()) / 60000)))
    : "15";

  view.rem = {
    address,
    label: String(view.props?.label ?? address),
    spaceName: String(view.props?.spaceName ?? ""),
    existing,
    error: "",
    minutesFocused: true,
    noteFocused: false,
  };

  view.minutesInput = InputState.new({ value: defaultMinutes, placeholder: "15" });
  if (defaultMinutes) view.minutesInput.set_selected_range({ start: 0, end: defaultMinutes.length });
  view.noteInput = InputState.new({
    value: existing?.note ?? "",
    placeholder: "Optional note (e.g. review PR, reply to agent)…",
  });

  const submit = () => submitReminderDialog(view);
  view.minutesInput.on("change", (_e, cx) => { view.rem.error = ""; cx.notify(); });
  view.minutesInput.on("submit", submit);
  view.minutesInput.on("focus", (_e, cx) => { view.rem.minutesFocused = true; cx.notify(); });
  view.minutesInput.on("blur", (_e, cx) => { view.rem.minutesFocused = false; cx.notify(); });

  view.noteInput.on("change", (_e, cx) => { view.rem.error = ""; cx.notify(); });
  view.noteInput.on("submit", submit);
  view.noteInput.on("focus", (_e, cx) => { view.rem.noteFocused = true; cx.notify(); });
  view.noteInput.on("blur", (_e, cx) => { view.rem.noteFocused = false; cx.notify(); });

  view.minutesInput.focus();
  cx.timer.after(40, () => view.minutesInput.focus());
  cx.timer.after(200, () => view.minutesInput.focus());
}

export function submitReminderDialog(view) {
  const raw = view.minutesInput.value().trim();
  const mins = Number(raw);
  if (!raw || !Number.isFinite(mins) || !Number.isInteger(mins) || mins < 1 || mins > MAX_MINUTES) {
    view.rem.error = `Enter a whole number of minutes between 1 and ${MAX_MINUTES}.`;
    view.minutesInput.focus();
    return false;
  }
  setReminder({
    address: view.rem.address,
    minutes: mins,
    note: view.noteInput.value(),
    label: view.rem.label,
  });
  view.closeDialog();
  return true;
}

export function renderReminderDialog(view, t) {
  const r = view.rem;
  const live = getReminder(r.address);
  const existing = live ?? r.existing;
  const isDue = existing?.status === "due";
  const isScheduled = existing?.status === "scheduled";
  const title = isDue ? "Snooze Reminder" : isScheduled ? "Edit Reminder" : "Set Reminder";
  const submitLabel = isDue ? "Snooze" : isScheduled ? "Update" : "Set reminder";
  const subtitle = r.spaceName && r.spaceName !== r.label ? `${r.label} · ${r.spaceName}` : r.label;
  const alertColor = t.ansi3 || t.blocked;
  const selectedMin = Number(view.minutesInput.value().trim());

  const onKeys = (e, cx) => {
    if (e.key === "escape") {
      view.closeDialog();
      cx.stop_propagation();
    } else if (e.key === "enter") {
      if (submitReminderDialog(view)) cx.stop_propagation();
      else cx.notify();
    }
  };

  const chip = (m) => {
    const active = selectedMin === m;
    return h_flex()
      .id(`pmc-rem-p-${m}`)
      .flex_1()
      .h(30)
      .items_center()
      .justify_center()
      .rounded(8)
      .border_1()
      .border_color(active ? t.accent : t.border)
      .bg(active ? `${t.accent}22` : t.surface)
      .text_size(12)
      .font_medium()
      .text_color(active ? t.accent : t.foreground)
      .cursor_pointer()
      .hover((s) => s.bg(active ? `${t.accent}33` : t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        view.minutesInput.set_value(String(m));
        r.error = "";
        view.handle.focus();
        cx.notify();
      })
      .child(presetLabel(m));
  };

  const btn = (id, label, onClick, { primary = false, danger = false } = {}) => h_flex()
    .id(id)
    .h(32)
    .px(14)
    .gap(6)
    .items_center()
    .justify_center()
    .rounded(8)
    .cursor_pointer()
    .text_size(12.5)
    .font_medium()
    .border_1()
    .border_color(primary ? t.solid : danger ? `${t.done || t.accent}66` : t.input)
    .bg(primary ? t.solid : danger ? `${t.done || t.accent}1a` : t.raised)
    .text_color(primary ? t.solid_foreground : danger ? (t.done || t.accent) : t.foreground)
    .hover((s) => s.opacity(0.88))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(label);

  return v_flex()
    .id("pmc-reminder-dialog")
    .w_full()
    .bg(t.popover)
    .text_color(t.foreground)
    .text_size(12.5)
    .track_focus(view.handle)
    .on_mouse_down("left", () => view.handle.focus())
    .on_key_down(onKeys)
    .child(h_flex().gap(10).px(18).pt(16).pb(12).items_center().border_b_1().border_color(t.border)
      .child(div().size(28).rounded(8).flex().items_center().justify_center()
        .bg(isDue ? `${alertColor}24` : `${t.accent}22`)
        .child(svg(CLOCK).size(15).text_color(isDue ? alertColor : t.accent)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().font_medium().text_size(14.5).child(title))
        .when(Boolean(subtitle), (e) => e.child(div().truncate().text_size(11.5).text_color(t.muted).child(subtitle))))
      .child(view.closeButton(t, "pmc-rem-close", "Close (Esc)", () => view.closeDialog())))
    .child(v_flex().px(18).py(14).gap(12)
      .when(Boolean(existing), (e) => e.child(h_flex().px(10).py(6).gap(6).rounded(8).items_center()
        .bg(isDue ? `${alertColor}1f` : `${t.accent}18`)
        .border_1()
        .border_color(isDue ? `${alertColor}66` : `${t.accent}44`)
        .child(svg(CLOCK).size(12).flex_none().text_color(isDue ? alertColor : t.accent))
        .child(div().text_size(11.5).font_medium().text_color(isDue ? alertColor : t.accent)
          .child(isDue
            ? `Reminder due ${formatOverdue(existing.dueAt)}`
            : `Scheduled · in ${formatRemaining(existing.dueAt)}`))))
      .child(v_flex().gap(6)
        .child(div().text_size(11.5).text_color(t.dim).child("Remind me in"))
        .child(h_flex().gap(6).children(PRESETS.map(chip)))
        .child(h_flex().gap(8).items_center().mt(2)
          .child(div().w(100).h(34).px(10).rounded(8).border_1()
            .border_color(r.error ? t.blocked : r.minutesFocused ? t.accent : t.input)
            .bg(t.background)
            .flex().items_center()
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .child(Input.new(view.minutesInput).w_full().text_size(13).text_color(t.foreground)))
          .child(div().text_size(12).text_color(t.muted).child("minutes"))))
      .child(v_flex().gap(6)
        .child(div().text_size(11.5).text_color(t.dim).child("Note (optional)"))
        .child(div().w_full().h(34).px(10).rounded(8).border_1()
          .border_color(r.noteFocused ? t.accent : t.input)
          .bg(t.background)
          .flex().items_center()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(view.noteInput).w_full().text_size(12.5).text_color(t.foreground))))
      .when(Boolean(r.error), (e) => e.child(div().text_size(11.5).text_color(t.blocked).child(r.error))))
    .child(h_flex().px(18).py(12).gap(8).items_center().border_t_1().border_color(t.border).bg(t.surface)
      .when(Boolean(existing), (e) => e.child(btn("pmc-rem-done", "Mark done", () => {
        completeReminder(r.address);
        view.closeDialog();
      }, { danger: true })))
      .child(div().flex_1())
      .child(btn("pmc-rem-cancel", "Cancel", () => view.closeDialog()))
      .child(btn("pmc-rem-save", submitLabel, (cx) => { if (!submitReminderDialog(view)) cx.notify(); }, { primary: true })));
}
