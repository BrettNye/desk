// desk --doctor: read-only checks of the tools, accounts, MCP profiles and repo
// settings desk relies on. Every lookup goes through `deps`, so the checks run
// in tests without the real machine.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { contextsPath, loadContexts } from './contexts.mjs';
import { loadProfile } from './mcp-profiles.mjs';

const ok = (check, detail = '') => ({ level: 'ok', check, detail });
const warn = (check, detail) => ({ level: 'warn', check, detail });
const fail = (check, detail) => ({ level: 'FAIL', check, detail });

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Windows Terminal's settings file: DESK_WT_SETTINGS, else the first install that has one. */
function wtSettingsPath(env, exists) {
  if (env.DESK_WT_SETTINGS) return env.DESK_WT_SETTINGS;
  const local = env.LOCALAPPDATA;
  if (!local) return null;
  return [
    `${local}/Packages/Microsoft.WindowsTerminal_8wekyb3d8bbwe/LocalState/settings.json`,
    `${local}/Packages/Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe/LocalState/settings.json`,
    `${local}/Microsoft/Windows Terminal/settings.json`,
  ].find((p) => exists(p)) ?? null;
}

function tool(results, deps, cmd, check, missing) {
  const at = deps.which(cmd);
  results.push(at ? ok(check, at) : missing(check, `${cmd} is not on PATH`));
}

export function runChecks(input, deps) {
  const { env, home, nodeVersion, mcpDir, roleProfiles, wtProfile, repo } = input;
  const results = [];

  tool(results, deps, 'git', 'git', fail);
  tool(results, deps, 'wt', 'wt.exe', (check, detail) => warn(check, `${detail}; without it only --in-place opens a tab`));
  const major = Number(/^v?(\d+)/.exec(nodeVersion)?.[1] ?? 0);
  results.push(major >= 22 ? ok('node', nodeVersion) : fail('node', `${nodeVersion}; desk needs Node 22 or later`));
  tool(results, deps, 'claude', 'claude', warn);

  let contexts = [];
  try {
    contexts = loadContexts({ env, home });
    const path = contextsPath(env, home);
    results.push(ok('contexts', path && existsSync(path) ? path : 'none'));
  } catch (e) {
    results.push(fail('contexts', e.message));
  }
  for (const c of contexts) {
    if (!c.account) continue;
    results.push(deps.exists(c.account) ? ok(`account ${c.name}`, c.account)
      : fail(`account ${c.name}`, `${c.account} does not exist`));
  }

  const profiles = new Map();
  for (const [role, name] of roleProfiles) profiles.set(name, [...(profiles.get(name) ?? []), role]);
  if (repo?.mcp) profiles.set(repo.mcp, [...(profiles.get(repo.mcp) ?? []), 'desk.mcp']);
  for (const [name, users] of profiles) {
    try {
      loadProfile({ dir: mcpDir, context: null, name });
      results.push(ok(`mcp profile ${name}`, `used by ${users.join(', ')}`));
    } catch (e) {
      results.push(fail(`mcp profile ${name}`, `${e.message} (used by ${users.join(', ')})`));
    }
  }

  if (wtProfile) {
    const settings = wtSettingsPath(env, deps.exists);
    let text = null;
    try { if (settings) text = deps.readText(settings); } catch { text = null; }
    if (text === null) results.push(warn('wt profile', 'Windows Terminal settings.json not found'));
    else if (new RegExp(`"name"\\s*:\\s*"${escapeRe(wtProfile)}"`).test(text)) results.push(ok('wt profile', wtProfile));
    else results.push(warn('wt profile', `no profile named ${wtProfile} in ${settings}`));
  }

  if (repo) {
    const r = deps.git(repo.main, 'rev-parse', '-q', '--verify', `${repo.base}^{commit}`);
    results.push(r.code === 0 ? ok('desk.base', repo.base) : fail('desk.base', `${repo.base} does not resolve`));
    for (const p of repo.copies) {
      results.push(deps.exists(`${repo.main}/${p}`) ? ok(`desk.copy ${p}`)
        : warn(`desk.copy ${p}`, 'not in the main checkout'));
    }
  }
  return results;
}

export function format(results) {
  return results.map((r) => `${r.level.padEnd(4)}  ${r.check}${r.detail ? `  ${r.detail}` : ''}\n`).join('');
}

export const exitCode = (results) => (results.some((r) => r.level === 'FAIL') ? 1 : 0);

function parseArgs(argv) {
  const a = { roleProfiles: [], copies: [] };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i + 1];
    switch (argv[i]) {
      case '--mcp-dir': a.mcpDir = v; i++; break;
      case '--wt-profile-file': a.wtProfileFile = v; i++; break;
      case '--role': { const k = v.indexOf('='); a.roleProfiles.push([v.slice(0, k), v.slice(k + 1)]); i++; break; }
      case '--repo': a.repo = v; i++; break;
      case '--base': a.base = v; i++; break;
      case '--copy': a.copies.push(v); i++; break;
      case '--mcp': a.mcp = v; i++; break;
      default: throw new Error(`unknown argument ${argv[i]}`);
    }
  }
  return a;
}

const realDeps = {
  which: (cmd) => {
    const r = spawnSync('where', [cmd], { encoding: 'utf8' });
    return r.status === 0 ? r.stdout.split(/\r?\n/)[0] : null;
  },
  exists: existsSync,
  readText: (p) => readFileSync(p, 'utf8'),
  git: (cwd, ...args) => {
    const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
    return { code: r.status, out: r.stdout };
  },
};

export async function main(argv, env = process.env, io = { out: process.stdout }) {
  const a = parseArgs(argv);
  let wtProfile = null;
  if (a.wtProfileFile && existsSync(a.wtProfileFile)) {
    wtProfile = readFileSync(a.wtProfileFile, 'utf8').split(/\r?\n/)[0] || null;
  }
  const input = {
    env, home: homedir(), nodeVersion: process.version, mcpDir: a.mcpDir, roleProfiles: a.roleProfiles, wtProfile,
    repo: a.repo ? { main: a.repo, base: a.base, copies: a.copies, mcp: a.mcp || null } : null,
  };
  const results = runChecks(input, realDeps);
  io.out.write(format(results));
  return exitCode(results);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).then((code) => process.exit(code),
    (e) => { console.error(`desk: ${e.message}`); process.exit(1); });
}
