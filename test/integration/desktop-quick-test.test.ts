import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { tmpProject } from '../helpers.js';
import { TEST_AGENT } from '../desktop-agent.js';

/**
 * The quick test of the models when the app opens with nothing measured (its state folder deleted): every model is
 * tested, and a model that does not answer – or answers, but crawls – does not hold the others of its server: each
 * model has its own time, each mark turns green or red as soon as that model's test ends, and the whole test ends
 * in time. A server whose list of models does not answer is not waited for either.
 */

const home = tmpProject({}, { prefix: 'k-quick-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

type Status = { testing?: string; models: Array<{ name: string; ok?: boolean; error?: string; tps?: number }> };
type Row = { key: string; reachable: boolean; error?: string; notes: string[] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('desktop service: the quick test of the models – a silent or crawling model holds no other', () => {
  let mock: MockServerHandle;
  /** a model server whose list of models never answers (its chat works) */
  let deaf: Server;
  let deafUrl = '';
  /** the server its chat goes to (the shared one unless a test names its own) */
  let deafTo: string | undefined;
  const svcs: DesktopService[] = [];
  before(async () => {
    mock = await startMockServer([
      { id: 'mute', quality: 'good', tools: true, ctx: 65_536, handler: () => ({ hangMs: 60_000 }) },
      { id: 'work', quality: 'good', tools: true, ctx: 65_536 },
      { id: 'crawl', quality: 'good', tools: true, ctx: 65_536, chunkMs: 400 },
      { id: 'fresh', quality: 'good', tools: true, ctx: 65_536 },
    ]);
    // its chat is the mock's, its /models never answers
    deaf = createServer((req, res) => {
      if (req.method === 'GET' && (req.url ?? '').endsWith('/models')) return; // never answers
      const up = new URL(deafTo ?? mock.url);
      const fwd = fetch(`${up.origin}${req.url}`, { method: req.method, headers: { 'content-type': 'application/json' }, body: req.method === 'POST' ? (req as unknown as ReadableStream) : undefined, duplex: 'half' } as RequestInit);
      void fwd.then(async (r) => {
        res.writeHead(r.status, { 'content-type': r.headers.get('content-type') ?? 'application/json' });
        for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
        res.end();
      }).catch(() => res.destroy());
    });
    await new Promise<void>((r) => deaf.listen(0, '127.0.0.1', () => r()));
    deafUrl = `http://127.0.0.1:${(deaf.address() as AddressInfo).port}/v1`;
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
    deaf?.closeAllConnections();
    deaf?.close();
  });
  const service = (o: ConstructorParameters<typeof DesktopService>[0] = {}) => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, startupRetryMs: 60_000, ...o });
    svcs.push(s);
    return s;
  };
  const save = (svc: DesktopService, models: string[], helper: { baseUrl: string; models: string[] } = { baseUrl: '', models: [] }) =>
    svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models, helper, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });
  const status = (svc: DesktopService) => svc.call('status.get') as Promise<Status>;
  /** the state folder's measurements deleted: nothing measured (the settings stay) */
  const forget = () => {
    for (const f of ['checks.json', 'capabilities.json']) if (existsSync(join(home, f))) rmSync(join(home, f));
  };
  const rows = () => (JSON.parse(readFileSync(join(home, 'checks.json'), 'utf8')) as { models: { rows: Row[] } }).models.rows;

  it('four models on one server, nothing measured: all are tested; the silent one is red with the reason, the crawling one green (slow, not all measured); each mark shows as its own test ends; the test ends in time', async () => {
    // (times a loaded Windows runner keeps: 0.3 s for an answer was missed there by a model that answers at once)
    const svc = service({ quickAnswerMs: 1_000, quickModelMs: 6_000 });
    await save(svc, ['mute', 'work', 'crawl', 'fresh']);
    forget();
    // what the marks were while the test ran
    const seen: Array<{ t: number; testing?: string; marks: Array<boolean | undefined> }> = [];
    const t0 = Date.now();
    let watching = true;
    const watch = (async () => {
      while (watching) {
        const s = await status(svc);
        seen.push({ t: Date.now() - t0, testing: s.testing, marks: s.models.map((m) => m.ok) });
        await sleep(25);
      }
    })();
    await svc.startupChecks();
    const took = Date.now() - t0;
    watching = false;
    await watch;
    // every model tested: 2 × 1 s for the silent one, at most 6 s for the crawling one, the two others at once
    assert.ok(took < 15_000, `the test took ${took} ms`);
    const end = await status(svc);
    assert.equal(end.testing, undefined);
    assert.deepEqual(end.models.map((m) => [m.name, m.ok]), [['mute', false], ['work', true], ['crawl', true], ['fresh', true]]);
    assert.match(end.models[0].error ?? '', /answer/i, 'red with the reason');
    // while the test ran: work green before crawl and fresh had their marks (not all grey until the end)
    const during = seen.filter((x) => x.testing === 'quick');
    assert.ok(during.some((x) => x.marks[0] === false && x.marks[1] === true && x.marks[3] === undefined), JSON.stringify(during.map((x) => x.marks)));
    assert.ok(during.some((x) => x.marks[0] === undefined && x.marks[1] === undefined), 'grey at first');
    // what was saved: four rows; the crawling one answered but was not measured whole
    const saved = new Map(rows().map((r) => [r.key.split('@')[0], r]));
    assert.deepEqual([...saved.keys()].sort(), ['crawl', 'fresh', 'mute', 'work']);
    assert.equal(saved.get('mute')!.reachable, false);
    assert.equal(saved.get('crawl')!.reachable, true);
    assert.ok(saved.get('crawl')!.notes.some((n) => /^slow: the quick test gives a model 6 s – it answered, the rest was not measured$/.test(n)), saved.get('crawl')!.notes.join(' | '));
  });

  it('a model that never answers within its own time: red – "no answer within N s"; the next model of its server is tested right after', async () => {
    const svc = service({ quickAnswerMs: 5_000, quickModelMs: 1_000 });
    await save(svc, ['mute', 'work']);
    forget();
    const t0 = Date.now();
    await svc.startupChecks();
    assert.ok(Date.now() - t0 < 5_000, `${Date.now() - t0} ms – the model's own time ended it, not the silence of 5 s`);
    const end = await status(svc);
    assert.deepEqual(end.models.map((m) => [m.name, m.ok]), [['mute', false], ['work', true]]);
    const mute = rows().find((r) => r.key.startsWith('mute@'))!;
    assert.ok(mute.notes.includes('unreachable: no answer within 1 s (the quick test\'s time for a model)'), mute.notes.join(' | '));
    assert.match(mute.error ?? '', /no answer within 1 s/);
  });

  it('a server whose list of models does not answer: not waited for – its models (named in the settings) are tested', async () => {
    // a model server of its own (the silent model of the tests before keeps requests open on the shared one for a minute)
    const own = await startMockServer([{ id: 'work', quality: 'good', tools: true, ctx: 65_536 }, { id: 'fresh', quality: 'good', tools: true, ctx: 65_536 }]);
    deafTo = own.url;
    try {
      const svc = service({ quickAnswerMs: 1_500, quickModelMs: 3_000 });
      await svc.call('settings.save', { access: { baseUrl: own.url, apiKey: '', models: ['work'], helper: { baseUrl: deafUrl, models: ['fresh'] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });
      forget();
      const t0 = Date.now();
      await svc.startupChecks();
      const took = Date.now() - t0;
      const end = await status(svc);
      assert.ok(took < 10_000, `${took} ms – ${JSON.stringify(end.models)}`);
      assert.deepEqual(end.models.map((m) => [m.name, m.ok]), [['work', true], ['fresh', true]], JSON.stringify(end.models));
    } finally {
      deafTo = undefined;
      await own.close();
    }
  });

  it('the whole quick test has a limit: past it the models not tested yet are said to be not tested, the ones done keep their marks', async () => {
    const svc = service({ quickAnswerMs: 2_000, quickModelMs: 10_000, quickLimitMs: 1_500 });
    await save(svc, ['work', 'mute', 'fresh']);
    forget();
    const r = (await svc.call('test.models', { kind: 'quick' })) as { error?: string; rows: Array<{ key: string; reachable: boolean; stopped?: boolean }> };
    assert.match(r.error ?? '', /^the quick test took more than 2 s and was stopped – a model or the server answers too slowly/);
    const by = new Map(r.rows.map((x) => [x.key.split('@')[0], x]));
    assert.equal(by.get('work')!.reachable, true);
    assert.equal(by.get('mute')!.stopped, true);
    assert.equal(by.get('fresh')!.stopped, true);
    assert.deepEqual((await status(svc)).models.map((m) => [m.name, m.ok]), [['work', true], ['mute', undefined], ['fresh', undefined]]);
  });
});
