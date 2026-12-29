import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { signalSettings } from '../lib/signals.mjs';
import { settingsJson } from '../lib/mcp-profiles.mjs';

const BASH = process.env.DESK_BASH ?? 'C:\\Program Files\\Git\\bin\\bash.exe';

/** What each event's hook really prints, run by bash as Claude Code runs it. */
function printed(event) {
  return signalSettings().hooks[event].map((h) => {
    const r = spawnSync(BASH, ['-c', h.hooks[0].command], { encoding: 'utf8', input: '{}' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  });
}

test('each hook prints one terminalSequence, a Windows Terminal ring for its state', () => {
  const ring = (n) => [{ terminalSequence: `\u001b]9;4;${n}\u0007` }];
  assert.deepEqual(printed('UserPromptSubmit'), ring('3;0'));
  assert.deepEqual(printed('PostToolBatch'), ring('3;0'));
  assert.deepEqual(printed('PreToolUse'), ring('4;50'));
  assert.deepEqual(printed('Notification'), ring('4;50'));
  assert.deepEqual(printed('Stop'), ring('1;100'));
  assert.deepEqual(printed('StopFailure'), ring('2;25'));
  assert.deepEqual(printed('Interrupt'), ring('0;0'));
  assert.deepEqual(printed('SessionEnd'), ring('0;0'));
});

test('waiting, done and failed differ in fill, since the tab ring has no colour per state', () => {
  const fill = (event) => printed(event)[0].terminalSequence.match(/;(\d+)\u0007$/)[1];
  assert.equal(new Set(['PreToolUse', 'Stop', 'StopFailure'].map(fill)).size, 3);
});

test('only tools that ask the user show the waiting ring, and no hook runs in the background', () => {
  const { hooks } = signalSettings();
  assert.equal(hooks.PreToolUse[0].matcher, 'AskUserQuestion|ExitPlanMode');
  assert.match(hooks.Notification[0].matcher, /permission_prompt/);
  assert.doesNotMatch(hooks.Notification[0].matcher, /idle_prompt/);
  // Claude Code ignores terminalSequence from an async hook.
  for (const [h] of Object.values(hooks)) assert.equal(h.hooks[0].async, undefined);
});

test('a profile file carries the deny-list and the hooks; without signals it is the deny-list alone', () => {
  const both = JSON.parse(settingsJson(['a'], signalSettings()));
  assert.deepEqual(both.deniedMcpServers, [{ serverName: 'a' }]);
  assert.ok(both.hooks.Stop);
  assert.equal(settingsJson(['a']), '{"deniedMcpServers":[{"serverName":"a"}]}');
});
