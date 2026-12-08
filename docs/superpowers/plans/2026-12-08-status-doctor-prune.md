---
title: desk richer --status, --doctor, prune reasons — plan
created: 2026-12-08
status: approved
spec: docs/superpowers/specs/2026-12-08-status-doctor-prune-design.md
---

# desk: richer --status, --doctor, prune reasons — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `--status` shows slot, branch, ahead/behind base and clean/dirty; `--prune` says why each removal is safe; a new read-only `desk --doctor` checks the machine and the repo.

**Architecture:** `--status` and the prune reasons stay in `desk.sh`, reusing `worktrees`, `holder`, `base_ref` and `keep_reason`. The doctor's checks live in a new pure module `lib/doctor.mjs` (its file system, PATH and git lookups are passed in, so it unit-tests without a real machine); `desk.sh --doctor` gathers settings and hands them to it, like `--init` does with `lib/init.mjs`.

**Tech Stack:** Git Bash (`desk.sh`, `set -euo pipefail`), Node 22 ESM, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-08-status-doctor-prune-design.md`

## Global Constraints

- Branch `feat/status-doctor` off `main`; one PR.
- Shipped files must pass `test/shipped-files.test.mjs`: no person, employer or real home folder in any code, test or README text (use `someone` in example paths).
- Everything added is read-only: `--status` and `--doctor` never fetch, write or remove anything.
- Keep/remove rules of `--prune` do not change; only their reason is printed.
- Full `npm test` exits 0 at the end of every task.

## Review Focus

1. **`set -e` on a missing base:** a repo with no origin and no `desk.base` (`base_ref` echoes `HEAD`), or a `desk.base` that does not resolve. `--status` must still print every row, with `?` for ahead/behind, and exit 0. Test in Task 1.
2. **A registered worktree whose folder was deleted:** `--status` prints `missing` for it and goes on. Test in Task 1.
3. **`--doctor` outside a git repo:** runs the machine checks only, no `not a git repo` death. Test in Task 4.
4. **Windows Terminal settings with comments and trailing commas** (WT writes JSONC): the profile check must not JSON.parse it. Test in Task 3.
5. **Detached slot at base** (a fresh `desk feature` slot, the common case) in `--prune`: reason reads `detached, held by <ref>`, not blank. Test in Task 2.

---

### Task 1: Richer --status

**Files:**
- Modify: `desk.sh` (the `if [[ $status ]]` block, ~line 506; header usage comment)
- Modify: `README.md` (`## Cleaning up`)
- Test: `test/desk.test.mjs` (replace the existing `--status marks held worktrees…` test)

**Interfaces:**
- Consumes: `worktrees`, `holder WT`, `base_ref`, `$main` (existing in `desk.sh`).
- Produces: nothing other tasks use.

Row format, one per worktree in `worktrees` order (main checkout included):
`printf '%-5s %-7s %-14s %-24s %-9s %s\n' open|free PID|- SLOT BRANCH AHEADBEHIND STATE`
- SLOT: `basename` of the worktree path. BRANCH: `git symbolic-ref -q --short HEAD`, else `(detached)`.
- AHEADBEHIND: `+A -B` from `git -C WT rev-list --left-right --count HEAD...BASE` (left = ahead); `?` when the base does not resolve or rev-list fails. Guard every git call with `|| true` / `if`, since `set -e` is on.
- STATE: `clean` or `dirty` (`git status --porcelain` non-empty). A path that does not exist prints `missing` in place of BRANCH and the columns after it.
- Footer: `last fetch: N min ago` from the mtime of `$main/.git/FETCH_HEAD` (use `stat -c %Y`; show minutes under 120, else hours, else days), or `last fetch: never`.
- No `fetch_once` call.

- [ ] **Step 1: Write the failing tests** in `test/desk.test.mjs`

