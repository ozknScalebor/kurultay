import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, issue, lines, localProject, repoUrl, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { conversationOf, finishInfo, fromServer, panel, say, turnsDone, write } from './jira-scenario-kit.js';

/**
 * Manual, Create merge request – where the work goes. A work tree is made from a branch of the server (the target);
 * the work can go to a branch of its own with a merge request into the target (the default), or straight to the
 * target: no branch of its own, no merge request. The developer's commits in the Git panel are made in the work tree
 * (on the commit it was made from); they go to the branch chosen at Create merge request.
 */

useJiraKit();

/** a branch of the server to work from (each test its own: what is pushed to it is that test's alone) */
function targetBranch(name: string): string {
  git(bare, 'branch', name, 'main');
  return name;
}
const serverHas = (ref: string) => git(bare, 'branch', '--list', ref).length > 0;
const branchesOnServer = () => git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
/** commit subjects of the target on the server since the work started (newest first) */
const newOn = (target: string, since: string) => git(bare, 'log', '--format=%s', `${since}..${target}`).split('\n').filter(Boolean);
const tip = (ref: string) => git(bare, 'rev-parse', ref);

async function manualWork(key: string, target: string, files: Array<[string, string]>) {
  fake.issues.push(issue(key, `Work of ${key}`, `Write ${files.map(([f]) => f).join(' and ')}.`));
  ctl.script = (user, step) => (new RegExp(`${key}: Work of ${key}`).test(user) ? files.map(([f, c]) => write(f, c))[step] ?? say('Written.') : undefined);
  await svc.call('jira.run', { key, source: fromServer(repoUrl(), target), mode: 'manual' });
  const sid = await conversationOf(key);
  const s = await turnsDone(sid, 1);
  const tree = s.project;
  git(tree, 'config', 'user.name', 'Dev');
  git(tree, 'config', 'user.email', 'dev@example.com');
  return { sid, tree };
}

