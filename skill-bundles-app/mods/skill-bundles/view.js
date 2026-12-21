// The views of the mod: the master-detail panel (Dock panel, pane or dialog) and the status bar item.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, h_resizable, resizable_panel } from "gpui-base";
import { closeOverlay } from "herdr";
import { fill } from "./text.js";
import { STATES, toLink, formatTokens, formatBytes } from "./status.js";
import { ICON, MONO, tint, stop, stateColor, dialogId, ownDialog, button, iconButton, pill, badge, chip, checkBox, field } from "./ui.js";
import { detailView } from "./detail.js";

function dialogKeys(el, handle, m) {
  return el.track_focus(handle)
    .on_mouse_down("left", () => { if (dialogId()) handle.focus(); })
    .on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      if (m?.bundleFilterOpen) { m.a.closeBundleFilter(cx); cx.stop_propagation(); return; }
      if (m?.channelOpen) { m.a.toggleChannel(cx); cx.stop_propagation(); return; }
      const id = dialogId();
      if (id) { closeOverlay(id); cx.stop_propagation(); }
    });
}

function message(t, title, hint, { detail = null, buttons = [], spin = false, s } = {}) {
  return v_flex().flex_1().min_h(0).items_center().justify_center().gap(10).p(24)
    .child(h_flex().gap(8).items_center()
      .when(spin, (e) => e.child(svg(ICON("spinner")).size(16).spin(900).text_color(t.accent)))
      .child(div().text_size(14).font_medium().child(title)))
    .when(Boolean(hint), (e) => e.child(div().max_w(420).text_center().text_size(12).text_color(t.muted).child(hint)))
    .when(Boolean(detail), (e) => e.child(div().max_w(480).w_full().p(10).rounded(8).bg(t.raised).border_1().border_color(t.border)
      .text_size(11).font_family(MONO(s)).text_color(t.ansi1).child(detail)))
    .when(buttons.length > 0, (e) => e.child(h_flex().gap(8).flex_wrap().justify_center().children(buttons)));
}

function segTab(t, id, label, active, onClick, { count = 0 } = {}) {
  return h_flex().id(id).h(24).px(10).gap(5).flex_none().items_center().rounded(6).text_size(12).cursor_pointer()
    .when(active, (e) => e.bg(tint(t.accent, "24")).border_1().border_color(tint(t.accent, "66")))
    .text_color(active ? t.accent : t.muted)
    .hover((x) => x.bg(active ? tint(t.accent, "30") : t.hover).text_color(active ? t.accent : t.foreground))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(label)
    .when(count > 0, (e) => e.child(div().px(5).h(15).flex().items_center().rounded(8).bg(t.ansi1).text_size(10).font_medium().text_color(t.solid_foreground).child(String(count))));
}

function channelButton(t, m) {
  if (m.cat.state !== "ready") return null;
  const ch = m.cat.channel;
  if (!ch?.shortLabel) return null;
  const warn = Boolean(ch.missingBranch);
  const nonDefault = !ch.isDefault;
  const color = warn ? t.ansi3 : nonDefault ? t.accent : t.muted;
  const border = warn ? t.ansi3 : nonDefault ? tint(t.accent, "66") : t.border;
  const bg = m.channelOpen ? tint(t.accent, "24") : warn ? tint(t.ansi3, "18") : nonDefault ? tint(t.accent, "18") : t.raised;
  const summary = ch.isDefault
    ? fill(m.str.channelTooltip, { channel: ch.label })
    : fill(m.str.channelTooltipNonDefault, { channel: ch.label, default: ch.defaultLabel || ch.defaultBranch || "default" });
  const tip = `${summary}\n${m.cat.own ? m.str.channelOwnTip : m.str.channelSwitchTip}`;
  return h_flex().id("sb-channel").h(22).px(7).gap(5).flex_none().items_center().rounded(6).text_size(11.5).cursor_pointer()
    .border_1().border_color(m.channelOpen ? t.accent : border).bg(bg).text_color(color)
    .hover((x) => x.bg(tint(nonDefault || warn ? color : t.accent, "26")).text_color(t.foreground))
    .tooltip(tip)
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); m.a.toggleChannel(cx); })
    .child(svg(ICON("branch")).size(12).flex_none())
    .child(div().max_w(130).truncate().child(ch.shortLabel))
    .child(svg(ICON("chevron-down")).size(11).flex_none());
}

function channelRow(t, m, { id, name, branch, desc, isDefault, active, readOnly, forceClick = false }) {
  const busy = Boolean(m.job);
  const clickable = !readOnly && !busy && (!active || forceClick);
  return h_flex().id(id).min_h(28).px(10).py(4).gap(8).items_center().rounded(6)
    .when(active, (e) => e.bg(tint(t.accent, "1c")))
    .when(clickable, (e) => e.cursor_pointer().hover((x) => x.bg(t.hover))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); m.a.switchChannel(isDefault ? null : branch, cx); }))
    .child(div().w(14).flex_none().text_size(11.5).font_medium().text_color(active ? t.accent : t.dim).child(active ? "✓" : ""))
    .child(v_flex().flex_1().min_w(0).gap(1)
      .child(h_flex().gap(6).items_center().min_w(0)
        .child(div().truncate().text_size(12).font_medium().text_color(active ? t.accent : t.foreground).child(name))
        .when(branch && branch !== name, (e) => e.child(badge(t, branch, t.muted)))
        .when(isDefault, (e) => e.child(badge(t, m.str.channelDefault, t.ansi2))))
      .when(Boolean(desc), (e) => e.child(div().truncate().text_size(10.5).text_color(t.muted).child(desc))));
}

