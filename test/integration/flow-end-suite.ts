import assert from 'node:assert/strict';
import { describe } from 'node:test';
import { bare, fake, git, list, svc, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';
import { begin, branch, mrOf, othersCommit, PLACES, spread, stopAndRun, tip, type Work } from './flow-kit.js';

/** The end of a Jira work in the one flow (flow-kit.ts): Finish, and what its one comment on the issue says of the work. */

const finish = (w: Work) => svc.call('jira.finish', { key: w.key });
/** what is on the issue */
const told = (w: Work) => fake.comments.filter((c) => c.key === w.key).map((c) => c.body);
/** its row in the list: the state, what is said of it, and the merge request there is to open */
const closed = async (w: Work) => {
  const { row } = await view(w.key!);
  return [row.state, row.detail.replace(/ · pipeline .*$/, ''), row.mr];
};
const short = (ref: string, cwd = bare) => tip(ref, cwd).slice(0, 8);
/** the branch the work started from as the server has it now, taken into the folder: in one line when it can be, else merged */
const pull = (w: Work, how: '--ff-only' | '--no-edit') => {
  git(w.root, 'fetch', '-q', 'origin');
  git(w.root, 'merge', '-q', how, `origin/${w.home}`);
};

/** `part`: 0 or 1 – the scenarios are spread over 2 files */
export function flowEndSuite(part: number): void {
  const { it } = spread(part, 2);
  useJiraKit();

  describe('one flow: the end of a Jira work', () => {
    for (const place of PLACES.slice(1)) {
      it(`${place}: Finish waits for Push, then closes the work with one comment that says where it is`, async () => {
        const w = await begin(place);
        const name = branch(w, 'x');
        await w.commit('src/one.js', 'feat: one', { name });
        await assert.rejects(() => finish(w), /1 commit is not on the server yet – Push first, then Finish/);
        assert.equal((await w.call('git.push')).ok, true);
        await finish(w);
        assert.deepEqual(told(w), [`Kurultay pushed the work on the branch {{${name}}} (from {{${w.home}}}); it has no merge request yet.\nChanged files: {{src/one.js}}`]);
        assert.equal(mrOf(name), undefined);
        assert.deepEqual(await closed(w), ['done', `${name} – no merge request yet`, undefined], 'no merge request to open');
        assert.equal((await w.status()).flow.finish, undefined, 'closed: nothing to finish');
      });

      it(`${place}: after Stay and Push, Finish says that the commits are on that branch, and not what others did there meanwhile`, async () => {
        const w = await begin(place);
        await w.commit('src/one.js', 'feat: one', { stay: true });
        othersCommit(w.home);
        // (a work tree takes theirs in by itself)
        if (!w.own) pull(w, '--no-edit');
        assert.equal((await w.call('git.push')).ok, true);
        othersCommit(w.home, w.home, 'MORE.md');
        pull(w, '--ff-only');
        // (a name git writes with escapes unless it is told not to)
        await w.commit('Über uns.js', 'feat: two');
        assert.equal((await w.call('git.push')).ok, true);
        await finish(w);
        assert.deepEqual(told(w), [`Kurultay pushed the work straight to {{${w.home}}} (no merge request): {{${short(w.home)}}}\nChanged files: {{src/one.js}}, {{Über uns.js}}`]);
        assert.deepEqual(await closed(w), ['done', `pushed to ${w.home} – no merge request`, undefined]);
      });

      it(`${place}: Finish after Create merge request says only what the merge request got since – not what others did on the target; with nothing new, nothing`, async () => {
        const w = await begin(place);
        const name = branch(w, 'x');
        await w.commit('src/one.js', 'feat: one', { name });
        const url = (await w.call('git.request')).mr!.url;
        assert.equal(told(w).length, 1, 'opened');
        assert.match(told(w)[0]!, /^Kurultay opened a merge request/);
        othersCommit(w.home);
        pull(w, '--no-edit');
        await w.commit('two.js', 'feat: two');
        assert.equal((await w.call('git.push')).ok, true);
        await finish(w);
        assert.deepEqual(told(w).slice(1), [`Kurultay updated the merge request with 1 commit: [${url}|${url}]\nChanged files: {{two.js}}`]);
        assert.deepEqual(await closed(w), ['mr', url, url]);
        await finish(w);
        assert.equal(told(w).length, 2, 'nothing new: nothing said');
      });

      it(`${place}: a comment the server does not take is said beside the merge request, until one is on the issue – and what the issue has not heard of is told at Finish`, async () => {
        const w = await begin(place);
        await w.commit('src/one.js', 'feat: one', { name: branch(w, 'x') });
        const said = async () => (await view(w.key!)).details.filter((d) => d.k === 'Comment').map((d) => d.v);
        let url = '';
        fake.hook.route = async (method, at) => (method === 'POST' && at.endsWith('/comment') ? { status: 403, json: { errorMessages: ['XSRF check failed'] } } : undefined);
        try {
          url = (await w.call('git.request')).mr!.url;
          assert.equal(told(w).length, 0);
          assert.match((await said()).join('\n'), /^not on the issue: jira POST \S+\/comment: HTTP 403[\s\S]*XSRF check failed/);
        } finally {
          delete fake.hook.route;
        }
        await finish(w);
        assert.deepEqual(told(w), [`Kurultay updated the merge request with 1 commit: [${url}|${url}]\nChanged files: {{src/one.js}}`]);
        assert.deepEqual(await said(), []);
      });

      it(`${place}: a message written while the merge request is being opened, or the work closed, goes on with the work: it is with the person after it, and Finish is there`, async () => {
        const w = await begin(place);
        await w.commit('src/one.js', 'feat: one', { name: branch(w, 'x') });
        const turns = async () => (await svc.call('sessions.get', { id: w.session }) as { running: boolean; pending?: string[]; turns: Array<{ text: string; result?: unknown }> });
        // (the server takes its time with what the worker asks it at the end)
        const meanwhile = async (what: () => Promise<unknown>, slow: RegExp, text: string) => {
          let go = (): void => undefined;
          const held = new Promise<void>((r) => { go = r; });
          let asked = false;
          fake.hook.route = async (method, at) => {
            if (method !== 'POST' || !slow.test(at)) return undefined;
            asked = true;
            await held;
            return undefined;
          };
          try {
            const done = what();
            await until(() => asked, 30_000, 'the server asked');
            await svc.call('sessions.send', { id: w.session, text });
            assert.deepEqual((await turns()).pending, [text], 'it waits for the end of it');
            go();
            await done;
          } finally {
            go();
            delete fake.hook.route;
          }
          await until(async () => { const s = await turns(); return !s.running && s.turns.at(-1)?.text.includes(text) && s.turns.at(-1)?.result; }, 30_000, 'the turn of the message');
          assert.ok((await w.status()).flow.finish, 'with the person again');
        };
        await meanwhile(() => w.call('git.request'), /merge_requests$/, 'One more thing.');
        await w.commit('two.js', 'feat: two');
        assert.equal((await w.call('git.push')).ok, true);
        await meanwhile(() => finish(w), /\/comment$/, 'And another.');
        await finish(w);
        assert.equal((await w.status()).flow.finish, undefined);
      });

      it(`${place}: nothing committed: Finish says so – also when others' commits were pulled meanwhile`, async () => {
        const w = await begin(place);
        othersCommit(w.home);
        pull(w, '--ff-only');
        await finish(w);
        assert.deepEqual(told(w), ['The work on this issue was closed in Kurultay: nothing was committed.']);
        assert.equal((await closed(w))[0], 'nochange');
      });

      it(`${place}: committed and pushed to the branch it started from in a terminal, nothing chosen here: Finish says where it is`, async () => {
        const w = await begin(place);
        git(w.root, 'add', 'src/one.js');
        git(w.root, 'commit', '-qm', 'feat: one');
        git(w.root, 'push', '-q', 'origin', `HEAD:refs/heads/${w.home}`);
        await finish(w);
        assert.deepEqual(told(w), [`Kurultay pushed the work straight to {{${w.home}}} (no merge request): {{${short(w.home)}}}\nChanged files: {{src/one.js}}`]);
      });
    }

    it('In project: stopped after Stay and Push, taken up again: what was pushed before is still the work\'s', async () => {
      const w = await begin('In project');
      await w.commit('src/one.js', 'feat: one', { stay: true });
      assert.equal((await w.call('git.push')).ok, true);
      await stopAndRun(w);
      await finish(w);
      assert.deepEqual(told(w), [`Kurultay pushed the work straight to {{${w.home}}} (no merge request): {{${short(w.home)}}}\nChanged files: {{src/one.js}}`]);
    });

    it('committed by the agent under a name of its own: the work\'s all the same – what was merged in is not', async () => {
      const w = await begin('git clone');
      git(w.root, 'add', 'src/one.js');
      git(w.root, '-c', 'user.name=agent', '-c', 'user.email=agent@localhost', 'commit', '-qm', 'feat: one');
      const name = branch(w, 'x');
      assert.equal((await w.call('git.push', { name })).ok, true);
      othersCommit(name);
      othersCommit(name, name, 'MORE.md');
      git(w.root, 'fetch', '-q', 'origin');
      git(w.root, '-c', 'user.name=agent', '-c', 'user.email=agent@localhost', 'merge', '-q', '--no-ff', '--no-edit', `origin/${name}`);
      assert.equal((await w.call('git.push')).ok, true);
      await finish(w);
      assert.match(told(w).join('\n'), /Changed files: \{\{src\/one\.js\}\}$/);
    });

    it('a merge request somebody opened on the server for its branch: Finish writes its link on the issue, and its comments are counted from then on', async () => {
      const w = await begin('git clone');
      const name = branch(w, 'x');
      await w.commit('src/one.js', 'feat: one', { name });
      assert.equal((await w.call('git.push')).ok, true);
      fake.mrs.push({ source_branch: name, target_branch: w.home, title: 'Theirs', description: '' });
      const iid = fake.mrs.length;
      const url = `https://gitlab.local/team/app/-/merge_requests/${iid}`;
      // (the list names the repository by its path on the server)
      git(w.root, 'config', `url.${bare}.pushInsteadOf`, `${fake.url}/team/app.git`);
      git(w.root, 'remote', 'set-url', 'origin', `${fake.url}/team/app.git`);
      await svc.call('reviews.list', { refresh: true });
      assert.equal((await w.status()).flow.mr?.url, url);
      await finish(w);
      assert.deepEqual(told(w), [`Kurultay updated the merge request with 1 commit: [${url}|${url}]\nChanged files: {{src/one.js}}`]);
      assert.deepEqual(await closed(w), ['mr', url, url]);
      fake.review.add(iid, 'Rename it');
      await list(true);
      await until(async () => (((await view(w.key!)).row as { comments?: number }).comments === 1 ? true : undefined), 20_000, 'its comment counted');
    });

    it('no token in Settings › Git: whether it has a merge request is not known, and not said', async () => {
      await useModels(['mock-coder-strong'], (cfg) => delete (cfg.gitlab as Record<string, unknown>).token);
      try {
        const w = await begin('git clone');
        const name = branch(w, 'x');
        await w.commit('src/one.js', 'feat: one', { name });
        assert.equal((await w.call('git.push')).ok, true);
        await finish(w);
        assert.deepEqual(told(w), [`Kurultay pushed the work on the branch {{${name}}} (from {{${w.home}}}).\nChanged files: {{src/one.js}}`]);
        assert.deepEqual(await closed(w), ['done', name, undefined]);
      } finally {
        await useModels(['mock-coder-strong']);
      }
    });
  });
}
