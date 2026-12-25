/**
 * What the old Office files (.doc, .xls, .ppt, Outlook's .msg) are packed in: a small disk of its own, with sectors, a
 * table that says which sector follows which, and a list of what is in it. And the way to read the numbers in it.
 */
import { DAMAGED, FileProblem } from './office.js';

/** a part the text can do without */
export const orElse = <T>(f: () => T, other: T): T => {
  try {
    return f();
  } catch {
    return other;
  }
};

const END = 0xfffffffa; // (this and everything above it is no sector)

interface Entry { name: string; type: number; start: number; size: number; left: number; right: number; child: number }

export class Compound {
  private readonly big: number;
  private readonly fat: number[] = [];
  private readonly small: number[] = [];
  private readonly smallAll: Buffer;
  private readonly top = new Map<string, Entry>();

  constructor(private readonly b: Buffer) {
    this.big = 1 << b.readUInt16LE(30);
    if (this.big !== 512 && this.big !== 4096) throw new FileProblem(DAMAGED);
    const table: number[] = [];
    for (let i = 0; i < 109; i++) table.push(b.readUInt32LE(76 + 4 * i));
    // (a file of more than 7 MB: the list of the table's own sectors goes on in others)
    let next = b.readUInt32LE(68);
    for (let n = b.readUInt32LE(72); n > 0 && next < END; n--) {
      const s = this.sector(next);
      for (let i = 0; i < this.big - 4; i += 4) table.push(s.readUInt32LE(i));
      next = s.readUInt32LE(this.big - 4);
      if (table.length > b.length / this.big + 256) break;
    }
    for (const t of table) if (t < END) { const s = this.sector(t); for (let i = 0; i < this.big; i += 4) this.fat.push(s.readUInt32LE(i)); }
    const list = this.chain(b.readUInt32LE(48));
    const entries: Entry[] = [];
    for (let at = 0; at + 128 <= list.length; at += 128) {
      entries.push({
        name: list.toString('utf16le', at, at + Math.max(0, Math.min(64, list.readUInt16LE(at + 64)) - 2)), type: list[at + 66],
        left: list.readUInt32LE(at + 68), right: list.readUInt32LE(at + 72), child: list.readUInt32LE(at + 76), start: list.readUInt32LE(at + 116), size: list.readUInt32LE(at + 120),
      });
    }
    const root = entries[0];
    if (!root) throw new FileProblem(DAMAGED);
    const smallAt = b.readUInt32LE(60);
    if (smallAt < END) { const s = this.chain(smallAt); for (let i = 0; i + 4 <= s.length; i += 4) this.small.push(s.readUInt32LE(i)); }
    this.smallAll = root.start < END && root.size ? this.chain(root.start, root.size) : Buffer.alloc(0);
    // what is at the top; what a document has in it (another document, a chart) is deeper
    const seen = new Set<number>();
    for (const todo = [root.child]; todo.length;) {
      const i = todo.pop()!;
      const e = entries[i];
      if (!e || seen.has(i)) continue;
      seen.add(i);
      this.top.set(e.name.toLowerCase(), e);
      todo.push(e.left, e.right);
    }
  }

  names(): string[] { return [...this.top.values()].map((e) => e.name); }
  has(name: string): boolean { return this.top.get(name.toLowerCase())?.type === 2; }

  /** what is in a stream at the top */
  stream(name: string): Buffer | undefined {
    const e = this.top.get(name.toLowerCase());
    if (e?.type !== 2) return undefined;
    if (!e.size) return Buffer.alloc(0);
    if (e.size >= this.b.readUInt32LE(56)) return this.chain(e.start, e.size);
    const parts: Buffer[] = [];
    for (let at = e.start, left = e.size; left > 0; left -= 64, at = this.small[at] ?? END) {
      if (at >= END || at * 64 >= this.smallAll.length || parts.length * 64 > this.smallAll.length) throw new FileProblem(DAMAGED);
      parts.push(this.smallAll.subarray(at * 64, at * 64 + Math.min(64, left)));
    }
    return Buffer.concat(parts);
  }

  private sector(n: number): Buffer {
    const at = (n + 1) * this.big;
    if (at >= this.b.length) throw new FileProblem(DAMAGED);
    const s = this.b.subarray(at, at + this.big);
    // (some programs do not fill up the last one)
    return s.length === this.big ? s : Buffer.concat([s], this.big);
  }

  /** the sectors that follow each other from one on */
  private chain(from: number, size = Infinity): Buffer {
    const parts: Buffer[] = [];
    let left = size;
    for (let at = from; left > 0 && (at < END || size !== Infinity); left -= this.big, at = this.fat[at] ?? END) {
      // (each at most once: a ring would never end)
      if (at >= END || parts.length > this.b.length / this.big) throw new FileProblem(DAMAGED);
      const s = this.sector(at);
      parts.push(left < this.big ? s.subarray(0, left) : s);
    }
    return Buffer.concat(parts);
  }
}
