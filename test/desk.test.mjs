import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = fileURLToPath(new URL('../desk.sh', import.meta.url));
const BASH = process.env.DESK_BASH ?? 'C:\\Program Files\\Git\\bin\\bash.exe';
const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

// A repo with an origin whose default branch is "trunk", so the test proves
// the base ref comes from origin/HEAD rather than a guessed main or master.
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'desk-'));
  roots.push(root);
  const origin = join(root, 'origin.git');
  const repo = join(root, 'app');
  git(root, 'init', '-q', '--bare', '-b', 'trunk', origin);
  git(root, 'clone', '-q', origin, repo);
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(repo, 'push', '-q', 'origin', 'trunk');
  git(repo, 'remote', 'set-head', 'origin', 'trunk');
  return { root, repo, pool: join(root, 'app.desk') };
}

// Every run gets a roles file of its own, so no test reads or writes the
// real ~/.config/desk/roles.
const ROLES = join(mkdtempSync(join(tmpdir(), 'desk-roles-')), 'roles');
const GROUPS = join(dirname(ROLES), 'groups');
const PROMPTS = join(dirname(ROLES), 'prompts');
roots.push(dirname(ROLES));
// Every --hold run, whatever env it is given, registers its tab here, not in ~/.config/desk/tabs.
process.env.DESK_TABS_DIR = join(dirname(ROLES), 'tabs');
// Nor the account of the shell running the tests: a test sets these itself when it needs them.
delete process.env.CLAUDE_CONFIG_DIR;
delete process.env.DESK_ACCOUNT;
// Nor whether the runner itself sits in a desk tab.
delete process.env.DESK_ROLE;
delete process.env.DESK_TAB;
// Nor the real deskd.json or MCP directory: these name files that never exist.
const NO_DESKD = join(dirname(ROLES), 'no-deskd.json');
const NO_MCP = join(dirname(ROLES), 'no-mcp');
const NO_CONTEXTS = join(dirname(ROLES), 'no-contexts.json');
const NO_SIGNALS = join(dirname(ROLES), 'no-signals.json');
const NO_WT = join(dirname(ROLES), 'no-wt-profile');

// The environment of a desk.sh run: no contexts file (a set DESK_CONTEXTS is final, so neither home
// file is read), the roles, groups and MCP directory of this run, then `extra`.
function deskEnv(extra = {}) {
  return { ...process.env, DESK_ROLES: ROLES, DESK_GROUPS: GROUPS, DESKD_CONFIG: NO_DESKD,
    DESK_MCP_DIR: NO_MCP, DESK_CONTEXTS: NO_CONTEXTS, DESK_WT_PROFILE_FILE: NO_WT,
    DESK_PROMPTS: PROMPTS, DESK_SIGNALS_FILE: NO_SIGNALS, ...extra };
}

function deskWith(extra, repo, ...args) {
  const r = spawnSync(BASH, [SCRIPT, '--repo', repo, ...args], { encoding: 'utf8', env: deskEnv(extra) });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function desk(repo, ...args) {
  return deskWith({}, repo, ...args);
}

function lock(worktree, pid) {
  const gitDir = git(worktree, 'rev-parse', '--path-format=absolute', '--git-dir');
  writeFileSync(join(gitDir, 'desk.lock'), `${pid}\n`);
}

// A live bash that prints its own (MSYS) pid. It waits on sleep rather than
// exec-ing it (long enough for a slow machine), so the holder's bash check passes, and kills sleep when stopped
// so no orphan holds the pipe open. Stop it by MSYS pid, not the Windows wrapper.
async function liveBash() {
  const child = spawn(BASH, ['-c', 'echo $$; sleep 600 & trap "kill $!" TERM; wait']);
  const pid = await new Promise((resolve) => child.stdout.once('data', (d) => resolve(d.toString().trim())));
  return { pid, stop: () => spawnSync(BASH, ['-c', `kill ${pid}`]) };
}

test('bare roles take consecutive default slots at the origin default branch', () => {
  const { repo, pool } = fixture();
  const r = desk(repo, '--print', 'bug', 'bug', 'review');
  assert.equal(r.code, 0, r.err);
  for (const slot of ['bug1', 'bug2', 'review1']) assert.ok(existsSync(join(pool, slot, '.git')), slot);
  assert.equal(git(join(pool, 'bug1'), 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'origin/trunk'));
  assert.match(r.out, /--title bug --tabColor \\#E67E22/);
  assert.match(r.out, /--title bug\\ 2 --tabColor \\#E67E22/);
  assert.match(r.out, /--title review --tabColor \\#27AE60/);
  assert.match(r.out, /wt\.exe -w app new-tab/);
  assert.match(r.out, /--hold bug \\#E67E22 \\#111111 lock/);
});

test('an unknown role fails and names the known ones', () => {
  const { repo } = fixture();
  const r = desk(repo, '--print', 'bogus');
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown role 'bogus'.*review/);
});

test('a slot held by a live tab is skipped; a dead holder frees it', async () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  const { pid, stop } = await liveBash();
  try {
    lock(join(pool, 'bug1'), pid);
    let r = desk(repo, '--print', 'bug');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /app\.desk\\\\bug2/);

    lock(join(pool, 'bug1'), 999999);
    r = desk(repo, '--print', 'bug');
    assert.match(r.out, /app\.desk\\\\bug1/);
  } finally {
    stop();
  }
});

test('a named slot held by a live tab is refused unless forced', async () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'feature:invoice-export').code, 0);
  assert.equal(git(join(pool, 'invoice-export'), 'branch', '--show-current'), 'invoice-export');
  const { pid, stop } = await liveBash();
  try {
    lock(join(pool, 'invoice-export'), pid);
    let r = desk(repo, '--print', 'feature:invoice-export');
    assert.equal(r.code, 1);
    assert.match(r.err, /invoice-export is already open/);

    r = desk(repo, '--print', '--force', 'feature:invoice-export');
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /--title feature:\\ invoice-export/);
  } finally {
    stop();
  }
});

test('a name matches an existing worktree by its path suffix', () => {
  const { root, repo } = fixture();
  const elsewhere = join(repo, 'worktrees', 'feature', 'derived-doc');
  git(repo, 'worktree', 'add', '-q', '-b', 'feature/derived-doc', elsewhere);
  const r = desk(repo, '--print', 'review:feature/derived-doc');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /worktrees\\\\feature\\\\derived-doc/);
  assert.ok(!existsSync(join(root, 'app.desk', 'feature')));
});

test('the same name twice in one run is refused', () => {
  const { repo } = fixture();
  const r = desk(repo, '--print', 'bug:x', 'review:x');
  assert.equal(r.code, 1);
  assert.match(r.err, /x is already open in a tab in this run/);
});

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

test('--hold writes its own pid to the worktree lock and exports the role', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  const wt = join(pool, 'bug1');
  // The interactive shell exec'd by --hold runs this, then exits at EOF.
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'bug', '#E67E22', '#111111', 'lock'],
    { cwd: wt, encoding: 'utf8', input: 'echo "role=$DESK_ROLE color=$DESK_COLOR text=$DESK_TEXT"\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /role=bug color=#E67E22 text=#111111/);
  const gitDir = git(wt, 'rev-parse', '--path-format=absolute', '--git-dir');
  assert.match(readFileSync(join(gitDir, 'desk.lock'), 'utf8'), /^\d+\n$/);
});

test('--hold drops the launching Claude session markers but keeps CLAUDE_CONFIG_DIR', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-norepo-'));
  roots.push(dir);
  const env = { ...process.env, CLAUDECODE: '1', CLAUDE_PID: '42', CLAUDE_CODE_CHILD_SESSION: '1',
    CLAUDE_CODE_SESSION_ID: 'abc', CLAUDE_CONFIG_DIR: 'C:/cfg' };
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'question', '#A54DFF'], { cwd: dir, encoding: 'utf8', env,
    input: 'echo "left=[$CLAUDECODE$CLAUDE_PID$CLAUDE_CODE_CHILD_SESSION$CLAUDE_CODE_SESSION_ID] cfg=$CLAUDE_CONFIG_DIR"\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /left=\[\] cfg=C:\/cfg/);
});

test('--hold without lock touches no git state, so it runs outside a repo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-norepo-'));
  roots.push(dir);
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'question', '#A54DFF'],
    { cwd: dir, encoding: 'utf8', input: 'echo "role=$DESK_ROLE"\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /role=question/);
});

// Moves origin/trunk forward by one commit, as a merged MR would.
function advanceOrigin(repo) {
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'upstream moved');
  git(repo, 'push', '-q', 'origin', 'HEAD:trunk');
  git(repo, 'reset', '-q', '--hard', 'HEAD~1');
}

test('a clean free slot is moved to the freshly fetched default branch', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  advanceOrigin(repo);
  const r = desk(repo, '--print', 'bug');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /app\.desk\\\\bug1/);
  const tip = git(repo, 'ls-remote', 'origin', 'trunk').split(/\s/)[0];
  assert.equal(git(join(pool, 'bug1'), 'rev-parse', 'HEAD'), tip);
});

test('a free slot with uncommitted changes is skipped, not reset', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  writeFileSync(join(pool, 'bug1', 'wip.txt'), 'half done\n');
  const r = desk(repo, '--print', 'bug');
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /skipping bug1: uncommitted changes/);
  assert.match(r.out, /app\.desk\\\\bug2/);
  assert.ok(existsSync(join(pool, 'bug1', 'wip.txt')));
});

test('a free slot with commits on no branch is skipped, not reset', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  git(join(pool, 'bug1'), 'commit', '-q', '--allow-empty', '-m', 'detached work');
  const kept = git(join(pool, 'bug1'), 'rev-parse', 'HEAD');
  const r = desk(repo, '--print', 'bug');
  assert.match(r.err, /skipping bug1: commits on no branch/);
  assert.equal(git(join(pool, 'bug1'), 'rev-parse', 'HEAD'), kept);
});

