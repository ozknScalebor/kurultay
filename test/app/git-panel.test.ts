import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gitChanges, gitCheckout, gitCommitDiff, gitCommitFiles, gitDiscard, gitFilesDiff, gitPull, gitPush, gitStage, gitStatus, stagedDiff, type Changes, type GitStatus, type LaterFile } from '../../src/desktop/git-panel.js';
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
    await assert.rejects(gitChanges(root), /index/i);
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
    const all = (await gitChanges(root)).diff;
    assert.match(all, /^\+\+\+ b\/a\.txt$/m, 'the staged one, against nothing');
    assert.match(all, /^\+\+\+ b\/b\.txt$/m, 'the new one');
    assert.match((await gitFilesDiff(root, [{ path: 'a.txt' }]))[0].diff, /^\+a$/m);
    assert.match((await gitFilesDiff(root, [{ path: 'b.txt', fresh: true }]))[0].diff, /^\+b$/m);
  });

  it('new files of every kind: empty, one line, no newline at the end, CRLF lines, binary, larger than 16 MB, a link, and a folder git lists (a repository inside)', async () => {
    const root = repo();
    writeFileSync(join(root, 'empty.txt'), '');
    writeFileSync(join(root, 'one.txt'), 'only\n');
    writeFileSync(join(root, 'noeol.txt'), 'x\ny');
    writeFileSync(join(root, 'crlf.txt'), 'p\r\nq\r\n');
    writeFileSync(join(root, 'bin.dat'), Buffer.from([1, 0, 2, 0]));
    writeFileSync(join(root, 'big.log'), 'x'.repeat(17 * 1024 * 1024));
    // a link to what is outside the project: what it names, as git shows it – not what is there
    const outside = join(tmpProject({ 'secret.txt': 'not of this project\n' }, { prefix: 'k-app-git-out-' }), 'secret.txt');
    const links = process.platform !== 'win32';
    if (links) for (const [to, at] of [[outside, 'out.lnk'], ['gone', 'broken.lnk']]) symlinkSync(to, join(root, at));
    // a repository inside the project (git lists its folder as one new path)
    mkdirSync(join(root, 'inner'));
    run(join(root, 'inner'), 'init', '-q');
    const { diff: d, later } = await gitChanges(root);
    // one file's part of the window's text (the newline before the next file's head is the next file's)
    const part = (p: string) => `${d.slice(d.indexOf(`diff --git a/${p} b/${p}`)).split(/\ndiff --git /)[0].replace(/\n$/, '')}\n`;
    assert.equal(part('empty.txt'), 'diff --git a/empty.txt b/empty.txt\nnew file mode 100644\n', 'an empty file: its head only');
    assert.match(part('one.txt'), /@@ -0,0 \+1 @@\n\+only\n$/);
    assert.match(part('noeol.txt'), /@@ -0,0 \+1,2 @@\n\+x\n\+y\n\\ No newline at end of file\n$/);
    assert.match(part('crlf.txt'), /@@ -0,0 \+1,2 @@\n\+p\n\+q\n$/, 'CRLF lines as lines');
    assert.match(part('bin.dat'), /Binary files \/dev\/null and b\/bin\.dat differ/);
    assert.deepEqual(later?.map((f) => f.path), ['big.log'], 'too large to be read with the others: named');
    assert.equal((await gitFilesDiff(root, later!))[0].diff, 'diff --git a/big.log b/big.log\n\\ Not shown: the file has more than 16 MB\n');
    if (links) {
      for (const [to, at] of [[outside, 'out.lnk'], ['gone', 'broken.lnk']]) assert.ok(part(at).includes(`new file mode 120000\n--- /dev/null\n+++ b/${at}\n@@ -0,0 +1 @@\n+${to}\n\\ No newline`), part(at));
      assert.ok(!d.includes('not of this project'));
    }
    assert.equal(part('inner/'), 'diff --git a/inner/ b/inner/\n\\ Not shown: it is a git repository of its own\n', 'a folder is not read as a file');
    assert.equal((await gitFilesDiff(root, [{ path: 'inner/', fresh: true }]))[0].diff, part('inner/'));
  });

  it('what is staged, for the model that writes the commit message: cut at its limit, the rest counted; a repository with no commit', async () => {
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
    await assert.rejects(gitChanges(join(root, 'nope')), /./);
  });
});

