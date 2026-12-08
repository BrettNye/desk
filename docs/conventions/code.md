# Code

Only what is specific to desk. Standard bash and Node practice is not repeated here.

| Rule | Enforced by |
|---|---|
| Windows only. Tabs run Git Bash; paths handed to Node or Windows tools go through `cygpath -m`. | prose only |
| `desk.sh` runs under `set -euo pipefail`. A git call that may fail on a normal input (a missing ref, a detached HEAD) is guarded with `\|\| true`, `if`, or `\|\|` a fallback, or one odd worktree stops the whole command. | tests per case in `test/desk.test.mjs` |
| Node code is ESM (`.mjs`), Node 22 or later, no dependencies. | `package.json` has none; prose only |
| A `lib/` module keeps its logic in exported functions and its machine access (spawn, file system, PATH) at the edge or injected, so tests run without the real machine. | prose only |
| `desk.sh` and `desk` are LF, `desk.cmd` is CRLF. | `.gitattributes` |
| Every option shown in the README appears in `--help` (the `desk.sh` header). | `test/readme.test.mjs` |
| Tests never touch the real `~/.config/desk`: `deskEnv()` in `test/desk.test.mjs` points every file at a temp dir. | prose only (new tests must use `desk()`/`deskWith()`) |

Traps:
- **Bash reads `desk.sh` as it runs.** Editing it while a test run is going makes later tests fail with syntax
  errors that are not real. Finish the edit, then run.
- `npm test` takes many minutes: each `desk.sh` test spawns Git Bash and real git. Run the matching tests with
  `--test-name-pattern` while working; run the whole suite before a commit lands.
- `git symbolic-ref -q --short HEAD` exits 1 on a detached HEAD; that is a normal state for a fresh slot.
