import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { commit, g, project, put, ten, turn } from './snapshot-moves-kit.js';

/** … what the agent committed, and what became of the commit in the same turn: a reset, a rebase, a merge on the server. */

describe('files git itself brought into the folder while the turn worked are not its changes', () => {
  it('what the agent committed stays its change, whatever git does with that commit in the same turn', async () => {
    // the push is refused: its commit goes on top of the server's
    const pulled = project();
    const p = await turn(pulled, () => { commit(pulled, { 'same.txt': 'mine\n', 'mine.txt': 'n\n' }); g(pulled, 'pull', '-q', '--rebase', '.', 'other'); });
    assert.deepEqual([p.files, p.brought], [['a mine.txt', 'm same.txt'], 5]);
    // a branch of its own, merged; and one it only left for a look at main
    for (const last of [['merge', '-q', 'feature'], ['merge', '-q', '--no-ff', '-m', 'm', 'feature'], ['checkout', '-q', 'feature']]) {
      const root = project();
      const r = await turn(root, () => { g(root, 'checkout', '-qb', 'feature'); commit(root, { 'same.txt': 'mine\n', 'mine.txt': 'n\n' }); g(root, 'checkout', '-q', 'main'); g(root, ...last); });
      assert.deepEqual([r.files, r.brought], [['a mine.txt', 'm same.txt'], 0], last.join(' '));
    }
    // both sides changed a file: its part of it is what is shown, and what goes; so when somebody went on from its commit
    const last = ten.replace('line 9', 'theirs');
    for (const how of ['merge', 'rebase', 'on top']) {
      const root = project({ files: { 'long.txt': ten }, other: { 'long.txt': last } });
      const r = await turn(root, () => {
        commit(root, { 'long.txt': ten.replace('line 0', 'mine') });
        if (how !== 'on top') return void g(root, 'pull', '-q', how === 'merge' ? '--no-rebase' : '--rebase', '.', 'other');
        g(root, 'worktree', 'add', '-q', '-b', 'server', `${root}-server`);
        g(`${root}-server`, 'merge', '-q', '-m', 'm', 'other');
        g(root, 'merge', '-q', '--ff-only', 'server');
      });
      assert.deepEqual([r.files, r.brought, r.diff.split('\n').filter((l) => /^[+-](?![+-])/.test(l))], [['m long.txt'], 5, ['-line 0', '+mine']], how);
      assert.equal(readFileSync(join(root, 'long.txt'), 'utf8'), last, how);
    }
  });

  it('… what the person had changed and the agent committed is not its change, also when git merged it with the server\'s', async () => {
    const root = project({ files: { 'long.txt': ten }, other: { 'long.txt': ten.replace('line 9', 'theirs') } });
    put(root, 'long.txt', ten.replace('line 0', 'the person\'s'));
    const r = await turn(root, () => { g(root, 'commit', '-qam', 'the person\'s'); g(root, 'pull', '-q', '--rebase', '.', 'other'); put(root, 'note.md', 'n\n'); });
    assert.deepEqual([r.files, r.brought, r.status], [['a note.md'], 6, '']);
  });

  it('… committed by the agent and taken out of the commit again, it is the person\'s as before; thrown away with the commit, Discard has it', async () => {
    const own = [ten.replace('line 0', 'the person\'s'), 'notes\n'];
    const show = async (...then: string[][]) => {
      const root = project();
      commit(root, { 'a.txt': ten });
      g(root, 'checkout', '-qb', 'more');
      commit(root, { 'server.txt': 's\n', 'a.txt': ten.replace('line 9', 'theirs') });
      g(root, 'checkout', '-q', 'main');
      put(root, 'a.txt', own[0]!);
      put(root, 'notes.txt', own[1]!);
      const r = await turn(root, () => { put(root, 'b.txt', 'mine\n'); g(root, 'add', '-A'); g(root, 'commit', '-qm', 'all'); for (const a of then) g(root, ...a); });
      assert.deepEqual(['a.txt', 'notes.txt'].map((f) => readFileSync(join(root, f), 'utf8')), own, then.join(' '));
      return r.files;
    };
    assert.deepEqual(await show(['reset', '-q', '--soft', 'HEAD~1']), ['m b.txt']);
    assert.deepEqual(await show(['reset', '-q', 'HEAD~1'], ['commit', '-qm', 'only its own', 'b.txt']), ['m b.txt']);
    for (const to of ['HEAD~1', 'other']) assert.deepEqual(await show(['reset', '-q', '--hard', to]), ['m a.txt', 'd notes.txt'], to);
    // (git had merged it with the server's meanwhile: Discard gives back what was there, byte for byte)
    for (const [how, to, ...files] of [['-q', 'HEAD~1', 'm b.txt'], ['--hard', 'HEAD~1', 'd notes.txt'], ['--hard', 'main~3', 'd notes.txt']]) assert.deepEqual(await show(['pull', '-q', '--rebase', '.', 'more'], ['reset', '-q', how!, to!]), ['m a.txt', ...files], `${how} ${to}`);
  });

  it('… a reset that leaves the folder as it is (--soft, --mixed) brought nothing, also to where the server has gone on', async () => {
    for (const how of ['--soft', '--mixed']) {
      // (the files of "other" came with the checkout, and are in the folder still)
      for (const to of ['main', 'main~2']) {
        const root = project();
        commit(root, { 'p.txt': 'the person\'s\n' });
        const r = await turn(root, () => { commit(root, { 'same.txt': 'mine\n' }); g(root, 'checkout', '-q', 'other'); g(root, 'merge', '-q', '-m', 'm', 'main'); g(root, 'reset', '-q', how, to); g(root, 'add', '-A'); g(root, 'commit', '-qm', 'as one'); });
        assert.deepEqual([r.files, r.brought], [['m same.txt'], 5], `${how} ${to}`);
      }
      const server = project();
      commit(server, { 'p.txt': 'the person\'s\n' });
      const s = await turn(server, () => { commit(server, { 'same.txt': 'mine\n' }); g(server, 'reset', '-q', how, 'other'); });
      assert.deepEqual([s.files, s.brought, readFileSync(join(server, 'p.txt'), 'utf8')], [['m same.txt'], 0, 'the person\'s\n'], how);
      // the agent wrote in it, too: then it is as neither commit has it, and what the person had committed is what was there before
      for (const to of ['main', 'other']) {
        const root = project();
        g(root, 'checkout', '-qb', 'feature');
        commit(root, { 'p.txt': 'the person\'s\n' });
        g(root, 'branch', 'pushed');
        const r = await turn(root, () => {
          for (const b of ['main', 'feature']) g(root, 'checkout', '-q', b);
          put(root, 'p.txt', 'the person\'s\nmine\n');
          g(root, 'reset', '-q', how, to);
          g(root, 'add', '-A');
          g(root, 'commit', '-qm', 'as one');
        });
        assert.deepEqual([r.files, r.brought, readFileSync(join(root, 'p.txt'), 'utf8')], [['m p.txt'], 0, 'the person\'s\n'], `${how} ${to}`);
      }
      // a commit of the person's taken back, and its file carried to another branch: it stands as it did
      const carried = project();
      commit(carried, { 'p.txt': 'the person\'s\n' });
      const c = await turn(carried, () => { g(carried, 'reset', '-q', how, 'HEAD~1'); g(carried, 'checkout', '-q', 'other'); put(carried, 'note.md', 'n\n'); });
      assert.deepEqual([c.files, c.brought, readFileSync(join(carried, 'p.txt'), 'utf8')], [['a note.md'], 5, 'the person\'s\n'], how);
    }
  });

  it('… a commit of the person\'s that a reset took out of every branch: what is lost is shown, and Discard has it', async () => {
    const files = { 'long.txt': ten.replace('line 0', 'the person\'s'), 'p.txt': 'p\n' };
    const show = async (pushed: boolean, ...then: string[][]) => {
      const root = project({ files: { 'long.txt': ten }, other: { 'long.txt': ten.replace('line 9', 'theirs') } });
      commit(root, files);
      if (pushed) g(root, 'branch', 'pushed');
      const r = await turn(root, () => { for (const a of then) g(root, ...a); });
      return { files: r.files, brought: r.brought, is: Object.keys(files).map((f) => existsSync(join(root, f)) && readFileSync(join(root, f), 'utf8')) };
    };
    const hard = ['reset', '-q', '--hard', 'other'];
    for (const then of [[hard], [['reset', '-q', '--hard', 'HEAD~1'], ['pull', '-q', '--ff-only', '.', 'other']]]) assert.deepEqual(await show(false, ...then), { files: ['m long.txt', 'd p.txt'], brought: 5, is: Object.values(files) }, then.join(' '));
    assert.deepEqual(await show(true, hard), { files: [], brought: 7, is: [ten.replace('line 9', 'theirs'), false] });
    // (the push was refused: its commit goes on top of the server's)
    const again = await show(false, ['reset', '-q', '--soft', 'HEAD~1'], ['stash', '-q'], ['pull', '-q', '--ff-only', '.', 'other'], ['stash', 'pop', '-q'], ['commit', '-qam', 'again']);
    assert.equal(again.is[0], files['long.txt']);
  });

  it('… its commits, merged on the server as one or made anew there, and pulled: its changes', async () => {
    const theirs = ten.replace('line 9', 'theirs');
    const pulled = async (server: string[][], o: { first?: (root: string) => void; act?: (root: string) => void } = {}) => {
      const root = project({ files: { 'long.txt': ten }, other: { 'long.txt': theirs } });
      o.first?.(root);
      const r = await turn(root, () => {
        g(root, 'worktree', 'add', '-q', '-b', 'server', `${root}-server`, 'other');
        if (!g(root, 'branch', '--list', 'feature')) g(root, 'checkout', '-qb', 'feature');
        if (o.act) o.act(root);
        else commit(root, { 'same.txt': 'mine\n', 'mine.txt': 'n\n', 'long.txt': ten.replace('line 0', 'mine') });
        for (const a of server) g(`${root}-server`, ...a);
        g(root, 'checkout', '-q', 'main');
        g(root, 'pull', '-q', '--ff-only', '.', 'server');
      });
      assert.equal(readFileSync(join(root, 'long.txt'), 'utf8'), theirs);
      return [r.files, r.brought, r.status];
    };
    const squash = [['merge', '-q', '--squash', 'feature'], ['commit', '-qm', 'as one (#1)']];
    for (const how of [squash, [['cherry-pick', 'feature']]]) assert.deepEqual(await pulled(how), [['m long.txt', 'a mine.txt', 'm same.txt'], 5, 'M long.txt\n D mine.txt\n M same.txt'], how.join(' '));
    // (what the person had in the folder, committed with it, is not)
    assert.deepEqual(await pulled(squash, { first: (root) => put(root, 'same.txt', 'the person\'s\n'), act: (root) => commit(root, { 'mine.txt': 'n\n' }) }), [['a mine.txt'], 6, 'D mine.txt']);
    // a file it only gave back what main has: that is on the other branch
    const first = (root: string) => { g(root, 'checkout', '-qb', 'feature'); commit(root, { 'same.txt': 'the person\'s\n', 'p.txt': 'p\n' }); };
    assert.deepEqual(await pulled([['commit', '-q', '--allow-empty', '-m', 'later']], { first, act: (root) => { rmSync(join(root, 'p.txt')); commit(root, { 'same.txt': 'same\n' }); } }), [[], 8, '']);
    // and one it took over from a branch, before it went there, is of that branch
    const root = project();
    g(root, 'checkout', '-q', 'other');
    process.env.GIT_COMMITTER_DATE = '2020-01-01T00:00:00Z';
    try {
      g(root, 'commit', '-q', '--amend', '--no-edit');
    } finally {
      delete process.env.GIT_COMMITTER_DATE;
    }
    g(root, 'checkout', '-q', 'main');
    const r = await turn(root, () => { g(root, 'checkout', '-q', 'other', '--', 'a.txt'); g(root, 'commit', '-qm', 'taken over'); g(root, 'checkout', '-q', 'other'); });
    assert.deepEqual([r.files, r.brought, r.status], [[], 5, '']);
  });
});
