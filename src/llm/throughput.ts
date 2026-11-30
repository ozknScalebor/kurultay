/**
 * How many tokens each model is producing right now, over all requests of this process: every
 * streamed piece counts as a token (servers send about one per chunk), an answer that came in one
 * piece counts its completion tokens. The desktop app compares it with the model's measured speed.
 */

const BUCKET_MS = 500;
const KEEP = 20;

const meters = new Map<string, Array<{ at: number; n: number }>>();

export function recordTokens(model: string, n = 1, now = Date.now()): void {
  if (!model || !(n > 0)) return;
  const at = Math.floor(now / BUCKET_MS) * BUCKET_MS;
  let list = meters.get(model);
  if (!list) meters.set(model, (list = []));
  const last = list[list.length - 1];
  if (last?.at === at) last.n += n;
  else {
    list.push({ at, n });
    if (list.length > KEEP) list.shift();
  }
}

/** Tokens per second of the model (its key, or its id when no endpoint is given) over the last windowMs. */
export function tokensPerSecond(model: string, windowMs = 3000, now = Date.now()): number {
  let n = 0;
  for (const [key, list] of meters) {
    if (key !== model && key.split('@')[0] !== model) continue;
    for (const b of list) if (now - b.at <= windowMs) n += b.n;
  }
  return n / (windowMs / 1000);
}

/** for tests */
export function resetThroughput(): void {
  meters.clear();
}
