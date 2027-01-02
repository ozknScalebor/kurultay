import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CLAUDE_WAY, configDir, RUN_KEY, type ClaudeWay } from '../../src/agents/claude-settings.js';
import { claudeForget, clearLogs, hasConversation, keepSaid, saidIn } from '../../src/agents/claude-store.js';

/** The program between ACP and Claude Code as Kurultay starts it, its terminal, and what is kept of a conversation. */

const FAKE = fileURLToPath(new URL('../fake-claude.js', import.meta.url));
const BRIDGE = fileURLToPath(new URL('../../src/agents/claude-acp.js', import.meta.url));
type Json = Record<string, unknown>;
const ended: Array<() => void> = [];
afterEach(() => { for (const e of ended.splice(0)) e(); });
const put = (path: string, text: string): string => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); return path; };

function bridge(opts: { home?: string; way?: Partial<ClaudeWay>; env?: NodeJS.ProcessEnv; args?: string[] } = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-acp-')));
  const home = opts.home ?? join(dir, 'home');
  const cwd = join(dir, 'project');
  mkdirSync(cwd);
  const way: ClaudeWay = { bin: FAKE, home, url: 'http://127.0.0.1:9', permissions: 'ask-commands', unattended: false, models: [{ id: 'auto', context: 65_536, output: 8192 }, { id: 'm1', name: 'Model one', context: 32_768, output: 4096 }], ...opts.way };
  const p = spawn(process.execPath, [BRIDGE, ...(opts.args ?? [])], { cwd, env: { ...process.env, [CLAUDE_WAY]: JSON.stringify(way), [RUN_KEY]: 'run-key', ...opts.env }, stdio: ['pipe', 'pipe', 'pipe'] });
  ended.push(() => p.kill('SIGKILL'));
  const got: Json[] = [];
  const waiting = new Map<number, (m: Json) => void>();
  let errors = '', out = '';
  p.stderr.on('data', (d) => (errors += String(d)));
  let asked: (m: Json) => Json | undefined = () => ({ outcome: { outcome: 'selected', optionId: 'allow' } });
  createInterface({ input: p.stdout }).on('line', (l) => {
    out += `${l}\n`;
    if (!l.startsWith('{')) return;
    const m = JSON.parse(l) as Json;
    got.push(m);
    if (m.method && m.id !== undefined) {
      const result = asked(m);
      if (result) send({ id: m.id, result });
    } else if (m.id !== undefined) waiting.get(Number(m.id))?.(m);
  });
  const send = (m: Json): void => void p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  let n = 0;
  const kept = (): Json[] => { const f = join(configDir(home), 'fake-claude.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Json) : []; };
  return {
    p, home, cwd, got, send,
    errors: () => errors, out: () => out,
    answers: (f: typeof asked) => { asked = f; },
    call: (method: string, params: Json = {}) => new Promise<{ result?: Json; error?: { code?: number; message: string; data?: Json } }>((r) => { waiting.set(++n, r as never); send({ id: n, method, params }); }),
    exit: () => new Promise<number | null>((r) => (p.exitCode !== null ? r(p.exitCode) : p.on('exit', r))),
    updates: () => got.filter((m) => m.method === 'session/update').map((m) => (m.params as { update: Json }).update),
    kept,
    starts: () => kept().filter((x) => x.started) as Array<{ started: string[]; env: Record<string, string>; settings: Record<string, unknown>; mcp: Json; prompt?: string }>,
  };
}

describe('the bridge between ACP and Claude Code', () => {
  it('the handshake, a conversation with its models, a question with its answer, and the end of both programs', async () => {
    const b = bridge();
    const init = (await b.call('initialize')).result!;
    assert.deepEqual(init.agentInfo, { name: 'claude-code', title: 'Claude Code', version: '2.1.358' });
    const s = (await b.call('session/new', { cwd: b.cwd, mcpServers: [] })).result as { sessionId: string; configOptions: Array<{ currentValue: string; options: Json[] }> };
    assert.deepEqual([s.configOptions[0]!.currentValue, s.configOptions[0]!.options], ['auto', [{ value: 'auto', name: 'auto' }, { value: 'm1', name: 'm1' }]]);
    // what its commands are, without those that are for a terminal; the ones that end the conversation are told as its own (AgentRuntime.ends)
    assert.deepEqual(b.updates().filter((u) => u.sessionUpdate === 'available_commands_update').at(-1)!.availableCommands, [...['compact', 'init', 'deploy'].map((name) => ({ name })), ...['clear', 'reset', 'new'].map((name) => ({ name, _meta: { source: 'builtin-command' } }))]);
    const set = (await b.call('session/set_config_option', { sessionId: s.sessionId, configId: 'model', value: 'm1' })).result as typeof s;
    assert.equal(set.configOptions[0]!.currentValue, 'm1');
    // (a setting it does not have is no model)
    assert.equal(((await b.call('session/set_config_option', { sessionId: s.sessionId, configId: 'mode', value: 'auto' })).result as typeof s).configOptions[0]!.currentValue, 'm1');
    const text = `DO ${JSON.stringify([{ call: ['c', 'Bash', { command: 'ls' }] }, { say: 'done' }])}`;
    assert.deepEqual((await b.call('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text }] })).result, { stopReason: 'end_turn' });
    const q = b.got.find((m) => m.method === 'session/request_permission')!.params as { toolCall: Json; options: Json[] };
    assert.deepEqual({ ...q.toolCall, toolCallId: 'c', kind: 'execute', title: 'ls', status: 'pending' }, q.toolCall);
    assert.deepEqual(q.options.map((o) => o.kind), ['allow_once', 'allow_always', 'reject_once']);
    // its pictures are its pictures, and what is neither text nor picture is left out
    await b.call('session/prompt', { sessionId: s.sessionId, prompt: [{ type: 'text', text: 'And this?' }, { type: 'image', mimeType: 'image/png', data: 'AAAA' }, { type: 'resource_link', uri: 'file:///x' }] });
    assert.deepEqual((b.kept().filter((x) => x.got).at(-1)!.got as { message: Json }).message.content, [{ type: 'text', text: 'And this?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }]);
    b.p.stdin.end();
    assert.equal(await b.exit(), 0);
  });

  it('a turn that is stopped while it asks: the question is taken back', async () => {
    const b = bridge();
    await b.call('initialize');
    const { sessionId } = (await b.call('session/new', { cwd: b.cwd })).result as { sessionId: string };
    let asked!: () => void;
    const comes = new Promise<void>((r) => (asked = r));
    b.answers(() => { asked(); return undefined; });
    const t = b.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: `DO ${JSON.stringify([{ call: ['c', 'Bash', { command: 'ls' }] }])}` }] });
    await comes;
    b.send({ method: 'session/cancel', params: { sessionId } });
    assert.deepEqual((await t).result, { stopReason: 'cancelled' });
    const id = b.got.find((m) => m.method === 'session/request_permission')!.id;
    assert.deepEqual(b.got.filter((m) => m.method === '$/cancel_request').map((m) => m.params), [{ requestId: id }]);
  });

  it('a conversation is taken up again with what was asked in it; one that is not there, or whose name is a path, is refused', async () => {
    const a = bridge();
    await a.call('initialize');
    const { sessionId } = (await a.call('session/new', { cwd: a.cwd })).result as { sessionId: string };
    await a.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'The word is ANANAS' }, { type: 'text', text: 'Remember it' }] });
    a.p.stdin.end();
    await a.exit();
    const b = bridge({ home: a.home });
    await b.call('initialize');
    assert.ok((await b.call('session/load', { sessionId, cwd: b.cwd })).result);
    assert.deepEqual(b.updates().filter((u) => u.sessionUpdate === 'user_message_chunk').map((u) => (u.content as Json).text), ['The word is ANANAS\nRemember it']);
    // … once more in the same one: the program it had for it ends, and a start that fails leaves no conversation behind
    const ends = (): number => b.kept().filter((x) => x.ended).length;
    const before = ends();
    assert.ok((await b.call('session/load', { sessionId, cwd: b.cwd })).result);
    assert.equal(ends(), before + 1);
    const c = bridge({ home: a.home, env: { FAKE_CLAUDE_BROKEN: 'no such library' } });
    await c.call('initialize');
    assert.match((await c.call('session/load', { sessionId, cwd: c.cwd })).error!.message, /no such library/);
    assert.match((await c.call('session/prompt', { sessionId, prompt: [] })).error!.message, /^no such session/);
    put(join(configDir(a.home), 'projects', 'x', 'up', 'y.jsonl'), '');
    for (const id of ['aaaaaaaa-0000-4000-8000-000000000000', '../../etc/passwd', 'up/y', '']) assert.match((await b.call('session/load', { sessionId: id, cwd: b.cwd })).error!.message, /^Session not found/);
  });

  it('a failure of the program is told from a failure of the turn: the first has no number', async () => {
    const b = bridge();
    await b.call('initialize');
    const { sessionId } = (await b.call('session/new', { cwd: b.cwd })).result as { sessionId: string };
    const does = (...steps: Json[]) => b.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: `DO ${JSON.stringify(steps)}` }] });
    const failed = (await does({ end: { is_error: true, result: 'API Error: 500 it broke' } })).error!;
    assert.deepEqual([failed.code, failed.message], [-32603, 'it broke']);
    assert.deepEqual((await does({ end: {} })).error!.data, { errorName: 'empty-response' });
    const gone = (await does({ exit: 9 })).error!;
    assert.deepEqual([gone.code, /^Claude Code ended in the middle of the turn/.test(gone.message)], [undefined, true]);
    assert.equal((await b.call('session/nonsense')).error!.code, -32601);
    assert.match((await b.call('session/prompt', { sessionId: 'x', prompt: [] })).error!.message, /^no such session/);
    // (a line that is no message does not end it)
    b.p.stdin.write('not json\n\n{"jsonrpc":"2.0","method":"session/whatever"}\n');
    assert.ok((await b.call('initialize')).result);
  });

  it('a Claude Code that is too old is refused at the handshake; one that does not run refuses the conversation, with its reason – and the bridge goes on', async () => {
    const old = bridge({ env: { FAKE_CLAUDE_VERSION: '2.0.1' } });
    assert.match((await old.call('initialize')).error!.message, /is version 2\.0\.1 .* needs 2\.1\.\d+ or newer/);
    const b = bridge({ env: { FAKE_CLAUDE_BROKEN: 'no such library' } });
    await b.call('initialize');
    for (let i = 0; i < 2; i++) assert.match((await b.call('session/new', { cwd: b.cwd })).error!.message, /no such library/);
    assert.equal(b.p.exitCode, null);
  });

  it('Kurultay is gone: nothing it started stays', async () => {
    const b = bridge();
    await b.call('initialize');
    const { sessionId } = (await b.call('session/new', { cwd: b.cwd })).result as { sessionId: string };
    void b.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: `DO ${JSON.stringify([{ say: 'x' }, { until: 'interrupt' }])}` }] });
    while (!b.updates().some((u) => u.sessionUpdate === 'agent_message_chunk')) await new Promise((r) => setTimeout(r, 10));
    b.p.stdin.end();
    const t0 = Date.now();
    assert.equal(await b.exit(), 0);
    assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
  });

  it('… also a program that does not end by itself, with the command it runs – and although nobody reads any more what is said', async () => {
    const b = bridge({ env: { FAKE_CLAUDE_SLOW: '600000' } });
    await b.call('initialize');
    const { sessionId } = (await b.call('session/new', { cwd: b.cwd })).result as { sessionId: string };
    void b.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: `DO ${JSON.stringify([{ starts: true }, { say: 'x' }, ...Array.from({ length: 50 }, () => ({ say: 'more '.repeat(20), error: 'a word', wait: 20 })), { until: 'never' }])}` }] });
    const command = async (): Promise<number> => { for (;;) { const c = b.kept().find((x) => x.command); if (c) return Number(c.command); await new Promise((r) => setTimeout(r, 10)); } };
    const pids = [await command(), Number(b.kept().find((x) => x.pid)!.pid)];
    const runs = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
    assert.deepEqual(pids.map(runs), [true, true]);
    for (const s of [b.p.stdout, b.p.stderr]) s.destroy();
    b.p.stdin.destroy();
    assert.equal(await b.exit(), 0);
    for (const end = Date.now() + 3000; pids.some(runs) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(pids.map(runs), [false, false]);
  });
});

