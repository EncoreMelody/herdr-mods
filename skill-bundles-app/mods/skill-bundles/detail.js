// Detail inspector panel (Overview, SKILL.md, Files & inline preview, plus inline Bundle curation).

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { fill } from "./text.js";
import { formatTokens, formatBytes } from "./status.js";
import { ICON, MONO, tint, stop, stateColor, button, iconButton, pill, badge, chip, checkBox, field, persistToggle } from "./ui.js";

const LANG_MAP = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", tsx: "typescript",
  py: "python", ps1: "powershell", psm1: "powershell",
  sh: "bash", bash: "bash", zsh: "bash",
  json: "json", yaml: "yaml", yml: "yaml", toml: "toml",
  cs: "csharp", csx: "csharp", fs: "fsharp",
  sql: "sql", css: "css", html: "html", xml: "xml",
  md: "markdown", markdown: "markdown",
};

function codeFence(text) {
  let longest = 2;
  for (const m of String(text ?? "").matchAll(/`+/g)) {
    if (m[0].length > longest) longest = m[0].length;
  }
  return "`".repeat(longest + 1);
}

function renderMarkdownBlock(t, id, mdText) {
  return TextView.markdown(id, mdText || "*Empty*")
    .raw_html(false).w_full().text_size(12.5).text_color(t.foreground).selectable(true).scrollable(false);
}

function detailActions(t, m, sel) {
  const str = m.str;
  const busy = Boolean(m.job);
  const can = m.linkable && !busy;
  const row = sel.row;
  const items = [];

  if (row) {
    const bundleList = (row.from ?? []).filter((f) => f !== "sources");
    const onlySource = row.from?.length === 1 && row.from[0] === "sources";
    if (bundleList.length > 0) {
      items.push(badge(t, fill(str.viaBundle, { list: bundleList.join(", ") }), t.accent));
      if (m.hasCatalog) items.push(button(t, "sb-det-bundles", str.bundles, (cx) => m.a.subMode("bundles", cx), { disabled: busy, icon: "bundles" }));
    } else {
      if (row.state === "missing") items.push(button(t, "sb-det-link", str.link, (cx) => m.a.linkOne(row, cx), { kind: "primary", disabled: !can }));
      if (row.state === "copy") items.push(button(t, "sb-det-conv", str.convert, (cx) => m.a.linkOne(row, cx), { kind: "primary", disabled: !can }));
      if (row.state === "conflict") {
        const label = m.waiting === `replace:${row.name}` ? str.confirmAgain : str.replace;
        items.push(button(t, "sb-det-rep", label, (cx) => m.a.replace(row, cx), { kind: "danger", disabled: !can }));
      }
      if (row.state === "extra") items.push(button(t, "sb-det-keep", str.keep, (cx) => m.a.keepExtra(row, cx), { disabled: !can || m.plain, tip: str.keepTip }));
      if (row.state === "extra" || row.state === "stale") items.push(button(t, "sb-det-rem", str.remove, (cx) => m.a.removeLinks(row, cx), { kind: "danger", disabled: !can }));
      if (row.state === "local") {
        const label = m.waiting === `local:${row.name}` ? str.confirmAgain : str.remove;
        items.push(button(t, "sb-det-del", label, (cx) => m.a.removeLocal(row, cx), { kind: "danger", disabled: !can }));
      }
      if (onlySource && !m.plain) items.push(button(t, "sb-det-drop", str.dropSource, (cx) => m.a.dropSource(row, cx), { kind: "danger", disabled: busy }));
    }
  } else if (sel.catItem) {
    if (!m.plain && m.linkable) items.push(persistToggle(t, m));
    items.push(button(t, "sb-det-add", str.link, (cx) => m.a.linkFromCatalog(sel.catItem, cx), { kind: "primary", disabled: !can }));
  }

  if (sel.catItem?.sourceKind === "catalog" && m.cat.own) {
    items.push(button(t, "sb-det-curate", str.editBundles, (cx) => m.a.editSkillBundles(m.curatingSkill === sel.name ? null : sel.catItem, cx), { disabled: busy }));
    const delLabel = m.waiting === `skill:${sel.name}` ? str.confirmAgain : str.deleteSkill;
    items.push(button(t, "sb-det-curdel", delLabel, (cx) => m.a.curateDelete("skill", sel.name, cx), { kind: "danger", disabled: busy, tip: str.deleteSkillTip }));
  }
  return items;
}

function curateInlinePanel(t, m, sel) {
  const str = m.str;
  const catalog = m.cat.catalog;
  if (!catalog) return null;
  const names = [...catalog.bundles.keys()];
  const busy = Boolean(m.job);
  return v_flex().flex_none().p(10).gap(8).border_b(1).border_color(t.border).bg(t.surface)
    .child(h_flex().items_center().justify_between()
      .child(div().text_size(12).font_medium().child(str.editBundles))
      .child(h_flex().gap(6)
        .child(button(t, "sb-cur-cancel", str.cancel, (cx) => m.a.editSkillBundles(null, cx)))
        .child(button(t, "sb-cur-save", str.saveBundles, (cx) => m.a.saveSkillBundles(cx), { kind: "primary", disabled: busy }))))
    .child(h_flex().gap(6).flex_wrap().children(names.map((n) => h_flex().id(`sb-cur-b-${n}`).h(24).px(8).gap(6).items_center().rounded(5).cursor_pointer().border_1()
      .border_color(m.curPick.has(n) ? t.accent : t.border).bg(m.curPick.has(n) ? tint(t.accent, "20") : t.background)
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => { cx.stop_propagation(); m.a.curPick(n, cx); })
      .child(checkBox(t, m.curPick.has(n)))
      .child(div().text_size(11.5).child(n)))))
    .child(h_flex().gap(6).items_center()
      .child(h_flex().w(120).flex_none().child(field(t, m.bundleName, "plus", (cx) => m.a.createBundle(cx))))
      .child(field(t, m.bundleDesc, "bundles", (cx) => m.a.createBundle(cx)))
      .child(button(t, "sb-cur-newb", str.create, (cx) => m.a.createBundle(cx), { disabled: busy, tip: str.createTip })));
}

function metricCard(t, label, value, sub, color = t.foreground) {
  return v_flex().flex_1().min_w(115).p(8).gap(2).rounded(7).bg(t.raised).border_1().border_color(t.border)
    .child(div().text_size(10.5).text_color(t.dim).child(label))
    .child(div().text_size(14).font_medium().text_color(color).child(value))
    .when(Boolean(sub), (e) => e.child(div().text_size(10.5).text_color(t.muted).truncate().child(sub)));
}

function overviewTab(t, m, s, sel, meta, inspectData) {
  const str = m.str;
  const row = sel.row;
  const desc = meta?.desc || "";
  const counts = meta?.counts ?? { scripts: 0, references: 0, assets: 0, agents: 0, other: 0 };
  const bytes = meta?.bytes ?? { scripts: 0, references: 0, assets: 0, agents: 0 };
  const mdEntries = Object.entries(meta?.metadata ?? {});

  const contentItems = [
    ["scripts", str.filterScripts, t.ansi4],
    ["references", str.filterRefs, t.ansi6],
    ["assets", str.filterAssets, t.ansi5],
    ["agents", "Agents", t.accent],
  ].filter(([k]) => (counts[k] ?? 0) > 0);

  return div().flex_1().min_h(0).min_w(0).overflow_hidden()
    .child(v_flex().id("sb-det-overview").size_full().min_h(0).min_w(0).overflow_y_scrollbar().p(12).gap(12)
      .when(row?.state === "conflict", (e) => e.child(div().p(8).rounded(6).bg(tint(t.ansi1, "18")).border_1().border_color(tint(t.ansi1, "55"))
        .text_size(11.5).text_color(t.ansi1).child(str.conflictDetailBanner)))
      .when(Boolean(meta), (e) => e.child(h_flex().gap(8).flex_wrap()
        .child(metricCard(t, str.contextAlways, meta.manual ? str.contextManualZero : `${formatTokens(meta.alwaysTokens)} tok`, meta.manual ? str.manualBadge : "name + description", meta.manual ? t.muted : t.accent))
        .child(metricCard(t, str.contextOnDemand, `${formatTokens(meta.bodyTokens)} tok`, fill(str.contextLines, { lines: meta.skillMdLines ?? 0, bytes: formatBytes(meta.skillMdBytes ?? 0) })))
        .child(metricCard(t, str.contextRefs, meta.refTokens > 0 ? `${formatTokens(meta.refTokens)} tok` : "0 tok", counts.references > 0 ? fill(str.contextFilesCount, { n: counts.references }) : str.contextRefsHint))
        .child(metricCard(t, str.contextFolder, formatBytes(meta.totalBytes ?? 0), fill(str.contextFilesCount, { n: meta.fileCount ?? 0 })))))
      .child(v_flex().gap(4).min_w(0)
        .child(div().text_size(12.5).text_color(desc ? t.foreground : t.dim).child(desc || str.noDescription)))
      .when(Boolean(meta && (meta.manual || meta.argumentHint || meta.userInvocable === false || meta.compatibility || mdEntries.length)), (e) => e
        .child(v_flex().gap(6).p(10).rounded(7).bg(t.surface).border_1().border_color(t.border)
          .child(div().text_size(11).font_medium().text_color(t.muted).child(str.frontmatterTitle))
          .child(h_flex().gap(6).flex_wrap()
            .when(Boolean(meta.manual), (x) => x.child(badge(t, "disable-model-invocation: true", t.ansi3)))
            .when(meta.userInvocable === false, (x) => x.child(badge(t, "user-invocable: false", t.dim)))
            .when(Boolean(meta.argumentHint), (x) => x.child(badge(t, `argument-hint: ${meta.argumentHint}`, t.accent)))
            .when(Boolean(meta.compatibility), (x) => x.child(badge(t, `compatibility: ${meta.compatibility}`, t.muted))))
          .when(mdEntries.length > 0, (x) => x.child(v_flex().gap(3).pt(2)
            .children(mdEntries.map(([k, v]) => h_flex().gap(6).text_size(11).min_w(0)
              .child(div().flex_none().text_color(t.dim).font_family(MONO(s)).child(`${k}:`))
              .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(String(v)))))))))
      .when(contentItems.length > 0, (e) => e
        .child(v_flex().gap(6)
          .child(div().text_size(11).font_medium().text_color(t.muted).child(str.contentsTitle))
          .child(h_flex().gap(6).flex_wrap().children(contentItems.map(([k, label, c]) => chip(t, `sb-det-go-${k}`, `${label} (${counts[k]} · ${formatBytes(bytes[k] ?? 0)})`, false, (cx) => m.a.detailTab("files", cx), { accentColor: c }))))))
      .when(!meta && sel.row, (e) => e.child(div().text_size(12).text_color(t.dim).child(str[`tip_${sel.row.state}`] ?? "")))
      .when(inspectData?.state === "loading", (e) => e.child(h_flex().gap(6).items_center().text_size(11).text_color(t.dim)
        .child(svg(ICON("spinner")).size(12).spin(900)).child(str.loading))));
}

