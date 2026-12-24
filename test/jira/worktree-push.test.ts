import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { gitHttpServer } from '../git-http-server.js';
import { tmpProject } from '../helpers.js';
import { bare, ctl, fake, git, issue, lines, localProject, repoUrl, session, settled, svc, useJiraKit, useModels, until, view } from '../jira-modes-kit.js';
import { conversationOf, finishInfo, fromServer, panel, say, turnsDone, write } from './jira-scenario-kit.js';

/**
 * A Jira issue in a work tree, its commits pushed from the Git panel: Push asks where they go – a branch of the work
 * or the branch the work tree was made from – and does only that; Create merge request hands the work on afterwards,
 * whatever branch the person made meanwhile. And a repository reached by SSH whose key the server refuses.
 */

useJiraKit();

type Pushed = { ok: boolean; text?: string; error?: string; auth?: string; host?: string; status?: { branch?: string } };
const push = (key: string, p: Record<string, unknown>) => svc.call('jira.push', { key, ...p }) as Promise<Pushed>;
const tip = (ref: string, cwd = bare) => git(cwd, 'rev-parse', ref);
const subjects = (range: string) => git(bare, 'log', '--format=%s', range).split('\n').filter(Boolean);
const onServer = (b: string) => git(bare, 'branch', '--list', b).length > 0;
const state = async (key: string) => (await view(key)).row.state;
const log = async (key: string) => lines((await view(key)).log).join('\n');
const saidOnIssue = (key: string) => fake.comments.filter((c) => c.key === key).map((c) => c.body);
const target = (name: string) => {
  git(bare, 'branch', name, 'main');
  return name;
};

