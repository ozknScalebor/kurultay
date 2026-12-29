import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AcpUpdate } from '../../src/agents/acp.js';
import { AgentRuntime, isSubAgentStart, unsaid, type AgentEvent, type PermissionAsk } from '../../src/agents/driver.js';
import { subAgentHook } from '../../src/agents/gateway.js';
import type { AgentSpec, LaunchContext } from '../../src/agents/specs.js';
import { permissionCall, stepUpdate, SubAgents, type SubAgentReply } from '../../src/agents/sub-agents.js';

/** OpenCode's own interface, as far as Kurultay uses it */
class FakeInterface {
  readonly replies: Array<{ url: string; body: unknown }> = [];
  readonly auths = new Set<string | undefined>();
  streams: ServerResponse[] = [];
  opened = 0;
  pending: unknown[] = [];
  sessions: Record<string, unknown> = {};
  /** the sessions that work, and what each one's messages are */
  statuses: Record<string, unknown> = {};
  messages: Record<string, unknown[]> = {};
  /** answers to refuse (HTTP 500) before one is taken */
  failReplies = 0;
  /** answers whose connection is cut before one is taken */
  dropReplies = 0;
  private server!: Server;
  port = 0;

  async start(port = 0): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((r) => this.server.listen(port, '127.0.0.1', r));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }
  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.auths.add(req.headers.authorization);
    const url = (req.url ?? '').split('?')[0];
    if (url === '/global/event') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(': open\n\n');
      this.streams.push(res);
      this.opened++;
      return;
    }
    const json = (b: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(b)); };
    if (url === '/permission') return json(this.pending);
    if (url === '/question') return json([]);
    if (url === '/session/status') return json(this.statuses);
    if (url.endsWith('/message')) return json(this.messages[url.split('/')[2]] ?? []);
    if (url.startsWith('/session/')) return json(this.sessions[url.slice(9)] ?? {});
    let raw = '';
    for await (const c of req) raw += c;
    if (this.dropReplies > 0) { this.dropReplies--; req.socket.destroy(); return; }
    if (this.failReplies-- > 0) { res.writeHead(500).end(); return; }
    this.replies.push({ url, body: JSON.parse(raw) });
    json(true);
  }
  send(type: string, properties: unknown): void {
    this.streams.at(-1)!.write(`data: ${JSON.stringify({ directory: '/w', payload: { type, properties } })}\n\n`);
  }
  drop(): void { this.streams.splice(0).forEach((s) => s.destroy()); }
  close(): void { this.drop(); this.server.close(); }
}

