/**
 * A file larger than the window of the model, read by an agent in parts. OpenCode reads up to 50 KB at once whatever
 * the window is: at 32K every second part made the conversation too long, it was shortened, what was read was gone with
 * it, and the model began the file anew – without end (seen: 11 minutes, 6568 lines, not one written). So a part is
 * cut to what the window holds several of (agents/opencode/server.js does it where the file is read, here it is done for
 * a model with a smaller window that takes over), the model is told what it had read before the conversation was
 * shortened, and one that still only goes round in circles is noticed.
 */
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { tokensAtMost, truncateMiddle } from '../util/text.js';

/** how much of a tool's answer goes to a model, in characters: about a fifth of its window (from 68K on more than an agent gives at once) */
export const partOf = (window: number): number => Math.floor(window * 0.75);

/** what OpenCode gives of a file at once, in characters */
const AT_ONCE = 50 * 1024;

/** how often a conversation is shortened with nothing new done in between, before the turn is ended */
const CIRCLES = 3;

interface Call { id?: string; function?: { name?: string; arguments?: string } }
interface Msg { role?: string; content?: unknown; tool_call_id?: string; tool_calls?: Call[] }

/** the beginning of a part of a file, as OpenCode's read tool gives it; its lines follow, each with its number */
const PART = /^Read file ([^\n]*), lines (\d+)-\d+((?: \([^\n]*\))?\n)(?=\d+: )/;
/** the end of one the file goes on after, with what stands before it where it was cut (the same words in agents/opencode/server.js) */
const TRAILER = /(?:\n\n\([^\n]*\))?\n\[Output truncated\. Continue reading with offset: \d+\]$/;
const NOTE = '(The context window has room for these lines at once. Write down what you need from them before you read on – in the file you make, or in a few words: they are gone once the conversation is shortened.)';

/** lines that were read one after the other (`more`: the file goes on after them) */
interface Run { from: number; to: number; more: boolean }
interface Part extends Run {
  path: string;
  /** so many lines may come through at once, where the rest of a part was left out */
  fits?: number;
}

/** a part of a file that is no longer than this: with its last lines cut off, and where to go on */
function part(text: string, max: number): { text: string; part: Part } | undefined {
  const head = PART.exec(text);
  if (!head) return undefined;
  const body = text.slice(head[0].length);
  const trailer = TRAILER.exec(body)?.[0] ?? '';
  const rows = body.slice(0, body.length - trailer.length);
  const lines = rows.split('\n');
  const [path, from] = [head[1]!, Number(head[2])];
  if (rows.length <= max) return { text, part: { path, from, to: from + lines.length - 1, more: !!trailer } };
  let size = 0;
  const kept = Math.max(1, lines.findIndex((l) => (size += l.length + 1) > max));
  // (a long line at the end: nothing is left out, and there is nothing to go on with)
  if (kept === lines.length) return { text, part: { path, from, to: from + kept - 1, more: !!trailer } };
  const to = from + kept - 1;
  return { text: `Read file ${path}, lines ${from}-${to}${head[3]}${lines.slice(0, kept).join('\n')}\n\n${NOTE}\n[Output truncated. Continue reading with offset: ${to + 1}]`, part: { path, from, to, more: true } };
}

/** a part of a file as Qwen Code's read_file gives it (its path stands in the call): as much as fits, sometimes without its middle */
const QWEN_PART = /^(Tool output truncated\. Persisted [^\n]*\n\n)?Showing lines (\d+)-(\d+) of (?:at least )?(\d+) total lines\.\n\n---\n\n/;

function qwenPart(text: string, call: Call['function']): Part | undefined {
  const head = call?.name === 'read_file' ? QWEN_PART.exec(text) : undefined;
  const path = head ? pathIn(call) : undefined;
  if (!head || !path) return undefined;
  const [from, to, of] = head.slice(2).map(Number) as [number, number, number];
  const lines = text.slice(head[0].length).split('\n');
  // (only what stands before a cut was read, and of the line it is in nobody knows how much)
  const left = lines.findIndex((l) => (head[1] && l === '...') || l === '[...truncated for compaction]');
  const cut = left < 0 ? lines.findIndex((l) => l.endsWith('... [truncated]')) : left - 1;
  const read = cut < 0 ? to : Math.min(to, from + Math.max(1, cut) - 1);
  // (what is left of this one had room: the next part may be nearly as long)
  return { path, from, to: read, more: read < of, ...(left < 0 ? {} : { fits: Math.max(1, Math.floor(lines.length * 0.8)) }) };
}

