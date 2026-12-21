import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { LlmGateway, type GatewayKey } from '../../src/agents/gateway.js';
import { LlmError } from '../../src/llm/types.js';
import { startMockServer, type MockModel, type MockServerHandle } from '../../src/mock/server.js';
import { caps, config, recordingBus, routerFor } from '../helpers.js';

/**
 * The gateway the agents talk to, its less common paths: what it does not serve (another path or method, a body that
 * is not JSON, a Kurultay tool that is not there or not JSON), the models it lists with none known, a model that sends
 * nothing (the next one is asked), one that does not start answering in time, one that fails, every model failing
 * (the agent is told why, once, as a 503), the "kurultay/" prefix agents add to model names, and what a run is doing.
 */

const servers: MockServerHandle[] = [];
const gateways: LlmGateway[] = [];
after(async () => {
  await Promise.all(gateways.map((g) => g.close()));
  await Promise.all(servers.map((s) => s.close()));
});
const good = (id: string, over: Partial<MockModel> = {}): MockModel => ({ id, quality: 'good', tools: true, ctx: 64_000, handler: () => ({ content: `answer from ${id}` }), ...over });

async function setup(models: MockModel[], gw: ConstructorParameters<typeof LlmGateway>[2] = {}) {
  const s = await startMockServer(models);
  servers.push(s);
  const cfg = config({ endpoints: [{ name: 'a', baseUrl: s.url, apiKey: 'REAL' }], llm: { timeoutCooldownMs: 60_000 } });
  const router = routerFor(cfg, models.map((m) => caps(m.id, 'a', { contextWindow: m.ctx, nativeTools: m.tools })), recordingBus());
  router.speedBand = 0;
  const bus = recordingBus();
  const g = new LlmGateway(router, bus, gw);
  gateways.push(g);
  await g.start();
  return { g, s, bus, router };
}
const post = async (g: LlmGateway, key: string, path: string, body: string, method = 'POST') => {
  const r = await fetch(`${g.baseUrl.replace(/\/v1$/, '')}${path}`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body }) });
  return { status: r.status, text: await r.text(), model: r.headers.get('x-kurultay-model') };
};
const chat = (g: LlmGateway, key: string, body: Record<string, unknown>) => post(g, key, '/v1/chat/completions', JSON.stringify(body));
const msg = [{ role: 'user', content: 'hi' }];

