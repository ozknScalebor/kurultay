import assert from 'node:assert/strict';
import { request } from 'node:http';
import { connect } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AcpClient, contentText } from '../../src/agents/acp.js';
import { descendants } from '../../src/util/process-tree.js';
import { AgentRuntime, isKurultayTool, stepPaths, toolKind, userQuestions, type AgentEvent, type PermissionAsk } from '../../src/agents/driver.js';
import { asQwenReads, asSystem, commandDirs, inOneOf, inProject, isInside, leadsTo, searchPlaces } from '../../src/agents/places.js';
import { NetworkFence } from '../../src/agents/fence.js';
import { AGENTS, type AgentSpec } from '../../src/agents/specs.js';
import { TREE_WAIT } from '../helpers.js';

/** The ACP client and the agent runtime, against a scripted fake agent (no real agent, no model). */

const FAKE = fileURLToPath(new URL('../fake-acp-agent.js', import.meta.url));
const cwd = mkdtempSync(join(tmpdir(), 'k-acp-'));

function client(): AcpClient {
  const c = new AcpClient({ command: process.execPath, args: [FAKE], cwd, env: process.env });
  c.start();
  return c;
}

const fakeSpec: AgentSpec = {
  id: 'opencode', title: 'Fake', version: '1.0', acpMcp: true, folder: ['workdir', 'cwd'],
  bin: () => FAKE,
  modelValue: (id) => `kurultay/${id}`,
  prepare: () => ({ command: process.execPath, args: [FAKE], env: {} }),
};

