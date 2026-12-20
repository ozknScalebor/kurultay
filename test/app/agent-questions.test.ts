import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, say, until, type DesktopAgentKit } from '../desktop-agent.js';

/**
 * Qwen Code asks the person with its own tool (ask_user_question): it comes as a request to allow "Ask user 1 question",
 * its questions beside it. Kurultay asks them as the agent's questions – their words and options, not a permission –
 * and the answers go back to the agent; before, the person saw "The agent wants to do this: Ask user 1 question"
 * and the agent got "No valid answers were provided".
 */

type Ask = { questions: Array<{ question: string; header: string; options: Array<{ label: string; description: string; recommended?: boolean }>; multiSelect?: boolean }> };
type View = { running: boolean; status: string; ask?: Ask; turns: Array<{ result?: { status: string; error?: string }; log: { stages: Array<{ lines: Array<{ what: string; detail?: string[] }> }> } }> };

const QUESTIONS = [
  { question: 'Which database should the service use?', header: 'Database', options: [{ label: 'PostgreSQL', description: 'the one the other services use', recommended: true }, { label: 'SQLite', description: 'a file, nothing to run' }], multiSelect: false },
  { question: 'Which parts should get tests?', header: 'Tests', options: [{ label: 'Parser', description: 'the input side' }, { label: 'Store', description: 'the database side' }], multiSelect: true },
];
const askQuestions = (questions: unknown): MockReply => ({ toolCall: { name: 'ask_user_question', args: { questions } } });

describe('the agent\'s own questions (Qwen Code\'s ask_user_question)', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  /** what the agent got back from its question tool, by turn */
  const results: string[] = [];
  before(async () => {
    kit = await desktopAgentKit('k-app-questions');
    svc = kit.service();
  });
  after(async () => kit?.close());

  const view = async (id: string) => (await svc.call('sessions.get', { id })) as View;
  function script(questions: unknown) {
    kit.script = ({ step, last }) => {
      if (step === 0) return askQuestions(questions);
      results.push(last);
      return say(`got: ${last.split('\n').slice(2).join(' | ')}`);
    };
  }

  it('asked as questions – their words, headers and options (the recommended one marked, several answers where it may) – and the answers reach the agent', async () => {
    script(QUESTIONS);
    const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: 'set up the service' })) as { id: string };
    const asked = await until(async () => (await view(id)).ask, 60_000, 'the questions');
    assert.deepEqual(asked.questions, [
      { question: 'Which database should the service use?', header: 'Database', options: [{ label: 'PostgreSQL', description: 'the one the other services use', recommended: true }, { label: 'SQLite', description: 'a file, nothing to run' }] },
      { question: 'Which parts should get tests?', header: 'Tests', options: [{ label: 'Parser', description: 'the input side' }, { label: 'Store', description: 'the database side' }], multiSelect: true },
    ]);
    assert.equal((await view(id)).status, 'waiting');
    assert.ok(!JSON.stringify(asked).includes('Ask user'), 'not a permission');
    await svc.call('sessions.reply', { id, answers: ['SQLite', ['Parser', 'Store']] });
    await until(async () => !(await view(id)).running || undefined, 60_000, 'the end');
    const v = await view(id);
    assert.match(v.turns[0].result?.status ?? '', /^(answered|done)$/, v.turns[0].result?.error);
    assert.equal(results.at(-1), 'User has provided the following answers:\n\n**Database**: SQLite\n**Tests**: Parser, Store');
    const lines = v.turns[0].log.stages.flatMap((s) => s.lines).map((l) => l.what);
    assert.ok(lines.includes('the agent asks: Which database should the service use?'));
    assert.ok(lines.includes('you answered: SQLite'));
    assert.ok(!lines.some((l) => /wants to/.test(l)), 'no permission step');
  });

  it('an answer of the person\'s own (not one of the options) goes as written', async () => {
    script([QUESTIONS[0]]);
    const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: 'again' })) as { id: string };
    await until(async () => (await view(id)).ask, 60_000, 'the question');
    await svc.call('sessions.reply', { id, answers: ['MariaDB, as the old one'] });
    await until(async () => !(await view(id)).running || undefined, 60_000, 'the end');
    assert.equal(results.at(-1), 'User has provided the following answers:\n\n**Database**: MariaDB, as the old one');
  });

  it('stopped while it asks: the turn stops, the agent is not told an answer', async () => {
    script([QUESTIONS[0]]);
    const n = results.length;
    const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: 'and stop' })) as { id: string };
    await until(async () => (await view(id)).ask, 60_000, 'the question');
    await svc.call('sessions.stop', { id });
    const v = await until(async () => { const x = await view(id); return !x.running ? x : undefined; }, 60_000, 'the stop');
    assert.equal(v.ask, undefined);
    assert.equal(results.length, n, 'no answer went to the agent');
  });
});