```js
test('--status shows slot, branch, ahead/behind, state and the open tab', async () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug', 'feature:topic').code, 0);
  git(join(pool, 'topic'), 'commit', '-q', '--allow-empty', '-m', 'one');
  writeFileSync(join(pool, 'bug1', 'scratch.txt'), 'x\n');
  const { pid, stop } = await liveBash();
  try {
    lock(join(pool, 'bug1'), pid);
    const r = desk(repo, '--status');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, new RegExp(`^open  ${pid}\\s+bug1\\s+\\(detached\\)\\s+\\+0 -0\\s+dirty$`, 'm'));
    assert.match(r.out, /^free  -\s+topic\s+topic\s+\+1 -0\s+clean$/m);
    assert.match(r.out, /^free  -\s+app\s+trunk\s+\+0 -0\s+clean$/m);
    assert.match(r.out, /^last fetch: /m);
  } finally {
    stop();
  }
});

test('--status prints ? when the base does not resolve, and missing for a deleted folder', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug', 'spec').code, 0);
  git(repo, 'config', 'desk.base', 'origin/nope');
  rmSync(join(pool, 'spec1'), { recursive: true, force: true });
  const r = desk(repo, '--status');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^free  -\s+bug1\s+\(detached\)\s+\?\s+clean$/m);
  assert.match(r.out, /^free  -\s+spec1\s+missing$/m);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test --test-name-pattern="--status" test/desk.test.mjs`
Expected: FAIL (old rows have no slot/branch columns).

- [ ] **Step 3: Implement the new rows and footer** in the `--status` block of `desk.sh`, per the format above. Update the header usage line to `--status   slots with branch, commits ahead/behind base, clean/dirty`.

- [ ] **Step 4: Run to verify they pass**

Run: `node --test --test-name-pattern="--status" test/desk.test.mjs`
Expected: PASS

- [ ] **Step 5: Update README `## Cleaning up`:** show a two-row `--status` example and one sentence each on ahead/behind (against `desk.base` or the default branch, as of the last fetch; `--status` does not fetch) and `missing`.

- [ ] **Step 6: Full suite** — Run: `npm test`; Expected: exit 0.

- [ ] **Step 7: Commit**

```bash
git add desk.sh test/desk.test.mjs README.md
git commit -m "feat(status): show branch, ahead/behind base and clean/dirty per slot"
```

---

### Task 2: --prune says why removal is safe

**Files:**
- Modify: `desk.sh` (`keep_reason` ~line 474, prune listing ~line 540-560)
- Modify: `README.md` (`## Cleaning up`, the `--prune` paragraph)
- Test: `test/desk.test.mjs` (prune tests)

**Interfaces:**
- Consumes: `keep_reason`, `unsafe`, `$base` (prune block).
- Produces: new `safe_reason WT` in `desk.sh`: prints why worktree WT may go. Called only for worktrees `keep_reason` cleared, or forced ones.

`safe_reason WT` returns the first that applies:
- path does not exist → `folder gone`
- detached → `detached, held by <first ref>` from `for-each-ref --contains HEAD refs/heads refs/remotes` (prefer the base ref when it is in the list)
- branch is an ancestor of `$base` → `merged into <base>`
- another ref holds its tip (the same loop as `keep_reason`) → `held by <refname:short>`
- `git cherry` shows no `+` → `merged into <base> (cherry-picked)`

Extract the "another ref holds it" loop into one helper `other_holder BRANCH` (prints the first such ref) and call it from both `keep_reason` and `safe_reason`, so the rule lives once. A forced removal that `keep_reason` would have kept prints `removed by --force (<keep reason>)`.

Listing line: `  <path>  (and branch b)  — <reason>` (branch part only when the branch goes too).

- [ ] **Step 1: Write the failing tests**

```js
test('--prune lists why each removal is safe', () => {
  const { repo } = pruneFixture();
  const r = desk(repo, '--prune', '--yes');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /spec1 +— detached, held by origin\/trunk$/m);
  assert.match(r.out, /done +\(and branch done\) +— merged into origin\/trunk$/m);
});

test('a forced removal says it was forced and what it overrode', () => {
  const { repo } = pruneFixture();
  const r = desk(repo, '--prune', '--yes', '--force', 'wip');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /wip +— removed by --force \(branch wip is not merged\)$/m);
});
```

In the existing test `a branch whose upstream is gone is pruned when another ref still holds its commits`, add:
`assert.match(r.out, /— held by origin\/archive\/shipped$/m);`

- [ ] **Step 2: Run to verify they fail**

Run: `node --test --test-name-pattern="prune|forced|upstream" test/desk.test.mjs`
Expected: the three new assertions FAIL; the rest PASS.

- [ ] **Step 3: Implement `other_holder` and `safe_reason`, and print the reason** in the listing loop.

- [ ] **Step 4: Run to verify they pass** — same command; Expected: PASS.

- [ ] **Step 5: README:** add one sentence to the `--prune` paragraph: each line says why it is safe (merged into the base, held by another ref, or forced).

- [ ] **Step 6: Full suite** — `npm test`; exit 0.

- [ ] **Step 7: Commit**

