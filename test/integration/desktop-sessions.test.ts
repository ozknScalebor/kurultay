import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import type { MockReply } from '../../src/mock/server.js';
import { askUser, desktopAgentKit, told, nodeCmd, runCmd, say, todo, until, write, type DesktopAgentKit } from '../desktop-agent.js';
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

  it('the agent is chosen per session: the first turn says it starts the agent, which one works and records the folder, the next ones do not; a change of agent applies from the next turn on', async () => {
    const root = kit.project(CLAMP_PROJECT);
    const users: string[] = [];
    kit.script = ({ step, user }) => {
      if (step === 0) users.push(user);
      return step === 0 ? say('looked at it') : undefined;
    };
    await assert.rejects(() => svc.call('sessions.start', { project: root, text: 'x', agent: 'nope' }), /no such agent: nope – one of opencode, qwen/);
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Analyze the project', agent: 'qwen' })) as { id: string };
    let s = await ended(id);
    assert.equal(s.agent?.id, 'qwen');
    const what = (n: number) => steps(s.turns[n].log).map((l) => l.what);
    assert.ok(what(0).includes('starting Qwen Code'), what(0).join(' | '));
    assert.ok(what(0).some((w) => /^Test agent \(Qwen Code\).* works on it$/.test(w)), what(0).join(' | '));
    assert.ok(what(0).includes('recording the project folder before the first turn (the next turns are quicker)'), what(0).join(' | '));
    // the order: started, then recorded, then the work – the screen is never silent in between
    assert.ok(what(0).indexOf('starting Qwen Code') < what(0).findIndex((w) => /works on it$/.test(w)));
    // the same agent again: its process is running and the folder is recorded – neither is said again
    await svc.call('sessions.send', { id, text: 'And the tests?', agent: 'qwen' });
    s = await ended(id, 2);
    assert.ok(!what(1).some((w) => /^starting |^recording the project folder/.test(w)), what(1).join(' | '));
    assert.ok(!what(1).some((w) => /works on it$/.test(w)), `the same agent: not said again – ${what(1).join(' | ')}`);
    // another agent: from the next turn on, a conversation of its own that hears what was said before
    assert.deepEqual(await svc.call('sessions.setAgent', { id, agent: 'opencode' }), { agent: 'opencode' });
    assert.equal((await kit.session(svc, id)).agent?.id, 'opencode');
    assert.equal((await kit.session(svc, id)).agent?.sessionId, undefined);
    await svc.call('sessions.send', { id, text: 'Go on' });
    s = await ended(id, 3);
    assert.ok(what(2).includes('starting OpenCode'), what(2).join(' | '));
    assert.ok(what(2).some((w) => /\(OpenCode\).* works on it$/.test(w)));
    assert.match(users.at(-1) ?? '', /Analyze the project[\s\S]*And the tests\?/);
    // not while a turn runs: the agent working on it keeps it to the end
    kit.script = ({ step }) => (step === 0 ? runCmd(nodeCmd('setTimeout(()=>{},3000)')) : say('done'));
    await svc.call('sessions.send', { id, text: 'Once more' });
    await until(async () => (await kit.session(svc, id)).running || undefined, 30_000, 'the turn to run');
    await assert.rejects(() => svc.call('sessions.setAgent', { id, agent: 'qwen' }), /the agent can be changed when the turn ends/);
    await assert.rejects(() => svc.call('sessions.send', { id, text: 'x', agent: 'qwen' }), /the agent can be changed when the turn ends/);
    await svc.call('sessions.stop', { id });
    await ended(id, 4);
  });

  it('a permission refused: the agent does not run it and goes on; every command allowed is not asked again in the session', async () => {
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
    await svc.call('sessions.reply', { id, answers: ['Allow all commands for this session'] });
    const two = await ended(id, 2);
    assert.deepEqual(two.turns[1].result?.files.map((f) => f.path), ['ran.txt']);
    await svc.call('sessions.send', { id, text: 'Run it once more' });
    const three = await ended(id, 3);
    assert.ok(!steps(three.turns[2].log).some((l) => /the agent asks/.test(l.what)), 'allowed for the rest of the session: not asked');
  });

  it('the agent\'s plan is the person\'s to approve: asked with the plan even after every such step was allowed; keep planning is no refusal, start runs the changes', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const plan = '1. Remove the Last modified column from RotateSelectionPane\n2. Add a test that the column is gone';
    const exitPlan: MockReply = { toolCall: { name: 'exit_plan_mode', args: { plan } } };
    kit.script = ({ step, last, user }) => {
      if (/Ask first/.test(user)) return step === 0 ? { toolCall: { name: 'ask_user', args: { question: 'Shall I think it over?', kind: 'think' } } } : step === 1 ? say('looked') : undefined;
      return step === 0 ? exitPlan : step === 1 ? say(last) : undefined;
    };
    // every step of the plan's kind ("think", as Qwen Code reports it) allowed before
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Ask first' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    await svc.call('sessions.reply', { id, answers: ['Allow all steps like this for this session'] });
    await ended(id);
    assert.deepEqual((await kit.session(svc, id) as { allowed?: string[] }).allowed, ['think']);
    // the plan: asked, with the plan in the question and the two answers of a plan
    await svc.call('sessions.send', { id, text: 'Make a plan, change nothing yet' });
    const q = (await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the plan question')).questions[0];
    assert.equal(q.header, 'Plan');
    assert.equal(q.question, `The plan is ready – start the changes?\n\n${plan}`);
    assert.deepEqual(q.options.map((o) => o.label), ['Start the changes', 'Keep planning']);
    await svc.call('sessions.reply', { id, answers: ['Keep planning'] });
    const two = await ended(id, 2);
    assert.equal(two.turns[1].answer, 'plan answer: cancel', 'the agent heard: keep planning');
    assert.doesNotMatch(two.turns[1].answer ?? '', /refused|reject/i, 'keeping on planning is not told as a refusal');
    // "do it": the plan asked again, started – the agent leaves planning back to its usual mode
    await svc.call('sessions.send', { id, text: 'Ok, do it' });
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the plan question again');
    await svc.call('sessions.reply', { id, answers: ['Start the changes'] });
    const three = await ended(id, 3);
    assert.equal(three.turns[2].answer, 'plan answer: restore_previous');
  });

  it('"Allow all commands for this session" says and does so: every command, not only the one the agent remembers – also after a restart', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    let asked = 0;
    kit.script = ({ step, user }) => {
      const n = /second/.test(user) ? 2 : /third/.test(user) ? 3 : 1;
      return step === 0 ? runCmd(nodeCmd(`require('fs').writeFileSync('ran${n}.txt','${n}')`)) : step === 1 ? say(`ran ${n}`) : undefined;
    };
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Run the first' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    const q = (await kit.session(svc, id)).ask!.questions[0];
    assert.deepEqual(q.options.map((o) => [o.label, o.description]), [['Allow', 'this time'], ['Allow all commands for this session', 'any command, not only this one – none is asked again in this session'], ['Reject', 'the agent does not do it']]);
    await svc.call('sessions.reply', { id, answers: ['Allow all commands for this session'] });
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

  it('an answer of the person\'s own where a step or the plan only takes a yes or a no: it is not done, and the words are the next message (was: the agent never got them)', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const told: string[] = [];
    const first: Record<string, MockReply> = {
      'Run the tests': { toolCall: { name: 'run_command', args: { command: 'mvn test', stopOnReject: true } } },
      'Run the tests and go on': { toolCall: { name: 'run_command', args: { command: 'mvn test' } } },
      'Make a plan': { toolCall: { name: 'exit_plan_mode', args: { plan: '1. Remove it', stopOnReject: true } } },
    };
    kit.script = ({ step, user, last }) => {
      // (what the agent is told of the project stands before its first message)
      const words = user.split('\n').at(-1)!;
      if (step === 0) told.push(words);
      return step === 0 && first[words] ? first[words] : say(step === 0 ? `I do: ${words}` : `heard: ${last}`);
    };
    for (const [text, own, answer] of [
      ['Run the tests', 'Take npm test, not Maven', 'You rejected `mvn test`: the agent did not run it and stopped there. What you wrote is the next message.'],
      // (one that goes on by itself is asked nothing more; the words come after what it is at)
      ['Run the tests and go on', 'Take npm test, not Maven', 'heard: the user refused to run it'],
      ['Make a plan', 'Keep the column, hide it only', 'The plan was not started. What you wrote is the next message.'],
      // (the button: nothing else to tell – it is no turn without an answer)
      ['Make a plan', 'Keep planning', 'The plan was not started. Write what it should do differently.'],
    ] as const) {
      told.length = 0;
      const { id } = (await svc.call('sessions.start', { project: root, text })) as { id: string };
      await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
      await svc.call('sessions.reply', { id, answers: [own] });
      const words = own !== 'Keep planning';
      const s = await ended(id, words ? 2 : 1);
      assert.deepEqual(s.turns.map((t) => [t.text, t.answer, t.result?.status]), [[text, answer, 'answered'], ...(words ? [[own, `I do: ${own}`, 'answered']] : [])]);
      assert.deepEqual(told, words ? [text, own] : [text], 'nothing else is said to the agent');
    }
  });

  it('the agent\'s own question waits for the answer; Stop while it waits ends the turn', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step, last }) => (step === 0 ? askUser('Should clamp swap min and max?') : say(`answer: ${last}`));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Change clamp' })) as { id: string };
    const asked = await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the question');
    assert.match(asked.questions[0].question, /Should clamp swap min and max\?/);
    assert.equal((await kit.session(svc, id)).status, 'waiting');
    // the lists of the sidebar say so too – not that it works
    assert.deepEqual(((await svc.call('projects.list')) as Array<{ sessions: Array<{ id: string; status: string }> }>).flatMap((p) => p.sessions).filter((x) => x.id === id).map((x) => x.status), ['waiting']);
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

  it('an agent that connects its tools in the background has Kurultay\'s before the first message, also in a conversation that is resumed – and one that never gets them is not waited for', async () => {
    const late = process.env.TEST_AGENT_MCP_LATE;
    const tools = () => ((kit.turns.at(-1)!.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name).filter((n) => n.startsWith('kurultay'));
    const open = async (text: string) => ((await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }, { git: false }), text, agent: 'qwen' })) as { id: string }).id;
    kit.script = () => say('Hello.');
    try {
      process.env.TEST_AGENT_MCP_LATE = '600';
      const id = await open('Hello');
      await ended(id);
      assert.deepEqual(tools(), ['kurultay_ask_person']);
      // (another conversation in the same process has a server of its own)
      await svc.call('sessions.send', { id, text: '/clear' });
      await ended(id, 2);
      await svc.call('sessions.send', { id, text: 'Hello again' });
      await ended(id, 3);
      assert.deepEqual(tools(), ['kurultay_ask_person']);
      await svc.dispose();
      svc = kit.service();
      await svc.call('sessions.send', { id, text: 'And now?' });
      await ended(id, 4);
      assert.deepEqual(tools(), ['kurultay_ask_person']);
      process.env.TEST_AGENT_MCP_LATE = '60000';
      const t0 = Date.now();
      await ended(await open('Hello'));
      assert.ok(Date.now() - t0 < 15_000, `${Date.now() - t0} ms`);
      assert.deepEqual(tools(), []);
    } finally {
      if (late === undefined) delete process.env.TEST_AGENT_MCP_LATE;
      else process.env.TEST_AGENT_MCP_LATE = late;
    }
  });

  it('a message written while the agent works is the next turn; after a stop nothing is left waiting', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    let release = () => {};
    let held: Promise<void> | undefined = new Promise<void>((r) => (release = r));
    kit.script = ({ user }) => (held && /first/.test(user) ? ({ content: 'first answer', after: held } as MockReply) : say(`answer to: ${user}`));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'The first question' })) as { id: string };
    await until(async () => kit.turns.some((r) => r.messages.some((m) => m.content === `${told(root)}The first question`)), 60_000, 'the agent at work');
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
