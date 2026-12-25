import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { before, describe, it } from 'node:test';
import { addAttachment, getAttachment, markOf, pathIn, pictureUrl, type Attachment } from '../../src/attachments/store.js';
import { showNumber } from '../../src/attachments/office.js';
import { tellAgent } from '../../src/attachments/tell.js';
import { bytesOf, docx, file, odt, para, pdf, put, xlsx, zip } from '../attachment-files.js';

/**
 * Every kind of file one can attach, read as a model gets it. The samples were written by the programs people use
 * (Word's and Excel's own format by python-docx, openpyxl and LibreOffice; PDFs by LibreOffice and reportlab), see
 * test/fixtures/attachments/make.py; what those do not write is built here.
 */
const dir = mkdtempSync(join(tmpdir(), 'k-unit-files-'));
before(() => { process.env.KURULTAY_HOME = join(dir, 'home'); });

const textOf = (a: Attachment): string => readFileSync(pathIn(a, a.text!.file), 'utf8');
const read = async (name: string, data?: string | Buffer): Promise<{ a: Attachment; text: string }> => {
  const a = await addAttachment({ name, path: data === undefined ? file(name) : put(join(dir, 'in', name), data) });
  return { a, text: a.text ? textOf(a) : '' };
};
const refused = async (name: string, data?: string | Buffer): Promise<string> => read(name, data).then(({ a }) => assert.fail(`${name} was taken as ${a.type}`), (e: Error) => e.message);
/** every one of these stands in the text, in this order */
const inOrder = (text: string, parts: string[]): void => {
  let at = 0;
  for (const p of parts) {
    const i = text.indexOf(p, at);
    assert.ok(i >= 0, `"${p}" is not there (after ${JSON.stringify(text.slice(Math.max(0, at - 40), at))}):\n${text}`);
    at = i + p.length;
  }
};

