// Tests buildTagTree: the Tags sections show tags as folders split on "/".
// Run: node tests/tag-tree.test.mjs
import assert from "node:assert/strict";
import { buildTagTree, tagTreePlan } from "../mods/git-client/refs.js";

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

// tagTreePlan: what the tree shows in at most `limit` rows, and how many tags the limit hides.
const names = (plan) => plan.items.map((x) => (x.dir ? `${x.dir.path}/` : x.tag.name));
assert.deepEqual(names(tagTreePlan(tags)), ["app/", "rep/", "v1.0"], "folders start closed");
assert.equal(tagTreePlan(tags).hidden, 0, "a closed folder's tags are not hidden");
assert.deepEqual(names(tagTreePlan(tags, { open: new Set(["app"]) })),
  ["app/", "app/beta/", "app/11.2.4.197", "app/11.2.3.180", "rep/", "v1.0"], "an open folder shows its folders, then its tags");
assert.deepEqual(names(tagTreePlan(tags, { filtering: true })),
  ["app/", "app/beta/", "app/beta/1", "app/11.2.4.197", "app/11.2.3.180", "rep/", "rep/2.5.4", "rep/2.5", "v1.0"], "a filter opens every folder");
const small = tagTreePlan(tags, { filtering: true, limit: 4 });
assert.equal(small.items.length, 4);
assert.equal(small.hidden, 4, "fewer tags than the limit, but folder rows push tags past it: app/11.2.3.180, rep's 2 tags, v1.0");
assert.equal(tagTreePlan(tags, { filtering: true, limit: 9 }).hidden, 0, "exactly enough rows hides nothing");
assert.equal(tagTreePlan(tags, { limit: 2 }).hidden, 1, "only v1.0 is past the limit; app and rep stay reachable");
const many = Array.from({ length: 150 }, (_, i) => ({ name: `a/${i}` })).concat(Array.from({ length: 50 }, (_, i) => ({ name: `b/${i}` })));
const plan = tagTreePlan(many, { open: new Set(["a", "b"]), limit: 200 });
assert.equal(many.length, 200, "no more tags than the limit");
assert.equal(plan.items.length, 200);
assert.equal(plan.hidden, 2, "the 2 folder rows push the last 2 tags past the limit");
console.log("tag-tree: ok");
