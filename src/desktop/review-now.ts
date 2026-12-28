/** What a review waits for at the moment, and since when: shown under its log, which says only what the agent looked up. */
export interface ReviewNow {
  what: string;
  /** since when (ISO) */
  at: string;
}

export const WAITS = {
  start: 'Starting the agent',
  open: 'Opening a conversation',
  /** the request is with the model's server, and nothing came back yet: it reads, or has other work */
  model: 'Waiting for the model',
  think: 'Thinking',
  write: 'Writing',
  look: 'Looking things up',
  /** the request is not with the model yet (gateway.ts, llm.wait) */
  paused: 'Waiting: the model did not answer before and is paused',
  busy: 'Waiting: the model\'s server has all the requests it takes',
} as const;

/**
 * What each open conversation of a review waits for. Two go on at a time: the one that waits longest is told – it says
 * where the time goes, and which one is stuck.
 */
export class ReviewWaits {
  private readonly of = new Map<string, { what: string; at: number }>();
  private told?: { what: string; at: number };
  private over = false;

  constructor(private readonly tell: (now: ReviewNow | undefined) => void) {}

  /** `anew`: the same once more counts from now (the next request) */
  set(talk: string, what: string, anew = false): void {
    if (this.of.get(talk)?.what === what && !anew) return;
    this.of.set(talk, { what, at: Date.now() });
    this.say();
  }

  is(talk: string): string | undefined {
    return this.of.get(talk)?.what;
  }

  end(talk: string): void {
    if (this.of.delete(talk)) this.say();
  }

  /** the review ended: what a conversation does that is still being closed is told to nobody */
  close(): void {
    this.of.clear();
    this.say();
    this.over = true;
  }

  private say(): void {
    if (this.over) return;
    const now = [...this.of.values()].reduce<{ what: string; at: number } | undefined>((a, b) => (a && a.at <= b.at ? a : b), undefined);
    if (now === this.told) return;
    this.told = now;
    this.tell(now && { what: now.what, at: new Date(now.at).toISOString() });
  }
}
