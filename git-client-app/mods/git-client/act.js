import * as fs from "fs/promises";
import { exec, notify, readTextFile, writeTextFile, setShared, openOverlay, appHome, run, panes, spaces, window } from "herdr";
import { dialogFor, dialogHeight, doneText } from "./git.js";
import { describeError, errorDialogHeight } from "./errors.js";
import { samePath } from "./refs.js";
import { executeAction } from "./execute.js";
import { worktrees } from "./core.js";

// Hunk patches of a local repository go through a file under the app's data folder.
const io = {
  async writePatch(text) {
    const dir = `${appHome()}/data/git-client`;
    await fs.mkdir(dir, { recursive: true }).catch(() => {});
    const file = `${dir}/hunk-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.patch`;
    await fs.writeFile(file, text);
    return file;
  },
  async remove(file) { await fs.unlink(file).catch(() => {}); },
  // Adds the line of an ignore file when it is not there. An unfinished last line ends first.
  async appendLine(file, line) {
    const text = await readTextFile(file).catch(() => null);
    if (text != null && text.split(/\r?\n/).includes(line)) return;
    const base = text ?? "", eol = base.includes("\r\n") ? "\r\n" : "\n";
    await writeTextFile(file, `${base}${base && !base.endsWith("\n") ? eol : ""}${line}${eol}`, text);
  },
};

export function openErrorDialog(err, ctx = null) {
  const error = typeof err === "string" ? describeError(null, err) : err;
  openOverlay({ mod: "git-client", kind: "dialog", width: 500, height: errorDialogHeight(error), props: { role: "error", error, ctx } });
}

// Runs an action's git commands in order, stopping at the first failure. Every
// copy of the panel reads the repository again after, whether or not its folder watch saw the change.
export async function perform(action, values, ctx, { toast = true, quiet = false } = {}) {
  try {
    if (action.type === "addWorktree" || action.type === "removeWorktree") return await viaCore(action, values, ctx, { quiet });
    const result = await executeAction(action, values, ctx, exec, io);
    if (!result.ok) {
      const error = result.error ?? describeError(action, result.message, values);
      if (toast) openErrorDialog(error, ctx);
      return { ...result, message: error.summary, error };
    }
    if (!quiet) notify({ title: doneText(action, values), level: "success", timeout: 3000 });
    return { ok: true };
  } catch (e) {
    const error = describeError(action, String(e?.message ?? e), values);
    if (toast) openErrorDialog(error, ctx);
    return { ok: false, message: error.summary, error };
  } finally {
    setShared("git-client.changed", { at: Date.now(), type: action.type, root: ctx?.root ?? null, on: ctx?.on ?? null });
  }
}

// New and Remove worktree go through PowerMods Core: its folder (Settings), its setup (files to copy, commands
// in a "setup" tab), a new space. Remove also closes the spaces that work only in that folder.
async function viaCore(action, values, ctx, { quiet }) {
  const wt = worktrees();
  if (action.type === "removeWorktree") {
    await wt.remove({ repo: ctx.root, path: action.path, on: ctx.on ?? null, force: Boolean(values.force), branch: action.branch });
    if (!quiet) notify({ title: doneText(action, values), level: "success", timeout: 3000 });
    return { ok: true };
  }
  const name = String(values.name ?? "").trim();
  const r = await wt.create({ repo: ctx.root, branch: name, choice: values.choice, on: ctx.on ?? null, path: String(values.path ?? "").trim() || undefined, select: values.open !== false, name });
  if (!quiet) notify({ title: r.setup === "running" ? `Setting up the worktree of ${name}` : doneText(action, values), body: r.path, level: "success", timeout: 3000 });
  return { ok: true };
}

// Opens the action's dialog; false when it has none and should run at once.
export function openDialog(action, ctx) {
  if (action.type === "mergeAgent") {
    openOverlay({ mod: "git-client", kind: "dialog", width: 640, height: 560, props: { role: "agent", ctx, merge: action } });
    return true;
  }
  if (action.type === "addWorktree") {
    openOverlay({ mod: "git-client", kind: "dialog", width: 480, height: 540, props: { role: "worktree", action, ctx } });
    return true;
  }
  if (action.type === "submoduleChooseBranch") {
    openOverlay({ mod: "git-client", kind: "dialog", width: 480, height: 500, props: { role: "submoduleBranch", action, ctx } });
    return true;
  }
  const spec = dialogFor(action, ctx);
  if (!spec) return false;
  const width = action.type === "prMerge" ? 480 : 420;
  openOverlay({ mod: "git-client", kind: "dialog", width, height: dialogHeight(spec), props: { role: "dialog", action, ctx } });
  return true;
}

