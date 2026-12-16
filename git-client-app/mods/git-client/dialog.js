// An action's dialog, opened with props { role: "dialog", action, ctx }: names
// to type, options to tick, a mode to pick. Styled like Herdr's prompt and
// confirm dialogs. Git's error stays in the dialog so the person can fix it.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { props, closeOverlay, exec, theme, openOverlay, notify } from "herdr";
import { READ, dialogFor, initialValues, validate } from "./git.js";
import { describeError } from "./errors.js";
import { perform, openErrorDialog, openWorktree, showTab } from "./act.js";
import { listSubmoduleBranches } from "./execute.js";
import { icon } from "./menu.js";

export class Dialog {
  init(cx) {
    const { action, ctx } = props();
    this.action = action;
    this.spec = dialogFor(action, ctx);
    this.values = initialValues(action, ctx);
    this.focusedInput = 0;
    this.touched = false;
    this.inputs = (this.spec.inputs ?? []).map((field, i) => {
      const state = field.multiline
        ? TextareaState.new({ value: field.value ?? "", rows: 4 })
        : InputState.new({ value: field.value ?? "" });
      if (field.multiline) state.set_auto_grow(3, 8);
      state.on("change", (_e, cx) => { this.touched = true; this.values[field.id] = state.value(); this.error = null; cx.notify(); });
      state.on("submit", (e, cx) => { if (!field.multiline || e?.secondary) this.confirm(cx); });
      state.on("focus", (_e, cx) => { this.focusedInput = i; cx.notify(); });
      state.on("blur", (_e, cx) => { if (this.focusedInput === i) this.focusedInput = -1; cx.notify(); });
      return { field, state };
    });
    this.handle = cx.focus_handle();
    const first = this.inputs[0]?.state;
    if (first) {
      if (!this.inputs[0].field.multiline && this.inputs[0].field.value) {
        first.set_selected_range({ start: 0, end: this.inputs[0].field.value.length });
      }
      first.focus();
      cx.timer.after(600, () => first.focus());
    } else {
      this.focusedInput = -1;
      this.handle.focus();
    }
    if (action.type === "reword" && action.hash) {
      cx.spawn(async (cx) => {
        const r = await exec("git", [...READ, "log", "-1", "--format=%B", action.hash], { cwd: ctx.root, on: ctx.on }).catch(() => null);
        if (r?.code === 0 && !this.touched && this.inputs[0]) {
          const msg = r.stdout.trim();
          if (msg) {
            this.values.message = msg;
            this.inputs[0].state.set_value(msg);
            cx.notify();
          }
        }
      });
    }
    if (action.type === "submoduleChooseBranch") {
      this.loading = true;
      cx.spawn(async (cx) => {
        try {
          const remoteBranches = await listSubmoduleBranches(action.path, ctx, exec);
          this.action = { ...action, ...remoteBranches };
          this.spec = dialogFor(this.action, ctx);
        } catch (e) {
          this.error = describeError(action, String(e?.message ?? e));
        } finally {
          this.loading = false;
          cx.notify();
        }
      });
    }
  }

  get mergeConflict() {
    return this.action.type === "merge" && this.error?.conflict;
  }

