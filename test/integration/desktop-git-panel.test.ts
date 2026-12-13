import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { gitBranches, gitCheckout, gitCommit, gitPull, gitPush, gitStage, gitStatus, stagedDiff, type GitStatus } from '../../src/desktop/git-panel.js';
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
    assert.deepEqual([rej.ok, !rej.ok && rej.error], [false, 'the server has commits your branch does not have – pull first']);
    const div = await gitPull(root, opts);
    assert.equal(div.ok, false);
    assert.match(!div.ok ? div.error : '', /main and origin\/main have diverged \(1 commit\(s\) only here, 1 only there\) – Kurultay does not merge them/);
    s = ok(await gitStatus(root));
    assert.deepEqual([s.ahead, s.behind], [1, 1], 'the fetch updated how far apart they are');

  });

  it('a branch without upstream: Pull says to push first, Push sets it; no remote, a detached HEAD are refused', async () => {
    const { bare, root } = withServer();
    run(root, 'checkout', '-q', '--no-track', '-b', 'feature/z');
    const pull = await gitPull(root, opts);
    assert.deepEqual([pull.ok, !pull.ok && pull.error], [false, 'the branch feature/z has no upstream branch – push it first']);
    const push = await gitPush(root, opts);
    assert.deepEqual([push.ok, push.ok && push.text], [true, 'pushed feature/z to origin/feature/z (its upstream from now on)']);
    assert.equal(ok(await gitStatus(root)).upstream, 'origin/feature/z');
    assert.ok(run(bare, 'branch', '--list', 'feature/z').includes('feature/z'));
    const lone = repo();
    await assert.rejects(() => gitPush(lone, opts), /no remote to pull from or push to/);
    run(root, 'checkout', '-q', '--detach');
    await assert.rejects(() => gitPush(root, opts), /detached HEAD/);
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
    const c = (await svc.call('git.commit', { project: root, message: 'fix: upper a' })) as { sha: string; status: GitStatus };
    assert.equal(ok(c.status).commits[0].sha, c.sha);
    await assert.rejects(() => svc.call('git.status', { project: '' }), /which project/);
    await assert.rejects(() => svc.call('git.status', { project: join(root, 'nope') }), /does not exist/);

    // a session works in the folder (it waits for an answer): stage, commit, switch, pull, push wait
    kit.script = ({ step }) => (step === 0 ? askUser('Go on?') : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'work' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    writeFileSync(join(root, 'a.txt'), 'AA\n');
    for (const [m, a] of [['git.stage', { paths: ['a.txt'] }], ['git.commit', { message: 'x' }], ['git.checkout', { branch: 'main' }], ['git.pull', {}], ['git.push', {}]] as const) {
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
    try {
      run(root, 'remote', 'set-url', 'origin', `${srv.url}/srv.git`);
      writeFileSync(join(root, 'a.txt'), 'over http\n');
      await svc.call('git.stage', { project: root, paths: ['a.txt'], on: true });
      await svc.call('git.commit', { project: root, message: 'fix: over http' });
      type Net = { ok: boolean; auth?: string; host?: string; error?: string; text?: string; status: GitStatus };
      const none = (await svc.call('git.push', { project: root })) as Net;
      assert.deepEqual([none.ok, none.auth, none.host], [false, 'https', '127.0.0.1']);
      assert.equal(ok(none.status).ahead, 1, 'the status comes back too');
      const wrong = (await svc.call('git.push', { project: root, user: 'dev', pass: 'nope' })) as Net;
      assert.deepEqual([wrong.ok, wrong.auth], [false, 'https']);
      assert.doesNotMatch(JSON.stringify(wrong), /nope/, 'the password is never in what comes back');
      const right = (await svc.call('git.push', { project: root, user: 'dev', pass: 's3cret' })) as Net;
      assert.deepEqual([right.ok, right.text], [true, 'pushed main to origin/main']);
      assert.equal(run(bare, 'log', '-1', '--format=%s', 'main').trim(), 'fix: over http');
      // kept in memory: the next push and a pull need nothing typed
      writeFileSync(join(root, 'a.txt'), 'again\n');
      await svc.call('git.stage', { project: root, paths: ['a.txt'], on: true });
      await svc.call('git.commit', { project: root, message: 'fix: again' });
      const again = (await svc.call('git.push', { project: root })) as Net;
      assert.deepEqual([again.ok, again.text], [true, 'pushed main to origin/main']);
      const pull = (await svc.call('git.pull', { project: root })) as Net;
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
  });
});
