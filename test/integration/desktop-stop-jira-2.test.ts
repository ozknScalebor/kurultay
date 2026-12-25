import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { MockReply } from '../../src/mock/server.js';
import { bare, ctl, fake, git, idle, issue, lines, list, localProject, repoUrl, restartApp, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { slowGit } from '../slow-git.js';

/**
 * Stop of a Jira issue's work, and what is left when it was stopped or cut off: the next Run goes on, the person's
 * folder is whole, and the screens show the work and its Stop also while Jira does not answer.
 */
const STOP_MS = 700;
useJiraKit({ agentStopMs: STOP_MS });

const posix = process.platform !== 'win32';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const file = (path: string): MockReply => ({ content: '', toolCall: { name: 'write_file', args: { path, content: `// ${path}\n` } } });
const row = async (key: string) => (await list()).issues.find((i) => i.key === key)!;
const add = async (key: string, title: string) => {
  fake.issues.push(issue(key, title, 'As the title says.'));
  await list(true);
};
type Turns = { turns: Array<{ result?: { status: string; error?: string; comparing?: boolean } }> };

describe('Stop of a Jira issue\'s work: what comes after it', () => {
  let slow: ReturnType<typeof slowGit> | undefined;
  before(() => { if (posix) slow = slowGit(); });
  afterEach(() => { slow?.free(); fake.hook.route = undefined; });
  after(() => slow?.close());

  it('Jira does not answer any more and the list is minutes old: Run all waiting and Run of an issue are shown at once, with their Stop', { timeout: 60_000 }, async () => {
    await add('ABC-1', 'Add a bell');
    await view('ABC-1');
    // (as if it had been read some minutes ago)
    const old = () => Object.assign(svc, { jiraFetchedAt: Date.now() - 300_000, jiraListedAt: Date.now() - 300_000 });
    old();
    await wait(1600);
    let free = () => {};
    const gate = new Promise<void>((r) => (free = r));
    let asked = 0;
    fake.hook.route = async (_m, url) => { if (url.startsWith('/rest/')) { asked++; await gate; } return undefined; };
    const quick = async <T>(p: Promise<T>, ms = 700) => { const t0 = Date.now(); const r = await p; assert.ok(Date.now() - t0 < ms, `${Date.now() - t0} ms`); return r; };
    await svc.call('jira.run', {});
    let l = await quick(list());
    assert.deepEqual([l.busy, l.issues.some((i) => i.key === 'ABC-1')], [true, true]);
    await until(() => asked > 0, 10_000, 'Jira asked');
    await svc.call('jira.stop', {});
    l = await quick(list());
    assert.ok(!l.busy || l.stopping);
    await idle();
    old();
    await svc.call('jira.run', { key: 'ABC-1', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'manual' });
    assert.equal((await quick(view('ABC-1'))).row.state, 'running');
    await svc.call('jira.stop', { key: 'ABC-1' });
    const v = await quick(view('ABC-1'));
    assert.ok(v.row.state !== 'running' || v.row.stopping);
    // nothing runs: the list waits a second for what is new, and is drawn again when it comes
    await settled('ABC-1');
    old();
    const changes: string[] = [];
    const on = (c: { topic: string }) => void changes.push(c.topic);
    svc.on('change', on);
    fake.issues.push(issue('ABC-2', 'Add a door', 'As the title says.'));
    l = await quick(list(), 2500);
    assert.equal(l.issues.some((i) => i.key === 'ABC-2'), false);
    changes.length = 0;
    free();
    await until(() => changes.includes('jira'), 10_000, 'the news');
    svc.off('change', on);
    assert.ok((await list()).issues.some((i) => i.key === 'ABC-2'));
  });

  it('In project, git does not come back while the folder is brought to the issue\'s branch: Stop ends the turn, the folder stays as it is, and the next message goes on', { skip: !posix, timeout: 90_000 }, async () => {
    await add('ABC-3', 'Add a gauge');
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-3: /.test(user) && step === 0 ? file('src/gauge.js') : { content: `heard: ${user.split('\n').at(-1)}` });
    await svc.call('jira.run', { key: 'ABC-3', source: { kind: 'local', dir: local, inPlace: true }, mode: 'manual' });
    const sid = await until(async () => (await view('ABC-3')).session, 30_000, 'its conversation');
    await until(async () => { const x = await session(sid); return x.turns.length === 1 && !x.running; }, 30_000, 'its first turn');
    await svc.call('git.branch', { project: local, name: 'kurultay/ABC-3', session: sid });
    git(local, 'checkout', '-q', 'dev');
    slow!.hold('for-each-ref');
    await svc.call('sessions.send', { id: sid, text: 'make it blue' });
    await until(() => slow!.waits(), 20_000, 'git');
    await wait(300);
    const t0 = Date.now();
    await svc.call('sessions.stop', { id: sid });
    let s = await until(async () => { const x = await session(sid); return x.running ? undefined : x; }, 10_000, 'the end of the turn');
    assert.ok(Date.now() - t0 < STOP_MS + 1500, `${Date.now() - t0} ms`);
    assert.equal(s.turns.at(-1)!.result?.status, 'stopped');
    slow!.free();
    await wait(1000);
    assert.equal(git(local, 'symbolic-ref', '--short', 'HEAD'), 'dev', 'not switched after the stop');
    await svc.call('sessions.send', { id: sid, text: 'make it red' });
    s = await until(async () => { const x = await session(sid); return x.turns.length === 3 && !x.running ? x : undefined; }, 30_000, 'the next turn');
    assert.equal(s.turns[2]!.answer, 'heard: make it red');
    assert.equal(git(local, 'symbolic-ref', '--short', 'HEAD'), 'kurultay/ABC-3');
  });

  it('Auto: Stop, Run, and Stop again while the first turn is still compared: both end, both say so, and Run does the issue', { skip: !posix, timeout: 90_000 }, async () => {
    await add('ABC-4', 'Add a horn');
    let open = () => {};
    const gate = new Promise<void>((r) => (open = r));
    ctl.script = (user, step) => (/ABC-4\b/.test(user) ? [file('src/horn.js'), { content: 'one', after: gate } as MockReply][step] : undefined);
    const run = () => svc.call('jira.run', { key: 'ABC-4', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto' });
    await run();
    const sid = await until(async () => (await view('ABC-4')).session, 30_000, 'its conversation');
    await until(async () => JSON.stringify((await session(sid)).turns).includes('horn.js'), 30_000, 'the file');
    slow!.hold('write-tree');
    await svc.call('jira.stop', { key: 'ABC-4' });
    await idle();
    await run();
    await until(async () => (await session(sid)).turns.length === 2, 30_000, 'the second turn');
    await wait(500);
    const t0 = Date.now();
    await svc.call('jira.stop', { key: 'ABC-4' });
    await idle();
    assert.ok(Date.now() - t0 < STOP_MS + 3000, `${Date.now() - t0} ms`);
    let s = (await session(sid)) as unknown as Turns;
    assert.deepEqual(s.turns.map((t) => [t.result?.status, t.result?.error, t.result?.comparing]), [['stopped', 'stopped by you', true], ['stopped', 'stopped by you', undefined]]);
    slow!.free();
    s = await until(async () => { const x = (await session(sid)) as unknown as Turns; return x.turns[0]!.result?.comparing ? undefined : x; }, 20_000, 'the comparison');
    open();
    ctl.script = (user, step) => (/ABC-4\b/.test(user) && step === 0 ? file('src/horn2.js') : undefined);
    await run();
    await settled('ABC-4');
    assert.equal((await row('ABC-4')).state, 'mr', lines((await view('ABC-4')).log).join('\n'));
  });

  it('the push reached the server and its answer did not come before Stop: Run goes on and pushes what is new', { skip: !posix, timeout: 90_000 }, async () => {
    await add('ABC-5', 'Add a clock');
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-5\b/.test(user) && step === 0 ? file('src/clock.js') : undefined);
    const hook = join(bare, 'hooks', 'post-receive');
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\nsleep 30\n', { mode: 0o755 });
    const run = () => svc.call('jira.run', { key: 'ABC-5', source: { kind: 'local', dir: local }, mode: 'auto' });
    await run();
    await until(() => git(bare, 'branch', '--list', 'kurultay/ABC-5'), 30_000, 'the push');
    const t0 = Date.now();
    await svc.call('jira.stop', { key: 'ABC-5' });
    await idle();
    assert.ok(Date.now() - t0 < 9000, `${Date.now() - t0} ms`);
    writeFileSync(hook, '#!/bin/sh\n', { mode: 0o755 });
    // the agent goes on and commits something more
    ctl.script = (user, step) => (step === 0 ? file('src/clock2.js') : undefined);
    await run();
    await settled('ABC-5');
    assert.equal((await row('ABC-5')).state, 'mr', lines((await view('ABC-5')).log).join('\n'));
    assert.deepEqual(git(bare, 'diff', '--name-only', 'dev...kurultay/ABC-5').split('\n'), ['src/clock.js', 'src/clock2.js']);
  });

  it('In project, Stop while git makes the issue\'s branch: git comes to its end, and the next Run knows where the branch came from – the merge request goes there', { skip: !posix, timeout: 90_000 }, async () => {
    await add('ABC-8', 'Add a dial');
    const local = localProject(bare);
    assert.equal(git(local, 'symbolic-ref', '--short', 'HEAD'), 'dev');
    ctl.script = (user, step) => (/ABC-8\b/.test(user) && step === 0 ? file('src/dial.js') : undefined);
    const [hook, ran] = [join(local, '.git', 'hooks', 'post-checkout'), join(local, '.git', 'hook-ran')];
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, `#!/bin/sh\n: > '${ran}'\nsleep 6\n`, { mode: 0o755 });
    const run = () => svc.call('jira.run', { key: 'ABC-8', source: { kind: 'local', dir: local, inPlace: true }, mode: 'auto' });
    await run();
    await until(() => existsSync(ran), 20_000, 'the checkout');
    const t0 = Date.now();
    await svc.call('jira.stop', { key: 'ABC-8' });
    await settled('ABC-8');
    assert.ok(Date.now() - t0 < 7000, `${Date.now() - t0} ms`);
    rmSync(hook);
    await run();
    await settled('ABC-8');
    assert.equal((await row('ABC-8')).state, 'mr', lines((await view('ABC-8')).log).join('\n'));
    assert.equal(fake.mrs.at(-1)!.target_branch, 'dev');
  });

  it('git hangs while the issue\'s work tree is made: Stop does not wait for it', { skip: !posix, timeout: 60_000 }, async () => {
    await add('ABC-9', 'Add a knob');
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-9\b/.test(user) && step === 0 ? file('src/knob.js') : undefined);
    const run = () => svc.call('jira.run', { key: 'ABC-9', source: { kind: 'local', dir: local }, mode: 'auto' });
    slow!.hold('worktree');
    await run();
    await until(() => slow!.waits(), 20_000, 'git');
    const t0 = Date.now();
    await svc.call('jira.stop', { key: 'ABC-9' });
    await settled('ABC-9');
    assert.ok(Date.now() - t0 < 10_000, `${Date.now() - t0} ms`);
    slow!.free();
    await run();
    await settled('ABC-9');
    assert.equal((await row('ABC-9')).state, 'mr', lines((await view('ABC-9')).log).join('\n'));
  });

  it('what is left of a work tree that was cut off in its making does not stand in the way of Run', { timeout: 60_000 }, async () => {
    await add('ABC-6', 'Add a lamp');
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-6\b/.test(user) && step === 0 ? file('src/lamp.js') : undefined);
    const run = () => svc.call('jira.run', { key: 'ABC-6', source: { kind: 'local', dir: local }, mode: 'manual' });
    await run();
    await until(async () => (await view('ABC-6')).session, 30_000, 'its conversation');
    const tree = ((await view('ABC-6')) as unknown as { folder: { path: string } }).folder.path;
    await until(async () => { const x = await session((await view('ABC-6')).session!); return x.turns.length === 1 && !x.running; }, 30_000, 'its first turn');
    await svc.call('jira.clean', { key: 'ABC-6' });
    assert.equal(existsSync(tree), false);
    // some files, no .git: as git leaves it when it is ended hard
    mkdirSync(join(tree, 'src'), { recursive: true });
    writeFileSync(join(tree, 'src', 'half.js'), '');
    await restartApp();
    await list(true);
    await run();
    await until(async () => existsSync(join(tree, 'package.json')) || existsSync(join(tree, 'DEV.md')), 30_000, 'the work tree');
    await until(async () => (await row('ABC-6')).state !== 'running', 30_000, 'ready');
    assert.equal(existsSync(join(tree, 'src', 'half.js')), false);
    assert.notEqual(readFileSync(join(tree, '.git'), 'utf8'), '');
  });

  it('the app closes while a message waits for the issue\'s work tree: no turn starts any more, and the message is in the box when it opens', { skip: !posix, timeout: 90_000 }, async () => {
    await add('ABC-7', 'Add a flag');
    ctl.script = (user) => ({ content: `heard: ${user.split('\n').at(-1)}` });
    await svc.call('jira.run', { key: 'ABC-7', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'manual' });
    const sid = await until(async () => (await view('ABC-7')).session, 30_000, 'its conversation');
    await until(async () => { const x = await session(sid); return x.turns.length === 1 && !x.running; }, 30_000, 'its first turn');
    await restartApp();
    await list(true);
    slow!.hold('fetch');
    await svc.call('sessions.send', { id: sid, text: 'make it blue' });
    await until(() => slow!.waits(), 20_000, 'git');
    const app = svc as unknown as { turn: (...a: unknown[]) => unknown };
    let turns = 0;
    const was = app.turn.bind(svc);
    app.turn = (...a) => { turns++; return was(...a); };
    await restartApp();
    await wait(500);
    slow!.free();
    assert.equal(turns, 0);
    const s = await session(sid);
    assert.deepEqual([s.turns.length, s.running, s.unsent], [1, false, 'make it blue']);
  });
});
