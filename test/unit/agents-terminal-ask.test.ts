import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';
import { terminalAsk } from '../../src/agents/cli.js';
import type { PermissionAsk } from '../../src/agents/driver.js';

/** kurultay run in a terminal: the agent's questions and its requests to act, answered on the keyboard */

const step = { id: 's', title: 'npm test', kind: 'execute' as const, status: 'pending' as const, paths: [] };
const options = [{ id: 'proceed_once', label: 'Submit', kind: 'allow_once' }, { id: 'cancel', label: 'Cancel', kind: 'reject_once' }];

/** a terminal that types the lines given, one per prompt */
function terminal(lines: string[], tty = true) {
  const input = Object.assign(new PassThrough(), { isTTY: tty });
  const output = new PassThrough();
  let shown = '';
  output.on('data', (c: Buffer) => {
    shown += c.toString();
    // a prompt waits for its line
    if (/> $/.test(shown) && lines.length) input.write(`${lines.shift()}\n`);
  });
  return { io: { input, output }, shown: () => shown };
}

describe('the terminal answers the agent', () => {
  it('its own questions: each with its numbered options – a number picks one, anything else is the answer as typed', async () => {
    const t = terminal(['2', 'because it is quicker', '7']);
    const a: PermissionAsk = { sessionId: 's', step, options, questions: [
      { question: 'Which one?', header: 'Pick', options: [{ label: 'A', description: 'the first' }, { label: 'B', description: '' }] },
      { question: 'Why?', header: 'Why', options: [] },
      { question: 'A number out of range?', header: 'N', options: [{ label: 'X', description: '' }] },
    ] };
    assert.deepEqual(await terminalAsk(a, t.io), { optionId: 'proceed_once', answers: ['B', 'because it is quicker', '7'] });
    assert.match(t.shown(), /\? Which one\?\n {2}1\. A – the first\n {2}2\. B\n {2}> /);
    assert.match(t.shown(), /\? Why\?\n {2}> /);
  });

  it('a request to act: y allows, a always, anything else rejects; not a terminal: rejected without asking', async () => {
    for (const [typed, want] of [['y', 'allow'], ['YES', 'allow'], ['a', 'always'], ['n', 'reject'], ['', 'reject']] as const) {
      assert.equal(await terminalAsk({ sessionId: 's', step, options }, terminal([typed]).io), want, typed);
    }
    const piped = terminal(['y'], false);
    assert.equal(await terminalAsk({ sessionId: 's', step, options }, piped.io), 'reject');
    assert.equal(piped.shown(), '', 'nothing asked');
    // no allow option among the agent's: Submit's usual id
    assert.deepEqual(await terminalAsk({ sessionId: 's', step, options: [], questions: [{ question: 'Q?', header: 'Q', options: [] }] }, terminal(['ok']).io), { optionId: 'proceed_once', answers: ['ok'] });
  });
});
