// Global "Agent defaults & accounts" dialog for PowerMods Core.
// Configures startup flags (with quick-add common flag presets) and extra Claude Code / Codex accounts
// shared across Repo Launcher, Issues, PRs, Git and Spec Board.

import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import {
  knownAgents, shared, home, readTextFile, pickFolder,
  settings as appSettings, window as appWindow,
} from "herdr";
import * as fs from "fs/promises";
import {
  COMMON_AGENT_FLAGS, hasFlag, toggleFlag,
  globalAgentSettings, saveGlobalAgentSettings,
} from "./core.js";

const ICON = "mods/powermods-core/core.svg";

const ACCOUNT_AGENTS = {
  claude: { env: "CLAUDE_CONFIG_DIR", folder: ".claude", prefix: ".claude", title: "Claude Code" },
  codex: { env: "CODEX_HOME", folder: ".codex", prefix: ".codex", title: "Codex" },
};

const platform = () => { try { return appWindow()?.platform ?? "macos"; } catch { return "macos"; } };
const isWindows = () => platform() === "windows";
const normalize = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
const join = (...parts) => parts.map((p, i) => (i === 0 ? normalize(p) : String(p).replace(/^[\\/]+|[\\/]+$/g, ""))).join("/");
const pathKey = (p) => (platform() === "linux" ? normalize(p) : normalize(p).toLowerCase());

function expandHome(p) {
  const n = normalize(p);
  const h = normalize(home());
  if (!h) return n;
  if (n === "~") return h;
  if (n.startsWith("~/")) return h + n.slice(1);
  return n;
}

function displayPath(path) {
  const p = normalize(path);
  const h = normalize(home());
  const short = h && pathKey(p) === pathKey(h) ? "~" : h && pathKey(p).startsWith(`${pathKey(h)}/`) ? `~${p.slice(h.length)}` : p;
  return isWindows() ? short.replace(/\//g, "\\") : short;
}

function findEmail(text) {
  const m = /"emailAddress"\s*:\s*"([^"]+)"/.exec(text ?? "");
  return m ? m[1] : null;
}

function decodeBase64Url(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const c of s.replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_")) {
    const v = alphabet.indexOf(c);
    if (v < 0) continue;
    value = (value << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((value >> bits) & 0xff);
    }
  }
  try {
    return decodeURIComponent(escape(out));
  } catch {
    return out;
  }
}

async function claudeEmail(dir, isDefault) {
  const files = isDefault ? [join(home(), ".claude.json"), join(dir, ".claude.json")] : [join(dir, ".claude.json")];
  for (const f of files) {
    try {
      const email = findEmail(await readTextFile(f));
      if (email) return email;
    } catch { /* best effort */ }
  }
  return null;
}

async function codexEmail(dir) {
  try {
    const auth = JSON.parse((await readTextFile(join(dir, "auth.json"))) ?? "{}");
    const token = auth?.tokens?.id_token;
    if (!token) return null;
    const payload = JSON.parse(decodeBase64Url(token.split(".")[1] ?? ""));
    return payload?.email ?? null;
  } catch {
    return null;
  }
}

async function fileExists(p) {
  if (typeof fs.exists === "function") return fs.exists(p);
  return fs.stat(p).then(() => true, () => false);
}

async function isAccountFolder(agent, dir, isDefault) {
  if (isDefault) return true;
  const marks = agent === "claude"
    ? [".credentials.json", ".claude.json", "settings.json", "projects"]
    : ["auth.json", "config.toml", "sessions"];
  for (const m of marks) {
    try {
      if (await fileExists(join(dir, m))) return true;
    } catch { /* continue */ }
  }
  return false;
}

