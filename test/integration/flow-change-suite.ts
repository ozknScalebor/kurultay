import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'node:test';
import { bare, git, useJiraKit } from '../jira-modes-kit.js';
import { branch, mrOf, othersCommit, spread, subjects, tip } from './flow-kit.js';

/** The one flow in all four places (flow-kit.ts): Change, and somebody else's push meanwhile. */

/** `part`: 0 to 2 – the scenarios are spread over 3 files */
export function flowChangeSuite(part: number): void {
  const { everywhere } = spread(part, 3);
  useJiraKit();

  describe('one flow: Change', () => {
    everywhere('after the push the name stays; the branch it goes into can change until the merge request is open', async (w) => {
      const other = `rel-${w.n}`;
      git(bare, 'branch', other, w.home);
      git(w.root, 'fetch', '-q');
      const name = branch(w, `named-${w.n}`);
      await w.commit('src/one.js', 'feat: one', { name });
      assert.equal((await w.call('git.push')).ok, true);
      const q = await w.call('git.where');
      assert.deepEqual([q.ask?.fixed, q.ask?.name, q.ask?.onlyNew, q.ask?.into], [true, name, `${name} is on the server already`, w.home]);
      assert.ok(q.ask?.targets?.includes(other), q.ask?.targets?.join(', '));
      await assert.rejects(() => w.call('git.where', { name: 'feature/x' }), /is on the server already/);
      await assert.rejects(() => w.call('git.where', { stay: true }), /is on the server already/);
      const r = await w.call('git.where', { name, into: other });
      assert.deepEqual([r.ok, r.status.flow.into, r.status.flow.branch], [true, other, name], r.error);
      const m = await w.call('git.request');
      assert.equal(m.ok, true, m.error);
      assert.equal(mrOf(name)?.target_branch, other);
      await assert.rejects(() => w.call('git.where', { name, into: w.home }), /is open already/);
    });

    everywhere('a name git refuses, one that is here or on the server: said, and nothing is made, committed or sent', async (w) => {
      othersCommit(`there-${w.n}`, w.home);
      git(w.root, 'fetch', '-q');
      git(w.root, 'branch', `here-${w.n}`);
      const was = tip('HEAD', w.root);
      await assert.rejects(() => w.commit('src/one.js', 'feat: one', { name: 'bad name' }), /git does not take the branch name "bad name"/);
      await assert.rejects(() => w.commit('src/one.js', 'feat: one', { name: `here-${w.n}` }), /is there already/);
      await assert.rejects(() => w.commit('src/one.js', 'feat: one', { name: `there-${w.n}` }), /already/);
      await assert.rejects(() => w.commit('src/one.js', 'feat: one', { name: '' }), /name/);
      // ("part" beside "part/of/it": git has the one or the other)
      await assert.rejects(() => w.commit('src/one.js', 'feat: one', { name: `here-${w.n}/more` }), new RegExp(`^Error: a branch here-${w.n} is there: git cannot have here-${w.n}/more beside it – give another name$`));
      await assert.rejects(() => w.commit('src/one.js', 'feat: one', { name: `there-${w.n}/more` }), new RegExp(`^Error: the server has a branch there-${w.n}: git cannot have there-${w.n}/more beside it`));
      othersCommit(`team-${w.n}/of/it`, w.home);
      await assert.rejects(() => w.commit('src/one.js', 'feat: one', { name: `team-${w.n}` }), new RegExp(`^Error: the server has a branch team-${w.n}/of/it: git cannot have team-${w.n} beside it`));
      assert.equal(tip('HEAD', w.root), was);
      assert.equal((await w.status()).flow.asks, true, 'it is asked again');
    });
  });

  describe('one flow: somebody else pushed meanwhile', () => {
    everywhere('to the work\'s branch: Kurultay\'s own tree takes it in, the person\'s folder says to pull first; nothing is overwritten', async (w) => {
      const name = branch(w, `both-${w.n}`);
      await w.commit('src/one.js', 'feat: one', { name });
      assert.equal((await w.call('git.push')).ok, true);
      othersCommit(name);
      const theirs = tip(name);
      await w.commit('two.js', 'feat: two');
      const p = await w.call('git.push');
      if (!w.own) {
        assert.deepEqual([p.ok, p.auth], [false, undefined]);
        assert.match(p.error ?? '', /the server has commits your branch does not have – pull first/);
        assert.equal(tip(name), theirs);
        // (their folder: two lines of work are put together by the person or the agent, never by a button)
        const pulled = await w.call('git.pull');
        assert.match(pulled.error ?? '', /have diverged .* merge or rebase them yourself/);
        git(w.root, 'merge', '-q', '--no-edit', `origin/${name}`);
        assert.equal((await w.call('git.push')).ok, true);
      } else assert.equal(p.ok, true, p.error);
      assert.doesNotThrow(() => git(bare, 'merge-base', '--is-ancestor', theirs, name), 'their commit is still there');
      assert.ok(subjects(`${w.home}..${name}`).includes('feat: two'));
    });

    everywhere('the same line changed: nothing is sent, nothing is lost, and it says what to do', async (w) => {
      const name = branch(w, `clash-${w.n}`);
      await w.commit('src/one.js', 'feat: one', { name });
      assert.equal((await w.call('git.push')).ok, true);
      othersCommit(name, name, 'src/one.js', 'export const ONE = 100;\n');
      const theirs = tip(name);
      writeFileSync(join(w.root, 'src/one.js'), 'export const ONE = 11;\n');
      await w.commit('src/one.js', 'fix: one');
      const mine = tip('HEAD', w.root);
      const p = await w.call('git.push');
      assert.equal(p.ok, false);
      assert.match(p.error ?? '', w.own ? /do not go together with yours.*Nothing was sent – ask the agent to merge/s : /pull first/);
      assert.deepEqual([tip(name), tip('HEAD', w.root), git(w.root, 'status', '--porcelain', '--untracked-files=no')], [theirs, mine, '']);
      // merged by hand, and pressed before that is committed: what was resolved stays
      git(w.root, 'fetch', '-q');
      assert.throws(() => git(w.root, 'merge', '-q', `origin/${name}`));
      writeFileSync(join(w.root, 'src/one.js'), 'export const ONE = 111;\n');
      git(w.root, 'add', 'src/one.js');
      const early = await w.call(w.own ? 'git.push' : 'git.pull').then((r) => r.error, (e: Error) => e.message);
      assert.match(early ?? '', /^a merge is not finished in .* – commit it or take it back \(git merge --abort\) there first$/);
      assert.equal(git(w.root, 'show', ':src/one.js'), 'export const ONE = 111;');
      git(w.root, 'commit', '-qm', 'merge: by hand');
      assert.equal((await w.call('git.push')).ok, true);
    });

    everywhere('to the branch the commits stay on: the same', async (w) => {
      await w.commit('src/one.js', 'feat: one', { stay: true });
      othersCommit(w.home);
      const theirs = tip(w.home);
      const p = await w.call('git.push');
      if (!w.own) {
        assert.deepEqual([p.ok, tip(w.home)], [false, theirs], 'not over their commit');
        assert.match(p.error ?? '', /pull first/);
        return;
      }
      assert.equal(p.ok, true, p.error);
      assert.doesNotThrow(() => git(bare, 'merge-base', '--is-ancestor', theirs, w.home), 'their commit is still there');
      assert.deepEqual(subjects(`${theirs}..${w.home}`).sort(), [`Merge branch '${w.home}' of origin`, 'feat: one']);
      await assert.rejects(() => w.call('git.push', { force: true }), new RegExp(`${w.home} is a branch others work on too – it is not replaced from a work tree`));
    });
  });
}
