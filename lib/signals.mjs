// Tab signals: Claude Code hooks that draw the session's state as the ring Windows Terminal
// shows in the tab header. A hook has no terminal of its own, so each one returns the escape
// sequence in `terminalSequence` and Claude Code writes it. The hooks travel in the tab's
// `--settings` file, beside the user's own hooks, never in a settings file of theirs.
//   node signals.mjs FILE   writes the settings file for a tab with no MCP profile
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// OSC 9;4;<state>;<progress>. 3 spins, 0 hides the ring. The tab draws every other state in one
// colour, so the fill tells them apart; only the taskbar button shows 4 as yellow and 2 as red.
const RING = { working: '3;0', waiting: '4;50', done: '1;100', failed: '2;25', none: '0;0' };

const WAITING_NOTICES = 'permission_prompt|elicitation_dialog|elicitation_url_dialog|agent_needs_input';
const ASKING_TOOLS = 'AskUserQuestion|ExitPlanMode';

function hook(state, matcher) {
  // printf is a bash builtin, so a hook costs one shell start. JSON keeps ESC and BEL as \u escapes.
  const json = JSON.stringify({ terminalSequence: `\u001b]9;4;${RING[state]}\u0007` }).replace('\u0007', '\\u0007');
  const entry = { hooks: [{ type: 'command', command: `printf '%s' '${json}'`, timeout: 5 }] };
  return matcher ? { matcher, ...entry } : entry;
}

/** The settings that make a session signal its state. */
export function signalSettings() {
  return {
    hooks: {
      UserPromptSubmit: [hook('working')],
      PreToolUse: [hook('waiting', ASKING_TOOLS)],
      Notification: [hook('waiting', WAITING_NOTICES)],
      // The first event after an answered question or permission prompt.
      PostToolBatch: [hook('working')],
      Stop: [hook('done')],
      StopFailure: [hook('failed')],
      Interrupt: [hook('none')],
      SessionEnd: [hook('none')],
    },
  };
}

export function writeSignals(file) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(signalSettings(), null, 2)}\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { writeSignals(process.argv[2]); }
  catch (e) { console.error(`desk: cannot write ${process.argv[2]}: ${e.message}`); process.exitCode = 1; }
}
