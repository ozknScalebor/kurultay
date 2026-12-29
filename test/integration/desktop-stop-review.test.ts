import assert from 'node:assert/strict';
import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, reviewerTurn, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';
import { slowGit } from '../slow-git.js';
import { TREE_WAIT } from '../helpers.js';

/**
 * Stop of what works outside a session: a review and its publishing, a local review, the start of Fix with AI, a
 * question with no project, a model test that waits, and all of it when the app closes. Whatever holds the work up, it
 * ends, and what was there before it is still there.
 */
const STOP_MS = 700;
const posix = process.platform !== 'win32';
const lives = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MATH = 'export const add = (a, b) => a + b;\n';

type Detail = { running: boolean; stopping?: boolean; review?: ReviewState; fix?: { waiting: string[]; phase?: string; stopping?: boolean; work?: { session: string } } };
type Local = { project: { running: boolean; stopping?: boolean }; review?: { status: string; error?: string; findings: unknown[] } };
type Thread = { id: string; running: boolean; turns: Array<{ q: string; a?: string; error?: string }> };

describe('Stop outside a session', () => {
  let kit: DesktopAgentKit;
  let host: FakeHost;
  let svc: DesktopService;
  let slow: ReturnType<typeof slowGit> | undefined;
  /** requests to the git server that wait before they are sent (the server does not answer) */
  let held: { which: (method: string, url: string) => boolean; seen: number; gate: Promise<void>; free: () => void } | undefined;
  const hold = (which: (method: string, url: string) => boolean) => {
    let free = () => {};
    const gate = new Promise<void>((r) => (free = r));
    return (held = { which, seen: 0, gate, free });
  };
  const viaHold: typeof fetch = async (input, init) => {
    const h = held;
    if (h?.which(init?.method ?? 'GET', String(input))) {
      h.seen++;
      await new Promise<void>((ok, fail) => {
        void h.gate.then(ok);
        init?.signal?.addEventListener('abort', () => fail(init.signal!.reason as Error), { once: true });
      });
    }
    return fetch(input, init);
  };
  const reviewer = (script: (step: number) => MockReply | undefined, marker = /You review a merge request/) => {
    kit.script = ({ req }) => reviewerTurn(req, marker, script);
  };
  const finding = (line: number, comment: string): MockReply => ({ content: '', toolCall: { name: 'review_comment', args: { path: 'src/math.js', line, severity: 'major', comment } } });
  const finish: MockReply = { content: '', toolCall: { name: 'finish', args: { summary: 'Looked at.' } } };
  const deaf: MockReply = { content: '', toolCall: { name: 'deaf', args: {} } };
  const id = (n: number) => host.id(n);
  const get = (n: number) => svc.call('reviews.get', { id: id(n) }) as Promise<Detail>;
  const reviewed = (n: number, ms = 30_000) => until(async () => { const d = await get(n); return d.running ? undefined : d; }, ms, 'the end of the review');

  const service = () => kit.service({ agentStopMs: STOP_MS, reviewListTtlMs: 0, fetch: viaHold });

  before(async () => {
    kit = await desktopAgentKit('k-desktop-stop-review');
    host = await fakeHost('gitlab', { files: { 'src/math.js': MATH, 'README.md': '# app\n' } });
    for (const n of [1, 2, 3]) {
      host.commit(`feat/twice-${n}`, { 'src/math.js': `${MATH}export var twice = (a) => a * 2;\nexport var half = (a) => a / 2;\n` }, 'Add twice');
      host.open({ iid: n, title: `Add twice ${n}`, description: 'Doubles a number.', author: 'ali', branch: `feat/twice-${n}` });
    }
    host.say(3, 'ayse', 'var → const', { path: 'src/math.js', line: 2 });
    if (posix) slow = slowGit();
    svc = service();
    await svc.call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...host.access() } });
  });
  afterEach(() => {
    slow?.free();
    held?.free();
    held = undefined;
  });
  after(async () => {
    slow?.close();
    await kit?.close();
    await host?.close();
  });

  it('a review, git does not come back with the branch: "stopping" at once, ended at once; Review again reviews it', { skip: !posix, timeout: 60_000 }, async () => {
    reviewer((step) => [finding(2, 'const'), finish][step]);
    slow!.hold('fetch');
    await svc.call('reviews.start', { id: id(1) });
    await until(() => slow!.waits(), 20_000, 'git');
    const t0 = Date.now();
    await svc.call('reviews.stop', { id: id(1) });
    const d = await get(1);
    assert.ok(!d.running || d.stopping, 'shown at once');
    const s = await reviewed(1);
    assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
    assert.equal(s.review?.findings.length ?? 0, 0);
    slow!.free();
    await svc.call('reviews.start', { id: id(1) });
    const r = (await reviewed(1)).review!;
    assert.deepEqual([r.status, r.findings.map((f) => f.line)], ['draft', [2]], r.error);
  });

  it('a review whose agent hears nothing any more: it is ended after its time, with its command; the next review starts another agent', { timeout: 60_000 }, async () => {
    reviewer((step) => [finding(2, 'const'), deaf][step]);
    await svc.call('reviews.start', { id: id(2) });
    await until(async () => (await get(2)).review?.findings.length === 1, 30_000, 'the finding');
    await until(async () => JSON.stringify((await get(2)).review).includes('build in'), 10_000, 'the command');
    const pid = Number(/build in (\d+)/.exec(JSON.stringify((await get(2)).review))![1]);
    await wait(200);
    const t0 = Date.now();
    await svc.call('reviews.stop', { id: id(2) });
    assert.deepEqual([(await get(2)).running, (await get(2)).stopping], [true, true]);
    const d = await reviewed(2);
    const took = Date.now() - t0;
    assert.ok(took >= STOP_MS - 50 && took < STOP_MS + 4000 + TREE_WAIT, `${took} ms`);
    assert.equal(d.stopping, undefined);
    await until(() => !lives(pid), 10_000 + TREE_WAIT, 'the end of its command');
    reviewer((step) => [finish][step]);
    await svc.call('reviews.start', { id: id(2) });
    assert.equal((await reviewed(2)).review!.status, 'draft');
  });

  it('a review of the queue, stopped while the server does not take its comments: the comments not sent stay a draft, and Publish sends the rest – none twice; it was the last one of the queue, which is not paused then', { timeout: 60_000 }, async () => {
    reviewer((step) => [finding(2, 'twice: const'), finding(3, 'half: const'), finish][step]);
    let sent = 0;
    const h = hold((m, u) => m === 'POST' && /\/discussions$/.test(u) && ++sent > 1);
    const before = host.posts().length;
    await svc.call('reviews.queue', { id: id(1), label: 'team/app!1', title: 'Add twice' });
    await until(() => h.seen > 0, 10_000 + TREE_WAIT, 'the second comment');
    const t0 = Date.now();
    await svc.call('reviews.stop', { id: id(1) });
    type Queue = { paused: boolean; running?: string; items: Array<{ stopping?: boolean }> };
    const q0 = (await svc.call('jira.queue', {})) as Queue;
    assert.equal(q0.items[0]?.stopping, true);
    const d = await reviewed(1);
    assert.ok(Date.now() - t0 < 7000, `${Date.now() - t0} ms`);
    assert.equal(d.review!.status, 'draft');
    assert.match(d.review!.error ?? '', /^stopped by you – 1 of 2 comments sent, one may have got there; Publish looks first, and sends the rest$/);
    const q = await until(async () => { const x = (await svc.call('jira.queue', {})) as Queue; return x.running ? undefined : x; }, 10_000, 'the queue');
    assert.deepEqual([q.paused, q.items.length], [false, 0]);
    h.free();
    held = undefined;
    const pub = (await svc.call('reviews.publish', { id: id(1) })) as ReviewState;
    assert.deepEqual([pub.status, pub.error], ['published', undefined]);
    const bodies = host.posts().slice(before).map((p) => p.body);
    assert.equal(bodies.filter((b) => b.includes('twice: const')).length, 1, bodies.join('\n---\n'));
    assert.equal(bodies.filter((b) => b.includes('half: const')).length, 1);
  });

  it('the queue is paused by Stop or by Pause for as long as something is in it: the last one taken off or done, the next one added starts by itself – after a restart too', { timeout: 60_000 }, async () => {
    type Queue = { paused: boolean; running?: string; items: Array<{ key: string; state: string }>; history: Array<{ key: string }> };
    const queue = async () => { const q = (await svc.call('jira.queue', {})) as Queue; return [q.paused, q.items.map((i) => `${i.key} ${i.state}`)]; };
    const runs = (n: number) => until(async () => ((await svc.call('jira.queue', {})) as Queue).running === `!${n}` && (await get(n)).review?.phase === 'reviewing', 20_000, `the review of !${n}`);
    const rests = () => until(async () => !((await svc.call('jira.queue', {})) as Queue).running, 20_000, 'the end of it');
    const add = (n: number) => svc.call('reviews.queue', { id: id(n), label: `!${n}`, title: `Add twice ${n}` });
    for (const n of [4, 5]) {
      host.commit(`feat/twice-${n}`, { 'src/math.js': `${MATH}export var twice = (a) => a * 2;\n` }, 'Add twice');
      host.open({ iid: n, title: `Add twice ${n}`, author: 'ali', branch: `feat/twice-${n}` });
    }
    let free = () => {};
    const gate = new Promise<void>((r) => (free = r));
    reviewer((step) => (step ? undefined : { ...finish, after: gate }));
    await add(4);
    await add(5);
    await runs(4);
    await svc.call('reviews.stop', { id: id(4) });
    await rests();
    assert.deepEqual(await queue(), [true, ['!4 paused', '!5 paused']]);
    await svc.call('jira.queue.remove', { key: '!4' });
    assert.deepEqual(await queue(), [true, ['!5 paused']], 'one is left: it waits for Go on');
    await svc.call('jira.queue.remove', { key: '!5' });
    assert.deepEqual(await queue(), [false, []]);
    await add(5);
    await runs(5);
    await svc.call('reviews.stop', { id: id(5) });
    await rests();
    await svc.call('jira.queue.remove', { key: '!5' });
    // Pause while the last one works: with that done nothing is left to wait
    await add(4);
    await runs(4);
    await svc.call('jira.queue.pause', { paused: true });
    assert.deepEqual(await queue(), [true, ['!4 running']]);
    free();
    await rests();
    assert.deepEqual(await queue(), [false, []]);
    // an earlier version kept the pause of an empty queue
    await svc.dispose();
    writeFileSync(join(kit.home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
    svc = service();
    svc.resumeWatch();
    assert.deepEqual(await queue(), [false, []]);
    await add(5);
    const done = await until(async () => { const q = (await svc.call('jira.queue', {})) as Queue; return q.history.length ? q : undefined; }, 30_000, 'the last one');
    assert.deepEqual([done.paused, done.items, done.history.map((x) => x.key)], [false, [], ['!5']]);
  });

  it('a local review: Stop ends it while git does not come back, and while its agent hears nothing any more', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'src/math.js': MATH });
    writeFileSync(join(root, 'src/math.js'), `${MATH}export var twice = (a) => a * 2;\n`);
    await svc.call('projects.add', { path: root });
    const look = () => svc.call('local.get', { root }) as Promise<Local>;
    const ended = () => until(async () => { const x = await look(); return x.project.running ? undefined : x; }, 30_000, 'the end of the local review');
    if (slow) {
      slow.hold('diff');
      void svc.call('local.start', { root });
      await until(() => slow!.waits(), 20_000, 'git');
      const t0 = Date.now();
      await svc.call('local.stop', { root });
      await ended();
      assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
      slow.free();
    }
    reviewer((step) => [deaf][step], /You review a change in a project/);
    await svc.call('local.start', { root });
    await until(async () => JSON.stringify(await look()).includes('build in'), 30_000, 'the command');
    await wait(200);
    const t0 = Date.now();
    await svc.call('local.stop', { root });
    const now = await look();
    assert.deepEqual([now.project.running, now.project.stopping], [true, true]);
    assert.equal((await ended()).review?.status, 'stopped');
    const took = Date.now() - t0;
    assert.ok(took >= STOP_MS - 50 && took < STOP_MS + 4000 + TREE_WAIT, `${took} ms`);
  });

  it('Fix with AI, git does not come back while its work tree is made: Stop ends the start, nothing of it is left, the comments wait on; pressed again, the agent gets them', { skip: !posix, timeout: 60_000 }, async () => {
    kit.script = () => say('Comment 1: do – make it const');
    const trees = () => { const d = join(kit.home, 'projects'); return existsSync(d) ? readdirSync(d, { recursive: true }).map(String).filter((x) => /worktrees|mr-?3/i.test(x) && x.endsWith('math.js')) : []; };
    slow!.hold('worktree');
    const started = svc.call('reviews.fix', { id: id(3) }) as Promise<{ stopped?: true; session?: string }>;
    await until(() => slow!.waits(), 20_000, 'git');
    const d = await get(3);
    assert.ok(d.fix!.phase, 'what it does is shown');
    const t0 = Date.now();
    const stopping = svc.call('reviews.fixCancel', { id: id(3) });
    const now = await get(3);
    assert.ok(!now.fix!.phase || now.fix!.stopping, 'shown at once');
    slow!.free();
    assert.deepEqual(await stopping, { ok: true });
    assert.deepEqual(await started, { stopped: true });
    assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
    const left = await get(3);
    assert.deepEqual([left.fix!.phase, left.fix!.work, left.fix!.waiting.length], [undefined, undefined, 1]);
    assert.deepEqual(trees(), []);
    assert.deepEqual(await svc.call('reviews.fixCancel', { id: id(3) }), { ok: false }, 'nothing is on its way');
    const r = (await svc.call('reviews.fix', { id: id(3) })) as { session: string; comments: number };
    assert.equal(r.comments, 1);
    await kit.ended(svc, r.session);
    const tree = (await kit.session(svc, r.session)).project;
    assert.ok(existsSync(join(tree, 'src', 'math.js')));

    // the branch went on and the work is there already: brought up to it, git does not come back
    host.commit('feat/twice-3', { 'src/other.js': 'export const other = 1;\n' }, 'Another file');
    host.say(3, 'ayse', 'why other?', { path: 'src/other.js', line: 1 });
    slow!.hold('merge');
    const again = svc.call('reviews.fix', { id: id(3) }) as Promise<{ stopped?: true; session?: string }>;
    await until(() => slow!.waits(), 20_000, 'git');
    const t1 = Date.now();
    assert.deepEqual(await svc.call('reviews.fixCancel', { id: id(3) }), { ok: true });
    assert.deepEqual(await again, { stopped: true });
    // (git that writes in the folder has five seconds to come to its end by itself)
    assert.ok(Date.now() - t1 < 8000, `${Date.now() - t1} ms`);
    assert.equal((await get(3)).fix!.work?.session, r.session, 'the work stays');
    assert.equal(existsSync(join(tree, 'src', 'other.js')), false);
    const third = svc.call('reviews.fix', { id: id(3) }) as Promise<{ session: string }>;
    setTimeout(() => slow!.free(), 500);
    assert.equal((await third).session, r.session);
    await kit.ended(svc, r.session);
    assert.ok(existsSync(join(tree, 'src', 'other.js')), 'the tree is whole, and up to date');

    // git hangs for good: neither the start nor its clean-up waits for it
    await svc.call('reviews.fixStop', { id: id(3), force: true });
    slow!.hold('worktree');
    const fourth = svc.call('reviews.fix', { id: id(3) }) as Promise<{ stopped?: true }>;
    await until(() => slow!.waits(), 20_000, 'git');
    const t2 = Date.now();
    assert.deepEqual(await svc.call('reviews.fixCancel', { id: id(3) }), { ok: true });
    assert.deepEqual(await fourth, { stopped: true });
    assert.ok(Date.now() - t2 < 14_000, `${Date.now() - t2} ms`);
    slow!.free();
    const fifth = (await svc.call('reviews.fix', { id: id(3) })) as { session: string };
    await kit.ended(svc, fifth.session);
    assert.ok(existsSync(join((await kit.session(svc, fifth.session)).project, 'src', 'other.js')));
  });

  it('Ask: Stop ends the answer – what had come stays, and the next question is answered; before its first word nothing is left but "stopped by you"', { timeout: 60_000 }, async () => {
    const asked = (tid: string) => svc.call('ask.get', { id: tid }) as Promise<Thread>;
    const over = (tid: string) => until(async () => { const t = await asked(tid); return t.running ? undefined : t; }, 5000, 'the end of the answer');
    const long = Array.from({ length: 200 }, (_, i) => `Point ${i + 1} of it.`).join(' ');
    kit.script = () => ({ content: long, chunkMs: 20 });
    const { id: tid } = (await svc.call('ask.send', { text: 'Tell me everything' })) as { id: string };
    await until(async () => ((await svc.call('ask.stream', { id: tid })) as { text?: string }).text?.includes('Point 3'), 20_000, 'its first words');
    assert.deepEqual(await svc.call('ask.stop', { id: tid }), { ok: true });
    let t = await over(tid);
    assert.equal(t.turns[0]!.error, 'stopped by you');
    assert.ok(t.turns[0]!.a!.length > 20 && t.turns[0]!.a!.length < long.length && long.startsWith(t.turns[0]!.a!), t.turns[0]!.a);
    kit.script = () => ({ hangMs: 60_000 });
    await svc.call('ask.send', { id: tid, text: 'And shortly?' });
    await wait(100);
    await svc.call('ask.stop', { id: tid });
    t = await over(tid);
    assert.deepEqual([t.turns[1]!.a, t.turns[1]!.error], [undefined, 'stopped by you']);
    kit.script = () => say('Shortly: yes.');
    await svc.call('ask.send', { id: tid, text: 'Now?' });
    t = await over(tid);
    assert.deepEqual([t.turns[2]!.a, t.turns[2]!.error], ['Shortly: yes.', undefined]);
    assert.deepEqual(await svc.call('ask.stop', { id: tid }), { ok: false }, 'nothing is being answered');
  });

  it('the models\' test: Stop ends the one that runs and the full probe that waits for it', { timeout: 60_000 }, async () => {
    let asked = 0;
    kit.script = () => { asked++; return { hangMs: 60_000 }; };
    const quick = svc.call('test.models', { kind: 'quick' }) as Promise<{ error?: string }>;
    await until(() => asked > 0, 20_000, 'the quick test');
    const full = svc.call('test.models', { kind: 'full' }) as Promise<{ error?: string }>;
    await wait(50);
    await svc.call('test.stop', {});
    const t0 = Date.now();
    await Promise.all([quick, full]);
    assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
    const mark = asked;
    await wait(300);
    assert.deepEqual([((await svc.call('test.status', {})) as { running: boolean }).running, asked], [false, mark], 'the full probe did not start');
    kit.script = () => say('PONG');
  });

  it('the app closes while an agent hears nothing any more and a review runs: all of it ends within a few seconds, side by side', { timeout: 60_000 }, async () => {
    const app = kit.service({ reviewListTtlMs: 0, fetch: viaHold });
    const [a, b] = [kit.project({ 'a.txt': 'a\n' }), kit.project({ 'src/math.js': MATH })];
    writeFileSync(join(b, 'src/math.js'), `${MATH}export var twice = (a) => a * 2;\n`);
    kit.script = ({ req, step }) => reviewerTurn(req, /You review a change in a project/, (n) => [deaf][n]) ?? [write('made.txt', 'x\n'), deaf][step];
    const { id: sid } = (await app.call('sessions.start', { project: a, text: 'build it' })) as { id: string };
    await app.call('local.start', { root: b });
    const pids = await until(async () => {
      const all = [JSON.stringify((await kit.session(app, sid)).turns), JSON.stringify(await app.call('local.get', { root: b }))].map((x) => Number(/build in (\d+)/.exec(x)?.[1] ?? 0));
      return all.every(Boolean) ? all : undefined;
    }, 40_000, 'both at work');
    await wait(200);
    const t0 = Date.now();
    await app.dispose();
    const took = Date.now() - t0;
    assert.ok(took < 6000 + TREE_WAIT, `${took} ms`);
    await until(() => pids.every((p) => !lives(p)), 10_000 + TREE_WAIT, 'the end of their commands');
    // the conversation is kept: opened again, the turn is one that was stopped
    const again = kit.service({ reviewListTtlMs: 0 });
    const s = await kit.session(again, sid);
    assert.deepEqual([s.running, s.turns.length, s.turns[0]!.result?.status], [false, 1, 'stopped'], JSON.stringify(s.turns[0]!.result));
    kit.script = ({ user }) => say(user.endsWith('go on') ? 'here again' : 'Done.');
    await again.call('sessions.send', { id: sid, text: 'go on' });
    assert.equal((await kit.ended(again, sid)).turns[1]!.answer, 'here again');
  });
});