async function start(key: string, source: Record<string, unknown>): Promise<string> {
  fake.issues.push(issue(key, `Work of ${key}`, 'Write src/one.js.'));
  ctl.script = (user, step) => (user.includes(`${key}: Work of ${key}`) ? [write('src/one.js', 'export const ONE = 1;\n')][step] ?? say('Written.') : undefined);
  await svc.call('jira.run', { key, source, mode: 'manual' });
  const tree = (await turnsDone(await conversationOf(key), 1)).project;
  git(tree, 'config', 'user.name', 'Dev');
  git(tree, 'config', 'user.email', 'dev@example.com');
  return tree;
}
/** the person commits one file in the Git panel */
async function commit(tree: string, file: string, message: string, content = `// ${message}\n`): Promise<void> {
  if (file !== 'src/one.js') writeFileSync(join(tree, file), content);
  await svc.call('git.stage', { project: tree, paths: [file] });
  assert.equal(((await svc.call('git.commit', { project: tree, message, anyway: true })) as { ok: boolean }).ok, true);
}
/** stopped, and nothing of it runs any more */
async function stop(key: string): Promise<void> {
  await svc.call('jira.stop', { key });
  await until(async () => finishInfo(key).then(() => undefined, () => true), 30_000, `${key} stopped`);
  await until(async () => (!['yours', 'running'].includes(await state(key)) ? true : undefined), 30_000, `${key} stopped`);
}
/** someone else's commit on a branch of the server */
function othersCommit(branch: string): void {
  const dir = tmpProject({}, { prefix: 'k-other-' });
  git(dir, 'clone', '-q', '-b', branch, repoUrl(), '.');
  writeFileSync(join(dir, 'OTHER.md'), 'other\n');
  git(dir, 'add', '.');
  git(dir, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-qm', 'other work');
  git(dir, 'push', '-q', 'origin', branch);
}

describe('Push in the Git panel of a Jira work tree', () => {
  it('to a new branch: made with the name given and pushed – no merge request, nothing on the issue, the work goes on; pushed again; Create merge request is of that branch', async () => {
    const t = target('wt-a');
    const from = tip(t);
    const tree = await start('ABC-201', fromServer(repoUrl(), t));
    writeFileSync(join(tree, 'notes.txt'), 'mine\n');
    await commit(tree, 'src/one.js', 'feat: one');
    const before = await finishInfo('ABC-201');
    assert.deepEqual([before.on, before.ahead, before.mr, before.inPlace, before.direct.can], [undefined, 1, false, false, true]);
    const r = await push('ABC-201', { branch: 'feature/own-name' });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.status?.branch, 'feature/own-name', 'the panel is on it');
    assert.deepEqual(subjects(`${t}..feature/own-name`), ['feat: one']);
    assert.deepEqual([tip(t), fake.mrs.some((m) => m.source_branch === 'feature/own-name'), saidOnIssue('ABC-201'), await state('ABC-201')], [from, false, [], 'yours']);
    assert.ok(existsSync(join(tree, 'notes.txt')), 'what is not committed stays');
    // the next push: the same branch, no name asked
    await commit(tree, 'src/two.js', 'feat: two');
    const info = await finishInfo('ABC-201');
    assert.deepEqual([info.on, info.branch, info.pushed, info.mr], ['feature/own-name', 'feature/own-name', true, false]);
    await assert.rejects(() => push('ABC-201', { branch: 'feature/another' }), /the work is on the branch feature\/own-name/);
    assert.equal((await push('ABC-201', { branch: 'feature/own-name' })).ok, true);
    assert.deepEqual(subjects(`${t}..feature/own-name`), ['feat: two', 'feat: one']);
    // handed on: that branch, not the planned one
    await svc.call('jira.finish', { key: 'ABC-201', branch: 'feature/own-name', files: [] });
    await settled('ABC-201');
    assert.equal(await state('ABC-201'), 'mr', await log('ABC-201'));
    assert.equal(fake.mrs.find((m) => m.source_branch === 'feature/own-name')?.target_branch, t);
    assert.ok(!onServer('kurultay/ABC-201'), 'the planned branch was never made');
    assert.equal(saidOnIssue('ABC-201').length, 1);
  });

  it('straight to the branch it was made from: its commits there, again and again – no branch of its own; Create merge request, straight there, ends it', async () => {
    const t = target('wt-b');
    const from = tip(t);
    const tree = await start('ABC-202', fromServer(repoUrl(), t));
    await commit(tree, 'src/one.js', 'feat: one');
    const r = await push('ABC-202', { direct: true });
    assert.deepEqual([r.ok, r.text], [true, `pushed to ${t} – no merge request`], r.error);
    assert.deepEqual([subjects(`${from}..${t}`), await state('ABC-202'), saidOnIssue('ABC-202')], [['feat: one'], 'yours', []]);
    assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'no branch made');
    await commit(tree, 'src/two.js', 'feat: two');
    assert.equal((await push('ABC-202', { direct: true })).ok, true);
    assert.deepEqual(subjects(`${from}..${t}`), ['feat: two', 'feat: one']);
    await svc.call('jira.finish', { key: 'ABC-202', direct: true, files: [] });
    await settled('ABC-202');
    assert.match((await view('ABC-202')).row.detail, new RegExp(`pushed to ${t} – no merge request`));
    assert.deepEqual([subjects(`${from}..${t}`).length, saidOnIssue('ABC-202').length], [2, 1]);
  });

  it('the target moved on meanwhile: nothing is pushed, nothing lost – a branch of its own still takes it', async () => {
    const t = target('wt-c');
    const tree = await start('ABC-203', fromServer(repoUrl(), t));
    await commit(tree, 'src/one.js', 'feat: one');
    othersCommit(t);
    const moved = tip(t);
    const mine = tip('HEAD', tree);
    const r = await push('ABC-203', { direct: true });
    assert.deepEqual([r.ok, r.auth], [false, undefined]);
    assert.match(r.error ?? '', new RegExp(`${t} on the server has commits the work does not have – nothing was pushed`));
    assert.deepEqual([tip(t), tip('HEAD', tree)], [moved, mine]);
    assert.equal((await push('ABC-203', { branch: 'kurultay/ABC-203' })).ok, true);
    assert.deepEqual(subjects(`${t}..kurultay/ABC-203`), ['feat: one']);
  });

  it('a name git refuses, one that is here or on the server already: said, no branch made, nothing pushed', async () => {
    const t = target('wt-d');
    const tree = await start('ABC-204', fromServer(repoUrl(), t));
    await commit(tree, 'src/one.js', 'feat: one');
    othersCommit(target('taken-there'));
    git(tree, 'branch', 'taken-here');
    await assert.rejects(() => push('ABC-204', { branch: 'bad name' }), /git does not take the branch name "bad name"/);
    await assert.rejects(() => push('ABC-204', { branch: 'taken-there' }), /branch taken-there already|taken-there is there already/);
    await assert.rejects(() => push('ABC-204', { branch: 'taken-here' }), /a branch taken-here is there already/);
    assert.equal((await panel(tree)).branch, undefined);
    assert.ok(!onServer('taken-here'));
    await svc.call('jira.stop', { key: 'ABC-204' });
  });
});

