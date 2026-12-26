/**
 * A conversation that becomes too long for the window of the model, against the real agent program: the agent writes a
 * summary of it and goes on with that. ACP passes the summary on as if it were said to the person – it stood in the
 * answer, at a 16K window in almost every turn, and more than once. Kurultay knows it by its mark and leaves it out.
 * And the summary stood for the person's message, too: Kurultay gives the model their words again.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AgentHost } from '../../src/agents/host.js';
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

    const answer = (req: MockRequest): MockReply => {
      const names = ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
      if (!names.length) {
        const summary = JSON.stringify(req.messages).includes('<conversation>');
        if (summary) summaries++;
        return { content: summary ? 'SUMMARY of what was done' : 'Title' };
      }
      seen.push(req);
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
  });
}
