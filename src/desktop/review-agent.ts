/**
 * A review by a bundled agent: what the merge request review and the local review hand over, and
 * how the agent's findings come back (how a review goes: review-flow.ts). The agent reads the project read-only (no edits, no
 * commands, nothing asked) and gives each finding with the `review_comment` tool of Kurultay's own
 * MCP server; an agent that has no such tool writes them as JSON at the end of its last message,
 * which is read the same way. Its last message is the closing word.
 */
import type { ReviewComment } from '../review/comment.js';
import type { ToolStep } from '../agents/driver.js';
import type { AgentId } from '../agents/specs.js';
import type { KurultayTool } from '../agents/gateway.js';
import type { KEvent } from '../util/events.js';
import type { FileDiff } from '../review/diff.js';
import type { Said, Verdict } from './review-flow.js';
import type { ReviewNow } from './review-now.js';

export interface ReviewRunRequest {
  /** the folder the agent reads (the merge request's work tree, the project) */
  root: string;
  /** how to review, then what the change is (its title, languages, what was said before) – its lines are taken from `files` */
  role: string;
  intro: string;
  files: FileDiff[];
  /** the text of a file before the change */
  before: (path: string) => Promise<string | undefined>;
  /** names the run in the gateway's events and the agent pool, e.g. review:<id> */
  label: string;
  /** `own`: one Kurultay wrote (they all begin alike); `there`: not taken, as it is said already – on the change, from before: at that place */
  onComment: (rc: ReviewComment, own?: boolean) => { ok: boolean; message: string; id?: string; there?: string | true };
  /** the comments that stand on lines already: a finding close to one of them is asked whether it says the same */
  said?: Said[];
  /** what the second look says of a finding, by the id onComment gave it */
  onVerdict: (id: string, v: Verdict) => void;
  signal: AbortSignal;
  /** the step the review is at */
  onPhase?: (text: string) => void;
  /** what the agent does now (a step that reads or searches) */
  onStep?: (text: string) => void;
  /** what the review waits for, since when (undefined: for nothing of the agent) */
  onNow?: (now: ReviewNow | undefined) => void;
  /** a model reviews without pictures of the person's notes, and why (undefined: it has them all) */
  onUnseen?: (text: string | undefined) => void;
  /** the gateway's events of the run (the usage bars) */
  onEvent?: (e: KEvent) => void;
  /** the agent to use; default: Settings › Agents › Review */
  agent?: AgentId;
  /** the model to review with (a model name); default: the best free one */
  model?: string;
  /** the person went on with another model when the review's did not answer */
  onModel?: (model: string) => void;
  /** the language of the comments and the closing word (Settings › Git › Review); default Turkish */
  language?: ReviewLanguage;
}

/** the languages a review writes in */
export const REVIEW_LANGUAGES = ['Turkish', 'English'] as const;
export type ReviewLanguage = (typeof REVIEW_LANGUAGES)[number];

/** review.language as a review writes in it: English (or İngilizce), else Turkish – the default */
export function reviewLanguage(v: unknown): ReviewLanguage {
  const t = typeof v === 'string' ? v.trim().replace(/İ/g, 'i').toLowerCase() : '';
  return /^(english|ingilizce|en)\b/.test(t) ? 'English' : 'Turkish';
}

/** how a review writes: in its language, the terms of the trade as developers say them */
export const writeIn = (language: ReviewLanguage, what = 'every comment and the closing word'): string =>
  `Write ${what} in ${language}. Code, identifiers, file names and technical terms stay as they are${language === 'English' ? '.' : ': do not translate established software terms – null check, race condition, memory leak, overflow, deadlock, thread, callback, exception, buffer, cache, commit, merge, refactoring, severity names … – write them in English inside the sentence.'}`;

/** the closing word of a review whose agent found nothing and said nothing more */
export const NO_FINDINGS: Record<ReviewLanguage, string> = {
  Turkish: 'Bulgu yok: değişiklik sağlam görünüyor.',
  English: 'No findings: the change looks sound.',
};

export interface ReviewRunResult {
  summary: string;
  status: 'done' | 'failed' | 'stopped';
  model?: string;
  error?: string;
  steps: number;
  /** what was not looked at, and why */
  gaps?: string[];
  /** the agent that reviewed, as it names itself */
  agent?: string;
}

export type ReviewRunner = (r: ReviewRunRequest) => Promise<ReviewRunResult>;

const SEVERITIES: ReviewComment['severity'][] = ['blocker', 'major', 'minor', 'nit'];

/** what a finding says: not every model names it as it was told to */
export const textOf = (a: Record<string, unknown>): string =>
  [a.comment, a.body, a.message, a.description, a.issue, a.text].map((t) => (typeof t === 'string' ? t.trim() : '')).find(Boolean) ?? '';

