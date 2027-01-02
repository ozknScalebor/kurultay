/**
 * The head of a file with rules ("---", YAML, "---") as Claude Code takes it: for which files it holds (`paths`). The YAML
 * is read as people write it there: maps, lists in either form and over several lines, quoted and plain text, comments.
 * What is not valid is an error and not a guess, as it is for analyze/yaml.ts: such a head says nothing, and its rules
 * hold for every file.
 */
type Yaml = string | number | boolean | null | Yaml[] | { [k: string]: Yaml };

const COMMENT = /^\s*(?:#|$)/;
const indentOf = (l: string): number => /^[ \t]*/.exec(l)![0].length;
/** a key at the beginning of a line, in quotes or not, and the ":" behind it */
const KEY = /^(?:"((?:[^"\\]|\\.)*)"|'((?:[^']|'')*)'|([^\s#,[\]{}&*!|>'"%@`][^#]*?|[^\s#,[\]{}&*!|>'"%@`]))[ \t]*:(?=\s|$)/;
const ESCAPES: Record<string, string> = { n: '\n', t: '\t', r: '\r', 0: '\0', a: '\x07', b: '\b', e: '\x1b', f: '\f', v: '\v', ' ': ' ', '\t': '\t', '"': '"', '/': '/', '\\': '\\', N: '\x85', _: '\xa0', '\n': '' };
const wrong = (why: string): never => { throw new Error(`not YAML: ${why}`); };

/** the lines of a text over several ones as one: a line end is a blank, empty lines are line ends */
const folded = (t: string): string => t.replace(/[ \t]*\n((?:[ \t]*\n)*)[ \t]*/g, (_, more: string) => '\n'.repeat(more.split('\n').length - 1) || ' ');
const unescaped = (t: string): string => t.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|U([\da-f]{8})|([^]))/gi, (all, x: string, u: string, U: string, c: string) => (c === undefined ? String.fromCodePoint(Math.min(parseInt(x ?? u ?? U, 16), 0x10ffff)) : ESCAPES[c] ?? wrong(`unknown ${all}`)));

function plain(t: string): Yaml {
  if (/^(?:null|Null|NULL|~|-|)$/.test(t)) return null;
  if (/^(?:true|True|TRUE|false|False|FALSE)$/.test(t)) return /^t/i.test(t);
  return /^[-+]?(?:\d+|\d+\.\d*|\.\d+)(?:e[-+]?\d+)?$|^0x[\da-f]+$|^0o[0-7]+$/i.test(t) ? Number(t) : t;
}

/** quoted text that begins at `i`: what it says, and where it ends */
function quoted(s: string, i: number): { value: string; end: number } {
  const one = s[i] === "'";
  const m = (one ? /'((?:[^']|'')*)'/y : /"((?:[^"\\]|\\[^])*)"/y);
  m.lastIndex = i;
  const found = m.exec(s);
  if (!found) return wrong('a quote is open');
  // (a "\\" at the end of a line: the next one follows without a blank)
  const text = folded(one ? found[1]! : found[1]!.replace(/((?:^|[^\\])(?:\\\\)*)\\\n[ \t]*/g, '$1'));
  return { value: one ? text.replaceAll("''", "'") : unescaped(text), end: i + found[0].length };
}

