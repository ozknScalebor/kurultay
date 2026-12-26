/**
 * Commands that only look at the project (`git status`, `ls`, `grep`): run without asking, also where commands are
 * asked about. A short list and nothing clever: what is not certain is asked. So a command line is taken only when it
 * reads the same in every shell – no variables, no `$(…)`, no redirection, no escapes –, each of its commands is on the
 * list with options that cannot write or start anything, and every place it names is in the project.
 * PowerShell's own commands are in read-powershell.ts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, posix, resolve, win32 } from 'node:path';
import { cmdletOf, cmdletReads, opensWhatComes, windowsParts, type WindowsPart } from './read-powershell.js';

const LOOKS = /^(ls|cat|head|tail|wc|pwd|grep|egrep|fgrep)$/;
const LOOKS_WIN = /^(dir|type|findstr)$/i;
const GIT = /^(status|diff|log|show|blame|shortlog|ls-files|rev-parse)$/;
/** git's own spelling and any shortening of it: a file written, a program of the settings started, files outside compared */
const GIT_NOT = /^--(ou|ext|text|no-i)/;
const GIT_BRANCH = /^(-a|-r|-v|-vv|--all|--remotes|--list|--verbose|--show-current)$/;

/** the commands of a line as words, or undefined when it holds anything a shell might read as more than words (Windows: windowsParts) */
function wordsOf(cmd: string): string[][] | undefined {
  const parts: string[][] = [[]];
  let word: string | undefined;
  const end = (): void => { if (word !== undefined) parts[parts.length - 1].push(word); word = undefined; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === '"' || c === "'") {
      const e = cmd.indexOf(c, i + 1);
      if (e < 0) return undefined;
      const text = cmd.slice(i + 1, e);
      if (/[\r\n]/.test(text) || (c === '"' && /[$`\\!]/.test(text))) return undefined;
      word = (word ?? '') + text;
      i = e;
    } else if (c === ' ' || c === '\t') end();
    else if (c === '|' || c === ';' || c === '&') {
      end();
      if (c !== ';' && cmd[i + 1] === c) i++;
      parts.push([]);
    } else if (/[\p{L}\p{N}_.,:/@=+-]/u.test(c) || (c === '~' && word)) word = (word ?? '') + c;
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
  // Windows: two dots anywhere (it drops a blank behind them), and C:file, a place on another drive (HEAD:src/a.ts is not).
  // And a bash takes the backslash out of a word there: `.\./x` is a place above, `C:/work/app\2/x` one in app2
  if (win && /(^|[\\/:=])\s*\.[\s.]*\.\s*([\\/]|$)|(^|[\\/])\.\\\.([\\/]|$)|^[a-z](\\:|:(?![\\/]))/i.test(p)) return false;
  if (win && path.isAbsolute(p) && p.includes('/') && p.includes('\\')) return false;
  if (path.isAbsolute(p)) {
    const rel = path.relative(root, path.resolve(p));
    return rel === '' || (!/^\.\.([\\/]|$)/.test(rel) && !path.isAbsolute(rel));
  }
  return !p.split(/[\\/:=]/).includes('..');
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

/** the commands every shell knows by that name */
function looks([verb, ...args]: string[], root: string, win: boolean): boolean {
  // (a comma or a = parts two places for cmd.exe, a comma for PowerShell)
  const each = win ? args.flatMap((a) => [a, ...a.split(/[,=]/)]) : args;
  const places = win && LOOKS_WIN.test(verb) ? each.filter((a) => !/^\/[a-z]{1,2}$/i.test(a)) : each;
  if (!places.every((a) => inProject(a, root, win))) return false;
  // (cmd.exe hands what stands behind a `;` to the program before it: `git log --grep x; head --output=y`)
  if (win && each.some((a) => GIT_NOT.test(a))) return false;
  // (it would never end)
  if (verb === 'tail' && args.some((a) => /^(-\w*[fF]|--(f|retry))/.test(a))) return false;
  if (LOOKS.test(verb) || (win && LOOKS_WIN.test(verb))) return true;
  if (verb !== 'git' || !args.length) return false;
  const [sub, ...rest] = args;
  if (!(sub === 'branch' ? rest.every((a) => GIT_BRANCH.test(a)) : GIT.test(sub) && !each.some((a) => GIT_NOT.test(a)))) return false;
  return !gitStartsPrograms(root);
}

/** a place of the files' own: PowerShell has others with a name before the colon (`Env:`, `HKLM:`), and a file has more than its text behind one */
const ofFiles = (word: string): boolean => !word.replace(/^[a-z]:(?=[\\/])/i, '').includes(':');

/**
 * The same on Windows, where `ls`, `dir`, `cat` and `type` are names of PowerShell's own commands: an option that is
 * none of a Unix command (`-OutVariable`, `-ov`, `-Wait`, `-Path:…`) is left to that list, as is a place that is no file.
 */
function looksOnWindows({ words, piped }: WindowsPart, root: string): boolean {
  if (words.some((w) => w.own)) return false;
  const [verb, ...args] = words;
  const cmdlet = cmdletOf(verb.text);
  if (cmdlet && ((piped && opensWhatComes(cmdlet)) || !args.every((a) => ofFiles(a.text) && (!a.text.startsWith('-') || /^(--[a-z-]+|-(?!w|pi|\w+v)[a-z0-9]{1,5})$/i.test(a.text))))) return false;
  return looks(words.map((w) => w.text), root, true);
}

/** cmd.exe looks for a program in the folder first: a `git.cmd` the agent wrote there would be started */
const PROGRAMS = ['com', 'exe', 'bat', 'cmd', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'msc'];
const startsHere = (verb: string, root: string): boolean => PROGRAMS.some((x) => existsSync(join(root, `${verb}.${x}`)));

/** does this command line only look at files and history of the project `root`, where it runs */
export function onlyReads(command: string, root: string, win = process.platform === 'win32'): boolean {
  if (!win) return wordsOf(command.trim())?.every((words) => looks(words, root, false)) ?? false;
  const line = windowsParts(command.trim());
  if (!line) return false;
  // (a comma, a = or a ; parts two places for cmd.exe; `.*` is the folder above, too, for a bash)
  const place = (word: string): boolean => word.split(/[,=;]/).every((p) => !!p && ofFiles(p) && !/(^|[\\/])\.[.*?]+([\\/]|$)/.test(p) && inProject(p, root, true));
  return line.parts.every((p) => (looksOnWindows(p, root) || (!line.amp && cmdletReads(p, place))) && !startsHere(p.words[0].text, root));
}
