import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { stateDirFor } from '../../src/config.js';
import { AgentRuntime } from '../../src/agents/driver.js';
import { FolderSnapshot } from '../../src/agents/snapshot.js';
import { WorkLog, type WorkLogSnapshot } from '../../src/desktop/worklog.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, git, nodeCmd, runCmd, told as toldFirst, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import type { DesktopService } from '../../src/desktop/service.js';

/**
 * The desktop's sessions when the bundled agent works in the project folder itself: Kurultay records
 * the folder before every turn, so the changes are there when the work ends – or stops –, Discard
 * puts the folder back as it was before the task, and the agent hears of it with the next message.
 */

const read = (root: string, p: string) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : undefined);
const steps = (log: WorkLogSnapshot) => log.stages.flatMap((s) => s.lines);

describe('desktop sessions: the agent works in the folder, Discard puts it back', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-discard');
    svc = kit.service();
  });
  after(async () => kit?.close());

  const ended = (id: string, turns?: number) => until(async () => {
    const s = await kit.session(svc, id);
    return !s.running && (!turns || s.turns.length === turns) ? s : undefined;
  }, 120_000, 'the end of the turn');
  const start = async (root: string, text: string) => ((await svc.call('sessions.start', { project: root, text, mode: 'task' })) as { id: string }).id;
  const discard = (id: string, mode?: string) => svc.call('sessions.discard', { id, ...(mode ? { mode } : {}) }) as Promise<{ ok: boolean; restored?: string[]; kept?: string[]; changedSince?: string[] }>;
  /** the message the agent got at the start of the last turn */
  const told = () => String(kit.turns.at(-1)!.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');

  it('a task changes the folder – with its tools and its commands; Discard puts it back and the next message tells the agent', async (t) => {
    const root = kit.project({ 'a.txt': 'one\n', 'b.txt': 'two\n', 'c.txt': 'three\n' });
    kit.script = ({ step }) => [
      write('a.txt', 'ONE\n'),
      write('pkg/new/x.txt', 'x\n'),
      runCmd(nodeCmd("const fs=require('fs');fs.unlinkSync('c.txt');fs.writeFileSync('b.txt','TWO by a command\\n');fs.mkdirSync('gen');fs.writeFileSync('gen/out.txt','made\\n')")),
    ][step];
    const id = await start(root, 'Implement the change in a.txt');
    // the command is asked first (ask before commands): the answer is given in the session
    const asked = await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the permission question');
    assert.match(asked.questions[0].question, /^The agent wants to run: node -e/);
    assert.deepEqual(asked.questions[0].options.map((o) => o.label), ['Allow', 'Allow all commands for this session', 'Reject']);
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const done = await ended(id);
    assert.equal(done.status, 'done');
    const r = done.turns[0].result!;
    assert.deepEqual([r.status, r.applied, r.discarded], ['done', true, undefined]);
    assert.deepEqual(r.files.map((f) => f.path).sort(), ['a.txt', 'b.txt', 'c.txt', 'gen/out.txt', 'pkg/new/x.txt']);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), read(root, 'c.txt'), read(root, 'pkg/new/x.txt'), read(root, 'gen/out.txt')], ['ONE\n', 'TWO by a command\n', undefined, 'x\n', 'made\n']);
    assert.ok(steps(done.turns[0].log).some((l) => /^5 files changed in your folder – Discard puts them back$/.test(l.what)));
    assert.ok(steps(done.turns[0].log).some((l) => l.k === 'write' && /^writing pkg\/new\/x\.txt$/.test(l.what)), 'the agent\'s steps are in the log');
    assert.ok(steps(done.turns[0].log).some((l) => l.k === 'run' && /^running `node -e/.test(l.what)));
    assert.match(((await svc.call('sessions.diff', { id })) as { diff: string }).diff, /-two\n\+TWO by a command/);

    const d = await discard(id);
    assert.equal(d.ok, true);
    assert.deepEqual([...d.restored!].sort(), ['a.txt', 'b.txt', 'c.txt', 'gen/out.txt', 'pkg/new/x.txt']);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), read(root, 'c.txt')], ['one\n', 'two\n', 'three\n']);
    assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all').split('\n').filter((l) => l && !/ (pkg|gen)\//.test(l)).join('\n'), '', 'the files are as git has them');
    const after1 = await kit.session(svc, id);
    assert.deepEqual([after1.turns[0].result?.applied, after1.turns[0].result?.discarded?.restored, after1.status], [false, 5, 'done']);
    assert.ok(steps(after1.turns[0].log).some((l) => /discarded – 5 files put back as they were before this task/.test(l.what)));
    await assert.rejects(discard(id), /there are no changes to discard/);

    kit.script = () => undefined;
    const prompt = t.mock.method(AgentRuntime.prototype, 'prompt');
    await svc.call('sessions.send', { id, text: 'Go on from where we are', mode: 'task' });
    await ended(id, 2);
    // (told again when the conversation is shortened: the message before still holds then, but its work is gone)
    assert.match(prompt.mock.calls[0]!.arguments[4]!, /^\[Kurultay\] The user DISCARDED [^\n]*\n\nGo on from where we are$/);
    assert.match(told(), /^\[Kurultay\] The user DISCARDED the changes of message 1 \("Implement the change in a\.txt"\) after it: [^\n]*a\.txt[^\n]* are back as before that message\. That change is NOT in the project any more – [^\n]*do not build on it\.\n\nGo on from where we are$/);
    assert.equal((await kit.session(svc, id)).notes, undefined, 'the note went with that message, once');
    // the agent kept the conversation: the first message is still in what it sends the model
    assert.ok(kit.turns.at(-1)!.messages.some((m) => m.role === 'user' && m.content === `${toldFirst(root)}Implement the change in a.txt`));
  });

  it('a task in which the agent goes to another branch: its own file is the change, not the branch\'s; Discard leaves the branch as git has it', async () => {
    const root = kit.project({ 'a.txt': 'old\n', 'b.txt': 'old\n', 'gone.txt': 'old\n' });
    // (the agent's own git writes the files as this one reads them)
    git(root, 'config', 'core.autocrlf', 'false');
    git(root, 'checkout', '-qb', 'kurultay/ABC-2');
    for (const f of ['a.txt', 'b.txt', 'new.txt']) writeFileSync(join(root, f), 'work of ABC-2\n');
    git(root, 'rm', '-q', 'gone.txt');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'the work of ABC-2');
    git(root, 'checkout', '-q', '-');
    kit.script = ({ step }) => [runCmd('git checkout -q kurultay/ABC-2'), write('note.md', 'one line\n')][step];
    const id = await start(root, 'Go to the branch of ABC-2 and write a note');
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the permission question');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const done = await ended(id);
    assert.deepEqual(done.turns[0].result!.files, [{ path: 'note.md', added: 1, removed: 0 }]);
    const said = steps(done.turns[0].log).map((l) => l.what);
    assert.ok(said.includes('1 file changed in your folder – Discard puts it back'), said.join('\n'));
    assert.ok(said.some((l) => /^git brought 4 files of other commits into the folder \(checkout: moving from \w+ to kurultay\/ABC-2\) – not counted as changes of this turn, and Discard leaves them as they are$/.test(l)), said.join('\n'));
    assert.deepEqual((await discard(id)).restored, ['note.md']);
    assert.equal(git(root, 'status', '--porcelain', '--branch').trim(), '## kurultay/ABC-2', 'the branch is as it was');
  });

  it('… to one with other rules of what is ignored, where it commits and pulls: what is shown is its work, and Discard leaves the person\'s ignored files', async () => {
    const root = kit.project({ '.gitignore': '.env\n', 'a.txt': 'old\n' });
    // (its own commands commit there)
    for (const [k, v] of [['user.name', 't'], ['user.email', 't@t'], ['core.autocrlf', 'false']]) git(root, 'config', k!, v!);
    git(root, 'checkout', '-qb', 'server');
    writeFileSync(join(root, 'b.txt'), 'theirs\n');
    git(root, 'rm', '-q', '.gitignore');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'theirs');
    git(root, 'checkout', '-q', '-');
    writeFileSync(join(root, '.env'), 'secret\n');
    kit.script = ({ step }) => [write('a.txt', 'new\n'), runCmd('git commit -qam mine && git pull -q --rebase . server')][step];
    const id = await start(root, 'Change a.txt and bring it up to date');
    await until(async () => (await kit.session(svc, id)).ask, 60_000, 'the permission question');
    await svc.call('sessions.reply', { id, answers: ['Allow'] });
    const done = await ended(id);
    assert.deepEqual(done.turns[0].result!.files, [{ path: 'a.txt', added: 1, removed: 1 }]);
    assert.deepEqual((await discard(id)).restored, ['a.txt']);
    assert.deepEqual(['.env', 'a.txt', 'b.txt'].map((f) => read(root, f)), ['secret\n', 'old\n', 'theirs\n']);
  });

  it('a task that is stopped: what it had changed by then is in the folder, shown with the turn, and Discard puts it back', async () => {
    const root = kit.project({ 'a.txt': 'one\n' });
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    kit.script = ({ step }) => [write('a.txt', 'half done\n'), write('b.txt', 'b\n'), { content: 'never', after: held } as MockReply][step];
    const id = await start(root, 'Implement the change in a.txt');
    await until(() => read(root, 'b.txt') === 'b\n', 60_000, 'the agent\'s second file in the folder');
    assert.deepEqual(await svc.call('sessions.stop', { id }), { ok: true });
    const stopped = await ended(id);
    release();
    const r = stopped.turns[0].result!;
    assert.deepEqual([stopped.status, r.status, r.applied], ['stopped', 'stopped', true]);
    assert.match(r.error ?? '', /stopped by you/);
    assert.deepEqual(r.files.map((f) => f.path).sort(), ['a.txt', 'b.txt']);
    assert.match(((await svc.call('sessions.diff', { id })) as { diff: string }).diff, /-one\n\+half done/);
    assert.deepEqual((await discard(id)).restored?.sort(), ['a.txt', 'b.txt']);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt')], ['one\n', undefined]);
    kit.script = () => undefined;
    await svc.call('sessions.send', { id, text: 'Try it again', mode: 'task' });
    await ended(id, 2);
    assert.match(told(), /The user DISCARDED the changes of message 1 [^\n]*: (a\.txt, b\.txt|b\.txt, a\.txt) are back as before that message\./);
  });

  it('files the person changed after the task: named first and nothing is touched; "keep" leaves them, "all" puts them back too', async () => {
    const root = kit.project({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    kit.script = ({ step }) => [write('a.txt', 'ONE\n'), write('b.txt', 'TWO\n'), write('n.txt', 'n\n')][step];
    const id = await start(root, 'Implement the change');
    await ended(id);
    writeFileSync(join(root, 'b.txt'), 'TWO – and I went on here\n');
    assert.deepEqual(await discard(id), { ok: false, changedSince: ['b.txt'] });
    assert.deepEqual([read(root, 'a.txt'), read(root, 'n.txt')], ['ONE\n', 'n\n']);
    const kept = await discard(id, 'keep');
    assert.deepEqual([kept.ok, [...kept.restored!].sort(), kept.kept], [true, ['a.txt', 'n.txt'], ['b.txt']]);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), read(root, 'n.txt')], ['one\n', 'TWO – and I went on here\n', undefined]);
    kit.script = () => undefined;
    await svc.call('sessions.send', { id, text: 'Go on', mode: 'task' });
    await ended(id, 2);
    assert.match(told(), /DISCARDED the changes of message 1 [^\n]*; b\.txt was edited by the user afterwards and kept as it is\./);

    const root2 = kit.project({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    kit.script = ({ step }) => [write('a.txt', 'ONE\n'), write('b.txt', 'TWO\n')][step];
    const id2 = await start(root2, 'Implement the change');
    await ended(id2);
    writeFileSync(join(root2, 'b.txt'), 'TWO – and I went on here\n');
    const all = await discard(id2, 'all');
    assert.deepEqual([all.ok, [...all.restored!].sort(), all.kept], [true, ['a.txt', 'b.txt'], []]);
    assert.deepEqual([read(root2, 'a.txt'), read(root2, 'b.txt')], ['one\n', 'two\n']);
  });

  it('a repository with "* text=auto" whose files have CRLF on the disk, as git writes them on Windows: a changed line counts as one line, and Discard writes the same bytes back', async () => {
    const before = Array.from({ length: 40 }, (_, i) => `line ${i + 1}\r\n`).join('');
    const root = kit.project({ '.gitattributes': '* text=auto\n', 'node.ino': before });
    // (an agent's edit keeps the line ends of the file)
    kit.script = ({ step }) => [write('node.ino', before.replace('line 5\r\n', 'line 5, changed\r\n'))][step];
    const id = await start(root, 'Implement the change in node.ino');
    const done = await ended(id);
    assert.deepEqual(done.turns[0].result!.files, [{ path: 'node.ino', added: 1, removed: 1 }]);
    assert.deepEqual(((await svc.call('sessions.diff', { id })) as { diff: string }).diff.split('\n').filter((l) => /^[+-](?![+-])/.test(l)).map((l) => l.trimEnd()), ['-line 5', '+line 5, changed']);
    assert.deepEqual((await discard(id)).restored, ['node.ino']);
    assert.equal(read(root, 'node.ino'), before);
  });

  it('several tasks in a session: Discard takes the last one whose changes are still there, then the one before; never while it works', async () => {
    const root = kit.project({ 'a.txt': 'v0\n' });
    let held: Promise<void> | undefined;
    kit.script = ({ step, user }) => {
      const n = /third/.test(user) ? 3 : /second/.test(user) ? 2 : 1;
      if (step === 2 && held) return { content: 'ok', after: held } as MockReply;
      return [write('a.txt', `v${n}\n`), write(`made-${n}.txt`, `${n}\n`)][step];
    };
    const id = await start(root, 'Implement the first change');
    await ended(id, 1);
    let release = () => {};
    held = new Promise<void>((r) => (release = r));
    await svc.call('sessions.send', { id, text: 'Implement the second change', mode: 'task' });
    await until(() => read(root, 'made-2.txt') === '2\n', 60_000, 'the second task at work');
    await assert.rejects(discard(id), /the session is working – stop it first/);
    release();
    held = undefined;
    const two = await ended(id, 2);
    assert.deepEqual([read(root, 'a.txt'), two.turns.map((t) => t.result?.applied)], ['v2\n', [true, true]]);
    assert.deepEqual((await discard(id)).restored?.sort(), ['a.txt', 'made-2.txt']);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'made-1.txt'), read(root, 'made-2.txt')], ['v1\n', '1\n', undefined]);
    assert.deepEqual((await discard(id)).restored?.sort(), ['a.txt', 'made-1.txt']);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'made-1.txt')], ['v0\n', undefined]);
    await assert.rejects(discard(id), /there are no changes to discard/);
    assert.equal(git(root, 'status', '--porcelain'), '');
  });

  it('Kurultay closed in the middle of a task: at the next start the turn shows what it left in the folder, and Discard still puts it back', async () => {
    const root = kit.project({ 'a.txt': 'one\n', 'keep.txt': 'k\n' });
    // the record Kurultay took before the turn, then the folder half changed by an agent that never finished
    const work = join(stateDirFor(root), 'sessions', 'desktop-turn-1');
    mkdirSync(work, { recursive: true });
    const tree = await new FolderSnapshot(root, join(stateDirFor(root), 'snapshot.git')).take();
    writeFileSync(join(work, 'before.tree'), tree);
    writeFileSync(join(root, 'a.txt'), 'half done\n');
    mkdirSync(join(root, 'made'), { recursive: true });
    writeFileSync(join(root, 'made/new.txt'), 'new\n');
    mkdirSync(join(kit.home, 'sessions'), { recursive: true });
    const log = new WorkLog('session').snapshot();
    writeFileSync(join(kit.home, 'sessions', 'cutoff.json'), JSON.stringify({ id: 'cutoff', project: root, title: 't', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', status: 'running', turns: [{ id: 'turn-1', text: 'Implement it', mode: 'task', at: '2026-01-01T00:00:00Z', log, todos: [], work }] }));
    const again = kit.service();
    const s = await until(async () => {
      const x = (await again.call('sessions.get', { id: 'cutoff' })) as Session;
      return x.turns[0].result?.applied ? x : undefined;
    }, 30_000, 'the cut-off turn\'s changes');
    const r = s.turns[0].result!;
    assert.deepEqual([s.status, r.status, r.applied], ['stopped', 'stopped', true]);
    assert.match(r.error ?? '', /Kurultay was closed while it worked/);
    assert.deepEqual(r.files.map((f) => f.path).sort(), ['a.txt', 'made/new.txt']);
    const d = (await again.call('sessions.discard', { id: 'cutoff' })) as { ok: boolean; restored: string[] };
    assert.deepEqual([d.ok, [...d.restored].sort()], [true, ['a.txt', 'made/new.txt']]);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'made/new.txt'), read(root, 'keep.txt')], ['one\n', undefined, 'k\n']);
  });

  it('… and closed when a turn of an Auto issue had ended already, before it was known what it changed: found all the same', async () => {
    for (const status of ['stopped', 'failed', 'done'] as const) {
      const root = kit.project({ 'a.txt': 'one\n' });
      const work = join(stateDirFor(root), 'sessions', `ended-${status}`);
      mkdirSync(work, { recursive: true });
      writeFileSync(join(work, 'before.tree'), await new FolderSnapshot(root, join(stateDirFor(root), 'snapshot.git')).take());
      writeFileSync(join(root, 'a.txt'), 'two\n');
      const turn = (id: string, more = {}) => ({ id, text: 'Implement it', mode: 'task', at: '2026-01-01T00:00:00Z', log: new WorkLog('session').snapshot(), todos: [], ...more });
      writeFileSync(join(kit.home, 'sessions', `ended-${status}.json`), JSON.stringify({ id: `ended-${status}`, project: root, title: 't', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', status, turns: [turn('turn-0'), turn('turn-1', { work })] }));
      const again = kit.service();
      const s = await until(async () => {
        const x = (await again.call('sessions.get', { id: `ended-${status}` })) as Session;
        return x.turns[1].result && !(x.turns[1].result as { comparing?: boolean }).comparing ? x : undefined;
      }, 30_000, 'what it changed');
      const r = s.turns[1].result!;
      assert.deepEqual([s.status, r.status, r.files.map((f) => f.path), s.turns[0].result], [status, status, ['a.txt'], undefined]);
      assert.equal(r.error, status === 'done' ? undefined : 'Kurultay was closed before it was known what it changed');
      assert.deepEqual(((await again.call('sessions.discard', { id: `ended-${status}` })) as { restored: string[] }).restored, ['a.txt']);
    }
  });

  it('a turn with nothing to put back, and a session that is deleted keeps its changes in the folder', async () => {
    const root = kit.project({ 'a.txt': 'one\n' });
    kit.script = () => ({ content: 'It is fine as it is.' });
    const id = await start(root, 'Is a.txt fine?');
    const none = await ended(id);
    assert.deepEqual([none.turns[0].result?.status, none.turns[0].result?.files, none.turns[0].result?.applied, none.turns[0].answer], ['answered', [], false, 'It is fine as it is.']);
    await assert.rejects(discard(id), /there are no changes to discard/);
    kit.script = ({ step }) => [write('a.txt', 'ONE\n')][step];
    await svc.call('sessions.send', { id, text: 'Change it', mode: 'task' });
    await ended(id, 2);
    assert.equal(read(root, 'a.txt'), 'ONE\n');
    await svc.call('sessions.remove', { id });
    assert.equal(read(root, 'a.txt'), 'ONE\n', 'deleting the session does not undo its work');
    await assert.rejects(discard(id), /no such session/);
  });
});
