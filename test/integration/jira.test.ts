import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, describe, it } from 'node:test';
import { branchName, GitRepo, projectOf, repoSlug } from '../../src/integrations/gitlab.js';
import { descriptionChange, JiraClient, mentionSettings, missingSettings, repoFor, requestOf, settingPairs, targetBranchFor, taskOf, type JiraIssue } from '../../src/integrations/jira.js';
import { Inbox } from '../../src/integrations/inbox.js';
import { installStartup, JiraWorker, ModelsDownError } from '../../src/integrations/jira-worker.js';
import { tmpProject } from '../helpers.js';

const closers: Array<() => void> = [];
after(() => closers.forEach((c) => c()));

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A bare repository with one commit on main, as the "GitLab" remote. */
function remote(): string {
  const base = tmpProject({});
  const bare = join(base, 'app.git');
  mkdirSync(bare);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  const seed = join(base, 'seed');
  mkdirSync(seed);
  git(seed, 'init', '-q', '-b', 'main');
  writeFileSync(join(seed, 'calc.c'), 'int add(int a, int b) { return a - b; }\n');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  git(seed, 'push', '-q', bare, 'main');
  return bare;
}

interface Call {
  method: string;
  url: string;
  auth?: string;
  body?: unknown;
}

type FakeIssue = Partial<JiraIssue> & { key: string; broken?: boolean };

/** Fake Jira (search, issue, comment, transitions) and GitLab merge request API on one port. The issues can be changed while it runs. */
async function fakeServers(issues: FakeIssue[], gitlab?: (method: string, url: string, body?: unknown) => { code: number; body: unknown } | undefined) {
  const calls: Call[] = [];
  let nextComment = 100;
  const body = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const t = Buffer.concat(chunks).toString('utf8');
    return t ? (JSON.parse(t) as unknown) : undefined;
  };
  const raw = (i: FakeIssue) => ({
    key: i.key,
    fields: {
      summary: i.summary ?? 'x',
      description: i.description ?? '',
      status: { name: 'To Do' },
      updated: '2026-11-24',
      project: { key: i.key.split('-')[0] },
      comment: { comments: (i.comments ?? []).map((c) => ({ id: c.id, body: c.body, created: c.created, author: { displayName: c.author ?? 'Oz' } })) },
    },
  });
  const server = createServer(async (req, res) => {
    const b = await body(req);
    calls.push({ method: req.method ?? '', url: req.url ?? '', auth: (req.headers.authorization as string) ?? (req.headers['private-token'] as string), body: b });
    const json = (code: number, v: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (req.url?.startsWith('/rest/api/2/search')) return json(200, { issues: issues.map(raw) });
    if (req.url?.includes('/transitions') && req.method === 'GET') return json(200, { transitions: [{ id: '31', name: 'Start review', to: { name: 'In Review' } }] });
    if (req.url?.includes('/transitions')) return json(204, {});
    const m = /^\/rest\/api\/2\/issue\/([^/?]+)(\/comment)?/.exec(req.url ?? '');
    if (m) {
      const issue = issues.find((i) => i.key === decodeURIComponent(m[1]));
      if (!issue) return json(404, {});
      if (issue.broken && req.method === 'GET') return json(500, { errorMessages: ['down for maintenance'] });
      if (m[2] && req.method === 'POST') {
        const id = String(nextComment++);
        // Kurultay writes with the user's token: its comments look like the user's
        (issue.comments ??= []).push({ id, body: (b as { body: string }).body, created: '', author: 'Oz' });
        return json(201, { id });
      }
      return json(200, raw(issue));
    }
    if (req.url === '/rest/api/2/serverInfo') return json(200, { version: '8.20.4', deploymentType: 'Server' });
    if (req.url === '/rest/api/2/myself') return req.headers.authorization === 'Bearer bad' ? json(401, { errorMessages: ['no'] }) : json(200, { name: 'oz', displayName: 'Ozkan E' });
    if (req.url === '/api/v4/version') return json(200, { version: '19.2.7-ee' });
    const gl = gitlab?.(req.method ?? '', req.url ?? '', b);
    if (gl) return typeof gl.body === 'string' ? res.writeHead(gl.code, { 'content-type': 'text/plain' }).end(gl.body) : json(gl.code, gl.body);
    if (req.url?.includes('/merge_requests')) return json(201, { web_url: 'https://gitlab.local/team/app/-/merge_requests/7', iid: 7 });
    return json(404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  closers.push(() => server.close());
  const addr = server.address() as { port: number };
  return { url: `http://127.0.0.1:${addr.port}`, calls, comments: (key: string) => (issues.find((i) => i.key === key)?.comments ?? []).map((c) => c.body) };
}

/** A config file for the fake servers and a local bare repository. */
function configFile(home: string, url: string, bare: string, jira: Record<string, unknown> = {}): string {
  const file = join(home, 'config.json');
  writeFileSync(file, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url, token: 'jira-pat', pollSeconds: 0.05, ...jira }, gitlab: { repo: pathToFileURL(bare).href, url, token: 'gl-token', workDir: join(home, 'work') } }));
  return file;
}

