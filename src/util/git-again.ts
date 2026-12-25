import { spawnSync } from 'node:child_process';
import { pause } from './replace-file.js';

/**
 * git could not read the repository's config: on Windows the file cannot be opened at the moment in which another git
 * process puts a new one in its place (a push that keeps its upstream, a new work tree, an IDE). The command says
 * "warning: unable to access '…/.git/config': Permission denied" – in the person's language up to the last two words –
 * and ends before it did anything. Taken for an answer, that was "not a git repository", "no such branch", "no change".
 */
const REFUSED = /config(?:\.worktree)?[^\w./\\-][^\n]*: Permission denied/;

/** The waits before it is asked again (ms). Measured on Windows, beside git commands that wrote the config all the time: 18 of 20,000 were refused, and each answered after the first wait. */
const WAITS = [25, 50, 100, 200, 400];

const refused = (code: number, stderr: string) => code !== 0 && REFUSED.test(stderr);

/** A git command, asked again while it could not read the config. */
export async function gitAgain<T extends { code: number; stderr: string }>(run: () => Promise<T>): Promise<T> {
  for (const ms of WAITS) {
    const r = await run();
    if (!refused(r.code, r.stderr)) return r;
    await new Promise((done) => setTimeout(done, ms));
  }
  return run();
}

/** The same for the few that are waited for on the spot: the exit code, and what git gave as bytes. */
export function gitNow(cwd: string, args: string[]): { code: number; stdout: Buffer } {
  for (let i = 0; ; i++) {
    const r = spawnSync('git', args, { cwd, windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    const code = r.status ?? 1;
    if (i === WAITS.length || !refused(code, String(r.stderr ?? ''))) return { code, stdout: r.stdout ?? Buffer.alloc(0) };
    pause(WAITS[i]);
  }
}
