import fs from "node:fs";
import path from "node:path";
import { atomicJson } from "./helper-core.mjs";
import { createTree, toHerdrLayout } from "./layout-tree.js";
import { GUEST_PANELS, PANEL_ID_BY_MOD, buildCapabilitiesForPanels, isGuest } from "./protocol.js";

const modules = ["power-dock", "files-md", "files-md-menu", "image-viewer", "spec-board", "git-client",
  "powermods-core", ...Object.values(GUEST_PANELS)];
// Data folders of guest panels: both windows read and write the same files. Herdr writes through a junction with
// writeTextFile, but not with fs: Visual Review writes its cache with fs, so it keeps a cache for each window.
const dataFolders = { issues: "issues-app", prs: "issues-app", "daily-log": "daily-log",
  insights: "insights" };
const conflict = { ok: false, code: "CONFLICTING_TARGET" };

export function bootstrapCompanionProfile(options) {
  const { primaryAppHome, companionHome, context, prefs, session } = options;
  const draftsDir = path.join(primaryAppHome, "data", "power-dock", "drafts");
  const layoutPath = path.join(companionHome, "layouts", "power-dock.json");
  const sessionPath = path.join(companionHome, "data", "power-dock", "session.json");
  const sharedPath = path.join(companionHome, "shared.json");
  const mods = path.join(companionHome, "mods");
  const panels = [], links = [], shares = new Map();
  try {
    const shared = fs.existsSync(sharedPath) ? JSON.parse(fs.readFileSync(sharedPath, "utf8")) : {};
    if (!shared || typeof shared !== "object" || Array.isArray(shared)) return conflict;
    for (const folder of [mods, path.dirname(layoutPath), path.join(companionHome, "data"), path.dirname(sessionPath)]) {
      if (fs.lstatSync(folder, { throwIfNoEntry: false })?.isSymbolicLink()) return conflict;
    }
    for (const name of modules) {
      const target = path.resolve(primaryAppHome, "mods", name);
      const link = path.join(mods, name);
      const info = fs.lstatSync(link, { throwIfNoEntry: false });
      if (info && (!info.isSymbolicLink() || fs.realpathSync(link) !== fs.realpathSync(target))) return conflict;
      if (!fs.existsSync(path.join(target, "main.js"))) {
        if (name === "power-dock") return conflict;
        continue;
      }
      if (!info) links.push({ link, target });
      const id = PANEL_ID_BY_MOD[name];
      if (id && (isGuest(id) || fs.existsSync(path.join(target, "panel-bridge.js")))) panels.push(id);
      if (dataFolders[name]) shares.set(dataFolders[name], path.resolve(primaryAppHome, "data", dataFolders[name]));
    }
    for (const [name, target] of shares) {
      const link = path.join(companionHome, "data", name);
      const info = fs.lstatSync(link, { throwIfNoEntry: false });
      fs.mkdirSync(target, { recursive: true });
      if (!info) links.push({ link, target });
      else if (!info.isSymbolicLink() || fs.realpathSync(link) !== fs.realpathSync(target)) return conflict;
    }
    fs.mkdirSync(mods, { recursive: true });
    fs.mkdirSync(path.join(companionHome, "data"), { recursive: true });
    fs.mkdirSync(draftsDir, { recursive: true });
    for (const { link, target } of links) fs.symlinkSync(target, link, "junction");
    atomicJson(layoutPath, toHerdrLayout(createTree()));
    atomicJson(sharedPath, { "frame.welcomed": "finished", ...shared, layout: "power-dock", "power-dock.tree": null });
    atomicJson(sessionPath, { version: 1, primaryAppHome, context, prefs, ...session });
    return { ok: true, draftsDir, layoutPath, sessionPath, capabilities: buildCapabilitiesForPanels(panels) };
  } catch (err) {
    return { ok: false, code: err.code === "EEXIST" ? "CONFLICTING_TARGET" : "WRITE_FAILED" };
  }
}
