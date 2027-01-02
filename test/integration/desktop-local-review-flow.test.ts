import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { LocalReviewState } from '../../src/desktop/local-review.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, git, reviewerTurn, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * What becomes of a local review: Apply and Fix with AI go on in the conversation that made the change – in one of the
 * review's own when the person made it by hand – in the person's folder and on its branch; the agent weighs a finding
 * before anything changes; Commit and Push are those of the Git panel. Once every finding was applied, fixed or skipped
 * and all of it is on the server, the review goes – and never before: not with a finding open, a fix not committed, a
 * commit not pushed or a fix lying in a stash. (The conversation of a Jira issue: desktop-flow-review.test.ts.)
 */

type Finding = LocalReviewState['findings'][number];
type Answer = LocalReviewState & { session: string; done?: number };
type Look = Session & { local?: { root: string; total: number; left: number }; title: string; project: string };
type Pushed = { ok: boolean; text?: string; ask?: { name: string; on?: string } };

const APP = 'export const min = (a, b) => (a < b ? b : a);\nexport const max = (a, b) => (a > b ? b : a);\nexport const sum = (a, b) => a - b;\n';
const text = (p: string) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

describe('a local review, from its findings to the server', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  let root = '';
  let bare = '';
  let review: (step: number) => MockReply | undefined = () => undefined;
  const call = <T>(method: string, params: Record<string, unknown> = {}) => svc.call(method, params) as Promise<T>;
  const get = async () => (await call<{ review: LocalReviewState | null }>('local.get', { root })).review;
  const look = (id: string) => call<Look>('sessions.get', { id });
  const ended = async (id: string) => (await kit.ended(svc, id)) as Look;
  const finding = (path: string, line: number, comment: string, suggestion?: string): MockReply => ({ content: '', toolCall: { name: 'review_comment', args: { path, line, severity: 'minor', comment, ...(suggestion === undefined ? {} : { suggestion }) } } });
  const finish: MockReply = { content: '', toolCall: { name: 'finish', args: { summary: 'read' } } };
  /** a review with these findings, to its end (`scope`: of the branch against another one; else of what is not committed) */
  const reviewedIn = async (scope: { scope?: string; target?: string }, ...found: MockReply[]) => {
    review = (step) => [...found, finish][step];
    await call('local.start', { root, ...scope });
    await until(async () => (await get())?.status !== 'running' || undefined, 60_000, 'the review');
    const st = await get();
    assert.equal(st?.findings.length, found.length, JSON.stringify(st?.error));
    return st!;
  };
  const reviewed = (...found: MockReply[]) => reviewedIn({}, ...found);
  const states = async () => (await get())?.findings.map((f: Finding) => f.state);
  const commit = async (who: Record<string, unknown>, pick: Record<string, unknown> = {}) => {
    await call('git.stage', { project: root, ...who, paths: git(root, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean).map((l) => l.slice(3)), on: true });
    return call<Pushed>('git.commit', { project: root, ...who, message: 'fix: the review', ...pick });
  };
  const push = (who: Record<string, unknown> = {}) => call<Pushed>('git.push', { project: root, ...who });
  const FIX_MIN = finding('app.js', 1, 'min gives the larger one.\nLook at the sign.', 'export const min = (a, b) => (a < b ? a : b);');
  const FIX_MAX = finding('app.js', 2, 'max gives the smaller one.', 'export const max = (a, b) => (a > b ? a : b);');
  const NO_FIX = finding('app.js', 3, 'sum subtracts.');

  before(async () => {
    kit = await desktopAgentKit('k-local-flow');
    svc = kit.service();
    await call('settings.save', { access: { baseUrl: kit.mock.url, apiKey: '', models: ['m1'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });
  });
  after(() => kit.close());
  beforeEach(async () => {
    kit.script = ({ req }) => reviewerTurn(req, /You review a change in a project/, (step) => review(step));
    // a project with its server; the work is on dev, a branch others share: app.js is changed, not committed
    bare = tmpProject({}, { prefix: 'k-local-flow-bare-' });
    git(bare, 'init', '-q', '--bare', '-b', 'dev');
    root = tmpProject({ 'app.js': '// nothing yet\n', 'README.md': '# app\n' }, { prefix: 'k-local-flow-proj-' });
    git(root, 'init', '-q', '-b', 'dev');
    git(root, 'config', 'user.name', 't');
    git(root, 'config', 'user.email', 't@t');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'one');
    git(root, 'remote', 'add', 'origin', bare);
    git(root, 'push', '-q', '-u', 'origin', 'dev');
    writeFileSync(join(root, 'app.js'), APP);
    await call('projects.add', { path: root });
  });

  /** a session of the project whose agent writes this file (none: it only answers) */
  const worked = async (path?: string, content = `${path}\n`) => {
    kit.script = ({ step, req }) => reviewerTurn(req, /You review a change in a project/, (n) => review(n)) ?? (path && step === 0 ? write(path, content) : say('Written.'));
    const { id } = await call<{ id: string }>('sessions.start', { project: root, text: `Work on ${path ?? 'nothing'}` });
    await ended(id);
    return id;
  };

  it('what a session of the project made: Apply and Fix with AI go on in that session, Commit there asks for the branch as in the project, once, and the push ends the review', async () => {
    git(root, 'checkout', '-q', '--', '.');
    const id = await worked('app.js', APP);
    // (neither one that changed something else – its file is gone again – nor one that only talked)
    await worked('other.js');
    rmSync(join(root, 'other.js'));
    await worked();
    const st = await reviewed(FIX_MIN, FIX_MAX, NO_FIX);
    assert.equal(st.session, id);
    assert.deepEqual([(await call<Answer>('local.apply', { root, finding: 'f1' })).session, (await call<Answer>('local.applyAll', { root })).session, (await call<Answer>('local.toAgent', { root, finding: 'f3' })).session], [id, id, id]);
    const s = await ended(id);
    assert.deepEqual([s.title, s.turns.map((t) => [t.text.split('\n')[0], !!t.told, !!t.weigh])], ['Work on app.js', [['Work on app.js', false, false], ['Apply a fix of the local review', true, false], ['Apply a fix of the local review', true, false], ['A review of the changes not committed yet found this:', false, true]]]);
    assert.deepEqual(s.local, { root, total: 3, left: 1 }, 'the way back to the review');
    await call('local.skip', { root, finding: 'f3' });
    const who = { session: id };
    assert.deepEqual([(await commit(who)).ask?.on, (await commit(who, { name: 'fix/both', on: 'dev' })).ok], ['dev', true]);
    assert.match((await push(who)).text ?? '', /The local review is done\.$/);
    // the next review of the same work: still there, and nothing is asked again
    kit.script = ({ step, req }) => reviewerTurn(req, /You review a change in a project/, (n) => review(n)) ?? (step === 0 ? write('app.js', `${text(join(root, 'app.js'))}// more\n`) : say('Written.'));
    await call('sessions.send', { id, text: 'more' });
    await ended(id);
    assert.equal((await reviewed(NO_FIX)).session, id);
    const c = await commit(who);
    assert.deepEqual([c.ok, c.ask], [true, undefined]);
  });

  it('two sessions changed what is reviewed: the last one goes on; its change discarded, the other', async () => {
    git(root, 'checkout', '-q', '--', '.');
    const one = await worked('app.js', APP);
    const two = await worked('app.js', `${APP}// two\n`);
    assert.equal((await reviewed(FIX_MIN)).session, two);
    await call('sessions.discard', { id: two });
    assert.equal(text(join(root, 'app.js')), APP);
    assert.equal((await reviewed(FIX_MIN)).session, one);
  });

  it('a change made by hand after the work of a session was committed: a conversation of the review\'s own; the branch against another one: the session that made it', async () => {
    git(root, 'checkout', '-q', '--', '.');
    git(root, 'checkout', '-q', '-b', 'mine/app');
    const id = await worked('app.js', APP);
    git(root, 'commit', '-qam', 'feat: app', `--date=@${Math.ceil(Date.now() / 1000) + 1} +0000`);
    writeFileSync(join(root, 'app.js'), `${APP}// by hand\n`);
    assert.equal((await reviewed(FIX_MIN)).session, undefined);
    const own = await call<Answer>('local.apply', { root, finding: 'f1' });
    assert.notEqual(own.session, id);
    assert.equal((await look(own.session)).title, 'Local review of mine/app');
    assert.equal((await reviewed(FIX_MAX)).session, own.session, 'the next review by hand: the same one');
    assert.equal((await reviewedIn({ scope: 'branch', target: 'dev' }, FIX_MAX)).session, id);
  });

  it('Apply goes on in a conversation of the project: what was applied is written there, the agent hears of it; committed and pushed, the review goes', async () => {
    await reviewed(FIX_MIN, FIX_MAX);
    const asked = kit.turns.length;
    const a = await call<Answer>('local.apply', { root, finding: 'f1' });
    const s = await look(a.session);
    assert.deepEqual([s.project, s.title, s.running, s.status], [root, 'Local review of dev', false, 'done']);
    assert.deepEqual(s.turns.map((t) => [t.text, t.answer, t.told]), [['Apply a fix of the local review', 'Applied, in the files of your folder:\n\n- `app.js:1` min gives the larger one.\n\nCommit and Push are in the Git panel. What else should change, write here.', true]]);
    assert.deepEqual(s.local, { root, total: 2, left: 1 }, 'the way back: one finding is left');
    assert.equal(kit.turns.length, asked, 'no model was asked for it');
    // the next one: the same conversation
    assert.equal((await call<Answer>('local.apply', { root, finding: 'f2' })).session, a.session);
    assert.deepEqual((await look(a.session)).local, { root, total: 2, left: 0 });
    // the agent hears of both with the next message
    await call('sessions.send', { id: a.session, text: 'and now?' });
    await ended(a.session);
    const heard = String(kit.turns.at(-1)!.messages.at(-1)!.content);
    assert.match(heard, /\[Kurultay\] The person applied a fix of a review of the changes not committed yet: these files are not as you read them before – read them again:\n- `app\.js:1` min gives the larger one\.\n\n\[Kurultay\] The person applied [^]*- `app\.js:2` max gives the smaller one\./);
    assert.match(heard, /and now\?$/);
    // the folder's own flow: dev is shared, so the first commit asks where; the push ends the review
    const who = { session: a.session };
    const q = await commit(who);
    assert.ok(q.ask, JSON.stringify(q));
    assert.equal((await commit(who, { name: 'fix/min-max' })).ok, true);
    assert.deepEqual(await states(), ['applied', 'applied'], 'committed, not on the server yet: it stays');
    const p = await push(who);
    assert.equal(p.ok, true, JSON.stringify(p));
    assert.match(p.text ?? '', / The local review is done\.$/);
    assert.equal(await get(), null);
    const end = await look(a.session);
    assert.equal(end.local, undefined, 'nothing to go back to; the conversation stays');
    assert.equal(end.turns.length, 3);
    assert.match(git(bare, 'show', 'fix/min-max:app.js'), /a < b \? a : b[^]*a > b \? a : b/);
  });

  it('Apply all in one step; a finding still open, or one taken back, keeps the review after the push – skipped, it goes with the next look', async () => {
    await reviewed(FIX_MIN, FIX_MAX, NO_FIX);
    const a = await call<Answer>('local.applyAll', { root });
    assert.equal(a.done, 2);
    const s = await look(a.session);
    assert.equal(s.turns.length, 1);
    assert.equal(s.turns[0]!.text, 'Apply 2 fixes of the local review');
    assert.match(s.turns[0]!.answer!, /- `app\.js:1` min gives the larger one\.\n- `app\.js:2` max gives the smaller one\.\n\nCommit/);
    const who = { session: a.session };
    await commit(who, { stay: true });
    const p = await push(who);
    assert.equal(p.ok, true);
    assert.doesNotMatch(p.text ?? '', /local review/);
    assert.deepEqual(await states(), ['applied', 'applied', 'open']);
    assert.deepEqual((await look(a.session)).local, { root, total: 3, left: 1 });
    // an applied fix is not skipped; an open one is, and back
    await assert.rejects(call('local.skip', { root, finding: 'f1' }), /this fix is applied already – Discard puts it back/);
    await assert.rejects(call('local.skip', { root, finding: 'f9' }), /no such finding/);
    const st = await call<LocalReviewState>('local.skip', { root, finding: 'f3' });
    assert.equal(st.findings[2]!.state, 'skipped');
    assert.equal((await call<LocalReviewState>('local.skip', { root, finding: 'f3', on: false })).findings[2]!.state, 'open');
    assert.deepEqual(await states(), ['applied', 'applied', 'open'], 'taken back: it stays');
    await call('local.skip', { root, finding: 'f3' });
    assert.equal(await get(), null, 'the last one skipped, the rest is on the server');
  });

  it('Fix with AI: it weighs the finding and can change nothing in that turn; the fix comes when the person says so – only then does the push end the review', async () => {
    await reviewed(FIX_MIN, NO_FIX);
    kit.script = ({ step, user, req }) => reviewerTurn(req, /You review a change in a project/, (n) => review(n))
      ?? (/A review of the changes not committed yet found this:/.test(user) ? (step === 0 ? write('app.js', 'too early\n') : say('It is right: sum should add.'))
        : /do it/.test(user) ? (step === 0 ? write('app.js', text(join(root, 'app.js')).replace('a - b', 'a + b')) : say('Done.')) : undefined);
    const a = await call<Answer>('local.toAgent', { root, finding: 'f2' });
    let s = await ended(a.session);
    assert.match(s.turns[0]!.text, /^A review of the changes not committed yet found this:\n\napp\.js:3 \(minor\) – sum subtracts\.\n\nWeigh it first: /);
    assert.match(s.turns[0]!.text, /Change nothing yet: I say then what to do\.\n\nWrite your answer in Turkish\.$/);
    assert.equal(s.turns[0]!.weigh, true);
    assert.equal(s.turns[0]!.answer, 'It is right: sum should add.');
    assert.equal(s.title, 'app.js:3 (minor) – sum subtracts.');
    assert.equal(text(join(root, 'app.js')), APP, 'weighed only: the file is as it was');
    assert.deepEqual(s.local, { root, total: 2, left: 2 }, 'the agent has it, nothing is fixed yet');
    // the other one is applied, committed and pushed: the weighed finding keeps the review
    const who = { session: a.session };
    assert.equal((await call<Answer>('local.apply', { root, finding: 'f1' })).session, a.session, 'one conversation for all of it');
    await commit(who, { stay: true });
    assert.doesNotMatch((await push(who)).text ?? '', /local review/);
    assert.deepEqual(await states(), ['applied', 'sent']);
    // the person says so: the agent changes it
    await call('sessions.send', { id: a.session, text: 'do it' });
    s = await ended(a.session);
    assert.match(text(join(root, 'app.js')), /a \+ b/);
    assert.deepEqual(s.local, { root, total: 2, left: 0 });
    assert.deepEqual(await states(), ['applied', 'sent'], 'not committed yet');
    await commit(who);
    assert.match((await push(who)).text ?? '', /The local review is done\.$/);
    assert.equal(await get(), null);
  });

  it('an agent that ends its turn at what it may not do while it weighs goes on without it, and answers', async () => {
    await reviewed(NO_FIX);
    const users: string[] = [];
    let silent = false;
    kit.script = ({ step, user, req }) => {
      const r = reviewerTurn(req, /You review a change in a project/, (n) => review(n));
      if (r) return r;
      users.push(user.split('\n')[0]!);
      if (!silent && user.startsWith('[Kurultay] `write app.js` was not done: in this turn you only read')) return say('It is right: sum should add.');
      return step ? say('not reached') : { content: '', toolCall: { name: 'write_file', args: { path: 'app.js', content: 'too early\n', stopOnReject: true } } };
    };
    const a = await call<Answer>('local.toAgent', { root, finding: 'f1' });
    let s = await ended(a.session);
    assert.equal(s.turns[0]!.answer, 'It is right: sum should add.');
    assert.equal(users.length, 2);
    // one that says nothing all the same: what it wanted is said for it
    silent = true;
    await call('local.toAgent', { root, finding: 'f1' });
    s = await ended(a.session);
    assert.equal(s.turns.length, 2);
    assert.match(s.turns[1]!.answer ?? '', /^The agent wanted to do `write app\.js` and stopped there: in this turn it only reads\. Say what to do next\.$/);
    assert.equal(users.length, 6, 'told three times, not without end');
    assert.equal(text(join(root, 'app.js')), APP);
  });

  it('two findings to the agent, the second while it weighs the first: weighed too, nothing changes', async () => {
    await reviewed(NO_FIX, finding('app.js', 1, 'min gives the larger one.'));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    kit.script = ({ step, user, req }) => reviewerTurn(req, /You review a change in a project/, (n) => review(n))
      ?? (/A review of /.test(user) ? (step === 0 ? { ...write('app.js', 'too early\n'), after: held } as MockReply : say('Right.')) : undefined);
    const a = await call<Answer>('local.toAgent', { root, finding: 'f1' });
    assert.equal((await call<Answer>('local.toAgent', { root, finding: 'f2' })).session, a.session);
    release();
    const s = await until(async () => {
      const x = await look(a.session);
      return !x.running && x.turns.length === 2 ? x : undefined;
    }, 60_000, 'both weighed');
    assert.deepEqual(s.turns.map((t) => t.weigh), [true, true]);
    assert.equal(text(join(root, 'app.js')), APP);
  });

  it('a fix that is only in a stash, or on another branch than the folder\'s: the review stays', async () => {
    await reviewed(FIX_MIN);
    await call('local.apply', { root, finding: 'f1' });
    // the server has a newer dev; the person puts the work away and takes it
    const other = tmpProject({}, { prefix: 'k-local-flow-other-' });
    git(other, 'clone', '-q', bare, '.');
    writeFileSync(join(other, 'README.md'), '# app\n\nmore\n');
    git(other, 'commit', '-qam', 'readme');
    git(other, 'push', '-q');
    git(root, 'stash', '-q');
    git(root, 'pull', '-q', '--ff-only');
    assert.deepEqual(await states(), ['applied'], 'clean and on the server, but the fix is in the stash');
    // committed on a branch of its own, not pushed; the folder goes back to dev
    git(root, 'checkout', '-q', '-b', 'fix/min');
    git(root, 'stash', 'pop', '-q');
    git(root, 'commit', '-qam', 'fix');
    git(root, 'checkout', '-q', 'dev');
    assert.deepEqual(await states(), ['applied']);
    // pushed from a terminal: seen when the review is opened there
    git(root, 'checkout', '-q', 'fix/min');
    assert.deepEqual(await states(), ['applied'], 'not pushed');
    git(root, 'push', '-q', '-u', 'origin', 'fix/min');
    assert.equal(await get(), null, 'pushed in a terminal');
  });

  it('a fix that puts a line back as it was leaves no change of its file: the review goes with the push of the rest', async () => {
    writeFileSync(join(root, 'app.js'), '// nothing here\n');
    writeFileSync(join(root, 'README.md'), '# app\n\nMath.\n');
    await reviewed(finding('app.js', 1, 'Keep the old words.', '// nothing yet'));
    const a = await call<Answer>('local.apply', { root, finding: 'f1' });
    assert.equal(git(root, 'status', '--porcelain').trim(), 'M README.md');
    await commit({ session: a.session }, { stay: true });
    assert.match((await push({ session: a.session })).text ?? '', /The local review is done\.$/);
  });

  it('Discard is written in the conversation too; the conversation deleted, the next Apply begins another one', async () => {
    await reviewed(FIX_MIN);
    const a = await call<Answer>('local.apply', { root, finding: 'f1' });
    const d = await call<LocalReviewState & { restored: string[] }>('local.discard', { root });
    assert.deepEqual([d.restored, d.findings[0]!.state], [['app.js'], 'open']);
    const s = await look(a.session);
    assert.deepEqual(s.turns.map((t) => t.text), ['Apply a fix of the local review', 'Discard the applied fixes of the local review']);
    assert.match(s.turns[1]!.answer!, /^Put back as before the first fix:\n\n- `app\.js`$/);
    await call('sessions.send', { id: a.session, text: 'and now?' });
    await ended(a.session);
    assert.match(String(kit.turns.at(-1)!.messages.at(-1)!.content), /\[Kurultay\] The person put back the applied fixes of the review – these files are as they were before them:\n- `app\.js`/);
    await call('sessions.remove', { id: a.session });
    const b = await call<Answer>('local.apply', { root, finding: 'f1' });
    assert.notEqual(b.session, a.session);
    assert.deepEqual((await look(b.session)).local, { root, total: 1, left: 0 });
  });

  it('a folder with no commit yet: the review stays until its first commit is on the server', async () => {
    root = tmpProject({ 'app.js': APP }, { prefix: 'k-local-flow-new-' });
    git(root, 'init', '-q', '-b', 'work');
    git(root, 'config', 'user.name', 't');
    git(root, 'config', 'user.email', 't@t');
    git(root, 'remote', 'add', 'origin', bare);
    await call('projects.add', { path: root });
    await reviewed(FIX_MIN);
    const a = await call<Answer>('local.apply', { root, finding: 'f1' });
    assert.equal((await commit({ session: a.session }, { stay: true })).ok, true);
    assert.deepEqual(await states(), ['applied']);
    assert.match((await push({ session: a.session })).text ?? '', /The local review is done\.$/);
    assert.equal(await get(), null);
  });

  it('Kurultay closed and opened again: the conversation still knows its review; a new review starts with every finding open in the same conversation', async () => {
    await reviewed(FIX_MIN, NO_FIX);
    const a = await call<Answer>('local.apply', { root, finding: 'f1' });
    await svc.dispose();
    svc = kit.service();
    const s = await look(a.session);
    assert.deepEqual(s.local, { root, total: 2, left: 1 });
    assert.equal(s.turns[0]!.told, true);
    const st = await reviewed(NO_FIX);
    assert.deepEqual([st.session, st.findings.map((f) => f.state)], [a.session, ['open']]);
    assert.deepEqual((await look(a.session)).local, { root, total: 1, left: 1 });
    // another conversation of the project has nothing to do with it
    const { id } = await call<{ id: string }>('sessions.start', { project: root, text: 'hello' });
    assert.equal((await ended(id)).local, undefined);
  });
});
