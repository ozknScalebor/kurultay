import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { recordTokens, resetThroughput } from '../../src/llm/throughput.js';
import type { KEvent } from '../../src/util/events.js';
import { tmpProject } from '../helpers.js';

/**
 * The rail's usage bars while a model answers: one long answer is one request (no event while it
 * streams), so the app tells the rail every second – for any work (a project session, a Jira issue,
 * a review) – and once more when the speed has fallen back to nothing.
 */

process.env.KURULTAY_HOME = tmpProject({}, { prefix: 'k-desktop-usage-home-' });

describe('desktop service: the models\' usage while they answer', () => {
  const svc = new DesktopService({ usageEveryMs: 40 });
  after(() => svc.dispose());

  it('is told while a request streams and until its speed is gone, for every kind of work alike', async () => {
    for (const kind of ['session', 'jira'] as const) {
      resetThroughput();
      const told: number[] = [];
      const on = (c: { topic: string }) => (c.topic === 'usage' ? told.push(Date.now()) : undefined);
      svc.on('change', on);
      const track = (svc as unknown as { track(o: string, l: string, k: string): (e: KEvent) => void }).track(`${kind}-1`, kind, kind);
      const ev = (type: KEvent['type']) => ({ type, source: 'm1@local', at: new Date().toISOString() }) as unknown as KEvent;
      track(ev('llm.request'));
      // the answer streams for half a second: no event of the gateway in it
      const t0 = Date.now();
      while (Date.now() - t0 < 500) {
        recordTokens('m1@local', 5);
        await new Promise((r) => setTimeout(r, 20));
      }
      const during = told.filter((t) => t >= t0).length;
      assert.ok(during >= 5, `${kind}: told ${during} times while it streamed`);
      const busy = (await svc.call('status.get')) as { models: unknown[] };
      assert.ok(Array.isArray(busy.models));
      track(ev('llm.response'));
      const end = Date.now();
      await new Promise((r) => setTimeout(r, 600));
      const afterEnd = told.filter((t) => t > end);
      assert.ok(afterEnd.length >= 3, `${kind}: told after the end too (${afterEnd.length})`);
      // then it stops
      const n = told.length;
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(told.length, n, `${kind}: not told when nothing changes`);
      svc.off('change', on);
    }
  });
});
