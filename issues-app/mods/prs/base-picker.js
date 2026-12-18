// Shared by Issues, PRs, Git and Spec Board. Edit the PowerMods Core client
// and run node tools/sync-core-client.mjs to update all four forms.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { settings } from "herdr";
import { worktrees } from "./core.js";

const icon = (name, color, size = 13) =>
  svg("mods/workspace-chrome/" + name + ".svg").size(size).flex_none().text_color(color);
const shortName = (b) => b.name.slice(b.name.lastIndexOf("/") + 1);
const source = (b) => b.remote ?? "Local";
const fullName = (b) => b.remote ? b.remote + "/" + b.name : b.name;
const detail = (b) => [fullName(b), b.oid, b.diff, b.note].filter(Boolean).join("\n");

// Group by the actual remote, including when a branch name itself has slashes.
// A query can find a branch on another remote without first changing tabs.
function groupsFor(list, query) {
  const groups = new Map();
  for (const b of list) {
    const key = b.remote ?? null;
    if (!groups.has(key)) groups.set(key, { key, items: [] });
    if (!query || fullName(b).toLowerCase().includes(query) || b.oid.startsWith(query)) {
      const items = groups.get(key).items;
      if (b.highlight || b.ref === "HEAD") items.unshift(b);
      else items.push(b);
    }
  }
  const rank = (g) => g.key === "origin" ? 0 : g.key === null ? 2 : 1;
  return [...groups.values()].sort((a, b) => rank(a) - rank(b));
}

function branchCard(t, b, pick, showSource) {
  const slash = b.name.lastIndexOf("/");
  const scope = slash < 0 ? "" : b.name.slice(0, slash);
  const status = b.disabled ? "In use" : b.offline ? "Cached" : b.diff ? "Differs" : b.highlight ? "Default" : "";
  const color = b.disabled ? t.muted : b.offline || b.diff ? t.ansi3 : t.accent;
  return h_flex().id("wt-ref-" + b.ref).flex_1().min_w(0).h(43).gap(8).px(9).items_center()
    .border_1().border_color(t.border).rounded(7).bg(t.background).tooltip(detail(b))
    .when(b.disabled, (e) => e.opacity(0.55))
    .when(!b.disabled, (e) => e.cursor_pointer().hover((st) => st.bg(t.hover).border_color(t.accent))
      .on_click((_e, cx) => pick(b, cx)))
    .child(icon(showSource ? (b.remote ? "server" : "monitor") : "git-branch", b.highlight ? t.accent : t.muted, 15))
    .child(v_flex().flex_1().min_w(0).gap(1)
      .child(div().truncate().text_size(12).font_medium().text_color(t.foreground).child(showSource ? source(b) : shortName(b)))
      .child(h_flex().items_center().gap(6).text_size(10.5).text_color(t.muted)
        .child(div().flex_none().font_family("Menlo").child(b.oid.slice(0, 8)))
        .when(Boolean(scope || showSource), (e) => e.child(div().truncate().text_color(t.dim).child("· " + (showSource ? b.name : scope))))))
    .when(Boolean(status), (e) => e.child(div().flex_none().text_size(10.5).font_medium().text_color(color).child(status)));
}