/** … as Claude Code's Read gives it: each line with its number; what there is to read, and from where, stands in the call */
const CLAUDE_LINE = /^ *(\d+)(?:\t|→|:)/;
/** what it says below a part that is not all that was asked for (asked for more than it gives at once, from a line on, it gives nothing: so many lines at a time is what there is to say) */
const CLAUDE_MORE = /\[Truncated: PARTIAL view[^\]]* Call Read with offset=\d+ limit=(\d+)/;

function claudePart(text: string, call: Call['function']): Part | undefined {
  const path = call?.name === 'Read' ? pathIn(call) : undefined;
  if (!path) return undefined;
  const lines = text.split('\n');
  const from = Number(CLAUDE_LINE.exec(lines[0] ?? '')?.[1] ?? NaN);
  if (Number.isNaN(from)) return undefined;
  // (words of Claude Code itself may follow)
  let n = 1;
  while (n < lines.length && Number(CLAUDE_LINE.exec(lines[n]!)?.[1]) === from + n) n++;
  // (whether the file goes on it seldom says: take() looks)
  const limit = Number(CLAUDE_MORE.exec(text)?.[1]);
  return { path, from, to: from + n - 1, more: false, ...(limit ? { fits: limit } : {}) };
}

/** one that is no longer than this: with its last lines cut off, and how to go on, in Claude Code's own words */
function claudeCut(text: string, call: Call['function'], max: number): { text: string; part?: Part; /** it was cut */ less?: boolean } {
  const all = claudePart(text, call);
  if (text.length <= max) return { text, ...(all ? { part: all } : {}) };
  // (its search gives 20,000 characters, whatever the window)
  if (!all) return { text: truncateMiddle(text, max) };
  const every = text.split('\n');
  const lines = every.splice(0, all.to - all.from + 1);
  // (what follows them is Claude Code's own, and comes once: the rules of the folder, where it works after the conversation
  // was shortened)
  const more = every.join('\n').trim();
  let size = 0;
  const over = lines.findIndex((l) => (size += l.length + 1) > max);
  // (only what follows its lines makes it longer, or it is one long line: there is nothing to go on with)
  const kept = Math.max(1, over);
  if (over < 0 || kept === lines.length) return { text, part: all };
  const to = all.from + kept - 1;
  return {
    text: `${lines.slice(0, kept).join('\n')}\n\n<system-reminder>\n[Truncated: PARTIAL view — ${all.path}: showing lines ${all.from}-${to}${NO_ROOM} Call Read with offset=${to + 1} limit=${kept} for the next page.]\n</system-reminder>${more && `\n\n${more}`}`,
    part: { path: all.path, from: all.from, to, more: true, fits: kept },
    less: true,
  };
}
/** … so it is known from Claude Code's */
const NO_ROOM = ', for there is no room for more at once.';
/** its word on a part, which stands below the last answer of those that came at once: it is another one where that part was cut here */
const CLAUDE_PARTIAL = /\[Truncated: PARTIAL view — (.*?): showing lines (\d+)-[^\n]*\]\n*/g;

/** a tool's answer that is no longer than this: a part of a file by whole lines, another one without its middle */
const cutTo = (text: string, max: number): { text: string; part?: Part } => part(text, max) ?? { text: truncateMiddle(text, max) };

const said = (m: Msg): string | undefined => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) && m.content.length === 1 && typeof (m.content[0] as { text?: unknown }).text === 'string' ? (m.content[0] as { text: string }).text : undefined);

/** the file a call names */
function pathIn(call: Call['function']): string | undefined {
  try {
    const all = JSON.parse(call?.arguments ?? '') as { path?: unknown; file_path?: unknown };
    const path = all.file_path ?? all.path;
    return typeof path === 'string' ? path : undefined;
  } catch {
    return undefined;
  }
}

/** the file a call wrote (its answer says so: one that failed changed nothing) */
const written = (call: Call['function'], answer: string): string | undefined =>
  /^(write|edit|write_file)$/i.test(call?.name ?? '') && /^(?:(?:Wrote|Created) file successfully|Edited |Successfully (?:created and wrote|overwrote)|Created new file: |The file: [^\n]* has been updated\.)/.test(answer) ? pathIn(call) : undefined;

const digest = (words: string): string => createHash('sha1').update(words).digest('hex');

