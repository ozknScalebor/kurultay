import { numbered, type FileDiff } from './diff.js';
import type { Card, ChangeMap, Use } from './change-map.js';
import { maskCode } from './outline.js';

/**
 * How a change is given to a reviewer: whole when it is small – with the changed methods and the places that use them
 * –, else in parts a model can follow. A part is at most 400 lines and 20,000 characters of the change; the limits are
 * of what one conversation is given, never of how much of the change is looked at.
 */

export const PART_LINES = 400;
export const PART_CHARS = 20_000;
/** a longer line is shown cut (a minified file, data in one line) */
const LINE_CHARS = 1000;

/** some lines of one file's change */
export interface Piece {
  file: FileDiff;
  rows: string[];
  /** the new file's lines it shows */
  from: number;
  to: number;
}

export interface Part {
  pieces: Piece[];
  cards: Card[];
  /** its model found it too long before: less goes with it */
  little?: boolean;
}

export const lineCount = (s: string) => (s ? s.split('\n').length : 0);
export const fits = (text: string) => lineCount(text) <= PART_LINES && text.length <= PART_CHARS;

const cut = (l: string) => (l.length > LINE_CHARS ? `${l.slice(0, LINE_CHARS)} … (${l.length} characters)` : l);
const lineOf = (row: string): number | undefined => {
  const m = /^[+ ]\s*(\d+) {2}/.exec(row);
  return m ? Number(m[1]) : undefined;
};

/** a file's numbered diff in pieces of at most `lines` lines: at the hunks, a long hunk at an empty line near the limit */
export function piecesOf(f: FileDiff, lines = PART_LINES, chars = PART_CHARS): Piece[] {
  const [, ...rows] = numbered(f).split('\n');
  const hunks: string[][] = [];
  for (const r of rows) {
    if (r.startsWith('@@ ') || !hunks.length) hunks.push([]);
    hunks.at(-1)!.push(cut(r));
  }
  const small: string[][] = [];
  for (const h of hunks) {
    let at = 0;
    while (at < h.length) {
      let end = at;
      let size = 0;
      while (end < h.length && end - at < lines - 1 && (end === at || size + h[end]!.length + 1 <= chars - 100)) size += h[end++]!.length + 1;
      if (end < h.length) {
        // not in the middle of a block, when an empty line is near
        for (let k = end; k > at + (end - at) * 0.6; k--) {
          if (/^[+\- ]\s*\d*\s*$/.test(h[k - 1]!)) {
            end = k;
            break;
          }
        }
      }
      const some = h.slice(at, end);
      if (at > 0) some.unshift('@@ (the same place goes on)');
      small.push(some);
      at = end;
    }
  }
  return small.map((r) => {
    const nums = r.map(lineOf).filter((n): n is number => n !== undefined);
    return { file: f, rows: r, from: nums[0] ?? 0, to: nums.at(-1) ?? 0 };
  });
}

export const headOf = (f: FileDiff) => `### ${f.status === 'renamed' ? `${f.path} (renamed from ${f.oldPath})` : f.status === 'added' ? `${f.path} (new file)` : f.status === 'deleted' ? `${f.path} (deleted)` : f.path}`;

/** the pieces as the reviewer reads them, each file's name once */
export function piecesText(pieces: Piece[]): string {
  const out: string[] = [];
  let last: FileDiff | undefined;
  for (const p of pieces) {
    if (p.file !== last) out.push(`${out.length ? '\n' : ''}${headOf(p.file)}`);
    last = p.file;
    out.push(...p.rows);
  }
  return out.join('\n');
}

/** The files in the order they are read: a file that declares what another one uses comes before it. */
export function ordered(files: FileDiff[], cards: Card[]): FileDiff[] {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const needs = new Map<string, Set<string>>();
  for (const c of cards) for (const u of c.uses) if (u.path !== c.path && byPath.has(u.path) && byPath.has(c.path)) (needs.get(u.path) ?? needs.set(u.path, new Set()).get(u.path)!).add(c.path);
  const out: FileDiff[] = [];
  const seen = new Set<string>();
  const visit = (path: string): void => {
    if (seen.has(path)) return;
    seen.add(path);
    for (const n of needs.get(path) ?? []) visit(n);
    out.push(byPath.get(path)!);
  };
  for (const f of files) visit(f.path);
  return out;
}

