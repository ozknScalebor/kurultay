import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { LocalReviewState } from '../../src/desktop/local-review.js';
import type { DesktopService } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, reviewerTurn, say, until, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * An agent and a model whose context window is too small for it: said in one line where they are chosen, and – when no
 * other model can take the work either – the run is not started, with the same words. A model that only just holds it is
 * said as well, and works.
 */

type Says = { text?: string; stops?: boolean };
const steps = (log: WorkLogSnapshot) => log.stages.flatMap((s) => s.lines).filter((l) => l.k === 'model').map((l) => l.what);

describe('desktop: an agent in a small context window', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  const sizes: Record<string, number> = { tiny: 8192, narrow: 16_384, wide: 65_536 };
  const says = (work: string, agent: string, model = '') => svc.call('agents.window', { work, agent, model }) as Promise<Says>;
  /** the models of the settings (their windows are known, as after the quick test) */
  const models = (...ids: string[]) => writeFileSync(join(kit.home, 'config.json'), JSON.stringify({ endpoints: [{ name: 'e', baseUrl: kit.mock.url, apiKey: 'REAL', models: ids.map((id) => ({ id, contextWindow: sizes[id] })) }], skills: { includeUser: false } }));
  const local = async (root: string) => ((await svc.call('local.get', { root })) as { review: LocalReviewState | null }).review;

  before(async () => {
    kit = await desktopAgentKit('k-agent-window', Object.entries(sizes).map(([id, ctx]) => ({ id, ctx })));
    kit.script = ({ req }) => reviewerTurn(req, /You review a change in a project/, () => ({ content: '', toolCall: { name: 'finish', args: { summary: 'looked at' } } })) ?? say('Done.');
    svc = kit.service();
  });
  after(async () => kit?.close());

  it('the line names the model, its window, what the agent needs and what to choose; a window large enough says nothing', async () => {
    models('tiny');
    assert.deepEqual(await says('session', 'qwen'), { stops: true, text: 'tiny\'s context window is 8K tokens, Qwen Code needs about 15K for a session: choose a model with a larger window.' });
    assert.deepEqual(await says('review', 'qwen', 'tiny'), { stops: true, text: 'tiny\'s context window is 8K tokens, Qwen Code needs about 10K for a review: choose OpenCode, which needs less, or a model with a larger window.' });
    assert.equal((await says('review', 'opencode')).stops, false);
    models('narrow');
    const tight = await says('session', 'qwen');
    assert.equal(tight.stops, false);
    assert.match(tight.text!, /^narrow's context window is 16K tokens: just enough for Qwen Code, .* From 24K on it seldom does\.$/);
    assert.deepEqual(await says('review', 'qwen'), {});
    models('wide');
    for (const work of ['session', 'review']) for (const agent of ['qwen', 'opencode', '']) assert.deepEqual(await says(work, agent), {});
  });

  it('no model can take it: neither a session nor a review starts, and the review that is there stays', async () => {
    const root = kit.project({ 'a.js': 'export const a = 1;\n' });
    writeFileSync(join(root, 'a.js'), 'export const a = 2;\n');
    models('wide');
    await svc.call('local.start', { root, agent: 'qwen' });
    await until(async () => (await local(root))?.status !== 'running' || undefined, 60_000, 'the review');
    assert.equal((await local(root))?.summary, 'looked at');
    models('tiny');
    const { text } = await says('session', 'qwen');
    const sessions = async () => ((await svc.call('projects.list')) as Array<{ path: string; sessions: unknown[] }>).find((p) => p.path === root)?.sessions.length;
    const before = await sessions();
    await assert.rejects(svc.call('sessions.start', { project: root, text: 'Look', agent: 'qwen' }), { message: text });
    assert.equal(await sessions(), before);
    await assert.rejects(svc.call('local.start', { root, agent: 'qwen' }), { message: (await says('review', 'qwen')).text });
    assert.equal((await local(root))?.summary, 'looked at');
  });

  it('a session whose models were changed meanwhile: its next message is not sent, and is sent once a model holds the agent', async () => {
    models('narrow');
    const root = kit.project({ 'a.js': 'export const a = 1;\n' });
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Look', agent: 'qwen' })) as { id: string };
    const first = await kit.ended(svc, id);
    assert.equal(first.turns[0].answer, 'Done.');
    models('tiny');
    await assert.rejects(svc.call('sessions.send', { id, text: 'Go on' }), { message: (await says('session', 'qwen')).text });
    assert.equal((await kit.session(svc, id)).turns.length, 1);
    models('narrow');
    await svc.call('sessions.send', { id, text: 'Go on' });
    assert.equal((await kit.ended(svc, id)).turns[1].answer, 'Done.');
  });

  it('the models were changed while a message waited for the turn that runs: it ends with the same words, the agent is not asked', async () => {
    models('narrow');
    const root = kit.project({ 'a.js': 'export const a = 1;\n' });
    const script = kit.script;
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let asked = false;
    kit.script = ({ user }) => (/Look/.test(user) ? (asked = true, { ...say('Done.'), after: held } as MockReply) : say('Never asked.'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Look', agent: 'qwen' })) as { id: string };
    await until(() => asked, 60_000, 'the first turn asks its model');
    await svc.call('sessions.send', { id, text: 'Go on' });
    models('tiny');
    release();
    const s = await until(async () => { const x = await kit.ended(svc, id); return x.turns.length === 2 ? x : undefined; }, 60_000, 'the second turn');
    kit.script = script;
    assert.equal(s.turns[1].result?.error, (await says('session', 'qwen')).text);
    assert.ok(!s.turns[1].answer);
  });

  it('the model chosen is too small and another one holds the agent: the line says which one works, and it does', async () => {
    models('tiny', 'wide');
    const said = await says('session', 'qwen', 'tiny');
    assert.equal(said.stops, false);
    assert.match(said.text!, /^tiny's context window is 8K tokens, Qwen Code needs about 15K .* Until then wide works on it\.$/);
    // (Auto takes the one that holds it)
    assert.deepEqual(await says('session', 'qwen'), {});
    const root = kit.project({ 'a.js': 'export const a = 1;\n' });
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Look', agent: 'qwen', model: 'tiny' })) as { id: string };
    const s = await kit.ended(svc, id);
    assert.equal(s.turns[0].answer, 'Done.');
    assert.deepEqual(steps(s.turns[0].log).slice(0, 1), ['tiny (your choice) cannot work with an agent – its context window (8192 tokens) is too small for Qwen Code; wide works on it']);
  });
});
