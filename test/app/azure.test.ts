import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AzureCi, AzureDevOps, AzureError, azureBase, azureRepoOf, buildStatus, openPullRequest } from '../../src/integrations/azure.js';
import { ciApi } from '../../src/integrations/git-host.js';
import { CiUnavailable } from '../../src/integrations/gitlab-ci.js';
import { GitError, type GitRepo } from '../../src/integrations/gitlab.js';

/**
 * Azure DevOps (Server 2022 and Services), every path of Kurultay's client: repository addresses of every form, a
 * server that is not set up or does not take the token (401, a sign-in page, 403), answers with parts missing (an
 * older server, an empty project), pull requests and their threads of every kind, a change read file by file (added,
 * deleted, renamed, binary, a folder, gone), builds and their timelines (stages, classic builds, no log), opening a
 * pull request that is already there. The server is a stand-in answering by route; what comes back is checked whole.
 */

const COLL = 'https://tfs.local/tfs/DefaultCollection';
type Route = [RegExp, (url: URL, init: RequestInit) => Response | Promise<Response>];
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
const text = (t: string, status = 200, ctype = 'text/plain') => new Response(t, { status, headers: { 'content-type': ctype } });
/** a stand-in server: the first route whose pattern matches the path and query answers; every request is kept */
function server(routes: Route[]) {
  const seen: Array<{ method: string; url: string; body?: unknown; auth?: string }> = [];
  const fetchFn = (async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    seen.push({ method: init.method ?? 'GET', url: url.toString(), ...(init.body ? { body: JSON.parse(String(init.body)) } : {}), auth: (init.headers as Record<string, string>)?.authorization });
    const at = `${url.pathname}${url.search}`;
    for (const [re, f] of routes) if (re.test(at)) return f(url, init);
    return json({ message: `no route for ${at}` }, 404);
  }) as typeof fetch;
  return { fetchFn, seen };
}
const api = (routes: Route[]) => {
  const s = server(routes);
  return { az: new AzureDevOps({ url: COLL, token: 'pat' }, s.fetchFn, 5_000), seen: s.seen };
};

describe('Azure DevOps: repository addresses and the settings', () => {
  it('every form of address: https with and without the collection set, a repository named as its project, .git, encoded names, ssh with a port, the v3 ssh of dev.azure.com', () => {
    assert.deepEqual(azureRepoOf('https://tfs.local/tfs/DefaultCollection/Team%20A/_git/App.git'), { collection: COLL, project: 'Team A', repo: 'App' });
    assert.deepEqual(azureRepoOf('https://tfs.local/tfs/DefaultCollection/Team/_git/App', `${COLL}/`), { collection: COLL, project: 'Team', repo: 'App' });
    // a repository named as its project may leave the project out (only when the collection is known)
    assert.deepEqual(azureRepoOf('https://tfs.local/tfs/DefaultCollection/_git/Solo', COLL), { collection: COLL, project: 'Solo', repo: 'Solo' });
    assert.deepEqual(azureRepoOf('ssh://tfs.local:22/tfs/DefaultCollection/Team/_git/App'), { collection: 'https://tfs.local/tfs/DefaultCollection', project: 'Team', repo: 'App' });
    assert.deepEqual(azureRepoOf('git@ssh.dev.azure.com:v3/org/Proj/Repo'), { collection: 'https://dev.azure.com/org', project: 'Proj', repo: 'Repo' });
    assert.deepEqual(azureRepoOf('git@ssh.dev.azure.com:v3/org/Proj/Repo', 'https://dev.azure.com/org/'), { collection: 'https://dev.azure.com/org', project: 'Proj', repo: 'Repo' });
    // the older addresses of the services, and a name of the person's SSH settings
    for (const url of ['https://org.visualstudio.com/Proj/_git/Repo', 'https://org.visualstudio.com/DefaultCollection/Proj/_git/Repo', 'org@vs-ssh.visualstudio.com:v3/org/Proj/Repo', 'work:v3/org/Proj/Repo']) {
      for (const set of [undefined, 'https://dev.azure.com/org', 'https://org.visualstudio.com']) assert.deepEqual(azureRepoOf(url, set), { collection: set ?? 'https://dev.azure.com/org', project: 'Proj', repo: 'Repo' }, `${url} ${set}`);
    }
    assert.deepEqual(azureRepoOf('https://dev.azure.com/org/_git/Solo'), { collection: 'https://dev.azure.com/org', project: 'Solo', repo: 'Solo' });
    // a name that is not valid percent-encoding is kept as it is
    assert.equal(azureRepoOf('https://tfs.local/tfs/C/P/_git/100%-done').repo, '100%-done');
  });

  it('a repository of another organization or collection is refused: a project of the same name is there, too; the public address of the server is the same one', () => {
    for (const [url, set] of [
      ['https://dev.azure.com/other/Proj/_git/Repo', 'https://dev.azure.com/org'],
      ['https://other.visualstudio.com/Proj/_git/Repo', 'https://dev.azure.com/org'],
      ['git@ssh.dev.azure.com:v3/other/Proj/Repo', 'https://org.visualstudio.com'],
      ['https://tfs.local/tfs/Archive/Team/_git/App', COLL],
      ['https://github.com/team/_git/app', COLL],
    ] as const) assert.throws(() => azureRepoOf(url, set), (e: unknown) => e instanceof AzureError && e.message.endsWith(`/${url.split('/').at(-1)} is not in ${set}, the collection of Settings › Git › Azure DevOps`), url);
    assert.throws(() => azureRepoOf('https://me:s3cret@tfs.local/tfs/Archive/Team/_git/App', COLL), (e: Error) => !e.message.includes('s3cret'));
    assert.deepEqual(azureRepoOf('https://ado.corp/DefaultCollection/Team/_git/App', COLL), { collection: COLL, project: 'Team', repo: 'App' });
  });

  it('addresses that are not a repository of Azure DevOps say why; the collection of the settings: its address, else the one of its repository, else none', () => {
    assert.throws(() => azureRepoOf('https://tfs.local/tfs/DefaultCollection/Team/App'), /no \/_git\/ in it/);
    assert.throws(() => azureRepoOf('https://tfs.local/_git/App'), /the collection of https:\/\/tfs\.local\/_git\/App is not known – enter the collection address/);
    assert.throws(() => azureRepoOf('not an address'), /not an Azure DevOps repository address: not an address/);
    assert.equal(azureBase({ url: `${COLL}//` }), COLL);
    assert.equal(azureBase({ repo: `${COLL}/Team/_git/App` }), COLL);
    assert.equal(azureBase({ repo: 'https://tfs.local/_git/App' }), undefined, 'a repository address that names no collection');
    assert.equal(azureBase({}), undefined);
  });

  it('not set up: no address, or an address and no token – each says what to enter', () => {
    assert.throws(() => new AzureDevOps({}), /its collection address is missing – enter it in Settings › Git › Azure DevOps/);
    assert.throws(() => new AzureDevOps({ url: COLL }), /the address is known \(https:\/\/tfs\.local\/tfs\/DefaultCollection\) but the access token is missing/);
  });
});