// how the window reads a diff (plain JS): found from the source tree or from dist/
let top = dirname(fileURLToPath(import.meta.url));
while (!existsSync(join(top, 'desktop', 'renderer', 'markup.js')) && dirname(top) !== top) top = dirname(top);
const { parseDiff } = (await import(pathToFileURL(join(top, 'desktop', 'renderer', 'markup.js')).href)) as { parseDiff: (diff: string) => Array<{ path: string }> };

/** the text of every file in its place: what was read at once, and the later ones as they are asked for */
async function together(all: Changes, read: (files: LaterFile[]) => Promise<Array<{ path: string; diff: string }>>): Promise<string> {
  const later = all.later ?? [];
  // (as the window does: what did not come yet is asked for again)
  const texts: Array<{ path: string; diff: string }> = [];
  while (texts.length < later.length) {
    const some = await read(later.slice(texts.length));
    assert.ok(some.length, 'at least one');
    texts.push(...some);
  }
  assert.deepEqual(texts.map((t) => t.path), later.map((f) => f.path));
  let out = '';
  let from = 0;
  later.forEach((f, i) => {
    out += all.diff.slice(from, f.at) + texts[i].diff;
    from = f.at;
  });
  return out + all.diff.slice(from);
}

describe('a change too large to be read at once', () => {
  /** 30 files changed in every way git knows, one of them larger than all the others together, and a few new ones */
  function many(): string {
    const lines = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w} ${i}\n`).join('');
    const root = repo({ ...Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`src/f${String(i).padStart(2, '0')}.txt`, lines(20, `line of ${i}`)])), 'big.txt': 'b\n', 'gone.txt': 'g\n', 'old [1].txt': lines(30, 'kept'), 'z-ı.txt': 'z\n' });
    writeFileSync(join(root, 'b.dat'), Buffer.from([0, 1, 2]));
    run(root, 'add', '-A');
    run(root, 'commit', '-qm', 'all');
    for (let i = 0; i < 24; i++) writeFileSync(join(root, `src/f${String(i).padStart(2, '0')}.txt`), lines(21, `line of ${i}`));
    writeFileSync(join(root, 'big.txt'), lines(5000, 'a line of the large file'));
    writeFileSync(join(root, 'b.dat'), Buffer.from([0, 1, 2, 3]));
    writeFileSync(join(root, 'z-ı.txt'), 'zz\n');
    run(root, 'rm', '-q', 'gone.txt');
    run(root, 'mv', 'old [1].txt', 'new [2].txt');
    return root;
  }

  it('the changed files: each is there, in its place, whatever is read at once – the others named, with how many lines they change; read when they are asked for', async () => {
    const root = many();
    for (let i = 0; i < 40; i++) writeFileSync(join(root, `fresh${String(i).padStart(2, '0')}.txt`), `fresh ${i}\n`);
    const whole = await gitChanges(root);
    assert.deepEqual(whole.later, []);
    const heads = (t: string) => [...t.matchAll(/^diff --git a\/.+? b\/(.+)$/gm)].map((m) => m[1]);
    const files = ok(await gitStatus(root)).files.map((f) => f.path);
    assert.deepEqual(heads(whole.diff).sort(), files.sort());
    for (const max of [0, 700, 6000, 100_000]) {
      const part = await gitChanges(root, max);
      assert.ok(part.diff.length <= max && part.later!.length > 0, `${part.diff.length} of ${max}`);
      assert.equal(heads(part.diff).length + part.later!.length, files.length, `each file once (${max})`);
      assert.equal(await together(part, (later) => gitFilesDiff(root, later)), whole.diff, `as if read at once (${max})`);
    }
    const { diff, later } = await gitChanges(root, 6000);
    assert.ok(heads(diff).includes('src/f05.txt'), 'the files after a large one are read with the others');
    const of = (p: string) => ({ ...later!.find((f) => f.path === p), at: undefined });
    assert.deepEqual(of('big.txt'), { path: 'big.txt', from: undefined, added: 5000, removed: 1, at: undefined });
    assert.equal((await gitChanges(root, 0)).later!.find((f) => f.path === 'new [2].txt')?.from, 'old [1].txt');
  });

  /** whatever is read at once, all of it together is what is read when there is room for all */
  async function same(root: string, cwd = root): Promise<string> {
    const whole = await gitChanges(cwd);
    assert.deepEqual(whole.later, []);
    for (const max of [0, 60, 300, 700]) {
      const part = await gitChanges(cwd, max);
      if (!max) assert.equal(part.diff, '');
      assert.equal(await together(part, (later) => gitFilesDiff(cwd, later)), whole.diff, `read ${max} at once`);
    }
    return whole.diff;
  }

  it('no commit yet: what stands in the folder, also of a file edited or deleted after it was staged, and of one only announced (git add -N)', async () => {
    const root = tmpProject({ 'edited.txt': 'first\n', 'gone.txt': 'gone\n', 'said.txt': 'said\n', 'new.txt': 'new\n' }, { prefix: 'k-app-git-unborn-' });
    run(root, 'init', '-q', '-b', 'main');
    ident(root);
    run(root, 'add', 'edited.txt', 'gone.txt');
    run(root, 'add', '-N', 'said.txt');
    writeFileSync(join(root, 'edited.txt'), 'second\n');
    rmSync(join(root, 'gone.txt'));
    assert.deepEqual([...(await same(root)).matchAll(/^[+-](?![+-])(.*)$/gm)].map((m) => m[0]), ['+second', '+said', '+new']);
  });

  it('a file called HEAD is no reason not to open the window, nor not to switch the branch', async () => {
    const root = repo({ 'a.txt': 'a\n', HEAD: 'h\n' });
    run(root, 'branch', 'other');
    writeFileSync(join(root, 'a.txt'), 'b\n');
    assert.match(await same(root), /^\+b$/m);
    run(root, 'checkout', '-q', '--detach');
    await gitCheckout(root, 'other');
    assert.equal(run(root, 'symbolic-ref', '--short', 'HEAD').trim(), 'other');
  });

  it('files that are much together do not come in one answer: the first ones, the others when they are asked for again', async () => {
    const root = repo(Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`t${i}.txt`, 't\n'])));
    for (let i = 0; i < 6; i++) for (const f of ['t', 'n']) writeFileSync(join(root, `${f}${i}.txt`), `${f}${i}\n`.repeat(700_000));
    const { diff, later } = await gitChanges(root, 0);
    assert.deepEqual([diff, later!.length], ['', 12]);
    const names = async (files: LaterFile[]) => (await gitFilesDiff(root, files)).map((f) => f.path);
    assert.deepEqual(await names(later!), ['t0.txt', 't1.txt', 't2.txt', 't3.txt']);
    assert.deepEqual(await names(later!.slice(4)), ['t4.txt', 't5.txt']);
    assert.deepEqual(await names(later!.slice(6)), ['n0.txt', 'n1.txt']);
    assert.deepEqual(await names(later!.slice(5)), ['t5.txt', 'n0.txt']);
    run(root, 'add', '-A');
    run(root, 'commit', '-qm', 'all');
    const sha = run(root, 'rev-parse', 'HEAD').trim();
    const all = await gitCommitDiff(root, sha, 0);
    assert.equal((await gitCommitFiles(root, sha, all.later!)).length, 4);
  });

  it('a file staged, or taken back from git, after it was named: what it changes is there all the same', async () => {
    const root = repo({ 'a.txt': 'a\n' });
    for (const f of ['one.txt', 'two.txt']) writeFileSync(join(root, f), `${f}\n`);
    run(root, 'add', 'two.txt');
    const { later } = await gitChanges(root, 0);
    assert.deepEqual(later!.map((f) => [f.path, !!f.fresh]), [['two.txt', false], ['one.txt', true]]);
    run(root, 'add', 'one.txt');
    run(root, 'reset', '-q', 'two.txt');
    assert.deepEqual((await gitFilesDiff(root, later!)).map((f) => /^\+(?!\+)(.*)$/m.exec(f.diff)?.[1]), ['two.txt', 'one.txt']);
  });

  it('names with a quote, a backslash, a tab or a line break: each file under the name it has in the panel', { skip: process.platform === 'win32' }, async () => {
    const root = repo({ 'a.dat': 'a\0', 'q"b.dat': 'q\0', 'back\\slash.txt': 's\n', 'm"ode.sh': 'm\n', 'z.txt': 'z\n' });
    for (const f of ['a.dat', 'q"b.dat']) writeFileSync(join(root, f), 'changed\0');
    for (const f of ['back\\slash.txt', 'z.txt', 'tab\tname.txt', 'line\nbreak "x".txt', 'new\\one.txt']) writeFileSync(join(root, f), 'changed\n');
    chmodSync(join(root, 'm"ode.sh'), 0o755);
    const names = (t: string) => parseDiff(t).map((f) => f.path);
    assert.deepEqual(names(await same(root)).sort(), ok(await gitStatus(root)).files.map((f) => f.path).sort());
    const { later } = await gitChanges(root, 0);
    for (const f of later!) assert.deepEqual(names((await gitFilesDiff(root, [f]))[0].diff), [f.path]);
  });

  it('git diff and git status do not say the same of a file: a rename only one of them sees, a staged one that was renamed again, one taken out of git that is still there', async () => {
    const text = (w: string) => Array.from({ length: 30 }, (_, i) => `${w} ${i}\n`).join('');
    const root = repo({ 'a.txt': 'a\n', 'seen.txt': text('seen'), 'twice.txt': text('twice'), 'out.txt': text('out') });
    // (deleted, not staged; the same text under another name, staged)
    writeFileSync(join(root, 'seen2.txt'), `${text('seen')}more\n`);
    run(root, 'add', 'seen2.txt');
    rmSync(join(root, 'seen.txt'));
    run(root, 'mv', 'twice.txt', 'twice2.txt');
    renameSync(join(root, 'twice2.txt'), join(root, 'twice3.txt'));
    run(root, 'rm', '-q', '--cached', 'out.txt');
    writeFileSync(join(root, 'a.txt'), 'b\n');
    const d = await same(root);
    assert.match(d, /^rename from seen\.txt$/m);
    assert.match(d, /^deleted file mode[^\n]*\nindex[^\n]*\n--- a\/twice\.txt$/m);
    assert.equal([...d.matchAll(/^diff --git a\/out\.txt/gm)].length, 2, 'taken out, and new');
    // git told not to look for renames
    run(root, 'config', 'diff.renames', 'false');
    run(root, 'config', 'status.renames', 'false');
    await same(root);
  });

  it('a project that is a folder in its repository: every file of the repository, the new ones, too; a commit the same', async () => {
    const root = repo({ 'app/a.txt': 'a\n', 'lib/b.txt': 'b\n' });
    for (const f of ['app/a.txt', 'lib/b.txt', 'app/new.txt', 'lib/new.txt']) writeFileSync(join(root, f), `changed ${f}\n`);
    const d = await same(root, join(root, 'app'));
    assert.deepEqual([...d.matchAll(/^\+changed (.*)$/gm)].map((m) => m[1]), ['app/a.txt', 'lib/b.txt', 'app/new.txt', 'lib/new.txt']);
    run(root, 'add', '-A');
    run(root, 'commit', '-qm', 'all');
    const sha = run(root, 'rev-parse', 'HEAD').trim();
    const whole = await gitCommitDiff(join(root, 'app'), sha);
    assert.equal([...whole.diff.matchAll(/^\+changed /gm)].length, 4);
    assert.equal(await together(await gitCommitDiff(join(root, 'app'), sha, 0), (later) => gitCommitFiles(join(root, 'app'), sha, later)), whole.diff);
  });

  it('a project that is a link to a folder of the repository: its new files are read, and nothing beside the link', { skip: process.platform === 'win32' }, async () => {
    const root = repo({ 'app/a.txt': 'a\n' });
    for (const f of ['app/new.txt', 'new.txt']) writeFileSync(join(root, f), `${f}\n`);
    const home = tmpProject({ 'app/new.txt': 'not of this project\n', 'new.txt': 'nor this\n' }, { prefix: 'k-app-git-link-' });
    symlinkSync(join(root, 'app'), join(home, 'link'));
    assert.deepEqual([...(await same(root, join(home, 'link'))).matchAll(/^\+(?!\+)(.*)$/gm)].map((m) => m[1]), ['app/new.txt', 'new.txt']);
  });

  it('whatever the person set in git: every file with its name as the window reads it, a merge with what came in', async () => {
    const root = repo({ 'a.txt': 'a\n', 'app/m.sh': 'm\n', 'r.txt': 'renamed\n' });
    run(root, 'checkout', '-qb', 'work');
    writeFileSync(join(root, 'p.png'), Buffer.from([0, 1, 2]));
    writeFileSync(join(root, 'a.txt'), 'b\n');
    run(root, 'mv', 'r.txt', 's.txt');
    run(root, 'add', '-A');
    run(root, 'update-index', '--chmod=+x', 'app/m.sh');
    run(root, 'commit', '-qm', 'work');
    run(root, 'reset', '-q', '--hard');
    run(root, 'checkout', '-q', 'main');
    run(root, 'merge', '-q', '--no-ff', '-m', 'merge', 'work');
    const sha = run(root, 'rev-parse', 'HEAD').trim();
    const plain = await gitCommitDiff(root, sha);
    const heads = ['a/a.txt b/a.txt', 'a/app/m.sh b/app/m.sh', 'a/p.png b/p.png', 'a/r.txt b/s.txt'];
    assert.deepEqual([...plain.diff.matchAll(/^diff --git (.*)$/gm)].map((m) => m[1]), heads);
    for (const [k, v] of [['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['diff.relative', 'true'], ['log.diffMerges', 'cc'], ['log.diffMerges', 'off'], ['color.ui', 'always'], ['diff.renames', 'false'], ['log.showSignature', 'true']]) {
      run(root, 'config', k, v);
      for (const cwd of [root, join(root, 'app')]) {
        assert.equal((await gitCommitDiff(cwd, sha)).diff, plain.diff, `${k}=${v}`);
        assert.equal(await together(await gitCommitDiff(cwd, sha, 0), (later) => gitCommitFiles(cwd, sha, later)), plain.diff, `${k}=${v}, by themselves`);
      }
      assert.equal(ok(await gitStatus(root)).commits[0]?.sha, plain.sha, `${k}=${v}, the list`);
      run(root, 'config', '--unset', k);
    }
    run(root, 'config', 'log.showRoot', 'false');
    assert.match((await gitCommitDiff(root, run(root, 'rev-list', '--max-parents=0', 'HEAD').trim())).diff, /^\+renamed$/m, 'the first commit');
    run(root, 'config', 'diff.mnemonicPrefix', 'true');
    writeFileSync(join(root, 'p.png'), Buffer.from([0, 1, 2, 3]));
    assert.match(await same(root), /^diff --git a\/p\.png b\/p\.png$/m);
  });

  it('a file that became a link has two parts in git\'s text: none of the others is lost by it', { skip: process.platform === 'win32' }, async () => {
    const root = repo({ 'a.txt': 'a\n', 'b.txt': 'b\n', 'c.txt': 'c\n', 'd.txt': 'd\n' });
    for (const f of ['a', 'c']) writeFileSync(join(root, `${f}.txt`), `${f}${f}\n`);
    rmSync(join(root, 'b.txt'));
    symlinkSync('a.txt', join(root, 'b.txt'));
    writeFileSync(join(root, 'd.txt'), 'dd\n'.repeat(400));
    assert.equal([...(await same(root)).matchAll(/^diff --git a\/b\.txt/gm)].length, 2);
  });

  it('names that are not UTF-8 (an old commit): the lines are there', { skip: process.platform !== 'linux' }, async () => {
    const root = repo({ 'a.txt': 'a\n' });
    for (const [byte, text] of [[0xfe, 'with an s'], [0xf0, 'with a g']] as const) writeFileSync(Buffer.concat([Buffer.from(`${root}/dosya-`), Buffer.from([byte]), Buffer.from('.txt')]), `${text}\n`);
    run(root, 'add', '-A');
    run(root, 'commit', '-qm', 'old names');
    const sha = run(root, 'rev-parse', 'HEAD').trim();
    const { later } = await gitCommitDiff(root, sha, 0);
    const got = (await gitCommitFiles(root, sha, later!)).map((f) => f.diff).join('');
    assert.match(got, /^\+with an s$/m);
    assert.match(got, /^\+with a g$/m);
    // a new one cannot be found by such a name: it is there, and says so
    writeFileSync(Buffer.concat([Buffer.from(`${root}/yeni-`), Buffer.from([0xfe])]), 'x\n');
    assert.match((await gitChanges(root)).diff, /^diff --git a\/yeni-\ufffd .*\n\\ Not shown: its name is not UTF-8$/m);
  });

  it('only the file that is asked for, and only what git knows or lists as new: not one its name matches as a pattern, not one as it was, not one outside', async () => {
    const root = repo({ 'same.txt': 's\n', '[id].txt': 'one\n', 'i.txt': 'i\n' });
    for (const f of ['[id].txt', 'i.txt', 'a.txt']) writeFileSync(join(root, f), `changed ${f}\n`);
    const got = await gitFilesDiff(root, [{ path: '[id].txt' }, { path: 'same.txt' }, ...['same.txt', '../../etc/passwd', '/etc/passwd', '*'].map((path) => ({ path, fresh: true })), { path: 'a.txt', fresh: true }]);
    assert.deepEqual(got.map((f) => [...f.diff.matchAll(/^\+(?!\+\+)(.*)$/gm)].map((m) => m[1])), [['changed [id].txt'], [], [], [], [], [], ['changed a.txt']]);
    // (whether git refuses it, or finds nothing there)
    for (const path of ['../../etc/passwd', '/etc/passwd']) assert.equal(await gitFilesDiff(root, [{ path }]).then(([f]) => f.diff, () => ''), '', path);
  });

  it('files of many megabytes: the others are read as always, or by themselves when it is far too much for once; one of more than 16 MB says that it is not shown', async () => {
    const root = repo({ 'a.txt': 'a\n', 'data.txt': 'd\n' });
    writeFileSync(join(root, 'a.txt'), 'changed\n');
    // (git warns of the line ends then: that is not why)
    run(root, 'config', 'core.autocrlf', 'true');
    for (const mb of [17, 65]) {
      writeFileSync(join(root, 'data.txt'), `${'x'.repeat(1023)}\n`.repeat(mb * 1024));
      const all = await gitChanges(root);
      assert.deepEqual(all.later?.map((f) => [f.path, f.added]), [...(mb === 65 ? [['a.txt', 1]] : []), ['data.txt', mb * 1024]]);
      const [a, data] = await gitFilesDiff(root, [{ path: 'a.txt' }, { path: 'data.txt' }]);
      assert.match(a.diff, /^\+changed$/m);
      assert.equal(all.diff, mb === 65 ? '' : a.diff);
      assert.equal(data.diff, 'diff --git a/data.txt b/data.txt\n\\ Not shown: its changes are more than 16 MB\n');
    }
  });

  it('a new file that cannot be opened is there, and says so', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
    const root = repo();
    writeFileSync(join(root, 'shut.txt'), 'x\n', { mode: 0o000 });
    assert.match((await gitChanges(root)).diff, /^diff --git a\/shut\.txt b\/shut\.txt\n\\ Not shown: it could not be read \(.*\)\n$/);
  });

  it('a commit: the same; a commit that merges shows what came in with it', async () => {
    const root = many();
    run(root, 'checkout', '-qb', 'work');
    run(root, 'add', '-A');
    run(root, 'commit', '-qm', 'much');
    const whole = await gitCommitDiff(root, run(root, 'rev-parse', 'HEAD').trim());
    assert.deepEqual(whole.later, []);
    for (const max of [0, 700, 6000, 100_000]) {
      const part = await gitCommitDiff(root, whole.sha, max);
      assert.ok(part.diff.length <= max && part.later!.length > 0);
      assert.equal(await together(part, (later) => gitCommitFiles(root, whole.sha, later)), whole.diff, `as if read at once (${max})`);
    }
    run(root, 'checkout', '-q', 'main');
    writeFileSync(join(root, 'on-main.txt'), 'm\n');
    run(root, 'add', '-A');
    run(root, 'commit', '-qm', 'on main');
    run(root, 'merge', '-q', '--no-ff', '-m', 'merge work', 'work');
    const merge = await gitCommitDiff(root, run(root, 'rev-parse', 'HEAD').trim());
    assert.equal(merge.subject, 'merge work');
    assert.equal(merge.diff, whole.diff, 'all of the branch, nothing of the one it was merged into');
    const named = await gitCommitDiff(root, merge.sha, 0);
    assert.equal(await together(named, (later) => gitCommitFiles(root, merge.sha, later)), whole.diff);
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
    const some = async (files: unknown[]) => ((await svc.call('git.show', { project: root, sha: run(root, 'rev-parse', 'HEAD').trim(), files })) as { files: Array<{ path: string; diff: string }> }).files;
    assert.deepEqual(await some([{ path: 'x.txt' }]), [{ path: 'x.txt', diff: r.diff }]);
    run(root, 'mv', 'x.txt', 'z.txt');
    run(root, 'commit', '-qam', 'refactor: z');
    assert.match((await some([{ path: 'z.txt', from: 'x.txt' }]))[0].diff, /^rename from x\.txt$/m);
    await assert.rejects(() => svc.call('git.show', { project: root, sha: 'zz' }), /not a commit id/);
    await assert.rejects(() => svc.call('git.show', { project: root, sha: '--output=x', files: [{ path: 'x.txt' }] }), /not a commit id/);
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
    const some = (await svc.call('git.diff', { project: root, files: [{ path: 'a.txt' }, { path: 'none.txt', fresh: true }] })) as { files: Array<{ path: string; diff: string }> };
    assert.match(some.files[0].diff, /^\+unsaved work$/m);
    assert.deepEqual(some.files[1], { path: 'none.txt', diff: '' });
    const all = (await svc.call('git.diff', { project: root })) as { diff: string };
    assert.match(all.diff, /^-feature$/m);
    await assert.rejects(() => svc.call('git.branches', { project: join(root, 'missing') }), /does not exist/);
  });
});
