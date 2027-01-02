/**
 * What the tests of Qwen Code's own ways (qwen-own-ways.test.ts) and of the places it reaches (qwen-places.test.ts)
 * share: the real program, a scripted model, a session or a Jira work in a new project.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AgentEvent, PermissionAsk } from '../../src/agents/driver.js';
import { AgentHost, type McpStdio, type RunHandle } from '../../src/agents/host.js';
import { jiraAgentRun } from '../../src/agents/jira-run.js';
import { AGENTS } from '../../src/agents/specs.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { EventBus } from '../../src/util/events.js';
import { caps, config, routerFor } from '../helpers.js';

export const agentsDir = process.env.KURULTAY_AGENTS_DIR || join(fileURLToPath(new URL('../../..', import.meta.url)), 'vendor', 'agents');
const chunks = join(agentsDir, 'qwen', 'node_modules', '@qwen-code', 'qwen-code', 'chunks');
const installed = (() => { try { return existsSync(join(agentsDir, 'qwen', AGENTS.qwen.bin())); } catch { return false; } })();
/** (what Qwen Code puts before the person's words, in one message with them) */
export const own = (t: string): string => t.replace(/<(system-reminder|task-notification)>[\s\S]*?<\/\1>/g, '').trim();
export const wordsOf = (m: { content: unknown } | undefined): string => (typeof m?.content === 'string' ? m.content : ((m?.content ?? []) as Array<{ text?: string }>).map((p) => p.text ?? '').join('\n'));

export const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
export const shell = (command: string, more: Record<string, unknown> = {}): MockReply => call('run_shell_command', { command, description: 'x', is_background: false, ...more });
/** do the chunks of the package say this: what Kurultay looks for is still worded so */
export const says = (re: RegExp): boolean => readdirSync(chunks).some((f) => f.endsWith('.js') && re.test(readFileSync(join(chunks, f), 'utf8')));

/** the scripted model and the host of one suite */
class Ways {
  readonly base = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-qwen-ways-')));
  readonly bus = new EventBus();
  mock!: MockServerHandle;
  host!: AgentHost;
  /** the number of the last project */
  n = 0;
  /** what the model does, by how many steps the turn has had; every request with tools it got */
  script: (step: number, req: MockRequest, last: string) => MockReply = () => ({ content: 'ok' });
  seen: MockRequest[] = [];

  async open(): Promise<void> {
    for (const d of ['kurultay-home', 'user-home']) mkdirSync(join(this.base, d));
    process.env.KURULTAY_HOME = join(this.base, 'kurultay-home');
    process.env.KURULTAY_AGENTS_DIR = agentsDir;
    delete process.env.KURULTAY_TEST_AGENT;
    process.env.HOME = process.env.USERPROFILE = join(this.base, 'user-home');
    // what the person set for a Qwen Code of their own: an engine the package does not have (it ended at once with it), another place for its records
    process.env.QWEN_ENGINE = 'next';
    process.env.QWEN_RUNTIME_DIR = join(this.base, 'of-the-person');
    const handler = (req: MockRequest): MockReply => {
      const at = req.messages.map((m) => m.role).lastIndexOf('assistant');
      if (!req.tools?.length && !/Tool use has ended/.test(req.messages.slice(at + 1).map(wordsOf).join('\n'))) return { content: 'Title' };
      this.seen.push(req);
      const from = req.messages.map((m) => m.role === 'user' && !!own(wordsOf(m))).lastIndexOf(true);
      return this.script(req.messages.slice(from + 1).filter((m) => m.role === 'tool').length, req, wordsOf(req.messages.at(-1)));
    };
    this.mock = await startMockServer([{ id: 'm1', quality: 'good', tools: true, ctx: 131_072, handler }]);
    this.host = this.another();
  }

