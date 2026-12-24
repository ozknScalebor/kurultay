import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'node:test';
import { pathToFileURL } from 'node:url';
import { bare, fake, git, svc, useJiraKit, view } from '../jira-modes-kit.js';
import { asEarlier, begin, branch, buttons, log, mrOf, onServer, spread, stop, stopAndRun, subjects, tip, toAuto, type Work } from './flow-kit.js';

/**
 * A Jira issue started In project while the person's folder is on a branch of their own – not dev or main, which others
 * share. Staying on it makes it the work's branch, as it is beside a project session: Push sends it there, and its merge
 * request goes where the folder's branch does.
 */

const on = (w: Work) => `mine/${w.home}`;
/** the folder on a branch of the person's own, with a commit of theirs; `sent`: it is on the server */
const mine = (sent = false) => (dir: string, home: string) => {
  git(dir, 'switch', '-q', '-c', `mine/${home}`);
  writeFileSync(join(dir, 'early.js'), '// early\n');
  git(dir, 'add', 'early.js');
  git(dir, '-c', 'user.name=Dev', '-c', `user.email=${home}@example.com`, 'commit', '-qm', 'feat: early');
  if (sent) git(dir, 'push', '-q', '-u', 'origin', `mine/${home}`);
};
const told = (w: Work) => fake.comments.filter((c) => c.key === w.key).map((c) => c.body);
/** what the issue's screen says of its branch */
const facts = async (w: Work) => ((await view(w.key!)) as unknown as { details: Array<{ k: string; v: string }> }).details.find((d) => d.k === 'Branch')!.v;

