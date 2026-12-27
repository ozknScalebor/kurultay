/**
 * Commands that only look, as they are written on Windows (see read-command.ts). An agent's command goes to PowerShell
 * there, to cmd.exe or to a bash – which one, the line does not say. So it is read as PowerShell does, and refused where
 * another one would run something else: a quote cmd.exe does not know, a word one shell takes for two.
 *
 * Of PowerShell only the cmdlets below, with the options below, written out: what they get is a place in the project, a
 * number, a name or a text. No script block but a plain comparison, no variable, no `$( )`, no `&`, no redirection.
 * Of its short names only those that look in the others, too: `sls`, `gci`, `sort`, `where` … are programs there.
 */

export interface Word {
  text: string;
  /** it begins with a quote: a text for PowerShell, also when it looks like an option */
  quoted: boolean;
  /** only PowerShell reads it as one word: single quotes, wildcards, a list with spaces */
  own: boolean;
  /** … and in single quotes, with a sign in it that parts places for cmd.exe */
  parts?: boolean;
  /** `{ $_.Name -like "*.ts" }` */
  block?: boolean;
}
export interface WindowsPart {
  words: Word[];
  /** it gets what the command before it gives */
  piped: boolean;
}

/** PowerShell takes the typographic quotes for quotes */
const CURLY = /[\u2018-\u201e]/;
const VALUE = String.raw`(?:'[^'"\`&|<>^%]*'|"[^"$\`%^!]*(?<!\\)"|\d+(?:\.\d+)?(?:kb|mb|gb)?|\$(?:true|false|null))`;
const COMPARE = String.raw`-[ci]?(?:eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|notcontains|in|notin)`;
const CONDITION = String.raw`(?:-not\s+|!\s*)?\$_(?:\.\w+)*(?:\s+${COMPARE}\s+${VALUE}(?:\s*,\s*${VALUE})*)?`;
/** what may stand in the braces of Where-Object: properties of what comes in, compared with a number or a text */
const PLAIN_BLOCK = new RegExp(String.raw`^\s*${CONDITION}(?:\s+-(?:and|or)\s+${CONDITION})*\s*$`, 'i');
const WHERE = /^where-object$/i;

/** the commands of a line as words (`amp`: one stands behind a single `&`), or undefined when it holds more than words */
export function windowsParts(cmd: string): { parts: WindowsPart[]; amp: boolean } | undefined {
  const parts: WindowsPart[] = [{ words: [], piped: false }];
  let amp = false;
  let word: Word | undefined;
  /** the last sign of the word was a comma outside quotes: the list goes on */
  let comma = false;
  const words = (): Word[] => parts[parts.length - 1].words;
  const end = (): void => { if (word) words().push(word); word = undefined; comma = false; };
  const add = (text: string, own = false): void => { word ??= { text: '', quoted: false, own }; word.text += text; word.own ||= own; };
  for (let i = 0; i < cmd.length; i++) {
    const c = cmd[i];
    if (c === '"' || c === "'") {
      const e = cmd.indexOf(c, i + 1);
      if (e < 0) return undefined;
      const text = cmd.slice(i + 1, e);
      // cmd.exe knows no single quotes: what is in them must be nothing to it; for a bash a backslash takes a quote away
      if (/[\r\n]|\\$/.test(text) || cmd[i - 1] === '\\' || CURLY.test(text) || (c === '"' ? /[$`%^!]/ : /["`&|<>^%]/).test(text)) return undefined;
      // `"a"b` is two words for PowerShell and one for the others
      if ((!word || comma) && !/^$|[\s|;&,]/.test(cmd[e + 1] ?? '')) return undefined;
      if (!word) word = { text: '', quoted: true, own: false };
      add(text, c === "'");
      if (c === "'" && /[\s,;=]/.test(text)) word.parts = true;
      comma = false;
      i = e;
    } else if (c === ' ' || c === '\t') {
      let next = i;
      while (cmd[next + 1] === ' ' || cmd[next + 1] === '\t') next++;
      // `a.txt, b.txt` is one list
      if (word && (comma || cmd[next + 1] === ',')) add('', true);
      else end();
      i = next;
    } else if (c === '|' || c === ';' || c === '&') {
      end();
      const twice = c !== ';' && cmd[i + 1] === c;
      if (twice) i++;
      else if (c === '&') amp = true;
      parts.push({ words: [], piped: c === '|' && !twice });
    } else if (c === '{' && !word && words().length === 1 && WHERE.test(words()[0].text)) {
      const e = cmd.indexOf('}', i);
      const inner = e < 0 ? '' : cmd.slice(i + 1, e);
      if (/[\r\n]/.test(inner) || CURLY.test(inner) || !PLAIN_BLOCK.test(inner) || !/^$|[\s|;]/.test(cmd[e + 1] ?? '')) return undefined;
      word = { text: inner, quoted: false, own: true, block: true };
      end();
      i = e;
    } else if (/[\p{L}\p{N}_.,:/@=+\\*?-]/u.test(c) || (c === '~' && word)) {
      // `@name` gives a variable
      if (c === '@' && (!word || comma)) return undefined;
      add(c, c === '*' || c === '?');
      comma = c === ',';
    } else return undefined;
  }
  end();
  // (`git status;` ends with nothing)
  if (parts.length > 1 && !words().length) parts.pop();
  return parts.every((p) => p.words.length) ? { parts, amp } : undefined;
}