// spec1: clean at base. bug1: dirty. done: merged branch. wip: unmerged
// branch. shipped: pushed, then its remote branch deleted, with its commit on
// no other ref. A deleted remote branch does not prove the work was merged, so
// only spec1 and done are safe to remove.
function pruneFixture() {
  const f = fixture();
  const { repo, pool } = f;
  assert.equal(desk(repo, '--print', 'spec', 'bug', 'feature:done', 'feature:wip', 'feature:shipped').code, 0);
  writeFileSync(join(pool, 'bug1', 'wip.txt'), 'half done\n');
  git(join(pool, 'wip'), 'commit', '-q', '--allow-empty', '-m', 'unmerged');
  const shipped = join(pool, 'shipped');
  git(shipped, 'commit', '-q', '--allow-empty', '-m', 'squashed upstream');
  git(shipped, 'push', '-q', '-u', 'origin', 'shipped');
  git(repo, 'push', '-q', 'origin', '--delete', 'shipped');
  return f;
}

const branches = (repo) => git(repo, 'branch', '--format=%(refname:short)').split('\n');

test('--prune removes only closed, clean, safe worktrees and their branches', () => {
  const { repo, pool } = pruneFixture();
  const r = desk(repo, '--prune', '--yes');
  assert.equal(r.code, 0, r.err);
  for (const gone of ['spec1', 'done']) assert.ok(!existsSync(join(pool, gone)), gone);
  for (const kept of ['bug1', 'wip', 'shipped']) assert.ok(existsSync(join(pool, kept)), kept);
  assert.deepEqual(branches(repo).sort(), ['shipped', 'trunk', 'wip']);
  assert.match(r.out, /pruned 2/);
});

test('a branch whose upstream is gone is kept when no other ref holds its commits', () => {
  const { repo, pool } = pruneFixture();
  const r = desk(repo, '--prune', '--yes', 'shipped');
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /keeping .*shipped: branch shipped is not merged/);
  assert.ok(existsSync(join(pool, 'shipped')));
  assert.ok(branches(repo).includes('shipped'));
});

test('a pushed branch that is not merged is kept, since only its own upstream holds it', () => {
  const { repo, pool } = pruneFixture();
  git(join(pool, 'wip'), 'push', '-q', '-u', 'origin', 'wip');
  const r = desk(repo, '--prune', '--yes', 'wip');
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /keeping .*wip: branch wip is not merged/);
  assert.ok(existsSync(join(pool, 'wip')));
  assert.ok(branches(repo).includes('wip'));
});

test('a branch whose upstream is gone is pruned when another ref still holds its commits', () => {
  const { repo, pool } = pruneFixture();
  // The same commit survives on another remote branch, so the work is provably kept.
  git(join(pool, 'shipped'), 'push', '-q', 'origin', 'shipped:refs/heads/archive/shipped');
  git(repo, 'fetch', '-q', 'origin');
  const r = desk(repo, '--prune', '--yes', 'shipped');
  assert.equal(r.code, 0, r.err);
  assert.ok(!existsSync(join(pool, 'shipped')));
  assert.ok(!branches(repo).includes('shipped'));
  assert.match(r.out, /— held by origin\/archive\/shipped$/m);
});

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

test('--prune leaves a worktree open in a tab alone', async () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'spec').code, 0);
  const { pid, stop } = await liveBash();
  try {
    lock(join(pool, 'spec1'), pid);
    const r = desk(repo, '--prune', '--yes', 'spec1');
    assert.match(r.err, /keeping \S+spec1: open in a tab/);
    assert.ok(existsSync(join(pool, 'spec1')));
  } finally {
    stop();
  }
});

test('--prune without --yes off a terminal removes nothing', () => {
  const { repo, pool } = pruneFixture();
  const r = desk(repo, '--prune');
  assert.equal(r.code, 1);
  assert.match(r.err, /rerun with --yes/);
  assert.ok(existsSync(join(pool, 'spec1')));
});

test('--prune by name keeps unsafe work unless forced, and never deletes its branch', () => {
  const { repo, pool } = pruneFixture();
  let r = desk(repo, '--prune', '--yes', 'wip');
  assert.match(r.err, /keeping \S+wip: branch wip is not merged/);
  assert.match(r.out, /nothing to prune/);
  assert.ok(existsSync(join(pool, 'wip')));

  r = desk(repo, '--prune', '--yes', '--force', 'wip', 'bug1');
  assert.equal(r.code, 0, r.err);
  assert.ok(!existsSync(join(pool, 'wip')));
  assert.ok(!existsSync(join(pool, 'bug1')));
  assert.ok(branches(repo).includes('wip'));
  assert.ok(existsSync(join(pool, 'spec1')), 'named targets narrow the sweep');
});

test('--prune rejects a name that matches no worktree', () => {
  const { repo } = fixture();
  const r = desk(repo, '--prune', '--yes', 'nope');
  assert.equal(r.code, 1);
  assert.match(r.err, /no worktree matches 'nope'/);
});

test('desk.base and desk.pool in repo config override the defaults', () => {
  const { root, repo } = fixture();
  git(repo, 'checkout', '-q', '-b', 'architect');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'ahead of trunk');
  git(repo, 'push', '-q', 'origin', 'architect');
  git(repo, 'config', 'desk.base', 'origin/architect');
  git(repo, 'config', 'desk.pool', 'worktrees/feature');

  const r = desk(repo, '--print', 'bug');
  assert.equal(r.code, 0, r.err);
  const slot = join(repo, 'worktrees', 'feature', 'bug1');
  assert.equal(git(slot, 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'origin/architect'));
  assert.ok(!existsSync(join(root, 'app.desk')));

  // Prune judges "merged" against desk.base, so a slot at architect is safe.
  const p = desk(repo, '--prune', '--yes');
  assert.equal(p.code, 0, p.err);
  assert.ok(!existsSync(slot));
});

test('desk.prefix.ROLE prefixes a slash-free name; a name with a slash is the branch', () => {
  const { repo, pool } = fixture();
  git(repo, 'config', 'desk.prefix.bug', 'fix/');
  // A prefixed branch already on origin is checked out, not created afresh.
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/heads/fix/CRE-3');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'local only');

  const r = desk(repo, '--print', 'bug:CRE-1', 'bug:hotfix/x', 'review:CRE-2', 'bug:CRE-3');
  assert.equal(r.code, 0, r.err);
  const branch = (wt) => git(wt, 'branch', '--show-current');
  assert.equal(branch(join(pool, 'CRE-1')), 'fix/CRE-1');
  assert.equal(branch(join(pool, 'hotfix', 'x')), 'hotfix/x');
  assert.equal(branch(join(pool, 'CRE-2')), 'CRE-2', 'a role with no prefix takes NAME as is');
  assert.equal(git(join(pool, 'CRE-3'), 'rev-parse', 'HEAD'), git(repo, 'rev-parse', 'origin/fix/CRE-3'));
  assert.match(r.out, /--title bug:\\ CRE-1 /);

  // Reopening by the short name finds the worktree rather than making another.
  const again = desk(repo, '--print', 'bug:CRE-1');
  assert.equal(again.code, 0, again.err);
  assert.ok(!branches(repo).includes('CRE-1'));
});

test('desk.copy files reach every slot that lacks them and never overwrite one', () => {
  const { repo, pool } = fixture();
  mkdirSync(join(repo, 'apps', 'api'), { recursive: true });
  writeFileSync(join(repo, 'apps', 'api', 'local.conf'), 'from main\n');
  // As in a real repo, the copied files are ignored, so a slot stays clean.
  writeFileSync(join(repo, '.git', 'info', 'exclude'), 'apps/api/local.conf\nmissing.conf\n');
  git(repo, 'config', '--add', 'desk.copy', 'apps/api/local.conf');
  git(repo, 'config', '--add', 'desk.copy', 'missing.conf');

  let r = desk(repo, '--print', 'bug', 'feature:named');
  assert.equal(r.code, 0, r.err);
  const copy = join(pool, 'bug1', 'apps', 'api', 'local.conf');
  assert.equal(readFileSync(copy, 'utf8'), 'from main\n');
  assert.equal(readFileSync(join(pool, 'named', 'apps', 'api', 'local.conf'), 'utf8'), 'from main\n');
  assert.match(r.err, /desk\.copy: missing\.conf is not in the main checkout/);

  writeFileSync(copy, 'edited in the slot\n');
  r = desk(repo, '--print', 'bug');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /app\.desk\\\\bug1/, 'the copied file leaves the slot reusable');
  assert.equal(readFileSync(copy, 'utf8'), 'edited in the slot\n');
});

test('desk.setup marks only newly created slots for setup in their tab', () => {
  const { repo } = fixture();
  let r = desk(repo, '--print', 'bug');
  assert.doesNotMatch(r.out, /setup/, 'no desk.setup, no setup flag');

  git(repo, 'config', 'desk.setup', 'pnpm install');
  r = desk(repo, '--print', 'bug', 'bug', 'feature:named');
  assert.equal(r.code, 0, r.err);
  const holds = r.out.match(/--hold \S+ \S+ \S+ lock( setup)?/g);
  assert.deepEqual(holds.map((h) => h.endsWith('setup')), [false, true, true],
    'reused bug1 is not set up again; new bug2 and named are');
});

test('--hold setup runs desk.setup in the slot first, and a failure still opens the shell', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  const wt = join(pool, 'bug1');
  git(repo, 'config', 'desk.setup', 'echo installed > setup.out; exit 3');
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'bug', '#E67E22', '#111111', 'lock', 'setup'],
    { cwd: wt, encoding: 'utf8', input: 'echo "shell role=$DESK_ROLE"\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(wt, 'setup.out'), 'utf8'), 'installed\n');
  assert.match(r.stdout, /desk: setting up: echo installed/);
  assert.match(r.stderr, /desk: setup exited 3; the shell opens anyway/);
  assert.match(r.stdout, /shell role=bug/);
});

const roles = () => (existsSync(ROLES) ? readFileSync(ROLES, 'utf8') : '');
const resetRoles = () => rmSync(ROLES, { force: true });

