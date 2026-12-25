import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it, mock } from 'node:test';
import { FolderSnapshot } from '../../src/agents/snapshot.js';
import { git as panelGit } from '../../src/desktop/git-fresh.js';
import { gitCommit, gitCreateBranch, gitStage } from '../../src/desktop/git-panel.js';
import { GitRepo, ownGitDirs, repoSlug } from '../../src/integrations/gitlab.js';
import { localWorkTree } from '../../src/integrations/jira-worker.js';
import { LEFT, pastLocks, real } from '../../src/util/git-lock.js';
import { tmpProject } from '../helpers.js';

/** git that was ended in the middle of a command leaves its lock file: in Kurultay's own repositories it does not stay in the way. */

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (root: string, file: string, text: string) => writeFileSync(join(root, file), text);

/** the server: main, and the branch `old` */
function server(): { url: string; seed: string } {
  const url = tmpProject({}, { prefix: 'k-lock-server-' });
  git(url, 'init', '-q', '--bare', '-b', 'main');
  const seed = tmpProject({ 'a.txt': 'one\n' }, { prefix: 'k-lock-seed-' });
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '-A');
  git(seed, 'commit', '-qm', 'one');
  git(seed, 'remote', 'add', 'origin', url);
  git(seed, 'push', '-q', 'origin', 'main', 'main:refs/heads/old');
  return { url, seed };
}

/** Kurultay's clone of it, in its home or in the Clone folder of the settings (`name`: its folder, else as Jira works name it) */
async function cloned(workDir = join(process.env.KURULTAY_HOME!, 'jira-work'), name?: string) {
  const s = server();
  const repo = new GitRepo(join(workDir, name ?? repoSlug(s.url)));
  await repo.sync(s.url);
  return { ...s, repo, dir: repo.dir, dot: join(repo.dir, '.git') };
}

/** a lock file taken so long ago */
function lock(dir: string, name: string, minutes: number, text = ''): string {
  const f = join(dir, name);
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, text);
  const at = Date.now() / 1000 - minutes * 60;
  utimesSync(f, at, at);
  return f;
}

const said = (f: string) => `fatal: Unable to create '${f}': File exists.\n\nAnother git process seems to be running in this repository, e.g.\nan editor opened by 'git commit'.`;

/**
 * What pastLocks makes of git's answers, one after another (the last one again and again), by a clock of its own: `ms` is
 * how long it waited, `then` what happens after so many ms.
 */
async function answers(of: Array<[code: number, stderr: string]>, dirs: string[], o: Parameters<typeof pastLocks>[2] = {}, then: Array<[ms: number, does: () => unknown]> = []) {
  let asked = 0;
  let over = false;
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  try {
    const from = Date.now();
    const end = pastLocks(async () => {
      const [code, stderr] = of[Math.min(asked++, of.length - 1)]!;
      return { code, stderr };
    }, () => dirs, o).finally(() => (over = true));
    end.catch(() => undefined);
    for (;;) {
      await new Promise((r) => setImmediate(r));
      if (over) return { ...(await end), asked, ms: Date.now() - from };
      mock.timers.tick(50);
      while (then[0] && Date.now() - from >= then[0][0]) then.shift()![1]();
    }
  } finally {
    mock.timers.reset();
  }
}