/** The change in parts, each with the methods its lines touch. */
export function partsOf(files: FileDiff[], cards: Card[]): Part[] {
  const parts: Part[] = [];
  let lines = 0;
  let chars = 0;
  for (const f of ordered(files, cards)) {
    for (const p of piecesOf(f)) {
      const size = p.rows.reduce((n, r) => n + r.length + 1, 0) + f.path.length + 10;
      const last = parts.at(-1);
      if (!last || lines + p.rows.length + 2 > PART_LINES || chars + size > PART_CHARS) {
        parts.push({ pieces: [p], cards: [] });
        lines = p.rows.length + 2;
        chars = size;
      } else {
        last.pieces.push(p);
        lines += p.rows.length + 2;
        chars += size;
      }
    }
  }
  return withCards(parts, cards);
}

/** a part of fewer lines is as small as it gets, unless they are long ones (data, a minified file): then one of fewer characters */
const LEAST_LINES = 20;
const LEAST_CHARS = 2000;

/** a part in two (its model found it too long); undefined: it is as small as it gets */
export function halves(part: Part): [Part, Part] | undefined {
  const rows = part.pieces.reduce((n, p) => n + p.rows.length, 0);
  if (rows < LEAST_LINES && (rows < 2 || piecesText(part.pieces).length <= LEAST_CHARS)) return undefined;
  const smaller = part.pieces.flatMap((p) => {
    if (p.rows.length <= rows / 2) return [p];
    const at = Math.ceil(p.rows.length / 2);
    return [p.rows.slice(0, at), ['@@ (the same place goes on)', ...p.rows.slice(at)]].map((r) => {
      const nums = r.map(lineOf).filter((n): n is number => n !== undefined);
      return { file: p.file, rows: r, from: nums[0] ?? 0, to: nums.at(-1) ?? 0 };
    });
  });
  let n = 0;
  let k = 0;
  while (k < smaller.length - 1 && (k === 0 || n + smaller[k]!.rows.length <= rows / 2)) n += smaller[k++]!.rows.length;
  const [a, b] = withCards([{ pieces: smaller.slice(0, k), cards: [] }, { pieces: smaller.slice(k), cards: [] }], part.cards);
  return [a!, b!];
}

/** each method goes with the part that shows its first changed line */
function withCards(parts: Part[], cards: Card[]): Part[] {
  for (const c of cards) {
    const line = c.at ?? c.start;
    const mine = parts.filter((p) => p.pieces.some((x) => x.file.path === c.path));
    const at = mine.find((p) => p.pieces.some((x) => x.file.path === c.path && x.from <= line && line <= x.to)) ?? mine[0];
    at?.cards.push(c);
  }
  return parts;
}

const row = (n: number, text: string) => ` ${String(n).padStart(5)}  ${cut(text)}`;

