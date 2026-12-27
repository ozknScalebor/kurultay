/**
 * A merge request's changes as git prints them (git diff base head), read into what a review
 * needs: which lines of the new files are part of the change – only those can carry a comment on
 * the server – and for each of them the line of the old file beside it.
 */

export interface DiffLine {
  /** line number in the new file */
  line: number;
  /** line number in the old file (a context line; an added line has none) */
  old?: number;
  kind: 'add' | 'context';
  text: string;
}

export interface FileDiff {
  /** path in the new version (the old one for a deleted file) */
  path: string;
  /** path before, when the file was renamed */
  oldPath: string;
  status: 'added' | 'deleted' | 'renamed' | 'modified';
  binary: boolean;
  added: number;
  removed: number;
  /** the lines of the new file the diff shows, by line number */
  lines: Map<number, DiffLine>;
  /** the diff text of this file (header and hunks) */
  text: string;
}

const unquote = (p: string): string => {
  if (!p.startsWith('"')) return p;
  try {
    // git quotes paths with special characters as C strings with octal bytes
    const bytes: number[] = [];
    const body = p.slice(1, -1);
    for (let i = 0; i < body.length; i++) {
      if (body[i] !== '\\') {
        bytes.push(...Buffer.from(body[i]!));
        continue;
      }
      const oct = /^[0-7]{3}/.exec(body.slice(i + 1));
      if (oct) {
        bytes.push(parseInt(oct[0], 8));
        i += 3;
      } else {
        const c = body[++i]!;
        bytes.push(...Buffer.from(c === 'n' ? '\n' : c === 't' ? '\t' : c));
      }
    }
    return Buffer.from(bytes).toString('utf8');
  } catch {
    return p.slice(1, -1);
  }
};

const side = (p: string, prefix: 'a/' | 'b/'): string | undefined => {
  const u = unquote(p.trim());
  if (u === '/dev/null') return undefined;
  return u.startsWith(prefix) ? u.slice(2) : u;
};

/** Parse the output of `git diff` (unified, with rename detection) into files. */
export function parseDiff(text: string): FileDiff[] {
  const out: FileDiff[] = [];
  const blocks = text.split(/^(?=diff --git )/m).filter((b) => b.startsWith('diff --git '));
  for (const block of blocks) {
    const rows = block.split('\n');
    let oldPath: string | undefined;
    let newPath: string | undefined;
    let status: FileDiff['status'] = 'modified';
    let binary = false;
    let i = 1;
    for (; i < rows.length && !rows[i]!.startsWith('@@'); i++) {
      const r = rows[i]!;
      if (r.startsWith('new file mode')) status = 'added';
      else if (r.startsWith('deleted file mode')) status = 'deleted';
      else if (r.startsWith('rename from ')) {
        status = 'renamed';
        oldPath = unquote(r.slice('rename from '.length));
      } else if (r.startsWith('rename to ')) newPath = unquote(r.slice('rename to '.length));
      else if (r.startsWith('--- ')) oldPath = side(r.slice(4), 'a/') ?? oldPath;
      else if (r.startsWith('+++ ')) newPath = side(r.slice(4), 'b/') ?? newPath;
      else if (r.startsWith('Binary files ') || r.startsWith('GIT binary patch')) binary = true;
    }
    if (!oldPath && !newPath) {
      // no ---/+++ (a pure rename, a mode change, a binary file): the header has the paths
      const m = /^diff --git (?:"a\/(.+?)"|a\/(.+?)) (?:"b\/(.+?)"|b\/(.+?))$/.exec(rows[0]!);
      oldPath = m?.[1] ?? m?.[2];
      newPath = m?.[3] ?? m?.[4];
    }
    const path = (status === 'deleted' ? oldPath : newPath) ?? oldPath ?? newPath;
    if (!path) continue;
    const lines = new Map<number, DiffLine>();
    let added = 0;
    let removed = 0;
    let o = 0;
    let n = 0;
    for (; i < rows.length; i++) {
      const r = rows[i]!;
      const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(r);
      if (h) {
        o = Number(h[1]);
        n = Number(h[2]);
        continue;
      }
      if (r.startsWith('+')) {
        lines.set(n, { line: n, kind: 'add', text: r.slice(1) });
        n++;
        added++;
      } else if (r.startsWith('-')) {
        o++;
        removed++;
      } else if (r.startsWith(' ')) {
        lines.set(n, { line: n, old: o, kind: 'context', text: r.slice(1) });
        o++;
        n++;
      }
      // "\ No newline at end of file" and the empty last row: nothing
    }
    out.push({ path, oldPath: oldPath ?? path, status, binary, added, removed, lines: status === 'deleted' ? new Map() : lines, text: block.replace(/\n+$/, '') });
  }
  return out;
}

