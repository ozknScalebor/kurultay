import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { addAttachment, pathIn, type Attachment } from '../../src/attachments/store.js';
import { kindOf, tellAgent } from '../../src/attachments/tell.js';
import { markOf } from '../../src/attachments/store.js';
import { BUILT_IN, showNumber } from '../../src/attachments/office.js';
import { bytesOf, file, put } from '../attachment-files.js';
import { CAME, book, cellAt, change, changedSince, compound, f64, formField, formula, lockedBook, numbered, oldDoc, records, text, u16, u32, u8, withBytes, withChapters, withList, withPart, withStyles, xls, type OldDoc, type OldSheet, type Rec } from '../old-office-files.js';

/**
 * The formats of before 2007 (.doc, .xls). Read as they were made by LibreOffice (test/fixtures/attachments), against the
 * same document in today's format; and written byte by byte, for what only Microsoft's own programs or much older ones write.
 */
const dir = mkdtempSync(join(tmpdir(), 'k-unit-old-'));
before(() => { process.env.KURULTAY_HOME = join(dir, 'home'); });
const read = async (name: string, data?: string | Buffer, limits?: { textChars: number }): Promise<{ a: Attachment; text: string }> => {
  const a = await addAttachment({ name, path: data === undefined ? file(name) : put(join(dir, 'in', name), data) }, limits);
  return { a, text: readFileSync(pathIn(a, a.text!.file), 'utf8') };
};
const refused = async (name: string, data?: string | Buffer): Promise<string> => read(name, data).then(({ text: t }) => assert.fail(`${name} was read: ${t}`), (e: Error) => e.message);
/** the rows of a sheet, without what stands around them */
const rows = (t: string): string[] => t.split('\n').filter((l) => /^\| \d+ \|/.test(l));
const DAMAGED = 'it is damaged or not complete – save it again and attach that one';
const LOCKED = 'it is protected with a password – save it without one and attach that';

describe('.doc: the same as the document in today\'s format', () => {
  it('headings, lists, tables, a link, changes, a footnote, a comment, the page header, the picture\'s place', async () => {
    const [old, now] = [await read('old.doc'), await read('word-libreoffice.docx')];
    // (LibreOffice leaves out what was said about the picture)
    assert.equal(old.text, now.text.replace('[picture: Akış şeması]', '[picture]'));
    assert.deepEqual([old.a.type, kindOf(old.a), old.a.text!.pictures], ['doc', 'Word document', 1]);
    const said = tellAgent(markOf(old.a), {}).text;
    assert.ok(said.includes('kind="Word document"') && said.includes('1 picture in it is not shown') && said.includes('1.250,00 TL'), said);
  });

  it('boxes to tick, raised letters, a sign, a cell over two columns, a table in a table, a text box, the page footer', async () => {
    const [old, now] = [await read('old-rich.doc'), await read('rich.docx')];
    assert.equal(old.text, now.text);
    for (const x of ['Page footer: Belge no: KRL-7', 'm^2, H_2O, 10^6', '☒ kabul edildi', '☐ reddedildi', 'Sonuç ✓ tamam', '| iki sütunluk başlık |  | üçüncü |', '| s21 | s22 / iç11, iç12 / iç21, iç22 | s23 |', 'KUTU: önce yedek alın']) assert.ok(old.text.includes(x), `${x}\n${old.text}`);
  });

  it('chapters numbered in levels, a) b) i., a list that goes on after a paragraph', async () => {
    const { text: t } = await read('old-numbered.doc');
    for (const x of ['# 1 Genel', '# 2 Ödeme', '## 2.1 Limitler', '### 2.1.1 Günlük limit', 'a) birinci madde\nb) ikinci madde\n  i. alt bir\n  ii. alt iki\nc) üçüncü madde', '1. Adım A\n2. Adım B', '3. Adım C\n4. Adım D\n5. beşten başlar', 'Page header: Gizli – yalnız ACME\nPage footer: Belge sürümü v3.2']) assert.ok(t.includes(x), `${x}\n${t}`);
  });
});

