import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, issue, lines, localProject, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';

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

  it('Manual: the folder stays on its branch while the work is done in it (the IDE sees it); Create merge request lists the work\'s and the person\'s changes, commits the checked ones on the branch it makes then', async () => {
    fake.issues.push(issue('ABC-61', 'Add a dial', 'Write src/dial.js.'));
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-61: Add a dial/.test(user) ? (step === 0 ? write('src/dial.js', 'export const dial = 2;\n') : { content: 'Written.' }) : undefined);
    await svc.call('jira.run', { key: 'ABC-61', source: inProject(local), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-61')).session, 60_000, 'the conversation');
    await turnsDone(sid, 1);
    assert.equal((await session(sid)).project, local, 'the conversation works in the folder itself');
    // while it is worked on: in the folder, on dev – no branch yet
    assert.equal(readFileSync(join(local, 'src', 'dial.js'), 'utf8'), 'export const dial = 2;\n');
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
    assert.equal(git(local, 'for-each-ref', 'refs/heads/kurultay/ABC-61'), '');
    const info = (await svc.call('jira.finishInfo', { key: 'ABC-61' })) as { branch: string; pushed: boolean; files: Array<{ path: string }> };
    assert.deepEqual([info.branch, info.pushed], ['kurultay/ABC-61', false]);
    assert.deepEqual(info.files.map((f) => f.path).sort(), ['DEV.md', 'mine.txt', 'src/dial.js'], 'the person\'s own changes are listed too – to leave out');
    await svc.call('jira.finish', { key: 'ABC-61', files: ['src/dial.js'] });
    await settled('ABC-61');
    const v = await view('ABC-61');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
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
});
