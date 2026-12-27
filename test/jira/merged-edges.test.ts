import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { tmpProject } from '../helpers.js';
import { DesktopService } from '../../src/desktop/service.js';
import { issueWorkPaths } from '../../src/integrations/jira-worker.js';
import { bare, ctl, fake, git, handOn, home, issue, list, repoUrl, session, settled, svc, SVC_OPTS, until, useJiraKit, view } from '../jira-modes-kit.js';
import { conversationOf, fromServer, say, turnsDone, write } from './jira-scenario-kit.js';

/**
 * The edges of cleaning up after a merge: a merge request closed without a merge, a server that fails for a while,
 * someone else's commit on the branch before the merge (fetched to compare), a merged commit that cannot be fetched,
 * an issue the Jira query no longer returns (and one handed over by its description, with no choice saved), a Manual
 * work's conversation, and the other issues of the repository – none touched but the merged one.
 */

useJiraKit();

type State = { issues: Record<string, { status: string; merged?: { kept?: string } }>; choices?: Record<string, unknown> };
const stateFile = () => join(home, 'jira-state.json');
const stateOf = (key: string) => (JSON.parse(readFileSync(stateFile(), 'utf8')) as State).issues[key];
const paths = (key: string) => issueWorkPaths(repoUrl(), key, { workDir: join(home, 'jira-work') }, home);
const iidOf = (key: string) => fake.mrs.findIndex((m) => m.source_branch.includes(key)) + 1;
const stateIs = (key: string, state: string) => until(async () => ((await view(key)).row.state === state ? true : undefined), 30_000, `${key} ${state}`);
const merge = (iid: number, sha: string) => {
  fake.review.shas.set(iid, sha);
  fake.review.merged.add(iid);
};
async function look(iid: number) {
  const before = fake.review.looks.filter((i) => i === iid).length;
  await list(true);
  await until(() => (fake.review.looks.filter((i) => i === iid).length > before ? true : undefined), 20_000, 'a look at the merge request');
  await new Promise((r) => setTimeout(r, 300));
}

async function toMr(key: string, title: string, file: string) {
  fake.issues.push(issue(key, title, `Write ${file}.`));
  ctl.script = (user, step) => (user.includes(`${key}: ${title}`) ? (step === 0 ? write(file, `export const x = '${key}';\n`) : say('Written.')) : undefined);
  await svc.call('jira.run', { key, source: fromServer(repoUrl(), 'main'), mode: 'auto' });
  await settled(key);
  assert.equal((await view(key)).row.state, 'mr');
  const iid = iidOf(key);
  return { tree: paths(key).tree, iid, branch: fake.mrs[iid - 1].source_branch };
}

