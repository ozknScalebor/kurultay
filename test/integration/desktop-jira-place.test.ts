import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import type { IssueChoice } from '../../src/integrations/jira-worker.js';
import { gitHttpServer } from '../git-http-server.js';
import { HOLDS, pausedQueue } from '../helpers.js';
import { bare, ctl, fake, git, home, idle, issue, lines, list, localProject, prompts, repoUrl, restartApp, svc, until, useJiraKit, view } from '../jira-modes-kit.js';

/**
 * Where the work of an issue is done: chosen in the window of Run and Queue, for every issue – what its description says
 * of a repository and a branch is not read. A work that was handed over by its description (an earlier version, the
 * command line) keeps the place it has. And the pipeline of its merge request, which is followed without a press.
 */

useJiraKit();

type State = { issues: Record<string, Record<string, unknown>>; choices?: Record<string, IssueChoice> };
type Queue = { paused: boolean; items: Array<{ key: string; detail?: string }>; history: Array<{ key: string; status: string; error?: string }> };
const file = () => join(home, 'jira-state.json');
const state = (): State => (existsSync(file()) ? (JSON.parse(readFileSync(file(), 'utf8')) as State) : { issues: {} });
const edit = (change: (s: State) => void) => {
  const s = state();
  change(s);
  writeFileSync(file(), JSON.stringify(s));
};
const row = async (key: string) => (await list()).issues.find((i) => i.key === key)!;
const elsewhere = '@kurultay{repo:https://gitlab.local/else/where.git,target_branch:nowhere}';
const named = (target = 'dev') => `@kurultay{repo:${repoUrl()},target_branch:${target}}`;
const write = (path: string) => ({ content: '', toolCall: { name: 'write_file', args: { path, content: `// ${path}\n` } } });
const where = () => ({ kind: 'git', repo: repoUrl(), target: 'dev' });

describe('Jira: the place of the work is chosen in the window, not read from the description', () => {
  it('an issue whose description names a repository and a branch: neither Run nor Queue takes it without a place; the window starts from what the settings or the last work say; it is done where the window says', async () => {
    fake.issues.push(issue('ABC-300', 'Add a bell', `Write a bell. ${elsewhere}`));
    const l = await list(true);
    const r = l.issues.find((i) => i.key === 'ABC-300')!;
    assert.deepEqual([r.state, r.detail, r.project], ['assigned', 'assigned to you – Run hands it to Kurultay and asks where the work is done', 'ABC']);
    for (const call of ['jira.run', 'jira.queue.add']) await assert.rejects(() => svc.call(call, { key: 'ABC-300' }), /^Error: choose where the work on ABC-300 is done/);
    await assert.rejects(() => svc.call('jira.queue.add', { key: 'ABC-300', note: 'first' }), /choose where the work/);
    assert.deepEqual(((await svc.call('goals.list')) as { goals: unknown[] }).goals, [], 'no note of a refused hand-over');
    assert.deepEqual(((await svc.call('jira.queue')) as Queue).items, []);
    assert.equal((await list()).busy, false);
    const place = (await svc.call('jira.place', { key: 'ABC-300' })) as Record<string, unknown>;
    assert.deepEqual([place.choice, place.configured, place.sibling, 'fromIssue' in place], [undefined, undefined, undefined, false]);
    assert.deepEqual((await view('ABC-300')).details.find((d) => d.k === 'Project')?.v, 'chosen when you press Run');
    // the queue, with the window's place and a first note
    ctl.script = (user, step) => (/ABC-300/.test(user) && step === 0 ? write('src/bell.js') : undefined);
    await svc.call('jira.queue.add', { key: 'ABC-300', source: where(), note: 'Ring twice' });
    await until(async () => ((await svc.call('jira.queue')) as Queue).history.some((x) => x.key === 'ABC-300'), 120_000, 'the queued issue');
    assert.equal((await row('ABC-300')).state, 'mr', lines((await view('ABC-300')).log).join('\n'));
    assert.equal(fake.mrs.at(-1)!.target_branch, 'dev');
    assert.match(prompts.find((p) => /ABC-300/.test(p))!, /Ring twice/, 'its first note came with it');
    assert.ok(!lines((await view('ABC-300')).log).some((x) => /else\/where|nowhere/.test(x)));
  });

  it('the settings name a repository for the Jira project (jira.repos): the window starts with it – Run still asks', async () => {
    fake.issues.push({ ...issue('XYZ-1', 'Elsewhere', 'x'), fields: { ...issue('XYZ-1', 'Elsewhere', 'x').fields, project: { key: 'XYZ' } } });
    assert.deepEqual(((await svc.call('settings.save', { values: { 'jira.repos': '{"XYZ": "https://gitlab.local/team/other.git"}' } })) as { problems: string[] }).problems, []);
    await list(true);
    const place = (await svc.call('jira.place', { key: 'XYZ-1' })) as Record<string, unknown>;
    assert.deepEqual([place.choice, place.configured], [undefined, 'https://gitlab.local/team/other.git']);
    await assert.rejects(() => svc.call('jira.run', { key: 'XYZ-1' }), /choose where the work on XYZ-1 is done/);
  });
});

