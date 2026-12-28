import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sameRepo } from '../../src/desktop/same-repo.js';

/** Is a folder's remote the merge request's repository? A "no" downloads a second copy of a project that is open. */
describe('the remote of a folder and the repository of a merge request', () => {
  const same = (remote: string, url: string, path = 'team/app') => sameRepo('gitlab', remote, { path, urls: [url] });

  it('a repository on the disk: its address and its folder, on Windows too, with a space or a ~ in it', () => {
    assert.equal(same('/tmp/x/app.git', 'file:///tmp/x/app.git'), true);
    assert.equal(same('D:/a/_temp/app.git', 'file:///D:/a/_temp/app.git'), true);
    assert.equal(same('D:\\a\\_temp\\app.git', 'file:///D:/a/_temp/app.git'), true);
    assert.equal(same('C:\\Users\\RUNNER~1\\app.git', 'file:///C:/Users/RUNNER%7E1/app.git'), true);
    assert.equal(same('/tmp/my work/app.git', 'file:///tmp/my%20work/app.git'), true);
    assert.equal(same('E:/a/_temp/app.git', 'file:///D:/a/_temp/app.git'), false, 'another drive');
    assert.equal(same('/tmp/100%/app.git', 'file:///tmp/100%/app.git'), true, 'a % that is no code');
  });

  it('a server: with and without credentials, .git, by SSH; not another project, not the same path on another server', () => {
    const url = 'https://git.corp/team/app.git';
    assert.equal(same('https://ali:secret@git.corp/team/app', url), true);
    assert.equal(same('https://ali:p%40ss%2Fw@git.corp/team/app.git', url), true);
    assert.equal(same('git@git.corp:team/app.git', url), true);
    assert.equal(same('ssh://git@git.corp:2222/team/app.git', url), true);
    assert.equal(same('https://git.corp/team/app2.git', url), false);
    assert.equal(same('https://mirror.corp/team/app.git', url), false);
  });

  it('Azure DevOps: every address of the repository; the same names in another organization or collection are another repository', () => {
    const at = (server: string, path: string, remote: string) => sameRepo('azure', remote, { path, urls: [`${server}/${path.replace('/', '/_git/')}`] }, server);
    const cloud = 'https://dev.azure.com/acme';
    for (const own of ['https://acme@dev.azure.com/acme/Shop/_git/api', 'https://acme.visualstudio.com/Shop/_git/api', 'https://acme.visualstudio.com/DefaultCollection/shop/_git/API', 'git@ssh.dev.azure.com:v3/acme/Shop/api', 'acme@vs-ssh.visualstudio.com:v3/acme/Shop/api', 'work:v3/acme/Shop/api']) assert.equal(at(cloud, 'Shop/api', own), true, own);
    for (const other of ['https://dev.azure.com/other/Shop/_git/api', 'https://other.visualstudio.com/Shop/_git/api', 'git@ssh.dev.azure.com:v3/other/Shop/api', 'https://dev.azure.com/acme/Shop2/_git/api']) assert.equal(at(cloud, 'Shop/api', other), false, other);
    const own = 'https://tfs.corp/tfs/DefaultCollection';
    assert.equal(at(own, 'Shop/api', 'ssh://tfs.corp:22/tfs/DefaultCollection/Shop/_git/api'), true);
    assert.equal(at(own, 'Shop/api', 'https://tfs.corp/tfs/Archive/Shop/_git/api'), false);
    assert.equal(at(own, 'Shop/Shop', `${own}/_git/Shop`), true, 'a repository named as its project');
  });
});
