import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runChecks, format, exitCode } from '../lib/doctor.mjs';

const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function tmp() {
  const d = mkdtempSync(join(tmpdir(), 'desk-doctor-'));
  roots.push(d);
  return d;
}

// A machine where `on` are on PATH, `files` (path -> text) exist, and git
// resolves a ref only when it is listed in `refs`.
function fakeDeps({ on = ['git', 'wt', 'claude'], files = {}, refs = [] } = {}) {
  return {
    which: (cmd) => (on.includes(cmd) ? `/bin/${cmd}` : null),
    exists: (p) => Object.hasOwn(files, p),
    readText: (p) => {
      if (!Object.hasOwn(files, p)) throw new Error(`ENOENT ${p}`);
      return files[p];
    },
    git: (cwd, ...args) => ({ code: refs.some((r) => args.includes(`${r}^{commit}`)) ? 0 : 1, out: '' }),
  };
}

function input(extra = {}) {
  return { env: { DESK_CONTEXTS: '/none.json' }, home: '/home/someone', nodeVersion: 'v22.3.0',
    mcpDir: tmp(), roleProfiles: [], wtProfile: null, repo: null, ...extra };
}

const level = (results, check) => results.find((r) => r.check === check)?.level;

test('all present gives only ok lines', () => {
  const results = runChecks(input(), fakeDeps());
  for (const c of ['git', 'wt.exe', 'node', 'claude', 'contexts']) assert.equal(level(results, c), 'ok', c);
  assert.ok(results.every((r) => r.level === 'ok'), format(results));
  assert.equal(exitCode(results), 0);
});

test('missing wt is FAIL, missing claude is warn', () => {
  const results = runChecks(input(), fakeDeps({ on: ['git'] }));
  assert.equal(level(results, 'wt.exe'), 'FAIL');
  assert.equal(level(results, 'claude'), 'warn');
  assert.equal(exitCode(results), 1);
});

test('node 20 is FAIL', () => {
  assert.equal(level(runChecks(input({ nodeVersion: 'v20.11.0' }), fakeDeps()), 'node'), 'FAIL');
});

test('a context whose account folder is missing is FAIL', () => {
  const dir = tmp();
  const file = join(dir, 'contexts.json');
  writeFileSync(file, JSON.stringify({ contexts: [{ name: 'work', paths: ['~/w'], account: '~/.claude-work' }] }));
  const results = runChecks(input({ env: { DESK_CONTEXTS: file } }), fakeDeps());
  assert.equal(level(results, 'contexts'), 'ok');
  assert.equal(level(results, 'account work'), 'FAIL');
});

test('a contexts file that does not parse is FAIL', () => {
  const dir = tmp();
  const file = join(dir, 'contexts.json');
  writeFileSync(file, '{ not json');
  assert.equal(level(runChecks(input({ env: { DESK_CONTEXTS: file } }), fakeDeps()), 'contexts'), 'FAIL');
});

test('a role naming a missing MCP profile is FAIL, a present one ok', () => {
  const mcpDir = tmp();
  writeFileSync(join(mcpDir, 'lean.json'), JSON.stringify({ keep: ['a'] }));
  const results = runChecks(input({ mcpDir, roleProfiles: [['review', 'tools'], ['spec', 'lean']] }), fakeDeps());
  assert.equal(level(results, 'mcp profile tools'), 'FAIL');
  assert.equal(level(results, 'mcp profile lean'), 'ok');
});

test('the WT profile is found in JSONC settings', () => {
  const settings = '/wt/settings.json';
  const files = { [settings]: '{ // c\n "profiles": { "list": [ { "name": "Git Bash", }, ], }, }' };
  const env = { DESK_CONTEXTS: '/none.json', DESK_WT_SETTINGS: settings };
  assert.equal(level(runChecks(input({ env, wtProfile: 'Git Bash' }), fakeDeps({ files })), 'wt profile'), 'ok');
  assert.equal(level(runChecks(input({ env, wtProfile: 'Ubuntu' }), fakeDeps({ files })), 'wt profile'), 'warn');
});

test('no WT profile saved means no wt profile check', () => {
  assert.equal(level(runChecks(input(), fakeDeps()), 'wt profile'), undefined);
});

test('repo checks: bad base FAIL, missing copy warn', () => {
  const repo = { main: '/r', base: 'origin/nope', copies: ['.env'], mcp: null };
  const results = runChecks(input({ repo }), fakeDeps({ refs: ['origin/main'] }));
  assert.equal(level(results, 'desk.base'), 'FAIL');
  assert.equal(level(results, 'desk.copy .env'), 'warn');
  const good = runChecks(input({ repo: { ...repo, base: 'origin/main' } }), fakeDeps({ refs: ['origin/main'], files: { '/r/.env': '' } }));
  assert.equal(level(good, 'desk.base'), 'ok');
  assert.equal(level(good, 'desk.copy .env'), 'ok');
});

test('no repo means no repo checks', () => {
  assert.equal(level(runChecks(input(), fakeDeps()), 'desk.base'), undefined);
});

test('format lines up the levels', () => {
  const out = format([{ level: 'ok', check: 'git', detail: '/bin/git' }, { level: 'FAIL', check: 'node', detail: 'v20' }]);
  assert.deepEqual(out.split('\n').filter(Boolean), ['ok    git  /bin/git', 'FAIL  node  v20']);
});
