import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import type { MockReply } from '../../src/mock/server.js';
import { askUser, desktopAgentKit, TOLD, nodeCmd, runCmd, say, todo, until, write, type DesktopAgentKit } from '../desktop-agent.js';
import { CLAMP_PROJECT } from '../helpers.js';

/**
 * A session's turn with a bundled agent, as the window sees it: the agent's steps as the work log,
 * its plan as the todo list, its permission questions in the session, a failure with why, Stop, and
 * a message written while it works becoming the next turn.
 */

const steps = (log: WorkLogSnapshot) => log.stages.flatMap((s) => s.lines);

describe('desktop sessions with a bundled agent', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  const notes: Array<{ title: string; body?: string }> = [];
  before(async () => {
    kit = await desktopAgentKit('k-desktop-sessions');
    svc = kit.service();
    svc.on('notify', (n: { title: string; body?: string }) => notes.push(n));
  });
  after(async () => kit?.close());
  const ended = (id: string, turns = 1) => until(async () => {
    const s = await kit.session(svc, id);
    return !s.running && s.turns.length === turns ? s : undefined;
  }, 120_000, 'the end of the turn');

  it('the agent\'s steps are the work log, its plan the todo list; the change is in the folder and told', async () => {
    const root = kit.project(CLAMP_PROJECT);
    kit.script = ({ step }) => [
      todo([{ content: 'Read mathutil', status: 'completed' }, { content: 'Implement clamp', status: 'in_progress' }, { content: 'Run the tests', status: 'pending' }]),
      write('src/mathutil.js', 'export function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\n'),
      runCmd('node test.js && echo tests passed'),
      say('clamp now keeps the value between min and max.'),
    ][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Implement clamp in src/mathutil.js' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question before the command');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const s = await ended(id);
    const t = s.turns[0];
    assert.equal(s.status, 'done');
    assert.equal(t.answer, 'clamp now keeps the value between min and max.');
    assert.deepEqual(t.todos, [{ content: 'Read mathutil', status: 'completed' }, { content: 'Implement clamp', status: 'in_progress' }, { content: 'Run the tests', status: 'pending' }]);
    assert.equal(t.todoOwner, 'Test agent (OpenCode)');
    const log = steps(t.log);
    const run = log.find((l) => l.k === 'run' && l.what === 'running `node test.js && echo tests passed`');
    assert.ok(run, log.map((l) => `${l.k} ${l.what}`).join(' | '));
    assert.ok(run!.logs.some((g) => /tests passed/.test(g)), 'the command\'s output under its step');
    assert.equal(run!.logs[0], '$ node test.js && echo tests passed');
    const edit = log.find((l) => l.k === 'edit' && l.what === 'editing src/mathutil.js');
    assert.ok(edit?.logs.some((g) => g.startsWith('+') && /Math\.min/.test(g)), `the change under the edit: ${JSON.stringify(edit)}`);
    assert.ok(log.some((l) => l.k === 'wait' && /^the agent asks: The agent wants to run: node test\.js && echo tests passed/.test(l.what)));
    assert.ok(log.some((l) => l.k === 'change' && /^you answered: Allow/.test(l.what)));
    assert.ok(log.some((l) => l.k === 'change' && l.what === '1 file changed in your folder – Discard puts it back' && l.logs.some((g) => /^src\/mathutil\.js \+\d+\/-\d+$/.test(g))), log.map((l) => `${l.k} ${l.what} ${l.logs.join(',')}`).join(' | '));
    assert.deepEqual(t.log.stages.map((x) => [x.name, x.st]), [['', 'done']]);
    assert.equal(t.log.stages[0].summary, `${t.log.stages[0].lines.length} steps`);
    assert.match(((await svc.call('log.text', { log: t.log })) as { text: string }).text, /^## Work – \d+ steps/m);
    assert.ok(notes.some((n) => /the work is done/.test(n.title) && /1 file changed in your folder/.test(n.body ?? '')));
    assert.match(readFileSync(join(root, 'src/mathutil.js'), 'utf8'), /Math\.min/);
  });

  it('a permission refused: the agent does not run it and goes on; "Always allow" is not asked again in the session', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step, last }) => (step === 0 ? runCmd(nodeCmd("require('fs').writeFileSync('ran.txt','1')")) : step === 1 ? say(`the command: ${last}`) : undefined);
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Run it' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    await svc.call('sessions.reply', { id, answers: ['Reject'] });
    const one = await ended(id);
    assert.match(one.turns[0].answer ?? '', /the user refused to run it/);
    assert.equal(one.turns[0].result?.files.length, 0);
    assert.doesNotMatch(one.turns[0].answer ?? '', /You rejected/, 'the agent said it itself: Kurultay adds nothing');
    await svc.call('sessions.send', { id, text: 'Run it now' });
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question again');
    await svc.call('sessions.reply', { id, answers: ['Always allow'] });
    const two = await ended(id, 2);
    assert.deepEqual(two.turns[1].result?.files.map((f) => f.path), ['ran.txt']);
    await svc.call('sessions.send', { id, text: 'Run it once more' });
    const three = await ended(id, 3);
    assert.ok(!steps(three.turns[2].log).some((l) => /the agent asks/.test(l.what)), 'allowed for the rest of the session: not asked');
  });

  it('"Always allow" covers every command of the session, not only the one the agent remembers – also after a restart', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    let asked = 0;
    kit.script = ({ step, user }) => {
      const n = /second/.test(user) ? 2 : /third/.test(user) ? 3 : 1;
      return step === 0 ? runCmd(nodeCmd(`require('fs').writeFileSync('ran${n}.txt','${n}')`)) : step === 1 ? say(`ran ${n}`) : undefined;
    };
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Run the first' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    const q = (await kit.session(svc, id)).ask!.questions[0];
    assert.deepEqual(q.options.map((o) => [o.label, o.description]), [['Allow', 'this time'], ['Always allow', 'every command for the rest of this session'], ['Reject', 'the agent does not do it']]);
    await svc.call('sessions.reply', { id, answers: ['Always allow'] });
    const one = await ended(id);
    assert.deepEqual(one.turns[0].result?.files.map((f) => f.path), ['ran1.txt']);
    assert.deepEqual((await kit.session(svc, id) as { allowed?: string[] }).allowed, ['execute']);
    // another command: the agent asks again (it kept the first command only) – Kurultay answers it
    const stop = setInterval(async () => { if ((await kit.session(svc, id)).ask) { asked++; await svc.call('sessions.reply', { id, answers: ['Reject'] }); } }, 50);
    try {
      await svc.call('sessions.send', { id, text: 'Run the second' });
      const two = await ended(id, 2);
      assert.deepEqual(two.turns[1].result?.files.map((f) => f.path), ['ran2.txt']);
      assert.ok(!steps(two.turns[1].log).some((l) => /the agent asks/.test(l.what)), 'not asked');
      // a new Kurultay keeps the choice (the session is saved)
      await svc.dispose();
      svc = kit.service();
      await svc.call('sessions.send', { id, text: 'Run the third' });
      const three = await ended(id, 3);
      assert.deepEqual(three.turns[2].result?.files.map((f) => f.path), ['ran3.txt']);
    } finally {
      clearInterval(stop);
    }
    assert.equal(asked, 0, 'nobody was asked');
  });

  it('an agent that ends its turn at a rejected command, silently: it is told to say it itself, in the person\'s language', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const told: string[] = [];
    kit.script = ({ step, user }) => {
      if (/^\[Kurultay\] I rejected/.test(user)) {
        told.push(user);
        return say('Testleri çalıştıramadım: mvn test reddedildi. İzin verirseniz tekrar denerim.');
      }
      return step === 0 ? { toolCall: { name: 'run_command', args: { command: 'mvn test', stopOnReject: true } } } : say('never reached');
    };
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Testleri çalıştır' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    await svc.call('sessions.reply', { id, answers: ['Reject'] });
    const s = await ended(id);
    assert.equal(told.length, 1, 'told once');
    assert.match(told[0], /`mvn test`/);
    assert.equal(s.turns[0].answer, 'Testleri çalıştıramadım: mvn test reddedildi. İzin verirseniz tekrar denerim.');
    assert.equal(s.turns.length, 1, 'no turn of its own');
    assert.equal(s.turns[0].text, 'Testleri çalıştır');
  });

  it('an agent that stays silent after a rejected command even when told: Kurultay says what was not done', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step, user }) => (/^\[Kurultay\] I rejected/.test(user) ? say('') : step === 0 ? { toolCall: { name: 'run_command', args: { command: 'mvn test', stopOnReject: true } } } : say('never reached'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Run the tests' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    await svc.call('sessions.reply', { id, answers: ['Reject'] });
    const s = await ended(id);
    assert.equal(s.turns[0].answer, 'You rejected `mvn test`: the agent did not run it and stopped there. Say what to do instead, or allow it when it asks again.');
    assert.equal(s.turns[0].result?.status, 'answered');
    assert.equal(s.turns[0].result?.files.length, 0);
  });

  it('the agent\'s own question waits for the answer; Stop while it waits ends the turn', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step, last }) => (step === 0 ? askUser('Should clamp swap min and max?') : say(`answer: ${last}`));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Change clamp' })) as { id: string };
    const asked = await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    assert.match(asked.questions[0].question, /Should clamp swap min and max\?/);
    assert.equal((await kit.session(svc, id)).status, 'waiting');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    assert.match((await ended(id)).turns[0].answer ?? '', /answer: the user said yes/);
    await svc.call('sessions.send', { id, text: 'Change clamp once more' });
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the second question');
    await svc.call('sessions.stop', { id });
    const stopped = await ended(id, 2);
    assert.equal(stopped.ask, undefined);
    assert.equal(stopped.turns[1].result?.status, 'stopped');
  });

  it('a turn whose agent fails is shown as failed with why – not as an answer', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = () => ({ status: 400, error: 'tools are not supported by this server' });
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Plan the change' })) as { id: string };
    const s = await ended(id);
    const t = s.turns[0];
    assert.deepEqual([s.status, t.result?.status, t.answer], ['failed', 'failed', undefined]);
    assert.match(t.result?.error ?? '', /tools are not supported by this server/);
    assert.ok(steps(t.log).some((l) => l.k === 'fail'));
  });

  it('a message written while the agent works is the next turn; after a stop nothing is left waiting', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    let release = () => {};
    let held: Promise<void> | undefined = new Promise<void>((r) => (release = r));
    kit.script = ({ user }) => (held && /first/.test(user) ? ({ content: 'first answer', after: held } as MockReply) : say(`answer to: ${user}`));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'The first question' })) as { id: string };
    await until(async () => kit.turns.some((r) => r.messages.some((m) => m.content === `${TOLD}The first question`)), 60_000, 'the agent at work');
    assert.deepEqual(await svc.call('sessions.send', { id, text: 'and a second one' }), { queued: true, next: true });
    release();
    held = undefined;
    const s = await ended(id, 2);
    assert.deepEqual(s.turns.map((t) => t.answer), ['first answer', 'answer to: and a second one']);
    // stopped: what was written meanwhile does not start
    let release2 = () => {};
    const held2 = new Promise<void>((r) => (release2 = r));
    kit.script = () => ({ content: 'slow', after: held2 } as MockReply);
    await svc.call('sessions.send', { id, text: 'The third question' });
    await until(async () => kit.turns.some((r) => r.messages.some((m) => m.content === 'The third question')), 60_000, 'the third turn at work');
    await svc.call('sessions.send', { id, text: 'and something else' });
    await svc.call('sessions.stop', { id });
    await ended(id, 3);
    release2();
    await new Promise((r) => setTimeout(r, 300));
    const after3 = await kit.session(svc, id);
    assert.equal(after3.turns.length, 3);
    assert.equal(after3.turns[2].result?.status, 'stopped');
  });
});
