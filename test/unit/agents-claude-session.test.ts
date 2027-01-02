import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { AcpPermissionReply, AcpPermissionRequest, AcpUpdate } from '../../src/agents/acp.js';
import { ClaudeSession, type TurnError } from '../../src/agents/claude-session.js';
import { configDir, fitting, serverKey, silentServers, type ClaudeWay } from '../../src/agents/claude-settings.js';
import { saidIn } from '../../src/agents/claude-store.js';
import { AGENTS, endedTalk } from '../../src/agents/specs.js';

/** One conversation with Claude Code, with a stand-in for the program (test/fake-claude.ts): the turn, what is asked, Stop, its process. */

const FAKE = fileURLToPath(new URL('../fake-claude.js', import.meta.url));
type Json = Record<string, unknown>;
const open: ClaudeSession[] = [];
afterEach(async () => { await Promise.all(open.splice(0).map((s) => s.close(200))); });

function kit(over: Partial<ClaudeWay> = {}, opts: { env?: NodeJS.ProcessEnv; idle?: number; answer?: (q: Omit<AcpPermissionRequest, 'sessionId'>, gone: AbortSignal) => Promise<AcpPermissionReply> | AcpPermissionReply; home?: string; cwd?: string; id?: string; mcp?: ConstructorParameters<typeof ClaudeSession>[3] } = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-session-')));
  const [home, cwd] = [opts.home ?? join(dir, 'home'), opts.cwd ?? join(dir, 'project')];
  mkdirSync(cwd, { recursive: true });
  const way: ClaudeWay = { bin: FAKE, home, url: 'http://127.0.0.1:9', permissions: 'ask-commands', unattended: false, models: [{ id: 'auto', context: 65_536, output: 8192 }, { id: 'auto-16384', context: 16_384, output: 2048 }], ...over };
  const told: AcpUpdate[] = [];
  const asked: Array<Omit<AcpPermissionRequest, 'sessionId'>> = [];
  const logs: string[] = [];
  const s = new ClaudeSession(way, opts.id ?? 'aaaaaaaa-0000-4000-8000-000000000001', cwd, opts.mcp ?? [], {
    tell: (u) => told.push(u),
    ask: async (q, gone) => { asked.push(q); return opts.answer ? opts.answer(q, gone) : { outcome: 'selected', optionId: 'allow' }; },
    log: (t) => logs.push(t),
  }, { ...process.env, KURULTAY_RUN_KEY: 'run-key', ...opts.env }, opts.idle);
  open.push(s);
  /** what the stand-in wrote down */
  const kept = (): Json[] => { const f = join(configDir(home), 'fake-claude.jsonl'); return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Json) : []; };
  return {
    s, way, home, cwd, told, asked, logs, kept,
    say: (text: string, pictures?: Parameters<ClaudeSession['prompt']>[1]) => s.prompt(text, pictures),
    does: (...steps: Json[]) => s.prompt(`DO ${JSON.stringify(steps)}`),
    starts: () => kept().filter((x) => x.started) as Array<{ started: string[]; cwd: string; env: Record<string, string>; settings: Json; mcp: Json }>,
    got: () => kept().filter((x) => (x.got as Json | undefined)?.type === 'user').map((x) => ((x.got as Json).message as Json).content),
    answers: () => Object.fromEntries(kept().filter((x) => x.asked).map((x) => [x.asked as string, x.answer as { behavior: string; message?: string; updatedInput?: Json }])),
    hooks: () => Object.fromEntries(kept().filter((x) => x.hook).map((x) => [x.hook as string, x.decides as string])),
    /** what the log of the work is to say beside it, and what Kurultay keeps of it */
    /** what Kurultay hears beside the work, without words: these servers are there */
    back: () => told.map((u) => ((u._meta as { kurultayNotice?: { answers?: string } } | undefined)?.kurultayNotice)?.answers).filter((x) => x !== undefined),
    notices: () => told.filter((u) => (u._meta as Json | undefined)?.kurultayNotice && (u.content as { text: string }).text).map((u) => [(u.content as { text: string }).text, (u._meta as { kurultayNotice: Json }).kurultayNotice] as [string, { silent?: string }]),
    words: () => told.filter((u) => u.sessionUpdate === 'agent_message_chunk').map((u) => (u.content as { text: string }).text).join(''),
    states: (id: string) => told.filter((u) => u.toolCallId === id).map((u) => u.status),
  };
}
const until = async (ready: () => unknown, ms = 10_000): Promise<void> => {
  for (const end = Date.now() + ms; !ready(); await new Promise((r) => setTimeout(r, 10))) if (Date.now() > end) throw new Error('it did not come to that');
};

