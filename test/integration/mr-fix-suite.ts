import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MrWork } from '../../src/desktop/mr-fix.js';
import { MR_REVIEW_NOTE } from '../../src/integrations/jira-worker.js';
import { desktopAgentKit, git, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { fakeHost, type FakeHost, type HostKind } from '../fake-git-host.js';
import { tmpProject } from '../helpers.js';

/**
 * Fix with AI on a merge request of no Jira issue, against each git server: its comments go to a session of the project
 * – the folder open in Kurultay (on the branch, on another one, with changes of the person's), a work tree beside it, or
 * a clone when the project is not open; the agent weighs them first and changes nothing; Update merge request commits
 * the chosen files, pushes them to the merge request's own branch and answers each comment as decided. What must never
 * happen: a change of the person's lost or sent, somebody's commit overwritten, a comment answered for work not pushed.
 */

const MATH = 'export const add = (a, b) => a + b;\n';
const TWICE = `${MATH}export var twice = (a) => a * 2;\n`;
const FIXED = `${MATH}export const twice = (a) => a * 2;\n`;
const FILES = { 'src/math.js': MATH, 'README.md': '# app\n', 'notes.md': 'one\n' };
const SIGN = '\n\n— Kurultay';

type Fix = { waiting: string[]; inWork: string[]; session?: string; phase?: string };
type Detail = { fix?: Fix; jira?: unknown; discussions: Array<{ id: string; notes: Array<{ body: string }> }> };
type Place = { comments: number; branch: string; ask: boolean; projects: Array<{ path: string; branch?: string; changes: number; remote?: string; ready: boolean }> };
type Started = { session: string; comments: number; place: string; cloned: boolean };
type Info = { ahead: number; elsewhere?: string; files: Array<{ path: string; status: string; yours?: boolean }>; message: string; comments: Array<{ id: string; n: number; done?: boolean; why?: string }> };
type Done = { sha?: string; pushed: boolean; answered: number; left: number; failed: string[] };
type Projects = Array<{ path: string; managed: boolean; sessions: Array<{ id: string; mr?: string; tree?: boolean }> }>;
type MrSession = Session & { mr: MrWork; project: string };

export function mrFixSuite(kind: HostKind): void {
  describe(`desktop service: Fix with AI on a merge request of no Jira issue (${kind})`, () => {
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
    const fix = async (at?: { dir: string; place: string }) => {
      const r = await call<Started>('reviews.fix', { id: id(), ...(at ? { at } : {}) });
      await session(r.session);
      return r;
    };
    const tell = async (sid: string, text = 'Do 1, not 2') => {
      await call('sessions.send', { id: sid, text });
      return session(sid);
    };
    const info = (sid: string) => call<Info>('sessions.mrInfo', { id: sid });
    const update = (sid: string, o: Record<string, unknown> = {}) => call<Done>('sessions.mrUpdate', { id: sid, ...o });
    const said = async (sid: string) => (await info(sid)).comments.map((c) => ({ id: c.id, done: c.done === true, ...(c.why ? { why: c.why } : {}) }));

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
        if (user.includes('# Review comments on the merge request')) return [write('src/math.js', 'too early\n')][step] ?? say('Comment 1: better.\nComment 2: not better.');
        if (/Do 1, not 2/.test(user)) return [write('src/math.js', FIXED)][step] ?? say('It is const now.\n\nComment 1: done\nComment 2: not done – nobody needs it');
        return say('OK');
      };
    });

    it('the project is open, on the branch and clean: no question; weighed first with nothing changed; Update pushes one commit to the branch and answers each comment; the next message tells the agent', async () => {
      const dir = await mine(branch);
      const place = await call<Place>('reviews.fixPlace', { id: id() });
      assert.equal(place.ask, false);
      assert.equal(place.comments, 2);
      assert.deepEqual((await detail()).fix, { waiting: [d1, d2], inWork: [] });
      const r = await fix();
      assert.deepEqual([r.comments, r.place, r.cloned], [2, 'project', false]);
      const s = await session(r.session);
      assert.equal(s.project, dir);
      assert.equal(s.turns[0].weigh, true);
      assert.ok(s.turns[0].text.startsWith(MR_REVIEW_NOTE));
      assert.match(s.turns[0].text, /Doubles a number\./);
      assert.match(s.turns[0].text, /## Comment 1 on src\/math\.js line 2[\s\S]*» 2 \| export var twice[\s\S]*var → const/);
      assert.match(s.turns[0].text, /## Comment 2 on the merge request\n\n[^\n]*Add a thrice too/);
      assert.equal(readFileSync(join(dir, 'src/math.js'), 'utf8'), TWICE, 'the first turn only reads');
      assert.deepEqual((await detail()).fix, { waiting: [], inWork: [d1, d2], session: r.session });
      await assert.rejects(call('reviews.fix', { id: id() }), /with their session already/);
      await tell(r.session);
      const i = await info(r.session);
      assert.deepEqual(i.files, [{ path: 'src/math.js', status: 'M' }]);
      assert.deepEqual(i.comments.map((c) => [c.n, c.done, c.why]), [[1, true, undefined], [2, false, 'nobody needs it']]);
      const was = tip();
      const u = await update(r.session, { files: ['src/math.js'], message: 'fix: const', answers: await said(r.session) });
      assert.deepEqual([u.pushed, u.answered, u.left, u.failed], [true, 2, 0, []]);
      assert.equal(`${onServer('src/math.js')}\n`, FIXED);
      assert.equal(host.git(['rev-parse', `refs/heads/${branch}~1`], host.bare), was, 'one commit on top');
      assert.equal(host.git(['log', '-1', '--format=%s', `refs/heads/${branch}`], host.bare), 'fix: const');
      assert.deepEqual(host.replies(iid), new Map([[d1, `Done in ${u.sha!.slice(0, 8)}: \`src/math.js\`.${SIGN}`], [d2, `Not changed: nobody needs it${SIGN}`]]));
      assert.equal(git(dir, 'status', '-sb', '--porcelain').trim(), `## ${branch}...origin/${branch}`, 'the folder knows it is pushed');
      assert.deepEqual((await detail()).fix, { waiting: [], inWork: [], session: r.session }, 'answered: nothing waits');
      await tell(r.session, 'Thanks');
      assert.match(JSON.stringify(kit.turns.at(-1)!.messages.at(-1)), new RegExp(`committed and pushed to ${branch}`));
      await assert.rejects(update(r.session, { files: [] }), /nothing has changed and no comment is answered/);
    });

    it('a reviewer writes again after the answers: only that comment waits, and it goes into the same session', async () => {
      await mine(branch);
      const r = await fix();
      await tell(r.session);
      await update(r.session, { answers: await said(r.session) });
      // thanks after the answer waits, until the reviewer resolves the thread
      host.reply(iid, d1, 'ayse', 'Thanks');
      assert.deepEqual((await detail()).fix!.waiting, [d1]);
      host.resolve(iid, d1);
      assert.deepEqual((await detail()).fix!.waiting, []);
      host.say(iid, 'ayse', 'A test as well, please');
      const d3 = (await threads()).at(-1)!;
      assert.deepEqual((await detail()).fix!.waiting, [d3]);
      const again = await fix();
      assert.equal(again.session, r.session);
      assert.equal(again.comments, 1);
      const i = await info(r.session);
      assert.deepEqual(i.comments.map((c) => [c.id, c.n, c.done]), [[d3, 1, undefined]], 'what was said of the earlier Comment 1 is not its word');
    });

    it('resolved threads, and the closing note of a Kurultay review, are not handed over', async () => {
      host.say(iid, 'ozkan', '## Kurultay review\n\nAll in all fine.\n\n<sub>— Kurultay</sub>');
      host.resolve(iid, d1);
      assert.deepEqual((await detail()).fix!.waiting, [d2]);
    });

    it('open on another branch with changes: asked; Work tree leaves the folder, its branch and its changes alone, and pushes to the branch', async () => {
      const dir = await mine();
      writeFileSync(join(dir, 'notes.md'), 'mine\n');
      const place = await call<Place>('reviews.fixPlace', { id: id() });
      assert.equal(place.ask, true);
      assert.deepEqual(place.projects.map((p) => [p.path, p.branch, p.changes, p.ready]), [[dir, 'main', 1, false]]);
      await assert.rejects(call('reviews.fix', { id: id() }), /choose where the work is done/);
      const r = await fix({ dir, place: 'tree' });
      const s = await session(r.session);
      assert.notEqual(s.project, dir);
      assert.ok(s.project.startsWith(kit.home), s.project);
      assert.equal(readFileSync(join(s.project, 'src/math.js'), 'utf8'), TWICE);
      const listed = (await call<Projects>('projects.list')).find((p) => p.path === dir)!;
      assert.deepEqual(listed.sessions.map((x) => [x.id, x.mr, x.tree]), [[r.session, `!${iid}`, true]], 'listed under its project');
      await tell(r.session);
      assert.deepEqual((await info(r.session)).files, [{ path: 'src/math.js', status: 'M' }]);
      const u = await update(r.session, { answers: await said(r.session) });
      assert.equal(u.pushed, true);
      assert.equal(`${onServer('src/math.js')}\n`, FIXED);
      assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
      assert.equal(readFileSync(join(dir, 'notes.md'), 'utf8'), 'mine\n');
      assert.equal(git(dir, 'status', '--porcelain').trim(), 'M notes.md');
      // deleted: its work tree goes, everything of it is on the server
      const gone = await call<{ kept?: string }>('sessions.remove', { id: r.session });
      assert.equal(gone.kept, undefined);
      assert.equal(existsSync(s.project), false);
      assert.equal(git(dir, 'worktree', 'list').trim().split('\n').length, 1);
    });

    it('a work tree with work that is on no server is kept when its session is deleted, and the next Fix goes on in it', async () => {
      const dir = await mine();
      const r = await fix({ dir, place: 'tree' });
      const s = await tell(r.session);
      const gone = await call<{ kept?: string }>('sessions.remove', { id: r.session });
      assert.equal(gone.kept, s.project);
      assert.equal(readFileSync(join(s.project, 'src/math.js'), 'utf8'), FIXED);
      assert.deepEqual((await detail()).fix!.waiting, [d1, d2], 'its comments wait again');
      const again = await fix({ dir, place: 'tree' });
      assert.equal((await session(again.session)).project, s.project);
      assert.equal(readFileSync(join(s.project, 'src/math.js'), 'utf8'), FIXED);
    });

    it('the branch is checked out in the folder with changes: a work tree can still be made', async () => {
      const dir = await mine(branch);
      writeFileSync(join(dir, 'notes.md'), 'mine\n');
      assert.equal((await call<Place>('reviews.fixPlace', { id: id() })).ask, true);
      const r = await fix({ dir, place: 'tree' });
      await tell(r.session);
      assert.equal((await update(r.session, { answers: [] })).pushed, true);
      assert.equal(readFileSync(join(dir, 'src/math.js'), 'utf8'), TWICE);
    });

    it('open on another branch with changes, In project: the folder is switched, the changes go along and are neither checked nor sent – staged ones stay staged', async () => {
      const dir = await mine();
      writeFileSync(join(dir, 'notes.md'), 'mine\n');
      writeFileSync(join(dir, 'README.md'), '# staged\n');
      git(dir, 'add', 'README.md');
      const r = await fix({ dir, place: 'project' });
      assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), branch);
      await tell(r.session);
      assert.deepEqual((await info(r.session)).files.map((f) => [f.path, f.yours === true]).sort(), [['README.md', true], ['notes.md', true], ['src/math.js', false]]);
      const was = tip();
      await update(r.session, { answers: await said(r.session) });
      assert.equal(host.git(['diff', '--name-only', was, `refs/heads/${branch}`], host.bare), 'src/math.js');
      assert.equal(git(dir, 'status', '--porcelain'), 'M  README.md\n M notes.md\n');
    });

    it('In project, a change that the switch would lose: nothing is switched, it says why', async () => {
      const dir = await mine();
      writeFileSync(join(dir, 'src/math.js'), 'mine\n');
      await assert.rejects(call('reviews.fix', { id: id(), at: { dir, place: 'project' } }), /could not be switched[\s\S]*commit or put aside your changes there first, or choose Work tree/);
      assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
      assert.equal(readFileSync(join(dir, 'src/math.js'), 'utf8'), 'mine\n');
      assert.deepEqual((await detail()).fix, { waiting: [d1, d2], inWork: [] });
    });

    it('In project, the folder is behind the server: brought up to it; gone apart from it: refused', async () => {
      const dir = await mine(branch);
      host.commit(branch, { 'src/more.js': 'export {};\n' }, 'More');
      host.sync(iid);
      const r = await fix();
      assert.ok(existsSync(join(dir, 'src/more.js')));
      await call('sessions.remove', { id: r.session });
      git(dir, 'commit', '-q', '--allow-empty', '-m', 'mine');
      host.commit(branch, { 'src/more2.js': 'export {};\n' }, 'More 2');
      host.sync(iid);
      const head = git(dir, 'rev-parse', 'HEAD');
      await assert.rejects(call('reviews.fix', { id: id() }), /have gone apart/);
      assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
    });

    it('another session works in the folder: In project is refused, Work tree is not', async () => {
      const dir = await mine();
      let go!: () => void;
      const held = new Promise<void>((r) => (go = r));
      const before = kit.script;
      kit.script = (o) => (/HOLD/.test(o.user) ? { content: 'held', after: held } : before(o));
      const other = await call<{ id: string }>('sessions.start', { project: dir, text: 'HOLD' });
      // (let go in any case: a check that fails must not leave the turn waiting)
      setTimeout(go, 15_000).unref();
      await assert.rejects(call('reviews.fix', { id: id(), at: { dir, place: 'project' } }), /a session works in app now/);
      assert.equal((await fix({ dir, place: 'tree' })).place, 'tree');
      go();
      await session(other.id);
    });

    it('the project is not open: it is downloaded as a project of its own on the branch; the next time it is used again; deleting it deletes the clone', async () => {
      const place = await call<Place>('reviews.fixPlace', { id: id() });
      assert.deepEqual([place.ask, place.projects], [false, []]);
      const r = await fix();
      assert.equal(r.cloned, true);
      const s = await session(r.session);
      const p = (await call<Projects>('projects.list')).find((x) => x.path === s.project)!;
      assert.equal(p.managed, true);
      assert.equal(git(s.project, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), branch);
      assert.ok(!git(s.project, 'config', '--list').includes(host.token), 'no token on the disk');
      assert.equal(git(s.project, 'status', '--porcelain').trim(), '', 'Kurultay\'s own files are not among the changes');
      await tell(r.session);
      await update(r.session, { answers: await said(r.session) });
      assert.equal(`${onServer('src/math.js')}\n`, FIXED);
      host.say(iid, 'ayse', 'One more');
      assert.equal((await call<Place>('reviews.fixPlace', { id: id() })).ask, false);
      assert.deepEqual([(await fix()).session], [r.session]);
      await call('projects.remove', { path: s.project });
      assert.equal(existsSync(s.project), false);
    });

    it('a download that fails leaves nothing behind and can be tried again', async () => {
      const dir = join(kit.home, 'mr-projects');
      const had = existsSync(dir) ? readdirSync(dir) : [];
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
      for (const n of (existsSync(dir) ? readdirSync(dir) : []).filter((x) => !had.includes(x))) assert.deepEqual(readdirSync(join(dir, n)), []);
      assert.equal((await fix()).cloned, true);
    });

    it('somebody pushes meanwhile: another file – taken in, nothing of theirs is lost; the same file – nothing is sent, no comment is answered', async () => {
      const dir = await mine(branch);
      const r = await fix();
      await tell(r.session);
      host.commit(branch, { 'src/other.js': 'theirs\n' }, 'Theirs');
      host.sync(iid);
      const u = await update(r.session, { answers: await said(r.session) });
      assert.equal(u.pushed, true);
      assert.equal(onServer('src/other.js'), 'theirs');
      assert.equal(`${onServer('src/math.js')}\n`, FIXED);
      assert.ok(existsSync(join(dir, 'src/other.js')));
      // again, now in the same file
      host.git(['fetch', '-q', 'origin']);
      host.git(['branch', '-f', branch, `origin/${branch}`]);
      host.commit(branch, { 'src/math.js': 'theirs too\n' }, 'Theirs 2');
      host.sync(iid);
      host.say(iid, 'ayse', 'And this');
      writeFileSync(join(dir, 'src/math.js'), 'ours\n');
      const theirs = tip();
      const n = host.replies(iid).size;
      await assert.rejects(update(r.session, { files: ['src/math.js'] }), /new commits on the server that change the same files – nothing was sent/);
      assert.equal(tip(), theirs);
      assert.equal(host.replies(iid).size, n);
      assert.equal(readFileSync(join(dir, 'src/math.js'), 'utf8'), 'ours\n');
    });

    it('a push the server refuses: no comment is answered, the commit stays, and Update tries again', async () => {
      const dir = await mine(branch);
      const r = await fix();
      await tell(r.session);
      const hook = join(host.bare, 'hooks', 'pre-receive');
      mkdirSync(join(host.bare, 'hooks'), { recursive: true });
      writeFileSync(hook, '#!/bin/sh\necho "You are not allowed to push" >&2\nexit 1\n', { mode: 0o755 });
      const answers = await said(r.session);
      try {
        await assert.rejects(update(r.session, { answers }), new RegExp(`${branch} could not be pushed: [\\s\\S]*no comment was answered; the commit stays here`));
      } finally {
        rmSync(hook);
      }
      assert.equal(host.replies(iid).size, 0);
      assert.equal(git(dir, 'status', '--porcelain').trim(), '');
      const i = await info(r.session);
      assert.deepEqual([i.ahead, i.files.length, i.comments.length], [1, 0, 2]);
      const u = await update(r.session, { answers });
      assert.deepEqual([u.pushed, u.answered], [true, 2]);
    });

    it('answers the server refuses: the push is not repeated, the comments stay with the session and are answered the next time', async () => {
      await mine(branch);
      const r = await fix();
      await tell(r.session);
      const answers = await said(r.session);
      host.failPosts = 500;
      const u = await update(r.session, { answers });
      assert.deepEqual([u.pushed, u.answered, u.failed.length], [true, 0, 2]);
      const at = tip();
      host.failPosts = undefined;
      assert.deepEqual((await detail()).fix!.inWork, [d1, d2]);
      const v = await update(r.session, { answers });
      assert.deepEqual([v.pushed, v.answered], [false, 2]);
      assert.equal(tip(), at);
      assert.match(host.replies(iid).get(d1)!, new RegExp(`^Done in ${at.slice(0, 8)}`));
    });

    it('a comment not done with no reason: nothing is written on it and it waits again; answers alone need no change', async () => {
      await mine(branch);
      const r = await fix();
      const was = tip();
      const u = await update(r.session, { files: [], answers: [{ id: d1, done: false, why: 'taste' }, { id: d2, done: false }] });
      assert.deepEqual([u.pushed, u.answered, u.left], [false, 1, 1]);
      assert.equal(tip(), was);
      assert.deepEqual([...host.replies(iid)], [[d1, `Not changed: taste${SIGN}`]]);
      assert.deepEqual((await detail()).fix, { waiting: [d2], inWork: [], session: r.session });
    });

    it('In project, the folder on another branch meanwhile: the Git tab still shows the merge request\'s branch, and a message switches the folder back first and tells the agent', async () => {
      const dir = await mine(branch);
      const r = await fix();
      git(dir, 'checkout', '-q', 'main');
      writeFileSync(join(dir, 'other.md'), 'other work\n');
      type St = { branch: string; files: unknown[]; away?: { on: string } };
      const st = await call<St>('git.status', { project: dir, session: r.session });
      assert.deepEqual([st.branch, st.away, st.files], [branch, { on: 'main' }, []]);
      assert.equal((await call<St>('git.status', { project: dir })).branch, 'main', 'the project itself: as it is');
      await tell(r.session);
      assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), branch);
      assert.match(JSON.stringify(kit.turns.at(-1)!.messages), new RegExp(`Meanwhile this folder was on the branch main[^]*on ${branch} again, where !${iid} is worked on`));
      assert.equal(readFileSync(join(dir, 'src/math.js'), 'utf8'), FIXED);
      assert.equal(readFileSync(join(dir, 'other.md'), 'utf8'), 'other work\n');
      // a change the switch would lose: the turn ends with what git says, nothing is moved
      git(dir, 'stash', '-q');
      git(dir, 'checkout', '-q', 'main');
      writeFileSync(join(dir, 'src/math.js'), 'mine\n');
      const s = await tell(r.session, 'Go on');
      assert.equal(s.status, 'failed');
      assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
      assert.equal(readFileSync(join(dir, 'src/math.js'), 'utf8'), 'mine\n');
    });

    it('the folder is on another branch at Update: refused, nothing is committed', async () => {
      const dir = await mine(branch);
      const r = await fix();
      git(dir, 'checkout', '-q', 'main');
      writeFileSync(join(dir, 'notes.md'), 'x\n');
      const head = git(dir, 'rev-parse', 'HEAD');
      assert.equal((await info(r.session)).elsewhere, 'main');
      await assert.rejects(update(r.session, { files: ['notes.md'] }), new RegExp(`is on main now, not on ${branch}`));
      assert.equal(git(dir, 'rev-parse', 'HEAD'), head);
    });

    it(`the ${word} is merged meanwhile: nothing is sent, and it takes no more comments`, async () => {
      await mine(branch);
      const r = await fix();
      await tell(r.session);
      const was = tip();
      host.shut(iid);
      await assert.rejects(update(r.session, { answers: await said(r.session) }));
      assert.equal(tip(), was);
      assert.equal(host.replies(iid).size, 0);
    });

    it('a new, a deleted and a renamed file are committed as chosen; a file left out stays', async () => {
      const dir = await mine(branch);
      const r = await fix();
      writeFileSync(join(dir, 'src/new ş.js'), 'new\n');
      writeFileSync(join(dir, 'left.js'), 'left\n');
      rmSync(join(dir, 'notes.md'));
      git(dir, 'mv', 'README.md', 'READ.md');
      const was = tip();
      await update(r.session, { files: ['src/new ş.js', 'notes.md', 'READ.md'], answers: [] });
      assert.deepEqual(host.git(['-c', 'core.quotepath=off', 'diff', '--name-status', '--no-renames', was, `refs/heads/${branch}`], host.bare).split('\n').sort(), ['A\tREAD.md', 'A\tsrc/new ş.js', 'D\tREADME.md', 'D\tnotes.md']);
      assert.equal(git(dir, 'status', '--porcelain').trim(), '?? left.js');
    });

    it('a merge request from a fork: its branch is read from and pushed to the fork, never to the project; In project is not offered', async () => {
      const dir = await mine();
      const fork = host.fork(iid);
      const main = host.git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'], host.bare);
      const place = await call<Place>('reviews.fixPlace', { id: id() });
      assert.deepEqual(place.projects.map((p) => [p.path, p.remote]), [[dir, undefined]]);
      await assert.rejects(call('reviews.fix', { id: id(), at: { dir, place: 'project' } }), /a fork app has no remote for/);
      const r = await fix({ dir, place: 'tree' });
      await tell(r.session);
      assert.equal((await update(r.session, { answers: await said(r.session) })).pushed, true);
      assert.equal(`${onServer('src/math.js', branch, fork)}\n`, FIXED);
      assert.equal(host.git(['for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'], host.bare), main);
    });

    it('after the app is opened again the session still has its comments, and Update goes on', async () => {
      await mine(branch);
      const r = await fix();
      await tell(r.session);
      const second = kit.service({ reviewListTtlMs: 0 });
      const i = (await second.call('sessions.mrInfo', { id: r.session })) as Info;
      assert.deepEqual(i.comments.map((c) => [c.id, c.done]), [[d1, true], [d2, false]]);
      const u = (await second.call('sessions.mrUpdate', { id: r.session, answers: i.comments.map((c) => ({ id: c.id, done: !!c.done, ...(c.why ? { why: c.why } : {}) })) })) as Done;
      assert.deepEqual([u.pushed, u.answered], [true, 2]);
    });

    it('Fix with AI pressed twice at once: one session', async () => {
      await mine(branch);
      const both = await Promise.allSettled([call<Started>('reviews.fix', { id: id() }), call<Started>('reviews.fix', { id: id() })]);
      assert.deepEqual(both.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
      const ok = both.find((x): x is PromiseFulfilledResult<Started> => x.status === 'fulfilled')!;
      await session(ok.value.session);
      await until(async () => ((await detail()).fix!.inWork.length === 2 ? true : undefined), 10_000, 'the comments with the session');
    });
  });
}
