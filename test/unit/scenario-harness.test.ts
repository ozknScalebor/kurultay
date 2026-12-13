import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

type Harness = {
  answerIfAsked: (svc: { call: (m: string, a: unknown) => Promise<unknown> }, method: string, args: unknown) => Promise<boolean>;
  messageDue: (step: { messageAfterAgentSec?: [number, string] }, agentAt: number | undefined, now: number, lines: Array<{ k: string; what?: string }>, running: boolean) => boolean;
  suggestedAnswers: (q: Array<{ question: string; multiSelect?: boolean; options?: Array<{ label: string; recommended?: boolean }> }>) => string[];
};
const load = async () => (await import(new URL('../../../scripts/scenarios.mjs', import.meta.url).href)) as Harness;
describe('scenario harness: the agent asks and nobody is there', () => {
  it('answers what a user who goes with the suggestion would: the recommended option(s), else the first, else let the agent decide (was: the run waited until its limit)', async () => {
    const h = await load();
    assert.deepEqual(
      h.suggestedAnswers([
        { question: 'one', options: [{ label: 'a' }, { label: 'b', recommended: true }] },
        { question: 'several', multiSelect: true, options: [{ label: 'x', recommended: true }, { label: 'y' }, { label: 'z', recommended: true }] },
        { question: 'one of several recommended', options: [{ label: 'p', recommended: true }, { label: 'q', recommended: true }] },
        { question: 'none recommended', options: [{ label: 'first' }, { label: 'second' }] },
        { question: 'no options', options: [] },
        { question: 'no options at all' },
      ]),
      ['b', 'x, z', 'p', 'first', 'You decide – go with what you think is best.', 'You decide – go with what you think is best.'],
    );
  });
});

describe('scenario harness: a message while the agent works', () => {
  const step = { messageAfterAgentSec: [40, 'and the other column too'] as [number, string] };
  const started = [{ k: 'model', what: 'Qwen Code 0.29.10 works on it' }];
  it('is written as soon as the agent has taken its first steps – a fast agent was done before 40 s and the message never came while it worked', async () => {
    const h = await load();
    assert.equal(h.messageDue(step, 1000, 4000, started, true), false, 'not before the agent does anything');
    assert.equal(h.messageDue(step, 1000, 4000, [...started, { k: 'search', what: 'searching: Glob' }], true), false, 'one step is not yet work under way');
    assert.equal(h.messageDue(step, 1000, 6000, [...started, { k: 'search', what: 'searching: Glob' }, { k: 'read', what: 'reading a.java' }], true), true);
    assert.equal(h.messageDue(step, 1000, 42_000, started, true), true, 'or when the seconds are up');
  });
  it('is not written before the agent starts, after the turn ended, or by a step without one', async () => {
    const h = await load();
    const busy = [...started, { k: 'search' }, { k: 'edit' }];
    assert.equal(h.messageDue(step, undefined, 99_000, busy, true), false);
    assert.equal(h.messageDue(step, 1000, 99_000, busy, false), false);
    assert.equal(h.messageDue({}, 1000, 99_000, busy, true), false);
  });
});

describe('scenario harness: a question that is gone before the answer', () => {
  it('is no failure of the run – Goose\'s J8 failed when Stop took the question away between the look and the answer', async () => {
    const h = await load();
    const asked: string[] = [];
    const svc = (err?: Error) => ({ call: async (m: string) => { asked.push(m); if (err) throw err; return { ok: true }; } });
    assert.equal(await h.answerIfAsked(svc(), 'sessions.reply', {}), true);
    assert.equal(await h.answerIfAsked(svc(new Error('nothing waits for an answer')), 'sessions.reply', {}), false);
    await assert.rejects(h.answerIfAsked(svc(new Error('answer every question (2)')), 'sessions.reply', {}), /answer every question/);
    assert.deepEqual(asked, ['sessions.reply', 'sessions.reply', 'sessions.reply']);
  });
});
