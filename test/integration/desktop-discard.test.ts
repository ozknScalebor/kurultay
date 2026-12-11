import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService, type SessionData } from '../../src/desktop/service.js';
import { WorkLog, type WorkLogSnapshot } from '../../src/desktop/worklog.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { isAgent, lastUser, tmpProject, toolResults } from '../helpers.js';

/**
 * The desktop's sessions when the agent works in the project folder itself: nothing waits to be
 * applied, the changes are there when the work ends – or stops –, Discard puts the folder back as
 * it was before the task, and the agent of the next turn knows that it did.
 */

const home = tmpProject({}, { prefix: 'k-desktop-discard-home-' });
process.env.KURULTAY_HOME = home;

type Session = SessionData & { running: boolean; turns: Array<SessionData['turns'][number] & { log: WorkLogSnapshot }> };
type Agent = (step: number, q: MockRequest, last: string) => MockReply | undefined;

async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const call = (name: string, args: Record<string, unknown>): MockReply => ({ toolCall: { name, args } });
const node = (js: string) => `node -e "${js.replace(/"/g, '\\"')}"`;
const read = (root: string, p: string) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : undefined);
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
// a session's log is one list of steps now: every part of the work is in it
const stage = (log: WorkLogSnapshot, id: string) => log.stages.find((s) => s.id === id) ?? log.stages[0];