const ok = (files: string[]) => ({ status: 'completed' as const, changedFiles: files, finalVerify: { ok: true, skipped: false, score: 1, steps: [] } as never, reportPath: '' });
const until = async (cond: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('Jira: issues that mention @kurultay become merge requests', () => {
  it('builds the right Authorization header for Server/DC and Cloud', () => {
    assert.equal(new JiraClient({ url: 'https://jira.local', token: 'pat' }).authHeader(), 'Bearer pat');
    assert.equal(new JiraClient({ url: 'https://jira.local', username: 'oz', password: 'pw' }).authHeader(), `Basic ${Buffer.from('oz:pw').toString('base64')}`);
    assert.equal(new JiraClient({ url: 'https://acme.atlassian.net', username: 'oz@acme.com', token: 'api' }).authHeader(), `Basic ${Buffer.from('oz@acme.com:api').toString('base64')}`);
    assert.throws(() => new JiraClient({ url: 'https://jira.local' }).authHeader(), /token/);
    assert.match(new JiraClient({ url: 'https://jira.local' }).jql(), /assignee = currentUser\(\) AND description ~ "kurultay"/);
  });

  it('finds the repository and the task text of an issue', () => {
    const i = { key: 'ABC-1', project: 'ABC', summary: 'Fix add', description: '@kurultay please fix add()\nrepo: https://gitlab.local/x/own.git\n{code}add(1,2){code}', status: '', updated: '', url: '' };
    assert.equal(repoFor(i, {}, 'https://gitlab.local/team/app.git'), 'https://gitlab.local/x/own.git');
    assert.equal(repoFor({ ...i, description: '@kurultay' }, { ABC: 'https://g/abc.git' }, 'https://g/app.git'), 'https://g/abc.git');
    assert.equal(repoFor({ ...i, description: '@kurultay' }, {}, 'https://g/app.git'), 'https://g/app.git');
    // the repository written with the mention: @kurultay{repo:<url>} – plain, in <…>, or as a Jira link
    const withRepo = (d: string) => ({ ...i, description: d });
    assert.equal(repoFor(withRepo('Fix it. @kurultay{repo:https://gitlab.local/yna/gui.git}'), {}, 'https://g/app.git'), 'https://gitlab.local/yna/gui.git');
    assert.equal(repoFor(withRepo('@Kurultay{ repo: <https://gitlab.local/a/b.git> }'), {}), 'https://gitlab.local/a/b.git');
    assert.equal(repoFor(withRepo('@kurultay{repo:[https://gitlab.local/a/c.git|https://gitlab.local/a/c.git]}'), {}), 'https://gitlab.local/a/c.git');
    assert.equal(repoFor(withRepo('@kurultay{repo: [https://gitlab.local/a/d.git]; other: x}'), {}), 'https://gitlab.local/a/d.git');
    // the target branch with the mention; what the description does not give
    assert.equal(targetBranchFor(withRepo('@kurultay{repo:https://g/a.git,target_branch:dev}')), 'dev');
    assert.equal(targetBranchFor(withRepo('@kurultay{repo:https://g/a.git; target-branch: refs/heads/release/1.2}')), 'release/1.2');
    assert.equal(targetBranchFor(withRepo('@kurultay{target: main}')), 'main');
    assert.equal(targetBranchFor(withRepo('@kurultay please')), undefined);
    assert.deepEqual(missingSettings(withRepo('@kurultay{repo:https://g/a.git,target_branch:dev}')), []);
    assert.deepEqual(missingSettings(withRepo('@kurultay{repo:https://g/a.git}')), ['target_branch']);
    assert.deepEqual(missingSettings(withRepo('@kurultay fix it')), ['repo', 'target_branch']);
    assert.deepEqual(missingSettings(withRepo('@kurultay\nrepo: https://g/a.git')), ['target_branch']);
    // the usual ways of writing them
    const R = 'https://gitlab.local/yna/gui.git';
    for (const d of [
      `@kurultay{repo:${R},target_branch:dev}`,
      `@kurultay{repo: ${R}, target_branch: dev}`,
      `@kurultay{ repo : ${R} ; target_branch = dev }`,
      `@kurultay{repo:"${R}",target_branch:"dev"}`,
      `@kurultay{repo: '${R}', target_branch: 'dev'}`,
      `@kurultay{"repo": "${R}", "target_branch": "dev"}`,
      `@kurultay{repo: \u201c${R}\u201d, target_branch: \u201cdev\u201d}`,
      `@kurultay {repo: ${R} target_branch: dev}`,
      `@kurultay{\n  repo: ${R}\n  target_branch: dev\n}`,
      `@kurultay{Repo: ${R}, Target Branch: dev}`,
      `@kurultay{repository=${R}; targetBranch=dev}`,
      `@kurultay{repo: <${R}>, target-branch: {{dev}}}`.replace('{{dev}}}', '{{dev}}') + '}',
      `@kurultay(repo: ${R}, target_branch: dev)`,
      `@kurultay{repo: [${R}|${R}], branch: origin/dev}`,
      `Fix it.\n@kurultay\nrepo: ${R}\nTarget branch: dev`,
    ]) {
      const issue = withRepo(d);
      assert.equal(repoFor(issue, {}), R, d);
      assert.equal(targetBranchFor(issue), 'dev', d);
      assert.deepEqual(missingSettings(issue), [], d);
      assert.doesNotMatch(taskOf({ ...issue, key: 'K-1', summary: 's' }, '@kurultay'), /gui\.git|target|dev\b/i, d);
    }
    // a URL with a port and https: is not a key
    assert.equal(repoFor(withRepo('@kurultay{repo: https://gitlab.local:8443/a/b.git, target_branch: main}'), {}), 'https://gitlab.local:8443/a/b.git');
    assert.equal(targetBranchFor(withRepo('@kurultay{repo: https://gitlab.local:8443/a/b.git, target_branch: main}')), 'main');
    assert.equal(repoFor(withRepo('@kurultay{repo:"https://gitlab.local/a/e.git"}'), { ABC: 'https://g/abc.git' }), 'https://gitlab.local/a/e.git');
    assert.equal(repoFor(withRepo('@kurultay{} only'), { ABC: 'https://g/abc.git' }), 'https://g/abc.git', 'empty settings: the configured repository');
    assert.equal(repoFor(withRepo('@kurultay{repo:<x@other>}'), {}, undefined, '@bot'), undefined, 'another mention word');
    assert.deepEqual(mentionSettings('a @kurultay b @kurultay{repo: u, branch: dev}'), { repo: 'u', targetbranch: 'dev' });
    assert.deepEqual(settingPairs('"repo": "a", "Target-Branch": "b", other = c'), { repo: '"a"', targetbranch: '"b"', other: 'c' });
    const tr = taskOf(withRepo('Fix the table @kurultay{repo:https://gitlab.local/yna/gui.git} please'), '@kurultay');
    assert.match(tr, /^ABC-1: Fix add\n\nFix the table\s+please$/);
    assert.equal(requestOf({ id: '3', body: '@kurultay{repo:x} also y', created: '' }, '@kurultay'), 'also y');
    const t = taskOf(i, '@kurultay');
    assert.match(t, /^ABC-1: Fix add\n\nplease fix add\(\)/);
    assert.doesNotMatch(t, /@kurultay|repo:/);
    assert.match(t, /```add\(1,2\)```/);
    assert.deepEqual(projectOf('https://gitlab.local/team/app.git'), { base: 'https://gitlab.local', path: 'team/app' });
    assert.deepEqual(projectOf('https://srv.local/gitlab/team/app.git', 'https://srv.local/gitlab'), { base: 'https://srv.local/gitlab', path: 'team/app' });
    assert.deepEqual(projectOf('git@gitlab.local:team/app.git'), { base: 'https://gitlab.local', path: 'team/app' });
    assert.equal(repoSlug('https://user@gitlab.local/team/app.git'), 'gitlab.local_team_app');
    // the branch: prefix + issue key, or the key where {key} stands
    assert.equal(branchName('ABC-12'), 'kurultay/ABC-12');
    assert.equal(branchName('ABC-12', 'feature/'), 'feature/ABC-12');
    assert.equal(branchName('ABC-12', 'bugfix-'), 'bugfix-ABC-12');
    assert.equal(branchName('ABC-12', 'feature/{key}-ai'), 'feature/ABC-12-ai');
    for (const bad of ['feature //', 'a..b/', 'x~', '/lead', 'f/{key}.lock', 'with space/']) assert.throws(() => branchName('ABC-12', bad), /does not accept/, bad);
    // a changed description: what is new and what is gone, line by line
    assert.deepEqual(descriptionChange('a\nb\nb\n{code}x{code}', 'a\nb\nc\n{code}x{code}'), { added: ['c'], removed: ['b'] });
    assert.equal(requestOf({ id: '1', body: '@Kurultay also {code}mul(){code}', created: '' }, '@kurultay'), 'also ```mul()```');
    assert.equal(requestOf({ id: '2', body: 'just a note', created: '' }, '@kurultay'), undefined);
    const inbox = new Inbox();
    inbox.post('one');
    inbox.post('  ');
    assert.deepEqual(inbox.take(0), { texts: ['one'], notes: [], cursor: 1 });
    inbox.post('two');
    assert.deepEqual(inbox.unread(), ['two']);
    inbox.clear();
    assert.deepEqual([inbox.unread(), inbox.size], [[], 2]);
  });

  it('clones, works on a branch, pushes, opens the merge request and comments the link on the issue – once', async () => {
    const bare = remote();
    const fake = await fakeServers([
      { key: 'ABC-1', summary: 'add() subtracts', description: 'add returns a-b. @kurultay fix it' },
      { key: 'ABC-2', summary: 'not for us', description: 'kurultay is mentioned without the @' },
    ]);
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat', transition: 'In Review' }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl-token', workDir: join(home, 'work'), branchPrefix: 'feature/' } }));
    const tasks: string[] = [];
    const worker = new JiraWorker({
      config: cfgFile,
      home,
      run: async (root, task) => {
        tasks.push(task);
        writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; }\n');
        // a throwaway check of the agent and what its build left behind: not committed
        writeFileSync(join(root, 'repro.sh'), 'cc calc.c && ./a.out\n');
        mkdirSync(join(root, 'out'), { recursive: true });
        writeFileSync(join(root, 'out', 'calc.o'), 'bin');
        return { status: 'completed', changedFiles: ['calc.c', 'repro.sh'], finalVerify: { ok: true, skipped: false, score: 1, steps: [] } as never, reportPath: '' };
      },
    });
    const r = await worker.pass();
    assert.equal(r.seen, 1, 'only the issue with the @mention');
    assert.deepEqual(git(bare, 'diff', '--name-only', 'main', 'feature/ABC-1').trim().split('\n'), ['calc.c'], 'only the project file is committed');
    assert.deepEqual(r.done, [{ key: 'ABC-1', status: 'merge-request', mr: 'https://gitlab.local/team/app/-/merge_requests/7' }]);
    assert.match(tasks[0], /^ABC-1: add\(\) subtracts\n\nadd returns a-b\.\s+fix it/);
    // the branch is on the remote with the change
    assert.match(git(bare, 'show', 'feature/ABC-1:calc.c'), /return a \+ b/);
    assert.match(git(bare, 'log', '-1', '--format=%b', 'feature/ABC-1'), /^Refs: ABC-1$/m, 'the issue key is in the body, not in the header');
    assert.equal(git(bare, 'log', '-1', '--format=%s', 'feature/ABC-1').trim(), 'feat: add() subtracts', 'Conventional Commits without a scope; no model to name the work: the summary');
    // merge request through the API, with the token
    const mr = fake.calls.find((c) => c.url.includes('/merge_requests'))!;
    assert.equal(mr.auth, 'gl-token');
    assert.deepEqual({ ...(mr.body as Record<string, unknown>), description: undefined }, { source_branch: 'feature/ABC-1', target_branch: 'main', title: 'feat: add() subtracts', description: undefined, remove_source_branch: true });
    // the merge request link goes under the issue as a comment
    const comment = fake.calls.find((c) => c.url === '/rest/api/2/issue/ABC-1/comment')!;
    assert.equal(comment.auth, 'Bearer jira-pat');
    assert.match((comment.body as { body: string }).body, /opened a merge request: \[https:\/\/gitlab\.local\/team\/app\/-\/merge_requests\/7\|/);
    assert.match((comment.body as { body: string }).body, /Build\/tests: passed/);
    assert.ok(fake.calls.some((c) => c.url.endsWith('/transitions') && c.method === 'POST'), 'moved to In Review');
    // a second look does nothing: the issue is done until its description changes
    const again = await worker.pass();
    assert.equal(again.done.length, 0);
    assert.ok(existsSync(join(home, 'jira.log')) && /merge request opened/.test(readFileSync(join(home, 'jira.log'), 'utf8')));
  });

  it('comments when nothing changed or the work failed, and never shows the git password', async () => {
    const bare = remote();
    const fake = await fakeServers([{ key: 'XY-9', summary: 'nothing', description: '@kurultay look' }]);
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, username: 'oz', password: 'pw' }, gitlab: { repo: pathToFileURL(bare).href, workDir: join(home, 'work') } }));
    const none = await new JiraWorker({ config: cfgFile, home, run: async () => ({ status: 'completed', changedFiles: [], reportPath: '' }) }).pass();
    assert.equal(none.done[0].status, 'no-change');
    assert.match(JSON.stringify(fake.calls.at(-1)?.body), /produced no change/);
    // the agent found the work already done: its reason goes on the issue
    const done = await new JiraWorker({ config: cfgFile, home: tmpProject({}), issue: 'XY-9', run: async () => ({ status: 'completed', changedFiles: [], reportPath: '', noChange: 'look() already does it – nothing to change' }) }).pass();
    assert.equal(done.done[0].status, 'no-change');
    assert.match(JSON.stringify(fake.calls.at(-1)?.body), /found nothing to change:\\nlook\(\) already does it/);
    // a repository that cannot be reached: failed, with a comment
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, username: 'oz', password: 'pw' }, gitlab: { repo: 'https://127.0.0.1:9/none.git', username: 'oz', password: 'sekret-pass', workDir: join(home, 'work2') } }));
    const failed = await new JiraWorker({ config: cfgFile, home: tmpProject({}), run: async () => ({ status: 'completed', changedFiles: [], reportPath: '' }) }).pass();
    assert.equal(failed.done[0].status, 'failed');
    assert.doesNotMatch(JSON.stringify(fake.calls), /sekret-pass/);
    assert.match(JSON.stringify(fake.calls.at(-1)?.body), /could not finish/);
  });

  it('dry run lists, watch mode keeps looking, an issue without a repository gets a comment', async () => {
    const fake = await fakeServers([{ key: 'NO-1', summary: 'where', description: '@kurultay do it' }]);
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 't', repos: { ABC: 'https://g/abc.git' } } }));
    const lines: string[] = [];
    await new JiraWorker({ config: cfgFile, home, dryRun: true, onProgress: (l) => lines.push(l), run: async () => ok([]) }).pass();
    assert.ok(lines.some((l) => /^NO-1\twhere – in \(no repository\)$/.test(l)));
    const r = await new JiraWorker({ config: cfgFile, home, run: async () => ok([]) }).pass();
    assert.equal(r.done[0].status, 'no-repo');
    assert.match(JSON.stringify(fake.calls.at(-1)?.body), /no repository is configured for project NO/);
    // watch: a round, then a stop request ends the loop
    const ctrl = new AbortController();
    const looks = fake.calls.filter((c) => c.url.startsWith('/rest/api/2/search')).length;
    const w = new JiraWorker({ config: cfgFile, home, intervalMinutes: 0.001, signal: ctrl.signal, onProgress: (l) => lines.push(l), run: async () => ok([]) });
    setTimeout(() => ctrl.abort(), 300);
    await w.watch();
    assert.ok(fake.calls.filter((c) => c.url.startsWith('/rest/api/2/search')).length > looks + 1, 'looked several times');
    assert.ok(lines.some((l) => /watching .* every 0\.001 min/.test(l)));
    assert.throws(() => new JiraWorker({ config: join(tmpProject({ 'c.json': JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://x/v1' }] }) }), 'c.json'), home, run: async () => ok([]) }), /no "jira" section/);
  });

  it('a change of comments alone opens no merge request: Jira hears that no problem was found', async () => {
    const bare = remote();
    const fake = await fakeServers([{ key: 'ABC-3', summary: 'add() is wrong?', description: '@kurultay check add' }]);
    const home = tmpProject({});
    const r = await new JiraWorker({
      config: configFile(home, fake.url, bare),
      home,
      run: async (root) => {
        writeFileSync(join(root, 'calc.c'), '// subtracts on purpose: the caller negates b\nint add(int a, int b) { return a - b; }\n');
        return ok(['calc.c']);
      },
    }).pass();
    assert.deepEqual(r.done.map((d) => d.status), ['no-change']);
    assert.ok(!fake.calls.some((c) => c.url.includes('/merge_requests')), 'no merge request');
    assert.equal(git(bare, 'branch', '--list', '*ABC-3*').trim(), '', 'nothing pushed');
    assert.match(JSON.stringify(fake.calls.filter((c) => c.url === '/rest/api/2/issue/ABC-3/comment').at(-1)?.body), /found no problem to fix: the code needed no change/);
  });

  it('a repository with paths longer than Windows allows by default (a deep Java package) is cloned and checked out', async () => {
    // more than 260 characters with the work folder in front: "Filename too long" without core.longpaths on Windows
    const deep = `src/main/java/${'com/example/application/module/service/implementation/'.repeat(4)}VeryLongClassNameOfTheServiceImplementation.java`;
    const base = tmpProject({});
    const bare = join(base, 'deep.git');
    mkdirSync(bare);
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    const seed = join(base, 'seed');
    mkdirSync(join(seed, dirname(deep)), { recursive: true });
    writeFileSync(join(seed, deep), 'class A {}\n');
    const lp = ['-c', 'core.longpaths=true'];
    git(seed, 'init', '-q', '-b', 'main');
    git(seed, ...lp, 'add', '.');
    git(seed, ...lp, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'deep');
    git(seed, 'push', '-q', bare, 'main');
    const work = join(tmpProject({}, { prefix: 'k-long-' }), 'jira-work', 'git.example.com_group_subgroup_project');
    assert.ok(join(work, '..', 'project.issues', 'ABC-123', deep).length > 260);
    // without the computer's own git settings (a CI image may turn long paths on for everyone)
    const saved = { sys: process.env.GIT_CONFIG_NOSYSTEM, global: process.env.GIT_CONFIG_GLOBAL };
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = join(base, 'empty.gitconfig');
    writeFileSync(process.env.GIT_CONFIG_GLOBAL, '');
    try {
      const repo = new GitRepo(work, {});
      await repo.sync(pathToFileURL(bare).href);
      assert.equal(readFileSync(join(work, deep), 'utf8'), 'class A {}\n');
      const { tree } = await repo.issueTree(join(work, '..', 'project.issues', 'ABC-123'), 'kurultay/ABC-123', false);
      assert.equal(readFileSync(join(tree.dir, deep), 'utf8'), 'class A {}\n');
    } finally {
      for (const [k, v] of [['GIT_CONFIG_NOSYSTEM', saved.sys], ['GIT_CONFIG_GLOBAL', saved.global]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    // on Windows the clone keeps the setting: the agent's and the build's git commands in it work too
    if (process.platform === 'win32') assert.equal(git(work, 'config', '--get', 'core.longpaths').trim(), 'true');
  });

  it('a stop ends the git command that runs and every one after it', async () => {
    const bare = remote();
    const ctl = new AbortController();
    const repo = new GitRepo(join(tmpProject({}), 'w'), {}, ctl.signal);
    await repo.prepare(pathToFileURL(bare).href, 'kurultay/T-9');
    ctl.abort(new Error('stopped by you'));
    await assert.rejects(repo.git(['status'], { allowFail: true }), /stopped by you/);
    await assert.rejects(repo.sync(pathToFileURL(bare).href), /stopped by you/);
  });

  it('pushes with GitLab push options when there is no API token', async () => {
    const bare = remote();
    git(bare, 'config', 'receive.advertisePushOptions', 'true');
    const work = join(tmpProject({}), 'w');
    const repo = new GitRepo(work, {});
    const target = await repo.prepare(pathToFileURL(bare).href, 'kurultay/T-1');
    assert.equal(target, 'main');
    writeFileSync(join(work, 'new.txt'), 'x\n');
    assert.deepEqual(await repo.changed(), ['new.txt']);
    assert.equal(await repo.commit('T-1: x'), true);
    const { openMergeRequest } = await import('../../src/integrations/gitlab.js');
    const mr = await openMergeRequest(repo, pathToFileURL(bare).href, {}, { branch: 'kurultay/T-1', target, title: 'T-1: x', description: 'd' });
    assert.equal(mr, undefined, 'a plain git server returns no merge request link');
    assert.match(git(bare, 'branch', '--list', 'kurultay/T-1'), /kurultay\/T-1/);
  });

  it('writes and removes the start-up entry', () => {
    const appData = tmpProject({});
    const w = installStartup({ platform: 'win32', appData, node: 'C:\\node\\node.exe', nodeArgs: ['--use-system-ca', '--inspect=9229'], script: 'C:\\k\\bin\\kurultay.js' });
    assert.match(w.file, /Startup[\\/]kurultay-jira\.cmd$/);
    assert.match(readFileSync(w.file, 'utf8'), /start "Kurultay Jira" \/min "C:\\node\\node\.exe" --use-system-ca "C:\\k\\bin\\kurultay\.js" jira --watch/);
    installStartup({ platform: 'win32', appData, remove: true });
    assert.equal(existsSync(w.file), false);
    const home = tmpProject({});
    const l = installStartup({ platform: 'linux', home, node: '/usr/bin/node', nodeArgs: [], script: '/k/kurultay.js' });
    assert.match(readFileSync(l.file, 'utf8'), /Exec="\/usr\/bin\/node" "\/k\/kurultay\.js" jira --watch/);
  });

  it('a changed description or a new @kurultay comment reaches the running work; after the merge request the work goes on on the same branch', async () => {
    const bare = remote();
    const issue: FakeIssue = { key: 'ABC-5', summary: 'fix add', description: '@kurultay add() must add' };
    const fake = await fakeServers([issue]);
    const home = tmpProject({});
    const tasks: string[] = [];
    const heard: string[] = [];
    const worker = new JiraWorker({
      config: configFile(home, fake.url, bare),
      home,
      run: async (root, task, ctx) => {
        tasks.push(task);
        if (tasks.length === 1) {
          // the user edits the description while Kurultay works: it arrives within a poll
          issue.description = '@kurultay add() must add\nand add a test';
          await until(() => ctx.inbox.size > 0);
          heard.push(...ctx.inbox.take(0).texts);
          writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; }\n');
          writeFileSync(join(root, 'test.c'), '/* add(2,3) == 5 */\n');
          return ok(['calc.c', 'test.c']);
        }
        writeFileSync(join(root, 'mul.c'), 'int mul(int a, int b) { return a * b; }\n');
        return ok(['mul.c']);
      },
    });
    const r1 = await worker.pass();
    assert.equal(r1.done[0].status, 'merge-request');
    assert.match(heard.join('\n'), /description of the issue was changed[\s\S]*\+ and add a test/);
    assert.equal(tasks.length, 1, 'the change was read by the running agent – no extra run');
    assert.match(git(bare, 'show', 'kurultay/ABC-5:test.c'), /add\(2,3\)/);
    // nothing new: nothing to do (Kurultay's own comments are never requests)
    assert.equal((await worker.pass()).done.length, 0);
    // a comment asks for more: the work goes on on the branch, on top of the first commit
    (issue.comments ??= []).push({ id: '500', body: '@kurultay also add mul()', created: '' });
    const r2 = await worker.pass();
    assert.equal(r2.done[0].status, 'merge-request');
    assert.match(tasks[1], /# Follow-up\nKurultay already worked on this issue[\s\S]*also add mul\(\)/);
    assert.equal(git(bare, 'rev-list', '--count', 'kurultay/ABC-5').trim(), '3', 'init + first work + follow-up: no force push');
    assert.match(git(bare, 'show', 'kurultay/ABC-5:calc.c'), /a \+ b/);
    assert.match(git(bare, 'show', 'kurultay/ABC-5:mul.c'), /a \* b/);
    assert.match(fake.comments('ABC-5').at(-1) ?? '', /Done on request: also add mul\(\)/);
    // the description is edited again: only what changed goes to the run
    issue.description = '@kurultay add() must add\nand add a test\nreturn int64';
    await worker.pass();
    assert.match(tasks[2], /Lines added or changed:\n\+ return int64/);
    assert.doesNotMatch(tasks[2].split('# Follow-up')[1], /\+ and add a test/);
    // every issue has its own work tree next to the shared clone
    assert.ok(existsSync(join(home, 'work', `${repoSlug(pathToFileURL(bare).href)}.issues`, 'ABC-5', 'mul.c')));
  });

  it('a change that comes after the agent finished gets one more run before the commit', async () => {
    const bare = remote();
    const issue: FakeIssue = { key: 'LT-1', summary: 'late', description: '@kurultay make a.txt' };
    const fake = await fakeServers([issue]);
    const home = tmpProject({});
    const tasks: string[] = [];
    const r = await new JiraWorker({
      config: configFile(home, fake.url, bare),
      home,
      run: async (root, task) => {
        tasks.push(task);
        writeFileSync(join(root, `${tasks.length}.txt`), 'x\n');
        if (tasks.length === 1) issue.comments = [{ id: '9', body: '@kurultay and b.txt too', created: '' }];
        return ok([`${tasks.length}.txt`]);
      },
    }).pass();
    assert.equal(r.done[0].status, 'merge-request');
    assert.equal(tasks.length, 2);
    assert.match(tasks[1], /# New request\nThe work done so far is already in the work tree[\s\S]*and b\.txt too/);
    assert.match(git(bare, 'ls-tree', '--name-only', 'kurultay/LT-1'), /1\.txt\n2\.txt/);
  });

  it('notes added in the app reach the agent: before the start in the task, while it works as one more run, later as a follow-up', async () => {
    const bare = remote();
    const issue: FakeIssue = { key: 'NT-1', summary: 'notes', description: '@kurultay make a.txt' };
    const fake = await fakeServers([issue]);
    const home = tmpProject({});
    const tasks: string[] = [];
    // the notes of the app (Notes / the issue's note box): pending ones are not handed over yet
    let pending: string[] = ['Use UTF-8 without BOM'];
    const taken: string[][] = [];
    let done = 0;
    const goals = { pending: (key: string) => (key === 'NT-1' ? [...pending] : []), take: () => void (taken.push(pending), (pending = [])), done: () => void done++ };
    const worker = new JiraWorker({
      config: configFile(home, fake.url, bare),
      home,
      goals,
      run: async (root, task) => {
        tasks.push(task);
        writeFileSync(join(root, `${tasks.length}.txt`), 'x\n');
        // a note written while the agent works
        if (tasks.length === 1) pending = ['Also write b.txt'];
        return ok([`${tasks.length}.txt`]);
      },
    });
    const r = await worker.pass();
    assert.equal(r.done[0].status, 'merge-request');
    assert.match(tasks[0], /Note added by the user in Kurultay – a clarification or an extra goal; follow it on top of the issue:\nUse UTF-8 without BOM/);
    assert.equal(tasks.length, 2, 'the note written during the work is one more run');
    assert.match(tasks[1], /# New request\nThe work done so far is already in the work tree[\s\S]*Note added by the user in Kurultay[\s\S]*\nAlso write b\.txt/);
    assert.deepEqual(taken, [['Use UTF-8 without BOM'], ['Also write b.txt']], 'each note is handed over once');
    assert.equal(done, 1, 'handed over notes are done with the work');
    assert.match(git(bare, 'ls-tree', '--name-only', 'kurultay/NT-1'), /1\.txt\n2\.txt/);
    // nothing new: nothing to do
    assert.equal((await worker.pass()).done.length, 0);
    // a note on the finished issue: the work goes on with it
    pending = ['Rename a.txt to c.txt'];
    const again = await worker.pass();
    assert.equal(again.done.length, 1);
    assert.match(tasks[2], /# Follow-up[\s\S]*Note added by the user in Kurultay[\s\S]*\nRename a\.txt to c\.txt/);
    assert.ok(!tasks[2].includes('Use UTF-8 without BOM'), 'an earlier note is not given again');
  });

  it('no model answers: keeps trying, comments after maxWaitMinutes, goes on with the next issue and later continues from where it stopped', async () => {
    const bare = remote();
    const fake = await fakeServers([
      { key: 'DN-1', summary: 'first', description: '@kurultay write a.c' },
      { key: 'DN-2', summary: 'second', description: '@kurultay write b.c' },
    ]);
    const home = tmpProject({});
    // 0.003 min = 180 ms instead of two hours
    const cfg = configFile(home, fake.url, bare, { maxWaitMinutes: 0.003, retryMinutes: 0.001 });
    const tasks: string[] = [];
    const down = new JiraWorker({
      config: cfg,
      home,
      run: async (root, task, ctx) => {
        tasks.push(task);
        if (task.startsWith('DN-1')) {
          // half done, then every model stops answering
          writeFileSync(join(root, 'a.c'), 'int a;\n');
          ctx.onCheckpoint({ worker: 'T1-1', step: 4, model: 'm', files: { 'a.c': 'int a; /* half */\n', 'calc.c': null }, todos: [{ content: 'write a.c', status: 'in_progress' }], note: 'a.c is half written' });
          const since = Date.now();
          ctx.watchOutage(() => since);
          await new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason), { once: true }));
        }
        writeFileSync(join(root, 'b.c'), 'int b;\n');
        return ok(['b.c']);
      },
    });
    const t0 = Date.now();
    const r = await down.pass();
    assert.ok(Date.now() - t0 >= 150, 'it waited');
    assert.deepEqual(r.done.map((d) => [d.key, d.status]), [['DN-1', 'waiting'], ['DN-2', 'merge-request']], 'the next issue was done anyway');
    assert.match(fake.comments('DN-1')[0], /Kurultay paused this issue: no model has answered for 0 seconds/);
    // the paused issue is taken again on the next look – from where it stopped, without a second pause comment
    let restored = '';
    const later = await new JiraWorker({
      config: cfg,
      home,
      run: async (root, task) => {
        tasks.push(task);
        restored = readFileSync(join(root, 'a.c'), 'utf8');
        assert.equal(existsSync(join(root, 'calc.c')), false, 'the deletion was put back too');
        writeFileSync(join(root, 'a.c'), 'int a = 1;\n');
        return ok(['a.c']);
      },
    }).pass();
    assert.deepEqual(later.done.map((d) => [d.key, d.status]), [['DN-1', 'merge-request']]);
    assert.equal(restored, 'int a; /* half */\n');
    assert.match(tasks.at(-1)!, /# Continue the interrupted work\nAn earlier attempt at this stopped \(no model answered for 0 seconds\) after 4 step\(s\)[\s\S]*\[~\] write a\.c[\s\S]*a\.c is half written/);
    assert.equal(fake.comments('DN-1').filter((c) => /paused/.test(c)).length, 1);
    assert.match(git(bare, 'show', 'kurultay/DN-1:a.c'), /int a = 1/);
    assert.equal(existsSync(join(home, 'jira-progress', 'DN-1.json')), false, 'the saved progress is gone once the work is pushed');
  });

  it('a model server that cannot be reached at all: the issue waits instead of failing', async () => {
    const bare = remote();
    const fake = await fakeServers([{ key: 'NM-1', summary: 'x', description: '@kurultay do' }]);
    const home = tmpProject({});
    const lines: string[] = [];
    let runs = 0;
    const r = await new JiraWorker({ config: configFile(home, fake.url, bare, { maxWaitMinutes: 0.005, retryMinutes: 0.001 }), home, onProgress: (l) => lines.push(l), run: async () => { runs++; throw new ModelsDownError('no model could be reached'); } }).pass();
    assert.deepEqual(r.done.map((d) => d.status), ['waiting']);
    assert.equal(runs, 1);
    assert.match(fake.comments('NM-1')[0], /paused this issue/);
  });

  it('stopped from outside: the issue stays unfinished and goes on at the next start; a Jira that does not answer the look only skips one look', async () => {
    const bare = remote();
    const issue: FakeIssue = { key: 'ST-1', summary: 'stop', description: '@kurultay do it', broken: true };
    const fake = await fakeServers([issue]);
    const home = tmpProject({});
    const cfg = configFile(home, fake.url, bare);
    const ctl = new AbortController();
    const lines: string[] = [];
    const r = await new JiraWorker({
      config: cfg,
      home,
      signal: ctl.signal,
      onProgress: (l) => lines.push(l),
      run: async (_root, _task, ctx) => {
        ctx.onCheckpoint({ worker: 'T1-1', step: 2, model: 'm', files: {}, note: '' });
        await until(() => lines.some((l) => /could not read the issue \(jira GET .*HTTP 500/.test(l)));
        ctl.abort();
        assert.ok(ctx.signal.aborted, 'the stop reaches the run at once');
        throw ctx.signal.reason;
        return ok([]);
      },
    }).pass();
    assert.deepEqual(r.done.map((d) => d.status), ['working']);
    assert.equal(fake.comments('ST-1').length, 0, 'no comment for a stop');
    // the saved progress is damaged: the work tree is used as it is
    writeFileSync(join(home, 'jira-progress', 'ST-1.json'), '{not json');
    issue.broken = false;
    const tasks: string[] = [];
    const again = await new JiraWorker({
      config: cfg,
      home,
      onProgress: (l) => lines.push(l),
      run: async (root, task) => {
        tasks.push(task);
        writeFileSync(join(root, 'x.txt'), 'x\n');
        return ok(['x.txt']);
      },
    }).pass();
    assert.deepEqual(again.done.map((d) => d.status), ['merge-request']);
    assert.ok(lines.some((l) => /ST-1 \(unfinished – goes on from where it stopped\)/.test(l)));
    assert.ok(lines.some((l) => /could not read the saved progress/.test(l)));
    assert.doesNotMatch(tasks[0], /Continue the interrupted work/);
  });

  it('works through the bundled agent: the description edited mid-run reaches it in one more run, the result is pushed', async () => {
    const { startMockServer } = await import('../../src/mock/server.js');
    const { AgentHost, agentFor } = await import('../../src/agents/host.js');
    const { jiraAgentRun, jiraModel, UNATTENDED } = await import('../../src/agents/jira-run.js');
    const { createApp } = await import('../../src/app.js');
    const { TEST_AGENT } = await import('../desktop-agent.js');
    const prevAgent = process.env.KURULTAY_TEST_AGENT;
    process.env.KURULTAY_TEST_AGENT = TEST_AGENT;
    closers.push(() => {
      if (prevAgent === undefined) delete process.env.KURULTAY_TEST_AGENT;
      else process.env.KURULTAY_TEST_AGENT = prevAgent;
    });
    // the agent's model: it fixes clamp when asked, then says it is done
    const mock = await startMockServer([{ id: 'mock-coder-strong', quality: 'good', tools: true, ctx: 65536, latencyMs: 150, handler: (r) => {
      if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
      const at = r.messages.map((x) => x.role).lastIndexOf('user');
      const first = !r.messages.slice(at + 1).some((x) => x.role === 'tool');
      return first ? { content: '', toolCall: { name: 'write_file', args: { path: 'src/mathutil.js', content: 'export function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\n' } } } : { content: 'Done.' };
    } }]);
    closers.push(() => void mock.close());
    const base = tmpProject({});
    const bare = join(base, 'm.git');
    mkdirSync(bare);
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    const seed = join(base, 'seed');
    mkdirSync(join(seed, 'src'), { recursive: true });
    git(seed, 'init', '-q', '-b', 'main');
    writeFileSync(join(seed, 'src', 'mathutil.js'), 'export function clamp(value, min, max) {\n  return value;\n}\n');
    git(seed, 'add', '.');
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
    git(seed, 'push', '-q', bare, 'main');
    const issue: FakeIssue = { key: 'RR-1', summary: 'clamp is broken', description: '@kurultay fix clamp in src/mathutil.js' };
    const fake = await fakeServers([issue]);
    const home = tmpProject({});
    const cfg = join(home, 'config.json');
    writeFileSync(cfg, JSON.stringify({ endpoints: [{ name: 'mock', baseUrl: mock.url }], jira: { url: fake.url, token: 't', pollSeconds: 0.05 }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl', workDir: join(home, 'work') } }));
    // the run of the command line and the desktop app: the chosen agent on the kept model
    const runs: string[] = [];
    const run = async (root: string, task: string, ctx: { signal: AbortSignal }) => {
      runs.push(task);
      const app = await createApp({ root, config: cfg, requireModels: true });
      const model = jiraModel(app.router, undefined)!;
      const host = new AgentHost({ router: () => app.router, bus: app.bus, clientVersion: 'test' });
      try {
        return await jiraAgentRun({ host, agent: agentFor('opencode'), root, task, label: 'jira', model, signal: ctx.signal, guidance: { text: '', readRoots: [] } as never });
      } finally {
        await host.close().catch(() => undefined);
      }
    };
    const t = setInterval(() => {
      if (mock.log.some((e) => JSON.stringify(e.body.messages).includes('You are the test agent.')) && !/min <= max/.test(issue.description ?? '')) issue.description += '\nalso keep min <= max';
    }, 20);
    try {
      const r = await new JiraWorker({ config: cfg, home, run }).pass();
      assert.deepEqual(r.done.map((d) => d.status), ['merge-request']);
    } finally {
      clearInterval(t);
    }
    assert.ok(runs.length >= 2 && /also keep min <= max/.test(runs.at(-1)!), 'the change that came during the run is one more run');
    assert.ok(mock.log.some((e) => JSON.stringify(e.body.messages).includes('also keep min <= max')), 'the change went to the model');
    assert.ok(mock.log.some((e) => JSON.stringify(e.body.messages).includes(JSON.stringify(UNATTENDED).slice(1, 60))), 'it is told nobody answers questions');
    // a model named the work: the branch ends with its words, the commit is a Conventional Commit
    const branch = 'kurultay/RR-1-implement-clamp-function';
    assert.equal(JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).issues['RR-1'].branch, branch);
    assert.match(git(bare, 'show', `${branch}:src/mathutil.js`), /Math\.min\(Math\.max/, 'the work was pushed');
    assert.equal(git(bare, 'log', '-1', '--format=%s', branch).trim(), 'feat: implement clamp function');
    assert.doesNotMatch(git(bare, 'ls-tree', '-r', '--name-only', branch), /\.kurultay|\.opencode/, 'no state folder is committed');
  });

  it('a step Kurultay refuses, at which the agent ends its turn without a word: the agent is told nobody can allow it and goes on (twice at most)', async () => {
    const { startMockServer } = await import('../../src/mock/server.js');
    const { AgentHost, agentFor } = await import('../../src/agents/host.js');
    const { jiraAgentRun, jiraModel } = await import('../../src/agents/jira-run.js');
    const { createApp } = await import('../../src/app.js');
    const { TEST_AGENT } = await import('../desktop-agent.js');
    const prevAgent = process.env.KURULTAY_TEST_AGENT;
    process.env.KURULTAY_TEST_AGENT = TEST_AGENT;
    closers.push(() => {
      if (prevAgent === undefined) delete process.env.KURULTAY_TEST_AGENT;
      else process.env.KURULTAY_TEST_AGENT = prevAgent;
    });
    const outside = join(tmpProject({}), 'Probe.java');
    // stubborn: how many times the agent writes outside its folder again after it was told
    let stubborn = 0;
    const mock = await startMockServer([{ id: 'mock-coder-strong', quality: 'good', tools: true, ctx: 65536, handler: (r) => {
      if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
      const at = r.messages.map((x) => x.role).lastIndexOf('user');
      const user = String(r.messages[at].content);
      const first = !r.messages.slice(at + 1).some((x) => x.role === 'tool');
      if (!first) return { content: '' };
      const told = user.startsWith('[Kurultay] `write ');
      if (!told || stubborn-- > 0) return { content: '', toolCall: { name: 'write_file', args: { path: outside, content: 'class Probe {}\n', stopOnReject: true } } };
      return { content: '', toolCall: { name: 'write_file', args: { path: 'src/fix.txt', content: 'fixed\n' } } };
    } }]);
    closers.push(() => void mock.close());
    const home = tmpProject({});
    const cfg = join(home, 'config.json');
    writeFileSync(cfg, JSON.stringify({ endpoints: [{ name: 'mock', baseUrl: mock.url }] }));
    const go = async () => {
      const root = tmpProject({ 'src/a.txt': 'a\n' });
      git(root, 'init', '-q');
      git(root, 'add', '-A');
      git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
      const app = await createApp({ root, config: cfg, requireModels: true });
      const host = new AgentHost({ router: () => app.router, bus: app.bus, clientVersion: 'test' });
      const events: string[] = [];
      try {
        const r = await jiraAgentRun({ host, agent: agentFor('opencode'), root, task: 'fix it', label: 'jira', model: jiraModel(app.router, undefined)!, signal: new AbortController().signal, guidance: { text: '', readRoots: [] } as never, onEvent: (e) => { if (e.type === 'refused') events.push(e.why); } });
        return { r, events };
      } finally {
        await host.close().catch(() => undefined);
      }
    };
    const a = await go();
    assert.deepEqual(a.r.changedFiles, ['src/fix.txt'], 'it went on and did the work in its folder');
    assert.equal(a.r.noChange, undefined);
    assert.deepEqual(a.events, ['not done – nobody watches this work and it is outside the work folder'], 'the refusal is an event (the work log shows it)');
    assert.ok(!existsSync(outside), 'nothing was written outside the folder');
    const notes = () => mock.log.filter((e) => JSON.stringify(e.body.messages).includes('Nobody can allow it: go on with the task without it')).length;
    assert.ok(notes() >= 1, 'the agent was told');
    // an agent that keeps trying it: told twice, then the run ends with no change
    stubborn = 5;
    const b = await go();
    assert.deepEqual(b.r.changedFiles, []);
    assert.equal(b.events.length, 3, 'the first try and two more after being told – no more');
    assert.ok(b.r.noChange);
  });

  it('Server/Cloud search fallback, error hints, an existing merge request, a status check that gets no answer', async () => {
    const res = (code: number, v: unknown) => new Response(JSON.stringify(v), { status: code, headers: { 'content-type': 'application/json' } });
    const urls: string[] = [];
    // a server without /search (404) is asked through /search/jql
    const client = new JiraClient({ url: 'https://jira.local', token: 'p' }, (async (u: string) => {
      urls.push(u);
      return u.includes('/search?') ? res(404, {}) : res(200, { issues: [{ key: 'A-1', fields: { description: '@kurultay x' } }] });
    }) as unknown as typeof fetch);
    assert.equal((await client.pending())[0].key, 'A-1');
    assert.ok(urls[1].includes('/search/jql?'));
    const denied = new JiraClient({ url: 'https://jira.local', username: 'u', password: 'p' }, (async () => res(403, {})) as unknown as typeof fetch);
    await assert.rejects(denied.comment('A-1', 'x'), /CAPTCHA blocks password logins/);
    // GitLab says the merge request exists (409): the open one is returned
    const bare = remote();
    const work = join(tmpProject({}), 'w');
    const repo = new GitRepo(work, { token: 't' });
    await repo.prepare(pathToFileURL(bare).href, 'kurultay/E-1');
    const { openMergeRequest } = await import('../../src/integrations/gitlab.js');
    const gl = (async (u: string) => (u.includes('source_branch=') ? res(200, [{ web_url: 'https://g/mr/3', iid: 3 }]) : res(409, { message: 'exists' }))) as unknown as typeof fetch;
    assert.deepEqual(await openMergeRequest(repo, 'https://g/team/app.git', { token: 't' }, { branch: 'kurultay/E-1', target: 'main', title: 't', description: 'd' }, gl), { url: 'https://g/mr/3', iid: 3, existed: true });
    await assert.rejects(openMergeRequest(repo, 'https://g/team/app.git', { token: 't' }, { branch: 'kurultay/E-1', target: 'main', title: 't', description: 'd' }, (async () => res(500, {})) as unknown as typeof fetch), /could not open the merge request: HTTP 500/);
  });

  it('a changed summary is a request too; comments can be off; a transition the workflow lacks is only logged', async () => {
    const bare = remote();
    const issue: FakeIssue = { key: 'SM-1', summary: 'first title', description: '@kurultay do it' };
    const fake = await fakeServers([issue]);
    const home = tmpProject({});
    const lines: string[] = [];
    const tasks: string[] = [];
    const heard: string[] = [];
    const worker = new JiraWorker({
      config: configFile(home, fake.url, bare, { comment: false, transition: 'Shipped' }),
      home,
      onProgress: (l) => lines.push(l),
      run: async (root, task, ctx) => {
        tasks.push(task);
        if (tasks.length === 1) {
          issue.summary = 'second title';
          await until(() => ctx.inbox.size > 0);
          heard.push(...ctx.inbox.take(0).texts);
        }
        writeFileSync(join(root, `${tasks.length}.txt`), 'x\n');
        return ok([`${tasks.length}.txt`]);
      },
    });
    assert.deepEqual((await worker.pass()).done.map((d) => d.status), ['merge-request']);
    assert.deepEqual(heard, ['The summary is now: second title']);
    assert.equal(fake.comments('SM-1').length, 0, 'comment: false');
    assert.ok(lines.some((l) => /no transition "Shipped" in its workflow/.test(l)));
    // after the merge request: only the summary changes
    issue.summary = 'third title';
    assert.deepEqual((await worker.pass()).done.map((d) => d.status), ['merge-request']);
    assert.match(tasks[1], /# Follow-up[\s\S]*The summary is now: third title/);
  });

  it('error paths: Jira down during watch, a broken state file, a comment that cannot be written, a repository without origin/HEAD', async () => {
    const lines: string[] = [];
    // watch: Jira cannot be reached – the round is skipped, the loop goes on
    const home = tmpProject({});
    const dead = join(home, 'dead.json');
    writeFileSync(dead, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: 'http://127.0.0.1:9', token: 't' }, gitlab: { repo: 'https://g/a.git' } }));
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 300);
    await new JiraWorker({ config: dead, home, intervalMinutes: 0.001, signal: ctl.signal, onProgress: (l) => lines.push(l), run: async () => ok([]) }).watch();
    assert.ok(lines.some((l) => /^Jira: .* – trying again in 0\.001 min/.test(l)));
    // a damaged state file counts as empty; a comment Jira refuses is logged, the work goes on
    const bare = remote();
    const fake = await fakeServers([{ key: 'CM-1', summary: 'x', description: '@kurultay do', broken: true }]);
    const h2 = tmpProject({ 'jira-state.json': '{oops' });
    const failing = (async (u: string, init?: RequestInit) => (init?.method === 'POST' && u.includes('/comment') ? new Response('no', { status: 500 }) : fetch(u, init))) as typeof fetch;
    const r = await new JiraWorker({ config: configFile(h2, fake.url, bare), home: h2, fetch: failing, onProgress: (l) => lines.push(l), run: async () => ok([]) }).pass();
    assert.deepEqual(r.done.map((d) => d.status), ['no-change']);
    assert.ok(lines.some((l) => /^could not write the comment – jira POST/.test(l)));
    assert.match(readFileSync(join(h2, 'jira.log'), 'utf8'), /Z == CM-1 {2}x\n.*Z CM-1: repo {2}file:.*\n[\s\S]*Z CM-1: ! could not write the comment/);
    // no origin/HEAD: main, master or develop is taken; none of them – a clear error
    const work = join(tmpProject({}), 'w');
    const repo = new GitRepo(work, {});
    await repo.sync(pathToFileURL(bare).href);
    git(work, 'remote', 'set-head', 'origin', '-d');
    assert.equal(await repo.defaultBranch(), 'main');
    git(work, 'update-ref', '-d', 'refs/remotes/origin/main');
    await assert.rejects(repo.defaultBranch(), /set gitlab\.targetBranch/);
  });

  it('submodules are checked out in the work tree of the issue; changes inside them are not committed', async () => {
    // git refuses file:// submodules unless allowed (https ones need nothing)
    const prev = { c: process.env.GIT_CONFIG_COUNT, k: process.env.GIT_CONFIG_KEY_0, v: process.env.GIT_CONFIG_VALUE_0 };
    Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' });
    try {
      const base = tmpProject({});
      const lib = join(base, 'lib.git');
      mkdirSync(lib);
      git(lib, 'init', '-q', '--bare', '-b', 'main');
      const libSeed = join(base, 'lib-seed');
      mkdirSync(libSeed);
      git(libSeed, 'init', '-q', '-b', 'main');
      writeFileSync(join(libSeed, 'util.c'), 'int util(void) { return 1; }\n');
      git(libSeed, 'add', '.');
      git(libSeed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'lib');
      git(libSeed, 'push', '-q', lib, 'main');
      const bare = remote();
      const seed = join(base, 'app-seed');
      git(base, 'clone', '-q', bare, seed);
      git(seed, 'submodule', 'add', '-q', pathToFileURL(lib).href, 'lib');
      git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'add lib');
      git(seed, 'push', '-q', 'origin', 'main');
      const fake = await fakeServers([{ key: 'SB-1', summary: 'use util', description: '@kurultay call util()' }]);
      const home = tmpProject({});
      const lines: Array<[string, string]> = [];
      let seen = '';
      const r = await new JiraWorker({
        config: configFile(home, fake.url, bare),
        home,
        onProgress: (l, k) => lines.push([l, k]),
        run: async (root) => {
          // git on Windows may check text out with CRLF
          seen = readFileSync(join(root, 'lib', 'util.c'), 'utf8').replace(/\r\n/g, '\n');
          writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; }\n');
          writeFileSync(join(root, 'lib', 'util.c'), 'int util(void) { return 2; }\n');
          return ok(['calc.c', 'lib/util.c']);
        },
      }).pass();
      assert.deepEqual(r.done.map((d) => d.status), ['merge-request']);
      assert.equal(seen, 'int util(void) { return 1; }\n', 'the submodule was there when the work started');
      assert.ok(lines.some(([l, k]) => k === 'info' && l === 'submods\tlib'));
      assert.ok(lines.some(([l, k]) => k === 'warn' && /changes inside the submodule\(s\) lib are not committed/.test(l)));
      // the main repository's change is committed, the submodule pointer is not
      assert.match(git(bare, 'show', 'kurultay/SB-1:calc.c'), /a \+ b/);
      assert.equal(git(bare, 'diff', '--name-only', 'main', 'kurultay/SB-1').trim(), 'calc.c');
      // a submodule that cannot be fetched: a warning, the work goes on
      const broken = new GitRepo(join(tmpProject({}), 'w'), {});
      await broken.sync(pathToFileURL(bare).href);
      git(broken.dir, 'checkout', '-q', 'origin/main');
      writeFileSync(join(broken.dir, '.gitmodules'), '[submodule "gone"]\n\tpath = gone\n\turl = file:///nowhere/gone.git\n');
      const sm = await broken.submodules();
      assert.deepEqual(sm.paths, ['gone']);
    } finally {
      for (const [k, v] of [['GIT_CONFIG_COUNT', prev.c], ['GIT_CONFIG_KEY_0', prev.k], ['GIT_CONFIG_VALUE_0', prev.v]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('the repository written in the issue: @kurultay{repo:<url>} – no gitlab.repo needed', async () => {
    const bare = remote();
    const url = pathToFileURL(bare).href;
    const fake = await fakeServers([
      { key: 'RP-1', summary: 'own repo', description: `Fix add. @kurultay{repo:<${url}>}` },
      { key: 'RP-2', summary: 'none', description: '@kurultay but no repository anywhere' },
    ]);
    const home = tmpProject({});
    const cfg = join(home, 'config.json');
    writeFileSync(cfg, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 't', pollSeconds: 0.05 }, gitlab: { url: fake.url, token: 'g', workDir: join(home, 'work') } }));
    const tasks: string[] = [];
    const r = await new JiraWorker({
      config: cfg,
      home,
      run: async (root, task) => {
        tasks.push(task);
        writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; }\n');
        return ok(['calc.c']);
      },
    }).pass();
    assert.deepEqual(r.done.map((d) => [d.key, d.status]), [['RP-1', 'merge-request'], ['RP-2', 'no-repo']]);
    assert.match(git(bare, 'show', 'kurultay/RP-1:calc.c'), /a \+ b/);
    assert.doesNotMatch(tasks[0], /repo:|@kurultay|\{/, 'the setting is not part of the task');
    assert.match(fake.comments('RP-2')[0], /@kurultay\{repo:<url>,target_branch:<branch>\}/);
  });

  it('the user configuration template names every value to fill in', async () => {
    const { placeholdersIn, loadConfig } = await import('../../src/config.js');
    const text = readFileSync(new URL('../../../config_template.json', import.meta.url), 'utf8');
    const left = placeholdersIn(JSON.parse(text));
    assert.deepEqual(left, ['baseUrl', 'apiKey', 'models[0]', 'models[1]', 'helper.baseUrl', 'helper.models[0]', 'jira.url', 'jira.token', 'gitlab.repo', 'gitlab.token']);
    const dir = tmpProject({ 'kurultay.config.json': text });
    assert.throws(() => loadConfig(dir), /still has values to fill in: baseUrl, apiKey, .*jira\.url.* – replace each <\.\.\.>/);
    // filled in (and the unused sections deleted): it loads
    const cfg = JSON.parse(text) as Record<string, unknown>;
    Object.assign(cfg, { baseUrl: 'http://10.0.0.5:8000/v1', apiKey: 'none', models: ['qwen3-coder'] });
    delete cfg.helper;
    delete cfg.jira;
    delete cfg.gitlab;
    writeFileSync(join(dir, 'kurultay.config.json'), JSON.stringify(cfg));
    assert.equal(loadConfig(dir).config.endpoints[0].baseUrl, 'http://10.0.0.5:8000/v1');
  });
});

describe('Jira: the merge request pipeline is followed, without waiting', () => {
  /** A fake GitLab CI: the first commit's pipeline runs, then ends as `first`; later commits pass. */
  function ci(first: { status: string; jobs?: Array<Record<string, unknown>>; trace?: string; target?: { status: string; jobs?: string[] } }) {
    const shas: string[] = [];
    const seen = new Map<string, number>();
    const handler = (method: string, url: string) => {
      const m = /\/pipelines\?sha=([0-9a-f]+)/.exec(url);
      if (m) {
        if (!shas.includes(m[1])) shas.push(m[1]);
        const n = (seen.get(m[1]) ?? 0) + 1;
        seen.set(m[1], n);
        const id = 10 + shas.indexOf(m[1]);
        const status = shas.indexOf(m[1]) === 0 ? (n === 1 ? 'running' : first.status) : 'success';
        return { code: 200, body: [{ id, status, web_url: `https://gitlab.local/team/app/-/pipelines/${id}` }] };
      }
      if (/\/pipelines\?ref=main/.test(url)) return { code: 200, body: first.target ? [{ id: 3, status: first.target.status }] : [] };
      if (/\/pipelines\/3\/jobs/.test(url)) return { code: 200, body: (first.target?.jobs ?? []).map((name, i) => ({ id: 90 + i, name })) };
      if (/\/pipelines\/10\/jobs/.test(url)) return { code: 200, body: first.jobs ?? [] };
      if (/\/jobs\/\d+\/trace/.test(url)) return { code: 200, body: first.trace ?? '' };
      return undefined;
    };
    return { handler, shas };
  }

  async function setup(first: Parameters<typeof ci>[0], gitlab: Record<string, unknown> = {}) {
    const bare = remote();
    const c = ci(first);
    const fake = await fakeServers([{ key: 'CI-1', summary: 'add() subtracts', description: '@kurultay fix add' }], c.handler);
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl-token', workDir: join(home, 'work'), ...gitlab } }));
    const tasks: string[] = [];
    const worker = new JiraWorker({
      config: cfgFile,
      home,
      run: async (root, task) => {
        tasks.push(task);
        writeFileSync(join(root, 'calc.c'), `int add(int a, int b) { return a + b; }\nint round = ${tasks.length};\n`);
        return ok(['calc.c']);
      },
    });
    const state = () => JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).issues['CI-1'];
    return { bare, fake, worker, tasks, state, c };
  }

  it('a failure caused by the change gets a fix round on the same branch; the next pipeline passes', async () => {
    const trace = '\x1b[32msection_start:1:build\r\x1b[0mRunning make\ncalc.c:1:40: error: expected \';\' before \'}\' token\nmake: *** [all] Error 1\nERROR: Job failed: exit code 1\n';
    const { worker, tasks, state, fake, bare, c } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'build', stage: 'build', failure_reason: 'script_failure' }], trace, target: { status: 'success' } });
    const p1 = await worker.pass();
    assert.equal(p1.done[0].status, 'merge-request');
    assert.equal(state().ci.round, 0);
    assert.equal(c.shas.length, 0, 'looked at from the next pass on; nothing waits');
    await worker.pass();
    assert.equal(state().ci.status, 'running');
    const p2 = await worker.pass();
    assert.equal(tasks.length, 2, 'one fix round');
    assert.match(tasks[1], /CI pipeline of the merge request failed \(pipeline #10[\s\S]*Job "build" \(stage build\)[\s\S]*expected ';' before '}' token/);
    assert.doesNotMatch(tasks[1], /\x1b|section_start/, 'colour codes and section markers are removed');
    assert.equal(p2.done[0].status, 'merge-request');
    assert.equal(state().ci.round, 1);
    assert.equal(c.shas.length, 1, 'the new commit\'s pipeline: from the next pass on');
    assert.match(git(bare, 'show', `${state().ci.sha}:calc.c`), /round = 2;/, 'the fix is pushed on the branch');
    await worker.pass();
    assert.equal(c.shas.length, 2);
    assert.equal(state().ci, undefined, 'done following');
    assert.equal(tasks.length, 2);
    const comments = fake.comments('CI-1').join('\n---\n');
    assert.match(comments, /pipeline \[#11\|https:\/\/gitlab\.local\/team\/app\/-\/pipelines\/11\] of the merge request passed/);
  });

  it('a failure of the environment is reported, the code is not changed', async () => {
    const { worker, tasks, state, fake } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'build', failure_reason: 'script_failure' }], trace: '[ERROR] Failed to execute goal on project app: Could not resolve dependencies for project com.acme:app:jar:1.0: Could not transfer artifact x from nexus\n', target: { status: 'success' } });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.equal(state().ci, undefined);
    assert.match(fake.comments('CI-1').join('\n'), /failed, but not because of the change \(outside the change: build \(Could not resolve dependencies/);
  });

  it('a runner failure (GitLab\'s own reason) is the environment too', async () => {
    const { worker, tasks, fake } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'test', failure_reason: 'runner_system_failure' }], trace: 'boom' });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.match(fake.comments('CI-1').join('\n'), /runner system failure/);
  });

  it('a job that fails on the target branch too is not the change\'s', async () => {
    const { worker, tasks, fake } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'unit-tests', failure_reason: 'script_failure' }], trace: 'Tests run: 10, Failures: 2\nBUILD FAILURE', target: { status: 'failed', jobs: ['unit-tests'] } });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.match(fake.comments('CI-1').join('\n'), /failing on main too: unit-tests/);
  });

  it('no fix rounds left: left to a person, with the log excerpt', async () => {
    const { worker, tasks, state, fake } = await setup({ status: 'failed', jobs: [{ id: 5, name: 'build', failure_reason: 'script_failure' }], trace: 'Main.java:3: error: cannot find symbol\nBUILD FAILURE' }, { pipelineFixRounds: 0 });
    for (let i = 0; i < 3; i++) await worker.pass();
    assert.equal(tasks.length, 1);
    assert.equal(state().ci, undefined);
    assert.match(fake.comments('CI-1').join('\n'), /still fails: build \(script failure\)\. A person needs to look at it\.[\s\S]*cannot find symbol/);
  });

  it('GitLab errors only skip a look; canceled and missing pipelines end the following; an interrupted fix round goes on', async () => {
    const bare = remote();
    let mode: 'error' | 'canceled' | 'none' = 'error';
    const fake = await fakeServers([{ key: 'CI-2', summary: 's', description: '@kurultay x' }], (_m, url) => {
      if (!/\/pipelines\?sha=/.test(url)) return undefined;
      if (mode === 'error') return { code: 500, body: { message: 'boom' } };
      return { code: 200, body: mode === 'canceled' ? [{ id: 20, status: 'canceled' }] : [] };
    });
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl-token', workDir: join(home, 'work') } }));
    const tasks: string[] = [];
    const worker = new JiraWorker({ config: cfgFile, home, run: async (root, task) => (tasks.push(task), writeFileSync(join(root, 'calc.c'), `int round = ${tasks.length};\n`), ok(['calc.c'])) });
    const statePath = join(home, 'jira-state.json');
    const state = () => JSON.parse(readFileSync(statePath, 'utf8')).issues['CI-2'];
    const patch = (f: (st: Record<string, unknown>) => void) => {
      const all = JSON.parse(readFileSync(statePath, 'utf8'));
      f(all.issues['CI-2']);
      writeFileSync(statePath, JSON.stringify(all));
    };
    await worker.pass();
    await worker.pass();
    assert.ok(state().ci, 'a server error keeps following');
    assert.match(readFileSync(join(home, 'jira.log'), 'utf8'), /pipeline\s+could not be read \(GitLab: HTTP 500/);
    mode = 'canceled';
    await worker.pass();
    assert.equal(state().ci, undefined);
    // no pipeline at all for a quarter of an hour: not followed
    patch((st) => (st.ci = { sha: 'abc', repo: pathToFileURL(bare).href, target: 'main', since: new Date(Date.now() - 20 * 60_000).toISOString(), round: 0 }));
    mode = 'none';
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
    assert.equal(off.c.shas.length, 0, 'GitLab is not asked');
  });
});

