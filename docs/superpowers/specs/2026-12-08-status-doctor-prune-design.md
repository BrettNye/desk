---
title: desk richer --status, --doctor, prune reasons
created: 2026-12-08
status: approved
decided-by: the owner (scope and the three parts, 2026-12-08); other calls marked "my call"
---

# desk: richer --status, --doctor, prune reasons — design

Small change; one PR.

## Intent

Three read-only improvements to the launcher. `--status` is used every day, and
`--doctor` answers the setup questions new users ask.
The launcher stays a launcher: no workflow, task or forge features.

## Approaches

- Chosen: extend `desk.sh` in place, reusing its existing helpers (`worktrees`, `holder`,
  `base_ref`, `setting`, `keep_reason`) and the existing `lib/*.mjs` loaders for the
  contexts and MCP profile checks.
- Rejected: a separate Node `status`/`doctor` module. Duplicates the git and lock logic
  that already lives in bash.
- Rejected: fetching in `--status`. Slow, and fails when the forge is unreachable
  (seen 2026-12-07). A `--fetch` flag can come later if wanted. My call; the owner kept it.

## 1. Richer --status

One row per worktree, main checkout included:

```
open  48120  feature1  feat/status-columns   +3 -12  dirty
free  -      feature2  (detached)            +0 -4   clean
free  -      main      main                  +0 -0   clean
```

- Columns: open/free, holder pid, slot name (worktree folder basename), branch or
  `(detached)`, ahead/behind `base_ref` (`git rev-list --left-right --count base...HEAD`),
  clean/dirty (`git status --porcelain`).
- Branch name is the task identity. No task-ID field.
- No fetch. A footer gives the age of the last fetch (mtime of the main repo's
  `FETCH_HEAD`), or "never fetched".
- A missing worktree folder (registered but gone) prints `missing` instead of the
  git columns.

## 2. desk --doctor

Read-only. One line per check: `ok`, `warn` or `FAIL`, then the check and a detail.
Exits 1 if any check FAILs, else 0.

Machine checks:
- `git` on PATH (FAIL), `wt.exe` on PATH (FAIL), Node 22+ (FAIL), `claude` on PATH (warn).
- Contexts file (the one desk would use: DESK_CONTEXTS, ~/.config/desk/contexts.json,
  DESKD_CONFIG): parses (FAIL), each account folder exists (FAIL). No file: ok.
- Each role's MCP profile exists and parses (FAIL).
- Saved WT profile name, if set, appears in Windows Terminal's settings.json (warn;
  warn too if the settings file cannot be found).

Repo checks, only when run inside a repo:
- `base_ref` resolves to a commit (FAIL).
- Each `desk.copy` path exists in the main checkout (warn).
- `desk.mcp`, if set non-empty, names a profile that exists and parses (FAIL).

## 3. --prune says why removal is safe

Each listed row gains a reason, e.g.
`  <path>  (and branch b)  — merged into origin/main` or `— held by origin/release-2`.
Other reasons: `detached, commits held by <ref>`, `removed by --force`, `folder gone`.
Keep/remove rules are unchanged: only the reason is surfaced (keep_reason or a sibling
reports the holding ref instead of returning silently).

## Tests and docs

New cases in `test/desk.test.mjs` for each part; full `npm test` exits 0. README:
update Cleaning up (status columns, prune reasons) and add a `desk --doctor` section,
pointing Troubleshooting at it. Header usage comment in `desk.sh` updated.

## Non-goals

`--all`, session presets, parking, GitLab/MR state, environment drift, process lists.

## Left to the builder

Column widths, exact wording of doctor detail text, how the WT settings.json path is
found (packaged and unpackaged locations).
