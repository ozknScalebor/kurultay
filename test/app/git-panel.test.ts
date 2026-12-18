import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { gitCommitDiff, gitDiscard, gitFileDiff, gitPull, gitPush, gitStage, gitStatus, stagedDiff, type GitStatus } from '../../src/desktop/git-panel.js';
import { askUser, desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { tmpProject } from '../helpers.js';

/**
 * The Git panel beside a session, every path of it: a repository git cannot read, a merge, rebase, cherry-pick or
 * revert left in the middle, the line counts of a file changed twice, the Changes window of a repository with no
 * commit, of an empty, a binary, a very large and a one-line file, Discard in every case (a folder it empties, a
 * conflicted file, not a repository, while a session works there), Pull that git cannot finish, Push and force push
 * against a server that moved – through the panel's functions and through the calls the window makes.
 */

const run = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const ident = (cwd: string) => {
  run(cwd, 'config', 'user.name', 'Dev');
  run(cwd, 'config', 'user.email', 'dev@example.com');
  run(cwd, 'config', 'core.autocrlf', 'false');
};
function repo(files: Record<string, string> = { 'a.txt': 'a\n' }): string {
  const root = tmpProject(files, { prefix: 'k-app-git-' });
  run(root, 'init', '-q', '-b', 'main');
  ident(root);
  run(root, 'add', '-A');
  run(root, 'commit', '-qm', 'init');
  return root;
}
const ok = (s: GitStatus) => {
  assert.ok(s.repo, `a repository: ${JSON.stringify(s)}`);
  return s as Extract<GitStatus, { repo: true }>;
};
/** two lines of history that change the same line of a.txt: main and topic */
function forked(): string {
  const root = repo({ 'a.txt': 'base\n' });
  run(root, 'checkout', '-qb', 'topic');
  writeFileSync(join(root, 'a.txt'), 'topic\n');
  run(root, 'commit', '-qam', 'topic');
  run(root, 'checkout', '-q', 'main');
  writeFileSync(join(root, 'a.txt'), 'main\n');
  run(root, 'commit', '-qam', 'main');
  return root;
}
const fails = (cwd: string, ...args: string[]) => assert.throws(() => run(cwd, ...args));
const opts = { askpassDir: join(tmpProject({}, { prefix: 'k-app-ask-' }), 'bin') };

describe('Git panel: what it reads, every case', () => {
  it('a repository git cannot read (a broken index): the panel says git\'s reason – no crash; the Changes window, Stage and Discard refuse with it too', async () => {
    const root = repo();
    writeFileSync(join(root, '.git', 'index'), 'not an index');
    const st = await gitStatus(root);
    assert.equal(st.repo, false);
    assert.match((st as { why: string }).why, /index/i, JSON.stringify(st));
    await assert.rejects(gitFileDiff(root), /index/i);
    await assert.rejects(gitDiscard(root, ['a.txt']), /not a git repository/);
  });

  it('a merge, a rebase, a cherry-pick and a revert stopped by a conflict: the panel names which one is in the middle, and the conflicted file', async () => {
    const merge = forked();
    fails(merge, 'merge', 'topic');
    assert.deepEqual([ok(await gitStatus(merge)).inProgress, ok(await gitStatus(merge)).files.find((f) => f.path === 'a.txt')?.conflict], ['merge', true]);
    const rebase = forked();
    run(rebase, 'checkout', '-q', 'topic');
    fails(rebase, 'rebase', 'main');
    assert.equal(ok(await gitStatus(rebase)).inProgress, 'rebase');
    const pick = forked();
    fails(pick, 'cherry-pick', 'topic');
    assert.equal(ok(await gitStatus(pick)).inProgress, 'cherry-pick');
    const revert = repo({ 'a.txt': 'one\n' });
    writeFileSync(join(revert, 'a.txt'), 'two\n');
    run(revert, 'commit', '-qam', 'two');
    writeFileSync(join(revert, 'a.txt'), 'three\n');
    run(revert, 'commit', '-qam', 'three');
    fails(revert, 'revert', '--no-edit', 'HEAD~1');
    assert.equal(ok(await gitStatus(revert)).inProgress, 'revert');
    // a clean repository is in the middle of nothing
    assert.equal(ok(await gitStatus(repo())).inProgress, undefined);
  });

  it('a commit with no message in the history: listed with an empty subject; a file changed staged and again not staged: its lines counted together – binary once either part is', async () => {
    const root = repo({ 'a.txt': 'a\n', 'b.dat': 'text\n' });
    run(root, 'commit', '-q', '--allow-empty', '--allow-empty-message', '-m', '');
    const st = ok(await gitStatus(root));
    assert.deepEqual(st.commits.map((c) => c.subject), ['', 'init']);
    // a.txt: one line staged, one more not staged
    writeFileSync(join(root, 'a.txt'), 'a\nb\n');
    run(root, 'add', 'a.txt');
    writeFileSync(join(root, 'a.txt'), 'a\nb\nc\n');
    // b.dat: text staged, then binary not staged
    writeFileSync(join(root, 'b.dat'), 'text\nmore\n');
    run(root, 'add', 'b.dat');
    writeFileSync(join(root, 'b.dat'), Buffer.from([0, 1, 2, 0, 3]));
    const by = new Map(ok(await gitStatus(root)).files.map((f) => [f.path, f]));
    assert.deepEqual([by.get('a.txt')!.added, by.get('a.txt')!.removed, by.get('a.txt')!.staged, by.get('a.txt')!.unstaged], [2, 0, true, true]);
    assert.equal(by.get('b.dat')!.binary, true);
  });
});

describe('the Changes window, every kind of file', () => {
  it('a repository with no commit yet: every file is new – the window and a click on one file both show them; staged ones too', async () => {
    const root = tmpProject({ 'a.txt': 'a\n', 'b.txt': 'b\n' }, { prefix: 'k-app-git-empty-' });
    run(root, 'init', '-q', '-b', 'main');
    ident(root);
    run(root, 'add', 'a.txt');
    const all = (await gitFileDiff(root)).diff;
    assert.match(all, /^\+\+\+ b\/a\.txt$/m, 'the staged one, against nothing');
    assert.match(all, /^\+\+\+ b\/b\.txt$/m, 'the new one');
    assert.match((await gitFileDiff(root, 'a.txt')).diff, /^\+a$/m);
    assert.match((await gitFileDiff(root, 'b.txt')).diff, /^\+b$/m);
  });

  it('new files of every kind: empty, one line, no newline at the end, CRLF lines, binary, larger than 2 MB, and a folder git lists (a repository inside)', async () => {
    const root = repo();
    writeFileSync(join(root, 'empty.txt'), '');
    writeFileSync(join(root, 'one.txt'), 'only\n');
    writeFileSync(join(root, 'noeol.txt'), 'x\ny');
    writeFileSync(join(root, 'crlf.txt'), 'p\r\nq\r\n');
    writeFileSync(join(root, 'bin.dat'), Buffer.from([1, 0, 2, 0]));
    writeFileSync(join(root, 'big.log'), 'x'.repeat(2_100_000));
    // a repository inside the project (git lists its folder as one new path)
    mkdirSync(join(root, 'inner'));
    run(join(root, 'inner'), 'init', '-q');
    const d = (await gitFileDiff(root)).diff;
    // one file's part of the window's text (the newline before the next file's head is the next file's)
    const part = (p: string) => `${d.slice(d.indexOf(`diff --git a/${p} b/${p}`)).split(/\ndiff --git /)[0].replace(/\n$/, '')}\n`;
    assert.equal(part('empty.txt'), 'diff --git a/empty.txt b/empty.txt\nnew file mode 100644\n', 'an empty file: its head only');
    assert.match(part('one.txt'), /@@ -0,0 \+1 @@\n\+only\n$/);
    assert.match(part('noeol.txt'), /@@ -0,0 \+1,2 @@\n\+x\n\+y\n\\ No newline at end of file\n$/);
    assert.match(part('crlf.txt'), /@@ -0,0 \+1,2 @@\n\+p\n\+q\n$/, 'CRLF lines as lines');
    assert.match(part('bin.dat'), /Binary files \/dev\/null and b\/bin\.dat differ/);
    assert.match(part('big.log'), /\(a large file: 2051 KB – not shown\)/);
    assert.ok(!d.includes('diff --git a/inner'), 'a folder is not read as a file');
  });

  it('what is staged, for the model that writes the commit message: cut at its limit, the rest counted; a repository with no commit; a click on a file that is not changed is refused', async () => {
    const root = repo();
    writeFileSync(join(root, 'long.txt'), 'line\n'.repeat(2000));
    run(root, 'add', 'long.txt');
    const s = await stagedDiff(root, 500);
    assert.deepEqual(s.files, ['long.txt']);
    assert.match(s.diff, /\n… \(cut: \d+ more characters\)$/);
    assert.ok(s.diff.length < 560);
    const fresh = tmpProject({ 'x.txt': 'x\n' }, { prefix: 'k-app-git-new-' });
    run(fresh, 'init', '-q', '-b', 'main');
    run(fresh, 'add', 'x.txt');
    assert.deepEqual((await stagedDiff(fresh)).files, ['x.txt']);
    await assert.rejects(gitFileDiff(root, 'a.txt'), /a\.txt has no change/);
    await assert.rejects(gitFileDiff(join(root, 'nope')), /./);
  });
});

describe('a commit of the list, as a diff', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-gitshow');
    svc = kit.service();
  });
  after(async () => kit?.close());
  it('what it changed against the one before (a rename as one), the first commit as all it added; its id, name, author and time; nothing of the work tree', async () => {
    const root = repo({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    const first = run(root, 'rev-parse', '--short', 'HEAD').trim();
    writeFileSync(join(root, 'a.txt'), 'a\nmore\n');
    run(root, 'mv', 'b.txt', 'c.txt');
    run(root, 'commit', '-qam', 'feat: more and a rename');
    const sha = run(root, 'rev-parse', '--short', 'HEAD').trim();
    // not committed: not part of any commit's diff
    writeFileSync(join(root, 'a.txt'), 'a\nmore\nnot committed\n');
    const c = await gitCommitDiff(root, sha);
    assert.equal(c.sha, sha);
    assert.equal(c.subject, 'feat: more and a rename');
    assert.equal(c.author, 'Dev');
    assert.ok(!Number.isNaN(Date.parse(c.at)));
    assert.match(c.diff, /^\+more$/m);
    assert.match(c.diff, /^rename from b\.txt$/m);
    assert.doesNotMatch(c.diff, /not committed/);
    assert.doesNotMatch(c.diff, /^commit /m, 'the diff only, not the header');
    const root0 = await gitCommitDiff(root, first);
    assert.equal(root0.subject, 'init');
    assert.match(root0.diff, /^\+\+\+ b\/a\.txt$/m);
    assert.match(root0.diff, /^\+\+\+ b\/b\.txt$/m);
  });

  it('refused: not a commit id (an option, a range, a path), an id that is not here, a tree or a blob', async () => {
    const root = repo();
    for (const bad of ['--output=/tmp/x', 'HEAD~1..HEAD', 'a.txt', 'main', '']) await assert.rejects(() => gitCommitDiff(root, bad), /^Error: not a commit id$/, bad);
    await assert.rejects(() => gitCommitDiff(root, 'deadbeef'), /^Error: no commit deadbeef here$/);
    const tree = run(root, 'rev-parse', 'HEAD^{tree}').trim();
    await assert.rejects(() => gitCommitDiff(root, tree), /no commit .* here/);
  });

  it('through the window\'s call (git.show): a commit of the panel\'s list', async () => {
    const root = repo({ 'x.txt': 'x\n' });
    writeFileSync(join(root, 'x.txt'), 'y\n');
    run(root, 'commit', '-qam', 'fix: y');
    const st = ok(await gitStatus(root));
    const r = (await svc.call('git.show', { project: root, sha: st.commits[0].sha })) as { subject: string; diff: string };
    assert.equal(r.subject, 'fix: y');
    assert.match(r.diff, /^-x$/m);
    assert.match(r.diff, /^\+y$/m);
    await assert.rejects(() => svc.call('git.show', { project: root, sha: 'zz' }), /not a commit id/);
  });
});

