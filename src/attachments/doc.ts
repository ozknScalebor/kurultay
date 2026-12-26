/**
 * The text of an old Word file (.doc: Word 97 to 2003, and Word 6 and 95, which some web tools write until today), in the
 * same form as of a .docx: headings and lists as Markdown, tables, notes and comments where they belong. The file has all letters in one
 * row (the text, then the notes, page headers, comments and text boxes), and beside them lists that say from which letter
 * to which one something holds.
 */
import { orElse, type Compound } from './compound.js';
import { DAMAGED, FileProblem, LOCKED, broken, joined, numberAs, sign, table, type Extracted } from './office.js';
import { lettersOf } from './xls.js';

/** changes to how letters, paragraphs and table rows look: a number for what is changed, and to what */
type Each = (op: number, at: number, length: number) => void;
function changes(b: Buffer, from: number, to: number, each: Each): void {
  for (let i = from; i + 2 <= to;) {
    const op = b.readUInt16LE(i);
    i += 2;
    let n = [1, 1, 2, 4, 2, 2, 0, 3][op >> 13];
    if (op >> 13 === 6) n = op === 0xd608 ? b.readUInt16LE((i += 2) - 2) - 1 : lengthAt(b, i++, op === 0xc615);
    if (i + n > to) return;
    each(op, i, n);
    i += n;
  }
}
/** the length that stands before a change; where a paragraph's tabs are can be longer than that says */
const lengthAt = (b: Buffer, at: number, tabs: boolean): number => (tabs && b[at] === 255 ? 2 + b[at + 1] * 4 + b[at + 2 + b[at + 1] * 4] * 3 : b.readUInt8(at));

/** Word 6 and 95 had other numbers: from the first one on how long each is (x: its length stands before it, -: not known) */
const LENGTHS = new Map(([[2, '2x11111111x11x2222422x1122212222222122222212222211x'], [65, '111x24123x1----2xx0-111111112132212121x1xx2x22------111'], [131, '11x--331122112211221111222211221-22222222'], [182, '22211cx2-x454242254']] as const)
  .flatMap(([from, l]) => [...l].map((c, i) => [from + i, c === 'x' ? -1 : c === '-' ? NaN : parseInt(c, 36)] as const)));
/** how Word 6 and 95 number a paragraph, and in which way (since Word 97 it says which list it is in) */
const NUMBERED = 0x1013;
const NUMBERING = 0x1012;
/** the numbers of a section's headings */
const OUTLINE = 0x1085;
/** those that are read here, by what they are called since Word 97 */
const TODAY: Record<number, number> = { 2: 0x4600, 12: NUMBERING, 13: NUMBERED, 24: 0x2416, 25: 0x2417, 65: 0x0800, 68: 0x6a03, 71: 0x0806, 74: 0x6a09, 80: 0x4a30, 93: 0x4a4f, 104: 0x2a48, 133: OUTLINE, 190: 0xd608 };
/** a change that is so short that it stands with a piece of the text itself: which one a number is (Word 6 and 95 have their own) */
const SHORT: Record<number, number> = { 12: 0x260a, 24: 0x2416, 25: 0x2417, 65: 0x0800, 71: 0x0806, 104: 0x2a48 };
function olderChanges(b: Buffer, from: number, to: number, each: Each): void {
  for (let i = from; i < to;) {
    const op = b[i++];
    let n = LENGTHS.get(op) ?? NaN;
    if (op === 190) n = b.readUInt16LE((i += 2) - 2) - 1;
    else if (n < 0) n = lengthAt(b, i++, op === 23);
    if (!(i + n <= to)) return;
    if (TODAY[op]) each(TODAY[op], i, n);
    i += n;
  }
}

interface Look { deleted?: boolean; raised?: string; sign?: [number, number]; data?: number; form?: boolean; font?: number; style?: number }
/**
 * how a paragraph of Word 6 or 95 is numbered: `prev`: after the number of the level over it, `across`: in a table, from
 * one cell of a row to the next. Its words are kept as they stand in the file: which letters they are says a font
 */
interface Numbering { format: number; before: Buffer; after: Buffer; start: number; prev: boolean; font: number; across?: boolean }
/** how far a story's numbers are, or those of a column in a table; `how`: what the last paragraph of each level said of it */
interface Count { list?: number; levels: number[]; how: Array<Numbering | undefined> }
/** the text itself, or a table that is open: its rows, and the cells of the one that is read */
interface Level { out: string[]; listed: boolean; cells: string[]; rows: Array<{ cells: string[]; edges?: number[] }>; counts: Count[] }
interface Para { style: number; numbered?: number; numbering?: Numbering; level?: number; list?: number; deep?: number; cells: number; cellEnd?: boolean; rowEnd?: boolean; edges?: number[] }
/** letters that stand together in the file; `more`: what was changed on all of them since the file was last written whole */
interface Piece { from: number; to: number; at: number; wide: boolean; more?: Buffer }

export function docText(f: Compound): Extracted {
  const b = f.stream('WordDocument');
  if (!b) throw new FileProblem('it has no Word text in it – is it really a Word document?');
  return broken(() => {
    if (b[1] !== 0xa5 && b[1] !== 0xa6) throw new FileProblem(DAMAGED);
    const flags = b.readUInt16LE(10);
    if (flags & 0x100) throw new FileProblem(LOCKED);
    // (0xc0: the empty document of "New › Word document" in Windows)
    if (b.readUInt16LE(2) < 0xc0) return new Doc(b, b, b, true).read();
    const t = f.stream(flags & 0x200 ? '1Table' : '0Table') ?? f.stream(flags & 0x200 ? '0Table' : '1Table');
    if (!t) throw new FileProblem(DAMAGED);
    return new Doc(b, t, orElse(() => f.stream('Data'), undefined) ?? Buffer.alloc(0), false).read();
  });
}

export class Doc {
  private readonly text: string;
  private readonly pieces: Piece[];
  private looks: Array<{ from: number; to: number; look: Look }> = [];
  private readonly paras: Array<{ from: number; to: number; at: number; long: number }> = [];
  private readonly styles: Array<{ level?: number; list?: number; deep?: number; font?: number; numbered?: number; numbering?: Numbering; based: number; deeper: number } | undefined>;
  private readonly fonts: Array<{ name: string; letters: number }>;
  private readonly ends = new Set<number>();
  private readonly lists: Lists;
  /** Word 6 and 95: how the headings of each section are numbered, and how far each count is */
  private readonly outlines: Array<{ to: number; levels: Numbering[] }> = [];
  private counts: Count = { levels: [], how: [] };
  /** which letters the language of the document has, and which ones each letter's font does (Word 6 and 95) */
  private readonly usual: number;
  private alphabets = new Uint16Array(0);
  /** what kind of field begins at a letter */
  private readonly kinds = new Map<number, number>();
  private pictures = 0;
  private readonly notes: string[] = [];
  /** what belongs to a letter: a note, a comment, something drawn */
  private readonly beside = new Map<number, () => string>();

