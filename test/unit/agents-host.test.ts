import { strict as assert } from 'node:assert';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { GatewayKey } from '../../src/agents/gateway.js';
import { agentFor, AgentHost, type RunHandle, type RunOptions } from '../../src/agents/host.js';
import type { AgentSpec, LaunchContext } from '../../src/agents/specs.js';
import { EventBus } from '../../src/util/events.js';
import { caps, config, routerFor, tmpProject, TREE_WAIT } from '../helpers.js';

/** The host starts the agents of the runs: which tools a run gets, whose key ends when, and the terminal interface. */
const FAKE = fileURLToPath(new URL('../fake-acp-agent.js', import.meta.url));

/** a host whose agents are the fake one, with this over its spec */
class FakeHost extends AgentHost {
  over: Partial<AgentSpec> = {};
  readonly launches: LaunchContext[] = [];
  override spec(): AgentSpec {
    return {
      id: 'opencode', title: 'Fake', version: '1.0', acpMcp: true, bin: () => FAKE, modelValue: (m) => m,
      prepare: (ctx) => { this.launches.push(ctx); return { command: process.execPath, args: [FAKE], env: {} }; },
      ...this.over,
    };
  }
}

describe('agent host', () => {
  const open: FakeHost[] = [];
  afterEach(async () => { for (const h of open.splice(0)) await h.close(); });
  const routerOf = (...models: string[]) => routerFor(config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k' }] }), models.map((m) => caps(m, 'e', { images: false, blind: { why: 'refused', said: 'no' } })));
  const setup = async (over: Partial<AgentSpec> = {}, now: { router: ReturnType<typeof routerOf> } = { router: routerOf('m') }) => {
    const host = new FakeHost({ router: () => now.router, bus: new EventBus(), clientVersion: 'test' });
    host.over = over;
    open.push(host);
    const root = tmpProject({});
    const run = (scope: string, o: Partial<RunOptions> = {}): Promise<RunHandle> => host.run('opencode', scope, { cwd: root, home: join(root, 'home'), purpose: 'session', label: scope, ...o });
    const g = await host.gw();
    const get = (key: string): Promise<Response> => fetch(g.toolsUrl, { headers: { authorization: `Bearer ${key}` } });
    const tools = async (h: RunHandle): Promise<string[]> => ((await (await get(h.key)).json()) as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    return { host, root, run, get, tools };
  };

  it('a run somebody watches gives its sub-agents a tool to ask with; one nobody watches, or that only reads, does not', async () => {
    const { run, tools } = await setup({ askPersonTool: true });
    const askPermission = async (): Promise<{ optionId: string }> => ({ optionId: 'once' });
    const own = { name: 'own', description: '', inputSchema: {}, call: () => ({ ok: true, text: '' }) };
    const watched = await run('watched', { askPermission, tools: [own] });
    assert.deepEqual(await tools(watched), ['own', 'ask_person']);
    assert.equal(watched.mcp.length, 1, 'over Kurultay\'s MCP server');
    const reads = await run('reads', { askPermission, permissions: 'read-only' });
    const alone = await run('alone', { tools: [own] });
    assert.deepEqual([await tools(reads), reads.mcp.length, await tools(alone)], [[], 0, ['own']]);
  });

  it('a process serves its scope until it ends: its key ends with it, and the next run starts another', async () => {
    const { host, run, get } = await setup();
    const first = await run('s');
    assert.equal(await run('s'), first);
    assert.equal(host.alive('opencode', 's'), true);
    const { sessionId } = await first.rt.newSession(first.rt.opts.cwd);
    await assert.rejects(first.rt.prompt(sessionId, 'crash'));
    assert.equal((await get(first.key)).status, 401);
    const next = await run('s');
    assert.notEqual(next.key, first.key);
    assert.equal((await get(next.key)).status, 200);
    await host.end('opencode', 's');
    assert.deepEqual([host.alive('opencode', 's'), (await get(next.key)).status], [false, 401]);
  });

  it('a model with a small window the person may choose for this work: the agent can be told its window too, beside a larger model\'s', async () => {
    const router = routerFor(config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k' }] }), [['wide', 65_536], ['mid', 16_000], ['small', 10_000], ['tiny', 7000]].map(([m, contextWindow]) => caps(String(m), 'e', { contextWindow: Number(contextWindow) })));
    const { host, run } = await setup({}, { router });
    const offered = async (scope: string, o: Partial<RunOptions> = {}) => {
      const h = await run(scope, o);
      const g = await host.gw();
      host.active(h, true);
      host.pin(h, 'mid@e');
      const chosen = g.windowFor(h.key);
      host.pin(h, undefined);
      return [chosen, host.launches.at(-1)!.models.map((m) => m.id).filter((m) => m !== 'auto' && m !== 'fast')];
    };
    // (Auto itself counts on the large one only)
    assert.deepEqual(await offered('session'), [16_000, ['auto-65536', 'auto-16000', 'wide@e']]);
    assert.deepEqual(await offered('review', { permissions: 'read-only' }), [16_000, ['auto-65536', 'auto-16000', 'auto-10000', 'wide@e']]);
  });

  it('an agent that runs already works on the models as they are now: settings saved or models tested since it started', async () => {
    const now = { router: routerOf('old') };
    const { host, run } = await setup({}, now);
    const names = async () => (await host.gw()).models().map((m) => m.id).filter((m) => m.endsWith('@e'));
    // (what the gateway has without being asked for: gw() itself brings it up to date)
    const has = () => (host as unknown as { gateway: { router: ReturnType<typeof routerOf> } }).gateway.router;
    const first = await run('s');
    assert.deepEqual(await names(), ['old@e']);
    now.router = routerOf('new');
    assert.equal(await run('s'), first, 'the same process');
    assert.equal(has(), now.router);
    // … and a turn that goes on, from its next request
    now.router = routerOf('newer');
    await host.follow();
    assert.equal(has(), now.router);
    const { router } = now;
    Object.defineProperty(now, 'router', { get: () => { throw new Error('the settings cannot be read'); } });
    await host.follow();
    assert.equal(await run('s'), first, 'its next turn, too');
    assert.equal(has(), router, 'it goes on with what it has');
  });

  it('each message gives a model whose server refused a picture the next one, and the pictures it did not take before', async () => {
    const now = { router: routerOf('m') };
    const { host, run } = await setup({}, now);
    const g = await host.gw();
    const again: string[] = [];
    const real = g.picturesAgain.bind(g);
    g.picturesAgain = (key) => { again.push(key); real(key); };
    const caps = now.router.get('m@e')!.caps;
    const h = await run('s');
    const { sessionId } = await h.rt.newSession(h.rt.opts.cwd);
    assert.deepEqual([caps.images, again], [false, []]);
    // (a turn of its own, and a note in the middle of a work: the same call)
    for (const n of [1, 2]) {
      caps.images = false;
      await h.rt.prompt(sessionId, 'hi');
      assert.deepEqual([caps.images, again], [undefined, Array(n).fill(h.key)]);
    }
  });

  it('the gateway hears of each message and of each step that is done, and in which conversation; and whether a message goes on with the task', async () => {
    const { host, run } = await setup();
    const g = await host.gw();
    const heard: unknown[] = [];
    g.messageGoes = (...a) => void heard.push(a);
    g.stepDone = (key, talk, step) => void heard.push([key, talk, step.paths]);
    const h = await run('s');
    const cwd = h.rt.opts.cwd;
    const [a, b] = [(await h.rt.newSession(cwd)).sessionId, (await h.rt.newSession(join(cwd, 'sub'))).sessionId];
    await h.rt.prompt(a, 'tool');
    await h.rt.prompt(b, 'hi', undefined, undefined, undefined, true);
    // (a note in a Jira work: the words of the person are a task of their own)
    await h.rt.prompt(b, 'hi', undefined, undefined, 'hi', true);
    assert.deepEqual(heard, [[h.key, a, false], [h.key, a, ['/w/a.txt']], [h.key, b, true], [h.key, b, false]]);
  });

  it('nothing to follow before the first run: no gateway is started for it', async () => {
    const host = new FakeHost({ router: () => { throw new Error('not asked'); }, bus: new EventBus(), clientVersion: 'test' });
    open.push(host);
    await host.follow();
    assert.equal((host as unknown as { gateway?: unknown }).gateway, undefined);
  });

  it('an agent started again without its own interface keeps the run\'s key: it reaches the models', async () => {
    const { host, run, get } = await setup();
    host.over = { sideChannel: true, prepare: (ctx) => { host.launches.push(ctx); return { command: process.execPath, args: ctx.side ? ['-e', 'process.exit(1)'] : [FAKE], env: {} }; } };
    const h = await run('s');
    assert.equal(host.launches.length, 3);
    assert.equal((await get(h.key)).status, 200);
  });

  it('a start that fails takes the key back and leaves nothing: the next run starts', async () => {
    const { host, run, get } = await setup({ prepare: (ctx) => { host.launches.push(ctx); return { command: process.execPath, args: ['-e', 'process.exit(1)'], env: {} }; } });
    await assert.rejects(run('s'));
    assert.equal((await get(host.launches[0].apiKey)).status, 401);
    host.over = {};
    assert.equal((await run('s')).rt.alive, true);
  });

  it('an agent that hangs in its start: Stop goes on at once and its process is ended, not waited for until its start gives up; the next run starts its own', { timeout: 30_000 }, async () => {
    const deaf = (ctx: LaunchContext) => ({ command: process.execPath, args: [FAKE], env: { FAKE_DEAF: 'initialize', KEY: ctx.apiKey } });
    const { host, run, get } = await setup({ prepare: (ctx) => { host.launches.push(ctx); return deaf(ctx); } });
    const stop = new AbortController();
    const t0 = Date.now();
    const first = run('s', { signal: stop.signal });
    setTimeout(() => stop.abort(new Error('Stop')), 300);
    await assert.rejects(first, /^Error: Stop$/);
    assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
    // the next message, before the first process is gone: its own start, which the end of the first does not take away
    host.over = { prepare: (ctx) => { host.launches.push(ctx); return { command: process.execPath, args: [FAKE], env: {} }; } };
    const next = await run('s', { signal: new AbortController().signal });
    assert.equal(host.launches.length, 2);
    while ((await get(host.launches[0]!.apiKey)).status !== 401) await new Promise((r) => setTimeout(r, 50));
    assert.ok(Date.now() - t0 < 10_000 + TREE_WAIT, 'the hung one was ended');
    assert.equal(await run('s'), next);
    assert.equal((await get(next.key)).status, 200);
    // stopped already: nothing is started
    await assert.rejects(run('other', { signal: AbortSignal.abort(new Error('Stop')) }), /^Error: Stop$/);
    assert.equal(host.launches.length, 2);
  });

  it('the end of a scope waits for its process that was stopped in its start: when it is over, nothing of it is alive', { timeout: 30_000 }, async () => {
    // (it hears neither the end of its input nor the request to end)
    const deaf = "require('node:fs').writeFileSync(process.argv[1], String(process.pid)); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
    const { host, root, run } = await setup();
    const file = join(root, 'pid');
    host.over = { prepare: () => ({ command: process.execPath, args: ['-e', deaf, file], env: {} }) };
    const stop = new AbortController();
    const first = run('s', { signal: stop.signal }).catch((e: Error) => e);
    while (!existsSync(file) || !readFileSync(file, 'utf8')) await new Promise((r) => setTimeout(r, 20));
    const pid = Number(readFileSync(file, 'utf8'));
    const lives = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
    stop.abort(new Error('Stop'));
    await first;
    assert.equal(lives(), true, 'Stop does not wait for it');
    await host.end('opencode', 's');
    assert.equal(lives(), false);
  });

  it('the app closes while an agent hangs in its start: not waited for until its start gives up', { timeout: 30_000 }, async () => {
    const { host, run } = await setup({ prepare: () => ({ command: process.execPath, args: [FAKE], env: { FAKE_DEAF: 'initialize' } }) });
    const first = run('s').catch((e: Error) => e);
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    await host.close();
    assert.ok(Date.now() - t0 < 6000 + TREE_WAIT, `${Date.now() - t0} ms`);
    assert.ok((await first) instanceof Error);
  });

  it('a hung agent whose turn is stopped ends alone: the others work on, and the next run of its scope starts again', { timeout: 30_000 }, async () => {
    const { host, run } = await setup();
    host.opts.stopMs = 300;
    const [a, b] = [await run('a'), await run('b')];
    const sa = (await a.rt.newSession(a.rt.opts.cwd)).sessionId;
    const sb = (await b.rt.newSession(b.rt.opts.cwd)).sessionId;
    const stop = new AbortController();
    const turn = a.rt.prompt(sa, 'deaf', stop.signal);
    setTimeout(() => stop.abort(), 200);
    assert.equal(await turn, 'cancelled');
    assert.deepEqual([host.alive('opencode', 'a'), host.alive('opencode', 'b')], [false, true]);
    assert.equal(await b.rt.prompt(sb, 'hello'), 'end_turn');
    const again = await run('a');
    assert.notEqual(again, a);
    assert.equal(await again.rt.prompt((await again.rt.newSession(again.rt.opts.cwd)).sessionId, 'hello'), 'end_turn');
  });

  it('a working run is told on the model chosen for it, to the others and not to itself', async () => {
    const { host, run } = await setup();
    const h = await run('s');
    assert.equal(host.held().size, 0);
    host.pin(h, 'm@e');
    host.active(h, true);
    assert.deepEqual([[...host.held()], host.held(h).size], [[['m@e', ['s']]], 0]);
    host.active(h, false);
    assert.equal(host.held().size, 0);
  });

  it('the terminal interface ends with its exit code and its key with it; an agent without one, or not in place, says so', async () => {
    const { host, root, get } = await setup({ interactive: () => ['-e', 'process.exit(7)'] });
    const g = await host.gw();
    const keys: GatewayKey[] = [];
    const real = g.issueKey.bind(g);
    g.issueKey = (k) => { keys.push(k); return real(k); };
    assert.equal(await host.interactive('opencode', root), 7);
    assert.deepEqual(keys.map((k) => k.ownScreen), [true]);
    assert.equal((await get(host.launches[0].apiKey)).status, 401);
    host.over = { interactive: (a) => a, prepare: () => ({ command: join(root, 'gone'), args: [], env: {} }) };
    await assert.rejects(host.interactive('opencode', root), /Fake is not installed/);
    host.over = {};
    await assert.rejects(host.interactive('opencode', root), /Fake has no terminal interface/);
  });

  it('the agent of a work: the chosen one, OpenCode for an unknown one', () => {
    assert.deepEqual([agentFor('qwen'), agentFor('nope'), agentFor(undefined)], ['qwen', 'opencode', 'opencode']);
  });
});
