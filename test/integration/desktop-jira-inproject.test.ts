import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, gitOf, issue, lines, localProject, prompts, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';

/**
 * Local work "In project": the work is done in the person's folder itself – the project their IDE has open sees it
 * as it is done – instead of a work tree beside it. What the folder, its branch and their own changes come to; what
 * is committed and pushed; one issue at a time in a folder; the Work tree / Folder the issue's screen opens.
 */

useJiraKit();

const write = (path: string, content: string) => ({ content: '', toolCall: { name: 'write_file', args: { path, content } } });
const inProject = (dir: string) => ({ kind: 'local', dir, inPlace: true });
/** the person's own changes, not committed, as localProject made them */
const theirs = (dir: string) => git(dir, 'status', '--porcelain', '--', 'DEV.md', 'mine.txt').split('\n').map((l) => l.trim()).sort();
type Folder = { path: string; kind: string } | undefined;
const folderOf = async (key: string) => ((await view(key)) as unknown as { folder?: Folder }).folder;
const turnsDone = (sid: string, n: number) => until(async () => {
  const x = await session(sid);
  return !x.running && x.turns.length === n && x.turns[n - 1].result ? x : undefined;
}, 60_000, `turn ${n}`);

describe('Jira, Local – In project: the work in the person\'s folder itself', () => {
  it('Auto: the branch is made in the folder from its branch; only the work\'s file is committed and pushed, the merge request to that branch; the folder stays on the branch with the person\'s own changes, no work tree, nothing of Kurultay in it', async () => {
    fake.issues.push(issue('ABC-60', 'Add a gauge', 'Write src/gauge.js.'));
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-60: Add a gauge/.test(user) && step === 0 ? write('src/gauge.js', 'export const gauge = 1;\n') : undefined);
    await svc.call('jira.run', { key: 'ABC-60', source: inProject(local), mode: 'auto' });
    await settled('ABC-60');
    const v = await view('ABC-60');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.ok(lines(v.log).some((l) => /in your folder itself \(In project\)/.test(l)), lines(v.log).join('\n'));
    // the folder: on the issue's branch, the work in it, the person's changes still there and not committed
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'kurultay/ABC-60');
    assert.equal(readFileSync(join(local, 'src', 'gauge.js'), 'utf8'), 'export const gauge = 1;\n');
    assert.deepEqual(theirs(local), ['?? mine.txt', 'M DEV.md']);
    assert.equal(readFileSync(join(local, 'DEV.md'), 'utf8').replace(/\r\n/g, '\n'), 'dev – my own unfinished words\n');
    // …and the log says whose they are: nothing a build or a test left there
    assert.deepEqual(lines(v.log).map((l) => l.trim()).filter((l) => /^not committed/.test(l)), ['not committed – changed before this run began, they stay in your folder: DEV.md, mine.txt'], lines(v.log).join('\n'));
    // the server: the branch from dev with the work's file only; the merge request to dev
    assert.deepEqual(git(bare, 'diff', '--name-only', 'dev...kurultay/ABC-60').split('\n'), ['src/gauge.js']);
    assert.match(git(bare, 'log', '-1', '--format=%B', 'kurultay/ABC-60'), /^Refs: ABC-60$/m);
    assert.equal(fake.mrs.find((m) => m.source_branch === 'kurultay/ABC-60')?.target_branch, 'dev');
    // no work tree, nothing of Kurultay in the folder
    assert.equal(git(local, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);
    assert.ok(!existsSync(join(local, '.kurultay')), 'Kurultay\'s state is not in the person\'s folder');
    // the issue's screen opens the folder itself, and has no local copy to clean
    assert.deepEqual(await folderOf('ABC-60'), { path: local, kind: 'project' });
    assert.equal(v.local, undefined);
  });

  it('Manual: the folder stays on its branch while the work is done in it (the IDE sees it); the panel lists the work\'s and the person\'s changes, the ticked ones are committed on the branch the window makes then', async () => {
    fake.issues.push(issue('ABC-61', 'Add a dial', 'Write src/dial.js.'));
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-61: Add a dial/.test(user) ? (step === 0 ? write('src/dial.js', 'export const dial = 2;\n') : { content: 'Written.' }) : undefined);
    await svc.call('jira.run', { key: 'ABC-61', source: inProject(local), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-61')).session, 60_000, 'the conversation');
    await turnsDone(sid, 1);
    const s = await session(sid);
    assert.deepEqual([s.project, s.tree], [local, undefined], 'the conversation works in the folder itself');
    assert.deepEqual(lines(s.turns[0].log).filter((l) => /changed in/.test(l)), ['1 file changed in your folder – Discard puts it back src/dial.js +1/-0']);
    // while it is worked on: in the folder, on dev – no branch yet
    assert.equal(readFileSync(join(local, 'src', 'dial.js'), 'utf8'), 'export const dial = 2;\n');
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
    assert.equal(git(local, 'for-each-ref', 'refs/heads/kurultay/ABC-61'), '');
    const panel = await gitOf('ABC-61');
    assert.deepEqual((await panel.status()).files.map((f) => f.path).sort(), ['DEV.md', 'mine.txt', 'src/dial.js'], 'the person\'s own changes are listed too – to leave out');
    const asked = await panel.commit(['src/dial.js'], 'feat: add a dial');
    assert.deepEqual([asked.ok, asked.ask?.title, asked.ask?.on, asked.ask?.name], [false, 'Commit 1 file: on which branch?', 'dev', 'kurultay/ABC-61']);
    assert.equal((await panel.commit(['src/dial.js'], 'feat: add a dial', { name: 'kurultay/ABC-61' })).ok, true);
    assert.equal((await panel.request()).ok, true);
    const v = await view('ABC-61');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.match(lines(v.log).join('\n'), /committed in your folder 1 time/);
    assert.doesNotMatch(lines(v.log).join('\n'), /in the work tree/);
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'kurultay/ABC-61', 'the branch is made in the folder, which stays on it');
    assert.deepEqual(git(bare, 'diff', '--name-only', 'dev...kurultay/ABC-61').split('\n'), ['src/dial.js']);
    assert.deepEqual(theirs(local), ['?? mine.txt', 'M DEV.md'], 'what was left out stays, not committed');
    assert.equal(fake.mrs.find((m) => m.source_branch === 'kurultay/ABC-61')?.target_branch, 'dev');
  });

  it('one issue at a time in a folder: a second In project issue is refused while the first is worked on – in a work tree it may run; a folder on no branch does not start', async () => {
    fake.issues.push(issue('ABC-62', 'First', 'Write one.txt.'), issue('ABC-63', 'Second', 'Write two.txt.'), issue('ABC-64', 'Third', 'Write three.txt.'));
    const local = localProject(bare);
    ctl.script = (user, step) => {
      const k = /ABC-6[234]/.exec(user)?.[0];
      return k && step === 0 ? write(`${k}.txt`, `${k}\n`) : k && step === 1 ? { content: 'Done.' } : undefined;
    };
    await svc.call('jira.run', { key: 'ABC-62', source: inProject(local), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-62')).session, 60_000, 'the conversation');
    await turnsDone(sid, 1);
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-63', source: inProject(local), mode: 'manual' }), /ABC-62 is worked on in .* itself \(In project\) now – one issue at a time in a folder/);
    // the same folder in a work tree: beside it
    await svc.call('jira.run', { key: 'ABC-64', source: { kind: 'local', dir: local }, mode: 'manual' });
    const sid4 = await until(async () => (await view('ABC-64')).session, 60_000, 'the work tree\'s conversation');
    await turnsDone(sid4, 1);
    const tree = (await session(sid4)).project;
    assert.notEqual(tree, local);
    assert.ok(existsSync(join(tree, 'ABC-64.txt')) && !existsSync(join(local, 'ABC-64.txt')), 'the work tree\'s work is not in the folder');
    assert.ok(existsSync(join(local, 'ABC-62.txt')) && !existsSync(join(tree, 'ABC-62.txt')), 'and the folder\'s is not in the work tree');
    // the issue's screen opens each where its work is
    assert.deepEqual(await folderOf('ABC-64'), { path: tree, kind: 'tree' });
    assert.deepEqual(await folderOf('ABC-62'), { path: local, kind: 'project' });
    await svc.call('jira.stop', { key: 'ABC-62' });
    await svc.call('jira.stop', { key: 'ABC-64' });
    await settled('ABC-62');
    await settled('ABC-64');
    // a folder on no branch: In project does not start, and says why
    const other = localProject(bare);
    git(other, 'checkout', '-q', '--detach');
    fake.issues.push(issue('ABC-65', 'Fourth', 'Write four.txt.'));
    await svc.call('jira.run', { key: 'ABC-65', source: inProject(other), mode: 'auto' });
    await settled('ABC-65');
    const v = await view('ABC-65');
    assert.equal(v.row.state, 'failed');
    assert.match(v.row.detail, /is not on a branch \(detached HEAD\)/);
    assert.equal(git(other, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'not touched');
  });

  it('the folder on another branch meanwhile, a paused Manual issue: its screen shows the issue\'s branch, not the other work\'s; writing in it goes on on the issue\'s branch, and the agent is told', async () => {
    fake.issues.push(issue('ABC-66', 'Paused one', 'Write src/p.js.'));
    const local = localProject(bare);
    const on: string[] = [];
    ctl.script = (user, step) => {
      if (/go on please|and once more/.test(user)) on.push(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'));
      return /ABC-66: Paused one/.test(user) && step === 0 ? write('src/p.js', 'export const p = 1;\n') : { content: 'Done.' };
    };
    await svc.call('jira.run', { key: 'ABC-66', source: inProject(local), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-66')).session, 60_000, 'the conversation');
    await turnsDone(sid, 1);
    await svc.call('jira.stop', { key: 'ABC-66' });
    await settled('ABC-66');
    assert.equal((await view('ABC-66')).row.state, 'paused');
    type Look = { branch?: string; files: unknown[]; commits: Array<{ subject: string }>; upstream?: string; away?: { on: string; lost?: boolean } };
    const look = async (issueKey?: string) => (await svc.call('git.status', { project: local, ...(issueKey ? { issue: issueKey } : {}) })) as Look;
    const workBranch = async () => ((await view('ABC-66')) as unknown as { workBranch?: string }).workBranch;
    assert.equal((await look('ABC-66')).away, undefined, 'on its branch: the folder as it is');
    // the person's other work in the same folder
    git(local, 'checkout', '-q', '-b', 'feature/other');
    git(local, 'commit', '-q', '--allow-empty', '-m', 'other work');
    const st = await look('ABC-66');
    assert.deepEqual([st.branch, st.away, st.files, st.upstream], ['dev', { on: 'feature/other' }, [], 'origin/dev']);
    assert.ok(st.commits.length && !st.commits.some((c) => c.subject === 'other work'), JSON.stringify(st.commits));
    assert.equal(await workBranch(), 'dev');
    // the project itself: as ever
    assert.equal((await look()).branch, 'feature/other');
    // written in while it is paused: on the issue's branch
    await svc.call('sessions.send', { id: sid, text: 'go on please' });
    await turnsDone(sid, 2);
    assert.deepEqual(on, ['dev']);
    const told = () => prompts.at(-1)!;
    assert.match(told(), /Meanwhile this folder was on the branch feature\/other, .*It is on dev again, where ABC-66 is worked on\./);
    // the same while it is open with the person
    git(local, 'checkout', '-q', 'feature/other');
    assert.deepEqual((await look('ABC-66')).away, { on: 'feature/other' });
    for (const method of ['git.commit', 'git.push', 'git.request', 'git.where']) await assert.rejects(async () => (await gitOf('ABC-66')).call(method, { message: 'feat: p' }), /your folder is on feature\/other now – ABC-66 is worked on on dev: switch the folder to it first/, method);
    await svc.call('sessions.send', { id: sid, text: 'and once more' });
    await turnsDone(sid, 3);
    assert.deepEqual(on, ['dev', 'dev']);
    assert.match(told(), /It is on dev again/);
    assert.ok(lines((await session(sid)).turns[2].log).some((l) => /your folder was on feature\/other – switched to dev, where ABC-66 is worked on/.test(l)));
    // a branch the person makes beside the issue is its branch from then on
    await svc.call('git.branch', { project: local, name: 'mine/abc-66', issue: 'ABC-66' });
    await svc.call('jira.stop', { key: 'ABC-66' });
    await settled('ABC-66');
    git(local, 'checkout', '-q', 'feature/other');
    assert.equal((await look('ABC-66')).branch, 'mine/abc-66');
    await svc.call('sessions.send', { id: sid, text: 'go on please' });
    await turnsDone(sid, 4);
    assert.equal(on.at(-1), 'mine/abc-66');
    // git refuses when a change of the person's would be lost: the turn says so, nothing is switched
    git(local, 'stash', '-u');
    git(local, 'checkout', '-q', 'feature/other');
    git(local, 'rm', '-q', 'DEV.md');
    git(local, 'commit', '-q', '-m', 'no DEV.md');
    writeFileSync(join(local, 'DEV.md'), 'not committed\n');
    await svc.call('sessions.send', { id: sid, text: 'go on please' });
    const v = await until(async () => { const x = await session(sid); return !x.running && x.turns.length === 5 && x.turns[4].result ? x : undefined; }, 60_000, 'turn 5');
    assert.equal(v.turns[4].result?.status, 'failed');
    assert.match(v.turns[4].result?.error ?? '', /could not switch to mine\/abc-66/);
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/other');
    assert.equal((await look('ABC-66')).branch, 'mine/abc-66', 'still the issue\'s');
    await svc.call('jira.stop', { key: 'ABC-66' });
    await settled('ABC-66');
  });

  it('git refuses to make the issue\'s branch, and it is run again from another one: its merge request goes to that one', async () => {
    fake.issues.push(issue('ABC-68', 'Second try', 'Write src/t.js.'));
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-68: Second try/.test(user) && step === 0 ? write('src/t.js', 'export const t = 1;\n') : undefined);
    const run = async () => {
      await svc.call('jira.run', { key: 'ABC-68', source: inProject(local), mode: 'auto' });
      await settled('ABC-68');
      return view('ABC-68');
    };
    // (another git at work there: an IDE)
    const lock = join(local, '.git', 'index.lock');
    writeFileSync(lock, '');
    const refused = await run();
    assert.match(lines(refused.log).join('\n'), /could not make the branch kurultay\/ABC-68/);
    rmSync(lock);
    git(local, 'checkout', '-q', '--', '.');
    git(local, 'checkout', '-q', 'main');
    const v = await run();
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.equal(fake.mrs.find((m) => m.source_branch === 'kurultay/ABC-68')?.target_branch, 'main');
  });

  it('a hook of the person\'s fails when the issue\'s branch is made: git is on it all the same, and its merge request goes to the branch the work started from', async () => {
    fake.issues.push(issue('ABC-69', 'Behind a hook', 'Write src/h.js.'));
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-69: Behind a hook/.test(user) && step === 0 ? write('src/h.js', 'export const h = 1;\n') : undefined);
    const run = async () => {
      await svc.call('jira.run', { key: 'ABC-69', source: inProject(local), mode: 'auto' });
      await settled('ABC-69');
      return view('ABC-69');
    };
    const hook = join(local, '.git', 'hooks', 'post-checkout');
    mkdirSync(join(hook, '..'), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    assert.match(lines((await run()).log).join('\n'), /could not make the branch kurultay\/ABC-69/);
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'kurultay/ABC-69');
    rmSync(hook);
    const v = await run();
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.equal(fake.mrs.find((m) => m.source_branch === 'kurultay/ABC-69')?.target_branch, 'dev');
  });

  it('after its merge request, the folder on another branch: the issue\'s own branch with its commits; deleted from the folder, that is said', async () => {
    fake.issues.push(issue('ABC-67', 'Own branch', 'Write src/o.js.'));
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-67: Own branch/.test(user) && step === 0 ? write('src/o.js', 'export const o = 1;\n') : undefined);
    await svc.call('jira.run', { key: 'ABC-67', source: inProject(local), mode: 'auto' });
    await settled('ABC-67');
    assert.equal((await view('ABC-67')).row.state, 'mr');
    git(local, 'stash', '-u');
    git(local, 'checkout', '-q', 'dev');
    const look = async () => (await svc.call('git.status', { project: local, issue: 'ABC-67' })) as { branch?: string; ahead: number; commits: Array<{ subject: string }>; away?: { on: string; lost?: boolean } };
    const st = await look();
    assert.deepEqual([st.branch, st.away], ['kurultay/ABC-67', { on: 'dev' }]);
    assert.equal(st.commits[0].subject, git(local, 'log', '-1', '--format=%s', 'kurultay/ABC-67'));
    git(local, 'branch', '-D', 'kurultay/ABC-67');
    const gone = await look();
    assert.deepEqual([gone.branch, gone.away, gone.commits], ['kurultay/ABC-67', { on: 'dev', lost: true }, []]);
  });
});
