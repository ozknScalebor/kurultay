import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { repoName } from '../../src/desktop/service.js';

/** A repository as the app names it in its lists and details – not its address ("///tmp/x/app" was shown). */
describe('repoName', () => {
  it('a server: its group and name; ssh too; without .git', () => {
    assert.equal(repoName('https://gitlab.local/team/app.git'), 'team/app');
    assert.equal(repoName('https://gitlab.local/group/sub/app'), 'group/sub/app');
    assert.equal(repoName('git@gitlab.local:team/app.git'), 'team/app');
  });

  it('a file: URL, a local folder (Linux, Windows): the folder\'s name', () => {
    assert.equal(repoName('file:///tmp/k-ui-remote-6vGC8s/app.git'), 'app');
    assert.equal(repoName('file:///tmp/k-ui-remote-6vGC8s/app'), 'app');
    assert.equal(repoName('/home/me/work/app/'), 'app');
    assert.equal(repoName('C:\\work\\app'), 'app');
  });

  it('nothing: nothing', () => {
    assert.equal(repoName(undefined), undefined);
    assert.equal(repoName(''), undefined);
  });
});