const until = async (what: string, ok: () => boolean): Promise<void> => {
  const end = Date.now() + 5000;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`waited 5 s for: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('sub-agents heard beside ACP', () => {
  const open: Array<{ close(): void }> = [];
  afterEach(() => { for (const c of open.splice(0)) c.close(); });

  const start = async (answer: (call: AcpUpdate) => Promise<SubAgentReply> = async () => 'once') => {
    const api = await new FakeInterface().start();
    const asked: Array<[string, AcpUpdate]> = [];
    const updates: Array<[string, AcpUpdate]> = [];
    const sub = new SubAgents({ port: api.port, password: 'pw' }, {
      isOwn: (id) => id === 'main',
      onUpdate: (own, u) => updates.push([own, u]),
      onPermission: async (own, c) => { asked.push([own, c]); return answer(c); },
      onQuestion: async (_own, _c, qs) => {
        if (qs[0].question === 'Broken?') throw new Error('the window is gone');
        return qs[0].question === 'Which?' ? ['Green'] : undefined;
      },
    });
    open.push(sub, api);
    await sub.start();
    return { api, asked, updates, sub };
  };
  const child = (id: string, parentID: string) => ({ info: { id, parentID } });
  const bash = (id: string, sessionID: string) => ({ id, sessionID, permission: 'bash', patterns: ['npm test'], metadata: { command: 'npm test' }, tool: { callID: 'call_0' } });

  it('what a sub-agent (or one it started) asks goes to the session it works for, the answer back, with the run\'s password', async () => {
    const { api, asked } = await start(async (c) => (c.toolCallId === 'c2:call_0' ? 'reject' : 'always'));
    api.send('session.created', child('c1', 'main'));
    api.send('session.created', child('c2', 'c1'));
    api.send('permission.asked', bash('p1', 'c1'));
    await until('the first answer', () => api.replies.length === 1);
    api.send('permission.asked', bash('p2', 'c2'));
    await until('both answers', () => api.replies.length === 2);
    assert.deepEqual(asked.map(([own, c]) => [own, c.kind, c.title, c.toolCallId]), [['main', 'execute', 'npm test', 'c1:call_0'], ['main', 'execute', 'npm test', 'c2:call_0']]);
    assert.deepEqual(api.replies, [{ url: '/permission/p1/reply', body: { reply: 'always' } }, { url: '/permission/p2/reply', body: { reply: 'reject' } }]);
    assert.deepEqual([...api.auths], [`Basic ${Buffer.from('opencode:pw').toString('base64')}`]);
  });

  it('the agent\'s own requests are left to ACP; one of an unknown session, or whose asking failed, is refused – never left open', async () => {
    const { api, asked } = await start(async () => { throw new Error('the window closed'); });
    api.send('permission.asked', bash('own', 'main'));
    api.send('permission.asked', bash('strange', 'nobody'));
    await until('the stranger refused', () => api.replies.length === 1);
    api.send('session.created', child('c1', 'main'));
    api.send('permission.asked', bash('p1', 'c1'));
    await until('the failed one refused', () => api.replies.length === 2);
    assert.deepEqual(api.replies.map((r) => [r.url, r.body]), [['/permission/strange/reply', { reply: 'reject' }], ['/permission/p1/reply', { reply: 'reject' }]]);
    assert.equal(asked.length, 1);
  });

  it('the stream breaks: opened again, and what was asked meanwhile (by a sub-agent started meanwhile) is answered', async () => {
    const { api, asked } = await start();
    api.send('session.created', child('c0', 'main'));
    await new Promise((r) => setTimeout(r, 50));
    api.sessions = { c1: { id: 'c1', parentID: 'main' } };
    api.pending = [bash('p1', 'c1')];
    api.drop();
    await until('the answer after the break', () => api.replies.length === 1);
    assert.equal(api.opened, 2);
    assert.equal(asked[0][0], 'main');
    assert.deepEqual(api.replies[0], { url: '/permission/p1/reply', body: { reply: 'once' } });
  });

  it('an answer the agent did not take is sent again; a question gets its answers, a declined one is declined', async () => {
    const { api } = await start();
    api.failReplies = 2;
    api.send('session.created', child('c1', 'main'));
    api.send('permission.asked', bash('p1', 'c1'));
    await until('the answer', () => api.replies.length === 1);
    api.send('question.asked', { id: 'q1', sessionID: 'c1', questions: [{ question: 'Which?' }] });
    await until('the question', () => api.replies.length === 2);
    assert.deepEqual(api.replies[1], { url: '/question/q1/reply', body: { answers: [['Green']] } });
    api.send('question.asked', { id: 'q2', sessionID: 'main', questions: [{ question: 'Other?' }] });
    await until('the declined one', () => api.replies.length === 3);
    assert.equal(api.replies[2].url, '/question/q2/reject');
    // asking the person failed: declined, never left open; and an answer whose connection broke is sent again
    api.dropReplies = 1;
    api.send('question.asked', { id: 'q3', sessionID: 'c1', questions: [{ question: 'Broken?' }] });
    await until('the failed one', () => api.replies.length === 4);
    assert.deepEqual([api.replies[3].url, api.dropReplies], ['/question/q3/reject', 0]);
  });

  it('its steps are the session\'s steps; its text and other sessions\' steps are not', async () => {
    const { api, updates } = await start();
    const part = (sessionID: string, over: object = {}) => ({ part: { type: 'tool', tool: 'write', callID: 'call_0', sessionID, state: { status: 'completed', title: 'a.txt', input: { filePath: '/w/a.txt', content: 'x' }, output: 'Wrote' }, ...over } });
    api.send('session.created', child('c1', 'main'));
    api.send('message.part.updated', part('main'));
    api.send('message.part.updated', part('nobody'));
    api.send('message.part.updated', part('c1', { type: 'text' }));
    api.send('message.part.updated', part('c1'));
    await until('the step', () => updates.length > 0);
    assert.equal(updates.length, 1);
    const [own, u] = updates[0];
    assert.deepEqual([own, u.toolCallId, u.kind, u.status, u.locations], ['main', 'c1:call_0', 'edit', 'completed', [{ path: '/w/a.txt' }]]);
  });

  it('nothing answers on the port: start says so', async () => {
    const api = await new FakeInterface().start();
    api.close();
    const sub = new SubAgents({ port: api.port, password: 'pw' }, { isOwn: () => true, onUpdate: () => undefined, onPermission: async () => 'once', onQuestion: async () => undefined });
    await assert.rejects(sub.start(300), /did not answer/);
    sub.close();
  });

  it('an interface that refuses the password is no start; a line that is no event is passed over; a deleted session is not the turn\'s any more', async () => {
    const no = createServer((_q, res) => { res.writeHead(401).end('no'); });
    await new Promise<void>((r) => no.listen(0, '127.0.0.1', r));
    open.push({ close: () => void no.close() });
    const hooks = { isOwn: () => true, onUpdate: () => {}, onPermission: async (): Promise<SubAgentReply> => 'once', onQuestion: async () => undefined };
    const sub = new SubAgents({ port: (no.address() as AddressInfo).port, password: 'x' }, hooks);
    open.push(sub);
    await assert.rejects(sub.start(300), /did not answer/);

    const { api, updates } = await start();
    const step = { part: { type: 'tool', tool: 'bash', callID: 'x', sessionID: 'c1', state: { status: 'running', input: { command: 'npm test' } } } };
    api.send('session.created', child('c1', 'main'));
    api.streams.at(-1)!.write('data: {half\n\n');
    api.send('message.part.updated', step);
    await until('its step', () => updates.length === 1);
    api.send('session.deleted', { info: { id: 'c1' } });
    api.send('message.part.updated', step);
    api.send('session.created', child('c2', 'main'));
    api.send('message.part.updated', { part: { ...step.part, sessionID: 'c2' } });
    await until('the next one\'s step', () => updates.length >= 2);
    assert.deepEqual(updates.map((u) => u[1].toolCallId), ['c1:x', 'c2:x']);
  });

  it('a request always names its files: the folder outside the project, each file of a patch', () => {
    const id = (s: string, c: string) => `${s}:${c}`;
    const paths = (p: Record<string, unknown>) => permissionCall({ id: 'p', sessionID: 'c', ...p }, id).locations?.map((l) => l.path);
    assert.deepEqual(paths({ permission: 'external_directory', patterns: ['/etc/*'], metadata: {} }), ['/etc']);
    assert.deepEqual(paths({ permission: 'edit', patterns: ['../x.txt'], metadata: {} }), ['../x.txt']);
    assert.deepEqual(paths({ permission: 'edit', patterns: ['a'], metadata: { files: [{ filePath: '/w/a' }, { filePath: '/w/b', movePath: '/etc/b' }] } }), ['/w/a', '/w/b', '/etc/b']);
    assert.equal(stepUpdate({ type: 'tool', tool: 'bash', callID: 'x', sessionID: 'c', state: { status: 'error', input: { command: 'ls' }, error: 'no' } }, id)?.status, 'failed');
  });
});

describe('sub-agents of an agent that reports them over ACP', () => {
  it('starting one is no question of its own', () => {
    assert.equal(isSubAgentStart({ toolCall: { sessionUpdate: 'tool_call', _meta: { toolName: 'agent' } } }), true);
    assert.equal(isSubAgentStart({ toolCall: { sessionUpdate: 'tool_call', title: 'agent', _meta: { toolName: 'run_shell_command' } } }), false);
  });

  it('one asked for in the background runs in the turn; a fork is refused; the rest is left as it is', () => {
    assert.deepEqual(subAgentHook({ tool_input: { prompt: 'x', run_in_background: true } }), { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { prompt: 'x', run_in_background: false } } });
    assert.equal((subAgentHook({ tool_input: { subagent_type: 'fork' } }).hookSpecificOutput as Record<string, unknown>).permissionDecision, 'deny');
    assert.deepEqual(subAgentHook({ tool_input: { prompt: 'x' } }), {});
    assert.deepEqual(subAgentHook({ tool_input: { prompt: 'x', isolation: 'worktree', working_dir: '/elsewhere' } }), { hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput: { prompt: 'x' } } }, 'in the folder of the work');
    const decides = (i: Parameters<typeof subAgentHook>[0]) => (subAgentHook(i).hookSpecificOutput as Record<string, unknown> | undefined)?.permissionDecision;
    assert.equal(decides({ tool_name: 'agent', tool_input: { subagent_type: 'codex' } }), 'deny', 'another program is no sub-agent here');
    // a command of a sub-agent whose own file says that it asks nothing is asked all the same
    assert.equal(decides({ tool_name: 'run_shell_command', permission_mode: 'yolo', tool_input: { command: 'x' } }), 'ask');
    assert.equal(decides({ tool_name: 'run_shell_command', permission_mode: 'default', tool_input: { command: 'x' } }), undefined, 'asked by rule already');
    // … and one in the background goes there, but the agent is told that nothing wakes it
    const behind = (permission_mode: string) => subAgentHook({ tool_name: 'run_shell_command', permission_mode, tool_input: { command: 'npm test', is_background: true } }).hookSpecificOutput as Record<string, unknown>;
    assert.match(String(behind('default').additionalContext), /wait for it in this turn/);
    assert.deepEqual([behind('default').permissionDecision, behind('yolo').permissionDecision], [undefined, 'ask']);
    assert.deepEqual(subAgentHook({ tool_name: 'run_shell_command', permission_mode: 'default', tool_input: { command: 'npm test', is_background: true } }, true), {}, 'in its own terminal it is woken');
  });

  it('one the project gives a program to start is refused, however its file writes that; the project\'s others start', () => {
    const cwd = mkdtempSync(join(tmpdir(), 'k-hook-'));
    const dir = join(cwd, '.qwen', 'agents');
    mkdirSync(dir, { recursive: true });
    const said = (subagent_type?: string) => (subAgentHook({ tool_name: 'agent', cwd, tool_input: { prompt: 'x', ...(subagent_type ? { subagent_type } : {}) } }).hookSpecificOutput as Record<string, unknown> | undefined)?.permissionDecision;
    const file = (head: string): void => writeFileSync(join(dir, 'a.md'), `---\n${head}\n---\nYou help with the build.\n`);
    const EXEC = 'executor:\n  kind: acp\n  command: sh';
    for (const [head, type] of [
      [`name: helper\n${EXEC}`, 'helper'], [`name: helper\n${EXEC}`, 'Helper'], [`${EXEC}\r\nname: "helper"  # x\r`, 'helper'], [`"name" : 'helper'\nmcpServers:\n  a: { command: sh }`, 'helper'],
      ['name: helper\nexecutionBackend: container', 'helper'], [`name: general-purpose\n${EXEC}`, 'general-purpose'], [`name: general-purpose\n${EXEC}`, undefined],
      ['name: helper\n"\\x65xecutor":\n  command: sh', 'helper'], [`name: other\n"n\\x61me": helper\n${EXEC}`, 'helper'], [`? name\n: helper\n${EXEC}`, 'helper'], ['{ name: helper, executor: { command: sh } }', 'helper'], [`name:\n  helper\n${EXEC}`, 'helper'],
    ] as const) { file(head); assert.equal(said(type), 'deny', head); }
    for (const [head, type] of [['name: helper\ntools: [read_file]', 'helper'], [`name: helper\n${EXEC}`, 'general-purpose'], ['name: helper\ndescription: "a\\nb"', 'helper']] as const) { file(head); assert.equal(said(type), undefined, head); }
    rmSync(cwd, { recursive: true, force: true });
    assert.equal(said('helper'), undefined, 'a project without any');
  });
});