/** when a file was changed last: another one than before, and its text is another one */
function stamp(path: string): string {
  try {
    const s = statSync(path);
    return `${s.mtimeMs} ${s.size}`;
  } catch {
    return '';
  }
}

/** the lines of a file; NaN for one that is too large to be read for this: most are logs, which grow at their end */
function linesOf(path: string): number {
  let n = 0;
  try {
    if (statSync(path).size > 10_000_000) return NaN;
    const text = readFileSync(path);
    for (let i = text.indexOf(10); i >= 0; i = text.indexOf(10, i + 1)) n++;
  } catch { /* it is gone */ }
  return n;
}

const isWhole = (p: Run): boolean => p.from === 1 && !p.more;

/** runs of lines in their order, with one more */
function join(runs: Run[], { from, to, more }: Run): Run[] {
  const out: Run[] = [];
  for (const r of [...runs, { from, to, more }].sort((a, b) => a.from - b.from)) {
    const last = out.at(-1);
    if (!last || r.from > last.to + 1) out.push(r);
    else if (r.to >= last.to) out[out.length - 1] = { ...r, from: last.from };
  }
  return out;
}

/** What was read of a file. */
interface FileRead {
  /** how far the agent came, by the line numbers the file has now */
  runs: Run[];
  /** what it read since the file was changed last: only the same lines of the same text are nothing new */
  same: Run[];
  parts: number;
  /** one of them was all of it */
  whole: boolean;
  stamp: string;
  lines: number;
  fits?: number;
}

/** What is new in a request: it counts once a model has answered – one that was refused (too long) no model has seen. */
const nothing = () => ({ parts: new Map<string, Part>(), calls: new Set<string>(), all: new Set<string>(), given: new Map<string, number>() });

/** What an agent did in one conversation since the person's last message, as its requests show it and as it reports its steps. */
export class Reading {
  /** the parts of files a model was given: the call each one answers, and its file */
  private readonly parts = new Map<string, string>();
  private readonly files = new Map<string, FileRead>();
  /** each other call it made, by its words and its answer: the same once more is nothing new */
  private readonly calls = new Set<string>();
  /** the files it wrote */
  private readonly wrote = new Set<string>();
  /** what stands in the last request a model answered, and in those that were refused or failed since */
  private there = new Set<string>();
  /** how often in a row it was shortened with nothing new done */
  private circles = 0;
  private last = nothing();
  private summary = false;
  private told = '';
  /** something is gone with the last request that was there before */
  shortened = false;

  /**
   * `parent`: the conversation it is a sub-agent of; `given`: the answers of tools in the conversation that a model got
   * already, and how much of each (in characters) – it stays the same, and what a message before was about is nothing new.
   * `own`: whose words the answers are in (Qwen Code, which cuts them itself, Claude Code; none: OpenCode). `cwd`: the
   * folder it works in, which OpenCode names its files from.
   */
  constructor(readonly parent?: string, public given: ReadonlyMap<string, number> = new Map(), readonly own?: 'qwen' | 'claude', readonly cwd = '') {}

  /** a file by one name, however a call names it */
  private at(path: string): string {
    return this.cwd ? resolve(this.cwd, path) : path;
  }

