import { BasePicker } from "./base-picker.js";
// Start an agent on a work item in a fresh git worktree, and the Prompts dialog behind the
// cog. Part of prs and issues: each opens itself as one of these dialogs with
// props.dialog "agent" or "prompts". The source is shared/agent-dialog.js.
//
// "agent" props: { mod, kind: "issue" | "pr", repo, on, key, title, icon, vars, branches, tabs }
//   repo:     a folder inside the repository (the main checkout is found from it)
//   on:       the machine (a space's `machine`), null for this computer
//   key, title, icon: what the header shows (icon: a kind from links.js, e.g. "bug", "pr")
//   vars:     the placeholders the prompt templates read (prompts.js PLACEHOLDERS)
//   branches: { mode: branch }, the new branch per mode, editable here
//   branchId: the Jira key or "issue-12" (issues only): shows "Name with AI" (branch-name.js)
//   tabs:     { mode: name }, the new space's first tab per mode
// "prompts" props: { mod, kind, space }

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { run, props, closeOverlay, openOverlay, theme, exec, knownAgents, notify, spaces, readTextFile, shared, setShared, home as localHome, window as appWindow } from "herdr";
const platform = () => { try { return appWindow().platform; } catch { return "macos"; } };
import { fs, icon, kindColor, avatar, spaceRepo, button as kitButton, chip as kitChip, segmented, iconButton, programTile } from "./links.js";
import { MODES, ABOUT, PLACEHOLDERS, DEFAULTS, promptModes, placeholdersOf, fill, clean, repoPrompts, trustPrompts, userPrompts, saveUserPrompts, template, mainCheckout, placeholderOf } from "./prompts.js";
import { worktrees, maybeWorktrees, globalAgentArgs, globalAgentArgsRaw } from "./core.js";
import { ACCOUNT_AGENTS, detectAccounts, displayAccountDir, pathKey, buildAgentLaunch } from "./agent-accounts.js";
import { JiraChecklist } from "./jira-checklist.js";
import { issueBranches, namingAgent, aiName } from "./branch-name.js";

const cut = (text, n) => (text.length > n ? `${text.slice(0, n - 1).trimEnd()}…` : text);
const slug = (branch) => branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
const LAST = "agent:last";
const lastAgent = () => { try { return localStorage.getItem(LAST); } catch { return null; } };
const keepAgent = (name) => { try { localStorage.setItem(LAST, name); } catch { /* best effort */ } };

// The home folder on the space's machine: this computer's from Herdr (Windows too), a remote one's
// from its shell. null when it can't be read (create() then refuses rather than guess a path).
async function homeOf(on) {
  if (!on) return localHome() || null;
  // Git Bash on Windows says /c/Users/x: cygpath turns it into C:/Users/x, which git.exe reads.
  const r = await exec("sh", ["-c", 'h=$HOME; command -v cygpath >/dev/null 2>&1 && h=$(cygpath -m "$h"); printf %s "$h"'], { on }).catch(() => null);
  const h = r?.code === 0 ? r.stdout.trim() : "";
  return /^(\/|[A-Za-z]:\/)/.test(h) ? h : null;
}

async function git(cwd, args, on) {
  const r = await exec("git", args, { cwd, on });
  return { ok: r.code === 0, out: r.stdout.trim(), err: (r.stderr || r.stdout).trim() };
}

