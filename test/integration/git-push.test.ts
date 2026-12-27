import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { GitRepo, PushedMeanwhile } from '../../src/integrations/gitlab.js';
import { tmpProject } from '../helpers.js';

/**
 * Kurultay's own push of a work's branch, and how it takes in what others pushed: a commit the branch never had is not
 * replaced on the server, whatever was fetched since; what was written again here (amended, rebased) goes. The remote is
 * called upstream here, not origin.
 */
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** a server with a file on main, and a person's clone of it on the branch work, pushed with one commit */
async function setUp(clone: string[] = []) {
  const base = tmpProject({}, { prefix: 'k-git-push-' });
  const [bare, seed, dir, mate] = ['app.git', 'seed', 'mine', 'mate'].map((x) => join(base, x)) as [string, string, string, string];
  for (const d of [bare, seed]) mkdirSync(d);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  git(seed, 'init', '-q', '-b', 'main');
  for (const f of ['a.txt', 'b.txt']) writeFileSync(join(seed, f), '1\n2\n3\n4\n5\n6\n7\n8\n9\n');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'init');
  git(seed, 'commit', '-qm', 'second', '--allow-empty');
  git(seed, 'push', '-q', bare, 'main');
  git(base, 'clone', '-q', '-o', 'upstream', ...clone, pathToFileURL(bare).href, dir);
  git(dir, 'config', 'user.name', 'Me');
  git(dir, 'config', 'user.email', 'me@localhost');
  const repo = new GitRepo(dir);
  const commit = (at: string, message: string, file?: string, text = `${message}\n`) => {
    if (file) writeFileSync(join(at, file), text);
    git(at, 'add', '-A');
    git(at, 'commit', '-qm', message, '--allow-empty');
    return git(at, 'rev-parse', 'HEAD');
  };
  git(dir, 'checkout', '-q', '-b', 'work');
  commit(dir, 'mine', 'mine.txt');
  await repo.push('work');
  git(base, 'clone', '-q', '-b', 'work', bare, mate);
  /** what the server has on the branch, the newest first */
  const there = () => git(bare, 'log', '--format=%s', 'main..work').split('\n').filter(Boolean);
  return { bare, dir, mate, repo, commit, there, theirs: (message: string, file?: string, text?: string) => { const c = commit(mate, message, file, text); git(mate, 'push', '-q'); return c; } };
}