/** The hunks of a file's diff: their text, and each line they add or remove with its number – and the place it stands at in the other version. */
function hunksOf(f: FileDiff): Array<{ text: string[]; old: [number, number]; now: [number, number]; rows: Array<{ kind: '+' | '-'; old: number; now: number; text: string }> }> {
  const out: ReturnType<typeof hunksOf> = [];
  let o = 0;
  let n = 0;
  for (const r of f.text.split('\n')) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(r);
    if (h) {
      o = Number(h[1]);
      n = Number(h[3]);
      out.push({ text: [r], old: [o, o + Number(h[2] ?? 1)], now: [n, n + Number(h[4] ?? 1)], rows: [] });
      continue;
    }
    const hunk = out.at(-1);
    if (!hunk) continue;
    hunk.text.push(r);
    if (r.startsWith('+')) hunk.rows.push({ kind: '+', old: o, now: n++, text: r.slice(1) });
    else if (r.startsWith('-')) hunk.rows.push({ kind: '-', old: o++, now: n, text: r.slice(1) });
    else if (r.startsWith(' ')) {
      o++;
      n++;
    }
  }
  return out;
}

/**
 * Where a line of an older commit stands now, by the diff from that commit (`files`): moved along with what was added
 * above it, in a file that has another name; a line that is gone: the place it had. The file is gone: undefined.
 */
export function carried(files: FileDiff[], at: { path: string; line: number }): { path: string; line: number } | undefined {
  const f = files.find((x) => x.oldPath === at.path && x.status !== 'added');
  if (!f) return at;
  if (f.status === 'deleted') return undefined;
  let by = 0;
  for (const h of hunksOf(f)) {
    if (at.line < h.old[0]) break;
    const gone = h.rows.find((r) => r.kind === '-' && r.old === at.line);
    if (gone) return { path: f.path, line: Math.max(1, Math.min(gone.now, h.now[1] - 1)) };
    if (at.line < h.old[1]) {
      by = h.rows.reduce((n, r) => (r.kind === '+' && r.old <= at.line ? n + 1 : r.kind === '-' && r.old < at.line ? n - 1 : n), by);
      break;
    }
    by = h.now[1] - h.old[1];
  }
  return { path: f.path, line: at.line + by };
}

/**
 * What of the diff between an earlier head of a merge request and its head now is the merge request's own. When its
 * branch took in the target branch, that diff brings what others wrote there as well: a line is its own when the merge
 * request adds or removes it now (`now`: its diff of today), or did then (`then`: its diff at the earlier head) – a line
 * it added and took out again, one it removed and brought back. The hunks with such a line stay; what else changed in
 * them is shown as it is now, unchanged. Nothing left: undefined.
 */
export function ownHunks(since: FileDiff, now: FileDiff | undefined, then: FileDiff | undefined): FileDiff | undefined {
  const all = hunksOf(since);
  // (a binary file, a file only renamed: there is nothing to tell apart)
  if (!all.length) return since;
  const rowsNow = now ? hunksOf(now).flatMap((h) => h.rows) : [];
  const rowsThen = then ? hunksOf(then).flatMap((h) => h.rows) : [];
  const adds = (rows: typeof rowsNow) => new Set(rows.filter((r) => r.kind === '+').map((r) => r.now));
  const addsNow = adds(rowsNow);
  const addedThen = adds(rowsThen);
  // (a removed line has no number that both diffs know: its text, at the place)
  const removes = (rows: typeof rowsNow, text: string, [from, to]: [number, number]) => !!text.trim() && rows.some((r) => r.kind === '-' && r.text === text && r.now >= from && r.now <= to);
  let others = false;
  const own = all.flatMap((h) => {
    const mine = h.rows.map((r) => (r.kind === '+' ? addsNow.has(r.now) || removes(rowsThen, r.text, h.old) : addedThen.has(r.old) || removes(rowsNow, r.text, h.now)));
    const some = mine.some(Boolean);
    // (beside it, an empty line that is gone: nothing says whose it was)
    const counts = mine.map((m, i) => m || (some && h.rows[i]!.kind === '-' && !h.rows[i]!.text.trim()));
    if (counts.every(Boolean)) return h.text;
    others = true;
    return some ? settled(h, counts) : [];
  });
  if (!others) return since;
  return own.length ? parseDiff([since.text.slice(0, since.text.search(/^@@ /m)).trimEnd(), ...own].join('\n'))[0] : undefined;
}

/** A hunk in which only some of the changed lines count (`its`, in their order): one removed by others is gone, one they added is there. */
function settled(h: ReturnType<typeof hunksOf>[number], its: boolean[]): string[] {
  const [head, ...rows] = h.text;
  const out = [head!];
  let o = h.old[0];
  let n = h.now[0];
  // the line of the old file whoever reads the hunk is at: where others' lines moved it, a hunk begins anew
  let at = o;
  let i = 0;
  for (const r of rows) {
    const sign = r[0];
    if (sign !== '+' && sign !== '-' && sign !== ' ') continue;
    const counts = sign === ' ' || its[i++]!;
    if (counts && at !== o) {
      out.push(`@@ -${o} +${n} @@`);
      at = o;
    }
    if (counts) out.push(r);
    else if (sign === '+') out.push(` ${r.slice(1)}`);
    if (sign === ' ' || counts === (sign === '-')) at++;
    if (sign !== '+') o++;
    if (sign !== '-') n++;
  }
  return out;
}

