# desk.sh and lib/

`desk.sh` owns the command line, git and worktrees, tab locks and Windows Terminal. `lib/*.mjs` owns anything
that parses JSON or needs Node: contexts, MCP profiles, the account per tab, `--init`.

| Rule | Enforced by |
|---|---|
| Values cross from bash to Node through argv and the environment, never spliced into `node -e` source. A path or name with a quote must not become code. | prose only (`check_profile` in `desk.sh` is the reference) |
| Paths handed to Node are `cygpath -m` form. | prose only |
| A `lib/` CLI reports to the user as `desk: <message>` on stderr and exits non-zero only on a real failure; warnings leave the tab opening. | prose only |
| `lib/` modules do not call back into `desk.sh`, and do not import each other in a cycle. | prose only |
| Settings files a tab needs (MCP deny-lists) are written under `~/.config/desk`, never into the user's repo. | prose only |
