// Detects Claude Code and Codex account folders (matching repo-launcher) and builds
// launch arguments with the chosen account's environment variable.

import * as fs from "fs/promises";
import { exec, home as localHome, readTextFile, window as appWindow } from "herdr";
import { agentStart, globalAgentSettings, mergeAgentArgs } from "./core.js";

export const ACCOUNT_AGENTS = {
  claude: { env: "CLAUDE_CONFIG_DIR", folder: ".claude", prefix: ".claude" },
  codex: { env: "CODEX_HOME", folder: ".codex", prefix: ".codex" },
};

const platform = () => { try { return appWindow()?.platform ?? "macos"; } catch { return "macos"; } };
const normalize = (p) => String(p ?? "").replace(/\\/g, "/").replace(/\/+$/, "");
const join = (...parts) => parts.map((p, i) => (i === 0 ? normalize(p) : String(p).replace(/^[\\/]+|[\\/]+$/g, ""))).join("/");

export function pathKey(p, isWin = platform() === "windows") {
  const n = normalize(p);
  return isWin || platform() === "macos" ? n.toLowerCase() : n;
}

function expandHome(p, h) {
  const n = normalize(p);
  const homeDir = normalize(h);
  if (!homeDir) return n;
  if (n === "~") return homeDir;
  if (n.startsWith("~/")) return homeDir + n.slice(1);
  return n;
}

