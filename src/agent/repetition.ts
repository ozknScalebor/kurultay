/**
 * Detects a model that keeps repeating the same text while it streams ("chanting"): local models
 * in particular can fall into a loop that writes one sentence or paragraph until max_tokens runs
 * out. Waiting for that wastes minutes of GPU time and the context it then fills.
 *
 * The text is cut into overlapping chunks of `chunk` characters. When the text between the last
 * occurrences of a chunk is the same round after round (at least MIN_ROUNDS rounds covering
 * MIN_SPAN characters), the text is looping. Code blocks and text-protocol tool calls are not
 * checked: code legitimately repeats (similar lines, table rows, test cases).
 */
export interface RepetitionOptions {
  chunk?: number;
  /** characters kept for the analysis; older text is dropped */
  maxHistory?: number;
}

/**
 * Blocks that are not prose: code fences, and the tool calls of the text protocol (their
 * arguments hold code and file contents, which legitimately repeat).
 */
const SKIP: Array<[string, string]> = [
  ['```', '```'],
  ['<tool_call>', '</tool_call>'],
];

/** identical rounds in a row, at least */
const MIN_ROUNDS = 4;
/** a loop has to cover at least this many characters: a model stuck in a loop goes on for pages */
const MIN_SPAN = 1500;
/** longest repeated part recognised (characters) */
const MAX_PERIOD = 2000;

export interface Repetition {
  /** the repeated text (one chunk of it) */
  sample: string;
}

export class RepetitionDetector {
  private readonly o: Required<RepetitionOptions>;
  private buf = '';
  /** next chunk start in buf */
  private pos = 0;
  private seen = new Map<string, number[]>();
  /** inside a block that is not analysed: the marker that ends it */
  private skipUntil = '';
  /** the last characters seen (a marker may be split across pushes) */
  private recent = '';
  private found?: Repetition;

  constructor(opts: RepetitionOptions = {}) {
    this.o = { chunk: 50, maxHistory: 30_000, ...opts };
  }

  get detected(): Repetition | undefined {
    return this.found;
  }

  /** Feed the next piece of text; true once the text is looping. */
  push(text: string): boolean {
    if (this.found || !text) return !!this.found;
    let prose = '';
    for (const ch of text) {
      this.recent = (this.recent + ch).slice(-12);
      if (this.skipUntil) {
        if (this.recent.endsWith(this.skipUntil)) {
          this.skipUntil = '';
          this.recent = '';
        }
        continue;
      }
      prose += ch;
      const open = SKIP.find(([o]) => this.recent.endsWith(o));
      if (open) {
        // analyse the prose before the block, then skip the block and start afresh after it
        this.analyse(prose.slice(0, -open[0].length));
        prose = '';
        if (this.found) return true;
        this.clear();
        this.skipUntil = open[1];
        this.recent = '';
      }
    }
    this.analyse(prose);
    return !!this.found;
  }

  private analyse(text: string): void {
    if (!text) return;
    this.buf += text;
    const { chunk } = this.o;
    while (this.pos + chunk <= this.buf.length) {
      const piece = this.buf.slice(this.pos, this.pos + chunk);
      // whitespace and punctuation runs (indentation, separators) are not a loop
      if (/[\p{L}\p{N}]/u.test(piece)) {
        const list = this.seen.get(piece) ?? [];
        list.push(this.pos);
        this.seen.set(piece, list);
        if (this.looping(list)) {
          this.found = { sample: piece };
          return;
        }
      }
      this.pos++;
    }
    if (this.buf.length > this.o.maxHistory) this.trim();
  }

  /**
   * The text between the last occurrences of a chunk is the same, round after round, for at
   * least MIN_SPAN characters. Lists of links, padded tables or similar log lines repeat a chunk
   * too, but what lies between differs; a model in a loop writes the same thing again.
   */
  private looping(list: number[]): boolean {
    const n = list.length;
    if (n < MIN_ROUNDS + 1) return false;
    const period = list[n - 1] - list[n - 2];
    if (period > MAX_PERIOD) return false;
    const seg = this.buf.slice(list[n - 2], list[n - 1]);
    let j = n - 2;
    while (j > 0 && list[j] - list[j - 1] === period && this.buf.slice(list[j - 1], list[j]) === seg) j--;
    return n - 1 - j >= MIN_ROUNDS && list[n - 1] - list[j] >= MIN_SPAN;
  }

  private clear(): void {
    this.buf = '';
    this.pos = 0;
    this.seen.clear();
  }

  private trim(): void {
    const drop = this.buf.length - Math.floor(this.o.maxHistory / 2);
    this.buf = this.buf.slice(drop);
    this.pos = Math.max(0, this.pos - drop);
    const next = new Map<string, number[]>();
    for (const [k, v] of this.seen) {
      const kept = v.map((p) => p - drop).filter((p) => p >= 0);
      if (kept.length) next.set(k, kept);
    }
    this.seen = next;
  }
}

/** Repetition in a complete text (non-streamed answers); undefined when there is none. */
export function findRepetition(text: string, opts?: RepetitionOptions): Repetition | undefined {
  const d = new RepetitionDetector(opts);
  d.push(text);
  return d.detected;
}

/**
 * Cut a looping text after the second round of the repeated part, so the reader still sees what
 * the model was saying, without the rest of the loop.
 */
export function cutRepetition(text: string, rep: Repetition): string {
  const first = text.indexOf(rep.sample);
  if (first < 0) return text;
  const second = text.indexOf(rep.sample, first + rep.sample.length);
  const third = second < 0 ? -1 : text.indexOf(rep.sample, second + rep.sample.length);
  return third < 0 ? text : text.slice(0, third).trimEnd();
}