describe('Discard, every case', () => {
  it('a new file deep in new folders: the file and the folders it leaves empty go – a folder with something else in it stays', async () => {
    const root = repo();
    mkdirSync(join(root, 'n1', 'n2', 'n3'), { recursive: true });
    writeFileSync(join(root, 'n1', 'n2', 'n3', 'new.txt'), 'x\n');
    writeFileSync(join(root, 'n1', 'keep.txt'), 'keep\n');
    const r = await gitDiscard(root, ['n1/n2/n3/new.txt']);
    assert.deepEqual(r.removed, ['n1/n2/n3/new.txt']);
    assert.ok(!existsSync(join(root, 'n1', 'n2')), 'the folders it emptied are gone');
    assert.equal(readFileSync(join(root, 'n1', 'keep.txt'), 'utf8'), 'keep\n', 'the folder with another file stays');
  });

  it('refused: a file with a merge conflict (resolve it first), a path that is not changed, no file, not a repository – and nothing is touched', async () => {
    const root = forked();
    writeFileSync(join(root, 'other.txt'), 'mine\n');
    fails(root, 'merge', 'topic');
    await assert.rejects(gitDiscard(root, ['other.txt', 'a.txt']), /a\.txt has a merge conflict – resolve it first/);
    assert.equal(readFileSync(join(root, 'other.txt'), 'utf8'), 'mine\n', 'nothing discarded when one is refused');
    await assert.rejects(gitDiscard(root, ['nothere.txt']), /nothere\.txt has no change to discard/);
    await assert.rejects(gitDiscard(root, []), /no file given/);
    await assert.rejects(gitDiscard(tmpProject({}, { prefix: 'k-app-nogit-' }), ['a.txt']), /not a git repository/);
  });

  it('Stage refuses a repository git cannot read; Stage of a file and Stage off put it in and out', async () => {
    const root = repo();
    writeFileSync(join(root, 'a.txt'), 'A\n');
    await gitStage(root, ['a.txt'], true);
    assert.equal(ok(await gitStatus(root)).files[0].staged, true);
    await gitStage(root, ['a.txt'], false);
    assert.equal(ok(await gitStatus(root)).files[0].staged, false);
    writeFileSync(join(root, '.git', 'index'), 'broken');
    await assert.rejects(gitStage(root, ['a.txt'], true), /./);
  });
});