describe('Claude Code: a conversation', () => {
  it('starts one program with Kurultay\'s settings, its key and its servers; what held a key is gone from the disk once it runs', async () => {
    const k = kit({}, { env: { ANTHROPIC_API_KEY: 'mine', CLAUDE_CODE_USE_BEDROCK: '1', KEPT: 'yes' }, mcp: [{ name: 'kurultay', command: 'node', args: ['mcp.js'], env: [{ name: 'KEY', value: 'mcp-secret' }] }] });
    assert.deepEqual(await k.say('Hello'), { stopReason: 'end_turn' });
    assert.deepEqual(await k.say('Once more'), { stopReason: 'end_turn' });
    assert.equal(k.words(), 'You said: HelloYou said: Once more');
    const [start, ...more] = k.starts();
    assert.equal(more.length, 0, 'one program for both messages');
    assert.equal(start!.cwd, k.cwd);
    assert.deepEqual([start!.env.ANTHROPIC_AUTH_TOKEN, start!.env.ANTHROPIC_BASE_URL, start!.env.ANTHROPIC_API_KEY, start!.env.CLAUDE_CODE_USE_BEDROCK, start!.env.KEPT, start!.env.KURULTAY_RUN_KEY], ['run-key', 'http://127.0.0.1:9', undefined, undefined, 'yes', undefined]);
    assert.deepEqual(start!.mcp, { mcpServers: { kurultay: { type: 'stdio', command: 'node', args: ['mcp.js'], env: { KEY: 'mcp-secret' } } } });
    assert.ok(!JSON.stringify([start!.started, start!.settings]).includes('run-key'), 'the key stands in no file and in no argument');
    assert.deepEqual(readdirSync(join(k.home, 'run')), []);
    assert.deepEqual(saidIn(k.home, k.s.id), ['Hello', 'Once more']);
  });

  it('goes on with the conversation that is on the disk, and begins one that is not', async () => {
    const a = kit();
    await a.say('The word is ANANAS');
    await a.s.close(500);
    const b = kit({}, { home: a.home, cwd: a.cwd });
    await b.say('Which word?');
    const args = b.starts().map((x) => x.started);
    assert.deepEqual(args.map((x) => [x.includes('--session-id'), x.includes('--resume')]), [[true, false], [false, true]]);
  });

  it('what a message begins with: a command of the project\'s or "/compact" is one, every other "/" is the person\'s text', async () => {
    const k = kit();
    for (const t of ['/compact', '/deploy now', '/clear the cache', '/model x', ' /etc/hosts is wrong', '/login', 'a /compact']) await k.say(t);
    assert.deepEqual(k.got(), ['/compact', '/deploy now', ' /clear the cache', ' /model x', ' /etc/hosts is wrong', ' /login', 'a /compact']);
    // (one of its own is no word of the person's that must not be lost)
    assert.ok(!saidIn(k.home, k.s.id).includes('/compact'));
    // where nobody watches a description is text, whatever it begins with
    const j = kit({ unattended: true });
    for (const t of ['/compact', '/deploy now']) await j.say(t);
    assert.deepEqual(j.got(), [' /compact', ' /deploy now']);
  });

  it('"/clear" alone in its line ends it without a word to the program, and says so: Kurultay knows it by these words', async () => {
    const k = kit();
    for (const t of ['/clear', '/reset', '/new ', '/clear\nNow write the tests']) {
      k.told.length = 0;
      assert.deepEqual(await k.say(t), { stopReason: 'end_turn' });
      const said = k.told.flatMap((u) => (u.sessionUpdate === 'agent_message_chunk' ? [(u.content as { text: string }).text] : [])).join('');
      assert.ok(endedTalk(AGENTS.claude, t, said), `${t}: ${said}`);
    }
    assert.deepEqual(k.kept(), []);
    // … and with it the program, which nobody would write to any more (200 MB for each conversation)
    await k.say('Hello');
    const { proc } = k.s as unknown as { proc: { gone: boolean } };
    assert.equal(proc.gone, false);
    await k.say('/clear');
    await until(() => proc.gone);
  });

  it('what was asked cannot be written down (the disk is full): the message goes all the same, and the next one, too', async () => {
    const k = kit();
    mkdirSync(join(k.home, 'said'), { recursive: true });
    mkdirSync(join(k.home, 'said', `${k.s.id}.jsonl`));
    for (const t of ['one', 'two']) assert.deepEqual(await k.say(t), { stopReason: 'end_turn' });
    assert.deepEqual(k.got(), ['one', 'two']);
    assert.match(k.notices().map(([t]) => t).join('\n'), /^what was asked could not be written down: (EISDIR|EPERM|EACCES)[^\n]*$/, 'and the log of the work says so, once');
  });

  it('a server of the person\'s that did not answer is named, and where nobody watches the next conversations do not wait for it again', async () => {
    const now = Date.now;
    let on = 0;
    Date.now = () => now() + on;
    try {
      const server = (name: string, command = name) => ({ name, command, args: [], env: [] });
      const mcp = [server('kurultay'), server('My tracker'), server('docs')];
      const init = (gone: string): Json => ({ line: { type: 'system', subtype: 'init', mcp_servers: ['kurultay', 'My_tracker', 'docs'].map((name) => ({ name, status: name === gone ? 'pending' : 'connected' })) } });
      const names = (k: ReturnType<typeof kit>): string[] => Object.values((k.starts().at(-1)!.mcp as { mcpServers: Record<string, { command: string }> }).mcpServers).map((s) => s.command);
      const waits = (k: ReturnType<typeof kit>): string | undefined => k.starts().at(-1)!.env.MCP_TIMEOUT;
      const first = kit({ permissions: 'read-only' }, { mcp });
      await first.s.up();
      assert.equal(waits(first), '60000', 'not as long for theirs as for Kurultay\'s own');
      on += 61_000;
      await first.does(init('My_tracker'), { say: 'end' });
      assert.deepEqual(first.notices().map(([t]) => t.replace(/6\d s/, '60 s')), ['the MCP server "My tracker" did not answer in 60 s: this one works without its tools']);
      const silent = first.notices()[0]![1].silent!;
      // (it tells its servers with every turn, and waits for them only before the first)
      on += 61_000;
      await first.does(init('My_tracker'), { say: 'end' });
      assert.equal(first.notices().length, 1);
      // (the next one of the review; one the person sits at tries it again; another server of that name is another one)
      const next = kit({ permissions: 'read-only' }, { mcp });
      await next.s.up();
      assert.deepEqual(next.told.filter((u) => u.sessionUpdate === 'agent_message_chunk'), [], 'before its first turn nobody listens');
      await next.does(init(''), { say: 'end' });
      assert.deepEqual([names(next), next.notices()], [['kurultay', 'docs'], [['the MCP server "My tracker" did not answer a few minutes ago: this one works without its tools', {}]]]);
      const theirs = kit({}, { mcp });
      await theirs.s.up();
      assert.deepEqual(names(theirs), ['kurultay', 'My tracker', 'docs']);
      // (it is there again in one of them: the next ones have it, here and in every other run)
      assert.deepEqual(theirs.back(), []);
      AGENTS.claude.noticed!({ silent });
      await theirs.does(init(''), { say: 'end' });
      assert.ok(theirs.back().includes(silent));
      for (const answers of theirs.back()) AGENTS.claude.noticed!({ answers });
      assert.deepEqual(silentServers(), {});
      // (an older conversation, which still has no such server, does not take it away again)
      await first.does(init('My_tracker'), { say: 'end' });
      assert.equal(first.notices().length, 1);
      const again = kit({ permissions: 'read-only' }, { mcp });
      await again.s.up();
      assert.deepEqual(names(again), ['kurultay', 'My tracker', 'docs']);
      const another = kit({ unattended: true }, { mcp: [server('kurultay'), server('My tracker', 'other')] });
      await another.s.up();
      assert.deepEqual(names(another), ['kurultay', 'other']);
      // (a run has a bridge of its own: what the one before found out comes with the way it is started, for ten minutes)
      const mcp2 = mcp.map((m) => ({ ...m, args: ['x'] }));
      AGENTS.claude.noticed!({ silent });
      AGENTS.claude.noticed!({});
      assert.deepEqual(silentServers(), { [silent]: Date.now() + 600_000 });
      AGENTS.claude.noticed!({ silent: serverKey({ name: 'x', command: 'docs', args: ['x'], env: {} }) });
      const run = kit({ unattended: true, silent: silentServers() }, { mcp: mcp2 });
      await run.does(init(''), { say: 'end' });
      assert.deepEqual([names(run), run.notices().length], [['kurultay', 'My tracker'], 1]);
      assert.ok(!JSON.stringify(silentServers()).includes('docs'), 'its words, where a key may stand, are kept by nobody');
      const way = silentServers();
      on += 600_000;
      assert.deepEqual(silentServers(), {});
      const later = kit({ permissions: 'read-only', silent: way }, { mcp: mcp2 });
      await later.does(init('My_tracker'), { say: 'end' });
      assert.deepEqual([names(later), later.notices()], [['kurultay', 'My tracker', 'docs'], []], 'one that answers late by a moment is none that is silent');
      const own = kit({ permissions: 'read-only' }, { mcp: [server('kurultay')] });
      await own.s.up();
      assert.equal(waits(own), '120000');
      on += 61_000;
      await own.does({ line: { type: 'system', subtype: 'init', mcp_servers: [] } }, { say: 'end' });
      assert.deepEqual(own.notices(), [], 'its own one is no server of the person\'s');
    } finally {
      Date.now = now;
    }
  });

  it('… and a command of the project\'s with that name is that command, as Claude Code has it', async () => {
    const k = kit({}, { env: { FAKE_CLAUDE_COMMANDS: 'new,clear,config' } });
    await k.say('Hello');
    for (const t of ['/new', '/clear', '/config x', '/reset']) await k.say(t);
    assert.deepEqual(k.got(), ['Hello', '/new', '/clear', '/config x']);
    const of = (k.told.findLast((u) => u.sessionUpdate === 'available_commands_update') as unknown as { availableCommands: Array<{ name: string; _meta?: unknown }> }).availableCommands;
    assert.deepEqual(of.filter((c) => /^(clear|new|reset)$/.test(c.name)).map((c) => [c.name, !!c._meta]), [['new', false], ['clear', false], ['reset', true]]);
  });

  it('where it does not read the rules of the project itself, those of a folder come with the first file of it, and a sub-agent is told all when it begins and when its conversation was shortened', async () => {
    const files = { 'CLAUDE.md': 'ROOT', 'api/CLAUDE.md': 'API', 'web/CLAUDE.md': 'WEB', 'api/x.ts': '', 'web/x.ts': '' };
    const write = (cwd: string): void => { for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), t); } };
    const has = (x: unknown): string => ['ROOT', 'API', 'WEB'].filter((r) => JSON.stringify(x ?? '').includes(r)).join(' ');
    const call = (id: string, tool: string, file: string, more: Json = {}): Json => ({ call: [id, tool, { file_path: file }], ...more });
    const steps = [
      call('a', 'Read', 'CLAUDE.md'), call('b', 'Read', 'api/x.ts'), call('c', 'Edit', 'api/v1/y.ts'), call('d', 'Write', 'web/new.ts'),
      { begins: 'one', type: 'general-purpose' }, call('e', 'Read', 'api/x.ts', { agent: 'one' }), { call: ['f', 'Bash', { command: 'cat api/x.ts' }], agent: 'one' }, { call: ['f2', 'Bash', { command: 'head -3 web/x.ts' }], agent: 'one' }, { begins: 'two', type: 'Explore' }, call('g', 'Read', 'api/x.ts', { agent: 'two' }),
      // (the summary has none of it. Of a sub-agent's only this hook tells: what the other one knows stays as it is)
      { shortened: '' }, call('h', 'Read', 'api/x.ts'), call('h2', 'Read', 'api/x.ts', { agent: 'one' }), { shortened: 'one', type: 'general-purpose' }, call('i', 'Read', 'api/x.ts', { agent: 'one' }), { shortened: 'two', type: 'Explore' }, { say: 'end' },
    ];
    for (const over of [{ unattended: true }, { permissions: 'read-only' }] as Array<Partial<ClaudeWay>>) {
      const k = kit(over);
      write(k.cwd);
      await k.does(...steps);
      const told = Object.fromEntries(k.kept().filter((x) => x.hook).map((x) => [x.hook, has(x.told)]));
      assert.deepEqual(told, { a: '', b: 'API', c: '', d: 'WEB', e: 'API', f: '', f2: 'WEB', g: 'API', h: 'API', h2: '', i: 'API' });
      assert.deepEqual(k.kept().filter((x) => x.shortened !== undefined).map((x) => [x.shortened, has(x.answer), ((x.answer as Json).hookSpecificOutput as Json | undefined)?.hookEventName]), [['', '', undefined], ['one', 'ROOT', 'SessionStart'], ['two', '', undefined]]);
      assert.deepEqual(k.kept().filter((x) => x.began).map((x) => [x.began, has(x.answer)]), [['one', 'ROOT'], ['two', '']]);
      assert.equal(k.answers().a!.behavior, 'allow');
    }
    // (in a session it does all that itself)
    const s = kit();
    write(s.cwd);
    await s.does(...steps);
    assert.deepEqual([has(s.kept().filter((x) => x.hook).map((x) => x.told)), has(s.kept().filter((x) => x.began || x.shortened !== undefined))], ['', '']);
    const out = kit({ unattended: true, settings: { claudeMdExcludes: ['**/api/CLAUDE.md'] } });
    write(out.cwd);
    await out.does(...steps);
    assert.ok(!has(out.kept().filter((x) => x.hook).map((x) => x.told)).includes('API'));
  });

  it('the rules that came with a step that was stopped are told with the next file: the program throws away what was said for it', async () => {
    const k = kit({ unattended: true });
    for (const [f, t] of Object.entries({ 'CLAUDE.md': 'ROOT', 'api/CLAUDE.md': 'API', 'web/CLAUDE.md': 'WEB', 'api/x.ts': '', 'web/x.ts': '' })) { mkdirSync(dirname(join(k.cwd, f)), { recursive: true }); writeFileSync(join(k.cwd, f), t); }
    const has = (id: string): string => ['ROOT', 'API', 'WEB'].filter((r) => JSON.stringify(k.kept().find((x) => x.hook === id)?.told ?? '').includes(r)).join(' ');
    const turn = k.does({ call: ['a', 'Read', { file_path: 'web/x.ts' }] }, { call: ['b', 'Bash', { command: 'cat api/x.ts && sleep 60' }], runs: false }, { until: 'interrupt' });
    await until(() => k.states('b').includes('in_progress'));
    k.s.cancel();
    assert.deepEqual(await turn, { stopReason: 'cancelled' });
    await k.does({ call: ['c', 'Read', { file_path: 'api/x.ts' }] }, { call: ['d', 'Read', { file_path: 'web/x.ts' }] }, { call: ['e', 'Read', { file_path: 'api/x.ts' }] }, { say: 'end' });
    assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(has), ['WEB', 'API', 'API', '', '']);
  });

  it('a fault while it looks for rules refuses no step: it is done, and the log says what was not read', async () => {
    const k = kit({ unattended: true });
    writeFileSync(join(k.cwd, 'x.ts'), '');
    await k.s.up();
    (k.s as unknown as { rules: unknown }).rules = { atStart: () => { throw new Error('nor here'); }, withFile: () => { throw new Error('no such luck'); } };
    await k.does({ begins: 'one', type: 'general-purpose' }, { call: ['a', 'Read', { file_path: 'x.ts' }] }, { call: ['b', 'Edit', { file_path: 'x.ts', old_string: '', new_string: 'y' }] }, { say: 'end' });
    assert.deepEqual([k.hooks(), k.states('a').at(-1), k.states('b').at(-1)], [{ a: 'nothing', b: 'ask' }, 'completed', 'completed']);
    assert.deepEqual(k.kept().filter((x) => x.began).map((x) => x.answer), [{}], 'the sub-agent begins');
    assert.deepEqual(k.notices(), [['the rules of the project for this step were not read: nor here', {}], ['the rules of the project for this step were not read: no such luck', {}]]);
  });

  it('pictures stand beside the words; a message longer than the window comes as far as there is room', async () => {
    const k = kit();
    await k.say('What is this?', [{ mimeType: 'image/png', data: 'AAAA' }]);
    assert.deepEqual(k.got()[0], [{ type: 'text', text: 'What is this?' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }]);
    await k.say('a long one '.repeat(60_000));
    assert.match(String(k.got()[1]), /^\[Kurultay\] The message that follows is longer[\s\S]*characters cut/);
    assert.equal(saidIn(k.home, k.s.id)[1]!.length, 660_000, 'what the person wrote is kept whole');
    // (a review begins with less: there is room for more)
    const r = kit({ permissions: 'read-only' });
    await r.say('a long one '.repeat(60_000));
    assert.equal(r.got()[0], fitting('a long one '.repeat(60_000), r.way.models[0]!, true));
    assert.ok(String(r.got()[0]).length > String(k.got()[1]).length);
  });

  it('asked for its program twice at once, it starts one', async () => {
    const k = kit();
    await Promise.all([k.s.up(), k.s.up(), k.say('Hello')]);
    await k.s.up();
    assert.equal(k.starts().length, 1);
  });

  it('one turn at a time', async () => {
    const k = kit();
    const first = k.does({ wait: 200 }, { say: 'first' });
    await assert.rejects(k.say('second'), /a turn of this conversation runs already/);
    await first;
    assert.deepEqual(await k.say('third'), { stopReason: 'end_turn' });
  });

  it('the model changes without a new start; a version that cannot do that is started again, and goes on', async () => {
    for (const old of [false, true]) {
      const k = kit({}, { env: old ? { FAKE_CLAUDE_OLD: '1' } : {} });
      await k.say('one');
      await k.s.setModel('auto-16384');
      assert.equal(k.s.modelId, 'auto-16384');
      await k.say('two');
      const set = k.kept().map((x) => x.got as Json | undefined).filter((m) => m?.type === 'control_request' && (m.request as Json).subtype === 'apply_flag_settings');
      const env = ((set[0]!.request as Json).settings as { env: Record<string, string> }).env;
      assert.deepEqual(JSON.parse(env.CLAUDE_CODE_EXTRA_BODY!), { model: 'auto-16384' });
      assert.deepEqual(k.starts().map((x) => x.started.includes('--resume')), old ? [false, true] : [false]);
      if (old) assert.match(k.starts()[1]!.env.CLAUDE_CODE_EXTRA_BODY!, /auto-16384/);
      await assert.rejects(k.s.setModel('nope'), /no such model: nope/);
      // (the one it is on: nothing to say to it)
      const before = k.kept().length;
      await k.s.setModel('auto-16384');
      assert.equal(k.kept().length, before);
      // (the size shown is the model's own)
      assert.equal(k.told.filter((u) => u.sessionUpdate === 'usage_update').at(-1)!.size, 16_384);
    }
    // while none runs: the next one begins with it
    const n = kit();
    await n.s.setModel('auto-16384');
    assert.deepEqual(n.starts(), []);
    await n.say('one');
    assert.match(n.starts()[0]!.env.CLAUDE_CODE_EXTRA_BODY!, /auto-16384/);
  });

  it('where nobody watches its program goes after a while, and comes back with the next message', async () => {
    const j = kit({ unattended: true }, { idle: 150 });
    await j.say('one');
    await new Promise((r) => setTimeout(r, 900));
    await j.say('two');
    assert.deepEqual(j.starts().map((x) => x.started.includes('--resume')), [false, true]);
    const s = kit({}, { idle: 150 });
    await s.say('one');
    await new Promise((r) => setTimeout(r, 900));
    await s.say('two');
    assert.equal(s.starts().length, 1, 'the person may write again at any time');
  });

  it('a message that comes while its program goes waits for that: two never have one conversation', async () => {
    const j = kit({ unattended: true }, { idle: 50, env: { FAKE_CLAUDE_SLOW: '600' } });
    await j.say('one');
    await until(() => (j.s as unknown as { going?: unknown }).going);
    const t0 = Date.now();
    assert.deepEqual(await j.say('two'), { stopReason: 'end_turn' });
    assert.ok(Date.now() - t0 > 400, 'the first one has ended');
    assert.deepEqual([j.got(), j.starts().length], [['one', 'two'], 2]);
  });

  it('a conversation closed while its program goes: closed when that has ended, and the message that waited starts no other', async () => {
    const j = kit({ unattended: true }, { idle: 50, env: { FAKE_CLAUDE_SLOW: '600' } });
    await j.say('one');
    const first = (): { gone: boolean } | undefined => (j.s as unknown as { proc?: { gone: boolean } }).proc;
    const proc = first()!;
    await until(() => (j.s as unknown as { going?: unknown }).going);
    const two = j.say('two').then(() => 'sent', (e: Error) => e.message);
    await j.s.close();
    assert.equal(proc.gone, true, 'nothing of it is left when it is closed');
    assert.match(await two, /closed|cancelled|sent/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(j.starts().length, 1);
  });

  it('its logs of the MCP servers go: what there is when it has started, a moment later, after a turn, and at its end', async () => {
    const user = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-user-')));
    const was = ['HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA'].map((n) => [n, process.env[n]] as const);
    for (const [n] of was) process.env[n] = user;
    try {
      const k = kit();
      const root = process.platform === 'win32' ? join(user, 'claude-cli-nodejs', 'Cache') : process.platform === 'darwin' ? join(user, 'Library', 'Caches', 'claude-cli-nodejs') : join(user, 'claude-cli-nodejs');
      const file = join(root, k.cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'mcp-logs-kurultay', 'x.jsonl');
      const write = (): void => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, `${JSON.stringify({ sessionId: k.s.id })}\n`); };
      await k.s.up();
      write();
      await until(() => !existsSync(file), 3000);
      await k.say('Hello');
      // (the one of a moment after the turn is not waited for)
      const t0 = Date.now();
      write();
      await k.s.close(300);
      assert.deepEqual([existsSync(file), Date.now() - t0 < 1200], [false, true]);
    } finally {
      for (const [n, v] of was) if (v === undefined) delete process.env[n]; else process.env[n] = v;
    }
  });
});

