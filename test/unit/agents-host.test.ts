import { strict as assert } from 'node:assert';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { agentFor, AgentHost, type RunHandle, type RunOptions } from '../../src/agents/host.js';
import type { AgentSpec, LaunchContext } from '../../src/agents/specs.js';
import { EventBus } from '../../src/util/events.js';
import { caps, config, routerFor, tmpProject } from '../helpers.js';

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
  const setup = async (over: Partial<AgentSpec> = {}) => {
    const router = routerFor(config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k' }] }), [caps('m', 'e')]);
    const host = new FakeHost({ router: () => router, bus: new EventBus(), clientVersion: 'test' });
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

  it('an agent started again without its own interface keeps the run\'s key: it reaches the models', async () => {
    const { host, run, get } = await setup();
    host.over = { sideChannel: true, prepare: (ctx) => { host.launches.push(ctx); return { command: process.execPath, args: ctx.side ? ['-e', 'process.exit(1)'] : [FAKE], env: {} }; } };
    const h = await run('s');
    assert.equal(host.launches.length, 2);
    assert.equal((await get(h.key)).status, 200);
  });

  it('a start that fails takes the key back and leaves nothing: the next run starts', async () => {
    const { host, run, get } = await setup({ prepare: (ctx) => { host.launches.push(ctx); return { command: process.execPath, args: ['-e', 'process.exit(1)'], env: {} }; } });
    await assert.rejects(run('s'));
    assert.equal((await get(host.launches[0].apiKey)).status, 401);
    host.over = {};
    assert.equal((await run('s')).rt.alive, true);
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
    assert.equal(await host.interactive('opencode', root), 7);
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