describe('Azure DevOps: how the server answers', () => {
  it('the token is sent as Basic with no user name, api-version on every call (not twice), an absolute address as it is', async () => {
    const { az, seen } = api([[/./, () => json({ value: [] })]]);
    await az.request('/_apis/projects?$top=1');
    await az.request('/_apis/x?api-version=6.0');
    await az.request('https://other.local/_apis/y');
    assert.equal(seen[0].auth, `Basic ${Buffer.from(':pat').toString('base64')}`);
    assert.deepEqual(seen.map((s) => s.url), [`${COLL}/_apis/projects?$top=1&api-version=7.0`, `${COLL}/_apis/x?api-version=6.0`, 'https://other.local/_apis/y?api-version=7.0']);
  });

  it('a token it does not take (401, or a sign-in page with 203 or 200); one that may not do this (403, with the server\'s words); any other failure with its status', async () => {
    for (const [r, re, status] of [
      [json({}, 401), /did not accept the token \(HTTP 401\)/, 401],
      [text('<html>sign in</html>', 203, 'text/html; charset=utf-8'), /did not accept the token/, 401],
      [text('<html>sign in</html>', 200, 'text/html; charset=utf-8'), /did not accept the token/, 401],
      [json({ $id: '1', innerException: null, message: 'TF401027: You need the Git \'PullRequestContribute\' permission.', typeName: 'x' }, 403), /it needs Code \(read & write\) – TF401027: You need the Git 'PullRequestContribute' permission\.$/, 403],
      [text('TF400813: not authorized', 403), /the token may not do this \(HTTP 403 for \/_apis\/thing\) – it needs Code \(read & write\) – TF400813: not authorized/, 403],
      [text('', 403), /HTTP 403 for \/_apis\/thing\) – it needs Code \(read & write\)$/, 403],
      [text('boom', 500), /^Azure DevOps: HTTP 500 for \/_apis\/thing – boom$/, 500],
      [text('', 404), /^Azure DevOps: HTTP 404 for \/_apis\/thing$/, 404],
    ] as const) {
      const { az } = api([[/./, () => r.clone()]]);
      const e = await az.request('/_apis/thing?x=1').then(() => undefined, (x: unknown) => x as AzureError);
      assert.ok(e instanceof AzureError, String(e));
      assert.match(e.message, re);
      assert.equal(e.status, status);
    }
  });

  it('a 203 that is not a page (an answer of an older server) is an answer', async () => {
    const { az } = api([[/./, () => json({ value: [{ name: 'P' }] }, 203)]]);
    assert.equal((await az.request('/_apis/projects')).status, 203);
  });
});

