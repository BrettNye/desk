import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadContexts, contextFor, ContextsError } from '../lib/contexts.mjs';

const slash = (p) => p.split(String.fromCharCode(92)).join('/');
function tmpHome() {
  const home = mkdtempSync(join(tmpdir(), 'desk-ctx-'));
  mkdirSync(join(home, '.config/desk'), { recursive: true });
  return home;
}
const homeFile = (home, name, contexts) =>
  writeFileSync(join(home, '.config/desk', name), JSON.stringify({ contexts }));

test('a contexts file maps a repo to its context and account', () => {
  const home = tmpHome();
  homeFile(home, 'contexts.json', [{ name: 'work', paths: ['~/work'], account: '~/.claude-work' }]);
  const contexts = loadContexts({ env: {}, home });
  const c = contextFor(contexts, `${slash(home)}/work/app`);
  assert.equal(c.name, 'work');
  assert.equal(c.account, `${slash(home)}/.claude-work`);
  assert.equal(contextFor(contexts, `${slash(home)}/other`), null);
});

test('profile is read as account so an old daemon config works', () => {
  const home = tmpHome();
  writeFileSync(join(home, '.config/desk/deskd.json'), JSON.stringify({
    contexts: [{ name: 'work', paths: ['~/work'], profile: '~/.claude-work', color: '#123456', queue: { loop: '10m' } }],
    repos: [], limits: {},
  }));
  const [c] = loadContexts({ env: {}, home });
  assert.deepEqual(c, { name: 'work', paths: [`${slash(home)}/work`], account: `${slash(home)}/.claude-work` });
});

test('contexts.json wins over the old daemon config', () => {
  const home = tmpHome();
  homeFile(home, 'contexts.json', [{ name: 'new', paths: ['~/new'] }]);
  homeFile(home, 'deskd.json', [{ name: 'old', paths: ['~/old'] }]);
  assert.deepEqual(loadContexts({ env: {}, home }).map((c) => c.name), ['new']);
});

test('no contexts file at all means no contexts', () => {
  const home = tmpHome();
  assert.deepEqual(loadContexts({ env: {}, home }), []);
  assert.equal(contextFor([], '/x/y'), null);
});

test('a repo under two contexts is an error naming both', () => {
  const contexts = [
    { name: 'a', paths: ['/w'], account: null },
    { name: 'b', paths: ['/w/app'], account: null },
  ];
  assert.throws(() => contextFor(contexts, '/w/app/x'), (e) =>
    e instanceof ContextsError && e.message.includes('a') && e.message.includes('b'));
});

test('a set but missing $DESK_CONTEXTS means no contexts, even with a home contexts.json', () => {
  const home = tmpHome();
  homeFile(home, 'contexts.json', [{ name: 'work', paths: ['~/work'] }]);
  const env = { DESK_CONTEXTS: join(home, 'nope.json') };
  assert.deepEqual(loadContexts({ env, home }), []);
  assert.deepEqual(loadContexts({ env: { DESKD_CONFIG: join(home, 'nope2.json') }, home: tmpHome() }), []);
});

test('a set $DESKD_CONFIG is final: missing means no contexts, existing beats the home deskd.json', () => {
  const home = tmpHome();
  homeFile(home, 'deskd.json', [{ name: 'old', paths: ['~/old'] }]);
  assert.deepEqual(loadContexts({ env: { DESKD_CONFIG: join(home, 'nope3.json') }, home }), []);
  const mine = join(home, 'mine.json');
  writeFileSync(mine, JSON.stringify({ contexts: [{ name: 'mine', paths: ['~/m'] }] }));
  assert.deepEqual(loadContexts({ env: { DESKD_CONFIG: mine }, home }).map((c) => c.name), ['mine']);
});

test('$DESK_CONTEXTS beats both home files', () => {
  const home = tmpHome();
  homeFile(home, 'contexts.json', [{ name: 'new', paths: ['~/new'] }]);
  homeFile(home, 'deskd.json', [{ name: 'old', paths: ['~/old'] }]);
  const third = join(home, 'third.json');
  writeFileSync(third, JSON.stringify({ contexts: [{ name: 'third', paths: ['~/t'] }] }));
  assert.deepEqual(loadContexts({ env: { DESK_CONTEXTS: third }, home }).map((c) => c.name), ['third']);
});
