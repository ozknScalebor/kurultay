import { createHash } from 'node:crypto';

/**
 * Old Office files (.doc, .xls) written byte by byte: what LibreOffice does not write (test/fixtures/attachments has what
 * it does) – formulas shared by many cells, a list of texts cut in the middle of a letter, files of Excel 2 to 95 and of
 * Word 6, a workbook with a lock.
 */
export const u16 = (...n: number[]): Buffer => { const b = Buffer.alloc(2 * n.length); n.forEach((x, i) => b.writeUInt16LE(x & 0xffff, 2 * i)); return b; };
export const u32 = (...n: number[]): Buffer => { const b = Buffer.alloc(4 * n.length); n.forEach((x, i) => b.writeUInt32LE(x >>> 0, 4 * i)); return b; };
export const u8 = (...n: number[]): Buffer => Buffer.from(n);
export const f64 = (n: number): Buffer => { const b = Buffer.alloc(8); b.writeDoubleLE(n); return b; };
const FREE = 0xffffffff;
const LAST = 0xfffffffe;

/** the small disk these files are packed in; `sector` 512 or 4096, small streams share a stream of their own */
export function compound(streams: Record<string, Buffer>, { sector = 512, ring = false }: { sector?: number; ring?: boolean } = {}): Buffer {
  const fat: number[] = [];
  const sectors: Buffer[] = [];
  const put = (b: Buffer): number => {
    const first = sectors.length;
    const n = Math.ceil(b.length / sector);
    for (let i = 0; i < n; i++) { sectors.push(Buffer.concat([b.subarray(i * sector, (i + 1) * sector)], sector)); fat.push(i === n - 1 ? (ring ? first : LAST) : first + i + 1); }
    return n ? first : LAST;
  };
  const small: Buffer[] = [];
  const smallFat: number[] = [];
  const entries = Object.entries(streams).map(([name, b]) => {
    if (b.length >= 4096) return { name, size: b.length, start: put(b) };
    const start = smallFat.length;
    const n = Math.ceil(b.length / 64);
    for (let i = 0; i < n; i++) { small.push(Buffer.concat([b.subarray(i * 64, (i + 1) * 64)], 64)); smallFat.push(i === n - 1 ? LAST : start + i + 1); }
    return { name, size: b.length, start: n ? start : LAST };
  });
  const root = { name: 'Root Entry', size: small.length * 64, start: put(Buffer.concat(small)) };
  const smallAt = put(u32(...smallFat, ...Array<number>((sector / 4 - (smallFat.length % (sector / 4))) % (sector / 4)).fill(FREE)));
  // (the names hang on each other in one line: the first one's right one is the second …)
  const dir = Buffer.concat([root, ...entries].map((e, i) => {
    const b = Buffer.alloc(128);
    b.write(e.name, 'utf16le');
    b.writeUInt16LE(e.name.length * 2 + 2, 64);
    b[66] = i ? 2 : 5;
    b.writeUInt32LE(FREE, 68);
    b.writeUInt32LE(i && i < entries.length ? i + 1 : FREE, 72);
    b.writeUInt32LE(i ? FREE : entries.length ? 1 : FREE, 76);
    b.writeUInt32LE(e.start, 116);
    b.writeUInt32LE(e.size, 120);
    return b;
  }));
  const dirAt = put(dir);
  // the table itself, and – when it is longer than 109 sectors – where its sectors are
  let tables = 0;
  let more = 0;
  for (;;) {
    const t = Math.ceil((fat.length + tables + more) / (sector / 4));
    const m = t > 109 ? Math.ceil((t - 109) / (sector / 4 - 1)) : 0;
    if (t === tables && m === more) break;
    tables = t;
    more = m;
  }
  const at = sectors.length;
  const all = [...fat, ...Array<number>(tables).fill(0xfffffffd), ...Array<number>(more).fill(0xfffffffc)];
  while (all.length < tables * (sector / 4)) all.push(FREE);
  for (let i = 0; i < tables; i++) sectors.push(u32(...all.slice(i * (sector / 4), (i + 1) * (sector / 4))));
  const where = Array.from({ length: tables }, (_, i) => at + i);
  for (let i = 0; i < more; i++) {
    const some = where.slice(109 + i * (sector / 4 - 1), 109 + (i + 1) * (sector / 4 - 1));
    while (some.length < sector / 4 - 1) some.push(FREE);
    sectors.push(u32(...some, i === more - 1 ? LAST : at + tables + i + 1));
  }
  const head = Buffer.alloc(sector);
  Buffer.from('d0cf11e0a1b11ae1', 'hex').copy(head);
  u16(0x3e, sector === 512 ? 3 : 4, 0xfffe, Math.log2(sector), 6).copy(head, 24);
  u32(sector === 512 ? 0 : 1, tables, dirAt, 0, 4096, smallAt, smallFat.length ? 1 : 0, more ? at + tables : LAST, more).copy(head, 40);
  u32(...Array.from({ length: 109 }, (_, i) => where[i] ?? FREE)).copy(head, 76);
  return Buffer.concat([head, ...sectors]);
}

