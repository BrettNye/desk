---
title: desk prompt handoff (--prompt, --prompt-file, --here)
created: 2026-12-08
status: approved
decided-by: the owner (handoff, refuse multi-tab, --here, 2026-12-08); other calls marked "my call"
---

# desk: start a tab's Claude on a prompt (handoff) — design

Small change; one PR.

## Intent

Hand work from one Claude session to a new one without retyping: desk opens the tab
and starts `claude "<brief>"` in it, so the new session begins on the brief instead of
at a bare shell. Two uses:

- **Parallel handoff:** from a session, spin a piece of work off into its own slot.
- **Fresh context in place:** a session in feature1 has grown long; continue in
  feature1 in a new session, then close the old tab.

## Approaches

- Chosen: the prompt travels as a file. desk copies it to a prompts folder and passes
  `prompt=FILE` as one more `--hold` token, like `account=` and `mcp=`. The tab runs
  `claude` with the file's text.
- Rejected: the prompt text on the `wt.exe` command line. `wt` splits on `;`, and the
  text crosses cmd, wt and bash quoting.
- Rejected: one prompt per tab, or the same prompt to every tab. A handoff is one
  brief to one session (the owner: refuse multi-tab runs).
- Rejected: a flag choosing "new worktree vs same worktree". `ROLE` and `ROLE:NAME`
  already pick the worktree; only the same-worktree takeover needed something new
  (`--here`).

## Behaviour

### --prompt TEXT / --prompt-file FILE

- Either one, not both. Works with `ROLE`, `ROLE:NAME`, `--group` and `--here`.
- Refused when the run would open more than one tab. Refused when the file is missing
  or the text, or the file, is empty.
- desk copies the brief to `~/.config/desk/prompts/<random>.md` (or `$DESK_PROMPTS`),
  so the source file can change or go away at once.
- `--print` shows `prompt <file>` in the tab's note line.

### In the tab (--hold prompt=FILE)

After lock, account, MCP function and setup, as now:

- exec an interactive bash with a temporary rc file in place of `exec bash -il`. The
  rc loads the login profile as `bash -il` would, then reads and deletes the prompt
  file and runs `claude "<brief>"` (through the tab's `claude` function, so the MCP
  profile applies). When Claude exits, the user is at the shell, as now.
- `exec` keeps the pid, so the lock stays valid.
- `MSYS_NO_PATHCONV=1` for that one run, so a brief starting with `/skill` is not
  rewritten into a Windows path.
- An unreadable prompt file: a `desk:` warning and a plain shell.

### --here

`desk --here [--prompt-file FILE | --prompt TEXT]` opens a new tab on the worktree the
caller is in, with the caller's role (`DESK_ROLE`), and the new tab takes over the
slot's lock.

- Each tab exports `DESK_TAB=<its pid>` in `--hold`. `--here` is allowed without
  `--force` only when the slot's live holder is that pid (the tab you run it from).
  Another live tab holding it: refused, as today. Correction found in review: `--here`
  runs only from a desk tab; with no `DESK_ROLE` it dies, `--force` or not, as there is
  no role to fall back to. From a tab opened before this change (`DESK_ROLE` set, no
  `DESK_TAB`), or when another open tab holds the worktree, it needs `--force`.
- No role arguments with `--here`. No setup run (not a fresh slot), no checkout or
  reset of the worktree: uncommitted work stays.
- The old tab is left alone; the user closes it.

## Not in scope

- A handoff skill that writes the brief and calls desk (a later step).
- Branch-only parallel work for very large repos without worktrees (separate idea).

## Tests (test/desk.test.mjs)

- Flag errors: both flags, empty text, missing file, multi-tab run, `--here` with
  role args.
- `--print` carries `prompt=` in the `--hold` tokens and the note line; the copied
  file holds the brief.
- `--hold prompt=FILE` with a stub `claude` on PATH: stub receives the brief, the file
  is deleted, the interactive shell still runs; a `/skill` brief arrives unconverted.
- `--here`: allowed when `DESK_TAB` matches the holder, refused for another live
  holder, `--force` needed outside a desk tab; no checkout happens.
- README and `--help` sections.
