/**
 * A model that does not answer, in the works somebody watches – a session, a review of a project's change, a review of
 * a merge request – with Auto and with a model chosen by name: after a while without an answer, or at once when it
 * fails, the person is asked. One question, in its place: another model, which the work keeps from then on, or the
 * same one is tried again when the time is up. Kurultay never takes such a work off its model by itself.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { settingsPath } from '../../src/config.js';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, reviewerTurn, say, until, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { file } from '../attachment-files.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';

type Stuck = { run: string; text: string; model: string; others: Array<{ key: string; name: string }>; leftMs: number; tryingMs?: number };
type Asked = Session & { stuck?: Stuck };
const HANG: MockReply = { hangMs: 60_000 } as MockReply;
/** the answer begins (its headers, an empty piece), and then nothing comes */
const STALL: MockReply = { stallAfter: [''], stallMs: 60_000 } as MockReply;
const FAIL: MockReply = { status: 500, error: 'the server is down' } as MockReply;

describe('desktop service: a model that does not answer', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  let proj: string;
  /** what each model does with the work's requests */
  let does: Record<string, (n: number) => MockReply | undefined> = {};
  /** the work's requests, by model */
  let asked: string[] = [];
  const notified: string[] = [];
  const count = (m: string) => asked.filter((x) => x === m).length;
  const get = async (id: string) => (await kit.session(svc, id)) as Asked;
  const question = (id: string, trying = false) => until(async () => {
    const q = (await get(id)).stuck;
    return q && (q.tryingMs !== undefined) === trying ? q : undefined;
  }, 20_000, trying ? 'the model tried again' : 'the question');
  const start = async (model?: string, project = proj) => ((await svc.call('sessions.start', { project, text: 'Say hello', ...(model ? { model } : {}) })) as { id: string }).id;
  const log = (s: Asked, turn = 0) => s.turns[turn].log.stages.flatMap((x) => x.lines).map((l) => l.what);

  before(async () => {
    kit = await desktopAgentKit('k-model-stuck', ['m1', 'm2']);
    kit.script = ({ req }) => {
      const m = req.model;
      const answer = () => {
        asked.push(m);
        return does[m]?.(count(m));
      };
      const review = reviewerTurn(req, /You review a (change in a project|merge request)/, () => answer() ?? say('Looks fine.'));
      return review ?? answer() ?? say(`hello from ${m}`);
    };
    svc = kit.service({ modelSlowMs: 700, modelRetryMs: 1200, reviewListTtlMs: 0 });
    svc.on('notify', (n: { title: string; body: string }) => /model does not answer/.test(n.title) && notified.push(n.body));
    proj = kit.project({ 'a.js': 'export const a = 1;\n' });
    await svc.call('projects.add', { path: proj });
  });
  after(() => kit.close());
  beforeEach(() => {
    does = {};
    asked = [];
    notified.length = 0;
  });

  it('a changed "Wait for an answer" counts at once, for the works that run too', async () => {
    const wait = () => (svc as unknown as { agentRouter(): { config: { llm: { answerWaitMs: number } } } }).agentRouter().config.llm.answerWaitMs;
    assert.equal(wait(), 600_000);
    const set = (llm: object) => writeFileSync(settingsPath(), JSON.stringify({ ...JSON.parse(before), llm }));
    const before = existsSync(settingsPath()) ? readFileSync(settingsPath(), 'utf8') : '{}';
    try {
      set({ answerWaitMs: 900_000 });
      assert.equal(wait(), 900_000);
    } finally {
      writeFileSync(settingsPath(), before);
    }
    assert.equal(wait(), 600_000);
  });

  for (const chosen of [undefined, 'm1']) {
    const how = chosen ? 'chosen by name' : 'Auto';
    it(`a session, ${how}: silent – the person is asked after a while; the model they pick does the rest and stays the session's`, async () => {
      does = { m1: () => HANG };
      const id = await start(chosen);
      const q = await question(id);
      assert.match(q.text, /^m1 has not answered for /);
      assert.deepEqual([q.run, q.model, q.others.map((o) => o.name)], [id, 'm1', ['m2']]);
      assert.ok(q.leftMs > 0 && q.leftMs <= 1200);
      assert.equal((await get(id)).status, 'waiting');
      assert.equal(count('m2'), 0, 'it did not move by itself');
      await svc.call('models.answer', { run: id, model: q.others[0].key });
      const s = (await kit.ended(svc, id)) as Asked;
      assert.equal(s.turns[0].answer, 'hello from m2');
      assert.deepEqual([s.model, s.turns[0].model, s.stuck, s.status], ['m2', 'm2', undefined, 'done']);
      assert.ok(log(s).some((l) => /^you chose m2/.test(l)), log(s).join(' | '));
      // the next message: with it at once
      does = {};
      asked = [];
      await svc.call('sessions.send', { id, text: 'Again' });
      const next = (await kit.ended(svc, id)) as Asked;
      assert.equal(next.turns[1].answer, 'hello from m2');
      assert.equal(count('m1'), 0);
    });

    it(`a session, ${how}: an error – asked at once, with what the server said`, async () => {
      does = { m1: () => FAIL };
      const t0 = Date.now();
      const id = await start(chosen);
      const q = await question(id);
      assert.match(q.text, /^m1 does not answer: .*(500|server is down)/);
      assert.ok(Date.now() - t0 < 20_000);
      assert.equal(count('m2'), 0);
      await svc.call('models.answer', { run: id, model: q.others[0].key });
      assert.equal(((await kit.ended(svc, id)) as Asked).turns[0].answer, 'hello from m2');
    });
  }

  it('one that sees takes the request and is silent, the person picks one that sees none: said under the message', async () => {
    const cfg = join(kit.home, 'config.json');
    const was = readFileSync(cfg, 'utf8');
    try {
      writeFileSync(cfg, JSON.stringify({ ...JSON.parse(was) as object, models: { 'm1@e': { images: true }, 'm2@e': { images: false } } }));
      const { mark } = (await svc.call('files.add', { name: 'picture.png', path: file('picture.png') })) as { mark: string };
      does = { m1: () => STALL };
      const { id } = (await svc.call('sessions.start', { project: proj, text: `Say hello ${mark}`, model: 'm1' })) as { id: string };
      const q = await question(id);
      await svc.call('models.answer', { run: id, model: q.others[0].key });
      const s = (await kit.ended(svc, id)) as Asked;
      assert.deepEqual([asked, s.turns[0].answer, s.turns[0].unseen], [['m1', 'm2'], 'hello from m2', { model: 'm2', n: 1, of: 1, blind: true }]);
    } finally {
      writeFileSync(cfg, was);
    }
  });

  it('something is saved in Settings while it is silent: the one that does not answer is not offered as another one', async () => {
    does = { m1: () => HANG };
    const id = await start('m1');
    await until(() => count('m1') > 0, 20_000, 'the request');
    try {
      await svc.call('settings.save', { access: { models: ['m1', 'm2'], aliases: { m1: 'bir' } } });
      const q = await question(id);
      assert.deepEqual(q.others.map((o) => o.key), ['m2@e']);
      await svc.call('models.answer', { run: id, model: q.others[0].key });
      assert.equal(((await kit.ended(svc, id)) as Asked).turns[0].answer, 'hello from m2');
    } finally {
      await svc.call('settings.save', { access: { models: ['m1', 'm2'], aliases: {} } });
    }
  });

  it('nobody answers: the same model is tried again and again; the question keeps its place, said and notified once, and goes when the model answers', async () => {
    does = { m1: (n) => (n < 3 ? HANG : undefined) };
    const id = await start('m1');
    await question(id);
    const again = await question(id, true);
    assert.equal((await get(id)).status, 'running');
    assert.equal(again.others.length, 1, 'another model can still be picked');
    await question(id);
    const s = (await kit.ended(svc, id)) as Asked;
    assert.equal(s.turns[0].answer, 'hello from m1');
    assert.deepEqual([count('m1'), count('m2'), s.model], [3, 0, 'm1']);
    assert.equal(s.stuck, undefined);
    assert.equal(notified.length, 1);
    assert.equal(log(s).filter((l) => /has not answered/.test(l)).length, 1, 'one line, not one for each time');
    await assert.rejects(() => svc.call('models.answer', { run: id }), /not asked about any more/);
  });

  it('Try again pressed: at once; another model picked while it is tried: at once too', async () => {
    does = { m1: () => HANG };
    const id = await start('m1');
    await question(id);
    const before = count('m1');
    await svc.call('models.answer', { run: id });
    await question(id, true);
    await until(() => count('m1') > before, 1000, 'the next try');
    await assert.rejects(() => svc.call('models.answer', { run: id, model: 'nope@e' }), /no such model/);
    await svc.call('models.answer', { run: id, model: 'm2@e' });
    const s = (await kit.ended(svc, id, 5000)) as Asked;
    assert.deepEqual([s.turns[0].answer, s.model], ['hello from m2', 'm2']);
  });

  it('it answers while the question stands: the question goes, its answer is used', async () => {
    does = { m1: () => ({ content: 'late', delayMs: 1300 }) };
    const id = await start('m1');
    await question(id);
    const s = (await kit.ended(svc, id)) as Asked;
    assert.deepEqual([s.turns[0].answer, s.stuck, count('m1')], ['late', undefined, 1]);
  });

  it('Stop while the question stands: the turn ends, nothing is asked again; the next message is asked anew', async () => {
    does = { m1: () => HANG };
    const id = await start('m1');
    await question(id);
    await svc.call('sessions.stop', { id });
    const s = (await kit.ended(svc, id)) as Asked;
    assert.deepEqual([s.status, s.stuck], ['stopped', undefined]);
    const n = count('m1');
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(count('m1'), n);
    does = {};
    await svc.call('sessions.send', { id, text: 'Go on' });
    assert.equal(((await kit.ended(svc, id)) as Asked).turns[1].answer, 'hello from m1');
  });

  it('two sessions on one silent model: each is asked for itself, and one that moves leaves the other where it is', async () => {
    does = { m1: () => HANG };
    const other = kit.project({ 'b.js': 'export const b = 1;\n' });
    await svc.call('projects.add', { path: other });
    const [a, b] = [await start('m1'), await start('m1', other)];
    const [qa] = await Promise.all([question(a), question(b)]);
    await svc.call('models.answer', { run: a, model: qa.others[0].key });
    assert.equal(((await kit.ended(svc, a)) as Asked).turns[0].answer, 'hello from m2');
    does = {};
    assert.equal(((await kit.ended(svc, b)) as Asked).turns[0].answer, 'hello from m1');
    assert.equal((await get(b)).model, 'm1');
  });

  type Review = { status: string; useModel?: string; movedTo?: string; model?: string; summary?: string };
  for (const chosen of [undefined, 'm1']) {
    it(`a local review, ${chosen ? 'chosen by name' : 'Auto'}: asked on its screen; it goes on with the model picked, and the next one starts with it`, async () => {
      writeFileSync(join(proj, 'a.js'), `export const a = ${chosen ? 2 : 3};\n`);
      does = { m1: () => HANG };
      const look = () => svc.call('local.get', { root: proj }) as Promise<{ review: Review | null; stuck?: Stuck }>;
      await svc.call('local.start', { root: proj, scope: 'uncommitted', ...(chosen ? { model: chosen } : {}) });
      const q = await until(async () => (await look()).stuck, 20_000, 'the question');
      assert.match(q.text, /^m1 has not answered/);
      assert.equal(count('m2'), 0);
      await svc.call('models.answer', { run: q.run, model: q.others[0].key });
      const r = await until(async () => {
        const x = await look();
        return x.review && x.review.status !== 'running' ? x : undefined;
      }, 60_000, 'the end of the review');
      assert.deepEqual([r.review!.status, r.review!.movedTo, r.stuck], ['done', 'm2', undefined]);
      assert.ok(count('m2') > 0);
    });
  }

  it('a merge request\'s review: asked on its screen – an error at once; it goes on with the model picked', async () => {
    const gl: FakeHost = await fakeHost('gitlab', { files: { 'a.js': 'export const a = 1;\n' }, me: 'ozkan' });
    try {
      gl.commit('fix/a', { 'a.js': 'export const a = 2;\n' }, 'Two');
      gl.open({ iid: 1, title: 'Two', author: 'ali', branch: 'fix/a' });
      await svc.call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1', 'm2'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...gl.access(gl.token) } });
      const id = gl.id(1);
      const look = () => svc.call('reviews.get', { id }) as Promise<{ running: boolean; review?: Review; stuck?: Stuck }>;
      await svc.call('reviews.list', { refresh: true });
      does = { m1: () => FAIL };
      await svc.call('reviews.start', { id });
      const q = await until(async () => (await look()).stuck, 30_000, 'the question');
      assert.match(q.text, /^m1 does not answer: /);
      assert.equal(count('m2'), 0);
      await svc.call('models.answer', { run: q.run, model: q.others[0].key });
      const r = await until(async () => {
        const x = await look();
        return x.running ? undefined : x;
      }, 60_000, 'the end of the review');
      assert.deepEqual([r.review?.status, r.review?.movedTo, r.stuck], ['draft', 'm2', undefined]);
    } finally {
      await gl.close();
    }
  });
});