function channelPicker(t, m, s) {
  if (!m.channelOpen || m.cat.state !== "ready") return null;
  const ch = m.cat.channel;
  const own = m.cat.own;
  const dirtyOwn = Boolean(own && m.cat.ref?.problem === "dirty");
  const hasChannels = ch.channels.length > 0;
  const branchesList = hasChannels ? ch.otherBranches : (ch.allBranches ?? ch.remoteBranches);
  const expanded = !hasChannels || m.showOtherBranches;
  const q = (m.branchQueryText ?? "").toLowerCase();
  const filteredBranches = q ? branchesList.filter((b) => b.toLowerCase().includes(q)) : branchesList;

  return v_flex().flex_none().px(12).py(8).gap(6).bg(t.surface).border_b(1).border_color(t.border)
    .child(h_flex().gap(8).items_center()
      .child(m.fetchingChannels
        ? svg(ICON("spinner")).size(13).spin(900).text_color(t.accent)
        : svg(ICON("branch")).size(13).text_color(t.accent))
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().child(fill(m.str.channelTitle, { slug: m.cat.slug })))
      .when(m.fetchingChannels, (e) => e.child(div().text_size(10.5).text_color(t.dim).child(m.str.fetchingBranches)))
      .when(m.canOpenGit && Boolean(m.cat.dir), (e) => e.child(button(t, "sb-channel-git", m.str.openInGit, (cx) => m.a.openInGit(cx), { h: 21, icon: "branch", tip: m.str.openInGitTip })))
      .when(Boolean(m.cat.dir), (e) => e.child(iconButton(t, "sb-channel-folder", "folder", m.str.openFolder, (cx) => m.a.openFolder(m.cat.dir, cx))))
      .child(iconButton(t, "sb-channel-close", "close", m.str.close ?? "Close", (cx) => m.a.toggleChannel(cx))))
    .when(Boolean(m.cat.dir), (e) => e.child(div().truncate().text_size(10.5).font_family(MONO(s)).text_color(t.dim).tooltip(m.cat.dir).child(m.cat.dir)))
    .when(own, (e) => e.child(div().text_size(11).text_color(dirtyOwn ? t.ansi3 : t.muted).child(dirtyOwn ? m.str.channelOwnDirty : m.str.channelOwnHint)))
    .when(hasChannels, (e) => e.child(v_flex().gap(2)
      .children(ch.channels.map((c, i) => channelRow(t, m, {
        id: `sb-ch-${i}`,
        name: c.name,
        branch: c.branch,
        desc: c.description,
        isDefault: c.isDefault || c.branch === ch.defaultBranch,
        active: ch.activeBranch === c.branch,
        readOnly: dirtyOwn,
        forceClick: Boolean(ch.missingBranch),
      })))))
    .when(branchesList.length > 0, (e) => e.child(v_flex().gap(4)
      .when(hasChannels, (x) => x.child(h_flex().id("sb-ch-other-toggle").h(22).px(4).gap(5).items_center().rounded(5).cursor_pointer()
        .text_size(11).text_color(t.muted).hover((h) => h.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); m.a.toggleOtherBranches(cx); })
        .child(svg(ICON(expanded ? "chevron-down" : "chevron-right")).size(12))
        .child(fill(m.str.channelOtherBranches, { n: branchesList.length }))))
      .when(expanded, (x) => x.child(v_flex().gap(4)
        .when(branchesList.length > 6, (f) => f.child(field(t, m.branchQuery, "search", null, (cx) => m.a.toggleChannel(cx))))
        .child(v_flex().id("sb-br-list").w_full().max_h(200).overflow_y_scrollbar().gap(2)
          .when(filteredBranches.length === 0, (n) => n.child(div().px(10).py(6).text_size(11).text_color(t.dim).child(m.str.noBranchesMatch)))
          .children(filteredBranches.map((b, i) => channelRow(t, m, {
            id: `sb-br-${i}`,
            name: b,
            branch: b,
            desc: "",
            isDefault: !hasChannels && b === ch.defaultRemoteBranch,
            active: ch.activeBranch === b,
            readOnly: dirtyOwn,
            forceClick: Boolean(ch.missingBranch),
          }))))))));
}

function header(t, m) {
  const reading = m.cat.fetching || m.cat.state === "cloning";
  const project = m.proj.state === "ready" ? m.proj.name : "";
  const chBtn = channelButton(t, m);
  return h_flex().h(40).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border)
    .child(svg(ICON("bundles")).size(16).text_color(t.accent))
    .child(div().flex_none().font_medium().child(m.str.title))
    .child(h_flex().gap(2).p(2).rounded(7).bg(t.surface).border_1().border_color(t.border)
      .child(segTab(t, "sb-tab-project", m.str.tabProject, m.tab === "project" && !m.subMode, (cx) => m.a.tab("project", cx), { count: m.pending }))
      .child(segTab(t, "sb-tab-catalog", m.str.tabCatalog, m.tab === "catalog" && !m.subMode, (cx) => m.a.tab("catalog", cx))))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(project))
    .when(Boolean(chBtn), (e) => e.child(chBtn))
    .child(iconButton(t, "sb-fetch", "refresh", m.str.fetch, (cx) => m.a.reload(cx), { spin: reading }))
    .child(iconButton(t, "sb-settings", "settings", m.str.openSettings, () => m.a.settings()))
    .when(Boolean(ownDialog()), (e) => e.child(iconButton(t, "sb-close", "close", m.str.close ?? "Close", () => closeOverlay(ownDialog()))));
}

function catalogLine(t, m) {
  if (m.cat.state !== "ready") return null;
  const c = m.cat;
  const p = m.proj.state === "ready" ? m.proj : null;
  const notes = [];
  if (c.channel?.missingBranch) notes.push([t.ansi3, fill(m.str.channelMissing, { branch: c.channel.missingBranch })]);
  if (c.ref?.branch) notes.push([t.accent, fill(m.str.branchWarn, { branch: c.ref.branch })]);
  if (m.cloneNote) notes.push([t.ansi3, m.cloneNote]);
  if (c.fetchError) notes.push([t.ansi3, c.fetchError.split("\n").pop()]);
  if (m.settingSlug && c.catalog.repo && c.catalog.repo.toLowerCase() !== m.settingSlug.toLowerCase()) {
    notes.push([t.ansi3, fill(m.str.repoMismatch, { catalog: c.catalog.repo, setting: m.settingSlug })]);
  }
  if (p?.unknown?.length) notes.push([t.ansi3, fill(m.str.unknownBundles, { list: p.unknown.join(", ") })]);
  if (p?.info?.lockError) notes.push([t.ansi1, fill(m.str.lockError, { error: p.info.lockError })]);
  if (p?.info?.lockOther > 0) notes.push([t.dim, fill(m.str.lockOther, { n: p.info.lockOther })]);
  const chTag = c.channel?.label ? ` · ${c.channel.label}` : "";
  const at = fill(m.str.catalogAt, { repo: c.catalog.repo, commit: c.commit || "?" }) + chTag + (c.own ? ` · ${m.str.ownClone}` : "");
  const busy = Boolean(m.job);
  const missingSwitch = Boolean(c.channel?.missingBranch && !c.own);
  if (!notes.length && !m.fixes.length && !p?.info?.oldGitignore && !missingSwitch) return null;
  return v_flex().flex_none().px(12).py(6).gap(3).border_b(1).border_color(t.border).text_size(11)
    .child(div().truncate().text_color(t.dim).child(at))
    .children(notes.map(([color, text]) => div().text_color(color).child(text)))
    .when(missingSwitch || m.fixes.length > 0, (e) => e.child(h_flex().pt(3).gap(6).flex_wrap()
      .when(missingSwitch, (x) => x.child(button(t, "sb-channel-reset", fill(m.str.channelSwitchDefault, { channel: c.channel.defaultLabel || c.channel.defaultBranch || "default" }), (cx) => m.a.switchChannel(null, cx), { kind: "primary", disabled: busy })))
      .children(m.fixes.map((f) => button(t, `sb-fix-${f.id}`, f.label, f.run, { kind: f.kind, disabled: busy, tip: f.tip })))))
    .when(Boolean(p?.info?.oldGitignore), (e) => e.child(h_flex().pt(3).gap(8).items_center()
      .child(div().flex_1().min_w(0).text_color(t.dim).child(m.str.oldGitignore))
      .child(button(t, "sb-old-gitignore", m.str.oldGitignoreFix, (cx) => m.a.dropGitignore(cx), { disabled: busy, tip: m.str.oldGitignoreTip }))));
}

// ---- Project tab: budget, filters, grouped/flat 2-line cards ---------------------------------

