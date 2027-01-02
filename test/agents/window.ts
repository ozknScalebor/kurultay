/**
 * The window an agent works by, against the real agent program: it is told the window of the model that answers – not
 * the smallest of all models, which had it shorten a long conversation again and again for nothing – and it goes on
 * when a smaller model has to step in, in the middle of a turn and between two messages. The stand-in servers refuse
 * what does not fit into their window, prompt and answer together, as real ones do.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentHost } from '../../src/agents/host.js';
import { AGENTS, type AgentId } from '../../src/agents/specs.js';
import type { Router } from '../../src/llm/router.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { EventBus } from '../../src/util/events.js';
import { caps, config, routerFor } from '../helpers.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const BIG = 131_072;
const SMALL = 65_536;
const FILES = 26;
const BEST = { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } };

/** a request as a server saw it: its model, its size in tokens, whether it is a summary of the conversation, refused */
interface Seen { model: string; tokens: number; summary: boolean; refused: boolean }

export function agentWindow(id: AgentId): void {
  const spec = AGENTS[id];
  const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents');
  let installed = false;
  try { installed = existsSync(join(agentsDir, id, spec.bin())); } catch { installed = false; }
  const skip = installed ? false : `${spec.title} is not installed – run: node scripts/fetch-agents.mjs ${id}`;

  describe(`${spec.title}: the window of the model that answers`, { skip, timeout: 300_000 }, () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), `k-window-${id}-`)));
    const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    const work = join(base, 'project');
    let mock: MockServerHandle;
    let host: AgentHost;
    let router: Router;
    let seen: Seen[] = [];
    /** the files the model still asks for */
    let left = 0;
    /** the larger model stops when so many files are left */
    let stopsAt = -1;
    const pause = (on: boolean): void => { router.get('big@mock')!.health.circuitOpenUntil = on ? Date.now() + 600_000 : 0; };

    const SUMMARY = `<analysis>so far</analysis>\n<state_snapshot>${['primary_request_and_intent', 'key_technical_concepts', 'files_and_code_sections', 'errors_and_fixes', 'problem_solving', 'all_user_messages', 'pending_tasks', 'current_work', 'next_step'].map((t) => `<${t}>Read the files one after another.</${t}>`).join('\n')}</state_snapshot>`;
    const answer = (window: number) => (req: MockRequest): MockReply => {
      const names = ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
      // (OpenCode asks for the summary with the tools of the work, Qwen Code without)
      const sumUp = /Return only the structured summary in the requested format\./.test(JSON.stringify(req.messages.at(-1)?.content));
      const main = names.length > 3 && !sumUp;
      const tokens = Math.ceil((JSON.stringify(req.messages).length + JSON.stringify(req.tools ?? []).length) / 4);
      const refused = tokens + (typeof req.body.max_tokens === 'number' ? req.body.max_tokens : 0) > window;
      seen.push({ model: req.model, tokens, summary: !main && tokens > 2000, refused });
      if (refused) return { status: 400, error: `This model's maximum context length is ${window} tokens. However, your request has ${tokens} input tokens.` };
      if (!main) return { content: sumUp ? '## Objective\n- Read the files one after another.' : tokens > 2000 ? SUMMARY : 'Title' };
      if (!left) return { content: 'ALL READ', completionTokens: 5 };
      left--;
      const file = join(work, `part${left}.txt`);
      if (left === stopsAt) pause(true);
      return { toolCall: names.includes('read_file') ? { name: 'read_file', args: { file_path: file } } : { name: 'read', args: { path: file } } };
    };

    before(async () => {
      for (const d of ['kurultay-home', 'user-home', 'project']) mkdirSync(join(base, d));
      process.env.KURULTAY_HOME = join(base, 'kurultay-home');
      process.env.KURULTAY_AGENTS_DIR = agentsDir;
      delete process.env.KURULTAY_TEST_AGENT;
      process.env.HOME = process.env.USERPROFILE = join(base, 'user-home');
      for (let i = 0; i < FILES; i++) writeFileSync(join(work, `part${i}.txt`), Array.from({ length: 200 }, (_, k) => `part ${i} line ${k}: lorem ipsum dolor sit amet consectetur adipiscing elit`).join('\n'));
      mock = await startMockServer([
        { id: 'big', quality: 'good', tools: true, ctx: BIG * 4, handler: answer(BIG) },
        { id: 'small', quality: 'good', tools: true, ctx: BIG * 4, handler: answer(SMALL) },
      ]);
      router = routerFor(config({ endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'K' }] }), [caps('big', 'mock', { contextWindow: BIG, maxOutputTokens: 16_384, ...BEST }), caps('small', 'mock', { contextWindow: SMALL, maxOutputTokens: 16_384 })]);
      router.speedBand = 0;
      router.get('big@mock')!.override.primary = true;
      host = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test', permissions: () => 'auto' });
    });
    after(async () => {
      await host?.close();
      await mock?.close();
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    });

    const open = async (scope: string, pinned?: string) => {
      const h = await host.run(id, scope, { cwd: work, purpose: 'session', label: scope });
      host.pin(h, pinned);
      const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
      let said = '';
      h.rt.on('event', (s, e) => { if (s === sid && e.type === 'text') said += e.text; });
      /** one message whose turn reads so many files */
      const turn = async (files: number, stop = -1) => {
        seen = [];
        said = '';
        left = files;
        stopsAt = stop;
        assert.equal(await h.rt.prompt(sid, 'Read the files'), 'end_turn', tell());
        assert.equal(left, 0, `every file was read: ${tell()}`);
        assert.match(said, /ALL READ/, tell());
        assert.ok(!seen.some((s) => s.refused), `no server had to refuse a request: ${tell()}`);
      };
      return { turn, end: () => host.end(id, scope) };
    };
    const tell = (): string => seen.map((s) => `${s.model} ${Math.round(s.tokens / 1000)}K${s.summary ? ' summary' : ''}${s.refused ? ' refused' : ''}`).join(', ');
    const longest = (): number => Math.max(...seen.map((s) => s.tokens));

    for (const pinned of [undefined, 'big@mock']) {
      it(`${pinned ? 'a chosen model' : 'Auto'}: a conversation longer than the smallest model's window is not shortened`, async () => {
        pause(false);
        const s = await open(`long-${pinned ?? 'auto'}`, pinned);
        await s.turn(20);
        assert.ok(longest() > SMALL + 5000, tell());
        assert.deepEqual(seen.filter((x) => x.summary || x.model !== 'big'), [], tell());
        await s.end();
      });
    }

    it('an agent started while only the smaller model answered works by the larger window once that one is back', async () => {
      pause(true);
      const s = await open('started-small');
      pause(false);
      await s.turn(20);
      assert.ok(longest() > SMALL + 5000, tell());
      assert.deepEqual(seen.filter((x) => x.summary || x.model !== 'big'), [], tell());
      await s.end();
    });

    it('the model stops in the middle of a turn and a smaller one steps in: the agent shortens the conversation and the turn goes on to its end', async () => {
      pause(false);
      const s = await open('falls');
      await s.turn(FILES, 6);
      const at = seen.findIndex((x) => x.model === 'small');
      assert.ok(at > 0 && seen[at - 1].tokens > SMALL, `it was too long for the smaller one: ${tell()}`);
      assert.ok(seen.slice(at).every((x) => x.model === 'small'), tell());
      assert.ok(seen.some((x) => x.summary), tell());
      await s.end();
    });

    it('between two messages the model changes: the agent shortens the conversation first, and has the whole window again when the larger one is back', async () => {
      pause(false);
      const s = await open('between');
      await s.turn(20);
      assert.ok(longest() > SMALL, tell());
      pause(true);
      await s.turn(1);
      assert.ok(seen.some((x) => x.summary), tell());
      assert.ok(seen.every((x) => x.model === 'small'), tell());
      pause(false);
      // (more than the smaller window, less than the three quarters of the larger one at which Qwen Code shortens)
      await s.turn(16);
      assert.ok(longest() > SMALL + 5000, tell());
      assert.deepEqual(seen.filter((x) => x.summary || x.model !== 'big'), [], tell());
      await s.end();
    });
  });
}
