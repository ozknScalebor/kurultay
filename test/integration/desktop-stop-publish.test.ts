import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, reviewerTurn, say, until, type DesktopAgentKit } from '../desktop-agent.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';
import { slowGit } from '../slow-git.js';

/**
 * The comments of a review on their way to the git server: Stop and the app's end break the sending off, what is on
 * the merge request already is known, and nothing is written twice. And the screens of a work that runs do not wait for
 * a server, or for git, that does not answer: the Stop is on them.
 */
const posix = process.platform !== 'win32';
const MATH = 'export const add = (a, b) => a + b;\n';
const CHANGED = `${MATH}export var twice = (a) => a * 2;\nexport var half = (a) => a / 2;\n`;

type Detail = { running: boolean; publishing?: boolean; stopping?: boolean; reading?: boolean; error?: string; discussions: Array<{ notes: Array<{ body: string }> }>; review?: ReviewState; fix?: { waiting: string[]; phase?: string; stopping?: boolean } };
type Queue = { paused: boolean; running?: string; items: Array<{ review?: string }>; history: Array<{ status: string; error?: string }> };

describe('The comments of a review are sent, and stopped', () => {
  let kit: DesktopAgentKit;
  let host: FakeHost;
  let svc: DesktopService;
  /** requests that do not come back: `lost` – the server did what they ask, and its answer does not come */
  let held: { which: (method: string, url: string) => boolean; lost: boolean; seen: number; gate: Promise<void>; free: () => void } | undefined;
  const hold = (which: (method: string, url: string) => boolean, lost = false) => {
    let free = () => {};
    const gate = new Promise<void>((r) => (free = r));
    return (held = { which, lost, seen: 0, gate, free });
  };
  const viaHold: typeof fetch = async (input, init) => {
    const h = held;
    const ours = !!h?.which(init?.method ?? 'GET', String(input));
    const answer = ours && h!.lost ? await fetch(input, { ...init, signal: undefined }) : undefined;
    if (ours) {
      h!.seen++;
      await new Promise<void>((ok, fail) => {
        void h!.gate.then(ok);
        const s = init?.signal;
        if (s?.aborted) fail(s.reason as Error);
        s?.addEventListener('abort', () => fail(s.reason as Error), { once: true });
      });
    }
    return answer ?? fetch(input, init);
  };
  const nth = (n: number) => { let i = 0; return (m: string, u: string) => m === 'POST' && /\/(discussions|notes)$/.test(u) && ++i >= n; };
  const finding = (line: number, comment: string): MockReply => ({ content: '', toolCall: { name: 'review_comment', args: { path: 'src/math.js', line, severity: 'major', comment } } });
  const finish: MockReply = { content: '', toolCall: { name: 'finish', args: { summary: 'Looked at.' } } };
  const id = (n: number) => host.id(n);
  const get = (n: number, app = svc) => app.call('reviews.get', { id: id(n) }) as Promise<Detail>;
  const queue = (app = svc) => app.call('jira.queue', {}) as Promise<Queue>;
  /** a draft with two findings on merge request `n` */
  const draft = async (n: number) => {
    let asked = 0;
    kit.script = ({ req }) => reviewerTurn(req, /You review a merge request/, (step) => { asked++; return [finding(2, `twice ${n}`), finding(3, `half ${n}`), finish][step]; });
    await svc.call('reviews.start', { id: id(n) });
    const d = await until(async () => { const x = await get(n); return x.running ? undefined : x; }, 30_000, 'the draft');
    assert.deepEqual([d.review!.status, d.review!.findings.length], ['draft', 2], d.review!.error);
    return () => asked;
  };
  /** how often each thing stands on the merge requests */
  const count = (n: number) => { const all = host.posts().map((p) => p.body); return [`twice ${n}`, `half ${n}`].map((x) => all.filter((b) => b.includes(x)).length); };
  const service = () => kit.service({ reviewListTtlMs: 0, fetch: viaHold });

  before(async () => {
    kit = await desktopAgentKit('k-desktop-stop-publish');
    host = await fakeHost('gitlab', { files: { 'src/math.js': MATH, 'README.md': '# app\n' } });
    for (const n of [1, 2, 3, 4, 5, 6]) {
      host.commit(`feat/twice-${n}`, { 'src/math.js': CHANGED }, 'Add twice');
      host.open({ iid: n, title: `Add twice ${n}`, description: 'Doubles a number.', author: 'ali', branch: `feat/twice-${n}` });
    }
    svc = service();
    await svc.call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...host.access() } });
  });
  afterEach(() => {
    held?.free();
    held = undefined;
  });
  after(async () => {
    await kit?.close();
    await host?.close();
  });

  it('Publish by hand: it is shown that the comments are sent, Stop ends it, and one that got there without a word is not sent again', { timeout: 60_000 }, async () => {
    await draft(1);
    const h = hold(nth(2), true);
    const sending = svc.call('reviews.publish', { id: id(1) }) as Promise<ReviewState>;
    await until(() => h.seen > 0, 10_000, 'the second comment');
    let d = await get(1);
    assert.deepEqual([d.publishing, d.stopping, d.review!.findings.map((f) => f.state)], [true, undefined, ['published', 'draft']], 'shown, comment by comment');
    // nothing else changes the review meanwhile
    for (const [m, p] of [['reviews.publish', {}], ['reviews.discard', {}], ['reviews.summary', { summary: 'x' }], ['reviews.start', {}], ['reviews.edit', { finding: 'f1', remove: true }]] as const) await assert.rejects(svc.call(m, { id: id(1), ...p }), /the comments of this review are being sent – wait for it or stop it/, m);
    const t0 = Date.now();
    assert.deepEqual(await svc.call('reviews.stop', { id: id(1) }), { ok: true });
    d = await get(1);
    assert.ok(!d.publishing || d.stopping, 'shown at once');
    const st = await sending;
    assert.ok(Date.now() - t0 < 7000, `${Date.now() - t0} ms`);
    assert.equal(st.status, 'draft');
    assert.equal(st.error, 'stopped by you – 1 of 2 comments sent, one may have got there; Publish looks first, and sends the rest');
    assert.equal((await get(1)).publishing, undefined);
    held = undefined;
    const pub = (await svc.call('reviews.publish', { id: id(1) })) as ReviewState;
    assert.deepEqual([pub.status, pub.error, pub.findings.map((f) => f.state), pub.summaryPublished], ['published', undefined, ['published', 'published'], true]);
    assert.deepEqual(count(1), [1, 1]);
    assert.equal(host.posts().filter((p) => p.body.includes('Looked at.')).length, 1);
    assert.deepEqual(await svc.call('reviews.stop', { id: id(1) }), { ok: false }, 'nothing is being sent');
  });

  it('a comment that did not get there is sent, and while the merge request cannot be read nothing is', { timeout: 60_000 }, async () => {
    await draft(2);
    const h = hold(nth(1));
    const sending = svc.call('reviews.publish', { id: id(2) }) as Promise<ReviewState>;
    await until(() => h.seen > 0, 10_000, 'the first comment');
    await svc.call('reviews.stop', { id: id(2) });
    assert.equal((await sending).error, 'stopped by you – nothing was sent, one may have got there; Publish looks first, and sends the rest');
    held = undefined;
    host.fail({ discussions: 500 });
    await assert.rejects(svc.call('reviews.publish', { id: id(2) }), /it is not known whether the last comment got to the merge request – nothing is sent before that can be read \(.*HTTP 500/);
    host.fail(undefined);
    assert.deepEqual(count(2), [0, 0]);
    assert.equal(((await svc.call('reviews.publish', { id: id(2) })) as ReviewState).status, 'published');
    assert.deepEqual(count(2), [1, 1]);
  });

  it('the app closes while the comments are sent: opened again, it knows what is on the merge request', { timeout: 60_000 }, async () => {
    await draft(3);
    const notes = () => host.posts().filter((p) => p.body.includes('Looked at.')).length;
    const had = notes();
    const h = hold(nth(3), true);
    const sending = (svc.call('reviews.publish', { id: id(3) }) as Promise<ReviewState>).catch((e: Error) => e);
    await until(() => h.seen > 0, 10_000, 'the closing note');
    const t0 = Date.now();
    await svc.dispose();
    assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
    await sending;
    held = undefined;
    svc = service();
    const d = await get(3);
    assert.deepEqual([d.review!.status, d.review!.error, d.review!.findings.map((f) => f.state)], ['draft', 'Kurultay was closed – 2 of 2 comments sent, the summary may have got there; Publish looks first, and sends the rest', ['published', 'published']]);
    assert.equal(((await svc.call('reviews.publish', { id: id(3) })) as ReviewState).status, 'published');
    assert.deepEqual([count(3), notes() - had], [[1, 1], 1], 'one closing note');
  });

  it('the app closes while a review of the queue is sent: opened again, it is not reviewed anew, and Publish sends the rest', { timeout: 60_000 }, async () => {
    const asked = await draft(4);
    const h = hold(nth(2));
    await svc.call('reviews.queue', { id: id(4), label: 'team/app!4', title: 'Add twice 4' });
    await until(() => h.seen > 0, 30_000, 'the second comment');
    const before = asked();
    await svc.dispose();
    held = undefined;
    svc = service();
    svc.resumeWatch();
    const q = await queue();
    assert.deepEqual([q.paused, q.items, q.history[0]?.status], [false, [], 'reviewed – not all comments sent']);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(asked(), before, 'the models are not asked again');
    const d = await get(4);
    assert.match(d.review!.error ?? '', /^Kurultay was closed – 1 of 2 comments sent/);
    assert.equal(((await svc.call('reviews.publish', { id: id(4) })) as ReviewState).status, 'published');
    assert.deepEqual(count(4), [1, 1]);
  });

  it('Kurultay ends without a word while a review of the queue is sent (a crash): opened again, it is not reviewed anew, and Publish sends the rest', { timeout: 60_000 }, async () => {
    const asked = await draft(6);
    const h = hold(nth(2), true);
    await svc.call('reviews.queue', { id: id(6), label: 'team/app!6', title: 'Add twice 6' });
    await until(() => h.seen > 0, 30_000, 'the second comment');
    const before = asked();
    // what a crash leaves on disk: the files as they are now
    const files = [join(kit.home, 'jira-queue.json'), join(kit.home, 'reviews', 'state', `${id(6).replace(/[^A-Za-z0-9._-]/g, '_')}.json`)];
    const left = files.map((f) => readFileSync(f, 'utf8'));
    await svc.dispose();
    held = undefined;
    files.forEach((f, i) => writeFileSync(f, left[i]!));
    svc = service();
    svc.resumeWatch();
    const q = await until(async () => { const x = await queue(); return x.items.length ? undefined : x; }, 10_000, 'the queue');
    assert.deepEqual([q.paused, q.history[0]?.status], [false, 'reviewed – not all comments sent']);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(asked(), before, 'the models are not asked again');
    assert.equal(((await svc.call('reviews.publish', { id: id(6) })) as ReviewState).status, 'published');
    assert.deepEqual(count(6), [1, 1]);
  });

  it('the git server does not answer any more while a review runs, and while Fix with AI begins: what is known is shown at once, with the Stop', { timeout: 60_000 }, async () => {
    host.say(5, 'ayse', 'var → const', { path: 'src/math.js', line: 2 });
    let free = () => {};
    const slowModel = new Promise<void>((r) => (free = r));
    kit.script = ({ req }) => reviewerTurn(req, /You review a merge request/, (step) => [finding(2, 'twice 5'), { ...finish, after: slowModel }][step]) ?? say('Comment 1: do');
    await get(5);
    await svc.call('reviews.start', { id: id(5) });
    await until(async () => (await get(5)).review?.findings.length === 1, 30_000, 'the finding');
    const h = hold((m) => m === 'GET');
    // (a look that asks the server anew, as the screen does after a press)
    const quick = async (p: Promise<unknown>) => { const t0 = Date.now(); const d = (await p) as Detail; assert.ok(Date.now() - t0 < 700, `${Date.now() - t0} ms`); return d; };
    let d = await quick(svc.call('reviews.get', { id: id(5), refresh: true }));
    assert.deepEqual([d.running, d.discussions.length], [true, 1]);
    await until(() => h.seen > 0, 5000, 'the server asked');
    await svc.call('reviews.stop', { id: id(5) });
    d = await quick(svc.call('reviews.get', { id: id(5), refresh: true }));
    assert.ok(!d.running || d.stopping);
    free();
    await until(async () => !(await get(5)).running, 10_000, 'the end of the review');
    // Fix with AI reads the comments anew, and waits for the server
    const fixing = svc.call('reviews.fix', { id: id(5) });
    d = await quick(svc.call('reviews.get', { id: id(5), refresh: true }));
    assert.deepEqual([d.fix?.phase, d.fix?.waiting.length], ['Reading the comments', 1]);
    assert.deepEqual(await svc.call('reviews.fixCancel', { id: id(5) }), { ok: true });
    assert.deepEqual(await fixing, { stopped: true });
    // nothing runs: the screen waits a second for what is new, then shows what it knows – and draws anew when it comes
    const changes: string[] = [];
    svc.on('change', (c: { topic: string; id: string }) => void (c.topic === 'reviews' && c.id === id(5) && changes.push(c.topic)));
    host.say(5, 'ayse', 'and half', { path: 'src/math.js', line: 3 });
    const t0 = Date.now();
    d = (await svc.call('reviews.get', { id: id(5), refresh: true })) as Detail;
    assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
    assert.equal(d.discussions.length, 1);
    changes.length = 0;
    h.free();
    held = undefined;
    await until(() => changes.length > 0, 10_000, 'the news');
    assert.equal((await get(5)).discussions.length, 2);
  });

  it('git does not come back: the local review that runs is shown, with its Stop, and the reading of an old file does not hold either review', { skip: !posix, timeout: 60_000 }, async () => {
    const slow = slowGit();
    try {
      const root = kit.project({ 'src/math.js': MATH });
      writeFileSync(join(root, 'src/math.js'), CHANGED);
      await svc.call('projects.add', { path: root });
      type Local = { project: { git: boolean; running: boolean; stopping?: boolean; changed: number }; review?: { status: string } };
      const look = async () => { const t0 = Date.now(); const d = (await svc.call('local.get', { root })) as Local; assert.ok(Date.now() - t0 < 2500, `${Date.now() - t0} ms`); return d; };
      const deaf = new Promise<void>(() => undefined);
      kit.script = ({ req }) => reviewerTurn(req, /You review a (change in a project|merge request)/, () => ({ ...finish, after: deaf }));
      assert.equal((await look()).project.changed, 1);
      // (its look at the whole folder hangs)
      slow.hold('status');
      await svc.call('local.start', { root });
      let d = await look();
      assert.deepEqual([d.project.git, d.project.running, d.project.changed], [true, true, 1], 'what is known, and that it runs');
      await svc.call('local.stop', { root });
      d = await look();
      assert.ok(!d.project.running || d.project.stopping);
      await until(async () => !(await look()).project.running, 20_000, 'the end');
      slow.free();
      // the file as it was before the change is read from git
      slow.hold('show');
      await svc.call('local.start', { root });
      await until(() => slow.waits(), 20_000, 'git show');
      let t0 = Date.now();
      await svc.call('local.stop', { root });
      await until(async () => !(await look()).project.running, 10_000, 'the end of the local review');
      assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
      slow.free();
      slow.hold('show');
      await svc.call('reviews.start', { id: id(5) });
      await until(() => slow.waits(), 20_000, 'git show');
      t0 = Date.now();
      await svc.call('reviews.stop', { id: id(5) });
      await until(async () => !(await get(5)).running, 10_000, 'the end of the review');
      assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
    } finally {
      slow.close();
    }
  });
});
