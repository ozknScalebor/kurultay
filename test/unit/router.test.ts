import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { LlmError } from '../../src/llm/types.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { caps, config, recordingBus, routerFor } from '../helpers.js';

const PING = { messages: [{ role: 'user' as const, content: 'Reply with exactly the word PONG and nothing else.' }] };
const servers: MockServerHandle[] = [];
async function mock(...args: Parameters<typeof startMockServer>) {
  const s = await startMockServer(...args);
  servers.push(s);
  return s;
}
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

describe('Router – model selection', () => {
  it('prefers the model with the best role score and spreads picks across endpoints', async () => {
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1' }, { name: 'b', baseUrl: 'http://127.0.0.1:2/v1' }] });
    const r = routerFor(cfg, [
      caps('a1', 'a', { roleScores: { planner: 0.9, coder: 0.9, summarizer: 0.2, reviewer: 0.5, judge: 0.5, fast: 0.1 } }),
      caps('a2', 'a', { roleScores: { planner: 0.8, coder: 0.8, summarizer: 0.9, reviewer: 0.5, judge: 0.5, fast: 0.9 } }),
      caps('b1', 'b', { roleScores: { planner: 0.3, coder: 0.3, summarizer: 0.3, reviewer: 0.5, judge: 0.5, fast: 0.3 } }),
    ]);
    assert.equal(r.best('coder')!.caps.key, 'a1@a');
    assert.equal(r.best('fast')!.caps.key, 'a2@a');
    // two picks must come from two different endpoints even though a2 scores higher than b1
    assert.deepEqual(r.pick('coder', 2).map((h) => h.caps.endpoint).sort(), ['a', 'b']);
    assert.equal(r.pick('coder', 10).length, 3);
    assert.equal(r.pick('coder', 2, ['a1@a'])[0].caps.key, 'a2@a');
  });

  it('honours endpoint model whitelist, disabled models and pinned roles', () => {
    const cfg = config({
      endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1', models: ['keep', 'pinned'] }, { name: 'off', baseUrl: 'http://127.0.0.1:3/v1', disabled: true }],
      models: { pinned: { roles: ['judge'] }, 'drop@a': { disabled: true } },
    });
    const r = routerFor(cfg, [caps('keep', 'a'), caps('pinned', 'a'), caps('stale', 'a'), caps('drop', 'a'), caps('x', 'off')]);
    assert.deepEqual(r.list().map((h) => h.caps.key).sort(), ['keep@a', 'pinned@a']);
    assert.equal(r.get('pinned@a')!.caps.roleScores.judge, 1);
    assert.ok(r.get('pinned@a')!.caps.roleScores.coder <= 0.2);
    assert.equal(r.best('judge')!.caps.key, 'pinned@a');
  });

  it('applies context window overrides and endpoint concurrency', () => {
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1', maxConcurrency: 5 }], models: { m: { contextWindow: 123456 } } });
    const r = routerFor(cfg, [caps('m', 'a', { contextWindow: 4096, maxConcurrency: 1 })]);
    assert.equal(r.get('m@a')!.caps.contextWindow, 123456);
    assert.equal(r.slotsFor('a').limit, 5);
    assert.equal(r.totalCapacity(), 5);
  });

  it('filters models that cannot hold the prompt', () => {
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1' }] });
    const r = routerFor(cfg, [caps('small', 'a', { contextWindow: 4096 }), caps('big', 'a', { contextWindow: 131072 })]);
    assert.deepEqual(r.rank('coder', { minContext: 50_000 }).map((h) => h.caps.key), ['big@a']);
  });
});