  /** the letters are in `b`, the lists in `t`, the pictures in `data`; in Word 6 and 95 (`old`) all are in one */
  constructor(private readonly b: Buffer, private readonly t: Buffer, private readonly data: Buffer, private readonly old: boolean) {
    this.usual = b[18] === 1 ? 10_000 : PAGES[b.readUInt16LE(6) & 0x3ff] ?? 1252;
    this.pieces = this.readPieces();
    if (!this.pieces.length) throw new FileProblem(DAMAGED);
    // how the letters look and what the paragraphs are: by where they stand in the file
    this.pages(12, (page, from, to, i, count) => {
      const o = b[page + 4 * (count + 1) + i] * 2;
      if (!o) return;
      const look = this.lookOf(b, page + o + 1, page + o + 1 + b[page + o]);
      if (Object.keys(look).length) for (const [x, y] of this.lettersAt(from, to)) this.looks.push({ from: x, to: y, look });
    });
    this.looks.sort((x, y) => x.from - y.from);
    this.changedSince();
    this.pages(13, (page, from, to, i, count) => {
      const o = b[page + 4 * (count + 1) + (old ? 7 : 13) * i] * 2;
      if (!o) return;
      const n = b[page + o];
      const [p, long] = old ? [page + o + 1, n * 2] : n ? [page + o + 1, n * 2 - 1] : [page + o + 2, b[page + o + 1] * 2];
      for (const [x, y] of this.lettersAt(from, to)) this.paras.push({ from: x, to: y, at: p, long });
    });
    this.paras.sort((x, y) => x.from - y.from);
    this.list(6, 12).forEach((s) => {
      this.ends.add(s.to - 1);
      if (!old) return;
      const levels: Numbering[] = [];
      orElse(() => { const at = t.readUInt32LE(s.at + 2); if (at !== 0xffffffff) olderChanges(b, at + 2, at + 2 + b.readUInt16LE(at), (op, i, n) => { if (op === OUTLINE) for (let l = 0, text = i + 148; l < 9; l++) { const x = numberingAt(b, i + 16 * l, text, i + n); levels.push(x); text += x.before.length + x.after.length; } }); }, undefined);
      this.outlines.push({ to: s.to, levels });
    });
    this.styles = orElse(() => this.readStyles(), []);
    this.fonts = orElse(() => this.readFonts(), []);
    this.lists = old ? new Lists(t, [0, 0], [0, 0]) : new Lists(t, this.part(73), this.part(74));
    this.text = old ? this.olderText() : this.pieces.map((p) => { const x = b.subarray(p.at, p.at + (p.to - p.from) * (p.wide ? 2 : 1)); return p.wide ? x.toString('utf16le') : LATIN(x); }).join('');
  }

  /** the letters stand in pieces, in the order they were written; a list says which one follows which */
  private readPieces(): Piece[] {
    const { b, t, old } = this;
    const flags = b.readUInt16LE(10);
    const out: Piece[] = [];
    const add = (from: number, to: number, at: number, wide: boolean, more?: Buffer): void => {
      // (some letters are there once and used twice – not a whole file of them over and over)
      if (from !== (out.at(-1)?.to ?? 0) || to < from || to > b.length * 4 || at + (to - from) * (wide ? 2 : 1) > b.length) throw new FileProblem(DAMAGED);
      out.push({ from, to, at, wide, ...(more?.length ? { more } : {}) });
    };
    // (Word 6 and 95 have the list only when there is more than one)
    if (old && !(flags & 4)) { add(0, [0, 1, 2, 3, 4, 5, 6, 7].reduce((n, i) => n + this.word(i), 0), b.readUInt32LE(24), !!(flags & 0x1000)); return out; }
    const [at, long] = this.part(33);
    // (what was changed on whole pieces stands before the list)
    const since: Buffer[] = [];
    const changed = (n: number): Buffer | undefined => {
      if (n & 1) return since[n >> 1];
      const op = (n >> 1) & 127;
      return old ? (op && LENGTHS.get(op) === 1 ? Buffer.of(op, n >> 8) : undefined) : SHORT[op] ? Buffer.of(SHORT[op] & 255, SHORT[op] >> 8, n >> 8) : undefined;
    };
    for (let i = at; i < at + long;) {
      if (t[i] === 1) { const n = t.readUInt16LE(i + 1); since.push(t.subarray(i + 3, i + 3 + n)); i += 3 + n; continue; }
      if (t[i] !== 2) throw new FileProblem(DAMAGED);
      const n = (t.readUInt32LE(i + 1) - 4) / 12;
      for (let k = 0, from = i + 5; k < n; k++) {
        const fc = t.readUInt32LE(from + 4 * (n + 1) + 8 * k + 2);
        const narrow = old ? !(flags & 0x1000) : !!(fc & 0x40000000);
        add(t.readUInt32LE(from + 4 * k), t.readUInt32LE(from + 4 * k + 4), !old && narrow ? (fc & 0x3fffffff) >>> 1 : fc, !narrow, changed(t.readUInt16LE(from + 4 * (n + 1) + 8 * k + 6)));
      }
      break;
    }
    return out;
  }

  /** what was changed on whole pieces lies over how their letters looked before */
  private changedSince(): void {
    const all = this.pieces.flatMap((p) => { const look = p.more ? orElse(() => this.lookOf(p.more!, 0, p.more!.length), {}) : {}; return Object.keys(look).length ? [{ from: p.from, to: p.to, look }] : []; });
    if (!all.length) return;
    const was = this.looks;
    const out: Doc['looks'] = [];
    let k = 0;
    for (const m of all) {
      while (k < was.length && was[k].to <= m.from) out.push(was[k++]);
      let at = m.from;
      while (k < was.length && was[k].from < m.to) {
        const l = was[k];
        if (l.from < m.from) out.push({ ...l, to: m.from });
        const from = Math.max(l.from, at);
        const to = Math.min(l.to, m.to);
        if (from > at) out.push({ from: at, to: from, look: m.look });
        if (to > from) out.push({ from, to, look: { ...l.look, ...m.look } });
        at = Math.max(at, to);
        if (l.to > m.to) { was[k] = { ...l, from: m.to }; break; }
        k++;
      }
      if (at < m.to) out.push({ from: at, to: m.to, look: m.look });
    }
    this.looks = [...out, ...was.slice(k)];
  }