describe('.doc: what only Word writes', () => {
  const word = async (d: OldDoc, how?: Parameters<typeof compound>[1]): Promise<string> => (await read('w.doc', compound(oldDoc(d), how))).text;
  it('saved fast: the letters stand in another order in the file, some in one byte and some in two', async () => {
    const runs: OldDoc['runs'] = [['Birinci \x80 parça, ', undefined, { narrow: true }], ['ikinci ğüşİ parça', change(0x0800, u8(0))], ['\rSon satır\r', undefined, { narrow: false }]];
    for (const mixed of [false, true]) assert.equal(await word({ runs, mixed }), 'Birinci € parça, ikinci ğüşİ parça\n\nSon satır');
  });

  it('what was deleted with "track changes" is gone, also when Word marks it with 0x81; a heading by its level', async () => {
    const t = await word({ runs: [['Başlık\r'], ['Süre '], ['30', change(0x0800, u8(0x81))], ['45', change(0x0801, u8(0x81))], [' gün\r'], ['Alt\r']], paras: { 0: [1], 2: [0, change(0x2640, u8(2))] } });
    // (this file has no styles in it: the third paragraph says its level itself)
    assert.equal(t, 'Başlık\n\nSüre 45 gün\n\n### Alt');
  });

  it('a link as Word 97 wrote it, without quotes; a place in the document itself is no address', async () => {
    const f = (code: string, said: string): string => `\x13 ${code} \x14${said}\x15`;
    const t = await word({ runs: [[`${f('HYPERLINK http://example.com/a', 'burada')} ve ${f('HYPERLINK "https://example.com/b" \\t "_blank"', 'şurada')}, ${f('HYPERLINK \\l "_Toc1"', 'yukarıda')}, ${f('HYPERLINK "mailto:ab@example.com"', 'ab@example.com')}, sayfa ${f('PAGE', '3')}\r`]] });
    assert.equal(t, 'burada (http://example.com/a) ve şurada (https://example.com/b), yukarıda, ab@example.com (mailto:ab@example.com), sayfa 3');
  });

  it('table rows: cells end with a sign of their own, a cell as wide as two of the row below has an empty one after it', async () => {
    const cell = change(0x2416, u8(1));
    const edges = (...e: number[]): Buffer => Buffer.concat([change(0x2416, u8(1)), change(0x2417, u8(1)), change(0xd608, u16(1 + 1 + 2 * e.length), u8(e.length - 1), u16(...e))]);
    const t = await word({ runs: [['geniş\x07dar\x07\x07'], ['a\x07b\x07c\x07\x07'], ['son\r']], paras: { 0: [0, cell], 1: [0, cell], 2: [0, edges(0, 4000, 6000)], 3: [0, cell], 4: [0, cell], 5: [0, cell], 6: [0, edges(0, 2000, 4010, 6000)] } });
    assert.equal(t, '| geniş |  | dar |\n| --- | --- | --- |\n| a | b | c |\n\nson');
  });

  it('a list\'s setting from before a tracked change does not count', async () => {
    const t = await word({ runs: [['madde\r'], ['artık madde değil\r']], paras: { 0: [0, change(0x460b, u16(1))], 1: [0, Buffer.concat([change(0x460b, u16(1)), change(0x2664, u8(1))])] } });
    assert.equal(t, '- madde\n\nartık madde değil');
  });

  it('a letter of a sign font, signs Word keeps as numbers, a dash that does not break, a new line', async () => {
    const t = await word({ fonts: [['Times New Roman', 0], ['Wingdings', 2], ['Symbol', 2]], runs: [['A '], ['(', change(0x6a09, u16(1, 0xf0fc))], [' B '], ['\uf061', change(0x4a4f, u16(2))], [' x\x1ey\x0bz\r']] });
    assert.equal(t, 'A ✓ B α x-y\nz');
  });

  it('a picture in the line; a rule across the page is none', async () => {
    const drawing = (...blips: Buffer[]): Buffer => {
      const rec = (kind: number, head: number, d: Buffer): Buffer => Buffer.concat([u16(head, kind), u32(d.length), d]);
      const about = Buffer.from('Akış şeması\0', 'utf16le');
      const shape = rec(0xf004, 0x0f, Buffer.concat([rec(0xf00a, 0x4b2, u32(1, 0xa00)), rec(0xf00b, 0x13, Buffer.concat([u16(0xc381), u32(about.length), about]))]));
      const all = Buffer.concat([shape, ...blips]);
      const head = Buffer.alloc(68);
      head.writeUInt32LE(68 + all.length, 0);
      head.writeUInt16LE(68, 4);
      head.writeUInt16LE(0x64, 6);
      return Buffer.concat([head, all]);
    };
    const blip = Buffer.concat([u16(0x6e00, 0xf01e), u32(20), Buffer.alloc(20)]);
    const [with_, without] = [drawing(blip), drawing()];
    const { a, text: t } = await read('p.doc', compound(oldDoc({ data: Buffer.concat([with_, without]), runs: [['önce '], ['\x01', change(0x6a03, u32(0))], [' sonra '], ['\x01', change(0x6a03, u32(with_.length))], ['\r']] })));
    assert.equal(t, 'önce [picture: Akış şeması] sonra');
    assert.equal(a.text!.pictures, 1);
  });

  it('Word 6 and 95: which letter a byte is says the font, or else the document\'s language; also saved fast', async () => {
    const bytes = (h: string): Buffer => Buffer.from(h, 'hex');
    const font = (n: number): Buffer => Buffer.concat([u8(93), u16(n)]);
    const d: OldDoc = {
      version: 6, language: 0x41f, fonts: [['Times New Roman', 0], ['Times New Roman Cyr', 204], ['Symbol', 2], ['MS Mincho', 128]],
      // (ğ ş İ in the Turkish table, "Привет" in the Russian one, "alpha" in the sign font, 支払 in Japanese)
      runs: [['Ba\xfel\xfdk\r'], [bytes('cff0e8e2e5f2'), font(1)], [' ve '], ['a', font(2)], [' ve '], [bytes('8e7895a5'), font(3)], ['30', u8(65, 1)], [' gün\r'], ['a\x07b\x07\x07son\r']],
      paras: { 0: [1], 2: [0, u8(24, 1)], 3: [0, u8(24, 1)], 4: [0, u8(24, 1, 25, 1)] },
    };
    for (const mixed of [false, true]) assert.equal(await word({ ...d, mixed }), 'Başlık\n\nПривет ve α ve 支払 gün\n\n| a | b |\n| --- | --- |\n\nson');
  });

  const read_ = async (s: Record<string, Buffer>): Promise<string> => (await read('w.doc', compound(s))).text;

  it('saved fast: what was changed on whole pieces since then counts – a word deleted, a heading, a table', async () => {
    const d: OldDoc = { runs: [['Fiyat '], ['100', change(0x2a48, u8(1))], ['200 TL\r'], ['Bölüm\r'], ['a\x07'], ['b\x07'], ['\x07'], ['son\r']], paras: { 4: [0, change(0x2417, u8(1))] } };
    const cell = change(0x2416, u8(1));
    assert.equal(await read_(changedSince(oldDoc(d), { 1: change(0x0800, u8(1)), 3: change(0x2640, u8(1)), 4: cell, 5: cell, 6: cell })), 'Fiyat 200 TL\n\n## Bölüm\n\n| a | b |\n| --- | --- |\n\nson');
    // one short change: the number of what, and to what (a deletion taken back, too)
    const short = (n: number, to: number): number => (n << 1) | (to << 8);
    assert.equal(await read_(changedSince(oldDoc({ runs: [['Fiyat ', change(0x0800, u8(1))], ['100'], ['200 TL\r']] }), { 0: short(65, 0), 1: short(65, 1), 2: short(99, 1) })), 'Fiyat 200 TL');
    // Word 6, with its own numbers; a piece whose letters looked in two ways, and one that nothing said of before
    const six = oldDoc({ version: 6, mixed: true, runs: [['On '], ['1', u8(104, 1)], ['2'], ['3', u8(65, 1)], [' bitti\r']] });
    assert.equal(await read_(changedSince(six, { 2: u8(104, 1), 3: short(65, 0), 4: short(5, 0) }, true)), 'On ^1^23 bitti');
  });

  it('fields by their kind, not by their name in the language of that Word; what was chosen and ticked in a form', async () => {
    const box = formField(1, 1);
    const never = formField(1, 25, { first: 1 });
    const list = formField(2, 1, { choices: ['Düşük', 'Yüksek', 'Acil'] });
    const first = formField(2, 25, { first: 2, choices: ['Düşük', 'Yüksek', 'Acil'] });
    const none = formField(2, 0);
    const at = (n: number): Buffer => Buffer.concat([change(0x6a03, u32(n)), change(0x0806, u8(1))]);
    const f = (code: string, n: number): OldDoc['runs'] => [[`\x13 ${code} `], ['\x01', at(n)], ['\x15 ']];
    const link = Buffer.alloc(200, 1);
    link.writeUInt16LE(68, 4);
    const all = [box, never, list, first, none, link];
    const from = (i: number): number => all.slice(0, i).reduce((n, b) => n + b.length, 0);
    const s = oldDoc({ data: Buffer.concat(all), runs: [['K '], ...f('CASEACOCHER', from(0)), ...f('FORMCHECKBOX', from(1)), ['L '], ...f('LISTEDEROULANTE', from(2)), ...f('FORMDROPDOWN', from(3)), ...f('FORMDROPDOWN', from(4)), ['bkz. \x13 LIENHYPERTEXTE "http://example.com/a" '], ['\x01', at(from(5))], ['\x14burada\x15 ve \x13 RENVOI x \x14şurada\x15\r']] });
    const letters = 'K \x13 CASEACOCHER \x01\x15 \x13 FORMCHECKBOX \x01\x15 L \x13 LISTEDEROULANTE \x01\x15 \x13 FORMDROPDOWN \x01\x15 \x13 FORMDROPDOWN \x01\x15 bkz. \x13 LIENHYPERTEXTE "http://example.com/a" \x01\x14burada\x15 ve \x13 RENVOI x \x14şurada\x15\r';
    const marks = [...letters].flatMap((c, i) => (/[\x13-\x15]/.test(c) ? [[i, c.charCodeAt(0)]] : []));
    const kinds = [71, 71, 83, 83, 83, 88, 37];
    let k = 0;
    const fields = Buffer.concat([u32(...marks.map(([i]) => i), letters.length), ...marks.map(([, c]) => u8(c, c === 0x13 ? kinds[k++] : 0))]);
    assert.equal(await read_(withPart(s, 16, fields)), 'K ☒ ☒ L Yüksek Acil  bkz. burada (http://example.com/a) ve şurada');
  });

  it('lists: a level begins again after each one over it – a bullet, too –, or only where the list says so', async () => {
    const at = (l: number): Buffer => Buffer.concat([change(0x460b, u16(1)), change(0x260a, u8(l))]);
    const steps = (levels: Parameters<typeof withList>[1], ...l: number[]): Promise<string> => read_(withList(oldDoc({ runs: l.map((_, i) => [`m${i + 1}\r`]), paras: Object.fromEntries(l.map((x, i) => [i, [0, at(x)]])) }), levels));
    assert.equal(await steps([{ format: 23, text: '•' }, { format: 0, text: '\x01.' }], 0, 1, 1, 0, 1), '- m1\n  1. m2\n  2. m3\n- m4\n  1. m5');
    const clauses = (under?: number): Parameters<typeof withList>[1] => [{ format: 1, text: 'Part \0.' }, { format: 3, text: '\x01)' }, { format: 0, text: 'Clause \x02', ...(under === undefined ? {} : { under }) }];
    const order = [0, 1, 2, 1, 2, 0, 1, 2];
    const third = async (under?: number): Promise<string[]> => (await steps(clauses(under), ...order)).split('\n').filter((x) => /Clause/.test(x)).map((x) => /Clause (\d)/.exec(x)![1]);
    assert.deepEqual([await third(), await third(0), await third(1)], [['1', '1', '1'], ['1', '2', '3'], ['1', '2', '1']], 'after every level, after none, only after the first');
  });

  it('typed in the font Symbol: digits, spaces and the Greek letters', async () => {
    const own = (t: string): string => [...t].map((c) => String.fromCharCode(0xf000 + c.charCodeAt(0))).join('');
    const t = await word({ fonts: [['Times New Roman', 0], ['Symbol', 2]], runs: [['Yoğunluk '], [own('r = 7.8'), change(0x4a4f, u16(1))], [' kg, açı '], [own('q + 5'), change(0x4a4f, u16(1))], [', '], [own('\xfe'), change(0x4a4f, u16(1))], ['\r']] });
    assert.equal(t, 'Yoğunluk ρ = 7.8 kg, açı θ + 5, [sign]');
  });

  it('the empty document Windows makes (New › Word document) with a text in it', async () => {
    const s = oldDoc({ runs: [['Windows\'un verdiği boş belge\r']] });
    s.WordDocument.writeUInt16LE(0xc0, 2);
    assert.equal(await read_(s), 'Windows\'un verdiği boş belge');
  });

  it('Word 6 and 95: notes at the end, numbers and bullets, chapters in levels', async () => {
    const note = (t: string): OldDoc['runs'] => t.split(/(\x02)/).filter(Boolean).map((x) => [x, x === '\x02' ? u8(117, 1) : undefined]);
    const [main, foot, end, edge] = ['Gider\x02 %5 fazla\x02.\r\r', '\x02 dipnot: 2023.\r\r', '\x02 son not: 4711.\r\r', 'kutu\r'];
    let s = oldDoc({ version: 6, runs: note(main + foot + end + edge) });
    u32(main.length, foot.length, 0, 0, 0, end.length, 0, edge.length).copy(s.WordDocument, 52);
    s = withPart(s, 2, Buffer.concat([u32(main.indexOf('\x02'), main.length), u16(1)]), true);
    s = withPart(s, 3, u32(0, foot.length - 1, foot.length), true);
    s = withBytes(s, 0x1d2, Buffer.concat([u32(main.lastIndexOf('\x02'), main.length), u16(1)]));
    s = withBytes(s, 0x1da, u32(0, end.length - 1, end.length));
    assert.equal(await read_(s), 'Gider[^1] %5 fazla[^2].\n\nkutu\n\n[^1]: dipnot: 2023.\n[^2]: son not: 4711.');

    const no = numbered(10, { after: '.', start: 1 });
    const paras: Array<[string, Buffer?]> = [['Durdur', no], ['Kopyala', no], ['(not)', numbered(12)], ['Başlat', no], ['ara'], ['yeniden', numbered(10, { format: 4, before: '(', after: ')', start: 2 })], ['madde', numbered(11)]];
    assert.equal(await word({ version: 6, language: 0x41f, fonts: [['T', 162]], runs: paras.map(([t]) => [Buffer.concat([Buffer.from(t.replace('ş', '\xfe'), 'latin1'), u8(13)])]), paras: Object.fromEntries(paras.map(([, x], i) => [i, [0, x]])) }), '1. Durdur\n2. Kopyala\n\n(not)\n\n3. Başlat\n\nara\n\n(b) yeniden\n- madde');

    const chapters: Array<[string, number]> = [['Kapsam', 1], ['Terim', 2], ['Terimler', 2], ['Derin', 3], ['Kural', 1], ['Bir', 2], ['metin', 0], ['Iki', 2]];
    const doc = oldDoc({ version: 6, runs: chapters.map(([t]) => [`${t}\r`]), paras: Object.fromEntries(chapters.map(([, l], i) => [i, [0, l ? numbered(l) : undefined]])) });
    assert.equal(await read_(withChapters(doc, [{ after: '.' }, { after: '.', prev: true }, { format: 4, before: '(', after: ')' }])), '1. Kapsam\n  1.1. Terim\n  1.2. Terimler\n    (a) Derin\n2. Kural\n  2.1. Bir\n\nmetin\n\n  2.2. Iki');
  });

  it('Word 6 and 95: a note, a comment or a box in a numbered list does not end it, and has numbers of its own', async () => {
    const no = numbered(10, { after: '.', start: 3 });
    const [main, foot, talk, box] = ['Dur\rKop\x02ya\rBa\x05k\rBit\r', '\x02 dipnot\r\r', '\x05 emin mi?\r\r', 'kutu a\rkutu b\r'];
    const letters = main + foot + talk + box;
    const marks = [...letters].flatMap((c, i) => (/[\x02\x05]/.test(c) ? [i] : []));
    const lines = letters.split('\r').length - 1;
    let s = oldDoc({ version: 6, runs: letters.split(/([\x02\x05])/).map((x) => [x, /[\x02\x05]/.test(x) ? u8(117, 1) : undefined]), paras: Object.fromEntries([0, 1, 2, 3, lines - 2, lines - 1].map((i) => [i, [0, no]])) });
    u32(main.length, foot.length, 0, 0, talk.length, 0, box.length, 0).copy(s.WordDocument, 52);
    s = withPart(s, 2, Buffer.concat([u32(marks[0], main.length), u16(1)]), true);
    s = withPart(s, 3, u32(0, foot.length - 1, foot.length), true);
    s = withPart(s, 4, Buffer.concat([u32(marks[1], main.length), Buffer.alloc(20)]), true);
    s = withPart(s, 5, u32(0, talk.length - 1, talk.length), true);
    s = withPart(s, 36, Buffer.concat([u8(5), Buffer.from('\xdeule ', 'latin1')]), true);
    s.WordDocument.writeUInt16LE(0x41f, 6);
    assert.equal(await read_(s), '3. Dur\n4. Kop[^1]ya\n5. Ba [comment by Şule:  emin mi?]k\n6. Bit\n\n3. kutu a\n4. kutu b\n\n[^1]:  dipnot'.replace(/(:|\]:) {2}/g, '$1 '));
  });

  it('Word 6 and 95: a table\'s columns are numbered each on its own, or from one cell to the next where it says so', async () => {
    const no = numbered(10, { after: '.' });
    const over = numbered(10, { after: ')', across: true });
    const [one, two] = [numbered(1, { after: '.' }), numbered(2, { after: '.', prev: true })];
    const end = u8(24, 1, 25, 1);
    const table = (...cells: Array<[string, Buffer?] | '|'>): Promise<string> => word({ version: 6, runs: [['ön\r'], ...cells.map((c): [string] => [c === '|' ? '\x07' : c[0]]), ['son\r']], paras: { 0: [0, no], ...Object.fromEntries(cells.map((c, i) => [i + 1, [0, c === '|' ? end : Buffer.concat([u8(24, 1), c[1] ?? u8()])]])), [cells.length + 1]: [0, no] } });
    const grid = (...rows: string[]): string => `1. ön\n\n${rows[0]}\n| --- | --- |\n${rows.slice(1).join('\n')}\n\n1. son`;
    assert.equal(await table(['Vida\x07', no], ['12\x07'], '|', ['Somun\x07', no], ['14\x07'], '|', ['Kol\r', no], ['(yedek)\r'], ['Pim\x07', no], ['2\x07'], '|'), grid('| 1. Vida | 12 |', '| 2. Somun | 14 |', '| 3. Kol / (yedek) / 4. Pim | 2 |'));
    assert.equal(await table(['a\x07', no], ['b\x07', no], '|', ['c\x07', no], ['d\x07', no], '|'), grid('| 1. a | 1. b |', '| 2. c | 2. d |'));
    assert.equal(await table(['a\x07', over], ['b\x07', over], '|', ['c\x07', over], ['d\x07', over], '|'), grid('| 1) a | 2) b |', '| 3) c | 4) d |'));
    assert.equal(await table(['A\x07', one], ['x\x07'], '|', ['A1\x07', two], ['y\x07'], '|', ['A2\x07', two], ['z\x07'], '|'), grid('| 1. A | x |', '| 1.1. A1 | y |', '| 1.2. A2 | z |'));
  });

  it('Word 6 and 95: levels that only their own paragraphs describe have the number of the one over them, too', async () => {
    const level = [numbered(1, { after: '.' }), numbered(2, { after: '.', prev: true }), numbered(3, { format: 4, before: '(', after: ')', prev: true })];
    const all: Array<[string, number]> = [['Kapsam', 0], ['Terim', 1], ['Kural', 1], ['Ek', 2], ['Borç', 0], ['Ödeme', 1], ['Geç', 2]];
    assert.equal(await word({ version: 6, runs: all.map(([t]) => [`${t.replace('ş', '\xfe')}\r`]), paras: Object.fromEntries(all.map(([, l], i) => [i, [0, level[l]]])) }), '1. Kapsam\n  1.1. Terim\n  1.2. Kural\n    1.2.(a) Ek\n2. Borç\n  2.1. Ödeme\n    2.1.(a) Geç');
    // a list with its own look between chapters: the chapters after it are written as the section says again
    const list = numbered(1, { after: ')' });
    const mixed: Array<[string, Buffer]> = [['Kapsam', numbered(1)], ['a', list], ['b', list], ['Borç', numbered(1)], ['Ödeme', numbered(2)]];
    const s = oldDoc({ version: 6, runs: mixed.map(([t]) => [`${t}\r`]), paras: Object.fromEntries(mixed.map(([, x], i) => [i, [0, x]])) });
    assert.equal(await read_(withChapters(s, [{ after: '.' }, { after: '.', prev: true }])), '1. Kapsam\n2) a\n3) b\n4. Borç\n  4.1. Ödeme');
  });

  it('Word 6 and 95: the words of a numbering are in the letters of its font, or else of the document\'s language', async () => {
    const bytes = (h: string): string => Buffer.from(h, 'hex').toString('latin1');
    const steps = (language: number, before: string, how: { font?: number; fonts?: OldDoc['fonts'] } = {}): Promise<string> => word({ version: 6, language, runs: [['A\r'], ['B\r']], ...(how.fonts ? { fonts: how.fonts } : {}), paras: { 0: [0, numbered(10, { before: `${bytes(before)} `, after: '.', font: how.font })], 1: [0, numbered(10, { before: `${bytes(before)} `, after: '.', font: how.font })] } });
    const as = (w: string): string => `${w} 1. A\n${w} 2. B`;
    assert.equal(await steps(0x419, 'd1f2e0f2fcff'), as('Статья'));
    assert.equal(await steps(0x41f, 'de656b696c'), as('Şekil'));
    assert.equal(await steps(0x408, 'a2f1e8f1ef'), as('Άρθρο'));
    assert.equal(await steps(0x415, '437aeab69c'.replace('b69c', '9ce6')), as('Część'));
    // an English Word with a Russian font: of the numbering, or of the paragraph
    const fonts: OldDoc['fonts'] = [['Times New Roman', 0], ['Times New Roman Cyr', 204]];
    assert.equal(await steps(0x409, 'd1f2e0f2fcff', { fonts, font: 1 }), as('Статья'));
    assert.equal(await steps(0x409, 'd1f2e0f2fcff', { fonts: [fonts[1]] }), as('Статья'));
    // the chapters a section describes
    const s = oldDoc({ version: 6, language: 0x41f, runs: [['Giri\xfe\r'], ['Son\r']], paras: { 0: [0, numbered(1)], 1: [0, numbered(1)] } });
    assert.equal(await read_(withChapters(s, [{ before: '\xddlke ', after: ':' }])), 'İlke 1: Giriş\nİlke 2: Son');
  });

  it('a font that a style of paragraphs or letters says: signs, and which letters Word 6 means', async () => {
    const fonts: OldDoc['fonts'] = [['Times New Roman', 0], ['Wingdings', 2], ['Symbol', 2], ['Times New Roman Cyr', 204]];
    const font = (n: number): Buffer => change(0x4a4f, u16(n));
    const style = (n: number): Buffer => change(0x4a30, u16(n));
    const styles: Parameters<typeof withStyles>[1] = [[1, u8()], [1, font(1)], [2, font(1)], [2, font(2)]];
    const s = oldDoc({ fonts, runs: [['\uf06f\uf0d8\r'], ['kutu '], ['\uf06f', style(2)], [' ok '], ['\uf0fc', style(2)], [' açı '], ['\uf061', style(3)], [' ve '], ['\uf061', Buffer.concat([style(2), font(2)])], [' bilinmeyen '], ['\uf061'], [' '], ['\uf0b7'], ['\uf0b7', style(2)], ['\r']], paras: { 0: [1] } });
    assert.equal(await read_(withStyles(s, styles)), '☐➢\n\nkutu ☐ ok ✓ açı α ve α bilinmeyen [sign] •[sign]');
    const hi = Buffer.from('cff0e8e2e5f2', 'hex');
    const six = oldDoc({ version: 6, fonts, runs: [[hi, u8(80, 1, 0)], [' ve '], ['o', u8(80, 2, 0)], ['\r'], [hi], ['\r'], [hi], ['\r']], paras: { 1: [3], 2: [4] } });
    assert.equal(await read_(withStyles(six, [[1, u8()], [2, u8(93, 3, 0)], [2, u8(93, 1, 0)], [1, u8(93, 3, 0), numbered(10, { before: '\xb9', after: ')' })], [1, u8(93, 3, 0), numbered(10).subarray(0, 1)]], true)), 'Привет ve ☐\n\n№1) Привет\n\nПривет');
  });

  it('Word 95 with letters of two bytes, which are no Unicode; the small letters of the Japanese table', async () => {
    const wide = (letters: number, language: number, ...codes: number[]): Promise<string> => {
      const s = oldDoc({ version: 6, language, fonts: [['F', letters]], runs: [[Buffer.concat([...codes, 13].map((c) => u16(c)))]], flags: 0x1000 });
      s.WordDocument.writeUInt16LE(104, 2);
      s.WordDocument.writeUInt32LE(codes.length + 1, 52);
      return read_(s);
    };
    assert.equal(await wide(128, 0x411, 0x8abf, 0x8e9a, 0x82cc, 0x95b6, 0x8f91, 0x41, 0xb1), '漢字の文書Aｱ');
    assert.equal(await wide(0, 0x409, 0x93, 0x69, 0x74, 0x1092, 0x73, 0x20, 0x35, 0x20, 0x80, 0x94), '“it’s 5 €”');
    assert.equal(await wide(204, 0x419, 0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2), 'Привет');
    // (the font is a Chinese one, the letter is not)
    assert.equal(await wide(136, 0x404, 0x78, 0x1092, 0x78), 'x’x');
    assert.equal(await word({ version: 6, language: 0x411, fonts: [['MS Mincho', 128]], runs: [[Buffer.from('b1b2b38abf8e9ac3deb0c093fc97cdbcbdc3d18142', 'hex')], ['\r']] }), 'ｱｲｳ漢字ﾃﾞｰﾀ入力ｼｽﾃﾑ。');
  });

  it('Word 6 written with too little memory: the pages that are not in its list count, too', async () => {
    const cell = u8(24, 1);
    const lines = Array.from({ length: 20 }, (_, i): [string] => [`s${i}\r`]);
    const s = oldDoc({ version: 6, runs: [...lines, ['a\x07'], ['b\x07'], ['\x07'], ['son\r']], paras: { 20: [0, cell], 21: [0, cell], 22: [0, u8(24, 1, 25, 1)] } });
    const b = s.WordDocument;
    const at = 0x58 + 8 * 13;
    const [from, n] = [b.readUInt32LE(at), (b.readUInt32LE(at + 4) - 4) / 6];
    const first = b.readUInt16LE(from + 4 * (n + 1));
    Buffer.concat([u32(b.readUInt32LE(from), b.readUInt32LE(from + 4)), u16(first)]).copy(b, from);
    b.writeUInt32LE(10, at + 4);
    u16(0, first, 0, n).copy(b, 0x18a);
    assert.ok(n > 1 && (await read_(s)).endsWith('s19\n\n| a | b |\n| --- | --- |\n\nson'));
  });

  it('with a password, from before 1993, damaged, without a word in it', async () => {
    assert.equal(await refused('k.doc', compound(oldDoc({ runs: [['gizli\r']], flags: 0x100 }))), `k.doc: ${LOCKED}`);
    assert.equal(await refused('w2.doc', Buffer.from('dba52d000000000000000000', 'hex')), 'w2.doc: this Word file is from before 1993 and cannot be read – save it as a Word document (.docx)');
    assert.equal(await refused('bos.doc', compound(oldDoc({ runs: [['\r\r']] }))), 'bos.doc: there is no text in it');
    const whole = compound(oldDoc({ runs: [['Bir metin\r']] }));
    for (const n of [600, 1500, 3000]) assert.equal(await refused('yarim.doc', whole.subarray(0, n)), `yarim.doc: ${DAMAGED}`);
    const { WordDocument, '1Table': table } = oldDoc({ runs: [['Bir metin\r']] });
    assert.equal(await refused('t.doc', compound({ WordDocument, X: table })), `t.doc: ${DAMAGED}`, 'the list of its letters is missing');
    const far = Buffer.from(WordDocument);
    far.writeUInt32LE(0x7fffffff, 76);
    assert.equal((await read('uzun.doc', compound({ WordDocument: far, '1Table': table }))).text, 'Bir metin', 'it says it has more letters than there are');
  });
});

