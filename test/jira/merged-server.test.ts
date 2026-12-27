import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { issueWorkPaths, projectFolder } from '../../src/integrations/jira-worker.js';
import { ctl, fake, git, home, issue, list, repoUrl, session, settled, svc, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';
import { fromServer, say, write } from './jira-scenario-kit.js';

/**
 * The merge request Kurultay opened for an issue is merged on the server: the issue's work tree goes by itself – with
 * its conversation and the issue's branch in Kurultay's clone – when everything in it is in what was merged. Changes
 * not committed, or commits not in it, keep it, and the issue says why. The clone and the repository's project folder
 * (its skills) stay. Off in the settings: nothing happens. Work of an earlier version (no merge request saved) is found
 * by its address.
 */

useJiraKit();

type State = { issues: Record<string, { status: string; mr?: string; branch?: string; mrRef?: unknown; mrNotes?: unknown; merged?: { kept?: string; note?: string } }> };
const stateFile = () => join(home, 'jira-state.json');
const stateOf = (key: string) => (JSON.parse(readFileSync(stateFile(), 'utf8')) as State).issues[key];
const paths = (key: string) => issueWorkPaths(repoUrl(), key, { workDir: join(home, 'jira-work') }, home);
const iidOf = (key: string) => fake.mrs.findIndex((m) => m.source_branch.includes(key)) + 1;
const branchOf = (key: string) => fake.mrs[iidOf(key) - 1].source_branch;
const stateIs = (key: string, state: string) => until(async () => ((await view(key)).row.state === state ? true : undefined), 30_000, `${key} ${state}`);

/** an issue done by itself up to its merge request: its work tree, branch, merge request number and conversation */
async function toMr(key: string, title: string, file: string) {
  fake.issues.push(issue(key, title, `Write ${file}.`));
  ctl.script = (user, step) => (user.includes(`${key}: ${title}`) ? (step === 0 ? write(file, `export const x = '${key}';\n`) : say('Written.')) : undefined);
  await svc.call('jira.run', { key, source: fromServer(repoUrl(), 'main'), mode: 'auto' });
  await settled(key);
  assert.equal((await view(key)).row.state, 'mr', `${key}: its merge request`);
  const tree = paths(key).tree;
  assert.ok(existsSync(tree));
  return { tree, branch: branchOf(key), iid: iidOf(key), sid: (await view(key)).session! };
}

/** the server merges it: what it names as merged is this commit */
function merge(iid: number, sha: string) {
  fake.review.shas.set(iid, sha);
  fake.review.merged.add(iid);
}

/** one look at the merge requests (the Jira list read again), done */
async function look(iid: number) {
  const before = fake.review.looks.filter((i) => i === iid).length;
  await list(true);
  await until(() => (fake.review.looks.filter((i) => i === iid).length > before ? true : undefined), 20_000, 'a look at the merge request');
}

describe('Jira: the merge request merged – the work tree goes by itself (a repository of the server)', () => {
  it('merged: the work tree, its conversation and the branch in the clone go; the clone and the project folder stay; said (notification, row); a later look changes nothing; Run works on it again', async () => {
    const notes: Array<{ title: string; body: string }> = [];
    svc.on('notify', (n: { title: string; body: string }) => notes.push(n));
    const { tree, branch, iid, sid } = await toMr('ABC-90', 'Add a bell', 'src/bell.js');
    const p = paths('ABC-90');
    assert.equal(git(p.clone, 'branch', '--list', branch).trim().replace(/^[*+] /, ''), branch, 'the branch is in the clone');
    // not merged yet: a look changes nothing
    await look(iid);
    assert.equal((await view('ABC-90')).row.state, 'mr');
    assert.ok(existsSync(tree));
    merge(iid, git(tree, 'rev-parse', 'HEAD'));
    await list(true);
    await stateIs('ABC-90', 'merged');
    assert.equal((await view('ABC-90')).row.detail, 'merged – its work tree was removed');
    assert.equal(existsSync(tree), false, 'the work tree went');
    assert.equal(git(p.clone, 'branch', '--list', branch), '', 'the branch in the clone went');
    assert.equal(git(p.clone, 'worktree', 'list').includes(tree), false, 'git forgot the work tree');
    assert.ok(existsSync(join(p.clone, '.git')), 'the clone stays (other issues use it)');
    assert.ok(existsSync(projectFolder(repoUrl(), home)), 'the project folder (skills) stays');
    await assert.rejects(() => session(sid), /no such session|not found/i);
    assert.equal((await view('ABC-90')).session, undefined, 'the issue has no conversation now');
    assert.deepEqual(notes.filter((n) => /ABC-90/.test(n.title)).pop(), { title: 'Kurultay: ABC-90 merged', body: 'its work tree was removed' });
    const st = stateOf('ABC-90');
    assert.deepEqual([st.status, st.mr, st.branch, st.mrNotes, st.merged?.kept], ['merged', `https://gitlab.local/team/app/-/merge_requests/${iid}`, branch, undefined, undefined]);
    // a later look: nothing more
    await list(true);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await view('ABC-90')).row.state, 'merged');
    // Run works on it again: a new work tree and a new merge request, named by what was asked now; merged no more
    await svc.call('goals.add', { key: 'ABC-90', text: 'Ring it twice' });
    ctl.script = (user, step) => (user.includes('ABC-90: Add a bell') ? (step === 0 ? write('src/bell.js', 'export const x = 2;\n') : say('Written again.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-90', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-90');
    assert.equal((await view('ABC-90')).row.state, 'mr');
    assert.ok(existsSync(tree), 'a work tree again');
    assert.equal(stateOf('ABC-90').merged, undefined);
    assert.equal(fake.posts.at(-1)!.title, 'feat: Ring it twice');
  });

  it('kept and said why: a change not committed in it; a commit not in what was merged – its conversation and branch stay; Clean removes it', async () => {
    const a = await toMr('ABC-91', 'Add a horn', 'src/horn.js');
    writeFileSync(join(a.tree, 'scratch.txt'), 'mine\n');
    merge(a.iid, git(a.tree, 'rev-parse', 'HEAD'));
    const b = await toMr('ABC-92', 'Add a drum', 'src/drum.js');
    const merged = git(b.tree, 'rev-parse', 'HEAD');
    writeFileSync(join(b.tree, 'more.txt'), 'more\n');
    git(b.tree, 'add', '.');
    git(b.tree, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'more');
    merge(b.iid, merged);
    await list(true);
    await stateIs('ABC-91', 'merged');
    await stateIs('ABC-92', 'merged');
    assert.equal((await view('ABC-91')).row.detail, 'merged – its work tree is kept: 1 change in it is not committed (scratch.txt) – Clean removes it');
    assert.match((await view('ABC-92')).row.detail, /^merged – its work tree is kept: it has commits that are not in the merged merge request \([0-9a-f]{8}\) – Clean removes it$/);
    for (const x of [a, b]) {
      assert.ok(existsSync(x.tree), 'kept');
      assert.ok((await session(x.sid)).id, 'its conversation stays');
      assert.equal(git(paths('ABC-91').clone, 'branch', '--list', x.branch).trim().replace(/^[*+] /, ''), x.branch, 'its branch stays');
    }
    assert.equal(stateOf('ABC-91').merged?.kept, '1 change in it is not committed (scratch.txt)');
    // Clean: gone
    await svc.call('jira.clean', { key: 'ABC-91' });
    assert.equal(existsSync(a.tree), false);
    assert.equal(stateOf('ABC-91').status, 'cleaned');
  });

  it('off in the settings: nothing happens; on again – work of an earlier version (no merge request saved, only its address) is found and cleaned', async () => {
    const { tree, iid } = await toMr('ABC-93', 'Add a flute', 'src/flute.js');
    await useModels(['mock-coder-strong'], (cfg) => void ((cfg.gitlab as Record<string, unknown>).cleanMerged = false));
    merge(iid, git(tree, 'rev-parse', 'HEAD'));
    await look(iid);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await view('ABC-93')).row.state, 'mr', 'off: not looked at');
    assert.ok(existsSync(tree));
    // the state as an earlier version left it: the merge request's address only
    const all = JSON.parse(readFileSync(stateFile(), 'utf8')) as State;
    delete all.issues['ABC-93'].mrRef;
    delete all.issues['ABC-93'].mrNotes;
    writeFileSync(stateFile(), JSON.stringify(all));
    await useModels(['mock-coder-strong'], (cfg) => void delete (cfg.gitlab as Record<string, unknown>).cleanMerged);
    await list(true);
    await stateIs('ABC-93', 'merged');
    assert.equal(existsSync(tree), false);
  });
});
