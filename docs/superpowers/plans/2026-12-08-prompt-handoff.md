---
title: desk prompt handoff — plan
created: 2026-12-08
status: approved
spec: docs/superpowers/specs/2026-12-08-prompt-handoff-design.md
---

# Prompt handoff (--prompt, --prompt-file, --here) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** desk can open a tab whose Claude session starts on a given brief, in a new slot or (`--here`) in the caller's own worktree.

**Architecture:** All in `desk.sh`. The brief is copied to a prompts folder and reaches the tab as a `prompt=FILE` token of `--hold`, like `account=`/`mcp=`. `--hold` then execs an interactive bash whose rc file loads the login profile and runs `claude "<brief>"`. `--here` reuses the normal tab-building loop with the worktree fixed to the caller's toplevel and the role from `DESK_ROLE`; each tab exports `DESK_TAB=$$` so desk can tell the caller's own lock from another tab's.

**Tech Stack:** bash (Git for Windows), node:test.

**Spec:** `docs/superpowers/specs/2026-12-08-prompt-handoff-design.md`

## Global Constraints

- Work on branch `feat/prompt-handoff` off `main`; one PR.
- Commit with the repo's local git identity; conventional prefixes with a scope (`feat(prompt): …`), body says why.
- Line numbers in this plan predate the `--status`/`--doctor` work on `main`; locate code by the content quoted, not the number.
- The prompt text never goes on the `wt.exe` command line; only the copied file's path does, as `prompt=$(cygpath -m FILE)`.
- Prompts folder: `$DESK_PROMPTS`, else `~/.config/desk/prompts`. Tests always set `DESK_PROMPTS` (add it to `deskEnv`), so no test writes the real folder.
- A prompt run opens exactly one tab; anything else dies before any worktree is created.
- Shipped text passes `test/name-rule.mjs` (no personal names or home paths; use `C:\Users\someone`).
- Run the suite with `npm test`; it must stay green after every task.

## Review Focus

1. A brief containing `;`, quotes, `$(...)`, newlines: must reach claude byte-for-byte, never expanded or split. Test in Task 2 uses such a brief.
2. A brief starting with `/` (a skill): `MSYS_NO_PATHCONV=1` must be set for the claude call. Task 2 test asserts the stub sees it.
3. `--prompt` with a multi-tab spec (`feature**`, a group, two roles) must fail with no slot created. Task 1 test checks the pool stays absent.
4. `--here` in a worktree held by a *different* live tab must refuse without `--force`, even when `DESK_ROLE` is set. Task 3 test.
5. `--here` must not checkout, reset, copy into or run setup in the worktree: uncommitted files and HEAD unchanged. Task 3 test.

---

### Task 1: `--prompt` / `--prompt-file` on the launching side

**Files:**
- Modify: `desk.sh` (option parsing at `:222-248`; validation right after `specs=("${expanded[@]}")` at `:575`; token and note in the tab loop at `:697-713`)
- Test: `test/desk.test.mjs`

**Interfaces:**
- Produces: `--hold` token `prompt=<mixed-path file>` appended after `mcp=` (last token). Note line gains ` · prompt <file>`. Variables `prompt_text`, `prompt_file` (option values), `prompt_copy` (copied file, unix path).

- [ ] **Step 1: Write the failing tests** (add `DESK_PROMPTS: PROMPTS` to `deskEnv`, with `const PROMPTS = join(dirname(ROLES), 'prompts')`)

