import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * Works share models: two works at once (two sessions with the same agent, a session and a
 * review, a session and the Jira work) may run on the same model at the same time – none waits
 * for another; the model list says which works a model runs for, as information only.
 */

const steps = (log: WorkLogSnapshot) => log.stages.flatMap((s) => s.lines);

describe('desktop: works share a model', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-model-per-work', ['m1', 'm2']);
    svc = kit.service();
  });
  after(async () => kit?.close());

  it('two sessions with the same agent on Auto at once: the second takes the free model and works side by side; the list tells each', async () => {
    const served = new Map<string, Set<string>>();
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    kit.script = ({ user, req }) => {
      const who = /first/.test(user) ? 'first' : /second/.test(user) ? 'second' : 'other';
      served.set(who, (served.get(who) ?? new Set()).add(req.model));
      // the first session's model keeps working until the test lets it go
      if (who === 'first') return { ...say('first done'), after: held } as MockReply;
      return say(`${who} done`);
    };
    const a = kit.project({ 'a.txt': 'a\n' });
    const b = kit.project({ 'b.txt': 'b\n' });
    const { id: one } = (await svc.call('sessions.start', { project: a, text: 'The first work' })) as { id: string };
    await until(async () => served.get('first'), 60_000, 'the first session asks its model');
    const first = [...served.get('first')!][0];
    const { id: two } = (await svc.call('sessions.start', { project: b, text: 'The second work' })) as { id: string };
    // the second ends while the first still waits for its answer: on the other model, not after it
    const s2 = await kit.ended(svc, two);
    assert.equal(s2.turns[0].answer, 'second done');
    const second = [...served.get('second')!];
    assert.equal(second.length, 1);
    assert.notEqual(second[0], first, 'Auto: the free model, not the first one\'s');
    assert.ok(!steps(s2.turns[0].log).some((l) => /waiting for a free model/.test(l.what)), 'it did not wait for a free model');
    const line = steps(s2.turns[0].log).find((l) => l.k === 'model');
    assert.equal(line?.what, `works on ${second[0]} (Auto: the best free model)`);
    const models = (await svc.call('models.list')) as { best?: string; models: Array<{ name: string; works?: string[] }> };
    assert.deepEqual(models.models.filter((m) => m.works).map((m) => [m.name, m.works]), [[first, ['the session "The first work"']]], 'the list says which works run on the model');
    assert.equal(models.best, second[0], 'the picker\'s Auto names the free one');
    assert.equal((await svc.call('sessions.get', { id: one }) as { running: boolean }).running, true, 'the first still works');
    release();
    const s1 = await kit.ended(svc, one);
    assert.equal(s1.turns[0].answer, 'first done');
    assert.deepEqual([...served.get('first')!], [first]);
    const free = (await svc.call('models.list')) as { models: Array<{ works?: string[] }> };
    assert.ok(free.models.every((m) => !m.works), 'both works ended: no model is told busy');
  });

  it('a model chosen for a session that another work runs on: it works on it at once, and says who else does', async () => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const served = new Map<string, string[]>();
    kit.script = ({ user, req }) => {
      const who = /busy/.test(user) ? 'busy' : 'chosen';
      served.set(who, [...(served.get(who) ?? []), req.model]);
      return who === 'busy' ? ({ ...say('busy done'), after: held } as MockReply) : say('chosen done');
    };
    const a = kit.project({ 'a.txt': 'a\n' });
    const b = kit.project({ 'b.txt': 'b\n' });
    const { id: busy } = (await svc.call('sessions.start', { project: a, text: 'Keep busy' })) as { id: string };
    await until(async () => served.get('busy'), 60_000, 'the busy session asks its model');
    const taken = served.get('busy')![0];
    const { id: chosen } = (await svc.call('sessions.start', { project: b, text: 'Use my model', model: taken })) as { id: string };
    const s = await kit.ended(svc, chosen);
    assert.equal(s.turns[0].answer, 'chosen done');
    assert.ok(served.get('chosen')!.every((m) => m === taken), `only on the chosen one: ${served.get('chosen')}`);
    const line = steps(s.turns[0].log).find((l) => l.k === 'model');
    assert.equal(line?.what, `works on ${taken} (your choice)`);
    assert.deepEqual(line?.logs, [`${taken} also works for the session "Keep busy" – works share a model`]);
    release();
    await kit.ended(svc, busy);
  });
});
