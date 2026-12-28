import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { firstCopy } from '../../src/desktop/first-copy.js';
import { GitRepo } from '../../src/integrations/gitlab.js';
import { removalsDone } from '../../src/util/remove.js';
import { tmpProject } from '../helpers.js';

/**
 * Review's first copy of a repository is made from the person's own folder of it: it is what a clone from the server is,
 * their folder stays as it is, and a folder that does not have everything is not copied from.
 */
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', '-c', 'protocol.file.allow=always', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const fails = (cwd: string, ...args: string[]): boolean => {
  try {
    git(cwd, ...args);
    return false;
  } catch {
    return true;
  }
};

describe('the first copy of a repository, from the person\'s folder', () => {
  const was = process.env.KURULTAY_HOME;
  const home = (process.env.KURULTAY_HOME = tmpProject({}, { prefix: 'k-first-copy-home-' }));
  const base = tmpProject({}, { prefix: 'k-first-copy-' });
  const bare = join(base, 'app.git');
  const url = pathToFileURL(bare).href;
  const seed = join(base, 'seed');
  git(base, 'init', '-q', '--bare', '-b', 'main', bare);
  git(base, 'init', '-q', '-b', 'main', seed);
  const push = (branch: string, file: string, text: string): string => {
    git(seed, 'checkout', '-q', '-B', branch);
    writeFileSync(join(seed, file), text);
    git(seed, 'add', '-A');
    git(seed, 'commit', '-qm', `${branch}: ${file}`);
    git(seed, 'push', '-q', '--force', bare, branch);
    return git(seed, 'rev-parse', 'HEAD');
  };
  push('main', 'a.txt', 'a\n');
  push('feat/x', 'x.txt', 'x\n');
  push('gone', 'g.txt', 'g\n');
  git(seed, 'tag', 'v1');
  // (a tag with words of its own, and a tag of that tag)
  git(seed, 'tag', '-a', '-m', 'One', 'v1.0');
  git(seed, 'tag', '-a', '-m', 'One again', 'V1.0-again', 'v1.0');
  git(seed, 'push', '-q', bare, '--tags');
  after(async () => {
    await removalsDone();
    if (was === undefined) delete process.env.KURULTAY_HOME;
    else process.env.KURULTAY_HOME = was;
  });

  let n = 0;
  /** the person's folder: a clone with work of their own in it */
  const theirs = (...args: string[]): string => {
    const dir = join(base, `theirs-${++n}`);
    git(base, 'clone', '-q', ...args, url, dir);
    git(dir, 'checkout', '-q', '-b', 'mine');
    writeFileSync(join(dir, 'mine.txt'), 'not pushed\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'mine');
    writeFileSync(join(dir, 'a.txt'), 'being changed\n');
    writeFileSync(join(dir, 'new.txt'), 'new\n');
    return dir;
  };
  const clone = () => join(home, 'reviews', 'repos', `app-${++n}`);
  const same = (address: string) => address === url;
  /** what git says of a folder: its branches, its files, its settings */
  const looks = (dir: string) => [git(dir, 'for-each-ref'), git(dir, 'status', '--porcelain', '--branch'), git(dir, 'worktree', 'list'), readFileSync(join(dir, '.git', 'config'), 'utf8'), readFileSync(join(dir, '.git', 'HEAD'), 'utf8'), readdirSync(join(dir, '.git')).sort().join(' ')].join('\n--\n');
  const refs = (dir: string) => git(dir, 'for-each-ref', '--format=%(refname) %(objectname)').split('\n').filter(Boolean);
  const nothingLeft = () => assert.deepEqual(readdirSync(join(home, 'reviews', 'repos')).filter((f) => f.endsWith('~new')), []);

  it('it is what a clone from the server is: the server\'s branches and none of the person\'s, on no branch, its address the server\'s – and their folder stays as it is', async () => {
    const dir = theirs();
    const mine = git(dir, 'rev-parse', 'mine');
    const before = looks(dir);
    const to = clone();
    let began = 0;
    assert.equal(await firstCopy({ dir: to, url, folders: [join(base, 'not-there'), seed, dir], same, copies: () => began++ }), true);
    assert.equal(began, 1);
    assert.equal(looks(dir), before);
    // (its history came along – the server was not asked –, no name leads to it)
    assert.ok(!fails(to, 'cat-file', '-e', mine));
    assert.deepEqual(refs(to), refs(dir).filter((r) => /^refs\/(remotes|tags)\//.test(r)));
    assert.equal(git(to, 'show-ref', '--tags', '--dereference'), git(dir, 'show-ref', '--tags', '--dereference'), 'what a tag stands for');
    assert.equal(git(to, 'symbolic-ref', 'refs/remotes/origin/HEAD'), 'refs/remotes/origin/main');
    assert.ok(fails(to, 'symbolic-ref', '--quiet', 'HEAD'), 'on no branch');
    assert.equal(git(to, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'origin/main'));
    assert.equal(git(to, 'remote', 'get-url', 'origin'), url);
    assert.ok(fails(to, 'config', '--get', 'remote.origin.tagOpt'));
    // no files of any branch: a review has a folder of its own for them
    assert.deepEqual(readdirSync(to), ['.git']);
    nothingLeft();

    // what the server has since: a new commit, a new branch, one that is gone, its tags
    const next = push('feat/x', 'x.txt', 'xx\n');
    push('later', 'l.txt', 'l\n');
    git(seed, 'tag', 'v2');
    git(seed, 'push', '-q', bare, 'v2');
    git(seed, 'push', '-q', bare, ':gone');
    const repo = new GitRepo(to);
    await repo.sync(url);
    assert.deepEqual(refs(to).filter((r) => r.startsWith('refs/remotes/')).map((r) => r.split(' ')[0]), ['HEAD', 'feat/x', 'later', 'main'].map((b) => `refs/remotes/origin/${b}`));
    assert.equal(git(to, 'rev-parse', 'origin/feat/x'), next);
    assert.deepEqual(readdirSync(join(to, '.git', 'refs', 'tags')), ['v2'], 'a new tag of the server\'s is fetched as ever, the others were there');
    assert.equal(await repo.defaultBranch(), 'main');
    // a review's folder is made of it, and the clone stays without files
    const tree = join(home, 'reviews', 'trees', 'one');
    await repo.addTree(tree, ['--force', '--detach', tree, next]);
    assert.equal(readFileSync(join(tree, 'x.txt'), 'utf8').trim(), 'xx');
    assert.equal(looks(dir), before);
    git(seed, 'push', '-q', bare, 'v1:refs/heads/gone');
  });

  it('a branch of the person\'s that does not go together with one of the server\'s, a remote with a name of its own, a work tree, a folder inside the repository', async () => {
    const dir = theirs('--origin', 'company');
    git(dir, 'branch', 'feat-x');
    git(dir, 'branch', '-m', 'feat-x', 'gone/mine');
    const inner = join(dir, 'inner');
    mkdirSync(inner);
    const tree = join(base, 'their-tree');
    git(dir, 'worktree', 'add', '-q', '--detach', tree);
    for (const folder of [dir, inner, tree]) {
      const to = clone();
      assert.equal(await firstCopy({ dir: to, url, folders: [folder], same }), true, folder);
      assert.deepEqual(refs(to), refs(dir).filter((r) => /^refs\/(remotes|tags)\//.test(r)).map((r) => r.replace('/company/', '/origin/')));
      await new GitRepo(to).sync(url);
      assert.ok(!existsSync(join(to, '.git', 'worktrees')), 'the person\'s work trees are not the clone\'s');
    }
  });

  it('a folder that does not have everything is not copied from: a part of the history, files the server gives when asked, files of another folder, no branch of the server', async () => {
    git(bare, 'config', 'uploadpack.allowFilter', 'true');
    const shallow = theirs('--depth', '1');
    const partial = theirs('--filter=blob:none');
    const borrows = theirs('--reference', seed);
    const never = join(base, 'never');
    git(base, 'init', '-q', never);
    git(never, 'remote', 'add', 'origin', url);
    for (const folder of [shallow, partial, borrows, never]) {
      const to = clone();
      let began = false;
      assert.equal(await firstCopy({ dir: to, url, folders: [folder], same, copies: () => (began = true) }), false, folder);
      assert.deepEqual([began, existsSync(to)], [false, false]);
    }
    // the next one that has it is taken
    const whole = theirs();
    assert.equal(await firstCopy({ dir: clone(), url, folders: [shallow, partial, borrows, never, whole], same }), true);
  });

  it('what is left of a copy that was broken off is not in the way; one that cannot be copied leaves nothing, and the next folder is taken', async () => {
    const [damaged, whole] = [theirs(), theirs()];
    // (its refs name commits, and the store they are in is gone)
    const objects = join(damaged, '.git', 'objects');
    git(damaged, 'gc', '-q');
    for (const f of readdirSync(join(objects, 'pack'))) rmSync(join(objects, 'pack', f), { force: true });
    const to = clone();
    mkdirSync(`${to}~new`, { recursive: true });
    writeFileSync(join(`${to}~new`, 'half'), '');
    assert.equal(await firstCopy({ dir: to, url, folders: [damaged], same }), false);
    assert.equal(existsSync(to), false);
    nothingLeft();
    assert.equal(await firstCopy({ dir: to, url, folders: [damaged, whole], same }), true);
    assert.ok(!existsSync(join(to, 'half')));
    nothingLeft();
  });

  it('names no file system may keep apart, or keep at all: all of them are in one file, as in a clone from the server; another repository\'s clone is never in the way', async () => {
    const names = ['Fix/one', 'fix/one', 'fix/two|three', 'fix/"four"'];
    // (the server keeps them: here all in one file as well – on Windows git cannot be asked to make them one by one)
    git(bare, 'pack-refs', '--all');
    const server = join(bare, 'packed-refs');
    const were = readFileSync(server, 'utf8');
    const [head, ...refs] = were.trimEnd().split(/\n(?!\^)/);
    const name = (l: string) => Buffer.from(l.split('\n')[0]!.slice(41));
    writeFileSync(server, `${[head, ...[...refs, ...names.map((n) => `${git(bare, 'rev-parse', 'v1')} refs/heads/${n}`)].sort((a, b) => Buffer.compare(name(a), name(b)))].join('\n')}\n`);
    try {
      const to = clone();
      // (team/app and team/app.new are two repositories)
      const other = `${to}.new`;
      mkdirSync(other);
      writeFileSync(join(other, 'theirs'), '');
      assert.equal(await firstCopy({ dir: to, url, folders: [theirs()], same }), true);
      const at = join(to, '.git');
      assert.deepEqual(readdirSync(join(at, 'refs', 'remotes', 'origin')), ['HEAD']);
      const packed = readFileSync(join(at, 'packed-refs'), 'utf8').split('\n').filter((l) => /^[0-9a-f]{40} /.test(l)).map((l) => l.slice(41));
      for (const n of names) assert.ok(packed.includes(`refs/remotes/origin/${n}`), n);
      assert.ok(packed.includes('refs/tags/v1.0'));
      assert.ok(packed.every((r) => /^refs\/(remotes\/origin|tags)\//.test(r)), packed.join(', '));
      await new GitRepo(to).sync(url);
      assert.equal(git(to, 'rev-parse', 'origin/Fix/one'), git(bare, 'rev-parse', 'v1'));
      assert.ok(existsSync(join(other, 'theirs')));
    } finally {
      writeFileSync(server, were);
    }
  });

  it('a copy that lost what it had gets it from the server again – also when the server gives the very pack that is damaged here', async () => {
    const to = clone();
    const repo = new GitRepo(to);
    await repo.sync(url);
    const pack = join(to, '.git', 'objects', 'pack');
    const names = () => readdirSync(pack).filter((f) => f.endsWith('.pack'));
    for (const d of readdirSync(join(to, '.git', 'objects'))) rmSync(join(to, '.git', 'objects', d), { recursive: true, force: true, maxRetries: 5 });
    assert.ok(fails(to, 'fsck', '--full'));
    await repo.refill(url);
    git(to, 'fsck', '--full');
    const [whole] = names();
    for (const f of readdirSync(pack)) {
      // (read-only, as git makes them)
      const half = readFileSync(join(pack, f)).subarray(0, 40);
      rmSync(join(pack, f), { force: true });
      writeFileSync(join(pack, f), half, { mode: 0o444 });
    }
    assert.ok(fails(to, 'fsck', '--full'));
    await repo.refill(url);
    assert.deepEqual(names(), [whole]);
    git(to, 'fsck', '--full');
    assert.ok(!existsSync(`${to}~whole`));
  });

  it('a server that shows a long notice before git says anything: a tag that stands in the way is seen all the same', { skip: process.platform === 'win32' && 'a shell script as ssh' }, async () => {
    const to = clone();
    await new GitRepo(to).sync(url);
    git(to, 'tag', 'late/mine', 'origin/main');
    const script = join(base, 'ssh.sh');
    writeFileSync(script, `#!/bin/sh\necho "${'Only for people of this company. '.repeat(40)}" >&2\nfor last; do :; done\ncd '${base}' && eval "$last"\n`);
    chmodSync(script, 0o755);
    const before = process.env.GIT_SSH_COMMAND;
    process.env.GIT_SSH_COMMAND = script;
    git(bare, 'tag', 'late', 'main');
    try {
      await new GitRepo(to).sync('git@git.example.invalid:app.git');
      assert.deepEqual(git(to, 'tag', '--list', 'late*'), 'late');
    } finally {
      git(bare, 'tag', '-d', 'late');
      if (before === undefined) delete process.env.GIT_SSH_COMMAND;
      else process.env.GIT_SSH_COMMAND = before;
    }
  });

  it('stopped: it ends, and nothing of it is left', async () => {
    const to = clone();
    const ctl = new AbortController();
    await assert.rejects(firstCopy({ dir: to, url, folders: [theirs(), theirs()], same, signal: ctl.signal, copies: () => ctl.abort(new Error('stopped by you')) }), /stopped by you/);
    assert.equal(existsSync(to), false);
    nothingLeft();
  });
});
