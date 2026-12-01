# Tests of agent-resume

Not part of the pull requests: they are here so that a reviewer can run them. No dependencies, no Herdr, no agents, synthetic data only.

| File | Tests | What | Pull request | On the commit before the change |
|---|---|---|---|---|
| `codex-new.test.mjs` | 7 | `matchCodex()` after `/new` | #18 | `REF=18c21e8`: 2 fail |
| `flags.test.mjs` | 39 | the Windows hook and the resume command | #19 | `REF=18c21e8`: most fail (some only because a value is now written `--flag=value`) |
| `no-id.test.mjs` | 30 | the real scan of `main.js` in a fake Herdr | the third one | `REF=bf6f92f`: see the pull request |

```sh
node --test agent-resume-app/tests/codex-new.test.mjs agent-resume-app/tests/no-id.test.mjs
node --test agent-resume-app/tests/flags.test.mjs            # Windows; PS=pwsh.exe for PowerShell 7
REF=18c21e8 node --test agent-resume-app/tests/codex-new.test.mjs
python agent-resume-app/tests/mutate.py                      # breaks one condition at a time
```

`flags.test.mjs` compares the splitter of the hook with the real `CommandLineToArgvW` on 400 random command lines.

Not covered: drawing (`render()`, `panel.js`), `herdr-agent-resume.sh`, `opencode-tui.js`.

Written by Claude Opus 5.5 (Claude Code).