/** the options of a cmdlet by what their value is, and what it takes without an option */
interface Takes {
  flags: string;
  place?: string;
  number?: string;
  name?: string;
  word?: string;
  text?: string;
  rest?: 'place' | 'name';
  /** what stands first is this option's value, unless that is given */
  first?: string;
  /** it may stand behind a pipe: a text that comes in is no place to it (Get-Item would open what a file names) */
  piped?: boolean;
}

const PLACES = 'path literalpath include exclude filter';
const CMDLETS: Record<string, Takes> = {
  'get-childitem': { flags: 'recurse force file directory hidden readonly system name', place: PLACES, number: 'depth', rest: 'place' },
  // (-Wait would never end)
  'get-content': { flags: 'raw force', place: PLACES, number: 'totalcount head first tail last readcount', word: 'encoding', rest: 'place', piped: true },
  'get-item': { flags: 'force', place: PLACES, rest: 'place' },
  'get-location': { flags: '' },
  'test-path': { flags: 'isvalid', place: PLACES, word: 'pathtype', rest: 'place' },
  'resolve-path': { flags: 'relative', place: 'path literalpath', rest: 'place' },
  'split-path': { flags: 'parent leaf leafbase extension qualifier noqualifier isabsolute resolve', place: 'path literalpath', rest: 'place' },
  'join-path': { flags: 'resolve', place: 'path childpath', rest: 'place' },
  'select-string': { flags: 'simplematch casesensitive allmatches list quiet notmatch raw noemphasis', place: 'path literalpath include exclude', number: 'context', word: 'encoding', text: 'pattern', rest: 'place', first: 'pattern', piped: true },
  'measure-object': { flags: 'line word character sum average maximum minimum ignorewhitespace allstats', name: 'property', rest: 'name', piped: true },
  'select-object': { flags: 'unique', number: 'first last skip skiplast index', name: 'property expandproperty excludeproperty', rest: 'name', piped: true },
  'sort-object': { flags: 'descending unique casesensitive', number: 'top bottom', name: 'property', rest: 'name', piped: true },
  'format-table': { flags: 'autosize wrap hidetableheaders', name: 'property groupby', rest: 'name', piped: true },
  'format-list': { flags: '', name: 'property groupby', rest: 'name', piped: true },
  'format-wide': { flags: 'autosize', number: 'column', name: 'property groupby', rest: 'name', piped: true },
};
/** its short names that only look in cmd.exe and a bash as well */
const ALIASES: Record<string, string> = { dir: 'get-childitem', ls: 'get-childitem', cat: 'get-content', type: 'get-content', pwd: 'get-location' };

/** the cmdlet PowerShell takes this name for, of those here */
export const cmdletOf = (verb: string): string | undefined => {
  const v = verb.toLowerCase();
  return Object.hasOwn(CMDLETS, v) ? v : Object.hasOwn(ALIASES, v) ? ALIASES[v] : undefined;
};
/** must it not stand behind a pipe: a text that comes in would be a place to it */
export const opensWhatComes = (cmdlet: string): boolean => !CMDLETS[cmdlet].piped;

/** Does this command of PowerShell only look? `place`: is what a word names in the project. */
export function cmdletReads({ words: [verb, ...args], piped }: WindowsPart, place: (word: string) => boolean): boolean {
  if (verb.quoted) return false;
  if (WHERE.test(verb.text)) return whereReads(args);
  const name = cmdletOf(verb.text);
  if (!name || (piped && opensWhatComes(name))) return false;
  if (name !== verb.text.toLowerCase() && args.some((a) => a.parts)) return false;
  const takes = CMDLETS[name];
  const has = (options: string | undefined, o: string): boolean => !!options && options.split(' ').includes(o);
  const fits: Record<'place' | 'number' | 'name' | 'word' | 'text', (w: string) => boolean> = {
    place, number: (w) => /^\d+(,\d+)*$/.test(w), name: (w) => /^[\w*]+(,[\w*]+)*$/.test(w), word: (w) => /^\w+$/.test(w), text: () => true,
  };
  const option = (w: Word): string | undefined => (!w.quoted && w.text.startsWith('-') ? w.text.slice(1).toLowerCase() : undefined);
  let first = takes.first && !args.some((a) => option(a) === takes.first) ? takes.first : undefined;
  for (let i = 0; i < args.length; i++) {
    const o = option(args[i]);
    if (o === undefined) {
      // (in quotes an option is a text here, and an option elsewhere)
      if (args[i].text.startsWith('-') || !(first ? true : takes.rest && fits[takes.rest](args[i].text))) return false;
      first = undefined;
      continue;
    }
    if (has(takes.flags, o)) continue;
    const value = args[++i];
    if (!value || option(value) !== undefined) return false;
    if (o === 'erroraction' || o === 'ea') {
      if (!/^(silentlycontinue|ignore|continue|stop)$/i.test(value.text)) return false;
      continue;
    }
    const kind = (Object.keys(fits) as Array<keyof typeof fits>).find((k) => has(takes[k], o));
    if (!kind || !fits[kind](value.text)) return false;
  }
  return true;
}

/** `Where-Object { … }` with a plain comparison (windowsParts let no other through), `Where-Object Length -gt 100` */
function whereReads(args: Word[]): boolean {
  if (args.length === 1 && args[0].block) return true;
  const [name, compare, value] = args;
  if (!name || name.quoted || !/^\w+$/.test(name.text)) return false;
  return args.length === 1 || (args.length === 3 && !compare.quoted && new RegExp(`^${COMPARE}$`, 'i').test(compare.text) && !value.block && (value.quoted || !value.text.startsWith('-')));
}
