#!/usr/bin/env python3
# daily-log collector for a machine without PowerShell (Linux, macOS): the same work and the same
# JSON as collect.ps1 (read its header). The mod sends this file to the machine as base64 and runs it:
#   python3 collect.py <start ms> <end ms> <today 0|1> <base64 of a JSON array of folders>
# Only the Python standard library. Read-only: no file writes, no network.

import base64
import concurrent.futures
import json
import os
import re
import subprocess
import sys
from datetime import datetime, timezone

START, END = int(sys.argv[1]), int(sys.argv[2])
TODAY = sys.argv[3] == "1"
try:
    EXTRA = json.loads(base64.b64decode(sys.argv[4]).decode("utf-8")) if len(sys.argv) > 4 and sys.argv[4] else []
except Exception:
    EXTRA = []
HOME = os.path.expanduser("~")
try:
    sys.stdout.reconfigure(encoding="utf-8")  # the mod reads UTF-8 (Windows would print cp1252)
except Exception:
    pass


def read_part(path, size, head=False):
    """The first `size` bytes (head) or the last `size` bytes of a file, as text."""
    with open(path, "rb") as f:
        if not head:
            f.seek(0, os.SEEK_END)
            f.seek(max(0, f.tell() - size))
        return f.read(size).decode("utf-8", "replace")


S = r'((?:[^"\\]|\\.)*)'


def unescape(raw):
    try:
        return json.loads('"' + raw + '"')
    except Exception:
        return raw


def get_str(text, name):
    m = re.search('"' + re.escape(name) + '":"' + S + '"', text or "")
    return unescape(m.group(1)) if m else None


def line_at(t, i, limit=200000):
    nl = t.find("\n", i)
    return t[i:(len(t) if nl < 0 else nl)][:limit]


def near(t, i):
    return t[max(0, i - 1500):i + 600]


RX_TIME = re.compile(r'"uuid":"[0-9a-f-]{36}","timestamp":"([^"]+)"')
RX_PLACE = re.compile('"cwd":"' + S + '","sessionId":"[^"]*","version":"[^"]*","gitBranch":"' + S + '"')
RX_CODEX_USER = re.compile(r'"role":"user","content":\[\{"type":"input_text","text":"' + S + '"')
RX_CODEX_OLD = re.compile(r'"type":"user_message","message":"' + S + '"')


def find_time(t, last=False):
    key = '","timestamp":"'
    i = t.rfind(key) if last else t.find(key)
    while i >= 0:
        m = RX_TIME.search(near(t, i))
        if m:
            return m.group(1)
        i = (t.rfind(key, 0, i) if i > 0 else -1) if last else t.find(key, i + 1)
    return None


def find_place(t):
    key = '","sessionId":"'
    i = t.rfind(key)
    while i >= 0:
        ms = list(RX_PLACE.finditer(near(t, i)))
        if ms:
            return ms[-1]
        i = t.rfind(key, 0, i) if i > 0 else -1
    return None


def last_line_value(t, start, key):
    i = t.rfind(start)
    return get_str(line_at(t, i), key) if i >= 0 else None


def to_ms(iso, fallback):
    if iso:
        try:
            return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)
        except Exception:
            pass
    return int(fallback * 1000)


def last_codex_prompt(t):
    for m in reversed(list(RX_CODEX_USER.finditer(t))):
        v = unescape(m.group(1))
        if v and not v.startswith("# AGENTS.md") and not v.lstrip().startswith("<"):
            return v
    return None


sessions = []

# --- Claude Code ---
root = os.path.join(HOME, ".claude", "projects")
if os.path.isdir(root):
    for d in os.scandir(root):
        if not d.is_dir():
            continue
        for f in os.scandir(d.path):
            if not f.name.endswith(".jsonl") or not f.is_file():
                continue
            st = f.stat()
            if st.st_mtime * 1000 < START:
                continue
            head = read_part(f.path, 512 * 1024, head=True)
            first = find_time(head)
            if first and to_ms(first, st.st_mtime) >= END:
                continue
            tail = read_part(f.path, 4 * 1024 * 1024)
            prs = []
            i = tail.find('{"type":"pr-link"')
            while i >= 0:
                v = get_str(line_at(tail, i), "prUrl")
                if v and v not in prs:
                    prs.append(v)
                i = tail.find('{"type":"pr-link"', i + 1)
            m = find_place(tail) or find_place(head)
            em = re.search(r'"entrypoint":"([^"]*)","cwd"', head)
            sessions.append({
                "agent": "claude",
                "id": f.name[:-6],
                "file": f.path,
                "cwd": unescape(m.group(1)) if m else None,
                "branch": unescape(m.group(2)) if m else None,
                "start": to_ms(first, st.st_mtime),
                "end": to_ms(find_time(tail, last=True), st.st_mtime),
                "title": last_line_value(tail, '{"type":"ai-title"', "aiTitle"),
                "prompt": last_line_value(tail, '{"type":"last-prompt"', "lastPrompt"),
                "prs": prs,
                "headless": bool(em and em.group(1).startswith("sdk")),
            })

