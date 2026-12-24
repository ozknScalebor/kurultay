import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mainRemote, onServer, overHttps, remoteKind, sshRefused, webRefused } from '../../src/util/git-remote.js';

describe('the same repository over HTTPS in place of SSH', () => {
  const web = (ssh: string, cfg: Parameters<typeof overHttps>[1], raw?: string) => overHttps(ssh, cfg, raw)?.url;

  it('the address on the server of Settings › Git: GitLab, one under a path, a port of its own, Azure DevOps', () => {
    assert.equal(web('git@git.corp:team/app.git', { url: 'https://git.corp', token: 't' }), 'https://git.corp/team/app.git');
    assert.equal(web('ssh://git@git.corp:2222/team/app.git', { url: 'https://Git.Corp:8443/', token: 't' }), 'https://git.corp:8443/team/app.git');
    assert.equal(web('git@git.corp:team/app.git', { url: 'https://git.corp/gitlab/', password: 'p' }), 'https://git.corp/gitlab/team/app.git');
    assert.equal(web('git@git.corp:team/app.git', { repo: 'https://git.corp/other/x.git', token: 't' }), 'https://git.corp/team/app.git');
    assert.equal(web('ssh://ado.corp:22/tfs/Def/Radar/_git/core', { url: 'https://ado.corp/tfs/Def', token: 't' }), 'https://ado.corp/tfs/Def/Radar/_git/core');
  });

  it('none: another server, no token, no address, not SSH', () => {
    assert.equal(web('git@github.com:a/b.git', { url: 'https://git.corp', token: 't' }), undefined);
    assert.equal(web('git@git.corp:a/b.git', { url: 'https://git.corp' }), undefined);
    assert.equal(web('git@git.corp:a/b.git', { token: 't' }), undefined);
    assert.equal(web('https://git.corp/a/b.git', { url: 'https://git.corp', token: 't' }), undefined);
    assert.equal(remoteKind('C:\\repo'), 'local');
  });

  it('the options are for one command: the address, never the token; the address as the repository has it written too', () => {
    const o = overHttps('git@git.corp:a/b.git', { url: 'https://git.corp', token: 'secret' }, 'corp:b.git')!;
    assert.ok(o.args.includes('url.https://git.corp/.insteadOf=git@git.corp:'));
    assert.ok(o.args.includes('url.https://git.corp/a/b.git.insteadOf=corp:b.git'));
    assert.doesNotMatch(o.args.join(' '), /secret/);
  });

  it('what a refusal looks like – and what is an answer of the server to the push itself', () => {
    assert.ok(sshRefused('git@git.corp: Permission denied (publickey,password).\nfatal: Could not read from remote repository.'));
    assert.ok(!sshRefused('ssh: connect to host git.corp port 22: Connection timed out'));
    assert.ok(webRefused("fatal: Authentication failed for 'https://git.corp/a/b.git/'"));
    assert.ok(!webRefused(' ! [rejected]        HEAD -> dev (non-fast-forward)'));
  });
});

describe('the remote of a repository and the server of Settings › Git', () => {
  it('origin, whatever others there are; else the first one', () => {
    assert.deepEqual([['fork', 'origin'], ['company'], ['b', 'a'], []].map(mainRemote), ['origin', 'company', 'b', 'origin']);
  });

  for (const [url, server, same] of [
    ['git@git.corp:team/app.git', 'https://git.corp', true],
    ['ssh://git@git.corp:2222/team/app.git', 'https://git.corp:8443/gitlab', true],
    ['git@ssh.git.corp:team/app.git', 'https://git.corp', true],
    ['git@git-ssh.dev.corp:team/app.git', 'https://git.dev.corp', true],
    ['git@git:team/app.git', 'https://git.dev.corp', true],
    ['https://git/team/app.git', 'https://git.dev.corp', true],
    // (a name of the person's SSH settings: any server)
    ['work:team/app.git', 'https://git.dev.corp', true],
    ['https://work/team/app.git', 'https://git.dev.corp', false],
    ['git@github.com:team/app.git', 'https://git.dev.corp', false],
    ['git@git.corp:team/app.git', 'https://git.shop', false],
    ['git@10.0.0.5:team/app.git', 'https://10.0.0.6', false],
    ['git@10.0.0.5:team/app.git', 'https://git.dev.corp', false],
  ] as const) {
    it(`${url} is ${same ? '' : 'not '}on ${server}`, () => assert.equal(onServer(url, server), same));
  }
});