describe('Jira: a work that an earlier version took from its description keeps its place', () => {
  it('its place is kept with the first look, once: its work tree is found and cleaned, also after the description names another; one never handed over gets none; a kept one stays as it is', async () => {
    fake.issues.push(issue('ABC-310', 'Add a door', `Write a door. ${named()}`));
    await list(true);
    ctl.script = (user, step) => (/ABC-310/.test(user) && step === 0 ? write('src/door.js') : undefined);
    await svc.call('jira.run', { key: 'ABC-310', source: where(), mode: 'auto' });
    await idle();
    assert.equal((await row('ABC-310')).state, 'mr', lines((await view('ABC-310')).log).join('\n'));
    const tree = ((await view('ABC-310')).local as { tree: string }).tree;
    assert.ok(existsSync(tree));
    const local = localProject(bare);
    const at = '2026-12-01T10:00:00.000Z';
    const mine: IssueChoice = { source: { kind: 'local', dir: local }, mode: 'manual', at };
    for (const [k, d] of [['ABC-311', named('main')], ['ABC-312', named()], ['ABC-313', named()], ['ABC-314', named()], ['ABC-315', 'nothing']]) fake.issues.push(issue(k, 'Older', d));
    // (as an earlier version left it: no place kept)
    await restartApp(() => edit((s) => {
      delete s.choices!['ABC-310'];
      const old = { hash: 'x', at, own: [] };
      s.issues['ABC-311'] = { ...old, status: 'failed', error: 'boom' }; // its description as Jira has it; it names main
      s.issues['ABC-312'] = { ...old, status: 'merge-request', mr: 'https://gitlab.local/team/app/-/merge_requests/70', mrRef: { repo: 'https://gitlab.local/team/third.git', iid: 70 }, target: 'release' };
      s.issues['ABC-313'] = { ...old, status: 'no-repo' };
      s.issues['ABC-315'] = { ...old, status: 'merge-request', mr: 'https://gitlab.local/team/app/-/merge_requests/71' };
      s.issues['ABC-316'] = { ...old, status: 'failed', description: named() };
      s.choices!['ABC-316'] = mine;
    }));
    // what the work itself says is kept at once; for the rest Jira is asked first
    assert.deepEqual(state().choices!['ABC-310'].source, { kind: 'git', repo: repoUrl(), target: 'dev' });
    assert.deepEqual([state().choices!['ABC-311'], state().choices!['ABC-315']], [undefined, undefined]);
    await list(true);
    const kept = state().choices!;
    assert.deepEqual(kept['ABC-311'], { source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'auto', said: true, at });
    assert.deepEqual(kept['ABC-312']!.source, { kind: 'git', repo: 'https://gitlab.local/team/third.git', target: 'release' }, 'where its merge request is, not what the description says');
    assert.deepEqual(kept['ABC-315']!.source, { kind: 'git', repo: 'https://gitlab.local/team/app', target: '' }, 'the address of its merge request is all that is known');
    assert.deepEqual([kept['ABC-313'], kept['ABC-314']], [undefined, undefined], 'never worked on: Run asks');
    assert.deepEqual(kept['ABC-316'], mine);
    // the description names another repository now: the work is where it was
    fake.issues.find((i) => i.key === 'ABC-310')!.fields.description = `Write a door. ${elsewhere}`;
    await list(true);
    const v = await view('ABC-310');
    assert.deepEqual([v.source?.repo, (v.local as { tree?: string })?.tree], [repoUrl(), tree]);
    assert.deepEqual(state().choices!['ABC-310'].source, { kind: 'git', repo: repoUrl(), target: 'dev' });
    await svc.call('jira.clean', { key: 'ABC-310' });
    assert.ok(!existsSync(tree), 'Clean finds its work tree');
    // the command line did it anew where the issue says now: the app follows it – not once the person chose the place themselves
    edit((s) => {
      for (const k of ['ABC-311', 'ABC-316']) Object.assign(s.issues[k]!, { status: 'merge-request', mr: 'https://gitlab.local/team/app/-/merge_requests/72', mrRef: { repo: 'https://gitlab.local/team/third.git', iid: 72 }, target: 'dev' });
    });
    await list(true);
    assert.deepEqual(state().choices!['ABC-311']!.source, { kind: 'git', repo: 'https://gitlab.local/team/third.git', target: 'dev' });
    // (its merge request is of the place before still: the work there has none yet)
    edit((s) => void Object.assign(s.issues['ABC-311']!, { status: 'failed', error: 'boom', repo: 'https://gitlab.local/team/fourth.git', target: 'next' }));
    await list(true);
    assert.deepEqual(state().choices!['ABC-311']!.source, { kind: 'git', repo: 'https://gitlab.local/team/fourth.git', target: 'next' });
    assert.deepEqual(state().choices!['ABC-316'], mine);
    pausedQueue(home);
    await svc.call('jira.queue.add', { key: 'ABC-311', source: where() });
    await svc.call('jira.queue.remove', { key: HOLDS });
    assert.deepEqual([state().choices!['ABC-311']!.source, state().choices!['ABC-311']!.said], [where(), undefined]);
    assert.equal(((await view('ABC-311')) as unknown as { row: { queued?: number } }).row.queued, 1, 'its own page says that it is in the queue');
    await svc.call('jira.queue.remove', { key: 'ABC-311' });
  });

  it('an address the person typed: only their own server is asked for its branches – what Kurultay signs in with there is not sent to another', async () => {
    const path = join(home, 'config.json');
    const before = readFileSync(path, 'utf8');
    let asked = 0;
    const other = createServer((_req, res) => {
      asked++;
      res.writeHead(401, { 'www-authenticate': 'Basic realm="other"' }).end();
    });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    try {
      const repo = `http://localhost:${(other.address() as AddressInfo).port}/team/app.git`;
      await assert.rejects(() => svc.call('jira.branches', { repo, typed: true }), /^Error: Kurultay signs in to 127\.0\.0\.1 only – choose a repository of it$/);
      assert.equal(asked, 0);
      await assert.rejects(() => svc.call('jira.branches', { repo: `${fake.url}/team/none.git`, typed: true }), /the branches of .*none\.git could not be read/, 'its own is');
      assert.deepEqual((await svc.call('jira.branches', { repo: repoUrl(), typed: true }) as { default?: string }).default, 'main', 'one with no sign-in, too');
      // by SSH nothing is sent – but no merge request could be opened there when the work is done
      await assert.rejects(() => svc.call('jira.branches', { repo: 'git@git.example.invalid:team/app.git', typed: true }), /signs in to 127\.0\.0\.1 only/);
      // the server gives itself another name in its own list than Settings has
      const { fetch: real } = globalThis;
      globalThis.fetch = async (url, init) => (/\/api\/v4\/projects\?/.test(String(url)) ? Response.json([{ path_with_namespace: 'team/app', http_url_to_repo: repo }]) : real(url, init));
      try {
        assert.deepEqual(((await svc.call('jira.repos', { search: 'app' })) as { repos: unknown[] }).repos.length, 1);
      } finally {
        globalThis.fetch = real;
      }
      await assert.rejects(() => svc.call('jira.branches', { repo, typed: true }), /could not be read/);
      assert.ok(asked > 0);
      // half an address looks like the short name in Settings
      const { gitlab, ...rest } = JSON.parse(before) as { gitlab: { token: string } };
      writeFileSync(path, JSON.stringify({ ...rest, gitlab: { ...gitlab, url: fake.url.replace('127.0.0.1', 'localhost') } }));
      await assert.rejects(() => svc.call('jira.branches', { repo: 'http://localhost.example.invalid/team/app.git', typed: true }), /signs in to localhost only/);
      // a token, and no server it is for
      writeFileSync(path, JSON.stringify({ ...rest, gitlab: { token: gitlab.token } }));
      await assert.rejects(() => svc.call('jira.branches', { repo, typed: true }), /the address of GitLab is not set/);
    } finally {
      writeFileSync(path, before);
      other.close();
    }
  });

  it('the folder an issue was worked on in is offered, also when it is no longer among the projects', async () => {
    const dir = localProject(bare);
    fake.issues.push(issue('ABC-318', 'Local', 'x'));
    edit((s) => void (s.choices = { ...s.choices, 'ABC-318': { source: { kind: 'local', dir }, mode: 'auto', at: new Date().toISOString() } }));
    await svc.call('projects.remove', { path: dir });
    const place = (await svc.call('jira.place', { key: 'ABC-318' })) as { projects: Array<{ path: string; git: boolean; branch?: string }> };
    assert.deepEqual(place.projects.filter((p) => p.path === dir).map((p) => [p.git, !!p.branch]), [[true, true]]);
  });

  it('a state file that cannot be read is kept beside the new one', async () => {
    const queue = join(home, 'jira-queue.json');
    const [had, queued] = [file(), queue].map((f) => (existsSync(f) ? readFileSync(f, 'utf8') : ''));
    const kept = () => readdirSync(home).filter((f) => f.startsWith('jira-state.json.broken-'));
    try {
      writeFileSync(file(), had!.slice(0, -1));
      writeFileSync(queue, JSON.stringify({ paused: true, items: [{ key: 'ABC-319', added: new Date().toISOString() }], history: [] }));
      // (at once, as after a read of Jira's list: other looks at the file keep it, too, and may come first)
      (svc as unknown as { keepPlaces(listed: unknown[]): void }).keepPlaces([{ key: 'ABC-319', description: `x ${named()}` }]);
      assert.ok(state().choices?.['ABC-319']);
      assert.deepEqual(kept().map((f) => readFileSync(join(home, f), 'utf8')), [had!.slice(0, -1)]);
    } finally {
      for (const f of kept()) rmSync(join(home, f));
      writeFileSync(file(), had!);
      if (queued) writeFileSync(queue, queued);
      else rmSync(queue, { force: true });
    }
  });

  it('an issue an earlier version queued by its description: the queue asks Jira first – until it answers –, and does it at its place; one that names none waits and says so', async () => {
    fake.issues.push(issue('ABC-320', 'Add a gate', `Write a gate. ${named()}`), issue('ABC-321', 'Nowhere', 'nothing names a place'));
    ctl.script = (user, step) => (/ABC-320/.test(user) && step === 0 ? write('src/gate.js') : undefined);
    const added = new Date().toISOString();
    // (the computer is not in the company's network yet)
    let asked = 0;
    fake.hook.route = async (_method, url) => (url.startsWith('/rest/api/2/search') ? (asked++, { status: 503, json: {} }) : undefined);
    await restartApp(() => writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: false, items: [{ key: 'ABC-320', added }, { key: 'ABC-321', added }], history: [] })));
    // (the queue is looked at again while Jira is asked)
    await svc.call('jira.queue.pause', { paused: false });
    const inner = svc as unknown as { queuePlaces?: string; lookAtGit(): Promise<void> };
    await until(() => inner.queuePlaces === 'waits', 20_000, 'the queue to wait for Jira');
    const before = asked;
    await inner.lookAtGit();
    await until(() => asked > before && inner.queuePlaces === 'waits', 20_000, 'Jira to be asked again by itself');
    const waiting = (await svc.call('jira.queue')) as Queue;
    assert.deepEqual([waiting.paused, waiting.items.map((i) => i.key), waiting.history], [false, ['ABC-320', 'ABC-321'], []]);
    assert.deepEqual(waiting.items.map((i) => /^waits for Jira: .*503/.test(i.detail ?? '')), [true, false], 'it says what it waits for');
    fake.hook.route = undefined;
    await list(true);
    const q = await until(async () => {
      const x = (await svc.call('jira.queue')) as Queue;
      return x.paused ? x : undefined;
    }, 120_000, 'the queue');
    assert.deepEqual(q.items.map((i) => i.key), ['ABC-321']);
    assert.deepEqual(q.history.map((x) => [x.key, x.status]), [['ABC-321', 'not started'], ['ABC-320', 'merge-request']], JSON.stringify(q.history));
    assert.match(q.history[0]!.error!, /choose where the work on ABC-321 is done/);
    assert.deepEqual([fake.mrs.at(-1)!.source_branch, fake.mrs.at(-1)!.target_branch], ['kurultay/ABC-320', 'dev']);
  });
});

