// CLI for desk.sh: resolve a tab's context and Claude account, and write one MCP settings file
// per requested profile (deniedMcpServers = every server the account has, minus the profile's keep).
//   node tab-context.mjs --repo MAIN [--signals FILE] [--profile NAME]...
//   node tab-context.mjs --repo MAIN [--signals FILE] --scan
// --signals FILE: tab signals are on. FILE is rewritten for tabs with no profile, and every
// profile's settings file carries the same hooks, since a session takes one --settings file.
// Stdout (tab-separated): context, account, signals, servers, mcp lines. Stderr: `desk: ...` warnings.
// Exit 0 always, except usage errors (2). --scan (desk.sh --mcp-scan) rescans, prints the names
// for a person to read, and rewrites the settings files already written for this account and
// repo; it exits 1 when the scan fails. Env: DESK_CONTEXTS, DESKD_CONFIG, DESK_MCP_DIR, DESK_ACCOUNT (the
// explicit account; empty = the default one), CLAUDE_CONFIG_DIR (used only for a repo under no
// context), DESK_CLAUDE_FAKE, DESK_MCP_SCAN_TIMEOUT_MS (test-only).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ContextsError, contextFor, contextsPath, loadContexts } from './contexts.mjs';
import { claudeCommand, taskkill } from './claude-bin.mjs';
import {
  ProfileError, accountKey, denyList, loadProfile, parseServerList, repoKey, settingsJson,
} from './mcp-profiles.mjs';
import { signalSettings, writeSignals } from './signals.mjs';

const DAY_MS = 86_400_000;
const STALE_DAYS = 7;
const SCAN_TIMEOUT_MS = 120_000;
const DRAIN_MS = 1_000;
const WIN = process.platform === 'win32';
const slashes = (p) => String(p).replace(/\\/g, '/');
const oneLine = (s) => String(s).replace(/\s+/g, ' ').trim();
const dirKey = (p) => { const s = slashes(p).replace(/(.)\/+$/, '$1'); return WIN ? s.toLowerCase() : s; };
const sameDir = (a, b) => a !== null && b !== null && dirKey(a) === dirKey(b);

class UsageError extends Error {}

function parseArgs(argv) {
  const a = { repo: null, signals: null, scan: false, profiles: [] };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k === '--scan') a.scan = true;
    else if (k === '--repo' || k === '--signals' || k === '--profile') {
      const v = argv[++i];
      if (v === undefined || v === '') throw new UsageError(`${k} needs a value`);
      if (k === '--repo') a.repo = v; else if (k === '--signals') a.signals = v; else a.profiles.push(v);
    } else throw new UsageError(`unknown argument ${k}`);
  }
  if (!a.repo) throw new UsageError('--repo is required');
  if (a.scan && a.profiles.length) throw new UsageError('--scan takes no --profile');
  return a;
}

function readList(file) {
  try {
    const d = JSON.parse(readFileSync(file, 'utf8'));
    const at = Date.parse(d.scannedAt);
    if (Array.isArray(d.names) && Number.isFinite(at)) return { names: d.names, scannedAt: at };
  } catch { /* missing or unreadable: scan */ }
  return null;
}

/**
 * `claude mcp list` in the repo under the chosen account. Resolves { names } or { error }.
 * The deadline is real: on timeout the whole process tree is killed and the stdout pipe is
 * destroyed, so an MCP server grandchild holding it cannot keep us waiting. stderr is not piped.
 */
