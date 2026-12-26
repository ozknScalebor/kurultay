import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe } from 'node:test';
import type { IssueChoice } from '../../src/integrations/jira-worker.js';
import { ctl, fake, git, home, restartApp, session, svc, until, useJiraKit, type PanelAnswer } from '../jira-modes-kit.js';
import { allowWhenAsked, runCmd, say, turnsDone, write } from '../jira/jira-scenario-kit.js';
import { begin, buttons, iidOf, log, mrOf, onServer, othersCommit, PLACES, runAgain, sourceOf, spread, state, stop, stopAndRun, subjects, tip, toAuto, type Place, type Work } from './flow-kit.js';

/**
 * A Jira work whose branch is there already: an earlier run of the issue left it, an older version of Kurultay made it
 * at the start, or it was made since – by the agent, in a terminal, in the branch menu, by Auto. The first Commit (or
 * Push, or Create merge request) asks as on any other branch: the commits stay on that one – chosen already – or go on a
 * new one made from it, and it stays as it was. Only what the person answered is kept, until the work is over.
 */

const JIRA = PLACES.slice(1);
const LOCAL: Place[] = ['In project', 'work tree'];
const named = (w: Work) => `kurultay/${w.key}`;
const clean = (w: Work) => svc.call('jira.clean', { key: w.key });
/** what is asked: for what, the branch to stay on, whether that is chosen already, where its merge request goes, why staying is off, the name in the box */
const asked = (r: PanelAnswer) => (r.ask ? [r.ask.for, r.ask.on, !!r.ask.stays, r.ask.onInto, r.ask.onlyNew, r.ask.name] : `not asked: ${r.error ?? r.text}`);
/** … on a branch that is there: staying is chosen already, and its merge request goes into the branch the work started from */
const onIts = (w: Work, its: string, for_ = 'commit', name = `${named(w)}-2`) => [for_, its, true, w.home, undefined, name];
const flow = async (w: Work) => {
  const { flow: f } = await w.status();
  return [f.asks, f.branch, f.stay];
};
const file = join(home, 'jira-state.json');
/** what Kurultay keeps of an issue, edited as another version left it */
function edit(key: string, fn: (choice: IssueChoice) => void): void {
  const all = JSON.parse(readFileSync(file, 'utf8')) as { choices: Record<string, IssueChoice> };
  fn(all.choices[key]!);
  writeFileSync(file, JSON.stringify(all));
}

/** an earlier work on the issue, on its branch with one commit (`sent`: pushed), then cleaned – and Run pressed again */
async function earlier(place: Place, sent: boolean): Promise<Work> {
  // (a clone goes with the last issue worked on in it: another one keeps it, with the commit nobody sent)
  if (place === 'git clone' && !sent) await begin(place);
  const w = await begin(place);
  const c = await w.commit('early.js', 'feat: early', { name: named(w) });
  assert.equal(c.ok, true, c.error);
  if (sent) assert.equal((await w.call('git.push')).ok, true);
  await clean(w);
  return runAgain(w);
}

/** a finished work's merge request merged on the server, with a commit of its own */
async function merged(w: Work, name: string): Promise<void> {
  othersCommit(w.home, name, 'MERGED.md');
  fake.review.shas.set(iidOf(name), tip(name));
  fake.review.merged.add(iidOf(name));
  await svc.call('jira.list', { refresh: true });
  await until(async () => ((await state(w.key!)) === 'merged' ? true : undefined), 30_000, 'merged');
}

/** the agent runs a command in the work's conversation; the person allows it */
async function agentRuns(w: Work, command: string, turn: number): Promise<void> {
  const text = `Do ${command}`;
  const had = ctl.script;
  ctl.script = (user, step, last, model) => (user.includes(text) ? (step === 0 ? runCmd(command) : say('Done.')) : had(user, step, last, model));
  await svc.call('sessions.send', { id: w.session, text });
  await allowWhenAsked(w.session, new RegExp(command.split(' ').slice(0, 2).join(' ')));
  await turnsDone(w.session, turn);
}