  resolveWithAgent(cx) {
    if (this.busy) return;
    const { ctx, overlay } = props();
    this.busy = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const result = await exec("git", [...READ, "diff", "--name-only", "--diff-filter=U", "-z"], { cwd: ctx.root, on: ctx.on }).catch(() => null);
      const files = result?.code === 0 ? result.stdout.split("\0").filter(Boolean) : [];
      this.busy = false;
      if (!files.length) {
        notify({ title: result?.code === 0 ? "No unresolved conflicts left" : "Could not read conflicts", level: "warning" });
        cx.notify();
        return;
      }
      showTab("changes");
      openOverlay({ mod: "git-client", kind: "dialog", width: 640, height: 560,
        props: { role: "agent", ctx, op: "merge", files, theirs: this.action.ref } });
      closeOverlay(overlay);
    });
  }

  confirm(cx) {
    if (this.busy || this.loading || this.spec.choice?.options.length === 0) return;
    const { ctx, overlay } = props();
    if (this.mergeConflict) {
      showTab("changes");
      closeOverlay(overlay);
      return;
    }
    const action = this.action;
    const problem = validate(action, this.values, ctx);
    if (problem) { this.error = { title: "Check the fields", summary: problem, hint: null, detail: "", worktree: null }; cx.notify(); return; }
    this.busy = true; this.error = null;
    cx.spawn(async (cx) => {
      const result = await perform(action, this.values, ctx, { toast: false });
      this.busy = false;
      if (result.ok) closeOverlay(overlay);
      else { this.error = result.error ?? describeError(action, result.message, this.values); cx.notify(); }
    });
    cx.notify();
  }

  danger() {
    const choice = this.spec.choice;
    return Boolean(this.spec.danger || choice?.options.find((o) => o.value === this.values[choice.id])?.danger);
  }

  render() {
    const t = theme(), danger = this.danger();
    const s = this.mergeConflict ? {
      title: "Merge paused",
      detail: "Review the files in Changes or choose an agent to resolve the conflicts.",
      confirm: "Open Changes",
    } : this.spec;
    const label = (text) => div().pt(14).pb(7).text_size(11.5).text_color(t.dim).child(text);
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1()
      .border_color(primary ? (danger ? t.ansi1 : t.solid) : t.input).bg(primary ? (danger ? t.ansi1 : t.solid) : t.raised)
      .text_color(primary ? (danger ? t.background : t.solid_foreground) : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((st) => st.opacity(0.88)).on_click(action).child(text);
    return v_flex().id("git-client-dialog").track_focus(this.handle).size_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "enter" && this.focusedInput < 0) this.confirm(cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().flex_none().items_center().child(div().flex_1().text_size(15).font_semibold().child(s.title)).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(v_flex().id("gd-body").flex_1().min_h(0).overflow_y_scrollbar()
        .when(Boolean(s.detail), (el) => el.child(div().pt(8).text_color(t.muted).child(s.detail)))
        .children(this.inputs.map(({ field, state }, i) => v_flex()
          .child(label(field.label))
          .child(field.multiline
            ? div().px(10).py(8).rounded(9).border_1().border_color(this.focusedInput === i ? t.accent : t.input).bg(t.background)
              .child(Textarea.new(state).w_full().text_size(12.5).text_color(t.foreground))
            : Input.new(state).h(36).px(10).rounded(9).border_1().border_color(this.focusedInput === i ? t.accent : t.input).bg(t.background).text_size(12.8).text_color(t.foreground))))
        .when(Boolean(s.choice), (el) => {
          const rows = s.choice.options.map((o) => {
            const on = this.values[s.choice.id] === o.value;
            return h_flex().id(`gd-choice-${o.value}`).h(38).flex_none().mb(4).px(10).gap(10).items_center().rounded(8).border_1().cursor_pointer()
              .border_color(on ? (o.danger ? t.ansi1 : t.accent) : t.border).when(on, (e) => e.bg(t.selected)).hover((st) => st.bg(t.hover))
              .on_click((_e, cx) => {
                if (this.busy) return;
                this.values[s.choice.id] = o.value; this.error = null; cx.notify();
              })
              .child(div().size(14).flex_none().rounded(7).border_1().border_color(on ? (o.danger ? t.ansi1 : t.accent) : t.input).flex().items_center().justify_center()
                .when(on, (e) => e.child(div().size(6).rounded(3).bg(o.danger ? t.ansi1 : t.accent))))
              .child(div().min_w(0).truncate().font_medium().child(o.label))
              .when(Boolean(o.detail), (e) => e.child(div().text_size(11.5).text_color(o.danger ? t.ansi1 : t.dim).child(o.detail)));
          });
          el = el.child(label(s.choice.label));
          if (!s.choice.scrollHeight) return el.children(rows);
          return el.child(v_flex().id("gd-choice-list").h(s.choice.scrollHeight).w_full().flex_none().overflow_y_scrollbar()
            .when(this.loading, (list) => list.child(div().p(10).text_color(t.dim).child("Loading remote branches…")))
            .children(rows));
        })
        .children((s.checks ?? []).map((c) => {
          const on = Boolean(this.values[c.id]);
          return h_flex().id(`gd-check-${c.id}`).pt(12).gap(9).items_center().cursor_pointer()
            .on_click((_e, cx) => { if (!this.busy) { this.values[c.id] = !on; cx.notify(); } })
            .child(div().size(15).flex_none().rounded(4).border_1().border_color(on ? t.accent : t.input).when(on, (e) => e.bg(t.accent)).flex().items_center().justify_center()
              .when(on, (e) => e.child(svg(icon("check")).size(11).text_color(t.accent_foreground))))
            .child(div().text_color(t.foreground).child(c.label));
        }))
        .when(Boolean(this.error), (el) => {
          const err = this.mergeConflict ? {
            ...this.error,
            summary: `Git found conflicts while merging ${this.action.what ?? this.action.ref}.`,
            hint: "Closing this dialog leaves the conflicts unresolved.",
          } : this.error;
          const color = this.mergeConflict ? t.ansi3 : t.ansi1;
          return el.child(v_flex().id("gd-error").w_full().min_w(0).mt(12).p(10).gap(4).rounded(8)
            .bg(color + "14").border_1().border_color(color + "44")
            .child(div().w_full().min_w(0).text_size(12).text_color(color).child(err.summary))
            .when(Boolean(err.hint), (box) => box.child(div().w_full().min_w(0).text_size(11.5).text_color(t.muted).child(err.hint)))
            .when(Boolean(err.detail || err.worktree), (box) => box.child(h_flex().pt(4).gap(12).items_center()
              .when(Boolean(err.detail), (row) => row.child(div().id("gd-error-more").text_size(11.5).font_medium().text_color(t.accent).cursor_pointer()
                .hover((st) => st.opacity(0.85)).on_click(() => openErrorDialog(err, props().ctx)).child("Full output…")))
              .when(Boolean(err.worktree), (row) => row.child(div().id("gd-error-wt").text_size(11.5).font_medium().text_color(t.accent).cursor_pointer()
                .hover((st) => st.opacity(0.85)).on_click(() => { openWorktree(err.worktree, props().ctx?.on); closeOverlay(props().overlay); }).child("Open worktree"))))));
        }))
      .child(h_flex().flex_none().pt(16).gap(8).justify_end()
        .child(button("gd-cancel", this.mergeConflict ? "Close" : "Cancel", false, () => closeOverlay(props().overlay)))
        .when(this.mergeConflict, (el) => el.child(button("gd-agent", this.busy ? "Reading files…" : "Resolve with agent", false, (_e, cx) => this.resolveWithAgent(cx))))
        .when(s.choice?.options.length !== 0, (el) => el.child(button("gd-ok", this.busy && !this.mergeConflict ? "Working…" : s.confirm, true, (_e, cx) => this.confirm(cx)))));
  }
}
