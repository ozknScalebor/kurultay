import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { activeGit, withEnvTokens } from '../../src/config.js';
import { AzureCi, AzureDevOps, AzureError, azureBase, azureRepoOf, buildStatus, openPullRequest } from '../../src/integrations/azure.js';
import { CiUnavailable, classifyJob } from '../../src/integrations/gitlab-ci.js';
import { GitRepo } from '../../src/integrations/gitlab.js';
import { mrRequests } from '../../src/integrations/jira-worker.js';
import { testAzure } from '../../src/desktop/checks.js';
import { fakeAzure, type FakeAzure } from '../fake-azure.js';
import { tmpProject } from '../helpers.js';

/**
 * Azure DevOps Server in place of GitLab: its address, its pull requests and threads in the shapes
 * the review and the Jira work use, its builds as pipelines, opening a pull request for a branch,
 * the connection test – against a fake server with a real repository behind it.
 */

describe('Azure DevOps: which git server, and where a repository is', () => {
  it('the one with a token is used; GitLab when both have one; GITLAB_TOKEN and AZURE_TOKEN stand for a missing token', () => {
    assert.equal(activeGit({}).kind, 'gitlab');
    assert.equal(activeGit({ gitlab: { url: 'https://gl' }, azure: { url: 'https://az/tfs/C', token: 't' } }).kind, 'azure');
    assert.equal(activeGit({ gitlab: { url: 'https://gl', token: 'g' }, azure: { url: 'https://az/tfs/C', token: 't' } }).kind, 'gitlab');
    assert.equal(activeGit({ azure: { url: 'https://az/tfs/C' } }).kind, 'azure', 'only Azure set up (no token yet): Azure');
    assert.equal(activeGit({ gitlab: { url: 'https://gl' }, azure: { url: 'https://az/tfs/C' } }).kind, 'gitlab');
    // the git work's own settings are set once (the Git tab) and hold for Azure too; Azure's own win
    const a = activeGit({ gitlab: { url: 'https://gl', followPipeline: false, pipelineFixRounds: 1, workDir: '/w' }, azure: { url: 'https://az/tfs/C', token: 't', pipelineFixRounds: 3 } });
    assert.deepEqual([a.cfg.followPipeline, a.cfg.pipelineFixRounds, a.cfg.workDir, a.cfg.url], [false, 3, '/w', 'https://az/tfs/C']);
    assert.equal(withEnvTokens({ azure: { url: 'https://az/tfs/C' } } as Parameters<typeof withEnvTokens>[0], { AZURE_TOKEN: 'env' }).azure?.token, 'env');
    assert.equal(withEnvTokens({ azure: { url: 'x', token: 'own' } } as Parameters<typeof withEnvTokens>[0], { AZURE_TOKEN: 'env' }).azure?.token, 'own', 'a token of its own wins');
    assert.deepEqual(withEnvTokens({} as Parameters<typeof withEnvTokens>[0], { GITLAB_TOKEN: 'g' }).gitlab, { token: 'g' });
    assert.equal(activeGit(withEnvTokens({ azure: { url: 'https://az/tfs/C' } } as Parameters<typeof withEnvTokens>[0], { AZURE_TOKEN: 'env' })).kind, 'azure');
  });
  it('a repository address: the collection, the project and the repository – HTTPS, SSH, a repository named as its project', () => {
    assert.deepEqual(azureRepoOf('https://ado.corp.local/tfs/DefaultCollection/Radar/_git/radar-core'), { collection: 'https://ado.corp.local/tfs/DefaultCollection', project: 'Radar', repo: 'radar-core' });
    assert.deepEqual(azureRepoOf('https://user@ado.corp.local/DefaultCollection/My%20Project/_git/app.git'), { collection: 'https://ado.corp.local/DefaultCollection', project: 'My Project', repo: 'app' });
    assert.deepEqual(azureRepoOf('https://ado.corp.local/tfs/DefaultCollection/_git/Radar', 'https://ado.corp.local/tfs/DefaultCollection/'), { collection: 'https://ado.corp.local/tfs/DefaultCollection', project: 'Radar', repo: 'Radar' });
    assert.deepEqual(azureRepoOf('ssh://ado.corp.local:22/tfs/DefaultCollection/Radar/_git/radar-core', 'https://ado.corp.local/tfs/DefaultCollection'), { collection: 'https://ado.corp.local/tfs/DefaultCollection', project: 'Radar', repo: 'radar-core' });
    assert.deepEqual(azureRepoOf('git@ssh.dev.azure.com:v3/org/Proj/repo'), { collection: 'https://dev.azure.com/org', project: 'Proj', repo: 'repo' });
    assert.throws(() => azureRepoOf('https://gitlab.corp/team/app.git'), /no \/_git\//);
    assert.equal(azureBase({ repo: 'https://ado/tfs/C/P/_git/r' }), 'https://ado/tfs/C');
    assert.equal(azureBase({ url: 'https://ado/tfs/C/', repo: 'https://other/x/P/_git/r' }), 'https://ado/tfs/C');
  });
  it('a build in the words of a pipeline: running, passed, failed (partly too), canceled', () => {
    assert.deepEqual([{ status: 'notStarted' }, { status: 'inProgress' }, { status: 'completed', result: 'succeeded' }, { status: 'completed', result: 'partiallySucceeded' }, { status: 'completed', result: 'failed' }, { status: 'completed', result: 'canceled' }].map(buildStatus), ['pending', 'running', 'success', 'failed', 'failed', 'canceled']);
  });
});

describe('Azure DevOps: the pull requests of a collection', () => {
  let az: FakeAzure;
  before(async () => {
    az = await fakeAzure({ files: { 'src/calc.js': 'export function add(a, b) {\n  return a + b;\n}\n', 'README.md': '# app\n' } });
    az.commit('feature/sub', { 'src/calc.js': 'export function add(a, b) {\n  return a + b;\n}\n\nexport function sub(a, b) {\n  return a + b;\n}\n', 'NEW.md': 'new\n' }, 'feat: sub');
    az.open({ id: 12, title: 'Add sub', author: 'CORP\\ayse', branch: 'feature/sub', description: 'subtraction' });
    az.say(12, 'CORP\\ayse', 'Should this be a - b?', { path: 'src/calc.js', line: 6 }, [['CORP\\ozkan', 'Yes – fixing it']]);
    az.say(12, 'CORP\\mert', 'Looks fine otherwise', undefined, [], 'closed');
    const sys = az.say(12, 'CORP\\system', 'Ayse updated the pull request status to Active');
    sys.comments[0]!.commentType = 'system';
    az.say(12, 'CORP\\mert', 'removed', undefined).isDeleted = true;
  });
  after(async () => az?.close());
  const api = () => new AzureDevOps({ url: az.collection, token: az.token });

  it('the repositories of the collection (Run\'s window): Project/Repository, where it is cloned from, its default branch; looked for by a word', async () => {
    assert.deepEqual(await api().repos(), [{ path: 'Proj/app', url: az.repoUrl, defaultBranch: 'main' }]);
    assert.deepEqual(await api().repos('APP'), [{ path: 'Proj/app', url: az.repoUrl, defaultBranch: 'main' }], 'any case');
    assert.deepEqual(await api().repos('nothing'), []);
  });

  it('the active ones in the shape of merge requests: the repository id and number, Project/Repository, branches, head; how many comments it has is not in the list', async () => {
    const { items } = await api().open();
    assert.equal(items.length, 1);
    const pr = items[0]!;
    assert.deepEqual(
      [pr.id, pr.projectId, pr.iid, pr.project, pr.title, pr.description, pr.author.username, pr.author.name, pr.sourceBranch, pr.targetBranch, pr.state, pr.draft, pr.userNotes],
      [`${az.repoId}!12`, az.repoId, 12, 'Proj/app', 'Add sub', 'subtraction', 'CORP\\ayse', 'Ayse', 'feature/sub', 'main', 'opened', false, undefined],
    );
    assert.equal(pr.webUrl, `${az.collection}/Proj/_git/app/pullrequest/12`);
    assert.equal(pr.sha, az.prs[0]!.sha);
    assert.deepEqual(await api().me(), { username: 'ozkan', name: 'Ozkan', id: 'id-CORP\\ozkan' });
    assert.equal(pr.author.id, 'id-CORP\\ayse', 'the account comes without its domain: people are compared by their id');
  });
  it('one pull request: its head; where it starts is left to git (Azure gives the target tip, not where the branches met)', async () => {
    const d = await api().detail(az.repoId, 12);
    assert.equal(d.diffRefs?.head_sha, az.prs[0]!.sha);
    assert.equal(d.diffRefs?.base_sha, '');
    // the Jira work knows the repository as Project/Repository: looked up to its id
    assert.equal((await api().detail('Proj/app', 12)).id, `${az.repoId}!12`);
  });
  it('what was said: threads with their replies, on a line or the whole; resolved by their status; the server\'s own and deleted ones left out', async () => {
    const ds = await api().discussions(az.repoId, 12);
    assert.equal(ds.length, 2);
    const [line, general] = ds;
    assert.deepEqual([line!.path, line!.line, line!.resolvable, line!.resolved, line!.notes.map((n) => [n.author.username, n.body])], ['src/calc.js', 6, true, false, [['CORP\\ayse', 'Should this be a - b?'], ['CORP\\ozkan', 'Yes – fixing it']]]);
    assert.equal(line!.url, `${az.collection}/Proj/_git/app/pullrequest/12?discussionId=${line!.id}`);
    assert.deepEqual([general!.path, general!.resolvable, general!.resolved], [undefined, true, true]);
    // a note's id is unique within the pull request (Azure numbers comments per thread): the Jira work keeps them in one set
    const ids = ds.flatMap((d) => d.notes.map((n) => n.id));
    assert.equal(new Set(ids).size, ids.length);
    // the Jira work takes the unresolved thread, not the resolved one
    assert.deepEqual(mrRequests(ds, { seen: {}, mine: [] }).map((d) => d.id), [line!.id]);
  });
  it('the change file by file as hunks – read at the commit the branches met and at the head, as GitLab gives it', async () => {
    const files = await api().diffs(az.repoId, 12);
    assert.deepEqual(files.map((f) => f.path), ['NEW.md', 'src/calc.js']);
    const calc = files.find((f) => f.path === 'src/calc.js')!;
    assert.match(calc.diff, /^@@ -1,3 \+1,7 @@/);
    assert.match(calc.diff, /^\+export function sub\(a, b\) \{$/m);
    assert.doesNotMatch(calc.diff, /^(---|\+\+\+) /m);
    assert.match(files.find((f) => f.path === 'NEW.md')!.diff, /^\+new$/m);
    assert.deepEqual(await api().diffs(az.repoId, 12, 'not-a-commit'), [], 'no iteration ends there');
  });
  it('a comment on a line: a thread on the right side of the file, on the newest iteration, with the file\'s change id; on the whole: closed at once; a reply and a resolve', async () => {
    const posts = az.posts.length;
    await api().commentOnLine(az.repoId, 12, { body: 'a - b', refs: { base_sha: '', start_sha: '', head_sha: '' }, path: 'src/calc.js', oldPath: 'src/calc.js', line: 6, text: '  return a + b;' });
    const t = az.posts[posts]!.body as { status: number; threadContext: Record<string, unknown>; pullRequestThreadContext: { iterationContext: Record<string, number>; changeTrackingId: number }; comments: Array<{ content: string }> };
    assert.deepEqual(t.threadContext, { filePath: '/src/calc.js', rightFileStart: { line: 6, offset: 1 }, rightFileEnd: { line: 6, offset: 16 } });
    assert.deepEqual(t.pullRequestThreadContext.iterationContext, { firstComparingIteration: 1, secondComparingIteration: 1 });
    assert.equal(typeof t.pullRequestThreadContext.changeTrackingId, 'number');
    assert.deepEqual([t.status, t.comments[0]!.content], [1, 'a - b']);
    await api().comment(az.repoId, 12, 'summary');
    assert.equal((az.posts.at(-1)!.body as { status: number }).status, 4, 'closed: it asks nothing of anyone');
    const ds = await api().discussions(az.repoId, 12);
    const general = ds.find((d) => d.notes[0]!.body === 'summary')!;
    assert.deepEqual([general.resolvable, general.resolved], [true, true]);
    const line = ds.find((d) => d.path === 'src/calc.js' && d.notes[0]!.body.startsWith('Should'))!;
    const r = await api().reply(az.repoId, 12, line.id, 'Done in abc');
    assert.equal(r.id, Number(line.id) * 1000 + 3);
    await api().resolve(az.repoId, 12, line.id);
    assert.deepEqual(az.posts.at(-1), { pr: 12, kind: 'update', body: { thread: Number(line.id), status: 2 } });
    assert.equal((await api().discussions(az.repoId, 12)).find((d) => d.id === line.id)!.resolved, true);
  });
  it('a line the server does not take is an error the review answers with a comment on the whole (HTTP 400); a token it does not take says so', async () => {
    az.refuseLines.add(99);
    await assert.rejects(api().commentOnLine(az.repoId, 12, { body: 'x', refs: { base_sha: '', start_sha: '', head_sha: '' }, path: 'src/calc.js', oldPath: 'src/calc.js', line: 99 }), (e: Error) => e instanceof AzureError && e.status === 400);
    await assert.rejects(new AzureDevOps({ url: az.collection, token: 'wrong' }).open(), /did not accept the token \(HTTP 401\) – Settings › Git › Azure DevOps/);
    assert.throws(() => new AzureDevOps({ url: az.collection }), /access token is missing/);
    assert.throws(() => new AzureDevOps({}), /collection address is missing/);
    assert.equal(api().headRef(12), 'refs/pull/12/merge');
    // every request names the API version Azure DevOps Server 2022 takes
    assert.ok(az.hits.length > 5);
  });
});

describe('Azure DevOps: builds as the pipelines of a pull request', () => {
  let az: FakeAzure;
  before(async () => {
    az = await fakeAzure();
  });
  after(async () => az?.close());
  const ci = () => new AzureCi(az.repoUrl, { url: az.collection, token: az.token });

  it('the build of a commit – a branch build of it, or the pull request\'s build of its merge with the head in its trigger – and its failed jobs with their logs', async () => {
    az.builds.push(
      { id: 1, status: 'completed', result: 'succeeded', sourceBranch: 'refs/heads/main', sourceVersion: 'aaa' },
      { id: 2, status: 'completed', result: 'failed', sourceBranch: 'refs/pull/3/merge', sourceVersion: 'merge-commit', triggerInfo: { 'pr.sourceSha': 'head1' }, failed: [{ job: 'Build and test', stage: 'CI', step: 'npm test', log: 'npm test\n  ✗ sub returns a - b\nERROR: 1 test failed\n', errors: ['1 test failed'] }] },
      { id: 3, status: 'inProgress', sourceBranch: 'refs/heads/kurultay/ABC-1', sourceVersion: 'head2' },
    );
    assert.deepEqual(await ci().pipelineFor('head1'), { id: 2, status: 'failed', web_url: `${az.collection}/Proj/_build/results?buildId=2`, ref: 'refs/pull/3/merge' });
    assert.equal((await ci().pipelineFor('head2'))?.status, 'running');
    assert.equal(await ci().pipelineFor('nothing'), undefined);
    const c = ci();
    const jobs = await c.failedJobs(2);
    assert.deepEqual(jobs.map((j) => [j.name, j.stage, j.failure_reason]), [['Build and test', 'CI', 'step npm test failed']]);
    const trace = await c.trace(jobs[0]!.id);
    assert.match(trace, /^##\[error\]1 test failed\n/);
    assert.match(trace, /✗ sub returns a - b/);
    assert.equal(classifyJob(jobs[0]!, trace).kind, 'code');
  });
  it('the target branch\'s last finished build: passed – none failing; failed – the names of its failed jobs; none – nothing to compare with', async () => {
    assert.deepEqual(await ci().targetFailures('main'), new Set());
    az.builds.push({ id: 4, status: 'completed', result: 'failed', sourceBranch: 'refs/heads/main', sourceVersion: 'bbb', failed: [{ job: 'Lint', step: 'eslint', log: 'error' }] });
    assert.deepEqual(await ci().targetFailures('main'), new Set(['Lint']));
    assert.equal(await ci().targetFailures('release'), undefined);
  });
  it('no pipelines for the project, or a token that may not read them: not followed (not an error that comes back on every pass)', async () => {
    az.fail = (_m, p) => (p.includes('/_apis/build/') ? 404 : undefined);
    try {
      await assert.rejects(ci().pipelineFor('head1'), (e: Error) => e instanceof CiUnavailable);
    } finally {
      az.fail = undefined;
    }
    assert.throws(() => new AzureCi(az.repoUrl, { url: az.collection }), (e: Error) => e instanceof CiUnavailable);
  });
});

describe('Azure DevOps: a pull request for a branch, and the connection test', () => {
  let az: FakeAzure;
  before(async () => {
    az = await fakeAzure();
  });
  after(async () => az?.close());

  it('the branch is pushed over HTTPS with the token (nothing stored) and its pull request opened; pushed again: the one already open is found', async () => {
    const cfg = { url: az.collection, token: az.token };
    const dir = join(tmpProject({}, { prefix: 'k-az-pr-' }), 'clone');
    const repo = new GitRepo(dir, cfg);
    await repo.git(['clone', '-q', az.repoUrl, dir], { cwd: join(dir, '..') });
    await repo.git(['config', 'user.name', 'K']);
    await repo.git(['config', 'user.email', 'k@example.com']);
    await repo.git(['checkout', '-q', '-b', 'kurultay/ABC-1-fix']);
    await repo.git(['commit', '-q', '--allow-empty', '-m', 'fix: it']);
    const pr = await openPullRequest(repo, az.repoUrl, cfg, { branch: 'kurultay/ABC-1-fix', target: 'main', title: 'fix: it', description: 'x'.repeat(5000) });
    assert.deepEqual(pr, { url: `${az.collection}/Proj/_git/app/pullrequest/1`, iid: 1 });
    const made = az.posts.find((p) => p.kind === 'create')!.body as { sourceRefName: string; targetRefName: string; description: string };
    assert.deepEqual([made.sourceRefName, made.targetRefName, made.description.length], ['refs/heads/kurultay/ABC-1-fix', 'refs/heads/main', 4000]);
    assert.equal(az.prs[0]!.sha, (await repo.git(['rev-parse', 'HEAD'])).stdout.trim(), 'the push reached the server');
    await repo.git(['commit', '-q', '--allow-empty', '-m', 'fix: more']);
    assert.deepEqual(await openPullRequest(repo, az.repoUrl, cfg, { branch: 'kurultay/ABC-1-fix', target: 'main', title: 'fix: it', description: '' }), { url: `${az.collection}/Proj/_git/app/pullrequest/1`, iid: 1, existed: true });
    assert.equal(az.prs[0]!.iterations.length, 2, 'the new commit is a new iteration');
    // asked for into another branch: the open one goes on, no second one is opened
    await repo.git(['push', '-q', 'origin', 'refs/remotes/origin/main:refs/heads/dev']);
    assert.deepEqual(await openPullRequest(repo, az.repoUrl, cfg, { branch: 'kurultay/ABC-1-fix', target: 'dev', title: 'fix: it', description: '' }), { url: `${az.collection}/Proj/_git/app/pullrequest/1`, iid: 1, existed: true, target: 'main' });
    assert.equal(az.prs.length, 1);
    // what somebody pushed to its branch and this clone fetched since is not replaced
    const theirs = (await repo.git(['commit-tree', '-m', 'theirs', '-p', 'HEAD', 'HEAD^{tree}'])).stdout.trim();
    await repo.git(['push', '-q', 'origin', `${theirs}:refs/heads/kurultay/ABC-1-fix`]);
    await repo.git(['commit', '-q', '--allow-empty', '-m', 'fix: on']);
    await assert.rejects(openPullRequest(repo, az.repoUrl, cfg, { branch: 'kurultay/ABC-1-fix', target: 'main', title: 'fix: it', description: '' }), /^Error: somebody pushed to kurultay\/ABC-1-fix: /);
    assert.equal((await repo.git(['ls-remote', 'origin', 'refs/heads/kurultay/ABC-1-fix'])).stdout.split('\t')[0], theirs);
  });
  it('the test: the server, whose the token is, the pull requests; with a repository its access, git over HTTPS and the target branch', async () => {
    const r = await testAzure({ url: az.collection, token: az.token, repo: az.repoUrl });
    assert.equal(r.version, 'Azure DevOps Server');
    assert.deepEqual(r.rows.map((x) => [x.label, x.st]), [['Azure DevOps answers', 'ok'], ['Token', 'ok'], ['Pull requests', 'ok'], ['Repository access', 'ok'], ['git over HTTPS', 'ok'], ['Target branch', 'ok']]);
    assert.match(r.rows[1]!.detail, /Ozkan/);
    const bad = await testAzure({ url: az.collection, token: 'nope' });
    assert.deepEqual(bad.rows.map((x) => [x.label, x.st]), [['Azure DevOps answers', 'fail']]);
    assert.match(bad.rows[0]!.detail, /did not accept the token/);
    assert.deepEqual((await testAzure({ url: az.collection })).rows.map((x) => [x.label, x.st]), [['Token', 'fail']]);
    assert.deepEqual((await testAzure({})).rows.map((x) => [x.label, x.st]), [['Collection address', 'fail']]);
  });
});
