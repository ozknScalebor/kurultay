/**
 * The classes and methods of a source file, read from its text alone: no grammar and no rules of one language – braces
 * (C, C++, Java, C#, JavaScript, Go, Rust …) or indentation (Python, Ruby …), names in front of parentheses, and
 * the words most languages share. It is not a parser: what it cannot tell is left out, and the review then shows the
 * lines around the change in place of the whole method.
 */

export interface Block {
  kind: 'type' | 'method';
  name: string;
  /** the class it is in, or the one it is defined for (Foo::bar); none: a function of the file */
  owner?: string;
  /** first and last line (from 1); the head runs from start to head */
  start: number;
  head: number;
  end: number;
  /** the head as one line, spaces evened out */
  signature: string;
  /** a declaration without a body (an interface's method, a header's prototype) */
  proto?: boolean;
  /** a macro that opens a body (TEST(a, b) { … }): its name is not the method's */
  macro?: boolean;
}

/** a field, setting or constant declared in a class or at the top of the file */
export interface Field {
  name: string;
  owner?: string;
  line: number;
  text: string;
}

export interface Outline {
  /** the file's lines as they are, and with comments and strings blanked out (same columns) */
  lines: string[];
  code: string[];
  methods: Block[];
  types: Block[];
  fields: Field[];
}

export const CONTROL = new Set('if for while switch catch else do try return synchronized using lock foreach with when match unless until elif elsif except finally throw new delete sizeof typeof await yield case default in not and or defined assert guard select loop super this static_assert alignas __attribute__ __declspec decltype noexcept throws func function fn def fun sub proc'.split(' '));
/** words that are statements in some languages and method names in others: a type in front of one makes it a name */
const SOFT = new Set('and or not until delete function with when match loop is select proc sub guard unless defined lock super repeat in default'.split(' '));
const DECLARES = /(?:^|\s)(?:function|func|fun|def|fn|sub|proc)\b/;
const TYPE_WORD = /^(?:class|struct|interface|enum|union|record|trait|impl|object|protocol|extension|namespace|module|package|mixin)$/;

