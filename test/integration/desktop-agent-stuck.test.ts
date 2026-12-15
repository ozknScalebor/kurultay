import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import { askUser, desktopAgentKit, nodeCmd, say, until, write, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * An agent that hangs in a turn (seen with OpenCode: its sub-agent step failed and it never went on):
 * the turn ends with an error after a while with no sign of work, instead of waiting for ever – and a
 * turn that only waits for a slow model, a long command or the person's answer is not taken for stuck.
 */

const STUCK_MS = 600;

describe('a turn whose agent does nothing any more', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-stuck');
    svc = kit.service({ agentStuckMs: STUCK_MS, agentCommandMs: STUCK_MS * 4 });
  });
  after(async () => kit?.close());
  const ended = (id: string, turns: number) => until(async () => {
    const s = await kit.session(svc, id);
    return !s.running && s.turns.length === turns ? s : undefined;
  }, 60_000, 'the end of the turn');

  it('is stopped with why, and the next message gets a working agent again', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step, user }) => (/again/.test(user) ? say('here I am') : step === 0 ? { toolCall: { name: 'hang', args: {} } } : undefined);
    const { id } = (await svc.call('sessions.start', { project: root, text: 'why is the page empty?' })) as { id: string };
    const s = await ended(id, 1);
    assert.equal(s.status, 'failed');
    assert.match(s.turns[0].result?.error ?? '', /^Test agent \(OpenCode\) did nothing for \d+ s – no model request, no step running, no question open – so Kurultay stopped it\. Send the message again to go on\.$/);
    await svc.call('sessions.send', { id, text: 'try again' });
    const s2 = await ended(id, 2);
    assert.equal(s2.status, 'done', JSON.stringify(s2.turns[1].result));
    assert.equal(s2.turns[1].answer, 'here I am');
  });

  it('a step allowed but never started is stopped like an idle agent – a long answer to its question does not count', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step }) => (step === 0 ? { toolCall: { name: 'never_start', args: {} } } : undefined);
    const { id } = (await svc.call('sessions.start', { project: root, text: 'list the folder' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 30_000, 'the question');
    // the person takes longer than the limit to answer: that is not the agent being stuck
    await new Promise((r) => setTimeout(r, STUCK_MS * 2));
    const t0 = Date.now();
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const s = await ended(id, 1);
    assert.ok(Date.now() - t0 >= STUCK_MS * 0.9, 'counted from the answer, not from the question');
    assert.equal(s.status, 'failed');
    assert.match(s.turns[0].result?.error ?? '', /^Test agent \(OpenCode\) did not start a step for \d+ s \(dir\) – no model request, no question open – so Kurultay stopped it\. Send the message again to go on\.$/);
  });

  it('a command that runs without an end is stopped after the longer limit, with its name', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step }) => (step === 0 ? { toolCall: { name: 'run_forever', args: {} } } : undefined);
    const t0 = Date.now();
    const { id } = (await svc.call('sessions.start', { project: root, text: 'run the tests' })) as { id: string };
    const s = await ended(id, 1);
    assert.ok(Date.now() - t0 >= STUCK_MS * 4 * 0.9, `stopped after ${Date.now() - t0} ms: a running command gets the longer limit`);
    assert.equal(s.status, 'failed');
    assert.match(s.turns[0].result?.error ?? '', /^Test agent \(OpenCode\) waited \d+ s on a step that did not end \(mvn test\) – no word of the agent, no model request – so Kurultay stopped it\. Send the message again to go on\.$/);
  });

  it('an edit that does not end is stopped after the short limit: only a command may run long', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step }) => (step === 0 ? { toolCall: { name: 'edit_forever', args: {} } } : undefined);
    const { id } = (await svc.call('sessions.start', { project: root, text: 'change a.txt' })) as { id: string };
    // counted from the step on: starting the agent (slow on a busy Windows machine) is not the step's time
    await until(async () => (JSON.stringify((await kit.session(svc, id)).turns[0]?.log ?? {}).includes('edit a.txt') ? true : undefined), 60_000, 'the edit step');
    const t0 = Date.now();
    const s = await ended(id, 1);
    assert.ok(Date.now() - t0 < STUCK_MS * 4 * 0.9, `stopped ${Date.now() - t0} ms after the step began: an edit gets the short limit, not a command's`);
    assert.match(s.turns[0].result?.error ?? '', /^Test agent \(OpenCode\) waited \d+ s on a step that did not end \(edit a\.txt\)/);
  });

  it('is not stopped while it waits for a slow model, a long command or the person\'s answer', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const long = STUCK_MS * 3;
    kit.script = ({ step }) => [
      askUser('May I run the build?'),
      { content: '', toolCall: { name: 'run_command', args: { command: nodeCmd(`setTimeout(() => console.log('built'), ${long})`) } }, delayMs: long },
      say('the build works'),
    ][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'does the build work?' })) as { id: string };
    // the person takes a while to answer the agent's question
    const ask1 = await until(async () => (await kit.session(svc, id)).ask, 30_000, 'the agent\'s question');
    await new Promise((r) => setTimeout(r, long));
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    // then a slow model, the question before the command, and a long command
    await until(async () => { const a = (await kit.session(svc, id)).ask; return a && JSON.stringify(a) !== JSON.stringify(ask1) ? a : undefined; }, 30_000, 'the question before the command');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const s = await ended(id, 1);
    assert.equal(s.status, 'done', JSON.stringify(s.turns[0].result));
    assert.equal(s.turns[0].answer, 'the build works');
  });

  it('an agent that dies in the middle: the turn fails with why, what it wrote is shown, and the next message gets the agent again', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step, user }) => (/again/.test(user) ? say('back again') : [write('a.txt', 'half done\n'), { toolCall: { name: 'crash', args: {} } }][step]);
    const { id } = (await svc.call('sessions.start', { project: root, text: 'change a.txt' })) as { id: string };
    const s = await ended(id, 1);
    assert.equal(s.status, 'failed');
    assert.match(s.turns[0].result?.error ?? '', /^The agent exited \(134\) during session\/prompt: FATAL ERROR: .*heap out of memory/);
    assert.deepEqual(s.turns[0].result?.files.map((f) => f.path), ['a.txt'], 'what it wrote before it died is shown (Discard can put it back)');
    await svc.call('sessions.send', { id, text: 'try again' });
    const s2 = await ended(id, 2);
    assert.equal(s2.status, 'done', JSON.stringify(s2.turns[1].result));
    assert.equal(s2.turns[1].answer, 'back again');
  });
});
