import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { recordTokens, resetThroughput, tokensPerSecond } from '../../src/llm/throughput.js';
import { tmpProject } from '../helpers.js';

/**
 * The rail's usage bars: how much of its highest speed a model gives now. An answer that came in one
 * piece (not streamed) was counted at the moment it arrived – a long one looked like thousands of
 * tokens a second, was kept as the model's highest speed, and beside it every real answer showed as
 * almost nothing: the bars did not move, whatever the work (a project session, a Jira issue).
 */

process.env.KURULTAY_HOME = tmpProject({}, { prefix: 'k-desktop-usage-home-' });

type Usage = { pct: number; tps: number; measured?: number };

describe('desktop service: the models\' usage', () => {
  const svc = new DesktopService();
  after(() => svc.dispose());
  const usage = (m: string) => (svc as unknown as { usageOf(m: string): Usage }).usageOf(m);

  it('an answer in one piece counts over the time it took: no burst, and the highest speed is not taken from it', () => {
    resetThroughput();
    const now = Date.now();
    // 3000 tokens in one piece, after a request of 60 s: 50 tokens a second, not 1000
    recordTokens('m1@local', 3000, now, 60_000);
    const tps = tokensPerSecond('m1@local', 3000, now);
    assert.ok(tps > 40 && tps < 60, `${tps} tok/s`);
    // the same answer without its time: the burst of before
    recordTokens('m2@local', 3000, now);
    assert.ok(tokensPerSecond('m2@local', 3000, now) >= 1000);
    // the highest speed of m1 is what it really gave, so an answer streamed at that speed fills its bar
    const u = usage('m1');
    assert.ok((u.measured ?? 0) < 60, JSON.stringify(u));
    assert.ok(u.pct >= 90, JSON.stringify(u));
  });

  it('a streamed answer: its tokens of the last seconds', () => {
    resetThroughput();
    const now = Date.now();
    // (within 2.4 s: every half-second bucket they fall in began inside the window)
    for (let i = 0; i < 60; i++) recordTokens('m3@local', 1, now - i * 40);
    // 60 pieces in the last 3 s: 20 a second
    assert.equal(Math.round(tokensPerSecond('m3@local', 3000, now)), 20);
    // what came before the window is not counted
    recordTokens('m3@local', 500, now - 10_000);
    assert.equal(Math.round(tokensPerSecond('m3@local', 3000, now)), 20);
  });
});
