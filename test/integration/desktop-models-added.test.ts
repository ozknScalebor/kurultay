import assert from 'node:assert/strict';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { tmpProject } from '../helpers.js';

/**
 * Settings › Models: a model added or removed counts at once. Only the list of models is written; the table and the
 * sidebar's models are the ones set up now; an added model gets its quick test and the others are not asked again.
 */

const home = tmpProject({}, { prefix: 'k-models-added-home-' });
process.env.KURULTAY_HOME = home;

type Row = { name: string; role: string; reachable?: boolean; tokensPerSec?: number; testing?: boolean };
type Table = { at?: string; rows: Row[] };
type Result = { rows: Array<{ name: string; reachable: boolean }>; error?: string };

describe('desktop service: a model added or removed in the settings', () => {
  let mock: MockServerHandle;
  let svc: DesktopService;
  /** how often each model was asked */
  const asked: Record<string, number> = {};
  /** the models hold their answers until the gate opens */
  let gate: Promise<void> | undefined;
  let open = () => {};
  /** only this model holds its answers (none: every model) */
  let holds: string | undefined;
  const hold = (id?: string) => ((holds = id), gate = new Promise((r) => (open = () => { gate = undefined; r(); })));
  const file = () => JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Record<string, unknown>;
  const table = () => svc.call('models.rows') as Promise<Table>;
  const names = async () => (await table()).rows.map((r) => r.name);
  const sidebar = async () => ((await svc.call('status.get')) as { models: Array<{ name: string }> }).models.map((m) => m.name);
  const until = async (ok: () => boolean | Promise<boolean>, what: string) => {
    for (let i = 0; i < 400; i++) {
      if (await ok()) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.fail(`not reached: ${what}`);
  };

  before(async () => {
    mock = await startMockServer(['a', 'b', 'c', 'd'].map((id) => ({
      id, quality: 'good' as const, tools: true, ctx: 65_536,
      handler: () => {
        asked[id] = (asked[id] ?? 0) + 1;
        return gate && (!holds || holds === id) ? { content: 'PONG', after: gate } : undefined;
      },
    })));
    svc = new DesktopService({ heartbeatMs: 20, quietMs: 30 });
  });
  after(async () => {
    open();
    await svc.dispose();
    await mock.close();
  });
  beforeEach(async () => {
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['a', 'b'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });
    await svc.call('test.models', { kind: 'quick' });
    for (const k of Object.keys(asked)) delete asked[k];
  });

  it('removed: gone from config.json, the table and the sidebar at once; the next one is the primary', async () => {
    assert.deepEqual(await names(), ['a', 'b']);
    await svc.call('settings.save', { access: { models: ['b'], aliases: {} } });
    assert.deepEqual(file().models, ['b']);
    assert.deepEqual(await sidebar(), ['b']);
    const { rows } = await table();
    assert.deepEqual(rows.map((r) => [r.name, r.role, r.reachable]), [['b', 'primary', true]]);
    assert.deepEqual(asked, {}, 'no model is asked for it');
  });

  it('added: in the table without measurements, then tested alone; the others keep theirs', async () => {
    await svc.call('settings.save', { access: { models: ['a', 'b', 'c'], aliases: { c: 'Third' } } });
    assert.deepEqual(file().models, ['a', 'b', { id: 'c', alias: 'Third' }]);
    assert.equal((await table()).rows[2].reachable, undefined);
    hold();
    const test = svc.call('test.added', { models: ['c'] }) as Promise<Result>;
    await until(() => !!asked.c, 'c is asked');
    assert.deepEqual((await table()).rows.map((r) => !!r.testing), [false, false, true]);
    assert.deepEqual(((await svc.call('status.get')) as { models: Array<{ ok?: boolean }> }).models.map((m) => m.ok), [true, true, undefined], 'the marks of the others stay');
    open();
    assert.equal((await test).error, undefined);
    assert.deepEqual(Object.keys(asked), ['c']);
    assert.deepEqual((await table()).rows.map((r) => [r.name, r.reachable, !!r.testing]), [['a', true, false], ['b', true, false], ['c', true, false]]);
  });

  it('added while a test runs: tested after it, all that came meanwhile together', async () => {
    hold();
    const running = svc.call('test.models', { kind: 'quick' });
    await until(() => !!asked.a, 'the first test');
    await svc.call('settings.save', { access: { models: ['a', 'b', 'c'], aliases: {} } });
    const one = svc.call('test.added', { models: ['c'] });
    await svc.call('settings.save', { access: { models: ['a', 'b', 'c', 'd'], aliases: {} } });
    const two = svc.call('test.added', { models: ['d'] });
    open();
    await Promise.all([running, one, two]);
    assert.deepEqual((await table()).rows.map((r) => [r.name, r.reachable]), [['a', true], ['b', true], ['c', true], ['d', true]]);
    assert.deepEqual(await svc.call('test.status'), { running: false, kind: undefined, step: undefined });
  });

  it('Quick test pressed while only the added model is tested: every model is asked after it', async () => {
    await svc.call('settings.save', { access: { models: ['a', 'b', 'c'], aliases: {} } });
    hold();
    const added = svc.call('test.added', { models: ['c'] });
    await until(() => !!asked.c, 'c is asked');
    const all = svc.call('test.models', { kind: 'quick' }) as Promise<Result>;
    open();
    await added;
    assert.deepEqual((await all).rows.map((r) => r.name).sort(), ['a', 'b', 'c']);
    assert.ok(asked.a && asked.b);
  });

  it('removed while it is tested: not in the table afterwards; stopped: the others keep what was measured', async () => {
    await svc.call('settings.save', { access: { models: ['a', 'b', 'c', 'd'], aliases: {} } });
    hold('d');
    const test = svc.call('test.added', { models: ['c', 'd'] });
    await until(() => !!asked.d, 'c is measured, d is asked');
    await svc.call('settings.save', { access: { models: ['a', 'b', 'd'], aliases: {} } });
    await svc.call('test.stop');
    open();
    await test;
    const kept = (JSON.parse(readFileSync(join(home, 'checks.json'), 'utf8')) as { models: { rows: Array<{ name: string }> } }).models.rows.map((r) => r.name);
    assert.deepEqual(kept.filter((n) => n !== 'c'), ['a', 'b'], 'saved: what was measured of the others');
    assert.deepEqual((await table()).rows.map((r) => [r.name, r.reachable]).slice(0, 2), [['a', true], ['b', true]]);
    assert.ok(!(await names()).includes('c'));
  });

  it('only the list is written: other keys, a model\'s own settings and the other servers stay', async () => {
    const own = { id: 'a', contextWindow: 32_000 };
    writeFileSync(join(home, 'config.json'), JSON.stringify({ endpoints: [{ name: 'one', baseUrl: mock.url, models: [own, 'b'] }, { name: 'two', baseUrl: mock.url, models: ['d'] }], note: 'mine' }));
    await svc.call('settings.save', { access: { models: ['a', 'c', 'c', ' '], aliases: {} } });
    assert.deepEqual(file(), { endpoints: [{ name: 'one', baseUrl: mock.url, models: [own, 'c'] }, { name: 'two', baseUrl: mock.url, models: ['d'] }], note: 'mine' });
    // no server yet: the list is kept for it
    writeFileSync(join(home, 'config.json'), '{"models":["a"]}');
    await svc.call('settings.save', { access: { models: ['b'], aliases: {} } });
    assert.deepEqual(file(), { models: ['b'] });
    await svc.call('settings.save', { access: { baseUrl: mock.url } });
    assert.deepEqual(await names(), ['b']);
    // a config.json that is not valid starts anew, and what it held is kept beside it
    writeFileSync(join(home, 'config.json'), '{ broken, "token": "mine" }');
    const r = (await svc.call('settings.save', { access: { models: ['b'], aliases: {} } })) as { said: string[] };
    assert.deepEqual(file(), { models: ['b'] });
    const kept = readdirSync(home).filter((f) => f.startsWith('config.json.unreadable-'));
    assert.equal(kept.length, 1);
    assert.equal(readFileSync(join(home, kept[0]!), 'utf8'), '{ broken, "token": "mine" }');
    assert.ok(r.said[0]!.includes(kept[0]!), 'where it is, is said');
    assert.ok(Array.isArray((await table()).rows));
  });
});