  /**
   * In Word 6 and 95 which letter a byte is depends on the font: "Times New Roman Cyr" has Russian ones. Where a letter
   * has two bytes (Word 95, some languages), the second one is that byte – or both are one of a Chinese or Japanese font.
   */
  private olderText(): string {
    const { b } = this;
    const { wide } = this.pieces[0];
    const both = Buffer.concat(this.pieces.map((p) => b.subarray(p.at, p.at + (p.to - p.from) * (wide ? 2 : 1))));
    const all = wide ? both.filter((_, i) => i % 2 === 0) : both;
    // (a font that does not say it: as the document's language has them)
    const { usual } = this;
    const pageOf = (font: number | undefined): number => { const c = this.fonts[font ?? 0]?.letters ?? 0; return c === 2 ? 2 : LETTERS[c] ?? usual; };
    const pages = this.alphabets = new Uint16Array(all.length).fill(pageOf(this.styled(0, 'font')));
    for (const p of this.paras) { const font = this.styled(orElse(() => this.paraOf(b, p.at, p.long).style, 0), 'font'); pages.fill(pageOf(font), p.from, p.to); }
    for (const l of this.looks) { const font = this.fontOf(l.look); if (font !== undefined) pages.fill(pageOf(font), l.from, l.to); }
    const out: string[] = [];
    for (let i = 0; i < all.length;) {
      let end = i + 1;
      while (end < all.length && pages[end] === pages[i]) end++;
      const x = all.subarray(i, end);
      const letters = lettersOf(pages[i]);
      // a sign font's letters are pictures; a Chinese or Japanese letter is two bytes, and takes the place of two
      const signs = pages[i] === 2;
      // (the small letters of the Japanese one are one byte)
      const small = (c: number): boolean => pages[i] === 932 && c >= 0xa1 && c <= 0xdf;
      if (wide) {
        const asian = [pages[i], usual].find(inTwo);
        for (let k = i; k < end; k++) {
          const [low, high] = [both[2 * k], both[2 * k + 1]];
          if (high >= 0x30) out.push((asian ? lettersOf(asian)(Buffer.of(high, low)) : String.fromCharCode((high << 8) | low))[0] ?? ' ');
          else if (signs) out.push(String.fromCharCode(low < 32 ? low : 0xf000 + low));
          else out.push((inTwo(pages[i]) && !small(low) ? LATIN : letters)(Buffer.of(low))[0] ?? ' ');
        }
      } else if (signs) out.push([...x].map((c) => String.fromCharCode(c < 32 ? c : 0xf000 + c)).join(''));
      else if (inTwo(pages[i])) {
        for (let k = 0; k < x.length; k++) {
          if (small(x[k])) out.push(letters(x.subarray(k, k + 1)));
          else if (x[k] > 0x80 && k + 1 < x.length) out.push(letters(x.subarray(k, ++k + 1)).padEnd(2, '\0').slice(0, 2));
          else out.push(String.fromCharCode(x[k]));
        }
      } else out.push(letters(x));
      i = end;
    }
    return out.join('');
  }

  // ---------- where things stand ----------

  /** one of the parts in the table's stream: where it is, and how long */
  private part(n: number): [number, number] {
    const i = (this.old ? 0x58 : 154) + 8 * n;
    // (Word 6 and 95 have the same ones up to the 37th, and the endnotes elsewhere)
    if (this.old && (n === 46 || n === 47)) { const at = n === 46 ? 0x1d2 : 0x1da; return [this.b.readUInt32LE(at), this.b.readUInt32LE(at + 4)]; }
    return n < (this.old ? 37 : this.b.readUInt16LE(152)) ? [this.b.readUInt32LE(i), this.b.readUInt32LE(i + 4)] : [0, 0];
  }
  /** how many letters each story has */
  private word(n: number): number { return Math.max(0, this.b.readInt32LE((this.old ? 52 : 76) + 4 * n)); }
  /** a list of the letters from which and to which something holds, with what it is */
  private list(n: number, size: number): Array<{ from: number; to: number; at: number }> {
    const [at, long] = this.part(n);
    const count = at + long > this.t.length ? 0 : Math.floor((long - 4) / (4 + size));
    return orElse(() => Array.from({ length: Math.max(0, count) }, (_, i) => ({ from: this.t.readUInt32LE(at + 4 * i), to: this.t.readUInt32LE(at + 4 * i + 4), at: at + 4 * (count + 1) + size * i })), []);
  }
  private pages(n: number, each: (page: number, from: number, to: number, i: number, count: number) => void): void {
    const { b, old } = this;
    let all = this.list(n, old ? 2 : 4).map((x) => (old ? this.t.readUInt16LE(x.at) : this.t.readUInt32LE(x.at) & 0x3fffff));
    // (Word 6 without the memory for the whole list: the pages follow each other, their number is said)
    if (old && !(b.readUInt16LE(10) & 4)) {
      const [first, count] = [b.readUInt16LE(n === 12 ? 0x18a : 0x18c), b.readUInt16LE(n === 12 ? 0x18e : 0x190)];
      if (first && count > all.length) all = Array.from({ length: count }, (_, i) => first + i);
    }
    for (const no of all) {
      const page = no * 512;
      if (page + 512 > b.length) continue;
      const count = b[page + 511];
      if (count * 4 + 4 > 511) continue;
      for (let i = 0; i < count; i++) orElse(() => each(page, b.readUInt32LE(page + 4 * i), b.readUInt32LE(page + 4 * i + 4), i, count), undefined);
    }
  }
  private byPlace?: Array<Piece & { reach: number }>;
  /** the letters that stand between two places of the file (some twice: what was copied may be there only once) */
  private lettersAt(from: number, to: number): Array<[number, number]> {
    let reach = 0;
    const all = (this.byPlace ??= [...this.pieces].sort((x, y) => x.at - y.at).map((p) => ({ ...p, reach: (reach = Math.max(reach, p.at + (p.to - p.from) * (p.wide ? 2 : 1))) })));
    let lo = 0;
    for (let hi = all.length; lo < hi;) { const m = (lo + hi) >> 1; if (all[m].at <= from) lo = m + 1; else hi = m; }
    while (lo > 0 && all[lo - 1].reach > from) lo--;
    const out: Array<[number, number]> = [];
    for (let i = lo; i < all.length && all[i].at < to; i++) {
      const p = all[i];
      const w = p.wide ? 2 : 1;
      const x = Math.max(p.from, p.from + Math.floor((from - p.at) / w));
      const y = Math.min(p.to, p.from + Math.ceil((to - p.at) / w));
      if (x < y) out.push([x, y]);
    }
    return out;
  }

