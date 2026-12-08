import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

test('desk.sh finds its helpers under lib', () => {
  const sh = readFileSync(`${root}/desk.sh`, 'utf8');
  assert.equal(/\/deskd\//.test(sh), false);
  assert.ok(sh.includes('/lib/tab-context.mjs'));
  assert.ok(sh.includes('/lib/mcp-profiles.mjs'));
  assert.ok(existsSync(`${root}/lib/tab-context.mjs`));
  assert.equal(existsSync(`${root}/deskd`), false);
});
