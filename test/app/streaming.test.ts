import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { desktopAgentKit, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';
import type { MockReply } from '../../src/mock/server.js';
import type { DesktopService } from '../../src/desktop/service.js';

/**
 * The answer of a running turn as it comes – the agent's text piece by piece, as OpenCode and Qwen Code show it: the
 * window reads it with sessions.stream when the core says "stream" (not more often than every 80 ms), and the turn's
 * answer takes its place when the turn ends. Every piece is the start of the next one and of the answer; nothing of
 * an earlier turn shows in a new one; a step of the agent, a stop, a question and a session that does not run.
 */

/** a long answer in sentences (12 characters a chunk: about a hundred chunks) */
const LONG = Array.from({ length: 40 }, (_, i) => `Sentence ${i + 1} of the answer.`).join(' ');

describe('the answer as it comes', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  const streams: string[] = [];
  before(async () => {
    kit = await desktopAgentKit('k-app-stream');
    svc = kit.service();
    svc.on('change', (c: { topic: string; id: string }) => {
      if (c.topic === 'stream') streams.push(c.id);
    });
  });
  after(async () => kit?.close());
  type Stream = { turn?: string; text?: string };
  const stream = (id: string) => svc.call('sessions.stream', { id }) as Promise<Stream>;
  /** what the window would show while the turn runs: each new text read, in order */
  async function watch(id: string): Promise<string[]> {
    const seen: string[] = [];
    for (;;) {
      const s = await kit.session(svc, id);
      const r = await stream(id);
      if (r.text && r.text !== seen.at(-1)) seen.push(r.text);
      if (!s.running) return seen;
      await new Promise((res) => setTimeout(res, 10));
    }
  }
  const slow = (content: string, chunkMs = 15, more: Partial<MockReply> = {}): MockReply => ({ content, chunkMs, ...more }) as MockReply;

  it('a long answer shows piece by piece while the turn runs – each the start of the next and of the answer; the turn\'s answer takes its place; the window is told, not for every piece', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user }) => (/Tell me a lot/.test(user) ? slow(LONG) : say('ok'));
    const before = streams.length;
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Tell me a lot', mode: 'question' })) as { id: string };
    const seen = await watch(id);
    const s = await kit.ended(svc, id);
    const answer = s.turns[0].answer ?? '';
    assert.equal(answer, LONG);
    assert.ok(seen.length >= 5, `seen in ${seen.length} pieces: ${seen.map((x) => x.length).join(', ')}`);
    assert.ok(seen[0].length < LONG.length / 2, `the first piece came early: ${seen[0].length} of ${LONG.length} characters`);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i].startsWith(seen[i - 1]) && seen[i].length > seen[i - 1].length, `piece ${i} goes on from the one before`);
    for (const x of seen) assert.ok(LONG.startsWith(x), 'every piece is the start of the answer');
    // the window is told of the pieces (by the session's id), fewer times than there are pieces
    const told = streams.slice(before).filter((x) => x === id).length;
    const chunks = Math.ceil(LONG.length / 12);
    assert.ok(told >= 5 && told < chunks / 2, `told ${told} times for ${chunks} pieces`);
    // ended: no answer as it comes – the turn's answer is the answer
    assert.deepEqual(await stream(id), {});
    assert.equal('streaming' in s, false);
  });

  it('while it runs, the session says the answer so far too (sessions.get) – what the window draws when the whole session is read', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user }) => (/Explain slowly/.test(user) ? slow(LONG, 25) : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Explain slowly' })) as { id: string };
    const mid = await until(async () => {
      const s = (await kit.session(svc, id)) as Awaited<ReturnType<DesktopAgentKit['session']>> & { streaming?: string };
      return s.running && (s.streaming?.length ?? 0) > 24 ? s : undefined;
    }, 30_000, 'the answer under way');
    assert.ok(LONG.startsWith(mid.streaming!));
    assert.equal(mid.turns[0].answer, undefined, 'the turn has no answer yet');
    const r = await stream(id);
    assert.equal(r.turn, mid.turns[0].id, 'the piece names its turn');
    assert.ok(r.text!.startsWith(mid.streaming!));
    const s = await kit.ended(svc, id);
    assert.equal(s.turns[0].answer, LONG);
  });

  it('steps of the agent before it says anything: nothing shows until its text comes', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    kit.script = ({ user, step }) => (/Write b/.test(user) ? [write('b.txt', 'b\n'), write('c.txt', 'c\n')][step] ?? slow('Both are written: b.txt and c.txt.', 15, { after: gate }) : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Write b' })) as { id: string };
    // the steps are done and its last answer is held: nothing was said yet
    await until(async () => ((await kit.session(svc, id)).turns[0].log.stages.flatMap((x) => x.lines).filter((l) => /writing/.test(l.what)).length >= 2 ? true : undefined), 30_000, 'both steps');
    await new Promise((r) => setTimeout(r, 200));
    const s0 = await kit.session(svc, id);
    assert.equal(s0.running, true);
    assert.deepEqual(await stream(id), {}, 'no text yet: nothing to show');
    assert.equal('streaming' in s0, false);
    open();
    const seen = await watch(id);
    const s = await kit.ended(svc, id);
    assert.equal(s.turns[0].answer, 'Both are written: b.txt and c.txt.');
    for (const x of seen) assert.ok(s.turns[0].answer!.startsWith(x), x);
  });

  it('the next turn starts with nothing shown – not the answer of the turn before', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    kit.script = ({ user }) => (/First/.test(user) ? say('The first answer.') : /Second/.test(user) ? slow('The second answer, slowly.', 15, { after: gate }) : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'First', mode: 'question' })) as { id: string };
    await kit.ended(svc, id);
    await svc.call('sessions.send', { id, text: 'Second', mode: 'question' });
    await until(async () => ((await kit.session(svc, id)).running ? true : undefined), 30_000, 'the second turn');
    for (let i = 0; i < 10; i++) {
      const r = await stream(id);
      assert.ok(!r.text || !/first/.test(r.text), `the second turn shows the first's answer: ${r.text}`);
      await new Promise((res) => setTimeout(res, 20));
    }
    open();
    const seen = await watch(id);
    const s = await kit.ended(svc, id);
    assert.equal(s.turns[1].answer, 'The second answer, slowly.');
    for (const x of seen) assert.ok('The second answer, slowly.'.startsWith(x), x);
    assert.equal(s.turns[0].answer, 'The first answer.', 'the first turn keeps its answer');
  });

  it('stopped while it writes: the pieces stop; the turn keeps what was said', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user }) => (/Go on and on/.test(user) ? slow(LONG, 60) : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Go on and on', mode: 'question' })) as { id: string };
    const part = await until(async () => {
      const r = await stream(id);
      return (r.text?.length ?? 0) > 30 ? r.text : undefined;
    }, 30_000, 'a part of the answer');
    await svc.call('sessions.stop', { id });
    const s = await kit.ended(svc, id);
    assert.equal(s.turns[0].result?.status, 'stopped');
    const kept = s.turns[0].answer ?? '';
    assert.ok(kept.startsWith(part!) && kept.length < LONG.length, `kept ${kept.length} characters`);
    assert.deepEqual(await stream(id), {});
  });

  it('a session that does not run has nothing to show', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = () => say('Short.');
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Hi', mode: 'question' })) as { id: string };
    await kit.ended(svc, id);
    assert.deepEqual(await stream(id), {});
  });
});