// ---------- Excel ----------

/** a record: what it is, and what is in it */
export type Rec = [op: number, ...parts: Buffer[]];
export const records = (...l: Rec[]): Buffer => Buffer.concat(l.flatMap(([op, ...p]) => { const d = Buffer.concat(p); return [u16(op, d.length), d]; }));
/** a text as Excel 97 has it: its length, how its letters are written, the letters */
export const text = (t: string, short = false): Buffer => {
  const wide = /[^\0-\xff]/.test(t);
  return Buffer.concat([short ? u8(t.length) : u16(t.length), u8(wide ? 1 : 0), Buffer.from(t, wide ? 'utf16le' : 'latin1')]);
};
export const cellAt = (ref: string, xf = 0): Buffer => { const [, c, r] = /^([A-Z]+)(\d+)$/.exec(ref)!; return u16(Number(r) - 1, [...c].reduce((n, x) => n * 26 + x.charCodeAt(0) - 64, 0) - 1, xf); };
/** a formula's steps, and what it came to: a number, or the 8 bytes that say something else */
export const formula = (ref: string, steps: Buffer, came: number | Buffer = 0, more: Buffer = Buffer.alloc(0), xf = 0): Rec => [0x06, cellAt(ref, xf), typeof came === 'number' ? f64(came) : came, u16(0), u32(0), u16(steps.length), steps, more];
export const CAME = { text: Buffer.from([0, 0, 0, 0, 0, 0, 0xff, 0xff]), none: Buffer.from([3, 0, 0, 0, 0, 0, 0xff, 0xff]), yes: Buffer.from([1, 0, 1, 0, 0, 0, 0xff, 0xff]), wrong: (n: number): Buffer => Buffer.from([2, 0, n, 0, 0, 0, 0xff, 0xff]) };

export interface OldSheet { name: string; hidden?: 1 | 2; kind?: number; rows: Rec[]; /** it does not say where it begins */ lost?: boolean }
const start = (version: number, kind: number): Rec => [0x809, version === 8 ? Buffer.concat([u16(0x600, kind, 0, 0), u32(0, 0)]) : u16(0x500, kind, 0, 0)];
/** the stream of a workbook: what is said for all sheets, then the sheets */
export function book(sheets: OldSheet[], all: Rec[] = [], { version = 8, lock }: { version?: 5 | 8; lock?: Rec } = {}): Buffer {
  const parts = sheets.map((s) => records(start(version, s.kind === 2 ? 0x20 : 0x10), ...s.rows, [0x0a]));
  const head = (at: number[]): Buffer => records(start(version, 5), ...(lock ? [lock] : []), ...all, ...sheets.map((s, i): Rec => [0x85, u32(s.lost ? 0 : at[i]), u8(s.hidden ?? 0, s.kind ?? 0), version === 8 ? text(s.name, true) : Buffer.concat([u8(s.name.length), Buffer.from(s.name, 'latin1')])]), [0x0a]);
  const long = head(sheets.map(() => 0)).length;
  let at = long;
  return Buffer.concat([head(parts.map((p) => { const x = at; at += p.length; return x; })), ...parts]);
}
export const xls = (...a: Parameters<typeof book>): Buffer => compound({ [a[2]?.version === 5 ? 'Book' : 'Workbook']: book(...a) });