  private readStyles(): Doc['styles'] {
    const { t, old } = this;
    const [at, long] = this.part(1);
    const head = t.readUInt16LE(at);
    const count = t.readUInt16LE(at + 2);
    const base = t.readUInt16LE(at + 4);
    const out: Doc['styles'] = [];
    for (let i = at + 2 + head, n = 0; n < count && i + 2 <= at + long; n++) {
      const size = t.readUInt16LE(i);
      const s = i + 2;
      i = s + size;
      out.push(size ? orElse(() => {
        const id = t.readUInt16LE(s) & 0xfff;
        const kind = t.readUInt16LE(s + 2) & 15;
        // Word's own styles have numbers, whatever they are called in its language: heading 1 to 9, the title, and the
        // lists that stand further in ("List Bullet 2" to 5, "List Number 2" to 5, "List Continue 2" to 5)
        const level = id >= 1 && id <= 9 ? id : id === 62 ? 1 : undefined;
        const deeper = id >= 54 && id <= 61 ? ((id - 54) % 4) + 1 : id >= 69 && id <= 72 ? id - 68 : 0;
        const its: NonNullable<Doc['styles'][number]> = { based: t.readUInt16LE(s + 2) >> 4, deeper, ...(level ? { level } : {}) };
        // (after its name, each at an even place: how its paragraphs look, how its letters look – a style of letters has only that)
        const named = base + (old ? t[s + base] + 2 : t.readUInt16LE(s + base) * 2 + 4);
        let c = s + named + (named & 1);
        if (kind === 1) {
          const n = t.readUInt16LE(c);
          const own = this.paraOf(t, c + 2, n);
          its.level ??= own.level;
          its.list = own.list;
          its.deep = own.deep;
          its.numbered = own.numbered;
          its.numbering = own.numbering;
          c += 2 + n + (n & 1);
        }
        if ((kind === 1 || kind === 2) && c + 2 < i) its.font = this.lookOf(t, c + 2, Math.min(i, c + 2 + t.readUInt16LE(c))).font;
        return its;
      }, undefined) : undefined);
    }
    return out;
  }
  private styled<K extends 'level' | 'list' | 'deep' | 'font' | 'numbered' | 'numbering'>(style: number, what: K): NonNullable<Doc['styles'][number]>[K] {
    for (let i = 0, s = this.styles[style]; s && i < 10; i++, s = this.styles[s.based]) if (s[what] !== undefined) return s[what];
    return undefined;
  }
  /** the font letters have of their own: said of them, or of their style */
  private fontOf(l: Look): number | undefined { return l.font ?? (l.style === undefined ? undefined : this.styled(l.style, 'font')); }
  private readFonts(): Doc['fonts'] {
    const { t, old } = this;
    const [at, long] = this.part(15);
    const out: Doc['fonts'] = [];
    for (let i = at + (old ? 2 : 4); i < at + long; i += t[i] + 1) {
      const name = old ? t.toString('latin1', i + 6, i + 1 + t[i]) : t.toString('utf16le', i + 40, i + 1 + t[i]);
      out.push({ name: name.replace(/\0.*$/s, ''), letters: t[i + 4] });
    }
    return out;
  }

  private changes(b: Buffer, from: number, to: number, each: Each): void { (this.old ? olderChanges : changes)(b, from, to, each); }
  private lookOf(b: Buffer, from: number, to: number): Look {
    const l: Look = {};
    this.changes(b, from, to, (op, i, n) => {
      if (op === 0x0800) l.deleted = !!(b[i] & 1);
      else if (op === 0x2a48) l.raised = b[i] === 1 ? '^' : b[i] === 2 ? '_' : undefined;
      else if (op === 0x6a09) l.sign = [b.readUInt16LE(i), n < 4 ? b[i + 2] : b.readUInt16LE(i + 2)];
      else if (op === 0x6a03) l.data = b.readUInt32LE(i);
      else if (op === 0x0806) l.form = !!(b[i] & 1);
      else if (op === 0x4a4f) l.font = b.readUInt16LE(i);
      else if (op === 0x4a30) l.style = b.readUInt16LE(i);
    });
    return l;
  }

  /** what a paragraph is: its style, and what was changed on it */
  private paraOf(b: Buffer, at: number, long: number, since?: Buffer): Para {
    const p: Para = { style: b.readUInt16LE(at), cells: 0 };
    let inTable = false;
    const each = (x: Buffer): Each => (op, i, n) => {
      if (op === 0x4600) p.style = x.readUInt16LE(i);
      else if (op === 0x2640) p.level = x[i] < 9 ? x[i] + 1 : undefined;
      else if (op === 0x260a) p.deep = x[i];
      else if (op === 0x460b) p.list = x.readInt16LE(i);
      else if (op === NUMBERED) p.numbered = x[i];
      else if (op === NUMBERING) p.numbering = orElse(() => ({ ...numberingAt(x, i, i + 20, i + n), across: n > 17 && !!x[i + 17] }), undefined);
      // (its look was changed with "track changes" on: what came before is how it was)
      else if (op === 0x2664 && x[i]) { p.list = undefined; p.deep = undefined; p.level = undefined; }
      else if (op === 0x2416) inTable = x[i] === 1;
      else if (op === 0x6649) p.cells = Math.max(0, Math.min(30, x.readInt32LE(i)));
      else if (op === 0x2417) p.rowEnd = x[i] === 1;
      else if (op === 0x244c && x[i]) p.rowEnd = true;
      else if (op === 0x244b && x[i]) p.cellEnd = true;
      else if (op === 0xd608) p.edges = orElse(() => Array.from({ length: x[i] + 1 }, (_, k) => x.readInt16LE(i + 1 + 2 * k)), undefined);
      // (too long for its place: it stands with the pictures)
      else if ((op === 0x6646 || op === 0x6645) && x === b && n === 4) orElse(() => { const from = x.readUInt32LE(i); changes(this.data, from + 2, from + 2 + this.data.readUInt16LE(from), each(this.data)); }, undefined);
    };
    this.changes(b, at + 2, at + long, each(b));
    if (since) orElse(() => this.changes(since, 0, since.length, each(since)), undefined);
    if (inTable && !p.cells) p.cells = 1;
    return p;
  }
  private paraAt(letter: number): Para {
    const l = this.paras;
    let lo = 0;
    for (let hi = l.length; lo < hi;) { const m = (lo + hi) >> 1; if (l[m].from <= letter) lo = m + 1; else hi = m; }
    const x = l[lo - 1];
    const since = this.pieceAt(letter)?.more;
    const plain = { style: 0, cells: 0 };
    if (x && x.to > letter) return orElse(() => this.paraOf(this.b, x.at, x.long, since), plain);
    return since ? orElse(() => this.paraOf(Buffer.alloc(2), 0, 2, since), plain) : plain;
  }
  private pieceAt(letter: number): Piece | undefined {
    const l = this.pieces;
    let lo = 0;
    for (let hi = l.length; lo < hi;) { const m = (lo + hi) >> 1; if (l[m].from <= letter) lo = m + 1; else hi = m; }
    return l[lo - 1];
  }