test('--register adds a role with a normalised colour, usable at once', () => {
  resetRoles();
  const { repo } = fixture();
  let r = desk(repo, '--register', 'triage', '--color', '1abc9c');
  assert.equal(r.code, 0, r.err);
  assert.equal(roles(), 'triage #1ABC9C\n');
  assert.equal(r.err, '', 'a readable colour draws no warning');

  r = desk(repo, '--print', 'triage');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /--title triage --tabColor \\#1ABC9C/);
  assert.match(r.out, /app\.desk\\\\triage1/);
});

test('re-registering replaces the line; registering a built-in recolours it', () => {
  resetRoles();
  const { repo } = fixture();
  desk(repo, '--register', 'triage', '--color', '#111111');
  desk(repo, '--register', 'triage', '--color', '#1ABC9C');
  desk(repo, '--register', 'bug', '--color', 'ff8800');
  assert.equal(roles(), 'triage #1ABC9C\nbug #FF8800\n');
  assert.match(desk(repo, '--print', 'bug').out, /--tabColor \\#FF8800/);

  const r = desk(repo, '--unregister', 'bug');
  assert.match(r.out, /back to its built-in colour/);
  assert.match(desk(repo, '--print', 'bug').out, /--tabColor \\#E67E22/);
});

test('the role segment gets whichever of white or dark text reads better on it', () => {
  resetRoles();
  const { repo } = fixture();
  desk(repo, '--register', 'deep', '--color', '000080');
  desk(repo, '--register', 'sun', '--color', 'ffff00');
  const r = desk(repo, '--print', 'deep', 'sun', 'spec', 'feature');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /--hold deep \\#000080 \\#FFFFFF lock/);
  assert.match(r.out, /--hold sun \\#FFFF00 \\#111111 lock/);
  assert.match(r.out, /--hold spec \\#8E44AD \\#FFFFFF lock/);
  assert.match(r.out, /--hold feature \\#2E86DE \\#111111 lock/);
});

test('bad names and colours are refused, and nothing is written', () => {
  resetRoles();
  const { repo } = fixture();
  for (const [args, msg] of [
    [['--register', 'Big', '--color', '123456'], /lowercase letters, digits and hyphens/],
    [['--register', 'a:b', '--color', '123456'], /lowercase letters, digits and hyphens/],
    [['--register', 'ok', '--color', 'fff'], /six hex digits/],
    [['--register', 'ok'], /needs --color/],
    [['--unregister', 'spec'], /spec is built in/],
    [['--unregister', 'ghost'], /no registered role 'ghost'/],
  ]) {
    const r = desk(repo, ...args);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.err, msg);
  }
  assert.equal(roles(), '');
});

test('--roles lists built-in and registered roles with their colours', () => {
  resetRoles();
  const { repo } = fixture();
  desk(repo, '--register', 'question', '--color', '7f00ff', '--no-worktree');
  const r = desk(repo, '--roles');
  assert.match(r.out, /^question\s+#7F00FF\s+registered\s+no worktree$/m);
  assert.match(r.out, /^spec\s+#8E44AD\s+built-in\s*$/m);
});

test('a --no-worktree role opens in the main checkout, repeatably, with no slot or lock', () => {
  resetRoles();
  const { repo, pool } = fixture();
  desk(repo, '--register', 'question', '--color', '7f00ff', '--no-worktree');
  const r = desk(repo, '--print', 'question', 'question');
  assert.equal(r.code, 0, r.err);
  assert.equal((r.out.match(/--title question/g) ?? []).length, 2);
  assert.match(r.out, /--title question\\ 2/);
  assert.match(r.out, /-d C:\\\\\S+\\\\app /);
  assert.match(r.out, /--hold question \\#7F00FF \\#FFFFFF /);
  assert.doesNotMatch(r.out, /lock/);
  assert.ok(!existsSync(pool), 'no worktree was made');
  assert.match(desk(repo, '--print', 'question:x').err, /question opens no worktree, so it takes no :NAME/);
});

test('outside a repo only --no-worktree roles open', () => {
  resetRoles();
  const dir = mkdtempSync(join(tmpdir(), 'desk-norepo-'));
  roots.push(dir);
  desk(dir, '--register', 'question', '--color', '7f00ff', '--no-worktree');
  let r = desk(dir, '--print', 'question');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp(`wt\\.exe -w ${dir.split(/[\\/]/).pop()} new-tab`));
  r = desk(dir, '--print', 'bug');
  assert.equal(r.code, 1);
  assert.match(r.err, /not a git repo/);
});

const groups = () => (existsSync(GROUPS) ? readFileSync(GROUPS, 'utf8') : '');
const titles = (out) => [...out.matchAll(/--title (\S+?(?:\\ \d+)?) --tabColor/g)]
  .map((m) => m[1].replace('\\ ', ' '));

test('a role list expands each * into one more tab of that role', () => {
  resetRoles();
  const { repo } = fixture();
  const r = desk(repo, '--print', 'spec,feature**,bug');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(titles(r.out), ['spec', 'feature', 'feature 2', 'feature 3', 'bug']);
});

test('--group --roles saves a group; --group opens it in whatever repo it runs from', () => {
  resetRoles();
  rmSync(GROUPS, { force: true });
  const { repo } = fixture();
  let r = desk(repo, '--group', 'ct', '--roles', 'spec,feature*,bug,review,merge');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /saved group ct: 6 tabs \(spec feature feature bug review merge\)/);
  assert.equal(groups(), 'ct spec,feature*,bug,review,merge\n');

  r = desk(repo, '--print', '--group', 'ct');
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(titles(r.out), ['spec', 'feature', 'feature 2', 'bug', 'review', 'merge']);

  const other = fixture();
  r = desk(other.repo, '--print', '--group', 'ct', 'review');
  assert.deepEqual(titles(r.out), ['spec', 'feature', 'feature 2', 'bug', 'review', 'merge', 'review 2'],
    'extra roles open after the group');
});

test('saving a group again replaces it; --groups lists and --ungroup removes', () => {
  resetRoles();
  rmSync(GROUPS, { force: true });
  const { repo } = fixture();
  desk(repo, '--group', 'ct', '--roles', 'spec');
  desk(repo, '--group', 'solo', '--roles', 'bug');
  desk(repo, '--group', 'ct', '--roles', 'spec, feature**');
  assert.equal(groups(), 'solo bug\nct spec,feature**\n', 'spaces are dropped');
  assert.match(desk(repo, '--groups').out, /^ct\s+spec,feature\*\*$/m);

  let r = desk(repo, '--ungroup', 'solo');
  assert.equal(r.code, 0, r.err);
  assert.equal(groups(), 'ct spec,feature**\n');
  r = desk(repo, '--ungroup', 'solo');
  assert.equal(r.code, 1);
  assert.match(r.err, /no group 'solo'/);
});

test('bad group lists are refused and nothing is saved', () => {
  resetRoles();
  rmSync(GROUPS, { force: true });
  const { repo } = fixture();
  for (const [args, msg] of [
    [['--roles', 'spec,bug'], /needs --group NAME/],
    [['--group', 'Big', '--roles', 'spec'], /lowercase letters, digits and hyphens/],
    [['--group', 'x', '--roles', 'spec,nope'], /unknown role 'nope'/],
    [['--group', 'x', '--roles', 'fea*ture'], /the stars go after the role/],
    [['--group', 'x', '--roles', 'feature:y*'], /a named worktree opens once/],
    [['--group', 'x', '--roles', ',,'], /names no roles/],
    [['--print', '--group', 'ghost'], /no group 'ghost'/],
  ]) {
    const r = desk(repo, ...args);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.err, msg);
  }
  assert.equal(groups(), '');
});

test('--roles on its own still lists the roles', () => {
  resetRoles();
  const { repo } = fixture();
  const r = desk(repo, '--roles');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^spec\s+#8E44AD\s+built-in/m);
});

// ---- MCP profiles on roles ----

function mcpDir(...profiles) {
  const dir = mkdtempSync(join(tmpdir(), 'desk-mcp-'));
  roots.push(dir);
  for (const p of profiles) writeFileSync(join(dir, `${p}.json`), p === 'none' ? '{"keep":[]}' : '{"keep":["tickets*"]}');
  return dir;
}

function deskMcp(dir, repo, ...args) {
  return deskWith({ DESK_MCP_DIR: dir }, repo, ...args);
}

test('--register --mcp records the profile; --roles shows it', () => {
  resetRoles();
  const { repo } = fixture();
  const dir = mcpDir('none', 'tickets');
  const r = deskMcp(dir, repo, '--register', 'triage', '--color', '1abc9c', '--mcp', 'tickets');
  assert.equal(r.code, 0, r.err);
  assert.equal(roles(), 'triage #1ABC9C mcp=tickets\n');
  assert.match(deskMcp(dir, repo, '--roles').out, /^triage\s+#1ABC9C\s+registered\s+mcp=tickets$/m);
});

test('re-registering a known role needs no --color and keeps its colour', () => {
  resetRoles();
  const { repo } = fixture();
  const dir = mcpDir('none', 'tickets');
  const r = deskMcp(dir, repo, '--register', 'review', '--mcp', 'none');
  assert.equal(r.code, 0, r.err);
  assert.match(deskMcp(dir, repo, '--roles').out, /^review\s+#27AE60\s+registered\s+mcp=none$/m);
});

test('re-registering without --mcp keeps the profile; --no-mcp clears it', () => {
  resetRoles();
  const { repo } = fixture();
  const dir = mcpDir('none', 'tickets');
  deskMcp(dir, repo, '--register', 'triage', '--color', '1abc9c', '--mcp', 'tickets');
  deskMcp(dir, repo, '--register', 'triage', '--color', '000080');
  assert.equal(roles(), 'triage #000080 mcp=tickets\n');
  const r = deskMcp(dir, repo, '--register', 'triage', '--no-mcp');
  assert.equal(r.code, 0, r.err);
  assert.equal(roles(), 'triage #000080\n');
});

test('--register --mcp refuses a bad, missing or unreadable profile and writes nothing', () => {
  resetRoles();
  const { repo } = fixture();
  const dir = mcpDir('none');
  writeFileSync(join(dir, 'broken.json'), '{nope');
  for (const [name, msg] of [['ghost', /ghost\.json/], ['broken', /broken\.json/], ['Bad_Name', /lowercase letters/], ['../x', /lowercase letters/]]) {
    const r = deskMcp(dir, repo, '--register', 'triage', '--color', '1abc9c', '--mcp', name);
    assert.equal(r.code, 1, name);
    assert.match(r.err, msg, name);
  }
  assert.equal(roles(), '');
  assert.equal(deskMcp(dir, repo, '--register', 'triage', '--color', '1abc9c', '--mcp', 'none', '--no-mcp').code, 1);
  assert.equal(roles(), '');
});

test('a roles line with no-worktree and mcp= keeps both', () => {
  resetRoles();
  const { repo } = fixture();
  const dir = mcpDir('none', 'tickets');
  writeFileSync(ROLES, 'question #7F00FF no-worktree mcp=tickets\r\nother #111111\n');
  const r = deskMcp(dir, repo, '--roles');
  assert.match(r.out, /^question\s+#7F00FF\s+registered\s+no worktree\s+mcp=tickets$/m);
  deskMcp(dir, repo, '--register', 'other', '--color', '222222');
  assert.match(roles(), /^question #7F00FF no-worktree mcp=tickets\r?\nother #222222\n$/);
  deskMcp(dir, repo, '--register', 'question', '--no-worktree');
  assert.match(roles(), /^other #222222\nquestion #7F00FF no-worktree mcp=tickets\n$/);
});

test('--mcp-profiles lists each profile with the roles using it', () => {
  resetRoles();
  const { repo } = fixture();
  const dir = mcpDir('none', 'tickets', 'unused');
  mkdirSync(join(dir, '.servers'), { recursive: true });
  writeFileSync(join(dir, '.servers', 'x.json'), '{}');
  writeFileSync(ROLES, 'review #27AE60 mcp=none\nbug #E67E22 mcp=none\nspec #8E44AD mcp=gone\n');
  const r = deskMcp(dir, repo, '--mcp-profiles');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^none\s+bug,review$/m);
  assert.match(r.out, /^tickets\s+-$/m);
  assert.match(r.out, /^unused\s+-$/m);
  assert.match(r.out, /^gone \(missing\)\s+spec$/m);
  assert.doesNotMatch(r.out, /servers|x\.json/);
});

test('--mcp-scan runs the helper with --scan for this repo', () => {
  const { repo, root } = fixture();
  const dir = mcpDir();
  const fake = join(root, 'fake.mjs');
  const log = join(root, 'fake.log');
  writeFileSync(fake, [
    "import { appendFileSync } from 'node:fs';",
    "appendFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }) + '\\n');",
    "process.stdout.write('alpha: x - ok\\n');",
  ].join('\n'));
  const cfg = join(root, 'deskd.json');
  writeFileSync(cfg, JSON.stringify({ contexts: [{ name: 'c', paths: [root.replace(/\\/g, '/')], profile: null, color: '#111111' }], repos: [] }));
  const r = spawnSync(BASH, [SCRIPT, '--repo', repo, '--mcp-scan'], {
    encoding: 'utf8',
    env: deskEnv({ DESK_MCP_DIR: dir, DESK_CONTEXTS: cfg,
      DESK_CLAUDE_FAKE: fake, FAKE_LOG: log, HOME: root, USERPROFILE: root }),
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'MCP servers for default in app (1, scanned now):\n  alpha\n');
  const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].argv.slice(0, 2), ['mcp', 'list']);
  assert.equal(calls[0].cwd.replace(/\\/g, '/').toLowerCase(), repo.replace(/\\/g, '/').toLowerCase());
});

test('--mcp-scan outside a repo refuses like other repo commands', () => {
  const dir = mcpDir();
  const plain = mkdtempSync(join(tmpdir(), 'desk-plain-'));
  roots.push(plain);
  const r = deskMcp(dir, plain, '--mcp-scan');
  assert.equal(r.code, 1);
  assert.match(r.err, /not a git repo/);
});

// ---- tabs open on the context's account and the role's MCP profile ----

const SERVERS = 'Checking MCP server health…\n\ntickets-a: x - ok\ntickets-b: y - ok\nslack: z - ok\n';
const slash = (p) => p.replace(/\\/g, '/');

// A fixture repo with profiles tickets (keeps tickets*) and quiet (keeps
// nothing), a contexts.json whose one context, ct, has account .claude-ct and
// covers the fixture root (or, underContext false, only a sibling of it), and
// a fake claude whose `mcp list` prints SERVERS.
function ctxFixture({ underContext = true, profile = true } = {}) {
  const f = fixture();
  const dir = mcpDir('tickets');
  writeFileSync(join(dir, 'quiet.json'), '{"keep":[]}');
  const covered = underContext ? f.root : join(f.root, 'elsewhere');
  mkdirSync(covered, { recursive: true });
  const cfg = join(f.root, 'contexts.json');
  writeFileSync(cfg, JSON.stringify({
    contexts: [{ name: 'ct', paths: [slash(covered)], profile: profile ? slash(join(f.root, '.claude-ct')) : null, color: '#111111' }],
    repos: [],
  }));
  const fake = join(f.root, 'fake-claude.mjs');
  writeFileSync(fake, 'process.stdout.write(process.env.FAKE_LIST);\n');
  const run = (args, env = {}) => {
    const e = deskEnv({ DESK_MCP_DIR: dir, DESK_CONTEXTS: cfg,
      DESK_CLAUDE_FAKE: fake, FAKE_LIST: SERVERS, ...env });
    for (const k of ['CLAUDE_CONFIG_DIR', 'DESK_ACCOUNT']) if (!(k in env)) delete e[k];
    const r = spawnSync(BASH, [SCRIPT, '--repo', f.repo, ...args], { encoding: 'utf8', env: e });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  return { ...f, dir, cfg, run };
}

test("a tab's role profile reaches --hold as mcp= and the context's account as account=", () => {
  resetRoles();
  writeFileSync(ROLES, 'bug #E67E22 mcp=tickets\n');
  const t = ctxFixture();
  const r = t.run(['--print', 'bug']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out,
    /--hold bug \\#E67E22 \\#111111 lock account=\S*\/\.claude-ct mcp=(\S*\/\.settings\/\.claude-ct\/app-[0-9a-f]{8}\/tickets\.json) $/m);
  const file = r.out.match(/ mcp=(\S+) $/m)[1];
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { deniedMcpServers: [{ serverName: 'slack' }] });
});

test('--print shows account, profile, kept and blocked counts per tab', () => {
  resetRoles();
  writeFileSync(ROLES, 'bug #E67E22 mcp=tickets\n');
  const t = ctxFixture();
  writeFileSync(join(t.dir, 'tickets.json'), '{"keep":["tickets*","ghost"]}');
  const r = t.run(['--print', 'bug', 'spec']);
  assert.equal(r.code, 0, r.err);
  const lines = r.out.trimEnd().split('\n');
  assert.equal(lines.length, 3, r.out);
  assert.match(lines[0], /^tab bug: account .*\.claude-ct · mcp tickets \(\d+ kept, \d+ blocked\)/);
  assert.match(lines[0], /\(2 kept, 1 blocked\) · skipped ghost · servers 0d old$/);
  assert.match(lines[1], /^tab spec: account .*\.claude-ct · mcp as configured$/);
  assert.match(lines[2], /^wt\.exe /);
  assert.doesNotMatch(t.run(['bug', '--print']).out.split('\n')[0], /^wt/);
});

test("--print shows the server list's age on a tab with a profile", () => {
  resetRoles();
  writeFileSync(ROLES, 'bug #E67E22 mcp=tickets\n');
  const t = ctxFixture();
  t.run(['--print', 'bug']);
  const acctDir = join(t.dir, '.servers', '.claude-ct');
  const [file] = readdirSync(acctDir);
  const list = JSON.parse(readFileSync(join(acctDir, file), 'utf8'));
  list.scannedAt = new Date(Date.now() - 3.5 * 86400000).toISOString();
  writeFileSync(join(acctDir, file), JSON.stringify(list));
  const r = t.run(['--print', 'bug', 'spec']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^tab bug: .*· mcp tickets \(2 kept, 1 blocked\) · servers 3d old$/m);
  assert.match(r.out, /^tab spec: .*· mcp as configured$/m);
});

test('without --print no tab lines are printed', () => {
  resetRoles();
  const t = ctxFixture();
  // wt.exe must never really run: an exported function stands in for it.
  const r = spawnSync(BASH, ['-c', 'wt.exe() { echo "wt $#"; }; export -f wt.exe; bash "$0" "$@"',
    SCRIPT, '--repo', t.repo, 'spec'], { encoding: 'utf8',
    env: deskEnv({ DESK_MCP_DIR: t.dir, DESK_CONTEXTS: t.cfg }) });
  assert.equal(r.status, 0, r.stderr);
  assert.doesNotMatch(r.stdout, /^tab /m);
  assert.match(r.stdout, /^wt \d+$/m);
});

test('desk.mcp beats the role profile, and an empty desk.mcp turns profiles off', () => {
  resetRoles();
  writeFileSync(ROLES, 'bug #E67E22 mcp=tickets\n');
  const t = ctxFixture();
  git(t.repo, 'config', 'desk.mcp', 'quiet');
  let r = t.run(['--print', 'bug']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^tab bug: account .*\.claude-ct · mcp quiet \(0 kept, 3 blocked\) \(desk\.mcp\) · servers 0d old$/m);
  assert.match(r.out, / mcp=\S*\/quiet\.json $/m);
  assert.doesNotMatch(r.out, /tickets\.json/);

  git(t.repo, 'config', 'desk.mcp', '');
  r = t.run(['--print', 'bug']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^tab bug: account .*\.claude-ct · mcp as configured$/m);
  assert.match(r.out, / account=\S*\.claude-ct $/m);
  assert.doesNotMatch(r.out, / mcp=/);
});

test("an inherited CLAUDE_CONFIG_DIR does not carry its account into a context's repo", () => {
  // desk.sh run from another context's tab, where the tab exported its own account.
  resetRoles();
  writeFileSync(ROLES, 'bug #E67E22 mcp=tickets\n');
  const t = ctxFixture();
  const other = slash(join(t.root, '.claude-other'));
  const r = t.run(['--print', 'bug'], { CLAUDE_CONFIG_DIR: other });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^tab bug: account .*\/\.claude-ct · mcp tickets/m);
  assert.match(r.out, / account=\S*\/\.claude-ct mcp=\S*\/\.settings\/\.claude-ct\/\S*tickets\.json $/m);
  assert.doesNotMatch(r.out, /claude-other/);
  const warns = r.err.split(/\r?\n/).filter((l) => l.includes('ignoring'));
  assert.equal(warns.length, 1, r.err);
  assert.match(warns[0], /^desk: ignoring CLAUDE_CONFIG_DIR=\S*\/\.claude-other from this shell; app belongs to ct \(\S*\/\.claude-ct\)\. Set DESK_ACCOUNT to override\.$/);
});

test('the warning shows even when no tab wants a profile', () => {
  resetRoles();
  const t = ctxFixture();
  const r = t.run(['--print', 'spec'], { CLAUDE_CONFIG_DIR: slash(join(t.root, '.claude-other')) });
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /^desk: ignoring CLAUDE_CONFIG_DIR=/m);
  assert.match(r.out, / account=\S*\/\.claude-ct $/m);
});

test("DESK_ACCOUNT in desk.sh's environment wins over the context", () => {
  resetRoles();
  writeFileSync(ROLES, 'bug #E67E22 mcp=tickets\n');
  const t = ctxFixture();
  const explicit = slash(join(t.root, '.claude-explicit'));
  const r = t.run(['--print', 'bug'], { DESK_ACCOUNT: explicit, CLAUDE_CONFIG_DIR: slash(join(t.root, '.claude-other')) });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^tab bug: account .*\/\.claude-explicit · mcp tickets/m);
  assert.match(r.out, / account=\S*\/\.claude-explicit mcp=\S*\/\.settings\/\.claude-explicit\/\S*tickets\.json $/m);
  assert.doesNotMatch(r.out, /claude-ct|claude-other/);
  assert.doesNotMatch(r.err, /ignoring/);
});

test('a context with no account opens its tabs on the default account, unsetting the inherited one', () => {
  resetRoles();
  writeFileSync(ROLES, 'bug #E67E22 mcp=tickets\n');
  const t = ctxFixture({ profile: false });
  const r = t.run(['--print', 'bug', 'spec'], { CLAUDE_CONFIG_DIR: slash(join(t.root, '.claude-other')) });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^tab bug: account default · mcp tickets/m);
  assert.match(r.out, / lock account= mcp=\S*\/\.settings\/default\/\S*tickets\.json /m);
  assert.match(r.out, /--hold spec \\#8E44AD \\#FFFFFF lock account= $/m);
  assert.match(r.err, /^desk: ignoring CLAUDE_CONFIG_DIR=\S*\/\.claude-other from this shell; app belongs to ct \(default account\)\./m);
});

test('a repo under no context keeps the shell account from CLAUDE_CONFIG_DIR', () => {
  resetRoles();
  const t = ctxFixture({ underContext: false });
  git(t.repo, 'config', 'desk.mcp', 'tickets');
  const shell = slash(join(t.root, '.claude-shell'));
  const r = t.run(['--print', 'bug'], { CLAUDE_CONFIG_DIR: shell });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, / account=\S*\/\.claude-shell mcp=\S*\/\.settings\/\.claude-shell\/\S*tickets\.json $/m);
  assert.doesNotMatch(r.err, /ignoring/);
});

test('a repo under no context opens as today with one warning, but desk.mcp still applies', () => {
  resetRoles();
  const t = ctxFixture({ underContext: false });
  git(t.repo, 'config', 'desk.mcp', 'tickets');
  let r = t.run(['--print', 'bug']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err.split('\n').filter((l) => l.includes('under no context')).length, 1, r.err);
  assert.ok(r.err.split('\n').filter(Boolean).every((l) => l.startsWith('desk: ')), r.err);
  assert.doesNotMatch(r.out, /account=/);
  assert.match(r.out, /^tab bug: account default · mcp tickets \(2 kept, 1 blocked\) \(desk\.mcp\) · servers 0d old$/m);
  assert.match(r.out, /lock mcp=\S*\/\.settings\/default\/\S*tickets\.json $/m);

  git(t.repo, 'config', '--unset', 'desk.mcp');
  r = t.run(['--print', 'bug']);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, '');
  assert.match(r.out, /--hold bug \\#E67E22 \\#111111 lock $/m);
});

test('a role with no profile adds no mcp= token', () => {
  resetRoles();
  const t = ctxFixture();
  const r = t.run(['--print', 'spec']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /--hold spec \\#8E44AD \\#FFFFFF lock account=\S*\.claude-ct $/m);
  assert.doesNotMatch(r.out, / mcp=/);
});

// Runs `desk.sh --hold` with input piped to the held shell, HOME set to an
// empty directory so no user rc file runs, and a fake claude (prints each arg
// as ARG[..]) first on PATH.
function hold(args, input, extraEnv = {}) {
  const home = mkdtempSync(join(tmpdir(), 'desk-hold-'));
  roots.push(home);
  mkdirSync(join(home, 'bin'));
  writeFileSync(join(home, 'bin', 'claude'), '#!/usr/bin/env bash\nprintf \'ARG[%s]\\n\' "$@"\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home };
  delete env.CLAUDE_CONFIG_DIR;
  Object.assign(env, extraEnv);
  const pre = `PATH="$(cygpath -u '${slash(join(home, 'bin'))}'):$PATH"\n`;
  const r = spawnSync(BASH, [SCRIPT, '--hold', ...args], { cwd: home, encoding: 'utf8', env, input: pre + input });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('--hold exports the account and defines claude with the settings file', () => {
  const r = hold(['bug', '#E67E22', '#111111', 'account=C:/acct/.claude-ct', 'mcp=C:/m/tickets.json'],
    'type -t claude; bash -c "type -t claude"; claude --version\necho "cfg=$CLAUDE_CONFIG_DIR set=$DESK_MCP_SETTINGS"\n');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^function\nfunction\nARG\[--settings\]\nARG\[C:\/m\/tickets\.json\]\nARG\[--version\]$/m);
  assert.match(r.out, /^cfg=C:\/acct\/\.claude-ct set=C:\/m\/tickets\.json$/m);
});

test('--hold without account= or mcp= leaves claude and the account alone', () => {
  const r = hold(['bug', '#E67E22', '#111111'], 'type -t claude; echo "cfg=[$CLAUDE_CONFIG_DIR] set=[$DESK_MCP_SETTINGS]"\n');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^file$/m);
  assert.match(r.out, /^cfg=\[\] set=\[\]$/m);
});

test('the claude function passes subcommands and a user --settings through untouched', () => {
  const r = hold(['bug', '#E67E22', '#111111', 'mcp=C:/m/tickets.json'], [
    'echo ==1; claude mcp list',
    'echo ==2; claude --settings x -p hi',
    'echo ==3; claude -p --settings=y',
    'echo ==4; claude auth status',
    '',
  ].join('\n'));
  assert.equal(r.code, 0, r.err);
  const part = (n) => r.out.split(`==${n}\n`)[1].split('==')[0];
  assert.equal(part(1), 'ARG[mcp]\nARG[list]\n');
  assert.equal(part(2), 'ARG[--settings]\nARG[x]\nARG[-p]\nARG[hi]\n');
  assert.equal(part(3), 'ARG[-p]\nARG[--settings=y]\n');
  assert.equal(part(4), 'ARG[auth]\nARG[status]\n');
  assert.equal((r.err.match(/^desk: your --settings replaces this tab's MCP profile$/gm) || []).length, 2, r.err);
});

test('account= and mcp= values with spaces survive --hold', () => {
  // " lock " inside a value must not be read as the lock token (no repo here).
  const r = hold(['bug', '#E67E22', '#111111', 'account=C:/my acct/.claude-ct', 'mcp=C:/x lock y/tickets.json'],
    'echo "cfg=[$CLAUDE_CONFIG_DIR]"; claude --version\n');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^cfg=\[C:\/my acct\/\.claude-ct\]$/m);
  assert.match(r.out, /^ARG\[--settings\]\nARG\[C:\/x lock y\/tickets\.json\]\nARG\[--version\]$/m);
});

// The panel's process view reads the registry; the held shell's parent is the pid written.
function tabsFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'desk-tabs-'));
  roots.push(dir);
  return join(dir, 'tabs');
}
const registered = (dir) => readdirSync(dir).map((n) => [n, readFileSync(join(dir, n), 'utf8')]);

test('--hold registers the tab pid with the account directory name', () => {
  const dir = tabsFixture();
  const r = hold(['bug', '#E67E22', '#111111', 'account=C:/my acct/.claude-ct'], 'echo ok\n', { DESK_TABS_DIR: dir });
  assert.equal(r.code, 0, r.err);
  const files = registered(dir);
  assert.equal(files.length, 1);
  const [name, text] = files[0];
  assert.match(name, /^\d+$/);
  assert.equal(text, `${name} .claude-ct\n`);
});

test('--hold registers default without an account, and a Windows CLAUDE_CONFIG_DIR by its name', () => {
  const dir = tabsFixture();
  assert.equal(hold(['bug', '#E67E22', '#111111'], 'echo ok\n', { DESK_TABS_DIR: dir }).code, 0);
  assert.match(registered(dir)[0][1], /^\d+ default\n$/);
  const dir2 = tabsFixture();
  assert.equal(hold(['bug', '#E67E22', '#111111'], 'echo ok\n', { DESK_TABS_DIR: dir2, CLAUDE_CONFIG_DIR: 'C:\\Users\\b\\.claude-x\\' }).code, 0);
  assert.match(registered(dir2)[0][1], /^\d+ \.claude-x\n$/);
});

test('--hold with an empty account= unsets CLAUDE_CONFIG_DIR and registers default', () => {
  const dir = tabsFixture();
  const r = hold(['bug', '#E67E22', '#111111', 'account='], 'echo "cfg=[$CLAUDE_CONFIG_DIR]"\n',
    { CLAUDE_CONFIG_DIR: 'C:/inherited/.claude-x', DESK_TABS_DIR: dir });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^cfg=\[\]$/m);
  assert.match(registered(dir)[0][1], /^\d+ default\n$/);
});

test('a tab registry that cannot be written never stops the tab', () => {
  const dir = tabsFixture();
  writeFileSync(dir, 'a file, not a directory');
  const r = hold(['bug', '#E67E22', '#111111'], 'echo "role=$DESK_ROLE"\n', { DESK_TABS_DIR: dir });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^role=bug$/m);
  assert.doesNotMatch(r.err, /mkdir|Not a directory|No such file|desk:/);
});

test("a contexts.json alone switches a tab to its context's account", () => {
  resetRoles();
  const { root, repo } = fixture();
  const ctx = join(root, 'contexts.json');
  writeFileSync(ctx, JSON.stringify({ contexts: [{ name: 'w', paths: [slash(root)], account: slash(join(root, 'acct-w')) }] }));
  const r = deskWith({ DESK_CONTEXTS: ctx }, repo, '--print', 'feature');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, / account=\S*acct-w\b/);
});

test('a home contexts.json is read when DESK_CONTEXTS is unset, ahead of DESKD_CONFIG', () => {
  resetRoles();
  const { root, repo } = fixture();
  const home = join(root, 'home');
  mkdirSync(join(home, '.config/desk'), { recursive: true });
  const ctx = join(home, '.config/desk/contexts.json');
  writeFileSync(ctx, JSON.stringify({ contexts: [{ name: 'w', paths: [slash(root)], account: slash(join(root, 'acct-home')) }] }));
  const env = { DESK_CONTEXTS: '', HOME: home, USERPROFILE: home };   // deskEnv keeps DESKD_CONFIG: NO_DESKD
  let r = deskWith(env, repo, '--print', 'feature');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, / account=\S*acct-home\b/);    // rule 2, ahead of a set (missing) DESKD_CONFIG
  rmSync(ctx);
  const cfg = join(root, 'deskd.json');
  writeFileSync(cfg, JSON.stringify({ contexts: [{ name: 'd', paths: [slash(root)], profile: slash(join(root, 'acct-daemon')) }], repos: [] }));
  r = deskWith({ ...env, DESKD_CONFIG: cfg }, repo, '--print', 'feature');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, / account=\S*acct-daemon\b/);  // rule 3: an old daemon config alone still works
});

