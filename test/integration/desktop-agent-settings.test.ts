import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { LocalReviewState } from '../../src/desktop/local-review.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';
import { brokenClaude, CLAMP_PROJECT } from '../helpers.js';

/**
 * Settings › Agents as the agent runs feel them: which agent works in a session, what it asks
 * before, the build commands it is told, and the user's own MCP servers it is given.
 */

const FAKE_MCP = fileURLToPath(new URL('../fake-mcp-server.js', import.meta.url));

describe('desktop: Settings › Agents', () => {
  let kit: DesktopAgentKit;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-agent-settings');
  });
  after(async () => kit?.close());

  const settings = (v: Record<string, unknown>) => writeFileSync(join(kit.home, 'settings.json'), JSON.stringify(v));
  const ended = (svc: DesktopService, id: string) => until(async () => {
    const s = await kit.session(svc, id);
    return !s.running && s.turns.length ? s : undefined;
  }, 120_000, 'the end of the turn');

  it('the session agent and "Ask before": Qwen Code for sessions, every edit asked', async () => {
    settings({ agents: { session: 'qwen', permissions: 'ask-all' } });
    const svc = kit.service();
    const root = kit.project(CLAMP_PROJECT);
    kit.script = ({ step }) => [write('notes.txt', 'x\n'), say('Written.')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Write a note' })) as { id: string };
    // the edit inside the project is asked under "Everything"
    const ask = await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    assert.match(JSON.stringify(ask.questions[0]), /notes\.txt/);
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const s = await ended(svc, id);
    assert.equal(s.agent?.id, 'qwen');
    assert.ok(existsSync(join(root, 'notes.txt')));
  });

  it('a new agent session is told the build and test commands (the project\'s own win), and gets the user\'s MCP servers', async () => {
    const log = join(kit.home, 'mcp.log');
    settings({ verify: { build: 'make all', lint: 'make lint' }, mcp: { servers: { tracker: { command: process.execPath, args: [FAKE_MCP, log] }, off: { command: process.execPath, args: [FAKE_MCP], enabled: false } } } });
    const svc = kit.service();
    const root = kit.project({ ...CLAMP_PROJECT, 'kurultay.config.json': JSON.stringify({ verify: { test: 'node test.js' } }) });
    let tools: string[] = [];
    kit.script = ({ step, req }) => {
      if (step === 0) tools = ((req.tools as Array<{ function: { name: string } }> | undefined) ?? []).map((t) => t.function.name);
      return [{ toolCall: { name: 'tracker_review_comment', args: { file: 'README.md', line: 1, body: 'from the session' } } }, say('Recorded.')][step];
    };
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Record it' })) as { id: string };
    // a tool of the user's server is asked like any other step (only Kurultay's own are not)
    const ask = await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    assert.match(JSON.stringify(ask.questions[0]), /tracker_review_comment/);
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    await ended(svc, id);
    const first = String(kit.turns.at(-1)!.messages.findLast((m) => m.role === 'user')?.content ?? '');
    assert.match(first, /## Build and tests of this project\n.*\n- Build: `make all`\n- Tests: `node test\.js`\n- Lint: `make lint`/);
    assert.ok(tools.includes('tracker_review_comment'), `the user's server is given (${tools.join(', ')})`);
    assert.ok(!tools.some((t) => t.startsWith('off_')), 'a switched-off server is not');
    assert.deepEqual(JSON.parse(readFileSync(log, 'utf8').trim()), { name: 'review_comment', arguments: { file: 'README.md', line: 1, body: 'from the session' } });
  });

  it('on Windows the agent is told which shell its commands run in: its own bash, where its settings name one', async () => {
    for (const [shell, note] of [['bash', /runs Windows\nCommands run in your own bash/], ['pwsh', /runs Windows\nCommands run on Windows: Unix tools/]] as const) {
      settings({ agentCore: { opencode: { shell } } });
      const svc = kit.service({ agentPlatform: 'win32' });
      kit.script = () => say('Here.');
      const { id } = (await svc.call('sessions.start', { project: kit.project(CLAMP_PROJECT), text: 'Hi' })) as { id: string };
      await ended(svc, id);
      assert.match(String(kit.turns.at(-1)!.messages.findLast((m) => m.role === 'user')?.content ?? ''), note, shell);
    }
  });

  it('an agent no longer in the package (Goose, Cline, Oh My Pi in 0.5.1) set in settings.json: its work goes to OpenCode', async () => {
    settings({ agents: { session: 'goose', jira: 'cline', review: 'omp' } });
    const svc = kit.service();
    const list = (await svc.call('agents.list')) as { agents: Array<{ id: string; uses: string[] }> };
    assert.deepEqual(Object.fromEntries(list.agents.map((a) => [a.id, a.uses])), { opencode: ['session', 'jira', 'review'], qwen: [], claude: [] });
    const root = kit.project(CLAMP_PROJECT);
    kit.script = () => say('Here.');
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Hi' })) as { id: string };
    assert.equal((await ended(svc, id)).agent?.id, 'opencode');
  });

  it('the Agents tab: the list with what each is used for, Check, and Agent Core saved, shown and reset', async () => {
    settings({ agents: { session: 'qwen', jira: 'qwen' } });
    const svc = kit.service();
    const list = (await svc.call('agents.list')) as { agents: Array<{ id: string; installed: boolean; uses: string[] }> };
    assert.deepEqual(list.agents.map((a) => a.id), ['opencode', 'qwen', 'claude']);
    assert.deepEqual(Object.fromEntries(list.agents.map((a) => [a.id, a.uses])), { opencode: ['review'], qwen: ['session', 'jira'], claude: [] });
    assert.ok(list.agents.every((a) => a.installed));
    // Check: the agent starts and answers the handshake; no model is asked
    const asked = kit.turns.length;
    const ok = (await svc.call('agents.check', { id: 'qwen' })) as { ok: boolean; version?: string };
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(kit.turns.length, asked);
    await assert.rejects(svc.call('agents.check', { id: 'nope' }), /no such agent: nope/);
    // Agent Core: a setting of the agent's own, kept in settings.json; a locked one and an unknown one are refused
    const core = (await svc.call('agents.core', { id: 'opencode' })) as { fields: Array<{ key: string; type: string; locked?: string; options?: string[] }>; changed: number };
    assert.equal(core.changed, 0);
    const free = core.fields.find((f) => !f.locked && f.type === 'boolean')!;
    const locked = core.fields.find((f) => f.locked)!;
    assert.ok(free && locked, 'the schema has free and locked settings');
    const saved = (await svc.call('agents.core.save', { id: 'opencode', values: { [free.key]: true, [locked.key]: 'x', 'no.such.key': 1 } })) as { changed: number; problems: string[] };
    assert.equal(saved.changed, 1);
    assert.equal(saved.problems.length, 2, saved.problems.join('; '));
    assert.equal(JSON.parse(readFileSync(join(kit.home, 'settings.json'), 'utf8')).agentCore.opencode[free.key], true);
    const launch = (await svc.call('agents.core.launch', { id: 'opencode' })) as { files: unknown; args: string[] };
    assert.ok(Array.isArray(launch.args));
    assert.match(JSON.stringify(launch.files), new RegExp(free.key.split('.').at(-1)!));
    const reset = (await svc.call('agents.core.reset', { id: 'opencode' })) as { changed: number };
    assert.equal(reset.changed, 0);
    await assert.rejects(svc.call('agents.core', { id: 'nope' }), /no such agent/);
  });

  it('Claude Code is chosen and is not on this computer: a session and a review go on with another agent and say so, with where it is looked for; with none at all they say why', async () => {
    settings({ agents: { session: 'claude', review: 'claude' } });
    const svc = kit.service();
    const why = 'Kurultay did not find Claude Code on this computer.';
    const own = svc as unknown as { runnable?: unknown };
    const line = (what: string) => `Claude Code cannot be used on this computer – ${what} goes on with Qwen Code`;
    const root = kit.project(CLAMP_PROJECT);
    writeFileSync(join(root, 'README.md'), 'another word\n');
    /** what the person reads while it runs */
    const read = new Set<string>();
    const review = async (): Promise<LocalReviewState> => {
      await svc.call('local.start', { root });
      return until(async () => {
        const r = ((await svc.call('local.get', { root })) as { review: LocalReviewState | null }).review;
        for (const l of r?.activity ?? []) read.add(l);
        return r && r.status !== 'running' ? r : undefined;
      }, 60_000, 'the end of the review');
    };
    kit.script = () => ({ ...say('Here.'), delayMs: 500 });
    try {
      own.runnable = () => ({ agent: 'qwen', missing: why });
      const { id } = (await svc.call('sessions.start', { project: root, text: 'Hi' })) as { id: string };
      const s = await ended(svc, id);
      assert.deepEqual([s.status, s.agent?.id], ['done', 'qwen'], JSON.stringify(s.turns[0].result));
      assert.match(JSON.stringify(s.turns[0].log), new RegExp(`${line('this session')}".*${why}`));
      const r = await review();
      assert.equal(r.status, 'done', JSON.stringify(r));
      assert.match(r.agent ?? '', /Qwen Code/);
      assert.ok(read.has(`${line('this review')}: ${why}`), [...read].join('\n'));
      // (no other one either)
      own.runnable = () => ({ agent: 'claude', missing: why });
      const alone = (await svc.call('sessions.start', { project: root, text: 'Hi' })) as { id: string };
      assert.deepEqual((await ended(svc, alone.id)).turns[0].result?.error, why);
      const none = await review();
      assert.deepEqual([none.status, none.error], ['failed', why]);
    } finally {
      delete own.runnable;
    }
  });

  it('a Claude Code that is there and does not start is asked before a session, a review and the list of the agents: the reason is its own words, and no work is begun with it', async () => {
    settings({ agents: { session: 'claude', review: 'claude' } });
    const svc = kit.service();
    const root = kit.project(CLAMP_PROJECT);
    writeFileSync(join(root, 'README.md'), 'another word\n');
    // what it knows of the agent when it chooses the one that does the work
    const own = svc as unknown as { runnable?: (id: string) => { missing?: string } };
    const { runnable } = own;
    const known: Array<string | undefined> = [];
    own.runnable = (id) => { const r = runnable!.call(svc, id); known.push(r.missing); return r; };
    await brokenClaude('GLIBC_2.38 not found', async (reason) => {
      const list = (await svc.call('agents.list', {})) as { agents: Array<{ id: string; installed: boolean; missing?: string }> };
      assert.deepEqual(list.agents.filter((a) => a.id === 'claude').map((a) => [a.installed, a.missing]), [[false, reason]]);
    });
    await brokenClaude('no such instruction', async (reason) => {
      const { id } = (await svc.call('sessions.start', { project: root, text: 'Hi' })) as { id: string };
      assert.equal((await ended(svc, id)).turns[0].result?.error, reason);
      assert.equal(known.splice(0)[0], reason);
    });
    await brokenClaude('not signed', async (reason) => {
      await svc.call('local.start', { root });
      const r = await until(async () => { const { review } = (await svc.call('local.get', { root })) as { review: LocalReviewState | null }; return review && review.status !== 'running' ? review : undefined; }, 60_000, 'the end of the review');
      assert.deepEqual([r.status, r.error], ['failed', reason]);
      assert.equal(known[0], reason);
    });
    delete own.runnable;
  });

  it('Check of an agent that is not in the package starts the program itself: one that is there and cannot run is not "ready"', async () => {
    const svc = kit.service();
    const check = async (id: string): Promise<{ ok: boolean; error?: string }> => (await svc.call('agents.check', { id })) as { ok: boolean; error?: string };
    assert.equal((await check('claude')).ok, true);
    process.env.TEST_AGENT_REFUSE = 'claude native binary not installed';
    try {
      const r = await check('claude');
      assert.equal(r.ok, false);
      assert.match(r.error ?? '', /claude native binary not installed/);
      // (one of the package answers for itself: no conversation is opened for it)
      assert.equal((await check('qwen')).ok, true);
    } finally {
      delete process.env.TEST_AGENT_REFUSE;
    }
  });

  it('two steps asked at the same time (an agent that runs tools in parallel): each is asked in turn, none is lost', async () => {
    settings({ agents: { session: 'qwen', permissions: 'ask-commands' } });
    const svc = kit.service();
    const root = kit.project(CLAMP_PROJECT);
    const mk = (f: string) => `node -e "require('fs').writeFileSync('${f}','1')"`;
    kit.script = ({ step }) => [{ toolCall: { name: 'run_parallel', args: { commands: [mk('one.txt'), mk('two.txt')] } } }, say('Both ran.')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Run both' })) as { id: string };
    const asked: string[] = [];
    for (let i = 0; i < 2; i++) {
      const ask = await until(async () => {
        const a = (await kit.session(svc, id)).ask;
        return a && !asked.includes(JSON.stringify(a.questions)) ? a : undefined;
      }, 60_000, `question ${i + 1}`);
      asked.push(JSON.stringify(ask.questions));
      await svc.call('sessions.reply', { id, answers: ['Allow'] });
    }
    const s = await ended(svc, id);
    assert.ok(existsSync(join(root, 'one.txt')) && existsSync(join(root, 'two.txt')), 'both commands ran');
    assert.match(asked.join('\n'), /one\.txt/);
    assert.match(asked.join('\n'), /two\.txt/);
    assert.equal(s.turns.at(-1)?.answer, 'Both ran.');
  });
});
