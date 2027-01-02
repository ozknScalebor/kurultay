/**
 * How often an agent looks something up before it answers (src/agents/look-ups.ts): neither agent ends that by itself, and
 * a review in a big project searched for over an hour. The real agents go through it in test/agents/look-ups.ts.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { LlmGateway } from '../../src/agents/gateway.js';
import { CallsIn, enough, LookUps, withWord } from '../../src/agents/look-ups.js';
import type { RunningTurn } from '../../src/agents/summary.js';
import { startMockServer, type MockReply, type MockServerHandle } from '../../src/mock/server.js';
import { caps, config, recordingBus, routerFor } from '../helpers.js';

const user = (content: unknown) => ({ role: 'user', content });
const tool = (name: string) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: { pattern: { type: 'string' } } } } });

describe('what an agent looks up for a message', () => {
  const own = ['review_comment'];
  /** the agent's requests, each answered with as many calls as are given: how each goes */
  const goes = (l: LookUps, calls: number[], name = 'grep') => calls.map((n) => {
    const { state } = l.next();
    l.called(Array.from({ length: n }, () => name), own, state === 'closed');
    return state;
  });

  it('so often it may, then it is told, and once it looks further it has no tools; calls of tools it was not given end it', () => {
    const l = new LookUps(3);
    assert.deepEqual(goes(l, [1, 1, 1, 1, 1, 1, 1, 0]), ['free', 'free', 'free', 'told', 'closed', 'closed', 'closed', 'endless']);
    assert.equal(l.n, 7);
  });

  it('several at once pass the limit: it is told all the same, before its tools go', () => {
    assert.deepEqual(goes(new LookUps(3), [9, 1, 0]), ['free', 'told', 'closed']);
  });

  it('what it hands over with a tool of Kurultay\'s is none, whatever the agent calls that tool: told to answer, it still may', () => {
    const l = new LookUps(1);
    assert.deepEqual([...goes(l, [2], 'kurultay_review_comment'), ...goes(l, [1]), ...goes(l, [1, 3], 'mcp__kurultay__review_comment'), ...goes(l, [1, 0])], ['free', 'free', 'told', 'told', 'told', 'closed']);
    assert.equal(l.n, 2);
  });

  it('the next message has as many again', () => {
    const l = new LookUps(2);
    assert.deepEqual(goes(l, [1, 1, 1, 3, 0]), ['free', 'free', 'told', 'closed', 'endless']);
    l.again();
    assert.deepEqual([l.next().first, ...goes(l, [2]), l.next().first, l.next().first], [false, 'free', true, false], 'and is told once more');
  });

  it('none at all: no tools from the first request on', () => {
    assert.deepEqual(goes(new LookUps(0), [0, 2, 1, 0]), ['closed', 'closed', 'closed', 'endless']);
  });

  it('the calls of an answer are read as each server writes them', () => {
    type Call = { index?: number; id?: string | null; function?: { name?: string | null; arguments?: string } };
    const read = (pieces: Call[][], cut = 1000) => {
      const c = new CallsIn(true);
      const all = Buffer.from(`${[{ choices: [{ delta: { content: '"tool_calls" are words here – ğ' } }] }, ...pieces.map((tool_calls) => ({ choices: [{ delta: { tool_calls } }] })), { choices: [], usage: {} }].map((x) => `data: ${JSON.stringify(x)}`).join('\n\n')}\n\ndata: [DONE]\n\n`);
      for (let i = 0; i < all.length; i += cut) c.feed(all.subarray(i, i + cut));
      return c.end();
    };
    const args = { arguments: '{"a"' };
    const two: Call[][] = [[{ index: 0, id: 'a', function: { name: 'read' } }], [{ index: 0, function: args }], [{ index: 1, id: 'b', function: { name: 'read' } }], [{ index: 1, function: args }]];
    assert.deepEqual([read(two), read(two, 7)], [['read', 'read'], ['read', 'read']]);
    assert.deepEqual(read([[{ index: 0, id: 'a', function: { name: 'grep', ...args } }], [{ index: 0, id: 'a', function: { name: 'grep', ...args } }]]), ['grep'], 'the name in every piece');
    assert.deepEqual(read([[{ index: 0, id: 'a', function: { name: 'grep' } }], [{ index: 0, id: 'b', function: { name: null, ...args } }], [{ index: 0, id: 'c', function: args }]]), ['grep'], 'another id in every piece');
    assert.deepEqual(read([[{ index: 0, id: 'a', function: { name: 'grep' } }], [{ index: 0, id: 'b', function: { name: 'read' } }]]), ['grep', 'read'], 'every call is the first one');
    assert.deepEqual(read([[{ id: 'a', function: { name: 'grep' } }, { id: 'b', function: { name: 'read' } }]]), ['grep', 'read'], 'no places');
    const whole = new CallsIn(false);
    whole.feed(Buffer.from(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: '', function: { name: 'grep' } }, { id: '', function: { name: 'grep' } }] } }] })));
    assert.deepEqual(whole.end(), ['grep', 'grep']);
    const none = new CallsIn(false);
    none.feed(Buffer.from('{"choices":[{"message":{"content":"ok","tool_calls":null}}]}'));
    assert.deepEqual(none.end(), []);
  });

  it('the word stands at the end of the last message, whatever that is', () => {
    assert.deepEqual(withWord([user('a')], 'W'), [user('a\n\nW')]);
    assert.deepEqual(withWord([{ role: 'tool', tool_call_id: 'c', content: [{ type: 'text', text: 'a' }] }], 'W'), [{ role: 'tool', tool_call_id: 'c', content: [{ type: 'text', text: 'a' }, { type: 'text', text: '\n\nW' }] }]);
    assert.deepEqual(withWord([user('a'), { role: 'assistant', content: 'b' }], 'W'), [user('a'), { role: 'assistant', content: 'b' }, user('W')]);
  });
});

