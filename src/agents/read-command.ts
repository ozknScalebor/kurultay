/**
 * Commands that only look at the project (`git status`, `ls`, `grep`): run without asking, also where commands are
 * asked about. A short list and nothing clever: what is not certain is asked. So a command line is taken only when it
 * reads the same in every shell – no variables, no `$(…)`, no redirection, no escapes –, each of its commands is on the
 * list with options that cannot write or start anything, and every place it names is in the project.
 * PowerShell's own commands are in read-powershell.ts.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, posix, resolve, win32 } from 'node:path';
import { asSystem, leadsTo, realPlace } from './places.js';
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
  // (\\server\share is another computer, unless the project itself is on one)
  if (p.startsWith('~') || (/^[\\/]{2}/.test(p) && !(win && /^[\\/]{2}/.test(root)))) return false;
  // Windows: two dots anywhere (it drops a blank behind them), and C:file, a place on another drive (HEAD:src/a.ts is not).
  // And a bash takes the backslash out of a word there: `.\./x` is a place above, `C:/work/app\2/x` one in app2
  if (win && /(^|[\\/:=])\s*\.[\s.]*\.\s*([\\/]|$)|(^|[\\/])\.\\\.([\\/]|$)|^[a-z](\\:|:(?![\\/]))/i.test(p)) return false;
  if (win && path.isAbsolute(p) && p.includes('/') && p.includes('\\')) return false;
  if (path.isAbsolute(p)) {
    const within = (at: string, top: string): boolean => {
      const rel = path.relative(top, path.resolve(at));
      return rel === '' || (!/^\.\.([\\/]|$)/.test(rel) && !path.isAbsolute(rel));
    };
    // (also as the system goes there: "link/.." is the folder above the one the link leads to – or by another name the project has)
    return [p, win ? p : asSystem(p)].every((at) => within(at, root)) || [p, path.normalize(p)].every((at) => within(leadsTo(at), realPlace(root) ?? root));
  }
  return !p.split(/[\\/:=]/).includes('..');
}

/**
 * The settings of a repository that start nothing when git only looks, as `section.key` (a part in quotes: `*`). The agent
 * may edit files in the project without being asked, and these are files too. The ones that do start a program – a driver
 * of a kind of file, a hook, a pager, a check of signatures, a server that has the missing objects, another file of
 * settings – are many, and git gets new ones: what is not here is asked.
 */
const HARMLESS = new RegExp(`^(?:${[
  'core\\.(?:abbrev|autocrlf|bare|bigfilethreshold|checkstat|commentchar|commitgraph|compression|editor|eol|excludesfile|filemode|fscache|hidedotfiles|ignorecase|logallrefupdates|longpaths|multipackindex|precomposeunicode|preloadindex|protecthfs|protectntfs|quotepath|repositoryformatversion|safecrlf|sharedrepository|sparsecheckout|sparsecheckoutcone|splitindex|symlinks|trustctime|untrackedcache|whitespace)',
  'diff\\.(?!external$)[\\w-]+',
  'merge\\.[\\w-]+',
  'remote\\.(?:\\*\\.)?(?:fetch|followremotehead|gh-resolved|glab-resolved|mirror|proxy|prune|prunetags|push|pushdefault|pushurl|puttykeyfile|skipdefaultupdate|skipfetchall|tagopt|url)',
  'extensions\\.(?:objectformat|refstorage|relativeworktrees|worktreeconfig)',
  'lfs\\.(?:\\*\\.)?(?:access|locksverify|repositoryformatversion|url)',
  '(?:advice|apply|author|blame|branch|bugtraq|color|column|commit|committer|credential|difftool|feature|fetch|format|gc|gitflow|grep|gui|http|i18n|index|init|log|maintenance|mergetool|notes|pack|pretty|pull|push|rebase|receive|rerere|safe|stash|status|submodule|svn|svn-remote|tag|tgit|url|user)\\..+',
].join('|')})$`, 'i');

