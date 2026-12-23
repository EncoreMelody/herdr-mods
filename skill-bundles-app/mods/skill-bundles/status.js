// The counts and the groups of the rows that link-skills.mjs reads. No I/O.
// The words are the ones of CONTEXT.md.
//
// A row: { name, state, repo, from: string[], tracked }
//   state: "linked" | "missing" | "stale" | "copy" | "conflict" | "absent" | "unsupported" | "extra" | "local"

export const STATES = ["linked", "missing", "copy", "stale", "conflict", "absent", "unsupported", "extra", "local"];

/** The states that one click of "Link all" (or of the offer) changes: links to make and links to remove. */
export const toLink = (rows) => (rows ?? []).filter((r) => r.state === "missing" || r.state === "copy").map((r) => r.name);
export const toRemove = (rows) => (rows ?? []).filter((r) => r.state === "stale").map((r) => r.name);

export function countRows(rows) {
  const counts = Object.fromEntries(STATES.map((s) => [s, 0]));
  for (const r of rows ?? []) counts[r.state] = (counts[r.state] ?? 0) + 1;
  return counts;
}

/** The number of skills that ask the person to act. The status bar item shows it. */
export const pending = (c) => (c?.missing ?? 0) + (c?.copy ?? 0) + (c?.stale ?? 0) + (c?.conflict ?? 0);

/**
 * The groups of the panel, in order: one for each Bundle of the Manifest (in its order), then
 * Sources (of the Catalog), one for each other repository of the Sources, Extra, Stale,
 * Other repositories (not cloned) and Local. A skill in 2 Bundles shows in the first one.
 */
export function groupRows(rows, manifest, catalogRepo = "") {
  const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
  const groups = [];
  const byKey = new Map();
  const group = (key, kind) => {
    const id = `${kind}:${key}`;
    if (!byKey.has(id)) { const g = { key, kind, rows: [] }; byKey.set(id, g); groups.push(g); }
    return byKey.get(id);
  };
  for (const b of manifest?.bundles ?? []) group(b, "bundle");
  for (const r of rows) {
    if (r.from.length) {
      const first = r.from.find((f) => f !== "sources") ?? "sources";
      // A Source of another repository has a group of its own, with the state of the clone of that repository.
      if (first === "sources" && r.repo && !same(r.repo, catalogRepo)) group(r.repo, "repo").rows.push(r);
      else group(first, first === "sources" ? "sources" : "bundle").rows.push(r);
    } else if (r.state === "local") group("local", "local").rows.push(r);
    else if (r.state === "stale") group("stale", "stale").rows.push(r);
    else if (r.state === "unsupported") group("other", "other").rows.push(r);
    else group("extra", "extra").rows.push(r);
  }
  const order = { bundle: 0, sources: 1, repo: 2, extra: 3, stale: 4, other: 5, local: 6 };
  return groups.filter((g) => g.rows.length).sort((a, b) => order[a.kind] - order[b.kind]);
}

export const ACTIVE_ON_DISK = new Set(["linked", "extra", "local", "copy", "conflict", "stale"]);
export const PENDING_STATES = new Set(["missing", "copy", "stale", "conflict", "absent", "unsupported"]);
export const WARN_ALWAYS_TOKENS = 4000;
export const ALERT_ALWAYS_TOKENS = 8000;

export function formatTokens(n) {
  const v = Math.max(0, Math.round(Number(n) || 0));
  if (v === 0) return "0";
  if (v < 1000) return `~${v}`;
  return `~${(v / 1000).toFixed(1)}k`;
}