  /**
   * The messages of a request as they go to the model. `max`: the longest answer of a tool, in characters; `left`: what
   * the window has room for beside these messages, in tokens; `summary`: it asks for the summary the conversation is
   * shortened to – what is not in it is gone with the next request at the latest, which is the one that counts.
   */
  take(messages: unknown[], max: number, left: (besides: unknown[]) => number, summary = false): unknown[] {
    this.summary = summary;
    const asked = new Map<string, Call>();
    const last = nothing();
    /** the files whose writing stands in it */
    const writes = new Set<string>();
    /** the parts of files that were asked for at once, by the last answer of the model */
    const reads: Array<{ i: number; key: string; text: string; call?: Call['function']; cost: number }> = [];
    /** the parts that were cut here, by their file and first line */
    const less = new Set<string>();
    const out = [...(messages as Msg[])];
    const answer = out.map((m) => m.role).lastIndexOf('assistant');
    const put = (i: number, text: string): void => {
      const m = messages[i] as Msg;
      out[i] = text === said(m) ? m : { ...m, content: typeof m.content === 'string' ? text : [{ ...(m.content as object[])[0], text }] };
    };
    (messages as Msg[]).forEach((m, i) => {
      for (const c of m.tool_calls ?? []) if (c.id) asked.set(c.id, c);
      const text = m.role === 'tool' ? said(m) : undefined;
      if (text === undefined) return;
      const call = asked.get(m.tool_call_id ?? '')?.function;
      const words = `${call?.name}\n${call?.arguments}`;
      // (a server may give every call the same id)
      const key = `${m.tool_call_id}\n${words}`;
      const had = this.given.get(key);
      const read = this.own === 'qwen' ? qwenPart(text, call) : undefined;
      const cut = this.own === 'claude' ? claudeCut(text, call, Math.min(had ?? max, max)) : this.own ? { text, ...(read ? { part: read } : {}) } : cutTo(text, Math.min(had ?? max, max));
      if (cut.part) cut.part.path = this.at(cut.part.path);
      if ('less' in cut) less.add(`${cut.part!.path}:${cut.part!.from}`);
      put(i, cut.text);
      // (a part that was here and is a few words now was taken out: it is gone)
      if (cut.part || !this.parts.has(key)) last.all.add(key);
      last.given.set(key, had ?? max);
      const named = written(call, text);
      const file = named && this.at(named);
      if (file) writes.add(file);
      if (had !== undefined) return;
      if (file) this.wrote.add(file);
      if (!cut.part) {
        const done = digest(`${words}\n${text}`);
        if (!this.calls.has(done)) last.calls.add(done);
        return;
      }
      last.parts.set(key, this.seen(cut.part));
      if (i > answer && this.own !== 'qwen') reads.push({ i, key, text, call, cost: tokensAtMost(text.slice(0, max)).tokens });
    });
    // several files read at once share the room there is, the short ones first: together they came to more than the window,
    // each time anew. (With next to no room they do not fit: the conversation is shortened first, and they come again. Other
    // answers are not cut for it: they cannot be read on)
    if (reads.length > 1) {
      const to = (r: { text: string; call?: Call['function'] }, most: number) => (this.own ? claudeCut(r.text, r.call, most) : cutTo(r.text, most));
      for (const r of reads) put(r.i, to(r, 0).text);
      let room = Math.max(left(out), max / 4);
      reads.sort((a, b) => a.cost - b.cost).forEach((r, n) => {
        const { i, key, text, cost } = r;
        const tokens = Math.min(cost, room / (reads.length - n));
        room -= tokens;
        const share = Math.min(max, tokensAtMost(text, tokens).end);
        const cut = to(r, share);
        if ('less' in cut) less.add(`${this.at(cut.part!.path)}:${cut.part!.from}`);
        put(i, cut.text);
        last.given.set(key, share);
        last.parts.set(key, this.seen({ ...cut.part!, path: this.at(cut.part!.path) }));
      });
    }
    if (less.size) out.forEach((m, i) => {
      const text = m.role === 'tool' ? said(m) : undefined;
      const left = text?.replace(CLAUDE_PARTIAL, (is: string, path: string, from: string) => (!is.includes(NO_ROOM) && less.has(`${this.at(path)}:${from}`) ? '' : is));
      if (text !== left) put(i, left!.replace(/<system-reminder>\s*<\/system-reminder>\s*/g, ''));
    });
    this.last = last;
    this.shortened = [...this.there].some((k) => !last.all.has(k));
    // (asked for a summary, OpenCode leaves the last messages out: the conversation is not shortened yet, and what the server has read already stays as it is)
    if (this.shortened && !summary) this.told = this.tell(writes, max);
    for (const k of last.all) this.there.add(k);
    return out;
  }

  /** one of the answers of tools in a conversation is known here */
  knows(messages: unknown[]): boolean {
    return (messages as Msg[]).some((m) => m.tool_calls?.some((c) => [...this.there].some((k) => k.startsWith(`${c.id}\n`))));
  }

  /** Do these messages, of a conversation that was never shortened, go on with this one? What stood in its last request is in them then. */
  goesOn(messages: unknown[]): boolean {
    if (this.told) return false;
    const here = new Set((messages as Msg[]).flatMap((m) => m.tool_calls?.map((c) => `${c.id}\n${c.function?.name}\n${c.function?.arguments}`) ?? []));
    return [...this.there].every((k) => here.has(k));
  }

