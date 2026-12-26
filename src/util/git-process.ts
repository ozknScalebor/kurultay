/** One run of git, and how it ends when the work it is for is stopped. */
import { execFile, type ExecFileException } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join, resolve as resolvePath, sep } from 'node:path';
import { abortable, sleep } from './async.js';
import { gitAgain } from './git-again.js';
import { endTree } from './process-tree.js';

export interface GitOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
  /** ended after this time, as by a stop */
  timeoutMs?: number;
  /**
   * The work was stopped: git is ended with all it started – its helper for the network, a hook: ended alone it left them
   * behind, at a server that does not answer for as long as that is silent.
   */
  signal?: AbortSignal;
  /** how long after the stop it may still come to its end by itself: a command that writes, broken off, leaves half of it */
  graceMs?: number;
  /** what it reads on its standard input */
  input?: string;
}

export interface GitRun {
  err: ExecFileException | null;
  /** its exit code (1, with `ended`: it could not run, or was ended) */
  code: number;
  stdout: Buffer;
  stderr: Buffer;
  /** it did not come to its end by itself – a stop or its time limit ended it, or something else – or was never started: its code says nothing */
  ended?: boolean;
  /** ended after `timeoutMs` */
  timedOut?: boolean;
}

/** git that was told to end and is still there after this time (a drive that does not answer) is not waited for any longer */
const GONE_MS = 4000;

/**
 * Run git to its end. After a stop too it is over only when git is gone, so nothing of it is in the way of what comes
 * next; that it was stopped the caller sees by its signal. (Asked again when Windows refused it the repository's config.)
 */
export async function gitProcess(args: string[], o: GitOptions): Promise<GitRun> {
  let r!: GitRun;
  await gitAgain(async () => {
    r = await gitOnce(args, o);
    return r.ended || o.signal?.aborted ? { code: 0, stderr: '' } : { code: r.code, stderr: r.code ? String(r.stderr) : '' };
  });
  return r;
}

function gitOnce(args: string[], o: GitOptions): Promise<GitRun> {
  return new Promise((resolve) => {
    const at = Date.now();
    const timers: NodeJS.Timeout[] = [];
    let ending = false;
    let timedOut = false;
    let over = false;
    const settle = (err: ExecFileException | null, stdout?: Buffer, stderr?: Buffer) => {
      if (over) return;
      over = true;
      timers.forEach(clearTimeout);
      o.signal?.removeEventListener('abort', onStop);
      const own = !err || typeof err.code === 'number';
      const code = err ? (own ? Number(err.code) : 1) : 0;
      resolve({ err, code, stdout: stdout ?? Buffer.alloc(0), stderr: stderr ?? Buffer.alloc(0), ...(err && (ending || !own) ? { ended: true } : {}), ...(timedOut ? { timedOut } : {}) });
    };
    const p = execFile('git', args, { cwd: o.cwd, env: o.env, maxBuffer: o.maxBuffer ?? 64 * 1024 * 1024, encoding: 'buffer', windowsHide: true }, settle);
    const end = () => {
      if (over || ending) return;
      ending = true;
      if (p.pid !== undefined) void endTree(p.pid, at, !clones(args)).catch(() => undefined);
      timers.push(setTimeout(() => {
        p.stdout?.destroy();
        p.stderr?.destroy();
        settle(new Error('git did not end'));
      }, GONE_MS));
    };
    const onStop = () => {
      if (o.graceMs) timers.push(setTimeout(end, o.graceMs));
      else end();
    };
    if (o.timeoutMs) timers.push(setTimeout(() => {
      timedOut = !ending;
      end();
    }, o.timeoutMs));
    if (o.signal?.aborted) onStop();
    else o.signal?.addEventListener('abort', onStop, { once: true });
    if (o.input !== undefined) {
      p.stdin?.on('error', () => undefined);
      p.stdin?.end(o.input);
    }
  });
}

/** the command of git's arguments (`-c name=value` and other options come before it) */
export const verbOf = (args: string[]): string | undefined => args.find((a, i) => !a.startsWith('-') && args[i - 1] !== '-c');

/**
 * The commands that change the files of a folder from one state to another: broken off, they leave files of both. (Of
 * the submodules only the update that asks no server: it has an end.)
 */
const WHOLE = new Set(['checkout', 'merge', 'switch']);
export const rewrites = (args: string[]): boolean => WHOLE.has(verbOf(args) ?? '') || (verbOf(args) === 'submodule' && args.includes('--no-fetch'));

/**
 * git that fetches submodules is ended hard: asked to end, its clone empties the folder it was to fill – with everything
 * the person put there meanwhile. (With --no-fetch it clones nothing, and gives its locks back when it is asked to end.)
 */