```bash
git add desk.sh test/desk.test.mjs README.md
git commit -m "feat(prune): say why each removal is safe"
```

---

### Task 3: lib/doctor.mjs, the checks

**Files:**
- Create: `lib/doctor.mjs`
- Test: `test/doctor.test.mjs`

**Interfaces:**
- Consumes: `contextsPath`, `loadContexts` from `lib/contexts.mjs`; `loadProfile` from `lib/mcp-profiles.mjs`.
- Produces:
  - `export function runChecks(input, deps) -> Array<{ level: 'ok'|'warn'|'FAIL', check: string, detail: string }>`
  - `export function format(results) -> string` (one line each: `${level.padEnd(4)}  ${check}  ${detail}`)
  - `export async function main(argv, env = process.env, io = { out: process.stdout })` → exit code `results.some(r => r.level === 'FAIL') ? 1 : 0`.
  - `input`: `{ env, home, nodeVersion, mcpDir, roleProfiles: [[role, profile], ...], wtProfile: string|null, repo: null | { main, base, copies: string[], mcp: string|null } }`
  - `deps`: `{ which(cmd) -> string|null, exists(path) -> bool, readText(path) -> string, git(cwd, ...args) -> { code, out } }`
  - `main` argv: `--mcp-dir D --wt-profile-file F --role ROLE=PROFILE (repeatable) [--repo MAIN --base REF --copy PATH (repeatable) --mcp NAME]`; it builds `input`/`deps` from the real machine (`which` via `spawnSync('where', [cmd])`).

Checks, in this order, with these `check` names:
| check | level on failure | rule |
|---|---|---|
| `git` | FAIL | `which('git')` |
| `wt.exe` | FAIL | `which('wt')` |
| `node` | FAIL | major of `nodeVersion` ≥ 22 |
| `claude` | warn | `which('claude')` |
| `contexts` | FAIL | `loadContexts` throws → FAIL with its message; no file → ok `none`; else ok with the path |
| `account <ctx>` | FAIL | one per context with an account: `exists(account)` |
| `mcp profile <name>` | FAIL | one per distinct profile in `roleProfiles` (+ `repo.mcp`): `loadProfile({ dir: mcpDir, context: null, name })` does not throw |
| `wt profile` | warn | only when `wtProfile` set: settings file = `env.DESK_WT_SETTINGS` if set, else the first existing of `%LOCALAPPDATA%/Packages/Microsoft.WindowsTerminal_8wekyb3d8bbwe/LocalState/settings.json`, `…WindowsTerminalPreview_8wekyb3d8bbwe…`, `%LOCALAPPDATA%/Microsoft/Windows Terminal/settings.json`; none found → warn `settings.json not found`; text lacks `"name"\s*:\s*"<escaped name>"` → warn `no profile named <name>`. Never JSON.parse it. |
| `desk.base` | FAIL | repo only: `git(main, 'rev-parse', '-q', '--verify', base + '^{commit}').code === 0` |
| `desk.copy <path>` | warn | repo only, one per copy: `exists(main + '/' + path)` |

- [ ] **Step 1: Write the failing tests** in `test/doctor.test.mjs`, with a `fakeDeps({ on = ['git','wt','claude'], files = {} })` helper (files maps path → text; `exists` true for keys; `git` returns `{ code: files.__base ? 0 : 1 }`). Tests:
  - `all present gives only ok lines` — every result `level === 'ok'`, and checks include `git`, `wt.exe`, `node`, `claude`, `contexts`.
  - `missing wt is FAIL, missing claude is warn` — `on: ['git']`: `wt.exe` FAIL, `claude` warn.
  - `node 20 is FAIL` — `nodeVersion: 'v20.11.0'`.
  - `a context whose account folder is missing is FAIL` — contexts file text `{"contexts":[{"name":"work","paths":["~/w"],"account":"~/.claude-work"}]}` at `env.DESK_CONTEXTS`; result `account work` FAIL.
  - `a role naming a missing MCP profile is FAIL` — `roleProfiles: [['review','tools']]`, `mcpDir` empty temp dir; `mcp profile tools` FAIL. (Use a real temp dir for `mcpDir`, since `loadProfile` reads the disk.)
  - `the WT profile is found in JSONC settings` — `env.DESK_WT_SETTINGS` points at text `{ // c\n "profiles": { "list": [ { "name": "Git Bash", }, ], }, }`; `wtProfile: 'Git Bash'` → ok; `wtProfile: 'Ubuntu'` → warn.
  - `repo checks: bad base FAIL, missing copy warn` — `repo: { main: '/r', base: 'origin/nope', copies: ['.env'], mcp: null }`.
  - `main exits 1 on a FAIL and 0 otherwise` — via `runChecks` results fed to the exit rule; `format` pads levels so columns line up.