describe('Jira: the comments on the merge request are followed and closed', () => {
  interface Note { id: number; body: string; author: { username: string; name: string }; created_at: string; resolvable: boolean; resolved?: boolean; position?: Record<string, unknown> }
  /** A fake GitLab merge request (iid 7) with discussions: comments, replies and resolving. */
  function mrServer() {
    const g = { state: 'opened', discussions: [] as Array<{ id: string; notes: Note[] }>, next: 500, broken: false, replies: [] as Array<{ discussion: string; body: string }>, resolved: [] as string[], reads: 0 };
    const person = { username: 'oz', name: 'Ozkan' };
    const add = (body: string, o: { path?: string; line?: number; resolvable?: boolean; to?: string } = {}) => {
      const n: Note = { id: g.next++, body, author: person, created_at: new Date().toISOString(), resolvable: o.resolvable ?? true, ...(o.path ? { position: { new_path: o.path, old_path: o.path, new_line: o.line ?? null, head_sha: 'abc1234def' } } : {}) };
      const d = o.to ? g.discussions.find((x) => x.id === o.to)! : { id: `d${g.discussions.length + 1}`, notes: [] };
      if (!o.to) g.discussions.push(d);
      // a reply in a resolved thread leaves it resolved (as GitLab does)
      if (d.notes.length && d.notes.every((x) => !x.resolvable || x.resolved)) n.resolved = true;
      d.notes.push(n);
      return d.id;
    };
    const handler = (method: string, url: string, body?: unknown) => {
      const m = /\/api\/v4\/projects\/[^/]+\/merge_requests\/7(\/discussions)?(?:\/(d\d+))?(\/notes)?(?:\?(.*))?$/.exec(url.split('&per_page')[0]);
      if (!m) return undefined;
      if (g.broken) return { code: 500, body: 'down' };
      if (!m[1]) return { code: 200, body: { iid: 7, project_id: 1, state: g.state, web_url: 'https://gitlab.local/team/app/-/merge_requests/7' } };
      if (!m[2] && method === 'GET') {
        g.reads++;
        return { code: 200, body: g.discussions };
      }
      const d = g.discussions.find((x) => x.id === m[2]);
      if (!d) return { code: 404, body: {} };
      if (m[3] && method === 'POST') {
        const n: Note = { id: g.next++, body: (body as { body: string }).body, author: person, created_at: new Date().toISOString(), resolvable: d.notes[0].resolvable };
        d.notes.push(n);
        g.replies.push({ discussion: d.id, body: n.body });
        return { code: 201, body: { id: n.id } };
      }
      if (method === 'PUT' && /resolved=true/.test(m[4] ?? '')) {
        for (const n of d.notes) if (n.resolvable) n.resolved = true;
        g.resolved.push(d.id);
        return { code: 200, body: {} };
      }
      return undefined;
    };
    return { g, add, handler };
  }

  async function setup(gitlab: Record<string, unknown> = {}, act?: (root: string, task: string, n: number) => ReturnType<typeof ok> | { status: 'completed'; changedFiles: string[]; reportPath: string; noChange: string } | undefined) {
    const bare = remote();
    const mr = mrServer();
    const fake = await fakeServers([{ key: 'MR-1', summary: 'add() subtracts', description: '@kurultay fix add' }], mr.handler);
    const home = tmpProject({});
    const cfgFile = join(home, 'config.json');
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl-token', workDir: join(home, 'work'), followPipeline: false, ...gitlab } }));
    const tasks: string[] = [];
    const worker = new JiraWorker({
      config: cfgFile,
      home,
      run: async (root, task) => {
        tasks.push(task);
        const r = act?.(root, task, tasks.length);
        if (r) return r;
        writeFileSync(join(root, 'calc.c'), `int add(int a, int b) { return a + b; }\nint round = ${tasks.length};\n`);
        return ok(['calc.c']);
      },
    });
    const state = () => JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).issues['MR-1'];
    return { bare, fake, worker, tasks, state, mr };
  }

  it('an unresolved thread on a line is handed over, fixed on the same branch, answered with the commit and resolved – once', async () => {
    const { worker, tasks, state, mr, bare, fake } = await setup();
    await worker.pass();
    assert.equal(tasks.length, 1);
    assert.deepEqual(state().mrNotes, { repo: state().mrNotes.repo, iid: 7, seen: {}, mine: [] });
    await worker.pass();
    assert.equal(tasks.length, 1, 'no comment yet: no run');
    const d1 = mr.add('Bu fonksiyonun adı sum olmalı, add değil.', { path: 'calc.c', line: 1 });
    const r = await worker.pass();
    assert.equal(tasks.length, 2, 'one round for the comment');
    assert.match(tasks[1], /# Follow-up[\s\S]*Review comment on calc\.c line 1 \(line numbers as of commit abc1234d\)\nOzkan: Bu fonksiyonun adı sum olmalı, add değil\.\n\nMake the change it asks for on this branch\. If no change is needed[\s\S]*goes back to the reviewer/);
    assert.equal(r.done[0].status, 'merge-request');
    const head = git(bare, 'rev-parse', '--short=8', 'kurultay/MR-1').trim();
    assert.match(git(bare, 'show', 'kurultay/MR-1:calc.c'), /round = 2;/, 'the change is pushed on the same branch');
    assert.equal(mr.g.replies.length, 1);
    assert.equal(mr.g.replies[0].discussion, d1);
    assert.equal(mr.g.replies[0].body, `Done in ${head}: \`calc.c\`.\n\n— Kurultay`);
    assert.deepEqual(mr.g.resolved, [d1]);
    assert.equal(state().mrRound, undefined);
    assert.ok(state().mrNotes.mine.length === 1, 'its own reply is remembered');
    assert.match(fake.comments('MR-1').join('\n'), /merge request[^\n]*\nDone on request: Review comment on calc\.c line 1 /);
    // its own reply is not read as a request; nothing new: no run
    await worker.pass();
    await worker.pass();
    assert.equal(tasks.length, 2);
  });

  it('a reply after Kurultay – in a resolved thread too – hands it over again; "no change" is answered and left open, and Jira hears nothing', async () => {
    const { worker, tasks, mr, fake } = await setup({}, (_root, _task, n) => (n === 3 ? { status: 'completed', changedFiles: [], reportPath: '', noChange: 'add() zaten a + b döndürüyor; isim değişikliği çağıranları bozar.' } : undefined));
    await worker.pass();
    const d1 = mr.add('a - b olmamalı', { path: 'calc.c', line: 1 });
    await worker.pass();
    assert.deepEqual(mr.g.resolved, [d1]);
    const jiraBefore = fake.comments('MR-1').length;
    mr.add('İsmini de sum yap lütfen', { to: d1 });
    await worker.pass();
    assert.equal(tasks.length, 3, 'the reply in the resolved thread is a new request');
    assert.match(tasks[2], /Ozkan: a - b olmamalı[\s\S]*Kurultay: Done in [0-9a-f]+[\s\S]*Ozkan: İsmini de sum yap lütfen/, 'the whole thread, Kurultay\'s part named');
    assert.equal(mr.g.replies.length, 2);
    assert.equal(mr.g.replies[1].body, 'No change was made: add() zaten a + b döndürüyor; isim değişikliği çağıranları bozar.\n\n— Kurultay');
    assert.deepEqual(mr.g.resolved, [d1], 'not resolved again for "no change"');
    assert.equal(fake.comments('MR-1').length, jiraBefore, 'the answer is on the merge request, not on the issue');
    await worker.pass();
    assert.equal(tasks.length, 3);
  });

  it('a plain comment is taken only with the mention; several comments go in one round, each answered', async () => {
    const { worker, tasks, mr } = await setup();
    await worker.pass();
    mr.add('Güzel olmuş', { resolvable: false });
    await worker.pass();
    assert.equal(tasks.length, 1, 'a plain comment without the mention is not a request');
    const general = mr.add('@kurultay bir de birim testi ekle', { resolvable: false });
    const line = mr.add('Burada taşma olabilir', { path: 'calc.c', line: 1 });
    await worker.pass();
    assert.equal(tasks.length, 2, 'one round for both');
    assert.match(tasks[1], /Review comment on the merge request\nOzkan: bir de birim testi ekle\n/);
    assert.doesNotMatch(tasks[1], /Güzel olmuş|@kurultay/);
    assert.match(tasks[1], /Review comment on calc\.c line 1 /);
    assert.deepEqual(mr.g.replies.map((x) => x.discussion).sort(), [general, line].sort());
    assert.deepEqual(mr.g.resolved, [line], 'the single comment cannot be resolved; the thread is');
  });

  it('a merged merge request is no longer followed; GitLab errors only skip a look; a failed round is answered and not repeated', async () => {
    const { worker, tasks, mr, state } = await setup({}, (_root, _task, n) => {
      if (n === 2) throw new Error('the agent crashed');
      return undefined;
    });
    await worker.pass();
    mr.g.broken = true;
    mr.add('Değişken adını düzelt', { path: 'calc.c', line: 1 });
    await worker.pass();
    assert.equal(tasks.length, 1, 'GitLab down: nothing is started');
    assert.ok(state().mrNotes, 'still followed');
    mr.g.broken = false;
    await worker.pass();
    assert.equal(tasks.length, 2);
    assert.match(mr.g.replies[0].body, /^Kurultay could not finish this: the agent crashed\. Reply here to hand it over again\./);
    assert.deepEqual(mr.g.resolved, []);
    await worker.pass();
    assert.equal(tasks.length, 2, 'not started again on every look');
    mr.g.state = 'merged';
    const reads = mr.g.reads;
    await worker.pass();
    assert.equal(state().mrNotes, undefined, 'merged: done following');
    mr.add('Merge sonrası yorum', { path: 'calc.c', line: 1 });
    await worker.pass();
    assert.equal(mr.g.reads, reads, 'its discussions are not read any more');
    assert.equal(tasks.length, 2);
  });

  it('off, or without a token: the merge request\'s comments are not read', async () => {
    for (const gitlab of [{ followMrComments: false }]) {
      const { worker, tasks, mr, state } = await setup(gitlab);
      await worker.pass();
      mr.add('Bunu düzelt', { path: 'calc.c', line: 1 });
      await worker.pass();
      assert.equal(tasks.length, 1);
      assert.equal(mr.g.reads, 0);
      assert.equal(state().mrNotes, undefined);
    }
  });
});

