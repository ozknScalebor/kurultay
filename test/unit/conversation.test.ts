import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { projectMark, saveMark, savedMark } from '../../src/analyze/fresh.js';
import { conversationStart, keptConversation } from '../../src/agent/worker.js';
import { discardNote } from '../../src/desktop/service.js';
import { ProjectIndex } from '../../src/index/project-index.js';
import { scanOne } from '../../src/index/scanner.js';
import type { ChatMessage } from '../../src/llm/types.js';
import { earlierTurns, tmpProject, toolResults } from '../helpers.js';

/**
 * The parts of a conversation that goes on from message to message (Qwen Code): how a turn's
 * messages start from the ones before, what is kept of a finished turn, what the agent is told
 * after Discard, the git mark that says whether the project changed since its analysis, and the
 * index that takes the files a turn changed without a scan.
 */

const git = (root: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const call = (id: string, name: string, args: Record<string, unknown> = {}) => ({ id, type: 'function' as const, function: { name, arguments: JSON.stringify(args) } });

describe('conversation: the messages a turn starts with', () => {
  it('a first turn: the system message and the request', () => {
    assert.deepEqual(conversationStart('SYS', [], 'do it', true), [
      { role: 'system', content: 'SYS' },
      { role: 'user', content: 'do it' },
    ]);
  });

  it('goes on from the earlier turns: their messages as they were, then the new one; a stale system message is left out', () => {
    const history: ChatMessage[] = [
      { role: 'system', content: 'OLD SYSTEM' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: null, tool_calls: [call('c1', 'read_file', { path: 'a' })] },
      { role: 'tool', tool_call_id: 'c1', content: 'A' },
      { role: 'assistant', content: null, tool_calls: [call('c2', 'finish', { summary: 'done' })] },
      { role: 'tool', tool_call_id: 'c2', content: 'Your reply was given to the user.' },
    ];
    const m = conversationStart('SYS', history, 'second', true);
    assert.deepEqual(m.map((x) => x.role), ['system', 'user', 'assistant', 'tool', 'assistant', 'tool', 'user']);
    assert.equal(m[0].content, 'SYS', 'the system message is the one of this turn');
    assert.equal(m.at(-1)?.content, 'second');
    assert.deepEqual(m[2].tool_calls, history[2].tool_calls);
    // the history given is not changed
    assert.equal(history[0].content, 'OLD SYSTEM');
  });

  it('for a model without native tool calls the earlier calls are text, and a result is not followed by a second user message', () => {
    const history: ChatMessage[] = [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'looking', tool_calls: [call('c1', 'read_file', { path: 'a.c' })] },
      { role: 'tool', tool_call_id: 'c1', content: 'int a;' },
      { role: 'assistant', content: null, tool_calls: [call('c2', 'finish', { summary: 'ok' })] },
      { role: 'tool', tool_call_id: 'c2', content: 'Your reply was given to the user.' },
    ];
    const m = conversationStart('SYS', history, 'second', false);
    assert.ok(m.every((x) => !x.tool_calls && x.role !== 'tool'), 'nothing native is left');
    assert.match(m[2].content ?? '', /^looking\n<tool_call>\n\{"name":"read_file","arguments":\{"path":"a\.c"\}\}\n<\/tool_call>$/);
    assert.equal(m[3].content, '<tool_result name="read_file">\nint a;\n</tool_result>');
    const last = m.at(-1)!;
    assert.equal(last.role, 'user');
    assert.equal(last.content, '<tool_result name="finish">\nYour reply was given to the user.\n</tool_result>\n\nsecond');
    for (let i = 1; i < m.length; i++) assert.ok(!(m[i].role === 'user' && m[i - 1].role === 'user'), 'no two user messages in a row');
  });
});

