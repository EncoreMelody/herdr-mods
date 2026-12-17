// Disk-cached author avatars for the commit history graph.
// Images are fetched locally with curl into data/git-client/avatars/ (GPUI image()
// only loads paths inside appHome()) and validated by magic bytes.
import { readdir, readFile, unlink } from "fs/promises";
import { div } from "gpui-kit";
import { Avatar, AvatarImage, AvatarFallback } from "gpui-base";
import { exec, appHome, checking, window as appWindow } from "herdr";
import { authorInitials, authorTintIndex, avatarCacheId, avatarUrls, isImageMagic } from "./avatar-meta.js";

const AVATAR_DIR = "data/git-client/avatars";
const AT_ONCE = 4;

const ready = new Set();
const inFlight = new Set();
const missed = new Set();
let scanned = false;
let scanPromise = null;

async function scanCache() {
  if (scanned || checking()) return;
  if (scanPromise) return scanPromise;
  scanPromise = (async () => {
    try {
      const dir = `${appHome()}/${AVATAR_DIR}`;
      const entries = await readdir(dir).catch(() => []);
      for (const name of entries) {
        if (name.endsWith(".png")) ready.add(name.slice(0, -4));
      }
      scanned = true;
    } finally {
      scanPromise = null;
    }
  })();
  return scanPromise;
}

export async function sweepAvatars() {
  if (checking()) return;
  const dir = `${appHome()}/${AVATAR_DIR}`;
  try {
    if (appWindow()?.platform === "windows") {
      const q = (s) => "'" + String(s).replace(/['\u2018-\u201B]/g, "$&$&") + "'";
      await exec("powershell", ["-NoProfile", "-Command",
        "Get-ChildItem -LiteralPath " + q(dir) + " -File -ErrorAction SilentlyContinue | Where-Object LastWriteTime -lt (Get-Date).AddDays(-30) | Remove-Item -Force -ErrorAction SilentlyContinue"]);
    } else {
      await exec("sh", ["-c", 'find "$1" -type f -mtime +30 -delete 2>/dev/null; exit 0', "sweep", dir]);
    }
  } catch { /* nothing to sweep */ }
}

export async function ensureAvatars(commits, onChange) {
  if (checking() || !Array.isArray(commits) || !commits.length) return;
  await scanCache();
  const seen = new Set();
  const todo = [];
  for (const c of commits) {
    if (!c || c.uncommitted || !c.email) continue;
    const id = avatarCacheId(c.email);
    if (!id || seen.has(id) || ready.has(id) || inFlight.has(id) || missed.has(id)) continue;
    const urls = avatarUrls(c.email);
    if (!urls.length) { missed.add(id); continue; }
    seen.add(id);
    inFlight.add(id);
    todo.push({ id, urls });
  }
  if (!todo.length) return;

  let loadedCount = 0;
  const notifySoon = () => {
    if (loadedCount > 0) {
      loadedCount = 0;
      try { onChange?.(); } catch { /* view may have closed */ }
    }
  };

  const worker = async () => {
    for (let item; (item = todo.shift()) !== undefined;) {
      const dst = `${appHome()}/${AVATAR_DIR}/${item.id}.png`;
      let ok = false;
      for (const url of item.urls) {
        const r = await exec("curl", ["-fsSL", "--max-time", "6", "--create-dirs", "-o", dst, url]).catch(() => null);
        if (r?.code === 0) {
          const bytes = await readFile(dst).catch(() => null);
          if (isImageMagic(bytes)) { ok = true; break; }
        }
        await unlink(dst).catch(() => {});
      }
      inFlight.delete(item.id);
      if (ok) {
        ready.add(item.id);
        loadedCount++;
        if (loadedCount >= 4) notifySoon();
      } else {
        missed.add(item.id);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(AT_ONCE, todo.length) }, worker));
  notifySoon();
}

const tint = (c, a) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? `${c}${a}` : c);

export function renderAvatar(name, email, t, size = 16, enabled = true) {
  const tints = [t.ansi6, t.ansi4, t.ansi5, t.ansi2, t.ansi3, t.ansi1];
  const color = tints[authorTintIndex(email || name, tints.length)] ?? t.accent;
  const fallback = div().size(size).flex_none().rounded_full().bg(tint(color, "36"))
    .flex().items_center().justify_center().text_size(Math.max(7, Math.round(size * 0.46)))
    .font_semibold().text_color(color).child(authorInitials(name));
  if (!enabled) return fallback;
  const id = avatarCacheId(email);
  if (!id || !ready.has(id)) return fallback;
  return Avatar.new().size(size).flex_none().rounded_full().overflow_hidden()
    .image(AvatarImage.new(`${AVATAR_DIR}/${id}.png`).size_full().rounded_full())
    .fallback(AvatarFallback.new().size_full().rounded_full().child(fallback));
}
