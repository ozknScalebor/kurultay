import { readFileSync } from 'node:fs';
import type { App } from '../app.js';
import { fitted, sameLine, type ReviewComment } from '../review/comment.js';
import { onlyWith, type FixAt } from '../review/still-needed.js';
import { decodeText } from '../util/encoding.js';
import { git } from './local-review.js';
import { afterQuestion, sameText, type Verdict } from './review-flow.js';

/** What the merge request review and the local review share. */

/** the text of a file; undefined: it is not there */
export const fileText = (file: string): string | undefined => {
  try {
    return decodeText(readFileSync(file)).text;
  } catch {
    return undefined;
  }
};

/** the text of a file at a commit; undefined: it was not there */
export const textBefore = (root: string, commit: string, signal: AbortSignal) => async (path: string): Promise<string | undefined> => {
  const r = await git(root, ['show', `${commit}:${path}`], {}, signal);
  // (ended by the stop: not "it was not there")
  signal.throwIfAborted();
  return r.code === 0 ? r.stdout : undefined;
};

/** How many characters of review rules a conversation is given: a part of the smallest window among the models that may do the work. */
export function rulesBudget(app: App): number {
  const windows = app.router.list().filter((h) => h.caps.reachable).map((h) => h.caps.contextWindow || 32_000);
  const smallest = windows.length ? Math.min(...windows) : 32_000;
  return Math.max(6000, Math.min(96_000, Math.floor(smallest * 0.45)));
}

/** A finding the second look took out: shown with the review, never published. */
export interface LeftOut {
  path: string;
  line: number;
  severity: ReviewComment['severity'];
  body: string;
  /** what makes it wrong */
  why: string;
}

/** What the second look says of a finding, in the review: a wrong one is left out (with the reason, for the person to see), an unsure one is marked, what would settle it in front of it. Gives back the one that is left out. */
export function judge<F extends Omit<LeftOut, 'why'> & { id: string; unsure?: true }>(st: { findings: F[]; leftOut?: LeftOut[] }, id: string, v: Verdict): F | undefined {
  const f = st.findings.find((x) => x.id === id);
  if (!f) return undefined;
  if (v.kind !== 'wrong') {
    if (v.comment) f.body = v.comment;
    // (some of its places are fine: the person sees which, and why)
    if (v.out) st.leftOut = [...(st.leftOut ?? []), ...v.out.map((o) => ({ path: f.path, line: f.line, severity: f.severity, body: o.comment, why: o.why }))];
  }
  if (v.kind === 'right') return undefined;
  if (v.kind === 'wrong') {
    st.findings = st.findings.filter((x) => x !== f);
    st.leftOut = [...(st.leftOut ?? []), { path: f.path, line: f.line, severity: f.severity, body: f.body, why: v.why }];
    return f;
  }
  f.unsure = true;
  if (v.question) f.body = `${v.question}\n\n${f.body}`;
  return undefined;
}

/** A comment with the code of a suggestion that cannot take the place of its line, to be read: a plain block, not one that is applied with a click. */
export function withCode(comment: string, code: string): string {
  if (comment.includes(code.trim())) return comment;
  // a fence longer than any in the code, so the code cannot close it
  const fence = '`'.repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map((x) => x.length + 1)));
  return `${comment}\n\n${fence}\n${code}\n${fence}`;
}

/** the code `withCode` put below a comment */
const CODE_BELOW = /\n\n(`{3,})\n(?:(?!\n\n```)[^])*\n\1$/;
/** A comment without the code of its suggestion, when it is given `again` with none (undefined: it has no such code – what `again` has, too, is its own). */
export function withoutCode(comment: string, again: string): string | undefined {
  const bare = comment.replace(CODE_BELOW, '');
  return comment !== bare && comment !== again && (bare.endsWith(again) || !CODE_BELOW.test(again)) ? bare : undefined;
}

