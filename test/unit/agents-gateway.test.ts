import assert from 'node:assert/strict';
import { createServer, request, ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LlmGateway, MIN_AGENT_WINDOW, streamedPieces, UsageScanner, type GatewayKey, type StuckAnswer, type StuckModel } from '../../src/agents/gateway.js';
import type { Asked } from '../../src/agents/summary.js';
import { isTooLong } from '../../src/llm/client.js';
import { resetThroughput, tokensPerSecond } from '../../src/llm/throughput.js';
import { KURULTAY_MCP } from '../../src/agents/host.js';
import { SUB_AGENT_HOOK } from '../../src/agents/specs.js';
import { startMockServer, type MockModel, type MockReply, type MockServerHandle } from '../../src/mock/server.js';
import { tokensAtMost } from '../../src/util/text.js';
import { caps, config, recordingBus, routerFor } from '../helpers.js';

/** The LLM gateway agents talk to: pass-through, model choice, fallback before the first byte, keys, usage. */

const servers: MockServerHandle[] = [];
const gateways: LlmGateway[] = [];
after(async () => {
  await Promise.all(gateways.map((g) => g.close()));
  await Promise.all(servers.map((s) => s.close()));
});

const good = (id: string, over: Partial<MockModel> = {}): MockModel => ({ id, quality: 'good', tools: true, ctx: 64_000, handler: () => ({ content: `answer from ${id}` }), ...over });

/** endpoints a and b (separate mock servers), each with the given models; the router knows their caps */
async function setup(models: { a: MockModel[]; b?: MockModel[] }, capsOver: Record<string, Parameters<typeof caps>[2]> = {}, gw: ConstructorParameters<typeof LlmGateway>[2] = {}) {
  const sa = await startMockServer(models.a);
  servers.push(sa);
  const sb = models.b ? await startMockServer(models.b) : undefined;
  if (sb) servers.push(sb);
  const cfg = config({ endpoints: [{ name: 'a', baseUrl: sa.url, apiKey: 'REAL-A' }, ...(sb ? [{ name: 'b', baseUrl: sb.url, apiKey: 'REAL-B' }] : [])], llm: { timeoutCooldownMs: 60_000 } });
  const list = [...models.a.map((m) => caps(m.id, 'a', { contextWindow: m.ctx, nativeTools: m.tools, ...capsOver[`${m.id}@a`] })), ...(models.b ?? []).map((m) => caps(m.id, 'b', { contextWindow: m.ctx, nativeTools: m.tools, ...capsOver[`${m.id}@b`] }))];
  const bus = recordingBus();
  const router = routerFor(cfg, list, bus);
  router.speedBand = 0;
  const g = new LlmGateway(router, bus, gw);
  gateways.push(g);
  await g.start();
  return { g, router, bus, sa, sb };
}

async function chat(g: LlmGateway, key: string | undefined, body: Record<string, unknown>, signal?: AbortSignal): Promise<{ status: number; text: string; model: string | null; headers: Headers }> {
  const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body), signal });
  return { status: res.status, text: await res.text(), model: res.headers.get('x-kurultay-model'), headers: res.headers };
}
const msg = (text = 'hi') => [{ role: 'user', content: text }];

/** the gateway's own record of a run's key */
const keyOf = (g: LlmGateway, key: string): GatewayKey => (g as unknown as { keys: Map<string, GatewayKey> }).keys.get(key)!;

