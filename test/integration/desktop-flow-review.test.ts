import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LocalReviewState } from '../../src/desktop/local-review.js';
import type { MockReply } from '../../src/mock/server.js';
import { secondLook } from '../desktop-agent.js';
import { ctl, git, restartApp, session, svc, until, useJiraKit } from '../jira-modes-kit.js';
import { say, turnsDone, write } from '../jira/jira-scenario-kit.js';
import { begin, PLACES, state, stopAndRun, subjects, type Work } from './flow-kit.js';

/**
 * A local review of what was made in the person's folder – beside a session of its project, or by a Jira issue worked on
 * In project: Apply and Fix with AI go back to the conversation that made it, and it goes on there as before (the
 * scenarios of the review itself: desktop-local-review-flow.test.ts).
 */

type Answer = LocalReviewState & { session: string };

/** a review of the folder with two findings in src/one.js: the first has a fix */
async function review(w: Work): Promise<LocalReviewState> {
  const had = ctl.script;
  const found: MockReply[] = [
    { content: '', toolCall: { name: 'kurultay_review_comment', args: { path: 'src/one.js', line: 1, severity: 'minor', comment: 'ONE is one.', suggestion: 'export const ONE = 11;' } } },
    { content: '', toolCall: { name: 'kurultay_review_comment', args: { path: 'src/one.js', line: 1, severity: 'minor', comment: 'Say what it is for.' } } },
  ];
  ctl.script = (user, step, last, model) => (/You review a change in a project/.test(user) ? found[step] ?? say('Read.') : secondLook(user) ?? had(user, step, last, model));
  await svc.call('local.start', { root: w.root });
  const st = await until(async () => {
    const { review: r } = (await svc.call('local.get', { root: w.root })) as { review: LocalReviewState | null };
    return r && r.status !== 'running' ? r : undefined;
  }, 60_000, 'the review');
  assert.deepEqual([st.error, st.findings.length], [undefined, 2]);
  return st;
}
const apply = (w: Work) => svc.call('local.apply', { root: w.root, finding: 'f1' }) as Promise<Answer>;
const toAgent = (w: Work) => svc.call('local.toAgent', { root: w.root, finding: 'f2' }) as Promise<Answer>;

useJiraKit();

describe('one flow: a local review goes back to the conversation that made the change', () => {
  for (const place of PLACES.slice(0, 2)) {
    it(`${place}: applied there, weighed there – also when the app was opened again – and Commit asks for the branch as before; pushed, the review is done`, async () => {
      const w = await begin(place);
      assert.equal((await review(w)).session, w.session);
      assert.equal((await apply(w)).session, w.session);
      assert.deepEqual((await session(w.session) as { local?: unknown }).local, { root: w.root, total: 2, left: 1 }, 'the way back to the review');
      await restartApp();
      ctl.script = (user, step) => (/found this:/.test(user) ? (step === 0 ? write('src/one.js', 'too early\n') : say('Right: a comment would help.')) : /do it/.test(user) ? (step === 0 ? write('src/one.js', '// the one\nexport const ONE = 11;\n') : say('Done.')) : undefined);
      assert.equal((await toAgent(w)).session, w.session);
      let s = await turnsDone(w.session, 3);
      assert.deepEqual([s.turns.at(-1)!.weigh, s.turns.at(-1)!.answer, git(w.root, 'status', '--porcelain', '--untracked-files=all', 'src')], [true, 'Right: a comment would help.', '?? src/one.js']);
      await svc.call('sessions.send', { id: w.session, text: 'do it' });
      s = await turnsDone(w.session, 4);
      assert.deepEqual((s as { local?: unknown }).local, { root: w.root, total: 2, left: 0 });
      const { ask } = await w.commit('src/one.js', 'feat: one');
      assert.deepEqual([ask?.for, ask?.on], ['commit', w.home]);
      const name = `feature/reviewed-${w.n}`;
      assert.equal((await w.commit('src/one.js', 'feat: one', { name, on: w.home })).ok, true);
      const p = await w.call('git.push');
      assert.deepEqual([p.ok, p.ask], [true, undefined], p.error);
      assert.match(p.text ?? '', /The local review is done\.$/);
      assert.deepEqual(subjects(`${w.home}..${name}`), ['feat: one']);
    });
  }

  it('In project: not while the folder is on another branch, and not once the work is closed – a conversation of the review\'s own', async () => {
    const w = await begin('In project');
    const aside = `mine/aside-${w.n}`;
    git(w.root, 'switch', '-q', '-c', aside);
    assert.equal((await review(w)).session, undefined, 'the person\'s other work');
    git(w.root, 'switch', '-q', w.home);
    assert.equal((await review(w)).session, w.session);
    git(w.root, 'switch', '-q', aside);
    assert.equal((await review(w)).session, undefined, 'also when the review before was the issue\'s');
    git(w.root, 'switch', '-q', w.home);
    await stopAndRun(w);
    assert.equal((await review(w)).session, w.session, 'stopped and run again');
    await svc.call('jira.finish', { key: w.key });
    assert.equal(await state(w.key!), 'nochange');
    assert.equal((await review(w)).session, undefined);
    const own = await apply(w);
    assert.notEqual(own.session, w.session);
    assert.equal(((await session(own.session)) as { jira?: unknown }).jira, undefined);
  });
});