function projectSummary(t, m) {
  const c = m.proj.counts;
  const b = m.budget;
  const busy = Boolean(m.job);
  const can = m.linkable && !busy;
  const budgetColor = b.level === "alert" ? t.ansi1 : b.level === "warn" ? t.ansi3 : t.muted;
  const budgetText = fill(m.str.contextSummary, { tokens: formatTokens(b.alwaysTokens), auto: b.autoCount, manual: b.manualCount });
  const pendingText = b.pendingAlwaysTokens > 0 ? ` ${fill(m.str.contextPending, { tokens: formatTokens(b.pendingAlwaysTokens) })}` : "";

  return v_flex().flex_none().px(10).py(7).gap(6).border_b(1).border_color(t.border)
    .child(h_flex().gap(6).items_center().flex_wrap()
      .child(div().text_size(11.5).font_medium().text_color(budgetColor).child(budgetText + pendingText))
      .children(STATES.filter((st) => c[st] > 0).map((st) => pill(t, `${c[st]} ${m.str[`state_${st}`]}`, stateColor(t, st)))))
    .child(h_flex().gap(6).items_center().flex_wrap()
      .child(button(t, "sb-sync", m.str.syncAll, (cx) => m.a.syncAll(cx), { kind: m.work > 0 ? "primary" : "plain", disabled: !can || m.work === 0, tip: m.str.syncAllTip, icon: "refresh" }))
      .when(!m.plain, (e) => e.child(button(t, "sb-bundles", m.str.bundles, (cx) => (m.hasCatalog ? m.a.subMode("bundles", cx) : m.a.settings()), { disabled: busy, tip: m.str.bundlesTip, icon: "bundles" })))
      .when(m.plain, (e) => e.child(button(t, "sb-use-bundles", m.str.useBundles, (cx) => (m.hasCatalog ? m.a.subMode("bundles", cx) : m.a.settings()), { disabled: busy, tip: m.hasCatalog ? m.str.useBundlesTip : m.str.useBundlesNoCatalog, icon: "bundles" })))
      .child(button(t, "sb-add", m.str.addSkill, (cx) => m.a.tab("catalog", cx), { disabled: busy, tip: m.str.addSkillTip, icon: "plus" })))
    .when(m.plain, (e) => e.child(div().text_size(11).text_color(t.dim).child(m.str.plainHint)));
}

function bundleFilterButton(t, m, { which, idPrefix, value, count, orphansCount = 0, onClear }) {
  const str = m.str;
  const open = m.bundleFilterOpen === which;
  const active = value !== "all";
  const isOrphans = value === "orphans";
  const accent = isOrphans ? t.ansi3 : t.accent;
  const label = isOrphans
    ? fill(str.orphans, { n: orphansCount })
    : active
      ? value
      : str.allBundles;
  const desc = active && !isOrphans ? (m.cat.catalog?.descriptions.get(value) ?? "") : "";
  const tip = desc ? `${value} — ${desc}` : str.bundleFilterTip;

  return h_flex().id(`${idPrefix}-trigger`).h(26).px(8).gap(5).flex_none().items_center().rounded(6).text_size(11.5).cursor_pointer()
    .border_1().border_color(open || active ? accent : t.border)
    .bg(open || active ? tint(accent, "22") : t.raised)
    .text_color(open || active ? accent : t.muted)
    .hover((x) => x.bg(open || active ? tint(accent, "30") : t.hover).text_color(open || active ? accent : t.foreground))
    .tooltip(tip)
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); m.a.toggleBundleFilter(which, cx); })
    .child(svg(ICON("bundles")).size(12).flex_none())
    .child(div().max_w(150).truncate().child(label))
    .when(!active && count > 0, (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child(String(count))))
    .when(!active && orphansCount > 0, (e) => e.child(div().size(5).flex_none().rounded(3).bg(t.ansi3)))
    .when(active, (e) => e.child(div().id(`${idPrefix}-clear-btn`).size(15).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer()
      .text_color(accent).hover((h) => h.bg(tint(accent, "30")))
      .tooltip(str.clearBundleTip)
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); onClear(cx); })
      .child(svg(ICON("close")).size(9))))
    .child(svg(ICON("chevron-down")).size(11).flex_none());
}

function bundleFilterPicker(t, m, { which, idPrefix, value, items, totalCount, orphansCount = 0, onSelect }) {
  if (m.bundleFilterOpen !== which) return null;
  const str = m.str;
  const q = (m.bundleQueryText ?? "").toLowerCase();
  const filtered = q
    ? items.filter((b) => b.name.toLowerCase().includes(q) || (b.desc ?? "").toLowerCase().includes(q))
    : items;

  const row = ({ id, name, desc = "", count = null, active = false, color = null, tip = null, onClick }) => {
    const fg = active ? (color ?? t.accent) : (color ?? t.foreground);
    const fullTip = tip || (desc ? `${name} — ${desc}` : null);
    return h_flex().id(id).h(28).flex_none().px(8).gap(6).items_center().rounded(5).cursor_pointer()
      .when(active, (e) => e.bg(tint(color ?? t.accent, "1c")))
      .hover((x) => x.bg(t.hover))
      .when(Boolean(fullTip), (e) => e.tooltip(fullTip))
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(div().w(12).flex_none().text_size(11).font_medium().text_color(active ? (color ?? t.accent) : t.dim).child(active ? "✓" : ""))
      .when(Boolean(desc), (e) => e
        .child(div().flex_none().max_w(165).truncate().text_size(12).font_medium().text_color(fg).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(desc)))
      .when(!desc, (e) => e
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().text_color(fg).child(name)))
      .when(count !== null && count !== undefined, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(String(count))));
  };

  return v_flex().id(`${idPrefix}-picker`).flex_none().w_full().p(6).gap(5).rounded(7).bg(t.background).border_1().border_color(t.border)
    .when(items.length > 6, (e) => e.child(h_flex().flex_none().w_full().child(field(t, m.bundleQuery, "search", null, (cx) => m.a.closeBundleFilter(cx)))))
    .child(v_flex().id(`${idPrefix}-list`).flex_none().w_full().max_h(210).overflow_y_scrollbar().gap(2)
      .when(!q, (e) => e.child(row({
        id: `${idPrefix}-opt-all`,
        name: str.allBundles,
        count: totalCount,
        active: value === "all",
        onClick: (cx) => onSelect("all", cx),
      })))
      .when(!q && orphansCount > 0, (e) => e.child(row({
        id: `${idPrefix}-opt-orphans`,
        name: fill(str.orphans, { n: orphansCount }),
        color: t.ansi3,
        active: value === "orphans",
        tip: str.orphansTip,
        onClick: (cx) => onSelect(value === "orphans" ? "all" : "orphans", cx),
      })))
      .children(filtered.map((b) => row({
        id: `${idPrefix}-opt-${b.name}`,
        name: b.name,
        desc: b.desc,
        count: b.count,
        active: value === b.name,
        onClick: (cx) => onSelect(value === b.name ? "all" : b.name, cx),
      })))
      .when(filtered.length === 0 && Boolean(q), (e) => e.child(div().flex_none().px(8).py(6).text_size(11).text_color(t.dim).child(str.noBundlesMatch))));
}

