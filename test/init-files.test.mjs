import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileSuggestions } from '../lib/init-files.mjs';

function gitRepo(files, trackedExtra = []) {
  const dir = mkdtempSync(join(tmpdir(), 'init-files-'));
  spawnSync('git', ['init', '-q'], { cwd: dir });
  for (const [name, body] of Object.entries(files)) {
    const p = join(dir, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, body);
  }
  spawnSync('git', ['add', '-f', ...trackedExtra], { cwd: dir });
  return dir;
}

test('ignored .env files are suggested for desk.copy', () => {
  const repo = gitRepo({ '.gitignore': '.env*\n!.env.example\n', '.env': 'A=1', '.env.local': 'B=2',
    '.env.example': 'A=', 'api/.env': 'C=3' }, ['.env.example']);
  const sugg = fileSuggestions(repo);
  const copy = sugg.filter((s) => s.key === 'desk.copy').map((s) => s.value).sort();
  assert.deepEqual(copy, ['.env', '.env.local', 'api/.env']);
  assert.ok(sugg.every((s) => s.reason));
});

test('the lockfile picks the setup command', () => {
  const setup = (files) => fileSuggestions(gitRepo(files)).filter((s) => s.key === 'desk.setup');
  const both = setup({ 'pnpm-lock.yaml': '', 'package-lock.json': '' });
  assert.equal(both.length, 1);
  assert.equal(both[0].value, 'pnpm install');
  assert.ok(both[0].reason);
  assert.equal(setup({ 'package-lock.json': '' })[0].value, 'npm ci');
  assert.equal(setup({ 'yarn.lock': '' })[0].value, 'yarn install');
});

test('a repo with neither gets no suggestions', () => {
  assert.deepEqual(fileSuggestions(gitRepo({ 'a.txt': 'x' })), []);
});

test('files inside an ignored node_modules are never suggested', () => {
  const repo = gitRepo({ '.gitignore': 'node_modules/\n.env\ntools/.env/\n', '.env': 'A=1',
    'node_modules/pkg/.env': 'X=1', 'tools/.env/pyvenv.cfg': 'v' });
  const copy = fileSuggestions(repo).filter((s) => s.key === 'desk.copy').map((s) => s.value);
  assert.deepEqual(copy, ['.env']);
});