describe('Jira: the agent\'s own commits', () => {
  it('are kept on the branch; a header that is not Conventional Commits is renamed, one that is stays; nothing left: no commit of Kurultay', async () => {
    const bare = remote();
    const fake = await fakeServers([{ key: 'CC-1', summary: 'add() subtracts', description: '@kurultay fix add' }]);
    const home = tmpProject({});
    const cfgFile = configFile(home, fake.url, bare);
    const worker = new JiraWorker({
      config: cfgFile,
      home,
      run: async (root) => {
        const commit = (msg: string) => git(root, '-c', 'user.name=agent', '-c', 'user.email=agent@x', 'commit', '-qam', msg);
        writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; }\n');
        commit('CC-1: add returned a-b');
        writeFileSync(join(root, 'calc.c'), 'int add(int a, int b) { return a + b; } /* fixed */\n');
        commit('fix: note the fix');
        return ok(['calc.c']);
      },
    });
    const r = await worker.pass();
    assert.equal(r.done[0].status, 'merge-request');
    const log = git(bare, 'log', '--format=%s|%an', 'main..kurultay/CC-1').trim().split('\n');
    assert.deepEqual(log, ['fix: note the fix|agent', 'feat: add returned a-b|agent'], 'two commits of the agent, no third one; the first renamed (the type of the work: feat, as Kurultay names this issue)');
    assert.match(git(bare, 'log', '-1', '--format=%B', 'kurultay/CC-1~1'), /^feat: add returned a-b\n\nRefs: CC-1\s*$/);
    assert.match(git(bare, 'show', 'kurultay/CC-1:calc.c'), /fixed/);
  });
});

