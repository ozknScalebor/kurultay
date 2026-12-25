import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe } from 'node:test';
import { pathToFileURL } from 'node:url';
import { gitHttpServer } from '../git-http-server.js';
import { tmpProject } from '../helpers.js';
import { bare, fake, git, restartApp, session, svc, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';
import { begin, branch, buttons, iidOf, mrOf, onServer, PLACES, spread, subjects, tip, type Work } from './flow-kit.js';

/**
 * The one flow (flow-kit.ts) and what the server says to it: a push or a merge request it refuses, no token, a
 * repository with no remote or on another server, a merge request that is merged, or was opened by somebody else.
 */

/** a hook of the server's repository, while `fn` runs */
async function withHook(name: string, script: string, fn: () => Promise<void>): Promise<void> {
  const file = join(bare, 'hooks', name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
  try {
    await fn();
  } finally {
    rmSync(file, { force: true });
  }
}
/** a work in a folder whose remote is a server reached over HTTP, signed in to with the person's own git credentials */
const onWeb = (place: (typeof PLACES)[number], url: string) => begin(place, (dir) => {
  git(dir, 'config', 'credential.helper', '!f() { echo username=me; echo password=mine; }; f');
  git(dir, 'remote', 'set-url', 'origin', `${url}/app.git`);
});

/** `part`: 0 to 3 – the scenarios are spread over 4 files */
export function flowServerSuite(part: number): void {
  const { it, everywhere } = spread(part, 4);
  useJiraKit();

  describe('one flow: the server refuses', () => {
    everywhere('the push to the branch the commits stay on (a protected branch): its own words, nothing lost; Change gives the work a branch, and it goes', async (w) => {
      const from = tip(w.home);
      await w.commit('src/one.js', 'feat: one', { stay: true });
      await withHook('pre-receive', `while read old new ref; do [ "$ref" = "refs/heads/${w.home}" ] && { echo "GitLab: You are not allowed to push code to protected branches on this project." >&2; exit 1; }; done; exit 0`, async () => {
        const p = await w.call('git.push');
        assert.deepEqual([p.ok, p.auth], [false, undefined]);
        assert.match(p.error ?? '', /You are not allowed to push code to protected branches on this project/);
        assert.deepEqual([tip(w.home), (await w.status()).flow.push.text], [from, 'Push 1']);
        const name = branch(w, `protected-${w.n}`);
        const c = await w.call('git.where', { name });
        assert.deepEqual([c.ok, c.status.flow.branch, c.status.flow.create?.on], [true, name, true], c.error);
        assert.equal((await w.call('git.push')).ok, true);
        assert.deepEqual([tip(w.home), subjects(`${w.home}..${name}`)], [from, ['feat: one']]);
      });
    });

    everywhere('to open the merge request: the reason is said, the commits are on the server; pressed again it opens it, once', async (w) => {
      const name = branch(w, `refused-${w.n}`);
      await w.commit('src/one.js', 'feat: one', { name });
      fake.hook.route = async (method, url) => (method === 'POST' && url.includes('/merge_requests') ? { status: 403, json: { message: '403 Forbidden' } } : undefined);
      try {
        await assert.rejects(() => w.call('git.request'), /could not open the merge request: HTTP 403/);
      } finally {
        fake.hook.route = undefined;
      }
      assert.deepEqual([mrOf(name), subjects(`${w.home}..${name}`)], [undefined, ['feat: one']]);
      const st = await w.status();
      assert.deepEqual([st.flow.branch, st.flow.asks, st.flow.mr, st.flow.create?.on], [name, false, undefined, true]);
      const m = await w.call('git.request');
      assert.equal(m.ok, true, m.error);
      assert.equal(mrOf(name)?.target_branch, w.home);
      if (w.jira) assert.equal(fake.comments.filter((c) => c.key === w.key && /opened a merge request/.test(c.body)).length, 1);
    });
  });

  describe('one flow: no token in Settings › Git', () => {
    /** the settings with the server's address and no token */
    const noToken = (url: string) => useModels(['mock-coder-strong'], (cfg) => {
      cfg.gitlab = { ...(cfg.gitlab as Record<string, unknown>), url };
      delete (cfg.gitlab as Record<string, unknown>).token;
    });

    for (const place of PLACES) {
      it(`${place}: the push itself opens the merge request, named by the work; Push says that it updates it`, async () => {
        const seen = join(bare, 'said.txt');
        rmSync(seen, { force: true });
        git(bare, 'config', 'receive.advertisePushOptions', 'true');
        await noToken('https://gitlab.local');
        try {
          // GitLab opens it, and says its address
          await withHook('post-receive', `[ "$GIT_PUSH_OPTION_0" = merge_request.create ] || exit 0\ni=0; while [ $i -lt $GIT_PUSH_OPTION_COUNT ]; do eval "printf '%s\\n' \\"\\$GIT_PUSH_OPTION_$i\\""; i=$((i+1)); done > said.txt\necho ""; echo "View merge request for it:"; echo "  https://gitlab.local/team/app/-/merge_requests/77"; echo ""`, async () => {
            const w = await begin(place);
            const name = branch(w, `options-${w.n}`);
            await w.commit('src/one.js', 'feat: one\n\nThe first.', { name });
            await w.commit('two.js', 'feat: two');
            const m = await w.call('git.request');
            assert.equal(m.ok, true, m.error);
            assert.deepEqual([m.mr?.label, m.mr?.url], ['!77', 'https://gitlab.local/team/app/-/merge_requests/77']);
            const options = readFileSync(seen, 'utf8').trim().split('\n');
            assert.deepEqual([options[0], options[1], options[2]], ['merge_request.create', `merge_request.target=${w.home}`, 'merge_request.title=feat: one']);
            assert.match(options[3], /^merge_request\.description=.*- feat: one\\n- feat: two$/, 'its new lines as GitLab reads them');
            assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: two', 'feat: one']);
            assert.deepEqual([m.status.flow.mr?.label, m.status.flow.create?.on, m.status.flow.note], ['!77', false, 'Already has a merge request: Push updates it.']);
            await w.commit('three.js', 'feat: three');
            assert.equal((await w.call('git.push')).ok, true);
            if (w.jira) assert.match(fake.comments.filter((c) => c.key === w.key).map((c) => c.body).join('\n'), /opened a merge request: \[https:\/\/gitlab\.local\/team\/app\/-\/merge_requests\/77\|/);
          });
        } finally {
          git(bare, 'config', '--unset', 'receive.advertisePushOptions');
          await useModels(['mock-coder-strong']);
        }
      });
    }

    // (a clone asks the server it was cloned from: the one of the kit takes options)
    for (const place of PLACES.slice(0, 3)) {
      for (const before of [true, false]) {
        it(`${place}: ${before ? 'pushed before' : 'a server that takes no push options'}: the page that opens it – and Create merge request stays on`, async () => {
          const web = await gitHttpServer(dirname(bare), 'me', 'mine');
          await noToken(web.url);
          try {
            const w = await onWeb(place, web.url);
            const name = branch(w, `page-${w.n}`);
            await w.commit('src/one.js', 'feat: one', { name });
            if (before) assert.equal((await w.call('git.push')).ok, true);
            const m = (await w.call('git.request')) as Awaited<ReturnType<Work['call']>> & { open?: string };
            assert.equal(m.ok, true, m.error);
            assert.ok(onServer(name));
            assert.match(m.text ?? '', new RegExp(`^Pushed ${name} – open its merge request on the server`));
            assert.equal(m.open, `${web.url}/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(name)}&merge_request%5Btarget_branch%5D=${w.home}`);
            if (w.jira) assert.match(fake.comments.filter((c) => c.key === w.key).map((c) => c.body).join('\n'), /pushed the branch; open the merge request here: \[/);
            assert.deepEqual([m.mr, (await w.status()).flow.mr, (await w.status()).flow.create?.on], [undefined, undefined, true]);
          } finally {
            await web.close();
            await useModels(['mock-coder-strong']);
          }
        });
      }
    }
  });

  describe('one flow: where the repository is', () => {
    it('a project with no remote: Commit asks as anywhere, once; Push and Create merge request are off and say why', async () => {
      for (const stay of [true, false]) {
        const w = await begin('project session', (dir) => git(dir, 'remote', 'remove', 'origin'));
        let st = await w.status();
        const none = { push: [false, 'Push'], create: [false, 'Create merge request'], note: 'This repository has no remote: there is nowhere to push to.' };
        assert.deepEqual([buttons(st.flow), st.flow.asks], [none, true]);
        const { ask } = await w.commit('src/one.js', 'feat: one');
        assert.deepEqual([ask?.on, ask?.onlyNew, ask?.stays, ask?.local], [w.home, undefined, undefined, true]);
        const name = stay ? w.home : `feature/lone-${w.n}`;
        const c = await w.commit('src/one.js', 'feat: one', { ...(stay ? { stay } : { name }), on: w.home });
        assert.deepEqual([c.ok, c.status.flow.stay, c.status.flow.branch, (await w.commit('two.js', 'feat: two')).ask], [true, stay ? w.home : undefined, stay ? undefined : name, undefined], c.error);
        st = await w.status();
        assert.deepEqual([st.branch, st.commits[0].subject, st.flow.asks, buttons(st.flow)], [name, 'feat: two', false, none]);
        await assert.rejects(() => w.call('git.push'), /no remote/);
        await assert.rejects(() => w.call('git.request'), /no remote/);
      }
    });

    it('a repository with no commit yet: Commit asks as anywhere, staying is chosen already, and Push puts the branch on the server; given a new one, Change takes the commit back', async () => {
      const server = tmpProject({}, { prefix: 'k-first-' });
      git(server, 'init', '-q', '--bare', '-b', 'main');
      const first = () => begin('project session', (dir) => {
        rmSync(join(dir, '.git'), { recursive: true, force: true });
        git(dir, 'init', '-q', '-b', 'main');
        git(dir, 'remote', 'add', 'origin', server);
      });
      const w = await first();
      const st = await w.status();
      assert.deepEqual([st.empty, st.branch, st.flow.asks, buttons(st.flow)], [true, 'main', true, { push: [false, 'Push'], create: [false, 'Create merge request'], note: 'Commit first, then Push or Create merge request.' }]);
      const { ask } = await w.commit('src/one.js', 'feat: one');
      assert.deepEqual([ask?.on, ask?.stays, ask?.own, ask?.about, ask?.name], ['main', true, undefined, undefined, 'feat/one']);
      const c = await w.commit('src/one.js', 'feat: one', { stay: true, on: 'main' });
      assert.deepEqual([c.ok, c.status.branch, c.status.flow.stay, c.status.flow.asks], [true, 'main', 'main', false], c.error);
      assert.equal((await w.call('git.push')).ok, true);
      assert.deepEqual(subjects('main', server), ['feat: one']);
      const next = await first();
      const here = () => git(next.root, 'branch', '--format=%(refname:short)');
      const name = `feature/first-${next.n}`;
      const n = await next.commit('src/one.js', 'feat: one', { name, on: 'main' });
      assert.deepEqual([n.ok, n.status.branch, n.status.flow.branch, here()], [true, name, name, name], n.error);
      const back = await next.call('git.where', { stay: true, on: 'main' });
      assert.deepEqual([back.ok, back.status.branch, back.status.flow.stay, here(), subjects('main', next.root)], [true, 'main', 'main', 'main', ['feat: one']], back.error);
    });

    it('a project on no branch (an older commit checked out): Commit says so, and nothing is left behind by switching to one', async () => {
      const w = await begin('project session', (dir) => git(dir, 'switch', '-q', '--detach'));
      const off = (push: string, note: string) => ({ push: [false, push], create: [false, 'Create merge request'], note: `No branch is checked out: ${note}` });
      assert.deepEqual(buttons((await w.status()).flow), off('Push', 'switch to one, or make one, in the branch menu.'));
      const c = await w.commit('src/one.js', 'feat: one');
      assert.match(c.text!, /^Committed [0-9a-f]+ – not on a branch yet, and not on the server\.$/);
      assert.deepEqual(buttons(c.status.flow), off('Push 1', 'make one in the branch menu – the commits here go along.'));
      await assert.rejects(() => w.call('git.checkout', { branch: w.home }), /1 commit here is on no branch and would be lost/);
      // (git cannot say whether it is on one – a branch of the server that leads nowhere: not gone from either)
      const broken = join(w.root, '.git/refs/remotes/origin/broken');
      mkdirSync(dirname(broken), { recursive: true });
      writeFileSync(broken, `${'1'.repeat(40)}\n`);
      await assert.rejects(() => w.call('git.checkout', { branch: w.home }), /could not look for commits that are on no branch: bad object/);
      rmSync(broken);
      const name = `kept/${w.n}`;
      const b = await w.call('git.branch', { name });
      assert.deepEqual(buttons(b.status.flow), { push: [true, 'Push 1'], create: [true, 'Create merge request'], note: '' });
      await w.call('git.checkout', { branch: w.home });
      assert.equal(git(w.root, 'log', '--format=%s', `${w.home}..${name}`), 'feat: one');
    });

    for (const place of PLACES.slice(1, 3)) {
      it(`${place}, a repository with no remote: the commits get a branch there, and Finish closes the work with it`, async () => {
        const w = await begin(place, (dir) => git(dir, 'remote', 'remove', 'origin'));
        const { ask } = await w.commit('src/one.js', 'feat: one');
        // (from a work tree the commits would get to that branch by a push only)
        assert.deepEqual([ask?.local, ask?.on, ask?.onlyNew], [true, w.home, w.own ? 'the repository has no remote to push to' : undefined]);
        if (w.own) await assert.rejects(() => w.commit('src/one.js', 'feat: one', { stay: true }), /the repository has no remote to push to – give the work a branch of its own/);
        const c = await w.commit('src/one.js', 'feat: one', { name: 'mine/lone' });
        assert.equal(c.ok, true, c.error);
        assert.deepEqual([c.status.flow.push.on, c.status.flow.create?.on, c.status.flow.note, c.status.flow.finish?.on], [false, false, 'This repository has no remote: there is nowhere to push to.', true]);
        await svc.call('jira.finish', { key: w.key });
        assert.deepEqual(fake.comments.filter((x) => x.key === w.key).map((x) => x.body), [`Kurultay committed the work on the branch {{mine/lone}} (from {{${w.home}}}) in a local folder that has no remote; it is not pushed.\nChanged files: {{src/one.js}}`]);
        assert.equal(git(w.root, 'log', '-1', '--format=%s', 'mine/lone'), 'feat: one');
      });
    }

    it('In project, a repository with no remote: the commits can stay on the folder\'s branch, and Finish says that they are there', async () => {
      const w = await begin('In project', (dir) => git(dir, 'remote', 'remove', 'origin'));
      const c = await w.commit('src/one.js', 'feat: one', { stay: true });
      assert.deepEqual([c.ok, c.status.branch, c.status.flow.asks, c.status.flow.push.on], [true, w.home, false, false], c.error);
      await svc.call('jira.finish', { key: w.key });
      assert.deepEqual(fake.comments.filter((x) => x.key === w.key).map((x) => x.body), [`Kurultay committed the work on the branch {{${w.home}}} in a local folder that has no remote; it is not pushed.\nChanged files: {{src/one.js}}`]);
      const { row } = await view(w.key!);
      assert.deepEqual([row.state, row.detail], ['done', `${w.home} (local, not pushed)`]);
    });

    it('on another server than the one of Settings › Git: Push goes there, Create merge request is off and names both', async () => {
      const web = await gitHttpServer(dirname(bare), 'me', 'mine');
      try {
        for (const place of PLACES.slice(0, 3)) {
          const w = await onWeb(place, web.url.replace('127.0.0.1', 'localhost'));
          const name = branch(w, `other-${w.n}`);
          const c = await w.commit('src/one.js', 'feat: one', { name });
          assert.equal(c.ok, true, `${place}: ${c.error}`);
          assert.deepEqual([c.status.flow.push.on, c.status.flow.create?.on], [true, false], place);
          assert.match(c.status.flow.note, /^This repository is on localhost, not on the server of Settings › Git \(127\.0\.0\.1\): open its merge request there\.$/, place);
          await assert.rejects(() => w.call('git.request'), /is on localhost/, place);
          const p = await w.call('git.push');
          assert.equal(p.ok, true, `${place}: ${p.error}`);
          assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: one'], place);
          assert.equal(mrOf(name), undefined);
        }
      } finally {
        await web.close();
      }
    });
  });

  describe('one flow: the merge request of a project session', () => {
    for (const end of ['merged', 'closed'] as const) {
      it(`${end} on the server: the panel hears of it, and the next commits may get one of their own`, async () => {
        const w = await begin('project session');
        const name = `feature/${end}-${w.n}`;
        await w.commit('src/one.js', 'feat: one', { name });
        assert.equal((await w.call('git.request')).ok, true);
        fake.review[end].add(iidOf(name));
        const was = (await session(w.session)).updatedAt;
        await restartApp();
        const st = await until(async () => {
          const x = await w.status();
          return x.flow.mr ? undefined : x;
        }, 20_000, 'the merge request gone from the panel');
        // (a new work from here on: its branch is asked, and the session stands where it stood in the list)
        assert.deepEqual([st.branch, st.flow.asks, st.flow.create?.on], [name, true, true]);
        assert.equal((await session(w.session)).updatedAt, was);
        const { ask } = await w.commit('two.js', 'feat: two');
        assert.deepEqual([ask?.on, ask?.stays, ask?.onMr], [name, true, undefined]);
        const next = `feature/next-${w.n}`;
        const c = await w.commit('two.js', 'feat: two', { name: next, on: name });
        assert.deepEqual([c.ok, c.status.flow.branch, c.status.flow.into, c.status.flow.asks], [true, next, w.home, false], c.error);
        const m = await w.call('git.request');
        assert.deepEqual([m.ok, mrOf(next)?.target_branch, tip(name)], [true, w.home, tip(`${next}~1`)], m.error);
      });
    }
  });

  describe('one flow: a merge request somebody opened on the server', () => {
    everywhere('from the work\'s branch: known from the Review list – Create merge request is off, Push updates it', async (w) => {
      const name = branch(w, `theirs-${w.n}`);
      await w.commit('src/one.js', 'feat: one', { name });
      assert.equal((await w.call('git.push')).ok, true);
      // (the list names the repository by its path on the server)
      git(w.root, 'config', `url.${pathToFileURL(bare).href}.pushInsteadOf`, `${fake.url}/team/app.git`);
      git(w.root, 'remote', 'set-url', 'origin', `${fake.url}/team/app.git`);
      assert.equal((await w.status()).flow.create?.on, true);
      fake.mrs.push({ source_branch: name, target_branch: w.home, title: 'Theirs', description: '' });
      await svc.call('reviews.list', { refresh: true });
      const c = await w.commit('two.js', 'feat: two');
      assert.deepEqual([c.status.flow.mr?.label, buttons(c.status.flow)], [`!${iidOf(name)}`, { push: [true, 'Push 1'], create: [false, 'Create merge request'], note: 'Already has a merge request: Push updates it.' }]);
      await assert.rejects(() => w.call('git.request'), /there is a merge request already/);
      assert.equal((await w.call('git.push')).ok, true);
      assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: two', 'feat: one']);
    });
  });

  describe('one flow: a Jira issue\'s merge request ends', () => {
    for (const place of PLACES.slice(1)) {
      it(`${place}: closed without a merge: the work can be taken up again, and Create merge request is on again`, async () => {
        const w = await begin(place);
        const name = branch(w, 'x');
        await w.commit('src/one.js', 'feat: one', { name });
        assert.equal((await w.call('git.request')).ok, true);
        fake.review.closed.add(iidOf(name));
        await svc.call('jira.list', { refresh: true });
        await until(async () => ((await w.status()).flow.mr ? undefined : true), 20_000, 'the merge request gone from the panel').catch(async (e) => {
          throw new Error(`${(e as Error).message}: ${JSON.stringify((await view(w.key!)).row)} ${JSON.stringify((await w.status()).flow)}`);
        });
        assert.ok(existsSync(w.root));
        assert.equal((await w.status()).flow.create?.on, true);
      });
    }
  });
}
