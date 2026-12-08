import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeCommand } from '../lib/claude-bin.mjs';

test('claude.exe on PATH is used directly', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cb-'));
  writeFileSync(join(dir, 'claude.exe'), '');
  const [bin, args] = claudeCommand({ PATH: dir });
  assert.equal(bin, join(dir, 'claude.exe'));
  assert.deepEqual(args, []);
});

test('a claude.cmd shim resolves to node and its script', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cb-'));
  writeFileSync(join(dir, 'claude.cmd'),
    '@"%dp0%\\node.exe" "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\cli.js" %*\r\n');
  const [bin, args] = claudeCommand({ PATH: dir });
  assert.equal(bin, process.execPath);
  assert.deepEqual(args, [join(dir, 'node_modules\\@anthropic-ai\\claude-code\\cli.js')]);
});

test('nothing on PATH falls back to plain claude', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cb-'));
  assert.deepEqual(claudeCommand({ PATH: dir }), ['claude', []]);
  assert.deepEqual(claudeCommand({ PATH: '' }), ['claude', []]);
});
