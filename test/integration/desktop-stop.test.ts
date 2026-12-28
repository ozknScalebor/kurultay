import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, git, nodeCmd, runCmd, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { slowGit } from '../slow-git.js';
import { tmpProject, TREE_WAIT } from '../helpers.js';

/**
 * Stop in a project session: one press ends the turn, whatever holds it up – the agent, git, a huge folder – and the
 * conversation goes on with the next message.
 */
const STOP_MS = 700;
const posix = process.platform !== 'win32';
const lives = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const lines = (s: Session, turn = -1) => (s.turns.at(turn)?.log.stages ?? []).flatMap((x) => x.lines).map((l) => l.what);

describe('Stop in a session', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  let slow: ReturnType<typeof slowGit> | undefined;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-stop');
    svc = kit.service({ agentStopMs: STOP_MS, compareSayMs: 200 });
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
  const start = async (project: string, text: string) => ((await svc.call('sessions.start', { project, text })) as { id: string }).id;
  const stop = (id: string) => svc.call('sessions.stop', { id });
  const view = (id: string) => kit.session(svc, id) as Promise<Session & { stopping?: boolean; pending?: string[]; unsent?: string }>;
  const stopped = async (id: string, within: number, turns = 1) => {
    const t0 = Date.now();
    await stop(id);
    const s = await until(async () => { const x = await view(id); return !x.running || x.turns.length > turns ? x : undefined; }, 30_000, 'the end of the stopped turn');
    assert.ok(Date.now() - t0 < within, `ended ${Date.now() - t0} ms after Stop`);
    return s;
  };
  /** what the stopped turn changed: said with its end or, where git needs longer than Stop waits for it, a little later */
  const changed = async (id: string) => (await until(async () => { const x = await view(id); return x.turns[0]!.result?.comparing ? undefined : x; }, 20_000, 'what it changed')).turns[0]!.result!.files.map((f) => f.path);
  /** a model that answers a message with this text only when it is let go */
  const held = () => { let open = () => {}; const p = new Promise<void>((r) => (open = r)); return { open, reply: (content: string): MockReply => ({ content, after: p }) }; };

  it('an agent that hears nothing any more: "stopping" at once, ended with its command after its time – alone; the next message goes on with the conversation', { timeout: 90_000 }, async () => {
    const [a, b] = [kit.project({ 'a.txt': 'a\n' }), kit.project({ 'b.txt': 'b\n' })];
    const other = held();
    kit.script = ({ user, step }) => (user.endsWith('OTHER work') ? other.reply('the other is done') : user.endsWith('go on') ? say('here again') : [write('made.txt', 'x\n'), { toolCall: { name: 'deaf', args: {} } }][step]);
    const idB = await start(b, 'OTHER work');
    const id = await start(a, 'build it');
    const pid = await until(async () => Number(/build in (\d+)/.exec(JSON.stringify((await view(id)).turns[0]!.log))?.[1] ?? 0), 60_000, 'the command');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await view(id)).stopping, undefined);
    const t0 = Date.now();
    assert.deepEqual(await stop(id), { ok: true });
    const now = await view(id);
    assert.deepEqual([now.running, now.stopping], [true, true], 'shown at once');
    // pressed again: the same, and no second stop
    assert.deepEqual(await stop(id), { ok: true });
    const s = await until(async () => { const x = await view(id); return !x.running ? x : undefined; }, 30_000, 'the end');
    const took = Date.now() - t0;
    assert.ok(took >= STOP_MS - 50 && took < STOP_MS + 5000 + TREE_WAIT, `${took} ms`);
    assert.deepEqual([s.status, s.turns[0]!.result?.status, s.turns[0]!.result?.error, s.stopping], ['stopped', 'stopped', 'stopped by you', undefined]);
    assert.deepEqual(await changed(id), ['made.txt'], 'what it had written is shown');
    assert.ok(lines(s).some((l) => /^Test agent \(OpenCode\) did not stop within .* – Kurultay ended its process; it starts again when it is needed$/.test(l)), lines(s).join('\n'));
    await until(() => !lives(pid), 30_000, 'the end of the command it ran');
    assert.equal((await view(idB)).running, true, 'the other session works on');
    other.open();
    assert.equal((await kit.ended(svc, idB)).turns[0]!.answer, 'the other is done');
    // the same conversation: the agent has the first message
    await svc.call('sessions.send', { id, text: 'go on' });
    const s2 = await kit.ended(svc, id);
    assert.deepEqual([s2.turns.length, s2.turns[1]!.result?.status, s2.turns[1]!.answer], [2, 'answered', 'here again']);
    assert.ok(kit.turns.at(-1)!.messages.some((m) => m.role === 'user' && String(m.content).endsWith('build it')), 'resumed, not a new one');
    assert.ok(!lines(s2).some((l) => /could not resume/.test(l)));
  });

  it('a folder of hundreds of files deleted in the turn (a build folder): Stop ends it at once, and Discard puts every file back', { timeout: 90_000 }, async () => {
    const files = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`build/d${i % 10}/f${i}.js`, `var a = ${i};\n`]));
    const root = kit.project({ 'a.txt': 'a\n', ...files });
    const gone = held();
    kit.script = ({ step }) => [runCmd(nodeCmd("require('fs').rmSync('build',{recursive:true})")), gone.reply('never')][step];
    const id = await start(root, 'clean up');
    await until(async () => (await view(id)).ask, 60_000, 'the question');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    await until(() => !existsSync(join(root, 'build')), 30_000, 'the deletion');
    const s = await stopped(id, 4000);
    gone.open();
    assert.deepEqual([s.status, (await changed(id)).length], ['stopped', 500]);
    await svc.call('sessions.discard', { id, mode: 'keep' });
    for (const [f, text] of Object.entries(files)) assert.equal(readFileSync(join(root, f), 'utf8'), text);
  });

  it('a session that waits for the folder is stopped: the next one waits for the one that works in it, too', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const first = held();
    const seen: string[] = [];
    kit.script = ({ user }) => { const w = /WORK-(\w)/.exec(user)![1]!; seen.push(w); return w === 'A' ? first.reply('A done') : say(`${w} done`); };
    const a = await start(root, 'WORK-A');
    await until(() => seen.includes('A'), 30_000, 'A at work');
    const b = await start(root, 'WORK-B');
    await until(async () => lines(await view(b)).some((l) => /another session works in this folder/.test(l)), 30_000, 'B waiting');
    assert.equal((await stopped(b, 2000)).status, 'stopped');
    const c = await start(root, 'WORK-C');
    await until(async () => lines(await view(c)).some((l) => /another session works in this folder/.test(l)), 30_000, 'C waiting');
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(seen, ['A'], 'C does not work beside A');
    first.open();
    assert.equal((await kit.ended(svc, c)).turns[0]!.answer, 'C done');
    assert.equal((await kit.ended(svc, a)).turns[0]!.answer, 'A done');
    assert.deepEqual(seen, ['A', 'C']);
    // and nobody waits for a folder nobody has
    const d = await start(root, 'WORK-D');
    assert.ok(!lines(await kit.ended(svc, d)).some((l) => /another session works/.test(l)));
  });

  it('what is written after Stop, while the turn still ends, is the next message; what waited before Stop goes back into the box', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user, step }) => (user.includes('after Stop') ? say('got it') : step === 0 ? { toolCall: { name: 'hang', args: {} } } : undefined);
    const id = await start(root, 'go');
    await until(async () => (await view(id)).turns[0]!.log.stages.some((x) => x.lines.some((l) => /task/.test(l.what))) || undefined, 30_000, 'the step');
    await svc.call('sessions.send', { id, text: 'before Stop' });
    await stop(id);
    assert.deepEqual(await svc.call('sessions.send', { id, text: 'after Stop' }), { queued: true, next: true });
    await svc.call('sessions.send', { id, text: 'and this' });
    assert.deepEqual((await view(id)).pending, ['before Stop', 'after Stop', 'and this']);
    const s = await until(async () => { const x = await view(id); return !x.running && x.turns.length === 2 ? x : undefined; }, 30_000, 'the next turn');
    assert.deepEqual([s.turns[0]!.result?.status, s.turns[1]!.text, s.turns[1]!.result?.status, s.unsent], ['stopped', 'after Stop\n\nand this', 'answered', 'before Stop']);
  });

  it('an agent that hangs in its start, or when it opens the conversation: Stop ends the turn at once; the next message starts another and hears all of it', { timeout: 90_000 }, async () => {
    kit.script = ({ user }) => say(`got: ${user.split('\n').at(-1)}`);
    for (const method of ['initialize', 'session/new']) {
      const root = kit.project({ 'a.txt': 'a\n' });
      process.env.TEST_AGENT_DEAF = method;
      const id = await start(root, 'first');
      await until(async () => lines(await view(id)).some((l) => /^starting /.test(l)), 30_000, 'the start');
      await new Promise((r) => setTimeout(r, 1000));
      delete process.env.TEST_AGENT_DEAF;
      const s = await stopped(id, 2000);
      assert.deepEqual([s.status, s.turns[0]!.result?.files], ['stopped', []], method);
      await svc.call('sessions.send', { id, text: 'second' });
      const s2 = await kit.ended(svc, id);
      assert.equal(s2.turns[1]!.answer, 'got: second', method);
      const heard = String(kit.turns.at(-1)!.messages.filter((m) => m.role === 'user').at(-1)!.content);
      assert.match(heard, /Kurultay/, 'the instructions of a new conversation');
    }
  });

  it('git holds the turn up before its message – the folder is recorded, the branch is compared: Stop does not wait; the message was never sent, the next one says all', { skip: !posix, timeout: 90_000 }, async () => {
    kit.script = ({ user }) => say(`got: ${user.split('\n').at(-1)}`);
    for (const word of ['write-tree', 'rev-parse']) {
      const root = kit.project({ 'a.txt': 'a\n' });
      const was = kit.turns.length;
      slow!.hold(word);
      const id = await start(root, 'first');
      await until(() => slow!.waits(), 30_000, `git ${word}`);
      await new Promise((r) => setTimeout(r, 1000));
      const s = await stopped(id, 1500);
      assert.deepEqual([s.status, s.turns[0]!.result?.files], ['stopped', []], word);
      assert.equal(kit.turns.length, was, 'the agent got nothing');
      slow!.free();
      await svc.call('sessions.send', { id, text: 'second' });
      const s2 = await kit.ended(svc, id);
      assert.equal(s2.turns[1]!.answer, 'got: second');
      assert.match(String(kit.turns.at(-1)!.messages.filter((m) => m.role === 'user').at(-1)!.content), /Kurultay/, 'told the instructions with the first message it gets');
      assert.ok(!lines(s2).some((l) => /cannot be shown or discarded/.test(l)), 'a stopped record is no record that failed');
    }
  });

  it('the comparison at the end takes long: it is said; after Stop the turn ends without it, the next message waits for it, and the list follows', { skip: !posix, timeout: 90_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const more = held();
    kit.script = ({ user, step }) => (user.endsWith('second') ? [write('b.txt', 'b\n'), say('two')][step] : [write('a.txt', 'changed\n'), more.reply('one')][step]);
    const id = await start(root, 'first');
    await until(() => readFileSync(join(root, 'a.txt'), 'utf8') === 'changed\n', 60_000, 'the change');
    slow!.hold('write-tree');
    more.open();
    await until(async () => lines(await view(id)).includes('comparing the folder with how it was before this turn'), 30_000, 'the line');
    const s = await stopped(id, STOP_MS + 2000);
    assert.deepEqual([s.status, s.turns[0]!.result?.files, s.turns[0]!.result?.comparing], ['stopped', [], true]);
    assert.ok(lines(s).includes('what it changed in this folder is compared after the stop – shown below when it is known'));
    await svc.call('sessions.send', { id, text: 'second' });
    await until(async () => lines(await view(id)).some((l) => /still being compared – this turn starts when that is done/.test(l)), 30_000, 'the next turn waiting');
    slow!.free();
    const s2 = await kit.ended(svc, id);
    assert.deepEqual(s2.turns.map((t) => t.result?.files.map((f) => f.path)), [['a.txt'], ['b.txt']], 'each turn its own changes');
    assert.equal(s2.turns[0]!.result?.comparing, undefined);
    await svc.call('sessions.discard', { id, mode: 'keep' });
    await svc.call('sessions.discard', { id, mode: 'keep' });
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a\n');
  });

  it('stopped while git pulls: the turn ends, git is not cut off, and the next turn in the folder waits for it', { skip: !posix, timeout: 90_000 }, async () => {
    const bare = tmpProject({}, { prefix: 'k-stop-bare-' });
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    const root = kit.project({ 'a.txt': 'a\n' });
    git(root, 'branch', '-M', 'main');
    git(root, 'remote', 'add', 'origin', bare);
    git(root, 'push', '-qu', 'origin', 'main');
    const mate = tmpProject({}, { prefix: 'k-stop-mate-' });
    git(mate, 'clone', '-q', bare, '.');
    writeFileSync(join(mate, 'new.txt'), 'new\n');
    git(mate, 'add', '-A');
    git(mate, 'commit', '-qm', 'more');
    git(mate, 'push', '-q');
    kit.script = () => say('done');
    const id = await start(root, 'first');
    await until(async () => (await view(id)).question, 60_000, 'the question');
    slow!.hold('merge');
    await svc.call('sessions.answer', { id, yes: true });
    await until(() => slow!.waits(), 30_000, 'the pull');
    const s = await stopped(id, 1500);
    assert.equal(s.status, 'stopped');
    const other = await start(root, 'other');
    await until(async () => (await view(other)).question, 60_000, 'the question again');
    await svc.call('sessions.answer', { id: other, yes: false });
    await until(async () => lines(await view(other)).some((l) => /the pull of origin\/main is still going on in this folder – this turn starts when that is done/.test(l)), 30_000, 'the other one waiting');
    slow!.free();
    assert.equal((await kit.ended(svc, other)).turns[0]!.answer, 'done');
    assert.equal(existsSync(join(root, 'new.txt')), true, 'the pull came to its end');
    rmSync(mate, { recursive: true, force: true });
  });

  it('"Stop" as the answer to a diverged branch stops there: no agent starts', { timeout: 60_000 }, async () => {
    const bare = tmpProject({}, { prefix: 'k-stop-bare-' });
    git(bare, 'init', '-q', '--bare', '-b', 'main');
    const root = kit.project({ 'a.txt': 'a\n' });
    git(root, 'branch', '-M', 'main');
    git(root, 'remote', 'add', 'origin', bare);
    git(root, 'push', '-qu', 'origin', 'main');
    git(root, 'commit', '-qm', 'theirs', '--allow-empty');
    git(root, 'push', '-q');
    git(root, 'reset', '-q', '--hard', 'HEAD~1');
    git(root, 'commit', '-qm', 'mine', '--allow-empty');
    const id = await start(root, 'first');
    await until(async () => /diverged/.test((await view(id)).question?.text ?? ''), 60_000, 'the question');
    await svc.call('sessions.answer', { id, yes: false });
    const s = await kit.ended(svc, id);
    assert.equal(s.status, 'stopped');
    assert.match(s.turns[0]!.result?.error ?? '', /^stopped: main and origin\/main have diverged/);
    assert.ok(!lines(s).some((l) => /recording the project folder|^starting /.test(l)), lines(s).join('\n'));
  });
});