export class BasePicker {
  constructor(cx, repo, on) {
    this.repo = repo;
    this.on = on;
    this.limit = 60;
    this.width = 440;
    this.search = InputState.new({ placeholder: "Filter branches…" });
    this.search.on("change", (_e, cx) => { this.limit = 60; cx.notify(); });
    this.search.on("focus", (_e, cx) => { this.filterFocus = true; cx.notify(); });
    this.search.on("blur", (_e, cx) => { this.filterFocus = false; cx.notify(); });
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

  selected(branch, options = this.options(branch)) {
    const { local, list, fresh } = options;
    const picked = this.picked;
    if (picked && picked.branch === (fresh ? null : branch)) {
      const item = list.find((b) => b.ref === picked.ref);
      if (item) return item;
    }
    return local && list.length === 1 && !list[0].offline ? list[0] : null;
  }

  choice(branch) {
    if (!this.data || !branch) return null;
    const options = this.options(branch);
    const item = this.selected(branch, options);
    if (!item || (item.offline && !this.picked?.approved)) return null;
    return { ...item, mode: options.fresh ? "new" : "continue", branch, localOid: options.local?.oid, approved: !!item.offline };
  }

  reset() {
    this.picked = null;
    this.active = undefined;
    this.limit = 60;
    this.search.set_value("");
  }

  // Use one column in a narrow sidebar. Row heights keep the surrounding
  // form stable when a repository has hundreds of branches.
  grid(t, items, pick, showSource, key) {
    if (!items.length) return div().py(10).text_color(t.muted).child("No matching branches");
    const columns = this.width < 390 ? 1 : 2;
    const count = Math.min(items.length, this.limit);
    const visibleRows = this.width < 465 && columns === 2 ? 2 : 3;
    const height = Math.min(visibleRows, Math.ceil(count / columns)) * 49 - 6;
    const rows = v_flex().id("wt-grid-" + key).w_full().h(height).flex_none().gap(6).overflow_y_scrollbar();
    for (let i = 0; i < count; i += columns) {
      const row = h_flex().w_full().min_w(0).h(43).flex_none().gap(6)
        .child(branchCard(t, items[i], pick, showSource));
      if (columns === 2 && count > 1) {
        row.child(items[i + 1] ? branchCard(t, items[i + 1], pick, showSource) : div().flex_1());
      }
      rows.child(row);
    }
    if (count < items.length) rows.child(div().id("wt-more").flex_none().py(6).cursor_pointer()
      .text_color(t.accent).on_click((_e, cx) => { this.limit += 60; cx.notify(); }).child("Show more branches"));
    return rows;
  }

  browser(t, box, list, pick, refresh) {
    const query = this.search.value().trim().toLowerCase();
    const groups = groupsFor(list, query);
    const active = groups.find((g) => g.key === this.active && g.items.length)
      ?? groups.find((g) => g.items.length);
    const tabs = h_flex().min_w(0).gap(3).flex_wrap().items_center();
    for (const group of groups) {
      const { key, items } = group;
      const selected = active === group;
      const color = selected ? t.accent : t.muted;
      tabs.child(h_flex().id("wt-source-" + (key === null ? "local" : "remote-" + key))
        .items_center().gap(5).px(7).h(26).rounded(6).min_w(0).text_color(color)
        .when(selected, (e) => e.bg(t.selected).font_semibold())
        .when(!items.length, (e) => e.opacity(0.55))
        .when(items.length > 0, (e) => e.cursor_pointer().hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => { this.active = key; this.limit = 60; cx.notify(); }))
        .child(icon(key ? "server" : "monitor", color))
        .child(div().max_w(120).truncate().tooltip(key ?? "Local").child(key ?? "Local"))
        .child(div().text_size(10.5).text_color(selected ? t.accent : t.dim).child(String(items.length))));
    }
    const filter = h_flex().h(26).min_w(0).gap(6).px(7).items_center().rounded(6)
      .bg(t.background).border_1().border_color(this.filterFocus ? t.accent : t.border)
      .child(icon("search", t.muted, 12))
      .child(Input.new(this.search).min_w(0).flex_1().h_full().text_size(11.5))
      .when(Boolean(query), (e) => e.child(div().id("wt-clear").cursor_pointer()
        .on_click((_e, cx) => { this.search.set_value(""); cx.notify(); }).child(icon("x", t.muted, 12))));
    const controls = h_flex().gap(8).items_center().min_w(0);
    if (this.width < 390 || groups.length > (this.width >= 485 ? 3 : 2)) {
      box.child(tabs);
      controls.child(filter.flex_1());
    } else {
      controls.child(tabs.flex_1()).child(filter.w(145));
    }
    return box.child(controls.child(refresh))
      .child(this.grid(t, active?.items ?? [], pick, false, (active?.key ?? "") + ":" + query));
  }

