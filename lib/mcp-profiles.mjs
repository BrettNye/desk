// MCP profiles: a keep-list of server names turned into a deny-list for `--settings`.
// Names are exactly as `claude mcp list` prints them (the text before the first ": ").
import { readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export class ProfileError extends Error {
  constructor(message) { super(message); this.name = 'ProfileError'; }
}

/** Server names from `claude mcp list` output, deduplicated, in order. */
export function parseServerList(text) {
  const names = [];
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/\r$/, '');
    const i = line.indexOf(': ');
    if (i <= 0) continue;
    const name = line.slice(0, i);
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** Exact match, or prefix match for an entry ending in `*`. */
export function matches(keep, name) {
  return keep.some((k) => (k.endsWith('*') ? name.startsWith(k.slice(0, -1)) : k === name));
}

export function denyList(names, keep) {
  const deny = [], kept = [];
  for (const n of names) (matches(keep, n) ? kept : deny).push(n);
  // Keep entries matching no server, a `*` one included (with its `*`), so a typo shows in --print.
  const skipped = keep.filter((k) => !names.some((n) => matches([k], n)));
  return { deny, kept, skipped };
}

function readProfile(file) {
  let text;
  try { text = readFileSync(file, 'utf8'); }
  catch (e) { throw new ProfileError(`cannot read MCP profile ${file}: ${e.code ?? e.message}`); }
  let data;
  try { data = JSON.parse(text); }
  catch (e) { throw new ProfileError(`MCP profile ${file} is not valid JSON: ${e.message}`); }
  const keep = data?.keep;
  if (!Array.isArray(keep) || keep.some((k) => typeof k !== 'string' || k === '')) {
    throw new ProfileError(`MCP profile ${file}: "keep" must be an array of non-empty strings`);
  }
  return { keep, file };
}

/** The context's file wins over the shared one; with no context only the shared one is tried. */
export function loadProfile({ dir, context, name }) {
  if (context) {
    const own = join(dir, context, `${name}.json`);
    if (existsSync(own)) return readProfile(own);
  }
  return readProfile(join(dir, `${name}.json`));
}

const parts = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '');

export function accountKey(accountDir) {
  if (!accountDir) return 'default';
  return parts(accountDir).split('/').pop() || 'default';
}

export function repoKey(mainPath) {
  const p = parts(mainPath).toLowerCase();
  const hash = createHash('sha1').update(p).digest('hex').slice(0, 8);
  return `${p.split('/').pop()}-${hash}`;
}

/** The settings file of a profile; `extra` is what else the tab's one `--settings` file must carry. */
export function settingsJson(deny, extra = {}) {
  return JSON.stringify({ ...extra, deniedMcpServers: deny.map((serverName) => ({ serverName })) });
}
