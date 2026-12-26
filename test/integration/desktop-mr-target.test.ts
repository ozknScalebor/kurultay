import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import type { LocalProject } from '../../src/desktop/local-review.js';
import { bare, fake, git, home, repoUrl, restartApp, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { begin, iidOf, type Work } from './flow-kit.js';
import { agent, earlier, next, ok, run } from './jira-branch-kit.js';

/**
 * Where an open merge request goes is said by the merge request: not by the branch the work was made from, nor by the
 * one a new work would go into. Before the server said it, the panel says that it is open and names no branch.
 */

useJiraKit();

/** the repository named by its path on the server, as the Review list has it – its files are where they were */
function byPath(root: string): void {
  git(root, 'config', `url.${pathToFileURL(bare).href}.pushInsteadOf`, `${fake.url}/team/app.git`);
  git(root, 'remote', 'set-url', 'origin', `${fake.url}/team/app.git`);
}
const flow = async (w: Work) => {
  const { mr, into } = (await w.status()).flow;
  return [mr?.label, into];
};
const label = (branch: string) => `!${iidOf(branch)}`;
/** what an issue's screen says of its branch and its merge request */
const said = async (w: Work) => {
  const { details } = await view(w.key!);
  return ['Branch', 'Merge req.'].map((k) => details.find((d) => d.k === k)?.v);
};
/** the branch of an issue on the server, with no merge request */
async function pushed(): Promise<{ w: Work; name: string }> {
  const w = await begin('In project');
  const name = `kurultay/${w.key}`;
  await w.commit('src/one.js', 'feat: one', { name });
  assert.equal((await w.call('git.push')).ok, true);
  byPath(w.root);
  // (the address of a folder's server is kept for a while)
  await restartApp();
  return { w, name };
}

describe('the target of an open merge request', () => {
  it('a project session: the one of a merge request somebody opened into another branch, not the one the branch was made from', async () => {
    const w = await begin('project session');
    const name = `feature/theirs-${w.n}`;
    await w.commit('src/one.js', 'feat: one', { name });
    assert.equal((await w.call('git.push')).ok, true);
    byPath(w.root);
    assert.deepEqual(await flow(w), [undefined, 'dev'], 'no merge request yet: where it would go');
    fake.mrs.push({ source_branch: name, target_branch: 'main', title: 'Theirs', description: '' });
    await svc.call('reviews.list', { refresh: true });
    assert.deepEqual(await flow(w), [label(name), 'main']);
    await assert.rejects(() => w.call('git.where', { name, into: 'dev' }), new RegExp(`${label(name)} is open already: ${name} goes into main$`));
  });

  it('a project session: one opened here whose target was changed on the server since', async () => {
    const w = await begin('project session');
    const name = `feature/moved-${w.n}`;
    await w.commit('src/one.js', 'feat: one', { name });
    assert.equal((await w.call('git.request')).ok, true);
    assert.deepEqual(await flow(w), [label(name), 'dev']);
    fake.mrs[iidOf(name) - 1]!.target_branch = 'main';
    await svc.call('reviews.list', { refresh: true });
    assert.deepEqual(await flow(w), [label(name), 'main']);
  });

  it('a Jira issue run again from another branch: its merge request goes where it went, in the panel and on the issue\'s screen', async () => {
    const w = await begin('In project');
    const name = `kurultay/${w.key}`;
    await w.commit('src/one.js', 'feat: one', { name });
    assert.equal((await w.call('git.request')).ok, true);
    assert.deepEqual(await flow(w), [label(name), w.home]);
    // the state of a later run, as it is kept while it works: started from another branch
    const file = join(home, 'jira-state.json');
    const all = JSON.parse(readFileSync(file, 'utf8')) as { issues: Record<string, { target?: string; localTarget?: string; mrInto?: string }> };
    const is = all.issues[w.key!]!;
    Object.assign(is, { target: 'feature/other', localTarget: 'feature/other' });
    writeFileSync(file, JSON.stringify(all));
    const branch = async () => (await view(w.key!)).details.find((d) => d.k === 'Branch')?.v;
    assert.deepEqual([await flow(w), await branch()], [[label(name), w.home], `${name} → ${w.home}`]);
    // kept by v0.6.1, which did not write it down – and the server not asked yet: nothing is claimed
    is.mrInto = undefined;
    writeFileSync(file, JSON.stringify(all));
    fake.hook.route = async (method, url) => (method === 'GET' && url.startsWith('/api/v4/merge_requests?') ? { status: 503, json: {} } : undefined);
    try {
      await restartApp();
      assert.deepEqual([await flow(w), await branch()], [[label(name), undefined], name]);
    } finally {
      fake.hook.route = undefined;
    }
    await svc.call('reviews.list', { refresh: true });
    assert.deepEqual([await flow(w), await branch()], [[label(name), w.home], `${name} → ${w.home}`]);
  });

  it('a Jira issue whose branch has one that Kurultay did not open: the issue\'s screen says so, and where it goes: the work updates it', async () => {
    const { w, name } = await pushed();
    assert.deepEqual(await said(w), [`${name} → ${w.home}`, 'after build & tests']);
    // (also one into another branch than the work would go to)
    const theirs = { source_branch: name, target_branch: 'main', title: 'Theirs', description: '' };
    fake.mrs.push(theirs);
    await svc.call('reviews.list', { refresh: true });
    assert.deepEqual(await said(w), [`${name} → main`, `${label(name)} is open – updated after build & tests`]);
    theirs.target_branch = w.home;
    await svc.call('reviews.list', { refresh: true });
    assert.deepEqual(await said(w), [`${name} → ${w.home}`, `${label(name)} is open – updated after build & tests`]);
  });

  it('two of one branch: the one with the work\'s target is meant – on the screen, in the panel, in Run\'s window, in a local review; the list that is being read when the screen asks is heard of', async () => {
    const { w, name } = await pushed();
    for (const target_branch of ['main', w.home]) fake.mrs.push({ source_branch: name, target_branch, title: `Into ${target_branch}`, description: '' });
    const [first, own] = [label(name), `!${iidOf(name) + 1}`];
    let answer!: () => void;
    const held = new Promise<void>((r) => (answer = r));
    fake.hook.route = async (method, url) => void (method === 'GET' && url.startsWith('/api/v4/merge_requests?') && (await held));
    try {
      const list = svc.call('reviews.list');
      assert.deepEqual(await said(w), [`${name} → ${w.home}`, 'after build & tests'], 'the server has not said it yet');
      await new Promise((r) => setTimeout(r, 1000));
      const told = new Promise((r) => svc.on('change', (c: { topic: string }) => c.topic === 'jira' && r(true)));
      answer();
      await list;
      assert.equal(await Promise.race([told, new Promise((r) => setTimeout(r, 3000, 'nothing'))]), true);
    } finally {
      answer();
      fake.hook.route = undefined;
    }
    assert.deepEqual(await said(w), [`${name} → ${w.home}`, `${own} is open – updated after build & tests`]);
    assert.deepEqual(await flow(w), [own, w.home]);
    assert.equal(((await svc.call('local.get', { root: w.root })) as { project: LocalProject }).project.target, `origin/${w.home}`);
    const asked = async (source: Record<string, unknown>) => ((await svc.call('jira.request', { key: w.key, source })) as { mr?: { label: string; into: string } }).mr;
    const git_ = (target: string) => ({ kind: 'git', repo: `${fake.url}/team/app.git`, target });
    assert.deepEqual([await asked({ kind: 'local', dir: w.root }), await asked(git_(w.home)), await asked(git_('main')), await asked(git_('dev')), await asked({ ...git_('dev'), repo: `${fake.url}/team/other.git` })], [
      { label: own, into: w.home, known: false }, { label: own, into: w.home, known: false }, { label: first, into: 'main', known: false }, { label: first, into: 'main', known: false }, undefined,
    ]);
  });

  it('Auto pushed to one that Kurultay has reviewed: it is changed since the review at once, not only when the list is read again', async () => {
    const w = next();
    earlier(w);
    const iid = iidOf(w.branch);
    await svc.call('reviews.list', { refresh: true });
    const items = async () => ((await svc.call('reviews.list')) as { items: Array<{ id: string; iid: number; sha: string; group: string }> }).items.find((m) => m.iid === iid)!;
    const { id, sha } = await items();
    const at = new Date().toISOString();
    mkdirSync(join(home, 'reviews', 'state'), { recursive: true });
    writeFileSync(join(home, 'reviews', 'state', `${id.replace(/[^A-Za-z0-9._-]/g, '_')}.json`), JSON.stringify({ id, projectId: id.split('!')[0], iid, project: 'team/app', title: 'earlier', webUrl: '', status: 'published', mode: 'manual', startedAt: at, endedAt: at, sha, languages: [], skills: [], files: 1, added: 1, removed: 0, findings: [], summaryPublished: true }));
    assert.equal((await items()).group, 'reviewed');
    agent(w.key, ['src/more.js', 'export const more = 1;\n']);
    ok(await run(w.key, { kind: 'git', repo: repoUrl(), target: 'dev' }));
    assert.equal((await items()).group, 'changed');
  });

  it('a local review of the branch compares with it first', async () => {
    const w = await begin('project session');
    const name = `feature/base-${w.n}`;
    await w.commit('src/one.js', 'feat: one', { name });
    assert.equal((await w.call('git.push')).ok, true);
    byPath(w.root);
    const project = async () => ((await svc.call('local.get', { root: w.root })) as { project: LocalProject & { from?: unknown } }).project;
    const first = await project();
    assert.deepEqual([first.branch, first.target, first.from], [name, 'origin/dev', undefined]);
    fake.mrs.push({ source_branch: name, target_branch: 'main', title: 'Theirs', description: '' });
    await svc.call('reviews.list', { refresh: true });
    assert.equal((await until(async () => ((await project()).target === 'origin/dev' ? undefined : project()), 20_000, 'the target of the merge request')).target, 'origin/main');
  });
});
