// Which context, and so which Claude account, a repo belongs to.
// Shape: { "contexts": [{ "name": "work", "paths": ["~/work"], "account": "~/.claude-work" }] }
// `profile` is read as `account`, so an existing deskd.json works unchanged; other keys are ignored.
import { existsSync, readFileSync } from 'node:fs';

export class ContextsError extends Error {
  constructor(message) { super(message); this.name = 'ContextsError'; }
}

function slashes(p) {
  const s = String(p).split(String.fromCharCode(92)).join('/');
  return s.length > 1 ? s.replace(/\/+$/, '') : s;
}
const key = (p) => slashes(p).toLowerCase();

function expandHome(p, home) {
  const s = slashes(p);
  if (s === '~') return slashes(home);
  if (s.startsWith('~/')) return `${slashes(home)}${s.slice(1)}`;
  return s;
}

/** The file to read, or null for "no contexts". A set variable is final, even if the file is missing. */
export function contextsPath(env, home) {
  if (env.DESK_CONTEXTS) return env.DESK_CONTEXTS;
  const dir = `${slashes(home)}/.config/desk`;
  if (existsSync(`${dir}/contexts.json`)) return `${dir}/contexts.json`;
  if (env.DESKD_CONFIG) return env.DESKD_CONFIG;
  if (existsSync(`${dir}/deskd.json`)) return `${dir}/deskd.json`;
  return null;
}

export function parseContexts(json, { home }) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.contexts)) {
    throw new ContextsError('contexts file needs a "contexts" array');
  }
  const names = new Set();
  return json.contexts.map((c, i) => {
    if (!c || typeof c.name !== 'string' || !c.name) throw new ContextsError(`context #${i} needs a name`);
    if (names.has(c.name)) throw new ContextsError(`duplicate context name ${c.name}`);
    names.add(c.name);
    if (!Array.isArray(c.paths) || c.paths.length === 0) throw new ContextsError(`context ${c.name} needs paths`);
    const account = c.account ?? c.profile ?? null;
    return {
      name: c.name,
      paths: c.paths.map((p) => expandHome(p, home)),
      account: account ? expandHome(account, home) : null,
    };
  });
}

export function loadContexts({ env, home }) {
  const path = contextsPath(env, home);
  if (!path || !existsSync(path)) return [];
  let json;
  try { json = JSON.parse(readFileSync(path, 'utf8')); }
  catch (e) { throw new ContextsError(`contexts file ${path} is not valid JSON: ${e.message}`); }
  return parseContexts(json, { home });
}

function isUnder(root, path) {
  const r = key(root), p = key(path);
  return p === r || p.startsWith(`${r}/`);
}

/** The one context whose path is a whole-segment prefix of repoPath; null if none. */
export function contextFor(contexts, repoPath) {
  const hits = contexts.filter((c) => c.paths.some((p) => isUnder(p, repoPath)));
  if (hits.length === 0) return null;
  if (hits.length > 1) {
    throw new ContextsError(`repo ${repoPath} is under more than one context: ${hits.map((c) => c.name).join(', ')}`);
  }
  return hits[0];
}
