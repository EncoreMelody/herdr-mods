// Pure SDD spec folder parsing (no Herdr imports so Node unit tests can import it).

const joinPath = (...parts) => parts.filter(Boolean).join("/").replace(/\\/g, "/").replace(/([^:/])\/+$/, "$1");
const lower = (s) => s.toLowerCase();
const byNum = (a, b) => a.num - b.num;
const byText = (a, b) => a.localeCompare(b);

const TASK_RE = /^(done\/)?(task_(\d+)\.md)$/i;
const REVIEW_RE = /^(codereview_(\d+))\/(.+)$/i;
const QA_RE = /^(qa_(\d+))\/(.+)$/i;
const DESIGN_RE = /^(designreview_(\d+))\/(.+)$/i;
const CONCEPT_RE = /^((?:conceito|concept)_(\d+))\/(.+)$/i;
const TITLE_LINK_RE = /\[([^\]]+)\]\((?:(?:codereview|qa)_\d+\/)?(?:done\/)?(task_\d+\.md)\)/gi;
const SELF_TASK_LABEL_RE = /^(?:(?:codereview|qa)_\d+\/)?(?:done\/)?task_\d+\.md$/i;

function isDirectMd(sub) {
  return !sub.includes("/") && /\.md$/i.test(sub);
}

/**
 * Builds the specs of one `tasks/` folder from its file list. A spec is a
 * folder `prd-<slug>` with at least one file.
 */
