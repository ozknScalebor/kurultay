/**
 * The model of one Jira issue, chosen in Run's window: Auto and Manual work on it, it is kept for the issue (a later
 * run, the queue), and nothing chosen is the one of the settings – else the best free one.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { modelFor, readChoice } from '../../src/integrations/jira-worker.js';
import { asked, ctl, fake, home, idle, issue, repoUrl, SECOND, session, settled, svc, THIRD, until, useJiraKit, useModels, view } from '../jira-modes-kit.js';

useJiraKit();

const STRONG = 'mock-coder-strong';
const src = () => ({ kind: 'git', repo: repoUrl(), target: 'main' });
const write = (path: string) => ({ content: '', toolCall: { name: 'write_file', args: { path, content: 'x\n' } } });
const modelsOf = (key: string, from = 0) => [...new Set(asked.slice(from).filter((a) => a.user.includes(key)).map((a) => a.model))];
const setting = (model: string) => svc.call('settings.save', { values: { 'agents.jiraModel': model } });
const place = (key: string) => svc.call('jira.place', { key }) as Promise<{ choice?: { model?: string }; settingsModel?: string }>;

/** a new issue whose agent writes one file */
function add(key: string): void {
  fake.issues.push(issue(key, `Work of ${key}`, `Write ${key}.txt.`));
}
const script = () => {
  ctl.script = (user, step) => {
    const key = /(ABC-\d+): Work of/.exec(user)?.[1];
    return key && step === 0 ? write(`${key}.txt`) : undefined;
  };
};
/** the Manual conversation of an issue, its turn `n` ended */
async function conversation(key: string, n = 1) {
  const sid = await until(async () => (await view(key)).session, 60_000, 'the conversation');
  return until(async () => {
    const s = (await session(sid)) as Awaited<ReturnType<typeof session>> & { id: string; model?: string };
    return !s.running && s.turns.length === n && s.turns[n - 1].result ? s : undefined;
  }, 60_000, `turn ${n} of ${key}`);
}

describe('the model of an issue, by what was chosen', () => {
  it('chosen for the issue, else the settings\', else Auto; Auto chosen is Auto whatever the settings say', () => {
    assert.equal(modelFor({ model: 'a' }, 'b'), 'a');
    assert.equal(modelFor({}, 'b'), 'b');
    assert.equal(modelFor(undefined, 'b'), 'b');
    assert.equal(modelFor({ model: 'auto' }, 'b'), undefined);
    assert.equal(modelFor(undefined, ''), undefined);
  });
});

describe('Jira Auto on a chosen model', () => {
  it('works on it, not on the one of the settings; it is kept for the next run; "as in Settings" and Auto go back', async () => {
    script();
    await useModels([STRONG, SECOND, THIRD]);
    await setting(SECOND);
    add('ABC-201');
    await svc.call('jira.run', { key: 'ABC-201', source: src(), mode: 'auto', model: THIRD });
    await idle();
    assert.deepEqual(modelsOf('ABC-201'), [THIRD]);
    assert.equal((await view('ABC-201')).row.state, 'mr');
    const p = await place('ABC-201');
    assert.deepEqual([p.choice?.model, p.settingsModel], [THIRD, SECOND], 'Run\'s window starts from it');
    // a later run that says nothing of the model: the same one
    let mark = asked.length;
    await svc.call('jira.run', { key: 'ABC-201', note: 'ABC-201 again' });
    await idle();
    assert.deepEqual(modelsOf('ABC-201', mark), [THIRD]);
    // as in Settings
    mark = asked.length;
    await svc.call('jira.run', { key: 'ABC-201', source: src(), mode: 'auto', model: '', note: 'ABC-201 third' });
    await idle();
    assert.deepEqual(modelsOf('ABC-201', mark), [SECOND]);
    assert.equal(readChoice('ABC-201', home)?.model, undefined);
    // Auto, although the settings name one: the best
    mark = asked.length;
    await svc.call('jira.run', { key: 'ABC-201', source: src(), mode: 'auto', model: 'auto', note: 'ABC-201 fourth' });
    await idle();
    assert.deepEqual(modelsOf('ABC-201', mark), [STRONG]);
  });

  it('the queue works on the model chosen for the issue', async () => {
    script();
    add('ABC-202');
    await svc.call('jira.queue.add', { key: 'ABC-202', source: src(), model: THIRD });
    await until(async () => (await view('ABC-202')).row.state === 'mr', 60_000, 'its merge request');
    await idle();
    assert.deepEqual(modelsOf('ABC-202'), [THIRD]);
  });

  it('a model that is not set up is refused before anything runs; one an agent cannot use is said, and another works', async () => {
    script();
    add('ABC-203');
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-203', source: src(), mode: 'auto', model: 'no-such' }), /no such model: no-such/);
    assert.equal(readChoice('ABC-203', home), undefined, 'nothing kept');
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-203', model: THIRD }), /choose where the work is done/);
    await useModels([STRONG, 'mock-coder-weak']);
    await setting('');
    await svc.call('jira.run', { key: 'ABC-203', source: src(), mode: 'auto', model: 'mock-coder-weak' });
    await idle();
    assert.deepEqual(modelsOf('ABC-203'), [STRONG]);
    assert.match(JSON.stringify((await view('ABC-203')).log), /mock-coder-weak \(the model chosen\) cannot be used now .*; mock-coder-strong works on it/);
    await useModels([STRONG, SECOND, THIRD]);
  });
});

