/**
 * A conversation that becomes too long for the window of the model, against the real agent program: the agent writes a
 * summary of it and goes on with that. ACP passes the summary on as if it were said to the person – it stood in the
 * answer, at a 16K window in almost every turn, and more than once. Kurultay knows it by its mark and leaves it out.
 * And the summary stood for the person's message, too: Kurultay gives the model their words again.
 * One that does not get short enough was shortened without end: Kurultay ends the turn.
 * A file larger than the window was begun anew after each summary, without end (seen with a real model: 11 minutes, 6568
 * lines): the model is told where it was – no line is left out –, and one that begins anew all the same is stopped, but
 * not one that changes the file meanwhile.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentHost } from '../../src/agents/host.js';
import { jiraAgentRun } from '../../src/agents/jira-run.js';
import { AGENTS, type AgentId } from '../../src/agents/specs.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { EventBus } from '../../src/util/events.js';
import { caps, config, routerFor } from '../helpers.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const WINDOW = 16_384;
const FILES = 8;

export function agentShortened(id: AgentId): void {
  const spec = AGENTS[id];
  const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents');
  let installed = false;
  try { installed = existsSync(join(agentsDir, id, spec.bin())); } catch { installed = false; }
  const skip = installed ? false : `${spec.title} is not installed – run: node scripts/fetch-agents.mjs ${id}`;

  describe(`${spec.title}: a conversation it shortens`, { skip, timeout: 300_000 }, () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), `k-shortened-${id}-`)));
    const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    const work = join(base, 'project');
    let mock: MockServerHandle;
    let host: AgentHost;
    /** the requests of the work, and how many summaries of the conversation the agent asked for */
    const seen: MockRequest[] = [];
    let summaries = 0;
    let left = 0;
    /** the model of the test with a large file */
    let big: ((req: MockRequest) => MockReply) | undefined;

    const answer = (req: MockRequest): MockReply => {
      const names = ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
      if (!names.length) {
        const summary = JSON.stringify(req.messages).includes('<conversation>');
        if (summary) summaries++;
        return { content: summary ? 'SUMMARY of what was done' : 'Title' };
      }
      seen.push(req);
      if (big) return big(req);
      if (!left) return { content: 'All of them are read.' };
      left--;
      return { content: `Reading part ${left}.`, toolCall: { name: 'read', args: { filePath: join(work, `part${left}.txt`) } } };
    };

    before(async () => {
      for (const d of ['kurultay-home', 'user-home', 'project']) mkdirSync(join(base, d));
      process.env.KURULTAY_HOME = join(base, 'kurultay-home');
      process.env.KURULTAY_AGENTS_DIR = agentsDir;
      delete process.env.KURULTAY_TEST_AGENT;
      process.env.HOME = process.env.USERPROFILE = join(base, 'user-home');
      for (let i = 0; i < FILES; i++) writeFileSync(join(work, `part${i}.txt`), Array.from({ length: 80 }, (_, k) => `part ${i} line ${k}: lorem ipsum dolor sit amet consectetur`).join('\n'));
      mock = await startMockServer([{ id: 'm', quality: 'good', tools: true, ctx: WINDOW * 4, handler: answer }]);
      const router = routerFor(config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'K' }] }), [caps('m', 'mock', { contextWindow: WINDOW, maxOutputTokens: 4096 })]);
      host = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test', permissions: () => 'auto' });
    });
    after(async () => {
      await host?.close();
      await mock?.close();
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    });

    it('its summary is no part of the answer, that it shortens the conversation is told each time, and the model still has what the person asked', async () => {
      const h = await host.run(id, 'shortened', { cwd: work, purpose: 'session', label: 'shortened' });
      const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
      const said: string[] = [];
      let shortened = 0;
      h.rt.on('event', (s, e) => {
        if (s !== sid) return;
        if (e.type === 'text') said.push(e.text);
        if (e.type === 'shortened') shortened++;
      });
      for (const n of [1, 2]) {
        left = FILES;
        summaries = shortened = said.length = seen.length = 0;
        const words = `Message ${n}: read the files, change nothing.`;
        assert.equal(await h.rt.prompt(sid, `[Kurultay] Some rules.\n\n${words}`, undefined, undefined, words), 'end_turn');
        assert.equal(left, 0);
        assert.ok(summaries > 0, `the conversation became too long: ${seen.length} requests`);
        assert.doesNotMatch(said.join(''), /SUMMARY/);
        assert.match(said.join(''), /Reading part 7\..*Reading part 0\..*All of them are read\.$/s);
        assert.equal(shortened, summaries);
        // … in every request of the turn: in the message itself (OpenCode sends it again in some cases), else given again
        const all = seen.map((r) => JSON.stringify(r.messages));
        assert.deepEqual(all.filter((m) => !m.includes(words)), []);
        const again = all.filter((m) => m.includes('The conversation was shortened'));
        assert.ok(n > 1 || again.length > 0, 'the first message was not left in the shortened conversation');
        assert.deepEqual(again.filter((m) => m.split(words).length !== 2), [], 'once');
      }
      await host.end(id, 'shortened');
    });

    it('"go on" after a turn that ended too early: what was asked before stays in every request, also in a new process', async () => {
      const words = 'Read the files. Change nothing, commit nothing.';
      const run = () => host.run(id, 'go on', { cwd: work, purpose: 'session', label: 'go on' });
      let h = await run();
      const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
      left = 1;
      assert.equal(await h.rt.prompt(sid, `[Kurultay] Some rules.\n\n${words}`, undefined, undefined, words), 'end_turn');
      for (const again of [false, true]) {
        if (again) {
          await host.end(id, 'go on');
          h = await run();
          await h.rt.loadSession(sid, work, h.mcp);
        }
        left = FILES;
        summaries = seen.length = 0;
        assert.equal(await h.rt.prompt(sid, 'Go on.', undefined, undefined, 'Go on.'), 'end_turn');
        assert.ok(summaries > 0, `the conversation became too long: ${seen.length} requests`);
        assert.deepEqual(seen.map((r) => JSON.stringify(r.messages).split(words).length - 1).filter((n) => n !== 1), [], 'once in each request');
      }
      await host.end(id, 'go on');
    });

    it('a Jira work: the model has the issue to the end, also in the turn of a note', async () => {
      left = FILES;
      summaries = seen.length = 0;
      const [task, note] = ['Return int64, never touch the public API of the parser.', 'Also write a test.'];
      let notes = [note];
      const at: number[] = [];
      const r = await jiraAgentRun({
        host, agent: id, root: work, task, label: 'jira:A-1', model: { key: 'm@mock', model: 'm' }, signal: new AbortController().signal, guidance: { text: '[Kurultay] Some rules.', readRoots: [] } as never,
        // (it comes when the first turn is at its end)
        inbox: { unread: () => (left ? [] : notes), clear: () => void (notes = []) } as never,
        onNote: () => {
          at.push(seen.length, summaries);
          left = 2;
        },
      });
      assert.equal(r.status, 'completed');
      assert.ok(at[1] > 0 && seen.length > at[0] + 1, `shortened before the note: ${at}, ${seen.length} requests`);
      const all = seen.map((x) => JSON.stringify(x.messages));
      assert.equal(all.filter((m) => m.split(task).length === 2).length, all.length, 'once in every request');
      assert.equal(all.slice(at[0]).filter((m) => m.split(note).length === 2).length, all.length - at[0]);
    });

    it('a long message after others: the turn goes on once the conversation is shortened; one that never fits ends it, and it does not shorten without end', async () => {
      // (whether the agent sums the long message up as well, or sends it once more, depends on how much stood before it: the
      // system prompt is longer on Windows, or with rules of the project)
      const [goesOn, tooLong] = [/^end_turn$/, /^The model's context window is 16K tokens, /];
      const either = new RegExp(`${goesOn.source}|${tooLong.source}`);
      const rules = join(work, 'AGENTS.md');
      for (const more of [0, 600]) {
        if (more) writeFileSync(rules, 'A rule. '.repeat(more / 8));
        const h = await host.run(id, 'long', { cwd: work, purpose: 'session', label: 'long' });
        for (const [length, ends] of [[16_000, goesOn], [24_000, either], [60_000, tooLong]] as const) {
          const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
          const say = (text: string) => h.rt.prompt(sid, text, undefined, undefined, text);
          left = 0;
          for (let i = 0; i < 6; i++) await say(`Message ${i}: ${'word '.repeat(600)}`);
          summaries = 0;
          const end = await say(`Look at this: ${'the limit holds '.repeat(length / 16)}`).catch((e: Error) => e.message);
          assert.match(end, ends, `${length} characters`);
          assert.ok(summaries > 0 && summaries <= 4, `${length} characters: ${summaries} summaries`);
          if (ends === tooLong) continue;
          // (the window has no room for the whole of it beside the tools: the model is told that it is cut)
          if (length > 16_000 && goesOn.test(end)) assert.match(JSON.stringify(seen.at(-1)!.messages), /as far as there was room for it[^:]*:\\n\\nLook at this: the limit holds .*…\[\d+ characters cut\]…/);
          assert.equal(await say('And a short one.'), 'end_turn');
        }
        await host.end(id, 'long');
      }
      rmSync(rules);
    });

    it('a file larger than the window: a model that goes on where it is told reads it to its end; one that begins anew each time ends the turn, with the reason', async () => {
      const file = join(work, 'radio.cpp');
      const LINES = 2600;
      writeFileSync(file, Array.from({ length: LINES }, (_, i) => `void line_${i + 1}(); // ${'x'.repeat(30)}`).join('\n'));
      const h = await host.run(id, 'big', { cwd: work, purpose: 'session', label: 'big' });
      const words = 'Read the whole of radio.cpp and tell me how many functions it has.';
      const offsets: number[] = [];
      /** a model that only knows what stands in the conversation: the last part it was given, or what it is told of those that are gone */
      const reader = (listens: boolean) => (req: MockRequest): MockReply => {
        const all = JSON.stringify(req.messages);
        const at = [...all.matchAll(/Use offset=(\d+) to continue/g)].at(-1)?.[1];
        if (all.includes(`line_${LINES}(`)) return { content: `It has ${LINES} functions.` };
        const told = listens ? /go on with offset=(\d+)/.exec(all)?.[1] : undefined;
        const offset = Number(at ?? told ?? 1);
        offsets.push(offset);
        // (the test ends, whatever the agent does)
        if (offsets.length > 60) return { content: 'It never ended.' };
        return { content: '', toolCall: { name: 'read', args: { filePath: file, offset } } };
      };
      try {
        for (const listens of [true, false]) {
          big = reader(listens);
          offsets.length = summaries = seen.length = 0;
          const said: string[] = [];
          const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
          h.rt.on('event', (s, e) => { if (s === sid && e.type === 'text') said.push(e.text); });
          const end = await h.rt.prompt(sid, words, undefined, undefined, words).catch((e: Error) => e.message);
          assert.ok(summaries > 1, `the file is larger than the window: ${offsets}`);
          if (listens) {
            assert.equal(end, 'end_turn');
            assert.equal(said.join(''), `It has ${LINES} functions.`);
            // (a part the conversation was shortened with before the model saw it is read once more)
            assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b), 'one after the other');
            assert.ok(offsets.length <= new Set(offsets).size + summaries, `${offsets}`);
            const lines = new Set(seen.flatMap((r) => r.messages.filter((m) => m.role === 'tool').flatMap((m) => [...JSON.stringify(m.content).matchAll(/void line_(\d+)\(/g)].map((x) => x[1]))));
            assert.equal(lines.size, LINES, 'the model got every line');
          } else {
            assert.match(end, /^OpenCode went round in circles, so Kurultay ended the turn: it read radio\.cpp again and again, .*window \(16K tokens\)/);
            assert.ok(summaries <= 5, `${summaries} summaries`);
          }
        }
      } finally {
        big = undefined;
        await host.end(id, 'big');
      }
    });

    it('a large file that is changed place by place, then read once more to check it: each change comes with the reading of the next place, no request shows it once the conversation is shortened – and the turn goes on to the end', async () => {
      const file = join(work, 'places.cpp');
      const [LINES, PLACES] = [1000, 5];
      writeFileSync(file, Array.from({ length: LINES }, (_, i) => `void line_${i + 1}(); // ${'x'.repeat(30)}`).join('\n'));
      const at = (place: number) => (place * LINES) / PLACES + 1;
      const h = await host.run(id, 'places', { cwd: work, purpose: 'session', label: 'places' });
      let calls = 0;
      /** an answer with several calls, as a model gives them */
      const call = (req: MockRequest, ...all: Array<[string, Record<string, unknown>]>): MockReply => {
        const prompt_tokens = Math.ceil(JSON.stringify([req.messages, req.tools]).length / 3.6);
        const tool_calls = all.map(([name, args], index) => ({ index, id: `p${++calls}`, type: 'function', function: { name, arguments: JSON.stringify({ filePath: file, ...args }) } }));
        return { raw: [{ choices: [{ index: 0, delta: { tool_calls } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }, { choices: [], usage: { prompt_tokens, completion_tokens: 60, total_tokens: prompt_tokens + 60 } }].map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') };
      };
      let whole = false;
      let place = 0;
      let checked = 1;
      big = (req) => {
        const all = JSON.stringify(req.messages);
        whole ||= all.includes(`line_${LINES}(`);
        if (calls > 60) return { content: 'It never ended.' };
        if (place === PLACES) {
          const last = req.messages.at(-1);
          const part = last?.role === 'tool' ? JSON.stringify(last.content) : '';
          checked = part.includes(`line_${LINES}(`) ? LINES : Number(/Use offset=(\d+)/.exec(part)?.[1] ?? checked);
          if (checked === LINES) return { content: 'Done.' };
          return call(req, ['read', { offset: checked }]);
        }
        if (!whole) return call(req, ['read', { offset: Number([...all.matchAll(/(?:Use|go on with) offset=(\d+)/g)].at(-1)?.[1] ?? 1) }]);
        if (!all.includes(`${at(place)}: void line_${at(place)}();`)) return call(req, ['read', { offset: at(place) }]);
        const change: [string, Record<string, unknown>] = ['edit', { oldString: `void line_${at(place)}();`, newString: `int line_${at(place)}();` }];
        place++;
        return call(req, change, ...(place < PLACES ? [['read', { offset: at(place) }] as [string, Record<string, unknown>]] : []));
      };
      summaries = 0;
      try {
        const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
        const words = 'Read places.cpp, change it place by place, then check it.';
        assert.equal(await h.rt.prompt(sid, words, undefined, undefined, words).catch((e: Error) => e.message), 'end_turn');
        assert.equal(checked, LINES);
        assert.equal(readFileSync(file, 'utf8').match(/^int line_/gm)?.length, PLACES);
        assert.ok(summaries >= PLACES, `shortened with nearly every place: ${summaries} summaries`);
      } finally {
        big = undefined;
        await host.end(id, 'places');
      }
    });

    it('several files read at once, which the window has no room for together: each comes in part, and all to their end', async () => {
      const files = ['a', 'b', 'c'].map((x) => join(work, `${x}.cpp`));
      const LINES = 400;
      files.forEach((f, n) => writeFileSync(f, Array.from({ length: LINES }, (_, i) => `void f${n}_line_${i + 1}(); // ${'x'.repeat(30)}`).join('\n')));
      const h = await host.run(id, 'several', { cwd: work, purpose: 'session', label: 'several' });
      const read = files.map(() => 0);
      let calls = 0;
      big = (req) => {
        const all = JSON.stringify(req.messages);
        for (const [, n, line] of all.matchAll(/f(\d)_line_(\d+)\(/g)) if (Number(line) === read[Number(n)]! + 1) read[Number(n)]!++;
        const left = files.map((filePath, n) => ({ filePath, offset: read[n]! + 1 })).filter((x) => x.offset <= LINES);
        if (!left.length || calls > 60) return { content: 'Read.' };
        const tool_calls = left.map((args, index) => ({ index, id: `s${++calls}`, type: 'function', function: { name: 'read', arguments: JSON.stringify(args) } }));
        return { raw: [{ choices: [{ index: 0, delta: { tool_calls } }] }, { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }].map((x) => `data: ${JSON.stringify(x)}\n\n`).join('') };
      };
      try {
        const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
        assert.equal(await h.rt.prompt(sid, 'Read them.', undefined, undefined, 'Read them.').catch((e: Error) => e.message), 'end_turn');
        assert.deepEqual(read, files.map(() => LINES));
      } finally {
        big = undefined;
        await host.end(id, 'several');
      }
    });
  });
}