describe('Azure DevOps: what it reads, with parts missing', () => {
  it('repositories: the ones with no name, no address or switched off are left out; no default branch is no default; a word looks in project and name', async () => {
    const { az } = api([[/\/_apis\/git\/repositories/, () => json({ value: [
      { name: 'App', project: { name: 'Team' }, remoteUrl: `${COLL}/Team/_git/App`, defaultBranch: 'refs/heads/main' },
      { name: 'Lib', remoteUrl: `${COLL}/X/_git/Lib` },
      { name: 'Old', project: { name: 'Team' }, remoteUrl: 'u', isDisabled: true },
      { project: { name: 'Team' }, remoteUrl: 'u' },
      { name: 'NoUrl' },
    ] })]]);
    assert.deepEqual(await az.repos(), [{ path: '/Lib', url: `${COLL}/X/_git/Lib` }, { path: 'Team/App', url: `${COLL}/Team/_git/App`, defaultBranch: 'main' }]);
    assert.deepEqual((await az.repos('  TEAM ')).map((r) => r.path), ['Team/App']);
    const empty = api([[/./, () => json({})]]).az;
    assert.deepEqual(await empty.repos(), [], 'an answer without a list');
  });

  it('who the token is: its account and name; an answer without them is no one (not a crash)', async () => {
    const { az, seen } = api([[/connectionData/, () => json({ authenticatedUser: { providerDisplayName: 'Özkan E', properties: { Account: { $value: 'DOMAIN\\oz' } } } })]]);
    assert.deepEqual(await az.me(), { username: 'DOMAIN\\oz', name: 'Özkan E' });
    // a preview resource: asked with the preview version (a released one is refused by the server)
    assert.match(seen.at(-1)!.url, /\/_apis\/connectionData\?api-version=7\.0-preview$/);
    const none = api([[/connectionData/, () => json({})]]).az;
    assert.deepEqual(await none.me(), { username: '', name: '' });
    const noName = api([[/connectionData/, () => json({ authenticatedUser: { properties: { Account: { $value: 'u1' } } } })]]).az;
    assert.deepEqual(await noName.me(), { username: 'u1', name: 'u1' });
    // the server gives the account without its domain, a pull request's people with it: their id is what is the same
    const id = api([[/connectionData/, () => json({ authenticatedUser: { id: 'g-1', providerDisplayName: 'Özkan E', properties: { Account: { $value: 'oz' } } } })]]).az;
    assert.deepEqual(await id.me(), { username: 'oz', name: 'Özkan E', id: 'g-1' });
  });

  it('the open pull requests of every project: newest first (the same date: the higher number), a project with no name skipped, 500 of one project means more; how many comments each has is not in it (no thread is read for the list)', async () => {
    const pr = (id: number, date?: string, repo = 'r1') => ({ pullRequestId: id, ...(date ? { creationDate: date } : {}), repository: { id: repo, name: 'App', project: { name: 'Team' } } });
    const many = Array.from({ length: 500 }, (_, i) => pr(1000 + i, '2026-01-01'));
    const { az, seen } = api([
      [/\/_apis\/projects/, () => json({ value: [{ name: 'Team' }, {}, { name: 'Big' }] })],
      [/^\/tfs\/DefaultCollection\/Team\/_apis\/git\/pullrequests/, () => json({ value: [pr(1, '2026-02-01'), pr(2, '2026-03-01'), pr(3, '2026-03-01'), { pullRequestId: 4 }] })],
      [/^\/tfs\/DefaultCollection\/Big\/_apis\/git\/pullrequests/, () => json({ value: many })],
    ]);
    const r = await az.open();
    assert.equal(r.more, true);
    assert.deepEqual(r.items.slice(0, 4).map((i) => i.iid), [3, 2, 1, 1499], 'newest first, the higher number first on the same date');
    assert.equal(r.items.at(-1)!.iid, 4, 'no date: last');
    assert.equal(r.items.find((i) => i.iid === 3)!.userNotes, undefined, 'not said: not "0"');
    assert.equal(seen.length, 3, 'the projects and one list of each');
    const bare = r.items.find((i) => i.iid === 4)!;
    assert.deepEqual([bare.id, bare.project, bare.title, bare.sourceBranch, bare.createdAt, bare.sha, bare.draft, bare.reviewers, bare.labels, bare.author], ['!4', '/', '', '', '', '', false, [], [], { username: '', name: '' }]);
  });

  it('one project of many that the server fails for is asked once more, then left out and said so; one this user may not see is left out silently; the server in trouble at every one, or a token it does not take: the error', async () => {
    const pr = (id: number) => ({ pullRequestId: id, creationDate: '2026-01-01', repository: { id: 'r1', name: 'App', project: { name: 'Team' } } });
    const of = (states: Record<string, number>) => {
      const asked: Record<string, number> = {};
      const { az } = api([
        [/\/_apis\/projects/, () => json({ value: Object.keys(states).map((name) => ({ name })) })],
        [/_apis\/git\/pullrequests/, (u) => {
          const name = u.pathname.split('/')[3]!;
          asked[name] = (asked[name] ?? 0) + 1;
          return states[name] ? json({ message: 'TF400898: An Internal Error Occurred.' }, states[name]) : json({ value: [pr(name.charCodeAt(0))] });
        }],
      ]);
      return { az, asked };
    };
    const one = of({ A: 0, B: 500, C: 0, D: 403, E: 404 });
    const r = await one.az.open();
    assert.deepEqual(r.items.map((i) => i.iid), [67, 65]);
    assert.equal(r.more, true);
    assert.match(r.missing!, /^1 project could not be read – Azure DevOps: HTTP 500 for \/B\/_apis\/git\/pullrequests/);
    assert.deepEqual(one.asked, { A: 1, B: 2, C: 1, D: 1, E: 1 });
    const hidden = await of({ A: 0, D: 403 }).az.open();
    assert.deepEqual([hidden.items.length, hidden.more, hidden.missing], [1, false, undefined]);
    await assert.rejects(of({ A: 500, B: 500 }).az.open(), /HTTP 500/);
    await assert.rejects(of({ A: 0, B: 401 }).az.open(), /did not accept the token/);
  });

  it('a collection of more projects than one answer holds: the rest is asked for with the token the server gives', async () => {
    const all = Array.from({ length: 1203 }, (_, i) => `P${i}`);
    const { az, seen } = api([
      [/\/_apis\/projects/, (u) => {
        const from = Number(u.searchParams.get('continuationToken') ?? 0);
        const top = Number(u.searchParams.get('$top'));
        return json({ value: all.slice(from, from + top).map((name) => ({ name })) }, 200, from + top < all.length ? { 'x-ms-continuationtoken': String(from + top) } : {});
      }],
      [/\/P1202\/_apis\/git\/pullrequests/, () => json({ value: [{ pullRequestId: 9, repository: { id: 'r1', name: 'App', project: { name: 'P1202' } } }] })],
      [/_apis\/git\/pullrequests/, () => json({ value: [] })],
    ]);
    assert.deepEqual((await az.open()).items.map((i) => i.iid), [9]);
    assert.equal(seen.filter((s) => s.url.includes('/_apis/projects')).length, 3);
  });

  it('one pull request: its fields as GitLab\'s words (active, completed, abandoned, and one Azure adds later as it is), its head as diff refs – none without a head', async () => {
    const raw = { pullRequestId: 7, repository: { id: 'r1', name: 'App', project: { name: 'Team' } }, title: 'T', description: 'D', createdBy: { displayName: 'Ali', uniqueName: 'ali' }, creationDate: 'c', sourceRefName: 'refs/heads/feature/x', targetRefName: 'refs/heads/main', lastMergeSourceCommit: { commitId: 'h' }, lastMergeTargetCommit: { commitId: 't' }, isDraft: true, reviewers: [{ uniqueName: 'b' }, {}], labels: [{ name: 'l1' }, {}] };
    for (const [status, state] of [['active', 'opened'], ['completed', 'merged'], ['abandoned', 'closed'], ['notSet', 'notSet']] as const) {
      const { az } = api([[/pullrequests\/7/, () => json({ ...raw, status })]]);
      const d = await az.detail('r1', 7);
      assert.equal(d.state, state);
      assert.deepEqual([d.sourceBranch, d.targetBranch, d.draft, d.reviewers, d.labels, d.author, d.diffRefs], ['feature/x', 'main', true, ['b'], ['l1'], { username: 'ali', name: 'Ali' }, { base_sha: '', start_sha: 't', head_sha: 'h' }]);
      assert.equal(d.webUrl, `${COLL}/Team/_git/App/pullrequest/7`);
    }
    const { az } = api([[/pullrequests\/8/, () => json({ pullRequestId: 8, repository: { id: 'r1' } })]]);
    const d = await az.detail('r1', 8);
    assert.equal(d.diffRefs, undefined);
    assert.equal(d.state, undefined, 'no status: none said');
  });

  it('a repository named Project/Repository is looked up once (by its id); one with no id, or not there, says so – and is looked up again next time', async () => {
    let n = 0;
    let found = false;
    const { az } = api([[/\/Team\/_apis\/git\/repositories\/App/, () => (n++, found ? json({ id: 'r9' }) : json({}))], [/pullrequests\/1/, () => json({ pullRequestId: 1, repository: { id: 'r9' } })]]);
    await assert.rejects(az.detail('Team/App', 1), /Azure DevOps gave no id for the repository Team\/App/);
    found = true;
    await az.detail('Team/App', 1);
    await az.detail('Team/App', 1);
    assert.equal(n, 2, 'a failed look-up is not kept; a found one is');
    assert.equal(await az.rid(42), '42', 'an id is an id');
  });
});

