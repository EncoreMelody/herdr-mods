// Tests buildTagTree: the Tags sections show tags as folders split on "/".
// Run: node tests/tag-tree.test.mjs
import assert from "node:assert/strict";
import { buildTagTree } from "../mods/git-client/refs.js";

const tags = ["app/11.2.4.197", "app/11.2.3.180", "rep/2.5.4", "v1.0", "app/beta/1", "rep/2.5"].map((name) => ({ name }));
const root = buildTagTree(tags);
assert.deepEqual([...root.dirs.keys()], ["app", "rep"], "folders in the order of their newest tag");
assert.deepEqual(root.tags.map((x) => x.leaf), ["v1.0"], "a tag without a slash stays at the top");
const app = root.dirs.get("app");
assert.equal(app.count, 3, "a folder counts every tag under it");
assert.equal(app.path, "app");
assert.deepEqual(app.tags.map((x) => x.leaf), ["11.2.4.197", "11.2.3.180"], "tags keep their order and show the rest of the name");
assert.deepEqual(app.tags.map((x) => x.tag.name), ["app/11.2.4.197", "app/11.2.3.180"], "the tag keeps its full name");
const beta = app.dirs.get("beta");
assert.equal(beta.path, "app/beta", "nested folders");
assert.deepEqual(beta.tags.map((x) => x.leaf), ["1"]);
assert.equal(root.dirs.get("rep").count, 2);
assert.deepEqual(buildTagTree([]).dirs.size, 0);
assert.deepEqual(buildTagTree([{ name: "" }]).tags, [], "an empty name is skipped");
console.log("tag-tree: ok");
