/**
 * How a review goes, the same for every agent and every language. Kurultay finds what the change touches and who uses
 * it (change-map.ts) and hands it over in conversations a model can follow (parts.ts); the agent only reads and answers:
 *
 *   1  the change: files a person did not write are named, not reviewed
 *   2  the methods it touches and the places that use them, one step far
 *      all of it in 400 lines: one conversation looks at everything, then 7
 *   3  else in parts of at most 400 lines
 *   4  each part in a conversation of its own: its lines, its methods whole, their classes' outline
 *   5  the places that use a changed method: each is answered for (a method changed only inside: when 4 says callers feel it),
 *      from the code Kurultay shows of it: nothing is searched or opened there, what that code does not say is unsure
 *   6  a look over the whole, from the summaries: what no part could see alone
 *   7  every finding is checked again by somebody who tries to refute it: right, wrong (with the line that shows it), or unsure;
 *      when that took findings out, the closing word is written again for those that stay
 *   8  the findings, the unsure ones as questions, and what was not looked at
 *
 * Every other conversation looks things up only so often (LOOKS), then it answers with what it has: a model searches on
 * and on in a big project, and no agent ends that.
 */
import { isEndless } from '../agents/look-ups.js';
import { isTooLong } from '../llm/client.js';
import type { ReviewComment } from '../review/comment.js';
import type { FileDiff } from '../review/diff.js';
import { generated, mapChange, type Card, type ChangeMap, type Use } from '../review/change-map.js';
import { CONTROL, maskCode, skeleton } from '../review/outline.js';
import { cardLine, classText, fits, halves, lineCount, methodText, nameOf, PART_CHARS, PART_LINES, partsOf, piecesOf, piecesText, placeLines, placesList, windows, type Part } from '../review/parts.js';
import { errorMessage } from '../util/async.js';
import { tryExtractJson } from '../util/text.js';
import { findingsInText, NO_FINDINGS, reviewNudge, textOf, toComment, wordsBeside, writeIn, type ReviewLanguage, type ReviewRunRequest } from './review-agent.js';
import { laterNotes, notesSection, type ReviewNote } from './review-notes.js';

/** one conversation with the agent */
export interface Talk {
  /** its last words (what it wrote after its last step), and how the turn ended */
  say(text: string): Promise<{ text: string; stop: string }>;
}

export interface FlowHost {
  /** a new conversation with the agent: it knows nothing of the others. `looks`: how often it may search or open a file for one message; 0: it has no tools */
  open(looks: number): Promise<Talk>;
  /** the person's notes on this review so far */
  notes(): ReviewNote[];
  /** where the review_comment tool of every conversation hands its findings */
  onComment(take: (rc: ReviewComment) => { ok: boolean; message: string }): void;
  /** the agent's name, for what is said when it fails */
  title(): string;
}

/** what stays of a finding that is wrong for some of its places, and what of it was taken out */
interface Stays { comment?: string; out?: Array<{ comment: string; why: string }> }
/** what a second look says of a finding (`why`: what makes a wrong one wrong, for the person) */
export type Verdict = { kind: 'right' } & Stays | { kind: 'wrong'; why: string } | { kind: 'unsure'; question?: string } & Stays;

/**
 * a comment that stands on a line already (`asked`: Kurultay asked there, or was answered; `answer`: what was answered
 * last; `settled`: its thread is closed – the same problem may be there again, only the same question is not asked again)
 */
export interface Said { path: string; line: number; body: string; asked?: true; answer?: string; settled?: true }

export interface FlowInput {
  root: string;
  role: string;
  /** what the change is: title, description, languages, what was said before */
  intro: string;
  files: FileDiff[];
  before(path: string): Promise<string | undefined>;
  /** comments that stand on lines already */
  said?: Said[];
  language: ReviewLanguage;
  signal: AbortSignal;
  onComment: ReviewRunRequest['onComment'];
  onVerdict(id: string, v: Verdict): void;
  onPhase?(text: string): void;
  onStep?(text: string): void;
}

export interface FlowResult {
  status: 'done' | 'failed' | 'stopped';
  summary: string;
  error?: string;
  /** what was not looked at, and why */
  gaps: string[];
}

/** how far apart two comments may stand and still be about one problem: the line that opens a file, and the one it should be closed at */
const CLOSE_BY = 10;
/** conversations at the same time */
const AT_ONCE = 2;
/** findings one conversation checks */
const CHECK_AT_ONCE = 8;
/** places of a finding that are checked together */
const PLACES_AT_ONCE = 10;
/** how often the reviewer searches or opens a file for one message (what the change touches is before it already) */
export const LOOKS = 30;
/** conversations that fail one after the other before the review gives up */
const GIVE_UP = 3;

const WORDS: Record<ReviewLanguage, { breaks: string; maybe: string; unused: string; unplaced: string; generated: string; places: (n: number, names: string) => string; noSearch: string; notReviewed: string; lateNote: string; notAnswered: string; onlyGenerated: string; nothingNew: string; sum: (n: number) => string; same: (at: string) => string; there: (at: string) => string; asked: (at: string) => string; open: (at: string) => string }> = {
  Turkish: {
    breaks: 'Bu değişiklik kullanıldığı yerleri bozuyor:',
    maybe: 'Bu değişikliğin şu kullanım yerlerini bozup bozmadığı belli değil:',
    unused: 'Projede kullanıldığı yer bulunamayan yeni metotlar',
    unplaced: 'Satıra konamayan bulgular',
    generated: 'generated dosya, review edilmedi',
    places: (n, names) => `Aynı adlı ${n} yere tek tek bakılmadı (başka bir sınıfa ait görünüyorlar): ${names}`,
    noSearch: 'Projede arama yapılamadı, kullanım yerlerine bakılmadı',
    notReviewed: 'review edilemedi',
    lateNote: 'Review sürerken eklenen not her yerde dikkate alınamadı',
    notAnswered: 'kullanım yeri için cevap alınamadı',
    onlyGenerated: 'Değişiklikte yalnız generated dosyalar var, review edilecek kod yok.',
    nothingNew: 'Son review\'dan bu yana gelen commit\'ler bu merge request\'in kendi değişikliklerine dokunmuyor, review edilecek yeni kod yok.',
    sum: (n) => `Değişiklik ${n} parçada review edildi.`,
    same: (at) => `${at} ile aynı sorun`,
    there: (at) => `${at} için aynı sorun önceden yazılmış`,
    asked: (at) => `bu konu ${at} yorumunda zaten konuşuluyor, yeni bir soru sorulmadı`,
    open: (at) => `Yeni bir sorun bulunmadı; daha önce yazılan şu yorumlar hâlâ geçerli: ${at}.`,
  },
  English: {
    breaks: 'This change breaks places that use it:',
    maybe: 'It is not clear whether this change breaks these places that use it:',
    unused: 'New methods no use of was found in the project',
    unplaced: 'Findings with no line of the change to stand on',
    generated: 'generated file, not reviewed',
    places: (n, names) => `${n} places with the same name were not looked at one by one (they seem to belong to another class): ${names}`,
    noSearch: 'The project could not be searched, so the places that use the change were not looked at',
    notReviewed: 'could not be reviewed',
    lateNote: 'The note added during the review was not taken into account everywhere',
    notAnswered: 'no answer for this place that uses it',
    onlyGenerated: 'The change has only generated files, there is no code to review.',
    nothingNew: 'The commits since the last review touch nothing of what this merge request changes, there is no new code to review.',
    sum: (n) => `The change was reviewed in ${n} parts.`,
    same: (at) => `the same problem as ${at}`,
    there: (at) => `the same problem was written before, at ${at}`,
    asked: (at) => `this is talked about already in the comment at ${at}, so it is not asked once more`,
    open: (at) => `No new problem was found; what was written before still stands: ${at}.`,
  },
};

/** why a finding is left out that stands on the change already, at `at` */
export const saidThere = (language: ReviewLanguage, at: string): string => WORDS[language].there(at);

