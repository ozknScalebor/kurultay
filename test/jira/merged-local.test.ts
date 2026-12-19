import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { localWorkTree } from '../../src/integrations/jira-worker.js';
import { bare, ctl, fake, git, home, issue, list, localProject, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { say, write } from './jira-scenario-kit.js';

/**
 * A local folder's work, its merge request merged: the work tree Kurultay made in the person's repository goes, and the
 * issue's branch there when everything on it was merged and nothing has it out. The person's folder – its branch, its
 * own changes, its files – is never touched. Work done In project (in the folder itself): nothing goes; the issue says so.
 */

useJiraKit();

type State = { issues: Record<string, { status: string; merged?: { kept?: string; note?: string } }> };
const stateOf = (key: string) => (JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')) as State).issues[key];
const iidOf = (key: string) => fake.mrs.findIndex((m) => m.source_branch.includes(key)) + 1;
const stateIs = (key: string, state: string) => until(async () => ((await view(key)).row.state === state ? true : undefined), 30_000, `${key} ${state}`);
const branches = (dir: string) => git(dir, 'branch', '--format=%(refname:short)').split('\n').filter(Boolean);
const trees = (dir: string) => git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length;

/** the person's folder as they left it: its branch, their changes and their files */
const folder = (dir: string) => ({ on: git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), dev: readFileSync(join(dir, 'DEV.md'), 'utf8'), mine: readFileSync(join(dir, 'mine.txt'), 'utf8'), status: git(dir, 'status', '--porcelain') });

async function toMr(key: string, title: string, file: string, local: string, inPlace = false) {
  fake.issues.push(issue(key, title, `Write ${file}.`));
  ctl.script = (user, step) => (user.includes(`${key}: ${title}`) ? (step === 0 ? write(file, `export const x = '${key}';\n`) : say('Written.')) : undefined);
  await svc.call('jira.run', { key, source: { kind: 'local', dir: local, ...(inPlace ? { inPlace: true } : {}) }, mode: 'auto' });
  await settled(key);
  const v = await view(key);
  assert.equal(v.row.state, 'mr', `${key}: its merge request`);
  const iid = iidOf(key);
  return { iid, branch: fake.mrs[iid - 1].source_branch, sid: v.session! };
}

const merge = (iid: number, sha: string) => {
  fake.review.shas.set(iid, sha);
  fake.review.merged.add(iid);
};

describe('Jira: the merge request merged – a local folder\'s work', () => {
  it('Work tree: the work tree and the issue\'s branch in the person\'s repository go; their folder, its branch and their changes stay as they were', async () => {
    const local = localProject(bare);
    const { iid, branch, sid } = await toMr('ABC-95', 'Add a lamp', 'src/lamp.js', local);
    const tree = localWorkTree(local, 'ABC-95', { workDir: join(home, 'jira-work') }, home);
    assert.ok(existsSync(tree));
    assert.ok(branches(local).includes(branch));
    assert.equal(trees(local), 2);
    const before = folder(local);
    mkdirSync(join(home, 'jira-progress'), { recursive: true });
    writeFileSync(join(home, 'jira-progress', 'ABC-95.json'), '{}');
    merge(iid, git(local, 'rev-parse', branch));
    await list(true);
    await stateIs('ABC-95', 'merged');
    assert.equal((await view('ABC-95')).row.detail, 'merged – its work tree was removed');
    assert.equal(existsSync(tree), false);
    assert.equal(trees(local), 1, 'git forgot the work tree');
    assert.equal(branches(local).includes(branch), false, 'the issue\'s branch went');
    assert.deepEqual(folder(local), before, 'the person\'s folder is as it was');
    await assert.rejects(() => session(sid), /no such session|not found/i);
    assert.equal(existsSync(join(home, 'jira-progress', 'ABC-95.json')), false, 'its saved progress went');
  });

  it('the issue\'s branch is kept, and said why, when it has a commit that was not merged, or when the person has it out; the work tree goes either way', async () => {
    const local = localProject(bare);
    // a commit on the branch after the merge request – not in what was merged
    const a = await toMr('ABC-96', 'Add a fan', 'src/fan.js', local);
    const merged = git(local, 'rev-parse', a.branch);
    const extra = git(local, 'commit-tree', `${merged}^{tree}`, '-p', merged, '-m', 'later');
    git(local, 'branch', '-f', a.branch, extra);
    // the person has the other issue's branch out in their folder
    const b = await toMr('ABC-97', 'Add a bulb', 'src/bulb.js', local);
    git(local, 'checkout', '-q', b.branch);
    merge(a.iid, merged);
    merge(b.iid, git(local, 'rev-parse', b.branch));
    await list(true);
    await stateIs('ABC-96', 'merged');
    await stateIs('ABC-97', 'merged');
    assert.equal((await view('ABC-96')).row.detail, `merged – its work tree was removed; the branch ${a.branch} is kept: it has commits that are not in what was merged`);
    assert.match((await view('ABC-97')).row.detail, new RegExp(`^merged – its work tree was removed; the branch ${b.branch.replace(/[/.]/g, '\\$&')} is kept: .*(checked out|used by worktree)`));
    assert.equal(stateOf('ABC-96').merged?.kept, undefined, 'the work tree is not kept');
    for (const k of ['ABC-96', 'ABC-97']) assert.equal(existsSync(localWorkTree(local, k, { workDir: join(home, 'jira-work') }, home)), false);
    assert.deepEqual([branches(local).includes(a.branch), git(local, 'rev-parse', a.branch)], [true, extra]);
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), b.branch, 'the person\'s folder stays on it');
    git(local, 'checkout', '-q', 'dev');
  });

  it('In project: nothing goes – the folder, its branch, the work and the conversation stay; the issue says it was merged and why nothing was removed', async () => {
    const local = localProject(bare);
    const { iid, branch, sid } = await toMr('ABC-98', 'Add a bell', 'src/bell.js', local, true);
    const before = { ...folder(local), work: readFileSync(join(local, 'src', 'bell.js'), 'utf8'), branches: branches(local) };
    assert.ok(before.branches.includes(branch));
    // a work tree of an earlier run in Work tree (not looked at here): not touched either
    const stale = localWorkTree(local, 'ABC-98', { workDir: join(home, 'jira-work') }, home);
    mkdirSync(stale, { recursive: true });
    writeFileSync(join(stale, 'unsaved.txt'), 'mine\n');
    merge(iid, git(local, 'rev-parse', branch));
    await list(true);
    await stateIs('ABC-98', 'merged');
    assert.equal((await view('ABC-98')).row.detail, 'merged – the work was done in your folder itself (In project): nothing of it was removed');
    assert.deepEqual({ ...folder(local), work: readFileSync(join(local, 'src', 'bell.js'), 'utf8'), branches: branches(local) }, before);
    assert.equal((await session(sid)).project, local, 'its conversation stays');
    assert.equal(readFileSync(join(stale, 'unsaved.txt'), 'utf8'), 'mine\n', 'a work tree it did not look at is not removed');
    assert.equal(trees(local), 1);
    // Clean of it afterwards: its saved progress goes with it (a local folder's too); the folder stays as it is
    const progress = join(home, 'jira-progress', 'ABC-98.json');
    writeFileSync(progress, '{}');
    await svc.call('jira.clean', { key: 'ABC-98' });
    assert.equal(existsSync(progress), false);
    assert.equal(readFileSync(join(local, 'src', 'bell.js'), 'utf8'), before.work);
  });
});