test('--help prints the whole header', () => {
  const lines = readFileSync(SCRIPT, 'utf8').split(/\r?\n/);
  let end = 2;
  while (end < lines.length && lines[end].startsWith('#')) end++;
  const last = lines[end - 1].replace(/^# ?/, '');
  const r = spawnSync(BASH, [SCRIPT, '--help'], { encoding: 'utf8', env: deskEnv() });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes(last), `missing last header line: ${last}`);
  assert.match(r.stdout, /contexts\.json/);
  assert.doesNotMatch(r.stdout, /deskd/);
  assert.doesNotMatch(r.stdout, /set -euo/);
});

test('with no wt profile set, tabs pass no -p', () => {
  const { repo } = fixture();
  const r = desk(repo, '--print', 'feature');
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, / -p /);
  assert.match(r.out, /new-tab /);
});

test('--wt-profile saves a profile that every tab then uses', () => {
  const { repo } = fixture();
  const file = join(mkdtempSync(join(tmpdir(), 'desk-wtp-')), 'wt-profile');
  roots.push(dirname(file));
  const env = { DESK_WT_PROFILE_FILE: file };
  const s = deskWith(env, repo, '--wt-profile', 'My Bash');
  assert.equal(s.code, 0, s.err);
  assert.equal(readFileSync(file, 'utf8').trim(), 'My Bash');
  const r = deskWith(env, repo, '--print', 'feature', 'bug');
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.split(' -p My\\ Bash ').length - 1, 2, r.out);
});