function scan({ repo, account, env }) {
  const childEnv = { ...env };
  if (account) childEnv.CLAUDE_CONFIG_DIR = account; else delete childEnv.CLAUDE_CONFIG_DIR;
  const [bin, pre] = env.DESK_CLAUDE_FAKE ? [process.execPath, [env.DESK_CLAUDE_FAKE]] : claudeCommand(childEnv);
  const timeout = Number(env.DESK_MCP_SCAN_TIMEOUT_MS) > 0 ? Number(env.DESK_MCP_SCAN_TIMEOUT_MS) : SCAN_TIMEOUT_MS;
  return new Promise((resolve) => {
    const child = spawn(bin, [...pre, 'mcp', 'list'], {
      cwd: repo, env: childEnv, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, detached: !WIN,
    });
    let stdout = '', settled = false, timedOut = false, timer = null, drainTimer = null;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(drainTimer);
      child.stdout.destroy();
      resolve(r);
    };
    const killTree = async () => {
      if (child.pid === undefined) return;
      if (WIN) await taskkill(child.pid, true);
      else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already gone */ } }
      child.kill('SIGKILL');
    };
    child.stdout.setEncoding('utf8').on('data', (d) => { stdout += d; });
    timer = setTimeout(async () => {
      if (settled) return;
      timedOut = true;
      await killTree();
      finish({ error: `the MCP server scan timed out after ${Math.round(timeout / 1000)}s` });
    }, timeout);
    child.on('error', (e) => finish({ error: `the MCP server scan failed: ${oneLine(e.message)}` }));
    child.on('exit', () => {
      // Leftover group members (POSIX) must not outlive the scan; then give the pipe a moment.
      if (!WIN) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* none left */ } }
      drainTimer = setTimeout(() => child.stdout.destroy(), DRAIN_MS);
    });
    child.on('close', (code) => {
      if (timedOut) return;
      if (code !== 0) finish({ error: `the MCP server scan failed (exit ${code}): ${oneLine(stdout).slice(0, 200)}` });
      else finish({ names: parseServerList(stdout) });
    });
  });
}

/**
 * After a rescan, rewrites every settings file already written for this account and repo from
 * the new list, each with its profile's keep. A profile now gone or bad leaves its file as it was.
 */
function regenerate({ dir, mcpDir, context, names, extra, out, warn }) {
  let files;
  try { files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort(); }
  catch { return; } // none written yet
  for (const f of files) {
    const name = f.slice(0, -'.json'.length);
    try {
      const { keep } = loadProfile({ dir: mcpDir, context: context?.name ?? null, name });
      const { deny, kept, skipped } = denyList(names, keep);
      writeFileSync(join(dir, f), settingsJson(deny, extra));
      out(`regenerated ${name}: ${kept.length} kept, ${deny.length} blocked${skipped.length ? ` · skipped ${skipped.join(', ')}` : ''}`);
    } catch (e) {
      warn(`${e instanceof ProfileError ? e.message : `MCP profile ${name} failed: ${e.message}`}; its settings file is left as it was`);
    }
  }
}

