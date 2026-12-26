/**
 * The text of an old Excel file (.xls: Excel 97 to 2003, and the older ones), in the same form as of an .xlsx: every
 * sheet's rows under the names of its columns, its formulas and its comments. The file is a row of records: a number that
 * says what it is, its length, and what is in it.
 */
import { createHash } from 'node:crypto';
import { orElse, type Compound } from './compound.js';
import { BUILT_IN, DAMAGED, FileProblem, LOCKED, arrayText, broken, colName, plural, rowLine, joined, sheetText, showNumber, shownAs, tableText, type Extracted, type Shown } from './office.js';
import { ERRORS, before, formulaText, type Names } from './xls-formula.js';

const BOF = 0x809;
const EOF = 0x0a;
const CONTINUE = 0x3c;

/** an Excel file from before 1993: its records, not packed in anything */
export const isBareXls = (b: Uint8Array): boolean => b[0] === 0x09 && [0, 2, 4].includes(b[1]) && b[2] >= 4 && b[2] <= 8 && b[3] === 0;

interface Rec { op: number; at: number; end: number; data: Buffer }

/** the record at a place; undefined at the end */
function record(b: Buffer, at: number): Rec | undefined {
  if (at + 4 > b.length) return undefined;
  const end = at + 4 + b.readUInt16LE(at + 2);
  if (end > b.length) throw new FileProblem(DAMAGED);
  return { op: b.readUInt16LE(at), at, end, data: b.subarray(at + 4, end) };
}

/** does a part of the file begin with the record at this place? */
const begins = (b: Buffer, at: number): boolean => { const op = at + 4 <= b.length ? b.readUInt16LE(at) : 0; return (op & 0xf0ff) === 0x09 && op <= BOF; };
/** the record after this one; behind the end of the last part may stand anything (what a disk or another program left there) */
const after = (b: Buffer, r: Rec, deep: number): Rec | undefined => (deep || begins(b, r.end) ? record(b, r.end) : undefined);

/** what is in a record and the ones that go on with it: a text can be cut anywhere, and says anew then how it is written */
class Long {
  private n = 0;
  private i = 0;
  constructor(private readonly parts: Buffer[]) {}
  static at(b: Buffer, r: Rec): { long: Long; parts: Buffer[]; end: number } {
    const parts = [r.data];
    let { end } = r;
    for (let x = record(b, end); x?.op === CONTINUE; x = record(b, end)) { parts.push(x.data); end = x.end; }
    return { long: new Long(parts), parts, end };
  }
  get done(): boolean { this.turn(); return this.n >= this.parts.length; }
  private turn(): void { while (this.n < this.parts.length && this.i >= this.parts[this.n].length) { this.n++; this.i = 0; } }
  u8(): number { this.turn(); if (this.n >= this.parts.length) throw new RangeError('end'); return this.parts[this.n][this.i++]; }
  u16(): number { return this.u8() | (this.u8() << 8); }
  u32(): number { return this.u16() + this.u16() * 65_536; }
  skip(n: number): void {
    for (let left = n; left > 0;) {
      this.turn();
      if (this.n >= this.parts.length) throw new RangeError('end');
      const some = Math.min(left, this.parts[this.n].length - this.i);
      this.i += some;
      left -= some;
    }
  }
  chars(n: number, wide: boolean): string {
    let out = '';
    for (let left = n; left > 0;) {
      // (what comes in the next record starts with how its letters are written)
      if (this.i >= (this.parts[this.n]?.length ?? 0)) wide = !!(this.u8() & 1);
      const p = this.parts[this.n];
      if (!p) throw new RangeError('end');
      const some = Math.min(left, Math.floor((p.length - this.i) / (wide ? 2 : 1)));
      if (some <= 0) { if (p.length - this.i > 0) { this.i = p.length; continue; } throw new RangeError('end'); }
      out += p.toString(wide ? 'utf16le' : 'latin1', this.i, this.i += wide ? some * 2 : some);
      left -= some;
    }
    return out;
  }
}

