/**
 * An agent in the window of a small PC: llama.cpp with 16,384 tokens, against the real agent program through the app, as
 * a person uses it. All the other tests gave the agents a window they never fill; in this one an agent's first request
 * alone may take most of it. The model's server (src/mock/server.ts, `llamacpp`) counts all of a request, refuses what
 * does not fit and ends an answer where the request says, as the real one does; the model behind it only knows what
 * stands in the request it is sent.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AGENTS, type AgentId } from '../../src/agents/specs.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import { DesktopService } from '../../src/desktop/service.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { secondLook, until, type Session } from '../desktop-agent.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const FILES = 5;
/** the lines of each file: so long that some work fills the window before the agent shortens the conversation by itself, and some after */
const LINES = [100, 130];
const TASK = `Read part0.txt to part${FILES - 1}.txt one after another, then write MARKER-7788 into result.txt. Change nothing else.`;
const STATS = 'def mean(values):\n    return sum(values) / len(values)\n\n\ndef largest(values):\n    return sorted(values)[-1]\n';

export function agentSmallWindow(id: AgentId): void {
  const spec = AGENTS[id];
  const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(ROOT, 'vendor', 'agents');
  let installed = false;
  try { installed = existsSync(join(agentsDir, id, spec.bin())); } catch { installed = false; }
  const skip = installed ? false : `${spec.title} is not installed – run: node scripts/fetch-agents.mjs ${id}`;

  describe(`${spec.title}: a window of 16K tokens`, { skip, timeout: 600_000 }, () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), `k-small-${id}-`)));
    const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
    const home = join(base, 'kurultay-home');
    const work = join(base, 'project');
    let mock: MockServerHandle;
    let gl: FakeHost;
    let svc: DesktopService;
    /** the requests of the work that reached the model (those that carry the agent's tools), and the summaries it wrote */
    let seen: MockRequest[] = [];
    let summaries = 0;
    /** the parts it has read */
    let read = 0;

    const answer = (req: MockRequest): MockReply => {
      const names = ((req.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
      const all = JSON.stringify(req.messages);
      // the conversation became too long: a summary as a small model writes it – the task is not in it, nor any of the
      // headings it was told to use. (OpenCode asks with the tools of the work, Qwen Code without)
      const summary = /Return only the structured summary in the requested format\.|did not fill in the required summary template\./.exec(JSON.stringify(req.messages.at(-1)?.content))?.[0];
      if (summary || (!names.length && all.length >= 8000)) {
        if (!summary?.startsWith('did not')) summaries++;
        return { content: `SUMMARY\n1. Some files were to be read.\n2. Read so far: ${read} files` };
      }
      if (!names.length) return { content: 'Title' };
      seen.push(req);
      const open = (path: string): MockReply => ({ content: 'I read the file first.', toolCall: names.includes('read_file') ? { name: 'read_file', args: { file_path: path } } : { name: 'read', args: { path } } });
      if (/You review a merge request|You check the findings/.test(all)) {
        const user = req.messages.map((m) => m.role).lastIndexOf('user');
        const asked = String(req.messages[user]?.content ?? '');
        const look = secondLook(asked.slice(Math.max(0, asked.indexOf('You check the findings'))));
        if (look) return look;
        const comment = names.find((n) => /review_comment$/.test(n));
        const got = req.messages.slice(user + 1).filter((m) => m.role === 'tool');
        if (!got.length) return open(join(home, 'reviews', 'trees', 'team_app-1', 'stats.py'));
        if (got.length === 1 && comment && /def mean/.test(String(got[0].content))) return { toolCall: { name: comment, args: { path: 'stats.py', line: 2, severity: 'major', comment: 'An empty list divides by zero.' } } };
        return { content: 'The mean is right for a list that is not empty.' };
      }
      if (!all.includes('MARKER-7788')) return { content: 'I do not see a task. What should I do?' };
      if (read < FILES) return open(join(work, `part${read++}.txt`));
      if (!existsSync(join(work, 'result.txt'))) return { toolCall: names.includes('write_file') ? { name: 'write_file', args: { file_path: join(work, 'result.txt'), content: 'MARKER-7788\n' } } : { name: 'write', args: { path: join(work, 'result.txt'), content: 'MARKER-7788\n' } } };
      return { content: 'All of them are read, and result.txt has the word.' };
    };

    /** the models of the settings, each with the window Kurultay knows of it */
    const models = (windows: Record<string, number>): void => writeFileSync(join(home, 'config.json'), JSON.stringify({
      endpoints: [{ name: 'llama', baseUrl: mock.url, apiKey: 'K', models: Object.entries(windows).map(([m, contextWindow]) => ({ id: m, contextWindow })) }],
      gitlab: { url: gl.url, token: gl.token },
      jira: { url: '', token: '' },
      skills: { includeUser: false },
      agents: { session: id, review: id, permissions: 'auto' },
    }));

    before(async () => {
      for (const d of ['kurultay-home', 'user-home', 'project']) mkdirSync(join(base, d));
      process.env.KURULTAY_HOME = home;
      process.env.KURULTAY_AGENTS_DIR = agentsDir;
      delete process.env.KURULTAY_TEST_AGENT;
      process.env.HOME = process.env.USERPROFILE = join(base, 'user-home');
      files(LINES[0]);
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: work, stdio: 'ignore' });
      git('init', '-q');
      git('add', '-A');
      git('commit', '-qm', 'init');
      gl = await fakeHost('gitlab', { files: { 'stats.py': STATS, 'README.md': '# app\n' }, me: 'ozkan' });
      gl.commit('fix/mean', { 'stats.py': STATS.replace('sum(values) / len(values)', 'sum(values[0:]) / len(values)') }, 'Mean of all values');
      gl.open({ iid: 1, title: 'Mean of all values', author: 'ali', branch: 'fix/mean', reviewers: ['ozkan'] });
      mock = await startMockServer([{ id: 'small', quality: 'good', tools: true, llamacpp: true, thinks: true, ctx: 16_384, handler: answer }, { id: 'tiny', quality: 'good', tools: true, llamacpp: true, thinks: true, ctx: 8192, handler: answer }]);
      models({ small: 16_384 });
      svc = new DesktopService({ heartbeatMs: 50, quietMs: 30, reviewListTtlMs: 0 });
    });
    after(async () => {
      await svc?.dispose().catch(() => undefined);
      await mock?.close();
      await gl?.close();
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    });

    const files = (lines: number): void => { for (let i = 0; i < FILES; i++) writeFileSync(join(work, `part${i}.txt`), Array.from({ length: lines }, (_, k) => `part ${i} line ${k}: lorem ipsum dolor sit amet consectetur`).join('\n')); };
    const session = async (): Promise<Session['turns'][number]> => {
      seen = [];
      read = summaries = 0;
      rmSync(join(work, 'result.txt'), { force: true });
      const { id: sid } = (await svc.call('sessions.start', { project: work, text: TASK })) as { id: string };
      const s = await until(async () => {
        const v = (await svc.call('sessions.get', { id: sid })) as Session;
        return v.running ? undefined : v;
      }, 240_000, 'the end of the turn');
      return s.turns[0];
    };

    // (OpenCode's always did: its first request takes 8,000 tokens, Qwen Code's took 23,000)
    if (id === 'qwen') it('a review of a small merge request comes to its findings', async () => {
      await svc.call('reviews.list', { refresh: true });
      await svc.call('reviews.start', { id: gl.id(1) });
      const r = await until(async () => {
        const d = (await svc.call('reviews.get', { id: gl.id(1), refresh: true })) as { running: boolean; review?: ReviewState };
        return d.running ? undefined : d.review;
      }, 240_000, 'the end of the review');
      assert.deepEqual([r.status, r.error, r.gaps ?? []], ['draft', undefined, []]);
      assert.deepEqual(r.findings.map((f) => `${f.path}:${f.line} ${f.severity}`), ['stats.py:2 major']);
      assert.match(r.summary ?? '', /The mean is right/);
    });

    for (const lines of LINES) it(`a session that reads a few files (${lines} lines each) does what it was asked, and knows it to the end`, async () => {
      files(lines);
      const t = await session();
      assert.equal(existsSync(join(work, 'result.txt')) && readFileSync(join(work, 'result.txt'), 'utf8'), 'MARKER-7788\n', JSON.stringify([t.answer, t.result]));
      assert.deepEqual([t.result?.status, t.result?.files.map((f) => f.path)], ['done', ['result.txt']]);
      assert.ok(summaries > 0, `the conversation filled the window: ${seen.length} requests`);
      assert.match(t.answer ?? '', /All of them are read, and result\.txt has the word\.$/);
      assert.doesNotMatch(t.answer ?? '', /SUMMARY|IMPORTANT|compressed/, 'what the agent writes for itself, or says of its conversation, is no part of its answer');
      assert.match(JSON.stringify(t), new RegExp(`${spec.title} shortens the conversation: it became too long for the model's window`), 'told among its steps');
      assert.equal(seen.filter((r) => !JSON.stringify(r.messages).includes('MARKER-7788')).length, 0, 'every request has what the person asked');
    });

    it('a window of 8K is too small for it: that is said before the start', async () => {
      models({ tiny: 8192 });
      await assert.rejects(session(), { message: new RegExp(`^tiny's context window is 8K tokens, ${spec.title} needs about \\d+K for a session: choose a model with a larger window\\.$`) as unknown as string });
    });

    // (OpenCode gets by there: its first request fits into 8K)
    if (id === 'qwen') it('… and when the server alone knows how small its window is (the settings say more), in words, too', async () => {
      models({ tiny: 32_768 });
      const t = await session();
      assert.match(t.result?.error ?? '', /^The model's context window is 8K tokens, Qwen Code needs about \d+K for this: choose a model with a larger window\.$/);
      assert.equal(t.result?.status, 'failed');
    });
  });
}
