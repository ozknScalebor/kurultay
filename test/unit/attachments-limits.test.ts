import assert from 'node:assert/strict';
import { closeSync, existsSync, ftruncateSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import type { Worker } from 'node:worker_threads';
import { deflateRawSync } from 'node:zlib';
import { LIMITS } from '../../src/attachments/limits.js';
import { addAttachment, attachmentsDir, getAttachment, pathIn, removeAttachment, sweepAttachments, type Attachment } from '../../src/attachments/store.js';
import { bytesOf, docx, file, para, pdf, put, xlsx, zip } from '../attachment-files.js';
import { compound } from '../old-office-files.js';

/** How much a file may be, and files that are broken, protected or made to do harm: said in words, nothing hangs, nothing stays behind. */
const dir = mkdtempSync(join(tmpdir(), 'k-unit-limits-'));
before(() => { process.env.KURULTAY_HOME = join(dir, 'home'); });
const MB = 1024 * 1024;

const textOf = (a: Attachment): string => readFileSync(pathIn(a, a.text!.file), 'utf8');
const add = (name: string, data: string | Buffer, o?: Parameters<typeof addAttachment>[1]): Promise<Attachment> => addAttachment({ name, path: put(join(dir, 'in', name), data) }, o);
const refused = (p: Promise<Attachment>): Promise<string> => p.then((a) => assert.fail(`${a.name} was taken as ${a.type}`), (e: Error) => e.message);
/** a file of this many bytes, not written out: it begins with `head` */
const sized = (name: string, bytes: number, head: string): string => {
  const path = join(dir, name);
  const fd = openSync(path, 'w');
  writeSync(fd, head);
  ftruncateSync(fd, bytes);
  closeSync(fd);
  return path;
};
const kept = (): string[] => (existsSync(attachmentsDir()) ? readdirSync(attachmentsDir()) : []);

describe('the size of a file', () => {
  it('50 MB is the most: a byte more is refused before it is read or copied, with both sizes named', async () => {
    assert.equal(LIMITS.fileBytes, 50 * MB);
    const before = kept();
    const over = await refused(addAttachment({ name: 'fazla.pdf', path: sized('fazla.pdf', 50 * MB + 1, '%PDF-1.4') }));
    assert.equal(over, 'fazla.pdf: it is too large – 50.1 MB, and a file may have 50 MB');
    // at the limit and one below it is read: what is wrong with these is what is in them
    for (const bytes of [50 * MB, 50 * MB - 1]) assert.equal(await refused(addAttachment({ name: 'tam.pdf', path: sized('tam.pdf', bytes, '%PDF-1.4') })), 'tam.pdf: it is damaged or not complete – save it again and attach that one');
    // from the clipboard: its size alone, or what is in it
    assert.match(await refused(addAttachment({ name: 'pano.txt', bytes: 50 * MB + 1 })), /^pano\.txt: it is too large – 50\.1 MB/);
    assert.match(await refused(addAttachment({ name: 'pano.txt', data: new Uint8Array(50 * MB + 1) })), /too large/);
    assert.deepEqual(kept(), before, 'nothing of them is kept');
  });

  it('nothing in it', async () => {
    assert.equal(await refused(add('bos.txt', '')), 'bos.txt: it is empty');
    assert.equal(await refused(addAttachment({ name: 'pano.png', data: new Uint8Array(0) })), 'pano.png: it is empty');
    assert.equal(await refused(add('bosluk.txt', ' \n\t\n ')), 'bosluk.txt: there is no text in it');
  });

  it('one byte, two, three: read as text, as they are', async () => {
    for (const s of ['1', 'ab', 'x\ny']) assert.equal(textOf(await add('kisa.txt', s)), s);
  });

  it('a picture more than a model takes: said', async () => {
    const big = Buffer.concat([bytesOf('picture.png'), Buffer.alloc(LIMITS.viewBytes)]);
    assert.match(await refused(add('buyuk.png', big)), /^buyuk\.png: the picture is too large for a model \(6\.1 MB\) – make it smaller$/);
    // (the window makes it smaller: that one is taken)
    const a = await addAttachment({ name: 'buyuk.png', path: put(join(dir, 'buyuk.png'), big), view: `data:image/png;base64,${bytesOf('picture.png').toString('base64')}` });
    assert.equal(a.bytes, big.length);
  });

  it('a very long text: the first 4 million characters, cut at the end of a line, and said', async () => {
    assert.equal(LIMITS.textChars, 4_000_000);
    const line = `${'satır '.repeat(16)}\n`;
    const whole = line.repeat(Math.ceil(4_000_000 / line.length) + 10);
    const a = await add('log.txt', whole);
    assert.equal(a.text!.until, 'the first 4,000,000 characters');
    assert.ok(a.text!.chars <= 4_000_000 && a.text!.chars > 3_999_000, String(a.text!.chars));
    assert.ok(whole.startsWith(textOf(a)) && whole[a.text!.chars] === '\n', 'whole lines');
    // exactly as much as there may be: all of it, nothing said
    const all = await add('tam.txt', whole.slice(0, 4_000_000));
    assert.deepEqual([all.text!.chars, all.text!.until], [4_000_000, undefined]);
    // no line to cut at: not in the middle of a letter
    const faces = await add('yuz.txt', '😀'.repeat(60), { textChars: 101 });
    assert.equal(textOf(faces), '😀'.repeat(50));
  });

  it('a long workbook ends at a row, a long PDF at a page, a long OpenDocument table at a row: where, is said', async () => {
    const rows = Array.from({ length: 500 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c><c r="B${i + 1}" t="inlineStr"><is><t>değer ${i + 1}</t></is></c></row>`).join('');
    const a = await add('uzun.xlsx', xlsx({ Veri: rows, Son: '<row r="1"><c r="A1"><v>1</v></c></row>' }), { textChars: 3000 });
    const last = Number(/row (\d+) of sheet Veri/.exec(a.text!.until!)![1]);
    assert.ok(textOf(a).includes(`| ${last - 1} | ${last - 1} |`) && !textOf(a).includes(`| ${last} | ${last} |`), a.text!.until);
    const p = await add('uzun.pdf', pdf(Array.from({ length: 30 }, (_, i) => [`page number ${i + 1}`, 'x'.repeat(200)])), { textChars: 2000 });
    const page = Number(/^page (\d+)$/.exec(p.text!.until!)![1]);
    assert.ok(textOf(p).includes(`page number ${page - 1}\n`) && !textOf(p).includes(`page number ${page}\n`), p.text!.until);
    assert.equal(p.text!.size, '30 pages', 'how many there are, not how many were read');
  });
});

describe('large files', () => {
  it('a hundred thousand rows, and a thousand pages: read in seconds, and nothing else waits meanwhile', async () => {
    const rows = Array.from({ length: 100_000 }, (_, i) => `<row r="${i + 1}"><c r="A${i + 1}"><v>${i + 1}</v></c><c r="B${i + 1}" t="inlineStr"><is><t>müşteri ${i + 1}</t></is></c></row>`).join('');
    const book = put(join(dir, 'yuzbin.xlsx'), xlsx({ Veri: rows }));
    const pages = put(join(dir, 'bin.pdf'), pdf(Array.from({ length: 1000 }, (_, i) => [`page number ${i + 1}`, 'a line of it'])));
    // how long this process was held at a time
    let held = 0;
    let last = Date.now();
    const beat = setInterval(() => { held = Math.max(held, Date.now() - last - 20); last = Date.now(); }, 20);
    const [x, p] = await Promise.all([addAttachment({ name: 'yuzbin.xlsx', path: book }), addAttachment({ name: 'bin.pdf', path: pages })]);
    clearInterval(beat);
    assert.ok(textOf(x).includes('| 100000 | 100000 | müşteri 100000 |'));
    assert.ok(textOf(p).includes('page number 1000\n'));
    assert.equal(p.text!.size, '1000 pages');
    assert.ok(held < 2000, `the app was held for ${held} ms`);
  });

  it('reading that does not end is stopped and said; the next file is read', async () => {
    assert.equal(LIMITS.readMs, 60_000);
    const path = put(join(dir, 'yavas.pdf'), pdf(Array.from({ length: 300 }, (_, i) => [`page ${i}`])));
    assert.match(await refused(addAttachment({ name: 'yavas.pdf', path }, { readMs: 1 })), /^yavas\.pdf: reading it took longer than 0 seconds$/);
    assert.equal((await addAttachment({ name: 'yavas.pdf', path })).text!.size, '300 pages');
  });

  it('one that is stopped, or takes too long, has ended when that is said: Windows removes no file that is open, and its folder stayed', async () => {
    const path = put(join(dir, 'dur.pdf'), pdf(Array.from({ length: 300 }, (_, i) => [`page ${i}`])));
    const before = kept();
    let reading = 0;
    const count = (w: Worker): void => { reading++; w.once('exit', () => reading--); };
    process.on('worker', count);
    try {
      const stop = new AbortController();
      process.once('worker', () => setTimeout(() => stop.abort(new Error('stopped')), 5));
      assert.deepEqual([await refused(addAttachment({ name: 'dur.pdf', path }, { signal: stop.signal })), reading, kept()], ['stopped', 0, before]);
      assert.deepEqual([await refused(addAttachment({ name: 'dur.pdf', path }, { readMs: 1 })), reading, kept()], ['dur.pdf: reading it took longer than 0 seconds', 0, before]);
      await addAttachment({ name: 'dur.pdf', path });
      assert.equal(reading, 0);
    } finally {
      process.off('worker', count);
    }
  });
});

describe('broken files', () => {
  it('cut in the middle: a PDF, Word, Excel and PowerPoint file', async () => {
    for (const name of ['three-pages.pdf', 'word.docx', 'excel.xlsx', 'slides.pptx', 'text.odt']) {
      const b = bytesOf(name);
      const m = await refused(add(`yarim-${name}`, b.subarray(0, Math.floor(b.length / 2)))).catch((e: Error) => e.message);
      assert.match(m, /it is damaged or not complete – save it again and attach that one$/, name);
    }
  });

  it('a part of it is broken XML, or is not there', async () => {
    assert.match(await refused(add('a.docx', docx('<w:p><w:r><w:t>açık'))), /damaged/);
    assert.match(await refused(add('b.docx', zip({ '[Content_Types].xml': '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>' }))), /^b\.docx: .*Word/);
    assert.match(await refused(add('c.xlsx', xlsx({}))), /it has no sheets in it/);
  });

  it('protected with a password: a PDF, and an Office file (packed in the old format then)', async () => {
    assert.match(await refused(addAttachment({ name: 'password.pdf', path: file('password.pdf') })), /^password\.pdf: it is protected with a password – save it without one and attach that$/);
    const locked = compound({ EncryptionInfo: Buffer.alloc(224, 1), EncryptedPackage: Buffer.alloc(6000, 1) });
    for (const name of ['sifreli.docx', 'sifreli.xlsx']) assert.match(await refused(add(name, locked)), /it is protected with a password – save it without one and attach that$/);
    assert.match(await refused(add('sifreli.odt', zip({ mimetype: 'application/vnd.oasis.opendocument.text', 'META-INF/manifest.xml': '<m><manifest:encryption-data/></m>', 'content.xml': 'x' }))), /protected with a password/);
  });

  it('a picture the window could not open', async () => {
    const half = bytesOf('photo.jpg').subarray(0, 300);
    assert.equal(await refused(addAttachment({ name: 'yarim.jpg', path: put(join(dir, 'yarim.jpg'), half), unseen: true })), 'yarim.jpg: the picture could not be opened – it is damaged, not complete or far too large');
    // (it was no picture at all: told by what it is)
    assert.equal((await addAttachment({ name: 'yazi.png', path: put(join(dir, 'yazi.png'), 'words'), unseen: true })).type, 'text');
  });
});

describe('files made to do harm', () => {
  it('a zip bomb: 1 GB packed into 1 MB is let go, and quickly', async () => {
    const packed = deflateRawSync(Buffer.alloc(1024 * MB), { level: 9 });
    const t = Date.now();
    assert.match(await refused(add('bomba.docx', zip({
      '[Content_Types].xml': '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      '_rels/.rels': '<Relationships><Relationship Id="r1" Type="x/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/document.xml': { packed, size: 1024 * MB },
    }))), /^bomba\.docx: what is packed in it is far too large to read$/);
    // (the size it says is a lie, too)
    assert.match(await refused(add('yalanci.docx', zip({
      '[Content_Types].xml': '<Types><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
      '_rels/.rels': '<Relationships><Relationship Id="r1" Type="x/officeDocument" Target="word/document.xml"/></Relationships>',
      'word/document.xml': { packed, size: 1000 },
    }))), /far too large to read|damaged/);
    assert.ok(Date.now() - t < 20_000, `${Date.now() - t} ms`);
  });

  it('XML that names a file of this computer, or grows by itself: nothing is fetched, nothing grows', async () => {
    const secret = put(join(dir, 'gizli.txt'), 'COK GIZLI');
    const a = await add('xxe.docx', docx(para('önce &x; sonra'), {}, `<!DOCTYPE d [<!ENTITY x SYSTEM "file://${secret}">]>`));
    assert.ok(!textOf(a).includes('GIZLI') && textOf(a).includes('önce'), textOf(a));
    const lol = ['<!DOCTYPE d [<!ENTITY a "hahaha">', ...Array.from({ length: 12 }, (_, i) => `<!ENTITY ${String.fromCharCode(98 + i)} "${`&${String.fromCharCode(97 + i)};`.repeat(10)}">`), ']>'].join('');
    const b = await add('lol.docx', docx(para('gülme &m; bitti'), {}, lol));
    assert.ok(textOf(b).length < 200 && textOf(b).includes('bitti'), textOf(b).slice(0, 300));
  });

  it('nested without end', async () => {
    assert.match(await refused(add('derin.docx', docx(`${'<w:p>'.repeat(50_000)}${'</w:p>'.repeat(50_000)}`))), /damaged|too complex/);
  });

  it('a zip whose parts are named outside of it: they are never written anywhere', async () => {
    const a = await add('kacak.docx', docx(para('metin'), { '../../kacak.txt': 'x', '/etc/kacak': 'x' }));
    assert.equal(textOf(a), 'metin');
    assert.deepEqual(readdirSync(join(attachmentsDir(), a.id)).sort(), ['kacak.docx', 'meta.json', 'text.md']);
  });
});

describe('a file that is not there, or not one', () => {
  it('a folder, a file that went or was moved after it was chosen, one with no permission', async () => {
    mkdirSync(join(dir, 'klasor'), { recursive: true });
    assert.equal(await refused(addAttachment({ name: 'klasor', path: join(dir, 'klasor') })), 'klasor: a folder cannot be attached – attach the files in it');
    assert.equal(await refused(addAttachment({ name: 'yok.pdf', path: join(dir, 'yok.pdf') })), 'yok.pdf: it is not there any more');
    assert.equal(await refused(addAttachment({ name: 'x', path: 'goreli/yol.txt' })), 'x: it is not there');
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const p = put(join(dir, 'yasak.txt'), 'x');
      chmodSync(p, 0);
      assert.match(await refused(addAttachment({ name: 'yasak.txt', path: p })), /it could not be read/);
    }
    if (process.platform !== 'win32') {
      symlinkSync('/dev/zero', join(dir, 'sonsuz'));
      assert.equal(await refused(addAttachment({ name: 'sonsuz', path: join(dir, 'sonsuz') })), 'sonsuz: it is not a file');
    }
  });

  it('names: long, Turkish, a smiley, spaces, quotes, one Windows keeps for itself – kept for the person, plain for a shell', async () => {
    const names: Array<[string, string]> = [
      ['Şartname (son hâli) – ığüşöç.txt', 'Sartname-son-hali-iguso'],
      ['😀.txt', 'file.txt'],
      ['con.txt', 'file-con.txt'],
      ["a'; rm -rf $HOME `x`.txt", 'a-rm--rf-HOME-x.txt'],
      ['..', 'file'],
      [`${'u'.repeat(300)}.txt`, `${'u'.repeat(60)}`],
      ['C:\\Users\\ali\\not.txt', 'not.txt'],
    ];
    for (const [name, start] of names) {
      const a = await addAttachment({ name, data: Buffer.from('metin') });
      assert.ok(a.file.startsWith(start), `${name} → ${a.file}`);
      assert.match(a.file, /^[\w.-]+$/);
      assert.equal(readFileSync(pathIn(a), 'utf8'), 'metin');
      assert.ok(a.name.length <= 200);
    }
    assert.equal((await addAttachment({ name: names[0][0], data: Buffer.from('x') })).name, names[0][0]);
  });

  it('two files with one name, and a file called as Kurultay\'s own: each its own folder, none overwritten', async () => {
    const [a, b] = await Promise.all([add('ayni.txt', 'bir'), addAttachment({ name: 'ayni.txt', data: Buffer.from('iki') })]);
    assert.notEqual(a.id, b.id);
    assert.deepEqual([textOf(a), textOf(b)], ['bir', 'iki']);
    const long = await add('text.md', `${'uzun '.repeat(1000)}`);
    assert.deepEqual([long.file, long.text!.file], ['file-text.md', 'text.md']);
    assert.equal(readFileSync(pathIn(long), 'utf8'), `${'uzun '.repeat(1000)}`);
    const meta = await add('meta.json', '{"mine":1}');
    assert.equal(readFileSync(pathIn(meta), 'utf8'), '{"mine":1}');
    assert.equal(getAttachment(meta.id)?.name, 'meta.json');
    // (made smaller by the window: the file the person gave is still theirs)
    const view = await addAttachment({ name: 'View.PNG', path: file('picture.png'), view: `data:image/png;base64,${bytesOf('dot.png').toString('base64')}` });
    assert.deepEqual(readFileSync(pathIn(view)), bytesOf('picture.png'));
    assert.deepEqual(readFileSync(pathIn(view, view.view!.file)), bytesOf('dot.png'));
  });
});

describe('what is kept', () => {
  it('the original stays when the person moves or deletes theirs; removing takes all of it, and only it', async () => {
    const a = await add('gidecek.txt', 'x');
    const b = await add('kalacak.txt', 'y');
    rmSync(join(dir, 'in', 'gidecek.txt'));
    assert.equal(textOf(a), 'x');
    removeAttachment(a.id);
    assert.equal(getAttachment(a.id), undefined);
    assert.ok(!existsSync(join(attachmentsDir(), a.id)));
    assert.equal(textOf(b), 'y');
    // an id is never a path
    for (const id of ['..', '../..', '', b.id.toUpperCase(), `${b.id}/..`]) { removeAttachment(id); assert.equal(getAttachment(id), undefined); }
    assert.equal(textOf(b), 'y');
  });

  it('files no text names any more go after a while; a new one waits to be sent', async () => {
    const [used, old, fresh] = [await add('u.txt', 'u'), await add('o.txt', 'o'), await add('f.txt', 'f')];
    const hours = (h: number): Date => new Date(Date.now() - h * 3_600_000);
    for (const a of [used, old]) utimesSync(join(attachmentsDir(), a.id), hours(2), hours(2));
    assert.deepEqual(sweepAttachments(new Set([used.id]), 3_600_000).filter((id) => [used.id, old.id, fresh.id].includes(id)), [old.id]);
    assert.ok(getAttachment(used.id) && getAttachment(fresh.id) && !getAttachment(old.id));
  });
});
