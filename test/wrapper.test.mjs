import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const CMD = join(root, 'desk.cmd');
const BUILTIN = ['spec', 'feature', 'bug', 'review', 'merge'];
const BS = String.fromCharCode(92);

const roleNames = (out) => out.split('\n').map((l) => l.trim().split(' ')[0]);

function gitBash() {
  const r = spawnSync('where', ['git.exe'], { encoding: 'utf8' });
  for (const line of r.stdout.split('\n').map((s) => s.trim()).filter(Boolean)) {
    const dir = resolve(line, '..', '..');
    const bash = join(dir, 'bin', 'bash.exe');
    const probe = spawnSync(bash, ['-c', 'echo ok'], { encoding: 'utf8' });
    if (probe.status === 0) return { bash, dir };
  }
  throw new Error('Git Bash not found');
}

test('desk.cmd runs desk.sh through Git Bash and passes arguments', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'desk-wrap-'));
  const env = { ...process.env, DESK_ROLES: join(tmp, 'roles') };
  const r = spawnSync('cmd.exe', ['/d', '/c', CMD, '--roles'], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  for (const role of BUILTIN) assert.ok(roleNames(r.stdout).includes(role), role);
  const q = spawnSync('cmd.exe', ['/d', '/c', CMD, '--register', 'x y'], { encoding: 'utf8', env });
  assert.notEqual(q.status, 0);
  assert.match(q.stderr, /role names are lowercase letters, digits and hyphens/);
  assert.doesNotMatch(q.stderr, /needs --color/);
});

test('desk.cmd explains a missing Git Bash and exits 1', () => {
  const r = spawnSync('cmd.exe', ['/d', '/c', CMD, '--roles'],
    { encoding: 'utf8', env: { ...process.env, DESK_BASH: 'C:/nope/bash.exe' } });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Git Bash not found/);
});

test('desk runs from Git Bash by its bare name', () => {
  const { bash, dir } = gitBash();
  const tmp = mkdtempSync(join(tmpdir(), 'desk-bare-'));
  const decoyDir = join(tmp, 'decoy');
  mkdirSync(decoyDir);
  const decoy = join(decoyDir, 'desk');
  writeFileSync(decoy, '#!/usr/bin/env bash\necho decoy\nexit 3\n');
  chmodSync(decoy, 0o755);
  const home = join(tmp, 'home');
  mkdirSync(home);
  const toPosix = (p) => p.split(BS).join('/').replace(/^([A-Za-z]):/, (_, d) => '/' + d.toLowerCase());
  const path = [toPosix(root), toPosix(decoyDir), toPosix(join(dir, 'usr', 'bin'))].join(':');
  const r = spawnSync(bash, ['-c', 'desk --roles'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: path, HOME: home, USERPROFILE: home, DESK_ROLES: join(tmp, 'roles') },
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /decoy/);
  for (const role of BUILTIN) assert.ok(roleNames(r.stdout).includes(role), role);
});
