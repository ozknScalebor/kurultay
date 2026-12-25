import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** Is the code of a submodule folder here? (an empty folder, or one with only its .git, is not) */
function present(dir: string): boolean {
  try {
    return statSync(dir).isDirectory() && readdirSync(dir).some((n) => n !== '.git');
  } catch {
    return false;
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
    for (const m of mods) {
      const s = { ...m, path: prefix + m.path };
      all.push(s);
      if (present(join(dir, m.path))) walk(join(dir, m.path), `${s.path}/`, depth + 1);
      else missing.push(s);
    }
  };
  walk(root, '', 0);
  return { all, missing };
}

/** Run git in a folder: its exit code and the end of what it said. Never asks for a password. */
export function runGit(cwd: string, args: string[], opts: { signal?: AbortSignal; timeoutMs?: number } = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const at = Date.now();
    const finish = (code: number, extra = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', stop);
      resolve({ code, out: (out + extra).trim() });
    };
    // no prompt for a user name or a password: a fetch that needs one fails instead of waiting
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASKPASS: process.env.GIT_ASKPASS ?? '', SSH_ASKPASS: process.env.SSH_ASKPASS ?? '' };
    let child: ReturnType<typeof spawn>;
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
    // (ended by a stop or its time limit: that is said, whichever is seen first – git gone, or all it started)
    let ended: string | undefined;
    child.on('close', (code) => (ended === undefined ? finish(code ?? -1) : finish(-1, ended)));
    // with what it started: git's helper for the network waits on for a server that does not answer
    const end = (why: string) => {
      ended ??= why;
      if (child.pid === undefined) return finish(-1, why);
      void endTree(child.pid, at, true).catch(() => undefined).then(() => finish(-1, why));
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
  let found = findSubmodules(root);
  if (!found.all.length) {
    writeSubmoduleState(stateDir, undefined);
    return undefined;
  }
  let error = found.missing.length ? opts.error : undefined;
  if (found.missing.length && opts.fetch) {
    // only the missing ones, each from the repository that owns it (a nested one from its parent
    // submodule): the submodules that are here keep the commits they are at
    const byOwner = new Map<string, string[]>();
    for (const m of found.missing) {
      const owner = found.all.filter((o) => m.path.startsWith(`${o.path}/`)).sort((x, y) => y.path.length - x.path.length)[0]?.path ?? '';
      byOwner.set(owner, [...(byOwner.get(owner) ?? []), owner ? m.path.slice(owner.length + 1) : m.path]);
    }
    const reasons: string[] = [];
    for (const [owner, paths] of byOwner) {
      const r = await runGit(owner ? join(root, owner) : root, ['submodule', 'update', '--init', '--recursive', '--', ...paths], opts);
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
