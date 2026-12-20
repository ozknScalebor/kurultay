import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * A session's agent that waits for the next message too long (15 min; here a moment) is ended: each session on its
 * own, as many open as work – no number is the most. The next message starts it again on its own conversation
 * (session/load): what was said is the agent's, not a summary told again. A turn that works longer than the wait is
 * not cut; a message in time finds the same process.
 */

type Line = { kind: string; what: string };
type View = { running: boolean; agent?: { id: string; sessionId?: string }; turns: Array<{ text: string; result?: { status: string; error?: string }; log: { stages: Array<{ lines: Line[] }> } }> };

const IDLE_MS = 1500;

describe('a session\'s agent that waits too long for a message', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-idle');
    svc = kit.service({ agentIdleMs: IDLE_MS });
    kit.script = ({ user }) => say(`answer to: ${user.slice(-40)}`);
  });
  after(async () => kit?.close());

  const view = async (id: string) => (await svc.call('sessions.get', { id })) as View;
  const host = () => (svc as unknown as { host?: { alive(a: string, scope: string): boolean } }).host;
  const alive = (id: string) => host()?.alive('opencode', `session:${id}`) === true;
  const lines = (v: View, i: number) => v.turns[i].log.stages.flatMap((s) => s.lines);
  const started = (v: View, i: number) => lines(v, i).some((l) => /^starting /.test(l.what));
  const turns = async (id: string, n: number) => until(async () => {
    const v = await view(id);
    return v.turns.length === n && !v.running ? v : undefined;
  }, 60_000, `turn ${n} done`);
  const start = async (text: string) => ((await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text })) as { id: string }).id;

  it('ended after the wait; the next message starts it again on the same conversation – the first message is its own, no summary', async () => {
    const id = await start('ping one');
    let v = await turns(id, 1);
    const sid = v.agent!.sessionId;
    assert.ok(sid);
    assert.ok(alive(id), 'there for the next message');
    await until(() => !alive(id), IDLE_MS + 10_000, 'the agent ended');
    const n = kit.turns.length;
    await svc.call('sessions.send', { id, text: 'second message' });
    v = await turns(id, 2);
    assert.match(v.turns[1].result?.status ?? '', /^(answered|done)$/, v.turns[1].result?.error);
    assert.ok(started(v, 1), 'started again');
    assert.ok(!lines(v, 1).some((l) => /could not resume/.test(l.what)));
    assert.equal(v.agent!.sessionId, sid, 'the same conversation');
    const users = kit.turns.slice(n).find((r) => r.messages.some((m) => String(m.content).includes('second message')))!.messages.filter((m) => m.role === 'user').map((m) => String(m.content));
    assert.ok(users.some((u) => u.endsWith('ping one')), 'the first message, as the agent keeps it');
    assert.equal(users.at(-1), 'second message', 'the message alone – no summary of the turns before');
    assert.ok(alive(id));
  });

  it('a message in time finds the same process (not started again); the wait counts from the end of the last turn', async () => {
    const id = await start('first');
    await turns(id, 1);
    await new Promise((r) => setTimeout(r, IDLE_MS / 2));
    await svc.call('sessions.send', { id, text: 'second' });
    let v = await turns(id, 2);
    assert.ok(!started(v, 1), 'the same process');
    // the wait began again at the end of the second turn: still there a moment after the first one's wait would have ended
    await new Promise((r) => setTimeout(r, IDLE_MS / 2 + 100));
    assert.ok(alive(id), 'the wait counts from the last turn');
    await until(() => !alive(id), IDLE_MS + 10_000, 'the agent ended');
    await svc.call('sessions.send', { id, text: 'third' });
    v = await turns(id, 3);
    assert.ok(started(v, 2));
  });

  it('a turn that works longer than the wait is not cut; the wait begins when it ends', async () => {
    let open = () => {};
    const held = new Promise<void>((r) => (open = r));
    kit.script = ({ user }) => (user.endsWith('long work') ? ({ content: 'long done', after: held } as MockReply) : say(`answer to: ${user.slice(-40)}`));
    const id = await start('long work');
    await until(() => alive(id), 60_000, 'the agent at work');
    await new Promise((r) => setTimeout(r, IDLE_MS * 2));
    assert.ok(alive(id), 'not ended while it works');
    assert.equal((await view(id)).running, true);
    open();
    const v = await turns(id, 1);
    assert.match(v.turns[0].result?.status ?? '', /^(answered|done)$/, v.turns[0].result?.error);
    assert.ok(alive(id), 'there after the turn');
    await until(() => !alive(id), IDLE_MS + 10_000, 'the agent ended after the wait');
    kit.script = ({ user }) => say(`answer to: ${user.slice(-40)}`);
  });

  it('no number is the most: six sessions keep their agents at once; each is ended after its own wait', async () => {
    const ids = await Promise.all([1, 2, 3, 4, 5, 6].map((i) => start(`work ${i}`)));
    await Promise.all(ids.map((id) => turns(id, 1)));
    // one of them gets another message: its wait begins again, the others' do not
    await svc.call('sessions.send', { id: ids[0], text: 'more' });
    await turns(ids[0], 2);
    assert.deepEqual(ids.map(alive), ids.map(() => true), 'all six there');
    await until(() => ids.slice(1).every((id) => !alive(id)), IDLE_MS + 10_000, 'the five ended');
    // the one with the later turn ends after its own wait
    await until(() => !alive(ids[0]), IDLE_MS + 10_000, 'the sixth ended');
    // each goes on with its own conversation
    await Promise.all(ids.map((id) => svc.call('sessions.send', { id, text: `again ${id}` })));
    for (const id of ids) {
      const v = await turns(id, id === ids[0] ? 3 : 2);
      const last = v.turns.at(-1)!;
      assert.match(last.result?.status ?? '', /^(answered|done)$/, last.result?.error);
      assert.ok(started(v, v.turns.length - 1));
    }
  });

  it('the app closes with agents waiting: nothing is left behind (their waits are cleared)', async () => {
    const id = await start('before the close');
    await turns(id, 1);
    assert.ok(alive(id));
    await svc.dispose();
    assert.ok(!alive(id));
  });
});