/** a finding as an agent gives it – the tool's arguments or one item of the JSON at the end – or why it is not one */
export function toComment(a: Record<string, unknown>): ReviewComment | string {
  const path = (typeof a.path === 'string' ? a.path : typeof a.file === 'string' ? a.file : '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const line = Number(a.line);
  const comment = textOf(a);
  const sev = String(a.severity ?? '').trim().toLowerCase() as ReviewComment['severity'];
  if (!path) return 'path: give the file of the change the comment is on';
  if (!Number.isInteger(line) || line < 1) return 'line: give the line number in the new version of the file (a whole number from 1)';
  if (!comment) return 'comment: say what goes wrong and what to do instead';
  const given = typeof a.suggestion === 'string' && a.suggestion.trim() ? a.suggestion.replace(/\s+$/, '') : undefined;
  // (written as a block of Markdown, its fences are not of the file)
  const block = given && !/\.(md|markdown|mdx)$/i.test(path) ? /^\s*(```+|~~~+)[\w+#.:-]*[ \t]*\r?\n(?:([^]*?)\r?\n)?[ \t]*\1$/.exec(given) : undefined;
  const suggestion = block ? block[2] : given;
  return { path, line, severity: SEVERITIES.includes(sev) ? sev : 'minor', comment, ...(suggestion ? { suggestion } : {}) };
}

/** the review_comment tool of Kurultay's MCP server for one review */
export function reviewTool(onComment: ReviewRunRequest['onComment'], counted?: { n: number }): KurultayTool {
  return {
    name: 'review_comment',
    description: 'Record one review finding on a changed line of the change under review. Call it once per real problem, as soon as you are sure of it.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'the file, relative to the project folder, as the change names it' },
        line: { type: 'integer', description: 'the line number in front of the diff line (the file as it is after the change)' },
        severity: { type: 'string', enum: SEVERITIES, description: 'blocker: must not be merged; major: a real bug or risk; minor: worth fixing; nit: small' },
        comment: { type: 'string', description: 'what is wrong and why, for the author' },
        suggestion: { type: 'string', description: 'optional, only when the fix is short and certain: the text that takes the place of that ONE line, with its indentation – a fix that only adds lines has that line in it, too. Every other line of the file stays, so do not repeat or rewrite the lines after it: when they must change too, say it in the comment and give no suggestion' },
      },
      required: ['path', 'line', 'severity', 'comment'],
    },
    call: (args) => {
      const c = toComment(args);
      if (typeof c === 'string') return { ok: false, text: c };
      const r = onComment(c);
      if (r.ok && counted) counted.n++;
      return { ok: r.ok, text: r.message };
    },
  };
}

/**
 * The closing word of an agent: what it wrote after the last step it started. An update of a step
 * that ran earlier (an agent reports a step finished after its text) does not erase it.
 */
export class ClosingWord {
  text = '';
  private readonly steps = new Set<string>();
  /** true when the event starts a step not seen before */
  on(e: { type: string; text?: string; step?: { id: string } }): boolean {
    if (e.type === 'text') this.text += e.text ?? '';
    if (e.type !== 'tool' || !e.step || this.steps.has(e.step.id)) return false;
    this.steps.add(e.step.id);
    this.text = '';
    return true;
  }
}

/**
 * A step of the reviewer as its progress shows it: what it reads or searches for, a file as the project names it.
 * Undefined while the agent has said no more than the tool ("read") – which file it is comes with a later word of the
 * same step; one that ends without it is shown as it is.
 */
export function stepLine(step: Pick<ToolStep, 'title' | 'kind' | 'status' | 'paths' | 'input'>, root: string): string | undefined {
  const slashes = (p: string) => p.replace(/\\/g, '/');
  const top = slashes(root).replace(/\/+$/, '');
  const files = [...new Set(step.paths.map(slashes).map((p) => (p.toLowerCase() === top.toLowerCase() ? '.' : p.toLowerCase().startsWith(`${top.toLowerCase()}/`) ? p.slice(top.length + 1) : p)))];
  const title = step.title.split('\n')[0]!.trim();
  if (step.kind === 'read' && files.length) return `read ${files.join(', ')}`;
  const input = (step.input && typeof step.input === 'object' ? step.input : {}) as Record<string, unknown>;
  const words = [input.pattern, input.query].find((x): x is string => typeof x === 'string' && !!x.trim());
  if (step.kind === 'search' && words) return `search ${words.trim()}`;
  return /^[\w-]*$/.test(title) && step.status !== 'completed' && step.status !== 'failed' ? undefined : title || undefined;
}

/** what Kurultay asks a reviewer that ended its turn with neither a word nor a finding (once) */
export const REVIEW_NUDGE = '[Kurultay] Your turn ended without a review: no finding and no closing word. Give your findings now as told above (the review_comment tool, or the JSON block), and end with your closing word – if you found nothing to comment on, say so in one or two sentences and give an empty JSON array.';

/** the nudge in the review's language: the comments and the closing word it asks for are written in it */
export const reviewNudge = (language: ReviewLanguage = 'Turkish'): string => `${REVIEW_NUDGE} ${writeIn(language)}`;

/**
 * What a message says beside the JSON in it. An agent told to end with the findings and to close with a word does it in
 * either order, and a weak model says the word both before and after them: what stands after the JSON is its last word,
 * the two are not put together. (A few words after it – "that is all" – are none.)
 */
export function wordsBeside(before: string, after: string): string {
  const last = after.trim();
  return (last.match(/\p{L}{2,}/gu) ?? []).length > 3 ? last : [before.trim(), last].filter(Boolean).join('\n\n');
}

/** the findings an agent wrote as JSON at the end of its message, and the message without them; `listed`: it gave a list (an empty one says: nothing found) */
export function findingsInText(text: string): { findings: Array<Record<string, unknown>>; rest: string; listed: boolean } {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b[1]) as unknown;
      const arr = Array.isArray(v) ? v : Array.isArray((v as { findings?: unknown })?.findings) ? (v as { findings: unknown[] }).findings : undefined;
      if (!arr) continue;
      return { findings: arr.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object'), rest: wordsBeside(text.slice(0, b.index), text.slice((b.index ?? 0) + b[0].length)), listed: true };
    } catch {
      // not the findings: an example in the text
    }
  }
  return { findings: [], rest: text.trim(), listed: false };
}
