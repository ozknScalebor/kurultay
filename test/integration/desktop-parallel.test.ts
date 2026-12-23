import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import type { Router } from '../../src/llm/router.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { tmpProject } from '../helpers.js';

/**
 * How many requests at a time a model server gets: measured once by the quick test, not a fixed number. The stand-in
 * server works on `lanes` requests at a time, 80 ms each, and lets the others wait – as a real one does.
 */

const home = tmpProject({}, { prefix: 'k-parallel-home-' });
process.env.KURULTAY_HOME = home;

describe('desktop service: how many requests at a time a server takes', () => {
  let mock: MockServerHandle;
  let svc: DesktopService;
  let lanes = 8;
  let free: number[] = [];
  /** requests of the measurement */
  let ramp = 0;
  /** the measurement gets no answer */
  let silent = false;
  /** the nth request of the measurement takes this much longer, once */
  let slowOnce = 0;
  const DAY = 24 * 3600_000;

  const checks = () => JSON.parse(readFileSync(join(home, 'checks.json'), 'utf8')) as { parallel?: Record<string, { url: string; at: string; n?: number }> };
  const saved = () => (existsSync(join(home, 'checks.json')) ? Object.values(checks().parallel ?? {})[0] : undefined);
  const limit = () => {
    const r = (svc as unknown as { agentRouter(): Router }).agentRouter();
    return [...(r as unknown as { endpointSlots: Map<string, { limit: number }> }).endpointSlots.values()][0].limit;
  };
  const quick = () => svc.call('test.models', { kind: 'quick' });
  const start = () => new DesktopService({ heartbeatMs: 20, quietMs: 30, parallelMs: 1500, startupRetryMs: 10 });

  before(async () => {
    mock = await startMockServer(['a', 'b'].map((id) => ({
      id, quality: 'good' as const, tools: true, ctx: 65_536,
      handler: (req) => {
        if (!/rivers/.test(JSON.stringify(req.messages))) return undefined;
        ramp++;
        if (silent) return { hangMs: 5000 };
        const now = Date.now();
        while (free.length < lanes) free.push(0);
        const lane = free.indexOf(Math.min(...free));
        free[lane] = Math.max(now, free[lane]) + 80 + (slowOnce && ramp === slowOnce ? 400 : 0);
        return { content: 'word '.repeat(40), completionTokens: 40, delayMs: free[lane] - now };
      },
    })));
  });
  after(() => mock.close());
  beforeEach(async () => {
    for (const f of ['checks.json', 'config.json', 'capabilities.json']) rmSync(join(home, f), { force: true });
    lanes = 8;
    free = [];
    ramp = slowOnce = 0;
    silent = false;
    writeFileSync(join(home, 'config.json'), JSON.stringify({ endpoints: [{ name: 'srv', baseUrl: mock.url, apiKey: 'x', models: ['a', 'b'] }] }));
    svc = start();
  });
  afterEach(() => svc.dispose());

  it('a server that takes many: more than two at a time after the quick test, for all of its models', async () => {
    assert.equal(limit(), 2, 'nothing measured yet');
    await quick();
    assert.equal(ramp, 1 + 2 + 4);
    assert.equal(saved()?.n, 6);
    assert.equal(limit(), 6);
  });

  it('a server that works on one after another keeps two: with one, a long answer would hold up every other work', async () => {
    lanes = 1;
    await quick();
    assert.equal(ramp, 1 + 2 + 2, 'a step without a gain is measured once more');
    assert.equal(saved()?.n, 2);
    assert.equal(limit(), 2);
  });

  it('one slow answer does not stand for the server', async () => {
    slowOnce = 2;
    await quick();
    assert.equal(ramp, 1 + 2 + 2 + 4);
    assert.equal(limit(), 6);
  });

  it('once per server: the next test does not measure again, another address does', async () => {
    await quick();
    ramp = 0;
    await quick();
    assert.equal(ramp, 0);
    const c = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as { endpoints: Array<{ baseUrl: string }> };
    c.endpoints[0].baseUrl = mock.url.replace('127.0.0.1', 'localhost');
    writeFileSync(join(home, 'config.json'), JSON.stringify(c));
    assert.equal(limit(), 2, 'the number of the old address does not count');
    await quick();
    assert.equal(ramp, 7);
  });

  it('what the settings say wins, and a plan with a limit per minute is not spent on it', async () => {
    for (const [set, n] of [[{ maxConcurrency: 3 }, 3], [{ requestsPerMinute: 600 }, 2]] as const) {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ endpoints: [{ name: 'srv', baseUrl: mock.url, apiKey: 'x', models: ['a', 'b'], ...set }] }));
      await quick();
      assert.equal(ramp, 0);
      assert.equal(limit(), n);
    }
  });

  it('not measured in time: it stays at two, the models keep their marks, and it is tried again a day later', async () => {
    silent = true;
    const r = (await quick()) as { error?: string; rows: Array<{ reachable: boolean }> };
    assert.equal(r.error, undefined);
    assert.deepEqual(r.rows.map((x) => x.reachable), [true, true]);
    assert.equal(limit(), 2);
    const n = ramp;
    await quick();
    assert.equal(ramp, n, 'not at every test');
    const c = checks();
    c.parallel!.srv.at = new Date(Date.now() - DAY - 1000).toISOString();
    writeFileSync(join(home, 'checks.json'), JSON.stringify(c));
    silent = false;
    await quick();
    assert.equal(limit(), 6);
  });

  it('when the app opens: a server never measured is, also when its models answered last time', async () => {
    await quick();
    const c = checks();
    delete c.parallel;
    writeFileSync(join(home, 'checks.json'), JSON.stringify(c));
    ramp = 0;
    await svc.dispose();
    svc = start();
    await svc.startupChecks();
    assert.equal(ramp, 7);
    assert.equal(limit(), 6);
    ramp = 0;
    await svc.dispose();
    svc = start();
    await svc.startupChecks();
    assert.equal(ramp, 0, 'and not at the next start');
  });

  it('not beside other work, which would make the server look slower than it is', async () => {
    const usage = (svc as unknown as { usage: Map<string, unknown> }).usage;
    usage.set('session', { label: 's', kind: 'session', models: new Map() });
    await quick();
    assert.equal(ramp, 0);
    usage.delete('session');
    await quick();
    assert.equal(ramp, 7);
  });
});
