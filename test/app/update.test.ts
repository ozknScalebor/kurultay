import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { compareVersions, downloadExe, downloadParts, notApplied, parseManifest, updateLog } from '../../src/desktop/update.js';
import { tmpProject } from '../helpers.js';

/**
 * The update's less common paths: versions of different lengths and pre-releases, an update file whose parts are not
 * what they should be, a server that answers with no body, a part refused after the sign-in that took the update file,
 * a part larger than the stream's buffer, a zip without the exe or with an exe of another size, the update's log when
 * it cannot be written, is empty or says where it stopped.
 */

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
/** a zip with stored entries (the release zips the exe the same way when it does not shrink) */
function storedZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const chunks: Buffer[] = [];
  const cen: Buffer[] = [];
  let at = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const loc = Buffer.alloc(30);
    loc.writeUInt32LE(0x04034b50, 0);
    loc.writeUInt32LE(e.data.length, 18);
    loc.writeUInt32LE(e.data.length, 22);
    loc.writeUInt16LE(name.length, 26);
    chunks.push(loc, name, e.data);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(0x800, 8);
    c.writeUInt32LE(e.data.length, 20);
    c.writeUInt32LE(e.data.length, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(at, 42);
    cen.push(c, name);
    at += loc.length + name.length + e.data.length;
  }
  const cd = Buffer.concat(cen);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...chunks, cd, end]);
}
/** a server of files by name: 401 for a name not there (as Confluence answers an attachment that is not there) */
const files = (map: Record<string, Buffer | null>, seen: string[] = []) => (async (input: string | URL, init: RequestInit = {}) => {
  const name = new URL(String(input)).pathname.split('/').pop()!;
  seen.push(`${name} ${(init.headers as Record<string, string> | undefined)?.Authorization ? 'signed' : 'anonymous'}`);
  if (!(name in map)) return new Response('', { status: 401 });
  const body = map[name];
  return body === null ? new Response(null, { status: 200 }) : new Response(new Uint8Array(body), { status: 200, headers: { 'content-type': 'application/octet-stream' } });
}) as typeof fetch;
const AUTH = { token: 'tok', user: 'oz' };

describe('the update: versions and the update file', () => {
  it('versions of different lengths and pre-releases', () => {
    assert.equal(compareVersions('1.2', '1.2.0'), 0);
    assert.equal(compareVersions('1.2', '1.2.1'), -1);
    assert.equal(compareVersions('v0.5.19', '0.5.19'), 0);
    assert.equal(compareVersions('0.6.0-rc.2', '0.6.0-rc.10'), -1, 'numbers in a pre-release compare as numbers');
    assert.equal(compareVersions('0.6.0-rc.1', '0.6.0-rc.1'), 0);
    assert.equal(compareVersions('0.6.0', '0.6.0-rc.1'), 1);
  });

  it('parts that are not what they should be are named by their number', () => {
    const base = { version: '0.6.0', sha256: 'a'.repeat(64), size: 10 };
    const parse = (parts: unknown) => () => parseManifest(JSON.stringify({ ...base, parts }));
    assert.throws(parse([]), /"parts" is not a list of parts/);
    assert.throws(parse('one'), /"parts" is not a list of parts/);
    assert.throws(parse(['just a name']), /part 1 of the update file has no "file"/);
    assert.throws(parse([{ file: 'a.part', size: 5, sha256: 'b'.repeat(64) }, { file: 'b.part', size: 'x', sha256: 'b'.repeat(64) }]), /part 2 \(b\.part\) has no "size"/);
    assert.throws(parse([{ file: 'a.part', size: 5, sha256: 7 }]), /part 1 \(a\.part\) has no "sha256"/);
    const m = parseManifest(JSON.stringify({ ...base, size: '10', notes: '  ', parts: [{ url: ' https://x/a.part ', size: '5', sha256: 'B'.repeat(64) }] }));
    assert.deepEqual(m.parts, [{ file: 'https://x/a.part', size: 5, sha256: 'b'.repeat(64) }]);
    assert.equal(m.notes, undefined, 'blank notes are none');
  });
});

