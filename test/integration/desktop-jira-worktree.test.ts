import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, handOn, home, issue, lines, localProject, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';

/**
 * Local work on a Jira issue is done in a work tree of the person's repository (git worktree): what
 * happens to it over time – a follow-up on the same work tree and branch, a work tree deleted by
 * hand, a repository with no remote, a folder on no branch, the issue's branch checked out by the
 * person, two issues of one folder at once – and the person's folder all along.
 */

useJiraKit();

const write = (k: string, path: string, content: string) => (user: string, step: number) => (new RegExp(k).test(user) && step === 0 ? { content: '', toolCall: { name: 'write_file', args: { path, content } } } : undefined);
const treeOf = async (key: string) => ((await view(key)).local as { tree?: string } | undefined)?.tree;
/** the issue's branch: when the work is done the work tree lets it go (it stays on the commit, on no branch), so the person can check it out */
const branchOf = (tree: string, key: string) => {
  assert.equal(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'the work tree let the branch go');
  const b = `kurultay/${key}`;
  assert.equal(git(tree, 'rev-parse', b), git(tree, 'rev-parse', 'HEAD'), 'the work tree stands on its branch\'s commit');
  return b;
};
const clean = (local: string) => {
  // the person's folder as it was: on dev, their own changes not committed
  assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
  assert.deepEqual(git(local, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? mine.txt', 'M DEV.md']);
};

describe('Jira, Local: the work tree over time', () => {
  it('a follow-up goes on in the same work tree and on the same branch: a second commit, the merge request updated; a work tree deleted by hand is made again from the branch', async () => {
    fake.issues.push(issue('ABC-30', 'Add a clock', 'Write a clock.'));
    const local = localProject(bare);
    ctl.script = write('ABC-30', 'src/clock.js', 'export const now = () => 0;\n');
    await svc.call('jira.run', { key: 'ABC-30', source: { kind: 'local', dir: local }, mode: 'auto' });
    await settled('ABC-30');
    assert.equal((await view('ABC-30')).row.state, 'mr', lines((await view('ABC-30')).log).join('\n'));
    const tree = (await treeOf('ABC-30'))!;
    const branch = branchOf(tree, 'ABC-30');
    const first = git(tree, 'rev-parse', 'HEAD');
    // the issue changes: Run again – the same work tree, the same branch, one more commit
    fake.issues.find((i) => i.key === 'ABC-30')!.fields.description += '\nAlso a tick function.';
    ctl.script = (user, step) => (/tick/.test(user) && step === 0 ? { content: '', toolCall: { name: 'write_file', args: { path: 'src/tick.js', content: 'export const tick = () => 1;\n' } } } : undefined);
    await svc.call('jira.list', { refresh: true });
    // meanwhile the person is on another branch in their folder: the work still goes to the branch it started from
    git(local, 'stash', '-q', '-u');
    git(local, 'checkout', '-q', 'main');
    await svc.call('jira.run', { key: 'ABC-30', source: { kind: 'local', dir: local }, mode: 'auto' });
    await settled('ABC-30');
    git(local, 'checkout', '-q', 'dev');
    git(local, 'stash', 'pop', '-q');
    assert.deepEqual(fake.mrs.filter((m) => m.source_branch === branch).map((m) => m.target_branch), ['dev'], 'the same merge request, updated: still to dev');
    let v = await view('ABC-30');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.equal(await treeOf('ABC-30'), tree, 'the same work tree');
    assert.equal(branchOf(tree, 'ABC-30'), branch);
    assert.equal(git(tree, 'rev-parse', 'HEAD~1'), first, 'on top of the first commit');
    assert.equal(git(bare, 'rev-parse', branch), git(tree, 'rev-parse', 'HEAD'), 'pushed: the merge request has it');
    assert.ok(lines(v.log).some((l) => /branch: .* \(goes on\) – in a work tree of your repository/.test(l)), lines(v.log).join('\n'));
    // deleted by hand: made again from the branch, with what it had
    rmSync(tree, { recursive: true, force: true });
    fake.issues.find((i) => i.key === 'ABC-30')!.fields.description += '\nAnd a stop function.';
    ctl.script = (user, step) => (/stop function/.test(user) && step === 0 ? { content: '', toolCall: { name: 'write_file', args: { path: 'src/stop.js', content: 'export const stop = () => 2;\n' } } } : undefined);
    await svc.call('jira.list', { refresh: true });
    await svc.call('jira.run', { key: 'ABC-30', source: { kind: 'local', dir: local }, mode: 'auto' });
    await settled('ABC-30');
    v = await view('ABC-30');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.ok(existsSync(join(tree, 'src', 'clock.js')) && existsSync(join(tree, 'src', 'tick.js')) && existsSync(join(tree, 'src', 'stop.js')), 'the work so far is there again');
    assert.equal(git(bare, 'rev-list', '--count', `dev..${branch}`), '3');
    assert.equal(git(local, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 2, 'the folder and one work tree – the deleted one is forgotten');
    clean(local);
  });

  it('a repository with no remote: the work is committed on its branch there, not pushed – and the issue says so', async () => {
    fake.issues.push(issue('ABC-31', 'Add a flag', 'Write a flag.'));
    const local = localProject(bare);
    git(local, 'remote', 'remove', 'origin');
    const before = fake.mrs.length;
    ctl.script = write('ABC-31', 'src/flag.js', 'export const on = true;\n');
    await svc.call('jira.run', { key: 'ABC-31', source: { kind: 'local', dir: local }, mode: 'auto' });
    await settled('ABC-31');
    const v = await view('ABC-31');
    assert.equal(v.row.state, 'done', lines(v.log).join('\n'));
    assert.match(v.row.detail, /\(local, not pushed\)/);
    const branch = branchOf((await treeOf('ABC-31'))!, 'ABC-31');
    assert.deepEqual(git(local, 'show', '--name-only', '--format=', branch).split('\n'), ['src/flag.js'], 'the branch is in the person\'s repository');
    assert.equal(fake.mrs.length, before, 'no merge request');
    assert.ok(fake.comments.some((c) => c.key === 'ABC-31' && /local folder that has no remote; it is not pushed/.test(c.body)));
    clean(local);
  });

  it('a folder on no branch (detached HEAD), or on the issue\'s own branch: it does not start, and says why; the person\'s folder is left as it is', async () => {
    fake.issues.push(issue('ABC-32', 'Add a log', 'Write a log.'));
    const local = localProject(bare);
    git(local, 'checkout', '-q', '--detach');
    ctl.script = write('ABC-32', 'src/log.js', 'export const log = [];\n');
    await svc.call('jira.run', { key: 'ABC-32', source: { kind: 'local', dir: local }, mode: 'auto' });
    await settled('ABC-32');
    let v = await view('ABC-32');
    assert.equal(v.row.state, 'failed');
    assert.match(v.row.detail, /is not on a branch \(detached HEAD\) – check out the branch the work should start from/);
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD', 'not touched');
    // back on dev: it runs; then the person checks out the issue's branch in their folder – git keeps a branch in one place
    git(local, 'checkout', '-q', 'dev');
    await svc.call('jira.run', { key: 'ABC-32', source: { kind: 'local', dir: local }, mode: 'auto' });
    await settled('ABC-32');
    v = await view('ABC-32');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const tree = (await treeOf('ABC-32'))!;
    const branch = branchOf(tree, 'ABC-32');
    await svc.call('jira.clean', { key: 'ABC-32' });
    assert.ok(!existsSync(tree));
    git(local, 'stash', '-q', '-u');
    git(local, 'checkout', '-q', branch);
    fake.issues.find((i) => i.key === 'ABC-32')!.fields.description += '\nMore.';
    await svc.call('jira.list', { refresh: true });
    await svc.call('jira.run', { key: 'ABC-32', source: { kind: 'local', dir: local }, mode: 'auto' });
    await settled('ABC-32');
    v = await view('ABC-32');
    assert.equal(v.row.state, 'failed');
    assert.match(v.row.detail, /could not make a work tree of .* for kurultay\/ABC-32/);
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), branch, 'the person\'s folder stays on what they checked out');
  });

  it('two Manual issues of one folder at once: two work trees and branches from the folder\'s branch; each merge request has its own file; the folder is not touched', async () => {
    fake.issues.push(issue('ABC-33', 'Add a red color', 'Red.'), issue('ABC-34', 'Add a blue color', 'Blue.'));
    const local = localProject(bare);
    ctl.script = (user, step) => {
      const k = /ABC-3[34]/.exec(user)?.[0];
      return k && step === 0 ? { content: '', toolCall: { name: 'write_file', args: { path: `src/${k}.js`, content: `export const k = '${k}';\n` } } } : undefined;
    };
    await Promise.all(['ABC-33', 'ABC-34'].map((k) => svc.call('jira.run', { key: k, source: { kind: 'local', dir: local }, mode: 'manual' })));
    const sids = await until(async () => {
      const vs = await Promise.all(['ABC-33', 'ABC-34'].map((k) => view(k)));
      return vs.every((v) => v.manual && v.session) ? vs.map((v) => v.session!) : undefined;
    }, 60_000, 'two conversations');
    await until(async () => (await Promise.all(sids.map((id) => session(id)))).every((x) => !x.running && x.turns.length === 1), 60_000, 'the first turns');
    const trees = await Promise.all(sids.map(async (id) => (await session(id)).project));
    assert.notEqual(trees[0], trees[1]);
    for (const t of trees) assert.ok(!t.startsWith(local), 'a work tree beside, not in, the folder');
    // (and it says so: nobody looks for the change in their folder)
    for (const s of await Promise.all(sids.map((id) => session(id)))) {
      assert.equal(s.tree, true);
      assert.deepEqual(lines(s.turns[0].log).filter((l) => /changed in/.test(l)), [`1 file changed in the work tree – Discard puts it back src/${s.jira!.key}.js +1/-0`]);
    }
    // (by the folder's own name: the settings may name another Clone folder since, or be unreadable for a moment)
    const file = join(home, 'config.json');
    const was = existsSync(file) ? readFileSync(file, 'utf8') : undefined;
    for (const text of [JSON.stringify({ ...JSON.parse(was ?? '{}'), gitlab: { workDir: join(home, 'elsewhere') } }), '{ "jira": {,']) {
      writeFileSync(file, text);
      try {
        assert.equal((await session(sids[0]!)).tree, true);
      } finally {
        if (was === undefined) rmSync(file);
        else writeFileSync(file, was);
      }
    }
    // the person writes in their folder meanwhile
    writeFileSync(join(local, 'DEV.md'), 'dev – my own unfinished words\n');
    await Promise.all(['ABC-33', 'ABC-34'].map((k) => handOn(k)));
    for (const [i, k] of ['ABC-33', 'ABC-34'].entries()) {
      const v = await view(k);
      assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
      const branch = branchOf(trees[i], k);
      assert.deepEqual(git(bare, 'diff', '--name-only', `dev...${branch}`).split('\n'), [`src/${k}.js`]);
      assert.equal(fake.mrs.find((m) => m.source_branch === branch)?.target_branch, 'dev');
    }
    assert.equal(readFileSync(join(local, 'DEV.md'), 'utf8'), 'dev – my own unfinished words\n');
    clean(local);
    assert.equal(execFileSync('git', ['-C', local, 'worktree', 'list'], { encoding: 'utf8' }).trim().split('\n').length, 3, 'the folder and its two work trees');
  });
});
