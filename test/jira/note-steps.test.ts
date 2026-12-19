import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { asked, ctl, fake, issue, lines, mockAborted, repoUrl, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { fromServer, onServer, say, write } from './jira-scenario-kit.js';

/**
 * A note added while an Auto issue's agent works stops its turn between two steps: the answer the model works on now
 * is used (a local model's whole answer was thrown away before), and the step after it is asked of no model. A step
 * that runs long (a command) is not waited for without end. The turn stopped for the note says so – it is not a turn
 * that ended with no change.
 */

useJiraKit();

function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

const turnsOf = async (key: string) => {
  const sid = (await view(key)).session!;
  return (await session(sid)).turns;
};

describe('a note while an Auto issue works: between two steps', () => {
  it('the model answers when the note comes: its answer is used, the next step is asked of no model; the stopped turn says it was stopped for the note, with what it changed', async () => {
    fake.issues.push(issue('ABC-91', 'Add a flag', 'Write flags/c.js.'));
    const held = gate();
    ctl.script = (user, step) => {
      if (/ABC-91: Add a flag/.test(user)) return [{ ...write('flags/c.js', 'export const C = true;\n'), after: held.p }][step] ?? say('flags/c.js is written – and more would come.');
      if (/Also flags\/d\.js/.test(user)) return [write('flags/d.js', 'export const D = true;\n')][step] ?? say('flags/d.js is written too.');
      return undefined;
    };
    const mark = asked.length;
    const lost = mockAborted();
    await svc.call('jira.run', { key: 'ABC-91', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await until(() => asked.slice(mark).some((a) => /ABC-91/.test(a.user)) || undefined, 60_000, 'the agent asks its model');
    await svc.call('goals.add', { key: 'ABC-91', text: 'Also flags/d.js with D = true' });
    // longer than the look at the notes and than the wait for a step: the answer the model works on is not given up
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(mockAborted(), lost, 'the answer the model works on is not thrown away');
    held.open();
    await settled('ABC-91');
    const v = await view('ABC-91');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.equal(mockAborted(), lost, 'no answer was thrown away');
    // its first answer was used (flags/c.js); the step after it reached no model – the turn stopped there
    const first = asked.slice(mark).filter((a) => /ABC-91: Add a flag/.test(a.user));
    assert.equal(first.length, 1, `the step after the answer was asked of no model: ${first.length} requests`);
    const branch = fake.mrs.find((m) => /ABC-91/.test(m.source_branch))!.source_branch;
    assert.deepEqual(onServer(branch, 'main').files, ['flags/c.js', 'flags/d.js']);
    const turns = await turnsOf('ABC-91');
    assert.equal(turns.length, 2);
    assert.equal(turns[0].result?.status, 'handed', 'stopped for the note – not "no change, done"');
    assert.deepEqual(turns[0].result?.files.map((f) => f.path), ['flags/c.js'], 'what it changed until then');
    assert.match(turns[1].text, /Also flags\/d\.js/);
    assert.equal(turns[1].result?.status, 'done');
    assert.ok(lines(v.log).some((l) => /handed to the agent now/.test(l)));
  });

  it('a note while a long command runs: not waited for without end – the turn stops after the wait (not when the command ends)', async () => {
    fake.issues.push(issue('ABC-92', 'Run the slow check', 'Run the check, then write flags/e.js.'));
    ctl.script = (user, step) => {
      if (/ABC-92: Run the slow check/.test(user)) return [{ toolCall: { name: 'run_command', args: { command: 'node -e "setTimeout(() => {}, 8000)"' } } }][step] ?? say('The check ran.');
      if (/Also flags\/e\.js/.test(user)) return [write('flags/e.js', 'export const E = true;\n')][step] ?? say('flags/e.js is written.');
      return undefined;
    };
    const mark = asked.length;
    await svc.call('jira.run', { key: 'ABC-92', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await until(() => asked.slice(mark).some((a) => /ABC-92/.test(a.user)) || undefined, 60_000, 'the agent asks its model');
    // the command runs now (its answer is the first)
    await new Promise((r) => setTimeout(r, 500));
    const at = Date.now();
    await svc.call('goals.add', { key: 'ABC-92', text: 'Also flags/e.js with E = true' });
    await until(() => asked.slice(mark).some((a) => /Also flags\/e\.js/.test(a.user)) || undefined, 60_000, 'the note reaches the agent');
    const took = Date.now() - at;
    assert.ok(took < 5000, `the turn stopped after the wait for a step, not at the command's end: ${took} ms`);
    await settled('ABC-92');
    const turns = await turnsOf('ABC-92');
    assert.equal(turns[0].result?.status, 'handed');
    const branch = fake.mrs.find((m) => /ABC-92/.test(m.source_branch))!.source_branch;
    assert.deepEqual(onServer(branch, 'main').files, ['flags/e.js']);
  });
});
