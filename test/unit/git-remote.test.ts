import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sameServer, signsInTo } from '../../src/integrations/git-host.js';
import { azureWeb, mainRemote, onServer, overHttps, remoteKind, sshRefused, webRefused } from '../../src/util/git-remote.js';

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

  it('the services of Azure DevOps: SSH has a host and an address of its own there', () => {
    const at = 'https://dev.azure.com/acme/Web%20Shop/_git/api';
    for (const ssh of ['git@ssh.dev.azure.com:v3/acme/Web%20Shop/api', 'ssh://git@ssh.dev.azure.com:22/v3/acme/Web%20Shop/api', 'acme@vs-ssh.visualstudio.com:v3/acme/Web%20Shop/api', 'work:v3/Acme/Web%20Shop/api']) {
      const o = overHttps(ssh, { url: 'https://dev.azure.com/acme/', token: 'secret' }, 'raw:api')!;
      assert.equal(o?.url, at, ssh);
      assert.deepEqual(o.args.filter((x) => x !== '-c'), [`url.${at.slice(0, -3)}.insteadOf=${ssh.slice(0, -3)}`, `url.${at}.insteadOf=raw:api`]);
    }
    const ssh = 'git@ssh.dev.azure.com:v3/acme/Shop/api';
    assert.equal(web(ssh, { url: 'https://acme.visualstudio.com', token: 't' }), 'https://acme.visualstudio.com/Shop/_git/api', 'the server as it is written in the settings');
    assert.equal(web(ssh, { repo: 'https://dev.azure.com/acme/Shop/_git/other', token: 't' }), 'https://dev.azure.com/acme/Shop/_git/api');
    assert.equal(web(ssh, { url: 'https://dev.azure.com/other', token: 't' }), undefined, 'another organization');
    assert.equal(web('git@git.corp:v3/a/b/c.git', { url: 'https://git.corp', token: 't' }), 'https://git.corp/v3/a/b/c.git', 'a group of GitLab named v3');
  });

  it('what a refusal looks like – and what is an answer of the server to the push itself', () => {
    assert.ok(sshRefused('git@git.corp: Permission denied (publickey,password).\nfatal: Could not read from remote repository.'));
    assert.ok(!sshRefused('ssh: connect to host git.corp port 22: Connection timed out'));
    assert.ok(webRefused("fatal: Authentication failed for 'https://git.corp/a/b.git/'"));
    assert.ok(webRefused('fatal: unable to get password from user'));
    assert.ok(!webRefused(' ! [rejected]        HEAD -> dev (non-fast-forward)'));
  });
});

describe('the remote of a repository and the server of Settings › Git', () => {
  for (const [url, web] of [
    ['https://acme.visualstudio.com/Shop/_git/api', 'https://dev.azure.com/acme/Shop/_git/api'],
    ['https://me@acme.visualstudio.com/DefaultCollection/Shop/_git/api', 'https://dev.azure.com/acme/Shop/_git/api'],
    [' https://acme.visualstudio.com ', 'https://dev.azure.com/acme'],
    ['git@ssh.dev.azure.com:v3/acme/Shop/api', 'https://dev.azure.com/acme/Shop/_git/api'],
    ['acme@vs-ssh.visualstudio.com:v3/acme/Shop/api', 'https://dev.azure.com/acme/Shop/_git/api'],
    ['work:v3/acme/Shop/api', 'https://dev.azure.com/acme/Shop/_git/api'],
    ['https://acme.visualstudio.com.evil.example/Shop/_git/api', undefined],
    ['https://me@tfs.corp/tfs/DefaultCollection/Shop/_git/api', undefined],
    ['git@git.corp:team/app.git', undefined],
    ['C:\\v3\\a\\b\\c', undefined],
  ] as const) {
    it(`${url} is ${web ?? 'itself'} on the web`, () => assert.equal(azureWeb(url), web ?? url));
  }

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

describe('the credentials of Settings › Git go to their server, and to no other', () => {
  const cases: Array<['gitlab' | 'azure', string, string, boolean, boolean]> = [
    // kind, repository, server of the settings, signs in, is its merge request opened from here
    ['gitlab', 'https://git.corp/team/app.git', 'https://git.corp', true, true],
    ['gitlab', 'https://git.other/team/app.git', 'https://git.corp', false, false],
    ['azure', 'https://tfs.corp/tfs/One/Shop/_git/api', 'https://tfs.corp/tfs/One', true, true],
    ['azure', 'https://tfs.corp/tfs/Two/Shop/_git/api', 'https://tfs.corp/tfs/One', true, false],
    ['azure', 'https://tfs.corp/tfs/One/Shop/_git/api', 'https://tfs.corp', true, false], // (its API needs the collection)
    ['azure', 'https://evil.example/tfs/One/Shop/_git/api', 'https://tfs.corp/tfs/One', false, false],
    ['azure', 'https://me@dev.azure.com/org/Shop/_git/api', 'https://dev.azure.com/org', true, true],
    ['azure', 'https://org.visualstudio.com/Shop/_git/api', 'https://dev.azure.com/Org', true, true],
    ['azure', 'https://dev.azure.com/theirs/Shop/_git/api', 'https://dev.azure.com/org', false, false],
    ['azure', 'https://theirs.visualstudio.com/Shop/_git/api', 'https://org.visualstudio.com', false, false],
  ];
  for (const [kind, url, server, signs, same] of cases) {
    it(`${kind}: ${url}, set up ${server}`, () => assert.deepEqual([signsInTo(kind, url, server), sameServer(kind, url, server)], [signs, same]));
  }
});
