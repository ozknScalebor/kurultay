import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { WorkLog } from '../../src/desktop/worklog.js';
import { until } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * What the screens show of Jira when it is slow, silent, refuses, or is another one now: the newest that is known, at
 * once – and what it says then follows. (A Stop is seen on these screens: they never wait for the server that hangs.)
 */
interface Fake { ms: number; down?: number; list: Record<string, string>; hidden: Record<string, string>; reads: string[]; hold?: Promise<void> }
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type View = { issue: { summary: string; url: string }; error?: string };
type List = { issues: Array<{ key: string; title: string; url: string }>; error?: string; fetchedAt?: string; reading?: true };

describe('the looks at Jira', () => {
  const one: Fake = { ms: 0, list: {}, hidden: {}, reads: [] };
  const two: Fake = { ms: 0, list: {}, hidden: {}, reads: [] };
  let svc: DesktopService;
  let home: string;
  const changes: Array<{ topic: string; id?: string }> = [];
  const json = (status: number, v: unknown) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });
  const issue = (key: string, summary: string) => ({ key, fields: { summary, description: 'x', status: { name: 'To Do' }, updated: 'u', project: { key: 'ABC' }, comment: { comments: [] } } });
  const doFetch = (async (url: string | URL | Request) => {
    const u = String(url instanceof Request ? url.url : url);
    const at = u.startsWith('http://one.test') ? one : u.startsWith('http://two.test') ? two : undefined;
    if (!at) return json(404, {});
    const key = /\/issue\/([A-Z]+-\d+)/.exec(u)?.[1];
    at.reads.push(key ?? 'list');
    // (what it says is what it had when it was asked)
    const said = { ...at.list, ...at.hidden };
    const list = Object.entries(at.list);
    const { down, ms, hold } = at;
    if (hold) await hold;
    if (ms) await wait(ms);
    // (as a gateway does: with a number and a time of its own)
    if (down) return json(down, { requestId: `${at.reads.length}-${Date.now()}`, errorMessages: ['no'] });
    if (key) return said[key] ? json(200, issue(key, said[key])) : json(404, {});
    return json(200, { issues: list.map(([k, v]) => issue(k, v)) });
  }) as typeof fetch;
  const settings = (jira: Record<string, string>) => svc.call('settings.save', { access: { baseUrl: 'http://127.0.0.1:9', apiKey: '', models: ['m'], helper: { baseUrl: '', models: [] }, jira: { url: 'http://one.test', token: 'pat', username: '', mention: '', ...jira }, gitlab: { url: '', token: '' } } });
  const list = (refresh = false) => svc.call('jira.list', { refresh }) as Promise<List>;
  const view = (key: string) => svc.call('jira.issue', { key }) as Promise<View>;
  const titles = async () => (await list()).issues.map((i) => i.title);
  const summary = async (key: string) => (await view(key)).issue.summary;
  const within = async <T>(ms: number, p: Promise<T>) => { const t0 = Date.now(); const r = await p; assert.ok(Date.now() - t0 < ms, `${Date.now() - t0} ms`); return r; };
  const told = (topic: string) => until(async () => changes.some((c) => c.topic === topic) || undefined, 10_000, `${topic} told`);
  const gate = () => { let free = () => {}; const p = new Promise<void>((r) => (free = r)); return { p, free }; };

  before(async () => {
    home = process.env.KURULTAY_HOME ?? '';
    process.env.KURULTAY_HOME = tmpProject({}, { prefix: 'k-jira-looks-' });
    svc = new DesktopService({ fetch: doFetch, issueReadMs: 600, jiraFirstMs: 800 });
    svc.on('change', (c: { topic: string; id?: string }) => void changes.push(c));
    await settings({ url: 'http://two.test' });
  });
  afterEach(() => {
    for (const x of [one, two]) Object.assign(x, { ms: 0, down: undefined, hold: undefined });
  });
  after(async () => {
    await svc.dispose();
    if (home) process.env.KURULTAY_HOME = home;
    else delete process.env.KURULTAY_HOME;
  });

  it('the first look, and Jira is silent: the list says that it is being read, and what it says follows – also when that is that there is none', { timeout: 30_000 }, async () => {
    const g = gate();
    Object.assign(one, { list: {}, hold: g.p, reads: [] });
    await settings({});
    const l = await within(2500, list());
    assert.deepEqual([l.issues, l.reading, l.fetchedAt, l.error], [[], true, undefined, undefined]);
    changes.length = 0;
    g.free();
    await told('jira');
    const then = await list();
    assert.deepEqual([then.issues, then.reading, typeof then.fetchedAt], [[], undefined, 'string']);
    assert.equal(one.reads.length, 1, 'one read');
  });

  it('the address is changed while the old one is asked: the new one is asked at once, and the old one\'s answer – or its error – is nowhere', { timeout: 30_000 }, async () => {
    Object.assign(one, { list: { 'ABC-1': 'of the old one' }, hidden: { 'ABC-9': 'only in the old one' } });
    Object.assign(two, { list: { 'ABC-1': 'of the new one' }, hidden: {} });
    await settings({});
    await list(true);
    assert.deepEqual([await titles(), await summary('ABC-9')], [['of the old one'], 'only in the old one']);
    for (const down of [undefined, 500]) {
      await settings({ url: 'http://one.test' });
      await list();
      one.down = down;
      one.ms = 1500;
      const old = list(true);
      await wait(700); // (the page of an issue is no longer kept)
      const page = view('ABC-1').catch(() => undefined);
      await wait(50);
      two.reads.length = 0;
      await settings({ url: 'http://two.test' });
      const l = await within(700, list());
      assert.deepEqual([l.issues.map((i) => [i.title, i.url]), l.error, two.reads], [[['of the new one', 'http://two.test/browse/ABC-1']], undefined, ['list']]);
      assert.equal(await summary('ABC-1'), 'of the new one');
      await Promise.all([old, page]);
      await wait(100);
      assert.deepEqual([await titles(), (await list()).error, await summary('ABC-1')], [['of the new one'], undefined, 'of the new one']);
      await assert.rejects(view('ABC-9'), /404/, 'an issue the new one does not have');
      Object.assign(one, { down: undefined, ms: 0 });
    }
    // the new one is slower than the old one: nothing of the old one is shown meanwhile
    await settings({});
    await list(true);
    assert.equal(await summary('ABC-9'), 'only in the old one');
    one.ms = 500;
    two.ms = 2500;
    const old = list(true);
    await wait(50);
    await settings({ url: 'http://two.test' });
    const l = await within(2000, list());
    assert.deepEqual([l.issues, l.reading], [[], true]);
    await assert.rejects(view('ABC-9'), /404/);
    await old;
    await until(async () => !(await list()).reading, 5000, 'the new one');
    assert.deepEqual(await titles(), ['of the new one']);
  });

  it('a setting that is not Jira\'s is saved: Jira is not asked again and nothing waits; another token: it is asked, and the issues stay on the screen meanwhile', { timeout: 30_000 }, async () => {
    two.list = { 'ABC-1': 'of the new one' };
    await settings({ url: 'http://two.test' });
    await list(true);
    two.reads.length = 0;
    two.ms = 3000;
    await svc.call('settings.save', { ui: { modelInfo: true } });
    await svc.call('settings.save', { textSize: 15 });
    await svc.call('settings.save', { values: { 'jira.comment': false } });
    assert.deepEqual([(await within(300, list())).issues.length, two.reads], [1, []]);
    await settings({ url: 'http://two.test', token: 'another' });
    const l = await within(1500, list());
    assert.deepEqual([l.issues.map((i) => i.title), l.reading, two.reads], [['of the new one'], true, ['list']]);
    changes.length = 0;
    await told('jira');
    assert.equal((await list()).reading, undefined);
  });

  it('an issue changed in Jira, read by itself: that is what every screen shows from then on – never the older one again', { timeout: 30_000 }, async () => {
    two.list = { 'ABC-1': 'first' };
    await settings({ url: 'http://two.test' });
    await list(true);
    await wait(700);
    two.list['ABC-1'] = 'renamed';
    assert.equal(await summary('ABC-1'), 'renamed');
    assert.deepEqual(await titles(), ['renamed'], 'in the list, too');
    // Jira gets slow: what is known is the newest
    await wait(700);
    two.ms = 1500;
    changes.length = 0;
    assert.equal(await within(1300, summary('ABC-1')), 'renamed');
    await wait(1000);
    assert.equal(changes.some((c) => c.topic === 'issue'), false, 'nothing new: nothing told');
    // a list whose read began before the issue was read
    const l = list(true);
    await wait(100);
    two.list['ABC-1'] = 'renamed again';
    two.ms = 0;
    await wait(700);
    assert.equal(await summary('ABC-1'), 'renamed again');
    assert.deepEqual((await l).issues.map((i) => i.title), ['renamed again']);
  });

  it('a Jira that takes longer than an answer is kept: the page asks once more, shows it, and rests', { timeout: 30_000 }, async () => {
    two.list = { 'ABC-1': 'first' };
    await settings({ url: 'http://two.test' });
    await list(true);
    await wait(700);
    two.list['ABC-1'] = 'slow news';
    two.ms = 1400;
    two.reads.length = 0;
    changes.length = 0;
    // (as the window does: it reads again when it is told)
    const shown = [await summary('ABC-1')];
    let n = 0;
    for (const t0 = Date.now(); Date.now() - t0 < 5000; await wait(20)) {
      const c = changes.filter((x) => x.topic === 'issue').length;
      if (c === n) continue;
      n = c;
      shown.push(await summary('ABC-1'));
    }
    assert.deepEqual([shown, two.reads], [['first', 'slow news'], ['ABC-1']]);
  });

  it('Jira does not give an issue any more: one that is in the list stays, with why; another one is not shown from memory; a Jira that is down says so beside what is known', { timeout: 40_000 }, async () => {
    Object.assign(two, { list: { 'ABC-1': 'listed' }, hidden: { 'ABC-9': 'moved on' } });
    await settings({ url: 'http://two.test' });
    await list(true);
    assert.equal(await summary('ABC-9'), 'moved on');
    await wait(700);
    // down: what is known, and why – told again only when it is something else
    two.down = 500;
    for (const key of ['ABC-1', 'ABC-9']) {
      const v = await view(key);
      assert.deepEqual([v.issue.summary, /HTTP 500/.test(v.error ?? '')], [key === 'ABC-1' ? 'listed' : 'moved on', true]);
    }
    two.ms = 1300;
    changes.length = 0;
    const v = await within(1200, view('ABC-9'));
    assert.match(v.error ?? '', /HTTP 500/);
    await wait(600);
    assert.equal(changes.some((c) => c.topic === 'issue'), false);
    // gone, and that comes late: told, and then said
    two.down = undefined;
    delete two.hidden['ABC-9'];
    changes.length = 0;
    assert.equal((await view('ABC-9')).issue.summary, 'moved on');
    await told('issue');
    await assert.rejects(view('ABC-9'), /404/);
    two.ms = 0;
    await assert.rejects(view('ABC-9'), /404/);
    two.down = 401;
    const listed = await view('ABC-1');
    assert.deepEqual([listed.issue.summary, /HTTP 401/.test(listed.error ?? '')], ['listed', true]);
    // it answers again: nothing is left of the error
    two.down = undefined;
    assert.deepEqual([(await view('ABC-1')).error, (await list(true)).error], [undefined, undefined]);
  });

  it('a gateway that writes a new number into each error, and a screen that asks again when it is told of news: Jira is not asked over and over', { timeout: 30_000 }, async () => {
    Object.assign(two, { list: { 'ABC-1': 'listed' }, hidden: {}, down: undefined });
    await settings({ url: 'http://two.test' });
    await list(true);
    await wait(700);
    Object.assign(two, { down: 503, ms: 1100, reads: [] });
    const shown: string[] = [];
    let busy: Promise<unknown> = Promise.resolve();
    const screen = () => (busy = busy.then(() => view('ABC-1')).then((v) => shown.push(v.error ?? '')));
    const onChange = (c: { topic: string }) => void (c.topic === 'issue' && screen());
    svc.on('change', onChange);
    void screen();
    await wait(6500);
    svc.off('change', onChange);
    await busy;
    assert.match(shown.at(-1)!, /HTTP 503/);
    assert.ok(two.reads.length <= 3, `${two.reads.length} reads`);
    // another failure is said
    Object.assign(two, { down: 401, ms: 0 });
    assert.match((await view('ABC-1')).error ?? '', /HTTP 401/);
  });

  it('an issue is worked on that was never read in this start of the app, and Jira is silent: its page is there at once, and what Jira says follows', { timeout: 30_000 }, async () => {
    const g = gate();
    Object.assign(two, { list: { 'ABC-1': 'listed' }, hidden: { 'ABC-7': 'worked on' }, hold: undefined });
    await settings({ url: 'http://two.test' });
    await list(true);
    // (as the queue does when the app opens)
    const was = (svc as unknown as { jira?: unknown }).jira;
    Object.assign(svc, { jira: { key: 'ABC-7', ctl: new AbortController(), log: new WorkLog('jira'), done: Promise.resolve() } });
    try {
      two.hold = g.p;
      const v = await within(500, view('ABC-7')) as View & { reading?: true; running: boolean; row: { state: string } };
      assert.deepEqual([v.issue.summary, v.issue.url, v.reading, v.running, v.row.state, v.error], ['(being worked on)', 'http://two.test/browse/ABC-7', true, true, 'running', undefined]);
      changes.length = 0;
      g.free();
      await told('issue');
      const then = await view('ABC-7') as typeof v;
      assert.deepEqual([then.issue.summary, then.reading], ['worked on', undefined]);
      // … also that it cannot be read – told once
      Object.assign(svc, { jira: { key: 'ABC-8', ctl: new AbortController(), log: new WorkLog('jira'), done: Promise.resolve() } });
      const again = gate();
      two.hold = again.p;
      changes.length = 0;
      assert.equal((await view('ABC-8') as typeof v).reading, true);
      again.free();
      await told('issue');
      changes.length = 0;
      const none = await view('ABC-8') as typeof v;
      assert.deepEqual([none.issue.summary, /404/.test(none.error ?? ''), none.reading], ['(being worked on)', true, undefined]);
      await wait(300);
      assert.equal(changes.some((c) => c.topic === 'issue'), false);
    } finally {
      Object.assign(svc, { jira: was });
    }
  });
});
