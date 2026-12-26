import type { App } from '../app.js';
import { git } from './local-review.js';
import type { Verdict } from './review-flow.js';

/** What the merge request review and the local review share. */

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

/** What the second look says of a finding, in the review: a wrong one goes, an unsure one is marked, what would settle it in front of it. */
export function judge<F extends { id: string; body: string; unsure?: true }>(st: { findings: F[] }, id: string, v: Verdict): void {
  if (v.kind === 'wrong') st.findings = st.findings.filter((f) => f.id !== id);
  const f = v.kind === 'unsure' ? st.findings.find((x) => x.id === id) : undefined;
  if (!f) return;
  f.unsure = true;
  if (v.kind === 'unsure' && v.question) f.body = `${v.question}\n\n${f.body}`;
}

/** A comment with the code of a suggestion that cannot take the place of its line, to be read: a plain block, not one that is applied with a click. */
export function withCode(comment: string, code: string): string {
  if (comment.includes(code.trim())) return comment;
  // a fence longer than any in the code, so the code cannot close it
  const fence = '`'.repeat(Math.max(3, ...(code.match(/`+/g) ?? []).map((x) => x.length + 1)));
  return `${comment}\n\n${fence}\n${code}\n${fence}`;
}

/** the same comment once more, by how it begins (the code `withCode` put below it does not count) */
export function sameComment(a: string, b: string): boolean {
  const start = (t: string) => t.replace(/\n\n(`{3,})\n(?:(?!\n\n```)[^])*\n\1$/, '').replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase();
  return start(a) === start(b);
}
