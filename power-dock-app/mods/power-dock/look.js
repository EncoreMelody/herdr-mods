// Gives the companion the look of the main window. This file has no import of "herdr", so a Node script can test it.
// The look goes into settings.json of the companion: `layout.set`, which every move of a panel runs, drops the
// theme that `app.theme` chose. `app.theme` runs too, because an older choice wins over settings.json.

const WAIT_MS = 100, TRIES = 30; // Herdr needs a moment to list a theme file that was just written
const parse = text => {
  const value = JSON.parse(text ?? "{}");
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("not an object");
  return value;
};

/** What the bar of the main window sends: the theme that shows now and the colors of the layout. */
export const lookOf = api => ({ theme: api.settings().theme ?? null, colors: api.layout()?.colors ?? null });

export const sameLook = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Returns true when the companion has the look. */
export async function applyLook(look, { primaryAppHome, companionHome, readTextFile, writeTextFile, themes, run, sleep }) {
  const name = look?.theme;
  if (typeof name !== "string" || !name || /[\\/:]/.test(name)) return false;
  // A preset has no file. A theme of the person is only in the profile of the main window.
  const own = companionHome + "/themes/" + name + ".json";
  const source = await readTextFile(primaryAppHome + "/themes/" + name + ".json");
  const copy = source == null ? null : await readTextFile(own);
  if (source != null && source !== copy) await writeTextFile(own, source, copy);

  let theme;
  for (let i = 0; i < TRIES && !(theme = themes().find(t => t.name === name)); i++) await sleep(WAIT_MS);
  if (!theme) return false;

  const file = companionHome + "/settings.json", before = await readTextFile(file);
  const mine = parse(before);
  let main = {};
  try { main = parse(await readTextFile(primaryAppHome + "/settings.json")); } catch {} // only its colors are missing
  const colors = { ...main.colors, ...look.colors };
  // Not the setting of the main window: its layout can show a dark theme while the setting says light.
  const next = { ...mine, theme: name, appearance: theme.light ? "light" : "dark", colors };
  if (!Object.keys(colors).length) delete next.colors;
  if (!sameLook(next, mine)) await writeTextFile(file, JSON.stringify(next, null, 2) + "\n", before);
  run("app.theme", { name });
  return true;
}
