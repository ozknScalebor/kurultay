import { spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { uptime } from 'node:os';
import { join, resolve as resolvePath, sep } from 'node:path';
import { abortable, abortLater } from '../util/async.js';
import { gitAgain } from '../util/git-again.js';
import { absent, clones, dropLocks, gitDirOf, gitStillIn, lasting } from '../util/git-process.js';
import { endTree } from '../util/process-tree.js';

/**
 * Git submodules: code a project uses that lives in other repositories. A project that has them has
 * a .gitmodules file; a copy where they are not checked out has their folders empty (or missing).
 * What is missing is kept in <state>/submodules.json, so the analysis (ARCHITECTURE.md), the agent
 * and the answers know that code is not here – it cannot be read, and the build that needs it
 * cannot run. Only git is used (the same on Windows, Linux and macOS).
 */

export interface Submodule {
  name: string;
  /** the folder, relative to the project root, with forward slashes */
  path: string;
  url?: string;
}

export interface SubmoduleState {
  /** when the folders were last looked at (ISO) */
  at: string;
  /** every submodule .gitmodules names (nested ones included) */
  all: string[];
  /** the ones whose code is not here */
  missing: Submodule[];
  /** why fetching them did not work */
  error?: string;
  /** the user chose to go on without them (desktop); the missing paths it was asked for */
  accepted?: string[];
}

const STATE = 'submodules.json';
const BEGIN = '<!-- kurultay:submodules -->';
const END = '<!-- /kurultay:submodules -->';

/** The submodules a .gitmodules file names (no git needed). */
export function parseGitmodules(text: string): Submodule[] {
  const out: Submodule[] = [];
  let cur: Submodule | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const sec = /^\[\s*submodule\s+"(.+)"\s*\]$/.exec(line);
    if (sec) {
      cur = { name: sec[1], path: '' };
      out.push(cur);
      continue;
    }
    if (line.startsWith('[')) {
      cur = undefined;
      continue;
    }
    const kv = /^([A-Za-z]+)\s*=\s*(.*)$/.exec(line);
    if (!cur || !kv) continue;
    const value = kv[2].replace(/^"(.*)"$/, '$1').trim();
    if (kv[1].toLowerCase() === 'path') cur.path = value.replace(/\\/g, '/').replace(/\/+$/, '');
    else if (kv[1].toLowerCase() === 'url') cur.url = value;
  }
  return out.filter((s) => s.path && !s.path.split('/').includes('..'));
}

/**
 * git's store of the submodule in `dir`, when git put it there itself: a folder in `modules` of the repository it belongs
 * to (`git`), which its `.git`, a file, names (it can be gone). Any other repository in there is one the person made, and theirs.
 */
function ownStore(dir: string, git: string | undefined): string | undefined {
  const at = git && gitDirOf(dir);
  if (!at || at === join(dir, '.git')) return undefined;
  const modules = join(git, 'modules');
  if (at.startsWith(modules + sep)) return at;
  // (a link, or another way to write the same folder)
  return !absent(at) && !absent(modules) && realpathSync.native(at).startsWith(realpathSync.native(modules) + sep) ? at : undefined;
}

/** git's store of a submodule whose checkout was broken off (the computer went down): git writes the index when every file is there */
function brokenOff(dir: string, git: string | undefined): string | undefined {
  try {
    const own = ownStore(dir, git);
    return own && !absent(own) && absent(join(own, 'index')) ? own : undefined;
  } catch {
    return undefined;
  }
}

/** The git folder of a repository; none when it has none, or it cannot be read (git says so then). */
function gitOf(dir: string): string | undefined {
  try {
    return gitDirOf(dir);
  } catch {
    return undefined;
  }
}

/** what is in the folder of a submodule beside its `.git` (nothing: also when there is a file in its place) */
function filesIn(dir: string): string[] {
  try {
    return readdirSync(dir).filter((n) => n !== '.git');
  } catch {
    return [];
  }
}
const hasFiles = (dir: string) => filesIn(dir).length > 0;

/** Is the code of a submodule folder here? (an empty folder, or one with only its .git, is not – nor one that was checked out in part) */
const present = (dir: string, git: string | undefined): boolean => hasFiles(dir) && !brokenOff(dir, git);

/** git's store of a submodule in the repository it belongs to (git refuses a name that leads out of it) */
const storeOf = (git: string | undefined, name: string) => (git && !name.split(/[\\/]/).includes('..') ? join(git, 'modules', name) : undefined);

/** how long a stop waits for what a broken off checkout of submodules left to be taken away (it goes on after that) */
const BACK_MS = 5000;

/** one submodule of a checkout: its folder, git's store of it, and what was there before */
interface Part extends Submodule {
  dir: string;
  store?: string;
  /** there was no store of it */
  fresh: boolean;
  /** its folder had files */
  had: boolean;
  /** a repository was in its folder */
  repo: boolean;
}