describe('Jira Manual, Create merge request: where the work goes', () => {
  it('a commit in the Git panel is made in the work tree – on no branch, nothing pushed; Create merge request puts it on the branch chosen there', async () => {
    const target = targetBranch('rel-a');
    const start = tip(target);
    const { tree } = await manualWork('ABC-90', target, [['src/a.js', 'export const A = 1;\n']]);
    await svc.call('git.stage', { project: tree, paths: ['src/a.js'] });
    assert.equal(((await svc.call('git.commit', { project: tree, message: 'feat: add A' })) as { ok: boolean }).ok, true);
    // where the commit went: the work tree's own HEAD (on no branch – the planned branch is made at Create merge request)
    assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'on no branch');
    assert.equal(git(tree, 'log', '-1', '--format=%s'), 'feat: add A');
    assert.equal((await panel(tree)).branch, undefined);
    assert.equal(tip(target), start, 'nothing is pushed by a commit');
    assert.ok(!branchesOnServer().some((b) => b.includes('ABC-90')), 'no branch on the server yet');
    const info = await finishInfo('ABC-90');
    assert.deepEqual([info.ahead, info.branch, info.target, info.direct], [1, 'kurultay/ABC-90', target, { can: true }]);
    await svc.call('jira.finish', { key: 'ABC-90', branch: 'feature/ABC-90-a', files: [] });
    await settled('ABC-90');
    const v = await view('ABC-90');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.deepEqual(git(bare, 'log', '--format=%s', `${target}..feature/ABC-90-a`).split('\n'), ['feat: add A'], 'the commit is on the branch chosen');
    assert.equal(tip(target), start, 'the target is not touched – the merge request goes there');
    assert.equal(fake.mrs.find((m) => m.source_branch === 'feature/ABC-90-a')?.target_branch, target);
    assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feature/ABC-90-a', 'the work tree is on that branch now');
  });

  it('their commit, straight to the target: pushed onto it as it is – no branch of its own, no merge request; the issue is told', async () => {
    const target = targetBranch('rel-b');
    const start = tip(target);
    const { tree } = await manualWork('ABC-91', target, [['src/b.js', 'export const B = 2;\n']]);
    await svc.call('git.stage', { project: tree, paths: ['src/b.js'] });
    await svc.call('git.commit', { project: tree, message: 'feat: add B' });
    const mrs = fake.mrs.length;
    await svc.call('jira.finish', { key: 'ABC-91', direct: true, files: [] });
    await settled('ABC-91');
    const v = await view('ABC-91');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.match(v.row.detail, new RegExp(`pushed to ${target} – no merge request`));
    assert.equal(v.row.mr, undefined, 'no merge request link to open');
    assert.deepEqual(newOn(target, start), ['feat: add B'], 'their commit on the target, as they wrote it');
    assert.equal(fake.mrs.length, mrs, 'no merge request');
    assert.ok(!branchesOnServer().some((b) => b.includes('ABC-91')), `no branch of its own: ${branchesOnServer().join(', ')}`);
    assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'no branch made in the work tree either');
    assert.ok(fake.comments.some((c) => c.key === 'ABC-91' && new RegExp(`pushed the work straight to \\{\\{${target}\\}\\} \\(no merge request\\)`).test(c.body) && /src\/b\.js/.test(c.body)), fake.comments.filter((c) => c.key === 'ABC-91').map((c) => c.body).join('\n'));
    assert.ok(lines(v.log).some((l) => new RegExp(`pushed straight to ${target} \\(no merge request\\)`).test(l)), lines(v.log).join('\n'));
  });

  it('not committed, straight to the target: Kurultay commits the checked files with the message (the issue referenced) and pushes them there; the rest stays in the work tree', async () => {
    const target = targetBranch('rel-c');
    const start = tip(target);
    const { tree } = await manualWork('ABC-92', target, [['src/c.js', 'export const C = 3;\n'], ['notes.txt', 'mine\n']]);
    const info = await finishInfo('ABC-92');
    assert.deepEqual(info.files.map((f) => f.path).sort(), ['notes.txt', 'src/c.js']);
    await svc.call('jira.finish', { key: 'ABC-92', direct: true, files: ['src/c.js'], message: 'feat: add C' });
    await settled('ABC-92');
    assert.equal((await view('ABC-92')).row.state, 'mr');
    assert.deepEqual(newOn(target, start), ['feat: add C']);
    assert.match(git(bare, 'log', '-1', '--format=%B', target), /^Refs: ABC-92$/m);
    assert.deepEqual(git(bare, 'diff', '--name-only', start, target).split('\n'), ['src/c.js']);
    assert.ok(existsSync(join(tree, 'notes.txt')), 'what was left out stays in the work tree');
  });

  it('the target moved on on the server: nothing is pushed or ended – it is said at once, and the work can still go to a merge request', async () => {
    const target = targetBranch('rel-d');
    const { tree } = await manualWork('ABC-93', target, [['src/d.js', 'export const D = 4;\n']]);
    // someone else pushes to the target meanwhile
    const other = join(tree, '..', 'other-ABC-93');
    git(join(tree, '..'), 'clone', '-q', '-b', target, repoUrl(), other);
    writeFileSync(join(other, 'OTHER.md'), 'other\n');
    git(other, 'add', '.');
    git(other, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-qm', 'other work');
    git(other, 'push', '-q', 'origin', target);
    const moved = tip(target);
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-93', direct: true, files: ['src/d.js'], message: 'feat: add D' }), new RegExp(`${target} on the server has commits the work does not have – nothing was pushed; create a merge request instead`));
    assert.equal(tip(target), moved, 'nothing pushed');
    assert.equal((await view('ABC-93')).row.state, 'yours', 'the work goes on with the developer');
    // the merge request instead
    await svc.call('jira.finish', { key: 'ABC-93', files: ['src/d.js'], message: 'feat: add D' });
    await settled('ABC-93');
    assert.equal((await view('ABC-93')).row.state, 'mr');
    assert.equal(fake.mrs.find((m) => m.source_branch === 'kurultay/ABC-93')?.target_branch, target);
    assert.equal(tip(target), moved);
  });

  it('a work tree of the developer\'s folder on the issue\'s branch (kurultay/KEY, from an earlier run): their commit is on that branch in the work tree; Create merge request with another name takes it there', async () => {
    fake.issues.push(issue('ABC-96', 'Work of ABC-96', 'Write src/g.js.'));
    const local = localProject(bare);
    // an earlier run left the branch in the folder (not pushed)
    git(local, 'branch', 'kurultay/ABC-96', 'dev');
    ctl.script = (user, step) => (/ABC-96: Work of ABC-96/.test(user) ? [write('src/g.js', 'export const G = 7;\n')][step] ?? say('Written.') : undefined);
    await svc.call('jira.run', { key: 'ABC-96', source: { kind: 'local', dir: local }, mode: 'manual' });
    const s = await turnsDone(await conversationOf('ABC-96'), 1);
    const tree = s.project;
    assert.equal((await panel(tree)).branch, 'kurultay/ABC-96', 'the Git panel shows the issue\'s branch');
    git(tree, 'config', 'user.name', 'Dev');
    git(tree, 'config', 'user.email', 'dev@example.com');
    await svc.call('git.stage', { project: tree, paths: ['src/g.js'] });
    await svc.call('git.commit', { project: tree, message: 'feat: add G' });
    // the commit is on kurultay/ABC-96 in the work tree – nothing on the server
    assert.equal(git(local, 'log', '-1', '--format=%s', 'kurultay/ABC-96'), 'feat: add G');
    assert.ok(!serverHas('kurultay/ABC-96'));
    const info = await finishInfo('ABC-96');
    assert.deepEqual([info.branch, info.pushed, info.ahead, info.target, info.direct.can], ['kurultay/ABC-96', false, 1, 'dev', true]);
    await svc.call('jira.finish', { key: 'ABC-96', branch: 'feature/ABC-96-g', files: [] });
    await settled('ABC-96');
    assert.equal((await view('ABC-96')).row.state, 'mr');
    assert.deepEqual(git(bare, 'log', '--format=%s', 'dev..feature/ABC-96-g').split('\n'), ['feat: add G'], 'their commit went to the branch chosen');
    assert.equal(fake.mrs.find((m) => m.source_branch === 'feature/ABC-96-g')?.target_branch, 'dev');
    assert.ok(!serverHas('kurultay/ABC-96'), 'not under the old name');
  });

  it('a work tree of the developer\'s folder, straight to its branch: pushed to that branch on the server; the folder itself is not touched', async () => {
    fake.issues.push(issue('ABC-97', 'Work of ABC-97', 'Write src/h.js.'));
    git(bare, 'branch', 'dev-h', 'dev');
    const local = localProject(bare);
    git(local, 'fetch', '-q', 'origin');
    git(local, 'checkout', '-q', '-b', 'dev-h', 'origin/dev-h');
    const start = tip('dev-h');
    ctl.script = (user, step) => (/ABC-97: Work of ABC-97/.test(user) ? [write('src/h.js', 'export const H = 8;\n')][step] ?? say('Written.') : undefined);
    await svc.call('jira.run', { key: 'ABC-97', source: { kind: 'local', dir: local }, mode: 'manual' });
    await turnsDone(await conversationOf('ABC-97'), 1);
    const info = await finishInfo('ABC-97');
    assert.deepEqual([info.target, info.direct.can], ['dev-h', true]);
    await svc.call('jira.finish', { key: 'ABC-97', direct: true, files: ['src/h.js'], message: 'feat: add H' });
    await settled('ABC-97');
    assert.equal((await view('ABC-97')).row.state, 'mr', lines((await view('ABC-97')).log).join('\n'));
    assert.deepEqual(newOn('dev-h', start), ['feat: add H']);
    assert.equal(git(local, 'rev-parse', 'dev-h'), start, 'the folder\'s own branch is as it was (Update project brings it)');
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev-h');
  });

  it('straight to the target: not offered In project; offered to work that has its merge request already, which stays as it is', async () => {
    // In project: the folder's own branch – pushed from there
    fake.issues.push(issue('ABC-94', 'Work of ABC-94', 'Write src/e.js.'));
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-94: Work of ABC-94/.test(user) ? [write('src/e.js', 'export const E = 5;\n')][step] ?? say('Written.') : undefined);
    await svc.call('jira.run', { key: 'ABC-94', source: { kind: 'local', dir: local, inPlace: true }, mode: 'manual' });
    await turnsDone(await conversationOf('ABC-94'), 1);
    const info = await finishInfo('ABC-94');
    assert.equal(info.direct.can, false);
    assert.match(info.direct.why ?? '', /In project the work is on your folder's own branch/);
    const dev = git(bare, 'rev-parse', 'dev');
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-94', direct: true, files: ['src/e.js'] }), /In project the work is on your folder's own branch/);
    assert.equal(git(bare, 'rev-parse', 'dev'), dev);
    assert.equal((await view('ABC-94')).row.state, 'yours');
    await svc.call('jira.stop', { key: 'ABC-94' }).catch(() => undefined);
    // work with its merge request: a follow-up goes on on it
    const target = targetBranch('rel-f');
    const { tree: t95 } = await manualWork('ABC-95', target, [['src/f.js', 'export const F = 6;\n']]);
    await svc.call('jira.finish', { key: 'ABC-95', files: ['src/f.js'], message: 'feat: add F' });
    await settled('ABC-95');
    assert.equal((await view('ABC-95')).row.state, 'mr');
    ctl.script = (user, step) => (/ABC-95/.test(user) ? [write('src/f.js', 'export const F = 7;\n')][step] ?? say('Changed.') : undefined);
    await svc.call('jira.run', { key: 'ABC-95', source: fromServer(repoUrl(), target), mode: 'manual' });
    await until(async () => ((await view('ABC-95')).row.state === 'yours' ? true : undefined), 60_000, 'ABC-95 with the developer again');
    writeFileSync(join(t95, 'src', 'f.js'), 'export const F = 7;\n');
    const again = await finishInfo('ABC-95');
    assert.deepEqual([again.direct, again.mr, again.on], [{ can: true }, true, 'kurultay/ABC-95']);
    const before = tip(target);
    const mrTip = tip('kurultay/ABC-95');
    const mrs = fake.posts.length;
    await svc.call('jira.finish', { key: 'ABC-95', direct: true, files: ['src/f.js'], message: 'fix: F is 7' });
    await settled('ABC-95');
    assert.match((await view('ABC-95')).row.detail, new RegExp(`pushed to ${target} – no merge request`));
    assert.deepEqual(newOn(target, before), ['fix: F is 7', 'feat: add F']);
    assert.equal(tip('kurultay/ABC-95'), mrTip, 'its branch is not pushed');
    assert.equal(fake.posts.length, mrs, 'no merge request asked for');
    assert.ok(serverHas('kurultay/ABC-95'));
  });
});
