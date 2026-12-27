import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { FolderSnapshot } from '../../src/agents/snapshot.js';
import { g, project, put, turn } from './snapshot-moves-kit.js';

/** The agent goes to another branch, or pulls: what git put into the folder is not its change. */

describe('files git itself brought into the folder while the turn worked are not its changes', () => {
  it('the agent went to another branch: only what it did itself is its change, and Discard leaves the branch as it is', async () => {
    const root = project();
    // (as seen on 2026-12-27: one new file, and Discard wrote the seven of the old branch into the new one)
    const r = await turn(root, () => { g(root, 'checkout', '-q', 'other'); put(root, 'note.md', 'one line\n'); });
    assert.deepEqual(r, { files: ['a note.md'], brought: 5, how: 'checkout: moving from main to other', diff: r.diff, status: '' });
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a1\nother\n');
    // only the branch, and there and back again: nothing is changed
    assert.deepEqual(await turn(root, () => void g(root, 'checkout', '-q', 'main')), { files: [], brought: 5, how: 'checkout: moving from other to main', diff: '', status: '' });
    const back = await turn(root, () => { g(root, 'checkout', '-q', 'other'); g(root, 'checkout', '-q', 'main'); put(root, 'b.txt', 'b2\n'); });
    assert.deepEqual([back.files, back.brought, back.status], [['m b.txt'], 0, '']);
  });

  it('… what it changed there is a change of what git brought: Discard gives that back', async () => {
    const root = project();
    const r = await turn(root, () => { g(root, 'checkout', '-q', 'other'); put(root, 'a.txt', 'a1\nmine\n'); put(root, 'b.txt', 'b1\n'); put(root, 'same.txt', 'new\n'); rmSync(join(root, 'f.txt')); put(root, 'c.txt', 'again\n'); });
    assert.deepEqual([r.files, r.brought, r.status], [['m a.txt', 'm b.txt', 'a c.txt', 'd f.txt', 'm same.txt'], 1, '']);
    assert.match(r.diff, /^-other\n\+mine$/m);
  });

  it('… its commits are in the branch it made them on; on a branch it made here they are its changes, as before', async () => {
    const root = project();
    const r = await turn(root, () => { put(root, 'a.txt', 'mine\n'); put(root, 'new.txt', 'n\n'); g(root, 'add', '.'); g(root, 'commit', '-qm', 'mine'); g(root, 'checkout', '-q', 'other'); });
    assert.deepEqual([r.files, r.brought, r.status], [[], 5, '']);
    g(root, 'checkout', '-q', 'main');
    const own = await turn(root, () => { g(root, 'checkout', '-qb', 'feature'); put(root, 'a.txt', 'mine too\n'); g(root, 'commit', '-qam', 'mine too'); });
    assert.deepEqual([own.files, own.brought, own.status], [['m a.txt'], 0, 'M a.txt']);
    // taken back (reset): its own work, too
    g(root, 'checkout', '-q', '.');
    const reset = await turn(root, () => void g(root, 'reset', '-q', '--hard', 'HEAD~1'));
    assert.deepEqual([reset.files, reset.brought], [['m a.txt'], 0]);
  });

  it('… a pull, a merge and a rebase bring files too; of a merge with conflicts the resolved files are its work', async () => {
    for (const act of [['merge', '-q', '--ff-only', 'other'], ['merge', '-q', '--no-ff', '-m', 'm', 'other'], ['pull', '-q', '--ff-only', '.', 'other'], ['pull', '-q', '--rebase', '.', 'other']]) {
      const root = project();
      const r = await turn(root, () => { g(root, ...act); put(root, 'note.md', 'n\n'); });
      assert.deepEqual([r.files, r.brought, r.status], [['a note.md'], 5, ''], act.join(' '));
    }
    const rebased = project();
    put(rebased, 'same.txt', 'ours\n');
    g(rebased, 'commit', '-qam', 'ours');
    const r = await turn(rebased, () => void g(rebased, 'rebase', '-q', 'other'));
    assert.deepEqual([r.files, r.brought, r.status], [[], 5, '']);
    const root = project();
    put(root, 'a.txt', 'ours\n');
    g(root, 'commit', '-qam', 'ours');
    const m = await turn(root, () => { assert.throws(() => g(root, 'merge', '-q', 'other')); put(root, 'a.txt', 'both\n'); g(root, 'add', '.'); g(root, 'commit', '-qm', 'merged'); });
    assert.deepEqual([m.files, m.brought, m.status], [['m a.txt'], 4, 'M a.txt']);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'ours\n');
  });

  it('… what was in a file and in no commit is not lost: a branch forced over it is a change of the turn, and Discard has it', async () => {
    const root = project();
    put(root, 'a.txt', 'not committed\n');
    put(root, 'f.txt', 'nor this\n');
    const r = await turn(root, () => void g(root, 'checkout', '-qf', 'other'));
    assert.deepEqual([r.files, r.brought], [['m a.txt', 'm f.txt'], 3]);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'not committed\n');
    assert.equal(readFileSync(join(root, 'f.txt'), 'utf8'), 'nor this\n');
    // committed first, on a branch the folder is no longer on: as well
    const kept = project();
    put(kept, 'a.txt', 'not committed\n');
    const c = await turn(kept, () => { g(kept, 'commit', '-qam', 'the person\'s, too'); g(kept, 'checkout', '-q', 'other'); });
    assert.deepEqual([c.files, c.brought, readFileSync(join(kept, 'a.txt'), 'utf8')], [['m a.txt'], 4, 'not committed\n']);
  });

  it('… also with the line ends of Windows, in a folder inside a repository, a repository of long ids, a file that is a folder on the other branch, Kurultay\'s own files in a commit', async () => {
    const crlf = project({ config: { 'core.autocrlf': 'true' } });
    const w = await turn(crlf, () => { g(crlf, 'checkout', '-q', 'other'); put(crlf, 'b.txt', 'other\r\nmine\r\n'); });
    assert.deepEqual([w.files, w.brought, w.status], [['m b.txt'], 4, '']);
    assert.equal(readFileSync(join(crlf, 'b.txt'), 'utf8'), 'other\r\n');
    const inner = project({ files: { 'app/x.txt': 'x1\n' }, other: { 'app/x.txt': 'x2\n' } });
    const i = await turn(inner, () => { g(inner, 'checkout', '-q', 'other'); put(inner, 'app/n.txt', 'n\n'); }, join(inner, 'app'));
    assert.deepEqual([i.files, i.brought, i.status], [['a n.txt'], 1, '']);
    const long = project({ init: ['--object-format=sha256'] });
    const l = await turn(long, () => { g(long, 'checkout', '-q', 'other'); put(long, 'note.md', 'n\n'); });
    assert.deepEqual([l.files, l.brought, l.status], [['a note.md'], 5, '']);
    const swap = project({ files: { 'd': 'a file\n' }, other: {} });
    const sw = await turn(swap, () => { g(swap, 'checkout', '-q', 'other'); put(swap, 'd/e.txt', 'mine\n'); });
    assert.deepEqual([sw.files, sw.status], [['m d/e.txt'], '']);
    const kept = project({ files: { '.kurultay/k.json': '1\n' }, other: { '.kurultay/k.json': '2\n' } });
    const k = await turn(kept, () => void g(kept, 'checkout', '-q', 'other'));
    assert.deepEqual([k.files, k.status], [[], '']);
  });

  it('… also when the app was closed in the middle of the turn, and when git began its list of moves anew', async () => {
    const root = project();
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const before = await new FolderSnapshot(root, store).take();
    g(root, 'checkout', '-q', 'other');
    put(root, 'note.md', 'n\n');
    (FolderSnapshot as unknown as { stands: Map<string, unknown> }).stands.clear();
    assert.deepEqual((await new FolderSnapshot(root, store).since(before)).files.map((f) => f.path), ['note.md']);
    // (nothing is known of the moves then: as if git had none)
    g(root, 'reflog', 'expire', '--expire=now', '--all');
    assert.equal((await new FolderSnapshot(root, store).since(before)).files.length, 6);
  });
});