/**
 * Check out submodules of the repository in `owner` that are not here (`run`: git with these arguments there). A stop
 * ends it at any time, its time limit too, and nothing half made stays: git takes a submodule for complete when its
 * commit is the wanted one, also when most of its files were never written – they would look deleted from then on.
 */
export async function checkOutMissing<T extends { code: number; ended?: boolean }>(owner: string, mods: Submodule[], run: (args: string[]) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const at = Date.now();
  const git = gitOf(owner);
  const parts = mods.map((m): Part => {
    const dir = join(owner, m.path);
    const store = storeOf(git, m.name);
    mend(dir, store, git);
    return { ...m, dir, store, fresh: !!store && absent(store), had: hasFiles(dir), repo: !absent(join(dir, '.git')) };
  });
  // (the libraries of one that is there in part: which of them are there)
  const there = new Set(parts.filter((m) => m.had).flatMap((m) => findSubmodules(m.dir).all.map((n) => join(m.dir, n.path))).filter(hasFiles));
  let made: T | undefined;
  try {
    // (this one writes the project's own settings, and is ended gently: a lock of it would be in the person's way)
    const known = await run(['submodule', 'init', '--', ...mods.map((m) => m.path)]);
    if (known.code) return known;
    // (over the files of the half one only – not over those of a library in it: that one can be whole, with changes of the person's)
    const half = parts.filter((m) => brokenOff(m.dir, git));
    if (half.length) made = await run(['submodule', 'update', '--init', '--force', '--', ...half.map((m) => m.path)]);
    if (!made?.code) made = await run(['submodule', 'update', '--init', '--recursive', '--', ...mods.map((m) => m.path)]);
    return made;
  } finally {
    if (signal?.aborted || made?.ended) await lasting(resolvePath(owner), takeBack(git, parts, at, there), signal && abortLater(signal, BACK_MS)).catch(() => undefined);
  }
}

/** Nobody writes to it any more: the last time was before the computer was started, or ten minutes ago. */
const abandoned = (path: string) => Date.now() - statSync(path).mtimeMs > Math.min(10 * 60_000, uptime() * 1000);

/**
 * What the computer's end left of a submodule's checkout is put out of git's way: its lock (git refuses to go on), and a
 * store whose clone did not come to its end (git finds no commit in it, and never clones it again).
 */
function mend(dir: string, store: string | undefined, owner: string | undefined): void {
  try {
    const git = brokenOff(dir, owner) ?? (store && !absent(store) && absent(join(store, 'index')) ? store : undefined);
    if (!git) return;
    const lock = join(git, 'index.lock');
    if (!absent(lock)) {
      if (!abandoned(lock)) return;
      rmSync(lock, { force: true });
    }
    if (git !== store || hasFiles(dir) || !unborn(git)) return;
    // (not the store itself: `git submodule sync` writes the address into it before every update)
    const pack = join(git, 'objects', 'pack');
    if (![join(git, 'objects'), pack, ...(existsSync(pack) ? readdirSync(pack).map((n) => join(pack, n)) : [])].filter((f) => !absent(f)).every(abandoned)) return;
    rmSync(join(dir, '.git'), { force: true });
    rmSync(git, { recursive: true, force: true });
  } catch {
    /* git says what is wrong with it */
  }
}

