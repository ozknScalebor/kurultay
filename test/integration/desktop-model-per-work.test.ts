import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * One model, one work: two works at once (two sessions with the same agent, a session and a
 * review…) never share a model; a model chosen for a session that another work runs on is used
 * once it is free; the model list says which work a model runs for.
 */

const steps = (log: WorkLogSnapshot) => log.stages.flatMap((s) => s.lines);

describe('desktop: one model for one work at a time', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-model-per-work', ['m1', 'm2']);
    svc = kit.service();
  });
  after(async () => kit?.close());

  it('two sessions with the same agent at once work on two models; the second one says which work the first model runs for', async () => {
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
    const models = (await svc.call('models.list')) as { models: Array<{ name: string; works?: string }> };
    const first = [...served.get('first')!][0];
    assert.deepEqual(models.models.filter((m) => m.works).map((m) => [m.name, m.works]), [[first, 'the session "The first work"']], 'the list says which work holds the model');
    const { id: two } = (await svc.call('sessions.start', { project: b, text: 'The second work' })) as { id: string };
    const s2 = await kit.ended(svc, two);
    assert.equal(s2.turns[0].answer, 'second done');
    assert.deepEqual([...served.get('second')!], [first === 'm1' ? 'm2' : 'm1'], 'the second session never asked the first one\'s model');
    release();
    const s1 = await kit.ended(svc, one);
    assert.equal(s1.turns[0].answer, 'first done');
    assert.deepEqual([...served.get('first')!], [first]);
    const free = (await svc.call('models.list')) as { models: Array<{ works?: string }> };
    assert.ok(free.models.every((m) => !m.works), 'both works ended: no model is held');
  });

  it('a model chosen for a session that another work runs on: the session says so and works on a free one until it is free', async () => {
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
    assert.ok(served.get('chosen')!.every((m) => m !== taken), `never on the busy one: ${served.get('chosen')}`);
    const line = steps(s.turns[0].log).find((l) => l.k === 'model');
    assert.match(line?.what ?? '', new RegExp(`^${taken} \\(your choice\\) works for the session "Keep busy" now – m\\d until it is free$`));
    release();
    await kit.ended(svc, busy);
  });
});
