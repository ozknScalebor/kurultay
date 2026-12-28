/**
 * A suggestion takes the place of one line, and the lines below it stay. Most often that line is a head: `def f(rows,
 * found=[]):` becomes `def f(rows):` or `def f(rows, found=None):`, and `found.append(r)` below fails from then on. So a
 * name a line gives to others – what a method takes, what a loop or a block runs with, what gets a value or is brought in,
 * the method's own name – is still given by what takes its place, as long as a line that stays uses it.
 * All of it is read from the words of the lines, not by the rules of a language: in doubt the suggestion is taken.
 */
import { maskCode } from './outline.js';

/** a larger file is not looked through for one suggestion, and a longer line was not written by hand */
const MOST = 2_000_000;
const LONG = 2000;
/** the files of programs: a line of a page, a table or of settings gives no name to the next one */
const CODE = /\.(pyi?|rb|sh|bash|r|pl|ps1|java|cs|c|h|cc|cpp|cxx|hh|hpp|hxx|inl|dart|[mc]?[jt]sx?|vue|svelte|go|rs|kts?|swift|scala|groovy|php|lua)$/i;
const TYPED = /\.(java|cs|c|h|cc|cpp|cxx|hh|hpp|hxx|inl|dart)$/i;
/** files whose methods may have no word like "def" or "function" in front, and where `name(a) {` is nothing else */
const PLAIN = /\.(java|cs|c|h|cc|cpp|cxx|hh|hpp|hxx|inl|dart|[mc]?[jt]sx?)$/i;
const HASH = /\.(pyi?|rb|sh|bash|r|pl|ps1)$/i;
const PYTHON = /\.pyi?$/i;
/** … whose blocks keep no value for themselves: it is there to the end of the method */
const WIDE = /\.(pyi?|rb|php)$/i;
const NO_NAME = /^(self|this|cls|super|_|const|int|long|short|char|float|double|bool|boolean|void|auto|unsigned|signed|mut|\d.*)$/;
const NOTHING = /^(None|null|nil|undefined|nullptr|NULL)\b/;

