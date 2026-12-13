import { decodeText, encodeText, type TextEncodingName } from '../util/encoding.js';

/** the character a UTF-8 reader puts where it finds a byte that is not UTF-8 */
const LOST = '\uFFFD';

/**
 * A file in Windows-1254 (Turkish) that an agent edited as if it were UTF-8: its tools read the
 * file as UTF-8, every Turkish letter became U+FFFD, and the file was written back as UTF-8 –
 * the letters are lost and the encoding changed. Here the file gets its own encoding back: a line
 * the agent did not change is the old line again (its letters as they were); a line it changed is
 * the new text in the old encoding. A character the old encoding has no place for (a letter that
 * was already U+FFFD on a changed line, an arrow the agent wrote) becomes "?" and is counted as lost.
 */
export function keepEncoding(before: Uint8Array, after: Uint8Array): { buf: Buffer; encoding: TextEncodingName; lost: number } | undefined {
  const old = decodeText(before);
  if (old.encoding !== 'windows-1254') return undefined;
  const now = decodeText(after);
  // still in its own encoding (the agent wrote bytes, or kept them): nothing to do
  if (now.encoding === 'windows-1254' || !now.text.includes(LOST)) return undefined;
  // what the agent saw of each old line (read as UTF-8) → the line as it really is
  const seen = Buffer.from(before).toString('utf8').split('\n');
  const real = old.text.split('\n');
  // (two lines may look alike to the agent – "ış" and "ğü" both read as two U+FFFD: each takes its own back, in order)
  // (lines are matched without their CR: a Windows work tree may have CRLF where the record has LF – the new line keeps its own end)
  const bare = (l: string) => l.replace(/\r$/, '');
  const back = new Map<string, string[]>();
  seen.forEach((l, i) => {
    if (l.includes(LOST)) back.set(bare(l), [...(back.get(bare(l)) ?? []), bare(real[i] ?? l)]);
  });
  let lost = 0;
  const fits = (s: string) => {
    try {
      encodeText(s, 'windows-1254');
      return true;
    } catch {
      return false;
    }
  };
  const safe = (line: string) => (fits(line) ? line : [...line].map((c) => (fits(c) ? c : (lost++, '?'))).join(''));
  const lines = now.text.split('\n').map((l) => {
    const q = l.includes(LOST) ? back.get(bare(l)) : undefined;
    if (q?.length) return (q.length > 1 ? q.shift()! : q[0]) + (l.endsWith('\r') ? '\r' : '');
    return safe(l);
  });
  return { buf: encodeText(lines.join('\n'), 'windows-1254'), encoding: 'windows-1254', lost };
}
