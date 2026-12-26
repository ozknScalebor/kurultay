/** A finding of a review, as the reviewer gives it (review_comment). */
export interface ReviewComment {
  path: string;
  line: number;
  severity: 'blocker' | 'major' | 'minor' | 'nit';
  comment: string;
  /** what takes the place of that one line, when it is short and certain */
  suggestion?: string;
}

/** what a line ends with that goes on in the next one, one step further in (a note after it does not count) */
const OPENS = /[:{([,\\=+\-*/%&|?.<>]\s*(#.*|\/\/.*|\/\*.*)?$/;

/**
 * A suggestion with the indentation of the line it takes the place of, where the model left it out: the fix begins at
 * the very left, the line does not. All of its lines go in by that – or only the first one, when the others have it
 * already. A fix with an indentation of its own stays as it is (moving the line may be the fix).
 */
export function indented(fix: string, line: string): string {
  const by = /^[ \t]*/.exec(line)![0];
  const lines = fix.split('\n');
  const first = lines.findIndex((l) => l.trim());
  if (!by || first < 0 || /^\s/.test(lines[first]!)) return fix;
  const rest = lines.slice(first + 1).filter((l) => l.trim());
  const have = rest.length > 0 && rest.every((l) => l.startsWith(by)) && (/^\s/.test(rest[0]!.slice(by.length)) || !OPENS.test(lines[first]!.trimEnd()));
  return lines.map((l, i) => (l.trim() && (!have || i === first) ? by + l : l)).join('\n');
}
