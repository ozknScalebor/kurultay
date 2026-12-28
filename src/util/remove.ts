import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, statSync } from 'node:fs';
import { rm, rmdir } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

/** the folder where what is being deleted waits for it, under a parent (one per volume: a rename does not cross them) */
export const TRASH = '.kurultay-trash';

const isInside = (p: string, dir: string) => {
  const r = relative(dir, p);
  return !!r && !r.startsWith('..') && !/^[a-zA-Z]:/.test(r);
};

/** read-only files (git's packs) made writable: Windows deletes none of them */
function makeWritable(target: string): void {
  for (const f of readdirSync(target, { recursive: true }).map(String)) {
    try {
      if (statSync(join(target, f)).isFile()) chmodSync(join(target, f), 0o666);
    } catch {
      // gone meanwhile
    }
  }
}

/** delete a folder without holding the app: in turns of the event loop, with retries for Windows' late handles */
async function removeSlowly(target: string): Promise<void> {
  try {
    await rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    return;
  } catch {
    // made writable, then once more
  }
  makeWritable(target);
  await rm(target, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/**
 * … where it is, while somebody waits for it: a program has something in it open, for a moment or for long. Tried again
 * for 12 seconds in all. (Not with rm's own `maxRetries`: it begins them anew at every level of folders – a terminal
 * open two folders down held the caller for two and a half minutes.)
 */
async function removeHeld(target: string): Promise<void> {
  for (let n = 1; ; n++) {
    try {
      return await rm(target, { recursive: true, force: true });
    } catch (e) {
      if (n > 15) throw e;
      if (n === 1) makeWritable(target);
      await sleep(n * 100);
    }
  }
}

const pending = new Set<Promise<void>>();

/**
 * Take a folder away at once and delete it in the background. A folder of many files (a clone, an
 * agent's caches, the snapshots of a project) takes seconds to minutes to delete on Windows – an
 * antivirus looks at each file – and deleting it in one call held the whole app meanwhile. It is
 * moved (a rename: instant) into a trash folder beside it (`home`'s when it is under it, else in its
 * parent) and deleted from there without holding anything; what is left there (the app closed
 * meanwhile, a file held) goes with the next sweep.
 *
 * A folder that cannot be moved (a program has a file in it open) is deleted where it is – also in
 * the background of the call – and an error says what could not be deleted.
 */
export async function removeSoon(target: string, home?: string): Promise<void> {
  if (!existsSync(target)) return;
  const parent = home && isInside(target, home) ? home : dirname(target);
  const trash = join(parent, TRASH);
  const to = join(trash, `${basename(target)}-${Date.now()}-${randomUUID().slice(0, 6)}`);
  try {
    mkdirSync(trash, { recursive: true });
    renameSync(target, to);
  } catch {
    // held: deleted where it is (an error says what could not go)
    return removeHeld(target);
  }
  const p = removeSlowly(to).catch(() => undefined /* the next sweep */);
  pending.add(p);
  void p.finally(() => pending.delete(p));
}

/** delete what an earlier run left in a trash folder (`parent`/.kurultay-trash) – in the background */
export function sweepTrash(parent: string): Promise<void> {
  const trash = join(parent, TRASH);
  if (!existsSync(trash)) return Promise.resolve();
  const p = (async () => {
    for (const f of readdirSync(trash)) await removeSlowly(join(trash, f)).catch(() => undefined);
    await rmdir(trash).catch(() => undefined);
  })();
  pending.add(p);
  void p.finally(() => pending.delete(p));
  return p;
}

/** the deletions still going on (tests, and the app before it quits) */
export async function removalsDone(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