/** the one hook a looking command runs (it refreshes the index) */
const LOOK_HOOK = 'post-index-change';

/** Does this file of settings hold only such? Line by line; what is not understood, or goes on in the next line, is none. `top`: the folder of the repository, `sub`: of a submodule */
function harmless(text: string, top: string, sub: boolean): boolean {
  let section = '';
  return text.split(/\r?\n/).every((line) => {
    if (line.endsWith('\\')) return false;
    const head = /^\s*\[\s*([\w.-]+)\s*("(?:[^"\\]|\\.)*"\s*)?\]/.exec(line);
    if (head) section = head[1] + (head[2] ? '.*' : '');
    const rest = line.slice(head?.[0].length ?? 0);
    if (/^\s*(?:[#;]|$)/.test(rest)) return true;
    const key = /^\s*([\w-]+)/.exec(rest)?.[1];
    // (for git `[branch "x"] [core] fsmonitor = …` is a setting of the second)
    if (!key) return false;
    const name = `${section}.${key}`.toLowerCase();
    // (git says there itself where the files of a submodule are)
    if (name === 'core.worktree') return sub;
    // a folder of hooks alone – as husky sets – is usual
    const hooks = name === 'core.hookspath' ? /=\s*([^"\\#;~%(]+)$/.exec(rest)?.[1].trim() : undefined;
    return hooks ? !existsSync(resolve(top, hooks, LOOK_HOOK)) : HARMLESS.test(name);
  });
}

/** the submodules a git folder has, by their names (one may have a slash in it) */
function submodulesIn(dir: string, name = ''): string[] {
  const at = join(dir, 'modules', name);
  const inner = existsSync(at) ? readdirSync(at, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => join(name, d.name)) : [];
  return inner.flatMap((n) => (existsSync(join(dir, 'modules', n, 'HEAD')) ? [n] : submodulesIn(dir, n)));
}

/** Does the repository of the folder `top` have such a setting or hook – or a submodule in it: `git status` and `git diff` look into each, by its own settings */
function startsAt(top: string, sub = false, git = join(top, '.git')): boolean {
  const link = /^gitdir: (.+?)[\r\n]*$/s.exec(readIf(git) ?? '');
  const dir = link ? resolve(top, link[1]) : git;
  const main = resolve(dir, readIf(join(dir, 'commondir'))?.replace(/[\r\n]+$/, '') ?? '');
  return existsSync(join(main, 'hooks', LOOK_HOOK))
    || ![join(main, 'config'), join(dir, 'config.worktree')].every((f) => harmless(readIf(f) ?? '', top, sub))
    // (by the file in its folder, as git goes – the agent may have it name another place –, and where git keeps it)
    || submodulesIn(dir).some((n) => startsAt(join(top, n), true) || startsAt(join(top, n), true, join(dir, 'modules', n)));
}

/** may a looking git command start a program here, by the settings or a hook of the repository? */
function gitStartsPrograms(root: string): boolean {
  try {
    // (the folders above it are those of its real place: a project may be opened through a link)
    for (let top = realPlace(root) ?? root; ; top = dirname(top)) {
      // (git takes a folder with this file for a repository itself, and `config` in it for its settings)
      if (/^(?:ref:|[\da-f]{40})/i.test(readIf(join(top, 'HEAD')) ?? '')) return true;
      if (existsSync(join(top, '.git'))) return startsAt(top);
      if (dirname(top) === top) return false;
    }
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
  // (cmd.exe hands what stands behind a `;` to the command before it, and to `git branch` nearly every word is an order: `git branch ; ls -D x`)
  if (command.includes(';') && line.parts.slice(0, -1).some((p) => p.words[0].text === 'git' && p.words[1]?.text === 'branch')) return false;
  return line.parts.every((p) => (looksOnWindows(p, root) || (!line.amp && cmdletReads(p, place))) && !startsHere(p.words[0].text, root));
}
