import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { repoKey } from '../lib/mcp-profiles.mjs';

const CLI = fileURLToPath(new URL('../lib/tab-context.mjs', import.meta.url));
const LIST = ['Checking MCP server health…', '', 'alpha: x - ok', 'beta: y - ok', 'claude.ai Gmail 51c94595: https://g - ok', ''].join('\n');

function setup({ spaces = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'tabctx-'));
  const j = (...p) => join(root, ...p).replace(/\\/g, '/');
  const main = j(spaces ? 'my ctx/work repo' : 'ctxa/repo');
  mkdirSync(main, { recursive: true });
  mkdirSync(j('ctxb/repo'), { recursive: true });
  mkdirSync(j('other/repo'), { recursive: true });
  const mcp = j('mcp');
  mkdirSync(mcp, { recursive: true });
  const config = j('deskd.json');
  writeFileSync(config, JSON.stringify({
    contexts: [
      { name: 'ctxa', paths: [spaces ? j('my ctx') : j('ctxa')], profile: j('.claude-a'), color: '#111111' },
      { name: 'ctxb', paths: [j('ctxb')], profile: null, color: '#222222' },
    ],
    repos: [],
  }));
  const fake = j('fake-claude.mjs');
  const log = j('fake.log');
  writeFileSync(fake, [
    "import { appendFileSync } from 'node:fs';",
    "appendFileSync(process.env.FAKE_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), acct: process.env.CLAUDE_CONFIG_DIR ?? null }) + '\\n');",
    "if (process.env.FAKE_GRANDCHILD) {",
    "  const { spawn } = await import('node:child_process');",
    "  const gc = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit', detached: true });",
    "  appendFileSync(process.env.FAKE_GRANDCHILD, String(gc.pid) + '\\n');",
    '}',
    'if (process.env.FAKE_HANG) setTimeout(() => {}, 60000);',
    'else { process.stdout.write(process.env.FAKE_LIST); process.exit(Number(process.env.FAKE_EXIT ?? 0)); }',
  ].join('\n'));
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const run = (args, env = {}) => {
    const e = { ...process.env, DESKD_CONFIG: config, DESK_MCP_DIR: mcp, DESK_CLAUDE_FAKE: fake,
      FAKE_LOG: log, FAKE_LIST: LIST, HOME: root, USERPROFILE: root, ...env };
    // Never the real account: these come only from the test's own env.
    for (const k of ['CLAUDE_CONFIG_DIR', 'DESK_ACCOUNT']) if (!(k in env)) delete e[k];
    const r = spawnSync(process.execPath, [CLI, ...args], { env: e, encoding: 'utf8' });
    const lines = r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
    return { code: r.status, lines, stdout: r.stdout, stderr: r.stderr, find: (k) => lines.find((l) => l[0] === k) };
  };
  const profile = (name, keep) => writeFileSync(join(mcp, `${name}.json`), JSON.stringify({ keep }));
  return { root, j, main, mcp, config, calls, run, profile };
}

test('prints the context and its account for a repo under it', () => {
  const t = setup();
  const r = t.run(['--repo', t.main]);
  assert.equal(r.code, 0);
  assert.deepEqual(r.find('context'), ['context', 'ctxa']);
  assert.deepEqual(r.find('account'), ['account', t.j('.claude-a')]);
  assert.equal(r.find('servers'), undefined);
  assert.equal(t.calls().length, 0);
});

test('a context without a profile prints an empty account: the default account', () => {
  const t = setup();
  const r = t.run(['--repo', t.j('ctxb/repo')]);
  assert.deepEqual(r.find('context'), ['context', 'ctxb']);
  assert.deepEqual(r.find('account'), ['account', '']);
  assert.equal(r.stderr, '');
});

test("an inherited CLAUDE_CONFIG_DIR is ignored for a context's repo, with one warning", () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const tabs = t.j('.claude-other');
  const r = t.run(['--repo', t.main, '--profile', 'min'], { CLAUDE_CONFIG_DIR: tabs });
  assert.deepEqual(r.find('account'), ['account', t.j('.claude-a')]);
  assert.equal(t.calls()[0].acct, t.j('.claude-a'));
  assert.ok(r.find('mcp')[2].includes('/.settings/.claude-a/'));
  const warns = r.stderr.split(/\r?\n/).filter((l) => l.includes('ignoring'));
  assert.deepEqual(warns, [`desk: ignoring CLAUDE_CONFIG_DIR=${tabs} from this shell; repo belongs to ctxa (${t.j('.claude-a')}). Set DESK_ACCOUNT to override.`]);
});

test('the same CLAUDE_CONFIG_DIR as the context account gives no warning', () => {
  const t = setup();
  const r = t.run(['--repo', t.main], { CLAUDE_CONFIG_DIR: `${t.j('.claude-a')}/` });
  assert.deepEqual(r.find('account'), ['account', t.j('.claude-a')]);
  assert.equal(r.stderr, '');
});

