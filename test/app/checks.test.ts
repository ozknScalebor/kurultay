import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { testAzure, testGitLab, type CheckResult } from '../../src/desktop/checks.js';

/**
 * Settings › Git › Test, every row it can show: GitLab – a token with and without "api", expired, expiring soon,
 * never; every role on the repository (Guest to Owner, none); a repository or target branch that is not there; git
 * that cannot reach it or is not installed; submodules all, some or none reachable, or not readable – and Azure DevOps:
 * Server or Services, a token taken as nobody, a repository not there, git, the target branch there or not.
 */

type Route = [RegExp, (url: URL) => Response | Promise<Response>];
const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...headers } });
const stub = (routes: Route[]) => (async (input: string | URL) => {
  const url = new URL(String(input));
  for (const [re, f] of routes) if (re.test(`${url.pathname}${url.search}`)) return f(url);
  return json({}, 404);
}) as typeof fetch;
const rowsOf = (r: CheckResult) => Object.fromEntries(r.rows.map((x) => [x.label, `${x.st}: ${x.detail}`]));
const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const GL = { url: 'https://gl.local', token: 'glpat', repo: 'https://gl.local/team/app.git' };
const glRoutes = (o: { scopes?: string[] | null; expires?: string | null; level?: number; group?: number; project?: number; branch?: number; modules?: string | number; mrs?: number; token?: number } = {}): Route[] => [
  [/\/api\/v4\/version/, () => json({ version: '17.4.2-ee' })],
  [/personal_access_tokens\/self/, () => (o.token ? json({}, o.token) : json({ ...(o.scopes === null ? {} : { scopes: o.scopes ?? ['api'] }), expires_at: o.expires === undefined ? null : o.expires }))],
  [/\/merge_requests\?/, () => (o.mrs ? json({}, o.mrs) : json([1, 2, 3].map((iid) => ({ iid, project_id: 1 }))))],
  [/repository\/branches\//, () => json({}, o.branch ?? 200)],
  [/\.gitmodules\/raw/, () => (typeof o.modules === 'number' ? json({}, o.modules) : new Response(o.modules ?? '', { status: o.modules === undefined ? 404 : 200 }))],
  [/\/projects\/team%2Fapp/, () => (o.project ? json({}, o.project) : json({ default_branch: 'main', permissions: { project_access: o.level === undefined ? { access_level: 40 } : { access_level: o.level }, group_access: o.group === undefined ? null : { access_level: o.group } } }))],
];
const gitOk = async () => ({ code: 0, stderr: '' });

describe('Settings › Git › Test: GitLab, every row', () => {
  it('the token: with api and no end; expired; expiring within two weeks; without api (merge requests by push options); no scopes listed; not readable; not set', async () => {
    const tok = async (o: Parameters<typeof glRoutes>[0], cfg = GL) => rowsOf(await testGitLab(cfg, { fetch: stub(glRoutes(o)), git: gitOk })).Token;
    assert.equal(await tok({}), 'ok: scope api · does not expire');
    assert.equal(await tok({ expires: days(-3) }), 'fail: scope api · has expired');
    assert.match(await tok({ expires: days(5) }), /^warn: scope api · expires in [56] days$/);
    assert.match(await tok({ expires: days(60) }), /^ok: scope api · expires in 6[01] days$/);
    assert.equal(await tok({ scopes: ['read_api', 'write_repository'] }), 'warn: scope read_api, write_repository · does not expire – without "api" the merge request is opened with git push options');
    assert.equal(await tok({ scopes: null }), 'warn: scope ? · does not expire – without "api" the merge request is opened with git push options');
    assert.equal(await tok({ token: 403 }), 'warn: could not be read (HTTP 403)');
    assert.equal(await tok({}, { ...GL, token: '' }), 'warn: not set – git asks the system for credentials, merge requests go through git push options');
  });

  it('the role on the repository: Owner, Maintainer, Developer may push; Reporter, Guest and none may not; a group\'s role counts too; a repository not there, or not visible', async () => {
    const role = async (o: Parameters<typeof glRoutes>[0]) => rowsOf(await testGitLab(GL, { fetch: stub(glRoutes(o)), git: gitOk }))['Repository access'];
    assert.equal(await role({ level: 50 }), 'ok: team/app · Owner: may push and open merge requests');
    assert.equal(await role({ level: 40 }), 'ok: team/app · Maintainer: may push and open merge requests');
    assert.equal(await role({ level: 30 }), 'ok: team/app · Developer: may push and open merge requests');
    assert.equal(await role({ level: 20 }), 'fail: team/app · Reporter – Developer is needed to push');
    assert.equal(await role({ level: 10 }), 'fail: team/app · Guest – Developer is needed to push');
    assert.equal(await role({ level: 0 }), 'fail: team/app · no role – Developer is needed to push');
    assert.equal(await role({ level: 10, group: 30 }), 'ok: team/app · Developer: may push and open merge requests', 'the higher of the project\'s and the group\'s');
    assert.equal(await role({ project: 404 }), 'fail: team/app: HTTP 404 – no such project, or the token cannot see it');
    assert.equal(await role({ project: 500 }), 'fail: team/app: HTTP 500');
  });

  it('the target branch: the default one when none is set, a set one; not there; the merge requests the token can read, and not', async () => {
    let r = rowsOf(await testGitLab(GL, { fetch: stub(glRoutes()), git: gitOk }));
    assert.equal(r['Target branch'], 'ok: main exists (the default branch)');
    assert.equal(r['Merge requests'], 'ok: 3 open merge requests in your projects – the Review screen shows them');
    r = rowsOf(await testGitLab({ ...GL, targetBranch: 'dev' }, { fetch: stub(glRoutes({ branch: 404 })), git: gitOk }));
    assert.equal(r['Target branch'], 'fail: dev: HTTP 404 – no such branch');
    r = rowsOf(await testGitLab(GL, { fetch: stub(glRoutes({ mrs: 403 })), git: gitOk }));
    assert.equal(r['Merge requests'], 'fail: cannot be read: GitLab: the token may not do this (HTTP 403 for /merge_requests) – it needs the scope api');
  });

  it('git: reaches the repository; does not (its reason); is not installed. Submodules: none, all reachable, some not, the file not readable', async () => {
    const mods = '[submodule "a"]\n  path = a\n  url = ../lib-a.git\n[submodule "b"]\n  path = b\n  url = https://gl.local/other/lib-b.git\n';
    let r = rowsOf(await testGitLab(GL, { fetch: stub(glRoutes({ modules: mods })), git: gitOk }));
    assert.equal(r['git over HTTPS'], 'ok: ls-remote works with the token (nothing stored on disk)');
    assert.equal(r.Submodules, 'ok: 2 submodules, all reachable');
    r = rowsOf(await testGitLab(GL, { fetch: stub(glRoutes({ modules: mods })), git: async (args) => (/lib-b/.test(args.join(' ')) ? { code: 128, stderr: 'fatal: repository not found' } : { code: 0, stderr: '' }) }));
    assert.equal(r.Submodules, 'warn: 1 of 2 reachable: other/lib-b.git cannot be fetched');
    r = rowsOf(await testGitLab(GL, { fetch: stub(glRoutes({ modules: 500 })), git: gitOk }));
    assert.equal(r.Submodules, 'warn: could not be read (HTTP 500)');
    r = rowsOf(await testGitLab(GL, { fetch: stub(glRoutes()), git: async () => ({ code: 128, stderr: 'fatal: Authentication failed for https://gl.local/team/app.git/' }) }));
    assert.match(r['git over HTTPS'], /^fail: .*Authentication failed/);
    r = rowsOf(await testGitLab(GL, { fetch: stub(glRoutes()), git: async () => { throw new Error('spawn git ENOENT'); } }));
    assert.equal(r['git over HTTPS'], 'fail: spawn git ENOENT – is git installed?');
    r = rowsOf(await testGitLab(GL, { fetch: stub(glRoutes()), git: gitOk }));
    assert.equal(r.Submodules, 'ok: none');
  });

  it('GitLab itself: a token it does not take; another answer; not reachable at all (nothing else is tried); an address only (the merge requests, no repository rows); a repository address that is not one', async () => {
    const only = (routes: Route[], cfg: { url: string; token: string; repo?: string } = GL) => testGitLab(cfg, { fetch: stub(routes), git: gitOk, timeoutMs: 2000 });
    assert.equal(rowsOf(await only([[/version/, () => json({}, 401)], ...glRoutes()]))['GitLab answers'], 'fail: HTTP 401 – check the token');
    assert.equal(rowsOf(await only([[/version/, () => json({}, 502)], ...glRoutes()]))['GitLab answers'], 'warn: HTTP 502');
    const down = await only([[/./, () => { throw new TypeError('fetch failed'); }]]);
    assert.deepEqual(down.rows.map((x) => x.label), ['GitLab answers']);
    const addr = rowsOf(await only(glRoutes(), { url: 'https://gl.local', token: 'glpat' }));
    assert.deepEqual(Object.keys(addr).sort(), ['GitLab answers', 'Merge requests', 'Token']);
    assert.match(rowsOf(await only(glRoutes(), { url: 'https://gl.local', token: 'x', repo: 'not a repository' })).Repository, /^fail: not a repository address: /);
  });
});

const AZ = { url: 'https://tfs.local/tfs/C', token: 'pat', repo: 'https://tfs.local/tfs/C/Team/_git/App' };
const azRoutes = (o: { hosted?: boolean; who?: 'name' | 'account' | 'none' | 'down'; repo?: number; refs?: string[]; prs?: number } = {}): Route[] => [
  // as the server: a preview resource – a released version is refused (HTTP 400)
  [/connectionData/, (u) => u.searchParams.get('api-version') !== '7.0-preview' ? json({ message: 'The requested version "7.0" of the resource is under preview. The -preview flag must be supplied in the api version for such requests.' }, 400) : o.who === 'down' ? json({ message: 'TF: boom' }, 500) : json({ deploymentType: o.hosted ? 'hosted' : 'onPremises', authenticatedUser: o.who === 'none' ? {} : o.who === 'account' ? { properties: { Account: { $value: 'DOM\\oz' } } } : { providerDisplayName: 'Özkan' } })],
  [/_apis\/projects/, () => (o.prs ? json({}, o.prs) : json({ value: [] }))],
  [/\/Team\/_apis\/git\/repositories\/App/, () => (o.repo ? json({}, o.repo) : json({ id: 'r1', defaultBranch: 'refs/heads/main' }))],
  [/repositories\/r1\/refs/, () => json({ value: (o.refs ?? ['refs/heads/main']).map((name) => ({ name })) })],
];

describe('Settings › Git › Test: Azure DevOps, every row', () => {
  it('Server and Services; whose the token is – by name, by account, or nobody (a token the server did not take as anyone)', async () => {
    const r = async (o: Parameters<typeof azRoutes>[0]) => rowsOf(await testAzure(AZ, { fetch: stub(azRoutes(o)), git: gitOk }));
    assert.match((await r({}))['Azure DevOps answers'], /^ok: Azure DevOps Server · https:\/\/tfs\.local\/tfs\/C · \d+ ms$/);
    assert.match((await r({ hosted: true }))['Azure DevOps answers'], /^ok: Azure DevOps Services/);
    assert.equal((await r({})).Token, 'ok: taken – Özkan');
    assert.equal((await r({ who: 'account' })).Token, 'ok: taken – DOM\\oz');
    assert.equal((await r({ who: 'none' })).Token, 'fail: the server answered as nobody signed in – check the token');
    // whose the token is not readable (another answer of the server): said – the rest is looked at all the same
    const down = await testAzure(AZ, { fetch: stub(azRoutes({ who: 'down' })), git: gitOk });
    assert.deepEqual(down.rows.map((x) => `${x.st}: ${x.label}`), ['fail: Azure DevOps answers', 'warn: Token', 'ok: Pull requests', 'ok: Repository access', 'ok: git over HTTPS', 'ok: Target branch']);
    assert.match(rowsOf(down)['Azure DevOps answers'], /^fail: Azure DevOps: HTTP 500 for \/_apis\/connectionData – /);
    assert.equal(rowsOf(down).Token, 'warn: whose it is could not be read – the rows below say what it can do');
    // not reached at all, or the token not taken: nothing more is asked
    const refused = await testAzure(AZ, { fetch: stub([[/connectionData/, () => new Response('<html>', { status: 401 })], ...azRoutes()]), git: gitOk });
    assert.deepEqual(refused.rows.map((x) => `${x.st}: ${x.label}`), ['fail: Azure DevOps answers']);
  });

  it('the repository not there; the pull requests not readable; git failing or not installed; the target branch – the default one, a set one, not there', async () => {
    let r = rowsOf(await testAzure(AZ, { fetch: stub(azRoutes({ repo: 404 })), git: gitOk }));
    assert.match(r['Repository access'], /^fail: Team\/App: Azure DevOps: HTTP 404/);
    assert.equal(r['Target branch'], undefined, 'no repository: no branch to look for');
    r = rowsOf(await testAzure(AZ, { fetch: stub(azRoutes({ prs: 500 })), git: gitOk }));
    assert.match(r['Pull requests'], /^fail: cannot be read: Azure DevOps: HTTP 500/);
    r = rowsOf(await testAzure(AZ, { fetch: stub(azRoutes()), git: async () => ({ code: 128, stderr: 'fatal: Authentication failed' }) }));
    assert.match(r['git over HTTPS'], /^fail: .*Authentication failed/);
    r = rowsOf(await testAzure(AZ, { fetch: stub(azRoutes()), git: async () => { throw new Error('spawn git ENOENT'); } }));
    assert.equal(r['git over HTTPS'], 'fail: spawn git ENOENT – is git installed?');
    r = rowsOf(await testAzure(AZ, { fetch: stub(azRoutes()), git: gitOk }));
    assert.equal(r['Target branch'], 'ok: main exists (the default branch)');
    r = rowsOf(await testAzure({ ...AZ, targetBranch: 'dev' }, { fetch: stub(azRoutes({ refs: ['refs/heads/devel'] })), git: gitOk }));
    assert.equal(r['Target branch'], 'fail: dev: no such branch');
  });

  it('not set up: no address, an address and no token, a repository address that names no collection', async () => {
    assert.deepEqual((await testAzure({})).rows.map((x) => `${x.st}: ${x.label}`), ['warn: Collection address']);
    assert.deepEqual((await testAzure({ url: 'https://tfs.local/tfs/C' })).rows.map((x) => `${x.st}: ${x.label}`), ['fail: Token']);
    assert.deepEqual((await testAzure({ repo: 'https://tfs.local/_git/App', token: 'x' })).rows.map((x) => `${x.st}: ${x.label}`), ['fail: Repository']);
    const down = await testAzure(AZ, { fetch: stub([[/./, () => json({}, 401)]]), git: gitOk });
    assert.deepEqual(down.rows.map((x) => `${x.st}: ${x.label}`), ['fail: Azure DevOps answers'], 'a token not taken: nothing else is tried');
  });
});
