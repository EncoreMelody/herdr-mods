import { createHash } from "crypto";
import { Buffer } from "buffer";

export const PROTOCOL_VERSION = 1;

// Guest panels run unchanged in the companion: they have no panel bridge. The companion bar acknowledges
// their handoffs, follows the space of the main window for them and keeps their settings in step.
export const GUEST_PANELS = {
  ci: "ci-dash",
  repos: "git-dash",
  prs: "prs",
  issues: "issues",
  quota: "tokenhound",
  skills: "skill-bundles",
  automations: "automations",
  "daily-log": "daily-log",
  insights: "insights",
  "visual-review": "visual-review",
};

export const MOD_BY_PANEL_ID = {
  files: "files-md",
  specs: "spec-board",
  changes: "git-client",
  ...GUEST_PANELS,
};

export const PANEL_ID_BY_MOD = Object.fromEntries(Object.entries(MOD_BY_PANEL_ID).map(([id, mod]) => [mod, id]));

export const isGuest = id => Object.prototype.hasOwnProperty.call(GUEST_PANELS, id);

export const PANEL_CAPABILITIES = {
  files: { readiness: 1, suspension: 1, context: 1 },
  specs: { readiness: 1, suspension: 1, context: 1, drafts: 1 },
  changes: { readiness: 1, suspension: 1, context: 1, drafts: 1 },
  ...Object.fromEntries(Object.keys(GUEST_PANELS).map(id => [id, { guest: 1 }])),
};

export const hasDrafts = id => PANEL_CAPABILITIES[id]?.drafts === 1;

// The shared keys that both windows keep in step for the guest panels. Runner state, jobs and one-shot
// actions stay in the window that owns them: a copy of them could run the same work twice.
const SYNC_PREFIXES = ["ci-dash.", "git-dash.", "issues.", "prs.", "tokenhound.", "skill-bundles.", "automations.",
  "daily-log.", "insights.", "visual-review.", "powermods-core."];
const SYNC_KEYS = new Set(["jira-sites", "space-links", "mod-badges", "mod-settings", "trusted-prompts",
  "trusted-issue-actions", "git-client.changed", "git-client.agents", "repo-launcher.agents", "repo-launcher.cache",
  "repo-launcher.settings", "herdr-mods.lang"]);
const SYNC_NEVER = new Set(["issues.actionRuns", "automations.requests", "automations.focus", "skill-bundles.job",
  "skill-bundles.offerNow", "powermods-core.jobs", "powermods-core.daemon"]);
const PRIMARY_ONLY = new Set(["automations.leader", "automations.running", "automations.state", "automations.queue",
  "automations.runsRev", "repo-launcher.agents", "repo-launcher.cache", "repo-launcher.settings", "herdr-mods.lang"]);

export const isSyncedKey = key => !SYNC_NEVER.has(key) && !/\.rowAction$/.test(key) &&
  (SYNC_KEYS.has(key) || SYNC_PREFIXES.some(prefix => key.startsWith(prefix)));
export const isPushedKey = key => isSyncedKey(key) && !PRIMARY_ONLY.has(key);

export const CAPABILITIES = {
  protocolVersion: PROTOCOL_VERSION,
  panels: { ...PANEL_CAPABILITIES },
};

export const TIMEOUTS = {
  coldLaunchMs: 12000,
  warmMoveMs: 6000,
  remoteMoveMs: 45000, // the panel reads the project over SSH before it is ready
  rpcMs: 2000,
  coalesceMs: 80,
  flushUnmountedMs: 300,
  flushMountedMs: 2000,
  shutdownGraceMs: 3000,
};

export const LIMITS = {
  maxPayloadBytes: 524288,
  maxRecordBytes: 786432,
  maxTotalBytes: 16777216,
  maxDiagEvents: 100,
  maxDiagBytes: 65536,
};

export const CODES = {
  INCOMPATIBLE_VERSION: "INCOMPATIBLE_VERSION",
  CAPACITY_EXCEEDED: "CAPACITY_EXCEEDED",
  STORE_FULL: "STORE_FULL",
  UNSUPPORTED_SCHEMA: "UNSUPPORTED_SCHEMA",
  CORRUPT_JSON: "CORRUPT_JSON",
  CAS_CONFLICT: "CAS_CONFLICT",
  WRITE_FAILED: "WRITE_FAILED",
  INVALID_PATH: "INVALID_PATH",
  WINDOW_NOT_READY: "WINDOW_NOT_READY",
  PID_MISMATCH: "PID_MISMATCH",
  CONFLICTING_TARGET: "CONFLICTING_TARGET",
  TIMEOUT: "TIMEOUT",
  USER_DECLINED: "USER_DECLINED",
  NOT_FOUND: "NOT_FOUND",
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  HELPER_STALE: "HELPER_STALE",
  COMPANION_NOT_RUNNING: "COMPANION_NOT_RUNNING",
  LAUNCH_FAILED: "LAUNCH_FAILED",
};

