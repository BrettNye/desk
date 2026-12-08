# Repo hygiene

desk is public, so no tracked file may leak a person, an employer or a machine.

| Rule | Enforced by |
|---|---|
| No person's name, employer name or real home folder path in any tracked file except `LICENSE`. Example paths use `someone`. The repo's own clone URL is allowed. | `test/shipped-files.test.mjs` with the matcher in `test/name-rule.mjs` |
| Specs and plans are scanned like everything else. A doc that must name a private path stays out of the repo (`docs/plans/` is gitignored for that). | the same test |
| The matcher's own words are built from pieces (`'Bre' + 'tt'`) so the test file does not match itself. | prose only |

Trap: the matcher is substring-based, so a forbidden word inside another word (an identifier, a URL) still
fails. Rename rather than add an exception.
