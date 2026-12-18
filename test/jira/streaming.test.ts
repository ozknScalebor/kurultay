import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MockReply } from '../../src/mock/server.js';
import { ctl, fake, issue, lines, repoUrl, settled, svc, useJiraKit, view } from '../jira-modes-kit.js';
import { conversationOf, fromServer, say, turnsDone, write } from './jira-scenario-kit.js';

/**
 * A Jira issue's conversation shows the agent's answer as it comes, as a project session does – Auto (the
 * conversation the app shows read-only while it works by itself) and Manual (the developer's conversation).
 */

useJiraKit();

const LONG = Array.from({ length: 30 }, (_, i) => `Step ${i + 1} is done and checked.`).join(' ');
const slow = (content: string, chunkMs = 20): MockReply => ({ content, chunkMs }) as MockReply;
type Stream = { turn?: string; text?: string };
const stream = (id: string) => svc.call('sessions.stream', { id }) as Promise<Stream>;

/** each new text of the answer as it comes, until the turn of the conversation ends */
async function watch(sid: string, running: () => Promise<boolean>): Promise<string[]> {
  const seen: string[] = [];
  for (;;) {
    const r = await stream(sid);
    if (r.text && r.text !== seen.at(-1)) seen.push(r.text);
    if (!(await running())) return seen;
    await new Promise((res) => setTimeout(res, 10));
  }
}

describe('Jira: the answer as it comes', () => {
  it('Auto: its conversation shows the agent\'s answer piece by piece while it works; the turn\'s answer once it ends', async () => {
    fake.issues.push(issue('ABC-100', 'Explain and add', 'Write src/x.js, then say what was done.'));
    ctl.script = (user, step) => (/ABC-100: Explain and add/.test(user) ? [write('src/x.js', 'export const X = 1;\n')][step] ?? slow(LONG) : undefined);
    await svc.call('jira.run', { key: 'ABC-100', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    const sid = await conversationOf('ABC-100');
    const seen = await watch(sid, async () => (await svc.call('sessions.get', { id: sid }) as { running: boolean }).running);
    await settled('ABC-100');
    const v = await view('ABC-100');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const s = (await svc.call('sessions.get', { id: sid })) as { turns: Array<{ answer?: string }>; streaming?: string };
    const answer = s.turns.at(-1)?.answer ?? '';
    assert.match(answer, /Step 30 is done and checked\.$/);
    assert.ok(seen.length >= 3, `seen in ${seen.length} pieces`);
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i].startsWith(seen[i - 1]), `piece ${i} goes on from the one before`);
    for (const x of seen) assert.ok(answer.startsWith(x), 'each piece is the start of the answer');
    assert.equal(s.streaming, undefined);
    assert.deepEqual(await stream(sid), {});
  });

  it('Manual: the developer\'s conversation shows it the same way, turn by turn', async () => {
    fake.issues.push(issue('ABC-101', 'Talk it through', 'Say how to do it.'));
    ctl.script = (user) => (/ABC-101: Talk it through/.test(user) ? slow(LONG) : /^And then\?/m.test(user) ? slow('Then it is tested and handed on.', 20) : undefined);
    await svc.call('jira.run', { key: 'ABC-101', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    const sid = await conversationOf('ABC-101');
    const running = async () => {
      const s = (await svc.call('sessions.get', { id: sid })) as { running: boolean; turns: unknown[] };
      return s.running || s.turns.length === 0;
    };
    const seen = await watch(sid, running);
    const s1 = await turnsDone(sid, 1);
    assert.equal(s1.turns[0].answer, LONG);
    assert.ok(seen.length >= 3, `seen in ${seen.length} pieces`);
    for (const x of seen) assert.ok(LONG.startsWith(x));
    await svc.call('sessions.send', { id: sid, text: 'And then?' });
    const seen2 = await watch(sid, async () => (await svc.call('sessions.get', { id: sid }) as { running: boolean; turns: unknown[] }).turns.length < 2 || (await running()));
    const s2 = await turnsDone(sid, 2);
    assert.equal(s2.turns[1].answer, 'Then it is tested and handed on.');
    for (const x of seen2) assert.ok('Then it is tested and handed on.'.startsWith(x), `the second turn shows only its own answer: ${x}`);
    await svc.call('jira.stop', { key: 'ABC-101' });
    ctl.script = () => say('ok');
  });
});