describe('.xls: the same as the workbook in today\'s format', () => {
  it('sheets (one hidden, one empty), dates, money, percent, formulas with what they came to, merged cells, a comment, a picture', async () => {
    const [old, now] = [await read('old.xls'), await read('excel.xlsx')];
    assert.equal(old.text, now.text.replace('=TRUE()', '=TRUE').replace('=FALSE()', '=FALSE'));
    assert.deepEqual([old.a.type, kindOf(old.a), old.a.text!.pictures], ['xls', 'Excel workbook, 4 sheets', 1]);
  });
  it('a text box, a chart; days counted from 1904', async () => {
    const { text: t } = await read('old-drawn.xls');
    assert.ok(t.includes('| 3 | bir / iki | 20 |\n\nText box: DİKKAT: ikinci çeyrek tahmindir / kullanmayın\n[chart]'), t);
    assert.ok((await read('old-1904.xls')).text.includes('| 1 | 2026-12-25 |'));
  });
});

describe('.xls: what only Excel writes', () => {
  const sheet = (...r: Rec[]): OldSheet[] => [{ name: 'S', rows: r }];
  const label = (ref: string, n: number): Rec => [0xfd, cellAt(ref), u32(n)];
  it('its list of texts, cut in the middle of one, of a letter\'s two bytes and between two; texts with fonts and with how they are read aloud', async () => {
    const wide = Buffer.from('ğüşiöç', 'utf16le');
    const list: Rec[] = [
      [0xfc, u32(5, 5), text('düz'), u16(6), u8(1), wide.subarray(0, 6)],
      // (what goes on says anew how its letters are written)
      [0x3c, u8(1), wide.subarray(6), u16(5), u8(0), Buffer.from('ab')],
      [0x3c, u8(1), Buffer.from('ığş', 'utf16le'), u16(4), u8(0x0c), u16(2), u32(6), Buffer.from('font'), u32(1, 2), Buffer.alloc(2)],
      [0x3c, Buffer.alloc(4), text('son')],
    ];
    const { text: t } = await read('t.xls', xls(sheet(label('A1', 0), label('B1', 1), label('C1', 2), label('D1', 3), label('E1', 4), label('F1', 99)), list));
    assert.deepEqual(rows(t), ['| 1 | düz | ğüşiöç | abığş | font | son |']);
  });

  it('numbers packed in every way, true and false, what went wrong, a text beside the list, a long one cut in two', async () => {
    const rk = (n: number): Buffer => u32(n);
    const half = Buffer.from('ş'.repeat(10), 'utf16le');
    const t = (await read('n.xls', xls(sheet(
      [0x27e, cellAt('A1'), rk((-7 << 2) | 2)], [0x27e, cellAt('B1'), rk((12345 << 2) | 3)], [0x27e, cellAt('C1'), rk(f64(1.5).readUInt32LE(4))], [0x27e, cellAt('D1'), rk((f64(150).readUInt32LE(4) | 1) >>> 0)],
      [0xbd, u16(1, 1), u16(0), rk((1 << 2) | 2), u16(0), rk((2 << 2) | 2), u16(0), rk((3 << 2) | 2), u16(3)],
      [0x205, cellAt('A3'), u8(1, 0)], [0x205, cellAt('B3'), u8(0, 0)], [0x205, cellAt('C3'), u8(7, 1)], [0x203, cellAt('D3'), f64(0.1 + 0.2)],
      [0x204, cellAt('A4'), text('doğrudan')], [0xd6, cellAt('B4'), text('renkli'), u8(1, 0, 0, 0)],
      [0x204, cellAt('C4'), u16(20), u8(1), half], [0x3c, u8(0), Buffer.from('y'.repeat(10))],
      [0x201, cellAt('E4')],
    )))).text;
    assert.deepEqual(rows(t), ['| 1 | -7 | 123.45 | 1.5 | 1.5 |', '| 2 |  | 1 | 2 | 3 |', '| 3 | TRUE | FALSE | #DIV/0! | 0.3 |', `| 4 | doğrudan | renkli | ${'ş'.repeat(10)}${'y'.repeat(10)} |`]);
  });

  it('dates, times, money and percent by the cell\'s own format or one of Excel\'s', async () => {
    const xf = (n: number): Rec => [0xe0, u16(0, n), Buffer.alloc(16)];
    const all: Rec[] = [[0x41e, u16(164), text('#,##0.00 "₺"')], [0x41e, u16(165), text('dd.mm.yyyy hh:mm')], xf(0), xf(14), xf(10), xf(164), xf(165), xf(46), xf(20)];
    const n = (ref: string, v: number, f: number): Rec => [0x203, cellAt(ref, f), f64(v)];
    const t = (await read('f.xls', xls(sheet(n('A1', 46381, 1), n('B1', 0.125, 2), n('C1', 1250.5, 3), n('D1', 46024.586805555555, 4), n('E1', 1.5, 5), n('F1', 0.395833333333, 6), n('G1', 7, 0)), all))).text;
    assert.deepEqual(rows(t), ['| 1 | 2026-12-25 | 12.5% | 1250.5 ₺ | 2026-01-02 14:05 | 36:00:00 | 09:30 | 7 |']);
  });

  it('dates in the formats of the Japanese, Chinese and Korean Excel, which the file does not write down; the same in today\'s format', async () => {
    const all = [27, 31, 36, 50, 54, 57, 58, 32, 33, 34, 55, 56, 49];
    const n = (ref: string, v: number, f: number): Rec => [0x203, cellAt(ref, f), f64(v)];
    const t = (await read('ja.xls', xls(sheet(...all.map((_, i) => n(`${'ABCDEFGHIJKLM'[i]}1`, 37438, i)), n('A2', 0.5625, 9), n('B2', 0.5625, 10), n('C2', 37438.5625, 11), n('D2', 0.5625, 7)), all.map((x): Rec => [0xe0, u16(0, x), Buffer.alloc(16)])))).text;
    const day = '2002-07-01';
    assert.deepEqual(rows(t), [`| 1 | ${[...Array<string>(7).fill(day), '00:00', '00:00', day, day, day, '37438'].join(' | ')} |`, `| 2 | 13:30 | 13:30 | ${day} 13:30 | 13:30 |`]);
    assert.deepEqual([showNumber('37438', BUILT_IN[56]), showNumber('0.25', BUILT_IN[55]), showNumber('', BUILT_IN[55])], [day, '06:00', '']);
  });

  it('a new line that is a carriage return alone does not cut the row in two', async () => {
    const t = (await read('cr.xls', xls(sheet([0x204, cellAt('A1'), text('Mavi\rkalem')], [0x203, cellAt('B1'), f64(5)], [0x204, cellAt('A2'), text('bir\r\niki\n\rüç')])))).text;
    assert.deepEqual(rows(t), ['| 1 | Mavi / kalem | 5 |', '| 2 | bir / iki / üç |']);
  });

  it('formulas: areas joined to one before a list of values, an array formula in one cell, the functions of Excel 2002', async () => {
    const s = (...p: Buffer[]): Buffer => Buffer.concat(p);
    const area = (r1: number, r2: number, c1: number, c2: number): Buffer => s(u8(0x25), u16(r1, r2, c1 | 0xc000, c2 | 0xc000));
    const joined = s(area(0, 2, 0, 0), area(0, 2, 2, 2), u8(0x10));
    const values = s(u8(2), u16(0), ...[1, 2, 3].map((n) => s(u8(1), f64(n))));
    const large = s(u8(0x26), u32(0), u16(joined.length), joined, u8(0x15), u8(0x60), Buffer.alloc(7), u8(0x41), u16(325), u8(0x22, 1), u16(4));
    const str = (t: string): Buffer => s(u8(0x17), text(t, true));
    const twice = s(area(1, 3, 0, 0), u8(0x1e), u16(2), u8(5));
    const t = (await read('dizi.xls', xls(sheet(
      formula('E1', large, 42, s(u16(2), u16(0, 2, 0, 0), u16(0, 2, 2, 2), values)), formula('E2', large, 42, s(u16(0), values)),
      formula('B2', s(u8(1), u16(1, 1)), 2), [0x221, u16(1, 3), u8(1, 1), u16(0), u32(0), u16(twice.length), twice], formula('B3', s(u8(1), u16(1, 1)), 4), formula('B4', s(u8(1), u16(1, 1)), 6),
      formula('C2', s(u8(1), u16(1, 2)), 12), [0x221, u16(1, 1), u8(2, 2), u16(0), u32(0), u16(twice.length + 4), twice, u8(0x22, 1), u16(4)],
      formula('D1', s(u8(0x24), u16(0, 0xc000), u8(0x41), u16(368)), CAME.text), [0x207, text('หนึ่งบาทถ้วน')], formula('D2', s(str('srv.app'), u8(0x16), str('EUR'), u8(0x42, 3), u16(379)), 2),
    )))).text;
    assert.equal(/^Formulas: (.*)$/m.exec(t)![1], ['E1: =SUM(LARGE((A1:A3,C1:C3),{1,2,3}))', 'E2: =SUM(LARGE((A1:A3,C1:C3),{1,2,3}))', 'B2:B4: {=A2:A4*2} (one array formula for all of them)', 'C2: {=SUM(A2:A4*2)}', 'D1: =BAHTTEXT(A1)', 'D2: =RTD("srv.app",,"EUR")'].join('; '));
    assert.ok(!t.includes('could not be read'), t);
  });

  it('a data table says once which cells take the values beside it', async () => {
    const table = (ref: string, r: number, c: number, flags: number, ...cells: number[]): Rec[] => [formula(ref, Buffer.concat([u8(2), u16(r, c)]), 1), [0x236, u16(r, r + 1), u8(c, c + 1), u16(flags), u16(...cells)]];
    const t = (await read('tablo.xls', xls(sheet(...table('B2', 1, 1, 0x0c, 9, 0, 9, 1), formula('C3', Buffer.concat([u8(2), u16(1, 1)]), 5), ...table('E2', 1, 4, 4, 9, 2, 0, 0), ...table('H2', 1, 7, 0, 9, 3, 0, 0))))).text;
    assert.equal(/^Formulas: (.*)$/m.exec(t)![1], ['B2:C3: {=TABLE(A10,B10)}', 'E2:F3: {=TABLE(C10,)}', 'H2:I3: {=TABLE(,D10)}'].map((x) => `${x} (one array formula for all of them)`).join('; '));
    assert.ok(!t.includes('could not be read') && t.includes('| 3 |  |  | 5 |'), t);
  });

  it('what a disk or another program left behind the last sheet does not count', async () => {
    const whole = book([{ name: 'S', rows: [[0x203, cellAt('A1'), f64(7)]] }]);
    for (const left of [Buffer.alloc(600), Buffer.alloc(600, 0xff), Buffer.from('some words of another file '.repeat(20)), Buffer.from([9, 8, 0xff]), Buffer.alloc(2)]) assert.deepEqual(rows((await read('artik.xls', compound({ Workbook: Buffer.concat([whole, left]) }))).text), ['| 1 | 7 |']);
    for (const how of ['rc4', 'mixed'] as const) assert.deepEqual(rows((await read('kilit.xls', lockedBook([{ name: 'S', rows: [[0x203, cellAt('A1'), f64(7)]] }], [], how, undefined, Buffer.alloc(600, 0xff)))).text), ['| 1 | 7 |']);
    // Excel 3 with the end sign of old disks behind it
    assert.deepEqual(rows((await read('uc.xls', Buffer.concat([records([0x209, u16(3, 0x10, 0)], [0x203, cellAt('A1'), f64(7)], [0x0a]), Buffer.alloc(128, 0x1a)]))).text), ['| 1 | 7 |']);
  });

  it('formulas as a person types them: functions, other sheets and files, names, lists of values; one filled over many cells is said once', async () => {
    const ref = (r: number, c: number, abs = false): Buffer => u16(r, abs ? c : c | 0xc000);
    const area = (r1: number, r2: number, c1: number, c2: number): Buffer => u16(r1, r2, c1 | 0xc000, c2 | 0xc000);
    const s = (...p: Buffer[]): Buffer => Buffer.concat(p);
    const str = (t: string): Buffer => s(u8(0x17), text(t, true));
    const int = (n: number): Buffer => s(u8(0x1e), u16(n));
    const func = (n: number): Buffer => s(u8(0x41), u16(n));
    const more = (args: number, n: number): Buffer => s(u8(0x42, args), u16(n));
    const all: Rec[] = [
      // this file, another one, the add-in; a name of the file, one of Excel's own, one of a later Excel
      [0x1ae, u16(3, 0x401)], [0x1ae, u16(1), text('\x01\x01C\x03fiyat\x03liste.xls'), text('Kur')], [0x23, u16(0), u32(0), text('ORAN', true)], [0x1ae, u16(1, 0x3a01)], [0x23, u16(0), u32(0), text('EDATE', true)],
      [0x17, u16(6), u16(0, 1, 1), u16(1, 0, 0), u16(2, 0xfffe, 0xfffe), u16(0, 0xffff, 0xffff), u16(0, 0, 2), u16(1, 0xfffe, 0xfffe)],
      [0x18, u16(0), u8(0, 3), u16(0, 0, 0), u32(0), u8(0), Buffer.from('KDV')], [0x18, u16(0x20), u8(0, 1), u16(0, 0, 1), u32(0), u8(0, 6)], [0x18, u16(2), u8(0, 13), u16(0, 0, 0), u32(0), u8(0), Buffer.from('_xlfn.IFERROR')],
    ];
    const f: Array<[string, Buffer, Buffer?]> = [
      ['=SUM(B2:B10)*1.2', s(u8(0x25), area(1, 9, 1, 1), u8(0x19, 0x10), u16(0), u8(0x1f), f64(1.2), u8(5))],
      ['=IF($A$1>=10,"evet ""ş""",-B2%)', s(u8(0x44), ref(0, 0, true), int(10), u8(0x0c), u8(0x19, 0x02), u16(9), str('evet "ş"'), u8(0x19, 0x08), u16(3), u8(0x44), ref(1, 1), u8(0x14, 0x13), u8(0x19, 0x08), u16(0), more(3, 1))],
      ['=(1+2)^3&TRUE', s(int(1), int(2), u8(3, 0x15), int(3), u8(7, 0x1d, 1, 8))],
      ['=VLOOKUP(A1,\'İki ay\'!A:C,3,FALSE)', s(u8(0x44), ref(0, 0), u8(0x3b), u16(0), area(0, 0xffff, 0, 2), int(3), u8(0x1d, 0), more(4, 102))],
      ['=ROUND(\'[liste.xls]Kur\'!$B$2,2)', s(u8(0x5a), u16(1), ref(1, 1, true), int(2), func(27))],
      ['=KDV+Print_Area+[liste.xls]!ORAN', s(u8(0x43), u16(1, 0), u8(0x43), u16(2, 0), u8(3), u8(0x59), u16(5, 1, 0), u8(3))],
      ['=EDATE(A1,1)', s(u8(0x39), u16(2, 1, 0), u8(0x44), ref(0, 0), int(1), more(3, 255))],
      ['=IFERROR(1/0,)', s(u8(0x23), u16(3, 0), int(1), int(0), u8(6, 0x16), more(3, 255))],
      ['=#REF!A1+#REF!', s(u8(0x3a), u16(3), ref(0, 0), u8(0x2a), u32(0), u8(3))],
      ['=SUM(\'S:Üç\'!A1,2:3)', s(u8(0x3a), u16(4), ref(0, 0), u8(0x25), area(1, 2, 0, 0xff), more(2, 4))],
      ['=MATCH(2,{1,2;"a""b",TRUE},0)', s(int(2), u8(0x60), Buffer.alloc(7), int(0), more(3, 64)), s(u8(1), u16(1), u8(1), f64(1), u8(1), f64(2), u8(2), text('a"b'), u8(4, 1), Buffer.alloc(7))],
      ['=CHOOSE(A1,1,2)', s(u8(0x44), ref(0, 0), u8(0x19, 0x04), u16(2), u16(0, 0, 0), int(1), int(2), more(3, 100))],
      ['=A1:B2 B:B', s(u8(0x25), area(0, 1, 0, 1), u8(0x25), area(0, 0xffff, 1, 1), u8(0x0f))],
      ['=#N/A', s(u8(0x1c, 0x2a))],
    ];
    const sheets: OldSheet[] = [
      { name: 'S', rows: [
        ...f.map(([, steps, values], i) => formula(`A${i + 1}`, steps, 1, values)),
        // a step nobody knows, a function nobody knows: the value stands, no formula is made up
        formula('A20', u8(0x18, 1, 2, 3, 4, 5), 5), formula('A21', s(int(1), func(700)), 6), formula('A22', u8(3), 7),
        // what it came to is not a number
        formula('A30', int(1), CAME.text), [0x207, text('sonuç ş')], formula('A31', int(1), CAME.yes), formula('A32', int(1), CAME.wrong(0x2a)), formula('A33', int(1), CAME.none),
        // filled down from C1: the cell to the left, doubled
        formula('C1', s(u8(1), u16(0, 2)), 2), [0x4bc, u16(0, 4), u8(2, 2, 0, 5), u16(9), u8(0x4c), u16(0, 0xc0ff), int(2), u8(5)], formula('C2', s(u8(1), u16(0, 2)), 4),
        formula('D1', s(u8(1), u16(0, 3)), 9), [0x221, u16(0, 1), u8(3, 3), u16(0), u32(0), u16(13), u8(0x25), area(0, 1, 0, 0), u8(0x19, 0x10), u16(0)],
      ] },
      { name: 'İki ay', rows: [] }, { name: 'Üç', rows: [] },
    ];
    const { text: t } = await read('ff.xls', xls(sheets, all));
    const said = /^Formulas: (.*)$/m.exec(t)![1].split('; ');
    assert.deepEqual(said, [...f.map(([x], i) => `A${i + 1}: ${x}`), 'A30: =1', 'A31: =1', 'A32: =1', 'A33: =1', 'C1:C5: =B1*2 (written for C1, filled over all of them)', 'D1:D2: {=SUM(A1:A2)} (one array formula for all of them)']);
    assert.match(t, /^\(3 formulas could not be read; what they come to is in the table\)$/m);
    assert.ok(t.includes('| 20 | 5 |\n| 21 | 6 |\n| 22 | 7 |\n| 30 | sonuç ş |\n| 31 | TRUE |\n| 32 | #N/A |'), t);
    assert.ok(t.includes('| 1 | 1 |  | 2 | 9 |\n| 2 | 1 |  | 4 |'), t);
  });

  it('sheets that are hidden, a chart alone, one that does not say where it begins; comments with who wrote them; only pictures are counted as pictures', async () => {
    const drawn = (kind: number, id: number, said?: string): Rec[] => [[0x5d, u16(0x15, 0x12, kind, id), Buffer.alloc(14), u32(0)], ...(said ? [[0x1b6, u16(0, 0, 0, 0, 0, said.length, 16), u32(0)] as Rec, [0x3c, u8(1), Buffer.from(said, 'utf16le')] as Rec, [0x3c, Buffer.alloc(16)] as Rec] : [])];
    const { a, text: t } = await read('s.xls', xls([
      { name: 'Açık', lost: true, rows: [[0x204, cellAt('A1'), text('bir')], ...drawn(0x19, 1, 'Ayşe:\nKDV dahil'), ...drawn(8, 2), ...drawn(6, 3, 'not kutusu'), ...drawn(7, 4, 'düğme'), ...drawn(5, 5), [0x809, u16(0x600, 0x20, 0, 0), u32(0, 0)], [0x203, cellAt('A9'), f64(9)], [0x0a], [0x1c, u16(0, 0, 0, 1), text('Ayşe')], [0xe5, u16(2), u16(0, 0, 0, 2), u16(1, 3, 1, 1)]] },
      { name: 'Gizli', hidden: 1, rows: [[0x204, cellAt('A1'), text('iki')]] }, { name: 'Çok gizli', hidden: 2, rows: [] }, { name: 'Grafik', kind: 2, rows: [] }, { name: 'Modül', kind: 6, rows: [] },
    ]));
    assert.equal(t, ['## Sheet: Açık', '', '| row | A |', '| --- | --- |', '| 1 | bir |', '', 'Merged cells: A1:C1, B2:B4', 'Comment on A1 by Ayşe: Ayşe: KDV dahil', 'Text box: not kutusu', '[chart]', '', '## Sheet: Gizli (hidden)', '', '| row | A |', '| --- | --- |', '| 1 | iki |', '', '## Sheet: Çok gizli (hidden)', '', '(empty)', '', '## Sheet: Grafik', '', '(a chart)', '', '## Sheet: Modül', '', '(not a table)'].join('\n'));
    assert.deepEqual([a.text!.pictures, a.text!.size], [1, '5 sheets']);
  });

  it('ends where the text may not be longer, and says at which row', async () => {
    const many = Array.from({ length: 2000 }, (_, i): Rec => [0x204, cellAt(`A${i + 1}`), text(`satır ${i + 1}`)]);
    const { a, text: t } = await read('cok.xls', xls([{ name: 'Veri', rows: many }, { name: 'Son', rows: [] }]), { textChars: 5000 });
    const last = rows(t).at(-1)!;
    assert.match(a.text!.until!, /^row \d+ of sheet Veri$/);
    assert.equal(last, `| ${Number(/\d+/.exec(a.text!.until!)![0]) - 1} | satır ${Number(/\d+/.exec(a.text!.until!)![0]) - 1} |`);
    assert.ok(t.length < 5500 && !t.includes('Son'), String(t.length));
  });

  it('a workbook whose structure alone is protected opens as in Excel, without a question; one with a password says so', async () => {
    const s: OldSheet[] = [{ name: 'Kilit', rows: [...Array.from({ length: 200 }, (_, i): Rec => [0x203, cellAt(`A${i + 1}`), f64(i)]), formula('B1', Buffer.concat([u8(0x1e), u16(5)]), 5)] }];
    for (const how of ['rc4', 'sha1', 'mixed'] as const) {
      const { text: t } = await read(`${how}.xls`, lockedBook(s, [], how));
      assert.equal(rows(t).length, 200, how);
      assert.ok(t.startsWith('## Sheet: Kilit') && t.includes('| 1 | 0 | 5 |') && t.includes('| 200 | 199 |') && t.includes('B1: =5'), `${how}\n${t}`);
    }
    for (const how of ['rc4', 'sha1'] as const) assert.equal(await refused('p.xls', lockedBook(s, [], how, 'gizli')), `p.xls: ${LOCKED}`);
    assert.equal(await refused('m.xls', xls(s, [], { version: 5, lock: [0x2f, u16(1, 2)] })), `m.xls: ${LOCKED}`);
    assert.equal(await refused('y.xls', xls(s, [], { lock: [0x2f, u16(1, 9, 9), Buffer.alloc(80)] })), `y.xls: ${LOCKED}`);
  });

  it('Excel 95: the letters of the file\'s own table, formulas and comments in its way', async () => {
    const t5 = (x: Buffer | string): Buffer => { const b = Buffer.from(x as string, 'latin1'); return Buffer.concat([u16(b.length), b]); };
    const r = (row: number, col: number): Buffer => Buffer.concat([u16(row | 0xc000), u8(col)]);
    const s = (...p: Buffer[]): Buffer => Buffer.concat(p);
    const { text: t } = await read('95.xls', xls([
      { name: 'Sat\xfd\xfe', rows: [
        [0x204, cellAt('A1'), t5('\xdeube')], [0x204, cellAt('B1'), t5('\xddzmir')],
        formula('A2', s(u8(0x25), u16(0xc000, 0xc000 | 4), u8(1, 1), u8(0x19, 0x10), u16(0)), 3),
        formula('B2', s(u8(0x3a), u16(0xffff), Buffer.alloc(8), u16(1, 1), r(0, 0), u8(0x17, 2), Buffer.from('\xfe\xfd', 'latin1'), u8(8)), CAME.text), [0x207, t5('\xf0')],
        formula('C2', s(u8(0x3a), u16(1), Buffer.alloc(8), u16(1, 1), r(0, 0)), 1), formula('D2', s(u8(0x43), u16(1), Buffer.alloc(12)), 1),
        [0x1c, u16(0, 0, 60), Buffer.from('uzun not: '.padEnd(60, '-'))], [0x1c, u16(0xffff, 0, 5), Buffer.from(' sonu')],
      ] },
      { name: 'Kur', rows: [] },
    ], [[0x42, u16(1254)], [0x18, u16(0), u8(0, 4), u16(0, 0, 0), u32(0), Buffer.from('ORAN')]], { version: 5 }));
    assert.ok(t.startsWith('## Sheet: Satış\n') && t.includes('| 1 | Şube | İzmir |\n| 2 | 3 | ğ | 1 | 1 |'), t);
    assert.ok(t.includes('Formulas: A2: =SUM(B1:B5); B2: =Kur!A1&"şı"; D2: =ORAN\n(1 formula could not be read; what it comes to is in the table)\n'), t);
    assert.ok(t.includes(`Comment on A1: ${'uzun not: '.padEnd(60, '-')} sonu`), t);
  });

  it('Excel 95: a text box has its words in its own record, after its name and its macro, also when it goes on in the next one', async () => {
    const box = (id: number, said: string, { name = '', macro = 0 } = {}): Buffer => {
      const [t, n] = [Buffer.from(said, 'latin1'), Buffer.from(name, 'latin1')];
      const even = (b: Buffer): Buffer => (b.length % 2 ? Buffer.concat([b, u8(0)]) : b);
      const head = Buffer.concat([u32(1), u16(6, id, 0), Buffer.alloc(16), u16(macro, 0, n.length, 0), Buffer.alloc(10), u16(t.length), Buffer.alloc(24)]);
      assert.equal(head.length, 70);
      return Buffer.concat([head, n.length ? even(Buffer.concat([u8(n.length), n])) : u8(), even(Buffer.alloc(macro, 0x41)), even(t), Buffer.alloc(16)]);
    };
    const long = box(4, 'uzun '.repeat(200).trim());
    const t = (await read('kutu.xls', xls([{ name: 'S', rows: [[0x5d, box(1, 'D\xddKKAT:\rtahmindir')], [0x5d, box(2, 'adl\xfd', { name: 'Kutu 2' })], [0x5d, box(3, 'makrolu', { name: 'Kutu', macro: 7 })],
      [0x5d, long.subarray(0, 480)], [0x3c, long.subarray(480)], [0x5d, u32(1), u16(6, 5, 0), Buffer.alloc(10)], [0x5d, u32(1), u16(2, 6, 0), Buffer.alloc(40)]] }], [[0x42, u16(1254)]], { version: 5 }))).text;
    assert.deepEqual(t.split('\n').slice(2), ['(empty)', '', 'Text box: DİKKAT: / tahmindir', 'Text box: adlı', 'Text box: makrolu', `Text box: ${'uzun '.repeat(200).trim()}`]);
  });

  it('Excel 2 to 4: records that are packed in nothing', async () => {
    const two = records([0x09, u16(2, 0x10)], [0x42, u16(1254)], [0x1e, u8(7), Buffer.from('General')], [0x1e, u8(8), Buffer.from('dd/mm/yy')], [0x43, u8(0, 0, 0, 0)], [0x43, u8(0, 0, 1, 0)],
      [0x04, u16(0, 0), u8(0, 0, 0, 4), Buffer.from('\xdeube', 'latin1')], [0x02, u16(0, 1), u8(0, 0, 0), u16(12)], [0x03, u16(1, 0), u8(1, 0, 0), f64(46381)], [0x05, u16(1, 1), u8(0, 0, 0), u8(1, 0)], [0x06, u16(2, 0), u8(0, 0, 0), CAME.text, u8(0, 0)], [0x07, u8(3), Buffer.from('son')], [0x0a]);
    const { a, text: t } = await read('iki.xls', two);
    assert.deepEqual(rows(t), ['| 1 | Şube | 12 |', '| 2 | 2026-12-25 | TRUE |', '| 3 | son |']);
    assert.deepEqual([a.type, kindOf(a)], ['xls', 'Excel workbook, 1 sheet']);
    const four = records([0x409, u16(4, 0x10, 0)], [0x41e, u16(0), u8(7), Buffer.from('General')], [0x41e, u16(0), u8(8), Buffer.from('dd/mm/yy')], [0x443, u8(0, 0), Buffer.alloc(10)], [0x443, u8(0, 1), Buffer.alloc(10)],
      [0x204, cellAt('A1'), u16(2), Buffer.from('ab')], [0x203, cellAt('B1', 1), f64(46381)], [0x406, cellAt('C1'), f64(4), u16(0, 0)], [0x0a]);
    const fourth = (await read('dort.xls', four)).text;
    assert.deepEqual(rows(fourth), ['| 1 | ab | 2026-12-25 | 4 |']);
    assert.ok(fourth.endsWith('(1 formula could not be read; what it comes to is in the table)'), fourth);
    // (the cells of a table of results are said with the table; an array formula is not read)
    for (const version of [3, 4]) {
      const cell = (ref: string, step: number): Rec => [version === 3 ? 0x206 : 0x406, cellAt(ref), f64(5), u16(0, 4), u8(step), Buffer.alloc(4)];
      const t = (await read('tablo4.xls', records([version === 3 ? 0x209 : 0x409, u16(version, 0x10, 0)], cell('B2', 2), [0x236, u16(1, 2), u8(1, 1), u16(4), u16(8, 0, 0, 0)], cell('B3', 2), cell('C1', 1), [0x0a]))).text;
      assert.ok(t.endsWith('Formulas: B2:B3: {=TABLE(A9,)} (one array formula for all of them)\n(1 formula could not be read; what it comes to is in the table)'), t);
    }
    // more than 63 ways a cell looks: the number stands before the cell
    const many = records([0x09, u16(2, 0x10)], ...['General', '0.00%', 'dd/mm/yy'].map((f): Rec => [0x1e, u8(f.length), Buffer.from(f)]), ...[...Array<number>(63).fill(0), 1, 2].map((f): Rec => [0x43, u8(0, 0, f, 0)]),
      [0x03, u16(0, 0), u8(1, 0, 0), f64(5)], [0x44, u16(64)], [0x03, u16(1, 0), u8(63, 2, 0), f64(46381)], [0x44, u16(63)], [0x03, u16(2, 0), u8(0x40 | 63, 0, 0), f64(0.5)], [0x0a]);
    assert.deepEqual(rows((await read('cok2.xls', many)).text), ['| 1 | 5 |', '| 2 | 2026-12-25 |', '| 3 | 50% |']);
  });

  it('an Excel 4 workbook: several sheets in one file, each with its own looks of the cells; a chart; a macro sheet', async () => {
    const part = (kind: number, name: string, ...rows: Rec[]): Rec[] => [[0x8f, u32(0), u8(name.length), Buffer.from(name, 'latin1')], [0x409, u16(4, kind, 0)], ...rows, [0x0a]];
    const formats = (...l: string[]): Rec[] => l.map((f): Rec => [0x41e, u16(0), u8(f.length), Buffer.from(f)]);
    const look = (n: number): Rec => [0x443, u8(0, n), Buffer.alloc(10)];
    const { a, text: t } = await read('kitap.xls', records([0x409, u16(4, 0x100, 0)], [0x42, u16(1254)], ...formats('General', 'dd/mm/yy'), look(0), look(1),
      ...part(0x10, 'Sat\xfd\xfe', [0x204, cellAt('A1'), u16(4), Buffer.from('\xdeube', 'latin1')], [0x203, cellAt('B1', 1), f64(46381)], [0x409, u16(4, 0x20, 0)], [0x203, cellAt('A9'), f64(9)], [0x0a]),
      ...part(0x10, 'Kur', ...formats('General', '0%'), look(1), [0x203, cellAt('A1'), f64(0.25)]), ...part(0x20, 'Grafik'), ...part(0x40, 'Makro'), [0x0a]));
    assert.equal(t, ['## Sheet: Satış', '', '| row | A | B |', '| --- | --- | --- |', '| 1 | Şube | 2026-12-25 |', '', '## Sheet: Kur', '', '| row | A |', '| --- | --- |', '| 1 | 25% |', '', '## Sheet: Grafik', '', '(a chart)', '', '## Sheet: Makro', '', '(not a table)'].join('\n'));
    assert.equal(kindOf(a), 'Excel workbook, 4 sheets');
  });

  it('damaged: cut off, a record longer than the file, none of a workbook\'s in it', async () => {
    const whole = xls(sheet(...Array.from({ length: 400 }, (_, i): Rec => [0x203, cellAt(`A${i + 1}`), f64(i)])));
    for (const n of [600, 3000, 6000]) assert.equal(await refused('yarim.xls', whole.subarray(0, n)), `yarim.xls: ${DAMAGED}`);
    const long = book(sheet([0x203, cellAt('A1'), f64(1)]));
    long.writeUInt16LE(0xfff0, long.length - 20);
    assert.equal(await refused('uzun.xls', compound({ Workbook: long })), `uzun.xls: ${DAMAGED}`);
    assert.equal(await refused('baska.xls', compound({ Workbook: Buffer.from('not a workbook at all') })), `baska.xls: ${DAMAGED}`);
    assert.equal(await refused('yok.xls', xls([])), 'yok.xls: it has no sheets in it – is it really an Excel file?');
  });
});