function skillMdTab(t, m, s, sel, inspectState) {
  const str = m.str;
  if (!sel.dir) return div().p(16).text_size(12).text_color(t.dim).child(str.noFiles);
  if (!inspectState || inspectState.state === "loading") {
    return h_flex().p(16).gap(8).items_center().text_size(12).text_color(t.muted)
      .child(svg(ICON("spinner")).size(14).spin(900)).child(str.loading);
  }
  if (inspectState.state === "error") {
    return div().p(16).text_size(12).text_color(t.ansi1).child(inspectState.error ?? str.failed);
  }
  const d = inspectState.data;
  const content = m.mdSource
    ? `${codeFence(d.rawSkillMd)}markdown\n${String(d.rawSkillMd ?? "").replace(/\s+$/, "")}\n${codeFence(d.rawSkillMd)}`
    : (d.body || d.rawSkillMd || "");
  return v_flex().flex_1().min_h(0).min_w(0).overflow_hidden()
    .child(h_flex().flex_none().px(12).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.surface)
      .child(chip(t, "sb-md-rendered", str.detailRendered, !m.mdSource, (cx) => { if (m.mdSource) m.a.toggleMdSource(cx); }))
      .child(chip(t, "sb-md-source", str.detailSource, m.mdSource, (cx) => { if (!m.mdSource) m.a.toggleMdSource(cx); }))
      .child(div().flex_1())
      .child(div().text_size(11).text_color(t.dim).child(fill(str.contextLines, { lines: d.meta?.skillMdLines ?? 0, bytes: formatBytes(d.meta?.skillMdBytes ?? 0) }))))
    .child(div().flex_1().min_h(0).min_w(0).overflow_hidden()
      .child(v_flex().id(`sb-md-scroll-${sel.dir}-${m.mdSource ? "src" : "ren"}`).size_full().min_h(0).min_w(0).overflow_y_scrollbar().p(12)
        .child(renderMarkdownBlock(t, `sb-md-tv-${sel.dir}-${m.mdSource ? "src" : "ren"}`, content))));
}

