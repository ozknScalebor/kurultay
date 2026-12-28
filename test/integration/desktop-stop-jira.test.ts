import assert from 'node:assert/strict';
import { after, afterEach, before, describe, it } from 'node:test';
import type { MockReply } from '../../src/mock/server.js';
import { bare, ctl, fake, git, idle, issue, lines, list, localProject, repoUrl, restartApp, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { slowGit } from '../slow-git.js';
import { TREE_WAIT } from '../helpers.js';

/**
 * Stop of a Jira issue's work, whatever holds it up at that moment: git, the agent, Jira or the git server. It is shown
 * at once, the work ends, and Run (or the next message) goes on from there.
 */
const STOP_MS = 700;
useJiraKit({ agentStopMs: STOP_MS });

const posix = process.platform !== 'win32';
const file = (path: string): MockReply => ({ content: '', toolCall: { name: 'write_file', args: { path, content: `// ${path}\n` } } });
const deaf: MockReply = { content: '', toolCall: { name: 'deaf', args: {} } };
const row = async (key: string) => (await list()).issues.find((i) => i.key === key)!;
const add = async (key: string, title: string) => {
  fake.issues.push(issue(key, title, 'As the title says.'));
  await list(true);
};
const run = (key: string, mode: 'auto' | 'manual', dir?: string) => svc.call('jira.run', { key, source: dir ? { kind: 'local', dir } : { kind: 'git', repo: repoUrl(), target: 'dev' }, mode });
/** the answer to these requests of Jira and the git server does not come before it is let go */
function hold(which: (method: string, url: string) => boolean) {
  let free = () => {};
  const gate = new Promise<void>((r) => (free = r));
  let asked = false;
  fake.hook.route = async (method, url) => {
    if (!which(method, url)) return undefined;
    asked = true;
    await gate;
    return undefined;
  };
  return { waits: () => asked, free: () => { fake.hook.route = undefined; free(); } };
}

describe('Stop of a Jira issue\'s work', () => {
  let slow: ReturnType<typeof slowGit> | undefined;
  before(() => { if (posix) slow = slowGit(); });
  afterEach(() => { slow?.free(); fake.hook.route = undefined; });
  after(() => slow?.close());

  it('Auto, a git command that does not come back while the work tree is made: it ends at once, and Run does the issue', { skip: !posix, timeout: 60_000 }, async () => {
    await add('ABC-1', 'Add a clock');
    ctl.script = (user, step) => (/ABC-1\b/.test(user) && step === 0 ? file('src/clock.js') : undefined);
    slow!.hold('clone');
    await run('ABC-1', 'auto');
    await until(() => slow!.waits(), 20_000, 'the clone');
    const t0 = Date.now();
    assert.deepEqual(await svc.call('jira.stop', { key: 'ABC-1' }), { ok: true });
    const r = await row('ABC-1');
    assert.deepEqual([r.state, r.stopping ?? false, r.detail], r.state === 'running' ? ['running', true, 'stopping …'] : ['paused', false, r.detail]);
    await idle();
    assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
    assert.equal((await row('ABC-1')).state, 'paused', (await row('ABC-1')).detail);
    slow!.free();
    await run('ABC-1', 'auto');
    await settled('ABC-1');
    assert.equal((await row('ABC-1')).state, 'mr', lines((await view('ABC-1')).log).join('\n'));
  });

  it('Auto, an agent that hears nothing any more: "stopping" at once, ended after its time; Run goes on in the same conversation with what it had done', { timeout: 60_000 }, async () => {
    await add('ABC-2', 'Add a flag');
    ctl.script = (user, step) => (/ABC-2\b/.test(user) ? [file('src/flag.js'), deaf][step] : undefined);
    await run('ABC-2', 'auto');
    const sid = await until(async () => (await view('ABC-2')).session, 30_000, 'its conversation');
    await until(async () => JSON.stringify((await session(sid)).turns).includes('build in'), 30_000, 'the command');
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    // Stop in the conversation is the Stop of the issue
    assert.deepEqual(await svc.call('sessions.stop', { id: sid }), { ok: true });
    const [r, l, s] = [await row('ABC-2'), await list(), await session(sid)];
    assert.deepEqual([r.state, r.stopping, r.detail, l.stopping, s.running, s.stopping], ['running', true, 'stopping …', true, true, true]);
    await idle();
    const took = Date.now() - t0;
    assert.ok(took >= STOP_MS - 50 && took < STOP_MS + 4000 + TREE_WAIT, `${took} ms`);
    assert.equal((await row('ABC-2')).state, 'paused');
    ctl.script = (_user, step) => (step === 0 ? file('src/more.js') : undefined);
    await run('ABC-2', 'auto');
    await settled('ABC-2');
    const v = await view('ABC-2');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.equal(v.session, sid);
    const branch = fake.mrs.at(-1)!.source_branch;
    assert.deepEqual(git(bare, 'diff', '--name-only', 'dev', branch).split('\n').sort(), ['src/flag.js', 'src/more.js']);
  });

  it('Auto, the git server does not answer while the merge request is opened: it ends within 5 s, what was pushed stays, and Run opens it', { timeout: 60_000 }, async () => {
    await add('ABC-3', 'Add a log');
    ctl.script = (user, step) => (/ABC-3\b/.test(user) && step === 0 ? file('src/log.js') : undefined);
    const mrs = fake.mrs.length;
    const h = hold((m, u) => m === 'POST' && u.includes('/merge_requests'));
    await run('ABC-3', 'auto');
    await until(() => h.waits(), 30_000, 'the merge request');
    const t0 = Date.now();
    await svc.call('jira.stop', { key: 'ABC-3' });
    assert.equal((await row('ABC-3')).stopping, true);
    await idle();
    assert.ok(Date.now() - t0 < 7000, `${Date.now() - t0} ms`);
    assert.equal((await row('ABC-3')).state, 'paused', (await row('ABC-3')).detail);
    h.free();
    await run('ABC-3', 'auto');
    await settled('ABC-3');
    assert.equal((await row('ABC-3')).state, 'mr', lines((await view('ABC-3')).log).join('\n'));
    assert.equal(fake.mrs.length, mrs + 1);
  });

  it('Run all waiting while Jira does not answer: Stop ends the pass at once, and the list does not wait for Jira either', { timeout: 60_000 }, async () => {
    await add('ABC-4', 'Add a bell');
    const h = hold((_m, u) => u.startsWith('/rest/api/2/search'));
    await svc.call('jira.run', {});
    await until(() => h.waits(), 20_000, 'the question to Jira');
    assert.deepEqual([(await list()).busy, (await list()).running], [true, undefined]);
    const t0 = Date.now();
    await svc.call('jira.stop', {});
    await idle();
    assert.ok((await list()).issues.some((i) => i.key === 'ABC-4'), 'the issues as they were read last');
    assert.ok(Date.now() - t0 < 1500, `${Date.now() - t0} ms`);
    h.free();
  });

  it('Manual, an agent that hears nothing any more: Stop of the issue shows "stopping" until its turn has ended; a message goes on with the work', { timeout: 60_000 }, async () => {
    await add('ABC-5', 'Add a door');
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-5\b/.test(user) ? [file('src/door.js'), deaf][step] : { content: 'here again' });
    await run('ABC-5', 'manual', local);
    const sid = await until(async () => (await view('ABC-5')).session, 30_000, 'its conversation');
    await until(async () => JSON.stringify((await session(sid)).turns).includes('build in'), 30_000, 'the command');
    await new Promise((r) => setTimeout(r, 200));
    await svc.call('jira.stop', { key: 'ABC-5' });
    const r = await row('ABC-5');
    assert.deepEqual([r.state, r.stopping, r.detail], ['running', true, 'stopping …']);
    await settled('ABC-5');
    let s = await session(sid);
    assert.deepEqual([s.running, s.turns[0]!.result?.status], [false, 'stopped'], 'its turn ended before the work did');
    // (what it changed is said with its end or, where git needs longer than Stop waits for it, a little later)
    s = await until(async () => { const x = await session(sid); return x.turns[0]!.result?.comparing ? undefined : x; }, 20_000, 'what it changed');
    assert.deepEqual(s.turns[0]!.result?.files.map((f) => f.path), ['src/door.js']);
    await svc.call('sessions.send', { id: sid, text: 'go on' });
    const s2 = await until(async () => { const x = await session(sid); return x.turns.length > 1 && !x.running ? x : undefined; }, 30_000, 'the next turn');
    assert.deepEqual([s2.turns[1]!.text, s2.turns[1]!.answer], ['go on', 'here again']);
    assert.equal((await view('ABC-5')).manual, true, 'the work is with the person again');
  });

  it('Manual, written in it after the app opened again, and git does not come back while its work tree is made ready: what goes on is shown, Stop ends it and the message is in the box again; sent again, it is said once', { skip: !posix, timeout: 90_000 }, async () => {
    await add('ABC-6', 'Add a lamp');
    ctl.script = (user) => ({ content: `heard: ${user.split('\n').at(-1)}` });
    await run('ABC-6', 'manual');
    const sid = await until(async () => (await view('ABC-6')).session, 30_000, 'its conversation');
    await until(async () => { const x = await session(sid); return x.turns.length === 1 && !x.running; }, 30_000, 'its first turn');
    await restartApp();
    await list(true);
    slow!.hold('fetch');
    assert.deepEqual(await svc.call('sessions.send', { id: sid, text: 'make it blue' }), { queued: true, next: false });
    await until(() => slow!.waits(), 20_000, 'git');
    let s = await session(sid);
    assert.deepEqual([s.running, s.doing, s.stopping, s.pending], [false, 'Getting the work tree ready', undefined, ['make it blue']]);
    const t0 = Date.now();
    assert.deepEqual(await svc.call('sessions.stop', { id: sid }), { ok: true });
    assert.deepEqual([(await session(sid)).pending, (await session(sid)).unsent], [undefined, 'make it blue']);
    // written after Stop: that is meant to be sent – once the stopped work has ended
    assert.deepEqual(await svc.call('sessions.send', { id: sid, text: 'make it red' }), { queued: true, next: false });
    slow!.free();
    s = await until(async () => { const x = await session(sid); return x.turns.length === 2 && !x.running ? x : undefined; }, 30_000, 'the message');
    assert.ok(Date.now() - t0 < 15_000, `${Date.now() - t0} ms`);
    assert.deepEqual([s.turns[1]!.text, s.turns[1]!.answer, s.pending, s.unsent], ['make it red', 'heard: make it red', undefined, 'make it blue']);
    assert.deepEqual(await svc.call('sessions.takeUnsent', { id: sid }), { text: 'make it blue' });
    // (the person takes it out of the box)
    await svc.call('sessions.box', { id: sid, text: '' });
    // stopped with nothing after it: nothing is sent, and the work rests
    await restartApp();
    slow!.hold('fetch');
    await svc.call('sessions.send', { id: sid, text: 'make it green' });
    await until(() => slow!.waits(), 20_000, 'git');
    await svc.call('sessions.stop', { id: sid });
    s = await until(async () => { const x = await session(sid); return !x.doing ? x : undefined; }, 3000, 'the end of the stopped work');
    assert.deepEqual([s.turns.length, s.running, s.unsent, s.stopping], [2, false, 'make it green', undefined]);
    // (the app was opened anew: Jira's list follows)
    await until(async () => (await row('ABC-6'))?.state === 'paused' || undefined, 10_000, 'its row');
  });
});
