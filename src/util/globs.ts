/**
 * Patterns for paths: `*`, `**`, `?`, `[ab]`, `[!a]`, `{a,b}` and – where they are asked for – `@(a|b)`, `?(a)`, `!(a)`.
 * They are followed letter by letter and not made into a regular expression: with one that comes from a repository a
 * single test of it could take hours.
 */

/** one letter, a name or a part of it (`*`), everything (`**` at the end), or folders and the "/" behind them, if any (`**` + "/") */
type Part = ((c: string) => boolean) | 'name' | 'all' | 'folders';

/** so many patterns may come out of one with `{a,b}` in it; one that gives more is taken as it is written */
const MOST = 1000;
/** … with so many letters together */
const LETTERS = 500_000;
const CLASSES = new Map(Object.entries({ upper: /\p{Lu}/u, lower: /\p{Ll}/u, alpha: /\p{L}/u, digit: /\d/, alnum: /[\p{L}\d]/u, punct: /[!-/:-@[-`{-~]/, space: /\s/, word: /\w/ }));

/** where the bracket that opens at `i` closes, and what stands between its `by` */
function closing(p: string, i: number, by: string): { end: number; parts: string[] } | undefined {
  const [open, close] = [p[i], p[i] === '{' ? '}' : ')'];
  const parts: string[] = [];
  let [deep, from] = [0, i + 1];
  for (let k = i; k < p.length; k++) {
    if (p[k] === '\\') k++;
    else if (p[k] === open) deep++;
    else if (p[k] === close && --deep === 0) return { end: k, parts: [...parts, p.slice(from, k)] };
    else if (p[k] === by && deep === 1) { parts.push(p.slice(from, k)); from = k + 1; }
  }
  return undefined;
}

/** the patterns a first group in it stands for; none: it has no group */
function without(p: string, groups: boolean): string[] | undefined {
  for (let i = 0; i < p.length; i++) {
    if (p[i] === '\\') i++;
    else if (p[i] === '{') {
      const g = closing(p, i, ',');
      // (one thing alone in them: they stand for themselves, where brackets mean something)
      if (g && (!groups || g.parts.length > 1)) return g.parts.map((x) => p.slice(0, i) + x + p.slice(g.end + 1));
    } else if (groups && p[i] === '(') {
      const g = closing(p, i, '|');
      if (!g) continue;
      const kind = /[@+?*]/.test(p[i - 1] ?? '') ? p[i - 1]! : '';
      const before = p.slice(0, i - kind.length);
      // (without a letter in front it may also be the name of a folder: "Program Files (x86)")
      const more = kind === '?' || kind === '*' ? [''] : kind ? [] : [`\\(${g.parts.join('|')}\\)`];
      return [...g.parts, ...more].map((x) => before + x + p.slice(g.end + 1));
    }
  }
  return undefined;
}

export function alternatives(p: string, groups = false): string[] {
  const out: string[] = [];
  const todo = [p];
  for (let letters = p.length; todo.length; ) {
    const next = todo.pop()!;
    const each = without(next, groups) ?? [];
    letters += each.reduce((n, x) => n + x.length, 0);
    if (out.length + todo.length + each.length > MOST || letters > LETTERS) return [p];
    if (each.length) todo.push(...each);
    else out.push(next);
  }
  return out;
}

/** `[ab]`, `[a-c]`, `[^a]`, `[[:upper:]]` at `i`; none: a "[" that means itself. (`[!a]` is none of them where brackets with a "|" are known: there it is a "!" or an "a") */
function oneOf(p: string, i: number, groups: boolean): { end: number; part: Part } | undefined {
  const m = /^\[([!^]?)((?:\[:\w+:\]|\\.|[^\]\\])(?:\[:\w+:\]|\\.|[^\]\\])*)\]/su.exec(p.slice(i, i + 500));
  if (!m) return undefined;
  const not = m[1] === '^' || (!!m[1] && !groups);
  const tests: Array<(c: string) => boolean> = m[1] && !not ? [(c) => c === '!'] : [];
  const letters = [...m[2]!.matchAll(/\[:(\w+):\]|\\?(.)(?:-\\?([^\]]))?/gsu)];
  for (const [, name, a, b] of letters) tests.push(name ? (c) => CLASSES.get(name)?.test(c) ?? false : b ? (c) => c >= a! && c <= b : (c) => c === a);
  return { end: i + m[0].length - 1, part: (c) => c !== '/' && tests.some((t) => t(c)) !== not };
}

function partsOf(p: string, groups: boolean): Part[] {
  const out: Part[] = [];
  const letter = (x: string): void => void out.push((c) => c === x);
  for (let i = 0; i < p.length; i++) {
    const c = p[i]!;
    const first = i === 0 || p[i - 1] === '/';
    const set = c === '[' ? oneOf(p, i, groups) : undefined;
    if (c === '\\' && i + 1 < p.length) letter(p[++i]!);
    else if (set) { out.push(set.part); i = set.end; }
    else if (c === '?') out.push((x) => x !== '/');
    else if (c !== '*') letter(c);
    else {
      const many = p[i + 1] === '*';
      while (p[i + 1] === '*') i++;
      if (many && first && p[i + 1] === '/') {
        // (any number of folders, and any number more)
        if (out[out.length - 1] !== 'folders') out.push('folders');
        i++;
      }
      else out.push(many && first && i + 1 === p.length ? 'all' : 'name');
    }
  }
  return out;
}

/** goes the whole text through these parts? All the ways at once, letter by letter */
function goes(parts: Part[], text: string): boolean {
  // (a part that may also stand for nothing: the one behind it can come, too. Below 0: in the middle of a folder's name)
  const add = (to: Set<number>, i: number): void => { do to.add(i); while (typeof parts[i++] === 'string'); };
  let at = new Set<number>();
  add(at, 0);
  for (const c of text) {
    const next = new Set<number>();
    for (const i of at) {
      const part = i < 0 ? 'folders' : parts[i];
      const k = i < 0 ? -i - 1 : i;
      if (part === 'folders') {
        next.add(-k - 1);
        if (c === '/') add(next, k + 1);
      } else if (part === 'all' || (part === 'name' && c !== '/')) add(next, k);
      else if (typeof part === 'function' && part(c)) add(next, k + 1);
    }
    if (!next.size) return false;
    at = next;
  }
  return at.has(parts.length);
}

/** Does a path ("/" between its folders) match the pattern as a whole? `groups`: brackets with a "|" in them mean something, too, and a path is meant that is written as the pattern is ("web/[id]/x") */
export function globMatcher(pattern: string, groups = false): (path: string) => boolean {
  const i = groups ? pattern.search(/(?<!\\)!\(/) : -1;
  const not = i < 0 ? undefined : closing(pattern, i + 1, '|');
  if (not) {
    const [before, after] = [pattern.slice(0, i), pattern.slice(not.end + 1)];
    const any = globMatcher(`${before}${!before && !after && not.parts.some((x) => x.includes('/')) ? '**' : '*'}${after}`, true);
    // (a name that only begins so is none of the others either, when something has to follow)
    const these = globMatcher(`${before}@(${not.parts.join('|')})${after ? '*' : ''}${after}`, true);
    return (path) => path === pattern || (any(path) && !these(path));
  }
  // ("x/**" is the folder itself, too)
  const all = alternatives(pattern, groups).flatMap((p) => (/[^/]\/\*\*$/.test(p) ? [p, p.slice(0, -3)] : [p]))
    .flatMap((p) => (groups && p.includes('[') ? [p, p.replace(/(?<!\\)[[\]]/g, '\\$&')] : [p])).map((p) => partsOf(p, groups));
  return (path) => (groups && path === pattern) || all.some((parts) => goes(parts, path));
}
