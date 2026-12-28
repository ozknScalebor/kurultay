/**
 * How often an agent looks something up before it answers (src/agents/look-ups.ts): neither agent ends that by itself, and
 * a review in a big project searched for over an hour. The real agents go through it in test/agents/look-ups.test.ts.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { LlmGateway } from '../../src/agents/gateway.js';
import { enough, LookUps, withWord } from '../../src/agents/look-ups.js';
import type { RunningTurn } from '../../src/agents/summary.js';
import { startMockServer, type MockReply, type MockServerHandle } from '../../src/mock/server.js';
import { caps, config, recordingBus, routerFor } from '../helpers.js';

const user = (content: unknown) => ({ role: 'user', content });
/** calls of a tool, each with its answer (every one with the same id, as some servers give them) */
const calls = (n: number, name = 'grep', args = '{"pattern":"getConf"}') => Array.from({ length: n }, () => [{ role: 'assistant', content: '', tool_calls: [{ id: 'call_0', type: 'function', function: { name, arguments: args } }] }, { role: 'tool', tool_call_id: 'call_0', content: 'No files found' }]).flat();
const tool = (name: string) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: { pattern: { type: 'string' } } } } });

describe('what an agent looks up for a message', () => {
  it('so often it may, then it is told, and once it looks further it has no tools; calls of tools it was not given end it', () => {
    const l = new LookUps(3);
    const own = ['review_comment'];
    assert.deepEqual([0, 1, 2, 3, 3, 4, 5, 6, 7].map((n) => l.see([user('x'), ...calls(n)], own)), ['free', 'free', 'free', 'told', 'told', 'closed', 'closed', 'closed', 'endless']);
    assert.equal(l.n, 7);
  });

  it('several at once pass the limit: it is told all the same, before its tools go', () => {
    const l = new LookUps(3);
    assert.deepEqual([0, 9, 10].map((n) => l.see([user('x'), ...calls(n)], [])), ['free', 'told', 'closed']);
  });

  it('what it hands over with a tool of Kurultay\'s is none, whatever the agent calls that tool', () => {
    const l = new LookUps(2);
    const talk = [user('x'), ...calls(1), ...calls(4, 'kurultay_review_comment'), ...calls(4, 'mcp__kurultay__review_comment')];
    assert.equal(l.see([user('x')], ['review_comment']), 'free');
    assert.equal(l.see(talk, ['review_comment']), 'free');
    assert.equal(l.n, 1);
    assert.equal(l.see([...talk, ...calls(1)], ['review_comment']), 'told');
  });

  it('the next message has as many again; a conversation that was shortened goes on counting', () => {
    const l = new LookUps(3);
    l.see([user('x')], []);
    assert.equal(l.see([user('x'), ...calls(3)], []), 'told');
    l.again();
    assert.deepEqual([3, 5, 6].map((n) => l.see([user('x'), ...calls(n)], [])), ['free', 'free', 'told']);
    const s = new LookUps(6);
    assert.deepEqual([[user('x')], [user('x'), ...calls(3)], [user('a summary')], [user('a summary'), ...calls(1)]].map((m) => s.see(m, [])), ['free', 'free', 'free', 'free']);
    assert.equal(s.see([user('a summary'), ...calls(2)], []), 'told', '3 of them are gone with what was shortened, and the one made right before that');
  });

  it('none at all: no tools from the first request on', () => {
    const l = new LookUps(0);
    assert.deepEqual([0, 0, 2, 3].map((n) => l.see([user('x'), ...calls(n)], [])), ['closed', 'closed', 'closed', 'endless']);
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
  const talk = async (reply: () => MockReply = () => ({ content: 'ok' })) => {
    const sa = await startMockServer([{ id: 'm1', quality: 'good', tools: true, ctx: 64_000, handler: reply }]);
    servers.push(sa);
    const bus = recordingBus();
    const g = new LlmGateway(routerFor(config({ endpoints: [{ name: 'a', baseUrl: sa.url, apiKey: 'k' }] }), [caps('m1', 'a', { contextWindow: 64_000, nativeTools: true })], bus), bus);
    gateways.push(g);
    await g.start();
    const k = g.issueKey({ purpose: 'review', label: 'review:1', tools: [{ name: 'review_comment', description: '', inputSchema: {}, call: () => ({ ok: true, text: '' }) }] });
    /** a request of a conversation (`session`: named as OpenCode does; none: as Qwen Code) */
    const ask = async (messages: unknown[], session?: string, stream = false) => {
      const before = sa.log.length;
      const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}`, ...(session ? { 'x-opencode-session-id': session } : {}) }, body: JSON.stringify({ model: 'auto', stream, messages, tools: [tool('grep'), tool('kurultay_review_comment')], tool_choice: 'auto', parallel_tool_calls: true }) });
      const text = await res.text();
      const body = sa.log.slice(before)[0]?.body as { messages: Array<{ content: string }>; tools?: unknown[] } | undefined;
      return { status: res.status, text, body, tools: body?.tools?.length ?? 0, last: String(body?.messages.at(-1)?.content ?? '') };
    };
    return { g, k, sa, bus, ask };
  };

  it('at the limit the agent is told; when it looks further its requests have no tools, and nothing that speaks of them; the other conversations go on', async () => {
    const { g, k, ask, bus } = await talk();
    g.limitLooks(k, 's1', 2);
    g.messageGoes(k, 's1');
    const at = (n: number, session = 's1') => ask([user('Review it'), ...calls(n)], session);
    const free = [await at(0), await at(1)];
    assert.deepEqual(free.map((r) => [r.tools, r.last]), [[2, 'Review it'], [2, 'No files found']]);
    const told = await at(2);
    assert.deepEqual([told.tools, told.last], [2, `No files found\n\n${enough(2, false)}`]);
    const closed = await at(3);
    assert.equal(closed.last, `No files found\n\n${enough(3, true)}`);
    assert.deepEqual(['tools', 'tool_choice', 'parallel_tool_calls'].filter((f) => f in closed.body!), []);
    assert.equal((await at(9, 's2')).tools, 2, 'one it does not know has as many of its own');
    assert.deepEqual(bus.ofType('llm.enough').map((e) => e.data), [{ label: 'review:1', n: 2 }], 'said once');
    const endless = await at(6);
    assert.deepEqual([endless.status, endless.body], [400, undefined]);
    assert.match(endless.text, /goes on without end: it calls tools it does not have, after it looked things up 6 times/);
    // … and the next message begins anew
    g.messageGoes(k, 's1');
    assert.deepEqual([(await at(6)).tools, (await at(7)).tools], [2, 2]);
  });

  it('a run without limits looks up what it likes', async () => {
    const { ask } = await talk();
    const r = await ask([user('Do it'), ...calls(60)], 's1');
    assert.deepEqual([r.status, r.tools, r.last], [200, 2, 'No files found']);
  });

  it('a conversation with none has no tools from the start, and no word about it', async () => {
    const { g, k, ask } = await talk();
    g.limitLooks(k, 's1', 0);
    g.messageGoes(k, 's1');
    const r = await ask([user('Answer from this')], 's1');
    assert.deepEqual([r.status, r.tools, r.last], [200, 0, 'Answer from this']);
  });

  it('an agent whose requests do not name their conversation: it is known by the message; two that were sent the same one are held all the same', async () => {
    const { g, k, ask } = await talk();
    const turns: RunningTurn[] = [{ session: 's1', sent: 'Review part 1', asked: [] }, { session: 's2', sent: 'Check the places', asked: [] }];
    g.setTurns(k, () => turns);
    g.limitLooks(k, 's1', 2);
    g.limitLooks(k, 's2', 0);
    assert.equal((await ask([user('Review part 1')])).tools, 2);
    assert.equal((await ask([user('Check the places')])).tools, 0);
    assert.deepEqual([(await ask([user('Review part 1'), ...calls(2)])).last, (await ask([user('Review part 1'), ...calls(3)])).tools], [`No files found\n\n${enough(2, false)}`, 0]);
    turns.forEach((t) => { t.sent = 'A note'; });
    const both = (n: number) => ask([user('Review part 1'), { role: 'assistant', content: 'ok' }, user('A note'), ...calls(n)]);
    assert.deepEqual([(await both(0)).tools, (await both(1)).tools, (await both(2)).tools, (await both(3)).tools], [2, 2, 2, 0]);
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