// Shared look for both dialogs.
function parts(t) {
  const label = (text) => div().text_size(fs.tiny).text_color(t.muted).child(text);
  const hint = (text, color) => div().text_size(fs.tiny).text_color(color ?? t.dim).child(text);
  // The buttons of the kit (links.js).
  const button = (id, text, kind, enabled, onClick) => kitButton(t, id, text, onClick, { kind: kind === "primary" ? "primary" : kind === "link" ? "link" : "plain", disabled: !enabled });
  const seg = (id, options, current, pick) => segmented(id, options, current, pick, t, false);
  const chip = (id, text, on, onClick) => kitChip(t, id, text, on, onClick);
  const header = (title, sub) => v_flex().flex_none().gap(3).px(16).pt(14).pb(12).border_b_1().border_color(t.border)
    .child(div().font_semibold().text_size(fs.title + 1).child(title)).child(sub);
  const footer = (children) => h_flex().flex_none().px(16).py(10).gap(8).items_center().border_t_1().border_color(t.border).bg(t.surface).children(children);
  const section = (title, right, children) => v_flex().gap(10).p(12).rounded(9).border_1().border_color(t.border).bg(t.surface)
    .child(h_flex().gap(8).items_center()
      .child(div().font_semibold().text_size(fs.meta).text_color(t.foreground).child(title))
      .child(div().flex_1())
      .when(Boolean(right), (e) => e.child(right)))
    .children((Array.isArray(children) ? children : [children]).filter(Boolean));
  const divider = () => div().h(1).w_full().bg(t.border);
  const field = (labelText, control, { alignTop = false } = {}) => h_flex().gap(10)
    .when(alignTop, (e) => e.items_start())
    .when(!alignTop, (e) => e.items_center())
    .child(div().w(64).flex_none().when(alignTop, (e) => e.pt(5)).text_size(fs.tiny).text_color(t.muted).child(labelText))
    .child(div().flex_1().min_w(0).child(control));
  return { label, hint, button, seg, chip, header, footer, section, divider, field };
}
// Model and effort per agent (Program.key), with the flags each CLI takes. Others take their
// model from their own settings. The last choice per agent is kept in local storage.
const OPTIONS = {
  claude: { models: ["fable", "opus", "sonnet", "haiku"], efforts: ["low", "medium", "high", "xhigh", "max"],
    args: (m, e) => [...(m ? ["--model", m] : []), ...(e ? ["--effort", e] : [])] },
  codex: { models: null, placeholder: "e.g. gpt-5-codex", efforts: ["low", "medium", "high"],
    args: (m, e) => [...(m ? ["-m", m] : []), ...(e ? ["-c", `model_reasoning_effort=${e}`] : [])] },
  opencode: { models: null, placeholder: "provider/model, e.g. anthropic/claude-sonnet-4", efforts: null,
    args: (m) => (m ? ["-m", m] : []) },
};
// What "Default" means for each agent: the model and effort of its own settings file, else what its
// docs give when nothing is set (code.claude.com/docs/en/model-config). Read when the agent is picked.
//   Claude Code: settings.json `model` and `effortLevel`; unset: the account's default model (Opus 5.5
//     for Pro, Max, Team, Enterprise and the API; an organization can set another one) and the
//     model's default effort (medium for the 5.x models, xhigh for Opus 4.7, high for the others).
//   Codex: config.toml `model` and `model_reasoning_effort` (top level); unset: Codex's own, not documented.
// An environment variable (ANTHROPIC_MODEL, CLAUDE_CODE_EFFORT_LEVEL) can still change them.
const claudeEffort = (model) => (/opus-4-7|opus-4\.7/.test(model ?? "") ? "xhigh" : /-4-|4\.\d/.test(model ?? "") ? "high" : "medium");
async function agentDefaults(key, home, on, account = null) {
  if (!home) return null;
  if (key === "claude") {
    const dir = account?.dir || `${home}/.claude`;
    const from = `${displayAccountDir(dir, home)}/settings.json`;
    const raw = await readTextFile(`${dir}/settings.json`, { on }).catch(() => null);
    let j = {};
    try { j = raw ? JSON.parse(raw) : {}; } catch { /* unreadable: the documented defaults */ }
    const model = typeof j.model === "string" ? j.model : null, effort = typeof j.effortLevel === "string" ? j.effortLevel : null;
    return {
      model: model ?? "account default", modelFrom: model ? from : "usually Opus 5.5", modelFromFile: Boolean(model),
      effort: effort ?? claudeEffort(model), effortFrom: effort ? from : `the default of ${model ?? "Opus 5.5"}`, effortFromFile: Boolean(effort),
    };
  }
  if (key === "codex") {
    const dir = account?.dir || `${home}/.codex`;
    const from = `${displayAccountDir(dir, home)}/config.toml`;
    const raw = await readTextFile(`${dir}/config.toml`, { on }).catch(() => null);
    const top = (raw ?? "").replace(/\r\n?/g, "\n").split(/^\s*\[/m)[0];
    const read = (k) => new RegExp(`^\\s*${k}\\s*=\\s*"([^"]*)"`, "m").exec(top)?.[1] ?? null;
    const model = read("model"), effort = read("model_reasoning_effort");
    return {
      model: model ?? "Codex's own", modelFrom: model ? from : "not set", modelFromFile: Boolean(model),
      effort: effort ?? "Codex's own", effortFrom: effort ? from : "not set", effortFromFile: Boolean(effort),
    };
  }
  return null;
}

// The known agents per machine, as knownAgents() gave them, kept in shared("issues.agents"):
// { [machine or "local"]: { list, checkedAt } }. knownAgents() starts a shell, so the dialog asks only
// when no list is kept (first open) or when the person clicks ↻, the same as the repo-launcher.
// The repo-launcher's list (installed agents of this computer) fills an empty one at once.
const AGENTS = "issues.agents";
const machineKey = (on) => on ?? "local";
function cachedAgents(on) {
  const own = shared(AGENTS)?.[machineKey(on)];
  if (Array.isArray(own?.list)) return own;
  const rl = !on ? shared("repo-launcher.agents") : null;
  return Array.isArray(rl?.list) ? { list: rl.list, checkedAt: rl.checkedAt ?? null } : null;
}
function keepAgents(on, list) {
  setShared(AGENTS, { ...(shared(AGENTS) ?? {}), [machineKey(on)]: { list, checkedAt: Date.now() } });
}

const optionsKey = (a) => `agent-opts:${a?.key ?? a?.name}`;
const lastOptions = (a) => { try { return JSON.parse(localStorage.getItem(optionsKey(a)) ?? "null") ?? {}; } catch { return {}; } };
const keepOptions = (a, o) => { try { localStorage.setItem(optionsKey(a), JSON.stringify(o)); } catch { /* best effort */ } };
const accountKey = (a, on) => `agent-account:${machineKey(on)}:${a?.key ?? a?.name}`;
const lastAccount = (a, on) => { try { return localStorage.getItem(accountKey(a, on)); } catch { return null; } };
const keepAccount = (a, on, dir) => { try { if (dir) localStorage.setItem(accountKey(a, on), dir); else localStorage.removeItem(accountKey(a, on)); } catch { /* best effort */ } };
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,79}$/;

const SOURCE = { repo: "the repository's .herdr/prompts.md", yours: "your prompt (cog, Prompts…)", default: "the default prompt" };