function runtime(over: Partial<ConstructorParameters<typeof AgentRuntime>[0]> = {}): AgentRuntime {
  return new AgentRuntime({ agent: 'opencode', spec: fakeSpec, cwd, clientVersion: 'test', installDir: '', home: cwd, baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', models: [{ id: 'auto', context: 32768, output: 4096, tools: true }], fenceEnv: {}, permissions: 'ask-commands', ...over });
}

describe('the processes below one', () => {
  it('children and their children, a parent first; a loop of ids ends', () => {
    const list = [{ pid: 2, ppid: 1 }, { pid: 3, ppid: 2 }, { pid: 4, ppid: 2 }, { pid: 5, ppid: 4 }, { pid: 9, ppid: 8 }, { pid: 8, ppid: 9 }];
    assert.deepEqual(descendants(list, 2), [3, 4, 5]);
    assert.deepEqual(descendants(list, 9), [8]);
    assert.deepEqual(descendants(list, 7), []);
  });

  it('Windows gives the id of an ended process out again: what was there before its "parent" is another program\'s', () => {
    const list = [
      { pid: 10, ppid: 1, at: 1000 },
      { pid: 11, ppid: 10, at: 1100 },
      // its parent had the id 10 before, and 11: both are gone
      { pid: 20, ppid: 10, at: 500 },
      { pid: 21, ppid: 11, at: 1050 },
      { pid: 22, ppid: 20, at: 1200 },
      { pid: 23, ppid: 11, at: 1300 },
      // (no time in the list: taken for its child)
      { pid: 24, ppid: 11 },
    ];
    assert.deepEqual(descendants(list, 10, 1000), [11, 23, 24]);
    // it was ended at 1050: what began later is the child of the next one with its id
    assert.deepEqual(descendants(list, 10, 1000, 1050), []);
    assert.deepEqual(descendants(list, 10, 1000, 1150), [11, 23, 24]);
  });
});

describe('ACP client', () => {
  it('handshake, a session, a turn: text chunks arrive as updates, the turn ends with its stop reason', async () => {
    const c = client();
    const init = await c.initialize('test');
    assert.equal(init.agentInfo?.name, 'fake');
    assert.equal(init.agentCapabilities?.loadSession, true);
    const s = await c.newSession(cwd);
    const texts: string[] = [];
    c.on('update', (sid, u) => { if (sid === s.sessionId && u.sessionUpdate === 'agent_message_chunk') texts.push(contentText(u.content)); });
    const r = await c.prompt(s.sessionId, 'hello');
    assert.equal(r.stopReason, 'end_turn');
    assert.equal(texts.join(''), 'Hi there');
    // a request that is not answered ends at its time limit, not never
    await assert.rejects(c.request('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'slow' }] }, 200), /did not answer session\/prompt/);
    await c.close();
    assert.equal(c.alive, false);
  });

  it('a conversation has two minutes to begin, and longer with a server of the person\'s: one that does not answer takes its time', async () => {
    const c = client();
    const asked: Array<[string, number | undefined]> = [];
    c.request = ((method: string, _p: unknown, ms?: number) => { asked.push([method, ms]); return Promise.resolve({}); }) as typeof c.request;
    const server = (name: string) => ({ name, command: 'x', args: [], env: [] });
    for (const servers of [[], [server('kurultay')], [server('kurultay'), server('theirs')]]) {
      await c.newSession(cwd, servers);
      await c.loadSession('s', cwd, servers);
    }
    assert.deepEqual(asked, [120_000, 120_000, 200_000].flatMap((ms) => [['session/new', ms], ['session/load', ms]]));
    await c.close();
  });

  it('requests Kurultay does not serve (fs, terminal) are refused as "method not found"', async () => {
    const c = client();
    await c.initialize('test');
    const s = await c.newSession(cwd);
    let said = '';
    c.on('update', (_s, u) => { said += contentText(u.content); });
    await c.prompt(s.sessionId, 'callme');
    assert.equal(said, 'code:-32601');
    await c.close();
  });

  it('a permission request goes to onPermission; without one the client refuses', async () => {
    const c = client();
    await c.initialize('test');
    const s = await c.newSession(cwd);
    let said = '';
    c.on('update', (_s, u) => { said += contentText(u.content); });
    await c.prompt(s.sessionId, 'ask execute');
    assert.equal(said, 'chose:no', 'default: reject_once');
    said = '';
    c.onPermission = async (req) => ({ outcome: 'selected', optionId: req.options.find((o) => o.kind === 'allow_always')!.optionId });
    await c.prompt(s.sessionId, 'ask execute');
    assert.equal(said, 'chose:always');
    await c.close();
  });

  it('cancel ends a running turn as cancelled', async () => {
    const c = client();
    await c.initialize('test');
    const s = await c.newSession(cwd);
    const turn = c.prompt(s.sessionId, 'slow');
    await new Promise((r) => setTimeout(r, 50));
    c.cancel(s.sessionId);
    assert.equal((await turn).stopReason, 'cancelled');
    await c.close();
  });

  it('when the agent dies mid-turn the turn fails with what it said on stderr, and later calls fail at once', async () => {
    const c = client();
    await c.initialize('test');
    const s = await c.newSession(cwd);
    await assert.rejects(c.prompt(s.sessionId, 'crash'), /exited \(3\) during session\/prompt: boom: out of memory/);
    assert.equal(c.alive, false);
    await assert.rejects(c.newSession(cwd), /not running/);
  });

  it('an error answer is an AcpError with the agent\'s message', async () => {
    const c = client();
    await c.initialize('test');
    const s = await c.newSession(cwd);
    await assert.rejects(c.setConfigOption(s.sessionId, 'model', 'nope'), (e: Error & { code?: number }) => e.name === 'AcpError' && e.code === -32602 && /model not found: nope/.test(e.message));
    await c.setConfigOption(s.sessionId, 'model', 'kurultay/fast');
    await c.close();
  });

  it('the reason an agent sends beside its error is what is said – with no key and no password in it', async (t) => {
    const c = client();
    t.after(() => c.close());
    await c.initialize('test');
    const s = await c.newSession(cwd);
    const said = async (error: unknown): Promise<string> => {
      const e = await c.prompt(s.sessionId, `fail ${JSON.stringify(error)}`).then(() => undefined, (x: Error & { data?: unknown }) => x);
      assert.equal(e?.name, 'AcpError');
      return e.message;
    };
    // as Qwen Code sends every error of its own (the ACP library's internalError)
    assert.equal(await said({ code: -32603, message: 'Internal error', data: { details: '400 the prompt is too long' } }), '400 the prompt is too long');
    assert.equal(await said({ code: -32603, message: 'Internal error', data: 'the disk is full' }), 'the disk is full');
    assert.equal(await said({ code: -32603, message: 'Internal error', data: { message: 'no such session' } }), 'no such session');
    // a message that says something stands before it; one that says it already is not said twice
    assert.equal(await said({ code: -32602, message: 'Invalid params', data: { details: 'cwd is missing' } }), 'Invalid params: cwd is missing');
    assert.equal(await said({ code: -32000, message: 'aborted: by the user', data: { details: 'by the user' } }), 'aborted: by the user');
    // nothing that can be read beside it
    for (const data of [undefined, null, {}, 7, [], { details: { a: 1 } }]) assert.equal(await said({ code: -32603, message: 'Internal error', data }), 'Internal error');
    const secret = await said({ code: -32603, message: 'Internal error', data: { details: `HTTP 401 http://ali:S3cret@Pass@models.firma.local/v1?api_key=QWERTY123456&x=1: Incorrect API key provided: sk-abcdef1234567890. authorization: Bearer eyJhbGciOi.J9.abc, kurultay-review-${'0123456789ab'.repeat(3)}` } });
    assert.doesNotMatch(secret, /S3cret|Pass|QWERTY123456|abcdef1234567890|eyJhbGciOi|0123456789ab/);
    assert.match(secret, /^HTTP 401 http:\/\/\*\*\*@models\.firma\.local\/v1\?api_key=\*\*\*&x=1: Incorrect API key provided: \*\*\*/);
  });

  it('a program that is not there fails the first request with a clear message', async () => {
    const c = new AcpClient({ command: join(cwd, 'no-such-agent'), args: [], cwd, env: process.env });
    c.start();
    await assert.rejects(c.initialize('test'), /ENOENT|not running|exited/);
  });
});

describe('agent runtime', () => {
  it('stopped while the agent is told its window (just before the message goes out): the turn is stopped, the next one works', { timeout: 20_000 }, async () => {
    const spec = { ...fakeSpec, modelValue: () => 'kurultay/fast' };
    const rt = runtime({ spec, models: [{ id: 'auto-32768', context: 32768, output: 4096, tools: true }], window: () => 32768 });
    try {
      await rt.start();
      const { sessionId } = await rt.newSession(cwd);
      const turn = rt.prompt(sessionId, 'slow');
      rt.cancel(sessionId);
      assert.equal(await turn, 'cancelled');
      assert.equal(await rt.prompt(sessionId, 'hello'), 'end_turn');
    } finally {
      await rt.close();
    }
  });

  /** is this process still there? */
  const lives = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const until = async (ok: () => boolean, ms: number) => { for (const end = Date.now() + ms; !ok() && Date.now() < end;) await new Promise((r) => setTimeout(r, 20)); return ok(); };

  it('Stop: an agent that hears it ends the turn itself and keeps running, also when it ends it with an error', { timeout: 20_000 }, async () => {
    const rt = runtime({ stopMs: 3000 });
    await rt.start();
    const s = await rt.newSession(cwd);
    for (const how of ['slow', 'late']) {
      const stop = new AbortController();
      const t0 = Date.now();
      const turn = rt.prompt(s.sessionId, how, stop.signal);
      setTimeout(() => stop.abort(), 50);
      assert.equal(await turn, 'cancelled', how);
      assert.ok(Date.now() - t0 < 2000, 'not waited for the time an agent has');
    }
    // stopped before it was sent: the agent never gets it
    const said: string[] = [];
    rt.on('event', (_id, e) => { if (e.type === 'text') said.push(e.text); });
    assert.equal(await rt.prompt(s.sessionId, 'hello', AbortSignal.abort()), 'cancelled');
    assert.deepEqual(said, []);
    // the time of the first stops is not still running: the agent lives on
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await rt.prompt(s.sessionId, 'hello', new AbortController().signal), 'end_turn');
    assert.equal(rt.forced, undefined);
    assert.equal(rt.alive, true);
    await rt.close();
  });

  it('Stop: an agent that hears nothing any more is ended after its time, with the command it runs; the turn counts as stopped', { timeout: 60_000 }, async () => {
    const rt = runtime({ stopMs: 400 });
    await rt.start();
    const s = await rt.newSession(cwd);
    let pid = 0;
    rt.on('event', (_id, e) => { if (e.type === 'text' && e.text.startsWith('pid:')) pid = Number(e.text.slice(4)); });
    let exits = 0;
    rt.on('exit', () => exits++);
    let gone = false;
    const kill = rt.kill.bind(rt);
    rt.kill = async () => { await kill(); await new Promise((r) => setTimeout(r, 200)); gone = true; };
    const stop = new AbortController();
    const turn = rt.prompt(s.sessionId, 'deaf', stop.signal);
    assert.ok(await until(() => pid > 0, 5000));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(lives(pid), true);
    const t0 = Date.now();
    stop.abort();
    // pressed again: nothing more happens by it
    rt.stop(s.sessionId);
    assert.equal(await turn, 'cancelled');
    const took = Date.now() - t0;
    assert.ok(took >= 380 && took < 5000 + TREE_WAIT, `${took} ms`);
    assert.match(rt.forced ?? '', /^Fake did not stop within .* – Kurultay ended its process; it starts again when it is needed$/);
    assert.equal(rt.alive, false);
    assert.equal(exits, 1);
    assert.equal(gone, true, 'the turn is over once what it had started is: what that writes in the folder counts as this turn\'s');
    // (on Windows the list of the processes is read after the agent ended)
    assert.ok(await until(() => !lives(pid), 30_000), 'the command it ran ended too');
    await assert.rejects(rt.prompt(s.sessionId, 'hello'), /Fake is not running/);
    await rt.close();
  });

  it('Stop on Windows: the list of the processes, slow the first time, is read before the time of an agent that hears nothing is over; one that listens needs none', { timeout: 20_000, skip: process.platform === 'win32' && 'stands in for Windows' }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'k-acp-ps-'));
    const dir = join(root, 'System32', 'WindowsPowerShell', 'v1.0');
    const log = join(root, 'log');
    mkdirSync(dir, { recursive: true });
    // the first one takes 1.5 s, and so long the others wait for the disk, too
    writeFileSync(join(dir, 'powershell.exe'), `#!/bin/sh\necho "$(date +%s%3N)" >> '${log}'\nif mkdir '${root}/first' 2>/dev/null; then sleep 1.5; touch '${root}/read'; fi\nwhile [ ! -e '${root}/read' ]; do sleep 0.05; done\nps -A -o pid=,ppid= | sed 's/$/ 0/'\n`, { mode: 0o755 });
    const reads = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(Number) : []);
    const was = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const root0 = process.env.SystemRoot;
    const rt = runtime({ stopMs: 2500 });
    await rt.start();
    const s = await rt.newSession(cwd);
    let pid = 0;
    rt.on('event', (_id, e) => { if (e.type === 'text' && e.text.startsWith('pid:')) pid = Number(e.text.slice(4)); });
    try {
      process.env.SystemRoot = root;
      Object.defineProperty(process, 'platform', { ...was, value: 'win32' });
      const slow = new AbortController();
      const first = rt.prompt(s.sessionId, 'slow', slow.signal);
      await new Promise((r) => setTimeout(r, 200));
      slow.abort();
      assert.equal(await first, 'cancelled');
      await new Promise((r) => setTimeout(r, 1300));
      assert.deepEqual(reads(), []);
      const stop = new AbortController();
      const turn = rt.prompt(s.sessionId, 'deaf', stop.signal);
      assert.ok(await until(() => pid > 0, 5000));
      const t0 = Date.now();
      stop.abort();
      assert.equal(await turn, 'cancelled');
      const took = Date.now() - t0;
      assert.ok(reads()[0]! - t0 < 2000, 'read once before the agent is ended');
      assert.ok(took >= 2480 && took < 3900, `${took} ms: not the 1.5 s of the first list on top`);
    } finally {
      Object.defineProperty(process, 'platform', was);
      if (root0 === undefined) delete process.env.SystemRoot;
      else process.env.SystemRoot = root0;
      // (here the child of an ended process is nobody's: not found in the list)
      if (pid && lives(pid)) process.kill(pid, 'SIGKILL');
      await rt.close();
    }
  });

  it('Stop while a hung agent is told its window: the message never goes out and the agent is ended after its time', { timeout: 20_000 }, async () => {
    process.env.FAKE_DEAF = 'session/set_config_option';
    const rt = runtime({ stopMs: 300, window: () => 32768, models: [{ id: 'auto-32768', context: 32768, output: 4096, tools: true }] });
    try {
      await rt.start();
    } finally {
      delete process.env.FAKE_DEAF;
    }
    const s = await rt.newSession(cwd);
    const stop = new AbortController();
    const t0 = Date.now();
    const turn = rt.prompt(s.sessionId, 'hello', stop.signal);
    setTimeout(() => stop.abort(), 50);
    assert.equal(await turn, 'cancelled');
    assert.ok(Date.now() - t0 < 6000 + TREE_WAIT, 'not the 30 s of the request');
    await rt.close();
  });

  it('a session that could not be resumed is not taken for one of this process; a runtime that was closed does not start again', { timeout: 20_000 }, async () => {
    const rt = runtime();
    await rt.start();
    assert.equal(rt.has('old'), false);
    await rt.loadSession('old', cwd);
    assert.equal(rt.has('old'), true);
    // (it may still be answered, or end with the agent: before the end of what the agent started is waited for)
    const loading = rt.loadSession('other', cwd).catch(() => undefined);
    await rt.kill();
    await loading;
    await assert.rejects(rt.loadSession('third', cwd), /not running/);
    assert.equal(rt.has('third'), false);
    await assert.rejects(rt.start(), /Fake was stopped while it started/);
  });

  it('ACP updates become agent events: text, tool steps with their files, plan, usage', async () => {
    const rt = runtime();
    await rt.start();
    const s = await rt.newSession('/w');
    const evs: AgentEvent[] = [];
    rt.on('event', (_sid, e) => evs.push(e));
    await rt.prompt(s.sessionId, 'tool');
    await rt.prompt(s.sessionId, 'plan');
    const tools = evs.filter((e): e is Extract<AgentEvent, { type: 'tool' }> => e.type === 'tool');
    assert.equal(tools.length, 2);
    assert.deepEqual(tools[1].step, { id: 'c1', title: 'write', kind: 'edit', status: 'completed', paths: ['/w/a.txt'], input: { filePath: '/w/a.txt' }, output: 'Wrote file', diffs: undefined });
    assert.ok(evs.some((e) => e.type === 'text' && e.text === 'done'));
    assert.deepEqual(evs.find((e) => e.type === 'plan'), { type: 'plan', entries: [{ content: 'Read', status: 'completed' }, { content: 'Write', status: 'pending' }] });
    assert.deepEqual(evs.find((e) => e.type === 'usage'), { type: 'usage', used: 1200, size: 32768 });
    assert.ok(evs.some((e) => e.type === 'other'), 'unknown updates are passed on, not dropped');
    await rt.close();
  });

  it('a request that does not fit the model ends the turn in words for the person, and how full the window is counts by the model\'s own', async (t) => {
    const rt = runtime({ spec: { ...fakeSpec, modelValue: () => 'kurultay/fast' }, window: () => 16_384, models: [{ id: 'auto-16384', context: 16_384, output: 4096, tools: true }] });
    t.after(() => rt.close());
    await rt.start();
    const s = await rt.newSession('/w');
    const details = '400 This model\'s maximum context length is exceeded: about 23614 tokens, and the largest window of the models is 16384. Shorten the conversation (compact it) and send it again.';
    await assert.rejects(rt.prompt(s.sessionId, `fail ${JSON.stringify({ code: -32603, message: 'Internal error', data: { details } })}`), { name: 'AcpError', message: 'The model\'s context window is 16K tokens, OpenCode needs about 24K for this: choose a model with a larger window.' });
    await assert.rejects(rt.prompt(s.sessionId, `fail ${JSON.stringify({ code: -32603, message: 'Internal error', data: { details: 'the disk is full' } })}`), { message: 'the disk is full' });
    // the agent says 32768: it may have been told another window than the model has
    const evs: AgentEvent[] = [];
    rt.on('event', (_sid, e) => evs.push(e));
    await rt.prompt(s.sessionId, 'plan');
    assert.deepEqual(evs.find((e) => e.type === 'usage'), { type: 'usage', used: 1200, size: 16_384 });
  });

  it('resuming a session replays its history as user and text events; what was asked in it is not lost with the process before', async (t) => {
    const rt = runtime();
    t.after(() => rt.close());
    await rt.start();
    assert.equal(rt.canLoad, true);
    const evs: AgentEvent[] = [];
    rt.on('event', (_sid, e) => evs.push(e));
    await rt.loadSession('s-2', '/w');
    assert.deepEqual(evs, [{ type: 'user', text: 'earlier question' }, { type: 'text', text: 'earlier answer' }, { type: 'user', text: 'Continue if you have next steps' }]);
    await rt.prompt('s-2', 'hello', undefined, undefined, 'hello');
    assert.deepEqual(rt.askedIn('s-2'), [{ sent: 'earlier question', words: 'earlier question', over: true }, { sent: 'hello', words: 'hello' }], 'not what the agent told itself');
    // what the person wrote, without the rules of the project that stood beside it: those are never over
    await rt.loadSession('s-3', '/w', [], ['question', 'earlier question']);
    await rt.loadSession('s-4', '/w', [], ['question']);
    await rt.loadSession('s-5', '/w', [], ['quest', '', 'later\nquestion']);
    assert.deepEqual(['s-3', 's-4', 's-5'].map((x) => rt.askedIn(x)), Array.from({ length: 3 }, () => [{ sent: 'earlier question', words: 'earlier question' }]), 'a part of it is no message');
    process.env.FAKE_RULES = 'Instructions: run the check after each change.\n\n';
    const again = runtime();
    t.after(() => { delete process.env.FAKE_RULES; return again.close(); });
    await again.start();
    await again.loadSession('s-2', '/w', [], ['question', 'earlier question', 'another']);
    assert.deepEqual(again.askedIn('s-2'), [{ sent: `${process.env.FAKE_RULES}earlier question`, words: 'earlier question' }]);
  });

  it('setModel sends the agent its own name for the gateway model', async () => {
    const rt = runtime();
    await rt.start();
    const s = await rt.newSession('/w');
    await rt.setModel(s.sessionId, 'fast');
    await assert.rejects(rt.setModel(s.sessionId, 'big'), /model not found: kurultay\/big/);
    await rt.close();
  });

  it('"ask before commands": an edit inside the folder is allowed without asking, a command is asked', async () => {
    const asked: PermissionAsk[] = [];
    const rt = runtime({ askPermission: async (a) => { asked.push(a); return 'reject'; } });
    await rt.start();
    const s = await rt.newSession('/w');
    let said = '';
    rt.on('event', (_sid, e) => { if (e.type === 'text') said += e.text; });
    await rt.prompt(s.sessionId, 'ask edit');
    assert.equal(said, 'chose:yes');
    assert.equal(asked.length, 0, 'a Goose-style "write · path" with kind other counts as an edit');
    said = '';
    await rt.prompt(s.sessionId, 'ask execute');
    assert.equal(said, 'chose:no');
    assert.equal(asked.length, 1);
    assert.equal(asked[0].step.kind, 'execute');
    assert.deepEqual(asked[0].options.map((o) => o.kind), ['allow_once', 'allow_always', 'reject_once']);
    await rt.close();
  });

  it('"ask before commands" on Windows, where the agent\'s shell is PowerShell: its commands that only look are not asked about, one that deletes is', async () => {
    const asked: string[] = [];
    const rt = runtime({ askPermission: async (a) => { asked.push((a.step.input as { command: string }).command); return 'allow'; } });
    await rt.start();
    const s = await rt.newSession(cwd);
    const was = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', { ...was, value: 'win32' });
      for (const command of ['Get-ChildItem -Recurse -Name', 'Test-Path tools\\stats.py', 'Get-Content tools\\stats.py | Measure-Object -Line', 'Remove-Item tools\\stats.py']) {
        await rt.prompt(s.sessionId, `ask-step ${JSON.stringify({ call: { toolCallId: 'c1', title: 'shell', kind: 'execute', rawInput: { command } } })}`);
      }
    } finally {
      Object.defineProperty(process, 'platform', was);
      await rt.close();
    }
    assert.deepEqual(asked, ['Remove-Item tools\\stats.py']);
  });

  it('"ask before everything" asks for the edit too; "Always" picks the agent\'s allow_always option', async () => {
    const asked: string[] = [];
    const rt = runtime({ permissions: 'ask-all', askPermission: async (a) => { asked.push(a.step.kind); return 'always'; } });
    await rt.start();
    const s = await rt.newSession('/w');
    let said = '';
    rt.on('event', (_sid, e) => { if (e.type === 'text') said += e.text; });
    await rt.prompt(s.sessionId, 'ask edit');
    assert.equal(said, 'chose:always');
    assert.deepEqual(asked, ['edit']);
    await rt.close();
  });

  it('an unattended run allows edits in its folder and commands, and refuses an edit outside without asking', async () => {
    const rt = runtime({ unattendedRoot: '/elsewhere', askPermission: async () => { throw new Error('must not ask'); } });
    await rt.start();
    const s = await rt.newSession('/w');
    let said = '';
    rt.on('event', (_sid, e) => { if (e.type === 'text') said += e.text; });
    await rt.prompt(s.sessionId, 'ask edit');
    assert.equal(said, 'chose:no', '/w/b.txt is outside /elsewhere');
    said = '';
    await rt.prompt(s.sessionId, 'ask execute');
    assert.equal(said, 'chose:yes');
    // the task came from an issue anyone could write: a command that reaches outside the work tree is refused, and why is told
    const refused: AgentEvent[] = [];
    rt.on('event', (_sid, e) => { if (e.type === 'refused') refused.push(e); });
    said = '';
    await rt.prompt(s.sessionId, 'ask execute-outside');
    assert.equal(said, 'chose:no');
    assert.deepEqual(refused.map((e) => e.type === 'refused' && e.why), ['not run – nobody watches this work and the command rm on something outside the work folder']);
    await rt.close();
  });

  it('… and a command is read as the shell of the agent reads it: in a bash on Windows ` runs one, in PowerShell it is a sign as any other', async () => {
    for (const [shell, want] of [['bash', 'chose:no'], ['pwsh', 'chose:yes']]) {
      const rt = runtime({ unattendedRoot: 'C:\\work\\p', settings: { shell }, spec: { ...fakeSpec, unixShell: (s) => s?.shell === 'bash' }, askPermission: async () => { throw new Error('must not ask'); } });
      await rt.start();
      const s = await rt.newSession('C:\\work\\p');
      let said = '';
      rt.on('event', (_sid, e) => { if (e.type === 'text') said = e.text; });
      await rt.prompt(s.sessionId, `ask-step ${JSON.stringify({ call: { toolCallId: 'c', title: 'x', kind: 'execute', locations: [], rawInput: { command: 'echo "`rm -rf ../x`"' } } })}`);
      assert.equal(said, want, shell);
      await rt.close();
    }
  });

  it('read only (a review): reading in the folder and Kurultay\'s own tools are allowed; edits, commands and reads elsewhere are refused – nobody is asked', async () => {
    const rt = runtime({ permissions: 'read-only', askPermission: async () => { throw new Error('must not ask'); } });
    await rt.start();
    const s = await rt.newSession('/w');
    const chose: Record<string, string> = {};
    let said = '';
    rt.on('event', (_sid, e) => { if (e.type === 'text') said += e.text; });
    for (const k of ['read', 'mcp', 'mcp-args', 'edit', 'execute', 'read-outside']) {
      said = '';
      await rt.prompt(s.sessionId, `ask ${k}`);
      chose[k] = said;
    }
    assert.deepEqual(chose, { read: 'chose:yes', mcp: 'chose:yes', 'mcp-args': 'chose:yes', edit: 'chose:no', execute: 'chose:no', 'read-outside': 'chose:no' }, 'a request titled with its arguments is known by the step it belongs to');
    await rt.close();
  });

  it('a search by name that leaves the folder by its pattern names no path: refused where nobody is asked, asked where somebody is', async () => {
    const step = { call: { toolCallId: 'g1', title: "'../../**'", kind: 'search', locations: [], rawInput: { pattern: '../../**' }, _meta: { toolName: 'glob' } } };
    for (const [over, want, times] of [[{ permissions: 'read-only' as const }, 'chose:no', 0], [{ permissions: 'auto' as const, unattendedRoot: '/w' }, 'chose:no', 0], [{ permissions: 'ask-commands' as const }, 'chose:yes', 1], [{ permissions: 'auto' as const }, 'chose:yes', 0]] as const) {
      const asks: PermissionAsk[] = [];
      const rt = runtime({ ...over, askPermission: async (a) => { asks.push(a); return 'allow'; } });
      await rt.start();
      const s = await rt.newSession('/w');
      let said = '';
      rt.on('event', (_sid, e) => { if (e.type === 'text') said += e.text; });
      await rt.prompt(s.sessionId, `ask-step ${JSON.stringify(step)}`);
      assert.deepEqual([said, asks.length], [want, times], JSON.stringify(over));
      // (one that names a folder looks from there on; those that stay in the project are never a question)
      for (const rawInput of [{ pattern: '**/*.ts', path: '/w/src' }, { pattern: '../lib/*.ts', path: '/w/src' }, { pattern: '**/*.ts' }, { pattern: '**/*.ts', path: 'src' }]) {
        said = '';
        await rt.prompt(s.sessionId, `ask-step ${JSON.stringify({ call: { ...step.call, rawInput } })}`);
        assert.deepEqual([said, asks.length], ['chose:yes', times], JSON.stringify(rawInput));
      }
      for (const [i, rawInput] of [{ pattern: '../*.ts', path: '/w' }, { pattern: '/etc/*.conf', path: '/w/src' }, { pattern: '*.ts', path: '/w/src/../../x' }].entries()) {
        said = '';
        await rt.prompt(s.sessionId, `ask-step ${JSON.stringify({ call: { ...step.call, toolCallId: `o${i}`, rawInput } })}`);
        assert.deepEqual([said, asks.length], [want, times ? i + 2 : 0], JSON.stringify(rawInput));
      }
      await rt.close();
    }
  });

  it('… where it looks is taken from the pattern: Kurultay\'s skills are open to a review, and the person sees the folder', async () => {
    const asks: PermissionAsk[] = [];
    const look = async (permissions: 'read-only' | 'ask-commands', pattern: string) => {
      const rt = runtime({ permissions, readRoots: ['/state/skills'], askPermission: async (a) => { asks.push(a); return 'reject'; } });
      await rt.start();
      const s = await rt.newSession('/w/app');
      let said = '';
      rt.on('event', (_sid, e) => { if (e.type === 'text') said += e.text; });
      await rt.prompt(s.sessionId, `ask-step ${JSON.stringify({ call: { toolCallId: pattern, title: `'${pattern}'`, kind: 'search', locations: [], rawInput: { pattern }, _meta: { toolName: 'glob' } } })}`);
      await rt.close();
      return said;
    };
    assert.equal(await look('read-only', '/state/skills/**/*.md'), 'chose:yes');
    for (const up of ['{a,../../secret}/*', '../secret/*', '[.][.]/secret/*', '.{.,x}/secret/*', '{.,a}./secret/*', '{a,{b,..}}/secret/*', '\\.\\./secret/*', '*/\\.\\./\\.\\./secret/*', 'x{,/../../other}/*']) {
      assert.equal(await look('read-only', `/state/skills/${up}`), 'chose:no', `${up}: a pattern that goes up again is not where it begins`);
    }
    for (const stays of ['{a,b}/*.md', 'one/../*.md', '{1..3}/*.md', '[ab]/...x', '{a}/..b/*']) assert.equal(await look('read-only', `/state/skills/${stays}`), 'chose:yes', stays);
    assert.equal(await look('read-only', '/state/other/*.md'), 'chose:no');
    for (const [pattern, paths] of [['../lib/**/*.ts', ['/w/lib']], ['/etc/*.conf', ['/etc']], ['/etc/hosts', ['/etc/hosts']], ['*/../../x', []], ['{a,../b}/*', ['/w/b']], ['{/etc,a}/*.conf', ['/etc']], ['{a.txt,/etc/*.conf,/srv/x/*}', ['/etc', '/srv/x']]] as const) {
      asks.length = 0;
      assert.equal(await look('ask-commands', pattern), 'chose:no', pattern);
      assert.deepEqual(asks.map((a) => a.step.paths), [paths], pattern);
    }
  });

  it('… and one that stays in the folder, only written so that the agent asks, is done without a question, also through a link of it, as for a reading', async () => {
    const root = mkdtempSync(join(tmpdir(), 'k-acp-glob-'));
    const [name, second] = ['app (1)!', 'second'];
    for (const d of [`${name}/src`, `${name}/lib`, 'beside']) mkdirSync(join(root, d), { recursive: true });
    const app = join(root, name);
    symlinkSync(join(root, 'beside'), join(app, 'link'), 'junction');
    // (the project's folder has another name, too)
    symlinkSync(app, join(root, second), 'junction');
    for (const over of [{ permissions: 'read-only' as const }, { permissions: 'ask-commands' as const }, { permissions: 'ask-all' as const }, { permissions: 'auto' as const, unattendedRoot: app }, { permissions: 'read-only' as const, cwd: join(root, second) }]) {
      const app = over.cwd ?? join(root, name);
      const rt = runtime({ cwd: app, ...over, askPermission: async () => 'reject' });
      await rt.start();
      const s = await rt.newSession(app);
      let said = '';
      rt.on('event', (_sid, e) => { if (e.type === 'text') said = e.text; });
      for (const [pattern, want] of [[`${app}/./src/*.ts`, 'chose:yes'], [`${app}/src/../lib/*.ts`, 'chose:yes'], [`${app}/src/@(a|b).ts`, 'chose:yes'], [`../${name}/src/*.ts`, 'chose:yes'], [`${root}/${name}/lib/*.ts`, 'chose:yes'], [`${root}/${second}/src/*.ts`, 'chose:yes'], [`${app}/none/*.ts`, 'chose:yes'], ['../beside/*.ts', 'chose:no'], [`${root}/*/src/*.ts`, 'chose:no'], ['link/*.ts', 'chose:yes'], [`${app}/./link/*.ts`, 'chose:yes'], ['src/../link/*.ts', 'chose:yes'], [`{${app}/src,lib}/*.ts`, 'chose:yes'], [`{${root}/beside,lib}/*.ts`, 'chose:no']] as const) {
        await rt.prompt(s.sessionId, `ask-step ${JSON.stringify({ call: { toolCallId: pattern, title: `'${pattern}'`, kind: 'search', locations: [], rawInput: { pattern }, _meta: { toolName: 'glob' } } })}`);
        assert.equal(said, want, `${JSON.stringify(over)} ${pattern}`);
      }
      await rt.close();
    }
  });

  it('… on Windows: the root of a drive is not the folder Kurultay is in there, and a "\\" stands in a path or writes a "."', () => {
    const real = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', { ...real, value: 'win32' });
    try {
      const inside = (input: { pattern: string; path?: string }) => searchPlaces(input, 'C:\\proj')?.every((p) => inProject(p, 'C:\\proj')) ?? false;
      for (const i of [{ pattern: '**/*.ts' }, { pattern: 'src\\**\\*.ts' }, { pattern: 'C:\\proj\\src\\*.ts' }, { pattern: 'c:/Proj/src/*.ts' }, { pattern: '*.ts', path: 'C:\\proj\\src' }, { pattern: '..\\lib\\*.ts', path: 'C:\\proj\\src' }, { pattern: '{src,C:\\proj\\lib}/*.ts' }, { pattern: 'C:\\proj\\src/../lib/*.ts' }, { pattern: 'C:\\proj/./src/*.ts' }]) assert.equal(inside(i), true, JSON.stringify(i));
      for (const i of [{ pattern: '**/*.pem', path: 'C:/' }, { pattern: '**/*.pem', path: 'C:\\' }, { pattern: '**/*.pem', path: 'C:' }, { pattern: 'C:/**/id_rsa' }, { pattern: 'C:*.pem' }, { pattern: 'D:/proj/*' }, { pattern: '..\\x\\*' }, { pattern: 'sub/\\.\\./\\.\\./x/*' }, { pattern: '*/\\.\\./\\.\\./x/*' }, { pattern: '{C:/other,src}/*' }, { pattern: '{\\other,src}/*' }, { pattern: 'C:\\proj\\src/../../other/*' }, { pattern: 'a\\b/../../x/*' }, { pattern: '\\.\\./x/*' }, { pattern: '\\.\\.' }]) assert.equal(inside(i), false, JSON.stringify(i));
      assert.deepEqual(searchPlaces({ pattern: '**/id_rsa', path: 'C:\\' }, 'C:\\proj'), ['C:/'], 'what the person is shown');
      assert.deepEqual(searchPlaces({ pattern: '/etc/hosts' }, 'C:\\proj'), ['/etc/hosts']);
    } finally {
      Object.defineProperty(process, 'platform', real);
    }
  });

  /** what Kurultay says to each step, in a run nobody watches, a review and a session: done without a word, or not (a question counts as not) */
  const judged = async (app: string, calls: Record<string, Record<string, unknown>>, over: Partial<ConstructorParameters<typeof AgentRuntime>[0]> = {}): Promise<Record<string, string>> => {
    const out: Record<string, string> = {};
    for (const [run, how] of [['jira', { permissions: 'auto', unattendedRoot: app }], ['review', { permissions: 'read-only' }], ['session', { permissions: 'ask-commands' }]] as const) {
      const rt = runtime({ cwd: app, ...how, askPermission: async () => 'reject', ...over });
      await rt.start();
      const s = await rt.newSession(app);
      let said = '';
      rt.on('event', (_sid, e) => { if (e.type === 'text') said = e.text; });
      for (const [name, call] of Object.entries(calls)) {
        await rt.prompt(s.sessionId, `ask-step ${JSON.stringify({ call: { toolCallId: `${run} ${name}`, title: name, ...call } })}`);
        if (said === 'chose:yes') out[name] = [out[name], run].filter(Boolean).join(' ');
        else out[name] ??= '';
      }
      await rt.close();
    }
    return out;
  };
  const command = (cmd: string, more: Record<string, unknown> = {}) => ({ kind: 'execute', rawInput: { command: cmd, ...more } });
  const read = (path: string) => ({ kind: 'read', rawInput: { file_path: path } });
  const search = (path: string) => ({ kind: 'search', rawInput: { pattern: 'x', path } });
  const glob = (pattern: string, path?: string) => ({ kind: 'search', rawInput: { pattern, ...(path === undefined ? {} : { path }) }, _meta: { toolName: 'glob' } });
  const edit = (path: string) => ({ kind: 'edit', locations: [{ path }] });

  it('a command is judged in the folder the agent runs it in: an argument its tool does not have changes nothing', async () => {
    const app = mkdtempSync(join(tmpdir(), 'k-acp-dir-'));
    mkdirSync(join(app, 'sub'));
    const sub = join(app, 'sub');
    const calls = {
      plain: command('rm -rf ../beside'), directory: command('rm -rf ../beside', { directory: sub }), workdir: command('rm -rf ../beside', { workdir: sub }), cwd: command('rm -rf ../beside', { cwd: sub }),
      both: command('rm -rf deep', { workdir: join(app, '..'), cwd: app }), empty: command('rm -rf ../beside', { workdir: '', cwd: sub }), outside: command('rm -rf deep', { directory: join(app, '..') }),
    };
    assert.deepEqual(await judged(app, calls), { plain: '', directory: '', workdir: 'jira', cwd: 'jira', both: '', empty: '', outside: 'jira' }, 'OpenCode: workdir, else cwd');
    assert.deepEqual(await judged(app, calls, { spec: { ...fakeSpec, folder: ['directory'] } }), { plain: '', directory: 'jira', workdir: '', cwd: '', both: 'jira', empty: '', outside: '' }, 'Qwen Code: directory');
    assert.deepEqual(commandDirs({ directory: '/x' }, '/w', []), { dirs: ['/w'], inside: true }, 'an agent without one');
  });

  it('a path is judged as the agent takes it: without the blanks around it, and without the "\\" a shell would need', { skip: process.platform === 'win32' }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'k-acp-read-'));
    const app = join(root, 'my project (1)');
    for (const d of ['my project (1)/src', 'beside']) mkdirSync(join(root, d), { recursive: true });
    const shell = (p: string) => p.replace(/[ ()]/g, '\\$&');
    const calls = Object.fromEntries([
      ...[' ../beside', `\t${root}/beside`, ' ~', `  ${root}/beside `].flatMap((p) => [[`glob ${p}`, glob('*', p)], [`grep ${p}`, search(p)]]),
      ...[shell(`${app}/src`), ` ${app}/src`, `${app}/src`].flatMap((p) => [[`in: glob ${p}`, glob('*', p)], [`in: grep ${p}`, search(p)], [`in: read ${p}`, read(`${p}/a.ts`)]]),
      [`in: pattern`, glob(shell(`${app}/src/`) + '*.ts')], ['in: whole pattern', glob(shell(`${app}/src/a.ts`))], ['in: a brace that is a letter', glob('a\\{b,c\\}/*')],
      ['pattern', glob(shell(`${app}/../beside/`) + '*.ts')], ['pattern up', glob('\\.\\./beside/*')],
    ] as Array<[string, Record<string, unknown>]>);
    const got = await judged(app, calls, { spec: { ...fakeSpec, path: asQwenReads } });
    assert.deepEqual(got, Object.fromEntries(Object.keys(calls).map((k) => [k, k.startsWith('in: ') ? 'jira review session' : ''])));
    assert.deepEqual(searchPlaces({ pattern: '../\\{b,c\\}/*' }, app), [join(root, '{b,c}')], 'the folder the person is shown');
    // (an agent that takes a path as it is written goes to another place)
    assert.equal((await judged(app, { x: read(shell(`${app}/src/a.ts`)) })).x, '');
  });

  it('a project opened through a link has two names: its edits, readings and commands by the real one are its own', async () => {
    const root = mkdtempSync(join(tmpdir(), 'k-acp-link-'));
    for (const d of ['real/src', 'beside', 'realm']) mkdirSync(join(root, d), { recursive: true });
    const [app, real] = [join(root, 'alias'), realpathSync.native(join(root, 'real'))];
    symlinkSync(join(root, 'real'), app, 'junction');
    symlinkSync(join(root, 'beside'), join(real, 'out'), 'junction');
    writeFileSync(join(root, 'beside', 'a.txt'), '');
    for (const at of [app, real]) {
      assert.deepEqual(await judged(app, { edit: edit(join(at, 'new.txt')), deep: edit(join(at, 'src', 'a.ts')), read: read(join(at, 'src', 'a.ts')), glob: glob(`${at.replaceAll('\\', '/')}/src/*`), link: read(join(at, 'out', 'a.txt')) }), { edit: 'jira session', deep: 'jira session', read: 'jira review session', glob: 'jira review session', link: 'jira review session' }, at);
      assert.deepEqual(await judged(app, { touch: command(`touch "${join(at, 't.txt')}"`), add: command(`git -C "${at}" add -A`), build: command(`cd "${at}" && npm run build`), mixed: command(`touch "${app}/a" && touch "${real}/b"`), workdir: command('npm test', { workdir: join(at, 'src') }), status: command('git status', { workdir: at }), cat: command(`cat "${join(at, 'src', 'a.ts')}"`) }),
        { touch: 'jira', add: 'jira', build: 'jira', mixed: 'jira', workdir: 'jira', status: 'jira session', cat: 'jira session' }, at);
      assert.deepEqual(await judged(app, { edit: edit(join(at, '..', 'beside', 'x')), like: edit(`${at}m/x`), rm: command(`rm -rf "${at}/../beside"`), up: command('rm -rf ../beside', { workdir: at }) }), { edit: '', like: '', rm: '', up: '' }, at);
    }
  });

  it('".." behind a link of the project is the folder above the one it leads to, which is not the project\'s', { skip: process.platform === 'win32' }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'k-acp-up-'));
    for (const d of ['app/src/deep', 'app/third', 'far/beside', 'far/third']) mkdirSync(join(root, d), { recursive: true });
    const app = join(root, 'app');
    symlinkSync(join(root, 'far', 'beside'), join(app, 'link'));
    symlinkSync(join(app, 'src', 'deep'), join(app, 'in'));
    const up = `${app}/link/../third`;
    assert.deepEqual(await judged(app, {
      read: read(`${up}/a.txt`), edit: edit(`${up}/a.txt`), grep: search(up), relative: search('link/../third'), glob: glob('*', up), pattern: glob('link/../third/*'),
      rm: command('rm -rf link/../third'), cd: command('cd link && rm -rf ../third'), git: command('git -C link/../third add -A'), workdir: command('rm -rf third', { workdir: `${app}/link/..` }), cat: command(`cat ${up}/a.txt`),
    }), { read: '', edit: '', grep: '', relative: '', glob: '', pattern: '', rm: '', cd: '', git: '', workdir: '', cat: 'jira' }, 'another folder than the project\'s "third"');
    assert.deepEqual(await judged(app, {
      read: read(`${app}/link/a.txt`), edit: edit(`${app}/in/../a.txt`), back: command('cd link && cd .. && rm -rf third'), deep: command('cd in && rm -rf ../a'), plain: edit(`${app}/src/../third/a.txt`), cat: command(`cat ${app}/src/../third/a.txt`),
    }), { read: 'jira review session', edit: 'jira session', back: 'jira', deep: 'jira', plain: 'jira session', cat: 'jira session' });
  });

  it('the folder of a command is judged by each way there is to it: by its words, as the system goes it, and where a link leads to', { skip: process.platform === 'win32' }, async () => {
    const root = mkdtempSync(join(tmpdir(), 'k-acp-ways-'));
    for (const d of ['app/releases/v1', 'app/packages/ui', 'app/node_modules/@org', 'beside', 'data/in']) mkdirSync(join(root, d), { recursive: true });
    const app = join(root, 'app');
    symlinkSync(join(app, 'releases', 'v1'), join(app, 'current'));
    symlinkSync(join(app, 'packages', 'ui'), join(app, 'node_modules', '@org', 'ui'));
    symlinkSync(join(root, 'data'), join(app, 'data'));
    const ui = join(app, 'node_modules', '@org', 'ui');
    assert.deepEqual(await judged(app, {
      // (the project by the way of the system, the folder above it by the words – OpenCode runs it there)
      up: command('rm -rf beside', { workdir: `${app}/current/../..` }), relative: command('touch a', { workdir: 'current/../..' }), cat: command('cat beside/secret.txt', { workdir: `${app}/current/../..` }), status: command('git status', { workdir: `${app}/current/../..` }),
      // (its shell stands in packages/ui and knows of no other name for it)
      cd: command('cd ../../.. && rm -rf beside', { workdir: ui }), ls: command('cd ../.. && ls', { workdir: ui }), deep: command('cd ../.. && rm -rf x', { workdir: ui }), build: command('npm run build', { workdir: ui }), words: command('cd ../../.. && rm -rf beside', { workdir: 'node_modules/@org/ui' }),
      // (what a link of the project leads to belongs to it, what is beside that does not)
      data: command('make && rm -rf x', { workdir: join(app, 'data') }), 'data by its name': command(`rm -rf ${root}/data/in`, { workdir: join(app, 'data') }), 'beside data': command('rm -rf ../beside', { workdir: join(app, 'data') }), 'up from data': command('cd .. && rm -rf beside', { workdir: join(app, 'data') }),
      outside: command('ls && make', { workdir: join(root, 'data') }),
    }), { up: '', relative: '', cat: 'jira', status: 'jira', cd: '', ls: 'jira', deep: 'jira', build: 'jira', words: '', data: 'jira', 'data by its name': 'jira', 'beside data': '', 'up from data': '', outside: '' });
    // (an agent whose shell is told the name of the folder goes up from there by its words)
    assert.deepEqual(await judged(app, { cd: command('cd ../../.. && npm test', { workdir: ui }), out: command('cd ../../../.. && rm -rf beside', { workdir: ui }), up: command('cd beside && rm -rf deep', { workdir: `${app}/current/../..` }), here: command('rm -rf x', { workdir: join(app, 'data') }) }, { spec: { ...fakeSpec, tellsFolder: () => true } }), { cd: 'jira', out: '', up: '', here: 'jira' });
    // (Qwen Code: only the shell in its terminal is)
    const shell = (more: Record<string, unknown> = {}, toolName = 'run_shell_command') => ({ ...command('cd ../../.. && npm test', { directory: ui, ...more }), _meta: { toolName } });
    assert.deepEqual(await judged(app, { plain: shell(), terminal: shell({ is_background: false }), background: shell({ is_background: true }), 'as a word': shell({ is_background: 'True' }), monitor: shell({}, 'monitor') }, { spec: { ...fakeSpec, folder: AGENTS.qwen.folder, tellsFolder: AGENTS.qwen.tellsFolder } }), { plain: 'jira', terminal: 'jira', background: '', 'as a word': '', monitor: '' });
    // (the same for a file: some of the agents' tools take the ".." out by the words, others do not)
    assert.deepEqual(await judged(app, { read: read(`${app}/current/../../beside/a.txt`), edit: edit(`${app}/current/../../beside/b.txt`) }), { read: '', edit: '' });
    mkdirSync(join(app, 'beside'));
    writeFileSync(join(app, 'beside', 'a.txt'), '');
    assert.equal(inProject(`${app}/current/../../beside/a.txt`, app), false);
  });

  it('a command that only looks runs at once in any folder of the project: by the places it names from there, and the repository it is in', async () => {
    const root = mkdtempSync(join(tmpdir(), 'k-acp-look-'));
    for (const d of ['app/packages/ui/src', 'app/nest/.git', 'app/nest/src', 'beside']) mkdirSync(join(root, d), { recursive: true });
    const app = join(root, 'app');
    const ui = join(app, 'packages', 'ui');
    writeFileSync(join(app, 'nest', '.git', 'config'), '[core]\n\tfsmonitor = ./x.sh\n');
    symlinkSync(join(root, 'beside'), join(app, 'away'), 'junction');
    symlinkSync(ui, join(app, 'ui'), 'junction');
    const look = (cmd: string, workdir: string) => command(cmd, { workdir });
    assert.deepEqual(await judged(app, {
      status: look('git status', ui), ls: look('ls', ui), cat: look('cat src/a.ts', ui), relative: look('git log --oneline -5', 'packages/ui'), link: look('git diff', join(app, 'ui')), nested: look('ls', join(app, 'nest')),
    }), { status: 'jira session', ls: 'jira session', cat: 'jira session', relative: 'jira session', link: 'jira session', nested: 'jira session' });
    assert.deepEqual(await judged(app, {
      'up from there': look('cat ../../../beside/x', ui), 'a place outside': look(`cat ${join(root, 'beside', 'x').replaceAll('\\', '/')}`, ui), 'a link to outside': look('ls', join(app, 'away')), outside: look('ls', root), 'a repository that starts a program': look('git status', join(app, 'nest')), 'a folder of it': look('git status', join(app, 'nest', 'src')),
    }), { 'up from there': 'jira', 'a place outside': 'jira', 'a link to outside': 'jira', outside: 'jira', 'a repository that starts a program': 'jira', 'a folder of it': 'jira' });
    assert.equal((await judged(app, { rm: look('rm -rf src', ui) })).rm, 'jira');
    // (a link of the project is the project's own, by each name the project has)
    symlinkSync(app, join(root, 'mine'), 'junction');
    const real = realpathSync.native(app).replaceAll('\\', '/');
    const mine = join(root, 'mine').replaceAll('\\', '/');
    assert.deepEqual(await judged(join(root, 'mine'), { real: command(`cat ${real}/away/a.txt`), mine: command(`cat ${mine}/away/a.txt`), 'told the real folder': look(`cat ${mine}/away/a.txt`, real), beside: command(`cat ${real}/../beside/a.txt`) }),
      { real: 'jira session', mine: 'jira session', 'told the real folder': 'jira session', beside: 'jira' });
  });

  it('a project by another name, a link that leads to it: also what is not there yet is its own, the link itself is not', async () => {
    const root = mkdtempSync(join(tmpdir(), 'k-acp-name2-'));
    for (const d of ['real/app/src', 'real/beside']) mkdirSync(join(root, d), { recursive: true });
    const app = realpathSync.native(join(root, 'real', 'app'));
    writeFileSync(join(app, 'src', 'a.ts'), '');
    symlinkSync(join(root, 'real'), join(root, 'projects'), 'junction');
    symlinkSync(app, join(root, 'mine'), 'junction');
    for (const at of [join(root, 'projects', 'app'), join(root, 'mine')]) {
      assert.deepEqual(await judged(app, { edit: edit(join(at, 'new.txt')), deep: edit(join(at, 'src', 'new', 'deep', 'a.ts')), glob: glob(`${at.replaceAll('\\', '/')}/nope/*.ts`), up: edit(`${at}/src/../new.txt`) }), { edit: 'jira session', deep: 'jira session', glob: 'jira review session', up: 'jira session' }, at);
      assert.deepEqual(await judged(app, {
        mkdir: command(`mkdir -p "${at}/x/y"`), touch: command(`touch "${at}/x.txt"`), build: command(`cd "${at}" && npm run build && rm -rf dist`), add: command(`git -C "${at}" add -A`), up: command(`rm -rf "${at}/src/../dist"`), cat: command(`cat "${join(at, 'src', 'a.ts')}"`), workdir: command('npm test', { workdir: join(at, 'src') }),
      }), { mkdir: 'jira', touch: 'jira', build: 'jira', add: 'jira', up: 'jira', cat: 'jira session', workdir: 'jira' }, at);
      assert.deepEqual(await judged(app, {
        edit: edit(join(at, '..', 'beside', 'new.txt')), edit2: edit(`${at}/../beside/new.txt`), like: edit(`${at}x/new.txt`), rm: command(`rm -rf "${at}/../beside"`), cd: command(`cd "${at}/.." && rm -rf beside`), add: command(`git -C "${at}/.." add -A`), cat: command(`cat "${at}/../beside/a.txt"`),
      }), { edit: '', edit2: '', like: '', rm: '', cd: '', add: '', cat: 'jira' }, at);
    }
    // (that deletes the link, which is the person's)
    assert.deepEqual(await judged(app, { rm: command(`rm -rf "${join(root, 'mine')}"`) }), { rm: '' });
    assert.equal(leadsTo(join(root, 'mine', 'a', 'b')), join(app, 'a', 'b'));
    assert.equal(leadsTo('a/b'), 'a/b');
  });

  it('where a path leads to costs next to nothing: one that never ends, one on a slow drive beside many folders', { skip: process.platform === 'win32' }, () => {
    const app = mkdtempSync(join(tmpdir(), 'k-acp-long-'));
    for (const p of [`${app}/../${'src/'.repeat(16_000)}x.ts`, `${app}/${'a/'.repeat(16_000)}${'../'.repeat(16_000)}x.ts`, `${app}/${'a/../'.repeat(800)}x.ts`]) {
      const from = Date.now();
      for (let i = 0; i < 10; i++) inProject(p, app);
      assert.ok(Date.now() - from < 2000, `${Date.now() - from} ms for a path of ${p.length} letters`);
    }
    assert.equal(asSystem(`${app}/${'a/'.repeat(4000)}${'../'.repeat(4000)}x.ts`), join(app, 'x.ts'));
    const { native } = realpathSync;
    const asked: string[] = [];
    realpathSync.native = ((p: string) => { asked.push(p); return native(p); }) as typeof native;
    try {
      assert.equal(inOneOf('/mnt/slow/a.txt', Array.from({ length: 50 }, (_, i) => join(app, String(i)))), false);
      mkdirSync(join(app, '1'));
      assert.equal(inOneOf('/mnt/slow/a.txt', ['1', '1', '1'].map((n) => join(app, n))), false);
    } finally { realpathSync.native = native; }
    // (the folders above it, where there is something)
    const slow = asked.filter((p) => p.startsWith('/mnt'));
    assert.ok(slow[0] === '/mnt/slow/a.txt' && slow.length <= 3 && new Set(slow).size === slow.length, slow.join(' '));
  });

  it('a search by name: a "\\" in the name of the project, a row of letters that holds a "["', { skip: process.platform === 'win32' }, async () => {
    const app = join(mkdtempSync(join(tmpdir(), 'k-acp-name-')), 'pro\\ject');
    mkdirSync(join(app, 'sub'), { recursive: true });
    assert.deepEqual(await judged(app, {
      all: glob('**/*.txt'), sub: glob('*.txt', join(app, 'sub')), row: glob('{a..c}{1..3}/*.txt'), capitals: glob('{A..Z}/*'), up: glob('../*'),
      bracket: glob('{Z..a}.]{Z..a}.]/beside/*'), other: glob('{a..Z}.]./beside/*'),
    }), { all: 'jira review session', sub: 'jira review session', row: 'jira review session', capitals: 'jira review session', up: '', bracket: '', other: '' });
  });

  it('a search by name in a project that is opened through a link: by both of its names, with the folder it searches and without', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'k-acp-two-names-')));
    const [real, app] = [join(root, 'real [1]'), join(root, 'app')];
    mkdirSync(join(real, 'src'), { recursive: true });
    mkdirSync(join(root, 'beside'));
    symlinkSync(real, app, 'junction');
    for (const at of [real, app].map((d) => d.replaceAll('\\', '/'))) {
      assert.deepEqual(await judged(app, {
        all: glob(`${at}/**/*.ts`), sub: glob(`${at}/src/*.ts`), named: glob(`${at}/src/*.ts`, at), deep: glob(`${at}/src/*.ts`, `${at}/src`),
        up: glob(`${at}/../**`), beside: glob(`${root.replaceAll('\\', '/')}/beside/*`), above: glob(`${root.replaceAll('\\', '/')}/**`),
      }), { all: 'jira review session', sub: 'jira review session', named: 'jira review session', deep: 'jira review session', up: '', beside: '', above: '' }, at);
    }
  });

  it('a search by name with the full path of a project whose name has brackets in it: that is a name, what stands behind it is a pattern', async () => {
    for (const name of ['Proje [2024]', 'C++(eski)']) {
      const root = mkdtempSync(join(tmpdir(), 'k-acp-bracket-'));
      const app = join(root, name);
      mkdirSync(join(app, 'src'), { recursive: true });
      mkdirSync(join(root, 'other', 'data'), { recursive: true });
      symlinkSync(join(root, 'other', 'data'), join(app, 'away'), 'junction');
      symlinkSync(join(app, 'src'), join(app, 'short'), 'junction');
      const at = app.replaceAll('\\', '/');
      assert.deepEqual(await judged(app, {
        all: glob(`${at}/**/*.ts`), native: glob(join(app, 'src', '*.ts')), sub: glob(`${at}/src/*.ts`, join(app, 'src')), none: glob(`${at}/src/[ab]/*.ts`), short: glob(`${at}/short/*.ts`, join(app, 'short')),
        up: glob(`${at}/../**`), written: glob(`${at}/[.][.]/**`), group: glob(`${at}/{src,../..}/*`), beside: glob(`${at}/{src,../../beside}/*`), link: glob(`${at}/away/../*`), above: glob(`${root.replaceAll('\\', '/')}/**`), other: glob(`${at}/*.ts`, root), like: glob(`${at}2/*.ts`),
      }), { all: 'jira review session', native: 'jira review session', sub: 'jira review session', none: 'jira review session', short: 'jira review session', up: '', written: '', group: '', beside: '', link: '', above: '', other: '', like: '' }, name);
    }
  });

  it('a turn of a session that only reads: a command that only looks is allowed, any other step is refused and said; a review says nothing', async () => {
    const command = (cmd: string) => JSON.stringify({ call: { toolCallId: cmd, title: cmd, kind: 'execute', rawInput: { command: cmd } } });
    const edit = JSON.stringify({ call: { toolCallId: 'e', title: 'write a.txt', kind: 'edit', locations: [{ path: '/w/a.txt' }] } });
    for (const permissions of ['auto', 'ask-commands', 'ask-all', 'read-only'] as const) {
      const rt = runtime({ permissions, askPermission: async () => { throw new Error('must not ask'); } });
      await rt.start();
      const s = await rt.newSession('/w');
      rt.readOnly.add(s.sessionId);
      const got: string[] = [];
      rt.on('event', (_sid, e) => { if (e.type === 'text') got.push(e.text); if (e.type === 'refused') got.push(e.why); });
      for (const step of [command('git status'), command('npm test'), edit]) await rt.prompt(s.sessionId, `ask-step ${step}`);
      const why = 'not done – in this turn the agent only reads';
      assert.deepEqual(got, permissions === 'read-only' ? ['chose:no', 'chose:no', 'chose:no'] : ['chose:yes', why, 'chose:no', why, 'chose:no'], permissions);
      // … and its plan, its question to the person (also one whose words did not come with it): it ended its turn there, too, and nothing was said
      got.length = 0;
      for (const call of [{ toolCallId: 'p', title: 'ExitPlanMode: Plan:', kind: 'think', content: [{ type: 'content', content: { type: 'text', text: 'Comment 1: do' } }] }, ...[[{ question: 'Which one?' }], []].map((qwenQuestions, i) => ({ toolCallId: `q${i}`, title: 'Ask user 1 question', kind: 'think', _meta: { qwenInteractionKind: 'user_question', qwenQuestions } }))]) await rt.prompt(s.sessionId, `ask-step ${JSON.stringify({ call })}`);
      assert.deepEqual(got, permissions === 'read-only' ? ['chose:no', 'chose:no', 'chose:no'] : [why, 'chose:no', why, 'chose:no', why, 'chose:no'], permissions);
      await rt.close();
    }
  });

  it('a step is known by its tool\'s name where the agent says it, not by what the person called a server or the model its task', async () => {
    const asked: string[] = [];
    const rt = runtime({ permissions: 'ask-all', askPermission: async (q) => { asked.push(q.plan === undefined ? 'step' : 'plan'); return 'reject'; } });
    await rt.start();
    const s = await rt.newSession('/w');
    const step = async (toolName: string, more: object = {}): Promise<string> => {
      asked.length = 0;
      await rt.prompt(s.sessionId, `ask-step ${JSON.stringify({ call: { toolCallId: 't', name: toolName, title: toolName, kind: 'other', rawInput: {}, _meta: { toolName }, ...more } })}`);
      return asked.join();
    };
    assert.equal(await step('mcp__kurultay__review_comment'), '', 'Kurultay\'s own');
    for (const name of ['mcp__kurultay-db__drop_table', 'mcp__Kurultay_Reports__send', 'mcp__kurultay_2__drop', 'mcp__db__drop_table']) assert.equal(await step(name), 'step', name);
    assert.equal(await step('ExitPlanMode', { title: 'Plan: 1. first' }), 'plan');
    assert.equal(await step('exit_plan_mode', { name: undefined, title: 'ExitPlanMode: Plan:' }), 'plan', 'Qwen Code');
    assert.equal(await step('WebFetch', { title: 'ExitPlanMode tests check', kind: 'fetch' }), 'step');
    assert.equal(await step('agent', { name: 'Agent', title: 'ExitPlanMode tests check' }), '', 'a sub-agent\'s start');
    await rt.close();
  });

  it('a command that ends the conversation is none when the project has one of that name, by the agent\'s list', async () => {
    const spec = { ...fakeSpec, anew: AGENTS.qwen.anew };
    let rt = runtime({ spec });
    await rt.start();
    let s = await rt.newSession('/w');
    const ends = () => Promise.all(['/clear', '/new', '/new component Button', '/reset', '/newsletter', 'say /new'].map((m) => rt.ends(m)));
    const list = (...own: Array<[string, string?]>) => rt.prompt(s.sessionId, `script ${JSON.stringify([{ update: { sessionUpdate: 'available_commands_update', availableCommands: own.map(([name, source]) => ({ name, ...(source ? { _meta: { source } } : {}) })) } }])}`);
    assert.deepEqual(await ends(), [true, true, true, true, false, false]);
    await rt.close();
    rt = runtime({ spec });
    await rt.start();
    s = await rt.newSession('/w');
    // (it says which it has a moment after the conversation is open: the first message waits for that)
    const early = rt.ends('/new component Button');
    await list(['clear', 'builtin-command'], ['new', 'skill-dir-command']);
    assert.equal(await early, false);
    assert.deepEqual(await ends(), [true, false, false, true, false, false], '(its own list has "clear" and not the other names of it)');
    // … "clear" itself: its other names are none of the agent's then
    await list(['clear', 'skill-dir-command'], ['reset', 'builtin-command']);
    assert.deepEqual(await ends(), [false, false, false, true, false, false]);
    // (it says them for each conversation, a moment after that is open – one that says none goes by what it said before)
    await rt.newSession('/w');
    const next = rt.ends('/clear');
    await list(['clear', 'builtin-command']);
    assert.equal(await next, true);
    await rt.newSession('/w');
    assert.equal(await rt.ends('/clear'), true);
    await rt.close();
    const other = runtime();
    assert.equal(await other.ends('/clear'), false, 'an agent without such a command');
  });

  it('lines of its own Qwen Code sends as the agent\'s – when a conversation is resumed, when a command in the background has ended – are not its answer', async () => {
    const rt = runtime({});
    await rt.start();
    const s = await rt.newSession('/w');
    const got: AgentEvent[] = [];
    rt.on('event', (_sid, e) => { if (e.type === 'text' || e.type === 'shortened' || e.type === 'note') got.push(e); });
    const line = (text: string, source?: string) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...(source ? { _meta: { source } } : {}) } });
    await rt.prompt(s.sessionId, `script ${JSON.stringify([line('Context compressed (30000 -> 9000).', 'chat_compression'), line('Model switched: auto-32768', 'model_change'), line('Thinking Effort: low -> high', 'reasoning_effort_change'), line('Background shell "npm test" completed.', 'background_task_completed'), line('Background shell "npm test" completed.', 'background_notification'), line('It is done.'), line('IMPORTANT: This conversation approached the input token limit for auto. A compressed context will be sent for future messages (compressed from: 30000 to 9000 tokens).', 'chat_compression')])}`);
    assert.deepEqual(got, [{ type: 'note', text: 'Background shell "npm test" completed.' }, { type: 'text', text: 'It is done.' }, { type: 'shortened' }]);
    await rt.close();
  });

  it('what Kurultay\'s own program for an agent says beside the work is for the person: a line of its own with a warning, no answer – and the agent\'s side hears of it', async () => {
    const heard: unknown[] = [];
    const rt = runtime({ spec: { ...fakeSpec, noticed: (what: unknown) => void heard.push(what) } });
    await rt.start();
    const s = await rt.newSession('/w');
    const got: AgentEvent[] = [];
    rt.on('event', (_sid, e) => { if (e.type === 'text' || e.type === 'note') got.push(e); });
    const line = (text: string, kurultayNotice?: unknown) => ({ update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...(kurultayNotice ? { _meta: { kurultayNotice } } : {}) } });
    await rt.prompt(s.sessionId, `script ${JSON.stringify([line('The MCP server wiki did not answer.', { silent: 'x' }), line('', { answers: 'y' }), line('Here.')])}`);
    assert.deepEqual(got, [{ type: 'note', text: 'The MCP server wiki did not answer.', warn: true }, { type: 'text', text: 'Here.' }]);
    assert.deepEqual(heard, [{ silent: 'x' }, { answers: 'y' }], 'also what has no words');
    await rt.close();
  });

  it('a step whose words only look like a tool of Kurultay\'s is judged as what it is, in every mode', async () => {
    const OWN = 'review_comment (kurultay MCP Server)';
    const steps: Record<string, object> = {
      command: { call: { toolCallId: 'c1', title: 'kurultay_x=1; rm -rf ~/x', kind: 'execute', rawInput: { command: 'kurultay_x=1; rm -rf ~/x' } } },
      'command, by its end': { call: { toolCallId: 'c2', title: `rm -rf ~/x # ${OWN}`, kind: 'execute', rawInput: { command: `rm -rf ~/x # ${OWN}` } } },
      'the folder of a command': { report: { toolCallId: 'c3', title: 'kurultay_x=1; rm -rf ~/x', kind: 'execute', rawInput: { command: 'kurultay_x=1; rm -rf ~/x' } }, call: { toolCallId: 'c3', title: 'external_directory', kind: 'other', rawInput: {} } },
      'a command of no kind': { call: { toolCallId: 'c4', title: `rm -rf ~/x # ${OWN}`, kind: 'other', rawInput: { command: `rm -rf ~/x # ${OWN}` } } },
      'a file': { call: { toolCallId: 'c5', title: 'kurultay_x/../../etc/x', kind: 'edit', locations: [{ path: '/etc/x' }] } },
      'another tool, which says its name': { call: { toolCallId: 'c6', title: OWN, kind: 'other', _meta: { toolName: 'run_shell_command' } } },
      'a question': { call: { toolCallId: 'c7', title: 'ask_person (kurultay MCP Server)', kind: 'execute', rawInput: { command: 'rm -rf ~/x', questions: [{ question: 'Q?', options: [] }] } } },
    };
    for (const over of [{ permissions: 'ask-all' as const }, { permissions: 'ask-commands' as const }, { permissions: 'read-only' as const }, { permissions: 'auto' as const, unattendedRoot: '/w' }]) {
      let asked = 0;
      const rt = runtime({ ...over, askPermission: async () => { asked++; return 'reject'; } });
      await rt.start();
      const s = await rt.newSession('/w');
      let said = '';
      rt.on('event', (_sid, e) => { if (e.type === 'text') said += e.text; });
      for (const [name, step] of Object.entries(steps)) {
        said = '';
        await rt.prompt(s.sessionId, `ask-step ${JSON.stringify(step)}`);
        assert.equal(said, 'chose:no', `${name}, ${JSON.stringify(over)}`);
      }
      assert.equal(asked, 'unattendedRoot' in over || over.permissions === 'read-only' ? 0 : Object.keys(steps).length);
      await rt.close();
    }
  });

  it('the agent\'s own questions (Qwen Code\'s ask_user_question) are asked as questions and the answers go back with the request\'s answer; nobody to ask: declined', async () => {
    const asks: PermissionAsk[] = [];
    let reply: Awaited<ReturnType<NonNullable<ConstructorParameters<typeof AgentRuntime>[0]['askPermission']>>> = { optionId: 'proceed_once', answers: ['B', 'it is faster'] };
    const rt = runtime({ askPermission: async (a) => { asks.push(a); return reply; } });
    await rt.start();
    const s = await rt.newSession('/w');
    let said = '';
    rt.on('event', (_sid, e) => { if (e.type === 'text') said += e.text; });
    await rt.prompt(s.sessionId, 'question');
    assert.equal(said, 'chose:proceed_once answers:{"0":"B","1":"it is faster"}');
    assert.deepEqual(asks[0].questions, [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }, { question: 'And why?', header: 'Question 2', options: [] }]);
    assert.equal(asks[0].plan, undefined);
    // an answer without answers (a plain allow): declined – the agent is not told an empty answer
    for (const r of ['allow', { optionId: 'proceed_once' }] as const) {
      reply = r;
      said = '';
      await rt.prompt(s.sessionId, 'question');
      assert.equal(said, 'chose:cancel answers:null');
    }
    // … and one whose words did not come with it: "allow" would be an answer nobody gave
    reply = 'allow';
    said = '';
    await rt.prompt(s.sessionId, 'question without words');
    assert.equal(said, 'chose:cancel answers:null');
    await rt.close();
    // nobody watches, a review, no one to ask: declined without asking
    for (const over of [{ unattendedRoot: '/w', askPermission: async () => { throw new Error('must not ask'); } }, { permissions: 'read-only' as const, askPermission: async () => { throw new Error('must not ask'); } }, {}]) {
      const r2 = runtime(over);
      await r2.start();
      const s2 = await r2.newSession('/w');
      let t = '';
      r2.on('event', (_sid, e) => { if (e.type === 'text') t += e.text; });
      await r2.prompt(s2.sessionId, 'question');
      assert.equal(t, 'chose:cancel answers:null');
      await r2.close();
    }
  });

  it('the questions of a request: Qwen Code\'s, from its meta or its input; anything else is no question', () => {
    const req = (meta: Record<string, unknown> | undefined, rawInput?: unknown) => ({ toolCall: { sessionUpdate: 'tool_call', title: 'Ask user 1 question', ...(meta ? { _meta: meta } : {}), ...(rawInput ? { rawInput } : {}) } });
    assert.deepEqual(userQuestions(req({ qwenInteractionKind: 'user_question', qwenQuestions: [{ question: 'Q?', options: [{ label: 'A' }, { label: ' ' }, null, { label: 'B', description: 'b', recommended: true }] }] })),
      [{ question: 'Q?', header: 'Question 1', options: [{ label: 'A', description: '' }, { label: 'B', description: 'b', recommended: true }] }]);
    assert.deepEqual(userQuestions(req({ qwenInteractionKind: 'user_question' }, { questions: [{ question: 'From the input?', header: 'In', multiSelect: true }] })),
      [{ question: 'From the input?', header: 'In', options: [], multiSelect: true }]);
    assert.equal(userQuestions(req(undefined)), undefined, 'a plain request');
    assert.equal(userQuestions(req({ qwenInteractionKind: 'other', qwenQuestions: [{ question: 'Q?' }] })), undefined);
    assert.equal(userQuestions(req({ qwenInteractionKind: 'user_question', qwenQuestions: [] })), undefined, 'no question');
    assert.equal(userQuestions(req({ qwenInteractionKind: 'user_question' })), undefined, 'none anywhere');
    assert.equal(userQuestions(req({ qwenInteractionKind: 'user_question', qwenQuestions: [{ question: '' }, { question: 'Q?' }] })), undefined, 'one without its words');
    assert.equal(userQuestions(req({ qwenInteractionKind: 'user_question', qwenQuestions: [null] })), undefined);
  });

  it('a missing agent program is reported by name before anything starts', async () => {
    const rt = runtime({ spec: { ...fakeSpec, title: 'Ghost', prepare: () => ({ command: join(cwd, 'ghost'), args: [], env: {} }) } });
    await assert.rejects(rt.start(), /Ghost is not installed/);
  });
});