describe('Jira Manual on a chosen model', () => {
  it('the conversation starts on it; changed in the conversation, the issue keeps the new one – also for Auto', async () => {
    script();
    await setting(SECOND);
    add('ABC-204');
    await svc.call('jira.run', { key: 'ABC-204', source: src(), mode: 'manual', model: THIRD });
    const s = await conversation('ABC-204');
    assert.equal(s.model, THIRD);
    assert.deepEqual(modelsOf('ABC-204'), [THIRD]);
    await svc.call('sessions.setModel', { id: s.id, model: STRONG });
    assert.equal((await place('ABC-204')).choice?.model, STRONG);
    // stopped, and Run again with nothing said of the model: its own stays
    await svc.call('jira.stop', { key: 'ABC-204' });
    await settled('ABC-204');
    let mark = asked.length;
    await svc.call('jira.run', { key: 'ABC-204', source: src(), mode: 'manual' });
    await until(async () => (await view('ABC-204')).manual, 60_000, 'with you again');
    await svc.call('sessions.send', { id: s.id, text: 'ABC-204 more' });
    await conversation('ABC-204', 2);
    assert.deepEqual(modelsOf('ABC-204', mark), [STRONG]);
    // Run's window says another: the same conversation goes on with that one
    await svc.call('jira.stop', { key: 'ABC-204' });
    await settled('ABC-204');
    mark = asked.length;
    await svc.call('jira.run', { key: 'ABC-204', source: src(), mode: 'manual', model: THIRD });
    await until(async () => (await view('ABC-204')).manual, 60_000, 'with you again');
    await svc.call('sessions.send', { id: s.id, text: 'ABC-204 even more' });
    assert.equal((await conversation('ABC-204', 3)).id, s.id);
    assert.deepEqual(modelsOf('ABC-204', mark), [THIRD]);
    // Auto chosen in the conversation is Auto for the issue, not the model of the settings
    await svc.call('sessions.setModel', { id: s.id, model: '' });
    assert.equal((await place('ABC-204')).choice?.model, 'auto');
    await svc.call('jira.stop', { key: 'ABC-204' });
  });

  it('nothing chosen: the model of the settings, and Auto when there is none', async () => {
    script();
    await setting(SECOND);
    add('ABC-205');
    await svc.call('jira.run', { key: 'ABC-205', source: src(), mode: 'manual', model: '' });
    assert.equal((await conversation('ABC-205')).model, SECOND);
    assert.deepEqual(modelsOf('ABC-205'), [SECOND]);
    await svc.call('jira.stop', { key: 'ABC-205' });
    await setting('');
    add('ABC-206');
    await svc.call('jira.run', { key: 'ABC-206', source: src(), mode: 'manual', model: '' });
    assert.equal((await conversation('ABC-206')).model, undefined);
    await svc.call('jira.stop', { key: 'ABC-206' });
  });
});
