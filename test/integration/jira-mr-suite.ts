import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { JiraWorker, MR_REVIEW_NOTE, saveChoice, type IssueRunReport } from '../../src/integrations/jira-worker.js';
import type { HostKind } from '../fake-git-host.js';
import { commentsSetup, pipelineSetup, type CiScenario, type CommentsAct } from './jira-hosts.js';
import { ok, until } from './jira-fixtures.js';

/**
 * The Jira work's merge request on one git server: its pipeline followed (a fix round for a failure
 * of the change, not for one of the environment or of the target branch), and the comments on it
 * handed to the agent, answered and resolved. Each server and each part in a test file of its own (a file
 * has two minutes – the Windows runners are the slow ones).
 */
export type MrPart = 'pipeline' | 'comments';
/** the suite on one server – its pipeline part, its comments part or both (a file of each keeps under two minutes on Windows) */
export function jiraMrSuite(kind: HostKind, parts: MrPart[] = ['pipeline', 'comments']): void {
  if (parts.includes('pipeline')) describe(`Jira: the merge request pipeline is followed, without waiting (${kind})`, () => {
  const setup = (first: CiScenario, extra: Record<string, unknown> = {}) => pipelineSetup(kind, first, extra);

  it('a failure caused by the change gets a fix round on the same branch; the next pipeline passes', async () => {
    const trace = '\x1b[32msection_start:1:build\r\x1b[0mRunning make\ncalc.c:1:40: error: expected \';\' before \'}\' token\nmake: *** [all] Error 1\nERROR: Job failed: exit code 1\n';
    const h = await setup({ status: 'failed', jobs: [{ name: 'build', stage: 'build', reason: 'script_failure' }], trace, target: { status: 'success' } });
    const { worker, tasks, state, fake } = h;
    const p1 = await worker.pass();
    assert.equal(p1.done[0].status, 'merge-request');
    assert.equal(state().ci.round, 0);
    assert.equal(h.asked().length, 0, 'looked at from the next pass on; nothing waits');
    await worker.pass();
    assert.equal(state().ci.status, 'running');
    const p2 = await worker.pass();
    assert.equal(tasks.length, 2, 'one fix round');
    assert.match(tasks[1], /CI pipeline of the merge request failed \(pipeline #10[\s\S]*Job "build" \(stage build\)[\s\S]*expected ';' before '}' token/);
    assert.doesNotMatch(tasks[1], /\x1b|section_start/, 'colour codes and section markers are removed');
    assert.equal(p2.done[0].status, 'merge-request');
    assert.equal(state().ci.round, 1);
    assert.equal(h.asked().length, 1, 'the new commit\'s pipeline: from the next pass on');
    assert.match(h.show(state().ci.sha, 'calc.c'), /round = 2;/, 'the fix is pushed on the branch');
    await worker.pass();
    assert.equal(h.asked().length, 2);
    assert.equal(state().ci, undefined, 'done following');
    assert.equal(tasks.length, 2);
    const comments = fake.comments('CI-1').join('\n---\n');
    assert.match(comments, new RegExp(`pipeline ${h.link(11).source} of the merge request passed`));
  });

  it('a failure of the environment is reported, the code is not changed', async () => {
    const { worker, tasks, state, fake } = await setup({ status: 'failed', jobs: [{ name: 'build', reason: 'script_failure' }], trace: '[ERROR] Failed to execute goal on project app: Could not resolve dependencies for project com.acme:app:jar:1.0: Could not transfer artifact x from nexus\n', target: { status: 'success' } });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.equal(state().ci, undefined);
    assert.match(fake.comments('CI-1').join('\n'), /failed, but not because of the change \(outside the change: build \(Could not resolve dependencies/);
  });

  if (kind === 'gitlab') {
    it('a runner failure (GitLab\'s own reason) is the environment too', async () => {
      const { worker, tasks, fake } = await setup({ status: 'failed', jobs: [{ name: 'test', reason: 'runner_system_failure' }], trace: 'boom' });
      for (let i = 0; i < 3; i++) await worker.pass();
      assert.equal(tasks.length, 1);
      assert.match(fake.comments('CI-1').join('\n'), /runner system failure/);
    });
  }

  it('a job that fails on the target branch too is not the change\'s', async () => {
    const { worker, tasks, fake } = await setup({ status: 'failed', jobs: [{ name: 'unit-tests', reason: 'script_failure' }], trace: 'Tests run: 10, Failures: 2\nBUILD FAILURE', target: { status: 'failed', jobs: ['unit-tests'] } });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.match(fake.comments('CI-1').join('\n'), /failing on main too: unit-tests/);
  });

  it('no fix rounds left: left to a person, with the log excerpt', async () => {
    const { worker, tasks, state, fake } = await setup({ status: 'failed', jobs: [{ name: 'build', reason: 'script_failure' }], trace: 'Main.java:3: error: cannot find symbol\nBUILD FAILURE' }, { pipelineFixRounds: 0 });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.equal(state().ci, undefined);
    // the reason as the server gives it: GitLab's failure reason, the failed step on Azure
    assert.match(fake.comments('CI-1').join('\n'), new RegExp(`still fails: build \\(${kind === 'gitlab' ? 'script failure' : 'step Run failed'}\\)\\. A person needs to look at it\\.[\\s\\S]*cannot find symbol`));
  });

  it('server errors only skip a look; canceled and missing pipelines end the following; an interrupted fix round goes on', async () => {
    const h = await pipelineSetup(kind, undefined, {}, 'CI-2');
    const { worker, tasks, state, home } = h;
    h.pipelines('error');
    const statePath = join(home, 'jira-state.json');
    const patch = (f: (st: Record<string, unknown>) => void) => {
      const all = JSON.parse(readFileSync(statePath, 'utf8'));
      f(all.issues['CI-2']);
      writeFileSync(statePath, JSON.stringify(all));
    };
    await worker.pass();
    await worker.pass();
    assert.ok(state().ci, 'a server error keeps following');
    assert.match(readFileSync(join(home, 'jira.log'), 'utf8'), new RegExp(`pipeline\\s+could not be read \\(${h.name}: HTTP 500`));
    h.pipelines('canceled');
    await worker.pass();
    assert.equal(state().ci, undefined);
    // no pipeline at all for a quarter of an hour: not followed
    patch((st) => (st.ci = { sha: 'abc', repo: h.repo, target: 'main', since: new Date(Date.now() - 20 * 60_000).toISOString(), round: 0 }));
    h.pipelines('none');
    await worker.pass();
    assert.equal(state().ci, undefined);
    assert.match(readFileSync(join(home, 'jira.log'), 'utf8'), /none was started for the merge request/);
    // a fix round that was stopped (the issue may have left the query): the next pass goes on with it
    patch((st) => Object.assign(st, { status: 'working', ciFixRound: 1, requests: ['The CI pipeline of the merge request failed (pipeline #9). Fix it.'] }));
    const r = await worker.pass();
    assert.equal(r.done.find((d) => d.key === 'CI-2')?.status, 'merge-request');
    assert.match(tasks.at(-1)!, /The CI pipeline of the merge request failed \(pipeline #9\)/);
    assert.equal(state().ci.round, 1);
    assert.equal(state().ciFixRound, undefined);
  });

  it('a pipeline that does not finish in time is no longer followed; followPipeline false turns it off', async () => {
    const slow = await setup({ status: 'running' }, { pipelineWaitMinutes: 0 });
    await slow.worker.pass();
    await slow.worker.pass();
    assert.equal(slow.state().ci, undefined);
    assert.match(slow.fake.comments('CI-1').join('\n'), /has not finished after/);
    const off = await setup({ status: 'failed' }, { followPipeline: false });
    await off.worker.pass();
    assert.equal(off.state().ci, undefined);
    assert.equal(off.asked().length, 0, 'the server is not asked');
  });
});

  if (parts.includes('comments')) describe(`Jira: the comments on Kurultay's merge request – Fix with AI (${kind})`, () => {
  const setup = (extra: Record<string, unknown> = {}, act?: CommentsAct) => commentsSetup(kind, extra, act);
  type H = Awaited<ReturnType<typeof setup>>;
  type D = Awaited<ReturnType<H['worker']['mrPending']>>[number]['discussions'][number];
  /** the comments waiting on the merge request (the app's badge) */
  const waiting = async (h: H) => ((await h.worker.mrPending([h.key]))[0]?.discussions ?? []).map((d) => d.id);
  /** a run of the issue (Run of it) that the app hands the comments of `queue` to */
  const runner = (h: H, queue: () => D[]) => new JiraWorker({ handedOver: () => true, config: h.cfgFile, home: h.home, run: h.run, issue: h.key, mrComments: { take: queue } });
  /** Fix with AI: every comment waiting goes to a run of the issue */
  const fix = async (h: H) => {
    const [p] = await h.worker.mrPending([h.key]);
    assert.ok(p, 'the merge request is counted');
    let ds = p.discussions;
    return runner(h, () => {
      const t = ds;
      ds = [];
      return t;
    }).pass();
  };
  /** the agent's turn for the comments: it changes calc.c (or not) and says what it did of each */
  const agent = (answer: string, change = true, extra: Partial<IssueRunReport> = {}): CommentsAct => (root, _task, n) => {
    if (n < 2) return undefined;
    if (change) writeFileSync(join(root, 'calc.c'), `int sum(int a, int b) { return a + b; }\nint round = ${n};\n`);
    return change ? { ...ok(['calc.c']), answer, ...extra } : { status: 'completed', changedFiles: [], reportPath: '', noChange: 'nothing changed', answer, ...extra };
  };
  const ANSWER = '\n\n— Kurultay';
  const replies = (h: H) => new Map(h.mr.replies().map((x) => [x.discussion, x.body]));

  it('nothing is handed over by itself: passes (the watch, Run all) do not read the merge request; the comment waits, counted for the badge', async () => {
    const h = await setup();
    const { worker, tasks, mr, state } = h;
    await worker.pass();
    assert.deepEqual(state().mrNotes, { repo: h.repo, iid: mr.iid(), seen: {}, mine: [] });
    const d1 = mr.add('Bu fonksiyonun adı sum olmalı, add değil.', { path: 'calc.c', line: 1 });
    await worker.pass();
    await worker.pass();
    assert.equal(tasks.length, 1, 'no round for the comment');
    assert.equal(mr.reads(), 0, 'its discussions are not even read by a pass');
    assert.deepEqual(mr.replies(), []);
    assert.deepEqual(await waiting(h), [d1]);
    assert.equal(mr.reads(), 1, 'one read for the count');
    assert.equal(state().status, 'merge-request');
  });

  it('Fix with AI: one message – weigh every comment first, change nothing yet – with each comment numbered, the code it stands on and its thread; done: answered with the commit, on the same branch, left for the reviewer to resolve', async () => {
    const h = await setup({}, agent('Renamed add() to sum().\n\nComment 1: done\nComment 2: done'));
    const { tasks, mr, state, fake } = h;
    await h.worker.pass();
    const d1 = mr.add('Bu fonksiyonun adı sum olmalı, add değil.', { path: 'calc.c', line: 1 });
    const d2 = mr.add('@kurultay round sabiti gereksiz', { resolvable: false });
    const r = await fix(h);
    assert.equal(tasks.length, 2, 'one round for both');
    const t = tasks[1];
    assert.ok(t.includes(MR_REVIEW_NOTE), 'the note: weigh them first');
    assert.match(t, /Do not change any file yet\.[\s\S]*Does the comment give a better solution than the code has now[\s\S]*if it is not better, or wrong here, explain why[\s\S]*wait for my decision\. Do only what I ask\./);
    assert.match(t, /## Comment 1 on calc\.c line 1 \(line numbers as of commit [0-9a-f]{8}\)\n\nThe code it is about:\n```\n» 1 \| int add\(int a, int b\) \{ return a \+ b; \}\n {2}2 \| int round = 1;[\s\S]*```\n\nOzkan: Bu fonksiyonun adı sum olmalı, add değil\./);
    assert.match(t, /## Comment 2 on the merge request\n\nOzkan: round sabiti gereksiz/, 'a plain comment too, the mention taken out');
    assert.ok(t.indexOf('## Comment 1') < t.indexOf('## Comment 2'));
    assert.equal(r.done[0].status, 'merge-request');
    const head = h.head();
    assert.match(h.show(head, 'calc.c'), /int sum/, 'pushed on the same branch');
    assert.deepEqual([replies(h).get(d1), replies(h).get(d2)], [`Done in ${head}: \`calc.c\`.${ANSWER}`, `Done in ${head}: \`calc.c\`.${ANSWER}`]);
    assert.deepEqual(mr.resolved(), [], 'not resolved – the reviewer does that');
    assert.equal(state().mrRound, undefined);
    assert.equal(state().mrNotes.mine.length, 2, 'its own replies are remembered');
    assert.deepEqual(await waiting(h), [], 'answered: no longer counted – its own replies are not comments');
    assert.match(fake.comments('MR-1').join('\n'), /Done on request: # Review comments on the merge request/);
    await h.worker.pass();
    assert.equal(tasks.length, 2, 'and nothing runs by itself after it');
  });

  it('each as it was decided: done – the commit; not done with a reason – the reason; not done without one, or not said – nothing is written and it goes on waiting', async () => {
    const h = await setup({}, agent('Comment 1: done\nComment 2: not done – a unit test needs a framework this project does not have\nComment 3: not done'));
    const { mr } = h;
    await h.worker.pass();
    const d1 = mr.add('İsmi sum olsun', { path: 'calc.c', line: 1 });
    const d2 = mr.add('Bir de birim testi ekle', { resolvable: false });
    const d3 = mr.add('Bunu sınıfa taşı', { path: 'calc.c', line: 2 });
    const d4 = mr.add('Yorum satırı ekle', { path: 'calc.c', line: 1 });
    await fix(h);
    const head = h.head();
    assert.deepEqual(Object.fromEntries(replies(h)), { [d1]: `Done in ${head}: \`calc.c\`.${ANSWER}`, [d2]: `Not changed: a unit test needs a framework this project does not have${ANSWER}` });
    assert.deepEqual((await waiting(h)).sort(), [d3, d4].sort(), 'not answered: still counted');
  });

  it('the person\'s word at Create merge request goes before what the agent said', async () => {
    const h = await setup({}, (root, task, n, ctx) => agent('Comment 1: done\nComment 2: done', true, { mrAnswers: [{ id: ids[0]!, done: false, why: 'we keep add() – sum() would break the plugins' }, { id: ids[1]!, done: true }] })(root, task, n, ctx));
    const ids: string[] = [];
    await h.worker.pass();
    ids.push(h.mr.add('İsmi sum olsun', { path: 'calc.c', line: 1 }), h.mr.add('round 2 olsun', { path: 'calc.c', line: 2 }));
    await fix(h);
    const head = h.head();
    assert.deepEqual([replies(h).get(ids[0]!), replies(h).get(ids[1]!)], [`Not changed: we keep add() – sum() would break the plugins${ANSWER}`, `Done in ${head}: \`calc.c\`.${ANSWER}`]);
  });

  it('nothing changed: a reason is written, "done" is not (no commit says it) – the issue stays at its merge request and Jira hears nothing', async () => {
    const h = await setup({}, agent('add() zaten a + b döndürüyor.\nComment 1: not done – add() already returns a + b; renaming it breaks its callers\nComment 2: done', false));
    const { mr, state, fake } = h;
    await h.worker.pass();
    const jiraBefore = fake.comments('MR-1').length;
    const d1 = mr.add('a - b olmamalı', { path: 'calc.c', line: 1 });
    const d2 = mr.add('Bunu da kontrol et', { path: 'calc.c', line: 2 });
    const r = await fix(h);
    assert.deepEqual(Object.fromEntries(replies(h)), { [d1]: `Not changed: add() already returns a + b; renaming it breaks its callers${ANSWER}` });
    assert.deepEqual(await waiting(h), [d2]);
    assert.equal(r.done[0].status, 'merge-request', 'still its merge request');
    assert.equal(state().status, 'merge-request');
    assert.ok(state().mr);
    assert.equal(fake.comments('MR-1').length, jiraBefore, 'the answers are on the merge request, not on the issue');
    assert.match(readFileSync(join(h.home, 'jira.log'), 'utf8'), /the merge request's comments: 1 not changed – with your reason, 1 not answered \(no reason given: still waiting\)/);
  });

  it('a reply after Kurultay\'s answer makes the thread wait again – the whole thread goes with it, Kurultay\'s part named; a round that fails answers nothing (the comments wait)', async () => {
    const h = await setup({}, (root, task, n, ctx) => {
      if (n === 3) throw new Error('the agent crashed');
      return agent('Comment 1: done')(root, task, n, ctx);
    });
    const { tasks, mr } = h;
    await h.worker.pass();
    const d1 = mr.add('a - b olmamalı', { path: 'calc.c', line: 1 });
    await fix(h);
    assert.deepEqual(await waiting(h), []);
    mr.add('İsmini de sum yap lütfen', { to: d1 });
    assert.deepEqual(await waiting(h), [d1], 'a reply after Kurultay: waiting again');
    await fix(h);
    assert.equal(tasks.length, 3);
    assert.match(tasks[2], /Ozkan: a - b olmamalı\n\nKurultay: Done in [0-9a-f]+[\s\S]*\n\nOzkan: İsmini de sum yap lütfen/, 'the whole thread, Kurultay\'s part named');
    assert.equal(mr.replies().length, 1, 'nothing written for the failed round');
    assert.deepEqual(await waiting(h), [d1], 'it waits for the next Fix with AI');
    assert.equal(h.state().mrRound, undefined);
  });

  it('handed over while the work runs: the comments reach the agent at once, in the same run, numbered on; answered with that run\'s commit', async () => {
    let inbox: string[] = [];
    const h = await setup({}, async (root, _task, n, ctx) => {
      if (n !== 2) return undefined;
      await until(() => ctx.inbox.unread().length > 0, 10_000);
      inbox = ctx.inbox.unread();
      ctx.inbox.clear();
      writeFileSync(join(root, 'calc.c'), 'int sum(int a, int b) { return a + b; }\nint round = 2;\n');
      return { ...ok(['calc.c']), answer: 'Comment 1: done\nComment 2: done' };
    });
    const { tasks, mr } = h;
    await h.worker.pass();
    const d1 = mr.add('İsmi sum olsun', { path: 'calc.c', line: 1 });
    let queue = (await h.worker.mrPending([h.key]))[0]!.discussions;
    const w = runner(h, () => {
      const t = queue;
      queue = [];
      return t;
    });
    const running = w.pass();
    await until(() => tasks.length === 2, 10_000);
    const d2 = mr.add('round 2 olsun', { path: 'calc.c', line: 2 });
    queue = (await h.worker.mrPending([h.key]))[0]!.discussions.filter((d) => d.id === d2);
    w.nudge();
    await running;
    assert.equal(tasks.length, 2, 'the same run');
    assert.equal(inbox.length, 1);
    assert.ok(inbox[0].startsWith(MR_REVIEW_NOTE));
    assert.match(inbox[0], /## Comment 2 on calc\.c line 2[\s\S]*Ozkan: round 2 olsun/);
    assert.doesNotMatch(inbox[0], /## Comment 1/, 'only the new one');
    const head = h.head();
    assert.deepEqual(Object.fromEntries(replies(h)), { [d1]: `Done in ${head}: \`calc.c\`.${ANSWER}`, [d2]: `Done in ${head}: \`calc.c\`.${ANSWER}` });
  });

  it('Manual and Auto alike: a Manual issue\'s merge request is counted too; a server error only skips it (said in the log); merged, it is no longer counted or read', async () => {
    const h = await setup();
    const { worker, mr, state, home, repo } = h;
    await worker.pass();
    saveChoice('MR-1', { source: { kind: 'git', repo, target: 'main' }, mode: 'manual', at: new Date().toISOString() }, home);
    const d1 = mr.add('Bunu düzelt', { path: 'calc.c', line: 1 });
    assert.deepEqual(await waiting(h), [d1]);
    mr.broken(true);
    assert.deepEqual(await waiting(h), []);
    assert.ok(state().mrNotes, 'still counted');
    assert.match(readFileSync(join(home, 'jira.log'), 'utf8'), /MR-1: the merge request's comments could not be read/);
    mr.broken(false);
    assert.deepEqual(await waiting(h), [d1]);
    mr.merge();
    assert.deepEqual(await waiting(h), []);
    assert.equal(state().mrNotes, undefined, 'merged: no longer counted');
    const reads = mr.reads();
    assert.deepEqual(await waiting(h), []);
    assert.equal(mr.reads(), reads, 'its discussions are not read any more');
  });

  it('merged: found with the commit its server names (comments followed or not); open, it is not; a server error only skips it (said in the log); pushed straight, worked on again, other keys or no token: not looked at', async () => {
    const h = await setup({ followMrComments: false });
    const { worker, mr, state, home, cfgFile } = h;
    await worker.pass();
    assert.deepEqual(state().mrRef, { repo: h.repo, iid: mr.iid() }, 'saved with the merge request, comments followed or not');
    assert.equal(state().mrNotes, undefined);
    assert.deepEqual(await worker.mergedRequests(), [], 'open: not merged');
    mr.merge();
    mr.broken(true);
    assert.deepEqual(await worker.mergedRequests(), [], 'the server failing: skipped');
    assert.match(readFileSync(join(home, 'jira.log'), 'utf8'), /MR-1: whether its merge request was merged could not be read/);
    mr.broken(false);
    assert.deepEqual(await worker.mergedRequests(), [{ key: 'MR-1', repo: h.repo, iid: mr.iid(), sha: h.head(40), branch: state().branch, url: state().mr }]);
    assert.deepEqual(await worker.mergedRequests(['MR-2']), [], 'only the keys asked for');
    assert.equal((await worker.mergedRequests(['MR-1'])).length, 1);
    const file = join(home, 'jira-state.json');
    const edit = (f: (s: Record<string, unknown>) => void) => {
      const all = JSON.parse(readFileSync(file, 'utf8'));
      f(all.issues['MR-1']);
      writeFileSync(file, JSON.stringify(all));
    };
    edit((s) => void (s.pushed = { target: 'main', sha: 'abc' }));
    assert.deepEqual(await worker.mergedRequests(), [], 'pushed straight to its branch: no merge request of its own');
    edit((s) => {
      delete s.pushed;
      s.status = 'working';
    });
    assert.deepEqual(await worker.mergedRequests(), [], 'worked on again: not its merge request\'s now');
    edit((s) => void (s.status = 'merge-request'));
    const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
    delete (cfg.gitlab ?? cfg.azure).token;
    writeFileSync(cfgFile, JSON.stringify(cfg));
    assert.deepEqual(await new JiraWorker({ config: cfgFile, home, run: h.run }).mergedRequests(), [], 'no token: the server is not asked');
  });

  it('off: the merge request\'s comments are not counted or read', async () => {
    const h = await setup({ followMrComments: false });
    const { worker, mr, state } = h;
    await worker.pass();
    mr.add('Bunu düzelt', { path: 'calc.c', line: 1 });
    assert.deepEqual(await waiting(h), []);
    assert.equal(mr.reads(), 0);
    assert.equal(state().mrNotes, undefined);
  });
});
}
