/**
 * The text of a file with rules (CLAUDE.md and the like) as Claude Code takes it: without its comments, and which files
 * it names with "@" – a name in a piece of code, or in a tag, is none. Read line by line, as far as this needs Markdown.
 */

/** tags that begin a piece of HTML: it goes on to the next empty line */
const TAG = /^ {0,3}<\/?(?:address|article|aside|blockquote|body|center|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|nav|ol|optgroup|option|p|section|summary|table|tbody|td|template|tfoot|th|thead|title|tr|ul)(?=[\s/>]|$)/i;
/** … and any other one that has a line to itself, where no text goes on */
const ALONE = /^ {0,3}<(?:\/(?!(?:pre|script|style|textarea)\b)[a-z][\w-]*\s*|[a-z][\w-]*(?:\s(?:"[^"]*"|'[^']*'|[^<>"'])*)?\/?)>\s*$/i;
/** … there, too, what ends where it says so: `<?php … ?>`, `<![CDATA[ … ]]>`, `<!DOCTYPE …>` */
const TOLD = /^ {0,3}<(?:(\?)|(!\[CDATA\[)|![a-z])/i;
/** a line no text goes on behind: a title, a line across … */
const ENDS = /^ {0,3}(?:#{1,6}(?:\s|$)|([-*_])\s*(?:\1\s*){2,}$)/;
/** … or what makes a title of the text above it */
const UNDER = /^ {0,3}=+\s*$/;
/** what ends the last point of a list though no line is empty before it */
const LEAVES = /^ {0,3}(?:`{3}|~{3}|<(?:[a-z]|!--))/i;
/** … and what begins where it stands, also in the middle of a text */
const BEGINS = /^ {0,3}(?:<!--|#{1,6}\s|`{3}|~{3}|>)/;
/** `[name]: place "title"`: where a link leads to, and no text – over several lines, too. ("[IMPORTANT]: read this" is text) */
const LEADS = /^ {0,3}\[(?!\s*\])(?:\\[^]|[^[\]\\])+\]: *(?:\n[ \t]*)?(?:[^<\s]\S*|<[^\n]*?>)(?:(?: +(?:\n[ \t]*)?| *\n[ \t]*)(?:"(?:\\"?|[^"\\])*"|'[^'\n]*(?:\n[^'\n]+)*\n?'|\([^()]*\)))? *(?:\n|$)/;
/** … over so many at most */
const LEADS_LINES = 20;
const LIST = /^(\s*(?:[-*+]|\d{1,9}[.)]))(\s+)(?=\S)/;
/** what may stand behind a name that is not part of it */
const BEHIND = '.,:;!?)]*_"\'';
function bare(name: string): string {
  let end = name.length;
  while (end && BEHIND.includes(name[end - 1]!)) end--;
  return name.slice(0, end);
}

const widthOf = (blanks: string): number => [...blanks].reduce((n, c) => (c === '\t' ? n + 4 - (n % 4) : n + 1), 0);

/** the comments of a piece taken out; one that does not end stays */
function uncommented(s: string): string {
  let out = '';
  for (let at = 0; ; ) {
    const from = s.indexOf('<!--', at);
    const to = from < 0 ? -1 : s.indexOf('-->', from + 4);
    if (to < 0) return out + s.slice(at);
    out += s.slice(at, from);
    at = to + 3;
  }
}

/** pieces of code in a text (`x`, ``x``) and its comments as blanks: what begins first counts */
function withoutSpans(s: string): string {
  if (!s.includes('`')) return uncommented(s);
  const runs = [...s.matchAll(/`+/g)].map((m) => ({ at: m.index, n: m[0].length }));
  // (where the next one as long is: looked up from behind, each once)
  const next: Array<number | undefined> = [];
  const last = new Map<number, number>();
  for (let i = runs.length - 1; i >= 0; i--) {
    next[i] = last.get(runs[i]!.n);
    last.set(runs[i]!.n, i);
  }
  let out = '', at = 0;
  let from = -2, past = 0; // (the comment that comes next)
  const comment = (): void => {
    from = s.indexOf('<!--', at);
    past = from < 0 ? -1 : s.indexOf('-->', from + 4);
    if (past < 0) from = Infinity;
  };
  comment();
  for (let i = 0; i < runs.length; i++) {
    while (from < runs[i]!.at) {
      out += s.slice(at, from);
      at = past + 3;
      comment();
    }
    if (runs[i]!.at < at) continue;
    const to = s[runs[i]!.at - 1] === '\\' ? undefined : next[i];
    if (to === undefined) continue;
    const end = runs[to]!.at + runs[to]!.n;
    out += s.slice(at, runs[i]!.at) + ' '.repeat(end - runs[i]!.at);
    at = end;
    if (from < at) comment();
    i = to;
  }
  return out + uncommented(s.slice(at));
}

/**
 * Its lines without the comments, and the same lines with nothing where there is code. `listed`: those that are the text
 * of a list, or stand behind a comment – there the program takes every name, one in a piece of code or in a comment of the
 * list as well.
 */
function linesOf(whole: string): { text: string[]; plain: string[]; listed: Set<number> } {
  const lines = whole.split('\n');
  const text: string[] = [], plain: string[] = [];
  const listed = new Set<number>();
  const put = (line: string, shown: string): void => { text.push(line); plain.push(shown); };
  let fence: { mark: string; n: number; from: number; quoted: boolean } | undefined;
  /** where the text of the lists begins that a line may be in */
  const lists: number[] = [];
  let open = true; // (a piece of code by its blanks can begin here: behind an empty line)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const blanks = widthOf(/^\s*/.exec(line)![0]);
    const empty = !line.trim();
    if (fence) {
      const quoted = /^\s*>/.test(line);
      if (empty || (fence.quoted ? quoted : blanks >= fence.from)) {
        const end = /^[\s>]*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
        if (end && end[0] === fence.mark && end.length >= fence.n && (quoted || blanks < fence.from + 4)) fence = undefined;
        put(line, '');
        continue;
      }
      // (what it stood in ended, and it with that)
      fence = undefined;
    }
    if (empty) { put(line, ''); open = true; continue; }
    const item = ENDS.test(line) ? null : LIST.exec(line);
    // (behind a title no text goes on, either)
    const [over = '', above = ''] = [lines[i - 2], lines[i - 1]];
    open ||= ENDS.test(above) || (UNDER.test(above) && !!over.trim() && !ENDS.test(over) && !UNDER.test(over));
    if (open || item || BEGINS.test(line)) while (lists.length && blanks < lists[lists.length - 1]!) lists.pop();
    const base = lists[lists.length - 1] ?? 0;
    if (open && blanks >= base + 4) { put(line, ''); continue; }
    const begun: boolean = open || !!item;
    open = false;
    const late = !!lists.length && !begun && line.trimStart().startsWith('</');
    if (/^ {0,3}<!--/.test(line) && (begun || !blanks || blanks === base)) {
      let to = i;
      while (to < lines.length && !lines[to]!.includes('-->')) to++;
      if (to === lines.length) {
        for (; i < lines.length; i++) put(lines[i]!, '');
        break;
      }
      const rest = uncommented(lines.slice(i, to + 1).join('\n'));
      if (rest.trim()) for (const l of rest.split('\n')) {
        listed.add(plain.length);
        put(l, l);
      }
      i = to;
      open = true;
      continue;
    }
    if (item) lists.push(widthOf(item[1]! + (item[2]!.length > 4 ? ' ' : item[2]!)));
    // (in a list it begins behind the point, or as far in, and ends with it)
    const from = item ? lists[lists.length - 1]! : blanks >= base ? base : 0;
    const own = item ? line.slice(item[0].length) : line.slice(Math.min(from, blanks));
    // (in the middle of a text it has to begin with the line)
    const may = begun || own.startsWith('<');
    const tag = may ? /^ {0,3}<(pre|script|style|textarea)(?=[\s>]|$)/i.exec(own)?.[1] : undefined;
    const told = begun ? TOLD.exec(own) : null;
    if (tag || told || (may && TAG.test(own)) || (begun && ALONE.test(own))) {
      const end = tag ? `</${tag.toLowerCase()}` : told && (told[1] ? '?>' : told[2] ? ']]>' : '>');
      const ends = (l: string): boolean => (end ? l.toLowerCase().includes(end) : !l.trim());
      for (const first = i; i < lines.length; i++) {
        const l = lines[i]!;
        // (an end that stands in a point of a list stays in it)
        if (i > first && l.trim() && (widthOf(/^\s*/.exec(l)![0]) < from || (late && (LIST.test(l) || ENDS.test(l) || LEAVES.test(l))))) { i--; break; }
        put(l, '');
        if (ends(l)) break;
      }
      open = true;
      continue;
    }
    const begins = /^([\s>]*(?:(?:[-*+]|\d{1,9}[.)])\s+)*)(`{3,}|~{3,})([^\n]*)$/.exec(line);
    if (begins && (item || blanks < base + 4) && !(begins[2]![0] === '`' && begins[3]!.includes('`'))) {
      fence = { mark: begins[2]![0]!, n: begins[2]!.length, from, quoted: begins[1]!.includes('>') };
      put(line, '');
      open = true;
      continue;
    }
    if (begun && /^(?: {0,3}>)* {0,3}\[/.test(own)) {
      // (in the middle of a text there is none)
      const quoted = /^(?: {0,3}>)+/.test(own);
      const rest = [own, ...lines.slice(i + 1, i + LEADS_LINES).map((l) => l.slice(Math.min(from, /^ */.exec(l)![0].length)))];
      const leads = LEADS.exec((quoted ? rest.slice(0, rest.findIndex((l) => !/^ {0,3}>/.test(l)) >>> 0).map((l) => l.replace(/^(?: {0,3}>)+ ?/, '')) : rest).join('\n'))?.[0];
      if (leads) {
        const n = leads.replace(/\n$/, '').split('\n').length;
        for (const l of lines.slice(i, i + n)) put(l, '');
        i += n - 1;
        open = true;
        continue;
      }
    }
    if ((lists.length ? !/^[#>]/.test(own) : /^ {0,3}(?:>\s*)+(?:[-*+]|\d{1,9}[.)])\s/.test(line))) listed.add(plain.length);
    put(line, item && own.startsWith('<!--') ? uncommented(line) : line);
  }
  return { text, plain, listed };
}

export function ruleText(whole: string): { text: string; names: string[][] } {
  if (!whole.includes('@') && !whole.includes('<!--')) return { text: whole.trim(), names: [] };
  const { text, plain, listed } = linesOf(whole);
  const names: string[][] = [];
  const look = (piece: string[], all = false): void => {
    for (const [, named] of (all ? piece.join('\n') : withoutSpans(piece.join('\n'))).matchAll(/(?:^|[\s*_>[])@((?:[^\s\\]|\\ )+)/g)) {
      const name = named!.replace(/#.*$/s, '').replaceAll('\\ ', ' ');
      const less = name.replace(/(?:\]\(|<|\*\*|__).*$/s, '');
      // (as it stands first: a name may end so)
      const ways = [...new Set([name, less, bare(less)])].filter(Boolean);
      if (ways.length) names.push(ways);
    }
  };
  // (a piece of code goes on in the next line of the same text)
  const quoted = /^ {0,3}>/;
  let piece: string[] = [];
  for (const [i, line] of plain.entries()) {
    if (!line || listed.has(i) || ENDS.test(line) || (quoted.test(line) && !quoted.test(piece[0] ?? line))) { look(piece); piece = []; }
    if (listed.has(i)) look([line], true);
    else if (line) piece.push(line);
  }
  look(piece);
  return { text: text.join('\n').trim(), names };
}
