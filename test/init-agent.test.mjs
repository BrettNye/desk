// Probe 2026-12-07, claude 2.1.339 (Claude Code), `--output-format json --json-schema ...`:
// top-level keys: duration_api_ms, stop_reason, session_id, total_cost_usd, usage, modelUsage,
// permission_denials, terminal_reason, fast_mode_state, fast_mode_disabled_reason,
// subagent_stats, safety_stops, is_error, num_turns, subtype, api_error_status, result,
// structured_output, ttft_ms, type, duration_ms, uuid, ... `result` is a STRING holding the
// JSON text; `structured_output` is an OBJECT ({ suggestions: [...] }).
// Read-only probe: `claude -p "Create file x.txt containing hi" --tools Read,Glob,Grep` left no x.txt.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { whichAgent, agentCommand, parseSuggestions, agentSuggestions } from '../lib/init-agent.mjs';

const ONE = { key: 'desk.setup', value: 'npm ci', reason: 'r' };
const shape = (extra) => ({ type: 'result', subtype: 'success', is_error: false, num_turns: 5,
  stop_reason: 'tool_use', result: '', ...extra });

function fakeSpawn(code, out) {
  return () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    setImmediate(() => { child.stdout.emit('data', Buffer.from(out)); child.emit('close', code); });
    return child;
  };
}

test('claude is found only when claudeCommand resolves a real binary', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ia-'));
  writeFileSync(join(dir, 'claude.exe'), '');
  assert.equal(whichAgent({ PATH: dir }), 'claude');
  assert.equal(whichAgent({ PATH: '' }), null);
});

test('the claude command is read-only with no MCP servers', () => {
  const [, args] = agentCommand('claude', { prompt: 'P', env: {} });
  const flat = args.join(' ');
  assert.equal(args[args.indexOf('-p') + 1], 'P');
  assert.match(flat, /--tools Read,Glob,Grep/);
  assert.match(flat, /--strict-mcp-config --mcp-config \{"mcpServers":\{\}\}/);
  assert.match(flat, /--output-format json/);
  assert.match(flat, /--json-schema/);
  assert.doesNotMatch(flat, /Edit|Write|Bash/);
});

test('only known keys with string values survive parsing', () => {
  const out = parseSuggestions({ suggestions: [
    ONE,
    { key: 'core.editor', value: 'vim', reason: 'r' },
    { key: 'desk.copy', value: 5, reason: 'r' },
    { key: 'desk.base', value: 'dev', reason: 'docs' },
  ] });
  assert.deepEqual(out, [ONE, { key: 'desk.base', value: 'dev', reason: 'docs' }]);
});

test('a failed or unparseable run yields null', async () => {
  assert.equal(await agentSuggestions('claude', '.', { spawn: fakeSpawn(1, ''), env: {} }), null);
  assert.equal(await agentSuggestions('claude', '.', { spawn: fakeSpawn(0, 'not json'), env: {} }), null);
});

test('a claude JSON result yields its structured_output suggestions', async () => {
  const out = JSON.stringify(shape({ structured_output: { suggestions: [ONE] } }));
  assert.deepEqual(await agentSuggestions('claude', '.', { spawn: fakeSpawn(0, out), env: {} }), [ONE]);
});

test('a claude result without structured_output falls back to parsing result', async () => {
  const out = JSON.stringify(shape({ result: JSON.stringify({ suggestions: [ONE] }) }));
  assert.deepEqual(await agentSuggestions('claude', '.', { spawn: fakeSpawn(0, out), env: {} }), [ONE]);
});