/** how the letters of an older file are written, by the number of its table of letters */
export function lettersOf(page: number): (b: Uint8Array) => string {
  const name = page >= 1250 && page <= 1258 ? `windows-${page}` : ({ 874: 'windows-874', 866: 'ibm866', 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 10_000: 'macintosh', 32_768: 'macintosh' } as Record<number, string>)[page] ?? 'windows-1252';
  // (Node 20 and some of 22 take the Western table for ISO 8859-1, which has nothing at 0x80 to 0x9f: no €, no “ ”)
  if (name === 'windows-1252') return (b) => Buffer.from(b).toString('latin1').replace(/[\x80-\x9f]/g, (c) => WESTERN[c.charCodeAt(0) - 0x80]);
  const d = new TextDecoder(name);
  return (b) => d.decode(b);
}
const WESTERN = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';

// ---------- a password that is none ----------

/** what Excel itself takes when only the workbook's structure is protected: such a file opens there without a question */
const NOBODYS = Buffer.from('VelvetSweatshop', 'utf16le');
const MIXED = { proof: 0x9a0ab359, with: Buffer.from('3c5bd417f01f2813f04bb403c473a420', 'hex') };

function rc4(key: Buffer): (b: Buffer) => void {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) & 255; [s[i], s[j]] = [s[j], s[i]]; }
  let i = 0;
  let j = 0;
  return (b) => { for (let k = 0; k < b.length; k++) { i = (i + 1) & 255; const a = s[i]; j = (j + a) & 255; const c = s[j]; s[i] = c; s[j] = a; b[k] ^= s[(a + c) & 255]; } };
}

/** the file without its lock, when it opens with Excel's own word; a password is asked for otherwise */
function unlocked(b: Buffer, lock: Rec): Buffer {
  const hash = (kind: string, ...parts: Buffer[]): Buffer => createHash(kind).update(Buffer.concat(parts)).digest();
  const no = (n: number): Buffer => { const x = Buffer.alloc(4); x.writeUInt32LE(n); return x; };
  const d = lock.data;
  // (Excel 5 and 95 only mixed the bytes with those of the word)
  if (d.length === 4 || (d.length === 6 && !d.readUInt16LE(0))) {
    if (d.readUInt32LE(d.length - 4) !== MIXED.proof) throw new FileProblem(LOCKED);
    return open((r, out) => { for (let i = 0, n = r.end - 4 - r.at; i < n; i++) { const x = b[r.at + 4 + i]; out[r.at + 4 + i] = (((x << 3) | (x >> 5)) & 255) ^ MIXED.with[(r.at + 4 + i + n) & 15]; } });
  }
  let keyOf: ((block: number) => Buffer) | undefined;
  let proof: Buffer | undefined;
  let its: Buffer | undefined;
  let kind = 'md5';
  if (d.readUInt16LE(0) === 1 && d.readUInt16LE(2) === 1) {
    const five = hash('md5', NOBODYS).subarray(0, 5);
    const salt = d.subarray(6, 22);
    const base = hash('md5', ...Array.from({ length: 16 }, () => [five, salt]).flat()).subarray(0, 5);
    keyOf = (n) => hash('md5', base, no(n));
    [proof, its] = [d.subarray(22, 38), d.subarray(38, 54)];
  } else if (d.readUInt16LE(0) === 1 && d.readUInt16LE(4) === 2) {
    const head = d.readUInt32LE(10);
    const bits = d.readUInt32LE(14 + 16) || 40;
    const at = 14 + head;
    const base = hash('sha1', d.subarray(at + 4, at + 20), NOBODYS);
    kind = 'sha1';
    keyOf = (n) => { const k = hash('sha1', base, no(n)).subarray(0, bits / 8); return bits === 40 ? Buffer.concat([k], 16) : k; };
    [proof, its] = [d.subarray(at + 20, at + 36), d.subarray(at + 40, at + 60)];
  }
  if (!keyOf || !proof || !its) throw new FileProblem(LOCKED);
  const test = Buffer.concat([proof, its]);
  rc4(keyOf(0))(test);
  if (!hash(kind, test.subarray(0, 16)).equals(test.subarray(16))) throw new FileProblem(LOCKED);
  // every 1024 bytes have a key of their own
  const all = Buffer.from(b);
  for (let at = 0; at < b.length; at += 1024) rc4(keyOf(at / 1024))(all.subarray(at, at + 1024));
  return open((r, out) => { all.copy(out, r.at + 4, r.at + 4, r.end); });

  /** the file with what is in its records made readable: what a record is and how long it is always was, and some in full */
  function open(read: (r: Rec, out: Buffer) => void): Buffer {
    const out = Buffer.from(b);
    let deep = 0;
    for (let r = record(b, 0); r; r = after(b, r, deep)) {
      if (begins(b, r.at)) deep++;
      else if (r.op === EOF) deep--;
      if ([BOF, lock.op, 0xe1, 0x138, 0x194, 0x195].includes(r.op)) continue;
      read(r, out);
      if (r.op === 0x85) b.copy(out, r.at + 4, r.at + 4, r.at + 8);
    }
    return out;
  }
}

