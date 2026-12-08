import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { personalHits } from './name-rule.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const OWNER = 'Bre' + 'tt' + 'Nye';
const FIRST = 'Bre' + 'tt';

test('shipped files name no person, employer or home folder', () => {
  const files = spawnSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' }).stdout
    .split('\n').filter((f) => f && !f.startsWith('docs/') && f !== 'LICENSE')
    .filter((f) => existsSync(join(root, f)));
  assert.ok(files.includes('test/shipped-files.test.mjs'));
  const hits = files.filter((f) => personalHits(readFileSync(join(root, f), 'utf8')).length);
  assert.deepEqual(hits, []);
});

test('the repo\'s own clone URL is allowed and any other name is not', () => {
  assert.deepEqual(personalHits('git clone https://github.com/' + OWNER + '/desk.git'), []);
  assert.notEqual(personalHits('https://github.com/' + OWNER + '/other').length, 0);
  assert.notEqual(personalHits('written by ' + FIRST + ' here').length, 0);
  assert.notEqual(personalHits('employer: crew' + 'tracks').length, 0);
  assert.notEqual(personalHits('C:\\Users\\anyone\\x').length, 0);
  assert.deepEqual(personalHits('C:\\Users\\someone\\x'), []);
});
