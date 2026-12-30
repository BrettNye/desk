# desk map

Where everything is. A doc or file missing from here is a bug: add it.

## What is in the repo

| Path | What it is |
|---|---|
| `desk.sh` | The tool: option parsing, slots and worktrees, tab locks, roles and groups, prompt handoff and `--here`, `--in-place`, `--status`, `--prune`, and the sweep of what closed tabs left, and the `--hold` side that runs inside each new tab. The header comment is the full reference and `--help` prints it. |
| `desk`, `desk.cmd` | Launchers: `desk` for Git Bash, `desk.cmd` for PowerShell and cmd (finds Git Bash, or `DESK_BASH`). |
| `lib/contexts.mjs` | Reads the contexts file (`DESK_CONTEXTS`, `~/.config/desk/contexts.json`, older `deskd.json`) and picks the context for a repo. |
| `lib/tab-context.mjs` | CLI `desk.sh` calls per tab: resolves the account, writes the MCP deny-list settings file; `--scan` for `--mcp-scan`. |
| `lib/mcp-profiles.mjs` | MCP profile files (`~/.config/desk/mcp/<name>.json`): load, validate, build the deny-list. |
| `lib/signals.mjs` | Tab signals: the Claude Code hooks that draw a session's state as the ring in its tab header, and the settings file that carries them. |
| `lib/claude-bin.mjs` | Finds the `claude` binary and kills its process tree on Windows. |
| `lib/init.mjs`, `lib/init-agent.mjs`, `lib/init-files.mjs` | `desk --init`: the walk-through, Claude's read-only suggestions, and the file-check fallback. |
| `test/` | `node:test` files. `desk.test.mjs` runs the real `desk.sh` against temp repos; `name-rule.mjs` is the shared hygiene matcher (not a test). |
| `README.md` | The user's how-to. `test/readme.test.mjs` pins its sections and checks every option it shows is in `--help`. |

How `desk.sh` and `lib/` talk: [`boundaries/desk-sh-and-lib.md`](boundaries/desk-sh-and-lib.md).

## Docs

| Path | Holds |
|---|---|
| [`conventions/code.md`](conventions/code.md) | bash and Node rules, test traps |
| [`conventions/repo-hygiene.md`](conventions/repo-hygiene.md) | no private names or home paths, and what checks it |
| [`conventions/docs.md`](conventions/docs.md) | where specs and plans go, frontmatter, the governance-gap format |
| [`boundaries/desk-sh-and-lib.md`](boundaries/desk-sh-and-lib.md) | the bash/Node seam |
| `superpowers/specs/` | design specs (`YYYY-MM-DD-<topic>-design.md`) |
| `superpowers/plans/` | execution plans |
| [`../.claude/audit-charter.md`](../.claude/audit-charter.md) | enforcement map and reference implementations, grown from audits only |

## Specs and plans

| Doc | Status |
|---|---|
| `superpowers/specs/2026-12-08-status-doctor-prune-design.md` | approved |
| `superpowers/plans/2026-12-08-status-doctor-prune.md` | approved |
| `superpowers/specs/2026-12-08-prompt-handoff-design.md` | approved |
| `superpowers/plans/2026-12-08-prompt-handoff.md` | approved |
| `superpowers/specs/2026-12-29-in-place-design.md` | approved |
| `superpowers/plans/2026-12-29-in-place.md` | approved |

The design and plan that extracted desk into this repo (2026-12-07) stay in the maintainer's private history:
they name private paths. `docs/plans/` is gitignored for such local-only files.

## Known gaps

- No `docs/architecture/`: slot, lock and tab lifecycles are described only in the `desk.sh` header.
- Status in the table above is typed by hand; nothing generates it yet.