describe('Jira: the merge request merged – the edges', () => {
  it('closed without a merge: nothing goes; the server failing: skipped, nothing goes – when it answers again, the merged one is cleaned; the other issue of the repository is not touched', async () => {
    const closed = await toMr('ABC-100', 'Add a cup', 'src/cup.js');
    const flaky = await toMr('ABC-101', 'Add a pot', 'src/pot.js');
    fake.review.closed.add(closed.iid);
    fake.review.broken.add(flaky.iid);
    merge(flaky.iid, git(flaky.tree, 'rev-parse', 'HEAD'));
    await look(closed.iid);
    await look(flaky.iid);
    assert.equal((await view('ABC-100')).row.state, 'mr', 'closed: it stays at its merge request');
    assert.equal((await view('ABC-101')).row.state, 'mr', 'not read: nothing is done');
    assert.ok(existsSync(closed.tree) && existsSync(flaky.tree));
    assert.match(readFileSync(join(home, 'jira.log'), 'utf8'), /ABC-101: whether its merge request was merged could not be read/);
    fake.review.broken.delete(flaky.iid);
    await list(true);
    await stateIs('ABC-101', 'merged');
    assert.equal(existsSync(flaky.tree), false);
    assert.ok(existsSync(closed.tree), 'the closed one\'s work tree stays');
    assert.equal((await view('ABC-100')).row.state, 'mr');
    assert.ok(existsSync(join(paths('ABC-100').clone, '.git')), 'the shared clone stays');
    // while one is being cleaned: Run and Clean of it wait (they would race the removal)
    const busy = (svc as unknown as { mergeCleaning: Set<string> }).mergeCleaning;
    busy.add('ABC-100');
    try {
      await assert.rejects(() => svc.call('jira.run', { key: 'ABC-100', source: fromServer(repoUrl(), 'main'), mode: 'auto' }), /^Error: ABC-100: its merge request was merged – its work tree is being removed; a moment$/);
      await assert.rejects(() => svc.call('jira.clean', { key: 'ABC-100' }), /^Error: ABC-100: its merge request was merged – its work tree is being removed already$/);
    } finally {
      busy.delete('ABC-100');
    }
  });

  it('someone else\'s commit on the branch before the merge: what was merged is fetched to compare – everything in the work tree is in it, so it goes; a merged commit that cannot be fetched: kept, and said', async () => {
    const a = await toMr('ABC-102', 'Add a key', 'src/key.js');
    // a colleague pushes onto the merge request's branch; the merge takes it, and the branch goes from the server
    const other = tmpProject({}, { prefix: 'k-colleague-' });
    git(other, 'clone', '-q', '-b', a.branch, repoUrl(), '.');
    writeFileSync(join(other, 'COLLEAGUE.md'), 'theirs\n');
    git(other, 'add', '.');
    git(other, '-c', 'user.name=c', '-c', 'user.email=c@c', 'commit', '-qm', 'theirs');
    const theirs = git(other, 'rev-parse', 'HEAD');
    git(other, 'push', '-q', repoUrl(), `HEAD:refs/merge-requests/${a.iid}/head`);
    git(bare, 'branch', '-D', a.branch);
    assert.throws(() => git(a.tree, 'cat-file', '-e', `${theirs}^{commit}`), 'not here yet');
    merge(a.iid, theirs);
    // and another, merged with a commit that is nowhere: kept
    const b = await toMr('ABC-103', 'Add a lock', 'src/lock.js');
    merge(b.iid, 'f'.repeat(40));
    await list(true);
    await stateIs('ABC-102', 'merged');
    await stateIs('ABC-103', 'merged');
    assert.equal((await view('ABC-102')).row.detail, 'merged – its work tree was removed');
    assert.equal(existsSync(a.tree), false);
    assert.equal(git(paths('ABC-102').clone, 'branch', '--list', a.branch), '', 'its branch in the clone: everything on it was merged');
    assert.equal((await view('ABC-103')).row.detail, 'merged – its work tree is kept: the merged commit ffffffff could not be fetched to compare – Clean removes it');
    assert.ok(existsSync(b.tree));
  });

  it('… and a server that takes the merge request\'s own ref away with the merge (Azure DevOps): the merged commit is fetched by its name', async () => {
    const a = await toMr('ABC-108', 'Add a hook', 'src/hook.js');
    const other = tmpProject({}, { prefix: 'k-colleague-' });
    git(other, 'clone', '-q', '-b', a.branch, repoUrl(), '.');
    git(other, '-c', 'user.name=c', '-c', 'user.email=c@c', 'commit', '-q', '--allow-empty', '-m', 'theirs');
    const theirs = git(other, 'rev-parse', 'HEAD');
    git(other, 'push', '-q', repoUrl(), 'HEAD:refs/internal/kept');
    git(bare, 'branch', '-D', a.branch);
    git(bare, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
    try {
      merge(a.iid, theirs);
      await list(true);
      await stateIs('ABC-108', 'merged');
      assert.equal((await view('ABC-108')).row.detail, 'merged – its work tree was removed');
      assert.equal(existsSync(a.tree), false);
    } finally {
      git(bare, 'config', '--unset', 'uploadpack.allowAnySHA1InWant');
    }
  });

  it('an issue the Jira query no longer returns, handed over by its description (no choice saved): found, cleaned up after its merge as well – and one kept is cleaned by Clean', async () => {
    const a = await toMr('ABC-104', 'Add a rope', 'src/rope.js');
    const b = await toMr('ABC-105', 'Add a knot', 'src/knot.js');
    const all = JSON.parse(readFileSync(stateFile(), 'utf8')) as State;
    delete all.choices?.['ABC-104'];
    delete all.choices?.['ABC-105'];
    writeFileSync(stateFile(), JSON.stringify(all));
    fake.hidden.add('ABC-104');
    fake.hidden.add('ABC-105');
    writeFileSync(join(b.tree, 'notes.txt'), 'mine\n');
    merge(a.iid, git(a.tree, 'rev-parse', 'HEAD'));
    merge(b.iid, git(b.tree, 'rev-parse', 'HEAD'));
    await list(true);
    await until(() => (stateOf('ABC-104')?.status === 'merged' && stateOf('ABC-105')?.status === 'merged' ? true : undefined), 30_000, 'both merged');
    assert.equal(existsSync(a.tree), false, 'not in the list: cleaned all the same');
    assert.equal(stateOf('ABC-105').merged?.kept, '1 change in it is not committed (notes.txt)');
    assert.ok(existsSync(b.tree));
    // Clean of the kept one: its repository is the one its merge request is in
    await svc.call('jira.clean', { key: 'ABC-105' });
    assert.equal(existsSync(b.tree), false);
    assert.equal(stateOf('ABC-105').status, 'cleaned');
  });

  it('the app open, the Jira list not: the look every few minutes finds the merge and cleans up; its saved progress goes too', async () => {
    const a = await toMr('ABC-107', 'Add a wheel', 'src/wheel.js');
    const progress = join(home, 'jira-progress', 'ABC-107.json');
    mkdirSync(join(home, 'jira-progress'), { recursive: true });
    writeFileSync(progress, '{}');
    merge(a.iid, git(a.tree, 'rev-parse', 'HEAD'));
    const looks = fake.review.looks.length;
    const app = new DesktopService({ ...SVC_OPTS, gitLookMs: 300 });
    try {
      await until(() => (stateOf('ABC-107')?.status === 'merged' ? true : undefined), 30_000, 'cleaned by the look');
    } finally {
      await app.dispose();
    }
    assert.ok(fake.review.looks.length > looks);
    assert.equal(existsSync(a.tree), false);
    assert.equal(existsSync(progress), false, 'its saved progress went');
  });

  it('Manual: after Create merge request and the merge, its work tree and its conversation go', async () => {
    fake.issues.push(issue('ABC-106', 'Add a sail', 'Write src/sail.js.'));
    ctl.script = (user, step) => (user.includes('ABC-106: Add a sail') ? (step === 0 ? write('src/sail.js', 'export const sail = 1;\n') : say('Written.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-106', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    const sid = await conversationOf('ABC-106');
    await turnsDone(sid, 1);
    const tree = (await session(sid)).project;
    await handOn('ABC-106');
    assert.equal((await view('ABC-106')).row.state, 'mr');
    assert.equal((await session(sid)).project, tree, 'the conversation stays until the merge');
    merge(iidOf('ABC-106'), git(tree, 'rev-parse', 'HEAD'));
    await list(true);
    await stateIs('ABC-106', 'merged');
    assert.equal(existsSync(tree), false);
    await assert.rejects(() => session(sid), /no such session|not found/i);
    assert.equal((await view('ABC-106')).session, undefined);
  });
});