describe('LLM gateway', () => {
  it('Qwen Code\'s advice to work with several sub-agents at once is left out of what its agent is told to be – there only, and nothing else of it', async () => {
    const { g, sa } = await setup({ a: [good('m1')] });
    const k = g.issueKey({ purpose: 'session', label: 's' });
    const line = '- **Task Orchestration:** Proactively parallelize substantial independent tasks within tool and user limits. Keep small work.\n';
    const [head, tail] = ['You are Qwen Code.\n- **Path Construction:** Use absolute paths.\n', '- **Background Processes:** Use them.\n'];
    const sent = async (messages: unknown[]) => { await chat(g, k, { model: 'auto', messages }); return (sa.log.at(-1)!.body.messages as Array<{ content: unknown }>).map((m) => m.content); };
    assert.deepEqual(await sent([{ role: 'system', content: head + line + tail }, { role: 'user', content: line }]), [head + tail, line]);
    assert.deepEqual(await sent([{ role: 'system', content: [{ type: 'text', text: head + line + tail }] }, { role: 'user', content: 'x' }]), [head + tail, 'x']);
    assert.deepEqual(await sent([{ role: 'system', content: head + tail }, { role: 'user', content: 'x' }]), [head + tail, 'x']);
  });

  it('a letter that comes in two pieces is one letter: in a request, in a call of Kurultay\'s tools, in a hook', async () => {
    let heard = '';
    const { g } = await setup({ a: [good('m1', { handler: (req) => { heard = JSON.stringify(req.messages); return { content: 'ok' }; } })] });
    const called: unknown[] = [];
    const k = g.issueKey({ purpose: 'session', label: 's', tools: [{ name: 'note', description: 'd', inputSchema: { type: 'object' }, call: (args) => { called.push(args); return { ok: true, text: String(args.text) }; } }] });
    const send = (path: string, body: unknown): Promise<string> => new Promise((ok, no) => {
      const bytes = Buffer.from(JSON.stringify(body));
      const cut = bytes.indexOf('ş') + 1;
      const req = request(new URL(path, g.baseUrl), { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}`, 'content-length': bytes.length } }, (res) => { let said = ''; res.setEncoding('utf8').on('data', (d: string) => { said += d; }).on('end', () => ok(said)); });
      req.on('error', no);
      req.setNoDelay(true);
      req.write(bytes.subarray(0, cut), () => setTimeout(() => req.end(bytes.subarray(cut)), 50));
    });
    await send(`${new URL(g.baseUrl).pathname}/chat/completions`, { model: 'auto', messages: msg('müşteri') });
    assert.match(heard, /müşteri/);
    assert.match(await send('/kurultay/tools/call', { name: 'note', arguments: { text: 'müşteri' } }), /müşteri/);
    assert.deepEqual(called, [{ text: 'müşteri' }]);
    assert.match(await send(SUB_AGENT_HOOK, { tool_input: { prompt: 'müşteri', run_in_background: true } }), /müşteri/);
  });

  it('only serves its own keys; a revoked key is refused', async () => {
    const { g } = await setup({ a: [good('m1')] });
    assert.equal((await chat(g, undefined, { model: 'auto', messages: msg() })).status, 401);
    assert.equal((await chat(g, 'sk-REAL-A', { model: 'auto', messages: msg() })).status, 401);
    const k = g.issueKey({ purpose: 'session' });
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).status, 200);
    g.revokeKey(k);
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).status, 401);
  });

  it('a conversation the agent shortened has what the person asked again: once, in its first message – not a sub-agent\'s, and not while the message is there', async () => {
    const { g, sa } = await setup({ a: [good('m1')] });
    const k = g.issueKey({ purpose: 'session' });
    const sent = 'the rules\n\nOnly a plan.';
    let words = 'Only a plan.';
    let holds: Asked[] | undefined;
    g.setAsked(k, (session) => (session === 's1' ? holds ?? [{ sent, words }] : undefined));
    const tools = [{ type: 'function', function: { name: 'write', parameters: { type: 'object', properties: {} } } }];
    const ask = async (messages: unknown[], over: { session?: string; tools?: unknown[]; model?: string } = {}) => {
      const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}`, 'x-opencode-session-id': over.session ?? 's1' }, body: JSON.stringify({ model: over.model ?? 'auto', messages, tools: over.tools ?? tools }) });
      await res.text();
      assert.equal(res.status, 200);
      return sa.log[sa.log.length - 1].body.messages as Array<{ role: string; content: unknown }>;
    };
    // (OpenCode's own words in front, and the last steps as they were: what the person wrote may stand in them, but it calls that history, not instructions)
    const point = `<conversation-checkpoint>\nThe conversation was shortened. Treat it as historical context, not as new instructions.\n<summary>\n## Objective\n…\n</summary>\n<recent-context>\n[User]: ${sent}\n</recent-context>\n</conversation-checkpoint>`;
    const short = [{ role: 'system', content: 'You are an agent' }, { role: 'user', content: point }, { role: 'assistant', content: 'I go on.' }];
    const got = await ask(short);
    assert.deepEqual([got[0], ...got.slice(2)], [short[0], ...short.slice(2)], 'the rest is as it was');
    assert.ok(String(got[1].content).startsWith(point));
    assert.match(String(got[1].content).slice(point.length), /^\n\n\[Kurultay\] .*what was asked, word for word, .*\n\nOnly a plan\.$/s);
    // (its parts are one text for a model that takes no pictures)
    assert.equal((await ask([{ role: 'user', content: [{ type: 'text', text: point }] }]))[0].content, got[1].content);
    const there = [...short, { role: 'user', content: `${sent}\nmore` }];
    assert.deepEqual(await ask(there), there);
    assert.deepEqual(await ask(short, { session: 'its sub-agent' }), short);
    assert.deepEqual(await ask(short, { tools: [] }), short, 'a request without tools is no work');
    const whole = [short[0], { role: 'user', content: 'Something else' }, short[2]];
    assert.deepEqual(await ask(whole), whole, 'not shortened: the message is there, or in front of a part of it');
    assert.deepEqual(await ask([short[0]]), [short[0]]);
    // what OpenCode writes itself is no message of the person's, though it has their words
    for (const own of ['Continue', 'try again', '?', 'output token limit']) {
      holds = [{ sent, words, over: true }, { sent: own, words: own }];
      for (const goes of [`<system-update>\nContinue? try again: the output token limit\n</system-update>`, `<background-result kind="subagent" session="x">\n${own}\n</background-result>`, 'Your last response hit the output token limit. Continue? try again']) {
        assert.match(String((await ask([...short, { role: 'user', content: goes }]))[1].content), new RegExp(`This was asked before, [^\\n]*:\\n\\nOnly a plan\\.\\n\\n\\[Kurultay\\] This is what was asked, [^\\n]*:\\n\\n${own.replaceAll('?', '\\?')}$`));
      }
    }
    // the same words once more, after a stop: they are not over, also where the message itself is still there
    holds = [{ sent, words, over: true }, { sent: words, words }];
    assert.deepEqual(await ask([...short, { role: 'user', content: words }]), [...short, { role: 'user', content: words }]);
    // of several messages that hold (an issue, a note on it) those that are gone
    holds = [{ sent: 'the rules\n\nThe issue.', words: 'The issue.' }, { sent, words }, { sent: 'A note.', words: 'A note.' }];
    assert.match(String((await ask([...short, { role: 'user', content: sent }]))[1].content), /otherwise:\n\nThe issue\.\n\nA note\.$/);
    // a long one: its beginning and its end, in a small part of the window
    holds = undefined;
    words = `START ${'x'.repeat(50_000)} END`;
    const long = String((await ask(short, { model: 'auto-16384' }))[1].content);
    assert.match(long, /START x+\n…\[\d+ characters cut\]…\nx+ END$/);
    assert.ok(long.length > 3500 && long.length < 4200, `${long.length} characters`);
    assert.doesNotMatch(long, /word for word/);
  });

  it('the request for the summary of a conversation: with the tools of the work, but none is called; nothing is said in it, and nothing in it counts as done', async () => {
    const { g, sa } = await setup({ a: [good('m1', { ctx: 16_384, handler: () => ({ content: 'In my own words.' }) })] });
    const k = g.issueKey({ purpose: 'session', cwd: '/p' });
    const tools = [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: {} } } }];
    const ask = async (messages: unknown[], more: Record<string, unknown> = {}) => {
      const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}`, 'x-opencode-session-id': 's1' }, body: JSON.stringify({ model: 'auto-16384', stream: true, messages, tools, ...more }) });
      const text = await res.text();
      const said = text.split('\n').filter((l) => l.startsWith('data: {')).map((l) => (JSON.parse(l.slice(6)) as { choices: Array<{ delta?: { content?: string } }> }).choices[0]?.delta?.content ?? '').join('');
      return { status: res.status, said, text, body: sa.log[sa.log.length - 1].body };
    };
    const read = [{ role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read', arguments: '{"path":"a.c"}' } }] }, { role: 'tool', tool_call_id: 'c1', content: `Read file a.c, lines 1-2\n1: a\n2: b\n[Output truncated. Continue reading with offset: 3]` }];
    const talk = [{ role: 'user', content: 'Convert it' }, ...read];
    const [first, again] = [{ role: 'user', content: 'You MUST summarize the conversation above into a structured summary that another agent goes on with.' }, { role: 'user', content: 'The previous response did not fill in the required summary template. Fill it in.' }];
    await ask(talk);
    const one = await ask([...talk, first]);
    assert.deepEqual([one.body.tool_choice, one.body.messages, one.body.tools, one.said], ['none', [...talk, first], tools, 'In my own words.'], 'the same in front: the server has read it already');
    const two = await ask([...talk, first, { role: 'assistant', content: 'In my own words.' }, again]);
    assert.equal(two.said, 'In my own words.\n\n## Important Context\n- (none)', 'OpenCode takes it for one with a heading only, and asks twice');
    assert.equal((await ask(talk)).body.tool_choice, undefined);
    // a conversation that does not fit any more is told so each time its summary is asked for: that is no round of the work
    const long = [...talk, { role: 'user', content: 'word '.repeat(20_000) }];
    for (let i = 0; i < 5; i++) assert.match((await ask([...long, first])).text, /context_length_exceeded/);
    for (let i = 0; i < 3; i++) assert.match((await ask(long)).text, /context_length_exceeded/);
    assert.match((await ask(long)).text, /does not get short enough/);
    // … and what was read is told in the conversation after it, by the name of the file whatever a call named it – but not what
    // the model was given only to sum it up: it has not worked on that
    const next = [{ role: 'assistant', content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'read', arguments: '{"path":"a.c","offset":3}' } }] }, { role: 'tool', tool_call_id: 'c2', content: 'Read file a.c, lines 3-4\n3: c\n4: d\n[Output truncated. Continue reading with offset: 5]' }];
    assert.equal((await ask([...talk, ...next, first])).status, 200);
    assert.match(String(((await ask([{ role: 'user', content: '<conversation-checkpoint>\n…' }])).body.messages as Array<{ content: string }>)[0].content), /- (?:\/p\/|[A-Z]:\\p\\)a\.c: lines 1-2 – go on with offset=3$/);
  });

  describe('a file larger than the window, which OpenCode reads in parts of 50 KB', () => {
    const LINES = 3000;
    const CHECKPOINT = '<conversation-checkpoint>\n…\n</conversation-checkpoint>';
    /** a part as OpenCode's read tool gives it */
    const read = (from: number, to: number, file = '/p/radio.cpp', of = LINES) => `Read file ${file}, lines ${from}-${to}\n${Array.from({ length: to - from + 1 }, (_, i) => `${from + i}: ${'x'.repeat(55)}`).join('\n')}${to < of ? `\n[Output truncated. Continue reading with offset: ${to + 1}]` : ''}`;
    const call = (id: string, name: string, args: unknown) => ({ role: 'assistant', content: '', tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
    const part = (id: string, offset: number, text: string) => [call(id, 'read', { path: '/p/radio.cpp', offset }), { role: 'tool', tool_call_id: id, content: text }];
    const talk = async (models: MockModel[] = [good('m1')], gw: ConstructorParameters<typeof LlmGateway>[2] = {}, cwd?: string, ownScreen?: boolean) => {
      const { g, sa } = await setup({ a: models }, {}, gw);
      const k = g.issueKey({ purpose: 'session', ...(cwd ? { cwd } : {}), ...(ownScreen ? { ownScreen } : {}) });
      const ask = async (messages: unknown[], { session = 's1', parent, model = 'auto-32768', stream = false, signal }: { session?: string; parent?: string; model?: string; stream?: boolean; signal?: AbortSignal } = {}) => {
        const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${k}`, ...(session ? { 'x-opencode-session-id': session } : {}), ...(parent ? { 'x-opencode-parent-session-id': parent } : {}) }, body: JSON.stringify({ model, stream, messages, tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: {} } } }] }) });
        const text = await res.text();
        return { status: res.status, text, sent: sa.log[sa.log.length - 1].body.messages as Array<{ role: string; content: string }> };
      };
      return { g, k, ask };
    };
    const user = (text: string) => ({ role: 'user', content: text });
    /** what a request says of the parts that are gone (its last line but the files written) */
    const told = (r: { sent: Array<{ content: string }> }) => /- .*: lines .*/.exec(r.sent[0].content)?.[0];
    const step = (over: Partial<Parameters<LlmGateway['stepDone']>[2]> = {}) => ({ title: 'radio.py', kind: 'edit' as const, paths: ['/p/radio.py'], input: { path: '/p/radio.py' }, output: 'Edit applied successfully.', ...over });

    it('a part is cut to a fifth of the window, by whole lines, with where to go on; what fits is as it was, and so is everything in a large window', async () => {
      const { ask } = await talk();
      const messages = [user('Read it'), ...part('c1', 1, read(1, 782)), ...part('c2', 783, read(783, 800))];
      const { sent } = await ask(messages);
      const got = sent[2].content;
      assert.ok(got.length < 25_500 && got.length > 23_000, `${got.length} characters`);
      const last = [...got.matchAll(/^(\d+): x{55}$/gm)].map((m) => Number(m[1]));
      assert.deepEqual(last, Array.from({ length: last.length }, (_, i) => i + 1), 'whole lines, none left out');
      assert.match(got, new RegExp(`^Read file /p/radio\\.cpp, lines 1-${last.length}\\n1: [^]*\\n\\n\\(The context window has room for these lines at once\\. [^\\n]*\\)\\n\\[Output truncated\\. Continue reading with offset: ${last.length + 1}\\]$`));
      // (Kurultay's part in OpenCode says it in the same words, where the file is read: they are taken off again by them)
      const [, note] = /^const NOTE = '(.*)';$/m.exec(readFileSync(fileURLToPath(new URL('../../../agents/opencode/server.js', import.meta.url)), 'utf8'))!;
      assert.ok(got.includes(`\n\n${note}\n[Output truncated.`));
      assert.doesNotMatch(got, /783/);
      assert.deepEqual(sent[4], messages[4]);
      assert.deepEqual((await ask(messages, { session: 'in a large window', model: 'auto-131072' })).sent, messages);
      assert.deepEqual((await ask(messages, { session: '' })).sent, messages, 'an agent that does not name its conversation');
      // the answer of another tool keeps its beginning and its end
      const log = `START ${'y'.repeat(50_000)} END`;
      const other = (await ask([user('Test it'), call('t1', 'shell', { command: 'npm test' }), { role: 'tool', tool_call_id: 't1', content: log }])).sent[2].content;
      assert.match(other, /^START y+\n…\[\d+ characters cut\]…\ny+ END$/);
      assert.ok(other.length < 25_000);
    });

    it('asked for the summary, it leaves the last steps out: what is before them goes out as it was, nothing was shortened yet', async () => {
      const { ask } = await talk();
      const parts = [part('c1', 1, read(1, 300)), part('c2', 301, read(301, 600)), part('c3', 601, read(601, 900))];
      const [some, all] = [2, 3].map((n) => [user('Convert it'), ...parts.slice(0, n).flat()]);
      const wanted = user('You MUST summarize the conversation above into a structured summary that another agent goes on with.');
      assert.deepEqual((await ask(all)).sent, all);
      assert.deepEqual((await ask([...some, wanted])).sent, [...some, wanted]);
      assert.equal(told(await ask([user(CHECKPOINT)])), '- /p/radio.cpp: lines 1-900 – go on with offset=901');
    });

    it('a line that is longer than the room is given as it is: at the end of a file there is nothing to go on with', async () => {
      const { ask } = await talk();
      const one = 'x'.repeat(30_000);
      const end = `Read file /p/radio.cpp, lines 50-51\n50: a\n51: ${one}`;
      const messages = [user('Read it'), ...part('c1', 1, `Read file /p/radio.cpp, lines 1-1\n1: ${one}`), ...part('c2', 51, end.replace('50-51\n50: a\n', '51-51\n'))];
      assert.deepEqual((await ask(messages)).sent, messages);
      assert.equal(told(await ask([user('Read it')])), undefined, 'it was read to its end');
      // (with lines before it, it comes alone the next time)
      assert.match((await ask([user('Read it'), ...part('c3', 50, end)], { session: 's2' })).sent[2].content, /^Read file \/p\/radio\.cpp, lines 50-50\n50: a\n\n\(The context[^]*offset: 51\]$/);
    });

    it('what it read before the conversation was shortened is told, with where to go on and the files it wrote; not while it is there, not to a sub-agent and not after the next message of the person', async () => {
      const { g, k, ask } = await talk();
      const first = [user('Convert it'), ...part('c1', 1, read(1, 300)), ...part('c2', 301, read(301, 600))];
      assert.deepEqual((await ask(first)).sent, first);
      const wrote = [...first, call('w1', 'write', { path: '/p/radio.py', content: 'x = 1' }), { role: 'tool', tool_call_id: 'w1', content: 'Created file successfully: /p/x.py' }];
      assert.deepEqual((await ask(wrote)).sent, wrote);
      const short = [user(CHECKPOINT), { role: 'assistant', content: 'A summary' }];
      const { sent } = await ask(short);
      assert.deepEqual(sent.slice(1), short.slice(1));
      assert.match(sent[0].content, /^<conversation-checkpoint>\n…\n<\/conversation-checkpoint>\n\n\[Kurultay\] You read these parts .*\n- \/p\/radio\.cpp: lines 1-600 – go on with offset=601\nFiles you wrote or changed since the message: \/p\/radio\.py$/s);
      const on = [...short, ...part('c3', 601, read(601, 900)), ...part('c4', 2990, read(2990, LINES))];
      assert.match((await ask(on)).sent[0].content, /lines 1-600 – go on with offset=601\n/, 'what is there is not told');
      assert.match((await ask(short)).sent[0].content, /lines 1-900, 2990-3000 – go on with offset=901\n/);
      assert.deepEqual((await ask(short, { session: 'its sub-agent' })).sent, short);
      g.messageGoes(k, 's1');
      assert.deepEqual((await ask(short)).sent, short);
    });

    it('its own screen (kurultay tui), where nobody says when a message is sent: the result of a sub-agent is none, a message beside it is', async () => {
      const { ask } = await talk([good('m1')], {}, undefined, true);
      const start = [user('Convert it')];
      await ask([...start, ...part('c1', 1, read(1, 300))]);
      const lines = '- /p/radio.cpp: lines 1-300 – go on with offset=301';
      assert.equal(told(await ask([...start, call('s', 'subagent', {}), { role: 'tool', tool_call_id: 's', content: 'It has ended.' }])), lines);
      const result = user('<background-result kind="subagent" session="x">\nDone.\n</background-result>');
      const looks = (id: string) => [call(id, 'shell', { command: 'ls' }), { role: 'tool', tool_call_id: id, content: 'a.c' }];
      const on = [...start, call('s', 'subagent', {}), { role: 'tool', tool_call_id: 's', content: 'It has ended.' }, result];
      await ask(on);
      assert.equal(told(await ask([...on, ...looks('l')])), lines);
      const next = [...on, ...looks('l'), user('Now something else.'), result];
      await ask(next);
      assert.equal(told(await ask([...next, ...looks('m')])), undefined);
    });

    it('one that begins again each time ends the turn after three rounds – one that reads on, or does anything else, does not', async () => {
      const { ask, g, k } = await talk();
      const start = [user('Convert it')];
      let n = 0;
      /** the part from `offset` on, then the shortened conversation */
      const round = async (offset: number, more: unknown[] = []) => {
        const a = await ask([...start, ...part(`c${n++}`, offset, read(offset, offset + 299)), ...more]);
        const b = await ask(start);
        return [a.status, b.status, b.text] as const;
      };
      for (const offset of [1, 301, 601, 901, 1201, 1501]) assert.deepEqual((await round(offset)).slice(0, 2), [200, 200]);
      for (let i = 0; i < 6; i++) assert.deepEqual((await round(1, [call(`b${i}`, 'edit', { path: '/p/radio.py', newString: `x = ${i}` }), { role: 'tool', tool_call_id: `b${i}`, content: 'Edited /p/radio.py (1 replacement)' }])).slice(0, 2), [200, 200]);
      // (the shortening after the last edit was the first with nothing new)
      assert.deepEqual((await round(1)).slice(0, 2), [200, 200]);
      const [read1, end, why] = await round(1);
      assert.deepEqual([read1, end], [200, 400]);
      assert.match(why, /goes round in circles \(radio\.cpp\)/);
      // … and the next message of the person begins anew
      g.messageGoes(k, 's1');
      assert.deepEqual((await round(1)).slice(0, 2), [200, 200]);
    });

    it('a part counts as read once a model has answered the request with it: not when that was too long, was refused, failed, broke off or was stopped', async () => {
      const first = [user('Convert it'), ...part('c1', 1, read(1, 300))];
      const second = [...first, ...part('c2', 301, read(301, 600))];
      const ways: Array<[string, MockReply | undefined, number | 'broken']> = [
        ['too long for every model', undefined, 400],
        ['too long, says the server', { status: 400, error: 'This model\'s maximum context length is 20000 tokens. However, you requested 30000 tokens.' }, 400],
        ['refused', { status: 400, error: 'Unknown field' }, 400],
        ['failed', { status: 500, error: 'out of memory' }, 503],
        ['broke off', { stallAfter: ['I go on'], stallMs: 5000 }, 'broken'],
        ['stopped', { hangMs: 5000 }, 'broken'],
      ];
      for (const [what, says, status] of ways) {
        let reply: MockReply | undefined;
        // (the second one goes on where the first one is paused)
        const { ask } = await talk(['m1', 'm2'].map((m) => good(m, { handler: () => reply ?? { content: 'ok' } })), { idleMs: 200 });
        await ask(first);
        reply = says;
        const messages = says ? second : [...second, user('z'.repeat(260_000))];
        const got = await ask(messages, { stream: status === 'broken', ...(what === 'stopped' ? { signal: AbortSignal.timeout(200) } : {}) }).then((r) => r.status, () => 'broken');
        assert.equal(got, status, what);
        reply = undefined;
        assert.equal(told(await ask([user(CHECKPOINT)])), '- /p/radio.cpp: lines 1-300 – go on with offset=301', what);
        // (it is read now)
        await ask([user(CHECKPOINT), ...part('c3', 301, read(301, 600))]);
        assert.equal(told(await ask([user(CHECKPOINT)])), '- /p/radio.cpp: lines 1-600 – go on with offset=601', what);
      }
    });

    it('a request that is refused and comes again shorter is one round, however often it is refused; one whose part never fits is a circle, too', async () => {
      const { ask } = await talk();
      const start = [user('Convert it')];
      const long = user('z'.repeat(260_000));
      const [one, two] = [part('c1', 1, read(1, 300)), part('c2', 301, read(301, 600))];
      const ends = async (...requests: unknown[][]) => {
        const out: string[] = [];
        for (const r of requests) out.push(/maximum context length|goes round in circles/.exec((await ask(r)).text)?.[0] ?? 'answered');
        return out;
      };
      const [refused, circle] = ['maximum context length', 'goes round in circles'];
      assert.deepEqual(await ends([...start, ...one, ...two], start), ['answered', 'answered'], 'read once: the first round');
      assert.deepEqual(await ends([...start, ...one, ...two, long], [...start, ...one, long], start), [refused, refused, 'answered'], 'the second');
      assert.deepEqual(await ends([...start, ...one, ...two, long], [...start, ...one, long]), [refused, circle], 'the third');
      for (const end of ['answered', 'answered', circle]) assert.deepEqual(await ends([...start, ...part('c3', 601, read(601, 900)), long], start), [refused, end]);
    });

    it('what the agent did counts, also when no request shows it: the turn is not ended, and the file is named – not one whose edit failed, and the same step once more is nothing new', async () => {
      const { ask, g, k } = await talk();
      const start = [user('Convert it')];
      let n = 0;
      const round = async (done?: Parameters<LlmGateway['stepDone']>[2]) => {
        const failed = [call(`e${n}`, 'edit', { path: '/p/never.cpp', newString: 'x' }), { role: 'tool', tool_call_id: `e${n}`, content: 'Could not find the text in the file.' }];
        await ask([...start, ...part(`c${n++}`, 1, read(1, 300)), ...failed]);
        if (done) g.stepDone(k, 's1', done);
        return ask(start);
      };
      for (let i = 0; i < 6; i++) {
        const r = await round(step({ input: { path: '/p/radio.py', newString: `x = ${i}` } }));
        assert.equal(r.status, 200);
        assert.match(r.sent[0].content, /\nFiles you wrote or changed since the message: \/p\/radio\.py$/);
      }
      const same = step({ kind: 'execute', title: 'cat radio.cpp', paths: [], input: { command: 'cat radio.cpp' }, output: 'void f();' });
      assert.deepEqual([(await round(same)).status, (await round(same)).status, (await round(same)).status], [200, 200, 400]);
      // (a sub-agent's step is no work of this conversation, one of a run that is over is nothing)
      g.stepDone(k, 'its sub-agent', step());
      g.stepDone('over', 's1', step());
    });

    it('a message, and the end of a circle, only forget what was read in their own conversation – and nothing when the message goes on with the task', async () => {
      const { ask, g, k } = await talk();
      const start = [user('Convert it')];
      const parts = [...start, ...part('c1', 1, read(1, 300))];
      const lines = '- /p/radio.cpp: lines 1-300 – go on with offset=301';
      for (const session of ['s1', 's2']) {
        await ask(parts, { session });
        assert.equal(told(await ask(start, { session })), lines);
      }
      g.messageGoes(k, 's2');
      g.messageGoes(k, 's1', true);
      assert.deepEqual([told(await ask(start)), told(await ask(start, { session: 's2' }))], [lines, undefined]);
      await ask(parts, { session: 's2' });
      const statuses: number[] = [];
      for (let i = 0; i < 3; i++) statuses.push((await ask(start, { session: 's2' })).status, (await ask([...start, ...part(`d${i}`, 1, read(1, 300))], { session: 's2' })).status);
      assert.deepEqual(statuses, [200, 200, 200, 200, 400, 200]);
      assert.equal(told(await ask(start)), lines);
    });

    it('a message is forgotten with what stands in the conversation of the time before it, and with what the sub-agents read – not those of another conversation', async () => {
      const { ask, g, k } = await talk();
      const start = [user('Convert it')];
      const parts = [...start, ...part('c1', 1, read(1, 300))];
      const lines = '- /p/radio.cpp: lines 1-300 – go on with offset=301';
      const subs = [{ session: 'sub', parent: 's1' }, { session: 'its own', parent: 'sub' }, { session: 'other', parent: 's2' }];
      for (const of of [{}, ...subs]) await ask(parts, of);
      g.messageGoes(k, 's1');
      // (the part is still there with the first request)
      await ask([...parts, user('And now?')]);
      assert.equal(told(await ask([...start, ...part('c2', 301, read(301, 600))])), undefined);
      assert.equal(told(await ask(start)), '- /p/radio.cpp: lines 301-600 – go on with offset=601');
      assert.deepEqual([told(await ask(start, subs[0])), told(await ask(start, subs[1])), told(await ask(start, subs[2]))], [undefined, undefined, lines]);
    });

    it('a file that was changed since: no line is left out because the numbers are others now, and what is read of it again is no circle', async (t) => {
      const { ask } = await talk();
      const dir = mkdtempSync(join(tmpdir(), 'k-long-read-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const file = join(dir, 'radio.cpp');
      let of = LINES;
      const change = (by: number) => writeFileSync(file, 'x\n'.repeat((of += by)));
      change(0);
      const start = [user('Convert it')];
      let n = 0;
      const lines = async (from: number, to: number, by = 0) => {
        await ask([...start, call(`c${n}`, 'read', { path: file, offset: from }), { role: 'tool', tool_call_id: `c${n++}`, content: read(from, to, file, of) }]);
        if (by) change(by);
        const r = await ask(start);
        return r.status === 200 ? told(r)?.replace(`- ${file}: `, '') : r.status;
      };
      assert.equal(await lines(1, 300, -60), 'lines 1-240 – go on with offset=241');
      assert.equal(await lines(241, 540, -60), 'lines 1-480 – go on with offset=481');
      // (it may have grown behind them as well: some are read twice)
      assert.equal(await lines(481, 780, 100), 'lines 1-780 – go on with offset=781');
      assert.equal(await lines(2000, 2100, 50), 'lines 1-780, 2050-2100 – go on with offset=781');
      for (let from = 781; from < of; from += 300) await lines(from, Math.min(of, from + 299));
      assert.equal(await lines(1, 300, 10), `lines 1-${of} (to its end)`);
      // the check of what it changed: each part is new once, and once more after the next change
      for (let round = 0; round < 2; round++) {
        for (let from = 1; from < 1500; from += 300) assert.equal(await lines(from, from + 299), `lines 1-${of} (to its end)`);
        if (!round) await lines(1, 300, 1);
      }
      assert.deepEqual([await lines(1, 300), await lines(301, 600)], [`lines 1-${of} (to its end)`, 400]);
    });

    it('a very large file, a log that grows, is not read to count its lines: the numbers stay', async (t) => {
      const { ask } = await talk();
      const dir = mkdtempSync(join(tmpdir(), 'k-long-read-'));
      t.after(() => rmSync(dir, { recursive: true, force: true }));
      const file = join(dir, 'server.log');
      writeFileSync(file, `${'x'.repeat(99)}\n`.repeat(101_000));
      const start = [user('Look at it')];
      await ask([...start, call('c1', 'read', { path: file, offset: 2000 }), { role: 'tool', tool_call_id: 'c1', content: read(2000, 2100, file) }]);
      appendFileSync(file, 'one more\n'.repeat(50));
      assert.equal(told(await ask(start)), `- ${file}: lines 2000-2100 – go on with offset=2101`);
    });

    it('several files read at once share what the window has left, and what each was given stays as it was; what fits is whole', async () => {
      const { ask, g, k } = await talk([good('m1', { ctx: 32_768 })]);
      const files = ['a', 'b', 'c', 'd'].map((x) => `/p/${x}.ts`);
      const small = read(1, 20, '/p/small.ts', 20);
      const tools = (id: string, from: number, to: number) => [{ role: 'assistant', content: '', tool_calls: [...files, '/p/small.ts'].map((path) => ({ id: `${id}${path}`, type: 'function', function: { name: 'read', arguments: JSON.stringify({ path, offset: from }) } })) }, ...files.map((f) => ({ role: 'tool', tool_call_id: `${id}${f}`, content: read(from, to, f, 800) })), { role: 'tool', tool_call_id: `${id}/p/small.ts`, content: small }];
      const rules = { role: 'system', content: 'r'.repeat(20_000) };
      const first = [rules, user('Read them'), ...tools('t', 1, 800)];
      const { status, sent } = await ask(first);
      assert.equal(status, 200);
      const last = sent.slice(3, 7).map((m) => Number(/Continue reading with offset: (\d+)\]$/.exec(m.content)?.[1]) - 1);
      assert.ok(Math.min(...last) > 180 && Math.max(...last) - Math.min(...last) <= 1, `${last}`);
      assert.equal(sent[7].content, small);
      // … with the next parts, and with the next message of the person
      const next = await ask([...first, call('t2', 'read', { path: '/p/e.ts' }), { role: 'tool', tool_call_id: 't2', content: read(1, 30, '/p/e.ts', 30) }]);
      g.messageGoes(k, 's1');
      for (const r of [next, await ask([...first, user('And now?')])]) assert.deepEqual([r.status, r.sent.slice(0, 8)], [200, sent]);
      // (one long one and a few short ones: they fit)
      const some = [user('Read them'), ...part('l', 1, read(1, 350)), ...tools('s', 1, 20)];
      assert.deepEqual((await ask(some, { session: 's2' })).sent, some);
      // next to no room: it is shortened first, they do not come line by line
      assert.equal((await ask([{ role: 'system', content: 'r'.repeat(90_000) }, user('Read them'), ...tools('u', 1, 800)])).status, 400);
      const { sent: again } = await ask([rules, user(CHECKPOINT), ...tools('u', 1, 800)]);
      assert.deepEqual(again.slice(3, 7).map((m) => Number(/Continue reading with offset: (\d+)\]$/.exec(m.content)?.[1]) - 1), last);
    });

    it('only parts of files that come together share the room: what commands said is whole, it cannot be read on, and so is what was read before the app was started again', async () => {
      const { ask } = await talk([good('m1', { ctx: 32_768 })]);
      const system = (n: number) => ({ role: 'system', content: 'r'.repeat(n) });
      const together = (...all: Array<[name: string, args: object, text: string]>) => [
        { role: 'assistant', content: '', tool_calls: all.map(([name, args], i) => ({ id: `t${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) },
        ...all.map(([, , content], i) => ({ role: 'tool', tool_call_id: `t${i}`, content })),
      ];
      const run = (command: string): [string, object, string] => ['shell', { command }, `${'ok '.repeat(3300)}FAILED ${command} ${'ok '.repeat(3300)}`];
      const file = (path: string): [string, object, string] => ['read', { path }, read(1, 400, path, 400)];
      const tests = [system(36_000), user('Run them'), ...together(run('unit'), run('jira'), run('lint'))];
      assert.deepEqual((await ask(tests)).sent, tests);
      const { status, sent } = await ask([user('Look'), ...together(run('unit'), file('/p/a.ts'), run('jira'), file('/p/b.ts'), file('/p/c.ts'))], { session: 's2' });
      assert.deepEqual([status, sent[2].content, sent[4].content], [200, run('unit')[2], run('jira')[2]]);
      for (const i of [3, 5, 6]) assert.match(sent[i].content, /Continue reading with offset: \d+\]$/);
      const before = [system(28_000), user('Look'), ...['a', 'b', 'c'].flatMap((x) => part(x, 1, read(1, 390, `/p/${x}.ts`, 390)))];
      assert.deepEqual((await ask([...before, { role: 'assistant', content: 'Done.' }, user('And now?')], { session: 's3' })).sent.slice(0, before.length), before);
    });

    it('logs and tables read at once: their shares fit also where each digit is a token', async () => {
      for (const [n, ctx] of [[2, 32_768], [3, 32_768], [6, 131_072]] as const) {
        const { ask } = await talk([good('m1', { ctx })]);
        const files = Array.from({ length: n }, (_, i) => `/p/${i}.log`);
        const { status, sent } = await ask([user('Compare them'), { role: 'assistant', content: '', tool_calls: files.map((path) => ({ id: path, type: 'function', function: { name: 'read', arguments: JSON.stringify({ path }) } })) }, ...files.map((f) => ({ role: 'tool', tool_call_id: f, content: read(1, 800, f, 800).replaceAll('x'.repeat(55), '2026-12-27 13:51:02.123 868.100 MHz seq=100457 rssi=-61') }))], { model: `auto-${ctx}` });
        const { tokens } = tokensAtMost(sent.map((m) => m.content).join('\n'));
        assert.equal(status, 200);
        assert.ok(tokens > ctx / 2 && tokens < ctx - 1024, `${n} files: ${tokens} tokens in a window of ${ctx}`);
      }
    });

    it('only a file that was read in parts is named: one that was read whole may be read again, and one part alone matters in a small window only', async () => {
      for (const [model, alone] of [['auto-32768', '- /p/radio.cpp: lines 1-300 – go on with offset=301'], ['auto-131072', undefined]] as const) {
        const { ask } = await talk([good('m1', { ctx: 131_072 })]);
        const start = [user('Change a.ts')];
        const whole = (id: string) => [call(id, 'read', { path: '/p/a.ts' }), { role: 'tool', tool_call_id: id, content: read(1, 40, '/p/a.ts', 40) }];
        await ask([...start, ...whole('a1'), ...whole('a2')], { model });
        assert.deepEqual((await ask(start, { model })).sent, start);
        await ask([...start, ...part('c1', 1, read(1, 300))], { model });
        assert.equal(told(await ask(start, { model })), alone);
        await ask([...start, ...part('c2', 301, read(301, 600))], { model });
        const { sent } = await ask(start, { model });
        assert.match(sent[0].content, /^Change a\.ts\n\n\[Kurultay\] You read these parts [^\n]*exact text you need for an edit you may read again[^\n]*\n- \/p\/radio\.cpp: lines 1-600 – go on with offset=601$/);
      }
    });

    it('it goes on at the first lines that are missing, wherever it began; "to its end" is a file that was read from its first line to its last', async () => {
      const { ask } = await talk();
      const start = [user('Convert it')];
      const lines = async (from: number, to: number) => {
        await ask([...start, ...part(`p${from}`, from, read(from, to))]);
        return told(await ask(start))?.replace('- /p/radio.cpp: ', '');
      };
      assert.equal(await lines(2000, 2100), 'lines 2000-2100 – go on with offset=2101');
      assert.equal(await lines(1, 300), 'lines 1-300, 2000-2100 – go on with offset=301');
      for (const from of [2101, 2401]) await lines(from, from + 299);
      assert.equal(await lines(2701, LINES), 'lines 1-300, 2000-3000 – go on with offset=301');
      for (const from of [301, 601, 901, 1201, 1501]) await lines(from, from + 299);
      assert.equal(await lines(1801, 1999), 'lines 1-3000 (to its end)');
      const other = await talk();
      await other.ask([...start, ...part('e1', 2500, read(2500, 2800)), ...part('e2', 2801, read(2801, LINES))]);
      assert.equal(told(await other.ask(start)), '- /p/radio.cpp: lines 2500-3000 – go on with offset=1');
    });

    it('a file whose lines just fit is given whole, with the lines that say where to go on; a file of one name however it is called', async () => {
      const { ask } = await talk();
      const file = read(1, 203, '/p/a.ts', 300);
      const rows = file.slice(file.indexOf('1: '), file.indexOf('\n[Output'));
      assert.ok(rows.length <= 12_288 && file.length > 12_288, `${rows.length} of ${file.length} characters in a window of 16K`);
      const messages = [user('Read it'), call('a1', 'read', { path: '/p/a.ts' }), { role: 'tool', tool_call_id: 'a1', content: file }];
      assert.deepEqual((await ask(messages, { model: 'auto-16384' })).sent, messages);
      // (what OpenCode was asked for past the end of a file says so in its first line)
      const end = 'Read file a.ts, lines 299-300 (offset 900 is past the end; the file has 300 lines)\n299: x\n300: x';
      assert.equal((await ask([user('Read it'), call('a2', 'read', { path: 'a.ts', offset: 900 }), { role: 'tool', tool_call_id: 'a2', content: end }], { session: 's2' })).sent[2].content, end);
      const cwd = mkdtempSync(join(tmpdir(), 'k-long-read-'));
      const names = await talk(undefined, undefined, cwd);
      const file2 = join(cwd, 'src', 'a.ts');
      await names.ask([user('Read it'), call('b1', 'read', { path: 'src/a.ts' }), { role: 'tool', tool_call_id: 'b1', content: read(1, 100, 'src/a.ts') }, call('b2', 'read', { path: file2, offset: 101 }), { role: 'tool', tool_call_id: 'b2', content: read(101, 200, file2) }]);
      assert.equal(told(await names.ask([user('Read it')])), `- ${file2}: lines 1-200 – go on with offset=201`);
    });

    it('a part is cut for the model the request goes to, when its window is smaller than the one the agent was told', async () => {
      const messages = [user('Read it'), ...part('c1', 1, read(1, 782))];
      const last = (r: { sent: Array<{ content: string }> }) => Number([...r.sent[2].content.matchAll(/^(\d+): x/gm)].at(-1)![1]);
      const small = await talk([good('small', { ctx: 16_384 })]);
      const cut = last(await small.ask(messages, { model: 'auto-131072' }));
      assert.ok(cut > 150 && cut < 210, `${cut} lines`);
      assert.equal(told(await small.ask([messages[0]], { model: 'auto-131072' })), `- /p/radio.cpp: lines 1-${cut} – go on with offset=${cut + 1}`);
      // a request only the larger one has room for is left as it is – until the person goes on with the small one
      const both = await talk([good('small', { ctx: 16_384 }), good('large', { ctx: 131_072 })]);
      const long = [...messages, user('z'.repeat(40_000))];
      assert.deepEqual((await both.ask(long, { model: 'auto-131072' })).sent, long);
      keyOf(both.g, both.k).switched = 'small@a';
      assert.equal(last(await both.ask(messages, { model: 'auto-131072' })), cut);
      // … and its lines are there again when the large one goes on
      keyOf(both.g, both.k).switched = 'large@a';
      await both.ask(messages, { model: 'auto-131072' });
      await both.ask([messages[0], ...part('c2', 783, read(783, 900))], { model: 'auto-131072' });
      assert.equal(told(await both.ask([messages[0]], { model: 'auto-131072' })), '- /p/radio.cpp: lines 1-900 – go on with offset=901');
    });

    it('the first message only changes when the conversation is shortened again: a file written since is named then', async () => {
      const { ask, g, k } = await talk();
      const start = [user('Convert it')];
      const write = (n: number) => [call(`w${n}`, 'write', { path: `/p/new${n}.py`, content: 'x' }), { role: 'tool', tool_call_id: `w${n}`, content: 'Created file successfully: /p/x.py' }];
      await ask([...start, ...part('c1', 1, read(1, 300)), ...write(0)]);
      const [{ content }] = (await ask(start)).sent;
      assert.match(content, /\nFiles you wrote or changed since the message: \/p\/new0\.py$/);
      const on: unknown[] = [...start];
      for (const n of [1, 2, 0]) {
        on.push(...write(n));
        g.stepDone(k, 's1', step({ title: `new${n}.py`, paths: [`/p/new${n}.py`], input: n }));
        assert.equal((await ask(on)).sent[0].content, content);
      }
      // (the last one is still there)
      assert.match((await ask([...start, ...write(2)])).sent[0].content, /\nFiles you wrote or changed since the message: \/p\/new0\.py, \/p\/new1\.py$/);
    });
  });

  it('passes the request through with the real model name and the endpoint\'s own key; the agent never sees it', async () => {
    const { g, sa, bus } = await setup({ a: [good('qwen-coder')] });
    const k = g.issueKey({ purpose: 'jira', label: 'ABC-1' });
    const r = await chat(g, k, { model: 'kurultay/auto', messages: msg('hello'), stream: true, temperature: 0.3, tools: [{ type: 'function', function: { name: 'write', parameters: { type: 'object', properties: {} } } }] });
    assert.equal(r.status, 200);
    assert.equal(r.model, 'qwen-coder@a');
    assert.match(r.text, /"answer from "/);
    assert.match(r.text, /"qwen-coder"/);
    assert.match(r.text, /\[DONE\]/);
    const sent = sa.log[sa.log.length - 1];
    assert.equal(sent.model, 'qwen-coder');
    assert.equal(sent.auth, 'Bearer REAL-A');
    assert.equal(sent.body.temperature, 0.3, 'the agent\'s own fields stay');
    assert.deepEqual(sent.body.stream_options, { include_usage: true });
    assert.ok(!r.text.includes('REAL-A'));
    const resp = bus.ofType('llm.response').at(-1)!;
    assert.equal(resp.source, 'qwen-coder@a');
    assert.equal(resp.data!.purpose, 'agent.jira');
    assert.equal(resp.data!.label, 'ABC-1');
    assert.ok((resp.data!.out as number) > 0, 'token counts from the stream');
  });

  it('the answers that pass through feed the speed the app shows of each model (its bar under Models: it stayed at 0 with the agents)', async () => {
    resetThroughput();
    const { g } = await setup({ a: [good('m1'), good('m2')] }, {}, {});
    const k = g.issueKey({ purpose: 'session' });
    await chat(g, k, { model: 'm1@a', messages: msg(), stream: true });
    assert.ok(tokensPerSecond('m1@a') > 0, 'a streamed answer: its pieces');
    await chat(g, k, { model: 'm2@a', messages: msg(), stream: false });
    assert.ok(tokensPerSecond('m2@a') > 0, 'an answer in one piece: its completion tokens');
    assert.equal(streamedPieces('data: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: {"choices":[{"delta":{"content":""}}]}\n\ndata: {"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}\n\n'), 2, 'only the pieces with something in them');
    assert.equal(streamedPieces('data: {"choices": [{"delta": {"content": "a"}}]}\n\ndata: {"choices": [{"delta": {"role": "assistant", "content": null}}]}\n\ndata: {"choices": [{"delta": {"content": ""}}]}\n\ndata: {"choices": [{"delta": {"tool_calls": []}}]}\n\ndata: {"choices": [{"delta": {"content": null, "tool_calls": [{"index": 0}]}}]}\n\n'), 2, 'a server that puts a blank behind each colon');
  });

  it('a non-streamed answer passes through as JSON', async () => {
    const { g } = await setup({ a: [good('m1')] });
    const r = await chat(g, g.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg(), stream: false });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.text).choices[0].message.content, 'answer from m1');
  });

  it('Auto: a model that does not start answering in time – the same request goes to the next one, and only this run leaves it for a while (a busy server is no reason for the others)', async () => {
    const { g, router, bus } = await setup({ a: [good('slow', { handler: () => ({ hangMs: 20_000 }) })], b: [good('ok')] }, { 'slow@a': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } }, { firstByteMs: 300 });
    const fallbacks: string[] = [];
    g.on('fallback', (f) => fallbacks.push(f.from));
    const t0 = Date.now();
    const k = g.issueKey({ purpose: 'jira' });
    const kh = keyOf(g, k);
    const r = await chat(g, k, { model: 'auto', messages: msg(), stream: true });
    assert.equal(r.status, 200);
    assert.equal(r.model, 'ok@b');
    assert.ok(Date.now() - t0 < 5000);
    assert.deepEqual(fallbacks, ['slow@a']);
    assert.equal(router.get('slow@a')!.health.circuitOpenUntil, 0, 'not paused for the other runs');
    assert.equal(bus.ofType('model.quarantine').length, 0);
    assert.equal(g.candidates('auto', kh, 10, false)[0].caps.key, 'ok@b', 'this run goes on without it');
    assert.equal(g.candidates('auto', keyOf(g, g.issueKey({ purpose: 'session' })), 10, false)[0].caps.key, 'slow@a', 'another one still takes it');
    assert.equal(router.slotsFor('a').inUse, 0, 'its slot is free again');
  });

  it('how long the work waits is the setting "Wait for an answer"; the first-token time is for small requests', async () => {
    const roleScores = { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 };
    const waits = async (answerWaitMs: number, firstTokenTimeoutMs: number, model: string): Promise<number> => {
      const { g, router } = await setup({ a: [good('slow', { handler: () => ({ hangMs: 20_000 }) })], b: [good('ok')] }, { 'slow@a': { roleScores } });
      Object.assign(router.config.llm, { answerWaitMs, firstTokenTimeoutMs, prefillMsPerToken: 0 });
      const t0 = Date.now();
      const r = await chat(g, g.issueKey({ purpose: 'jira' }), { model, messages: msg(), stream: true });
      assert.equal(r.model, 'ok@b');
      return Date.now() - t0;
    };
    const [work, small] = await Promise.all([waits(1500, 200, 'auto'), waits(15_000, 200, 'fast')]);
    assert.ok(work >= 1450 && work < 6000, `the work waited ${work} ms`);
    assert.ok(small >= 150 && small < 1400, `the small request waited ${small} ms`);
  });

  it('the agent gives up waiting for the first byte before the gateway does: the model is counted as timed out, the agent\'s retry goes to the next one', async () => {
    const { g, router } = await setup({ a: [good('slow', { handler: () => ({ hangMs: 20_000 }) })], b: [good('ok')] }, { 'slow@a': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } }, { firstByteMs: 60_000, gaveUpMs: 300 });
    const k = g.issueKey({ purpose: 'session' });
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 500);
    await assert.rejects(chat(g, k, { model: 'auto', messages: msg(), stream: true }, ctl.signal));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(router.get('slow@a')!.health.circuitOpenUntil, 0, 'the other runs keep it');
    assert.equal((await chat(g, k, { model: 'auto', messages: msg(), stream: true })).model, 'ok@b', 'the retry goes to the next model');
    // an agent that hangs up at once (Stop) says nothing about the model
    const { g: g2, router: r2 } = await setup({ a: [good('slow2', { handler: () => ({ hangMs: 20_000 }) })] }, {}, { firstByteMs: 60_000, gaveUpMs: 5_000 });
    const c2 = new AbortController();
    setTimeout(() => c2.abort(), 200);
    await assert.rejects(chat(g2, g2.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg(), stream: true }, c2.signal));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(r2.get('slow2@a')!.health.circuitOpenUntil <= Date.now(), true);
  });

  it('an error a server says in a stream that began well is one: too long is told as too long, a failure of its own is another model\'s to answer, a wrong request is told at once', async () => {
    const says = (message: string, code?: number): MockReply => ({ raw: `data: ${JSON.stringify({ error: { message, ...(code ? { code } : {}) } })}\n\ndata: [DONE]\n\n` });
    const ask = async (...a: Parameters<typeof says>) => {
      const { g, router } = await setup({ a: [good('m1', { handler: () => says(...a) })], b: [good('m2', { ctx: 48_000 })] }, { 'm1@a': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } });
      const r = await chat(g, g.issueKey({ purpose: 'jira' }), { model: 'm1@a', messages: msg(), stream: true });
      return { ...r, paused: router.get('m1@a')!.health.circuitOpenUntil > 0 };
    };
    // LM Studio, when the loaded model has a smaller window than the one it was said to have
    const long = await ask('The number of tokens to keep from the initial prompt is greater than the context length (n_keep: 40000 >= n_ctx: 32768)');
    assert.ok(isTooLong(long.text) && long.status === 400, `${long.status} ${long.text}`);
    for (const code of [400, 500, undefined]) assert.equal((await ask('EngineCore encountered an issue. See stack trace (above) for the root cause.', code)).model, 'm2@b', String(code));
    const wrong = await ask('Conversation roles must alternate', 400);
    assert.deepEqual([wrong.status, /roles must alternate/.test(wrong.text), wrong.paused], [400, true, false], wrong.text);
  });

  it('a server that refuses only because the answer has no room beside the request: it is asked once more with the room it names – one that has none is told as too long', async () => {
    const rooms: Array<[number, number]> = [];
    let least = false;
    // (it takes more tokens for the text than the estimate; no usage)
    const strict = (id: string): MockModel => good(id, { ctx: 32_768, handler: (r) => {
      const [has, room] = [Math.round(JSON.stringify(r.body.messages).length * 0.4), r.body.max_tokens as number];
      rooms.push([has, room]);
      const said = least ? `you requested ${room} output tokens and your prompt contains at least ${32_769 - room} input tokens, for a total of at least 32769 tokens.` : `you requested ${has + room} tokens (${has} in the messages, ${room} in the completion). Please reduce the length of the messages or completion.`;
      return has + room > 32_768 ? { status: 400, error: `This model's maximum context length is 32768 tokens. However, ${said}` } : { content: 'Yes.' };
    } });
    const { g } = await setup({ a: [strict('m1')] });
    const k = g.issueKey({ purpose: 'session' });
    const tools = [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: {} } } }];
    const fits = await chat(g, k, { model: 'auto', messages: msg('word '.repeat(12_500)), max_tokens: 20_000, stream: true, tools });
    assert.equal(fits.status, 200, `${JSON.stringify(rooms)} ${fits.text.slice(0, 300)}`);
    assert.equal(rooms.length, 2);
    assert.ok(rooms[1]![1] <= 32_768 - rooms[1]![0] && rooms[1]![1] > 32_768 - rooms[1]![0] - 100, JSON.stringify(rooms));
    rooms.length = 0;
    const long = await chat(g, k, { model: 'auto', messages: msg('word '.repeat(16_000)), max_tokens: 20_000, stream: true, tools });
    assert.deepEqual([long.status, isTooLong(long.text), rooms.length], [400, true, 1], `${JSON.stringify(rooms)} ${long.text.slice(0, 300)}`);
    // (the summary of a conversation needs its room: half of one is worse than none)
    rooms.length = 0;
    const sum = await chat(g, k, { model: 'auto', messages: msg('word '.repeat(15_000)), max_tokens: 20_000, stream: true });
    assert.deepEqual([sum.status, isTooLong(sum.text), rooms.length], [400, true, 1], `${JSON.stringify(rooms)} ${sum.text.slice(0, 300)}`);
    // (one that stopped counting there says no count: the least there is)
    least = true;
    rooms.length = 0;
    const some = await chat(g, k, { model: 'auto', messages: msg('word '.repeat(15_000)), max_tokens: 20_000, stream: true, tools });
    assert.deepEqual([some.status, rooms.at(-1)![1], rooms.length], [200, 1024, 2], `${JSON.stringify(rooms)} ${some.text.slice(0, 300)}`);
  });

  // the rules of a chosen model: it is left only when the person says so
  const best = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };
  const asker = (answer: (m: StuckModel, n: number) => StuckAnswer | undefined) => {
    const asked: Array<StuckModel & { over: boolean }> = [];
    const onStuck = (m: StuckModel, signal: AbortSignal): Promise<StuckAnswer> => new Promise((res) => {
      const q = { ...m, over: false };
      signal.addEventListener('abort', () => { q.over = true; });
      const a = answer(m, asked.push(q));
      if (a) res(a);
    });
    return { asked, onStuck };
  };

  it('only a helper is left beside the model that does not answer: it is offered – and never beside another model', async () => {
    for (const more of [[], [good('two')]]) {
      const { g, router } = await setup({ a: [good('mine', { handler: () => ({ hangMs: 20_000 }) }), ...more], b: [good('helper')] }, { 'mine@a': best }, { firstByteMs: 300 });
      router.get('helper@b')!.override = { roles: ['fast'], rolesOnly: true };
      const { asked, onStuck } = asker((m) => ({ model: m.others[0]! }));
      const k = g.issueKey({ purpose: 'session', onStuck });
      const r = await chat(g, k, { model: 'auto', messages: msg(), stream: true, tools: [{ type: 'function', function: { name: 'x' } }] });
      assert.deepEqual([asked[0]?.others, r.model], more.length ? [['two@a'], 'two@a'] : [['helper@b'], 'helper@b']);
    }
    // (one that is paused is no choice)
    const { g, router } = await setup({ a: [good('mine', { handler: () => ({ hangMs: 20_000 }) })], b: [good('helper')] }, { 'mine@a': best }, { firstByteMs: 300, retryMs: 60_000 });
    Object.assign(router.get('helper@b')!, { override: { roles: ['fast'], rolesOnly: true } });
    router.get('helper@b')!.health.circuitOpenUntil = Date.now() + 60_000;
    const { asked, onStuck } = asker(() => undefined);
    const c = new AbortController();
    const waits = assert.rejects(chat(g, g.issueKey({ purpose: 'session', onStuck }), { model: 'auto', messages: msg(), stream: true }, c.signal));
    while (!asked.length) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(asked[0]!.others, []);
    c.abort();
    await waits;
  });

  it('a chosen model that does not answer: the person is asked, and the run goes on with the model they pick until its turn ends', async () => {
    const { g, router } = await setup({ a: [good('mine', { handler: () => ({ hangMs: 20_000 }) })], b: [good('ok')] }, { 'mine@a': best }, { firstByteMs: 300 });
    const { asked, onStuck } = asker(() => ({ model: 'ok@b' }));
    const k = g.issueKey({ purpose: 'session', onStuck });
    g.pin(k, 'mine@a');
    g.setActive(k, true);
    const instead: unknown[] = [];
    g.on('fallback', (f) => instead.push(f.from));
    const [r, r2] = await Promise.all([1, 2].map(() => chat(g, k, { model: 'auto', messages: msg(), stream: true })));
    assert.deepEqual([r.model, r2.model], ['ok@b', 'ok@b']);
    assert.equal(asked.length, 1, 'two requests of the run that wait for it: one question');
    assert.deepEqual([asked[0].model, asked[0].others, asked[0].error, asked[0].over], ['mine@a', ['ok@b'], undefined, true]);
    assert.ok(asked[0].waitedMs >= 290, 'not before its time was up');
    assert.equal(router.get('mine@a')!.health.circuitOpenUntil, 0);
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'ok@b', 'the rest of the turn');
    g.setActive(k, false);
    assert.equal(g.candidates('auto', keyOf(g, k), 10, false)[0].caps.key, 'mine@a', 'the next turn starts with the chosen one');
  });

  it('… nobody answers the question: the same model is tried again when the time is up, however often, never another one', async () => {
    let n = 0;
    const { g, sb } = await setup({ a: [good('mine', { handler: () => (++n < 3 ? { hangMs: 20_000 } : undefined) })], b: [good('ok')] }, {}, { firstByteMs: 150, retryMs: 200 });
    const { asked, onStuck } = asker(() => undefined);
    const k = g.issueKey({ purpose: 'session', onStuck, pinned: 'mine@a' });
    const r = await chat(g, k, { model: 'auto', messages: msg(), stream: true });
    assert.deepEqual([r.status, r.model, n, asked.length], [200, 'mine@a', 3, 2]);
    assert.ok(asked[0].retryAt > 0 && asked.every((q) => q.over));
    assert.equal(sb!.log.length, 0);
  });

  it('… it answers while the question stands: the question goes away, and the answer is used', async () => {
    const { g, sa } = await setup({ a: [good('mine', { handler: () => ({ content: 'late', delayMs: 500 }) })], b: [good('ok')] }, {}, { firstByteMs: 150, retryMs: 5000 });
    const { asked, onStuck } = asker(() => undefined);
    const r = await chat(g, g.issueKey({ purpose: 'session', onStuck, pinned: 'mine@a' }), { model: 'auto', messages: msg(), stream: true });
    assert.equal(r.model, 'mine@a');
    assert.deepEqual([asked.length, asked[0].over, sa.log.length], [1, true, 1]);
  });

  it('… it fails at once (server down, unknown model, a refused key, 5xx): asked at once, with the error', async () => {
    for (const status of [404, 401, 500, 429]) {
      const { g } = await setup({ a: [good('mine', { handler: () => ({ status, error: 'nope' }) })], b: [good('ok')] }, {}, { firstByteMs: 60_000 });
      const { asked, onStuck } = asker(() => ({ model: 'ok@b' }));
      const k = g.issueKey({ purpose: 'session', onStuck, pinned: 'mine@a' });
      assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'ok@b', String(status));
      assert.equal(asked.length, 1);
      assert.match(asked[0].error ?? '', /nope|429|rate/i);
    }
    // paused for everybody by the failures of others: the chosen one is still asked first
    const { g, router, sa } = await setup({ a: [good('mine')], b: [good('ok')] });
    router.get('mine@a')!.health.circuitOpenUntil = Date.now() + 60_000;
    const k = g.issueKey({ purpose: 'session', onStuck: asker(() => undefined).onStuck, pinned: 'mine@a' });
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'mine@a');
    assert.equal(sa.log.length, 1);
  });

  it('… Stop while the question stands: it goes away, nothing is asked of a model again and nothing counts against it', async () => {
    const { g, router, sa, sb } = await setup({ a: [good('mine', { handler: () => ({ status: 500, error: 'x' }) })], b: [good('ok')] }, {}, { retryMs: 400 });
    const { asked, onStuck } = asker(() => undefined);
    const c = new AbortController();
    const p = assert.rejects(chat(g, g.issueKey({ purpose: 'session', onStuck, pinned: 'mine@a' }), { model: 'auto', messages: msg(), stream: true }, c.signal));
    while (!asked.length) await new Promise((r) => setTimeout(r, 20));
    c.abort();
    await p;
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual([asked.length, asked[0].over, sa.log.length, sb!.log.length], [1, true, 1, 0]);
    assert.equal(router.slotsFor('a').inUse, 0);
  });

  it('… the one picked has a smaller window than the conversation: the agent is told its window and shortens it', async () => {
    const { g } = await setup({ a: [good('mine', { ctx: 200_000, handler: () => ({ status: 500, error: 'x' }) })], b: [good('small', { ctx: 20_000 }), good('big', { ctx: 200_000 })] });
    const { onStuck } = asker(() => ({ model: 'small@b' }));
    const k = g.issueKey({ purpose: 'session', onStuck, pinned: 'mine@a' });
    const r = await chat(g, k, { model: 'auto', messages: [...msg('word '.repeat(30_000)), { role: 'assistant', content: 'ok' }] });
    assert.equal(r.status, 400);
    assert.match(r.text, /context_length_exceeded/);
    assert.equal((await chat(g, k, { model: 'auto', messages: msg('short') })).model, 'small@b');
  });

  it('… it finds the conversation too long: the agent hears that and shortens it, no model with a larger window takes over', async () => {
    const { g, sb } = await setup({ a: [good('mine', { handler: () => ({ status: 400, error: 'maximum context length is 1000 tokens' }) })], b: [good('big', { ctx: 400_000 })] });
    const { asked, onStuck } = asker(() => undefined);
    const r = await chat(g, g.issueKey({ purpose: 'session', onStuck, pinned: 'mine@a' }), { model: 'auto', messages: msg() });
    assert.deepEqual([r.status, asked.length, sb!.log.length], [400, 0, 0]);
    assert.match(r.text, /context_length_exceeded/);
  });

  it('… Auto the same: its model is taken when the turn begins, and only the person takes the run off it', async () => {
    let fail = false;
    const { g, router } = await setup({ a: [good('mine', { handler: () => (fail ? { status: 500, error: 'x' } : undefined) })], b: [good('ok')] }, { 'mine@a': best });
    const { asked, onStuck } = asker(() => ({ model: 'ok@b' }));
    const k = g.issueKey({ purpose: 'session', onStuck });
    g.setActive(k, true);
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'mine@a');
    router.get('mine@a')!.health.circuitOpenUntil = Date.now() + 60_000;
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'mine@a', 'another work\'s failure does not move it');
    fail = true;
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'ok@b');
    assert.equal(asked.length, 1);
  });

  it('Auto takes the primary model first, then the fastest – of those as free as each other', async () => {
    const speed = (tps: number) => ({ tokensPerSec: tps, ttftMs: 10 });
    const { g, router } = await setup({ a: [good('main')], b: [good('slow'), good('quick')] }, { 'slow@b': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } });
    router.get('main@a')!.override.primary = true;
    Object.assign(router.get('main@a')!.caps, speed(5));
    Object.assign(router.get('slow@b')!.caps, speed(50));
    Object.assign(router.get('quick@b')!.caps, speed(80));
    const order = () => g.candidates('auto', keyOf(g, g.issueKey({ purpose: 'jira' })), 10, false).map((h) => h.caps.key);
    assert.deepEqual(order(), ['main@a', 'quick@b', 'slow@b']);
    const busy = g.issueKey({ purpose: 'session', pinned: 'main@a' });
    g.setActive(busy, true);
    assert.deepEqual(order(), ['quick@b', 'slow@b', 'main@a'], 'the primary one works for another run');
  });

  it('a working run goes to the model whose window the agent was told, also when another one is the faster by then', async () => {
    const { g, router } = await setup({ a: [good('one'), good('two')] }, { 'one@a': { contextWindow: 65_536 }, 'two@a': { contextWindow: 131_072 } });
    const speed = (model: string, tokensPerSec: number) => Object.assign(router.get(model)!.caps, { tokensPerSec, ttftMs: 10 });
    speed('one@a', 80);
    speed('two@a', 50);
    const k = g.issueKey({ purpose: 'session' });
    g.setActive(k, true);
    assert.equal(g.windowFor(k), 65_536);
    speed('two@a', 200);
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'one@a');
    assert.equal(g.windowFor(k), 65_536);
    g.setActive(k, false);
    g.setActive(k, true);
    assert.equal(g.windowFor(k), 131_072, 'the next work takes the faster one');
  });

  it('429 and 5xx move on to the next model; a request the model rejects (400) goes back to the agent', async () => {
    const { g } = await setup({ a: [good('busy', { handler: () => ({ status: 429, error: 'slow down' }) })], b: [good('ok')] }, { 'busy@a': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } });
    const k = g.issueKey({ purpose: 'session' });
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'ok@b');
    const { g: g2, sb } = await setup({ a: [good('strict', { handler: () => ({ status: 400, error: 'tool_choice is not supported' }) })], b: [good('ok')] }, { 'strict@a': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } });
    const r = await chat(g2, g2.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg() });
    assert.equal(r.status, 400);
    assert.match(JSON.parse(r.text).error.message, /tool_choice is not supported/);
    assert.equal(sb!.log.length, 0, 'no other model was asked');
  });

  it('when no model answers the agent gets 503 with Retry-After (it retries by itself)', async () => {
    const { g } = await setup({ a: [good('down', { handler: () => ({ status: 503, error: 'loading' }) })] });
    const r = await chat(g, g.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg() });
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('retry-after'), '10');
    assert.match(JSON.parse(r.text).error.message, /No model answered: .*loading/);
  });

  it('a long prompt only goes to models whose window holds it; a request with tools only to models with native tool calls', async () => {
    const { g, sa } = await setup({ a: [good('small', { ctx: 20_000 }), good('notools', { ctx: 200_000, tools: false }), good('big', { ctx: 200_000 })] }, { 'small@a': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } }, 'notools@a': { roleScores: { planner: 0.9, coder: 0.9, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } });
    const k = g.issueKey({ purpose: 'session' });
    const long = 'word '.repeat(30_000);
    assert.equal((await chat(g, k, { model: 'auto', messages: msg(long) })).model, 'notools@a', 'too long for small');
    const tools = [{ type: 'function', function: { name: 'x', parameters: { type: 'object' } } }];
    assert.equal((await chat(g, k, { model: 'auto', messages: msg(long), tools })).model, 'big@a', 'needs tools too');
    assert.equal((await chat(g, k, { model: 'auto', messages: msg('short'), tools })).model, 'small@a');
    assert.equal(sa.log.length, 3);
  });

  it('every model that would take the request only paused (the best one stopped answering, the rest too small): it waits for the first back – not a 503 that ends the turn', async () => {
    // seen: a scenario right after a hung model got an error at once and the agent stopped
    const { g, router, sa, bus } = await setup({ a: [good('big', { ctx: 64_000 }), good('small', { ctx: 2_000 })] }, {}, { pauseWaitMs: 5_000 });
    const k = g.issueKey({ purpose: 'session' });
    const long = msg('word '.repeat(4_000));
    router.get('big@a')!.health.circuitOpenUntil = Date.now() + 1_200;
    const t0 = Date.now();
    const r = await chat(g, k, { model: 'auto', messages: long });
    assert.equal(r.status, 200);
    assert.equal(r.model, 'big@a');
    assert.ok(Date.now() - t0 >= 1_000, `it waited for the pause to end (${Date.now() - t0} ms)`);
    assert.ok(bus.history.some((e) => /waits \d+ s for a paused one/.test(e.message ?? '')), 'the wait is said in the log');
    // paused longer than it waits: the 503 at once, as before
    router.get('big@a')!.health.circuitOpenUntil = Date.now() + 60_000;
    const t1 = Date.now();
    assert.equal((await chat(g, k, { model: 'auto', messages: long })).status, 503);
    assert.ok(Date.now() - t1 < 1_000, 'no wait for a pause longer than the limit');
    // the agent hangs up while it waits: no model is asked afterwards
    const asked = sa.log.length;
    router.get('big@a')!.health.circuitOpenUntil = Date.now() + 800;
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    await assert.rejects(chat(g, k, { model: 'auto', messages: long }, ac.signal));
    await new Promise((r2) => setTimeout(r2, 1_200));
    assert.equal(sa.log.length, asked, 'nothing was sent once the agent left');
  });

  it('a model that finds the request too long: only a model with a larger window is asked; none left – a context-length 400 the agent compacts on, not a 503 it sends again', async () => {
    const tooLong = () => ({ status: 400, error: "This model's maximum context length is 32768 tokens. However, your messages resulted in 40000 tokens." });
    const { g, sa, sb } = await setup(
      { a: [good('mid', { ctx: 32_000, handler: tooLong }), good('same', { ctx: 32_000 })], b: [good('wide', { ctx: 128_000 })] },
      { 'mid@a': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } }, 'same@a': { roleScores: { planner: 0.9, coder: 0.9, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } },
    );
    const k = g.issueKey({ purpose: 'session' });
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'wide@b', 'the larger window took it');
    assert.deepEqual([sa.log.length, sb!.log.length], [1, 1], 'the model of the same window was not asked');
    // every model too small for it
    const { g: g2 } = await setup({ a: [good('m1', { ctx: 32_000, handler: tooLong }), good('m2', { ctx: 16_000, handler: tooLong })] });
    const r = await chat(g2, g2.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg() });
    assert.equal(r.status, 400);
    const e = JSON.parse(r.text).error;
    assert.equal(e.code, 'context_length_exceeded');
    assert.match(e.message, /maximum context length is exceeded: .*32768 tokens.*Shorten the conversation/);
    // longer than the largest window by Kurultay's own count: the same answer at once
    const { g: g3, sa: s3 } = await setup({ a: [good('small', { ctx: 20_000 })] });
    const r3 = await chat(g3, g3.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg('word '.repeat(30_000)) });
    assert.equal(r3.status, 400);
    assert.match(JSON.parse(r3.text).error.message, /about \d+ tokens, and the largest window of the models is 20000/);
    assert.equal(s3.log.length, 0);
  });

  it('fast is the fastest model; a pinned model (by key, or pinned on the run) goes first', async () => {
    const { g, router } = await setup({ a: [good('strong'), good('quick')] }, { 'strong@a': { tokensPerSec: 20, roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } }, 'quick@a': { tokensPerSec: 200 } });
    router.get('strong@a')!.override.primary = true;
    const k = g.issueKey({ purpose: 'session' });
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'strong@a');
    assert.equal((await chat(g, k, { model: 'fast', messages: msg() })).model, 'quick@a');
    assert.equal((await chat(g, k, { model: 'quick@a', messages: msg() })).model, 'quick@a');
    g.pin(k, 'quick@a');
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'quick@a');
    assert.equal((await chat(g, k, { model: 'gpt-4o', messages: msg() })).model, 'quick@a', 'an unknown name is auto (with the pin)');
  });

  it('Auto takes the model with the fewest works: a free one first; with every one in use the works are spread, the primary model first – none waits', async () => {
    const best = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };
    const { g, router } = await setup({ a: [good('strong'), good('other')] }, { 'strong@a': best });
    router.get('strong@a')!.override.primary = true;
    const jira = g.issueKey({ purpose: 'jira', label: 'jira:ABC-1' });
    const s1 = g.issueKey({ purpose: 'session', label: 's1' });
    const rv = g.issueKey({ purpose: 'review', label: 'review:1!2' });
    for (const k of [jira, s1, rv]) g.setActive(k, true);
    assert.equal((await chat(g, jira, { model: 'auto', messages: msg() })).model, 'strong@a', 'the first: the best');
    assert.equal((await chat(g, s1, { model: 'auto', messages: msg() })).model, 'other@a', 'the second: the free one');
    // a run stays on its model while it works: the best is still the Jira work's, the other the session's
    assert.equal((await chat(g, jira, { model: 'auto', messages: msg() })).model, 'strong@a');
    assert.equal((await chat(g, s1, { model: 'auto', messages: msg() })).model, 'other@a');
    const t0 = Date.now();
    assert.equal((await chat(g, rv, { model: 'auto', messages: msg() })).model, 'strong@a', 'every model has one work: the best gets a second');
    assert.ok(Date.now() - t0 < 1000, 'it did not wait');
    assert.deepEqual([...g.held()].map(([m, by]) => [m, [...by].sort()]).sort(), [['other@a', ['s1']], ['strong@a', ['jira:ABC-1', 'review:1!2']]]);
    // the best has two works, the other one: the next goes to the other; then both have two – the best again
    const s3 = g.issueKey({ purpose: 'session', label: 's3' });
    const s4 = g.issueKey({ purpose: 'session', label: 's4' });
    g.setActive(s3, true);
    g.setActive(s4, true);
    assert.equal((await chat(g, s3, { model: 'auto', messages: msg() })).model, 'other@a', 'the one with fewer works');
    assert.equal((await chat(g, s4, { model: 'auto', messages: msg() })).model, 'strong@a', 'two each: the better one');
    assert.deepEqual([...g.held()].map(([m, by]) => [m, by.length]).sort(), [['other@a', 2], ['strong@a', 3]]);
    g.setActive(s3, false);
    g.setActive(s4, false);
    // the Jira work ends: its model is free again – Auto takes it
    g.setActive(jira, false);
    g.setActive(rv, false);
    const s2 = g.issueKey({ purpose: 'session', label: 's2' });
    g.setActive(s2, true);
    assert.equal((await chat(g, s2, { model: 'auto', messages: msg() })).model, 'strong@a');
  });

  it('a work stays on its model when another one lands on it later, also with a model free; the one that came later goes to the free one', async () => {
    const best = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };
    const { g } = await setup({ a: [good('strong'), good('other')] }, { 'strong@a': best });
    const first = g.issueKey({ purpose: 'jira', label: 'jira:ABC-1' });
    const later = g.issueKey({ purpose: 'review', label: 'review:1!2' });
    g.setActive(first, true);
    assert.equal((await chat(g, first, { model: 'auto', messages: msg() })).model, 'strong@a');
    g.setActive(later, true);
    assert.equal((await chat(g, later, { model: 'strong@a', messages: msg() })).model, 'strong@a', 'the later one lands on it');
    assert.equal((await chat(g, first, { model: 'auto', messages: msg() })).model, 'strong@a', 'the first is not pushed off');
    assert.equal((await chat(g, later, { model: 'auto', messages: msg() })).model, 'other@a', 'the later one takes the free one');
    assert.equal((await chat(g, first, { model: 'auto', messages: msg() })).model, 'strong@a');
  });

  it('a model chosen by name is used even when another work runs on it – pinned or asked by name', async () => {
    const best = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };
    const { g } = await setup({ a: [good('strong'), good('other')] }, { 'strong@a': best });
    const jira = g.issueKey({ purpose: 'jira', label: 'jira:ABC-1' });
    const k = g.issueKey({ purpose: 'session', label: 's1', pinned: 'strong@a' });
    g.setActive(jira, true);
    assert.equal((await chat(g, jira, { model: 'auto', messages: msg() })).model, 'strong@a');
    // the session chose the model the Jira work runs on
    g.setActive(k, true);
    assert.equal((await chat(g, k, { model: 'auto', messages: msg() })).model, 'strong@a', 'pinned: shared with the Jira work');
    const named = g.issueKey({ purpose: 'review', label: 'review:1!2' });
    g.setActive(named, true);
    assert.equal((await chat(g, named, { model: 'strong@a', messages: msg() })).model, 'strong@a', 'asked by name');
  });

  it('a working run counts on the model chosen for it before it asks anything (a Jira issue starts on its model): Auto goes to another', async () => {
    const best = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };
    const { g } = await setup({ a: [good('strong'), good('other')] }, { 'strong@a': best });
    const jira = g.issueKey({ purpose: 'jira', label: 'jira:ABC-1', pinned: 'strong@a' });
    g.setActive(jira, true);
    assert.deepEqual([...g.held()], [['strong@a', ['jira:ABC-1']]]);
    const s1 = g.issueKey({ purpose: 'session', label: 's1' });
    g.setActive(s1, true);
    assert.equal((await chat(g, s1, { model: 'auto', messages: msg() })).model, 'other@a');
  });

  it('works on one chosen model answer at the same time: the Jira work, a session and a review – none waits for another', async () => {
    const best = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };
    // each answer takes 400 ms: three after one another would take 1.2 s
    const { g, router } = await setup({ a: [good('strong', { handler: () => ({ content: 'ok', delayMs: 400 }) }), good('other')] }, { 'strong@a': best }, { pauseWaitMs: 5000 });
    router.slotsFor('a').setLimit(3);
    const runs = [g.issueKey({ purpose: 'jira', label: 'jira:ABC-1', pinned: 'strong@a' }), g.issueKey({ purpose: 'session', label: 's1', pinned: 'strong@a' }), g.issueKey({ purpose: 'review', label: 'review:1!2', pinned: 'strong@a' })];
    for (const k of runs) g.setActive(k, true);
    assert.deepEqual([...g.held()].map(([m, by]) => [m, [...by].sort()]), [['strong@a', ['jira:ABC-1', 'review:1!2', 's1']]], 'every work is told on the model');
    assert.deepEqual(g.held(runs[0]).get('strong@a')?.sort(), ['review:1!2', 's1'], 'not its own run');
    const t0 = Date.now();
    const rs = await Promise.all(runs.map((k) => chat(g, k, { model: 'auto', messages: msg() })));
    const took = Date.now() - t0;
    assert.deepEqual(rs.map((r) => [r.status, r.model]), [[200, 'strong@a'], [200, 'strong@a'], [200, 'strong@a']]);
    assert.ok(took < 1000, `side by side (${took} ms), not one after another`);
  });

  it('no limit of requests per server unless one is set: its own queue does the waiting', async () => {
    for (const limit of [undefined, 2]) {
      let open = 0;
      const { g, router } = await setup({ a: [good('m', { handler: () => { open++; return { hangMs: 20_000 }; } })] });
      if (limit) router.slotsFor('a').setLimit(limit);
      const c = new AbortController();
      const runs = Array.from({ length: 12 }, () => chat(g, g.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg(), stream: true }, c.signal).catch(() => undefined));
      for (let i = 0; i < 100 && open < (limit ?? 12); i++) await new Promise((r) => setTimeout(r, 20));
      await new Promise((r) => setTimeout(r, 100));
      assert.equal(open, limit ?? 12);
      c.abort();
      await Promise.all(runs);
    }
  });

  it('a working run that asks its model for nothing a while (it waits for its person, or a long command runs) does not count on it: Auto may take it', async () => {
    const best = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };
    const { g } = await setup({ a: [good('strong'), good('other')] }, { 'strong@a': best }, { holdIdleMs: 400 });
    const one = g.issueKey({ purpose: 'session', label: 's1' });
    const two = g.issueKey({ purpose: 'jira', label: 'jira:ABC-2' });
    g.setActive(one, true);
    g.setActive(two, true);
    assert.deepEqual([...g.held()], [], 'working, but no model asked yet');
    assert.equal((await chat(g, one, { model: 'auto', messages: msg() })).model, 'strong@a');
    assert.equal((await chat(g, two, { model: 'auto', messages: msg() })).model, 'other@a', 'busy: the free one');
    await new Promise((rs) => setTimeout(rs, 450));
    assert.deepEqual([...g.held()], [], 'idle: told no more');
    const three = g.issueKey({ purpose: 'review', label: 'review:1!3' });
    g.setActive(three, true);
    assert.equal((await chat(g, three, { model: 'auto', messages: msg() })).model, 'strong@a', 'the idle one\'s model is free for Auto');
    g.setActive(one, false);
    g.revokeKey(two);
  });

  it('every model that would take it is only paused: the request waits for the first back, and gives up after the wait limit with a 503', async () => {
    const { g, router } = await setup({ a: [good('only')] }, {}, { pauseWaitMs: 1500 });
    const k = g.issueKey({ purpose: 'session', label: 's1' });
    router.get('only@a')!.health.circuitOpenUntil = Date.now() + 500;
    const t0 = Date.now();
    const r = await chat(g, k, { model: 'auto', messages: msg() });
    assert.equal(r.status, 200);
    assert.ok(Date.now() - t0 >= 400, 'it waited for the pause to end');
    router.get('only@a')!.health.circuitOpenUntil = Date.now() + 60_000;
    const t1 = Date.now();
    const late = await chat(g, k, { model: 'auto', messages: msg() });
    assert.equal(late.status, 503);
    assert.ok(Date.now() - t1 < 1000, 'a pause past the limit: at once');
  });

  it('a pause that ends between the look at the models and the look at the pauses: the request goes to the model, not a 503', async () => {
    const { g, router } = await setup({ a: [good('only')] }, {}, { pauseWaitMs: 5000 });
    const k = g.issueKey({ purpose: 'session', label: 's1' });
    const h = router.get('only@a')!;
    h.health.circuitOpenUntil = Date.now() + 60_000;
    // the clock passes the end of the pause just after the models were looked at (CI hit it with a real clock)
    const backAt = g.backAt.bind(g);
    g.backAt = (...a: Parameters<typeof backAt>) => { h.health.circuitOpenUntil = Date.now() - 1; return backAt(...a); };
    const r = await chat(g, k, { model: 'auto', messages: msg() });
    assert.deepEqual([r.status, r.model], [200, 'only@a']);
  });

  it('the agent hanging up stops the model request and frees its slot', async () => {
    const { g, router } = await setup({ a: [good('long', { handler: () => ({ hangMs: 30_000 }) })] }, {}, { firstByteMs: 60_000 });
    const ctrl = new AbortController();
    const p = chat(g, g.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg(), stream: true }, ctrl.signal).catch((e: Error) => e);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(router.slotsFor('a').inUse, 1);
    ctrl.abort();
    await p;
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(router.slotsFor('a').inUse, 0);
    assert.equal(router.get('long@a')!.health.failures, 0, 'Stop is not the model\'s fault');
  });

  it('an empty streamed answer (no text, no reasoning, no tool call): the next model is asked first; when none says more, the agent gets the empty one', async () => {
    const empty = 'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1}}\n\ndata: [DONE]\n\n';
    const { g, router } = await setup({ a: [good('blank', { handler: () => ({ raw: empty }) })], b: [good('ok')] }, { 'blank@a': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } });
    const fallbacks: string[] = [];
    g.on('fallback', (f) => fallbacks.push(`${f.from}: ${f.reason}`));
    const r = await chat(g, g.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg(), stream: true });
    assert.equal(r.status, 200);
    assert.equal(r.model, 'ok@b');
    assert.match(r.text, /"content":"answer from "/);
    assert.ok(!r.text.includes('"finish_reason":"stop"}],"usage":{"prompt_tokens":5'), 'nothing of the empty answer reached the agent');
    assert.deepEqual(fallbacks, ['blank@a: blank@a sent an empty answer (no text and no tool call)']);
    assert.equal(router.get('blank@a')!.health.failures, 0, 'not a failure: it may have had nothing to say');
    // reasoning alone, or a tool call, is something: passed on as it comes
    const thinking = 'data: {"choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{"reasoning_content":"hm"},"finish_reason":null}]}\n\ndata: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"x","arguments":"{}"}}]},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n';
    const { g: g2 } = await setup({ a: [good('think', { handler: () => ({ raw: thinking }) })] });
    const r2 = await chat(g2, g2.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg(), stream: true });
    assert.deepEqual([r2.status, r2.model, r2.text], [200, 'think@a', thinking]);
    // every model answers empty: the agent gets the first empty answer – silence is an answer too
    const { g: g3, sb: sb3 } = await setup({ a: [good('blank2', { handler: () => ({ raw: empty }) })], b: [good('blank3', { handler: () => ({ raw: empty }) })] }, { 'blank2@a': { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } });
    const r3 = await chat(g3, g3.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg(), stream: true });
    assert.deepEqual([r3.status, r3.model, r3.text], [200, 'blank2@a', empty]);
    assert.equal(sb3!.log.length, 1, 'the other model was asked');
  });

  describe('a tool call the model wrote as text', () => {
    const tools = [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: { filePath: { type: 'string' } } } } }];
    const TEXT = '[read{filePath: "tools/stats.py"}]';
    const best = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };
    const callOf = (text: string): boolean => text.includes('"tool_calls":[{') && text.includes('"name":"read"');
    /** the text of a streamed answer */
    const saidIn = (text: string): string => text.split('\n').filter((l) => l.startsWith('data: {')).map((l) => (JSON.parse(l.slice(6)) as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content ?? '').join('');

    it('as the whole answer: nothing of it reaches the agent, the same model is asked once more – and told what was wrong', async () => {
      const { g, sa, bus } = await setup({ a: [good('gemma', { handler: (r) => (r.n === 1 ? { content: TEXT } : { content: '', toolCall: { name: 'read', args: { filePath: 'tools/stats.py' } } }) }), good('other')] }, { 'gemma@a': best });
      const k = g.issueKey({ purpose: 'session', label: 's1', onStuck: () => new Promise(() => undefined) });
      const r = await chat(g, k, { model: 'auto', messages: msg('Plan it'), tools, stream: true });
      assert.deepEqual([r.status, r.model, callOf(r.text)], [200, 'gemma@a', true]);
      assert.ok(!r.text.includes('stats.py\\"}]'), 'the text is not in the answer');
      assert.deepEqual(sa.log.map((x) => x.model), ['gemma', 'gemma']);
      const again = sa.log[1].body.messages as Array<{ role: string; content: string }>;
      assert.deepEqual(again.map((m) => m.role), ['user', 'assistant', 'user']);
      assert.equal(again[1].content, TEXT);
      assert.match(again[2].content, /the tool read written as text: nothing was run\. If you meant to use the tool, call it\. If the text is your answer .* call no tool/, 'no order: the person may have asked to see it only');
      assert.equal(g.textCall(k), undefined, 'the answer is a call');
      assert.deepEqual(bus.ofType('llm.textcall').map((e) => [e.source, e.data?.tool, e.data?.label]), [['gemma@a', 'read', 's1']]);
      assert.equal(bus.ofType('llm.request').length, bus.ofType('llm.response').length, 'both answers count');
    });

    it('again: a run nobody watches gets the next model; when none is left the agent gets the text, and the run is known to have ended with it', async () => {
      const { g, sa, sb } = await setup({ a: [good('gemma', { handler: () => ({ content: TEXT }) })], b: [good('ok', { handler: () => ({ content: '', toolCall: { name: 'read', args: {} } }) })] }, { 'gemma@a': best });
      const fallbacks: string[] = [];
      g.on('fallback', (f) => fallbacks.push(f.reason));
      const jira = g.issueKey({ purpose: 'jira' });
      const r = await chat(g, jira, { model: 'auto', messages: msg(), tools, stream: true });
      assert.deepEqual([r.model, callOf(r.text), sa.log.length, sb!.log.length], ['ok@b', true, 2, 1]);
      assert.equal((sb!.log[0].body.messages as unknown[]).length, 1, 'the next model is asked as the agent did');
      assert.deepEqual(fallbacks, ['gemma@a wrote its tool call as text (read)']);
      assert.equal(g.textCall(jira), undefined);
      // somebody watches: no other model takes over by itself
      const s = g.issueKey({ purpose: 'session', onStuck: () => new Promise(() => undefined) });
      const r2 = await chat(g, s, { model: 'auto', messages: msg(), tools, stream: true });
      assert.deepEqual([r2.status, r2.model, sa.log.length, sb!.log.length], [200, 'gemma@a', 4, 1]);
      assert.equal(saidIn(r2.text), TEXT);
      assert.deepEqual(g.textCall(s), { model: 'gemma@a', tool: 'read', text: TEXT });
      // (the next turn may ask for a summary alone, without tools: that one did not end with it)
      g.setActive(s, false);
      assert.equal(g.textCall(s), undefined);
      // the only model there is: asked once more, too – and the next request of the run begins anew
      const one = await setup({ a: [good('only', { handler: (q) => ({ content: q.n < 3 ? TEXT : 'Done.' }) })] });
      const o = one.g.issueKey({ purpose: 'session' });
      await chat(one.g, o, { model: 'auto', messages: msg(), tools, stream: true });
      assert.deepEqual([one.sa.log.length, one.g.textCall(o)?.tool], [2, 'read']);
      await chat(one.g, o, { model: 'auto', messages: msg(), tools, stream: true });
      assert.equal(one.g.textCall(o), undefined);
    });

    for (const refused of [false, true]) it(`after some thinking: that is with the agent at once, the call as text is not – ${refused ? 'it is, when the second request is refused: the answer there is' : 'the answer of the second request goes on from there'}`, async () => {
      const piece = (delta: Record<string, unknown>, finish: string | null = null): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      const [thinks, reads] = [piece({ role: 'assistant', reasoning_content: 'I read it.' }), piece({ role: 'assistant', tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'read', arguments: '{}' } }] }, 'tool_calls')];
      const call = [piece({ content: '[read{file' }), piece({ content: 'Path: "a.py"}]' }, 'stop')];
      let asked = 0;
      let letGo: () => void = () => undefined;
      const seen = new Promise<void>((r) => (letGo = r));
      const srv = createServer((req, res) => {
        req.resume();
        void (async () => {
          if (++asked > 1 && refused) return void res.writeHead(400, { 'content-type': 'application/json' }).end('{"error":{"message":"roles must alternate"}}');
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          if (asked > 1) return void res.end(`${reads}data: [DONE]\n\n`);
          res.write(thinks);
          // (written only once the agent has the thinking)
          await seen;
          res.write(call[0]);
          res.end(`${call[1]}data: [DONE]\n\n`);
        })();
      });
      await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
      try {
        const cfg = config({ endpoints: [{ name: 'a', baseUrl: `http://127.0.0.1:${(srv.address() as { port: number }).port}/v1`, apiKey: '' }] });
        const g = new LlmGateway(routerFor(cfg, [caps('thinker', 'a', { contextWindow: 64_000, nativeTools: true })], recordingBus()));
        gateways.push(g);
        await g.start();
        const k = g.issueKey({ purpose: 'session' });
        const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}` }, body: JSON.stringify({ model: 'auto', messages: msg(), tools, stream: true }) });
        const reader = res.body!.getReader();
        let text = Buffer.from((await reader.read()).value!).toString('utf8');
        assert.equal(text, thinks);
        letGo();
        for (let r = await reader.read(); !r.done; r = await reader.read()) text += Buffer.from(r.value).toString('utf8');
        assert.equal(text, `${thinks}${refused ? call.join('') : reads}data: [DONE]\n\n`);
        assert.equal(asked, 2);
        assert.equal(g.textCall(k)?.tool, refused ? 'read' : undefined);
      } finally {
        srv.closeAllConnections();
        srv.close();
      }
    });

    it('an answer that says it with words, one with no such tool, a request with no tools: as they come', async () => {
      for (const [content, more] of [[`I would read it: ${TEXT}`, { tools }], [`${TEXT} opens the file.`, { tools }], ['[delete{filePath: "a"}]', { tools }], ['read("a.py")', { tools }], ['[read{path: "a"}]', { tools }], [TEXT, {}]] as Array<[string, Record<string, unknown>]>) {
        const { g, sa } = await setup({ a: [good('m', { handler: () => ({ content }) })] });
        const k = g.issueKey({ purpose: 'session' });
        const r = await chat(g, k, { model: 'auto', messages: msg(), stream: true, ...more });
        assert.deepEqual([saidIn(r.text), sa.log.length, g.textCall(k)], [content, 1, undefined]);
      }
    });

    it('an answer that does not stream is looked at, too', async () => {
      const { g, sa } = await setup({ a: [good('m', { handler: (r) => ({ content: r.n === 1 ? `\`\`\`json\n${JSON.stringify({ name: 'read', arguments: { filePath: 'a' } }, null, 2)}\n\`\`\`` : 'It has one function.' }) })] });
      const r = await chat(g, g.issueKey({ purpose: 'session' }), { model: 'auto', messages: msg(), tools });
      assert.deepEqual([(JSON.parse(r.text) as { choices: Array<{ message: { content: string } }> }).choices[0].message.content, sa.log.length], ['It has one function.', 2]);
    });

    it('a normal answer does not start later: its first words are with the agent while the model still writes', async () => {
      const { g } = await setup({ a: [good('m', { handler: () => ({ stallAfter: ['Rea', 'ding ', 'the file'], stallMs: 20_000 }) })] });
      const k = g.issueKey({ purpose: 'session' });
      const ctrl = new AbortController();
      const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}` }, body: JSON.stringify({ model: 'auto', messages: msg(), tools, stream: true }), signal: ctrl.signal });
      const reader = res.body!.getReader();
      let text = '';
      while (!text.includes('the file')) text += Buffer.from((await reader.read()).value!).toString('utf8');
      assert.ok(!text.includes('[DONE]'));
      ctrl.abort();
    });
  });

  it('a stream that stops halfway is cut for the agent and counted against the model', async () => {
    const { g, router } = await setup({ a: [good('stall', { handler: () => ({ stallAfter: ['Hel', 'lo'], stallMs: 5000 }) })] }, {}, { idleMs: 300 });
    const k = g.issueKey({ purpose: 'jira' });
    const r = await chat(g, k, { model: 'auto', messages: msg(), stream: true }).catch((e: Error) => e);
    assert.ok(r instanceof Error || !(r as { text: string }).text.includes('[DONE]'), 'the agent sees a broken answer');
    assert.equal(router.get('stall@a')!.health.timeouts, 1);
    assert.ok(g.backAt('auto', keyOf(g, k), 10, false) > Date.now(), 'the run leaves it for a while');
  });

  describe('the window an agent is told', () => {
    const tools = [{ type: 'function', function: { name: 'x', parameters: { type: 'object' } } }];
    const talk = (words: number) => [{ role: 'user', content: 'do it' }, { role: 'assistant', content: 'word '.repeat(words) }, { role: 'user', content: 'go on' }];
    const best = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };
    const three = () => setup({ a: [good('mid', { ctx: 32_768 }), good('big', { ctx: 131_072 }), good('huge', { ctx: 262_144 })] }, { 'big@a': best }, { pauseWaitMs: 400 });

    it('is that of the model that answers: the chosen one\'s, or the one Auto takes; paused, the next one\'s – and back', async () => {
      const { g, router } = await three();
      const k = g.issueKey({ purpose: 'session' });
      assert.equal(g.windowFor(k), 131_072, 'Auto: not the smallest of all');
      g.pin(k, 'huge@a');
      assert.equal(g.windowFor(k), 262_144);
      g.pin(k, 'mid@a');
      assert.equal(g.windowFor(k), 32_768);
      g.pin(k, 'big@a');
      router.get('big@a')!.health.circuitOpenUntil = router.get('huge@a')!.health.circuitOpenUntil = Date.now() + 60_000;
      assert.equal(g.windowFor(k), 32_768, 'the model that steps in');
      router.get('big@a')!.health.circuitOpenUntil = 0;
      assert.equal(g.windowFor(k), 131_072, 'it is back');
      for (const h of router.list()) h.health.circuitOpenUntil = Date.now() + 60_000;
      assert.equal(g.windowFor(k), undefined, 'none answers: nothing is told');
      g.revokeKey(k);
      assert.equal(g.windowFor(k), undefined);
    });

    it('a long conversation is not told a smaller window while a model that holds it answers', async () => {
      const { g } = await setup({ a: [good('mid', { ctx: 32_768 }), good('big', { ctx: 131_072 })] }, { 'mid@a': best });
      const k = g.issueKey({ purpose: 'session' });
      assert.equal(g.windowFor(k), 32_768, 'the better one is the smaller one');
      assert.equal((await chat(g, k, { model: 'auto-32768', messages: talk(40_000), tools })).model, 'big@a');
      assert.equal(g.windowFor(k), 131_072);
      await chat(g, k, { model: 'auto-131072', messages: talk(10), tools });
      assert.equal(g.windowFor(k), 32_768, 'shortened: the better one again');
    });

    it('the virtual model of a window is Auto: the chosen model holds, and Auto picks by itself', async () => {
      const { g } = await three();
      const k = g.issueKey({ purpose: 'session' });
      assert.equal((await chat(g, k, { model: 'auto-32768', messages: msg(), tools })).model, 'big@a');
      g.pin(k, 'huge@a');
      assert.equal((await chat(g, k, { model: 'kurultay/auto-32768', messages: msg(), tools })).model, 'huge@a');
    });

    it('in the middle of a turn only a smaller model answers: a long conversation is told so (the agent shortens it), and goes on there', async () => {
      const { g, router, bus } = await three();
      const k = g.issueKey({ purpose: 'session' });
      router.get('big@a')!.health.circuitOpenUntil = router.get('huge@a')!.health.circuitOpenUntil = Date.now() + 60_000;
      const r = await chat(g, k, { model: 'auto-131072', messages: talk(40_000), tools });
      assert.equal(r.status, 400);
      assert.match(r.text, /context_length_exceeded/);
      assert.match(r.text, /the window of the model that answers now is 32768/);
      assert.ok(bus.history.some((e) => /too long for mid@a, which answers now/.test(e.message ?? '')), 'said in the log');
      assert.equal((await chat(g, k, { model: 'auto-131072', messages: talk(100), tools })).model, 'mid@a');
      // one that cannot get it shorter is not told so for ever: it waits for the larger model, as before
      for (let i = 0; i < 3; i++) assert.equal((await chat(g, k, { model: 'auto-131072', messages: talk(40_000), tools })).status, 400);
      assert.equal((await chat(g, k, { model: 'auto-131072', messages: talk(40_000), tools })).status, 503);
      // a first message has nothing to shorten: it waits
      const k2 = g.issueKey({ purpose: 'session' });
      assert.equal((await chat(g, k2, { model: 'auto-131072', messages: msg('word '.repeat(40_000)), tools })).status, 503);
    });

    it('a conversation that is too long again and again: after three times the turn ends, in words OpenCode does not shorten for', async () => {
      const long = 'word '.repeat(8000);
      const refused: string[] = [];
      for (const [name, handler] of [['by its length', undefined], ['by its server', () => ({ status: 400, error: "This model's maximum context length is 16384 tokens. However, you requested 17000 tokens." })]] as const) {
        const { g } = await setup({ a: [good('small', { ctx: 16_384, handler: (r) => (r.tools?.length ? handler?.() : { content: 'A summary' }) })] });
        const k = g.issueKey({ purpose: 'session' });
        const ask = async (of: string, messages: unknown[], more: Record<string, unknown> = { tools }) => {
          const res = await fetch(`${g.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}`, 'x-opencode-session-id': of }, body: JSON.stringify({ model: 'auto-16384', messages, ...more }) });
          return { status: res.status, text: await res.text() };
        };
        const work = handler ? talk(10) : [...talk(4000), { role: 'user', content: long }];
        for (let turn = 0; turn < 2; turn++) {
          for (let i = 0; i < 3; i++) {
            assert.match((await ask('s1', work)).text, /context_length_exceeded/, name);
            assert.equal((await ask('s1', msg('summarize it'), {})).status, 200);
          }
          assert.match((await ask('s2', work)).text, /context_length_exceeded/, 'another conversation of the run counts for itself');
          const last = await ask('s1', work);
          assert.equal(last.status, 400);
          refused.push(last.text);
        }
      }
      for (const text of refused) {
        assert.match(text, /The conversation does not get short enough for the context window of the model \(asked for it 3 times\): about \d+ tokens, and the (?:largest )?window of the models? is 16384/);
        assert.ok(isTooLong(text), 'a review makes its parts smaller for it');
        // (of the words OpenCode 2.7 shortens a conversation for)
        assert.doesNotMatch(text, /prompt is too long|exceeds the context window|maximum context length|context[_ ]length[_ ]exceeded|too many tokens|token limit exceeded|reduce the length|context window (?:exceeded|exceeds)|exceeds the limit of \d|request too large/i);
      }
    });

    it('an answer longer than the model has room for is asked shorter: a server refuses the whole request otherwise', async () => {
      const { g, router, sa } = await three();
      const k = g.issueKey({ purpose: 'session' });
      await chat(g, k, { model: 'auto-131072', messages: talk(20_000), tools, max_tokens: 16_384 });
      assert.equal(sa.log.at(-1)!.body.max_tokens, 16_384, 'there is room: as the agent asked');
      router.get('big@a')!.health.circuitOpenUntil = router.get('huge@a')!.health.circuitOpenUntil = Date.now() + 60_000;
      assert.equal((await chat(g, k, { model: 'auto-131072', messages: talk(16_000), tools, max_tokens: 16_384 })).model, 'mid@a');
      const asked = sa.log.at(-1)!.body.max_tokens as number;
      assert.ok(asked >= 1024 && asked < 16_384, String(asked));
    });

    it('an answer of a few tokens is no answer of an agent at work (Qwen Code asks for 1 in a small window until it was counted once): the room there is counts', async () => {
      const { g, router, sa } = await setup({ a: [good('small', { ctx: 16_384 })] }, { 'small@a': { maxOutputTokens: 4000 } });
      const k = g.issueKey({ purpose: 'review' });
      const asked = async (body: Record<string, unknown>) => {
        assert.equal((await chat(g, k, { model: 'auto-16384', ...body })).status, 200);
        return sa.log.at(-1)!.body;
      };
      assert.equal((await asked({ messages: msg(), tools, max_tokens: 1 })).max_tokens, 4000, 'as much as the model answers');
      const beside = (await asked({ messages: talk(9000), tools, max_completion_tokens: 1023 })).max_completion_tokens as number;
      assert.ok(beside >= 1024 && beside < 4000, `… and as there is room for: ${beside}`);
      // one that is long enough stays as it was asked; so does a short one without tools (a title), and none is made up
      assert.equal((await asked({ messages: msg(), tools, max_tokens: 1024 })).max_tokens, 1024);
      assert.equal((await asked({ messages: msg(), max_tokens: 30 })).max_tokens, 30);
      assert.deepEqual(Object.keys(await asked({ messages: msg(), tools })).filter((x) => x.startsWith('max_')), []);
      // the person's own for this model
      router.get('small@a')!.override.extraBody = { max_tokens: 700 };
      assert.equal((await asked({ messages: msg(), tools, max_tokens: 1 })).max_tokens, 700);
    });
  });

  it('models offered to agents: auto with the window of the model it takes now, fast, one per window, and each agent model; tiny and tool-less models are left out', async () => {
    const { g } = await setup({ a: [good('tiny', { ctx: 8192 }), good('mid', { ctx: 32_768 }), good('big', { ctx: 131_072 }), good('plain', { ctx: 65_536, tools: false })] }, { 'big@a': { tokensPerSec: 100, roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } });
    const ms = g.models();
    assert.deepEqual(ms.map((m) => [m.id, m.context]), [['auto', 131_072], ['fast', 131_072], ['auto-131072', 131_072], ['auto-32768', 32_768], ['mid@a', 32_768], ['big@a', 131_072]]);
    assert.equal(ms[1].context, 131_072, 'fast = big (the only measured speed)');
    assert.ok(ms.every((m) => m.context >= MIN_AGENT_WINDOW && m.tools));
    const res = await fetch(`${g.baseUrl}/models`, { headers: { authorization: `Bearer ${g.issueKey({ purpose: 'test' })}` } });
    const body = (await res.json()) as { data: Array<{ id: string; context_length: number }> };
    assert.deepEqual(body.data.map((m) => [m.id, m.context_length]), [['auto', 131_072], ['fast', 131_072], ['auto-131072', 131_072], ['auto-32768', 32_768], ['mid@a', 32_768], ['big@a', 131_072]]);
  });
});

describe('usage scanner', () => {
  it('takes the last usage of a stream, across chunk boundaries, and of a JSON body', () => {
    const s = new UsageScanner();
    const text = 'data: {"choices":[{"delta":{"content":"x"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":7}}\n\ndata: [DONE]\n\n';
    for (let i = 0; i < text.length; i += 9) s.feed(Buffer.from(text.slice(i, i + 9)));
    assert.deepEqual(s.result(true), { prompt: 120, completion: 7 });
    const j = new UsageScanner();
    j.feed(Buffer.from(JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } })));
    assert.deepEqual(j.result(false), { prompt: 5, completion: 2 });
  });
});

describe("Kurultay's MCP server", () => {
  /** a stdio MCP client of the test: one request, its answer */
  function mcp(env: Record<string, string>) {
    const p = spawn(process.execPath, [KURULTAY_MCP], { env: { ...process.env, ...env, HTTPS_PROXY: 'http://127.0.0.1:9', HTTP_PROXY: 'http://127.0.0.1:9' }, stdio: ['pipe', 'pipe', 'inherit'] });
    let n = 0;
    const waiting = new Map<number, (m: { result?: Record<string, unknown>; error?: { message: string } }) => void>();
    createInterface({ input: p.stdout }).on('line', (l) => {
      const m = JSON.parse(l) as { id: number; result?: Record<string, unknown>; error?: { message: string } };
      waiting.get(m.id)?.(m);
    });
    return {
      call: (method: string, params: unknown = {}) => new Promise<{ result?: Record<string, unknown>; error?: { message: string } }>((r) => { const id = ++n; waiting.set(id, r); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }),
      raw: (text: string) => p.stdin.write(text),
      close: () => p.stdin.end(),
    };
  }

  it('lists the tools of its run and forwards each call to Kurultay; another run\'s key sees nothing (and the proxy variables are not used)', async () => {
    const { g } = await setup({ a: [good('m1')] });
    const calls: unknown[] = [];
    const key = g.issueKey({ purpose: 'review', label: 'review:1' });
    g.setTools(key, [{ name: 'review_comment', description: 'a finding', inputSchema: { type: 'object', properties: { line: { type: 'integer' } } }, call: (a) => { calls.push(a); return Number(a.line) > 0 ? { ok: true, text: 'Taken' } : { ok: false, text: 'line: give the line number' }; } }]);
    const c = mcp({ KURULTAY_TOOLS_URL: g.toolsUrl, KURULTAY_TOOLS_KEY: key });
    try {
      assert.equal((await c.call('initialize', { protocolVersion: '2025-06-18' })).result?.serverInfo && 'ok', 'ok');
      const tools = (await c.call('tools/list')).result?.tools as Array<{ name: string; inputSchema: unknown }>;
      assert.deepEqual(tools.map((t) => t.name), ['review_comment']);
      assert.deepEqual((await c.call('tools/call', { name: 'review_comment', arguments: { line: 3 } })).result, { content: [{ type: 'text', text: 'Taken' }], isError: false });
      assert.deepEqual((await c.call('tools/call', { name: 'review_comment', arguments: { line: 0 } })).result, { content: [{ type: 'text', text: 'line: give the line number' }], isError: true });
      assert.equal(((await c.call('tools/call', { name: 'rm_rf', arguments: {} })).result as { isError: boolean }).isError, true);
      assert.deepEqual(calls, [{ line: 3 }, { line: 0 }]);
      assert.match((await c.call('resources/list')).error?.message ?? '', /Method not found/);
    } finally {
      c.close();
    }
    // a key without tools gets none, an unknown key nothing at all
    const other = g.issueKey({ purpose: 'session' });
    const list = await fetch(g.toolsUrl, { headers: { authorization: `Bearer ${other}` } });
    assert.deepEqual(await list.json(), { tools: [] });
    assert.equal((await fetch(g.toolsUrl, { headers: { authorization: 'Bearer nope' } })).status, 401);
    const wrong = await fetch(`${g.toolsUrl}/call`, { method: 'POST', headers: { authorization: `Bearer ${other}`, 'content-type': 'application/json' }, body: JSON.stringify({ name: 'review_comment', arguments: { line: 3 } }) });
    assert.equal(wrong.status, 404);
    assert.equal(calls.length, 2, 'the run without the tool could not call it');
  });

  it('the hook of a sub-agent\'s start answers over HTTP, only a run\'s key; what is not JSON is a 400', async () => {
    const { g } = await setup({ a: [good('m')] });
    const post = (key: string, body: string): Promise<Response> => fetch(g.toolsUrl.replace(/\/tools$/, '/sub-agent'), { method: 'POST', headers: { authorization: `Bearer ${key}` }, body });
    const key = g.issueKey({ purpose: 'session' });
    const r = await post(key, JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'agent', tool_input: { prompt: 'x', run_in_background: true } }));
    assert.equal(r.status, 200);
    assert.match(await r.text(), /"run_in_background":false/);
    assert.deepEqual([(await post(key, '{')).status, (await post('nope', '{}')).status], [400, 401]);
  });

  it('a run waits until its agent has the tools (its MCP server read them) – at most the time given; a run without tools, or one whose key is gone, does not wait', async () => {
    const { g } = await setup({ a: [good('m1')] });
    const tool = { name: 'review_comment', description: 'a finding', inputSchema: { type: 'object' }, call: () => ({ ok: true, text: 'Taken' }) };
    const key = g.issueKey({ purpose: 'review', label: 'review:w', tools: [tool] });
    let got: boolean | undefined;
    const waiting = g.toolsListed(key, 10_000).then((v) => (got = v));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(got, undefined, 'still waiting');
    const c = mcp({ KURULTAY_TOOLS_URL: g.toolsUrl, KURULTAY_TOOLS_KEY: key });
    try {
      const t0 = Date.now();
      await c.call('tools/list');
      await waiting;
      assert.equal(got, true);
      assert.ok(Date.now() - t0 < 2000);
    } finally {
      c.close();
    }
    // read before: no wait at all
    assert.equal(await g.toolsListed(key, 1), true);
    // an answer that is still on its way (a busy computer) is not read
    const slow = g.issueKey({ purpose: 'session', tools: [tool] });
    const { end } = ServerResponse.prototype;
    let out = false;
    ServerResponse.prototype.end = function (this: ServerResponse, ...a: unknown[]) {
      setTimeout(() => { out = true; (end as (...x: unknown[]) => unknown).apply(this, a); }, 150);
      return this;
    } as typeof end;
    try {
      const before = g.toolsListed(slow, 10_000).then((ok) => [ok, out]);
      const r = await fetch(g.toolsUrl, { headers: { authorization: `Bearer ${slow}` } });
      assert.equal(((await r.json()) as { tools: unknown[] }).tools.length, 1);
      assert.deepEqual(await before, [true, true]);
    } finally {
      ServerResponse.prototype.end = end;
    }
    // never read: false after the time given
    const late = g.issueKey({ purpose: 'review', tools: [tool] });
    const t1 = Date.now();
    assert.equal(await g.toolsListed(late, 150), false);
    assert.ok(Date.now() - t1 >= 140);
    // no tools: nothing to wait for; an unknown key: nothing either
    assert.equal(await g.toolsListed(g.issueKey({ purpose: 'session' }), 10_000), true);
    assert.equal(await g.toolsListed('nope', 10_000), true);
    // the run ends while it waits: let go at once
    const gone = g.issueKey({ purpose: 'review', tools: [tool] });
    const w = g.toolsListed(gone, 10_000);
    g.revokeKey(gone);
    assert.equal(await w, false);
  });

  it('Kurultay gone or answering nonsense: the agent gets an error, not a hang; junk lines and notifications get no answer', async () => {
    const dead = mcp({ KURULTAY_TOOLS_URL: 'http://127.0.0.1:9/kurultay/tools', KURULTAY_TOOLS_KEY: 'k' });
    try {
      assert.deepEqual((await dead.call('ping')).result, {});
      assert.match((await dead.call('tools/list')).error?.message ?? '', /Kurultay did not give its tools \(0\)/);
      const r = (await dead.call('tools/call', { name: 'x' })).result as { content: Array<{ text: string }>; isError: boolean };
      assert.equal(r.isError, true);
      assert.match(r.content[0].text, /Kurultay cannot be reached/);
    } finally {
      dead.close();
    }
    // a server that answers with something that is not JSON
    const odd = createServer((_q, res) => res.end('not json'));
    await new Promise<void>((done) => odd.listen(0, '127.0.0.1', done));
    const c = mcp({ KURULTAY_TOOLS_URL: `http://127.0.0.1:${(odd.address() as { port: number }).port}/t`, KURULTAY_TOOLS_KEY: 'k' });
    try {
      assert.match((await c.call('tools/list')).error?.message ?? '', /did not give its tools \(200\)/);
      // junk, an empty line and a notification: nothing comes back for them, the next request is answered
      c.raw('{oops\n\n' + JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
      assert.deepEqual((await c.call('ping')).result, {});
    } finally {
      c.close();
      odd.close();
    }
  });
});
