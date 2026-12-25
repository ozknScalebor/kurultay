/** Requests to a fake server that do not come back, come late, or are refused – as the test says. */
export interface Hold {
  /** how many requests it took so far */
  seen: number;
  /** `answer` with `late`: what the server did after it was answered for */
  wrote?: Promise<unknown>;
  /** let them go */
  free(): void;
}

export interface HeldFetch {
  fetch: typeof fetch;
  /**
   * The requests `which` picks. `lost`: the server did what they ask, its answer does not come. `answer`: they never
   * get to the server, this is what comes back. `late`: the server does what they ask only after that time – also when
   * nobody waits for its answer any more. Both: that is what comes back at once, and the server does it later all the same.
   */
  hold(which: (method: string, url: string) => boolean, how?: { lost?: boolean; late?: number; answer?: () => Response }): Hold;
  /** nothing is held any more */
  free(): void;
}

/** the `n`th comment written, and all after it (`only`: that one) */
export const nthPost = (n: number, only = false): ((method: string, url: string) => boolean) => {
  let i = 0;
  return (m, u) => m === 'POST' && /\/(discussions|notes)$/.test(u) && (++i, only ? i === n : i >= n);
};

export function heldFetch(): HeldFetch {
  let held: (Hold & { which: (m: string, u: string) => boolean; gate: Promise<void>; lost?: boolean; late?: number; answer?: () => Response }) | undefined;
  const wait = (gate: Promise<void>, signal: AbortSignal | null | undefined) => new Promise<void>((ok, fail) => {
    void gate.then(ok);
    if (signal?.aborted) fail(signal.reason as Error);
    signal?.addEventListener('abort', () => fail(signal.reason as Error), { once: true });
  });
  return {
    async fetch(input, init) {
      const h = held;
      if (!h?.which(init?.method ?? 'GET', String(input))) return fetch(input, init);
      h.seen++;
      if (h.answer) {
        if (h.late) h.wrote = new Promise((r) => setTimeout(r, h.late)).then(() => fetch(input, { ...init, signal: undefined }));
        return h.answer();
      }
      if (h.late) {
        const answer = new Promise((r) => setTimeout(r, h.late)).then(() => fetch(input, { ...init, signal: undefined }));
        await wait(answer.then(() => undefined), init?.signal);
        return answer;
      }
      const answer = h.lost ? await fetch(input, { ...init, signal: undefined }) : undefined;
      await wait(h.gate, init?.signal);
      return answer ?? fetch(input, init);
    },
    hold(which, how = {}) {
      let free = () => {};
      const gate = new Promise<void>((r) => (free = r));
      return (held = { which, ...how, seen: 0, gate, free });
    },
    free() {
      held?.free();
      held = undefined;
    },
  };
}
