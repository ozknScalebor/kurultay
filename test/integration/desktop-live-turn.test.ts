import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { LogStep, WorkLogChanges } from '../../src/desktop/worklog.js';
import { desktopAgentKit, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * While a turn runs its log changes several times a second. The window is told that only the running turn went on, and
 * reads that turn with what its log has new – the whole session (every turn, every log) read and drawn at each step
 * held the window up: it did not scroll.
 */

interface Live { running: boolean; count: number; turns?: unknown; turn?: { id: string; text: string; log?: unknown }; log?: WorkLogChanges }

describe('desktop: the running turn is read by itself', () => {
  let kit: DesktopAgentKit;
  before(async () => { kit = await desktopAgentKit('k-desktop-live'); });
  after(async () => kit?.close());

  it('its steps are told as changes of the running turn, each sent once; none runs: no turn', async () => {
    const svc = kit.service({ quietMs: 60_000 });
    const root = kit.project({ 'a.txt': 'a\n' });
    let letGo = () => {};
    const held = new Promise<void>((r) => (letGo = r));
    kit.script = ({ user, step }) => (/Write two/.test(user) ? [write('one.txt', '1\n'), { ...write('two.txt', '2\n'), after: held }][step] ?? say('Both are written.') : say('Hello.'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Say hello' })) as { id: string };
    await kit.ended(svc, id);
    const told: Array<{ topic: string; id: string; live?: boolean }> = [];
    svc.on('change', (c) => told.push(c));
    await svc.call('sessions.send', { id, text: 'Write two' });
    const live = (have?: WorkLogChanges) => svc.call('sessions.live', { id, ...(have ? { log: have.uid, rev: have.rev } : {}) }) as Promise<Live>;
    const known = new Map<number, LogStep>();
    let last: Live | undefined;
    const read = async () => {
      last = await live(last?.log);
      for (const [n, s] of last.log?.steps ?? []) known.set(n, s);
      return last;
    };
    await until(async () => (await read(), [...known.values()].some((s) => /one\.txt/.test(s.what) && s.logs.some((l) => l === '+1'))), 60_000, 'the first step');
    assert.equal(last!.running, true);
    assert.equal(last!.count, 2);
    assert.equal(last!.turn!.text, 'Write two');
    assert.equal(last!.turn!.log, undefined, 'the log is not sent a second time with the turn');
    assert.equal(last!.turns, undefined, 'the other turns are not sent');
    // (the agent waits for the model now: once its last step has come there is nothing new)
    await until(async () => (await read()).log!.steps.length === 0, 10_000, 'a read with nothing new: what was read is not sent again');
    // (told a moment after the step, the ones that come together at once)
    await until(() => told.some((c) => c.topic === 'session' && c.id === id && c.live), 10_000, 'the word that the running turn went on');
    letGo();
    const s = await kit.ended(svc, id);
    assert.equal(s.turns[1].answer, 'Both are written.');
    const done = await live(last?.log);
    assert.deepEqual([done.running, done.turn, done.log], [false, undefined, undefined]);
    // the end is no "went on": the whole session is read then
    assert.ok(told.filter((c) => c.topic === 'session').at(-1)!.live !== true);
  });
});