  // ---------- the text ----------

  read(): Extracted {
    const { t, old } = this;
    // one story after the other: the text, footnotes, page headers, (macros), comments, endnotes, text boxes
    const sizes = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => this.word(n));
    const starts = sizes.map((_, i) => sizes.slice(0, i).reduce((x, y) => x + y, 0));
    const [main, foot, head, , talk, end, box, headBox] = starts;

    // what the fields are: their names in the text are those of the language Word was in
    for (const [n, from] of [[16, main], [17, head], [18, foot], [19, talk], [48, end], [57, box], [59, headBox]] as const) for (const x of this.list(n, 2)) if ((t[x.at] & 31) === 19) this.kinds.set(from + x.from, t[x.at + 1]);

    /** a story's text, from one of its letters to another (its numbers are its own: a note in a list does not end it) */
    const words = (from: number, to: number, by = '\n'): string => {
      const was = this.counts;
      this.counts = { levels: [], how: [] };
      try { return this.blocks(from, to).join(by).trim(); } finally { this.counts = was; }
    };
    const note = (refs: number, texts: number, size: number, story: number): void => {
      const its = this.list(texts, 0);
      this.list(refs, size).forEach((r, i) => {
        const x = its[i];
        if (x) this.beside.set(main + r.from, () => {
          const said = words(story + x.from, story + x.to, ' ');
          return said ? `[^${this.notes.push(said)}]` : '';
        });
      });
    };
    note(2, 3, 2, foot);
    note(46, 47, 2, end);
    // comments, with who wrote them
    const people: string[] = [];
    const [who, long] = this.part(36);
    orElse(() => {
      for (let i = who; i + 2 <= who + long;) {
        const n = old ? t[i] : t.readUInt16LE(i) * 2;
        i += old ? 1 : 2;
        people.push(old ? lettersOf(this.usual)(t.subarray(i, i + n)) : t.toString('utf16le', i, i + n));
        i += n;
      }
    }, undefined);
    const talks = this.list(5, 0);
    this.list(4, old ? 20 : 30).forEach((r, i) => {
      const x = talks[i];
      const by = people[t.readUInt16LE(r.at + (old ? 10 : 20))]?.trim();
      if (x) this.beside.set(main + r.from, () => { const said = words(talk + x.from, talk + x.to, ' '); return said ? ` [comment${by ? ` by ${by}` : ''}: ${said}]` : ''; });
    });
    // what is drawn: pictures, and boxes with a text of their own
    const shapes = orElse(() => drawings(t, ...this.part(50)), new Map<number, Shape>());
    const boxes = new Map<number, [number, number]>();
    const told = new Set<number>();
    for (const [texts, story, places, from] of [[56, box, 40, main], [58, headBox, 41, head]] as const) {
      // (the last one is there to end the list)
      for (const x of this.list(texts, 22)) { const id = t.readUInt32LE(x.at + 14); if (id && !boxes.has(id)) boxes.set(id, [story + x.from, story + x.to]); }
      for (const x of this.list(places, 26)) {
        const id = t.readUInt32LE(x.at);
        this.beside.set(from + x.from, () => this.drawn(id, shapes, boxes, told, words));
      }
    }