test('--wt-profile with an empty name clears it', () => {
  const { repo } = fixture();
  const file = join(mkdtempSync(join(tmpdir(), 'desk-wtp-')), 'wt-profile');
  roots.push(dirname(file));
  const env = { DESK_WT_PROFILE_FILE: file };
  assert.equal(deskWith(env, repo, '--wt-profile', 'My Bash').code, 0);
  const c = deskWith(env, repo, '--wt-profile', '');
  assert.equal(c.code, 0, c.err);
  assert.ok(!existsSync(file) || readFileSync(file, 'utf8').trim() === '');
  const r = deskWith(env, repo, '--print', 'feature');
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.out, / -p /);
});

test('--help lists --wt-profile', () => {
  const r = spawnSync(BASH, [SCRIPT, '--help'], { encoding: 'utf8', env: deskEnv() });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /--wt-profile/);
});

test('--doctor checks the repo and exits 1 when its base does not resolve', () => {
  const { repo } = fixture();
  let r = desk(repo, '--doctor');
  assert.match(r.out, /^ok +desk\.base/m, r.err);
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

test('--status prints ? in a repo with no origin and no desk.base, not a slot against itself', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk-local-'));
  roots.push(root);
  const repo = join(root, 'app');
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'trunk');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'user.email', 't@t');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'init');
  assert.equal(desk(repo, '--print', 'feature:topic').code, 0);
  git(join(root, 'app.desk', 'topic'), 'commit', '-q', '--allow-empty', '-m', 'one');
  const r = desk(repo, '--status');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^free  -\s+topic\s+topic\s+\?\s+clean$/m);
});

