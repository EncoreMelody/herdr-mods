// The right-click menu, opened as a popup at the pointer with props
// { role: "menu", target, ctx }. Styled like Herdr's own menu.
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, notify, theme, run, shared } from "herdr";
import { menuFor } from "./git.js";
import { perform, openDialog, showTab, showFile, showSubmodule, openWorktree, showWorktree, openMergeTool, applyStashFiles, showStashFiles, showCompare, showBranchFilter } from "./act.js";
import { openPrPageOverlay } from "./prs.js";

// A glyph of this mod, or another mod's icon by its path.
export const icon = (name) => (name.includes("/") ? name : `mods/git-client/icons/${name}.svg`);

export class Menu {
  init(cx) {
    const { target, ctx } = props();
    const disabled = shared("herdr-mods.disabled");
    const vrEnabled = !(Array.isArray(disabled) && disabled.includes("visual-review"));
    this.items = menuFor(target, { ...ctx, vrEnabled });
    this.at = -1;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  choose(i, cx) {
    const it = this.items[i], { overlay, ctx } = props();
    if (!it || it.separator || this.busy) return;
    const a = it.action;
    if (a.type === "newTab") {
      closeOverlay(overlay);
      run("tab.new", { folder: a.folder, ...(a.argv ? { name: a.name, argv: a.argv } : {}) });
    } else if (a.type === "openUrl") {
      closeOverlay(overlay);
      cx.open_url(a.url);
    } else if (a.type === "openFile") {
      closeOverlay(overlay);
      cx.open_url(`file:///${`${ctx.root}/${a.path}`.replace(/\\/g, "/").replace(/^\/+/, "")}`);
    } else if (a.type === "copy") {
      cx.write_to_clipboard(a.text);
      closeOverlay(overlay);
      notify({ title: "Copied", body: a.text, level: "success", timeout: 2000 });
    } else if (a.type === "openWorktree") {
      closeOverlay(overlay);
      openWorktree(a.path, ctx.on);
    } else if (a.type === "stashChooseFiles") {
      closeOverlay(overlay);
      showStashFiles(a.hash, ctx.root, ctx.on);
    } else if (a.type === "stashApplyFiles") {
      // Runs here, then closes: a closed popup's tasks would be cancelled.
      this.busy = i;
      cx.spawn(async (cx) => { await applyStashFiles(a.stash, a.paths, ctx); closeOverlay(overlay); cx.notify(); });
    } else if (a.type === "mergeTool") {
      // Runs here, then closes: a closed popup's tasks would be cancelled.
      this.busy = i;
      cx.spawn(async (cx) => { await openMergeTool(a.paths, ctx); closeOverlay(overlay); cx.notify(); });
    } else if (a.type === "showWorktree") {
      closeOverlay(overlay);
      showWorktree(a.path, ctx.root, ctx.on);
    } else if (a.type === "openSubmodule") {
      closeOverlay(overlay);
      showSubmodule(ctx.root, a.path, ctx.on);
    } else if (a.type === "fileView") {
      closeOverlay(overlay);
      showFile(a.path, a.mode);
    } else if (a.type === "showChanges") {
      closeOverlay(overlay);
      showTab("changes");
    } else if (a.type === "compareCommits") {
      closeOverlay(overlay);
      showCompare(a.a, a.b, ctx?.root ?? null, ctx?.on ?? null);
    } else if (a.type === "filterBranch") {
      closeOverlay(overlay);
      showBranchFilter(a.name, ctx?.root ?? null, ctx?.on ?? null);
    } else if (a.type === "openPrDialog") {
      closeOverlay(overlay);
      openPrPageOverlay(a.pr, a.allPrs, a.target, a.login, ctx);
    } else if (a.type === "filterPrBranch") {
      closeOverlay(overlay);
      const ref = ctx?.branches?.includes(a.branch) ? a.branch : (a.remote ? `${a.remote}/${a.branch}` : a.branch);
      showBranchFilter(ref, ctx?.root ?? null, ctx?.on ?? null);
    } else if (a.type === "visualReview") {
      closeOverlay(overlay);
      run("tab.new", { name: "Visual Review", mod: "visual-review", props: { cwd: ctx.root, on: ctx.on ?? null, selection: a.selection } });
    } else if (a.type === "pull") {
      // Uses explicit menu mode when chosen (right-click Pull), else the Pull setting.
      const fallback = ["config", "ff-only", "rebase", "merge"].includes(shared("git-client.pull")) ? shared("git-client.pull") : "config";
      const mode = ["config", "ff-only", "rebase", "merge"].includes(a.mode) ? a.mode : fallback;
      this.busy = i;
      cx.spawn(async (cx) => { await perform(a, { mode }, ctx); closeOverlay(overlay); cx.notify(); });
    } else if (openDialog(a, ctx)) {
      closeOverlay(overlay);
    } else {
      // Runs here, then closes: a closed popup's tasks would be cancelled.
      this.busy = i;
      cx.spawn(async (cx) => { await perform(a, {}, ctx, { quiet: a.type.endsWith("Hunk") || a.type === "stage" || a.type === "unstage" }); closeOverlay(overlay); cx.notify(); });
    }
    cx.notify();
  }

  move(step) {
    const n = this.items.length;
    for (let k = 1; k <= n; k++) {
      const i = (this.at + step * k + n * 2) % n;
      if (!this.items[i].separator) { this.at = i; return; }
    }
  }

  render(cx) {
    const t = theme();
    return v_flex().id("git-client-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.move(1);
        else if (e.key === "up") this.move(-1);
        else if (e.key === "enter") this.choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(this.items.map((it, i) => {
        const danger = /^(delete|discard|remove|stashDrop|forcePush|prClose)/.test(it.action?.type ?? "");
        return it.separator
          ? div().mx(7).my(4).h(1).flex_none().bg(t.border)
          : h_flex().id(`gm-${i}`).h(30).flex_none().px(8).gap(9).rounded(7).items_center().cursor_pointer()
            .text_color(danger ? t.ansi1 : t.foreground)
            .when(i === this.at || this.busy === i, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.choose(i, cx))
            // An agent's own icon keeps its colors when it isn't drawn tinted.
            .child(it.image ? image(it.icon).size(14).flex_none() : svg(icon(it.icon)).size(14).flex_none().text_color(danger ? t.ansi1 : t.muted))
            .child(div().flex_1().min_w(0).truncate().child(this.busy === i ? "Working…" : it.label));
      }));
  }
}
