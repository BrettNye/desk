import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runInit, cliSuggest } from '../lib/init.mjs';
import { whichAgent } from '../lib/init-agent.mjs';

const INIT = fileURLToPath(new URL('../lib/init.mjs', import.meta.url));
const SCRIPT = fileURLToPath(new URL('../desk.sh', import.meta.url));
const BASH = process.env.DESK_BASH ?? 'C:\\Program Files\\Git\\bin\\bash.exe';
const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));

function tmpDir() {
  const d = mkdtempSync(join(tmpdir(), 'init-'));
  roots.push(d);
  return d;
}
const tmpFile = () => join(tmpDir(), 'wt-profile');

function gitRepo(files = {}) {
  const dir = tmpDir();
  spawnSync('git', ['init', '-q'], { cwd: dir });
  for (const [name, body] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  return dir;
}

function gitConfig(repo, ...args) {
  const r = spawnSync('git', ['config', '--local', ...args], { cwd: repo, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

function gitDir() {
  const r = process.platform === 'win32'
    ? spawnSync('where', ['git'], { encoding: 'utf8' })
    : spawnSync('which', ['git'], { encoding: 'utf8' });
  return dirname(r.stdout.split(/\r?\n/)[0].trim());
}

function scripted(answers) {
  const asked = [];
  const ask = async (q) => { asked.push(q); return answers.length ? answers.shift() : ''; };
  ask.asked = asked;
  return ask;
}

const COPY = { key: 'desk.copy', value: '.env', reason: 'r' };
const SETUP = { key: 'desk.setup', value: 'npm ci', reason: 'r' };
const files = (...s) => () => s;

test('declining the agent falls back to file checks', async () => {
  const repo = gitRepo();
  let called = 0;
  const ask = scripted(['n', 'a', '']);
  await runInit({ repo, ask, print: () => {}, agent: 'claude', wtProfileFile: tmpFile(),
    suggest: { files: files(COPY), agent: () => { called++; return [SETUP]; } } });
  assert.equal(called, 0);
  assert.equal(gitConfig(repo, '--get-all', 'desk.copy'), '.env');
  assert.match(ask.asked[0], /read this repo and suggest settings/);
});

test('accepted suggestions are written and skipped ones are not', async () => {
  const repo = gitRepo();
  const answers = ['n', 'a', 's', ''];
  await runInit({ repo, ask: scripted(answers), print: () => {}, agent: 'claude', wtProfileFile: tmpFile(),
    suggest: { files: files(COPY, SETUP), agent: () => null } });
  assert.equal(gitConfig(repo, '--get-all', 'desk.copy'), '.env');
  assert.equal(gitConfig(repo, '--get', 'desk.setup'), null);
});

test('an edited value is written as edited', async () => {
  const repo = gitRepo();
  await runInit({ repo, ask: scripted(['e', 'yarn install', '']), print: () => {}, agent: null,
    wtProfileFile: tmpFile(), suggest: { files: files(SETUP), agent: () => null } });
  assert.equal(gitConfig(repo, '--get', 'desk.setup'), 'yarn install');
});

test('an agent that fails falls back to file checks', async () => {
  const repo = gitRepo();
  const out = [];
  await runInit({ repo, ask: scripted(['y', 'a', '']), print: (l) => out.push(l), agent: 'claude',
    wtProfileFile: tmpFile(), suggest: { files: files(COPY), agent: () => null } });
  assert.ok(out.some((l) => /no suggestions/.test(l)));
  assert.equal(gitConfig(repo, '--get-all', 'desk.copy'), '.env');
});

test('the wt profile question saves the answer', async () => {
  const wt = tmpFile();
  await runInit({ repo: gitRepo(), ask: scripted(['My Bash']), print: () => {}, agent: null,
    wtProfileFile: wt, suggest: { files: files(), agent: () => null } });
  assert.equal(readFileSync(wt, 'utf8'), 'My Bash\n');
});

test('node lib/init.mjs over piped answers writes the accepted setting and exits 0', () => {
  const repo = gitRepo({ '.gitignore': '.env\n', '.env': 'A=1' });
  const env = { ...process.env, PATH: [dirname(process.execPath), gitDir()].join(delimiter) };
  assert.equal(whichAgent(env), null);
  const wt = tmpFile();
  const r = spawnSync(process.execPath, [INIT, '--repo', repo, '--base', 'origin/main',
    '--wt-profile-file', wt], { input: 'a\n', encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(gitConfig(repo, '--get-all', 'desk.copy'), '.env');
  assert.equal(existsSync(wt), false);
});

function deskInit(cwdRepo, extraEnv, input) {
  const env = { ...process.env, PATH: [dirname(process.execPath), gitDir()].join(delimiter), ...extraEnv };
  return { env, run: () => spawnSync(BASH, [SCRIPT, '--repo', cwdRepo, '--init'], { input, encoding: 'utf8', env }) };
}

test('desk.sh --init outside a repo exits non-zero with not a git repo', () => {
  const { run } = deskInit(tmpDir(), { DESK_WT_PROFILE_FILE: tmpFile() }, '');
  const r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not a git repo/);
});

test('init prints the current values and the base branch first', async () => {
  const repo = gitRepo();
  spawnSync('git', ['config', 'desk.setup', 'pnpm install'], { cwd: repo });
  const out = [];
  let firstQuestionAt = -1;
  const ask = async () => { if (firstQuestionAt < 0) firstQuestionAt = out.length; return ''; };
  await runInit({ repo, base: 'origin/dev', ask, print: (l) => out.push(l), agent: null,
    wtProfileFile: tmpFile(), suggest: { files: files(COPY), agent: () => null } });
  const before = out.slice(0, firstQuestionAt).join('\n');
  assert.match(before, /pnpm install/);
  assert.match(before, /origin\/dev/);
});

test('desk.sh --init in a repo hands off with its base branch and profile file', () => {
  const root = tmpDir();
  const origin = join(root, 'origin.git');
  const repo = join(root, 'app');
  const g = (cwd, ...a) => assert.equal(spawnSync('git', a, { cwd, encoding: 'utf8' }).status, 0);
  g(root, 'init', '-q', '--bare', '-b', 'dev', origin);
  g(root, 'clone', '-q', origin, repo);
  g(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'i');
  g(repo, 'push', '-q', 'origin', 'dev');
  g(repo, 'remote', 'set-head', 'origin', 'dev');
  const wt = tmpFile();
  const { env, run } = deskInit(repo, { DESK_WT_PROFILE_FILE: wt }, 'My Bash\n');
  assert.equal(whichAgent(env), null);
  const r = run();
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /origin\/dev/);
  assert.equal(readFileSync(wt, 'utf8'), 'My Bash\n');
});

test("the CLI's agent suggester passes agentSuggestions a spawn and env", async () => {
  let calls = 0;
  const spawn = () => {
    calls++;
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => child.emit('close', 1));
    return child;
  };
  const out = await cliSuggest({ spawn, env: { PATH: '' } }).agent('claude', '.');
  assert.equal(out, null);
  assert.equal(calls, 1);
});

test('--help lists --init', () => {
  const r = spawnSync(BASH, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.match(r.stdout, /--init/);
});