describe('Jira: the pipeline of a merge request is followed with the list', () => {
  it('failed because of the change: the issue waits and says it, its merge request is what it was; Run fixes it on the same branch; the next one passed: said on the issue. A Manual issue\'s is not looked at', async () => {
    fake.issues.push(issue('ABC-330', 'Add a lamp', 'Write a lamp.'));
    const notes: Array<{ title: string; body?: string }> = [];
    svc.on('notify', (n: { title: string; body?: string }) => notes.push(n));
    await list(true);
    ctl.script = (user, step) => (step !== 0 ? undefined : /pipeline of the merge request failed/.test(user) ? write('src/lamp-fixed.js') : /ABC-330/.test(user) ? write('src/lamp.js') : undefined);
    let status = 'failed';
    const asked: string[] = [];
    fake.hook.route = async (_m, url) => {
      const m = /\/pipelines\?sha=([0-9a-f]+)/.exec(url);
      if (m) asked.push(m[1]!);
      if (m) return { status: 200, json: [{ id: 41, status, web_url: 'https://gitlab.local/team/app/-/pipelines/41' }] };
      if (/\/pipelines\?ref=/.test(url)) return { status: 200, json: [] };
      if (/\/pipelines\/41\/jobs/.test(url)) return { status: 200, json: [{ id: 5, name: 'build', failure_reason: 'script_failure' }] };
      if (/\/jobs\/5\/trace/.test(url)) return { status: 200, json: 'src/lamp.js:1:1: error: a lamp needs a socket\nmake: *** [all] Error 1' };
      return undefined;
    };
    try {
      await svc.call('jira.run', { key: 'ABC-330', source: where(), mode: 'auto' });
      await idle();
      const mrs = fake.mrs.length;
      await list(true);
      const r = await until(async () => {
        const x = await row('ABC-330');
        return x.state === 'waiting' ? x : undefined;
      }, 20_000, 'the failed pipeline');
      assert.equal(r.detail, 'its pipeline failed because of the change – Run fixes it (fix round 1)');
      assert.match(r.mr!, /merge_requests\/\d+$/);
      assert.equal((await list()).busy, false, 'nothing runs by itself');
      const told = () => notes.filter((n) => n.title === 'Kurultay: ABC-330' && /pipeline .* failed because of the change/.test(n.body ?? '')).length;
      assert.equal(told(), 1);
      // moved on in Jira (the query does not return it any more): it is in the list all the same, for its Run
      const hidden = fake.issues.splice(fake.issues.findIndex((i) => i.key === 'ABC-330'), 1);
      await list(true);
      await until(async () => (await row('ABC-330'))?.state === 'waiting' && !(await list()).issues.some((i) => i.key === 'ABC-331'), 20_000, 'its row');
      assert.equal((await row('ABC-330')).detail, r.detail);
      fake.issues.push(...hidden);
      await list(true);
      assert.deepEqual([told(), (await list()).issues.filter((i) => i.key === 'ABC-330').length], [1, 1]);
      const mark = prompts.length;
      status = 'success';
      await svc.call('jira.run', { key: 'ABC-330', source: where(), mode: 'auto' });
      await idle();
      assert.match(prompts.slice(mark).join('\n'), /pipeline of the merge request failed[\s\S]*a lamp needs a socket/);
      assert.equal(fake.mrs.length, mrs, 'the same merge request');
      assert.equal(git(bare, 'ls-tree', '--name-only', 'kurultay/ABC-330', 'src/').split('\n').includes('src/lamp-fixed.js'), true);
      await list(true);
      await until(() => fake.comments.some((c) => c.key === 'ABC-330' && /pipeline .* of the merge request passed/.test(c.body)), 20_000, 'the word of it on the issue');
      assert.equal((await row('ABC-330')).state, 'mr');
      // worked on with the person now: its pipeline is theirs
      edit((s) => {
        s.issues['ABC-330']!.ci = { sha: 'f'.repeat(40), repo: repoUrl(), target: 'dev', since: new Date().toISOString(), round: 0, status: 'failed', failed: 'the build failed' };
        s.choices!['ABC-330']!.mode = 'manual';
      });
      asked.length = 0;
      const looks = fake.review.looks.length;
      await list(true);
      await until(() => fake.review.looks.length > looks, 20_000, 'the look at the merge requests');
      await new Promise((r2) => setTimeout(r2, 300));
      assert.deepEqual(asked, []);
      const manual = await row('ABC-330');
      assert.equal(manual.state, 'mr', JSON.stringify(manual));
      assert.doesNotMatch(manual.detail ?? '', /pipeline/);
    } finally {
      fake.hook.route = undefined;
    }
  });

  it('the settings name the git server by a repository only (gitlab.repo): its token goes to that server, not to the one an issue is done on', async () => {
    const path = join(home, 'config.json');
    const before = readFileSync(path, 'utf8');
    const { gitlab, ...rest } = JSON.parse(before) as { gitlab: { workDir: string; token: string } };
    const other = await gitHttpServer(dirname(bare), 'oauth2', gitlab.token);
    try {
      writeFileSync(path, JSON.stringify({ ...rest, gitlab: { repo: `${fake.url}/team/app.git`, token: gitlab.token, workDir: gitlab.workDir } }));
      fake.issues.push(issue('ABC-319', 'Elsewhere', 'x'));
      await list(true);
      ctl.script = (user, step) => (/ABC-319/.test(user) && step === 0 ? write('src/elsewhere.js') : undefined);
      await svc.call('jira.run', { key: 'ABC-319', source: { kind: 'git', repo: `${other.url.replace('127.0.0.1', 'localhost')}/${basename(bare)}`, target: 'dev' }, mode: 'auto' });
      await idle();
      assert.ok(git(bare, 'branch', '--list', 'kurultay/ABC-319'), lines((await view('ABC-319')).log).join('\n'));
      assert.deepEqual(other.seen.filter((s) => !s.agent.startsWith('git/')), [], 'only git went there');
    } finally {
      writeFileSync(path, before);
      await other.close();
    }
  });
});