describe('Push, and the work is done with it', () => {
  it('straight to the target: closed there with a comment on the issue; a new branch does not end the work', async () => {
    const t = target('wt-k');
    const from = tip(t);
    const tree = await start('ABC-207', fromServer(repoUrl(), t));
    await commit(tree, 'src/one.js', 'feat: one');
    await assert.rejects(() => push('ABC-207', { branch: 'mine/k', finish: true }), /no merge request yet – Create merge request hands it on/);
    assert.ok(!onServer('mine/k'));
    assert.equal((await push('ABC-207', { direct: true, finish: true })).ok, true);
    await settled('ABC-207');
    assert.match((await view('ABC-207')).row.detail, new RegExp(`pushed to ${t} – no merge request`));
    assert.deepEqual([subjects(`${from}..${t}`), saidOnIssue('ABC-207').length], [['feat: one'], 1]);
  });

  it('refused by the server: the work is not closed', async () => {
    const t = target('wt-l');
    const tree = await start('ABC-208', fromServer(repoUrl(), t));
    await commit(tree, 'src/one.js', 'feat: one');
    othersCommit(t);
    assert.equal((await push('ABC-208', { direct: true, finish: true })).ok, false);
    assert.deepEqual([await state('ABC-208'), saidOnIssue('ABC-208')], ['yours', []]);
    await stop('ABC-208');
  });

  it('on the branch of its merge request: updated and closed again', async () => {
    const t = target('wt-m');
    const tree = await start('ABC-209', fromServer(repoUrl(), t));
    await svc.call('jira.finish', { key: 'ABC-209', branch: 'feature/m', files: ['src/one.js'], message: 'feat: one' });
    await settled('ABC-209');
    await svc.call('jira.run', { key: 'ABC-209', source: fromServer(repoUrl(), t), mode: 'manual' });
    await until(async () => ((await state('ABC-209')) === 'yours' ? true : undefined), 60_000, 'with the developer again');
    const d = (await svc.call('jira.issue', { key: 'ABC-209' })) as { hasMr: boolean; mrComments: boolean };
    assert.deepEqual([d.hasMr, d.mrComments], [true, false]);
    await commit(tree, 'src/two.js', 'feat: two');
    assert.equal((await push('ABC-209', { branch: 'feature/m', finish: true })).ok, true);
    await settled('ABC-209');
    assert.equal(await state('ABC-209'), 'mr', await log('ABC-209'));
    assert.equal(subjects(`${t}..feature/m`).length, 2);
    assert.equal(fake.mrs.filter((m) => m.source_branch === 'feature/m').length, 1);
  });
});

