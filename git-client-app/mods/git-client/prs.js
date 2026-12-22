// Pull Requests section state, background refresh, overlay handoff, and shared row rendering
// for both the wide sidebar and the compact Branches tab.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, exec, openOverlay, readTextFile, shared, spaces, window as appWindow } from "herdr";
import { atEvent } from "./act.js";
import { menuFor, menuHeight } from "./git.js";
import { ago, samePath } from "./refs.js";
import { PROVIDERS, filterPrs, prQuickCounts, prStatusInfo, resolvePrTarget } from "./pr-providers.js";

const ROW_H = 40;
const REFRESH_MS = 60000;

const toEpochSeconds = (iso) => {
  const ms = Date.parse(String(iso ?? ""));
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : 0;
};

export function openPrPageOverlay(pr, allPrs, target, login, ctx) {
  if (!pr || !target?.repo || !ctx?.root) return;
  const prs = Array.isArray(allPrs) && allPrs.length ? allPrs : [pr];
  openOverlay({
    mod: "prs",
    kind: "dialog",
    width: 0.62,
    height: 0.85,
    props: {
      dialog: "page",
      number: pr.number,
      prs,
      where: {
        cwd: ctx.root,
        on: ctx.on ?? null,
        github: target.repo,
        repo: { main: ctx.root, on: ctx.on ?? null },
        jira: null,
        jiraKey: null,
      },
      login: login ?? null,
      avatars: [],
      tab: "description",
    },
  });
}

export class PullRequests {
  constructor(host) { this.host = host; }

  init(cx) {
    this.target = null;
    this.contextKey = null;
    this.list = [];
    this.login = null;
    this.loaded = false;
    this.loading = false;
    this.error = null;
    this.quickFilter = "all";
    this.seq = 0;
    this.prsModInstalled = false;

    cx.spawn(async (cx) => {
      const src = await readTextFile(`${appHome()}/mods/prs/main.js`).catch(() => null);
      this.prsModInstalled = Boolean(src);
      cx.notify();
    });

    this.startPolling(cx);
  }

  stopPolling() { this.poll?.cancel(); this.poll = null; }

  startPolling(cx) {
    if (this.poll || this.host.isSuspended?.()) return;
    this.poll = cx.timer.every(REFRESH_MS, (cx) => {
      if (this.host.isSuspended?.()) { this.stopPolling(); return; }
      if (this.host.off() || !this.target || !this.isSectionOpen() || appWindow()?.visible === false) return;
      this.reload(cx, { silent: true });
    });
  }

  canOpenPrsMod() {
    const disabled = shared("herdr-mods.disabled");
    return Boolean(this.prsModInstalled && !(Array.isArray(disabled) && disabled.includes("prs")));
  }

  spaceLink() {
    const h = this.host.history;
    const all = shared("space-links") ?? {};
    const active = spaces().find((s) => s.active);
    if (active && all[active.id]) return all[active.id];
    if (!h.root) return null;
    return Object.values(all).find((l) => l?.main && samePath(l.main, h.root) && (l.on ?? null) === (h.on ?? null)) ?? null;
  }

  syncTarget() {
    const h = this.host.history;
    const remotes = this.host.branches.data?.remotes ?? h.parsedRemotes ?? [];
    const target = h.root ? resolvePrTarget({ remotes, spaceLink: this.spaceLink() }) : null;
    const key = h.root ? `${h.context ?? ""}|${target?.provider ?? ""}|${target?.repo ?? ""}` : null;
    if (key !== this.contextKey) {
      this.contextKey = key;
      this.target = target;
      this.list = [];
      this.login = null;
      this.loaded = false;
      this.loading = false;
      this.error = null;
      this.quickFilter = "all";
      this.seq++;
    } else {
      this.target = target;
    }
    return this.target;
  }

  isSectionOpen() {
    return this.host.isWide()
      ? (!this.host.sidebarCollapsed?.() && Boolean(this.host.sidebar?.open?.prs))
      : Boolean(this.host.branches?.open?.prs);
  }

  ensureLoaded(cx) {
    this.syncTarget();
    if (!this.loaded && !this.loading && this.target) this.reload(cx, { force: true });
  }