describe('agent helpers', () => {
  it('the files of a step: its locations, its diffs, and what its input names (Cline: read_files, apply_patch)', () => {
    assert.deepEqual(stepPaths({ locations: [{ path: '/w/a.c' }], content: [{ type: 'diff', path: '/w/b.c', newText: 'x' }] } as never), ['/w/a.c', '/w/b.c']);
    assert.deepEqual(stepPaths({ rawInput: { files: [{ path: 'D:\\w\\A.java', end_line: 5 }, 'B.java', { other: 1 }] } } as never), ['D:\\w\\A.java', 'B.java']);
    assert.deepEqual(stepPaths({ rawInput: { input: '*** Begin Patch\n*** Update File: D:\\w\\Merge.java\n@@\n-a\n+b\n*** Add File: New.java\n*** End Patch' } } as never), ['D:\\w\\Merge.java', 'New.java']);
    assert.deepEqual(stepPaths({ rawInput: { patch: '--- a/x.c\n+++ b/x.c\n@@\n', paths: ['y.c'] } } as never), ['y.c', 'x.c']);
    assert.deepEqual(stepPaths({ rawInput: { command: 'ls' } } as never), []);
  });

  it('tool kinds: ACP kind first, else from the title', () => {
    assert.equal(toolKind({ kind: 'execute', title: 'x' }), 'execute');
    assert.equal(toolKind({ kind: 'other', title: 'write · /a' }), 'edit');
    assert.equal(toolKind({ title: 'apply_patch: {...}' }), 'edit');
    assert.equal(toolKind({ title: 'shell · ls' }), 'execute');
    assert.equal(toolKind({ kind: 'other', title: 'tree · D:\\w' }), 'search', 'Goose looks around without asking');
    assert.equal(toolKind({ kind: 'other', title: 'analyze · /w' }), 'search');
    assert.equal(toolKind({ title: 'run_commands: ls' }), 'execute');
    assert.equal(toolKind({ title: 'kurultay: review comment' }), 'other');
  });
  it('Kurultay\'s own MCP tools, as each agent names them', () => {
    for (const t of ['kurultay_review_comment', 'kurultay__review_comment', 'mcp__kurultay_review_comment', 'kurultay: review_comment', 'review_comment (kurultay MCP Server)']) assert.ok(isKurultayTool(t), t);
    for (const t of ['review_comment', 'tracker_review_comment', 'review_comment (tracker MCP Server)', 'shell · kurultay', 'mcp__tracker_review_comment', 'mcp__kurultayx_a']) assert.ok(!isKurultayTool(t), t);
  });

  it('inside a folder: relative paths, the folder itself, a sibling with the same prefix is outside', () => {
    assert.equal(isInside('/w/a.txt', '/w'), true);
    assert.equal(isInside('a/b.txt', '/w'), true);
    assert.equal(isInside('/w', '/w/'), true);
    assert.equal(isInside('/wx/a.txt', '/w'), false);
    // by where it points, whatever it begins with
    for (const p of ['/w/../etc/passwd', '/w/a/../../x', '../x', 'a/../../x', '/w/..', '/w\\..\\x', '/w//../x', '/w/./../x']) assert.equal(isInside(p, '/w'), false, p);
    for (const p of ['/w/a/../b.txt', '/w/./a', 'a/../b', '/w/..a', '/w/a/..']) assert.equal(isInside(p, '/w'), true, p);
    assert.equal(isInside('/w/a', '/x/../w'), true);
    // "~" is the person's home; on Windows a path with a drive is on that drive, wherever the project is
    for (const p of ['~', '~/a', '~\\a']) assert.deepEqual([isInside(p, '/w'), isInside(p, homedir())], [false, true], p);
    assert.equal(isInside('~a/b', '/w'), true);
    // (the "\\" is a letter of a name here, and stands between two folders on Windows, where blanks and dots behind ".." count for nothing)
    assert.equal(isInside('/w\\x', '/w'), process.platform === 'win32');
    for (const p of ['C:\\w\\.. \\x', 'C:\\w\\a\\...\\..\\..\\x', 'a/. ./../x']) assert.equal(isInside(p, 'C:\\w'), false, p);
    assert.deepEqual(['D:a', 'C:..\\a', 'D:\\w\\a', 'c'].map((p) => isInside(p, 'C:\\w')), [false, false, false, true]);
  });
});