describe('Jira: a Turkish (Windows-1254) file the agent writes back as UTF-8', () => {
  it('is committed in its own encoding, with its letters', async () => {
    const { encodeText } = await import('../../src/util/encoding.js');
    const cp = (t: string) => encodeText(t, 'windows-1254');
    const base = tmpProject({}, { prefix: 'k-jira-cp-' });
    const bare = join(base, 'app.git');
    mkdirSync(bare);
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    const seed = join(base, 'seed');
    mkdirSync(seed);
    git(seed, 'init', '-q', '-b', 'main');
    const text = '// Ödenecek tutar: ışık\r\nint oran = 1000;\r\n';
    writeFileSync(join(seed, 'Fatura.java'), cp(text));
    git(seed, 'add', '.');
    git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', 'commit', '-qm', 'init');
    git(seed, 'push', '-q', bare, 'main');
    const fake = await fakeServers([{ key: 'TR-1', summary: 'Oran yanlış', description: '@kurultay oranı düzelt' }]);
    const home = tmpProject({});
    const worker = new JiraWorker({
      config: configFile(home, fake.url, bare),
      home,
      run: async (root) => {
        const t = readFileSync(join(root, 'Fatura.java'), 'utf8');
        writeFileSync(join(root, 'Fatura.java'), t.replace('1000', '100'), 'utf8');
        return ok(['Fatura.java']);
      },
    });
    const r = await worker.pass();
    assert.equal(r.done[0].status, 'merge-request');
    const branch = git(bare, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/kurultay/').trim();
    const committed = execFileSync('git', ['cat-file', 'blob', `${branch}:Fatura.java`], { cwd: bare });
    // its letters in Windows-1254 (the line ends are git's to choose: core.autocrlf on a Windows machine stores LF)
    const { decodeText } = await import('../../src/util/encoding.js');
    const d = decodeText(committed);
    assert.equal(d.encoding, 'windows-1254');
    assert.equal(d.text.replace(/\r/g, ''), text.replace('1000', '100').replace(/\r/g, ''));
  });
});

