import { BasePicker } from "./base-picker.js";
// New Worktree dialog, opened with props { role: "worktree", action, ctx }.
// Lets the user either create a new branch (from HEAD or any local/remote branch)
// or open an existing local or remote branch in a new worktree via PowerMods Core.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, exec, theme } from "herdr";
import { READ } from "./git.js";
import { parseWorktrees } from "./refs.js";
import { describeError } from "./errors.js";
import { perform, openErrorDialog } from "./act.js";
import { maybeWorktrees } from "./core.js";
import { icon } from "./menu.js";
import { worktreeBranchOptions, worktreeRequest } from "./worktree-pick.js";

export class WorktreeDialog {
  init(cx) {
    const { action, ctx } = props();
    this.action = action;
    this.mode = "new";
    this.picker = new BasePicker(cx, ctx.root, ctx.on);
    this.pickedId = null;
    this.open = true;
    this.busy = false;
    this.error = null;
    this.focused = "name";
    this.branchName = "";
    this.folder = "";

    this.nameInput = InputState.new({ value: "", placeholder: "e.g. feat/my-feature" });
    this.nameInput.on("change", (_e, cx) => { this.branchName = this.nameInput.value(); this.error = null; cx.notify(); });
    this.nameInput.on("submit", (_e, cx) => this.confirm(cx));
    this.nameInput.on("focus", (_e, cx) => { this.focused = "name"; cx.notify(); });
    this.nameInput.on("blur", (_e, cx) => { if (this.focused === "name") this.focused = null; cx.notify(); });

    this.folderInput = InputState.new({ value: "", placeholder: "" });
    this.folderInput.on("change", (_e, cx) => { this.folder = this.folderInput.value(); this.error = null; cx.notify(); });
    this.folderInput.on("submit", (_e, cx) => this.confirm(cx));
    this.folderInput.on("focus", (_e, cx) => { this.focused = "folder"; cx.notify(); });
    this.folderInput.on("blur", (_e, cx) => { if (this.focused === "folder") this.focused = null; cx.notify(); });

    this.handle = cx.focus_handle();
    this.nameInput.focus();
    cx.timer.after(60, () => { if (this.mode === "new") this.nameInput.focus(); });
    cx.timer.after(400, () => { if (this.mode === "new" && !this.focused) this.nameInput.focus(); });

    this.taken = action?.worktrees ?? [];
    cx.spawn(async (cx) => {
      const result = await exec("git", [...READ, "worktree", "list", "--porcelain"], { cwd: ctx.root, on: ctx.on }).catch(() => null);
      if (result?.code === 0) this.taken = parseWorktrees(result.stdout);
      cx.notify();
    });
  }

  options() {
    const refs = this.picker.data?.branches ?? [];
    const local = refs.filter((b) => !b.remote && b.ref !== "HEAD");
    const remote = refs.filter((b) => b.remote).map((b) => ({ name: b.remote + "/" + b.name, branch: b.name, remote: b.remote }));
    const options = worktreeBranchOptions({ local, remote, worktrees: this.taken });
    const byRef = new Map(refs.map((b) => [b.ref, b]));
    options.existing = options.existing.map((b) => {
      const ref = (b.remote ? "refs/remotes/" : "refs/heads/") + b.name;
      return { ...b, ...byRef.get(ref) };
    });
    return options;
  }

  setMode(mode, cx) {
    if (this.mode === mode || this.busy) return;
    this.mode = mode;
    this.picker.reset();
    this.pickedId = null;
    this.error = null;
    if (mode === "new") this.nameInput.focus();
    else this.picker.search.focus();
    cx.notify();
  }

  confirm(cx) {
    if (this.busy) return;
    const { ctx, overlay } = props();
    const opts = this.options();
    const pickedExisting = opts.existing.find((x) => x.id === this.pickedId) ?? null;
    const branch = this.mode === "new" ? this.branchName.trim() : pickedExisting?.branch;
    const choice = this.picker.choice(branch);
    const req = worktreeRequest({
      mode: this.mode,
      branchName: this.branchName,
      choice,
      pickedExisting,
      folder: this.folder,
      open: this.open,
      localNames: opts.localNames,
    });
    if (!req.ok) {
      this.error = { title: "Check the fields", summary: req.error, hint: null, detail: "", worktree: null };
      cx.notify();
      return;
    }
    this.busy = true;
    this.error = null;
    cx.spawn(async (cx) => {
      const result = await perform(this.action, req.values, ctx, { toast: false });
      this.busy = false;
      if (result.ok) closeOverlay(overlay);
      else {
        this.error = result.error ?? describeError(this.action, result.message, req.values);
        cx.notify();
      }
    });
    cx.notify();
  }

