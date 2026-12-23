import test from "node:test";
import assert from "node:assert/strict";
import { applyLook } from "../mods/power-dock/look.js";

function fixture(files, { late = 0 } = {}) {
  const runs = [];
  let sleeps = 0;
  const known = () => [{ name: "graphite", light: false }, { name: "paper", light: true },
    ...(files["C:/dock/themes/latte.json"] && sleeps >= late ? [{ name: "latte", light: true }] : [])];
  const io = { primaryAppHome: "C:/main", companionHome: "C:/dock", themes: known,
    readTextFile: async path => files[path] ?? null,
    async writeTextFile(path, text, expected) {
      if ((files[path] ?? null) !== expected) throw new Error("CAS conflict");
      files[path] = text;
    },
    run: (command, args) => runs.push([command, args.name]), sleep: async () => { sleeps++; } };
  return { files, runs, apply: look => applyLook(look, io), settings: () => JSON.parse(files["C:/dock/settings.json"]) };
}

test("a theme file of the person is copied, and the light mode and other settings are kept", async () => {
  const f = fixture({ "C:/main/themes/latte.json": "{1}", "C:/dock/settings.json": '{"zoom":1.2}' }, { late: 3 });
  assert.equal(await f.apply({ theme: "latte" }), true);
  assert.equal(f.files["C:/dock/themes/latte.json"], "{1}");
  assert.deepEqual(f.settings(), { zoom: 1.2, theme: "latte", appearance: "light" });
  assert.deepEqual(f.runs, [["app.theme", "latte"]]);
});

test("a preset needs no file, and colors of the main window come and go", async () => {
  const f = fixture({ "C:/main/settings.json": '{"colors":{"accent":"#111111","border":"#222222"}}' });
  assert.equal(await f.apply({ theme: "graphite", colors: { accent: "#333333" } }), true);
  assert.deepEqual(f.settings(), { theme: "graphite", appearance: "dark", colors: { accent: "#333333", border: "#222222" } });
  f.files["C:/main/settings.json"] = "{}";
  await f.apply({ theme: "paper", colors: null });
  assert.deepEqual(f.settings(), { theme: "paper", appearance: "light" });
});

test("an unknown or unsafe name changes nothing", async () => {
  const f = fixture({ "C:/dock/settings.json": "{}" });
  for (const theme of ["missing", "../settings", "", null]) assert.equal(await f.apply({ theme }), false);
  assert.deepEqual(f.files, { "C:/dock/settings.json": "{}" });
  assert.deepEqual(f.runs, []);
});
