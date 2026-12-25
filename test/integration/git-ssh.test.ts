import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { gitPush } from '../../src/desktop/git-panel.js';
import { GitRepo, useSshPass } from '../../src/integrations/gitlab.js';
import { overHttps } from '../../src/util/git-remote.js';
import { gitHttpServer } from '../git-http-server.js';
import { eachRefusedOnce } from '../git-refused.js';
import { tmpProject } from '../helpers.js';

/**
 * git commands to a repository reached by SSH (a script in ssh's place that takes one passphrase), the same repository
 * served over HTTP: which way is taken, what is said when both refuse. And renaming commits nobody has yet.
 */

const run = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const PHRASE = 'my key phrase';

describe('a repository by SSH', { skip: process.platform === 'win32' && 'a shell script as ssh' }, () => {
  const was = { ssh: process.env.GIT_SSH_COMMAND, home: process.env.KURULTAY_HOME };
  let served: string;
  let bare: string;
  let calls: string;
  before(() => {
    served = tmpProject({}, { prefix: 'k-ssh-srv-' });
    bare = join(served, 'app.git');
    run(served, 'init', '-q', '--bare', '-b', 'main', bare);
    run(bare, 'config', 'http.receivepack', 'true');
    const seed = clone(pathToFileURL(bare).href);
    commit(seed, 'init');
    run(seed, 'push', '-q', 'origin', 'HEAD:main');
    const dir = tmpProject({}, { prefix: 'k-ssh-cmd-' });
    calls = join(dir, 'calls');
    const script = join(dir, 'ssh.sh');
    writeFileSync(script, `#!/bin/sh
echo x >> '${calls}'
p=""; [ -n "$KURULTAY_SSH_PASS" ] && p=$("$SSH_ASKPASS" "Enter passphrase: ")
if [ "$p" != "${PHRASE}" ]; then echo "git@host: Permission denied (publickey,password)." >&2; exit 255; fi
for last; do :; done
cd '${served}' && eval "$last"
`);
    chmodSync(script, 0o755);
    process.env.GIT_SSH_COMMAND = script;
    process.env.KURULTAY_HOME = tmpProject({}, { prefix: 'k-ssh-home-' });
  });
  after(() => {
    for (const [k, v] of [['GIT_SSH_COMMAND', was.ssh], ['KURULTAY_HOME', was.home]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  beforeEach(() => writeFileSync(calls, ''));
  const tried = () => readFileSync(calls, 'utf8').split('\n').length - 1;
  function clone(from: string): string {
    const dir = tmpProject({}, { prefix: 'k-ssh-c-' });
    run(dir, 'clone', '-q', from, '.');
    run(dir, 'config', 'user.name', 'Dev');
    run(dir, 'config', 'user.email', 'd@d');
    return dir;
  }
  function commit(dir: string, message: string): void {
    writeFileSync(join(dir, 'a.txt'), `${message}\n`);
    run(dir, 'add', '-A');
    run(dir, 'commit', '-qm', message);
  }
  /** a clone whose origin is the SSH address on this host, with one commit of its own */
  function mine(host: string, message: string): string {
    const dir = clone(pathToFileURL(bare).href);
    run(dir, 'remote', 'set-url', 'origin', `git@${host}:app.git`);
    commit(dir, message);
    return dir;
  }

  it('refused, and no server in the settings to go round it: said, with the address; a passphrase that is wrong is asked again, the right one is kept', async () => {
    const dir = mine('127.0.0.1', 'feat: by ssh');
    const repo = new GitRepo(dir, {});
    const push = () => repo.git(['push', 'origin', 'HEAD:refs/heads/by-ssh'], { allowFail: true });
    const no = await push();
    assert.equal(no.sshRefused, 'git@127.0.0.1:app.git');
    assert.match(no.stderr, /Permission denied/);
    // (also when git was refused the repository's config at first)
    assert.equal((await eachRefusedOnce(push)).r.sshRefused, 'git@127.0.0.1:app.git');
    useSshPass('git@127.0.0.1:app.git', 'nope');
    assert.equal((await push()).sshRefused, 'git@127.0.0.1:app.git');
    useSshPass('git@127.0.0.1:app.git', PHRASE);
    const ok = await push();
    assert.deepEqual([ok.code, ok.sshRefused], [0, undefined], ok.stderr);
    assert.equal(run(bare, 'log', '-1', '--format=%s', 'by-ssh'), 'feat: by ssh');
    // a clone names its address itself; known by now
    const into = join(tmpProject({}, { prefix: 'k-ssh-into-' }), 'app');
    await repo.git(['clone', '-q', 'git@127.0.0.1:app.git', into], { cwd: served });
    assert.ok(existsSync(join(into, 'a.txt')));
    // a command that asks no server does not start ssh
    const n = tried();
    await repo.git(['status']);
    assert.equal(tried(), n);
  });

  it('refused, the token of Settings › Git in its place: over HTTPS, from then on at once; a token that is refused too: what both said', async () => {
    const web = await gitHttpServer(served, 'oauth2', 'gl');
    const url = web.url.replace('127.0.0.1', 'localhost');
    try {
      const dir = mine('localhost', 'feat: by https');
      const bad = await new GitRepo(dir, { url, token: 'old' }).git(['push', 'origin', 'HEAD:refs/heads/by-https'], { allowFail: true });
      assert.equal(bad.sshRefused, 'git@localhost:app.git');
      assert.match(bad.stderr, /Permission denied .* and over HTTPS with the token of Settings › Git: .*Authentication failed/);
      assert.doesNotMatch(bad.stderr, /\bold\b/);
      const repo = new GitRepo(dir, { url, token: 'gl' });
      await repo.git(['push', 'origin', 'HEAD:refs/heads/by-https']);
      assert.equal(run(bare, 'log', '-1', '--format=%s', 'by-https'), 'feat: by https');
      const n = tried();
      await repo.git(['fetch', '-q', 'origin']);
      assert.equal(tried(), n, 'SSH is not asked again');
      assert.equal(run(dir, 'config', '--get', 'remote.origin.url'), 'git@localhost:app.git', 'the address stays');
      const other = mine('localhost', 'feat: another name');
      run(other, 'remote', 'rename', 'origin', 'company');
      await new GitRepo(other, { url, token: 'gl' }).git(['fetch', '-q', 'company']);
      assert.equal(tried(), n, 'a remote of another name goes the same way');
      // the token does not work any more: SSH is asked again, and says no
      assert.equal((await new GitRepo(dir, { url, token: 'old' }).git(['fetch', '-q', 'origin'], { allowFail: true })).sshRefused, 'git@localhost:app.git');
      assert.ok(tried() > n);

      // the Git panel's push onto a branch, the same way; one the server moved on is not overwritten
      const opts = { askpassDir: join(process.env.KURULTAY_HOME!, 'bin'), secret: { user: 'oauth2', pass: 'gl' }, web: overHttps('git@localhost:app.git', { url, token: 'gl' }), onto: 'main' };
      const pushed = await gitPush(dir, opts);
      assert.ok(pushed.ok, JSON.stringify(pushed));
      assert.equal(run(bare, 'log', '-1', '--format=%s', 'main'), 'feat: by https');
      const late = clone(pathToFileURL(bare).href);
      run(late, 'reset', '-q', '--hard', 'HEAD^');
      commit(late, 'feat: late');
      const r = await gitPush(late, { askpassDir: opts.askpassDir, onto: 'main' });
      assert.ok(!r.ok && /main on the server has commits the work does not have – nothing was pushed/.test(r.error), JSON.stringify(r));
      assert.equal(run(bare, 'log', '-1', '--format=%s', 'main'), 'feat: by https');
      run(late, 'remote', 'remove', 'origin');
      await assert.rejects(() => gitPush(late, { askpassDir: opts.askpassDir, onto: 'main' }), /no remote to push to/);
    } finally {
      await web.close();
    }
  });
});

describe('commits named anew before they are handed on', () => {
  const setUp = () => {
    const bare = tmpProject({}, { prefix: 'k-rw-srv-' });
    run(bare, 'init', '-q', '--bare', '-b', 'main', '.');
    const dir = tmpProject({}, { prefix: 'k-rw-' });
    run(dir, 'clone', '-q', pathToFileURL(bare).href, '.');
    run(dir, 'checkout', '-q', '-B', 'main');
    const commit = (m: string) => run(dir, '-c', 'user.name=Dev', '-c', 'user.email=d@d', 'commit', '-q', '--allow-empty', '-m', m);
    commit('init');
    run(dir, 'push', '-q', 'origin', 'main');
    return { dir, commit, from: run(dir, 'rev-parse', 'HEAD'), subjects: (range: string) => run(dir, 'log', '--format=%s', range).split('\n') };
  };
  const named = (m: string) => (m.startsWith('feat:') ? undefined : `feat: ${m}`);

  it('only what no server has: a commit pushed already stays as it is, the ones after it are renamed', async () => {
    const { dir, commit, from, subjects } = setUp();
    commit('one');
    run(dir, 'push', '-q', 'origin', 'HEAD:work');
    const pushed = run(dir, 'rev-parse', 'HEAD');
    commit('two');
    commit('feat: three');
    assert.equal(await new GitRepo(dir, {}).reword(from, named), 1);
    assert.deepEqual(subjects(`${from}..HEAD`), ['feat: three', 'feat: two', 'one']);
    assert.equal(run(dir, 'rev-parse', 'HEAD~2'), pushed);
    run(dir, 'push', '-q', 'origin', 'HEAD:work');
    assert.equal(await new GitRepo(dir, {}).reword(from, named), 0, 'all on the server');
  });

  it('a history with a merge in it is left as it is', async () => {
    const { dir, commit, from } = setUp();
    run(dir, 'checkout', '-q', '-b', 'side');
    commit('side');
    run(dir, 'checkout', '-q', 'main');
    commit('one');
    run(dir, '-c', 'user.name=Dev', '-c', 'user.email=d@d', 'merge', '-q', '--no-ff', '-m', 'merged', 'side');
    const head = run(dir, 'rev-parse', 'HEAD');
    assert.equal(await new GitRepo(dir, {}).reword(from, named), 0);
    assert.equal(run(dir, 'rev-parse', 'HEAD'), head);
  });
});
