import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { CLAMP_PROJECT, tmpProject } from '../helpers.js';
import { TEST_AGENT } from '../desktop-agent.js';

/**
 * While the models are tested no new work starts. What a person asks for is refused with the
 * reason; what the app starts by itself (the Jira queue and watch, a folder's analysis, a turn
 * queued behind another) waits and goes on when the test ends. The marks of the models are grey
 * when the app opens and during a test; a finished test (or the work) of this run gives them
 * their colour.
 */

const home = tmpProject({}, { prefix: 'k-desktop-gate-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

type Status = { testing?: string; models: Array<{ name: string; ok?: boolean; error?: string }> };
type Queue = { running?: string; paused: boolean; items: Array<{ key: string; state: string }>; history: Array<{ key: string; status: string }> };
type SessionView = { running: boolean; status: string; turns: Array<{ text: string; answer?: string; result?: { status: string; error?: string }; log: { stages: Array<{ lines?: Array<{ what: string }>; steps?: Array<{ what: string }> }> } }> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(20);
  }
}

describe('desktop service: no new work while the models are tested', () => {
  let mock: MockServerHandle;
  let jira: Server;
  let jiraUrl = '';
  let jiraHits = 0;
  /** how long the model "slow" waits before it answers: the length of a test */
  let slowMs = 0;
  /**
   * The test of the models is held at "slow" until the test of this file lets it go on: every
   * holdTest() holds the next first question (PONG) "slow" gets, and returns what lets it go.
   */
  const holds: Array<{ p: Promise<void>; open: () => void }> = [];
  const issued: Array<() => void> = [];
  const holdTest = () => {
    slowMs = 0;
    let open = () => {};
    const p = new Promise<void>((r) => (open = r));
    holds.push({ p, open });
    issued.push(open);
    return open;
  };
  /** lets every held test go on */
  const openTest = () => {
    holds.length = 0;
    for (const o of issued.splice(0)) o();
  };
  /** "work" answers the test's short questions at once and everything else after this long */
  let workMs = 0;
  /** the "Jira" answers when this resolves */
  let jiraHeld: Promise<void> | undefined;
  /** "flaky" does not answer while this is set */
  let flakyDown = false;
  const svcs: DesktopService[] = [];
  const service = (o: ConstructorParameters<typeof DesktopService>[0] = {}) => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, ...o });
    svcs.push(s);
    return s;
  };
  const isTest = (messages: Array<{ content: string | null }>) => /PONG|Count from 1 to 60|weather in Ankara|"lang"/.test(messages.map((m) => m.content ?? '').join('\n'));
  let project = '';

  before(async () => {
    mock = await startMockServer([
      { id: 'work', quality: 'good', tools: true, ctx: 65_536, handler: (r) => (workMs && !isTest(r.messages) ? { content: 'clamp is defined in src/mathutil.js', delayMs: workMs } : undefined) },
      { id: 'slow', quality: 'good', tools: true, ctx: 65_536, handler: (r) => {
        if (!/PONG/.test(r.messages.map((m) => m.content ?? '').join(''))) return undefined;
        const h = holds.shift();
        return h ? { content: 'PONG', after: h.p } : slowMs ? { content: 'PONG', delayMs: slowMs } : undefined;
      } },
      { id: 'flaky', quality: 'good', tools: true, ctx: 65_536, handler: () => (flakyDown ? { hangMs: 5000 } : undefined) },
      { id: 'fresh', quality: 'good', tools: true, ctx: 65_536 },
      { id: 'mute', quality: 'good', tools: true, ctx: 65_536, handler: () => ({ hangMs: 5000 }) },
    ]);
    // a "Jira" that only counts what asks it, and refuses
    jira = createServer((_req, res) => {
      jiraHits++;
      void (jiraHeld ?? Promise.resolve()).then(() => res.writeHead(503, { 'content-type': 'application/json' }).end('{}'));
    });
    await new Promise<void>((r) => jira.listen(0, '127.0.0.1', () => r()));
    jiraUrl = `http://127.0.0.1:${(jira.address() as AddressInfo).port}`;
    project = tmpProject(CLAMP_PROJECT, { git: true, prefix: 'k-desktop-gate-proj-' });
  });
  after(async () => {
    openTest();
    for (const s of svcs) await s.dispose();
    await mock?.close();
    jira?.close();
  });

  const save = (svc: DesktopService, models: string[], withJira = false) =>
    svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models, helper: { baseUrl: '', models: [] }, jira: { url: withJira ? jiraUrl : '', token: withJira ? 'pat' : '', username: '', mention: '' }, gitlab: { url: '', token: '' } } }) as Promise<{ view: { configPath: string } }>;
  const status = (svc: DesktopService) => svc.call('status.get') as Promise<Status>;
  const marks = async (svc: DesktopService) => (await status(svc)).models.map((m) => [m.name, m.ok]);
  /** the Jira work of a service is stopped and over: it asks the "Jira" nothing more */
  const quiet = (svc: DesktopService) => until(async () => ((await svc.call('jira.stop')) as { ok: boolean }).ok === false, 20_000, 'the end of the Jira work');
  const testing = (svc: DesktopService) => svc.call('test.status') as Promise<{ running: boolean }>;

  /** the results of the last model test are gone (as on a first start) */
  const forget = () => {
    const f = join(home, 'checks.json');
    if (!existsSync(f)) return;
    const c = JSON.parse(readFileSync(f, 'utf8')) as Record<string, unknown>;
    delete c.models;
    writeFileSync(f, JSON.stringify(c));
  };

  it('nothing measured yet: the start-up test tests every model, the marks grey until it ends – then their colours', async () => {
    slowMs = 0;
    forget();
    holdTest();
    const svc = service();
    await save(svc, ['work', 'slow']);
    assert.deepEqual(await marks(svc), [['work', undefined], ['slow', undefined]]);
    const topics: string[] = [];
    const steps1: string[] = [];
    svc.on('change', (c: { topic: string; id: string }) => (topics.push(c.topic), c.topic === 'test' && steps1.push(c.id)));
    const done = svc.startupChecks();
    // at once, before anything else of the app could start: the test runs and the marks stay grey
    await until(async () => ((await testing(svc)).running ? true : undefined), 5_000, 'the test');
    const during = await status(svc);
    assert.equal(during.testing, 'quick');
    assert.deepEqual(during.models.map((m) => m.ok), [undefined, undefined]);
    assert.ok(topics.includes('status'), 'the window is told that the test began');
    await until(() => steps1.some((x) => /^slow: connect/.test(x)), 20_000, 'the test of slow');
    assert.deepEqual((await status(svc)).models.map((m) => m.ok), [undefined, undefined]);
    openTest();
    await done;
    const end = await status(svc);
    assert.equal(end.testing, undefined);
    assert.deepEqual(end.models.map((m) => [m.name, m.ok]), [['work', true], ['slow', true]]);
  });

  it('when the app opens again: the models that answered last time are green at once and not tested; a red one and one never measured are – only they', async () => {
    slowMs = 0;
    // the results of the test before (work and slow answered)
    const again = service();
    await save(again, ['work', 'slow']);
    const steps: string[] = [];
    again.on('change', (c: { topic: string; id: string }) => c.topic === 'test' && c.id && steps.push(c.id));
    await again.startupChecks();
    assert.deepEqual(steps, [], 'no model tested');
    assert.equal((await status(again)).testing, undefined);
    assert.deepEqual(await marks(again), [['work', true], ['slow', true]], 'green at once, as last measured');
    // two models more: "mute" (does not answer) and "fresh" – never measured: only they are tested
    const more = service({ quickAnswerMs: 150, startupRetryMs: 20 });
    await save(more, ['work', 'slow', 'mute', 'fresh']);
    const steps2: string[] = [];
    more.on('change', (c: { topic: string; id: string }) => c.topic === 'test' && c.id && steps2.push(c.id));
    await more.startupChecks();
    assert.deepEqual([...new Set(steps2.map((x) => x.split(':')[0]))].sort(), ['fresh', 'mute']);
    assert.deepEqual(await marks(more), [['work', true], ['slow', true], ['mute', false], ['fresh', true]]);
    const kept = JSON.parse(readFileSync(join(home, 'checks.json'), 'utf8')).models.rows.map((r: { key: string; reachable: boolean }) => [r.key.split('@')[0], r.reachable]).sort();
    assert.deepEqual(kept, [['fresh', true], ['mute', false], ['slow', true], ['work', true]], 'the rows of the models not tested are kept');
    // the next start: only the red one
    const third = service({ quickAnswerMs: 150, startupRetryMs: 20 });
    const steps3: string[] = [];
    third.on('change', (c: { topic: string; id: string }) => c.topic === 'test' && c.id && steps3.push(c.id));
    await third.startupChecks();
    assert.deepEqual([...new Set(steps3.map((x) => x.split(':')[0]))], ['mute']);
    assert.deepEqual(await marks(third), [['work', true], ['slow', true], ['mute', false], ['fresh', true]]);
  });

  it('refuses what a person starts during the test, with the reason – and takes it when the test is done', async () => {
    slowMs = 0;
    workMs = 0;
    const svc = service();
    await save(svc, ['work', 'slow'], true);
    await svc.call('projects.add', { path: project });
    // a session and a plan from before the test
    slowMs = 0;
    await svc.call('test.models', { kind: 'quick' });
    const { id } = (await svc.call('sessions.start', { project, text: 'Where is clamp defined?' })) as { id: string };
    await until(async () => !((await svc.call('sessions.get', { id })) as SessionView).running, 60_000, 'the first answer');
    const { id: planId } = (await svc.call('sessions.start', { project, text: 'Make a plan for clamp in src/mathutil.js' })) as { id: string };
    await until(async () => !((await svc.call('sessions.get', { id: planId })) as SessionView).running, 60_000, 'the plan');
    const { id: askId } = (await svc.call('ask.send', { text: 'What is a clamp function?' })) as { id: string };
    await until(async () => !((await svc.call('ask.get', { id: askId })) as { running?: boolean }).running, 60_000, 'the answer');

    holdTest();
    const hitsBefore = jiraHits;
    const test = svc.call('test.models', { kind: 'quick' });
    const why = /the models are being tested – .* when the test is done \(Settings › Models › Stop ends it\)/;
    await assert.rejects(svc.call('sessions.start', { project, text: 'Implement clamp', mode: 'task' }), why);
    await assert.rejects(svc.call('sessions.start', { project, text: 'Where is clamp?' }), why);
    await assert.rejects(svc.call('sessions.send', { id, text: 'And where is it used?' }), why);
    await assert.rejects(svc.call('sessions.send', { id: planId, text: 'Do it' }), why);
    await assert.rejects(svc.call('ask.send', { text: 'Another question' }), /ask when the test is done/);
    await assert.rejects(svc.call('ask.send', { id: askId, text: 'And one more' }), why);
    await assert.rejects(svc.call('jira.run'), /press Run when the test is done/);
    await assert.rejects(svc.call('jira.run', { key: 'ABC-1' }), why);
    // nothing was started or written by the refused requests
    assert.equal(((await svc.call('sessions.get', { id })) as SessionView).turns.length, 1);
    assert.equal(((await svc.call('ask.get', { id: askId })) as { turns: unknown[] }).turns.length, 1);
    assert.equal(((await svc.call('projects.list')) as Array<{ sessions: unknown[] }>)[0].sessions.length, 2);
    assert.equal(((await svc.call('sessions.get', { id: planId })) as SessionView).turns.length, 1);
    assert.equal(jiraHits, hitsBefore, 'the Jira work did not start');
    // what does not start work is still answered
    assert.ok(await svc.call('sessions.get', { id }));
    assert.ok(await svc.call('projects.list'));
    assert.ok(await svc.call('settings.get'));
    assert.equal((await testing(svc)).running, true, 'all of it during the test');
    openTest();
    await test;

    // the same requests after the test
    const sent = (await svc.call('sessions.send', { id, text: 'And where is it used?' })) as { queued: boolean };
    assert.equal(sent.queued, false);
    await until(async () => !((await svc.call('sessions.get', { id })) as SessionView).running, 60_000, 'the second answer');
    assert.deepEqual(await svc.call('sessions.send', { id: planId, text: 'Do it' }), { queued: false });
    await svc.call('sessions.stop', { id: planId });
    assert.ok(((await svc.call('ask.send', { id: askId, text: 'And one more' })) as { id: string }).id);
    await until(async () => !((await svc.call('sessions.get', { id: planId })) as SessionView).running, 60_000, 'the stopped task');
  });

  it('a person can stop the test: the boxes open at once, the tested models have their colour, the others stay grey', async () => {
    holdTest();
    forget();
    const svc = service();
    await save(svc, ['work', 'slow']);
    const steps: string[] = [];
    svc.on('change', (c: { topic: string; id: string }) => c.topic === 'test' && steps.push(c.id));
    const done = svc.startupChecks();
    await until(() => steps.some((s) => /^slow: connect/.test(s)), 10_000, 'the test of slow');
    await assert.rejects(svc.call('sessions.start', { project, text: 'x' }), /being tested/);
    const t0 = Date.now();
    await svc.call('test.stop');
    await done;
    openTest();
    assert.ok(Date.now() - t0 < 2000, 'a stop ends the start-up checks – no second test a minute later');
    assert.equal((await status(svc)).testing, undefined);
    assert.deepEqual(await marks(svc), [['work', true], ['slow', undefined]]);
    const { id } = (await svc.call('sessions.start', { project, text: 'Where is clamp defined?' })) as { id: string };
    await svc.call('sessions.stop', { id });
    await until(async () => !((await svc.call('sessions.get', { id })) as SessionView).running, 30_000, 'the stopped session');
  });

  it('the start-up test is repeated only when no model answered; one silent model among others is not a reason', async () => {
    slowMs = 0;
    forget();
    const count = async (models: string[], o: ConstructorParameters<typeof DesktopService>[0]) => {
      const svc = service(o);
      await save(svc, models);
      let tests = 0;
      svc.on('change', (c: { topic: string; id: string }) => c.topic === 'test' && c.id === '' && tests++);
      await svc.startupChecks();
      return { tests, marks: await marks(svc) };
    };
    assert.deepEqual(await count(['work', 'mute'], { startupRetryMs: 20, quickAnswerMs: 150 }), { tests: 1, marks: [['work', true], ['mute', false]] });
    // work answered at the first start: green at once, not tested again
    assert.deepEqual(await count(['work'], { startupRetryMs: 20 }), { tests: 0, marks: [['work', true]] });
    // mute alone, red last time: tested – and when no model answered, once more a bit later
    assert.deepEqual(await count(['mute'], { startupRetryMs: 20, quickAnswerMs: 150 }), { tests: 2, marks: [['mute', false]] });
    // a test a person stopped before any model answered is not started again behind their back
    holdTest();
    const svc = service({ startupRetryMs: 20 });
    await save(svc, ['slow']);
    const ends: string[] = [];
    const steps: string[] = [];
    svc.on('change', (c: { topic: string; id: string }) => c.topic === 'test' && (c.id ? steps : ends).push(c.id));
    const done = svc.startupChecks();
    await until(() => steps.length, 10_000, 'the test of slow');
    await svc.call('test.stop');
    await done;
    openTest();
    await sleep(150);
    assert.equal(ends.length, 1);
    assert.equal((await testing(svc)).running, false);
    slowMs = 0;
  });

  it('the Jira queue waits for the test and starts when it ends', async () => {
    holdTest();
    const svc = service();
    await save(svc, ['work', 'slow'], true);
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: false, items: [{ key: 'ABC-1', title: 'first', added: new Date().toISOString() }], history: [] }));
    const hitsBefore = jiraHits;
    // as the app does it: the checks first, then the queue and the watch go on
    const test = svc.call('test.models', { kind: 'quick' });
    svc.resumeWatch();
    await svc.call('jira.queue.add', { key: 'ABC-2', title: 'second' });
    await sleep(150);
    const q = (await svc.call('jira.queue')) as Queue;
    assert.deepEqual([q.running, q.paused, q.items.map((i) => [i.key, i.state]), q.history.length], [undefined, false, [['ABC-1', 'queued'], ['ABC-2', 'queued']], 0]);
    assert.equal((await status(svc) as Status & { jiraKey?: string }).jiraKey, undefined);
    assert.equal(jiraHits, hitsBefore, 'nothing asked Jira during the test');
    assert.equal((await testing(svc)).running, true);
    openTest();
    await test;
    // the first issue of the queue starts by itself (this Jira refuses it: it ends in the history)
    await until(async () => jiraHits > hitsBefore, 20_000, 'the Jira work after the test');
    await until(async () => {
      const v = (await svc.call('jira.queue')) as Queue;
      return v.running === 'ABC-1' || v.history.some((x) => x.key === 'ABC-1');
    }, 20_000, 'the first issue of the queue');
    await svc.call('jira.queue.pause', { paused: true });
    await quiet(svc);
  });

  it('a full probe asked during the start-up test starts right behind it: the queue waits for both, with no gap between them', async () => {
    const openQuick = holdTest();
    const openFull = holdTest();
    const svc = service();
    await save(svc, ['work', 'slow'], true);
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: false, items: [{ key: 'ABC-3', title: 'waits for both', added: new Date().toISOString() }], history: [] }));
    const hitsBefore = jiraHits;
    const seen: Array<{ kind?: string; hits: number; queue: unknown; testing?: string }> = [];
    // at every end of a test: is another one running already, and did the Jira work start?
    svc.on('change', (c: { topic: string; id: string }) => {
      if (c.topic !== 'test' || c.id !== '') return;
      void (async () => {
        const st = (await svc.call('test.status')) as { running: boolean; kind?: string };
        const q = (await svc.call('jira.queue')) as Queue;
        seen.push({ kind: st.kind, hits: jiraHits - hitsBefore, queue: [q.running, q.paused, q.items.map((i) => i.key), q.history.length], testing: (await status(svc)).testing });
      })();
    });
    const quick = svc.call('test.models', { kind: 'quick' });
    svc.resumeWatch();
    const full = svc.call('test.models', { kind: 'full' }) as Promise<{ rows: Array<{ name: string; reachable: boolean }>; error?: string }>;
    await assert.rejects(svc.call('sessions.start', { project, text: 'x' }), /being tested/);
    // the quick test goes on; the full one behind it is held in turn
    openQuick();
    await quick;
    await sleep(50);
    // the quick test is over, the full one runs – and nothing started in between
    assert.deepEqual(seen[0], { kind: 'full', hits: 0, queue: [undefined, false, ['ABC-3'], 0], testing: 'full' });
    await assert.rejects(svc.call('jira.run'), /being tested/);
    openFull();
    const r = await full;
    assert.equal(r.error, undefined);
    assert.deepEqual(r.rows.map((x) => x.reachable), [true, true]);
    await until(async () => {
      const v = (await svc.call('jira.queue')) as Queue;
      return v.running === 'ABC-3' || v.history.some((x) => x.key === 'ABC-3' && x.status !== 'not started');
    }, 20_000, 'the queue after both tests');
    await until(() => jiraHits > hitsBefore, 20_000, 'the Jira work');
    await svc.call('jira.queue.pause', { paused: true });
    await quiet(svc);
  });

  it('the Jira watch alone – nothing in the queue – looks at Jira right after the test, not a round later', async () => {
    holdTest();
    const svc = service();
    await save(svc, ['work', 'slow'], true);
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: false, items: [], history: [] }));
    const hitsBefore = jiraHits;
    const test = svc.call('test.models', { kind: 'quick' });
    await svc.call('jira.watch', { on: true });
    await sleep(150);
    assert.equal(jiraHits, hitsBefore, 'the watch waits for the test');
    assert.equal((await testing(svc)).running, true);
    openTest();
    await test;
    await until(() => jiraHits > hitsBefore, 10_000, 'the watch after the test');
    await svc.call('jira.watch', { on: false });
    await quiet(svc);
  });

  it('a queue that waits for the test does not start when the app closes during the test', async () => {
    holdTest();
    // nothing measured: the start-up test runs (and holds the queue)
    forget();
    const svc = service();
    await save(svc, ['work', 'slow'], true);
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: false, items: [{ key: 'ABC-9', title: 'waits', added: new Date().toISOString() }], history: [] }));
    const hitsBefore = jiraHits;
    void svc.startupChecks();
    svc.resumeWatch();
    await sleep(150);
    await svc.dispose();
    openTest();
    await sleep(300);
    const q = JSON.parse(readFileSync(join(home, 'jira-queue.json'), 'utf8')) as Queue;
    assert.deepEqual([q.paused, q.items.map((i) => i.key), q.history.length], [false, ['ABC-9'], 0]);
    // only the start-up's own connection test asked Jira (one round of requests), not the work
    assert.ok(jiraHits - hitsBefore <= 6, `${jiraHits - hitsBefore} requests`);
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
  });

  it('an agent that works is not cut off by a test: what is written is the next turn, and that turn waits for the test', async () => {
    slowMs = 0;
    workMs = 0;
    const svc = service();
    await save(svc, ['work', 'slow']);
    await svc.call('test.models', { kind: 'quick' });
    const proj = tmpProject(CLAMP_PROJECT, { git: true, prefix: 'k-desktop-gate-run-' });
    await svc.call('projects.add', { path: proj });
    const warm = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    await until(async () => !((await svc.call('sessions.get', { id: warm.id })) as SessionView).running, 120_000, 'the first answer');

    // long enough that the turn surely still runs when the next message comes
    workMs = 1500;
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp used?' })) as { id: string };
    await sleep(100);
    holdTest();
    const test = svc.call('test.models', { kind: 'quick' });
    assert.equal((await testing(svc)).running, true);
    // the session works: the message is taken – it is the next turn
    const sent = (await svc.call('sessions.send', { id, text: 'And where is it tested?' })) as { queued: boolean; next?: boolean };
    assert.deepEqual(sent, { queued: true, next: true });
    // the first turn ends during the test; the next one starts, and waits
    const waiting = await until(async () => {
      const s = (await svc.call('sessions.get', { id })) as SessionView;
      return s.turns.length === 2 && JSON.stringify(s.turns[1].log).includes('waiting for the test of the models to end') ? s : undefined;
    }, 20_000, 'the queued turn');
    assert.equal(waiting.running, true);
    assert.equal(waiting.turns[0].result?.status, 'answered');
    assert.equal(waiting.turns[1].answer, undefined, 'it has not asked a model yet');
    assert.equal((await testing(svc)).running, true, 'the test still runs');
    openTest();
    await test;
    const end = await until(async () => {
      const s = (await svc.call('sessions.get', { id })) as SessionView;
      return s.running ? undefined : s;
    }, 60_000, 'the second answer');
    assert.equal(end.turns[1].result?.status, 'answered');
    workMs = 0;
  });

  it('a queued turn that waits for the test can be stopped', async () => {
    slowMs = 0;
    workMs = 0;
    const svc = service();
    await save(svc, ['work', 'slow']);
    await svc.call('test.models', { kind: 'quick' });
    const proj = tmpProject(CLAMP_PROJECT, { git: true, prefix: 'k-desktop-gate-stop-' });
    await svc.call('projects.add', { path: proj });
    const warm = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    await until(async () => !((await svc.call('sessions.get', { id: warm.id })) as SessionView).running, 120_000, 'the first answer');
    workMs = 300;
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp used?' })) as { id: string };
    holdTest();
    const test = svc.call('test.models', { kind: 'quick' });
    // a message nothing read before the turn ended: the next turn, which waits for the test
    (svc as unknown as { running: Map<string, { next?: { text: string; mode: string } }> }).running.get(id)!.next = { text: 'And where is it tested?', mode: 'task' };
    await until(async () => JSON.stringify(((await svc.call('sessions.get', { id })) as SessionView).turns[1]?.log ?? '').includes('waiting for the test'), 20_000, 'the queued turn');
    await svc.call('sessions.stop', { id });
    const s = await until(async () => {
      const v = (await svc.call('sessions.get', { id })) as SessionView;
      return v.running ? undefined : v;
    }, 3000, 'the stopped turn');
    assert.equal(s.turns[1].result?.status, 'stopped');
    assert.equal((await testing(svc)).running, true, 'stopped while the test still ran');
    await svc.call('test.stop');
    await test;
    openTest();
    workMs = 0;
  });

  it('a message written while a turn waits for the test is not lost: it is the turn after it', async () => {
    slowMs = 0;
    workMs = 0;
    const svc = service();
    await save(svc, ['work', 'slow']);
    await svc.call('test.models', { kind: 'quick' });
    const proj = tmpProject(CLAMP_PROJECT, { git: true, prefix: 'k-desktop-gate-next-' });
    await svc.call('projects.add', { path: proj });
    const warm = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    await until(async () => !((await svc.call('sessions.get', { id: warm.id })) as SessionView).running, 120_000, 'the first answer');
    workMs = 300;
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp used?' })) as { id: string };
    holdTest();
    const test = svc.call('test.models', { kind: 'quick' });
    (svc as unknown as { running: Map<string, { next?: { text: string; mode: string } }> }).running.get(id)!.next = { text: 'And where is it tested?', mode: 'task' };
    await until(async () => JSON.stringify(((await svc.call('sessions.get', { id })) as SessionView).turns[1]?.log ?? '').includes('waiting for the test'), 20_000, 'the queued turn');
    // the turn has not started its agent yet: what is written now is the turn after it
    const sent = (await svc.call('sessions.send', { id, text: 'And who calls it?' })) as { queued: boolean; next?: boolean };
    assert.deepEqual(sent, { queued: true, next: true });
    openTest();
    await test;
    const end = await until(async () => {
      const v = (await svc.call('sessions.get', { id })) as SessionView;
      return !v.running && v.turns.length === 3 ? v : undefined;
    }, 60_000, 'the third turn');
    assert.equal(end.turns[2].text, 'And who calls it?');
    assert.equal(end.turns[2].result?.status, 'answered');
    workMs = 0;
  });

  it('the app closes: a running question stops, and the queue is not left paused', async () => {
    holdTest();
    workMs = 60_000;
    const svc = service();
    await save(svc, ['work', 'slow'], true);
    // a question with no project is being answered, and an issue of the queue is being worked on
    const { id: askId } = (await svc.call('ask.send', { text: 'What is a clamp function?' })) as { id: string };
    let openJira = () => {};
    jiraHeld = new Promise<void>((r) => (openJira = r));
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: false, items: [{ key: 'ABC-5', title: 'runs', added: new Date().toISOString() }], history: [] }));
    svc.resumeWatch();
    assert.equal(((await svc.call('jira.queue')) as Queue).running, 'ABC-5');
    // then a test starts
    const test = svc.call('test.models', { kind: 'quick' });
    const t0 = Date.now();
    // the app closes while the model has not answered the question and Jira has not answered the
    // work: the model is not waited for (the answer Jira still owes comes in while the app closes)
    const closed = svc.dispose();
    openJira();
    await closed;
    await test;
    openTest();
    assert.ok(Date.now() - t0 < 20_000, 'closing does not wait for the model');
    const q = JSON.parse(readFileSync(join(home, 'jira-queue.json'), 'utf8')) as Queue;
    assert.deepEqual([q.paused, q.items.map((i) => i.key), q.history.length], [false, ['ABC-5'], 0], 'the queue goes on with this issue when the app opens again');
    // the question says that it was stopped
    const again = service();
    const thread = (await again.call('ask.get', { id: askId })) as { running?: boolean; turns: Array<{ a?: string; error?: string }> };
    assert.deepEqual([thread.running, thread.turns[0].a, thread.turns[0].error], [false, undefined, 'stopped']);
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
    jiraHeld = undefined;
    workMs = 0;
    slowMs = 0;
  });

  it('every model paused when a session starts: its log names the first back and when, not an empty name; the work waits for it', async () => {
    slowMs = 0;
    workMs = 0;
    flakyDown = true;
    const svc = service({ quickAnswerMs: 150 });
    await save(svc, ['flaky']);
    const settingsFile = join(home, 'settings.json');
    const settings = existsSync(settingsFile) ? (JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, Record<string, unknown>>) : {};
    writeFileSync(settingsFile, JSON.stringify({ ...settings, llm: { ...(settings.llm ?? {}), timeoutCooldownMs: 3000 } }));
    try {
      await svc.call('test.models', { kind: 'quick' });
      assert.deepEqual(await marks(svc), [['flaky', false]]);
      flakyDown = false;
      const project = tmpProject(CLAMP_PROJECT);
      const { id } = (await svc.call('sessions.start', { project, text: 'Where is clamp defined?' })) as { id: string };
      const s = await until(async () => {
        const v = (await svc.call('sessions.get', { id })) as SessionView;
        return v.running || !v.turns.length ? undefined : v;
      }, 60_000, 'the end of the turn');
      const steps = s.turns[0].log.stages.flatMap((st) => [...(st.steps ?? []), ...(st.lines ?? [])]).map((x) => x.what);
      const line = steps.find((w) => /^no model can take it now/.test(w));
      assert.match(line ?? steps.join(' | '), /^no model can take it now – works on flaky once its pause ends \(\d+ s\)$/);
      assert.ok(!steps.some((w) => /undefined/.test(w)), steps.join(' | '));
      assert.equal(s.turns[0].result?.status, 'answered', 'the gateway waited for the pause to end');
      assert.equal(s.turns[0].result?.error, undefined);
    } finally {
      writeFileSync(settingsFile, JSON.stringify(settings));
    }
  });

  it('a model with a red mark that is back: after the pause the work uses it again and its mark turns green – no test needed', async () => {
    slowMs = 0;
    workMs = 0;
    flakyDown = true;
    const svc = service({ quickAnswerMs: 150 });
    await save(svc, ['flaky', 'work']);
    // a short pause after a timeout (settings.json), so the test does not wait the two minutes of the default
    const settingsFile = join(home, 'settings.json');
    const settings = existsSync(settingsFile) ? (JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, Record<string, unknown>>) : {};
    writeFileSync(settingsFile, JSON.stringify({ ...settings, llm: { ...(settings.llm ?? {}), timeoutCooldownMs: 4000 } }));
    await svc.call('test.models', { kind: 'quick' });
    assert.deepEqual(await marks(svc), [['flaky', false], ['work', true]]);
    flakyDown = false;
    const answer = async () => {
      const { id } = (await svc.call('ask.send', { text: 'What is a clamp function?', model: 'flaky' })) as { id: string };
      const v = await until(async () => {
        const x = (await svc.call('ask.get', { id })) as { running?: boolean; turns: Array<{ model?: string; error?: string }> };
        return x.running ? undefined : x;
      }, 30_000, 'the answer');
      return [v.turns[0].model, v.turns[0].error];
    };
    // within the pause: the other model answers, the mark stays
    assert.deepEqual(await answer(), ['work', undefined]);
    assert.deepEqual(await marks(svc), [['flaky', false], ['work', true]]);
    await sleep(4100);
    // the pause is over: the model is tried, it answers, its mark is green
    assert.deepEqual(await answer(), ['flaky', undefined]);
    assert.deepEqual(await marks(svc), [['flaky', true], ['work', true]]);
    writeFileSync(settingsFile, JSON.stringify(settings));
  });
});
