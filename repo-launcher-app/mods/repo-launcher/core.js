// The client of PowerMods Core (powermods-core-app). The core puts its API on globalThis.powermods: a mod
// cannot import a file of another mod. This file is the same in every mod that uses the core: the source is
// powermods-core-app/client/core.js, and `node tools/sync-core-client.mjs` copies it (--check compares).

import { shared, setShared } from "herdr";

const NEED = 1; // the API version that this file needs

const MISSING = "PowerMods Core is not running in this layout. Show the Main dock or the Kanban layout: their status row runs it. See https://github.com/dougcunha/herdr-mods/tree/main/powermods-core-app";

/** The API of the core, or an Error with a message for the person when the core is not running or too old. */
export function core() {
  const p = globalThis.powermods;
  if (!p || typeof p.alive !== "function" || !p.alive()) throw new Error(MISSING);
  if ((p.version ?? 0) < NEED) throw new Error("PowerMods Core is too old for this mod. Update the mods (PowerMods, Update mods).");
  return p;
}

/** The worktree service of the core (see core()). */
export const worktrees = () => core().worktree;

/** The worktree service, or null when the core is not running (for things that only show). */
export function maybeWorktrees() {
  try { return core().worktree; } catch { return null; }
}

// Herdr gives the `task` to the agent as the last argument of `argv`. Some agents
// do not read a prompt from a bare argument: Antigravity (agy) reads it only after -i,
// and OpenCode reads it only after --prompt (a bare argument is a directory or subcommand).
const PROMPT_FLAG = { agy: "-i", opencode: "--prompt" };

/** The `argv` and `task` fields for `space.new` or `tab.new` that start this agent with this first message. */
export function agentStart(argv, task) {
  const prog = String(argv?.[0] ?? "").split(/[\\/]/).pop().replace(/\.(exe|cmd|bat|ps1)$/i, "").toLowerCase();
  const flag = prog === "opencode" && argv?.[1] === "run" ? null : PROMPT_FLAG[prog];
  if (flag && task) return { argv: [...argv, flag, task] };
  return task ? { argv, task } : { argv };
}

export const AGENTS_KEY = "powermods-core.agents";

export const COMMON_AGENT_FLAGS = {
  claude: [
    { flag: "--dangerously-skip-permissions", tip: "Bypass all permission prompts" },
    { flag: "--permission-mode acceptEdits", tip: "Auto-accept file edits" },
    { flag: "--permission-mode plan", tip: "Start in plan mode" },
    { flag: "--verbose", tip: "Show verbose output" },
  ],
  codex: [
    { flag: "--yolo", tip: "Bypass approvals and sandbox" },
    { flag: "--full-auto", tip: "Workspace-write sandbox with on-request approval" },
    { flag: "--search", tip: "Enable web search" },
  ],
  copilot: [
    { flag: "--allow-all", tip: "Allow all tools, paths and URLs" },
    { flag: "--yolo", tip: "Alias for --allow-all" },
    { flag: "--autopilot", tip: "Enable autopilot mode" },
  ],
  opencode: [
    { flag: "--auto", tip: "Auto-approve actions" },
    { flag: "--continue", tip: "Continue the last session" },
  ],
  antigravity: [
    { flag: "--dangerously-skip-permissions", tip: "Bypass permission prompts" },
    { flag: "--yolo", tip: "Auto-approve actions" },
  ],
  gemini: [
    { flag: "--yolo", tip: "Auto-approve all tool calls" },
    { flag: "--sandbox", tip: "Run inside sandbox" },
  ],
  amp: [
    { flag: "--dangerously-allow-all", tip: "Auto-approve all tool calls" },
  ],
  cursor: [
    { flag: "--force", tip: "Auto-approve actions" },
  ],
  pi: [
    { flag: "--verbose", tip: "Show verbose output" },
  ],
};

/** Splits shell-style argument text into tokens, respecting single and double quotes. */
export function splitArgs(text) {
  const out = [];
  let cur = "";
  let quote = null;
  let started = false;
  for (const c of String(text ?? "")) {
    if (quote) {
      if (c === quote) quote = null;
      else cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      started = true;
    } else if (/\s/.test(c)) {
      if (started || cur) out.push(cur);
      cur = "";
      started = false;
    } else {
      cur += c;
    }
  }
  if (started || cur) out.push(cur);
  return out;
}

