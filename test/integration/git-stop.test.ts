import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { GitRepo, repoSlug } from '../../src/integrations/gitlab.js';
import { tmpProject } from '../helpers.js';
import { slowGit } from '../slow-git.js';

/**
 * git of a work that is stopped, or that was cut off (the computer went down; Windows ends a process as it is): it is
 * gone with its helpers, and what it leaves behind does not stand in the way of the next run.
 */
const posix = process.platform !== 'win32';
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async <T>(fn: () => T, what: string): Promise<T> => {
  for (const end = Date.now() + 15_000; Date.now() < end; await wait(20)) { const v = fn(); if (v) return v; }
  throw new Error(`waited too long for ${what}`);
};
const running = (word: string) => execFileSync('ps', ['-A', '-o', 'args='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(word));

describe('git, stopped or cut off', () => {
  let bare: string;
  let home: string;
  const was = process.env.KURULTAY_HOME;
  before(() => {
    home = process.env.KURULTAY_HOME = tmpProject({}, { prefix: 'k-git-stop-home-' });
    bare = tmpProject({}, { prefix: 'k-git-stop-bare-' });
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    const seed = tmpProject({ 'a.txt': 'a\n', 'src/b.txt': 'b\n' }, { prefix: 'k-git-stop-seed-' });
    git(seed, 'init', '-q', '-b', 'main');
    git(seed, 'add', '-A');
    git(seed, 'commit', '-qm', 'init');
    git(seed, 'push', '-q', bare, 'main');
  });
  after(() => { if (was === undefined) delete process.env.KURULTAY_HOME; else process.env.KURULTAY_HOME = was; });
  /** a clone of Kurultay's */
  const cloned = async (name: string, signal?: AbortSignal) => {
    const repo = new GitRepo(join(home, 'repos', name), {}, signal);
    await repo.sync(bare);
    return repo;
  };

  it('a clone from a server that does not answer: over at once, its helpers gone, nothing of it left; the next one clones', { skip: !posix, timeout: 60_000 }, async () => {
    const open = new Set<Socket>();
    const server: Server = createServer((s) => { open.add(s); s.on('error', () => undefined); });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/x.git`;
      const ctl = new AbortController();
      const dir = join(home, 'repos', 'silent');
      const run = new GitRepo(dir, {}, ctl.signal).sync(url);
      await until(() => open.size > 0, 'the connection');
      assert.ok(running(url).length > 1, 'git and its helper');
      const t0 = Date.now();
      ctl.abort(new Error('stopped by you'));
      await assert.rejects(run, /stopped by you/);
      assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
      await until(() => !running(url).length, 'the end of the helpers');
      assert.equal(existsSync(dir), false);
      await cloned('silent');
      assert.ok(existsSync(join(dir, 'a.txt')));
    } finally {
      open.forEach((s) => s.destroy());
      server.close();
    }
  });

  it('a clone that was cut off is made anew; one with work trees, or whole, is left as it is', async () => {
    const dir = join(home, 'repos', 'half');
    mkdirSync(dir, { recursive: true });
    // what git has written by then
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'remote.origin.url', bare);
    await cloned('half');
    assert.equal(git(dir, 'rev-parse', '--verify', 'origin/main'), git(bare, 'rev-parse', 'main'));
    // its .git was gone already, the rest was not
    rmSync(join(dir, '.git'), { recursive: true, force: true });
    await cloned('half');
    assert.equal(git(dir, 'status', '--porcelain'), '');
    writeFileSync(join(dir, 'mine.txt'), 'x');
    await cloned('half');
    assert.ok(existsSync(join(dir, 'mine.txt')), 'a whole clone is only brought up to date');
  });

  it('a work tree whose making is stopped: its hook ends too, nothing of it is left, and it can be made again', { skip: !posix, timeout: 60_000 }, async () => {
    const repo = await cloned('trees');
    const hook = join(repo.dir, '.git', 'hooks', 'post-checkout');
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\necho > "$0.ran"\nexec sleep 47.11\n');
    chmodSync(hook, 0o755);
    const ctl = new AbortController();
    const dir = join(home, 'trees', 'one');
    const run = new GitRepo(repo.dir, {}, ctl.signal).addTree(dir, ['-B', 'work', dir, 'origin/main']);
    await until(() => existsSync(`${hook}.ran`), 'the hook');
    const t0 = Date.now();
    ctl.abort(new Error('stopped by you'));
    await assert.rejects(run, /stopped by you/);
    assert.ok(Date.now() - t0 < 9000, `${Date.now() - t0} ms`);
    await until(() => !running('sleep 47.11').length, 'the end of the hook');
    assert.deepEqual([existsSync(dir), git(repo.dir, 'worktree', 'list').split('\n').length], [false, 1]);
    unlinkSync(hook);
    assert.equal(await repo.hasTree(dir), false);
    await repo.addTree(dir, ['-B', 'work', dir, 'origin/main']);
    assert.deepEqual([await repo.hasTree(dir), readFileSync(join(dir, 'a.txt'), 'utf8').trim()], [true, 'a']);
  });

  it('a work tree that was cut off in its making – git keeps it locked – is made anew; one that is whole stays, locked or not', async () => {
    const repo = await cloned('cut');
    const dir = join(home, 'trees', 'cut');
    const args = ['-B', 'cut', dir, 'origin/main'];
    await repo.addTree(dir, args);
    const admin = join(repo.dir, '.git', 'worktrees', 'cut');
    writeFileSync(join(admin, 'locked'), 'by hand');
    assert.equal(await repo.hasTree(dir), true, 'locked by a person');
    writeFileSync(join(admin, 'locked'), 'initializing');
    unlinkSync(join(admin, 'index'));
    rmSync(join(dir, 'src'), { recursive: true });
    assert.equal(await repo.hasTree(dir), false);
    assert.equal(existsSync(dir), false);
    await repo.addTree(dir, args);
    assert.equal(git(dir, 'status', '--porcelain'), '');
    // the folder was deleted by hand while git still has it locked
    writeFileSync(join(admin, 'locked'), 'initializing');
    rmSync(dir, { recursive: true });
    await repo.addTree(dir, args);
    assert.equal(git(dir, 'status', '--porcelain'), '');
    // its .git is gone, files are left
    rmSync(join(dir, '.git'));
    assert.equal(await repo.hasTree(dir), false);
    await repo.addTree(dir, args);
    assert.equal(git(dir, 'status', '--porcelain'), '');
    // a folder of the person's with something in it is not touched
    const other = tmpProject({ 'mine.txt': 'x' }, { prefix: 'k-git-stop-mine-' });
    assert.equal(await repo.hasTree(other), false);
    await assert.rejects(repo.addTree(other, ['-B', 'other', other, 'origin/main']), /already exists/);
    assert.deepEqual(readdirSync(other), ['mine.txt']);
  });

  it('a push the server took and did not answer: the next one goes on from there – not over the work of somebody else', async () => {
    const repo = await cloned('push');
    git(repo.dir, 'config', 'user.name', 't');
    git(repo.dir, 'config', 'user.email', 't@localhost');
    git(repo.dir, 'checkout', '-qb', 'work');
    git(repo.dir, 'commit', '-qm', 'one', '--allow-empty');
    await repo.push('work');
    // (as after a push that was broken off: the server has it, and nothing here says so)
    const forget = () => git(repo.dir, 'update-ref', '-d', 'refs/remotes/origin/work');
    forget();
    git(repo.dir, 'commit', '-qm', 'two', '--allow-empty');
    await repo.push('work');
    assert.equal(git(bare, 'rev-parse', 'work'), git(repo.dir, 'rev-parse', 'work'));
    // somebody pushed to the branch meanwhile
    const mate = tmpProject({}, { prefix: 'k-git-stop-mate-' });
    git(mate, 'clone', '-q', '-b', 'work', bare, '.');
    git(mate, 'commit', '-qm', 'theirs', '--allow-empty');
    git(mate, 'push', '-q');
    forget();
    git(repo.dir, 'commit', '-qm', 'three', '--allow-empty');
    // (nor the next time, nor when what the server has was fetched into the same name before)
    for (let i = 0; i < 3; i++) {
      await assert.rejects(repo.push('work'), /^Error: somebody pushed to work: /);
      assert.equal(git(bare, 'log', '-1', '--format=%s', 'work'), 'theirs');
    }
  });

  it('a checkout is never broken off: who stopped goes on after a while, git comes to its end, and the next command there waits for it', { skip: !posix, timeout: 60_000 }, async () => {
    const dir = tmpProject({ 'a.txt': 'a\n' }, { prefix: 'k-git-stop-mine-' });
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'init');
    git(dir, 'branch', 'other');
    const slow = slowGit();
    try {
      slow.hold('checkout');
      const ctl = new AbortController();
      const run = new GitRepo(dir, {}, ctl.signal).git(['checkout', '--quiet', 'other']);
      await until(() => slow.waits(), 'git');
      const t0 = Date.now();
      ctl.abort(new Error('stopped by you'));
      await assert.rejects(run, /stopped by you/);
      const took = Date.now() - t0;
      assert.ok(took > 4000 && took < 7000, `${took} ms`);
      let next = '';
      const branch = new GitRepo(dir).git(['symbolic-ref', '--short', 'HEAD']).then((r) => (next = r.stdout.trim()));
      await wait(500);
      assert.equal(next, '', 'waits');
      slow.free();
      await branch;
      assert.equal(next, 'other');
    } finally {
      slow.close();
    }
  });

  it('others\' commits taken in, and a hook of the merge hangs: the stop does not wait for it, and what comes next there does – no half a merge is left', { skip: !posix, timeout: 60_000 }, async () => {
    const repo = await cloned('hangs');
    git(repo.dir, 'checkout', '-q', '-b', 'theirs');
    writeFileSync(join(repo.dir, 'theirs.txt'), 'x');
    git(repo.dir, 'add', '-A');
    git(repo.dir, 'commit', '-qm', 'theirs');
    git(repo.dir, 'checkout', '-q', 'main');
    git(repo.dir, 'commit', '-qm', 'mine', '--allow-empty');
    const hook = join(repo.dir, '.git', 'hooks', 'pre-merge-commit');
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\necho > "$0.ran"\nsleep 8\nexit 1\n', { mode: 0o755 });
    const ctl = new AbortController();
    const run = new GitRepo(repo.dir, {}, ctl.signal).takeIn('theirs', 'both');
    await until(() => existsSync(`${hook}.ran`), 'the hook');
    const t0 = Date.now();
    ctl.abort(new Error('stopped by you'));
    await assert.rejects(run, /stopped by you/);
    assert.ok(Date.now() - t0 < 7500, `${Date.now() - t0} ms`);
    assert.equal((await repo.git(['status', '--porcelain'])).stdout, '');
    assert.ok(Date.now() - t0 > 7500, 'it waited for the hook');
    assert.equal(existsSync(join(repo.dir, '.git', 'MERGE_HEAD')), false);
  });

  it('a commit that had to be ended leaves its lock in Kurultay\'s own clone: it is taken away – in a folder of the person it is not', { skip: !posix, timeout: 60_000 }, async () => {
    const repo = await cloned('locks');
    const mine = tmpProject({ 'a.txt': 'a\n' }, { prefix: 'k-git-stop-mine-' });
    git(mine, 'init', '-q', '-b', 'main');
    git(mine, 'add', '-A');
    git(mine, 'commit', '-qm', 'init');
    const slow = slowGit();
    try {
      const stop = async (dir: string, cfg = {}) => {
        slow.hold('commit');
        const ctl = new AbortController();
        const run = new GitRepo(dir, cfg, ctl.signal).git(['commit', '--allow-empty', '-m', 'x']);
        await until(() => slow.waits(), 'git');
        writeFileSync(join(dir, '.git', 'index.lock'), '');
        ctl.abort(new Error('stopped by you'));
        await assert.rejects(run, /stopped by you/);
        slow.free();
        return existsSync(join(dir, '.git', 'index.lock'));
      };
      assert.equal(await stop(repo.dir), false);
      assert.equal(await stop(mine), true);
      // (also when it is in the Clone folder of the settings, next to Kurultay's own)
      const work = tmpProject({}, { prefix: 'k-git-stop-work-' });
      const cfg = { workDir: work };
      git(work, 'clone', '-q', bare, 'app');
      assert.equal(await stop(join(work, 'app'), cfg), true);
      const own = new GitRepo(join(work, repoSlug(bare)), cfg);
      await own.sync(bare);
      assert.equal(await stop(own.dir, cfg), false);
    } finally {
      slow.close();
    }
  });

  it('what a fetch, or a commit in a work tree, left of its locks goes too; a lock of another command stays', { skip: !posix, timeout: 60_000 }, async () => {
    const repo = await cloned('ref-locks');
    const mine = tmpProject({}, { prefix: 'k-git-stop-mine-' });
    git(mine, 'clone', '-q', bare, '.');
    const [tree, mineTree] = [join(home, 'trees', 'ref-locks'), join(home, 'trees', 'ref-locks-mine')];
    await repo.addTree(tree, ['-B', 'f/work', tree, 'origin/main']);
    await new GitRepo(mine).addTree(mineTree, ['-B', 'f/work', mineTree, 'origin/main']);
    const slow = slowGit();
    try {
      const stop = async (dir: string, args: string[], locks: string[], during?: () => void) => {
        slow.hold(args[0]!);
        const ctl = new AbortController();
        const run = new GitRepo(dir, {}, ctl.signal).git(args);
        await until(() => slow.waits(), 'git');
        for (const f of locks) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, ''); }
        during?.();
        ctl.abort(new Error('stopped by you'));
        await assert.rejects(run, /stopped by you/);
        slow.free();
        const left = locks.filter((f) => existsSync(f));
        left.forEach((f) => rmSync(f));
        return left.length;
      };
      const at = (dir: string) => ['refs/remotes/origin/f/x.lock', 'packed-refs.lock', 'modules/lib/index.lock'].map((f) => join(dir, '.git', f));
      assert.equal(await stop(repo.dir, ['fetch', '--quiet', 'origin'], at(repo.dir)), 0);
      assert.equal(await stop(mine, ['fetch', '--quiet', 'origin'], at(mine)), 3);
      const commit = ['commit', '--allow-empty', '-m', 'x'];
      assert.equal(await stop(tree, commit, [join(repo.dir, '.git/refs/heads/f/work.lock'), join(repo.dir, '.git/worktrees/ref-locks/index.lock')]), 0);
      // the work tree is Kurultay's, the repository it is of is the person's
      assert.equal(await stop(mineTree, commit, [join(mine, '.git/refs/heads/f/work.lock')]), 1);
      // one from before, and one another command takes in this moment
      const [old, other] = [join(repo.dir, '.git', 'config.lock'), join(repo.dir, '.git', 'refs', 'heads', 'other.lock')];
      let n = 0;
      let busy: NodeJS.Timeout | undefined;
      try {
        assert.equal(await stop(repo.dir, ['fetch', '--quiet', 'origin'], [old, other], () => {
          utimesSync(old, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
          busy = setInterval(() => utimesSync(other, new Date(), new Date(Date.now() + ++n)), 50);
        }), 2);
      } finally {
        clearInterval(busy);
      }
    } finally {
      slow.close();
    }
  });

  it('git hangs over the work trees: a stop waits a moment for the clean-up, not for git', { skip: !posix, timeout: 60_000 }, async () => {
    const repo = await cloned('hangs');
    const slow = slowGit();
    try {
      // (`then`: what the clean-up of the stopped one asks does not come back, either)
      for (const [word, then] of [['prune'], ['add'], ['--git-common-dir'], ['add', 'prune'], ['add', '--git-common-dir']]) {
        slow.hold(word!);
        const ctl = new AbortController();
        const dir = join(home, 'trees', `hangs${word}${then ?? ''}`);
        const run = new GitRepo(repo.dir, {}, ctl.signal).addTree(dir, ['-B', `w${word}${then ?? ''}`, dir, 'origin/main']);
        await until(() => slow.waits(), `git ${word}`);
        if (then) slow.hold(then);
        const t0 = Date.now();
        ctl.abort(new Error('stopped by you'));
        await assert.rejects(run, /stopped by you/, word);
        assert.ok(Date.now() - t0 < 10_000, `${word}: ${Date.now() - t0} ms`);
        slow.free();
        await repo.addTree(dir, ['-B', `w${word}${then ?? ''}`, dir, 'origin/main']);
        assert.equal(git(dir, 'status', '--porcelain'), '', word);
      }
    } finally {
      slow.close();
    }
  });

  it('a work tree or a clone whose .git cannot be read in this moment stays, with everything in it', { skip: !posix }, async () => {
    const repo = await cloned('unreadable');
    const dir = join(home, 'trees', 'unreadable');
    await repo.addTree(dir, ['-B', 'unreadable', dir, 'origin/main']);
    writeFileSync(join(dir, 'mine.txt'), 'x');
    const at = join(dir, '.git');
    const was = readFileSync(at, 'utf8');
    // (what a virus scanner or a network drive does; a link that leads in a circle is read by nobody, root included)
    unlinkSync(at);
    symlinkSync('.git', at);
    assert.deepEqual([await repo.hasTree(dir), existsSync(join(dir, 'mine.txt'))], [true, true]);
    unlinkSync(at);
    writeFileSync(at, '');
    assert.deepEqual([await repo.hasTree(dir), existsSync(join(dir, 'mine.txt'))], [true, true]);
    writeFileSync(at, was);
    assert.equal(git(dir, 'status', '--porcelain'), '?? mine.txt');
    // the clone: git says why, and not that it is half
    const clone = await cloned('unreadable-clone');
    writeFileSync(join(clone.dir, 'mine.txt'), 'x');
    const config = readFileSync(join(clone.dir, '.git', 'config'), 'utf8');
    writeFileSync(join(clone.dir, '.git', 'config'), '[remote "origin\n');
    await assert.rejects(clone.sync(bare));
    assert.ok(existsSync(join(clone.dir, 'mine.txt')));
    writeFileSync(join(clone.dir, '.git', 'config'), config);
    await clone.sync(bare);
    assert.ok(existsSync(join(clone.dir, 'mine.txt')));
  });
});
