import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const source = join(root, "power-dock-app/mods/power-dock");
const editors = ["protocol", "diagnostics", "draft-store", "draft-writer", "panel-bridge"];
const bars = ["protocol", "diagnostics", "state-machine", "rpc-client", "bar-bridge", "guest-sync", "look", "primary-controller"];
const targets = {
  "dock-app/mods/tabs-dock": bars,
  "kanban-app/mods/kanban": bars,
  "git-client-app/mods/git-client": editors,
  "spec-board-app/mods/spec-board": editors,
  "dock-app/mods/files-md": ["protocol", "panel-bridge"],
};

const check = process.argv.includes("--check");
for (const [directory, names] of Object.entries(targets)) {
  for (const name of names) {
    const file = name + ".js";
    const destination = join(root, directory, file);
    const content = readFileSync(join(source, file));
    if (existsSync(destination) && content.equals(readFileSync(destination))) continue;
    if (check) {
      console.error("Out of sync:", directory + "/" + file);
      process.exitCode = 1;
    } else {
      writeFileSync(destination, content);
      console.log("Copied", directory + "/" + file);
    }
  }
}
if (check && !process.exitCode) console.log("PowerDock client copies match.");