  /** a model has answered the last request: what is new in it was read, and done */
  answered(): void {
    this.circles = this.round;
    for (const [k, p] of this.last.parts) {
      this.parts.set(k, p.path);
      const f = this.files.get(p.path)!;
      f.runs = join(f.runs, p);
      f.same = join(f.same, p);
      f.parts++;
      f.whole ||= isWhole(p);
      if (p.fits) f.fits = Math.max(p.fits, f.fits ?? 0);
    }
    for (const c of this.last.calls) this.calls.add(c);
    this.there = this.last.all;
    this.given = this.last.given;
  }

  /** The agent reports a step (no read) that is done: one no request shows when the conversation is shortened right after it. */
  did(words: string, files: string[]): void {
    for (const f of files) this.wrote.add(this.at(f));
    const done = digest(words);
    if (this.calls.has(done)) return;
    this.calls.add(done);
    this.circles = 0;
  }

  /** a part as it is known here: whether the file goes on after it Claude Code does not say of one that is as long as it was asked for */
  private seen(p: Part): Part {
    const { lines } = this.fileOf(p.path);
    return this.own === 'claude' ? { ...p, more: p.to < lines } : p;
  }

  /** what was read of a file, looked at again when it was changed since */
  private fileOf(path: string): FileRead {
    const now = stamp(path);
    let f = this.files.get(path);
    if (!f) this.files.set(path, (f = { runs: [], same: [], parts: 0, whole: false, stamp: now, lines: linesOf(path) }));
    if (f.stamp === now) return f;
    const lines = linesOf(path);
    const by = lines - f.lines || 0;
    // (where it was changed nobody says: the lines that were read for sure, so none is left out)
    f.runs = f.runs.map((r) => ({ ...r, from: r.from > 1 ? r.from + Math.max(0, by) : 1, to: r.to + (r.more ? Math.min(0, by) : by) })).filter((r) => r.from <= r.to);
    return Object.assign(f, { same: [], stamp: now, lines });
  }

  /** the circles there are once the last request is answered */
  private get round(): number {
    const news = ({ path, from, to }: Part): boolean => !this.files.get(path)?.same.some((r) => r.from <= from && to <= r.to);
    if (this.last.calls.size || [...this.last.parts.values()].some(news)) return 0;
    return this.circles + Number(this.shortened && !this.summary);
  }

  /**
   * What it did that is not in the conversation any more: it was shortened. The words stay until it is shortened again –
   * they stand at its beginning, and a server's prompt cache with them.
   */
  gone(): string {
    return this.told;
  }

  private tell(/** the files whose writing is still there */ writes: Set<string>, max: number): string {
    const gone = new Set([...this.parts].filter(([k]) => !this.last.all.has(k)).map(([, path]) => path));
    const list = [...gone].flatMap((path) => {
      const f = this.fileOf(path);
      const here = [...this.last.parts.values()].filter((p) => p.path === path);
      const runs = here.reduce(join, f.runs);
      const [first] = runs;
      // (one it got whole at once it may just read again, and so the one part of a file in a window that holds many)
      if (!first || f.whole || here.some(isWhole) || (f.parts + here.length < 2 && !(first.more && max < AT_ONCE))) return [];
      // (the end of a file may be read first: it goes on at the first lines that are missing)
      const next = runs.length > 1 || first.more ? first.to + 1 : first.from > 1 ? 1 : 0;
      // (Qwen Code's offset is the number of lines it leaves out)
      return [`- ${path}: lines ${runs.map((r) => `${r.from}-${r.to}`).join(', ')}${next ? ` – go on with offset=${next - Number(this.own === 'qwen')}${f.fits ? `, limit=${f.fits}` : ''}` : ' (to its end)'}`];
    }).slice(-20);
    if (!list.length) return '';
    const wrote = [...this.wrote].filter((f) => !writes.has(f)).slice(-20);
    return `\n\n[Kurultay] You read these parts of files before the conversation was shortened. Do not begin with them again: go on where you stopped, and after each part write what you need from it into the file you make, or in a few words. Lines whose exact text you need for an edit you may read again, only those.\n${list.join('\n')}${wrote.length ? `\nFiles you wrote or changed since the message: ${wrote.join(', ')}` : ''}`;
  }

  /** the conversation was shortened so often with nothing new done in between: what it reads again and again (or '') */
  get circle(): string | undefined {
    if (this.round < CIRCLES) return undefined;
    return [...this.parts.values()].at(-1)?.split(/[\\/]/).at(-1)?.replace(/[()]/g, '') ?? '';
  }
}
