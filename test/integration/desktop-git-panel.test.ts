import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { afterCommit, gitBranches, gitCheckout, gitChanges, gitCommit, gitCreateBranch, gitDiscard, gitFilesDiff, gitPull, gitPush, gitStage, gitStatus, stagedDiff, type GitStatus } from '../../src/desktop/git-panel.js';
import { sharedBranch } from '../../src/integrations/gitlab.js';
import { askUser, desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { tmpProject } from '../helpers.js';
import { gitHttpServer } from '../git-http-server.js';

/**
 * The Git panel of a session against real repositories: what it reads (branch, upstream, files,
 * staged, renames, conflicts, the last commits) and what it does (stage, commit, pull – fast-forward
 * only –, push, switch branch); through the service: not while a session works in the folder, and
 * the commit message written by a model.
 */

const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const ident = (cwd: string) => {
  run(cwd, 'config', 'user.name', 'Dev');
  run(cwd, 'config', 'user.email', 'dev@example.com');
  // the files as written (Windows runners check out with autocrlf=true)
  run(cwd, 'config', 'core.autocrlf', 'false');
};
/** a repository with one commit (and its identity) */
function repo(files: Record<string, string> = { 'a.txt': 'a\n' }): string {
  const root = tmpProject(files, { prefix: 'k-gitp-' });
  run(root, 'init', '-q', '-b', 'main');
  ident(root);
  run(root, 'add', '-A');
  run(root, 'commit', '-qm', 'init');
  return root;
}
describe('a changed file of the Git panel as a diff (a click on its name)', () => {
  it('a changed file against the last commit – staged and not, together; a new file as all added lines; a renamed one from its old name', async () => {
    const root = repo({ 'a.txt': 'one\ntwo\n', 'old.txt': 'kept\n' });
    writeFileSync(join(root, 'a.txt'), 'one\nTWO\n');
    run(root, 'add', 'a.txt');
    writeFileSync(join(root, 'a.txt'), 'one\nTWO\nthree\n');
    writeFileSync(join(root, 'new.txt'), 'fresh\n');
    run(root, 'mv', 'old.txt', 'moved.txt');
    const a = (await gitFilesDiff(root, [{ path: 'a.txt' }]))[0].diff;
    assert.match(a, /^-two$/m);
    assert.match(a, /^\+TWO$/m);
    assert.match(a, /^\+three$/m, 'what is not staged too');
    assert.match((await gitFilesDiff(root, [{ path: 'new.txt', fresh: true }]))[0].diff, /^\+fresh$/m);
    assert.match((await gitFilesDiff(root, [{ path: 'moved.txt', from: 'old.txt' }]))[0].diff, /rename from old\.txt/);
    // no path: every changed file in one diff (the Changes window) – the tracked ones, the rename, the new file
    const all = (await gitChanges(root)).diff;
    assert.deepEqual([...all.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]).sort(), ['a.txt', 'new.txt', 'old.txt'].sort());
    assert.match(all, /^\+TWO$/m);
    assert.match(all, /^\+fresh$/m);
    assert.match(all, /rename to moved\.txt/);
  });
  it('the Changes window with thousands of new files opens at once: each new file read here (no git each), the rest named; a new file as git shows it', async () => {
    const root = repo({ 'a.txt': 'one\n' });
    writeFileSync(join(root, 'a.txt'), 'two\n');
    mkdirSync(join(root, 'many'));
    for (let i = 0; i < 3000; i++) writeFileSync(join(root, 'many', `f${String(i).padStart(4, '0')}.txt`), `line ${i}\nsecond\n`);
    writeFileSync(join(root, 'bin.dat'), Buffer.from([1, 0, 2]));
    writeFileSync(join(root, 'nonl.txt'), 'no newline');
    const t0 = Date.now();
    const { diff: all, later } = await gitChanges(root, 40_000);
    const took = Date.now() - t0;
    assert.ok(took < 8000, `at once: ${took} ms`);
    assert.match(all, /^\+two$/m, 'the tracked change first');
    assert.match(all, /diff --git a\/bin\.dat b\/bin\.dat\nnew file mode 100644\nBinary files \/dev\/null and b\/bin\.dat differ/);
    assert.match(all, /\+\+\+ b\/many\/f0000\.txt\n@@ -0,0 \+1,2 @@\n\+line 0\n\+second\n/);
    assert.ok(later!.length > 2000 && later!.every((f) => /^(many\/f\d+|nonl)\.txt$/.test(f.path)), 'the rest named, not read');
    // (as many as there are, with all the room there is: not each one is opened before the window is)
    const most = await gitChanges(root);
    assert.ok(most.later!.length >= 3000 - 2016 && most.later!.length + [...most.diff.matchAll(/^diff --git /gm)].length === 3003, String(most.later!.length));
    assert.ok(most.later!.every((f) => f.fresh && f.at === most.diff.length), 'after all that were read');
    // the same as git shows for one file: its own diff by its path
    assert.match((await gitFilesDiff(root, [{ path: 'nonl.txt', fresh: true }]))[0].diff, /\+no newline\n\\ No newline at end of file/);
    const small = repo({ 'x.txt': 'x\n' });
    writeFileSync(join(small, 'nonl.txt'), 'no newline');
    assert.match((await gitChanges(small)).diff, /@@ -0,0 \+1 @@\n\+no newline\n\\ No newline at end of file/);
  });

});

