// Example data for screenshots and tests: `herdr-app do daily-log.demo` (run it again for the real day).
// The same shape as the JSON of collect.ps1, with times inside the given day.

/** Example Daily notes for the example day. */
export const DEMO_NOTES = [
  "A day of small features in herdr-mods and a release of context-brake.",
  "",
  "### herdr-mods",
  "- **Done:** the new Daily Log panel shows the day by repository: agent sessions, commits and uncommitted changes.",
  "- **Done:** the reminder strip now shows on hidden agent cards.",
  "- **Pending:** 3 uncommitted files on main.",
  "",
  "### context-brake",
  "- **Done:** the restart command takes flags and the wizard asks for them; version 1.5.0 is out (PR #42).",
].join("\n");

export function demoData(start) {
  const at = (h, m) => start + (h * 60 + m) * 60000;
  const sec = (h, m) => Math.round(at(h, m) / 1000);
  const session = (agent, id, cwd, branch, h1, m1, h2, m2, title, prompt, prs = []) => ({
    agent, id, file: `~/.claude/projects/example/${id}.jsonl`, cwd, branch,
    start: at(h1, m1), end: at(h2, m2), title, prompt, prs, headless: false,
  });
  const log = (rows) => rows.map(([h, m, hash, ref, subject, files, add, del]) =>
    `\x1e${hash}\x1f${sec(h, m)}\x1f${ref}\x1f${subject}\n\n ${files} files changed, ${add} insertions(+), ${del} deletions(-)`).join("\n");
  return {
    sessions: [
      session("claude", "d1", "D:\\MyProjects\\herdr-mods", "main", 9, 5, 10, 40, "Daily Log mod: sessions and commits by repository", "Add a panel that shows my day for the Daily."),
      session("claude", "d2", "D:\\MyProjects\\herdr-mods", "main", 11, 2, 11, 48, "Reminder strip on hidden agent cards", "The reminder does not show on hidden cards."),
      session("codex", "d3", "D:\\MyProjects\\herdr-mods", "main", 14, 10, 14, 55, "Review the git-client worktree chip", "Review the last 3 commits of git-client."),
      session("claude", "d4", "D:\\MyProjects\\context-brake", "feat/restart-flags", 13, 20, 14, 2, "Restart command flags in the wizard", "Make the restart command configurable.", ["https://github.com/you/context-brake/pull/42"]),
      session("claude", "d5", "D:\\MyProjects\\TokenHound", "main", 16, 30, 17, 12, "HUD feed: write the reset times", "The HUD shows a wrong reset time."),
      session("claude", "d6", "C:\\Users\\you\\Downloads", null, 12, 15, 12, 22, "Compare two CSV exports", "Which rows changed between these 2 files?"),
    ],
    folders: [
      { folder: "D:\\MyProjects\\herdr-mods", top: "D:/MyProjects/herdr-mods", missing: false },
      { folder: "D:\\MyProjects\\context-brake", top: "D:/MyProjects/context-brake", missing: false },
      { folder: "D:\\MyProjects\\TokenHound", top: "D:/MyProjects/TokenHound", missing: false },
      { folder: "C:\\Users\\you\\Downloads", top: null, missing: false },
    ],
    repos: [
      {
        common: "D:/MyProjects/herdr-mods/.git", main: "D:/MyProjects/herdr-mods", remote: "https://github.com/you/herdr-mods.git", active: true,
        log: log([
          [10, 36, "842ac26", "refs/heads/main", "feat(daily-log): show the day by repository", 9, 812, 4],
          [11, 47, "2dca7f1", "refs/heads/main", "fix(agent-cards): show the reminder strip on hidden cards", 3, 3, 2],
          [15, 2, "cf6e3c7", "refs/heads/main", "feat(git-client): open the main repository or a worktree", 10, 279, 11],
        ]),
        checkouts: [{ top: "D:/MyProjects/herdr-mods", branch: "main", dirty: { total: 3, today: 3, files: [] } }],
      },
      {
        common: "D:/MyProjects/context-brake/.git", main: "D:/MyProjects/context-brake", remote: "git@github.com:you/context-brake.git", active: true,
        log: log([
          [13, 24, "96db0fa", "refs/heads/feat/restart-flags", "feat(cli): add restart command flags to the wizard", 14, 204, 20],
          [13, 54, "528ae6e", "refs/heads/feat/restart-flags", "chore(release): bump version to 1.5.0", 3, 4, 4],
        ]),
        checkouts: [{ top: "D:/MyProjects/context-brake", branch: "feat/restart-flags", dirty: { total: 0, today: 0, files: [] } }],
      },
      {
        common: "D:/MyProjects/TokenHound/.git", main: "D:/MyProjects/TokenHound", remote: "https://github.com/you/TokenHound.git", active: false,
        log: "",
        checkouts: [{ top: "D:/MyProjects/TokenHound", branch: "main", dirty: { total: 2, today: 2, files: [] } }],
      },
    ],
  };
}
