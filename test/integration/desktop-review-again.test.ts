import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import type { ReviewState } from '../../src/desktop/reviews.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { fakeHost, type FakeHost } from '../fake-git-host.js';
import { reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * What stays of a merge request's review: what the second look took out, and – when it is reviewed again – what the
 * reviewer is given of the new commits, and what becomes of the review before when the new one does not come to its end.
 */

const home = tmpProject({}, { prefix: 'k-desktop-review-again-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;
mkdirSync(home, { recursive: true });

const MEAN = `"""Marks of a student."""


def mean(marks):
    if not marks:
        return 0
    return sum(marks) / len(marks)


def best(marks):
    return max(marks)
`;

type Detail = { group: string; running: boolean; review?: ReviewState };

describe('desktop service: a review, and the one after it', () => {
  let gl: FakeHost;
  let mock: MockServerHandle;
  /** the reviewer's script: what it does at each step of a turn; `said`: what it was asked last */
  let script: (step: number, said: string) => MockReply | undefined;
  /** the second look's answer (none: every finding is right) */
  let second: ((brief: string) => MockReply | undefined) | undefined;
  const briefs: string[] = [];
  const svcs: DesktopService[] = [];
  const service = async () => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, reviewListTtlMs: 0, reviewLateMs: 500 });
    svcs.push(s);
    await s.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...gl.access(gl.token) } });
    return s;
  };
  const get = (svc: DesktopService, iid: number) => svc.call('reviews.get', { id: gl.id(iid), refresh: true }) as Promise<Detail>;
  const until = async <T>(fn: () => Promise<T | undefined | false>, what: string): Promise<T> => {
    for (const end = Date.now() + 90_000; ;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  const ended = (svc: DesktopService, iid: number) => until(async () => { const d = await get(svc, iid); return !d.running && d; }, 'the end of the review');
  const review = async (svc: DesktopService, iid: number): Promise<ReviewState> => {
    await svc.call('reviews.start', { id: gl.id(iid) });
    return (await ended(svc, iid)).review!;
  };
  const finding = (path: string, line: number, severity: string, comment: string): MockReply => ({ content: '', toolCall: { name: 'review_comment', args: { path, line, severity, comment } } });
  const finish = (summary: string): MockReply => ({ content: '', toolCall: { name: 'finish', args: { summary } } });
  const json = (v: unknown): MockReply => ({ content: `\`\`\`json\n${JSON.stringify(v)}\n\`\`\`` });

  before(async () => {
    gl = await fakeHost('gitlab', { files: { 'README.md': '# app\n\nTools.\n', 'other.txt': 'one\n' }, me: 'ozkan' });
    mock = await startMockServer([{ id: 'reviewer', quality: 'good' as const, tools: true, ctx: 65_536, handler: (r: MockRequest) => {
      const said = String(r.messages[r.messages.map((m) => m.role).lastIndexOf('user')]?.content ?? '');
      const looked = said.startsWith('You check the findings') ? second?.(said) : undefined;
      return looked ?? reviewerTurn(r, /You review a merge request/, (step) => script(step, said), (b) => briefs.push(b));
    } }]);
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
    await gl?.close();
  });

  it('what the second look took out is kept with its reason and never published; the closing word is written again without it', async () => {
    const svc = await service();
    gl.commit('feat/mean', { 'tools/mean.py': MEAN }, 'Mean');
    gl.open({ iid: 1, title: 'Mean', author: 'ali', branch: 'feat/mean' });
    script = (step, said) => (said.startsWith('[Kurultay] The findings were checked once more')
      ? finish('Ortalama ekleniyor.')
      : [finding('tools/mean.py', 7, 'blocker', 'Boş listede sıfıra bölünür.'), finding('tools/mean.py', 11, 'major', 'max() boş listede hata verir.'), finish('Ortalama ekleniyor, 2 ciddi sorun var.')][step]);
    second = () => json({ findings: [{ id: 'F1', verdict: 'wrong', why: '`marks` boşsa bölmeden önce 0 döner', proof: { path: 'tools/mean.py', line: 5, code: 'if not marks:' } }, { id: 'F2', verdict: 'right' }] });
    const st = await review(svc, 1);
    second = undefined;
    assert.equal(st.error, undefined);
    assert.deepEqual(st.findings.map((f) => f.line), [11]);
    assert.match(st.summary!, /^Ortalama ekleniyor\.(?:\n|$)/);
    assert.deepEqual(st.leftOut, [{ path: 'tools/mean.py', line: 7, severity: 'blocker', body: 'Boş listede sıfıra bölünür.', why: '`marks` boşsa bölmeden önce 0 döner' }]);
    assert.equal(((await svc.call('reviews.publish', { id: gl.id(1) })) as ReviewState).status, 'published');
    const sent = gl.posts().map((p) => p.body).join('\n');
    assert.match(sent, /max\(\) boş listede hata verir/);
    assert.doesNotMatch(sent, /sıfıra bölünür|bölmeden önce|2 ciddi/);
  });

  /** a review started, and stopped where `until1` holds: what is shown then */
  const stopped = async (svc: DesktopService, iid: number, at: (st: ReviewState) => boolean): Promise<Detail & { review: ReviewState }> => {
    await svc.call('reviews.start', { id: gl.id(iid) });
    await until(async () => at((await get(svc, iid)).review!), 'the review to work');
    await svc.call('reviews.stop', { id: gl.id(iid) });
    return (await ended(svc, iid)) as Detail & { review: ReviewState };
  };
  const works = (st: ReviewState) => st.status === 'running' && st.phase === 'reviewing';
  const group = async (svc: DesktopService, iid: number) => ((await svc.call('reviews.list', { refresh: true })) as { items: Array<{ iid: number; group: string }> }).items.find((m) => m.iid === iid)?.group;
  /** a reviewer that says nothing until the test is over */
  const silent = (): { reply: MockReply; release: () => void } => {
    let release = () => {};
    const after1 = new Promise<void>((r) => (release = r));
    return { reply: { content: '', after: after1 } as MockReply, release };
  };

  it('stopped before it found anything: it is no draft – nothing to publish, and the merge request is as it was before', async () => {
    const svc = await service();
    gl.commit('feat/stop', { 'tools/mean.py': MEAN }, 'Mean');
    gl.open({ iid: 2, title: 'Mean, stopped', author: 'ali', branch: 'feat/stop' });
    const { reply, release } = silent();
    script = () => reply;
    const d = await stopped(svc, 2, works);
    release();
    assert.deepEqual([d.review.status, d.review.error, d.review.findings.length, d.review.before], ['stopped', 'stopped', 0, undefined]);
    assert.deepEqual([d.group, await group(svc, 2)], ['unreviewed', 'unreviewed']);
    const n = gl.posts().length;
    await assert.rejects(svc.call('reviews.publish', { id: gl.id(2) }), /found nothing to publish – run it again/);
    assert.equal(gl.posts().length, n);
    await svc.call('reviews.discard', { id: gl.id(2) });
    assert.equal((await get(svc, 2)).review, undefined);
  });

  it('its progress names the file a step reads, also when the agent names only its tool at first', async () => {
    const svc = await service();
    gl.commit('feat/steps', { 'tools/mean.py': MEAN }, 'Mean');
    gl.open({ iid: 6, title: 'Mean, its steps', author: 'ali', branch: 'feat/steps' });
    const { reply, release } = silent();
    script = (step) => [{ content: '', toolCall: { name: 'read_file', args: { path: 'tools/mean.py', late: true } } }, { content: '', toolCall: { name: 'read_file', args: { path: 'README.md' } } }, reply][step];
    await svc.call('reviews.start', { id: gl.id(6) });
    const st = await until(async () => { const r = (await get(svc, 6)).review; return r?.activity?.length === 2 && r; }, 'two steps');
    release();
    assert.deepEqual([st.activity, st.steps], [['read tools/mean.py', 'read README.md'], 2]);
    await svc.call('reviews.stop', { id: gl.id(6) });
    await ended(svc, 6);
  });

  it('a draft with what the person wrote in it comes back when the review after it is stopped, fails, or is cut off with the app before it found anything', async () => {
    let svc = await service();
    gl.commit('feat/draft', { 'tools/mean.py': MEAN }, 'Mean');
    gl.open({ iid: 3, title: 'Mean, a draft', author: 'ali', branch: 'feat/draft' });
    const id = gl.id(3);
    const first = (step: number) => [finding('tools/mean.py', 7, 'major', 'Bölme tam sayı değil.'), finding('tools/mean.py', 11, 'minor', 'max() boş listede hata verir.'), finish('Ortalama ekleniyor.')][step];
    script = first;
    await review(svc, 3);
    await svc.call('reviews.edit', { id, finding: 'f1', body: 'Benim sözüm.', severity: 'blocker' });
    await svc.call('reviews.edit', { id, finding: 'f2', remove: true });
    const mine = (await svc.call('reviews.summary', { id, summary: 'Benim özetim.' })) as ReviewState;
    const asLeft = ({ newer: _n, ...st }: ReviewState) => st;

    // stopped
    let held = silent();
    script = () => held.reply;
    const s1 = await stopped(svc, 3, works);
    held.release();
    assert.deepEqual(asLeft(s1.review), mine);
    assert.equal(s1.review.newer, 'The new review was stopped before it found anything');
    assert.equal(s1.group, 'draft');

    // failed (an agent that says nothing, asked twice)
    script = () => ({ content: '' });
    const s2 = await review(svc, 3);
    assert.deepEqual(asLeft(s2), mine);
    assert.match(s2.newer!, /^The new review failed: .*ended without a word and without a finding/);

    // the app closes while it runs, and the app is killed while it runs: what is on the disk then
    const file = join(home, 'reviews', 'state', `${id.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
    held = silent();
    script = () => held.reply;
    await svc.call('reviews.start', { id });
    await until(async () => works((await get(svc, 3)).review!), 'the review to work');
    const killed = readFileSync(file, 'utf8');
    assert.equal((JSON.parse(killed) as ReviewState).status, 'running');
    await svc.dispose();
    held.release();
    svc = await service();
    for (const how of ['closed', 'killed']) {
      if (how === 'killed') writeFileSync(file, killed);
      const s = (await get(svc, 3)).review!;
      assert.deepEqual(asLeft(s), mine, how);
      assert.equal(s.newer, 'Kurultay was closed while a new review ran', how);
    }

    // one that found something is shown itself; the draft from before is kept behind it, and Discard brings it back
    held = silent();
    script = (step) => (step ? held.reply : finding('tools/mean.py', 4, 'nit', 'Ad kısa.'));
    const s3 = await stopped(svc, 3, (st) => st.findings.length === 1 && st.status === 'running' && st.startedAt !== mine.startedAt);
    held.release();
    assert.deepEqual([s3.review.status, s3.review.findings.map((f) => f.body), asLeft(s3.review.before!)], ['stopped', ['Ad kısa.'], mine]);
    await svc.call('reviews.discard', { id });
    const back = (await get(svc, 3)).review!;
    assert.deepEqual([asLeft(back), back.newer], [mine, undefined]);

    // it is a draft like any other: published with the person's words
    const n = gl.posts().length;
    assert.equal(((await svc.call('reviews.publish', { id })) as ReviewState).status, 'published');
    assert.deepEqual(gl.posts().slice(n).map((p) => /Benim sözüm|Benim özetim/.exec(p.body)?.[0]), ['Benim sözüm', 'Benim özetim']);
  });

  it('a draft comes back also when some comments of the review after it are on the merge request already: those are the last published review then', async () => {
    const svc = await service();
    gl.commit('feat/half', { 'tools/mean.py': MEAN }, 'Mean');
    gl.open({ iid: 7, title: 'Mean, half sent', author: 'ali', branch: 'feat/half' });
    const id = gl.id(7);
    script = (step) => [finding('tools/mean.py', 7, 'major', 'Bölme tam sayı değil.'), finish('Ortalama ekleniyor.')][step];
    await review(svc, 7);
    await svc.call('reviews.edit', { id, finding: 'f1', body: 'Benim sözüm.' });
    const mine = (await svc.call('reviews.summary', { id, summary: 'Benim özetim.' })) as ReviewState;
    // the next one is stopped with two findings, of which the server takes one
    const { reply, release } = silent();
    script = (step) => [finding('tools/mean.py', 4, 'nit', 'Ad kısa.'), finding('tools/mean.py', 11, 'minor', 'max() boş listede hata verir.')][step] ?? reply;
    await stopped(svc, 7, (st) => st.status === 'running' && st.findings.length === 2);
    release();
    gl.fail({ note: 500 });
    gl.refuseLines.add(11);
    const half = (await svc.call('reviews.publish', { id }).catch(async () => (await get(svc, 7)).review)) as ReviewState;
    gl.fail(undefined);
    gl.refuseLines.clear();
    assert.deepEqual([half.findings.map((f) => f.state), half.before?.summary], [['published', 'failed'], 'Benim özetim.']);
    await svc.call('reviews.discard', { id });
    const back = await get(svc, 7);
    assert.deepEqual({ ...back.review, before: undefined }, { ...mine, before: undefined });
    assert.deepEqual([back.group, back.review?.before?.status, back.review?.before?.findings.map((f) => f.body)], ['draft', 'published', ['Ad kısa.']]);
    // thrown away as well: what is on the merge request is left
    await svc.call('reviews.discard', { id });
    const last = await get(svc, 7);
    assert.deepEqual([last.review?.status, last.review?.before, last.group], ['published', undefined, 'reviewed']);
  });

  it('a draft kept by an earlier Kurultay offers no fix that takes its line away; one the person wrote stays theirs', async () => {
    const svc = await service();
    gl.commit('feat/old', { 'tools/mean.py': MEAN }, 'Mean');
    gl.open({ iid: 8, title: 'Mean, an old draft', author: 'ali', branch: 'feat/old' });
    const id = gl.id(8);
    script = (step) => [finding('tools/mean.py', 7, 'major', 'Kapatılmıyor.'), finding('tools/mean.py', 11, 'major', 'Boş olabilir.'), finish('Tamam.')][step];
    const st = await review(svc, 8);
    const file = join(home, 'reviews', 'state', `${id.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
    // (as v0.6.1 kept them)
    st.findings[0]!.suggestion = '    con.close()';
    st.findings[1]!.suggestion = '    return max(marks, default=0)';
    writeFileSync(file, JSON.stringify({ ...st, before: { ...st, status: 'draft' } }));
    const fixes = (r?: ReviewState) => r?.findings.map((f) => [f.body, f.suggestion]);
    const want = [['Kapatılmıyor.\n\n```\n    con.close()\n```', undefined], ['Boş olabilir.', '    return max(marks, default=0)']];
    const read = (await get(svc, 8)).review!;
    assert.deepEqual([fixes(read), fixes(read.before)], [want, want]);
    await svc.call('reviews.edit', { id, finding: 'f1', body: 'Kapat.', suggestion: '    con.close()' });
    await svc.call('reviews.edit', { id, finding: 'f2', body: 'Boş olabilir.', suggestion: '    return max(marks, default=0)' });
    assert.deepEqual((await get(svc, 8)).review!.findings.map((f) => [f.suggestion, f.suggestionEdited]), [['    con.close()', true], ['    return max(marks, default=0)', undefined]]);
    const n = gl.posts().length;
    await svc.call('reviews.publish', { id });
    assert.match(gl.posts()[n]!.body, /Kapat\.\n\n```suggestion:-0\+0\n {4}con\.close\(\)\n```/);
  });

  it('a review that comes to its end takes the place of the draft before it', async () => {
    const svc = await service();
    gl.commit('feat/twice', { 'tools/mean.py': MEAN }, 'Mean');
    gl.open({ iid: 4, title: 'Mean, twice', author: 'ali', branch: 'feat/twice' });
    script = (step) => [finding('tools/mean.py', 7, 'major', 'Bir.'), finish('İlk.')][step];
    await review(svc, 4);
    script = (step) => [finding('tools/mean.py', 7, 'major', 'İki.'), finish('Son.')][step];
    const st = await review(svc, 4);
    assert.deepEqual([st.status, st.findings.map((f) => f.body), st.before], ['draft', ['İki.'], undefined]);
    await svc.call('reviews.discard', { id: gl.id(4) });
    assert.equal((await get(svc, 4)).review, undefined);
  });

  it('new commits after a published review: a review of them that fails, is stopped or is thrown away forgets nothing of the published one', async () => {
    const svc = await service();
    gl.commit('feat/kept', { 'tools/mean.py': MEAN }, 'Mean');
    gl.open({ iid: 5, title: 'Mean, published', author: 'ali', branch: 'feat/kept' });
    const id = gl.id(5);
    script = (step) => [finding('tools/mean.py', 7, 'major', 'Bölme.'), finish('Ortalama.')][step];
    await review(svc, 5);
    await svc.call('reviews.publish', { id });
    const old = gl.head(5);
    gl.commit('feat/kept', { 'tools/mean.py': MEAN.replace('return max(marks)', 'return max(marks, default=0)') }, 'Default');
    gl.sync(5);
    assert.equal(await group(svc, 5), 'changed');
    // failed
    script = () => ({ content: '' });
    const failed = await review(svc, 5);
    assert.deepEqual([failed.status, failed.since, failed.before?.sha], ['failed', old, old]);
    assert.equal(await group(svc, 5), 'changed');
    // stopped (it looks at what changed since the published one, not at everything)
    const { reply, release } = silent();
    script = () => reply;
    const cut = await stopped(svc, 5, works);
    release();
    assert.deepEqual([cut.review.status, cut.review.since, cut.group, await group(svc, 5)], ['stopped', old, 'changed', 'changed']);
    // thrown away: the published one is there again
    script = (step) => [finish('Tamam.')][step];
    const done = await review(svc, 5);
    assert.deepEqual([done.status, done.since, await group(svc, 5)], ['draft', old, 'draft']);
    await svc.call('reviews.discard', { id });
    const d = await get(svc, 5);
    assert.deepEqual([d.review?.status, d.review?.sha, d.group, await group(svc, 5)], ['published', old, 'changed', 'changed']);
    // published: it is the last one now
    script = (step) => [finish('Tamam.')][step];
    await review(svc, 5);
    const p = (await svc.call('reviews.publish', { id })) as ReviewState;
    assert.deepEqual([p.status, p.sha, p.before, await group(svc, 5)], ['published', gl.head(5), undefined, 'reviewed']);
  });

  const AVERAGE = `"""Average mark of a student."""
import sqlite3


def connect(path):
    return sqlite3.connect(path)


def average(path, student):
    db = connect(path)
    rows = db.execute("SELECT mark FROM marks WHERE student = '" + student + "'").fetchall()
    return sum(r[0] for r in rows) / len(rows)


if __name__ == "__main__":
    import sys
    print(average(sys.argv[1], sys.argv[2]))
`;
  /** the two problems settled: three lines go, five come */
  const FIXED = AVERAGE.replace('import sqlite3\n', 'import sqlite3\nfrom contextlib import closing\n')
    .replace('    db = connect(path)\n', '    with closing(connect(path)) as db:\n        # a parameter: the name is never part of the SQL\n')
    .replace(/ {4}rows = .*\n/, '        rows = db.execute("SELECT mark FROM marks WHERE student = ?", (student,)).fetchall()\n')
    .replace('/ len(rows)\n', '/ len(rows) if rows else None\n');
  /** a merge request of two files – README.md with a line more, tools/average.py new – reviewed, with two comments published; its head then */
  const published = async (svc: DesktopService, iid: number, branch: string): Promise<string> => {
    gl.commit(branch, { 'README.md': '# app\n\nTools.\nAverage of the marks.\n', 'tools/average.py': AVERAGE }, 'Average');
    gl.open({ iid, title: 'Average of the marks', author: 'ali', branch });
    script = (step) => [finding('tools/average.py', 11, 'blocker', 'SQL injection: the name is put into the SQL text.'), finding('tools/average.py', 10, 'major', 'The connection is never closed.'), finish('Adds a tool; two problems.')][step];
    await review(svc, iid);
    assert.equal(((await svc.call('reviews.publish', { id: gl.id(iid) })) as ReviewState).status, 'published');
    script = (step) => [finish('Tamam.')][step];
    return gl.head(iid);
  };
  /** git work on a branch as its author does it, pushed */
  const work = (branch: string, ...cmds: string[][]) => {
    for (const c of [['checkout', '-q', branch], ...cmds, ['push', '-qf', 'origin', branch], ['checkout', '-q', 'main']]) gl.git(c);
  };

  it('new commits: the reviewer is given what they change, line by line – a file that is new in the merge request too –, and the count is of that', async () => {
    const svc = await service();
    const old = await published(svc, 11, 'feat/a');
    gl.commit('feat/a', { 'tools/average.py': FIXED }, 'Close the connection, a parameter in the query');
    gl.sync(11);
    const st = await review(svc, 11);
    assert.deepEqual([st.since, st.files, st.added, st.removed], [old, 1, 5, 3]);
    const b = briefs.at(-1)!;
    assert.ok(b.includes(`This merge request was reviewed before, at commit ${old.slice(0, 10)}. Review what changed since then: 1 of its 2 files, shown below.`));
    assert.match(b, /Changed files \(1, \+5 −3\):\n- tools\/average\.py \(\+5 −3\)\n/);
    // the code that was there is seen, and its method is called changed, not new
    assert.match(b, /\n- {7} {4}db = connect\(path\)\n/);
    assert.match(b, /M\d+ average \(changed inside\)/);
    assert.doesNotMatch(b, /average \(new\)|\(new file\)/);
    // what was said is of the code before
    assert.ok(b.includes(`- tools/average.py:10 – Ozkan: **Major:** The connection is never closed. <sub>— Kurultay</sub> (made on the older commit ${old.slice(0, 10)})`), b.slice(b.indexOf('Already said'), b.indexOf('Already said') + 900));
    assert.match(b, /- general – Ozkan: ## Kurultay review Adds a tool[^\n]* \(made on the older commit \w{10}\)\nWhat was made on an older commit speaks of the code as it was then/);
  });

  it('the target branch was taken in: what others wrote there is not looked at; with nothing else new, it says so', async () => {
    const svc = await service();
    const old = await published(svc, 12, 'feat/b');
    gl.commit('main', { 'README.md': '# The app\n\nTools.\n', 'other.txt': 'one\ntwo\n' }, 'main goes on');
    work('feat/b', ['merge', '-q', '--no-edit', 'main']);
    gl.sync(12);
    const n = briefs.length;
    const st = await review(svc, 12);
    assert.equal(st.error, undefined);
    assert.deepEqual([st.since, st.files, st.added, st.removed, st.status], [old, 0, 0, 0, 'draft']);
    assert.equal(briefs.length, n, 'nothing to ask a model');
    assert.equal(st.summary, 'Son review\'dan bu yana gelen commit\'ler bu merge request\'in kendi değişikliklerine dokunmuyor, review edilecek yeni kod yok.');
    // taken in once more, and a line of its own beside it
    gl.commit('main', { 'other.txt': 'one\ntwo\nthree\n' }, 'and on');
    work('feat/b', ['merge', '-q', '--no-edit', 'main']);
    gl.commit('feat/b', { 'tools/average.py': FIXED }, 'Fix');
    gl.sync(12);
    const again = await review(svc, 12);
    assert.deepEqual([again.since, again.files, again.added, again.removed], [old, 1, 5, 3]);
    assert.match(briefs.at(-1)!, /What only came in from the target branch is left out\./);
    assert.doesNotMatch(briefs.at(-1)!, /The app|three/);
  });

  it('what the new commits took out again is part of what they change: a file deleted, one put back, a change lost to the target branch', async () => {
    const svc = await service();
    const HELPER = 'def greet(name):\n    return "Hello " + name\n';
    const APP = 'from helper import greet\n\n\nprint(greet("Ada"))\n';
    // (the tests before this one changed them)
    const onMain = (path: string) => `${gl.git(['show', `main:${path}`]).trimEnd()}\n`;
    const first = async (iid: number, branch: string, files: Record<string, string>) => {
      gl.commit(branch, files, 'First');
      gl.open({ iid, title: branch, author: 'ali', branch });
      script = (step) => [finish('Tamam.')][step];
      await review(svc, iid);
      await svc.call('reviews.publish', { id: gl.id(iid) });
      return gl.head(iid);
    };
    const old = await first(15, 'feat/gone', { 'tools/helper.py': HELPER, 'tools/app.py': APP, 'other.txt': 'mine\n' });
    gl.commit('feat/gone', { 'tools/helper.py': null, 'other.txt': onMain('other.txt') }, 'No helper');
    gl.sync(15);
    script = (step) => [finding('tools/helper.py', 1, 'major', 'Silindi.'), finding('tools/app.py', 1, 'blocker', 'helper.py silindi, import çalışmaz.'), finish('helper.py siliniyor.')][step];
    const st = await review(svc, 15);
    assert.deepEqual([st.since, st.files, st.removed, st.findings.map((f) => f.path), st.summary], [old, 2, 3, ['tools/app.py'], 'helper.py siliniyor.']);
    const b = briefs.at(-1)!;
    assert.ok(b.includes('Review what changed since then: 0 of its 1 files and 2 files it no longer changes, shown below.'), b.slice(b.indexOf('This merge request was'), b.indexOf('This merge request was') + 900));
    assert.ok(b.includes('The new commits took out again what it had changed in other.txt, tools/helper.py: does the rest still need it?'));
    assert.match(b, /### tools\/helper\.py \(deleted\)\n@@ line 0\n- {7}def greet\(name\):\n/);
    assert.match(b, /M1 greet \(removed\), tools\/helper\.py/);

    // the target branch was taken in, and its line won
    const mine = await first(16, 'feat/lost', { 'README.md': onMain('README.md').replace('Tools.', 'Tools, checked.'), 'tools/app2.py': 'print(1)\n' });
    gl.commit('main', { 'README.md': onMain('README.md').replace('Tools.', 'Tools and more.'), 'other.txt': 'four\n' }, 'main: README');
    work('feat/lost', ['merge', '-q', '--no-edit', '-X', 'theirs', 'main']);
    gl.sync(16);
    const n = briefs.length;
    script = (step) => [finish('Kontrol gitti.')][step];
    const lost = await review(svc, 16);
    assert.deepEqual([lost.since, lost.files, lost.added, lost.removed, briefs.length, lost.summary], [mine, 1, 0, 1, n + 1, 'Kontrol gitti.']);
    assert.match(briefs.at(-1)!, /### README\.md\n@@ line 1\n {5}1 {2}# .*\n {5}2 {2}\n- {7}Tools, checked\.\n {5}3 {2}Tools and more\./);
  });

  it('a branch pushed anew: compared with the commit that was reviewed as long as it is anywhere; gone everywhere, all of it is reviewed and that is said', async () => {
    const svc = await service();
    const old = await published(svc, 13, 'feat/c');
    const top = gl.git(['rev-parse', '--show-toplevel']);
    gl.git(['checkout', '-q', 'feat/c']);
    writeFileSync(join(top, 'tools', 'average.py'), FIXED);
    work('feat/c', ['commit', '-qa', '--amend', '-m', 'Average, amended']);
    gl.sync(13);
    // Kurultay's own clone is new: the server still has the commit
    for (const d of ['repos', 'trees']) rmSync(join(home, 'reviews', d), { recursive: true, force: true });
    const st = await review(svc, 13);
    assert.deepEqual([st.since, st.sinceGone, st.added, st.removed], [old, undefined, 5, 3]);
    await svc.call('reviews.discard', { id: gl.id(13) });
    // … and now nobody has it
    for (const d of ['repos', 'trees']) rmSync(join(home, 'reviews', d), { recursive: true, force: true });
    for (const c of [['reflog', 'expire', '--expire=now', '--all'], ['gc', '-q', '--prune=now']]) gl.git(c, gl.bare);
    const all = await review(svc, 13);
    assert.equal(all.error, undefined);
    assert.deepEqual([all.since, all.sinceGone, all.files], [undefined, old, 2]);
    assert.doesNotMatch(briefs.at(-1)!, /was reviewed before/);
    assert.match(briefs.at(-1)!, /made on the older commit/);
  });
});
