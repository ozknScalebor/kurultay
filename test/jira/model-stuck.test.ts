/**
 * A model that does not answer in the Jira works. Automatic: nobody watches, so the work goes on by itself with the
 * model the fewest works use, the fastest of those – after a while without an answer, at once on an error – whether
 * the model was chosen or Auto's, with everything said and done so far. Manual: the person is asked, as in a session,
 * and the model they pick is the issue's from then on.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import type { MockReply } from '../../src/mock/server.js';
import { asked, ctl, idle, issue, fake, lines, repoUrl, restartApp, SECOND, session, svc, SVC_OPTS, THIRD, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';
import { conversationOf, fromServer, onServer, write } from './jira-scenario-kit.js';

Object.assign(SVC_OPTS, { modelSlowMs: 800, modelRetryMs: 1500 });
useJiraKit();

const FIRST = 'mock-coder-strong';
const HANG = { hangMs: 60_000 } as MockReply;
const FAIL = { status: 500, error: 'the server is down' } as MockReply;
type Stuck = { run: string; text: string; others: Array<{ key: string; name: string }> };
const src = () => fromServer(repoUrl(), 'main');
const of = (re: RegExp) => asked.filter((a) => re.test(a.user));

describe('a model that does not answer: the automatic Jira work goes on by itself', () => {
  before(() => useModels([FIRST, SECOND]));

  for (const [n, chosen, bad] of [[1, false, HANG], [2, true, HANG], [3, false, FAIL], [4, true, FAIL]] as const) {
    it(`${chosen ? 'a model chosen for the issue' : 'Auto'}, ${bad === HANG ? 'silent' : 'an error'} in the middle: the other model ends the work, with what was done so far`, async () => {
      const key = `ABC-9${n}`;
      const title = new RegExp(`${key}: Goes on`);
      fake.issues.push(issue(key, 'Goes on', `Write one${n}.txt and two${n}.txt.`));
      ctl.script = (user, step, _last, model) => {
        if (!title.test(user)) return undefined;
        if (step === 0) return write(`one${n}.txt`, 'one\n');
        if (model === FIRST) return bad;
        return step === 1 ? write(`two${n}.txt`, 'two\n') : undefined;
      };
      await svc.call('jira.run', { key, source: src(), mode: 'auto', ...(chosen ? { model: FIRST } : {}) });
      const sid = await conversationOf(key);
      let question = false;
      await until(async () => {
        question ||= !!(await session(sid) as { stuck?: Stuck }).stuck;
        return (await view(key)).row.state !== 'running';
      }, 60_000, 'the end of the work');
      await idle();
      assert.equal((await view(key)).row.state, 'mr', (await view(key)).row.detail);
      assert.equal(question, false, 'nobody is asked');
      assert.deepEqual(onServer(`kurultay/${key}`, 'main').files, [`one${n}.txt`, `two${n}.txt`]);
      const second = of(title).filter((a) => a.model === SECOND);
      assert.ok(second.length >= 2);
      assert.match(second[0].all, new RegExp(`Write one${n}\\.txt`), 'the conversation went with it');
      const s = await session(sid);
      assert.ok(lines(s.turns[0].log).some((l) => new RegExp(`works on ${SECOND} – not on ${FIRST}: `).test(l)), 'said in its log');
      assert.equal(of(title)[0].model, FIRST);
    });
  }

  it('the free model takes over before one another work uses', async () => {
    await useModels([FIRST, SECOND, THIRD]);
    fake.issues.push(issue('ABC-95', 'Goes free', 'Write free.txt.'));
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    ctl.script = (user, step, _last, model) => {
      if (/Hold the second/.test(user)) return { content: 'held', after: gate };
      if (!/ABC-95: Goes free/.test(user)) return undefined;
      if (model === FIRST) return FAIL;
      return step === 0 ? write('free.txt', 'x\n') : undefined;
    };
    const { tmpProject } = await import('../helpers.js');
    await svc.call('sessions.start', { project: tmpProject({ 'n.txt': 'n\n' }), text: 'Hold the second', model: SECOND });
    await until(() => of(/Hold the second/).length > 0, 30_000, 'the session on the second model');
    await svc.call('jira.run', { key: 'ABC-95', source: src(), mode: 'auto', model: FIRST });
    await idle();
    assert.equal((await view('ABC-95')).row.state, 'mr');
    assert.deepEqual([...new Set(of(/ABC-95: Goes free/).map((a) => a.model))], [FIRST, THIRD]);
    open();
  });
});

describe('a model that does not answer: the manual Jira work asks the person', () => {
  for (const [n, chosen, bad] of [[6, false, HANG], [7, true, FAIL]] as const) {
    it(`${chosen ? 'a chosen model, an error' : 'Auto, silent'}: asked in the conversation; the model picked is the issue's from then on`, async () => {
      if (n === 7) await restartApp();
      await useModels([FIRST, SECOND]);
      const key = `ABC-9${n}`;
      const title = new RegExp(`${key}: By hand`);
      fake.issues.push(issue(key, 'By hand', `Write hand${n}.txt.`));
      ctl.script = (user, step, _last, model) => {
        if (!title.test(user)) return undefined;
        if (model === FIRST) return bad;
        return step === 0 ? write(`hand${n}.txt`, 'x\n') : undefined;
      };
      await svc.call('jira.run', { key, source: src(), mode: 'manual', ...(chosen ? { model: FIRST } : {}) });
      const sid = await conversationOf(key);
      const q = await until(async () => ((await session(sid)) as { stuck?: Stuck }).stuck, 30_000, 'the question');
      assert.match(q.text, chosen ? /does not answer: / : /has not answered for /);
      assert.equal(of(title).filter((a) => a.model === SECOND).length, 0, 'it did not move by itself');
      await svc.call('models.answer', { run: q.run, model: q.others.find((o) => o.name === SECOND)!.key });
      const s = await until(async () => {
        const x = await session(sid);
        return x.running ? undefined : x;
      }, 60_000, 'the end of the turn');
      assert.equal(s.turns[0].result?.status, 'done', s.turns[0].result?.error);
      assert.equal(s.model, SECOND);
      assert.equal((await svc.call('jira.issue', { key }) as { model?: string }).model, SECOND, 'the issue\'s model too');
      await svc.call('jira.stop', { key }).catch(() => undefined);
    });
  }
});
