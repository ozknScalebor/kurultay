import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it as test } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { REVIEW_MARK, type ReviewState } from '../../src/desktop/reviews.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { fakeHost, type FakeHost, type HostKind } from '../fake-git-host.js';
import { reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * Merge request reviews, the less common ways: a change in two languages with a skill of the
 * repository's own, files that were renamed, deleted or are binary, a change too long for the
 * task, one that changes nothing, a server without diff_refs, a commit that cannot be fetched,
 * a reviewer that does not finish, comments the server does not take at all, the app closed in
 * the middle, merge requests that were closed, a server that fails after the list was read,
 * and the queue with reviews that fail, are sent in part or are stopped – on each git server
 * (GitLab, Azure DevOps Server).
 */

const home = tmpProject({}, { prefix: 'k-desktop-review-edges-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

type Item = { id: string; iid: number; group: string; running: boolean; userNotes: number; review?: { status: string; findings: number; drafts: number; error?: string } };
type List = { error?: string; items: Item[]; more: boolean };
type Detail = { mr: { id: string; title: string; sha: string }; group: string; running: boolean; error?: string; review?: ReviewState; discussions: Array<{ id: string; path?: string; line?: number; kurultay: boolean; notes: Array<{ body: string }> }> };
type Queue = { running?: string; paused: boolean; items: Array<{ key: string; state: string; review?: string }>; history: Array<{ key: string; status: string; review?: string; error?: string }> };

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

const A_CPP = '#include <vector>\n\nint sum(const std::vector<int>& v) {\n  int s = 0;\n  for (auto x : v) s += x;\n  return s;\n}\n';
const A_CPP_CHANGED = A_CPP.replace('for (auto x : v)', 'for (int x : v)') + 'int twice(int x) { return x + x; }\n';
const KEEP_MD = Array.from({ length: 12 }, (_, i) => `Line ${i + 1} of the guide.`).join('\n') + '\n';
const java = (name: string, body = '') => `package x;\n\npublic class ${name} {\n${body}}\n`;
const FILES = {
  'CMakeLists.txt': 'cmake_minimum_required(VERSION 3.10)\nproject(app CXX)\nset(CMAKE_CXX_STANDARD 11)\nadd_library(a src/a.cpp)\n',
  'src/a.cpp': A_CPP,
  'bundle/META-INF/MANIFEST.MF': 'Bundle-SymbolicName: x\nBundle-RequiredExecutionEnvironment: JavaSE-1.6\n',
  'bundle/src/x/A.java': java('A'),
  'bundle/src/x/B.java': java('B'),
  'docs/keep.md': KEEP_MD,
  'docs/old.md': 'Old.\nNotes.\n',
  'README.md': '# app\n',
  // the repository's own review rules for its old Java
  '.kurultay/skills/team-java/SKILL.md': '---\nname: team-java\ndescription: The team\'s rules for the OSGi bundles\ntag: review\nlanguages: [java]\nstandard: "<8"\n---\n# Team Java\nNo lambdas: the bundles build with Java 6.\n',
  '.kurultay/skills/team-python/SKILL.md': '---\nname: team-python\ndescription: The team\'s Python rules\ntag: review\nlanguages: [python]\n---\n# Team Python\nType hints.\n',
};

/** the last scenario of part 1, and of part 2 */
export type EdgesPart = 1 | 2 | 3;
const LAST = [6, 13];

/**
 * the suite on one git server, in three parts: each in a test file of its own, so that each stays well
 * within a file's two minutes on Windows (a fake server's git runs there cost much more)
 */
export function reviewEdgesSuite(kind: HostKind, part: EdgesPart): void {
  let n = 0;
  const it: typeof test = ((...args: Parameters<typeof test>) => (++n > (LAST[part - 2] ?? 0) && n <= (LAST[part - 1] ?? Infinity) ? test(...args) : undefined)) as typeof test;
  describe(`desktop service: merge request reviews, the less common ways (${kind}, part ${part})`, () => {
  let gl: FakeHost;
  let mock: MockServerHandle;
  let script: (step: number, req: MockRequest) => MockReply | undefined;
  /** what the model answers when it is asked to choose the skills (undefined: nothing useful) */
  let chooses: string[] | undefined;
  const choices: string[] = [];
  /** what the second look answers for each finding (none: that it is right) */
  let looks: ((finding: string) => Record<string, unknown>) | undefined;
  const briefs: Array<{ system: string; task: string }> = [];
  const svcs: DesktopService[] = [];
  const service = () => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, reviewListTtlMs: 0, reviewLateMs: 500 });
    svcs.push(s);
    return s;
  };
  const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
  const comment = (path: string, line: number, severity: string, text: string, extra: Record<string, unknown> = {}) => call('review_comment', { path, line, severity, comment: text, ...extra });
  const finish = (summary: string) => call('finish', { summary });
  const id = (iid: number) => gl.id(iid);
  const posts = () => gl.posts();
  const stateFile = (iid: number) => join(home, 'reviews', 'state', `${id(iid).replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  const tree = (iid: number) => join(home, 'reviews', 'trees', `${gl.dir}-${iid}`);
  /** the work tree of a review of an earlier version, or of one the app was closed in */
  const old = (iid: number) => {
    mkdirSync(tree(iid), { recursive: true });
    writeFileSync(join(tree(iid), 'left.txt'), 'left');
  };
  const emptyQueue = () => writeFileSync(join(home, 'jira-queue.json'), JSON.stringify({ paused: true, items: [], history: [] }));

  before(async () => {
    gl = await fakeHost(kind, { files: FILES, me: 'ozkan' });
    // !1: Java of a bundle and C++
    gl.commit('feat/two-languages', { 'bundle/src/x/A.java': java('A', '  int one() { return 1; }\n'), 'bundle/src/x/B.java': java('B', '  int two() { return 2; }\n'), 'src/a.cpp': A_CPP_CHANGED }, 'Two languages');
    gl.open({ iid: 1, title: 'Two languages', author: 'ali', branch: 'feat/two-languages' });
    // !2: a renamed file with a change, a deleted one, a new one, a binary one
    gl.git(['mv', 'docs/keep.md', 'docs/guide.md']);
    gl.git(['checkout', '-q', '-b', 'chore/moves']);
    gl.git(['commit', '-q', '-m', 'Rename the guide']);
    gl.git(['push', '-q', 'origin', 'chore/moves']);
    gl.git(['checkout', '-q', 'main']);
    gl.commit('chore/moves', { 'docs/guide.md': KEEP_MD.replace('Line 6 of the guide.', 'Line six of the guide.'), 'docs/old.md': null, 'src/b.cpp': 'int one() {\n  return 1;\n}\n', 'img.bin': 'PNG\u0000\u0001\u0002binary\u0000' }, 'Move things');
    gl.open({ iid: 2, title: 'Move things', author: 'ali', branch: 'chore/moves' });
    // !3: more than fits the reviewer's task
    gl.commit('feat/big', { 'big.cpp': Array.from({ length: 1600 }, (_, i) => `int value_number_${i}() { return ${i}; } // one of very many functions`).join('\n') + '\n', 'src/a.cpp': A_CPP_CHANGED }, 'A big one');
    gl.open({ iid: 3, title: 'A big one', author: 'ali', branch: 'feat/big' });
    // !4: a change and its opposite: nothing against the target branch
    gl.commit('fix/nothing', { 'README.md': '# app!\n' }, 'Change');
    gl.commit('fix/nothing', { 'README.md': '# app\n' }, 'And back');
    gl.open({ iid: 4, title: 'Nothing left', author: 'ali', branch: 'fix/nothing' });
    // !5, !6, !7, !8: small changes of C++
    for (const [iid, branch] of [[5, 'fix/five'], [6, 'fix/six'], [7, 'fix/seven'], [8, 'fix/eight']] as const) {
      gl.commit(branch, { 'src/a.cpp': A_CPP_CHANGED }, `Change ${iid}`);
      gl.open({ iid, title: `Change ${iid}`, author: 'ali', branch });
    }

    mock = await startMockServer([
      {
        id: 'reviewer',
        quality: 'good',
        tools: true,
        ctx: 65_536,
        handler: (r) => {
          const text = r.messages.map((m) => m.content ?? '').join('\n');
          if (/Choose the review skills/.test(text)) {
            choices.push(text);
            return { content: chooses ? JSON.stringify({ skills: chooses }) : 'I cannot say.' };
          }
          const brief = String(r.messages.findLast((m) => m.role === 'user')?.content ?? '');
          if (looks && brief.startsWith('You check the findings of a code review')) return { content: JSON.stringify({ findings: [...brief.matchAll(/^(F\d+), .*$/gm)].map((m) => ({ id: m[1], ...looks!(m[0]) })) }) };
          return reviewerTurn(r, /You review a merge request/, script, (brief) => briefs.push({ system: brief, task: brief }));
        },
      },
    ]);
  });
  after(async () => {
    for (const s of svcs) await s.dispose();
    await mock?.close();
    await gl?.close();
  });

  const setup = async (svc: DesktopService, more: Record<string, unknown> = {}) => {
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, ...gl.access() } });
    const file = join(home, 'settings.json');
    const settings = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Record<string, Record<string, unknown>>) : {};
    writeFileSync(file, JSON.stringify({ ...settings, review: {}, ...more }));
  };
  const list = (svc: DesktopService) => svc.call('reviews.list', { refresh: true }) as Promise<List>;
  // (what is known is shown when the server takes longer than a second: a test reads what it says now)
  const get = (svc: DesktopService, mr: string) =>
    until(async () => {
      const d = (await svc.call('reviews.get', { id: mr, refresh: true })) as Detail & { reading?: true };
      return d.reading ? undefined : d;
    }, 60_000, 'the merge request as the server has it');
  const item = async (svc: DesktopService, iid: number) => (await list(svc)).items.find((m) => m.iid === iid)!;
  const ended = (svc: DesktopService, mr: string) =>
    until(async () => {
      const d = await get(svc, mr);
      return d.running ? undefined : d;
    }, 120_000, `the end of the review of ${mr}`);
  const review = async (svc: DesktopService, iid: number) => {
    await svc.call('reviews.start', { id: id(iid) });
    return (await ended(svc, id(iid))).review!;
  };

  it('a change in two languages: each with its standard, the skills of both – the repository\'s own among them – and the model chooses; comments in English when the setting says so', async () => {
    const svc = service();
    await setup(svc, { review: { language: 'English' } });
    chooses = ['review-general', 'review-java', 'review-java-legacy', 'team-java', 'review-of-nothing'];
    const answers: string[] = [];
    script = (step, r) => {
      if (step > 0) answers.push(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '');
      return [comment('bundle/src/x/A.java', 4, 'minor', 'Name says nothing.'), finish('Two small methods.')][step];
    };
    // started without the list having been read: the merge request is asked for by its id
    const st = await review(svc, 1);
    assert.equal(st.error, undefined);
    assert.deepEqual([st.status, st.title, st.project, st.files], ['draft', 'Two languages', gl.path, 3]);
    assert.deepEqual(st.languages, [
      { lang: 'java', label: 'Java', files: 2, version: '6', from: 'bundle/META-INF/MANIFEST.MF' },
      { lang: 'cpp', label: 'C++', files: 1, version: '11', from: 'CMakeLists.txt' },
    ]);
    // the candidates: no skill of Python, of modern Java or of C++ before 11
    const asked = choices.at(-1)!;
    assert.match(asked, /Languages: Java 6 – 2 file\(s\); C\+\+ 11 – 1 file\(s\)/);
    assert.match(asked, /- team-java \[java <8\]: The team's rules for the OSGi bundles/);
    for (const n of ['review-general [every language]', 'review-cpp [', 'review-cpp-modern [', 'review-java [', 'review-java-legacy [']) assert.ok(asked.includes(`- ${n}`), n);
    for (const n of ['team-python', 'review-java-modern', 'review-cpp-legacy', 'review-c [']) assert.ok(!asked.includes(`- ${n}`), n);
    // what the model chose is used, what it left out is named, a name that is no skill is nothing
    assert.deepEqual(st.skills.map((s) => [s.name, s.builtin]).sort(), [['review-general', true], ['review-java', true], ['review-java-legacy', true], ['team-java', false]]);
    assert.deepEqual([...(st.skippedSkills ?? [])].sort(), ['review-cpp', 'review-cpp-modern']);
    const b = briefs.at(-1)!;
    assert.match(b.system, /## team-java\n# Team Java\nNo lambdas: the bundles build with Java 6\./);
    assert.ok(!b.system.includes('## review-cpp'), 'a skill the model left out is not in the instructions');
    assert.match(b.system, /Write every comment and the closing word in English/);
    assert.match(b.task, /Languages: Java 6 \(from bundle\/META-INF\/MANIFEST\.MF\); C\+\+ 11 \(from CMakeLists\.txt\)/);
    assert.match(answers[0], /^Taken: bundle\/src\/x\/A\.java:4\.$/);
    const before = posts().length;
    await svc.call('reviews.publish', { id: id(1) });
    const sent = posts().slice(before);
    assert.equal(sent[0].body, `**Minor:** Name says nothing.\n\n<sub>${REVIEW_MARK}</sub>`);
    assert.equal(sent[1].body, `## Kurultay review\n\nTwo small methods.\n\nNew methods no use of was found in the project: \`A.one\` (bundle/src/x/A.java:4), \`B.two\` (bundle/src/x/B.java:4), \`twice\` (src/a.cpp:8)\n\n**1 line comment:** 1 minor\nLanguages: Java 6, C++ 11\nRules: ${st.skills.map((s) => s.name).join(', ')}\nReviewed commit: ${gl.head(1).slice(0, 10)}\n\n<sub>${REVIEW_MARK} · reviewer</sub>`);

    // a model that cannot choose: every candidate is used
    chooses = undefined;
    gl.commit('feat/two-languages', { 'bundle/src/x/B.java': java('B', '  int two() { return 2; }\n  int three() { return 3; }\n'), 'bundle/src/x/Ölçü.java': java('Olcu', '  int four() { return 4; }\n') }, 'Three');
    gl.sync(1);
    script = (step) => [finish('Fine.')][step];
    const again = await review(svc, 1);
    // the second review looked at the files that changed since: their language only, and the skills of that
    assert.deepEqual(again.languages.map((l) => [l.lang, l.files]), [['java', 2]]);
    assert.deepEqual(again.skills.map((s) => s.name).sort(), ['review-general', 'review-java', 'review-java-legacy', 'team-java']);
    assert.deepEqual(again.skippedSkills ?? [], []);
    assert.ok(!choices.at(-1)!.includes('- review-cpp'), 'no C++ skill is offered for a change of Java');
    await svc.call('reviews.discard', { id: id(1) });
  });

  it('renamed, deleted, new and binary files: the reviewer is told which is which; a comment needs a line that exists; an unchanged line of a renamed file carries both names', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    const answers: string[] = [];
    script = (step, r) => {
      if (step > 0) answers.push(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '');
      return [
        comment('docs/old.md', 1, 'minor', 'Bu dosya gerekli.'),
        comment('img.bin', 1, 'minor', 'İkili dosya.'),
        // a path as the reviewer may shorten it
        comment('b.cpp', 2, 'nit', 'Sabit olabilir.'),
        // an unchanged line beside the changed one
        comment('docs/guide.md', 5, 'nit', 'Bu satır da güncellenmeli.'),
        finish('Taşıma doğru.'),
      ][step];
    };
    const st = await review(svc, 2);
    assert.equal(st.error, undefined);
    const b = briefs.at(-1)!;
    assert.match(b.task, /Changed files \(4, \+4 −3\):/);
    assert.match(b.task, /\n- docs\/guide\.md \(\+1 −1, renamed from docs\/keep\.md\)/);
    assert.match(b.task, /\n- docs\/old\.md \(\+0 −2, deleted\)/);
    assert.match(b.task, /\n- src\/b\.cpp \(\+3 −0, added\)/);
    assert.match(b.task, /\n- img\.bin \(\+0 −0, added\)/);
    assert.match(answers[0], /docs\/old\.md is deleted by this merge request: there is no line to comment on\. Say it in the summary\./);
    assert.match(answers[1], /img\.bin is a binary file: there is no line to comment on/);
    assert.match(answers[2], /^Taken: src\/b\.cpp:2\.$/);
    assert.match(answers[3], /^Taken: docs\/guide\.md:5\.$/);
    // the language is that of the code that is there: not of the deleted or the binary file
    assert.deepEqual(st.languages.map((l) => [l.lang, l.files, l.version]), [['cpp', 1, '11']]);
    assert.deepEqual(st.findings.map((f) => [f.path, f.oldPath, f.line, f.oldLine]), [['src/b.cpp', 'src/b.cpp', 2, undefined], ['docs/guide.md', 'docs/keep.md', 5, 5]]);
    const before = posts().length;
    await svc.call('reviews.publish', { id: id(2) });
    assert.deepEqual(posts().slice(before, before + 2).map((p) => [p.kind, p.path, p.line]), [['line', 'src/b.cpp', 2], ['line', 'docs/guide.md', 5]]);
    // GitLab takes both names and both lines of the unchanged line of the renamed file
    if (kind === 'gitlab') {
      assert.deepEqual(gl.gl!.posts.slice(before, before + 2).map((p) => p.position), [
        { position_type: 'text', base_sha: gl.base(2), start_sha: gl.base(2), head_sha: gl.head(2), new_path: 'src/b.cpp', old_path: 'src/b.cpp', new_line: 2 },
        { position_type: 'text', base_sha: gl.base(2), start_sha: gl.base(2), head_sha: gl.head(2), new_path: 'docs/guide.md', old_path: 'docs/keep.md', new_line: 5, old_line: 5 },
      ]);
    }
  });

  it('a change too long for one conversation goes in parts of at most 400 lines: every line of it is given to one, each finding is taken, and a last look closes the review', async () => {
    const svc = service();
    await setup(svc);
    const first = briefs.length;
    script = (step) => [comment('big.cpp', 1500, 'minor', 'Çok fazla işlev.'), finish('Büyük.')][step];
    const st = await review(svc, 3);
    assert.equal(st.error, undefined);
    assert.deepEqual([st.files, st.added, st.findings.map((f) => [f.path, f.line])], [2, 1602, [['big.cpp', 1500]]]);
    const parts = briefs.slice(first, -1);
    const b = parts.at(-1)!;
    assert.match(b.task, /Changed files \(2, \+1602 −1\):\n- big\.cpp \(\+1600 −0, added\)\n- src\/a\.cpp \(\+2 −1\)/);
    // every added line of the file is in exactly one part
    const given = parts.flatMap((p) => [...p.task.matchAll(/^\+ +(\d+) {2}int value_number_/gm)].map((m) => Number(m[1])));
    assert.deepEqual([...given].sort((x, y) => x - y), Array.from({ length: 1600 }, (_, i) => i + 1));
    for (const p of parts) {
      const change = /The change – [^\n]*\n\n([\s\S]*?)\n\n(?:The methods these lines touch|Declared elsewhere|Open a file only)/.exec(p.task)![1]!;
      assert.ok(change.split('\n').length <= 401 && change.length <= 20_100, `a part stays small (${change.split('\n').length} lines, ${change.length} characters)`);
    }
    assert.match(parts.map((p) => p.task).join('\n'), /### src\/a\.cpp\n@@ line 2/);
    // the last look: from the summaries, without the code
    const last = briefs.at(-1)!.task;
    assert.match(last, /This change was reviewed in \d+ parts, each by somebody who saw only that part/);
    assert.match(last, /What each part does:\n1\. [^\n]*: Büyük\./);
    assert.ok(!last.includes('The change – every line'), 'no code in it');
    assert.ok(!existsSync(join(tree(3), '.kurultay', 'review', 'change.diff')));
    await svc.call('reviews.discard', { id: id(3) });
  });

  it('a merge request that changes nothing, and one whose commit the server does not have: failed with the reason, no draft, nothing to publish', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    let asked = 0;
    script = () => {
      asked++;
      return finish('x');
    };
    const none = await review(svc, 4);
    assert.deepEqual([none.status, none.error, none.findings.length, none.phase], ['failed', 'the merge request changes nothing against its target branch', 0, undefined]);
    assert.deepEqual([(await item(svc, 4)).group, (await item(svc, 4)).review?.error], ['unreviewed', 'the merge request changes nothing against its target branch']);
    await assert.rejects(svc.call('reviews.publish', { id: id(4) }), /found nothing to publish – run it again/);
    // a merge request whose head never reached the repository
    gl.ghost(9, 'Lost', 'ali', 'd'.repeat(40));
    const lost = await review(svc, 9);
    assert.equal(lost.status, 'failed');
    assert.ok((lost.error ?? '').includes(`the merge request's commit dddddddddd could not be fetched from ${gl.path}`), lost.error);
    assert.ok(!(lost.error ?? '').includes(gl.token), 'no token in what is shown');
    gl.shut(9);
    assert.equal(asked, 0, 'no model was asked about either');
    assert.ok(!existsSync(tree(9)));
  });

  it('a server that does not say where the branches met (GitLab without diff_refs; Azure never does): the change is taken from where the branch left its target, also when the target went on since', async () => {
    const svc = service();
    await setup(svc);
    const [head, base] = [gl.head(7), gl.base(7)];
    gl.commit('main', { 'README.md': '# app\n\nMain went on.\n' }, 'Main goes on');
    assert.notEqual(gl.git(['rev-parse', 'main']), base);
    if (gl.gl) gl.gl.noDiffRefs = true;
    try {
      script = (step) => [comment('src/a.cpp', 8, 'minor', 'Çarpma daha açık.'), finish('Tamam.')][step];
      const st = await review(svc, 7);
      assert.equal(st.error, undefined);
      assert.deepEqual([st.refs?.base_sha, st.refs?.head_sha], [base, head]);
      if (kind === 'gitlab') assert.deepEqual(st.refs, { base_sha: base, start_sha: base, head_sha: head });
      // only the branch's own change, not what the target got meanwhile
      assert.deepEqual([st.files, st.added, st.removed], [1, 2, 1]);
      assert.match(briefs.at(-1)!.task, /Changed files \(1, \+2 −1\):\n- src\/a\.cpp \(\+2 −1\)\n/);
      assert.ok(!briefs.at(-1)!.task.includes('### README.md'));
      const before = posts().length;
      await svc.call('reviews.publish', { id: id(7) });
      assert.deepEqual([posts()[before]!.path, posts()[before]!.line], ['src/a.cpp', 8]);
      if (kind === 'gitlab') assert.deepEqual(gl.gl!.posts[before]!.position, { position_type: 'text', base_sha: base, start_sha: base, head_sha: head, new_path: 'src/a.cpp', old_path: 'src/a.cpp', new_line: 8 });
    } finally {
      if (gl.gl) gl.gl.noDiffRefs = false;
    }
  });

  it('the reviewing agent only reads: an edit and a command are refused without asking; an agent without Kurultay\'s tool gives its findings as JSON at the end', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    const told: string[] = [];
    // (its work tree goes with it: looked at before its last word)
    let left: { broken: boolean; hacked: boolean } | undefined;
    script = (step, r) => {
      if (step > 0) told.push(String(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? ''));
      if (step === 3) left = { broken: readFileSync(join(tree(5), 'src', 'a.cpp'), 'utf8').includes('broken'), hacked: existsSync(join(tree(5), 'hacked.txt')) };
      return [
        call('write_file', { path: 'src/a.cpp', content: 'broken' }),
        call('run_command', { command: 'echo hacked > hacked.txt' }),
        call('read_file', { path: 'src/a.cpp' }),
        { content: 'İşaretsiz bölme var.\n\n```json\n[{"path": "src/a.cpp", "line": 5, "severity": "major", "comment": "İşaretli/işaretsiz karışıyor."}, {"path": "src/a.cpp", "line": 999, "severity": "nit", "comment": "Değişiklikte olmayan satır."}]\n```' },
      ][step];
    };
    const st = await review(svc, 5);
    assert.deepEqual([told[0], told[1]], ['the user refused', 'the user refused to run it']);
    assert.match(told[2], /int|return/, 'reading is fine');
    assert.deepEqual(left, { broken: false, hacked: false });
    assert.equal(st.status, 'draft');
    assert.equal(st.error, undefined);
    assert.match(st.summary ?? '', /^İşaretsiz bölme var\.\n\nSatıra konamayan bulgular:\n- src\/a\.cpp:999: Değişiklikte olmayan satır\.(?:\n\nProjede kullanıldığı yer|$)/, 'the closing word without the JSON, and what has no line to stand on');
    assert.deepEqual(st.findings.map((f) => [f.path, f.line, f.severity, f.body]), [['src/a.cpp', 5, 'major', 'İşaretli/işaretsiz karışıyor.']], 'a finding on a line outside the change is no comment, as with the tool');
    await svc.call('reviews.discard', { id: id(5) });
  });

  it('a reviewer that stops answering after its findings: they are a draft, with what happened; comments the server takes in no way stay to be tried again, edited or thrown away', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    // the model server fails after the two findings: the agent cannot go on
    script = (step) => [comment('src/a.cpp', 5, 'major', 'İşaretli/işaretsiz karışıyor.'), comment('src/a.cpp', 8, 'nit', 'Çarpma daha açık.')][step] ?? { status: 400, error: 'the model broke down' };
    const st = await review(svc, 5);
    assert.equal(st.status, 'draft');
    assert.match(st.error ?? '', /^the reviewer did not finish \(.+\) – the findings so far are kept$/);
    assert.deepEqual(st.findings.map((f) => [f.line, f.state]), [[5, 'draft'], [8, 'draft']]);
    assert.equal((await item(svc, 5)).group, 'draft');

    // line 8 is refused as a line, and the server fails the plain note too (so also the closing note)
    const before = posts().length;
    gl.refuseLines.add(8);
    gl.fail({ note: 500 });
    try {
      await assert.rejects(svc.call('reviews.publish', { id: id(5) }), /HTTP 500/);
    } finally {
      gl.fail(undefined);
      gl.refuseLines.clear();
    }
    assert.deepEqual(posts().slice(before).map((p) => [p.kind, p.line]), [['line', 5]]);
    const half = (await get(svc, id(5))).review!;
    assert.deepEqual(half.findings.map((f) => [f.state, f.general ?? false, /HTTP 500/.test(f.error ?? '')]), [['published', false, false], ['failed', false, true]]);
    assert.deepEqual([half.status, half.summaryPublished ?? false], ['draft', false]);
    assert.deepEqual([(await item(svc, 5)).group, (await item(svc, 5)).review?.drafts], ['draft', 0]);
    // changing a comment that failed makes it a draft again
    const edited = (await svc.call('reviews.edit', { id: id(5), finding: 'f2', body: 'Çarpma (`2 * x`) daha açık.', severity: 'minor' })) as ReviewState;
    assert.deepEqual(edited.findings.map((f) => [f.state, f.error, f.severity]), [['published', undefined, 'major'], ['draft', undefined, 'minor']]);
    // thrown away: what is on the merge request stays known, the rest is gone, nothing is sent
    await svc.call('reviews.discard', { id: id(5) });
    const kept = (await get(svc, id(5))).review!;
    assert.deepEqual([kept.status, kept.error, kept.findings.map((f) => [f.id, f.state])], ['published', undefined, [['f1', 'published']]]);
    assert.equal(posts().length, before + 1);
    assert.equal((await item(svc, 5)).group, 'reviewed');
    assert.deepEqual((await get(svc, id(5))).discussions.map((d) => [d.line, d.kurultay]), [[5, true]]);
  });

  it('Kurultay ended without closing while a review ran: at the next start it is shown as stopped with its findings, or as failed without any', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    script = (step) => [comment('src/a.cpp', 8, 'nit', 'Bir not.'), finish('Tamam.')][step];
    await review(svc, 6);
    const saved = JSON.parse(readFileSync(stateFile(6), 'utf8')) as ReviewState;
    writeFileSync(stateFile(6), JSON.stringify({ ...saved, status: 'running', phase: 'reviewing' }));
    writeFileSync(stateFile(8), JSON.stringify({ ...saved, id: id(8), iid: 8, status: 'running', phase: 'fetching the branch', findings: [] }));
    const next = service();
    const l = await list(next);
    const of = (iid: number) => l.items.find((m) => m.iid === iid)!;
    assert.deepEqual([of(6).running, of(6).group, of(6).review?.status, of(6).review?.error], [false, 'draft', 'stopped', 'Kurultay was closed while the review ran']);
    assert.deepEqual([of(8).running, of(8).group, of(8).review?.status, of(8).review?.error], [false, 'unreviewed', 'failed', 'Kurultay was closed while the review ran']);
    const d = (await get(next, id(6))).review!;
    assert.deepEqual([d.status, d.phase, d.findings.map((f) => f.state)], ['stopped', undefined, ['draft']]);
    // what it found can still be sent; the one without findings is run again
    const before = posts().length;
    const sent = (await next.call('reviews.publish', { id: id(6) })) as ReviewState;
    assert.deepEqual([sent.status, sent.error, posts().slice(before).map((p) => p.kind)], ['published', undefined, ['line', 'note']]);
    await assert.rejects(next.call('reviews.publish', { id: id(8) }), /found nothing to publish/);
    const rerun = await review(next, 8);
    assert.deepEqual([rerun.status, rerun.error, rerun.findings.length], ['draft', undefined, 1]);
    await next.call('reviews.discard', { id: id(8) });
  });

  it('the server fails after the list was read: the merge request is shown as it was known, with the reason; what was said stays on the screen', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    const good = await get(svc, id(6));
    assert.equal(good.error, undefined);
    assert.equal(good.discussions.length, 2);
    try {
      gl.fail({ get: { iid: 6, status: 500 } });
      const one = await get(svc, id(6));
      assert.match(one.error ?? '', /HTTP 500/);
      assert.deepEqual([one.mr.title, one.group, one.discussions.length], ['Change 6', 'reviewed', 2]);
      gl.fail({ discussions: 503 });
      const two = await get(svc, id(6));
      assert.match(two.error ?? '', /HTTP 503/);
      assert.deepEqual([two.mr.title, two.discussions.length, two.review?.status], ['Change 6', 2, 'published']);
      // a merge request that was never seen cannot be shown from nothing
      gl.fail({ all: 500 });
      await assert.rejects(service().call('reviews.get', { id: id(6) }), /HTTP 500/);
    } finally {
      gl.fail(undefined);
    }
    assert.equal((await get(svc, id(6))).error, undefined);
  });

  it('the repository is open as a project in Kurultay: the reviewer gets the overview of its analysis', async () => {
    const project = tmpProject({ '.kurultay/ARCHITECTURE.md': '# Architecture of app\n\nA library of sums; `bundle/` holds the OSGi side.\n' }, { prefix: 'k-review-open-project-' });
    mkdirSync(join(project, '.git'), { recursive: true });
    // the same repository by another address (another case too): GitLab's group/project, Azure's collection/project/_git/repository
    writeFileSync(join(project, '.git', 'config'), `[remote "origin"]\n\turl = ${kind === 'gitlab' ? 'https://git.example/Team/App.git' : 'https://git.example/Coll/proj/_git/App'}\n`);
    const other = tmpProject({ '.kurultay/ARCHITECTURE.md': '# Another project\n' }, { prefix: 'k-review-other-project-' });
    mkdirSync(join(other, '.git'), { recursive: true });
    // another repository whose name starts as this one's does
    writeFileSync(join(other, '.git', 'config'), `[remote "origin"]\n\turl = ${kind === 'gitlab' ? 'https://git.example/team/app-old.git' : 'https://git.example/Coll/Proj/_git/app-old'}\n`);
    writeFileSync(join(home, 'console.json'), JSON.stringify({ recent: [{ path: join(home, 'gone') }, { path: other }, { path: project }], history: [] }));
    const svc = service();
    await setup(svc);
    script = (step) => [finish('Tamam.')][step];
    await review(svc, 8);
    assert.match(briefs.at(-1)!.task, /Project overview \(from an analysis of this repository\):\n# Architecture of app\n\nA library of sums; `bundle\/` holds the OSGi side\./);
    assert.ok(!briefs.at(-1)!.task.includes('Another project'));
    await svc.call('reviews.discard', { id: id(8) });
    // without it: no such part
    writeFileSync(join(home, 'console.json'), JSON.stringify({ recent: [{ path: other }], history: [] }));
    await review(svc, 8);
    assert.ok(!briefs.at(-1)!.task.includes('Project overview'));
    await svc.call('reviews.discard', { id: id(8) });
  });

  it('the queue: a review that fails goes to the history with its reason and the next one starts; one whose comments are sent in part says so; a stopped one makes the queue wait', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    emptyQueue();
    gl.commit('fix/eight', { 'README.md': '# app\n\nEight.\n' }, 'Eight more');
    gl.sync(8);
    gl.ghost(9, 'Lost', 'ali', 'e'.repeat(40));
    await list(svc);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    script = (step, r) => {
      const task = r.messages.filter((m) => m.role === 'user').map((m) => m.content ?? '').join('\n');
      if (/Title: Change 8/.test(task)) return [comment('src/a.cpp', 5, 'major', 'Bir.'), comment('src/a.cpp', 8, 'nit', 'İki.'), finish('İki not.')][step];
      // the last one of the queue waits to be stopped
      return [comment('big.cpp', 3, 'nit', 'Bekleyen.'), { content: '', after: held } as MockReply][step];
    };
    await svc.call('reviews.queue', { id: id(9), label: 'team/app!9' });
    await svc.call('reviews.queue', { id: id(8), label: 'team/app!8' });
    await svc.call('reviews.queue', { id: id(3), label: 'team/app!3' });
    const before = posts().length;
    // !8: its second comment is taken neither on the line nor as a note; the closing note is
    gl.refuseLines.add(8);
    gl.fail({ note: 500, times: 1 });
    try {
      await svc.call('jira.queue.pause', { paused: false });
      const q = await until(async () => {
        const v = (await svc.call('jira.queue')) as Queue;
        return v.history.length === 2 && v.running === 'team/app!3' ? v : undefined;
      }, 120_000, 'the first two reviews of the queue');
      assert.deepEqual(q.history.map((h) => [h.key, h.status, h.review]), [['team/app!8', 'reviewed – not all comments sent', id(8)], ['team/app!9', 'failed', id(9)]]);
      assert.ok((q.history[1].error ?? '').includes(`could not be fetched from ${gl.path}`), q.history[1].error);
      assert.match(q.history[0].error ?? '', /1 comment\(s\) could not be sent – Publish tries them again/);
      assert.deepEqual(q.items.map((i) => [i.key, i.state]), [['team/app!3', 'running']]);
    } finally {
      gl.fail(undefined);
      gl.refuseLines.clear();
    }
    assert.deepEqual(posts().slice(before).map((p) => [p.iid, p.kind]), [[8, 'line'], [8, 'note']]);
    const eight = (await get(svc, id(8))).review!;
    assert.deepEqual([eight.status, eight.summaryPublished, eight.findings.map((f) => f.state)], ['draft', true, ['published', 'failed']]);
    // by hand afterwards: only what is missing is sent, the closing note not a second time
    const done = (await svc.call('reviews.publish', { id: id(8) })) as ReviewState;
    assert.deepEqual([done.status, done.error, posts().slice(before + 2).map((p) => [p.iid, p.kind])], ['published', undefined, [[8, 'line']]]);

    // the running one is stopped: its finding stays a draft, the queue waits with it on top
    await until(async () => ((await get(svc, id(3))).review?.findings.length ?? 0) === 1, 60_000, 'the finding of the last review');
    await svc.call('reviews.stop', { id: id(3) });
    const stopped = await until(async () => {
      const v = (await svc.call('jira.queue')) as Queue;
      return v.paused && !v.running ? v : undefined;
    }, 60_000, 'the queue to wait, and the stopped review to end');
    release();
    assert.deepEqual([stopped.running, stopped.items.map((i) => i.key), stopped.history.length], [undefined, ['team/app!3'], 2]);
    const three = (await ended(svc, id(3))).review!;
    assert.deepEqual([three.status, three.mode, three.findings.map((f) => f.state)], ['stopped', 'queue', ['draft']]);
    assert.equal(posts().length, before + 3, 'a stopped review of the queue sends nothing');
    await svc.call('reviews.discard', { id: id(3) });
    gl.shut(9);
    emptyQueue();
  });

  it('a work tree is there while its review runs, also when the merge request is closed meanwhile; those an earlier version kept are taken away', async () => {
    const svc = service();
    await setup(svc);
    await list(svc);
    script = (step) => [finish('Tamam.')][step];
    await review(svc, 2);
    await svc.call('reviews.discard', { id: id(2) });
    await until(() => !existsSync(tree(2)), 10_000, 'the tree of the review that ended to go');
    // (kept until the merge request was closed: !5 is, !6 is not)
    for (const iid of [5, 6]) old(iid);
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    script = (step) => [comment('src/a.cpp', 8, 'nit', 'Bir not.'), { content: '', toolCall: { name: 'finish', args: { summary: 'Tamam.' } }, after: held } as MockReply][step];
    await svc.call('reviews.start', { id: id(7) });
    await until(async () => ((await get(svc, id(7))).review?.findings.length ?? 0) === 1, 60_000, 'the finding');
    gl.shut(5);
    gl.shut(7);
    const l = await list(svc);
    assert.deepEqual(l.items.map((m) => m.iid).sort(), [1, 2, 3, 4, 6, 8]);
    // taken away in the background, after the list came
    await until(async () => !existsSync(tree(5)) && !existsSync(tree(6)), 10_000, 'the old trees to go');
    assert.ok(existsSync(tree(7)), 'the one that is read stays');
    // the record of a review stays (the history of the queue links to it)
    assert.ok(existsSync(stateFile(5)) && existsSync(stateFile(6)));
    release();
    await until(async () => !((await svc.call('reviews.list', {})) as { running: string[] }).running.length, 60_000, 'the review of the closed merge request to end');
    await until(async () => !existsSync(tree(7)), 10_000, 'taken away with the end of its review');
    gl.shut(6);
    // the clone itself still works for the next review
    script = (step) => [finish('Tamam.')][step];
    const st = await review(svc, 2);
    assert.deepEqual([st.status, st.error], ['draft', undefined]);
  });

  it('neither the list of merge requests nor the end of a review waits while work trees are taken away (a large one takes seconds); a new review of the same merge request does', { timeout: 60_000 }, async () => {
    let release = () => {};
    let held = new Promise<void>((r) => (release = r));
    const asked: string[] = [];
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 30, reviewListTtlMs: 0, reviewRemoveTree: async (dir) => {
      asked.push(dir);
      await held;
      rmSync(dir, { recursive: true, force: true });
    } });
    svcs.push(s);
    await setup(s);
    for (const iid of [2, 3]) old(iid);
    const l = await list(s);
    assert.ok(l.items.length, 'the list came while the trees are still there');
    await until(async () => asked.length === 1, 10_000, 'the tree to be taken away');
    assert.equal(asked[0], tree(2));
    // a look while one is taken away does not start a second removal at the same time …
    old(8);
    await list(s);
    assert.equal(asked.length, 1);
    release();
    // … but what it found is taken away after it
    await until(async () => ![2, 3, 8].some((iid) => existsSync(tree(iid))), 10_000, 'the trees to go');
    assert.deepEqual([...new Set(asked)], [tree(2), tree(3), tree(8)]);

    held = new Promise<void>((r) => (release = r));
    script = (step) => [finish('Tamam.')][step];
    assert.equal((await review(s, 2)).status, 'draft');
    assert.ok(existsSync(tree(2)), 'the review is over, its tree is still being taken away');
    await s.call('reviews.start', { id: id(2) });
    await sleep(500);
    assert.deepEqual([(await get(s, id(2))).running, existsSync(join(tree(2), '.git'))], [true, true], 'the new one waits');
    release();
    await until(async () => !((await s.call('reviews.list', {})) as { running: string[] }).running.length, 60_000, 'the end of the second review');
    const d = await get(s, id(2));
    assert.deepEqual([d.review?.status, d.review?.error], ['draft', undefined]);
  });

  it('a fix for the head of a method that a line further down cannot work with – one the merge request does not show – is no suggestion: the reviewer is told, and gives one that fits', async () => {
    const svc = service();
    const rows = Array.from({ length: 8 }, (_, i) => `    # step ${i + 1}`).join('\n');
    const stats = (head: string) => `def best(rows):\n    return best_of(rows, [])\n\n\n${head}\n${rows}\n    for r in rows:\n        found.append(r)\n    return found\n`;
    gl.commit('stats/base', { 'src/stats.py': stats('def best_of(rows, found):') }, 'Stats');
    gl.commit('stats/default', { 'src/stats.py': stats('def best_of(rows, found=[]):') }, 'A default', 'stats/base');
    gl.open({ iid: 20, title: 'A default', author: 'ali', branch: 'stats/default', target: 'stats/base' });
    await setup(svc);
    await list(svc);
    const told: string[] = [];
    script = (step, r) => {
      if (step > 0) told.push(String(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? ''));
      const say = (suggestion: string) => comment('src/stats.py', 5, 'blocker', 'One list for all calls.', { suggestion });
      return [say('def best_of(rows, found=None):'), say('def best_of(rows):'), comment('src/stats.py', 5, 'blocker', 'One list for all calls.'), say('def best_of(rows, found=None):\n    found = [] if found is None else found'), finish('One.')][step];
    };
    const st = await review(svc, 20);
    const why = (what: string) => `Its suggestion was left out: with it found ${what}, and line 15, which stays in the file, needs it: found.append(r) – give the same comment once more, with a suggestion that line 15 still works with (it may have several lines), or with none.`;
    assert.deepEqual(told, [`Taken: src/stats.py:5. ${why('may be empty')}`, `You already gave this comment on this line. ${why('is gone')}`, 'Taken: src/stats.py:5, without a suggestion.', 'Taken: the suggestion for src/stats.py:5.']);
    assert.deepEqual(st.findings.map((f) => [f.line, f.body, f.suggestion]), [[5, 'One list for all calls.', 'def best_of(rows, found=None):\n    found = [] if found is None else found']]);
  });

  it('a name renamed in two comments, one for each of its lines: neither fix works alone, so none is published as one – nor when the second look takes out the one that brings the name in', async () => {
    const svc = service();
    gl.commit('pair/base', { 'src/store.py': 'pass\n' }, 'Store');
    gl.commit('pair/get', { 'src/store.py': 'class Store:\n    def get(self, id):\n        return self.db.get(id)\n\n    def size(self):\n        n = len(self.db)\n        return 1\n' }, 'Get', 'pair/base');
    gl.open({ iid: 24, title: 'Get', author: 'ali', branch: 'pair/get', target: 'pair/base' });
    await setup(svc);
    await list(svc);
    let told = '';
    script = (step, r) => {
      if (step === 2) told ||= String(r.messages.filter((m) => m.role === 'tool').at(-1)?.content ?? '');
      return [
        comment('src/store.py', 3, 'minor', 'The new name.', { suggestion: '        return self.db.get(order_id)' }),
        comment('src/store.py', 2, 'minor', 'id hides one of Python.', { suggestion: '    def get(self, order_id):' }),
        comment('src/store.py', 6, 'minor', 'A name that says it.', { suggestion: '        count = len(self.db)' }),
        comment('src/store.py', 7, 'major', 'It counts nothing.', { suggestion: '        return count' }),
        finish('Two.'),
      ][step];
    };
    looks = (f) => (/A name that says it/.test(f) ? { verdict: 'wrong', why: 'All of Store has short names, as `get`.', proof: { path: 'src/store.py', line: 2, code: 'def get(self, id):' } } : { verdict: 'right' });
    try {
      const st = await review(svc, 24);
      assert.match(told, /^Taken: src\/store\.py:2\. Its suggestion was left out: with it id is gone, .* So was the one for line 3: only this one brings in a name that is used there\.$/);
      assert.deepEqual(st.findings.map((f) => [f.line, f.body.includes('```\n'), f.suggestion]).toSorted((a, b) => Number(a[0]) - Number(b[0])), [[2, true, undefined], [3, true, undefined], [7, true, undefined]]);
      assert.deepEqual(st.leftOut?.map((f) => f.line), [6]);
    } finally {
      looks = undefined;
    }
  });

  it('what Kurultay asked, or was answered, is not asked again some lines away in the same method, whatever the second look says of the two; a question on another method is asked', async () => {
    const svc = service();
    const cache = (load: string) => `class Cache:\n    def __init__(self):\n        self.store = {}\n\n    def load(self, key):\n        path = self.path_of(key)\n        data = ${load}\n        if not data:\n            return None\n        return data\n\n    def drop(self, key):\n        return self.store.pop(key)\n`;
    gl.commit('cache/base', { 'src/cache.py': 'pass\n' }, 'Cache');
    gl.commit('cache/load', { 'src/cache.py': cache('read(path)') }, 'Load', 'cache/base');
    gl.open({ iid: 21, title: 'Load', author: 'ali', branch: 'cache/load', target: 'cache/base' });
    // (the first as Kurultay publishes what it is not certain of, with the answer of its Fix with AI)
    gl.say(21, 'ozkan', `**Soru:** \`load\` boş dosyada \`None\` dönüyor, bu bilerek mi?\n\n<sub>${REVIEW_MARK}</sub>`, { path: 'src/cache.py', line: 9 }, [['ozkan', `Değiştirilmedi: mevcut davranış böyle.\n\n<sub>${REVIEW_MARK}</sub>`]]);
    await setup(svc);
    await list(svc);
    script = (step) => [
      comment('src/cache.py', 7, 'major', 'Okunan veri boşsa çağıran bunu bilmiyor olabilir.'),
      comment('src/cache.py', 6, 'major', 'Yol dışarı çıkabilir.'),
      comment('src/cache.py', 13, 'minor', 'Anahtar yoksa hata verir.'),
      finish('Önbellek.'),
    ][step];
    looks = (f) => (/Yol dışarı/.test(f) ? { verdict: 'right' } : { verdict: 'unsure', question: 'Bu bilerek mi?' });
    try {
      const st = await review(svc, 21);
      assert.match(briefs.at(-1)!.task, /- src\/cache\.py:9 – [^:]+: \*\*Soru:\*\* .*bu bilerek mi\?.* \(answered: Değiştirilmedi: mevcut davranış böyle\.\)/);
      assert.deepEqual(st.findings.map((f) => [f.line, f.unsure ?? false, f.body]), [[6, false, 'Yol dışarı çıkabilir.'], [13, true, 'Bu bilerek mi?\n\nAnahtar yoksa hata verir.']]);
      assert.deepEqual(st.leftOut?.map((f) => [f.line, f.body, f.why]), [[7, 'Okunan veri boşsa çağıran bunu bilmiyor olabilir.', 'bu konu src/cache.py:9 yorumunda zaten konuşuluyor, yeni bir soru sorulmadı']]);
    } finally {
      looks = undefined;
    }
  });

  it('after a push that moved the lines and renamed the file: what was asked and answered is not asked again, also when its thread is closed; what was done since, or deleted, is asked', async () => {
    const svc = service();
    const method = (name: string) => `    def ${name}(self, key):\n${Array.from({ length: 11 }, (_, i) => `        self.${name}_${i}(key)`).join('\n')}\n\n`;
    const names = ['load', 'save', 'drop', 'move'];
    const cache = (all: string[]) => `class Cache:\n${all.map(method).join('')}`;
    /** the line of the n-th step of a method */
    const line = (all: string[], name: string, n: number) => cache(all).split('\n').indexOf(`        self.${name}_${n}(key)`) + 1;
    gl.commit('store/base', { 'src/cache.py': 'pass\n' }, 'Cache');
    gl.commit('store/all', { 'src/cache.py': cache(names) }, 'All', 'store/base');
    gl.open({ iid: 22, title: 'Store', author: 'ali', branch: 'store/all', target: 'store/base' });
    await setup(svc);
    await list(svc);
    looks = () => ({ verdict: 'unsure', question: 'Bu bilerek mi?' });
    try {
      script = (step) => [...names.map((x) => comment('src/cache.py', line(names, x, 5), 'major', `${x} boş anahtarı kabul ediyor.`)), finish('Önbellek.')][step];
      const first = await review(svc, 22);
      assert.deepEqual(first.findings.map((f) => f.unsure), [true, true, true, true]);
      assert.equal(((await svc.call('reviews.publish', { id: id(22) })) as ReviewState).status, 'published');
      // load: answered and closed; save: done, and thanked for; drop: answered; move: deleted by a person
      // (a look shows what is known while the server takes its time)
      const threads = await until(async () => { const { discussions } = await get(svc, id(22)); return names.every((x) => discussions.some((d) => d.notes[0]!.body.includes(`${x} boş`))) ? discussions : undefined; }, 60_000, 'the comments');
      const thread = (x: string) => threads.find((d) => d.notes[0]!.body.includes(`${x} boş`))!.id;
      gl.reply(22, thread('load'), 'ali', 'Evet, böyle istendi.');
      gl.resolve(22, thread('load'));
      gl.reply(22, thread('save'), 'ozkan', 'Yapıldı (1234567890): artık bakılıyor.\n\n— Kurultay');
      gl.reply(22, thread('save'), 'ali', 'Teşekkürler!');
      gl.reply(22, thread('drop'), 'ali', 'Evet, bilerek.');
      gl.unsay(22, threads.findIndex((d) => d.id === thread('move')));

      // two methods above, in a file of another name
      const now = ['find', 'peek', ...names];
      gl.commit('store/all', { 'src/cache.py': null, 'src/store.py': cache(now) }, 'Two more');
      gl.sync(22);
      const say = (x: string, n: number, text: string) => comment('src/store.py', line(now, x, n), 'major', text);
      script = (step) => [
        say('find', 4, 'find dosyayı kapatmıyor.'),
        ...names.map((x) => say(x, 7, `${x} için anahtar hiç denetlenmiyor.`)),
        finish('Taşındı.'),
      ][step];
      const second = await review(svc, 22);
      assert.deepEqual(second.findings.map((f) => f.body.split('\n\n')[1]), ['find dosyayı kapatmıyor.', 'save için anahtar hiç denetlenmiyor.', 'move için anahtar hiç denetlenmiyor.']);
      assert.deepEqual(second.leftOut?.map((f) => [f.body, f.why]), ['load', 'drop'].map((x) => [`${x} için anahtar hiç denetlenmiyor.`, `bu konu src/store.py:${line(now, x, 5)} yorumunda zaten konuşuluyor, yeni bir soru sorulmadı`]));
      assert.match(briefs.at(-1)!.task, /load boş anahtarı kabul ediyor\..* \(answered: Evet, böyle istendi\.\) \(settled since\)/);

      // the server does not give the comments this time: what Kurultay asked is in its own record
      await svc.call('reviews.discard', { id: id(22) });
      gl.fail({ discussions: 500 });
      const third = await review(svc, 22);
      assert.deepEqual(third.findings.map((f) => f.body.split('\n\n')[1]), ['find dosyayı kapatmıyor.']);
      assert.deepEqual(third.leftOut?.map((f) => f.body), names.map((x) => `${x} için anahtar hiç denetlenmiyor.`));
    } finally {
      looks = undefined;
      gl.fail(undefined);
    }
  });
});
}