function filesTab(t, m, s, sel, inspectState) {
  const str = m.str;
  if (!sel.dir) return div().p(16).text_size(12).text_color(t.dim).child(str.noFiles);
  const fp = m.filePreview;
  if (fp && fp.dir === sel.dir) {
    const lang = LANG_MAP[fp.ext] ?? "";
    const isMd = lang === "markdown";
    let bodyEl;
    if (fp.state === "loading") {
      bodyEl = h_flex().p(16).gap(8).items_center().text_size(12).text_color(t.muted)
        .child(svg(ICON("spinner")).size(14).spin(900)).child(str.loading);
    } else if (fp.state === "error") {
      bodyEl = div().p(16).text_size(12).text_color(t.ansi1).child(fp.error ?? str.failed);
    } else if (fp.binary) {
      bodyEl = div().p(16).text_size(12).text_color(t.muted).child(fill(str.binaryFile, { bytes: formatBytes(fp.bytes) }));
    } else {
      const fence = codeFence(fp.text);
      const md = isMd ? fp.text : `${fence}${lang}\n${String(fp.text ?? "").replace(/\s+$/, "")}\n${fence}`;
      bodyEl = v_flex().id(`sb-fp-scroll-${fp.rel}`).flex_1().min_h(0).min_w(0).overflow_y_scrollbar().p(12).gap(8)
        .when(fp.truncated, (e) => e.child(div().p(6).rounded(5).bg(tint(t.ansi3, "20")).text_size(11).text_color(t.ansi3)
          .child(fill(str.truncatedNotice, { bytes: formatBytes(fp.bytes) }))))
        .child(renderMarkdownBlock(t, `sb-fp-tv-${fp.dir}-${fp.rel}`, md));
    }
    return v_flex().flex_1().min_h(0).min_w(0)
      .child(h_flex().flex_none().px(12).py(6).gap(8).items_center().border_b(1).border_color(t.border).bg(t.surface)
        .child(button(t, "sb-fp-back", str.backToFiles, (cx) => m.a.closePreview(cx), { icon: "back" }))
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_family(MONO(s)).child(fp.rel))
        .when(fp.bytes != null, (e) => e.child(div().flex_none().text_size(11).text_color(t.dim).child(formatBytes(fp.bytes)))))
      .child(bodyEl);
  }

  if (!inspectState || inspectState.state === "loading") {
    return h_flex().p(16).gap(8).items_center().text_size(12).text_color(t.muted)
      .child(svg(ICON("spinner")).size(14).spin(900)).child(str.loading);
  }
  if (inspectState.state === "error") {
    return div().p(16).text_size(12).text_color(t.ansi1).child(inspectState.error ?? str.failed);
  }
  const files = inspectState.data?.files ?? [];
  const groupColor = (g) => (g === "scripts" ? t.ansi4 : g === "references" ? t.ansi6 : g === "assets" ? t.ansi5 : g === "skill" ? t.accent : t.dim);
  return div().flex_1().min_h(0).min_w(0).overflow_hidden()
    .child(v_flex().id("sb-det-files").size_full().min_h(0).min_w(0).overflow_y_scrollbar()
      .when(files.length === 0, (e) => e.child(div().p(16).text_size(12).text_color(t.dim).child(str.noFiles)))
      .children(files.map((f) => h_flex().id(`sb-file-${f.rel}`).min_h(28).flex_none().px(12).py(4).gap(8).items_center().cursor_pointer()
        .border_b(1).border_color(tint(t.border, "55"))
        .hover((x) => x.bg(t.hover))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => { cx.stop_propagation(); m.a.previewFile(sel.dir, f.rel, cx); })
        .child(svg(ICON(f.group === "scripts" ? "code" : f.group === "references" || f.group === "skill" ? "book" : "file")).size(13).flex_none().text_color(groupColor(f.group)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).font_family(MONO(s)).child(f.rel))
        .when(f.tokens != null, (e) => e.child(div().flex_none().text_size(11).text_color(t.muted).child(`${formatTokens(f.tokens)} tok`)))
        .child(div().flex_none().w(58).text_right().text_size(11).text_color(t.dim).child(formatBytes(f.bytes))))));
}