describe('the push of a work', () => {
  it('what somebody pushed is never replaced – not known here, or fetched since; taken in, both go', async () => {
    const t = await setUp();
    const theirs = t.theirs('theirs', 'theirs.txt');
    t.commit(t.dir, 'more', 'mine.txt', 'more\n');
    // (a hook of the person's that says a lot: git's own words come after it)
    writeFileSync(join(t.dir, '.git', 'hooks', 'pre-push'), `#!/bin/sh\necho "${'checked '.repeat(200)}" >&2\n`, { mode: 0o755 });
    for (const fetched of [false, true]) {
      if (fetched) git(t.dir, 'fetch', '-q', 'upstream');
      await assert.rejects(t.repo.push('work'), (e: unknown) => e instanceof PushedMeanwhile && /^somebody pushed to work: .* run it again/.test(e.message));
      assert.deepEqual(t.there(), ['theirs', 'mine'], `fetched: ${fetched}`);
    }
    assert.equal(await t.repo.onServer('work'), theirs);
    assert.deepEqual(await t.repo.takeIn('refs/remotes/upstream/work', 'both'), { took: 'merged' });
    await t.repo.push('work');
    assert.deepEqual(t.there().sort(), ['both', 'mine', 'more', 'theirs']);
  });

  it('a branch made anew here does not replace the one the server has', async () => {
    const t = await setUp();
    git(t.dir, 'checkout', '-q', 'main');
    git(t.dir, 'branch', '-q', '-D', 'work');
    git(t.dir, 'checkout', '-q', '-b', 'work');
    t.commit(t.dir, 'anew');
    await assert.rejects(t.repo.push('work'), PushedMeanwhile);
    assert.deepEqual(t.there(), ['mine']);
  });

  it('what was written again here goes: amended, and rebased', async () => {
    const t = await setUp();
    git(t.dir, 'commit', '-q', '--amend', '-m', 'mine, better');
    await t.repo.push('work');
    assert.deepEqual(t.there(), ['mine, better']);
    t.commit(t.dir, 'on main');
    git(t.dir, 'branch', '-q', 'later', 'HEAD~2');
    git(t.dir, 'rebase', '-q', '--force-rebase', 'later');
    await t.repo.push('work');
    assert.equal(git(t.bare, 'rev-parse', 'work'), git(t.dir, 'rev-parse', 'HEAD'));
  });

  it('undone here: a commit of one\'s own goes from the server too, one of others does not – it is named, and taken in again', async () => {
    const t = await setUp();
    git(t.dir, '-c', 'user.email=me@localhost', 'commit', '-q', '--allow-empty', '-m', 'mine, wrong');
    await t.repo.push('work');
    git(t.dir, 'reset', '-q', '--hard', 'HEAD~1');
    await t.repo.push('work');
    assert.deepEqual(t.there(), ['mine']);
    git(t.mate, 'fetch', '-q');
    git(t.mate, 'reset', '-q', '--hard', 'origin/work');
    const theirs = t.theirs('theirs', 'theirs.txt');
    await t.repo.onServer('work');
    await t.repo.takeIn(theirs, 'both');
    // (written again with the rest, or changed: it is still there)
    git(t.dir, 'rebase', '-q', '--force-rebase', 'main');
    git(t.dir, '-c', 'user.email=me@localhost', 'commit', '-q', '--amend', '-m', 'theirs, better');
    assert.equal(await t.repo.had('work', theirs), true);
    git(t.dir, 'reset', '-q', '--hard', 'HEAD~1');
    // (by its own author: one of the same author in the same second is taken for theirs, written again)
    git(t.dir, '-c', 'user.email=me@localhost', 'commit', '-q', '--allow-empty', '-m', 'instead');
    assert.equal(await t.repo.had('work', theirs), false);
    await assert.rejects(t.repo.push('work'), (e: unknown) => e instanceof PushedMeanwhile && /^work here does not have the commits of others any more that the server has \("theirs" by t\)\. Nothing was pushed/.test(e.message));
    assert.deepEqual(t.there(), ['theirs', 'mine']);
    assert.deepEqual(await t.repo.takeIn(theirs, 'both'), { took: 'merged' });
    await t.repo.push('work');
    assert.deepEqual([t.there().includes('theirs'), t.there().includes('instead')], [true, true]);
  });

  it('what was merged is not gone on from, and a new work takes its place – until somebody pushes to it', async () => {
    const t = await setUp();
    t.repo.merged = git(t.dir, 'rev-parse', 'HEAD');
    git(t.dir, 'checkout', '-q', 'main');
    git(t.dir, 'branch', '-q', '-D', 'work');
    git(t.dir, 'checkout', '-q', '-b', 'work');
    t.commit(t.dir, 'anew');
    await t.repo.push('work');
    assert.deepEqual(t.there(), ['anew']);
    git(t.dir, 'reset', '-q', '--hard', 'main');
    git(t.bare, 'update-ref', 'refs/heads/work', t.repo.merged);
    t.theirs('theirs');
    await assert.rejects(t.repo.push('work'), PushedMeanwhile);
    assert.deepEqual(t.there(), ['theirs', 'mine']);
  });

  it('a branch that is gone from the server and in its way here ("work" for "work/1"): found and gone on from all the same, and what is here stays', async () => {
    const t = await setUp();
    git(t.bare, 'branch', '-q', '-m', 'work', 'work/1');
    const there = await t.repo.onServer('work/1');
    assert.deepEqual([there, git(t.dir, 'rev-parse', 'refs/remotes/upstream/work')], [git(t.bare, 'rev-parse', 'work/1'), there]);
    const theirs = t.commit(t.mate, 'theirs');
    git(t.mate, 'push', '-q', 'origin', 'HEAD:work/1');
    assert.equal(await t.repo.onServer('work/1'), theirs);
    git(t.dir, 'checkout', '-q', '-b', 'later', theirs);
    git(t.dir, 'branch', '-q', '-D', 'work');
    git(t.dir, 'branch', '-q', '-m', 'work/1');
    const mine = t.commit(t.dir, 'more');
    await t.repo.push('work/1');
    assert.equal(git(t.bare, 'rev-parse', 'work/1'), mine);
  });

  it('the server\'s branch is not as it was, and cannot be read: that is said, not that somebody pushed', async () => {
    const t = await setUp();
    t.theirs('theirs');
    t.commit(t.dir, 'more');
    // (the push goes to the server, what is asked goes elsewhere)
    git(t.dir, 'remote', 'set-url', '--push', 'upstream', t.bare);
    git(t.dir, 'remote', 'set-url', 'upstream', pathToFileURL(join(t.dir, 'nowhere.git')).href);
    await assert.rejects(t.repo.push('work'), (e: unknown) => !(e instanceof PushedMeanwhile) && /^work on the server is not as it was last fetched, and it could not be read now\. Nothing was pushed/.test((e as Error).message));
    assert.deepEqual(t.there(), ['theirs', 'mine']);
  });

  it('deleted on the server, and still known here: it is put there again', async () => {
    const t = await setUp();
    git(t.bare, 'branch', '-q', '-D', 'work');
    assert.equal(await t.repo.onServer('work'), '');
    t.commit(t.dir, 'more');
    await t.repo.push('work');
    assert.deepEqual(t.there(), ['more', 'mine']);
  });

  it('a server that cannot be reached is said to be that', async () => {
    const t = await setUp();
    git(t.dir, 'remote', 'set-url', 'upstream', pathToFileURL(join(t.dir, 'nowhere.git')).href);
    await assert.rejects(t.repo.push('work'), (e: unknown) => !(e instanceof PushedMeanwhile) && /^git push failed \(\d+\): .*nowhere\.git/s.test((e as Error).message));
    assert.equal(await t.repo.onServer('work'), undefined);
  });

  it('a shallow clone of one branch: the branch on the server is found, gone on from and pushed', async () => {
    const t = await setUp();
    const dir = join(t.dir, '..', 'shallow');
    git(t.bare, 'clone', '-q', '--depth', '1', '--single-branch', '-b', 'main', pathToFileURL(t.bare).href, dir);
    const repo = new GitRepo(dir);
    const there = await repo.onServer('work');
    assert.equal(there, git(t.bare, 'rev-parse', 'work'));
    git(dir, 'checkout', '-q', '-b', 'work', 'refs/remotes/origin/work');
    for (const m of ['one', 'two']) {
      t.commit(dir, m);
      await repo.push('work');
    }
    assert.deepEqual(t.there(), ['two', 'one', 'mine']);
  });
});