async function detectLocalAccounts() {
  const h = normalize(home());
  if (!h) return [];
  const entries = await fs.readdir(h, { withFileTypes: true }).catch(() => []);
  const out = [];
  for (const [agent, spec] of Object.entries(ACCOUNT_AGENTS)) {
    const names = entries
      .filter((e) => e.isDirectory() && (e.name === spec.folder || new RegExp(`^\\${spec.prefix}[-_.].+`).test(e.name)))
      .map((e) => e.name)
      .filter((n) => !/(bak|backup|old|tmp)/i.test(n.slice(spec.prefix.length)));
    for (const name of names) {
      const dir = join(h, name);
      const isDefault = name === spec.folder;
      if (!(await isAccountFolder(agent, dir, isDefault))) continue;
      const email = agent === "claude" ? await claudeEmail(dir, isDefault) : await codexEmail(dir);
      const suffix = name.slice(spec.prefix.length).replace(/^[-_.]/, "");
      out.push({ agent, dir, label: isDefault ? "default" : suffix, email, isDefault, detected: true });
    }
  }
  return out.sort((a, b) => (b.isDefault - a.isDefault) || a.label.localeCompare(b.label));
}

function cachedLocalAgents() {
  for (const candidate of [shared("repo-launcher.agents")?.list, shared("issues.agents")?.local?.list]) {
    if (Array.isArray(candidate) && candidate.length) return candidate.filter((a) => a.installed !== false);
  }
  return [];
}

function agentRowsFor(agentsList) {
  const savedArgs = globalAgentSettings().args;
  const seen = new Set(agentsList.map((a) => a.key));
  const extra = Object.keys(savedArgs)
    .filter((k) => !seen.has(k) && typeof savedArgs[k] === "string" && savedArgs[k].trim())
    .map((k) => ({ key: k, name: k, run: [k], icon: null }));
  return [...agentsList, ...extra];
}

function syncInputs(view) {
  const savedArgs = globalAgentSettings().args;
  const rows = agentRowsFor(view.agentsList);
  for (const agent of rows) {
    const key = agent.key;
    const want = typeof savedArgs[key] === "string" ? savedArgs[key] : "";
    const existing = view.agentInputs[key];
    if (!existing) {
      const input = InputState.new({ placeholder: "Extra flags, e.g. --verbose", value: want });
      input.on("change", () => saveGlobalAgentSettings((s) => ({ args: { ...s.args, [key]: input.value() } })));
      view.agentInputs[key] = input;
    } else if (existing.value() !== want) {
      existing.set_value(want);
    }
  }
}

function refreshLocalAgents(view, cx) {
  if (view.checkingAgents) return;
  view.checkingAgents = true;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      const list = await knownAgents();
      view.agentsList = (list ?? []).filter((a) => a.installed !== false);
      syncInputs(view);
    } catch { /* keep existing list */ }
    view.checkingAgents = false;
    cx.notify();
  });
}

function accountsOf(view, agentKey) {
  const seen = new Set();
  const out = [];
  const saved = globalAgentSettings().accounts;
  for (const a of [...view.detectedAccounts, ...saved]) {
    if (!a || a.agent !== agentKey || !a.dir) continue;
    const dir = expandHome(a.dir);
    const key = pathKey(dir);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...a, dir });
  }
  return out;
}

function addAccount(view, agentKey, cx) {
  cx.spawn(async (cx) => {
    const dir = await pickFolder({ prompt: "Use this folder" }).catch(() => null);
    if (!dir) return;
    const path = normalize(dir);
    const email = await (agentKey === "claude" ? claudeEmail(path, false) : codexEmail(path)).catch(() => null);
    const label = path.split("/").pop().replace(/^\.(claude|codex)[-_.]?/, "") || path.split("/").pop();
    saveGlobalAgentSettings((s) => ({
      accounts: [
        ...s.accounts.filter((a) => !(a.agent === agentKey && pathKey(a.dir) === pathKey(path))),
        { agent: agentKey, dir: path, label, email, isDefault: false },
      ],
    }));
    cx.notify();
  });
}