describe('the gateway limits what a conversation looks up', () => {
  const servers: MockServerHandle[] = [];
  const gateways: LlmGateway[] = [];
  after(async () => {
    await Promise.all(gateways.map((g) => g.close()));
    await Promise.all(servers.map((s) => s.close()));
  });
  /** a model that knows nothing but to search */
  const search = (): MockReply => ({ content: '', toolCall: { name: 'grep', args: { pattern: 'getConf' } } });
  const talk = async (reply: () => MockReply = search) => {
    const sa = await startMockServer([{ id: 'm1', quality: 'good', tools: true, ctx: 64_000, handler: reply }]);
    servers.push(sa);
    const bus = recordingBus();
    const g = new LlmGateway(routerFor(config({ endpoints: [{ name: 'a', baseUrl: sa.url, apiKey: 'k' }] }), [caps('m1', 'a', { contextWindow: 64_000, nativeTools: true })], bus), bus);
    gateways.push(g);
    await g.start();
    const k = g.issueKey({ purpose: 'review', label: 'review:1', tools: [{ name: 'review_comment', description: '', inputSchema: {}, call: () => ({ ok: true, text: '' }) }] });
    /** a request of a conversation (`session`: named as OpenCode does; none: as Qwen Code) */
    const ask = async (messages: unknown[], session?: string, stream = false, parent = '') => {
      const before = sa.log.length;
      const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}`, ...(session ? { 'x-opencode-session-id': session } : {}), ...(parent ? { 'x-opencode-parent-session-id': parent } : {}) }, body: JSON.stringify({ model: 'auto', stream, messages, tools: [tool('grep'), tool('kurultay_review_comment')], tool_choice: 'auto', parallel_tool_calls: true }) });
      const text = await res.text();
      const body = sa.log.slice(before)[0]?.body as { messages: Array<{ content: string }>; tools?: unknown[] } | undefined;
      return { status: res.status, text, body, tools: body?.tools?.length ?? 0, last: String(body?.messages.at(-1)?.content ?? '') };
    };
    return { g, k, sa, bus, ask };
  };

  const found = [user('Review it'), { role: 'assistant', content: '', tool_calls: [{ id: 'c', type: 'function', function: { name: 'grep', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c', content: 'No files found' }];

  for (const stream of [false, true]) {
    it(`at the limit the agent is told; when it looks further its requests have no tools, and nothing that speaks of them; the other conversations go on (${stream ? 'streamed' : 'in one piece'})`, async () => {
      const { g, k, ask, bus } = await talk();
      g.limitLooks(k, 's1', 2);
      g.messageGoes(k, 's1');
      // (the conversation never shows more than one call: an agent with a small window shortens it after every step)
      const next = (session = 's1') => ask(found, session, stream);
      const free = [await ask([user('Review it')], 's1', stream), await next()];
      assert.deepEqual(free.map((r) => [r.tools, r.last]), [[2, 'Review it'], [2, 'No files found']]);
      const told = await next();
      assert.deepEqual([told.tools, told.last], [2, `No files found\n\n${enough(2, false)}`]);
      const closed = await next();
      assert.equal(closed.last, `No files found\n\n${enough(3, true)}`);
      assert.deepEqual(['tools', 'tool_choice', 'parallel_tool_calls'].filter((f) => f in closed.body!), []);
      assert.equal((await next('s2')).tools, 2, 'one it does not know has as many of its own');
      assert.deepEqual(bus.ofType('llm.enough').map((e) => e.data), [{ label: 'review:1', n: 2 }], 'said once');
      assert.deepEqual([(await next()).tools, (await next()).tools], [0, 0]);
      const endless = await next();
      assert.deepEqual([endless.status, endless.body], [400, undefined]);
      assert.match(endless.text, /goes on without end: it calls tools it does not have, after it looked things up 6 times/);
      // … and the next message begins anew
      g.messageGoes(k, 's1');
      assert.deepEqual([(await next()).last, (await next()).last, (await next()).last], ['No files found', 'No files found', `No files found\n\n${enough(2, false)}`]);
    });
  }

  it('what a sub-agent looks up counts for the message its agent was sent', async () => {
    const { g, k, ask, bus } = await talk();
    g.limitLooks(k, 's1', 3);
    g.messageGoes(k, 's1');
    const [own, sub, other] = [() => ask(found, 's1'), () => ask(found, 's1a', false, 's1'), () => ask(found, 's1b', false, 's1')];
    assert.deepEqual([(await own()).tools, (await sub()).tools, (await other()).last, (await other()).last], [2, 2, 'No files found', `No files found\n\n${enough(3, false)}`]);
    assert.deepEqual([(await sub()).tools, (await own()).tools], [0, 0]);
    assert.equal(bus.ofType('llm.enough').length, 1, 'the log has one line about it');
    g.messageGoes(k, 's1');
    assert.equal((await sub()).tools, 2);
  });

  it('an agent that ends the turn itself, because nothing new is found in it: that is said', async () => {
    const { bus, g } = await talk();
    const k = g.issueKey({ purpose: 'session', label: 's' });
    const ask = async (last: string, tools?: unknown[]): Promise<void> => { await (await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}` }, body: JSON.stringify({ model: 'auto', messages: [...found, user(last)], ...(tools ? { tools } : {}) }) })).text(); };
    const ended = "<system-reminder>Tool use has ended for this turn. 10 consecutive rounds added nothing. Answer the user's original request now.</system-reminder>";
    await ask('What is next?');
    assert.deepEqual([bus.ofType('llm.repeated').length, g.repeated(k)], [0, false]);
    await ask(ended);
    assert.deepEqual(bus.ofType('llm.repeated').map((e) => e.data), [{ label: 's' }]);
    assert.deepEqual([g.repeated(k), g.repeated(k), g.repeated('another')], [true, false, false], 'told once');
    // (a sub-agent that ended so: the one that started it goes on, with its tools)
    await ask(ended);
    await ask('The sub-agent says: nothing found.', [tool('grep')]);
    assert.equal(g.repeated(k), false);
  });

  it('… but one that calls tools it does not have ends alone: its agent still answers from what there is', async () => {
    const { g, k, ask } = await talk();
    g.limitLooks(k, 's1', 2);
    g.messageGoes(k, 's1');
    const sub = () => ask(found, 's1a', false, 's1');
    const all = [];
    for (let i = 0; i < 7; i++) all.push(await sub());
    assert.deepEqual(all.map((r) => [r.status, r.tools]), [[200, 2], [200, 2], [200, 2], [200, 0], [200, 0], [200, 0], [400, 0]]);
    const own = await ask(found, 's1');
    assert.deepEqual([own.status, own.tools, own.last], [200, 0, `No files found\n\n${enough(6, true)}`]);
  });

  it('only an answer the agent got counts: one that was refused as too long, and sent again after it was shortened, does not', async () => {
    let n = 0;
    const { g, k, ask } = await talk(() => (++n === 2 ? { status: 400, error: "This model's maximum context length is 64000 tokens" } : search()));
    g.limitLooks(k, 's1', 2);
    g.messageGoes(k, 's1');
    assert.deepEqual([(await ask(found, 's1')).status, (await ask([...found, ...found.slice(1)], 's1')).status], [200, 400]);
    assert.deepEqual([(await ask([user('A summary')], 's1')).last, (await ask(found, 's1')).last], ['A summary', `No files found\n\n${enough(2, false)}`]);
  });

  it('a run without limits looks up what it likes', async () => {
    const { ask } = await talk();
    let r = await ask(found, 's1');
    for (let i = 0; i < 40; i++) r = await ask(found, 's1');
    assert.deepEqual([r.status, r.tools, r.last], [200, 2, 'No files found']);
  });

  it('a conversation with none has no tools from the start, and no word about it', async () => {
    const { g, k, ask } = await talk();
    g.limitLooks(k, 's1', 0);
    g.messageGoes(k, 's1');
    const r = await ask([user('Answer from this')], 's1');
    assert.deepEqual([r.status, r.tools, r.last], [200, 0, 'Answer from this']);
  });

  it('an agent whose requests do not name their conversation: it is known by the message; two that were sent the same one by how they began', async () => {
    const { g, k, ask } = await talk();
    const turns: RunningTurn[] = [{ session: 's1', sent: 'Review part 1', asked: [] }, { session: 's2', sent: 'Check the places', asked: [] }];
    g.setTurns(k, () => turns);
    g.limitLooks(k, 's1', 2);
    g.limitLooks(k, 's2', 0);
    const one = () => ask([user('Review part 1'), ...found.slice(1)]);
    assert.equal((await ask([user('Check the places')])).tools, 0);
    assert.deepEqual([(await one()).tools, (await one()).tools, (await one()).last, (await one()).tools], [2, 2, `No files found\n\n${enough(2, false)}`, 0]);
    for (const note of ['A note', 'Another note']) {
      turns.forEach((t) => { t.sent = note; });
      for (const s of ['s1', 's2']) g.messageGoes(k, s);
      const both = () => ask([user('Review part 1'), { role: 'assistant', content: 'ok' }, user(note), ...found.slice(1)]);
      assert.deepEqual([(await both()).last, (await both()).last, (await both()).last, (await both()).tools], ['No files found', 'No files found', `No files found\n\n${enough(2, false)}`, 0], note);
      // (a message to the other one gives this one nothing, nor does the other one's end)
      g.messageGoes(k, 's2');
      assert.equal((await both()).tools, 0);
      const s2 = turns.pop()!;
      assert.equal((await both()).tools, 0);
      turns.push(s2);
      assert.equal((await ask([user('Check the places'), { role: 'assistant', content: 'ok' }, user(note)])).tools, 0, 'the other one never had any');
    }
  });

  it('… and one nobody saw before is held all the same, with as many again at the next message', async () => {
    const { g, k, ask } = await talk();
    const turns: RunningTurn[] = [{ session: 's1', sent: 'A note', asked: [] }, { session: 's2', sent: 'A note', asked: [] }];
    g.setTurns(k, () => turns);
    for (const s of ['s1', 's2']) g.limitLooks(k, s, 2);
    for (let i = 0; i < 2; i++) {
      g.messageGoes(k, 's1');
      const r = [];
      for (let j = 0; j < 4; j++) r.push((await ask([user('A note'), ...found.slice(1)])).tools);
      assert.deepEqual(r, [2, 2, 2, 0]);
    }
  });

  it('a call written as text where there are no tools any more: it is asked for its answer, not to call it', async () => {
    let n = 0;
    const { g, k, ask, sa } = await talk(() => (n++ ? { content: 'Nothing found.' } : { content: '[grep{pattern: "getConf"}]' }));
    g.limitLooks(k, 's1', 0);
    const r = await ask([user('Answer from this')], 's1', true);
    assert.match(r.text, /"finish_reason":"stop"/);
    assert.doesNotMatch(r.text, /getConf/, 'the call did not reach the agent');
    assert.match(String((sa.log[1].body.messages as Array<{ content: string }>).at(-1)!.content), /the tool grep written as text: nothing was run\. There are no tools here any more\. Give your answer now/);
    assert.equal((sa.log[1].body as { tools?: unknown }).tools, undefined);
  });
});