/** a workbook locked with a word, as Excel does it (`how`: rc4 of Excel 97, the one of 2002, the mixing of Excel 95); `left`: what a disk left behind it */
export function lockedBook(sheets: OldSheet[], all: Rec[], how: 'rc4' | 'sha1' | 'mixed', word = 'VelvetSweatshop', left: Buffer = Buffer.alloc(0)): Buffer {
  const pass = Buffer.from(word, 'utf16le');
  const hash = (kind: string, ...p: Buffer[]): Buffer => createHash(kind).update(Buffer.concat(p)).digest();
  const rc4 = (key: Buffer, b: Buffer): Buffer => {
    const s = Array.from({ length: 256 }, (_, i) => i);
    for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + key[i % key.length]) % 256; [s[i], s[j]] = [s[j], s[i]]; }
    let [i, j] = [0, 0];
    return Buffer.from(b.map((x) => { i = (i + 1) % 256; j = (j + s[i]) % 256; [s[i], s[j]] = [s[j], s[i]]; return x ^ s[(s[i] + s[j]) % 256]; }));
  };
  const salt = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
  const proof = Buffer.from('a0a1a2a3a4a5a6a7a8a9aaabacadaeaf', 'hex');
  let lock: Rec;
  let keyOf = (_n: number): Buffer => Buffer.alloc(0);
  if (how === 'rc4') {
    const base = hash('md5', ...Array.from({ length: 16 }, () => [hash('md5', pass).subarray(0, 5), salt]).flat()).subarray(0, 5);
    keyOf = (n) => hash('md5', base, u32(n));
    const both = rc4(keyOf(0), Buffer.concat([proof, hash('md5', proof)]));
    lock = [0x2f, u16(1, 1, 1), salt, both];
  } else if (how === 'sha1') {
    keyOf = (n) => hash('sha1', hash('sha1', salt, pass), u32(n)).subarray(0, 16);
    const both = rc4(keyOf(0), Buffer.concat([proof, hash('sha1', proof)]));
    const head = u32(4, 0, 0x6801, 0x8004, 128, 1, 0, 0, 0);
    lock = [0x2f, u16(1, 2, 2), u32(4, head.length), head, u32(16), salt, both.subarray(0, 16), u32(20), both.subarray(16)];
  } else lock = [0x2f, u16(0xb359, 0x9a0a)];
  const plain = book(sheets, all, { version: how === 'mixed' ? 5 : 8, lock });
  const out = Buffer.from(plain);
  const mixed = Buffer.from('3c5bd417f01f2813f04bb403c473a420', 'hex');
  for (let at = 0; at < plain.length;) {
    const [op, n] = [plain.readUInt16LE(at), plain.readUInt16LE(at + 2)];
    const from = at + 4 + (op === 0x85 ? 4 : 0);
    const open = op === 0x809 || op === 0x2f;
    if (!open && how === 'mixed') for (let i = from; i < at + 4 + n; i++) { const x = plain[i] ^ mixed[(i + n) % 16]; out[i] = ((x >> 3) | (x << 5)) & 255; }
    at += 4 + n;
  }
  if (how !== 'mixed') {
    const all_ = Buffer.concat(Array.from({ length: Math.ceil(plain.length / 1024) }, (_, k) => rc4(keyOf(k), plain.subarray(k * 1024, (k + 1) * 1024))));
    for (let at = 0; at < plain.length;) {
      const [op, n] = [plain.readUInt16LE(at), plain.readUInt16LE(at + 2)];
      if (op !== 0x809 && op !== 0x2f) all_.copy(out, at + 4 + (op === 0x85 ? 4 : 0), at + 4 + (op === 0x85 ? 4 : 0), at + 4 + n);
      at += 4 + n;
    }
  }
  return compound({ [how === 'mixed' ? 'Book' : 'Workbook']: Buffer.concat([out, left]) });
}

// ---------- Word ----------

export interface OldDoc {
  /** 97: letters in one or two bytes; 6: one byte, which letter it is says the font */
  version?: 97 | 6;
  /** the text in the order it is read: [letters, how they look, how they are kept] */
  runs: Array<[string | Buffer, Buffer?, { narrow?: boolean }?]>;
  /** what the paragraphs are, by their number: a style, and changes to it */
  paras?: Record<number, [style: number, changes?: Buffer]>;
  /** the pieces stand in the file in another order than they are read (Word's "fast save") */
  mixed?: boolean;
  fonts?: Array<[name: string, letters: number]>;
  data?: Buffer;
  flags?: number;
  language?: number;
}