export function specsOf(where, files) {
  const by = new Map();
  for (const f of files) {
    const parts = f.rel.split("/");
    if (parts.length < 2 || !/^prd-/i.test(parts[0])) continue;
    const dir = parts[0];
    const s = by.get(dir) ?? { dir, files: [], time: 0 };
    s.files.push({ rel: parts.slice(1).join("/"), time: f.time });
    s.time = Math.max(s.time, f.time);
    by.set(dir, s);
  }
  return [...by.values()].map((s) => {
    const names = new Map(s.files.map((f) => [lower(f.rel), f.rel]));
    const pickAny = (...candidates) => {
      for (const name of candidates) {
        const hit = names.get(lower(name));
        if (hit) return hit;
      }
      return null;
    };

    const docs = {
      brief: pickAny("brief.md"),
      prd: pickAny("prd.md"),
      stories: pickAny("historias.md", "stories.md"),
      uiMap: pickAny("mapa-ui.md", "ui-map.md"),
      techspec: pickAny("techspec.md"),
      contract: pickAny("contrato-publico.md", "public-contract.md"),
      tests: pickAny("testes.md", "tests.md"),
      tasks: pickAny("tasks.md"),
      workflow: pickAny("workflow.md"),
      decisions: pickAny("decisoes-autonomas.md", "autonomous-decisions.md"),
      snapshot: pickAny("snapshot-contexto.md", "context-snapshot.md"),
      checkpoint: pickAny("checkpoint.json"),
    };

    const claimed = new Set(Object.values(docs).filter(Boolean).map(lower));
    const tasks = [];
    const reviews = new Map();
    const qas = new Map();
    const designs = new Map();
    const concepts = new Map();
    const extraDocs = [];

    for (const f of s.files) {
      const rel = f.rel;
      const tm = rel.match(TASK_RE);
      if (tm) {
        tasks.push({ file: rel, name: tm[2], num: Number(tm[3]), done: Boolean(tm[1]) });
        continue;
      }

      const rm = rel.match(REVIEW_RE);
      if (rm) {
        const [, dir, numStr, sub] = rm;
        const r = reviews.get(dir) ?? { dir, num: Number(numStr), report: null, tasks: [], files: [] };
        if (/^codereview\.md$/i.test(sub)) r.report = rel;
        else {
          const rt = sub.match(TASK_RE);
          if (rt) r.tasks.push({ file: rel, name: rt[2], num: Number(rt[3]), done: Boolean(rt[1]) });
          else if (isDirectMd(sub)) r.files.push(rel);
        }
        reviews.set(dir, r);
        continue;
      }

      const qm = rel.match(QA_RE);
      if (qm) {
        const [, dir, numStr, sub] = qm;
        const q = qas.get(dir) ?? { dir, num: Number(numStr), report: null, tasks: [], files: [] };
        if (/^qa\.md$/i.test(sub)) q.report = rel;
        else {
          const qt = sub.match(TASK_RE);
          if (qt) q.tasks.push({ file: rel, name: qt[2], num: Number(qt[3]), done: Boolean(qt[1]) });
          else if (isDirectMd(sub)) q.files.push(rel);
        }
        qas.set(dir, q);
        continue;
      }

      const dm = rel.match(DESIGN_RE);
      if (dm) {
        const [, dir, numStr, sub] = dm;
        const d = designs.get(dir) ?? { dir, num: Number(numStr), report: null, lenses: [] };
        if (/^designreview\.md$/i.test(sub)) d.report = rel;
        else if (isDirectMd(sub)) d.lenses.push(rel);
        designs.set(dir, d);
        continue;
      }

      const cm = rel.match(CONCEPT_RE);
      if (cm) {
        const [, dir, numStr, sub] = cm;
        const c = concepts.get(dir) ?? { dir, num: Number(numStr), report: null, lenses: [] };
        if (/^(?:rodada|round)\.md$/i.test(sub)) c.report = rel;
        else if (isDirectMd(sub)) c.lenses.push(rel);
        concepts.set(dir, c);
        continue;
      }

      if (isDirectMd(rel) && !claimed.has(lower(rel))) {
        extraDocs.push(rel);
      }
    }

    tasks.sort(byNum);
    for (const r of reviews.values()) { r.tasks.sort(byNum); r.files.sort(byText); }
    for (const q of qas.values()) { q.tasks.sort(byNum); q.files.sort(byText); }
    for (const d of designs.values()) d.lenses.sort(byText);
    for (const c of concepts.values()) c.lenses.sort(byText);
    extraDocs.sort(byText);

    return {
      slug: s.dir.replace(/^prd-/i, ""),
      dir: s.dir,
      where, // the worktree: { path, branch, main }
      path: joinPath(where.path, "tasks", s.dir),
      time: s.time,
      docs,
      designs: [...designs.values()].sort(byNum),
      concepts: [...concepts.values()].sort(byNum),
      qas: [...qas.values()].sort(byNum),
      tasks,
      reviews: [...reviews.values()].sort(byNum),
      extraDocs,
    };
  });
}

/**
 * Extracts task titles from tasks.md links:
 * `- [T01 — Title](done/task_01.md)` and `[T17 - Title](codereview_02/done/task_17.md)`.
 * Keeps the first real title per task so later self-links like `[done/task_01.md](done/task_01.md)` do not overwrite it.
 */
export function parseTaskTitles(text) {
  const titles = {};
  for (const m of String(text ?? "").matchAll(TITLE_LINK_RE)) {
    const key = lower(m[2]);
    if (titles[key]) continue;
    const raw = m[1].trim();
    if (!raw || SELF_TASK_LABEL_RE.test(raw)) continue;
    const label = raw.replace(/^T\d+\s*[—–-]\s*/i, "").trim();
    if (!label || SELF_TASK_LABEL_RE.test(label)) continue;
    titles[key] = label;
  }
  return titles;
}

/** Promotes a custom `checkpoint.decision_log` file from `extraDocs` into `docs.decisions`. */
export function promoteDecisionLog(spec) {
  const log = spec?.checkpoint?.decision_log;
  if (!spec || spec.docs.decisions || typeof log !== "string" || !log.trim()) return;
  const target = lower(log.trim());
  const idx = (spec.extraDocs ?? []).findIndex((f) => lower(f) === target);
  if (idx >= 0) {
    spec.docs.decisions = spec.extraDocs.splice(idx, 1)[0];
  }
}