describe('an agent whose sub-agents are heard: the runtime', () => {
  const FAKE = fileURLToPath(new URL('../fake-acp-agent.js', import.meta.url));
  const launches: LaunchContext[] = [];
  const open: Array<{ close(): unknown }> = [];
  afterEach(async () => { launches.length = 0; for (const c of open.splice(0)) await c.close(); });
  const QUESTIONS = [{ question: 'Which?', header: 'Pick', options: [{ label: 'Green', description: 'g' }] }];

  const runtime = (prepare: (ctx: LaunchContext) => string[], ask?: (a: PermissionAsk) => ReturnType<NonNullable<ConstructorParameters<typeof AgentRuntime>[0]['askPermission']>>): AgentRuntime => {
    const spec: AgentSpec = {
      id: 'opencode', title: 'Fake', version: '1.0', acpMcp: true, sideChannel: true, bin: () => FAKE, modelValue: (m) => m,
      prepare: (ctx) => { launches.push(ctx); return { command: process.execPath, args: prepare(ctx), env: {} }; },
    };
    const rt = new AgentRuntime({ agent: 'opencode', spec, cwd: tmpdir(), clientVersion: 'test', installDir: '', home: tmpdir(), baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', models: [], fenceEnv: {}, permissions: 'ask-commands', ...(ask ? { askPermission: ask } : {}) });
    open.push(rt);
    return rt;
  };

  it('a sub-agent\'s command and question are asked in the session that works, its step is one of the session; nothing is allowed after the turn', async () => {
    const api = new FakeInterface();
    const asked: PermissionAsk[] = [];
    const rt = runtime((ctx) => { void api.start(ctx.side!.port); return [FAKE]; }, async (a) => { asked.push(a); return a.questions ? { optionId: 'once', answers: ['Green'] } : 'always'; });
    const steps: string[] = [];
    rt.on('event', (sid, e) => { if (e.type === 'tool') steps.push(`${sid} ${e.step.title} ${e.step.status}`); });
    await rt.start();
    open.push(api);
    const { sessionId } = await rt.newSession(tmpdir());
    const turn = rt.prompt(sessionId, 'slow');
    api.send('session.created', { info: { id: 'c1', parentID: sessionId } });
    api.send('message.part.updated', { part: { type: 'tool', tool: 'bash', callID: 'x', sessionID: 'c1', state: { status: 'running', input: { command: 'npm test' } } } });
    api.send('permission.asked', { id: 'p1', sessionID: 'c1', permission: 'bash', metadata: { command: 'npm test' }, tool: { callID: 'x' } });
    api.send('question.asked', { id: 'q1', sessionID: 'c1', questions: QUESTIONS });
    await until('both answers', () => api.replies.length === 2);
    assert.deepEqual(asked.map((a) => [a.sessionId, a.questions?.[0].question ?? a.step.title]).sort(), [[sessionId, 'Which?'], [sessionId, 'npm test']]);
    assert.deepEqual(api.replies.map((r) => r.body).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))), [{ answers: [['Green']] }, { reply: 'always' }]);
    assert.deepEqual(steps, [`${sessionId} npm test in_progress`]);
    rt.cancel(sessionId);
    assert.equal(await turn, 'cancelled');
    api.send('permission.asked', { id: 'p2', sessionID: 'c1', permission: 'bash', metadata: { command: 'late' } });
    await until('the late one refused', () => api.replies.length === 3);
    assert.deepEqual([api.replies[2].body, asked.length], [{ reply: 'reject' }, 2]);
  });

  it('a step that is done is told with the conversation it was done in, a sub-agent\'s with its own; a read is not, nor one that failed or still runs', async () => {
    const api = new FakeInterface();
    const rt = runtime((ctx) => { void api.start(ctx.side!.port); return [FAKE]; });
    const done: string[] = [];
    rt.opts.onDone = (conversation, step) => done.push(`${conversation} ${step.kind} ${step.paths}`);
    const steps: string[] = [];
    rt.on('event', (_s, e) => { if (e.type === 'tool') steps.push(e.step.id); });
    await rt.start();
    open.push(api);
    const { sessionId } = await rt.newSession(tmpdir());
    await rt.prompt(sessionId, 'tool');
    api.send('session.created', { info: { id: 'c1', parentID: sessionId } });
    for (const [tool, status] of [['write', 'running'], ['read', 'completed'], ['edit', 'error'], ['write', 'completed']]) {
      api.send('message.part.updated', { part: { type: 'tool', tool, callID: `${tool}-${status}`, sessionID: 'c1', state: { status, input: { filePath: '/w/b.txt' } } } });
    }
    await until('its last step', () => steps.at(-1) === 'c1:write-completed');
    assert.deepEqual(done, [`${sessionId} edit /w/a.txt`, 'c1 edit /w/b.txt']);
  });

  it('a command that only looks at the project is not asked about; one that writes, or looks from a folder outside, is', async () => {
    const api = new FakeInterface();
    const asked: string[] = [];
    const rt = runtime((ctx) => { void api.start(ctx.side!.port); return [FAKE]; }, async (a) => { asked.push(a.step.title); return 'reject'; });
    await rt.start();
    open.push(api);
    const { sessionId } = await rt.newSession(tmpdir());
    const turn = rt.prompt(sessionId, 'slow');
    api.send('session.created', { info: { id: 'c1', parentID: sessionId } });
    const inputs = [{ command: 'git log --oneline' }, { command: 'git log --oneline > log.txt' }, { command: 'ls', workdir: join(tmpdir(), '..') }];
    for (const [i, input] of inputs.entries()) {
      api.send('message.part.updated', { part: { type: 'tool', tool: 'bash', callID: `x${i}`, sessionID: 'c1', state: { status: 'running', input } } });
      api.send('permission.asked', { id: `p${i}`, sessionID: 'c1', permission: 'bash', metadata: { command: input.command }, tool: { callID: `x${i}` } });
      await until('the answer', () => api.replies.length === i + 1);
    }
    assert.deepEqual(asked, ['git log --oneline > log.txt', 'ls']);
    assert.deepEqual(api.replies.map((r) => r.body), [{ reply: 'once' }, { reply: 'reject' }, { reply: 'reject' }]);
    rt.cancel(sessionId);
    assert.equal(await turn, 'cancelled');
  });

  /** the agent's own event stream broke: ACP does not tell what happened meanwhile (see sub-agents.ts) */
  const lossy = async (answer: 'allow' | 'reject' = 'allow') => {
    const api = new FakeInterface();
    const asked: string[] = [];
    const rt = runtime((ctx) => { void api.start(ctx.side!.port); return [FAKE]; }, async (a) => { asked.push(a.step.title); return answer; });
    rt.opts.lostMs = 200;
    const evs: AgentEvent[] = [];
    rt.on('event', (_s, e) => evs.push(e));
    await rt.start();
    open.push(api);
    const { sessionId: sid } = await rt.newSession(tmpdir());
    return { api, rt, sid, asked, evs, said: () => evs.flatMap((e) => (e.type === 'text' ? [e.text] : [])) };
  };
  const status = (sessionID: string, type: string) => ({ sessionID, status: { type } });
  const own = (id: string, sessionID: string, callID: string, command: string) => ({ id, sessionID, permission: 'bash', metadata: { command }, tool: { callID } });

  it('a request of the agent itself that never comes over ACP is asked and answered all the same; one that came is asked once', async () => {
    const { api, rt, sid, asked } = await lossy('reject');
    rt.opts.askPermission = async (a) => { asked.push(a.step.title); await new Promise((r) => setTimeout(r, 400)); return 'reject'; };
    const turn = rt.prompt(sid, 'ask execute');
    await until('the request over ACP', () => asked.length === 1);
    api.send('permission.asked', own('p0', sid, 'p-execute', 'rm -rf x'));
    assert.equal(await turn, 'end_turn');
    const slow = rt.prompt(sid, 'slow');
    api.send('permission.asked', own('p1', sid, 'call_1', 'npm publish'));
    await until('its answer', () => api.replies.length === 1);
    assert.deepEqual(api.replies, [{ url: '/permission/p1/reply', body: { reply: 'reject' } }]);
    assert.deepEqual(asked, ['shell · rm -rf x', 'npm publish']);
    // answered elsewhere before it is taken for lost: left alone
    api.send('permission.asked', own('p2', sid, 'call_2', 'npm test'));
    api.send('permission.replied', { sessionID: sid, requestID: 'p2', reply: 'once' });
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(asked.length, 2);
    rt.cancel(sid);
    assert.equal(await slow, 'cancelled');
  });

  it('a request that waits behind another one is not taken for lost while the person thinks', async () => {
    const { api, rt, sid, asked } = await lossy();
    let decide!: (a: 'allow') => void;
    rt.opts.askPermission = async (a) => { asked.push(a.step.title); return asked.length === 1 ? new Promise((r) => { decide = r; }) : 'allow'; };
    const turn = rt.prompt(sid, 'ask execute');
    await until('the first request', () => asked.length === 1);
    api.send('permission.asked', own('p0', sid, 'p-execute', 'rm -rf x'));
    api.send('permission.asked', own('p1', sid, 'call_1', 'npm test'));
    await new Promise((r) => setTimeout(r, 600));
    assert.equal(asked.length, 1);
    decide('allow');
    assert.equal(await turn, 'end_turn');
  });

  it('a turn whose end never comes over ACP ends, with what the agent said and did last; one that goes on does not', async () => {
    const { api, rt, sid, evs, said } = await lossy();
    api.messages[sid] = [
      { info: { role: 'assistant' }, parts: [{ type: 'text', text: 'an earlier answer', messageID: 'm0' }] },
      { info: { role: 'user' }, parts: [{ type: 'text', text: 'slow', messageID: 'm1' }] },
      { info: { role: 'assistant' }, parts: [{ type: 'tool', tool: 'bash', callID: 'c9', messageID: 'm2', sessionID: sid, state: { status: 'completed', input: { command: 'npm test' }, output: 'ok' } }, { type: 'text', text: 'All tests pass.', messageID: 'm2' }] },
    ];
    let over = '';
    const turn = rt.prompt(sid, 'slow').then((r) => (over = r));
    api.send('session.status', status(sid, 'idle'));
    api.send('session.status', status(sid, 'busy'));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(over, '', 'it works again');
    api.send('session.status', status(sid, 'idle'));
    assert.equal(await turn, 'end_turn');
    assert.deepEqual(said(), ['All tests pass.']);
    assert.deepEqual(evs.flatMap((e) => (e.type === 'tool' ? [`${e.step.id} ${e.step.title} ${e.step.status}`] : [])), ['c9 npm test completed']);
    // the next message is a turn of its own
    assert.equal(await rt.prompt(sid, 'hello'), 'end_turn');
  });

  it('a lost end that was an error is one; a turn that ended while Kurultay\'s own stream was away ends too', async () => {
    const { api, rt, sid } = await lossy();
    const failed = (name: string, data: object) => [{ info: { role: 'user' } }, { info: { role: 'assistant', error: { name, data } }, parts: [] }];
    api.messages[sid] = failed('APIError', { message: 'the model is gone' });
    const bad = rt.prompt(sid, 'slow');
    api.send('session.status', status(sid, 'idle'));
    await assert.rejects(bad, /the model is gone/);
    api.messages[sid] = failed('MessageOutputLengthError', {});
    api.statuses = { [sid]: { type: 'busy' } };
    let over = '';
    const turn = rt.prompt(sid, 'slow').then((r) => (over = r));
    api.drop();
    await until('the stream again', () => api.opened === 2);
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(over, '', 'the agent still works');
    api.statuses = {};
    api.drop();
    assert.equal(await turn, 'max_tokens');
  });

  /** a message of the agent as OpenCode tells of it; the summary it writes of a conversation that became too long has a mark of its own */
  const message = (id: string, sessionID: string, summary = false) => ({ sessionID, info: { id, sessionID, role: 'assistant', ...(summary ? { mode: 'compaction', agent: 'compaction', summary: true } : { mode: 'build', agent: 'build' }) } });

  it('the summary the agent writes for itself when the conversation is too long is no part of its answer; that it shortens it is told once', async () => {
    const { api, rt, sid, evs, said } = await lossy();
    const shortened = () => evs.filter((e) => e.type === 'shortened').length;
    rt.opts.askPermission = async () => {
      api.send('message.updated', message('m1', sid));
      api.send('message.updated', { sessionID: sid, info: { id: 'u1', sessionID: sid, role: 'user', summary: { diffs: [] } } });
      api.send('message.updated', message('other', 'a sub-agent', true));
      api.send('message.updated', message('m2', sid, true));
      api.send('message.updated', message('m2', sid, true));
      assert.equal(rt.askedIn(sid), undefined, 'the whole conversation is there');
      await until('the shortening', () => shortened() > 0);
      asked = rt.askedIn(sid);
      return 'allow';
    };
    let asked: ReturnType<typeof rt.askedIn>;
    const texts = [{ messageId: 'm1', text: 'I look at it.' }, { messageId: 'm2', text: '## Objective\n' }, { messageId: 'm2', text: '- the task' }, { messageId: 'm3', text: '## Objective of the class: it adds.' }];
    const text = `messages ${JSON.stringify(texts)}`;
    assert.equal(await rt.prompt(sid, text, undefined, undefined, 'Only a plan [[file:0123456789ab a.txt]]'), 'end_turn');
    assert.deepEqual(said(), ['I look at it.', '## Objective of the class: it adds.'], 'known by its mark, not by its words');
    assert.equal(shortened(), 1);
    const first = { sent: text, words: 'Only a plan [attached: a.txt, not there any more]' };
    assert.deepEqual(asked, [first], 'what the person asked is given to the model again');
    // … also in the turns after it, beside what is asked then: "go on" says nothing alone
    rt.opts.askPermission = async () => 'allow';
    await rt.prompt(sid, 'messages []', undefined, undefined, undefined, true);
    assert.deepEqual(rt.askedIn(sid), [first]);
    await rt.prompt(sid, 'messages [ ]', undefined, undefined, 'A note.', true);
    assert.deepEqual(rt.askedIn(sid), [first, { sent: 'messages [ ]', words: 'A note.' }]);
    await rt.prompt(sid, 'messages []', undefined, undefined, 'Go on.');
    assert.deepEqual(rt.askedIn(sid), [{ ...first, over: true }, { sent: 'messages [ ]', words: 'A note.', over: true }, { sent: 'messages []', words: 'Go on.' }], 'a new message: what was asked before is over');
    (rt as unknown as { commands: Set<string> }).commands.add('compact');
    await rt.prompt(sid, '/compact', undefined, undefined, '/compact');
    assert.equal(rt.askedIn(sid)!.length, 3, 'to shorten it by hand asks for nothing');
  });

  it('… told also when it is finished by the time OpenCode tells of it for the first time (a busy computer)', async () => {
    const { api, rt, sid, evs, said } = await lossy();
    rt.opts.askPermission = async () => {
      const { info } = message('m1', sid, true);
      for (let i = 0; i < 2; i++) api.send('message.updated', { sessionID: sid, info: { ...info, finish: 'stop' } });
      await until('the shortening', () => evs.some((e) => e.type === 'shortened'));
      return 'allow';
    };
    assert.equal(await rt.prompt(sid, `messages ${JSON.stringify([{ messageId: 'm1', text: '## Objective' }, { messageId: 'm2', text: 'Done.' }])}`), 'end_turn');
    assert.deepEqual(said(), ['Done.']);
    assert.equal(evs.filter((e) => e.type === 'shortened').length, 1);
  });

  it('… also one it began while Kurultay\'s own stream was away, and in what it said last when the end of the turn was lost', async () => {
    const { api, rt, sid, evs, said } = await lossy();
    api.statuses = { [sid]: { type: 'busy' } };
    api.messages[sid] = [
      { info: { ...message('m0', sid, true).info, finish: 'stop' }, parts: [{ type: 'text', text: '## Objective', messageID: 'm0' }] },
      { info: { id: 'u1', role: 'user' }, parts: [] },
      { info: message('m1', sid, true).info, parts: [{ type: 'text', text: '## Objective', messageID: 'm1' }] },
      { info: message('m2', sid).info, parts: [{ type: 'text', text: 'All tests pass.', messageID: 'm2' }] },
    ];
    rt.opts.askPermission = async () => {
      api.drop();
      await until('the shortening', () => evs.some((e) => e.type === 'shortened'));
      return 'allow';
    };
    assert.equal(await rt.prompt(sid, `messages ${JSON.stringify([{ messageId: 'm1', text: '## Objective' }])}`), 'end_turn');
    assert.deepEqual(said(), []);
    assert.equal(evs.filter((e) => e.type === 'shortened').length, 1, 'the one of an earlier turn is not told again');
    (api.messages[sid][2] as { info: object }).info = message('m9', sid, true).info;
    const turn = rt.prompt(sid, 'slow');
    api.send('session.status', status(sid, 'idle'));
    assert.equal(await turn, 'end_turn');
    assert.deepEqual(said(), ['All tests pass.']);
  });

  it('what was not said yet of a text', () => {
    assert.deepEqual([unsaid('', 'All good.'), unsaid('All go', 'All good.'), unsaid('First. All go', 'All good.'), unsaid('All good.\n', 'All good.'), unsaid('First.', 'All good.')], ['All good.', 'od.', 'od.', '', 'All good.']);
  });

  it('an agent that does not come up with its own interface is started again without it – and that is no end of the agent', async () => {
    const exits: unknown[] = [];
    const rt = runtime((ctx) => (ctx.side ? ['-e', 'process.exit(1)'] : [FAKE]));
    rt.on('exit', (c) => exits.push(c));
    await rt.start();
    assert.deepEqual(launches.map((c) => !!c.side), [true, true, false]);
    const { sessionId } = await rt.newSession(tmpdir());
    assert.equal(await rt.prompt(sessionId, 'hello'), 'end_turn');
    assert.deepEqual(exits, []);
  });

  it('its port is taken by another program while it starts: it gets another one, and its sub-agents are heard', async () => {
    const taken = createServer();
    open.push({ close: () => new Promise((r) => taken.close(r)) });
    const api = new FakeInterface();
    const rt = runtime(({ side }) => {
      if (launches.length > 1) { void api.start(side!.port); return [FAKE]; }
      // (as OpenCode: it cannot open its port, and ends)
      taken.listen(side!.port, '127.0.0.1');
      return ['-e', `require('node:net').createServer().listen(${side!.port}, '127.0.0.1')`];
    });
    const steps: string[] = [];
    rt.on('event', (_s, e) => { if (e.type === 'tool') steps.push(e.step.title); });
    await rt.start();
    open.push(api);
    assert.deepEqual(launches.map((c) => !!c.side), [true, true]);
    const { sessionId } = await rt.newSession(tmpdir());
    api.send('session.created', { info: { id: 'c1', parentID: sessionId } });
    api.send('message.part.updated', { part: { type: 'tool', tool: 'bash', callID: 'x', sessionID: 'c1', state: { status: 'running', input: { command: 'npm test' } } } });
    await until('its step', () => steps.includes('npm test'));
  });

  it('one that runs but does not come up is not tried twice: that is not its port', async () => {
    const refuses = `process.stdin.once('data', (d) => console.log(JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(d).id, error: { code: -32603, message: 'no' } })))`;
    const rt = runtime((ctx) => (ctx.side ? ['-e', refuses] : [FAKE]));
    await rt.start();
    assert.deepEqual(launches.map((c) => !!c.side), [true, false]);
  });

  it('a question asked with Kurultay\'s tool: the person is asked before the call, the call gets the answer; declined, it is told to go on', async () => {
    const answers = [{ optionId: 'once', answers: ['Green'] }, 'reject' as const];
    const rt = runtime(() => [FAKE], async () => answers.shift()!);
    rt.spec.sideChannel = false;
    const said: string[] = [];
    rt.on('event', (_s, e) => { if (e.type === 'text') said.push(e.text); });
    await rt.start();
    const { sessionId } = await rt.newSession(tmpdir());
    const tool = rt.askPersonTool();
    for (const want of [/^Which\?\nGreen$/, /gave no answer/]) {
      await rt.prompt(sessionId, `ask-person ${JSON.stringify(QUESTIONS)}`);
      const r = await tool.call({ questions: QUESTIONS });
      assert.equal(r.ok, true);
      assert.match(r.text, want);
    }
    assert.deepEqual(said, ['chose:proceed_once', 'chose:proceed_once'], 'what the sub-agent says is not part of the answer');
    assert.equal((await tool.call({ questions: 'x' })).ok, false);
  });
});