describe('what others pushed, taken into the folder', () => {
  // (its lines, not its bytes: a merge that cannot start puts a staged file back itself, with the line ends core.autocrlf says)
  const state = (dir: string) => [git(dir, 'rev-parse', 'HEAD'), git(dir, 'status', '--porcelain'), readFileSync(join(dir, 'a.txt'), 'utf8').replaceAll('\r\n', '\n')];

  it('only there: brought up to it, with the person\'s other changes left alone', async () => {
    const t = await setUp();
    const theirs = t.theirs('theirs', 'theirs.txt');
    writeFileSync(join(t.dir, 'a.txt'), 'not committed\n');
    await t.repo.onServer('work');
    assert.deepEqual(await t.repo.takeIn('refs/remotes/upstream/work', 'both'), { took: 'up' });
    assert.deepEqual([git(t.dir, 'rev-parse', 'HEAD'), git(t.dir, 'status', '--porcelain')], [theirs, 'M a.txt']);
  });

  it('the same lines, a file changed here and not committed, a history of its own: why and which files – the folder is as it was', async () => {
    const t = await setUp();
    t.theirs('theirs', 'a.txt', '1\n2\n3\ntheirs\n5\n6\n7\n8\n9\n');
    await t.repo.onServer('work');
    // not committed, nothing of its own
    writeFileSync(join(t.dir, 'a.txt'), 'not committed\n');
    let was = state(t.dir);
    const dirty = await t.repo.takeIn('refs/remotes/upstream/work', 'both');
    assert.deepEqual([dirty.files, dirty.conflict, state(t.dir)], [['a.txt'], false, was]);
    // … and with a commit of its own, staged
    git(t.dir, 'commit', '-q', '--allow-empty', '-m', 'more');
    git(t.dir, 'add', 'a.txt');
    was = state(t.dir);
    const staged = await t.repo.takeIn('refs/remotes/upstream/work', 'both');
    assert.deepEqual([staged.files, staged.conflict, state(t.dir)], [['a.txt'], false, was]);
    // the same line in both
    git(t.dir, 'reset', '-q', '--hard');
    t.commit(t.dir, 'mine too', 'a.txt', '1\n2\n3\nmine\n5\n6\n7\n8\n9\n');
    writeFileSync(join(t.dir, 'b.txt'), 'not committed\n');
    was = state(t.dir);
    const both = await t.repo.takeIn('refs/remotes/upstream/work', 'both');
    assert.deepEqual([both.files, both.conflict, state(t.dir)], [['a.txt'], true, was]);
    // a branch that shares nothing with this one
    git(t.mate, 'checkout', '-q', '--orphan', 'alone');
    t.commit(t.mate, 'alone');
    git(t.mate, 'push', '-q', 'origin', 'alone');
    await t.repo.onServer('alone');
    const alone = await t.repo.takeIn('refs/remotes/upstream/alone', 'both');
    assert.deepEqual([/unrelated histories/.test(alone.why!), alone.files, alone.conflict, state(t.dir)], [true, [], false, was]);
  });

  it('a merge, a rebase or a cherry-pick somebody has open there is theirs, its conflicts resolved or not: nothing is merged over it, and nothing of it goes', async () => {
    const t = await setUp();
    git(t.dir, 'checkout', '-q', '-b', 'other', 'HEAD~1');
    t.commit(t.dir, 'other', 'a.txt', 'other\n');
    git(t.dir, 'checkout', '-q', 'work');
    const mine = t.commit(t.dir, 'mine too', 'a.txt', 'mine\n');
    const theirs = t.theirs('theirs', 'theirs.txt');
    await t.repo.onServer('work');
    for (const [what, onto] of [['merge', 'other'], ['cherry-pick', 'other'], ['rebase', 'other']] as const) for (const resolved of [false, true]) {
      assert.throws(() => git(t.dir, what, onto), what);
      if (resolved) {
        writeFileSync(join(t.dir, 'a.txt'), 'an hour of work\n');
        git(t.dir, 'add', 'a.txt');
      }
      const was = state(t.dir);
      await assert.rejects(t.repo.takeIn(theirs, 'both'), (e: unknown) => (e as Error).message.startsWith(`a ${what} is not finished in ${t.dir} – `));
      assert.deepEqual(state(t.dir), was, `${what}, resolved: ${resolved}`);
      git(t.dir, what, '--abort');
      assert.equal(git(t.dir, 'rev-parse', 'HEAD'), mine);
    }
    assert.deepEqual(await t.repo.takeIn(theirs, 'both'), { took: 'merged' });
  });

  it('git stops in the middle – it cannot write one of the files: what it left there is said', async () => {
    const t = await setUp();
    for (const f of ['aaa.txt', 'zzz.txt']) writeFileSync(join(t.mate, f), 'theirs\n');
    const theirs = t.theirs('theirs', 'b.txt', 'theirs\n');
    await t.repo.onServer('work');
    // (a file another program has open, on Windows; here a filter of git's that fails)
    writeFileSync(join(t.dir, '.git', 'info', 'attributes'), 'b.txt filter=no\n');
    for (const [k, v] of [['smudge', 'exit 1'], ['clean', 'cat'], ['required', 'true']]) git(t.dir, 'config', `filter.no.${k}`, v!);
    writeFileSync(join(t.dir, 'mine.txt'), 'not committed\n');
    const r = await t.repo.takeIn(theirs, 'both');
    assert.deepEqual([r.took, r.left?.sort(), existsSync(join(t.dir, 'aaa.txt'))], [undefined, ['aaa.txt', 'b.txt'], true]);
  });
});
