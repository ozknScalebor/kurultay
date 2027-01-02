import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { bare, ctl, fake, home, idle, issue, lines, list, localProject, repoUrl, session, svc, until, useJiraKit, view } from '../jira-modes-kit.js';

/**
 * A Run that ends before its issue has a record of it – Jira does not answer, the app is closed just then: the issue
 * says so, and why. (The window closes when Run is pressed: the issue stood there as if nobody had pressed it, v0.6.7.)
 */

useJiraKit();

type Queue = { items: Array<{ key: string }>; history: Array<{ key: string; status: string; error?: string }>; paused?: boolean };
type State = { issues: Record<string, { status: string }>; choices?: Record<string, unknown>; begun?: Record<string, { at: string; error?: string }> };
const state = () => JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')) as State;
const row = async (key: string) => (await list()).issues.find((i) => i.key === key)!;
const notes = async (key: string) => ((await svc.call('goals.list', { key })) as { goals: Array<{ text: string; state: string }> }).goals.map((g) => [g.text, g.state]);
/** nothing of this issue is worked on any more */
const over = (key: string) => until(async () => ((await view(key)).row.state !== 'running' ? true : undefined), 30_000, `the end of ${key}`);
const NOT_CONNECTED = /^Run ended before the work began: Not connected – the connection was closed before the whole answer came/;

