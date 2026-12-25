import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { askMessages } from '../../src/desktop/service.js';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply, MockRequest } from '../../src/mock/server.js';
import { desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * Ask – a question with no project: the answer as it comes; a model that sends no answer (only its thinking – a long
 * question, a model that thought until it stopped) is not left as an empty answer: another model is asked once, and
 * when none answers it is said; a question that got no answer is still part of the thread – the next question
 * carries it, so the model sees what was asked.
 */

type Thread = { id: string; running: boolean; turns: Array<{ q: string; a?: string; error?: string; model?: string; at: string }> };
const ASKING = /Answer the question clearly and correctly/;
const LONG = Array.from({ length: 30 }, (_, i) => `Point ${i + 1} of the answer.`).join(' ');

describe('Ask', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  const asked: MockRequest[] = [];
  const told: string[] = [];
  let reply: (r: MockRequest) => MockReply = () => say('An answer.');
  before(async () => {
    kit = await desktopAgentKit('k-app-ask', ['m1', 'm2']);
    kit.script = ({ req }) => {
      if (!ASKING.test(String(req.messages[0]?.content ?? ''))) return undefined;
      asked.push(req);
      return reply(req);
    };
    svc = kit.service();
    svc.on('change', (c: { topic: string; id: string }) => {
      if (c.topic === 'ask-stream') told.push(c.id);
    });
  });
  after(async () => kit?.close());
  const get = (id: string) => svc.call('ask.get', { id }) as Promise<Thread>;
  const answered = (id: string, n: number) => until(async () => {
    const t = await get(id);
    return !t.running && t.turns.length === n ? t : undefined;
  }, 60_000, `answer ${n}`);
  const userOf = (r: MockRequest) => r.messages.filter((m) => m.role === 'user').map((m) => String(m.content));

  it('the answer comes as it is written: piece by piece (ask.stream), each the start of the answer; none once it is there', async () => {
    reply = () => ({ content: LONG, chunkMs: 15 }) as MockReply;
    const { id } = (await svc.call('ask.send', { text: 'Tell me everything' })) as { id: string };
    const seen: string[] = [];
    for (;;) {
      const t = await get(id);
      const r = (await svc.call('ask.stream', { id })) as { at?: string; text?: string };
      if (r.text && r.text !== seen.at(-1)) {
        assert.equal(r.at, t.turns.at(-1)?.at, 'the piece names its question');
        seen.push(r.text);
      }
      if (!t.running) break;
      await new Promise((res) => setTimeout(res, 10));
    }
    const t = await answered(id, 1);
    assert.equal(t.turns[0].a, LONG);
    assert.ok(seen.length >= 4, `seen in ${seen.length} pieces`);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i].startsWith(seen[i - 1]));
    for (const x of seen) assert.ok(LONG.startsWith(x));
    assert.deepEqual(await svc.call('ask.stream', { id }), {});
    // the window is told of the pieces (by the thread), fewer times than there are pieces
    const n = told.filter((x) => x === id).length;
    assert.ok(n >= 4 && n < Math.ceil(LONG.length / 12) / 2, `told ${n} times`);
    // its thinking is not shown as the answer
    reply = () => ({ content: `<think>${'Let me think about it. '.repeat(20)}</think>The short answer.`, chunkMs: 5 }) as MockReply;
    await svc.call('ask.send', { id, text: 'And shortly?' });
    const pieces: string[] = [];
    for (;;) {
      const x = await get(id);
      const r = (await svc.call('ask.stream', { id })) as { text?: string };
      if (r.text) pieces.push(r.text);
      if (!x.running) break;
      await new Promise((res) => setTimeout(res, 5));
    }
    assert.equal((await answered(id, 2)).turns[1].a, 'The short answer.');
    assert.ok(pieces.every((p) => !/think/i.test(p)), pieces.join(' | '));
  });

  it('a model that sends only its thinking: another model is asked, and its answer is the answer', async () => {
    reply = (r) => (r.model === 'm1' ? ({ content: `<think>${'Reading the long question. '.repeat(30)}</think>` }) as MockReply : say('The answer of the second model.'));
    const mark = asked.length;
    const long = `Please look at this: ${'a long pasted text line. '.repeat(400)}`;
    const { id } = (await svc.call('ask.send', { text: long, model: 'm1' })) as { id: string };
    const t = await answered(id, 1);
    assert.equal(t.turns[0].a, 'The answer of the second model.', JSON.stringify(t.turns[0]).slice(0, 300));
    assert.equal(t.turns[0].model, 'm2');
    assert.equal(t.turns[0].error, undefined);
    assert.deepEqual(asked.slice(mark).map((r) => r.model), ['m1', 'm2'], 'the first model, then the other one – once');
  });

  it('no model answers: it is said – not an empty answer that looks as if it is still thinking; the next question carries the one with no answer', async () => {
    reply = () => ({ content: '<think>Hmm.</think>' }) as MockReply;
    const { id } = (await svc.call('ask.send', { text: 'The first, long question' })) as { id: string };
    const t = await answered(id, 1);
    assert.equal(t.turns[0].a, undefined);
    assert.match(t.turns[0].error ?? '', /^no answer came – m1 and m2 sent only their thinking\. Ask again, or pick another model$/);
    // the next question: the model sees the first one too
    reply = () => say('Both answered now.');
    const mark = asked.length;
    await svc.call('ask.send', { id, text: 'Did you see what I wrote?' });
    const t2 = await answered(id, 2);
    assert.equal(t2.turns[1].a, 'Both answered now.');
    const users = userOf(asked[mark]);
    assert.equal(users.length, 1);
    assert.equal(users[0], '(Asked before, with no answer:)\nThe first, long question\n\nDid you see what I wrote?');
    // and once answered, the thread keeps it so: question and answer in turn
    reply = () => say('Third.');
    const mark3 = asked.length;
    await svc.call('ask.send', { id, text: 'And now?' });
    await answered(id, 3);
    assert.deepEqual(asked[mark3].messages.slice(1).map((m) => [m.role, String(m.content)]), [
      ['user', '(Asked before, with no answer:)\nThe first, long question\n\nDid you see what I wrote?'],
      ['assistant', 'Both answered now.'],
      ['user', 'And now?'],
    ]);
  });

  it('askMessages: answered questions in turn, the ones with no answer go with the next; the last six answered kept', () => {
    const sys = (r: ReturnType<typeof askMessages>) => r.messages.slice(1).map((x) => [x.role, x.content]);
    assert.deepEqual(sys(askMessages([{ q: 'a' }])), [['user', 'a']]);
    assert.deepEqual(sys(askMessages([{ q: 'a', a: 'A' }, { q: 'b' }])), [['user', 'a'], ['assistant', 'A'], ['user', 'b']]);
    assert.deepEqual(sys(askMessages([{ q: 'a' }, { q: 'b' }, { q: 'c' }])), [['user', '(Asked before, with no answer:)\na\n\n(Asked before, with no answer:)\nb\n\nc']]);
    assert.deepEqual(sys(askMessages([{ q: 'a' }, { q: 'b', a: 'B' }, { q: 'c' }])), [['user', '(Asked before, with no answer:)\na\n\nb'], ['assistant', 'B'], ['user', 'c']]);
    const many = Array.from({ length: 9 }, (_, i) => ({ q: `q${i}`, a: `a${i}` }));
    const m = askMessages([...many, { q: 'now' }]).messages;
    assert.equal(m[0].role, 'system');
    assert.deepEqual(m.slice(1).map((x) => x.content), ['q3', 'a3', 'q4', 'a4', 'q5', 'a5', 'q6', 'a6', 'q7', 'a7', 'q8', 'a8', 'now']);
  });
});
