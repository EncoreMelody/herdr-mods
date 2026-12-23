# 0005: Catalog release channels

Date: 2026-12-09

## Context

A Catalog repository needs to let contributors develop and review new skills on its default Git branch (such as `master` or `main` where pull requests land) while team members' projects consume a stable release branch (such as `production`) by default, with the option to switch temporarily to `master` or any remote branch for testing — and the mechanism must work generically for third-party Catalogs too.

## Decision

- **Optional `channels:` in `bundles.yaml`, generic branch fallback:** A Catalog can declare a `channels:` map with an optional `branch:` (defaults to the key), `description:`, and `default: true`. Catalogs without `channels:` fall back to `origin/HEAD` as the default Channel, and any Catalog allows selecting any remote branch (`origin/*`).
- **One Channel per Catalog (user/machine preference):** Consistent with [0002](0002-links-to-the-clone.md), each Catalog keeps one Clone per machine (`cache/skill-bundles/<owner>/<name>`). The selected branch is stored per Catalog in `shared("skill-bundles.channels")` (read from the remote machine's `shared.json` with fallback to this computer, matching `Skill Catalog`). Switching Channels updates the Clone once and all projects using that Catalog immediately see the new skills without editing `skills.yaml` or re-creating links for unchanged skills.
- **Authoritative source of `channels:`:** For a mod-managed cache Clone, `channels:` is read from `origin/HEAD:bundles.yaml` (falling back to the working tree) so switching to an older release branch that does not yet contain `channels:` (or adding a new Channel on `master`) never loses Channel definitions or causes fetch ping-pong. For "Your own clone", the working tree takes precedence so local `bundles.yaml` edits can be tested directly.
- **Cache Clone vs "Your own clone":** The mod automatically switches branches on its own cache Clone according to the active Channel. In "Your own clone", Git remains the source of truth (never changed automatically by timers or fetches); the mod displays the active Channel/branch, suppresses `branchWarn` when the checked-out branch matches a declared Channel, and allows manual branch switching from the Channel picker only when the working tree has no uncommitted changes.
- **Safe CLI switching (`--channel` / `--branch`):** `link-skills.mjs` exposes `--channel <name>` and `--branch <name>` with a clean-clone guard (no uncommitted changes, no unpushed commits), while leaving the Clone's branch untouched when neither flag is passed.

## Consequences

- `curate()` in `link-skills.mjs` scopes bundle editing strictly to the `bundles:` section so `channels:` before or after `bundles:` is preserved untouched.
- If a chosen remote branch is deleted on `origin`, the mod keeps the current Clone intact, warns the user, and offers a one-click button to return to the default Channel.
- Projects on the same machine sharing a Catalog share its active Channel; per-project simultaneous Channels are intentionally out of scope to preserve the single-Clone architecture.
