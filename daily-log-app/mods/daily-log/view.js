// The panel of the Daily Log: a header with the day, a band with the totals, and 1 card for each
// repository of the day (sessions, commits, uncommitted changes), then the "Other" card.
// main.js gives the model: { day, loading, error, at, hidden, open, ui }.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { props, shared, settings } from "herdr";
import { sessionLabel, baseName } from "./model.js";

const MOD = "daily-log";
const SVG = (name) => `mods/${MOD}/${name}.svg`;
const mono = () => settings().font_family ?? "JetBrains Mono";
const tint = (color, alpha = "24") => (/^#[0-9a-f]{6}$/i.test(color || "") ? color + alpha : color);
// A dialog of this mod's own (not a panel dialog of the dock, whose title row has its own ×).
const ownDialog = () => { const o = props()?.overlay; return o && shared("kanban.panelDialog")?.id !== o ? o : null; };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const pad = (n) => String(n).padStart(2, "0");

/** "Thursday, December 11, 2026". */
export function dayTitle(start) {
  const d = new Date(start);
  return `${DAYS[d.getDay()]}, ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
}

/** "14:05", or "Dec 9" for a time before the shown day (the time column has room for 2 times only). */
export function clock(ms, start) {
  const d = new Date(ms);
  return ms < start ? `${MONTHS[d.getMonth()].slice(0, 3)} ${d.getDate()}` : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 18925 → "18,925". */
export const num = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** "3 minutes ago" for the time of the last read. */
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  return m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
}

/** A small icon button. It stops the mouse, so a click does not reach the row below it. */
function iconButton(t, id, icon, tip, onClick, { disabled = false, spin = false, size = 26 } = {}) {
  return div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(6)
    .text_color(disabled ? t.dim : t.muted)
    .when(!disabled, (e) => e.hover((s) => s.bg(t.hover).text_color(t.foreground)))
    .when(disabled, (e) => e.opacity(0.4))
    .tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); if (!disabled) onClick(cx); })
    .child(svg(SVG(icon)).size(Math.round(size * 0.58)).when(spin, (e) => e.spin(900)));
}

function textButton(t, id, label, onClick, { icon, primary = false, disabled = false, spin = false, tip } = {}) {
  return h_flex().id(id).h(28).px(10).gap(6).flex_none().items_center().rounded(6).text_size(12)
    .when(primary, (e) => e.bg(t.solid).text_color(t.solid_foreground))
    .when(!primary, (e) => e.bg(t.raised).border_1().border_color(t.border).text_color(t.foreground))
    .when(!disabled, (e) => e.hover((s) => (primary ? s.opacity(0.88) : s.bg(t.hover))))
    .when(disabled, (e) => e.opacity(0.5))
    .when(Boolean(tip), (e) => e.tooltip(tip))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); if (!disabled) onClick(cx); })
    .when(Boolean(icon), (e) => e.child(svg(SVG(icon)).size(13).flex_none().when(spin, (x) => x.spin(900))))
    .child(label);
}

/** A rounded label; `color` tints it. */
function pill(t, label, { color, icon, code = false, tip, max } = {}) {
  const fg = color || t.muted;
  return h_flex().h(20).px(7).gap(4).flex_none().items_center().rounded(6).text_size(11)
    .when(Boolean(max), (e) => e.max_w(max).overflow_hidden())
    .bg(color ? tint(color) : tint(t.foreground, "14")).text_color(fg)
    .when(code, (e) => e.font_family(mono()))
    .when(Boolean(tip), (e) => e.id(`pill-${label}-${tip}`).tooltip(tip))
    .when(Boolean(icon), (e) => e.child(svg(SVG(icon)).size(11).flex_none()))
    .child(div().min_w(0).truncate().child(label));
}

function stat(t, icon, value, label, color) {
  return h_flex().gap(8).items_center().flex_none()
    .child(div().size(28).flex_none().flex().items_center().justify_center().rounded(8)
      .bg(tint(color, "1f")).text_color(color).child(svg(SVG(icon)).size(15)))
    .child(v_flex().gap(0)
      .child(div().text_size(15).font_medium().text_color(t.foreground).child(value))
      .child(div().text_size(11).text_color(t.dim).child(label)));
}

function header(t, m) {
  const own = ownDialog();
  return h_flex().h(56).px(16).gap(12).flex_none().items_center().border_b_1().border_color(t.border)
    .child(div().size(34).flex_none().flex().items_center().justify_center().rounded(9)
      .bg(tint(t.accent, "1f")).text_color(t.accent).child(svg(SVG("calendar")).size(18)))
    .child(v_flex().flex_1().min_w(0).gap(1)
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(15).font_medium().text_color(t.foreground).child("Daily Log"))
        .when(m.isToday, (e) => e.child(pill(t, "Today", { color: t.accent }))))
      .child(div().text_size(12).text_color(t.muted).truncate().child(dayTitle(m.start))))
    .child(h_flex().gap(4).flex_none().items_center()
      .child(iconButton(t, "dl-prev", "chevron-left", "Previous day (←)", (cx) => m.ui.go(-1, cx)))
      .when(!m.isToday, (e) => e.child(textButton(t, "dl-today", "Today", (cx) => m.ui.today(cx))))
      .child(iconButton(t, "dl-next", "chevron-right", "Next day (→)", (cx) => m.ui.go(1, cx), { disabled: m.isToday }))
      .child(div().w(1).h(18).mx(4).bg(t.border))
      .when(cardKeys(m).length > 0, (e) => {
        const all = cardKeys(m).every((k) => m.folded.has(k));
        return e.child(iconButton(t, "dl-fold-all", all ? "unfold-all" : "fold-all", all ? "Expand all cards" : "Collapse all cards", (cx) => m.ui.fold(cardKeys(m), cx)));
      })
      .child(iconButton(t, "dl-refresh", m.loading ? "spinner" : "refresh", m.loading ? "Reading…" : "Read the day again", (cx) => m.ui.refresh(cx), { spin: m.loading, disabled: m.loading }))
      .when(Boolean(own), (e) => e.child(iconButton(t, "dl-close", "close", "Close (Esc)", () => m.ui.close()))));
}

function statsBand(t, m) {
  const d = m.day;
  const band = h_flex().px(16).py(12).gap(22).flex_none().items_center().flex_wrap().border_b_1().border_color(t.border).bg(t.surface);
  if (!d) {
    if (!m.loading) return band.child(div().text_color(t.dim).text_size(12).child("No data for this day. Click Refresh to read it again."));
    return band.child(h_flex().gap(8).items_center().text_color(t.muted).text_size(12)
      .child(svg(SVG("spinner")).size(14).spin(900))
      .child("Reading the agent sessions and Git…"));
  }
  return band
    .child(stat(t, "repo", num(d.totals.repos), d.totals.repos === 1 ? "repository" : "repositories", t.accent))
    .child(stat(t, "bot", num(d.totals.sessions), d.totals.sessions === 1 ? "session" : "sessions", t.working))
    .child(stat(t, "commit", num(d.totals.commits), d.totals.commits === 1 ? "commit" : "commits", t.ansi2))
    .child(stat(t, "file-diff", `+${num(d.totals.add)} −${num(d.totals.del)}`, "lines in commits", t.ansi3))
    .child(div().flex_1())
    .child(v_flex().gap(4).items_end().flex_none()
      .child(h_flex().gap(6).items_center()
        .when(Boolean(m.summary.path), (e) => e.child(textButton(t, "dl-open", "Open file", () => m.ui.openFile(), { icon: "file-text", tip: m.summary.path })))
        .child(textButton(t, "dl-copy", "Copy", (cx) => m.ui.copy(cx), { icon: "copy", tip: m.summary.text ? "Copy the summary as markdown" : "Copy the day as markdown" }))
        .child(textButton(t, "dl-summarize", m.summary.running ? "Summarizing…" : m.summary.text ? "Summarize again" : "Summarize", (cx) => m.ui.summarize(cx),
          { icon: m.summary.running ? "spinner" : "sparkles", spin: m.summary.running, primary: true, disabled: m.summary.running || !m.summary.canRun, tip: `Write the Daily notes with ${m.summary.engine}` })))
      .when(Boolean(m.at), (e) => e.child(div().text_size(11).text_color(t.dim).child(`Read ${ago(m.at)}`))));
}

/** The Daily notes of the day: the saved summary, a note while the agent writes it, or its error. */
function summaryCard(t, m) {
  const sm = m.summary;
  if (!sm.text && !sm.running && !sm.error) return null;
  const folded = m.folded.has("notes") && !sm.running;
  const card = v_flex().w_full().gap(8).p(14).rounded(10).bg(tint(t.accent, "0f")).border_1().border_color(tint(t.accent, "40"))
    .child(h_flex().id("dl-fold-notes").gap(8).items_center()
      .on_click((_e, cx) => m.ui.fold("notes", cx))
      .child(chevron(t, folded))
      .child(div().text_color(t.accent).child(svg(SVG("sparkles")).size(15)))
      .child(div().text_size(13).font_medium().text_color(t.foreground).child("Daily notes"))
      .child(div().flex_1())
      .when(Boolean(sm.meta) && !sm.running, (e) => e.child(div().text_size(11).text_color(t.dim).child(sm.meta))));
  if (folded) return card;
  if (sm.running) {
    card.child(h_flex().gap(8).items_center().text_size(12).text_color(t.muted)
      .child(svg(SVG("spinner")).size(14).spin(900))
      .child(`${sm.engine} writes the notes of the day. This takes about 30 seconds.`));
  }
  if (sm.error) card.child(div().w_full().text_size(12).text_color(t.blocked).child(sm.error));
  if (sm.text) card.child(div().w_full().text_size(13).child(TextView.markdown(`dl-summary-${m.start}`, sm.text).selectable(true)));
  return card;
}

function sectionTitle(t, icon, label) {
  return h_flex().gap(6).items_center().pt(4).text_size(11).font_medium().text_color(t.dim)
    .child(svg(SVG(icon)).size(12))
    .child(label.toUpperCase());
}

function agentColor(t, s) {
  return s.agent === "codex" ? t.ansi4 : t.ansi3;
}

function sessionRow(t, m, s, { folder = false } = {}) {
  const key = `${s.agent}-${s.id}`;
  const open = m.open.has(key);
  const row = h_flex().id(`dl-s-${key}`).w_full().min_h(28).px(8).gap(10).items_center().rounded(6)
    .hover((st) => st.bg(t.hover))
    .on_click((_e, cx) => m.ui.toggle(key, cx))
    .child(div().size(18).flex_none().flex().items_center().justify_center().rounded(5)
      .bg(tint(agentColor(t, s), "26")).text_color(agentColor(t, s))
      .text_size(10).font_medium().child(s.agent === "codex" ? "X" : "C"))
    .child(div().w(116).flex_none().text_size(11.5).font_family(mono()).text_color(t.dim)
      .child(`${clock(s.start, m.start)} – ${clock(Math.min(s.end, m.end - 1), m.start)}`))
    .child(h_flex().flex_1().min_w(0).gap(8).items_center()
      .child(div().flex_shrink(1).min_w(0).truncate().text_color(t.foreground).child(sessionLabel(s)))
      .when(Boolean(s.tab && s.title && s.title !== s.tab), (e) => e.child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(s.title))))
    .when(folder, (e) => e.child(pill(t, baseName(s.cwd) || "?", { icon: "folder", max: 190 })))
    .when(!folder && Boolean(s.branch) && s.branch !== "HEAD", (e) => e.child(pill(t, s.branch, { icon: "branch", max: 190 })))
    .when(Boolean(s.machine), (e) => e.child(pill(t, s.machine, { icon: "server", color: t.ansi5, max: 120 })))
    .when(s.prs?.length > 0, (e) => e.child(pill(t, s.prs.length === 1 ? "PR" : `${s.prs.length} PRs`, { color: t.ansi2, icon: "external" })))
    .when(Boolean(s.headless), (e) => e.child(pill(t, "headless")));
  if (!open) return row;
  const lines = [];
  const live = m.ui.liveTerminal(s);
  if (s.tab || s.space || live) {
    lines.push(h_flex().gap(10).items_center()
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(10.5).font_medium().text_color(t.dim).child("Herdr tab"))
        .child(div().text_size(12).text_color(t.muted).truncate().child([s.tab, s.space].filter(Boolean).join(" · ") || "(no name)")))
      .when(Boolean(live), (e) => e.child(textButton(t, `dl-go-${key}`, "Go to tab", () => m.ui.goTo(live), { icon: "chevron-right", tip: `Focus the terminal ${live}` }))));
  }
  if (s.prompt) lines.push(detail(t, "Last prompt", s.prompt.length > 600 ? s.prompt.slice(0, 599) + "…" : s.prompt));
  for (const pr of s.prs ?? []) lines.push(link(t, m, "Pull request", pr));
  if (s.cwd) lines.push(detail(t, "Folder", s.cwd, true));
  lines.push(detail(t, "Session file", s.file, true));
  return v_flex().w_full().gap(0)
    .child(row.bg(t.raised))
    .child(v_flex().ml(36).mr(8).mb(6).px(10).py(8).gap(6).rounded(6).bg(t.raised).children(lines));
}

function detail(t, label, value, code = false) {
  return v_flex().gap(2)
    .child(div().text_size(10.5).font_medium().text_color(t.dim).child(label))
    .child(div().w_full().text_size(12).text_color(t.muted).when(code, (e) => e.font_family(mono()).text_size(11.5)).child(value));
}

function link(t, m, label, url) {
  return v_flex().gap(2)
    .child(div().text_size(10.5).font_medium().text_color(t.dim).child(label))
    .child(div().id(`dl-link-${url}`).text_size(11.5).font_family(mono()).text_color(t.accent)
      .hover((s) => s.underline())
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); m.ui.openUrl(url, cx); })
      .child(url));
}

function commitRow(t, m, c) {
  return h_flex().w_full().h(26).px(8).gap(10).items_center().rounded(6)
    .child(div().size(18).flex_none().flex().items_center().justify_center().text_color(t.ansi2).child(svg(SVG("commit")).size(14)))
    .child(div().w(116).flex_none().text_size(11.5).font_family(mono()).text_color(t.dim)
      .child(`${clock(c.at, m.start)}  ${c.hash.slice(0, 7)}`))
    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(c.subject))
    .when(Boolean(c.ref), (e) => e.child(pill(t, c.ref, { icon: "branch", max: 190 })))
    .when(Boolean(c.machine), (e) => e.child(pill(t, c.machine, { icon: "server", color: t.ansi5, max: 120 })))
    .child(div().flex_none().text_size(11).font_family(mono())
      .child(h_flex().gap(4)
        .child(div().text_color(t.ansi2).child(`+${num(c.add)}`))
        .child(div().text_color(t.ansi1).child(`−${num(c.del)}`))));
}

function checkoutRow(t, c) {
  const d = c.dirty;
  const text = d?.total ? `${d.total} uncommitted ${d.total === 1 ? "file" : "files"}${d.today ? `, ${d.today} changed today` : ""}` : "no uncommitted changes";
  return h_flex().w_full().h(24).px(8).gap(10).items_center()
    .child(div().size(18).flex_none().flex().items_center().justify_center().text_color(d?.total ? t.ansi3 : t.dim).child(svg(SVG("branch")).size(13)))
    .child(div().flex_none().text_size(12).font_family(mono()).text_color(t.foreground).child(c.branch || "(detached)"))
    .when(!c.main, (e) => e.child(pill(t, "worktree")))
    .when(Boolean(c.machine), (e) => e.child(pill(t, c.machine, { icon: "server", color: t.ansi5, max: 120 })))
    .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(d?.total ? t.ansi3 : t.dim).child(text));
}

/** The keys of the cards of the shown day, for Collapse all. */
function cardKeys(m) {
  if (!m.day) return [];
  return [...(m.summary.text ? ["notes"] : []), ...m.day.groups.map((g) => g.key), ...(m.day.other.length ? ["other"] : [])];
}

/** The arrow of a foldable card: right when folded, down when open. */
function chevron(t, folded) {
  return div().size(16).flex_none().flex().items_center().justify_center().text_color(t.dim)
    .child(svg(SVG(folded ? "chevron-right" : "chevron-down")).size(14));
}

function groupCard(t, m, g) {
  const folded = m.folded.has(g.key);
  const card = v_flex().w_full().gap(2).p(12).rounded(10).bg(t.surface).border_1().border_color(t.border)
    .child(h_flex().id(`dl-fold-${g.key}`).gap(10).items_center().when(!folded, (e) => e.pb(4))
      .on_click((_e, cx) => m.ui.fold(g.key, cx))
      .child(chevron(t, folded))
      .child(div().size(26).flex_none().flex().items_center().justify_center().rounded(7)
        .bg(tint(t.accent, "1f")).text_color(t.accent).child(svg(SVG("repo")).size(14)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(14).font_medium().text_color(t.foreground).truncate().child(g.name))
        .child(div().text_size(11).text_color(t.dim).truncate().child(g.remote ? g.key : g.main)))
      .when(g.sessions.length > 0, (e) => e.child(pill(t, `${g.sessions.length} ${g.sessions.length === 1 ? "session" : "sessions"}`, { color: t.working })))
      .when(g.commits.length > 0, (e) => e.child(pill(t, `${g.commits.length} ${g.commits.length === 1 ? "commit" : "commits"}`, { color: t.ansi2 })))
      .when(g.dirtyTotal > 0, (e) => e.child(pill(t, `${g.dirtyTotal} uncommitted`, { color: t.ansi3 })))
      .child(iconButton(t, `dl-hide-${g.key}`, "eye-off", "Hide this repository (Settings → Daily Log → Ignored repositories)", () => m.ui.hide(g.name), { size: 24 })));
  if (folded) return card;
  if (g.sessions.length) card.child(sectionTitle(t, "bot", "Sessions")).children(g.sessions.map((s) => sessionRow(t, m, s)));
  if (g.commits.length) card.child(sectionTitle(t, "commit", "Commits")).children(g.commits.map((c) => commitRow(t, m, c)));
  if (m.isToday && g.checkouts.length) card.child(sectionTitle(t, "branch", "Checkouts")).children(g.checkouts.map((c) => checkoutRow(t, c)));
  return card;
}

function otherCard(t, m, list) {
  const folded = m.folded.has("other");
  const card = v_flex().w_full().gap(2).p(12).rounded(10).bg(t.surface).border_1().border_color(t.border)
    .child(h_flex().id("dl-fold-other").gap(10).items_center().when(!folded, (e) => e.pb(4))
      .on_click((_e, cx) => m.ui.fold("other", cx))
      .child(chevron(t, folded))
      .child(div().size(26).flex_none().flex().items_center().justify_center().rounded(7)
        .bg(tint(t.foreground, "14")).text_color(t.muted).child(svg(SVG("folder")).size(14)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(14).font_medium().text_color(t.foreground).child("Other"))
        .child(div().text_size(11).text_color(t.dim).child("Sessions in folders that are not in a Git repository")))
      .child(pill(t, `${list.length} ${list.length === 1 ? "session" : "sessions"}`, { color: t.working })));
  return folded ? card : card.children(list.map((s) => sessionRow(t, m, s, { folder: true })));
}

function hiddenRow(t, m) {
  return h_flex().w_full().flex_wrap().gap(6).items_center().text_size(11).text_color(t.dim).pt(2)
    .child(div().child("Hidden:"))
    .children(m.hidden.map((h) => h_flex().id(`dl-unhide-${h}`).h(22).px(7).gap(5).items_center().rounded(6)
      .bg(t.raised).border_1().border_color(t.border).text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Show this repository again")
      .on_click((_e, cx) => { cx.stop_propagation(); m.ui.unhide(h); })
      .child(svg(SVG("eye")).size(12))
      .child(h)));
}

function emptyState(t, m) {
  return v_flex().w_full().py(48).gap(8).items_center()
    .child(div().size(48).flex().items_center().justify_center().rounded(12).bg(tint(t.foreground, "10")).text_color(t.dim)
      .child(svg(SVG("calendar")).size(24)))
    .child(div().text_size(14).font_medium().text_color(t.foreground).child("No work found for this day"))
    .child(div().text_size(12).text_color(t.dim).child(m.isToday ? "Start an agent session or make a commit, then click Refresh." : "No agent session and no commit of yours on this day."));
}

/** The whole panel. */
export function panelView(t, m) {
  const body = v_flex().id("dl-body").flex_1().min_h(0).overflow_y_scrollbar().p(14).gap(10);
  if (m.error) {
    body.child(h_flex().w_full().p(10).gap(8).rounded(8).bg(tint(t.blocked, "1c")).text_color(t.blocked).text_size(12)
      .child(div().flex_1().min_w(0).child(m.error)));
  }
  for (const f of m.machineErrors ?? []) {
    body.child(h_flex().w_full().px(10).py(6).gap(8).items_center().rounded(8).bg(tint(t.foreground, "0d")).text_size(12).text_color(t.muted)
      .child(div().text_color(t.ansi5).child(svg(SVG("server")).size(13)))
      .child(div().font_medium().text_color(t.foreground).child(f.machine))
      .child(div().flex_1().min_w(0).truncate().child(f.error === "not reachable" ? "not reachable: its sessions and commits are not in this day" : f.error)));
  }
  const notes = summaryCard(t, m);
  if (notes) body.child(notes);
  if (m.day) {
    if (!m.day.groups.length && !m.day.other.length) body.child(emptyState(t, m));
    body.children(m.day.groups.map((g) => groupCard(t, m, g)));
    if (m.day.other.length) body.child(otherCard(t, m, m.day.other));
  }
  if (m.hidden.length) body.child(hiddenRow(t, m));
  return v_flex().id("daily-log").size_full().min_h(0).rounded(10).overflow_hidden()
    .bg(t.background).border_1().border_color(t.border).text_color(t.foreground).text_size(13)
    .child(header(t, m))
    .child(statsBand(t, m))
    .child(body);
}
