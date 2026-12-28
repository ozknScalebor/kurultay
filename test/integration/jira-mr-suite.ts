import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { JiraWorker, saveChoice, type IssueRunReport } from '../../src/integrations/jira-worker.js';
import type { HostKind } from '../fake-git-host.js';
import { commentsSetup, pipelineSetup, type CiScenario } from './jira-hosts.js';

/**
 * The Jira work's merge request on one git server: its pipeline followed (a fix round for a failure
 * of the change, not for one of the environment or of the target branch), and the comments on it
 * counted for the app (Fix with AI is in Review: mr-fix-suite.ts). Each server and each part in a test file of its own (a file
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

  const broken: CiScenario = { status: 'failed', jobs: [{ name: 'build', reason: 'script_failure' }], trace: 'calc.c:1:40: error: expected \';\' before \'}\' token\nmake: *** [all] Error 1\n', target: { status: 'success' } };

  it('the app only looks (lookAtPipelines): a failure of the change waits for the issue\'s next run, and that is its fix round', async () => {
    const h = await setup(broken);
    const { tasks, state, fake } = h;
    await h.worker.pass();
    const app = h.other({ chosenPlace: true });
    await app.lookAtPipelines();
    assert.equal(state().ci.status, 'running');
    await app.lookAtPipelines();
    assert.equal(tasks.length, 1, 'nothing is worked on for it');
    assert.deepEqual([state().status, state().ci.status, state().ci.round], ['merge-request', 'failed', 0], 'its merge request is what it was');
    assert.match(state().ci.failed, /CI pipeline of the merge request failed[\s\S]*expected ';' before '}' token/);
    const said = fake.comments('CI-1').length;
    const kept = JSON.stringify(state());
    await app.lookAtPipelines();
    assert.equal(JSON.stringify(state()), kept, 'known: it is not read again');
    assert.equal(fake.comments('CI-1').length, said, 'nothing is said on the issue');
    // Run
    const r = await h.other({ issue: 'CI-1' }).pass();
    assert.equal(r.done[0].status, 'merge-request');
    assert.equal(tasks.length, 2);
    assert.match(tasks[1], /CI pipeline of the merge request failed[\s\S]*Job "build"/);
    assert.deepEqual([state().ci.round, state().ci.failed, state().ciFixRound], [1, undefined, undefined]);
    assert.match(h.show(state().ci.sha, 'calc.c'), /round = 2;/, 'on the same branch');
    await app.lookAtPipelines();
    assert.equal(state().ci, undefined, 'the fix passed');
    assert.match(fake.comments('CI-1').join('\n'), new RegExp(`pipeline ${h.link(11).source} of the merge request passed`));
  });

  it('the app looks: a pipeline that failed and is started anew is followed again; once it passed, nothing waits', async () => {
    const h = await setup(broken, { pipelineWaitMinutes: 60 });
    await h.worker.pass();
    const app = h.other({ chosenPlace: true });
    for (let i = 0; i < 2; i++) await app.lookAtPipelines();
    assert.ok(h.state().ci.failed);
    // (a day later: its time is counted from now on)
    const file = join(h.home, 'jira-state.json');
    const all = JSON.parse(readFileSync(file, 'utf8'));
    all.issues['CI-1'].ci.since = new Date(Date.now() - 24 * 3600_000).toISOString();
    writeFileSync(file, JSON.stringify(all));
    h.pipelines('running');
    for (let i = 0; i < 2; i++) await app.lookAtPipelines();
    assert.deepEqual([h.state().ci?.status, h.state().ci?.failed], ['running', undefined]);
    h.pipelines('success');
    await app.lookAtPipelines();
    assert.equal(h.state().ci, undefined);
    assert.equal(h.tasks.length, 1);
    assert.match(h.fake.comments('CI-1').join('\n'), /of the merge request passed/);
  });

  it('the app looks: a failure that somebody fixed on the branch themselves (by hand, in Review) does not wait for Run any more – their commit\'s pipeline counts', async () => {
    const h = await setup(broken);
    await h.worker.pass();
    const app = h.other({ chosenPlace: true });
    for (let i = 0; i < 2; i++) await app.lookAtPipelines();
    assert.ok(h.state().ci.failed);
    const sha = h.byHand();
    await app.lookAtPipelines();
    assert.deepEqual([h.state().ci.sha, h.state().ci.failed, h.state().ci.status], [sha, undefined, undefined]);
    for (let i = 0; i < 2; i++) await app.lookAtPipelines();
    assert.equal(h.state().ci, undefined);
    assert.equal(h.tasks.length, 1);
    assert.match(h.fake.comments('CI-1').join('\n'), new RegExp(`pipeline ${h.link(11).source} of the merge request passed`));
  });

  it('the app looks: a token that is refused, a pipeline that is not listed any more – the failure goes on waiting, and is told once', async () => {
    const h = await setup(broken);
    await h.worker.pass();
    const app = h.other({ chosenPlace: true });
    assert.deepEqual(await app.lookAtPipelines(), []);
    const said = h.fake.comments('CI-1').length;
    h.pipelines('denied');
    await app.lookAtPipelines();
    assert.equal(h.state().ci.status, 'running', 'one that runs is followed on, too');
    h.pipelines('script');
    assert.deepEqual(await app.lookAtPipelines(), ['CI-1']);
    const { failed } = h.state().ci;
    assert.ok(failed);
    const file = join(h.home, 'jira-state.json');
    const all = JSON.parse(readFileSync(file, 'utf8'));
    all.issues['CI-1'].ci.since = new Date(Date.now() - 24 * 3600_000).toISOString();
    writeFileSync(file, JSON.stringify(all));
    for (const m of ['denied', 'no-ci', 'none'] as const) {
      h.pipelines(m);
      if (m === 'none' && h.az) h.az.builds.length = 0;
      assert.deepEqual(await app.lookAtPipelines(), [], m);
      assert.equal(h.state().ci?.failed, failed, m);
    }
    assert.equal(h.fake.comments('CI-1').length, said, 'nothing on the issue');
    // its lines name the issue: others are worked on meanwhile
    const lines = readFileSync(join(h.home, 'jira.log'), 'utf8').split('\n').filter((l) => /\bpipeline\b/.test(l));
    assert.ok(lines.length > 3 && lines.every((l) => /Z CI-1: /.test(l)), lines.join('\n'));
  });

  it('the app looks: a merge request that was closed is not followed any more, and nothing is said on the issue; nor is any with the setting off', async () => {
    for (const first of [broken, { status: 'success' as const }]) {
      const h = await setup(first);
      await h.worker.pass();
      const app = h.other({ chosenPlace: true });
      if (first === broken) {
        for (let i = 0; i < 2; i++) await app.lookAtPipelines();
        assert.ok(h.state().ci.failed);
      }
      const said = h.fake.comments('CI-1').length;
      const cfg = join(h.home, 'config.json');
      const on = readFileSync(cfg, 'utf8');
      const off = JSON.parse(on);
      off[kind].followPipeline = false;
      writeFileSync(cfg, JSON.stringify(off));
      const was = JSON.stringify(h.state());
      const asked = h.asked().length;
      for (let i = 0; i < 2; i++) await h.other({ chosenPlace: true }).lookAtPipelines();
      assert.deepEqual([JSON.stringify(h.state()), h.asked().length], [was, asked]);
      writeFileSync(cfg, on);
      h.shut();
      for (let i = 0; i < 2; i++) await app.lookAtPipelines();
      assert.equal(h.state().ci, undefined);
      assert.equal(h.fake.comments('CI-1').length, said);
      assert.equal(h.tasks.length, 1);
    }
  });

  it('a fix round whose agent failed is the same round when it is run again: no more of them than the settings say', async () => {
    const h = await pipelineSetup(kind, broken, { pipelineFixRounds: 1 }, 'CI-1', (n) => (n === 2 ? { status: 'failed', changedFiles: [], reportPath: '', error: 'the model refused' } satisfies IssueRunReport : undefined));
    await h.worker.pass();
    const app = h.other({ chosenPlace: true });
    for (let i = 0; i < 2; i++) await app.lookAtPipelines();
    const run = async () => {
      const all = JSON.parse(readFileSync(join(h.home, 'jira-state.json'), 'utf8'));
      all.choices = { 'CI-1': { source: { kind: 'git', repo: h.repo, target: 'main' }, mode: 'auto', at: new Date().toISOString() } };
      writeFileSync(join(h.home, 'jira-state.json'), JSON.stringify(all));
      await h.other({ chosenPlace: true, issue: 'CI-1' }).pass();
    };
    await run();
    assert.deepEqual([h.state().status, h.state().ciFixRound], ['failed', 1]);
    await run();
    assert.equal(h.tasks.length, 3);
    assert.match(h.tasks[2]!, /pipeline of the merge request failed/);
    assert.deepEqual([h.state().status, h.state().ciFixRound, h.state().ci?.round], ['merge-request', undefined, 1]);
  });

  it('a fix round whose agent finds nothing to fix in the code: its reason is on the issue, nothing is pushed, and the same failure is not said again; one that changes only the spacing is a fix (a check of the format)', async () => {
    const why = 'the test fails now and then, whatever the change is';
    for (const spacing of [false, true]) {
      const h = await pipelineSetup(kind, broken, {}, 'CI-1', (n, root) => {
        if (n !== 2) return undefined;
        if (!spacing) return { status: 'completed', changedFiles: [], reportPath: '', noChange: why };
        const file = join(root, 'calc.c');
        writeFileSync(file, readFileSync(file, 'utf8').replace('{ return a + b; }', '{  return a + b;  }'));
        return { status: 'completed', changedFiles: ['calc.c'], reportPath: '' };
      });
      await h.worker.pass();
      const app = h.other({ chosenPlace: true });
      for (let i = 0; i < 2; i++) await app.lookAtPipelines();
      const [head, said] = [h.head(), h.fake.comments('CI-1').length];
      await h.other({ issue: 'CI-1' }).pass();
      const now = h.fake.comments('CI-1').slice(said).join('\n---\n');
      assert.equal(h.tasks.length, 2);
      if (spacing) {
        assert.deepEqual([h.state().status, h.state().ci?.round, h.head() === head], ['merge-request', 1, false], now);
        assert.match(h.show(h.head(), 'calc.c'), /\{ {2}return a \+ b; {2}\}/);
        continue;
      }
      assert.deepEqual([h.head(), h.state().status, h.state().ci], [head, 'merge-request', undefined], 'its merge request is what it was');
      assert.match(now, new RegExp(`^Kurultay checked this request and found nothing to change:\\s+${why}`));
      assert.doesNotMatch(now, /updated the/);
      assert.deepEqual(await app.lookAtPipelines(), []);
      assert.equal(h.fake.comments('CI-1').length, said + 1);
    }
  });

  it('a failure that waits, and the setting is off by the time of the next Run: that is no fix round', async () => {
    const h = await setup(broken);
    await h.worker.pass();
    for (let i = 0; i < 2; i++) await h.other({ chosenPlace: true }).lookAtPipelines();
    assert.ok(h.state().ci.failed);
    const cfg = join(h.home, 'config.json');
    const off = JSON.parse(readFileSync(cfg, 'utf8'));
    off[kind].followPipeline = false;
    writeFileSync(cfg, JSON.stringify(off));
    const all = JSON.parse(readFileSync(join(h.home, 'jira-state.json'), 'utf8'));
    all.choices = { 'CI-1': { source: { kind: 'git', repo: h.repo, target: 'main' }, mode: 'auto', at: new Date().toISOString() } };
    writeFileSync(join(h.home, 'jira-state.json'), JSON.stringify(all));
    await h.other({ chosenPlace: true, issue: 'CI-1' }).pass();
    assert.equal(h.tasks.length, 2);
    assert.doesNotMatch(h.tasks[1]!, /pipeline of the merge request failed/);
    assert.deepEqual([h.state().status, h.state().ciFixRound, h.state().ci], ['merge-request', undefined, undefined]);
  });

  it('a place the app took from what the issue said: the command line goes on reading the issue; the app does the work there', async () => {
    const h = await setup({ status: 'success' });
    await h.other({ chosenPlace: true, issue: 'CI-1' }).pass();
    assert.deepEqual([h.state().status, h.state().error, h.tasks.length], ['failed', 'no place was chosen for the work – Run asks for it', 0]);
    const place = (said?: true) => writeFileSync(join(h.home, 'jira-state.json'), JSON.stringify({ issues: {}, choices: { 'CI-1': { source: { kind: 'git', repo: h.repo, target: 'gone' }, mode: 'auto', at: new Date().toISOString(), ...(said ? { said } : {}) } } }));
    place(true);
    await h.other({ chosenPlace: true, issue: 'CI-1' }).pass();
    assert.match(h.state().error, /"gone"/);
    place();
    await h.worker.pass();
    assert.match(h.state().error, /"gone"/, 'one the person chose counts for both');
    place(true);
    await h.worker.pass();
    assert.equal(h.state().status, 'merge-request', h.state().error);
  });

  it('the app looks: an issue that is worked on is left alone – also when its work began while the server was asked', async () => {
    const h = await setup({ status: 'success' });
    await h.worker.pass();
    const was = JSON.stringify(h.state());
    const said = h.fake.comments('CI-1').length;
    await h.other({ skip: () => true }).lookAtPipelines();
    assert.equal(h.asked().length, 0, 'not asked for');
    h.pipelines('success');
    let looks = 0;
    await h.other({ skip: () => looks++ > 0 }).lookAtPipelines();
    assert.equal(h.asked().length, 1);
    assert.equal(JSON.stringify(h.state()), was, 'its state is its work\'s');
    assert.equal(h.fake.comments('CI-1').length, said);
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

  if (parts.includes('comments')) describe(`Jira: the comments on Kurultay's merge request are counted (${kind})`, () => {
  const setup = (extra: Record<string, unknown> = {}) => commentsSetup(kind, extra);
  type H = Awaited<ReturnType<typeof setup>>;
  /** the comments waiting on the merge request (the app's badge) */
  const waiting = async (h: H, worker = h.worker) => ((await worker.mrPending([h.key]))[0]?.discussions ?? []).map((d) => d.id);

  it('nothing is handed over by itself: passes (the watch) do not read the merge request; the comment waits, counted for the badge', async () => {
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

  it('answered in Review (Fix with AI): Kurultay\'s own note is no comment – the thread waits again when somebody writes after it', async () => {
    const h = await setup();
    const { mr } = h;
    await h.worker.pass();
    const d1 = mr.add('Bu fonksiyonun adı sum olmalı, add değil.', { path: 'calc.c', line: 1 });
    const d2 = mr.add('round sabiti gereksiz', { resolvable: false });
    // the notes Review wrote, by the merge request: kept beside the issue's state (this one's mark was edited away)
    const [p] = await h.worker.mrPending([h.key]);
    const note = mr.add('Done in 1a2b3c4d.', { to: d1 });
    assert.equal(note, d1);
    assert.deepEqual((await waiting(h)).sort(), [d1, d2].sort(), 'nobody knows the note: counted');
    const written = (await h.worker.mrPending([h.key]))[0]!.discussions.find((d) => d.id === d1)!.notes.at(-1)!.id;
    const asked: string[] = [];
    const w = new JiraWorker({ config: h.cfgFile, home: h.home, run: h.run, answered: (id) => {
      asked.push(id);
      return [written];
    } });
    assert.deepEqual(await waiting(h, w), [d2], 'answered: no longer counted');
    assert.equal(p!.discussions.length, 2);
    assert.match(asked[0]!, new RegExp(`.!${mr.iid()}$`), 'asked by the merge request\'s id');
    mr.add('Teşekkürler, testini de ekler misin?', { to: d1 });
    assert.deepEqual((await waiting(h, w)).sort(), [d1, d2].sort(), 'a reply after it: waiting again');
    // written on another computer, so in no list here: its mark says whose it is
    mr.add('Done in 5e6f7a8b.\n\n— Kurultay', { to: d1 });
    assert.deepEqual(await waiting(h), [d2], 'the mark alone is enough');
    mr.add('Bir de belge?', { to: d1 });
    assert.deepEqual((await waiting(h)).sort(), [d1, d2].sort(), 'and a reply after that one waits too');
    assert.equal(h.tasks.length, 1, 'and nothing runs by itself for it');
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
