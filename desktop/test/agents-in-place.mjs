/**
 * The bundled agents already unpacked in a Kurultay folder of a test. The packaged app unpacks them at its first start
 * with a folder: 400 MB, and the window tests start it with a new folder over twenty times. Measured on GitHub's Windows
 * machines with three windows side by side: one start in three ran into a wait of 30 seconds somewhere, one in twenty
 * with the agents in place. (KURULTAY_UNPACKED_AGENTS: the folder CI has unpacked once, as the app does. The first
 * start in ui.test.mjs unpacks by itself and is looked at.)
 */
import { existsSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function agentsInPlace(home) {
  const there = process.env.KURULTAY_UNPACKED_AGENTS;
  const at = join(home, 'bundled-agents');
  // (a junction: Windows lets everybody make one)
  if (process.env.KURULTAY_APP_EXE && there && !existsSync(at)) symlinkSync(dirname(there), at, 'junction');
}