function projectFilters(t, m) {
  const str = m.str;
  const pf = m.pf;
  const activeFilter = Boolean(m.projQueryText) || pf.state !== "all" || pf.bundle !== "all" || pf.attrs.size > 0;
  const bundles = m.proj.manifest?.bundles ?? [];
  const showBundleFilter = bundles.length > 1 || pf.bundle !== "all";
  const bundleItems = bundles.map((b) => ({
    name: b,
    desc: m.cat.catalog?.descriptions.get(b) ?? "",
    count: m.proj.rows.filter((r) => (r.from ?? []).includes(b)).length,
  }));
  return v_flex().flex_none().px(10).py(6).gap(5).border_b(1).border_color(t.border).bg(t.surface)
    .child(h_flex().gap(6).items_center()
      .child(field(t, m.projQuery, "search"))
      .when(showBundleFilter, (e) => e.child(bundleFilterButton(t, m, {
        which: "project",
        idPrefix: "sb-pb",
        value: pf.bundle,
        count: bundles.length,
        onClear: (cx) => m.a.pfBundle("all", cx),
      }))))
    .when(showBundleFilter && m.bundleFilterOpen === "project", (e) => e.child(bundleFilterPicker(t, m, {
      which: "project",
      idPrefix: "sb-pb",
      value: pf.bundle,
      items: bundleItems,
      totalCount: m.proj.rows.length,
      onSelect: (v, cx) => m.a.pfBundle(v, cx),
    })))
    .child(h_flex().gap(4).flex_wrap().items_center()
      .child(chip(t, "sb-pf-all", str.filterAll, pf.state === "all", (cx) => m.a.pfState("all", cx)))
      .child(chip(t, "sb-pf-linked", str.filterLinked, pf.state === "linked", (cx) => m.a.pfState("linked", cx), { accentColor: t.ansi2 }))
      .child(chip(t, "sb-pf-pending", str.filterPending, pf.state === "pending", (cx) => m.a.pfState("pending", cx), { accentColor: t.ansi3 }))
      .child(chip(t, "sb-pf-extra", str.filterExtra, pf.state === "extra", (cx) => m.a.pfState("extra", cx), { accentColor: t.ansi5 }))
      .child(chip(t, "sb-pf-local", str.filterLocal, pf.state === "local", (cx) => m.a.pfState("local", cx)))
      .child(div().w(1).h(12).mx(2).bg(t.border))
      .child(chip(t, "sb-pa-scripts", str.filterScripts, pf.attrs.has("scripts"), (cx) => m.a.pfAttr("scripts", cx), { accentColor: t.ansi4 }))
      .child(chip(t, "sb-pa-refs", str.filterRefs, pf.attrs.has("references"), (cx) => m.a.pfAttr("references", cx), { accentColor: t.ansi6 }))
      .child(chip(t, "sb-pa-manual", str.filterManual, pf.attrs.has("manual"), (cx) => m.a.pfAttr("manual", cx), { accentColor: t.ansi3 })))
    .child(h_flex().gap(4).flex_wrap().items_center()
      .child(chip(t, "sb-ps-grouped", str.sortGrouped, pf.sort === "grouped", (cx) => m.a.pfSort("grouped", cx)))
      .child(chip(t, "sb-ps-name", str.sortName, pf.sort === "name", (cx) => m.a.pfSort("name", cx)))
      .child(chip(t, "sb-ps-always", str.sortAlways, pf.sort === "always", (cx) => m.a.pfSort("always", cx)))
      .child(chip(t, "sb-ps-ondemand", str.sortOnDemand, pf.sort === "ondemand", (cx) => m.a.pfSort("ondemand", cx)))
      .when(activeFilter, (e) => e.child(div().id("sb-pf-clear").ml(4).text_size(11).text_color(t.accent).cursor_pointer()
        .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); m.a.clearFilters("project", cx); })
        .child(str.clearFilters))));
}

function rowQuickAction(t, m, row) {
  const busy = Boolean(m.job);
  const can = m.linkable && !busy;
  const id = (k) => `sb-${k}-${row.name}`;
  if (row.state === "missing") return button(t, id("link"), m.str.link, (cx) => m.a.linkOne(row, cx), { disabled: !can, h: 21 });
  if (row.state === "copy") return button(t, id("convert"), m.str.convert, (cx) => m.a.linkOne(row, cx), { disabled: !can, h: 21 });
  if (row.state === "conflict") {
    const label = m.waiting === `replace:${row.name}` ? m.str.confirmAgain : m.str.replace;
    return button(t, id("replace"), label, (cx) => m.a.replace(row, cx), { kind: "danger", disabled: !can, h: 21 });
  }
  if (row.state === "extra") return button(t, id("keep"), m.str.keep, (cx) => m.a.keepExtra(row, cx), { disabled: !can || m.plain, h: 21 });
  if (row.state === "stale") return button(t, id("remove"), m.str.remove, (cx) => m.a.removeLinks(row, cx), { kind: "danger", disabled: !can, h: 21 });
  if (row.state === "local") {
    const label = m.waiting === `local:${row.name}` ? m.str.confirmAgain : m.str.remove;
    return button(t, id("delete"), label, (cx) => m.a.removeLocal(row, cx), { kind: "danger", disabled: !can, h: 21 });
  }
  return null;
}

function projectCard(t, m, row, s) {
  const color = stateColor(t, row.state);
  const meta = row.meta;
  const isSel = m.sel?.name === row.name && (!m.sel?.repo || !row.repo || m.sel.repo.toLowerCase() === row.repo.toLowerCase());
  const tokValue = m.pf.sort === "ondemand" ? (meta?.bodyTokens ?? 0) : (meta?.alwaysTokens ?? 0);
  const tokLabel = meta ? (meta.manual && m.pf.sort !== "ondemand" ? "0" : formatTokens(tokValue)) : "";
  const subParts = [];
  if (meta?.desc) subParts.push(meta.desc);
  else if (row.from?.length) subParts.push(row.from.join(", "));
  else if (row.repo) subParts.push(row.repo);
  const actBtn = rowQuickAction(t, m, row);

  return v_flex().id(`sb-row-${row.name}`).flex_none().px(10).py(6).gap(3).cursor_pointer()
    .border_b(1).border_color(tint(t.border, "55"))
    .when(isSel, (e) => e.bg(tint(t.accent, "1c")))
    .hover((x) => x.bg(isSel ? tint(t.accent, "24") : t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); m.a.select({ key: `proj:${row.name}`, name: row.name, dir: meta?.dir ?? null, repo: row.repo, sourceKind: "catalog" }, cx); })
    .child(h_flex().gap(6).items_center().min_w(0)
      .child(div().size(7).flex_none().rounded(4).bg(color))
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().font_family(MONO(s)).child(row.name))
      .when(Boolean(meta?.hasScripts), (e) => e.child(badge(t, m.str.scriptsBadge, t.ansi4)))
      .when(Boolean(meta?.hasReferences), (e) => e.child(badge(t, m.str.refsBadge, t.ansi6)))
      .when(Boolean(meta?.manual), (e) => e.child(badge(t, m.str.manualBadge, t.ansi3)))
      .when(Boolean(tokLabel), (e) => e.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`${tokLabel} tok`)))
      .when(row.state !== "linked" && !actBtn, (e) => e.child(div().flex_none().text_size(10.5).text_color(color).child(m.str[`state_${row.state}`])))
      .when(Boolean(actBtn), (e) => e.child(actBtn)))
    .child(h_flex().gap(6).items_start().min_w(0).pl(13)
      .child(div().flex_1().min_w(0).text_size(11).text_color(t.muted).child(subParts[0] || m.str[`tip_${row.state}`]))
      .when((row.from ?? []).filter((f) => f !== "sources").length > 0, (e) => e.child(div().pt(1).flex_none().text_size(10).text_color(t.dim).child(row.from.filter((f) => f !== "sources").join(", ")))));
}

const groupKey = (g) => `${g.kind}:${g.key}`;