describe('Azure DevOps: the change of a pull request, file by file', () => {
  const its = (list: unknown[]) => [/\/iterations(\?|$)/, () => json({ value: list })] as Route;
  const item = (files: Record<string, string | null | number>) => [/\/items\?/, (u: URL) => {
    const key = `${u.searchParams.get('path')}@${u.searchParams.get('versionDescriptor.version')}`;
    const v = files[key];
    if (v === undefined) return json({}, 404);
    if (typeof v === 'number') return json({ message: 'fail' }, v);
    return json(v === null ? {} : { content: v });
  }] as Route;

  it('added, deleted, changed and renamed files; a folder, a submodule (not a blob), a binary file, a file in neither commit – each as it should be, the paths without their leading slash, sorted', async () => {
    const { az } = api([
      its([{ id: 2, sourceRefCommit: { commitId: 'h2' }, commonRefCommit: { commitId: 'b' } }, { id: 1, sourceRefCommit: { commitId: 'h1' }, targetRefCommit: { commitId: 't' } }]),
      [/iterations\/2\/changes/, () => json({ changeEntries: [
        { changeType: 'add', item: { path: '/new.txt' } },
        { changeType: 'delete', item: { path: '/gone.txt' } },
        { changeType: 'edit', item: { path: '/src/a.c' } },
        { changeType: 'rename, edit', item: { path: '/b2.c' }, originalPath: '/b1.c' },
        { changeType: 'add', item: { path: '/dir', isFolder: true } },
        { changeType: 'add', item: { path: '/sub', gitObjectType: 'commit' } },
        { changeType: 'edit', item: { path: '/img.png' } },
        { changeType: 'edit', item: { path: '/ghost.txt' } },
        { changeType: 1, item: {} },
      ] })],
      item({ '/new.txt@h2': 'n\n', '/gone.txt@b': 'old\n', '/src/a.c@b': 'int a;\n', '/src/a.c@h2': 'int a = 1;\n', '/b1.c@b': 'x\n', '/b2.c@h2': 'x\ny\n', '/img.png@b': 'P\0NG', '/img.png@h2': 'P\0NG2' }),
    ]);
    const d = await az.diffs('r1', 5);
    assert.deepEqual(d.map((f) => [f.path, f.oldPath]), [['b2.c', 'b1.c'], ['gone.txt', 'gone.txt'], ['new.txt', 'new.txt'], ['src/a.c', 'src/a.c']]);
    const by = new Map(d.map((f) => [f.path, f.diff]));
    assert.match(by.get('new.txt')!, /^@@ -0,0 \+1(,1)? @@\n\+n/);
    assert.match(by.get('gone.txt')!, /^@@ -1(,1)? \+0,0 @@\n-old/);
    assert.match(by.get('src/a.c')!, /-int a;\n\+int a = 1;/);
    assert.match(by.get('b2.c')!, /\+y/);
    assert.ok(!d.some((f) => /^(---|\+\+\+) /m.test(f.diff.split('\n').slice(0, 2).join('\n'))), 'no file heads');
  });

  it('the change as it was at an earlier head: that iteration (from where the branches met, else the target); a head of no iteration, no iterations, an iteration without a head or base: nothing', async () => {
    const base = (list: unknown[]) => api([its(list), [/iterations\/1\/changes/, () => json({ changeEntries: [{ changeType: 'edit', item: { path: '/a' } }] })], item({ '/a@t': '1\n', '/a@h1': '2\n' })]).az;
    const list = [{ id: 1, sourceRefCommit: { commitId: 'h1' }, targetRefCommit: { commitId: 't' } }, { id: 2, sourceRefCommit: { commitId: 'h2' }, commonRefCommit: { commitId: 'b' } }];
    assert.equal((await base(list).diffs('r1', 5, 'h1')).length, 1, 'the target as base when where they met is not given');
    assert.deepEqual(await base(list).diffs('r1', 5, 'nope'), []);
    assert.deepEqual(await base([]).diffs('r1', 5), []);
    assert.deepEqual(await base([{ id: 1, sourceRefCommit: { commitId: 'h1' } }]).diffs('r1', 5), [], 'no base');
    assert.deepEqual(await base([{ id: 1, targetRefCommit: { commitId: 't' } }]).diffs('r1', 5), [], 'no head');
    const noEntries = api([its(list), [/changes/, () => json({})]]).az;
    assert.deepEqual(await noEntries.diffs('r1', 5), []);
  });

  it('only the files asked for are read (the comments of a pull request with hundreds of files show a few of them); a renamed one by either name', async () => {
    const { az, seen } = api([
      its([{ id: 1, sourceRefCommit: { commitId: 'h' }, commonRefCommit: { commitId: 'b' } }]),
      [/iterations\/1\/changes/, () => json({ changeEntries: [{ changeType: 'edit', item: { path: '/a' } }, { changeType: 'edit', item: { path: '/b' } }, { changeType: 'rename, edit', item: { path: '/new' }, originalPath: '/old' }] })],
      item({ '/a@b': '1\n', '/a@h': '2\n', '/b@b': '1\n', '/b@h': '2\n', '/old@b': '1\n', '/new@h': '2\n' }),
    ]);
    assert.deepEqual((await az.diffs('r1', 5, undefined, undefined, ['b', 'old'])).map((f) => f.path), ['b', 'new']);
    assert.equal(seen.filter((s) => s.url.includes('/items?')).length, 4, 'both sides of the two');
    assert.deepEqual(await az.diffs('r1', 5, undefined, undefined, ['elsewhere']), []);
  });

  it('a file the server cannot give (not a 404): the error goes up – the change is not shown half', async () => {
    const { az } = api([its([{ id: 1, sourceRefCommit: { commitId: 'h' }, commonRefCommit: { commitId: 'b' } }]), [/changes/, () => json({ changeEntries: [{ changeType: 'edit', item: { path: '/a' } }] })], item({ '/a@b': 500, '/a@h': 'x' })]);
    await assert.rejects(az.diffs('r1', 1), /HTTP 500/);
  });

  it('at most 300 files are read', async () => {
    const entries = Array.from({ length: 320 }, (_, i) => ({ changeType: 'add', item: { path: `/f${String(i).padStart(3, '0')}` } }));
    const { az, seen } = api([its([{ id: 1, sourceRefCommit: { commitId: 'h' }, commonRefCommit: { commitId: 'b' } }]), [/changes/, () => json({ changeEntries: entries })], [/items/, () => json({ content: 'x' })]]);
    assert.equal((await az.diffs('r1', 1)).length, 300);
    assert.equal(seen.filter((s) => s.url.includes('/items?')).length, 300);
  });
});

