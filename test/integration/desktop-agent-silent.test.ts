import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { cliRun } from '../../src/agents/cli.js';
import { AgentHost } from '../../src/agents/host.js';
import { jiraAgentRun, jiraModel } from '../../src/agents/jira-run.js';
import { createApp } from '../../src/app.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { Inbox } from '../../src/integrations/inbox.js';
import { desktopAgentKit, say, write, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * A model that answers with nothing (a small one does, also after it only thought): the agent ends its turn as if all
 * were said, and the turn stood there as done – "No change (done)." for a question that got no answer.
 */
describe('a model that answers with nothing', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-silent');
    // (as llama.cpp: what a model thinks comes beside its answer)
    kit.models[0].llamacpp = true;
    svc = kit.service();
  });
  after(async () => kit?.close());

  it('no word and no step: the turn failed and says so, not "done" – and says when there was only thinking', async () => {
    for (const [thinks, sent] of [[false, 'an empty answer'], [true, 'only its thinking']] as const) {
      kit.models[0].thinks = thinks;
      const root = kit.project({ 'a.txt': 'a\n' });
      kit.script = () => {
        // (the person changes a file meanwhile: nothing the turn did)
        if (thinks) writeFileSync(join(root, 'mine.txt'), 'mine\n');
        return say('');
      };
      const { id } = (await svc.call('sessions.start', { project: root, text: 'What is in a.txt?' })) as { id: string };
      const s = await kit.ended(svc, id);
      assert.deepEqual([s.status, s.turns[0].result?.status, s.turns[0].result?.error], ['failed', 'failed', `no answer came – m1 sent ${sent}. Send the message again, or choose another model.`]);
    }
    kit.models[0].thinks = false;
  });

  it('a message that begins with "/" is a message: it reaches the model', async () => {
    kit.script = ({ user }) => say(user.includes('/api/users returns 500') ? 'It is fixed.' : 'Hello.');
    const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: 'Hello' })) as { id: string };
    await kit.ended(svc, id);
    await svc.call('sessions.send', { id, text: '/api/users returns 500 when the name is empty' });
    const { status, turns: [, t] } = await kit.ended(svc, id);
    assert.deepEqual([status, t.text, t.answer], ['done', '/api/users returns 500 when the name is empty', 'It is fixed.']);
    // (a command it has is one – also as the first message to a process, that has not said yet which it has)
    kit.script = ({ user }) => say(user.startsWith('Create AGENTS.md') ? 'It is there.' : 'Hello.');
    const app = await createApp({ root: kit.project({ 'a.txt': 'a\n' }), config: join(kit.home, 'config.json'), requireModels: true });
    const o = { agent: 'opencode', permissions: 'auto', write: () => undefined, note: () => undefined } as const;
    await cliRun(app, 'Hello', o);
    assert.equal((await cliRun(app, '/init', { ...o, resume: true })).answer, 'It is there.');
  });

  it('a Jira issue and the command line: no work that is done, and nothing "found to change"', async () => {
    kit.script = () => say('');
    const root = kit.project({ 'a.txt': 'a\n' });
    const app = await createApp({ root, config: join(kit.home, 'config.json'), requireModels: true });
    const host = new AgentHost({ router: () => app.router, bus: app.bus, clientVersion: 'test' });
    const nothing = ['failed', 'no answer came – m1 sent an empty answer. Send the message again, or choose another model.'];
    const run = async (inbox?: Inbox) => {
      const r = await jiraAgentRun({ host, agent: 'opencode', root, task: 'make new.txt', label: 'jira', model: jiraModel(app.router, undefined)!, signal: new AbortController().signal, guidance: { text: '', readRoots: [] } as never, ...(inbox ? { inbox } : {}) });
      return [r.status, r.error];
    };
    try {
      assert.deepEqual(await run(), nothing);
      // (what the person has there, or a run before this one left, is not its work)
      writeFileSync(join(root, 'mine.txt'), 'mine\n');
      assert.deepEqual(await run(), nothing);
      // the issue is worked on, and the note that came meanwhile gets no answer: nobody did what it asks for
      const inbox = new Inbox();
      kit.script = ({ user, step }) => {
        if (user.includes('Blue, please')) return say('');
        inbox.post('Blue, please');
        return step ? say('new.txt is there.') : write('new.txt', 'x\n');
      };
      assert.deepEqual(await run(inbox), nothing);
      // (what is said of a refused step is no note: the work is done, and there is nothing to add)
      kit.script = ({ user, step }) => {
        if (user.startsWith('[Kurultay] `git push` was refused')) return say('');
        return step ? { content: 'It is done. I push it.', toolCall: { name: 'run_command', args: { command: 'git push', stopOnReject: true } } } : write('new.txt', 'x\n');
      };
      assert.deepEqual(await run(), ['completed', undefined]);
      // an agent that goes round in circles stops its turn: it is told to go on another way – twice, not without end
      let circles = 0;
      const loop = { content: '', toolCall: { name: 'loop', args: {} } };
      kit.script = ({ user, step }) => {
        if (user.startsWith('[Kurultay] You did the same step again')) return ++circles % 3 ? say('It is there now.') : loop;
        return step ? loop : write('new.txt', 'x\n');
      };
      assert.deepEqual([await run(), circles], [['completed', undefined], 1]);
      circles = -10;
      kit.script = ({ user }) => { if (user.startsWith('[Kurultay] You did the same step again')) circles++; return loop; };
      await assert.rejects(run(), /did the same step again and again without anything new, and stopped its turn/);
      assert.equal(circles, -8);
      // … and one whose own guard took its tools away, so that it had to answer: a work that is not done is no blocker yet
      circles = 0;
      const stall = { content: '', toolCall: { name: 'stall', args: {} } };
      const asked: string[] = [];
      kit.script = ({ user, step }) => {
        asked.push(user.slice(0, 60));
        if (user.startsWith('<system-reminder>')) return say('The tests fail, I cannot go on.');
        if (!user.startsWith('[Kurultay] You did the same steps')) return stall;
        circles++;
        return step ? say('It is there now.') : write('new.txt', 'y\n');
      };
      const r = await jiraAgentRun({ host, agent: 'opencode', root, task: 'make new.txt', label: 'jira', model: jiraModel(app.router, undefined)!, signal: new AbortController().signal, guidance: { text: '', readRoots: [] } as never });
      assert.deepEqual([r.status, circles, r.answer], ['completed', 2, 'The tests fail, I cannot go on.\n\nIt is there now.'], asked.join('\n'));
      // … twice, not without end – and then it is no work that is done (its half was committed and handed on)
      circles = 0;
      kit.script = ({ user }) => {
        if (user.startsWith('[Kurultay] You did the same steps')) circles++;
        return user.startsWith('<system-reminder>') ? say('The tests fail, I cannot go on.') : stall;
      };
      assert.deepEqual([await run(), circles], [['failed', 'the model did the same steps again and again without anything new, and Test agent (OpenCode) ended its work there'], 2]);
      // (what the person wrote meanwhile is heard all the same, and may be what was missing)
      const word = new Inbox();
      kit.script = ({ user, step }) => {
        if (user.includes('Use new.txt')) return step ? say('It is there now.') : write('new.txt', 'z\n');
        if (user.startsWith('[Kurultay] You did the same steps') && !word.unread().length) word.post('Use new.txt');
        return user.startsWith('<system-reminder>') ? say('The tests fail, I cannot go on.') : stall;
      };
      assert.deepEqual(await run(word), ['completed', undefined]);
      // … and a command of the command line says so, and ends with an error; a question has its answer
      kit.script = ({ user }) => (user.startsWith('<system-reminder>') ? say('I cannot go on.') : stall);
      for (const ask of [false, true]) {
        const notes: string[] = [];
        const r = await cliRun(app, 'make new.txt', { agent: 'opencode', permissions: 'auto', ask, write: () => undefined, note: (t) => notes.push(t) });
        const why = 'the model did the same steps again and again without anything new: it has to answer with what it has';
        assert.deepEqual([r.stop, r.answer, notes.join('').includes(why)], [ask ? 'end_turn' : why, 'I cannot go on.', true]);
      }
      // the number of steps the person allows for a message is no circle: said as what it is, and not gone past
      circles = 0;
      const limited = { content: '', toolCall: { name: 'loop', args: { limit: 50 } } };
      kit.script = () => { circles++; return limited; };
      await assert.rejects(run(), /stopped at the limit of 50 steps for a message that is set for it/);
      assert.equal(circles, 1);
      kit.script = () => say('');
    } finally {
      await host.close().catch(() => undefined);
    }
    assert.match((await cliRun(app, 'make new.txt', { agent: 'opencode', permissions: 'auto', write: () => undefined, note: () => undefined })).stop, /^no answer came – the model sent an empty answer\./);
  });
});