    const body = this.blocks(main, main + sizes[0]);
    if (old) for (const [from, long] of [[box, sizes[6]], [headBox, sizes[7]]]) { const said = long ? words(from, from + long) : ''; if (said) body.push(said); }
    // (a box nothing in the text holds on to)
    for (const [id, [from, to]] of boxes) if (!told.has(id) && from < headBox) { const said = words(from, to); if (said) body.push(said); }
    const edges: string[] = [];
    // (the first six are the lines between the text and its notes; then six for each part of the document. Word 6 and 95
    // have only those that are used, and say elsewhere which ones)
    this.list(11, 0).forEach((x, i) => {
      if ((i < 6 && !old) || x.to <= x.from) return;
      const said = words(head + x.from, head + x.to, ' / ').replace(/\s*\n\s*/g, ' / ').trim();
      const which = old ? 'Page header or footer' : [0, 1, 4].includes((i - 6) % 6) ? 'Page header' : 'Page footer';
      if (/\p{L}/u.test(said) && !edges.some((e) => e.endsWith(`: ${said}`))) edges.push(`${which}: ${said}`);
    });
    const out = [...(edges.length ? [edges.join('\n')] : []), ...body, ...(this.notes.length ? [this.notes.map((n, i) => `[^${i + 1}]: ${n}`).join('\n')] : [])];
    return { text: joined(out), ...(this.pictures ? { pictures: this.pictures } : {}) };
  }

  private drawn(id: number, shapes: Map<number, Shape>, boxes: Map<number, [number, number]>, told: Set<number>, words: (from: number, to: number) => string): string {
    let out = '';
    // (a group: what is in it, one after the other)
    for (const one of [id, ...(shapes.get(id)?.holds ?? [])]) {
      const s = shapes.get(one);
      const box = boxes.get(one);
      // (a frame with an equation in it has the equation's picture, too)
      if (s?.picture && !box) out += this.seen(s);
      else if (s?.words) out += `\n${s.words}\n`;
      if (box && !told.has(one)) { told.add(one); const said = words(...box); if (said) out += `\n${said}\n`; }
    }
    return out;
  }

  /** a story's paragraphs and tables */
  private blocks(from: number, last: number): string[] {
    const to = Math.min(last, this.text.length);
    const level = (): Level => ({ out: [], listed: false, cells: [], rows: [], counts: [] });
    const open: Level[] = [level()];
    const close = (): void => {
      const l = open.pop()!;
      const last = l.out.join('\n');
      if (l.cells.length || last) l.rows.push({ cells: [...l.cells, ...(last ? [last] : [])] });
      const rows = wide(l.rows);
      const up = open.at(-1)!;
      up.listed = false;
      // (a table in a cell of another one: its rows on lines, Markdown has no such thing)
      if (rows.length) up.out.push(open.length > 1 ? rows.map((r) => r.join(', ')).join('\n') : table(rows));
    };
    const fields: Field[] = [];
    for (let i = from; i < to;) {
      let end = i;
      for (; end < to; end++) {
        const c = this.text.charCodeAt(end);
        if (c === 13 || c === 7 || (c === 12 && this.ends.has(end))) break;
      }
      const p = this.paraAt(Math.min(end, to - 1));
      const cells = p.cells;
      const rowEnd = p.rowEnd && (cells > 1 || this.text.charCodeAt(end) === 7);
      const cellEnd = !rowEnd && (p.cellEnd || (this.text.charCodeAt(end) === 7 && cells <= 1));
      while (open.length - 1 > cells) close();
      while (open.length - 1 < cells) open.push(level());
      const l = open.at(-1)!;
      if (rowEnd) {
        l.rows.push({ cells: l.cells, ...(p.edges ? { edges: p.edges } : {}) });
        l.cells = [];
        l.out = [];
        l.listed = false;
      } else {
        this.paragraph(l, p, this.inline(i, end, fields, p.style), i, end);
        if (cellEnd && cells) { l.cells.push(l.out.join('\n')); l.out = []; l.listed = false; }
      }
      i = end + 1;
    }
    while (open.length > 1) close();
    return open[0].out;
  }

  private paragraph(l: Level, p: Para, t: string, at: number, end: number): void {
    const h = p.level ?? this.styled(p.style, 'level');
    const list = p.list ?? this.styled(p.style, 'list');
    const no = this.old ? this.olderMark(p, at, end, l) : list ? this.lists.mark(list, p.deep ?? this.styled(p.style, 'deep') ?? 0) : undefined;
    if (!t.trim()) return;
    if (h) { l.out.push(`${'#'.repeat(Math.min(6, h))} ${no && !no.bullet ? `${no.text} ` : ''}${t.trim().replace(/\s*\n\s*/g, ' ')}`); l.listed = false; return; }
    if (no) {
      const mark = `${'  '.repeat(no.level + (this.styles[p.style]?.deeper ?? 0))}${no.text} `;
      const line = mark + t.trim().replace(/\n/g, `\n${' '.repeat(mark.length)}`);
      if (l.listed) l.out[l.out.length - 1] += `\n${line}`;
      else l.out.push(line);
      l.listed = true;
      return;
    }
    l.out.push(t.replace(/^\n+|\n+$/g, ''));
    l.listed = false;
  }

  /** Word 6 and 95 say with each paragraph how it is numbered, and count on as long as one follows the other */
  private olderMark(p: Para, at: number, end: number, table: Level): { text: string; bullet: boolean; level: number } | undefined {
    // 1 to 9: chapters in levels, 10: a number, 11: a bullet, 12: none, and the next one goes on
    const kind = p.numbered ?? this.styled(p.style, 'numbered') ?? 0;
    if (kind === 12) return undefined;
    if (kind !== 10 || p.cells) this.counts.list = undefined;
    if (!kind || kind > 11) return undefined;
    const own = p.numbering ?? this.styled(p.style, 'numbering');
    // (in a table each column has its own numbers, and a cell without one does not end them; chapters go through all)
    const c = p.cells && (own || kind > 9) ? table.counts[own?.across ? 0 : table.cells.length + 1] ??= { levels: [], how: [] } : this.counts;
    if (kind !== 10) c.list = undefined;
    if (kind === 11) return { text: '-', bullet: true, level: 0 };
    const said = (x: Numbering, n: number): string => {
      const letters = lettersOf(LETTERS[this.fonts[x.font]?.letters] ?? ([2, undefined].includes(this.alphabets[end]) ? this.usual : this.alphabets[end]));
      return letters(x.before) + (x.format === 255 ? '' : numberAs(n, NUMBERS[x.format] ?? 'decimal')) + letters(x.after);
    };
    if (kind === 10) {
      const how = own ?? PLAIN;
      c.list = c.list === undefined ? how.start : c.list + 1;
      const text = said(how, c.list).trim();
      return text ? { text, bullet: false, level: 0 } : undefined;
    }
    const levels = this.outlines.find((x) => x.to > at)?.levels ?? [];
    // (the levels over it: as the paragraphs of that level said it, or as the section does)
    const how = (l: number): Numbering | undefined => (l === kind - 1 ? own : c.how[l]) ?? levels[l];
    c.how[kind - 1] = own;
    c.levels.length = Math.min(c.levels.length, kind);
    for (let l = 0; l < kind - 1; l++) c.levels[l] ??= how(l)?.start ?? 1;
    c.levels[kind - 1] = c.levels[kind - 1] === undefined ? (how(kind - 1)?.start ?? 1) : c.levels[kind - 1] + 1;
    let text = '';
    for (let l = kind - 1; l >= 0; l--) {
      const x = how(l);
      if (!x) break;
      text = said(x, c.levels[l]) + text;
      if (!x.prev) break;
    }
    return text.trim() ? { text: text.trim(), bullet: false, level: kind - 1 } : undefined;
  }

  /** the letters of a paragraph, with what belongs to them */
  private inline(from: number, to: number, fields: Field[], style: number): string {
    let out = '';
    const add = (s: string): void => {
      const f = fields.at(-1);
      if (f && !f.result) { f.code += s; return; }
      for (const x of fields) if (!x.result) return; // (in the words of a command that has another one in it)
      out += s;
      for (const x of fields) x.said += s;
    };
    let k = 0;
    for (let hi = this.looks.length; k < hi;) { const m = (k + hi) >> 1; if (this.looks[m].to <= from) k = m + 1; else hi = m; }
    for (let i = from; i < to;) {
      while (k < this.looks.length && this.looks[k].to <= i) k++;
      const run = this.looks[k];
      const on = run && run.from <= i ? run : undefined;
      const stop = Math.min(to, on ? on.to : run ? run.from : to);
      const look = on?.look ?? {};
      if (look.deleted) { i = stop; continue; }
      let plain = i;
      // raised or lowered: 10⁶ is not 106
      const put = (s: string): void => { add(look.raised && out.trim() && /^[\p{L}\p{N}+\-–]/u.test(s) ? look.raised + s : s); };
      const upTo = (n: number): void => { if (n > plain) put(this.text.slice(plain, n)); };
      for (; i < stop; i++) {
        const c = this.text.charCodeAt(i);
        const own = this.beside.get(i);
        if (c >= 32 && !own && !(c === 40 && look.sign) && !(c >= 0xf020 && c <= 0xf0ff)) continue;
        upTo(i);
        plain = i + 1;
        if (own) {
          // (a sign of the person's own before a note stays)
          if (c >= 32 && !(c === 40 && look.sign)) add(this.text[i]);
          this.beside.delete(i); // (said once)
          add(own());
          continue;
        }
        if (c === 40 && look.sign) put(sign(this.fonts[look.sign[0]]?.name ?? '', look.sign[1]));
        else if (c >= 0xf020) put(sign(this.fonts[this.fontOf(look) ?? this.styled(style, 'font') ?? 0]?.name ?? '', c));
        else if (c === 9) add('\t');
        else if (c === 11 || c === 12 || c === 14) add('\n');
        else if (c === 30) add('-');
        else if (c === 1) { if (look.form) { const f = fields.at(-1); if (f) f.form = orElse(() => this.formAt(look.data ?? 0), undefined); } else add(this.picture(look.data)); } else if (c === 19) fields.push({ code: '', said: '', result: false, kind: this.kinds.get(i) });
        else if (c === 20) { const f = fields.at(-1); if (f) f.result = true; } else if (c === 21) {
          const f = fields.pop();
          if (!f) continue;
          if (f.form?.ticked !== undefined || f.kind === 71 || /^\s*FORMCHECKBOX/.test(f.code)) add(f.form?.ticked ? '☒' : '☐');
          else if (f.form?.chosen && !f.said.trim()) add(f.form.chosen);
          const [, quoted, bare] = (f.kind === 88 || /^\s*HYPERLINK\s/i.test(f.code) ? /^\s*\S+\s+(?:"([^"]+)"|([^\s"\\]\S*))/.exec(f.code) : null) ?? [];
          const address = quoted ?? bare;
          if (address && /^\w[\w+.-]+:/.test(address) && f.said.trim() && !f.said.includes(address)) add(` (${address})`);
        }
      }
      upTo(stop);
    }
    return out;
  }

  /** what stands in the line like a letter: a picture, or a drawing without one (a line across the page, words drawn as art) */
  private picture(at: number | undefined): string {
    const s = orElse<Shape>(() => {
      const d = this.data;
      const how = d.readUInt16LE(at! + 6);
      if (how !== 0x64 && how !== 0x66) return { picture: true, holds: [] }; // (as the first Word versions had them)
      // (where it came from stands before it when it is linked)
      const from = at! + d.readUInt16LE(at! + 4);
      const its: Shape = { picture: false, holds: [] };
      records(d, how === 0x66 ? from + 1 + d[from] : from, at! + d.readUInt32LE(at!), (kind, count, i) => {
        if (kind === 0xf00b) Object.assign(its, shapeOf(d, i, count), { picture: false });
        else if (kind === 0xf007 || (kind > 0xf017 && kind < 0xf118)) its.picture = true;
      });
      return its;
    }, { picture: true, holds: [] });
    return s.picture ? this.seen(s) : s.words ?? '';
  }
  private seen(s: Shape): string {
    this.pictures++;
    return `[picture${s.about ? `: ${s.about.replace(/\s+/g, ' ').slice(0, 200)}` : ''}]`;
  }

  /** a field of a form: is its box ticked, what was chosen from its list */
  private formAt(at: number): { ticked?: boolean; chosen?: string } {
    const d = this.data;
    const from = at + d.readUInt16LE(at + 4);
    // (a link has something there, too)
    if (d.readUInt32LE(from) !== 0xffffffff) return {};
    const bits = d.readUInt16LE(from + 4);
    const kind = bits & 3;
    if (kind !== 1 && kind !== 2) return {};
    // (each text of it: how long it is, its letters, two bytes of nothing)
    const after = (i: number): number => i + 2 + d.readUInt16LE(i) * 2 + 2;
    let i = after(from + 10);
    const now = (bits >> 2) & 31;
    // (never touched: as the form was made)
    const value = now === 25 ? d.readUInt16LE(i) : now;
    if (kind === 1) return { ticked: value === 1 };
    i += 2;
    for (let k = 0; k < 5; k++) i = after(i);
    if (d.readUInt16LE(i) !== 0xffff || value >= d.readUInt16LE(i + 2)) return {};
    i += 6;
    for (let k = 0; k < value; k++) i += 2 + d.readUInt16LE(i) * 2;
    return { chosen: d.toString('utf16le', i + 2, i + 2 + d.readUInt16LE(i) * 2) };
  }
}

