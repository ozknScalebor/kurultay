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
/** a line that the next one goes on, one step further in (a note at its end does not count; `//` is a division, too) */
const opens = (line: string): boolean => !NOTE.test(line) && /[:{([,\\=+\-*/%&|?.<>](\s+(\/\/|\/\*).*)?$/.test(line.replace(/\s+#(\s.*)?$/, '').trimEnd());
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
  const further = (l: string, than: string) => l.startsWith(than) && /^\s/.test(l.slice(than.length));
  // a head of several lines (Python): what it holds cannot stand at its own level
  const beside = (l: string, above: string) => !further(l, by) && !/^\s*-/.test(l) && !NOTE.test(above.trim()) && /:\s*(#.*)?$/.test(above);
  const have = rest.length > 0
    && rest.every((l) => l.startsWith(under) || l.startsWith(`${by}- `))
    && (further(rest[0]!, under) || !opens(head))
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

/**
 * The fix a comment can be applied with, for the line it stands on – or why it has none: a suggestion takes the place
 * of one line. `at`: the line; `below`: the text of the line so many further down (none: not known).
 */
export function fixFor(c: ReviewComment, at: { line: number; text: string }, below: (n: number) => string | undefined): { suggestion?: string; without?: string } {
  if (!c.suggestion) return {};
  if (at.line !== c.line) return { without: 'it is for another line' };
  // (a line of one word – "return;", "else:" – may well stand there twice)
  const own = new Set(c.suggestion.split('\n').slice(1).map((l) => l.trim()).filter((l) => /[\p{L}\p{N}].*[^\p{L}\p{N}].*[\p{L}\p{N}]/u.test(l)));
  for (let n = 1; n < reach(c.suggestion, at.text); n++) if (own.has(below(n)?.trim() ?? '')) return { without: `it has line ${at.line + n} in it, which stays in the file` };
  return { suggestion: indented(c.suggestion, at.text) };
}
