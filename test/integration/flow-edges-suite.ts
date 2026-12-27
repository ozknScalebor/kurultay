import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe } from 'node:test';
import { bare, fake, git, restartApp, session, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { asEarlier, begin, branch, mrOf, onServer, othersCommit, PLACES, sourceOf, spread, state, stop, stopAndRun, subjects, tip, toAuto } from './flow-kit.js';

/**
 * The one flow (flow-kit.ts) when something was done beside its buttons: a branch made in the branch menu or in a
 * terminal, commits written again, the target merged in, the folder switched, the work stopped and taken up again, the
 * app closed in between, the work handed to Auto.
 */

const JIRA = PLACES.slice(1);

/** `part`: 0 to 7 – the scenarios are spread over 8 files */
export function flowEdgesSuite(part: number): void {
  const { it, everywhere } = spread(part, 8);
  useJiraKit();

  describe('one flow: a branch made beside the buttons', () => {
    everywhere('in the branch menu: the first Commit asks there, too – staying is chosen already; then Create merge request is of it', async (w) => {
      const from = tip(w.home);
      const name = `mine/menu-${w.n}`;
      const b = await w.call('git.branch', { name });
      assert.deepEqual([b.ok, b.status.branch, b.status.flow.asks, b.status.flow.branch], [true, name, true, undefined], b.error);
      const { ask } = await w.commit('src/one.js', 'feat: one');
      assert.deepEqual([ask?.for, ask?.on, ask?.stays, ask?.own, ask?.onInto, ask?.onlyNew, ask?.about, ask?.name], ['commit', name, true, true, w.home, undefined, undefined, branch(w, 'x').replace('feature/x', 'feat/one')]);
      const c = await w.commit('src/one.js', 'feat: one', { stay: true, on: name });
      assert.deepEqual([c.ok, c.status.flow.branch, c.status.flow.stay, c.status.flow.into, c.status.flow.asks], [true, name, undefined, w.home, false], c.error);
      const m = await w.call('git.request');
      assert.equal(m.ok, true, m.error);
      assert.deepEqual([mrOf(name)?.target_branch, subjects(`${w.home}..${name}`), tip(w.home)], [w.home, ['feat: one'], from]);
      if (w.jira) assert.ok(!onServer(`kurultay/${w.key}`), 'the ready name was never made');
    });

    everywhere('the folder switched to the branch the work started from, in a terminal: a merge request still asks for a branch of its own', async (w) => {
      const from = tip(w.home);
      // (the person's folder has it: a newer git wants to be told)
      if (w.own) git(w.root, 'switch', '-q', '-C', w.home, '--no-track', '--ignore-other-worktrees');
      const c = await w.commit('src/one.js', 'feat: one');
      assert.deepEqual([c.ok, c.ask?.on], [false, w.home], 'asked: nobody\'s own branch');
      git(w.root, 'commit', '-qm', 'feat: one');
      const m = await w.call('git.request');
      assert.deepEqual([m.ok, m.ask?.for], [false, 'create']);
      const name = branch(w, `switched-${w.n}`);
      assert.equal((await w.call('git.request', { name })).ok, true);
      assert.deepEqual([tip(w.home), subjects(`${w.home}..${name}`)], [from, ['feat: one']]);
    });

    everywhere('the ready name is taken on the server: the next free one', async (w) => {
      const asked = async () => (await w.commit('src/one.js', 'feat: add one')).ask!.name;
      const first = await asked();
      git(w.root, 'update-ref', `refs/remotes/origin/${first}`, 'HEAD');
      assert.equal(await asked(), `${first}-2`);
      git(w.root, 'branch', `${first}-2`);
      assert.equal(await asked(), `${first}-3`);
      // a branch named as the part before the "/": git cannot have both (nor can this repository: those of the works before go)
      const group = first.split('/')[0];
      git(w.root, 'for-each-ref', '--format=%(refname)', `refs/heads/${group}/`, `refs/remotes/origin/${group}/`).split('\n').filter(Boolean).forEach((r) => git(w.root, 'update-ref', '-d', r));
      git(w.root, 'update-ref', `refs/remotes/origin/${group}`, 'HEAD');
      assert.equal(await asked(), first.replace('/', '-'));
    });
  });

  describe('one flow: the commits of the work', () => {
    everywhere('written again after the push (amended): said as that – not merged, nothing sent; Force push puts them in place', async (w) => {
      const name = branch(w, `amend-${w.n}`);
      await w.commit('src/one.js', 'feat: one', { name });
      assert.equal((await w.call('git.push')).ok, true);
      const was = tip(name);
      writeFileSync(join(w.root, 'src/one.js'), 'export const ONE = 1; // again\n');
      git(w.root, 'commit', '-qam', 'feat: one, again', '--amend');
      const mine = tip('HEAD', w.root);
      const p = await w.call('git.push');
      assert.equal(p.ok, false);
      assert.match(p.error ?? '', w.own ? /were written again here \(amended or rebased\) – nothing was sent\. Force push, in the branch menu/ : /pull first \(or force push to replace them\)/);
      assert.deepEqual([tip(name), tip('HEAD', w.root)], [was, mine], 'nothing sent, nothing merged');
      const f = await w.call('git.push', { force: true });
      assert.equal(f.ok, true, f.error);
      assert.deepEqual([tip(name), subjects(`${w.home}..${name}`)], [mine, ['feat: one, again']]);
    });

    everywhere('Force push never goes over what somebody else pushed meanwhile', async (w) => {
      const name = branch(w, `lease-${w.n}`);
      await w.commit('src/one.js', 'feat: one', { name });
      assert.equal((await w.call('git.push')).ok, true);
      othersCommit(name);
      const theirs = tip(name);
      git(w.root, 'commit', '-qm', 'feat: one, again', '--amend');
      const f = await w.call('git.push', { force: true });
      assert.equal(f.ok, false);
      assert.match(f.error ?? '', /changed (on the server )?since it was last fetched/);
      assert.equal(tip(name), theirs);
    });

    everywhere('the target merged in: the merge stays a merge, nobody\'s commit is written again, and it is not counted as new', async (w) => {
      const name = branch(w, `merged-${w.n}`);
      await w.commit('src/one.js', 'feat: one', { name });
      othersCommit(w.home);
      git(w.root, 'fetch', '-q', 'origin');
      git(w.root, 'merge', '-q', '--no-edit', `origin/${w.home}`);
      const head = tip('HEAD', w.root);
      const m = await w.call('git.request');
      assert.equal(m.ok, true, m.error);
      assert.deepEqual([tip(name), git(bare, 'rev-list', '--merges', '--count', `${w.home}..${name}`)], [head, '1']);
      assert.equal(mrOf(name)?.title, 'feat: one', 'named by the work, not by the merge');
    });

    it('a branch begun on the pushed branch of another work: its merge request is called by its own commit, not by the first one of the other', async () => {
      const w = await begin('project session');
      const other = branch(w, `first-${w.n}`);
      await w.commit('src/one.js', 'feat: the other work', { name: other });
      assert.equal((await w.call('git.push')).ok, true);
      const name = `feature/second-${w.n}`;
      assert.equal((await w.call('git.branch', { name })).ok, true);
      const c = await w.commit('two.js', 'feat: this work', { stay: true, on: name });
      assert.equal(c.ok, true, c.error);
      // (into the branch the project is on, where neither of the two is yet)
      const m = await w.call('git.request', { into: w.home });
      assert.equal(m.ok, true, m.error);
      assert.deepEqual([mrOf(name)?.target_branch, subjects(`${w.home}..${name}`)], [w.home, ['feat: this work', 'feat: the other work']]);
      assert.equal(mrOf(name)?.title, 'feat: this work');
    });

    for (const place of JIRA) {
      it(`${place}: a message of plain words goes out with its type and the issue; one pushed in a terminal already stays as it is`, async () => {
        const w = await begin(place);
        const name = branch(w, 'x');
        await w.commit('src/one.js', 'First try', { name });
        git(w.root, 'push', '-q', 'origin', `HEAD:refs/heads/${name}`);
        git(w.root, 'fetch', '-q');
        const pushed = tip(name);
        await w.commit('two.js', 'Second try');
        assert.equal((await w.call('git.push')).ok, true);
        assert.deepEqual([subjects(`${w.home}..${name}`), tip(`${name}~1`)], [['feat: Second try', 'First try'], pushed]);
        assert.match(git(bare, 'log', '-1', '--format=%b', name), new RegExp(`^Refs: ${w.key}$`));
      });
    }

    it('a session of a project: the message goes out as it was written', async () => {
      const w = await begin('project session');
      await w.commit('src/one.js', 'First try', { name: 'plain/words' });
      assert.equal((await w.call('git.push')).ok, true);
      assert.equal(git(bare, 'log', '-1', '--format=%B', 'plain/words'), 'First try');
    });
  });

  describe('one flow: taken up again', () => {
    for (const place of JIRA) {
      it(`${place}: stopped and run again, before and after the first commit: what was pulled meanwhile is not the work's, its commits are, and nothing is asked again`, async () => {
        const w = await begin(place);
        // nothing committed; the target moved on and was taken into the folder
        await stopAndRun(w, () => {
          othersCommit(w.home);
          if (place === 'In project') git(w.root, 'pull', '-q', '--ff-only', 'origin', w.home);
        });
        assert.deepEqual([(await w.status()).flow.asks, (await w.status()).flow.create?.on], [true, false], 'somebody else\'s commit is not the work\'s');
        const name = branch(w, 'x');
        assert.equal((await w.commit('src/one.js', 'feat: one', { name })).ok, true);
        await stopAndRun(w);
        const st = await w.status();
        assert.deepEqual([st.flow.branch, st.flow.asks, st.flow.push.text, st.flow.create?.on, st.flow.finish?.on], [name, false, 'Push 1', true, true]);
        const m = await w.call('git.request');
        assert.equal(m.ok, true, m.error);
        assert.deepEqual(git(bare, 'log', '--format=%s', '--no-merges', `${w.home}..${name}`).split('\n'), ['feat: one']);
      });
    }

    for (const place of JIRA) {
      it(`${place}: begun with an earlier version, which did not keep where: what was committed there is handed on, with Run and without`, async () => {
        for (const run of [true, false]) {
          const w = await begin(place);
          git(w.root, 'add', 'src/one.js');
          git(w.root, 'commit', '-qm', 'feat: one');
          if (run) await stopAndRun(w, () => asEarlier(w));
          else await stop(w);
          // (kept, but a commit this repository does not have – cloned again meanwhile: as if it was not kept)
          for (const start of run ? [undefined] : ['f'.repeat(40), undefined]) {
            if (!run) asEarlier(w, start);
            const { flow } = await w.status();
            assert.deepEqual([flow.asks, flow.push.text, flow.create?.on], [true, 'Push 1', true], `run ${run}, start ${start}`);
          }
          const name = branch(w, 'x');
          const m = await w.call('git.request', { name });
          assert.equal(m.ok, true, m.error);
          assert.deepEqual([mrOf(name)?.target_branch, subjects(`${w.home}..${name}`)], [w.home, ['feat: one']]);
        }
      });
    }

    everywhere('the app closed and opened again after each step: the branch, the merge request and what is not pushed are known', async (w) => {
      const name = branch(w, `again-${w.n}`);
      assert.equal((await w.commit('src/one.js', 'feat: one', { name })).ok, true);
      await restartApp();
      let st = await w.status();
      assert.deepEqual([st.flow.branch, st.flow.asks, st.flow.push.text, st.flow.create?.on], [name, false, 'Push 1', true]);
      assert.equal((await w.call('git.push')).ok, true);
      const m = await w.call('git.request');
      assert.equal(m.ok, true, m.error);
      await restartApp();
      st = await w.status();
      assert.deepEqual([st.flow.mr?.label, st.flow.create?.on, st.flow.note], [m.mr!.label, false, 'Already has a merge request: Push updates it.']);
      const c = await w.commit('two.js', 'feat: two');
      assert.deepEqual([c.ok, c.ask], [true, undefined], c.error);
      await restartApp();
      const p = await w.call('git.push');
      assert.equal(p.ok, true, p.error);
      assert.deepEqual([subjects(`${w.home}..${name}`), fake.posts.filter((x) => x.source_branch === name).length], [['feat: two', 'feat: one'], 1]);
    });

    everywhere('Stay is kept too: closed and opened again, Commit and Push ask nothing', async (w) => {
      const from = tip(w.home);
      assert.equal((await w.commit('src/one.js', 'feat: one', { stay: true })).ok, true);
      await restartApp();
      const c = await w.commit('two.js', 'feat: two');
      assert.deepEqual([c.ok, c.ask, c.status.flow.stay, c.status.flow.push.text], [true, undefined, w.home, 'Push 2'], c.error);
      assert.equal((await w.call('git.push')).ok, true);
      assert.deepEqual(subjects(`${from}..${w.home}`), ['feat: two', 'feat: one']);
    });

    for (const place of JIRA) {
      it(`${place}: on the person's branch, handed to Auto: it goes on there and opens the merge request of that branch, into the one it was changed to; the panel says so meanwhile`, async () => {
        const w = await begin(place);
        const [name, other] = [`mine/auto-${w.n}`, `rel-${w.n}`];
        git(bare, 'branch', other, w.home);
        git(w.root, 'fetch', '-q');
        await w.commit('src/one.js', 'feat: one', { name });
        assert.equal((await w.call('git.where', { name, into: other })).status.flow.into, other);
        assert.equal((await w.call('git.push')).ok, true);
        let go!: () => void;
        const held = new Promise<void>((r) => (go = r));
        const done = await toAuto(w, held);
        const st = await w.status();
        assert.deepEqual([st.flow.create?.on, st.flow.note], [false, 'Auto opens the merge request when its work is done.']);
        await assert.rejects(() => w.call('git.request'), /Auto opens the merge request/);
        go();
        await done();
        assert.deepEqual([mrOf(name)?.target_branch, git(bare, 'diff', '--name-only', `${other}...${name}`).split('\n').sort()], [other, ['src/auto.js', 'src/one.js']]);
        assert.ok(!onServer(`kurultay/${w.key}`));
      });
    }
  });

  describe('one flow: a Jira work goes on beside its branch', () => {
    for (const place of JIRA.slice(1)) {
      it(`${place}: a branch made in the branch menu after its merge request: it gets one of its own, and the issue its link`, async () => {
        const w = await begin(place);
        const name = branch(w, 'x');
        await w.commit('src/one.js', 'feat: one', { name });
        assert.equal((await w.call('git.request')).ok, true);
        const b = await w.call('git.branch', { name: `more/${w.n}` });
        assert.deepEqual([b.status.branch, b.status.flow.asks, b.status.flow.mr], [`more/${w.n}`, true, undefined], 'the open one is not of this branch');
        const { ask } = await w.commit('two.js', 'feat: two');
        assert.deepEqual([ask?.on, ask?.stays, ask?.onInto, ask?.onMr], [`more/${w.n}`, true, w.home, undefined]);
        const c = await w.commit('two.js', 'feat: two', { stay: true });
        assert.deepEqual([c.ask, c.status.flow.branch, c.status.flow.create?.on], [undefined, `more/${w.n}`, true]);
        const m = await w.call('git.request');
        assert.equal(m.ok, true, m.error);
        assert.deepEqual([mrOf(`more/${w.n}`)?.target_branch, m.status.flow.mr?.label], [w.home, m.mr!.label]);
        assert.equal(fake.comments.filter((x) => x.key === w.key && /opened a merge request/.test(x.body)).length, 2);
      });
    }

    for (const place of JIRA.slice(0, 2)) {
      it(`${place}: switched to another branch others share: Commit asks there, too – nothing goes to it unasked`, async () => {
        const w = await begin(place, (dir) => git(dir, 'branch', '-f', 'main', 'origin/main'));
        // (it stays on the branch it started from: that is not said of this one)
        assert.equal((await w.commit('src/one.js', 'feat: one', { stay: true })).status.flow.stay, w.home);
        // (a work tree stands on the commit, not on that branch: it would be left behind)
        if (w.own) await assert.rejects(() => w.call('git.checkout', { branch: 'main' }), /1 commit here is on no branch and would be lost/);
        assert.equal((await w.call('git.push')).ok, true);
        const r = await w.call('git.checkout', { branch: 'main' });
        assert.deepEqual([r.status.branch, r.status.flow.branch, r.status.flow.stay, r.status.flow.asks], ['main', undefined, undefined, true]);
        const was = tip('HEAD', w.root);
        const { ask } = await w.commit('two.js', 'feat: two');
        assert.deepEqual([ask?.on, ask?.onInto, tip('HEAD', w.root)], ['main', undefined, was]);
        const c = await w.commit('two.js', 'feat: two', { stay: true });
        assert.deepEqual([c.status.flow.stay, c.status.flow.note], ['main', 'Commits go straight to main: no merge request.']);
        assert.equal((await w.commit('three.js', 'feat: three')).ask, undefined, 'asked once');
        // Auto does not take it for the work's branch
        const main = tip('main');
        await (await toAuto(w))();
        assert.deepEqual([mrOf(`kurultay/${w.key}`)?.target_branch, tip('main')], [w.home, main]);
      });
    }
  });

  describe('one flow: a repository whose remote is not named "origin"', () => {
    const renamed = (dir: string) => git(dir, 'remote', 'rename', 'origin', 'company');
    for (const place of PLACES.slice(0, 3)) {
      it(`${place}: its branches are known, and the branch, the commits and the merge request go there`, async () => {
        const w = await begin(place, renamed);
        const [name, taken, other] = [branch(w, `named-${w.n}`), `taken/${w.n}`, `rel-${w.n}`];
        if (!w.jira) {
          git(w.root, 'switch', '-q', '--no-track', '-c', 'mine/plain');
          assert.equal((await w.commit('src/one.js', 'feat: one')).ask?.onInto, w.home, 'the server\'s default branch');
          git(w.root, 'switch', '-q', w.home);
        }
        for (const b of [taken, other]) git(bare, 'branch', b, w.home);
        await assert.rejects(() => w.commit('src/one.js', 'feat: one', { name: taken }), /the server has a branch taken\/\d+ already/);
        git(w.root, 'fetch', '-q', 'company');
        assert.equal((await w.commit('src/one.js', `taken: ${w.n}`)).ask?.name, w.jira ? name : `${taken}-2`);
        assert.equal((await w.commit('src/one.js', 'feat: one', { name })).ok, true);
        assert.deepEqual((await w.call('git.where')).ask?.targets?.filter((b) => [w.home, other].includes(b)).sort(), [w.home, other].sort());
        const p = await w.call('git.push');
        assert.equal(p.ok, true, p.error);
        if (w.own) othersCommit(name);
        await w.commit('two.js', 'feat: two');
        const m = await w.call('git.request');
        assert.equal(m.ok, true, m.error);
        assert.match(m.mr?.label ?? '', /^!\d+$/);
        assert.deepEqual([mrOf(name)?.target_branch, git(bare, 'log', '--format=%s', '--no-merges', `${w.home}..${name}`).split('\n').sort()], [w.home, ['feat: one', 'feat: two', ...(w.own ? ['other work'] : [])]]);
        assert.deepEqual([m.status.flow.create?.on, m.status.flow.push.on], [false, false]);
        if (!w.own) return;
        // (what others pushed, fetched into the folder: taken in when the work is taken up again)
        await stopAndRun(w, () => {
          othersCommit(name, name, 'late.js');
          git(w.root, 'fetch', '-q', 'company');
        });
        assert.ok(existsSync(join(w.root, 'late.js')));
      });
    }

    it('Auto in a work tree of it: pushed, and its merge request opened', async () => {
      const w = await begin('work tree', renamed);
      await (await toAuto(w))();
      assert.deepEqual([mrOf(`kurultay/${w.key}`)?.target_branch, git(bare, 'diff', '--name-only', `${w.home}...kurultay/${w.key}`).split('\n').sort()], [w.home, ['src/auto.js', 'src/one.js']]);
    });
  });

  describe('one flow: a work tree of the person\'s folder', () => {
    it('a branch, its merge request, more commits, Finish: the folder, its branch and its unfinished changes stay as they are', async () => {
      let was: string[] = [];
      let mine = '';
      const look = (dir: string) => [git(dir, 'status', '--porcelain'), git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), tip('HEAD', dir), readFileSync(join(dir, 'half.txt'), 'utf8')];
      const w = await begin('work tree', (dir) => {
        writeFileSync(join(dir, 'half.txt'), 'half\n');
        writeFileSync(join(dir, 'README.md'), 'mine\n');
        mine = dir;
        was = look(dir);
      });
      assert.notEqual(w.root, mine);
      await w.commit('src/one.js', 'feat: one', { name: 'mine/tree' });
      assert.equal((await w.call('git.request')).ok, true);
      await w.commit('two.js', 'feat: two');
      assert.equal((await w.call('git.push')).ok, true);
      await svc.call('jira.finish', { key: w.key });
      assert.deepEqual(look(mine), was);
      assert.deepEqual(subjects(`${w.home}..mine/tree`), ['feat: two', 'feat: one']);
    });

    it('after its merge request the person has its branch in their own folder: Commit and Push beside the issue still work, and what they pushed is taken in', async () => {
      let mine = '';
      const w = await begin('work tree', (dir) => void (mine = dir));
      await w.commit('src/one.js', 'feat: one', { name: 'mine/held' });
      assert.equal((await w.call('git.request')).ok, true);
      git(mine, 'switch', '-q', 'mine/held');
      writeFileSync(join(mine, 'theirs.js'), '// theirs\n');
      git(mine, 'add', 'theirs.js');
      git(mine, '-c', 'user.name=d', '-c', 'user.email=d@d', 'commit', '-qm', 'feat: in my folder');
      git(mine, 'push', '-q', 'origin', 'mine/held');
      const c = await w.commit('two.js', 'feat: two');
      assert.deepEqual([c.ok, c.ask, c.status.flow.branch], [true, undefined, 'mine/held'], c.error);
      const p = await w.call('git.push');
      assert.equal(p.ok, true, p.error);
      assert.deepEqual(git(bare, 'log', '--format=%s', '--no-merges', `${w.home}..mine/held`).split('\n').sort(), ['feat: in my folder', 'feat: one', 'feat: two']);
      assert.equal(git(mine, 'rev-parse', '--abbrev-ref', 'HEAD'), 'mine/held', 'their folder stays on it');
      assert.ok(existsSync(join(mine, 'theirs.js')) && !existsSync(join(mine, 'two.js')), 'and is not changed');
    });

    it('its last commit written again in the person\'s own folder, nothing committed in the work tree: Commit and Run go on from the new one, not from both', async () => {
      let mine = '';
      const w = await begin('work tree', (dir) => void (mine = dir));
      await w.commit('src/one.js', 'feat: one', { name: 'mine/anew' });
      assert.equal((await w.call('git.request')).ok, true);
      const anew = (message: string) => {
        git(w.root, 'switch', '-q', '--detach');
        git(mine, 'switch', '-q', 'mine/anew');
        git(mine, 'commit', '-q', '--amend', '-m', message);
        git(mine, 'switch', '-q', w.home);
      };
      const have = () => [git(w.root, 'rev-parse', '--abbrev-ref', 'HEAD'), ...subjects(`${w.home}..HEAD`, w.root)];
      anew('feat: one, anew');
      assert.equal((await w.commit('two.js', 'feat: two')).ok, true);
      assert.deepEqual(have(), ['mine/anew', 'feat: two', 'feat: one, anew']);
      await stopAndRun(w, () => anew('feat: two, anew'));
      assert.deepEqual(have(), ['mine/anew', 'feat: two, anew', 'feat: one, anew']);
    });

    it('committed there while the person had its branch in their own folder, then taken up again: nothing is left behind; what does not go together is said', async () => {
      let mine = '';
      const w = await begin('work tree', (dir) => void (mine = dir));
      await w.commit('src/one.js', 'feat: one', { name: 'mine/again' });
      assert.equal((await w.call('git.request')).ok, true);
      /** the work tree lets go of the branch, the person has it: a commit here, and one there */
      const meanwhile = async (here: string, there?: string) => {
        git(w.root, 'switch', '-q', '--detach');
        git(mine, 'switch', '-q', 'mine/again');
        assert.equal((await w.commit(here, `feat: ${here}`)).ok, true);
        if (!there) return;
        writeFileSync(join(mine, there), '// theirs\n');
        git(mine, 'add', there);
        git(mine, 'commit', '-qm', `feat: their ${there}`);
      };
      const back = () => git(mine, 'switch', '-q', w.home);
      const have = () => [git(w.root, 'rev-parse', '--abbrev-ref', 'HEAD'), ...subjects(`${w.home}..mine/again`, w.root).filter((s) => !s.startsWith('Merge ')).sort()];
      await meanwhile('two.js');
      await stopAndRun(w, back);
      assert.deepEqual(have(), ['mine/again', 'feat: one', 'feat: two.js']);
      await meanwhile('three.js', 'theirs.js');
      await stopAndRun(w, back);
      const all = ['mine/again', 'feat: one', 'feat: their theirs.js', 'feat: three.js', 'feat: two.js'];
      assert.deepEqual(have(), all);
      // the same file in both places: it does not start, and the work tree stands as it was
      await meanwhile('four.js', 'four.js');
      const source = await sourceOf(w);
      await stop(w);
      back();
      const run = () => svc.call('jira.run', { key: w.key, source, mode: 'manual' });
      await run();
      await until(async () => ((await state(w.key!)) === 'failed' ? true : undefined), 30_000, 'the conflict said');
      assert.match((await view(w.key!)).row.detail, /^what was committed in .* while your folder had mine\/again does not go together with it \(CONFLICT .*four\.js\): run "git merge mine\/again" there, then run ABC-\d+ again/);
      assert.deepEqual([git(w.root, 'log', '-1', '--format=%s'), git(w.root, 'status', '--porcelain')], ['feat: four.js', '']);
      git(w.root, 'merge', '-q', '-X', 'ours', '-m', 'Merge theirs', 'mine/again');
      await run();
      await until(async () => ((await state(w.key!)) === 'yours' && !(await session(w.session)).running ? true : undefined), 60_000, 'taken up again');
      assert.deepEqual(have(), [...all, 'feat: four.js', 'feat: their four.js'].sort((a, b) => Number(b === 'mine/again') - Number(a === 'mine/again') || (a < b ? -1 : 1)));
    });
  });
}