describe('Pull and Push when the server moved', () => {
  function served() {
    const base = tmpProject({}, { prefix: 'k-app-srv-' });
    const bare = join(base, 'srv.git');
    mkdirSync(bare);
    run(bare, 'init', '-q', '--bare', '-b', 'main');
    const seed = repo({ 'a.txt': 'a\n' });
    run(seed, 'push', '-q', bare, 'main');
    const clone = (name: string) => {
      const d = join(base, name);
      run(base, 'clone', '-q', bare, d);
      ident(d);
      return d;
    };
    return { bare, clone };
  }

  it('Pull that git cannot finish: behind the server with a change of your own to the same file – git\'s reason is said, the change kept', async () => {
    const { clone } = served();
    const mine = clone('mine');
    const other = clone('other');
    writeFileSync(join(other, 'a.txt'), 'theirs\n');
    run(other, 'commit', '-qam', 'theirs');
    run(other, 'push', '-q');
    writeFileSync(join(mine, 'a.txt'), 'my unfinished words\n');
    const r = await gitPull(mine, opts);
    assert.equal(r.ok, false);
    assert.equal((r as { error: string }).error, 'could not pull: Your local changes to the following files would be overwritten by merge: a.txt Please commit your changes or stash them before you merge.');
    assert.equal(readFileSync(join(mine, 'a.txt'), 'utf8'), 'my unfinished words\n');
  });

  it('a server that is gone: Pull and Push say git\'s reason, ask no sign-in', async () => {
    const { bare, clone } = served();
    const mine = clone('mine');
    rmSync(bare, { recursive: true, force: true });
    const p = await gitPull(mine, opts);
    assert.equal(p.ok, false);
    assert.ok(!('auth' in p) || !(p as { auth?: unknown }).auth, 'no sign-in asked');
    writeFileSync(join(mine, 'a.txt'), 'b\n');
    run(mine, 'commit', '-qam', 'b');
    const q = await gitPush(mine, opts);
    assert.equal(q.ok, false);
    assert.equal((q as { command?: string }).command, 'git push');
    assert.ok(!(q as { auth?: unknown }).auth);
  });

  it('Push when the server has commits you do not: pull first (or force); force push replaces them only while the server is as last fetched', async () => {
    const { bare, clone } = served();
    const mine = clone('mine');
    const other = clone('other');
    writeFileSync(join(other, 'a.txt'), 'theirs\n');
    run(other, 'commit', '-qam', 'theirs');
    run(other, 'push', '-q');
    writeFileSync(join(mine, 'b.txt'), 'mine\n');
    run(mine, 'add', 'b.txt');
    run(mine, 'commit', '-qm', 'mine');
    const plain = await gitPush(mine, opts);
    assert.deepEqual([plain.ok, (plain as { error: string }).error], [false, 'the server has commits your branch does not have – pull first (or force push to replace them)']);
    // force, but the server is not as last fetched here (never fetched since): refused – their commit is not lost
    run(mine, 'fetch', '-q');
    writeFileSync(join(other, 'a.txt'), 'theirs again\n');
    run(other, 'commit', '-qam', 'theirs again');
    run(other, 'push', '-q');
    const stale = await gitPush(mine, { ...opts, force: true });
    assert.deepEqual([stale.ok, (stale as { error: string }).error], [false, 'the server\'s branch changed since it was last fetched – Update project first, then force push again']);
    assert.match(run(bare, 'log', '-1', '--format=%s', 'main'), /theirs again/);
    // fetched again: force push replaces the server's branch
    run(mine, 'fetch', '-q');
    const forced = await gitPush(mine, { ...opts, force: true });
    assert.deepEqual([forced.ok, (forced as { text: string; command: string }).text, (forced as { command: string }).command], [true, 'force pushed main to origin/main', 'git push --force-with-lease']);
    assert.equal(run(bare, 'log', '-1', '--format=%s', 'main').trim(), 'mine');
  });
});