```js
test('--prompt copies the brief and hands the tab its file', () => {
  const { repo } = fixture();
  const brief = 'fix it; say "hi" $(nope)\nline two';
  const r = desk(repo, '--print', '--prompt', brief, 'bug');
  assert.equal(r.code, 0, r.err);
  const m = r.out.match(/--hold bug \S+ \S+ lock prompt=(\S+)/);
  assert.ok(m, r.out);
  assert.equal(readFileSync(m[1], 'utf8'), brief);
  assert.match(r.out, /tab bug: .* · prompt /);
});

test('--prompt-file copies the file, so the source can change at once', () => {
  const { root, repo } = fixture();
  const src = join(root, 'brief.md');
  writeFileSync(src, '/review the branch\n');
  const r = desk(repo, '--print', '--prompt-file', src, 'bug:named');
  assert.equal(r.code, 0, r.err);
  writeFileSync(src, 'changed');
  const file = r.out.match(/prompt=(\S+)/)[1];
  assert.equal(readFileSync(file, 'utf8'), '/review the branch\n');
});

test('a prompt run that would open several tabs fails before any slot exists', () => {
  const { repo, pool } = fixture();
  for (const roles of [['feature**'], ['bug', 'review']]) {
    const r = desk(repo, '--print', '--prompt', 'x', ...roles);
    assert.equal(r.code, 1);
    assert.match(r.err, /--prompt opens one tab/);
  }
  assert.ok(!existsSync(pool));
});

test('prompt flags refuse an empty brief, a missing file and both at once', () => {
  const { root, repo } = fixture();
  assert.match(desk(repo, '--print', '--prompt', '', 'bug').err, /--prompt is empty/);
  assert.match(desk(repo, '--print', '--prompt-file', join(root, 'nope.md'), 'bug').err, /no such prompt file/);
  writeFileSync(join(root, 'empty.md'), '');
  assert.match(desk(repo, '--print', '--prompt-file', join(root, 'empty.md'), 'bug').err, /prompt file .* is empty/);
  writeFileSync(join(root, 'b.md'), 'x');
  assert.match(desk(repo, '--print', '--prompt', 'x', '--prompt-file', join(root, 'b.md'), 'bug').err,
    /either --prompt or --prompt-file/);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test --test-name-pattern="prompt" test/desk.test.mjs`
Expected: FAIL (`unknown option --prompt`).

- [ ] **Step 3: Implement**

Parsing: `--prompt) prompt_set=1; prompt_text=${2?--prompt needs text}; shift 2 ;;` and `--prompt-file) prompt_file=${2:?--prompt-file needs a path}; shift 2 ;;`. Validate both-set and empty/missing right after parsing (exact messages: `use either --prompt or --prompt-file`, `--prompt is empty`, `no such prompt file: FILE`, `prompt file FILE is empty`). After `specs=("${expanded[@]}")`: if a prompt was given and `${#specs[@]} != 1`, die `--prompt opens one tab; this run opens N`. Then copy: `mkdir -p "$PROMPTS"; prompt_copy=$(mktemp "$PROMPTS/XXXXXXXX.md")`, write with `printf '%s'` (text) or `cp` (file). In the loop, after the `mcp=` token: `[[ $prompt_copy ]] && hold+=("prompt=$(cygpath -m "$prompt_copy")")`, and append ` · prompt $(cygpath -m "$prompt_copy")` to the note. Document both flags in the header comment's usage lines.

- [ ] **Step 4: Run to verify they pass, then the whole suite**

Run: `npm test` — Expected: all pass.

- [ ] **Step 5: Commit** `feat: --prompt and --prompt-file hand a brief to the new tab`

---

### Task 2: the tab starts claude on the brief

**Files:**
- Modify: `desk.sh` `--hold` block (`:107-187`): token loop, final `exec`
- Test: `test/desk.test.mjs`