describe('a git lock that was left behind in a repository of Kurultay\'s own', () => {
  it('is taken away, whichever it is, and the command does its work', async () => {
    const { repo, dir, dot, seed } = await cloned();
    git(dir, 'pack-refs', '--all');
    const cases: Array<[name: string, args: string[], before: () => void, holds: () => boolean]> = [
      ['index.lock', ['add', '-A'], () => put(dir, 'b.txt', 'two\n'), () => git(dir, 'diff', '--cached', '--name-only') === 'b.txt'],
      ['HEAD.lock', ['checkout', '--quiet', '--detach'], () => undefined, () => git(dir, 'rev-parse', '--abbrev-ref', 'HEAD') === 'HEAD'],
      // (git made the branch before it met the lock)
      ['HEAD.lock', ['checkout', '--quiet', '-b', 'made'], () => undefined, () => git(dir, 'rev-parse', '--abbrev-ref', 'HEAD') === 'made'],
      ['refs/heads/feature/new.lock', ['branch', 'feature/new'], () => undefined, () => git(dir, 'branch', '--list', 'feature/new') !== ''],
      ['config.lock', ['config', 'kurultay.x', 'y'], () => undefined, () => git(dir, 'config', 'kurultay.x') === 'y'],
      ['refs/remotes/origin/main.lock', ['fetch', '--quiet', 'origin'], () => {
        put(seed, 'a.txt', 'two\n');
        git(seed, 'commit', '-qam', 'two');
        git(seed, 'push', '-q', 'origin', 'main');
      }, () => git(dir, 'rev-parse', 'origin/main') === git(seed, 'rev-parse', 'main')],
      // both that git makes when it writes the packed branches anew
      ['packed-refs.lock', ['fetch', '--quiet', '--prune', 'origin'], () => {
        git(seed, 'push', '-q', 'origin', ':old');
        lock(dot, 'packed-refs.new', 2);
      }, () => git(dir, 'branch', '-r', '--list', 'origin/old') === '' && !existsSync(join(dot, 'packed-refs.new'))],
    ];
    for (const [name, args, before, holds] of cases) {
      before();
      const f = lock(dot, name, 2);
      await repo.git(args);
      assert.ok(!existsSync(f), `${name} is still there`);
      assert.ok(holds(), `git ${args[0]} past ${name}`);
    }
  });

  it('a push the server took: its answer is what the server said, and the clone knows the branch is there', async () => {
    const { repo, url, dir, dot } = await cloned();
    const hook = join(url, 'hooks', 'post-receive');
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\necho "View merge request: https://gitlab.local/team/app/-/merge_requests/7"\n');
    chmodSync(hook, 0o755);
    git(dir, 'checkout', '-q', '-b', 'work');
    await repo.push('work');
    put(dir, 'a.txt', 'more\n');
    await repo.commit('more');
    const f = lock(dot, 'refs/remotes/origin/work.lock', 2);
    const r = await repo.push('work');
    assert.equal(r.code, 0);
    assert.match(r.stderr, /merge_requests\/7/, 'what the server said to the push');
    assert.ok(!existsSync(f));
    assert.equal(git(dir, 'rev-parse', 'origin/work'), git(dir, 'rev-parse', 'work'));
    assert.equal(git(url, 'rev-parse', 'work'), git(dir, 'rev-parse', 'work'));
  });

  it('one that is in use is waited for, not taken away', async () => {
    const { repo, dir, dot } = await cloned();
    // git that reads a file through a slow filter has the lock of the index all the time
    put(dir, '.gitattributes', '*.slow filter=slow\n');
    put(dir, 'a.slow', 'slow\n');
    const slow = spawn('git', ['-c', 'filter.slow.clean=sleep 2; cat', '-c', 'core.autocrlf=false', 'add', 'a.slow'], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    slow.stderr.on('data', (b: Buffer) => (err += String(b)));
    const end = new Promise<number | null>((r) => slow.on('close', r));
    for (let i = 0; !existsSync(join(dot, 'index.lock')) && i < 500; i++) await new Promise((r) => setTimeout(r, 20));
    // (Windows does not let it be deleted, however old it is: git has it open)
    if (process.platform === 'win32') assert.throws(() => rmSync(join(dot, 'index.lock')), /EBUSY|EPERM|EACCES/);
    put(dir, 'b.txt', 'two\n');
    await repo.git(['add', 'b.txt']);
    assert.deepEqual([await end, err], [0, ''], 'the other git came to its end');
    assert.equal(git(dir, 'diff', '--cached', '--name-only'), 'a.slow\nb.txt');
  });

  it('young, it is waited for until it is a minute old; in use for longer, git\'s own answer stands', async () => {
    const dot = real(tmpProject({}));
    // (two of one crash, met one after the other: the second is old by then)
    const [first, second] = [lock(dot, 'index.lock', 0), lock(dot, 'HEAD.lock', 0)];
    const r = await answers([[128, said(first)], [128, said(second)], [0, '']], [dot]);
    assert.deepEqual([r.code, r.asked, existsSync(first), existsSync(second)], [0, 3, false, false]);
    assert.ok(r.ms >= 59_000 && r.ms <= 61_000, `${r.ms} ms`);
    // one after another in use, each by another git: a minute in all
    const used = lock(dot, 'index.lock', 0);
    const other = join(dot, 'HEAD.lock');
    const no = await answers([[128, said(used)], [128, said(other)]], [dot], {}, [[40_000, () => {
      rmSync(used);
      lock(dot, 'HEAD.lock', 0);
    }]]);
    assert.deepEqual([no.code, no.stderr, no.asked, existsSync(other)], [128, said(other), 2, true]);
    assert.ok(no.ms >= 60_000 && no.ms <= 61_000, `${no.ms} ms`);
  });

  it('of the index, written already: a commit whose hooks run keeps it for minutes', async () => {
    const dot = real(tmpProject({}));
    const hooks = lock(dot, 'index.lock', 5, 'DIRC');
    assert.equal((await answers([[128, said(hooks)], [0, '']], [dot])).code, 128);
    assert.ok(existsSync(hooks));
    lock(dot, 'index.lock', 11, 'DIRC');
    assert.equal((await answers([[128, said(hooks)], [0, '']], [dot])).code, 0);
    assert.ok(!existsSync(hooks));
    // a branch's holds what is written too, and only for a moment
    const branch = lock(dot, 'refs/heads/x.lock', 2, `${'1'.repeat(40)}\n`);
    const r = await answers([[128, said(branch)], [0, '']], [dot]);
    assert.deepEqual([r.code, existsSync(branch), r.ms <= 1000], [0, false, true]);
  });

  it('given back before it was looked at, or while it was waited for: the command is asked again, a few times', async () => {
    const dot = real(tmpProject({}));
    const gone = said(join(dot, 'index.lock'));
    const asked = async (...of: Parameters<typeof answers>) => (({ code, asked: n }) => ({ code, asked: n }))(await answers(...of));
    assert.deepEqual(await asked([[1, gone], [0, '']], [dot]), { code: 0, asked: 2 });
    assert.deepEqual(await asked([[1, gone]], [dot]), { code: 1, asked: 11 }, 'taken again by another git every time');
    const f = lock(dot, 'HEAD.lock', 0);
    const r = await answers([[128, said(f)], [0, '']], [dot], {}, [[5000, () => rmSync(f)]]);
    assert.deepEqual([r.code, r.asked, r.ms >= 5000 && r.ms <= 6000], [0, 2, true], `${r.ms} ms`);
    // another git took it meanwhile: that one is not taken away with the first one's age
    const old = lock(dot, 'HEAD.lock', 2);
    const kept = await answers([[128, said(old)]], [dot], {}, [[100, () => lock(dot, 'HEAD.lock', 0)]]);
    assert.deepEqual([kept.code, existsSync(old)], [128, true]);
  });

  it('Stop ends the wait at once, of a work and of the Git panel', async () => {
    const { dir, dot, repo } = await cloned();
    const f = lock(dot, 'index.lock', 0);
    for (const add of [
      (signal: AbortSignal) => new GitRepo(repo.dir, {}, signal).git(['add', '-A']),
      (signal: AbortSignal) => panelGit(dir, ['add', '-A'], process.env, 20_000, signal),
    ]) {
      const ctl = new AbortController();
      setTimeout(() => ctl.abort(new Error('stopped')), 1000);
      const from = Date.now();
      await assert.rejects(add(ctl.signal), /^Error: stopped$/);
      const ms = Date.now() - from;
      assert.ok(ms >= 900 && ms < 20_000 && existsSync(f), `${ms} ms`);
    }
  });

  it('Kurultay\'s home is reached through a link: git names what is in it by its real place', async () => {
    const was = process.env.KURULTAY_HOME;
    const link = join(tmpProject({}, { prefix: 'k-lock-link-' }), 'home');
    symlinkSync(tmpProject({}, { prefix: 'k-lock-real-' }), link, 'junction');
    process.env.KURULTAY_HOME = link;
    try {
      const { repo, dir, dot } = await cloned(join(link, 'reviews', 'repos'), 'app');
      const left = [lock(dot, 'index.lock', 2)];
      put(dir, 'b.txt', 'two\n');
      await repo.git(['add', '-A']);
      const tree = join(link, 'reviews', 'trees', '7');
      await repo.git(['worktree', 'add', '--quiet', '--detach', tree]);
      left.push(lock(dot, 'refs/heads/new.lock', 2));
      await new GitRepo(tree).git(['branch', 'new']);
      assert.deepEqual(left.filter((f) => existsSync(f)), []);
    } finally {
      process.env.KURULTAY_HOME = was;
    }
  });

  it('git says it in any language, and of the settings in its own way', async () => {
    const dot = real(tmpProject({}, { prefix: 'k-lock O\'Neil ş ' }));
    const f = join(dot, 'refs', 'heads', 'fix', 'x.lock');
    const shown = f.replaceAll('\\', '/');
    for (const line of [
      `error: cannot lock ref 'refs/heads/fix/x': Unable to create '${shown}': File exists.`,
      `fatal: '${shown}' oluşturulamıyor: File exists.`,
      `fatal: Konnte „${shown}“ nicht erstellen: File exists.`,
      `fatal : impossible de créer « ${shown} » : File exists.`,
      `错误：不能创建 '${shown}'：File exists。`,
      `error: update_ref failed for ref 'refs/heads/fix/x': cannot lock ref 'refs/heads/fix/x': Unable to create '${shown}': File exists.\n\nAnother git process seems to be running in this repository, e.g.`,
    ]) {
      lock(dot, 'refs/heads/fix/x.lock', 2);
      assert.deepEqual([(await answers([[1, line], [0, '']], [dot])).asked, existsSync(f)], [2, false], line);
    }
    for (const line of ['error: could not lock config file .git/config: File exists', `error: '.git/config' yapılandırma dosyası kilitlenemedi: File exists`]) {
      const c = lock(dot, 'config.lock', 2);
      assert.deepEqual([(await answers([[255, line], [0, '']], [dot])).asked, existsSync(c)], [2, false], line);
    }
    const n = lock(dot, 'packed-refs.new', 2);
    assert.equal((await answers([[1, `error: could not delete reference refs/remotes/origin/b: unable to create file ${n.replaceAll('\\', '/')}: File exists`], [0, '']], [dot])).asked, 2);
    assert.ok(!existsSync(n));
  });

  it('anything else is no lock: asked once, nothing is taken away', async () => {
    const [dot, other] = [real(tmpProject({})), real(tmpProject({}))];
    const theirs = lock(other, 'index.lock', 99);
    const mine = lock(dot, 'index.lock', 99);
    for (const [code, line] of [
      [128, said(theirs)],
      [128, `fatal: Unable to create '${join(dot, 'shallow.lock')}': Permission denied`],
      [128, `fatal: Unable to create '${join(`${dot}-2`, 'index.lock')}': File exists.`],
      [1, 'error: could not lock config file .git/config: Permission denied'],
      [1, `error: pathspec 'index.lock' did not match any file(s) known to git`],
      [128, 'fatal: not a git repository (or any of the parent directories): .git'],
      [0, 'warning: in the working copy of \'yarn.lock\', LF will be replaced by CRLF the next time Git touches it'],
    ] as Array<[number, string]>) {
      const r = await answers([[code, line]], [dot]);
      assert.deepEqual([r.code, r.stderr, r.asked], [code, line, 1]);
    }
    assert.ok(existsSync(theirs) && existsSync(mine));
    // (a folder that cannot be read is not known to be Kurultay's)
    assert.equal((await pastLocks(async () => ({ code: 128, stderr: said(mine) }), () => { throw new Error('EACCES'); })).code, 128);
    assert.ok(existsSync(mine));
  });

  it('the person\'s own repository is left alone, and so are its branches when Kurultay works in a work tree of it', async () => {
    const root = tmpProject({ 'a.txt': 'one\n' }, { git: true, prefix: 'k-lock-person-' });
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'one');
    const theirs = lock(join(root, '.git'), 'index.lock', 99);
    put(root, 'b.txt', 'two\n');
    await assert.rejects(new GitRepo(root).git(['add', '-A']), /index\.lock/);
    assert.ok(existsSync(theirs));
    rmSync(theirs);
    const dir = localWorkTree(root, 'APP-1');
    git(root, 'worktree', 'add', '-q', '--detach', dir);
    const tree = new GitRepo(dir);
    const own = git(dir, 'rev-parse', '--absolute-git-dir');
    const mine = lock(own, 'index.lock', 2);
    put(dir, 'c.txt', 'three\n');
    await tree.git(['add', '-A']);
    assert.ok(!existsSync(mine), 'of the work tree itself');
    const branch = lock(join(root, '.git'), 'refs/heads/kurultay/APP-1.lock', 99);
    await assert.rejects(tree.git(['branch', 'kurultay/APP-1']), /APP-1\.lock/);
    assert.ok(existsSync(branch), 'the person\'s');
  });

  it('which git folders are Kurultay\'s own: in its home, and in the Clone folder of the settings what has the names Kurultay gives', async () => {
    const place = tmpProject({}, { prefix: 'k-lock-clones-' });
    const { dir, dot, repo, url } = await cloned(place);
    await repo.git(['checkout', '--quiet', '--detach']);
    const all = (d: string) => ownGitDirs(d).map((x) => real(x)).sort();
    const at = (...d: string[]) => d.map((x) => real(x)).sort();
    assert.deepEqual(all(dir), at(dot));
    const issue = join(place, `${repoSlug(url)}.issues`, 'APP-1');
    await repo.git(['worktree', 'add', '--quiet', issue, 'main']);
    assert.deepEqual(all(issue), at(join(dot, 'worktrees', 'APP-1'), dot));
    // the person's: a clone by another name beside them, one with no server, and their own work tree
    const theirs = join(place, 'app');
    git(place, 'clone', '-q', url, theirs);
    assert.deepEqual(all(theirs), []);
    const alone = join(place, 'alone');
    mkdirSync(alone);
    git(alone, 'init', '-q');
    assert.deepEqual(all(alone), []);
    git(theirs, 'worktree', 'add', '-q', '--detach', join(place, 'app-beside'));
    assert.deepEqual(all(join(place, 'app-beside')), []);
    // a work tree Kurultay made of it: what git keeps for that one only
    const tree = localWorkTree(theirs, 'APP-2', { workDir: place });
    git(theirs, 'worktree', 'add', '-q', '--detach', tree);
    assert.deepEqual(all(tree), at(join(theirs, '.git', 'worktrees', 'APP-2')));
    // in Kurultay's home any: Fix with AI on a merge request has its work tree there, of the person's folder too
    const fix = join(process.env.KURULTAY_HOME!, 'mr-work', 'app-7', 'fix-7');
    git(theirs, 'worktree', 'add', '-q', '--detach', fix);
    assert.deepEqual(all(fix), at(join(theirs, '.git', 'worktrees', 'fix-7')));
    const home = await cloned(join(process.env.KURULTAY_HOME!, 'reviews', 'repos'));
    assert.deepEqual(all(home.dir), at(home.dot));
  });

  it('the Git panel makes a branch and commits in an issue\'s work tree, whose locks were left', async () => {
    const { repo, dot, url } = await cloned();
    await repo.git(['checkout', '--quiet', '--detach']);
    const dir = join(dirname(repo.dir), `${repoSlug(url)}.issues`, 'APP-3');
    await repo.git(['worktree', 'add', '--quiet', '--detach', dir, 'main']);
    const own = join(dot, 'worktrees', 'APP-3');
    const left = [lock(own, 'HEAD.lock', 2)];
    await gitCreateBranch(dir, 'kurultay/APP-3');
    assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'kurultay/APP-3');
    put(dir, 'a.txt', 'changed\n');
    git(dir, 'config', 'user.name', 'Dev');
    git(dir, 'config', 'user.email', 'd@d');
    left.push(lock(own, 'index.lock', 2), lock(dot, 'refs/heads/kurultay/APP-3.lock', 2));
    await gitStage(dir, ['a.txt'], true);
    const { sha } = await gitCommit(dir, 'fix: the change');
    assert.equal(git(dir, 'log', '-1', '--format=%h %s'), `${sha} fix: the change`);
    assert.deepEqual(left.filter((f) => existsSync(f)), []);
  });

  it('the record of a turn\'s changes: its index lock goes after a minute, written or not', async () => {
    const root = tmpProject({ 'a.txt': 'one\n' }, { prefix: 'k-lock-turn-' });
    const store = join(tmpProject({}, { prefix: 'k-lock-store-' }), 'snapshot.git');
    const before = await new FolderSnapshot(root, store).take();
    const f = lock(store, 'index.lock', 2, readFileSync(join(store, 'index'), 'latin1').slice(0, 40));
    put(root, 'a.txt', 'two\n');
    const d = await new FolderSnapshot(root, store).since(before);
    assert.deepEqual(d.files, [{ path: 'a.txt', status: 'modified' }]);
    assert.ok(!existsSync(f));
    // what git says otherwise is still an error of git's
    await assert.rejects(new FolderSnapshot(root, store).preview('0123456789012345678901234567890123456789'), /bad object|unknown revision/);
    assert.equal(LEFT, 60_000);
  });
});