function sourceNote(m, repo) {
  const id = m.srcId(repo);
  const src = m.sources[id];
  if (m.srcErrors[id]) return fill(m.str.sourceCloneFailed, { error: String(m.srcErrors[id]).split("\n").pop() });
  if (m.sourcing.has(id)) return src ? m.str.sourceFetching : m.str.sourceCloning;
  if (!src) return "";
  if (src.error) return fill(m.str.sourceFetchFailed, { error: String(src.error).split("\n").pop() });
  return src.behind > 0 ? fill(m.str.sourceBehind, { n: src.behind }) : m.str.sourceCurrent;
}

function groupActions(t, m, g) {
  const can = m.linkable && !m.job;
  const key = groupKey(g);
  const small = (id, label, onClick, opts) => button(t, `sb-all-${id}-${key}`, label, onClick, { ...opts, h: 20 });
  const list = [];
  const work = toLink(g.rows).length;
  if (work > 0) list.push(small("link", fill(m.str.linkGroup, { n: work }), (cx) => m.a.linkGroup(key, cx), { disabled: !can, tip: m.str.linkGroupTip }));
  if (g.kind === "repo") {
    const src = m.sources[m.srcId(g.key)];
    if (src?.behind > 0) list.push(small("source", m.str.sourceUpdate, (cx) => m.a.updateSource(g.key, cx), { kind: "primary", disabled: Boolean(m.job), tip: m.str.sourceUpdateTip }));
  }
  if (g.kind === "extra" && g.rows.length > 1) {
    list.push(small("keep", m.str.keepAll, (cx) => m.a.keepAllExtra(cx), { disabled: !can || m.plain, tip: m.str.keepAllTip }));
    list.push(small("remove", m.waiting === "all:extra" ? m.str.confirmAgain : m.str.removeAll, (cx) => m.a.removeAllLinks("extra", cx), { kind: "danger", disabled: !can, tip: m.str.removeAllTip }));
  }
  if (g.kind === "stale" && g.rows.length > 1) {
    list.push(small("remove", m.str.removeAll, (cx) => m.a.removeAllLinks("stale", cx), { kind: "danger", disabled: !can, tip: m.str.removeAllTip }));
  }
  if (g.kind === "local" && g.rows.length > 1) {
    list.push(small("delete", m.waiting === "all:local" ? m.str.confirmAgain : m.str.removeAll, (cx) => m.a.removeAllLocal(cx), { kind: "danger", disabled: !can, tip: m.str.removeAllLocalTip }));
  }
  return list;
}

function groupTitle(t, m, g) {
  const catalog = m.cat.catalog;
  const title = g.kind === "bundle" || g.kind === "repo" ? g.key : m.str[`group_${g.kind}`];
  const desc = g.kind === "bundle" ? catalog?.descriptions.get(g.key) ?? "" : g.kind === "repo" ? sourceNote(m, g.key) : "";
  const folded = m.collapsed.has(groupKey(g));
  return h_flex().id(`sb-group-${groupKey(g)}`).h(27).flex_none().pl(8).pr(10).gap(6).items_center().bg(t.surface).border_b(1).border_color(t.border)
    .cursor_pointer().hover((x) => x.bg(t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); m.a.toggleGroup(groupKey(g), cx); })
    .child(svg(ICON(folded ? "chevron-right" : "chevron-down")).size(13).flex_none().text_color(t.dim))
    .child(div().flex_none().text_size(11.5).font_medium().text_color(t.muted).child(title))
    .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(desc))
    .children(groupActions(t, m, g))
    .child(div().flex_none().text_size(11).text_color(t.dim).child(String(g.rows.length)));
}

function projectListColumn(t, m, s) {
  const grouped = m.pf.sort === "grouped";
  const isEmpty = m.proj.rows.length === 0;
  const noMatches = !isEmpty && m.filteredProjRows.length === 0;
  return v_flex().flex_1().h_full().min_h(0).min_w(0).overflow_hidden()
    .child(projectSummary(t, m))
    .child(projectFilters(t, m))
    .child(div().flex_1().min_h(0).min_w(0).overflow_hidden()
      .child(v_flex().id("sb-proj-list").size_full().min_h(0).min_w(0).overflow_y_scrollbar()
        .when(isEmpty, (e) => e.child(v_flex().p(16).gap(6)
          .child(div().text_size(13).font_medium().child(m.str.plainEmpty))
          .child(div().text_size(12).text_color(t.muted).child(m.str.plainEmptyHint))))
        .when(noMatches, (e) => e.child(v_flex().p(16).gap(8)
          .child(div().text_size(12).text_color(t.dim).child(m.str.noMatches))
          .child(button(t, "sb-proj-empty-clear", m.str.clearFilters, (cx) => m.a.clearFilters("project", cx)))))
        .when(!isEmpty && !noMatches && grouped, (e) => e.children(m.filteredGroups.flatMap((g) => [
          groupTitle(t, m, g),
          ...(m.collapsed.has(groupKey(g)) ? [] : g.rows.map((r) => projectCard(t, m, r, s))),
        ])))
        .when(!isEmpty && !noMatches && !grouped, (e) => e.children(m.filteredProjRows.map((r) => projectCard(t, m, r, s))))));
}

// ---- Catalog tab: source bar, filters, 2-line marketplace cards -------------------------------

function catalogSourceBar(t, m) {
  const str = m.str;
  const cf = m.cf;
  const catRepo = m.cat.state === "ready" ? (m.cat.catalog.repo || m.cat.slug) : null;
  const sources = m.catalogIndex.sources ?? [];
  return v_flex().flex_none().border_b(1).border_color(t.border)
    .when(m.proj.state === "none", (e) => e.child(div().px(10).py(5).bg(tint(t.accent, "14")).border_b(1).border_color(t.border)
      .text_size(11).text_color(t.muted).child(str.noProjectCatalogHint)))
    .child(h_flex().px(10).py(7).gap(4).flex_wrap().items_center()
      .child(chip(t, "sb-src-all", str.allSources, cf.source === "all", (cx) => m.a.cfSource("all", cx)))
      .when(Boolean(catRepo), (e) => e.child(chip(t, "sb-src-catalog", catRepo, cf.source === "catalog", (cx) => m.a.cfSource("catalog", cx))))
      .children(sources.map((src) => chip(t, `sb-src-${src.repo}`, src.repo, cf.source === src.repo.toLowerCase(), (cx) => m.a.cfSource(src.repo.toLowerCase(), cx))))
      .child(chip(t, "sb-src-add", str.addRepoShort, m.addingRepo, (cx) => m.a.toggleAddRepo(cx), { tip: str.addRepoTip }))
      .when(m.hasCatalog, (e) => e.child(button(t, "sb-manage-bundles", str.manageBundles, (cx) => m.a.subMode("manageBundles", cx), { h: 21, tip: str.catalogTip }))))
    .when(m.addingRepo, (e) => e.child(v_flex().px(10).py(7).gap(6).bg(t.surface).border_t(1).border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .child(field(t, m.repoInput, "bundles", (cx) => m.a.cloneRepo(cx)))
        .child(button(t, "sb-clone-repo", str.listSkills, (cx) => m.a.cloneRepo(cx), { kind: "primary", disabled: m.repoBusy })))
      .when(m.repoBusy, (x) => x.child(h_flex().gap(6).items_center().text_size(11).text_color(t.muted)
        .child(svg(ICON("spinner")).size(12).spin(900)).child(str.loading)))
      .when(Boolean(m.repoError), (x) => x.child(div().text_size(11).text_color(t.ansi1).child(m.repoError)))));
}

