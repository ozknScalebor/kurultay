import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { CLAMP_PROJECT, tmpProject } from '../helpers.js';
import { TEST_AGENT } from '../desktop-agent.js';

/**
 * Models that stop answering, as the desktop shows them: the quick test says so in seconds and
 * goes on with the next model, a stopped test keeps what it measured, and a model that stops
 * answering in the middle of the work turns its mark red without a test.
 */

const home = tmpProject({}, { prefix: 'k-desktop-models-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

type Row = { name: string; reachable: boolean; error?: string; stopped?: boolean; images?: boolean; unseeing?: { why: string } };
type Status = { models: Array<{ name: string; ok?: boolean; error?: string }> };

async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('desktop service: models that stop answering', () => {
  const hits: Record<string, number> = {};
  let mock: MockServerHandle;
  let hangWork = false;
  const svcs: DesktopService[] = [];
  const service = (o: ConstructorParameters<typeof DesktopService>[0] = {}) => {
    const s = new DesktopService(o);
    svcs.push(s);
    return s;
  };
  const count = (id: string) => (hits[id] = (hits[id] ?? 0) + 1);
  before(async () => {
    mock = await startMockServer([
      { id: 'good', quality: 'good', tools: true, ctx: 65_536, handler: (q) => (count('good'), hangWork && (q.tools?.length ?? 0) > 0 ? { hangMs: 10_000 } : undefined) },
      // never answers (a model the server took but does not run)
      { id: 'mute', quality: 'good', tools: true, ctx: 65_536, handler: () => (count('mute'), { hangMs: 10_000 }) },
      // answers the first request, then not (a free endpoint that got busy)
      { id: 'tired', quality: 'good', tools: true, ctx: 65_536, handler: (r) => (count('tired'), r.n === 1 ? undefined : { hangMs: 10_000 }) },
      { id: 'last', quality: 'good', tools: true, ctx: 65_536, latencyMs: 20 },
      // slow, but it keeps answering: every piece of its answer comes 40 ms after the last one
      { id: 'steady', quality: 'good', tools: true, ctx: 65_536, chunkMs: 40 },
    ]);
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
  });

  const save = (svc: DesktopService, models: string[]) =>
    svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models, helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });

  it('the quick test gives a model that does not answer a short time, once, and goes on with the next one', async () => {
    const svc = service({ quickAnswerMs: 400 });
    await save(svc, ['good', 'mute', 'tired', 'last']);
    const t0 = Date.now();
    const r = (await svc.call('test.models', { kind: 'quick' })) as { rows: Row[]; error?: string };
    const took = Date.now() - t0;
    assert.equal(r.error, undefined);
    assert.deepEqual(r.rows.map((x) => [x.name, x.reachable]), [['good', true], ['mute', false], ['tired', false], ['last', true]]);
    assert.equal(hits.mute, 2, 'a model that gave no answer in time is asked once more, not a third time');
    assert.equal(hits.tired, 3, 'nor are its other steps: the first answer, then two without an answer');
    assert.match(r.rows[1].error ?? '', /^No answer in time – .* within 400 ms/);
    assert.match(r.rows[2].error ?? '', /\(asked twice\) – it answered the first request, then not in time/);
    // four models on one server, one after another: four waits of 0.4 s, not minutes
    assert.ok(took < 5000, `took ${took} ms`);
    const st = (await svc.call('status.get')) as Status;
    assert.deepEqual(st.models.map((m) => [m.name, m.ok]), [['good', true], ['mute', false], ['tired', false], ['last', true]]);
    assert.match(st.models[1].error ?? '', /No answer in time/, 'the mark says why it is red');
  });

  it('the quick test tells slow from silent: an answer that takes longer than the limit but keeps coming is an answer', async () => {
    const svc = service({ quickAnswerMs: 200 });
    await save(svc, ['steady', 'mute']);
    const t0 = Date.now();
    const r = (await svc.call('test.models', { kind: 'quick' })) as { rows: Array<Row & { tokensPerSec?: number }>; error?: string };
    assert.equal(r.error, undefined);
    assert.deepEqual(r.rows.map((x) => [x.name, x.reachable]), [['steady', true], ['mute', false]]);
    assert.ok(Date.now() - t0 > 400, 'its answers took longer than the limit for silence');
    assert.ok((r.rows[0].tokensPerSec ?? 0) > 0, 'and its speed is measured, slow as it is');
    assert.match(r.rows[1].error ?? '', /^No answer in time/);
  });

  it('a stopped test keeps what it measured; the models it did not reach are "not tested", not "not answering"', async () => {
    const svc = service({ quickAnswerMs: 30_000 });
    await save(svc, ['last', 'mute', 'good']);
    const steps: string[] = [];
    svc.on('change', (c: { topic: string; id: string }) => c.topic === 'test' && steps.push(c.id));
    const running = svc.call('test.models', { kind: 'quick' }) as Promise<{ rows: Row[]; error?: string }>;
    await until(() => steps.some((s) => /^mute: answer and speed/.test(s)), 10_000, 'the test of mute');
    await new Promise((r) => setTimeout(r, 100));
    await svc.call('test.stop');
    const r = await running;
    assert.match(r.error ?? '', /stopped/);
    assert.deepEqual(r.rows.map((x) => [x.name, x.reachable, !!x.stopped]), [['last', true, false], ['mute', false, true], ['good', false, true]]);
    assert.equal(r.rows[1].error, undefined, 'no error is made up for a model that was not tested');
    // … whether it sees pictures and why not, as the table says it
    assert.deepEqual([r.rows[0].images, r.rows[0].unseeing], [false, { why: 'it did not read the number in the test\'s picture – it answered “mock(last) reply”' }]);
    // the finished model has its mark; the others were not tested in this run of the app: grey
    const st = (await svc.call('status.get')) as Status;
    assert.deepEqual(st.models.map((m) => [m.name, m.ok]), [['last', true], ['mute', undefined], ['good', undefined]]);
    // what is kept for Settings: the finished model's result – and no "stopped" row as if it were a result
    const kept = ((await svc.call('settings.get')) as { checks: { models: { rows: Row[] } } }).checks.models.rows;
    assert.deepEqual(kept.filter((x) => x.name === 'last').map((x) => x.reachable), [true]);
    assert.ok(kept.every((x) => !x.stopped && ['last', 'mute', 'good'].includes(x.name)), JSON.stringify(kept.map((x) => x.name)));
  });

  it('a model that stops answering during the work turns red without a test, and green again when it answers', async () => {
    // a short wait for an answer, so the test does not wait the minutes of the default
    const svc = service({ quickAnswerMs: 2000, modelSlowMs: 300, modelRetryMs: 200 });
    await save(svc, ['good']);
    const quick = (await svc.call('test.models', { kind: 'quick' })) as { rows: Row[] };
    assert.equal(quick.rows[0].reachable, true);
    assert.equal(((await svc.call('status.get')) as Status).models[0].ok, true);

    const proj = tmpProject(CLAMP_PROJECT, { git: true, prefix: 'k-desktop-models-proj-' });
    await svc.call('projects.add', { path: proj });
    // the agent's requests (with tools) go unanswered; the quick test's are answered
    hangWork = true;
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Implement clamp in src/mathutil.js', mode: 'task' })) as { id: string };
    const red = await until(async () => {
      const m = ((await svc.call('status.get')) as Status).models[0];
      return m.ok === false ? m : undefined;
    }, 60_000, 'the red mark');
    assert.match(red.error ?? '', /^No answer in time – .*did not answer within/);
    await svc.call('sessions.stop', { id }).catch(() => undefined);
    hangWork = false;
    // a newer test says it answers again
    await svc.call('test.models', { kind: 'quick' });
    assert.equal(((await svc.call('status.get')) as Status).models[0].ok, true);
  });

  it('a server that lists no models in the settings: the ones its quick test found do the work', async () => {
    const svc = service({ quickAnswerMs: 2000 });
    const saved = (await save(svc, ['good'])) as { view: { configPath: string } };
    const raw = JSON.parse(readFileSync(saved.view.configPath, 'utf8'));
    // only the address and the key: the server says which models it has
    delete raw.models;
    for (const e of raw.endpoints ?? []) delete e.models;
    writeFileSync(saved.view.configPath, JSON.stringify(raw));
    const quick = (await svc.call('test.models', { kind: 'quick' })) as { rows: Row[] };
    assert.ok(quick.rows.some((r) => r.name === 'last' && r.reachable), JSON.stringify(quick.rows.map((r) => r.name)));
    const proj = tmpProject(CLAMP_PROJECT, { git: true, prefix: 'k-desktop-models-list-' });
    await svc.call('projects.add', { path: proj });
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp?' })) as { id: string };
    const s = await until(async () => {
      const x = (await svc.call('sessions.get', { id })) as { running: boolean; turns: Array<{ model?: string; result?: { status: string; error?: string } }> };
      return !x.running && x.turns[0]?.result ? x : undefined;
    }, 60_000, 'the end of the turn');
    assert.doesNotMatch(s.turns[0].result?.error ?? '', /no model answers/);
    assert.ok(s.turns[0].model, 'a model of the quick test worked on it');
  });
});