/** how many lines above a place say where it stands, and the most lines one of them has (a method's head may go on over some) */
const HEADS = 5;
const HEAD_LINES = 8;
/** what is no head, and ends none: a label (C's `out:`, C++'s `public:`; not `else:`), and a line for the preprocessor (not JavaScript's private `#name`) */
const NO_HEAD = /^\s*(?:#(?!(?!(?:(?:el)?ifn?(?:def)?|else|endif|define|undef|include(?:_next)?|import|pragma|region|endregion|error|warning|line|nullable|using)\b)[A-Za-z_$])|(?!(?:else|try|finally|default|do|except|ensure|begin|rescue|then)\b)(?:(?:public|private|protected)\s+)?[\w$]+\s*:\s*$)/;
/** a file: of each line, the nearest line above it that stands further out (0: none); worked out once */
const read = new WeakMap<string[], { code: string[]; up: Int32Array }>();
/**
 * The lines above a line that it stands in – its loop, its method, its class –, by their indentation alone, so the same
 * way in every language. What a comment or a text over several lines has is none, nor is a bracket on a line of its own
 * or the end of a head that goes on (`) throws IOException {`). Each with the last line it goes on to.
 */
function headsAbove(lines: string[], line: number): Array<{ from: number; to: number }> {
  let file = read.get(lines);
  if (!file) {
    file = { code: maskCode(lines.join('\n')).split('\n'), up: new Int32Array(lines.length + 1) };
    const open: Array<{ n: number; indent: number }> = [];
    for (const [i, l] of file.code.entries()) {
      const front = /^\s*/.exec(l)![0];
      const indent = front.length + 3 * (front.split('\t').length - 1);
      const no = !l.trim() || NO_HEAD.test(l);
      const head = !no && /[\p{L}\p{N}_$]/u.test(l) && !/^\s*[)\]]/.test(l);
      // (the bracket under a method's head does not end it)
      while (open.length && !no && open.at(-1)!.indent >= indent + (head ? 0 : 1)) open.pop();
      file.up[i + 1] = open.at(-1)?.n ?? 0;
      if (head) open.push({ n: i + 1, indent });
    }
    read.set(lines, file);
  }
  const { code, up } = file;
  const out: Array<{ from: number; to: number }> = [];
  for (let n = up[line] ?? 0; n && out.length < HEADS; n = up[n]!) {
    let to = n;
    for (let depth = 0; to < Math.min(line, n + HEAD_LINES); to++) {
      const l = code[to - 1]!.trimEnd();
      depth += (l.match(/[([]/g)?.length ?? 0) - (l.match(/[)\]]/g)?.length ?? 0);
      if (depth <= 0 || (!/[([,]$/.test(l) && !/^\s*[)\]]/.test(code[to] ?? ''))) break;
    }
    out.unshift({ from: n, to: Math.min(to, n + HEAD_LINES - 1, line - 1) });
  }
  return out;
}

/** lines of a file as they are now, in windows around the lines given; windows that meet are one (`heads`: with the lines each place stands in) */
export function windows(lines: string[], at: Array<{ line: number; mark?: string }>, around: number, heads = false): string {
  const out: string[] = [];
  let last = 0;
  for (const { line, mark } of [...at].sort((a, b) => a.line - b.line)) {
    for (const h of heads ? headsAbove(lines, line) : []) {
      for (let n = Math.max(h.from, last + 1); n <= h.to && n < line - around; n++) {
        if (last && n > last + 1) out.push('  …');
        out.push(row(n, lines[n - 1]!));
        last = n;
      }
    }
    const from = Math.max(last + 1, line - around);
    const to = Math.min(lines.length, line + around);
    if (last && from > last + 1) out.push('  …');
    for (let l = from; l <= to; l++) out.push(row(l, lines[l - 1]!));
    last = Math.max(last, to);
    if (mark) {
      const i = out.findIndex((r) => r.startsWith(row(line, '').trimEnd()) || r.startsWith(` ${String(line).padStart(5)}  `));
      if (i >= 0) out[i] = `${mark}${out[i]}`;
    }
  }
  return out.join('\n');
}

const KIND: Record<Card['kind'], string> = { new: 'new', signature: 'signature changed', removed: 'removed', body: 'changed inside', field: 'new field or constant' };
export const nameOf = (c: Pick<Card, 'name' | 'owner'>) => (c.owner && c.owner !== c.name ? `${c.owner}.${c.name}` : c.name);

/** A method of the change in a line or two. */
export function cardLine(c: Card): string {
  const where = `${c.path}${c.kind === 'removed' ? '' : `:${c.start}`}`;
  const sig = c.kind === 'signature' ? `\n    was: ${c.oldSignature!.slice(0, 300)}\n    now: ${c.signature.slice(0, 300)}` : ` – ${(c.kind === 'removed' ? c.oldSignature! : c.signature).slice(0, 300)}`;
  return `- ${c.id} ${nameOf(c)} (${KIND[c.kind]}), ${where}${sig}`;
}