/** A repository with no commit checked out and without one branch: nothing in it is anybody's work. */
function unborn(git: string): boolean {
  if (/^[0-9a-f]{40}/.test(readFileSync(join(git, 'HEAD'), 'utf8')) || existsSync(join(git, 'reftable'))) return false;
  const packed = join(git, 'packed-refs');
  if (existsSync(packed) && / refs\/heads\//.test(readFileSync(packed, 'utf8'))) return false;
  const heads = join(git, 'refs', 'heads');
  return !existsSync(heads) || !readdirSync(heads, { withFileTypes: true, recursive: true }).some((e) => e.isFile());
}

/**
 * The submodules that were not checked out to their end since `at` go: their folder is empty again, as it was, and git's
 * store of one is gone when it was new. What was there before stays, and what the person put there meanwhile: their own
 * repository, and files that came before git wrote its first one, or that are older than that. (`owner`: the git folder of
 * the repository they belong to)
 */
async function takeBack(owner: string | undefined, parts: Part[], at: number, there: Set<string>): Promise<void> {
  const away = (path: string) => rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  const since = (path: string) => lstatSync(path).mtimeMs >= at - 2000;
  for (const m of parts) {
    try {
      const git = ownStore(m.dir, owner);
      if (git && !absent(join(git, 'index')) && since(join(git, 'index')) && absent(join(git, 'index.lock'))) {
        const file = join(m.dir, '.gitmodules');
        const inner = existsSync(file) ? parseGitmodules(readFileSync(file, 'utf8')) : [];
        await takeBack(git, inner.map((n): Part => {
          const dir = join(m.dir, n.path);
          return { ...n, dir, store: storeOf(git, n.name), fresh: m.fresh, had: there.has(dir), repo: there.has(dir) };
        }), at, there);
        continue;
      }
      if (git && !m.had) {
        // (git locks the index before it writes the first file, and could not give that lock back: it was ended hard)
        const lock = join(git, 'index.lock');
        const begun = !absent(lock) && since(lock);
        const files = begun ? filesIn(m.dir).map((n) => join(m.dir, n)) : [];
        if (!files.every(since)) {
          await dropLocks([git], at);
          continue;
        }
        // (its .git goes last: as long as it is there the folder is seen to be half of one, also when the app is ended here)
        for (const f of files) await away(f);
        if (begun || !m.repo || m.fresh) await away(join(m.dir, '.git'));
      }
      if (m.store && !m.had && m.fresh) await away(m.store);
      // (in a repository that came meanwhile it is a lock of the person's git)
      const kept = git ?? (m.repo ? gitDirOf(m.dir) : undefined);
      if (kept && !absent(kept)) await dropLocks([kept], at);
    } catch {
      /* a program has a file of it open: the next look finds it half made */
    }
  }
}

/** Every submodule of a project, nested ones included, and which of them are not checked out. */
export function findSubmodules(root: string): { all: Submodule[]; missing: Submodule[] } {
  const all: Submodule[] = [];
  const missing: Submodule[] = [];
  const walk = (dir: string, prefix: string, depth: number) => {
    const file = join(dir, '.gitmodules');
    if (depth > 4 || !existsSync(file)) return;
    let mods: Submodule[];
    try {
      mods = parseGitmodules(readFileSync(file, 'utf8'));
    } catch {
      return;
    }
    const git = gitOf(dir);
    for (const m of mods) {
      const s = { ...m, path: prefix + m.path };
      all.push(s);
      if (present(join(dir, m.path), git)) walk(join(dir, m.path), `${s.path}/`, depth + 1);
      else missing.push(s);
    }
  };
  walk(root, '', 0);
  return { all, missing };
}

/** Run git in a folder: its exit code and the end of what it said (`ended`: a stop or its time limit ended it). Never asks for a password. */
export function runGit(cwd: string, args: string[], opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ code: number; out: string; ended?: boolean }> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    // (by a stop or its time limit: that is said, whichever is seen first – git gone, or all it started)
    let ended: string | undefined;
    const at = Date.now();
    const finish = (code: number, extra = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', stop);
      // (nobody waits for what a program that still has them open would write)
      child?.stdout?.destroy();
      child?.stderr?.destroy();
      resolve({ code, out: (out + extra).trim(), ...(ended === undefined ? {} : { ended: true }) });
    };
    // no prompt for a user name or a password: a fetch that needs one fails instead of waiting
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: process.env.GIT_ASKPASS ?? '', SSH_ASKPASS: process.env.SSH_ASKPASS ?? '' };
    let child: ReturnType<typeof spawn> | undefined;
    try {
      child = spawn('git', args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      resolve({ code: -1, out: String(e) });
      return;
    }
    const keep = (b: Buffer) => {
      out = (out + b.toString('utf8')).slice(-4000);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    child.on('error', (e: NodeJS.ErrnoException) => finish(-1, e.code === 'ENOENT' ? '\ngit is not installed (or not on the PATH)' : `\n${e.message}`));
    child.on('close', (code) => (ended === undefined ? finish(code ?? -1) : finish(-1, ended)));
    // with what it started: git's helper for the network waits on for a server that does not answer
    const end = (why: string) => {
      ended ??= why;
      if (child.pid === undefined) return finish(-1, why);
      void endTree(child.pid, at, !clones(args)).catch(() => undefined).then(() => finish(-1, why));
    };
    const stop = () => end('\nstopped');
    const timer = setTimeout(() => end(`\nno answer in ${Math.round((opts.timeoutMs ?? 0) / 60_000)} min`), opts.timeoutMs ?? 15 * 60_000);
    timer.unref?.();
    if (opts.signal?.aborted) stop();
    else opts.signal?.addEventListener('abort', stop, { once: true });
  });
}

/** The last lines git wrote, short: the reason a fetch did not work. */
export function gitReason(out: string): string {
  const lines = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const fatal = lines.filter((l) => /^(fatal|error):|not a git repository|is not installed|no answer in|stopped$/i.test(l));
  return (fatal.length ? fatal : lines).slice(-2).join(' ').replace(/\s+/g, ' ').slice(0, 300) || 'git failed';
}

