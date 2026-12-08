// `desk --init`: walks a repo through its desk.* settings. The model only suggests; this file
// writes every setting itself, with `git config --local`.
import { spawn, spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fileSuggestions } from './init-files.mjs';
import { whichAgent, agentSuggestions } from './init-agent.mjs';

function git(repo, ...args) {
  const r = spawnSync('git', ['-C', repo, 'config', '--local', ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.replace(/\r/g, '').trim() : null;
}

function currentValues(repo) {
  const lines = [];
  const copy = git(repo, '--get-all', 'desk.copy');
  if (copy) for (const c of copy.split('\n')) lines.push(`desk.copy = ${c}`);
  for (const k of ['setup', 'base', 'pool', 'mcp']) {
    const v = git(repo, '--get', `desk.${k}`);
    if (v) lines.push(`desk.${k} = ${v}`);
  }
  const pre = git(repo, '--get-regexp', '^desk\\.prefix\\.');
  if (pre) for (const p of pre.split('\n')) lines.push(p.replace(' ', ' = '));
  return lines;
}

export async function runInit({ repo, base, ask, print, suggest, agent, wtProfileFile }) {
  print('Current desk settings:');
  const cur = currentValues(repo);
  if (cur.length) cur.forEach((l) => print(`  ${l}`)); else print('  (none set)');
  print(`New worktrees start from: ${base ?? '(unknown)'}`);

  let suggestions = null;
  if (agent) {
    const a = (await ask(`Let ${agent} read this repo and suggest settings? It reads files only, and the run uses your account. [y/N] `)).trim().toLowerCase();
    if (a === 'y' || a === 'yes') {
      suggestions = await suggest.agent(agent, repo);
      if (suggestions === null) print('The agent gave no suggestions; using file checks instead.');
    }
  }
  if (suggestions === null) suggestions = suggest.files(repo);

  for (const s of suggestions) {
    print(`${s.key} = ${s.value}   (${s.reason})`);
    const a = (await ask('[a]ccept / [e]dit / [s]kip: ')).trim().toLowerCase();
    let value;
    if (a === 'a') value = s.value;
    else if (a === 'e') value = (await ask(`${s.key} value: `)).trim();
    else continue;
    if (!value) continue;
    if (s.key === 'desk.copy') {
      const have = (git(repo, '--get-all', 'desk.copy') ?? '').split('\n');
      if (!have.includes(value)) git(repo, '--add', 'desk.copy', value);
    } else {
      git(repo, s.key, value);
    }
    print(`set ${s.key}`);
  }

  if (wtProfileFile && !hasProfile(wtProfileFile)) {
    const name = (await ask('Windows Terminal profile for desk tabs (blank keeps the default profile): ')).trim();
    if (name) {
      mkdirSync(dirname(wtProfileFile), { recursive: true });
      writeFileSync(wtProfileFile, `${name}\n`);
    }
  }
}

function hasProfile(file) {
  return existsSync(file) && readFileSync(file, 'utf8').trim() !== '';
}

export function cliSuggest({ spawn: sp, env }) {
  return { files: fileSuggestions, agent: (kind, repo) => agentSuggestions(kind, repo, { spawn: sp, env }) };
}

async function main() {
  const argv = process.argv.slice(2);
  const opt = (n) => { const i = argv.indexOf(n); return i < 0 ? undefined : argv[i + 1]; };
  const repo = opt('--repo');
  if (!repo) { console.error('init: --repo is required'); process.exit(2); }
  const rl = createInterface({ input: process.stdin });
  const lines = rl[Symbol.asyncIterator]();
  const ask = async (q) => {
    process.stdout.write(q);
    const { value, done } = await lines.next();
    if (done) { process.stdout.write('\n'); return ''; }
    return value;
  };
  await runInit({ repo, base: opt('--base'), ask, print: (l) => console.log(l),
    suggest: cliSuggest({ spawn, env: process.env }), agent: whichAgent(process.env),
    wtProfileFile: opt('--wt-profile-file') });
  rl.close();
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main().then(() => process.exit(0), (e) => { console.error(e.message); process.exit(1); });
}
