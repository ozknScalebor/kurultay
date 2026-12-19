import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { stateDirFor } from '../../src/config.js';
import { desktopAgentKit, say, type DesktopAgentKit } from '../desktop-agent.js';
import type { DesktopService } from '../../src/desktop/service.js';

/**
 * What each turn's steps say before the agent's own: the model and the agent once – again only when they change; a
 * folder that cannot be recorded is said once in a session (with why), and not tried again on each turn.
 */

describe('the steps of a turn: said when new', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-turnsteps', ['m1', 'm2']);
    svc = kit.service();
    kit.script = () => say('OK');
  });
  after(async () => kit?.close());

  const steps = async (id: string, i: number) => (await kit.session(svc, id)).turns[i].log.stages.flatMap((x) => x.lines).map((l) => l.what);
  async function turn(id: string, text: string, n: number) {
    await svc.call('sessions.send', { id, text });
    await kit.ended(svc, id);
    const s = await kit.session(svc, id);
    assert.equal(s.turns.length, n);
    return steps(id, n - 1);
  }

  it('a folder recorded: the first turn says so; the next turns not; the model and the agent – once, and when the model changes', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const { id } = (await svc.call('sessions.start', { project: root, text: 'One' })) as { id: string };
    await kit.ended(svc, id);
    const first = await steps(id, 0);
    assert.ok(first.some((x) => /^recording the project folder before the first turn/.test(x)), first.join(' | '));
    assert.ok(first.some((x) => /^works on m\d \(Auto: the best free model\)$/.test(x)), first.join(' | '));
    assert.ok(first.some((x) => / works on it$/.test(x)), first.join(' | '));
    const second = await turn(id, 'Two', 2);
    assert.deepEqual(second.filter((x) => /recording the project folder|^works on |works on it$|cannot be shown or discarded/.test(x)), [], `nothing said again: ${second.join(' | ')}`);
    // another model chosen: said
    await svc.call('sessions.setModel', { id, model: 'm2' });
    const third = await turn(id, 'Three', 3);
    assert.deepEqual(third.filter((x) => /^works on /.test(x)), ['works on m2 (your choice)']);
    assert.equal(third.filter((x) => /works on it$/.test(x)).length, 0, 'the agent is the same');
    const fourth = await turn(id, 'Four', 4);
    assert.equal(fourth.filter((x) => /^works on /.test(x)).length, 0);
  });

  it('a folder that cannot be recorded: said once in a session, with why – not tried again on the next turns; a new session says it once too', async () => {
    const root = kit.project({ 'a.txt': 'a\n' }, { git: false });
    // its record cannot be made: where the store goes is a file
    const state = stateDirFor(root);
    mkdirSync(state, { recursive: true });
    writeFileSync(join(state, 'snapshot.git'), 'not a folder');
    const { id } = (await svc.call('sessions.start', { project: root, text: 'One' })) as { id: string };
    await kit.ended(svc, id);
    const first = await steps(id, 0);
    assert.deepEqual(first.filter((x) => /cannot be shown or discarded/.test(x)), ['the project folder could not be recorded – the turn\'s changes cannot be shown or discarded']);
    const said = (await kit.session(svc, id)).turns[0].log.stages.flatMap((x) => x.lines).find((l) => /could not be recorded/.test(l.what));
    assert.ok(said && said.logs.length > 0, 'why: in its detail');
    // not tried again this run of the app: the obstacle gone, nothing is recorded on the next turns
    rmSync(join(state, 'snapshot.git'));
    for (const [text, n] of [['Two', 2], ['Three', 3]] as const) {
      const later = await turn(id, text, n);
      assert.deepEqual(later.filter((x) => /recording the project folder|cannot be shown or discarded/.test(x)), [], `turn ${n}: ${later.join(' | ')}`);
    }
    assert.equal(existsSync(join(state, 'snapshot.git', 'HEAD')), false, 'not tried again');
    const { id: other } = (await svc.call('sessions.start', { project: root, text: 'Again' })) as { id: string };
    await kit.ended(svc, other);
    assert.deepEqual((await steps(other, 0)).filter((x) => /recording the project folder|cannot be shown or discarded/.test(x)), ['the project folder could not be recorded – the turn\'s changes cannot be shown or discarded']);
  });
});