export function readSubmoduleState(stateDir: string): SubmoduleState | undefined {
  try {
    return JSON.parse(readFileSync(join(stateDir, STATE), 'utf8')) as SubmoduleState;
  } catch {
    return undefined;
  }
}

/** Keep what was found (no file when the project has no submodules) and update ARCHITECTURE.md. */
export function writeSubmoduleState(stateDir: string, state: SubmoduleState | undefined): void {
  const file = join(stateDir, STATE);
  try {
    if (state?.all.length) {
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
    }
    else if (existsSync(file)) rmSync(file);
  } catch {
    /* the state folder may not exist yet: the next run writes it */
  }
  syncArchitectureNote(stateDir);
}

/**
 * Look at a project's submodules and, with fetch, check out the missing ones (git submodule update).
 * The result is kept in the state folder. A project without .gitmodules gives undefined.
 */
export async function prepareSubmodules(root: string, stateDir: string, opts: { fetch?: boolean; signal?: AbortSignal; timeoutMs?: number; error?: string } = {}): Promise<SubmoduleState | undefined> {
  // (git of a work that was stopped still goes on in this folder: what it takes away looks like code that is here)
  await abortable(gitStillIn(resolvePath(root), true) ?? Promise.resolve(), opts.signal);
  let found = findSubmodules(root);
  if (!found.all.length) {
    writeSubmoduleState(stateDir, undefined);
    return undefined;
  }
  let error = found.missing.length ? opts.error : undefined;
  if (found.missing.length && opts.fetch) {
    // only the missing ones, each from the repository that owns it (a nested one from its parent
    // submodule): the submodules that are here keep the commits they are at
    const byOwner = new Map<string, Submodule[]>();
    for (const m of found.missing) {
      const owner = found.all.filter((o) => m.path.startsWith(`${o.path}/`)).sort((x, y) => y.path.length - x.path.length)[0]?.path ?? '';
      byOwner.set(owner, [...(byOwner.get(owner) ?? []), owner ? { ...m, path: m.path.slice(owner.length + 1) } : m]);
    }
    const reasons: string[] = [];
    for (const [owner, mods] of byOwner) {
      const at = owner ? join(root, owner) : root;
      const r = await checkOutMissing(at, mods, (args) => gitAgain(async () => {
        const g = await runGit(at, args, opts);
        return { ...g, stderr: g.out };
      }), opts.signal);
      opts.signal?.throwIfAborted();
      if (r.code !== 0) reasons.push(gitReason(r.out));
    }
    found = findSubmodules(root);
    error = found.missing.length ? reasons[0] ?? 'git checked out nothing for them' : undefined;
  }
  const prev = readSubmoduleState(stateDir);
  const same = (a?: string[]) => !!a && a.length === found.missing.length && found.missing.every((m) => a.includes(m.path));
  const state: SubmoduleState = {
    at: new Date().toISOString(),
    all: found.all.map((m) => m.path),
    missing: found.missing,
    ...(error ? { error } : {}),
    ...(found.missing.length && same(prev?.accepted) ? { accepted: prev!.accepted } : {}),
  };
  writeSubmoduleState(stateDir, state);
  return state;
}

/** For the agent and the answers: what code is not here and what that means. Empty when nothing is missing. */
export function missingCodeNote(stateDir: string): string {
  const s = readSubmoduleState(stateDir);
  if (!s?.missing.length) return '';
  return [
    `These git submodules are not checked out in this copy of the project${s.error ? ` (fetching them did not work: ${s.error})` : ''}:`,
    ...s.missing.map((m) => `- ${m.path}${m.url ? ` (${m.url})` : ''}`),
    'Their code cannot be read here, a build that needs them cannot run here, and what uses them cannot be checked by building. Do not try to fetch, download or recreate them; work with the code that is here, and say what could not be checked because of them.',
  ].join('\n');
}

/** The section of ARCHITECTURE.md on the missing code: written, replaced or removed. */
export function syncArchitectureNote(stateDir: string): void {
  const file = join(stateDir, 'ARCHITECTURE.md');
  if (!existsSync(file)) return;
  try {
    const text = readFileSync(file, 'utf8');
    const base = stripArchitectureNote(text).replace(/\s+$/, '');
    const note = missingCodeNote(stateDir);
    const next = note ? `${base}\n\n${BEGIN}\n## Code Not Present Here\n\n${note}\n${END}\n` : `${base}\n`;
    if (next !== text) writeFileSync(file, next);
  } catch {
    /* best effort */
  }
}

/** ARCHITECTURE.md without the missing-code section (the agent gets that part in full on its own). */
export function stripArchitectureNote(text: string): string {
  const a = text.indexOf(BEGIN);
  if (a < 0) return text;
  const b = text.indexOf(END, a);
  return (text.slice(0, a) + (b < 0 ? '' : text.slice(b + END.length))).replace(/\n{3,}/g, '\n\n');
}
