// The Changes tab: the files in conflict, staged and not staged, the diff of one of them with its
// hunks, and the commit box (amend, commit all, push after, AI message).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextareaState, Textarea, h_resizable, resizable_panel } from "gpui-base";
import { mkdir, readdir } from "fs/promises";
import { draftsDir, formatRecoveryBanner } from "./panel-bridge.js";
import { draftKey, invalidateQuotaCache, readDraft } from "./draft-store.js";
import { createDraftWriter } from "./draft-writer.js";
import { recordDiagnostic } from "./diagnostics.js";
import { appHome, shared, writeTextFile, exec, readTextFile, theme, notify, openOverlay, setShared } from "herdr";
import { READ, PATCH, parsePatch, hunkPatch, patchRows, newFileRows, menuFor, menuHeight, opPathArgs, opOf, OP_FILES, gitError, isImagePath, isSvgPath, parseUnmerged } from "./git.js";
import { perform, openDialog, openErrorDialog, atEvent, openMergeTool } from "./act.js";
import { describeError } from "./errors.js";
import { icon } from "./menu.js";
import { dialogSize } from "./ui.js";
import { fileToolbar, fileEntries, statusIcon, TreeState } from "./filelist.js";
import { FileFilter } from "./filefilter.js";
import { sectionTitle, segment } from "./ui.js";
import { DiffView, VIEW_KEY, WS_KEY, currentView, ignoreWhitespace } from "./diffview.js";
import { ImageDiffView, sweepStagedImages } from "./imageview.js";
import { generateMessage } from "./ai.js";
import { emptySelection, isPicked, clickRow, clickCheckbox, selectAll, pruneSelection, selectedFiles, stepIndex } from "./selection.js";

