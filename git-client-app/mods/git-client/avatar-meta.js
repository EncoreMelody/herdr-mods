// Pure avatar metadata and image-header checks (no herdr/gpui-kit imports so Node can test them).
import { createHash } from "crypto";

export const AVATAR_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export function authorInitials(name) {
  const words = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  if (words.length > 1) return (words[0][0] + words[words.length - 1][0]).toUpperCase();
  return words[0].slice(0, 2).toUpperCase();
}

export function authorTintIndex(key, count) {
  if (!count) return 0;
  let h = 0;
  for (const ch of String(key ?? "")) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % count;
}

const normEmail = (email) => String(email ?? "").trim().toLowerCase();

// Extracts GitHub login from `12345+user@users.noreply.github.com` or `user@users.noreply.github.com`.
export function parseGitHubNoReply(email) {
  const m = /^(?:\d+\+)?([a-z0-9-]+)@users\.noreply\.github\.com$/i.exec(normEmail(email));
  if (!m) return null;
  const login = m[1];
  if (!login || login.startsWith("-") || login.endsWith("-") || login.includes("--")) return null;
  return login;
}

// Every graph row asks for its author's id on every frame: the hash is taken once per address.
const cacheIds = new Map();
export function avatarCacheId(email) {
  const norm = normEmail(email);
  if (!norm || !norm.includes("@")) return null;
  let id = cacheIds.get(norm);
  if (id === undefined) {
    if (cacheIds.size >= 2000) cacheIds.clear();
    id = createHash("sha256").update(norm).digest("hex").slice(0, 24);
    cacheIds.set(norm, id);
  }
  return id;
}

export function avatarUrls(email) {
  const norm = normEmail(email);
  if (!norm || !norm.includes("@")) return [];
  const gh = parseGitHubNoReply(norm);
  if (gh) return [`https://github.com/${gh}.png?size=64`];
  if (norm.endsWith("@users.noreply.github.com")) return [];
  const sha = createHash("sha256").update(norm).digest("hex");
  return [`https://gravatar.com/avatar/${sha}?s=64&d=404`];
}

// Validates PNG, JPEG, GIF, or WebP magic bytes so HTML error pages never enter the cache.
export function isImageMagic(bytes) {
  if (!bytes || bytes.length < 12) return false;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return true; // PNG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return true; // JPEG
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return true; // GIF
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return true; // WebP
  return false;
}