  render(t, branch, busy, existing = null) {
    const action = (id, text, fn) => div().id("wt-" + id).flex_none().py(4).text_color(t.accent)
      .cursor_pointer().hover((e) => e.opacity(0.8)).on_click((_e, cx) => {
        if (!busy) { fn(cx); cx.notify(); }
      }).child(text);
    const box = v_flex().id("wt-base").w_full().min_w(0).flex_none().gap(7).text_size(11.5)
      .on_size_change(({ width }, cx) => {
        const measured = Math.round(width / (settings().zoom || 1));
        if (measured > 0 && measured !== this.width) { this.width = measured; cx.notify(); }
      });
    if (this.loading) return box.child(h_flex().items_center().gap(6).h(26).text_color(t.muted)
      .child(icon("spinner", t.accent).spin(900)).child("Refreshing branches…"));
    const refresh = action("refresh", "Refresh", (cx) => {
      existing?.select(null);
      this.refresh(cx);
    });
    if (!this.data) return box.child(this.error).child(refresh);
    if (this.data.offline.length) box.child(div().text_color(t.ansi3)
      .child("Offline: " + this.data.offline.join(", ") + ". Cached commits may be stale."));
    else if (!this.data.remotes.length) box.child(div().text_color(t.muted).child("No remote configured. Local commits only."));

    if (existing && !branch) {
      return this.browser(t, box, existing.items, (b, cx) => {
        if (busy) return;
        existing.select(b);
        this.picked = b.remote && !b.localExists ? { ref: b.ref, branch: b.name } : null;
        cx.notify();
      }, refresh);
    }

    const options = this.options(branch);
    const { list, fresh, missing } = options;
    const change = action("change", "Change", () => {
      this.picked = null;
      existing?.select(null);
    });
    const pick = (b, cx) => {
      if (busy) return;
      this.picked = { ref: b.ref, branch: fresh ? null : branch };
      cx.notify();
    };
    const selected = this.selected(branch, options);
    if (!selected && fresh) return this.browser(t, box, list, pick, refresh);
    if (!selected) {
      box.child(h_flex().items_center().gap(10)
        .child(div().flex_1().text_color(t.muted).child(missing ? "Upstream missing. Check branch settings." : "Continue from"))
        .when(Boolean(existing), (e) => e.child(change)).child(refresh));
      if (!missing) box.child(this.grid(t, list, pick, true, "continue"));
      return box;
    }

    const scope = selected.name.split("/").slice(0, -1).join("/");
    const pending = selected.offline && !this.picked?.approved;
    const summary = h_flex().min_w(0).items_center().gap(8).px(9).py(5).rounded(7)
      .border_1().border_color(pending ? t.ansi3 : t.border).bg(t.background).tooltip(detail(selected))
      .child(icon(pending ? "clock" : "circle-check", pending ? t.ansi3 : t.accent, 15))
      .child(v_flex().min_w(0).flex_1().gap(1)
        .child(div().truncate().font_semibold().text_color(t.foreground).child(shortName(selected)))
        .child(div().truncate().text_size(10.5).text_color(t.muted)
          .child([source(selected), selected.oid.slice(0, 8), selected.offline && "Cached", scope].filter(Boolean).join(" · "))))
      .when(Boolean(existing || this.picked?.ref === selected.ref), (e) => e.child(change))
      .child(refresh);
    box.child(summary);
    if (selected.diff) box.child(div().text_color(t.ansi3).child(selected.diff === "upstream missing" ? "Upstream missing" : "Local commit " + selected.diff));
    if (pending) box.child(action("offline", "Use cached commit " + selected.oid.slice(0, 8) + " anyway", () => {
      this.picked.approved = true;
    }));
    return box;
  }
}
