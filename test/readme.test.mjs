import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { personalHits } from './name-rule.mjs';
import { parseContexts } from '../lib/contexts.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const SCRIPT = join(root, 'desk.sh');
const BASH = process.env.DESK_BASH ?? 'C:\\Program Files\\Git\\bin\\bash.exe';
const README = () => readFileSync(join(root, 'README.md'), 'utf8');

const HEADINGS = [
  '## Install',
  '## First run',
  '## desk --init',
  '## desk --doctor',
  '## Roles and groups',
  '## Starting a tab on a prompt',
  '## Using the terminal you are in',
  '## Cleaning up',
  '## Tab signals',
  '## Windows Terminal profile',
  '## Several Claude accounts',
  '## MCP profiles',
  '## Running Claude headless in a worktree',
  '## Troubleshooting',
];

/** The text of one `##` section: from its heading up to the next `##` heading or the end. */
function section(text, heading) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === heading);
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const next = rest.findIndex((l) => l.startsWith('## '));
  return (next < 0 ? rest : rest.slice(0, next)).join('\n');
}

/** Every fenced code block in text, as { lang, body }. */
function fences(text) {
  const out = [];
  const re = /```([\w-]*)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(text)) !== null) out.push({ lang: m[1], body: m[2] });
  return out;
}

test('README has its fourteen sections in order', () => {
  const headings = README().split('\n').filter((l) => l.startsWith('## '));
  assert.deepEqual(headings, HEADINGS);
});

test('every option the README shows appears in --help', () => {
  const help = spawnSync(BASH, [SCRIPT, '--help'], { encoding: 'utf8' }).stdout;
  for (const opt of ['--init', '--doctor', '--wt-profile', '--status', '--prune', '--roles', '--register', '--group', '--print', '--prompt', '--prompt-file', '--here', '--in-place', '--open', '--stale', '--json', '--signals']) {
    assert.ok(README().includes(opt), `README shows ${opt}`);
    assert.ok(help.includes(opt), `--help lists ${opt}`);
  }
});

test('the headless examples use the safe flags', () => {
  const body = section(README(), '## Running Claude headless in a worktree');
  const examples = fences(body).filter((f) => f.lang === 'bash' || f.lang === 'sh');
  assert.equal(examples.length, 2, 'two fenced examples: one review, one fix pass');
  const [review, fix] = examples.map((e) => e.body);
  for (const ex of [review, fix]) {
    assert.match(ex, /-p "[^"]+"/, 'the prompt sits directly after -p');
    assert.ok(ex.includes(`--strict-mcp-config --mcp-config '{"mcpServers":{}}'`), 'no MCP servers');
    assert.ok(!ex.includes('--bare'), 'no --bare');
    assert.ok(!ex.includes('--dangerously-skip-permissions'), 'no --dangerously-skip-permissions');
  }
  assert.ok(review.includes('--tools Read,Glob,Grep'), 'review is read-only');
  assert.ok(fix.includes('--permission-mode acceptEdits --allowedTools Bash,Edit,Write,Read'), 'fix pass edits with acceptEdits');
});

test('the contexts.json example parses', () => {
  const body = section(README(), '## Several Claude accounts');
  const json = fences(body).find((f) => f.lang === 'json');
  assert.ok(json, 'the section has a json block');
  const contexts = parseContexts(JSON.parse(json.body), { home: homedir() });
  assert.ok(contexts.length >= 1);
  assert.ok(contexts.some((c) => c.account !== null), 'at least one context has an account');
});

test('the roles example describes what feature** expands to', () => {
  const body = section(README(), '## Roles and groups');
  assert.ok(body.includes('one spec tab, three feature tabs and one bug tab'), 'feature** opens three feature tabs');
  assert.ok(!body.includes('two feature tabs'), 'no stale two-feature-tabs sentence');
});

test('README colour examples avoid a leading # so they paste into PowerShell', () => {
  assert.ok(!/--color\s+#/.test(README()), 'no --color #hex in README');
});

test('cmd-only syntax appears only in cmd-labelled code blocks', () => {
  const notCmd = fences(README()).filter((f) => f.lang !== 'cmd');
  assert.ok(!notCmd.some((f) => f.body.includes('%USERPROFILE%')), '%USERPROFILE% is not expanded by PowerShell or Git Bash, so it sits only in cmd blocks');
  assert.ok(!notCmd.some((f) => f.body.split('\n').some((l) => /^\s*set /.test(l))), 'set VAR=value only works in cmd, so it sits only in cmd blocks');
});

test('README passes the shipped-files rule', () => {
  assert.ok(README().includes('github.com/'));
  assert.deepEqual(personalHits(README()), []);
});