export function detailView(t, m, s) {
  const str = m.str;
  const sel = m.sel;
  if (!sel) {
    return v_flex().flex_1().min_h(0).min_w(0).items_center().justify_center().p(24).gap(8)
      .child(svg(ICON("bundles")).size(24).text_color(t.dim))
      .child(div().max_w(320).text_center().text_size(12).text_color(t.dim).child(str.detailEmpty));
  }

  const row = sel.row;
  const meta = sel.meta;
  const inspect = sel.inspect;
  const bundles = sel.bundles ?? [];
  const filesCount = inspect?.state === "ready" ? (inspect.data.files?.length ?? 0) : (meta?.fileCount ?? 0);
  const actions = detailActions(t, m, sel);

  return v_flex().flex_1().h_full().min_h(0).min_w(0).overflow_hidden().bg(t.background)
    // Fixed detail header
    .child(v_flex().flex_none().px(12).py(10).gap(8).border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_center().min_w(0)
        .when(!m.wide, (e) => e.child(button(t, "sb-det-back", str.back, (cx) => m.a.closeDetail(cx), { icon: "back" })))
        .when(Boolean(row), (e) => e.child(div().size(8).flex_none().rounded(4).bg(stateColor(t, row.state))))
        .child(div().flex_1().min_w(0).truncate().text_size(14).font_medium().font_family(MONO(s)).child(sel.name))
        .when(Boolean(sel.dir), (e) => e.child(iconButton(t, "sb-det-folder", "folder", str.openFolderTip, (cx) => m.a.openFolder(sel.dir, cx)))))
      .child(h_flex().gap(6).flex_wrap().items_center()
        .when(Boolean(row), (e) => e.child(pill(t, str[`state_${row.state}`], stateColor(t, row.state))))
        .when(!row && Boolean(sel.repo), (e) => e.child(badge(t, sel.repo, t.muted)))
        .when(Boolean(row?.repo), (e) => e.child(badge(t, row.repo, t.dim)))
        .children(bundles.map((b) => badge(t, b, t.accent))))
      .when(actions.length > 0, (e) => e.child(h_flex().gap(6).flex_wrap().items_center().children(actions))))
    // Inline curation for Catalog skill
    .when(m.curatingSkill === sel.name, (e) => e.child(curateInlinePanel(t, m, sel)))
    // Sub-tabs: Overview | SKILL.md | Files (N)
    .child(h_flex().flex_none().px(12).py(6).gap(6).items_center().border_b(1).border_color(t.border).bg(t.surface)
      .child(chip(t, "sb-dtab-overview", str.detailOverview, m.detailTab === "overview", (cx) => m.a.detailTab("overview", cx)))
      .child(chip(t, "sb-dtab-skillmd", str.detailSkillMd, m.detailTab === "skillmd", (cx) => m.a.detailTab("skillmd", cx)))
      .child(chip(t, "sb-dtab-files", fill(str.detailFiles, { n: filesCount }), m.detailTab === "files", (cx) => m.a.detailTab("files", cx))))
    // Body
    .when(m.detailTab === "overview", (e) => e.child(overviewTab(t, m, s, sel, meta, inspect)))
    .when(m.detailTab === "skillmd", (e) => e.child(skillMdTab(t, m, s, sel, inspect)))
    .when(m.detailTab === "files", (e) => e.child(filesTab(t, m, s, sel, inspect)));
}