test('--status counts a fetch run inside a slot as the last fetch', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  rmSync(join(repo, '.git', 'FETCH_HEAD'), { force: true });
  git(join(pool, 'bug1'), 'fetch', '-q', 'origin');
  const r = desk(repo, '--status');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^last fetch: \d+ min ago$/m);
});

test('--prompt copies the brief and hands the tab its file', () => {
  const { repo } = fixture();
  const brief = 'fix it; say "hi" $(nope)\nline two';
  const r = desk(repo, '--print', '--prompt', brief, 'bug');
  assert.equal(r.code, 0, r.err);
  const m = r.out.match(/--hold bug \S+ \S+ lock prompt=(\S+)/);
  assert.ok(m, r.out);
  assert.equal(readFileSync(m[1], 'utf8'), brief);
  assert.match(r.out, /tab bug: .* · prompt /);
  assert.ok(!r.out.includes('fix it'), 'the brief text never rides on the wt command line');
});

test('a prompt run that dies after copying the brief leaves no copy behind', async () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'feature:dup').code, 0);
  const { pid, stop } = await liveBash();
  try {
    lock(join(pool, 'dup'), pid);
    const before = existsSync(PROMPTS) ? readdirSync(PROMPTS) : [];
    const r = desk(repo, '--print', '--prompt', 'x', 'bug:dup');
    assert.equal(r.code, 1);
    assert.match(r.err, /already open/);
    assert.deepEqual(existsSync(PROMPTS) ? readdirSync(PROMPTS) : [], before);
  } finally { stop(); }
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

// A stub claude that records its last argument (the brief), its whole argument list, whether the brief
// file still exists when it runs, and MSYS_NO_PATHCONV, and never reads stdin. The
// user's own profile puts its real claude first on PATH, so the run gets a HOME of its own whose
// .bash_profile puts the stub first: that also proves the rc file sources the profile bash -il reads.
function stubClaude(root) {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  mkdirSync(join(root, 'home'));
  writeFileSync(join(root, 'home', '.bash_profile'), 'PATH="$(cygpath -u "$STUB_BIN"):$PATH"\n');
  writeFileSync(join(bin, 'claude'), '#!/usr/bin/env bash\nprintf "%s" "${@: -1}" > "$STUB_OUT"; printf "%s\\n" "$@" > "$STUB_OUT.args"; echo "conv=$MSYS_NO_PATHCONV" >> "$STUB_OUT.env"; [[ -e $DESK_PROMPT_FILE ]] && echo "file=present" >> "$STUB_OUT.env"; exit 0\n');
  return join(root, 'home');
}

test('--hold prompt= runs claude on the brief once, deletes the file, then opens the shell', () => {
  const { root, repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  const home = stubClaude(root);
  const brief = '/review; "q" $(x)\nsecond\n\n';
  const file = join(root, 'p.md');
  writeFileSync(file, brief);
  const out = join(root, 'stub.out');
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'bug', '#E67E22', '#111111', 'lock', `prompt=${file.replaceAll('\\', '/')}`],
    { cwd: join(pool, 'bug1'), encoding: 'utf8', input: 'echo "shell role=$DESK_ROLE"\n',
      env: { ...process.env, HOME: home, STUB_BIN: join(root, 'bin'), STUB_OUT: out } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(out, 'utf8'), brief);
  assert.match(readFileSync(`${out}.env`, 'utf8'), /^conv=1$/m);
  assert.match(readFileSync(`${out}.env`, 'utf8'), /^file=present$/m, 'the brief file outlives the start of claude');
  assert.ok(!existsSync(file));
  assert.match(r.stdout, /shell role=bug/);
});

test('--hold prompt= passes a brief starting with a dash after --, intact as the last argument', () => {
  const { root, repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug').code, 0);
  const home = stubClaude(root);
  const brief = '---\ntitle: x\n---\n';
  const file = join(root, 'p.md');
  writeFileSync(file, brief);
  const out = join(root, 'stub.out');
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'bug', '#E67E22', '#111111', 'lock', `prompt=${file.replaceAll('\\', '/')}`],
    { cwd: join(pool, 'bug1'), encoding: 'utf8', input: 'true\n',
      env: { ...process.env, HOME: home, STUB_BIN: join(root, 'bin'), STUB_OUT: out } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(out, 'utf8'), brief);
  const args = readFileSync(`${out}.args`, 'utf8').split('\n');
  assert.equal(args[0], '--', 'the brief follows --, so claude cannot read it as an option');
});

