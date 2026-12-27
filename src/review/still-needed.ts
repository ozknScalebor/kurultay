/**
 * A suggestion takes the place of one line, and the lines below it stay. Most often that line is a head: `def f(rows,
 * found=[]):` becomes `def f(rows):` or `def f(rows, found=None):`, and `found.append(r)` below fails from then on. So a
 * name a line gives to others – what a method takes, what a loop or a block runs with, what gets a value, the method's own
 * name – is still given by what takes its place, as long as a line that stays uses it.
 */
import { maskCode } from './outline.js';

/** a larger file is not looked through for one suggestion */
const MOST = 2_000_000;
const TYPED = /\.(java|cs|c|h|cc|cpp|cxx|hh|hpp|hxx|inl|dart)$/i;
/** files whose methods may have no word like "def" or "function" in front, and where `name(a) {` is nothing else */
const PLAIN = /\.(java|cs|c|h|cc|cpp|cxx|hh|hpp|hxx|inl|dart|[mc]?[jt]sx?)$/i;
const HASH = /\.(pyi?|rb|sh|bash|r|pl|ps1)$/i;
const NO_NAME = /^(self|this|cls|super|_|const|let|var|val|int|long|short|char|float|double|bool|boolean|string|void|auto|unsigned|signed|any|mut|\d.*)$/;
const NOTHING = 'None|null|nil|undefined|nullptr|NULL';

