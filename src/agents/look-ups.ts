/**
 * How often an agent looks something up – searches, opens a file, or uses another tool of its own – before it answers a
 * message. Neither agent ends that by itself: in a big project a reviewer searched for an hour, now and then for the very
 * same words. Kurultay counts it, the same way for every agent: at the limit the agent is told to answer with what it
 * has; when it looks further all the same, its tools are gone from its requests, and it can only answer.
 *
 * It is counted in what the model answers, not in the requests: an agent with a small window shortens the conversation
 * again and again – after every step, when the model thinks at length –, and its requests never show more than a few.
 */

interface Msg { role?: string; content?: unknown }

/** `free`: it may look; `told`: it had all there is, and is told so; `closed`: no tools go with its request; `endless`: it calls tools it does not have */
export type LookState = 'free' | 'told' | 'closed' | 'endless';

/** calls of tools that were not offered, before the turn is ended (a server that reads them out of the text all the same) */
const BESIDE = 3;

/** What an agent looked up in one conversation – and in those of its sub-agents – since the last message it was sent. */
export class LookUps {
  /** the calls it made while it had no tools */
  private beside = 0;

  /**
   * `most`: how often for one message; 0: it has no tools at all. `guessed`: nobody set it (see `looksOf` in gateway.ts).
   * `count`: how often it was, and where it was told so – one for an agent and its sub-agents.
   */
  constructor(readonly most: number, readonly guessed = false, private readonly count: { n: number; toldAt?: number } = { n: 0 }) {}

  get n(): number {
    return this.count.n;
  }

  /** … for a sub-agent: what it looks up counts for both, but one that calls tools it does not have ends alone */
  sub(): LookUps {
    return new LookUps(this.most, false, this.count);
  }

  /** is this one of its sub-agents? */
  isSub(l: LookUps): boolean {
    return l !== this && l.count === this.count;
  }

  /** a new message goes to the agent */
  again(): void {
    this.beside = 0;
    this.count.n = 0;
    this.count.toldAt = undefined;
  }

  /** how its next request goes; `first`: it is the first that is told so */
  next(): { state: LookState; first: boolean } {
    if (this.beside >= BESIDE) return { state: 'endless', first: false };
    if (this.n < this.most) return { state: 'free', first: false };
    const first = !!this.most && this.count.toldAt === undefined;
    if (first) this.count.toldAt = this.n;
    // (what it hands over with a tool of Kurultay's meanwhile is no look-up: it keeps its tools for that)
    return { state: this.n === this.count.toldAt ? 'told' : 'closed', first };
  }

  /** the agent got an answer that calls these tools (`own`: Kurultay's, which only hand something over; `closed`: it had none) */
  called(tools: string[], own: string[], closed: boolean): void {
    const calls = tools.filter((t) => !own.some((name) => t.endsWith(name))).length;
    this.count.n += calls;
    if (closed) this.beside += calls;
  }
}

/** Reads the names of the tools a model's answer calls, as it comes. */
export class CallsIn {
  private readonly dec = new TextDecoder();
  private rest = '';
  /** by the place of a call in the answer: its id, as far as one was given with its name */
  private readonly ids = new Map<number, string>();
  readonly names: string[] = [];

  constructor(private readonly stream: boolean) {}

  feed(chunk: Uint8Array): void {
    this.rest += this.dec.decode(chunk, { stream: true });
    if (!this.stream) return;
    const lines = this.rest.split('\n');
    this.rest = lines.pop()!;
    for (const l of lines) this.line(l);
  }

  /** the answer has ended */
  end(): string[] {
    this.read(this.rest.replace(/^data:/, ''));
    this.rest = '';
    return this.names;
  }

  private line(l: string): void {
    if (l.startsWith('data:') && l.includes('"tool_calls"')) this.read(l.slice(5));
  }

  private read(json: string): void {
    type Said = { tool_calls?: Array<{ index?: number; id?: string | null; function?: { name?: string | null } } | null> | null };
    let said: Said | undefined;
    try {
      const c = (JSON.parse(json) as { choices?: Array<{ delta?: Said; message?: Said }> }).choices?.[0];
      said = c?.delta ?? c?.message;
    } catch { return; /* [DONE], or no JSON */ }
    said?.tool_calls?.forEach((c, i) => {
      const name = c?.function?.name;
      if (!name) return;
      const at = c.index ?? i;
      // (some servers name a call in every piece of it, some give every piece an id of its own – without the name –,
      // and some call everything the first one: each with its id)
      if (this.ids.has(at) && (!c.id || c.id === this.ids.get(at))) return;
      this.ids.set(at, c.id ?? '');
      this.names.push(name);
    });
  }
}

/** what the agent is told once it had all there is */
export const enough = (n: number, closed: boolean): string => `[Kurultay] You have looked things up ${n} times for this message, which is all there is time for. ${closed
  ? 'Your tools are closed now. Answer from what you have read, in the form the message asks for; what you have not handed over with a tool yet goes into the answer, as the JSON the message names for that.'
  : 'Search for nothing more and open nothing more: the next time your tools are closed. Hand over what you have found, and answer from what you have read, in the form the message asks for.'} Say what you could not check.`;

/** what an agent gets for a request when it calls tools it does not have, again and again: its turn ends */
export const endless = (n: number): string => `The agent goes on without end: it calls tools it does not have${n ? `, after it looked things up ${n} times` : ''}`;
/** did a turn end with that? */
export const isEndless = (error: string): boolean => error.includes(endless(0));

/** the messages of a request with a word of Kurultay at their end */
export function withWord(messages: unknown[], word: string): unknown[] {
  const last = (messages as Msg[]).at(-1);
  if (!last || (last.role !== 'tool' && last.role !== 'user')) return [...messages, { role: 'user', content: word }];
  return [...messages.slice(0, -1), { ...last, content: Array.isArray(last.content) ? [...last.content as unknown[], { type: 'text', text: `\n\n${word}` }] : `${String(last.content ?? '')}\n\n${word}` }];
}
