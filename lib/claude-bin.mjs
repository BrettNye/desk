// Locating the real `claude` binary and stopping a process tree on Windows. A native install
// is %USERPROFILE%\.local\bin\claude.exe, which spawn runs directly; an npm-style claude.cmd
// shim cannot be spawned without a shell, so claudeCommand reads the shim and runs its JS
// entry through node instead. No shell is ever used.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const WIN = process.platform === 'win32';

// npm's cmd-shim names "%dp0%\node.exe" before the real entry, so a script entry wins; an
// .exe target counts only on the line that forwards the arguments (%*).
const SHIM_SCRIPT = /"%~?dp0%?\\([^"]+\.(?:c|m)?js)"/i;
const SHIM_EXE = /"%~?dp0%?\\([^"]+\.exe)"[^\r\n]*%\*/i;

/** [bin, leadingArgs] for the real claude. Windows: first PATH dir holding claude.exe or a
 *  parseable claude.cmd shim wins; elsewhere, or when nothing is found, plain 'claude'. */
export function claudeCommand(env) {
  if (!WIN) return ['claude', []];
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  const dirs = pathKey ? String(env[pathKey]).split(';').filter(Boolean) : [];
  for (const dir of dirs) {
    const exe = join(dir, 'claude.exe');
    if (existsSync(exe)) return [exe, []];
    const cmd = join(dir, 'claude.cmd');
    if (!existsSync(cmd)) continue;
    let text;
    try { text = readFileSync(cmd, 'utf8'); } catch { continue; }
    const script = SHIM_SCRIPT.exec(text);
    if (script) return [process.execPath, [join(dir, script[1])]];
    const exeTarget = SHIM_EXE.exec(text);
    if (exeTarget) return [join(dir, exeTarget[1]), []];
  }
  return ['claude', []];
}

// taskkill walks the tree through WMI. Lesson (2026-11-10, a4d117f): never kill a taskkill
// mid-walk, even a pointless one. The abandoned WMI call lingers server-side and, a few rounds
// later, forced walks fail with "Quota violation" and the tree is orphaned.
export function taskkill(pid, force) {
  const bin = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'taskkill.exe') : 'taskkill';
  const tk = spawn(bin, ['/PID', String(pid), '/T', ...(force ? ['/F'] : [])], { stdio: 'ignore', windowsHide: true });
  return new Promise((res) => { tk.on('error', res); tk.on('exit', res); });
}