// ---------- the sheets ----------

const NAMED = ['Consolidate_Area', 'Auto_Open', 'Auto_Close', 'Extract', 'Database', 'Criteria', 'Print_Area', 'Print_Titles', 'Recorder', 'Data_Form', 'Auto_Activate', 'Auto_Deactivate', 'Sheet_Title', '_FilterDatabase'];

/** a number packed in 30 bits */
const packed = (n: number): number => {
  const d = Buffer.alloc(8);
  d.writeUInt32LE((n & 0xfffffffc) >>> 0, 4);
  const v = n & 2 ? n >> 2 : d.readDoubleLE(0);
  return n & 1 ? v / 100 : v;
};

export function xlsText(f: Compound, max: number): Extracted {
  const b = f.stream('Workbook') ?? f.stream('Book');
  if (!b) throw new FileProblem('it has no sheets in it – is it really an Excel file?');
  return broken(() => sheetsOf(b, max));
}
export const bareXlsText = (b: Buffer, max: number): Extracted => broken(() => sheetsOf(b, max));

function sheetsOf(file: Buffer, max: number): Extracted {
  let b = file;
  const first = record(b, 0);
  if (!first || (first.op & 0xf0ff) !== 0x09) throw new FileProblem(DAMAGED);
  // 8: Excel 97 and later; 5: Excel 5 and 95; 2, 3, 4: before, one sheet and nothing around it
  const version = first.op === BOF ? (first.data.readUInt16LE(0) >= 0x600 ? 8 : 5) : first.op === 0x09 ? 2 : first.op === 0x209 ? 3 : 4;
  let letters = lettersOf(1252);
  /** a text that begins at a place of a record, with its length before it (in one byte or two) */
  const textAt = (d: Buffer, at: number, short = false): string => {
    const n = short ? d.readUInt8(at) : d.readUInt16LE(at);
    const from = at + (short ? 1 : 2);
    if (version < 8) return letters(d.subarray(from, from + n));
    return d.readUInt8(from) & 1 ? d.toString('utf16le', from + 1, from + 1 + n * 2) : d.toString('latin1', from + 1, from + 1 + n);
  };

  // what is said once for all sheets
  const sheets: Array<{ name: string; at: number; hidden: boolean; kind: number }> = [];
  const strings: string[] = [];
  /** how the cells look: the formats by their numbers, and which one each look has */
  const all = { codes: new Map<number, Shown>(), formats: [] as number[] };
  let look = all;
  const names: string[] = [];
  const books: Array<{ own: boolean; file: string; sheets: string[]; names: string[] }> = [];
  const places: Array<[number, number, number]> = [];
  let from1904 = false;
  /** where the parts begin: what is said for all, then the sheets */
  const parts: Rec[] = [];
  /** Excel 4 could keep several sheets in one file, too: they stand in the part for all, each with its own cells' looks */
  const bound = version === 4 && first.data.readUInt16LE(2) === 0x100;
  const looks = new Map<number, typeof all>();
  let called = '';
  let deep = 0;
  for (let r: Rec | undefined = first; r; r = after(b, r, deep)) {
    if (begins(b, r.at)) {
      if (deep === (bound ? 1 : 0)) {
        parts.push(r);
        if (bound) {
          const kind = r.data.readUInt16LE(2);
          sheets.push({ name: called, at: r.at, hidden: false, kind: kind === 0x10 ? 0 : kind === 0x20 ? 2 : 1 });
          looks.set(r.at, look = { codes: new Map(), formats: [] });
        }
      }
      deep++;
      continue;
    }
    if (r.op === EOF) { deep--; continue; }
    if (bound ? deep > 2 : parts.length > 1) continue;
    const d = r.data;
    if (r.op === 0x2f) { b = unlocked(b, r); r = { ...r, op: 0 }; continue; }
    if (r.op === 0x42) letters = lettersOf(d.readUInt16LE(0));
    else if (r.op === 0x8f && bound) called = textAt(d, 4, true);
    else if (r.op === 0x22) from1904 = d.readUInt16LE(0) === 1;
    else if (r.op === 0x85 && version >= 5) sheets.push({ at: d.readUInt32LE(0), hidden: !!(d[4] & 3), kind: d[5], name: textAt(d, 6, true) });
    else if (r.op === 0x41e && version >= 5) look.codes.set(d.readUInt16LE(0), shownAs(version === 8 ? textAt(d, 2) : textAt(d, 2, true)));
    else if ((r.op === 0x1e || r.op === 0x41e) && version < 5) look.codes.set(look.codes.size, shownAs(textAt(d, version === 4 ? 2 : 0, true)));
    else if (r.op === 0xe0) look.formats.push(d.readUInt16LE(2));
    else if (r.op === 0x43 && version === 2) look.formats.push(d[2] & 0x3f);
    else if ((r.op === 0x243 || r.op === 0x443) && version < 5) look.formats.push(d[1]);
    else if (r.op === 0xfc) {
      const { long, end } = Long.at(b, r);
      long.skip(4);
      for (let n = long.u32(); n > 0 && !long.done; n--) {
        const len = long.u16();
        const how = long.u8();
        const runs = how & 8 ? long.u16() : 0;
        const more = how & 4 ? long.u32() : 0;
        strings.push(long.chars(len, !!(how & 1)));
        // (its fonts, and how a Japanese text is read aloud)
        long.skip(runs * 4 + more);
      }
      r = { ...r, end };
    } else if (r.op === 0x1ae && version === 8) {
      const { long, end } = Long.at(b, r);
      books.push(orElse(() => {
        const n = long.u16();
        const len = long.u16();
        if (len === 0x401 || len === 0x3a01) return { own: len === 0x401, file: '', sheets: [], names: [] };
        const path = long.chars(len, !!(long.u8() & 1));
        return { own: false, file: path.split(/[\x01-\x08\\/]/).pop() ?? '', sheets: Array.from({ length: n }, () => { const l = long.u16(); return long.chars(l, !!(long.u8() & 1)); }), names: [] };
      }, { own: false, file: '', sheets: [], names: [] }));
      r = { ...r, end };
    } else if (r.op === 0x17 && version === 8) {
      const { long, end } = Long.at(b, r);
      const turn = (n: number): number => (n > 0x7fff ? n - 0x10000 : n);
      orElse(() => { for (let n = long.u16(); n > 0; n--) places.push([long.u16(), turn(long.u16()), turn(long.u16())]); }, undefined);
      r = { ...r, end };
    } else if (r.op === 0x23 && version === 8) books.at(-1)?.names.push(orElse(() => textAt(d, 6, true), ''));
    else if (r.op === 0x18) {
      names.push(orElse(() => {
        const n = d[3];
        const t = version < 8 ? letters(d.subarray(14, 14 + n)) : d[14] & 1 ? d.toString('utf16le', 15, 15 + n * 2) : d.toString('latin1', 15, 15 + n);
        return d[0] & 0x20 ? NAMED[t.charCodeAt(0)] ?? '' : t;
      }, ''));
    }
  }
  const own = (from: number, to: number): string | undefined => (sheets[from] ? before(sheets[from].name, sheets[to]?.name) : undefined);
  const known: Names = {
    old: version < 8,
    text: (x) => letters(x),
    own,
    name: (n) => names[n - 1],
    sheet: (n) => {
      const p = places[n];
      const book = p && books[p[0]];
      if (!book) return undefined;
      if (p[1] < 0) return p[1] === -2 ? '' : '#REF!'; // (a sheet that was deleted)
      return book.own ? own(p[1], p[2]) : book.sheets[p[1]] !== undefined ? before(book.sheets[p[1]], book.sheets[p[2]], book.file) : undefined;
    },
    outside: (n, name) => {
      const book = places[n] && books[places[n][0]];
      const t = book?.own ? names[name - 1] : book?.names[name - 1];
      return t && book?.file ? `[${book.file}]!${t}` : t;
    },
  };

  if (version < 5 && !bound) sheets.push({ name: 'Sheet1', at: 0, hidden: false, kind: 0 });
  if (!sheets.length) throw new FileProblem('it has no sheets in it – is it really an Excel file?');
  const starts = new Map((version < 5 ? parts : parts.slice(1)).map((p) => [p.at, p]));
  const inOrder = [...starts.values()];
  const out: string[] = [];
  let pictures = 0;
  let left = max;
  let until = '';
  for (const [no, s] of sheets.entries()) {
    const title = version < 5 && !bound ? '## Sheet' : `## Sheet: ${s.name}${s.hidden ? ' (hidden)' : ''}`;
    // (some programs do not say where a sheet begins: they stand in their order)
    const start = starts.get(s.at) ?? starts.get(inOrder[no]?.at);
    if (start) starts.delete(start.at);
    if (s.kind || !start) { out.push(`${title}\n\n(${s.kind === 2 ? 'a chart' : 'not a table'})`); continue; }
    const its = looks.get(start.at)?.formats.length ? looks.get(start.at)! : all;
    const shown = (xf: number): Shown => { const id = its.formats[xf]; return its.codes.has(id) ? its.codes.get(id) : BUILT_IN[id]; };
    const one = sheetAt(b, start, { version, strings, shown, from1904, textAt, letters, known });
    pictures += one.pictures;
    const lines: string[] = [];
    for (const row of [...one.rows.keys()].sort((x, y) => x - y)) {
      const line = rowLine(row + 1, one.rows.get(row)!);
      if (left < line.length) { until = `row ${row + 1} of sheet ${s.name}`; break; }
      left -= line.length + 1;
      lines.push(line);
    }
    out.push(sheetText(title, { ...one, lines }));
    if (until) break;
  }
  return { text: joined(out), size: plural(sheets.length, 'sheet'), ...(pictures ? { pictures } : {}), ...(until ? { until } : {}) };
}