describe('the person\'s commits are handed on as they are', () => {
  it('pushed already, with a message that is not Conventional Commits: not renamed – the server\'s branch still takes the rest', async () => {
    const t = target('wt-i');
    const from = tip(t);
    const tree = await start('ABC-205', fromServer(repoUrl(), t));
    await commit(tree, 'src/one.js', 'first try');
    assert.equal((await push('ABC-205', { direct: true })).ok, true);
    const pushed = tip(t);
    await commit(tree, 'src/two.js', 'feat: two');
    await svc.call('jira.finish', { key: 'ABC-205', direct: true, files: [] });
    await settled('ABC-205');
    assert.equal(await state('ABC-205'), 'mr', await log('ABC-205'));
    assert.deepEqual([subjects(`${from}..${t}`), tip(`${t}~1`)], [['feat: two', 'first try'], pushed]);
  });

  it('with the target merged in: the merge stays a merge, nobody\'s commit is written again', async () => {
    const t = target('wt-j');
    const tree = await start('ABC-206', fromServer(repoUrl(), t));
    await commit(tree, 'src/one.js', 'feat: one');
    othersCommit(t);
    const theirs = tip(t);
    git(tree, 'fetch', '-q', 'origin');
    git(tree, 'merge', '-q', '--no-edit', `origin/${t}`);
    const head = tip('HEAD', tree);
    await svc.call('jira.finish', { key: 'ABC-206', direct: true, files: [] });
    await settled('ABC-206');
    assert.equal(await state('ABC-206'), 'mr', await log('ABC-206'));
    assert.deepEqual([tip(t), git(bare, 'rev-list', '--merges', '--count', `${theirs}..${t}`)], [head, '1']);
  });
});

describe('Create merge request takes the branch the person made', () => {
  it('made in the Git panel under another name, not pushed: as it is; renamed in the window: the new name', async () => {
    for (const [key, own, named] of [['ABC-211', 'mine/one', 'mine/one'], ['ABC-212', 'mine/two', 'feature/two']] as const) {
      const t = target(`wt-${key}`);
      const tree = await start(key, fromServer(repoUrl(), t));
      await svc.call('git.branch', { project: tree, name: own });
      await commit(tree, 'src/one.js', 'feat: one');
      const info = await finishInfo(key);
      assert.deepEqual([info.on, info.pushed], [own, false]);
      await svc.call('jira.finish', { key, branch: named, files: [] });
      await settled(key);
      assert.equal(await state(key), 'mr', await log(key));
      assert.deepEqual(subjects(`${t}..${named}`), ['feat: one']);
      assert.equal(fake.mrs.filter((m) => m.target_branch === t).map((m) => m.source_branch).join(), named);
      assert.ok(!onServer(`kurultay/${key}`));
    }
  });

  it('the work tree switched to its target: a merge request still gets a branch of its own', async () => {
    const t = target('wt-e');
    const from = tip(t);
    const tree = await start('ABC-213', fromServer(repoUrl(), t));
    git(tree, 'switch', '-q', '-c', t, '--no-track');
    await commit(tree, 'src/one.js', 'feat: one');
    const info = await finishInfo('ABC-213');
    assert.deepEqual([info.on, info.branch, info.pushed], [undefined, 'kurultay/ABC-213', false]);
    await svc.call('jira.finish', { key: 'ABC-213', branch: info.branch, files: [] });
    await settled('ABC-213');
    assert.equal(await state('ABC-213'), 'mr', await log('ABC-213'));
    assert.deepEqual([tip(t), subjects(`${t}..kurultay/ABC-213`)], [from, ['feat: one']]);
  });

  it('In project: a branch the person made in their folder is the work\'s – not renamed to the planned one', async () => {
    const local = localProject(bare);
    await start('ABC-214', { kind: 'local', dir: local, inPlace: true });
    const none = await finishInfo('ABC-214');
    assert.deepEqual([none.on, none.inPlace, none.direct.can], [undefined, true, false]);
    await svc.call('git.branch', { project: local, name: 'mine/in-project', issue: 'ABC-214' });
    const info = await finishInfo('ABC-214');
    assert.deepEqual([info.on, info.branch], ['mine/in-project', 'mine/in-project']);
    await svc.call('jira.finish', { key: 'ABC-214', branch: 'mine/in-project', files: ['src/one.js'], message: 'feat: one' });
    await settled('ABC-214');
    assert.equal(await state('ABC-214'), 'mr', await log('ABC-214'));
    assert.ok(onServer('mine/in-project') && !onServer('kurultay/ABC-214'));
    assert.match(readFileSync(join(local, 'DEV.md'), 'utf8'), /my own unfinished words/);
  });

  it('with its merge request there: Push updates it (no second one); more work goes to it, or straight to the target', async () => {
    const t = target('wt-f');
    const tree = await start('ABC-215', fromServer(repoUrl(), t));
    await svc.call('jira.finish', { key: 'ABC-215', branch: 'feature/f', files: ['src/one.js'], message: 'feat: one' });
    await settled('ABC-215');
    await svc.call('jira.run', { key: 'ABC-215', source: fromServer(repoUrl(), t), mode: 'manual' });
    await until(async () => ((await state('ABC-215')) === 'yours' ? true : undefined), 60_000, 'with the developer again');
    await commit(tree, 'src/two.js', 'feat: two');
    const info = await finishInfo('ABC-215');
    assert.deepEqual([info.on, info.mr, info.pushed, info.ahead, info.direct.can], ['feature/f', true, true, 1, true]);
    assert.equal((await push('ABC-215', { branch: 'feature/f' })).ok, true);
    assert.deepEqual(subjects(`${t}..feature/f`), ['feat: two', 'feat: one']);
    assert.equal(fake.mrs.filter((m) => m.source_branch === 'feature/f').length, 1);
    await commit(tree, 'src/three.js', 'feat: three');
    await svc.call('jira.finish', { key: 'ABC-215', branch: 'feature/f', files: [] });
    await settled('ABC-215');
    assert.equal(await state('ABC-215'), 'mr', await log('ABC-215'));
    assert.equal(subjects(`${t}..feature/f`).length, 3);
    assert.equal(fake.mrs.filter((m) => m.source_branch === 'feature/f').length, 1, 'updated, not opened again');
  });
});

