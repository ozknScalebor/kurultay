import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { mrRefOf } from '../../src/integrations/jira-worker.js';

/** The merge request of an issue's work: saved with it, or – work of an earlier version – the followed one, or its address. */
describe('mrRefOf', () => {
  it('the one saved first; then the one whose comments are followed; then the address – GitLab and Azure DevOps', () => {
    const saved = { repo: 'https://gl/team/app.git', iid: 3 };
    assert.deepEqual(mrRefOf({ mrRef: saved, mrNotes: { repo: 'x', iid: 9 }, mr: 'https://gl/team/app/-/merge_requests/5' }), saved);
    assert.deepEqual(mrRefOf({ mrNotes: { repo: 'https://gl/team/app.git', iid: 9 }, mr: 'https://gl/team/app/-/merge_requests/5' }), { repo: 'https://gl/team/app.git', iid: 9 });
    assert.deepEqual(mrRefOf({ mr: 'https://gl/team/app/-/merge_requests/5' }), { repo: 'https://gl/team/app', iid: 5 });
    assert.deepEqual(mrRefOf({ mr: 'http://gl:8080/group/sub/app/-/merge_requests/12/' }), { repo: 'http://gl:8080/group/sub/app', iid: 12 });
    assert.deepEqual(mrRefOf({ mr: 'https://az/tfs/Coll/Proj/_git/Repo/pullrequest/41' }), { repo: 'https://az/tfs/Coll/Proj/_git/Repo', iid: 41 });
    assert.deepEqual(mrRefOf({ mr: 'HTTPS://GL/team/app/-/MERGE_REQUESTS/6' }), { repo: 'HTTPS://GL/team/app', iid: 6 });
  });

  it('none: no address, a new merge request page (no number), something else', () => {
    assert.equal(mrRefOf({}), undefined);
    assert.equal(mrRefOf({ mr: 'https://gl/team/app/-/merge_requests/new?merge_request%5Bsource_branch%5D=x' }), undefined);
    assert.equal(mrRefOf({ mr: 'merge request' }), undefined);
    assert.equal(mrRefOf({ mr: 'https://gl/team/app/-/merge_requests/5/diffs' }), undefined);
  });
});