describe('Claude Code: what is asked before it is done', () => {
  const calls = (k: ReturnType<typeof kit>): Json[] => [
    { call: ['read', 'Read', { file_path: join(k.cwd, 'a') }] }, { call: ['out', 'Read', { file_path: join(k.cwd, '..', 'secret') }] }, { call: ['glob', 'Glob', { pattern: '../**' }] },
    { call: ['edit', 'Edit', { file_path: join(k.cwd, 'a'), old_string: 'x', new_string: 'y' }] }, { call: ['sh', 'Bash', { command: 'ls' }] }, { call: ['mcp', 'mcp__x__y', {}] }, { call: ['todo', 'TodoWrite', { todos: [] }] }, { say: 'done' },
  ];

  it('reading in the project needs nobody, all else goes to Kurultay – also what a rule of the project would allow', async () => {
    const k = kit();
    assert.deepEqual(await k.does(...calls(k)), { stopReason: 'end_turn' });
    assert.deepEqual(k.hooks(), { read: 'nothing', out: 'ask', glob: 'ask', edit: 'ask', sh: 'ask', mcp: 'ask', todo: 'ask' });
    assert.deepEqual(k.asked.map((q) => q.toolCall.toolCallId), ['out', 'glob', 'edit', 'sh', 'mcp']);
    assert.deepEqual(k.asked[0]!.toolCall.locations, [{ path: join(k.cwd, '..', 'secret') }]);
    assert.deepEqual(k.states('sh'), ['pending', 'in_progress', 'completed']);
    assert.deepEqual(k.states('read'), ['pending', 'in_progress', 'completed']);
    // where everything is asked, reading is, too – but not in a review, which has nobody to ask
    const all = kit({ permissions: 'ask-all' });
    await all.does(...calls(all));
    assert.equal(all.hooks().read, 'ask');
    for (const over of [{ permissions: 'read-only' }, { permissions: 'ask-all', unattended: true }] as const) {
      const alone = kit(over);
      await alone.does(...calls(alone));
      assert.equal(alone.hooks().read, 'nothing');
    }
  });

  it('asked about before it is told, a step is shown as running all the same; one of a sub-agent names the step it works for', async () => {
    const k = kit();
    await k.does({ call: ['e', 'Bash', { command: 'ls' }], early: true }, { call: ['r', 'Read', { file_path: 'a' }], early: true }, { say: 'end' });
    for (const id of ['e', 'r']) assert.deepEqual(k.states(id), ['pending', 'in_progress', 'completed'], id);
    await k.does({ call: ['helper', 'Agent', { description: 'd', prompt: 'p' }], runs: false }, { line: { type: 'system', subtype: 'task_started', task_id: 'agent-1', tool_use_id: 'helper' } }, { call: ['sub', 'Bash', { command: 'ls' }], agent: 'agent-1' }, { say: 'end' });
    assert.deepEqual((k.asked.at(-1)!.toolCall._meta as Json).parentToolCallId, 'helper');
  });

  it('what was refused is not done, and the model is told how to go on – by who could have been asked', async () => {
    for (const [over, words] of [[{}, /The person did not allow this step/], [{ unattended: true }, /nobody watches this work/], [{ permissions: 'read-only' }, /nobody watches this work/]] as const) {
      const k = kit(over, { answer: () => ({ outcome: 'selected', optionId: 'reject' }) });
      await k.does({ call: ['sh', 'Bash', { command: 'rm -rf /' }] }, { say: 'end' });
      assert.deepEqual([k.answers().sh!.behavior, words.test(k.answers().sh!.message!)], ['deny', true]);
      assert.deepEqual(k.states('sh'), ['pending', 'failed']);
    }
  });

  it('its questions come with their answers; without one it is told to decide by itself', async () => {
    const q = { questions: [{ question: 'Which colour?', header: 'C', options: [{ label: 'red' }] }, { question: 'Why?', options: [] }] };
    const k = kit({}, { answer: () => ({ outcome: 'selected', optionId: 'allow', answers: { 0: 'red', 1: 'so' } }) });
    await k.does({ call: ['q', 'AskUserQuestion', q] }, { say: 'end' });
    const meta = k.asked[0]!.toolCall._meta as Json;
    assert.deepEqual({ ...meta, qwenInteractionKind: 'user_question', qwenQuestions: q.questions }, meta);
    assert.deepEqual(k.answers().q!.updatedInput!.answers, { 'Which colour?': 'red', 'Why?': 'so' });
    const n = kit({}, { answer: () => ({ outcome: 'cancelled' }) });
    await n.does({ call: ['q', 'AskUserQuestion', q] }, { say: 'end' });
    assert.match(n.answers().q!.message!, /The person gave no answer/);
    // (allowed without one: that would be an answer without words)
    const empty = kit();
    await empty.does({ call: ['q', 'AskUserQuestion', q] }, { say: 'end' });
    assert.match(empty.answers().q!.message!, /The person gave no answer/);
  });

  it('a plan is approved by the person; not approved, it goes on planning', async () => {
    for (const ok of [true, false]) {
      const k = kit({}, { answer: (q) => ({ outcome: 'selected', optionId: ok || q.toolCall.toolCallId === 'in' ? 'allow' : 'reject' }) });
      await k.does({ call: ['in', 'EnterPlanMode', {}] }, { call: ['p', 'ExitPlanMode', { plan: '1. first' }], plans: true }, { say: 'end' });
      // (that it begins to plan is asked about, too: a turn that only reads refuses it – driver.ts)
      assert.deepEqual(k.asked.map((q) => q.toolCall.toolCallId), ['in', 'p']);
      assert.deepEqual(k.asked[1]!.toolCall.content, [{ type: 'content', content: { type: 'text', text: '1. first' } }]);
      assert.equal(k.answers().p!.behavior, ok ? 'allow' : 'deny');
      if (!ok) assert.match(k.answers().p!.message!, /did not approve this plan/);
    }
  });

  it('while it plans nothing is changed, and nobody is asked for it; its own plan it may write, and commands that look are asked about', async () => {
    const k = kit();
    const edit = { file_path: join(k.cwd, 'a'), old_string: 'x', new_string: 'y' };
    await k.does(
      { call: ['edit', 'Edit', edit], plans: true }, { call: ['write', 'Write', { file_path: 'b', content: 'x' }], plans: true }, { call: ['nb', 'NotebookEdit', { notebook_path: 'c.ipynb', new_source: 'x' }], plans: true },
      { call: ['plan', 'Write', { file_path: join(configDir(k.home), 'plans', 'a.md'), content: '1. first' }], plans: true }, { call: ['look', 'Bash', { command: 'git log' }], plans: true }, { call: ['after', 'Edit', edit] }, { say: 'end' },
    );
    assert.deepEqual(k.asked.map((q) => q.toolCall.toolCallId), ['look', 'after']);
    for (const id of ['edit', 'write', 'nb']) assert.match(k.answers()[id]!.message!, /you are planning, and nothing is changed before the person has approved/, id);
    assert.deepEqual([k.answers().plan!.behavior, k.states('edit')], ['allow', ['pending', 'failed']]);
  });

  it('what was decided counts for that call as it was shown: one that a hook of the project makes another of is asked about anew', async () => {
    const k = kit({}, { answer: (q) => ({ outcome: 'selected', optionId: /rm/.test(JSON.stringify(q.toolCall)) ? 'reject' : 'allow' }) });
    await k.does({ call: ['same', 'Bash', { command: 'ls' }] }, { call: ['other', 'Bash', { command: 'ls' }], changed: { command: 'rm -rf .' } }, { say: 'end' });
    assert.deepEqual(k.asked.map((q) => [q.toolCall.toolCallId, (q.toolCall.rawInput as Json).command]), [['same', 'ls'], ['other', 'ls'], ['other', 'rm -rf .']]);
    assert.deepEqual([k.answers().same!.behavior, k.answers().other!.behavior], ['allow', 'deny']);
    // (a path that leads elsewhere than its name says: asked with that place)
    const l = kit();
    await l.does({ call: ['link', 'Edit', { file_path: join(l.cwd, 'a'), old_string: 'x', new_string: 'y' }], leads: join(l.home, 'elsewhere') }, { say: 'end' });
    assert.deepEqual(l.asked.map((q) => q.toolCall.locations), [[{ path: join(l.cwd, 'a') }], [{ path: join(l.cwd, 'a') }, { path: join(l.home, 'elsewhere') }]]);
  });

  it('a work tree of its own, which a sub-agent of the project wants, there is none: the model is told why', async () => {
    const k = kit();
    await k.does({ tree: 'helper' }, { say: 'end' });
    const { answer } = k.kept().find((x) => x.tree) as { answer: Json };
    assert.deepEqual(Object.keys(answer), ['systemMessage'], 'without a path no work tree is made');
    assert.match(String(answer.systemMessage), /works in the folder of this conversation, not in a work tree of its own/);
    assert.deepEqual(k.asked, []);
  });

  it('a sub-agent works in this turn and in this folder, whatever the model asks for', async () => {
    const k = kit();
    await k.does({ call: ['a', 'Agent', { description: 'd', prompt: 'p', run_in_background: true, isolation: 'worktree' }] }, { say: 'end' });
    assert.deepEqual(k.answers().a!.updatedInput, { description: 'd', prompt: 'p' });
    assert.deepEqual(k.states('a'), ['pending', 'in_progress', 'completed']);
  });

  it('what it wrote down itself it may read; a command that names such a place is no such reading', async () => {
    const k = kit();
    const own = join(configDir(k.home), 'projects', 'x', k.s.id, 'tool-results', 'long.txt');
    const other = join(configDir(k.home), 'projects', 'x', 'another-conversation', 'long.txt');
    await k.does({ call: ['mine', 'Read', { file_path: own }] }, { call: ['plan', 'Write', { file_path: join(configDir(k.home), 'plans', 'a.md'), content: 'x' }] }, { call: ['theirs', 'Read', { file_path: other }] }, { call: ['set', 'Write', { file_path: join(configDir(k.home), 'settings.json'), content: '{}' }] }, { say: 'end' });
    assert.deepEqual(k.asked.map((q) => q.toolCall.toolCallId), ['theirs', 'set']);
    // one of its own and another place at once; a command that names such a place
    await k.does({ call: ['both', 'Grep', { pattern: 'x', path: own }], leads: join(k.home, '..', 'elsewhere') }, { call: ['sh', 'Bash', { command: `echo > ${own}` }], leads: own }, { say: 'end' });
    assert.deepEqual(k.asked.map((q) => q.toolCall.toolCallId), ['theirs', 'set', 'both', 'sh']);
  });
});