export function formatBytes(b) {
  const v = Math.max(0, Number(b) || 0);
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${(v / 1024).toFixed(1)} KB`;
  return `${(v / 1048576).toFixed(1)} MB`;
}

/** Sums the active-on-disk context footprint and pending always-loaded cost for a project's rows. */
export function projectBudget(rows) {
  let alwaysTokens = 0;
  let pendingAlwaysTokens = 0;
  let autoCount = 0;
  let manualCount = 0;
  let bodyTokens = 0;
  let refTokens = 0;
  for (const r of rows ?? []) {
    const m = r.meta;
    if (ACTIVE_ON_DISK.has(r.state)) {
      if (m?.manual) manualCount++;
      else autoCount++;
      if (m) {
        alwaysTokens += m.alwaysTokens ?? 0;
        bodyTokens += m.bodyTokens ?? 0;
        refTokens += m.refTokens ?? 0;
      }
    } else if (r.state === "missing" && m) {
      pendingAlwaysTokens += m.alwaysTokens ?? 0;
    }
  }
  const level = alwaysTokens > ALERT_ALWAYS_TOKENS ? "alert" : alwaysTokens > WARN_ALWAYS_TOKENS ? "warn" : "ok";
  return { alwaysTokens, pendingAlwaysTokens, autoCount, manualCount, bodyTokens, refTokens, level };
}

function matchesQuery(terms, parts) {
  if (!terms.length) return true;
  const hay = parts.filter(Boolean).join(" ").toLowerCase();
  return terms.every((t) => hay.includes(t));
}

function matchesAttrs(meta, attrs) {
  const set = attrs instanceof Set ? attrs : new Set(attrs ?? []);
  if (!set.size) return true;
  if (!meta) return false;
  if (set.has("scripts") && !meta.hasScripts) return false;
  if (set.has("references") && !meta.hasReferences) return false;
  if (set.has("assets") && !meta.hasAssets) return false;
  if (set.has("manual") && !meta.manual) return false;
  return true;
}

/** Filters and sorts project rows without mutating the source array. */
export function filterProjectRows(rows, opts = {}, catalogRepo = "") {
  const { query = "", stateFilter = "all", bundleFilter = "all", attrs = null, sort = "grouped" } = opts;
  const terms = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
  const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
  const filtered = (rows ?? []).filter((r) => {
    const m = r.meta;
    if (!matchesQuery(terms, [r.name, m?.desc, ...(r.from ?? []), r.repo, m?.metadata?.author])) return false;
    if (stateFilter === "linked" && r.state !== "linked") return false;
    if (stateFilter === "pending" && !PENDING_STATES.has(r.state)) return false;
    if (stateFilter === "extra" && r.state !== "extra") return false;
    if (stateFilter === "local" && r.state !== "local") return false;
    if (bundleFilter && bundleFilter !== "all") {
      const first = (r.from ?? []).find((f) => f !== "sources") ?? ((r.from ?? []).length ? "sources" : null);
      const gk = first === "sources" && r.repo && !same(r.repo, catalogRepo) ? `repo:${r.repo}` : first ? `${first === "sources" ? "sources" : "bundle"}:${first}` : null;
      if (!(r.from ?? []).includes(bundleFilter) && gk !== bundleFilter) return false;
    }
    return matchesAttrs(m, attrs);
  });
  if (sort === "name") return [...filtered].sort((a, b) => a.name.localeCompare(b.name));
  if (sort === "always") return [...filtered].sort((a, b) => ((b.meta?.alwaysTokens ?? -1) - (a.meta?.alwaysTokens ?? -1)) || a.name.localeCompare(b.name));
  if (sort === "ondemand") return [...filtered].sort((a, b) => ((b.meta?.bodyTokens ?? -1) - (a.meta?.bodyTokens ?? -1)) || a.name.localeCompare(b.name));
  return filtered;
}

/** Filters and sorts Catalog + Source items for the marketplace-style Catalog view. */
export function filterCatalogItems(items, opts = {}, inProjectNames = []) {
  const { query = "", sourceFilter = "all", projFilter = "all", bundleFilter = "all", attrs = null, sort = "name" } = opts;
  const terms = String(query).trim().toLowerCase().split(/\s+/).filter(Boolean);
  const inSet = inProjectNames instanceof Set ? inProjectNames : new Set(inProjectNames ?? []);
  const filtered = (items ?? []).filter((it) => {
    if (!matchesQuery(terms, [it.name, it.desc, ...(it.bundles ?? []), it.repo, it.metadata?.author])) return false;
    if (sourceFilter === "catalog" && it.sourceKind !== "catalog") return false;
    if (sourceFilter && sourceFilter !== "all" && sourceFilter !== "catalog" && String(it.repo ?? "").toLowerCase() !== String(sourceFilter).toLowerCase()) return false;
    if (projFilter === "in" && !inSet.has(it.name)) return false;
    if (projFilter === "out" && inSet.has(it.name)) return false;
    if (bundleFilter === "orphans") {
      if (it.sourceKind !== "catalog" || (it.bundles ?? []).length > 0) return false;
    } else if (bundleFilter && bundleFilter !== "all") {
      if (!(it.bundles ?? []).includes(bundleFilter)) return false;
    }
    return matchesAttrs(it, attrs);
  });
  if (sort === "always") return [...filtered].sort((a, b) => ((b.alwaysTokens ?? 0) - (a.alwaysTokens ?? 0)) || a.name.localeCompare(b.name));
  if (sort === "ondemand") return [...filtered].sort((a, b) => ((b.bodyTokens ?? 0) - (a.bodyTokens ?? 0)) || a.name.localeCompare(b.name));
  if (sort === "size") return [...filtered].sort((a, b) => ((b.totalBytes ?? 0) - (a.totalBytes ?? 0)) || a.name.localeCompare(b.name));
  return [...filtered].sort((a, b) => a.name.localeCompare(b.name));
}
