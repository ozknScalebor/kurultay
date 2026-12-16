#!/usr/bin/env node
// Writes Kurultay.json, the update file of the desktop app, for a portable exe:
//   node scripts/update-manifest.mjs <Kurultay.exe> [--version 0.3.12] [--changelog CHANGELOG.md] [--out Kurultay.json] [--parts 99]
// The version defaults to package.json's; the notes are the first lines of that version's
// section of the changelog. Put Kurultay.json and the exe (named Kurultay.exe) side by side on the
// download server. With --parts N the exe is zipped and cut into parts of N MB (Kurultay.zip.001,
// .002 … next to Kurultay.json – an attachment of the download server may not be as large as the
// exe): Kurultay.json lists them, and the app downloads, joins and unpacks them.
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 as zlibCrc32, deflateRawSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** this version's section of the changelog, as a few plain lines */
export function notesOf(changelog, version, maxLines = 12) {
  const lines = changelog.split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim() === `## v${version}` || l.trim() === `## ${version}`);
  if (at < 0) return '';
  const out = [];
  for (const l of lines.slice(at + 1)) {
    if (/^## /.test(l)) break;
    const t = l.trim();
    if (t) out.push(t.replace(/\*\*/g, '').replace(/`/g, ''));
  }
  return out.length > maxLines ? [...out.slice(0, maxLines), '…'].join('\n') : out.join('\n');
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
/** CRC-32 of the zip format (zlib's own where Node has it – Node 22.2 and later) */
export function crc32(buf) {
  if (typeof zlibCrc32 === 'function') return zlibCrc32(buf) >>> 0;
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** a zip with one file in it, deflated (what Windows, 7-Zip and Kurultay open) */
export function zipOne(name, data, date = new Date()) {
  const packed = deflateRawSync(data, { level: 9 });
  const nameBuf = Buffer.from(name, 'utf8');
  const crc = crc32(data);
  const time = ((date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1)) & 0xffff;
  const day = (((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()) & 0xffff;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x800, 6);
  local.writeUInt16LE(8, 8);
  local.writeUInt16LE(time, 10);
  local.writeUInt16LE(day, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(packed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0);
  cen.writeUInt16LE(20, 4);
  cen.writeUInt16LE(20, 6);
  cen.writeUInt16LE(0x800, 8);
  cen.writeUInt16LE(8, 10);
  cen.writeUInt16LE(time, 12);
  cen.writeUInt16LE(day, 14);
  cen.writeUInt32LE(crc, 16);
  cen.writeUInt32LE(packed.length, 20);
  cen.writeUInt32LE(data.length, 24);
  cen.writeUInt16LE(nameBuf.length, 28);
  cen.writeUInt32LE(0, 42);
  const cdOffset = local.length + nameBuf.length + packed.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(cen.length + nameBuf.length, 12);
  end.writeUInt32LE(cdOffset, 16);
  return Buffer.concat([local, nameBuf, packed, cen, nameBuf, end]);
}

/** the zip cut into parts of `partBytes`: Kurultay.zip.001, .002 … (7-Zip's names for the volumes of one zip) */
export function cutParts(zip, partBytes, stem = 'Kurultay.zip') {
  if (!(partBytes > 0)) throw new Error('the part size must be more than 0');
  const parts = [];
  for (let at = 0, n = 1; at < zip.length; at += partBytes, n++) {
    const data = zip.subarray(at, Math.min(zip.length, at + partBytes));
    parts.push({ file: `${stem}.${String(n).padStart(3, '0')}`, data, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });
  }
  return parts;
}

export function manifestFor(exe, { version, notes = '', published = new Date().toISOString(), parts } = {}) {
  const bytes = readFileSync(exe);
  return {
    version,
    exe: 'Kurultay.exe',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: statSync(exe).size,
    ...(parts ? { parts: parts.map((p) => ({ file: p.file, size: p.size, sha256: p.sha256 })) } : {}),
    ...(notes ? { notes } : {}),
    published,
  };
}

/** the parts of the exe for the download server: written next to `out`, returned with their names */
export function writeParts(exe, out, megabytes) {
  const parts = cutParts(zipOne('Kurultay.exe', readFileSync(exe)), Math.round(megabytes * 1024 * 1024));
  for (const p of parts) writeFileSync(join(dirname(out), p.file), p.data);
  return parts;
}

function main(argv) {
  const args = [...argv];
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const version = opt('--version') ?? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const changelog = opt('--changelog') ?? join(root, 'CHANGELOG.md');
  const out = opt('--out');
  const partMb = opt('--parts');
  const exe = args[0];
  if (!exe || (partMb !== undefined && !(Number(partMb) > 0))) {
    console.error('usage: node scripts/update-manifest.mjs <Kurultay.exe> [--version X] [--changelog CHANGELOG.md] [--out Kurultay.json] [--parts MB]');
    process.exit(2);
  }
  let notes = '';
  try {
    notes = notesOf(readFileSync(changelog, 'utf8'), version);
  } catch {
    /* no changelog: no notes */
  }
  const parts = partMb !== undefined ? writeParts(exe, out ?? join(dirname(exe), 'Kurultay.json'), Number(partMb)) : undefined;
  if (parts) console.error(`${basename(exe)} zipped into ${parts.length} part(s): ${parts.map((p) => p.file).join(', ')}`);
  const text = JSON.stringify(manifestFor(exe, { version, notes, parts }), null, 2) + '\n';
  if (out) writeFileSync(out, text);
  else process.stdout.write(text);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
