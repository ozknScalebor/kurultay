import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import { desktopAgentKit, git, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';
import { tmpProject } from '../helpers.js';
import type { PanelAnswer, PanelStatus } from '../jira-modes-kit.js';
import { PLACES, type Place } from './flow-kit.js';
import { fakeServers } from './jira-fixtures.js';

/**
 * The one flow (flow-kit.ts) with Azure DevOps Server as the git server, behind its token over HTTPS: the same buttons
 * in the same four places, in the server's own words – pull request.
 */

type Answer = PanelAnswer & { open?: string };
const ISSUES = PLACES.slice(1).map((_, i) => ({ key: `AZ-${i + 1}`, summary: `Work of AZ-${i + 1}`, description: '@kurultay Write src/one.js.' }));

describe('one flow: Azure DevOps Server', () => {
  let kit: DesktopAgentKit;
  let host: FakeHost;
  let jira: Awaited<ReturnType<typeof fakeServers>>;
  let svc: DesktopService;
  let n = 0;
  const call = <T>(method: string, p: Record<string, unknown> = {}) => svc.call(method, p) as Promise<T>;
  const set = (token = host.token) => call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: jira.url, token: 'jira-pat', username: '', mention: '' }, ...host.access(token) } });
  const tip = (b: string) => host.git(['rev-parse', `refs/heads/${b}`], host.bare);
  const prOf = (b: string) => host.az!.prs.find((p) => p.branch === b);
  const ended = (sid: string) => kit.ended(svc, sid);

  /** the agent wrote src/one.js in one of the places; nothing is committed */
  async function begin(place: Place) {
    const no = ++n;
    const key = place === 'project session' ? undefined : `AZ-${PLACES.indexOf(place)}`;
    kit.script = ({ user, step }) => (user.includes(key ? `${key}: Work` : 'Write one') ? [write('src/one.js', 'export const ONE = 1;\n')][step] ?? say('Written.') : undefined);
    const mine = join(tmpProject({}, { prefix: 'k-flow-az-' }), 'app');
    if (place !== 'git clone') {
      mkdirSync(mine, { recursive: true });
      git(mine, 'clone', '-q', host.bare, '.');
      git(mine, 'remote', 'set-url', 'origin', host.repoUrl);
      await call('projects.add', { path: mine });
    }
    let sid: string;
    if (key) {
      const source = place === 'git clone' ? { kind: 'git', repo: host.repoUrl, target: 'main' } : { kind: 'local', dir: mine, ...(place === 'In project' ? { inPlace: true } : {}) };
      await call('jira.run', { key, source, mode: 'manual' });
      sid = await until(async () => (await call<{ session?: string }>('jira.issue', { key })).session, 60_000, `${key}'s conversation`);
    } else sid = (await call<{ id: string }>('sessions.start', { project: mine, text: 'Write one' })).id;
    const root = (await ended(sid)).project;
    git(root, 'config', 'user.name', 'Dev');
    git(root, 'config', 'user.email', 'dev@example.com');
    const who = { project: root, session: sid, ...(key ? { issue: key } : {}) };
    const act = (method: string, p: Record<string, unknown> = {}) => call<Answer>(method, { ...who, ...p });
    return {
      key, root, name: `mine/az-${no}`, act,
      status: () => call<PanelStatus>('git.status', who),
      commit: async (file: string, message: string, pick: Record<string, unknown> = {}) => {
        if (file !== 'src/one.js') writeFileSync(join(root, file), `// ${message}\n`);
        await act('git.stage', { paths: [file] });
        return act('git.commit', { message, ...pick });
      },
    };
  }

  before(async () => {
    kit = await desktopAgentKit('k-flow-azure');
    host = await fakeHost('azure', { files: { 'README.md': '# app\n' } });
    jira = await fakeServers(ISSUES);
    svc = kit.service({ requestLookMs: 0 });
    await set();
    await call('jira.list', { refresh: true });
  });
  after(async () => {
    await kit.close();
    await host.close();
  });

  for (const place of PLACES) {
    it(`${place}: asked once at the first Commit; Create pull request pushes and opens it; then it is off, and Push updates it`, async () => {
      const w = await begin(place);
      const f = (await w.status()).flow;
      assert.deepEqual([f.push.on, f.create, f.note], [false, { on: false, text: 'Create pull request', title: 'Commit first, then Push or Create pull request.' }, 'Commit first, then Push or Create pull request.']);
      const q = await w.commit('src/one.js', 'feat: one\n\nThe first.');
      assert.deepEqual([q.ok, q.ask?.title, q.ask?.on], [false, 'Commit 1 file: on which branch?', 'main']);
      assert.equal((await w.act('git.commit', { message: 'feat: one\n\nThe first.', name: w.name })).ok, true);
      writeFileSync(join(w.root, 'half.js'), '// not committed\n');
      const r = await w.act('git.request');
      assert.equal(r.ok, true, r.error);
      const pr = prOf(w.name)!;
      assert.deepEqual([pr.title, pr.target, pr.sha, pr.status], ['feat: one', 'main', tip(w.name), 'active']);
      assert.match(pr.description!, w.key ? new RegExp(`${w.key}`) : /^The first\.$/);
      assert.deepEqual([r.mr?.label, r.mr?.url], [`!${pr.id}`, host.webUrl(pr.id)]);
      assert.throws(() => host.git(['show', `refs/heads/${w.name}:half.js`], host.bare), 'what is not committed stays');
      const after = (await w.status()).flow;
      assert.deepEqual([after.create?.on, after.push.on, after.note], [false, false, 'Already has a pull request: Push updates it.']);
      assert.equal((await w.commit('two.js', 'feat: two')).ok, true, 'nothing is asked again');
      assert.equal((await w.status()).flow.push.title, `Push 1 commit to ${w.name}: !${pr.id} is updated`);
      const p = await w.act('git.push');
      assert.equal(p.ok, true, p.error);
      assert.deepEqual([host.git(['log', '-1', '--format=%s', w.name], host.bare), prOf(w.name)!.sha, host.az!.prs.filter((x) => x.branch === w.name).length], ['feat: two', tip(w.name), 1]);
      if (!w.key) return;
      const said = () => jira.comments(w.key!).join('\n');
      assert.match(said(), new RegExp(`Kurultay opened a pull request: \\[${host.webUrl(pr.id).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\|`));
      await call('jira.finish', { key: w.key });
      assert.match(said(), /\nKurultay updated the pull request with 1 commit: \[http\S+\]\nChanged files: \{\{two\.js\}\}$/);
    });
  }

  it('the server refuses to open it: its reason is said, the commits are there; opened by somebody meanwhile: that one is taken; completed on the server: the next commits may get one of their own', async () => {
    const w = await begin('project session');
    await w.commit('src/one.js', 'feat: one', { name: w.name });
    host.az!.fail = (m, p) => (m === 'POST' && /\/pullrequests$/i.test(p) ? 403 : undefined);
    try {
      await assert.rejects(() => w.act('git.request'), /could not open the pull request: .*403/);
    } finally {
      host.az!.fail = undefined;
    }
    assert.equal(tip(w.name), git(w.root, 'rev-parse', 'HEAD').trim());
    assert.deepEqual([(await w.status()).flow.create?.on, (await w.status()).flow.push.on], [true, false]);
    // (the list of Review does not know of it yet: the server says that there is one)
    host.az!.open({ id: 90, title: 'By hand', author: 'CORP\\ali', branch: w.name });
    const r = await w.act('git.request');
    assert.deepEqual([r.ok, r.text, r.mr?.label], [true, '!90 was open already: it has your commits now.', '!90']);
    assert.equal(host.az!.prs.filter((x) => x.branch === w.name).length, 1);
    prOf(w.name)!.status = 'completed';
    await w.commit('two.js', 'feat: two');
    await until(async () => ((await w.status()).flow.create?.on ? true : undefined), 20_000, 'the panel hears that it was completed');
    // (a new work from here on: asked again, staying is chosen already)
    const { ask } = await w.act('git.request');
    assert.deepEqual([ask?.for, ask?.on, ask?.stays, ask?.onMr], ['create', w.name, true, undefined]);
    assert.equal((await w.act('git.request', { stay: true, on: w.name })).ok, true);
    assert.deepEqual(host.az!.prs.filter((x) => x.branch === w.name).map((x) => x.status), ['completed', 'active']);
  });

  it('a server that offers Windows sign-in (Negotiate, NTLM) and not Basic, as IIS does: Commit, Push and Create pull request go through with the token', async () => {
    host.az!.challenge = ['Negotiate', 'NTLM'];
    try {
      const w = await begin('project session');
      await w.commit('src/one.js', 'feat: one', { name: w.name });
      const p = await w.act('git.push');
      assert.equal(p.ok, true, p.error);
      const r = await w.act('git.request');
      assert.equal(r.ok, true, r.error);
      assert.equal(prOf(w.name)?.sha, tip(w.name));
    } finally {
      host.az!.challenge = undefined;
    }
  });

  it('a push the server\'s policy refuses: its reason is said, and nothing else', async () => {
    const w = await begin('project session');
    await w.commit('src/one.js', 'feat: one', { name: w.name });
    host.az!.refusePush = 'TF402455: Pushes to this branch are not permitted; you must use a pull request to update this branch.';
    try {
      const p = await w.act('git.push');
      assert.deepEqual([p.ok, p.error], [false, host.az!.refusePush]);
    } finally {
      host.az!.refusePush = undefined;
    }
  });

  it('a repository in another collection of the server: the account is one of the whole server, its pull request is not opened in the one of the settings', async () => {
    const w = await begin('project session');
    git(w.root, 'remote', 'set-url', 'origin', host.repoUrl.replace('/Coll/', '/Other/'));
    await w.commit('src/one.js', 'feat: one', { name: w.name });
    const { create } = (await w.status()).flow;
    assert.deepEqual([create?.on, create?.title], [false, `This repository is on ${host.url.replace('http://', '').replace('/Coll', '/Other')}, not on the server of Settings › Git (${host.url.replace('http://', '')}): open its pull request there.`]);
    // (the stand-in has one collection only: what it is asked for is not there)
    const p = await w.act('git.push');
    assert.deepEqual([p.ok, p.auth], [false, undefined], p.error);
  });

  it('no token in Settings › Git: the panel asks for the sign-in, and the page that opens the pull request comes up – each time, until it is known', async () => {
    // (its session compared the branch with the server's, signed in to with the token: taken out of the settings, it is not used any more)
    const w = await begin('project session');
    await set('');
    try {
      await w.commit('src/one.js', 'feat: one', { name: w.name });
      const ask = await w.act('git.request');
      assert.deepEqual([ask.ok, ask.auth, ask.host], [false, 'https', '127.0.0.1']);
      const page = `${host.url}/Proj/_git/app/pullrequestcreate?sourceRef=${encodeURIComponent(w.name)}&targetRef=main`;
      const r = await w.act('git.request', { user: 'me', pass: host.token });
      assert.deepEqual([r.ok, r.text, r.open], [true, `Pushed ${w.name} – open its pull request on the server.`, page]);
      assert.equal(tip(w.name), git(w.root, 'rev-parse', 'HEAD').trim());
      assert.equal((await w.status()).flow.create?.on, true);
      assert.equal((await w.act('git.request')).open, page, 'the sign-in is kept');
    } finally {
      await set();
    }
  });
});