function catalogFilters(t, m) {
  const str = m.str;
  const cf = m.cf;
  const activeFilter = Boolean(m.catQueryText) || cf.source !== "all" || cf.proj !== "all" || cf.bundle !== "all" || cf.attrs.size > 0;
  const bundles = m.hasCatalog ? [...m.cat.catalog.bundles.keys()] : [];
  const orphansCount = m.catalogIndex.orphans?.length ?? 0;
  const showBundleFilter = bundles.length > 0 || orphansCount > 0 || cf.bundle !== "all";
  const bundleItems = bundles.map((b) => ({
    name: b,
    desc: m.cat.catalog.descriptions.get(b) ?? "",
    count: m.cat.catalog.bundles.get(b)?.length ?? 0,
  }));

  return v_flex().flex_none().px(10).py(6).gap(5).border_b(1).border_color(t.border).bg(t.surface)
    .child(h_flex().gap(6).items_center()
      .child(field(t, m.catQuery, "search"))
      .when(showBundleFilter, (e) => e.child(bundleFilterButton(t, m, {
        which: "catalog",
        idPrefix: "sb-cb",
        value: cf.bundle,
        count: bundles.length,
        orphansCount,
        onClear: (cx) => m.a.cfBundle("all", cx),
      }))))
    .when(showBundleFilter && m.bundleFilterOpen === "catalog", (e) => e.child(bundleFilterPicker(t, m, {
      which: "catalog",
      idPrefix: "sb-cb",
      value: cf.bundle,
      items: bundleItems,
      totalCount: m.catalogIndex.items.length,
      orphansCount,
      onSelect: (v, cx) => m.a.cfBundle(v, cx),
    })))
    .child(h_flex().gap(4).flex_wrap().items_center()
      .when(m.linkable, (e) => e
        .child(chip(t, "sb-cp-all", str.filterAll, cf.proj === "all", (cx) => m.a.cfProj("all", cx)))
        .child(chip(t, "sb-cp-in", str.filterInProject, cf.proj === "in", (cx) => m.a.cfProj("in", cx), { accentColor: t.ansi2 }))
        .child(chip(t, "sb-cp-out", str.filterNotInProject, cf.proj === "out", (cx) => m.a.cfProj("out", cx)))
        .child(div().w(1).h(12).mx(2).bg(t.border)))
      .child(chip(t, "sb-ca-scripts", str.filterScripts, cf.attrs.has("scripts"), (cx) => m.a.cfAttr("scripts", cx), { accentColor: t.ansi4 }))
      .child(chip(t, "sb-ca-refs", str.filterRefs, cf.attrs.has("references"), (cx) => m.a.cfAttr("references", cx), { accentColor: t.ansi6 }))
      .child(chip(t, "sb-ca-assets", str.filterAssets, cf.attrs.has("assets"), (cx) => m.a.cfAttr("assets", cx), { accentColor: t.ansi5 }))
      .child(chip(t, "sb-ca-manual", str.filterManual, cf.attrs.has("manual"), (cx) => m.a.cfAttr("manual", cx), { accentColor: t.ansi3 })))
    .child(h_flex().gap(4).flex_wrap().items_center()
      .child(chip(t, "sb-cs-name", str.sortName, cf.sort === "name", (cx) => m.a.cfSort("name", cx)))
      .child(chip(t, "sb-cs-always", str.sortAlways, cf.sort === "always", (cx) => m.a.cfSort("always", cx)))
      .child(chip(t, "sb-cs-ondemand", str.sortOnDemand, cf.sort === "ondemand", (cx) => m.a.cfSort("ondemand", cx)))
      .child(chip(t, "sb-cs-size", str.sortSize, cf.sort === "size", (cx) => m.a.cfSort("size", cx)))
      .when(activeFilter, (e) => e.child(div().id("sb-cf-clear").ml(4).text_size(11).text_color(t.accent).cursor_pointer()
        .on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); m.a.clearFilters("catalog", cx); })
        .child(str.clearFilters))));
}

function catalogCard(t, m, it, s) {
  const row = m.inProjectMap.get(it.name) ?? null;
  const inProj = Boolean(row);
  const busy = Boolean(m.job);
  const canLink = m.linkable && !busy && !inProj;
  const isSel = m.sel?.key === it.key;
  const metricText = m.cf.sort === "size"
    ? formatBytes(it.totalBytes ?? 0)
    : m.cf.sort === "ondemand"
      ? `${formatTokens(it.bodyTokens ?? 0)} tok`
      : `${it.manual ? "0" : formatTokens(it.alwaysTokens ?? 0)} tok`;
  const tags = it.bundles?.length ? it.bundles.join(" · ") : (it.sourceKind === "source" ? it.repo : m.str.noBundle);

  return v_flex().id(`sb-cat-${it.key}`).flex_none().px(10).py(6).gap(3).cursor_pointer()
    .border_b(1).border_color(tint(t.border, "55"))
    .when(isSel, (e) => e.bg(tint(t.accent, "1c")))
    .hover((x) => x.bg(isSel ? tint(t.accent, "24") : t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => { cx.stop_propagation(); m.a.select(it, cx); })
    .child(h_flex().gap(6).items_center().min_w(0)
      .child(div().size(7).flex_none().rounded(4).bg(inProj ? stateColor(t, row.state) : (it.sourceKind === "catalog" && !it.bundles?.length ? t.ansi3 : t.dim)))
      .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().font_family(MONO(s)).child(it.name))
      .when(inProj, (e) => e.child(badge(t, m.str.inProject, t.ansi2)))
      .when(Boolean(it.hasScripts), (e) => e.child(badge(t, m.str.scriptsBadge, t.ansi4)))
      .when(Boolean(it.hasReferences), (e) => e.child(badge(t, m.str.refsBadge, t.ansi6)))
      .when(Boolean(it.manual), (e) => e.child(badge(t, m.str.manualBadge, t.ansi3)))
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(metricText))
      .when(canLink, (e) => e.child(button(t, `sb-cat-link-${it.key}`, m.str.link, (cx) => m.a.linkFromCatalog(it, cx), { h: 21 }))))
    .child(h_flex().gap(6).items_start().min_w(0).pl(13)
      .child(div().flex_1().min_w(0).text_size(11).text_color(t.muted).child(it.desc || m.str.noDescription))
      .child(div().pt(1).flex_none().text_size(10).text_color(it.bundles?.length || it.sourceKind === "source" ? t.dim : t.ansi3).child(tags)));
}

function catalogListColumn(t, m, s) {
  const idx = m.catalogIndex;
  return v_flex().flex_1().h_full().min_h(0).min_w(0).overflow_hidden()
    .child(catalogSourceBar(t, m))
    .child(catalogFilters(t, m))
    .when(m.cat.state === "error" && idx.items.length > 0, (e) => e.child(div().flex_none().px(10).py(6).bg(tint(t.ansi1, "14")).border_b(1).border_color(t.border)
      .text_size(11).text_color(t.ansi1).child(m.cat.error ?? m.str.cloneFailed)))
    .child(div().flex_1().min_h(0).min_w(0).overflow_hidden()
      .child(v_flex().id("sb-cat-list").size_full().min_h(0).min_w(0).overflow_y_scrollbar()
        .when(idx.state === "loading" && idx.items.length === 0, (e) => e.child(h_flex().p(16).gap(8).items_center()
          .child(svg(ICON("spinner")).size(14).spin(900)).child(div().text_size(12).child(m.str.loading))))
        .when(idx.state === "ready" && m.filteredCatalog.length === 0, (e) => e.child(v_flex().p(16).gap(8)
          .child(div().text_size(12).text_color(t.dim).child(m.cf.bundle === "orphans" ? m.str.noOrphans : m.str.noMatches))
          .child(button(t, "sb-cat-empty-clear", m.str.clearFilters, (cx) => m.a.clearFilters("catalog", cx)))))
        .children(m.filteredCatalog.map((it) => catalogCard(t, m, it, s)))));
}