test('an inherited CLAUDE_CONFIG_DIR is ignored for a profile-less context: the default account', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const r = t.run(['--repo', t.j('ctxb/repo'), '--profile', 'min'], { CLAUDE_CONFIG_DIR: t.j('.claude-a') });
  assert.deepEqual(r.find('account'), ['account', '']);
  assert.equal(t.calls()[0].acct, null);
  assert.ok(r.find('mcp')[2].includes('/.settings/default/'));
  assert.match(r.stderr, /^desk: ignoring CLAUDE_CONFIG_DIR=\S+\/\.claude-a from this shell; repo belongs to ctxb \(default account\)\. Set DESK_ACCOUNT to override\.$/m);
});

test('DESK_ACCOUNT beats the context account and the inherited CLAUDE_CONFIG_DIR, silently', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const explicit = t.j('.claude-explicit');
  const r = t.run(['--repo', t.main, '--profile', 'min'], { DESK_ACCOUNT: explicit, CLAUDE_CONFIG_DIR: t.j('.claude-other') });
  assert.deepEqual(r.find('account'), ['account', explicit]);
  assert.equal(t.calls()[0].acct, explicit);
  assert.ok(r.find('mcp')[2].includes('/.settings/.claude-explicit/'), r.find('mcp')[2]);
  assert.doesNotMatch(r.stderr, /ignoring/);
});

test('an empty DESK_ACCOUNT chooses the default account', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const r = t.run(['--repo', t.main, '--profile', 'min'], { DESK_ACCOUNT: '', CLAUDE_CONFIG_DIR: t.j('.claude-other') });
  assert.deepEqual(r.find('account'), ['account', '']);
  assert.equal(t.calls()[0].acct, null);
  assert.ok(r.find('mcp')[2].includes('/.settings/default/'));
});

test('a repo under no context keeps the shell account from CLAUDE_CONFIG_DIR', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const shell = t.j('.claude-shell');
  const r = t.run(['--repo', t.j('other/repo'), '--profile', 'min'], { CLAUDE_CONFIG_DIR: shell });
  assert.deepEqual(r.find('account'), ['account', shell]);
  assert.equal(t.calls()[0].acct, shell);
  assert.ok(r.find('mcp')[2].includes('/.settings/.claude-shell/'));
  assert.doesNotMatch(r.stderr, /ignoring/);
});

test('a repo under no context warns only when a profile or scan is wanted', () => {
  const t = setup();
  const r = t.run(['--repo', t.j('other/repo')]);
  assert.equal(r.code, 0);
  assert.equal(r.stderr, '');
  assert.equal(r.lines.length, 0);
});

test('a profile scans once, then reuses the list', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const a = t.run(['--repo', t.main, '--profile', 'min']);
  const b = t.run(['--repo', t.main, '--profile', 'min']);
  assert.equal(t.calls().length, 1);
  assert.deepEqual(t.calls()[0].argv.slice(-2), ['mcp', 'list']);
  assert.equal(t.calls()[0].cwd.replace(/\\/g, '/').toLowerCase(), t.main.toLowerCase());
  assert.equal(t.calls()[0].acct, t.j('.claude-a'));
  assert.match(a.stderr, /^desk: scanning MCP servers for \.claude-a in repo \(once, ~30 s\)$/m);
  assert.equal(b.stderr, '');
  assert.deepEqual(b.find('servers'), ['servers', '0', '3']);
});

test('the settings file denies everything the profile does not keep', () => {
  const t = setup();
  t.profile('min', ['alpha', 'claude.ai Gmail*', 'ghost']);
  const r = t.run(['--repo', t.main, '--profile', 'min']);
  const m = r.find('mcp');
  assert.deepEqual(m.slice(0, 2), ['mcp', 'min']);
  assert.equal(m[2], join(t.mcp, '.settings', '.claude-a', repoKey(t.main), 'min.json').replace(/\\/g, '/'));
  assert.deepEqual(JSON.parse(readFileSync(m[2], 'utf8')), { deniedMcpServers: [{ serverName: 'beta' }] });
  assert.deepEqual(m.slice(3), ['2', '1', 'ghost']);
});

test('--scan rescans even when a list exists, and prints the names one per line', () => {
  const t = setup();
  t.run(['--repo', t.main, '--scan']);
  const r = t.run(['--repo', t.main, '--scan']);
  assert.equal(r.code, 0);
  assert.equal(t.calls().length, 2);
  const text = r.lines.map((l) => l.join('\t'));
  assert.deepEqual(text, ['MCP servers for .claude-a in repo (3, scanned now):', '  alpha', '  beta', '  claude.ai Gmail 51c94595']);
  assert.equal(r.stdout.includes('\t'), false);
});

