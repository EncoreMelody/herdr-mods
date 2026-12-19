import test from "node:test";
import assert from "node:assert/strict";
import { specsOf, parseTaskTitles, promoteDecisionLog } from "../spec-board-app/mods/spec-board/specs.js";

const WHERE = { path: "D:/MyProjects/demo", branch: "main", main: true };
const entry = (rel, time = 1) => ({ rel, time });

test("recognizes all PT and EN top-level SDD documents and collects extra .md files", () => {
  const [pt] = specsOf(WHERE, [
    entry("prd-alpha/brief.md"),
    entry("prd-alpha/prd.md"),
    entry("prd-alpha/historias.md"),
    entry("prd-alpha/mapa-ui.md"),
    entry("prd-alpha/techspec.md"),
    entry("prd-alpha/contrato-publico.md"),
    entry("prd-alpha/testes.md"),
    entry("prd-alpha/tasks.md"),
    entry("prd-alpha/workflow.md"),
    entry("prd-alpha/decisoes-autonomas.md"),
    entry("prd-alpha/snapshot-contexto.md"),
    entry("prd-alpha/checkpoint.json"),
    entry("prd-alpha/checkpoint.previous.json"),
    entry("prd-alpha/notes.md"),
    entry("prd-alpha/fact-check.md"),
    entry("prd-alpha/task_01.md"),
  ]);
  assert.deepEqual(pt.docs, {
    brief: "brief.md",
    prd: "prd.md",
    stories: "historias.md",
    uiMap: "mapa-ui.md",
    techspec: "techspec.md",
    contract: "contrato-publico.md",
    tests: "testes.md",
    tasks: "tasks.md",
    workflow: "workflow.md",
    decisions: "decisoes-autonomas.md",
    snapshot: "snapshot-contexto.md",
    checkpoint: "checkpoint.json",
  });
  assert.deepEqual(pt.extraDocs, ["fact-check.md", "notes.md"]);

  const [en] = specsOf(WHERE, [
    entry("prd-beta/stories.md"),
    entry("prd-beta/ui-map.md"),
    entry("prd-beta/public-contract.md"),
    entry("prd-beta/tests.md"),
    entry("prd-beta/autonomous-decisions.md"),
    entry("prd-beta/context-snapshot.md"),
  ]);
  assert.equal(en.docs.stories, "stories.md");
  assert.equal(en.docs.uiMap, "ui-map.md");
  assert.equal(en.docs.contract, "public-contract.md");
  assert.equal(en.docs.tests, "tests.md");
  assert.equal(en.docs.decisions, "autonomous-decisions.md");
  assert.equal(en.docs.snapshot, "context-snapshot.md");
  assert.deepEqual(en.extraDocs, []);
});

test("promoteDecisionLog moves custom checkpoint.decision_log from extraDocs into docs.decisions", () => {
  const [spec] = specsOf(WHERE, [
    entry("prd-custom/prd.md"),
    entry("prd-custom/custom-log.md"),
    entry("prd-custom/other.md"),
  ]);
  spec.checkpoint = { decision_log: "custom-log.md" };
  promoteDecisionLog(spec);
  assert.equal(spec.docs.decisions, "custom-log.md");
  assert.deepEqual(spec.extraDocs, ["other.md"]);
});

test("parses codereview, qa, designreview, and conceito/concept rounds with lenses and numeric sorting", () => {
  const [spec] = specsOf(WHERE, [
    entry("prd-full/codereview_02/codereview.md"),
    entry("prd-full/codereview_02/load.md"),
    entry("prd-full/codereview_02/done/task_10.md"),
    entry("prd-full/codereview_02/task_02.md"),
    entry("prd-full/codereview_02/evidencias/log.md"),
    entry("prd-full/codereview_10/task_11.md"),
    entry("prd-full/qa_01/qa.md"),
    entry("prd-full/qa_01/smoke.md"),
    entry("prd-full/qa_01/done/task_03.md"),
    entry("prd-full/qa_01/evidence/trace.md"),
    entry("prd-full/designreview_10/designreview.md"),
    entry("prd-full/designreview_02/designreview.md"),
    entry("prd-full/designreview_02/zoom-out.md"),
    entry("prd-full/designreview_02/code.md"),
    entry("prd-full/designreview_02/edicoes/draft.md"),
    entry("prd-full/conceito_01/rodada.md"),
    entry("prd-full/conceito_01/ux.md"),
    entry("prd-full/concept_02/round.md"),
    entry("prd-full/concept_02/perf.md"),
  ]);

  assert.deepEqual(spec.reviews.map((r) => r.num), [2, 10]);
  assert.equal(spec.reviews[0].report, "codereview_02/codereview.md");
  assert.deepEqual(spec.reviews[0].files, ["codereview_02/load.md"]);
  assert.deepEqual(spec.reviews[0].tasks.map((t) => [t.num, t.done]), [[2, false], [10, true]]);
  assert.equal(spec.reviews[1].report, null);
  assert.deepEqual(spec.reviews[1].tasks.map((t) => [t.num, t.done]), [[11, false]]);

  assert.equal(spec.qas.length, 1);
  assert.equal(spec.qas[0].report, "qa_01/qa.md");
  assert.deepEqual(spec.qas[0].files, ["qa_01/smoke.md"]);
  assert.deepEqual(spec.qas[0].tasks.map((t) => [t.num, t.done]), [[3, true]]);

  assert.deepEqual(spec.designs.map((d) => d.num), [2, 10]);
  assert.equal(spec.designs[0].report, "designreview_02/designreview.md");
  assert.deepEqual(spec.designs[0].lenses, ["designreview_02/code.md", "designreview_02/zoom-out.md"]);

  assert.deepEqual(spec.concepts.map((c) => [c.num, c.report, c.lenses]), [
    [1, "conceito_01/rodada.md", ["conceito_01/ux.md"]],
    [2, "concept_02/round.md", ["concept_02/perf.md"]],
  ]);
  assert.deepEqual(spec.extraDocs, []);
});

test("parseTaskTitles keeps first real title and supports codereview/qa correction tasks", () => {
  const md = [
    "- [T01 — Core setup](done/task_01.md): first result.",
    "- [T17 - Fix grouping order](codereview_02/done/task_17.md): CR-01.",
    "- [T18 — Smoke failure](qa_01/task_18.md): QA-01.",
    "- [x] T01 — done — [done/task_01.md](done/task_01.md)",
  ].join("\n");
  assert.deepEqual(parseTaskTitles(md), {
    "task_01.md": "Core setup",
    "task_17.md": "Fix grouping order",
    "task_18.md": "Smoke failure",
  });
});