describe('Router – resilience', () => {
  it('retries transient 503 errors on the same model', async () => {
    const s = await mock([{ id: 'flaky', quality: 'good', tools: true, ctx: 32768, failFirst: 2 }]);
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('flaky', 'e')]);
    const res = await r.chat(PING, { retryBaseMs: 5 });
    assert.equal(res.content, 'PONG');
    assert.equal(res.model, 'flaky@e');
    assert.equal(r.get('flaky@e')!.health.failures, 2);
    assert.equal(r.get('flaky@e')!.health.successes, 1);
  });

  it('a connection that broke is made again at once on the same model – also as the app\'s network says it (Chromium: net::ERR_…)', async () => {
    const s = await mock([{ id: 'm', quality: 'good', tools: true, ctx: 32768 }]);
    const real = globalThis.fetch;
    try {
      for (const why of ['net::ERR_NETWORK_CHANGED', 'net::ERR_CONNECTION_RESET', 'net::ERR_EMPTY_RESPONSE', 'read ECONNRESET']) {
        const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('m', 'e')]);
        let n = 0;
        globalThis.fetch = (async (...a: Parameters<typeof fetch>) => {
          if (n++ === 0) throw new Error(why);
          return real(...a);
        }) as typeof fetch;
        const t = Date.now();
        // (the pause before a try after another error: a minute's share)
        assert.equal((await r.chat(PING, { retryBaseMs: 20_000 })).content, 'PONG', why);
        assert.ok(Date.now() - t < 5000, `${why}: ${Date.now() - t} ms`);
        assert.equal(n, 2);
      }
    } finally {
      globalThis.fetch = real;
    }
  });

  it('opens the circuit after repeated failures and fails over to another model', async () => {
    const s = await mock([
      { id: 'dead', quality: 'good', tools: true, ctx: 32768, handler: () => ({ status: 500, error: 'boom' }) },
      { id: 'ok', quality: 'good', tools: true, ctx: 32768 },
    ]);
    const bus = recordingBus();
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }] });
    const r = routerFor(cfg, [caps('dead', 'e', { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } }), caps('ok', 'e')], bus);
    const res = await r.chat(PING, { role: 'coder', retryBaseMs: 5 });
    assert.equal(res.model, 'ok@e');
    assert.ok(r.get('dead@e')!.health.circuitOpenUntil > Date.now(), 'circuit must be open');
    assert.ok(bus.ofType('log.warn').some((e) => /circuit breaker/.test(e.message ?? '')));
    const before = s.log.filter((l) => l.model === 'dead').length;
    await r.chat(PING, { role: 'coder' });
    assert.equal(s.log.filter((l) => l.model === 'dead').length, before, 'open circuit is skipped');
    assert.equal(r.stats().find((x) => x.key === 'dead@e')!.circuitOpen, true);
  });

  it('a model that held more than its window says has a larger window: what the server did beats the test', async () => {
    const s = await mock([{ id: 'roomy', quality: 'good', tools: true, ctx: 200_000 }]);
    const bus = recordingBus();
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('roomy', 'e', { contextWindow: 8192, maxOutputTokens: 1024 })], bus);
    await r.chat({ messages: [{ role: 'user', content: 'lorem ipsum '.repeat(4000) }] }, {});
    const h = r.get('roomy@e')!;
    assert.ok(h.caps.contextWindow >= 16_384, `window ${h.caps.contextWindow}`);
    assert.ok(h.caps.maxOutputTokens > 1024);
    assert.ok(bus.ofType('log.info').some((e) => /its window is larger than 8192/.test(e.message ?? '')));
    const fixed = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }], models: { roomy: { contextWindow: 8192 } } }), [caps('roomy', 'e', { contextWindow: 8192 })]);
    await fixed.chat({ messages: [{ role: 'user', content: 'lorem ipsum '.repeat(4000) }] }, {});
    assert.equal(fixed.get('roomy@e')!.caps.contextWindow, 8192, 'a window the user set is kept');
  });

  it('disables a model for a long time on auth errors without retrying', async () => {
    const s = await mock([
      { id: 'locked', quality: 'good', tools: true, ctx: 32768, handler: () => ({ status: 401, error: 'bad key' }) },
      { id: 'ok', quality: 'good', tools: true, ctx: 32768 },
    ]);
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('locked', 'e'), caps('ok', 'e')]);
    const res = await r.chat(PING, { prefer: ['locked@e'] });
    assert.equal(res.model, 'ok@e');
    assert.equal(s.log.filter((l) => l.model === 'locked').length, 1, 'auth errors are not retried');
    assert.ok(r.get('locked@e')!.health.circuitOpenUntil - Date.now() > 5 * 60_000);
  });

  it('moves to a larger model when the preferred one overflows its context', async () => {
    const s = await mock([
      { id: 'tiny', quality: 'good', tools: true, ctx: 1000 },
      { id: 'large', quality: 'good', tools: true, ctx: 100_000 },
    ]);
    // capabilities claim a big window for tiny – the server proves otherwise
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('tiny', 'e', { contextWindow: 100_000 }), caps('large', 'e', { contextWindow: 100_000 })]);
    const big = 'word '.repeat(4000);
    const res = await r.chat({ messages: [{ role: 'user', content: `${big}\nReply with exactly the word PONG and nothing else.` }] }, { prefer: ['tiny@e'] });
    assert.equal(res.model, 'large@e');
    assert.equal(s.log.filter((l) => l.model === 'tiny').length, 1, 'context errors are not retried');
    assert.equal(r.get('tiny@e')!.health.circuitOpenUntil, 0, 'context errors do not open the circuit');
  });

  it('gives up quickly on non-transient errors from every model', async () => {
    const s = await mock([{ id: 'bad', quality: 'good', tools: true, ctx: 32768, handler: () => ({ status: 422, error: 'invalid request' }) }]);
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('bad', 'e')]);
    const t0 = Date.now();
    await assert.rejects(r.chat(PING), (e: unknown) => e instanceof LlmError && e.kind === 'bad_request');
    assert.ok(Date.now() - t0 < 2000);
  });

  it('waits for recovery when every model is down, then succeeds', async () => {
    const s = await mock([{ id: 'boot', quality: 'good', tools: true, ctx: 32768, handler: (q) => (q.n <= 4 ? { status: 503, error: 'loading' } : undefined) }]);
    const bus = recordingBus();
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('boot', 'e')], bus);
    const seen: Array<number | undefined> = [];
    bus.on('event', (e: { type: string }) => {
      if (e.type === 'log.warn') seen.push(r.outageSince);
    });
    const res = await r.chat(PING, { attemptsPerModel: 1, recoveryWaitMs: 10_000, recoveryIntervalMs: 20 });
    assert.equal(res.content, 'PONG');
    assert.ok(bus.ofType('log.warn').some((e) => /unreachable/.test(e.message ?? '')));
    assert.ok(seen.some((t) => typeof t === 'number'), 'the outage start is known while it lasts');
    assert.equal(r.outageSince, undefined, 'and cleared by the answer');
  });

  it('the router-wide recovery wait and the longest pause between tries can be set (the Jira work waits for hours)', async () => {
    const s = await mock([{ id: 'down', quality: 'good', tools: true, ctx: 32768, handler: () => ({ status: 503, error: 'down' }) }]);
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('down', 'e')]);
    r.recoveryWaitMs = 400;
    r.recoveryMaxIntervalMs = 30;
    const t0 = Date.now();
    await assert.rejects(r.chat(PING, { attemptsPerModel: 1, retryBaseMs: 1 }));
    assert.ok(Date.now() - t0 >= 380 && Date.now() - t0 < 4000);
    assert.ok(s.log.length >= 5, `tried again every 30 ms at most (${s.log.length} requests)`);
    assert.ok(r.outageSince && r.outageSince <= Date.now());
  });

  it('stops waiting at the recovery deadline', async () => {
    const s = await mock([{ id: 'down', quality: 'good', tools: true, ctx: 32768, handler: () => ({ status: 503, error: 'down' }) }]);
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('down', 'e')]);
    const t0 = Date.now();
    await assert.rejects(r.chat(PING, { attemptsPerModel: 1, recoveryWaitMs: 300, recoveryIntervalMs: 50 }), (e: unknown) => e instanceof LlmError && e.retryable);
    assert.ok(Date.now() - t0 < 5000);
  });

  it('times out a hanging request and falls back', async () => {
    const s = await mock([
      { id: 'hang', quality: 'good', tools: true, ctx: 32768, handler: () => ({ hangMs: 3000 }) },
      { id: 'ok', quality: 'good', tools: true, ctx: 32768 },
    ]);
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('hang', 'e'), caps('ok', 'e')]);
    const t0 = Date.now();
    const res = await r.chat({ ...PING, timeoutMs: 150 }, { prefer: ['hang@e'], attemptsPerModel: 1 });
    assert.equal(res.model, 'ok@e');
    assert.ok(Date.now() - t0 < 2500);
    assert.match(r.get('hang@e')!.health.lastError ?? '', /timeout/i);
  });

  it('honours abort signals', async () => {
    const s = await mock([{ id: 'slow', quality: 'good', tools: true, ctx: 32768, handler: () => ({ hangMs: 3000 }) }]);
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('slow', 'e')]);
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(new Error('stop')), 100);
    await assert.rejects(r.chat({ ...PING, signal: ctrl.signal }), (e: unknown) => e instanceof LlmError && e.kind === 'aborted');
  });

  it('throws clear errors when nothing can serve the request', async () => {
    const empty = routerFor(config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }] }), []);
    await assert.rejects(empty.chat(PING), /No registered model/);
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }] }), [caps('m', 'e')]);
    await assert.rejects(r.chat(PING, { only: ['ghost@x'] }), /No model matches the requested constraints/);
  });

  it('never exceeds the per-endpoint concurrency limit', async () => {
    const s = await mock([{ id: 'm', quality: 'good', tools: true, ctx: 32768, latencyMs: 40 }]);
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url, maxConcurrency: 2 }] }), [caps('m', 'e')]);
    let peak = 0;
    const timer = setInterval(() => (peak = Math.max(peak, r.slotsFor('e').inUse)), 2);
    await Promise.all(Array.from({ length: 8 }, () => r.chat(PING)));
    clearInterval(timer);
    assert.equal(peak, 2);
    assert.equal(r.slotsFor('e').inUse, 0);
  });

  it('sends fewer parallel requests to a server that answers "too many requests", and comes back up after answers', async () => {
    // a key that allows two requests at a time, behind an endpoint the probe measured at six
    let inFlight = 0;
    let refused = 0;
    const s = await mock([
      {
        id: 'm',
        quality: 'good',
        tools: true,
        ctx: 32768,
        handler: () => {
          if (inFlight >= 2) {
            refused++;
            return { status: 429, error: 'Rate limit reached for requests' };
          }
          inFlight++;
          setTimeout(() => inFlight--, 30);
          return { content: 'PONG', delayMs: 30 };
        },
      },
    ]);
    const bus = recordingBus();
    const r = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url, maxConcurrency: 6 }] }), [caps('m', 'e')], bus);
    await Promise.all(Array.from({ length: 6 }, () => r.chat(PING, { retryBaseMs: 5 })));
    assert.ok(r.slotsFor('e').limit < 6, 'a 429 halves the parallel requests');
    assert.ok(bus.history.some((e) => /e answers "too many requests": 3 parallel requests/.test(e.message ?? '')));
    const before = refused;
    await Promise.all(Array.from({ length: 12 }, () => r.chat(PING, { retryBaseMs: 5 })));
    assert.ok(refused - before < 12, `fewer refusals once it slowed down (${refused - before})`);
    // answers one at a time bring it back to what it was set to
    for (let i = 0; i < 40; i++) await r.chat(PING);
    assert.equal(r.slotsFor('e').limit, 6);
  });

  it('discovers models from GET /models and skips unreachable endpoints', async () => {
    const s = await mock([{ id: 'one', quality: 'good', tools: true, ctx: 8192 }, { id: 'two', quality: 'good', tools: true, ctx: 65536 }]);
    const bus = recordingBus();
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }, { name: 'gone', baseUrl: 'http://127.0.0.1:9/v1' }] });
    const r = routerFor(cfg, [], bus);
    const found = await r.discover();
    assert.deepEqual(found.map((c) => c.key).sort(), ['one@e', 'two@e']);
    assert.equal(found.find((c) => c.model === 'two')!.contextWindow, 65536);
    assert.ok(bus.ofType('log.warn').some((e) => /gone/.test(e.message ?? '')));
  });
});