/** The suggestions of a review that were left out, by their files. */
export type Gone = Array<FixAt & { path: string }>;
interface Fixed { path: string; line: number; body: string; suggestion?: string }
/** the name a suggestion needs of one that was left out – unless another one that stays gives it, too */
const missing = (f: Gone[number], from: FixAt, findings: Fixed[], file: string): string | undefined => {
  const name = onlyWith(f, from, file, f.path);
  return name && findings.some((x) => x.suggestion && x.path === f.path && onlyWith(f, { line: x.line, fix: x.suggestion }, file, f.path) === name) ? undefined : name;
};

/** A suggestion was left out: those of the same file that use a name only it gives go, too – their code stays in the comments. Gives back their lines. */
export function goWith(it: Gone[number], gone: Gone, findings: Fixed[], file: string | undefined): number[] {
  const lines: number[] = [];
  gone.push(it);
  if (file !== undefined) {
    for (let i = gone.length - 1; i < gone.length; i++) {
      for (const f of findings) {
        if (!f.suggestion || f.path !== it.path || !missing({ path: f.path, line: f.line, fix: f.suggestion }, gone[i]!, findings, file)) continue;
        gone.push({ path: f.path, line: f.line, fix: f.suggestion });
        lines.push(f.line);
        f.body = withCode(f.body, f.suggestion);
        delete f.suggestion;
      }
    }
  }
  return lines;
}

/**
 * What became of a comment's suggestion, beside the others of its review: each one is applied by itself, so one that needs
 * what a left-out one would have given is left out as well, whichever of them came first. `also`: what the reviewer is told of those.
 */
export function together(is: { suggestion?: string; without?: string }, it: Gone[number], gone: Gone, findings: Fixed[], file: string | undefined): { suggestion?: string; without?: string; also: string } {
  if (!is.without && !is.suggestion) return { also: '' };
  let without = is.without;
  if (is.suggestion) {
    const own = { ...it, fix: is.suggestion };
    for (const g of gone) {
      const name = !without && g.path === it.path && file !== undefined ? missing(own, g, findings, file) : undefined;
      if (name) without = `it uses ${name}, which only the suggestion for line ${g.line} brings in, and that one was left out – give the same comment once more, with a suggestion that works by itself, or with none`;
    }
    if (!without) {
      // (another one for its line that was left out before does not count any more)
      gone.splice(0, gone.length, ...gone.filter((g) => g.path !== it.path || g.line !== it.line));
      return { ...is, also: '' };
    }
  }
  // (its line has one that can be taken: that one counts)
  const lines = findings.some((f) => f.path === it.path && f.line === it.line && f.suggestion) ? [] : goWith(it, gone, findings, file);
  return { without, also: lines.length ? ` So ${lines.length > 1 ? 'were those for lines' : 'was the one for line'} ${lines.join(', ')}: only this one brings in a name that is used there.` : '' };
}

/** A finding kept by an earlier Kurultay may offer a fix that would break the file (`file`: its text), or take away what its line (`text`) does: its code goes into the comment. */
export function refit(f: { path: string; line: number; body: string; suggestion?: string }, text: string | undefined, file?: string): void {
  if (!f.suggestion || text === undefined || 'fix' in fitted(f.suggestion, { line: f.line, text }, f.path, file)) return;
  if (!sameLine(f.suggestion, text)) f.body = withCode(f.body, f.suggestion);
  delete f.suggestion;
}

/** the same comment once more, by how it begins (the code `withCode` put below it does not count) */
export function sameComment(a: string, b: string): boolean {
  const start = (t: string) => t.replace(CODE_BELOW, '').replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase();
  return start(a) === start(b);
}

interface Placed { path: string; line: number; body: string }
/**
 * The same comment on the same line once more (some lines away it may be the same mistake at another place: the second
 * look says so). `own`: one Kurultay wrote – they all begin alike, what they say comes after that.
 */
export const repeated = <T extends Placed>(all: readonly T[], x: Placed, own = false): T | undefined =>
  all.find((y) => y.path === x.path && y.line === x.line && (own ? sameText(y.body, x.body) : sameComment(y.body, x.body) || sameComment(afterQuestion(y.body), x.body)));
