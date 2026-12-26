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
/** "key: value" (YAML): the next line goes on with it only after the start of a list, a map or a text of several lines, or an operator */
const VALUE = /^["']?[\w.-]+["']?:\s+\S/;
const GOES_ON = /([{[(,\\=]|&&|\s[-+*/%?&]|[|>][-+\d]*)$/;
/** a line that the next one goes on, one step further in (a note at its end does not count; `//` is a division, too) */
const opens = (line: string): boolean => !NOTE.test(line) && (!VALUE.test(line) || GOES_ON.test(line)) && /[:{([,\\=+\-*/%&|?<>](\s+(\/\/|\/\*).*)?$/.test(line.replace(/\s+#(\s.*)?$/, '').trimEnd());
/** lines that stand at the very left whatever is around them: of the preprocessor, of a template, of make */
const LEFT = /^(#(if|ifdef|ifndef|elif|else|endif)\b|\{\{|\{%|(ifdef|ifndef|ifeq|ifneq)\s|(else|endif)$)/;
/** a text that begins in a line and ends with a word that stands alone in one below, as it is (cat <<EOF) */
const HEREDOC = /<<[-~]?\s*(['"]?)([A-Za-z_]\w*)\1/;

/**
 * A suggestion with the indentation of the line it takes the place of, where the model left it out: the fix begins at
 * the very left, the line does not. All of its lines go in by that – or only the first one, when the others have it
 * already. A fix with an indentation of its own stays as it is, and so does one that changes nothing but the
 * indentation: moving the line is the fix then.
 */
export function indented(fix: string, line: string): string {
  const by = /^[ \t]*/.exec(line)![0];
  const lines = fix.split('\n');
  const first = lines.findIndex((l) => l.trim());
  if (!by || first < 0 || /^\s/.test(lines[first]!) || fix.trim() === line.slice(by.length).replace(/\r$/, '')) return fix;
  const head = lines[first]!.trim();
  // (what belongs to an item of a YAML list stands two further in than its "-")
  const under = head.startsWith('- ') ? `${by}  ` : by;
  const rest = lines.slice(first + 1).filter((l) => l.trim());
  if (LEFT.test(head) && rest.length && rest.every((l) => l.startsWith(by) || LEFT.test(l.trimEnd()))) return fix;
  const further = (l: string, than: string) => l.startsWith(than) && /^\s/.test(l.slice(than.length));
  // a head of several lines (Python): what it holds cannot stand at its own level
  const beside = (l: string, above: string) => !further(l, by) && !/^\s*-/.test(l) && !NOTE.test(above.trim()) && /:\s*(#.*)?$/.test(above);
  const have = rest.length > 0
    && rest.every((l) => l.startsWith(under) || l.startsWith(`${by}- `))
    // (a list may stand at the level of its key)
    && (further(rest[0]!, under) || !opens(head) || (head.endsWith(':') && rest[0]!.startsWith(`${by}- `)))
    && !rest.some((l, i) => i > 0 && beside(l, rest[i - 1]!));
  let end = '';
  return lines.map((l, i) => {
    if (end) {
      if (l.trimEnd() === end) end = '';
      return l;
    }
    const word = HEREDOC.exec(l)?.[2];
    if (word && lines.slice(i + 1).some((x) => x.trimEnd() === word)) end = word;
    return l.trim() && (!have || i === first) ? by + l : l;
  }).join('\n');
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
  // (a call, a text, a tag: not the name of something)
  if (!at || /["'`({]|^</.test(l.slice(0, at))) return undefined;
  return /[\w$.[\]>-]+(\s*,\s*[\w$.[\]]+)*$/.exec(l.slice(0, at).replace(/:.*$/, '').trimEnd())?.[0].replace(/\s+/g, '');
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

/**
 * The fix a comment can be applied with, for the line it stands on – or why it has none: a suggestion takes the place
 * of one line. `at`: the line; `below`: the text of the line so many further down (none: not known).
 */
export function fixFor(c: ReviewComment, at: { line: number; text: string }, below: (n: number) => string | undefined): { suggestion?: string; without?: string } {
  if (!c.suggestion) return {};
  if (at.line !== c.line) return { without: 'it is for another line' };
  const rest = reach(c.suggestion, at.text) > 1 ? further(c.suggestion) : [];
  const own = c.suggestion.trimStart().split('\n')[0]!;
  const file = rest.map((_, i) => below(i + 1)?.trim());
  // the lines below, one after the other as they are: also those that may well stand in a file many times ("return;", "}")
  if (rest.some(Boolean) && rest.every((l, i) => l === file[i])) return { without: `it has line ${at.line + 1} in it, which stays in the file` };
  // (the next line anywhere in it, one further down only in its place: the same check may well follow there)
  const i = rest.findIndex((l, n) => !!file[n] && ((wordy(file[n]) && (l === file[n] || (n === 0 && rest.includes(file[n])))) || sameTarget(l, file[n], own)));
  return i < 0 ? { suggestion: indented(c.suggestion, at.text) } : { without: `it has line ${at.line + 1 + i} in it, which stays in the file` };
}
