/**
 * Commands that only look at the project (`git status`, `ls`, `grep`): run without asking, also where commands are
 * asked about. A short list and nothing clever: what is not certain is asked. So a command line is taken only when it
 * reads the same in every shell – no variables, no `$(…)`, no redirection, no escapes –, each of its commands is on the
 * list with options that cannot write or start anything, and every place it names is in the project.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, posix, resolve, win32 } from 'node:path';

const LOOKS = /^(ls|cat|head|tail|wc|pwd|grep|egrep|fgrep)$/;
const LOOKS_WIN = /^(dir|type|findstr)$/i;
const GIT = /^(status|diff|log|show|blame|shortlog|ls-files|rev-parse)$/;
/** git's own spelling and any shortening of it: a file written, a program of the settings started, files outside compared */
const GIT_NOT = /^--(ou|ext|text|no-i)/;
const GIT_BRANCH = /^(-a|-r|-v|-vv|--all|--remotes|--list|--verbose|--show-current)$/;

/** the commands of a line as words, or undefined when it holds anything a shell might read as more than words */
function wordsOf(cmd: string, win: boolean): string[][] | undefined {
  const parts: string[][] = [[]];
  let word: string | undefined;
  const end = (): void => { if (word !== undefined) parts[parts.length - 1].push(word); word = undefined; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === '"' || c === "'") {
      // cmd.exe knows no single quotes
      if (win && c === "'") return undefined;
      const e = cmd.indexOf(c, i + 1);
      if (e < 0) return undefined;
      const text = cmd.slice(i + 1, e);
      if (/[\r\n]/.test(text) || (c === '"' && (win ? /[$`%^!]|\\$/ : /[$`\\!]/).test(text))) return undefined;
      word = (word ?? '') + text;
      i = e;
    } else if (c === ' ' || c === '\t') end();
    else if (c === '|' || c === ';' || c === '&') {
      end();
      if (c !== ';' && cmd[i + 1] === c) i++;
      parts.push([]);
    } else if (/[\p{L}\p{N}_.,:/@=+-]/u.test(c) || (win && c === '\\') || (c === '~' && word)) word = (word ?? '') + c;
    else return undefined;
  }
  end();
  // (`git status;` ends with nothing)
  if (parts.length > 1 && !parts[parts.length - 1].length) parts.pop();
  return parts.every((p) => p.length) ? parts : undefined;
}

/** is what this word names in the project – as far as it names a place at all */
function inProject(word: string, root: string, win: boolean): boolean {
  // the value of an option is a place too (--file=/etc/passwd); one glued to its letter (-f/etc/passwd) is not looked into
  const value = /^-[^=]*=(.*)$/s.exec(word)?.[1];
  if (value === undefined && /^-.*[\\/~]/.test(word)) return false;
  const p = value ?? word;
  const path = win ? win32 : posix;
  if (p.startsWith('~') || /^[\\/]{2}/.test(p)) return false;
  if (path.isAbsolute(p)) {
    const rel = path.relative(root, path.resolve(p));
    return rel === '' || (!/^\.\.([\\/]|$)/.test(rel) && !path.isAbsolute(rel));
  }
  // C:file is a place on another drive; HEAD:src/a.ts is not
  return !(win && /^[a-z]:/i.test(p)) && !p.split(/[\\/:=]/).includes('..');
}

/**
 * Settings of the repository that make a looking git command start a program. The agent may edit files in the project
 * without being asked, and these are files too.
 */
function gitStartsPrograms(root: string): boolean {
  try {
    let top = root;
    while (!existsSync(join(top, '.git'))) {
      if (dirname(top) === top) return false;
      top = dirname(top);
    }
    let dir = join(top, '.git');
    const link = /^gitdir:\s*(.+)$/m.exec(readIf(dir) ?? '');
    if (link) dir = resolve(top, link[1].trim());
    const common = readIf(join(dir, 'commondir'));
    const main = common ? resolve(dir, common.trim()) : dir;
    const set = [join(main, 'config'), join(dir, 'config.worktree')].map((f) => readIf(f) ?? '');
    // the one hook a looking command runs (it refreshes the index); a folder of hooks alone – as husky sets – is usual
    const hooks = set.flatMap((t) => [...t.matchAll(/hookspath\s*=\s*"?([^"\r\n]*)/gi)].map((m) => resolve(top, m[1].trim())));
    if ([join(main, 'hooks'), ...hooks].some((d) => existsSync(join(d, 'post-index-change')))) return true;
    return set.some((t) => /fsmonitor|external|textconv|pager|include|\[\s*(filter|alias|gpg)|sshcommand|worktree\s*=/i.test(t));
  } catch {
    return true;
  }
}

function readIf(file: string): string | undefined {
  try { return readFileSync(file, 'utf8'); } catch { return undefined; }
}

/** does this command line only look at files and history of the project `root`, where it runs */
export function onlyReads(command: string, root: string, win = process.platform === 'win32'): boolean {
  const parts = wordsOf(command.trim(), win);
  if (!parts) return false;
  return parts.every(([verb, ...args]) => {
    const places = win && LOOKS_WIN.test(verb) ? args.filter((a) => !/^\/[a-z]{1,2}$/i.test(a)) : args;
    if (!places.every((a) => inProject(a, root, win))) return false;
    // (it would never end)
    if (verb === 'tail' && args.some((a) => /^(-\w*[fF]|--(f|retry))/.test(a))) return false;
    if (LOOKS.test(verb) || (win && LOOKS_WIN.test(verb))) return true;
    if (verb !== 'git' || !args.length) return false;
    const [sub, ...rest] = args;
    if (!(sub === 'branch' ? rest.every((a) => GIT_BRANCH.test(a)) : GIT.test(sub) && !rest.some((a) => GIT_NOT.test(a)))) return false;
    return !gitStartsPrograms(root);
  });
}