export const clones = (args: string[]): boolean => verbOf(args) === 'submodule' && args.includes('update') && !args.includes('--no-fetch');

/** there is no such file or folder – not: it cannot be read now (a virus scanner has it, a network drive does not answer) */
export function absent(path: string): boolean {
  try {
    statSync(path);
    return false;
  } catch (e) {
    return /^(ENOENT|ENOTDIR)$/.test((e as NodeJS.ErrnoException).code ?? '');
  }
}

/**
 * The git folder of a repository, a work tree or a submodule (its `.git` is a file that names it then). None: there is
 * no `.git`, or it names nothing; one that cannot be read is an error.
 */
export function gitDirOf(dir: string): string | undefined {
  const at = join(dir, '.git');
  if (absent(at)) return undefined;
  if (statSync(at).isDirectory()) return at;
  const named = /^gitdir: (.+)$/m.exec(readFileSync(at, 'utf8'))?.[1];
  return named && resolvePath(dir, named.trim());
}

/** What git began in a folder and has not ended (`at`: its git folder): a merge whose conflicts somebody resolves, say. */
export function openWork(at: string | undefined): 'merge' | 'rebase' | 'cherry-pick' | 'revert' | undefined {
  const has = (f: string) => !!at && existsSync(join(at, f));
  return has('MERGE_HEAD') ? 'merge' : has('rebase-merge') || has('rebase-apply') ? 'rebase' : has('CHERRY_PICK_HEAD') ? 'cherry-pick' : has('REVERT_HEAD') ? 'revert' : undefined;
}

/**
 * Such a thing is somebody's work, also when every conflict is resolved: nothing is merged over it, nothing of it is
 * taken back, and no other branch is checked out (git forgets a resolved merge then). The person ends it first.
 */
export function nothingOpen(dir: string): void {
  const what = openWork(gitDirOf(dir));
  if (what) throw new Error(`a ${what} is not finished in ${dir} – ${what === 'merge' ? 'commit it' : `go on with it (git ${what} --continue)`} or take it back (git ${what} --abort) there first`);
}

/**
 * The lock files a git that was ended left in these git folders: git takes them away itself, but not when it had to be
 * ended hard, as always on Windows – and every later command failed on them. Those taken since `since` (a time in ms)
 * that nobody gives back: another git that commits there in the same moment is done a little later. (`inner`: also those of
 * its submodules' stores)
 */
export async function dropLocks(dirs: string[], since: number, inner = true): Promise<void> {
  /** each with the time it was taken */
  const locks = (dir: string, d = dir): Array<[string, number]> => readdirSync(d, { withFileTypes: true }).flatMap((e): Array<[string, number]> => {
    const f = join(d, e.name);
    if (e.isDirectory()) return (d === dir ? (inner ? /^(refs|modules)$/ : /^refs$/) : /^(?!(objects|logs|hooks)$)/).test(e.name) ? locks(dir, f) : [];
    const at = e.isFile() && e.name.endsWith('.lock') ? statSync(f).mtimeMs : 0;
    return at >= since - 2000 ? [[f, at]] : [];
  });
  const left = dirs.flatMap((d) => locks(d));
  if (!left.length) return;
  await sleep(300);
  const now = new Map(dirs.flatMap((d) => locks(d)));
  for (const [f, at] of left) if (now.get(f) === at) rmSync(f, { force: true });
}

/** git that still works in a folder after the work it was for was stopped (see `lasting`), by the folder */
const still = new Map<string, Promise<void>>();

/** git goes on in this folder after a stop (`inner`: or in a repository inside it, a submodule): its end. */
export function gitStillIn(dir: string, inner = false): Promise<void> | undefined {
  const there = [...still].filter(([d]) => d === dir || (inner && d.startsWith(dir + sep))).map(([, end]) => end);
  return there.length ? Promise.all(there).then(() => undefined) : undefined;
}

/**
 * For a command that must not be broken off: one that changes the person's own folder from one branch to another left
 * files of both. A stop waits `graceMs` for it, then goes on without it – it comes to its end by itself, and whatever
 * comes next in the folder waits for that (`gitStillIn`).
 */
export async function lasting<T>(dir: string, work: Promise<T>, until: AbortSignal | undefined): Promise<T> {
  try {
    return await abortable(work, until);
  } catch (e) {
    if (until?.aborted) {
      const rest: Promise<void> = Promise.all([still.get(dir), work.then(() => undefined, () => undefined)]).then(() => {
        if (still.get(dir) === rest) still.delete(dir);
      });
      still.set(dir, rest);
    }
    throw e;
  }
}