/** a Word document with a text and nothing beside it */
export function oldDoc(d: OldDoc): Record<string, Buffer> {
  const old = d.version === 6;
  const b = Buffer.alloc(1024);
  b.writeUInt16LE(old ? 0xa5dc : 0xa5ec, 0);
  b.writeUInt16LE(old ? 101 : 193, 2);
  b.writeUInt16LE(d.language ?? 0x409, 6);
  const parts = d.runs.map(([t, look, how]) => ({ letters: t.length, look, narrow: old || !!how?.narrow, bytes: typeof t !== 'string' ? t : Buffer.from(t, old || how?.narrow ? 'latin1' : 'utf16le'), text: typeof t === 'string' ? t : t.toString('latin1'), at: 0, from: 0 }));
  let from = 0;
  for (const p of parts) { p.from = from; from += p.letters; }
  let at = 1024;
  for (const p of d.mixed ? [...parts].reverse() : parts) { p.at = at; at += p.bytes.length; }
  const pieces = Buffer.concat([...parts].sort((x, y) => x.at - y.at).map((p) => p.bytes));
  // how the letters look, and the paragraphs: by where they stand in the file
  const page = (list: Array<{ from: number; to: number; what: Buffer }>, size: number): Buffer => {
    const p = Buffer.alloc(512);
    p[511] = list.length;
    let end = 510;
    list.forEach((x, i) => {
      p.writeUInt32LE(x.from, 4 * i);
      p.writeUInt32LE(x.to, 4 * i + 4);
      if (!x.what.length) return;
      end = (end - x.what.length) & ~1;
      x.what.copy(p, end);
      p[4 * (list.length + 1) + size * i] = end / 2;
    });
    return p;
  };
  const inFile = [...parts].sort((x, y) => x.at - y.at);
  const looks = inFile.map((p) => ({ from: p.at, to: p.at + p.bytes.length, what: p.look ? Buffer.concat([u8(p.look.length), p.look]) : Buffer.alloc(0) }));
  // each piece of a paragraph gets what the paragraph is
  const paras: Array<{ from: number; to: number; what: Buffer }> = [];
  let no = 0;
  const ends = new Map<number, number>();
  for (const p of parts) for (let i = 0; i < p.letters; i++) { ends.set(p.from + i, no); if (/[\r\x07]/.test(p.text[i])) no++; }
  for (const p of inFile) {
    const w = p.bytes.length / p.letters;
    for (let i = 0; i < p.letters;) {
      const own = ends.get(p.from + i)!;
      let k = i;
      while (k < p.letters && ends.get(p.from + k) === own) k++;
      const [style, more = Buffer.alloc(0)] = d.paras?.[own] ?? [0];
      const what = Buffer.concat([u16(style), more]);
      const even = what.length % 2 ? Buffer.concat([what, u8(0)]) : what;
      paras.push({ from: p.at + i * w, to: p.at + k * w, what: old ? Buffer.concat([u8(even.length / 2), even]) : Buffer.concat([u8(0, even.length / 2), even]) });
      i = k;
    }
  }
  const lookAt = Math.ceil((1024 + pieces.length) / 512);
  // (up to 12 paragraphs, and what is said of them, in a page)
  const paged: Array<typeof paras> = [];
  let room = 0;
  for (const p of paras) {
    const needs = 4 + (old ? 7 : 13) + p.what.length + 1;
    if (!paged.length || paged.at(-1)!.length === 12 || room < needs) { paged.push([]); room = 506; }
    paged.at(-1)!.push(p);
    room -= needs;
  }
  const pages = [page(looks, 1), ...paged.map((l) => page(l, old ? 7 : 13))];
  // the lists
  const table: Buffer[] = [];
  const base = old ? 0x58 : 154;
  const tableAt = old ? (lookAt + pages.length) * 512 : 0;
  const add = (n: number, x: Buffer): void => { b.writeUInt32LE(tableAt + table.reduce((s, y) => s + y.length, 0), base + 8 * n); b.writeUInt32LE(x.length, base + 8 * n + 4); table.push(x); };
  const no_ = (n: number): Buffer => (old ? u16(n) : u32(n));
  add(12, Buffer.concat([u32(1024, 1024 + pieces.length), no_(lookAt)]));
  add(13, Buffer.concat([u32(...paged.map((p) => p[0].from), paras.at(-1)!.to), ...paged.map((_, i) => no_(lookAt + 1 + i))]));
  if (d.fonts) {
    const one = d.fonts.map(([name, letters]) => { const n = old ? Buffer.from(`${name}\0`, 'latin1') : Buffer.from(`${name}\0`, 'utf16le'); const f = Buffer.alloc((old ? 6 : 40) + n.length); f[0] = f.length - 1; f[4] = letters; n.copy(f, old ? 6 : 40); return f; });
    const all = Buffer.concat(one);
    add(15, Buffer.concat([old ? u16(all.length + 2) : u16(d.fonts.length, 0), all]));
  }
  const clx = Buffer.concat([u8(2), u32(4 + 12 * parts.length), u32(...parts.map((p) => p.from), from), ...parts.map((p) => Buffer.concat([u16(0), u32(p.narrow && !old ? ((p.at * 2) | 0x40000000) >>> 0 : p.at), u16(0)]))]);
  if (!old || d.mixed) add(33, clx);
  b.writeUInt16LE((d.flags ?? 0) | (old && d.mixed ? 4 : 0) | (old ? 0 : 0x200), 10);
  if (!old) b.writeUInt16LE(93, 152);
  b.writeUInt32LE(1024, 24);
  b.writeUInt32LE(from, old ? 52 : 76);
  const word = Buffer.concat([b, Buffer.concat([pieces], lookAt * 512 - 1024), ...pages, ...(old ? table : [])]);
  return { WordDocument: word, ...(old ? {} : { '1Table': Buffer.concat(table) }), ...(d.data ? { Data: d.data } : {}) };
}
/** one change: a number for what, and to what (Word 97) */
export const change = (op: number, ...to: Buffer[]): Buffer => Buffer.concat([u16(op), ...to]);

