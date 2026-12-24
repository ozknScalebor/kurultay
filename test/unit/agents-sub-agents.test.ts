import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AcpUpdate } from '../../src/agents/acp.js';
import { AgentRuntime, isSubAgentStart, type PermissionAsk } from '../../src/agents/driver.js';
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

  it('an agent that does not come up with its own interface is started again without it – and that is no end of the agent', async () => {
    const exits: unknown[] = [];
    const rt = runtime((ctx) => (ctx.side ? ['-e', 'process.exit(1)'] : [FAKE]));
    rt.on('exit', (c) => exits.push(c));
    await rt.start();
    assert.deepEqual(launches.map((c) => !!c.side), [true, false]);
    const { sessionId } = await rt.newSession(tmpdir());
    assert.equal(await rt.prompt(sessionId, 'hello'), 'end_turn');
    assert.deepEqual(exits, []);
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
