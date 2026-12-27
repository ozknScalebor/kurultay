import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { after, before, beforeEach, describe, it as test } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MrWork } from '../../src/desktop/mr-fix.js';
import { MR_REVIEW_NOTE } from '../../src/integrations/jira-worker.js';
import { desktopAgentKit, git, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { fakeHost, type FakeHost, type HostKind } from '../fake-git-host.js';
import { tmpProject } from '../helpers.js';

/**
 * Fix with AI on a merge request, against each git server: the whole work stays in Review – its comments go to an agent
 * in a work tree of the merge request's branch, whatever is open in Kurultay; the agent weighs them and changes nothing;
 * the person says Do it or Skip for each; commits by hand; Push goes to the merge request's own branch and answers each
 * comment as decided, then the work closes and its work tree goes. What must never happen: a change of the person's
 * lost or sent, somebody's commit overwritten, a comment answered for work that was not pushed.
 */

const MATH = 'export const add = (a, b) => a + b;\n';
const TWICE = `${MATH}export var twice = (a) => a * 2;\n`;
const FIXED = `${MATH}export const twice = (a) => a * 2;\n`;
const FILES = { 'src/math.js': MATH, 'README.md': '# app\n', 'notes.md': 'one\n' };
const SIGN = '\n\n— Kurultay';
/** what Push writes under a comment, in the language of the reviews (Turkish when nothing is set) */
const doneIn = (sha: string, ...files: string[]) => `Yapıldı (${sha.slice(0, 8)}): ${files.map((f) => `\`${f}\``).join(', ')}.${SIGN}`;
const notDone = (why: string) => `Değiştirilmedi: ${why}${SIGN}`;

type Row = { id: string; n: number; where: string; text: string; by: string; agent?: string; do?: boolean; why?: string; done?: boolean; silent?: true; anyway?: string };
type Fix = { waiting: string[]; phase?: string; work?: { session: string; dir: string; rows: Row[]; running: boolean; todo: number } };
type Detail = { fix?: Fix; jira?: unknown; mr: { state?: string }; discussions: Array<{ id: string; notes: Array<{ body: string }> }> };
type Started = { session: string; comments: number };
type Flow = { branch?: string; asks: boolean; change: boolean; push: { on: boolean; text: string; title: string }; create?: unknown; finish?: unknown; note: string; mr?: { label: string }; into?: string };
type Panel = { flow: Flow; files: Array<{ path: string }>; ahead: number };
type Ask = { label: string; branch: string; commits: number; files: number; canSayDone: boolean; rows: Row[] };
type Pushed = { ok: boolean; closed?: boolean; text?: string; error?: string; answers?: Ask; ask?: unknown; status?: Panel };
type Projects = Array<{ path: string; managed: boolean; sessions: Array<{ id: string }> }>;
type Now = { fixes: Array<{ id: string; iid: number; session: string; status: string; title: string }> };
type MrSession = Session & { mr: MrWork; project: string };

/** a file as text, whatever line ends git gave it (Windows: core.autocrlf) */
const text = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
/** git status as the person sees it: with the machine's own settings, not the ones the tests' git is run with */
const status = (cwd: string, ...args: string[]) => execFileSync('git', ['status', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

/** how many files the scenarios of one server are spread over (a file has two minutes; git is slow on Windows) */
const FILES_PER_HOST = 3;

/** `part`: every third scenario, from this one on (0, 1, 2) – each stands on its own */
export function mrFixSuite(kind: HostKind, part: 0 | 1 | 2): void {
  let n = 0;
  const it = (name: string, fn: () => Promise<void>) => {
    if (n++ % FILES_PER_HOST === part) test(name, fn);
  };
  describe(`desktop service: Fix with AI on a merge request (${kind}, part ${part + 1})`, () => {
    let kit: DesktopAgentKit;
    let host: FakeHost;
    let svc: DesktopService;
    let iid = 0;
    let branch = '';
    let d1 = '';
    let d2 = '';
    const id = () => host.id(iid);
    const word = kind === 'azure' ? 'pull request' : 'merge request';
    const call = <T>(method: string, params: Record<string, unknown> = {}) => svc.call(method, params) as Promise<T>;
    const detail = async () => call<Detail>('reviews.get', { id: id(), refresh: true });
    const onServer = (file: string, b = branch, bare = host.bare) => host.git(['show', `refs/heads/${b}:${file}`], bare);
    const tip = (b = branch, bare = host.bare) => host.git(['rev-parse', `refs/heads/${b}`], bare);
    const threads = async () => (await detail()).discussions.map((d) => d.id);
    /** the comment that was written beside the two (a server slow to answer: the screen shows what is known first) */
    const third = async () => {
      let all: string[] = [];
      await until(async () => (all = await threads()).length > 2, 20_000, 'the third comment');
      return all.at(-1)!;
    };
    const session = async (sid: string) => (await kit.ended(svc, sid)) as MrSession;
    /** the person's own clone of the repository, open in Kurultay */
    const mine = async (on?: string) => {
      const dir = join(tmpProject({}, { prefix: 'k-mrfix-mine-' }), 'app');
      mkdirSync(dir, { recursive: true });
      // (cloned from the disk; its remote is the server's address)
      git(dir, 'clone', '-q', host.bare, '.');
      git(dir, 'remote', 'set-url', 'origin', host.repoUrl);
      git(dir, 'config', 'user.name', 't');
      git(dir, 'config', 'user.email', 't@t');
      if (on) git(dir, 'checkout', '-q', on);
      await call('projects.add', { path: dir });
      return dir;
    };
    const fix = async () => {
      const r = await call<Started>('reviews.fix', { id: id() });
      await session(r.session);
      return r;
    };
    const tell = async (sid: string, text: string) => {
      await call('sessions.send', { id: sid, text });
      return session(sid);
    };
    const work = async () => (await detail()).fix!.work;
    const rows = async () => (await work())!.rows.map((r) => [r.n, r.do, r.why, r.done]);
    const choose = (comment: string, o: { do?: boolean; why?: string }) => call<{ rows: Row[] }>('reviews.fixChoose', { id: id(), comment, ...o });
    /** Do what I chose, to the end of the agent's turn */
    const go = async () => {
      const r = await call<{ comments: number }>('reviews.fixDo', { id: id() });
      const s = await session((await work())!.session);
      return { ...r, s };
    };
    /** the Git panel beside the conversation in Review */
    const at = async () => {
      const w = (await work())!;
      return { project: w.dir, session: w.session };
    };
    const panel = async () => call<Panel>('git.status', await at());
    const commit = async (message = 'fix: const', paths?: string[]) => {
      const who = await at();
      await call('git.stage', { ...who, paths: paths ?? (await panel()).files.map((f) => f.path) });
      return call<Pushed>('git.commit', { ...who, message });
    };
    const push = async (o: Record<string, unknown> = {}) => call<Pushed>('git.push', { ...(await at()), ...o });
    /** Push and answer: the window first, then sent as it shows them */
    const send = async (edit: (a: Ask['rows'][number]) => { done: boolean; why?: string } | undefined = (r) => (r.done ? { done: true } : r.do === false && r.why ? { done: false, why: r.why } : undefined)) => {
      const q = await push();
      assert.ok(q.answers, JSON.stringify(q));
      return push({ answers: q.answers.rows.flatMap((r) => {
        const a = edit(r);
        return a ? [{ id: r.id, ...a }] : [];
      }) });
    };
    const nowWorks = async () => (await call<Now>('reviews.now')).fixes.filter((f) => f.id === id());
    /** from the button to the commit: weighed, done as proposed */
    const fixed = async () => {
      const r = await fix();
      await go();
      assert.equal((await commit()).ok, true);
      return r;
    };

    before(async () => {
      kit = await desktopAgentKit(`k-mrfix-${kind}`);
      host = await fakeHost(kind, { files: FILES });
      svc = kit.service({ reviewListTtlMs: 0 });
      await call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...host.access() } });
    });
    after(async () => {
      await kit.close();
      await host.close();
    });
    beforeEach(async () => {
      for (const p of await call<Projects>('projects.list')) await call('projects.remove', { path: p.path });
      host.failPosts = undefined;
      iid++;
      branch = `feat/twice-${iid}`;
      host.commit(branch, { 'src/math.js': TWICE }, 'Add twice');
      host.open({ iid, title: `Add twice ${iid}`, description: 'Doubles a number.', author: 'ali', branch });
      host.say(iid, 'ayse', 'var → const: twice is never reassigned', { path: 'src/math.js', line: 2 });
      host.say(iid, 'ayse', 'Add a thrice too');
      [d1, d2] = (await threads()) as [string, string];
      kit.script = ({ user, step }) => {
        // it tries to change the file at once: refused – this turn only reads
        if (user.includes('# Review comments on the merge request')) return [write('src/math.js', 'too early\n')][step] ?? say('I looked.\n\nComment 1: do – make it const\nComment 2: skip – nobody needs it');
        if (user.includes('# What I chose')) return [write('src/math.js', FIXED)][step] ?? say('It is const now.\n\nComment 1: done');
        return say('OK');
      };
    });

    it('from the button to the end: weighed with nothing changed, chosen, done, committed, pushed to the branch, answered – then the work and its tree are gone and the merge request is still there', async () => {
      const dir = await mine(branch);
      writeFileSync(join(dir, 'notes.md'), 'mine\n');
      assert.deepEqual((await detail()).fix, { waiting: [d1, d2] });
      assert.deepEqual(await nowWorks(), []);
      const r = await fix();
      assert.equal(r.comments, 2);
      const s = await session(r.session);
      assert.notEqual(s.project, dir);
      assert.ok(s.project.startsWith(kit.home), 'a work tree of Kurultay\'s, though the folder is on the branch');
      assert.equal(s.turns[0].weigh, true);
      const told = s.turns[0].text;
      assert.ok(told.startsWith(MR_REVIEW_NOTE));
      assert.match(told, /Doubles a number\./);
      assert.match(told, /## Comment 1 on src\/math\.js line 2[\s\S]*» 2 \| export var twice[\s\S]*var → const/);
      assert.match(told, /## Comment 2 on the merge request\n\n[^\n]*Add a thrice too/);
      assert.equal(text(join(s.project, 'src/math.js')), TWICE, 'the first turn only reads');
      // a work in the list of all work; not a session of the project
      assert.deepEqual((await nowWorks()).map((f) => [f.iid, f.session, f.status, f.title]), [[iid, r.session, 'done', `Add twice ${iid}`]]);
      assert.deepEqual((await call<Projects>('projects.list')).flatMap((p) => p.sessions), []);
      // the agent's proposal is the choice until the person says otherwise
      const w = (await work())!;
      assert.deepEqual((await detail()).fix!.waiting, [], 'with the agent');
      assert.deepEqual([w.session, w.dir, w.running, w.todo], [r.session, s.project, false, 1]);
      assert.deepEqual(w.rows.map((x) => [x.id, x.n, x.by, x.agent, x.do, x.why, x.done]), [[d1, 1, 'Ayse', 'make it const', true, undefined, undefined], [d2, 2, 'Ayse', 'nobody needs it', false, 'nobody needs it', undefined]]);
      let p = await panel();
      assert.deepEqual([p.flow.branch, p.flow.asks, p.flow.change, p.flow.create, p.flow.finish, p.flow.mr?.label, p.flow.push.on], [branch, false, false, undefined, undefined, `!${iid}`, false]);
      const d = await go();
      assert.equal(d.comments, 1);
      const chose = d.s.turns.at(-1)!.text;
      assert.match(chose, /Do these comments, and only these:\n- Comment 1 \(src\/math\.js:2\): var → const/);
      assert.match(chose, /Leave these as they are:\n- Comment 2 \(general\): Add a thrice too – my reason: nobody needs it/);
      assert.deepEqual(await rows(), [[1, true, undefined, true], [2, false, 'nobody needs it', undefined]]);
      await assert.rejects(call('reviews.fixDo', { id: id() }), /no comment is on Do it/);
      p = await panel();
      assert.deepEqual([p.files.map((f) => f.path), p.flow.push.on, p.flow.push.text, p.flow.note], [['src/math.js'], false, 'Push and answer (2)', `Commit first. Push sends to ${branch} and answers the comments.`]);
      await assert.rejects(push(), /Commit first/);
      const was = tip();
      const c = await commit();
      assert.deepEqual([c.ok, c.ask], [true, undefined], 'the branch is known: not asked');
      p = await panel();
      assert.deepEqual([p.flow.push.on, p.flow.push.text, p.flow.note], [true, 'Push and answer (2)', '']);
      // what will be written is shown first: nothing is sent by the first press
      const q = await push();
      assert.deepEqual([q.ok, q.answers!.label, q.answers!.branch, q.answers!.commits, q.answers!.files, q.answers!.canSayDone], [false, `!${iid}`, branch, 1, 0, true]);
      assert.deepEqual([tip(), host.replies(iid).size], [was, 0]);
      const u = await send();
      assert.deepEqual([u.ok, u.closed, u.text], [true, true, `1 commit pushed to ${branch}, 2 comments answered. The work is closed.`], u.error);
      const sha = tip();
      assert.equal(`${onServer('src/math.js')}\n`, FIXED);
      assert.equal(host.git(['rev-parse', `refs/heads/${branch}~1`], host.bare), was, 'one commit on top');
      assert.deepEqual(host.replies(iid), new Map([[d1, doneIn(sha, 'src/math.js')], [d2, notDone('nobody needs it')]]));
      // closed: the work tree, the conversation and the row in the left panel are gone; the merge request is not
      assert.equal(existsSync(s.project), false);
      assert.deepEqual(await nowWorks(), []);
      await assert.rejects(call('sessions.get', { id: r.session }));
      const after = await detail();
      assert.deepEqual(after.fix, { waiting: [] }, 'answered: nothing waits');
      assert.equal(after.discussions.length, 2, 'a click shows its comments');
      assert.ok(after.discussions.every((x) => x.notes.length === 2), 'with the answers');
      assert.ok((await call<{ items: Array<{ id: string }> }>('reviews.list', { refresh: true })).items.some((m) => m.id === id()), 'still in the list');
      assert.equal(git(dir, 'worktree', 'list').trim().split('\n').length, 1);
      assert.deepEqual([text(join(dir, 'notes.md')), text(join(dir, 'src/math.js')), git(dir, 'rev-parse', 'HEAD').trim()], ['mine\n', TWICE, was], 'the folder is as it was');
    });

    it('pushed to a merge request Kurultay has reviewed: it is changed since the review at once, not only when the server names the new commit', async () => {
      const state = join(kit.home, 'reviews', 'state');
      mkdirSync(state, { recursive: true });
      const [project, n] = id().split('!') as [string, string];
      writeFileSync(join(state, `${id().replace(/[^A-Za-z0-9._-]/g, '_')}.json`), JSON.stringify({ id: id(), projectId: project, iid: Number(n), project: 'team/app', title: 'Add twice', webUrl: '', status: 'published', mode: 'manual', startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), sha: tip(), languages: [], skills: [], files: 1, added: 1, removed: 1, findings: [], summaryPublished: true }));
      const groups = async () => [(await call<{ group: string }>('reviews.get', { id: id(), refresh: true })).group, (await call<{ items: Array<{ id: string; group: string }> }>('reviews.list', { refresh: true })).items.find((m) => m.id === id())!.group];
      await mine();
      assert.deepEqual(await groups(), ['reviewed', 'reviewed']);
      await fixed();
      assert.deepEqual(await groups(), ['reviewed', 'reviewed']);
      assert.equal((await send()).ok, true);
      // (GitLab's server of the test names the new commit only when it is told to)
      assert.deepEqual(await groups(), ['changed', 'changed']);
      const old = tip(`${branch}~1`);
      await call('reviews.start', { id: id() });
      await new Promise((r) => setTimeout(r, 300));
      host.git(['fetch', '-q', 'origin']);
      host.git(['branch', '-f', branch, `origin/${branch}`]);
      host.sync(iid);
      const review = await until(async () => { const d = await detail() as Detail & { running: boolean; review?: { sha: string; since?: string; error?: string } }; return d.running ? undefined : d.review; }, 60_000, 'the end of the review');
      assert.deepEqual([review.sha, review.since, review.error], [tip(), old, undefined], 'what was pushed is reviewed, not the commit before it once more');
    });

    it('a reviewer writes again after the answers: that comment waits, and Fix with AI begins a new work on it alone', async () => {
      await mine(branch);
      const r = await fixed();
      assert.equal((await send()).closed, true);
      host.reply(iid, d1, 'ayse', 'Thanks');
      assert.deepEqual((await detail()).fix!.waiting, [d1], 'any new word waits, until the thread is resolved');
      host.resolve(iid, d1);
      assert.deepEqual((await detail()).fix!.waiting, []);
      host.say(iid, 'ayse', 'A test as well, please');
      const d3 = await third();
      assert.deepEqual((await detail()).fix!.waiting, [d3]);
      host.sync(iid);
      const again = await fix();
      assert.notEqual(again.session, r.session);
      const w = (await work())!;
      assert.deepEqual([again.comments, w.rows.map((x) => [x.id, x.n])], [1, [[d3, 1]]]);
      assert.equal(text(join(w.dir, 'src/math.js')), FIXED, 'on the branch as it is now');
    });

    it('Kurultay\'s own record of its answers is gone (.kurultay was taken away): what it answered does not wait once more; a new word of the reviewer does', async () => {
      await mine(branch);
      await fixed();
      assert.equal((await send()).closed, true);
      rmSync(join(kit.home, 'mr-answers.json'));
      assert.deepEqual((await detail()).fix!.waiting, []);
      host.reply(iid, d2, 'ayse', 'I still need it');
      assert.deepEqual((await detail()).fix!.waiting, [d2]);
      host.sync(iid);
      const again = await fix();
      const told = (await session(again.session)).turns[0].text;
      assert.match(told, /Add a thrice too[^]*\n\nKurultay: [^]*\n\nAyse: I still need it/, 'its answer stands under its name in the thread');
    });

    it('resolved threads, and the closing note of a Kurultay review, are not handed over; with nothing waiting it says so', async () => {
      await mine(branch);
      host.say(iid, 'ozkan', '## Kurultay review\n\nAll in all fine.\n\n<sub>— Kurultay</sub>');
      host.resolve(iid, d1);
      assert.deepEqual((await detail()).fix!.waiting, [d2]);
      await fix();
      assert.deepEqual((await work())!.rows.map((r) => r.id), [d2]);
      await choose(d2, { do: false, why: 'no' });
      assert.equal((await send()).closed, true);
      await assert.rejects(call('reviews.fix', { id: id() }), new RegExp(`no comment waits on the ${word}`));
      assert.deepEqual(await nowWorks(), []);
    });

    it('the person\'s choices: the other way round, their own reason, a reason taken out; kept while the agent talks, and not to be changed while it works', async () => {
      await mine();
      const r = await fix();
      assert.deepEqual((await choose(d1, { do: false, why: 'we keep var here' })).rows.map((x) => [x.do, x.why]), [[false, 'we keep var here'], [false, 'nobody needs it']]);
      assert.deepEqual((await choose(d2, { do: true })).rows.map((x) => x.do), [false, true]);
      kit.script = ({ user }) => say(/What I chose/.test(user) ? 'Comment 2: done' : 'As I said:\nComment 1: do – make it const\nComment 2: skip – nobody needs it');
      await tell(r.session, 'Why would you skip 2?');
      assert.deepEqual(await rows(), [[1, false, 'we keep var here', undefined], [2, true, undefined, undefined]], 'a proposal said again does not turn a choice');
      const chose = (await go()).s.turns.at(-1)!.text;
      assert.match(chose, /only these:\n- Comment 2 [\s\S]*Leave these as they are:\n- Comment 1 .* – my reason: we keep var here/);
      assert.deepEqual(await rows(), [[1, false, 'we keep var here', undefined], [2, true, undefined, true]]);
      await choose(d1, { why: '' });
      assert.deepEqual((await rows())[0], [1, false, '', undefined]);
      await assert.rejects(choose('d-none', { do: true }), /not with the agent/);
      // while it works
      let letGo!: () => void;
      const held = new Promise<void>((x) => (letGo = x));
      kit.script = () => ({ content: 'OK', after: held });
      await call('sessions.send', { id: r.session, text: 'Look again' });
      setTimeout(letGo, 15_000).unref();
      assert.equal((await nowWorks())[0]!.status, 'running');
      await assert.rejects(choose(d1, { do: true }), /the agent is working/);
      await assert.rejects(call('reviews.fixDo', { id: id() }), /the agent is working/);
      await assert.rejects(push(), /the agent is working/);
      await assert.rejects(call('reviews.fixStop', { id: id() }), /the agent is working/);
      letGo();
      await session(r.session);
    });

    it('the agent does not end with the line for a comment: done as far as is known, said in the window; it says "not done": the reason is its own', async () => {
      await mine();
      await fix();
      await choose(d2, { do: true });
      kit.script = ({ user, step }) => (/What I chose/.test(user) ? [write('src/math.js', FIXED)][step] ?? say('Made it const.\n\nComment 2: not done – the file is generated') : say('OK'));
      await go();
      assert.deepEqual(await rows(), [[1, true, undefined, true], [2, false, 'the file is generated', undefined]]);
      await commit();
      await send();
      assert.equal(host.replies(iid).get(d2), notDone('the file is generated'));
      assert.match(host.replies(iid).get(d1)!, /^Yapıldı \(/);
    });

    it('only reasons: nothing to commit, the answers are sent alone and the work closes', async () => {
      await mine();
      const r = await fix();
      await choose(d1, { do: false, why: 'taste' });
      const p = await panel();
      assert.deepEqual([p.flow.push.on, p.flow.push.text], [true, 'Answer (2)']);
      const was = tip();
      const q = await push();
      assert.deepEqual([q.answers!.commits, q.answers!.canSayDone], [0, false]);
      await assert.rejects(push({ answers: [{ id: d1, done: true }] }), /"Done" names the commit it was done in – commit the changes first/);
      assert.equal(host.replies(iid).size, 0);
      const u = await send();
      assert.deepEqual([u.closed, u.text], [true, '2 comments answered. The work is closed.']);
      assert.equal(tip(), was);
      assert.deepEqual(host.replies(iid), new Map([[d1, notDone('taste')], [d2, notDone('nobody needs it')]]));
      await assert.rejects(call('sessions.get', { id: r.session }));
    });

    it('skipped without a reason: nothing is written on it and it waits on the merge request again; the work closes', async () => {
      await mine();
      await fixed();
      await choose(d2, { do: false, why: '' });
      const u = await send();
      assert.deepEqual([u.closed, u.text], [true, `1 commit pushed to ${branch}, 1 comment answered. The work is closed.`]);
      assert.deepEqual([[...host.replies(iid).keys()], (await detail()).fix], [[d1], { waiting: [d2] }]);
    });

    it('pushed while a comment is still to do, or a file is not committed: what is ready is sent, the work stays open and says why; then the rest', async () => {
      await mine();
      const r = await fixed();
      const dir = (await at()).project;
      await choose(d2, { do: true });
      writeFileSync(join(dir, 'left.js'), 'left\n');
      const q = await push();
      assert.deepEqual([q.answers!.files, q.answers!.rows.map((x) => !!x.done)], [1, [true, false]]);
      const u = await send();
      assert.deepEqual([u.ok, u.closed, u.text], [true, undefined, `1 commit pushed to ${branch}, 1 comment answered. The work stays open: 1 comment to go.`]);
      assert.deepEqual((await work())!.rows.map((x) => [x.id, x.n, x.do]), [[d2, 2, true]], 'its number stays');
      kit.script = ({ user, step }) => (/What I chose/.test(user) ? [write('src/thrice.js', 'export {};\n')][step] ?? say('Comment 2: done') : say('OK'));
      assert.match((await go()).s.turns.at(-1)!.text, /Do these comments, and only these:\n- Comment 2 /);
      await commit('feat: thrice', ['src/thrice.js']);
      const v = await send();
      assert.deepEqual([v.closed, v.text], [undefined, `1 commit pushed to ${branch}, 1 comment answered. The work stays open: 1 file not committed.`]);
      assert.ok(existsSync(join(dir, 'left.js')));
      assert.equal((await nowWorks()).length, 1);
      // the file goes: nothing is left to send, and the work can be stopped
      rmSync(join(dir, 'left.js'));
      assert.deepEqual(await call('reviews.fixStop', { id: id() }), { ok: true });
      assert.equal(existsSync(dir), false);
      await assert.rejects(call('sessions.get', { id: r.session }));
    });

    it('commits of a second round with no comment left: pushed with nothing asked', async () => {
      await mine();
      await fixed();
      const dir = (await at()).project;
      writeFileSync(join(dir, 'left.js'), 'left\n');
      assert.equal((await send()).closed, undefined);
      await commit('chore: left', ['left.js']);
      const p = await panel();
      assert.deepEqual([p.flow.push.on, p.flow.push.text], [true, 'Push 1']);
      const u = await push();
      assert.deepEqual([u.answers, u.closed], [undefined, true], u.error);
      assert.equal(onServer('left.js'), 'left');
    });

    it('the project is open on any branch, clean or not: always a work tree; the folder, its branch and its changes stay', async () => {
      const dir = await mine();
      writeFileSync(join(dir, 'notes.md'), 'mine\n');
      const r = await fixed();
      assert.notEqual((await session(r.session)).project, dir);
      assert.equal((await send()).closed, true);
      assert.equal(`${onServer('src/math.js')}\n`, FIXED);
      assert.deepEqual([git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), text(join(dir, 'notes.md')), status(dir, '--porcelain').trim(), git(dir, 'branch', '--list', branch).trim()], ['main', 'mine\n', 'M notes.md', '']);
    });

    it('another session works in the project\'s folder meanwhile: the fix does not wait for it', async () => {
      const dir = await mine(branch);
      let letGo!: () => void;
      const held = new Promise<void>((r) => (letGo = r));
      const before = kit.script;
      kit.script = (o) => (/HOLD/.test(o.user) ? { content: 'held', after: held } : before(o));
      const other = await call<{ id: string }>('sessions.start', { project: dir, text: 'HOLD' });
      // (let go in any case: a check that fails must not leave the turn waiting)
      setTimeout(letGo, 20_000).unref();
      await fixed();
      assert.equal((await send()).closed, true);
      letGo();
      await session(other.id);
    });

    it('the project is not open: its repository is downloaded in the background and not listed under Projects; the next time it is there', async () => {
      const r = await fix();
      const s = await session(r.session);
      git(s.project, 'config', 'user.name', 't');
      git(s.project, 'config', 'user.email', 't@t');
      assert.deepEqual(await call<Projects>('projects.list'), []);
      const home = s.mr.home;
      assert.ok(home.startsWith(kit.home), home);
      assert.ok(!git(s.project, 'config', '--list').includes(host.token), 'no token on the disk');
      assert.equal(status(s.project, '--porcelain').trim(), '', 'Kurultay\'s own files are not among the changes');
      await go();
      await commit();
      assert.equal((await send()).closed, true);
      assert.equal(`${onServer('src/math.js')}\n`, FIXED);
      assert.equal(existsSync(s.project), false);
      host.sync(iid);
      host.say(iid, 'ayse', 'One more');
      const again = await session((await fix()).session);
      assert.deepEqual([again.mr.home, again.project], [home, s.project]);
      assert.equal(text(join(again.project, 'src/math.js')), FIXED);
    });

    it('a download that fails leaves nothing behind and can be tried again', async () => {
      const dir = join(kit.home, 'reviews', 'repos');
      rmSync(dir, { recursive: true, force: true });
      // (the server answers, its git does not give the repository)
      const moved = `${host.bare}-away`;
      if (kind === 'azure') host.git(['config', 'http.uploadpack', 'false'], host.bare);
      else renameSync(host.bare, moved);
      try {
        await assert.rejects(call('reviews.fix', { id: id() }), /git clone/);
      } finally {
        if (kind === 'azure') host.git(['config', '--unset', 'http.uploadpack'], host.bare);
        else renameSync(moved, host.bare);
      }
      assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []);
      assert.deepEqual((await detail()).fix, { waiting: [d1, d2] });
      assert.equal((await fix()).comments, 2);
    });

    it('a new comment while the work goes on: it waits, and Fix with AI hands it to the same agent, numbered on, with the work so far as it is', async () => {
      await mine();
      const r = await fix();
      await go();
      host.say(iid, 'ayse', 'A test as well, please');
      const d3 = await third();
      const f = (await detail()).fix!;
      assert.deepEqual([f.waiting, f.work!.rows.length], [[d3], 2]);
      kit.script = () => say('Comment 3: do – add a test');
      const again = await fix();
      assert.deepEqual([again.session, again.comments], [r.session, 1]);
      assert.deepEqual(await rows(), [[1, true, undefined, true], [2, false, 'nobody needs it', undefined], [3, true, undefined, undefined]]);
      assert.equal(text(join((await at()).project, 'src/math.js')), FIXED, 'the work so far stays');
      await assert.rejects(call('reviews.fix', { id: id() }), /with the agent already/);
    });

    it('somebody pushes meanwhile: another file – taken in, nothing of theirs is lost; the same lines – nothing is sent, no comment is answered, and it says so', async () => {
      await mine();
      await fixed();
      const dir = (await at()).project;
      writeFileSync(join(dir, 'src/ölçü.js'), 'ours\n');
      await commit('feat: ours');
      host.commit(branch, { 'src/other.js': 'theirs\n' }, 'Theirs');
      host.sync(iid);
      const q = await push();
      assert.equal(q.answers!.commits, 2, 'the ones of ours');
      writeFileSync(join(dir, 'left.js'), 'left\n');
      const u = await send();
      assert.equal(u.ok, true, u.error);
      assert.match(u.text!, /^2 commits pushed/);
      assert.equal(onServer('src/other.js'), 'theirs');
      assert.equal(`${onServer('src/math.js')}\n`, FIXED);
      assert.equal(host.replies(iid).get(d1), doneIn(tip(), 'src/math.js', 'src/ölçü.js'), 'only what we changed is named');
      // again, now in the same file
      host.git(['fetch', '-q', 'origin']);
      host.git(['branch', '-f', branch, `origin/${branch}`]);
      host.say(iid, 'ayse', 'And this');
      await fix();
      host.commit(branch, { 'src/math.js': 'theirs too\n' }, 'Theirs 2');
      host.sync(iid);
      writeFileSync(join(dir, 'src/math.js'), 'ours\n');
      await commit('fix: ours', ['src/math.js']);
      const theirs = tip();
      const n = host.replies(iid).size;
      await assert.rejects(send(() => ({ done: true })), /do not go together with yours: [\s\S]*Nothing was sent – ask the agent to merge refs\/kurultay\/mr-fix/);
      assert.deepEqual([tip(), host.replies(iid).size, text(join(dir, 'src/math.js')), status(dir, '--porcelain').trim()], [theirs, n, 'ours\n', '?? left.js']);
      assert.deepEqual([(await panel()).flow.push.on, (await panel()).flow.push.text], [true, 'Push 1'], 'the commit is still to go');
    });

    it('a push the server refuses: no comment is answered, the commit stays, and Push tries again', async () => {
      await mine();
      await fixed();
      const hook = join(host.bare, 'hooks', 'pre-receive');
      mkdirSync(join(host.bare, 'hooks'), { recursive: true });
      writeFileSync(hook, '#!/bin/sh\necho "You are not allowed to push" >&2\nexit 1\n', { mode: 0o755 });
      try {
        const u = await send();
        assert.equal(u.ok, false);
        assert.match(u.error!, /not allowed to push|pre-receive|rejected/);
      } finally {
        rmSync(hook);
      }
      assert.deepEqual([host.replies(iid).size, (await panel()).flow.push.text, (await work())!.rows.length], [0, 'Push and answer (2)', 2]);
      const u = await send();
      assert.deepEqual([u.closed, host.replies(iid).size], [true, 2]);
    });

    it('answers the server refuses: the push is not repeated, the comments stay with the work and are answered the next time', async () => {
      await mine();
      await fixed();
      host.failPosts = 500;
      const u = await send();
      assert.deepEqual([u.ok, u.closed], [false, undefined]);
      assert.match(u.error!, new RegExp(`^1 commit pushed to ${branch}, but 2 answers could not be written: `));
      const sent = tip();
      host.failPosts = undefined;
      const p = await panel();
      assert.deepEqual([(await work())!.rows.map((x) => x.id), p.flow.push.on, p.flow.push.text], [[d1, d2], true, 'Answer (2)']);
      const v = await send();
      assert.deepEqual([v.closed, v.text], [true, '2 comments answered. The work is closed.']);
      assert.equal(tip(), sent);
      assert.match(host.replies(iid).get(d1)!, new RegExp(`^Yapıldı \\(${sent.slice(0, 8)}\\)\\.`));
    });

    it(`the ${word} is merged meanwhile: nothing is sent; Fix with AI is not there any more, and the work can be stopped`, async () => {
      await mine();
      const r = await fixed();
      const was = tip();
      host.shut(iid);
      const who = { project: (await session(r.session)).project, session: r.session };
      const q = await call<Pushed>('git.push', who);
      await assert.rejects(call('git.push', { ...who, answers: q.answers!.rows.map((x) => ({ id: x.id, done: true })) }), /nothing was sent/);
      assert.deepEqual([tip(), host.replies(iid).size], [was, 0]);
      const stop = await call<{ ok: boolean; unsent?: string }>('reviews.fixStop', { id: id() });
      assert.deepEqual(stop, { ok: false, unsent: '1 commit not pushed' }, 'asked first: it is only here');
      assert.ok(existsSync(who.project));
      assert.deepEqual(await call('reviews.fixStop', { id: id(), force: true }), { ok: true });
      assert.equal(existsSync(who.project), false);
      assert.deepEqual(await nowWorks(), []);
    });

    it('stopped with nothing done: it goes at once, and its comments wait again', async () => {
      await mine();
      await fix();
      assert.deepEqual(await call('reviews.fixStop', { id: id() }), { ok: true });
      assert.deepEqual((await detail()).fix, { waiting: [d1, d2] });
      await assert.rejects(call('reviews.fixStop', { id: id() }), /nobody works on these comments/);
      await assert.rejects(choose(d1, { do: true }), /nobody works on the comments/);
    });

    it('a new, a deleted and a renamed file are committed as ticked; a file left out stays', async () => {
      await mine();
      await fix();
      const dir = (await at()).project;
      writeFileSync(join(dir, 'src/new ş.js'), 'new\n');
      writeFileSync(join(dir, 'left.js'), 'left\n');
      rmSync(join(dir, 'notes.md'));
      renameSync(join(dir, 'README.md'), join(dir, 'READ.md'));
      const was = tip();
      await commit('chore: files', ['src/new ş.js', 'notes.md', 'README.md', 'READ.md']);
      assert.equal((await push({ answers: [] })).ok, true);
      assert.deepEqual(host.git(['-c', 'core.quotepath=off', 'diff', '--name-status', '--no-renames', was, `refs/heads/${branch}`], host.bare).split('\n').sort(), ['A\tREAD.md', 'A\tsrc/new ş.js', 'D\tREADME.md', 'D\tnotes.md']);
      assert.equal(status(dir, '--porcelain').trim(), '?? left.js');
      assert.equal(host.replies(iid).size, 0, 'no answer given: none written');
    });

    it('a merge request from a fork: its branch is read from and pushed to the fork, never to the project; a folder on a branch of the same name is not taken for it', async () => {
      const dir = await mine(branch);
      const fork = host.fork(iid);
      const main = host.git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'], host.bare);
      await fixed();
      assert.equal(status(dir, '--porcelain').trim(), '');
      assert.equal((await send()).closed, true);
      assert.equal(`${onServer('src/math.js', branch, fork)}\n`, FIXED);
      assert.equal(host.git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'], host.bare), main);
    });

    it('the app is closed and opened again in the middle: the comments, the choices and the commit are there, and Push goes on', async () => {
      await mine();
      await fixed();
      await choose(d2, { do: false, why: 'my own reason' });
      const old = svc;
      svc = kit.service({ reviewListTtlMs: 0 });
      try {
        assert.deepEqual(await rows(), [[1, true, undefined, true], [2, false, 'my own reason', undefined]]);
        assert.equal((await nowWorks()).length, 1);
        assert.equal((await send()).closed, true);
        assert.equal(host.replies(iid).get(d2), notDone('my own reason'));
      } finally {
        await svc.dispose();
        svc = old;
      }
    });

    it('the work\'s folder was deleted by hand: Fix with AI begins again, one work only', async () => {
      const app = svc;
      // (its agent ends when it has nothing to do – on Windows the folder cannot be deleted before)
      svc = kit.service({ reviewListTtlMs: 0, agentIdleMs: 20 });
      try {
        await mine();
        const r = await fix();
        const dir = (await at()).project;
        await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
        assert.deepEqual([(await detail()).fix, await nowWorks()], [{ waiting: [d1, d2] }, []], 'its comments wait again');
        host.say(iid, 'ayse', 'One more');
        const again = await fix();
        assert.notEqual(again.session, r.session);
        assert.deepEqual([(await nowWorks()).map((f) => f.session), text(join(dir, 'src/math.js'))], [[again.session], TWICE]);
        assert.deepEqual((await work())!.rows.map((x) => x.n), [1, 2, 3], 'every comment again');
      } finally {
        await svc.dispose();
        svc = app;
      }
    });

    it('an ended work left something of its folder (a program had it open): the next one is not stopped by it, and is not made of it', async () => {
      await mine();
      await fixed();
      const { project: dir } = await at();
      assert.equal((await send()).closed, true);
      const next = async (left: Record<string, string>) => {
        for (const [f, content] of Object.entries(left)) {
          mkdirSync(dirname(join(dir, f)), { recursive: true });
          writeFileSync(join(dir, f), content);
        }
        host.sync(iid);
        host.say(iid, 'ayse', 'One more');
        await fix();
        const w = (await at()).project;
        assert.deepEqual([text(join(w, 'src/math.js')), status(w, '--porcelain')], [FIXED, ''], 'the branch, whole');
        await call('reviews.fixStop', { id: id(), force: true });
        return w;
      };
      assert.equal(await next({ 'src/math.js': 'half', 'build/held.bin': 'x' }), dir, 'the same place, emptied');
      // one git does not know any more: whose files these are is not known – they stay
      const other = await next({ '.git': 'gitdir: /nowhere\n', 'build/held.bin': 'x' });
      assert.notEqual(other, dir);
      assert.deepEqual([existsSync(other), text(join(dir, 'build/held.bin'))], [false, 'x']);
    });

    it('a work tree that was cut off in its making (the computer went down) is not taken for a whole one: every file would look deleted', async () => {
      await mine();
      await fixed();
      const { project: dir } = await at();
      const home = dirname(git(dir, 'rev-parse', '--path-format=absolute', '--git-common-dir').trim());
      assert.equal((await send()).closed, true);
      host.sync(iid);
      host.say(iid, 'ayse', 'One more');
      // (as git leaves it: named, locked, its files and its index not written)
      git(home, 'worktree', 'add', '-q', '--detach', '--no-checkout', dir, 'HEAD');
      const admin = git(dir, 'rev-parse', '--absolute-git-dir').trim();
      writeFileSync(join(admin, 'locked'), 'initializing');
      rmSync(join(admin, 'index'), { force: true });
      await fix();
      const w = (await at()).project;
      assert.deepEqual([w, text(join(w, 'src/math.js')), status(w, '--porcelain')], [dir, FIXED, '']);
    });

    it('Fix with AI pressed twice at once: one work', async () => {
      await mine();
      const both = await Promise.allSettled([call<Started>('reviews.fix', { id: id() }), call<Started>('reviews.fix', { id: id() })]);
      assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
      const ok = both.find((x): x is PromiseFulfilledResult<Started> => x.status === 'fulfilled')!;
      await session(ok.value.session);
      await until(async () => ((await work())?.rows.length === 2 ? true : undefined), 10_000, 'the comments with the agent');
      assert.equal((await nowWorks()).length, 1);
    });

    it('a small model\'s own form of answering: its words stand on the card and nothing is chosen for the person; a comment it says nothing of is named. Skip with no reason stays that – the agent reports on it and changes its line all the same: the card says so, and nothing is written on it', async () => {
      await mine();
      kit.script = ({ user, step }) => (/# Review comments/.test(user) ? say('**Comment 1 (satır 2):** `twice` hiç yeniden atanmıyor, `const` olmalı.\n\nHepsi bu.')
        : /What I chose/.test(user) ? [write('src/math.js', FIXED), write('src/thrice.js', 'export {};\n')][step] ?? say('Comment 1: not done – İstenmedi.\nComment 2: done') : say('OK'));
      await fix();
      const first = (await work())!;
      assert.deepEqual(first.rows.map((x) => [x.n, x.agent, x.do, x.silent]), [[1, '`twice` hiç yeniden atanmıyor, `const` olmalı.', undefined, undefined], [2, undefined, undefined, true]]);
      assert.equal(first.todo, 0);
      await choose(d1, { do: false });
      await choose(d2, { do: true });
      assert.match((await go()).s.turns.at(-1)!.text, /only these:\n- Comment 2 [\s\S]*Leave these as they are:\n- Comment 1 \(src\/math\.js:2\): var → const: twice is never reassigned\n/);
      assert.deepEqual((await work())!.rows.map((x) => [x.n, x.do, x.why, x.done, x.anyway]), [[1, false, '', undefined, 'line'], [2, true, undefined, true, undefined]]);
      await commit();
      assert.equal((await panel()).flow.push.text, 'Push and answer (1)');
      const u = await send();
      assert.deepEqual([u.closed, u.text], [true, `1 commit pushed to ${branch}, 1 comment answered. The work is closed.`], u.error);
      assert.deepEqual([[...host.replies(iid).keys()], (await detail()).fix], [[d2], { waiting: [d1] }]);
    });

    it('the reviews are written in English: so are the answers, and the person\'s own words stay as they are', async () => {
      await mine();
      await call('settings.save', { values: { 'review.language': 'English' } });
      try {
        await fixed();
        await choose(d2, { why: 'Gerek yok' });
        assert.equal((await send()).closed, true);
        assert.deepEqual(host.replies(iid), new Map([[d1, `Done in ${tip().slice(0, 8)}: \`src/math.js\`.${SIGN}`], [d2, `Not changed: Gerek yok${SIGN}`]]));
      } finally {
        await call('settings.save', { values: { 'review.language': 'Turkish' } });
      }
    });

    it('closing words are said of no comment; one written after another was answered has a number of its own, and nothing said before is said of it', async () => {
      await mine();
      kit.script = ({ user, step }) => (/# Review comments/.test(user) ? say('Comment 1: I am not sure about it.\nComment 2: do – add thrice\nComment 1: a constant would do.\nDone.')
        : /What I chose/.test(user) ? [write('src/thrice.js', 'export {};\n')][step] ?? say('Comment 2: done\n\nNot done: I could not run the tests.') : say('OK'));
      await fix();
      assert.deepEqual(await rows(), [[1, undefined, undefined, undefined], [2, true, undefined, undefined]]);
      await go();
      await commit('feat: thrice');
      const u = await send();
      assert.equal(u.text, `1 commit pushed to ${branch}, 1 comment answered. The work stays open: 1 comment to go.`, u.error);
      assert.deepEqual([...host.replies(iid)], [[d2, doneIn(tip(), 'src/thrice.js')]]);
      host.say(iid, 'ayse', 'Document the function twice');
      kit.script = () => say('Comment 3: the name twice should be documented.');
      await fix();
      assert.match((await session((await work())!.session)).turns.at(-1)!.text, /^## Comment 3 on the merge request$/m);
      assert.deepEqual((await work())!.rows.map((x) => [x.n, x.do, x.done, x.agent]), [[1, undefined, undefined, 'a constant would do.'], [3, undefined, undefined, 'the name twice should be documented.']]);
      await call('reviews.fixStop', { id: id() });
    });

    it('the model\'s window is too small for the agent: said at once in the words of the other screens – nothing is made for it, and nothing is taken for asked', async () => {
      await mine();
      const file = join(kit.home, 'config.json');
      const was = readFileSync(file, 'utf8');
      const window = (contextWindow: number) => writeFileSync(file, JSON.stringify({ ...JSON.parse(was), endpoints: [{ name: 'e', baseUrl: kit.mock.url, apiKey: 'x', models: [{ id: 'm1', contextWindow }] }] }));
      const small = async () => ({ message: (await call<{ text: string }>('agents.window', { work: 'session' })).text });
      const trees = () => (existsSync(join(kit.home, 'mr-work')) ? readdirSync(join(kit.home, 'mr-work')).sort() : []);
      const before = trees();
      try {
        window(8192);
        assert.match((await small()).message, /^m1's context window is 8K tokens, OpenCode needs about 12K for a session/);
        await assert.rejects(call('reviews.fix', { id: id() }), await small());
        assert.deepEqual([await nowWorks(), trees()], [[], before]);
        window(65_536);
        await fix();
        window(8192);
        await assert.rejects(call('reviews.fixDo', { id: id() }), await small());
        assert.deepEqual([await rows(), (await session((await work())!.session)).mr.round.map((c) => c.asked)], [[[1, true, undefined, undefined], [2, false, 'nobody needs it', undefined]], [undefined, undefined]]);
      } finally {
        writeFileSync(file, was);
      }
      await call('reviews.fixStop', { id: id() });
    });

    it('a comment on Skip from an older commit, whose line has another number now: the agent changed the line of that number, and the card says nothing of it', async () => {
      await mine();
      const older = host.commit(branch, { 'src/f.js': 'const b = 1;\nreturn null;\n' }, 'Add f');
      await detail();
      host.say(iid, 'ayse', 'Why null here?', { path: 'src/f.js', line: 2, head: older });
      host.commit(branch, { 'src/f.js': 'const a = 1;\nreturn null;\nconst b = 1;\nreturn null;\n' }, 'Add a');
      const d3 = await third();
      kit.script = ({ user, step }) => (/What I chose/.test(user) ? [write('src/f.js', 'const a = 1;\nreturn a;\nconst b = 1;\nreturn null;\n')][step] ?? say('Comment 1: done') : say('Comment 1: do'));
      await fix();
      await choose(d3, { do: false });
      await go();
      assert.deepEqual((await work())!.rows.map((x) => [x.n, x.do, x.anyway]), [[1, true, undefined], [2, undefined, undefined], [3, false, undefined]]);
      await call('reviews.fixStop', { id: id(), force: true });
    });

    it('its target is changed on the server while the work goes on: the panel names the one it has now', async () => {
      await mine();
      await fix();
      const goes = async () => { const { flow } = await panel(); return [flow.mr?.label, flow.into]; };
      assert.deepEqual(await goes(), [`!${iid}`, 'main']);
      host.commit('release', { 'notes.md': 'release\n' }, 'Release', 'main');
      host.retarget(iid, 'release');
      await call('reviews.list', { refresh: true });
      assert.deepEqual(await goes(), [`!${iid}`, 'release']);
      await call('reviews.fixStop', { id: id() });
    });
  });
}