test('--scan regenerates the settings files already written for this account and repo', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  t.profile('gone', ['beta']);
  t.profile('mail', ['claude.ai Gmail*']);
  t.run(['--repo', t.main, '--profile', 'min', '--profile', 'gone', '--profile', 'mail']);
  // Another account's file for the same repo is not touched.
  const other = t.run(['--repo', t.main, '--profile', 'min'], { DESK_ACCOUNT: t.j('.claude-z') }).find('mcp')[2];
  const settings = (n) => join(t.mcp, '.settings', '.claude-a', repoKey(t.main), `${n}.json`);
  const read = (f) => JSON.parse(readFileSync(f, 'utf8')).deniedMcpServers.map((d) => d.serverName);
  assert.deepEqual(read(settings('min')), ['beta', 'claude.ai Gmail 51c94595']);
  writeFileSync(join(t.mcp, 'gone.json'), '{nope');
  const goneBefore = readFileSync(settings('gone'), 'utf8');
  const otherBefore = readFileSync(other, 'utf8');
  // A server added since: gamma.
  const r = t.run(['--repo', t.main, '--scan'], { FAKE_LIST: `${LIST}gamma: z - ok\n` });
  assert.equal(r.code, 0);
  assert.deepEqual(read(settings('min')), ['beta', 'claude.ai Gmail 51c94595', 'gamma']);
  assert.deepEqual(read(settings('mail')), ['alpha', 'beta', 'gamma']);
  assert.equal(readFileSync(settings('gone'), 'utf8'), goneBefore);
  assert.equal(readFileSync(other, 'utf8'), otherBefore);
  const text = r.lines.map((l) => l.join('\t'));
  assert.ok(text.includes('regenerated mail: 1 kept, 3 blocked'), text.join('\n'));
  assert.ok(text.includes('regenerated min: 1 kept, 3 blocked'), text.join('\n'));
  assert.match(r.stderr, /^desk: .*gone\.json.*; its settings file is left as it was$/m);
});

test('--scan with --profile is a usage error; a failed --scan exits 1', () => {
  const t = setup();
  assert.equal(t.run(['--repo', t.main, '--scan', '--profile', 'x']).code, 2);
  const r = t.run(['--repo', t.main, '--scan'], { FAKE_EXIT: '1' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^desk: .*scan.*fail/im);
});

test('a list older than 7 days warns and is still used', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  t.run(['--repo', t.main, '--scan']);
  const f = join(t.mcp, '.servers', '.claude-a', `${repoKey(t.main)}.json`);
  const d = JSON.parse(readFileSync(f, 'utf8'));
  d.scannedAt = new Date(Date.now() - 8.5 * 86400000).toISOString();
  writeFileSync(f, JSON.stringify(d));
  const r = t.run(['--repo', t.main, '--profile', 'min']);
  assert.equal(t.calls().length, 1);
  assert.match(r.stderr, /^desk: MCP server list for repo is 8 days old; run desk\.sh --mcp-scan$/m);
  assert.ok(r.find('mcp'));
});

test('a failing scan warns and prints no mcp line', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const r = t.run(['--repo', t.main, '--profile', 'min'], { FAKE_EXIT: '1' });
  assert.equal(r.code, 0);
  assert.equal(r.find('mcp'), undefined);
  assert.match(r.stderr, /^desk: .*scan.*fail/im);
  assert.ok(r.stderr.split('\n').filter(Boolean).every((l) => l.startsWith('desk: ')));
});

test('a scan that parses to no servers warns, caches nothing and prints no mcp line', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const r = t.run(['--repo', t.main, '--profile', 'min'], { FAKE_LIST: 'garbled output\n' });
  assert.equal(r.code, 0);
  assert.equal(r.find('mcp'), undefined);
  assert.equal(r.find('servers'), undefined);
  assert.match(r.stderr, /^desk: MCP server list for repo came back empty \(claude mcp list output not recognised\)$/m);
  assert.equal(existsSync(join(t.mcp, '.servers')), false);
});

test('a hanging scan times out with a warning and no mcp line', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const r = t.run(['--repo', t.main, '--profile', 'min'], { FAKE_HANG: '1', DESK_MCP_SCAN_TIMEOUT_MS: '500' });
  assert.equal(r.code, 0);
  assert.equal(r.find('mcp'), undefined);
  assert.match(r.stderr, /^desk: .*timed out/im);
});

