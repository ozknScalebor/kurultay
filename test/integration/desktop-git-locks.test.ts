import assert from 'node:assert/strict';
import { existsSync, mkdirSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import { bare, git, useJiraKit } from '../jira-modes-kit.js';
import { begin, branch, mrOf, onServer, subjects, tip, toAuto } from './flow-kit.js';

/**
 * Kurultay – or the computer – was ended in the middle of git's work: the lock files stay in Kurultay's clone of the
 * repository. Every later Jira issue of that repository failed on them, until somebody deleted the files.
 */

useJiraKit();

/** lock files left in a git folder a while ago */
function leave(dot: string, ...names: string[]): string[] {
  return names.map((name) => {
    const f = join(dot, name);
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, '');
    const at = Date.now() / 1000 - 120;
    utimesSync(f, at, at);
    return f;
  });
}

describe('locks left in Kurultay\'s clone of a repository', () => {
  it('by a push that was cut off: the next issue of the repository is worked on to its merge request, and the first one goes on', async () => {
    const first = await begin('git clone');
    const name = branch(first, '');
    assert.equal((await first.commit('src/one.js', 'feat: one', { name })).ok, true);
    assert.equal((await first.call('git.push')).ok, true);
    // the server had the commits, and the clone did not note it any more; a branch is gone from the server since
    const dot = resolve(first.root, git(first.root, 'rev-parse', '--git-common-dir'));
    git(first.root, 'update-ref', '-d', `refs/remotes/origin/${name}`);
    git(dot, 'pack-refs', '--all');
    git(bare, 'branch', '-D', 'dev');
    const left = leave(dot, `refs/remotes/origin/${name}.lock`, 'packed-refs.lock', 'packed-refs.new', 'HEAD.lock');

    const next = await begin('git clone');
    const its = branch(next, '');
    left.push(...leave(dot, `refs/heads/${its}.lock`, `refs/remotes/origin/${its}.lock`, 'config.lock'));
    assert.equal((await next.commit('src/one.js', 'feat: one of the next', { name: its })).ok, true);
    const p = await next.call('git.push');
    assert.deepEqual([p.ok, p.status?.ahead, p.status?.upstream], [true, 0, `origin/${its}`], p.error);
    const m = await next.call('git.request');
    assert.deepEqual([m.ok, mrOf(its)?.target_branch, subjects(`${next.home}..${its}`)], [true, next.home, ['feat: one of the next']], m.error);

    assert.equal((await first.commit('src/two.js', 'feat: two')).ok, true);
    assert.equal((await first.call('git.push')).ok, true);
    assert.deepEqual(subjects(`${first.home}..${name}`), ['feat: two', 'feat: one']);
    assert.deepEqual(left.filter((f) => existsSync(f)), []);
  });

  it('in the work tree of an issue, its branch and the settings: Auto commits, pushes and opens the merge request', async () => {
    const w = await begin('git clone');
    const name = branch(w, '');
    const own = git(w.root, 'rev-parse', '--absolute-git-dir');
    const dot = resolve(w.root, git(w.root, 'rev-parse', '--git-common-dir'));
    const left = leave(own, 'index.lock', 'HEAD.lock').concat(leave(dot, `refs/heads/${name}.lock`, `refs/remotes/origin/${name}.lock`, 'config.lock'));
    await (await toAuto(w))();
    assert.deepEqual([onServer(name), mrOf(name)?.target_branch, git(bare, 'diff', '--name-only', `${w.home}...${name}`).split('\n').sort()], [true, w.home, ['src/auto.js', 'src/one.js']]);
    assert.deepEqual(left.filter((f) => existsSync(f)), []);
    // (what the clone knows of the server is so: the next push is measured against it)
    assert.equal(tip(`refs/remotes/origin/${name}`, w.root), tip(name));
  });
});
