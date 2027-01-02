/** Small async primitives with no external dependencies. */

/**
 * Requests-per-minute limiter (sliding 60 s window). `take` resolves when one more request fits
 * and reports how long it waited. Shared by every endpoint behind the same key (a provider's
 * limit is per key, not per model).
 */
export class RateLimiter {
  private readonly stamps: number[] = [];

  constructor(readonly perMinute: number) {}

  async take(signal?: AbortSignal): Promise<number> {
    const t0 = Date.now();
    let waited = false;
    for (;;) {
      const now = Date.now();
      while (this.stamps.length && now - this.stamps[0] >= 60_000) this.stamps.shift();
      if (this.stamps.length < this.perMinute) {
        this.stamps.push(now);
        // without a wait it is 0 – not the millisecond the clock may have moved meanwhile
        return waited ? now - t0 : 0;
      }
      waited = true;
      await sleep(Math.max(50, 60_000 - (now - this.stamps[0]) + 5), signal);
    }
  }
}

export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(private capacity: number) {
    if (capacity < 1) this.capacity = 1;
  }

  get inUse(): number {
    return this.active;
  }

  get limit(): number {
    return this.capacity;
  }

  get queued(): number {
    return this.waiters.length;
  }

  setLimit(n: number): void {
    this.capacity = Math.max(1, Math.floor(n));
    this.drain();
  }

  tryAcquire(): boolean {
    if (this.active < this.capacity) {
      this.active++;
      return true;
    }
    return false;
  }

  acquire(signal?: AbortSignal): Promise<void> {
    if (this.tryAcquire()) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
      const grant = () => {
        signal?.removeEventListener('abort', onAbort);
        this.active++;
        resolve();
      };
      const onAbort = () => {
        const i = this.waiters.indexOf(grant);
        if (i >= 0) this.waiters.splice(i, 1);
        reject(signal?.reason ?? new Error('aborted'));
      };
      if (signal) {
        if (signal.aborted) return onAbort();
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.waiters.push(grant);
    });
  }

  release(): void {
    this.active = Math.max(0, this.active - 1);
    this.drain();
  }

  private drain(): void {
    while (this.active < this.capacity && this.waiters.length > 0) {
      const next = this.waiters.shift()!;
      next();
    }
  }

  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new Error('aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Wait for `p`, but no longer than until `signal` aborts: the caller goes on at once (with the signal's reason), what
 * was asked for comes to its own end unheard. For work that cannot be broken off halfway, or takes no signal.
 */
export function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('aborted'));
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        // ended in the same moment: the stop counts
        if (signal.aborted) onAbort();
        else resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e as Error);
      },
    );
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** how long a screen waits for a server or for git when there is something to show already */
export const SCREEN_MS = 1000;

/**
 * What a screen shows: `p` – or, when that takes longer than `ms`, what is `known` already; `later` is called when `p`
 * has come and is something else. (A server that did not answer held the whole screen, for as long as its request may
 * take – and with it the Stop of the work that waited for the same server.)
 */
export async function orKnown<T>(p: Promise<T>, known: T, ms: number, later: () => void): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  let late = false;
  const r = await Promise.race([p, new Promise<T>((done) => (timer = setTimeout(() => {
    late = true;
    done(known);
  }, ms)))]).finally(() => clearTimeout(timer));
  if (late) p.then((v) => void (JSON.stringify(v) !== JSON.stringify(known) && later()), () => undefined);
  return r;
}

/** A signal that aborts `ms` after `signal` does: what must not be left half done may still come to its end by then. */
export function abortLater(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const ctrl = new AbortController();
  const start = () => void setTimeout(() => ctrl.abort(signal!.reason ?? new Error('aborted')), ms).unref?.();
  if (signal?.aborted) start();
  else signal?.addEventListener('abort', start, { once: true });
  return ctrl.signal;
}

/** `doFetch` whose requests also end when `signal` aborts – beside the limits they have themselves. */
export function fetchUntil(doFetch: typeof fetch, signal: AbortSignal | undefined): typeof fetch {
  if (!signal) return doFetch;
  return (input, init) => {
    const ctrl = new AbortController();
    // (with a limit of its own the request's link to the long-lived signal is let go again)
    for (const s of [abortAfter(signal, 10 * 60_000), init?.signal]) {
      if (s?.aborted) ctrl.abort(s.reason);
      else s?.addEventListener('abort', () => ctrl.abort(s.reason), { once: true });
    }
    return doFetch(input, { ...init, signal: ctrl.signal });
  };
}