describe('In project: a commit while the folder is still on the branch the work started from', () => {
  type Asked = { ok: boolean; sha?: string; confirm?: { branch: string; suggest?: string; text: string } };
  const tryCommit = async (project: string, file: string, more: Record<string, unknown> = {}) => {
    await svc.call('git.stage', { project, paths: [file] });
    return (await svc.call('git.commit', { project, message: `feat: ${file}`, ...more })) as Asked;
  };
  const folder = (name: string) => {
    const local = localProject(bare);
    git(local, 'switch', '-q', '-c', name);
    return local;
  };

  it('is asked first, with a free name for a new branch; on the new branch it is not asked, and nothing stays on the old one', async () => {
    const local = folder('mine/base-a');
    const from = tip('HEAD', local);
    // the planned name is taken on the server: the next one is offered
    git(local, 'update-ref', 'refs/remotes/origin/kurultay/ABC-291', 'HEAD');
    await start('ABC-291', { kind: 'local', dir: local, inPlace: true });
    const r = await tryCommit(local, 'src/one.js', { issue: 'ABC-291' });
    assert.deepEqual([r.ok, r.sha, r.confirm?.branch, r.confirm?.suggest], [false, undefined, 'mine/base-a', 'kurultay/ABC-291-2']);
    assert.match(r.confirm!.text, /Are you sure you want to go on there\?/);
    assert.equal(tip('HEAD', local), from, 'nothing committed');
    await svc.call('git.branch', { project: local, name: r.confirm!.suggest, issue: 'ABC-291' });
    assert.equal((await tryCommit(local, 'src/one.js', { issue: 'ABC-291' })).ok, true, 'not asked on its own branch');
    assert.equal(tip('mine/base-a', local), from, 'nothing on the branch it started from');
    assert.equal((await finishInfo('ABC-291')).on, 'kurultay/ABC-291-2');
    await stop('ABC-291');
  });

  it('go on there: committed on it, and asked again the next time; a commit of no issue, and one in a work tree, are not asked', async () => {
    const local = folder('mine/base-b');
    await start('ABC-292', { kind: 'local', dir: local, inPlace: true });
    assert.equal((await tryCommit(local, 'src/one.js', { issue: 'ABC-292' })).confirm?.suggest, 'kurultay/ABC-292');
    assert.equal((await tryCommit(local, 'src/one.js', { issue: 'ABC-292', anyway: true })).ok, true);
    assert.equal(git(local, 'log', '-1', '--format=%s', 'mine/base-b'), 'feat: src/one.js');
    writeFileSync(join(local, 'src/two.js'), '// two\n');
    assert.equal((await tryCommit(local, 'src/two.js', { issue: 'ABC-292' })).confirm?.branch, 'mine/base-b');
    assert.equal((await tryCommit(local, 'src/two.js')).ok, true, 'of no issue');
    await stop('ABC-292');
    const tree = await start('ABC-293', fromServer(repoUrl(), target('wt-c33')));
    assert.equal((await tryCommit(tree, 'src/one.js', { issue: 'ABC-293' })).ok, true, 'in a work tree');
    await stop('ABC-293');
  });
});