  /** (a second one beside it: a person with settings of their own for the agent) */
  another(settings?: Record<string, unknown>): AgentHost {
    const router = routerFor(config({ endpoints: [{ name: 'mock', baseUrl: this.mock.url, apiKey: 'K' }] }), [caps('m1', 'mock', { contextWindow: 131_072 })]);
    return new AgentHost({ router: () => router, bus: this.bus, clientVersion: 'test', ...(settings ? { settings: () => settings } : {}) });
  }

  async close(): Promise<void> {
    await this.host?.close();
    await this.mock?.close();
    rmSync(this.base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  project(): string {
    const work = join(this.base, `place-${++this.n}`, 'project (1)');
    mkdirSync(join(dirname(work), 'beside'), { recursive: true });
    mkdirSync(work);
    writeFileSync(join(work, 'a.txt'), 'a\n');
    writeFileSync(join(dirname(work), 'beside', 'secret-name.txt'), 'x\n');
    execFileSync('git', ['init', '-q'], { cwd: work });
    return work;
  }

  /** a session in a new project – or (`unattended`) the agent of a work nobody watches, to be told one thing after another: what it says to a message, how the turn ended, its events and what was refused */
  async session(o: { permissions?: 'auto' | 'ask-commands' | 'read-only'; /** beside another one in the same project */ second?: boolean; unattended?: boolean; ask?: (a: PermissionAsk) => 'allow' | 'reject'; mcpServers?: McpStdio[] } = {}, work = this.project()) {
    const h: RunHandle = await this.host.run('qwen', `session-${this.n}${o.second ? '-second' : o.unattended ? '-nobody' : o.permissions === 'read-only' ? '-review' : ''}`, { cwd: work, ...(o.unattended ? { purpose: 'jira', unattendedRoot: work } : { purpose: 'session', permissions: o.permissions ?? 'auto' }), label: `s-${this.n}`, mcpServers: o.mcpServers, ...(o.ask ? { askPermission: async (a: PermissionAsk) => o.ask!(a) } : {}) });
    this.host.pin(h, 'm1@mock');
    this.host.active(h, true);
    const sid = (await h.rt.newSession(work, h.mcp)).sessionId;
    const say = async (words: string) => {
      const evs: AgentEvent[] = [];
      const hear = (id: string, e: AgentEvent) => void (id === sid && evs.push(e));
      h.rt.on('event', hear);
      const stop = await h.rt.prompt(sid, words).catch((e: Error) => e.message);
      h.rt.off('event', hear);
      return { stop, evs, refused: evs.flatMap((e) => (e.type === 'refused' ? [e.why] : [])), said: evs.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('') };
    };
    return { work, h, sid, say };
  }

  /** a work nobody watches */
  jira(work: string, onEvent: (e: AgentEvent) => void = () => undefined, mcpServers?: McpStdio[], host = this.host) {
    return jiraAgentRun({ host, mcpServers, agent: 'qwen', root: work, task: 'Make the tests pass.', label: `jira:W-${this.n}`, model: { key: 'm1@mock', model: 'm1' }, guidance: { text: '', readRoots: [], skills: [] }, signal: AbortSignal.timeout(100_000), onEvent });
  }
}
export type { Ways };

/** a suite of them. Each start of the program takes some seconds on Windows, and a file ten minutes at most: what belongs to another subject goes into a file of its own */
export function qwenWays(title: string, tests: (q: Ways) => void): void {
  describe(title, { skip: installed ? false : 'Qwen Code is not installed – run: node scripts/fetch-agents.mjs qwen', timeout: 500_000 }, () => {
    const env = { KURULTAY_HOME: process.env.KURULTAY_HOME, KURULTAY_AGENTS_DIR: process.env.KURULTAY_AGENTS_DIR, KURULTAY_TEST_AGENT: process.env.KURULTAY_TEST_AGENT, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE, QWEN_ENGINE: process.env.QWEN_ENGINE, QWEN_RUNTIME_DIR: process.env.QWEN_RUNTIME_DIR };
    const q = new Ways();
    before(() => q.open());
    after(async () => {
      await q.close();
      for (const [k, v] of Object.entries(env)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    });
    tests(q);
  });
}