test('--hold with an unreadable prompt file warns and still opens the shell', () => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-norepo-'));
  roots.push(dir);
  const home = join(dir, 'home');
  mkdirSync(home);
  const r = spawnSync(BASH, [SCRIPT, '--hold', 'question', '#A54DFF', '#FFFFFF', `prompt=${join(dir, 'gone.md').replaceAll('\\', '/')}`],
    { cwd: dir, encoding: 'utf8', input: 'echo "role=$DESK_ROLE"\n', env: { ...process.env, HOME: home } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /desk: prompt file .* unreadable/);
  assert.match(r.stdout, /role=question/);
});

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

test('--prune leaves a worktree locked with git alone, even by name with --force', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'spec', 'bug').code, 0);
  git(repo, 'worktree', 'lock', '--reason', 'a review is running', join(pool, 'spec1'));
  let r = desk(repo, '--prune', '--yes', '--force', 'spec1');
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /keeping \S+spec1: locked: a review is running \(git worktree unlock it first\)/);
  r = desk(repo, '--prune', '--yes');
  assert.match(r.out, /pruned 1/);
  assert.ok(existsSync(join(pool, 'spec1')));
  assert.ok(!existsSync(join(pool, 'bug1')));
});

test('--prune leaves worktrees matching desk.keep alone unless named with --force', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'spec').code, 0);
  for (const n of ['review-7', 'gate-7']) git(repo, 'worktree', 'add', '-q', '--detach', join(pool, n));
  git(repo, 'config', '--add', 'desk.keep', 'review-*');
  git(repo, 'config', '--add', 'desk.keep', 'gate-?');
  let r = desk(repo, '--prune', '--yes');
  assert.match(r.out, /pruned 1/);
  assert.ok(existsSync(join(pool, 'review-7')) && existsSync(join(pool, 'gate-7')));
  r = desk(repo, '--prune', '--yes', 'review-7');
  assert.match(r.err, /keeping \S+review-7: desk\.keep review-\*/);
  r = desk(repo, '--prune', '--yes', '--force', 'review-7');
  assert.equal(r.code, 0, r.err);
  assert.ok(!existsSync(join(pool, 'review-7')));
});

test('--prune and --status never take a worktree git status fails on for a clean one', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'spec').code, 0);
  const gitDir = git(join(pool, 'spec1'), 'rev-parse', '--path-format=absolute', '--git-dir');
  writeFileSync(join(gitDir, 'index'), 'not an index');
  let r = desk(repo, '--status');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^free  -\s+spec1\s+\(detached\)\s+\+0 -0\s+\?$/m);
  r = desk(repo, '--prune', '--yes', 'spec1');
  assert.match(r.err, /keeping \S+spec1: git status fails there/);
  assert.ok(existsSync(join(pool, 'spec1')));
});

test('--prune keeps an unmerged branch when desk.base does not resolve', () => {
  const { repo, pool } = pruneFixture();
  git(repo, 'config', 'desk.base', 'origin/nope');
  const r = desk(repo, '--prune', '--yes', 'wip');
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /keeping \S+wip: branch wip cannot be compared with origin\/nope/);
  assert.ok(existsSync(join(pool, 'wip')));
  assert.ok(branches(repo).includes('wip'));
});

test('--prune goes on past a worktree it cannot remove, and keeps its branch', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'feature:stuck', 'spec').code, 0);
  // git refuses only this one; every other call goes through.
  const r = spawnSync(BASH, ['-c',
    'git() { [[ "$*" == *"worktree remove"*stuck ]] && return 1; command git "$@"; }; export -f git; bash "$0" "$@"',
    SCRIPT, '--repo', repo, '--prune', '--yes'], { encoding: 'utf8', env: deskEnv() });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /could not remove \S+stuck/);
  assert.match(r.stdout, /pruned 1/);
  assert.ok(existsSync(join(pool, 'stuck')) && !existsSync(join(pool, 'spec1')));
  assert.ok(branches(repo).includes('stuck'));
});

test('--prune keeps a worktree whose check is killed, and still prunes the rest', () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'spec', 'bug').code, 0);
  // Kills the shell that asked for spec1's branch: the check itself, which had printed nothing yet.
  const kill = 'if [[ "$*" == *spec1*"symbolic-ref -q --short"* ]]; then read -r p < /proc/$BASHPID/ppid; kill -9 "$p"; fi';
  const r = spawnSync(BASH, ['-c', `git() { ${kill}; command git "$@"; }; export -f git; bash "$0" "$@"`,
    SCRIPT, '--repo', repo, '--prune', '--yes', 'spec1', 'bug1'], { encoding: 'utf8', env: deskEnv() });
  assert.match(r.stderr, /keeping \S+spec1: it could not be checked/);
  assert.ok(existsSync(join(pool, 'spec1')));
  assert.ok(!existsSync(join(pool, 'bug1')));
});

test('--status marks locked and kept worktrees; --open, --stale and --json narrow and format it', async () => {
  const { repo, pool } = fixture();
  assert.equal(desk(repo, '--print', 'bug', 'spec', 'feature', 'review', 'feature:topic', 'merge').code, 0);
  git(join(pool, 'topic'), 'commit', '-q', '--allow-empty', '-m', 'one');
  git(repo, 'worktree', 'lock', join(pool, 'spec1'));
  git(repo, 'config', 'desk.keep', 'review*');
  rmSync(join(pool, 'merge1'), { recursive: true, force: true });
  const slots = (out) => out.split('\n').filter((l) => /^(open|free) /.test(l)).map((l) => l.trim().split(/\s+/)[2]);
  const { pid, stop } = await liveBash();
  try {
    lock(join(pool, 'bug1'), pid);
    let r = desk(repo, '--status');
    assert.match(r.out, /^free  -\s+spec1\s.*clean  locked$/m);
    assert.match(r.out, /^free  -\s+review1\s.*clean  kept$/m);
    assert.deepEqual(slots(desk(repo, '--status', '--open').out), ['bug1']);
    assert.deepEqual(slots(desk(repo, '--status', '--stale').out).sort(), ['feature1', 'merge1']);
    r = desk(repo, '--status', '--json');
    assert.equal(r.code, 0, r.err);
    const j = JSON.parse(r.out);
    assert.equal(j.base, 'origin/trunk');
    const by = Object.fromEntries(j.worktrees.map((w) => [w.slot, w]));
    assert.equal(j.worktrees.length, 7);
    assert.deepEqual({ ...by.bug1, path: 0 }, { path: 0, slot: 'bug1', tab: 'open', pid: Number(pid), branch: null,
      ahead: 0, behind: 0, state: 'clean', mark: null });
    assert.ok(existsSync(by.bug1.path));
    assert.deepEqual([by.topic.branch, by.topic.ahead, by.spec1.mark, by.merge1.state], ['topic', 1, 'locked', 'missing']);
    assert.deepEqual(JSON.parse(desk(repo, '--status', '--open', '--json').out).worktrees.map((w) => w.slot), ['bug1']);
  } finally { stop(); }
});

test('--open, --stale and --json need --status, and --open excludes --stale', () => {
  const { repo } = fixture();
  assert.match(desk(repo, '--print', '--json', 'bug').err, /go with --status/);
  assert.match(desk(repo, '--status', '--open', '--stale').err, /either --open or --stale/);
});

test('a leftover folder that is no worktree is skipped, untouched', () => {
  const { repo, pool } = fixture();
  mkdirSync(join(pool, 'bug1'), { recursive: true });
  writeFileSync(join(pool, 'bug1', 'left.txt'), 'x');
  const r = desk(repo, '--print', 'bug');
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /skipping bug1: exists but is not a worktree/);
  assert.match(r.out, /app\.desk\\\\bug2/);
  assert.deepEqual(readdirSync(join(pool, 'bug1')), ['left.txt']);
});

test('opening tabs clears dead tab entries and old brief copies, and nothing else', async () => {
  const { root, repo } = fixture();
  const tabs = join(root, 'tabs'), prompts = join(root, 'prompts');
  mkdirSync(tabs); mkdirSync(prompts);
  const { pid, stop } = await liveBash();
  try {
    for (const n of [pid, '999999', 'notes.txt']) writeFileSync(join(tabs, n), 'x\n');
    const old = new Date(Date.now() - 8 * 86400000);
    for (const n of ['desk-aaaaaaaa.md', 'projects.md', 'desk-bbbbbbbb.md']) writeFileSync(join(prompts, n), 'x\n');
    for (const n of ['desk-aaaaaaaa.md', 'projects.md']) utimesSync(join(prompts, n), old, old);
    const env = deskEnv({ DESK_TABS_DIR: tabs, DESK_PROMPTS: prompts });
    const run = (...a) => spawnSync(BASH, ['-c', 'wt.exe() { :; }; export -f wt.exe; bash "$0" "$@"',
      SCRIPT, '--repo', repo, ...a], { encoding: 'utf8', env });
    assert.equal(run('--print', 'bug').status, 0);
    assert.equal(readdirSync(tabs).length, 3, '--print clears nothing');
    const r = run('bug');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(readdirSync(tabs).sort(), [pid, 'notes.txt'].sort());
    assert.deepEqual(readdirSync(prompts).sort(), ['desk-bbbbbbbb.md', 'projects.md']);
  } finally { stop(); }
});

test('--signals on hands every tab the hooks, in the profile file when it has one; off stops it', () => {
  resetRoles();
  const t = ctxFixture();
  const file = join(t.root, 'signals.json');
  const env = { DESK_SIGNALS_FILE: file };
  assert.equal(t.run(['--register', 'bug', '--mcp', 'tickets']).code, 0);
  assert.match(desk(t.repo, '--signals', 'maybe').err, /--signals needs on or off/);
  assert.doesNotMatch(t.run(['--print', 'spec'], env).out, / signals(=|$)/m);
  const on = deskWith(env, t.repo, '--signals', 'on');
  assert.equal(on.code, 0, on.err);
  assert.ok(JSON.parse(readFileSync(file, 'utf8')).hooks.Stop);
  const r = t.run(['--print', 'bug', 'spec'], env);
  assert.equal(r.code, 0, r.err);
  assert.equal((r.out.match(/ signals=\S+signals\.json/g) || []).length, 2, r.out);
  assert.match(r.out, /^tab spec: .* · signals$/m);
  const s = JSON.parse(readFileSync(r.out.match(/ mcp=(\S+)/)[1], 'utf8'));
  assert.ok(s.hooks.Stop && s.deniedMcpServers.length, 'one file carries both');
  assert.equal(deskWith(env, t.repo, '--signals', 'off').code, 0);
  assert.ok(!existsSync(file));
  assert.doesNotMatch(t.run(['--print', 'spec'], env).out, / signals(=|$)/m);
  resetRoles();
});

