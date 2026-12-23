import test from "node:test";
import assert from "node:assert/strict";
import { openIssuePage, prepareDescription } from "../issues-app/mods/issues/page-dialog.js";

const issue = { key: "ABC-1" };
const base = { key: issue.key, list: [issue, { key: "ABC-2" }], kids: { "ABC-1": ["ABC-2"] }, repo: "demo" };

test("cached descriptions preserve nested Jira content and existing Markdown", () => {
  const code = "x".repeat(50000);
  let node = { type: "paragraph", content: [{ type: "text", text: code, marks: [{ type: "code" }] }] };
  for (let i = 0; i < 12; i++) node = { type: "bulletList", content: [{ type: "listItem", content: [node] }] };
  const fields = { description: { type: "doc", content: [node] } };
  const markdown = prepareDescription(fields);
  assert.ok(markdown.includes("`" + code + "`"));
  assert.equal(fields.description, markdown);
  assert.equal(prepareDescription(fields), markdown);
  assert.equal(prepareDescription({ description: null }), "");
});

test("a rejected cached page keeps navigation when the dialog can fetch it", () => {
  const cached = { fields: { description: "hello" } };
  const calls = [];
  openIssuePage((mod, props) => {
    calls.push([mod, props]);
    if (props.page) throw Error("page too large");
  }, issue, base, cached);
  assert.deepEqual(calls, [["issues", { ...base, page: cached }], ["issues", { ...base, page: null }]]);
});

test("without a cache, retry only with the selected issue and propagate the final error", () => {
  const calls = [];
  const open = (_, props) => {
    calls.push(props);
    throw Error("failure " + calls.length);
  };
  const minimal = { ...base, list: [issue], kids: {}, page: null };
  assert.throws(() => openIssuePage(open, issue, base, null), /failure 2/);
  assert.deepEqual(calls, [{ ...base, page: null }, minimal]);
  assert.throws(() => openIssuePage(open, issue, minimal, null), /failure 3/);
  assert.equal(calls.length, 3);
});