  render() {
    const t = theme(), p = props(), ctx = p.ctx;
    const opts = this.options();
    const pickedExisting = opts.existing.find((x) => x.id === this.pickedId) ?? null;
    const existing = {
      items: opts.existing,
      select: (item) => { this.pickedId = item?.id ?? null; this.error = null; },
    };

    const previewBranch = this.mode === "existing" ? (pickedExisting?.branch ?? "<branch>") : (this.branchName.trim() || "<branch>");
    const previewPath = maybeWorktrees()?.preview({ repo: ctx?.root ?? "repo", branch: previewBranch }) ?? "(PowerMods Core is not running)";

    const tab = (id, value, label) => h_flex().id(id).flex_1().h(26).items_center().justify_center().rounded(6).cursor_pointer()
      .text_size(12).font_medium()
      .when(this.mode === value, (e) => e.bg(t.selected).text_color(t.foreground))
      .when(this.mode !== value, (e) => e.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => this.setMode(value, cx))
      .child(label);

    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8).border_1()
      .border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((st) => st.opacity(0.88)).on_click(action).child(text);

    return v_flex().id("git-client-worktree").track_focus(this.handle).size_full().min_h(0).p(18)
      .bg(t.popover).text_color(t.foreground).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(p.overlay);
        else if (e.key === "enter" && !this.picker.filterFocus) this.confirm(cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().flex_none().items_center()
        .child(div().flex_1().text_size(15).font_semibold().child("New worktree"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(h_flex().flex_none().mt(10).p(3).gap(3).rounded(8).bg(t.background).border_1().border_color(t.border)
        .child(tab("gwt-mode-new", "new", "New branch"))
        .child(tab("gwt-mode-existing", "existing", "Existing branch")))
      .child(v_flex().id("gwt-body").overflow_y_scrollbar().flex_1().min_h(0).pt(10)
        .when(this.mode === "new", (el) => el
          .child(div().pb(5).text_size(11.5).text_color(t.dim).child("Branch name"))
          .child(Input.new(this.nameInput).h(34).px(10).rounded(8).border_1()
            .border_color(this.focused === "name" ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
          .child(div().pt(10).pb(5).text_size(11.5).text_color(t.muted).child("Base"))
          .child(this.picker.render(t, this.branchName.trim(), this.busy))
          .when(Boolean(this.branchName.trim()) && this.picker.data && !this.picker.options(this.branchName.trim()).fresh,
            (e) => e.child(div().text_color(t.ansi3).child("This branch already exists. Use Existing branch or change the name."))))
        .when(this.mode === "existing", (el) => el
          .child(this.picker.render(t, pickedExisting?.branch, this.busy, existing)))
        .child(div().pt(10).pb(5).text_size(11.5).text_color(t.dim).child("Folder (optional)"))
        .child(Input.new(this.folderInput).h(34).px(10).rounded(8).border_1()
          .border_color(this.focused === "folder" ? t.accent : t.input).bg(t.background).text_size(12.5).text_color(t.foreground))
        .child(div().pt(4).w_full().min_w(0).truncate().text_size(11).text_color(t.dim).tooltip(previewPath).child(`Empty: ${previewPath}`))
        .child(h_flex().id("gwt-open").pt(10).gap(9).items_center().cursor_pointer()
          .on_click((_e, cx) => { this.open = !this.open; cx.notify(); })
          .child(div().size(15).flex_none().rounded(4).border_1().border_color(this.open ? t.accent : t.input)
            .when(this.open, (e) => e.bg(t.accent)).flex().items_center().justify_center()
            .when(this.open, (e) => e.child(svg(icon("check")).size(11).text_color(t.accent_foreground))))
          .child(div().text_color(t.foreground).child("Switch to the new space")))
        .when(Boolean(this.error), (el) => el.child(v_flex().id("gwt-error").w_full().min_w(0).mt(10).p(8).gap(3).rounded(8)
          .bg(t.ansi1 + "14").border_1().border_color(t.ansi1 + "44")
          .child(div().w_full().min_w(0).text_size(12).text_color(t.ansi1).child(this.error.summary))
          .when(Boolean(this.error.hint), (b) => b.child(div().w_full().min_w(0).text_size(11).text_color(t.muted).child(this.error.hint)))
          .when(Boolean(this.error.detail), (b) => b.child(div().id("gwt-error-more").pt(2).text_size(11).font_medium().text_color(t.accent).cursor_pointer()
            .hover((s) => s.opacity(0.85)).on_click(() => openErrorDialog(this.error, ctx)).child("Full output…"))))))
      .child(h_flex().flex_none().pt(12).gap(8).justify_end()
        .child(button("gwt-cancel", "Cancel", false, () => closeOverlay(p.overlay)))
        .child(button("gwt-ok", this.busy ? "Working…" : "Create", true, (_e, cx) => this.confirm(cx))));
  }
}
