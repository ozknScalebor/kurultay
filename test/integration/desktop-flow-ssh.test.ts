import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { gitHttpServer } from '../git-http-server.js';
import { tmpProject } from '../helpers.js';
import { bare, fake, git, useJiraKit, useModels } from '../jira-modes-kit.js';
import { begin, branch, mrOf, onServer, PLACES, subjects, tip, type Work } from './flow-kit.js';

/**
 * Push and Create merge request of the one flow (flow-kit.ts) when the repository is reached by SSH and the server
 * refuses the key. The order is the same everywhere: the repository's own address with the person's key, the same
 * repository over HTTPS with the token of Settings › Git, then the passphrase is asked in the panel. (A clone is made
 * by the address of the settings: not by SSH here.)
 */

useJiraKit();

const MINE = PLACES.slice(0, 3);

describe('one flow: the server refuses the SSH key', { skip: process.platform === 'win32' && 'a shell script as ssh' }, () => {
  const was = process.env.GIT_SSH_COMMAND;
  after(() => {
    if (was === undefined) delete process.env.GIT_SSH_COMMAND;
    else process.env.GIT_SSH_COMMAND = was;
  });
  /** an SSH that takes only the passphrase `my key phrase`, then runs what git asks for on the server's folder */
  function fakeSsh(): { calls: () => number } {
    const dir = tmpProject({}, { prefix: 'k-ssh-' });
    const script = join(dir, 'ssh.sh');
    writeFileSync(script, [
      '#!/bin/sh',
      `echo x >> '${join(dir, 'calls')}'`,
      'p=""; [ -n "$KURULTAY_SSH_PASS" ] && p=$("$SSH_ASKPASS" "Enter passphrase: ")',
      'if [ "$p" != "my key phrase" ]; then echo "git@127.0.0.1: Permission denied (publickey,password)." >&2; exit 255; fi',
      'for last; do :; done',
      `cd '${dirname(bare)}' && eval "$last"`,
      '',
    ].join('\n'));
    chmodSync(script, 0o755);
    process.env.GIT_SSH_COMMAND = script;
    return { calls: () => (existsSync(join(dir, 'calls')) ? readFileSync(join(dir, 'calls'), 'utf8').split('\n').length - 1 : 0) };
  }
  /** a work in a folder whose remote is the SSH address (`user`: a passphrase is known by the user and the host) */
  const reached = async (place: (typeof PLACES)[number], user: string, host = '127.0.0.1') => {
    const ssh = (dir: string) => void git(dir, 'remote', 'set-url', 'origin', `${user}@${host}:${basename(bare)}`);
    // (a session's first turn fetches, and asks for the passphrase in the conversation: that is another question)
    if (place !== 'project session') return begin(place, ssh);
    const w = await begin(place);
    ssh(w.root);
    return w;
  };
  const refused = (r: Awaited<ReturnType<Work['call']>>) => {
    assert.deepEqual([r.ok, r.ask, r.auth, r.host], [false, undefined, 'ssh', '127.0.0.1'], JSON.stringify(r).slice(0, 600));
    assert.match(r.error ?? '', /Permission denied \(publickey,password\)/);
  };

  for (const [i, place] of MINE.entries()) {
    it(`${place}: no way over HTTPS – Push asks for the passphrase, a wrong one again; the right one sends, and nothing is asked twice, in another work on that server neither`, async () => {
      fakeSsh();
      const w = await reached(place, `push${i}`);
      const from = tip(w.home);
      const name = branch(w, `ssh-${w.n}`);
      assert.equal((await w.commit('src/one.js', 'feat: one', { name })).ok, true, 'a commit asks for nothing');
      refused(await w.call('git.push'));
      const wrong = await w.call('git.push', { pass: 'nope' });
      refused(wrong);
      assert.doesNotMatch(JSON.stringify(wrong), /nope/);
      refused(await w.call('git.push'));
      assert.ok(!onServer(name), 'nothing was sent');
      const p = await w.call('git.push', { pass: 'my key phrase' });
      assert.equal(p.ok, true, p.error);
      assert.deepEqual([subjects(`${w.home}..${name}`), tip(w.home)], [['feat: one'], from]);
      await w.commit('two.js', 'feat: two');
      const m = await w.call('git.request');
      assert.deepEqual([m.ok, m.auth], [true, undefined], m.error);
      assert.deepEqual([mrOf(name)?.target_branch, subjects(`${w.home}..${name}`)], [w.home, ['feat: two', 'feat: one']]);
      // another work whose repository is on that server: known now
      const b = await reached(place, `push${i}`);
      await b.commit('src/one.js', 'feat: one', { stay: true });
      const s = await b.call('git.push');
      assert.deepEqual([s.ok, s.auth], [true, undefined], s.error);
      assert.doesNotMatch(git(w.root, 'config', '--list') + git(b.root, 'config', '--list'), /my key phrase/);
    });

    it(`${place}: Create merge request asks for it itself – pressed again with the same answer it goes on, one branch and one merge request`, async () => {
      fakeSsh();
      const w = await reached(place, `create${i}`);
      git(w.root, 'add', 'src/one.js');
      git(w.root, 'commit', '-qm', 'feat: by hand');
      const name = branch(w, `ssh-${w.n}`);
      assert.equal((await w.call('git.request')).ask?.for, 'create', 'the branch first');
      refused(await w.call('git.request', { name }));
      assert.deepEqual([mrOf(name), onServer(name), (await w.status()).flow.branch], [undefined, false, name], 'the branch is known, nothing was sent');
      refused(await w.call('git.request', { name, pass: 'nope' }));
      const m = await w.call('git.request', { name, pass: 'my key phrase' });
      assert.equal(m.ok, true, m.error);
      assert.deepEqual([mrOf(name)?.target_branch, subjects(`${w.home}..${name}`)], [w.home, ['feat: by hand']]);
      assert.equal(fake.posts.filter((x) => x.source_branch === name).length, 1);
    });

    it(`${place}: staying on a branch of one's own: the same answer comes with the passphrase – the commits are where they were, and go there`, async () => {
      fakeSsh();
      const w = await reached(place, `stay${i}`);
      const name = `mine/ssh-${w.n}`;
      assert.equal((await w.call('git.branch', { name })).ok, true);
      git(w.root, 'add', 'src/one.js');
      git(w.root, 'commit', '-qm', 'feat: by hand');
      const [mine, from] = [tip(w.home, w.root), tip(w.home)];
      assert.equal((await w.call('git.push')).ask?.on, name, 'the branch first');
      const answer = { stay: true, on: name };
      refused(await w.call('git.push', answer));
      refused(await w.call('git.push', { ...answer, pass: 'nope' }));
      const p = await w.call('git.push', { ...answer, pass: 'my key phrase' });
      assert.deepEqual([p.ok, p.status.branch, p.status.flow.branch], [true, name, name], p.error);
      assert.deepEqual([subjects(`${w.home}..${name}`), tip(w.home), tip(w.home, w.root)], [['feat: by hand'], from, mine]);
    });
  }

  it('the token of Settings › Git over HTTPS in its place, in every place: nothing asked, the merge request opened, the repository\'s address stays; SSH is not tried again', async () => {
    const ssh = fakeSsh();
    // the server of the settings: its repositories behind the token, its API beside them
    const web = await gitHttpServer(dirname(bare), 'oauth2', 'gl');
    const front = createServer((req, res) => {
      const to = new URL(req.url ?? '/', (req.url ?? '').includes('.git/') ? web.url : fake.url);
      req.pipe(request(to, { method: req.method, headers: { ...req.headers, host: to.host } }, (r) => {
        res.writeHead(r.statusCode ?? 500, r.headers);
        r.pipe(res);
      }));
    });
    await new Promise<void>((r) => front.listen(0, '127.0.0.1', () => r()));
    try {
      await useModels(['mock-coder-strong'], (cfg) => ((cfg.gitlab as Record<string, unknown>).url = `http://localhost:${(front.address() as AddressInfo).port}`));
      for (const place of MINE) {
        const w = await reached(place, 'git', 'localhost');
        const name = branch(w, `https-${w.n}`);
        await w.commit('src/one.js', 'feat: one', { name });
        const p = await w.call('git.push');
        assert.deepEqual([p.ok, p.auth], [true, undefined], `${place}: ${p.error}`);
        assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: one']);
        await w.commit('two.js', 'feat: two');
        const m = await w.call('git.request');
        assert.equal(m.ok, true, `${place}: ${m.error}`);
        assert.deepEqual([mrOf(name)?.target_branch, subjects(`${w.home}..${name}`)], [w.home, ['feat: two', 'feat: one']]);
        assert.equal(git(w.root, 'config', '--get', 'remote.origin.url'), `git@localhost:${basename(bare)}`);
        assert.doesNotMatch(git(w.root, 'config', '--list', '--local'), /insteadof|oauth2|gl@/i);
      }
      assert.ok(ssh.calls() > 0, 'their key first');
    } finally {
      front.close();
      front.closeAllConnections();
      await web.close();
      await useModels(['mock-coder-strong']);
    }
  });
});
