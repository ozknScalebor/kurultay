import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Is the analysis of a project still the project as it is? git says it without reading the files:
 * the commit checked out, what `git status` lists, and the content of the files it lists. The
 * mark is written when an analysis ends; the next time the project is used it is compared with
 * the project as it is then – the same mark, nothing to analyse.
 */

const MARK_FILE = 'analysis-mark.json';
/** a changed file larger than this counts by its size and time, not its content */
const HASH_LIMIT = 2 * 1024 * 1024;

function git(root: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', ['--no-optional-locks', '-c', 'core.quotepath=off', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
  } catch {
    return undefined;
  }
}

/**
 * The project's mark: undefined when it is not a git work tree of its own (no git, or a folder
 * inside another repository – then git cannot tell what changed in this folder alone).
 */
export function projectMark(root: string): string | undefined {
  const top = git(root, ['rev-parse', '--show-toplevel'])?.trim();
  if (!top) return undefined;
  // the folder must be the top of its repository: a sub-folder's status would be the whole repository's
  if (!sameFolder(top, root)) return undefined;
  const head = git(root, ['rev-parse', '--verify', '-q', 'HEAD'])?.trim() ?? 'no commit';
  const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  if (status === undefined) return undefined;
  const h = createHash('sha256').update(`${head}\0${status}`);
  // a file that stays modified can change again: its content counts, not only its line in the status
  const entries = status.split('\0').filter(Boolean);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const code = e.slice(0, 2);
    const path = e.slice(3);
    // a rename lists the old name after it
    if (code[0] === 'R' || code[0] === 'C') i++;
    if (code.includes('D')) continue;
    const abs = join(root, path);
    try {
      const st = statSync(abs);
      if (!st.isFile()) h.update(`\0${path}:dir`);
      else if (st.size > HASH_LIMIT) h.update(`\0${path}:${st.size}:${st.mtimeMs}`);
      else h.update(`\0${path}:`).update(readFileSync(abs));
    } catch {
      h.update(`\0${path}:gone`);
    }
  }
  return h.digest('hex');
}

/** The same folder, however it is written (git prints the real path: symlinks resolved, a drive letter's case). */
function sameFolder(a: string, b: string): boolean {
  const norm = (p: string) => {
    let r = p;
    try {
      r = realpathSync.native(p);
    } catch {
      /* as it is */
    }
    r = r.replace(/\\/g, '/').replace(/\/+$/, '');
    return process.platform === 'win32' ? r.toLowerCase() : r;
  };
  return norm(a) === norm(b);
}

/** The mark the last analysis left in the project's state folder. */
export function savedMark(stateDir: string): string | undefined {
  try {
    const m = JSON.parse(readFileSync(join(stateDir, MARK_FILE), 'utf8')) as { mark?: unknown };
    return typeof m.mark === 'string' ? m.mark : undefined;
  } catch {
    return undefined;
  }
}

/** Write the mark of the project as an analysis found it (nothing for a folder git cannot tell about). */
export function saveMark(stateDir: string, mark: string | undefined): void {
  const file = join(stateDir, MARK_FILE);
  if (!mark) {
    if (existsSync(file)) writeFileSync(file, '{}');
    return;
  }
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ mark, at: new Date().toISOString() })}\n`);
}