describe('Azure DevOps: threads – read, written, answered, resolved', () => {
  it('what people said: deleted threads and threads with only system notes left out; replies in order; a file thread with its lines and the head it was made on; every status Azure has (resolved or not, or no status at all)', async () => {
    const thread = (id: number, extra: Record<string, unknown> = {}) => ({ id, comments: [{ id: 2, content: 'second', author: { uniqueName: 'b' }, publishedDate: 'd2' }, { id: 1, content: 'first', author: { displayName: 'A' } }], ...extra });
    const { az } = api([
      [/\/threads/, () => json({ value: [
        thread(9, { status: 'fixed' }),
        thread(3, { status: 'active', threadContext: { filePath: '/src/a.c', rightFileStart: { line: 4 }, leftFileStart: { line: 3 } }, pullRequestThreadContext: { iterationContext: { secondComparingIteration: 2 } } }),
        thread(4, { status: 2 }),
        thread(5, { status: 'unknown' }),
        thread(6, { status: 0 }),
        thread(7),
        thread(8, { status: 'byDesign', threadContext: { filePath: '/x' }, pullRequestThreadContext: { iterationContext: { secondComparingIteration: 9 } } }),
        { id: 10, isDeleted: true, comments: [{ id: 1, content: 'x' }] },
        { id: 11, comments: [{ id: 1, content: 'merged', commentType: 'system' }] },
        { id: 12, status: 'closed', comments: [{ id: 1, content: '' }] },
      ] })],
      [/repositories\/r1(\?|$)/, () => json({ name: 'App', project: { name: 'Team' } })],
      [/iterations/, () => json({ value: [{ id: 2, sourceRefCommit: { commitId: 'h2' } }] })],
    ]);
    const d = await az.discussions('r1', 5);
    assert.deepEqual(d.map((x) => x.id), ['3', '4', '5', '6', '7', '8', '9'], 'in thread order, empty ones left out');
    const by = new Map(d.map((x) => [x.id, x]));
    assert.deepEqual(by.get('3')!.notes.map((n) => [n.id, n.body, n.author]), [[3001, 'first', { username: '', name: 'A' }], [3002, 'second', { username: 'b', name: 'b' }]]);
    assert.deepEqual([by.get('3')!.path, by.get('3')!.line, by.get('3')!.oldLine, by.get('3')!.sha], ['src/a.c', 4, 3, 'h2']);
    assert.equal(by.get('8')!.sha, undefined, 'an iteration that is not there: no head');
    assert.equal(by.get('3')!.url, `${COLL}/Team/_git/App/pullrequest/5?discussionId=3`);
    assert.deepEqual(['3', '4', '5', '6', '7', '8', '9'].map((k) => [by.get(k)!.resolvable, by.get(k)!.resolved]), [[true, false], [true, true], [false, false], [false, false], [false, false], [true, true], [true, true]]);
  });

  it('a thread on several lines: its last line and where it begins (one that ends before the first character of a line ends on the line before); "Won\'t fix" and "By design" are an answer, not a fix; who is mentioned by name (the server writes their id)', async () => {
    const mert = '7D8BC9A0-1111-2222-3333-444455556666';
    const on = (id: number, status: unknown, right?: [number, number, number, number], left?: [number, number, number, number]) => {
      const span = (s: [number, number, number, number] | undefined, side: string) => (s ? { [`${side}FileStart`]: { line: s[0], offset: s[1] }, [`${side}FileEnd`]: { line: s[2], offset: s[3] } } : {});
      return { id, status, threadContext: { filePath: '/a.py', ...span(right, 'right'), ...span(left, 'left') }, comments: [{ id: 1, content: id === 1 ? `@<${mert.toLowerCase()}> see this, @<00000000-0000-0000-0000-000000000000>` : 'x', author: { id: 'u', displayName: 'Ali' } }], ...(id === 1 ? { identities: { 1: { id: mert, displayName: 'Mert K' } } } : {}) };
    };
    const { az } = api([[/\/threads/, () => json({ value: [on(1, 'active', [4, 1, 9, 12]), on(2, 'wontFix', [4, 1, 9, 1]), on(3, 'byDesign', [4, 1, 4, 30]), on(4, 3), on(5, 'fixed', undefined, [2, 1, 3, 5]), on(6, 'closed')] })], [/./, () => json({})]]);
    const d = await az.discussions('r1', 5);
    assert.deepEqual(d.map((t) => [t.from, t.line, t.oldLine]), [[4, 9, undefined], [4, 8, undefined], [undefined, 4, undefined], [undefined, undefined, undefined], [2, undefined, 3], [undefined, undefined, undefined]]);
    assert.deepEqual(d.map((t) => [t.resolved, t.refused]), [[false, undefined], [true, 'Won\'t fix'], [true, 'By design'], [true, 'Won\'t fix'], [true, undefined], [true, undefined]]);
    assert.equal(d[0]!.notes[0]!.body, '@Mert K see this, @<00000000-0000-0000-0000-000000000000>', 'one the server does not name stays');
  });

  it('a comment on a line of the commit that was reviewed: on its iteration although more was pushed since (the server follows the line); on the whole line, so that a suggestion takes its place; a commit no iteration ends on: the newest', async () => {
    const { az, seen } = api([[/\/iterations(\?|$)/, () => json({ value: [{ id: 1, sourceRefCommit: { commitId: 'h1' } }, { id: 2, sourceRefCommit: { commitId: 'h2' } }] })], [/changes/, (u) => json({ changeEntries: [{ changeTrackingId: u.pathname.includes('/1/') ? 11 : 22, item: { path: '/a.py' } }] })], [/\/items\?.*version=h2/, () => json({ content: 'a\n\n\n\n\n\n  seven\r\n' })], [/\/threads/, () => json({ id: 5 })]]);
    const posted = async (head_sha: string, text?: string) => {
      await az.commentOnLine('r1', 5, { body: 'x', refs: { base_sha: '', start_sha: '', head_sha }, path: 'a.py', oldPath: 'a.py', line: 7, ...(text !== undefined ? { text } : {}) });
      const b = seen.at(-1)!.body as { threadContext: { rightFileStart: unknown; rightFileEnd: unknown }; pullRequestThreadContext: { iterationContext: { secondComparingIteration: number }; changeTrackingId: number } };
      return [b.pullRequestThreadContext.iterationContext.secondComparingIteration, b.pullRequestThreadContext.changeTrackingId, b.threadContext.rightFileStart, b.threadContext.rightFileEnd];
    };
    assert.deepEqual(await posted('h1', '    return a + b\r'), [1, 11, { line: 7, offset: 1 }, { line: 7, offset: 17 }]);
    assert.deepEqual(await posted('h2', ''), [2, 22, { line: 7, offset: 1 }, { line: 7, offset: 1 }]);
    assert.deepEqual(await posted('gone'), [2, 22, { line: 7, offset: 1 }, { line: 7, offset: 8 }], 'the line as the server has it');
    assert.deepEqual(await posted('h1'), [1, 11, { line: 7, offset: 1 }, { line: 7, offset: 1 }], 'not to be read: at its beginning');
  });

  it('the repository cannot be read (its name for the link): the threads come without a link; the iterations cannot be read: without the head', async () => {
    const { az } = api([
      [/\/threads/, () => json({ value: [{ id: 1, status: 'active', threadContext: { filePath: '/a' }, pullRequestThreadContext: { iterationContext: { secondComparingIteration: 1 } }, comments: [{ id: 1, content: 'x' }] }] })],
      [/repositories\/r1(\?|$)/, () => json({}, 500)],
      [/iterations/, () => json({}, 500)],
    ]);
    const [t] = await az.discussions('r1', 5);
    assert.deepEqual([t.url, t.sha, t.path], [undefined, undefined, 'a']);
  });

  it('a comment on a line: on the newest iteration, with its change tracking id when the file is in it; without iterations on the first; the thread\'s id back (none: empty)', async () => {
    const { az, seen } = api([
      [/\/iterations(\?|$)/, () => json({ value: [{ id: 1 }, { id: 3 }] })],
      [/iterations\/3\/changes/, () => json({ changeEntries: [{ changeTrackingId: 17, item: { path: '/src/a.c' } }] })],
      [/\/threads/, () => json({ id: 55 })],
    ]);
    assert.deepEqual(await az.commentOnLine('r1', 5, { body: 'fix', path: 'src/a.c', oldPath: 'src/a.c', line: 9 }), { id: '55' });
    const body = seen.at(-1)!.body as { pullRequestThreadContext: { iterationContext: { secondComparingIteration: number }; changeTrackingId?: number }; threadContext: { filePath: string; rightFileStart: { line: number } }; status: number };
    assert.deepEqual([body.pullRequestThreadContext.iterationContext.secondComparingIteration, body.pullRequestThreadContext.changeTrackingId, body.threadContext.filePath, body.threadContext.rightFileStart.line, body.status], [3, 17, '/src/a.c', 9, 1]);
    const bare = api([[/\/iterations(\?|$)/, () => json({})], [/changes/, () => json({}, 500)], [/\/threads/, () => json({})]]);
    assert.deepEqual(await bare.az.commentOnLine('r1', 5, { body: 'x', path: '/b', oldPath: 'b', line: 1 }), { id: '' });
    const b2 = bare.seen.at(-1)!.body as { pullRequestThreadContext: { iterationContext: { secondComparingIteration: number }; changeTrackingId?: number } };
    assert.deepEqual([b2.pullRequestThreadContext.iterationContext.secondComparingIteration, b2.pullRequestThreadContext.changeTrackingId], [1, undefined]);
  });

  it('a comment on the whole is closed at once; a reply gets the thread\'s note id; resolve marks it fixed', async () => {
    const { az, seen } = api([[/threads\/12\/comments/, () => json({ id: 4 })], [/threads\/12/, () => json({})], [/threads/, () => json({ id: 12 })]]);
    assert.deepEqual(await az.comment('r1', 5, 'summary'), { id: '12' });
    assert.equal((seen.at(-1)!.body as { status: number }).status, 4);
    assert.deepEqual(await az.reply('r1', 5, '12', 'thanks'), { id: 12004 });
    await az.resolve('r1', 5, '12');
    assert.deepEqual([seen.at(-1)!.method, seen.at(-1)!.body], ['PATCH', { status: 2 }]);
    const noId = api([[/comments/, () => json({})]]).az;
    assert.deepEqual(await noId.reply('r1', 5, '7', 'x'), { id: 7000 });
  });
});