function programTile(t, program, size = 26) {
  const glyph = Math.round(size * 0.56);
  const drawn = !program?.icon
    ? div().text_size(Math.round(size * 0.45)).font_semibold().text_color(t.foreground).child(String(program?.name ?? "?").slice(0, 1).toUpperCase())
    : program.tint ? svg(program.icon).size(glyph).text_color(program.color ?? "#ffffff") : image(program.icon).size(glyph);
  return h_flex().size(size).flex_none().rounded(Math.round(size * 0.28)).items_center().justify_center()
    .bg(program?.tile ?? t.raised).border_1().border_color(`${t.foreground}18`)
    .child(drawn);
}

export function initAgentsDialog(view, cx) {
  view.agentsList = cachedLocalAgents();
  view.agentInputs = {};
  view.detectedAccounts = [];
  view.checkingAgents = false;
  syncInputs(view);

  if (!view.agentsList.length) refreshLocalAgents(view, cx);

  cx.spawn(async (cx) => {
    view.detectedAccounts = await detectLocalAccounts().catch(() => []);
    cx.notify();
  });

  cx.timer.after(40, () => { try { view.handle.focus(); } catch { /* best effort */ } });
}

export function renderAgentsDialog(view, t) {
  const rows = agentRowsFor(view.agentsList);
  const savedArgs = globalAgentSettings().args;
  const mono = appSettings().font_family ?? "JetBrains Mono";

  const flagRows = rows.map((agent) => {
    const key = agent.key;
    const input = view.agentInputs[key];
    const currentVal = input ? input.value() : (savedArgs[key] ?? "");
    const presets = COMMON_AGENT_FLAGS[key] ?? [];
    return v_flex().gap(6).p(10).rounded(8).border_1().border_color(t.border).bg(t.surface)
      .child(h_flex().gap(10).items_center()
        .child(programTile(t, agent, 26))
        .child(div().w(110).flex_none().truncate().text_size(12.5).font_semibold().child(agent.name))
        .child(h_flex().flex_1().h(30).px(10).items_center().rounded(6).bg(t.background).border_1().border_color(t.input)
          .child(div().flex_none().mr(6).text_size(11.5).text_color(t.dim).font_family(mono).child((agent.run ?? [key]).join(" ")))
          .child(input ? Input.new(input).flex_1().h_full().text_size(12).font_family(mono) : div())))
      .when(presets.length > 0, (e) => e.child(h_flex().gap(5).flex_wrap().pl(36)
        .children(presets.map((p, i) => {
          const active = hasFlag(currentVal, p.flag);
          return h_flex().id(`pmc-flag-${key}-${i}`).h(22).px(8).items_center().rounded(11).border_1().cursor_pointer()
            .text_size(11).font_family(mono)
            .border_color(active ? t.accent : t.border)
            .bg(active ? `${t.accent}20` : t.background)
            .text_color(active ? t.accent : t.muted)
            .hover((s) => s.bg(active ? `${t.accent}30` : t.hover))
            .tooltip(p.tip)
            .on_click((_e, cx) => {
              const base = input ? input.value() : (savedArgs[key] ?? "");
              const next = toggleFlag(base, p.flag);
              if (input) input.set_value(next);
              saveGlobalAgentSettings((s) => ({ args: { ...s.args, [key]: next } }));
              cx.notify();
            })
            .child(active ? p.flag : `+ ${p.flag}`);
        }))));
  });

  const accountRows = [];
  for (const agentKey of Object.keys(ACCOUNT_AGENTS)) {
    const agent = view.agentsList.find((a) => a.key === agentKey);
    const spec = ACCOUNT_AGENTS[agentKey];
    for (const acc of accountsOf(view, agentKey)) {
      const manual = !acc.detected;
      accountRows.push(h_flex().id(`pmc-acc-${agentKey}-${pathKey(acc.dir)}`).h(42).px(10).gap(10).items_center().rounded(8).border_1().border_color(t.border).bg(t.surface)
        .child(programTile(t, agent ?? { key: agentKey, name: spec.title }, 24))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(h_flex().gap(8).items_center()
            .child(div().text_size(12.5).font_semibold().child(acc.label))
            .when(Boolean(acc.email), (e) => e.child(div().text_size(11.5).text_color(t.muted).truncate().child(acc.email))))
          .child(div().text_size(11).text_color(t.dim).truncate().child(`${spec.env}=${displayPath(acc.dir)}`)))
        .child(div().px(6).py(2).rounded(4).text_size(10.5).bg(manual ? `${t.accent}20` : t.raised).text_color(manual ? t.accent : t.dim)
          .child(manual ? "added" : "detected"))
        .when(manual, (e) => e.child(view.button(t, `pmc-acc-del-${agentKey}-${pathKey(acc.dir)}`, "Remove", (cx) => {
          saveGlobalAgentSettings((s) => ({
            accounts: s.accounts.filter((a) => !(a.agent === agentKey && pathKey(a.dir) === pathKey(acc.dir))),
          }));
          cx.notify();
        }))));
    }
  }

  return v_flex().id("pmc-agents-dialog").size_full().bg(t.popover).text_color(t.foreground).text_size(12.5)
    .track_focus(view.handle)
    .on_key_down((e, cx) => { if (e.key === "escape") { view.closeDialog(); cx.stop_propagation(); } })
    .child(h_flex().flex_none().gap(10).px(16).pt(14).pb(10).items_center().border_b_1().border_color(t.border)
      .child(div().text_color(t.accent).child(svg(ICON).size(16)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().font_semibold().text_size(14).child("Agent defaults & accounts"))
        .child(div().text_size(11.5).text_color(t.muted).child("Global startup flags and accounts shared by Repo Launcher, Issues, PRs, Git and Spec Board.")))
      .child(view.closeButton(t, "pmc-agents-close-x", "Close", () => view.closeDialog())))
    .child(v_flex().id("pmc-agents-body").flex_1().min_h(0).overflow_y_scrollbar().px(16).py(12).gap(14)
      .child(v_flex().gap(8)
        .child(h_flex().gap(8).items_center()
          .child(v_flex().flex_1().gap(1)
            .child(div().font_semibold().child("Startup flags"))
            .child(div().text_size(11.5).text_color(t.dim).child("Appended whenever you start an interactive agent. Click a preset chip to add or remove a common flag.")))
          .child(view.button(t, "pmc-agents-refresh", view.checkingAgents ? "Checking…" : "Refresh agents", (cx) => refreshLocalAgents(view, cx))))
        .when(rows.length === 0, (e) => e.child(div().text_size(12).text_color(t.dim).child(view.checkingAgents ? "Looking for installed agents…" : "No installed agents found.")))
        .children(flagRows))
      .child(v_flex().gap(8)
        .child(v_flex().gap(1)
          .child(div().font_semibold().child("Accounts"))
          .child(div().text_size(11.5).text_color(t.dim).child("Each account is a configuration folder. ~/.claude, ~/.claude-*, ~/.codex and ~/.codex-* are detected automatically.")))
        .children(accountRows)
        .child(h_flex().gap(8).pt(2)
          .children(Object.entries(ACCOUNT_AGENTS).map(([agentKey, spec]) =>
            view.button(t, `pmc-acc-add-${agentKey}`, `+ Add ${spec.title} account…`, (cx) => addAccount(view, agentKey, cx)))))))
    .child(h_flex().flex_none().px(16).py(10).gap(8).items_center().border_t_1().border_color(t.border).bg(t.surface)
      .child(div().flex_1().text_size(11.5).text_color(t.dim).child("Changes are saved at once and apply to all PowerMods."))
      .child(view.button(t, "pmc-agents-close", "Close", () => view.closeDialog(), true)));
}
