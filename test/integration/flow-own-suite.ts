import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'node:test';
import { pathToFileURL } from 'node:url';
import { tmpProject } from '../helpers.js';
import { bare, fake, git, home, restartApp, session, svc, useJiraKit, view } from '../jira-modes-kit.js';
import { another, asEarlier, begin, branch, buttons, log, mrOf, onServer, spread, stop, stopAndRun, subjects, tip, toAuto, type Work } from './flow-kit.js';

/**
 * The person's folder on a branch of their own – not dev or main, which others share – beside a project session, and
 * when a Jira issue is started In project. It is asked there as anywhere, staying is chosen already: it makes the branch
 * the work's, Push sends it there, and its merge request goes where that branch does.
 */

const on = (w: Work) => `mine/${w.home}`;
/** the folder on a branch of the person's own, with a commit of theirs; `sent`: it is on the server */
const mine = (sent = false, name?: string) => (dir: string, home: string) => {
  const own = name ?? `mine/${home}`;
  git(dir, 'switch', '-q', '-c', own);
  writeFileSync(join(dir, 'early.js'), '// early\n');
  git(dir, 'add', 'early.js');
  git(dir, '-c', 'user.name=Dev', '-c', `user.email=${own.replace('/', '-')}@example.com`, 'commit', '-qm', 'feat: early');
  if (sent) git(dir, 'push', '-q', '-u', 'origin', own);
};
let made = 0;
/** a session of a project whose folder is on a branch of the person's own (`mine`) */
async function beside(sent = false): Promise<{ w: Work; name: string }> {
  const name = `mine/own-${++made}`;
  return { w: await begin('project session', mine(sent, name)), name };
}
const told = (w: Work) => fake.comments.filter((c) => c.key === w.key).map((c) => c.body);
/** what the issue's screen says of its branch */
const facts = async (w: Work) => ((await view(w.key!)) as unknown as { details: Array<{ k: string; v: string }> }).details.find((d) => d.k === 'Branch')!.v;