describe('the work stopped and taken up again', () => {
  for (const own of [true, false]) {
    it(`In project, ${own ? 'on a branch the person made' : 'on the folder\'s branch'}: the commits made before the stop are handed on; what was pulled meanwhile is not the work's`, async () => {
      const key = own ? 'ABC-226' : 'ABC-227';
      const t = own ? 'ip-a' : 'ip-b';
      const local = localProject(bare);
      git(local, 'switch', '-q', '-c', t);
      git(local, 'push', '-q', '-u', 'origin', t);
      const source = { kind: 'local', dir: local, inPlace: true };
      const again = async () => {
        await svc.call('jira.run', { key, source, mode: 'manual' });
        await until(async () => (await finishInfo(key).catch(() => undefined)) && !(await session((await view(key)).session!)).running, 60_000, 'taken up again');
        return finishInfo(key);
      };
      await start(key, source);
      if (own) await svc.call('git.branch', { project: local, name: 'mine/stopped', issue: key });
      await stop(key);
      // the target moved on and was taken into the folder: nothing of the work is committed yet
      othersCommit(t);
      git(local, 'pull', '-q', '--ff-only', 'origin', t);
      assert.equal((await again()).ahead, 0, 'a commit of somebody else');
      await commit(local, 'src/one.js', 'feat: one');
      await stop(key);
      const info = await again();
      assert.deepEqual([info.ahead, info.on], [1, own ? 'mine/stopped' : undefined]);
      await svc.call('jira.finish', { key, branch: info.branch, files: [] });
      await settled(key);
      assert.equal(await state(key), 'mr', await log(key));
      assert.deepEqual(subjects(`${t}..${info.branch}`), ['feat: one']);
      assert.match(readFileSync(join(local, 'DEV.md'), 'utf8'), /my own unfinished words/);
    });
  }

  it('commits made before it was stopped are still there to hand on', async () => {
    const t = target('wt-g');
    const tree = await start('ABC-221', fromServer(repoUrl(), t));
    await commit(tree, 'src/one.js', 'feat: one');
    await stop('ABC-221');
    await svc.call('jira.run', { key: 'ABC-221', source: fromServer(repoUrl(), t), mode: 'manual' });
    await until(async () => (await finishInfo('ABC-221').catch(() => undefined)) && !(await session((await view('ABC-221')).session!)).running, 60_000, 'taken up again');
    assert.equal(git(tree, 'log', '-1', '--format=%s'), 'feat: one', 'the work tree is as it was left');
    const info = await finishInfo('ABC-221');
    assert.deepEqual([info.ahead, info.on], [1, undefined]);
    await svc.call('jira.finish', { key: 'ABC-221', branch: 'feature/g', files: [] });
    await settled('ABC-221');
    assert.equal(await state('ABC-221'), 'mr', await log('ABC-221'));
    assert.deepEqual(subjects(`${t}..feature/g`), ['feat: one']);
  });

  it('on a branch the person made and pushed, then handed to Auto: Auto goes on on that branch', async () => {
    const t = target('wt-h');
    const tree = await start('ABC-222', fromServer(repoUrl(), t));
    await commit(tree, 'src/one.js', 'feat: one');
    assert.equal((await push('ABC-222', { branch: 'mine/h' })).ok, true);
    await stop('ABC-222');
    ctl.script = (user, step) => (user.includes('ABC-222') ? [write('src/auto.js', 'export const AUTO = 1;\n')][step] ?? say('Written.') : undefined);
    await svc.call('jira.run', { key: 'ABC-222', source: fromServer(repoUrl(), t), mode: 'auto' });
    await until(async () => (['mr', 'failed'].includes(await state('ABC-222')) ? true : undefined), 120_000, 'Auto done');
    assert.equal(await state('ABC-222'), 'mr', await log('ABC-222'));
    assert.deepEqual(git(bare, 'diff', '--name-only', `${t}...mine/h`).split('\n').sort(), ['src/auto.js', 'src/one.js']);
    assert.ok(!onServer('kurultay/ABC-222'));
  });
});

