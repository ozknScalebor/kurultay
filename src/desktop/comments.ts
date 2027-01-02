/**
 * What the person writes beside the agent's work and hands back to it as one message: comments on
 * lines of a change (View diff). (A plan is answered in the conversation: what should change in it is
 * written in the message box.)
 */

import { endedWithIt } from '../agents/answer.js';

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

/** told to an agent that ended its turn at a step the person rejected, without a word about it */
export const refusedTell = (what: string, beside: string[] = []): string => `[Kurultay] I rejected \`${what}\` and you stopped there. Do not try it again. In one or two sentences, in the language of my earlier messages, tell me what you could not do because of it and what I can do instead.${endedWithIt(beside)}`;

/** … and to one that ended a turn in which it only reads at something else it wanted to do: nobody was asked about it */
export const readsTell = (what: string, beside: string[] = []): string => `[Kurultay] \`${what}\` was not done: in this turn you only read – nothing is changed, and no command is run that does more than look. Do not try it again. Go on with my message without it and answer it, from what you read.${endedWithIt(beside)}`;

/** with a message a button wrote (in English): the agent goes on in the language of the conversation, not of the button */
export const SAME_LANGUAGE = '[Kurultay] The message below was written by a button of the app: answer in the language of my earlier messages, not in the language of the button.';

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