/** The text with comments and strings blanked out (a string leaves its first mark: there is something): every other character keeps its place, line ends too. `hash`: a # begins a comment (not where a file has braces: `#include`), and a / none (Python's `a // b`). */
export function maskCode(text: string, hash?: boolean): string {
  // (nothing tells of a few lines without a block: both begin one)
  const by = hash === undefined ? blocks(text) : hash ? 'indentation' : 'braces';
  const sharp = by !== 'braces';
  const slash = by !== 'indentation';
  const out = text.split('');
  const n = text.length;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to && k < n; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  const lineEnd = (from: number) => {
    const e = text.indexOf('\n', from);
    return e < 0 ? n : e;
  };
  const string = (from: number, to: number) => {
    blank(from, to);
    out[from] = '"';
    // (the names it takes in are code: Python's f"… {name}", C#'s $"… {name}")
    if (!/(?:^|\W)(?:r?f|fr|\$@?|@\$)$/i.test(text.slice(Math.max(0, from - 3), from))) return;
    for (const m of text.slice(from, to).matchAll(/\{\{|\{([^{}]*)\}/g)) {
      for (const { index, 2: name } of (m[1] ?? '').matchAll(/(["']).*?\1|![rsa]\b|:.*|([\p{L}\p{N}_$.]+)/gu)) {
        const at = from + m.index + 1 + index;
        for (let k = at; k < at + (name?.length ?? 0); k++) out[k] = text[k]!;
      }
    }
  };
  // where a template string's ${ … } ends, by the depth of braces in it
  const templates: number[] = [];
  let depth = 0;
  /** the string of a template from i (after its ` or its }) to the closing ` or the next ${ */
  const template = (from: number): number => {
    let k = from;
    while (k < n && text[k] !== '`') {
      if (text[k] === '\\') k += 2;
      else if (text[k] === '$' && text[k + 1] === '{') {
        blank(from, k + 2);
        templates.push(depth);
        return k + 2;
      } else k++;
    }
    blank(from, k + 1);
    return k + 1;
  };
  let before = '';
  const plain = /[\w\s]+/y;
  for (let i = 0; i < n; ) {
    // names and spaces open nothing: over them at once
    plain.lastIndex = i;
    const run = plain.exec(text);
    if (run) {
      const last = run[0].trimEnd().at(-1);
      if (last) before = last;
      i = plain.lastIndex;
      if (i >= n) break;
    }
    const c = text[i]!;
    const d = text[i + 1];
    if (c === '/' && d === '/' && slash) {
      const e = lineEnd(i);
      blank(i, e);
      i = e;
    } else if (c === '/' && d === '*' && slash) {
      const e = text.indexOf('*/', i + 2);
      blank(i, e < 0 ? n : e + 2);
      i = e < 0 ? n : e + 2;
    } else if (c === '#' && sharp && (i === 0 || /\s/.test(text[i - 1]!))) {
      const e = lineEnd(i);
      blank(i, e);
      i = e;
    } else if ((c === '"' || c === "'") && d === c && text[i + 2] === c) {
      const e = text.indexOf(c.repeat(3), i + 3);
      string(i, e < 0 ? n : e + 3);
      i = e < 0 ? n : e + 3;
      before = 'x';
    } else if (c === '"' && /R$/.test(before) && /^"[^\s()\\]{0,16}\(/.test(text.slice(i, i + 20))) {
      // C++ R"x( … )x"
      const close = `)${text.slice(i + 1, text.indexOf('(', i))}"`;
      const e = text.indexOf(close, i);
      string(i, e < 0 ? n : e + close.length);
      i = e < 0 ? n : e + close.length;
      before = 'x';
    } else if (c === '"' || c === "'") {
      // a ' in a number (1'000), before a lifetime ('a) or alone in its line opens no string (behind the f of Python's f'…' it does)
      const e = lineEnd(i);
      let k = i + 1;
      while (k < e && text[k] !== c) k += text[k] === '\\' ? 2 : 1;
      if (c === "'" && (k >= e || (/\w/.test(text[i - 1] ?? '') && !(sharp && /(?:^|\W)(?:[rbuf]|[rf]b|b[rf]|fr|rf)$/i.test(text.slice(Math.max(0, i - 3), i)))) || (/[<&]/.test(text[i - 1] ?? '') && /^'\w+[^\w']/.test(text.slice(i, i + 40))))) i++;
      else {
        string(i, Math.min(k + 1, e));
        i = Math.min(k + 1, e);
      }
      before = 'x';
    } else if (c === '`') {
      out[i] = '"';
      i = template(i + 1);
      before = 'x';
    } else if (c === '/' && (before === '' || /[(,=:[!&|?{};+\-*%~^<>]/.test(before) || /(?:^|\W)(?:return|typeof|case|in|of)$/.test(text.slice(Math.max(0, i - 10), i).trimEnd()))) {
      // a regular expression, when it ends on its line
      const e = lineEnd(i);
      let k = i + 1;
      let set = false;
      while (k < e && (set || text[k] !== '/')) {
        if (text[k] === '\\') k++;
        else if (text[k] === '[') set = true;
        else if (text[k] === ']') set = false;
        k++;
      }
      if (k < e) {
        blank(i, k + 1);
        i = k + 1;
        before = 'x';
      } else {
        i++;
        before = c;
      }
    } else {
      if (c === '{') depth++;
      if (c === '}') {
        if (templates.length && templates.at(-1) === depth) {
          templates.pop();
          out[i] = ' ';
          i = template(i + 1);
          continue;
        }
        depth = Math.max(0, depth - 1);
      }
      if (!/\s/.test(c)) before = c;
      i++;
    }
  }
  return out.join('');
}

/** what the file opens its blocks with (undefined: it has none) */
function blocks(text: string): 'braces' | 'indentation' | undefined {
  let open = 0;
  let colon = 0;
  for (const l of text.split('\n')) {
    const t = l.trimEnd();
    if (/[{};]$/.test(t)) open++;
    else if (/^\s*(?:(?:async\s+)?(?:def|class|if|elif|else|for|while|try|except|with|module)\b.*:?)$/.test(t)) colon++;
  }
  return open + colon === 0 ? undefined : open >= colon ? 'braces' : 'indentation';
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').replace(/\s*([(),<>[\]])\s*/g, '$1').replace(/,/g, ', ').trim();

/** A head without what is in its parentheses and braces, its annotations and `template <…>`: every other character keeps its place. */
function flatten(head: string): string {
  const out = head.split('');
  for (let i = 0, d = 0; i < head.length; i++) {
    const c = head[i]!;
    if (/[)}\]]/.test(c)) d = Math.max(0, d - 1);
    if (d > 0 && c !== '\n') out[i] = ' ';
    if (/[({[]/.test(c)) d++;
  }
  return out.join('');
}

/** A head with its annotations (@Test(expected = X), Rust's #[test], C#'s [Fact]) and `template <…>` blanked out: they come before the name and have names and parentheses of their own. */
function bare(head: string): string {
  let out = head;
  const cut = (from: number, to: number) => { out = out.slice(0, from) + out.slice(from, to).replace(/[^\n]/g, ' ') + out.slice(to); };
  for (const m of head.matchAll(/\btemplate\s*</g)) {
    let k = m.index + m[0].length;
    for (let angle = 1, p = 0; k < head.length && angle > 0; k++) {
      const c = head[k]!;
      if (c === '(') p++;
      else if (c === ')') p--;
      else if (p === 0 && c === '<') angle++;
      else if (p === 0 && c === '>' && head[k - 1] !== '-') angle--;
    }
    cut(m.index, k);
  }
  for (const m of head.matchAll(/@[\w.$]+[ \t]*(\()?/g)) {
    let k = m.index + m[0].length;
    if (m[1]) for (let p = 1; k < head.length && p > 0; k++) p += head[k] === '(' ? 1 : head[k] === ')' ? -1 : 0;
    cut(m.index, k);
  }
  // Rust: pub(crate) fn
  for (const m of head.matchAll(/\bpub\s*\([^()]*\)/g)) cut(m.index, m.index + m[0].length);
  for (;;) {
    const m = /^\s*(#?!?\[)/.exec(out);
    if (!m) return out;
    let k = m[0].length;
    for (let d = 1; k < out.length && d > 0; k++) d += out[k] === '[' ? 1 : out[k] === ']' ? -1 : 0;
    // (what follows an attribute is a head; [a, b] = f() is not one)
    if (!/^\s*[\w[#<~]/.test(out.slice(k))) return out;
    cut(m[0].length - m[1]!.length, k);
  }
}

/** the name of what a head opens, when it is a method: `int Foo::bar(int a) const`, `const f = (a) =>`, `def f(a)` */
function methodName(whole: string, needsWord: boolean): { name: string; owner?: string; macro?: boolean; word: boolean } | undefined {
  const head = bare(whole);
  const flat = flatten(head);
  // f = (a) => …, f: (a) => …, f = function (a) …
  const arrow = /(?:^|[\s,])([\w$]+)\s*[?!]?\s*(?::[^=]*)?=\s*(?:async\b\s*)?(?:function\b|(?:<[^()]*>\s*)?\(\s*\)\s*(?::[^=]*)?[=-]>|[\w$]+\s*[=-]>)/.exec(flat)
    ?? /(?:^|[\s,])([\w$]+)\s*:\s*(?:async\b\s*)?(?:function\b|\(\s*\)\s*=>|[\w$]+\s*=>)/.exec(flat);
  if (arrow && !CONTROL.has(arrow[1]!)) return { name: arrow[1]!, word: true };
  let depth = 0;
  for (let i = 0; i < head.length; i++) {
    const c = head[i]!;
    if (c === ')') depth = Math.max(0, depth - 1);
    if (c !== '(') continue;
    if (depth++ > 0) continue;
    const before = head.slice(0, i);
    let close = i;
    for (let k = i, d = 0; k < head.length; k++) {
      if (head[k] === '(') d++;
      if (head[k] === ')' && --d === 0) {
        close = k;
        break;
      }
    }
    if (close === i) return undefined;
    const rest = head.slice(close + 1);
    const op = /(?:^|[\s:*&])(operator\s*[^\w\s(]+|operator\s*\(\)|operator\s+[\w:*& ]+)\s*$/.exec(before);
    if (op) return { name: op[1]!.replace(/\s+/g, ''), ...ownerOf(before.slice(0, op.index + 1)), word: true };
    if (/(?:^|[\s:*&])operator\s*$/.test(before) && /^\(\s*\)\s*(?:<[^()]*>\s*)?\(/.test(head.slice(i))) return { name: 'operator()', ...ownerOf(before.replace(/operator\s*$/, '')), word: true };
    const m = /([~]?[A-Za-z_$][\w$]*[!?]?)\s*(?:<[^()]*>)?\s*$/.exec(before);
    // a value that is called, not a method that is declared: x = f(…)
    if (/(?:^|[^=!<>])=(?!=)/.test(flat.slice(0, i).replace(/<[^<>]*>/g, ''))) return undefined;
    const ann = m && /@[\w.$]*$/.test(before.slice(0, m.index));
    const typed = m && SOFT.has(m[1]!) && /[\w>\]*&]\s+[*&]*$/.test(before.slice(0, m.index)) && !CONTROL.has(/(\w+)\W*$/.exec(before.slice(0, m.index))?.[1] ?? '');
    if (!m || ann || (CONTROL.has(m[1]!) && !typed)) {
      if (m && !ann && /^(?:if|for|while|switch|catch|foreach|using|lock|synchronized|when|match|with|return|throw|new|await|assert|elif|except|select)$/.test(m[1]!)) return undefined;
      continue;
    }
    // __declspec(…) void f(…): the name comes after
    if (/^\s*(?!(?:throws|throw|noexcept|requires|const|override|final|where|volatile|decltype|returns|mutable|is)\b)[A-Za-z_~][\w:<>*&~[\]?,.\s]*?[\s*&:][~\w$]+\s*(?:<[^()]*>)?\s*\(/.test(rest) && /^[A-Z_][A-Z0-9_]*$|^__/.test(m[1]!)) continue;
    const front = before.slice(0, m.index);
    if (/[.]\s*$|->\s*$|\?\.\s*$/.test(front)) return undefined;
    const word = /[\w>*&\]?]\s*[*&]*\s*$|::\s*$/.test(front);
    if (needsWord && !DECLARES.test(front)) return undefined;
    if (/(?:^|\s)(?:return|new|throw|await|yield|else|case|delete|goto)\s*$/.test(front)) return undefined;
    // f(…) { } alone, all capitals: a macro
    const macro = /^[A-Z][A-Z0-9_]{2,}$/.test(m[1]!) && !front.trim();
    return { name: m[1]!, ...ownerOf(front, /^\s*func\s*\(([^)]*)\)/.exec(head)?.[1]), ...(macro ? { macro } : {}), word };
  }
  return undefined;
}

/** Foo of `void ns::Foo::` in front of a name (or of the receiver of `func (f *Foo) `) */
function ownerOf(front: string, receiver?: string): { owner?: string } {
  const m = /([A-Za-z_]\w*)\s*(?:<[^()]*>)?\s*::\s*$/.exec(front) ?? (receiver ? /([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*$/.exec(receiver) : null);
  return m ? { owner: m[1]! } : {};
}

/** the name of a class a head opens */
function typeName(head: string): { name: string; word: string } | undefined {
  const h = bare(head).replace(/\[\[[^\]]*\]\]/g, ' ');
  const words = [...h.matchAll(/[A-Za-z_$][\w$]*|[^\s\w]/g)];
  for (const [i, w] of words.entries()) {
    if (!/^[\w$]/.test(w[0])) return undefined;
    if (!TYPE_WORD.test(w[0])) continue;
    const next = words[i + 1]?.[0];
    if (w[0] === 'enum' && /^(?:class|struct)$/.test(next ?? '')) continue;
    const after = h.slice(w.index + w[0].length);
    const named = after.split(/\b(?:extends|implements|with|where|permits|for)\b|:(?!:)|[({<]/)[0]!;
    const names = [...named.matchAll(/[A-Za-z_$][\w$]*/g)].map((x) => x[0]).filter((x) => x !== 'final' && x !== 'sealed' && !/^[A-Z0-9_]+_(?:API|EXPORT|EXPORTS)$/.test(x));
    // struct Foo make(int a) – a function that returns one
    if (names.length > 1 && /^[^{]*\(/.test(after) && !named.includes('::') && !/^[A-Z][A-Z0-9_]+$/.test(names[0]!)) return undefined;
    // `record`, `object`, `module` as plain names: they open a type only with a name after them
    if (!names.length) return /^(?:class|struct|union|enum|namespace)$/.test(w[0]) ? { name: '', word: w[0] } : undefined;
    if (w[0] === 'impl') {
      const of = /\bfor\s+([A-Za-z_]\w*)/.exec(after)?.[1];
      return { name: of ?? names.at(-1)!, word: w[0] };
    }
    return { name: names.at(-1)!, word: w[0] };
  }
  return undefined;
}

interface Open {
  block?: Block;
  kind: 'type' | 'method' | 'other';
  enumeration?: boolean;
  parens: number;
  headFrom: number;
}

/** What a file declares. */
export function outline(text: string): Outline {
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  const braces = blocks(text) === 'braces';
  let masked = maskCode(text);
  // #define, #include …: no code of the file's own (their braces do not count); #if … #else: the first way counts
  if (braces) masked = masked.replace(/^[ \t]*#[ \t]*(?:define|include|pragma|undef|error|warning|region|endregion|import|line|using)\b(?:[^\n\\]|\\\r?\n|\\)*/gm, (m) => m.replace(/[^\r\n]/g, ' '));
  const branches = new Map<number, string>();
  if (braces) {
    for (const [i, l] of masked.split('\n').entries()) {
      const d = /^[ \t]*#[ \t]*(if|ifdef|ifndef|else|elif|endif)\b/.exec(l);
      if (d) branches.set(i + 1, d[1]!);
    }
    masked = masked.replace(/^[ \t]*#[ \t]*(?:if|ifdef|ifndef|else|elif|endif)\b(?:[^\n\\]|\\\r?\n|\\)*/gm, (m) => m.replace(/[^\r\n]/g, ' '));
  }
  const code = masked.split('\n').map((l) => l.replace(/\r$/, ''));
  const o: Outline = { lines, code, methods: [], types: [], fields: [] };
  if (braces) byBraces(masked, o, branches);
  else byIndent(o);
  o.methods.sort((a, b) => a.start - b.start || b.end - a.end);
  o.types.sort((a, b) => a.start - b.start || b.end - a.end);
  return o;
}

/** does `new Foo(…)` stand right in front of a brace? */
function isNew(text: string, from: number, to: number): boolean {
  let k = to - 1;
  while (k >= from && /\s/.test(text[k]!)) k--;
  if (text[k] !== ')') return false;
  for (let d = 0; k >= from; k--) {
    if (text[k] === ')') d++;
    else if (text[k] === '(' && --d === 0) break;
  }
  return k > from && /\bnew\s+[\w.$]+\s*(?:<[^()]*>\s*)?$/.test(text.slice(Math.max(from, k - 300), k));
}

function byBraces(text: string, o: Outline, branches: Map<number, string>): void {
  const starts = [0];
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineAt = (pos: number) => {
    let a = 0;
    let b = starts.length - 1;
    while (a < b) {
      const m = (a + b + 1) >> 1;
      if (starts[m]! <= pos) a = m;
      else b = m - 1;
    }
    return a + 1;
  };
  // a language that ends its statements with the line (Go, Kotlin, Swift, some JavaScript)
  const filled = o.code.filter((l) => l.trim());
  const byLine = filled.filter((l) => /;\s*$/.test(l)).length < filled.length * 0.03;
  const stack: Open[] = [];
  const inner: Array<Open | undefined> = [];
  const snapshots: Array<{ stack: Open[]; parens: number; from: number }> = [];
  let parens = 0;
  let from = 0;

  const headOf = (to: number): { text: string; at: number } => {
    let at = from;
    if (byLine) {
      // the lines above that ended a statement are no part of the head
      let p = 0;
      for (let i = from; i < to; i++) {
        const c = text[i]!;
        if (c === '(' || c === '[') p++;
        else if (c === ')' || c === ']') p--;
        else if (c === '\n' && p === 0 && text.slice(at, i).trim() && !/[,=+\-*/&|(<:?]\s*$/.test(text.slice(at, i)) && !/^\s*(?:[{.:?&|]|->|=>|where\b|throws\b)/.test(text.slice(i + 1, to + 1))) at = i + 1;
      }
    }
    let raw = text.slice(at, to);
    const access = /^\s*(?:(?:public|private|protected|internal|signals|Q_SIGNALS|slots|Q_SLOTS)\s*)+:(?!:)/.exec(raw);
    if (access) {
      at += access[0].length;
      raw = raw.slice(access[0].length);
    }
    const lead = /^\s*/.exec(raw)![0].length;
    return { text: raw.slice(lead), at: at + lead };
  };
  const enclosing = (kind: 'type' | 'method') => [...stack].reverse().find((s) => s.kind === kind && s.block?.name)?.block;
  // in a method's body, and not in a class of its own there (a local class, an anonymous one)
  const inMethod = () => [...stack].reverse().find((s) => s.kind !== 'other')?.kind === 'method';
  const owner = (own?: string) => own ?? (enclosing('type')?.name || undefined);
  const statement = (to: number) => {
    // a declaration without a body: at the top of the file or in a class
    if (inMethod() || stack.at(-1)?.kind === 'other' || parens !== (stack.at(-1)?.parens ?? 0)) return;
    const h = headOf(to);
    if (!h.text.includes('(') && !h.text.includes('=>')) return;
    const m = methodName(h.text, false);
    if (!m || m.macro || (!m.word && stack.at(-1)?.kind !== 'type') || typeName(h.text)) return;
    const word = /^\w+/.exec(h.text)?.[0] ?? '';
    if (CONTROL.has(word) && !DECLARES.test(h.text)) return;
    const own = owner(m.owner);
    const arrow = /=>/.test(h.text);
    o.methods.push({ kind: 'method', name: m.name, ...(own ? { owner: own } : {}), start: lineAt(h.at), head: arrow ? lineAt(h.at) : lineAt(to), end: lineAt(to), signature: oneLine(arrow ? h.text.slice(0, h.text.indexOf('=>') + 2) : h.text), ...(arrow ? {} : { proto: true }) });
  };

  let line = 1;
  inner[1] = undefined;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (c === '\n') {
      line++;
      inner[line] = stack.at(-1);
      const d = branches.get(line);
      if (d?.startsWith('if')) snapshots.push({ stack: [...stack], parens, from });
      else if (d === 'endif') snapshots.pop();
      else if (d && snapshots.length) {
        const s = snapshots.at(-1)!;
        // the other way through the same place: what the first way opened or closed is as it was before
        for (const x of stack.slice(s.stack.length)) if (x.block) x.block.end = Math.max(x.block.end, line);
        if (from !== s.from) from = i + 1;
        stack.length = 0;
        stack.push(...s.stack);
        parens = s.parens;
      }
    } else if (c === '(' || c === '[') parens++;
    else if (c === ')' || c === ']') parens = Math.max(stack.at(-1)?.parens ?? 0, parens - 1);
    else if (c === ';') {
      if (parens === (stack.at(-1)?.parens ?? 0)) {
        statement(i);
        from = i + 1;
      }
    } else if (c === '{') {
      const open: Open = { kind: 'other', parens, headFrom: from };
      const made = i - from <= 6000 && isNew(text, from, i);
      // braces of a long table of data: no head is that long
      const table = i - from > 6000;
      const constant = !table && stack.at(-1)?.enumeration && /(?:^|,)\s*([A-Za-z_]\w*)\s*(?:\([^{}]*\))?\s*$/.exec(text.slice(from, i));
      if (made || (constant && constant[1] !== stack.at(-1)!.block?.name)) {
        // new Foo(…) { … }, a constant of an enum with methods of its own: a class without a name
        open.kind = 'type';
      } else if (!table && parens === (stack.at(-1)?.parens ?? 0)) {
        const h = headOf(i);
        const t = typeName(h.text);
        const m = t ? undefined : methodName(h.text, inMethod());
        const at = { start: lineAt(h.at), head: line, end: line, signature: oneLine(h.text) };
        if (t) {
          open.kind = 'type';
          open.enumeration = t.word === 'enum';
          open.block = { kind: 'type', name: t.name, ...(owner() ? { owner: owner() } : {}), ...at };
          if (t.name) o.types.push(open.block);
        } else if (m) {
          const own = owner(m.owner);
          open.kind = 'method';
          open.block = { kind: 'method', name: m.name, ...(own ? { owner: own } : {}), ...at, ...(m.macro ? { macro: true } : {}) };
          o.methods.push(open.block);
        } else if (/^extern\s*"\s*$/.test(h.text)) open.kind = 'type';
      }
      stack.push(open);
      from = i + 1;
    } else if (c === '}') {
      const s = stack.pop();
      if (!s) {
        from = i + 1;
        continue;
      }
      if (s.block) s.block.end = line;
      parens = s.parens;
      const next = /^\s*(\S)/.exec(text.slice(i + 1, i + 200))?.[1] ?? '';
      if (parens > (stack.at(-1)?.parens ?? 0) || /[,{>|&=[\].]/.test(next)) {
        // braces inside a head (an initialiser, a type written in place): the head goes on
        from = s.headFrom;
        if (s.block && s.kind === 'method' && next !== ',') o.methods.splice(o.methods.indexOf(s.block), 1);
        else if (s.block && s.kind === 'method' && /\)\s*(?:noexcept\s*)?:(?!:)[^:]*$/.test(s.block.signature)) o.methods.splice(o.methods.indexOf(s.block), 1);
        else if (next === ',' && s.kind === 'type' && !s.block) from = i + 2;
      } else from = i + 1;
    }
  }
  for (const s of stack) if (s.block) s.block.end = line;

  // the fields: lines straight in a class, constants at the top of the file
  const taken = new Set<number>();
  for (const b of o.methods) for (let l = b.start; l <= Math.max(b.head, b.proto ? b.end : b.head); l++) taken.add(l);
  for (let l = 1; l <= o.code.length; l++) {
    if (taken.has(l)) continue;
    const at = inner[l];
    const t = o.code[l - 1]!.trim();
    if (at?.kind === 'type') addField(o, t, l, at.block?.name || undefined, at.enumeration ? 'enum' : 'class');
    else if (!at) addField(o, t || (/^\s*#\s*define\s+\w+(?!\()\s/.test(o.lines[l - 1]!) ? o.lines[l - 1]!.trim() : ''), l, undefined, 'file');
  }
}

function addField(o: Outline, t: string, line: number, owner: string | undefined, where: 'class' | 'enum' | 'file'): void {
  if (!t || /^[@}]/.test(t)) return;
  let name: string | undefined;
  const typed = /^(?:[\w$<>,.:?*&[\]]+\s+)+[*&]*([A-Za-z_$][\w$]*)\s*(?:\[[^\]]*\]\s*)*(?:=(?!=).*|;|\{[^}]*\}\s*;)$/.exec(t);
  const colon = /^(?:(?:public|private|protected|internal|readonly|static|declare|val|var|let|const|final|override|lateinit|pub|open)\s+)*([A-Za-z_$][\w$]*)\s*[?!]?\s*:(?!:)\s*\S/.exec(t);
  if (where === 'enum') name = /^([A-Za-z_]\w*)\s*(?:\(.*\))?\s*(?:=[^,]*)?[,;]?$/.exec(t)?.[1] ?? typed?.[1];
  else if (where === 'class') name = colon?.[1] ?? typed?.[1] ?? /^(?:(?:public|private|protected|static|readonly|#)\s*)*([A-Za-z_$][\w$]*)\s*=(?!=)/.exec(t)?.[1];
  else name = /^#\s*define\s+(\w+)\s/.exec(t)?.[1] ?? /^(?:export\s+)?(?:(?:static|final|public|inline|extern|unsigned)\s+)*(?:const|let|var|val|static|constexpr|final|extern)\s+(?:[\w<>:,*&]+\s+)*[*&]*([A-Za-z_$][\w$]*)\s*(?:\[[^\]]*\]\s*)?(?::[^=]+)?=(?!=)/.exec(t)?.[1] ?? /^([A-Z][A-Z0-9_]{2,})\s*=(?!=)/.exec(t)?.[1];
  if (!name || CONTROL.has(name) || /^(?:return|import|using|typedef|friend|export|package|public|private|protected|default|case|goto|break)$/.test(/^\w+/.exec(t)?.[0] ?? '') && !/^(?:export|public|private|protected)\s+\w/.test(t)) return;
  if (/^(?:public|private|protected|signals|default)$/.test(name) || TYPE_WORD.test(/^\w+/.exec(t)?.[0] ?? '')) return;
  o.fields.push({ name, ...(owner ? { owner } : {}), line, text: o.lines[line - 1]!.trim() });
}

function byIndent(o: Outline): void {
  const width = (l: string) => /^[ \t]*/.exec(l)![0].replace(/\t/g, '        ').length;
  const open: Array<{ indent: number; block: Block }> = [];
  const n = o.code.length;
  for (let l = 1; l <= n; l++) {
    const t = o.code[l - 1]!;
    if (!t.trim()) continue;
    const w = width(t);
    while (open.length && w <= open.at(-1)!.indent) open.pop();
    const type = /^\s*(?:class|module|struct|interface|trait)\s+([A-Za-z_]\w*)/.exec(t);
    const def = /^\s*(?:(?:public|private|protected|static|async|pub|export)\s+)*(?:def|function|func|fun|fn|sub|proc)\s+(?:self\.)?([A-Za-z_]\w*[!?]?)/.exec(t);
    const parent = open.at(-1)?.block;
    if (type || def) {
      let head = l;
      for (let p = 0; head <= n; head++) {
        for (const c of o.code[head - 1]!) p += c === '(' || c === '[' ? 1 : c === ')' || c === ']' ? -1 : 0;
        if (p <= 0) break;
      }
      head = Math.min(head, n);
      let end = head;
      for (let k = head + 1; k <= n; k++) {
        const x = o.code[k - 1]!;
        if (!x.trim()) {
          // the text at the head of a method that has nothing after it
          if (o.lines[k - 1]!.trim() && width(o.lines[k - 1]!) > w) end = k;
          continue;
        }
        if (width(x) > w) end = k;
        else {
          if (/^\s*end\b/.test(x)) end = k;
          break;
        }
      }
      const owner = [...open].reverse().find((x) => x.block.kind === 'type')?.block.name;
      let start = l;
      while (start > 1 && /^\s*@/.test(o.code[start - 2]!) && width(o.code[start - 2]!) === w) start--;
      const block: Block = { kind: type ? 'type' : 'method', name: (type ?? def)![1]!, ...(owner ? { owner } : {}), start, head, end, signature: oneLine(o.code.slice(l - 1, head).join(' ')).replace(/:$/, '') };
      (type ? o.types : o.methods).push(block);
      open.push({ indent: w, block });
      l = head;
    } else if (!parent) addField(o, t.trim(), l, undefined, 'file');
    else if (parent.kind === 'type') addField(o, t.trim(), l, parent.name, 'class');
  }
}

/** A class without the bodies of its methods: its head, its fields and the heads of its methods, each with its line. */
export function skeleton(o: Outline, t: Block, max = 120): string {
  const own = o.methods.filter((m) => m.start >= t.start && m.end <= t.end);
  const inside = (l: number) => own.find((m) => l > m.head && l <= m.end && !m.proto);
  const out: string[] = [];
  let left = 0;
  for (let l = t.start; l <= t.end; l++) {
    if (inside(l) || !o.code[l - 1]?.trim() || /^\s*[})]+[;,]?\s*$/.test(o.code[l - 1]!)) continue;
    if (out.length >= max) left++;
    else out.push(` ${String(l).padStart(5)}  ${o.lines[l - 1]}`);
  }
  if (left) out.push(`  (${left} more lines of the class are not shown)`);
  return out.join('\n');
}
