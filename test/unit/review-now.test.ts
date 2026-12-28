import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ReviewWaits, WAITS, type ReviewNow } from '../../src/desktop/review-now.js';

describe('what a review waits for', () => {
  const follow = (t: { mock: { timers: { enable: (o: { apis: ['Date']; now: number }) => void; setTime: (n: number) => void } } }) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
    const told: Array<string | undefined> = [];
    const waits = new ReviewWaits((now: ReviewNow | undefined) => told.push(now && `${now.what} ${(Date.parse(now.at) - 1_000_000) / 1000}`));
    return { waits, told, at: (s: number) => t.mock.timers.setTime(1_000_000 + s * 1000) };
  };

  it('since when: the same said again goes on counting, the next request counts anew; at the end nothing', (t) => {
    const { waits, told, at } = follow(t);
    waits.set('a', WAITS.model);
    at(3);
    waits.set('a', WAITS.model);
    waits.set('a', WAITS.model, true);
    at(5);
    waits.set('a', WAITS.think);
    at(9);
    waits.set('a', WAITS.think);
    assert.equal(waits.is('a'), 'Thinking');
    waits.end('a');
    waits.end('a');
    assert.deepEqual([told, waits.is('a')], [['Waiting for the model 0', 'Waiting for the model 3', 'Thinking 5', undefined], undefined]);
  });

  it('of two conversations the one that waits longest is told – what the other does is not', (t) => {
    const { waits, told, at } = follow(t);
    waits.set('a', WAITS.think);
    at(2);
    waits.set('b', WAITS.model);
    at(4);
    waits.set('b', WAITS.look);
    assert.deepEqual(told, ['Thinking 0']);
    at(6);
    waits.set('a', WAITS.write);
    at(7);
    waits.end('b');
    assert.deepEqual(told, ['Thinking 0', 'Looking things up 4', 'Writing 6']);
  });

  it('the review ended: nothing is told of a conversation that is still being closed', (t) => {
    const { waits, told } = follow(t);
    waits.set('a', WAITS.think);
    waits.set('open', WAITS.open);
    waits.close();
    waits.end('open');
    waits.set('a', WAITS.model);
    assert.deepEqual(told, ['Thinking 0', undefined]);
  });
});