/** `kind`: which one it is, whatever its name */
interface Field { code: string; said: string; result: boolean; kind?: number; form?: { ticked?: boolean; chosen?: string } }

/** what Word 6 and 95 say of a numbering; its words stand elsewhere */
function numberingAt(b: Buffer, i: number, text: number, end: number): Numbering {
  const said = (from: number, n: number): Buffer => b.subarray(Math.min(from, end), Math.min(from + n, end));
  return { format: b[i], before: said(text, b[i + 1]), after: said(text + b[i + 1], b[i + 2]), prev: !!(b[i + 3] & 4), start: b.readUInt16LE(i + 10), font: b.readUInt16LE(i + 6) };
}
/** a number nothing is said of */
const PLAIN: Numbering = { format: 0, before: Buffer.alloc(0), after: Buffer.from('.'), start: 1, prev: false, font: 0 };
/** an alphabet with letters of two bytes */
const inTwo = (page: number): boolean => page === 932 || page === 936 || page === 949 || page === 950;

const LATIN = lettersOf(1252);
/** which letters a font has, by the number of its alphabet: Chinese, Greek, Turkish, Hebrew, Arabic, Baltic, Russian, Thai, those of Central Europe */
const LETTERS: Record<number, number> = { 77: 10_000, 128: 932, 129: 949, 134: 936, 136: 950, 161: 1253, 162: 1254, 163: 1258, 177: 1255, 178: 1256, 186: 1257, 204: 1251, 222: 874, 238: 1250 };
/** and which ones a language had in the Windows of that time */
const PAGES: Record<number, number> = { 0x1f: 1254, 0x19: 1251, 0x22: 1251, 0x02: 1251, 0x23: 1251, 0x15: 1250, 0x05: 1250, 0x0e: 1250, 0x18: 1250, 0x1b: 1250, 0x24: 1250, 0x1a: 1250, 0x08: 1253, 0x0d: 1255, 0x01: 1256, 0x25: 1257, 0x26: 1257, 0x27: 1257, 0x1e: 874, 0x2a: 1258, 0x11: 932, 0x12: 949, 0x04: 936 };

/** the rows of a table with its columns under each other: a cell that is as wide as two of another row has an empty one after it */
function wide(rows: Array<{ cells: string[]; edges?: number[] }>): string[][] {
  const lines: number[] = [];
  for (const r of rows) for (const e of r.edges ?? []) if (lines.length <= 300 && !lines.some((l) => Math.abs(l - e) < 30)) lines.push(e);
  if (lines.length > 300) return rows.map((r) => r.cells); // (no table is like that)
  lines.sort((x, y) => x - y);
  const place = (e: number): number => lines.findIndex((l) => Math.abs(l - e) < 30);
  return rows.map((r) => {
    if (r.edges?.length !== r.cells.length + 1) return r.cells;
    const from = place(r.edges[0]);
    return [...Array<string>(Math.max(0, from)).fill(''), ...r.cells.flatMap((c, i) => [c, ...Array<string>(Math.max(0, Math.min(60, place(r.edges![i + 1]) - place(r.edges![i]) - 1))).fill('')])];
  });
}

// ---------- lists ----------

/** `under`: it begins again only after a level before this one (undefined: after every level over it) */
interface Kind { levels: Array<{ start: number; format: number; legal: boolean; under?: number; text: string }>; counts: Array<number | undefined> }

/** the names Word's kinds of numbers have in a .docx */
const NUMBERS: Record<number, string> = { 1: 'upperRoman', 2: 'lowerRoman', 3: 'upperLetter', 4: 'lowerLetter', 22: 'decimalZero' };

