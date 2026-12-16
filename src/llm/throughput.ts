/**
 * How many tokens each model is producing right now, over all requests of this process: every
 * streamed piece counts as a token (servers send about one per chunk), an answer that came in one
 * piece counts its completion tokens. The desktop app compares it with the model's measured speed.
 */

const BUCKET_MS = 500;
const KEEP = 20;

const meters = new Map<string, Array<{ at: number; n: number }>>();

/**
 * `n` tokens of a model, made by `now`. An answer that came in one piece (not streamed) was made over
 * the whole request: `spanMs` spreads it over that time – counted at once, a long answer looked like a
 * burst of thousands of tokens a second, and the app took that as the model's highest speed, beside
 * which its real speed showed as almost nothing.
 */
export function recordTokens(model: string, n = 1, now = Date.now(), spanMs = 0): void {
  if (!model || !(n > 0)) return;
  if (spanMs > BUCKET_MS) {
    const from = now - spanMs;
    for (let t = Math.floor(from / BUCKET_MS) * BUCKET_MS; t <= now; t += BUCKET_MS) {
      const part = (Math.min(now, t + BUCKET_MS) - Math.max(from, t)) / spanMs;
      if (part > 0) add(model, t, n * part);
    }
    return;
  }
  add(model, Math.floor(now / BUCKET_MS) * BUCKET_MS, n);
}

/** into its bucket, the buckets kept in order of time (a spread answer reaches back into earlier ones) */
function add(model: string, at: number, n: number): void {
  let list = meters.get(model);
  if (!list) meters.set(model, (list = []));
  let i = list.length;
  while (i > 0 && list[i - 1].at > at) i--;
  if (list[i - 1]?.at === at) list[i - 1].n += n;
  else {
    list.splice(i, 0, { at, n });
    while (list.length > KEEP) list.shift();
  }
}

/** Tokens per second of the model (its key, or its id when no endpoint is given) over the last windowMs. */
export function tokensPerSecond(model: string, windowMs = 3000, now = Date.now()): number {
  let n = 0;
  for (const [key, list] of meters) {
    if (key !== model && key.split('@')[0] !== model) continue;
    // the buckets that began within the window (the one of now is still filling)
    for (const b of list) if (now - b.at < windowMs) n += b.n;
  }
  return n / (windowMs / 1000);
}

/** for tests */
export function resetThroughput(): void {
  meters.clear();
}
