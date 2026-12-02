/**
 * Whether a change touches only comments (or spacing): such a change is not a fix, and no merge
 * request is opened for it. Only languages whose comments are known are judged; anything else
 * counts as a real change. Strings are kept as they are, so text in them is never taken for a
 * comment.
 */

type Syntax = { line: string[]; block?: [string, string]; quotes: string[]; hashAfterSpace?: boolean };

const C_LIKE: Syntax = { line: ['//'], block: ['/*', '*/'], quotes: ['"', "'", '`'] };
const HASH: Syntax = { line: ['#'], quotes: ['"', "'"] };
const SYNTAX: Array<[RegExp, Syntax]> = [
  [/\.(c|h|cc|cpp|cxx|c\+\+|hpp|hh|hxx|ipp|inl|java|kt|kts|scala|groovy|gradle|cs|go|swift|dart|js|mjs|cjs|jsx|ts|mts|cts|tsx|proto|qml)$/i, C_LIKE],
  [/\.(css|scss|less)$/i, { line: [], block: ['/*', '*/'], quotes: ['"', "'"] }],
  [/\.(py|pyi|rb|r|toml|ya?ml|cmake|mk|ps1)$|(^|\/)(CMakeLists\.txt|Makefile|makefile|GNUmakefile|Dockerfile)$/i, HASH],
  [/\.(sh|bash|zsh)$/i, { ...HASH, hashAfterSpace: true }],
  [/\.(sql|lua)$/i, { line: ['--'], block: ['/*', '*/'], quotes: ['"', "'"] }],
  [/\.(xml|html?|xhtml|svg|ui|xaml|vue)$/i, { line: [], block: ['<!--', '-->'], quotes: [] }],
];

/** the code of a file with its comments taken out and its spacing made uniform; undefined for an unknown language */
export function codeOf(path: string, text: string): string | undefined {
  const syntax = SYNTAX.find(([re]) => re.test(path))?.[1];
  if (!syntax) return undefined;
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (syntax.quotes.includes(ch)) {
      // a string, kept whole; an unclosed one ends at the line end (a char like 'a in Rust, an apostrophe)
      let j = i + 1;
      while (j < text.length && text[j] !== ch && !(text[j] === '\n' && ch !== '`')) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (syntax.block && text.startsWith(syntax.block[0], i)) {
      const end = text.indexOf(syntax.block[1], i + syntax.block[0].length);
      i = end < 0 ? text.length : end + syntax.block[1].length;
      out += ' ';
      continue;
    }
    const line = syntax.line.find((l) => text.startsWith(l, i));
    if (line && (!syntax.hashAfterSpace || i === 0 || /\s/.test(text[i - 1]))) {
      const end = text.indexOf('\n', i);
      i = end < 0 ? text.length : end;
      continue;
    }
    out += ch;
    i++;
  }
  return out
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

/** true when `after` differs from `before` only in comments or spacing (both must exist) */
export function onlyComments(path: string, before: string | undefined, after: string | undefined): boolean {
  if (before === undefined || after === undefined || before === after) return before === after && before !== undefined;
  const a = codeOf(path, before);
  return a !== undefined && a === codeOf(path, after);
}
