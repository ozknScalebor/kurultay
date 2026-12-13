/**
 * What the person writes beside the agent's work and hands back to it as one message: comments on
 * the steps of a plan, and comments on lines of a change (View diff).
 */

export interface PlanComment {
  /** the step's number in the plan */
  step: number;
  /** the step as the plan says it (what the comment is about) */
  stepText: string;
  text: string;
}

export interface DiffComment {
  /** the turn whose changes were looked at */
  turn: string;
  path: string;
  line: number;
  /** a line of the file after the change (new), or one the change removed (old) */
  side: 'new' | 'old';
  /** the line's code, as the diff shows it */
  code: string;
  text: string;
}

const quote = (s: string, max = 160) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};

/** The comments on a plan's steps in step order, one paragraph each. */
function planList(comments: PlanComment[]): string {
  return [...comments].sort((a, b) => a.step - b.step).map((c) => `Step ${c.step} (“${quote(c.stepText)}”): ${c.text.trim()}`).join('\n\n');
}

/**
 * The message a plan's buttons send: *Revise the plan* asks for the plan again with the comments
 * and no change; *Do it* asks for the work, with the comments when there are some.
 */
/** with a message a button wrote (in English): the agent goes on in the language of the conversation, not of the button */
/** told to an agent that ended its turn at a step the person rejected, without a word about it */
export const refusedTell = (what: string): string => `[Kurultay] I rejected \`${what}\` and you stopped there. Do not try it again. In one or two sentences, in the language of my earlier messages, tell me what you could not do because of it and what I can do instead.`;

export const SAME_LANGUAGE = '[Kurultay] The message below was written by a button of the app: answer in the language of my earlier messages, not in the language of the button.';

export function planMessage(action: 'revise' | 'do', comments: PlanComment[]): string {
  if (action === 'revise') {
    if (!comments.length) throw new Error('write a comment on a step first');
    return `Revise your plan with my comments on its steps. Change no files yet – answer with the whole revised plan as a numbered list.\n\n${planList(comments)}`;
  }
  return comments.length ? `Do the plan, with my comments on its steps:\n\n${planList(comments)}` : 'Do the plan.';
}

/** The comments on lines of a change as one message to the agent, file by file and line by line. */
export function diffCommentsMessage(comments: DiffComment[]): string {
  if (!comments.length) throw new Error('no comment to send');
  const byFile = new Map<string, DiffComment[]>();
  for (const c of comments) byFile.set(c.path, [...(byFile.get(c.path) ?? []), c]);
  const parts = [...byFile].map(([path, cs]) =>
    [`${path}:`, ...[...cs].sort((a, b) => a.line - b.line || (a.side === b.side ? 0 : a.side === 'old' ? -1 : 1)).map((c) => `- ${c.side === 'old' ? `removed line ${c.line}` : `line ${c.line}`}${c.code.trim() ? ` \`${quote(c.code, 120).replace(/`/g, "'")}\`` : ''}: ${c.text.trim()}`)].join('\n'),
  );
  return `My comments on your changes (from View diff) – change the code as they ask; where a comment needs no change, say why:\n\n${parts.join('\n\n')}`;
}