/** The changed line ranges of a file's new version, as text ("12-18, 40, 55-57") – what a comment can be put on. */
export function changedRanges(f: FileDiff, onlyAdded = false): string {
  const nums = [...f.lines.values()].filter((l) => !onlyAdded || l.kind === 'add').map((l) => l.line).sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < nums.length; i++) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j]! + 1) j++;
    parts.push(i === j ? String(nums[i]) : `${nums[i]}-${nums[j]}`);
    i = j;
  }
  return parts.join(', ');
}

/**
 * The line of a file's diff a comment may stand on: the line itself when the diff shows it, else
 * the nearest shown line within `reach` lines (a model is often off by a line or two), else
 * undefined – the comment then belongs to the summary, not to a line.
 */
export function anchor(f: FileDiff, line: number, reach = 3): DiffLine | undefined {
  const exact = f.lines.get(line);
  if (exact) return exact;
  for (let d = 1; d <= reach; d++) {
    const near = f.lines.get(line + d) ?? f.lines.get(line - d);
    if (near) return near;
  }
  return undefined;
}

/** A few lines of the new file around a line, as the diff shows them ("+" added, " " context). */
export function excerpt(f: FileDiff, line: number, before = 3, after = 1): Array<{ line: number; kind: DiffLine['kind']; text: string }> {
  const out: Array<{ line: number; kind: DiffLine['kind']; text: string }> = [];
  for (let n = line - before; n <= line + after; n++) {
    const l = f.lines.get(n);
    if (l) out.push({ line: l.line, kind: l.kind, text: l.text });
  }
  return out;
}

/**
 * A file's diff with the new file's line number in front of every line – what a reviewer reads:
 * it names lines by these numbers. "+" a new line, "-" a removed one (no number: it is not in the
 * new file), " " an unchanged line shown for context.
 */
export function numbered(f: FileDiff): string {
  const head = f.status === 'renamed' ? `${f.path} (renamed from ${f.oldPath})` : f.status === 'added' ? `${f.path} (new file)` : f.status === 'deleted' ? `${f.path} (deleted)` : f.path;
  if (f.binary) return `### ${head}\n(binary file)`;
  const out: string[] = [`### ${head}`];
  let n = 0;
  let inHunk = false;
  for (const r of f.text.split('\n')) {
    const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(r);
    if (h) {
      n = Number(h[1]);
      inHunk = true;
      out.push(`@@ line ${n}${h[2] ? ` ·${h[2]}` : ''}`);
      continue;
    }
    if (!inHunk) continue;
    if (r.startsWith('+')) out.push(`+${String(n++).padStart(5)}  ${r.slice(1)}`);
    else if (r.startsWith('-')) out.push(`-${' '.repeat(5)}  ${r.slice(1)}`);
    else if (r.startsWith(' ')) out.push(` ${String(n++).padStart(5)}  ${r.slice(1)}`);
  }
  return out.join('\n');
}

/** A line of a hunk as a merge request page shows it: the line numbers of both sides. */
export interface HunkLine {
  /** line number in the old file (a removed or unchanged line) */
  old?: number;
  /** line number in the new file (an added or unchanged line) */
  line?: number;
  kind: 'add' | 'del' | 'context';
  text: string;
}

/**
 * The lines of a file's diff a comment stands on, as the server's page shows them: the commented
 * line last, a few lines of the same hunk above it (removed lines too). `diff` is one file's
 * hunks ("@@ -a,b +c,d @@" …), with or without the file header. A comment on a removed line names
 * `oldLine` only. Nothing when the diff does not show the line.
 */
export function hunkExcerpt(diff: string, at: { line?: number; oldLine?: number }, before = 5): HunkLine[] {
  if (at.line === undefined && at.oldLine === undefined) return [];
  let hunk: HunkLine[] = [];
  let o = 0;
  let n = 0;
  let inHunk = false;
  const found = (): HunkLine[] | undefined => {
    const i = hunk.findIndex((l) => (at.line !== undefined ? l.line === at.line && l.kind !== 'del' : l.old === at.oldLine && l.kind !== 'add'));
    return i < 0 ? undefined : hunk.slice(Math.max(0, i - before), i + 1);
  };
  for (const raw of diff.split('\n')) {
    const row = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(row);
    if (h) {
      const hit = found();
      if (hit) return hit;
      hunk = [];
      o = Number(h[1]);
      n = Number(h[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (row.startsWith('+')) hunk.push({ line: n++, kind: 'add', text: row.slice(1) });
    else if (row.startsWith('-')) hunk.push({ old: o++, kind: 'del', text: row.slice(1) });
    else if (row.startsWith(' ')) hunk.push({ old: o++, line: n++, kind: 'context', text: row.slice(1) });
    // "\ No newline at end of file" and an empty last row are not lines of the file
  }
  return found() ?? [];
}
