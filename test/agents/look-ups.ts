/**
 * A review whose model searches on and on, against the real agents: neither ends that by itself (seen in a big project:
 * over an hour of searching, 124 searches in 45 seconds with a model that answers at once). The gateway counts what a
 * conversation looks up (src/agents/look-ups.ts) – it has to know whose request it is, with several conversations at the
 * same time and after the agent shortened one, be it after every single step.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { KurultayTool } from '../../src/agents/gateway.js';
import { AgentHost, type RunHandle } from '../../src/agents/host.js';
import { AGENTS, type AgentId } from '../../src/agents/specs.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { EventBus } from '../../src/util/events.js';
import { caps, config, routerFor } from '../helpers.js';

const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(fileURLToPath(new URL('../../..', import.meta.url)), 'vendor', 'agents');
const wordsOf = (m: { content: unknown }): string => (typeof m.content === 'string' ? m.content : ((m.content ?? []) as Array<{ text?: string }>).map((p) => p.text ?? '').join(''));

export function agentLookUps(agent: AgentId): void {
  const installed = (() => { try { return existsSync(join(agentsDir, agent, AGENTS[agent].bin())); } catch { return false; } })();

  describe(`${AGENTS[agent].title}: a reviewer that searches on and on`, { skip: installed ? false : `${AGENTS[agent].title} is not installed – run: node scripts/fetch-agents.mjs ${agent}`, timeout: 110_000 }, () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-look-ups-')));
    const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    const work = join(base, 'project');
    let mock: MockServerHandle;
    let host: AgentHost;
    const routers: Array<ReturnType<typeof routerFor>> = [];
    /** the requests of the work: which conversation (its word), the tools it had, the calls it shows, its last message */
    let seen: Array<{ who: string; tools: string[]; calls: number; last: string; search?: true }> = [];
    let summaries = 0;
    let n = 0;
    const found: string[] = [];
    const bus = new EventBus();
    const sids: string[] = [];
    const tool: KurultayTool = { name: 'review_comment', description: 'Record a finding', inputSchema: { type: 'object', properties: { comment: { type: 'string' } } }, call: (a) => { found.push(String(a.comment)); return { ok: true, text: 'Taken' }; } };

    before(async () => {
      for (const d of ['kurultay-home', 'user-home', 'project']) mkdirSync(join(base, d));
      process.env.KURULTAY_HOME = join(base, 'kurultay-home');
      process.env.KURULTAY_AGENTS_DIR = agentsDir;
      delete process.env.KURULTAY_TEST_AGENT;
      process.env.HOME = process.env.USERPROFILE = join(base, 'user-home');
      for (let i = 0; i < 60; i++) writeFileSync(join(work, `part${i}.txt`), `${Array.from({ length: 12 }, (_, k) => `needle ${i} ${k} ${'x'.repeat(60)}`).join('\n')}\n`);
      execFileSync('git', ['init', '-q'], { cwd: work });
      // a model that knows nothing but to search: only a request without tools has it answer
      const handler = (req: MockRequest): MockReply => {
        const all = req.messages.map(wordsOf).join('\n');
        // (OpenCode asks for the summary with the conversation and its tools as they are, Qwen Code says who writes it)
        const opencode = /^(?:You MUST summarize the conversation above|Update the existing checkpoint)/.test(wordsOf(req.messages.at(-1)!));
        if (opencode || /^You are the component that summarizes a conversation/.test(wordsOf(req.messages[0]!))) {
          summaries++;
          const of = /CONVERSATION-(\w+)/.exec(all)?.[1];
          const text = `Go on with CONVERSATION-${of}.${of === 'DEEP' ? ' Nothing was found so far.'.repeat(350) : ''}`;
          return { content: opencode ? `## Objective\n- ${text}` : `<state_snapshot><overall_goal>${text}</overall_goal></state_snapshot>` };
        }
        const who = /CONVERSATION-(\w+)/.exec(all)?.[1];
        if (!who) return { content: 'Title' };
        const tools = ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
        seen.push({ who, tools, calls: req.messages.flatMap((m) => m.tool_calls ?? []).length, last: wordsOf(req.messages.at(-1)!) });
        const grep = tools.find((t) => /grep/.test(t));
        const own = tools.find((t) => /review_comment/.test(t));
        if (own && /\[Kurultay\] You have looked things up/.test(all) && !found.includes(who)) return { toolCall: { name: own, args: { comment: who } } };
        if (grep && seen.length < 80) seen.at(-1)!.search = true;
        // (one that thinks at length: two of its answers take the conversation over the window. OpenCode goes by the tokens the model says it used, and asks for the summary with every word of the answers: they must fit there beside the project's rules)
        return grep && seen.length < 80 ? { toolCall: { name: grep, args: { pattern: who === 'LONG' ? 'needle' : `nowhere${n++}` } }, ...(who === 'DEEP' ? { content: 'Let me think about it. '.repeat(agent === 'opencode' ? 600 : 1400), completionTokens: 9000 } : {}) } : { content: `The answer of ${who}.` };
      };
      mock = await startMockServer([{ id: 'm1', quality: 'good', tools: true, ctx: 131_072, handler }, { id: 'm24', quality: 'good', tools: true, ctx: 24_576, handler }]);
      host = new AgentHost({ router: () => routers.at(-1)!, bus, clientVersion: 'test' });
    });
    after(async () => {
      await host?.close();
      await mock?.close();
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    });

    /** `model` is the only one there is: a larger one would take the requests that are too long for it */
    const start = async (model: 'm1' | 'm24'): Promise<RunHandle> => {
      routers.push(routerFor(config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'K' }] }), [model === 'm1' ? caps('m1', 'mock', { contextWindow: 131_072 }) : caps('m24', 'mock', { contextWindow: 24_576, maxOutputTokens: 2048 })]));
      const h = await host.run(agent, `review-${model}`, { cwd: work, purpose: 'review', label: 'review', permissions: 'read-only', tools: [tool] });
      host.pin(h, `${model}@mock`);
      host.active(h, true);
      return h;
    };
    /** a conversation that may look up so much; what it says to a message */
    const open = async (h: RunHandle, looks: number) => {
      if (looks) host.toolsAgain(h);
      const sid = (await h.rt.newSession(work, looks ? h.mcp : [])).sessionId;
      host.limitLooks(h, sid, looks);
      sids.push(sid);
      if (looks) await host.toolsReady(h);
      return async (words: string) => {
        let said = '';
        const hear = (s: string, e: { type: string; text?: string }) => { if (s === sid && e.type === 'text') said += e.text; };
        h.rt.on('event', hear);
        const end = await h.rt.prompt(sid, words).catch((e: Error) => e.message);
        h.rt.off('event', hear);
        return end === 'end_turn' ? said.trim() : `${end}`;
      };
    };
    const of = (who: string) => seen.filter((r) => r.who === who);
    const searches = (who: string) => of(who).filter((r) => r.search).length;

    it('each of several at once ends with an answer: after as many searches as it has, or without one; what it found is handed over before; the next message has as many again', async () => {
      const h = await start('m1');
      const [a, b, none] = [await open(h, 4), await open(h, 2), await open(h, 0)];
      assert.deepEqual(await Promise.all([a('CONVERSATION-A Review it.'), b('CONVERSATION-B Review it.'), none('CONVERSATION-NONE Answer from this.')]), ['The answer of A.', 'The answer of B.', 'The answer of NONE.']);
      // (one more after it was told; then it has no tools)
      assert.deepEqual([searches('A'), searches('B')], [4 + 1, 2 + 1]);
      assert.deepEqual(of('NONE').map((r) => r.tools), [[]]);
      assert.deepEqual(found.toSorted(), ['A', 'B']);
      // the requests say whose they are (a review says since when each waits for the model)
      const talks = bus.history.filter((e) => e.type === 'llm.request' && e.data?.asked !== 'fast').map((e) => e.data?.talk);
      assert.deepEqual(sids.slice(0, 2).map((sid) => talks.filter((t) => t === sid).length), [of('A').length, of('B').length]);
      assert.match(of('B').at(-1)!.last, /\[Kurultay\] You have looked things up 3 times for this message/);
      seen = [];
      assert.equal(await b('CONVERSATION-B Now the note.'), 'The answer of B.');
      assert.equal(searches('B'), 2 + 1);
    });

    it('a conversation that is shortened while it searches does not begin to count anew', async () => {
      const h = await start('m24');
      const say = await open(h, 12);
      seen = [];
      assert.equal(await say('CONVERSATION-LONG Review it.'), 'The answer of LONG.');
      assert.ok(summaries > 0, 'it was shortened');
      assert.equal(searches('LONG'), 12 + 1, `${summaries} summaries`);
    });

    it('… nor does one that is shortened after every search or two, with a long summary each time: its requests never show how often it searched', async () => {
      const h = await start('m24');
      const say = await open(h, 8);
      seen = [];
      summaries = 0;
      assert.equal((await say('CONVERSATION-DEEP Review it.')).slice(-19), 'The answer of DEEP.');
      const most = Math.max(...of('DEEP').filter((r) => r.search).map((r) => r.calls));
      assert.ok(summaries >= 3 && most <= 4, `${summaries} summaries, ${most} calls in a request`);
      assert.equal(searches('DEEP'), 8 + 1);
    });
  });
}