describe('desktop sessions: work in the folder, Discard puts it back', () => {
  let mock: MockServerHandle;
  let svc: DesktopService;
  /** the agent of the test: what it does at each step */
  let agent: Agent = () => undefined;
  /** what every agent was given when it started (its instructions and the task with the history) */
  const prompts: string[] = [];

  before(async () => {
    mock = await startMockServer([
      {
        id: 'm1',
        quality: 'good',
        tools: true,
        ctx: 65_536,
        handler: (q) => {
          if (isAgent(q.messages)) {
            const step = toolResults(q.messages);
            if (step === 0) prompts.push(q.messages.map((m) => m.content ?? '').join('\n'));
            const last = [...q.messages].reverse().find((m) => m.role === 'tool' || (m.role === 'user' && (m.content ?? '').startsWith('<tool_result')))?.content ?? '';
            return agent(step, q, last) ?? call('finish', { summary: 'The work is done.' });
          }
          if (/You are the planner of a team/.test(lastUser(q.messages))) return { content: JSON.stringify({ subtasks: [{ id: 'T1', title: 'the work', description: 'do it' }] }) };
          return undefined;
        },
      },
    ]);
    svc = new DesktopService({ heartbeatMs: 20, quietMs: 30 });
  });
  after(async () => {
    await svc?.dispose();
    await mock?.close();
  });

  const project = (files: Record<string, string>) => {
    const root = tmpProject({ '.gitignore': '.kurultay/\n', 'kurultay.config.json': JSON.stringify({ baseUrl: mock.url, endpointName: 'e', models: ['m1'], skills: { includeUser: false } }), ...files }, { prefix: 'k-desktop-discard-' });
    git(root, 'init', '-q');
    git(root, 'config', 'core.autocrlf', 'false');
    git(root, 'add', '-A');
    git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
    return root;
  };
  const session = (id: string) => svc.call('sessions.get', { id }) as Promise<Session>;
  const ended = (id: string, turns?: number) =>
    until(async () => {
      const s = await session(id);
      return !s.running && (!turns || s.turns.length === turns) ? s : undefined;
    }, 120_000, 'the end of the turn');
  const start = async (root: string, text: string) => ((await svc.call('sessions.start', { project: root, text, mode: 'task' })) as { id: string }).id;
  const discard = (id: string, mode?: string) => svc.call('sessions.discard', { id, ...(mode ? { mode } : {}) }) as Promise<{ ok: boolean; restored?: string[]; kept?: string[]; changedSince?: string[] }>;

  it('a task changes the folder; Discard puts back what it changed, removes what it made – also what its commands made – and the next turn\'s agent is told', async () => {
    const root = project({ 'a.txt': 'one\n', 'b.txt': 'two\n', 'c.txt': 'three\n' });
    agent = (step) =>
      [
        call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' }),
        call('write_file', { path: 'pkg/new/x.txt', content: 'x\n' }),
        call('read_file', { path: 'c.txt' }),
        call('delete_file', { path: 'c.txt' }),
        call('run_command', { command: node("const fs=require('fs');fs.writeFileSync('b.txt','TWO by a command\\n');fs.mkdirSync('gen');fs.writeFileSync('gen/out.txt','made\\n')") }),
      ][step];
    const id = await start(root, 'Implement the change in a.txt');
    const done = await ended(id);
    assert.equal(done.status, 'done');
    const r = done.turns[0].result!;
    assert.deepEqual([r.status, r.applied, r.discarded], ['completed', true, undefined]);
    assert.deepEqual(r.files.map((f) => f.path).sort(), ['a.txt', 'b.txt', 'c.txt', 'gen/out.txt', 'pkg/new/x.txt']);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), read(root, 'c.txt'), read(root, 'pkg/new/x.txt'), read(root, 'gen/out.txt')], ['ONE\n', 'TWO by a command\n', undefined, 'x\n', 'made\n']);
    assert.ok(stage(done.turns[0].log, 'apply').lines.some((l) => /^5 files changed in your folder – Discard puts them back$/.test(l.what)));
    assert.match(((await svc.call('sessions.diff', { id })) as { diff: string }).diff, /-two\n\+TWO by a command/);

    const d = await discard(id);
    assert.equal(d.ok, true);
    assert.deepEqual([...d.restored!].sort(), ['a.txt', 'b.txt', 'c.txt', 'gen/out.txt', 'pkg/new/x.txt']);
    assert.deepEqual(d.kept, []);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), read(root, 'c.txt')], ['one\n', 'two\n', 'three\n']);
    assert.ok(!existsSync(join(root, 'pkg')) && !existsSync(join(root, 'gen')), 'the folders made for the new files are gone too');
    assert.equal(git(root, 'status', '--porcelain'), '', 'the folder is as git has it');
    const after1 = await session(id);
    assert.deepEqual([after1.turns[0].result?.applied, after1.turns[0].result?.discarded?.restored, after1.status], [false, 5, 'done']);
    assert.ok(stage(after1.turns[0].log, 'apply').lines.some((l) => /discarded – 5 files put back as they were before this task/.test(l.what)));
    await assert.rejects(discard(id), /there are no changes to discard/);

    // the next turn: the agent is told the change is gone, and reads the file as it is again
    const seen: string[] = [];
    agent = (step, _q, last) => {
      if (step === 1) seen.push(last);
      return [call('read_file', { path: 'a.txt' })][step];
    };
    await svc.call('sessions.send', { id, text: 'Go on from where we are', mode: 'task' });
    await ended(id, 2);
    const told = prompts.at(-1)!;
    // the conversation goes on: the first message is there, and the note that its change is gone comes with the new one
    assert.match(told, /# TASK\nImplement the change in a\.txt/);
    assert.match(told, /\[Kurultay\] The user DISCARDED the changes of message 1 \("Implement the change in a\.txt"\) after it: [^\n]*a\.txt[^\n]* are back as before that message\. That change is NOT in the project any more – [^\n]*do not build on it\.\n\nGo on from where we are$/);
    assert.ok(!told.includes('the change is in the project folder'));
    assert.equal((await session(id)).notes, undefined, 'the note went with that message, once');
    assert.match(seen[0], /one/);
    assert.ok(!/ONE/.test(seen[0]), 'the file is as it was before the discarded task');
  });

  it('a task that is stopped: what it had changed by then is in the folder, shown with the turn, and Discard puts it back', async () => {
    const root = project({ 'a.txt': 'one\n' });
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    agent = (step) => [call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'half done' }), call('write_file', { path: 'b.txt', content: 'b\n' }), { content: '', after: held } as MockReply][step];
    const id = await start(root, 'Implement the change in a.txt');
    await until(() => read(root, 'b.txt') === 'b\n', 60_000, 'the agent\'s second file in the folder');
    assert.equal(read(root, 'a.txt'), 'half done\n', 'the edit is in the folder while the agent still works');
    assert.deepEqual(await svc.call('sessions.stop', { id }), { ok: true });
    const stopped = await ended(id);
    release();
    const r = stopped.turns[0].result!;
    assert.deepEqual([stopped.status, r.status, r.applied], ['stopped', 'stopped', true]);
    assert.match(r.error ?? '', /stopped by you/);
    assert.deepEqual(r.files.map((f) => f.path).sort(), ['a.txt', 'b.txt']);
    assert.ok(stage(stopped.turns[0].log, 'apply').lines.some((l) => /2 files changed before it was stopped – they are in your folder; Discard puts them back/.test(l.what)));
    assert.match(((await svc.call('sessions.diff', { id })) as { diff: string }).diff, /-one\n\+half done/);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt')], ['half done\n', 'b\n']);
    assert.deepEqual((await discard(id)).restored?.sort(), ['a.txt', 'b.txt']);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt')], ['one\n', undefined]);
    // the turn after it knows: stopped, and discarded
    agent = () => undefined;
    await svc.call('sessions.send', { id, text: 'Try it again', mode: 'task' });
    await ended(id, 2);
    assert.match(prompts.at(-1)!, /The user DISCARDED the changes of message 1 [^\n]*: (a\.txt, b\.txt|b\.txt, a\.txt) are back as before that message\. That change is NOT in the project any more/);
  });

  it('files the person changed after the task: named first and nothing is touched; "keep" leaves them, "all" puts them back too', async () => {
    const root = project({ 'a.txt': 'one\n', 'b.txt': 'two\n', 'c.txt': 'three\n' });
    agent = (step) => [call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' }), call('edit_file', { path: 'b.txt', old_text: 'two', new_text: 'TWO' }), call('write_file', { path: 'n.txt', content: 'n\n' })][step];
    const id = await start(root, 'Implement the change in a.txt');
    await ended(id);
    writeFileSync(join(root, 'b.txt'), 'TWO – and I went on here\n');
    // asked: nothing happens yet
    assert.deepEqual(await discard(id), { ok: false, changedSince: ['b.txt'] });
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), read(root, 'n.txt')], ['ONE\n', 'TWO – and I went on here\n', 'n\n']);
    assert.equal((await session(id)).turns[0].result?.discarded, undefined);
    // keep my edits
    const kept = await discard(id, 'keep');
    assert.deepEqual([kept.ok, [...kept.restored!].sort(), kept.kept], [true, ['a.txt', 'n.txt'], ['b.txt']]);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), read(root, 'n.txt')], ['one\n', 'TWO – and I went on here\n', undefined]);
    const s = await session(id);
    assert.deepEqual(s.turns[0].result?.discarded?.kept, ['b.txt']);
    assert.ok(stage(s.turns[0].log, 'apply').lines.some((l) => l.logs.some((g) => /b\.txt – left as it is: you changed it after the task/.test(g))));
    // the next agent is told which file still has the change
    agent = () => undefined;
    await svc.call('sessions.send', { id, text: 'Go on', mode: 'task' });
    await ended(id, 2);
    assert.match(prompts.at(-1)!, /DISCARDED the changes of message 1 [^\n]*; b\.txt was edited by the user afterwards and kept as it is\. That change is NOT in the project any more/);

    // "all": the person's later edits go too
    const root2 = project({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    agent = (step) => [call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' }), call('edit_file', { path: 'b.txt', old_text: 'two', new_text: 'TWO' })][step];
    const id2 = await start(root2, 'Implement the change in a.txt');
    await ended(id2);
    writeFileSync(join(root2, 'b.txt'), 'TWO – and I went on here\n');
    const all = await discard(id2, 'all');
    assert.deepEqual([all.ok, [...all.restored!].sort(), all.kept], [true, ['a.txt', 'b.txt'], []]);
    assert.deepEqual([read(root2, 'a.txt'), read(root2, 'b.txt')], ['one\n', 'two\n']);
  });

  it('several tasks in a session: Discard takes the last one whose changes are still there, then the one before', async () => {
    const root = project({ 'a.txt': 'v0\n' });
    agent = (step, q) => {
      const text = q.messages.map((m) => m.content ?? '').join('\n');
      const n = /Current request[\s\S]*third/.test(text) || /third change/.test(lastUser(q.messages)) ? 3 : /second change/.test(text) ? 2 : 1;
      return [call('edit_file', { path: 'a.txt', old_text: `v${n - 1}`, new_text: `v${n}` }), call('write_file', { path: `made-${n}.txt`, content: `${n}\n` })][step];
    };
    const id = await start(root, 'Implement the first change in a.txt');
    await ended(id, 1);
    assert.equal(read(root, 'a.txt'), 'v1\n');
    // while a turn works, Discard is refused
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const scripted = agent;
    agent = (step, q, last) => (step === 2 ? ({ toolCall: { name: 'finish', args: { summary: 'ok' } }, after: held } as MockReply) : scripted(step, q, last));
    await svc.call('sessions.send', { id, text: 'Implement the second change in a.txt', mode: 'task' });
    await until(() => read(root, 'made-2.txt') === '2\n', 60_000, 'the second task at work');
    await assert.rejects(discard(id), /the session is working – stop it first/);
    release();
    const two = await ended(id, 2);
    assert.deepEqual([read(root, 'a.txt'), two.turns.map((t) => t.result?.applied)], ['v2\n', [true, true]]);
    // the second task first
    assert.deepEqual((await discard(id)).restored?.sort(), ['a.txt', 'made-2.txt']);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'made-1.txt'), read(root, 'made-2.txt')], ['v1\n', '1\n', undefined]);
    // then the first
    assert.deepEqual((await discard(id)).restored?.sort(), ['a.txt', 'made-1.txt']);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'made-1.txt')], ['v0\n', undefined]);
    const s = await session(id);
    assert.deepEqual(s.turns.map((t) => [t.result?.applied, !!t.result?.discarded]), [[false, true], [false, true]]);
    await assert.rejects(discard(id), /there are no changes to discard/);
    assert.equal(git(root, 'status', '--porcelain'), '');
  });

  it('Kurultay closed in the middle of a task: at the next start the turn shows what it left in the folder, and Discard still puts it back', async () => {
    const root = project({ 'a.txt': 'one\n', 'keep.txt': 'k\n' });
    // what a task that was cut off leaves: the folder half changed, and the journal of its work
    const work = join(root, '.kurultay', 'sessions', 'desktop-turn-1');
    mkdirSync(work, { recursive: true });
    writeFileSync(join(root, 'a.txt'), 'half done\n');
    mkdirSync(join(root, 'made'), { recursive: true });
    writeFileSync(join(root, 'made/new.txt'), 'new\n');
    writeFileSync(join(work, 'live.json'), JSON.stringify({ originals: { 'a.txt': 'one\n', 'made/new.txt': null, 'keep.txt': 'k\n' }, created: [], dirs: ['made'] }));
    mkdirSync(join(home, 'sessions'), { recursive: true });
    const log = new WorkLog('session').snapshot();
    writeFileSync(join(home, 'sessions', 'cutoff.json'), JSON.stringify({ id: 'cutoff', project: root, title: 't', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', status: 'running', turns: [{ id: 'turn-1', text: 'Implement it', mode: 'task', at: '2026-01-01T00:00:00Z', log, todos: [], work }] }));
    const again = new DesktopService({ heartbeatMs: 20, quietMs: 30 });
    try {
      const s = (await again.call('sessions.get', { id: 'cutoff' })) as Session;
      const r = s.turns[0].result!;
      assert.deepEqual([s.status, r.status, r.applied], ['stopped', 'stopped', true]);
      assert.match(r.error ?? '', /Kurultay was closed while it worked/);
      assert.deepEqual(r.files.map((f) => f.path).sort(), ['a.txt', 'made/new.txt'], 'the file that is as before is not listed');
      assert.match(((await again.call('sessions.diff', { id: 'cutoff' })) as { diff: string }).diff, /-one\n\+half done/);
      const d = (await again.call('sessions.discard', { id: 'cutoff' })) as { ok: boolean; restored: string[] };
      assert.deepEqual([d.ok, [...d.restored].sort()], [true, ['a.txt', 'made/new.txt']]);
      assert.deepEqual([read(root, 'a.txt'), existsSync(join(root, 'made')), read(root, 'keep.txt')], ['one\n', false, 'k\n']);
    } finally {
      await again.dispose();
    }
  });

  it('a turn with nothing to put back: a question, a plan, a task that changed nothing – and a session that is deleted keeps its changes in the folder', async () => {
    const root = project({ 'a.txt': 'one\n' });
    agent = () => undefined;
    const id = await start(root, 'Implement the change in a.txt');
    const none = await ended(id);
    assert.deepEqual([none.turns[0].result?.files, none.turns[0].result?.applied], [[], false]);
    await assert.rejects(discard(id), /there are no changes to discard/);
    agent = (step) => [call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' })][step];
    await svc.call('sessions.send', { id, text: 'Implement the change in a.txt now', mode: 'task' });
    await ended(id, 2);
    assert.equal(read(root, 'a.txt'), 'ONE\n');
    await svc.call('sessions.remove', { id });
    assert.equal(read(root, 'a.txt'), 'ONE\n', 'deleting the session does not undo its work');
    await assert.rejects(discard(id), /no such session/);
  });
});
