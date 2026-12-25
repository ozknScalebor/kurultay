import { createReadStream, createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { createInflateRaw, inflateRawSync } from 'node:zlib';

/**
 * Reading one file out of a zip – the update that comes in parts is a zip (made by the release, or
 * by 7-Zip with "split to volumes", whose parts joined are the zip). Stored and deflated entries;
 * ZIP64 archives and entries too. No zip library: the end record, the central directory, the
 * entry's local header, then its bytes through inflate.
 */

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  /** where its local header starts */
  offset: number;
}

const EOCD = 0x06054b50;
const EOCD64 = 0x06064b50;
const LOC64 = 0x07064b50;
const CEN = 0x02014b50;
const LOC = 0x04034b50;

async function readAt(fd: Awaited<ReturnType<typeof open>>, pos: number, len: number): Promise<Buffer> {
  const b = Buffer.alloc(len);
  const { bytesRead } = await fd.read(b, 0, len, pos);
  return b.subarray(0, bytesRead);
}

/** the entries of a zip (its central directory) */
export async function zipEntries(path: string): Promise<ZipEntry[]> {
  const fd = await open(path, 'r');
  try {
    const size = (await fd.stat()).size;
    const tailLen = Math.min(size, 65_557);
    const tail = await readAt(fd, size - tailLen, tailLen);
    let at = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === EOCD) { at = i; break; }
    if (at < 0) throw new Error('not a zip file (no end record) – a part may be missing or broken');
    let count = tail.readUInt16LE(at + 10);
    let cdSize = tail.readUInt32LE(at + 12);
    let cdOffset = tail.readUInt32LE(at + 16);
    // ZIP64: the locator just before the end record points at the ZIP64 end record
    if ((count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) && at >= 20 && tail.readUInt32LE(at - 20) === LOC64) {
      const e64 = Number(tail.readBigUInt64LE(at - 20 + 8));
      const rec = await readAt(fd, e64, 56);
      if (rec.readUInt32LE(0) !== EOCD64) throw new Error('a broken ZIP64 end record');
      count = Number(rec.readBigUInt64LE(32));
      cdSize = Number(rec.readBigUInt64LE(40));
      cdOffset = Number(rec.readBigUInt64LE(48));
    }
    const cd = await readAt(fd, cdOffset, cdSize);
    const out: ZipEntry[] = [];
    let p = 0;
    for (let n = 0; n < count && p + 46 <= cd.length; n++) {
      if (cd.readUInt32LE(p) !== CEN) throw new Error('a broken central directory');
      const flags = cd.readUInt16LE(p + 8);
      const method = cd.readUInt16LE(p + 10);
      let compressedSize = cd.readUInt32LE(p + 20);
      let usize = cd.readUInt32LE(p + 24);
      const nameLen = cd.readUInt16LE(p + 28);
      const extraLen = cd.readUInt16LE(p + 30);
      const commentLen = cd.readUInt16LE(p + 32);
      let offset = cd.readUInt32LE(p + 42);
      const name = cd.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? 'utf8' : 'latin1');
      // the ZIP64 extra field: the sizes and the offset that did not fit, in this order
      let x = p + 46 + nameLen;
      const xEnd = x + extraLen;
      while (x + 4 <= xEnd) {
        const id = cd.readUInt16LE(x);
        const len = cd.readUInt16LE(x + 2);
        if (id === 0x0001) {
          let q = x + 4;
          if (usize === 0xffffffff) { usize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(cd.readBigUInt64LE(q)); q += 8; }
          if (offset === 0xffffffff) offset = Number(cd.readBigUInt64LE(q));
        }
        x += 4 + len;
      }
      out.push({ name, method, compressedSize, size: usize, offset });
      p = xEnd + commentLen;
    }
    return out;
  } finally {
    await fd.close();
  }
}

/** the entry for a file name: the same path, else the same name in a folder, else the only .exe */
export function pickEntry(entries: ZipEntry[], want: string): ZipEntry | undefined {
  const files = entries.filter((e) => !e.name.endsWith('/'));
  const lower = want.toLowerCase();
  const base = (n: string) => n.split('/').pop()!.toLowerCase();
  return files.find((e) => e.name.toLowerCase() === lower) ?? files.find((e) => base(e.name) === lower) ?? (files.filter((e) => /\.exe$/i.test(e.name)).length === 1 ? files.find((e) => /\.exe$/i.test(e.name)) : undefined);
}

/** One entry of the zip, whole: not more than `max` bytes, whatever its directory says (a zip bomb says less). */
export async function readEntry(zip: string, e: ZipEntry, max: number): Promise<Buffer> {
  if (e.method !== 0 && e.method !== 8) throw new Error(`${e.name} is packed in a way Kurultay cannot unpack (method ${e.method})`);
  const fd = await open(zip, 'r');
  try {
    const h = await readAt(fd, e.offset, 30);
    if (h.length < 30 || h.readUInt32LE(0) !== LOC) throw new Error(`a broken zip: no header of ${e.name}`);
    if (e.size > max || e.compressedSize > max) throw new RangeError(`${e.name} is larger than ${max} bytes`);
    const data = await readAt(fd, e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28), e.compressedSize);
    if (data.length < e.compressedSize) throw new Error(`a broken zip: ${e.name} ends in the middle`);
    return e.method === 0 || !data.length ? data : inflateRawSync(data, { maxOutputLength: max });
  } finally {
    await fd.close();
  }
}

/** Write one entry of the zip to `dest`. */
export async function extractEntry(zip: string, e: ZipEntry, dest: string): Promise<void> {
  if (e.method !== 0 && e.method !== 8) throw new Error(`${e.name} is packed in a way Kurultay cannot unpack (method ${e.method}) – zip it with "Deflate" or "Store"`);
  const fd = await open(zip, 'r');
  let start: number;
  try {
    const h = await readAt(fd, e.offset, 30);
    if (h.length < 30 || h.readUInt32LE(0) !== LOC) throw new Error(`a broken zip: no header of ${e.name}`);
    start = e.offset + 30 + h.readUInt16LE(26) + h.readUInt16LE(28);
  } finally {
    await fd.close();
  }
  const out = createWriteStream(dest);
  if (!e.compressedSize) {
    await new Promise<void>((resolve, reject) => out.end(() => resolve()).on('error', reject));
    return;
  }
  const src = createReadStream(zip, { start, end: start + e.compressedSize - 1 });
  if (e.method === 0) await pipeline(src, out);
  else await pipeline(src, createInflateRaw(), out);
}