interface Around { version: number; strings: string[]; shown: (xf: number) => Shown; from1904: boolean; textAt: (d: Buffer, at: number, short?: boolean) => string; letters: (b: Uint8Array) => string; known: Names }
interface Sheet { rows: Map<number, string[]>; width: number; formulas: string[]; moreFormulas: number; unread: number; merged: string[]; more: string[]; pictures: number }

function sheetAt(b: Buffer, start: Rec, a: Around): Sheet {
  const { version, textAt } = a;
  const s: Sheet = { rows: new Map(), width: 0, formulas: [], moreFormulas: 0, unread: 0, merged: [], more: [], pictures: 0 };
  const put = (row: number, col: number, v: string): void => {
    if (!v || col >= 16_384) return;
    let r = s.rows.get(row);
    if (!r) s.rows.set(row, r = []);
    r[col] = v;
    s.width = Math.max(s.width, col + 1);
  };
  const cellName = (row: number, col: number): string => `${colName(col)}${row + 1}`;
  const number = (v: number, xf: number): string => showNumber(String(v), a.shown(xf), a.from1904);
  const formula = (said: string | undefined, how: (said: string) => string): void => { if (!said) s.unread++; else if (s.formulas.length < 200) s.formulas.push(how(said)); else s.moreFormulas++; };
  /** the cell whose formula stands in the record after it, for all cells it was filled over */
  let holder: { row: number; col: number } | undefined;
  let waiting: { row: number; col: number } | undefined;
  /** what is drawn on the sheet: by its number, what it is and what is written on it */
  const drawn = new Map<number, { kind: number; text: string }>();
  let last: { kind: number; text: string } | undefined;
  let charts = 0;
  /** Excel 2 has 6 bits in a cell for how it looks: 63 says that the number stands in the record before */
  let wide = 63;
  let deep = 0;
  for (let r: Rec | undefined = start; r; r = record(b, r.end)) {
    const d = r.data;
    if (begins(b, r.at)) { deep++; continue; }
    // (a chart that stands on the sheet has the numbers it was drawn from in it once more)
    if (r.op === EOF) { if (!--deep) break; continue; }
    if (deep > 1) continue;
    // before Excel 3 a cell had three bytes for how it looks
    const xf = (): number => (version !== 2 ? d.readUInt16LE(4) : (d[4] & 0x3f) === 63 ? wide : d[4] & 0x3f);
    const at = version === 2 ? 7 : 6;
    switch (r.op) {
      case 0x44: if (version === 2) wide = d.readUInt16LE(0); break;
      case 0xfd: put(d.readUInt16LE(0), d.readUInt16LE(2), a.strings[d.readUInt32LE(6)] ?? ''); break;
      case 0x03: case 0x203: put(d.readUInt16LE(0), d.readUInt16LE(2), number(d.readDoubleLE(at), xf())); break;
      case 0x27e: put(d.readUInt16LE(0), d.readUInt16LE(2), number(packed(d.readInt32LE(6)), xf())); break;
      case 0x02: if (version === 2) put(d.readUInt16LE(0), d.readUInt16LE(2), number(d.readUInt16LE(7), xf())); break;
      case 0xbd: for (let i = 4, c = d.readUInt16LE(2); i + 6 <= d.length - 2; i += 6, c++) put(d.readUInt16LE(0), c, number(packed(d.readInt32LE(i + 2)), d.readUInt16LE(i))); break;
      case 0x04: case 0x204: case 0xd6: {
        if (r.op === 0x04 && version !== 2) break;
        // (a long text goes on in the next record)
        const { long, end } = Long.at(b, r);
        if (version === 8 && end !== r.end) { long.skip(6); const n = long.u16(); put(d.readUInt16LE(0), d.readUInt16LE(2), long.chars(n, !!(long.u8() & 1))); } else put(d.readUInt16LE(0), d.readUInt16LE(2), textAt(d, at, version === 2));
        r = { ...r, end };
        break;
      }
      case 0x05: case 0x205: put(d.readUInt16LE(0), d.readUInt16LE(2), d[at + 1] ? ERRORS[d[at]] ?? '#N/A' : d[at] ? 'TRUE' : 'FALSE'); break;
      case 0x06: case 0x206: case 0x406: {
        const [row, col] = [d.readUInt16LE(0), d.readUInt16LE(2)];
        waiting = undefined;
        if (d.readUInt16LE(at + 6) !== 0xffff) put(row, col, number(d.readDoubleLE(at), xf()));
        else if (d[at] === 0) waiting = { row, col };
        else if (d[at] === 1) put(row, col, d[at + 2] ? 'TRUE' : 'FALSE');
        else if (d[at] === 2) put(row, col, ERRORS[d[at + 2]] ?? '#N/A');
        // (its steps are of another kind still; those of a table of results are said with the table)
        if (version < 5) { if (version < 3 || d[18] !== 0x02) s.unread++; break; }
        const n = d.readUInt16LE(20);
        const steps = d.subarray(22, 22 + n);
        holder = { row, col };
        if (steps[0] === 0x01 || steps[0] === 0x02) break; // (said in the first cell of those it was filled over)
        formula(formulaText(steps, d.subarray(22 + n), holder, a.known), (said) => `${cellName(row, col)}: =${said}`);
        break;
      }
      case 0x236: {
        // a table of what comes out when one cell or two take the values beside it
        const [flags, row, col] = [d.readUInt16LE(6), cellName(d.readUInt16LE(8), d.readUInt16LE(10)), cellName(d.readUInt16LE(12), d.readUInt16LE(14))];
        const [one, all] = [cellName(d.readUInt16LE(0), d[4]), cellName(d.readUInt16LE(2), d[5])];
        formula(tableText(!!(flags & 8), !!(flags & 4), row, col), (t) => arrayText(one, one === all ? '' : `${one}:${all}`, t));
        break;
      }
      case 0x4bc: case 0x221: {
        if (version < 5 || !holder) break;
        const head = r.op === 0x221 ? 12 : 8;
        const n = d.readUInt16LE(head);
        const said = formulaText(d.subarray(head + 2, head + 2 + n), d.subarray(head + 2 + n), holder, a.known);
        const [one, all] = [cellName(d.readUInt16LE(0), d[4]), cellName(d.readUInt16LE(2), d[5])];
        const its = cellName(holder.row, holder.col);
        const over = one === all ? '' : `${one}:${all}`;
        formula(said, (t) => (r!.op === 0x221 ? arrayText(its, over, t) : over ? `${over}: =${t} (written for ${its}, filled over all of them)` : `${its}: =${t}`));
        break;
      }
      case 0x07: case 0x207: {
        const { long, end } = Long.at(b, r);
        if (waiting) put(waiting.row, waiting.col, version === 8 ? (() => { const n = long.u16(); return long.chars(n, !!(long.u8() & 1)); })() : textAt(d, 0, version === 2));
        waiting = undefined;
        r = { ...r, end };
        break;
      }
      case 0xe5: for (let i = 2; i + 8 <= d.length; i += 8) s.merged.push(`${cellName(d.readUInt16LE(i), d.readUInt16LE(i + 4))}:${cellName(d.readUInt16LE(i + 2), d.readUInt16LE(i + 6))}`); break;
      case 0x5d: {
        last = { kind: d.readUInt16LE(4), text: '' };
        drawn.set(d.readUInt16LE(6), last);
        if (last.kind === 8) s.pictures++;
        if (last.kind === 5) charts++;
        if (last.kind !== 6 || version !== 5) break;
        // Excel 5 and 95 keep what is written in a text box here: after its name and its macro
        const { parts, end } = Long.at(b, r);
        const its = Buffer.concat(parts);
        const even = (n: number): number => n + (n & 1);
        last.text = orElse(() => {
          const from = even(even(70 + (its.readUInt16LE(30) ? 1 + its.readUInt8(70) : 0)) + its.readUInt16LE(26));
          return a.letters(its.subarray(from, from + its.readUInt16LE(44)));
        }, '');
        r = { ...r, end };
        break;
      }
      case 0x1b6: {
        const { parts, end } = Long.at(b, r);
        const n = d.readUInt16LE(10);
        const its = last;
        if (its && n && parts.length > 1) its.text = orElse(() => { const t = new Long(parts.slice(1)); return t.chars(n, !!(t.u8() & 1)); }, '');
        r = { ...r, end };
        break;
      }
      case 0x1c: {
        if (version === 8) {
          const by = orElse(() => textAt(d, 8), '').trim();
          const text = (drawn.get(d.readUInt16LE(6))?.text ?? '').replace(/\s+/g, ' ').trim();
          if (text) s.more.push(`Comment on ${cellName(d.readUInt16LE(0), d.readUInt16LE(2))}${by ? ` by ${by}` : ''}: ${text}`);
        } else {
          // (a long one goes on in records of the same kind, on row 65536)
          const text = a.letters(d.subarray(6)).replace(/\s+/g, ' ');
          if (d.readUInt16LE(0) === 0xffff && s.more.length) s.more[s.more.length - 1] += text;
          else s.more.push(`Comment on ${cellName(d.readUInt16LE(0), d.readUInt16LE(2))}: ${text}`);
        }
        break;
      }
      default:
    }
  }
  for (const x of drawn.values()) {
    const t = x.text.split(/[\r\n]/).map((l) => l.trim()).filter(Boolean).join(' / ').replace(/\s+/g, ' ');
    if (t && (x.kind <= 6 || x.kind === 0x1e)) s.more.push(`Text box: ${t}`);
  }
  if (charts) s.more.push(charts === 1 ? '[chart]' : `[${charts} charts]`);
  return s;
}