**Interfaces:**
- Consumes: `prompt=FILE` token from Task 1.
- Produces: in a prompt tab, `claude "<brief>"` runs once (through the tab's `claude` function when an MCP profile is set), then the interactive shell.

- [ ] **Step 1: Write the failing test**

```js
// A stub claude on PATH that records its first argument and MSYS_NO_PATHCONV.
function stubClaude(root) {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nprintf "%s" "$1" > "$STUB_OUT"; echo "conv=$MSYS_NO_PATHCONV" >> "$STUB_OUT.env"\n');
  return bin;
}

test('--hold prompt= runs claude on the brief once, deletes the file, then opens the shell', () => {
  const { root, repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  const bin = stubClaude(root);
  const brief = '/review; "q" $(x)\nsecond';
  const file = join(root, 'p.md');
  writeFileSync(file, brief);
  const out = join(root, 'stub.out');
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'bug', '#E67E22', '#111111', 'lock', `prompt=${file}`],
    { cwd: join(pool, 'bug1'), encoding: 'utf8', input: 'echo "shell role=$DESK_ROLE"\n',
      env: { ...process.env, PATH: `${bin};${process.env.PATH}`, STUB_OUT: out } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(out, 'utf8'), brief);
  assert.match(readFileSync(`${out}.env`, 'utf8'), /^conv=1$/m);
  assert.ok(!existsSync(file));
  assert.match(r.stdout, /shell role=bug/);
});

test('--hold with an unreadable prompt file warns and still opens the shell', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-norepo-'));
  roots.push(dir);
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'question', '#A54DFF', '#FFFFFF', `prompt=${join(dir, 'gone.md')}`],
    { cwd: dir, encoding: 'utf8', input: 'echo "role=$DESK_ROLE"\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /desk: prompt file .* unreadable/);
  assert.match(r.stdout, /role=question/);
});
```

(If PATH from node needs `;` vs `:` handling, the implementer adjusts the stub PATH form; the assertions stay.)

- [ ] **Step 2: Run to verify they fail**

Run: `node --test --test-name-pattern="prompt=|unreadable prompt" test/desk.test.mjs`
Expected: FAIL (stub never called).

- [ ] **Step 3: Implement**

Token loop: `prompt=*) hold_prompt=${tok#prompt=} ;;`. At the end, keep `exec bash -il` when no prompt. With a prompt: export `DESK_PROMPT_FILE`, write a temp rc file (`mktemp`) and `exec bash --rcfile "$rc" -i`. The rc file, written with a quoted heredoc so nothing expands at write time:
- sources `/etc/profile`, then the first existing of `~/.bash_profile`, `~/.bash_login`, `~/.profile` (what `bash -il` reads);
- deletes itself;
- if `$DESK_PROMPT_FILE` is readable: read it exactly with `IFS= read -r -d '' p < "$DESK_PROMPT_FILE" || true` (not `$(<file)`, which strips trailing newlines); delete the file; run `MSYS_NO_PATHCONV=1 claude "$p"`;
- else `echo "desk: prompt file $DESK_PROMPT_FILE is unreadable; no claude started" >&2`;
- unsets its own variables.
Update the `--hold` comment block to list `prompt=FILE`.

- [ ] **Step 4: Run the suite**

Run: `npm test` — Expected: all pass.

- [ ] **Step 5: Commit** `feat: a prompt tab starts claude on its brief, then the shell`

---

### Task 3: `--here` takes over the caller's worktree

**Files:**
- Modify: `desk.sh` (`--hold`: `export DESK_TAB=$$` beside `DESK_ROLE`; parsing: `--here) here=1; shift ;;`; resolution before `expand`; tab loop branch)
- Test: `test/desk.test.mjs`

**Interfaces:**
- Consumes: `holder DIR` (prints live holder pid), `DESK_ROLE`, `DESK_TAB`.
- Produces: `desk --here [--prompt…|--prompt-file…] [--force] [--print]`.

- [ ] **Step 1: Write the failing tests**

```js
test('--hold exports DESK_TAB as the pid it writes to the lock', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  const wt = join(pool, 'bug1');
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'bug', '#E67E22', '#111111', 'lock'],
    { cwd: wt, encoding: 'utf8', input: 'echo "tab=$DESK_TAB"\n' });
  const gitDir = git(wt, 'rev-parse', '--path-format=absolute', '--git-dir');
  assert.equal(r.stdout.match(/tab=(\d+)/)[1], readFileSync(join(gitDir, 'desk.lock'), 'utf8').trim());
});

test('--here reopens the caller\'s own worktree on a prompt, untouched', async () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  const wt = join(pool, 'bug1');
  writeFileSync(join(wt, 'wip.txt'), 'unsaved');
  const head = git(wt, 'rev-parse', 'HEAD');
  const { pid, stop } = await liveBash();
  try {
    lock(wt, pid);
    const r = deskWith({ DESK_ROLE: 'bug', DESK_TAB: pid }, wt, '--print', '--here', '--prompt', 'carry on');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /--hold bug \S+ \S+ lock prompt=/);
    assert.match(r.out, /-d \S*bug1 /);
    assert.match(r.out, /--title bug:\\ bug1 /);
    assert.doesNotMatch(r.out, / setup( |$)/);
    assert.equal(readFileSync(join(wt, 'wip.txt'), 'utf8'), 'unsaved');
    assert.equal(git(wt, 'rev-parse', 'HEAD'), head);
  } finally { stop(); }
});

test('--here refuses a worktree another live tab holds, unless --force', async () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  const wt = join(pool, 'bug1');
  const { pid, stop } = await liveBash();
  try {
    lock(wt, pid);
    for (const env of [{ DESK_ROLE: 'bug', DESK_TAB: '1' }, { DESK_ROLE: 'bug' }]) {
      const r = deskWith(env, wt, '--print', '--here');
      assert.equal(r.code, 1);
      assert.match(r.err, /held by another tab .*--force/);
    }
    assert.equal(deskWith({ DESK_ROLE: 'bug' }, wt, '--print', '--here', '--force').code, 0);
  } finally { stop(); }
});

test('--here needs a desk tab and takes no roles', () => {
  const { repo } = fixture();
  assert.match(deskWith({ DESK_ROLE: '' }, repo, '--print', '--here').err, /--here runs from a desk tab/);
  assert.match(deskWith({ DESK_ROLE: 'bug' }, repo, '--print', '--here', 'bug').err, /--here takes no roles/);
});
```

- [ ] **Step 2: Run to verify they fail**

Run: `node --test --test-name-pattern="here|DESK_TAB" test/desk.test.mjs`
Expected: FAIL.

- [ ] **Step 3: Implement**

Before `for s in "${specs[@]}"; do expand …`: when `here` is set — die `--here takes no roles` if specs or `--group` were given; die `--here runs from a desk tab (DESK_ROLE is unset)` if `DESK_ROLE` is empty; `here_dir=$(git -C "$repo" rev-parse --show-toplevel)` (die `--here runs inside a git worktree` on failure), as a unix path via `upath`; `h=$(holder "$here_dir")`; if `h` is set, `h != ${DESK_TAB:-}` and no `--force`, die `$here_dir is held by another tab (pid $h); --force to take it over`; then `specs=("$DESK_ROLE")`. In the tab loop, a first branch `if [[ $here ]]` sets `dir=$here_dir`, `title="$role: $(basename "$here_dir")"`, keeps `lock` unless the role is `NOWT`, and skips `copy_in`, setup and any git checkout (the claimed/copy_in/setup block runs only for the non-here branches). Header comment: describe `--here` and `DESK_TAB`.

- [ ] **Step 4: Run the suite**

Run: `npm test` — Expected: all pass.

- [ ] **Step 5: Commit** `feat: --here hands the caller's worktree to a fresh session`

---

### Task 4: README and help

**Files:**
- Modify: `README.md` (new section `## Starting a tab on a prompt`, after `## Roles and groups`), `desk.sh` header usage lines, `test/readme.test.mjs` (`HEADINGS` gains the section in that position; the option list in "every option the README shows appears in --help" gains `--prompt`, `--prompt-file`, `--here`)

- [ ] **Step 1: Update the readme test first** (HEADINGS and option list) and run `node --test test/readme.test.mjs` — Expected: FAIL.

- [ ] **Step 2: Write the section.** Plain short sentences like the rest of the README. Cover: `desk feature --prompt-file brief.md` starts Claude on the brief in a new slot; `--prompt "text"` for a short one; one tab only; `desk feature:NAME --prompt-file …` for a named worktree; git can't check out a branch already checked out elsewhere, so a parallel handoff names a new branch; commit first if the brief needs your changes; `desk --here --prompt-file brief.md` continues in the same worktree in a fresh session, then close the old tab; `--here` from a tab desk did not open, or one opened before this version, needs `--force`. The README test name counts the sections ("eleven"): make it twelve.

- [ ] **Step 3: Run** `npm test` — Expected: all pass.

- [ ] **Step 4: Commit** `docs: README section for prompt handoff and --here`
