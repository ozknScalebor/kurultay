import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import type { ReviewState } from '../../src/desktop/reviews.js';
import type { MockReply } from '../../src/mock/server.js';
import { secondLook } from '../desktop-agent.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';
import { tmpProject } from '../helpers.js';
import { asked, ctl, fake, git, issue, lines, session, settled, svc, THIRD, SECOND, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';
import { conversationOf, finishInfo, fromServer, say, turnsDone, write, goOnWith } from './jira-scenario-kit.js';

/**
 * Everything at the same moment, as a developer's day has it: Jira issues worked on by themselves (Auto, one at a time,
 * the rest queued) and with the developer (Manual, beside it – one from the server, one from their own folder), a
 * conversation of their own in their project folder, and reviews of two merge requests of the same repository – all
 * on the same models at once, with a review queued behind the Jira work. Each one sees only its own: its own files,
 * its own tree, its own branch, its own comments, its own model requests – and the developer's folder stays theirs.
 */

useJiraKit();

/** the merge requests the reviews are of: each adds a file of its own */
const MRS = [
  { iid: 1, branch: 'rev/one', file: 'src/one.js', title: 'Add one' },
  { iid: 2, branch: 'rev/two', file: 'src/two.js', title: 'Add two' },
  { iid: 3, branch: 'rev/three', file: 'src/three.js', title: 'Add three' },
];
const BASE = { 'src/base.js': 'export const base = 1;\n', 'README.md': '# app\n' };
const fileOf = (key: string) => `src/${key.toLowerCase().replace('-', '')}.js`;

let gl: FakeHost;
const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
type ReviewDetail = { running: boolean; error?: string; review?: ReviewState };
const review = (id: string) => svc.call('reviews.get', { id, refresh: true }) as Promise<ReviewDetail>;
const reviewEnded = (id: string) => until(async () => {
  const d = await review(id);
  return !d.running && d.review && d.review.status !== 'running' ? d : undefined;
}, 60_000, `the end of the review of ${id}`);

/** the developer's own project: a clone of the server's repository, with a change of theirs not committed */
function myProject(): string {
  const dir = tmpProject({}, { prefix: 'k-jira-mine-' });
  git(dir, 'clone', '-q', pathToFileURL(gl.gl!.bare).href, '.');
  git(dir, 'config', 'user.name', 'Person');
  git(dir, 'config', 'user.email', 'p@p');
  writeFileSync(join(dir, 'mine.txt'), 'my scratch\n');
  writeFileSync(join(dir, 'src', 'base.js'), 'export const base = 2; // mine\n');
  return dir;
}

describe('Jira work, a conversation in the project folder and reviews – all at the same time', () => {
  before(async () => {
    gl = await fakeHost('gitlab', { files: BASE, me: 'ozkan' });
    for (const m of MRS) {
      gl.commit(m.branch, { [m.file]: `export const v = '${m.iid}';\n` }, m.title);
      gl.open({ iid: m.iid, title: m.title, author: 'ali', branch: m.branch });
    }
    // the reviews' part of the server is the fake GitLab with the merge requests (the same address as the Jira work's)
    fake.hook.route = async (method, url, body) => {
      const path = url.split('?')[0];
      if (!(path === '/api/v4/merge_requests' || path === '/api/v4/user' || /^\/api\/v4\/projects\/7(\/|$)/.test(path))) return undefined;
      const r = await fetch(`${gl.url}${url}`, { method, headers: { 'private-token': gl.token, 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) });
      const next = r.headers.get('x-next-page');
      return { status: r.status, json: await r.json(), ...(next !== null ? { headers: { 'x-next-page': next } } : {}) };
    };
  });
  after(async () => {
    fake.hook.route = undefined;
    await gl?.close();
  });

  it('two Manual issues and an Auto one (one more queued), a conversation in the developer\'s folder, two reviews of one repository and one queued: each its own files, tree, branch, comments and model requests', async () => {
    await useModels(['mock-coder-strong', SECOND, THIRD], (cfg) => (cfg.maxConcurrency = 8));
    const repo = pathToFileURL(gl.gl!.bare).href;
    const mine = myProject();
    const KEYS = ['ALL-1', 'ALL-2', 'ALL-3', 'ALL-4'];
    for (const k of KEYS) fake.issues.push(issue(k, `Work ${k}`, `Write ${fileOf(k)}.`));
    const SESSION = 'Write session.txt saying hello (SESSION-TASK)';
    // which work a request of the models is of: its own words – one, never two
    const marks: Array<[string, RegExp]> = [
      ...KEYS.map((k): [string, RegExp] => [k, new RegExp(`${k}: Work ${k}`)]),
      ['session', /SESSION-TASK/],
      ...MRS.map((m): [string, RegExp] => [`!${m.iid}`, new RegExp(m.file.replace('.', '\\.'))]),
    ];
    const ofWork = (text: string) => marks.filter(([, re]) => re.test(text)).map(([w]) => w);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // every work's first step is held until all of them run; the ones that wait their turn (queued) are not
    ctl.script = (user, step) => {
      const looked = secondLook(user);
      if (looked) return looked;
      const key = KEYS.find((k) => user.includes(`${k}: Work ${k}`));
      if (key) return [{ ...write(fileOf(key), `export const id = '${key}';\n`), ...(key === 'ALL-4' ? {} : { after: gate }) }][step] ?? say(`${fileOf(key)} is written.`);
      if (/SESSION-TASK/.test(user)) return [{ ...write('session.txt', 'hello\n'), after: gate }][step] ?? say('session.txt is written.');
      const mr = MRS.find((m) => user.includes(m.file) && /You review a merge request/.test(user));
      if (mr) return [{ ...call('kurultay_review_comment', { path: mr.file, line: 1, severity: 'minor', comment: `about ${mr.file}` }), ...(mr.iid === 3 ? {} : { after: gate }) }][step] ?? say(`Reviewed ${mr.file}.`);
      return undefined;
    };
    const mark = asked.length;
    const heads = Object.fromEntries(MRS.map((m) => [m.branch, gl.git(['rev-parse', m.branch], gl.gl!.bare)]));

    // the developer's conversation in their folder
    const sid = ((await svc.call('sessions.start', { project: mine, text: SESSION })) as { id: string }).id;
    // the Jira work: one by itself, two with the developer – one of them in a work tree of the developer's own folder
    await svc.call('jira.run', { key: 'ALL-1', source: fromServer(repo, 'main'), mode: 'auto' });
    await svc.call('jira.run', { key: 'ALL-2', source: fromServer(repo, 'main'), mode: 'manual' });
    await svc.call('jira.run', { key: 'ALL-3', source: { kind: 'local', dir: mine }, mode: 'manual' });
    // reviews of two merge requests of the same repository
    await svc.call('reviews.list', { refresh: true });
    await svc.call('reviews.start', { id: gl.id(1) });
    await svc.call('reviews.start', { id: gl.id(2) });
    // queued behind the Auto work: an issue, then a review
    await svc.call('jira.queue.add', { key: 'ALL-4', source: fromServer(repo, 'main') });
    await svc.call('reviews.queue', { id: gl.id(3) });

    // all of them at their model at once, none ended
    const reached = (w: string) => asked.slice(mark).some((a) => ofWork(a.user).includes(w));
    for (const w of ['ALL-1', 'ALL-2', 'ALL-3', 'session', '!1', '!2']) await until(() => reached(w), 30_000, `${w} at its model`).catch(async (e) => {
      throw new Error(`${(e as Error).message}: ${JSON.stringify(await Promise.all([gl.id(1), gl.id(2)].map((id) => review(id))))}\n${asked.slice(mark).map((a) => a.model + " " + a.user.slice(-1500)).join('\n---\n')}`);
    });
    const views = await Promise.all(KEYS.slice(0, 3).map((k) => view(k)));
    assert.deepEqual(views.map((v) => v.row.state === 'running' || v.row.state === 'yours'), [true, true, true], JSON.stringify(views.map((v) => v.row.state)));
    assert.equal((await session(sid)).running, true, 'the conversation works');
    for (const id of [gl.id(1), gl.id(2)]) assert.equal((await review(id)).running, true, `the review of ${id} runs`);
    // the queued ones wait: none of them has asked a model
    assert.equal(reached('ALL-4'), false, 'the queued issue waits for the Auto work');
    assert.equal(reached('!3'), false, 'the queued review waits for the Auto work');
    const q = (await svc.call('jira.queue')) as { items: Array<{ key: string; review?: string }> };
    assert.deepEqual(q.items.map((i) => i.review ?? i.key), ['ALL-4', gl.id(3)]);
    // the side panel: every model works, for the works that run (each counted where its request is)
    const st = (await svc.call('status.get')) as { models: Array<{ name: string; usage: { active: number; by: string[] } }> };
    assert.equal(st.models.reduce((n, m) => n + m.usage.active, 0), 6, JSON.stringify(st.models.map((m) => [m.name, m.usage])));

    // let them all go on at once
    release();
    // the developer's conversation: its file in their folder
    await turnsDone(sid, 1);
    // the Manual ones: Create merge request, each with its own file only
    for (const k of ['ALL-2', 'ALL-3']) {
      const c = await conversationOf(k);
      await turnsDone(c, 1);
      const info = await finishInfo(k);
      assert.deepEqual(info.files.map((f) => f.path), [fileOf(k)], `${k}: only its own file`);
      await svc.call('jira.finish', { key: k, files: [fileOf(k)], message: info.message });
      await settled(k);
    }
    // the reviews: a draft each, with its own comment only
    for (const m of MRS.slice(0, 2)) {
      const d = await reviewEnded(gl.id(m.iid));
      assert.equal(d.review!.status, 'draft', d.review!.error);
      assert.deepEqual(d.review!.findings.map((f) => [f.path, f.body]), [[m.file, `about ${m.file}`]], `the review of !${m.iid}`);
    }
    // the Auto work, then the queue: the issue, then the review (published by itself)
    await settled('ALL-1');
    await until(async () => ((await svc.call('jira.queue')) as { items: unknown[] }).items.length === 0, 60_000, 'the queue');
    await settled('ALL-4');
    const q3 = await reviewEnded(gl.id(3));
    assert.equal(q3.review!.status, 'published', q3.review!.error);
    const hist = ((await svc.call('jira.queue')) as { history: Array<{ key: string; status: string; review?: string }> }).history;
    assert.deepEqual(hist.slice(0, 2).map((h) => h.review ?? h.key), [gl.id(3), 'ALL-4'], JSON.stringify(hist));
    // the queued ones started only after the Auto work had ended
    const firstOf = (w: string) => asked.findIndex((a, i) => i >= mark && ofWork(a.user).includes(w));
    const lastOf = (w: string) => asked.map((a, i) => (i >= mark && ofWork(a.user).includes(w) ? i : -1)).reduce((a, b) => Math.max(a, b));
    assert.ok(firstOf('ALL-4') > lastOf('ALL-1'), 'ALL-4 after ALL-1');
    assert.ok(firstOf('!3') > lastOf('ALL-4'), 'the queued review after ALL-4');

    // every request of the models was of one work only: nothing of one went to another
    for (const a of asked.slice(mark)) {
      const of = ofWork(a.user);
      assert.equal(of.length, 1, `a request of ${of.join(' and ') || 'no work'}: ${a.user.slice(0, 200)}`);
      const others = ofWork(a.all).filter((w) => w !== of[0]);
      assert.deepEqual(others, [], `a request of ${of[0]} had ${others.join(', ')} in it`);
    }

    // the server: a merge request each, its branch with its own file only; the reviewed branches as they were
    for (const k of KEYS) {
      const v = await view(k);
      assert.equal(v.row.state, 'mr', `${k}: ${lines(v.log).join('\n')}`);
      const mr = fake.mrs.find((m) => m.source_branch.includes(k));
      assert.ok(mr, `${k}: its merge request`);
      const files = git(gl.gl!.bare, 'diff', '--name-only', `main...${mr!.source_branch}`).split('\n').filter(Boolean);
      assert.deepEqual(files, [fileOf(k)], `${k}: its branch has only its own change`);
    }
    for (const m of MRS) assert.equal(gl.git(['rev-parse', m.branch], gl.gl!.bare), heads[m.branch], `${m.branch} untouched`);
    assert.equal(git(gl.gl!.bare, 'ls-tree', '--name-only', '-r', 'main').split('\n').sort().join(','), 'README.md,src/base.js', 'main untouched');
    // the comments: the queued review's on its own merge request only; the drafts not published
    assert.deepEqual([...new Set(gl.posts().map((p) => p.iid))], [3]);
    assert.ok(gl.posts().filter((p) => p.kind === 'line').every((p) => p.path === 'src/three.js'), JSON.stringify(gl.posts()));

    // the developer's folder: their branch, their own change, the conversation's file – nothing of the Jira work
    assert.equal(git(mine, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.equal(readFileSync(join(mine, 'session.txt'), 'utf8'), 'hello\n');
    assert.equal(readFileSync(join(mine, 'src', 'base.js'), 'utf8'), 'export const base = 2; // mine\n', 'their own change stays');
    assert.deepEqual(git(mine, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? mine.txt', '?? session.txt', 'M src/base.js']);
    for (const k of KEYS) assert.equal(existsSync(join(mine, fileOf(k))), false, `${k}'s file in the developer's folder`);
    // the conversation's turn: only its own change (not the Jira work's tree beside it)
    const turn = (await session(sid)).turns[0];
    assert.deepEqual((turn.result?.files ?? []).map((f) => (typeof f === 'string' ? f : (f as { path: string }).path)), ['session.txt'], JSON.stringify(turn.result));
    // each Manual issue's tree: its own file, none of the others', nor the conversation's
    for (const k of ['ALL-2', 'ALL-3']) {
      const root = (await session(await conversationOf(k))).project;
      assert.notEqual(root, mine);
      assert.equal(readFileSync(join(root, fileOf(k)), 'utf8'), `export const id = '${k}';\n`);
      for (const o of [...KEYS.filter((x) => x !== k).map(fileOf), 'session.txt', 'mine.txt']) assert.equal(existsSync(join(root, o)), false, `${o} in ${k}'s tree`);
      assert.equal(readFileSync(join(root, 'src', 'base.js'), 'utf8').replace(/\r\n/g, '\n'), BASE['src/base.js'], `${k}: the developer's own change is not in its tree`);
    }
    // nothing works any more: no model is counted busy
    const end = (await svc.call('status.get')) as { models: Array<{ name: string; usage: { active: number; by: string[] } }> };
    assert.deepEqual(end.models.filter((m) => m.usage.active || m.usage.by.length).map((m) => [m.name, m.usage]), []);
  });

  it('Stop and Discard while the others work: a stopped issue, a stopped and discarded conversation, a stopped review leave nothing behind – the issue, conversation and review beside them go on to their end as if alone', async () => {
    await useModels(['mock-coder-strong', SECOND, THIRD], (cfg) => (cfg.maxConcurrency = 8));
    const repo = pathToFileURL(gl.gl!.bare).href;
    const mine = myProject();
    for (const m of [{ iid: 4, file: 'src/four.js' }, { iid: 5, file: 'src/five.js' }]) {
      gl.commit(`rev/${m.iid}`, { [m.file]: `export const v = '${m.iid}';\n` }, `Add ${m.iid}`);
      gl.open({ iid: m.iid, title: `Add ${m.iid}`, author: 'ali', branch: `rev/${m.iid}` });
    }
    for (const k of ['STOP-1', 'STOP-2']) fake.issues.push(issue(k, `Work ${k}`, `Write ${fileOf(k)} and ${fileOf(k).replace('.js', '.more.js')}.`));
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // each writes its first file at once, then waits before the second: stopped there, the second is never written
    ctl.script = (user, step) => {
      const key = ['STOP-1', 'STOP-2'].find((k) => user.includes(`${k}: Work ${k}`));
      if (key) return [write(fileOf(key), `export const id = '${key}';\n`), { ...write(fileOf(key).replace('.js', '.more.js'), 'more\n'), after: gate }][step] ?? say('Both written.');
      if (/DISCARD-TASK/.test(user)) return [write('first.txt', 'one\n'), write('src/base.js', 'export const base = 3; // the agent\n'), { ...write('second.txt', 'two\n'), after: gate }][step] ?? say('Written.');
      if (/KEEP-TASK/.test(user)) return [{ ...write('kept.txt', 'kept\n'), after: gate }][step] ?? say('kept.txt is written.');
      const mr = [4, 5].find((i) => user.includes(`src/${i === 4 ? 'four' : 'five'}.js`) && /You review a merge request/.test(user));
      if (mr) return [{ ...call('kurultay_review_comment', { path: `src/${mr === 4 ? 'four' : 'five'}.js`, line: 1, severity: 'minor', comment: `about !${mr}` }), after: gate }][step] ?? say(`Reviewed !${mr}.`);
      return undefined;
    };
    const mark = asked.length;
    const reached = (re: RegExp) => asked.slice(mark).some((a) => re.test(a.user));
    // two conversations in two folders of the developer: one to stop and discard, one to go on
    const other = myProject();
    const gone = ((await svc.call('sessions.start', { project: mine, text: 'Write first.txt, change base.js, write second.txt (DISCARD-TASK)' })) as { id: string }).id;
    const kept = ((await svc.call('sessions.start', { project: other, text: 'Write kept.txt (KEEP-TASK)' })) as { id: string }).id;
    await svc.call('jira.run', { key: 'STOP-1', source: fromServer(repo, 'main'), mode: 'manual' });
    await svc.call('jira.run', { key: 'STOP-2', source: fromServer(repo, 'main'), mode: 'manual' });
    await svc.call('reviews.list', { refresh: true });
    await svc.call('reviews.start', { id: gl.id(4) });
    await svc.call('reviews.start', { id: gl.id(5) });
    const t1 = await conversationOf('STOP-1');
    const t2 = await conversationOf('STOP-2');
    // all at the step they wait at: the first files written
    await until(() => asked.slice(mark).filter((a) => /STOP-1: Work/.test(a.user)).length >= 2, 30_000, 'STOP-1 at its second step');
    await until(() => asked.slice(mark).filter((a) => /STOP-2: Work/.test(a.user)).length >= 2, 30_000, 'STOP-2 at its second step');
    await until(() => asked.slice(mark).filter((a) => /DISCARD-TASK/.test(a.user)).length >= 3, 30_000, 'the conversation at its third step');
    for (const re of [/KEEP-TASK/, /src\/four\.js/, /src\/five\.js/]) await until(() => reached(re), 30_000, `${re} at its model`);
    const tree1 = (await session(t1)).project;
    assert.ok(existsSync(join(tree1, fileOf('STOP-1'))));

    // Stop: the issue, the conversation and one review – the others are not touched
    await svc.call('jira.stop', { key: 'STOP-1' });
    await svc.call('sessions.stop', { id: gone });
    await svc.call('reviews.stop', { id: gl.id(4) });
    const stopped = await until(async () => {
      const s = await session(gone);
      return !s.running ? s : undefined;
    }, 30_000, 'the stopped conversation');
    assert.equal(stopped.turns[0].result?.status, 'stopped', JSON.stringify(stopped.turns[0].result));
    const r4 = await reviewEnded(gl.id(4));
    assert.equal(r4.review!.status, 'stopped', JSON.stringify(r4.review));
    assert.deepEqual(r4.review!.findings, [], 'the stopped review took nothing in');
    await settled('STOP-1');
    // the ones beside them still work
    assert.equal((await session(kept)).running, true, 'the other conversation works on');
    assert.equal((await session(t2)).running, true, 'STOP-2 works on');
    assert.equal((await review(gl.id(5))).running, true, 'the other review works on');
    // Discard the stopped turn while they work: its files go back, the developer's own change stays
    assert.equal(readFileSync(join(mine, 'src', 'base.js'), 'utf8'), 'export const base = 3; // the agent\n');
    const d = (await svc.call('sessions.discard', { id: gone, mode: 'all' })) as { ok: boolean; restored: string[] };
    assert.equal(d.ok, true);
    assert.deepEqual([...d.restored].sort(), ['first.txt', 'src/base.js']);
    assert.equal(existsSync(join(mine, 'first.txt')), false);
    assert.equal(readFileSync(join(mine, 'src', 'base.js'), 'utf8'), 'export const base = 2; // mine\n', 'put back as the developer had it');
    assert.deepEqual(git(mine, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? mine.txt', 'M src/base.js']);

    // now the held answers come: the stopped ones' are thrown away
    release();
    await turnsDone(kept, 1);
    await turnsDone(t2, 1);
    const info = await finishInfo('STOP-2');
    assert.deepEqual(info.files.map((f) => f.path).sort(), [fileOf('STOP-2'), fileOf('STOP-2').replace('.js', '.more.js')].sort());
    await svc.call('jira.finish', { key: 'STOP-2', files: info.files.map((f) => f.path), message: info.message });
    await settled('STOP-2');
    assert.equal((await view('STOP-2')).row.state, 'mr');
    const r5 = await reviewEnded(gl.id(5));
    assert.equal(r5.review!.status, 'draft', r5.review!.error);
    assert.deepEqual(r5.review!.findings.map((f) => f.body), ['about !5']);
    // a moment for anything late: nothing of the stopped ones is written after the stop
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(existsSync(join(tree1, fileOf('STOP-1').replace('.js', '.more.js'))), false, 'the stopped issue wrote nothing after Stop');
    assert.equal(existsSync(join(mine, 'second.txt')), false, 'the stopped conversation wrote nothing after Stop');
    assert.notEqual((await view('STOP-1')).row.state, 'mr');
    assert.equal(fake.mrs.some((m) => m.source_branch.includes('STOP-1')), false, 'no merge request of the stopped issue');
    assert.equal(git(gl.gl!.bare, 'branch', '--list', '*STOP-1*'), '', 'its branch was not pushed');
    assert.deepEqual(((await review(gl.id(4))).review!).findings, []);
    assert.equal(gl.posts().filter((p) => p.iid === 4 || p.iid === 5).length, 0, 'nothing posted: the drafts wait');
    assert.equal(readFileSync(join(other, 'kept.txt'), 'utf8'), 'kept\n');
    assert.equal(git(gl.gl!.bare, 'diff', '--name-only', `main...${fake.mrs.find((m) => m.source_branch.includes('STOP-2'))!.source_branch}`).split('\n').sort().join(','), [fileOf('STOP-2'), fileOf('STOP-2').replace('.js', '.more.js')].sort().join(','));
  });

  it('a model goes down under two works (a conversation and a review, each told to use it) while an issue works on another: the person is asked about each and picks another model; the two go on with it, from where they were, to their end; the issue is not disturbed', async () => {
    await useModels(['mock-coder-strong', SECOND, THIRD], (cfg) => (cfg.maxConcurrency = 8));
    const repo = pathToFileURL(gl.gl!.bare).href;
    const mine = myProject();
    gl.commit('rev/6', { 'src/six.js': "export const v = '6';\n" }, 'Add 6');
    gl.open({ iid: 6, title: 'Add 6', author: 'ali', branch: 'rev/6' });
    fake.issues.push(issue('DOWN-1', 'Work DOWN-1', 'Write src/down1.js and src/down1.more.js.'));
    const down = new Set<string>();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // the conversation and the review on the one model (each was told to), the issue on the best one; each held at its
    // first step – then that one model fails every request
    ctl.script = (user, step, _last, model) => {
      if (down.has(model)) return { status: 503, error: 'the model server is down' };
      if (/DOWN-1: Work/.test(user)) return [{ ...write('src/down1.js', 'one\n'), after: gate }, write('src/down1.more.js', 'more\n')][step] ?? say('Both written.');
      if (/FAILOVER-TASK/.test(user)) return [{ ...write('a.txt', 'a\n'), after: gate }, write('b.txt', 'b\n')][step] ?? say('a.txt and b.txt are written.');
      if (user.includes('src/six.js') && /You review a merge request/.test(user)) return [{ ...call('kurultay_review_comment', { path: 'src/six.js', line: 1, severity: 'minor', comment: 'about !6' }), after: gate }][step] ?? say('Reviewed !6.');
      return undefined;
    };
    const mark = asked.length;
    const sid = ((await svc.call('sessions.start', { project: mine, text: 'Write a.txt and b.txt (FAILOVER-TASK)', model: SECOND })) as { id: string }).id;
    await svc.call('jira.run', { key: 'DOWN-1', source: fromServer(repo, 'main'), mode: 'manual' });
    await svc.call('reviews.list', { refresh: true });
    await svc.call('reviews.start', { id: gl.id(6), model: SECOND });
    const works: Array<[string, RegExp]> = [['session', /FAILOVER-TASK/], ['DOWN-1', /DOWN-1: Work/], ['!6', /src\/six\.js/]];
    for (const [w, re] of works) await until(() => asked.slice(mark).some((a) => re.test(a.user)), 30_000, `${w} at its model`);
    const first = Object.fromEntries(works.map(([w, re]) => [w, asked.slice(mark).find((a) => re.test(a.user))!.model]));
    assert.deepEqual([first.session, first['!6']], [SECOND, SECOND], JSON.stringify(first));
    assert.notEqual(first['DOWN-1'], SECOND, JSON.stringify(first));
    // the model goes down while its three answers are on their way: they fail, and every later request to it
    down.add(SECOND);
    release();
    const tid = await conversationOf('DOWN-1');
    await goOnWith(sid, () => session(sid), THIRD);
    await goOnWith(`review:${gl.id(6)}`, () => svc.call('reviews.get', { id: gl.id(6) }), THIRD);
    const s1 = await turnsDone(sid, 1);
    assert.equal(s1.turns[0].result?.status, 'done', JSON.stringify(s1.turns[0].result));
    await turnsDone(tid, 1);
    const r6 = await reviewEnded(gl.id(6));
    assert.equal(r6.review!.status, 'draft', r6.review!.error);
    assert.deepEqual(r6.review!.findings.map((f) => f.body), ['about !6']);
    // each to its end, every step of it once: the files in its own place
    assert.deepEqual(['a.txt', 'b.txt'].map((f) => readFileSync(join(mine, f), 'utf8')), ['a\n', 'b\n']);
    const tree = (await session(tid)).project;
    assert.deepEqual(['src/down1.js', 'src/down1.more.js'].map((f) => readFileSync(join(tree, f), 'utf8')), ['one\n', 'more\n']);
    for (const f of ['a.txt', 'b.txt']) assert.equal(existsSync(join(tree, f)), false);
    for (const f of ['src/down1.js', 'src/down1.more.js']) assert.equal(existsSync(join(mine, f)), false);
    // after the fall the two were answered by another model; the issue stayed on its own all along
    for (const [w, re] of works.filter(([x]) => x !== 'DOWN-1')) assert.ok(asked.slice(mark).some((a) => re.test(a.user) && a.model !== SECOND), `${w}: answered by another model`);
    assert.deepEqual([...new Set(asked.slice(mark).filter((a) => /DOWN-1: Work/.test(a.user)).map((a) => a.model))], [first['DOWN-1']], `the issue on its own model only: ${asked.slice(mark).map((a) => `${a.model} ${works.find(([, re]) => re.test(a.user))?.[0]}`).join(' | ')}`);
    const said = (log: unknown) => JSON.stringify(log);
    assert.match(said(s1.turns[0].log), new RegExp(`${SECOND}`), 'the conversation says which model it moved from');
    // the side panel: nothing counted on any model once all have ended
    const end = (await svc.call('status.get')) as { models: Array<{ name: string; usage: { active: number; by: string[] } }> };
    assert.deepEqual(end.models.filter((m) => m.usage.active || m.usage.by.length).map((m) => [m.name, m.usage]), []);
    await svc.call('jira.finish', { key: 'DOWN-1', files: ['src/down1.js', 'src/down1.more.js'], message: 'feat: down1' });
    await settled('DOWN-1');
    assert.equal((await view('DOWN-1')).row.state, 'mr', lines((await view('DOWN-1')).log).join('\n'));
  });

  it('more work than the model server takes at once: the third waits for a free place and goes on when one is free – none fails, none takes another\'s place', async () => {
    // the server takes two requests at once
    await useModels(['mock-coder-strong'], (cfg) => (cfg.maxConcurrency = 2));
    const mine = myProject();
    gl.commit('rev/7', { 'src/seven.js': "export const v = '7';\n" }, 'Add 7');
    gl.open({ iid: 7, title: 'Add 7', author: 'ali', branch: 'rev/7' });
    fake.issues.push(issue('FULL-1', 'Work FULL-1', 'Write src/full1.js.'));
    const gates = new Map<string, () => void>();
    const held = (w: string) => new Promise<void>((r) => gates.set(w, r));
    const hold = { session: held('session'), jira: held('jira'), review: held('review') };
    ctl.script = (user, step) => {
      if (/FULL-1: Work/.test(user)) return [{ ...write('src/full1.js', 'full\n'), after: hold.jira }][step] ?? say('Written.');
      if (/FULL-TASK/.test(user)) return [{ ...write('full.txt', 'full\n'), after: hold.session }][step] ?? say('Written.');
      if (user.includes('src/seven.js') && /You review a merge request/.test(user)) return [{ ...call('kurultay_review_comment', { path: 'src/seven.js', line: 1, severity: 'minor', comment: 'about !7' }), after: hold.review }][step] ?? say('Reviewed !7.');
      return undefined;
    };
    const mark = asked.length;
    const sid = ((await svc.call('sessions.start', { project: mine, text: 'Write full.txt (FULL-TASK)' })) as { id: string }).id;
    await svc.call('jira.run', { key: 'FULL-1', source: fromServer(pathToFileURL(gl.gl!.bare).href, 'main'), mode: 'manual' });
    await until(() => asked.slice(mark).some((a) => /FULL-TASK/.test(a.user)) && asked.slice(mark).some((a) => /FULL-1: Work/.test(a.user)), 30_000, 'two at the model');
    await svc.call('reviews.list', { refresh: true });
    await svc.call('reviews.start', { id: gl.id(7) });
    // the review: its agent has started, its first request waits for a free place of the server – the model was not
    // asked (its agent starts in its own time: the place is waited for, not a while)
    const router = (svc as unknown as { agentRouter(): { list(): Array<{ caps: { endpoint: string } }>; slotsFor(e: string): { queued: number; inUse: number } } }).agentRouter();
    const slots = router.slotsFor(router.list()[0].caps.endpoint);
    await until(() => slots.queued === 1, 30_000, 'the review\'s request waiting for a place');
    assert.equal(slots.inUse, 2);
    assert.equal(asked.slice(mark).some((a) => a.user.includes('src/seven.js')), false, 'the third waits for a place');
    assert.equal((await review(gl.id(7))).running, true);
    // one answer is done: the review gets its place (the conversation's next request waits its turn now)
    gates.get('session')!();
    await until(() => asked.slice(mark).some((a) => a.user.includes('src/seven.js')), 30_000, 'the review at the model');
    assert.equal(asked.slice(mark).filter((a) => /FULL-TASK/.test(a.user)).length, 1, 'the conversation\'s next request waits behind the review\'s');
    gates.get('review')!();
    gates.get('jira')!();
    await turnsDone(sid, 1);
    const r7 = await reviewEnded(gl.id(7));
    assert.equal(r7.review!.status, 'draft', r7.review!.error);
    const tid = await conversationOf('FULL-1');
    const t = await turnsDone(tid, 1);
    assert.equal(t.turns[0].result?.status, 'done', JSON.stringify(t.turns[0].result));
    assert.equal(readFileSync(join(mine, 'full.txt'), 'utf8'), 'full\n');
    assert.equal(readFileSync(join(t.project, 'src', 'full1.js'), 'utf8'), 'full\n');
    await svc.call('jira.stop', { key: 'FULL-1' });
    await settled('FULL-1');
  });
});