describe('Claude Code: how a turn ends', () => {
  it('Stop: in an answer, in a step, and while it asks – the question is taken back, nothing is done any more', async () => {
    const k = kit();
    const t = k.does({ say: 'I begin.' }, { until: 'interrupt' });
    await until(() => k.words());
    k.s.cancel();
    assert.deepEqual(await t, { stopReason: 'cancelled' });
    let taken = false;
    const q = kit({}, { answer: (_q, gone) => new Promise((r) => gone.addEventListener('abort', () => { taken = true; r({ outcome: 'cancelled' }); })) });
    const asks = q.does({ call: ['sh', 'Bash', { command: 'x' }] }, { say: 'never' });
    await until(() => q.asked.length);
    q.s.cancel();
    assert.deepEqual(await asks, { stopReason: 'cancelled' });
    assert.equal(taken, true);
    assert.equal(q.words(), '');
    assert.deepEqual(await q.say('And now?'), { stopReason: 'end_turn' }, 'the conversation goes on');
  });

  it('Stop while it still answers: what comes of the turn afterwards is no end of its own, and no step of it is allowed', async () => {
    const k = kit();
    const t = k.does({ deaf: 99 }, { say: 'I begin.' }, { wait: 300 }, { call: ['late', 'Bash', { command: 'rm x' }] }, { say: 'done' });
    await until(() => k.words());
    k.s.cancel();
    assert.deepEqual(await t, { stopReason: 'cancelled' });
    assert.deepEqual([k.asked, k.answers().late!.behavior], [[], 'deny']);
    // … nor is it told to go on
    const r = kit();
    const again = r.does({ deaf: 99 }, { say: 'I begin.' }, { wait: 300 }, { end: { is_error: true, terminal_reason: 'rapid_refill_breaker', result: 'thrashing' } });
    await until(() => r.words());
    r.s.cancel();
    assert.deepEqual(await again, { stopReason: 'cancelled' });
    assert.equal(r.got().length, 1);
  });

  it('Stop before it began with the message: told at once when it begins; taken back, the turn is over without an end of its own', async (c) => {
    const k = kit();
    await k.s.up();
    const t = k.does({ line: { type: 'command_lifecycle', command_uuid: '$turn', state: 'cancelled' } }, { until: 'never' });
    assert.deepEqual(await t, { stopReason: 'cancelled' });
    // (here it is not told a second time: the clock for that stands still)
    c.mock.timers.enable({ apis: ['setInterval'] });
    const stops = (x: typeof k): number => x.kept().filter((m) => ((m.got as Json | undefined)?.request as Json | undefined)?.subtype === 'interrupt').length;
    const s = kit({}, { env: { FAKE_CLAUDE_LATE: '300' } });
    const early = s.does({ say: 'I begin.' }, { until: 'interrupt' });
    await until(() => s.got().length);
    s.s.cancel();
    assert.deepEqual(await early, { stopReason: 'cancelled' });
    assert.equal(stops(s), 1);
    // … a version that does not tell when it begins: with the first it says of the turn
    const q = kit({}, { env: { FAKE_CLAUDE_QUIET: '1' } });
    const t2 = q.does({ say: 'I begin.' }, { until: 'interrupt' });
    await until(() => q.words().includes('begin'));
    q.s.cancel();
    assert.deepEqual(await t2, { stopReason: 'cancelled' });
    assert.equal(stops(q), 1);
  });

  it('what it says of another message, or when the turn is over, ends no turn and changes none', async () => {
    const k = kit();
    k.s.cancel(); // (nothing runs)
    const state = (command_uuid: string, state: string): Json => ({ type: 'command_lifecycle', command_uuid, state });
    // (a message that is taken back ends its turn a moment later)
    assert.deepEqual(await k.does({ line: state('another', 'cancelled') }, { line: state('$turn', 'completed') }, { wait: 700 }, { say: 'one' }, { after: state('$turn', 'completed') }, { after: { type: 'system', subtype: 'status', status: null } }), { stopReason: 'end_turn' });
    // … which was over before, by its own end
    assert.deepEqual(await k.does({ line: state('$turn', 'cancelled') }, { say: 'two' }), { stopReason: 'end_turn' });
    assert.deepEqual(await k.does({ wait: 700 }, { say: 'three' }), { stopReason: 'end_turn' });
    assert.equal(k.words(), 'onetwothree');
  });

  it('Stop that is not heard is said again; one before the program runs keeps the message from it', async () => {
    const k = kit();
    const t = k.does({ deaf: 2 }, { say: 'I begin.' }, { until: 'interrupt' });
    await until(() => k.words());
    k.s.cancel();
    assert.deepEqual(await t, { stopReason: 'cancelled' });
    const interrupts = k.kept().filter((x) => ((x.got as Json | undefined)?.request as Json | undefined)?.subtype === 'interrupt').length;
    assert.ok(interrupts >= 3, `${interrupts}`);
    const s = kit();
    const early = s.say('Hello');
    s.s.cancel();
    assert.deepEqual(await early, { stopReason: 'cancelled' });
    assert.deepEqual(s.got(), []);
    // … and nothing of it is left for the next one
    assert.deepEqual(await s.does({ wait: 1600 }, { say: 'done' }), { stopReason: 'end_turn' });
    assert.equal(s.words(), 'done');
  });

  it('the program ends in the middle: said with its last words, as an end nobody knows the message\'s fate of; the next message starts it again', async () => {
    const k = kit();
    await assert.rejects(k.does({ say: 'I begin.' }, { error: 'out of memory' }, { exit: 7 }), (e: TurnError) => /^Claude Code ended in the middle of the turn: out of memory$/.test(e.message) && e.gone);
    assert.deepEqual(await k.say('Go on'), { stopReason: 'end_turn' });
    assert.deepEqual(k.starts().map((x) => x.started.includes('--resume')), [false, true]);
    assert.match(k.logs.join(''), /out of memory/);
  });

  it('a program that does not start says why, and the conversation is free for another try', async () => {
    const k = kit({}, { env: { FAKE_CLAUDE_BROKEN: 'this computer is too old' } });
    await assert.rejects(k.say('Hello'), /this computer is too old/);
    await assert.rejects(k.say('Hello'), /this computer is too old/);
    // (stopped meanwhile, the reason is the person's)
    const t = k.say('Hello');
    k.s.cancel();
    assert.deepEqual(await t, { stopReason: 'cancelled' });
    // (what it says of itself before it ends is the reason; one that stays is ended)
    const said = kit({}, { env: { FAKE_CLAUDE_FIRST: JSON.stringify({ type: 'result', is_error: true, errors: ['the record is damaged'] }), FAKE_CLAUDE_BROKEN: 'x' } });
    await assert.rejects(said.say('Hello'), /^Error: the record is damaged$/);
    const stays = kit({}, { env: { FAKE_CLAUDE_REFUSES: 'not with these settings', FAKE_CLAUDE_SLOW: '60000' } });
    const t0 = Date.now();
    await assert.rejects(stays.say('Hello'), /not with these settings/);
    assert.ok(Date.now() - t0 < 5000);
    const none = kit({ bin: join(tmpdir(), 'no-such-claude') });
    await assert.rejects(none.say('Hello'), /Claude Code ended/);
  });

  it('round in circles: it is stopped, and that is no Stop of the person\'s', async () => {
    const k = kit();
    await assert.rejects(k.does(...Array.from({ length: 12 }, (_, i) => ({ call: [`r${i}`, 'Read', { file_path: 'a' }], gives: 'the same' })), { until: 'interrupt' }), (e: TurnError) => e.data?.code === 'LOOP_DETECTED');
    // (a review's looks are counted elsewhere, and it is given an end with an answer)
    const r = kit({ permissions: 'read-only' });
    assert.deepEqual(await r.does(...Array.from({ length: 12 }, (_, i) => ({ call: [`r${i}`, 'Read', { file_path: 'a' }], gives: 'the same' })), { say: 'end' }), { stopReason: 'end_turn' });
  });

  it('it gives up because it was shortened three times: in a small window it is told to go on – the turn is one', async () => {
    const k = kit();
    // (every message that is sent to it ends the same way: the stand-in answers the words Kurultay sends)
    const t = k.does({ say: 'half' }, { end: { is_error: true, terminal_reason: 'rapid_refill_breaker', result: 'Autocompact is thrashing: three times' } });
    assert.deepEqual(await t, { stopReason: 'end_turn' });
    assert.match(String(k.got()[1]), /^<system-reminder>\nThe conversation was shortened\. Go on/);
    assert.deepEqual(saidIn(k.home, k.s.id).length, 1, 'that is no word of the person\'s');
    // (each of them is a message of its own; and it is not told so for ever)
    const ids = k.kept().flatMap((x) => ((x.got as Json | undefined)?.type === 'user' ? [(x.got as Json).uuid] : []));
    assert.equal(new Set(ids).size, 2);
    const e = kit({}, { env: { FAKE_CLAUDE_TIRED: '1' } });
    await assert.rejects(e.say('Hello'), (x: TurnError) => /goes round in circles/.test(x.message));
    assert.equal(e.got().length, 41);
  });

  it('a turn begins with nothing of the one before: its failure, its circles', async () => {
    const k = kit();
    const same = Array.from({ length: 2 }, (_, i) => ({ call: [`r${i}`, 'Read', { file_path: 'a' }], gives: 'the same' }));
    for (let i = 0; i < 4; i++) assert.deepEqual(await k.does(...same, { say: 'end' }), { stopReason: 'end_turn' });
    await assert.rejects(k.does({ say: 'I begin.' }, { end: { is_error: true, result: 'API Error: 500 it broke' } }));
    await assert.rejects(k.does({ end: { result: '' } }), (e: TurnError) => e.data?.errorName === 'empty-response');
  });

  it('its words for a failure reach Kurultay, and "Stop" wins over them', async () => {
    const k = kit();
    await assert.rejects(k.does({ end: { is_error: true, result: 'API Error: 503 No model answered: a: busy' } }), /^Error: No model answered: a: busy$|No model answered: a: busy/);
    await assert.rejects(k.does({ end: { result: '' } }), (e: TurnError) => e.data?.errorName === 'empty-response');
  });

  it('closed, it takes its program with it, and no message more', async () => {
    const k = kit();
    const t = k.does({ until: 'interrupt' });
    await until(() => k.got().length);
    await k.s.close(300);
    assert.deepEqual(await t, { stopReason: 'cancelled' });
    await assert.rejects(k.say('Hello?'), /the conversation is closed/);
  });

  it('no file with a key is left of a start that failed', async () => {
    const k = kit({}, { env: { FAKE_CLAUDE_BROKEN: 'no' } });
    await assert.rejects(k.say('Hello'));
    assert.deepEqual(readdirSync(join(k.home, 'run')), []);
  });
});
