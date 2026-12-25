import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, git, reviewerTurn, until, type DesktopAgentKit } from '../desktop-agent.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';
import { heldFetch, nthPost } from '../held-fetch.js';
import { slowGit } from '../slow-git.js';

/**
 * What became of a comment that was sent and got no answer – and of the screens when a server, or git, answers late:
 * nothing is said to be sent that is not, nothing is written twice, and what is newest is shown.
 */
const posix = process.platform !== 'win32';
const MATH = 'export const add = (a, b) => a + b;\n';
const CHANGED = `${MATH}export var twice = (a) => a * 2;\nexport var half = (a) => a / 2;\n`;
const LATE = 9000;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Detail = { mr: { sha: string; title: string }; running: boolean; publishing?: boolean; error?: string; discussions: Array<{ line?: number; notes: Array<{ body: string }> }>; review?: ReviewState };
type Queue = { paused: boolean; running?: string; items: Array<{ review?: string; state: string }>; history: Array<{ status: string }> };
type Local = { project: { git: boolean; branch?: string; branches: string[]; changed: number; reading?: boolean; error?: string } };

describe('What became of a comment that got no answer, and answers that come late', () => {
  let kit: DesktopAgentKit;
  let host: FakeHost;
  let svc: DesktopService;
  const net = heldFetch();
  const finding = (line: number, comment: string): MockReply => ({ content: '', toolCall: { name: 'review_comment', args: { path: 'src/math.js', line, severity: 'major', comment } } });
  const finish: MockReply = { content: '', toolCall: { name: 'finish', args: { summary: 'Looked at.' } } };
  const id = (n: number) => host.id(n);
  const get = (n: number, refresh = false) => svc.call('reviews.get', { id: id(n), refresh }) as Promise<Detail>;
  const publish = (n: number) => svc.call('reviews.publish', { id: id(n) }) as Promise<ReviewState>;
  const draft = async (n: number, words: [string, string] = [`twice ${n}`, `half ${n}`]) => {
    kit.script = ({ req }) => reviewerTurn(req, /You review a merge request/, (step) => [finding(2, words[0]), finding(3, words[1]), finish][step]);
    await svc.call('reviews.start', { id: id(n) });
    const d = await until(async () => { const x = await get(n); return x.running ? undefined : x; }, 30_000, 'the draft');
    assert.deepEqual([d.review!.status, d.review!.findings.length], ['draft', 2], d.review!.error);
    return d.review!.findings.map((f) => f.id);
  };
  /** the comments Kurultay put on a merge request's lines */
  const lines = (n: number) => host.posts().filter((p) => p.iid === n && p.kind === 'line').map((p) => [p.line, /\*\* (.*)/.exec(p.body)![1]]);
  const notes = (n: number) => host.posts().filter((p) => p.iid === n && p.kind === 'note').length;
  const states = (st: ReviewState) => [st.status, st.findings.map((f) => f.state)];
  const service = (localCountMs = 3000) => kit.service({ reviewListTtlMs: 0, reviewLateMs: LATE, localLookMs: 3000, localCountMs, fetch: net.fetch });

  before(async () => {
    kit = await desktopAgentKit('k-desktop-stop-publish-2');
    host = await fakeHost('gitlab', { files: { 'src/math.js': MATH, 'README.md': '# app\n' } });
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
      host.commit(`feat/twice-${n}`, { 'src/math.js': CHANGED }, 'Add twice');
      host.open({ iid: n, title: `Add twice ${n}`, description: 'Doubles a number.', author: 'ali', branch: `feat/twice-${n}` });
    }
    svc = service();
    await svc.call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...host.access() } });
  });
  afterEach(() => net.free());
  after(async () => {
    await kit?.close();
    await host?.close();
  });

  it('a comment the server refused once is published again, and stopped, or the app closes: it is not said to be on the merge request', { timeout: 60_000 }, async () => {
    await draft(1);
    net.hold(nthPost(1, true), { answer: () => new Response('{"message":"slow down"}', { status: 429 }) });
    let st = await publish(1);
    assert.deepEqual([states(st), st.summaryPublished, st.error], [['draft', ['failed', 'published']], true, '1 comment(s) could not be sent – Publish tries them again']);
    for (const end of ['stop', 'close']) {
      const h = net.hold(nthPost(1));
      const sending = publish(1).catch((e: Error) => e);
      await until(() => h.seen > 0, 10_000, 'the comment');
      if (end === 'stop') await svc.call('reviews.stop', { id: id(1) });
      else await svc.dispose();
      await sending;
      net.free();
      if (end === 'close') svc = service();
      st = (await get(1)).review!;
      assert.deepEqual([states(st), st.error], [['draft', ['draft', 'published']], `${end === 'stop' ? 'stopped by you' : 'Kurultay was closed'} – 1 of 2 comments sent, one may have got there; Publish looks first, and sends the rest`]);
    }
    st = await publish(1);
    assert.deepEqual([states(st), st.error, lines(1), notes(1)], [['published', ['published', 'published']], undefined, [[3, 'half 1'], [2, 'twice 1']], 1]);
  });

  it('the same words stand elsewhere in the file – of this review, or of an earlier one: they are not taken for the comment that never arrived', { timeout: 60_000 }, async () => {
    const gone = () => new Response('Bad Gateway', { status: 502 });
    const [, second] = await draft(2, ['use const', 'use const']);
    net.hold(nthPost(2, true), { answer: gone });
    let st = await publish(2);
    assert.deepEqual(states(st), ['draft', ['published', 'failed']]);
    net.free();
    await svc.call('reviews.edit', { id: id(2), finding: second, body: 'use const here too' });
    st = await publish(2);
    assert.deepEqual([states(st), st.error, lines(2)], [['published', ['published', 'published']], undefined, [[2, 'use const'], [3, 'use const here too']]]);
    // an earlier review said the same on another line
    await draft(3, ['twice 3', 'use const']);
    host.say(3, 'ozkan', '**Major:** use const\n\n<sub>— Kurultay</sub>', { path: 'src/math.js', line: 2 });
    await get(3, true);
    net.hold(nthPost(2, true), { answer: gone });
    assert.deepEqual(states(await publish(3)), ['draft', ['published', 'failed']]);
    net.free();
    assert.deepEqual([states(await publish(3)), lines(3)], [['published', ['published', 'published']], [[2, 'twice 3'], [3, 'use const']]]);
  });

  it('a comment that got there without a word, and one that was moved by the server since, are found; what was changed meanwhile is said', { timeout: 60_000 }, async () => {
    const [first] = await draft(4);
    let h = net.hold(nthPost(1), { lost: true });
    let sending = publish(4);
    await until(() => h.seen > 0, 10_000, 'the comment');
    await svc.call('reviews.stop', { id: id(4) });
    await sending;
    net.free();
    await svc.call('reviews.edit', { id: id(4), finding: first, body: 'maybe a guard?', severity: 'nit' });
    // (the branch went on, and the server moved the comment along)
    const d = host.gl!.discussions.get(4)!.find((x) => x.notes[0]!.body.includes('twice 4'))! as { notes: Array<{ position?: { new_line: number | null } }> };
    d.notes[0]!.position!.new_line = 7;
    let st = await publish(4);
    assert.deepEqual([states(st), st.error], [['published', ['published', 'published']], '1 comment got to the merge request before you changed it – change it there (your words are kept here)']);
    assert.deepEqual([st.findings[0]!.body, st.findings[0]!.severity], ['twice 4', 'major'], 'as it stands there');
    assert.deepEqual(st.byHand?.map((x) => [x.at, /\*\* (.*)/.exec(x.text!)?.[1]]), [['src/math.js:2', 'maybe a guard?']]);
    // (also after another review of it, until the person says that it is done)
    await draft(4, ['twice 4b', 'half 4b']);
    assert.equal((await get(4)).review!.byHand?.length, 1);
    assert.equal((await svc.call('reviews.byHandDone', { id: id(4) }) as ReviewState).byHand, undefined);
    assert.equal((await get(4)).review!.byHand, undefined);
    assert.deepEqual([lines(4).length, notes(4)], [2, 1]);
    // the closing note
    await draft(5);
    h = net.hold(nthPost(3), { lost: true });
    sending = publish(5);
    await until(() => h.seen > 0, 10_000, 'the closing note');
    await svc.call('reviews.stop', { id: id(5) });
    assert.match((await sending).error!, /^stopped by you – 2 of 2 comments sent, the summary may have got there/);
    net.free();
    await svc.call('reviews.summary', { id: id(5), summary: 'Something else.' });
    st = await publish(5);
    assert.deepEqual([st.status, st.error, notes(5)], ['published', 'the summary got to the merge request before you changed it – change it there (your words are kept here)', 1]);
    assert.match(st.summary!, /^Looked at\./);
    assert.deepEqual(st.byHand, [{ at: 'the summary', text: 'Something else.' }]);
  });

  it('a comment that is taken out after a Stop, and had got there: it is looked for, and said', { timeout: 60_000 }, async () => {
    const [first] = await draft(8);
    const h = net.hold(nthPost(1), { lost: true });
    const sending = publish(8);
    await until(() => h.seen > 0, 10_000, 'the comment');
    await svc.call('reviews.stop', { id: id(8) });
    await sending;
    net.free();
    await svc.call('reviews.edit', { id: id(8), finding: first, remove: true });
    const st = await publish(8);
    assert.deepEqual([states(st), st.error, st.byHand, st.takenOut], [['published', ['published']], '1 comment you took out got to the merge request – delete it there', [{ at: 'src/math.js:2' }], undefined]);
    assert.deepEqual([lines(8), notes(8)], [[[2, 'twice 8'], [3, 'half 8']], 1]);
  });

  it('a gateway gives up on a server that still writes the comment: Publish pressed at once does not write it a second time', { timeout: 60_000 }, async () => {
    await draft(9);
    // (the server writes the closing note some seconds after the gateway has answered for it)
    const h = net.hold(nthPost(3, true), { answer: () => new Response('Gateway Time-out', { status: 504 }), late: 4000 });
    await assert.rejects(publish(9), /HTTP 504/);
    const st = await publish(9);
    await h.wrote;
    assert.deepEqual([states(st), st.error, lines(9), notes(9)], [['published', ['published', 'published']], undefined, [[2, 'twice 9'], [3, 'half 9']], 1]);
  });

  it('a server that needs longer than Stop waits for: Publish pressed at once does not write the comment a second time', { timeout: 60_000 }, async () => {
    await draft(6);
    const h = net.hold(nthPost(1), { late: 7000 });
    const sending = publish(6);
    await until(() => h.seen > 0, 10_000, 'the comment');
    await svc.call('reviews.stop', { id: id(6) });
    await sending;
    assert.deepEqual(lines(6), [], 'not there yet');
    net.free();
    const st = await publish(6);
    assert.deepEqual([states(st), st.error, lines(6)], [['published', ['published', 'published']], undefined, [[2, 'twice 6'], [3, 'half 6']]]);
  });

  it('Stop of a review of the queue, and the app closes before it has ended: opened again, the queue waits, and nothing is written', { timeout: 60_000 }, async () => {
    kit.script = ({ req }) => reviewerTurn(req, /You review a merge request/, () => ({ content: '', toolCall: { name: 'deaf', args: {} } }));
    await svc.call('reviews.queue', { id: id(7), label: 'team/app!7', title: 'Add twice 7' });
    await until(async () => { const r = (await get(7)).review; return r?.phase === 'reviewing' && (r.steps ?? 0) > 0; }, 30_000, 'the review');
    await svc.call('reviews.stop', { id: id(7) });
    assert.equal(((await svc.call('jira.queue', {})) as Queue).paused, true, 'at once');
    await svc.dispose();
    let asked = 0;
    kit.script = ({ req }) => reviewerTurn(req, /You review a merge request/, (step) => { asked++; return [finding(2, 'twice 7'), finish][step]; });
    svc = service();
    svc.resumeWatch();
    await wait(1500);
    const q = (await svc.call('jira.queue', {})) as Queue;
    assert.deepEqual([q.paused, q.items.map((i) => i.state), asked, notes(7)], [true, ['paused'], 0, 0]);
    await svc.call('jira.queue.remove', { key: 'team/app!7' });
  });

  it('an answer that comes late does not go over a newer one: the comments, and the merge request itself', { timeout: 60_000 }, async () => {
    host.say(7, 'ayse', 'first', { path: 'src/math.js', line: 2 });
    await svc.call('reviews.list', { refresh: true });
    const said = (d: Detail) => d.discussions.map((x) => x.notes[0]!.body);
    assert.deepEqual(said(await get(7, true)), ['first']);
    // a read of the comments hangs, and fails after a newer one brought more
    let fail = () => {};
    const gate = new Promise<void>((r) => (fail = r));
    let n = 0;
    const was = net.fetch;
    const late: typeof fetch = async (input, init) => {
      if (/\/discussions/.test(String(input)) && (init?.method ?? 'GET') === 'GET' && ++n === 1) { await gate; return new Response('{"message":"gone"}', { status: 500 }); }
      return was(input, init);
    };
    net.fetch = late;
    await svc.dispose();
    svc = kit.service({ reviewListTtlMs: 0, fetch: (i, o) => net.fetch(i, o) });
    await svc.call('reviews.list', { refresh: true });
    const old = get(7, true);
    await until(() => n > 0, 5000, 'the first read');
    host.say(7, 'ayse', 'second', { path: 'src/math.js', line: 3 });
    assert.deepEqual(said(await get(7, true)), ['first', 'second']);
    fail();
    await old;
    await wait(100);
    // (what is shown while the server is asked again, and then)
    net.fetch = async (input, init) => { await wait(1500); return was(input, init); };
    let d = await get(7, true);
    assert.deepEqual([said(d), d.error], [['first', 'second'], undefined]);
    await wait(3500);
    d = await get(7);
    assert.deepEqual([said(d), d.error], [['first', 'second'], undefined]);
    // a push since the list was read, and a server that needs more than a second: the screen, told of what is new,
    // asks again as it does – and ends on what is newest
    net.fetch = async (input, init) => { await wait(700); return was(input, init); };
    host.commit('feat/twice-7', { 'src/math.js': `${CHANGED}export const third = 3;\n` }, 'Add third');
    host.sync(7);
    const shown: string[] = [];
    let busy: Promise<unknown> = Promise.resolve();
    const screen = (refresh = false) => (busy = busy.then(() => get(7, refresh)).then((x) => shown.push(x.mr.sha)));
    svc.on('change', (c: { topic: string; id?: string }) => void (c.topic === 'reviews' && c.id === id(7) && screen()));
    void screen(true);
    await until(() => shown.includes(host.head(7)), 15_000, 'the new commit');
    await wait(2500);
    await busy;
    assert.equal(shown.at(-1), host.head(7), shown.map((s) => s.slice(0, 7)).join(' '));
    assert.ok(shown.length < 5, `${shown.length} looks`);
    net.fetch = was;
    d = await get(7);
    assert.equal(d.mr.sha, host.head(7));
  });

  it('the first look at a project, and git takes long: the screen says that the folder is read, and what git says follows', { skip: !posix, timeout: 60_000 }, async () => {
    await svc.dispose();
    svc = service(20_000);
    const root = kit.project({ 'src/math.js': MATH });
    git(root, 'branch', 'side');
    await svc.call('projects.add', { path: root });
    let news = 0;
    svc.on('change', (c: { topic: string }) => void (news += c.topic === 'local-review' ? 1 : 0));
    const slow = slowGit();
    try {
      slow.hold('status');
      const t0 = Date.now();
      const p = (await svc.call('local.get', { root }) as Local).project;
      assert.ok(Date.now() - t0 < 7000, `${Date.now() - t0} ms`);
      assert.deepEqual([p.git, p.reading, p.error], [true, true, undefined]);
      // (the branches come before the folder is read)
      const q = (await svc.call('local.get', { root }) as Local).project;
      assert.deepEqual([q.branches, q.reading], [['side'], true]);
      news = 0;
      slow.free();
      await until(() => news > 0, 5000, 'the news');
      const then = (await svc.call('local.get', { root }) as Local).project;
      assert.deepEqual([then.reading, then.changed], [undefined, 0]);
    } finally {
      slow.close();
    }
  });

  it('git hangs over one project: the list of projects does not wait for it, it is said, and when git is well again it is looked at anew', { skip: !posix, timeout: 60_000 }, async () => {
    await svc.dispose();
    svc = service();
    const root = kit.project({ 'src/math.js': MATH });
    git(root, 'branch', 'side');
    writeFileSync(join(root, 'src/math.js'), CHANGED);
    await svc.call('projects.add', { path: root });
    const look = async () => (await svc.call('local.get', { root }) as Local).project;
    const changes: string[] = [];
    svc.on('change', (c: { topic: string }) => void changes.push(c.topic));
    const news = () => changes.filter((t) => t === 'local-review').length;
    const slow = slowGit();
    try {
      // the first look of all
      slow.hold('status');
      let t0 = Date.now();
      let p = await look();
      assert.ok(Date.now() - t0 < 6500, `${Date.now() - t0} ms`);
      assert.deepEqual([p.git, p.error, p.branches], [true, 'git did not answer in 3 s', ['side']], 'a review against a branch can be started');
      slow.free();
      p = await look();
      assert.deepEqual([p.git, p.changed, p.error, p.reading], [true, 1, undefined, undefined]);
      // later: what is known is shown; git that does not come back is ended, and asked again at the next look
      changes.length = 0;
      slow.hold('status');
      t0 = Date.now();
      p = await look();
      assert.ok(Date.now() - t0 < 2500, `${Date.now() - t0} ms`);
      assert.deepEqual([p.changed, p.error], [1, undefined]);
      await until(() => news() > 0, 10_000, 'the news');
      assert.equal((await look()).error, 'git did not answer in 3 s');
      slow.free();
      writeFileSync(join(root, 'new.txt'), 'x');
      p = await until(async () => { const x = await look(); return x.error ? undefined : x; }, 10_000, 'git');
      assert.equal(p.changed, 2);
      // looked at twice while git is slow: once more after it – told only when there is something new
      for (const more of [false, true]) {
        await wait(300);
        slow.hold('for-each-ref');
        const [one] = [look(), await until(() => slow.waits(), 5000, 'git')];
        await wait(1200);
        if (more) writeFileSync(join(root, 'newer.txt'), 'x');
        const two = look();
        await one;
        await wait(200);
        changes.length = 0;
        slow.free();
        await two;
        await wait(1500);
        assert.equal(news(), more ? 1 : 0);
      }
      assert.equal((await look()).changed, 3);
    } finally {
      slow.close();
    }
  });
});