/** `part`: 0 to 2 – the scenarios are spread over 3 files */
export function flowOwnSuite(part: number): void {
  const { it } = spread(part, 3);
  useJiraKit();

  describe('one flow: a project session, on a branch of the person\'s own', () => {
    it('the first Commit asks; staying makes it the work\'s branch: nothing is asked again, Push and Create merge request go from it', async () => {
      const { w, name } = await beside();
      const [dev, early] = [tip('dev'), tip(name, w.root)];
      const st = await w.status();
      assert.deepEqual([st.flow.asks, st.flow.branch], [true, undefined]);
      const { ask } = await w.commit('src/one.js', 'feat: one');
      assert.deepEqual([ask?.for, ask?.on, ask?.own, ask?.stays, ask?.onInto, ask?.onlyNew, ask?.name], ['commit', name, true, true, 'dev', undefined, 'feat/one']);
      assert.equal(ask?.about, `A new branch starts from ${name}, with its 1 commit.`);
      assert.equal(tip('HEAD', w.root), early, 'nothing is committed before the answer');
      const c = await w.commit('src/one.js', 'feat: one', { stay: true, on: name });
      assert.deepEqual([c.ok, c.status.branch, c.status.flow.branch, c.status.flow.stay, c.status.flow.into, c.status.flow.asks], [true, name, name, undefined, 'dev', false], c.error);
      assert.deepEqual(buttons(c.status.flow), { push: [true, 'Push 2'], create: [true, 'Create merge request'], note: '' });
      assert.equal((await w.commit('two.js', 'feat: two')).ask, undefined, 'asked once');
      await restartApp();
      assert.equal((await w.commit('three.js', 'feat: three')).ask, undefined, 'nor when the app was closed');
      const m = await w.call('git.request');
      assert.equal(m.ok, true, m.error);
      assert.deepEqual([mrOf(name)?.target_branch, subjects(`dev..${name}`), tip('dev')], ['dev', ['feat: three', 'feat: two', 'feat: one', 'feat: early'], dev]);
    });

    it('a new branch from it: with its commits, and a merge request of its own – the person\'s stays as it was; Change takes the commits back to it', async () => {
      for (const sent of [false, true]) {
        const { w, name } = await beside(sent);
        const early = tip(name, w.root);
        const next = `feature/next-${w.n}`;
        const c = await w.commit('src/one.js', 'feat: one', { name: next, on: name });
        assert.deepEqual([c.ok, c.status.branch, c.status.flow.branch, c.status.flow.into, c.status.flow.asks], [true, next, next, 'dev', false], c.error);
        const back = await w.call('git.where', { stay: true, on: name });
        assert.deepEqual([back.ok, back.status.branch, back.status.flow.branch, back.status.flow.into, git(w.root, 'branch', '--list', next)], [true, name, name, 'dev', ''], back.error);
        assert.deepEqual(subjects(`${early}..${name}`, w.root), ['feat: one']);
        // … and once more a new one: the commit is on the person's branch now, too
        const again = await w.call('git.where', { name: next, on: name });
        assert.deepEqual([again.ok, again.status.branch, again.status.flow.branch], [true, next, next], again.error);
        const m = await w.call('git.request');
        assert.equal(m.ok, true, m.error);
        assert.deepEqual([mrOf(next)?.target_branch, subjects(`dev..${next}`), mrOf(name)], ['dev', ['feat: one', 'feat: early'], undefined]);
        assert.deepEqual([onServer(name), sent && tip(name)], [sent, sent && early], 'nothing is sent to the person\'s branch');
      }
    });

    it('its merge request is open from an earlier session: a new session asks all the same, and says that Push updates it; the earlier one is not asked again', async () => {
      const { w, name } = await beside();
      await w.commit('src/one.js', 'feat: one', { stay: true, on: name });
      const mr = (await w.call('git.request')).mr!.label;
      const next = await another(w);
      const { ask, status } = await next.commit('two.js', 'feat: two');
      assert.deepEqual([ask?.on, ask?.stays, ask?.onMr, status.flow.mr?.label], [name, true, mr, mr]);
      const c = await next.commit('two.js', 'feat: two', { stay: true, on: name });
      assert.deepEqual(buttons(c.status.flow), { push: [true, 'Push 1'], create: [false, 'Create merge request'], note: 'Already has a merge request: Push updates it.' });
      assert.equal((await w.commit('three.js', 'feat: three')).ask, undefined, 'the earlier session');
      assert.equal((await next.call('git.push')).ok, true);
      assert.deepEqual(subjects(`dev..${name}`).slice(0, 2), ['feat: three', 'feat: two']);
      // a new branch in one more session: no merge request yet – and the first two are asked there, it is another branch
      const third = await another(w);
      const aside = `feature/aside-${w.n}`;
      const n = await third.commit('four.js', 'feat: four', { name: aside, on: name });
      assert.deepEqual([n.status.flow.branch, n.status.flow.mr, n.status.flow.create?.on, n.status.flow.into], [aside, undefined, true, 'dev'], n.error);
      assert.deepEqual([(await w.status()).flow.asks, (await next.commit('five.js', 'feat: five')).ask?.on], [true, aside]);
      assert.equal((await w.call('git.checkout', { branch: name })).status.flow.asks, false, 'back on the one it was asked for');
    });

    it('committed and pushed in a terminal: Create merge request asks and opens it – of that branch, or of a new one', async () => {
      for (const stay of [true, false]) {
        const { w, name } = await beside(true);
        git(w.root, 'add', 'src/one.js');
        git(w.root, 'commit', '-qm', 'feat: one');
        git(w.root, 'push', '-q');
        const { ask } = await w.call('git.request');
        assert.deepEqual([ask?.for, ask?.on, ask?.stays, ask?.onInto, ask?.onlyNew], ['create', name, true, 'dev', undefined]);
        const next = `feature/next-${w.n}`;
        const m = await w.call('git.request', { ...(stay ? { stay } : { name: next }), on: name });
        assert.equal(m.ok, true, m.error);
        assert.deepEqual([mrOf(stay ? name : next)?.target_branch, !!mrOf(name)], ['dev', stay]);
      }
    });

    it('the folder went to another branch while the window was open: nothing is committed, and it is asked as it is now', async () => {
      const { w, name } = await beside();
      const { ask } = await w.commit('src/one.js', 'feat: one');
      git(w.root, 'switch', '-q', 'dev');
      const was = tip('HEAD', w.root);
      for (const answer of [{ stay: true }, { name: ask!.name }]) await assert.rejects(() => w.commit('src/one.js', 'feat: one', { ...answer, on: name }), new RegExp(`^Error: the work is on dev now, not on ${name} any more – nothing was done: look at the answer again$`));
      const now = (await w.commit('src/one.js', 'feat: one')).ask;
      assert.deepEqual([now?.on, now?.own, now?.stays, tip('HEAD', w.root), git(w.root, 'branch', '--list', ask!.name)], ['dev', undefined, undefined, was, '']);
    });

    it('the project is a work tree the person made of their repository: asked there as anywhere, and the folder beside it stays on its branch', async () => {
      const w = await begin('project session');
      const name = `mine/tree-${w.n}`;
      const root = tmpProject({}, { prefix: 'k-own-tree-' });
      git(w.root, 'worktree', 'add', '-q', '-b', name, root, 'dev');
      const t = await another({ ...w, root });
      const { ask } = await t.commit('src/one.js', 'feat: one');
      assert.deepEqual([ask?.on, ask?.own, ask?.stays, ask?.onInto], [name, true, true, 'dev']);
      const next = `feature/tree-${w.n}`;
      const c = await t.commit('src/one.js', 'feat: one', { name: next, on: name });
      assert.deepEqual([c.ok, c.status.branch, c.status.flow.branch, (await w.status()).branch], [true, next, next, 'dev'], c.error);
      assert.equal((await t.commit('two.js', 'feat: two')).ask, undefined, 'asked once');
      const m = await t.call('git.request');
      assert.equal(m.ok, true, m.error);
      assert.deepEqual([mrOf(next)?.target_branch, subjects(`dev..${next}`)], ['dev', ['feat: two', 'feat: one']]);
      // the session in the other folder is asked for its own
      assert.equal((await w.commit('src/one.js', 'feat: one')).ask?.on, 'dev');
    });

    it('v0.5.38 kept that the commits stay on a branch others share: not asked again there, on another one it is', async () => {
      const w = await begin('project session');
      await w.commit('src/one.js', 'feat: one', { stay: true });
      const file = join(home, 'sessions', `${w.session}.json`);
      const { branch: _b, ...old } = JSON.parse(readFileSync(file, 'utf8')) as { branch: unknown };
      writeFileSync(file, JSON.stringify({ ...old, stay: 'dev' }));
      await restartApp();
      const s = (await session(w.session)) as { branch?: unknown; stay?: string };
      assert.deepEqual([s.branch, s.stay], [undefined, 'dev']);
      assert.deepEqual([(await w.commit('two.js', 'feat: two')).ask, (await w.status()).flow.stay], [undefined, 'dev']);
      assert.equal((await w.call('git.branch', { name: `mine/later-${w.n}` })).status.flow.asks, true);
    });
  });

  describe('one flow: In project, on a branch of the person\'s own', () => {
    it('Stay makes it the work\'s branch: its merge request goes into the branch new works go into; what was on it goes along and stays as it is', async () => {
      const w = await begin('In project', mine());
      const early = tip(on(w), w.root);
      assert.deepEqual(buttons((await w.status()).flow), { push: [false, 'Push'], create: [false, 'Create merge request'], note: 'Commit first, then Push or Create merge request.' }, 'the older commit is not the work\'s');
      const { ask } = await w.commit('src/one.js', 'feat: one');
      assert.deepEqual([ask?.on, ask?.onInto, ask?.onlyNew, ask?.name, ask?.stays, ask?.about], [on(w), w.home, undefined, `kurultay/${w.key}`, true, `A new branch starts from ${on(w)}, with its 1 commit.`]);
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
      assert.match((await w.commit('src/one.js', 'feat: one')).ask?.onMr ?? '', /^!\d+$/);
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