const ROW = 26, TITLE = 28;
// Rows shown in one list: the lists are plain rows, not a virtual list.
const SHOWN = 300;
const OP_NAMES = { merge: "Merge", rebase: "Rebase", "cherry-pick": "Cherry-pick", revert: "Revert" };
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// numstat -z: "add\tdel\tpath\0" per file.
function parseNumstat(text) {
  const out = new Map();
  for (const entry of String(text ?? "").split("\0")) {
    const [a, d, ...parts] = entry.split("\t");
    if (!parts.length) continue;
    out.set(parts.join("\t"), { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" });
  }
  return out;
}

function commitDraftSession({ storeIo, dir, onStatus }) {
  let schedule;
  const writer = createDraftWriter({ storeIo, dir, onStatus, scheduleFn: (ms, fn) => schedule?.(ms, fn) });
  const recordFor = (worktree, machine = null) => ({ panelId: "changes", worktree, machine, targetRel: "commit-message" });
  const keyFor = (worktree, machine) => draftKey(recordFor(worktree, machine));
  return {
    capture(snapshot, scheduleFn) {
      schedule = scheduleFn;
      const { worktree, machine, head, text, amend, all } = snapshot;
      try { writer.schedule({ ...recordFor(worktree, machine), head, payload: { text, amend, all } }); }
      finally { schedule = null; }
    },
    async lookup(worktree, machine) {
      const key = keyFor(worktree, machine);
      const result = await writer.flushNow(key);
      return result.ok ? readDraft(storeIo, dir, key) : result;
    },
    async flush(worktree, handoff = false, machine = null) {
      if (handoff) invalidateQuotaCache(dir);
      if (worktree) return writer.flushNow(keyFor(worktree, machine));
      const results = Object.values(await writer.flushNow());
      return results.find(r => !r.ok) || { ok: true, revision: Math.max(0, ...results.map(r => r.revision || 0)) };
    },
    latestRevision: (worktree, machine) => writer.latestRevision(keyFor(worktree, machine)),
    clearMatching: (worktree, revision, machine) => writer.clearMatching(keyFor(worktree, machine), revision),
    dispose: writer.dispose,
  };
}

export class Changes {
  constructor(host) { this.host = host; }

  init(cx) {
    this.staged = new Map(); this.unstaged = new Map(); this.op = null; this.opSides = null;
    this.opPathCache = new Map();
    this.lastWs = ignoreWhitespace();
    this.sel = null; this.picked = emptySelection(); this.closed = false; this.patch = null; this.diffNote = null;
    this.diff = new DiffView(`gc-diff-${Math.random().toString(36).slice(2)}`);
    this.image = new ImageDiffView(`gc-img-${Math.random().toString(36).slice(2)}`);
    this.listScroll = ScrollHandle.new();
    this.fileFilter = new FileFilter("gc-ff");
    // A file that the filter hides is not selected any more: the buttons act on what shows.
    this.fileFilter.init(() => { this.picked = pruneSelection(this.picked, this.listsBySide()); });
    this.imageAsText = false;
    cx.spawn(async () => { await sweepStagedImages(); });
    this.amend = false; this.all = false; this.push = false; this.hover = null;
    this.message = "";
    this.editSeq = 0;
    this.dismissedRecovery = new Set();
    this.draftDir = draftsDir(appHome(), shared);
    this.drafts = commitDraftSession({ dir: this.draftDir, storeIo: { readTextFile, writeTextFile, mkdir, readdir },
      onStatus: status => {
        if (status.key === this.currentDraftKey) this.draftStatus = status;
        if (!status.ok) this.logDraft("draft-write", status);
      } });
    this.input = TextareaState.new({ placeholder: "Commit message", rows: 2 });
    this.input.set_auto_grow(2, 8);
    this.input.on("change", (_e, cx) => {
      if (this.suppressDraftCapture || this.input.value() === this.message || this.host.locked()) return;
      this.autoFilled = false;
      const had = Boolean(this.message.trim());
      this.message = this.input.value();
      this.captureDraft(cx);
      if (had !== Boolean(this.message.trim())) cx.notify();
    });
    // Ctrl+Enter (Cmd+Enter) commits; a plain Enter is a new line of the message.
    this.input.on("submit", (e, cx) => { if (e?.secondary) this.commit(cx); });
    this.input.on("focus", (_e, cx) => { this.host.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.host.typing = false; cx.notify(); });
  }

  files() { return this.host.history.files ?? []; }
  conflicts() { return this.files().filter((f) => f.conflict); }
  stagedFiles() { return this.files().filter((f) => f.staged); }
  unstagedFiles() { return this.files().filter((f) => f.unstaged); }
  // The lists as they show, with the filter applied. The commit and the banner use the full ones above.
  listsBySide() {
    const files = this.fileFilter.apply(this.files());
    return { conflict: files.filter((f) => f.conflict), staged: files.filter((f) => f.staged), unstaged: files.filter((f) => f.unstaged) };
  }

  // A new folder: nothing of the old one stays.
  resetFolder(cx) {
    const outgoing = this.draftWorktree, machine = this.draftMachine;
    if (outgoing && this.dirtyDraft) cx.spawn(async () => { await this.drafts.flush(outgoing, false, machine); });
    this.editSeq++;
    this.draftWorktree = this.draftMachine = this.draftHead = this.currentDraftKey = null;
    this.restoredRevision = this.draftStatus = this.recovery = null;
    this.headChanged = this.draftPending = this.autoFilled = false;
    this.staged = new Map(); this.unstaged = new Map(); this.op = null; this.opSides = null; this.sel = null; this.picked = emptySelection(); this.closed = false;
    this.patch = null; this.diff.setRows([]); this.image.clear(); this.imageAsText = false; this.diffNote = null; this.amend = false; this.all = false;
    this.fileFilter.reset();
    this.setMessage("");
  }

  logDraft(step, status) {
    const filePath = this.draftDir.slice(0, -6) + "diagnostics.git-client.json";
    const rawEvent = { step, role: this.host.companion ? "companion" : "primary", panel: "changes",
      outcome: status.outcome || (status.ok ? "ok" : "error"), code: status.code, draftRevision: status.revision };
    void recordDiagnostic({ source: "git-client", rawEvent, filePath,
      io: { readTextFile, writeTextFile: async (file, text) => writeTextFile(file, text, await readTextFile(file)) } });
  }

  setMessage(value) {
    this.suppressDraftCapture = true;
    try { this.message = value; this.input.set_value(value); }
    finally { this.suppressDraftCapture = false; }
  }

  captureDraft(cx) {
    if (!this.draftWorktree || this.recovery || this.autoFilled || this.draftPending) return;
    this.editSeq++;
    this.draftStatus = null;
    this.dirtyDraft = true;
    this.drafts.capture({ worktree: this.draftWorktree, machine: this.draftMachine, head: this.draftHead, text: this.message,
      amend: this.amend, all: this.all }, cx && ((ms, fn) => cx.timer.after(ms, tick => {
        fn();
        tick.timer.after(100, later => later.notify());
      })));
  }

  flushDraft(handoff = false) {
    return this.drafts.flush(null, handoff);
  }

  suspend(cx) {
    this.seq = (this.seq || 0) + 1;
    this.context = null;
    if (this.dirtyDraft) cx.spawn(async () => { await this.flushDraft(); });
  }

  async dispose() {
    if (this.dirtyDraft) await this.flushDraft();
    this.drafts.dispose();
    await this.image?.dispose?.();
  }

  lookupDraft(cx, worktree) {
    const context = this.context;
    this.draftPending = true;
    cx.spawn(async cx => {
      const res = await this.drafts.lookup(worktree, this.draftMachine);
      if (this.context !== context || worktree !== this.draftWorktree) return;
      this.draftPending = false;
      if (res.ok && res.record.status === "active") {
        this.recovery = res.record;
        this.kept = this.dismissedRecovery.has(res.record.key);
        this.headChanged = !!res.record.payload.amend && res.record.head !== this.draftHead;
        if (this.host.isWide()) this.host.openInspector("changes", cx, { notify: false });
      } else if (!res.ok && res.code !== "NOT_FOUND") {
        this.draftStatus = res;
        this.logDraft("draft-read", res);
      }
      cx.notify();
    });
  }

  recoveryKey(e, cx) {
    if (!this.recovery || this.kept || !["r", "k", "d"].includes(e.key) ||
        e.modifiers?.control || e.modifiers?.platform || e.modifiers?.alt) return false;
    this.recover(e.key, cx);
    return true;
  }

  recover(action, cx) {
    const record = this.recovery;
    if (!record || this.host.locked()) return;
    if (action === "k") {
      this.kept = true;
      this.dismissedRecovery.add(record.key);
      this.logDraft("recover", { code: "USER_DECLINED", outcome: "declined", revision: record.revision });
    } else if (action === "d") {
      cx.spawn(async cx => {
        const result = await this.drafts.clearMatching(record.worktree, record.revision, record.machine);
        if (this.recovery === record && result.cleared) this.recovery = null;
        if (this.recovery === record && !result.cleared) this.lookupDraft(cx, record.worktree);
        this.logDraft("draft-clear", result);
        cx.notify();
      });
    } else {
      this.recovery = null;
      this.dismissedRecovery.delete(record.key);
      this.setMessage(record.payload.text);
      this.amend = !!record.payload.amend;
      this.all = !!record.payload.all;
      this.restoredRevision = record.revision;
      this.logDraft("recover", { ok: true, revision: record.revision });
      cx.timer.after(40, () => this.input.focus());
    }
    cx.notify();
  }

  recoveryBox(t) {
    const box = v_flex().p(8).gap(6).text_size(12).text_color(t.foreground);
    const button = (label, action) => div().id("recover-" + action).rounded(5).px(8).py(4).bg(t.raised)
      .cursor_pointer().hover(s => s.bg(t.hover)).on_click((_, cx) => {
        if (action === "show") { this.kept = false; this.host.handle.focus(); cx.notify(); }
        else this.recover(action, cx);
      }).child(label);
    if (this.kept) return box.child(button("Review saved commit message", "show"));
    return box.child(formatRecoveryBanner({ ...this.recovery, baseHead: this.recovery.head }))
      .when(this.headChanged, el => el.child("HEAD changed. Review the message before amending."))
      .child(h_flex().gap(4).flex_wrap().child(button("Restore (R)", "r"))
        .child(button("Keep for later (K)", "k")).child(button("Discard (D)", "d")));
  }


  showingImage() {
    return Boolean(this.sel && isImagePath(this.sel.path) && !(isSvgPath(this.sel.path) && this.imageAsText));
  }

  // After every read of the repository: the counts, the operation in progress and the shown diff.
  reload(cx) {
    const h = this.host.history, root = h.root, on = h.on, context = h.context;
    if (context !== this.context) { this.resetFolder(cx); this.context = context; }
    if (root && !this.draftWorktree) {
      this.draftWorktree = root;
      this.draftMachine = on ?? null;
      this.draftHead = h.head;
      this.currentDraftKey = draftKey({ worktree: root, machine: on, panelId: "changes", targetRel: "commit-message" });
      this.lookupDraft(cx, root);
    } else if (this.draftWorktree && h.head !== this.draftHead) {
      if (this.amend) this.headChanged = true;
      else this.draftHead = h.head;
    }
    // No cx.notify() here: reload can run inside a render (a new folder), and a render follows anyway.
    if (!root) return;
    const seq = this.seq = (this.seq ?? 0) + 1, stale = () => this.host.isSuspended() || this.seq !== seq || this.host.history.context !== context;
    const git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
    const repoKey = `${on ?? ""}\0${root}`;
    const hasStaged = this.stagedFiles().length > 0;
    const hasTrackedUnstaged = this.unstagedFiles().some((f) => !f.untracked);
    const cachedOpPaths = this.opPathCache.get(repoKey) ?? null;
    cx.spawn(async (cx) => {
      try {
        const [staged, unstaged, paths] = await Promise.all([
          hasStaged ? git(["diff", "--cached", "--numstat", "-z", "--no-renames"]) : null,
          hasTrackedUnstaged ? git(["diff", "--numstat", "-z", "--no-renames"]) : null,
          cachedOpPaths ? null : git(opPathArgs()),
        ]);
        if (stale()) return;
        this.staged = staged?.code === 0 ? parseNumstat(staged.stdout) : new Map();
        this.unstaged = unstaged?.code === 0 ? parseNumstat(unstaged.stdout) : new Map();
        // The files under .git that say which operation is in progress.
        const keys = Object.keys(OP_FILES);
        let list = cachedOpPaths;
        if (!list && paths?.code === 0) {
          list = paths.stdout.split("\n").map((p) => p.trim()).filter(Boolean);
          if (list.length === keys.length) this.opPathCache.set(repoKey, list);
        }
        const found = {};
        if (list && list.length === keys.length) {
          await Promise.all(keys.map(async (k, i) => {
            const p = /^([a-zA-Z]:)?[\\/]/.test(list[i]) ? list[i] : `${root}/${list[i]}`;
            found[k] = await readTextFile(p, { on }).catch(() => null);
          }));
        }
        if (stale()) return;
        this.op = opOf(found);
        this.opSides = this.op ? await this.loadOpSides(git, this.op, found) : null;
        if (stale()) return;
        this.picked = pruneSelection(this.picked, this.listsBySide());
        const files = this.files();
        if (this.sel && !files.some((f) => f.path === this.sel.path && this.sideOf(f, this.sel.side))) { this.sel = null; this.patch = null; this.diff.setRows([]); this.image.clear(); this.imageAsText = false; }
        // The first file shows until you pick another, as in Herdr's Changes panel.
        if (!this.sel && !this.closed) {
          const first = this.conflicts()[0] ? { f: this.conflicts()[0], side: "conflict" } : this.stagedFiles()[0] ? { f: this.stagedFiles()[0], side: "staged" }
            : this.unstagedFiles()[0] ? { f: this.unstagedFiles()[0], side: "unstaged" } : null;
          if (first) this.sel = { path: first.f.path, side: first.side };
        }
        if (this.sel) await this.loadDiff(cx, seq, true);
      } catch (e) { if (!stale()) this.diffNote = String(e?.message ?? e); }
      cx.notify();
    });
  }

  sideOf(f, side) { return side === "conflict" ? f.conflict : side === "staged" ? f.staged : f.unstaged; }

  async loadOpSides(git, op, found) {
    const theirsRef = { merge: "MERGE_HEAD", rebase: "REBASE_HEAD", "cherry-pick": "CHERRY_PICK_HEAD", revert: "REVERT_HEAD" }[op];
    const readSide = async (target, fallbackRef = null) => {
      if (!target) return { ref: fallbackRef, hash: null, subject: null };
      const [metaRes, nameRes] = await Promise.all([
        git(["show", "-s", "--format=%h%x1f%D%x1f%s", target]).catch(() => null),
        git(["name-rev", "--name-only", "--always", "--no-undefined", target]).catch(() => null),
      ]);
      if (!metaRes || metaRes.code !== 0) return { ref: fallbackRef, hash: null, subject: null };
      const [hash, dec, subject] = metaRes.stdout.trimEnd().split("\x1f");
      let local = null, tag = null, remote = null;
      for (const raw of (dec ?? "").split(", ").filter(Boolean)) {
        if (raw === "HEAD") continue;
        if (raw.startsWith("HEAD -> ")) { local ??= raw.slice(8); continue; }
        if (raw.startsWith("tag: ")) { tag ??= raw.slice(5); continue; }
        if (!raw.includes("/")) local ??= raw;
        else if (!raw.endsWith("/HEAD")) remote ??= raw;
      }
      const cleanName = nameRes?.code === 0
        ? nameRes.stdout.trim().replace(/^remotes\//, "").replace(/^tags\//, "")
        : null;
      const ref = fallbackRef ?? local ?? tag ?? remote ?? (cleanName && cleanName !== "undefined" && cleanName !== hash ? cleanName : null);
      return { ref, hash: hash || null, subject: (subject ?? "").trim() || null };
    };
    const [headBranchRes, ours] = await Promise.all([
      git(["symbolic-ref", "-q", "--short", "HEAD"]).catch(() => null),
      readSide("HEAD"),
    ]);
    if (headBranchRes?.code === 0 && headBranchRes.stdout.trim()) ours.ref = headBranchRes.stdout.trim();
    const rebaseHead = op === "rebase" ? (found.rebase || found["rebase-apply"] || "").trim().replace(/^refs\/heads\//, "") : null;
    const theirs = await readSide(theirsRef, rebaseHead || null);
    return { ours, theirs };
  }

  async loadDiff(cx, seq = this.seq, keepCurrent = false) {
    const h = this.host.history, root = h.root, on = h.on, sel = this.sel;
    const file = this.files().find((f) => f.path === sel?.path);
    if (!file || !root) return;
    if (this.showingImage()) {
      this.patch = null; this.diff.setRows([]); this.diffNote = null;
      await this.image.load({ root, on, file, side: sel.side, keepCurrent });
      return;
    }
    this.image.clear();
    const git = (args) => exec("git", [...READ, "--literal-pathspecs", ...args], { cwd: root, on });
    let rows, patch = null, note = null;
    try {
      if (sel.side === "unstaged" && file.untracked) {
        rows = newFileRows(await readTextFile(`${root}/${file.path}`, { on }).catch(() => null));
      } else if (sel.side === "conflict") {
        const ls = await git(["ls-files", "--unmerged", "-z", "--", file.path]);
        const entry = ls.code === 0 ? parseUnmerged(ls.stdout).get(file.path) : null;
        const ours = entry?.[2], theirs = entry?.[3];
        if (ours?.mode === "160000" || theirs?.mode === "160000") {
          const subSubject = async (hash) => {
            if (!hash) return null;
            const res = await exec("git", [...READ, "show", "-s", "--format=%s", hash], { cwd: `${root}/${file.path}`, on }).catch(() => null);
            return res?.code === 0 ? res.stdout.trim() : null;
          };
          const [oursSubj, theirsSubj] = await Promise.all([subSubject(ours?.hash), subSubject(theirs?.hash)]);
          rows = [
            { kind: "@", text: "@@ Submodule conflict @@", hunk: -1 },
            ours
              ? { kind: "-", number: 1, text: `Subproject commit ${ours.hash}${oursSubj ? ` — ${oursSubj}` : ""}`, hunk: -1 }
              : { kind: "-", number: 1, text: "(deleted in ours)", hunk: -1 },
            theirs
              ? { kind: "+", number: 1, text: `Subproject commit ${theirs.hash}${theirsSubj ? ` — ${theirsSubj}` : ""}`, hunk: -1 }
              : { kind: "+", number: 1, text: "(deleted in theirs)", hunk: -1 },
          ];
        } else if (ours && theirs) {
          const r = await git(["diff", "--no-color", "--no-ext-diff", "--no-textconv", `:2:${file.path}`, `:3:${file.path}`]);
          rows = patchRows(r.stdout);
          if (!rows) {
            const fallback = await git(["diff", "--no-color", "--no-ext-diff", "--", file.path]);
            rows = patchRows(fallback.stdout) ?? [{ kind: "", text: "No text diff (binary or identical sides)" }];
          }
        } else if (ours && !theirs) {
          const r = await git(["show", `:2:${file.path}`]);
          if (r.code !== 0 || r.stdout.includes("\0")) rows = [{ kind: "", text: "Deleted in theirs (binary or unreadable in ours)" }];
          else {
            const lines = r.stdout.replace(/\n$/, "").split("\n").slice(0, 3000);
            rows = [{ kind: "@", text: "@@ Deleted in theirs (kept in ours) @@", hunk: -1 },
              ...lines.map((l, i) => ({ kind: "-", number: i + 1, text: (l.length > 2000 ? l.slice(0, 2000) + "…" : l) || " ", hunk: -1 }))];
          }
        } else if (!ours && theirs) {
          const r = await git(["show", `:3:${file.path}`]);
          if (r.code !== 0 || r.stdout.includes("\0")) rows = [{ kind: "", text: "Deleted in ours (binary or unreadable in theirs)" }];
          else {
            const lines = r.stdout.replace(/\n$/, "").split("\n").slice(0, 3000);
            rows = [{ kind: "@", text: "@@ Deleted in ours (present in theirs) @@", hunk: -1 },
              ...lines.map((l, i) => ({ kind: "+", number: i + 1, text: (l.length > 2000 ? l.slice(0, 2000) + "…" : l) || " ", hunk: -1 }))];
          }
        } else {
          const r = await git(["diff", "--no-color", "--no-ext-diff", "--", file.path]);
          rows = patchRows(r.stdout) ?? [{ kind: "", text: "No text diff (a deleted or binary file in conflict)" }];
        }
      } else {
        const ws = ignoreWhitespace();
        this.lastWs = ws;
        const r = await git([...PATCH, ...(ws ? ["-w"] : []), ...(sel.side === "staged" ? ["--cached"] : []), "--", file.path]);
        if (r.code !== 0) throw new Error(gitError(r));
        patch = ws ? null : parsePatch(r.stdout);
        const stat = (sel.side === "staged" ? this.staged : this.unstaged).get(file.path);
        rows = patchRows(r.stdout) ?? [{ kind: "", text: stat?.binary ? "Binary file changed" : file.status === "D" ? "File deleted" : ws ? "Only whitespace changes" : "No text changes (mode or whitespace only)" }];
      }
    } catch (e) { rows = []; note = `Can't show this diff: ${e?.message ?? e}`; }
    if (this.seq !== seq || this.sel !== sel) return;
    this.patch = patch; this.diff.setRows(rows); this.diffNote = note;
  }

  // The vertical inspector: a plain click on a file opens its diff in a window (popupDiff).
  vertical() { return Boolean(this.host.isWide?.() && this.host.inspectorRight?.()); }

  pick(f, side, e, cx) {
    const m = e?.modifiers, plain = !(m?.control || m?.platform || m?.shift);
    if (this.vertical() && plain && this.sel?.path === f.path && this.sel?.side === side) {
      this.picked = emptySelection();
      this.popupDiff();
      cx.notify();
      return;
    }
    const popup = this.vertical() && plain;
    const next = clickRow(this.picked, {
      path: f.path,
      side,
      list: this.listsBySide()[side],
      currentSel: this.sel,
      modifiers: e?.modifiers,
    });
    this.picked = next.state;
    this.closed = next.closed;
    const changed = next.open?.path !== this.sel?.path || next.open?.side !== this.sel?.side;
    if (changed) {
      this.sel = next.open;
      this.patch = null; this.diff.setRows([]); this.image.clear(); this.imageAsText = false; this.diffNote = null;
      if (this.sel) {
        const seq = this.seq, want = popup ? this.sel : null;
        cx.spawn(async (cx) => { await this.loadDiff(cx, seq); if (want && this.sel === want) this.popupDiff(); cx.notify(); });
      }
    } else if (popup && this.sel) this.popupDiff();
    cx.notify();
  }

  // The diff of the selected file in a window. A file with hunks gets them live there: stage or
  // unstage a hunk and the window reads the file again (props.live).
  popupDiff() {
    const sel = this.sel, h = this.host.history;
    if (!sel || !h.root) return;
    const file = this.files().find((f) => f.path === sel.path);
    if (this.showingImage()) { this.expand(); return; }
    const live = sel.side !== "conflict" && !(sel.side === "unstaged" && file?.untracked) && !ignoreWhitespace() && Boolean(this.ctx());
    openOverlay({ mod: "git-client", kind: "dialog", ...dialogSize(),
      props: { role: "diff", title: sel.path, side: sel.side, rows: this.diff.rows, sides: this.diffSides(),
        live: live ? { ctx: this.ctx(), side: sel.side, path: sel.path, patch: this.patch } : null } });
  }

  toggleCheck(f, side, e, cx) {
    this.picked = clickCheckbox(this.picked, { path: f.path, side, list: this.listsBySide()[side], modifiers: e?.modifiers });
    cx.notify();
  }

  selectAllIn(side, cx) {
    if (!side) return;
    this.picked = selectAll(this.listsBySide()[side], side);
    cx.notify();
  }

  selectAllCurrent(cx) {
    const lists = this.listsBySide();
    const side = this.picked.side ?? (lists[this.sel?.side]?.length ? this.sel.side : null)
      ?? (lists.unstaged.length ? "unstaged" : lists.staged.length ? "staged" : lists.conflict.length ? "conflict" : null);
    this.selectAllIn(side, cx);
  }

  clearSelection(cx) {
    if (!this.picked.paths.size) return false;
    this.picked = emptySelection();
    cx.notify();
    return true;
  }

  escape(cx) { return this.clearSelection(cx); }

  sectionSpecs() {
    const { conflict, staged, unstaged } = this.listsBySide(), conflicts = this.conflicts().length;
    const list = [];
    if (conflicts > 0) list.push({ id: "conflicts", title: "Conflicts", files: conflict, total: conflicts, side: "conflict" });
    list.push({ id: "staged", title: "Staged", files: staged, total: this.stagedFiles().length, side: "staged" });
    list.push({ id: "unstaged", title: "Changes", files: unstaged, total: this.unstagedFiles().length, side: "unstaged" });
    return list;
  }

  listNav() {
    const nav = [];
    let childIndex = 0;
    for (const s of this.sectionSpecs()) {
      childIndex++; // section heading
      const shown = s.files.slice(0, SHOWN);
      for (const file of shown) nav.push({ file, side: s.side, childIndex: childIndex++ });
      if (s.files.length > SHOWN) childIndex++; // overflow notice
    }
    return nav;
  }

  moveFile(step, cx) {
    const nav = this.listNav();
    if (!nav.length) return false;
    const cur = this.sel ? nav.findIndex((item) => item.file.path === this.sel.path && item.side === this.sel.side) : -1;
    const nextIdx = stepIndex(cur, nav.length, step);
    const target = nav[nextIdx];
    if (!target) return false;
    this.picked = emptySelection();
    this.closed = false;
    const changed = target.file.path !== this.sel?.path || target.side !== this.sel?.side;
    if (changed) {
      this.sel = { path: target.file.path, side: target.side };
      this.patch = null; this.diff.setRows([]); this.image.clear(); this.imageAsText = false; this.diffNote = null;
      const seq = this.seq;
      cx.spawn(async (cx) => { await this.loadDiff(cx, seq); cx.notify(); });
    }
    this.listScroll.scroll_to_item(target.childIndex === 1 && step < 0 ? 0 : target.childIndex);
    cx.notify();
    return true;
  }

  focusPath(path, cx) {
    const f = this.files().find((x) => x.path === path);
    if (!f) return false;
    const side = f.unstaged ? "unstaged" : f.staged ? "staged" : f.conflict ? "conflict" : null;
    if (!side) return false;
    this.sel = { path, side };
    this.closed = false;
    this.patch = null; this.diff.setRows([]); this.image.clear(); this.imageAsText = false; this.diffNote = null;
    const seq = this.seq;
    cx.spawn(async (cx) => { await this.loadDiff(cx, seq); cx.notify(); });
    cx.notify();
    return true;
  }

  setImageAsText(asText, cx) {
    if (this.imageAsText === asText || !this.sel) return;
    this.imageAsText = asText;
    this.patch = null; this.diff.setRows([]); this.diffNote = null;
    if (asText) this.image.clear();
    const seq = this.seq;
    cx.spawn(async (cx) => { await this.loadDiff(cx, seq); cx.notify(); });
    cx.notify();
  }

  // ---- actions

  ctx() { return this.host.ctx(); }

  run(action, cx, opts = { quiet: true }) {
    if (this.host.locked()) return;
    const ctx = this.ctx();
    if (!ctx) return;
    if (openDialog(action, ctx)) return;
    this.busy = action.type;
    cx.spawn(async (cx) => { await perform(action, {}, ctx, opts); this.busy = null; cx.notify(); });
    cx.notify();
  }

  stage(paths, cx) { if (paths.length) this.run({ type: "stage", paths }, cx); }
  unstage(paths, cx) { if (paths.length) this.run({ type: "unstage", paths, unborn: !this.host.history.head }, cx); }
  resolveConflict(side, paths, cx) {
    if (!paths.length) return;
    const label = side === "ours" ? (this.opSides?.ours?.ref ?? null) : (this.opSides?.theirs?.ref ?? null);
    this.run({ type: "resolveConflict", side, paths, label }, cx, { quiet: false });
  }
  discard(files, cx) {
    const paths = files.filter((f) => !f.untracked).map((f) => f.path), untracked = files.filter((f) => f.untracked).map((f) => f.path);
    if (paths.length || untracked.length) this.run({ type: "discard", paths, untracked }, cx);
  }

  fileMenu(f, side, e) {
    const ctx = this.ctx();
    if (!ctx) return;
    const menuCtx = { ...ctx, opSides: this.opSides };
    const lists = this.listsBySide();
    this.picked = pruneSelection(this.picked, lists);
    const selected = selectedFiles(this.picked, lists);
    if (isPicked(this.picked, side, f.path) && selected.length > 1) {
      const target = {
        kind: "files",
        side,
        files: selected.map((x) => ({ path: x.path, untracked: x.untracked, status: x.status, x: x.x })),
      };
      const items = menuFor(target, menuCtx);
      openOverlay({ mod: "git-client", kind: "popup", at: atEvent(e), width: 250, height: menuHeight(items), props: { role: "menu", target, ctx: menuCtx } });
      return;
    }
    const target = { kind: "file", side, file: { path: f.path, untracked: f.untracked, status: f.status, x: f.x } }, items = menuFor(target, menuCtx);
    openOverlay({ mod: "git-client", kind: "popup", at: atEvent(e), width: 240, height: menuHeight(items), props: { role: "menu", target, ctx: menuCtx } });
  }

  // A hunk of the shown diff: its menu (stage, unstage, discard).
  hunkMenu(row, e) {
    const ctx = this.ctx(), sel = this.sel;
    if (!ctx || !this.patch || !row || !(row.hunk >= 0) || !this.patch.hunks[row.hunk] || sel?.side === "conflict") return;
    const target = { kind: "hunk", side: sel.side, path: sel.path, hunk: row.hunk, patch: hunkPatch(this.patch, row.hunk) }, items = menuFor(target, ctx);
    openOverlay({ mod: "git-client", kind: "popup", at: atEvent(e), width: 220, height: menuHeight(items), props: { role: "menu", target, ctx } });
  }

  // 1-click hunk stage/unstage on the hunk header bar.
  quickHunk(row, cx) {
    const ctx = this.ctx(), sel = this.sel;
    if (!ctx || !this.patch || !row || !(row.hunk >= 0) || !this.patch.hunks[row.hunk] || sel?.side === "conflict") return;
    const type = sel.side === "staged" ? "unstageHunk" : "stageHunk";
    this.run({ type, patch: hunkPatch(this.patch, row.hunk) }, cx, { quiet: true });
  }

  // The agent dialog, with the other side of the operation by name when git knows it.
  // Every file in conflict, one after the other, in the merge tool of the person's git config.
  resolveInMergeTool(cx) {
    const ctx = this.ctx(), paths = this.conflicts().map((f) => f.path);
    if (!ctx || ctx.on || !paths.length) return;
    cx.spawn(async () => { await openMergeTool(paths, ctx); });
  }

  resolveWithAgent(cx) {
    const ctx = this.ctx(), op = this.op;
    if (!ctx || !op) return;
    const files = this.conflicts().map((f) => f.path);
    const head = { merge: "MERGE_HEAD", "cherry-pick": "CHERRY_PICK_HEAD", revert: "REVERT_HEAD", rebase: "REBASE_HEAD" }[op];
    cx.spawn(async () => {
      const r = await exec("git", [...READ, "name-rev", "--name-only", "--always", "--no-undefined", head], { cwd: ctx.root, on: ctx.on }).catch(() => null);
      const theirs = r?.code === 0 ? r.stdout.trim().replace(/^remotes\//, "") : null;
      openOverlay({ mod: "git-client", kind: "dialog", width: 640, height: 560, props: { role: "agent", ctx, op, files, theirs } });
    });
  }

  expand() {
    if (!this.sel) return;
    if (this.showingImage()) {
      const h = this.host.history, file = this.files().find((f) => f.path === this.sel.path);
      if (!h.root || !file) return;
      openOverlay({ mod: "git-client", kind: "dialog", ...dialogSize(),
        props: { role: "diff", title: this.sel.path, side: this.sel.side, image: { root: h.root, on: h.on, file, side: this.sel.side } } });
      return;
    }
    if (!this.diff.rows.length) return;
    openOverlay({ mod: "git-client", kind: "dialog", ...dialogSize(),
      props: { role: "diff", title: this.sel.path, side: this.sel.side, rows: this.diff.rows, sides: this.diffSides() } });
  }

  toggleAmend(cx) {
    if (this.host.locked()) return;
    const rev = this.host.projectRev, context = this.context, head = this.draftHead;
    this.amend = !this.amend;
    if (!this.amend) this.headChanged = false;
    if (this.message && !this.autoFilled) this.captureDraft(cx);
    const h = this.host.history;
    // An empty field gets the message of the last commit, to change it.
    if (this.amend && !this.message.trim() && h.root && h.head) {
      cx.spawn(async (cx) => {
        const r = await exec("git", [...READ, "log", "-1", "--format=%B"], { cwd: h.root, on: h.on });
        if (this.host.locked() || context !== this.context || rev !== this.host.projectRev || head !== h.head) return;
        if (r.code === 0 && this.amend && !this.message.trim()) {
          this.autoFilled = true;
          this.setMessage(r.stdout.trim());
        }
        cx.notify();
      });
    }
    cx.notify();
  }

  canCommit() {
    const h = this.host.history;
    if (this.host.locked() || this.recovery || this.draftPending || !this.message.trim() || !h.root || this.busy || this.committing || !this.ctx()) return false;
    if (this.amend) return Boolean(h.head);
    if (this.all) return this.files().length > 0 && !this.conflicts().length;
    return this.stagedFiles().length > 0;
  }

  commitLabel() {
    if (this.committing) return "Committing…";
    const n = this.all ? this.files().length : this.stagedFiles().length;
    const base = this.amend ? "Amend" : this.all ? "Commit all" : n ? `Commit ${plural(n, "file")}` : "Commit";
    return this.push ? `${base} & push` : base;
  }

  commit(cx) {
    if (!this.canCommit()) return;
    const ctx = this.ctx(), values = { message: this.message.trim(), amend: this.amend, all: this.all }, push = this.push;
    const context = this.context, worktree = this.draftWorktree, machine = this.draftMachine, seq = this.editSeq;
    const current = () => context === this.context && context === this.host.history.context &&
      this.host.history.key() === context && !this.host.locked();
    this.committing = true;
    cx.spawn(async (cx) => {
      try {
        const flushed = worktree ? await this.drafts.flush(worktree, false, machine) : { ok: true };
        if (!current() || seq !== this.editSeq) return;
        let committedRevision = flushed.revision || this.restoredRevision || 0;
        if (!flushed.ok) {
          committedRevision = null;
          notify({ title: "Draft not protected", body: "Commit will continue. The previous draft will be kept.", level: "warning" });
        }
        const done = await perform({ type: "commit" }, values, ctx, { toast: true });
        if (!done.ok || !current()) return;
        const latestRevision = this.drafts.latestRevision(worktree, machine) || this.restoredRevision || 0;
        if (committedRevision !== null && latestRevision === committedRevision && seq === this.editSeq) {
          const cleared = committedRevision ? await this.drafts.clearMatching(worktree, committedRevision, machine) : { cleared: true };
          if (cleared.cleared && current() && seq === this.editSeq) {
            this.setMessage("");
            this.restoredRevision = null;
            this.amend = this.all = this.autoFilled = this.headChanged = false;
          }
        }
        if (push && current()) await this.host.pushNow(cx);
      } finally {
        this.committing = false;
        cx.notify();
      }
    });
    cx.notify();
  }

  generate(cx) {
    const h = this.host.history;
    if (this.host.locked() || !h.root || this.generating) return;
    const context = this.context, seq = this.editSeq;
    this.generating = true;
    cx.spawn(async (cx) => {
      try {
        const message = await generateMessage({ root: h.root, on: h.on, all: this.all });
        if (context === this.context && seq === this.editSeq && !this.host.locked()) {
          this.autoFilled = false;
          this.setMessage(message);
          this.captureDraft(cx);
        }
      } catch (e) {
        openErrorDialog(describeError({ type: "aiMessage" }, String(e?.message ?? e)), this.ctx());
      }
      this.generating = false; cx.notify();
    });
    cx.notify();
  }

  command(c, cx) {
    if (c === "commit") this.commit(cx);
    else if (c === "split" || c === "unified") setShared(VIEW_KEY, c);
    else if (c === "toggle") setShared(VIEW_KEY, currentView() === "split" ? "unified" : "split");
  }

  // ---- drawing

  smallButton(id, glyph, tip, action, t, danger = false) {
    return h_flex().id(id).size(22).flex_none().items_center().justify_center().rounded(5).cursor_pointer()
      .text_color(danger ? t.ansi1 : t.muted).hover((s) => s.bg(t.hover).text_color(danger ? t.ansi1 : t.foreground))
      .tooltip(tip)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(svg(icon(glyph)).size(13));
  }

  fileRow(f, side, t, { tree = false, depth = 0, vertical = false } = {}) {
    const parts = f.path.split("/"), name = parts.pop(), key = `${side}:${f.path}`, open = this.sel?.path === f.path && this.sel?.side === side;
    const checked = isPicked(this.picked, side, f.path);
    const stat = side === "staged" ? this.staged.get(f.path) : side === "unstaged" ? this.unstaged.get(f.path) : null;
    const letter = side === "conflict" ? "U" : f.untracked ? "U" : side === "staged" ? f.x : f.y;
    const color = side === "conflict" ? t.ansi1 : f.untracked || letter === "A" ? t.ansi2 : letter === "D" ? t.ansi1 : t.ansi3;
    const hovered = this.hover === key;
    return h_flex().id(`gc-f-${key}`).h(ROW).flex_none().pl(8 + (tree ? depth * 14 + 19 : 0)).pr(6).gap(6).items_center().rounded(6).cursor_pointer()
      .when(checked, (e) => e.bg(t.accent + "22"))
      .when(!checked && open, (e) => e.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_hover((h, cx) => { const next = h ? key : this.hover === key ? null : this.hover; if (next !== this.hover) { this.hover = next; cx.notify(); } })
      .on_click((e, cx) => this.pick(f, side, e, cx))
      .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); this.fileMenu(f, side, e); })
      .child(h_flex().id(`gc-fc-${key}`).size(16).flex_none().items_center().justify_center().cursor_pointer()
        .on_click((e, cx) => { cx.stop_propagation(); this.toggleCheck(f, side, e, cx); })
        .child(div().size(13).rounded(3).border_1().border_color(checked ? t.accent : t.input)
          .when(checked, (e) => e.bg(t.accent))
          .flex().items_center().justify_center()
          .when(checked, (e) => e.child(svg(icon("check")).size(9).text_color(t.accent_foreground)))))
      // Vertical: an icon (pencil, plus, minus) and the folder before the name, as in the commit's list.
      .when(vertical, (e) => e.child(statusIcon(t, side === "conflict" ? "U" : f.untracked ? "A" : letter))
        .child(h_flex().flex_1().min_w(0)
          .when(!tree && parts.length > 0, (el) => el.child(div().flex_none().max_w_full().truncate().text_color(t.dim).child(parts.join("/") + "/")))
          .child(div().min_w(0).truncate().child(name))))
      .when(!vertical, (e) => e.child(div().w(16).flex_none().rounded(4).text_center().text_size(10.5).bg(color + "20").text_color(color).child(f.untracked && side !== "conflict" ? "?" : letter))
        .child(h_flex().flex_1().min_w(0).child(div().min_w(0).flex_none().max_w(220).truncate().child(name))
          .child(div().pl(6).flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(parts.join("/")))))
      .when(!hovered && Boolean(stat), (e) => e
        .when(stat.add > 0, (el) => el.child(div().text_size(11).text_color(t.ansi2).child(`+${stat.add}`)))
        .when(stat.del > 0, (el) => el.child(div().text_size(11).text_color(t.ansi1).child(`−${stat.del}`))))
      .when(hovered, (e) => e.child(h_flex().flex_none().gap(2)
        .when(side === "unstaged", (el) => el
          .child(this.smallButton(`gc-fd-${key}`, "trash", f.untracked ? "Delete file" : "Discard changes", (cx) => this.discard([f], cx), t, true))
          .child(this.smallButton(`gc-fs-${key}`, "plus", "Stage", (cx) => this.stage([f.path], cx), t)))
        .when(side === "staged", (el) => el.child(this.smallButton(`gc-fu-${key}`, "minus", "Unstage", (cx) => this.unstage([f.path], cx), t)))
        .when(side === "conflict", (el) => el.child(this.smallButton(`gc-fr-${key}`, "check", "Mark resolved (stage)", (cx) => this.stage([f.path], cx), t)))));
  }

  selectionBar(t, selected, side, total) {
    const n = selected.length;
    const sectionLabel = { unstaged: "changes", staged: "staged", conflict: "conflicts" }[side] ?? "";
    const allUntracked = side === "unstaged" && selected.every((f) => f.untracked);
    const chipBtn = (id, label, tone, onClick) => h_flex().id(id).h(22).px(8).flex_none().items_center().rounded(5).cursor_pointer()
      .text_size(11)
      .bg(tone === "primary" ? t.solid : t.raised)
      .border_1().border_color(tone === "primary" ? t.solid : tone === "danger" ? t.ansi1 + "55" : t.border)
      .text_color(tone === "primary" ? t.solid_foreground : tone === "danger" ? t.ansi1 : t.foreground)
      .hover((s) => s.opacity(0.88))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(label);
    const linkBtn = (id, label, onClick) => div().id(id).px(5).py(2).rounded(4).cursor_pointer()
      .text_size(11).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(label);
    return h_flex().id("gc-sel-bar").h(32).flex_none().px(10).gap(6).items_center()
      .bg(t.accent + "14").border_b(1).border_color(t.border)
      .child(div().flex_none().text_size(11.5).text_color(t.foreground).child(`${n} selected`))
      .child(div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(sectionLabel))
      .when(n < total, (el) => el.child(linkBtn("gc-sel-all", "All", (cx) => this.selectAllIn(side, cx))))
      .child(linkBtn("gc-sel-clear", "Clear", (cx) => this.clearSelection(cx)))
      .child(div().flex_1())
      .when(side === "unstaged" || side === "staged", (el) => el
        .child(chipBtn("gc-sel-stash", "Stash", "default", (cx) => this.run({ type: "stashFiles", paths: selected.map((f) => f.path) }, cx, { quiet: false }))))
      .when(side === "unstaged", (el) => el
        .child(chipBtn("gc-sel-discard", allUntracked ? "Delete" : "Discard", "danger", (cx) => this.discard(selected, cx)))
        .child(chipBtn("gc-sel-stage", "Stage", "primary", (cx) => this.stage(selected.map((f) => f.path), cx))))
      .when(side === "staged", (el) => el
        .child(chipBtn("gc-sel-unstage", "Unstage", "default", (cx) => this.unstage(selected.map((f) => f.path), cx))))
      .when(side === "conflict", (el) => el
        .child(chipBtn("gc-sel-ours", "Keep ours", "default", (cx) => this.resolveConflict("ours", selected.map((f) => f.path), cx)))
        .child(chipBtn("gc-sel-theirs", "Accept theirs", "default", (cx) => this.resolveConflict("theirs", selected.map((f) => f.path), cx)))
        .child(chipBtn("gc-sel-resolve", "Mark resolved", "primary", (cx) => this.stage(selected.map((f) => f.path), cx))));
  }

  filterBar(t) {
    const files = this.files();
    return this.fileFilter.bar(t, this.fileFilter.apply(files).length, files.length);
  }

  // The buttons of the section titles. With a filter on they act only on the files that show.
  sectionActions(t, { staged, unstaged }) {
    const which = this.fileFilter.active ? "matching files" : "all";
    return {
      conflict: [],
      staged: staged.length ? [this.smallButton("gc-unstage-all", "minus", `Unstage ${which}`, (cx) => this.unstage(staged.map((f) => f.path), cx), t)] : [],
      unstaged: unstaged.length ? [this.smallButton("gc-discard-all", "trash", `Discard ${which}`, (cx) => this.discard(unstaged, cx), t, true),
        this.smallButton("gc-stage-all", "plus", `Stage ${which}`, (cx) => this.stage(unstaged.map((f) => f.path), cx), t)] : [],
    };
  }

  listEntries(t, actionsBySide, vertical = false) {
    const filtered = this.fileFilter.active, specs = this.sectionSpecs();
    const out = [], tree = filtered ? this.fileFilter.tree : this.fileTree ??= new TreeState();
    for (const { title, files, total, side } of specs) {
      const color = side === "conflict" ? t.ansi1 : side === "staged" ? t.ansi2 : t.accent;
      out.push(h_flex().bg(t.chrome).rounded(5).h(TITLE).flex_none().pl(10).pr(6).gap(6).items_center().text_size(11).text_color(t.dim)
        .children(sectionTitle(t, title, filtered && total ? `${files.length}/${total}` : files.length, color)).child(div().flex_1())
        .children(actionsBySide[side] ?? []));
      if (vertical) {
        out.push(...fileEntries(files, { t, id: `gc-t-${side}`, limit: SHOWN, row: (f, o) => this.fileRow(f, side, t, { ...o, vertical: true }),
          isOpen: (dir) => tree.isOpen(`${side}:${dir}`, 1), toggle: (dir, open, cx) => { tree.toggle(`${side}:${dir}`, open); cx.notify(); } }));
        continue;
      }
      for (const f of files.slice(0, SHOWN)) out.push(this.fileRow(f, side, t));
      if (files.length > SHOWN) {
        out.push(div().h(ROW).flex_none().px(10).flex().items_center().text_size(11).text_color(t.dim)
          .child(`and ${files.length - SHOWN} more (the ${filtered ? "title buttons act on every matching file" : '"all" buttons act on every file'})`));
      }
    }
    if (filtered && specs.every((s) => !s.files.length)) {
      out.push(div().h(ROW).flex_none().px(10).flex().items_center().text_size(11.5).text_color(t.dim).child("No files match the filter"));
    }
    return out;
  }

  opBanner(t) {
    const conflicts = this.conflicts().length, name = OP_NAMES[this.op] ?? this.op;
    const button = (id, text, primary, enabled, action) => h_flex().id(id).h(24).px(10).flex_none().items_center().rounded(6).text_size(11.5)
      .bg(primary && enabled ? t.solid : t.raised).text_color(primary && enabled ? t.solid_foreground : enabled ? t.foreground : t.dim)
      .border_1().border_color(primary && enabled ? t.solid : t.border)
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88))).on_click((_e, cx) => { if (enabled) action(cx); }).child(text);
    return h_flex().flex_none().mx(8).mt(8).px(10).py(8).gap(8).items_center().rounded(8).border_1().border_color(conflicts ? t.ansi1 : t.blocked).bg((conflicts ? t.ansi1 : t.blocked) + "14")
      .child(svg(icon("alert")).size(14).flex_none().text_color(conflicts ? t.ansi1 : t.blocked))
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(12).font_bold().truncate().child(`${name} in progress`))
        .child(div().text_size(11).text_color(t.muted).truncate().child(conflicts ? `${plural(conflicts, "file")} in conflict. Fix them, then stage them.` : "No conflicts left. Continue to finish it.")))
      .when(conflicts > 0 && !this.ctx()?.on, (e) => e.child(button("gc-op-mergetool", "Merge tool", false, true, (cx) => this.resolveInMergeTool(cx))
        .tooltip("Resolve the files in conflict in the merge tool of your git config (git mergetool)")))
      .when(conflicts > 0, (e) => e.child(button("gc-op-agent", "Resolve with agent", false, true, (cx) => this.resolveWithAgent(cx))))
      .child(button("gc-op-abort", "Abort", false, true, (cx) => this.run({ type: "abortOp", op: this.op }, cx, { quiet: false })))
      .when(this.op !== "merge", (e) => e.child(button("gc-op-skip", "Skip", false, true, (cx) => this.run({ type: "skipOp", op: this.op }, cx, { quiet: false }))))
      .child(button("gc-op-continue", "Continue", true, !conflicts, (cx) => this.run({ type: "continueOp", op: this.op }, cx, { quiet: false })));
  }

  toggle(id, label, on, action, t) {
    return h_flex().id(id).h(22).px(4).gap(5).flex_none().items_center().rounded(5).cursor_pointer().text_size(11.5).text_color(on ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => action(cx))
      .child(div().size(13).flex_none().rounded(3).border_1().border_color(on ? t.accent : t.input).when(on, (e) => e.bg(t.accent)).flex().items_center().justify_center()
        .when(on, (e) => e.child(svg(icon("check")).size(10).text_color(t.accent_foreground))))
      .child(label);
  }

  commitBox(t) {
    if (this.host.locked()) return div().p(8).child(this.message);
    if (this.draftPending) return div().p(8).child("Checking for saved drafts…");
    if (this.recovery) return this.recoveryBox(t);
    const status = this.draftStatus;
    const enabled = this.canCommit(), typing = this.host.typing;
    return v_flex().flex_none().bg(t.chrome).p(8).gap(6).border_t(1).border_color(t.border)
      .when(!!this.headChanged, el => el.child("HEAD changed. Review the message before amending."))
      .when(!!status?.revision || status?.ok === false, el => el.child(div().text_size(11).text_color(t.muted)
        .child(status?.ok ? "Saved draft rev " + status.revision : "Draft not protected · " + status?.code)))
      .child(div().id("gc-message").w_full().px(8).py(6).rounded(8).border_1().border_color(typing ? t.accent : t.border).bg(t.background).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Textarea.new(this.input).w_full().text_size(12).text_color(t.foreground)))
      .child(h_flex().gap(4).items_center().flex_wrap()
        .child(this.toggle("gc-amend", "Amend", this.amend, (cx) => this.toggleAmend(cx), t))
        .child(this.toggle("gc-all", "Commit all", this.all, (cx) => { this.all = !this.all; this.captureDraft(cx); cx.notify(); }, t))
        .child(this.toggle("gc-push", "Push", this.push, (cx) => { this.push = !this.push; cx.notify(); }, t))
        .child(div().flex_1())
        .child(h_flex().id("gc-generate").h(28).px(8).gap(5).flex_none().items_center().rounded(7).border_1().border_color(t.border).text_size(11.5)
          .text_color(this.generating ? t.dim : t.foreground).tooltip("Write the message with AI, from the staged changes")
          .when(!this.generating, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => this.generate(cx))
          .child(svg(icon("sparkles")).size(13).text_color(t.accent)).child(this.generating ? "Writing…" : "AI"))
        .child(h_flex().id("gc-commit").h(28).px(12).flex_none().items_center().rounded(7).text_size(12)
          .bg(enabled ? t.accent : t.raised).text_color(enabled ? t.accent_foreground : t.muted)
          .when(enabled, (e) => e.cursor_pointer().hover((s) => s.opacity(0.88))).on_click((_e, cx) => this.commit(cx))
          .child(this.commitLabel())));
  }

  diffSides() {
    const sel = this.sel, h = this.host.history;
    if (!sel) return null;
    if (sel.side === "conflict") {
      return {
        left: {
          badge: "Ours",
          ref: this.opSides?.ours?.ref ?? h.current ?? "HEAD",
          hash: this.opSides?.ours?.hash ?? (h.head ? h.head.slice(0, 8) : null),
          subject: this.opSides?.ours?.subject ?? null,
          tone: "removed",
        },
        right: {
          badge: "Theirs",
          ref: this.opSides?.theirs?.ref ?? "Incoming",
          hash: this.opSides?.theirs?.hash ?? null,
          subject: this.opSides?.theirs?.subject ?? null,
          tone: "added",
        },
      };
    }
    if (sel.side === "staged") {
      const idx = h.head ? h.index.get(h.head) : undefined;
      const headCommit = idx !== undefined ? h.commits[idx] : null;
      return {
        left: {
          badge: "HEAD",
          ref: h.current ?? null,
          hash: h.head ? h.head.slice(0, 8) : null,
          subject: headCommit?.subject ?? null,
          tone: "removed",
        },
        right: { badge: "Staged", ref: "Index", hash: null, subject: null, tone: "added" },
      };
    }
    const file = this.files().find((f) => f.path === sel.path);
    return {
      left: file?.untracked
        ? { badge: "Empty", ref: null, hash: null, subject: "New untracked file", tone: "removed" }
        : { badge: "Staged", ref: "Index", hash: null, subject: null, tone: "removed" },
      right: { badge: "Working", ref: "Working tree", hash: null, subject: null, tone: "added" },
    };
  }

  conflictActionBar(t) {
    const sel = this.sel;
    if (sel?.side !== "conflict") return div();
    const ours = this.opSides?.ours, theirs = this.opSides?.theirs;
    const oursLabel = ours?.ref ? `Keep ours (${ours.ref})` : "Keep ours";
    const theirsLabel = theirs?.ref ? `Accept theirs (${theirs.ref})` : "Accept theirs";
    const btn = (id, label, color, tip, action) => h_flex().id(id).h(22).px(8).flex_none().items_center().rounded(5)
      .border_1().border_color(color ? color + "55" : t.border).bg(color ? color + "16" : t.raised)
      .text_size(11).text_color(color ?? t.foreground).cursor_pointer().tooltip(tip)
      .hover((s) => s.bg(color ? color + "28" : t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => action(cx))
      .child(label);
    return h_flex().id("gc-conflict-actions").h(30).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border).bg(t.background)
      .child(btn("gc-keep-ours", oursLabel, t.ansi1,
        [ours?.ref ?? "Current branch (HEAD)", ours?.hash, ours?.subject].filter(Boolean).join(" · "),
        (cx) => this.resolveConflict("ours", [sel.path], cx)))
      .child(btn("gc-accept-theirs", theirsLabel, t.ansi2,
        [theirs?.ref ?? "Incoming branch", theirs?.hash, theirs?.subject].filter(Boolean).join(" · "),
        (cx) => this.resolveConflict("theirs", [sel.path], cx)))
      .child(div().flex_1())
      .child(btn("gc-mark-resolved", "Mark resolved", t.accent, "Stage the file as-is on disk",
        (cx) => this.stage([sel.path], cx)));
  }

  diffBar(t) {
    const sel = this.sel, view = currentView(), showImg = this.showingImage(), isSvg = Boolean(sel && isSvgPath(sel.path));
    const seg = (v, label) => segment(t, `gc-view-${v}`, view === v).on_click(() => setShared(VIEW_KEY, v)).child(label);
    const modeSeg = (asText, label) => segment(t, `gc-svg-${asText ? "diff" : "img"}`, this.imageAsText === asText).on_click((_e, cx) => this.setImageAsText(asText, cx)).child(label);
    const parts = sel ? sel.path.split("/") : [], name = parts.pop();
    return h_flex().bg(t.chrome).h(32).flex_none().px(10).gap(8).items_center().border_t(1).border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(sel ? t.foreground : t.dim).child(sel ? name : "No file"))
      .when(Boolean(sel), (e) => e.child(div().flex_none().px(5).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted)
        .child(sel.side === "staged" ? "staged" : sel.side === "conflict" ? "conflict" : "unstaged")))
      .when(isSvg, (e) => e.child(h_flex().flex_none().h(24).p(2).gap(2).rounded(6).border_1().border_color(t.border).child(modeSeg(false, "Image")).child(modeSeg(true, "Diff"))))
      .when(!showImg, (e) => {
        const ws = ignoreWhitespace();
        return e.child(div().id("gc-diff-ws").h(22).px(6).flex().items_center().rounded(5).border_1()
          .border_color(ws ? t.accent : t.border).bg(ws ? t.selected : t.raised)
          .text_size(10.5).text_color(ws ? t.foreground : t.muted).cursor_pointer()
          .tooltip("Ignore whitespace changes (-w)")
          .on_mouse_down("left", (_ev, cx) => cx.stop_propagation())
          .on_click((_ev, cx) => {
            setShared(WS_KEY, !ws);
            if (this.sel) { const seq = this.seq; cx.spawn(async (cx) => { await this.loadDiff(cx, seq, true); cx.notify(); }); }
            cx.notify();
          })
          .child("±w"));
      })
      .when(!showImg || this.image.hasPair(), (e) => e.child(h_flex().flex_none().h(24).p(2).gap(2).rounded(6).border_1().border_color(t.border).child(seg("unified", "Unified")).child(seg("split", "Split"))))
      .child(this.smallButton("gc-expand", "expand", showImg ? "Open the image in a wide dialog" : "Open the diff in a wide dialog", () => this.expand(), t));
  }

  render(t) {
    const lists = this.listsBySide(), { staged, unstaged } = lists, h = this.host.history;
    const selected = selectedFiles(this.picked, lists);
    const selSide = selected.length ? this.picked.side : null;
    const totalInSide = selSide ? (lists[selSide]?.length ?? 0) : 0;
    const ready = Boolean(h.root);
    const shown = (n) => Math.min(n, SHOWN + 1);
    const lines = (this.conflicts().length ? shown(lists.conflict.length) + 1 : 0) + shown(staged.length) + shown(unstaged.length) + 2
      + (this.fileFilter.active && !this.fileFilter.apply(this.files()).length ? 1 : 0);
    const listHeight = Math.min(lines * ROW + 8, Math.max(TITLE * 2 + ROW * 2, (this.host.height ?? 600) * 0.38));
    const sideLabel = this.sel?.side === "staged" ? "Unstage hunk" : "Stage hunk";
    const actionable = Boolean(this.patch) && this.sel?.side !== "conflict";
    return v_flex().id("gc-changes").flex_1().min_h(0).w_full()
      .when(Boolean(this.op), (e) => e.child(this.opBanner(t)))
      .when(!ready, (e) => e.child(div().p(12).text_color(t.dim).child(h.state === "norepo" ? "Not a git repository" : h.state === "nofolder" ? "No folder" : h.state === "error" ? h.error : "Loading changes…")))
      .when(ready && !this.files().length, (e) => e.child(div().p(12).text_color(t.dim).child("No uncommitted changes")))
      .when(ready && this.files().length > 0 && selected.length > 0, (e) => e.child(this.selectionBar(t, selected, selSide, totalInSide)))
      .when(ready && this.files().length > 0, (e) => e
        .child(div().flex_none().px(8).border_b(1).border_color(t.border).child(this.filterBar(t)))
        .child(v_flex().id("gc-lists").flex_none().h(listHeight).overflow_y_scrollbar().track_scroll(this.listScroll).px(4).py(4)
          .children(this.listEntries(t, this.sectionActions(t, lists)))))
      .when(ready && this.files().length > 0, (e) => e.child(this.diffBar(t))
        .when(this.sel?.side === "conflict", (el) => el.child(this.conflictActionBar(t)))
        .child(this.showingImage() ? this.image.render() : this.diff.render({
          empty: this.diffNote ?? (this.sel ? "Loading diff…" : "Select a file to see its changes"),
          hunkLabel: (row) => (actionable && row.hunk >= 0 ? sideLabel : ""),
          onClick: (row, _e, cx) => { if (row?.kind === "@") this.quickHunk(row, cx); },
          onMenu: (row, e) => this.hunkMenu(row, e),
          sides: this.diffSides(),
        })))
      .when(ready && !this.files().length, (e) => e.child(div().flex_1()))
      .when(ready, (e) => e.child(this.commitBox(t)));
  }

  // Two-column layout for the wide Bottom Inspector: file lists + commit box on left, diff on right.
  renderWide(t) {
    const lists = this.listsBySide(), { staged, unstaged } = lists, h = this.host.history;
    const selected = selectedFiles(this.picked, lists);
    const selSide = selected.length ? this.picked.side : null;
    const totalInSide = selSide ? (lists[selSide]?.length ?? 0) : 0;
    const ready = Boolean(h.root);
    const sideLabel = this.sel?.side === "staged" ? "Unstage hunk" : "Stage hunk";
    const actionable = Boolean(this.patch) && this.sel?.side !== "conflict";

    if (!ready) {
      return v_flex().id("gc-changes-wide").flex_1().min_h(0).w_full()
        .child(div().p(12).text_color(t.dim).child(h.state === "norepo" ? "Not a git repository" : h.state === "nofolder" ? "No folder" : h.state === "error" ? h.error : "Loading changes…"));
    }

    // Right column (vertical): Path / Tree, the lists, the commit box at the bottom; a click on a file
    // opens its diff in a window (popupDiff).
    const vertical = this.host.inspectorRight();
    const left = v_flex().id("gc-changes-left").size_full().min_h(0).border_r(1).border_color(t.border)
      .when(this.files().length > 0 && selected.length > 0, (e) => e.child(this.selectionBar(t, selected, selSide, totalInSide)))
      .when(!this.files().length, (e) => e.child(v_flex().flex_1().min_h(0).items_center().justify_center().p(12)
        .child(div().text_color(t.dim).child("No uncommitted changes"))))
      .when(this.files().length > 0, (e) => e.child(v_flex().flex_none().px(vertical ? 4 : 8).border_b(1).border_color(t.border)
        .when(vertical, (b) => b.child(fileToolbar(t, "gcw-bar")))
        .child(div().px(vertical ? 6 : 0).child(this.filterBar(t)))))
      .when(this.files().length > 0, (e) => e.child(v_flex().id("gcw-lists").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.listScroll).px(4).py(4)
        .children(this.listEntries(t, this.sectionActions(t, lists), vertical))))
      .when(!vertical, (e) => e.child(this.commitBox(t)));

    const right = v_flex().id("gc-changes-right").size_full().min_h(0)
      .child(this.diffBar(t))
      .when(this.files().length > 0 && this.sel?.side === "conflict", (e) => e.child(this.conflictActionBar(t)))
      .when(!this.files().length, (e) => e.child(v_flex().flex_1().min_h(0).items_center().justify_center().text_color(t.dim).child("Working tree clean")))
      .when(this.files().length > 0, (e) => e.child(this.showingImage() ? this.image.render() : this.diff.render({
        empty: this.diffNote ?? (this.sel ? "Loading diff…" : "Select a file to see its changes"),
        hunkLabel: (row) => (actionable && row.hunk >= 0 ? sideLabel : ""),
        onClick: (row, _e, cx) => { if (row?.kind === "@") this.quickHunk(row, cx); },
        onMenu: (row, e) => this.hunkMenu(row, e),
        sides: this.diffSides(),
      })));

    return v_flex().id("gc-changes-wide").flex_1().min_h(0).w_full()
      .when(Boolean(this.op), (e) => e.child(this.opBanner(t)))
      .child(div().flex_1().min_h(0).w_full().child(vertical ? left.border_r(0)
        : this.host.inspectorSplit(this.host.changesSplitId, left, right, t, { secondMin: 280 })))
      .when(vertical, (e) => e.child(v_flex().flex_none().border_t(1).border_color(t.border).child(this.commitBox(t))));
  }
}
