import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * What the person writes while the agent works waits for the turn to end: the session shows it (pending, each message
 * as written, in order) until the next turn takes all of it; a stopped turn sends none of it – it is given back
 * (unsent), once, for the box it was written in.
 */

type View = { running: boolean; pending?: string[]; unsent?: string; turns: Array<{ text: string; result?: { status: string }; log: { stages: Array<{ lines: Array<{ what: string }> }> } }> };

describe('messages written while the agent works', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-pending');
    svc = kit.service();
  });
  after(async () => kit?.close());

  const view = async (id: string) => (await svc.call('sessions.get', { id })) as View;
  /** a turn that works until it is let go */
  function hold() {
    let open = () => {};
    const p = new Promise<void>((r) => (open = r));
    return { p, open };
  }
  async function busy(text: string, id?: string) {
    const g = hold();
    kit.script = ({ user }) => (user.endsWith(text) ? ({ content: `answer to ${text}`, after: g.p } as MockReply) : say(`answer to: ${user}`));
    let sid = id;
    if (sid) await svc.call('sessions.send', { id: sid, text });
    else sid = ((await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text })) as { id: string }).id;
    await until(async () => kit.turns.some((r) => r.messages.some((m) => typeof m.content === 'string' && m.content.endsWith(text))), 60_000, `the agent at work on ${text}`);
    return { id: sid, open: g.open };
  }

  it('waits under the running turn, each message as written – the next turn has them all, in order; then nothing waits', async () => {
    const { id, open } = await busy('First');
    assert.equal((await view(id)).pending, undefined, 'nothing written yet');
    assert.deepEqual(await svc.call('sessions.send', { id, text: '  and a second one \n' }), { queued: true, next: true });
    assert.deepEqual((await view(id)).pending, ['and a second one']);
    await svc.call('sessions.send', { id, text: 'and a **third**' });
    const v = await view(id);
    assert.deepEqual([v.running, v.turns.length, v.pending], [true, 1, ['and a second one', 'and a **third**']], 'shown – not a turn yet');
    open();
    const s = await until(async () => {
      const x = await view(id);
      return x.turns.length === 2 && !x.running ? x : undefined;
    }, 60_000, 'the next turn done');
    assert.equal(s.turns[1].text, 'and a second one\n\nand a **third**');
    assert.equal(s.pending, undefined, 'taken by the turn');
    assert.equal(s.unsent, undefined);
    assert.ok(s.turns[0].log.stages.flatMap((x) => x.lines).some((l) => l.what === 'you wrote while this turn ended – it is the next turn: and a second one'));
  });

  it('a stopped turn sends nothing of it: it is given back once (and what two stops left, together, in order)', async () => {
    const { id, open } = await busy('Slow one');
    await svc.call('sessions.send', { id, text: 'wait for me' });
    await svc.call('sessions.send', { id, text: 'and me' });
    await svc.call('sessions.stop', { id });
    open();
    const s = await until(async () => {
      const x = await view(id);
      return !x.running ? x : undefined;
    }, 60_000, 'stopped');
    await new Promise((r) => setTimeout(r, 300));
    const v = await view(id);
    assert.deepEqual([v.turns.length, v.turns[0].result?.status, v.pending], [1, 'stopped', undefined], 'no turn of it');
    assert.equal(s.unsent, 'wait for me\n\nand me');
    assert.deepEqual(await svc.call('sessions.takeUnsent', { id }), { text: 'wait for me\n\nand me' });
    assert.equal((await view(id)).unsent, undefined, 'given back once');
    assert.deepEqual(await svc.call('sessions.takeUnsent', { id }), { text: '' });
    // not taken: a second stop adds to it
    const again = await busy('Slow two', id);
    await svc.call('sessions.send', { id, text: 'one' });
    await svc.call('sessions.stop', { id });
    again.open();
    await until(async () => !(await view(id)).running || undefined, 60_000, 'stopped again');
    const third = await busy('Slow three', id);
    await svc.call('sessions.send', { id, text: 'two' });
    await svc.call('sessions.stop', { id });
    third.open();
    await until(async () => !(await view(id)).running || undefined, 60_000, 'stopped a third time');
    assert.equal((await view(id)).unsent, 'one\n\ntwo');
    assert.deepEqual(await svc.call('sessions.takeUnsent', { id }), { text: 'one\n\ntwo' });
    await assert.rejects(svc.call('sessions.takeUnsent', { id: 'no-such-session' }));
  });
});
