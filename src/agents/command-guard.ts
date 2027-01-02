/**
 * Commands of a run nobody watches (the Jira work): the issue's text comes from the issue tracker, and
 * anyone who can write an issue could ask the agent to run something harmful. The agent may build, test
 * and change files in its work tree; a command that deletes or overwrites things outside it, changes the
 * computer itself or reaches other machines is refused without asking anyone. A guard against the obvious
 * cases, not a sandbox: the network fence and the work tree stay the real limits.
 */
import { posix } from 'node:path';
import { copiedInto, editsInPlace, filesNamed, filesWritten, givenTo, onlyLooks, placesOf, plainWords, programOf, runByFind, runByXargs } from './command-words.js';
import { asSystem, leadsTo, realPlace } from './places.js';

/** verbs that delete, change or take away what any of their arguments name (mv: its source is gone too) */
const ANY_ARG = /^(rm|rmdir|del|erase|rd|unlink|shred|rimraf|remove-item|ri|mv|move|move-item|mi|set-content|out-file|add-content|clear-content|clc|truncate|chmod|chown|icacls|takeown|attrib|tee|tee-object|rename-item|rni|ren|mkdir|md|touch|new-item|ni)$/i;
/** verbs that write to their last argument (reading from elsewhere is fine) */
const LAST_ARG = /^(cp|copy|copy-item|cpi|xcopy|ln|install)$/i;
/** Windows commands whose options start with "/" */
const WIN_VERB = /^(del|erase|rd|rmdir|copy|xcopy|robocopy|move|attrib|icacls|takeown|mklink)$/i;
/** … also a few of them written together, and the long ones (a bash on Windows writes "//s": it takes "/s" for a folder) */
const WIN_OPTION = /^\/?((\/[a-z])+|\/(grant|deny|remove|reset|setowner|inheritance|exclude|findsid|verify|restore|save)(:\S*)?)$/i;
/** PowerShell's commands that write a text into a file: it stands in the line beside the file */
const WRITES_TEXT = /^((set|add)-content|new-item|ni|out-file)$/i;
/** … those that give another one files and folders, and those that change or delete what they are given so */
const GIVES = /^(get-childitem|gci|ls|dir|get-item|gi)$/i;
const TAKES_GIVEN = /^(remove-item|ri|rm|rmdir|rd|del|erase|move-item|mi|mv|move|rename-item|rni|ren|set-content|clear-content|clc)$/i;
/** commands that change the computer itself or reach other machines – whatever their arguments (judged from their own name on) */
const NEVER: Array<[RegExp, string]> = [
  [/^(shutdown|reboot|halt|poweroff|init\s+0|stop-computer|restart-computer)\b/i, 'shuts the computer down'],
  [/^(format|diskpart|mkfs(\.\w+)?|fdisk|parted|bcdedit|vssadmin)(\s|$)/i, 'changes the disks'],
  [/^reg\s+(add|delete|import|load|unload)\b/i, 'changes the Windows registry'],
  [/^(set-itemproperty|new-itemproperty|remove-itemproperty)\s+.*\b(hklm|hkcu|registry::)/i, 'changes the Windows registry'],
  [/^(remove-item|ri|rm|rmdir|rd|del|erase|new-item|ni|(clear|copy|move|rename|set)-item(property)?)\s(.*\s)?(hk(lm|cu|cr|u|cc):|registry::)/i, 'changes the Windows registry'],
  [/^(net\s+(user|localgroup)|useradd|userdel|usermod|passwd|sc\s+(create|delete|config)|schtasks|crontab)\b/i, 'changes users, services or scheduled tasks'],
  [/^(ssh|scp|sftp|rsync|ftp|telnet|nc|ncat|netcat)(\s|$)/i, 'reaches another machine'],
  [/^(curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm)(\s|$)/i, 'reaches the network'],
  [/^dd\s.*\bof=/i, 'writes raw data over a file or disk'],
];
/** another coding agent: started by a command it has nobody's rules, and can be told to do everything without asking */
const AGENT = /^(claude|claude-code|codex|gemini|gemini-cli|opencode|opencode-ai|qwen|qwen-code)(@\S+)?(?!\s+(-v|--version|-h|--help)$)(\s|$)/i;
/** words of the shell before a command, and what is set for it */
const BEFORE = /^([{}!]|then|do|else|elif|if|while|until|\w+(\[\w+\])?\+?=.*)$/is;
/** … and PowerShell's own, where a `}` ends no command by itself (`try { … } catch { … }`) */
const BEFORE_WIN = /^(try|catch|finally|begin|process|end)$/i;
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
/** commands that run the command line they are given, as the shells of Windows read one, as a Unix shell does, and as the line they stand in */
const WIN_SHELL = /^(powershell|pwsh|cmd|invoke-expression|iex)$/i;
const UNIX_SHELL = /^(ba|z|da)?sh$/i;
const SHELL = new RegExp(`${WIN_SHELL.source}|${UNIX_SHELL.source}|^eval$`, 'i');
/** the bit bucket and the command's own output */
const NO_FILE = /^(nul|\$null|\/dev\/(null|stdout|stderr|tty))$/i;

/** one command of a line; `(` and `)` around commands come as parts of their own */
interface Part { group?: '(' | ')'; words: string[]; /** files it is redirected into */ into: string[]; /** command lines run for it: `$(…)`, `<(…)`, backticks */ inner: string[]; /** the text given to it with << or <<< */ doc: string; /** what it reads: the command piped into it, or the one in its `<(…)` */ from?: Part; /** the commands of a `{ … }` or `( … )` that ends here */ of?: Part[]; /** PowerShell: what the block it stands in goes through, one by one (`… | ForEach-Object { … }`); `opens`: the block begins in it */ each?: Part; opens?: boolean; /** it stands behind a & */ called?: boolean; /** the function that begins with it */ makes?: string }

/** a text given with <<: the line that ends it, and whether that one may stand behind tabs (`<<-`) */
interface Doc { end: string; tabs: boolean }
/** the text from i on as far as the line that ends it: the text alone, and its length with that line */
function docAt(s: string, i: number, d: Doc): { text: string; length: number } {
  const lines = s.slice(i).split('\n');
  const exact = lines.findIndex((l) => (d.tabs ? l.replace(/^\t+/, '') : l).replace(/\r$/, '') === d.end);
  const n = exact < 0 ? lines.findIndex((l) => l.trim() === d.end) : exact;
  // (in a `$( … )` bash takes `EOF)` for that line, too)
  const last = n < 0 ? lines.findIndex((l) => l.startsWith(d.end) && /^[)`]/.test(l.slice(d.end.length))) : -1;
  if (last >= 0) return { text: lines.slice(0, last).join('\n'), length: [...lines.slice(0, last), d.end].join('\n').length };
  const text = (n < 0 ? lines : lines.slice(0, n)).join('\n');
  return { text, length: n < 0 ? text.length : lines.slice(0, n + 1).join('\n').length + 1 };
}

/** where a text in backticks that starts at i ends, for a bash: a \` in it is a part of it (or -1) */
function tick(s: string, i: number): number {
  for (; i < s.length; i++) if (s[i] === '\\') i++; else if (s[i] === '`') return i;
  return -1;
}
/** … the commands that stand in it; `inText`: it stands in a "…" itself */
const ticked = (s: string, inText = false): string => s.replace(inText ? /\\([`$\\"])/g : /\\([`$\\])/g, '$1');

/** where the text in quotes that begins at i ends, as a bash reads it: '…', $'…' (with \' in it) and "…" (with $( … ) in it); or -1 */
function quoted(s: string, i: number): number {
  if (s[i] === "'" && s[i - 1] !== '$') return s.indexOf("'", i + 1);
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === '\\') j++;
    else if (s[j] === s[i]) return j;
    else if (s[i] === '"' && s.startsWith('$(', j)) {
      // (what does not end in it does not end at all: looked for again behind it, thirty of them took minutes)
      j = closing(s, j + 2, false);
      if (j < 0) return -1;
    } else if (s[i] === '"' && s[j] === '`') j = Math.max(j, tick(s, j + 1));
  }
  return -1;
}

