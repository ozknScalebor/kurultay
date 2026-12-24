import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'node:test';
import { fake, git, useJiraKit } from '../jira-modes-kit.js';
import { branch, buttons, mrOf, onServer, spread, subjects, tip } from './flow-kit.js';

/** The one flow in all four places (flow-kit.ts): a branch of its own, and commits that stay on the branch. */

/** `part`: 0 to 2 – the scenarios are spread over 3 files */
export function flowBranchSuite(part: number): void {
  const { everywhere } = spread(part, 3);
  useJiraKit();

  describe('one flow: a branch of its own', () => {
    everywhere('nothing committed: both off, with the reason; the first Commit asks the branch and commits nothing before the answer', async (w) => {
      const st = await w.status();
      assert.deepEqual(buttons(st.flow), { push: [false, 'Push'], create: [false, 'Create merge request'], note: 'Commit first, then Push or Create merge request.' });
      assert.deepEqual([st.flow.asks, st.flow.branch, st.flow.into], [true, undefined, w.home]);
      assert.equal(!!st.flow.finish?.on, w.jira, 'Finish is there for a Jira issue only');
      for (const [method, why] of [['git.push', /nothing is committed yet/], ['git.request', /nothing is committed yet/]] as const) await assert.rejects(() => w.call(method), why);
      await assert.rejects(() => w.commit('src/one.js', '  '), /write the commit message/);
      const was = tip('HEAD', w.root);
      const r = await w.commit('src/one.js', 'feat: add one');
      assert.deepEqual([r.ok, r.ask?.for, r.ask?.title, r.ask?.on, r.ask?.onlyNew, r.ask?.name], [false, 'commit', 'Commit 1 file: on which branch?', w.home, undefined, w.jira ? `kurultay/${w.key}` : 'feat/add-one']);
      assert.equal(tip('HEAD', w.root), was, 'nothing is committed before the answer');
    });

    everywhere('commit, push, commit, Create merge request, commit, push: asked once, one merge request, and what is not committed stays', async (w) => {
      const from = tip(w.home);
      const mine = w.own ? undefined : tip(w.home, w.root);
      writeFileSync(join(w.root, 'notes.txt'), 'mine\n');
      const name = branch(w, `own-${w.n}`);
      const c = await w.commit('src/one.js', 'feat: one', { name });
      assert.equal(c.ok, true, c.error);
      assert.deepEqual([c.status.branch, c.status.flow.branch, c.status.flow.into], [name, name, w.home]);
      assert.deepEqual(buttons(c.status.flow), { push: [true, 'Push 1'], create: [true, 'Create merge request'], note: '' });
      assert.ok(!onServer(name), 'a commit sends nothing');
      assert.equal(git(w.root, 'log', '-1', '--format=%B'), w.jira ? `feat: one\n\nRefs: ${w.key}` : 'feat: one', 'the message, with the issue it is for');
      const p = await w.call('git.push');
      assert.equal(p.ok, true, p.error);
      assert.deepEqual([subjects(`${w.home}..${name}`), tip(w.home), mrOf(name)], [['feat: one'], from, undefined], 'its own branch only, no merge request');
      assert.deepEqual(buttons(p.status.flow), { push: [false, 'Push'], create: [true, 'Create merge request'], note: '' });
      // not asked again
      const two = await w.commit('two.js', 'feat: two');
      assert.deepEqual([two.ok, two.ask], [true, undefined], two.error);
      const m = await w.call('git.request');
      assert.equal(m.ok, true, m.error);
      assert.match(m.mr!.label, /^!\d+$/);
      assert.deepEqual([mrOf(name)?.target_branch, subjects(`${w.home}..${name}`)], [w.home, ['feat: two', 'feat: one']], 'what was not pushed went with it');
      assert.deepEqual(buttons(m.status.flow), { push: [false, 'Push'], create: [false, 'Create merge request'], note: 'Already has a merge request: Push updates it.' });
      assert.equal(m.status.flow.mr?.label, m.mr!.label);
      await assert.rejects(() => w.call('git.request'), /there is a merge request already/);
      // the work goes on beside the open merge request: no Run in between, nothing asked
      const three = await w.commit('three.js', 'feat: three');
      assert.deepEqual([three.ok, three.ask], [true, undefined], three.error);
      assert.deepEqual(three.status.flow.push.text, 'Push 1');
      assert.deepEqual([three.status.branch, git(w.root, 'log', '-1', '--format=%s', name)], [name, 'feat: three'], 'on the work\'s branch, also in a work tree that let go of it');
      const again = await w.call('git.push');
      assert.equal(again.ok, true, again.error);
      assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: three', 'feat: two', 'feat: one']);
      assert.equal(fake.posts.filter((x) => x.source_branch === name).length, 1, 'one merge request, asked for once');
      assert.ok(existsSync(join(w.root, 'notes.txt')), 'what is not committed stays');
      assert.ok(again.status.files.some((f) => f.path === 'notes.txt'));
      assert.equal(tip(w.home), from, 'the branch it started from is not touched on the server');
      if (mine) assert.equal(tip(w.home, w.root), mine, 'nor in the folder');
      if (w.jira) assert.equal(fake.comments.filter((x) => x.key === w.key).length, 1, 'one comment on the issue: the link');
    });

    everywhere('commits made by the agent or in a terminal: Push and Create merge request ask first, and nothing goes to the branch it started from', async (w) => {
      const from = tip(w.home);
      git(w.root, 'add', 'src/one.js');
      git(w.root, 'commit', '-qm', 'feat: by hand');
      const st = await w.status();
      assert.deepEqual([buttons(st.flow), st.flow.asks], [{ push: [true, 'Push 1'], create: [true, 'Create merge request'], note: '' }, true]);
      const p = await w.call('git.push');
      assert.deepEqual([p.ok, p.ask?.for, p.ask?.title, p.ask?.on, p.ask?.onlyNew], [false, 'push', 'Push 1 commit: on which branch?', w.home, undefined]);
      const m = await w.call('git.request');
      assert.deepEqual([m.ok, m.ask?.for, m.ask?.onlyNew], [false, 'create', 'a merge request needs a branch of its own']);
      assert.equal(tip(w.home), from, 'nothing was sent before the answer');
      await assert.rejects(() => w.call('git.request', { stay: true }), /needs a branch of its own/);
      // (a work tree is on no branch yet: gone to another one, the commit would be left behind)
      if (w.own) {
        git(w.root, 'branch', `aside-${w.n}`, 'HEAD~1');
        await assert.rejects(() => w.call('git.checkout', { branch: `aside-${w.n}` }), /^Error: 1 commit here is on no branch and would be lost – make a branch for it \(New branch\) or push it first$/);
      }
      const name = branch(w, `hand-${w.n}`);
      const done = await w.call('git.request', { name });
      assert.equal(done.ok, true, done.error);
      assert.deepEqual([mrOf(name)?.target_branch, subjects(`${w.home}..${name}`), tip(w.home)], [w.home, ['feat: by hand'], from]);
    });
  });

  describe('one flow: the commits stay on the branch', () => {
    everywhere('Stay: Push sends it straight there, Create merge request is off and says why; asked once', async (w) => {
      const from = tip(w.home);
      const mrs = fake.mrs.length;
      const c = await w.commit('src/one.js', 'feat: one', { stay: true });
      assert.equal(c.ok, true, c.error);
      assert.deepEqual([c.status.flow.stay, c.status.flow.branch, buttons(c.status.flow)], [w.home, undefined, { push: [true, 'Push 1'], create: [false, 'Create merge request'], note: `Commits go straight to ${w.home}: no merge request.` }]);
      assert.equal(tip(w.home), from);
      const p = await w.call('git.push');
      assert.deepEqual([p.ok, p.ask], [true, undefined], p.error);
      assert.deepEqual(subjects(`${from}..${w.home}`), ['feat: one']);
      assert.deepEqual(buttons(p.status.flow).push, [false, 'Push']);
      const two = await w.commit('two.js', 'feat: two');
      assert.deepEqual([two.ok, two.ask, two.status.flow.push.text], [true, undefined, 'Push 1'], two.error);
      assert.equal((await w.call('git.push')).ok, true);
      assert.deepEqual(subjects(`${from}..${w.home}`), ['feat: two', 'feat: one']);
      await assert.rejects(() => w.call('git.request'), new RegExp(`straight to ${w.home}`));
      assert.equal(fake.mrs.length, mrs, 'no merge request');
    });

    everywhere('Change, before the push: a branch of its own after all, and back', async (w) => {
      const from = tip(w.home);
      await w.commit('src/one.js', 'feat: one', { stay: true });
      const q = await w.call('git.where');
      assert.deepEqual([q.ask?.for, q.ask?.on, q.ask?.has, q.ask?.fixed], ['change', w.home, undefined, undefined]);
      const name = branch(w, `after-${w.n}`);
      const own = await w.call('git.where', { name });
      assert.deepEqual([own.ok, own.status.flow.branch, own.status.flow.stay, own.status.flow.create?.on], [true, name, undefined, true], own.error);
      // renamed while it is on no server
      const again = await w.call('git.where', { name: `${name}-b` });
      assert.deepEqual([again.ok, again.status.flow.branch], [true, `${name}-b`]);
      assert.equal(git(w.root, 'branch', '--list', name), '', 'renamed, not made beside it');
      const back = await w.call('git.where', { stay: true });
      assert.deepEqual([back.ok, back.status.flow.stay, back.status.flow.branch], [true, w.home, undefined], back.error);
      assert.equal((await w.call('git.push')).ok, true);
      assert.deepEqual(subjects(`${from}..${w.home}`), ['feat: one']);
      assert.ok(!onServer(name) && !onServer(`${name}-b`));
    });
  });
}
