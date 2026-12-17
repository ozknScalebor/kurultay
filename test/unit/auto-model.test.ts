import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { jiraModel, leastUsed } from '../../src/agents/jira-run.js';
import { caps, config, routerFor } from '../helpers.js';

/** Auto's pick of a model: the one the fewest works use now, the better one of those first. */

describe('Auto spreads the works over the models', () => {
  const ranked = ['fast', 'mid', 'slow'];
  const pick = (used: Record<string, number>) => leastUsed(ranked, (x) => x, new Map(Object.entries(used).map(([k, n]) => [k, Array(n).fill('w')])));

  it('a free model while there is one: the best free', () => {
    assert.equal(pick({}), 'fast');
    assert.equal(pick({ fast: 1 }), 'mid');
    assert.equal(pick({ fast: 1, mid: 1 }), 'slow');
    assert.equal(pick({ mid: 3 }), 'fast');
  });

  it('every model in use: the one with the fewest works, the better one on a tie – the flow goes round', () => {
    assert.equal(pick({ fast: 1, mid: 1, slow: 1 }), 'fast', 'one each: the best gets a second');
    assert.equal(pick({ fast: 2, mid: 1, slow: 1 }), 'mid', 'the best has two: the next one');
    assert.equal(pick({ fast: 2, mid: 2, slow: 1 }), 'slow');
    assert.equal(pick({ fast: 2, mid: 2, slow: 2 }), 'fast', 'two each: the best again');
    assert.equal(pick({ fast: 5, mid: 1, slow: 4 }), 'mid');
    assert.equal(leastUsed([], (x: string) => x, new Map()), undefined);
  });

  it('the Jira work: a chosen model even when in use; Auto by the fewest works among the models an agent can use', () => {
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: 'http://127.0.0.1:1/v1', models: ['best', 'next', 'notools'] }] });
    const router = routerFor(cfg, [
      caps('best', 'a', { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 }, nativeTools: true, contextWindow: 65_536, reachable: true }),
      caps('next', 'a', { roleScores: { planner: 0.5, coder: 0.5, summarizer: 0.5, reviewer: 0.5, judge: 0.5, fast: 0.5 }, nativeTools: true, contextWindow: 65_536, reachable: true }),
      caps('notools', 'a', { roleScores: { planner: 2, coder: 2, summarizer: 2, reviewer: 2, judge: 2, fast: 2 }, nativeTools: false, contextWindow: 65_536, reachable: true }),
    ]);
    const used = (m: Record<string, number>) => new Map(Object.entries(m).map(([k, n]) => [k, Array(n).fill('w')]));
    assert.equal(jiraModel(router)?.model, 'best', 'nothing in use: the best an agent can use (not the one without tools)');
    assert.equal(jiraModel(router, undefined, used({ 'best@a': 1 }))?.model, 'next');
    assert.equal(jiraModel(router, undefined, used({ 'best@a': 1, 'next@a': 1 }))?.model, 'best');
    assert.equal(jiraModel(router, undefined, used({ 'best@a': 2, 'next@a': 1 }))?.model, 'next');
    assert.equal(jiraModel(router, 'best', used({ 'best@a': 3 }))?.model, 'best', 'chosen: used as it is');
  });
});