export function sha256Hex(input) {
  return createHash("sha256").update(String(input ?? ""), "utf8").digest("hex");
}

export function hashId(input, len = 16) {
  const n = Number.isFinite(len) && len > 0 ? Math.floor(len) : 16;
  return sha256Hex(input).slice(0, n);
}

export function utf8ByteLength(input) {
  return Buffer.from(String(input ?? ""), "utf8").length;
}

// Standalone copy of mods-hub/fields.js:normFolder (lowercased) because fields.js imports "herdr".
export function canonicalPath(raw) {
  if (raw == null) return "";
  const trimmed = String(raw).trim().replace(/\\/g, "/");
  if (!trimmed) return "";
  const collapsed = trimmed.replace(/\/+/g, "/");
  if (/^[A-Za-z]:\/?$/.test(collapsed)) {
    return `${collapsed[0].toLowerCase()}:/`;
  }
  return collapsed.replace(/\/+$/, "").toLowerCase();
}

export function buildCapabilitiesForPanels(panelIds) {
  const panels = {};
  for (const id of panelIds || []) {
    if (Object.prototype.hasOwnProperty.call(PANEL_CAPABILITIES, id)) {
      panels[id] = { ...PANEL_CAPABILITIES[id] };
    }
  }
  return { protocolVersion: PROTOCOL_VERSION, panels };
}

function panelCapsEqual(a, b) {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

export function isCompatibleHandshake(local, remote, requiredPanelId) {
  if (!local || !remote || typeof local !== "object" || typeof remote !== "object") {
    return {
      ok: false,
      code: CODES.INCOMPATIBLE_VERSION,
      reason: "Missing handshake capabilities payload.",
    };
  }
  if (local.protocolVersion !== remote.protocolVersion) {
    return {
      ok: false,
      code: CODES.INCOMPATIBLE_VERSION,
      reason: `Protocol version mismatch (local=${local.protocolVersion}, remote=${remote.protocolVersion}).`,
    };
  }
  const lp = local.panels || {};
  const rp = remote.panels || {};
  if (requiredPanelId) {
    if (!lp[requiredPanelId] || !rp[requiredPanelId]) {
      return {
        ok: false,
        code: CODES.INCOMPATIBLE_VERSION,
        reason: `Panel "${requiredPanelId}" capability missing on peer.`,
      };
    }
    if (!panelCapsEqual(lp[requiredPanelId], rp[requiredPanelId])) {
      return {
        ok: false,
        code: CODES.INCOMPATIBLE_VERSION,
        reason: `Panel "${requiredPanelId}" capability mismatch.`,
      };
    }
  }
  for (const panelId of Object.keys(lp)) {
    if (!Object.prototype.hasOwnProperty.call(rp, panelId)) continue;
    if (!panelCapsEqual(lp[panelId], rp[panelId])) {
      return {
        ok: false,
        code: CODES.INCOMPATIBLE_VERSION,
        reason: `Panel "${panelId}" capability mismatch.`,
      };
    }
  }
  return { ok: true };
}

const WSL_UNC_RE = /^\\\\wsl(\$|\.localhost)\\/i;
const WSL_SLASH_RE = /^\/\/wsl(\$|\.localhost)\//i;
const POSIX_ABS_RE = /^\/(?!\/)/;
const WIN_DRIVE_RE = /^[A-Za-z]:[\\/]/;

/** The identity of a folder on a machine (null: this computer). Unix paths of a machine keep their case. */
export function projectId(folder, machine = null) {
  if (!machine) return canonicalPath(folder);
  const path = String(folder ?? "").trim();
  return `${machine}\0${WIN_DRIVE_RE.test(path) ? canonicalPath(path) : path.replace(/\/+/g, "/").replace(/(.)\/$/, "$1")}`;
}

export function classifyContext(input = {}) {
  const { cwd = null, wsl = false } = input;
  const machine = String(input.machine ?? "").trim() || null;
  const rawCwd = cwd == null ? null : String(cwd);
  const trimmed = rawCwd == null ? "" : rawCwd.trim();
  if (machine) {
    const supported = WIN_DRIVE_RE.test(trimmed) || POSIX_ABS_RE.test(trimmed);
    return { supported, reason: supported ? null : "unknown", machine, cwd: rawCwd,
      canonicalCwd: supported ? projectId(trimmed, machine).split("\0")[1] : null };
  }
  if (
    Boolean(wsl) ||
    WSL_UNC_RE.test(trimmed) ||
    WSL_SLASH_RE.test(trimmed) ||
    POSIX_ABS_RE.test(trimmed)
  ) {
    return { supported: false, reason: "wsl", machine, cwd: rawCwd, canonicalCwd: null };
  }
  if (WIN_DRIVE_RE.test(trimmed)) {
    return {
      supported: true,
      reason: null,
      machine,
      cwd: rawCwd,
      canonicalCwd: canonicalPath(trimmed),
    };
  }
  return { supported: false, reason: "unknown", machine, cwd: rawCwd, canonicalCwd: null };
}
