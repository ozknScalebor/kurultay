/**
 * Commands of a run nobody watches (the Jira work): the issue's text comes from the issue tracker, and
 * anyone who can write an issue could ask the agent to run something harmful. The agent may build, test
 * and change files in its work tree; a command that deletes or overwrites things outside it, changes the
 * computer itself or reaches other machines is refused without asking anyone. A guard against the obvious
 * cases, not a sandbox: the network fence and the work tree stay the real limits.
 */
import { posix } from 'node:path';
import { asSystem, realPlace } from './places.js';

/** verbs that delete, change or take away what any of their arguments name (mv: its source is gone too) */
const ANY_ARG = /^(rm|rmdir|del|erase|rd|unlink|shred|rimraf|remove-item|ri|mv|move|move-item|set-content|out-file|add-content|clear-content|truncate|chmod|chown|icacls|takeown|attrib|tee|mkdir|md|touch|new-item|ni)$/i;
/** verbs that write to their last argument (reading from elsewhere is fine) */
const LAST_ARG = /^(cp|copy|copy-item|xcopy|ln|mklink)$/i;
/** what may run in a folder outside the work tree (after a cd): commands that only look */
const LOOKS = /^(ls|dir|ll|cat|type|head|tail|less|more|grep|egrep|rg|findstr|wc|sort|uniq|cut|tree|stat|file|du|pwd|echo|printf|test|\[|\[\[|true|false|which|where|exit|fi|done|esac|get-childitem|gci|get-content|gc|get-location|select-string|sls|write-output|write-host)(\s|$)/i;
/** Windows commands whose options start with "/" */
const WIN_VERB = /^(del|erase|rd|rmdir|copy|xcopy|robocopy|move|attrib|icacls|takeown|mklink)$/i;
/** commands that change the computer itself or reach other machines – whatever their arguments (judged from their own name on) */
const NEVER: Array<[RegExp, string]> = [
  [/^(shutdown|reboot|halt|poweroff|init\s+0|stop-computer|restart-computer)\b/i, 'shuts the computer down'],
  [/^(format|diskpart|mkfs(\.\w+)?|fdisk|parted|bcdedit|vssadmin)(\s|$)/i, 'changes the disks'],
  [/^reg\s+(add|delete|import|load|unload)\b/i, 'changes the Windows registry'],
  [/^(set-itemproperty|new-itemproperty|remove-itemproperty)\s+.*\b(hklm|hkcu|registry::)/i, 'changes the Windows registry'],
  [/^(net\s+(user|localgroup)|useradd|userdel|usermod|passwd|sc\s+(create|delete|config)|schtasks|crontab)\b/i, 'changes users, services or scheduled tasks'],
  [/^(ssh|scp|sftp|rsync|ftp|telnet|nc|ncat|netcat)(\s|$)/i, 'reaches another machine'],
  [/^(curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm)(\s|$)/i, 'reaches the network'],
  [/^dd\s.*\bof=/i, 'writes raw data over a file or disk'],
];
/** another coding agent: started by a command it has nobody's rules, and can be told to do everything without asking */
const AGENT = /^(claude|claude-code|codex|gemini|gemini-cli|opencode|opencode-ai|qwen|qwen-code)(@\S+)?(?!\s+(-v|--version|-h|--help)$)(\s|$)/i;
/** words of the shell before a command, and what is set for it */
const BEFORE = /^(\{|!|then|do|else|elif|if|while|until|\w+\+?=.*)$/is;
/**
 * Commands that run the one after them, as a command line names them: which of their options take the next word (the letters
 * of the short ones, the long ones), how many words of their own stand before the command; `line`: an option with a whole
 * command line, `dir`: the folder it runs in.
 */
interface Starter { name: RegExp; short?: string; long?: RegExp; own?: number; line?: RegExp; dir?: RegExp }
const STARTERS: Starter[] = [
  { name: /^sudo$/, short: 'ugCDhpRrTtU', long: /^--(user|group|close-from|chdir|host|prompt|chroot|role|type|command-timeout|other-user)$/, dir: /^(-D|--chdir)/ },
  { name: /^doas$/, short: 'uC' },
  { name: /^env$/, short: 'uCS', long: /^--(unset|chdir|split-string)$/, line: /^(-S|--split-string)/, dir: /^(-C|--chdir)/ },
  { name: /^time$/, short: 'fo', long: /^--(format|output)$/ },
  { name: /^timeout$/, short: 'ks', long: /^--(kill-after|signal)$/, own: 1 },
  { name: /^nice$/, short: 'n', long: /^--adjustment$/ },
  { name: /^ionice$/, short: 'cn', long: /^--(class|classdata)$/ },
  { name: /^stdbuf$/, short: 'ioe', long: /^--(input|output|error)$/ },
  { name: /^exec$/, short: 'a' },
  { name: /^(nohup|setsid|command|builtin|call)$/ },
  { name: /^(npx|bunx|pnpx|(npm|pnpm|yarn) exec|npm x|(pnpm|yarn) dlx|bun x)$/, short: 'pcw', long: /^--(package|call|workspace|registry|cache|prefix)$/, line: /^(-c|--call)/ },
  // (PowerShell's, and cmd.exe's: a title in quotes, options with a "/")
  { name: /^(start-process|saps|start)$/, long: /^-(argumentlist|workingdirectory|verb|windowstyle|credential|redirectstandard\w+)$/i },
];
/** commands that run the command line they are given */
const SHELL = /^(powershell|pwsh|cmd|bash|sh|zsh|dash|eval)$/i;
/** the bit bucket and the command's own output */
const NO_FILE = /^(nul|\$null|\/dev\/(null|stdout|stderr|tty))$/i;

/** one command of a line; `(` and `)` around commands come as parts of their own */
interface Part { group?: '(' | ')'; words: string[]; /** files it is redirected into */ into: string[]; /** command lines run for it: `$(…)`, `<(…)`, backticks */ inner: string[]; /** the text given to it with << or <<< */ doc: string; /** what it reads: the command piped into it, or the one in its `<(…)` */ from?: Part; /** the commands of a `{ … }` or `( … )` that ends here */ of?: Part[] }

/** where the `$(` whose text starts at i ends (the place of its `)`), or -1 */
function closing(s: string, i: number): number {
  for (let depth = 1; i < s.length; i++) {
    if (s[i] === "'" || s[i] === '"') { const e = s.indexOf(s[i], i + 1); if (e > 0) i = e; }
    else if (s[i] === '(') depth++;
    else if (s[i] === ')' && !--depth) return i;
  }
  return -1;
}

/**
 * The commands a command line is made of, read as a shell does: what stands in quotes, in a comment or in a text
 * given with << is no command (a commit message that names one, a script being written to a file).
 */
function partsOf(cmd: string, win: boolean): Part[] {
  const parts: Part[] = [];
  const fresh = (): Part => ({ words: [], into: [], inner: [], doc: '' });
  let part = fresh();
  let word: string | undefined;
  /** what the next word is: a file written into, one read, or the word that ends a << text */
  let next: 'into' | 'from' | 'doc' | 'text' | undefined;
  const docs: Array<{ end: string; part: Part }> = [];
  /** the `case … esac` it is in, and whether what comes are patterns (`a|b)`) – no commands */
  const cases: Array<'patterns' | 'commands'> = [];
  const endWord = (): void => {
    if (word === undefined) return;
    if (next === 'into') part.into.push(word);
    else if (next === 'doc') docs.push({ end: word, part });
    else if (next === 'text') part.doc = word;
    else if (next !== 'from') part.words.push(word);
    word = next = undefined;
    const said = part.words.slice(Math.max(0, part.words.findIndex((x) => !BEFORE.test(x))));
    if (cases.length && said[0] === 'esac') cases.pop();
    else if (said.length === 3 && said[0] === 'case' && said[2] === 'in') { cases.push('patterns'); part.words = []; }
  };
  const endPart = (): void => {
    endWord();
    next = undefined;
    if (part.words.length || part.into.length || part.inner.length) parts.push(part);
    part = fresh();
  };
  /** a command run in place at i (`$(…)`, backticks): taken as it stands; returns where it ends, or -1 */
  const inPlace = (i: number): number => {
    const from = cmd.startsWith('$(', i) ? i + 2 : !win && cmd[i] === '`' ? i + 1 : -1;
    if (from < 0) return -1;
    const e = cmd[i] === '`' ? cmd.indexOf('`', from) : closing(cmd, from);
    if (e < 0) return -1;
    part.inner.push(cmd.slice(from, e));
    word = (word ?? '') + cmd.slice(i, e + 1);
    return e;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    const ran = inPlace(i);
    if (ran >= 0) { i = ran; continue; }
    if (c === "'" && cmd.indexOf("'", i + 1) > 0) {
      const e = cmd.indexOf("'", i + 1);
      word = (word ?? '') + cmd.slice(i + 1, e);
      i = e;
    } else if (c === '"' && cmd.indexOf('"', i + 1) > 0) {
      word ??= '';
      for (i++; i < cmd.length && cmd[i] !== '"'; i++) {
        const sub = inPlace(i);
        if (sub >= 0) { i = sub; continue; }
        // \" is a quote in the text – but the end of a Windows folder ("C:\dir\")
        if (cmd[i] === '\\' && /["\\$`]/.test(cmd[i + 1] ?? '') && !(win && (cmd[i + 1] !== '"' || /^(\s|$)/.test(cmd.slice(i + 2))))) i++;
        word += cmd[i];
      }
    } else if (c === '\\' && /^\r?\n/.test(cmd.slice(i + 1))) {
      endWord();
      i = cmd.indexOf('\n', i);
    } else if (c === '\\' && !win && i + 1 < cmd.length) word = (word ?? '') + cmd[++i];
    else if (c === '\n') {
      endPart();
      for (const d of docs.splice(0)) {
        const lines = cmd.slice(i + 1).split('\n');
        const n = lines.findIndex((l) => l.trim() === d.end);
        const doc = n < 0 ? lines : lines.slice(0, n);
        d.part.doc = doc.join('\n');
        i += [...doc, ...(n < 0 ? [] : [lines[n]])].join('\n').length + 1;
      }
    } else if (/\s/.test(c)) endWord();
    else if (c === '#' && word === undefined) {
      const e = cmd.indexOf('\n', i);
      i = (e < 0 ? cmd.length : e) - 1;
    } else if (c === '>' || (c === '&' && cmd[i + 1] === '>')) {
      if (word !== undefined && /^\d$/.test(word)) word = undefined;
      endWord();
      const op = /^&?>[>|]?/.exec(cmd.slice(i))![0];
      i += op.length - 1;
      const fd = /^&(\d|-)/.exec(cmd.slice(i + 1));
      if (fd) i += fd[0].length;
      else {
        if (cmd[i + 1] === '&') i++;
        next = 'into';
      }
    } else if (c === '<' && cmd[i + 1] === '(' && closing(cmd, i + 2) > 0) {
      endWord();
      const e = closing(cmd, i + 2);
      part.inner.push(cmd.slice(i + 2, e));
      part.from = partsOf(cmd.slice(i + 2, e), win).at(-1);
      i = e;
    } else if (c === '<') {
      endWord();
      const op = /^<(<<|<-?)?/.exec(cmd.slice(i))![0];
      i += op.length - 1;
      next = op === '<<<' ? 'text' : op === '<' ? 'from' : 'doc';
    } else if (cases.at(-1) === 'patterns' && /[()|]/.test(c)) {
      endWord();
      part.words = [];
      if (c === ')') cases[cases.length - 1] = 'commands';
    } else if (c === ';' && /^;;?&?/.exec(cmd.slice(i))![0].length > 1 && cases.length) {
      endPart();
      if (cases.length) cases[cases.length - 1] = 'patterns';
      i += /^;;?&?/.exec(cmd.slice(i))![0].length - 1;
    } else if (c === '(' && word !== undefined && /^\w+\+?=$/.test(word) && closing(cmd, i + 1) > 0) {
      // a list: NAME=(a b)
      const e = closing(cmd, i + 1);
      part.inner.push(...partsOf(cmd.slice(i + 1, e), win).flatMap((p) => p.inner));
      word += cmd.slice(i, e + 1);
      i = e;
    } else if (c === '(' && /^\(\s*\)\s*[{(]/.test(cmd.slice(i))) {
      // a function: NAME() { …
      endWord();
      part.words.pop();
      i = cmd.indexOf(')', i);
      endPart();
    } else if (c === '(' || c === ')') {
      endPart();
      const open = c === ')' ? parts.findLastIndex((p) => p.group === '(' ) : -1;
      parts.push({ ...fresh(), group: c, ...(open < 0 ? {} : { of: parts.slice(open + 1) }) });
    } else if (c === ';' || c === '|' || c === '&') {
      endPart();
      if (c === '|' && cmd[i + 1] !== '|' && cmd[i - 1] !== '|') {
        const last = parts.at(-1);
        const open = last?.words[0] === '}' ? parts.findLastIndex((p) => p.words[0] === '{') : -1;
        part.from = open < 0 ? last : { ...fresh(), of: parts.slice(open, -1) };
        // (`|&` gives it the errors, too)
        if (cmd[i + 1] === '&') i++;
      }
    }
    else word = (word ?? '') + c;
  }
  endPart();
  return parts;
}

/** what a command writes, where the line says it: the words of an echo, the text a cat was given */
function textOf(part: Part | undefined): string {
  if (part?.of) return part.of.map(textOf).filter(Boolean).join('\n');
  if (part?.words[0] === '{') return textOf({ ...part, words: part.words.slice(1) });
  const verb = part?.words[0] ?? '';
  if (part && /^(cat|tee|type|get-content)$/i.test(verb)) return part.doc || textOf(part.from);
  if (!part || !/^(echo|printf|write-output|write-host)$/i.test(verb)) return '';
  const words = part.words.slice(1).filter((w, i) => i || !/^-[neE]+$/.test(w));
  // (a printf writes its words by the first: in one line, or each in its own)
  return [words.join(' '), ...(verb === 'printf' ? words.slice(1) : [])].join('\n').replace(/\\n/g, '\n');
}

/** a command line as it is once the shell put in what it says itself: a variable it set before, the words of a `$(echo …)` */
function spelledOut(line: string, vars: Map<string, string>, win: boolean): string {
  let out = line.replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a?: string, b?: string) => vars.get(a ?? b ?? '') ?? all);
  for (let i = out.indexOf('$('); i >= 0; i = out.indexOf('$(', i + 1)) {
    const e = closing(out, i + 2);
    const said = e < 0 ? '' : textOf(partsOf(out.slice(i + 2, e), win).at(-1));
    if (said) out = out.slice(0, i) + said + out.slice(e + 1);
  }
  return win ? out : out.replace(/`([^`]*)`/g, (all, c: string) => textOf(partsOf(c, win).at(-1)) || all);
}

const HOME = /^(~|\$\{?HOME\b|\$env:(USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA|SystemRoot|windir)|%(USERPROFILE|HOMEPATH|APPDATA|LOCALAPPDATA|SystemRoot|windir)%)/i;
const slash = (p: string): string => p.replace(/\\/g, '/');

/** a word of a command line as the name of a program: without its folder and its ending */
const programOf = (word: string): string => (word.split(/[\\/]/).pop() ?? '').replace(/\.(exe|cmd|bat|ps1)$/i, '');

/**
 * A command without what only starts it (`sudo -u bob`, `env X=1`, `timeout 600`, `npx -y`): the words it runs, the folder
 * it is given for that, and the command lines it is given. No words: it runs nothing (`command -v name` only asks where that is).
 */
function started(all: string[], win: boolean): { words: string[]; dir?: string; lines: string[] } {
  let words = all;
  let dir: string | undefined;
  const lines: string[] = [];
  for (;;) {
    while (words.length && BEFORE.test(words[0])) words = words.slice(1);
    if (words[0] === 'function') { words = words.slice(2); continue; }
    const names = [programOf(words[0] ?? ''), `${programOf(words[0] ?? '')} ${words[1] ?? ''}`].map((n) => n.toLowerCase());
    const by = STARTERS.find((x) => names.some((n) => x.name.test(n)));
    if (!by || (names[0] === 'start' && !win)) return { words, dir, lines };
    let i = by.name.test(names[0]) ? 1 : 2;
    for (; i < words.length; i++) {
      const x = words[i];
      if (x === '--') { i++; break; }
      // (what start gives its window for a title is in quotes: it is empty, or has a blank)
      if (win && names[0] === 'start' && (!x || /\s/.test(x) || /^\/\w+$/.test(x))) { if (/^\/d$/i.test(x)) dir = words[++i]; continue; }
      if (!x.startsWith('-')) break;
      if (names[0] === 'command' && /^-\w*v/i.test(x)) return { words: [], lines };
      // the value of an option: in the next word, glued to its letter or behind a =
      const at = x.startsWith('--') || !by.short ? -1 : [...x].findIndex((c, n) => n > 0 && by.short!.includes(c));
      const glued = at > 0 ? x.slice(at + 1) : /^--[\w-]+=(.*)$/s.exec(x)?.[1] ?? '';
      const next = !glued && (at > 0 || by.long?.test(x));
      const value = glued || (next ? words[++i] ?? '' : '');
      const option = at > 0 ? `-${x[at]}` : x;
      if (by.dir?.test(option)) dir = value;
      if (by.line?.test(option)) lines.push(value);
    }
    words = words.slice(i + (by.own ?? 0));
  }
}

/** the place a word names, from the folder the command runs in; a place of the user's or the system's own starts with ~ */
const placeOf = (word: string, cwd: string): string => posix.normalize(inFull(word, cwd));

/** … with the ".." that stand in it */
function inFull(word: string, cwd: string): string {
  // what a work tree shares with the folder it was made from is that folder's
  if (/--git-common-dir/.test(word)) return '~';
  const w = slash(word).replace(/^(\$PWD|\$\{PWD\}|\$\(pwd\)|`pwd`)/, '.');
  if (HOME.test(w)) return `~/${w}`;
  return /^([a-zA-Z]:)?\//.test(w) ? w : `${cwd}/${w}`;
}

/** a word that names a place outside the work tree (an absolute path elsewhere, the home folder, a parent) */
function outside(word: string, roots: string[], cwd: string): boolean {
  const w = word.replace(/[;,]+$/, '');
  if (!w || NO_FILE.test(w)) return false;
  // compared as text with "/" (a Windows path is judged the same on any computer), case folded
  const text = (p: string): string => posix.normalize(slash(p)).replace(/\/+$/, '').toLowerCase();
  // (a work folder opened through a link has two names; and "link/.." is the folder above the one the link leads to)
  const names = roots.flatMap((root) => [root, realPlace(root) ?? root]).map(text);
  const target = inFull(w, cwd);
  return [target, asSystem(target)].map(text).some((t) => !names.some((n) => t === n || t.startsWith(`${n}/`)));
}

/** git commands that only look, also at another repository */
const GIT_LOOKS = /^(log|show|diff|status|blame|grep|rev-parse|rev-list|ls-files|ls-tree|cat-file|describe|shortlog|merge-base|show-ref|for-each-ref|check-ignore|help|version|--version)$/;

/**
 * Why a git command may not run unattended. The work is mostly in a work tree: its files are its own, but its
 * branches, stash and settings are those of the folder it was made from – the person's, or the clone every issue
 * shares. The agent's own work (add, commit, restore, reset, a checkout in its tree) is not touched by this.
 */
function gitRisk(words: string[], roots: string[], cwd: string): string | undefined {
  let at = cwd;
  const places: string[] = [];
  let i = 0;
  // git's own options, before its command: where it works
  for (; i < words.length && words[i].startsWith('-'); i++) {
    const [, name, value] = /^(--?[A-Za-z][\w-]*)(?:=(.*))?$/s.exec(words[i]) ?? [];
    if (words[i] === '--version') break;
    if (name === '-C') at = asSystem(inFull(words[++i] ?? '.', at));
    else if (name === '--git-dir' || name === '--work-tree') places.push(value ?? words[++i] ?? '.');
    else if (name === '-c' || name === '--namespace' || name === '--config-env') { if (value === undefined) i++; }
  }
  const cmd = words[i] ?? '';
  const rest = words.slice(i + 1);
  const args = rest.filter((a) => !a.startsWith('-'));
  const has = (re: RegExp): boolean => rest.some((a) => re.test(a));
  const into = rest.flatMap((a, n) => (/^(-o|--output|--output-directory)$/.test(a) ? [rest[n + 1] ?? ''] : /^--output(-directory)?=/.test(a) ? [a.slice(a.indexOf('=') + 1)] : []));
  if (into.some((f) => outside(f, roots, at))) return 'writes a file outside the work folder';
  if (cmd === 'push' || (cmd === 'remote' && /^(add|set-url|remove|rm|rename|set-head|set-branches|prune|update)$/.test(args[0] ?? ''))) return 'pushes or changes where the repository goes';
  const looks = GIT_LOOKS.test(cmd) || !cmd
    || (cmd === 'branch' && (!args.length || has(/^(-l|--list|--show-current|--contains|--merged|--no-merged|--points-at)$/)) && !has(/^(-[dDmMcCfu]|--(delete|move|copy|force|unset-upstream|edit-description|set-upstream-to.*))$/))
    || (cmd === 'worktree' && args[0] === 'list') || (cmd === 'stash' && /^(list|show)$/.test(args[0] ?? ''))
    || (cmd === 'remote' && (!args.length || /^(show|get-url)$/.test(args[0])))
    || (cmd === 'tag' && (!args.length || has(/^(-l|--list|--contains|--merged|--points-at)$/)) && !has(/^(-[dfasm]|--(delete|force|annotate|sign))$/))
    || (cmd === 'reflog' && !/^(expire|delete)$/.test(args[0] ?? ''))
    || (cmd === 'config' && !has(/^(-e|--(add|unset|unset-all|replace-all|rename-section|remove-section|edit))$/) && (/^(get|list)$/.test(args[0] ?? '') || has(/^(-l|--(list|get|get-all|get-regexp|get-urlmatch))$/) || (args.length < 2 && !/^(set|unset|edit|rename-section|remove-section)$/.test(args[0] ?? ''))));
  if (looks) return undefined;
  if ([at, ...places.map((p) => placeOf(p, at))].some((p) => outside(p, roots, roots[0])) || places.some((p) => /[$`]/.test(p.replace(/^\$(PWD|\{PWD\}|\(pwd\))/, '')))) return 'changes a repository or files outside the work folder';
  if (cmd === 'config') return 'changes the settings of git, which are the person\'s too (who commits is named in the command itself: git -c user.name=… -c user.email=… commit)';
  if (cmd === 'worktree') return 'changes the work trees, which are not only this work\'s';
  if (cmd === 'stash') return 'uses the stash, which is not only this work\'s (a commit on this branch keeps changes too)';
  if (cmd === 'branch' && has(/^(-[dDmMfC]\w*|--(delete|move|force))$/)) return 'deletes or moves a branch, which is not only this work\'s';
  if ((cmd === 'checkout' && has(/^-B/)) || (cmd === 'switch' && has(/^(-C|--force-create)/))) return 'moves a branch, which is not only this work\'s';
  if (cmd === 'tag' && has(/^(-[df]|--(delete|force))$/)) return 'deletes or moves a tag, which is not only this work\'s';
  if (/^(fetch|pull)$/.test(cmd) && args.some((a) => /^\+?[^:/\\]*(\/[^:]*)?:(?!\/\/)./.test(a) && !/^[a-zA-Z]:[\\/]/.test(a))) return 'moves a branch, which is not only this work\'s';
  if (/^(update-ref|symbolic-ref|gc|prune|reflog|filter-branch|filter-repo|replace)$/.test(cmd)) return 'changes the repository itself, which is not only this work\'s';
  if (/^(init|clone)$/.test(cmd) && args.length && outside(args[args.length - 1], roots, at) && (cmd === 'init' || args.length > 1)) return `git ${cmd} into a place outside the work folder`;
  return undefined;
}

/**
 * Why the command may not run unattended, or undefined when it may. `root`: the work folder (and other folders that belong
 * to it: what a link in it leads to); `cwd`: the folder it runs in (default: the work folder) – a `cd` in it is followed.
 */
export function unattendedCommandRisk(command: string, root: string | string[], cwd?: string): string | undefined {
  const roots = [root].flat();
  const win = /^[a-zA-Z]:/.test(roots[0]);
  const left: string[] = [];
  let at = slash(cwd ?? roots[0]);
  const vars = new Map<string, string>();
  const lists = new Map<string, string[]>();
  const spelled = (x: string): string => spelledOut(x, vars, win);
  /** why one command of it may not run */
  const judge = (part: Part): string | undefined => {
    // a redirection that writes a file outside: `echo x > C:\Windows\x`, `> ~/.bashrc`
    if (part.into.some((f) => outside(spelled(f), roots, at))) return 'writes a file outside the work folder';
    // (`"${LIST[@]}"`: the words of a list it made before)
    const { words, dir, lines } = started(part.words.flatMap((x) => lists.get(/^\$\{(\w+)\[[@*]\]\}$/.exec(x)?.[1] ?? '') ?? [x]), win);
    // the folder this one runs in
    const here = dir === undefined ? at : asSystem(inFull(spelled(dir), at));
    /** the risk of a command line that a command makes or is given */
    const made = (line: string): string | undefined => {
      const all = spelled(line);
      return all.trim() && all !== command ? unattendedCommandRisk(all, roots, here) : undefined;
    };
    const given = lines.map(made).find(Boolean);
    if (given) return given;
    if (!words.length) {
      for (const x of part.words) {
        const [, name, value] = /^(\w+)\+?=(.*)$/s.exec(x) ?? [];
        if (name) vars.set(name, spelled(value));
        if (name && /^\(.*\)$/s.test(value)) lists.set(name, partsOf(value.slice(1, -1), win).flatMap((p) => p.words));
      }
      return undefined;
    }
    // a command whose name the shell puts in: `$(echo rm) -rf ~`, X=rm; $X -rf ~
    if (/^(\$|`)/.test(words[0]) && spelled(words[0]) !== words[0]) return made(words.join(' '));
    const w = words.map(spelled);
    // (of what a loop goes through, the one that reaches outside)
    if (w[0] === 'for' && w[2] === 'in' && w.length > 3) vars.set(w[1], w.slice(3).find((x) => outside(x, roots, at)) ?? w[3]);
    const verb = programOf(w[0]);
    // a script of the project (./format, bin/format) is not the system's command of that name; a package is (@scope/name)
    const own = /[\\/]/.test(w[0]) && !w[0].startsWith('@') && (!/^(([a-zA-Z]:)?[\\/]|~|\$|%)/.test(w[0]) || !outside(w[0], roots, here));
    const line = [verb, ...w.slice(1)].join(' ');
    if (!own) for (const [re, why] of NEVER) if (re.test(line)) return why;
    if ((!own || /[\\/]\.bin[\\/]/.test(w[0])) && AGENT.test(line)) return 'starts another agent, which asks nobody';
    if (/^git$/i.test(verb)) {
      const other = part.words.find((x) => /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE)=/.test(x) && outside(x.slice(x.indexOf('=') + 1), roots, here));
      return other ? 'changes a repository or files outside the work folder' : gitRisk(w.slice(1), roots, here);
    }
    // the places it names: no options ("-r", and "/s" of a Windows command)
    const args = w.slice(1).filter((a) => !/^-/.test(a) && !(WIN_VERB.test(verb) && /^\/[A-Za-z?]{1,4}(:\S*)?$/.test(a)));
    if (/^(cd|chdir|pushd|set-location|sl)$/i.test(verb)) {
      const to = args.find((a) => !/^\/d$/i.test(a));
      if (to) at = placeOf(to, at);
      // alone: home (Windows only says where it is); `cd -` goes back
      else if (w[1] === '-') at = slash(cwd ?? roots[0]);
      else if (!win && verb === 'cd') at = '~';
      return undefined;
    }
    if (ANY_ARG.test(verb) && args.some((a) => outside(a, roots, here))) return `${verb} on something outside the work folder`;
    if (LAST_ARG.test(verb) && args.length > 1 && outside(args[args.length - 1], roots, here)) return `${verb} into a place outside the work folder`;
    if (/^robocopy$/i.test(verb) && args.length > 1 && outside(args[1], roots, here)) return 'robocopy into a place outside the work folder';
    // a build, a script or the like in a folder outside: it changes that folder
    if (outside('.', roots, here) && !SHELL.test(verb) && !LOOKS.test(line)) return 'runs in a folder outside the work folder';
    // a command run for each file that is found, or for each line it reads
    if (/^(find|xargs)$/.test(verb)) {
      const exec = verb === 'find' ? w.findIndex((a) => /^-(exec|ok)(dir)?$/.test(a)) : w.findIndex((a, i) => i > 0 && !a.startsWith('-') && !/^-[nIPdLsaE]$/.test(w[i - 1])) - 1;
      const run = exec < 0 ? '' : w.slice(exec + 1).join(' ');
      const places = verb === 'find' ? args : (part.from?.words ?? []).slice(1).map(spelled);
      if ((run ? !LOOKS.test(run) : w.includes('-delete')) && places.some((a) => !a.startsWith('-') && outside(a, roots, here))) return `${verb} changes files outside the work folder`;
      const why = made(run);
      if (why) return why;
    }
    // a command line given to another shell
    if (/^(source|\.)$/.test(w[0]) && !args.length) return made(textOf(part.from));
    if (SHELL.test(verb)) {
      const flag = w.findIndex((a, i) => i > 0 && /^(-\w*c|-command|\/[ck])$/i.test(a));
      // … or one it reads: a text, what another command writes into it (one that runs a file reads none)
      const reads = part.doc || (args.length && !w.includes('-s') ? '' : textOf(part.from));
      return made(flag > 0 && w[flag + 1] !== '-' ? w.slice(flag + 1).join(' ') : /^(powershell|pwsh|eval)$/i.test(verb) && args.length && flag < 0 ? args.join(' ') : reads);
    }
    return undefined;
  };
  // each command of a chain on its own: `make && rm -rf ~/x`
  for (const part of partsOf(command, win)) {
    if (part.group === '(') left.push(at);
    if (part.group === ')') at = left.pop() ?? at;
    const why = part.inner.map((c) => unattendedCommandRisk(c, roots, at)).find(Boolean) ?? judge(part);
    if (why) return why;
  }
  return undefined;
}