const GIVE = `How to give the findings:
- Record each finding with the review_comment tool of the "kurultay" MCP server (its name may read kurultay_review_comment or similar): path, line, severity (blocker, major, minor, nit), comment, and a suggestion only when the fix is short and certain.
- A suggestion takes the place of that ONE line: write it with the line's indentation, and when it only adds lines before or after that line, with the line itself in it. Every other line of the file stays, so do not repeat or rewrite the lines after it – when they must change too, say it in the comment and give no suggestion.
- If you have no such tool, end your last message with the findings as a JSON array in a \`\`\`json block: [{"path": "...", "line": 12, "severity": "major", "comment": "...", "suggestion": "..."}] – an empty array when there are none.
- You only read here: do not try to change files or run commands – they are refused.`;
const CLOSE = '- Your last message, apart from that JSON, is the closing word the author reads: what the change does in a sentence or two, and what you could not check. Write it once, before that JSON when you give one. Do not repeat the findings there: they are checked once more and listed beside it.';
const CLOSE_PART = '- Your last message, apart from the JSON, says in one or two sentences what these lines do and what you could not check. Do not repeat the findings.';
const READ_LITTLE = `Open a file only to answer a question you have about this code, and read only the lines that answer it. You can search and open files ${LOOKS} times in all, so begin with what matters most.`;

interface Candidate {
  /** F1, F2 … */
  id: string;
  /** the finding's id where it is shown */
  ref: string;
  rc: ReviewComment;
  /** places it speaks of, for the second look (only one Kurultay wrote has them), and what it says of some of them */
  places: Use[];
  says?: (places: Use[]) => string;
  checked?: boolean;
  /** this is only a part of that finding: some of its places */
  of?: Candidate;
}

/** a place to answer for: a use of a changed method */
interface Place extends Use {
  id: string;
  card: Card;
}

class Stopped extends Error {}

/** the JSON of an answer (its last block, or the whole of it), and what else it says */
export function answerIn(text: string): { value?: unknown; rest: string } {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
  for (const b of blocks.reverse()) {
    const value = tryExtractJson(b[1]!);
    if (value !== undefined && typeof value === 'object') return { value, rest: wordsBeside(text.slice(0, b.index), text.slice(b.index + b[0].length)) };
  }
  const value = tryExtractJson(text);
  return value !== undefined && typeof value === 'object' ? { value, rest: '' } : { rest: text.trim() };
}

/** the items of an answer: the list under `key`, or the answer itself when it is one */
const itemsOf = (value: unknown, key: string): Array<Record<string, unknown>> => {
  const v = Array.isArray(value) ? value : (value as Record<string, unknown> | undefined)?.[key];
  return Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : [];
};
/** the fields of the answers that are asked for by id */
const FIELD = 'id|verdict|why|question|proof|path|line|code|same|answer|severity|method|affected';
/** a field's name, or a text: it ends where the next field begins, or the item */
const FIELD_OR_TEXT = new RegExp(`"(?:${FIELD})"\\s*:|"([^]*?)"(?=\\s*(?:,\\s*"(?:${FIELD})"\\s*:|[}\\]\\s,]*$))`, 'g');
/**
 * The items of an answer that is no JSON as a whole, each read by itself, from its id on (`paths`: or from the path of its
 * place). What breaks it is most often the code it quotes: a quote, a backslash or a line break in it that is written as it
 * stands there.
 */