describe('a work tree of the person\'s folder', () => {
  it('Push to a new branch, then straight to the target: the folder, its branch and its unfinished changes stay as they are', async () => {
    const local = localProject(bare);
    git(local, 'stash', '-u', '-q');
    git(local, 'switch', '-q', '-c', 'team/bugfix/the-table-height');
    git(local, 'push', '-q', '-u', 'origin', 'team/bugfix/the-table-height');
    git(local, 'stash', 'pop', '-q');
    const from = tip('team/bugfix/the-table-height');
    const status = git(local, 'status', '--porcelain');
    const tree = await start('ABC-231', { kind: 'local', dir: local });
    assert.notEqual(tree, local);
    await commit(tree, 'src/one.js', 'feat: one');
    assert.equal((await finishInfo('ABC-231')).target, 'team/bugfix/the-table-height');
    assert.equal((await push('ABC-231', { branch: 'mine/local' })).ok, true);
    assert.equal((await push('ABC-231', { direct: true })).ok, true);
    assert.deepEqual([subjects(`${from}..mine/local`), subjects(`${from}..team/bugfix/the-table-height`)], [['feat: one'], ['feat: one']]);
    assert.deepEqual([git(local, 'status', '--porcelain'), git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), tip('HEAD', local)], [status, 'team/bugfix/the-table-height', from]);
    await svc.call('jira.stop', { key: 'ABC-231' });
  });
});