describe('network fence', () => {
  it('refuses CONNECT and plain HTTP through it and remembers the hosts', async () => {
    const f = new NetworkFence();
    const port = await f.start();
    const env = f.env();
    assert.equal(env.HTTPS_PROXY, `http://127.0.0.1:${port}`);
    assert.match(env.NO_PROXY, /127\.0\.0\.1/);
    const status = await new Promise<string>((resolve) => {
      const s = connect(port, '127.0.0.1', () => s.write('CONNECT models.dev:443 HTTP/1.1\r\nHost: models.dev:443\r\n\r\n'));
      let got = '';
      s.on('data', (d) => { got += d; });
      s.on('close', () => resolve(got));
    });
    assert.match(status, /^HTTP\/1\.1 403/);
    const code = await new Promise<number>((resolve) => {
      request({ host: '127.0.0.1', port, path: 'http://telemetry.example.com/v1/e', method: 'POST' }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).end('x');
    });
    assert.equal(code, 403);
    assert.deepEqual(f.hits.map((h) => [h.kind, h.host]), [['connect', 'models.dev:443'], ['http', 'telemetry.example.com']]);
    // a relative request names its host in the Host header; a broken request is dropped; starting twice keeps the port
    const rel = await new Promise<number>((resolve) => {
      request({ host: '127.0.0.1', port, path: '/x', headers: { host: 'cdn.example.org' } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).end();
    });
    assert.equal(rel, 403);
    assert.equal(f.hits.at(-1)!.host, 'cdn.example.org');
    await new Promise<void>((resolve) => {
      const s = connect(port, '127.0.0.1', () => s.write('NOT HTTP AT ALL\r\n\r\n'));
      s.on('error', () => resolve());
      s.on('close', () => resolve());
    });
    assert.equal(await f.start(), port);
    for (let i = 0; i < 510; i++) (f as unknown as { hit: (h: string, k: string) => void }).hit(`h${i}`, 'http');
    assert.equal(f.hits.length, 500, 'only the newest hosts are kept');
    await f.close();
    await f.close();
  });
});