export function displayAccountDir(dir, homeDir) {
  const p = normalize(dir);
  const h = normalize(homeDir);
  if (!h) return p;
  if (pathKey(p) === pathKey(h)) return "~";
  if (pathKey(p).startsWith(`${pathKey(h)}/`)) return `~${p.slice(h.length)}`;
  return p;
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

async function claudeEmail(homeDir, dir, isDefault, on) {
  const files = isDefault ? [join(homeDir, ".claude.json"), join(dir, ".claude.json")] : [join(dir, ".claude.json")];
  for (const f of files) {
    try {
      const email = findEmail(await readTextFile(f, { on }));
      if (email) return email;
    } catch { /* best effort */ }
  }
  return null;
}

async function codexEmail(dir, on) {
  try {
    const auth = JSON.parse((await readTextFile(join(dir, "auth.json"), { on })) ?? "{}");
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

export async function detectAccounts(on, homeDir) {
  const h = normalize(homeDir || (!on ? localHome() : ""));
  if (!h) return [];
  const isWin = on ? /^[A-Za-z]:\//.test(h) : platform() === "windows";
  const out = [];
  const seen = new Set();

  const pushAccount = (a) => {
    const key = `${a.agent}|${pathKey(a.dir, isWin)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(a);
  };

  if (!on) {
    const entries = await fs.readdir(h, { withFileTypes: true }).catch(() => []);
    for (const [agent, spec] of Object.entries(ACCOUNT_AGENTS)) {
      const names = entries
        .filter((e) => e.isDirectory() && (e.name === spec.folder || new RegExp(`^\\${spec.prefix}[-_.].+`).test(e.name)))
        .map((e) => e.name)
        .filter((n) => !/(bak|backup|old|tmp)/i.test(n.slice(spec.prefix.length)));
      for (const name of names) {
        const dir = join(h, name);
        const isDefault = name === spec.folder;
        if (!(await isAccountFolder(agent, dir, isDefault))) continue;
        const email = agent === "claude" ? await claudeEmail(h, dir, isDefault, null) : await codexEmail(dir, null);
        const suffix = name.slice(spec.prefix.length).replace(/^[-_.]/, "");
        pushAccount({ agent, dir, label: isDefault ? "default" : suffix, email, isDefault });
      }
    }

    const custom = globalAgentSettings().accounts;
    if (Array.isArray(custom)) {
      for (const a of custom) {
        if (!a?.agent || !ACCOUNT_AGENTS[a.agent] || !a.dir) continue;
        const dir = expandHome(a.dir, h);
        const isDefault = pathKey(dir, isWin) === pathKey(join(h, ACCOUNT_AGENTS[a.agent].folder), isWin);
        const email = a.email ?? (a.agent === "claude" ? await claudeEmail(h, dir, isDefault, null) : await codexEmail(dir, null));
        const label = String(a.label ?? "").trim() || (isDefault ? "default" : dir.split("/").pop());
        pushAccount({ agent: a.agent, dir, label, email, isDefault });
      }
    }
  } else {
    const script = [
      'h=$1; [ -d "$h" ] || exit 0',
      'for d in "$h"/.claude "$h"/.claude[-_.]* "$h"/.codex "$h"/.codex[-_.]*; do',
      '  [ -d "$d" ] || continue',
      '  n=${d##*/}',
      '  if [ "$n" = ".claude" ] || [ "$n" = ".codex" ]; then printf "%s\\n" "$n"; continue; fi',
      '  case "$n" in',
      '    .claude*) for m in .credentials.json .claude.json settings.json projects; do [ -e "$d/$m" ] && { printf "%s\\n" "$n"; break; }; done ;;',
      '    .codex*)  for m in auth.json config.toml sessions; do [ -e "$d/$m" ] && { printf "%s\\n" "$n"; break; }; done ;;',
      '  esac',
      'done',
    ].join("\n");
    const r = await exec("sh", ["-c", script, "sh", h], { on }).catch(() => null);
    const names = (r?.code === 0 ? r.stdout : "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    for (const name of names) {
      const agent = name.startsWith(".claude") ? "claude" : name.startsWith(".codex") ? "codex" : null;
      if (!agent) continue;
      const spec = ACCOUNT_AGENTS[agent];
      if (/(bak|backup|old|tmp)/i.test(name.slice(spec.prefix.length))) continue;
      const isDefault = name === spec.folder;
      const dir = join(h, name);
      const email = agent === "claude" ? await claudeEmail(h, dir, isDefault, on) : await codexEmail(dir, on);
      const suffix = name.slice(spec.prefix.length).replace(/^[-_.]/, "");
      pushAccount({ agent, dir, label: isDefault ? "default" : suffix, email, isDefault });
    }
  }

  return out.sort((a, b) => (b.isDefault - a.isDefault) || a.label.localeCompare(b.label));
}

const psCache = new Map();
async function powershell(on) {
  const key = on ?? "local";
  if (psCache.has(key)) return psCache.get(key);
  const r = await exec("pwsh", ["-NoLogo", "-NoProfile", "-Command", "1"], { on }).catch(() => null);
  const bin = r?.code === 0 ? "pwsh" : "powershell";
  psCache.set(key, bin);
  return bin;
}

const psQuote = (s) => `'${String(s).replace(/['\u2018-\u201B]/g, "$&$&")}'`;

export async function buildAgentLaunch(agent, extra, prompt, account, on, homeDir, globalArgs = []) {
  const merged = mergeAgentArgs(globalArgs, extra);
  const baseArgv = [...(agent.run ?? [agent.key]), ...merged];
  const spec = ACCOUNT_AGENTS[agent?.key];
  if (!account || account.isDefault || !spec) return agentStart(baseArgv, prompt);

  const fullArgv = prompt ? [...baseArgv, prompt] : baseArgv;
  const isWin = on ? Boolean(homeDir && /^[A-Za-z]:\//.test(homeDir)) : platform() === "windows";
  if (isWin) {
    const ps = await powershell(on);
    const dir = account.dir.replace(/\//g, "\\");
    const command = `$env:${spec.env}=${psQuote(dir)}; & ${fullArgv.map(psQuote).join(" ")}`;
    return { argv: [ps, "-NoLogo", "-NoProfile", "-Command", command] };
  }
  return { argv: ["env", `${spec.env}=${account.dir}`, ...fullArgv] };
}
