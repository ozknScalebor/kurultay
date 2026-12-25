import { realpathSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { sleep } from './async.js';

/** From this age on (ms) a lock is one that was left behind: git gives it back as soon as it has written what it is for. */
export const LEFT = 60_000;
/** Only the index's, written already, is kept while the hooks of `git commit -a` run. */
const WITH_HOOKS = 10 * LEFT;

/** The file git could not make, by its whole path, whatever the language: "Unable to create '/…/index.lock': File exists." */
const FILE = /(?<![\w.\\/:-])((?:[A-Za-z]:)?[\\/].*?(?:\.lock|packed-refs\.new))(?![\w.\\/-])/g;

/**
 * A git command in a repository of Kurultay's own, past the locks that were left there. git that was ended in the middle
 * of a command – with the app, or with the computer – leaves its lock file behind, and every later command that needs it
 * failed until somebody deleted the file. Such a lock is taken away and the command asked again; one that is in use is
 * waited for, `waitMs` in all. `dirs`: the git folders that are Kurultay's own – a lock anywhere else is somebody else's,
 * and git's answer stands. (`ended`: a stop or its time limit ended the command – it is not asked again.)
 */
export async function pastLocks<T extends { code: number; stderr: string; ended?: boolean }>(run: (again: boolean) => Promise<T>, dirs: () => string[], o: { signal?: AbortSignal; left?: number; waitMs?: number } = {}): Promise<T> {
  let done: T | undefined;
  let until = 0;
  for (let more = 10; ; more--) {
    const r = await run(until > 0);
    // (a push that reached the server and could not be written down here ends with code 0: what the server said stays the answer)
    if (!r.code) done ??= r;
    const locks = named(r.stderr, dirs);
    if (!locks.size || !more || r.ended) return done ?? r;
    until ||= Date.now() + (o.waitMs ?? LEFT);
    while (locks.size) {
      await sleep(300, o.signal);
      for (const [lock, at] of locks) if (free(lock, at, o.left)) locks.delete(lock);
      if (locks.size && Date.now() >= until) return done ?? r;
    }
  }
}

/** A command as it is asked again: the branch it had made when it met the lock is its own, not one that is in the way. */
export function anew(args: string[]): string[] {
  const verb = args.findIndex((a) => a === 'checkout' || a === 'switch');
  return args.map((a, i) => (verb < 0 || i < verb ? a : a === '-b' ? '-B' : a === '-c' ? '-C' : a));
}

/** The locks in `dirs` that git could not take, by what it said: when each was taken (undefined: it was given back meanwhile). */
function named(said: string, dirs: () => string[]): Map<string, number | undefined> {
  const locks = new Map<string, number | undefined>();
  const files = [...said.matchAll(FILE)].map((m) => join(real(dirname(m[1]!)), basename(m[1]!)));
  // (of the settings git names the file itself, as a rule not by its whole path: "could not lock config file .git/config")
  const settings = /config/.test(said);
  if (!files.length && !settings) return locks;
  let own: string[] = [];
  try {
    own = dirs().map(real);
  } catch {
    /* what cannot be read now is not known to be Kurultay's */
  }
  for (const f of files) if (own.some((d) => f.startsWith(d + sep)) && (taken(f) !== undefined || said.includes('File exists'))) locks.set(f, taken(f));
  if (settings) for (const f of own.map((d) => join(d, 'config.lock'))) if (taken(f) !== undefined) locks.set(f, taken(f));
  return locks;
}

/** The lock is in nobody's way any more: it was given back, or it had been left behind and is gone now. */
function free(lock: string, at: number | undefined, left?: number): boolean {
  if (at === undefined || taken(lock) !== at) return true;
  try {
    if (Date.now() - at < (left ?? (basename(lock) === 'index.lock' && statSync(lock).size ? WITH_HOOKS : LEFT))) return false;
    rmSync(lock);
    return true;
  } catch {
    return false; // on Windows a git that is still there has it open
  }
}

/** when a lock was taken (undefined: there is none) */
function taken(lock: string): number | undefined {
  try {
    return statSync(lock, { throwIfNoEntry: false })?.mtimeMs;
  } catch {
    return NaN; // it is just being deleted (Windows)
  }
}

/** a folder by the name the system has for it, as git prints it: no link in it, no short name of Windows */
export function real(dir: string): string {
  try {
    return realpathSync.native(dir);
  } catch {
    return resolve(dir);
  }
}