describe('Word documents', () => {
  const parts = [
    'Page header: Gizli – şirket içi', '# Ödeme Servisi Şartnamesi', '# Amaç',
    'İğdır şubesi için günlük ödeme limiti 1.250,00 TL olacak.',
    '- Birinci madde\n  - Alt madde\n- İkinci madde\n1. Önce doğrula\n2. Sonra kaydet',
    '| Alan | Tip | Not |\n| --- | --- | --- |\n| tutar | decimal | boş\\|olamaz |\n| para / iç, tablo | string | TRY / USD |',
    'yatay birleşik', 'dikey birleşik', '| a | b |  |',
    'Ayrıntı: şartname sayfası (https://example.com/spec)',
    // tracked: 30 was deleted, 45 inserted
    'Süre 45 gün', 'sol\tsağ',
    '[picture: Akış şeması]', 'Tutar kuruşa yuvarlanır[^1]',
    'Bu bölüm tartışmalı. [comment by Ayşe: Hukuk bakmalı]', '[^1]: TCMB kuralı, banker yuvarlaması',
  ];
  it('headings, lists in their levels, tables (one inside another, merged cells), a link, changes, a footnote, a comment, the header, the picture\'s place – in the document\'s order', async () => {
    const { a, text } = await read('word.docx');
    inOrder(text, parts);
    assert.ok(!text.includes('30'), 'the deleted text is not there');
    assert.equal(a.type, 'docx');
    assert.equal(a.text!.pictures, 1);
    assert.equal(a.text!.chars, text.length);
    assert.equal(a.text!.lines, text.split('\n').length);
  });

  it('with macros (.docm), and as LibreOffice writes it', async () => {
    assert.equal((await read('macro.docm')).text, (await read('word.docx')).text);
    const { text } = await read('word-libreoffice.docx');
    inOrder(text, parts);
  });

  it('text boxes, symbols, a field, hidden and moved text, an equation, a chart: what stands on the page, once', async () => {
    const box = `<w:p><w:r><mc:AlternateContent xmlns:mc="mc"><mc:Choice Requires="wps"><w:drawing><w:txbxContent>${para('kutudaki not')}</w:txbxContent></w:drawing></mc:Choice><mc:Fallback><w:pict><w:txbxContent>${para('kutudaki not')}</w:txbxContent></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
    const moved = '<w:p><w:moveFrom><w:r><w:t>eski yer</w:t></w:r></w:moveFrom><w:moveTo><w:r><w:t>yeni yer</w:t></w:r></w:moveTo></w:p>';
    const field = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>HYPERLINK "x"</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>görünen</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    const math = '<w:p><m:oMath xmlns:m="m"><m:r><m:t>a+b=c</m:t></m:r></m:oMath></w:p>';
    const { text } = await read('built.docx', docx(box + moved + field + math + para('A &amp; B &lt;tag&gt; &#x131; &#8364;')));
    assert.equal(text.split('kutudaki not').length - 1, 1, text);
    assert.ok(text.includes('yeni yer') && !text.includes('eski yer'), text);
    assert.ok(text.includes('görünen') && !text.includes('HYPERLINK'), text);
    assert.ok(text.includes('a+b=c'), text);
    assert.ok(text.includes('A & B <tag> ı €'), text);
  });

  it('only pictures in it: said, with what to do', async () => {
    assert.equal(await refused('only-picture.docx'), 'only-picture.docx: there is no text in it, only pictures – attach the pictures themselves');
  });
});

describe('Excel workbooks', () => {
  const parts = [
    '## Sheet: Satış', '| row | A | B | C | D | E | F |', '| 1 | Şube | Tarih | Tutar | Oran | Onay | Saat |',
    '| 2 | İzmir | 2026-12-25 | 1250.5 ₺ | 12.5% | TRUE | 09:30 |', '| 3 | Iğdır | 2026-01-02 14:05 | 99 ₺ | 100% | FALSE | 23:59:59 |',
    // (row 4 is empty: the rows keep their own numbers)
    '| 5 | Toplam |  | 1349.5 ₺ |', '| 7 | iki / satır \\| boru | #DIV/0! |', '| 9 | Birleşik başlık |',
    'C5: =SUM(C2:C3)', 'Merged cells: A9:C9', 'Comment on C2', 'KDV dahil',
    '## Sheet: Gizli (hidden)', '| 2 |  | gizli değer |', '## Sheet: Boş\n\n(empty)', '## Sheet: Resimli', '| 1 | altta resim |',
  ];
  it('every sheet (hidden, empty), dates, times, money, percent, yes/no, errors, empty and merged cells, what a formula comes to and the formula, comments', async () => {
    const { a, text } = await read('excel.xlsx');
    inOrder(text, parts);
    assert.equal(a.text!.size, '4 sheets');
    assert.equal(a.text!.pictures, 1);
    assert.equal((await read('macro.xlsm')).text, text, 'with macros (.xlsm)');
  });

  it('made by a program that did not calculate: the formulas themselves', async () => {
    const { text } = await read('excel-no-values.xlsx');
    inOrder(text, ['| 5 | Toplam |  | =SUM(C2:C3) |', '=1/0', 'Comment on C2 by Ayşe: KDV dahil']);
  });

  it('dates that count from 1904 (older Macs)', async () => {
    assert.ok((await read('excel-1904.xlsx')).text.includes('| 1 | 2026-12-25 |'));
  });

  it('texts in the cells themselves, cells with no address, a date written as text, sheets in the book\'s order', async () => {
    const rows = '<row r="2"><c t="inlineStr"><is><t>bir</t></is></c><c t="str"><v>iki</v></c><c t="d"><v>2026-12-25T00:00:00</v></c><c t="b"><v>0</v></c><c><v>1e3</v></c></row>';
    const { text, a } = await read('built.xlsx', xlsx({ 'İkinci': rows, Birinci: '<row r="1"><c r="C1"><v>5</v></c></row>' }));
    inOrder(text, ['## Sheet: İkinci', '| 2 | bir | iki | 2026-12-25 | FALSE | 1000 |', '## Sheet: Birinci', '| 1 |  |  | 5 |']);
    assert.equal(a.text!.size, '2 sheets');
  });

  it('numbers as they are shown', () => {
    assert.equal(showNumber('0.1', undefined), '0.1');
    assert.equal(showNumber('0.30000000000000004', undefined), '0.3', 'the last digits of a float are nobody\'s');
    assert.equal(showNumber('0.075', 'percent'), '7.5%');
    assert.equal(showNumber('1', 'date'), '1900-01-01');
    assert.equal(showNumber('59', 'date'), '1900-02-28');
    assert.equal(showNumber('61', 'date'), '1900-03-01', 'Excel counts a 29 February 1900 that never was');
    assert.equal(showNumber('46381', 'date'), '2026-12-25');
    assert.equal(showNumber('46381.5', 'date'), '2026-12-25 12:00');
    assert.equal(showNumber('0.999994', 'time'), '23:59:59');
    assert.equal(showNumber('1.5', 'span'), '36:00:00');
    assert.equal(showNumber('-5', 'date'), '-5');
    assert.equal(showNumber('yok', 'date'), 'yok');
    assert.equal(showNumber('12', { money: 'TL' }), '12 TL');
  });
});

describe('PowerPoint presentations', () => {
  it('the slides in their order with their titles, a hidden one, levels, a table, a group, the picture\'s place, the speaker\'s notes', async () => {
    const { a, text } = await read('slides.pptx');
    inOrder(text, ['## Slide 1: Gizli slayt (hidden)', '## Slide 2: Yol haritası', 'Birinci çeyrek\n  Ödeme servisi', 'Speaker notes: Burada bütçeyi söyle', '## Slide 3: Tablo ve resim', '| Şehir | Adet |\n| --- | --- |\n| Muğla | 7 |', '[picture: Ekran görüntüsü]', 'Grubun içinde']);
    assert.equal(a.text!.size, '3 slides');
    assert.equal(a.text!.pictures, 1);
  });

  it('with macros, a template, a show (.pptm, .potx, .ppsx): the same by what is in it', async () => {
    // the content type is what tells them apart
    const slide = '<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>tek slayt</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>';
    for (const [name, type] of [['a.pptm', 'application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml'], ['a.potx', 'application/vnd.openxmlformats-officedocument.presentationml.template.main+xml'], ['a.ppsx', 'application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml']]) {
      const { a, text } = await read(name, zip({
        '[Content_Types].xml': `<Types><Override PartName="/ppt/presentation.xml" ContentType="${type}"/></Types>`,
        '_rels/.rels': '<Relationships><Relationship Id="r1" Type="x/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
        'ppt/presentation.xml': '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="1" r:id="r1"/></p:sldIdLst></p:presentation>',
        'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="r1" Type="x/slide" Target="slides/slide1.xml"/></Relationships>',
        'ppt/slides/slide1.xml': slide,
      }));
      assert.equal(a.type, 'pptx');
      assert.ok(text.includes('tek slayt'), text);
      assert.equal(a.text!.size, '1 slide');
    }
  });
});

describe('OpenDocument files (LibreOffice)', () => {
  it('a text: as the Word one', async () => {
    const { a, text } = await read('text.odt');
    inOrder(text, ['# Ödeme Servisi Şartnamesi', '# Amaç', 'günlük ödeme limiti 1.250,00 TL', '- Birinci madde', '- Alt madde', '1. Önce doğrula\n2. Sonra kaydet', '| tutar | decimal | boş\\|olamaz |', '| para / iç, tablo | string | TRY / USD |', '(https://example.com/spec)', 'Süre 45 gün', '[picture: Akış şeması]', 'yuvarlanır[^1]', '[comment by Ayşe: Hukuk bakmalı]', '[^1]: TCMB kuralı']);
    assert.ok(!text.includes('30'), 'the deleted text is not there');
    assert.equal(a.text!.pictures, 1);
  });

  it('lists in lists, spaces, tabs and line ends', async () => {
    const li = (x: string): string => `<text:list-item>${x}</text:list-item>`;
    const { text } = await read('built.odt', odt(`<text:list text:style-name="Num">${li('<text:p>bir</text:p>')}${li(`<text:p>iki</text:p><text:list>${li('<text:p>alt</text:p>')}</text:list>`)}</text:list><text:p>a<text:s text:c="3"/>b<text:tab/>c<text:line-break/>d</text:p>`));
    inOrder(text, ['1. bir\n2. iki\n  - alt', 'a   b\tc\nd']);
  });

  it('a spreadsheet and a presentation', async () => {
    const sheet = await read('sheet.ods');
    inOrder(sheet.text, ['## Sheet: Satış', '| 2 | İzmir | 2026-12-25 | 1250.5 TRY | 12.5% | TRUE | 9:30:00 |', '| 5 | Toplam |  | 1349.5 TRY |', '#DIV/0!', '| 9 | Birleşik başlık |', 'Comment on C2: KDV dahil', '## Sheet: Gizli (hidden)', '| 2 |  | gizli değer |', '(empty)']);
    assert.equal(sheet.a.text!.size, '4 sheets');
    const show = await read('slides.odp');
    inOrder(show.text, ['(hidden)', 'Yol haritası', '- Birinci çeyrek\n  - Ödeme servisi', 'Speaker notes: Burada bütçeyi söyle', '| Muğla | 7 |', '[picture: Ekran görüntüsü]', 'Grubun içinde']);
    assert.equal(show.a.text!.size, '3 slides');
  });
});

describe('PDF files', () => {
  it('the pages in their order, with every Turkish letter', async () => {
    const { a, text } = await read('three-pages.pdf');
    inOrder(text, ['--- page 1 ---\nSayfa 1: İğdır ŞÇÖÜ ğüşıöç ödeme tutarı 1.250,00 TL\nİkinci satır', '--- page 2 ---', 'Sayfa 2', '--- page 3 ---', 'Sayfa 3']);
    assert.equal(a.text!.size, '3 pages');
  });

  it('two columns: one after the other; saved by Word or LibreOffice: its words; a form: what was filled in', async () => {
    inOrder((await read('two-columns.pdf')).text, ['sol sütun 1', 'sol sütun 3', 'sağ sütun 1', 'sağ sütun 3']);
    inOrder((await read('word.pdf')).text, ['Ödeme Servisi Şartnamesi', 'Amaç', 'İğdır şubesi', 'Birinci madde', 'tutar']);
    assert.ok((await read('form.pdf')).text.includes('sicil: 48213'));
  });

  it('a scan: said, with what to do; a page of it among written ones is named', async () => {
    assert.equal(await refused('scan.pdf'), 'scan.pdf: there is no text in this PDF, only pictures (a scan) – attach its pages as pictures');
    const { a, text } = await read('half-scan.pdf');
    assert.ok(text.includes('yazılı sayfa'));
    assert.deepEqual(a.text!.notes, ['no text on page 2 (pictures or empty)']);
    assert.ok(tellAgent(`bak ${markOf(a)}`).text.includes('no text on page 2'), 'the model is told');
  });

  it('something before its start (a mail program\'s lines)', async () => {
    const { a, text } = await read('mail.pdf', Buffer.concat([Buffer.from('\r\n\r\n'), pdf([['page of a mail']])]));
    assert.equal(a.type, 'pdf');
    assert.ok(text.includes('page of a mail'));
  });
});

describe('text files', () => {
  const said = 'Şube: İzmir – ığüşöç ĞÜŞİÖÇ €';
  it('UTF-8, with a mark at its start or without, UTF-16 in both orders', async () => {
    assert.equal((await read('a.txt', said)).text, said);
    assert.equal((await read('bom.txt', Buffer.from(`\uFEFF${said}`))).text, said);
    assert.equal((await read('le.txt', Buffer.from(`\uFEFF${said}`, 'utf16le'))).text, said);
    assert.equal((await read('be.txt', Buffer.from(`\uFEFF${said}`, 'utf16le').swap16())).text, said);
  });

  it('as Windows wrote it (Windows-1254), a table with semicolons', async () => {
    const w1254 = Buffer.from('\xdeube;Tutar\r\n\xddzmir;1.250,00\r\nI\xf0d\xfdr;99,00\r\n', 'latin1');
    const { a, text } = await read('rapor.csv', w1254);
    assert.equal(text, 'Şube;Tutar\nİzmir;1.250,00\nIğdır;99,00\n');
    assert.equal(a.text!.file, 'text.md', 'the agent is given one it can read');
  });

  it('code, a log, JSON, a file with no ending: as they are, and the agent reads the file itself', async () => {
    for (const [name, body] of [['Main.java', 'class A {\n\tint x;\n}\n'], ['app.log', '10:00 ERROR x\n'], ['a.json', '{"a":1}'], ['Makefile', 'all:\n\techo 1\n']]) {
      const { a, text } = await read(name, body);
      assert.equal(text, body);
      assert.equal(a.text!.file, a.file, 'no second copy');
    }
  });

  it('lines too long for a file tool are broken at a space, not in a letter; the file itself stays as it was', async () => {
    const words = `${'kelime '.repeat(1000)}son`;
    const { a, text } = await read('uzun.txt', words);
    assert.ok(text.split('\n').every((l) => l.length <= 1500));
    assert.equal(text.replaceAll('\n', ''), words);
    assert.equal(readFileSync(pathIn(a), 'utf8'), words);
    const faces = '😀'.repeat(2000);
    const two = await read('yuz.txt', faces);
    assert.ok(two.text.split('\n').every((l) => [...l].every((c) => c === '😀')), 'no letter is cut in two');
  });
});

describe('pictures', () => {
  it('PNG, JPEG (print colours, turned by the camera), WebP and GIF are taken as they are', async () => {
    for (const [name, mime] of [['picture.png', 'image/png'], ['photo.jpg', 'image/jpeg'], ['cmyk.jpg', 'image/jpeg'], ['turned.jpg', 'image/jpeg'], ['photo.webp', 'image/webp'], ['moving.gif', 'image/gif']]) {
      const { a } = await read(name);
      assert.equal(a.kind, 'image');
      assert.equal(a.view!.mime, mime);
      assert.equal(pictureUrl(a), `data:${mime};base64,${bytesOf(name).toString('base64')}`);
    }
  });

  it('what the window made of a picture (smaller, or a format no model takes) is what the model gets; the file stays as it was', async () => {
    const view = `data:image/png;base64,${bytesOf('picture.png').toString('base64')}`;
    const a = await addAttachment({ name: 'old.bmp', path: file('old.bmp'), view, width: 320.4, height: 200 });
    assert.equal(a.type, 'png');
    assert.deepEqual([a.view!.width, a.view!.height], [320, 200]);
    assert.equal(pictureUrl(a), view);
    assert.deepEqual(readFileSync(pathIn(a)), bytesOf('old.bmp'), 'the agent can still put the file itself into the project');
    await assert.rejects(addAttachment({ name: 'x.png', data: bytesOf('picture.png'), view: 'data:image/png;base64,AAAA' }), /x\.png: the picture could not be read/);
    await assert.rejects(addAttachment({ name: 'x.png', data: bytesOf('picture.png'), view: 'javascript:1' }), /the picture could not be read/);
  });

  it('from the clipboard: there is no file, only what is in it', async () => {
    const a = await addAttachment({ name: 'Pasted picture 1.png', data: bytesOf('picture.png') });
    assert.equal(a.kind, 'image');
    assert.equal(a.file, 'Pasted-picture-1.png');
    assert.ok(existsSync(pathIn(a)));
  });

  it('formats no window opens: said with what to do', async () => {
    assert.match(await refused('scan.tiff'), /^scan\.tiff: TIFF pictures cannot be read here – save it as JPEG or PNG$/);
    assert.match(await refused('foto.heic', Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(40)])), /HEIC pictures cannot be read here – save it as JPEG or PNG$/);
  });
});

describe('what a file is, is told by what is in it', () => {
  it('a wrong ending, or none', async () => {
    assert.equal((await read('aslinda-pdf.txt', bytesOf('three-pages.pdf'))).a.type, 'pdf');
    assert.equal((await read('aslinda-jpeg.png', bytesOf('photo.jpg'))).a.type, 'jpeg');
    assert.equal((await read('uzantisiz', bytesOf('word.docx'))).a.type, 'docx');
    assert.equal((await read('rapor.doc', bytesOf('word.docx'))).a.type, 'docx', 'a new file under the old ending');
    assert.equal((await read('tablo.xls', bytesOf('excel.xlsx'))).a.type, 'xlsx');
    assert.equal((await read('yazi.pdf', 'just words')).a.type, 'text');
    // many programs' "Excel file" is a web page or a table of tabs
    assert.equal((await read('liste.xls', '<html><table><tr><td>1</td></tr></table></html>')).a.type, 'text');
  });

  it('what cannot be read says so, and what to save it as', async () => {
    const say: Array<[string, RegExp, Buffer?]> = [
      ['old.doc', /the old \.doc format cannot be read – save it as a Word document \(\.docx\)$/],
      ['old.xls', /the old \.xls format cannot be read – save it as an Excel workbook \(\.xlsx\)$/],
      ['old.ppt', /the old \.ppt format cannot be read – save it as a PowerPoint presentation \(\.pptx\)$/],
      ['text.rtf', /RTF files cannot be read – save it as a Word document \(\.docx\)$/],
      ['posta.msg', /Outlook messages cannot be read – save it as text or PDF$/, bytesOf('old.doc')],
      ['adsiz', /this old Office format cannot be read – save it as \.docx, \.xlsx or \.pptx$/, bytesOf('old.doc')],
      ['a.zip', /packed files cannot be read – unpack it and attach what is in it$/, zip({ 'a.txt': 'x' })],
      ['a.7z', /packed files cannot be read/, Buffer.from('7z\xbc\xaf\x27\x1c\0\0', 'latin1')],
      ['a.rar', /packed files cannot be read/, Buffer.from('Rar!\x1a\x07\0', 'latin1')],
      ['a.tar.gz', /packed files cannot be read/, Buffer.from([0x1f, 0x8b, 8, 0])],
      ['a.exe', /programs cannot be read$/, Buffer.from('MZ\x90\0\x03\0', 'latin1')],
      ['a.out', /programs cannot be read$/, Buffer.from('\x7fELF\x02\x01', 'latin1')],
      ['a.docx', /it is not really a \.docx file, or it is damaged$/, zip({ 'a.txt': 'x' })],
      ['a.xlsb', /the \.xlsb format cannot be read – save it as an Excel workbook \(\.xlsx\)$/, zip({ '[Content_Types].xml': '<Types><Override PartName="/xl/workbook.bin" ContentType="application/vnd.ms-excel.sheet.binary.macroEnabled.main"/></Types>' })],
      ['a.bin', /there is no text in it that can be read$/, Buffer.from([1, 2, 0, 4, 5])],
      ['ses.mp3', /there is no text in it that can be read$/, Buffer.from('ID3\x03\0\0\0\0', 'latin1')],
    ];
    for (const [name, why, data] of say) {
      const m = await refused(name, data);
      assert.match(m, why);
      assert.ok(m.startsWith(`${name}: `), m);
    }
  });

  it('a file that was refused leaves nothing behind', async () => {
    const at = join(process.env.KURULTAY_HOME!, 'attachments');
    const { readdirSync } = await import('node:fs');
    const before = readdirSync(at).sort();
    await refused('old.doc');
    assert.deepEqual(readdirSync(at).sort(), before);
    assert.ok(before.every((id) => getAttachment(id)), 'every folder there is a file that was taken');
  });
});
