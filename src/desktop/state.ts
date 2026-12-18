import { writeFileAtomic } from '../util/replace-file.js';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { kurultayHome } from '../config.js';

/** Per-user console state: recent workspaces and input history (~/.kurultay/console.json). */
export interface ConsoleState {
  recent: Array<{ path: string; lastUsed: string }>;
  history: string[];
}

function file(): string {
  return join(kurultayHome(), 'console.json');
}

export function loadState(): ConsoleState {
  try {
    const raw = JSON.parse(readFileSync(file(), 'utf8')) as Partial<ConsoleState>;
    return {
      recent: Array.isArray(raw.recent) ? raw.recent.filter((r) => r && typeof r.path === 'string') : [],
      history: Array.isArray(raw.history) ? raw.history.filter((h) => typeof h === 'string') : [],
    };
  } catch {
    return { recent: [], history: [] };
  }
}

export function saveState(s: ConsoleState): void {
  try {
    mkdirSync(dirname(file()), { recursive: true });
    writeFileAtomic(file(), JSON.stringify({ recent: s.recent.slice(0, 15), history: s.history.slice(-500) }, null, 2));
  } catch {
    /* state is a convenience; never fail the console because of it */
  }
}

export function rememberWorkspace(s: ConsoleState, path: string): void {
  s.recent = [{ path, lastUsed: new Date().toISOString() }, ...s.recent.filter((r) => r.path !== path)].slice(0, 15);
}