/** The whole of a changed method, when the diff does not show all of it. A very long one: the parts around its changed lines. */
export async function methodText(map: ChangeMap, c: Card, f: FileDiff, whole = true): Promise<string> {
  if (c.kind === 'new' || c.kind === 'field' || c.kind === 'removed') {
    let shown = true;
    for (let l = c.start; l <= c.end; l++) shown &&= f.lines.has(l);
    if (shown || c.kind !== 'new') return '';
  }
  const lines = await map.read(c.path);
  if (!lines) return '';
  let shown = true;
  for (let l = c.start; l <= c.end; l++) shown &&= f.lines.has(l);
  if (shown) return '';
  const head = `${c.id} ${nameOf(c)}, ${c.path}:${c.start}-${c.end}`;
  if (whole && c.end - c.start < 300) return `${head}\n${Array.from({ length: c.end - c.start + 1 }, (_, i) => row(c.start + i, lines[c.start + i - 1] ?? '')).join('\n')}`;
  const at = [{ line: c.start }, ...[...f.lines.values()].filter((l) => l.kind === 'add' && l.line >= c.start && l.line <= c.end).map((l) => ({ line: l.line }))];
  return `${head} (long: the lines around its changes)\n${windows(lines, at, whole ? 15 : 6)}`;
}

/** The class a method is in, without the bodies of its methods, when it is not all in the diff. */
export function classText(map: ChangeMap, c: Card, skeletonOf: (path: string, owner: string) => string | undefined): string {
  if (!c.owner) return '';
  const here = skeletonOf(c.path, c.owner);
  if (here) return `${c.owner}, ${c.path}\n${here}`;
  const away = map.classes.get(c.owner);
  return away ? `${c.owner}, ${away.path}\n${away.text}` : '';
}

/** the places as lists: path: 12, 40, 51 */
export function placesList(uses: Use[], max = 40): { text: string; left: number } {
  const by = new Map<string, number[]>();
  for (const u of uses) (by.get(u.path) ?? by.set(u.path, []).get(u.path)!).push(u.line);
  const files = [...by];
  return { text: files.slice(0, max).map(([p, l]) => `    ${p}: ${l.slice(0, 20).join(', ')}${l.length > 20 ? ` and ${l.length - 20} more` : ''}`).join('\n'), left: files.slice(max).reduce((n, [, l]) => n + l.length, 0) + files.slice(0, max).reduce((n, [, l]) => n + Math.max(0, l.length - 20), 0) };
}

/** the most places that are shown with nothing but their line, and the most characters of them */
const LINES_SHOWN = 40;
const LINES_CHARS = 6000;
const ROUND_NAME = 160;

/** a line, or what stands around the name in a long one */
function lineAt(line: string, name: string): string {
  const l = line.trim();
  const from = l.length <= ROUND_NAME ? 0 : Math.max(0, Math.min(l.search(new RegExp(`(?<![\\p{L}\\p{N}_$])${name.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}(?![\\p{L}\\p{N}_$])`, 'u')) - ROUND_NAME / 2, l.length - ROUND_NAME));
  return `${from ? '… ' : ''}${l.slice(from, from + ROUND_NAME)}${from + ROUND_NAME < l.length ? ' …' : ''}`;
}

/** the places of a name with the line itself, for a reader who cannot open them, those nearest to the file `to` first: those there was room for, and how many are left */
export async function placeLines(map: Pick<ChangeMap, 'read'>, uses: Use[], to: string, name: string): Promise<{ text: string; shown: Use[]; left: number }> {
  const dirs = to.split('/');
  const away = new Map<string, number>();
  for (const { path } of uses) {
    if (away.has(path)) continue;
    const at = path.split('/').findIndex((d, i) => d !== dirs[i]);
    away.set(path, at < 0 ? -dirs.length : -at);
  }
  const out: string[] = [];
  const shown: Use[] = [];
  let size = 0;
  for (const u of [...uses].sort((a, b) => away.get(a.path)! - away.get(b.path)!)) {
    const l = `    ${u.path}:${u.line}: ${lineAt((await map.read(u.path))?.[u.line - 1] ?? '', name)}`;
    if (out.length >= LINES_SHOWN || (out.length && size + l.length > LINES_CHARS)) break;
    out.push(l);
    shown.push(u);
    size += l.length + 1;
  }
  return { text: out.join('\n'), shown, left: uses.length - out.length };
}