// A worktree in Herdr: the space whose terminal is in that folder, else a new space there.
export function openWorktree(path, on, name = null) {
  const pane = panes().find((p) => p.cwd && samePath(p.cwd, path));
  const space = pane ? spaces().find((s) => s.tabs.some((t) => t.id === pane.tab) && (s.machine ?? null) === (on ?? null)) : null;
  if (space) { run("space.select", { id: space.id }); return; }
  run("space.new", { folder: path, machine: on ?? "", ...(name ? { name } : {}) });
}

// A PowerShell script for -EncodedCommand: base64 of its UTF-16LE text, so no quote of a path can break it.
function encodePs(script) {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const bytes = [];
  for (let i = 0; i < script.length; i++) { const c = script.charCodeAt(i); bytes.push(c & 255, c >> 8); }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i], bytes[i + 1], bytes[i + 2]];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += abc[(n >> 18) & 63] + abc[(n >> 12) & 63] + (b === undefined ? "=" : abc[(n >> 6) & 63]) + (c === undefined ? "=" : abc[n & 63]);
  }
  return out;
}

// Opens files in conflict in the merge tool of the person's git config (merge.tool), with no terminal: git mergetool
// runs hidden and on its own, and this returns at once. When the tool closes, git stages each file that it saved.
// A file left as it was stays in conflict: git's question "Was the merge successful?" reads an empty input.
// A merge tool is a desktop program: not for a folder on another machine.
export async function openMergeTool(paths, ctx) {
  if (!ctx?.root || ctx.on || !paths?.length) return;
  const set = await exec("git", ["config", "--get", "merge.tool"], { cwd: ctx.root }).catch(() => null);
  const tool = set?.code === 0 ? set.stdout.trim() : "";
  if (!tool) {
    notify({ title: "No merge tool", body: "Set one in your git config, for example: git config --global merge.tool vscode", level: "warning" });
    return;
  }
  const args = ["mergetool", "--no-prompt", "--", ...paths];
  let r;
  if (window()?.platform === "windows") {
    const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
    // Start-Process joins the arguments with spaces: each one goes in double quotes ([char]34).
    const list = args.map((a) => `([char]34 + ${q(a)} + [char]34)`).join(", ");
    const script = [
      "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'",
      "$in = [IO.Path]::GetTempFileName(); $out = [IO.Path]::GetTempFileName(); $err = [IO.Path]::GetTempFileName()",
      `Start-Process -FilePath 'git' -ArgumentList @(${list}) -WorkingDirectory ${q(ctx.root)} -WindowStyle Hidden -RedirectStandardInput $in -RedirectStandardOutput $out -RedirectStandardError $err`,
    ].join("\n");
    r = await exec("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodePs(script)], { cwd: ctx.root })
      .catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
  } else {
    r = await exec("sh", ["-c", 'nohup git mergetool --no-prompt -- "$@" </dev/null >/dev/null 2>&1 &', "sh", ...paths], { cwd: ctx.root })
      .catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
  }
  if (r.code !== 0) {
    notify({ title: "The merge tool did not open", body: String(r.stderr || r.stdout || "").trim().slice(0, 300) || `git mergetool failed (${tool})`, level: "error" });
    return;
  }
  notify({
    title: `Opening ${tool}`,
    body: paths.length === 1 ? `${paths[0]}: save and close the tool. Git then stages the file.`
      : `${paths.length} files, one after the other: save and close the tool for each. Git then stages the file.`,
    level: "info", timeout: 5000,
  });
}

// Where a popup menu opens: the spot of the click. "pointer" is the last spot that the layout saw,
// so in a dialog (the dock's panel dialog) it is wrong.
export function atEvent(e) {
  const p = e?.position;
  return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : "pointer";
}

// One file of a stash as a patch into "git apply": a git alias runs the pipe in git's own sh, here and on another
// machine. $1 the stash, $2 the path, $3 "" or "-3".
const STASH_FILE = '!f() { git diff --binary --no-color --no-ext-diff --no-textconv --no-renames "$1^1" "$1" -- "$2" | git apply $3; }; f';
const firstLine = (r) => String(r?.stderr || r?.stdout || "").trim().split(/\r?\n/).filter(Boolean).pop() ?? "";

// Applies only some files of a stash, one at a time, so one file that cannot apply does not stop the others
// (git stash apply stops at the first). A tracked file: its patch, else a 3-way merge that can leave conflict
// markers. A file that the stash kept untracked: copied when no file is there. The stash stays.
export async function applyStashFiles(stash, paths, ctx) {
  if (!ctx?.root || !paths?.length) return;
  const ref = stash.hash || stash.ref, label = stash.ref ?? "the stash";
  const git = (args) => exec("git", args, { cwd: ctx.root, on: ctx.on ?? undefined }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  const u = await git(["ls-tree", "-r", "-z", "--name-only", `${ref}^3`]);
  const untracked = new Set(u.code === 0 ? u.stdout.split("\0").filter(Boolean) : []);
  const applied = [], conflicts = [], failed = [];
  try {
    for (const p of paths) {
      if (untracked.has(p)) {
        const [tracked, here] = await Promise.all([git(["ls-files", "-c", "--", p]), git(["ls-files", "-o", "--", p])]);
        if (tracked.stdout.trim() || here.stdout.trim()) { failed.push({ path: p, why: "a file is already there" }); continue; }
        const r = await git(["restore", `--source=${ref}^3`, "--worktree", "--", p]);
        if (r.code === 0) applied.push(p); else failed.push({ path: p, why: firstLine(r) });
        continue;
      }
      const plain = await git(["-c", `alias.gc-stash-file=${STASH_FILE}`, "gc-stash-file", ref, p, ""]);
      if (plain.code === 0) { applied.push(p); continue; }
      const merged = await git(["-c", `alias.gc-stash-file=${STASH_FILE}`, "gc-stash-file", ref, p, "-3"]);
      if (merged.code === 0) { applied.push(p); continue; }
      const unmerged = await git(["ls-files", "-u", "--", p]);
      if (unmerged.stdout.trim()) conflicts.push(p);
      else failed.push({ path: p, why: /does not match index/.test(merged.stderr) ? "it has changes of yours that the stash changes too" : firstLine(merged) || firstLine(plain) });
    }
  } finally {
    setShared("git-client.changed", { at: Date.now(), type: "stashApply", root: ctx.root, on: ctx.on ?? null });
  }
  const lines = [
    ...conflicts.map((p) => `${p}: in conflict, fix it and stage it`),
    ...failed.map((f) => `${f.path}: not applied, ${f.why}`),
  ];
  const n = applied.length + conflicts.length;
  notify({
    title: lines.length ? `Applied ${n} of ${paths.length} files from ${label}` : `Applied ${n === 1 ? paths[0] : `${n} files`} from ${label}`,
    body: lines.length ? lines.slice(0, 6).join("\n") + (lines.length > 6 ? `\nand ${lines.length - 6} more` : "") : undefined,
    level: failed.length ? "error" : conflicts.length ? "warning" : "success",
    timeout: lines.length ? 12000 : 3000,
  });
}

// Asks the copies that show the repository `root` to open a stash with its files, to pick the ones to apply.
export function showStashFiles(hash, root, on) {
  setShared("git-client.show", { stashFiles: { hash, root, on: on ?? null }, at: Date.now() });
}

// Asks every copy of the panel to show a tab (a menu or a dialog has no panel of its own).
export function showTab(tab) {
  setShared("git-client.show", { tab, at: Date.now() });
}

// Asks every copy to show a submodule (a path from the repository's top folder) in place of its repository.
export function showSubmodule(root, path, on, meta = {}) {
  setShared("git-client.show", { sub: { cwd: `${root}/${path}`, on: on ?? null, name: path, parentRoot: root, ...meta }, at: Date.now() });
}

// Asks the copies that show the repository `root` to show another checkout of it (a worktree) in its place.
export function showWorktree(path, root, on) {
  setShared("git-client.show", { worktree: { cwd: path, root, on: on ?? null }, at: Date.now() });
}

// Asks every copy to show the history or the blame of a file (a path from the repository's top folder).
export function showFile(path, mode) {
  setShared("git-client.show", { file: path, mode, at: Date.now() });
}

// Asks every copy to compare two commits in History.
export function showCompare(a, b, root = null, on = null) {
  setShared("git-client.show", { compare: { a, b, root, on: on ?? null }, at: Date.now() });
}

// Asks every copy to filter the History graph to a single branch.
export function showBranchFilter(branch, root = null, on = null) {
  setShared("git-client.show", { branchFilter: { branch, root, on: on ?? null }, at: Date.now() });
}