// ---- Sub-modes: Bundle picker & Manage Bundles -----------------------------------------------

function bundlePicker(t, m, { intro, primary, onPrimary, onCancel }) {
  const catalog = m.cat.catalog;
  const names = [...catalog.bundles.keys()];
  if (!names.includes("core")) names.unshift("core");
  const others = m.catalogs.length > 1;
  const current = String(m.cat.slug ?? "").toLowerCase();
  return v_flex().flex_1().min_h(0)
    .when(Boolean(intro), (e) => e.child(div().flex_none().px(12).py(10).text_size(12).text_color(t.muted).border_b(1).border_color(t.border).child(intro)))
    .when(others, (e) => e.child(v_flex().flex_none().px(12).py(8).gap(6).border_b(1).border_color(t.border)
      .child(div().text_size(11.5).font_medium().text_color(t.muted).child(m.str.catalogPick))
      .child(h_flex().gap(6).flex_wrap().children(m.catalogs.map((slug, i) => {
        const on = slug.toLowerCase() === current;
        return div().id(`sb-catalog-${i}`).h(24).px(10).flex().items_center().rounded(6).text_size(12).border_1()
          .border_color(on ? t.accent : t.border).bg(on ? tint(t.accent, "22") : t.background).text_color(on ? t.accent : t.foreground)
          .when(!on && !m.job, (x) => x.cursor_pointer().hover((h) => h.bg(t.hover)).on_click((_e, cx) => m.a.chooseCatalog(slug, cx)))
          .child(slug);
      })))
      .child(div().text_size(11).text_color(t.dim).child(m.str.catalogPickHint))))
    .child(v_flex().id("sb-picker").flex_1().min_h(0).overflow_y_scrollbar()
      .children(names.map((n) => {
        const core = n === "core";
        const on = core || m.pick.has(n);
        const desc = catalog.descriptions.get(n) ?? "";
        return h_flex().id(`sb-pick-${n}`).min_h(34).px(12).py(4).gap(10).items_center()
          .when(!core, (e) => e.cursor_pointer().hover((x) => x.bg(t.hover)).on_click((_e, cx) => m.a.toggle(n, cx)))
          .child(checkBox(t, on))
          .child(v_flex().flex_1().min_w(0)
            .child(h_flex().gap(6).items_center()
              .child(div().text_size(12.5).font_medium().child(n))
              .when(core, (e) => e.child(div().text_size(11).text_color(t.dim).child(m.str.always))))
            .when(Boolean(desc), (e) => e.child(div().text_size(11).text_color(t.muted).child(desc))))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(String(catalog.bundles.get(n)?.length ?? 0)));
      })))
    .child(h_flex().flex_none().px(12).py(10).gap(8).justify_end().border_t(1).border_color(t.border)
      .when(Boolean(onCancel), (e) => e.child(button(t, "sb-cancel", m.str.cancel, onCancel)))
      .child(button(t, "sb-apply", primary, onPrimary, { kind: "primary", disabled: Boolean(m.job) })));
}

function manageBundlesView(t, m) {
  const str = m.str;
  const catalog = m.cat.catalog;
  const busy = Boolean(m.job);
  const can = !busy && m.cat.own;
  return v_flex().flex_1().min_h(0)
    .child(h_flex().flex_none().px(12).py(8).gap(8).items_center().border_b(1).border_color(t.border)
      .child(button(t, "sb-mb-back", str.back, (cx) => m.a.subMode(null, cx), { icon: "back" }))
      .child(div().flex_1().text_size(13).font_medium().child(str.manageBundles)))
    .when(!m.cat.own, (e) => e.child(div().flex_none().px(12).py(6).text_size(11).text_color(t.ansi3).border_b(1).border_color(t.border).child(str.curateOwnOnly)))
    .child(v_flex().id("sb-mb-list").flex_1().min_h(0).overflow_y_scrollbar()
      .children([...catalog.bundles.keys()].map((n) => h_flex().id(`sb-mb-${n}`).min_h(36).px(12).py(4).gap(8).items_center().hover((h) => h.bg(t.hover))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).font_medium().child(n))
          .child(div().truncate().text_size(11).text_color(t.muted).child(catalog.descriptions.get(n) ?? "")))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(String(catalog.bundles.get(n)?.length ?? 0)))
        .when(n !== "core", (h) => h.child(button(t, `sb-mb-del-${n}`, m.waiting === `bundle:${n}` ? str.confirmAgain : str.deleteBundle, (cx) => m.a.curateDelete("bundle", n, cx), { kind: "danger", disabled: !can, tip: str.deleteBundleTip }))))))
    .child(v_flex().flex_none().px(12).py(10).gap(6).border_t(1).border_color(t.border).bg(t.surface)
      .child(div().text_size(11).text_color(t.dim).child(str.newBundle))
      .child(h_flex().gap(6).items_center()
        .child(h_flex().w(150).flex_none().child(field(t, m.bundleName, "plus", (cx) => m.a.createBundle(cx))))
        .child(field(t, m.bundleDesc, "bundles", (cx) => m.a.createBundle(cx)))
        .child(button(t, "sb-mb-create", str.create, (cx) => m.a.createBundle(cx), { kind: "primary", disabled: !can, tip: str.createTip }))));
}

function footer(t, m, s) {
  if (m.job) {
    return h_flex().flex_none().px(12).py(8).gap(8).items_center().border_t(1).border_color(t.border).bg(t.surface)
      .child(svg(ICON("spinner")).size(14).spin(900).text_color(t.accent))
      .child(div().flex_1().min_w(0).truncate().text_size(12).child(m.job.label ?? ""));
  }
  if (m.error) {
    return v_flex().flex_none().px(12).py(8).gap(6).border_t(1).border_color(t.border).bg(tint(t.ansi1, "14"))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(12).font_medium().text_color(t.ansi1).child(m.str.failed))
        .child(button(t, "sb-dismiss", m.str.dismiss, (cx) => m.a.dismiss(cx))))
      .child(div().text_size(11).font_family(MONO(s)).text_color(t.foreground).child(m.error.text));
  }
  return null;
}

function catalogErrorView(t, m, s) {
  const str = m.str;
  const c = m.cat;
  const settingsButton = (kind) => button(t, "sb-open-settings", str.openSettings, () => m.a.settings(), { kind, icon: "settings" });
  const back = m.plain && m.defaultSlug && String(c.slug ?? "").toLowerCase() !== m.defaultSlug.toLowerCase()
    ? [button(t, "sb-default-catalog", fill(str.useDefaultCatalog, { catalog: m.defaultSlug }), (cx) => m.a.chooseCatalog(m.defaultSlug, cx))] : [];
  return message(t, c.missing ? fill(str.noBundlesFile, { repo: c.slug }) : str.cloneFailed, c.missing ? fill(str.noBundlesFileHint, { dir: c.dir }) : null, {
    detail: c.missing ? null : c.error, s,
    buttons: c.missing
      ? [button(t, "sb-init-catalog", str.createBundlesFile, (cx) => m.a.createCatalogFile(cx), { kind: "primary", disabled: Boolean(m.job), tip: str.createBundlesFileTip }), button(t, "sb-retry", str.retry, (cx) => m.a.reload(cx)), ...back, settingsButton("plain")]
      : [button(t, "sb-retry", str.retry, (cx) => m.a.reload(cx), { kind: "primary" }), ...back, settingsButton("plain")],
  });
}

