import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

type Harness = {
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