test('a timed-out scan kills the whole tree and does not wait on pipes a grandchild holds', async () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const pidFile = t.j('grandchild.pid');
  const started = Date.now();
  const r = t.run(['--repo', t.main, '--profile', 'min'],
    { FAKE_HANG: '1', FAKE_GRANDCHILD: pidFile, DESK_MCP_SCAN_TIMEOUT_MS: '1500' });
  const took = Date.now() - started;
  const pid = Number(readFileSync(pidFile, 'utf8').trim());
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (let i = 0; i < 20 && alive(); i++) await new Promise((res) => setTimeout(res, 100));
  const stillAlive = alive();
  if (stillAlive) process.kill(pid, 'SIGKILL');
  assert.equal(r.code, 0);
  assert.match(r.stderr, /^desk: .*timed out/im);
  assert.equal(r.find('mcp'), undefined);
  assert.ok(took < 1500 + 5000, `helper took ${took} ms`);
  assert.ok(pid > 0);
  assert.equal(stillAlive, false, 'grandchild still running');
});

test('a repo under no context warns and still resolves profiles under the shell account', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const r = t.run(['--repo', t.j('other/repo'), '--profile', 'min']);
  assert.equal(r.code, 0);
  assert.match(r.stderr, /^desk: .*other\/repo is under no context \(.+\); the tab keeps its shell's account$/m);
  assert.equal(r.find('context'), undefined);
  assert.equal(r.find('account'), undefined);
  assert.equal(r.stderr.split('other/repo').length - 1, 1, r.stderr);
  assert.ok(r.find('mcp')[2].includes('/.settings/default/'));
  assert.equal(t.calls()[0].acct, null);
});

test('a missing deskd.json warns the same way', () => {
  const t = setup();
  t.profile('min', ['alpha']);
  const r = t.run(['--repo', t.main, '--profile', 'min'], { DESKD_CONFIG: t.j('nope.json') });
  assert.equal(r.code, 0);
  assert.match(r.stderr, /^desk: .* is under no context \(.+\); the tab keeps its shell's account$/m);
  assert.ok(r.find('mcp'));
});

test('a bad profile warns, names the file, and others still resolve', () => {
  const t = setup();
  t.profile('good', ['alpha']);
  writeFileSync(join(t.mcp, 'bad.json'), '{nope');
  const r = t.run(['--repo', t.main, '--profile', 'bad', '--profile', 'good']);
  assert.equal(r.code, 0);
  assert.match(r.stderr, /^desk: .*bad\.json/m);
  assert.deepEqual(r.lines.filter((l) => l[0] === 'mcp').map((l) => l[1]), ['good']);
});

test('a repo path with spaces works', () => {
  const t = setup({ spaces: true });
  t.profile('min', ['alpha']);
  const r = t.run(['--repo', t.main, '--profile', 'min']);
  assert.deepEqual(r.find('context'), ['context', 'ctxa']);
  const m = r.find('mcp');
  assert.ok(existsSync(m[2]));
  assert.ok(m[2].includes(repoKey(t.main)));
});

test('usage errors exit 2', () => {
  const t = setup();
  assert.equal(t.run([]).code, 2);
  assert.equal(t.run(['--bogus']).code, 2);
});

test('a contexts.json alone gives the tab its account', () => {
  const t = setup();
  mkdirSync(t.j('.config/desk'), { recursive: true });
  writeFileSync(t.j('.config/desk/contexts.json'), JSON.stringify({
    contexts: [{ name: 'work', paths: [t.j('workdir')], account: t.j('.claude-work') }],
  }));
  const r = t.run(['--repo', t.j('workdir/app')], { DESKD_CONFIG: t.j('nope.json') });
  assert.equal(r.code, 0);
  assert.deepEqual(r.find('context'), ['context', 'work']);
  assert.deepEqual(r.find('account'), ['account', t.j('.claude-work')]);
});

test('lib holds no daemon modules', () => {
  const lib = fileURLToPath(new URL('../lib/', import.meta.url));
  for (const f of ['config.mjs', 'round.mjs', 'prompts.mjs', 'claude-output.mjs']) {
    assert.equal(existsSync(join(lib, f)), false, `${f} should be gone`);
  }
  const src = readFileSync(join(lib, 'tab-context.mjs'), 'utf8');
  assert.doesNotMatch(src, /from '\.\/(config|round|prompts|claude-output)\.mjs'/);
  assert.doesNotMatch(src, /deskd context/);
});

test('a repo under two contexts warns once, naming both', () => {
  const t = setup();
  const file = t.j('both.json');
  writeFileSync(file, JSON.stringify({
    contexts: [
      { name: 'one', paths: [t.j('shared')], account: null },
      { name: 'two', paths: [t.j('shared/app')], account: null },
    ],
  }));
  const r = t.run(['--repo', t.j('shared/app'), '--profile', 'min'], { DESK_CONTEXTS: file });
  const warns = r.stderr.split('\n').filter((l) => l.includes('is under no context'));
  assert.equal(warns.length, 1);
  assert.match(warns[0], /one/);
  assert.match(warns[0], /two/);
});