describe('Azure Pipelines: builds, failed jobs, logs', () => {
  const ci = (routes: Route[], cfg = { token: 'pat' }) => {
    const s = server([[/\/Team\/_apis\/git\/repositories\/App/, () => json({ id: 'r1' })], ...routes]);
    return { c: new AzureCi(`${COLL}/Team/_git/App`, { url: COLL, ...cfg }, s.fetchFn), seen: s.seen };
  };

  it('a build\'s state in GitLab\'s words: not started and postponed are pending, any other running state running; finished by its result – partly succeeded and no result are failed', () => {
    assert.deepEqual(
      [{ status: 'notStarted' }, { status: 'postponed' }, { status: 'inProgress' }, { status: 'cancelling' }, { status: 'completed', result: 'succeeded' }, { status: 'completed', result: 'canceled' }, { status: 'completed', result: 'partiallySucceeded' }, { status: 'completed', result: 'failed' }, { status: 'completed' }, {}].map(buildStatus),
      ['pending', 'pending', 'running', 'running', 'success', 'canceled', 'failed', 'failed', 'failed', 'failed'],
    );
  });

  it('no token: CI is not there to follow (said so, not an error); a server that answers 401, 403 or 404 for the builds: the same; another failure is an error', async () => {
    assert.throws(() => new AzureCi(`${COLL}/Team/_git/App`, { url: COLL }), CiUnavailable);
    assert.throws(() => ciApi('azure', 'https://tfs.local/tfs/Archive/Team/_git/App', { url: COLL, token: 'pat' }), (e: unknown) => e instanceof CiUnavailable && /is not in /.test((e as Error).message), 'a repository of a collection that is not in the settings any more');
    for (const status of [401, 403, 404]) {
      const { c } = ci([[/_apis\/build\/builds\?/, () => json({}, status)]]);
      await assert.rejects(c.pipelineFor('abc'), (e: unknown) => e instanceof CiUnavailable && (e as Error).message === `Azure DevOps answered HTTP ${status} for /_apis/build/builds`);
    }
    const { c } = ci([[/_apis\/build\/builds\?/, () => json({}, 500)]]);
    await assert.rejects(c.pipelineFor('abc'), (e: unknown) => e instanceof AzureError && !(e instanceof CiUnavailable));
    // the repository's own look-up: 404 is CI not there; it is tried again after a failure
    const gone = new AzureCi(`${COLL}/Team/_git/App`, { url: COLL, token: 'pat' }, server([[/./, () => json({}, 404)]]).fetchFn);
    await assert.rejects(gone.pipelineFor('x'), CiUnavailable);
    await assert.rejects(gone.pipelineFor('x'), CiUnavailable);
  });

  it('the build of a commit: a CI build of the branch, or a pull request\'s build of it (by the head in its trigger) – the newest; none: nothing; its link and branch when given', async () => {
    const { c } = ci([[/_apis\/build\/builds\?/, () => json({ value: [
      { id: 3, status: 'completed', result: 'succeeded', sourceVersion: 'abc', sourceBranch: 'refs/heads/f', _links: { web: { href: 'https://b/3' } } },
      { id: 5, status: 'inProgress', sourceVersion: 'merge', triggerInfo: { 'pr.sourceSha': 'abc' } },
      { id: 4, status: 'completed', result: 'failed', sourceVersion: 'other' },
    ] })]]);
    assert.deepEqual(await c.pipelineFor('abc'), { id: 5, status: 'running' });
    // (a build the server queued for the pull request names its commit among its variables)
    const queued = ci([[/_apis\/build\/builds\?/, () => json({ value: [{ id: 8, status: 'inProgress', sourceVersion: 'merge', triggerInfo: {}, parameters: JSON.stringify({ 'system.pullRequest.sourceCommitId': 'abc', 'system.pullRequest.pullRequestId': '4' }) }] })]]);
    assert.deepEqual(await queued.c.pipelineFor('abc'), { id: 8, status: 'running' });
    assert.equal(await c.pipelineFor('nope'), undefined);
    const one = ci([[/_apis\/build\/builds\?/, () => json({ value: [{ id: 3, status: 'completed', result: 'succeeded', sourceVersion: 'abc', sourceBranch: 'refs/heads/f', _links: { web: { href: 'https://b/3' } } }] })]]);
    assert.deepEqual(await one.c.pipelineFor('abc'), { id: 3, status: 'success', web_url: 'https://b/3', ref: 'refs/heads/f' });
    const empty = ci([[/_apis\/build\/builds\?/, () => json({})]]);
    assert.equal(await empty.c.pipelineFor('abc'), undefined);
  });

  it('the failed jobs of a build: each with its first failed step (its log, its stage through phases, the errors the build listed); a classic build with no job records: its failed steps; a job with no failed step: its own log; no log: left out', async () => {
    const { c } = ci([
      [/builds\/9\/timeline/, () => json({ records: [
        { id: 's', type: 'Stage', name: 'Build stage' },
        { id: 'p', type: 'Phase', parentId: 's' },
        { id: 'j1', type: 'Job', name: 'Linux', parentId: 'p', result: 'failed', issues: [{ type: 'error', message: 'job error' }, { type: 'warning', message: 'w' }] },
        { id: 't2', type: 'Task', name: 'Test', parentId: 'j1', result: 'failed', order: 2, log: { id: 22 }, issues: [{ type: 'error', message: 'test failed' }, { type: 'error' }] },
        { id: 't1', type: 'Task', name: 'Build', parentId: 'j1', result: 'failed', order: 1, log: { id: 21 } },
        { id: 'j2', type: 'Job', parentId: 'p', result: 'failed', log: { id: 30 } },
        { id: 'j3', type: 'Job', name: 'No log', result: 'failed' },
        { id: 'j4', type: 'Job', name: 'Fine', result: 'succeeded', log: { id: 40 } },
      ] })],
      [/builds\/8\/timeline/, () => json({ records: [{ id: 'x', type: 'Task', name: 'Compile', result: 'failed', log: { id: 81 } }, { id: 'y', type: 'Task', name: 'Ok', result: 'succeeded', log: { id: 82 } }] })],
      [/builds\/7\/timeline/, () => json({})],
      [/builds\/9\/logs\/21/, () => text('line\n'.repeat(3))],
      [/builds\/9\/logs\/30/, () => text('x'.repeat(250_000))],
      [/builds\/8\/logs\/81/, () => text('compile error')],
    ]);
    assert.deepEqual(await c.failedJobs(9), [
      { id: 21, name: 'Linux', stage: 'Build stage', failure_reason: 'step Build failed' },
      { id: 30, name: 'job 30', stage: 'Build stage' },
    ]);
    assert.equal(await c.trace(21), '##[error]job error\nline\nline\nline\n', 'the errors of the job and of its step first – the step\'s are the first failed step\'s');
    assert.equal((await c.trace(30)).length, 200_000, 'a long log: its end');
    assert.deepEqual(await c.failedJobs(8), [{ id: 81, name: 'Compile' }]);
    assert.equal(await c.trace(81), 'compile error');
    assert.deepEqual(await c.failedJobs(7), []);
    assert.equal(await c.trace(999), '', 'a log of no failed job read');
  });

  it('the target branch\'s last finished build: none – nothing to compare; passed – no failed jobs; failed – the names of its failed jobs (running and cancelled ones are not the last)', async () => {
    const at = (value: unknown[]) => ci([[/_apis\/build\/builds\?.*branchName=refs%2Fheads%2Fmain/, () => json({ value })], [/builds\/2\/timeline/, () => json({ records: [{ id: 'j', type: 'Job', name: 'Unit', result: 'failed', log: { id: 5 } }] })]]).c;
    assert.equal(await at([]).targetFailures('main'), undefined);
    assert.equal(await at([{ id: 1, status: 'completed', result: 'canceled' }]).targetFailures('main'), undefined);
    assert.deepEqual([...(await at([{ id: 1, status: 'completed', result: 'failed' }, { id: 3, status: 'completed', result: 'succeeded' }]).targetFailures('main'))!], []);
    assert.deepEqual([...(await at([{ id: 2, status: 'completed', result: 'failed' }, { id: 1, status: 'completed', result: 'succeeded' }]).targetFailures('refs/heads/main'))!], ['Unit']);
  });
});