- [ ] **Step 2: Run to verify they fail**

Run: `node --test test/doctor.test.mjs`
Expected: FAIL, `Cannot find module '../lib/doctor.mjs'`.

- [ ] **Step 3: Implement `lib/doctor.mjs`** to the table above.

- [ ] **Step 4: Run to verify they pass** — `node --test test/doctor.test.mjs`; PASS.

- [ ] **Step 5: Full suite** — `npm test`; exit 0.

- [ ] **Step 6: Commit**

```bash
git add lib/doctor.mjs test/doctor.test.mjs
git commit -m "feat(doctor): checks for tools, contexts, MCP profiles, WT profile and repo settings"
```

---

### Task 4: desk --doctor, wiring and docs

**Files:**
- Modify: `desk.sh` (option parsing; a `--doctor` block placed after `main`/`pool` are set, before `--status`; header usage)
- Modify: `README.md` (new `## desk --doctor` section after `## desk --init`; `## Troubleshooting` opens with "Run `desk --doctor` first.")
- Modify: `test/readme.test.mjs` (`HEADINGS` gains `'## desk --doctor'` after `'## desk --init'`, the test name says eleven sections; the option list gains `'--doctor'`)
- Test: `test/desk.test.mjs`

**Interfaces:**
- Consumes: `main(argv)` and its argv contract from Task 3; `setting`, `base_ref`, `MCP[]`, `MCP_DIR`, `WT_PROFILE_FILE`, `wt_profile` in `desk.sh`.
- Produces: `desk --doctor` exit 0 (no FAIL) / 1 (any FAIL).

`desk.sh` builds the argv: `--mcp-dir`, `--wt-profile-file`, one `--role r=p` per `MCP[r]`, and when `$main` is set `--repo $(cygpath -m "$main") --base "$(base_ref)"`, one `--copy` per `desk.copy`, `--mcp "$(setting mcp)"` when non-empty. Then `exec node lib/doctor.mjs …` the way `--init` does. Do not call `need_repo`. `lib/doctor.mjs` runs `main(process.argv.slice(2))` when it is the entry module.

- [ ] **Step 1: Write the failing tests** in `test/desk.test.mjs`

```js
test('--doctor checks the repo and exits 1 when its base does not resolve', () => {
  const { repo } = fixture();
  let r = desk(repo, '--doctor');
  assert.match(r.out, /^ok +desk\.base/m);
  assert.match(r.out, /^ok +git/m);
  git(repo, 'config', 'desk.base', 'origin/nope');
  r = desk(repo, '--doctor');
  assert.equal(r.code, 1);
  assert.match(r.out, /^FAIL +desk\.base/m);
});

test('--doctor outside a repo runs the machine checks only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-norepo-'));
  roots.push(dir);
  const r = desk(dir, '--doctor');
  assert.doesNotMatch(r.err, /not a git repo/);
  assert.match(r.out, /^\w+ +git/m);
  assert.doesNotMatch(r.out, /desk\.base/);
});
```

(The machine may lack `wt.exe` in CI, so assert on specific lines, not on exit 0, in the first run.)

- [ ] **Step 2: Run to verify they fail**

Run: `node --test --test-name-pattern="--doctor" test/desk.test.mjs`
Expected: FAIL, `desk: unknown option --doctor`.

- [ ] **Step 3: Implement** the `--doctor` option and block in `desk.sh`; header usage line `desk.sh [--repo PATH] --doctor     check tools, accounts, MCP profiles and this repo's settings`.

- [ ] **Step 4: Run to verify they pass** — same command; PASS.

- [ ] **Step 5: README and readme test:** add `## desk --doctor` (what it checks, ok/warn/FAIL, exit code, read-only) and the Troubleshooting pointer; update `test/readme.test.mjs` as listed.

- [ ] **Step 6: Full suite** — `npm test`; exit 0.

- [ ] **Step 7: Hand check** in a real repo from Git Bash and from PowerShell: `desk --status`, `desk --doctor`, `desk --print feature` still works. Paste the output into the PR.

- [ ] **Step 8: Commit**

```bash
git add desk.sh test/desk.test.mjs test/readme.test.mjs README.md lib/doctor.mjs
git commit -m "feat(doctor): add desk --doctor"
```