export class AgentDialog extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.kind = p.kind ?? "issue";
    // "Fix failing checks" only when a check fails.
    // "Fix stack to merge" only with the gh stack extension.
    // "SDD flow" only for a Jira issue (/sdd-triar takes a Jira key).
    this.modes = MODES[this.kind].filter(([id]) => (id !== "sdd" || Boolean(p.jira)) && (id !== "checks" || (p.vars?.failing && p.vars.failing !== "none")) && (id !== "stack-fix" || p.ghStack !== false));
    // The mode the list picked (a stack row's Review or Fix), else the first.
    this.mode = this.modes.some(([id]) => id === p.mode) ? p.mode : this.modes[0][0];
    this.agents = []; this.agent = null; this.accounts = []; this.account = null; this.useGlobalArgs = true; this.busy = false; this.error = "";
    this.repoTemplates = {}; this.mine = userPrompts(p.mod);
    this.editing = false; this.edited = false; this.stay = false;
    // Where the agent runs: "worktree" (a new branch in a new worktree, in a new space) or "space" (a new
    // tab of an open space, on the branch that space has now). The shown space is the first choice there.
    this.target = "worktree"; this.targetSpace = spaces().find((s) => s.active)?.id ?? null;
    this.branchState = null; this.main = null; this.base = ""; this.home = "";
    this.branches = p.branches ?? {}; this.naming = false; this.nameError = ""; this.nameSeq = 0;
    this.setBranch = this.branches[this.mode] ?? ""; this.typed = false;
    this.branch = InputState.new({ placeholder: "Branch", value: this.setBranch });
    // An unedited prompt follows the branch ({branch} in it).
    // Typing (anything not set by the dialog itself) is the person's: never rewritten under them.
    this.branch.on("change", (_e, cx) => {
      // The person's text also wins over an AI name that is still on its way.
      if (this.branch.value() !== this.setBranch) { this.typed = true; this.renamed = null; this.nameSeq++; this.naming = false; }
      if (!this.edited) this.fillPrompt();
      this.checkBranch(cx);
    });
    this.prompt = TextareaState.new({ placeholder: "Prompt", value: "", rows: 12 });
    this.prompt.on("change", (_e, cx) => { if (this.quiet === this.prompt.value()) return; this.edited = true; cx.notify(); });
    this.model = null; this.effort = null;
    this.modelText = InputState.new({ placeholder: "Model (empty: the agent's own setting)" });
    this.handle = cx.focus_handle();
    this.fillPrompt();
    // The kept list shows at once; only an empty one asks Herdr (see cachedAgents).
    const kept = cachedAgents(p.on ?? null);
    if (kept) this.useAgents(kept.list, cx);
    else this.refreshAgents(cx);
    this.loadAccounts(cx);
    // The repository: the shown space's, or one the person picks (issues only: see repoSection).
    this.repoDir = null; this.defaultMain = null; this.pickingRepo = false; this.loadingRepo = false; this.repoError = "";
    this.repoFilter = InputState.new({ placeholder: "Filter the repositories" });
    this.repoFilter.on("change", (_e, cx) => cx.notify());
    this.varOverrides = {};
    this.checklist = p.jira ? new JiraChecklist(p.jira, {
      onUpdate: (patch, cx) => {
        if (patch.status) this.varOverrides.status = patch.status;
        if (patch.refinement) {
          const ph = placeholderOf(patch.refinement.name);
          this.varOverrides[ph] = patch.refinement.text;
          const baseFields = String(props()?.vars?.fields ?? "").trim();
          const heading = `## ${patch.refinement.name}`;
          if (!baseFields) this.varOverrides.fields = `${heading}\n\n${patch.refinement.text}`;
          else if (!baseFields.includes(heading)) this.varOverrides.fields = `${baseFields}\n\n${heading}\n\n${patch.refinement.text}`;
        }
        if (!this.edited) this.fillPrompt();
        cx.notify();
      },
    }) : null;
    if (this.checklist) this.checklist.load(cx);
    this.loadRepo(cx);
  }

  // Reads the repository of the dialog (the chosen folder, else the space's) and what hangs on it:
  // its prompts, the branch it is on and the home folder. A newer call wins over an older one.
  loadRepo(cx) {
    const p = props() ?? {}, on = p.on ?? null, folder = this.repoDir ?? p.repo;
    const n = this.repoSeq = (this.repoSeq ?? 0) + 1;
    this.picker = null;
    this.loadingRepo = true; this.repoError = "";
    this.main = null; this.base = ""; this.repoTemplates = {}; this.branchState = null; this.branchSeq = (this.branchSeq ?? 0) + 1;
    cx.notify();
    cx.spawn(async (cx) => {
      let main = null, templates = {}, base = "", home = "", error = "";
      try {
        main = await mainCheckout(folder, on);
        if (main) {
          templates = await repoPrompts(main, on);
          base = (await git(main, ["rev-parse", "--abbrev-ref", "HEAD"], on)).out;
          home = (await homeOf(on)) ?? "";
        } else if (this.repoDir) error = `Not a git repository: ${folder}`;
      } catch (e) { error = `Cannot read the repository: ${e?.message ?? e}`; }
      if (n !== this.repoSeq) return;
      if (main) this.picker = new BasePicker(cx, main, on);
      this.main = main; this.repoTemplates = templates; this.base = base; this.repoError = error;
      if (home) this.home = home;
      if (!this.repoDir && main) this.defaultMain = main;
      this.loadingRepo = false;
      if (!this.edited) this.fillPrompt();
      this.checkBranch(cx);
      cx.notify();
    });
  }

  // The repositories the person can pick: the ones of the repo-launcher on this machine (its scan is
  // kept in shared state), the space's own first, then favorites, recent ones and the rest by name.
  repoChoices() {
    const on = props()?.on ?? null;
    const key = (x) => String(x ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    const st = shared("repo-launcher.settings") ?? {};
    const fav = new Set((st.favorites ?? []).map(key)), recent = st.recent ?? {};
    const all = (shared("repo-launcher.cache")?.repos ?? []).filter((r) => (r.machine ?? null) === on && r.path);
    const mine = this.defaultMain ? [{ path: this.defaultMain, name: this.defaultMain.split("/").pop(), space: true }] : [];
    const seen = new Set(mine.map((r) => key(r.path)));
    const rest = all.filter((r) => !seen.has(key(r.path)))
      .sort((a, b) => Number(fav.has(key(b.path))) - Number(fav.has(key(a.path))) || (recent[key(b.path)] ?? 0) - (recent[key(a.path)] ?? 0) || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    const words = this.repoFilter.value().toLowerCase().split(/\s+/).filter(Boolean);
    const out = [...mine, ...rest].filter((r) => words.every((w) => `${r.name} ${r.path}`.toLowerCase().includes(w)));
    return { list: out, scanned: all.length, key };
  }

  chooseRepo(path, cx) {
    this.pickingRepo = false;
    this.repoDir = path && path !== this.defaultMain ? path : null;
    this.loadRepo(cx);
  }

  // Esc, Cancel and Start close it here; the list gets the keyboard back. Not a Herdr hook (a child
  // view never gets one): a click beside the dialog goes through the root view's close().
  // The list gets the keyboard back only when its space still shows: after a switch to the new space, the
  // list is not on the screen, and "<mod>.focus" fails with "unknown command".
  close() {
    closeOverlay(props().overlay);
    const m = props()?.mod;
    const same = this.openSpace === undefined || spaces().find((s) => s.active)?.id === this.openSpace;
    if (m && same) run(`${m}.focus`);
  }

  // Shows a list of agents: the chosen one stays when it is still installed, else the last used, else the first.
  useAgents(list, cx) {
    this.agents = list ?? [];
    const ready = this.agents.filter((a) => a.installed !== false);
    const keep = this.agent && ready.find((a) => a.name === this.agent.name);
    this.agent = keep ?? ready.find((a) => a.name === lastAgent()) ?? ready[0] ?? null;
    this.error = this.agent ? (this.error.startsWith("No installed agent") ? "" : this.error) : "No installed agent found (programs.json `run` entries).";
    if (!keep) { this.syncAccount(); this.loadOptions(); this.loadDefaults(cx); }
    cx.notify();
  }
  // Asks Herdr for the agents (it starts a shell: a second or two) and keeps the list.
  refreshAgents(cx) {
    if (this.checkingAgents) return;
    const on = props()?.on ?? null;
    this.checkingAgents = true; cx.notify();
    this.loadAccounts(cx);
    cx.spawn(async (cx) => {
      try {
        const list = await knownAgents({ on });
        keepAgents(on, list);
        this.useAgents(list, cx);
      } catch (e) { this.error = `Cannot list agents: ${e}`; }
      this.checkingAgents = false; cx.notify();
    });
  }

  accountsFor(agentKey) {
    return this.accounts.filter((a) => a.agent === agentKey);
  }
  syncAccount() {
    const list = this.accountsFor(this.agent?.key);
    if (!list.length) { this.account = null; return; }
    const on = props()?.on ?? null;
    const keep = this.account && list.find((a) => pathKey(a.dir) === pathKey(this.account.dir));
    const saved = lastAccount(this.agent, on);
    this.account = keep ?? (saved ? list.find((a) => pathKey(a.dir) === pathKey(saved)) : null) ?? list[0];
  }
  loadAccounts(cx) {
    const on = props()?.on ?? null;
    const n = this.accountSeq = (this.accountSeq ?? 0) + 1;
    cx.spawn(async (cx) => {
      const home = this.home || await homeOf(on);
      const list = await detectAccounts(on, home).catch(() => []);
      if (n !== this.accountSeq) return;
      if (home && !this.home) this.home = home;
      const prevDir = this.account?.dir ?? null;
      this.accounts = list;
      this.syncAccount();
      if (this.account?.dir !== prevDir) this.loadDefaults(cx);
      cx.notify();
    });
  }
  pickAccount(acc, cx) {
    this.account = acc;
    keepAccount(this.agent, props()?.on ?? null, acc.dir);
    this.loadDefaults(cx);
    cx.notify();
  }

  // The agent's own defaults (agentDefaults), for the Default chips.
  loadDefaults(cx) {
    const a = this.agent, acc = this.account, on = props()?.on ?? null;
    this.defaults = null;
    if (!a || !OPTIONS[a.key]) return;
    cx.spawn(async (cx) => {
      const home = this.home || await homeOf(on);
      const d = await agentDefaults(a.key, home, on, acc).catch(() => null);
      if (this.agent === a && (this.account?.dir ?? null) === (acc?.dir ?? null)) { this.defaults = d; cx.notify(); }
    });
  }

  loadOptions() {
    const o = lastOptions(this.agent);
    const opts = OPTIONS[this.agent?.key];
    this.model = opts?.models?.includes(o.model) ? o.model : null;
    this.effort = opts?.efforts?.includes(o.effort) ? o.effort : null;
    this.modelText.set_value(OPTIONS[this.agent?.key]?.models ? "" : o.model ?? "");
  }

  // The chosen model and effort, as this agent's flags.
  extraArgs() {
    const o = OPTIONS[this.agent?.key];
    if (!o) return [];
    const model = o.models ? this.model : this.modelText.value().trim() || null;
    if (model && !SAFE.test(model)) throw new Error("A model name has letters, digits and . _ : / @ - only.");
    keepOptions(this.agent, { model, effort: this.effort });
    return o.args(model, o.efforts ? this.effort : null);
  }

  // The open spaces an agent can start in: the ones on the item's machine, the shown one first.
  openSpaces() {
    const on = props()?.on ?? null;
    return spaces().filter((s) => (s.machine ?? null) === on).sort((a, b) => Number(Boolean(b.active)) - Number(Boolean(a.active)));
  }
  chosenSpace() { return this.openSpaces().find((s) => s.id === this.targetSpace) ?? null; }
  // The branch the agent works on: the typed one for a new worktree, the space's own for an open space.
  branchNow() { return this.target === "space" ? this.chosenSpace()?.branch ?? "" : this.branch.value().trim(); }
  pickTarget(target, cx) {
    this.target = target;
    if (!this.edited) this.fillPrompt();
    cx.notify();
  }
  pickSpace(id, cx) {
    this.targetSpace = id;
    if (!this.edited) this.fillPrompt();
    cx.notify();
  }

  // The prompt of the chosen mode from its template; an edited prompt is replaced only by Reset or another mode.
  fillPrompt() {
    const [tpl, from] = template(this.mode, this.repoTemplates, this.mine);
    this.source = from;
    const text = fill(tpl, { ...(props()?.vars ?? {}), ...(this.varOverrides ?? {}), branch: this.branchNow() });
    this.quiet = text; this.prompt.set_value(text); this.edited = false;
    // A repository's prompt is shown whole, not folded, so nothing in it goes unseen.
    if (from === "repo") this.editing = true;
  }

  // A mode brings its own branch and prompt, unless the person changed them: those stay
  // (Reset brings the mode's prompt back).
  pickMode(mode, cx) {
    this.mode = mode;
    const b = this.branches[mode];
    if (b && !this.typed) { this.renamed = null; this.setBranch = b; this.branch.set_value(b); }
    if (!this.edited) this.fillPrompt();
    this.checkBranch(cx); cx.notify();
  }

  // Takes a new set of branch names (one per mode) and shows the one of the chosen mode.
  useBranches(branches, cx) {
    this.branches = branches;
    this.typed = false; this.renamed = null; this.nameError = "";
    this.setBranch = branches[this.mode] ?? "";
    this.branch.set_value(this.setBranch);
    if (!this.edited) this.fillPrompt();
    this.checkBranch(cx); cx.notify();
  }

  // Asks a small model for a better name from the title of the issue.
  nameWithAi(cx) {
    const p = props() ?? {}, agent = namingAgent(this.agents);
    if (this.naming || !agent) return;
    const n = ++this.nameSeq;
    this.naming = true; this.nameError = "";
    cx.spawn(async (cx) => {
      try {
        const name = await aiName(agent, p.title, p.branchId, p.on ?? null);
        if (n !== this.nameSeq) return;
        this.naming = false;
        this.useBranches(issueBranches(p.branchId, name), cx);
      } catch (e) {
        if (n !== this.nameSeq) return;
        this.naming = false; this.nameError = `The AI could not name the branch: ${e?.message ?? e}`;
        cx.notify();
      }
    });
    cx.notify();
  }

  checkBranch(cx) {
    const branch = this.branch.value().trim(), on = props()?.on ?? null;
    if (!this.main || !branch) { this.branchState = null; cx.notify(); return; }
    const n = this.branchSeq = (this.branchSeq ?? 0) + 1;
    cx.spawn(async (cx) => {
      await cx.sleep(250);
      if (n !== this.branchSeq) return;
      if (!(await git(this.main, ["check-ref-format", "--branch", branch], on)).ok) { if (n === this.branchSeq) { this.branchState = "invalid"; cx.notify(); } return; }
      const exists = (await git(this.main, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], on)).ok;
      const remote = !exists && (await git(this.main, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${branch}`], on)).ok;
      if (n !== this.branchSeq) return;
      // Checked out in another worktree (a second start on the same item): git can't use it
      // again, so the next free name is picked: branch-2, branch-3, …
      const used = exists ? (await git(this.main, ["worktree", "list", "--porcelain"], on)).out.split("\n").filter((l) => l.startsWith("branch refs/heads/")).map((l) => l.slice(18)) : [];
      if (used.includes(branch)) {
        // Typed by the person: say so instead of changing their text.
        if (this.typed) { this.branchState = "busy"; cx.notify(); return; }
        let k = 2, next;
        do { next = `${branch}-${k++}`; } while (k < 50 && (used.includes(next) || (await git(this.main, ["show-ref", "--verify", "--quiet", `refs/heads/${next}`], on)).ok));
        if (n !== this.branchSeq) return;
        this.renamed = branch; this.setBranch = next; this.branch.set_value(next); cx.notify(); return;
      }
      this.branchState = exists ? "exists" : remote ? "remote" : "new"; cx.notify();
    });
  }

  start(cx) {
    if (this.busy || !this.agent || (this.target === "worktree" && !this.picker?.choice(this.branch.value().trim()))) return;
    this.busy = true; this.error = "";
    cx.spawn(async (cx) => {
      try { await this.create(); this.close(); }
      catch (e) { this.error = String(e?.message ?? e); }
      this.busy = false;
      cx.notify();
    });
    cx.notify();
  }

  async create() {
    const p = props(), on = p.on ?? null, branch = this.branch.value().trim();
    const prompt = clean(this.prompt.value()).trim();
    if (!prompt) throw new Error("Type a prompt.");
    const extra = this.extraArgs();
    const gArgs = this.useGlobalArgs ? globalAgentArgs(this.agent.key) : [];
    const home = this.home || await homeOf(on);
    const launch = await buildAgentLaunch(this.agent, extra, prompt, this.account, on, home, gArgs);
    // An open space: a new tab there, in the folder of its focused pane, on its branch. Nothing is created in git.
    if (this.target === "space") {
      const s = this.chosenSpace();
      if (!s) throw new Error("Pick an open space.");
      const before = spaces().find((x) => x.active)?.id;
      keepAgent(this.agent.name);
      if (this.account) keepAccount(this.agent, on, this.account.dir);
      run("tab.new", { space: s.id, name: p.tabs?.[this.mode] ?? p.title, ...launch });
      if (!this.stay) run("space.select", { id: s.id });
      else if (before && before !== s.id) run("space.select", { id: before });
      notify({ title: `Started ${this.agent.name}`, body: `${p.tabs?.[this.mode] ?? p.title ?? ""} · ${s.name}`, level: "success", timeout: 4000 });
      return;
    }
    if (!branch) throw new Error("Type a branch name.");
    const main = this.main ?? await mainCheckout(this.repoDir ?? p.repo, on);
    if (!main) throw new Error("Not a git repository.");
    // PowerMods Core makes the worktree in the central folder, copies the files, runs the setup in a
    // "setup" tab of the new space, and then starts the agent (see powermods-core-app).
    const tab = p.tabs?.[this.mode] ?? p.title;
    const r = await worktrees().create({
      repo: main, branch, choice: this.picker?.choice(branch), on, name: cut(tab ?? branch, 40), select: !this.stay,
      agent: { ...launch, tab },
    });
    keepAgent(this.agent.name);
    if (this.account) keepAccount(this.agent, on, this.account.dir);
    const copied = r.copied ? ` · ${r.copied} file${r.copied > 1 ? "s" : ""} copied` : "";
    notify(r.setup === "running"
      ? { title: `Setting up ${branch}`, body: `${tab ?? branch}${copied} · ${this.agent.name} starts after the setup`, level: "info", timeout: 5000 }
      : { title: `Started ${this.agent.name}`, body: `${tab ?? branch}${copied}`, level: "success", timeout: 4000 });
  }

  // Repository of a new worktree: the shown space's by default, or any repository of the repo-launcher.
  repoSection(t, ui) {
    const chosen = Boolean(this.repoDir), name = this.main ? this.main.split("/").pop() : (this.repoDir ?? props()?.repo ?? "").split(/[\\/]/).pop();
    const head = h_flex().gap(6).items_center().min_w(0).text_size(fs.meta)
      .child(div().flex_none().font_semibold().child(this.loadingRepo ? `${name}…` : name || "(none)"))
      .child(div().flex_none().px(6).py(1).rounded(4).text_size(fs.tiny).bg(chosen ? t.accent + "20" : t.raised).text_color(chosen ? t.accent : t.muted)
        .child(chosen ? "chosen" : "this space"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(this.main ? `${this.main} · on ${this.base || "HEAD"}` : ""))
      .when(chosen, (e) => e.child(ui.button("repo-reset", "Use this space's", "link", true, (cx) => this.chooseRepo(null, cx))))
      .child(ui.button("repo-change", this.pickingRepo ? "Close" : "Change…", "link", true, (cx) => {
        this.pickingRepo = !this.pickingRepo;
        if (this.pickingRepo) { this.repoFilter.set_value(""); this.repoFilter.focus(); }
        cx.notify();
      }));
    let content = v_flex().gap(6).min_w(0).child(head);
    if (this.repoError) content = content.child(div().text_size(fs.meta).text_color(t.ansi1).child(this.repoError));
    if (this.pickingRepo) {
      const { list, scanned, key } = this.repoChoices(), shown = list.slice(0, 50), now = this.main ? key(this.main) : null;
      const row = (r, i) => h_flex().id(`repo-${i}`).h(30).flex_none().gap(8).items_center().px(8).rounded(4).min_w(0).text_size(fs.meta)
        .cursor_pointer().hover((s) => s.bg(t.hover)).when(i === 0, (e) => e.bg(t.hover))
        .on_click((_e, cx) => this.chooseRepo(r.path, cx))
        .child(div().flex_none().font_semibold().child(r.name))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(r.path))
        .when(r.space, (e) => e.child(div().flex_none().text_size(fs.tiny).text_color(t.muted).child("this space")))
        .when(!r.space && key(r.path) === now, (e) => e.child(div().flex_none().text_size(fs.tiny).text_color(t.accent).child("current")));
      content = content.child(div().px(8).py(4).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(fs.meta).child(Input.new(this.repoFilter)));
      if (!shown.length) content = content.child(ui.hint(scanned ? "No repository matches." : "The repo-launcher has no repositories yet: add a root folder there, then they show here."));
      else {
        content = content
          .child(v_flex().id("repo-list").h(Math.min(shown.length, 7) * 30 + 2).rounded(6).border_1().border_color(t.border).bg(t.background).overflow_y_scrollbar().children(shown.map(row)))
          .child(ui.hint(`${list.length > shown.length ? `${shown.length} of ${list.length}: type to narrow. ` : ""}Enter picks the first one.`));
      }
    }
    return ui.field("Repo", content, { alignTop: this.pickingRepo });
  }

  render(cx) {
    const t = theme(), p = props() ?? {}, ui = parts(t);
    // Started for one space's item: a space switch closes it.
    const sp = spaces().find((x) => x.active)?.id ?? null;
    if (this.openSpace === undefined) this.openSpace = sp;
    else if (sp !== this.openSpace && !this.busy) { try { cx.timer.after(0, () => this.close()); } catch { /* next change */ } }
    const branch = this.branch.value().trim();
    const modes = this.modes;
    const namer = p.branchId ? namingAgent(this.agents) : null;
    const ownName = this.typed || this.branches.work !== p.branches?.work;
    const verb = this.mode === "review" || this.mode === "stack-review" ? "Start review" : "Start agent";
    const readyAgents = this.agents.filter((a) => a.installed !== false);
    const unavailable = this.agents.filter((a) => a.installed === false).length;
    const agentCard = (a) => {
      const on = this.agent?.name === a.name, ok = a.installed !== false, isLast = ok && a.name === lastAgent();
      return h_flex().id(`agent-${a.name}`).gap(8).items_center().px(10).py(6).rounded(7)
        .border_1().border_color(on ? t.accent : t.border).bg(on ? t.accent + "14" : t.background)
        .when(!ok, (e) => e.opacity(0.5))
        .when(ok, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.agent = a; this.syncAccount(); this.loadOptions(); this.loadDefaults(cx); cx.notify(); }))
        // The icon of the provider, as Herdr's programs table and the repo-launcher show it.
        .child(programTile(t, a, 22))
        .child(v_flex().child(div().text_size(fs.meta).font_semibold().child(a.name))
          .when(!ok || isLast, (e) => e.child(div().text_size(fs.tiny).text_color(t.dim).child(!ok ? "not installed" : "last used"))));
    };
    const openGlobalFlags = () => openOverlay({ kind: "dialog", mod: "powermods-core", width: 700, height: 640, props: { part: "agents" } });
    const homeNow = this.home || (!p.on ? localHome() : "");
    const agentOptions = () => {
      if (!this.agent) return null;
      const rows = [];
      const accList = this.accountsFor(this.agent.key);
      if (accList.length > 1) {
        const chosen = this.account ?? accList[0];
        const spec = ACCOUNT_AGENTS[this.agent.key];
        rows.push(ui.field("Account", h_flex().gap(6).flex_wrap().children(accList.map((acc, i) => ui.chip(
          `account-${i}`,
          acc.email ? `${acc.label} · ${acc.email}` : acc.label,
          chosen?.dir === acc.dir,
          (cx) => this.pickAccount(acc, cx),
        ).tooltip(acc.isDefault
          ? `Using default ${spec.folder} folder`
          : `${spec.env}=${displayAccountDir(acc.dir, homeNow)}`)))));
      }
      const o = OPTIONS[this.agent.key];
      if (o) {
        const d = this.defaults;
        const fromSettings = Boolean(d?.effortFromFile), claude = this.agent.key === "claude";
        const runs = this.model ?? (d?.modelFromFile ? d.model : "Opus 5.5");
        const effortNow = !d ? null : claude && !fromSettings ? claudeEffort(runs) : d.effort;
        const modelTip = d ? `Default: ${d.model} (${d.modelFrom})` : "Default: the agent's own setting";
        const effortTip = !d ? "Default effort from agent settings" : `Default: ${effortNow} (${fromSettings ? d.effortFrom : claude ? `default of ${runs}` : d.effortFrom})`;
        rows.push(ui.field("Model", o.models
          ? h_flex().gap(6).flex_wrap()
            .child(ui.chip("model-default", d ? `Default · ${d.model}` : "Default", !this.model, (cx) => { this.model = null; cx.notify(); }).tooltip(modelTip))
            .children(o.models.map((m) => ui.chip(`model-${m}`, m, this.model === m, (cx) => { this.model = m; cx.notify(); })))
          : div().w(300).px(8).py(4).rounded(6).border_1().border_color(t.input).bg(t.background).text_size(fs.meta).child(Input.new(this.modelText))));
        if (o.efforts) {
          rows.push(ui.field("Effort", h_flex().gap(6).flex_wrap()
            .child(ui.chip("effort-default", effortNow ? `Default · ${effortNow}` : "Default", !this.effort, (cx) => { this.effort = null; cx.notify(); }).tooltip(effortTip))
            .children(o.efforts.map((x) => ui.chip(`effort-${x}`, x, this.effort === x, (cx) => { this.effort = x; cx.notify(); })))));
        }
      } else {
        rows.push(ui.hint(`${this.agent.name} uses its own model settings.`));
      }
      const gFlags = globalAgentArgsRaw(this.agent.key);
      rows.push(ui.field("Flags", h_flex().gap(8).items_center().flex_wrap()
        .when(Boolean(gFlags), (e) => e.child(h_flex().id("global-flags-toggle").gap(6).items_center().cursor_pointer()
          .on_click((_e, cx) => { this.useGlobalArgs = !this.useGlobalArgs; cx.notify(); })
          .child(div().size(14).rounded(3).border_1().border_color(this.useGlobalArgs ? t.accent : t.border).when(this.useGlobalArgs, (c) => c.bg(t.accent)).flex().items_center().justify_center()
            .when(this.useGlobalArgs, (c) => c.child(icon("check", t.background, 10))))
          .child(div().px(6).py(1).rounded(4).bg(t.background).border_1().border_color(t.border).font_family("Menlo").text_size(fs.tiny).text_color(this.useGlobalArgs ? t.foreground : t.dim).child(gFlags))))
        .when(!gFlags, (e) => e.child(div().text_size(fs.tiny).text_color(t.dim).child("None")))
        .child(div().flex_1())
        .child(ui.button("global-flags-cfg", "Configure…", "link", true, openGlobalFlags))));
      return v_flex().gap(8).child(ui.divider()).children(rows);
    };

    // An issue can start in any repository (a new worktree); a pull request belongs to its own.
    const pickable = this.kind === "issue" && this.target === "worktree";
    const preview = this.prompt.value().split("\n").slice(0, 5).join("\n");
    const path = this.main ? maybeWorktrees()?.preview({ repo: this.main, branch: branch || "…" }) ?? "(PowerMods Core is not running)" : "";
    const branchStatus = { exists: "exists: reuses it", remote: "on origin", busy: "in use by another worktree", invalid: "not a valid branch name" }[this.branchState]
      ?? (this.renamed ? `new (${this.renamed} is in use)` : "new");

    return v_flex().id("dispatch").size_full().text_size(fs.body).text_color(t.foreground).bg(t.background).track_focus(this.handle)
      .on_key_down((e, cx) => {
        // Esc closes an inline checklist editor or the repository list first, then the dialog.
        if (e.key === "escape") {
          if (this.checklist?.closeOpen(cx)) { cx.stop_propagation(); return; }
          if (this.pickingRepo) { this.pickingRepo = false; cx.notify(); }
          else this.close();
          cx.stop_propagation();
        }
        if (e.key === "enter" && (e.modifiers?.platform || e.modifiers?.control)) { this.start(cx); cx.stop_propagation(); }
        else if (e.key === "enter" && this.pickingRepo) { const first = this.repoChoices().list[0]; if (first) this.chooseRepo(first.path, cx); cx.stop_propagation(); }
      })
      .child(ui.header(this.mode === "review" || this.mode === "stack-review" ? "Review with agent" : "Start agent", h_flex().gap(6).items_center().min_w(0).text_size(fs.meta)
        .when(Boolean(p.icon), (e) => e.child(icon(p.icon, kindColor(p.icon, t), 14)))
        .when(Boolean(p.key), (e) => e.child(div().flex_none().text_color(t.dim).child(p.key)))
        .child(div().min_w(0).truncate().font_semibold().child(p.title ?? ""))))
      .child(v_flex().id("dispatch-body").flex_1().min_h(0).overflow_y_scrollbar().px(16).py(12).gap(12)
        .when(Boolean(this.checklist), (e) => e.child(this.checklist.render(t)))
        .child(ui.section("Agent", h_flex().gap(8).items_center()
          .when(unavailable > 0, (e) => e.child(ui.hint(`${unavailable} unavailable`)))
          .child(iconButton(t, "agents-refresh", "refresh", (cx) => this.refreshAgents(cx), { spin: Boolean(this.checkingAgents), size: 22, tooltip: "Check the installed agents again" })), [
          !this.agents.length && this.checkingAgents ? ui.hint("Looking for the installed agents…") : null,
          h_flex().gap(6).flex_wrap().children(readyAgents.map(agentCard)),
          agentOptions(),
        ]))
        .child(ui.section("Workspace", this.kind === "issue"
          ? ui.seg("target", [["worktree", "New worktree"], ["space", "Open space"]], this.target, (v, cx) => this.pickTarget(v, cx))
          : null, [
          this.target === "worktree" ? v_flex().gap(8)
            .when(pickable, (e) => e.child(this.repoSection(t, ui)))
            .when(Boolean(this.main) && !pickable, (e) => e.child(ui.field("Repo", h_flex().gap(6).items_center().min_w(0).text_size(fs.meta)
              .child(div().flex_none().font_semibold().child(this.main.split("/").pop()))
              .child(div().min_w(0).truncate().text_color(t.dim).child(`${this.main} · on ${this.base || "HEAD"}`)))))
            .child(ui.field("Branch", v_flex().gap(4)
              .child(h_flex().gap(8).items_center().px(8).py(5).rounded(6).border_1().border_color(t.input).bg(t.background)
                .child(div().flex_1().min_w(0).font_family("Menlo").text_size(fs.meta).child(Input.new(this.branch)))
                .when(Boolean(this.branchState), (e) => e.child(div().flex_none().text_size(fs.tiny).text_color(this.branchState === "busy" || this.branchState === "invalid" ? t.ansi1 : this.branchState === "new" ? t.dim : t.ansi3)
                  .child(branchStatus))))
              .child(h_flex().gap(8).items_center()
                .child(div().flex_1().min_w(0).truncate().text_size(fs.tiny).text_color(t.dim).child(this.main ? path : ""))
                .when(Boolean(p.branchId) && ownName, (e) => e.child(ui.button("branch-default", "Default name", "link", true, (cx) => { this.nameSeq++; this.naming = false; this.useBranches(p.branches, cx); })))
                .when(Boolean(namer), (e) => e.child(ui.hint(`${namer.key} · ${namer.model}`))
                  .child(ui.button("branch-ai", this.naming ? "Naming…" : "Name with AI", "link", !this.naming, (cx) => this.nameWithAi(cx)))))
              .when(Boolean(this.nameError), (e) => e.child(div().text_size(fs.tiny).text_color(t.ansi1).child(this.nameError))), { alignTop: true }))
            .when(Boolean(this.picker), (e) => e.child(ui.field("Base", this.picker.render(t, branch, this.busy), { alignTop: true })))
            : (() => {
              const list = this.openSpaces(), chosen = this.chosenSpace();
              return ui.field("Space", v_flex().gap(4)
                .child(h_flex().gap(6).flex_wrap().children(list.map((s) => ui.chip(`space-${s.id}`, `${s.name}${s.branch ? ` · ${s.branch}` : ""}${s.active ? " (shown)" : ""}`, s.id === this.targetSpace, (cx) => this.pickSpace(s.id, cx)))))
                .child(ui.hint(chosen ? `New tab in ${chosen.name}${chosen.branch ? ` on ${chosen.branch}` : ""}` : "Pick an open space.")), { alignTop: true });
            })(),
        ]))
        .child(ui.section("Task", null, [
          v_flex().gap(6)
            .child(h_flex().child(ui.seg("mode", modes, this.mode, (m, cx) => this.pickMode(m, cx))))
            .child(ui.hint(ABOUT[this.mode])),
          p.fork ? h_flex().gap(8).items_center().px(10).py(7).rounded(6).bg(t.ansi3 + "1a").text_size(fs.meta).text_color(t.foreground)
            .child(icon("alert", t.ansi3, 13))
            .child(div().flex_1().min_w(0).child("This pull request comes from a fork: the agent builds and runs its code on this machine, with your environment. Only for authors you trust.")) : null,
          this.repoTemplates?.templates?.[this.mode] && !this.repoTemplates.trusted ? h_flex().gap(8).items_center().px(10).py(7).rounded(6).bg(t.background).border_1().border_color(t.border).text_size(fs.meta).text_color(t.muted)
            .child(div().flex_1().min_w(0).child("This repository has its own prompts (.herdr/prompts.md). They're used only after you've read them."))
            .child(ui.button("trust-prompts", "Show and use them", "link", true, (cx) => { trustPrompts(this.repoTemplates); this.repoTemplates.trusted = true; this.fillPrompt(); cx.notify(); })) : null,
          ui.divider(),
          v_flex().gap(4)
            .child(h_flex().gap(8).items_center().child(div().flex_1().child(ui.label("Prompt")))
              .child(ui.hint(this.edited ? `edited (was ${SOURCE[this.source]})` : `from ${SOURCE[this.source]}`))
              .when(this.edited, (e) => e.child(ui.button("reset", "Reset", "link", true, (cx) => { this.fillPrompt(); cx.notify(); })))
              .child(ui.button("edit", this.editing ? "Done" : "Edit", "link", true, (cx) => { this.editing = !this.editing; if (this.editing) this.prompt.focus(); cx.notify(); })))
            .child(this.editing ? div().h(240).px(8).py(5).rounded(6).border_1().border_color(t.accent).bg(t.background).child(Textarea.new(this.prompt))
              : div().id("prompt-preview").px(10).py(8).rounded(6).border_1().border_color(t.border).bg(t.background).text_size(fs.meta).text_color(t.muted)
                .cursor_pointer().on_click((_e, cx) => { this.editing = true; this.prompt.focus(); cx.notify(); })
                .child(div().max_h(96).overflow_hidden().child(preview))),
        ]))
        .when(Boolean(this.error), (e) => e.child(div().px(12).py(8).rounded(8).border_1().border_color(t.ansi1 + "55").bg(t.ansi1 + "14").text_size(fs.meta).text_color(t.ansi1).child(this.error))))
      .child(ui.footer([
        h_flex().id("stay").gap(6).items_center().cursor_pointer().on_click((_e, cx) => { this.stay = !this.stay; cx.notify(); })
          .child(div().size(14).rounded(3).border_1().border_color(this.stay ? t.border : t.accent).when(!this.stay, (e) => e.bg(t.accent)).flex().items_center().justify_center()
            .when(!this.stay, (e) => e.child(icon("check", t.background, 10))))
          .child(div().text_size(fs.meta).text_color(t.muted).child(this.target === "space" ? "Switch to that space" : "Switch to new space")),
        div().flex_1(),
        ui.hint("Esc cancels"),
        ui.button("cancel", "Cancel", null, true, () => this.close()),
        ui.button("start", this.busy ? "Starting…" : verb, "primary", !this.busy && Boolean(this.agent) && !(this.target === "worktree" && this.loadingRepo)
          && (this.target === "space" ? Boolean(this.chosenSpace()) : Boolean(this.picker?.choice(branch)) && this.branchState !== "invalid" && this.branchState !== "busy"), (cx) => this.start(cx)),
      ]));
  }
}

// Cog → Prompts…: the person's template per mode, with placeholders and Reset.
export class PromptsDialog extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.kind = p.kind ?? "issue"; this.mod = p.mod;
    this.mine = { ...userPrompts(p.mod) };
    this.mode = promptModes(this.kind)[0][0];
    this.text = TextareaState.new({ value: this.mine[this.mode] ?? DEFAULTS[this.mode], rows: 11 });
    this.repo = null; this.repoTemplates = {};
    this.handle = cx.focus_handle();
    cx.spawn(async (cx) => {
      const space = spaces().find((s) => s.id === p.space) ?? spaces().find((s) => s.active);
      const repo = await spaceRepo(space).catch(() => null);
      this.repo = repo;
      if (repo?.main) this.repoTemplates = await repoPrompts(repo.main, repo.on ?? null);
      cx.notify();
    });
  }

  // Esc, Cancel and Save close it here (not a Herdr hook: see AgentDialog.close).
  close() { closeOverlay(props().overlay); const m = props()?.mod; if (m) run(`${m}.focus`); }

  // Keeps what is typed for the mode on screen before switching.
  keep() {
    const v = this.text.value().trim();
    if (v && v !== DEFAULTS[this.mode].trim()) this.mine[this.mode] = v; else delete this.mine[this.mode];
  }

  pick(mode, cx) { this.keep(); this.mode = mode; this.text.set_value(this.mine[mode] ?? DEFAULTS[mode]); cx.notify(); }

  save() { this.keep(); saveUserPrompts(this.mod, this.mine); this.close(); }

  render(cx) {
    const t = theme(), ui = parts(t);
    const fromRepo = Boolean(this.repoTemplates?.trusted && this.repoTemplates.templates?.[this.mode]);
    const customized = Boolean(this.mine[this.mode]) || this.text.value().trim() !== DEFAULTS[this.mode].trim();
    return v_flex().id("prompts").size_full().text_size(fs.body).text_color(t.foreground).bg(t.background).track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { this.close(); cx.stop_propagation(); }
        if (e.key === "enter" && (e.modifiers?.platform || e.modifiers?.control)) { this.save(); cx.stop_propagation(); }
      })
      .child(ui.header("Prompts", div().text_size(fs.meta).text_color(t.muted).child(`What Start agent sends, per mode. Placeholders fill in the ${this.kind === "pr" ? "pull request" : "issue"}.`)))
      .child(v_flex().id("prompts-body").flex_1().min_h(0).overflow_y_scrollbar().px(16).py(12).gap(10)
        .child(h_flex().gap(8).items_center().child(ui.seg("pmode", promptModes(this.kind), this.mode, (m, cx) => this.pick(m, cx))).child(div().flex_1())
          .child(ui.chip("state", customized ? "yours" : "default", customized, () => {})))
        .child(ui.hint(ABOUT[this.mode]))
        .child(div().min_h(220).px(8).py(5).rounded(6).border_1().border_color(t.input).font_family("Menlo").text_size(fs.meta).overflow_hidden().child(Textarea.new(this.text)))
        .child(v_flex().gap(4).child(ui.label("Placeholders (click to insert)"))
          .child(h_flex().gap(6).flex_wrap().children(placeholdersOf(this.mode).map((k) => ui.chip(`ph-${k}`, `{${k}}`, false, (cx) => { this.text.replace(`{${k}}`); this.text.focus(); cx.notify(); })))))
        .child(h_flex().gap(8).items_center().px(10).py(7).rounded(6).bg(t.surface).text_size(fs.meta).text_color(t.muted)
          .child(div().size(8).rounded_full().bg(fromRepo ? t.ansi3 : t.accent))
          .child(div().flex_1().min_w(0).child(!this.repo ? "No repository for this space: yours is used everywhere."
            : fromRepo ? `This repository's .herdr/prompts.md has its own "${promptModes(this.kind).find(([id]) => id === this.mode)[1]}": it wins there.`
            : `This repository has no .herdr/prompts.md section for this mode, so this prompt is used. A "## ${promptModes(this.kind).find(([id]) => id === this.mode)[1]}" section there would win once you approve it.`))))
      .child(ui.footer([
        ui.button("reset", "Reset to default", null, true, (cx) => { this.text.set_value(DEFAULTS[this.mode]); delete this.mine[this.mode]; cx.notify(); }),
        div().flex_1(),
        ui.button("cancel", "Cancel", null, true, () => this.close()),
        ui.button("save", "Save", "primary", true, () => this.save()),
      ]));
  }
}