describe('kurultay tui with Claude Code', () => {
  const run = async (over: Partial<ClaudeWay> = {}, env: NodeJS.ProcessEnv = {}) => {
    const b = bridge({ args: ['--terminal'], way: { mcpServers: [{ name: 'tracker', command: 'node', args: ['t.js'], env: { TOKEN: 'x' } }], ...over }, env });
    const code = await b.exit();
    return { b, code, start: b.starts()[0] };
  };
  it('its own terminal interface, on the gateway and with Kurultay\'s settings; its exit code is that of the command', async () => {
    const { b, code, start } = await run({}, { FAKE_CLAUDE_EXIT: '4', ANTHROPIC_API_KEY: 'mine' });
    assert.equal(code, 4);
    assert.match(b.out(), /the terminal of Claude Code/);
    assert.ok(!start!.started.includes('-p') && !start!.started.includes('stdio'));
    assert.deepEqual([start!.env.ANTHROPIC_BASE_URL, start!.env.ANTHROPIC_AUTH_TOKEN, start!.env.ANTHROPIC_API_KEY, start!.env.CLAUDE_CONFIG_DIR], ['http://127.0.0.1:9', 'run-key', undefined, configDir(b.home)]);
    assert.deepEqual(start!.mcp, { mcpServers: { tracker: { type: 'stdio', command: 'node', args: ['t.js'], env: { TOKEN: 'x' } } } });
    // the person's own business there: which model, files named with "@", going back to an earlier state
    for (const k of ['CLAUDE_CODE_EXTRA_BODY', 'CLAUDE_CODE_DISABLE_FILE_MENTIONS', 'CLAUDE_CODE_DISABLE_FILE_CHECKPOINTING']) assert.equal(k in start!.env || k in (start!.settings.env as Json), false, k);
    assert.deepEqual((start!.settings.modelPicker as { options: Json[] }).options.map((o) => [o.model, o.label, o.description]), [['auto', 'auto', 'the model Kurultay picks, and the next one when it does not answer'], ['m1', 'Model one', '32K tokens']]);
    assert.equal(start!.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, '8192', 'the sizes are those of the model it begins with');
    assert.match(String(start!.prompt), /one the person has set up in Kurultay/);
    // (the settings with the keys of its servers are gone with it)
    assert.deepEqual(readdirSync(join(b.home, 'run')), []);
  });

  it('it asks what Kurultay would ask', async () => {
    const modes = { 'ask-commands': { defaultMode: 'acceptEdits', ask: ['Bash', 'PowerShell'] }, 'ask-all': { defaultMode: 'default' }, auto: { defaultMode: 'acceptEdits', allow: ['Bash', 'PowerShell'] } } as const;
    for (const [permissions, mode] of Object.entries(modes)) {
      const { start } = await run({ permissions: permissions as ClaudeWay['permissions'] });
      assert.deepEqual(start!.settings.permissions, { disableBypassPermissionsMode: 'disable', ...mode }, permissions);
    }
  });

  it('its logs of the MCP servers go with it', async () => {
    const user = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-user-')));
    const env = { HOME: user, XDG_CACHE_HOME: user, LOCALAPPDATA: user, FAKE_CLAUDE_LOGS: '1' };
    const { b } = await run({}, env);
    assert.ok(b.kept().some((x) => x.logs), 'it wrote one');
    assert.deepEqual(b.kept().filter((x) => x.logs && existsSync(String(x.logs))), []);
  });

  it('Ctrl+C is for it, not for the program that waits; when that is ended, it ends with it', { skip: process.platform === 'win32' && 'Windows has no signals' }, async () => {
    const b = bridge({ args: ['--terminal'], env: { FAKE_CLAUDE_STAYS: '1' } });
    const heard = (): unknown[] => b.kept().flatMap((x) => (x.heard ? [x.heard] : []));
    while (!b.out().includes('the terminal of')) await new Promise((r) => setTimeout(r, 10));
    const { pid } = b.kept().find((x) => x.started)! as { pid: number };
    // (a terminal sends it to both)
    b.p.kill('SIGINT');
    process.kill(pid, 'SIGINT');
    while (!heard().length) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(b.p.exitCode ?? b.p.signalCode, null, 'it goes on');
    b.p.kill('SIGTERM');
    assert.equal(await b.exit(), 7);
    assert.deepEqual(heard(), ['SIGINT', 'SIGTERM']);
  });

  it('one that cannot be started: the command ends, with the reason', async () => {
    const at = put(join(realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-bin-'))), 'versions', '2.1.400'), 'no program');
    const { code, b } = await run({ bin: at });
    assert.equal(code, 1);
    assert.match(b.errors(), /EACCES|ENOEXEC|UNKNOWN|ENOENT|EFTYPE/);
    assert.deepEqual(readdirSync(join(b.home, 'run')), []);
  });

  it('one that is too old is not started, and the reason is said', async () => {
    const { b, code, start } = await run({}, { FAKE_CLAUDE_VERSION: '1.0.3' });
    assert.deepEqual([code, start], [1, undefined]);
    assert.match(b.errors(), /^The Claude Code of this computer is version 1\.0\.3 /);
  });
});

describe('what is kept of a conversation with Claude Code', () => {
  const id = 'aaaaaaaa-0000-4000-8000-000000000001';
  const other = 'bbbbbbbb-0000-4000-8000-000000000002';
  const home = (): string => realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-store-')));

  it('what was asked in it, also when the last line was not written to its end', () => {
    const h = home();
    assert.deepEqual(saidIn(h, id), []);
    keepSaid(h, id, 'one\ntwo "three"');
    keepSaid(h, id, 'four');
    writeFileSync(join(h, 'said', `${id}.jsonl`), '{"text":"cut of', { flag: 'a' });
    assert.deepEqual(saidIn(h, id), ['one\ntwo "three"', 'four']);
    assert.equal(hasConversation(h, id), false, 'Claude Code itself has none of it');
  });

  it('deleted, nothing of it stays: its words, what its tools gave, its plans – and those of another one do', async () => {
    const h = home();
    const c = configDir(h);
    for (const i of [id, other]) {
      keepSaid(h, i, 'x');
      put(join(c, 'projects', 'p', `${i}.jsonl`), `{"plan":"/x/plans/${i === id ? 'my-plan' : 'their-plan'}.md"}\n`);
      for (const f of [['projects', 'p', i, 'tool-results', 'a.txt'], ['file-history', i, 'x'], ['todos', `${i}-agent-${i}.json`], ['session-env', i, 'x']]) put(join(c, ...f), 'x');
      put(join(h, 'tmp', 'claude-0', 'p', i, 'scratch', 'x'), 'x');
      put(join(c, 'plans', `${i === id ? 'my-plan' : 'their-plan'}.md`), 'x');
    }
    put(join(c, 'projects', 'q', `${other}.jsonl`), 'x');
    await claudeForget({ home: h, id });
    const left = readdirSync(h, { recursive: true, encoding: 'utf8' });
    assert.deepEqual(left.filter((f) => f.includes(id) || f.includes('my-plan')), []);
    for (const f of [join('said', `${other}.jsonl`), join('claude', 'projects', 'p', other, 'tool-results', 'a.txt'), join('claude', 'plans', 'their-plan.md'), join('tmp', 'claude-0', 'p', other, 'scratch', 'x')]) assert.ok(left.includes(f), f);
    // (one it never worked in)
    await claudeForget({ home: join(h, 'none'), id });
  });

  it('what it writes of MCP servers into the person\'s own folder goes; what their own Claude Code wrote there stays', () => {
    const user = home();
    const h = home();
    const at = { linux: join(user, '.cache', 'claude-cli-nodejs'), darwin: join(user, 'Library', 'Caches', 'claude-cli-nodejs'), win32: join(user, 'L', 'claude-cli-nodejs', 'Cache') };
    for (const [platform, root] of Object.entries(at)) {
      const line = (i: string): string => `${JSON.stringify({ debug: 'x', sessionId: i })}\n`;
      const mine = put(join(root, '-work-p', 'mcp-logs-kurultay', '1.jsonl'), line(id));
      const theirs = put(join(root, '-work-p', 'mcp-logs-github', '2.jsonl'), line(other));
      const elsewhere = put(join(root, '-home', 'mcp-logs-kurultay', '3.jsonl'), line(id));
      clearLogs(h, id, '/work/p', { HOME: user, LOCALAPPDATA: join(user, 'L') }, platform as NodeJS.Platform);
      assert.deepEqual([mine, theirs, elsewhere].map((f) => existsSync(f)), [false, true, true], platform);
      assert.equal(existsSync(dirname(mine)), false, 'nor an empty folder');
    }
    const byProfile = put(join(user, 'AppData', 'Local', 'claude-cli-nodejs', 'Cache', '-work-p', 'mcp-logs-kurultay', '1.jsonl'), `{"sessionId":"${id}"}\n`);
    clearLogs(h, id, '/work/p', { USERPROFILE: user }, 'win32');
    assert.equal(existsSync(byProfile), false);
    // (nothing there: nothing to do)
    clearLogs(h, id, '/work/p', { HOME: join(user, 'none') }, 'linux');
  });
});
