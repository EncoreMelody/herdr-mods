// Tests the changed-files filter: the match rules, and that the Changes lists, the selection and the bulk
// buttons see only the files that match, while the commit still sees every file.
// Run: node tests/file-filter.test.mjs
import { registerHooks } from "node:module";
import assert from "node:assert/strict";
import { filterFiles } from "../mods/git-client/pathfilter.js";

const paths = ["src/app/main.js", "src/app/Menu.js", "docs/guide.md", "README.md"];
const plain = (q) => filterFiles(paths, q, false), fuzzy = (q) => filterFiles(paths, q, true);
assert.equal(plain("  "), paths, "an empty query keeps the list");
assert.deepEqual(plain("menu"), ["src/app/Menu.js"], "any case");
assert.deepEqual(plain("sapm"), [], "plain text needs the letters together");
assert.deepEqual(fuzzy("sapm"), ["src/app/main.js", "src/app/Menu.js"], "fuzzy allows gaps");
assert.deepEqual(fuzzy("niam"), [], "fuzzy keeps the order of the letters");
assert.deepEqual(plain("js main"), ["src/app/main.js"], "every word, in any order");
assert.deepEqual(plain("src\\app\\main"), ["src/app/main.js"], "a Windows path");
assert.deepEqual(filterFiles([{ path: "a.md" }, { path: "b.js" }], "md", true), [{ path: "a.md" }]);

// ---- the Changes lists, with Herdr's modules replaced
const shared = globalThis.__shared = new Map();
const NAMES = {
  "gpui-kit": ["div", "svg", "image", "View"],
  "gpui-base": ["v_flex", "h_flex", "ScrollHandle", "TextareaState", "Textarea", "InputState", "Input", "h_resizable", "resizable_panel", "v_virtual_list", "VirtualListScrollHandle", "Scrollbar"],
};
registerHooks({
  resolve: (id, ctx, next) => (NAMES[id] || id === "herdr" ? { url: `stub:${id}`, shortCircuit: true } : next(id, ctx)),
  load(url, ctx, next) {
    if (!url.startsWith("stub:")) return next(url, ctx);
    const id = url.slice(5);
    const source = id === "herdr"
      ? `const f = () => null; export const shared = (k) => globalThis.__shared.get(k), setShared = (k, v) => globalThis.__shared.set(k, v);
         ${HERDR.map((n) => `export { f as ${n} };`).join("")}`
      : NAMES[id].map((n) => `export const ${n} = {};`).join("");
    return { format: "module", source, shortCircuit: true };
  },
});
// Every name that the mod imports from "herdr", read from its files.
const { readdirSync, readFileSync } = await import("node:fs");
const dir = new URL("../mods/git-client/", import.meta.url);
const HERDR = [...new Set(readdirSync(dir).filter((f) => f.endsWith(".js"))
  .flatMap((f) => [...readFileSync(new URL(f, dir), "utf8").matchAll(/import \{([^}]*)\} from "herdr"/g)])
  .flatMap((m) => m[1].split(",").map((n) => n.trim().split(" as ")[0])))].filter((n) => n && n !== "shared" && n !== "setShared");

const { Changes } = await import("../mods/git-client/changes.js");
const { FileFilter, FUZZY_KEY } = await import("../mods/git-client/filefilter.js");
const cx = { notify() {} };
const files = [
  { path: "src/main.js", unstaged: true }, { path: "src/menu.js", unstaged: true }, { path: "notes.txt", unstaged: true, untracked: true },
  { path: "src/git.js", staged: true }, { path: "LICENSE", staged: true },
];
const c = new Changes({ history: { files } });
c.fileFilter = new FileFilter("t"); c.picked = { side: null, paths: new Set(), anchor: null };
const buttons = {}, calls = [];
c.smallButton = (id, _glyph, tip, action) => { buttons[id] = { tip, action }; return id; };
c.discard = (list) => calls.push(["discard", ...list.map((f) => f.path)]);
c.stage = (list) => calls.push(["stage", ...list]);
c.unstage = (list) => calls.push(["unstage", ...list]);
const press = () => { calls.length = 0; c.sectionActions({}, c.listsBySide()); for (const b of Object.values(buttons)) b.action(cx); return calls; };

c.fileFilter.text = "src/";
assert.deepEqual(press(), [["unstage", "src/git.js"], ["discard", "src/main.js", "src/menu.js"], ["stage", "src/main.js", "src/menu.js"]], "the buttons leave hidden files alone");
assert.equal(buttons["gc-discard-all"].tip, "Discard matching files");
c.selectAllIn("unstaged", cx);
assert.deepEqual([...c.picked.paths], ["src/main.js", "src/menu.js"], "select all takes the matches");
assert.deepEqual(c.sectionSpecs().map((s) => [s.side, s.files.length, s.total]), [["staged", 1, 2], ["unstaged", 2, 3]]);
assert.deepEqual(c.listNav().map((n) => n.file.path), ["src/git.js", "src/main.js", "src/menu.js"], "the arrow keys skip hidden files");
assert.equal(c.stagedFiles().length, 2, "the commit takes every staged file");

c.fileFilter.text = "smn";
assert.equal(c.listsBySide().unstaged.length, 2, "fuzzy is the default");
shared.set(FUZZY_KEY, false);
assert.equal(c.listsBySide().unstaged.length, 0, "the switch changes a list that was already filtered");
c.fileFilter.text = "";
assert.equal(press()[1].length, 4, "without a filter Discard all takes all the files");
assert.equal(buttons["gc-discard-all"].tip, "Discard all");
console.log("file filter ok");