# --- Codex ---
codex_home = os.environ.get("CODEX_HOME") or os.path.join(HOME, ".codex")
codex_root = os.path.join(codex_home, "sessions")
if os.path.isdir(codex_root):
    names = {}
    try:
        with open(os.path.join(codex_home, "session_index.jsonl"), encoding="utf-8", errors="replace") as fh:
            for line in fh:
                i, n = get_str(line, "id"), get_str(line, "thread_name")
                if i and n:
                    names[i] = n
    except OSError:
        pass
    for dirpath, _dirs, files in os.walk(codex_root):
        for name in files:
            if not (name.startswith("rollout-") and name.endswith(".jsonl")):
                continue
            path = os.path.join(dirpath, name)
            st = os.stat(path)
            if st.st_mtime * 1000 < START:
                continue
            head = read_part(path, 512 * 1024, head=True)
            meta = head.split("\n", 1)[0]
            meta_ts = get_str(meta, "timestamp")
            if meta_ts and to_ms(meta_ts, st.st_mtime) >= END:
                continue
            sid = get_str(meta, "id")
            ms = re.search(r'"source":"(\w+)"', meta)
            source = ms.group(1) if ms else ("subagent" if '"source":{"subagent"' in meta else None)
            tail = read_part(path, 1024 * 1024)
            prompt = last_codex_prompt(tail) or last_codex_prompt(head)
            if not prompt:
                mo = RX_CODEX_OLD.search(head)
                prompt = unescape(mo.group(1)) if mo else None
            i = tail.rfind('{"timestamp":"')
            mt = re.match(r'\{"timestamp":"([^"]*)"', tail[i:]) if i >= 0 else None
            sessions.append({
                "agent": "codex",
                "id": sid,
                "file": path,
                "cwd": get_str(meta, "cwd"),
                "branch": None,
                "start": to_ms(meta_ts, st.st_mtime),
                "end": to_ms(mt.group(1) if mt else None, st.st_mtime),
                "title": names.get(sid) if sid else None,
                "prompt": prompt,
                "prs": [],
                "headless": get_str(meta, "originator") == "codex_exec" or source in ("exec", "subagent"),
            })


# --- Git ---
def git(cwd, *args):
    try:
        r = subprocess.run(["git", "-c", "core.quotepath=false", "-C", cwd, *args], capture_output=True, text=True,
                           encoding="utf-8", errors="replace", timeout=60)
        return r.returncode, r.stdout
    except Exception:
        return 1, ""


def resolve(folder):
    if not os.path.isdir(folder):
        return {"folder": folder, "top": None, "missing": True}
    code, out = git(folder, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--absolute-git-dir")
    lines = out.splitlines()
    if code == 0 and len(lines) >= 3:
        return {"folder": folder, "top": lines[0], "common": lines[1], "gitdir": lines[2], "missing": False}
    return {"folder": folder, "top": None, "missing": False}


folders = sorted({f for f in list(EXTRA) + [s["cwd"] for s in sessions] if f})
with concurrent.futures.ThreadPoolExecutor(8) as pool:
    resolved = list(pool.map(resolve, folders))

day_cwds = {s["cwd"] for s in sessions if s["start"] < END and s["end"] >= START}
session_tops = {r["top"] for r in resolved if r["top"] and r["folder"] in day_cwds}
groups = {}
for r in resolved:
    if r["top"]:
        groups.setdefault(r["common"], {})[r["top"]] = r

since = datetime.fromtimestamp(START / 1000, timezone.utc).isoformat()
until = datetime.fromtimestamp(END / 1000, timezone.utc).isoformat()


def mtime(p):
    try:
        return os.stat(p).st_mtime * 1000
    except OSError:
        return 0


def repo(item):
    common, tops = item
    checkouts = [tops[k] for k in sorted(tops)]
    main = os.path.dirname(common) if os.path.basename(common) == ".git" else common
    run = checkouts[0]["top"]
    times = [mtime(os.path.join(common, "logs", "HEAD"))] + [mtime(os.path.join(c["gitdir"], "logs", "HEAD")) for c in checkouts]
    heads = os.path.join(common, "logs", "refs", "heads")
    for dp, _d, fs in os.walk(heads):
        times += [mtime(os.path.join(dp, n)) for n in fs]
    active = any(t >= START for t in times)
    email, log = None, None
    if active:
        email = (git(run, "config", "user.email")[1].strip().splitlines() or [None])[0]
        if email:
            log = git(run, "log", "--exclude=refs/stash", "--exclude=refs/remotes/*/HEAD", "--all", "--no-merges", "-F",
                      "--author=" + email, "--since=" + since, "--until=" + until,
                      "--format=%x1e%h%x1f%ct%x1f%S%x1f%s", "--shortstat")[1]
    in_day = active or any(c["top"] in session_tops for c in checkouts)
    items = []
    for c in checkouts:
        dirty = None
        if TODAY and in_day:
            total, fresh, files = 0, 0, []
            for line in git(c["top"], "status", "--porcelain=v1", "--untracked-files=normal")[1].splitlines():
                if len(line) < 4:
                    continue
                total += 1
                p = line[3:].split(" -> ")[-1].strip('"')
                if mtime(os.path.join(c["top"], p)) >= START:
                    fresh += 1
                if len(files) < 30:
                    files.append(line)
            dirty = {"total": total, "today": fresh, "files": files}
        branch = (git(c["top"], "branch", "--show-current")[1].strip().splitlines() or [None])[0]
        items.append({"top": c["top"], "branch": branch, "dirty": dirty})
    remote = (git(run, "config", "--get", "remote.origin.url")[1].strip().splitlines() or [None])[0]
    return {"common": common, "main": main, "remote": remote, "email": email, "active": active, "log": log, "checkouts": items}


with concurrent.futures.ThreadPoolExecutor(8) as pool:
    repos = list(pool.map(repo, groups.items()))

json.dump({
    "sessions": sessions,
    "folders": [{"folder": r["folder"], "top": r["top"], "missing": r["missing"]} for r in resolved],
    "repos": repos,
}, sys.stdout, ensure_ascii=False)
