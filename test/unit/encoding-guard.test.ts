import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keepEncoding } from '../../src/agents/encoding-guard.js';
import { decodeText, encodeText } from '../../src/util/encoding.js';

/** A Turkish (Windows-1254) file that an agent read and wrote as UTF-8 gets its encoding and its letters back. */

const cp = (t: string) => encodeText(t, 'windows-1254');
/** what an agent that reads and writes UTF-8 does with a file: its edit applied to the text it saw */
const asUtf8 = (before: Buffer, edit: (t: string) => string) => Buffer.from(edit(before.toString('utf8')), 'utf8');
const FILE = 'package fatura;\r\n\r\n/** KDV tutarı: net tutarın oranı kadar kısmı. */\r\npublic final class Fatura {\r\n    public long kdv(long net) { return net * oran / 1000; }\r\n    public String aciklama() { return "Ödenecek tutar – ışık, şeker, çay"; }\r\n}\r\n';

describe('the encoding of a Turkish file an agent wrote as UTF-8', () => {
  it('the lines it did not change get their letters back; the changed line is written in the old encoding; CRLF stays', () => {
    const before = cp(FILE);
    const after = asUtf8(before, (t) => t.replace('/ 1000', '/ 100'));
    assert.ok(after.toString('utf8').includes('�'), 'the agent saw (and wrote) U+FFFD');
    const k = keepEncoding(before, after)!;
    assert.deepEqual([k.encoding, k.lost], ['windows-1254', 0]);
    assert.deepEqual(k.buf, cp(FILE.replace('/ 1000', '/ 100')), 'byte for byte the old file with the one change');
  });

  it('a changed line with letters the agent never saw: "?" and counted; a character Windows-1254 has not (→): "?" too', () => {
    const before = cp(FILE);
    const after = asUtf8(before, (t) => t.replace('oran / 1000', 'oran / 100').replace(/aciklama\(\) \{ return "(.*)";/, 'aciklama() { return "$1 → KDV dahil";'));
    const k = keepEncoding(before, after)!;
    const text = decodeText(k.buf).text;
    assert.equal(k.lost, 8, 'Ö, the dash, ı ş ı, ş, ç (7 characters the agent never saw) and the arrow');
    assert.match(text, /return "\?denecek tutar \? \?\?\?k, \?eker, \?ay \? KDV dahil";/);
    assert.match(text, /KDV tutarı: net tutarın oranı kadar kısmı\./, 'the untouched lines keep their letters');
  });

  it('nothing to do: a UTF-8 file, a Windows-1254 file the agent kept in its encoding, a result with no lost letter', () => {
    assert.equal(keepEncoding(Buffer.from(FILE, 'utf8'), Buffer.from(FILE.replace('1000', '100'), 'utf8')), undefined);
    assert.equal(keepEncoding(cp(FILE), cp(FILE.replace('1000', '100'))), undefined);
    assert.equal(keepEncoding(cp(FILE), Buffer.from('class Fatura {}\n', 'utf8')), undefined, 'rewritten in plain ASCII: nothing was lost');
  });

  it('two old lines that look the same to the agent (letters lost alike) each take their own letters back by place', () => {
    const before = cp('// ış\n// ğü\nx = 1\n// ış\n');
    const after = asUtf8(before, (t) => t.replace('x = 1', 'x = 2'));
    const k = keepEncoding(before, after)!;
    assert.equal(decodeText(k.buf).text, '// ış\n// ğü\nx = 2\n// ış\n');
  });

  it('a record with LF and a work tree with CRLF (git autocrlf on Windows): the lines still find their letters, each keeps the work tree\'s end', () => {
    const lf = cp(FILE.replace(/\r\n/g, '\n'));
    const after = asUtf8(cp(FILE), (t) => t.replace('/ 1000', '/ 100'));
    const k = keepEncoding(lf, after)!;
    assert.equal(k.lost, 0);
    assert.deepEqual(k.buf, cp(FILE.replace('/ 1000', '/ 100')));
  });
});
