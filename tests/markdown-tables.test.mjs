import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeMarkdown } from "../spec-board-app/mods/spec-board/markdown.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("files-md and spec-board share identical markdown.js", () => {
  const a = fs.readFileSync(path.join(root, "spec-board-app/mods/spec-board/markdown.js"));
  const b = fs.readFileSync(path.join(root, "dock-app/mods/files-md/markdown.js"));
  assert.equal(a.equals(b), true);
});

test("escapes unescaped pipes inside single- and double-backtick code spans in GFM tables", () => {
  const input = [
    "| Op | Expr | Note |",
    "| --- | --- | --- |",
    "| single | `a | b` | ok |",
    "| or | `flagA() || flagB()` | ok |",
    "| double | ``x `|` y`` | ok |",
  ].join("\n");
  const expected = [
    "| Op | Expr | Note |",
    "| --- | --- | --- |",
    "| single | `a \\| b` | ok |",
    "| or | `flagA() \\|\\| flagB()` | ok |",
    "| double | ``x `\\|` y`` | ok |",
  ].join("\n");
  assert.equal(sanitizeMarkdown(input), expected);
});

test("does not double-escape already escaped pipes, and escapes pipes after escaped backslashes", () => {
  const input = [
    "| Case | Code |",
    "| --- | --- |",
    "| already | `a \\| b` |",
    "| literal-slash | `a \\\\| b` |",
    "| triple-slash | `a \\\\\\| b` |",
  ].join("\n");
  const expected = [
    "| Case | Code |",
    "| --- | --- |",
    "| already | `a \\| b` |",
    "| literal-slash | `a \\\\\\| b` |",
    "| triple-slash | `a \\\\\\| b` |",
  ].join("\n");
  assert.equal(sanitizeMarkdown(input), expected);
});

test("escapes quoted pipes only when a table row overflows expected columns", () => {
  const input = [
    "| ID | Format | Note |",
    "| --- | --- | --- |",
    '| 1 | "a|b|c|d" | ok |',
    '| 2 | "ok" | fine |',
  ].join("\n");
  const expected = [
    "| ID | Format | Note |",
    "| --- | --- | --- |",
    '| 1 | "a\\|b\\|c\\|d" | ok |',
    '| 2 | "ok" | fine |',
  ].join("\n");
  assert.equal(sanitizeMarkdown(input), expected);
});

test("leaves fenced code blocks, horizontal rules, plain paragraphs, and clean tables untouched", () => {
  const input = [
    "Plain `a || b` outside a table.",
    "",
    "---",
    "",
    "```markdown",
    "| A | B |",
    "| --- | --- |",
    "| 1 | `x || y` |",
    "```",
    "",
    "~~~md",
    "| A | B |",
    "| --- | --- |",
    "| 1 | `x | y` |",
    "~~~",
    "",
    "| A | B |",
    "| --- | --- |",
    "| 1 | 2 |",
  ].join("\n");
  assert.equal(sanitizeMarkdown(input), input);
});

test("preserves CRLF line endings", () => {
  const input = "| A | B |\r\n| --- | --- |\r\n| 1 | `x || y` |\r\n";
  const expected = "| A | B |\r\n| --- | --- |\r\n| 1 | `x \\|\\| y` |\r\n";
  assert.equal(sanitizeMarkdown(input), expected);
});

test("regression: prevents inline_flow.rs UTF-8 boundary split pattern on synthetic table row", () => {
  const input = [
    "| A | B | C |",
    "| --- | --- | --- |",
    "| 1 | `alpha() || beta()`, não o histórico; `flag` → não, `err` | z |",
  ].join("\n");
  const out = sanitizeMarkdown(input);
  assert.equal(
    out,
    [
      "| A | B | C |",
      "| --- | --- | --- |",
      "| 1 | `alpha() \\|\\| beta()`, não o histórico; `flag` → não, `err` | z |",
    ].join("\n"),
  );
});
