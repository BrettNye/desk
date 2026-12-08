// One non-interactive, read-only Claude Code run that suggests desk settings. Desk never lets
// it write: only Read/Glob/Grep tools and an empty MCP server set. Claude only in v1.
import { spawn as nodeSpawn } from 'node:child_process';
import { claudeCommand } from './claude-bin.mjs';

export const KEYS = ['desk.copy', 'desk.setup', 'desk.base', 'desk.pool'];
export const SCHEMA = { type: 'object', required: ['suggestions'], properties: { suggestions: {
  type: 'array', items: { type: 'object', required: ['key', 'value', 'reason'], properties: {
    key: { enum: KEYS }, value: { type: 'string' }, reason: { type: 'string' } } } } } };

export const PROMPT = `You are helping configure git worktrees for this repository. Read files only. Do not run any command and do not write or change any file.
Suggest settings, each with a one-line reason:
- desk.copy: gitignored files a fresh worktree needs (for example .env files); one suggestion per path.
- desk.setup: the command that makes a fresh worktree runnable (for example an install step).
- desk.base: a branch new worktrees should start from, only if the repository's own docs say it should differ from origin's default branch.
Skip any setting you have no evidence for.`;

/** 'claude' when claudeCommand resolves a real binary (not its plain fallback), else null. */
export function whichAgent(env) {
  const [bin] = claudeCommand(env);
  return bin === 'claude' ? null : 'claude';
}

/** [bin, args]. The prompt follows -p directly: --tools and --mcp-config take variadic values. */
export function agentCommand(kind, { prompt, env }) {
  if (kind !== 'claude') throw new Error(`unknown agent: ${kind}`);
  const [bin, lead] = claudeCommand(env);
  return [bin, [...lead, '-p', prompt, '--tools', 'Read,Glob,Grep',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--output-format', 'json', '--json-schema', JSON.stringify(SCHEMA)]];
}

/** Keep, in order, items whose key is in KEYS and whose value and reason are strings. */
export function parseSuggestions(obj) {
  const list = obj && Array.isArray(obj.suggestions) ? obj.suggestions : [];
  return list
    .filter((s) => s && KEYS.includes(s.key) && typeof s.value === 'string' && typeof s.reason === 'string')
    .map((s) => ({ key: s.key, value: s.value, reason: s.reason }));
}

function fromResult(text) {
  const res = JSON.parse(text);
  if (res && typeof res.structured_output === 'object' && res.structured_output) {
    return parseSuggestions(res.structured_output);
  }
  if (res && typeof res.result === 'string') return parseSuggestions(JSON.parse(res.result));
  return null;
}

/** Runs the agent in `repo`; Suggestion[] or null on non-zero exit, timeout or bad output. */
export async function agentSuggestions(kind, repo, { spawn = nodeSpawn, timeoutMs = 180000, env = process.env } = {}) {
  let bin, args;
  try { [bin, args] = agentCommand(kind, { prompt: PROMPT, env }); } catch { return null; }
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    let child;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    const timer = setTimeout(() => { try { child && child.kill(); } catch {} finish(null); }, timeoutMs);
    try {
      child = spawn(bin, args, { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch { return finish(null); }
    child.stdout.on('data', (d) => { out += d; });
    if (child.stderr) child.stderr.on('data', () => {});
    child.on('error', () => finish(null));
    child.on('close', (code) => {
      if (code !== 0) return finish(null);
      try { finish(fromResult(out)); } catch { finish(null); }
    });
  });
}