/** where the brackets of what a method takes open: behind its name … */
const DECLARED = /(?<![\w$.])(?:def|fn|fun|func|function)\b\s*\*?\s*(?:\([^()]*\)\s*(?=[\w$]))?([\w$.?!]*)\s*(?:<[^()]*>|\[[^()\]]*\])?\s*\(/;
/** … also where only a type stands in front, or nothing */
const METHOD = /^(?!\W*(?:if|else|for|foreach|while|until|switch|match|catch|with|return|do|try|new|throw|synchronized|using|lock|await)\b)[^=(,;]*?([\w$]+)\s*\(/;

interface Head { /** the name of the method */ name?: string; /** the lines of it: from its first one to the one its brackets close in */ from: number; to: number; /** what stands in the brackets, in the line asked for */ takes: string }

const step = (l: string): number => /^[ \t]*/.exec(l)![0].length;
const esc = (n: string): string => n.replace(/\$/g, '\\$');
/** the name on its own, not of another thing (`x.name`, but `...name`) */
const word = (n: string, flags = ''): RegExp => new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.|->|::)${esc(n)}(?![\\w$])`, flags);

/** the parts of a list: at each comma that stands in no brackets */
function split(text: string): string[] {
  const out = [''];
  let depth = 0;
  let angle = 0;
  for (const [i, c] of [...text].entries()) {
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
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
  if (group) return group[1]!.split(',').flatMap((x) => /([\w$]+)\s*$/.exec(x.replace(/=.*$/, ''))?.[1] ?? []);
  const own = p.replace(/=(?![=>]).*$/, '');
  const at = own.search(/(?<!:):(?!:)/);
  if (at >= 0) return /([\w$]+)\??\s*$/.exec(own.slice(0, at))?.slice(1) ?? [];
  if (/\.go$/.test(path)) return /^[\w$]+/.exec(own)?.slice() ?? [];
  return (TYPED.test(path) ? /[\w$>\])&*]\s*[\s&*]([\w$]+)\s*(?:\[\s*\d*\s*\])?\s*$/ : /^([\w$]+)\s*$/).exec(own)?.slice(1) ?? [];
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

/** the method a line is the head of, or a line of its head */
function headOf(code: string[], i: number, path: string): Head | undefined {
  /** what still stands open before the line: each bracket with its line and column */
  const open: Array<{ c: string; line: number; at: number }> = [];
  for (let n = Math.max(0, i - 60); n < i; n++) {
    for (let at = 0; at < code[n]!.length; at++) {
      const c = code[n]![at]!;
      if ('([{'.includes(c)) open.push({ c, line: n, at });
      else if (')]}'.includes(c)) open.pop();
    }
  }
  const above = open.at(-1);
  const line = above?.c === '(' ? above.line : i;
  const l = code[line]!;
  const m = DECLARED.exec(l) ?? (PLAIN.test(path) ? METHOD.exec(l) : null);
  if (!m) return undefined;
  const at = m.index + m[0].length - 1;
  if (above?.c === '(' && above.at !== at) return undefined;
  const text = code.slice(line, line + 60).join('\n');
  const end = closed(text, at);
  // (a call looks the same, but nothing opens behind it)
  const rest = text.slice(end);
  if (end < 0 || !/^(?:\s*\([^()\n]*\))?[^;(){}=\n]*(?:=>)?\s*\{/.test(rest) && !(DECLARED.test(l) && /^[^;(){}=\n]*:/.test(rest))) return undefined;
  const to = line + text.slice(0, end).split('\n').length - 1;
  const takes = line !== i ? (to === i ? code[i]!.slice(0, code[i]!.lastIndexOf(')')) : code[i]!) : to === line ? l.slice(at + 1, end - 1) : l.slice(at + 1);
  return { ...(line === i && m[1] ? { name: m[1] } : {}), from: line, to, takes };
}

/** what a line gives a value to */
function given(l: string): string[] {
  const at = /:=|(?<![=!<>+\-*/%&|^~:?])=(?![=>~])/.exec(l)?.index ?? 0;
  // (a call, a condition, an argument of a call: no name of the lines below)
  if (!at || /["'(]|\b(?:if|while|for|return)\b/.test(l.slice(0, at)) || /,\s*$/.test(l)) return [];
  const left = l.slice(0, at).replace(/(?<!:):(?!:)[^{}]*$/, '');
  const group = /^\s*(?:export\s+)?(?:const|let|var|auto)\s*[{[]([^{}[\]]*)[}\]]\s*$/.exec(left);
  if (group) return group[1]!.split(',').flatMap((x) => /([\w$]+)\s*$/.exec(x)?.[1] ?? []);
  return left.split(',').flatMap((x) => /(?:^|[\s&*])([\w$]+)\s*$/.exec(x)?.[1] ?? []);
}

/** the names a line gives to the lines below it, and which ones those are: of a head what it holds, of a value all to the end of its block */
function gives(code: string[], i: number, path: string): { names: string[]; from: number; to: number; holds: boolean; method?: string } {
  const l = code[i]!;
  const names: string[] = [];
  const head = headOf(code, i, path);
  if (head) names.push(...split(head.takes).flatMap((p) => taken(p, path)));
  // (a function without a name, written where it is needed: `rows.map((r) => {`)
  for (const m of l.matchAll(/(?:(?<![\w$.])([\w$]+)|\(([^()]*)\)(?:\s*:[^=(){}]*)?)\s*=>\s*\{?\s*$/g)) names.push(...split(m[1] ?? m[2] ?? '').flatMap((p) => taken(p, path)));
  const loop = /^\W*(?:async\s+)?for(?:each)?\b[\s(]*(?:await\s+)?([^;]*?)\s*(?:\bin\b|\bof\b|:=|(?<!:):(?!:)|=)/.exec(l)?.[1];
  if (loop) names.push(...loop.split(',').flatMap((x) => /([\w$]+)\W*$/.exec(x)?.[1] ?? []));
  if (/^\W*(?:async\s+)?(?:with|except)\b/.test(l)) for (const m of l.matchAll(/\bas\s+([\w$]+)/g)) names.push(m[1]!);
  const caught = /\bcatch\s*\(([^()]*)\)/.exec(l)?.[1];
  if (caught) names.push(...(/([\w$]+)\s*$/.exec(caught.replace(/(?<!:):(?!:).*$/, ''))?.slice(1) ?? []));
  const holds = names.length > 0 || !!head;
  // (`label = prefix + label`: it was there before)
  if (!holds) names.push(...given(l).filter((n) => !word(n).test(l.slice(l.indexOf('=') + 1))));
  return { names: [...new Set(names)].filter((n) => !NO_NAME.test(n)), from: head?.from ?? i, to: head?.to ?? i, holds, ...(head?.name && !/[.?!]|^$/.test(head.name) ? { method: head.name } : {}) };
}

/** the lines below a place that a name given there is for */
function* reached(code: string[], { from, to, holds }: { from: number; to: number; holds: boolean }): Generator<number> {
  const at = step(code[from]!);
  for (let n = to + 1; n < code.length; n++) {
    const l = code[n]!;
    if (!l.trim() || (n === to + 1 && l.trim() === '{')) continue;
    if (holds ? step(l) <= at : step(l) < at) return;
    yield n;
  }
}

/** a line uses the name: not as the name of an argument (`f(name=1)`) or of a value (`{ name: 1 }`) */
const uses = (l: string, name: string): boolean =>
  [...l.matchAll(word(name, 'g'))].some((m) => !(/[(,]\s*$/.test(l.slice(0, m.index)) && /^\s*=(?!=)/.test(l.slice(m.index + name.length))) && !(/[{,]\s*$/.test(l.slice(0, m.index)) && /^\s*:/.test(l.slice(m.index + name.length))));

/** a line that asks whether there is anything in it */
const asks = (l: string, name: string): boolean => {
  const n = esc(name);
  return new RegExp(`(?<![\\w$.])${n}\\s*(?:is\\b|or\\b|and\\b|&&|\\|\\||\\?|[!=]=)|(?:\\b(?:if|elif|while|unless|not|and|or|typeof|assert|isinstance|bool)\\b|!|&&|\\|\\|)\\s*\\(*\\s*${n}(?![\\w$]|\\s*[.[(]|->)`).test(l);
};
/** a line that fails when there is nothing in it */
const needs = (l: string, name: string): boolean => {
  const n = esc(name);
  return new RegExp(`(?<![\\w$.])${n}\\s*(?:\\.|\\[|\\(|->)|\\b(?:in|of)\\s+${n}(?![\\w$])|\\blen\\(\\s*${n}\\s*\\)|\\.\\.\\.${n}(?![\\w$])`).test(l);
};

/** a line calls the method: on its own or on the object itself, and does not declare one of that name */
const calls = (l: string, name: string): boolean =>
  [...l.matchAll(new RegExp(`(?<![\\w$])${esc(name)}\\s*\\(`, 'g'))].some((m) => /(?:^|[^\w$.:>\s]|=>|\b(?:return|await|yield|and|or|not|in|if|elif|else|while|throw|raise|assert|print|case))\s*$|\b(?:self|this|cls)(?:\.|->)$/.test(l.slice(0, m.index)));

export interface Needed { name: string; /** the line that stays and uses it */ line: number; text: string; /** it is still there, and nothing is in it */ empty?: boolean }

/**
 * The first line of a file that a fix, put in place of line `line`, takes a name away from (undefined: none, or it is not
 * known). `text`: the file as it is.
 */
export function stillNeeded(fix: string, line: number, text: string, path: string): Needed | undefined {
  if (!fix.trim() || text.length > MOST) return undefined;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const i = line - 1;
  if (!lines[i]?.trim()) return undefined;
  const put = fix.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n');
  const mask = (all: string[]): string[] => maskCode(all.join('\n'), HASH.test(path) || undefined).split('\n');
  const code = mask(lines);
  const now = mask([...lines.slice(0, i), ...put, ...lines.slice(i + 1)]).slice(i, i + put.length).join('\n');
  const was = gives(code, i, path);
  const found = (name: string, n: number, empty = false): Needed => ({ name, line: n + 1, text: lines[n]!.trim(), ...(empty ? { empty } : {}) });
  for (const name of was.names) {
    const there = now.match(word(name, 'g'))?.length ?? 0;
    const value = (code_: string, of: string): boolean => new RegExp(`(?<![\\w$.])${esc(name)}\\??\\s*(?::[^=,]*(?:\\[[^\\]]*\\])?)?=(?![=>])\\s*${of}`).test(code_);
    const empty = there === 1 && value(now, `(?:${NOTHING})\\b`) && value(code[i]!, `(?!(?:${NOTHING})\\b)\\S`);
    if (there && !empty) continue;
    for (const n of reached(code, was)) {
      const l = code[n]!;
      if (!l.includes(name)) continue;
      if (new RegExp(`\\b(?:class|def|function|func|fn|interface|type|struct|enum)\\s+${esc(name)}(?![\\w$])`).test(l)) break;
      const again = gives(code, n, path);
      // (it gets a value of its own first, maybe out of the old one: `found = found or []`)
      const rest = again.names.includes(name) ? (again.holds ? '' : l.slice(l.indexOf('=') + 1)) : l;
      if (empty && asks(l, name)) break;
      if (empty ? needs(rest, name) : uses(rest, name)) return found(name, n, empty);
      if (rest !== l) break;
    }
  }
  // its own name: where the file calls it (another one of that name may be meant: then it is not known)
  const own = was.method;
  if (!own || word(own).test(now)) return undefined;
  const named = [...code.keys()].filter((n) => n !== i && code[n]!.includes(own));
  if (named.some((n) => gives(code, n, path).method === own)) return undefined;
  const n = named.find((k) => calls(code[k]!, own));
  return n === undefined ? undefined : found(own, n);
}