describe('SSH, and the server refuses the key', { skip: process.platform === 'win32' && 'a shell script as ssh' }, () => {
  const was = process.env.GIT_SSH_COMMAND;
  after(() => {
    if (was === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = was;
  });
  /** an SSH that takes only the passphrase `my key phrase`, then runs what git asks for on the server's folder */
  function fakeSsh(): { calls: () => number } {
    const dir = tmpProject({}, { prefix: 'k-ssh-' });
    const script = join(dir, 'ssh.sh');
    writeFileSync(script, [
      '#!/bin/sh',
      `echo x >> '${join(dir, 'calls')}'`,
      'p=""; [ -n "$KURULTAY_SSH_PASS" ] && p=$("$SSH_ASKPASS" "Enter passphrase: ")',
      'if [ "$p" != "my key phrase" ]; then echo "git@127.0.0.1: Permission denied (publickey,password)." >&2; exit 255; fi',
      'for last; do :; done',
      `cd '${dirname(bare)}' && eval "$last"`,
      '',
    ].join('\n'));
    chmodSync(script, 0o755);
    process.env.GIT_SSH_COMMAND = script;
    return { calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').split('\n').length - 1 : 0) };
  }
  /** a folder of the person whose origin is the SSH address */
  function sshProject(branch: string): string {
    target(branch);
    const local = localProject(bare);
    git(local, 'stash', '-u', '-q');
    git(local, 'switch', '-q', '-c', branch, `origin/${branch}`);
    git(local, 'remote', 'set-url', 'origin', `git@127.0.0.1:${basename(bare)}`);
    return local;
  }
  const url = () => `git@127.0.0.1:${basename(bare)}`;

  it('no way over HTTPS: the passphrase is asked; a wrong one again; the right one hands the work on – straight, and as a merge request, not asked twice', async () => {
    fakeSsh();
    const local = sshProject('ssh-a');
    const from = tip('ssh-a');
    const tree = await start('ABC-241', { kind: 'local', dir: local });
    await commit(tree, 'src/one.js', 'feat: one');
    const p = await push('ABC-241', { direct: true });
    assert.deepEqual([p.ok, p.auth, p.host], [false, 'ssh', '127.0.0.1'], JSON.stringify(p));
    for (const pass of [undefined, 'nope']) {
      const r = (await svc.call('jira.finish', { key: 'ABC-241', direct: true, files: [], ...(pass ? { pass } : {}) })) as Pushed;
      assert.deepEqual([r.ok, r.auth, r.host], [false, 'ssh', '127.0.0.1'], JSON.stringify(r));
      assert.match(r.error ?? '', /Permission denied \(publickey,password\)/);
      assert.doesNotMatch(JSON.stringify(r), /nope/);
      assert.deepEqual([tip('ssh-a'), await state('ABC-241')], [from, 'yours'], 'the work is still with the person');
    }
    assert.equal(((await svc.call('jira.finish', { key: 'ABC-241', direct: true, files: [], pass: 'my key phrase' })) as Pushed).ok, true);
    await settled('ABC-241');
    assert.equal(await state('ABC-241'), 'mr', await log('ABC-241'));
    assert.deepEqual(subjects(`${from}..ssh-a`), ['feat: one']);
    // another work on the same server: known now
    const second = sshProject('ssh-b');
    const tree2 = await start('ABC-242', { kind: 'local', dir: second });
    await commit(tree2, 'src/one.js', 'feat: one');
    assert.equal(((await svc.call('jira.finish', { key: 'ABC-242', branch: 'mine/ssh', files: [] })) as Pushed).ok, true);
    await settled('ABC-242');
    assert.equal(await state('ABC-242'), 'mr', await log('ABC-242'));
    assert.equal(fake.mrs.find((m) => m.source_branch === 'mine/ssh')?.target_branch, 'ssh-b');
    assert.doesNotMatch(git(second, 'config', '--list'), /my key phrase/);
  });

  it('the token of Settings › Git over HTTPS in its place: nothing asked, the repository\'s address stays; the server that refused is not asked by SSH again', async () => {
    // (a server of its own: a passphrase typed before is known for the other one)
    const ssh = fakeSsh();
    const web = await gitHttpServer(dirname(bare), 'oauth2', 'gl');
    try {
      await useModels(['mock-coder-strong'], (cfg) => ((cfg.gitlab as Record<string, unknown>).url = web.url.replace('127.0.0.1', 'localhost')));
      const local = sshProject('ssh-c');
      git(local, 'remote', 'set-url', 'origin', url().replace('127.0.0.1', 'localhost'));
      const from = tip('ssh-c');
      const tree = await start('ABC-243', { kind: 'local', dir: local });
      await commit(tree, 'src/one.js', 'feat: one');
      // the panel's Push
      const p = await push('ABC-243', { branch: 'mine/https' });
      assert.equal(p.ok, true, p.error);
      assert.deepEqual(subjects(`${from}..mine/https`), ['feat: one']);
      // handed on
      assert.equal(((await svc.call('jira.finish', { key: 'ABC-243', direct: true, files: [] })) as Pushed).ok, true);
      const tried = ssh.calls();
      await settled('ABC-243');
      assert.equal(await state('ABC-243'), 'mr', await log('ABC-243'));
      assert.deepEqual(subjects(`${from}..ssh-c`), ['feat: one']);
      assert.equal(ssh.calls(), tried, 'over HTTPS at once');
      assert.equal(git(local, 'config', '--get', 'remote.origin.url'), url().replace('127.0.0.1', 'localhost'));
      assert.doesNotMatch(git(local, 'config', '--list', '--local'), /insteadof|oauth2/i);
    } finally {
      await web.close();
    }
  });
});