/** where the `$(` whose text starts at i ends (the place of its `)`), or -1; the same of a `@{`. `win`: for PowerShell, in which \ is a sign as any other */
function closing(s: string, i: number, win: boolean, [open, close] = '()'): number {
  const docs: Doc[] = [];
  /** the `case … esac` that are open, each with the depth it stands in: a `)` there ends a pattern */
  const cases: number[] = [];
  for (let depth = 1, start = i; i < s.length; i++) {
    const begins = !win && (i === start || /[\s;&|(]/.test(s[i - 1]));
    const doc = s[i] === '<' ? /^<<(-?)[ \t]*(['"]?)([\w.-]+)\2/.exec(s.slice(i, i + 200)) : null;
    // (`<<EOF`: what comes behind this line is a text, and an apostrophe in it no quote)
    if (doc) { docs.push({ end: doc[3], tabs: !!doc[1] }); i += doc[0].length - 1; }
    else if (s[i] === '\n' && docs.length) for (const d of docs.splice(0)) i += docAt(s, i + 1, d).length;
    else if (!win && s[i] === '\\') i++;
    else if (begins && s[i] === '#') { const e = s.indexOf('\n', i); i = (e < 0 ? s.length : e) - 1; }
    else if (!win && s[i] === '`') { const e = tick(s, i + 1); if (e > 0) i = e; }
    else if (s[i] === "'" || s[i] === '"') {
      const e = win ? s.indexOf(s[i], i + 1) : quoted(s, i);
      if (e < 0 && !win) return -1;
      if (e > 0) i = e;
    }
    else if (begins && s[i] === 'c' && /^case\s[^;|&\n]*\sin\s/.test(s.slice(i, i + 200))) cases.push(depth);
    else if (begins && s[i] === 'e' && /^esac(?!\w)/.test(s.slice(i, i + 5))) cases.pop();
    else if (s[i] === open) depth++;
    else if (s[i] === close && cases.at(-1) !== depth && !--depth) return i;
  }
  return -1;
}

/** the command lines that stand in a text as `$( … )` or in backticks */
function ranIn(text: string): string[] {
  const ran: string[] = [];
  for (let i = 0; i < text.length; i++) {
    const e = text.startsWith('$(', i) ? closing(text, i + 2, false) : text[i] === '`' ? tick(text, i + 1) : -1;
    if (text[i] === '\\') i++;
    else if (e > 0) { ran.push(text[i] === '`' ? ticked(text.slice(i + 1, e)) : text.slice(i + 2, e)); i = e; }
  }
  return ran;
}

/** words of the shell that end a group of commands, and the one it began with */
const BEGUN = new Map([['}', '{'], ['done', 'do'], ['fi', 'if']]);
/** the `{` in these words that are not ended in them (below 0: a `}` too many) */
const openIn = (words: string[]): number => words.reduce((n, w) => n + w.split('{').length - w.split('}').length, 0);
/** words of PowerShell and cmd.exe behind which a `(` is a part of the command line, and no value for a command */
const CONTROL = /^(if|elseif|while|until|for|foreach|switch|catch|param|in|do|else|then|case|select|time|coproc|function|return|throw|exist|not|=)$/i;
const takesValue = (words: string[]): boolean => {
  const own = words.slice(words.findLastIndex((x) => x.endsWith('{')) + 1);
  if (own.length === 2 && /^(\+?=|in)$/i.test(own[1])) return /^\$\w+$/.test(own[0]);
  return own.some((x) => /^[a-z][\w.-]*$/i.test(x)) && !own.some((x) => CONTROL.test(x));
};

/** `{a,../b}` of a bash, not in quotes: a word for each of them */
const BRACES = /^\{[^\s{}'"`$\\;|&()<>]*,[^\s{}'"`$\\;|&()<>]*\}/;
/** … in a word of which these signs say where they stand */
const spread = (word: string): string[] => {
  let all = [''];
  for (const [i, x] of word.split(/[\x01\x02]/).entries()) all = i % 2 ? x.split(',').flatMap((y) => all.map((a) => a + y)) : all.map((a) => a + x);
  return all;
};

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
  const docs: Array<Doc & { part: Part; /** what stands in it as `$( … )` is run */ runs: boolean }> = [];
  let doc = { tabs: false, runs: false };
  /** the `case … esac` it is in, and whether what comes are patterns (`a|b)`) – no commands */
  const cases: Array<'patterns' | 'commands'> = [];
  /** the blocks of PowerShell that are open, each with what it goes through */
  const blocks: Array<Part | undefined> = [];
  /** the name of a function of which the first command comes now */
  let makes: string | undefined;
  const push = (): void => {
    const open = win ? openIn(part.words) : 0;
    const opens = win && part.words.some((w) => openIn([w]) > 0);
    const each = opens ? part.from ?? blocks.at(-1) : blocks.at(-1);
    if (each) Object.assign(part, { each, opens });
    for (let n = 0; n < open; n++) blocks.push(each);
    if (open < 0) blocks.splice(open);
    parts.push(makes ? Object.assign(part, { makes }) : part);
    makes = undefined;
    part = fresh();
  };
  const endWord = (): void => {
    if (word === undefined) return;
    if (next === 'into') part.into.push(word);
    else if (next === 'doc') docs.push({ end: word, part, ...doc });
    else if (next === 'text') part.doc = word;
    else if (next !== 'from') {
      // (PowerShell: behind the `}` of a block comes the next command, without a sign between them: `try { a } catch { b }`)
      if (win && part.words.length > 1 && part.words.at(-1) === '}' && !word.startsWith('-')) push();
      part.words.push(...spread(word));
    }
    word = next = undefined;
    // (`function f { case …`: it is the command of that function)
    const named = part.words[0] === 'function' ? 2 : 0;
    const said = part.words.slice(Math.max(0, part.words.findIndex((x, n) => n >= named && !BEFORE.test(x))));
    if (cases.length && said[0] === 'esac') cases.pop();
    else if (said.length === 3 && said[0] === 'case' && said[2] === 'in') {
      cases.push('patterns');
      if (named) makes = part.words[1];
      part.words = [];
    }
  };
  const endPart = (): void => {
    endWord();
    next = undefined;
    if (part.words.length || part.into.length || part.inner.length) push();
    else part = fresh();
  };
  /** a command run in place at i (`$(…)`, backticks): taken as it stands; returns where it ends, or -1 */
  const inPlace = (i: number, inText = false): number => {
    const from = cmd.startsWith('$(', i) ? i + 2 : !win && cmd[i] === '`' ? i + 1 : -1;
    if (from < 0) return -1;
    const e = cmd[i] === '`' ? tick(cmd, from) : closing(cmd, from, win);
    if (e < 0) return -1;
    part.inner.push(cmd[i] === '`' ? ticked(cmd.slice(from, e), inText) : cmd.slice(from, e));
    word = (word ?? '') + cmd.slice(i, e + 1);
    return e;
  };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    const ran = inPlace(i);
    if (ran >= 0) { i = ran; continue; }
    // PowerShell's text over lines: @' … '@
    const text = win && c === '@' && word === undefined ? /^@(['"])[ \t]*\r?\n([\s\S]*?)\r?\n\1@/.exec(cmd.slice(i)) : null;
    if (text) {
      const [whole, quote, said] = text;
      for (let n = quote === '"' ? said.indexOf('$(') : -1; n >= 0; n = said.indexOf('$(', n + 2)) if (closing(said, n + 2, win) > 0) part.inner.push(said.slice(n + 2, closing(said, n + 2, win)));
      // (at the start of a command it is what that one gives, and no name of a program)
      if (part.words.length || next) word = said; else [word, part.doc] = ['@', said];
      i += whole.length - 1;
      continue;
    }
    // (a name with brackets in it: ${env:ProgramFiles(x86)})
    const named = win && c === '$' ? /^\$\{env:[^}]*\}/i.exec(cmd.slice(i))?.[0] : undefined;
    if (named) { word = (word ?? '') + named; i += named.length - 1; continue; }
    // a table of PowerShell's, @{ Path = "out"; Force = $true }: one value, and no commands
    if (win && c === '@' && cmd[i + 1] === '{' && word === undefined && closing(cmd, i + 2, win, '{}') > 0) {
      const e = closing(cmd, i + 2, win, '{}');
      part.inner.push(...partsOf(cmd.slice(i + 2, e), win).flatMap((p) => p.inner));
      word = cmd.slice(i, e + 1);
      i = e;
    } else if (!win && c === '$' && /['"]/.test(cmd[i + 1] ?? '') && quoted(cmd, i + 1) > 0) {
      // ($'…' and $"…" are texts in quotes, too: in the first one \' is no end of it)
      if (cmd[i + 1] === '"') continue;
      const e = quoted(cmd, i + 1);
      word = (word ?? '') + cmd.slice(i + 2, e).replace(/\\(.)/gs, (_, x: string) => ({ n: '\n', t: '\t' })[x] ?? x);
      i = e;
    } else if (c === "'" && cmd.indexOf("'", i + 1) > 0) {
      const e = cmd.indexOf("'", i + 1);
      word = (word ?? '') + cmd.slice(i + 1, e);
      i = e;
    } else if (c === '"' && cmd.indexOf('"', i + 1) > 0) {
      word ??= '';
      let quoted = false;
      for (i++; i < cmd.length && cmd[i] !== '"'; i++) {
        const sub = inPlace(i, true);
        if (sub >= 0) { i = sub; continue; }
        // \" is a quote in the text – but the end of a Windows folder ("C:\dir\"), as long as no other one stood in it
        if (cmd[i] === '\\' && /["\\$`]/.test(cmd[i + 1] ?? '') && !(win && (cmd[i + 1] !== '"' || (!quoted && /^([\s;,)}\]|&>]|$)/.test(cmd.slice(i + 2)))))) { i++; quoted = true; }
        word += cmd[i];
      }
    } else if ((c === '\\' || (win && (c === '`' || c === '^'))) && /^\r?\n/.test(cmd.slice(i + 1))) {
      endWord();
      i = cmd.indexOf('\n', i);
    } else if (c === '\\' && !win && i + 1 < cmd.length) word = (word ?? '') + cmd[++i];
    // (the signs of a find in a bash on Windows: \; \( \) \!)
    else if (c === '\\' && word === undefined && /^[;()!](\s|$)/.test(cmd.slice(i + 1)) && part.words.some((x) => programOf(x) === 'find')) word = cmd[++i];
    else if (c === '\n') {
      endWord();
      // (a line that ends with a | goes on in the next one)
      if (!part.from || part.words.length || part.into.length || part.inner.length) endPart();
      for (const d of docs.splice(0)) {
        const { text, length } = docAt(cmd, i + 1, d);
        d.part.doc = text;
        if (d.runs) d.part.inner.push(...ranIn(text));
        i += length;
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
    } else if (c === '<' && cmd[i + 1] === '(' && closing(cmd, i + 2, win) > 0) {
      endWord();
      const e = closing(cmd, i + 2, win);
      part.inner.push(cmd.slice(i + 2, e));
      part.from = partsOf(cmd.slice(i + 2, e), win).at(-1);
      i = e;
    } else if (c === '<') {
      endWord();
      const op = /^<(<<|<-?)?/.exec(cmd.slice(i))![0];
      i += op.length - 1;
      next = op === '<<<' ? 'text' : op === '<' ? 'from' : 'doc';
      doc = { tabs: op === '<<-', runs: !/^[ \t]*['"\\]/.test(cmd.slice(i + 1)) };
    } else if (cases.at(-1) === 'patterns' && word !== 'esac' && /[()|]/.test(c)) {
      endWord();
      part.words = [];
      if (c === ')') cases[cases.length - 1] = 'commands';
    } else if (c === ';' && /^;;?&?/.exec(cmd.slice(i))![0].length > 1 && cases.length) {
      endPart();
      if (cases.length) cases[cases.length - 1] = 'patterns';
      i += /^;;?&?/.exec(cmd.slice(i))![0].length - 1;
    } else if (c === '(' && word !== undefined && /^\w+\+?=$/.test(word) && closing(cmd, i + 1, win) > 0) {
      // a list: NAME=(a b)
      const e = closing(cmd, i + 1, win);
      part.inner.push(...partsOf(cmd.slice(i + 1, e), win).flatMap((p) => p.inner));
      word += cmd.slice(i, e + 1);
      i = e;
    } else if (c === '(' && /^\(\s*\)\s*[{(]/.test(cmd.slice(i))) {
      // a function: NAME() { …
      endWord();
      const name = part.words.pop();
      i = cmd.indexOf(')', i);
      endPart();
      makes = name;
    } else if (win && c === '(' && closing(cmd, i + 1, win) > 0 && (word === '@' || (word === undefined && takesValue(part.words)))) {
      // PowerShell: a value for a command, `Copy-Item (Join-Path $a b) c` – the same as $( … ); or a list: @("a", "b")
      const e = closing(cmd, i + 1, win);
      const list = /^\s*['"\d]/.test(cmd.slice(i + 1, e)) ? partsOf(cmd.slice(i + 1, e), win) : [];
      const alone = word === '@' && !part.words.length;
      word = list.length === 1 ? undefined : `$${cmd.slice(i, e + 1)}`;
      if (word) part.inner.push(cmd.slice(i + 1, e));
      else if (alone) Object.assign(part, { words: ['@'], doc: list[0].words.map((w) => w.replace(/,$/, '')).join('\n'), inner: list[0].inner });
      else { part.words.push(...list[0].words); part.inner.push(...list[0].inner); }
      i = e;
    } else if (c === '(' || c === ')') {
      endPart();
      const open = c === ')' ? parts.findLastIndex((p) => p.group === '(' ) : -1;
      parts.push({ ...fresh(), group: c, ...(open < 0 ? {} : { of: parts.slice(open + 1) }), ...(makes ? { makes } : {}) });
      makes = undefined;
      // (PowerShell: one thing of what it gives, `(Get-ChildItem x).FullName | …`)
      if (win && c === ')') i += /^(\.\w+)+(?=[\s|;)}]|$)/.exec(cmd.slice(i + 1))?.[0].length ?? 0;
    } else if (c === '{' && !win && !next && (word?.split('\x01').length ?? 0) < 3 && BRACES.test(cmd.slice(i, i + 200))) {
      const [all] = BRACES.exec(cmd.slice(i, i + 200))!;
      word = `${word ?? ''}\x01${all.slice(1, -1)}\x02`;
      i += all.length - 1;
    } else if (c === ';' || c === '|' || c === '&') {
      endPart();
      if (c === '|' && cmd[i + 1] !== '|' && cmd[i - 1] !== '|') {
        const last = parts.at(-1);
        const begin = BEGUN.get(last?.words[0] ?? '');
        const open = begin ? parts.findLastIndex((p) => p.words[0] === begin) : -1;
        // (PowerShell: what comes out of a block is made of what it went through)
        part.from = open >= 0 ? { ...fresh(), of: parts.slice(open, -1) } : win && last?.each && openIn(last.words) < 0 ? last.each : last;
        // (`|&` gives it the errors, too)
        if (cmd[i + 1] === '&') i++;
      }
      if (c === '&') part.called = true;
    }
    else word = (word ?? '') + c;
  }
  endPart();
  return parts;
}

/** what a command writes, where the line says it: the words of an echo, the text a cat was given */
function textOf(part: Part | undefined): string {
  // (of a pipe in it only what comes out at its end)
  if (part?.of) return part.of.filter((p) => !part.of!.some((q) => q.from === p || q.from?.of?.includes(p))).map(textOf).filter(Boolean).join('\n');
  if (part && part.words.length > 1 && BEFORE.test(part.words[0])) return textOf({ ...part, words: part.words.slice(1) });
  const verb = part?.words[0] ?? '';
  if (part && verb === '@') return part.doc;
  if (part && /^join-path$/i.test(verb)) return plainWords(part.words).join('/');
  if (part && /^(get-childitem|gci|get-item|gi|resolve-path)$/i.test(verb)) return placesOf(part.words)[0] ?? '';
  if (part && /^(cat|tee|type|get-content)$/i.test(verb)) return part.doc || textOf(part.from);
  // (a path it says in another way: `$(realpath ../x)`, `$(dirname "$PWD")`, `$(cygpath -u "$USERPROFILE")`)
  if (part && /^(realpath|readlink|cygpath|dirname)$/.test(verb)) {
    const at = part.words.slice(1).filter((a) => !a.startsWith('-')).at(-1) ?? '';
    // (the folder of what is found below a place is that one or below it, too)
    if (verb !== 'dirname' || !at || /(\$\(|`|\s)(find|fd|ls|[ef]?grep|rg)\s/.test(at)) return at;
    return /^~|[$`]/.test(at) ? `${at}/..` : posix.dirname(slash(at));
  }
  // (files, as it names them: the ones of a place that looks to be outside first)
  const files = part && !/^(echo|printf)$/.test(verb) ? filesNamed(part.words) : [];
  if (files.length) return files.sort((a, b) => +/^(~|\/|\.\.|\$|[a-zA-Z]:)/.test(b) - +/^(~|\/|\.\.|\$|[a-zA-Z]:)/.test(a)).join(' ');
  if (part?.from && /^(head|tail|sort|uniq|tr|[ef]?grep)$/.test(verb)) return textOf(part.from);
  if (!part || !/^(echo|printf|write-output|write-host)$/i.test(verb)) return '';
  const words = part.words.slice(1).filter((w, i) => i || !/^-[neE]+$/.test(w));
  let said = verb === 'printf' ? '' : words.join(' ');
  // (a printf writes its words by the first, as often as it takes them: "%s\n")
  if (verb === 'printf') for (const rest = words.slice(1), form = words[0] ?? ''; said.length < 10_000;) { const n = rest.length; said += form.replace(/%(%|[-+ 0#]*[\d.]*[a-zA-Z])/g, (_, x: string) => (x === '%' ? x : rest.shift() ?? '')); if (!rest.length || rest.length === n) break; }
  return said.replace(/\\n/g, '\n');
}

/** the value of a variable without what `${X%/*}`, `${X##*.}` or `${X/a/b}` take from it */
function without(value: string, how: string, other: string): string {
  if (value.length > 300 || other.split('*').length > 3) return value;
  const glob = (x: string, long: boolean): string => x.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\?/g, '.').replace(/\*/g, long ? '.*' : '.*?');
  if (how[0] === '/') { const [, from, to] = /^((?:\\.|[^/\\])*)\/?(.*)$/s.exec(other)!; return value.replace(new RegExp(glob(from.replace(/\\(.)/g, '$1'), true), how === '//' ? 'gs' : 's'), () => to); }
  if (how[0] === '#') return value.replace(new RegExp(`^${glob(other, how === '##')}`, 's'), '');
  // (from the end: the shortest one begins at the last place where one can begin)
  const ends = new RegExp(`^${glob(other, true)}$`, 's');
  const at = [...Array(value.length + 1).keys()].filter((i) => ends.test(value.slice(i)));
  return at.length ? value.slice(0, how === '%%' ? at[0] : at.at(-1)) : value;
}

/** a command line as it is once the shell put in what it says itself: a variable it set before, the words of a `$(echo …)` */
function spelledOut(line: string, vars: Map<string, string>, win: boolean, here = ''): string {
  // (also `${X:?}`, `${X%/}`, `${X:0:5}`; and `${X:-y}` is y where nothing set it)
  let out = line.replace(/\$(?:\{(\w+(?:\[[\w@*]+\])?|[@*])(?:(:?[-=?]|:(?=[\d ])|%%?|##?|\/\/?|[\^,])([^{}]*))?\}|(\w+|[@*]))/g, (all, a?: string, how?: string, other?: string, b?: string) => {
    const value = vars.get(a ?? b!) ?? (a === 'PWD' && how ? here : undefined);
    if (value && how && /^[%#/]/.test(how)) return without(value, how, other!);
    if (value && how === ':' && /^\w+$/.test(a!)) { const [from, many = Infinity] = other!.split(':').map(Number); return value.slice(from).slice(0, many); }
    // (`${1:-}` where a function is made: what it will be called with is not known)
    return value || (how && /[-=]$/.test(how) && (other || value === '' || !GIVEN.test(a!)) ? other! : value ?? all);
  });
  for (let i = out.indexOf('$('); i >= 0; i = out.indexOf('$(', i + 1)) {
    const e = closing(out, i + 2, win);
    const said = e < 0 ? '' : textOf(partsOf(out.slice(i + 2, e), win).at(-1));
    if (said) out = out.slice(0, i) + said + out.slice(e + 1);
  }
  return win ? out : out.replace(/`([^`]*)`/g, (all, c: string) => textOf(partsOf(c, win).at(-1)) || all);
}

/** what Windows calls the folders of a person and its own */
const SYSTEM = '(USERPROFILE|HOMEPATH|HOMEDRIVE|APPDATA|LOCALAPPDATA|PROGRAMDATA|ALLUSERSPROFILE|PUBLIC|PROGRAMFILES(\\(x86\\))?|PROGRAMW6432|SYSTEMDRIVE|SYSTEMROOT|WINDIR)';
const HOME = new RegExp(`^(~|\\$\\{?(HOME|USERPROFILE|(LOCAL)?APPDATA|PROGRAMFILES|PROGRAMDATA|SYSTEMROOT|WINDIR)\\b|\\$PROFILE\\b|\\$env:${SYSTEM}(?!\\w)|\\$\\{env:${SYSTEM}\\}|%${SYSTEM}%)`, 'i');
/** … more of them as a bash on Windows writes them (elsewhere these are names of any program's) */
const BASH_SYSTEM = /^\$\{?(HOMEPATH|HOMEDRIVE|PUBLIC|ALLUSERSPROFILE|SYSTEMDRIVE|ProgramW6432)\b/;
const slash = (p: string): string => p.replace(/\\/g, '/');
/** the path of a folder on Windows; one of another computer, too: \\server\share */
const ON_WINDOWS = /^([a-zA-Z]:|[\\/]{2})/;

/** the words a function or a script is called with: $1, $@ */
const GIVEN = /^(\d+|[@*])$/;
/** commands that name files also where they are given something */
const LISTS = /^(find|ls|dir|fd|[efz]?grep|rg|cat)$/;
/** of one command of a pipe what says which files the next one is given: it, or what its xargs runs (a filter says none) */
const lister = (part: Part): Part[] => {
  // (without the `{` or the `do` it stands behind)
  const words = part.words.slice(part.words.findIndex((x) => !BEFORE.test(x)));
  const verb = programOf(words[0] ?? '');
  return !part.from || LISTS.test(verb) ? [{ ...part, words }] : verb === 'xargs' ? [{ ...part, words: runByXargs(words) }] : [];
};
/** the commands of a pipe that say which files the ones behind them are given: its head, and others that name some */
const headsOf = (part: Part | undefined, seen = new Set<Part>()): Part[] => {
  if (!part || seen.has(part)) return [];
  seen.add(part);
  if (part.of) return part.of.flatMap((p) => headsOf(p, seen));
  // (… and, for one in a block that looks into what it is given, where that is from)
  return [...headsOf(part.from, seen), ...lister(part), ...(!part.from && part.each && part.words.some((w) => IT.test(w)) ? headsOf(part.each, seen) : [])];
};
/** PowerShell's word for the one a block is at, as a place: not its name alone (`$_.Name`) */
const IT = /^\$(\(\$)?(_|PSItem)\b(?!\.(base)?name\b)/i;
/** what stands behind a value of PowerShell that is a part of an expression, and no command */
const OPERATOR = /^([-+*/%]|-(f|[ci]?(eq|ne|[gl][te]|like|match|notlike|notmatch|replace|split|contains|in)|join|as|is|isnot|and|or))$/i;
/** "a", "b" of PowerShell: the words of one list */
const isList = (words: string[]): boolean => words.slice(0, -1).every((x) => x.endsWith(','));
/** cmd.exe takes an option and a folder without a blank, too: `rd/s/q x`, `cd..` */
const GLUED = /^(rd|rmdir|del|erase|copy|xcopy|move|md)((?:\/[a-z?]{1,2}(?::\w+)?)+)$|^(cd|chdir)(\.\.?(?:[\\/].*)?|[\\/].*)$/i;

/** an `if` of cmd.exe without its condition (`if not exist x`, `if /i "%a%"=="b"`, `if %n% neq 0`) */
function behindIf(words: string[]): string[] {
  let rest = words.slice(1);
  while (/^(\/i|not)$/i.test(rest[0] ?? '')) rest = rest.slice(1);
  return rest.slice(/^(exist|errorlevel|defined)$/i.test(rest[0] ?? '') ? 2 : /==/.test(rest[0] ?? '') ? 1 : /^(==|equ|neq|lss|leq|gtr|geq)$/i.test(rest[1] ?? '') ? 3 : 0);
}

/** PowerShell's commands that do something with each one they are given, in a block */
const ITEMS = /^(foreach-object|foreach|%|where-object|where|\?)$/i;

/**
 * A command without what only starts it (`sudo -u bob`, `env X=1`, `timeout 600`, `npx -y`): the words it runs, the folder
 * it is given for that, and the command lines it is given. No words: it runs nothing (`command -v name` only asks where that is).
 */
function started(all: string[], win: boolean): { words: string[]; dir?: string; lines: string[] } {
  let words = all;
  let dir: string | undefined;
  const lines: string[] = [];
  for (;;) {
    while (words.length && (BEFORE.test(words[0]) || (win && BEFORE_WIN.test(words[0])))) words = win && /^if$/i.test(words[0]) ? behindIf(words) : words.slice(1);
    const glued = win ? GLUED.exec(words[0] ?? '') : null;
    if (glued) words = [glued[1] ?? glued[3], ...(glued[2] ? glued[2].split(/(?=\/)/) : [glued[4]]), ...words.slice(1)];
    // (PowerShell: what it does with each of them stands in the same command, and a `{` may be written to the word beside it)
    const block = win ? /^(?:(?:foreach-object|foreach|%|where-object|where|\?|try|finally|else|do)\s*)?\{\s*(.*)$/is.exec(ITEMS.test(words[0] ?? '') ? words.slice(0, 2).join(' ') : words[0] ?? '') : null;
    if (block) { words = [block[1], ...words.slice(ITEMS.test(words[0]) ? 2 : 1)].filter(Boolean); continue; }
    if (words[0] === 'function') { words = words.slice(2); continue; }
    const names = [programOf(words[0] ?? ''), `${programOf(words[0] ?? '')} ${words[1] ?? ''}`].map((n) => n.toLowerCase());
    const by = STARTERS.find((x) => names.some((n) => x.name.test(n)));
    if (!by || (names[0] === 'start' && !win)) {
      // (the `}` of a block that ends behind it)
      while (win && words.at(-1) === '}' && openIn(words) < 0) words = words.slice(0, -1);
      return { words, dir, lines };
    }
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

/** the work folder, as git says it */
const TOP = /\$\(git rev-parse --show-toplevel\)|`git rev-parse --show-toplevel`/g;
/** the folder one is in, as a bash says it */
const HERE = /^(\$PWD\b|\$\{PWD\}|\$\(pwd\)|`pwd`)/;

/** the place a word names, from the folder the command runs in; a place of the user's or the system's own starts with ~ */
const placeOf = (word: string, cwd: string): string => posix.normalize(inFull(word, cwd));

/** … with the ".." that stand in it */
function inFull(word: string, cwd: string): string {
  // what a work tree shares with the folder it was made from is that folder's
  if (/--git-common-dir/.test(word)) return '~';
  const win = /^([a-zA-Z]:|\/\/)/.test(cwd);
  const w = slash(word).replace(win ? /^(\$\{?PWD\b\}?(\.Path\b)?|\$\((pwd|Get-Location|gl|\((pwd|Get-Location|gl)\)\.Path)\)(\.Path\b)?|%CD%|`pwd`)/i : HERE, '.');
  if (HOME.test(w) || (win && BASH_SYSTEM.test(w))) return `~/${w}`;
  // (D:x is on that drive, from the folder one is in there)
  const drive = win ? /^([a-zA-Z]:)(?!\/)(.*)$/s.exec(w) : null;
  if (drive) return `${drive[1].toLowerCase() === cwd.slice(0, 2).toLowerCase() ? cwd : drive[1]}/${drive[2]}`;
  if (!/^([a-zA-Z]:)?\//.test(w)) return `${cwd}/${w}`;
  // (a bash on Windows writes C:\work as /c/work)
  return win ? w.replace(/^\/([a-zA-Z])(?=\/|$)/, '$1:') : w;
}

/** a word that names a place outside the work tree (an absolute path elsewhere, the home folder, a parent) */
function outside(word: string, roots: string[], cwd: string): boolean {
  const w = word.replace(/[;,]+$/, '');
  if (!w || NO_FILE.test(w)) return false;
  // compared as text with "/" (a Windows path is judged the same on any computer), case folded
  const text = (p: string): string => posix.normalize(slash(p)).replace(/\/+$/, '').toLowerCase();
  // (a work folder opened through a link has two names; and "link/.." is the folder above the one the link leads to)
  const names = roots.flatMap((root) => [root, realPlace(root) ?? root]).map(text);
  const within = (p: string): boolean => { const t = text(p); return names.some((n) => t === n || t.startsWith(`${n}/`)); };
  const target = inFull(w, cwd);
  if ([target, asSystem(target)].every(within)) return false;
  // … or a third one, by another link. (A link itself lies where it is, not where it leads to: deleted, it is gone from there.)
  const at = (p: string): string => (/(^|\/)\.{0,2}$/.test(target) ? leadsTo(p) : posix.join(slash(leadsTo(posix.dirname(p))), posix.basename(p)));
  return ![target, posix.normalize(target)].map(at).every(within);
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
  // git's own options, before its command: where it works (and a variable nothing set: `git $OPTIONS push`)
  for (; i < words.length && /^(-|\$\{?\w+\}?$)/.test(words[i]); i++) {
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
  const into = rest.flatMap((a, n) => ((a === '-o' ? /^(format-patch|archive)$/.test(cmd) : /^--output(-directory)?$/.test(a)) ? [rest[n + 1] ?? ''] : /^--output(-directory)?=/.test(a) ? [a.slice(a.indexOf('=') + 1)] : []));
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
  if ([`${at}/.`, ...places.map((p) => placeOf(p, at))].some((p) => outside(p, roots, roots[0])) || places.some((p) => /[$`]/.test(p.replace(/^\$(PWD|\{PWD\}|\(pwd\))/, '')))) return 'changes a repository or files outside the work folder';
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
 * to it: what a link in it leads to); `cwd`: the folder it runs in (default: the work folder) – a `cd` in it is followed;
 * `bash`: it runs in a bash, on Windows too (AgentSpec.unixShell).
 */
export function unattendedCommandRisk(command: string, root: string | string[], cwd?: string, bash = false): string | undefined {
  const roots = [root].flat();
  const win = ON_WINDOWS.test(roots[0]);
  try {
    // (\" and ` are other signs for a bash than for the shells of Windows. Which shell an agent takes there hangs on what is
    // installed: a line for a bash is read both ways, and either may refuse it)
    return riskOf(command, roots, cwd, 0, win) ?? (win && bash ? riskOf(command, roots, cwd, 0, false) : undefined);
  } catch (e) {
    // (the stack ends: a pipe of 50,000 commands; or it grows too much)
    if (e instanceof RangeError) return 'is too long to be judged';
    throw e;
  }
}

/** what is known where a command line stands in another one: what is set there, the functions made there (and the ones that run now), and how much came on top of the line: for the calls of such, and for what is put in */
interface Known { vars: Map<string, string>; lists: Map<string, string[]>; functions: Map<string, Part[]>; running: Set<string>; more: { length: number } }
/** … at most (`X=$X$X` forty times is a text no computer holds) */
const MOST = 5_000_000;

/** where the function ends of which the first command stands at i */
function endOf(parts: Part[], i: number): number {
  let open = 0;
  for (let n = i; n < parts.length; n++) {
    const { group, words } = parts[n];
    if (parts[i].group) open += group === '(' ? 1 : group === ')' ? -1 : 0;
    else {
      // (of `{ case $1 in a) ls` only the command is left)
      if (n === i && !words.includes('{')) open++;
      for (const x of words[0] === 'function' ? words.slice(2) : words) { if (!BEFORE.test(x)) break; open += x === '{' ? 1 : x === '}' ? -1 : 0; }
    }
    if (open <= 0) return n + 1;
  }
  return parts.length;
}

/** `depth`: in how many others it stands (each is read twice, `bash -c "… $(bash -c "…")"`: twenty of them took half a minute); `win`: read as PowerShell and cmd.exe do */
function riskOf(command: string, roots: string[], cwd: string | undefined, depth: number, win: boolean, known?: Partial<Known>): string | undefined {
  if (depth > 10) return 'has too many commands in one another';
  const parts = partsOf(command, win);
  let at = slash(cwd ?? roots[0]);
  const vars = new Map(known?.vars);
  const lists = new Map(known?.lists);
  const functions = new Map(known?.functions);
  const running = known?.running ?? new Set<string>();
  const more = known?.more ?? { length: 0 };
  const grow = (by: number): void => { if ((more.length += Math.max(0, by)) > MOST) throw new RangeError('too long'); };
  /** the variables PowerShell holds a value in: written alone, each only says it */
  const values = new Set<string>();
  const spelled = (x: string): string => {
    const said = spelledOut(x, vars, win, at).replace(TOP, () => roots[0]);
    grow(said.length - x.length);
    return said;
  };
  /** what stands for all of these words: the one that reaches outside, or all of them */
  const oneOf = (words: string[]): string => words.find((x) => outside(x, roots, at)) ?? words.join(' ');
  /** what is set and where it is, to come back to: what a `( … )` changes ends with it (not in PowerShell, where such one is no shell of its own) */
  const kept = (): (() => void) => {
    const [stood, set, held] = [at, new Map(vars), new Map(lists)];
    return () => {
      at = stood;
      if (win) return;
      vars.clear();
      lists.clear();
      for (const [name, value] of set) vars.set(name, value);
      for (const [name, value] of held) lists.set(name, value);
    };
  };
  const left: Array<() => void> = [];
  /** the words behind `set --`, or behind the name of a function: $1, $2 … and "$@" (set twice, the ones that reach outside) */
  const given = (said: string[]): void => {
    // (the folder one is in is the one of now, not of where they are used)
    const each = said.map((x) => x.replace(HERE, () => at));
    each.forEach((x, i) => { if (!outside(vars.get(`${i + 1}`) ?? '', roots, at)) vars.set(`${i + 1}`, x); });
    // (a "$@" nobody knows is none of them: it would stand for itself)
    const words = each.filter((x) => !/^\$\{?[@*]\}?$/.test(x));
    if (lists.get('@')?.some((x) => outside(x, roots, at))) return;
    for (const all of ['@', '*']) { lists.set(all, words); vars.set(all, oneOf(words)); }
  };
  /** the words a word stands for that names a list: `"${LIST[@]}"`, "$@", `"${@:2}"` */
  const listed = (x: string): string[] => {
    const [, name, all, from = name ? '0' : '1', many = 'Infinity'] = /^\$(?:\{(\w+)\[[@*]\]|\{?([@*]))(?::\s*(\d+)(?::(\d+))?)?\}?$/.exec(x) ?? [];
    const list = lists.get(name ?? all ?? '')?.slice(Math.max(0, +from - (name ? 0 : 1))).slice(0, +many) ?? [x];
    grow(100 * (list.length - 1));
    return list;
  };
  /** a variable or a list that is set, or goes on with more */
  const keep = (x: string): void => {
    const [, name, more, value] = /^(\w+(?:\[\w+\])?)(\+?)=(.*)$/s.exec(x) ?? [];
    if (!name) return;
    // (`ROOT=$(pwd)` is the folder it is in now, not where it goes later)
    vars.set(name, (more ? vars.get(name) ?? '' : '') + spelled(value).replace(HERE, () => at));
    if (!/^\(.*\)$/s.test(value)) return;
    const list = [...(more ? lists.get(name) ?? [] : []), ...partsOf(value.slice(1, -1), win).flatMap((p) => p.words.flatMap(listed))];
    lists.set(name, list);
    list.forEach((a, i) => vars.set(`${name}[${i}]`, spelled(a)));
    for (const all of ['@', '*']) vars.set(`${name}[${all}]`, oneOf(list.map(spelled)));
  };
  /** what the variables of a function were before it: so they are again behind its end */
  let locals: Array<[string, string | undefined]> = [];
  /** … these alone, or none that are known; what comes back gives back the ones of before */
  const only = (words?: string[]): (() => void) => {
    const was = [...vars].filter(([name]) => GIVEN.test(name));
    const list = lists.get('@');
    const forget = (): void => { for (const name of [...vars.keys()]) if (GIVEN.test(name)) vars.delete(name); lists.delete('@'); lists.delete('*'); };
    forget();
    if (words) given(words);
    // (one that is not given is empty: "$1/x" is /x then. How many a $X is, or a "$@" nobody knows, is not known)
    if (words?.every((x) => !/^[$`]/.test(x))) for (let n = words.length + 1; n < 10; n++) vars.set(`${n}`, '');
    return () => { forget(); for (const [name, value] of was) vars.set(name, value); if (list) for (const all of ['@', '*']) lists.set(all, list); };
  };
  /** the commands `part` is one of */
  let reading = parts;
  /** the folders a `popd` goes back to */
  const before: string[] = [];
  /** of what a command of PowerShell finds, or of these words, the one that is outside */
  const found = (words: string[], here: string): string | undefined => (GIVES.test(programOf(words[0] ?? '')) ? placesOf(words) : words.flatMap((a) => a.split(','))).find((a) => outside(a, roots, here));
  /** why one command of it may not run; `from`: the folder it is started in, `put`: how often a variable before it was put in */
  const judge = (part: Part, from = at, put = 0): string | undefined => {
    // a redirection that writes a file outside: `echo x > C:\Windows\x`, `> ~/.bashrc`
    if (part.into.some((f) => outside(spelled(f), roots, at))) return 'writes a file outside the work folder';
    // (`"${LIST[@]}"`: the words of a list it made before)
    const { words: all, dir, lines } = started(part.words.flatMap(listed), win);
    // (PowerShell's $x="…" is one word here)
    const set = win ? /^(\$\w+)(\+?=)(.*)$/s.exec(all[0] ?? '') : null;
    const words = set ? [...set.slice(1, 3), ...(set[3] ? [set[3]] : []), ...all.slice(1)] : all;
    // the folder this one runs in
    const here = dir === undefined ? from : asSystem(inFull(spelled(dir), from));
    /** the risk of a command line that a command makes or is given */
    const made = (line: string, as = win): string | undefined => {
      const all = spelled(line);
      return all.trim() && all !== command ? riskOf(all, roots, here, depth + 1, as, { more, running }) : undefined;
    };
    const why = lines.map((line) => made(line)).find(Boolean);
    if (why) return why;
    if (!words.length) {
      part.words.forEach(keep);
      return undefined;
    }
    if (/^(export|local|declare|typeset|readonly)$/.test(words[0])) {
      for (const x of words.slice(1)) {
        const name = /^(\w+)(\+?=|$)/.exec(x)?.[1];
        if (name && words[0] === 'local') locals.push([name, vars.get(name)]);
        keep(x);
      }
      return undefined;
    }
    // (PowerShell's: $x = "…"; what a command gives is not known here, and that command is judged: $null = mkdir …)
    const name = win ? /^\$\{?(\w+)\b/.exec(words[0])?.[1] : undefined;
    if (name && /^(\+?=|in)$/i.test(words[1] ?? '')) {
      const value = words.slice(2).map(spelled);
      const far = GIVES.test(value[0] ?? '') || words[1] !== '=' || (value.length > 1 && isList(value)) ? found(value, here) : undefined;
      values.add(name);
      const joined = /^join-path$/i.test(value[0] ?? '') ? textOf({ ...part, words: value }) : far;
      if (joined) vars.set(name, joined);
      else if (words.length === 3) keep(`${name}${words[1].replace(/in/i, '=')}${words[2]}`);
      else if (words[1] === '=') vars.delete(name);
      const runs = words.length > 3 ? !OPERATOR.test(words[3]) : /^\.[\\/].*\.(cmd|bat|ps1|exe)$/i.test(words[2] ?? '');
      return runs && words[1]!.endsWith('=') ? judge({ ...part, words: words.slice(2), into: [], inner: [] }, here) : undefined;
    }
    // (… and said again it is only a value, for the next one in a pipe, as a text in quotes is: behind a & it would run)
    if (!part.called && !put && ((name && values.has(name)) || (win && /^[^\\/.~%$&]\S*\s/.test(words[0]) && !/^[a-zA-Z]:/.test(words[0])))) { Object.assign(part, { words: ['@'], doc: words.map(spelled).join(' ') }); return undefined; }
    // (`D:` goes to that drive, to the folder one was in there)
    if (win && words.length === 1 && /^[a-zA-Z]:$/.test(words[0])) { at = [at, slash(cwd ?? roots[0])].find((p) => p.toLowerCase().startsWith(words[0].toLowerCase())) ?? `${words[0]}/`; return undefined; }
    // a command whose name the shell puts in: `$(echo rm) -rf ~`, X=rm; $X -rf ~ (what is in it is words, and read once)
    if (put < 3 && /^(\$|`)/.test(words[0])) {
      const said = spelled(words[0]);
      if (said !== words[0]) return judge({ ...part, words: [...said.split(/\s+/).filter(Boolean), ...words.slice(1)], into: [], inner: [] }, here, put + 1);
      // (one that nothing set may be empty, and the command stands behind it: `$SUDO rm -rf ~`)
      const behind = /^(\$\{?\w+\}?|\$\(.*\)|`[^`]*`)$/s.test(said) && /^[\w./~@$]/.test(words[1] ?? '') ? judge({ ...part, words: words.slice(1), into: [], inner: [] }, here, put + 1) : undefined;
      if (behind) return behind;
    }
    // (a word that is empty then is none: `git $E push`)
    const w = words.map(spelled).filter((x, i) => x || !words[i]);
    if (!w.length) return undefined;
    // (of what a loop goes through, the one that reaches outside)
    if (w[0] === 'for' && w[2] === 'in' && w.length > 3) vars.set(w[1], (w.slice(3).find((x) => outside(x, roots, at)) ?? w[3]).replace(HERE, () => at));
    const verb = programOf(w[0]);
    // a function made before: what it does, with the words it is called with (one that calls itself is read once)
    const body = running.has(w[0]) ? undefined : functions.get(w[0]);
    if (body) {
      grow(body.reduce((n, p) => n + 200 + 10 * [...p.words, ...p.inner].join(' ').length, 0));
      const ended = kept();
      const back = only(w.slice(1));
      const outer = locals;
      locals = [];
      running.add(w[0]);
      const why = inTurn(body, true);
      running.delete(w[0]);
      for (const [name, was] of locals.reverse()) { if (was === undefined) vars.delete(name); else vars.set(name, was); }
      locals = outer;
      back();
      // (behind an `exit` nothing comes: what it did before counts for no other command)
      if (body.findLast((p) => p.words.length && p.words[0] !== '}')?.words[0] === 'exit') ended();
      if (why) return why;
    }
    if (verb === 'shift' && lists.has('@')) {
      const words = lists.get('@')!;
      // (by more than there are it does nothing)
      if (+(w[1] ?? 1) <= words.length) only(words.slice(+(w[1] ?? 1)));
      return undefined;
    }
    // (runs where it stands: a cd in it counts for what comes behind it)
    if (verb === 'eval' && !win) {
      const line = spelled(w.slice(1).join(' '));
      grow(5000 + 10 * line.length);
      return inTurn(partsOf(line, win));
    }
    if (verb === 'set' && !win && w.length > 1) { given(w.slice(w.includes('--') ? w.indexOf('--') + 1 : 1).filter((a) => w.includes('--') || !/^[-+]/.test(a))); return undefined; }
    // (`find … | while read f`, and `while read f; do …; done < <(find …)`)
    if (verb === 'read') {
      const end = reading.slice(reading.indexOf(part) + 1).find((p) => p.words[0] === 'done');
      const given = [...headsOf(part.from ?? end?.from).flatMap((p) => filesNamed(p.words.map(spelled))), ...spelled(part.doc || end?.doc || '').split(/\s+/)].find((a) => outside(a, roots, here));
      if (given) for (const x of w.slice(1)) if (/^\w+$/.test(x)) vars.set(x, given);
      return undefined;
    }
    // a script of the project (./format, bin/format) is not the system's command of that name; a package is (@scope/name)
    const own = /[\\/]/.test(w[0]) && !w[0].startsWith('@') && (!/^(([a-zA-Z]:)?[\\/]|~|\$|%)/.test(w[0]) || !outside(w[0], roots, here));
    const line = [verb, ...w.slice(1)].join(' ');
    if (!own) for (const [re, why] of NEVER) if (re.test(line)) return why;
    if ((!own || /[\\/]\.bin[\\/]/.test(w[0])) && AGENT.test(line)) return 'starts another agent, which asks nobody';
    if (/^git$/i.test(verb)) {
      const other = part.words.find((x) => /^GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE)=/.test(x) && outside(x.slice(x.indexOf('=') + 1), roots, here));
      return other ? 'changes a repository or files outside the work folder' : gitRisk(w.slice(1), roots, here);
    }
    // the places it names: no options ("-r", and "/s" of a Windows command), nor the text for a file
    const args = WRITES_TEXT.test(verb) ? filesWritten(w)
      : (win ? plainWords(w) : w.slice(1)).filter((a) => !a.startsWith('-') && !(WIN_VERB.test(verb) && (/^\/{1,2}[A-Za-z?]{1,4}(:\S*)?$/.test(a) || (win && WIN_OPTION.test(a)))));
    if (/^(popd|pop-location)$/i.test(verb)) { at = before.pop() ?? at; return undefined; }
    if (/^(pushd|push-location)$/i.test(verb)) before.push(at);
    if (/^(cd|chdir|pushd|push-location|set-location|sl)$/i.test(verb)) {
      const to = args.find((a) => !/^\/d$/i.test(a));
      const was = at;
      if (to) at = placeOf(to, at);
      // alone: home (Windows only says where it is); `cd -` goes back
      else if (w[1] === '-') at = vars.get('OLDPWD') ?? slash(cwd ?? roots[0]);
      else if (!win && verb === 'cd') at = '~';
      vars.set('OLDPWD', was);
      return undefined;
    }
    // (PowerShell's list: a,b)
    if (ANY_ARG.test(verb) && args.flatMap((a) => (win ? a.split(',') : [a])).some((a) => outside(a, roots, here))) return `${verb} on something outside the work folder`;
    // (PowerShell gives what it finds on to the next one: `Get-ChildItem ../x | Remove-Item`)
    // (… in a block only where it names what it is given: `… | ForEach-Object { Remove-Item $_ }`)
    const gets = part.from && !part.opens ? part.from : args.some((a) => IT.test(a)) ? part.each : undefined;
    if (win && TAKES_GIVEN.test(verb) && !(WRITES_TEXT.test(verb) && args.length && !args.some((a) => IT.test(a))) && headsOf(gets).some((p) => {
      const giver = started(p.words, win).words.map(spelled);
      // (a text it is given is the place, too – but what Set-Content is given goes into the file)
      const places = GIVES.test(programOf(giver[0] ?? '')) ? placesOf(giver) : WRITES_TEXT.test(verb) ? [] : giver[0] === '@' ? p.doc.split('\n') : isList(giver) ? giver.flatMap((x) => x.split(',')) : [];
      return places.some((a) => outside(a, roots, here));
    })) return `${verb} on something outside the work folder`;
    const into = copiedInto(w);
    if (into.length ? into.some((a) => outside(a, roots, here)) : LAST_ARG.test(verb) && args.length > 1 && outside(args[args.length - 1], roots, here)) return `${verb} into a place outside the work folder`;
    if (/^robocopy$/i.test(verb) && args.length > 1 && outside(args[1], roots, here)) return 'robocopy into a place outside the work folder';
    // (the link it makes comes first)
    if (/^mklink$/i.test(verb) && args.length && outside(args[0], roots, here)) return 'mklink in a place outside the work folder';
    if (editsInPlace([verb, ...w.slice(1)]) && placesOf([verb, ...w.slice(1)]).some((a) => outside(a, roots, here))) return `${verb} changes files outside the work folder`;
    // a build, a script or the like in a folder outside: it changes that folder
    if (outside('.', roots, here) && !(SHELL.test(verb) && !/^[\w.]/.test(w[1] ?? '')) && !onlyLooks([verb, ...w.slice(1)])) return 'runs in a folder outside the work folder';
    // a command run for each file that is found, or for each line it reads
    if (/^(find|xargs)$/.test(verb)) {
      const runs = (verb === 'find' ? runByFind(w) : [runByXargs(w)]).filter((run) => run.length);
      const changes = runs.some((run) => !onlyLooks(run)) || (verb === 'find' && w.includes('-delete'));
      const places = verb === 'find' ? placesOf(w) : part.from && !part.from.of ? lister(part.from).flatMap((p) => placesOf(p.words.map(spelled))) : [];
      if (changes && places.some((a) => outside(a, roots, here))) return `${verb} changes files outside the work folder`;
      if (verb === 'find' && w.some((a, i) => /^-(fprint0?|fprintf|fls)$/.test(a) && outside(w[i + 1] ?? '', roots, here))) return 'writes a file outside the work folder';
      const stands = at;
      const each = (run: string[]): string | undefined => judge({ words: run, into: [], inner: [], doc: '' }, here, 3);
      // (a filter between the two: it is what it would be with such a file written into it – a jar found in ~/.m2 may be copied here)
      const far = verb === 'xargs' ? headsOf(part.from).flatMap((p) => filesNamed(p.words.map(spelled))).find((a) => outside(a, roots, here)) : undefined;
      if (far && runs.some((run) => each(givenTo(run, far, w)))) return `${verb} changes files outside the work folder`;
      const why = runs.map(each).find(Boolean);
      if (why) return why;
      // (a cd it runs does not move the shell)
      at = stands;
    }
    // a command line given to another shell
    if (/^(source|\.)$/.test(w[0]) && !args.length) return made(textOf(part.from));
    if (SHELL.test(verb)) {
      const flag = w.findIndex((a, i) => i > 0 && /^(-\w*c|-command|\/\/?[ck])$/i.test(a));
      // … or one it reads: a text, what another command writes into it (one that runs a file reads none)
      const reads = part.doc || (args.length && !w.includes('-s') ? '' : textOf(part.from));
      const line = flag > 0 && w[flag + 1] !== '-' ? w.slice(flag + 1).join(' ') : /^(powershell|pwsh|eval|invoke-expression|iex)$/i.test(verb) && args.length && flag < 0 ? args.join(' ') : reads;
      // (one of Windows from a bash, and the other way round: read as that one reads it)
      return made(line, win || (ON_WINDOWS.test(roots[0]) && WIN_SHELL.test(verb))) ?? (win && UNIX_SHELL.test(verb) ? made(line, false) : undefined);
    }
    return undefined;
  };
  /** each command of a chain on its own: `make && rm -rf ~/x`; `body`: they are those of a function */
  const inTurn = (list: Part[], body = false): string | undefined => {
    const was = reading;
    reading = list;
    for (let i = 0; i < list.length; i++) {
      const part = list[i];
      const name = win || (body && !i) ? undefined : part.makes ?? (part.words[0] === 'function' && part.words.length > 2 ? part.words[1] : undefined);
      if (name) {
        // (what it does where it is made changes nothing yet)
        const made = list.slice(i, endOf(list, i));
        const back = kept();
        only();
        const why = inTurn(made, true);
        if (why) return why;
        back();
        functions.set(name, made);
        i += made.length - 1;
        continue;
      }
      if (part.group === '(') left.push(kept());
      if (part.group === ')') left.pop()?.();
      const why = part.inner.map((c) => riskOf(c, roots, at, depth + 1, win, { vars, lists, functions, running, more })).find(Boolean) ?? judge(part);
      if (why) return why;
    }
    reading = was;
    return undefined;
  };
  return inTurn(parts);
}
