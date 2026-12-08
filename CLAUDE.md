# desk

A Windows tab launcher: coloured Windows Terminal tabs, one git worktree per tab, for running Claude Code
sessions in parallel. Public, MIT. Users read `README.md`; this file is for working on desk itself.

**Start here: [`docs/map.md`](docs/map.md).** It lists every doc; a missing entry is a bug, so fix the map.

## Branches

- `main` is the shipped tool; people run it from a clone. Branch off `main`, one worktree per piece of work,
  PR back into `main`.
- Conventional commits (`feat`, `fix`, `test`, `docs`, `chore`, `refactor`) with a scope: `fix(prune): …`.

## Commands

| | |
|---|---|
| `npm test` | every test (`node --test test/*.test.mjs`); slow, since most run the real `desk.sh` in Git Bash |
| `node --test --test-name-pattern="<name>" test/desk.test.mjs` | the `desk.sh` tests matching a name |
| `node --test test/<file>.test.mjs` | one file |

No dependencies and no build step: Node 22 runs `lib/*.mjs` directly.

## Conventions (one line each; the doc has the detail)

- [Code](docs/conventions/code.md): `desk.sh` is bash under `set -euo pipefail`; a guarded git call needs
  `|| true` or `if`. Never edit `desk.sh` while a test run is going: bash reads the script as it runs. Prose only.
- [Repo hygiene](docs/conventions/repo-hygiene.md): no person, employer or home folder in any tracked file,
  docs included. Checked.
- [Docs](docs/conventions/docs.md): specs and plans in `docs/superpowers/`, decision-only `status`. Prose only.
- [desk.sh and lib](docs/boundaries/desk-sh-and-lib.md): bash hands values to Node through argv and the
  environment, never by splicing them into source. Prose only.

## Principles

- **Settings live where they are true.** Per-repo settings in that repo's local git config, per-user ones under
  `~/.config/desk`. desk never writes a committed file in a user's repo.
- **Read-only unless asked.** `--status`, `--print`, `--doctor` and `--roles` change nothing; anything that
  removes asks first (`--prune` without `--yes`).
- **Existing code is evidence, not authority.** Search by role before adding a helper. If nothing governs the
  case, write a `GOVERNANCE GAP` block (see `docs/conventions/docs.md`) and proceed on the precedent found.