function itemsIn(text: string, paths = false): Array<Record<string, unknown>> {
  const escaped = (said: string) => said.replace(/\\(?:["\\/bfnrt]|u[\da-f]{4})|["\\\u0000-\u001f]/gi, (c) => (c.length > 1 ? c : JSON.stringify(c).slice(1, -1)));
  return text.split(paths ? /(?=\{\s*"id"\s*:|(?<=[[,]\s*)\{\s*"path"\s*:)/ : /(?=\{\s*"id"\s*:)/).filter((piece) => /^\{\s*"(?:id|path)"/.test(piece)).flatMap((piece) => {
    // (up to the first bracket it can be read with; one in the code it quotes is not that – and an item is short)
    for (let end = piece.indexOf('}'); end >= 0 && end < 4000; end = piece.indexOf('}', end + 1)) {
      try {
        return [JSON.parse(piece.slice(0, end + 1).replace(FIELD_OR_TEXT, (all, said?: string) => (said === undefined ? all : `"${escaped(said)}"`))) as Record<string, unknown>];
      } catch {
        // it goes on
      }
    }
    return [];
  });
}
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
/** the closing word in a message: what it says beside the findings, or beside another JSON */
const wordIn = (text: string): string => {
  const got = findingsInText(text);
  return got.listed ? got.rest : answerIn(text).rest;
};
const short = (text: string, n = 160) => text.replace(/\s+/g, ' ').slice(0, n);
/** word for word the same */
/** what a comment says without its first part: one that asks has the question before what it is about (`judge`) */
export const afterQuestion = (body: string): string => body.replace(/^[^\n]+\n\n(?=\S)/, '');
export const sameText = (a: string, b: string): boolean => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/** a line number of a proof may be this far off: models count badly, what they quote is exact */
const NEAR = 3;
/** names that say nothing of a line: every code has them, and a sentence too (its articles, "o" in Turkish) */
const NO_NAME = new Set([...CONTROL, ...'a i o is to on of as at by be it no if self null none nil undefined true false let const var val public private protected internal static final abstract export import from class struct interface enum extends implements package namespace int long float double string str bool boolean char void auto'.split(' ')]);
const namesIn = (line: string): string[] => [...new Set((line.match(/[\p{L}_$][\p{L}\p{N}_$]*/gu) ?? []).filter((n) => !NO_NAME.has(n.toLowerCase())))];
/**
 * Does a second look prove what it says? A line of the code that stands there as it is quoted, another one than the line
 * the finding (`of`) is about (that one is the problem or it is not – it cannot vouch for itself), and a reason that
 * speaks of that line by a name in it. "It works as intended", with any line of the file beside it, proves nothing.
 */
export function proves(lines: string[], at: { line: number; code: string; of?: { line: number; comment: string } }, why: string): boolean {
  const bare = (t: string) => t.replace(/\s+/g, '');
  const quoted = at.code.split('\n').map(bare).filter((q) => q.length > 2);
  const code = maskCode(lines.join('\n')).split('\n');
  const near = (line: number) => Array.from({ length: 2 * NEAR + 1 }, (_, i) => line - NEAR + i).sort((a, b) => Math.abs(a - line) - Math.abs(b - line));
  /** a text speaks of a line: by a name in it – also one in quotes ("lodash": …, #include "total.h"), not by what a comment or a sentence in quotes says */
  const speaks = (text: string, n: number) => {
    const line = code[n - 1] ?? '';
    const inQuotes = [...line.matchAll(/"/g)].map((m) => /^(["'`])([^\s"'`]+)\1/.exec(lines[n - 1]!.slice(m.index))?.[2] ?? '');
    return namesIn([line, ...inQuotes].join(' ')).some((name) => new RegExp(`(?<![\\p{L}\\p{N}_$])${name.replace(/\$/g, '\\$')}(?![\\p{L}\\p{N}_$])`, 'iu').test(text));
  };
  // (the finding's number may be off as well: it is about the nearest line it speaks of)
  const { of } = at;
  const own = of ? [of.line, near(of.line).find((n) => speaks(of.comment, n))] : [];
  return near(at.line).some((n) => {
    const text = bare(lines[n - 1] ?? '');
    // (a quote may hold less than its line, or the line's number before it)
    const there = quoted.length ? quoted.some((q) => text.includes(q) || (text.length > 2 && q.includes(text))) : n === at.line;
    return !own.includes(n) && there && speaks(why, n);
  });
}

export async function reviewFlow(input: FlowInput, host: FlowHost): Promise<FlowResult> {
  const { signal, language } = input;
  const w = WORDS[language];
  const gaps: string[] = [];
  const phase = (t: string) => input.onPhase?.(t);
  const stopped = () => {
    if (signal.aborted) throw new Stopped();
  };
  const inLanguage = writeIn(language, 'your answers');

  // ---- what the reviewer finds
  const found: Candidate[] = [];
  const unplaced: string[] = [];
  /** where a problem that was found again stands on the change already */
  const open = new Set<string>();
  /** what is said when nothing was: that all is well only when nothing is open, and nothing given could not be read */
  let unread = false;
  const nothing = () => (unread || unplaced.length ? '' : open.size ? w.open([...open].join(', ')) : NO_FINDINGS[language]);
  const take = (rc: ReviewComment, places: Use[] = [], says?: Candidate['says']): ReturnType<ReviewRunRequest['onComment']> => {
    const r = input.onComment(rc, places.length > 0);
    // (one that is there already got the suggestion it had not)
    const had = found.find((c) => c.ref === r.id);
    if (r.ok && had) had.rc = { ...had.rc, suggestion: rc.suggestion };
    else if (r.ok && r.id) found.push({ id: `F${found.length + 1}`, ref: r.id, rc, places, ...(says ? { says } : {}) });
    if (typeof r.there === 'string') open.add(r.there);
    return r;
  };
  /** only the closing word is asked: what is found now nobody would check */
  let closed = false;
  host.onComment((rc) => (closed ? { ok: false, message: 'The findings are closed: only the closing word is asked for now.' } : take(rc)));
  const takeText = (text: string) => {
    const got = findingsInText(text);
    for (const f of got.findings) {
      const c = toComment(f);
      const r = typeof c === 'string' ? undefined : take(c);
      if (r?.ok || r?.there) continue;
      // (nobody tells the agent that it has no line to stand on, or no text: the author reads it under the closing word)
      const at = [str(f.path ?? f.file), f.line].filter(Boolean).join(':');
      const comment = textOf(f).replace(/\s+/g, ' ');
      const line = comment ? `${at}: ${comment}` : JSON.stringify(f);
      if (!comment && !at) unread = true;
      else if (!unplaced.includes(line)) unplaced.push(line);
    }
    return got;
  };

  // ---- conversations: a turn that did not end by itself is an error
  const failed = { all: 0, bare: 0 };
  let lastError = '';
  const ask = async (t: Talk, text: string): Promise<string> => {
    stopped();
    const r = await t.say(text);
    if (signal.aborted || r.stop === 'cancelled') throw new Stopped();
    if (r.stop !== 'end_turn') throw new Error(`${host.title()} stopped: ${r.stop}`);
    return r.text;
  };
  /**
   * A conversation; what it says when it failed. Three that fail in a row: the model or the agent is gone, no more are
   * opened. An agent that calls tools where it has none is not gone: it gets no more conversations without tools.
   */
  const talk = async <T>(fn: (t: Talk) => Promise<T>, looks = LOOKS): Promise<{ ok: true; value: T } | { ok: false; error: string }> => {
    stopped();
    if (failed.all >= GIVE_UP || (!looks && failed.bare >= GIVE_UP)) return { ok: false, error: lastError };
    try {
      const value = await fn(await host.open(looks));
      failed.all = 0;
      if (!looks) failed.bare = 0;
      return { ok: true, value };
    } catch (e) {
      if (e instanceof Stopped || signal.aborted) throw new Stopped();
      const error = errorMessage(e);
      if (!isTooLong(error)) failed[!looks && isEndless(error) ? 'bare' : 'all']++;
      lastError = error;
      return { ok: false, error };
    }
  };
  const each = async <T>(items: T[], fn: (item: T) => Promise<void>): Promise<void> => {
    let next = 0;
    // (every one is waited for, also when one was stopped: nothing talks on after the review ended)
    const ends = await Promise.allSettled(Array.from({ length: Math.min(AT_ONCE, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }));
    for (const e of ends) if (e.status === 'rejected') throw e.reason;
  };
  /** answers with an id each: those that did not come are asked for once more. `others`: takes those without one; it is asked once more for those, too, when no answer can be read at all */
  const answers = async (t: Talk, text: string, key: string, ids: string[], others?: { take: (a: Record<string, unknown>) => void; none: () => void }): Promise<Map<string, Record<string, unknown>>> => {
    const got = new Map<string, Record<string, unknown>>();
    let heard = false;
    const read = (said: string) => {
      const { value } = answerIn(said);
      const items = itemsOf(value, key);
      const all = items.length ? items : itemsIn(said, !!others);
      heard ||= !!all.length || Array.isArray(value) || Array.isArray((value as Record<string, unknown> | undefined)?.[key]);
      for (const a of all) {
        if (!str(a.id)) others?.take(a);
        else if (ids.includes(str(a.id)) && !got.has(str(a.id))) got.set(str(a.id), a);
      }
    };
    read(await ask(t, text));
    const left = ids.filter((i) => !got.has(i));
    if (left.length || (others && !heard)) read(await ask(t, `[Kurultay] ${left.length ? `No answer came for: ${left.join(', ')}. Answer for each of them now, as the same JSON` : 'No answer came that can be read. Give it now, as the JSON named above'} in a \`\`\`json block – a " or a \\ in code you quote there is written \\" or \\\\.`));
    if (!heard) others?.none();
    return got;
  };

  // ---- 1, 2: the change, its methods and who uses them
  try {
    phase('finding the methods the change touches');
    const files: FileDiff[] = [];
    for (const f of input.files) {
      const start = [...f.lines.values()].filter((l) => l.line <= 12).map((l) => l.text).join('\n');
      const why = f.binary ? undefined : generated(f.path, start);
      if (why) gaps.push(`${f.path}: ${w.generated}`);
      else files.push(f);
    }
    // (no file at all: a review of what changed since the last one, and only the target branch came in)
    if (!files.length) return { status: 'done', summary: input.files.length ? w.onlyGenerated : w.nothingNew, gaps };
    const map = await mapChange({ root: input.root, files, before: input.before, signal });
    stopped();
    if (map.error) gaps.push(`${w.noSearch} (${map.error})`);
    const byPath = new Map(files.map((f) => [f.path, f]));

    const skeletonOf = (path: string, owner: string): string | undefined => {
      const o = map.outlines.get(path);
      const t = o?.types.filter((x) => x.name === owner).sort((a, b) => b.end - b.start - (a.end - a.start))[0];
      if (!o || !t) return undefined;
      const f = byPath.get(path);
      // all of it is in the diff already (a new class)
      let shown = !!f;
      for (let l = t.start; l <= t.end && shown; l++) shown = f!.lines.has(l);
      return shown ? undefined : skeleton(o, t);
    };
    /**
     * What goes with some lines of the change: their methods whole, their classes' outline, the heads of what they call –
     * as much of it again as a part may be (`little`: as these lines are, their model has less room than that); the
     * reviewer reads the rest in the files.
     */
    const around = async (cards: Card[], pieces: Part['pieces'], little = false): Promise<string> => {
      const out: string[] = [];
      if (cards.length) out.push(`The methods these lines touch:\n${cards.map(cardLine).join('\n')}`);
      let used = out.join('\n');
      const most = little ? Math.max(2000, piecesText(pieces).length) : PART_CHARS;
      const room = (t: string): boolean => {
        if (!fits(`${used}\n${t}`) || used.length + t.length > most) return false;
        used += `\n${t}`;
        return true;
      };
      const methods: string[] = [];
      const left: string[] = [];
      for (const c of cards) {
        const all = await methodText(map, c, byPath.get(c.path)!);
        if (!all) continue;
        if (room(all)) methods.push(all);
        else {
          const some = await methodText(map, c, byPath.get(c.path)!, false);
          if (some && room(some)) methods.push(some);
          else left.push(`${c.id} (${c.path}:${c.start}-${c.end})`);
        }
      }
      if (left.length) methods.push(`Not shown here, there was no room – read them in the files: ${left.slice(0, 40).join(', ')}${left.length > 40 ? ` and ${left.length - 40} more` : ''}`);
      if (methods.length) out.push(`These methods as they are now, whole:\n\n${methods.join('\n\n')}`);
      const classes = [...new Set(cards.map((c) => classText(map, c, skeletonOf)).filter(Boolean))].filter(room);
      if (classes.length) out.push(`Their classes, without the bodies of the methods:\n\n${classes.join('\n\n')}`);
      const added = pieces.flatMap((p) => p.rows.filter((r) => r.startsWith('+'))).join('\n');
      const calls = [...map.callees].filter(([n]) => new RegExp(`(?<![\\w$])${n.replace(/\$/g, '\\$')}\\s*\\(`).test(added)).flatMap(([, l]) => l).slice(0, 60).filter(room);
      if (calls.length) out.push(`Declared elsewhere in the project and called by these lines:\n${calls.map((l) => `- ${l}`).join('\n')}`);
      return out.join('\n\n');
    };
    let ids = 0;
    const place = (card: Card, u: Use): Place => ({ ...u, id: `U${++ids}`, card });
    const lookedAt = (c: Card) => c.kind !== 'body';
    /** the places of one method with their code; a place is named by its id in front of its line (`alone`: for a reader who has only this) */
    const placesText = async (places: Place[], alone = false): Promise<string> => {
      const by = new Map<string, Place[]>();
      for (const p of places) by.set(p.path, [...(by.get(p.path) ?? []), p]);
      const out: string[] = [];
      for (const [path, list] of by) {
        const lines = (await map.read(path)) ?? [];
        out.push(`${path} – ${list.map((p) => `${p.id}: line ${p.line}${p.declares ? ' (declares it)' : ''}`).join(', ')}`, windows(lines, list, alone ? 4 : 5, alone));
      }
      return out.join('\n');
    };
    const maybeText = (c: Card): string => {
      if (!c.maybe.length) return '';
      return `  The same name in places that seem to belong to something else (open one only if you suspect it is this one):\n${placesList(c.maybe).text}`;
    };

    // ---- the conversations that review lines of the change (a note written later goes to each of them)
    interface Reviewer { t: Talk; given: Set<string>; word: string }
    const reviewers: Reviewer[] = [];
    /** whose last words close the review */
    let closer: Reviewer | undefined;
    /** the review did not do its work: why */
    let error: string | undefined;
    /** a review's first message, and what comes after it when nothing was said */
    const review = async (t: Talk, text: string): Promise<{ me: Reviewer; said: string }> => {
      const notes = host.notes();
      const me: Reviewer = { t, given: new Set(notes.map((n) => n.id)), word: '' };
      const before = found.length;
      let said = await ask(t, [input.role, text, notesSection(notes)].filter(Boolean).join('\n\n'));
      let got = takeText(said);
      if (!got.rest && !got.listed && found.length === before && answerIn(said).value === undefined) {
        input.onStep?.('asked again for the review – the agent ended without one');
        said = await ask(t, reviewNudge(language));
        got = takeText(said);
        if (!got.rest && !got.listed && found.length === before) throw new Error(`${host.title()} ended without a word and without a finding`);
      }
      me.word = got.listed ? got.rest : answerIn(said).value !== undefined ? answerIn(said).rest : got.rest;
      reviewers.push(me);
      return { me, said };
    };
    /** notes written while the review ran: the conversations that did not have them review again with them */
    const catchUp = async (): Promise<boolean> => {
      let any = false;
      for (;;) {
        const now = host.notes();
        const due = reviewers.filter((r) => now.some((n) => !r.given.has(n.id)));
        if (!due.length || signal.aborted) return any;
        any = true;
        const fresh = new Set(due.flatMap((r) => now.filter((n) => !r.given.has(n.id)).map((n) => n.id)));
        input.onStep?.(`the ${fresh.size === 1 ? 'note' : `${fresh.size} notes`} you added – reviewing with ${fresh.size === 1 ? 'it' : 'them'}`);
        const missed: string[] = [];
        await each(due, async (r) => {
          const late = now.filter((n) => !r.given.has(n.id));
          for (const n of late) r.given.add(n.id);
          try {
            const got = takeText(await ask(r.t, laterNotes(late)));
            if (got.rest) r.word = got.rest;
          } catch (e) {
            if (e instanceof Stopped || signal.aborted) throw new Stopped();
            missed.push(errorMessage(e));
          }
        });
        // (as with a part that fails: what the others say of it counts, and what was found before. The note itself is
        // between the person and Kurultay: this line is published)
        if (missed.length) gaps.push(`${w.lateNote} (${missed[0]!.slice(0, 160)})`);
        if (missed.length === reviewers.length) error = missed[0];
      }
    };

    // ---- small enough for one conversation?
    const allPieces = files.flatMap((f) => (f.binary ? [] : piecesOf(f)));
    const uses = new Map<Card, Place[]>(map.cards.filter(lookedAt).map((c) => [c, c.uses.map((u) => place(c, u))]));
    const usedText = async (cards: Card[]): Promise<string> => {
      const out: string[] = [];
      for (const c of cards) {
        const mine = uses.get(c) ?? [];
        if (mine.length) out.push(`${c.id} ${nameOf(c)}:\n${await placesText(mine)}`);
        const more = maybeText(c);
        if (more) out.push(`${mine.length ? '' : `${c.id} ${nameOf(c)}:\n`}${more}`);
      }
      return out.join('\n\n');
    };
    const change = piecesText(allPieces);
    let whole: string | undefined;
    if (fits(change)) {
      const text = [change, await around(map.cards, allPieces)];
      // (the places are read only when there is room for them at all: each is at least a line)
      if (fits(text.join('\n')) && [...uses.values()].reduce((n, l) => n + l.length, 0) < PART_LINES) {
        const used = await usedText(map.cards.filter(lookedAt));
        const inside = map.cards.filter((c) => c.kind === 'body' && c.uses.length).map((c) => `  ${c.id} ${nameOf(c)}\n${placesList(c.uses).text}`);
        const all = [
          ...text,
          used ? `Where the project uses them – look at each place: does it still hold with this change?\n\n${used}` : '',
          inside.length ? `Methods changed only inside are used here. Open these places only when what the method gives back, throws, or does for its callers changed:\n${inside.join('\n')}` : '',
        ].filter(Boolean).join('\n\n');
        if (fits(all)) whole = all;
      }
    }
    const sum = (k: 'added' | 'removed') => input.files.reduce((n, f) => n + f[k], 0);
    const list100 = input.files.slice(0, 100).map((f) => `- ${f.path} (+${f.added} −${f.removed}${f.status === 'modified' ? '' : `, ${f.status}${f.status === 'renamed' ? ` from ${f.oldPath}` : ''}`})${f.binary ? ' – a binary file' : ''}`);
    const fileList = `Changed files (${input.files.length}, +${sum('added')} −${sum('removed')}):\n${list100.join('\n')}${input.files.length > 100 ? `\n- and ${input.files.length - 100} more` : ''}`;
    const changeHead = 'The change – every line has the new file\'s line number in front ("+" new, "-" removed, " " unchanged):';
    let parts: Part[] = [];
    const partWords: string[] = [];

    if (whole !== undefined) {
      phase('reviewing');
      const r = await talk((t) => review(t, [input.intro, fileList, whole ? `${changeHead}\n\n${whole}` : '', READ_LITTLE, `${GIVE}\n${CLOSE}`].filter(Boolean).join('\n\n')));
      if (r.ok) closer = r.value.me;
      else error = r.error;
      // the change is short, the model's room shorter still: in parts then
      if (!r.ok && isTooLong(r.error)) {
        whole = undefined;
        error = undefined;
      }
    }
    if (whole === undefined) {
      // ---- 3, 4: in parts
      parts = partsOf(files.filter((f) => !f.binary), map.cards);
      const affected = new Set<Card>();
      let done = 0;
      let total = parts.length;
      const reviewed: Array<Part & { me: Reviewer }> = [];
      const progress = () => phase(total > 1 ? `reviewing the change – ${done} of ${total} parts done` : 'reviewing');
      /** a part, or a piece of the part `of` */
      type Work = Part & { of: number };
      const work: Work[] = parts.map((p, of) => ({ ...p, of }));
      /** what is left of parts whose smallest piece was too long all the same: it waits until every other part had its turn */
      const last: Work[] = [];
      const inPieces = (part: Work, next: Part[]): Work[] => {
        total += next.length - 1;
        return next.map((p) => ({ ...p, of: part.of, little: true }));
      };
      /** a part in pieces, the first of them as small as it gets */
      const smallest = (part: Work): Work[] => {
        const [first, ...rest] = inPieces(part, halves(part) ?? [part]);
        return rest.length ? [...smallest(first!), ...rest] : [first!];
      };
      const one = async (part: Work): Promise<void> => {
        const inside = part.cards.filter((c) => c.kind === 'body' && c.uses.length + c.maybe.length > 0);
        const r = await talk(async (t) => {
          const { me, said } = await review(t, [
            input.intro,
            total > 1 ? `The change is reviewed in ${total} parts; this is one of them. Comment on this part only – the places elsewhere that use its methods are looked at after this.` : '',
            fileList,
            `${changeHead}\n\n${piecesText(part.pieces)}`,
            await around(part.cards, part.pieces, part.little),
            READ_LITTLE,
            `${GIVE}\n${total > 1 ? CLOSE_PART : CLOSE}`,
            inside.length ? `Say one more thing at the end of your last message, in a \`\`\`json block: for each method that changed only inside (${inside.map((c) => `${c.id} ${nameOf(c)}`).join(', ')}), whether its callers feel the change – another return value, null, an exception, another order, a check that is gone: {"callers": [{"id": "${inside[0]!.id}", "affected": true, "why": "..."}]} (findings you give as JSON go in the same object, under "findings").` : '',
          ].filter(Boolean).join('\n\n'));
          if (inside.length) {
            const said1 = itemsOf(answerIn(said).value, 'callers');
            const need = inside.map((c) => c.id).filter((i) => !said1.some((a) => str(a.id) === i));
            const got = need.length ? await answers(t, `[Kurultay] Do the callers of these methods feel the change: ${need.join(', ')}? Answer with a \`\`\`json block: {"callers": [{"id": "${need[0]!}", "affected": false, "why": "..."}]}`, 'callers', need) : new Map<string, Record<string, unknown>>();
            for (const c of inside) {
              const a = said1.find((x) => str(x.id) === c.id) ?? got.get(c.id);
              // no answer: its callers are looked at
              if (!a || (a.affected !== false && str(a.affected) !== 'false')) affected.add(c);
            }
          }
          return me;
        });
        if (r.ok) {
          reviewed.push({ ...part, me: r.value });
          done++;
        } else if (failed.all < GIVE_UP && isTooLong(r.error) && !(part.little && !halves(part))) {
          const next = halves(part) ?? [part];
          input.onStep?.(`a part was too long for the model – going on with it ${next.length > 1 ? 'in two' : 'and less around it'}`);
          work.unshift(...inPieces(part, next));
        } else {
          if (failed.all < GIVE_UP && isTooLong(r.error)) for (const p of work.filter((x) => x.of === part.of)) last.push(...work.splice(work.indexOf(p), 1));
          total = Math.max(total, 1);
          error ??= r.error;
          // its methods' callers are looked at all the same: nobody said they are not affected
          for (const c of inside) affected.add(c);
          for (const [path, list] of grouped(part.pieces)) gaps.push(`${path}${list[0]!.from ? `:${list[0]!.from}-${list.at(-1)!.to}` : ''}: ${w.notReviewed} (${r.error.slice(0, 160)})`);
        }
        progress();
      };
      progress();
      await each(work.splice(0), one);
      // (as long as no part fitted, two at a time are made smaller; when not even a few lines of one did, a few lines of
      // each other one are tried – one part never takes the others with it –, and when none of them fits, nothing will)
      while (work.length || last.length) {
        if (!work.length) {
          if (!reviewed.length) failed.all = GIVE_UP;
          work.push(...last.splice(0));
        }
        const hopeless = failed.all < GIVE_UP && !reviewed.length && last.length > 0;
        if (hopeless) work.unshift(...smallest(work.shift()!));
        await each(work.splice(0, reviewed.length ? work.length : hopeless ? 1 : AT_ONCE), one);
      }
      if (reviewed.length) error = undefined;
      await catchUp();

      // ---- 5: the places that use what changed
      for (const c of affected) uses.set(c, c.uses.map((u) => place(c, u)));
      if (reviewed.length) await lookAtUses([...uses].filter(([c, l]) => l.length || (c.kind !== 'field' && c.kind !== 'new' && c.maybe.length)));

      // ---- 6: the whole
      if (reviewed.length === 1 && parts.length === 1) closer = reviewed[0]!.me;
      else if (reviewed.length) {
        phase('looking over the whole change');
        const kinds: Card['kind'][] = ['removed', 'signature', 'field', 'new', 'body'];
        const lines = [...map.cards].sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind)).map((c) => `${cardLine(c)}${c.kind === 'body' ? '' : c.uses.length ? ` – used in ${[...new Set(c.uses.map((u) => u.path))].slice(0, 6).join(', ')}${new Set(c.uses.map((u) => u.path)).size > 6 ? ' …' : ''}` : ' – no use found'}`);
        let list = '';
        let cutAt = 0;
        for (const l of lines) {
          if (lineCount(list) + lineCount(l) > PART_LINES - 100 || list.length + l.length > PART_CHARS * 0.7) break;
          list += `${list ? '\n' : ''}${l}`;
          cutAt++;
        }
        const r = await talk((t) => review(t, [
          input.intro,
          `This change was reviewed in ${reviewed.length} parts, each by somebody who saw only that part. Look for what none of them could see alone: a check that was removed and is missing now, a new field or setting nobody fills or nobody reads, two parts that expect different things of each other, a place that needed the same change and did not get it. ${READ_LITTLE}`,
          `What each part does:\n${reviewed.map((p, i) => `${i + 1}. ${[...new Set(p.pieces.map((x) => x.file.path))].slice(0, 8).join(', ')}: ${p.me.word.replace(/\s+/g, ' ').slice(0, 600) || '(nothing said)'}`).join('\n')}`,
          list ? `What the change touches:\n${list}${cutAt < lines.length ? `\n(${lines.length - cutAt} more, not shown)` : ''}` : '',
          found.length ? `Found so far (do not give these again):\n${found.slice(0, 100).map((f) => `- ${f.rc.path}:${f.rc.line} ${f.rc.comment.replace(/\s+/g, ' ').slice(0, 160)}`).join('\n')}` : '',
          `${GIVE}\n- A comment stands on a changed line. Say in its text which other place it is about.\n${CLOSE}`,
        ].filter(Boolean).join('\n\n')));
        if (r.ok) closer = r.value.me;
        partWords.push(w.sum(reviewed.length), ...reviewed.map((p) => p.me.word && `- ${p.me.word.replace(/\s+/g, ' ')}`).filter(Boolean));
      }
    }
    if (whole !== undefined) {
      const left = map.cards.map((c) => ({ c, n: placesList(c.maybe).left })).filter((x) => x.n);
      if (left.length) gaps.push(w.places(left.reduce((n, x) => n + x.n, 0), left.map((x) => `${nameOf(x.c)} (${x.n})`).join(', ')));
    }

    // ---- 7: every finding once more; a note written meanwhile may bring new ones
    /** what the second look took out; `told`: the closing word was written with that in mind */
    const gone: Array<{ f: Candidate; why: string; told?: true }> = [];
    const unsure = new Set<Candidate>();
    /** the closing word made here, when the agent's own does not fit any more */
    let made: string | undefined;
    do {
      await check();
      await wordAgain();
    } while (await catchUp());

    // ---- 8
    const unused = map.error ? [] : map.cards.filter((c) => c.kind === 'new' && !c.uses.length && !c.maybe.length && c.name !== c.owner && !/^(?:main|constructor|__\w+__)$/.test(c.name) && !c.signature.includes('@') && !/\boverride\b|\bvirtual\b/.test(c.signature) && !/(?:^|[/._-])(?:tests?|specs?)(?:[/._-]|$)|Tests?\.\w+$/i.test(c.path) && /^[A-Za-z_$]/.test(c.name));
    const said = made ?? (closer?.word || partWords.join('\n'));
    const summary = [
      said || (error || found.some((f) => !gone.some((g) => g.f === f)) ? '' : nothing()),
      unplaced.length ? `${w.unplaced}:\n${unplaced.map((u) => `- ${u}`).join('\n')}` : '',
      unused.length ? `${w.unused}: ${unused.slice(0, 20).map((c) => `\`${nameOf(c)}\` (${c.path}:${c.start})`).join(', ')}${unused.length > 20 ? ' …' : ''}` : '',
    ].filter(Boolean).join('\n\n');
    stopped();
    return error ? { status: 'failed', summary: said, error, gaps } : { status: 'done', summary, gaps };

    // ==== 5
    async function lookAtUses(list: Array<[Card, Place[]]>): Promise<void> {
      /** `lone`: the places it shows with nothing but their line */
      interface Unit { card: Card; places: Place[]; lone: Use[]; text: string }
      /** how many places of the same name nobody answered for */
      const skipped = new Map<Card, number>();
      const skip = (card: Card, n: number) => skipped.set(card, (skipped.get(card) ?? 0) + n);
      const unitsOf = async (list1: Array<[Card, Place[]]>, maybe: boolean): Promise<Unit[]> => {
        const units: Unit[] = [];
        for (const [card, all] of list1) {
          const f = byPath.get(card.path);
          const mine = f && !f.binary ? piecesOf(f).flatMap((p) => p.rows) : [];
          const inCard = (r: string) => {
            const n = /^[+ ]\s*(\d+) {2}/.exec(r)?.[1];
            return n !== undefined && Number(n) >= card.start && Number(n) <= card.end;
          };
          const first = mine.findIndex(inCard);
          const last = mine.findLastIndex(inCard);
          const lines = card.kind === 'field' || card.kind === 'removed' || first < 0 ? [] : mine.slice(first, last + 1);
          const shown = lines.length > 120 ? [...lines.slice(0, 120), `  (${lines.length - 120} more lines of it, not shown)`] : lines;
          const head = [cardLine(card), shown.length ? `  Its change:\n${shown.join('\n')}` : ''].filter(Boolean).join('\n');
          let some: Place[] = [];
          let text = '';
          const flush = () => {
            if (some.length) units.push({ card, places: some, lone: [], text: `${head}\n  Places:\n${text}` });
            some = [];
            text = '';
          };
          for (const p of [...all].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line)) {
            const next = await placesText([...some, p], true);
            if (some.length && !fits(`${head}\n${next}`)) {
              flush();
              some = [p];
              text = await placesText(some, true);
            } else {
              some.push(p);
              text = next;
            }
          }
          flush();
          if (!maybe || !card.maybe.length) continue;
          const { text: lines1, shown: lone, left } = await placeLines(map, card.maybe, card.path, card.name);
          const more = `  The same name in places that seem to belong to something else, each with its line alone (say something of one only when it may well be this one all the same, and is broken, or you cannot say):\n${lines1}`;
          const own = units.at(-1);
          if (own?.card === card && fits(`${own.text}\n${more}`)) {
            own.text += `\n${more}`;
            own.lone = lone;
          } else units.push({ card, places: [], lone, text: `${head}\n${more}` });
          if (left) skip(card, left);
        }
        return units;
      };
      const broken = new Map<Card, Array<{ p: Place; why: string; severity: string }>>();
      const unclear = new Map<Card, Array<{ p: Place; why: string }>>();
      const ask5 = async (units: Unit[], looks: number, /** a place it has no answer for */ missed: (p: Place) => void): Promise<void> => {
        // several methods share a conversation while they fit
        const batches: Unit[][] = [];
        let size = '';
        for (const u of units) {
          if (batches.length && fits(`${size}\n${u.text}`)) {
            batches.at(-1)!.push(u);
            size += `\n${u.text}`;
          } else {
            batches.push([u]);
            size = u.text;
          }
        }
        let done = 0;
        const progress = () => phase(`checking the places that use the changed methods${batches.length > 1 ? ` – ${done} of ${batches.length} done` : ''}`);
        if (batches.length) progress();
        await each(batches, async (units1) => {
          const places = units1.flatMap((u) => u.places);
          const alone = units1.some((u) => u.lone.length);
          /** answers that name a place by its line */
          const others: Array<{ card: Card; path: string; line: number; a: Record<string, unknown> }> = [];
          let unread = false;
          const r = await talk((t) => answers(t, [
            'You check the places in a project that use what a change touched; you do not change anything. For every place below: does it still work with the change?',
            looks
              ? `The change is in the code already: it is as it is now. Somebody who saw only these lines could not say it: look up what they do not show. ${READ_LITTLE}`
              : 'All there is to go by is below: the change is in the code already, it is as it is now. You have no tools here, so search for nothing and open nothing. What these lines do not say is "unsure": somebody else looks it up after you.',
            units1.map((u) => u.text).join('\n\n'),
            notesSection(host.notes()),
            `${places.length ? `Answer for every place (${places.map((p) => p.id).join(', ')})` : 'Answer'} in one \`\`\`json block at the end of your last message:\n{"places": [{"id": "U1", "answer": "fine", "why": ""}, {"id": "U2", "answer": "broken", "severity": "major", "why": "what goes wrong there, and when"}]}\nanswer is one of: fine; broken – it does not compile, or does something wrong now; unsure – these lines do not say; unrelated – it is something else with the same name.${alone ? `\nA place that is shown with its line alone goes in the list only when it may well be this one all the same, and is broken, or unsure${places.length ? '' : ' (none: an empty list)'}, like this: {"path": "...", "line": 12, "method": "${units1.find((u) => u.lone.length)!.card.id}", "answer": "unsure", "why": "what would have to be looked up"}.` : ''} ${inLanguage}`,
          ].filter(Boolean).join('\n\n'), 'places', places.map((p) => p.id), {
            take: (a) => {
              const card = units1.find((u) => u.card.id === str(a.method))?.card;
              const c = toComment({ ...a, comment: str(a.why) || '?' });
              if (card && typeof c !== 'string') others.push({ card, path: c.path, line: c.line, a });
            },
            none: () => { unread = true; },
          }), looks);
          done++;
          progress();
          if (!r.ok || unread) for (const u of units1) if (u.lone.length) skip(u.card, u.lone.length);
          if (!r.ok) {
            places.forEach(missed);
            return;
          }
          const put = (p: Place, a: Record<string, unknown>): void => {
            const said = str(a.answer).toLowerCase();
            if (said.startsWith('broken')) broken.set(p.card, [...(broken.get(p.card) ?? []), { p, why: str(a.why), severity: str(a.severity) }]);
            else if (said.startsWith('unsure')) unclear.set(p.card, [...(unclear.get(p.card) ?? []), { p, why: str(a.why) }]);
          };
          const is = (o: { card: Card; path: string; line: number }) => (p: Use & { card?: Card }) => p.path === o.path && p.line === o.line && (!p.card || p.card === o.card);
          for (const p of places) {
            const a = r.value.get(p.id) ?? others.find((o) => is(o)(p))?.a;
            if (!str(a?.answer)) missed(p);
            else put(p, a!);
          }
          // a place it knows by its line alone, or found by itself, under the method it belongs to
          const once = new Set<string>();
          for (const o of others) {
            const at = `${o.card.id} ${o.path}:${o.line}`;
            const alone1 = units1.some((u) => u.card === o.card && u.lone.some(is(o)));
            if (once.has(at) || places.some(is(o)) || (!alone1 && !str(o.a.answer).toLowerCase().startsWith('broken'))) continue;
            once.add(at);
            put(place(o.card, { path: o.path, line: o.line }), o.a);
          }
        });
      };
      /** where a comment about places of a method stands: on the method's own changed line; a method of a deleted file: on a place itself, when the change shows it */
      const standsAt = (card: Card, places: Use[]) => (card.at !== undefined ? { path: card.path, line: card.at } : places.find((p) => byPath.get(p.path)?.lines.has(p.line)));
      await ask5(await unitsOf(list, true), 0, (p) => gaps.push(`${p.path}:${p.line}: ${w.notAnswered} (${nameOf(p.card)})`));
      // (what has no line to stand on is not checked any more after this: it is looked up now, also what seems broken)
      const homeless = new Map<Card, Array<{ p: Place; why: string }>>();
      for (const all of [broken, unclear]) {
        for (const [card, l] of all) {
          if (standsAt(card, l.map(({ p }) => p))) continue;
          homeless.set(card, [...(homeless.get(card) ?? []), ...l]);
          all.delete(card);
        }
      }
      if (homeless.size) {
        // (no answer: what was said of it from its lines alone is not certain)
        await ask5(await unitsOf([...homeless].map(([card, l]) => [card, l.map(({ p }) => p)]), false), LOOKS, (p) => {
          unclear.set(p.card, [...(unclear.get(p.card) ?? []), homeless.get(p.card)!.find((x) => x.p === p)!]);
        });
      }
      if (skipped.size) gaps.push(w.places([...skipped.values()].reduce((n, x) => n + x, 0), [...skipped].map(([card, n]) => `${nameOf(card)} (${n})`).join(', ')));

      const give = (card: Card, head: string, list1: Array<{ p: Place; why: string }>, severity: string) => {
        const says = (places: Use[]) => `${head}\n${list1.filter(({ p }) => places.includes(p)).map(({ p, why }) => `- \`${p.path}:${p.line}\`${why ? ` – ${why}` : ''}`).join('\n')}`;
        const places = list1.map(({ p }) => p);
        const comment = says(places);
        const at = standsAt(card, places);
        const rc = at && toComment({ path: at.path, line: at.line, severity, comment });
        const r = rc && typeof rc !== 'string' ? take(rc, places, says) : undefined;
        if (!r?.ok && !r?.there) unplaced.push(`${nameOf(card)} (${card.path}): ${comment.replace(/\n- /g, ' ')}`);
      };
      const grave = ['blocker', 'major', 'minor', 'nit'];
      for (const [card, l] of broken) give(card, w.breaks, l, grave.find((g) => l.some((x) => x.severity === g)) ?? 'major');
      for (const [card, l] of unclear) give(card, w.maybe, l, 'minor');
    }

    // ==== 7
    /** what is said close to a finding already: by one found before it, or on the change itself (two of Kurultay's own are about two methods); nearest first */
    function near(f: Candidate): Array<Said & { id: string; there?: true }> {
      return [
        ...found.slice(0, found.indexOf(f.of ?? f)).filter((x) => !gone.some((g) => g.f === x) && !(f.places.length && x.places.length)).map((x) => ({ id: x.id, path: x.rc.path, line: x.rc.line, body: x.rc.comment })),
        ...(input.said ?? []).map((x, i) => ({ ...x, id: `S${i + 1}`, there: true as const })),
      ].filter((x) => x.path === f.rc.path && Math.abs(x.line - f.rc.line) <= CLOSE_BY).sort((a, b) => Math.abs(a.line - f.rc.line) - Math.abs(b.line - f.rc.line));
    }
    /** the method a line stands in */
    function methodAt(x: { path: string; line: number }) {
      return map.outlines.get(x.path)?.methods.filter((m) => m.start <= x.line && x.line <= m.end).sort((a, b) => b.start - a.start)[0];
    }
    /** … of those, what was asked there, in the same method (outside of one, lines close to each other have little to do with each other) */
    function asked(f: Candidate): ReturnType<typeof near> {
      const m = f.places.length ? undefined : methodAt(f.rc);
      return m ? near(f).filter((x) => x.asked && methodAt(x) === m) : [];
    }
    async function check(): Promise<void> {
      const fresh = found.filter((f) => !f.checked);
      if (!fresh.length) return;
      fresh.sort((a, b) => a.rc.path.localeCompare(b.rc.path) || a.rc.line - b.rc.line);
      // one about many places goes in several, each with the code of all of its places: one place that is fine says nothing of the others
      const due = fresh.flatMap((f): Candidate[] => (!f.says || f.places.length <= PLACES_AT_ONCE ? [f] : Array.from({ length: Math.ceil(f.places.length / PLACES_AT_ONCE) }, (_, i) => {
        const places = f.places.slice(i * PLACES_AT_ONCE, (i + 1) * PLACES_AT_ONCE);
        return { ...f, id: i ? `${f.id}.${i + 1}` : f.id, places, rc: { ...f.rc, comment: f.says!(places) }, of: f };
      })));
      /** what was said of each part of a finding so far */
      const parts1 = new Map<Candidate, Array<{ one: Candidate; v: Verdict; same?: true; mute?: true }>>();
      const text = async (f: Candidate): Promise<string> => {
        const at = new Map<string, Array<{ line: number }>>([[f.rc.path, [{ line: f.rc.line }]]]);
        for (const p of f.places) at.set(p.path, [...(at.get(p.path) ?? []), { line: p.line }]);
        const code: string[] = [];
        for (const [path, list] of at) {
          const lines = await map.read(path);
          if (lines) code.push(`${path}\n${windows(lines, list, path === f.rc.path ? 12 : 5)}`);
        }
        // (one problem in other words, close by: nobody says so unasked)
        const beside = [...new Map([...asked(f), ...near(f)].map((x) => [x.id, x])).values()].slice(0, 3);
        const asks = beside.length ? `\nClose to it: ${beside.map((x) => `${x.id} (line ${x.line}${x.there ? ', written there before' : ''}${x.answer ? `, answered: "${short(x.answer)}"` : ''}): "${short(x.body)}"`).join('; ')}. Is ${f.id} the same problem as one of them, in other words – not the same mistake at another place? Answer it for ${f.id}: "same": "${beside[0]!.id}" – the id of that one; about something else: "same": "no".` : '';
        return `${f.id}, ${f.rc.path}:${f.rc.line}: ${f.rc.comment}${f.rc.suggestion ? `\nSuggested in place of that line:\n${f.rc.suggestion}` : ''}${f.places.length > 1 ? '\n(It is wrong only when it is wrong for every place it names.)' : ''}${asks}\n${code.join('\n')}`;
      };
      const batches: Array<{ list: Candidate[]; text: string }> = [];
      for (const f of due) {
        const t = await text(f);
        const last = batches.at(-1);
        if (last && last.list.length < CHECK_AT_ONCE && fits(`${last.text}\n\n${t}`)) {
          last.list.push(f);
          last.text += `\n\n${t}`;
        } else batches.push({ list: [f], text: t });
      }
      let done = 0;
      const progress = () => phase(`checking the findings${due.length > CHECK_AT_ONCE ? ` – ${done} of ${due.length} done` : ''}`);
      progress();
      await each(batches, async (b) => {
        const r = await talk((t) => answers(t, [
          'You check the findings of a code review before its author reads them; you do not change anything. Somebody else wrote them, and some are wrong. For each one, try to refute it: read the code it speaks of, and look for the line that makes it untrue – a check before it, a caller that never passes such a value, a type that cannot be null.',
          `The change is in the files already: the code below is as it is now. ${READ_LITTLE}`,
          b.text,
          notesSection(host.notes()),
          `Before you call a finding wrong, take the very case it speaks of and follow it through the code, value by value: only when that case ends well is the finding wrong. That the code looks meant, or usual, does not make a finding wrong.`,
          `Answer for every finding (${b.list.map((f) => f.id).join(', ')}) in one \`\`\`json block at the end of your last message:\n{"findings": [{"id": "F1", "verdict": "right"}, {"id": "F2", "verdict": "wrong", "why": "...", "proof": {"path": "src/a.java", "line": 12, "code": "if (rows == null) return;"}}, {"id": "F3", "verdict": "unsure", "question": "..."}]}\nverdict is one of: right – the code shows the problem; wrong – another line of the code than the one the finding is about shows there is none: proof names that line and quotes it as it stands (code), why says in one sentence what this line does to the finding's case, with the names in it; without both a finding is not wrong; unsure – the code does not say (whether it is meant that way, what comes from outside): question asks the author what would settle it, in one sentence. The same problem as another finding of this list: "verdict": "wrong", "same": "F1". ${inLanguage}`,
        ].filter(Boolean).join('\n\n'), 'findings', b.list.map((f) => f.id)));
        done += b.list.length;
        progress();
        for (const one of b.list) {
          const f = one.of ?? one;
          const a = r.ok ? r.value.get(one.id) : undefined;
          const { there, same, mute, ...v } = await verdict(a, one, b.list, r.ok ? r.value : new Map());
          // (one that stands on the change already is not refuted: the closing word may speak of it)
          if (there) open.add(there);
          const said = [...(parts1.get(f) ?? []), { one, v, same, mute }];
          parts1.set(f, said);
          if (said.length < due.filter((x) => (x.of ?? x) === f).length) continue;
          f.checked = true;
          // what is wrong for some of its places stays for the others. (What another finding says, too, is not wrong: it
          // stays with them. A doubt counts more than no answer, and what would settle it is asked)
          const stay = said.filter((x) => x.v.kind !== 'wrong');
          const unsure1 = stay.filter((x) => x.v.kind === 'unsure');
          let all = (stay.find((x) => x.v.kind === 'right' && !x.mute) ?? unsure1.find((x) => 'question' in x.v) ?? unsure1[0] ?? stay[0])?.v ?? { kind: 'wrong' as const, why: [...new Set(said.map((x) => (x.v.kind === 'wrong' ? x.v.why : '')))].join(' ') };
          const out = said.flatMap((x) => (x.v.kind === 'wrong' && !x.same ? [{ one: x.one, why: x.v.why }] : []));
          if (all.kind !== 'wrong' && out.length) {
            f.places = f.places.filter((p) => !out.some((x) => x.one.places.includes(p)));
            f.rc = { ...f.rc, comment: f.says!(f.places) };
            all = { ...all, comment: f.rc.comment, out: out.map((x) => ({ comment: x.one.rc.comment, why: x.why })) };
          }
          if (all.kind === 'wrong') gone.push({ f, why: all.why, ...(there ? { told: true } : {}) });
          else if (all.kind === 'unsure') unsure.add(f);
          input.onVerdict(f.ref, all);
        }
      });
    }
    /** (`there`: it stands on the change already, at that place; `same`: it is wrong only because another one says it; `mute`: nobody said anything of it) */
    async function verdict(a: Record<string, unknown> | undefined, f: Candidate, list: Candidate[], all: Map<string, Record<string, unknown>>): Promise<Verdict & { there?: string; same?: true; mute?: true }> {
      const said = str(a?.verdict).toLowerCase();
      // the same as one that stays: this one goes (of several that name each other, the first stays)
      const same = str(a?.same);
      // (no answer: word for word what stands there is the same – what Kurultay wrote may be about another method)
      const before = near(f).find((x) => !x.settled && (a ? x.id === same : x.there && !f.places.length && (sameText(x.body, f.rc.comment) || sameText(afterQuestion(x.body), f.rc.comment))));
      if (before) {
        const at = `${before.path}:${before.line}`;
        return { kind: 'wrong', same: true, ...(before.there ? { why: w.there(at), there: at } : { why: w.same(at) }) };
      }
      const twin = list.find((x) => x.id === same && (x.of ?? x) !== (f.of ?? f));
      if (twin && said.startsWith('wrong') && (!str(all.get(twin.id)?.same) || found.indexOf(twin.of ?? twin) < found.indexOf(f.of ?? f))) return { kind: 'wrong', same: true, why: w.same(`${twin.rc.path}:${twin.rc.line}`) };
      if (said.startsWith('right')) return { kind: 'right' };
      const question = str(a?.question);
      // (the first of several that name each other is wrong only with a proof)
      const unsure: Verdict = twin && said.startsWith('wrong') ? { kind: 'right' } : { kind: 'unsure', ...(question ? { question } : {}) };
      // no answer that can be read (asked twice – a weak model gives no JSON): the finding stays as the review wrote it;
      // only a second look that says it is not sure makes it a question
      if (said.startsWith('unsure')) {
        // nobody is asked twice: only when the second look says that it is about something else – a weak model says nothing of it
        const all = asked(f);
        const again = all.find((x) => x.id === same) ?? (/^(no\b|none|null$|false$)/i.test(String(a!.same).trim()) ? undefined : all[0]);
        if (!again) return unsure;
        const at = `${again.path}:${again.line}`;
        return { kind: 'wrong', why: w.asked(at), ...(again.settled ? {} : { there: at }) };
      }
      if (!a || !said.startsWith('wrong')) return { kind: 'right', mute: true };
      const proof = a.proof as { path?: unknown; line?: unknown; code?: unknown } | undefined;
      const why = str(a.why);
      const path = str(proof?.path).replace(/\\/g, '/').replace(/^\.\//, '');
      const line = Number(proof?.line);
      if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.split('/').includes('..') || !Number.isInteger(line)) return unsure;
      const lines = await map.read(path);
      return lines && proves(lines, { line, code: str(proof?.code), ...(path === f.rc.path ? { of: f.rc } : {}) }, why) ? { kind: 'wrong', why } : unsure;
    }
    /** The closing word was written before the second look: when that took findings out, it is written again for those that stay. */
    async function wordAgain(): Promise<void> {
      const fresh = gone.filter((g) => !g.told);
      if (!fresh.length) return;
      made = undefined;
      const stay = found.filter((f) => !gone.some((g) => g.f === f));
      if (closer && failed.all < GIVE_UP) {
        phase('writing the closing word again');
        closed = true;
        try {
          const word = wordIn(await ask(closer.t, [
            '[Kurultay] The findings were checked once more by somebody else, and your closing word no longer fits them.',
            `Taken out, the author does not see them:\n${fresh.slice(0, 40).map(({ f, why }) => `- ${f.rc.path}:${f.rc.line} ${short(f.rc.comment)} – ${short(why)}`).join('\n')}${fresh.length > 40 ? `\n- and ${fresh.length - 40} more` : ''}`,
            stay.length ? `These stay, the author reads them beside your word:\n${stay.slice(0, 60).map((f) => `- [${f.rc.severity}${unsure.has(f) ? ', asked as a question' : ''}] ${f.rc.path}:${f.rc.line} ${short(f.rc.comment)}`).join('\n')}${stay.length > 60 ? `\n- and ${stay.length - 60} more` : ''}` : 'No new finding stays.',
            open.size ? `Found again, and written on the change before – these problems are still open, your word may say so: ${[...open].join(', ')}` : '',
            `Write the closing word again, for the change and for what stays: what the change does in a sentence or two, and what you could not check. Say nothing of what was taken out, and no number of problems. Give only the closing word: no JSON, no new finding, no word about this message. ${writeIn(language)}`,
          ].filter(Boolean).join('\n\n')));
          if (word) {
            closer.word = word;
            for (const g of fresh) g.told = true;
            return;
          }
        } catch (e) {
          if (e instanceof Stopped || signal.aborted) throw new Stopped();
          // the review is done all the same: the word is made here
        } finally {
          closed = false;
        }
      }
      // (nothing of the findings: they stand beside it, and the person may still take one out)
      made = [partWords[0], stay.length ? '' : nothing()].filter(Boolean).join('\n');
    }
  } catch (e) {
    if (e instanceof Stopped || signal.aborted) return { status: 'stopped', summary: '', gaps };
    return { status: 'failed', summary: '', error: errorMessage(e), gaps };
  }
}

const grouped = (pieces: Part['pieces']): Map<string, Part['pieces']> => {
  const out = new Map<string, Part['pieces']>();
  for (const p of pieces) out.set(p.file.path, [...(out.get(p.file.path) ?? []), p]);
  return out;
};

export type { ChangeMap };