test('--hold signals= passes its file, or the profile file when there is one, and keeps the exit code', () => {
  let r = hold(['bug', '#E67E22', '#111111', 'signals=C:/s/signals.json'],
    'claude hi; claude --settings x\nclaude() { :; }; unset -f claude\necho "mcp=[$DESK_MCP_SETTINGS]"\n');
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^ARG\[--settings\]\nARG\[C:\/s\/signals\.json\]\nARG\[hi\]$/m);
  assert.match(r.err, /^desk: your --settings replaces this tab's signals$/m);
  assert.match(r.out, /^mcp=\[\]$/m);
  assert.ok(!r.out.includes('\u001b]9;4'), 'nothing is drawn when stdout is no terminal');
  r = hold(['bug', '#E67E22', '#111111', 'mcp=C:/m/tickets.json', 'signals=C:/s/signals.json'],
    'claude hi\necho "exit 7" > "$HOME/bin/claude"\nclaude hi; echo "rc=$?"\n');
  assert.match(r.out, /^ARG\[C:\/m\/tickets\.json\]\nARG\[hi\]$/m);
  assert.match(r.out, /^rc=7$/m);
});

// Runs bash `script` in a console of its own, hidden, so desk.sh gets a real terminal; the runner has
// none. `probe` is what an interactive shell runs at its first prompt, before it exits. HOME is an empty
// one, with a claude that records its last argument. Returns the exit code and what the script and the
// probe appended to $LOG. The timeout is long because each step starts many processes, slow on a busy machine.
function inConsole(root, env, script, probe = '') {
  const home = join(root, 'con home');
  mkdirSync(join(home, 'bin'), { recursive: true });
  const log = join(home, 'log');
  writeFileSync(log, '');
  writeFileSync(join(home, 'probe'), probe);
  writeFileSync(join(home, 'bin', 'claude'), '#!/usr/bin/env bash\nprintf "claude[%s]\\n" "${@: -1}" >> "$LOG"\n');
  writeFileSync(join(home, '.bash_profile'),
    'PATH="$(cygpath -u "$HOME/bin"):$PATH"\nPROMPT_COMMAND=\'. "$HOME/probe"; exit 0\'\n');
  writeFileSync(join(home, 'script'), script);
  const r = spawnSync('powershell.exe', ['-NoProfile', '-Command',
    '$p = Start-Process -FilePath $env:T_BASH -ArgumentList $env:T_ARGS -WindowStyle Hidden -PassThru -Wait; exit $p.ExitCode'],
  { cwd: root, encoding: 'utf8', windowsHide: true, timeout: 300000, env: deskEnv({
    HOME: slash(home), LOG: slash(log), DESK: slash(SCRIPT),
    T_BASH: BASH, T_ARGS: `"${slash(join(home, 'script'))}"`, ...env }) });
  return { code: r.status, err: r.stderr, log: readFileSync(log, 'utf8') };
}

const TAB_STATE = 'echo "pid=$$ tab=$DESK_TAB lock=$(cat "$(git rev-parse --git-dir)/desk.lock") role=$DESK_ROLE cwd=$(pwd)" >> "$LOG"\n';

test('--in-place turns the terminal it runs in into the tab, and gives it back on exit', () => {
  const root = mkdtempSync(join(tmpdir(), 'desk in place '));
  roots.push(root);
  const { repo } = fixture();
  const pool = join(root, 'pool');
  git(repo, 'config', 'desk.pool', slash(relative(repo, pool)));
  const r = inConsole(root, { REPO: slash(repo) },
    'cd "$REPO"\nbash "$DESK" bug --in-place\necho "back rc=$? cwd=$(pwd)" >> "$LOG"\n'
    + 'bash "$DESK" --status | tr -d "\\r" >> "$LOG"\n', TAB_STATE);
  assert.equal(r.code, 0, r.err + r.log);
  const [, pid, tab, lock_, cwd] = r.log.match(/^pid=(\d+) tab=(\d+) lock=(\d+) role=bug cwd=(.*)$/m) ?? [];
  assert.ok(pid, r.log);
  assert.equal(tab, pid);
  assert.equal(lock_, pid);
  assert.match(cwd, /desk in place .*\/pool\/bug1$/);
  assert.match(r.log, /^back rc=0 cwd=.*\/app$/m);
  assert.match(r.log, /^free .* bug1 /m, 'the lock went stale when the shell ended');
});

test('--in-place --prompt starts claude on the brief, then leaves the shell', () => {
  const { root, repo } = fixture();
  const brief = '/fix "it"; $(nope) `x`';
  const r = inConsole(root, { REPO: slash(repo), BRIEF: brief, MSYS2_ENV_CONV_EXCL: 'BRIEF' },
    'cd "$REPO"\nbash "$DESK" bug --in-place --prompt "$BRIEF"\n', 'echo shell >> "$LOG"\n');
  assert.equal(r.log, `claude[${brief}]\nshell\n`);
});

test('--in-place is refused in the terminal of a tab that holds a slot, and touches nothing', () => {
  const { root, repo, pool } = fixture();
  const again = 'bash "$DESK" --repo "$REPO" review --in-place 2>> "$LOG"\necho "rc=$?" >> "$LOG"\n';
  const r = inConsole(root, { REPO: slash(repo) }, 'cd "$REPO"\nbash "$DESK" bug --in-place\n', again);
  assert.match(r.log, /this terminal is already a desk tab .*exit/);
  assert.match(r.log, /rc=1/);
  assert.ok(!existsSync(join(pool, 'review1')));
});

test('--in-place runs when the desk tab it inherits from is in another terminal, or holds no slot', async () => {
  const { root, repo } = fixture();
  const { pid, stop } = await liveBash();
  try {
    const r = inConsole(root, { REPO: slash(repo), DESK_TAB: pid, DESK_ROLE: 'bug' },
      'cd "$REPO"\nbash "$DESK" bug --in-place 2>> "$LOG"\n', TAB_STATE);
    assert.match(r.log, /role=bug/);
  } finally { stop(); }
  resetRoles();
  assert.equal(desk(repo, '--register', 'desk-role', '--color', '112233', '--no-worktree').code, 0);
  const r = inConsole(root, { REPO: slash(repo) }, 'cd "$REPO"\nbash "$DESK" desk-role --in-place\n',
    'if [[ $DESK_ROLE == desk-role ]]; then bash "$DESK" bug --in-place 2>> "$LOG"; else\n' + TAB_STATE + 'fi\n');
  resetRoles();
  assert.match(r.log, /role=bug/);
});

test('--in-place --print prepares the slot and shows a command that runs it', () => {
  const { repo, pool } = fixture();
  const r = desk(repo, '--print', '--in-place', 'bug');
  assert.equal(r.code, 0, r.err);
  assert.ok(existsSync(join(pool, 'bug1', '.git')));
  assert.match(r.out, /^tab bug: account default/m);
  assert.match(r.out, /^cd \S*app\.desk\/bug1 && bash \S*desk\.sh --hold bug \S+ \S+ lock\s*$/m);
  assert.doesNotMatch(r.out, /wt\.exe/);
});

test('--in-place refuses several tabs, --here and a run with no terminal, before any slot exists', () => {
  const { repo, pool } = fixture();
  const briefs = () => (existsSync(PROMPTS) ? readdirSync(PROMPTS) : []);
  const before = briefs();
  for (const roles of [['bug*'], ['bug', 'review']]) {
    assert.match(desk(repo, '--print', '--in-place', ...roles).err, /--in-place runs one tab; this run opens 2/);
  }
  assert.match(deskWith({ DESK_ROLE: 'bug' }, repo, '--print', '--in-place', '--here').err, /--in-place does not go with --here/);
  const r = desk(repo, '--in-place', '--prompt', 'x', 'bug');
  assert.equal(r.code, 1);
  assert.match(r.err, /--in-place needs a terminal/);
  assert.ok(!existsSync(pool));
  assert.deepEqual(briefs(), before);
});

test('--hold drops the MCP profile, signals and claude function of the tab it was started from', () => {
  const inherited = { DESK_TAB_SETTINGS: 'C:/old.json', DESK_MCP_SETTINGS: 'C:/old.json', DESK_SIGNALS: 'on',
    'BASH_FUNC_claude%%': '() { echo OLD; }' };
  const older = { DESK_MCP_SETTINGS: 'C:/old.json', 'BASH_FUNC_claude%%': '() { echo OLD; }' };
  for (const env of [inherited, older]) {
    const r = hold(['bug', '#E67E22', '#111111'],
      'claude hi\necho "left=[${DESK_TAB_SETTINGS-}${DESK_MCP_SETTINGS-}${DESK_SIGNALS-}]"\n', env);
    assert.match(r.out, /ARG\[hi\]/);
    assert.doesNotMatch(r.out, /OLD|--settings/);
    assert.match(r.out, /left=\[\]/);
  }
});

test('desk works from a session started on a brief, which inherits MSYS_NO_PATHCONV, and its tabs drop it', () => {
  const { repo, pool } = fixture();
  const env = { MSYS_NO_PATHCONV: '1' };
  const r = deskWith(env, repo, '--print', 'bug');
  assert.equal(r.code, 0, r.err);
  assert.doesNotMatch(r.err, /cannot change to/);
  assert.ok(existsSync(join(pool, 'bug1', '.git')));
  assert.match(hold(['bug', '#E67E22', '#111111'], 'echo "conv=[${MSYS_NO_PATHCONV-}]"\n', env).out, /conv=\[\]/);
});
