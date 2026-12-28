import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { aheadBehind, failure, fastForward, fetchUpstream, netGit, remoteHost, remoteKind, remoteUser, sshAskpass, upstreamOf, type Upstream } from '../../src/desktop/git-fresh.js';
import { gitHttpServer } from '../git-http-server.js';
import { tmpProject } from '../helpers.js';

// git on Windows checks text out with CRLF
const lf = (t: string) => t.replace(/\r\n/g, '\n');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** A server repository, a clone of it (the project) and a second clone that pushes to the server. */
function repos() {
  const server = tmpProject({}, { prefix: 'k-fresh-server-' });
  git(server, 'init', '-q', '--bare', '-b', 'dev');
  const seed = tmpProject({ 'a.txt': 'one\n' }, { prefix: 'k-fresh-seed-' });
  git(seed, 'init', '-q', '-b', 'dev');
  git(seed, 'add', '.');
  git(seed, 'commit', '-qm', 'one');
  git(seed, 'remote', 'add', 'origin', server);
  git(seed, 'push', '-q', '-u', 'origin', 'dev');
  const project = tmpProject({}, { prefix: 'k-fresh-project-' });
  git(project, 'clone', '-q', server, '.');
  return { server, seed, project };
}

describe('git: is the branch behind its server', () => {
  it('reads remote URLs', () => {
    assert.deepEqual(['https://git.corp/a/b.git', 'ssh://git@git.corp:2222/a/b.git', 'git@git.corp:a/b.git', '/srv/repo', 'C:\\repos\\b'].map(remoteKind), ['https', 'ssh', 'ssh', 'local', 'local']);
    assert.deepEqual(['https://ozkan@Git.Corp/a/b.git', 'ssh://git@git.corp:2222/a', 'git@git.corp:a/b.git'].map(remoteHost), ['git.corp', 'git.corp', 'git.corp']);
    assert.deepEqual(['https://ozkan@git.corp/a', 'https://git.corp/a', 'git@git.corp:a/b.git'].map(remoteUser), ['ozkan', undefined, 'git']);
  });

  it('tells a server that wants credentials from other failures', () => {
    assert.equal(failure("fatal: could not read Username for 'https://git.corp': terminal prompts disabled", 'https://git.corp/a.git').auth, 'https');
    // (credential.interactive=false in the person's git settings: a newer git says it so)
    assert.equal(failure('fatal: unable to get password from user', 'https://git.corp/a.git').auth, 'https');
    assert.equal(failure('remote: HTTP Basic: Access denied\nfatal: Authentication failed for', 'https://git.corp/a.git').auth, 'https');
    assert.equal(failure('git@git.corp: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'git@git.corp:a.git').auth, 'ssh');
    assert.equal(failure('Host key verification failed.\nfatal: Could not read from remote repository.', 'git@git.corp:a.git').hostKey, true);
    // SSH's own words, not the three lines git adds after them; alone, they are all there is
    const tail = 'fatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n';
    assert.equal(failure(`git@git.corp: Permission denied (publickey).\r\n${tail}`, 'git@git.corp:a.git').error, 'git@git.corp: Permission denied (publickey).');
    assert.match(failure(tail, 'git@git.corp:a.git').error, /^fatal: Could not read from remote repository\. Please make sure/);
    const net = failure('fatal: unable to access: Could not resolve host: git.corp', 'https://git.corp/a.git');
    assert.deepEqual([net.auth, net.hostKey], [undefined, undefined]);
  });

  it('behind: fetched, counted, pulled (a fast-forward); diverged: counted on both sides', async () => {
    const { seed, project } = repos();
    const up = (await upstreamOf(project)) as Upstream;
    assert.deepEqual([up.branch, up.remote, up.upstream], ['dev', 'origin', 'origin/dev']);
    writeFileSync(join(seed, 'a.txt'), 'two\n');
    git(seed, 'commit', '-qam', 'two');
    git(seed, 'push', '-q');
    assert.deepEqual(await aheadBehind(project), { ahead: 0, behind: 0 }, 'not fetched yet');
    assert.deepEqual(await fetchUpstream(project, up, { askpassDir: tmpProject({}) }), { ok: true });
    assert.deepEqual(await aheadBehind(project), { ahead: 0, behind: 1 });
    assert.equal(lf(readFileSync(join(project, 'a.txt'), 'utf8')), 'one\n', 'a fetch changes no file');
    assert.equal(await fastForward(project), undefined);
    assert.equal(lf(readFileSync(join(project, 'a.txt'), 'utf8')), 'two\n');
    // a commit on each side
    writeFileSync(join(project, 'b.txt'), 'mine\n');
    git(project, 'add', '.');
    git(project, 'commit', '-qm', 'mine');
    writeFileSync(join(seed, 'a.txt'), 'three\n');
    git(seed, 'commit', '-qam', 'three');
    git(seed, 'push', '-q');
    await fetchUpstream(project, up, { askpassDir: tmpProject({}) });
    assert.deepEqual(await aheadBehind(project), { ahead: 1, behind: 1 });
    assert.match((await fastForward(project)) ?? '', /Not possible to fast-forward|fatal/i);
  });

  it('no upstream, no repository: says why', async () => {
    assert.match(((await upstreamOf(tmpProject({ 'a.txt': '' }))) as { none: string }).none, /not a git repository/);
    const p = tmpProject({ 'a.txt': '' }, { git: true });
    git(p, 'add', '.');
    git(p, 'commit', '-qm', 'one');
    assert.match(((await upstreamOf(p)) as { none: string }).none, /has no upstream branch/);
  });

  it('HTTPS: what the user typed reaches the server through git, never in a file', async () => {
    const seen: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      seen.push(req.headers.authorization);
      if (!req.headers.authorization) return res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end();
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/team/app.git`;
      const project = tmpProject({ 'a.txt': '' }, { git: true });
      git(project, 'remote', 'add', 'origin', url);
      const up: Upstream = { branch: 'dev', remote: 'origin', upstream: 'origin/dev', url };
      const asks = await fetchUpstream(project, up, { askpassDir: tmpProject({}) });
      assert.equal(asks.ok ? undefined : asks.auth, 'https', JSON.stringify(asks));
      const r = await fetchUpstream(project, up, { askpassDir: tmpProject({}), secret: { user: 'ozkan', pass: 's3cret!$x' } });
      assert.equal(r.ok, false);
      assert.ok(seen.includes(`Basic ${Buffer.from('ozkan:s3cret!$x').toString('base64')}`), seen.join(' | '));
      assert.ok(!readFileSync(join(project, '.git', 'config'), 'utf8').includes('s3cret'));
    } finally {
      server.close();
    }
  });

  it('HTTPS, Azure DevOps: the secret goes with the first request; refused, git signs in its own way; it is in no command line and in no answer', async () => {
    const seen: Array<string | undefined> = [];
    let takes = true;
    const server = createServer((req, res) => {
      seen.push(req.headers.authorization);
      if (takes && req.headers.authorization) return res.writeHead(404).end();
      // (IIS with Windows sign-in: no Basic)
      res.writeHead(401, { 'www-authenticate': ['Negotiate', 'NTLM'] }).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tfs/Def/Shop/_git/api`;
      const project = tmpProject({ 'a.txt': '' }, { git: true });
      const trace = join(tmpProject({}), 'trace.txt');
      const ask = async () => {
        seen.length = 0;
        const own = process.env.GIT_ASKPASS;
        delete process.env.GIT_ASKPASS;
        process.env.GIT_TRACE = trace;
        try {
          return await netGit(project, url, ['ls-remote', url], { secret: { pass: 's3cret!$x' }, askpassDir: tmpProject({}), timeoutMs: 60_000 });
        } finally {
          delete process.env.GIT_TRACE;
          if (own !== undefined) process.env.GIT_ASKPASS = own;
        }
      };
      const basic = `Basic ${Buffer.from(':s3cret!$x').toString('base64')}`;
      const taken = await ask();
      assert.ok(seen.length && seen.every((x) => x === basic), seen.join(' | '));
      assert.match(taken.stderr, /not found/);
      takes = false;
      // (a program of the person's that asks in a window: git would start it where it has no helper)
      const window = join(tmpProject({}), 'asked.txt');
      const asks = join(tmpProject({}), 'ask.sh');
      writeFileSync(asks, `#!/bin/sh\necho "$1" >> '${window.replaceAll('\\', '/')}'\necho x\n`);
      chmodSync(asks, 0o755);
      git(project, 'config', 'core.askPass', asks.replaceAll('\\', '/'));
      // (Windows sign-in, which a newer git tries by itself after a refusal, and an older one with this setting)
      git(project, 'config', 'http.emptyAuth', 'true');
      const refused = await ask();
      assert.equal(existsSync(window), false, 'nothing is asked in a window');
      assert.deepEqual(seen.filter((x) => x === basic).length, 1, 'refused once');
      assert.equal(seen[0], basic);
      assert.ok(seen.includes(undefined), `once more without it: ${seen.join(' | ')}`);
      assert.equal(failure(refused.stderr, url).auth, 'https', refused.stderr);
      for (const text of [taken.stderr, refused.stderr, readFileSync(trace, 'utf8'), readFileSync(join(project, '.git', 'config'), 'utf8')]) assert.ok(!text.includes('s3cret') && !text.includes(basic.slice(6)), text);
    } finally {
      server.close();
    }
  });

  it('HTTPS, Azure DevOps: a push whose large files git-lfs could not send with two sign-ins goes once more in git\'s own way', async () => {
    const root = tmpProject({}, { prefix: 'k-fresh-lfs-' });
    const bare = join(root, 'Coll', 'Shop', '_git', 'api');
    mkdirSync(bare, { recursive: true });
    git(bare, 'init', '-q', '--bare', '-b', 'dev');
    const server = await gitHttpServer(root, 'oauth2', 's3cret!$x');
    try {
      const url = `${server.url}/Coll/Shop/_git/api`;
      const { project } = repos();
      git(project, 'remote', 'set-url', 'origin', url);
      // what `git lfs pre-push` does: it sends the header of git's settings beside the sign-in the server gave it for the file
      const hook = join(project, '.git', 'hooks', 'pre-push');
      mkdirSync(join(project, '.git', 'hooks'), { recursive: true });
      writeFileSync(hook, `#!/bin/sh\nif git config --get-urlmatch http.extraHeader "$2" >/dev/null; then echo "LFS: Client error: $2/gitlab-lfs/objects/f302/5000" >&2; exit 1; fi\n`);
      chmodSync(hook, 0o755);
      const r = await netGit(project, url, ['push', 'origin', 'dev'], { secret: { user: 'oauth2', pass: 's3cret!$x' }, askpassDir: tmpProject({}), timeoutMs: 60_000 });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(git(bare, 'log', '-1', '--format=%s', 'dev').trim(), 'one');
    } finally {
      await server.close();
    }
  });

  it('HTTPS, GitLab: the secret goes once the server asks, and a wrong one once (some servers lock an account after a few)', async () => {
    const seen: Array<string | undefined> = [];
    const server = createServer((req, res) => {
      seen.push(req.headers.authorization);
      res.writeHead(401, { 'www-authenticate': 'Basic realm="GitLab"' }).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/team/app.git`;
      const r = await netGit(tmpProject({ 'a.txt': '' }, { git: true }), url, ['ls-remote', url], { secret: { user: 'dev', pass: 'wrong' }, askpassDir: tmpProject({}), timeoutMs: 60_000 });
      assert.equal(failure(r.stderr, url).auth, 'https', r.stderr);
      assert.deepEqual(seen, [undefined, `Basic ${Buffer.from('dev:wrong').toString('base64')}`]);
    } finally {
      server.close();
    }
  });

  it('HTTPS: a sign-in of the person\'s own git settings (http.extraHeader) goes on: a server refuses two of them', async () => {
    const seen: string[][] = [];
    const server = createServer((req, res) => {
      const given = req.rawHeaders.filter((_, i, all) => i % 2 && all[i - 1]!.toLowerCase() === 'authorization');
      seen.push(given);
      // (a server that takes the token asks for no other one: here the repository is not there)
      res.writeHead(given.length > 1 ? 400 : given[0] === 'Bearer own' ? 404 : 401).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tfs/Def/Shop/_git/api`;
      const project = tmpProject({ 'a.txt': '' }, { git: true });
      execFileSync('git', ['config', 'http.extraHeader', 'Authorization: Bearer own'], { cwd: project });
      const r = await netGit(project, url, ['ls-remote', url], { secret: { pass: 's3cret' }, askpassDir: tmpProject({}), timeoutMs: 60_000 });
      assert.match(r.stderr, /not found/, JSON.stringify(seen));
      assert.deepEqual(seen.at(-1), ['Bearer own']);
    } finally {
      server.close();
    }
  });

  it('SSH: no passphrase – ssh gives up at once; with the one typed – it reaches ssh through SSH_ASKPASS', { skip: process.platform === 'win32' && 'a shell script as ssh' }, async () => {
    const project = tmpProject({ 'a.txt': '' }, { git: true });
    const fake = join(tmpProject({}), 'fake-ssh.sh');
    writeFileSync(fake, [
      '#!/bin/sh',
      'case "$*" in *BatchMode=yes*) echo "git@fake: Permission denied (publickey)." >&2; exit 255;; esac',
      'p=$("$SSH_ASKPASS" "Enter passphrase for key \'/home/u/.ssh/id_ed25519\': ")',
      'if [ "$p" != "my key phrase" ]; then echo "Load key /home/u/.ssh/id_ed25519: incorrect passphrase supplied to decrypt private key" >&2; exit 255; fi',
      'echo "ERROR: Repository not found." >&2; exit 128',
      '',
    ].join('\n'));
    chmodSync(fake, 0o755);
    git(project, 'config', 'core.sshCommand', fake);
    const up: Upstream = { branch: 'dev', remote: 'origin', upstream: 'origin/dev', url: 'git@fake:team/app.git' };
    git(project, 'remote', 'add', 'origin', up.url);
    const askpassDir = tmpProject({});
    const none = await fetchUpstream(project, up, { askpassDir });
    assert.equal(none.ok ? undefined : none.auth, 'ssh', JSON.stringify(none));
    const wrong = await fetchUpstream(project, up, { askpassDir, secret: { pass: 'nope' } });
    assert.equal(wrong.ok ? undefined : wrong.auth, 'ssh', JSON.stringify(wrong));
    const right = await fetchUpstream(project, up, { askpassDir, secret: { pass: 'my key phrase' } });
    assert.deepEqual([right.ok, right.ok ? undefined : right.auth], [false, undefined], 'the key was taken: the server answered');
    assert.doesNotMatch(right.ok ? '' : right.error, /passphrase|Permission denied/);
  });

  it('SSH: the passphrase script prints the passphrase from the environment only', { skip: process.platform === 'win32' && 'a shell script' }, () => {
    const dir = tmpProject({});
    const script = sshAskpass(dir, 'linux');
    assert.ok(!readFileSync(script, 'utf8').includes('pass phrase'));
    const out = execFileSync(script, ["Enter passphrase for key '/home/u/.ssh/id_ed25519': "], { env: { ...process.env, KURULTAY_SSH_PASS: 'pass phrase %^&' }, encoding: 'utf8' });
    assert.equal(out, 'pass phrase %^&\n');
  });
});