/** Run `fn` over items with bounded parallelism, preserving order of results. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

/** Like Promise.allSettled but typed for convenience. */
export async function settle<T>(promises: Promise<T>[]): Promise<Array<{ ok: true; value: T } | { ok: false; error: unknown }>> {
  const r = await Promise.allSettled(promises);
  return r.map((x) => (x.status === 'fulfilled' ? { ok: true as const, value: x.value } : { ok: false as const, error: x.reason }));
}

/**
 * A signal that aborts with `signal` or after `ms`. Not AbortSignal.any([signal, AbortSignal.timeout(ms)]): Node 20
 * holds the signals it combines weakly, and a timeout signal nothing else keeps can be collected before it fires – the
 * request then waits for its other limit (a list of models waited 30 s in place of 1.5 s). Here the timer keeps it.
 */
export function abortAfter(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const ctrl = new AbortController();
  const onAbort = () => {
    clearTimeout(timer);
    ctrl.abort(signal?.reason ?? new Error('aborted'));
  };
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort);
    ctrl.abort(new Error(`timeout after ${ms}ms`));
  }, ms);
  // as AbortSignal.timeout: it does not keep the program running (a finished request's limit is not waited out)
  timer.unref?.();
  if (signal?.aborted) {
    clearTimeout(timer);
    ctrl.abort(signal.reason);
  } else signal?.addEventListener('abort', onAbort, { once: true });
  return ctrl.signal;
}

