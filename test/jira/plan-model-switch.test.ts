import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { asked, bare, ctl, fake, git, issue, repoUrl, SECOND, session, settled, svc, THIRD, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';
import { tmpProject } from '../helpers.js';
import { conversationOf, finishInfo, fromServer, say, turnsDone, write } from './jira-scenario-kit.js';

/**
 * A plan is made on one model, the model of the conversation is changed, and "do steps 1 and 3 of the plan" is
 * written: the new model does it – it is given the plan (the conversation goes on, not a new one), does only those
 * steps, and every later request of the conversation goes to it. In a project session and in a Manual Jira issue.
 * Changing the model while a turn works: that turn ends on its model, the next one is on the new one.
 */

useJiraKit();

type Turn = { text: string; model?: string; answer?: string; result?: { files: Array<{ path: string }> } };
const PLAN = '1. Add src/a.js with `export const a = 1;`\n2. Add src/b.js with `export const b = 2;`\n3. Add src/c.js with `export const c = 3;`';

/** the stand-in agent: a plan for the asking message (changes nothing), steps 1 and 3 for the doing one – on any model */
function planScript(asks: RegExp) {
  ctl.script = (user, step) => {
    if (asks.test(user)) return step === 0 ? say(`Here is the plan:\n\n${PLAN}`) : undefined;
    if (/Do steps 1 and 3 of the plan/.test(user)) return [write('src/a.js', 'export const a = 1;\n'), write('src/c.js', 'export const c = 3;\n')][step] ?? say('Steps 1 and 3 are done; step 2 is left.');
    if (/One more file/.test(user)) return [write('src/d.js', 'export const d = 4;\n')][step] ?? say('src/d.js is added.');
    return undefined;
  };
}

/** the requests of one turn: the ones whose last message is it */
const requestsOf = (text: RegExp, from: number) => asked.slice(from).filter((a) => text.test(a.user));

describe('a plan, then another model, then "do steps 1 and 3 of the plan"', () => {
  it('a project session: the plan on the first model; the model changed; the steps done by the new one – with the plan in what it is given; only steps 1 and 3; it stays on the new model', async () => {
    await useModels(['mock-coder-strong', SECOND, THIRD], (cfg) => (cfg.maxConcurrency = 4));
    const root = tmpProject({ 'README.md': '# app\n' }, { git: true, prefix: 'k-plan-switch-' });
    planScript(/Make a plan for three files/);
    const mark = asked.length;
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Make a plan for three files', model: 'mock-coder-strong' })) as { id: string };
    const s1 = await turnsDone(id, 1);
    const plan = s1.turns[0] as Turn;
    assert.match(plan.answer ?? '', /1\. Add src\/a\.js[\s\S]*3\. Add src\/c\.js/);
    assert.equal(plan.result?.files.length ?? 0, 0, 'a plan changes nothing');
    assert.deepEqual([...new Set(requestsOf(/Make a plan for three files/, mark).map((a) => a.model))], ['mock-coder-strong']);
    // the model of the conversation is changed
    assert.deepEqual(await svc.call('sessions.setModel', { id, model: SECOND }), { model: SECOND });
    const mark2 = asked.length;
    await svc.call('sessions.send', { id, text: 'Do steps 1 and 3 of the plan' });
    const s2 = await turnsDone(id, 2);
    const t2 = s2.turns[1] as Turn;
    // done by the new model, every request of the turn
    const reqs = requestsOf(/Do steps 1 and 3 of the plan/, mark2);
    assert.ok(reqs.length >= 3, `${reqs.length} requests`);
    assert.deepEqual([...new Set(reqs.map((a) => a.model))], [SECOND]);
    assert.equal(t2.model, SECOND);
    // the plan is in what the new model was given: the conversation goes on
    assert.match(reqs[0].all, /Add src\/b\.js with `export const b = 2;`/, 'the plan reaches the new model');
    // only steps 1 and 3
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'export const a = 1;\n');
    assert.equal(readFileSync(join(root, 'src/c.js'), 'utf8'), 'export const c = 3;\n');
    assert.equal(existsSync(join(root, 'src/b.js')), false, 'step 2 is not done');
    assert.deepEqual(t2.result?.files.map((f) => f.path).sort(), ['src/a.js', 'src/c.js']);
    // the next message stays on the new model
    const mark3 = asked.length;
    await svc.call('sessions.send', { id, text: 'One more file' });
    await turnsDone(id, 3);
    assert.deepEqual([...new Set(requestsOf(/One more file/, mark3).map((a) => a.model))], [SECOND]);
  });

  it('changed while a turn works: that turn ends on its model, the next one is on the new model', async () => {
    const root = tmpProject({ 'README.md': '# app\n' }, { git: true, prefix: 'k-plan-switch-live-' });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    ctl.script = (user, step) => (/Slow work/.test(user) ? [{ ...write('src/slow.js', 'x\n'), after: held }][step] ?? say('done slowly') : /Then this/.test(user) ? [write('src/then.js', 'y\n')][step] ?? say('done') : undefined);
    const mark = asked.length;
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Slow work', model: 'mock-coder-strong' })) as { id: string };
    await until(() => requestsOf(/Slow work/, mark).length > 0 || undefined, 60_000, 'the slow turn at its model');
    await svc.call('sessions.setModel', { id, model: THIRD });
    release();
    await turnsDone(id, 1);
    assert.deepEqual([...new Set(requestsOf(/Slow work/, mark).map((a) => a.model))], ['mock-coder-strong'], 'the running turn ends on its model');
    const mark2 = asked.length;
    await svc.call('sessions.send', { id, text: 'Then this' });
    const s = await turnsDone(id, 2);
    assert.deepEqual([...new Set(requestsOf(/Then this/, mark2).map((a) => a.model))], [THIRD]);
    assert.equal((s.turns[1] as Turn).model, THIRD);
  });

  it('a Manual Jira issue: the plan on the model the work took; the model changed in its conversation; steps 1 and 3 by the new model, with the plan given; Create merge request hands on only them', async () => {
    fake.issues.push(issue('PLN-1', 'Three files', 'Make a plan for the three files, change nothing yet.'));
    planScript(/PLN-1: Three files/);
    const mark = asked.length;
    await svc.call('jira.run', { key: 'PLN-1', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    const sid = await conversationOf('PLN-1');
    const s1 = await turnsDone(sid, 1);
    assert.match((s1.turns[0] as Turn).answer ?? '', /1\. Add src\/a\.js/);
    const first = requestsOf(/PLN-1: Three files/, mark)[0]?.model;
    assert.ok(first);
    // another model than the one the plan was made on
    const other = [SECOND, THIRD, 'mock-coder-strong'].find((m) => m !== first)!;
    await svc.call('sessions.setModel', { id: sid, model: other });
    const mark2 = asked.length;
    await svc.call('sessions.send', { id: sid, text: 'Do steps 1 and 3 of the plan' });
    const s2 = await turnsDone(sid, 2);
    const reqs = requestsOf(/Do steps 1 and 3 of the plan/, mark2);
    assert.deepEqual([...new Set(reqs.map((a) => a.model))], [other], `planned on ${first}, done on ${other}`);
    assert.equal((s2.turns[1] as Turn).model, other);
    assert.match(reqs[0].all, /Add src\/b\.js with `export const b = 2;`/, 'the plan reaches the new model');
    assert.equal(existsSync(join(s2.project, 'src/b.js')), false);
    // Create merge request: only steps 1 and 3
    const info = await finishInfo('PLN-1');
    assert.deepEqual(info.files.map((f) => f.path).sort(), ['src/a.js', 'src/c.js']);
    await svc.call('jira.finish', { key: 'PLN-1', files: ['src/a.js', 'src/c.js'], message: info.message });
    await settled('PLN-1');
    assert.equal((await view('PLN-1')).row.state, 'mr');
    const branch = fake.mrs.find((m) => m.source_branch.includes('PLN-1'))!.source_branch;
    assert.deepEqual(git(bare, 'diff', '--name-only', `main...${branch}`).split('\n').filter(Boolean).sort(), ['src/a.js', 'src/c.js']);
    // the conversation keeps the chosen model
    assert.equal((await session(sid) as { model?: string }).model, other);
  });
});
