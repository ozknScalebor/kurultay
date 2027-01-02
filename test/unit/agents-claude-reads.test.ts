import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it, type TestContext } from 'node:test';
import { LlmGateway } from '../../src/agents/gateway.js';
import { startMockServer, type MockModel, type MockServerHandle } from '../../src/mock/server.js';
import { caps, config, recordingBus, routerFor } from '../helpers.js';

/**
 * A file larger than the window, read by Claude Code: the gateway cuts a part that is too long, says where to go on, tells
 * what was read before the conversation was shortened, and ends a turn that begins again each time. (OpenCode and Qwen Code:
 * agents-gateway.test.ts; the real program: test/agents/shortened.ts)
 */
describe('a file larger than the window, which Claude Code reads in parts', () => {
  const servers: MockServerHandle[] = [];
  const gateways: LlmGateway[] = [];
  after(async () => {
    await Promise.all(gateways.map((g) => g.close()));
    await Promise.all(servers.map((s) => s.close()));
  });

  const LINES = 3000;
  const line = (n: number): string => `${n}\t${'x'.repeat(55)}`;
  /** a part as its Read gives it: the lines with their numbers, and nothing that says whether the file goes on */
  const read = (from: number, to: number): string => Array.from({ length: to - from + 1 }, (_, i) => line(from + i)).join('\n');
  const user = (text: string) => ({ role: 'user', content: text });
  const call = (id: string, name: string, input: unknown) => ({ role: 'assistant', content: [{ type: 'tool_use', id, name, input }] });
  const gave = (id: string, content: string, more: object = {}) => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...more }] });
  const SHORT = user('This session is being continued from a previous conversation that ran out of context.\nSummary: a file is converted.');

  async function talk(t: TestContext, models: MockModel[] = [{ id: 'm1', quality: 'good', tools: true, ctx: 32_768, handler: () => ({ content: 'ok' }) }]) {
    const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-read-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const file = join(dir, 'radio.cpp');
    writeFileSync(file, `${'x'.repeat(55)}\n`.repeat(LINES));
    const s = await startMockServer(models);
    servers.push(s);
    const bus = recordingBus();
    const g = new LlmGateway(routerFor(config({ endpoints: [{ name: 'a', baseUrl: s.url, apiKey: 'REAL' }] }), models.map((m) => caps(m.id, 'a', { contextWindow: m.ctx, nativeTools: true })), bus), bus);
    gateways.push(g);
    await g.start();
    const k = g.issueKey({ purpose: 'session', cwd: dir });
    const ask = async (messages: unknown[], o: { model?: string; agent?: string; summary?: boolean } = {}) => {
      const before = s.log.length;
      const res = await fetch(`http://127.0.0.1:${g.port}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${k}`, 'x-claude-code-session-id': 's1', ...(o.agent ? { 'x-claude-code-agent-id': o.agent } : {}), ...(o.summary ? { 'x-claude-code-request-class': 'compaction' } : {}) }, body: JSON.stringify({ model: o.model ?? 'auto-32768', max_tokens: 1000, messages, tools: [{ name: 'Read', input_schema: { type: 'object', properties: {} } }] }) });
      const text = await res.text();
      return { status: res.status, text, asked: s.log.length - before, sent: (s.log.at(-1)?.body.messages ?? []) as Array<{ role: string; content: string }> };
    };
    const part = (id: string, from: number, to: number, path = file) => [call(id, 'Read', { file_path: path, offset: from }), gave(id, read(from, to))];
    return { g, k, ask, part, file, dir };
  }
  /** what a request says of the parts that are gone */
  const told = (r: { sent: Array<{ content: string }> }) => /- .*: lines .*/.exec(r.sent[0]!.content)?.[0];
  /** the answer of a tool as the model got it */
  const answer = (r: { sent: Array<{ role: string; content: string }> }, n = 0) => r.sent.filter((m) => m.role === 'tool')[n]!.content;

  it('a part is cut to what the window has room for, by whole lines, and says in Claude Code\'s own words how to go on; in a large window it is as it was', async (t) => {
    const { ask, part, file } = await talk(t, [{ id: 'm1', quality: 'good', tools: true, ctx: 131_072, handler: () => ({ content: 'ok' }) }]);
    const messages = [user('Read it'), ...part('c1', 1, 782), ...part('c2', 783, 800)];
    const r = await ask(messages);
    const got = answer(r);
    const lines = got.split('\n').filter((l) => /^\d+\tx{55}$/.test(l));
    const n = lines.length;
    assert.deepEqual(lines, read(1, n).split('\n'), 'whole lines, none left out');
    assert.ok(got.length > 23_000 && got.length < 25_500, `${got.length} characters`);
    assert.ok(got.endsWith(`\n\n<system-reminder>\n[Truncated: PARTIAL view — ${file}: showing lines 1-${n}, for there is no room for more at once. Call Read with offset=${n + 1} limit=${n} for the next page.]\n</system-reminder>`), got.slice(-300));
    assert.equal(answer(r, 1), read(783, 800));
    assert.equal(answer(await ask(messages, { agent: 'in a large window', model: 'auto-131072' })), read(1, 782));
  });

  it('the answer of another tool keeps its beginning and its end; one long line, or a file with only words after it, is left as it is', async (t) => {
    const { ask, file } = await talk(t);
    const other = answer(await ask([user('Test it'), call('t1', 'Bash', { command: 'npm test' }), gave('t1', `START ${'y'.repeat(50_000)} END`)]));
    assert.match(other, /^START y+\n…\[\d+ characters cut\]…\ny+ END$/);
    const one = `1\t${'x'.repeat(30_000)}`;
    assert.equal(answer(await ask([user('Read it'), call('c1', 'Read', { file_path: file }), gave('c1', one)], { agent: 'a' })), one);
    const few = `${read(1, 5)}\n\n<system-reminder>\n${'w'.repeat(30_000)}\n</system-reminder>`;
    assert.equal(answer(await ask([user('Read it'), call('c1', 'Read', { file_path: file }), gave('c1', few)], { agent: 'b' })), few);
    // what is no part of a file (it was not found, it did not change since) is an answer like any other
    for (const said of ['File does not exist.', '<system-reminder>File unchanged since last read.</system-reminder>']) assert.ok(answer(await ask([user('Read it'), call('c1', 'Read', { file_path: file }), gave('c1', said)], { agent: said })).includes(said));
  });

  it('several files read at once share the room there is', async (t) => {
    const { ask, file, dir } = await talk(t);
    const files = ['a.cpp', 'b.cpp', 'c.cpp'].map((f) => join(dir, f));
    for (const f of files) writeFileSync(f, `${'x'.repeat(55)}\n`.repeat(600));
    // (lines that cost more than those above)
    const dear = (n: number): string => Array.from({ length: n }, (_, i) => `${i + 1}\t${'{a;1} '.repeat(9)}`).join('\n');
    const r = await ask([user('Read them'),
      { role: 'assistant', content: [...files, file].map((f, i) => ({ type: 'tool_use', id: `c${i}`, name: 'Read', input: { file_path: f } })) },
      { role: 'user', content: [...files.map((_, i) => ({ type: 'tool_result', tool_use_id: `c${i}`, content: dear(400) })), { type: 'tool_result', tool_use_id: 'c3', content: read(1, 10) }] }]);
    const got = [0, 1, 2, 3].map((i) => answer(r, i));
    assert.equal(got[3], read(1, 10), 'the short one whole');
    for (const [i, f] of files.entries()) assert.match(got[i]!, new RegExp(`PARTIAL view — ${f.replace(/[\\^$.]/g, '\\$&')}: showing lines 1-\\d+,`));
    assert.ok(got.join('').length < 60_000, `${got.join('').length} characters`);
  });

  it('what Claude Code says below a part that is cut stays: the rules of a folder, where it works after the conversation was shortened, its word on other parts – only what it says of a part that was cut here is another one now', async (t) => {
    const { ask, file, dir } = await talk(t);
    const files = ['a.cpp', 'b.cpp', 'c.cpp'].map((f) => join(dir, f));
    for (const f of files) writeFileSync(f, `${'x'.repeat(55)}\n`.repeat(900));
    const partial = (f: string, from: number, to: number) => `[Truncated: PARTIAL view — ${f}: showing lines ${from}-${to} of 900 total (4429 tokens, cap 4156). Call Read with offset=${to + 1} limit=${to} for the next page. Do NOT answer from this page alone.]`;
    const rules = '<system-reminder>\nContents of sub/CLAUDE.md:\n\nEvery function has a German name.\n</system-reminder>';
    const notes = `${rules}\n\n<system-reminder>\n${files.map((f) => partial(f, 1, 782)).join('\n\n')}\n</system-reminder>`;
    const use = (list: string[]) => ({ role: 'assistant', content: list.map((f, i) => ({ type: 'tool_use', id: `c${i}`, name: 'Read', input: { file_path: f } })) });
    const messages = [user('Read them'), use(files), { role: 'user', content: [...files.map((_, i) => ({ type: 'tool_result', tool_use_id: `c${i}`, content: read(1, 782) })), { type: 'text', text: notes }] }];
    for (const agent of ['first', 'first']) {
      // (again in the next request: what was cut stays so)
      const r = await ask(messages, { agent });
      const last = answer(r, 2);
      assert.ok(last.includes(rules), last.slice(-800));
      for (const [i, f] of files.entries()) {
        const all = r.sent.map((m) => m.content).join('\n').split(`PARTIAL view — ${f}: showing lines`).length - 1;
        assert.equal(all, 1, `${f} is spoken of once`);
        assert.match(answer(r, i), /showing lines 1-\d{2,3}, for there is no room for more at once/);
      }
      assert.doesNotMatch(last, /<system-reminder>\s*<\/system-reminder>/);
    }
    // one alone; and the word on a part that was not cut stays
    const own = `${read(1, 782)}\n\n<system-reminder>\n${partial(files[0]!, 783, 850)}\n\n${partial(file, 1, 782)}\n</system-reminder>`;
    const one = answer(await ask([user('Read it'), call('c1', 'Read', { file_path: file }), gave('c1', own)], { agent: 'b' }));
    assert.ok(one.includes(partial(files[0]!, 783, 850)) && !one.includes(partial(file, 1, 782)), one.slice(-900));
  });

  it('what it read before the conversation was shortened is told, with where to go on: from what is on the disk, for Claude Code does not say that a file goes on', async (t) => {
    const { g, k, ask, part, file } = await talk(t);
    const first = [user('Convert it'), ...part('c1', 1, 300), ...part('c2', 301, 600)];
    assert.equal(told(await ask(first)), undefined);
    await ask([...first, user('Sum up')], { summary: true });
    const r = await ask([SHORT]);
    assert.match(r.sent[0]!.content, /You read these parts of files before the conversation was shortened/);
    assert.equal(told(r), `- ${file}: lines 1-600 – go on with offset=601`);
    // to its end
    for (let from = 601; from < LINES; from += 300) await ask([SHORT, ...part(`d${from}`, from, from + 299)]);
    assert.equal(told(await ask([SHORT])), `- ${file}: lines 1-${LINES} (to its end)`);
    // not to a sub-agent, and not after the person's next message
    assert.equal(told(await ask([SHORT], { agent: 'sub' })), undefined);
    g.messageGoes(k, 's1');
    assert.equal(told(await ask([SHORT])), undefined);
  });

  it('a part that was cut counts as far as it was given, and how many lines there is room for is told with it', async (t) => {
    const { ask, part, file } = await talk(t);
    const got = answer(await ask([user('Convert it'), ...part('c1', 1, 782)]));
    const n = Number(/showing lines 1-(\d+)/.exec(got)![1]);
    assert.equal(told(await ask([SHORT])), `- ${file}: lines 1-${n} – go on with offset=${n + 1}, limit=${n}`);
    // … and where Claude Code itself says how much it gives at once
    const own = await talk(t);
    await own.ask([user('Convert it'), call('c1', 'Read', { file_path: own.file }), gave('c1', `${read(1, 200)}\n\n<system-reminder>\n[Truncated: PARTIAL view — ${own.file}: showing lines 1-200 of 3000 total. Call Read with offset=201 limit=200 for the next page.]\n</system-reminder>`)]);
    assert.equal(told(await own.ask([SHORT])), `- ${own.file}: lines 1-200 – go on with offset=201, limit=200`);
  });

  it('one that begins again each time ends the turn, and Claude Code\'s own second try of that request is no new beginning; the person\'s next message is', async (t) => {
    const { g, k, ask, part } = await talk(t);
    const round = async (id: string, from: number) => [(await ask([SHORT, ...part(id, from, from + 299)])).status, (await ask([SHORT])).status];
    for (const from of [1, 301, 601, 901]) assert.deepEqual(await round(`a${from}`, from), [200, 200]);
    assert.deepEqual(await round('b1', 1), [200, 200]);
    await ask([SHORT, ...part('b2', 1, 300)]);
    const end = await ask([SHORT]);
    assert.equal(end.status, 400);
    assert.match(end.text, /goes round in circles \(radio\.cpp\)/);
    // (its own words stand elsewhere in it then)
    const again = await ask([SHORT, user('<system-reminder>\nToday is another day.\n</system-reminder>')]);
    assert.deepEqual([again.status, again.asked], [400, 0], again.text);
    assert.match(again.text, /goes round in circles/);
    g.messageGoes(k, 's1');
    assert.equal((await ask([SHORT])).status, 200);
  });

  it('why a request did not fit is kept for a turn that only says that it did not – of that run, and since that time', async (t) => {
    const { g, k, ask } = await talk(t);
    const since = Date.now();
    assert.equal(g.tooLong(k, since), undefined);
    const r = await ask([user('a'), { role: 'assistant', content: 'b' }, user('word '.repeat(60_000))]);
    assert.equal(r.status, 400);
    assert.match(g.tooLong(k, since)!, /^about \d+ tokens, and the largest window of the models is 32768$/);
    assert.equal(g.tooLong(k, Date.now() + 1000), undefined, 'an earlier turn\'s');
    assert.equal(g.tooLong(g.issueKey({ purpose: 'session' }), since), undefined, 'another run\'s');
    assert.equal(g.tooLong('sk-nobody', since), undefined);
  });
});