/** `part`: 0 to 5 – the scenarios are spread over 6 files */
export function flowFoundSuite(part: number): void {
  const { it } = spread(part, 6);
  useJiraKit();

  describe('one flow: the issue\'s branch is there from earlier work, cleaned since', () => {
    for (const place of JIRA) for (const sent of [true, false]) {
      const what = `${place}${sent ? '' : ', its commit never sent'}`;

      it(`${what}: the first Commit asks before it commits; staying there, the work goes on on it and is not asked again`, async () => {
        const w = await earlier(place, sent);
        const name = named(w);
        assert.deepEqual(await flow(w), [true, undefined, undefined], 'nobody chose it for this work');
        const was = tip('HEAD', w.root);
        const r = await w.commit('two.js', 'feat: two');
        assert.deepEqual(asked(r), onIts(w, name));
        assert.equal(r.ask!.about, `A new branch starts from ${name}, with its 1 commit.`);
        assert.equal(tip('HEAD', w.root), was, 'nothing is committed before the answer');
        // (the earlier commit is not this work's: nothing to push or to open a merge request of yet)
        assert.deepEqual(buttons(r.status.flow), { push: [false, 'Push'], create: [false, 'Create merge request'], note: 'Commit first, then Push or Create merge request.' });
        const c = await w.commit('two.js', 'feat: two', { stay: true, on: name });
        assert.deepEqual([c.ok, c.status.flow.branch, c.status.flow.asks, c.status.flow.into], [true, name, false, w.home], c.error);
        assert.deepEqual([(await w.commit('three.js', 'feat: three')).ask, (await w.call('git.push')).ask], [undefined, undefined], 'asked once');
        assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: three', 'feat: two', 'feat: early'], 'on the server, with the earlier commit');
        await stopAndRun(w);
        assert.deepEqual(await flow(w), [false, name, undefined], 'nor after Stop and Run');
        await restartApp();
        assert.equal((await w.status()).flow.asks, false, 'nor when the app was closed');
      });

      it(`${what}: a new branch: made from it, with its commit and a merge request of its own – the one that was there stays as it was`, async () => {
        const w = await earlier(place, sent);
        const [old, name] = [named(w), `feature/anew-${w.n}`];
        const [here, from] = [tip(old, w.root), tip(w.home)];
        const c = await w.commit('two.js', 'feat: two', { name, on: old });
        assert.deepEqual([c.ok, c.status.branch, c.status.flow.branch, c.status.flow.into, c.status.flow.asks], [true, name, name, w.home, false], c.error);
        const m = await w.call('git.request');
        assert.equal(m.ok, true, m.error);
        assert.deepEqual([subjects(`${w.home}..${name}`), mrOf(name)?.target_branch, mrOf(old), tip(w.home)], [['feat: two', 'feat: early'], w.home, undefined, from]);
        assert.deepEqual([tip(old, w.root), sent ? tip(old) : onServer(old)], [here, sent ? here : false], 'here and on the server');
        await stopAndRun(w);
        assert.deepEqual([(await w.status()).branch, ...(await flow(w))], [name, false, name, undefined], 'Stop and Run: on the new one, not asked');
        await w.commit('three.js', 'feat: three');
        assert.equal((await w.call('git.push')).ok, true);
        assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: three', 'feat: two', 'feat: early']);
      });
    }

    for (const place of JIRA) {
      it(`${place}: gone back to the branch the work started from, in the branch menu or a terminal: asked there, and staying there Stop and Run go on there – not on the earlier one`, async () => {
        const w = await earlier(place, true);
        const old = tip(named(w));
        // (a branch checked out in the person's folder is not free for a work tree)
        if (place === 'work tree') git(String((await sourceOf(w)).dir), 'switch', '-q', '--detach');
        if (w.own) git(w.root, 'switch', '-q', w.home);
        else assert.equal((await w.call('git.checkout', { branch: w.home })).ok, true);
        assert.deepEqual(asked(await w.commit('two.js', 'feat: two')), ['commit', w.home, false, undefined, undefined, `${named(w)}-2`]);
        assert.equal((await w.commit('two.js', 'feat: two', { stay: true, on: w.home })).status.flow.stay, w.home);
        if (place === 'work tree') git(String((await sourceOf(w)).dir), 'switch', '-q', '-c', `mine/free-${w.n}`);
        await stopAndRun(w);
        assert.deepEqual([(await w.status()).branch, ...(await flow(w))], [w.home, false, undefined, w.home]);
        assert.equal((await w.call('git.push')).ok, true);
        assert.deepEqual([subjects(`${w.home}~1..${w.home}`), tip(named(w))], [['feat: two'], old]);
      });
    }

    for (const place of JIRA.slice(1)) {
      it(`${place}: the commits stay on the branch the work started from, and somebody makes one of the issue's ready name: it is not the work's`, async () => {
        const w = await begin(place);
        assert.equal((await w.commit('src/one.js', 'feat: one', { stay: true, on: w.home })).ok, true);
        git(w.root, 'branch', named(w), 'HEAD~1');
        assert.deepEqual(await flow(w), [false, undefined, w.home]);
        await stopAndRun(w);
        assert.deepEqual([(await w.status()).branch, ...(await flow(w))], [undefined, false, undefined, w.home]);
        assert.deepEqual([(await w.commit('two.js', 'feat: two')).ask, (await w.call('git.push')).ok], [undefined, true]);
        assert.deepEqual(subjects(`${w.home}~2..${w.home}`), ['feat: two', 'feat: one']);
      });
    }

    it('In project, the folder on that branch still: its merge request goes where the earlier work went, not into the server\'s default branch', async () => {
      const w = await begin('In project');
      await w.commit('early.js', 'feat: early', { name: named(w) });
      await clean(w);
      git(w.root, 'remote', 'set-head', 'origin', 'main');
      const again = await runAgain(w);
      assert.deepEqual(asked(await again.commit('two.js', 'feat: two')), onIts(w, named(w)));
      assert.equal((await again.commit('two.js', 'feat: two', { stay: true })).status.flow.into, w.home);
    });
  });

  describe('one flow: Run again after the work was closed', () => {
    for (const place of JIRA) {
      it(`${place}: finished on the person's branch: asked again, and staying there is chosen already`, async () => {
        const first = await begin(place);
        const name = `feature/first-${first.n}`;
        await first.commit('src/one.js', 'feat: one', { name });
        assert.equal((await first.call('git.push')).ok, true);
        await svc.call('jira.finish', { key: first.key });
        // (beside the closed work nothing is asked: it is the branch they gave it)
        assert.equal((await first.status()).flow.asks, false);
        const w = await runAgain(first);
        assert.deepEqual(asked(await w.commit('two.js', 'feat: two')), onIts(w, name, 'commit', `${name}-2`));
        const c = await w.commit('two.js', 'feat: two', { stay: true, on: name });
        assert.deepEqual([c.ok, c.status.branch], [true, name], c.error);
        assert.equal((await w.call('git.push')).ok, true);
        assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: two', 'feat: one']);
      });

      it(`${place}: finished on the branch it started from, or with nothing committed: asked again, a new name is chosen already`, async () => {
        for (const stayed of [true, false]) {
          const first = await begin(place);
          if (stayed) {
            await first.commit('src/one.js', 'feat: one', { stay: true });
            assert.equal((await first.call('git.push')).ok, true);
          }
          await svc.call('jira.finish', { key: first.key });
          const w = await runAgain(first);
          assert.deepEqual(asked(await w.commit('two.js', 'feat: two')), ['commit', w.home, false, undefined, undefined, named(w)], `stayed: ${stayed}`);
          const c = await w.commit('two.js', 'feat: two', { stay: true, on: w.home });
          assert.deepEqual([c.ok, c.status.flow.stay], [true, w.home], c.error);
        }
      });

      it(`${place}: its merge request is open: the work goes on, Run again asks nothing and Push updates it; closed since: it asks`, async () => {
        const first = await begin(place);
        const name = named(first);
        await first.commit('src/one.js', 'feat: one', { name });
        assert.equal((await first.call('git.request')).ok, true);
        const w = await runAgain(first);
        const c = await w.commit('two.js', 'feat: two');
        assert.deepEqual([c.ok, c.ask, c.status.flow.branch, c.status.flow.note], [true, undefined, name, 'Already has a merge request: Push updates it.'], c.error);
        assert.equal((await w.call('git.push')).ok, true);
        assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: two', 'feat: one']);
        await svc.call('jira.finish', { key: w.key });
        fake.review.closed.add(iidOf(name));
        await svc.call('jira.list', { refresh: true });
        await until(async () => ((await w.status()).flow.mr ? undefined : true), 20_000, 'the merge request gone from the panel');
        const again = await runAgain(w);
        const r = await again.commit('three.js', 'feat: three');
        assert.deepEqual([asked(r), r.ask?.onMr, r.ask?.about], [onIts(w, name), undefined, `A new branch starts from ${name}, with its 2 commits.`]);
        const other = `feature/after-${w.n}`;
        const m = await again.commit('three.js', 'feat: three', { name: other, on: name });
        assert.deepEqual([m.ok, m.status.branch, m.status.flow.create?.on], [true, other, true], m.error);
        assert.equal((await again.call('git.request')).ok, true);
        assert.deepEqual([mrOf(other)?.target_branch, subjects(`${w.home}..${other}`).length, tip(name)], [w.home, 3, tip(`${other}~1`)]);
      });

      it(`${place}: its merge request is merged: Run again asks – on the branch it finds the work on`, async () => {
        const first = await begin(place);
        const name = named(first);
        await first.commit('src/one.js', 'feat: one', { name });
        assert.equal((await first.call('git.request')).ok, true);
        await svc.call('jira.finish', { key: first.key });
        await merged(first, name);
        // (the person took it into their folder)
        const { dir } = await sourceOf(first);
        if (dir) git(String(dir), 'fetch', '-q', 'origin', ...(place === 'In project' ? [`${first.home}:${first.home}`] : []));
        if (dir && place !== 'In project') git(String(dir), 'merge', '-q', '--ff-only', `origin/${first.home}`);
        const w = await runAgain(first);
        const r = await w.commit('two.js', 'feat: two');
        // (a work tree and its branch went with the merge, and the server's is not gone on from; In project the folder is on it still)
        const gone = place !== 'In project';
        assert.deepEqual(asked(r), gone ? ['commit', w.home, false, undefined, undefined, `${name}-2`] : onIts(w, name));
        assert.equal(r.ask?.about, undefined, 'the earlier commits are on the branch it goes into: nothing goes along');
        const next = `feature/next-${w.n}`;
        const c = await w.commit('two.js', 'feat: two', { name: next, on: gone ? w.home : name });
        assert.deepEqual([c.ok, c.status.flow.branch, c.status.flow.into], [true, next, w.home], c.error);
        assert.equal((await w.call('git.request')).ok, true);
        assert.deepEqual([mrOf(next)?.target_branch, subjects(`${w.home}..${next}`)], [w.home, ['feat: two']]);
      });
    }

    it('In project, merged: going on in its conversation, with no Run, asks as well', async () => {
      const w = await begin('In project');
      const name = named(w);
      await w.commit('src/one.js', 'feat: one', { name });
      assert.equal((await w.call('git.request')).ok, true);
      await svc.call('jira.finish', { key: w.key });
      await merged(w, name);
      await svc.call('sessions.send', { id: w.session, text: 'One more thing.' });
      await turnsDone(w.session, 2);
      assert.deepEqual(asked(await w.commit('two.js', 'feat: two')), onIts(w, name));
    });

    it('In project, merged and its branch taken away in the folder: Run again asks on the folder\'s branch, and that is the one the work is on when the folder goes to other work', async () => {
      const first = await begin('In project');
      const name = named(first);
      await first.commit('src/one.js', 'feat: one', { name });
      assert.equal((await first.call('git.request')).ok, true);
      await svc.call('jira.finish', { key: first.key });
      await merged(first, name);
      git(first.root, 'switch', '-q', first.home);
      git(first.root, 'pull', '-q', '--ff-only', 'origin', first.home);
      git(first.root, 'branch', '-q', '-D', name);
      const w = await runAgain(first);
      assert.deepEqual(asked(await w.commit('two.js', 'feat: two')), ['commit', w.home, false, undefined, undefined, `${name}-2`]);
      const other = `mine/other-${w.n}`;
      git(w.root, 'switch', '-q', '-c', other);
      const st = await w.status();
      assert.deepEqual([st.branch, st.away], [w.home, { on: other }]);
      git(w.root, 'switch', '-q', w.home);
      assert.equal((await w.commit('two.js', 'feat: two', { stay: true, on: w.home })).status.flow.stay, w.home);
    });
  });

  describe('one flow: a work of an older version', () => {
    for (const place of LOCAL) {
      it(`${place}: v0.5.36 made the branch at the start: the first Commit asks – also without Run again`, async () => {
        for (const run of [false, true]) {
          const w = await begin(place);
          await stop(w);
          git(w.root, 'checkout', '-q', '-b', named(w));
          edit(w.key!, (c) => void (place === 'In project' ? (c.on = named(w)) : delete c.on));
          if (run) {
            await svc.call('jira.run', { key: w.key, source: await sourceOf(w), mode: 'manual' });
            await until(async () => ((await state(w.key!)) === 'yours' && !(await session(w.session)).running ? true : undefined), 60_000, 'taken up again');
          }
          const r = await w.commit('src/one.js', 'feat: one');
          assert.deepEqual([asked(r), r.ask?.about], [onIts(w, named(w)), undefined], `run: ${run}`);
          const c = await w.commit('src/one.js', 'feat: one', { stay: true, on: named(w) });
          assert.deepEqual([c.ok, c.status.branch, c.status.flow.asks], [true, named(w), false], c.error);
        }
      });

      // (In project v0.5.38 kept the folder's branch the same way, whoever made it: asked once more there)
      it(`${place}: the branch the person gave in v0.5.38 is ${place === 'work tree' ? 'not asked about again' : 'asked about once more'}`, async () => {
        const w = await begin(place);
        await w.commit('src/one.js', 'feat: one', { name: named(w) });
        await stop(w);
        edit(w.key!, (c) => {
          assert.equal(c.named, named(w));
          delete c.named;
          delete c.from;
          c.on = named(w);
        });
        await svc.call('jira.run', { key: w.key, source: await sourceOf(w), mode: 'manual' });
        await until(async () => ((await state(w.key!)) === 'yours' && !(await session(w.session)).running ? true : undefined), 60_000, 'taken up again');
        let c = await w.commit('two.js', 'feat: two');
        if (!w.own) {
          assert.deepEqual(asked(c), onIts(w, named(w)));
          c = await w.commit('two.js', 'feat: two', { stay: true, on: named(w) });
        }
        assert.deepEqual([c.ok, c.ask, c.status.branch, c.status.flow.asks], [true, undefined, named(w), false], c.error);
      });
    }
  });

  describe('one flow: a branch made beside the question', () => {
    for (const place of JIRA) {
      it(`${place}: the agent made one: asked – Stop and Run in between answers nothing – and the work stays there, or goes on a new one`, async () => {
        for (const stay of [true, false]) {
          const w = await begin(place);
          const its = `agent/idea-${w.n}`;
          await agentRuns(w, `git checkout -b ${its}`, 2);
          assert.equal((await w.status()).branch, its);
          assert.deepEqual(asked(await w.commit('src/one.js', 'feat: one')), onIts(w, its, 'commit', named(w)));
          await stopAndRun(w);
          assert.deepEqual([(await w.status()).branch, ...(await flow(w))], [its, true, undefined, undefined]);
          const name = stay ? its : `feature/mine-${w.n}`;
          const c = await w.commit('src/one.js', 'feat: one', { ...(stay ? { stay } : { name }), on: its });
          assert.deepEqual([c.ok, c.status.flow.asks, c.status.flow.branch, c.status.flow.into], [true, false, name, w.home], c.error);
          assert.equal((await w.call('git.push')).ok, true);
          assert.deepEqual([subjects(`${w.home}..${name}`), onServer(its)], [['feat: one'], stay]);
        }
      });

      it(`${place}: the agent committed and pushed on its own branch: asked all the same, by the first button pressed`, async () => {
        const w = await begin(place);
        const its = `agent/work-${w.n}`;
        await agentRuns(w, `git checkout -b ${its}`, 2);
        git(w.root, 'add', 'src/one.js');
        git(w.root, 'commit', '-qm', 'feat: one');
        assert.deepEqual(asked(await w.call('git.push')), onIts(w, its, 'push', named(w)));
        await agentRuns(w, `git push -q -u origin ${its}`, 3);
        assert.deepEqual(asked(await w.call('git.request')), onIts(w, its, 'create', named(w)));
        const m = await w.call('git.request', { stay: true, on: its });
        assert.equal(m.ok, true, m.error);
        assert.deepEqual([mrOf(its)?.target_branch, subjects(`${w.home}..${its}`)], [w.home, ['feat: one']]);
        assert.equal((await w.commit('two.js', 'feat: two')).ask, undefined, 'asked once');
      });

      it(`${place}: committed and pushed on one in a terminal, and no button pressed: Finish names it on the issue, and a later work asks on it`, async () => {
        const w = await begin(place);
        const its = `mine/done-${w.n}`;
        assert.equal((await w.call('git.branch', { name: its })).ok, true);
        git(w.root, 'add', 'src/one.js');
        git(w.root, 'commit', '-qm', 'feat: one');
        git(w.root, 'push', '-q', '-u', 'origin', its);
        await svc.call('jira.finish', { key: w.key });
        assert.deepEqual(fake.comments.filter((c) => c.key === w.key).map((c) => c.body), [`Kurultay pushed the work on the branch {{${its}}} (from {{${w.home}}}); it has no merge request yet.\nChanged files: {{src/one.js}}`]);
        const again = await runAgain(w);
        assert.deepEqual(asked(await again.commit('two.js', 'feat: two')), onIts(w, its, 'commit', `${its}-2`));
      });

      it(`${place}: made in a terminal or in the branch menu: asked on each, once – also after Stop and Run`, async () => {
        const w = await begin(place);
        const [mine, menu] = [`mine/a-${w.n}`, `mine/b-${w.n}`];
        // (their own folder, on another branch now: that is their other work)
        if (w.own) git(w.root, 'checkout', '-q', '-b', mine);
        else assert.equal((await w.call('git.branch', { name: mine })).ok, true);
        assert.deepEqual(asked(await w.commit('src/one.js', 'feat: one')), onIts(w, mine, 'commit', named(w)));
        assert.equal((await w.commit('src/one.js', 'feat: one', { stay: true, on: mine })).ok, true);
        await stopAndRun(w);
        assert.deepEqual(await flow(w), [false, mine, undefined], 'answered');
        assert.equal((await w.call('git.branch', { name: menu })).ok, true);
        assert.deepEqual(await flow(w), [true, undefined, undefined], 'another branch: asked there');
        assert.equal((await w.commit('two.js', 'feat: two', { stay: true, on: menu })).ok, true);
        await stopAndRun(w);
        assert.deepEqual([(await w.status()).branch, ...(await flow(w))], [menu, false, menu, undefined], 'on the later one');
        assert.equal((await w.call('git.push')).ok, true);
        assert.deepEqual([subjects(`${w.home}..${menu}`), onServer(mine)], [['feat: two', 'feat: one'], false]);
      });

      it(`${place}: left while other work went on: Run goes on on the last branch of the work`, async () => {
        const w = await begin(place);
        const [first, last] = [`mine/first-${w.n}`, `mine/last-${w.n}`];
        assert.equal((await w.commit('src/one.js', 'feat: one', { name: first })).ok, true);
        if (w.own) {
          // (its folder deleted by hand – with the app closed: on Windows its agent keeps it until then –: made again, on the
          // branch they gave it; the ready name was never used)
          await stopAndRun(w, async () => {
            await restartApp();
            await rm(w.root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
          });
          assert.deepEqual([(await w.status()).branch, ...(await flow(w))], [first, false, first, undefined]);
        } else {
          // (the folder on the branch it began on: theirs, for other work)
          assert.equal((await w.call('git.branch', { name: last })).ok, true);
          await stopAndRun(w, () => void git(w.root, 'switch', '-q', w.home));
          assert.deepEqual([(await w.status()).branch, ...(await flow(w))], [last, true, undefined, undefined]);
          assert.deepEqual(asked(await w.commit('two.js', 'feat: two')), onIts(w, last, 'commit', `${last}-2`));
        }
        const name = w.own ? first : last;
        assert.equal((await w.commit('two.js', 'feat: two', w.own ? {} : { stay: true, on: last })).ok, true);
        assert.equal((await w.call('git.push')).ok, true);
        assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: two', 'feat: one']);
      });

      it(`${place}: Auto stopped and taken over by the person: asked, on Auto's branch`, async () => {
        const w = await begin(place);
        const source = await sourceOf(w);
        await stop(w);
        // (Auto makes the branch, and is stopped at its first step)
        let held = () => {};
        const wait = new Promise<void>((r) => (held = r));
        ctl.script = (user, step) => (user.includes(w.key!) ? [{ ...write('src/auto.js', 'export const AUTO = 1;\n'), after: wait }][step] ?? say('Written.') : undefined);
        await svc.call('jira.run', { key: w.key, source, mode: 'auto' });
        await until(async () => ((await state(w.key!)) === 'running' && git(w.root, 'branch', '--show-current') === named(w) ? true : undefined), 60_000, 'Auto on its branch');
        assert.equal((await w.status()).flow.asks, false, 'Auto is not asked');
        await svc.call('jira.stop', { key: w.key });
        held();
        await until(async () => ((await state(w.key!)) !== 'running' ? true : undefined), 60_000, 'Auto stopped');
        ctl.script = () => say('Done.');
        const mine = await runAgain(w, source);
        assert.deepEqual(asked(await mine.commit('two.js', 'feat: two')), onIts(w, named(w)));
        const c = await mine.commit('two.js', 'feat: two', { stay: true, on: named(w) });
        assert.deepEqual([c.ok, c.status.flow.asks, buttons(c.status.flow).push], [true, false, [true, 'Push 1']], c.error);
      });

      it(`${place}: a branch nobody was asked about, handed to Auto: it goes on there, asks nothing and opens its merge request`, async () => {
        const w = await begin(place);
        const mine = `mine/auto-${w.n}`;
        assert.equal((await w.call('git.branch', { name: mine })).ok, true);
        await (await toAuto(w))();
        assert.deepEqual([mrOf(mine)?.target_branch, onServer(named(w))], [w.home, false], await log(w.key!));
      });

      it(`${place}: gone to another branch while the window was open: nothing is committed, and it is asked as it is now`, async () => {
        const w = await begin(place);
        const { ask } = await w.commit('src/one.js', 'feat: one');
        const was = tip('HEAD', w.root);
        const other = `agent/late-${w.n}`;
        await agentRuns(w, `git checkout -b ${other}`, 2);
        for (const answer of [{ stay: true }, { name: ask!.name }]) {
          await assert.rejects(() => w.commit('src/one.js', 'feat: one', { ...answer, on: ask!.on }), new RegExp(`the work is on ${other} now, not on ${w.home} any more – nothing was done: look at the answer again`));
        }
        assert.deepEqual([tip('HEAD', w.root), await flow(w), git(w.root, 'branch', '--list', named(w))], [was, [true, undefined, undefined], '']);
        assert.deepEqual(asked(await w.commit('src/one.js', 'feat: one')), onIts(w, other, 'commit', named(w)));
      });
    }
  });
}