const joinArgs = (tokens) => tokens.map((tok) => (/\s/.test(tok) ? `"${tok.replace(/"/g, '\\"')}"` : tok)).join(" ");

/** True when `flag` (which may contain multiple tokens) appears contiguously in `text`. */
export function hasFlag(text, flag) {
  const tokens = splitArgs(text);
  const needle = splitArgs(flag);
  if (!needle.length || tokens.length < needle.length) return false;
  for (let i = 0; i <= tokens.length - needle.length; i++) {
    if (needle.every((t, j) => tokens[i + j] === t)) return true;
  }
  return false;
}

/** Removes all occurrences of `flag` from `text` if present, otherwise appends it. */
export function toggleFlag(text, flag) {
  const tokens = splitArgs(text);
  const needle = splitArgs(flag);
  if (!needle.length) return String(text ?? "");
  if (hasFlag(text, flag)) {
    const out = [];
    for (let i = 0; i < tokens.length; ) {
      if (i <= tokens.length - needle.length && needle.every((t, j) => tokens[i + j] === t)) {
        i += needle.length;
      } else {
        out.push(tokens[i++]);
      }
    }
    return joinArgs(out);
  }
  return joinArgs([...tokens, ...needle]);
}

/** Global agent defaults (`args` and `accounts`), falling back to `repo-launcher.settings` if uninitialized. */
export function globalAgentSettings() {
  const g = shared(AGENTS_KEY);
  const rl = shared("repo-launcher.settings");
  const hasGlobal = Boolean(g && typeof g === "object");
  const srcArgs = hasGlobal ? g.args : rl?.args;
  const srcAccounts = hasGlobal ? g.accounts : rl?.accounts;
  return {
    args: srcArgs && typeof srcArgs === "object" && !Array.isArray(srcArgs) ? { ...srcArgs } : {},
    accounts: Array.isArray(srcAccounts) ? [...srcAccounts] : [],
  };
}

/** Saves global agent defaults (`args` and `accounts`) to `powermods-core.agents`. */
export function saveGlobalAgentSettings(patch) {
  const cur = globalAgentSettings();
  const next = { ...cur, ...(typeof patch === "function" ? patch(cur) : patch) };
  setShared(AGENTS_KEY, next);
  return next;
}

/** Raw startup flag string for `agentKey`, or `""`. */
export function globalAgentArgsRaw(agentKey) {
  if (!agentKey) return "";
  const args = globalAgentSettings().args;
  if (typeof args[agentKey] === "string") return args[agentKey].trim();
  const lower = String(agentKey).toLowerCase();
  const hit = Object.entries(args).find(([k, v]) => k.toLowerCase() === lower && typeof v === "string");
  return hit ? hit[1].trim() : "";
}

/** Parsed startup flags array for `agentKey`. */
export function globalAgentArgs(agentKey) {
  return splitArgs(globalAgentArgsRaw(agentKey));
}

/** Merges global default args with dialog/caller extra args so explicit `--model`/`--effort` and duplicate flags don't collide. */
export function mergeAgentArgs(globalList = [], extraList = []) {
  const g = Array.isArray(globalList) ? globalList : [];
  const e = Array.isArray(extraList) ? extraList : [];
  const hasModel = e.some((t) => t === "--model" || t === "-m" || String(t).startsWith("--model="));
  const hasEffort = e.some((t) => t === "--effort" || String(t).startsWith("--effort="));
  const extraFlags = new Set(e.filter((t) => typeof t === "string" && t.startsWith("-")));

  const filtered = [];
  for (let i = 0; i < g.length; i++) {
    const t = g[i];
    if (hasModel && (t === "--model" || t === "-m")) { i++; continue; }
    if (hasModel && String(t).startsWith("--model=")) continue;
    if (hasEffort && t === "--effort") { i++; continue; }
    if (hasEffort && String(t).startsWith("--effort=")) continue;
    if (extraFlags.has(t)) continue;
    filtered.push(t);
  }
  return [...filtered, ...e];
}
