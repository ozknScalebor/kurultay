import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * Two sessions of one project folder: their turns take the folder one after the other, so each
 * turn's changes – and what its Discard puts back – are its own, never the other session's.
 */

describe('two sessions in one project folder', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-same-folder');
    svc = kit.service();
  });
  after(async () => kit?.close());
  const ended = (id: string, turns = 1) => until(async () => {
    const s = await kit.session(svc, id);
    return !s.running && s.turns.length === turns ? s : undefined;
  }, 60_000, 'the end of the turn');

  it('the second waits for the first; each turn shows only its own change, and Discard puts back only that', async () => {
    const root = kit.project({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    kit.script = ({ step, user }) => {
      if (/first/.test(user)) return [{ ...write('a.txt', 'A by the first\n'), after: held } as MockReply, say('first done')][step];
      return [write('b.txt', 'B by the second\n'), say('second done')][step];
    };
    const one = (await svc.call('sessions.start', { project: root, text: 'the first change' })) as { id: string };
    await until(async () => kit.turns.some((t) => t.messages.some((m) => /the first change/.test(String(m.content)))), 30_000, 'the first at work');
    const two = (await svc.call('sessions.start', { project: root, text: 'the second change' })) as { id: string };
    // the second waits: the folder is the first one's while it works
    await until(async () => (await kit.session(svc, two.id)).turns[0]?.log.stages.flatMap((st) => st.lines).some((l) => /another session works in this folder/.test(l.what)), 30_000, 'the second waiting');
    assert.equal(readFileSync(join(root, 'b.txt'), 'utf8'), 'b\n', 'nothing of the second yet');
    release();
    const s1 = await ended(one.id);
    const s2 = await ended(two.id);
    assert.deepEqual(s1.turns[0].result?.files.map((f) => f.path), ['a.txt'], 'the first turn: its own change only');
    assert.deepEqual(s2.turns[0].result?.files.map((f) => f.path), ['b.txt'], 'the second turn: its own change only');
    // Discard of the first puts back a.txt, and leaves the second's b.txt
    await svc.call('sessions.discard', { id: one.id, mode: 'all' });
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a\n');
    assert.equal(readFileSync(join(root, 'b.txt'), 'utf8'), 'B by the second\n');
  });
});
