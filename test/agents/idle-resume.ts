/**
 * A session's agent ended after it waited too long for a message (Settings: 15 min; here a moment) – run against the
 * real agent program through the app, as the person uses it: the next message starts the agent again and it resumes
 * its own conversation (ACP session/load), all of it – not a new conversation told a summary of the old one.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DesktopService } from '../../src/desktop/service.js';
import { AGENTS, type AgentId } from '../../src/agents/specs.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { SCRIPTED_MODELS } from '../agent-script.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));

type Line = { kind: string; what: string };
type View = {
  running: boolean;
  agent?: { id: string; sessionId?: string };
  turns: Array<{ text: string; result?: { status: string; error?: string }; log: { stages: Array<{ lines: Line[] }> } }>;
};

async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

export function agentIdleResume(id: AgentId): void {
  const spec = AGENTS[id];
  const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents');
  let installed = false;
  try { installed = existsSync(join(agentsDir, id, spec.bin())); } catch { installed = false; }
  const skip = installed ? false : `${spec.title} is not installed – run: node scripts/fetch-agents.mjs ${id}`;

  describe(`${spec.title}: a session's agent ended while it waited goes on with its conversation`, { skip, timeout: 600_000 }, () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), `k-idle-${id}-`)));
    const work = join(base, 'project');
    const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    let mock: MockServerHandle;
    let svc: DesktopService;
    let sid = '';
    const IDLE_MS = 1500;
    const view = async () => (await svc.call('sessions.get', { id: sid })) as View;
    const lines = (v: View, i: number) => v.turns[i].log.stages.flatMap((s) => s.lines);
    const alive = () => (svc as unknown as { host?: { alive(a: AgentId, scope: string): boolean } }).host?.alive(id, `session:${sid}`) === true;
    const ended = async () => until(async () => {
      const v = await view();
      return !v.running ? v : undefined;
    }, 240_000, 'the end of the turn');
    /** the user messages of the model's requests that carry the agent's tools (its turns – not its titles) */
    const asked = () => mock.log.filter((r) => Array.isArray(r.body.tools) && (r.body.tools as unknown[]).length)
      .map((r) => (r.body.messages as Array<{ role: string; content: unknown }>).filter((m) => m.role === 'user').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))));

    before(async () => {
      mkdirSync(work, { recursive: true });
      writeFileSync(join(work, 'README.md'), '# idle\n');
      execFileSync('git', ['init', '-q'], { cwd: work });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '-A'], { cwd: work });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: work });
      const home = join(base, 'kurultay-home');
      mkdirSync(home, { recursive: true });
      mkdirSync(join(base, 'user-home'), { recursive: true });
      process.env.KURULTAY_HOME = home;
      process.env.KURULTAY_AGENTS_DIR = agentsDir;
      delete process.env.KURULTAY_TEST_AGENT;
      process.env.HOME = join(base, 'user-home');
      process.env.USERPROFILE = join(base, 'user-home');
      mock = await startMockServer(SCRIPTED_MODELS);
      writeFileSync(join(home, 'config.json'), JSON.stringify({
        endpoints: [{ name: 'mock', baseUrl: mock.url, apiKey: 'REAL-MOCK-KEY', models: [{ id: 'm-strong', contextWindow: 200_000 }, { id: 'm-quick', contextWindow: 200_000 }] }],
        skills: { includeUser: false },
        agents: { session: id },
      }, null, 2));
      svc = new DesktopService({ heartbeatMs: 50, quietMs: 30, agentIdleMs: IDLE_MS });
    });
    after(async () => {
      await svc?.dispose().catch(() => undefined);
      await mock?.close();
      for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    });

    it('the first message: the agent answers and stays while the person reads (a moment less than its wait)', async () => {
      sid = ((await svc.call('sessions.start', { project: work, text: 'ping' })) as { id: string }).id;
      const v = await ended();
      assert.match(v.turns[0].result?.status ?? '', /^(answered|done)$/, v.turns[0].result?.error);
      assert.equal(v.agent?.id, id);
      assert.ok(v.agent?.sessionId, 'the agent\'s conversation is known');
      assert.ok(alive(), 'the agent is there for the next message');
    });

    it('waited too long: the agent ends; the next message starts it again on the same conversation, which remembers the first message', async () => {
      const before = (await view()).agent!.sessionId;
      await until(() => !alive(), IDLE_MS + 30_000, 'the agent ended');
      const n = asked().length;
      await svc.call('sessions.send', { id: sid, text: 'RECALL what I said first' });
      const v = await ended();
      assert.match(v.turns[1].result?.status ?? '', /^(answered|done)$/, v.turns[1].result?.error);
      const l = lines(v, 1);
      assert.ok(l.some((x) => x.what === `starting ${spec.title}`), 'started again');
      assert.ok(!l.some((x) => /could not resume/.test(x.what)), `resumed: ${l.filter((x) => x.kind === 'warn').map((x) => x.what).join(' | ')}`);
      assert.equal(v.agent!.sessionId, before, 'the same conversation');
      // the agent's own history: the first message is its own message – not a summary inside the new one
      const turnReq = asked().slice(n).find((u) => u.some((m) => /RECALL/.test(m)))!;
      assert.ok(turnReq, 'the model got the message');
      assert.ok(turnReq.some((m) => /\bping\b/.test(m) && !/RECALL/.test(m)), `the first message is in the conversation: ${JSON.stringify(turnReq).slice(0, 400)}`);
      assert.ok(!turnReq.some((m) => /RECALL/.test(m) && /\bping\b/.test(m)), 'no summary of the earlier turns with the message');
      assert.match(JSON.stringify(v.turns[1]), /I REMEMBER ping/, 'its answer');
      assert.ok(alive(), 'it is there again for the next message');
    });

    it('and once more after another wait: the third message still has the whole conversation', async () => {
      await until(() => !alive(), IDLE_MS + 30_000, 'the agent ended');
      await svc.call('sessions.send', { id: sid, text: 'RECALL again' });
      const v = await ended();
      assert.match(v.turns[2].result?.status ?? '', /^(answered|done)$/, v.turns[2].result?.error);
      assert.ok(lines(v, 2).some((x) => x.what === `starting ${spec.title}`));
      assert.match(JSON.stringify(v.turns[2]), /I REMEMBER ping/);
      const turnReq = asked().reverse().find((u) => u.some((m) => /RECALL again/.test(m)))!;
      assert.ok(turnReq.some((m) => /RECALL what I said first/.test(m)), 'the second message is in it too');
    });
  });
}