/** where the brackets of what a method takes open: behind its name … */
const DECLARED = /(?<![\w$.])(?:def|fn|fun|func|function)\b\s*\*?\s*(?:(\([^()]*\))\s*(?=[\w$]))?([^\s()<>[\]{}=,;:]*)\s*(?:<[^()]*>|\[[^()\]]*\])?\s*\(/;
/** … also where only a type stands in front, or nothing */
const METHOD = /^(?!\W*(?:if|else|for|foreach|while|until|switch|match|catch|with|return|do|try|new|throw|synchronized|using|lock|await)\b)([^=(,;]*?)(?<![\w$])([\w$]+)\s*(?:<[^()]*>\s*)?\(/;

/** the words a name that is used may stand right behind, and in front of (beside another it is declared – `String name` –, or a word of a sentence) */
const BEHIND = /^(return|await|yield|throw|raise|assert|new|delete|typeof|instanceof|in|of|is|as|not|and|or|if|else|elif|unless|until|while|when|then|do|try|case|match|switch|with|except|print|echo|del|go|defer|range|from|extends|mut|ref|out|void|sizeof|lock)$/;
const BEFORE = /^(in|is|as|and|or|not|if|else|for|instanceof|satisfies|then|do|unless|until|while|end)$/;
/** Python's own that fail when they are given nothing */
const FAILS = 'len|list|set|tuple|dict|sorted|sum|min|max|any|all|zip|enumerate|reversed|iter|range';

interface Head { /** the name of the method */ name?: string; /** it is called on its object only */ bound: boolean; /** the lines of it: from its first one to the one its brackets close in */ from: number; to: number; /** what stands in the brackets, in the line asked for */ takes: string }
interface Gives { /** to the lines it holds */ held: string[]; /** to those that follow it, too */ kept: string[]; /** to a part of itself */ own: string[]; from: number; to: number; method?: { name: string; bound: boolean } }

const step = (l: string): number => /^[ \t]*/.exec(l)![0].length;
const esc = (n: string): string => n.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
/** the name on its own, not of another thing (`x.name`, but `...name`) */
const word = (n: string, flags = ''): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_$]|(?<!\\.\\.)\\.|->|::)${esc(n)}(?![\\p{L}\\p{N}_$])`, `u${flags}`);
/** the last name of a text */
const last = (text: string): string[] => /([\p{L}\p{N}_$]+)[^\p{L}\p{N}_$]*$/u.exec(text)?.slice(1) ?? [];

/** the parts of a list, up to the bracket that ends it: at each comma that stands in no brackets */
function split(text: string): string[] {
  const out = [''];
  let depth = 0;
  let angle = 0;
  for (const [i, c] of [...text].entries()) {
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c) && --depth < 0) break;
    else if (c === '<' && /[\w$]/.test(text[i - 1] ?? '')) angle++;
    else if (c === '>' && angle && !/[-=]/.test(text[i - 1] ?? '')) angle--;
    if (c === ',' && depth === 0 && !angle) out.push('');
    else out[out.length - 1] += c;
  }
  return out;
}

/** the names one part of what a method takes has: `found=[]`, `const Item& item`, `item: Item`, `{ a, b: c }: Props` */
function taken(part: string, path: string): string[] {
  const p = part.replace(/^\s*(?:@\w+(?:\([^()]*\))?\s+)*[*&.\s]*/, '');
  const group = /^[{[]([^{}[\]]*)[}\]]/.exec(p);
  if (group) return group[1]!.split(',').flatMap((x) => last(x.replace(/=.*$/, '')));
  const own = p.replace(/=(?![=>]).*$/, '').trimEnd();
  const at = own.search(/(?<!:):(?!:)/);
  if (at >= 0) return last(own.slice(0, at));
  if (/\.go$/.test(path)) return /^[\w$]+/.exec(own)?.slice() ?? [];
  // (its type in front; a function without a name may leave it out)
  return (TYPED.test(path) ? /[\p{L}\p{N}_$>\])&*]\s*[\s&*][\p{L}\p{N}_$]+\s*(?:\[\s*\d*\s*\])?$/u : /^[\p{L}\p{N}_$]+$/u).test(own) ? last(own.replace(/\[\s*\d*\s*\]$/, '')) : [];
}

/** the index behind the bracket that closes the one at `at`; -1: not in this text */
function closed(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if ('([{'.includes(text[i]!)) depth++;
    else if (')]}'.includes(text[i]!) && --depth === 0) return i + 1;
  }
  return -1;
}

interface Bracket { c: string; line: number; at: number }
/** the bracket a line stands in: the last one that is still open before it */
function within(code: string[], i: number): Bracket | undefined {
  const open: Bracket[] = [];
  for (let n = Math.max(0, i - 60); n < i; n++) {
    for (let at = 0; at < code[n]!.length; at++) {
      const c = code[n]![at]!;
      if ('([{'.includes(c)) open.push({ c, line: n, at });
      else if (')]}'.includes(c)) open.pop();
    }
  }
  return open.at(-1);
}

/** where a line opens the brackets of what a method takes, when it may be the head of one: [, what stands in front, its name] */
const opening = (l: string, path: string): RegExpExecArray | null => DECLARED.exec(l) ?? (PLAIN.test(path) ? METHOD.exec(l) : null);

/** the method a line is the head of, or a line of its head (`above`: the bracket it stands in) */
function headOf(code: string[], i: number, path: string, above: Bracket | undefined): Head | undefined {
  const line = above?.c === '(' ? above.line : i;
  const l = code[line]!;
  const m = opening(l, path);
  if (!m) return undefined;
  const named = DECLARED.test(l);
  const at = m.index + m[0].length - 1;
  if (above?.c === '(' && above.at !== at) return undefined;
  const text = code.slice(line, line + 60).join('\n');
  const end = closed(text, at);
  // (a call looks the same, but nothing opens behind it)
  if (end < 0 || (!named && !/^[^;(){}=\n]*(?:=>|\s*\{)/.test(text.slice(end)))) return undefined;
  const to = line + text.slice(0, end).split('\n').length - 1;
  const takes = line !== i ? (to === i ? code[i]!.slice(0, code[i]!.lastIndexOf(')')) : code[i]!) : to === line ? l.slice(at + 1, end - 1) : l.slice(at + 1);
  const receiver = named ? (m[1] ?? '') : '';
  // (it takes the object itself, or has no word like "def" – and no type, where one belongs: a macro of C)
  const bound = named ? !!receiver || /^[\s&]*(?:mut\s+)?(?:self|cls)\b/.test(text.slice(at + 1)) || /\b(?:public|private|protected|static)\b.*\bfunction\b/.test(l) : !TYPED.test(path) || /^\s+$/.test(m[1]!);
  return { ...(line === i && m[2] ? { name: m[2] } : {}), bound, from: line, to, takes: line === i && receiver ? `${receiver.slice(1, -1)}, ${takes}` : takes };
}

/** what a line gives a value to */
function given(l: string, path: string): string[] {
  const at = /:=|(?<![=!<>+\-*/%&|^~:?])=(?![=>~])/.exec(l)?.index ?? 0;
  const left = l.slice(0, at);
  const right = l.slice(at);
  // (a call, a condition, an attribute of a tag: no name of the lines below)
  if (!at || /["'(]|^\s*<|\b(?:if|while|for|return)\b/.test(left) || (!HASH.test(path) && /\S$/.test(left) && /^=["{]/.test(right))) return [];
  const names = left.replace(/(?<!:):(?!:)[^{}]*$/, '');
  const group = /^\s*(?:export\s+)?(?:const|let|var|auto)\s*[{[]([^{}[\]]*)[}\]]\s*$/.exec(names);
  if (group) return group[1]!.split(',').flatMap(last);
  return names.split(',').flatMap((x) => (/(?:^|[\s&*])[\p{L}\p{N}_$]+\s*$/u.test(x) ? last(x) : []));
}

/** the names a line gives to the lines below it, and which ones those are */
function gives(code: string[], i: number, path: string): Gives {
  const l = code[i]!;
  const above = within(code, i);
  const head = headOf(code, i, path, above);
  const held = head ? split(head.takes).flatMap((p) => taken(p, path)) : [];
  const own: string[] = [];
  // (a function without a name, written where it is needed: `rows.map((r) => {`, `row -> {`, `lambda r:`, `do |row|` – or it ends in the line)
  for (const m of l.matchAll(/(?:(?<![\w$.])([A-Za-z_][\w$]*)|\(([^()]*)\)(?:\s*:[^=(){}]*)?)(?:\s*=>|\s+->(?!\S))|\blambda\b([^:]*):|(?:\b(?:do|move)|[({,])\s*\|([^|()]*)\|/g)) (closed(`(${l.slice(m.index + m[0].length)}`, 0) < 0 ? held : own).push(...split(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '').flatMap((p) => taken(p, /\w[\s&*]+\w/.test(p) ? path : '')));
  // (a loop – one within brackets is for them only: `[r.id for r in rows]` –, or `if err := f(); err != nil {`)
  for (const m of l.matchAll(/\bfor(?:each)?\b[\s(]*(?:await\s+)?([^;]*?)\s*(?:\bin\b|\bof\b|:=|(?<!:):(?!:)|=)|\b(?:if|while|switch)\b([^;=]*):=/g)) (/^\W*(?:async\s+)?$/.test(l.slice(0, m.index)) ? held : own).push(...(m[1] ?? m[2] ?? '').split(',').flatMap(last));
  if (/^\W*(?:async\s+)?(?:with|except|foreach)\b/.test(l)) for (const m of l.matchAll(/\bas\s+([\w$]+)/g)) held.push(m[1]!);
  const caught = /\bcatch\s*\(([^()]*)\)/.exec(l)?.[1];
  if (caught) held.push(...last(caught.replace(/(?<!:):(?!:).*$/, '')));
  // (an argument of a call over several lines looks like a value)
  const kept = above && above.c !== '{' ? [] : given(l, path);
  const brings = /^\s*(?:from\s+\S+\s+)?import\s+(?:type\s+)?(.*)/.exec(l)?.[1];
  if (brings) for (const x of brings.replace(/\bfrom\b.*/, '').split(/[,{}]/)) kept.push(...(/^\W*(?:type\s+)?(?:[\w$*]+\s+as\s+)?([\w$]+)\W*$/.exec(x)?.slice(1) ?? []));
  const names = (all: string[]) => [...new Set(all)].filter((n) => !NO_NAME.test(n));
  return { held: names(held), kept: names(kept), own: names(own), from: head?.from ?? i, to: head?.to ?? i, ...(head?.name && /^[\p{L}\p{N}_$]+$/u.test(head.name) ? { method: { name: head.name, bound: head.bound } } : {}) };
}

/** the lines below a place that a name given there is for: those it holds, or all to the end of its block (`far`: of its method) */
function reached(code: string[], { from, to }: Gives, held: boolean, far = false): number[] {
  let at = step(code[from]!) + (held ? 1 : 0);
  if (far) {
    for (let n = from - 1; n >= 0 && at > 0; n--) {
      const l = code[n]!;
      if (!l.trim() || step(l) >= at || /^\s*[)\]}]/.test(l)) continue;
      at = step(l);
      if (/\b(?:def|class|function)\b/.test(l) && ++at) break;
    }
  }
  const out: number[] = [];
  for (let n = to + 1; n < code.length; n++) {
    const l = code[n]!;
    if (!l.trim() || (n === to + 1 && l.trim() === '{')) continue;
    if (step(l) < at) break;
    out.push(n);
  }
  return out;
}

/** a line uses the name (`raw`: with its strings and notes): it is no key and no name of an argument, gets no value, and is neither a tag nor a word of a text */
const uses = (l: string, name: string, raw: string, path: string): boolean =>
  [...l.matchAll(word(name, 'g'))].some((m) => {
    const before = raw.slice(0, m.index);
    const after = raw.slice(m.index + name.length);
    if (/^\s*=(?![=~])/.test(after) || (/(?:^|[{(,;])\s*$/.test(before) && /^\??\s*:(?!:)/.test(after))) return false;
    if ((/^[a-z]/.test(name) && /(?:(?:^|[^\w$)\]])<|<\/)$/.test(before)) || (/>\s*$/.test(before) && /^\s*</.test(after))) return false;
    // (`name as other,` of an import over several lines is a name of the other file)
    if (HASH.test(path)) return !!before.trim() || !/^\s+as\b/.test(after);
    const behind = /([\p{L}\p{N}_$]+)\s+$/u.exec(before)?.[1];
    const next = /^\s+([\p{L}\p{N}_$]+)/u.exec(after)?.[1];
    return (!behind || BEHIND.test(behind)) && (!next || BEFORE.test(next));
  });

/** a line that asks whether there is anything in it, itself or by a call: `if callable(name)` */
const asks = (l: string, name: string): boolean => {
  const n = esc(name);
  return new RegExp(`(?<![\\w$.])${n}\\s*(?:is\\b|or\\b|and\\b|&&|\\|\\||\\?|[!=]=)|(?:\\b(?:if|elif|while|unless|not|and|or|typeof|assert|isinstance|bool)\\b|!|&&|\\|\\||[!=]=)[\\s(!]*(?:(?!(?:${FAILS})\\b)[\\w$.]+\\(\\s*)?${n}(?![\\w$]|\\s*[.[(]|->)|\\bisset\\(\\s*${n}`).test(l);
};
/** a line that fails when there is nothing in it */
const needs = (l: string, name: string, path: string): boolean => {
  const n = esc(name);
  return new RegExp(`(?<![\\w$.])${n}\\s*(?:\\.|\\[|\\(|->)|\\b(?:in|of)\\s+${n}(?![\\w$])|(?<!\\{[^{}]*)\\.\\.\\.${n}(?![\\w$])${PYTHON.test(path) ? `|(?<![\\w$.])(?:${FAILS})\\(\\s*${n}\\s*[,)]|(?<![\\w$.])${n}\\s*[-+*/|&]=|[([{,]\\s*\\*\\*?${n}(?![\\w$])` : ''}`).test(l);
};

/** a line calls the method: on its own – not where it is of an object –, or on the object itself */
const calls = (l: string, name: string, bound: boolean): boolean =>
  [...l.matchAll(new RegExp(`(?<![\\w$])${esc(name)}\\s*\\(`, 'g'))].some((m) => /\b(?:self|this|cls)(?:\.|->)$/.test(l.slice(0, m.index)) || (!bound && /(?:^|[^\w$.:>\s]|=>|\b(?:return|await|yield|and|or|not|in|if|elif|else|while|throw|raise|assert|print|case))\s*$/.test(l.slice(0, m.index))));

/** a text brings the name in itself: behind a type or a declaring word, in a pattern, or in a list that gets its values */
const declares = (text: string, name: string, path: string): boolean => {
  const n = esc(name);
  return new RegExp(`\\b(?:let|var|val|const|my|our|local|read|def|class)\\b[^=;]*?(?<![\\w$.])${n}(?![\\w$])|^\\s*[[({]?\\s*(?:[\\w$,*\\s]*[\\s,*])?\\$?${n}\\s*(?:,[\\w$,*\\s]*)?[\\])}]?\\s*=(?![=>~])`, 'm').test(text)
    || (!HASH.test(path) && [...text.matchAll(word(name, 'g'))].some((m) => { const type = /([\p{L}\p{N}_$]+)[>\]?*&]*\s+[*&]*$/u.exec(text.slice(0, m.index))?.[1]; return !!type && !BEHIND.test(type); }));
};

/** what a text gives the name: `name: type = value` */
const value = (text: string, name: string): string | undefined =>
  /^\??\s*(?::(?:[^=\n]|=>)*)?=(?![=>])\s*(\S[^]*)/.exec(split(text.slice(word(name).exec(text)?.index ?? text.length).slice(name.length))[0]!)?.[1];

/** the file that was read last: a kept review asks for the same one with each of its fixes, whenever it is looked at */
interface Read { text: string; path: string; lines: string[]; code: string[]; /** see methods */ of?: number[] }
let read: Read | undefined;
function linesOf(text: string, path: string): Read {
  if (read?.text !== text || read.path !== path) {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    read = { text, path, lines, code: maskCode(lines.join('\n'), HASH.test(path)).split('\n').map((l) => (l.length > LONG ? '' : l)) };
  }
  return read;
}

export interface Needed { name: string; /** the line that stays and uses it */ line: number; text: string; /** it is still there, and nothing is in it */ empty?: boolean }

/**
 * The first line of a file that a fix, put in place of line `line`, takes a name away from (undefined: none, or it is not
 * known). `text`: the file as it is.
 */
export function stillNeeded(fix: string, line: number, text: string, path: string): Needed | undefined {
  if (!fix.trim() || text.length > MOST || !CODE.test(path)) return undefined;
  const { lines, code } = linesOf(text, path);
  const i = line - 1;
  if (!lines[i]?.trim()) return undefined;
  const now = maskCode(fix.replace(/\r\n?/g, '\n').replace(/\n$/, ''), HASH.test(path));
  const was = gives(code, i, path);
  const found = (name: string, n: number, empty = false): Needed => ({ name, line: n + 1, text: lines[n]!.trim(), ...(empty ? { empty } : {}) });
  for (const held of [true, false]) {
    const near = reached(code, was, held);
    const below = held || !WIDE.test(path) ? near : reached(code, was, held, true);
    for (const name of held ? was.held : was.kept) {
      // (`label = prefix + label`: it was there before)
      if (!held && word(name).test(/=(.*)/.exec(code[i]!)?.[1] ?? '')) continue;
      // (`{ name: other }` has the name as a key only)
      const there = [...now.matchAll(word(name, 'g'))].filter((m) => !/^\s*:(?!:)[^{}()]*\}/.test(now.slice(m.index + name.length))).length;
      const had = value(code[i]!, name);
      const empty = there === 1 && had !== undefined && !NOTHING.test(had) && NOTHING.test(value(now, name) ?? '');
      if (there && !empty) continue;
      const used = (empty ? near : below).filter((n) => code[n]!.includes(name) && word(name).test(code[n]!));
      // (one of the whole file, or one that gets a value further down, too: when it is empty is not known)
      if (empty && !held && (!step(code[i]!) || used.some((n) => gives(code, n, path).kept.includes(name)))) continue;
      for (const n of used) {
        const l = code[n]!;
        if (new RegExp(`\\b(?:class|def|function|func|fn|interface|type|struct|enum)\\s+${esc(name)}(?![\\w$])`).test(l) || (empty && asks(l, name))) break;
        const again = gives(code, n, path);
        const its = again.held.includes(name) || again.own.includes(name);
        if (!its && (empty ? needs(l, name, path) : uses(l, name, lines[n]!, path))) return found(name, n, empty);
        // (from here on it is another one, or has another value)
        if (again.kept.includes(name) || (its && step(code.slice(n + 1).find((x) => x.trim()) ?? '') > step(l))) break;
      }
    }
  }
  // its own name: where the file calls it (another one of that name may be meant: then it is not known)
  const { name, bound } = was.method ?? { name: '', bound: false };
  if (!name || word(name).test(now)) return undefined;
  const named = [...code.keys()].filter((n) => n !== i && code[n]!.includes(name));
  if (named.some((n) => opening(code[n]!, path)?.[2] === name && gives(code, n, path).method?.name === name)) return undefined;
  const n = named.find((k) => calls(code[k]!, name, bound));
  return n === undefined ? undefined : found(name, n);
}

/** A fix for one line of a file. */
export interface FixAt { line: number; fix: string }

/** the first line of the method each line is in, the outermost one (-1: in none) */
function methods(code: string[], path: string): number[] {
  let of = -1;
  let to = -1;
  return code.map((l, n) => {
    if (of >= 0 && n > to && l.trim() && step(l) <= step(code[of]!) && !/^\s*[)\]}{]/.test(l)) of = -1;
    const head = of < 0 && opening(l, path) ? headOf(code, n, path, within(code, n)) : undefined;
    if (head) [of, to] = [n, head.to];
    return of;
  });
}

/**
 * The name a fix uses that only another one gives it, one that was left out (undefined: there is none, or it is not known):
 * a name renamed in two comments, one for each of its lines – without the first, the second line fails. In doubt it is there
 * without the other one, too: only a name that the file has nowhere, or in other methods alone, counts, and none that the
 * line gives as it is. `text`: the file as it is.
 */
export function onlyWith(of: FixAt, other: FixAt, text: string, path: string): string | undefined {
  if (of.line === other.line || text.length > MOST || !CODE.test(path)) return undefined;
  const file = linesOf(text, path);
  const { code } = file;
  if (Math.max(of.line, other.line) > code.length) return undefined;
  const [own, put] = [of, other].map((x) => maskCode(x.fix.replace(/\r\n?/g, '\n').replace(/\n$/, ''), HASH.test(path)).split('\n')) as [string[], string[]];
  const then = code.toSpliced(other.line - 1, 1, ...put);
  const at = of.line - 1 + (of.line > other.line ? put.length - 1 : 0);
  const names = put.flatMap((_, k) => {
    const g = gives(then, other.line - 1 + k, path);
    return [...(g.method ? [g.method.name] : []), ...(reached(then, g, true).includes(at) ? g.held : []), ...(reached(then, g, false, WIDE.test(path)).includes(at) ? g.kept : [])];
  });
  const was = gives(code, other.line - 1, path);
  const stay = [...(was.method ? [was.method.name] : []), ...was.held, ...was.kept];
  const now = code.toSpliced(of.line - 1, 1, ...own);
  const its = own.flatMap((_, k) => { const g = gives(now, of.line - 1 + k, path); return [...g.held, ...g.kept, ...g.own]; });
  // (`json:` and `:json` are Ruby's names of a key)
  const said = /\.rb$/i.test(path) ? own.map((l) => l.replace(/(?<![:\w]):[a-z_]\w*|\b[a-z_]\w*:(?!:)/gi, '')) : own;
  return names.find((name) => said.some((l) => uses(l, name, l, path)) && ![...its, ...stay].includes(name) && !declares(own.join('\n'), name, path)
    && !code.some((l, n) => {
      if (!l.includes(name) || !word(name).test(l)) return false;
      const inside = (file.of ??= methods(code, path));
      return inside[n]! < 0 || inside[n] === inside[of.line - 1];
    }));
}