class Lists {
  private readonly kinds = new Map<number, Kind>();
  private readonly uses: Array<{ kind?: Kind; own: Map<number, { start?: number; level?: Kind['levels'][number] }>; begun: Set<number> }> = [];

  constructor(private readonly t: Buffer, [at, long]: [number, number], [useAt, useLong]: [number, number]) {
    orElse(() => {
      if (!long) return;
      const n = t.readUInt16LE(at);
      let i = at + 2 + 28 * n;
      for (let k = 0; k < n; k++) {
        const one = at + 2 + 28 * k;
        const kind: Kind = { levels: [], counts: [] };
        for (let l = 0; l < (t[one + 26] & 1 ? 1 : 9); l++) { const x = this.level(i); kind.levels.push(x.level); i = x.end; }
        this.kinds.set(t.readInt32LE(one), kind);
      }
    }, undefined);
    orElse(() => {
      if (!useLong) return;
      const n = t.readUInt32LE(useAt);
      let i = useAt + 4 + 16 * n;
      for (let k = 0; k < n; k++) {
        const one = useAt + 4 + 16 * k;
        const use = { kind: this.kinds.get(t.readInt32LE(one)), own: new Map<number, { start?: number; level?: Kind['levels'][number] }>(), begun: new Set<number>() };
        this.uses.push(use);
        i += 4;
        for (let c = t[one + 12]; c > 0; c--) {
          const how = t.readUInt32LE(i + 4);
          const its: { start?: number; level?: Kind['levels'][number] } = how & 0x10 ? { start: t.readUInt32LE(i) } : {};
          i += 8;
          if (how & 0x20) { const x = this.level(i); its.level = x.level; if (its.start !== undefined) its.start = x.level.start; i = x.end; }
          use.own.set(how & 15, its);
        }
      }
    }, undefined);
  }

  private level(i: number): { level: Kind['levels'][number]; end: number } {
    const { t } = this;
    const from = i + 28 + t[i + 24] + t[i + 25];
    const n = t.readUInt16LE(from);
    return { level: { start: t.readUInt32LE(i), format: t[i + 4], legal: !!(t[i + 5] & 4), ...(t[i + 5] & 8 ? { under: t[i + 26] } : {}), text: t.toString('utf16le', from + 2, from + 2 + n * 2) }, end: from + 2 + n * 2 };
  }

  /** the number or bullet before a paragraph, and how far in it stands */
  mark(list: number, level: number): { text: string; bullet: boolean; level: number } | undefined {
    if (list < 0 || list > 0x7ff) return undefined;
    const use = this.uses[list - 1];
    const defOf = (l: number): Kind['levels'][number] | undefined => use?.own.get(l)?.level ?? use?.kind?.levels[l];
    const def = defOf(level);
    if (!use?.kind || !def) return { text: '-', bullet: true, level };
    const startOf = (l: number): number => use.own.get(l)?.start ?? defOf(l)?.start ?? 1;
    const c = use.kind.counts;
    const anew = !use.begun.has(level) && use.own.get(level)?.start !== undefined;
    use.begun.add(level);
    for (let l = level + 1; l < c.length; l++) if (level < (defOf(l)?.under ?? 9)) c[l] = undefined;
    for (let l = 0; l < level; l++) c[l] ??= startOf(l);
    const was = c[level];
    c[level] = was === undefined || anew ? startOf(level) : was + 1;
    if (def.format === 23 || def.format === 255) return { text: '-', bullet: true, level };
    const text = def.text.replace(/[\0-\x08]/g, (x) => { const l = x.charCodeAt(0); return numberAs(c[l] ?? 1, def.legal ? 'decimal' : NUMBERS[defOf(l)?.format ?? 0] ?? 'decimal'); }).trim();
    return text ? { text, bullet: false, level } : undefined;
  }
}

// ---------- drawings ----------

interface Shape { picture?: boolean; about?: string; /** drawn as art */ words?: string; holds: number[] }

/** what is in a drawing, one record after the other; those that hold others are gone into */
function records(b: Buffer, from: number, to: number, each: (kind: number, count: number, at: number, end: number) => void): void {
  for (let i = from; i + 8 <= to;) {
    const head = b.readUInt16LE(i);
    const kind = b.readUInt16LE(i + 2);
    const end = i + 8 + b.readUInt32LE(i + 4);
    if (kind < 0xf000 || end > to + 8) return;
    each(kind, head >> 4, i + 8, end);
    i = (head & 15) === 15 ? i + 8 : end;
  }
}
/** a shape's properties: is there a picture in it, what was said about it for those who do not see it, its words */
function shapeOf(b: Buffer, at: number, count: number): Omit<Shape, 'holds'> {
  const s: Omit<Shape, 'holds'> = {};
  let more = at + 6 * count;
  for (let k = 0; k < count; k++) {
    const id = b.readUInt16LE(at + 6 * k);
    const v = b.readUInt32LE(at + 6 * k + 2);
    const what = id & 0x3fff;
    if (what === 0x104 && v) s.picture = true;
    if (!(id & 0x8000)) continue;
    // (texts stand after the properties, in their order)
    const text = (): string | undefined => b.toString('utf16le', more, more + v).replace(/\0.*$/s, '').trim() || undefined;
    if (what === 0x381) s.about = text();
    if (what === 0xc0) s.words = text();
    more += v;
  }
  return s;
}
function drawings(t: Buffer, at: number, long: number): Map<number, Shape> {
  const out = new Map<number, Shape>();
  if (!long) return out;
  const to = at + long;
  let i = at;
  // (first what all drawings share, then the ones of the text and of the page headers, each after a byte that says which)
  i += 8 + t.readUInt32LE(i + 4);
  while (i + 9 <= to) {
    const end = i + 9 + t.readUInt32LE(i + 5);
    let id = 0;
    const groups: Array<{ id: number; end: number }> = [];
    let fresh = 0;
    records(t, i + 1, end, (kind, count, from, stop) => {
      while (groups.length && from > groups.at(-1)!.end) groups.pop();
      if (kind === 0xf003) { groups.push({ id: 0, end: stop }); fresh = 1; } else if (kind === 0xf00a) {
        id = t.readUInt32LE(from);
        out.set(id, { holds: [] });
        // the first one in a group is the group
        if (fresh) { groups.at(-1)!.id = id; fresh = 0; if (groups.length > 2) out.get(groups[1].id)?.holds.push(id); } else if (groups.length > 1) out.get(groups[1].id)?.holds.push(id);
      } else if (kind === 0xf00b) Object.assign(out.get(id) ?? {}, orElse(() => shapeOf(t, from, count), {}));
    });
    i = end;
  }
  return out;
}