  reload(cx, { force = false, silent = false } = {}) {
    const target = this.syncTarget();
    const h = this.host.history;
    if (!target || !h.root) return;
    if (this.loading && !force) return;
    const provider = PROVIDERS[target.provider];
    if (!provider) return;

    const seq = ++this.seq;
    const contextKey = this.contextKey;
    const root = h.root, on = h.on ?? null;
    const showLoading = !silent || !this.loaded;
    if (showLoading) {
      this.loading = true;
      this.error = null;
    }

    cx.spawn(async (cx) => {
      if (showLoading) cx.notify();
      try {
        const res = await provider.list(target, exec, { cwd: root, on });
        if (this.seq !== seq || this.contextKey !== contextKey) return;
        this.list = res.prs ?? [];
        this.login = res.login ?? null;
        this.loaded = true;
        this.error = null;
      } catch (e) {
        if (this.seq !== seq || this.contextKey !== contextKey) return;
        if (!silent || !this.loaded) this.error = String(e?.message ?? e);
      } finally {
        if (this.seq === seq && this.contextKey === contextKey) {
          this.loading = false;
          cx.notify();
        }
      }
    });
  }

  openPr(pr, cx) {
    const target = this.target, ctx = this.host.ctx();
    if (!pr || !target) return;
    if (this.canOpenPrsMod() && target.provider === "github" && ctx?.root) {
      openPrPageOverlay(pr, this.list, target, this.login, ctx);
      return;
    }
    if (/^https?:\/\/[^\s]+$/i.test(pr.url ?? "")) cx.open_url(pr.url);
  }

  createPr(cx) {
    const target = this.target, h = this.host.history;
    if (!target || !h.root) return;
    const provider = PROVIDERS[target.provider];
    if (!provider) return;
    const branch = h.current ?? null;
    const root = h.root, on = h.on ?? null;
    cx.spawn(async (cx) => {
      try {
        await provider.createWeb(target, branch, exec, { cwd: root, on });
      } catch {
        const url = provider.compareUrl(target.repo, branch);
        if (/^https?:\/\/[^\s]+$/i.test(url)) cx.open_url(url);
      }
    });
  }

  menu(pr, e) {
    const ctx = this.host.ctx();
    if (!ctx || !this.target || !pr) return;
    const target = {
      kind: "pr",
      pr,
      target: this.target,
      hasPrsMod: this.canOpenPrsMod(),
      allPrs: this.list,
      login: this.login,
    };
    const items = menuFor(target, ctx);
    openOverlay({
      mod: "git-client",
      kind: "popup",
      at: atEvent(e),
      width: 248,
      height: menuHeight(items),
      props: { role: "menu", target, ctx },
    });
  }

  filtered(filterText = "") {
    return filterPrs(this.list, { quickFilter: this.quickFilter, query: filterText });
  }

  headerCount(filterText = "") {
    if (!this.loaded) return this.loading ? "…" : "·";
    return this.filtered(filterText).length;
  }

  pill(text, color, bg = null, tip = null) {
    const el = div().flex_none().px(4).rounded(4).text_size(9.5).text_color(color)
      .when(Boolean(bg), (e) => e.bg(bg))
      .when(!bg, (e) => e.border_1().border_color(color + "44"))
      .child(text);
    return tip ? el.tooltip(tip) : el;
  }

