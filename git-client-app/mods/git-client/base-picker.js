// Shared by Issues, PRs, Git and Spec Board. Edit the PowerMods Core client
// and run node tools/sync-core-client.mjs to update all four forms.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { worktrees } from "./core.js";

function label(b) {
  const name = b.remote ? b.remote + "/" + b.name : "Local · " + b.name;
  return [name, b.oid.slice(0, 8), b.highlight && "default", b.diff, b.offline && "cached"].filter(Boolean).join(" · ");
}

export class BasePicker {
  constructor(cx, repo, on) {
    this.repo = repo;
    this.on = on;
    this.search = InputState.new({ placeholder: "Filter branches…" });
    this.search.on("change", (_e, cx) => cx.notify());
    this.refresh(cx);
  }

  refresh(cx) {
    if (this.loading) return;
    this.data = this.picked = null;
    this.error = "";
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const service = worktrees();
        if (!service.bases) throw new Error("Update PowerMods Core to choose a base.");
        this.data = await service.bases(this.repo, this.on);
      } catch (e) { this.error = String(e.message ?? e); }
      this.loading = false;
      cx.notify();
    });
    cx.notify();
  }

  options(branch) {
    const all = this.data?.branches ?? [];
    const local = all.find((b) => b.ref === "refs/heads/" + branch);
    const matches = all.filter((b) => b.remote && b.name === branch);
    if (local?.upstream) {
      const peer = all.find((b) => b.ref === local.upstream);
      return { local, list: peer ? [peer] : [], missing: !peer };
    }
    if (local || matches.length) return { local, list: local ? [local, ...matches] : matches };
    return { fresh: true, list: all };
  }

  choice(branch) {
    if (!this.data || !branch) return null;
    const { local, list, fresh } = this.options(branch);
    const picked = this.picked;
    const item = list.find((b) => b.ref === picked?.ref && (fresh ? !picked.branch : picked.branch === branch))
      ?? (local && list.length === 1 && !list[0].offline ? list[0] : null);
    if (!item || (item.offline && !(picked?.ref === item.ref && picked.approved && picked.branch === (fresh ? null : branch)))) return null;
    return { ...item, mode: fresh ? "new" : "continue", branch, localOid: local?.oid, approved: !!item.offline };
  }

  render(t, branch, busy) {
    const action = (key, text, fn, selected = false, color = t.accent) =>
      div().id("wt-base-" + key).min_w(0).px(6).py(3).rounded(5).truncate().cursor_pointer()
        .text_color(color).tooltip(text).when(selected, (e) => e.bg(t.selected))
        .hover((e) => e.bg(t.hover)).on_click((_e, cx) => { if (!busy) fn(cx); }).child(text);
    const box = v_flex().w_full().min_w(0).flex_none().gap(4).text_size(11.5);
    if (this.loading) return box.child("Refreshing branches…");
    const refresh = action("refresh", "Refresh", (cx) => this.refresh(cx));
    if (!this.data) return box.child(this.error).child(refresh);
    const { list, fresh, missing } = this.options(branch);
    const choice = this.choice(branch);
    const title = fresh ? "Start from" : "Continue";
    const query = this.search.value().trim().toLowerCase();
    const items = list.filter((b) => !fresh || label(b).toLowerCase().includes(query))
      .sort((a, b) => Number(!!b.highlight) - Number(!!a.highlight) || (a.remote ?? "").localeCompare(b.remote ?? ""));
    const warning = this.data.offline.length ? "Offline: " + this.data.offline.join(", ") + ". Cached commits may be stale."
      : !this.data.remotes.length ? "No remote configured. Local commits only." : "";
    box.child(h_flex().items_center().gap(4)
      .child(div().flex_1().min_w(0).truncate().font_semibold().child(title + (choice ? " · " + label(choice) : " · Choose a branch")))
      .child(refresh));
    if (warning) box.child(div().text_color(t.ansi3 ?? t.muted).child(warning));
    if (missing) return box.child("Upstream missing. Refresh or check the branch configuration.");
    if (!fresh && list.length === 1 && choice && !choice.offline) return box;
    if (fresh) box.child(Input.new(this.search).h(26).px(6).rounded(5).border_1().border_color(t.border).bg(t.background));
    const scroll = v_flex().id("wt-base-list").w_full().h(fresh ? 96 : Math.min(96, items.length * 26 + 6))
      .flex_none().p(2).rounded(6).border_1().border_color(t.border).overflow_y_scrollbar();
    if (!items.length) scroll.child("No matching branches");
    for (const b of items.slice(0, 150)) {
      const selected = this.picked?.ref === b.ref && this.picked.branch === (fresh ? null : branch);
      scroll.child(action(b.ref, (selected ? "✓ " : "") + label(b), (cx) => {
        this.picked = { ref: b.ref, branch: fresh ? null : branch };
        cx.notify();
      }, selected, b.highlight ? t.accent : t.foreground).h(26).flex_none());
      if (selected && b.offline && !choice) box.child(action("offline", "Use cached " + label(b) + " anyway", (cx) => {
        this.picked.approved = true;
        cx.notify();
      }));
    }
    return box.child(scroll);
  }
}
