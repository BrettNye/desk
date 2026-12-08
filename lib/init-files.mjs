// File-based suggestions for `desk init`: the fallback when no agent runs.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';

/** @typedef {{ key: 'desk.copy'|'desk.setup'|'desk.base'|'desk.pool', value: string, reason: string }} Suggestion */

const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm install'],
  ['package-lock.json', 'npm ci'],
  ['yarn.lock', 'yarn install'],
];

/** @returns {Suggestion[]} */
export function fileSuggestions(repo) {
  const suggestions = [];
  // --directory keeps an ignored directory (node_modules) as one entry instead of listing its contents.
  const r = spawnSync('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory'],
    { cwd: repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const entries = r.status === 0 ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
  for (const entry of entries) {
    if (entry.endsWith('/')) continue;
    if (/^\.env(\..+)?$/.test(basename(entry))) {
      suggestions.push({ key: 'desk.copy', value: entry, reason: 'ignored by git, so a new worktree lacks it' });
    }
  }
  for (const [file, cmd] of LOCKFILES) {
    if (existsSync(join(repo, file))) {
      suggestions.push({ key: 'desk.setup', value: cmd, reason: `${file} found` });
      break;
    }
  }
  return suggestions;
}