function body(t, m, s) {
  const str = m.str;
  const c = m.cat;
  const p = m.proj;
  const settingsButton = (kind) => button(t, "sb-open-settings", str.openSettings, () => m.a.settings(), { kind, icon: "settings" });

  if (m.subMode === "bundles" && m.hasCatalog && p.state === "ready") {
    return m.plain
      ? bundlePicker(t, m, { intro: `${str.noManifest}. ${str.noManifestHint}.`, primary: str.start, onPrimary: (cx) => m.a.applyBundles(cx), onCancel: (cx) => m.a.subMode(null, cx) })
      : bundlePicker(t, m, { primary: str.save, onPrimary: (cx) => m.a.applyBundles(cx), onCancel: (cx) => m.a.subMode(null, cx) });
  }
  if (m.subMode === "manageBundles" && m.hasCatalog) {
    return manageBundlesView(t, m);
  }

  if (m.tab === "project") {
    if (c.state === "cloning") return message(t, fill(str.cloning, { repo: c.slug }), null, { spin: true });
    if (c.state === "error") return catalogErrorView(t, m, s);
    if ((c.state !== "ready" && c.state !== "unset") || p.state === "loading") return message(t, str.loading, null, { spin: true });
    if (p.state === "none") return message(t, str.noProject, str.noProjectHint, { buttons: [button(t, "sb-goto-cat", str.tabCatalog, (cx) => m.a.tab("catalog", cx), { kind: "primary" })] });
    if (p.state === "error") return message(t, str.failed, null, { detail: p.error, s });
    if (c.state === "unset" && p.manifest && p.rows.length === 0) return message(t, str.noCatalog, str.noCatalogHint, { buttons: [settingsButton("primary")] });
  } else {
    if (c.state === "cloning" && m.catalogIndex.items.length === 0) return message(t, fill(str.cloning, { repo: c.slug }), null, { spin: true });
    if (c.state === "error" && m.catalogIndex.items.length === 0) return catalogErrorView(t, m, s);
    if (c.state === "unset" && m.catalogIndex.state === "ready" && m.catalogIndex.items.length === 0 && !m.addingRepo) {
      return message(t, str.noCatalog, str.noCatalogHint, { buttons: [settingsButton("primary"), button(t, "sb-addrepo-empty", str.addRepoShort, (cx) => m.a.toggleAddRepo(cx))] });
    }
  }

  const listCol = m.tab === "catalog" ? catalogListColumn(t, m, s) : projectListColumn(t, m, s);
  if (m.wide) {
    return div().id("sb-wide-body").flex_1().min_h(0).w_full().overflow_hidden().child(
      h_resizable(m.splitId).size_full()
        .on_resize((sizes) => m.a.saveListWidth(sizes?.[0]))
        .child(resizable_panel().size(m.listWidth).size_range(340, 720)
          .child(v_flex().size_full().min_h(0).overflow_hidden().border_r(1).border_color(t.border).child(listCol)))
        .child(resizable_panel().size_range(320)
          .child(v_flex().size_full().min_h(0).overflow_hidden().child(detailView(t, m, s)))));
  }
  return m.detailOpen && m.sel ? detailView(t, m, s) : listCol;
}

export function panelView(t, m, keys, s) {
  const picker = channelPicker(t, m, s);
  const line = catalogLine(t, m);
  const foot = footer(t, m, s);
  return dialogKeys(v_flex().id("skill-bundles").size_full().min_h(0).min_w(0).overflow_hidden().bg(t.background).text_color(t.foreground).text_size(13), keys, m)
    .on_size_change((size, cx) => {
      const z = s?.zoom || 1;
      m.a.resize(Math.round(size.width / z), cx);
    })
    .on_mouse_down("back", (_e, cx) => {
      if (m.bundleFilterOpen) { m.a.closeBundleFilter(cx); cx.stop_propagation(); return; }
      if (m.channelOpen) { m.a.toggleChannel(cx); cx.stop_propagation(); return; }
      if (m.subMode) { m.a.subMode(null, cx); cx.stop_propagation(); return; }
      if (!m.wide && m.detailOpen) { m.a.closeDetail(cx); cx.stop_propagation(); }
    })
    .child(header(t, m))
    .when(Boolean(picker), (e) => e.child(picker))
    .when(Boolean(line), (e) => e.child(line))
    .child(body(t, m, s))
    .when(Boolean(foot), (e) => e.child(foot));
}

export function statusView(t, m) {
  const p = m.proj;
  const str = m.str;
  const ch = m.cat.state === "ready" ? m.cat.channel : null;
  const nonDefault = Boolean(ch && (!ch.isDefault || ch.missingBranch));
  const text = str.statusLabel;
  let color = t.dim;
  let tip = str.statusTipNone;
  let mark = null;
  if (m.job) {
    tip = m.job.label ?? "";
  } else if (m.cat.state === "error" || p.state === "error") {
    mark = "!";
    color = t.ansi1;
    tip = m.cat.state === "error" ? `${str.cloneFailed}\n${m.cat.error}` : `${str.failed}\n${p.error}`;
  } else if (m.cat.state === "unset" && p.state === "ready" && p.manifest) {
    mark = "?";
    tip = str.noCatalog;
  } else if (p.state === "ready" && p.rows.length === 0) {
    mark = "—";
    tip = fill(str.statusTipNoSkills, { project: p.name });
  } else if (p.state === "ready") {
    if (m.pending > 0) {
      mark = String(m.pending);
      color = p.counts.missing + p.counts.conflict > 0 ? t.ansi1 : t.ansi3;
      tip = `${fill(str.statusTipPending, { n: m.pending, project: p.name })}\n${fill(str.counts, p.counts)}`;
    } else {
      mark = "✓";
      tip = fill(str.statusTipOk, { project: p.name });
    }
  }
  if (!m.job && ch) {
    if (ch.missingBranch) tip += `\n${fill(str.statusChannelMissingTip, { branch: ch.missingBranch })}`;
    else if (ch.label && (!ch.isDefault || ch.channels.length > 0)) tip += `\n${fill(str.statusChannelTip, { channel: ch.label })}`;
  }
  const chDotColor = ch?.missingBranch ? t.ansi3 : t.accent;
  return h_flex().id("skill-bundles-status").size_full().pr(10).items_center().justify_end()
    .bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8)
    .child(h_flex().id("sb-status-open").h(20).px(6).gap(5).items_center().rounded(5).cursor_pointer()
      .text_color(t.dim).hover((x) => x.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click(() => m.a.open())
      .when(nonDefault && !m.job, (e) => e.child(div().size(5).flex_none().rounded(3).bg(chDotColor)))
      .child(m.job ? svg(ICON("spinner")).size(12).spin(900).text_color(t.accent) : svg(ICON("bundles")).size(12))
      .child(text)
      .when(Boolean(mark), (e) => e.child(div().text_color(color).font_medium().child(mark))));
}
