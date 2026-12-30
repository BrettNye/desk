---
title: desk --in-place (a desk tab in the current terminal)
created: 2026-12-29
status: approved
decided-by: the owner (whole design, and refusing inside a tab that holds a slot, 2026-12-29); calls marked "my call" were proposed by the writer and approved with it
---

# desk --in-place: run a desk tab in the current terminal — design

Small change; one PR. Issue #13.

## Intent

desk slots in terminals other than Windows Terminal, such as the terminal panel of the Claude desktop app
or of VS Code. The slot, lock, account, MCP profile, `desk.setup` and `--prompt` work as in any desk tab.

## Approaches

- Chosen: prepare the slot as usual, `cd` to it and `exec` the same `--hold` command `wt.exe` would run.
  `exec` keeps the pid, so the lock is right, and leaving the shell returns to the one that ran desk.
- Rejected: a second tab side for this mode. It would drift from `--hold`.
- Rejected: running `--hold` as a child. It leaves a desk.sh waiting underneath for no gain.

## Behaviour

- One tab: `ROLE`, `ROLE:NAME`, or a list or group that comes to one. More is refused before any slot exists.
- **Inside a desk tab that holds a slot: refused** (the owner). Nesting works, but hides a held slot; releasing
  the first slot would let another run reset it under the shell that is still in it.
  - The check compares terminals: `DESK_TAB` is alive and its terminal is this one. `DESK_TAB` alone is not
    enough, since an editor started from a desk tab passes it to every terminal in it.
  - A tab of a `--no-worktree` role holds no slot, so it is allowed there.
- With `--here`: refused (my call). The new shell would take the lock from the one it returns to.
- Without a terminal on stdin and stdout: refused (my call). The shell would end at once.
- `--print` prepares the worktree and shows the `cd … && bash desk.sh --hold …` line. It takes over no terminal,
  so the two terminal checks do not apply (my call).
- No tab title or colour: only `wt.exe` sets those. One line names the slot and says that `exit` returns.
- `--hold` drops the MCP profile and signals settings, and the `claude` function that carries them, inherited
  from another desk tab. Otherwise a tab without a profile would run on that tab's.
- `--doctor`: a missing `wt.exe` is a warning (my call), since `--in-place` works without it.

## Known limit

In cmd, Ctrl+C while desk is still starting can make cmd ask `Terminate batch job (Y/N)?` when the shell ends.

## Not in scope

A Claude Code mod that opens the desktop app's terminal tabs; opening desktop app sessions with
`claude --desktop`.
