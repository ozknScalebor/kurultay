import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { askUser, desktopAgentKit, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import type { DesktopService } from '../../src/desktop/service.js';
import { SAME_LANGUAGE } from '../../src/desktop/comments.js';

/**
 * What the person writes beside the agent's work in a session: a plan is answered in the conversation (what should
 * change is a message; Do it hands it on) – its steps take no comments; comments on lines of a change (View diff) are
 * kept with the session and handed to the agent as one message.
 */

type Turn = Session['turns'][number] & { planSent?: string };
type S = Session & { turns: Turn[]; diffComments?: Array<{ path: string; line: number; side: string; code: string; text: string; turn: string }>; diffTurn?: string };

const PLAN = '## Plan\n\n1. Read `src/stock.js`\n2. Return false below zero\n3. Add a test\n';

describe('desktop: comments on a plan and on lines of a change', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-comments');
    svc = kit.service();
  });
  after(async () => kit?.close());

  const get = async (id: string) => (await kit.session(svc, id)) as S;
  const ended = (id: string, turns: number) => until(async () => {
    const s = await get(id);
    return !s.running && s.turns.length === turns ? s : undefined;
  }, 120_000, 'the end of the turn');
  /** what the agent was told at the start of the last turn */
  const told = () => String(kit.turns.at(-1)!.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');

  it('a plan: what should change is written in the conversation – the agent revises it, nothing changes; the revised plan is done with Do it', async () => {
    const root = kit.project({ 'src/stock.js': 'export const remove = (s, n) => s - n;\n' });
    kit.script = ({ user }) => (/write the test first/.test(user) ? say('## Plan\n\n1. Write the test first\n2. Return false below zero\n') : /Do the plan/.test(user) ? undefined : say(PLAN));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Make a plan: stock never below zero' })) as { id: string };
    let s = await ended(id, 1);
    const plan = s.turns[0];
    assert.equal(plan.result?.files.length, 0, 'a plan changes nothing');
    // a comment on the plan: written in the message box, as any message
    await svc.call('sessions.send', { id, text: 'Change the plan: write the test first' });
    s = await ended(id, 2);
    assert.match(told(), /Change the plan: write the test first$/);
    assert.equal(s.turns[1].result?.files.length, 0);
    assert.equal(readFileSync(join(root, 'src/stock.js'), 'utf8'), 'export const remove = (s, n) => s - n;\n');
    await assert.rejects(() => svc.call('sessions.plan', { id, turn: plan.id, action: 'do' }), /a newer message came after this plan/);
    // Do it on the revised plan: "Do the plan." and the agent works
    kit.script = ({ step, user }) => (/Do the plan/.test(user) ? [write('src/stock.js', 'export const remove = (s, n) => (s - n < 0 ? false : s - n);\n')][step] : undefined);
    await svc.call('sessions.plan', { id, turn: s.turns[1].id, action: 'do' });
    s = await ended(id, 3);
    assert.equal(told(), `${SAME_LANGUAGE}\n\nDo the plan.`, 'the button\'s words, and the agent keeps the language of the conversation');
    assert.equal(s.turns[1].planSent, 'do');
    assert.deepEqual(s.turns[2].result?.files.map((f) => f.path), ['src/stock.js']);
  });

  it('what is refused: comments on a plan\'s steps (no such request), an action other than Do it, Do it while the agent works', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = () => say(PLAN);
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Plan it' })) as { id: string };
    const s = await ended(id, 1);
    const t = s.turns[0].id;
    await assert.rejects(() => svc.call('sessions.planComment', { id, turn: t, step: 1, stepText: 's', text: 'x' }), /unknown request: sessions\.planComment/);
    await assert.rejects(() => svc.call('sessions.plan', { id, turn: t, action: 'revise' }), /do the plan\? \(action: do\)/);
    await assert.rejects(() => svc.call('sessions.plan', { id, turn: t, action: 'other' }), /do the plan\? \(action: do\)/);
    // while the agent works (it waits for an answer): the plan's button is refused
    kit.script = ({ step }) => (step === 0 ? askUser('Which file?') : say('1. a\n2. b'));
    await svc.call('sessions.send', { id, text: 'plan more' });
    await until(async () => (await get(id)).ask, 60_000, 'the question');
    const s3 = await get(id);
    await assert.rejects(() => svc.call('sessions.plan', { id, turn: s3.turns[1].id, action: 'do' }), /still works/);
    await svc.call('sessions.stop', { id });
    await ended(id, 2);
  });

  it('comments on lines of a change: kept per line and side, changed, deleted, cleared; sent as one message; refused for a file not in it, a bad line, discarded changes', async () => {
    const root = kit.project({ 'src/a.js': 'one\ntwo\nthree\n', 'b.txt': 'b\n' });
    kit.script = ({ step }) => [write('src/a.js', 'one\nTWO\nthree\nfour\n')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'change a' })) as { id: string };
    let s = await ended(id, 1);
    const add = (path: string, line: number, text: string, side = 'new', code = '') => svc.call('sessions.diffComment', { id, path, line, side, code, text }) as Promise<{ comments: S['diffComments'] }>;
    await add('src/a.js', 2, 'upper case on purpose?', 'new', 'TWO');
    await add('src/a.js', 2, 'why was it removed?', 'old', 'two');
    await add('src/a.js', 4, 'not needed', 'new', 'four');
    await add('src/a.js', 4, 'not needed – drop it', 'new', 'four');
    s = await get(id);
    assert.equal(s.diffTurn, s.turns[0].id);
    assert.deepEqual(s.diffComments!.map((c) => `${c.side}:${c.line}:${c.text}`), ['new:2:upper case on purpose?', 'old:2:why was it removed?', 'new:4:not needed – drop it']);
    await add('src/a.js', 2, '', 'old');
    assert.equal((await get(id)).diffComments!.length, 2);
    await assert.rejects(() => add('b.txt', 1, 'x'), /b\.txt is not in these changes/);
    await assert.rejects(() => add('src/a.js', 0, 'x'), /which line/);
    await assert.rejects(() => add('', 1, 'x'), /which file/);
    await assert.rejects(() => add('src/a.js', 1, 'x'.repeat(4001)), /too long/);
    await svc.call('sessions.diffComments.clear', { id });
    assert.deepEqual((await get(id)).diffComments, []);
    await assert.rejects(() => svc.call('sessions.diffComments.send', { id }), /no comment to send/);

    // sent: one message with the file, the line and its code; the comments are gone after
    await add('src/a.js', 4, 'drop this line', 'new', 'four');
    await add('src/a.js', 2, 'keep it lower case', 'new', 'TWO');
    kit.script = ({ step }) => [write('src/a.js', 'one\ntwo\nthree\n')][step];
    const r = (await svc.call('sessions.diffComments.send', { id })) as { sent: number; queued: boolean };
    assert.deepEqual([r.sent, r.queued], [2, false]);
    s = await ended(id, 2);
    assert.equal(told(), `${SAME_LANGUAGE}\n\n` + 'My comments on your changes (from View diff) – change the code as they ask; where a comment needs no change, say why:\n\nsrc/a.js:\n- line 2 `TWO`: keep it lower case\n- line 4 `four`: drop this line');
    assert.deepEqual(s.diffComments, []);
    assert.equal(s.diffTurn, s.turns[1].id, 'View diff shows the newest changes now');

    // comments on changes that were discarded cannot be sent
    await add('src/a.js', 2, 'x', 'new', 'two');
    await svc.call('sessions.discard', { id });
    await assert.rejects(() => svc.call('sessions.diffComments.send', { id }), /not in the folder any more/);
  });

  it('comments of older changes are dropped when newer ones come; written while the agent works they become its next turn', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step }) => [write('a.txt', 'A\n')][step];
    const { id } = (await svc.call('sessions.start', { project: root, text: 'one' })) as { id: string };
    await ended(id, 1);
    await svc.call('sessions.diffComment', { id, path: 'a.txt', line: 1, side: 'new', code: 'A', text: 'old comment' });
    kit.script = ({ step }) => [write('a.txt', 'AA\n')][step];
    await svc.call('sessions.send', { id, text: 'two' });
    let s = await ended(id, 2);
    assert.deepEqual(s.diffComments, [], 'the comment was about the first change');
    // a new comment drops the old one from the file too
    await svc.call('sessions.diffComment', { id, path: 'a.txt', line: 1, side: 'new', code: 'AA', text: 'new comment' });
    const saved = JSON.parse(readFileSync(join(kit.home, 'sessions', `${id}.json`), 'utf8')) as S;
    assert.deepEqual(saved.diffComments!.map((c) => c.text), ['new comment']);

    // while the agent works: queued as its next turn
    kit.script = ({ step }) => (step === 0 ? askUser('Go on?') : say('ok'));
    await svc.call('sessions.send', { id, text: 'three' });
    await until(async () => (await get(id)).ask, 60_000, 'the question');
    const r = (await svc.call('sessions.diffComments.send', { id })) as { queued: boolean };
    assert.equal(r.queued, true);
    kit.script = () => say('done');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    s = await ended(id, 4);
    assert.match(s.turns[3].text, /^My comments on your changes[\s\S]*a\.txt:\n- line 1 `AA`: new comment$/);
  });
});