describe('conversation: what is kept of a finished turn', () => {
  it('drops the system message and the reasoning, answers every open call – the finish with "your reply was given"', () => {
    const kept = keptConversation([
      { role: 'system', content: 'SYS' },
      { role: 'user', content: 'q' },
      { role: 'assistant', content: null, reasoning_content: 'thinking…', tool_calls: [call('a', 'read_file'), call('b', 'grep')] },
      { role: 'tool', tool_call_id: 'a', content: 'x' },
      { role: 'assistant', content: null, tool_calls: [call('f', 'finish', { summary: 'answer' })] },
    ]);
    assert.deepEqual(kept.map((m) => [m.role, m.tool_call_id ?? '', m.content]), [
      ['user', '', 'q'],
      ['assistant', '', null],
      ['tool', 'a', 'x'],
      ['tool', 'b', '(not run: the turn ended)'],
      ['assistant', '', null],
      ['tool', 'f', 'Your reply was given to the user.'],
    ]);
    assert.ok(kept.every((m) => !('reasoning_content' in m)));
  });

  it('a result whose call is gone (cut off by a compaction) is dropped; an answered call is not answered twice', () => {
    const kept = keptConversation([
      { role: 'user', content: 'notes' },
      { role: 'tool', tool_call_id: 'gone', content: 'orphan' },
      { role: 'assistant', content: null, tool_calls: [call('f', 'finish')] },
      { role: 'tool', tool_call_id: 'f', content: 'ok' },
    ]);
    assert.deepEqual(kept.map((m) => [m.role, m.content]), [
      ['user', 'notes'],
      ['assistant', null],
      ['tool', 'ok'],
    ]);
  });

  it('a text-protocol finish gets its result as text', () => {
    const kept = keptConversation([
      { role: 'user', content: 'q' },
      { role: 'assistant', content: '<tool_call>\n{"name":"finish","arguments":{"summary":"a"}}\n</tool_call>' },
    ]);
    assert.deepEqual(kept.at(-1), { role: 'user', content: '<tool_result name="finish">\nYour reply was given to the user.\n</tool_result>' });
    // a reply without a finish call is not closed as if it had one
    assert.equal(keptConversation([{ role: 'user', content: 'q' }, { role: 'assistant', content: 'just text' }]).length, 2);
  });

  it('the scripted models of the tests count the steps of the newest turn only', () => {
    const turn1: ChatMessage[] = [
      { role: 'system', content: 'S' },
      { role: 'user', content: 'one' },
      { role: 'assistant', content: null, tool_calls: [call('a', 'read_file')] },
      { role: 'tool', tool_call_id: 'a', content: 'x' },
      { role: 'assistant', content: null, tool_calls: [call('f', 'finish')] },
      { role: 'tool', tool_call_id: 'f', content: 'Your reply was given to the user.' },
    ];
    assert.equal(toolResults(turn1.slice(0, 4)), 1);
    assert.equal(toolResults([...turn1, { role: 'user', content: 'two' }]), 0);
    assert.equal(earlierTurns([...turn1, { role: 'user', content: 'two' }]), 1);
    // a finish turned back (open items, a changed request) does not end the turn
    const back = [...turn1.slice(0, 4), { role: 'assistant', content: null, tool_calls: [call('f', 'finish')] }, { role: 'tool', tool_call_id: 'f', content: 'Not finished yet: the user changed the request' }] as ChatMessage[];
    assert.equal(toolResults(back), 2);
    assert.equal(earlierTurns(back), 0);
  });
});

describe('conversation: what the agent hears after Discard', () => {
  it('names the message, the files put back and the ones the user kept', () => {
    const n = discardNote(3, 'Implement it\nwith details', ['a.c', 'b.c'], ['c.c']);
    assert.equal(n, '[Kurultay] The user DISCARDED the changes of message 3 ("Implement it") after it: a.c, b.c are back as before that message; c.c was edited by the user afterwards and kept as it is. That change is NOT in the project any more – what the conversation above says about it no longer holds: read the files again and do not build on it.');
    assert.match(discardNote(1, 'x', ['a.c'], []), /: a\.c is back as before that message\. That change/);
    assert.match(discardNote(1, 'x', [], []), /: its files are back as before it\. /);
    // a long list is cut, saying how many more
    assert.match(discardNote(1, 'x', Array.from({ length: 25 }, (_, i) => `f${i}.c`), []), /f19\.c and 5 more are back/);
    assert.match(discardNote(1, 'x'.repeat(300), ['a'], []), /\("x{120}"\)/);
  });
});