describe('the gateway: what it does not serve, and what it lists', () => {
  it('another path or method: said by name; a body that is not JSON; a Kurultay tool not there, or a call that is not JSON', async () => {
    const { g } = await setup([good('m1')]);
    const k = g.issueKey({ purpose: 'session' });
    const other = await post(g, k, '/v1/embeddings', '{}');
    assert.equal(other.status, 404);
    assert.match(other.text, /Not served by the Kurultay gateway: POST \/v1\/embeddings/);
    const get = await post(g, k, '/v1/chat/completions', '', 'GET');
    assert.equal(get.status, 404);
    assert.match(get.text, /Not served by the Kurultay gateway: GET \/v1\/chat\/completions/);
    const bad = await post(g, k, '/v1/chat/completions', '{not json');
    assert.deepEqual([bad.status, JSON.parse(bad.text).error.message], [400, 'The request body is not JSON']);
    const tool = await post(g, k, '/kurultay/tools/call', JSON.stringify({ name: 'nope', arguments: {} }));
    assert.deepEqual([tool.status, JSON.parse(tool.text)], [404, { ok: false, text: 'No such Kurultay tool: nope' }]);
    const notJson = await post(g, k, '/kurultay/tools/call', '{');
    assert.deepEqual([notJson.status, JSON.parse(notJson.text)], [400, { ok: false, text: 'The request body is not JSON' }]);
    assert.deepEqual(JSON.parse((await post(g, k, '/kurultay/tools', '', 'GET')).text), { tools: [] });
  });

  it('the models it lists: auto and fast with the windows of the models – with no model known, a window of 32K', async () => {
    const { g } = await setup([good('m1', { ctx: 128_000 })]);
    const k = g.issueKey({ purpose: 'session' });
    const list = JSON.parse((await post(g, k, '/v1/models', '', 'GET')).text) as { data: Array<{ id: string; context_length: number; max_output_tokens: number }> };
    const auto = list.data.find((m) => m.id === 'auto')!;
    assert.equal(auto.context_length, 128_000);
    assert.ok(auto.max_output_tokens >= 1024 && auto.max_output_tokens <= 32_000, String(auto.max_output_tokens));
    const empty = new LlmGateway(routerFor(config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1' }] }), [], recordingBus()), recordingBus());
    gateways.push(empty);
    await empty.start();
    const k2 = empty.issueKey({ purpose: 'session' });
    const none = JSON.parse((await post(empty, k2, '/v1/models', '', 'GET')).text) as { data: Array<{ id: string; context_length: number }> };
    assert.deepEqual(none.data.filter((m) => m.id === 'auto' || m.id === 'fast').map((m) => [m.id, m.context_length]), [['auto', 32_768], ['fast', 32_768]]);
    assert.equal(await empty.start(), await empty.start(), 'started twice: the same port');
  });
});

describe('the gateway: models that do not answer', () => {
  it('"kurultay/" before a model name is the model\'s name; a model that sends nothing: the next one answers', async () => {
    let calls = 0;
    const { g } = await setup([good('first', { handler: () => (calls++, { content: '' }) }), good('second')]);
    const k = g.issueKey({ purpose: 'session' });
    const r = await chat(g, k, { model: 'kurultay/auto', messages: msg, stream: true });
    assert.equal(r.status, 200);
    assert.equal(r.model, 'second@a');
    assert.ok(calls >= 1, 'the first was asked');
  });

  it('a model that does not start answering in time: the next one answers; every model failing: one 503 that says why', async () => {
    const { g } = await setup([good('slow', { latencyMs: 2_000 }), good('quick')], { firstByteMs: 300 });
    const k = g.issueKey({ purpose: 'session' });
    const r = await chat(g, k, { model: 'slow@a', messages: msg, stream: true });
    assert.equal(r.status, 200);
    assert.equal(r.model, 'quick@a', 'the slow one did not start within the first-byte time');
    const down = await setup([good('x', { handler: () => ({ status: 500, error: 'broken x' }) }), good('y', { handler: () => ({ status: 502, error: 'broken y' }) })]);
    const k2 = down.g.issueKey({ purpose: 'session' });
    const all = await chat(down.g, k2, { model: 'auto', messages: msg });
    assert.equal(all.status, 503);
    assert.match(JSON.parse(all.text).error.message, /^No model answered: .*x.*\|.*y/s);
  });

  it('what a run is doing: nothing before its first request; open while one runs, then closed – a key not there is nothing', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const { g } = await setup([good('m', { handler: () => ({ content: 'late', after: held }) })]);
    const k = g.issueKey({ purpose: 'session' });
    assert.deepEqual(g.activity(k), { open: 0, at: 0 });
    assert.deepEqual(g.activity('nope'), { open: 0, at: 0 });
    const pending = chat(g, k, { model: 'auto', messages: msg });
    for (let i = 0; i < 100 && g.activity(k).open === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(g.activity(k).open, 1);
    release();
    await pending;
    assert.equal(g.activity(k).open, 0);
    assert.ok(g.activity(k).at > 0);
  });

  it('a run held for a note: the answer it waits for now comes; the next request goes to no model – it waits, the hold is told once, and is answered when let go; one the agent hangs up ends', async () => {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let served = 0;
    const { g, s } = await setup([good('m', { handler: () => {
      served++;
      return served === 1 ? { content: 'the step before', after: held } : { content: 'must not be asked' };
    } })]);
    const k = g.issueKey({ purpose: 'jira' });
    const other = g.issueKey({ purpose: 'session' });
    const before = s.requests();
    const now = chat(g, k, { model: 'auto', messages: msg });
    for (let i = 0; i < 100 && g.activity(k).open === 0; i++) await new Promise((r) => setTimeout(r, 20));
    let told = 0;
    g.holdNext(k, () => told++);
    g.holdNext('no-such-key', () => told++);
    release();
    const first = await now;
    assert.deepEqual([first.status, first.text.includes('the step before'), told], [200, true, 0], 'the answer asked before the hold comes; nothing told yet');
    // the next two requests of the run wait; the hold is told once; another run is not held
    const next = chat(g, k, { model: 'auto', messages: msg });
    const again = chat(g, k, { model: 'auto', messages: msg });
    for (let i = 0; i < 100 && told === 0; i++) await new Promise((r) => setTimeout(r, 20));
    const free = await chat(g, other, { model: 'auto', messages: msg });
    assert.equal(free.status, 200);
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(told, 1);
    assert.equal(s.requests() - before, 2, 'the held requests reached no model (only the first and the other run\'s did)');
    g.releaseHeld(k);
    g.releaseHeld('no-such-key');
    for (const r of [await next, await again]) {
      assert.equal(r.status, 409);
      assert.match(JSON.parse(r.text).error.message, /stopped to give the agent a note/);
    }
    assert.equal(s.requests() - before, 2);
    // let go: the run's requests go to its model again
    assert.equal((await chat(g, k, { model: 'auto', messages: msg })).status, 200);
    // held again, and the agent hangs up: the request ends, nothing is asked of a model, and a later let-go is fine
    g.holdNext(k, () => told++);
    const ac = new AbortController();
    const gone = fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', signal: ac.signal, headers: { authorization: `Bearer ${k}`, 'content-type': 'application/json' }, body: JSON.stringify({ model: 'auto', messages: msg }) }).catch((e: Error) => e.name);
    for (let i = 0; i < 100 && told === 1; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(told, 2);
    ac.abort();
    assert.equal(await gone, 'AbortError');
    await new Promise((r) => setTimeout(r, 100));
    const asked = s.requests();
    g.releaseHeld(k);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(s.requests(), asked);
  });

  it('a request not on the run\'s model says why: the model\'s window too small, it cannot call tools, it is paused; a request for the small model (fast) and one on its model say nothing', async () => {
    const { g, bus, router } = await setup([good('small', { ctx: 20_000 }), good('wide', { ctx: 65_536 })]);
    const k = g.issueKey({ purpose: 'session' });
    const last = () => bus.ofType('llm.request').at(-1)!;
    const big = [{ role: 'user', content: 'lorem ipsum dolor sit amet '.repeat(4000) }];
    assert.equal((await chat(g, k, { model: 'auto', messages: big })).model, 'wide@a');
    assert.equal(last().data?.instead, 'small@a');
    assert.match(String(last().data?.why), /^its window \(20K tokens\) is too small for this request \(about \d+K tokens\)$/);
    assert.equal(last().data?.asked, 'auto');
    // the agent's small model (fast): where it fits, nothing said – also in a run on a chosen model it does not fit
    const pinned = g.issueKey({ purpose: 'session', pinned: 'small@a' });
    assert.equal((await chat(g, pinned, { model: 'fast', messages: big })).model, 'wide@a');
    assert.equal(last().data?.instead, undefined);
    assert.equal(last().data?.asked, 'fast');
    // on its model (chosen by name): nothing said
    assert.equal((await chat(g, pinned, { model: 'auto', messages: msg })).model, 'small@a');
    assert.equal(last().data?.instead, undefined);
    // its model paused: the other one, and why
    router.get('small@a')!.health.circuitOpenUntil = Date.now() + 60_000;
    assert.equal((await chat(g, pinned, { model: 'auto', messages: msg })).model, 'wide@a');
    assert.deepEqual([last().data?.instead, last().data?.why], ['small@a', 'it stopped answering a moment ago (paused)']);
    router.get('small@a')!.health.circuitOpenUntil = 0;
    // a request with tools, for a model that cannot call them
    const t = await setup([good('plain', { tools: false }), good('caller')]);
    const kt = t.g.issueKey({ purpose: 'session', pinned: 'plain@a' });
    assert.equal((await chat(t.g, kt, { model: 'auto', messages: msg, tools: [{ type: 'function', function: { name: 'x', parameters: { type: 'object' } } }] })).model, 'caller@a');
    assert.deepEqual([t.bus.ofType('llm.request').at(-1)!.data?.instead, t.bus.ofType('llm.request').at(-1)!.data?.why], ['plain@a', 'it cannot call tools']);
  });

  it('Auto: a run stays on the model it works on when a better one frees up (its conversation is in that server\'s cache); a new run takes the better one; the small model (fast) is not held to it', async () => {
    const { g, router } = await setup([good('first'), good('second')]);
    // the second is the slower one: the small requests go to the first
    router.get('first@a')!.caps.tokensPerSec = 500;
    router.get('second@a')!.caps.tokensPerSec = 5;
    const a = g.issueKey({ purpose: 'jira' });
    const b = g.issueKey({ purpose: 'review' });
    g.setActive(a, true);
    g.setActive(b, true);
    assert.equal((await chat(g, a, { model: 'auto', messages: msg })).model, 'first@a');
    assert.equal((await chat(g, b, { model: 'auto', messages: msg })).model, 'second@a', 'the free one');
    // the first run ends: the better model is free – the second run stays where it is
    g.setActive(a, false);
    assert.equal((await chat(g, b, { model: 'auto', messages: msg })).model, 'second@a', 'it stays on its model');
    // its small requests go where they are quickest, as before – and do not move it off its model
    assert.equal((await chat(g, b, { model: 'fast', messages: msg })).model, 'first@a', 'the quicker one');
    assert.equal((await chat(g, b, { model: 'auto', messages: msg })).model, 'second@a');
    // a new run takes the better one
    const c = g.issueKey({ purpose: 'session' });
    g.setActive(c, true);
    assert.equal((await chat(g, c, { model: 'auto', messages: msg })).model, 'first@a');
  });

  it('Auto under an outage: a model whose last request failed a moment ago is tried after the ones that answer, however free it looks – a run does not leave its model for it; back to normal once it answers, or a while after', async () => {
    const { g, router } = await setup([good('first'), good('second')]);
    const ka: GatewayKey = { purpose: 'jira' };
    const kb: GatewayKey = { purpose: 'review' };
    const a = g.issueKey(ka);
    const b = g.issueKey(kb);
    g.setActive(a, true);
    g.setActive(b, true);
    assert.equal((await chat(g, a, { model: 'auto', messages: msg })).model, 'first@a');
    assert.equal((await chat(g, b, { model: 'auto', messages: msg })).model, 'second@a', 'the free one');
    // the second fails once (its work left it for the first): it looks free now – it is not where Auto sends the work
    router.noteFailure(router.get('second@a')!, new LlmError('the model server is down', 'server', 503));
    assert.deepEqual(g.candidates('auto', ka, 10, false).map((h) => h.caps.key), ['first@a', 'second@a'], 'a run stays on its model');
    assert.deepEqual(g.candidates('auto', kb, 10, false).map((h) => h.caps.key), ['first@a', 'second@a'], 'the one that left it does not go back yet');
    const c = g.issueKey({ purpose: 'session' });
    g.setActive(c, true);
    assert.equal((await chat(g, c, { model: 'auto', messages: msg })).model, 'first@a', 'a new run: the one that answers');
    // chosen by name: still first (the person chose it; its circuit breaker is what keeps work off it)
    const kp: GatewayKey = { purpose: 'session', pinned: 'second@a' };
    const pinned = g.issueKey(kp);
    assert.equal(g.candidates('auto', kp, 10, false)[0].caps.key, 'second@a');
    // a while later (the breaker's pause): a model again like the others
    router.get('second@a')!.health.failedAt = Date.now() - 31_000;
    assert.equal(g.candidates('auto', kb, 10, false)[0].caps.key, 'second@a');
    // or it answers again
    router.get('second@a')!.health.failedAt = Date.now();
    assert.equal(g.candidates('auto', kb, 10, false)[0].caps.key, 'first@a');
    assert.equal((await chat(g, pinned, { model: 'auto', messages: msg })).model, 'second@a');
    assert.equal(g.candidates('auto', kb, 10, false)[0].caps.key, 'second@a', 'it answered: free again');
  });
});