describe('Azure DevOps: every answer with its parts missing', () => {
  it('an older or emptier server: no list in an answer, no repository fields, no content, no change type, no thread comments, no ids – each read as nothing, never a crash', async () => {
    const { az } = api([
      [/\/_apis\/projects/, () => json({ value: [{ name: 'P' }] })],
      [/\/P\/_apis\/git\/pullrequests/, () => json({})],
      [/repositories\/r1\/pullrequests\/2/, () => json({ pullRequestId: 2, lastMergeSourceCommit: { commitId: 'h' } })],
      [/repositories\/r1\/pullRequests\/2\/iterations(\?|$)/, () => json({ value: [{ id: 1, sourceRefCommit: { commitId: 'h' }, commonRefCommit: { commitId: 'b' } }] })],
      [/iterations\/1\/changes/, () => json({ changeEntries: [{ item: { path: '/a' } }] })],
      [/items\?/, () => json({})],
      [/repositories\/r1\/pullRequests\/2\/threads$|threads\?api/, () => json({ value: [{ id: 1, comments: [{ id: 1, content: 'x' }] }, { id: 2 }] })],
      [/repositories\/r1(\?|$)/, () => json({})],
      [/threads/, () => json({})],
    ]);
    assert.deepEqual(await az.open(), { items: [], more: false });
    assert.deepEqual((await az.detail('r1', 2)).diffRefs, { base_sha: '', start_sha: '', head_sha: 'h' });
    // a file whose content the server leaves out: read as empty on both sides – no change to show
    assert.deepEqual(await az.diffs('r1', 2), []);
    const [t] = await az.discussions('r1', 2);
    assert.deepEqual(t.notes, [{ id: 1001, author: { username: '', name: '' }, body: 'x', at: '' }]);
    assert.equal(t.url, undefined, 'a repository with no name: no link that leads nowhere');
    assert.deepEqual(await az.project('r1'), { path: '/', httpUrl: '', sshUrl: '' });
    assert.deepEqual(await az.comment('r1', 2, 'x'), { id: '' });
    const noThreads = api([[/threads/, () => json({})], [/repositories\/r1(\?|$)/, () => json({})]]).az;
    assert.deepEqual(await noThreads.discussions('r1', 2), []);
  });

  it('a repository\'s address: the server\'s own when it is on the collection set up here (its user name too); else the same repository on the collection set up here', () => {
    const az = new AzureDevOps({ url: 'https://tfs.local/tfs/DefaultCollection', token: 't' });
    // Azure DevOps Server's public URL: another host, port and scheme
    assert.equal(az.reachable('http://TFS-PUBLIC:8080/tfs/DefaultCollection/Team%20One/_git/App'), 'https://tfs.local/tfs/DefaultCollection/Team%20One/_git/App');
    assert.equal(az.reachable('https://tfs.local/tfs/DefaultCollection/Team/_git/App'), 'https://tfs.local/tfs/DefaultCollection/Team/_git/App');
    assert.equal(az.reachable('https://me@TFS.local/tfs/DefaultCollection/Team/_git/App'), 'https://me@TFS.local/tfs/DefaultCollection/Team/_git/App', 'the same collection: as given');
    const cloud = new AzureDevOps({ url: 'https://dev.azure.com/org', token: 't' });
    assert.equal(cloud.reachable('https://org@dev.azure.com/org/Team/_git/App'), 'https://org@dev.azure.com/org/Team/_git/App');
    // nothing to make of it: as given
    assert.equal(az.reachable(''), '');
    assert.equal(az.reachable('not a url'), 'not a url');
    assert.equal(az.reachable('https://other/x/y'), 'https://other/x/y', 'no /_git/ in it');
  });

  it('a repository\'s address by its project and name from the server: the public URL\'s path need not hold the project nor the collection\'s path as set up here', () => {
    const az = new AzureDevOps({ url: 'http://srv:8080/tfs/DefaultCollection', token: 't' });
    // a repository named as its project: the public URL leaves the project out
    assert.equal(az.reachable('https://ado.corp/DefaultCollection/_git/App', 'App', 'App'), 'http://srv:8080/tfs/DefaultCollection/App/_git/App');
    // the public URL without the virtual folder (/tfs) – the project and name are the server's own
    assert.equal(az.reachable('https://ado.corp/DefaultCollection/Team%20One/_git/App%20X', 'Team One', 'App X'), 'http://srv:8080/tfs/DefaultCollection/Team%20One/_git/App%20X');
    // no project or name given: read from the address, as before
    assert.equal(az.reachable('https://ado.corp/DefaultCollection/Team/_git/App', undefined, 'App'), 'http://srv:8080/tfs/DefaultCollection/Team/_git/App');
    // a space in the collection's name as set up here (as typed): the same collection, and an address git can use
    const spaced = new AzureDevOps({ url: 'http://srv/tfs/My Collection', token: 't' });
    assert.equal(spaced.reachable('http://srv/tfs/My%20Collection/P/_git/r', 'P', 'r'), 'http://srv/tfs/My%20Collection/P/_git/r');
    assert.equal(spaced.reachable('https://public/tfs/My%20Collection/P/_git/r', 'P', 'r'), 'http://srv/tfs/My%20Collection/P/_git/r');
    // the default port written out in the settings: the same collection
    const port = new AzureDevOps({ url: 'https://tfs.local:443/tfs/C', token: 't' });
    assert.equal(port.reachable('https://me@tfs.local/tfs/C/P/_git/r', 'P', 'r'), 'https://me@tfs.local/tfs/C/P/_git/r');
  });

  it('a build timeline with steps in no order, null issues, a target with no list; the repository look-up of CI not allowed (401): CI not there', async () => {
    const s = server([
      [/\/Team\/_apis\/git\/repositories\/App/, () => json({ id: 'r1' })],
      [/builds\/4\/timeline/, () => json({ records: [{ id: 'j', type: 'Job', name: 'J', result: 'failed', issues: null }, { id: 'a', type: 'Task', name: 'A', parentId: 'j', result: 'failed', log: { id: 2 } }, { id: 'b', type: 'Task', name: 'B', parentId: 'j', result: 'failed', order: 0, log: { id: 3 }, issues: null }] })],
      [/branchName=/, () => json({})],
    ]);
    const c = new AzureCi(`${COLL}/Team/_git/App`, { url: COLL, token: 'pat' }, s.fetchFn);
    assert.deepEqual(await c.failedJobs(4), [{ id: 2, name: 'J', failure_reason: 'step A failed' }], 'no order counts as the first');
    assert.equal(await c.targetFailures('main'), undefined);
    const denied = new AzureCi(`${COLL}/Team/_git/App`, { url: COLL, token: 'pat' }, server([[/./, () => json({}, 401)]]).fetchFn);
    await assert.rejects(denied.targetFailures('main'), (e: unknown) => e instanceof CiUnavailable && /did not accept the token/.test((e as Error).message));
  });
});

