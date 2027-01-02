import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { askedAgent, cliAgent, namedAgent } from '../../src/agents/cli.js';
import { AgentHost, agentsAsked, otherAgent, runnableAgent } from '../../src/agents/host.js';
import { AGENTS, type AgentId } from '../../src/agents/specs.js';
import { ConfigError } from '../../src/config.js';
import { EventBus } from '../../src/util/events.js';
import { config, routerFor } from '../helpers.js';

/** Which agent does a piece of work when the one that is chosen is not on this computer: Claude Code is the person's to install, the others can be taken away. */

describe('the agent that is chosen, and the one that works', () => {
  const kept: NodeJS.ProcessEnv = {};
  let dir = '';
  const there = (...ids: AgentId[]): void => {
    rmSync(join(dir, 'agents'), { recursive: true, force: true });
    for (const id of ids) {
      const file = id === 'claude' ? join(dir, 'agents', 'claude-here') : join(dir, 'agents', id, AGENTS[id].bin());
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'x');
    }
    process.env.KURULTAY_CLAUDE_PATH = join(dir, 'agents', ids.includes('claude') ? 'claude-here' : `none-${Math.random()}`);
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'k-choice-'));
    for (const [k, v] of Object.entries({ KURULTAY_HOME: join(dir, 'home'), KURULTAY_AGENTS_DIR: join(dir, 'agents'), KURULTAY_TEST_AGENT: undefined, KURULTAY_CLAUDE_PATH: undefined })) {
      kept[k] = process.env[k];
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  afterEach(() => {
    for (const [k, v] of Object.entries(kept)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    rmSync(dir, { recursive: true, force: true });
  });

  it('it is there: it works; it is not: the first other one that is, with why; none at all: itself, with why', () => {
    there('opencode', 'qwen', 'claude');
    for (const id of ['opencode', 'qwen', 'claude'] as const) assert.deepEqual(runnableAgent(id), { agent: id });
    there('opencode', 'qwen');
    const r = runnableAgent('claude');
    assert.equal(r.agent, 'opencode');
    // (what is wrong is the person's to put right: the words of Claude Code's own place, not those of the package)
    assert.match(r.missing!, /Claude Code/);
    assert.match(r.missing!, /^Claude Code is not installed on this computer\..*Place of Claude Code/s);
    there('claude');
    assert.equal(runnableAgent('qwen').agent, 'claude', 'the one of the computer can take over, too');
    assert.match(runnableAgent('opencode').missing!, /^OpenCode is missing on this computer/);
    there();
    for (const id of ['opencode', 'qwen', 'claude'] as const) assert.equal(runnableAgent(id).agent, id);
    assert.equal(otherAgent('claude', 'qwen', 'this session'), 'Claude Code cannot be used on this computer – this session goes on with Qwen Code');
  });

  it('a Claude Code that is there and does not start is asked before work is given to it: another agent does it, with the reason; one that is named says it', async () => {
    there('qwen', 'claude');
    const at = process.env.KURULTAY_CLAUDE_PATH = join(dir, 'agents', 'claude.js');
    writeFileSync(at, "console.error('no such instruction'); process.exit(132)");
    assert.deepEqual(runnableAgent('claude'), { agent: 'claude' });
    const notes: string[] = [];
    const of = (agents: Record<string, unknown>, name?: string, use?: 'session' | 'jira') => askedAgent({ agents }, name, use, (s) => notes.push(s));
    assert.equal(await of({ session: 'qwen' }), 'qwen');
    assert.equal(runnableAgent('claude').agent, 'claude', 'only the one that is meant is asked');
    assert.equal(await of({ session: 'qwen', jira: 'claude' }, undefined, 'jira'), 'qwen');
    assert.match(notes.join(), /^Claude Code cannot be used on this computer – this work goes on with Qwen Code\n {2}The Claude Code at .*claude\.js does not start: it ended with 132 and said: no such instruction\./);
    await assert.rejects(of({}, 'claude'), (e) => e instanceof ConfigError && /does not start: it ended with 132/.test(e.message));
    await assert.rejects(askedAgent(undefined, 'claude'), /does not start/);
    await assert.rejects(of({}, 'goose'), /no such agent: goose/);
    process.env.KURULTAY_CLAUDE_PATH = join(dir, 'agents', 'newer.js');
    writeFileSync(process.env.KURULTAY_CLAUDE_PATH, "console.log('2.1.400 (Claude Code)')");
    await agentsAsked();
    assert.equal(await of({}, 'claude'), 'claude');
  });

  it('one that did start, and does not any more behind the same file (an update of it broke): the work that finds it out fails with the reason, and the next one goes to another agent', async () => {
    there('qwen', 'claude');
    const at = process.env.KURULTAY_CLAUDE_PATH = join(dir, 'agents', 'claude.js');
    const tool = join(dir, 'agents', 'tool.js');
    writeFileSync(at, `require(${JSON.stringify(tool)})`);
    writeFileSync(tool, "console.log('2.1.400 (Claude Code)')");
    await agentsAsked(['claude']);
    assert.deepEqual(runnableAgent('claude'), { agent: 'claude' });
    writeFileSync(tool, "console.error('no such instruction'); process.exit(132)");
    await agentsAsked(['claude']);
    assert.equal(runnableAgent('claude').agent, 'claude', 'it is not started for every work');
    const router = routerFor(config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k' }] }), []);
    const host = new AgentHost({ router: () => router, bus: new EventBus(), clientVersion: 'test' });
    try {
      await assert.rejects(host.run('claude', 'x', { cwd: dir, purpose: 'test', label: 'x', permissions: 'read-only', home: join(dir, 'h') }), /does not start: it ended with 132 and said: no such instruction/);
      await agentsAsked(['claude']);
      const r = runnableAgent('claude');
      assert.equal(r.agent, 'qwen');
      assert.match(r.missing!, /does not start: it ended with 132/);
    } finally {
      await host.close();
    }
  });

  it('a command: the agent it names does the work or the command says why it cannot; the one of the settings is replaced, with a line that says so', () => {
    there('qwen');
    const notes: string[] = [];
    const of = (agents: Record<string, unknown> | undefined, name?: string, use?: 'session' | 'jira') => cliAgent({ ...(agents ? { agents } : {}) }, name, use, (s) => notes.push(s));
    assert.throws(() => of({}, 'claude'), (e) => e instanceof ConfigError && /Claude Code/.test(e.message));
    assert.throws(() => namedAgent('goose'), /no such agent: goose \(opencode, qwen, claude\)/);
    assert.throws(() => of({}, ''), /no such agent/);
    assert.equal(of({}, 'qwen'), 'qwen');
    assert.deepEqual(notes, []);
    // the settings: each use has its own; without one it is OpenCode
    assert.equal(of({ session: 'qwen', jira: 'claude' }), 'qwen');
    assert.deepEqual(notes, []);
    assert.equal(of({ session: 'qwen', jira: 'claude' }, undefined, 'jira'), 'qwen');
    assert.match(notes[0]!, /^Claude Code cannot be used on this computer – this work goes on with Qwen Code\n {2}.*Claude Code/s);
    for (const a of [undefined, {}, { session: 7 }, { session: 'goose' }]) assert.equal(of(a), 'qwen');
    assert.match(notes.at(-1)!, /^OpenCode cannot be used/);
    there();
    assert.throws(() => of({ session: 'claude' }), (e) => e instanceof ConfigError && /Claude Code/.test(e.message));
    there('claude');
    notes.length = 0;
    assert.equal(of({ session: 'claude' }), 'claude');
    assert.deepEqual(notes, []);
  });
});
