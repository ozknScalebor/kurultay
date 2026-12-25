import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, git, nodeCmd, runCmd, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { slowGit } from '../slow-git.js';

/**
 * What comes after a Stop: the message the agent never read is not lost, nothing touches the folder while the stopped
 * turn is still compared, and Discard says what it cannot put back.
 */
const STOP_MS = 700;
const posix = process.platform !== 'win32';
const lines = (s: Session, turn = -1) => (s.turns.at(turn)?.log.stages ?? []).flatMap((x) => x.lines).map((l) => l.what);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('After Stop in a session', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  let slow: ReturnType<typeof slowGit> | undefined;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-stop-held');
    svc = kit.service({ agentStopMs: STOP_MS, compareSayMs: 200, agentIdleMs: 300 });
    if (posix) slow = slowGit();
  });
  afterEach(() => {
    slow?.free();
    delete process.env.TEST_AGENT_DEAF;
  });
  after(async () => {
    slow?.close();
    await kit?.close();
  });
  type View = Session & { unsent?: string };
  const start = async (project: string, text: string) => ((await svc.call('sessions.start', { project, text })) as { id: string }).id;
  const view = (id: string) => kit.session(svc, id) as Promise<View>;
  const stopped = async (id: string, within: number) => {
    const t0 = Date.now();
    await svc.call('sessions.stop', { id });
    const s = await until(async () => { const x = await view(id); return x.running ? undefined : x; }, 30_000, 'the end of the stopped turn');
    assert.ok(Date.now() - t0 < within, `ended ${Date.now() - t0} ms after Stop`);
    return s;
  };
  const held = () => { let open = () => {}; const p = new Promise<void>((r) => (open = r)); return { open, reply: (content: string): MockReply => ({ content, after: p }) }; };
  /** what the person said, as the agent has it */
  const heard = () => kit.turns.at(-1)!.messages.filter((m) => m.role === 'user').map((m) => String(m.content));

  it('git does not come back with the old text of a file the agent wrote (its encoding is looked at after each edit): Stop ends the turn all the same, and the list of changes follows', { skip: !posix, timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const more = held();
    kit.script = ({ step }) => [write('a.txt', 'changed\n'), more.reply('done')][step];
    slow!.hold('cat-file');
    const id = await start(root, 'first');
    await until(() => slow!.waits(), 30_000, 'git');
    more.open();
    await wait(300);
    const s = await stopped(id, STOP_MS + 1500);
    assert.deepEqual([s.status, s.turns[0]!.result?.comparing], ['stopped', true]);
    slow!.free();
    const s2 = await until(async () => { const x = await view(id); return x.turns[0]!.result?.comparing ? undefined : x; }, 20_000, 'the list');
    assert.deepEqual(s2.turns[0]!.result?.files.map((f) => f.path), ['a.txt']);
    await svc.call('sessions.discard', { id, mode: 'keep' });
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a\n');
  });

  it('while a stopped turn is still compared nothing else changes the folder: no Discard of an earlier turn, no other branch – what it changed is its own', { skip: !posix, timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    git(root, 'branch', 'other');
    const more = held();
    kit.script = ({ user, step }) => (user.endsWith('second') ? [write('b.txt', 'two\n'), more.reply('done')][step] : [write('a.txt', 'one\n'), say('ok')][step]);
    const id = await start(root, 'first');
    await kit.ended(svc, id);
    await svc.call('sessions.send', { id, text: 'second' });
    await until(() => readFileSync(join(root, 'b.txt'), 'utf8') === 'two\n', 30_000, 'the change');
    slow!.hold('write-tree');
    assert.equal((await stopped(id, STOP_MS + 1500)).turns[1]!.result?.comparing, true);
    const still = /^Error: what the stopped turn changed in this folder is still being compared – try again in a moment$/;
    await assert.rejects(svc.call('sessions.discard', { id, mode: 'keep' }), still);
    await assert.rejects(svc.call('git.stage', { project: root, files: ['a.txt'], on: true }), still);
    const moved = (await svc.call('git.checkout', { project: root, branch: 'other' }).catch((e: Error) => ({ ok: false, error: e.message }))) as { ok?: boolean; error?: string };
    assert.match(moved.error ?? '', /still being compared – try again in a moment/);
    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD').trim() === 'other', false);
    slow!.free();
    const s = await until(async () => { const x = await view(id); return x.turns[1]!.result?.comparing ? undefined : x; }, 20_000, 'the list');
    assert.deepEqual(s.turns.map((t) => t.result?.files.map((f) => f.path)), [['a.txt'], ['b.txt']]);
    // one press each, the newest first
    await svc.call('sessions.discard', { id, mode: 'keep' });
    assert.deepEqual([readFileSync(join(root, 'a.txt'), 'utf8'), readFileSync(join(root, 'b.txt'), 'utf8')], ['one\n', 'b\n']);
    await svc.call('sessions.discard', { id, mode: 'keep' });
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a\n');
  });

  it('a message stopped before the agent had it: the agent hears it with the next one – once, and not as something to do', { skip: !posix, timeout: 90_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user }) => say(`ok: ${user.split('\n').at(-1)}`);
    const id = await start(root, 'hello');
    await kit.ended(svc, id);
    // stopped while the folder is recorded
    slow!.hold('write-tree');
    await svc.call('sessions.send', { id, text: 'rename Foo to Bar' });
    await until(() => slow!.waits(), 20_000, 'git');
    await wait(500);
    await stopped(id, 1500);
    slow!.free();
    await svc.call('sessions.send', { id, text: 'go on' });
    let s = await kit.ended(svc, id);
    assert.equal(s.turns.at(-1)!.answer, 'ok: go on');
    assert.match(heard().at(-1)!, /the person had written this and stopped it before it reached you – you do not know it yet, and nothing of it is done:\s+rename Foo to Bar/);
    await svc.call('sessions.send', { id, text: 'and now?' });
    s = await kit.ended(svc, id);
    assert.doesNotMatch(heard().at(-1)!, /rename Foo/);
    // the agent hangs before it reads it, and is ended
    await wait(1000);
    process.env.TEST_AGENT_DEAF = 'session/prompt';
    await svc.call('sessions.send', { id, text: 'delete the old API' });
    await until(async () => lines(await view(id)).some((l) => /^starting |^Test agent .* works on it/.test(l)), 20_000, 'the start');
    await wait(2000);
    delete process.env.TEST_AGENT_DEAF;
    s = await stopped(id, STOP_MS + 5000);
    assert.equal(s.turns.at(-1)!.result?.status, 'stopped');
    await svc.call('sessions.send', { id, text: 'go on, please' });
    s = await kit.ended(svc, id);
    assert.equal(s.turns.at(-1)!.answer, 'ok: go on, please');
    assert.match(heard().at(-1)!, /nothing of it is done:\s+delete the old API/);
  });

  it('what was written and is not sent stays in the box when the app closes and opens', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const app = kit.service({ agentStopMs: STOP_MS });
    kit.script = () => ({ toolCall: { name: 'hang', args: {} } });
    const { id } = (await app.call('sessions.start', { project: root, text: 'go' })) as { id: string };
    await until(async () => (await kit.session(app, id)).turns[0]!.log.stages.some((x) => x.lines.some((l) => /task/.test(l.what))), 30_000, 'the step');
    await app.call('sessions.send', { id, text: 'and then this' });
    await app.call('sessions.stop', { id });
    await until(async () => !(await kit.session(app, id)).running, 20_000, 'the end');
    assert.equal(((await kit.session(app, id)) as View).unsent, 'and then this');
    await app.dispose();
    let again = kit.service({ agentStopMs: STOP_MS });
    assert.equal(((await kit.session(again, id)) as View & { box?: string }).unsent, 'and then this');
    assert.equal(((await kit.session(again, id)) as View & { box?: string }).box, undefined);
    assert.deepEqual(await again.call('sessions.takeUnsent', { id }), { text: 'and then this' });
    await again.dispose();
    again = kit.service({ agentStopMs: STOP_MS });
    assert.equal(((await kit.session(again, id)) as View).unsent, undefined, 'taken once');
  });

  it('a file whose content is not kept (binary): it is said that Discard cannot put it back, and Discard names it', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    writeFileSync(join(root, 'logo.bin'), Buffer.from([1, 0, 2, 0]));
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'logo');
    kit.script = ({ user, step }) => (user.endsWith('again') ? [runCmd(nodeCmd("require('fs').unlinkSync('logo.bin')")), say('gone')][step] : [write('a.txt', 'x\n'), runCmd(nodeCmd("require('fs').unlinkSync('logo.bin')")), say('gone')][step]);
    const allow = async (id: string) => { await until(async () => (await view(id)).ask, 30_000, 'the question'); await svc.call('sessions.reply', { id, answers: ['Allow'] }); return kit.ended(svc, id); };
    const id = await start(root, 'clean up');
    let s = await allow(id);
    assert.deepEqual(s.turns[0]!.result?.files.map((f) => [f.path, (f as { unkept?: true }).unkept]), [['a.txt', undefined], ['logo.bin', true]]);
    assert.ok(lines(s).includes('Discard cannot put 1 of them back: binary, or too large to keep'), lines(s).join('\n'));
    assert.deepEqual(await svc.call('sessions.discard', { id, mode: 'ask' }), { ok: true, restored: ['a.txt'], kept: [], lost: ['logo.bin'] });
    assert.equal(existsSync(join(root, 'logo.bin')), false);
    // nothing of a turn can be put back: said, and the turn does not count as discarded
    writeFileSync(join(root, 'logo.bin'), Buffer.from([1, 0, 2, 0]));
    await svc.call('sessions.send', { id, text: 'again' });
    s = await allow(id);
    assert.match(heard().at(-1)!, /DISCARDED[^]*a\.txt is back[^]*logo\.bin could not be put back/);
    await assert.rejects(svc.call('sessions.discard', { id, mode: 'ask' }), /^Error: Discard cannot put logo\.bin back: what was in it is not kept \(binary, or too large\)$/);
    assert.equal((await view(id)).turns[1]!.result?.discarded, undefined);
    if (existsSync(join(root, 'logo.bin'))) unlinkSync(join(root, 'logo.bin'));
  });
});
