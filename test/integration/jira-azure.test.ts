import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { JiraWorker } from '../../src/integrations/jira-worker.js';
import { fakeAzure, type FakeAzure } from '../fake-azure.js';
import { tmpProject } from '../helpers.js';
import { fakeServers, ok } from './jira-fixtures.js';

/**
 * The Jira work with Azure DevOps Server as the git server: the issue's branch pushed over HTTPS
 * with the token, its pull request opened and named on the issue; its build followed (a failure of
 * the change fixed on the same branch, then the pass said on the issue); a thread on its line
 * handed to the agent, answered with the commit and resolved.
 */

describe('Jira work on Azure DevOps Server', () => {
  let az: FakeAzure;
  before(async () => {
    az = await fakeAzure({ files: { 'calc.c': 'int add(int a, int b) { return a - b; }\n' } });
  });
  after(async () => az?.close());

  async function setup(key: string, azure: Record<string, unknown> = {}) {
    const fake = await fakeServers([{ key, summary: 'add() subtracts', description: '@kurultay fix add' }]);
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, azure: { repo: az.repoUrl, url: az.collection, token: az.token, workDir: join(home, 'work'), ...azure } }));
    const tasks: string[] = [];
    // (a later round says what it did of each comment of the pull request)
    const run = async (root: string, task: string) => {
      tasks.push(task);
      writeFileSync(join(root, 'calc.c'), `int add(int a, int b) { return a + b; }\nint round = ${tasks.length};\n`);
      return { ...ok(['calc.c']), ...(tasks.length > 1 ? { answer: 'Comment 1: done' } : {}) };
    };
    const worker = new JiraWorker({ handedOver: () => true, config: cfgFile, home, run });
    const state = () => JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).issues[key];
    /** Fix with AI: the comments not answered go to a run of the issue */
    const fix = async () => {
      let ds = (await worker.mrPending([key]))[0]?.discussions ?? [];
      return new JiraWorker({ handedOver: () => true, config: cfgFile, home, run, issue: key, mrComments: { take: () => { const t = ds; ds = []; return t; } } }).pass();
    };
    return { fake, worker, tasks, state, fix };
  }
  const branchHead = (branch: string) => az.git(['rev-parse', `refs/heads/${branch}`], az.bare);

  it('the branch is pushed and its pull request opened; the issue names it; the build: a failure of the change is fixed on the branch, then the pass is said', async () => {
    const { fake, worker, tasks, state } = await setup('AZ-1', { followMrComments: false });
    assert.equal(worker.gitKind, 'azure');
    const p1 = await worker.pass();
    assert.equal(p1.done[0]!.status, 'merge-request');
    const pr = az.prs.find((x) => x.branch.startsWith('kurultay/AZ-1'))!;
    assert.ok(pr, 'a pull request for the issue\'s branch');
    assert.equal(pr.target, 'main');
    assert.equal(pr.sha, branchHead(pr.branch), 'the push reached the server over HTTPS with the token');
    assert.match(az.git(['show', `${pr.sha}:calc.c`], az.bare), /return a \+ b;/);
    const link = `${az.collection}/Proj/_git/app/pullrequest/${pr.id}`;
    assert.equal(p1.done[0]!.mr, link);
    assert.match(fake.comments('AZ-1').join('\n'), new RegExp(`Kurultay opened a pull request: \\[${link.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\|`));
    assert.equal(state().ci.sha, pr.sha);
    const first = pr.sha;
    // the pull request's validation build of the head fails because of the change; main's last build passed
    az.builds.push({ id: 1, status: 'completed', result: 'succeeded', sourceBranch: 'refs/heads/main', sourceVersion: az.git(['rev-parse', 'refs/heads/main'], az.bare) });
    az.builds.push({ id: 2, status: 'completed', result: 'failed', sourceBranch: `refs/pull/${pr.id}/merge`, sourceVersion: 'merge1', triggerInfo: { 'pr.sourceSha': first }, failed: [{ job: 'Build', stage: 'CI', step: 'make', log: "make\ncalc.c:2:20: error: expected ';' before '}' token\nmake: *** [all] Error 1\n", errors: ['Bash exited with code 2.'] }] });
    const p2 = await worker.pass();
    assert.equal(tasks.length, 2, 'one fix round');
    assert.match(tasks[1]!, /CI pipeline of the merge request failed \(pipeline #2, http:[^)]*buildId=2\)[\s\S]*Job "Build" \(stage CI\) – step make failed[\s\S]*expected ';' before '}' token/);
    assert.equal(p2.done[0]!.status, 'merge-request');
    const fixed = branchHead(pr.branch);
    assert.notEqual(fixed, first);
    assert.equal(az.prs.find((x) => x.id === pr.id)!.iterations.length, 2, 'the fix is a new iteration of the same pull request');
    assert.equal(az.prs.filter((x) => x.branch === pr.branch).length, 1, 'no second pull request');
    // the fix's build passes
    az.builds.push({ id: 3, status: 'completed', result: 'succeeded', sourceBranch: `refs/heads/${pr.branch}`, sourceVersion: fixed });
    await worker.pass();
    assert.equal(state().ci, undefined, 'done following');
    assert.match(fake.comments('AZ-1').join('\n'), /The pipeline \[#3\|[^\]]*buildId=3\] of the merge request passed\./);
  });

  it('a thread on a line of its pull request is counted, not handed over by itself; Fix with AI: fixed on the same branch, answered with the commit and left for the reviewer to resolve – once', async () => {
    const { worker, tasks, state, fix } = await setup('AZ-2', { followPipeline: false });
    await worker.pass();
    const pr = az.prs.find((x) => x.branch.startsWith('kurultay/AZ-2'))!;
    assert.deepEqual(state().mrNotes, { repo: az.repoUrl, iid: pr.id, seen: {}, mine: [] });
    const madeOn = branchHead(pr.branch);
    const t = az.say(pr.id, 'CORP\\ayse', 'Bu fonksiyonun adı sum olmalı.', { path: 'calc.c', line: 1 });
    await worker.pass();
    assert.equal(tasks.length, 1, 'a pass does not hand it over');
    assert.deepEqual((await worker.mrPending(['AZ-2']))[0]?.discussions.map((d) => d.id), [String(t.id)], 'counted');
    await fix();
    assert.equal(tasks.length, 2, 'one round for the thread');
    // the line numbers as of the commit of the iteration the thread was made on, the code as it was there
    assert.ok(tasks[1]!.includes(`## Comment 1 on calc.c line 1 (line numbers as of commit ${madeOn.slice(0, 8)})\n\nThe code it is about:\n\`\`\`\n» 1 | int add(int a, int b) { return a + b; }`), tasks[1]);
    assert.ok(tasks[1]!.includes('Ayse: Bu fonksiyonun adı sum olmalı.'), tasks[1]);
    const head = branchHead(pr.branch);
    const reply = az.posts.find((p) => p.pr === pr.id && p.kind === 'comment')!.body as { thread: number; content: string; parentCommentId: number };
    assert.deepEqual([reply.thread, reply.parentCommentId], [t.id, 1]);
    assert.equal(reply.content, `Done in ${head.slice(0, 8)}: \`calc.c\`.\n\n— Kurultay`);
    assert.deepEqual(az.posts.filter((p) => p.pr === pr.id && p.kind === 'update').map((p) => p.body), [], 'not resolved – the reviewer does that');
    // its own reply is not a comment to answer; nothing new: no run, nothing counted
    await worker.pass();
    assert.equal(tasks.length, 2);
    assert.deepEqual((await worker.mrPending(['AZ-2']))[0]?.discussions, []);
  });
});