describe('Git panel through the window\'s calls', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-gitp');
    svc = kit.service();
  });
  after(async () => kit?.close());

  it('Discard (git.discard): the checked files go back, the status after comes with it; nothing while a session works in the folder; refused cases say why', async () => {
    const root = kit.project({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    ident(root);
    writeFileSync(join(root, 'a.txt'), 'A\n');
    writeFileSync(join(root, 'b.txt'), 'B\n');
    writeFileSync(join(root, 'new.txt'), 'n\n');
    const r = (await svc.call('git.discard', { project: root, paths: ['a.txt', 'new.txt'] })) as { ok: boolean; removed: string[]; restored: string[]; status: GitStatus };
    assert.deepEqual([r.ok, r.removed, r.restored], [true, ['new.txt'], ['a.txt']]);
    assert.deepEqual(ok(r.status).files.map((f) => f.path), ['b.txt'], 'the status after: only the one not checked');
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a\n');
    await assert.rejects(() => svc.call('git.discard', { project: root, paths: [] }), /no file given/);
    await assert.rejects(() => svc.call('git.discard', { project: root }), /no file given/);
    await assert.rejects(() => svc.call('git.discard', { project: root, paths: ['a.txt'] }), /a\.txt has no change to discard/);
    // a session works in the folder: Discard waits – b.txt is not touched
    kit.script = ({ step }) => (step === 0 ? askUser('Go on?') : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'work' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    await assert.rejects(() => svc.call('git.discard', { project: root, paths: ['b.txt'] }), /a session works in this folder now – wait until it is done/);
    assert.equal(readFileSync(join(root, 'b.txt'), 'utf8'), 'B\n');
    await svc.call('sessions.stop', { id });
    await until(async () => !(await kit.session(svc, id)).running || undefined, 60_000, 'the stop');
    const after = (await svc.call('git.discard', { project: root, paths: ['b.txt'] })) as { status: GitStatus };
    assert.deepEqual(ok(after.status).files, []);
  });

  it('Branch ▾ (git.branches) lists the local branches with the current one; switching (git.checkout) to one that would lose a change is refused with git\'s reason; the Changes window (git.diff) of a file and of all', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    ident(root);
    run(root, 'branch', '-M', 'main');
    run(root, 'checkout', '-qb', 'feature/x');
    writeFileSync(join(root, 'a.txt'), 'feature\n');
    run(root, 'commit', '-qam', 'feature');
    const main = 'main';
    const b = (await svc.call('git.branches', { project: root })) as { current?: string; branches: string[] };
    assert.equal(b.current, 'feature/x');
    assert.deepEqual([...b.branches].sort(), ['feature/x', main].sort());
    writeFileSync(join(root, 'a.txt'), 'unsaved work\n');
    await assert.rejects(() => svc.call('git.checkout', { project: root, branch: main }), /./);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'unsaved work\n', 'the change is kept');
    const one = (await svc.call('git.diff', { project: root, path: 'a.txt' })) as { diff: string };
    assert.match(one.diff, /^\+unsaved work$/m);
    const all = (await svc.call('git.diff', { project: root })) as { diff: string };
    assert.match(all.diff, /^-feature$/m);
    await assert.rejects(() => svc.call('git.branches', { project: join(root, 'missing') }), /does not exist/);
  });
});
