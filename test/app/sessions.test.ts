import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { askUser, desktopAgentKit, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import type { DesktopService } from '../../src/desktop/service.js';

/**
 * A project session, every path around its turns: comments on the steps of a plan (added, replaced, taken back, too
 * long, on the wrong turn, after it was handed on), Revise and Do, comments on lines of the changes (a file or line
 * that is not in them, sent, after a Discard), Discard when what the files were is no longer kept, an answer to the
 * agent's questions that leaves one out, the agent of a session, a project removed while its session works.
 */

describe('a session around its turns', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-app-sess');
    svc = kit.service();
  });
  after(async () => kit?.close());
  const get = (id: string) => kit.session(svc, id);
  const done = (id: string, n: number) => until(async () => {
    const s = await get(id);
    return !s.running && s.turns.length === n && s.turns[n - 1].result ? s : undefined;
  }, 60_000, `turn ${n}`);

  it('a plan: no comments on its steps (what should change is written in the conversation) – Do it hands it on once; every refusal says why', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user }) => (/Plan it/.test(user) ? say('1. Read a.txt\n2. Change it\n3. Test it') : /Only read it/.test(user) ? say('1. Read a.txt again') : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Plan it', mode: 'question' })) as { id: string };
    const s = await done(id, 1);
    assert.match(s.turns[0].answer ?? '', /1\. Read a\.txt/, 'the plan');
    const turn = s.turns[0].id;
    // the comments of a step are gone: no such request, and Revise is no action of the plan any more
    await assert.rejects(() => svc.call('sessions.planComment', { id, turn, step: 1, stepText: 's', text: 'x' }), /^Error: unknown request: sessions\.planComment$/);
    await assert.rejects(() => svc.call('sessions.plan', { id, turn, action: 'revise' }), /^Error: do the plan\? \(action: do\)$/);
    await assert.rejects(() => svc.call('sessions.plan', { id, turn, action: 'nope' }), /^Error: do the plan\? \(action: do\)$/);
    // what should change is written in the conversation: the agent revises the plan there
    await svc.call('sessions.send', { id, text: 'Only read it', mode: 'question' });
    const s2 = await done(id, 2);
    assert.match(s2.turns[1].answer ?? '', /Read a\.txt again/);
    assert.equal(s2.turns[0].planSent, undefined, 'the first plan was not handed on by a button');
    await assert.rejects(() => svc.call('sessions.plan', { id, turn, action: 'do' }), /^Error: a newer message came after this plan – write what to do$/);
    await assert.rejects(() => svc.call('sessions.plan', { id, turn: 'nope', action: 'do' }), /^Error: no such turn$/);
    // Do it on the newest plan: "Do the plan.", once
    await svc.call('sessions.plan', { id, turn: s2.turns[1].id, action: 'do' });
    const s3 = await done(id, 3);
    assert.match(s3.turns[2].text, /Do the plan\.$/);
    assert.equal(s3.turns[1].planSent, 'do');
    await assert.rejects(() => svc.call('sessions.plan', { id, turn: s2.turns[1].id, action: 'do' }), /a newer message came after this plan|handed on already/);
  });

  it('a plan still worked on cannot be done yet', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    kit.script = ({ user, step }) => (/Change a/.test(user) ? (step === 0 ? write('a.txt', 'A\n') : say('1. done it')) : /Slow plan/.test(user) ? { ...say('1. step'), after: held } : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Change a' })) as { id: string };
    await done(id, 1);
    await svc.call('sessions.send', { id, text: 'Slow plan', mode: 'question' });
    const running = await until(async () => {
      const x = await get(id);
      return x.running && x.turns.length === 2 ? x : undefined;
    }, 60_000, 'the second turn');
    await assert.rejects(() => svc.call('sessions.plan', { id, turn: running.turns[1].id, action: 'do' }), /^Error: the agent still works – wait until it is done$/);
    release();
    await done(id, 2);
  });

  it('comments on lines of the changes: a file or line not in them refused; added, replaced, taken back, cleared; sent as one message; none after the changes were discarded', async () => {
    const root = kit.project({ 'a.txt': 'one\ntwo\n' });
    kit.script = ({ user, step }) => (/Edit a/.test(user) ? (step === 0 ? write('a.txt', 'ONE\ntwo\nthree\n') : say('edited')) : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'nothing yet', mode: 'question' })) as { id: string };
    await done(id, 1);
    const dc = (o: Record<string, unknown>) => svc.call('sessions.diffComment', { id, path: 'a.txt', line: 1, side: 'new', code: 'ONE', text: 'why upper?', ...o }) as Promise<{ comments: Array<{ path: string; line: number; side: string; text: string }> }>;
    await assert.rejects(() => dc({}), /^Error: there are no changes to comment on$/);
    await assert.rejects(() => svc.call('sessions.diffComments.send', { id }), /^Error: no comment to send$/);
    await svc.call('sessions.send', { id, text: 'Edit a' });
    await done(id, 2);
    await assert.rejects(() => dc({ path: ' ' }), /^Error: which file\?$/);
    for (const line of [0, -1, 1.5]) await assert.rejects(() => dc({ line }), /^Error: which line\?$/);
    await assert.rejects(() => dc({ path: 'b.txt' }), /^Error: b\.txt is not in these changes$/);
    await assert.rejects(() => dc({ text: 'x'.repeat(4001) }), /^Error: the comment is too long \(4000 characters at most\)$/);
    assert.deepEqual((await dc({})).comments.map((x) => [x.line, x.side, x.text]), [[1, 'new', 'why upper?']]);
    assert.deepEqual((await dc({ text: 'keep it lower' })).comments.map((x) => x.text), ['keep it lower'], 'the same line and side: replaced');
    assert.equal((await dc({ line: 1, side: 'old', code: 'one', text: 'was fine' })).comments.length, 2, 'the old side is another place');
    assert.equal((await dc({ line: 1, side: 'old', text: '' })).comments.length, 1, 'empty: taken back');
    assert.deepEqual(await svc.call('sessions.diffComments.clear', { id }), { ok: true });
    assert.deepEqual((await get(id)).diffComments ?? [], []);
    await dc({ line: 3, code: 'three', text: 'and a test?' });
    kit.script = () => say('noted');
    const sent = (await svc.call('sessions.diffComments.send', { id })) as { sent: number };
    assert.equal(sent.sent, 1);
    const s3 = await done(id, 3);
    assert.match(s3.turns[2].text, /and a test\?/);
    assert.deepEqual(s3.diffComments ?? [], [], 'sent: gone from the list');
    // discarded: a comment can still be written, but not sent – the code it is about is gone
    await dc({ text: 'late' });
    await svc.call('sessions.discard', { id, mode: 'all' });
    await assert.rejects(() => svc.call('sessions.diffComments.send', { id }), /^Error: these changes are not in the folder any more \(discarded\) – the comments are about code that is gone$/);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'one\ntwo\n');
  });

  it('Discard: nothing to discard; what the files were before the task is no longer kept; while the turn runs', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user, step }) => (/^Write$|\nWrite$/.test(user) ? (step === 0 ? write('a.txt', 'b\n') : say('done')) : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'Hello', mode: 'question' })) as { id: string };
    await done(id, 1);
    await assert.rejects(() => svc.call('sessions.discard', { id }), /^Error: there are no changes to discard$/);
    await svc.call('sessions.send', { id, text: 'Write' });
    const s = await done(id, 2);
    rmSync(join(s.turns[1].work!, 'checkpoint.json'), { force: true });
    await assert.rejects(() => svc.call('sessions.discard', { id }), /^Error: what the files were before this task is no longer kept – it cannot be discarded$/);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'b\n', 'nothing touched');
  });

  it('the agent asks: an answer that leaves a question out (or is blank) is refused; the agent of a session: the same one changes nothing, an unknown one is named, another one while a turn runs waits', async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ step }) => (step === 0 ? { toolCall: { name: 'ask_user', args: { question: 'Which colour?', questions: [{ question: 'Which colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }, { question: 'Which size?', options: [{ label: 'S' }, { label: 'L' }] }] } } } : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: root, text: 'ask me' })) as { id: string };
    const asked = await until(async () => (await get(id)).ask, 60_000, 'the questions');
    const n = asked.questions.length;
    if (n > 1) await assert.rejects(() => svc.call('sessions.reply', { id, answers: ['Red'] }), new RegExp(`^Error: answer every question \\(${n}\\)$`));
    await assert.rejects(() => svc.call('sessions.reply', { id, answers: Array(n).fill('  ') }), new RegExp(`^Error: answer every question \\(${n}\\)$`));
    const agent = ((await get(id)) as Session & { agent?: { id: string } }).agent?.id ?? 'opencode';
    assert.deepEqual(await svc.call('sessions.setAgent', { id, agent }), { agent }, 'the same agent: nothing to change, also while it works');
    await assert.rejects(() => svc.call('sessions.setAgent', { id, agent: 'nope' }), /^Error: no such agent: nope – one of /);
    const other = agent === 'opencode' ? 'qwen' : 'opencode';
    await assert.rejects(() => svc.call('sessions.setAgent', { id, agent: other }), /^Error: the agent can be changed when the turn ends – or stop it first$/);
    await svc.call('sessions.reply', { id, answers: Array(n).fill('Red') });
    await done(id, 1);
  });

  it('a project with a session that works cannot be removed; once it is done, it goes with its sessions – the project\'s own files stay', async () => {
    const root = kit.project({ 'keep.txt': 'mine\n' });
    kit.script = ({ step }) => (step === 0 ? askUser('Go on?') : say('ok'));
    await svc.call('projects.add', { path: root });
    const { id } = (await svc.call('sessions.start', { project: root, text: 'work' })) as { id: string };
    await until(async () => (await get(id)).ask, 60_000, 'the question');
    await assert.rejects(() => svc.call('projects.remove', { path: root }), /^Error: a session of this project is working – stop it first$/);
    await svc.call('sessions.stop', { id });
    await until(async () => !(await get(id)).running || undefined, 60_000, 'the stop');
    const r = (await svc.call('projects.remove', { path: root })) as { ok: boolean; sessions: number; failed: string[] };
    assert.deepEqual(r, { ok: true, sessions: 1, failed: [] });
    await assert.rejects(() => svc.call('sessions.get', { id }), /no such session/);
    assert.equal(readFileSync(join(root, 'keep.txt'), 'utf8'), 'mine\n');
    assert.ok(!((await svc.call('projects.list')) as Array<{ path: string }>).some((p) => p.path === root));
  });

  it('the app\'s own look: the send key, the model list folded or open, a diff\'s text size and window – kept as given, anything else left as it was', async () => {
    const view = async () => (await svc.call('app.info')) as { sendKey: string; modelInfo: boolean; diffText: number };
    await svc.call('settings.save', { ui: { sendKey: 'enter', modelInfo: true, diffText: 15, diffBox: { w: 900, h: 600 } } });
    assert.deepEqual(await view().then((v) => [v.sendKey, v.modelInfo, v.diffText]), ['enter', true, 15]);
    await svc.call('settings.save', { ui: { sendKey: 'nonsense' } });
    assert.equal((await view()).sendKey, 'enter', 'an unknown key is no change');
    await svc.call('settings.save', { ui: 'not an object' });
    await svc.call('settings.save', { ui: {} });
    assert.deepEqual(await view().then((v) => [v.modelInfo, v.diffText]), [true, 15], 'nothing given: kept');
    const settings = JSON.parse(readFileSync(join(kit.home, 'settings.json'), 'utf8')) as { ui: Record<string, unknown> };
    assert.ok(settings.ui.diffBox, 'the diff window\'s size is kept');
    writeFileSync(join(kit.home, 'settings.json'), JSON.stringify(settings));
  });
});
