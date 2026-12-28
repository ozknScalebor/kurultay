import { stillNeeded } from './still-needed.js';

/** A finding of a review, as the reviewer gives it (review_comment). */
export interface ReviewComment {
  path: string;
  line: number;
  severity: 'blocker' | 'major' | 'minor' | 'nit';
  comment: string;
  /** what takes the place of that one line, when it is short and certain */
  suggestion?: string;
}

/** a line that is only a note: nothing goes further in after it */
const NOTE = /^(#|\/\/|\/\*|\*(\s|\/|$)|--|<!--)/;
/** "key: value" or an item of a list (YAML): the next line goes on with it only after the start of a list, a map or a text of several lines, or an operator */
const VALUE = /^(- .*[^:]$|(- )?["']?[\w.-]+["']?:\s+\S)/;
const GOES_ON = /([{[(,\\=]|&&|\s[-+*/%?&]|[|>][-+\d]*)$/;
/** a line that ends with a tag that holds nothing further: of a template, closed, or of the kind that is never closed */
const CLOSED = /[/%?]>$|<\/[^<>]*>$|<(img|br|hr|input|meta|link|source)\b[^<>]*>$/i;
/** a line that the next one goes on, one step further in (a note at its end does not count; `//` is a division, too) */
const opens = (line: string): boolean => {
  // (nor does the name YAML gives a value: "web: &web")
  const l = line.replace(/\s+#(\s.*)?$/, '').replace(/^((?:- )?["']?[\w.-]+["']?:)\s+&[\w.-]+$/, '$1').trimEnd();
  return !NOTE.test(line) && (!VALUE.test(l) || GOES_ON.test(l)) && !CLOSED.test(l) && /[:{([,\\=+\-*/%&|?<>](\s+(\/\/|\/\*).*)?$/.test(l);
};
/** lines that stand at the very left whatever is around them: of the preprocessor, of a template, of make */
const LEFT = /^(#(if|ifdef|ifndef|elif|else|endif)\b|\{\{|\{%|<%(?!=)|(else\s+)?(ifdef|ifndef|ifeq|ifneq)\s|(else|endif)(\s*#.*)?$)/;
/** a text that begins in a line and ends with a word that stands alone in one below, as it is (cat <<EOF) */
const HEREDOC = /<<[-~]?\s*(['"]?)([A-Za-z_]\w*)\1/;

/**
 * A suggestion with the indentation of the line it takes the place of, where the model gave it another one: the fix begins
 * at the very left, or stands further in or out than the line. All of its lines are moved by the difference – or only the
 * first one, when the others stand right already. One whose first line has the line's indentation stays as it is, and so
 * does one that changes nothing but the indentation: moving the line is the fix then. `path`: the file (in YAML a heredoc
 * is a text of the file like any other). Undefined: it is not certain how far its lines go in – they do not stand further
 * in or out together, or they have steps of tabs where the line has spaces.
 */
export function indented(fix: string, line: string, path = ''): string | undefined {
  const by = /^[ \t]*/.exec(line)![0];
  const lines = fix.split('\n');
  const first = lines.findIndex((l) => l.trim());
  const own = /^[ \t]*/.exec(lines[first] ?? '')![0];
  // (spaces at the end of the line are no indentation: a fix at the very left that only takes them out gets the line's)
  if (first < 0 || own === by || fix.trim() === line.slice(by.length).replace(own ? /\s+$/ : /\r$/, '')) return fix;
  // the text of a heredoc and its end word stay where they are
  const text = new Set<number>();
  lines.forEach((l, i) => {
    const word = text.has(i) || /\.ya?ml$/i.test(path) ? undefined : HEREDOC.exec(l)?.[2];
    const end = word ? lines.findIndex((x, k) => k > i && x.trimEnd() === word) : -1;
    for (let k = i + 1; k <= end; k++) text.add(k);
  });
  const head = lines[first]!.trim();
  // (what belongs to an item of a YAML list stands two further in than its "-")
  const under = head.startsWith('- ') ? `${by}  ` : by;
  const rest = lines.filter((l, i) => i > first && l.trim() && !text.has(i));
  if (!own && LEFT.test(head) && rest.length && rest.every((l) => l.startsWith(by) || LEFT.test(l.trimEnd()))) return fix;
  const further = (l: string, than: string) => l.startsWith(than) && /^\s/.test(l.slice(than.length));
  // a head of several lines (Python): what it holds cannot stand at its own level
  const beside = (l: string, above: string) => !further(l, by) && !/^\s*-/.test(l) && !NOTE.test(above.trim()) && /:\s*(#.*)?$/.test(above);
  // the fix stands further in or out as a whole
  const along = rest.every((l) => l.startsWith(own) || LEFT.test(l.trimEnd()));
  const have = (!own || !along) && rest.length > 0
    && rest.every((l) => l.startsWith(under) || l.startsWith(`${by}- `))
    // (a list may stand at the level of its key)
    && (further(rest[0]!, under) || !opens(head) || (head.endsWith(':') && rest[0]!.startsWith(`${under}- `)))
    && !rest.some((l, i) => i > 0 && beside(l, rest[i - 1]!));
  // (tabs for spaces, or the other way round: how wide a step of the one is in the other is not known)
  const steps = !own.startsWith(by) && !by.startsWith(own) && rest.some((l) => further(l, own));
  if (!have && (!along || steps)) return undefined;
  return lines.map((l, i) => (l.trim() && !text.has(i) && (!have || i === first) && l.startsWith(own) ? by + l.slice(own.length) : l)).join('\n');
}

/** how many of the file's lines a fix may be meant for, from its own line down: as many as it has – one that ends with its own line only adds lines before it */
export function reach(fix: string, line: string): number {
  const lines = fix.replace(/\r\n/g, '\n').trimEnd().split('\n');
  return lines.at(-1)!.trim() === line.trim() ? 1 : lines.length;
}

/** a line of more than one word */
const wordy = (l: string): boolean => /[\p{L}\p{N}][^\p{L}\p{N}]+[\p{L}\p{N}]/u.test(l);
/** what a line gives a value to (`const max = …`, `b, err := …`); none when it does not */
function target(line: string): string | undefined {
  const l = line.trim().slice(0, 300);
  const at = /:=|(?<![=!<>+\-*/%&|^~])=(?![=>~])/.exec(l)?.index ?? 0;
  const left = l.slice(0, at);
  // (a call, a text, a tag: not the name of something; `if err := f(); …`: a name of that block only)
  if (!at || /["'`({]|^<|\bif\b/.test(left)) return undefined;
  // (its type goes: `max: number =` – not the one of `std::string a =`, nor the value of a key: `run: CI=true npm ci`)
  const name = left.replace(/(?<!:):(?!:).*$/, '');
  if (name !== left && !/\s$/.test(left)) return undefined;
  return /(?<![\w$.[\]>-])[\w$][\w$.[\]>-]*(\s*,\s*[\w$.[\]]+)*$/.exec(name.trimEnd())?.[0].replace(/\s+/g, '');
}
/** the two lines give the same thing a value, and it is another one than the line the fix is for does */
const sameTarget = (a: string, b: string, own: string): boolean => {
  const t = target(a);
  return !!t && t === target(b) && t !== target(own);
};

/** the lines of a fix after its first one, as they are compared */
const further = (fix: string): string[] => fix.replace(/\r\n/g, '\n').trimEnd().split('\n').map((l) => l.trim()).slice(1);

/** a fix of several lines does the work of a line below its own, too: it has that line, or one that is much the same */
export function redoes(fix: string, line: string): boolean {
  const l = line.trim();
  const words = (x: string) => new Set(x.match(/[\p{L}\p{N}_$]+/gu) ?? []);
  const own = fix.trimStart().split('\n')[0]!;
  const w = words(l);
  return further(fix).some((x) => {
    if ((x === l && wordy(l)) || sameTarget(x, l, own)) return true;
    const v = words(x);
    const both = [...v].filter((k) => w.has(k)).length;
    return both >= 3 && both / (v.size + w.size - both) >= 0.6;
  });
}

/** files whose notes begin with # (in them // is a division, or a part of an address) */
const HASH = /\.(pyi?|rb|sh|bash|ya?ml|toml|r|pl|ps1|cmake|mk)$|(^|\/)(Dockerfile|Makefile|CMakeLists\.txt)$/i;
const PYTHON = /\.pyi?$/i;
/** files of sentences: there are no brackets and no notes to keep */
const PROSE = /\.(md|markdown|mdx|rst|adoc|txt)$/i;
/** the pieces of a code: a text (1), a note (2), any other sign */
const QUOTED = /"""[^]*?"""|'''[^]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\\n])*`/.source;
const PIECES = new RegExp(`(${QUOTED})|((?<![:\\\\])\\/\\/.*|(?<!\\S)#(?!\\w).*|\\/\\*[^]*?\\*\\/|<!--[^]*?-->)|[^]`, 'g');
const PIECES_HASH = new RegExp(`(${QUOTED})|((?<!\\S)#.*|\\\\\n)|[^]`, 'g');

/** a code without its notes: its lines – what stands in brackets is one line, but a block in { } –, and the brackets it leaves open or closes without having opened them */
function read(code: string, path: string): { lines: string[]; left: string } {
  const python = PYTHON.test(path);
  const open: string[] = [];
  let all = '';
  for (const [piece, , note] of code.replace(/\r/g, '').matchAll(HASH.test(path) ? PIECES_HASH : PIECES)) {
    if (note !== undefined) continue;
    const closes = ')]}'.indexOf(piece);
    if ('([{'.includes(piece)) open.push(piece);
    else if (closes >= 0 && open.at(-1) === '([{'[closes]) open.pop();
    else if (closes >= 0) open.push(piece);
    const inside = open.at(-1);
    all += inside === '(' || inside === '[' || (python && inside === '{') || piece.length > 1 ? piece.replace(/\n/g, ' ') : piece;
  }
  return { lines: all.split('\n').map((l) => l.trimEnd()).filter(Boolean), left: open.join('') };
}

/** a way out that stands in many places: two of them do not make two fixes one */
const LEAVES = /^(return|throw|raise)\s+[\w.]+;?$/;

/** a fix of several lines does the work of a finding below its own line: of the line that one stands on, or of its fix */
export const covers = (fix: string, below: { text: string; suggestion?: string }): boolean =>
  redoes(fix, below.text) || (below.suggestion ?? '').split('\n').some((l) => !LEAVES.test(l.trim()) && redoes(fix, l));

/** words that say nothing of what a line does: numbers, the types of a value, and what every code has */
const COMMON = /^(\d+|self|this|cls|super|const|let|var|val|await|async|new|if|for|while|in|of|is|as|and|or|not|None|null|nil|true|false|True|False|undefined|static|public|private|protected|final|export|import|from|require|include|return|def|func|function|fn|void|int|long|short|char|float|double|bool|boolean|unsigned|signed|auto|string|String|number|any)$/;
/** the line leaves the place it stands in */
const OUT = /^(return|throw|raise|break|continue|yield|exit|abort|panic|die|sys\.exit|process\.exit)\b(?!\s*=)/;
/** what stands under it is not always done */
const MAYBE = /^\W*(if|elif|else if|elsif|unless|for|foreach|while|until|case|when|catch|except|rescue)\b/;
/** what is only asked: of a condition all of its line when it is the head of a block, else what stands in its brackets; all of an assert */
const ASKS = /^\W*(if|elif|else if|elsif|unless|while|until)\b(.*[:{]$|\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))|^\W*((static_|console\.)?assert\b).*/;
/** … or, with this beside it, one of the two is */
const OTHERWISE = /^\W*(else(?!\s+if)|default|finally|ensure)\b/;
/** a head whose words may all change: it holds the same lines as before */
const HOLDS = /^\W*(for|foreach|while|switch|match|else|try|do|with|catch|except|rescue|finally)\b/;
/** the name of a method where it is declared: what it takes and gives back may change */
const METHOD = /^(?:async\s+)?def\s+([\w.?!]+)|^(?!\W*(?:if|elif|else|for|foreach|while|until|unless|switch|match|catch|except|with|return)\b)[^=("'`]*?([\w$]+)\s*\([^"'`]*\)[^"'`(]*\{/;
/** what a head is, or the method it declares */
const head = (t: string): string | undefined => HOLDS.exec(t)?.[1] ?? METHOD.exec(t.trim().slice(0, 300))?.slice(1).join('');
/** a head of Python */
const HEAD = /^(async\s+)?(if|elif|else|for|while|with|try|except|finally|def|class|match|case)\b/;
/** … that goes on with the block above it */
const GOES_WITH = /^(elif|else|except|finally)\b/;
/** "key: value", with or without a value */
const KEY = /^(?:- )?(["']?[\w.$@/-]+["']?)\s*(?::|=>)(?:\s+(.*))?$/;
/** a line that brings something of another file in */
const BRINGS = /^\W*(import|from|using|use|include|require|require_relative)\b(\s+(type|static)\b)?(?!\s*[(=?])/;
/** … and what it brings: not where from, nor how its file ends */
const brought = (l: string): string => l.slice(0, 1000).replace(/\bfrom\s+\S+/, '').replace(BRINGS, '').replace(/\.\w+(?=["'>]\W*$)/, '').replace(/[\w$-]+(?:\.|\/|::)(?=[\w$*{])/g, '');
const step = (l: string): number => /^[ \t]*/.exec(l)![0].length;
/** the words of a text that say something */
const words = (t: string): Set<string> => new Set((t.match(/[\p{L}\p{N}_$]+/gu) ?? []).filter((w) => !COMMON.test(w)));
/** how many of the words of a text that say something are among these, of 1 */
const share = (t: string, has: Set<string>): number => {
  const w = [...words(t)];
  return w.length ? w.filter((x) => has.has(x)).length / w.length : 0;
};

/** the lines of a fix can be read as Python in place of their line: one goes further in only under a head, and a head holds something – the last one what its line held */
function stands(lines: string[], line: string): boolean {
  // (tabs beside spaces: Python takes no such block)
  if (lines.some((l) => l.startsWith('\t')) && lines.some((l) => l.startsWith(' '))) return false;
  // (what goes on with the block above its line does so in the fix, too)
  if (GOES_WITH.test(line) && !GOES_WITH.test(lines[0]!.trim())) return false;
  const levels = [step(lines[0]!)];
  for (const [i, l] of lines.slice(1).entries()) {
    const at = step(l);
    const held = lines[i]!.endsWith(':');
    if (at > levels.at(-1)! !== held) return false;
    if (held) levels.push(at);
    while (at < (levels.at(-1) ?? 0)) levels.pop();
    // (further out than its first line: a level of the file around it)
    if (!levels.length) levels.push(at);
    if (at !== levels.at(-1)) return false;
  }
  const last = lines.at(-1)!;
  // (what is tried has its except below it – in the file, when the line is that try)
  if (line !== 'try:' && lines.some((l, i) => l.trim() === 'try:' && !lines.slice(i + 1).some((x) => step(x) === step(l) && /^\s*(except|finally)\b/.test(x)))) return false;
  // (what stands under the line stands under the fix's last line at its level: a head further in holds nothing)
  if (line.endsWith(':')) return lines.filter((l) => step(l) <= levels[0]!).at(-1)!.endsWith(':') && (!last.endsWith(':') || step(last) <= levels[0]!);
  // (a head that lacked its colon has one now)
  return !last.endsWith(':') || HEAD.test(line);
}

/**
 * Whether what a line does is still in the fix that takes its place – or the fix only adds lines, and the line would be
 * gone: a way out (return, throw) is one that is always taken, what a line gives a value to always has one, something of
 * what an import brings is still brought, and otherwise more than half of the words that say something are there. (A line
 * much like its own, beside it – the next entry of a list, the same call for something else – looks like a change of it.)
 * Where such lines belong – before their line, after it, around it – is not known, so they are not put anywhere.
 */
function keeps(fix: string[], line: string): boolean {
  const l = line.trim();
  if (!/[\p{L}\p{N}_$]/u.test(l) || l === 'pass' || fix.some((x) => x.trim() === l)) return true;
  // (the lines it stands under, one step out after the other)
  const sure = (i: number): boolean => {
    let at = step(fix[i]!);
    return !fix.slice(0, i).reverse().some((x) => step(x) < at && ((at = step(x)), MAYBE.test(x)));
  };
  const always = (is: (x: string) => boolean): boolean => fix.some((x, i) => is(x) && (sure(i) || fix.some((y) => OTHERWISE.test(y))));
  if (OUT.test(l)) return always((x) => OUT.test(x.trim()));
  // (what is only asked is not done – unless the line asks itself)
  const has = words(fix.map((x) => (MAYBE.test(l) || ASKS.test(l) ? x : x.replace(ASKS, ''))).join('\n'));
  // (`a += b` gives a value, too)
  const plain = (t: string) => t.trim().replace(/\s*(\*\*|\/\/|<<|>>>?|\?\?|&&|\|\||[-+*/%&|^~])=(?![=>~])/, ' =');
  const name = target(plain(l));
  if (name) return always((x) => target(plain(x)) === name || x.includes(` as ${name}`)) || share(plain(l).replace(/^.*?(:=|(?<![=!<>])=(?![=>~]))/, ''), has) > 0.5;
  const key = KEY.exec(l);
  // (a list may have the same key in its next item: the value is there, too – its version may be another one)
  if (key && !MAYBE.test(l)) return (!l.startsWith('- ') && fix.some((x) => KEY.exec(x.trim())?.[1] === key[1])) || share((key[2] ?? '').replace(/@\S+/, ''), has) > 0.5;
  const brings = BRINGS.test(l) ? [...words(brought(l))] : [];
  if (brings.length) return brings.some((x) => has.has(x));
  return (!!head(l) && fix.some((x) => head(x) === head(l))) || share(l, has) > 0.5;
}

/** the fix is its line as it is – at the very left its indentation is lost, not taken away: applied, it changes nothing, or breaks the file */
export function sameLine(fix: string, text: string): boolean {
  const own = /^[ \t]*/.exec(fix)![0];
  const plain = (t: string) => t.replace(/^[ \t]+/, '').replace(/[\r\n]+$/, '');
  return !!fix.trim() && (!own || own === /^[ \t]*/.exec(text)![0]) && plain(fix) === plain(text);
}

/**
 * A suggestion as it goes into the file in place of its line, or why it cannot, for the reviewer: it would break the file,
 * or take away what the line does, or what a line below it needs. `file`: the text of the file with that line in it.
 */
export function fitted(fix: string, at: { line: number; text: string }, path: string, file?: string): { fix: string } | { without: string } {
  const far = step(at.text);
  const begins = `begins with ${far ? `${far} ${at.text.startsWith('\t') ? 'tab' : 'space'}${far === 1 ? '' : 's'}` : 'no space'}`;
  const text = at.text.trim().slice(0, 200);
  const again = 'give the same comment once more, with';
  const gone = { without: `it takes the place of line ${at.line}, and too little of that line is in it: ${text} – if that line is to stay, ${again} it in the suggestion, too, changed or as it is` };
  if (sameLine(fix, at.text)) return { without: `it is line ${at.line} as it is already: ${text} – ${again} that line as it should be in the suggestion, or with none` };
  const put = indented(fix, at.text, path);
  if (put === undefined) return { without: `line ${at.line} ${begins}, and it is not clear how far in its lines belong there – ${again} the suggestion as it is to stand in the file` };
  // (a sentence written anew: half of its words are enough)
  if (fix && PROSE.test(path) && !HASH.test(path)) return !words(at.text).size || share(at.text, words(put)) >= 0.5 ? { fix: put } : gone;
  const its = read(at.text, path);
  const line = its.lines[0]?.trim();
  // (a line that is empty or only a note: nothing is lost with it)
  if (!fix || !line || (NOTE.test(text) && !/^(#\w|--\S)/.test(text))) return { fix: put };
  const { lines, left } = read(put, path);
  if (left !== its.left) return { without: `it does not open and close the same brackets as line ${at.line}, and the lines around it stay as they are: ${text} – ${again} all of that line in the suggestion, changed or as it is` };
  if (!lines.length || !keeps(lines, line)) return gone;
  // (a line within brackets, of a list or of a text stands as far in as it likes)
  if (PYTHON.test(path) && !left && !/^["']|,$/.test(line) && !stands(lines, line)) return { without: `it is no Python in place of line ${at.line}, which ${begins}: a line stands further in only under one that ends with a colon, and that one holds something – ${again} the suggestion as it is to stand in the file` };
  // (a file that was changed since says nothing of it)
  const need = file?.split('\n')[at.line - 1]?.trim() === at.text.trim() ? stillNeeded(put, at.line, file!, path) : undefined;
  return need ? { without: `with it ${need.name} ${need.empty ? 'may be empty' : 'is gone'}, and line ${need.line}, which stays in the file, needs it: ${need.text.slice(0, 200)} – ${again} a suggestion that line ${need.line} still works with (it may have several lines), or with none` } : { fix: put };
}

interface Line { line: number; text: string }

/**
 * A fix without the lines directly above its place, when it begins with them as they are (`over`: the nearest first): they
 * only show where it belongs, and applied with them the file would have them twice.
 */
function placed(fix: string, own: string, over: Line[]): string {
  const lines = fix.split('\n');
  const at = lines.flatMap((l, i) => (l.trim() ? [i] : []));
  // (its own line comes first: what is above may well be the same)
  let n = lines[at[0]!]?.trim() === own ? 0 : Math.min(at.length - 1, over.length);
  while (n > 0 && !over.slice(0, n).every((o, i) => o.text.trim() === lines[at[n - 1 - i]!]!.trim())) n--;
  if (!n) return fix;
  // (they say how far in the rest stands)
  const rest = (indented(fix, over[n - 1]!.text) ?? fix).split('\n').slice(at[n]).join('\n');
  // (only a bracket in front of its own line as it is: the file lacks one there)
  return rest.trim() === own && !/\p{L}/u.test(lines[at[0]!]!) ? fix : rest;
}

/** a line that says nothing of the block it stands in: a bracket, or its end */
const END = /^[^\p{L}]*$|^(end|fi|done|esac)\b|^<\//u;
/** how much of a line another one has, of 1, that is not mostly something else (one word says too little, but as it is) */
const kept = (l: string, x: string): number => (l === x ? 1 : words(l).size > 1 && share(x, words(l)) > 0.5 ? share(l, words(x)) : 0);
/** what a line gives a value to, or its key */
const name = (l: string): string | undefined => target(l) ?? /^["']?[\w.-]+["']?:(?=\s)/.exec(l)?.[0];
/** … that is new with it, and cannot be there twice: `const q = …`, `String q = …`, `q := …`, `key: …` */
const DECLARES = /^[\w$<>[\],.*&]+\s+[\w$*]|:=|^["']?[\w.-]+["']?:\s/;

/**
 * The line above its place that a fix has once more in front of its own line: it was written for the whole block, and the
 * block would be there twice. The line is there as it is, or it declares the same name, or it is a changed head (of a loop,
 * a method) with what it holds; any other line much like it is one more of its kind (a route, an argument, a check). When
 * the file has a line between them that the fix has not, it is another block; one that ends with a way out is over.
 */
function twice(fix: string, own: string, over: Line[]): number | undefined {
  const lines = fix.split('\n').filter((l) => l.trim());
  const like = lines.map((l) => (l.trim() === own ? 2 : target(l) && target(l) === target(own) ? 1 : share(own, words(l))));
  const most = Math.max(...like);
  const at = most > 0.5 ? like.indexOf(most) : -1;
  const front = lines.slice(0, at).map((l) => ({ in: step(l), is: l.trim() }));
  const level = Math.min(...front.map((x) => x.in));
  let near: number | undefined;
  for (const { line, text } of over) {
    const l = text.trim();
    if (END.test(l) || NOTE.test(l)) continue;
    const named = (x: string) => !!name(l) && name(l) === name(x);
    const its = front.filter((x) => kept(l, x.is) > 0.5 || named(x.is));
    if (!its.length || /\b(return|throw|raise|goto|break|continue)\b/.test(l)) return undefined;
    if (its.some((x) => x.is === l)) near ??= line;
    const top = its.filter((x) => x.in === level);
    const holds = !!head(l) && (near !== undefined || step(lines.at(at)!) > level);
    if (top.some((x) => x.is === l || (DECLARES.test(l) && named(x.is)) || (holds && head(l) === head(x.is) && kept(l, x.is) > 0.67))) return near ?? line;
    // (what is like it under another head is no block written twice)
    if (top.length) near = undefined;
  }
  // (all that is known of what is above it: a merge request shows three lines)
  return near;
}

/**
 * The fix a comment can be applied with, for the line it stands on – or why it has none: a suggestion takes the place
 * of one line. `at`: the line; `below`: the text of the line so many further down (none: not known); `file`: the text of
 * the file with that line in it.
 */
export function fixFor(c: ReviewComment, at: { line: number; text: string }, below: (n: number) => string | undefined, file?: string): { suggestion?: string; without?: string } {
  if (!c.suggestion) return {};
  if (at.line !== c.line) return { without: 'it is for another line' };
  const over: Line[] = [];
  for (let n = 1, text = below(-1); text !== undefined && n <= 60; text = below(-++n)) if (text.trim()) over.push({ line: at.line - n, text });
  const text = at.text.trim();
  const fix = placed(c.suggestion.replace(/\r\n/g, '\n'), text, over);
  const own = fix.trimStart().split('\n')[0]!;
  const all = further(fix);
  // one that ends with its own line, changed, only adds lines before it, too: what follows in the file follows it as before
  const mine = target(at.text);
  const before = !!mine && mine === target(all.at(-1) ?? '') && mine !== target(own) && mine !== target(below(1) ?? '');
  const rest = !before && reach(fix, at.text) > 1 ? all : [];
  const under = rest.map((_, i) => below(i + 1)?.trim());
  const inIt = (line: number) => ({ without: `it has line ${line} in it, which stays in the file` });
  // nothing but the lines below, as they are: they only show where it belongs, too – unless the fix moves them: all with its line, or under it
  if (rest.some(Boolean) && rest.every((l, i) => l === under[i])) return own.trim() === text || opens(own.trim()) !== opens(text) ? inIt(at.line + 1) : fixFor({ ...c, suggestion: fix.split('\n').find((l) => l.trim())! }, at, below, file);
  // (the next line anywhere in it, one further down only in its place: the same check may well follow there)
  const i = rest.findIndex((l, n) => !!under[n] && ((wordy(under[n]) && ((l === under[n] && !LEAVES.test(l)) || (n === 0 && rest.includes(under[n])))) || sameTarget(l, under[n], own)));
  if (i >= 0) return inIt(at.line + 1 + i);
  const up = twice(indented(fix, at.text, c.path) ?? fix, text, over);
  if (up) return inIt(up);
  const put = fitted(fix, at, c.path, file);
  return 'fix' in put ? { suggestion: put.fix } : put;
}