describe('Jira: a Run that ends before the work began', () => {
  /** how many of the next reads of Jira's list find their connection broken */
  let broken = 0;
  let hang: Promise<void> | undefined;
  const told: Array<{ title: string; body: string }> = [];

  beforeEach(async () => {
    broken = 0;
    hang = undefined;
    told.length = 0;
    svc.removeAllListeners('notify');
    svc.on('notify', (n: { title: string; body: string }) => void told.push(n));
    fake.hook.route = async (_m, url) => {
      if (!url.startsWith('/rest/api/2/search')) return undefined;
      if (hang) await hang;
      return broken > 0 && broken-- ? { status: 0, json: {} } : undefined;
    };
  });

  it('Manual: the connection to Jira breaks – the issue, its list and its page say it, the note and the place are kept; the next Run has them', async () => {
    fake.issues.push(issue('ABC-300', 'Say hello', 'Say it.'));
    const dir = localProject(bare);
    await list(true);
    assert.equal((await row('ABC-300')).state, 'assigned');
    broken = 20;
    assert.deepEqual(await svc.call('jira.run', { key: 'ABC-300', source: { kind: 'local', dir }, mode: 'manual', note: 'In Turkish, please' }), { ok: true });
    await over('ABC-300');
    broken = 0;
    const r = await row('ABC-300');
    assert.equal(r.state, 'failed');
    assert.match(r.detail, NOT_CONNECTED);
    const v = await view('ABC-300');
    assert.equal(v.row.detail, r.detail);
    assert.ok(lines(v.log).some((l) => l.startsWith('Not connected')), lines(v.log).join('\n'));
    assert.deepEqual(told.map((n) => n.title), ['Kurultay: ABC-300 failed']);
    assert.deepEqual(await notes('ABC-300'), [['In Turkish, please', 'waiting']]);
    assert.equal(state().issues['ABC-300'], undefined, 'no work began');
    // the list read again, and the app opened again: it is still said
    await list(true);
    assert.equal((await row('ABC-300')).state, 'failed');
    const again = new DesktopService({});
    try {
      const l = (await again.call('jira.list', { refresh: true })) as { issues: Array<{ key: string; state: string; detail: string }> };
      assert.deepEqual(l.issues.filter((i) => i.key === 'ABC-300').map((i) => [i.state, i.detail]), [['failed', r.detail]]);
    } finally {
      await again.dispose();
    }
    // Retry: where it is done is known, and the note goes along
    await svc.call('jira.run', { key: 'ABC-300' });
    const talk = await until(async () => (await view('ABC-300')).session, 60_000, 'its conversation');
    const s = await until(async () => { const x = await session(talk); return x.turns.length && !x.running ? x : undefined; }, 60_000, 'its first turn');
    assert.match(s.turns[0].text, /In Turkish, please/);
    assert.equal((await row('ABC-300')).state, 'yours');
    assert.equal(state().begun?.['ABC-300'], undefined, 'it has a record now');
    await svc.call('jira.stop', { key: 'ABC-300' });
    await over('ABC-300');
  });

  it('a connection that breaks once is no failure: the list is asked for again', async () => {
    fake.issues.push(issue('ABC-301', 'Once', 'Say it.'));
    await list(true);
    broken = 1;
    ctl.script = () => ({ content: 'Nothing to change.' });
    await svc.call('jira.run', { key: 'ABC-301', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto' });
    await idle();
    assert.equal((await row('ABC-301')).state, 'nochange');
  });

  it('the queue: the one that could not begin is in its history with the reason, and its row says it, too', async () => {
    fake.issues.push(issue('ABC-302', 'Queued', 'Say it.'));
    await list(true);
    hang = new Promise((r) => setTimeout(r, 300));
    broken = 20;
    await svc.call('jira.queue.add', { key: 'ABC-302', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto' });
    const q = await until(async () => { const x = (await svc.call('jira.queue', {})) as Queue; return x.history.some((h) => h.key === 'ABC-302') ? x : undefined; }, 30_000, 'the end of it');
    broken = 0;
    const h = q.history.find((x) => x.key === 'ABC-302')!;
    assert.equal(h.status, 'failed');
    assert.match(h.error ?? '', /^Not connected/);
    assert.match((await row('ABC-302')).detail, NOT_CONNECTED);
  });

  it('an issue that is worked on already: the failed Run is said, and after the next one it is as its work left it', async () => {
    fake.issues.push(issue('ABC-303', 'Twice', 'Say it.'));
    ctl.script = () => ({ content: 'Nothing to change.' });
    const source = { kind: 'git', repo: repoUrl(), target: 'dev' };
    await svc.call('jira.run', { key: 'ABC-303', source, mode: 'auto' });
    await idle();
    assert.equal((await row('ABC-303')).state, 'nochange');
    broken = 20;
    await svc.call('jira.run', { key: 'ABC-303', source, mode: 'auto' });
    await idle();
    broken = 0;
    assert.match((await row('ABC-303')).detail, NOT_CONNECTED);
    assert.equal(state().issues['ABC-303'].status, 'no-change', 'what its work was is kept');
    await svc.call('jira.run', { key: 'ABC-303', source, mode: 'auto' });
    await idle();
    assert.equal((await row('ABC-303')).state, 'nochange');
  });

  it('stopped while Jira is still silent: nothing failed, the issue is as it was', async () => {
    fake.issues.push(issue('ABC-304', 'Silent', 'Say it.'));
    await list(true);
    let free = () => {};
    hang = new Promise((r) => (free = r));
    await svc.call('jira.run', { key: 'ABC-304', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto' });
    assert.ok(state().begun?.['ABC-304'], 'it has begun');
    await svc.call('jira.stop', {});
    free();
    await idle();
    hang = undefined;
    assert.equal((await row('ABC-304')).state, 'assigned');
    assert.equal(state().begun?.['ABC-304'], undefined);
    assert.deepEqual(told, []);
  });

  it('an issue that is not yours any more: Run says that, not "no change"', async () => {
    fake.issues.push(issue('ABC-305', 'Somebody else\'s', 'Say it.'));
    await list(true);
    fake.hidden.add('ABC-305');
    await svc.call('jira.run', { key: 'ABC-305', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto' });
    await idle();
    const v = await view('ABC-305');
    assert.deepEqual([v.row.state, v.row.detail], ['failed', 'Run ended before the work began: Jira does not give ABC-305 among your open issues any more – it is done, or somebody else\'s']);
    assert.equal(((await list()) as { error?: string }).error, undefined, 'nothing is wrong with Jira');
  });

  it('the app is closed before the work began: that is said when it opens again – and Clean takes it away', async () => {
    fake.issues.push(issue('ABC-306', 'Closed', 'Say it.'));
    const one = new DesktopService({});
    await one.call('jira.list', { refresh: true });
    hang = new Promise((r) => setTimeout(r, 2000));
    await one.call('jira.run', { key: 'ABC-306', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto' });
    await one.dispose();
    hang = undefined;
    const two = new DesktopService({});
    try {
      const at = async () => ((await two.call('jira.list', { refresh: true })) as { issues: Array<{ key: string; state: string; detail: string }> }).issues.find((i) => i.key === 'ABC-306')!;
      assert.deepEqual([(await at()).state, (await at()).detail], ['failed', 'Kurultay was closed before the work began – Retry starts it']);
      await two.call('jira.clean', { key: 'ABC-306' });
      assert.equal((await at()).state, 'assigned');
    } finally {
      await two.dispose();
    }
    assert.ok(existsSync(join(home, 'jira-state.json')));
  });
});
