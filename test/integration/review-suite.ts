import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it as test } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { REVIEW_MARK, type ReviewState } from '../../src/desktop/reviews.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { fakeHost, type FakeHost, type HostKind } from '../fake-git-host.js';
import { reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * Merge request reviews in the desktop service, against each git server of the test – GitLab and
 * Azure DevOps Server (their API and a real git repository) – and a model that reviews by a script:
 * the list and its groups, what people said, a review by hand (a draft, edited, published line by
 * line), a review of the queue (published at once), a second review after new commits, stops and
 * failures.
 */

const home = tmpProject({}, { prefix: 'k-desktop-review-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

type Item = { id: string; iid: number; title: string; group: string; mine: boolean; forMe: boolean; running: boolean; userNotes: number; review?: { status: string; findings: number; drafts: number; error?: string } };
type List = { configured: boolean; error?: string; me?: string; items: Item[]; running: string[] };
type Detail = { mr: { id: string; title: string; sha: string }; group: string; running: boolean; error?: string; review?: ReviewState; discussions: Array<{ id: string; path?: string; line?: number; kurultay: boolean; outdated: boolean; resolved: boolean; notes: Array<{ author: { name: string }; body: string }> }> };
type Queue = { running?: string; paused: boolean; items: Array<{ key: string; title?: string; state: string; review?: string; detail?: string }>; history: Array<{ key: string; status: string; review?: string; mr?: string; error?: string }> };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

const filler = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `// line ${from + i}`).join('\n');
const TOTAL_CPP = `#include "total.h"

int total(const std::vector<int>& v) {
  int sum = 0;
  for (size_t i = 0; i < v.size(); i++) {
    sum += v[i];
  }
  return sum;
}

int average(const std::vector<int>& v) {
  return total(v) / 2;
}
${filler(14, 40)}
`;
const FILES = {
  'CMakeLists.txt': 'cmake_minimum_required(VERSION 3.16)\nproject(app CXX)\nset(CMAKE_CXX_STANDARD 17)\nadd_library(total src/total.cpp)\n',
  'src/total.h': '#pragma once\n#include <vector>\nint total(const std::vector<int>& v);\nint average(const std::vector<int>& v);\n',
  'src/total.cpp': TOTAL_CPP,
  'README.md': '# app\n',
};

/** the first and the last scenario of each part – part 2: what a second review says again, on this computer or another; part 3: the comments the list counts; part 4: stopped, two at once, the app closes */
const PARTS = { 1: [1, 12], 2: [16, 17], 3: [18, Infinity], 4: [13, 15] };
/** the suite on one git server: each server's parts in a test file of their own (a file has two minutes) */
export function reviewSuite(kind: HostKind, part: keyof typeof PARTS = 1): void {
  let n = 0;
  const it: typeof test = ((...args: Parameters<typeof test>) => (++n >= PARTS[part][0]! && n <= PARTS[part][1]! ? test(...args) : undefined)) as typeof test;
  describe(`desktop service: merge request reviews (${kind}, part ${part})`, () => {
  let gl: FakeHost;
  let mock: MockServerHandle;
  /** the reviewer's script: what it does at each of its steps (by how many tool results it has seen) */
  let script: (step: number, req: MockRequest) => MockReply | undefined;
  /** the second look's answer (none: every finding is right) */
  let look: ((brief: string) => MockReply) | undefined;
  /** the first request of each review: what the reviewer was given */
  const briefs: Array<{ system: string; task: string }> = [];
  /** a test of the models is held while this is set */
  let testHeld: Promise<void> | undefined;
  const svcs: DesktopService[] = [];
  const service = (o: ConstructorParameters<typeof DesktopService>[0] = {}) => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, reviewListTtlMs: 0, reviewLateMs: 500, ...o });
    svcs.push(s);
    return s;
  };
  const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
  const comment = (line: number, severity: string, text: string, extra: Record<string, unknown> = {}) => call('review_comment', { path: 'src/total.cpp', line, severity, comment: text, ...extra });

  before(async () => {
    gl = await fakeHost(kind, { files: FILES, me: 'ozkan' });
    // !1: a change with a bug, nobody said anything yet
    gl.commit('fix/average', { 'src/total.cpp': TOTAL_CPP.replace('return total(v) / 2;', 'return total(v) / v.size();').replace('// line 40', '// line 40\nint count(const std::vector<int>& v) { return v.size(); }') }, 'Average over the size');
    gl.open({ iid: 1, title: 'Average over the size', description: 'Divides by the number of elements.', author: 'ali', branch: 'fix/average', reviewers: ['ozkan'] });
    // !2: people talked about it
    gl.commit('docs/readme', { 'README.md': '# app\n\nTotals and averages.\n' }, 'Say what it is');
    gl.open({ iid: 2, title: 'Say what it is', author: 'ozkan', branch: 'docs/readme' });
    gl.system(2, 'added 1 commit');
    gl.say(2, 'ayse', 'Bir cümle daha iyi olur.', { path: 'README.md', line: 3 }, [['ozkan', 'Ekledim.']]);
    gl.say(2, 'ali', 'Genel olarak tamam.');
    // !3: for the queue
    gl.commit('feat/header', { 'src/total.h': FILES['src/total.h'] + 'int count(const std::vector<int>& v);\n' }, 'Declare count');
    gl.open({ iid: 3, title: 'Declare count', author: 'ayse', branch: 'feat/header', assignees: ['ozkan'], draft: true });

    // a second model: Auto gives the second review the one the first does not use
    mock = await startMockServer(['reviewer', 'reviewer-two'].map((id) => ({
      id,
      quality: 'good' as const,
      tools: true,
      ctx: 65_536,
      handler: (r: MockRequest) => {
        if (testHeld && /Count from 1 to 60/.test(JSON.stringify(r.messages))) return { content: 'PONG', after: testHeld };
        const said = String(r.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
        if (look && said.startsWith('You check the findings')) return look(said);
        return reviewerTurn(r, /You review a merge request/, script, (brief) => briefs.push({ system: brief, task: brief }));
      },
    })));
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
    await gl?.close();
  });

  const setup = async (svc: DesktopService, token = gl.token, models = ['reviewer']) => {
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models, helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...gl.access(token) } });
  };
  const list = (svc: DesktopService) => svc.call('reviews.list', { refresh: true }) as Promise<List>;
  // (what is known is shown when the server takes longer than a second: a test reads what it says now)
  const get = (svc: DesktopService, id: string) =>
    until(async () => {
      const d = (await svc.call('reviews.get', { id, refresh: true })) as Detail & { reading?: true };
      return d.reading ? undefined : d;
    }, 60_000, 'the merge request as the server has it');
  const ended = (svc: DesktopService, id: string) =>
    until(async () => {
      const d = await get(svc, id);
      return d.running ? undefined : d;
    }, 120_000, `the end of the review of ${id}`);
  const id = (iid: number) => gl.id(iid);
  const entry = (l: List, iid: number) => l.items.find((m) => m.iid === iid)!;
  const posts = () => gl.posts();

  it('without GitLab set up the list says so; with a wrong token it says what the server answered', async () => {
    const svc = service();
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });
    const none = await list(svc);
    assert.deepEqual([none.configured, none.items.length], [false, 0]);
    assert.match(none.error ?? '', /GitLab is not set up: its address is missing/);
    await assert.rejects(svc.call('reviews.start', { id: id(1) }), /GitLab is not set up: its address is missing/);
    await setup(svc, 'wrong-token');
    const bad = await list(svc);
    assert.equal(bad.configured, true);
    assert.match(bad.error ?? '', /did not accept the token \(HTTP 401\)/);
    assert.equal(bad.items.length, 0);
    // the address alone: the list says the token is what is missing, with the address it knows
    await setup(svc, '');
    const noToken = await list(svc);
    assert.equal(noToken.configured, false);
    assert.ok((noToken.error ?? '').includes(`${gl.name} is not set up: the address is known (${gl.url}) but the access token is missing`), noToken.error);
    // no address and no test repository, but a repository for the Jira work (jira.repos): its server is the one meant
    const file = join(home, 'settings.json');
    const kept = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>) : {};
    const repo = kind === 'gitlab' ? `${gl.url}/team/app.git` : `${gl.url}/Proj/_git/app`;
    writeFileSync(file, JSON.stringify({ ...kept, jira: { ...(kept.jira ?? {}), repos: { ABC: 'not a repository', '*': repo } } }));
    const access = gl.access();
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...(kind === 'gitlab' ? { gitlab: { url: '', token: gl.token }, azure: access.azure } : { gitlab: access.gitlab, azure: { url: '', token: gl.token } }) } });
    const viaJira = await list(svc);
    assert.deepEqual([viaJira.configured, viaJira.error], [true, undefined]);
    assert.ok(viaJira.items.length > 0, 'the merge requests are read from the server of the Jira repository');
    writeFileSync(file, JSON.stringify(kept));
  });

  it('lists the open merge requests in their groups: nobody commented – unreviewed; somebody did – reviewed', async () => {
    const svc = service();
    await setup(svc);
    const l = await list(svc);
    assert.equal(l.error, undefined);
    assert.equal(l.me, gl.me);
    // in the server's order (the newest first on a real one); here by number
    assert.deepEqual([...l.items].sort((a, b) => a.iid - b.iid).map((m) => [m.id, m.title, m.group, m.userNotes, m.mine, m.forMe, m.running]), [
      [id(1), 'Average over the size', 'unreviewed', 0, false, true, false],
      // the server's own note ("added 1 commit") is not a comment; three written by people are
      [id(2), 'Say what it is', 'reviewed', 3, true, false, false],
      [id(3), 'Declare count', 'unreviewed', 0, false, true, false],
    ]);
    // the list is kept when the server cannot be reached, with the reason
    const token = gl.token;
    gl.token = 'changed';
    const down = await list(svc);
    assert.match(down.error ?? '', /HTTP 401/);
    assert.equal(down.items.length, 3);
    gl.token = token;
    assert.equal((await list(svc)).error, undefined);
  });

  it('shows what was said on a merge request: each discussion with its replies, in order, with its place', async () => {
    const svc = service();
    await setup(svc);
    const d = await get(svc, id(2));
    assert.equal(d.group, 'reviewed');
    assert.equal(d.review, undefined);
    assert.deepEqual(d.discussions.map((x) => [x.path, x.line, x.kurultay, x.outdated, x.notes.map((n) => `${n.author.name}: ${n.body}`)]), [
      ['README.md', 3, false, false, ['Ayse: Bir cümle daha iyi olur.', 'Ozkan: Ekledim.']],
      [undefined, undefined, false, false, ['Ali: Genel olarak tamam.']],
    ]);
    assert.deepEqual((await get(svc, id(1))).discussions, []);
    await assert.rejects(svc.call('reviews.get', { id: 'nonsense' }), /not a merge request/);
    await assert.rejects(svc.call('reviews.get', { id: id(99) }), /HTTP 404/);
  });

  it('a review by hand: the reviewer reads the branch with the skills of its language, its findings are a draft – nothing is sent', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    const answers: string[] = [];
    script = (step, r) => {
      if (step > 0) answers.push(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '');
      return [
        // without its fix; with it, further down
        comment(12, 'major', 'Boş vektörde `v.size()` sıfırdır: sıfıra bölme olur.'),
        // far from every line of the change
        comment(25, 'minor', 'Bu satır değişikliğin parçası değil.'),
        // two lines after the first hunk: taken on its last line, without the fix for the other one
        comment(17, 'nit', 'Dönüş tipi `int`; `size_t` ile bölme işaretsiz yapılır.', { suggestion: 'int count = 0;' }),
        // the same once more, now with a fix (written at the very left: it goes to the server with its line's indentation)
        comment(12, 'major', 'Boş vektörde `v.size()` sıfırdır: sıfıra bölme olur.', { suggestion: 'return v.empty() ? 0 : total(v) / static_cast<int>(v.size());' }),
        // … and another one: it has one
        comment(12, 'major', 'Boş vektörde `v.size()` sıfırdır: sıfıra bölme olur.', { suggestion: 'return 0;' }),
        call('review_comment', { path: 'src/nope.cpp', line: 1, severity: 'minor', comment: 'x' }),
        call('review_comment', { path: 'src/total.cpp', line: 0, severity: 'minor', comment: 'x' }),
        call('review_comment', { path: 'src/total.cpp', line: 41, severity: 'whatever', comment: '`count` başlıkta bildirilmemiş.' }),
        call('finish', { summary: 'Değişiklik ortalamayı eleman sayısına bölüyor; boş vektör durumu eksik.' }),
      ][step];
    };
    const before = posts().length;
    /** the work tree, as it is while the reviewer reads it */
    const tree = join(home, 'reviews', 'trees', `${gl.dir}-1`);
    let there: { file: string; changed: string } | undefined;
    const says = script;
    script = (step, r) => {
      there ??= { file: readFileSync(join(tree, 'src', 'total.cpp'), 'utf8'), changed: execFileSync('git', ['status', '--porcelain'], { cwd: tree, encoding: 'utf8' }).trim() };
      return says(step, r);
    };
    const started = (await svc.call('reviews.start', { id: id(1) })) as ReviewState;
    assert.deepEqual([started.status, started.mode], ['running', 'manual']);
    assert.equal(((await svc.call('reviews.start', { id: id(1) })) as ReviewState).startedAt, started.startedAt, 'a second start joins the running review');
    assert.equal(entry(await list(svc), 1).running, true);
    const d = await ended(svc, id(1));
    const st = d.review!;
    assert.equal(st.error, undefined);
    assert.equal(st.status, 'draft');
    // (count is new and nobody calls it: said beside the closing word)
    assert.equal(st.summary, 'Değişiklik ortalamayı eleman sayısına bölüyor; boş vektör durumu eksik.\n\nProjede kullanıldığı yer bulunamayan yeni metotlar: `count` (src/total.cpp:41)');
    assert.deepEqual(st.languages, [{ lang: 'cpp', label: 'C++', files: 1, version: '17', from: 'CMakeLists.txt' }]);
    assert.deepEqual(st.skills.map((s) => [s.name, s.builtin]), [['review-general', true], ['review-cpp', true], ['review-cpp-modern', true]]);
    assert.deepEqual([st.files, st.added, st.removed, st.model, st.sha], [1, 2, 1, 'reviewer', gl.head(1)]);
    assert.deepEqual([st.refs?.base_sha, st.refs?.head_sha], [gl.base(1), gl.head(1)]);
    if (kind === 'gitlab') assert.deepEqual(st.refs, { base_sha: gl.base(1), start_sha: gl.base(1), head_sha: gl.head(1) });
    assert.deepEqual(st.findings.map((f) => [f.id, f.path, f.line, f.oldLine, f.asked, f.severity, f.state, f.suggestion]), [
      ['f1', 'src/total.cpp', 12, undefined, undefined, 'major', 'draft', '  return v.empty() ? 0 : total(v) / static_cast<int>(v.size());'],
      ['f2', 'src/total.cpp', 15, 15, 17, 'nit', 'draft', undefined],
      // an unknown severity is "minor"
      ['f3', 'src/total.cpp', 41, undefined, undefined, 'minor', 'draft', undefined],
    ]);
    // the fix for the line the comment does not stand on is read in it
    assert.equal(st.findings[1].body, 'Dönüş tipi `int`; `size_t` ile bölme işaretsiz yapılır.\n\n```\nint count = 0;\n```');
    assert.deepEqual(st.findings[0].code.map((c) => [c.line, c.kind, c.text]), [[9, 'context', '}'], [10, 'context', ''], [11, 'context', 'int average(const std::vector<int>& v) {'], [12, 'add', '  return total(v) / v.size();'], [13, 'context', '}']]);
    // what the reviewer was told about each call
    assert.match(answers[0], /^Taken: src\/total\.cpp:12\.$/);
    assert.match(answers[1], /Line 25 of src\/total\.cpp is not part of the change\. The lines the merge request shows in this file: 9-15, 38-41\./);
    assert.match(answers[2], /^Taken: src\/total\.cpp:15 \(line 17 is not in the change; the comment stands on the nearest line of it\)\. Its suggestion was left out: it is for another line\.$/);
    assert.equal(answers[3], 'Taken: the suggestion for src/total.cpp:12.');
    assert.match(answers[4], /You already gave this comment on this line/);
    assert.match(answers[5], /src\/nope\.cpp is not a file of this merge request\. Its files: src\/total\.cpp/);
    assert.match(answers[6], /line: give the line number/);
    assert.match(answers[7], /^Taken: src\/total\.cpp:41\.$/);

    // what the reviewer was given: its rules, the skills, the language, the change with line numbers
    const b = briefs.at(-1)!;
    assert.match(b.system, /You review a merge request; you do not change it/);
    assert.match(b.system, /Write every comment and the closing word in Turkish/);
    assert.match(b.system, /# REVIEW SKILLS[^\n]*\n## review-general\n# Reviewing a change/);
    assert.match(b.system, /## review-cpp-modern\n# Modern C\+\+/);
    assert.ok(!b.system.includes('review-java') && !b.system.includes('review-cpp-legacy'), 'no skill of another language or standard');
    assert.ok(b.task.includes(`Title: Average over the size\n\nAuthor: Ali · fix/average → main · ${gl.path}\n\nDescription:\nDivides by the number of elements.`), b.task.slice(0, 300));
    assert.match(b.task, /Languages: C\+\+ 17 \(from CMakeLists\.txt\)/);
    assert.match(b.task, /Changed files \(1, \+2 −1\):\n- src\/total\.cpp \(\+2 −1\)/);
    assert.match(b.task, /### src\/total\.cpp\n@@ line 9[^\n]*\n {5}9 {2}\}\n {4}10 {2}\n {4}11 {2}int average\(const std::vector<int>& v\) \{\n- {7} {2}return total\(v\) \/ 2;\n\+ {3}12 {4}return total\(v\) \/ v\.size\(\);/);
    assert.ok(!b.task.includes('Already said'), 'nothing was said yet');

    // a draft: nothing went to the server, and the list shows it as one
    assert.equal(posts().length, before);
    const item = entry(await list(svc), 1);
    assert.deepEqual([item.group, item.review?.status, item.review?.findings, item.review?.drafts, item.userNotes], ['draft', 'draft', 3, 3, 0]);
    // the work tree was the merge request's branch, and it is gone with the review
    assert.match(there!.file, /return total\(v\) \/ v\.size\(\);/);
    assert.ok(readFileSync(join(home, 'reviews', 'repos', gl.dir, '.git', 'info', 'exclude'), 'utf8').includes('.kurultay'));
    await until(() => !existsSync(tree), 20_000, 'the work tree to go');
    // (asked with the settings the tree was checked out with: line endings differ by machine)
    assert.equal(there!.changed, '', 'Kurultay\'s own folder is not a change of the tree');
  });

  it('the draft is edited and published: each finding on its line with the commits of the change, then the closing note', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    await assert.rejects(svc.call('reviews.edit', { id: id(1), finding: 'nope', body: 'x' }), /no such finding/);
    await assert.rejects(svc.call('reviews.edit', { id: id(1), finding: 'f1', body: '  ' }), /empty comment/);
    await svc.call('reviews.edit', { id: id(1), finding: 'f2', remove: true });
    const edited = (await svc.call('reviews.edit', { id: id(1), finding: 'f3', body: '`count` başlıkta (`total.h`) bildirilmemiş.', severity: 'major' })) as ReviewState;
    assert.deepEqual(edited.findings.map((f) => [f.id, f.severity, f.body]), [['f1', 'major', 'Boş vektörde `v.size()` sıfırdır: sıfıra bölme olur.'], ['f3', 'major', '`count` başlıkta (`total.h`) bildirilmemiş.']]);
    await svc.call('reviews.summary', { id: id(1), summary: 'Boş vektör durumu düzeltilmeli.' });
    const before = posts().length;
    const st = (await svc.call('reviews.publish', { id: id(1) })) as ReviewState;
    assert.deepEqual([st.status, st.error, st.summaryPublished, st.findings.map((f) => f.state)], ['published', undefined, true, ['published', 'published']]);
    const sent = posts().slice(before);
    assert.deepEqual(sent.map((p) => [p.iid, p.kind, p.path, p.line]), [
      [1, 'line', 'src/total.cpp', 12],
      [1, 'line', 'src/total.cpp', 41],
      [1, 'note', undefined, undefined],
    ]);
    // GitLab takes the commits the comment was made on
    if (kind === 'gitlab') for (const p of sent.slice(0, 2)) assert.deepEqual([p.base, p.head], [gl.base(1), gl.head(1)]);
    assert.equal(sent[0].body, `**Major:** Boş vektörde \`v.size()\` sıfırdır: sıfıra bölme olur.\n\n${gl.suggestion}\n  return v.empty() ? 0 : total(v) / static_cast<int>(v.size());\n\`\`\`\n\n<sub>${REVIEW_MARK}</sub>`);
    assert.equal(sent[2].body, `## Kurultay review\n\nBoş vektör durumu düzeltilmeli.\n\n**2 satır yorumu:** 2 major\nDiller: C++ 17\nKurallar: review-general, review-cpp, review-cpp-modern\nReview edilen commit: ${gl.head(1).slice(0, 10)}\n\n<sub>${REVIEW_MARK} · reviewer</sub>`);
    // the merge request is reviewed now; what Kurultay wrote is marked as its own
    const l = entry(await list(svc), 1);
    assert.deepEqual([l.group, l.userNotes, l.review?.status], ['reviewed', 3, 'published']);
    const d = await get(svc, id(1));
    assert.deepEqual(d.discussions.map((x) => [x.path, x.line, x.kurultay]), [['src/total.cpp', 12, true], ['src/total.cpp', 41, true], [undefined, undefined, true]]);
    // published once: a second Publish sends nothing again, and a published comment is changed on the server, not here
    await svc.call('reviews.publish', { id: id(1) });
    assert.equal(posts().length, before + 3);
    await assert.rejects(svc.call('reviews.edit', { id: id(1), finding: 'f1', body: 'x' }), /already on the merge request/);
    await assert.rejects(svc.call('reviews.summary', { id: id(1), summary: 'x' }), /already on the merge request/);
  });

  it('new commits after a review: the merge request is "changed since review"; the next review looks at what changed and does not say the same again', async () => {
    const svc = service();
    await setup(svc);
    const reviewed = gl.head(1);
    gl.commit('fix/average', { 'src/total.h': FILES['src/total.h'] + 'int count(const std::vector<int>& v);\n' }, 'Declare count');
    gl.sync(1);
    const l = entry(await list(svc), 1);
    assert.deepEqual([l.group, l.review?.status], ['changed', 'published']);
    const outdated = (await get(svc, id(1))).discussions.map((x) => x.outdated);
    assert.deepEqual(outdated, [true, true, false], 'the line comments were made on the commit before');
    const answers: string[] = [];
    script = (step, r) => {
      if (step > 0) answers.push(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '');
      return [
        // said before, on a file the new commit did not touch
        comment(12, 'major', 'Boş vektörde `v.size()` sıfırdır: sıfıra bölme olur.'),
        call('review_comment', { path: 'src/total.h', line: 5, severity: 'nit', comment: '`count` `size_t` dönmeli.' }),
        call('finish', { summary: 'Bildirim eklendi.' }),
      ][step];
    };
    await svc.call('reviews.start', { id: id(1) });
    const st = (await ended(svc, id(1))).review!;
    assert.equal(st.error, undefined);
    assert.equal(st.since, reviewed);
    assert.deepEqual(st.findings.map((f) => [f.path, f.line, f.state]), [['src/total.h', 5, 'draft']]);
    assert.match(answers[0], /already said in the review before/);
    const b = briefs.at(-1)!;
    assert.match(b.task, /This merge request was reviewed before, at commit [0-9a-f]{10}\. Review what changed since then: 1 of its 2 files, shown below\./);
    assert.match(b.task, /Changed files \(1, \+1 −0\):\n- src\/total\.h \(\+1 −0\)/);
    assert.ok(!b.task.includes('### src/total.cpp'), 'the file the new commit did not touch is not shown again');
    assert.match(b.task, /Already said on this merge request \(do not repeat it\):\n- src\/total\.cpp:12 – Ozkan: \*\*Major:\*\* Boş vektörde/);
    // the draft of the second review is thrown away: what is on the merge request stays known
    assert.equal(entry(await list(svc), 1).group, 'draft');
    await svc.call('reviews.discard', { id: id(1) });
    assert.equal(posts().length, 3);
    // (the published review is the last one again)
    const back = await get(svc, id(1));
    assert.deepEqual([back.review?.status, back.review?.sha, back.group], ['published', reviewed, 'changed']);
  });

  it('Kurultay\'s own record of the review is gone (.kurultay was taken away): the server says what was reviewed – changed since, the next review looks at that, and what stands there is not said again', async () => {
    const state = join(home, 'reviews', 'state');
    const reviewed = gl.git(['rev-parse', `${gl.head(1)}~1`]);
    renameSync(state, `${state}-kept`);
    rmSync(join(home, 'reviews', 'on-server.json'), { force: true });
    try {
      const svc = service();
      await setup(svc);
      const groups = async () => (await list(svc)).items.map((m) => [m.iid, m.group]).sort((a, b) => Number(a[0]) - Number(b[0]));
      // (the comments are read behind the list)
      await until(async () => (await groups())[0][1] === 'changed' || undefined, 10_000, 'what the server says of the last review');
      assert.deepEqual(await groups(), [[1, 'changed'], [2, 'reviewed'], [3, 'unreviewed']]);
      const d = await get(svc, id(1)) as Detail & { since?: string };
      assert.deepEqual([d.group, d.review, d.since], ['changed', undefined, reviewed.slice(0, 10)]);
      const answers: string[] = [];
      script = (step, r) => {
        if (step > 0) answers.push(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '');
        return [
          comment(12, 'major', 'Boş vektörde `v.size()` sıfırdır: sıfıra bölme olur.'),
          comment(41, 'minor', 'Dönüş tipi `size_t` olmalı, `int` taşar.'),
          call('finish', { summary: 'Bildirim eklendi.' }),
        ][step];
      };
      await svc.call('reviews.start', { id: id(1) });
      const st = (await ended(svc, id(1))).review!;
      assert.deepEqual([st.error, st.since, st.files, st.findings.map((f) => [f.line, f.body])], [undefined, reviewed, 1, [[41, 'Dönüş tipi `size_t` olmalı, `int` taşar.']]]);
      assert.match(answers[0], /already said in the review before/);
      assert.deepEqual(st.leftOut, [{ path: 'src/total.cpp', line: 12, severity: 'major', body: 'Boş vektörde `v.size()` sıfırdır: sıfıra bölme olur.', why: 'src/total.cpp:12 için aynı sorun önceden yazılmış' }]);
      await svc.call('reviews.discard', { id: id(1) });
    } finally {
      rmSync(state, { recursive: true, force: true });
      renameSync(`${state}-kept`, state);
    }
  });

  it('a line the server does not take: the comment goes on the merge request with its place in front; a server that fails keeps the draft for another try', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    script = (step) => [comment(12, 'blocker', 'Sıfıra bölme.', { suggestion: '  return 0;' }), comment(41, 'minor', 'Bildirim yok.'), call('finish', { summary: 'İki sorun.' })][step];
    await svc.call('reviews.start', { id: id(1) });
    await ended(svc, id(1));
    const before = posts().length;
    gl.failPosts = 502;
    const failed = (await svc.call('reviews.publish', { id: id(1) }).catch((e: Error) => e)) as ReviewState | Error;
    // every line failed, and so did the closing note: said, and still a draft
    assert.ok(failed instanceof Error && /HTTP 502/.test(failed.message), String(failed));
    assert.equal(posts().length, before);
    const kept = (await get(svc, id(1))).review!;
    assert.deepEqual([kept.summaryPublished ?? false, kept.findings.map((f) => f.state)], [false, ['failed', 'failed']]);
    assert.equal(entry(await list(svc), 1).group, 'draft');
    gl.failPosts = undefined;
    gl.refuseLines.add(41);
    const st = (await svc.call('reviews.publish', { id: id(1) })) as ReviewState;
    gl.refuseLines.clear();
    assert.deepEqual([st.status, st.findings.map((f) => [f.state, f.general ?? false])], ['published', [['published', false], ['published', true]]]);
    const sent = posts().slice(before);
    assert.deepEqual(sent.map((p) => p.kind), ['line', 'note', 'note']);
    assert.equal(sent[1].body, `\`src/total.cpp:41\` – **Minor:** Bildirim yok.\n\n<sub>${REVIEW_MARK}</sub>`);
    assert.match(sent[0].body, /^\*\*Blocker:\*\* Sıfıra bölme\./);
  });

  it('a review of the queue is published as soon as it is done, and the queue goes on', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
    script = (step) => [call('review_comment', { path: 'src/total.h', line: 5, severity: 'minor', comment: '`count` `size_t` dönmeli.', suggestion: '#include <cstddef>' }), call('finish', { summary: 'Küçük bir not.' })][step];
    const before = posts().length;
    const q0 = (await svc.call('reviews.queue', { id: id(3), label: 'team/app!3', title: 'Declare count' })) as Queue;
    assert.deepEqual(q0.items.map((i) => [i.key, i.title, i.review, i.state]), [['team/app!3', 'Declare count', id(3), 'paused']]);
    // twice is once; and a merge request of the queue is not reviewed by hand beside it
    assert.equal(((await svc.call('reviews.queue', { id: id(3) })) as Queue).items.length, 1);
    await assert.rejects(svc.call('reviews.start', { id: id(3) }), /is in the queue/);
    await assert.rejects(svc.call('reviews.queue', { id: 'ABC-1' }), /not a merge request/);
    assert.equal(posts().length, before, 'a paused queue starts nothing');
    await svc.call('jira.queue.pause', { paused: false });
    const running = (await svc.call('jira.queue')) as Queue;
    assert.deepEqual([running.running, running.items[0].state], ['team/app!3', 'running']);
    const done = await until(async () => {
      const q = (await svc.call('jira.queue')) as Queue;
      return q.history.length ? q : undefined;
    }, 120_000, 'the queued review');
    assert.deepEqual([done.items.length, done.running, done.paused], [0, undefined, false]);
    assert.deepEqual(done.history.map((h) => [h.key, h.status, h.review, h.mr, h.error]), [['team/app!3', 'reviewed – 1 comment', id(3), gl.webUrl(3), undefined]]);
    const sent = posts().slice(before);
    assert.deepEqual(sent.map((p) => [p.iid, p.kind]), [[3, 'line'], [3, 'note']]);
    // (one click on its suggestion would take the declaration away: it is code to read, not the server's own block)
    assert.equal(sent[0].body, `**Minor:** \`count\` \`size_t\` dönmeli.\n\n\`\`\`\n#include <cstddef>\n\`\`\`\n\n<sub>${REVIEW_MARK}</sub>`);
    assert.match(sent[1].body, /^## Kurultay review\n\nKüçük bir not\.\n\n(?:Projede kullanıldığı yer bulunamayan yeni metotlar: `count` \(src\/total\.h:5\)\n\n)?\*\*1 satır yorumu:\*\* 1 minor\nDiller: C\+\+ 17/);
    const st = (await get(svc, id(3))).review!;
    assert.deepEqual([st.status, st.mode, st.findings.map((f) => f.state)], ['published', 'queue', ['published']]);
    assert.equal(entry(await list(svc), 3).group, 'reviewed');
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
  });

  it('a review with nothing to say: no line comment, the closing note says so (the queue) – and by hand it is a draft with only its summary', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    script = (step) => [call('finish', { summary: 'Değişiklik doğru; sorun bulunamadı.' })][step];
    await svc.call('reviews.start', { id: id(2) });
    const st = (await ended(svc, id(2))).review!;
    assert.deepEqual([st.status, st.findings.length, st.languages, st.skills.map((s) => s.name)], ['draft', 0, [], ['review-general']]);
    assert.match(briefs.at(-1)!.task, /Already said on this merge request \(do not repeat it\):\n- README\.md:3 – Ayse: Bir cümle daha iyi olur\. \(answered: Ekledim\.\)\n- general – Ali: Genel olarak tamam\./);
    assert.equal(entry(await list(svc), 2).group, 'draft');
    const before = posts().length;
    await svc.call('reviews.publish', { id: id(2) });
    assert.deepEqual(posts().slice(before).map((p) => [p.kind, p.body.split('\n').slice(0, 5).join('|')]), [['note', '## Kurultay review||Değişiklik doğru; sorun bulunamadı.||**Satır yorumu yok.**']]);
  });

  it('notes on a review: given when it starts; one added while it works reaches the agent when its turn ends – it reviews again, its new closing word is the summary', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    // a review is named by its merge request or its project folder
    await assert.rejects(svc.call('reviews.addNote', { text: 'x' }), /merge request \(id\) or its project folder \(root\)/);
    await assert.rejects(svc.call('reviews.addNote', { id: id(1), text: '  ' }), /the note is empty/);
    const first = (await svc.call('reviews.addNote', { id: id(1), text: 'Look at the division first' })) as Array<{ id: string; text: string }>;
    const gone = (await svc.call('reviews.addNote', { id: id(1), text: 'A note taken back' })) as Array<{ id: string }>;
    assert.equal(((await svc.call('reviews.removeNote', { id: id(1), note: gone[1].id })) as unknown[]).length, 1);
    assert.deepEqual(((await svc.call('reviews.notes', { id: id(1) })) as Array<{ text: string }>).map((n) => n.text), ['Look at the division first']);
    assert.equal(first.length, 1);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const later: string[] = [];
    script = (step, r) => {
      const last = String(r.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
      if (/^\[Kurultay\] The person added a note to this review while you worked/.test(last)) {
        if (step === 0) later.push(last);
        return [comment(41, 'minor', 'count() için birim testi yok (notlu inceleme).'), call('finish', { summary: 'Notla birlikte: bölme ve count kontrol edildi.' })][step];
      }
      return [comment(12, 'blocker', 'Boş girdide bölen sıfır olur (notlu inceleme).'), { ...call('finish', { summary: 'İlk bakış.' }), after: held } as MockReply][step];
    };
    await svc.call('reviews.start', { id: id(1) });
    await until(async () => ((await get(svc, id(1))).review?.findings.length ?? 0) === 1, 60_000, 'the first finding');
    assert.match(briefs.at(-1)!.task, /Notes from the person who asked for this review – follow them \(what to look at, what to leave alone\):\n- Look at the division first/);
    assert.doesNotMatch(briefs.at(-1)!.task, /A note taken back|Also check count/);
    // written while it works: not in its task – given when its turn ends
    await svc.call('reviews.addNote', { id: id(1), text: 'Also check count()' });
    release();
    const st = (await ended(svc, id(1))).review!;
    assert.equal(later.length, 1, 'the later note reached the agent once');
    assert.match(later[0], /- Also check count\(\)/);
    assert.doesNotMatch(later[0], /Look at the division first/, 'only the new note');
    assert.deepEqual([st.status, st.findings.map((f) => [f.line, f.severity]), st.summary], ['draft', [[12, 'blocker'], [41, 'minor']], 'Notla birlikte: bölme ve count kontrol edildi.']);
    // the notes stay for the next review of the merge request
    assert.deepEqual(((await svc.call('reviews.notes', { id: id(1) })) as Array<{ text: string }>).map((n) => n.text), ['Look at the division first', 'Also check count()']);
    // a local review's notes are its own
    assert.deepEqual(await svc.call('reviews.notes', { root: '/somewhere/else' }), []);
    await svc.call('reviews.discard', { id: id(1) });
  });

  it('notes stay with their review: a queued review gets its own, not another merge request\'s; a stopped review is not given a later note; the notes outlive the app', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    // !1 has notes from the test before; !3 gets its own – the queue's review of !3 is given only those
    await svc.call('reviews.addNote', { id: id(3), text: 'Only the header matters here' });
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
    script = (step) => [call('finish', { summary: 'Başlık doğru.' })][step];
    const n0 = briefs.length;
    await svc.call('reviews.queue', { id: id(3), label: 'team/app!3', title: 'Declare count' });
    await svc.call('jira.queue.pause', { paused: false });
    await until(async () => (((await svc.call('jira.queue')) as Queue).history.length ? true : undefined), 120_000, 'the queued review');
    const queued = briefs.slice(n0).map((b) => b.task).find((t) => /Title: Declare count/.test(t)) ?? '';
    assert.match(queued, /Notes from the person who asked for this review[^\n]*\n- Only the header matters here(\n|$)/);
    assert.doesNotMatch(queued, /Look at the division first|Also check count/, 'not the notes of another merge request');
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));

    // stopped while it works: a note written then is kept, but no turn is asked for it
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    let laterAsked = 0;
    script = (step, r) => {
      const last = String(r.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');
      if (/^\[Kurultay\] The person added/.test(last)) return (laterAsked++, call('finish', { summary: 'olmamalı' }));
      return [{ content: '', after: held } as MockReply][step];
    };
    await svc.call('reviews.start', { id: id(2) });
    await until(async () => ((await get(svc, id(2))).review?.phase === 'reviewing' ? true : undefined), 60_000, 'the review works');
    await svc.call('reviews.addNote', { id: id(2), text: 'Written while it works' });
    await svc.call('reviews.stop', { id: id(2) });
    release();
    const stopped = (await ended(svc, id(2))).review!;
    assert.equal(stopped.status, 'stopped');
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(laterAsked, 0, 'a stopped review is not given the note');
    await svc.call('reviews.discard', { id: id(2) }).catch(() => undefined);

    // a new start of the app reads them
    await svc.dispose();
    const again = service();
    assert.deepEqual(((await again.call('reviews.notes', { id: id(2) })) as Array<{ text: string }>).map((n) => n.text), ['Written while it works']);
    assert.deepEqual(((await again.call('reviews.notes', { id: id(3) })) as Array<{ text: string }>).map((n) => n.text), ['Only the header matters here']);
  });

  it('a review can be stopped: what it found so far stays a draft, nothing is sent; a reviewer that fails says why', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    gl.commit('fix/average', { 'README.md': '# app\n\nNow with averages.\n' }, 'Readme');
    gl.sync(1);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    script = (step) => [call('review_comment', { path: 'README.md', line: 3, severity: 'nit', comment: 'Nokta eksik değil.' }), { content: '', after: held } as MockReply][step];
    const before = posts().length;
    await svc.call('reviews.start', { id: id(1) });
    await until(async () => ((await get(svc, id(1))).review?.findings.length ?? 0) === 1, 60_000, 'the first finding');
    const live = (await get(svc, id(1))).review!;
    assert.deepEqual([live.status, live.phase], ['running', 'reviewing']);
    await assert.rejects(svc.call('reviews.publish', { id: id(1) }), /still runs/);
    await assert.rejects(svc.call('reviews.edit', { id: id(1), finding: 'f1', remove: true }), /still runs/);
    assert.deepEqual(await svc.call('reviews.stop', { id: id(1) }), { ok: true });
    const st = (await ended(svc, id(1))).review!;
    release();
    assert.deepEqual([st.status, st.error, st.findings.map((f) => f.state), st.phase], ['stopped', 'stopped', ['draft'], undefined]);
    assert.equal(posts().length, before);
    assert.deepEqual(await svc.call('reviews.stop', { id: id(1) }), { ok: false });
    assert.equal(entry(await list(svc), 1).group, 'draft');
    await svc.call('reviews.discard', { id: id(1) });

    // a reviewer that ends without a word and without a finding is asked once more: its answer then is the review
    let nudges = 0;
    const nudge = (r: MockRequest) => /\[Kurultay\] Your turn ended without a review/.test(JSON.stringify(r.messages.at(-1)));
    let lastNudge = '';
    const nudgeEnd = (r: MockRequest) => /(Write every comment and the closing word in \w+\.)/.exec(JSON.stringify(r.messages.at(-1)))?.[1] ?? '';
    script = (_step, r) => (nudge(r) ? (nudges++, (lastNudge = nudgeEnd(r)), { content: 'Değişiklik yalnızca README metni; bir sorun görmedim.' }) : { content: '' });
    await svc.call('reviews.start', { id: id(1) });
    const nudged = (await ended(svc, id(1))).review!;
    // (it goes on with the new methods that nobody calls)
    const closing = (r: ReviewState) => r.summary?.split('\n\n')[0];
    assert.deepEqual([nudged.status, closing(nudged), nudged.findings.length], ['draft', 'Değişiklik yalnızca README metni; bir sorun görmedim.', 0]);
    assert.equal(nudges, 1, 'asked once more');
    assert.equal(lastNudge, 'Write every comment and the closing word in Turkish.', 'the nudge asks in the review\'s language');
    await svc.call('reviews.discard', { id: id(1) }).catch(() => undefined);
    // only an empty list of findings, no words: a review that found nothing
    script = () => ({ content: '```json\n[]\n```' });
    await svc.call('reviews.start', { id: id(1) });
    const empty = (await ended(svc, id(1))).review!;
    assert.deepEqual([empty.status, closing(empty), empty.findings.length], ['draft', 'Bulgu yok: değişiklik sağlam görünüyor.', 0]);
    await svc.call('reviews.discard', { id: id(1) }).catch(() => undefined);
    // Settings › GitLab › Review › Language of the comments: English – the role, the nudge and the closing word follow it
    const sfile = join(home, 'settings.json');
    const withLang = (language: string) => writeFileSync(sfile, JSON.stringify({ ...JSON.parse(readFileSync(sfile, 'utf8')), review: { language } }));
    withLang('English');
    let system = '';
    script = (_step, r) => {
      system ||= JSON.stringify(r.messages);
      return nudge(r) ? ((lastNudge = nudgeEnd(r)), { content: '```json\n[]\n```' }) : { content: '' };
    };
    await svc.call('reviews.start', { id: id(1) });
    const english = (await ended(svc, id(1))).review!;
    assert.deepEqual([english.status, closing(english)], ['draft', 'No findings: the change looks sound.']);
    assert.equal(lastNudge, 'Write every comment and the closing word in English.');
    assert.match(system, /Write every comment and the closing word in English/);
    assert.doesNotMatch(system, /in Turkish/);
    await svc.call('reviews.discard', { id: id(1) }).catch(() => undefined);
    withLang('Turkish');
    // a reviewer that stays silent when asked again too: failed, with the reason – no empty draft
    nudges = 0;
    script = (_step, r) => (nudge(r) && nudges++, { content: '' });
    await svc.call('reviews.start', { id: id(1) });
    const failed = (await ended(svc, id(1))).review!;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error ?? '', /ended without a word and without a finding/);
    assert.equal(nudges, 1, 'asked once, not again and again');
    assert.notEqual(entry(await list(svc), 1).group, 'draft');
    await assert.rejects(svc.call('reviews.publish', { id: id(1) }), /found nothing to publish/);
    assert.equal(posts().length, before);
  });

  it('two reviews of one repository at once share its clone without stepping on each other – each on a free model (Auto); a review started by hand that the queue reaches is published when done', async () => {
    const svc = service();
    await setup(svc, gl.token, ['reviewer', 'reviewer-two']);
    await list(svc);
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    // both reviewers give one finding, then wait until the test lets them finish
    script = (step, r) => {
      const task = r.messages.filter((m) => m.role === 'user').map((m) => m.content ?? '').join('\n');
      const readme = /Title: Say what it is/.test(task);
      return [call('review_comment', { path: readme ? 'README.md' : 'src/total.h', line: readme ? 3 : 5, severity: 'nit', comment: readme ? 'Bir not (readme).' : 'Bir not (başlık).' }), { content: '', toolCall: { name: 'finish', args: { summary: 'Tamam.' } }, after: held } as MockReply][step];
    };
    const before = posts().length;
    // no clone yet (as on the first review of a repository): both need it, one makes it
    rmSync(join(home, 'reviews', 'trees'), { recursive: true, force: true });
    rmSync(join(home, 'reviews', 'repos'), { recursive: true, force: true });
    // started in the same moment: the clone is fetched and both work trees are made
    const [a, b] = (await Promise.all([svc.call('reviews.start', { id: id(2) }), svc.call('reviews.start', { id: id(3) })])) as ReviewState[];
    assert.deepEqual([a.status, b.status], ['running', 'running']);
    // (stalled: said with what each review did – the file's own time limit would say nothing; one that failed: at once)
    await until(async () => {
      const [r2, r3] = [(await get(svc, id(2))).review, (await get(svc, id(3))).review];
      if (r2?.status === 'failed' || r3?.status === 'failed') throw new Error('a review failed');
      return (r2?.findings.length ?? 0) === 1 && (r3?.findings.length ?? 0) === 1;
    }, 60_000, 'a finding of each').catch(async (e: Error) => {
      const state = async (n: number) => { const r = (await get(svc, id(n))).review; return { status: r?.status, phase: r?.phase, error: r?.error, findings: r?.findings.length, steps: (r as { steps?: unknown } | undefined)?.steps }; };
      throw new Error(`${e.message}: !2 ${JSON.stringify(await state(2))} · !3 ${JSON.stringify(await state(3))} · model requests ${JSON.stringify(mock.log.slice(-6).map((l) => [l.model, ((l.body.tools ?? []) as Array<{ function?: { name?: string } }>).map((t) => t.function?.name).filter((x) => /review/.test(x ?? '')), JSON.stringify(l.body.messages).slice(-160)]))}`);
    });
    assert.deepEqual((await list(svc)).running.sort(), [id(2), id(3)]);
    // the queue reaches !3 while its review (by hand) runs: it takes it over
    await svc.call('reviews.queue', { id: id(3), label: 'team/app!3' });
    await svc.call('jira.queue.pause', { paused: false });
    const q = (await svc.call('jira.queue')) as Queue;
    assert.deepEqual([q.running, q.items.map((i) => i.state)], ['team/app!3', ['running']]);
    assert.equal((await get(svc, id(3))).review?.mode, 'queue');
    release();
    const two = (await ended(svc, id(2))).review!;
    const three = (await ended(svc, id(3))).review!;
    assert.deepEqual([two.error, two.status, two.mode, two.findings.map((f) => [f.path, f.state])], [undefined, 'draft', 'manual', [['README.md', 'draft']]]);
    assert.deepEqual([three.error, three.status, three.mode, three.findings.map((f) => [f.path, f.state])], [undefined, 'published', 'queue', [['src/total.h', 'published']]]);
    assert.deepEqual([two.model, three.model].sort(), ['reviewer', 'reviewer-two'], 'Auto: each takes a free model – the second the one the first does not use');
    assert.deepEqual(posts().slice(before).map((p) => [p.iid, p.kind]), [[3, 'line'], [3, 'note']], 'only the one of the queue was sent');
    const after = await until(async () => {
      const v = (await svc.call('jira.queue')) as Queue;
      return v.history.length ? v : undefined;
    }, 30_000, 'the queue\'s history');
    assert.deepEqual([after.items.length, after.history[0].status], [0, 'reviewed – 1 comment']);
    await svc.call('reviews.discard', { id: id(2) });
    writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));
  });

  it('the models are being tested: no review starts; the app closes: a running review stops and its findings are kept', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    script = (step) => [call('review_comment', { path: 'README.md', line: 3, severity: 'nit', comment: 'Bir not.' }), { content: '', after: held } as MockReply][step];
    await svc.call('reviews.start', { id: id(1) });
    await until(async () => ((await get(svc, id(1))).review?.findings.length ?? 0) === 1, 60_000, 'the first finding');
    const before = posts().length;
    await svc.dispose();
    release();
    const again = service();
    const st = (await get(again, id(1))).review!;
    assert.deepEqual([st.status, st.findings.map((f) => f.state)], ['stopped', ['draft']]);
    assert.equal(posts().length, before);
    await again.call('reviews.discard', { id: id(1) });
    // a test of the models: the review waits for the person to start it afterwards
    let open = () => {};
    testHeld = new Promise<void>((r) => (open = r));
    const mockTest = again.call('test.models', { kind: 'quick' });
    await assert.rejects(again.call('reviews.start', { id: id(1) }), /the models are being tested – start a review when the test is done/);
    await again.call('test.stop');
    testHeld = undefined;
    open();
    await mockTest;
  });

  /** a merge request of a new file of sixty lines */
  const sixty = (iid: number, branch: string) => {
    gl.commit(branch, { 'src/list.js': Array.from({ length: 60 }, (_, i) => `call(${i + 1});`).join('\n') + '\n' }, 'A list');
    gl.open({ iid, title: `List ${iid}`, author: 'ali', branch });
  };
  const on = (line: number, text: string): MockReply => call('review_comment', { path: 'src/list.js', line, severity: 'major', comment: text });
  const review = async (svc: DesktopService, iid: number, ...steps: MockReply[]): Promise<ReviewState> => {
    script = (step) => [...steps, call('finish', { summary: 'Bakıldı.' })][step];
    await svc.call('reviews.start', { id: id(iid) });
    const st = (await ended(svc, id(iid))).review!;
    assert.equal(st.error, undefined);
    return st;
  };
  const publish = (svc: DesktopService, iid: number) => svc.call('reviews.publish', { id: id(iid) }) as Promise<ReviewState>;

  it('a comment that was resolved, or answered as done, says nothing of the code as it is now: "still not fixed" comes through; one nobody answered is said, on its line and close to it', async () => {
    const svc = service();
    await setup(svc);
    sixty(4, 'fix/still');
    await list(svc);
    gl.refuseLines.add(58);
    const first = await review(svc, 4, on(3, 'Boş listede sıfıra bölünür.'), on(20, 'Bağlantı kapatılmıyor.'), on(40, 'Kilit bırakılmıyor.'), on(58, 'Bildirimi yok.'));
    assert.equal(first.findings.length, 4);
    assert.equal((await publish(svc, 4)).status, 'published');
    gl.refuseLines.clear();
    // the author pushes fixes that do not help: one thread is resolved, one has Kurultay's own answer (Fix with AI)
    gl.commit('fix/still', { 'README.md': '# app\n\nFixed.\n' }, 'Fix');
    gl.sync(4);
    // (a look shows what is known while the server takes its time)
    const thread = (line: number) => until(async () => (await get(svc, id(4))).discussions.find((d) => d.line === line)?.id, 60_000, `the comment on line ${line}`);
    gl.resolve(4, await thread(3));
    gl.reply(4, await thread(40), 'ozkan', 'Yapıldı (1a2b3c4d): `README.md`.\n\n— Kurultay');
    // (as a model answers that says "right" to everything, and names the other one when it is the same)
    look = (said) => ({ content: `\`\`\`json\n${JSON.stringify({ findings: [...said.matchAll(/^(F\d+), (.*)$(?:\n^Close to it.*"same": "(\w+)" – the id.*$)?/gm)].map(([, fid, text, same]) => ({ id: fid, verdict: 'right', ...(same && /başka sözlerle|düzelmedi/.test(text!) ? { same } : {}) })) })}\n\`\`\`` });
    try {
      const st = await review(svc, 4,
        on(3, 'Boş listede sıfıra bölünür.'),
        on(20, 'Bağlantı kapatılmıyor.'),
        on(22, 'Tutamak sızıyor (başka sözlerle).'),
        // the same mistake at another place
        on(26, 'Bağlantı kapatılmıyor.'),
        on(41, 'Kilit hâlâ tutuluyor, düzelmedi.'),
        // (its comment stands on no line)
        on(58, 'Bildirimi yok.'));
      assert.deepEqual(st.findings.map((f) => [f.line, f.body]), [[3, 'Boş listede sıfıra bölünür.'], [26, 'Bağlantı kapatılmıyor.'], [41, 'Kilit hâlâ tutuluyor, düzelmedi.']]);
      assert.deepEqual(st.leftOut?.map((f) => [f.line, f.why]), [[20, 'src/list.js:20 için aynı sorun önceden yazılmış'], [58, 'src/list.js:58 için aynı sorun önceden yazılmış'], [22, 'src/list.js:20 için aynı sorun önceden yazılmış']]);
    } finally {
      look = undefined;
    }
    const { task } = briefs.at(-1)!;
    assert.match(task, /- src\/list\.js:3 – [^\n]* Boş listede[^\n]* \(settled since\)/);
    assert.match(task, /- src\/list\.js:40 – [^\n]* Kilit[^\n]* \(settled since\)/);
    assert.equal(task.match(/\(settled since\)/g)!.length, 2);
    assert.match(task, /when the code as it is now still has that problem, give it again\./);
    await svc.call('reviews.discard', { id: id(4) });
    // only what is said already, and no word of its own: it is open – nobody says that the change looks sound
    script = (step) => [on(20, 'Bağlantı kapatılmıyor.'), { content: '```json\n[]\n```' }][step]!;
    await svc.call('reviews.start', { id: id(4) });
    assert.equal((await ended(svc, id(4))).review!.summary, 'Yeni bir sorun bulunmadı; daha önce yazılan şu yorumlar hâlâ geçerli: src/list.js:20.');
    await svc.call('reviews.discard', { id: id(4) });
  });

  it('two computers: the newer review counts – the head was reviewed on the other one, and the next review goes on from there', async () => {
    const state = join(home, 'reviews', 'state');
    const here = service();
    await setup(here);
    sixty(5, 'fix/two');
    await list(here);
    await review(here, 5);
    await publish(here, 5);
    gl.commit('fix/two', { 'README.md': '# app\n\nTwo.\n' }, 'Two');
    gl.sync(5);
    const second = gl.head(5);
    const group = async (svc: DesktopService) => entry(await list(svc), 5).group;
    assert.equal(await group(here), 'changed');
    // the other computer has its own record
    renameSync(state, `${state}-here`);
    try {
      const there = service();
      await review(there, 5);
      await publish(there, 5);
      assert.equal(await group(there), 'reviewed');
      await there.dispose();
    } finally {
      rmSync(state, { recursive: true, force: true });
      renameSync(`${state}-here`, state);
    }
    await until(async () => (await group(here)) === 'reviewed', 10_000, 'what the other computer did');
    assert.equal((await get(here, id(5))).review?.sha, gl.git(['rev-parse', `${second}~1`]), 'its own record is the older one');
    gl.commit('fix/two', { 'src/total.h': `${FILES['src/total.h']}int three();\n` }, 'Three');
    gl.sync(5);
    assert.equal(await group(here), 'changed');
    const st = await review(here, 5);
    assert.deepEqual([st.since, st.files, st.added], [second, 1, 1]);
    await here.call('reviews.discard', { id: id(5) });
  });

  it('the list says how many comments there are when the server\'s own number stays behind: as many as were read, and Kurultay\'s own with them; another number of the server counts again', async () => {
    let svc = service();
    await setup(svc);
    sixty(6, 'fix/count');
    gl.say(6, 'ayse', 'Merhaba.');
    const said = async () => entry(await list(svc), 6).userNotes;
    assert.equal(await said(), 1);
    gl.countStays(6, true);
    gl.say(6, 'ayse', 'Bir soru.', undefined, [['ali', 'Bir yanıt.']]);
    await get(svc, id(6));
    assert.equal(await said(), 3);
    await review(svc, 6, on(3, 'Boş listede sıfıra bölünür.'));
    assert.equal((await publish(svc, 6)).status, 'published');
    assert.equal(await said(), 5);
    await svc.dispose();
    svc = service();
    assert.equal(await said(), 5, 'a new start');
    await get(svc, id(6));
    assert.equal(await said(), 5);
    gl.countStays(6, false);
    assert.equal(await said(), 5);
    gl.say(6, 'ayse', 'Teşekkürler.');
    assert.equal(await said(), 6, 'the server knows of one more');

    // one the server says has none: its group goes by what was read, and the list is drawn anew when it is
    sixty(12, 'fix/count-none');
    gl.countStays(12, true);
    const row = async () => { const m = entry(await list(svc), 12); return [m.userNotes, m.group]; };
    assert.deepEqual(await row(), [0, 'unreviewed']);
    gl.say(12, 'ayse', 'Merhaba.');
    let drawn = 0;
    svc.on('change', (e: { topic: string }) => void (e.topic === 'reviews' && drawn++));
    await get(svc, id(12));
    await until(() => drawn > 0, 10_000, 'the list to be drawn anew');
    assert.deepEqual(await row(), [1, 'reviewed']);
    gl.countStays(12, false);
  });

  it('… and it stays right: comments that were deleted, a closing note that failed, a comment whose answer was lost, an answer of the server that came too late, the app closed at once', async () => {
    let lose = 0;
    let slow = false;
    let release = (): void => undefined;
    const slowly: typeof fetch = async (url, init) => {
      const comments = /\/(discussions|threads)(\?|$)/.test(String(url));
      const r = await fetch(url, init);
      // (a gateway gives up; the server wrote it all the same)
      if (comments && init?.method === 'POST' && lose && !--lose) return new Response('{}', { status: 504 });
      if (comments && (init?.method ?? 'GET') === 'GET' && slow) {
        slow = false;
        const text = await r.text();
        await new Promise<void>((ok) => (release = ok));
        return new Response(text, { status: r.status, headers: { 'content-type': 'application/json' } });
      }
      return r;
    };
    let svc = service({ fetch: slowly, reviewListTtlMs: 60_000 });
    await setup(svc);
    for (const [iid, name] of [[7, 'deleted'], [8, 'behind'], [9, 'closing'], [10, 'lost'], [11, 'late']] as const) {
      sixty(iid, `fix/count-${name}`);
      gl.say(iid, 'ayse', 'Merhaba.');
    }
    const said = async (iid: number) => entry(await list(svc), iid).userNotes;
    /** … as the window shows it, with no new round to the server */
    const shown = async (iid: number) => entry((await svc.call('reviews.list')) as List, iid).userNotes;
    const three = async (iid: number) => void (await review(svc, iid, on(3, 'Boş listede sıfıra bölünür.'), on(40, 'Sonuç kullanılmıyor.')));

    // deleted on the server, whose number is right: 4, then 1
    await list(svc);
    await three(7);
    await publish(svc, 7);
    assert.equal(await shown(7), 4);
    await get(svc, id(7));
    assert.equal(await said(7), 4);
    gl.unsay(7, 1);
    assert.equal(await said(7), 1);
    assert.equal(await said(7), 1, 'and it stays so');

    // the server's number is behind, and what was written is deleted before it moves: it never does
    gl.countStays(8, true);
    await three(8);
    await publish(svc, 8);
    gl.unsay(8, 1);
    await svc.dispose();
    svc = service({ fetch: slowly, reviewListTtlMs: 60_000 });
    await until(async () => (await said(8)) === 1, 10_000, 'the comments that are left');

    // the closing note fails after two comments were written: they count
    gl.countStays(9, true);
    await three(9);
    gl.fail({ note: 500, times: 1 });
    await assert.rejects(publish(svc, 9));
    gl.fail(undefined);
    assert.equal(await shown(9), 3);
    assert.equal((await publish(svc, 9)).status, 'published');
    assert.equal(await shown(9), 4);

    // a comment whose answer was lost (the closing note went after it): the page counts it, the next Publish does not once more
    gl.countStays(10, true);
    await three(10);
    lose = 2;
    assert.equal((await publish(svc, 10)).status, 'draft');
    await get(svc, id(10));
    assert.equal(await said(10), 4);
    assert.equal((await publish(svc, 10)).status, 'published');
    assert.equal(await shown(10), 4);

    // a read that began before Publish answers after it
    gl.countStays(11, true);
    await three(11);
    slow = true;
    await svc.call('reviews.get', { id: id(11), refresh: true });
    await publish(svc, 11);
    assert.equal(await shown(11), 4);
    release();
    await sleep(200);
    assert.equal(await shown(11), 4, 'the old answer');

    // the app is closed before the list was read again
    await svc.dispose();
    svc = service();
    assert.equal(await said(11), 4, 'a new start');
    for (const iid of [8, 9, 10, 11]) gl.countStays(iid, false);
  });

  it('what was reviewed is asked once for each merge request, also after a new start; a server that refuses is left alone for five minutes', async (t) => {
    for (let n = 21; n <= 32; n++) {
      gl.open({ iid: n, title: `Many ${n}`, author: 'ali', branch: 'docs/readme' });
      gl.say(n, 'ayse', 'Merhaba.');
    }
    const kept = join(home, 'reviews', 'on-server.json');
    rmSync(kept, { force: true });
    /** the reads of comments by a look at the list (Azure DevOps gives no number with it: each is read with every list, that is `beyond` nothing) */
    const looked = async (svc: DesktopService) => {
      const server = kind === 'gitlab' ? gl.gl! : gl.az!;
      const hits = () => server.hits.filter((h) => /\/(discussions|threads)$/i.test(h)).length;
      // (the list is there after a second, the comments are read on behind it: one before that is not at its end joins the next)
      const rest = async () => {
        for (let n = -1; n !== hits() || server.pending; await sleep(400)) n = hits();
      };
      await rest();
      const before = hits();
      const { items } = await list(svc);
      await rest();
      return { all: hits() - before, beyond: hits() - before - (kind === 'azure' ? items.length : 0) };
    };
    const reads = async (svc: DesktopService) => (await looked(svc)).beyond;
    const start = async () => {
      const svc = service();
      await setup(svc);
      return svc;
    };
    const many = kind === 'gitlab' ? 12 : 0;
    let svc = await start();
    const first = await reads(svc);
    assert.ok(first >= many && first <= (await list(svc)).items.length, `${first} reads`);
    assert.equal(await reads(svc), 0);
    await svc.dispose();
    svc = await start();
    assert.equal(await reads(svc), 0, 'a new start');
    gl.say(21, 'ayse', 'Bir daha.');
    assert.equal(await reads(svc), Math.min(many, 1), 'a new comment');
    assert.equal(Object.keys(JSON.parse(readFileSync(kept, 'utf8')) as object).includes(id(21)), true);
    // merged: it is forgotten
    gl.shut(22);
    await reads(svc);
    assert.equal(Object.keys(JSON.parse(readFileSync(kept, 'utf8')) as object).includes(id(22)), false);
    await svc.dispose();

    rmSync(kept, { force: true });
    svc = await start();
    gl.fail({ discussions: 429 });
    try {
      const refused = (await looked(svc)).all;
      assert.ok(refused >= 1 && refused <= 4, `${refused} reads`);
      assert.equal((await looked(svc)).all, 0, 'not asked again');
      gl.fail(undefined);
      assert.equal((await looked(svc)).all, 0, 'nor when it would answer');
      const now = Date.now.bind(Date);
      t.mock.method(Date, 'now', () => now() + 5 * 60_000 + 1);
      assert.ok((await looked(svc)).all >= 11, 'five minutes later');
    } finally {
      gl.fail(undefined);
      t.mock.restoreAll();
    }
  });
});
}