/** a document with one more part: `n` says which list of the format it is (`old`: of Word 6) */
export function withPart(s: Record<string, Buffer>, n: number, bytes: Buffer, old = false): Record<string, Buffer> {
  const at = (old ? 0x58 : 154) + 8 * n;
  return withBytes(s, at, bytes, old ? 'WordDocument' : '1Table');
}
/** the same, with the place in the file's head where it says where they are */
export function withBytes(s: Record<string, Buffer>, at: number, bytes: Buffer, stream = 'WordDocument'): Record<string, Buffer> {
  const head = Buffer.from(s.WordDocument);
  u32(s[stream].length, bytes.length).copy(head, at);
  const all: Record<string, Buffer> = { ...s, WordDocument: head };
  return { ...all, [stream]: Buffer.concat([all[stream], bytes]) };
}
/** what was changed on whole pieces since the file was last written ("fast save"): a list of changes, or one short one */
export function changedSince(s: Record<string, Buffer>, pieces: Record<number, Buffer | number>, old = false): Record<string, Buffer> {
  const at = (old ? 0x58 : 154) + 8 * 33;
  const [from, long] = [s.WordDocument.readUInt32LE(at), s.WordDocument.readUInt32LE(at + 4)];
  const list = Buffer.from(s[old ? 'WordDocument' : '1Table'].subarray(from, from + long));
  const count = (list.readUInt32LE(1) - 4) / 12;
  const more: Buffer[] = [];
  for (const [k, x] of Object.entries(pieces)) {
    list.writeUInt16LE(typeof x === 'number' ? x : (more.length << 1) | 1, 5 + 4 * (count + 1) + 8 * Number(k) + 6);
    if (typeof x !== 'number') more.push(Buffer.concat([u8(1), u16(x.length), x]));
  }
  return withPart(s, 33, Buffer.concat([...more, list]), old);
}
/** a field of a form in the stream "Data": a box (1) or a list to choose from (2); `now` 25: never touched */
export function formField(kind: 1 | 2, now: number, { first = 0, choices = [] }: { first?: number; choices?: string[] } = {}): Buffer {
  const xst = (t: string): Buffer => Buffer.concat([u16(t.length), Buffer.from(t, 'utf16le'), u16(0)]);
  const own = Buffer.concat([u32(0xffffffff), u16(kind | (now << 2), 0, 0), xst('Alan1'), u16(first), ...['', '', '', '', ''].map(xst), ...(kind === 2 ? [u16(0xffff, choices.length, 0), ...choices.map((c) => Buffer.concat([u16(c.length), Buffer.from(c, 'utf16le')]))] : [])]);
  const head = Buffer.alloc(68);
  head.writeUInt32LE(68 + own.length, 0);
  head.writeUInt16LE(68, 4);
  return Buffer.concat([head, own]);
}
/** a list of Word 97 with these levels; `under`: the number of the level that lets it begin again (0: none) */
export function withList(s: Record<string, Buffer>, levels: Array<{ format: number; text: string; start?: number; under?: number }>): Record<string, Buffer> {
  const all = Array.from({ length: 9 }, (_, i) => levels[i] ?? { format: 0, text: '' });
  const lst = Buffer.alloc(28);
  lst.writeInt32LE(77, 0);
  const lvls = all.map((l) => { const b = Buffer.alloc(28); b.writeUInt32LE(l.start ?? 1, 0); b[4] = l.format; if (l.under !== undefined) { b[5] = 8; b[26] = l.under; } return Buffer.concat([b, u16(l.text.length), Buffer.from(l.text, 'utf16le')]); });
  const lfo = Buffer.alloc(16);
  lfo.writeInt32LE(77, 0);
  return withPart(withPart(s, 73, Buffer.concat([u16(1), lst, ...lvls])), 74, Buffer.concat([u32(1), lfo, u32(0)]));
}
/** how a paragraph of Word 6 is numbered: 10 a number, 11 a bullet, 12 left out; 1 to 9: chapters, how is said by the section */
export const numbered = (kind: number, how?: Parameters<typeof olderLevel>[0] & { /** from one cell of a row to the next */ across?: boolean }): Buffer => {
  if (!how) return u8(13, kind);
  const b = Buffer.alloc(52);
  olderLevel(how).copy(b);
  b[17] = how.across ? 1 : 0;
  b.write((how.before ?? '') + (how.after ?? ''), 20, 'latin1');
  return Buffer.concat([u8(13, kind, 12, 52), b]);
};
const olderLevel = (l: { format?: number; before?: string; after?: string; start?: number; prev?: boolean; font?: number }): Buffer => { const b = Buffer.alloc(16); b.set([l.format ?? 0, l.before?.length ?? 0, l.after?.length ?? 0, l.prev ? 4 : 0]); b.writeUInt16LE(l.font ?? 0, 6); b.writeUInt16LE(l.start ?? 1, 10); return b; };
/** styles of paragraphs (1) and of letters (2), each with how its letters look, and its paragraphs; `old`: as Word 6 writes them */
export function withStyles(s: Record<string, Buffer>, styles: Array<[kind: 1 | 2, letters: Buffer, paras?: Buffer]>, old = false): Record<string, Buffer> {
  const all = styles.map(([kind, letters, paras = u8()], i) => {
    const name = old ? u8(1, 0x73, 0) : u16(1, 0x73, 0);
    const its = [u16(0xffe, kind | 0xfff0, 1, 0, 0), name, ...(old ? [u8(0)] : []), ...(kind === 1 ? [u16(2 + paras.length, i), paras, u8(...(paras.length % 2 ? [0] : []))] : []), u16(letters.length), letters];
    const b = Buffer.concat(its);
    return Buffer.concat([u16(b.length), b]);
  });
  return withPart(s, 1, Buffer.concat([u16(4, styles.length, 10), ...all]), old);
}
/** a section of Word 6 whose chapters are numbered so */
export function withChapters(s: Record<string, Buffer>, levels: Array<Parameters<typeof olderLevel>[0]>): Record<string, Buffer> {
  const o = Buffer.alloc(212);
  levels.forEach((l, i) => olderLevel(l).copy(o, 16 * i));
  o.write(levels.map((l) => (l.before ?? '') + (l.after ?? '')).join(''), 148, 'latin1');
  // (another thing the section says stands before it)
  const its = Buffer.concat([u8(131, 1, 133, o.length), o]);
  const at = s.WordDocument.length;
  const t = { ...s, WordDocument: Buffer.concat([s.WordDocument, u16(its.length), its]) };
  return withPart(t, 6, Buffer.concat([u32(0, s.WordDocument.readUInt32LE(52)), u16(0), u32(at), u16(0), u32(0xffffffff)]), true);
}