  renderQuickFilter(t, idPrefix, cx, indent = null) {
    const counts = prQuickCounts(this.list);
    const items = [
      { id: "all", label: "All", count: counts.all },
      { id: "mine", label: "Mine", count: counts.mine },
      { id: "review", label: "Review", count: counts.review },
    ];
    return h_flex().flex_none().pl(indent ?? 10).pr(10).pt(2).pb(4).gap(4).items_center()
      .children(items.map((it) => {
        const active = this.quickFilter === it.id;
        return h_flex().id(`${idPrefix}-qf-${it.id}`).h(20).px(7).gap(4).items_center().rounded(5).cursor_pointer()
          .text_size(10.5)
          .bg(active ? t.accent + "22" : t.raised)
          .border_1().border_color(active ? t.accent + "66" : t.border)
          .text_color(active ? t.accent : t.muted)
          .hover((s) => s.bg(active ? t.accent + "2a" : t.hover).text_color(t.foreground))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.quickFilter = it.id;
            cx.notify();
          })
          .child(it.label)
          .child(div().text_size(9.5).text_color(active ? t.accent : t.dim).child(String(it.count)));
      }));
  }

  renderRow(pr, i, t, idPrefix, cx, indent = null) {
    const info = prStatusInfo(pr);
    const dotColor = info.tone === "draft" ? t.dim
      : info.tone === "fail" ? t.ansi1
      : info.tone === "ready" ? t.ansi2
      : t.accent;
    const author = pr.author?.login ?? "unknown";
    const metaText = `${author} · ${pr.headRefName} → ${pr.baseRefName}`;
    const tip = `#${pr.number} ${pr.title} · by ${author} (${pr.headRefName} → ${pr.baseRefName}) · Right-click for actions`;

    const reviewColors = {
      draft: [t.dim, null],
      approved: [t.ansi2, t.ansi2 + "1c"],
      changes: [t.ansi1, t.ansi1 + "1c"],
      review: [t.accent, t.accent + "1c"],
    };
    const ciColors = {
      pass: [t.ansi2, t.ansi2 + "1c"],
      fail: [t.ansi1, t.ansi1 + "1c"],
      pending: [t.blocked ?? t.ansi3, (t.blocked ?? t.ansi3) + "1c"],
    };

    return h_flex().id(`${idPrefix}-row-${i}`).h(ROW_H).flex_none().pl(indent ?? 10).pr(8).gap(7).items_center().rounded(6).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => this.openPr(pr, cx))
      .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.menu(pr, e); })
      .child(div().size(indent == null ? 8 : 13).flex_none().flex().items_center().justify_center().child(div().size(8).rounded(4).bg(dotColor)))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(5).items_center()
          .child(div().flex_none().text_size(11).text_color(dotColor).child(`#${pr.number}`))
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(pr.title)))
        .child(h_flex().gap(5).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(metaText))
          .when(Boolean(info.reviewPill), (e) => {
            const [c, bg] = reviewColors[info.reviewPill.kind];
            return e.child(this.pill(info.reviewPill.text, c, bg, info.reviewPill.tip));
          })
          .when(Boolean(info.ciPill), (e) => {
            const [c, bg] = ciColors[info.ciPill.kind];
            return e.child(this.pill(info.ciPill.text, c, bg, info.ciPill.tip));
          })
          .child(div().flex_none().text_size(10).text_color(t.dim).child(ago(toEpochSeconds(pr.updatedAt))))));
  }

  // indent: where the rows start (the sidebar lines them up under its section icons).
  renderBody(t, filterText, idPrefix, cx, indent = null) {
    const text = (pl) => div().pl(indent == null ? pl : indent + 4).pr(8).py(4).text_size(11);
    const shown = this.filtered(filterText);
    return v_flex().w_full().pb(6)
      .when(this.loading && !this.loaded, (e) => e.child(text(14).text_color(t.dim).child("Loading pull requests…")))
      .when(Boolean(this.error), (e) => e.child(v_flex().pl(indent == null ? 12 : indent + 4).pr(12).py(6).gap(6)
        .child(div().text_size(11).text_color(t.ansi1).child(this.error))
        .child(h_flex().gap(6).items_center()
          .child(div().id(`${idPrefix}-retry`).px(8).py(3).rounded(5).border_1().border_color(t.border).bg(t.raised)
            .text_size(11).text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => this.reload(cx, { force: true }))
            .child("Retry")))))
      .when(this.loaded && !this.error && this.list.length === 0, (e) =>
        e.child(text(22).text_color(t.muted).child("No open pull requests")))
      .when(this.loaded && !this.error && this.list.length > 0, (e) => e
        .child(this.renderQuickFilter(t, idPrefix, cx, indent))
        .when(shown.length === 0, (el) => el.child(text(22).text_color(t.muted).child("No matching pull requests")))
        .children(shown.map((pr, i) => this.renderRow(pr, i, t, idPrefix, cx, indent))));
  }
}