describe('Router – output budget of reasoning models', () => {
  it('gives a thinking model room beyond a small structured budget, bounded by the window', async () => {
    const s = await mock([{ id: 'think', quality: 'good', tools: true, ctx: 262_144 }, { id: 'plain', quality: 'good', tools: true, ctx: 262_144 }]);
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }] });
    const r = routerFor(cfg, [caps('think', 'e', { thinking: true, contextWindow: 262_144, maxOutputTokens: 32_768 }), caps('plain', 'e', { contextWindow: 262_144, maxOutputTokens: 16_384 })]);
    await r.chat({ ...PING, maxTokens: 3000 }, { prefer: ['think@e'], fallback: false });
    await r.chat({ ...PING, maxTokens: 3000 }, { prefer: ['plain@e'], fallback: false });
    const sent = s.log.map((l) => (l.body as { model: string; max_tokens?: number }));
    assert.equal(sent.find((b) => b.model === 'think')!.max_tokens, 32_768);
    assert.equal(sent.find((b) => b.model === 'plain')!.max_tokens, 3000);
  });
});

describe('Router – a model kept for other work, a model chosen by the user', () => {
  it('ranks the chosen model first and never picks a reserved one', async () => {
    const s = await mock([
      { id: 'm1', quality: 'good', tools: true, ctx: 32_768, latencyMs: 1 },
      { id: 'm2', quality: 'good', tools: true, ctx: 32_768, latencyMs: 1 },
    ]);
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }] });
    const bus = recordingBus();
    const r = routerFor(cfg, [caps('m1', 'e', { roleScores: { planner: 0.9, coder: 0.9, summarizer: 0.9, reviewer: 0.9, judge: 0.9, fast: 0.9 } }), caps('m2', 'e', { roleScores: { planner: 0.2, coder: 0.2, summarizer: 0.2, reviewer: 0.2, judge: 0.2, fast: 0.2 } })], bus);
    assert.equal(r.rank('coder')[0].caps.key, 'm1@e');
    r.pinned = 'm2';
    assert.equal(r.rank('coder')[0].caps.key, 'm2@e', 'the chosen model goes first, by name');
    assert.equal(r.rank('summarizer')[0].caps.key, 'm2@e');
    r.pinned = undefined;
    // m1 works for the Jira issue: this router does not use it
    let held = new Set(['m1@e']);
    r.reserved = () => held;
    assert.deepEqual(r.rank('coder').map((h) => h.caps.key), ['m2@e']);
    assert.equal(r.best('coder')!.caps.key, 'm2@e');
    assert.equal((await r.chat(PING, { prefer: ['m1@e'], role: 'coder' })).model, 'm2@e', 'a preferred reserved model is skipped');
    // a worker sticking to one model gets an error at once: it moves to another model
    await assert.rejects(() => r.chat(PING, { only: ['m1@e'], fallback: false, role: 'coder', recoveryWaitMs: 0 }), (e: LlmError) => /kept for other work/.test(e.message) && e.kind === 'circuit_open');
    // every model reserved: chat waits until one is free (not an outage, no deadline)
    held = new Set(['m1@e', 'm2@e']);
    r.reservedPollMs = 20;
    r.recoveryWaitMs = 1;
    setTimeout(() => (held = new Set(['m1@e'])), 120);
    const t0 = Date.now();
    const res = await r.chat(PING, { role: 'coder' });
    assert.equal(res.model, 'm2@e');
    assert.ok(Date.now() - t0 >= 100);
    assert.ok(bus.ofType('log.info').some((e) => /waiting for a free model: m1@e, m2@e work for a Jira issue/.test(e.message ?? '')));
    // waiting stops with the request
    held = new Set(['m1@e', 'm2@e']);
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 60);
    await assert.rejects(() => r.chat({ ...PING, signal: ctl.signal }, { role: 'coder' }));
  });
});