/** `[a, b]` or `{a: b}` that begins at `i` */
function flow(s: string, i: number, deep = 0): { value: Yaml; end: number } {
  if (deep > 50) return wrong('too deep');
  const skip = (): void => { const m = /(?:\s|(?<=[\s,[{])#[^\n]*)*/y; m.lastIndex = i; i += m.exec(s)![0].length; };
  const open = s[i++];
  const close = open === '[' ? ']' : '}';
  const list: Yaml[] = [], map: Record<string, Yaml> = {};
  const one = (): Yaml => {
    // (what kind it is, or that it is a key)
    const tag = /(?:\?\s+)?(?:[!&][^\s,[\]{}]*(?:\s+|(?=[,\]}])))*/y;
    tag.lastIndex = i;
    i += tag.exec(s)![0].length;
    if (s[i] === '[' || s[i] === '{') { const r = flow(s, i, deep + 1); i = r.end; return r.value; }
    if (s[i] === '"' || s[i] === "'") { const r = quoted(s, i); i = r.end; return r.value; }
    const m = /(?:[^,[\]{}:#]|:(?![\s,[\]{}])|(?<=\S)#)*/y;
    m.lastIndex = i;
    const text = m.exec(s)![0];
    if (/^(?:[*|>%@`]|[-?](?:\s|$))/.test(text)) wrong(`a text begins with ${text[0]}`);
    i += text.length;
    return plain(folded(text.trim()));
  };
  for (;;) {
    skip();
    if (i >= s.length) return wrong('a list is open');
    if (s[i] === close) return { value: open === '[' ? list : map, end: i + 1 };
    if (s[i] === ',') return wrong('nothing before a comma');
    const key = one();
    skip();
    if (s[i] === ':') {
      i++;
      skip();
      const value = s[i] === ',' || s[i] === close ? null : one();
      if (open === '[') list.push({ [String(key)]: value }); else map[String(key)] = value;
      skip();
    } else if (open === '[') list.push(key);
    else map[String(key)] = null;
    if (s[i] === ',') i++;
    else if (s[i] !== close) return wrong('a comma is missing');
  }
}

class Lines {
  at = 0;
  readonly all: string[];
  /** those that begin with a tab: as far in as two blanks, and no part of a list in brackets or a long text of the outermost map */
  private readonly tabbed = new Set<number>();
  constructor(text: string) {
    this.all = text.split(/\r\n?|\n/).map((l, i) => l.replace(/^\t+/, (t) => { this.tabbed.add(i); return '  '.repeat(t.length); }));
  }

  /** the lines from one to another (without it) belong to the value of a key that stands `than` in */
  private noTabs(from: number, to: number, than: number, but: RegExp): void {
    for (let i = from; !than && i < to; i++) if (this.tabbed.has(i) && !but.test(this.all[i]!)) wrong('a tab at the beginning of a line');
  }

  /** the next line with something in it, and how far it stands in; -1: there is none */
  next(): number {
    while (this.at < this.all.length && COMMENT.test(this.all[this.at]!)) this.at++;
    return this.at < this.all.length ? indentOf(this.all[this.at]!) : -1;
  }

  /** whatever stands further in than `than` */
  block(than: number, deep = 0): Yaml {
    if (deep > 50) return wrong('too deep');
    const in_ = this.next();
    if (in_ <= than) return null;
    const line = this.all[this.at]!.slice(in_);
    const item = /^-(?=\s|$)/.test(line);
    if (!item && !KEY.test(line)) return this.value(in_, than, deep);
    // (only a text may stand behind blanks and a tab)
    if (this.all[this.at]!.slice(0, in_).includes('\t')) return wrong('a tab before a list or a key');
    return item ? this.list(in_, deep) : this.map(in_, deep);
  }

  private list(in_: number, deep: number): Yaml[] {
    const out: Yaml[] = [];
    while (this.next() === in_ && /^-(?=\s|$)/.test(this.all[this.at]!.slice(in_))) {
      // (what stands behind the "-" is as far in as it stands)
      this.all[this.at] = `${' '.repeat(in_ + 1)}${this.all[this.at]!.slice(in_ + 1)}`;
      out.push(this.block(in_, deep + 1));
    }
    if (this.next() > in_) wrong('a line stands too far in');
    return out;
  }

  map(in_: number, deep = 0): Record<string, Yaml> {
    const out: Record<string, Yaml> = {};
    while (this.next() === in_) {
      const line = this.all[this.at]!.slice(in_);
      const m = KEY.exec(line);
      if (!m) return wrong('no key');
      const key = m[1] !== undefined ? unescaped(m[1]) : m[2]?.replaceAll("''", "'") ?? m[3]!;
      if (/:\s/.test(m[3] ?? '')) wrong('two keys in a line');
      const rest = line.slice(m[0].length);
      this.all[this.at] = ' '.repeat(in_ + m[0].length) + rest;
      let value: Yaml;
      if (!COMMENT.test(rest)) value = this.value(in_ + m[0].length, in_, deep);
      else {
        this.at++;
        // (a list may stand as far in as its key)
        value = this.next() === in_ && /^-(?=\s|$)/.test(this.all[this.at]!.slice(in_)) ? this.list(in_, deep + 1) : this.block(in_, deep + 1);
      }
      Object.defineProperty(out, key, { value, enumerable: true, configurable: true, writable: true });
    }
    if (this.next() > in_) wrong('a line stands too far in');
    return out;
  }

  /** a value that begins in this line, `from` letters in, and goes on in those further in than `than` */
  private value(from: number, than: number, deep: number): Yaml {
    const line = this.all[this.at]!;
    const mark = /^\s*((?:(?:&[^\s,[\]{}]+|!\S*)(?:\s+|$))+)/.exec(line.slice(from));
    if (mark) {
      // (a name for it, or what kind it is)
      const tag = /!!str\b/.test(mark[1]!);
      const rest = line.slice(from + mark[0].length);
      this.all[this.at] = ' '.repeat(from + mark[0].length) + rest;
      const value = COMMENT.test(rest) ? (this.at++, this.block(than, deep + 1)) : this.value(from + mark[0].length, than, deep);
      return tag && value !== null && typeof value !== 'object' ? rest.replace(/\s#.*$/, '').trim() : value;
    }
    const start = from + /^\s*/.exec(line.slice(from))![0].length;
    const c = line[start]!;
    if (c === '|' || c === '>') return this.long(line.slice(start), than);
    if ('[{"\''.includes(c)) {
      // (to its end, wherever that is; a line that stands less far in belongs to something else)
      let n = this.at + 1;
      while (n < this.all.length && (!this.all[n]!.trim() || indentOf(this.all[n]!) > than || /^\s*[\]}]/.test(this.all[n]!))) n++;
      const s = this.all.slice(this.at, n).join('\n');
      const { value, end } = c === '[' || c === '{' ? flow(s, start) : quoted(s, start);
      const behind = s.slice(end);
      const rest = behind.split('\n')[0]!;
      if (rest.trim() && !/^\s+#/.test(rest)) wrong('something stands behind it');
      const lines = s.slice(0, end).split('\n').length;
      if (c === '[' || c === '{') this.noTabs(this.at + 1, this.at + lines, than, /^\s*(?:[\]},#]|$)/);
      this.at += lines;
      if (this.next() > than) wrong('a line stands too far in');
      return value;
    }
    if ('*%@`'.includes(c) || /^[-?]\s/.test(line.slice(start))) return wrong(`a text begins with ${c}`);
    const words: string[] = [];
    for (let first = true; this.at < this.all.length; first = false) {
      const l = first ? line.slice(start) : this.all[this.at]!;
      if (!first && l.trim() && indentOf(l) <= than) break;
      const note = /(?:^|\s)#/.exec(l);
      const text = (note ? l.slice(0, note.index) : l).trim();
      if (/:(?:\s|$)/.test(text)) return wrong('a second ":"');
      words.push(text);
      this.at++;
      if (note) {
        if (this.next() > than) wrong('a text goes on behind a comment');
        break;
      }
    }
    while (words.length && !words[words.length - 1]) words.pop();
    return words.length > 1 ? folded(words.join('\n')) : plain(words[0] ?? '');
  }

  /** the lines behind "|" or ">" */
  private long(head: string, than: number): string {
    const m = /^([|>])(?:([-+]?)([1-9]?)|([1-9])([-+]))\s*(?:\s#.*)?$/.exec(head);
    if (!m) return wrong('something stands behind | or >');
    const block: string[] = [];
    const begins = this.at + 1;
    for (this.at++; this.at < this.all.length && (!this.all[this.at]!.trim() || indentOf(this.all[this.at]!) > than); this.at++) block.push(this.all[this.at]!);
    this.noTabs(begins, this.at, than, COMMENT);
    const first = block.find((l) => l.trim()) ?? '';
    const in_ = Number(m[3] || m[4]) + Math.max(than, 0) || indentOf(first);
    if (block.some((l) => l.trim() && (indentOf(l) < in_ || l.slice(0, in_) !== first.slice(0, in_)))) wrong('a line stands less far in than the first');
    const text = block.map((l) => l.slice(in_)).join('\n').replace(/\n+$/, '');
    return (m[1] === '>' ? folded(text) : text) + (text && (m[2] || m[5]) !== '-' ? '\n' : '');
  }
}

/** what is written there, by its name; in a text that is no map there is nothing */
function yamlOf(text: string): Record<string, Yaml> {
  const lines = new Lines(text.replace(/^\.\.\.(?:\s[^]*)?$/m, ''));
  const in_ = lines.next();
  if (in_ < 0 || !KEY.test(lines.all[lines.at]!.slice(in_))) return {};
  const all = lines.map(in_);
  if (lines.next() >= 0) wrong('a line stands less far in than the first');
  return all;
}

const reads = (text: string): boolean => { try { yamlOf(text); return true; } catch { return false; } };
/** A pattern begins with "*" or has "{a,b}" in it, which is no YAML: as Claude Code does it, such values are put in quotes then – but not a list or a quoted text that is right by itself */
const inQuotes = (text: string): string => text.split('\n').map((l) => {
  const m = /^([a-zA-Z_-]+):\s+(.+)$/.exec(l);
  const v = m?.[2] ?? '';
  return !m || /^"[^]*"$|^'[^]*'$/.test(v) || !/[{}[\]*&#!|>%@`]|: /.test(v) || (/^["'[]/.test(v) && reads(l)) ? l : `${m[1]}: "${v.replace(/[\\"]/g, '\\$&')}"`;
}).join('\n');

/** a line parted at its commas, not at those in "{ts,tsx}" */
function parted(line: string): string[] {
  const out = [''];
  let deep = 0;
  for (const c of line) {
    if (c === '{') deep++;
    else if (c === '}') deep--;
    if (c === ',' && deep <= 0) out.push('');
    else out[out.length - 1] += c;
  }
  return out;
}

/** The patterns of the files a text holds for (none: for all), and the text without its head. */
export function ruleHead(whole: string): { paths?: string[]; body: string } {
  const src = whole.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const m = /^---\s*\n([^]*?)---\s*\n?/.exec(src);
  if (!m) return { body: src };
  const body = src.slice(m[0].length);
  for (const text of [m[1]!, inQuotes(m[1]!)]) {
    let value: Yaml | undefined;
    try { value = yamlOf(text).paths; } catch { continue; }
    const all = (Array.isArray(value) ? value.flat(9).filter((x) => typeof x === 'string') : typeof value === 'string' ? [value] : [])
      .flatMap(parted).map((x) => x.trim().replace(/\/\*\*$/, '').trimEnd()).filter(Boolean);
    return all.every((x) => x === '**') ? { body } : { paths: all, body };
  }
  return { body };
}