/** Runs the helper. `io.out` / `io.err` take one line each; resolves to the exit code. */
export async function main(argv, env = process.env, io = {}) {
  const out = io.out ?? ((l) => process.stdout.write(`${l}\n`));
  const err = io.err ?? ((l) => process.stderr.write(`${l}\n`));
  const warn = (m) => err(`desk: ${oneLine(m)}`);

  let args;
  try { args = parseArgs(argv); }
  catch (e) {
    err(`desk: tab-context: ${e.message}`);
    err('usage: tab-context.mjs --repo MAIN [--signals FILE] [--scan | --profile NAME...]');
    return 2;
  }

  const repo = slashes(args.repo).replace(/(.)\/+$/, '$1');
  const repoName = repo.split('/').pop() || repo;
  const home = homedir();
  const mcpDir = slashes(env.DESK_MCP_DIR || `${slashes(home)}/.config/desk/mcp`);

  const wantProfiles = args.profiles.length > 0;
  let context = null, reason = null;
  try {
    const file = contextsPath(env, home);
    context = contextFor(loadContexts({ env, home }), repo);
    if (!context) reason = file && existsSync(file) ? `no context in ${file} covers it` : 'no contexts file';
  } catch (e) {
    if (!(e instanceof ContextsError)) throw e;
    reason = e.message;
  }
  // Only worth saying when a profile or a scan depends on it; otherwise the tab opens as always.
  if (reason && (args.scan || wantProfiles)) {
    warn(`${repo} is under no context (${reason}); the tab keeps its shell's account`);
  }
  // --scan's stdout is for a person; the account shows in its header instead.
  const tabLine = (l) => { if (!args.scan) out(l); };
  if (context) tabLine(`context\t${context.name}`);

  // Account (null = the default account): DESK_ACCOUNT, else the context's profile, else, for a
  // repo under no context, the shell's CLAUDE_CONFIG_DIR. An inherited CLAUDE_CONFIG_DIR is never
  // a choice: a tab exports its own, and it must not follow desk.sh into another context's repo.
  // `account\t` (empty) tells the tab to unset CLAUDE_CONFIG_DIR; no line leaves the tab's alone.
  const envDir = env.CLAUDE_CONFIG_DIR ? slashes(env.CLAUDE_CONFIG_DIR) : null;
  let account;
  if (env.DESK_ACCOUNT !== undefined) account = env.DESK_ACCOUNT ? slashes(env.DESK_ACCOUNT) : null;
  else if (context) account = context.account ? slashes(context.account) : null;
  else account = envDir;
  if (env.DESK_ACCOUNT !== undefined || context || envDir) tabLine(`account\t${account ?? ''}`);
  if (context && env.DESK_ACCOUNT === undefined && envDir && !sameDir(envDir, account)) {
    warn(`ignoring CLAUDE_CONFIG_DIR=${envDir} from this shell; ${repoName} belongs to ${context.name} `
      + `(${account ?? 'default account'}). Set DESK_ACCOUNT to override.`);
  }
  const acctKey = accountKey(account);
  const rKey = repoKey(repo);

  const extra = args.signals ? signalSettings() : {};
  if (args.signals && !args.scan) {
    try { writeSignals(args.signals); out(`signals\t${slashes(args.signals)}`); }
    catch (e) { warn(`cannot write ${args.signals}: ${e.message}`); }
  }

  if (!args.scan && !wantProfiles) return 0;

  const listFile = join(mcpDir, '.servers', acctKey, `${rKey}.json`);
  const failed = args.scan ? 1 : 0;
  let list = args.scan ? null : readList(listFile);
  if (!list) {
    warn(`scanning MCP servers for ${acctKey} in ${repoName} (${args.scan ? '' : 'once, '}~30 s)`);
    const r = await scan({ repo, account, env });
    if (r.error) { warn(r.error); return failed; }
    if (r.names.length === 0) {
      warn(`MCP server list for ${repoName} came back empty (claude mcp list output not recognised)`);
      return failed;
    }
    const scannedAt = Date.now();
    try {
      mkdirSync(dirname(listFile), { recursive: true });
      writeFileSync(listFile, JSON.stringify({ scannedAt: new Date(scannedAt).toISOString(), names: r.names }));
    } catch (e) { warn(`cannot save the MCP server list ${listFile}: ${e.message}`); }
    list = { names: r.names, scannedAt };
  }
  if (args.scan) {
    out(`MCP servers for ${acctKey} in ${repoName} (${list.names.length}, scanned now):`);
    for (const n of list.names) out(`  ${n}`);
    regenerate({ dir: join(mcpDir, '.settings', acctKey, rKey), mcpDir, context, names: list.names, extra, out, warn });
    return 0;
  }
  const ageMs = Math.max(0, Date.now() - list.scannedAt);
  const ageDays = Math.floor(ageMs / DAY_MS);
  if (ageMs > STALE_DAYS * DAY_MS) warn(`MCP server list for ${repoName} is ${ageDays} days old; run desk.sh --mcp-scan`);
  out(`servers\t${ageDays}\t${list.names.length}`);

  for (const name of args.profiles) {
    try {
      const { keep } = loadProfile({ dir: mcpDir, context: context?.name ?? null, name });
      const { deny, kept, skipped } = denyList(list.names, keep);
      const file = resolve(mcpDir, '.settings', acctKey, rKey, `${name}.json`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, settingsJson(deny, extra));
      out(`mcp\t${name}\t${slashes(file)}\t${kept.length}\t${deny.length}\t${skipped.join(',')}`);
    } catch (e) {
      if (e instanceof ProfileError) warn(e.message);
      else warn(`MCP profile ${name} failed: ${e.message}`);
    }
  }
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
