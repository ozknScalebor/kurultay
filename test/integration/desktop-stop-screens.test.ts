import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, git, until, type DesktopAgentKit } from '../desktop-agent.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';
import { slowGit } from '../slow-git.js';

/** The review screens when a server, or git, answers late: what is known is shown at once, and in the end what is newest. */
const posix = process.platform !== 'win32';
const MATH = 'export const add = (a, b) => a + b;\n';
const CHANGED = `${MATH}export var twice = (a) => a * 2;\nexport var half = (a) => a / 2;\n`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Detail = { mr: { sha: string }; error?: string; discussions: Array<{ notes: Array<{ body: string }> }> };
type Local = { project: { git: boolean; branch?: string; branches: string[]; changed: number; reading?: boolean; error?: string } };

describe('The review screens, and answers that come late', () => {
  let kit: DesktopAgentKit;
  let host: FakeHost;
  let svc: DesktopService;
  const id = (n: number) => host.id(n);
  const get = (n: number, refresh = false) => svc.call('reviews.get', { id: id(n), refresh }) as Promise<Detail>;
  const service = (o: Parameters<DesktopAgentKit['service']>[0] = {}) => kit.service({ reviewListTtlMs: 0, localLookMs: 3000, localCountMs: 3000, ...o });

  before(async () => {
    kit = await desktopAgentKit('k-desktop-stop-screens');
    host = await fakeHost('gitlab', { files: { 'src/math.js': MATH, 'README.md': '# app\n' } });
    host.commit('feat/twice-7', { 'src/math.js': CHANGED }, 'Add twice');
    host.open({ iid: 7, title: 'Add twice 7', description: 'Doubles a number.', author: 'ali', branch: 'feat/twice-7' });
    svc = service();
    await svc.call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...host.access() } });
  });
  after(async () => {
    await kit?.close();
    await host?.close();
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
    let ask: typeof fetch = async (input, init) => {
      if (/\/discussions/.test(String(input)) && (init?.method ?? 'GET') === 'GET' && ++n === 1) { await gate; return new Response('{"message":"gone"}', { status: 500 }); }
      return fetch(input, init);
    };
    await svc.dispose();
    svc = service({ fetch: (i, o) => ask(i, o) });
    await svc.call('reviews.list', { refresh: true });
    const old = get(7, true);
    await until(() => n > 0, 5000, 'the first read');
    host.say(7, 'ayse', 'second', { path: 'src/math.js', line: 3 });
    assert.deepEqual(said(await get(7, true)), ['first', 'second']);
    fail();
    await old;
    await wait(100);
    // (what is shown while the server is asked again, and then)
    ask = async (input, init) => { await wait(1500); return fetch(input, init); };
    let d = await get(7, true);
    assert.deepEqual([said(d), d.error], [['first', 'second'], undefined]);
    await wait(3500);
    d = await get(7);
    assert.deepEqual([said(d), d.error], [['first', 'second'], undefined]);
    // a push since the list was read, and a server that needs more than a second: the screen, told of what is new,
    // asks again as it does – and ends on what is newest
    ask = async (input, init) => { await wait(700); return fetch(input, init); };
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
    ask = fetch;
    d = await get(7);
    assert.equal(d.mr.sha, host.head(7));
  });

  it('the first look at a project, and git takes long: the screen says that the folder is read, and what git says follows', { skip: !posix, timeout: 60_000 }, async () => {
    await svc.dispose();
    svc = service({ localCountMs: 20_000 });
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