describe('the update: downloads that go wrong', () => {
  it('a server that answers with no body: said, nothing left', async () => {
    const dir = tmpProject({}, { prefix: 'k-app-upd-' });
    await assert.rejects(downloadExe('https://srv/Kurultay.exe', join(dir, 'Kurultay.exe.download'), { size: 3, sha256: 'a'.repeat(64) }, AUTH, { fetchImpl: files({ 'Kurultay.exe': null }) }), /Kurultay\.exe: the answer is empty/);
    assert.deepEqual(readdirSync(dir), []);
  });

  it('parts: one refused after the sign-in that took the update file (not uploaded), one with no body – each named; a part bigger than the stream\'s buffer is written whole', async () => {
    const exe = Buffer.alloc(200_000, 7);
    const zip = storedZip([{ name: 'Kurultay.exe', data: exe }]);
    const half = Math.ceil(zip.length / 2);
    const [a, b] = [zip.subarray(0, half), zip.subarray(half)];
    const m = { exe: 'Kurultay.exe', size: exe.length, sha256: sha(exe), parts: [{ file: 'a.part', size: a.length, sha256: sha(a) }, { file: 'b.part', size: b.length, sha256: sha(b) }] };
    const dir = tmpProject({}, { prefix: 'k-app-upd-' });
    const dest = join(dir, 'Kurultay.exe.download');
    // b.part is not on the server: after the sign-in (Bearer) that took a.part, 401 means "not there"
    await assert.rejects(downloadParts('https://srv/dl/Kurultay.json', dest, m, AUTH, { fetchImpl: files({ 'a.part': a }), first: 'bearer' }), /part 2 of 2 \(b\.part\) is not on the server: it answered HTTP 401 to the sign-in it took for the parts before it – upload all 2 parts next to the update file \(a\.part, b\.part\)/);
    await assert.rejects(downloadParts('https://srv/dl/Kurultay.json', dest, m, AUTH, { fetchImpl: files({ 'a.part': a, 'b.part': null }) }), /part 2 of 2 \(b\.part\): the answer is empty/);
    assert.deepEqual(readdirSync(dir), [], 'nothing left after a failure');
    const progress: number[] = [];
    await downloadParts('https://srv/dl/Kurultay.json', dest, m, AUTH, { fetchImpl: files({ 'a.part': a, 'b.part': b }), onProgress: (d) => progress.push(d) });
    assert.deepEqual(readFileSync(dest), exe);
    assert.deepEqual(readdirSync(dir), ['Kurultay.exe.download']);
    assert.equal(progress.at(-1), zip.length);
  });

  it('the zip of the parts: without the exe, or with an exe of another size than the update file says – named, nothing left', async () => {
    const exe = Buffer.from('MZ the exe');
    const dir = tmpProject({}, { prefix: 'k-app-upd-' });
    const dest = join(dir, 'Kurultay.exe.download');
    const only = (zip: Buffer, size = exe.length) => ({ exe: 'Kurultay.exe', size, sha256: sha(exe), parts: [{ file: 'a.part', size: zip.length, sha256: sha(zip) }] });
    const none = storedZip([{ name: 'readme.txt', data: Buffer.from('x') }, { name: 'tool.exe', data: Buffer.from('a') }, { name: 'other.exe', data: Buffer.from('b') }]);
    await assert.rejects(downloadParts('https://srv/Kurultay.json', dest, only(none), AUTH, { fetchImpl: files({ 'a.part': none }) }), /the zip of the update has no Kurultay\.exe/);
    const right = storedZip([{ name: 'Kurultay.exe', data: exe }]);
    await assert.rejects(downloadParts('https://srv/Kurultay.json', dest, only(right, exe.length + 1), AUTH, { fetchImpl: files({ 'a.part': right }) }), new RegExp(`the exe in the zip has ${exe.length} bytes, the update file says ${exe.length + 1}`));
    assert.deepEqual(readdirSync(dir), []);
  });
});

describe('the update\'s log next to the exe', () => {
  it('a folder that cannot be written: the update goes on (nothing thrown); an empty log; the last line says where it stopped; no download, nothing to say', () => {
    assert.doesNotThrow(() => updateLog(join(tmpProject({}, { prefix: 'k-app-upd-' }), 'no', 'such', 'Kurultay.exe'), 'x'));
    const dir = tmpProject({}, { prefix: 'k-app-upd-' });
    const exe = join(dir, 'Kurultay.exe');
    assert.equal(notApplied(exe), undefined, 'no download: nothing to say');
    writeFileSync(`${exe}.download`, 'new');
    assert.match(notApplied(exe)!, /the app did not start putting it in place/);
    writeFileSync(`${exe}.update.log`, '\r\n');
    assert.equal(notApplied(exe), 'its log is empty');
    updateLog(exe, 'launcher started');
    updateLog(exe, 'the exe is in use – trying again');
    assert.equal(notApplied(exe), 'the exe is in use – trying again (Kurultay.exe.update.log)');
    assert.match(readFileSync(`${exe}.update.log`, 'utf8'), /^\r\n\d{4}-\d\d-\d\d \d\d:\d\d:\d\d launcher started\r\n/);
    mkdirSync(join(dir, 'sub'));
    assert.ok(existsSync(join(dir, 'sub')));
  });
});
