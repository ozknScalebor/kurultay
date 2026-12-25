import { titleOf } from '../attachments/store.js';
import { tellAgain } from '../attachments/tell.js';
import { estimateTokens, truncateTokens } from '../util/text.js';

/** What a turn of a session left for the turns after it (the part of a desktop Turn this reads). */
export interface HistoryTurn {
  text: string;
  mode: 'task' | 'question' | 'plan';
  /** the files that came with the answers to the agent's questions, as marks */
  answered?: string[];
  /** the answer of a question, the plan of a plan, the agent's own report of a task */
  answer?: string;
  implemented?: boolean;
  result?: { status: string; files: Array<{ path: string; added: number; removed: number }>; verify?: string; applied?: boolean; error?: string; discarded?: { kept: string[] } };
}

const MODE = { question: 'Ask', plan: 'Plan', task: 'Task' } as const;

/** How a turn ended, in one line: what changed and whether the project has it. */
function outcome(t: HistoryTurn): string {
  const r = t.result;
  if (!r) return 'still running';
  if (t.mode === 'question') return r.error ? `not answered (${r.error})` : 'answered';
  if (t.mode === 'plan') return r.error ? `no plan (${r.error})` : `planned${t.implemented ? ', then implemented as a task' : ', not implemented'}`;
  const files = r.files.length ? `${r.files.length} file(s) changed: ${r.files.map((f) => `${f.path} +${f.added}/-${f.removed}`).join(', ')}` : 'no file changed';
  // a change that was discarded is not in the project: whoever reads the files now will not see it
  const kept = r.discarded?.kept ?? [];
  const where = !r.files.length
    ? ''
    : r.discarded
      ? ` – DISCARDED by the user afterwards: these files are back as they were before this turn, the change is NOT in the project${kept.length ? ` (except ${kept.join(', ')}: the user had edited ${kept.length === 1 ? 'it' : 'them'} and kept ${kept.length === 1 ? 'it' : 'them'} as ${kept.length === 1 ? 'it is' : 'they are'})` : ''}. Do not build on it; if it is wanted again it has to be made again`
      : r.applied
        ? ' – the change is in the project folder'
        : ' – NOT in the project: the folder does not have this change';
  return `${r.status}${r.error ? ` (${r.error})` : ''}; ${files}${where}${r.verify ? `; build/tests: ${r.verify}` : ''}`;
}

/** A turn in full: the request, how it ended, and its answer, plan or report. */
function full(t: HistoryTurn, n: number, answerTokens: number): string {
  const label = t.mode === 'question' ? 'Answer' : t.mode === 'plan' ? 'The plan' : "The agent's report";
  const answer = t.answer?.trim() ? `\n${label}:\n${truncateTokens(t.answer.trim(), answerTokens)}` : '';
  const later = t.answered?.length ? `\nGiven with the answer to a question of the agent: ${t.answered.map(tellAgain).join(' ')}` : '';
  return `## ${n}. ${MODE[t.mode]}: ${truncateTokens(tellAgain(t.text.trim()), 800)}${later}\nResult: ${outcome(t)}${answer}`;
}

/** A turn in one line (an older one, when the budget is spent on the newer ones). */
function short(t: HistoryTurn, n: number): string {
  const first = titleOf(t.text).trim().split('\n')[0].slice(0, 160);
  // a discarded change says so first: the line is cut, and that is the part that must not be lost
  const r = t.result;
  const gone = t.mode === 'task' && r?.discarded && r.files.length ? `${r.status}; DISCARDED by the user afterwards – not in the project; it had changed ${r.files.map((f) => f.path).join(', ')}` : undefined;
  return `- ${n}. ${MODE[t.mode]}: ${first} → ${(gone ?? outcome(t)).slice(0, 240)}`;
}

/**
 * What happened earlier in a session, for its next turn – the same for Ask, Plan and Task, so a
 * question can follow up on a change and a task can do what an answer proposed ("bunu yap").
 * The newest turns come in full (request, outcome, answer / plan / report); older ones shrink to a
 * line when the budget runs out. '' for the first turn.
 */
export function sessionHistory(turns: HistoryTurn[], budgetTokens: number): string {
  const done = turns.filter((t) => t.result || t.answer);
  if (!done.length) return '';
  const parts: string[] = [];
  let left = Math.max(400, budgetTokens);
  // newest first: the turn just before is what "this", "the plan", "your change" point at
  for (let i = done.length - 1; i >= 0; i--) {
    const t = done[i];
    const n = i + 1;
    const newest = i === done.length - 1;
    // the newest turn may take most of the budget; the others share what is left
    const cap = Math.floor(left * (newest ? 0.7 : 0.5));
    const block = cap >= 300 ? full(t, n, cap - 200) : short(t, n);
    const cost = estimateTokens(block);
    if (cost > left) {
      if (parts.length) break;
    }
    parts.unshift(block);
    left -= cost;
    if (left < 60) break;
  }
  const dropped = done.length - parts.length;
  return `${dropped > 0 ? `(${dropped} earlier turn(s) not shown)\n` : ''}${parts.join('\n\n')}`;
}

const NOW = '\n\nNow:\n';

/** A request with what was done before it in the same session (the agent sees both). */
export function withHistory(history: string[], request: string): string {
  // the marker that starts the request must not appear in what came before it
  return history.length ? `Earlier in this session:\n${history.join('\n').replaceAll(NOW, '\n\nNow (then):\n')}${NOW}${request}` : request;
}
