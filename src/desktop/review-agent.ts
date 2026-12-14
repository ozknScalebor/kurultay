/**
 * A review by a bundled agent: what the merge request review and the local review hand over, and
 * how the agent's findings come back. The agent reads the project read-only (no edits, no
 * commands, nothing asked) and gives each finding with the `review_comment` tool of Kurultay's own
 * MCP server; an agent that has no such tool writes them as JSON at the end of its last message,
 * which is read the same way. Its last message is the closing word.
 */
import type { ReviewComment } from '../review/comment.js';
import type { AgentId } from '../agents/specs.js';
import type { KurultayTool } from '../agents/gateway.js';
import type { KEvent } from '../util/events.js';

export interface ReviewRunRequest {
  /** the folder the agent reads (the merge request's work tree, the project) */
  root: string;
  /** how to review, then what to review */
  role: string;
  task: string;
  /** names the run in the gateway's events and the agent pool, e.g. review:<id> */
  label: string;
  onComment: (rc: ReviewComment) => { ok: boolean; message: string };
  signal: AbortSignal;
  /** what the agent does now (a step that reads or searches) */
  onStep?: (text: string) => void;
  /** the gateway's events of the run (the usage bars) */
  onEvent?: (e: KEvent) => void;
  /** the agent to use; default: Settings › Agents › Review */
  agent?: AgentId;
  /** the model to review with (a model name); default: the best free one */
  model?: string;
  /** the language of the comments and the closing word (Settings › GitLab › Review); default Turkish */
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
  /** the agent that reviewed, as it names itself */
  agent?: string;
}

export type ReviewRunner = (r: ReviewRunRequest) => Promise<ReviewRunResult>;

const SEVERITIES: ReviewComment['severity'][] = ['blocker', 'major', 'minor', 'nit'];

/** a finding as an agent gives it – the tool's arguments or one item of the JSON at the end – or why it is not one */
export function toComment(a: Record<string, unknown>): ReviewComment | string {
  const path = (typeof a.path === 'string' ? a.path : typeof a.file === 'string' ? a.file : '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const line = Number(a.line);
  const comment = String(a.comment ?? a.body ?? '').trim();
  const sev = String(a.severity ?? '').trim().toLowerCase() as ReviewComment['severity'];
  if (!path) return 'path: give the file of the change the comment is on';
  if (!Number.isInteger(line) || line < 1) return 'line: give the line number in the new version of the file (a whole number from 1)';
  if (!comment) return 'comment: say what goes wrong and what to do instead';
  const suggestion = typeof a.suggestion === 'string' && a.suggestion.trim() ? a.suggestion.replace(/\s+$/, '') : undefined;
  return { path, line, severity: SEVERITIES.includes(sev) ? sev : 'minor', comment, ...(suggestion ? { suggestion } : {}) };
}

/** the review_comment tool of Kurultay's MCP server for one review */
export function reviewTool(onComment: ReviewRunRequest['onComment'], counted: { n: number }): KurultayTool {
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
        suggestion: { type: 'string', description: 'optional: the corrected text of that line (or the lines that replace it), only when the fix is short and certain' },
      },
      required: ['path', 'line', 'severity', 'comment'],
    },
    call: (args) => {
      const c = toComment(args);
      if (typeof c === 'string') return { ok: false, text: c };
      const r = onComment(c);
      if (r.ok) counted.n++;
      return { ok: r.ok, text: r.message };
    },
  };
}

/** how the agent gives its findings: the tool, or JSON when it has no such tool */
export const REVIEW_PROTOCOL = `How to give the findings:
- Record each finding with the review_comment tool of the "kurultay" MCP server (its name may read kurultay_review_comment or similar): path, line, severity (blocker, major, minor, nit), comment, and a suggestion only when the fix is short and certain.
- If you have no such tool, end your last message with the findings as a JSON array in a \`\`\`json block: [{"path": "...", "line": 12, "severity": "major", "comment": "...", "suggestion": "..."}] – an empty array when there are none.
- Your last message, apart from that JSON, is the closing word the author reads: what the change does in a sentence or two, whether you found it sound, the most important problems (not all of them again), and what you could not check.
- You only read here: do not try to change files or run commands – they are refused.`;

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

/** what Kurultay asks a reviewer that ended its turn with neither a word nor a finding (once) */
export const REVIEW_NUDGE = '[Kurultay] Your turn ended without a review: no finding and no closing word. Give your findings now as told above (the review_comment tool, or the JSON block), and end with your closing word – if you found nothing to comment on, say so in one or two sentences and give an empty JSON array.';

/** the nudge in the review's language: the comments and the closing word it asks for are written in it */
export const reviewNudge = (language: ReviewLanguage = 'Turkish'): string => `${REVIEW_NUDGE} Write every comment and the closing word in ${language}.`;

/** the findings an agent wrote as JSON at the end of its message, and the message without them; `listed`: it gave a list (an empty one says: nothing found) */
export function findingsInText(text: string): { findings: Array<Record<string, unknown>>; rest: string; listed: boolean } {
  const blocks = [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/g)];
  for (const b of blocks.reverse()) {
    try {
      const v = JSON.parse(b[1]) as unknown;
      const arr = Array.isArray(v) ? v : Array.isArray((v as { findings?: unknown })?.findings) ? (v as { findings: unknown[] }).findings : undefined;
      if (!arr) continue;
      return { findings: arr.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object'), rest: (text.slice(0, b.index) + text.slice((b.index ?? 0) + b[0].length)).trim(), listed: true };
    } catch {
      // not the findings: an example in the text
    }
  }
  return { findings: [], rest: text.trim(), listed: false };
}