/** a bare "server" and a clone of it that tracks main */
function withServer(): { bare: string; root: string } {
  const base = tmpProject({}, { prefix: 'k-gitp-srv-' });
  const bare = join(base, 'srv.git');
  mkdirSync(bare);
  run(bare, 'init', '-q', '--bare', '-b', 'main');
  const seed = repo({ 'a.txt': 'a\n' });
  run(seed, 'push', '-q', bare, 'main');
  const root = join(base, 'work');
  run(base, 'clone', '-q', bare, root);
  ident(root);
  return { bare, root };
}
const ok = (s: GitStatus) => {
  assert.ok(s.repo, 'a repository');
  return s as Extract<GitStatus, { repo: true }>;
};
const opts = { askpassDir: join(tmpProject({}, { prefix: 'k-gitp-ask-' }), 'bin') };

describe('Git panel: what it reads', () => {
  it('not a repository; a missing folder', async () => {
    assert.deepEqual(await gitStatus(tmpProject({ 'x.txt': 'x' }, { prefix: 'k-gitp-norepo-' })), { repo: false, why: 'not a git repository' });
    assert.deepEqual(await gitStatus('/no/such/folder/k-gitp'), { repo: false, why: 'the folder does not exist' });
  });

  it('a clean repository: its branch, no upstream, its commits, no files', async () => {
    const root = repo();
    run(root, 'commit', '-q', '--allow-empty', '-m', 'second');
    const s = ok(await gitStatus(root));
    assert.deepEqual([s.branch, s.upstream, s.ahead, s.behind, s.empty, s.files.length, s.remotes], ['main', undefined, 0, 0, false, 0, []]);
    assert.deepEqual(s.commits.map((c) => [c.subject, c.author]), [['second', 'Dev'], ['init', 'Dev']]);
    assert.match(s.commits[0].sha, /^[0-9a-f]{7,}$/);
    assert.ok(!Number.isNaN(Date.parse(s.commits[0].at)));
  });

  it('changed, new, deleted, renamed (staged), binary files and names with spaces and Turkish letters – with their line counts', async () => {
    const root = repo({ 'src/a b.java': 'one\ntwo\n', 'old.c': 'int a;\nint b;\nint c;\n', 'gone.txt': 'x\n', 'img.bin': 'x' });
    writeFileSync(join(root, 'src/a b.java'), 'one\nTWO\nthree\n');
    writeFileSync(join(root, 'ğüşıöç.txt'), 'yeni\n');
    rmSync(join(root, 'gone.txt'));
    run(root, 'mv', 'old.c', 'new.c');
    writeFileSync(join(root, 'img.bin'), Buffer.from([0, 1, 2, 0, 255]));
    const s = ok(await gitStatus(root));
    const by = new Map(s.files.map((f) => [f.path, f]));
    assert.deepEqual([...by.keys()].sort(), ['gone.txt', 'img.bin', 'new.c', 'src/a b.java', 'ğüşıöç.txt'].sort());
    assert.deepEqual([by.get('src/a b.java')!.work, by.get('src/a b.java')!.added, by.get('src/a b.java')!.removed], ['M', 2, 1]);
    assert.deepEqual([by.get('gone.txt')!.work, by.get('gone.txt')!.removed], ['D', 1]);
    assert.deepEqual([by.get('new.c')!.index, by.get('new.c')!.from, by.get('new.c')!.staged], ['R', 'old.c', true]);
    assert.deepEqual([by.get('ğüşıöç.txt')!.untracked, by.get('ğüşıöç.txt')!.staged], [true, false]);
    assert.equal(by.get('img.bin')!.binary, true);
  });

  it('discard: only the files given go back to the last commit – changed, deleted, staged and not, a staged new file and an untracked one are removed, a rename gets its old name; the others stay', async () => {
    const root = repo({ 'keep.txt': 'keep\n', 'mod.txt': 'one\n', 'both.txt': 'a\n', 'gone.txt': 'x\n', 'old name.c': 'int a;\n', 'dir/deep.txt': 'deep\n' });
    writeFileSync(join(root, 'keep.txt'), 'keep CHANGED\n');
    writeFileSync(join(root, 'mod.txt'), 'two\n');
    writeFileSync(join(root, 'both.txt'), 'b\n');
    run(root, 'add', 'both.txt');
    writeFileSync(join(root, 'both.txt'), 'c\n');
    rmSync(join(root, 'gone.txt'));
    run(root, 'mv', 'old name.c', 'new name.c');
    writeFileSync(join(root, 'yeni ölçü.txt'), 'new\n');
    run(root, 'add', 'yeni ölçü.txt');
    mkdirSync(join(root, 'fresh'), { recursive: true });
    writeFileSync(join(root, 'fresh', 'ğüş.txt'), 'yeni\n');
    writeFileSync(join(root, 'dir', 'deep.txt'), 'DEEP\n');
    const all = ok(await gitStatus(root)).files.map((f) => f.path).sort();
    const picked = all.filter((p) => !['keep.txt', 'dir/deep.txt'].includes(p));
    const r = await gitDiscard(root, picked);
    assert.deepEqual(r.removed.sort(), ['fresh/ğüş.txt', 'new name.c', 'yeni ölçü.txt'].sort());
    assert.ok(r.restored.includes('old name.c'), 'the rename: its old name back');
    const after = ok(await gitStatus(root)).files.map((f) => f.path).sort();
    assert.deepEqual(after, ['dir/deep.txt', 'keep.txt'], 'only the files not given are still changed');
    assert.deepEqual(['mod.txt', 'both.txt', 'gone.txt', 'old name.c'].map((p) => readFileSync(join(root, p), 'utf8')), ['one\n', 'a\n', 'x\n', 'int a;\n']);
    assert.deepEqual([readFileSync(join(root, 'keep.txt'), 'utf8'), readFileSync(join(root, 'dir/deep.txt'), 'utf8')], ['keep CHANGED\n', 'DEEP\n'], 'the others as they were');
    for (const p of ['new name.c', 'yeni ölçü.txt', 'fresh']) assert.throws(() => readFileSync(join(root, p)), `${p} is gone`);
    // a file with no change, nothing given, a conflict: refused
    await assert.rejects(gitDiscard(root, ['mod.txt']), /mod\.txt has no change to discard/);
    await assert.rejects(gitDiscard(root, []), /no file given/);
  });

  it('a repository with no commit yet: everything new; stage and unstage work before the first commit; the first commit', async () => {
    const root = tmpProject({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { prefix: 'k-gitp-empty-' });
    run(root, 'init', '-q', '-b', 'main');
    ident(root);
    let s = ok(await gitStatus(root));
    assert.deepEqual([s.empty, s.branch, s.commits, s.files.every((f) => f.untracked)], [true, 'main', [], true]);
    await gitStage(root, ['a.txt', 'b.txt'], true);
    s = ok(await gitStatus(root));
    assert.deepEqual(s.files.map((f) => [f.path, f.staged, f.added]), [['a.txt', true, 1], ['b.txt', true, 1]]);
    await gitStage(root, ['b.txt'], false);
    s = ok(await gitStatus(root));
    assert.deepEqual(s.files.map((f) => [f.path, f.staged]), [['a.txt', true], ['b.txt', false]]);
    assert.deepEqual((await stagedDiff(root)).files, ['a.txt']);
    const c = await gitCommit(root, 'feat: the first file');
    s = ok(await gitStatus(root));
    assert.deepEqual([s.empty, s.commits[0].subject, s.commits[0].sha, s.files.map((f) => f.path)], [false, 'feat: the first file', c.sha, ['b.txt']]);
  });

  it('a detached HEAD; a merge with a conflict (the file is marked; a commit is refused until it is resolved)', async () => {
    const root = repo({ 'a.txt': 'base\n' });
    run(root, 'checkout', '-q', '--detach');
    const d = ok(await gitStatus(root));
    assert.deepEqual([d.branch, typeof d.detached], [undefined, 'string']);
    run(root, 'checkout', '-q', 'main');
    run(root, 'checkout', '-q', '-b', 'other');
    writeFileSync(join(root, 'a.txt'), 'other\n');
    run(root, 'commit', '-qam', 'other');
    run(root, 'checkout', '-q', 'main');
    writeFileSync(join(root, 'a.txt'), 'main\n');
    run(root, 'commit', '-qam', 'main');
    try {
      run(root, 'merge', '-q', 'other');
    } catch {
      /* the conflict */
    }
    const s = ok(await gitStatus(root));
    assert.equal(s.inProgress, 'merge');
    assert.deepEqual(s.files.map((f) => [f.path, f.conflict]), [['a.txt', true]]);
    await assert.rejects(() => gitCommit(root, 'fix: merge'), /conflicts – resolve them first/);
  });
});

describe('Git panel: what it does', () => {
  it('commit: only what is staged; an empty message and nothing staged are refused; git without a name says how to set it', async () => {
    const root = repo({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    writeFileSync(join(root, 'a.txt'), 'A\n');
    writeFileSync(join(root, 'b.txt'), 'B\n');
    await assert.rejects(() => gitCommit(root, 'fix: x'), /nothing is staged/);
    await gitStage(root, ['a.txt'], true);
    await assert.rejects(() => gitCommit(root, '  \n '), /write the commit message/);
    const c = await gitCommit(root, 'fix: upper a\r\n\r\nbody line\r\n');
    assert.equal(run(root, 'log', '-1', '--format=%B').trim(), 'fix: upper a\n\nbody line');
    assert.equal(run(root, 'show', '--name-only', '--format=', 'HEAD').trim(), 'a.txt', 'only the staged file');
    assert.equal(ok(await gitStatus(root)).commits[0].sha, c.sha);
    assert.deepEqual(ok(await gitStatus(root)).files.map((f) => f.path), ['b.txt']);
    // an empty name: git refuses, and the panel says what to do
    await gitStage(root, ['b.txt'], true);
    run(root, 'config', 'user.name', '');
    await assert.rejects(() => gitCommit(root, 'fix: b'), /git does not know who you are: set your name and e-mail once/);
    await assert.rejects(() => gitStage(root, [], true), /no file given/);
  });

  it('branches: listed with the current one; switch; an unknown one and one that would lose a change are refused', async () => {
    const root = repo();
    run(root, 'branch', 'feature/x');
    assert.deepEqual(await gitBranches(root), { current: 'main', branches: ['feature/x', 'main'] });
    await gitCheckout(root, 'feature/x');
    assert.equal(ok(await gitStatus(root)).branch, 'feature/x');
    await assert.rejects(() => gitCheckout(root, 'nope'), /no local branch nope/);
    await assert.rejects(() => gitCheckout(root, ''), /which branch/);
    // a change git would overwrite on the other branch
    writeFileSync(join(root, 'a.txt'), 'on feature\n');
    run(root, 'commit', '-qam', 'feature');
    writeFileSync(join(root, 'a.txt'), 'not committed\n');
    await assert.rejects(() => gitCheckout(root, 'main'), /could not switch to main/);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'not committed\n', 'the change is kept');
  });

  it('push and pull against a server: ahead, pushed; behind, pulled (fast-forward); diverged and rejected say what to do; a new branch gets its upstream', async () => {
    const { bare, root } = withServer();
    writeFileSync(join(root, 'a.txt'), 'mine\n');
    await gitStage(root, ['a.txt'], true);
    await gitCommit(root, 'fix: mine');
    let s = ok(await gitStatus(root));
    assert.deepEqual([s.upstream, s.ahead, s.behind, s.remotes], ['origin/main', 1, 0, ['origin']]);
    const p = await gitPush(root, opts);
    assert.deepEqual([p.ok, p.ok && p.text], [true, 'pushed main to origin/main']);
    assert.equal(run(bare, 'log', '-1', '--format=%s', 'main').trim(), 'fix: mine');
    assert.equal(ok(await gitStatus(root)).ahead, 0);

    // someone else pushes: behind → pulled
    const other = join(bare, '..', 'other');
    run(join(bare, '..'), 'clone', '-q', bare, other);
    ident(other);
    writeFileSync(join(other, 'b.txt'), 'theirs\n');
    run(other, 'add', '-A');
    run(other, 'commit', '-qm', 'feat: theirs');
    run(other, 'push', '-q');
    const up = await gitPull(root, opts);
    assert.deepEqual([up.ok, up.ok && up.text], [true, 'pulled 1 commit(s) – main is up to date with origin/main']);
    assert.equal(readFileSync(join(root, 'b.txt'), 'utf8'), 'theirs\n');
    const again = await gitPull(root, opts);
    assert.deepEqual([again.ok, again.ok && again.text], [true, 'main is up to date with origin/main']);

    // both sides commit: push is rejected (pull first), pull does not merge (diverged)
    writeFileSync(join(other, 'b.txt'), 'theirs 2\n');
    run(other, 'commit', '-qam', 'feat: theirs 2');
    run(other, 'push', '-q');
    writeFileSync(join(root, 'a.txt'), 'mine 2\n');
    await gitStage(root, ['a.txt'], true);
    await gitCommit(root, 'fix: mine 2');
    const rej = await gitPush(root, opts);
    assert.deepEqual([rej.ok, !rej.ok && rej.error], [false, 'the server has commits your branch does not have – pull first (or force push to replace them)']);
    // force push: only while the server's branch is as last fetched (--force-with-lease) – not yet fetched, refused
    const stale = await gitPush(root, { ...opts, force: true });
    assert.deepEqual([stale.ok, !stale.ok && stale.error], [false, 'the server\'s branch changed since it was last fetched – Update project first, then force push again']);
    assert.equal(run(bare, 'log', '-1', '--format=%s', 'main').trim(), 'feat: theirs 2', 'nothing replaced');
    const div = await gitPull(root, opts);
    assert.equal(div.ok, false);
    assert.match(!div.ok ? div.error : '', /main and origin\/main have diverged \(1 commit\(s\) only here, 1 only there\) – Kurultay does not merge them/);
    s = ok(await gitStatus(root));
    assert.deepEqual([s.ahead, s.behind], [1, 1], 'the fetch updated how far apart they are');
    // fetched: force push replaces the server's branch with this one
    const forced = await gitPush(root, { ...opts, force: true });
    assert.deepEqual([forced.ok, forced.ok && forced.text, forced.command], [true, 'force pushed main to origin/main', 'git push --force-with-lease']);
    assert.equal(run(bare, 'log', '-1', '--format=%s', 'main').trim(), 'fix: mine 2');
  });

  it('a branch without upstream: Pull says to push first, Push sets it; no remote, a detached HEAD are refused', async () => {
    const { bare, root } = withServer();
    run(root, 'checkout', '-q', '--no-track', '-b', 'feature/z');
    const pull = await gitPull(root, opts);
    assert.deepEqual([pull.ok, !pull.ok && pull.error], [false, 'the branch feature/z has no upstream branch – push it first']);
    const push = await gitPush(root, opts);
    assert.deepEqual([push.ok, push.ok && push.text, push.command], [true, 'pushed feature/z to origin/feature/z with git push -u origin feature/z (it was not on the server) – its upstream from now on', 'git push -u origin feature/z']);
    assert.equal(ok(await gitStatus(root)).upstream, 'origin/feature/z');
    assert.ok(run(bare, 'branch', '--list', 'feature/z').includes('feature/z'));
    const lone = repo();
    await assert.rejects(() => gitPush(lone, opts), /no remote to pull from or push to/);
    run(root, 'checkout', '-q', '--detach');
    await assert.rejects(() => gitPush(root, opts), /detached HEAD/);
  });

  it('a new branch: from where the project stands, the changes not committed go with it, it tracks nothing; bad and taken names are refused', async () => {
    const { bare, root } = withServer();
    writeFileSync(join(root, 'a.txt'), 'not committed yet\n');
    const r = await gitCreateBranch(root, '  feature/ABC-12-new-thing ');
    assert.deepEqual(r, { branch: 'feature/ABC-12-new-thing', text: 'on the new branch feature/ABC-12-new-thing – it is only here until you push it' });
    const s = ok(await gitStatus(root));
    assert.deepEqual([s.branch, s.upstream, s.files.map((f) => f.path)], ['feature/ABC-12-new-thing', undefined, ['a.txt']], 'no upstream; the change came along');
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'not committed yet\n');
    for (const bad of ['', '   ', 'has space', 'a..b', 'end/', 'x.lock', 'what?', 'a~1', 'b^', 'c:d', '-dash']) {
      await assert.rejects(() => gitCreateBranch(root, bad), bad.trim() ? /cannot be a branch name/ : /write the name of the new branch/, `"${bad}"`);
    }
    await assert.rejects(() => gitCreateBranch(root, 'main'), /a branch main is there already – switch to it in the branch list/);
    assert.equal(ok(await gitStatus(root)).branch, 'feature/ABC-12-new-thing', 'a refused name changes nothing');
    // its first push puts it on the server under its own name
    await gitStage(root, ['a.txt'], true);
    await gitCommit(root, 'feat: new thing');
    const p = await gitPush(root, opts);
    assert.equal(p.ok, true);
    assert.equal(run(bare, 'log', '-1', '--format=%s', 'feature/ABC-12-new-thing').trim(), 'feat: new thing');
    assert.equal(run(bare, 'log', '-1', '--format=%s', 'main').trim(), 'init', 'main on the server is as it was');
    // before the first commit: the new branch has nothing yet either
    const fresh = tmpProject({ 'x.txt': 'x\n' }, { prefix: 'k-gitp-orphan-' });
    run(fresh, 'init', '-q', '-b', 'main');
    assert.equal((await gitCreateBranch(fresh, 'start')).branch, 'start');
    assert.deepEqual([ok(await gitStatus(fresh)).branch, ok(await gitStatus(fresh)).empty], ['start', true]);
  });

  it('a branch made from another one that tracks it (origin/main): Push puts it under its own name with -u – never onto the branch it came from', async () => {
    const { bare, root } = withServer();
    run(root, 'checkout', '-q', '-b', 'fix/x', 'origin/main');
    assert.equal(ok(await gitStatus(root)).upstream, 'origin/main', 'git made it track main');
    writeFileSync(join(root, 'a.txt'), 'fix\n');
    await gitStage(root, ['a.txt'], true);
    await gitCommit(root, 'fix: x');
    const p = await gitPush(root, opts);
    assert.deepEqual([p.ok, p.ok && p.text, p.command], [true, 'pushed fix/x to origin/fix/x with git push -u origin fix/x (it tracked origin/main, another branch) – its upstream from now on', 'git push -u origin fix/x']);
    assert.equal(run(bare, 'log', '-1', '--format=%s', 'main').trim(), 'init', 'main is untouched');
    assert.equal(run(bare, 'log', '-1', '--format=%s', 'fix/x').trim(), 'fix: x');
    assert.equal(ok(await gitStatus(root)).upstream, 'origin/fix/x');
    // the next push is a plain one to its own upstream
    writeFileSync(join(root, 'a.txt'), 'fix 2\n');
    await gitStage(root, ['a.txt'], true);
    await gitCommit(root, 'fix: x again');
    const again = await gitPush(root, opts);
    assert.deepEqual([again.ok && again.text, again.command], ['pushed fix/x to origin/fix/x', 'git push']);
    // one that follows a local branch: to the server all the same, not into the folder itself
    run(root, 'switch', '-q', '-c', 'fix/y', '--track', 'fix/x');
    assert.equal(afterCommit(await gitStatus(root), 'abc1234').text, 'Committed abc1234 on fix/y: fix/y is not on the server yet – push to share them (Push runs git push -u origin fix/y).');
    const local = await gitPush(root, opts);
    assert.deepEqual([local.ok, local.command], [true, 'git push -u origin fix/y']);
    assert.equal(run(bare, 'rev-parse', 'fix/y'), run(root, 'rev-parse', 'HEAD'));
  });

  it('an upstream gone from the server: the status says so, Pull says to push, Push puts the branch there again', async () => {
    const { bare, root } = withServer();
    run(root, 'checkout', '-q', '--no-track', '-b', 'feature/old');
    await gitPush(root, opts);
    run(bare, 'branch', '-D', 'feature/old');
    run(root, 'fetch', '-q', '--prune');
    const s = ok(await gitStatus(root));
    assert.deepEqual([s.upstream, s.gone], ['origin/feature/old', true]);
    const pull = await gitPull(root, opts);
    assert.deepEqual([pull.ok, !pull.ok && pull.error], [false, 'origin/feature/old is not on the server any more – push feature/old to put it there again']);
    const push = await gitPush(root, opts);
    assert.deepEqual([push.ok, push.ok && push.text], [true, 'pushed feature/old to origin/feature/old with git push -u origin feature/old (origin/feature/old was gone from the server) – its upstream from now on']);
    assert.ok(run(bare, 'branch', '--list', 'feature/old').includes('feature/old'));
    const back = ok(await gitStatus(root));
    assert.deepEqual([back.gone, back.ahead], [undefined, 0]);
  });

  it('after a commit: how many commits are not on the server and the push they take', async () => {
    const { root } = withServer();
    writeFileSync(join(root, 'a.txt'), 'one\n');
    await gitStage(root, ['a.txt'], true);
    const c1 = await gitCommit(root, 'fix: one');
    assert.deepEqual(afterCommit(await gitStatus(root), c1.sha), { text: `Committed ${c1.sha} on main: 1 commit not on the server yet – push to share it (Push runs git push).`, ahead: 1, push: 'git push' });
    writeFileSync(join(root, 'a.txt'), 'two\n');
    await gitStage(root, ['a.txt'], true);
    const c2 = await gitCommit(root, 'fix: two');
    assert.equal((afterCommit(await gitStatus(root), c2.sha)).text, `Committed ${c2.sha} on main: 2 commits not on the server yet – push to share them (Push runs git push).`);
    await gitCreateBranch(root, 'feature/y');
    writeFileSync(join(root, 'a.txt'), 'three\n');
    await gitStage(root, ['a.txt'], true);
    const c3 = await gitCommit(root, 'fix: three');
    const a = afterCommit(await gitStatus(root), c3.sha);
    assert.deepEqual([a.text, a.push], [`Committed ${c3.sha} on feature/y: feature/y is not on the server yet – push to share them (Push runs git push -u origin feature/y).`, 'git push -u origin feature/y']);
    const lone = repo();
    writeFileSync(join(lone, 'a.txt'), 'x\n');
    await gitStage(lone, ['a.txt'], true);
    const c4 = await gitCommit(lone, 'fix: lone');
    assert.deepEqual(afterCommit(await gitStatus(lone), c4.sha), { text: `Committed ${c4.sha} on main – there is no remote to push it to.`, ahead: 0, push: '' });
    // on no branch, with a remote: the remote is not said to be missing
    run(root, 'checkout', '-q', '--detach');
    writeFileSync(join(root, 'a.txt'), 'four\n');
    await gitStage(root, ['a.txt'], true);
    const c5 = await gitCommit(root, 'fix: four');
    assert.deepEqual(afterCommit(await gitStatus(root), c5.sha), { text: `Committed ${c5.sha} – not on a branch yet, and not on the server.`, ahead: 0, push: '' });
  });

  it('shared branches: main, master, dev, develop, development and the merge requests\' target – a feature branch is not', () => {
    for (const b of ['main', 'master', 'dev', 'develop', 'development']) assert.equal(sharedBranch(b), true, b);
    for (const b of ['feature/dev', 'devx', 'fix/main', 'release/1.0', undefined]) assert.equal(sharedBranch(b), false, String(b));
    assert.equal(sharedBranch('release/1.0', 'release/1.0'), true, 'the target branch of the merge requests');
  });

  it('the address of the remote the works go to: origin\'s before the others, none without a remote, never with the password written into it', async () => {
    const root = repo();
    const url = async () => ok(await gitStatus(root)).url;
    assert.equal(await url(), undefined);
    run(root, 'remote', 'add', 'backup', '/srv/a folder (fetch)/x.git');
    assert.deepEqual([ok(await gitStatus(root)).remotes, await url()], [['backup'], '/srv/a folder (fetch)/x.git']);
    run(root, 'remote', 'add', 'origin', 'https://dev:s3cret@git.example.com:8443/team/x.git');
    assert.deepEqual([ok(await gitStatus(root)).remotes, await url()], [['backup', 'origin'], 'https://dev@git.example.com:8443/team/x.git']);
    for (const same of ['git@git.example.com:team/x.git', 'ssh://git@git.example.com:22/team/x.git', 'https://git.example.com:8443/team/x@y.git']) {
      run(root, 'remote', 'set-url', 'origin', same);
      assert.equal(await url(), same);
    }
  });

  it('a server that cannot be reached: the error, no crash', async () => {
    const root = repo();
    run(root, 'remote', 'add', 'origin', join(tmpProject({}, { prefix: 'k-gitp-gone-' }), 'missing.git'));
    const r = await gitPush(root, opts);
    assert.equal(r.ok, false);
    assert.ok(!r.ok && r.error.length > 0);
  });
});

describe('Git panel through the service', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-gitp');
    svc = kit.service();
  });
  after(async () => kit?.close());

  it('stage and commit return the status after; nothing changes while a session works in the folder; a missing folder is refused', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    ident(root);
    writeFileSync(join(root, 'a.txt'), 'A\n');
    const st = (await svc.call('git.stage', { project: root, paths: ['a.txt'], on: true })) as { ok: boolean; status: GitStatus };
    assert.deepEqual([st.ok, ok(st.status).files[0].staged], [true, true]);
    // (the branch is asked – desktop-flow-*.test.ts – and there is no conversation here that keeps the answer)
    const branch = ok(await gitStatus(root)).branch!;
    const c = (await svc.call('git.commit', { project: root, message: 'fix: upper a', stay: true })) as { sha: string; text: string; status: GitStatus };
    assert.equal(ok(c.status).commits[0].sha, c.sha);
    assert.equal(c.text, `Committed ${c.sha} on ${branch} – there is no remote to push it to.`);
    // on a branch of its own
    const made = (await svc.call('git.branch', { project: root, name: 'feature/mine' })) as { ok: boolean; branch: string; status: GitStatus };
    assert.deepEqual([made.ok, made.branch, ok(made.status).branch], [true, 'feature/mine', 'feature/mine']);
    await assert.rejects(() => svc.call('git.branch', { project: root, name: 'bad name' }), /cannot be a branch name/);
    writeFileSync(join(root, 'a.txt'), 'B\n');
    await svc.call('git.stage', { project: root, paths: ['a.txt'], on: true });
    const own = (await svc.call('git.commit', { project: root, message: 'fix: b', stay: true })) as { ok: boolean; sha: string };
    assert.deepEqual([own.ok, typeof own.sha], [true, 'string']);
    await gitCheckout(root, branch);
    await assert.rejects(() => svc.call('git.status', { project: '' }), /which project/);
    await assert.rejects(() => svc.call('git.status', { project: join(root, 'nope') }), /does not exist/);

    // a session works in the folder (it waits for an answer): stage, commit, switch, pull, push, Create merge request wait
    kit.script = ({ step }) => (step === 0 ? askUser('Go on?') : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'work' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    writeFileSync(join(root, 'a.txt'), 'AA\n');
    for (const [m, a] of [['git.stage', { paths: ['a.txt'] }], ['git.commit', { message: 'x' }], ['git.branch', { name: 'feature/later' }], ['git.checkout', { branch: 'main' }], ['git.pull', {}], ['git.push', {}], ['git.request', {}]] as const) {
      await assert.rejects(() => svc.call(m, { project: root, ...a }), /a session works in this folder now/, m);
    }
    // reading is fine
    assert.equal(ok((await svc.call('git.status', { project: root })) as GitStatus).files[0].path, 'a.txt');
    await svc.call('sessions.stop', { id });
    await until(async () => !(await kit.session(svc, id)).running || undefined, 60_000, 'the stop');
  });

  it('a server that asks for a sign-in: the panel is told (to ask the user); a wrong password is asked again; the right one is kept for the next pull and push', async () => {
    const { bare, root } = withServer();
    const srv = await gitHttpServer(join(bare, '..'), 'dev', 's3cret');
    kit.script = () => say('ok');
    const { id } = (await svc.call('sessions.start', { project: root, text: 'look' })) as { id: string };
    await until(async () => !(await kit.session(svc, id)).running || undefined, 60_000, 'the first turn');
    const who = { project: root, session: id };
    try {
      run(root, 'remote', 'set-url', 'origin', `${srv.url}/srv.git`);
      writeFileSync(join(root, 'a.txt'), 'over http\n');
      await svc.call('git.stage', { ...who, paths: ['a.txt'], on: true });
      await svc.call('git.commit', { ...who, message: 'fix: over http', stay: true });
      type Net = { ok: boolean; auth?: string; host?: string; error?: string; text?: string; status: GitStatus };
      const none = (await svc.call('git.push', who)) as Net;
      assert.deepEqual([none.ok, none.auth, none.host], [false, 'https', '127.0.0.1']);
      assert.equal(ok(none.status).ahead, 1, 'the status comes back too');
      const wrong = (await svc.call('git.push', { ...who, user: 'dev', pass: 'nope' })) as Net;
      assert.deepEqual([wrong.ok, wrong.auth], [false, 'https']);
      assert.doesNotMatch(JSON.stringify(wrong), /nope/, 'the password is never in what comes back');
      const right = (await svc.call('git.push', { ...who, user: 'dev', pass: 's3cret' })) as Net;
      assert.deepEqual([right.ok, right.text], [true, 'pushed main to origin/main']);
      assert.equal(run(bare, 'log', '-1', '--format=%s', 'main').trim(), 'fix: over http');
      // kept in memory: the next push and a pull need nothing typed
      writeFileSync(join(root, 'a.txt'), 'again\n');
      await svc.call('git.stage', { ...who, paths: ['a.txt'], on: true });
      await svc.call('git.commit', { ...who, message: 'fix: again' });
      const again = (await svc.call('git.push', who)) as Net;
      assert.deepEqual([again.ok, again.text], [true, 'pushed main to origin/main']);
      const pull = (await svc.call('git.pull', who)) as Net;
      assert.deepEqual([pull.ok, pull.text], [true, 'main is up to date with origin/main']);
      assert.ok(srv.denied() >= 2, 'the server did ask');
      // nothing of the password in the repository's files
      assert.doesNotMatch(readFileSync(join(root, '.git', 'config'), 'utf8'), /s3cret/);
    } finally {
      await srv.close();
    }
  });

  it('the commit message written by a model from what is staged (its fences taken off); nothing staged is refused', async () => {
    const root = kit.project({ 'stock.js': 'export const remove = (s, n) => s - n;\n' });
    ident(root);
    await assert.rejects(() => svc.call('git.message', { project: root }), /nothing is staged/);
    writeFileSync(join(root, 'stock.js'), 'export const remove = (s, n) => (s < n ? false : s - n);\n');
    await svc.call('git.stage', { project: root, paths: ['stock.js'], on: true });
    let asked = '';
    kit.script = ({ req }) => {
      asked = String(req.messages.at(-1)?.content ?? '');
      return say('```\nfix: stock never goes below zero\n```');
    };
    const r = (await svc.call('git.message', { project: root })) as { message: string; model: string };
    assert.equal(r.message, 'fix: stock never goes below zero');
    assert.match(asked, /Conventional Commits form/);
    assert.match(asked, /Files: stock\.js/);
    assert.match(asked, /\+export const remove = \(s, n\) => \(s < n \? false : s - n\);/, 'the staged diff is in the request');
    // a model that thinks first, and longer than a commit message is: its message comes all the same – where the server
    // gives the thoughts beside the answer, which is empty when they are cut (llama.cpp), or in it
    const beside = { contentType: 'application/json', raw: JSON.stringify({ choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: '', reasoning_content: 'The diff changes remove: when s is' } }], usage: { prompt_tokens: 300, completion_tokens: 600 } }) };
    for (const cut of [beside, { content: '<think>The diff changes remove: when s is', finish: 'length' }]) {
      kit.script = ({ req }) => (Number(req.body.max_tokens) < 4000 ? cut : say('<think>Long thoughts.</think>fix: keep the stock at zero or above'));
      assert.equal(((await svc.call('git.message', { project: root })) as { message: string }).message, 'fix: keep the stock at zero or above');
    }
    // … its thoughts without their start, as a model's template begins them
    kit.script = ({ req }) => (Number(req.body.max_tokens) < 4000 ? { content: 'The diff changes remove: when s is', finish: 'length' } : say('Long thoughts.\n</think>\n\nfix: keep the stock at zero'));
    assert.equal(((await svc.call('git.message', { project: root })) as { message: string }).message, 'fix: keep the stock at zero');
    // one that never comes to its end gives no message; a message whose end is cut is one
    kit.script = () => ({ content: 'Goal: the diff changes remove, when s is', finish: 'length' });
    await assert.rejects(() => svc.call('git.message', { project: root }), /the model gave no message – write it yourself/);
    kit.script = () => ({ content: 'fix(stock)!: keep it at zero\n\nThe', finish: 'length' });
    assert.equal(((await svc.call('git.message', { project: root })) as { message: string }).message, 'fix(stock)!: keep it at zero\n\nThe');
  });
});
