/**
 * How often an agent looks something up – searches, opens a file, or uses another tool of its own – before it answers a
 * message. Neither agent ends that by itself: in a big project a reviewer searched for an hour, now and then for the very
 * same words. Kurultay counts it in the requests, the same way for every agent: at the limit the agent is told to answer
 * with what it has; when it looks further all the same, its tools are gone from its requests, and it can only answer.
 */

interface Msg { role?: string; content?: unknown; tool_calls?: Array<{ function?: { name?: string } }> }

/** `free`: it may look; `told`: it had all there is, and is told so; `closed`: no tools go with its request; `endless`: it calls tools it does not have */
export type LookState = 'free' | 'told' | 'closed' | 'endless';

/** calls of tools that were not offered, before the turn is ended (a server that reads them out of the text all the same) */
const BESIDE = 3;

/** What an agent looked up in one conversation since the last message it was sent. */
export class LookUps {
  /** the calls the conversation had when the message came */
  private start?: number;
  /** the calls its last request had */
  private had = 0;
  /** those of this message that are gone: the conversation was shortened */
  private gone = 0;
  private toldAt?: number;
  private closedAt?: number;
  n = 0;
  /** its last request is the first that is told so */
  first = false;

  /** `most`: how often for one message; 0: it has no tools at all */
  constructor(readonly most: number) {}

  /** a new message goes to the agent */
  again(): void {
    this.start = this.toldAt = this.closedAt = undefined;
    this.gone = 0;
  }

  /** how it goes, by the messages of its next request (`own`: Kurultay's tools, which only hand something over) */
  see(messages: unknown[], own: string[]): LookState {
    const here = (messages as Msg[]).flatMap((m) => m.tool_calls ?? []).filter((c) => !own.some((name) => c.function?.name?.endsWith(name))).length;
    if (this.start === undefined) this.start = here;
    // (and the one the last answer made: no request showed it before the conversation was shortened)
    else if (here < this.had) this.gone += this.had - here + 1;
    this.had = here;
    this.n = this.gone + here - this.start;
    if (this.n < this.most) return 'free';
    this.first = !!this.most && this.toldAt === undefined;
    if (this.most) {
      this.toldAt ??= this.n;
      if (this.n === this.toldAt) return 'told';
    }
    this.closedAt ??= this.n;
    return this.n < this.closedAt + BESIDE ? 'closed' : 'endless';
  }
}

/** what the agent is told once it had all there is */
export const enough = (n: number, closed: boolean): string => `[Kurultay] You have looked things up ${n} times for this message, which is all there is time for. ${closed
  ? 'Your tools are closed now. Answer from what you have read, in the form the message asks for; what you have not handed over with a tool yet goes into the answer, as the JSON the message names for that.'
  : 'Search for nothing more and open nothing more: the next time your tools are closed. Hand over what you have found, and answer from what you have read, in the form the message asks for.'} Say what you could not check.`;

/** the messages of a request with a word of Kurultay at their end */
export function withWord(messages: unknown[], word: string): unknown[] {
  const last = (messages as Msg[]).at(-1);
  if (!last || (last.role !== 'tool' && last.role !== 'user')) return [...messages, { role: 'user', content: word }];
  return [...messages.slice(0, -1), { ...last, content: Array.isArray(last.content) ? [...last.content as unknown[], { type: 'text', text: `\n\n${word}` }] : `${String(last.content ?? '')}\n\n${word}` }];
}
