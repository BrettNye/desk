# Docs

| Rule | Enforced by |
|---|---|
| Specs go in `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`, plans in `docs/superpowers/plans/`. Both are committed. | prose only |
| Frontmatter `status` records a **decision** only: `proposed`, `approved`, `waiting`, `superseded`, `abandoned`. Progress (planned, executing, shipped) is derived from git and the plan, never typed. | prose only (no generator yet; see `docs/map.md` known gaps) |
| A spec records who decided what: the owner's decisions as theirs, the writer's as "my call". | prose only |
| `CLAUDE.md` holds only confirmed rules; proposals live in specs. | prose only |
| A new doc gets a line in `docs/map.md`. | prose only |
| `README.md` is for users, `CLAUDE.md` and `docs/` for people working on desk. User-facing behaviour is described in the README and the `desk.sh` header, not in `docs/`. | `test/readme.test.mjs` pins the README's sections |

When nothing governs a case, say so in this form and proceed on the precedent found:

```
GOVERNANCE GAP
No convention, charter entry, boundary doc or canonical precedent
appears to govern <X>.
Observed in code: <pattern Y>, at <file:line>, status <canonical /
consistent / incidental / legacy>.
Proposed rule: <one sentence>.     Status: PROPOSED — needs approval.
Enforce by: <check / hook / none yet>.
Proceeding on <Y> as precedent; this does not make it authoritative.
```