describe('the project as git sees it: is the analysis still the project?', () => {
  const repo = () => {
    const root = tmpProject({ 'a.c': 'int a;\n', 'b.c': 'int b;\n' }, { prefix: 'k-mark-' });
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'one');
    return root;
  };

  it('the same project gives the same mark; every kind of change gives another', () => {
    const root = repo();
    const m0 = projectMark(root)!;
    assert.match(m0, /^[0-9a-f]{64}$/);
    assert.equal(projectMark(root), m0, 'nothing changed');
    assert.equal(projectMark(join(root, '.')), m0, 'however the folder is written');
    writeFileSync(join(root, 'a.c'), 'int a = 1;\n');
    const m1 = projectMark(root)!;
    assert.notEqual(m1, m0, 'a file changed');
    // the same status line (" M a.c"), another content
    writeFileSync(join(root, 'a.c'), 'int a = 2;\n');
    const m2 = projectMark(root)!;
    assert.notEqual(m2, m1, 'a file that stays modified changed again');
    writeFileSync(join(root, 'a.c'), 'int a = 1;\n');
    assert.equal(projectMark(root), m1, 'back to what it was: the same mark');
    writeFileSync(join(root, 'new.c'), 'x\n');
    const m3 = projectMark(root)!;
    assert.notEqual(m3, m1, 'a new file');
    rmSync(join(root, 'new.c'));
    rmSync(join(root, 'b.c'));
    const m4 = projectMark(root)!;
    assert.notEqual(m4, m1, 'a deleted file');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'two');
    const m5 = projectMark(root)!;
    assert.notEqual(m5, m4, 'a commit');
    renameSync(join(root, 'a.c'), join(root, 'c.c'));
    git(root, 'add', '-A');
    assert.notEqual(projectMark(root), m5, 'a rename');
  });

  it('a folder git cannot tell about alone has no mark: no repository, or a folder inside one', () => {
    assert.equal(projectMark(tmpProject({ 'a.c': 'x' }, { prefix: 'k-mark-plain-' })), undefined);
    const root = repo();
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'x.c'), 'x\n');
    assert.equal(projectMark(join(root, 'sub')), undefined);
    // a repository without a commit yet still has one
    const fresh = tmpProject({ 'a.c': 'x' }, { prefix: 'k-mark-nocommit-' });
    git(fresh, 'init', '-q');
    assert.match(projectMark(fresh) ?? '', /^[0-9a-f]{64}$/);
  });

  it('is kept in the state folder and read back; nothing kept reads as none', () => {
    const state = tmpProject({}, { prefix: 'k-mark-state-' });
    assert.equal(savedMark(state), undefined);
    saveMark(join(state, 'deep', 'er'), 'abc');
    assert.equal(savedMark(join(state, 'deep', 'er')), 'abc');
    saveMark(join(state, 'deep', 'er'), undefined);
    assert.equal(savedMark(join(state, 'deep', 'er')), undefined, 'a folder git cannot tell about forgets the old mark');
    writeFileSync(join(state, 'analysis-mark.json'), '{ broken');
    assert.equal(savedMark(state), undefined);
  });
});

describe('the index takes the files a turn changed without a scan', () => {
  it('reads a changed file again, adds a new one, drops a removed one – and keeps the others as they are', () => {
    const root = tmpProject({ 'src/a.js': 'export function a() {}\n', 'src/b.js': "import { a } from './a.js';\nexport function b() { return a(); }\n", 'README.md': '# r\n' }, { prefix: 'k-refresh-' });
    const index = new ProjectIndex(root, join(root, '.state'));
    index.build();
    const b0 = index.file('src/b.js')!;
    b0.summary = 'b calls a';
    b0.summaryHash = b0.hash;
    writeFileSync(join(root, 'src/a.js'), 'export function a() {}\nexport function a2() {}\n');
    writeFileSync(join(root, 'src/c.js'), "import { b } from './b.js';\nexport const c = b;\n");
    rmSync(join(root, 'README.md'));
    const n = index.refreshFiles(['src/a.js', 'src/c.js', 'README.md', 'src/b.js', 'src\\a.js']);
    assert.equal(n, 3, 'a.js changed, c.js new, README.md gone – b.js unchanged');
    assert.deepEqual(index.files.map((f) => f.path), ['src/a.js', 'src/b.js', 'src/c.js']);
    assert.deepEqual(index.file('src/a.js')!.defs.map((d) => d.name).sort(), ['a', 'a2']);
    assert.equal(index.file('src/b.js')!.summary, 'b calls a', 'an unchanged file keeps its summary');
    assert.ok(index.findSymbol('a2').some((x) => x.path === 'src/a.js'), 'a new symbol is found');
    assert.ok(index.dependents('src/b.js').some((x) => x.path === 'src/c.js'), 'the graph has the new file');
    // a file the project does not index (excluded, binary, unknown kind) is not taken
    writeFileSync(join(root, 'src/d.js'), 'x\n');
    writeFileSync(join(root, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 0]));
    assert.equal(index.refreshFiles(['src/d.js', 'blob.bin', 'missing.js'], { exclude: ['src/d.js'] }), 0);
    assert.equal(index.refreshFiles([]), 0);
  });

  it('scanOne follows the rules of a scan', () => {
    const root = tmpProject({ 'src/a.js': 'x\n', 'empty.js': '', 'node_modules/m/i.js': 'x\n', 'notes.unknownext': 'x' }, { prefix: 'k-scanone-' });
    assert.equal(scanOne(root, 'src/a.js')?.lang, 'javascript');
    assert.equal(scanOne(root, './src/a.js')?.path, 'src/a.js');
    assert.equal(scanOne(root, 'empty.js'), undefined, 'empty');
    assert.equal(scanOne(root, 'node_modules/m/i.js'), undefined, 'ignored folder');
    assert.equal(scanOne(root, 'notes.unknownext'), undefined, 'unknown kind');
    assert.equal(scanOne(root, 'src/a.js', { include: ['lib/**'] }), undefined, 'outside include');
    assert.equal(scanOne(root, 'src/a.js', { maxFileBytes: 1 }), undefined, 'too large');
    assert.equal(scanOne(root, 'src'), undefined, 'a folder');
  });
});
