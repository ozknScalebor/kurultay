/**
 * The text of a project file as it is on disk, and back to the same bytes. Most files are UTF-8 (with or
 * without a BOM); older Turkish code is often Windows-1254 (ISO-8859-9 with the Windows additions), where
 * reading it as UTF-8 turns every "ş", "ğ", "ı" into U+FFFD – and writing that back destroys them. A file
 * that is not valid UTF-8 is read as Windows-1254, whose 256 bytes all round-trip.
 */

export type TextEncodingName = 'utf8' | 'utf8-bom' | 'windows-1254';

const UTF8 = new TextDecoder('utf-8', { fatal: true });
const CP1254 = new TextDecoder('windows-1254');

let reverse: Map<string, number> | undefined;
/** Windows-1254 by character: every byte's character, decoded once */
function cp1254Bytes(): Map<string, number> {
  if (!reverse) {
    reverse = new Map();
    for (let b = 0; b < 256; b++) {
      const ch = CP1254.decode(Uint8Array.of(b));
      if (!reverse.has(ch)) reverse.set(ch, b);
    }
  }
  return reverse;
}

export function decodeText(buf: Uint8Array): { text: string; encoding: TextEncodingName } {
  const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  try {
    return { text: UTF8.decode(bom ? buf.subarray(3) : buf), encoding: bom ? 'utf8-bom' : 'utf8' };
  } catch {
    return { text: CP1254.decode(buf), encoding: 'windows-1254' };
  }
}

/** a text in the file's own encoding; throws when it has a character that encoding cannot hold */
export function encodeText(text: string, encoding: TextEncodingName): Buffer {
  if (encoding === 'utf8') return Buffer.from(text, 'utf8');
  if (encoding === 'utf8-bom') return Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text, 'utf8')]);
  const map = cp1254Bytes();
  const out = Buffer.alloc(text.length);
  let n = 0;
  for (const ch of text) {
    const b = map.get(ch);
    if (b === undefined) throw new Error(`"${ch}" cannot be written in this file: it is Windows-1254 (Turkish) text, which has no such character`);
    out[n++] = b;
  }
  return out.subarray(0, n);
}

/** git output whose lines may come from files of either encoding: each line decoded on its own */
export function decodeLines(buf: Uint8Array): string {
  const parts: string[] = [];
  let start = 0;
  for (let i = 0; i <= buf.length; i++) {
    if (i === buf.length || buf[i] === 0x0a) {
      const line = buf.subarray(start, i);
      try {
        parts.push(UTF8.decode(line));
      } catch {
        parts.push(CP1254.decode(line));
      }
      start = i + 1;
    }
  }
  return parts.join('\n');
}