/** `part`: every other scenario, from this one on (0, 1) */
export function flowOwnSuite(part: number): void {
  const { it } = spread(part, 2);
  useJiraKit();

  describe('one flow: In project, on a branch of the person\'s own', () => {
    it('Stay makes it the work\'s branch: its merge request goes into the branch new works go into; what was on it goes along and stays as it is', async () => {
      const w = await begin('In project', mine());
      const early = tip(on(w), w.root);
      assert.deepEqual(buttons((await w.status()).flow), { push: [false, 'Push'], create: [false, 'Create merge request'], note: 'Commit first, then Push or Create merge request.' }, 'the older commit is not the work\'s');
      const { ask } = await w.commit('src/one.js', 'feat: one');
      assert.deepEqual([ask?.on, ask?.onInto, ask?.onlyNew, ask?.name], [on(w), w.home, undefined, `kurultay/${w.key}`]);
      const c = await w.commit('src/one.js', 'feat: one', { stay: true });
      assert.deepEqual([c.status.flow.branch, c.status.flow.stay, c.status.flow.into], [on(w), undefined, w.home]);
      assert.deepEqual(buttons(c.status.flow), { push: [true, 'Push 2'], create: [true, 'Create merge request'], note: '' });
      assert.equal(await facts(w), `${on(w)} → ${w.home}`);
      const m = await w.call('git.request');
      assert.equal(m.ok, true, m.error);
      assert.deepEqual([mrOf(on(w))?.target_branch, subjects(`${w.home}..${on(w)}`), tip(`${on(w)}~1`)], [w.home, ['feat: one', 'feat: early'], early]);
      assert.match(told(w)[0]!, new RegExp(`Branch: \\{\\{${on(w)}\\}\\} → \\{\\{${w.home}\\}\\}`));
      const two = await w.commit('two.js', 'feat: two');
      assert.deepEqual([two.ask, buttons(two.status.flow)], [undefined, { push: [true, 'Push 1'], create: [false, 'Create merge request'], note: 'Already has a merge request: Push updates it.' }]);
      assert.equal((await w.call('git.push')).ok, true);
      await svc.call('jira.finish', { key: w.key });
      assert.match(told(w).slice(1).join('\n'), /^Kurultay updated the merge request with 1 commit: \S+\nChanged files: \{\{two\.js\}\}$/);
    });

    it('a new branch from it: into the person\'s branch when that is on the server, else where that one goes; theirs stays as it was', async () => {
      for (const sent of [false, true]) {
        const w = await begin('In project', mine(sent));
        const early = tip(on(w), w.root);
        const name = branch(w, 'x');
        const c = await w.commit('src/one.js', 'feat: one', { name });
        const into = sent ? on(w) : w.home;
        assert.deepEqual([c.status.flow.branch, c.status.flow.into, c.status.flow.push.text, tip(on(w), w.root)], [name, into, sent ? 'Push 1' : 'Push 2', early]);
        const m = await w.call('git.request');
        assert.equal(m.ok, true, m.error);
        assert.equal(mrOf(name)?.target_branch, into);
        assert.equal(onServer(on(w)), sent, 'nothing is sent to the person\'s branch');
      }
    });

    it('on the server already: Stay, Change to another target, Push; then a new branch after all goes where that one went, and the person\'s keeps its name', async () => {
      const w = await begin('In project', mine(true));
      const early = tip(on(w));
      const other = `rel-${w.n}`;
      git(bare, 'branch', other, w.home);
      git(w.root, 'fetch', '-q');
      const c = await w.commit('src/one.js', 'feat: one', { stay: true });
      assert.deepEqual(buttons(c.status.flow).push, [true, 'Push 1']);
      const { ask } = await w.call('git.where');
      assert.deepEqual([ask?.on, ask?.onInto, ask?.stays, ask?.has, ask?.fixed, ask?.name, ask?.into, ask?.targets?.includes(other)], [on(w), w.home, true, undefined, undefined, `kurultay/${w.key}`, w.home, true]);
      const to = async (into: string) => (await w.call('git.where', { stay: true, into })).status.flow;
      assert.deepEqual([(await to(other)).into, (await to(on(w))).into, (await to(other)).branch], [other, w.home, on(w)], 'a branch does not go into itself');
      assert.equal((await w.call('git.push')).ok, true);
      assert.deepEqual([subjects(`${early}..${on(w)}`), mrOf(on(w))], [['feat: one'], undefined]);
      const own = await w.call('git.where', { name: branch(w, 'x') });
      assert.deepEqual([own.ok, own.status.flow.branch, own.status.flow.into, tip(on(w), w.root)], [true, branch(w, 'x'), other, tip(on(w))]);
      assert.deepEqual(buttons(own.status.flow), { push: [true, 'Push 1'], create: [true, 'Create merge request'], note: '' }, 'the new one is not there yet');
    });

    it('committed and pushed in a terminal: Create merge request asks and opens it – of that branch, or of a new one that does not go into it', async () => {
      for (const stay of [true, false]) {
        const w = await begin('In project', mine(true));
        git(w.root, 'add', 'src/one.js');
        git(w.root, 'commit', '-qm', 'feat: one');
        git(w.root, 'push', '-q');
        const st = await w.status();
        assert.deepEqual([buttons(st.flow), st.flow.asks], [{ push: [false, 'Push'], create: [true, 'Create merge request'], note: '' }, true]);
        await assert.rejects(() => w.call('git.push'), /everything is on the server already/);
        const { ask } = await w.call('git.request');
        assert.deepEqual([ask?.for, ask?.on, ask?.onInto, ask?.onlyNew], ['create', on(w), w.home, undefined]);
        const name = branch(w, 'x');
        const m = await w.call('git.request', stay ? { stay } : { name });
        assert.equal(m.ok, true, m.error);
        assert.equal(mrOf(stay ? on(w) : name)?.target_branch, w.home);
      }
    });

    it('nothing said here, all pushed in a terminal: Finish says where it is', async () => {
      const w = await begin('In project', mine(true));
      git(w.root, 'add', 'src/one.js');
      git(w.root, 'commit', '-qm', 'feat: one');
      git(w.root, 'push', '-q');
      await svc.call('jira.finish', { key: w.key });
      assert.match(told(w).join('\n'), new RegExp(`^Kurultay pushed the work straight to \\{\\{${on(w)}\\}\\} \\(no merge request\\)`));
    });

    it('nothing committed: Finish closes the work – an older commit of the person\'s that is not on the server is theirs', async () => {
      const w = await begin('In project', mine());
      await svc.call('jira.finish', { key: w.key });
      assert.deepEqual(told(w), ['The work on this issue was closed in Kurultay: nothing was committed.']);
    });

    it('it has a merge request already, opened before the issue was begun: Stay goes on with it, and Finish tells the issue its link', async () => {
      const w = await begin('In project', mine(true));
      git(w.root, 'config', `url.${pathToFileURL(bare).href}.pushInsteadOf`, `${fake.url}/team/app.git`);
      git(w.root, 'remote', 'set-url', 'origin', `${fake.url}/team/app.git`);
      fake.mrs.push({ source_branch: on(w), target_branch: w.home, title: 'Mine', description: '' });
      await svc.call('reviews.list', { refresh: true });
      const c = await w.commit('src/one.js', 'feat: one', { stay: true });
      assert.deepEqual(buttons(c.status.flow), { push: [true, 'Push 1'], create: [false, 'Create merge request'], note: 'Already has a merge request: Push updates it.' });
      assert.equal((await w.call('git.push')).ok, true);
      await svc.call('jira.finish', { key: w.key });
      assert.match(told(w).join('\n'), /^Kurultay updated the merge request with 1 commit: \[http\S+\/merge_requests\/\d+\|/);
    });

    it('begun with an earlier version, which did not keep where: the older commits are the person\'s, and a new branch goes into theirs', async () => {
      const w = await begin('In project', mine(true));
      await stop(w);
      asEarlier(w);
      assert.deepEqual(buttons((await w.status()).flow), { push: [false, 'Push'], create: [false, 'Create merge request'], note: 'Commit first, then Push or Create merge request.' });
      const name = branch(w, 'x');
      const c = await w.commit('src/one.js', 'feat: one', { name });
      assert.deepEqual([c.status.flow.into, c.status.flow.push.text], [on(w), 'Push 1']);
      // in a work tree, taken up again: the person's commit is not on the server, the branch beside the tree has it
      const t = await begin('work tree', mine());
      await stopAndRun(t, () => asEarlier(t));
      assert.equal((await t.status()).flow.note, 'Commit first, then Push or Create merge request.');
    });

    it('handed to Auto after Stay: it goes on on that branch and opens its merge request', async () => {
      const w = await begin('In project', mine());
      await w.commit('src/one.js', 'feat: one', { stay: true });
      await (await toAuto(w))();
      assert.deepEqual([mrOf(on(w))?.target_branch, git(bare, 'diff', '--name-only', `${w.home}...${on(w)}`).split('\n').sort()], [w.home, ['early.js', 'src/auto.js', 'src/one.js']]);
      assert.ok(!onServer(`kurultay/${w.key}`), 'no second branch');
    });

    it('Auto from the start: on a branch of its own, into the branch new works go into – the person\'s is not on the server', async () => {
      const w = await begin('In project', mine());
      await (await toAuto(w))();
      assert.equal(mrOf(`kurultay/${w.key}`)?.target_branch, w.home);
      assert.match(await log(w.key!), new RegExp(`${on(w)} is not on the server – the merge request goes into ${w.home}`));
      assert.ok(!onServer(on(w)));
    });

    it('a work tree of the folder on such a branch: its merge request goes where that one goes', async () => {
      const w = await begin('work tree', mine());
      const c = await w.commit('src/one.js', 'feat: one', { name: branch(w, 'x') });
      assert.equal(c.status.flow.into, w.home);
      assert.equal((await w.call('git.request')).ok, true);
      assert.equal(mrOf(branch(w, 'x'))?.target_branch, w.home);
    });
  });
}
