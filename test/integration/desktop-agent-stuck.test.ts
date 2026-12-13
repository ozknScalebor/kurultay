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
    svc = kit.service({ agentStuckMs: STUCK_MS });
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
