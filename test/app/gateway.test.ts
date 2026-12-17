import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { LlmGateway } from '../../src/agents/gateway.js';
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
  const g = new LlmGateway(router, recordingBus(), gw);
  gateways.push(g);
  await g.start();
  return { g, s };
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
});
