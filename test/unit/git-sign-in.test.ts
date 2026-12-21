import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { addressOf, GitError, GitRepo } from '../../src/integrations/gitlab.js';
import { gitHttpServer } from '../git-http-server.js';
import { tmpProject } from '../helpers.js';

/**
 * How Kurultay's git signs in to the git server set up in Settings › Git: with its first request (Basic, the token
 * as the password), so a server that offers only Windows sign-in on its 401 (Azure DevOps Server on IIS: Negotiate,
 * NTLM – git cannot sign in that way with a token: "Authentication failed") takes the clone; never to another server
 * before it asks; never on the disk or in the remote's address; and a failed clone or fetch says the address it used.
 */

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const WINDOWS = ['Negotiate', 'NTLM'];

describe('git signs in to the server set up here with its first request', () => {
  let root: string;
  before(() => {
    root = tmpProject({}, { prefix: 'k-git-sign-in-' });
    const work = join(root, 'work');
    mkdirSync(work, { recursive: true });
    git(work, 'init', '-q', '--initial-branch=main');
    writeFileSync(join(work, 'a.txt'), 'one\n');
    git(work, 'add', '-A');
    git(work, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
    mkdirSync(join(root, 'srv'), { recursive: true });
    git(root, 'clone', '-q', '--bare', work, join('srv', 'app.git'));
  });
  const servers: Array<{ close: () => Promise<void> }> = [];
  after(async () => {
    for (const s of servers) await s.close();
  });
  const serve = async (challenge?: string[]) => {
    const s = await gitHttpServer(join(root, 'srv'), 'oauth2', 'pat-1234', challenge);
    servers.push(s);
    return s;
  };
  let n = 0;
  const dir = () => join(root, 'clones', String(++n));

  it('a server that offers only Windows sign-in (as IIS): the clone and a later fetch take the token, sent with the first request', async () => {
    const s = await serve(WINDOWS);
    const repo = new GitRepo(dir(), { url: `${s.url}/tfs/DefaultCollection`, token: 'pat-1234' });
    await repo.sync(`${s.url}/app.git`);
    assert.equal(git(repo.dir, 'log', '-1', '--format=%s'), 'one');
    await repo.sync(`${s.url}/app.git`);
    assert.equal(s.denied(), 0, 'no request without the sign-in');
    assert.ok(s.seen.length >= 2 && s.seen.every((x) => x.auth));
    // nothing of it on the disk or in the address
    const config = git(repo.dir, 'config', '--list', '--local');
    assert.doesNotMatch(config, /pat-1234|extraheader|authorization/i);
    assert.equal(git(repo.dir, 'remote', 'get-url', 'origin'), `${s.url}/app.git`);
  });

  it('the address of the repository set up (no server address): its server is the one', async () => {
    const s = await serve(WINDOWS);
    const repo = new GitRepo(dir(), { repo: `${s.url}/app.git`, token: 'pat-1234' });
    await repo.sync(`${s.url}/app.git`);
    assert.equal(s.denied(), 0);
  });

  it('a user name and password: the same, with them', async () => {
    const s = await gitHttpServer(join(root, 'srv'), 'CORP\\dev', 's3cret', WINDOWS);
    servers.push(s);
    await new GitRepo(dir(), { url: s.url, username: 'CORP\\dev', password: 's3cret' }).sync(`${s.url}/app.git`);
    assert.equal(s.denied(), 0);
  });

  it('another server (a submodule elsewhere): no sign-in before it asks; when it asks, the configured one (as before)', async () => {
    const mine = await serve();
    const other = await serve();
    const repo = new GitRepo(dir(), { url: mine.url, token: 'pat-1234' });
    await repo.sync(`${other.url}/app.git`);
    assert.equal(other.seen[0]!.auth, false, 'the first request to the other server carries nothing');
    assert.ok(other.denied() >= 1);
    assert.equal(mine.seen.length, 0);
  });

  it('git settings already in the environment (GIT_CONFIG_COUNT) are kept', async () => {
    const s = await serve(WINDOWS);
    const prev = { c: process.env.GIT_CONFIG_COUNT, k: process.env.GIT_CONFIG_KEY_0, v: process.env.GIT_CONFIG_VALUE_0 };
    Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.userAgent', GIT_CONFIG_VALUE_0: 'k-agent' });
    try {
      await new GitRepo(dir(), { url: s.url, token: 'pat-1234' }).sync(`${s.url}/app.git`);
    } finally {
      for (const [k, v] of [['GIT_CONFIG_COUNT', prev.c], ['GIT_CONFIG_KEY_0', prev.k], ['GIT_CONFIG_VALUE_0', prev.v]] as const) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
    assert.equal(s.denied(), 0);
    assert.ok(s.seen.every((x) => x.agent === 'k-agent'), s.seen.map((x) => x.agent).join(', '));
  });

  it('an address that is no HTTP one (SSH, a folder) or none: git as before (its helper alone)', async () => {
    const s = await serve();
    for (const cfg of [{ url: 'ssh://git@host:22/x', token: 'pat-1234' }, { repo: 'git@host:team/app.git', token: 'pat-1234' }, { url: 'http://', token: 'pat-1234' }, { token: 'pat-1234' }]) {
      const before = s.denied();
      await new GitRepo(dir(), cfg).sync(`${s.url}/app.git`);
      assert.ok(s.denied() > before, JSON.stringify(cfg));
    }
  });

  it('a clone or fetch that fails says the address it used (no user name or password in it), the token never', async () => {
    const s = await serve(WINDOWS);
    const url = `http://someone:pw@127.0.0.1:${new URL(s.url).port}/app.git`;
    const d = dir();
    const err = await new GitRepo(d, { url: s.url, token: 'wrong-token' }).sync(url).then(() => undefined, (e: unknown) => e);
    assert.ok(err instanceof GitError);
    assert.match(err.message, new RegExp(`^git clone of ${s.url.replace(/[.]/g, '\\.')}/app\\.git failed \\(128\\): `));
    assert.doesNotMatch(err.message, /wrong-token|someone|:pw@/);
    // a clone there: its fetch
    const ok = new GitRepo(d, { url: s.url, token: 'pat-1234' });
    await ok.sync(`${s.url}/app.git`);
    const fetchErr = await new GitRepo(d, { url: s.url, token: 'wrong-token' }).sync(`${s.url}/app.git`).then(() => undefined, (e: unknown) => e);
    assert.ok(fetchErr instanceof GitError);
    assert.match(fetchErr.message, new RegExp(`^git fetch of ${s.url.replace(/[.]/g, '\\.')}/app\\.git failed \\(128\\): `));
  });

  it('addressOf: an HTTP address without its user name and password; anything else as given', () => {
    assert.equal(addressOf('https://me:pw@tfs.local/tfs/C/P/_git/r'), 'https://tfs.local/tfs/C/P/_git/r');
    assert.equal(addressOf('ssh://git@host:22/x'), 'ssh://git@host:22/x');
    assert.equal(addressOf('git@host:team/app.git'), 'git@host:team/app.git');
  });
});