describe('what the old files are packed in', () => {
  const one = book([{ name: 'S', rows: [[0x203, cellAt('A1'), f64(7)]] }]);
  it('small and large parts, sectors of 4096 bytes, a table that needs a list of its own (over 7 MB)', async () => {
    const big = Buffer.concat([one, Buffer.alloc(8 * 1024 * 1024)]);
    for (const b of [compound({ Workbook: one }), compound({ Workbook: Buffer.concat([one, Buffer.alloc(5000)]), x: Buffer.alloc(100) }), compound({ x: Buffer.alloc(70), Workbook: Buffer.concat([one, Buffer.alloc(9000)]) }, { sector: 4096 }), compound({ x: Buffer.alloc(9_000_000), Workbook: big })]) assert.deepEqual(rows((await read('k.xls', b)).text), ['| 1 | 7 |']);
  });

  it('a ring in the table does not hold it, half a table does not either', async () => {
    assert.equal(await refused('halka.xls', compound({ Workbook: Buffer.concat([one, Buffer.alloc(9000)]) }, { ring: true })), `halka.xls: ${DAMAGED}`);
    assert.equal(await refused('bas.xls', compound({ Workbook: one }).subarray(0, 100)), `bas.xls: ${DAMAGED}`);
    const odd = compound({ Workbook: one });
    odd.writeUInt16LE(20, 30);
    assert.equal(await refused('sektor.xls', odd), `sektor.xls: ${DAMAGED}`);
  });

  it('what it is, is told by what is in it: a presentation, a mail, a locked file of today, something else', async () => {
    const x = Buffer.alloc(10);
    assert.equal(await refused('old.ppt'), 'old.ppt: the old .ppt format cannot be read – save it as a PowerPoint presentation (.pptx)');
    assert.equal(await refused('yanlis.xls', compound({ 'PowerPoint Document': x })), 'yanlis.xls: the old .ppt format cannot be read – save it as a PowerPoint presentation (.pptx)');
    assert.equal(await refused('posta.msg', compound({ '__substg1.0_0037001F': x, '__properties_version1.0': x })), 'posta.msg: Outlook messages cannot be read – save it as text or PDF');
    assert.equal(await refused('kilitli.docx', compound({ EncryptionInfo: x, EncryptedPackage: x })), `kilitli.docx: ${LOCKED}`);
    assert.equal(await refused('cizim.vsd', compound({ VisioDocument: x })), 'cizim.vsd: this old format cannot be read – save it as PDF, or as .docx, .xlsx or .pptx');
    assert.equal((await read('adsiz', bytesOf('old.doc'))).a.type, 'doc', 'without an ending');
    assert.equal((await read('ters.doc', bytesOf('old.xls'))).a.type, 'xls', 'with the other one\'s');
  });
});
