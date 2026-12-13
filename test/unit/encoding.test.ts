import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeLines, decodeText, encodeText } from '../../src/util/encoding.js';

/** A project file's text and back to the same bytes: UTF-8, UTF-8 with a BOM, and older Turkish Windows-1254 files. */

describe('text encodings of project files', () => {
  it('every byte of a Windows-1254 file comes back as it was; the Turkish letters are letters, not U+FFFD', () => {
    const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    const d = decodeText(all);
    assert.equal(d.encoding, 'windows-1254');
    assert.deepEqual(encodeText(d.text, d.encoding), all);
    const tr = Buffer.from([0x53, 0xfd, 0x6e, 0xfd, 0x66, 0x20, 0xde, 0xf0, 0xfe, 0xdd]);
    assert.equal(decodeText(tr).text, 'Sınıf Şğşİ');
    assert.deepEqual(encodeText('Sınıf Şğşİ', 'windows-1254'), tr);
  });

  it('UTF-8 stays UTF-8, a BOM stays; a character the file cannot hold is refused by name', () => {
    assert.deepEqual(decodeText(Buffer.from('ağaç\n', 'utf8')), { text: 'ağaç\n', encoding: 'utf8' });
    const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('İş\r\n', 'utf8')]);
    const d = decodeText(bom);
    assert.deepEqual(d, { text: 'İş\r\n', encoding: 'utf8-bom' });
    assert.deepEqual(encodeText(d.text, d.encoding), bom);
    assert.throws(() => encodeText('ok ☃', 'windows-1254'), /"☃" cannot be written in this file/);
    assert.deepEqual(encodeText('€', 'windows-1254'), Buffer.from([0x80]));
  });

  it('git output with lines of both kinds of file: each line decoded as it is', () => {
    const out = Buffer.concat([Buffer.from('+++ b/a.txt\n+ağaç\n', 'utf8'), Buffer.from([0x2b, 0xfe, 0xfd, 0x0a]), Buffer.from('+son', 'utf8')]);
    assert.equal(decodeLines(out), '+++ b/a.txt\n+ağaç\n+şı\n+son');
    assert.equal(decodeLines(Buffer.alloc(0)), '');
  });
});