export function withTimeout(signal: AbortSignal | undefined, ms: number): { signal: AbortSignal; dispose: () => void } {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout after ${ms}ms`)), ms);
  const onAbort = () => ctrl.abort(signal?.reason ?? new Error('aborted'));
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    },
  };
}

export function errorMessage(e: unknown): string {
  if (e instanceof Error) {
    // "fetch failed" says nothing: the reason is in its cause (a certificate, a refused connection…)
    const why = causeText((e as { cause?: unknown }).cause);
    return why && !e.message.includes(why) ? `${e.message} (${why})` : e.message;
  }
  // a thrown object (a JSON-RPC error {code, message}): its message, else what it holds
  if (e && typeof e === 'object') {
    const m = (e as { message?: unknown }).message;
    if (typeof m === 'string' && m) return m;
    try {
      return JSON.stringify(e);
    } catch {
      return String(e);
    }
  }
  return String(e);
}

function causeText(c: unknown, depth = 0): string | undefined {
  if (!c || depth > 3) return undefined;
  if (c instanceof AggregateError && c.errors.length) return causeText(c.errors[0], depth + 1);
  if (c instanceof Error) {
    const code = (c as { code?: unknown }).code;
    const inner = causeText((c as { cause?: unknown }).cause, depth + 1);
    const own = typeof code === 'string' && !c.message.includes(code) ? `${code}: ${c.message}` : c.message;
    return inner && !own.includes(inner) ? `${own} – ${inner}` : own;
  }
  return typeof c === 'string' ? c : undefined;
}

/**
 * What a connection error usually means on a company network, for the person who has to fix it.
 * undefined when the message is not a connection problem.
 */
export function networkHint(message: string): string | undefined {
  if (/CERT|certificate|self[- ]signed|issuer|ERR_SSL|SSL routines/i.test(message)) return 'the server\'s certificate is not trusted – the company certificate is missing (Windows certificate store, or NODE_EXTRA_CA_CERTS)';
  if (/ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED|getaddrinfo/i.test(message)) return 'the server name is not found – check the address (DNS, VPN)';
  if (/PROXY|TUNNEL/i.test(message)) return 'the proxy refused the connection – check the proxy settings of Windows';
  if (/ECONNREFUSED|ERR_CONNECTION_REFUSED/i.test(message)) return 'nothing answers at this address and port – is the server running, is the port right?';
  if (/ETIMEDOUT|ECONNRESET|ENETUNREACH|EHOSTUNREACH|ERR_TIMED_OUT|ERR_CONNECTION_(TIMED_OUT|RESET|CLOSED|ABORTED|FAILED)|ERR_ADDRESS_UNREACHABLE|ERR_NETWORK|timed? ?out/i.test(message)) return 'no connection – a firewall, a proxy or the VPN may be in the way';
  if (/ERR_NO_BUFFER_SPACE|ERR_ADDRESS_IN_USE/i.test(message)) return 'this computer had no free port for the connection just then – try it again';
  if (/ERR_(EMPTY_RESPONSE|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH|SOCKET_NOT_CONNECTED|HTTP2_|QUIC_)|UND_ERR_SOCKET/i.test(message)) return 'the connection was closed before the whole answer came – by the server, a proxy or the VPN';
  return undefined;
}

/**
 * A connection error as a person reads it: "Not connected – …" with what it usually means
 * (no network, the name not found, a firewall …) instead of net::ERR_… or ECONNREFUSED. Other
 * errors stay as they are.
 */
export function connectionText(message: string): string {
  if (/ERR_INTERNET_DISCONNECTED|ENETDOWN|ERR_NETWORK_IO_SUSPENDED/i.test(message)) return 'Not connected – this computer has no network connection';
  if (/ERR_NETWORK_CHANGED/i.test(message)) return 'Not connected – the network changed (VPN or Wi-Fi); the next look tries again';
  // Kurultay's own clock ran out: the server is reachable, its model did not answer in time
  const clock = /total time of ([\d.]+ m?s) exceeded|no first token within ([\d.]+ m?s)|stream silent for ([\d.]+ m?s)/.exec(message);
  if (clock) return `No answer in time – the server took the request, but the model ${clock[3] ? `stopped in the middle of its answer for ${clock[3]}` : `did not answer within ${clock[1] ?? clock[2]}`} (busy or stuck)${message.slice(clock.index + clock[0].length)}`;
  const hint = networkHint(message);
  if (hint) return `Not connected – ${hint}`;
  // a connection that failed with no cause given
  if (/connection error \([^)]*\): fetch failed\s*$|^fetch failed\s*$|socket hang up|other side closed/i.test(message)) return 'Not connected – the server does not answer (check the address, the network or the VPN)';
  return message;
}

/**
 * An HTTP error of a model server as a person reads it: what the status usually means and what to
 * do. Other messages stay as they are.
 */
export function httpText(message: string): string {
  const m = message.match(/\bHTTP (\d{3})\b/);
  if (!m) return message;
  const code = Number(m[1]);
  if (code === 401 || code === 403) return `Refused (HTTP ${code}) – the API key is wrong, expired or not allowed for this model`;
  if (code === 404) return 'Not found (HTTP 404) – check the model name and the address (often /v1 is missing or extra)';
  if (code === 429) return 'Rate limited (HTTP 429) – too many requests or the quota is used up; it works again later';
  if (code === 503 || code === 529 || /overload|capacity|queue/i.test(message)) return `Busy (HTTP ${code}) – the provider is overloaded right now; the next check tries again`;
  if (code >= 500) return `Server error (HTTP ${code}) – the model server has a problem; the next check tries again`;
  return message;
}

/**
 * Work on one thing at a time: `run(key, fn)` starts `fn` when everything asked before for the
 * same key has ended – also when that failed. Different keys do not wait for each other.
 */
export class KeyedQueue {
  private readonly tails = new Map<string, Promise<unknown>>();

  /**
   * `signal`: the caller waits no longer once it aborts – not for its turn (`fn` is not started then), and not for an
   * `fn` that runs: that one comes to its own end, and the next in the queue waits for it as before.
   */
  run<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const before = this.tails.get(key) ?? Promise.resolve();
    const go = () => {
      signal?.throwIfAborted();
      return fn();
    };
    const result = before.then(go, go);
    const tail = result.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => this.tails.get(key) === tail && this.tails.delete(key));
    return abortable(result, signal);
  }

  /**
   * The same for an `fn` that hears `signal` itself: stopped while it waits for its turn, it is not started and not waited
   * for; one that runs already is waited for – it ends by itself, and leaves nothing half done.
   */
  async turn<T>(key: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    let mine: Promise<T> | undefined;
    try {
      return await this.run(key, () => (mine = fn()), signal);
    } catch (e) {
      if (mine) return mine;
      throw e;
    }
  }

  /** keys with work running or waiting */
  get size(): number {
    return this.tails.size;
  }
}

/** f over the items, at most n at a time; once one fails no other is begun */
export async function parallel<T>(items: T[], n: number, f: (x: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    try {
      while (next < items.length) await f(items[next++]!);
    } catch (e) {
      next = items.length;
      throw e;
    }
  }));
}
