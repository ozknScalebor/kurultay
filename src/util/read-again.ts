import { errorMessage, sleep } from './async.js';

/** how a broken connection is said: by Node (ECONNRESET, undici's "other side closed" and "terminated") and by Chromium (net::ERR_…) */
const BROKE = /\bECONNRESET\b|\bEPIPE\b|socket hang up|other side closed|UND_ERR_SOCKET|\bterminated$|net::ERR_(?:NO_BUFFER_SPACE|ADDRESS_IN_USE|NETWORK_CHANGED|NETWORK_IO_SUSPENDED|CONNECTION_(?:RESET|CLOSED|ABORTED)|EMPTY_RESPONSE|INCOMPLETE_CHUNKED_ENCODING|CONTENT_LENGTH_MISMATCH|SOCKET_NOT_CONNECTED|HTTP2_\w+|QUIC_\w+|FAILED)\b/i;

/**
 * A connection that broke – before an answer came, or in the middle of one: nothing of what was asked is wrong, and asked
 * again it usually works. In the app the requests go through Chromium (desktop/network.mjs), whose errors are no TypeError
 * as those of Node's fetch are. It has some of its own: no port to connect from (Windows), and what it is connecting just as
 * a network of the computer comes or goes (a VPN, Wi-Fi: ERR_NETWORK_CHANGED) – also a request to this computer itself. Not
 * one that was never there (refused, a name not found, a certificate): that one is the same the next moment. With no cause
 * given ("fetch failed") it may be either.
 */
export function brokeOff(e: unknown): boolean {
  const said = errorMessage(e);
  return BROKE.test(said) || (e instanceof TypeError && /^(?:fetch failed|terminated)$/.test(said));
}

/** how long a second broken connection is waited for: a network that comes or goes does so for a second or two */
const SETTLE_MS = 1000;

/**
 * A read whose connection broke – before an answer came (the server or a proxy closed a kept-alive connection just as it was
 * used again, a network of the computer changed) or in the middle of it – is asked once more at once, and a last time after a
 * moment; a write is not (it may have been done), and a stop or a time-out is not a broken connection.
 */
export async function readAgain<T>(method: string | undefined, signal: AbortSignal, ask: () => Promise<T>, settleMs = SETTLE_MS): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await ask();
    } catch (e) {
      if ((method ?? 'GET') !== 'GET' || signal.aborted || n > 2 || !brokeOff(e)) throw e;
      if (n > 1) await sleep(settleMs, signal).catch(() => { throw e; });
    }
  }
}

/** An answer with its body already here: a connection that breaks in the middle of it breaks here, where it is asked again. */
export async function whole(asked: Promise<Response>): Promise<Response> {
  const r = await asked;
  if (!r.body || !(r instanceof Response)) return r;
  return new Response(await r.arrayBuffer(), { status: r.status, statusText: r.statusText, headers: r.headers });
}