describe('Azure DevOps: opening the pull request of a branch', () => {
  const repo = () => {
    const pushed: string[] = [];
    return { r: { push: async (b: string) => void pushed.push(b) } as unknown as GitRepo, pushed };
  };
  const url = `${COLL}/Team/_git/App`;

  it('no token: the branch is pushed and the link to open the pull request is given', async () => {
    const { r, pushed } = repo();
    const mr = await openPullRequest(r, url, { url: COLL }, { branch: 'kurultay/ABC-1', target: 'main', title: 't', description: 'd' });
    assert.deepEqual(pushed, ['kurultay/ABC-1']);
    assert.deepEqual(mr, { url: `${COLL}/Team/_git/App/pullrequestcreate?sourceRef=kurultay%2FABC-1&targetRef=main` });
  });

  it('opened: its number and link; a title and description too long for Azure are cut', async () => {
    const { r } = repo();
    const s = server([[/repositories\/App/, () => json({ id: 'r1' })], [/pullrequests$|pullrequests\?api/, () => json({ pullRequestId: 31 }, 201)]]);
    const mr = await openPullRequest(r, url, { url: COLL, token: 'pat' }, { branch: 'f', target: 'main', title: 'x'.repeat(500), description: 'y'.repeat(5000) }, s.fetchFn);
    assert.deepEqual(mr, { url: `${COLL}/Team/_git/App/pullrequest/31`, iid: 31 });
    const body = s.seen.at(-1)!.body as { sourceRefName: string; targetRefName: string; title: string; description: string };
    assert.deepEqual([body.sourceRefName, body.targetRefName, body.title.length, body.description.length], ['refs/heads/f', 'refs/heads/main', 400, 4000]);
  });

  it('already there (409, or TF401179): the push updated it – its number, marked as existing; there but not found: said; another failure: said', async () => {
    for (const fail of [json({ message: 'conflict' }, 409), json({ message: 'TF401179: An active pull request for the source and target branch already exists.' }, 400)]) {
      const { r } = repo();
      const s = server([[/repositories\/App/, () => json({ id: 'r1' })], [/searchCriteria/, () => json({ value: [{ pullRequestId: 12 }] })], [/pullrequests/, () => fail.clone()]]);
      assert.deepEqual(await openPullRequest(r, url, { url: COLL, token: 'pat' }, { branch: 'f', target: 'main', title: 't', description: 'd' }, s.fetchFn), { url: `${COLL}/Team/_git/App/pullrequest/12`, iid: 12, existed: true });
    }
    const { r } = repo();
    // (two open ones of the branch: the one into the same target)
    const two = server([[/repositories\/App/, () => json({ id: 'r1' })], [/searchCriteria/, () => json({ value: [{ pullRequestId: 14, targetRefName: 'refs/heads/dev' }, { pullRequestId: 12, targetRefName: 'refs/heads/main' }] })], [/pullrequests/, () => json({ message: 'c' }, 409)]]);
    assert.equal((await openPullRequest(r, url, { url: COLL, token: 'pat' }, { branch: 'f', target: 'main', title: 't', description: 'd' }, two.fetchFn))?.iid, 12);
    const none = server([[/repositories\/App/, () => json({ id: 'r1' })], [/searchCriteria/, () => json({})], [/pullrequests/, () => json({ message: 'c' }, 409)]]);
    await assert.rejects(openPullRequest(r, url, { url: COLL, token: 'pat' }, { branch: 'f', target: 'main', title: 't', description: 'd' }, none.fetchFn), (e: unknown) => e instanceof GitError && /azure: could not open the pull request: Azure DevOps: HTTP 409/.test((e as Error).message));
    // (a server in trouble is not one that has none: a second one would be opened beside it)
    const busy = server([[/repositories\/App/, () => json({ id: 'r1' })], [/searchCriteria/, () => json({}, 503)], [/pullrequests/, () => json({ pullRequestId: 31 }, 201)]]);
    await assert.rejects(openPullRequest(r, url, { url: COLL, token: 'pat' }, { branch: 'f', target: 'main', title: 't', description: 'd' }, busy.fetchFn), /azure: could not open the pull request: Azure DevOps: HTTP 503/);
    const other = server([[/repositories\/App/, () => json({ id: 'r1' })], [/pullrequests/, () => json({ message: 'TF401398: The pull request cannot be activated because the source and/or the target branch no longer exists' }, 400)]]);
    await assert.rejects(openPullRequest(r, url, { url: COLL, token: 'pat' }, { branch: 'f', target: 'main', title: 't', description: 'd' }, other.fetchFn), /azure: could not open the pull request: .*TF401398/);
  });
});
