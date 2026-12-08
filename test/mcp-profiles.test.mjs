import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseServerList, matches, denyList, loadProfile, accountKey, repoKey, settingsJson, ProfileError,
} from '../lib/mcp-profiles.mjs';

test('parseServerList keeps names with spaces and colons', () => {
  const text = [
    'Checking MCP server health…',
    '',
    'claude.ai Gmail 51c94595: https://x - ✔ Connected',
    'plugin:chrome-devtools-mcp:chrome-devtools: npx chrome-devtools-mcp@1.11.0 - ✔ Connected',
    'plugin:design:google calendar:  (HTTP) - - Not configured',
    '',
  ].join('\r\n');
  assert.deepEqual(parseServerList(text), [
    'claude.ai Gmail 51c94595',
    'plugin:chrome-devtools-mcp:chrome-devtools',
    'plugin:design:google calendar',
  ]);
});

test('parseServerList deduplicates in order', () => {
  assert.deepEqual(parseServerList('a: x\nb: y\na: z\n'), ['a', 'b']);
});

test('a * entry matches by prefix, others exactly', () => {
  assert.equal(matches(['claude.ai Gmail*'], 'claude.ai Gmail 51c94595'), true);
  assert.equal(matches(['claude.ai Gmail'], 'claude.ai Gmail 51c94595'), false);
  assert.equal(matches(['claude.ai Gmail'], 'claude.ai Gmail'), true);
});

test('denyList blocks everything not kept and reports skipped keep entries', () => {
  const r = denyList(['a', 'b', 'claude.ai Gmail', 'claude.ai Gmail 1'], ['a', 'claude.ai Gmail*', 'zzz']);
  assert.deepEqual(r.deny, ['b']);
  assert.deepEqual(r.kept, ['a', 'claude.ai Gmail', 'claude.ai Gmail 1']);
  assert.deepEqual(r.skipped, ['zzz']);
});

test('denyList reports a * entry that matches nothing, with its *, so a typo shows', () => {
  const r = denyList(['a', 'claude.ai Gmail 1'], ['claude.ai Gmial*', 'claude.ai Gmail*', 'a']);
  assert.deepEqual(r.kept, ['a', 'claude.ai Gmail 1']);
  assert.deepEqual(r.skipped, ['claude.ai Gmial*']);
});

test('an empty keep denies everything', () => {
  const r = denyList(['a', 'b'], []);
  assert.deepEqual(r.deny, ['a', 'b']);
  assert.deepEqual(r.kept, []);
  assert.deepEqual(r.skipped, []);
});

function tmp() { return mkdtempSync(join(tmpdir(), 'mcpprof-')); }

test("the context's profile file wins over the shared one", () => {
  const dir = tmp();
  mkdirSync(join(dir, 'work'));
  writeFileSync(join(dir, 'dev.json'), JSON.stringify({ keep: ['shared'] }));
  writeFileSync(join(dir, 'work', 'dev.json'), JSON.stringify({ keep: ['ctx'] }));
  const r = loadProfile({ dir, context: 'work', name: 'dev' });
  assert.deepEqual(r.keep, ['ctx']);
  assert.equal(r.file, join(dir, 'work', 'dev.json'));
  assert.deepEqual(loadProfile({ dir, context: 'other', name: 'dev' }).keep, ['shared']);
  assert.deepEqual(loadProfile({ dir, context: null, name: 'dev' }).keep, ['shared']);
});

test('loadProfile names the file for missing, bad JSON, and a non-array keep', () => {
  const dir = tmp();
  writeFileSync(join(dir, 'bad.json'), '{nope');
  writeFileSync(join(dir, 'arr.json'), JSON.stringify({ keep: 'a' }));
  writeFileSync(join(dir, 'empty.json'), JSON.stringify({ keep: ['a', ''] }));
  for (const name of ['missing', 'bad', 'arr', 'empty']) {
    assert.throws(() => loadProfile({ dir, context: null, name }), (e) => {
      assert.ok(e instanceof ProfileError);
      assert.ok(e.message.includes(`${name}.json`), e.message);
      return true;
    });
  }
});

test('repoKey is the same for backslash, forward-slash and different-case forms of one path', () => {
  const a = repoKey('C:\\Users\\someone\\work');
  assert.equal(a, repoKey('C:/Users/someone/work'));
  assert.equal(a, repoKey('c:/USERS/someone/work/'));
  assert.equal(a, repoKey('c:/users/someone/WORK'));
  assert.match(a, /^work-[0-9a-f]{8}$/);
  assert.notEqual(a, repoKey('C:/Users/someone/other'));
  assert.match(repoKey('C:/my repo/Foo Bar'), /^foo bar-[0-9a-f]{8}$/);
});

test('accountKey is the directory basename, or default', () => {
  assert.equal(accountKey('C:\\Users\\someone\\.claude-work'), '.claude-work');
  assert.equal(accountKey('/home/u/.claude-work/'), '.claude-work');
  assert.equal(accountKey(null), 'default');
  assert.equal(accountKey(undefined), 'default');
  assert.equal(accountKey(''), 'default');
});

test('settingsJson writes deniedMcpServers', () => {
  assert.deepEqual(JSON.parse(settingsJson(['a b', 'c'])), {
    deniedMcpServers: [{ serverName: 'a b' }, { serverName: 'c' }],
  });
});
