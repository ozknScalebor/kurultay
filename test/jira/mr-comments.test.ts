import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ctl, fake, idle, issue, lines, repoUrl, restartApp, settled, svc, useJiraKit, view } from '../jira-modes-kit.js';
import { CONVENTIONAL, conversationOf, finishInfo, fromServer, onServer, say, turnsDone, write } from './jira-scenario-kit.js';

/**
 * A reviewer comments on the merge request of a Jira issue. Work done by Kurultay alone (Auto): the comment is read by a
 * later pass – after the app was closed and opened again too – fixed on the same branch, answered and resolved. Work
 * done with the developer (Manual): the merge request is theirs to follow – Kurultay does not read it.
 */

useJiraKit();

const iidOf = (branch: string) => fake.mrs.findIndex((m) => m.source_branch === branch) + 1;

describe('Jira: a reviewer\'s comment on the merge request', () => {
  it('Auto: the app closed and opened again; Run all reads the comment, fixes it on the same branch (the same merge request), answers and resolves the thread – once', async () => {
    fake.issues.push(issue('ABC-85', 'Add a greeting', 'Write src/greet.js.'));
    ctl.script = (user, step) => {
      if (/var is not allowed here/.test(user)) return [write('src/greet.js', "export const greet = (n) => `Hello ${n}`;\nexport const LANG = 'en';\n")][step] ?? say('It uses const now.');
      if (/ABC-85: Add a greeting/.test(user)) return [write('src/greet.js', "export var greet = (n) => 'Hello ' + n;\n")][step] ?? say('src/greet.js is written.');
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-85', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-85');
    assert.equal((await view('ABC-85')).row.state, 'mr');
    const branch = 'kurultay/ABC-85';
    const iid = iidOf(branch);
    assert.ok(iid > 0, 'the merge request');
    assert.equal(onServer(branch, 'main').commits.length, 1);
    // the reviewer comments on a line; the developer closes Kurultay and opens it again later
    const d = fake.review.add(iid, 'var is not allowed here – use const', { path: 'src/greet.js', line: 1 });
    await restartApp();
    await svc.call('jira.run', {});
    await idle();
    const v = await view('ABC-85');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const on = onServer(branch, 'main');
    assert.equal(on.commits.length, 2, on.commits.join(' | '));
    assert.match(on.commits[0], CONVENTIONAL);
    assert.deepEqual(on.files, ['src/greet.js']);
    assert.equal(fake.mrs.filter((m) => m.source_branch === branch).length, 1, 'the same merge request');
    const replies = fake.review.replies.filter((r) => r.iid === iid);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].discussion, d);
    assert.match(replies[0].body, /^Done in [0-9a-f]{8}: `src\/greet\.js`\.\n\n— Kurultay$/);
    assert.deepEqual(fake.review.resolved, [{ iid, discussion: d }]);
    // its own reply is not a new request: nothing more
    await svc.call('jira.run', {});
    await idle();
    assert.equal(onServer(branch, 'main').commits.length, 2);
    assert.equal(fake.review.replies.filter((r) => r.iid === iid).length, 1);
  });

  it('Manual: the developer\'s merge request – a reviewer\'s comment is not read by Kurultay, not after the app is opened again, not by Run all', async () => {
    fake.issues.push(issue('ABC-86', 'Add a farewell', 'Write src/bye.js.'));
    ctl.script = (user, step) => (/ABC-86: Add a farewell/.test(user) ? [write('src/bye.js', "export var bye = 'Bye';\n")][step] ?? say('src/bye.js is written.') : /var is wrong/.test(user) ? [write('src/bye.js', 'changed by Kurultay\n')][step] : undefined);
    await svc.call('jira.run', { key: 'ABC-86', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    await turnsDone(await conversationOf('ABC-86'), 1);
    const info = await finishInfo('ABC-86');
    await svc.call('jira.finish', { key: 'ABC-86', files: ['src/bye.js'], message: info.message });
    await settled('ABC-86');
    assert.equal((await view('ABC-86')).row.state, 'mr');
    const branch = 'kurultay/ABC-86';
    const iid = iidOf(branch);
    fake.review.add(iid, 'var is wrong – use const', { path: 'src/bye.js', line: 1 });
    await restartApp();
    await svc.call('jira.run', {});
    await idle();
    assert.ok(!fake.review.reads.includes(iid), 'its discussions are not read');
    assert.equal(fake.review.replies.filter((r) => r.iid === iid).length, 0);
    assert.equal(onServer(branch, 'main').commits.length, 1, 'nothing more on its branch');
  });
});
