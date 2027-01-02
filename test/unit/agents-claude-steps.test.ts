import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { AcpUpdate } from '../../src/agents/acp.js';
import type { ClaudeMessage } from '../../src/agents/claude-control.js';
import { stepPaths } from '../../src/agents/driver.js';
import { changeOf, ClaudeTold, kindOf, mayGoUp, placesOf, reachesOut, titleOf } from '../../src/agents/claude-steps.js';

/** What Claude Code says, as the rest of Kurultay is told it. */

const tmp = (): string => realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-steps-')));

function kit(cwd = tmp()) {
  const said: AcpUpdate[] = [];
  let circles = 0;
  const t = new ClaudeTold(cwd, (u) => said.push(u), () => circles++);
  t.begin();
  let n = 0;
  const k = {
    cwd, said, t,
    get circles() { return circles; },
    start: (id = `m${++n}`) => t.take({ type: 'stream_event', event: { type: 'message_start', message: { id } } }),
    piece: (text: string, kind = 'text') => t.take({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: `${kind}_delta`, [kind]: text } } }),
    stop: (usage?: Record<string, number>) => {
      if (usage) t.take({ type: 'stream_event', event: { type: 'message_delta', usage } });
      t.take({ type: 'stream_event', event: { type: 'message_stop' } });
    },
    /** the connection broke, or the server said an error: the message ends, and it says of it that it was given up */
    broke: () => {
      t.take({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 }, abandoned_blocks: [0] });
      t.take({ type: 'stream_event', event: { type: 'message_stop' }, abandoned_blocks: [0] });
      t.take({ type: 'system', subtype: 'api_retry' });
    },
    call: (id: string, name: string, input: Record<string, unknown>, parent?: string) => t.take({ type: 'assistant', parent_tool_use_id: parent, message: { id: `c${id}`, model: 'auto', content: [{ type: 'tool_use', id, name, input }] } }),
    gives: (id: string, content: unknown, is_error?: boolean) => t.take({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(is_error ? { is_error } : {}) }] } }),
    words: (parent?: string) => said.filter((u) => u.sessionUpdate === 'agent_message_chunk' && (u._meta as { parentToolCallId?: string } | undefined)?.parentToolCallId === parent).map((u) => (u.content as { text: string }).text).join(''),
    end: (m: Partial<ClaudeMessage> = {}) => t.end({ type: 'result', is_error: false, ...m }),
    of: (kind: string) => said.filter((u) => u.sessionUpdate === kind),
  };
  return k;
}

describe('the words of Claude Code', () => {
  it('as they come, once – the whole message after the pieces says nothing new; thoughts stay thoughts', () => {
    const k = kit();
    k.start('a');
    k.piece('I think', 'thinking');
    for (const w of ['One ', 'two ', 'three.']) k.piece(w);
    k.t.take({ type: 'assistant', message: { id: 'a', model: 'auto', content: [{ type: 'text', text: 'One two three.' }] } });
    k.stop({ input_tokens: 900, cache_read_input_tokens: 90, output_tokens: 10 });
    assert.equal(k.words(), 'One two three.');
    assert.deepEqual(k.of('agent_thought_chunk').map((u) => (u.content as { text: string }).text), ['I think']);
    assert.deepEqual(k.of('usage_update').map((u) => u.used), [1000]);
    assert.deepEqual(k.end(), { stopReason: 'end_turn' });
  });

  it('a message that came whole is told whole', () => {
    const k = kit();
    k.t.take({ type: 'assistant', message: { id: 'x', model: 'auto', content: [{ type: 'text', text: 'All at once.' }] } });
    assert.equal(k.words(), 'All at once.');
  });

  it('an answer that broke off and is asked again: what stands there already does not come a second time', () => {
    // (… also where that one breaks off, too, sooner or later than the first)
    for (const ends of [true, false]) for (const between of [[], ['The fir'], ['The fir', 'The first ha', 'The'], ['The first half and th'], ['The first half and th', 'The first']]) {
      const k = kit();
      // (a version that says nothing of the end of the message that broke off)
      const broke = ends ? k.broke : () => k.t.take({ type: 'system', subtype: 'api_retry' });
      k.start();
      k.piece('The first half ');
      for (const b of between) {
        broke();
        k.start();
        k.piece(b);
      }
      broke();
      k.start();
      for (const w of ['The first ', 'half and ', 'the second.']) k.piece(w);
      k.stop();
      assert.equal(k.words(), 'The first half and the second.', between.join('|'));
      assert.deepEqual(k.end(), { stopReason: 'end_turn' });
    }
    // … another answer begins after it
    const k = kit();
    k.start();
    k.piece('The first half ');
    k.start();
    for (const w of ['The ', 'other way.']) k.piece(w);
    k.stop();
    assert.equal(k.words(), 'The first half \n\nThe other way.');
    // … and one that ends where the other broke off was said
    const s = kit();
    s.start();
    s.piece('Done. And');
    s.start();
    s.piece('Done.');
    s.stop();
    assert.equal(s.words(), 'Done. And');
    assert.deepEqual(s.end(), { stopReason: 'end_turn' });
    // … after a step that was told already, too: it is the answer of the turn
    const c = kit();
    c.start();
    c.piece('I look.');
    c.call('1', 'Bash', { command: 'x' });
    c.start();
    c.piece('I look.');
    c.stop();
    assert.equal(c.words(), 'I look.');
    assert.deepEqual(c.end(), { stopReason: 'end_turn' });
  });

  it('an answer that breaks off every time: what there was of it stands there once, and the turn ends with the reason', () => {
    const k = kit();
    for (const id of ['a', 'b', 'c']) {
      k.start(id);
      k.piece('Half of ');
      k.broke();
    }
    // (it gives up: the piece comes once more, as a whole message with a name of its own)
    k.t.take({ type: 'assistant', message: { id: 'msg_cut_c', model: 'auto', content: [{ type: 'text', text: 'Half of ' }] } });
    k.t.take({ type: 'assistant', is_api_error_message: true, message: { id: 'z', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: out of memory' }] } });
    assert.equal(k.words(), 'Half of ');
    assert.match(JSON.stringify(k.end({ is_error: true, result: 'API Error: out of memory' })), /out of memory/);
  });

  it('the same words in two messages of a turn are told twice: neither broke off', () => {
    const k = kit();
    for (let i = 0; i < 2; i++) {
      k.start();
      k.piece('Next.');
      k.stop();
    }
    assert.equal(k.words(), 'Next.Next.');
  });

  it('what is empty says nothing: a piece, a thought, a count, a message of its own in the place of an answer', () => {
    const k = kit();
    k.piece('before anything began');
    k.start();
    k.piece('');
    k.piece('', 'thinking');
    k.stop({ input_tokens: 0, output_tokens: 7 });
    k.t.take({ type: 'assistant', message: { id: 'x', model: '<synthetic>', content: [{ type: 'text', text: 'No response requested.' }] } });
    k.t.take({ type: 'assistant', message: { id: 'y', model: 'auto', content: [null, 'x', { type: 'text' }] } });
    k.t.take({ type: 'something_new' });
    k.t.take({ type: 'system', subtype: 'status', status: null });
    assert.deepEqual(k.said, []);
    assert.deepEqual(k.end(), { error: 'the model sent an empty answer', data: { errorName: 'empty-response' } });
  });

  it('what came whole is not told again with the end of the turn, nor are the words before a step', () => {
    const whole = (k: ReturnType<typeof kit>, text: string) => k.t.take({ type: 'assistant', message: { id: text, model: 'auto', content: [{ type: 'text', text }] } });
    const k = kit();
    whole(k, 'All of it.');
    k.end({ result: 'All of it.' });
    assert.equal(k.words(), 'All of it.');
    const s = kit();
    whole(s, 'I look.');
    s.call('1', 'Bash', { command: 'x' });
    s.gives('1', 'y');
    s.end({ result: 'I look.' });
    assert.equal(s.words(), 'I look.');
    const p = kit();
    p.start();
    p.stop();
    p.end({ result: 'In pieces.' });
    assert.equal(p.words(), '');
    // (a command of its own: the model may have written for it, its words are those at the end)
    p.t.end({ type: 'result', is_error: false, result: 'Compacted.' }, true);
    assert.equal(p.words(), 'Compacted.');
  });

  it('the next turn begins with nothing of the one before', () => {
    const k = kit();
    k.start('a');
    k.piece('Half of');
    k.call('1', 'Bash', { command: 'x' });
    k.end({ is_error: true });
    k.t.begin();
    k.call('1', 'Bash', { command: 'x' });
    k.start('a');
    k.piece('Half of it.');
    assert.deepEqual([k.of('tool_call').length, k.words()], [2, 'Half ofHalf of it.']);
    k.t.begin();
    k.t.take({ type: 'assistant', message: { id: 'a', model: 'auto', content: [{ type: 'text', text: ' Whole.' }] } });
    k.end({ result: ' Whole.' });
    assert.equal(k.words(), 'Half ofHalf of it. Whole.');
  });

  it('the words of a sub-agent are told as its own, and are no answer', () => {
    const k = kit();
    k.call('t1', 'Agent', { description: 'look', prompt: 'x' });
    k.t.take({ type: 'assistant', parent_tool_use_id: 't1', message: { id: 's', model: 'auto', content: [{ type: 'text', text: 'I am the helper.' }] } });
    assert.equal(k.words(), '');
    assert.equal(k.words('t1'), 'I am the helper.');
    // (… also where they come in pieces)
    k.t.take({ type: 'stream_event', parent_tool_use_id: 't1', event: { type: 'message_start', message: { id: 'p' } } });
    k.t.take({ type: 'stream_event', parent_tool_use_id: 't1', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'I am' } } });
    assert.equal(k.words(), '');
    // (… nor does a step of it take back what the main one has said)
    const m = kit();
    m.t.take({ type: 'assistant', message: { id: 'x', model: 'auto', content: [{ type: 'text', text: 'It looks.' }] } });
    m.call('9', 'Read', { file_path: 'a' }, 't1');
    assert.deepEqual(m.end(), { stopReason: 'end_turn' });
    assert.deepEqual(k.end(), { error: 'the model sent an empty answer', data: { errorName: 'empty-response' } });
  });
});

describe('the steps of Claude Code', () => {
  it('a call, that it runs, and its answer; a failed one is told from one that was done', () => {
    const k = kit();
    writeFileSync(join(k.cwd, 'a.txt'), 'one\n');
    for (let i = 0; i < 2; i++) k.call('1', 'Read', { file_path: join(k.cwd, 'a.txt') });
    assert.equal(k.said.length, 1, 'told once');
    k.t.running('0');
    assert.deepEqual({ ...k.said[0], sessionUpdate: 'tool_call', toolCallId: '1', kind: 'read', title: 'Read a.txt', status: 'pending', locations: [{ path: join(k.cwd, 'a.txt') }], _meta: { toolName: 'Read' } }, k.said[0]);
    k.t.running('1');
    k.t.running('1');
    k.gives('1', [{ type: 'text', text: '1\tone' }, { type: 'image' }]);
    k.call('2', 'Bash', { command: 'false' });
    k.gives('2', 'Exit code 1', true);
    // (told once: a second answer to a call, or one to a call nobody made, says nothing)
    k.gives('2', 'again');
    k.gives('9', 'what?');
    assert.deepEqual(k.of('tool_call_update').map((u) => [u.toolCallId, u.status]), [['1', 'in_progress'], ['1', 'completed'], ['2', 'failed']]);
    assert.deepEqual(k.of('tool_call_update')[1]!.content, [{ type: 'content', content: { type: 'text', text: '1\tone\n[picture]' } }]);
  });

  it('what was open when the turn ended did not come to its end', () => {
    const k = kit();
    k.call('1', 'Bash', { command: 'sleep 100' });
    assert.deepEqual(k.end({ is_error: true, terminal_reason: 'aborted_tools' }), { stopReason: 'cancelled' });
    assert.deepEqual(k.of('tool_call_update').map((u) => [u.toolCallId, u.status]), [['1', 'failed']]);
  });

  it('its list of what is to do is the plan, no step; one of a sub-agent is not the plan', () => {
    const k = kit();
    k.call('1', 'TodoWrite', { todos: [{ content: 'a', status: 'in_progress' }, { content: 'b' }] });
    k.gives('1', 'ok');
    k.call('2', 'TodoWrite', { todos: [{ content: 'c', status: 'pending' }] }, 't');
    k.t.running('2');
    k.end({ is_error: true });
    assert.deepEqual(k.said, [{ sessionUpdate: 'plan', entries: [{ content: 'a', status: 'in_progress', priority: 'medium' }, { content: 'b', status: 'pending', priority: 'medium' }] }]);
  });

  it('a step of a sub-agent belongs to the call that started it, also where only the question about it names the sub-agent', () => {
    const k = kit();
    k.call('t1', 'Agent', { description: 'look', prompt: 'x' });
    assert.equal((k.said[0]!._meta as { toolName: string }).toolName, 'agent');
    k.call('1', 'Grep', { pattern: 'x' }, 't1');
    assert.equal((k.said[1]!._meta as { parentToolCallId: string }).parentToolCallId, 't1');
    k.t.take({ type: 'system', subtype: 'task_started', task_id: 'a7', tool_use_id: 't1' });
    assert.equal((k.t.describe('2', { tool: 'Bash', input: { command: 'ls' }, agent: 'a7' })._meta as { parentToolCallId: string }).parentToolCallId, 't1');
  });

  it('of a sub-agent the person reads its answer, not what the model is told beside it', () => {
    const k = kit();
    const gives = (id: string, tool_use_result: unknown, is_error = false): void => k.t.take({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error, content: [{ type: 'text', text: 'It is red.' }, { type: 'text', text: 'agentId: a7 (use SendMessage to go on)\n<usage>total_tokens: 7</usage>' }] }] }, tool_use_result });
    for (const id of ['1', '2', '3']) k.call(id, 'Agent', { description: 'look', prompt: 'x' });
    gives('1', { status: 'completed', agentId: 'a7', content: [{ type: 'text', text: 'It is red.' }] });
    // (where it is not told apart, all of it is shown; and why one failed)
    gives('2', undefined);
    gives('3', { content: [{ type: 'text', text: 'half' }] }, true);
    const shown = k.of('tool_call_update').map((u) => (u.content as unknown as Array<{ content: { text: string } }>)[0]!.content.text);
    assert.equal(shown[0], 'It is red.');
    for (const i of [1, 2]) assert.match(shown[i]!, /^It is red\.\n?agentId: a7/);
    // (the same field of another tool is not its answer)
    k.call('4', 'Bash', { command: 'x' });
    gives('4', { content: 'no' });
    assert.match((k.of('tool_call_update').at(-1)!.content as unknown as Array<{ content: { text: string } }>)[0]!.content.text, /agentId/);
  });

  it('the same step again and again ends the turn; one that says something new each time does not, nor one made again later', () => {
    const k = kit();
    const round = (i: number, input: Record<string, unknown>, answer: string, tool = 'Read') => { k.call(`x${i}`, tool, input); k.gives(`x${i}`, answer); };
    for (let i = 0; i < 9; i++) round(i, { file_path: '/a' }, 'the same');
    assert.equal(k.circles, 0);
    round(9, { file_path: '/b' }, 'another');
    for (let i = 10; i < 19; i++) round(i, { file_path: '/a' }, 'the same');
    assert.equal(k.circles, 0, 'another step stood between');
    round(19, { file_path: '/a' }, 'the same');
    assert.equal(k.circles, 1);
    // a command may wait for something: three times as long
    const c = kit();
    const wait = (i: number, answer: string) => { c.call(`w${i}`, 'Bash', { command: 'curl -s localhost' }); c.gives(`w${i}`, answer); };
    for (let i = 0; i < 29; i++) wait(i, 'not yet');
    assert.equal(c.circles, 0);
    wait(29, 'not yet');
    assert.equal(c.circles, 1);
    const g = kit();
    for (let i = 0; i < 60; i++) { g.call(`g${i}`, 'Bash', { command: 'tail log' }); g.gives(`g${i}`, `line ${i}`); }
    assert.equal(g.circles, 0);
  });
});

describe('the change an edit makes', () => {
  it('the whole file before and after it, as it was when it was asked about – what a line looks like is not changed by "$"', () => {
    const k = kit();
    const f = join(k.cwd, 'a.js');
    writeFileSync(f, 'let a = 1;\nlet b = 2;\n');
    const input = { file_path: f, old_string: 'let a = 1;', new_string: 'let a = "$&$1";' };
    k.call('1', 'Edit', input);
    const diff = (u: AcpUpdate) => (u.content as Array<Record<string, unknown>>)[0];
    assert.deepEqual(diff(k.said[0]!), { type: 'diff', path: f, oldText: 'let a = 1;\nlet b = 2;\n', newText: 'let a = "$&$1";\nlet b = 2;\n' });
    // (the edit before it was done in between)
    writeFileSync(f, 'let a = 1;\nlet b = 3;\n');
    assert.equal(diff(k.t.describe('1', { tool: 'Edit', input }))!.oldText, 'let a = 1;\nlet b = 3;\n');
    // what it did is what stands in the file (a hook of the project formatted it)
    writeFileSync(f, 'let a = "$&$1"; // formatted\nlet b = 3;\n');
    k.gives('1', 'done');
    assert.equal(diff(k.said.at(-1)!)!.newText, 'let a = "$&$1"; // formatted\nlet b = 3;\n');
    // one that failed changed nothing: the reason is told
    k.call('2', 'Edit', input);
    k.gives('2', 'String to replace not found in file.', true);
    assert.deepEqual(k.said.at(-1)!.content, [{ type: 'content', content: { type: 'text', text: 'String to replace not found in file.' } }]);
    // … and where the file is gone again, what the edit was to do is all there is to tell
    k.call('3', 'Write', { file_path: join(k.cwd, 'gone.js'), content: 'x' });
    k.gives('3', 'done');
    assert.deepEqual(diff(k.said.at(-1)!), { type: 'diff', path: join(k.cwd, 'gone.js'), oldText: null, newText: 'x' });
  });

  it('every place, several at once, a new file, and one whose text is not as the model thinks', () => {
    const at = resolve('/p/x');
    assert.deepEqual(changeOf('Edit', { file_path: 'x', old_string: 'a', new_string: 'b', replace_all: true }, '/p', 'a a'), { path: at, oldText: 'a a', newText: 'b b' });
    assert.deepEqual(changeOf('MultiEdit', { file_path: at, edits: [{ old_string: 'a', new_string: 'b' }, { old_string: 'b', new_string: 'c' }] }, '/p', 'a'), { path: at, oldText: 'a', newText: 'c' });
    assert.deepEqual(changeOf('Write', { file_path: at, content: 'new' }, '/p'), { path: at, oldText: null, newText: 'new' });
    assert.deepEqual(changeOf('Edit', { file_path: at, old_string: 'gone', new_string: 'b' }, '/p', 'a'), { path: at, oldText: 'gone', newText: 'b' });
    assert.equal(changeOf('Read', { file_path: at }, '/p'), undefined);
    assert.equal(changeOf('Edit', {}, '/p'), undefined);
  });

  it('a file that is no UTF-8 is read as what it is', () => {
    const k = kit();
    const f = join(k.cwd, 'tr.txt');
    writeFileSync(f, Buffer.from([0x67, 0xfc, 0x6e, 0xfd, 0x0a])); // "günı" in windows-1254
    k.call('1', 'Edit', { file_path: f, old_string: 'x', new_string: 'y' });
    k.call('2', 'Write', { file_path: f, content: 'gün' });
    assert.match(String((k.said[1]!.content as unknown as Array<{ oldText: string }>)[0]!.oldText), /^gün/);
  });
});

describe('the places a call touches', () => {
  it('inside the project as they stand, also behind a link of the project; outside where they lead', () => {
    const dir = tmp();
    const cwd = join(dir, 'p');
    mkdirSync(join(cwd, 'src'), { recursive: true });
    mkdirSync(join(dir, 'secret'));
    assert.deepEqual(placesOf('Read', { file_path: 'src/a' }, cwd), [join(cwd, 'src', 'a')]);
    assert.deepEqual(placesOf('Read', { file_path: '../secret/a' }, cwd), [join(dir, 'secret', 'a')]);
    assert.deepEqual(placesOf('Read', { file_path: '~/x' }, cwd), [join(homedir(), 'x')]);
    // (a command is judged by its words, and the path of another program's tool means what that says)
    for (const tool of ['Bash', 'mcp__db__list', 'Agent']) assert.deepEqual(placesOf(tool, { path: '/etc' }, cwd), [], tool);
    for (const [tool, input] of [['Read', { file_path: '../secret/a' }], ['Edit', { file_path: join(dir, 'secret', 'a') }], ['NotebookEdit', { notebook_path: '/etc/x.ipynb' }], ['Grep', { pattern: 'x', path: '..' }], ['Glob', { pattern: '*', path: '/' }], ['Grep', { pattern: 'x', path: ' ~/x' }], ['Glob', { pattern: '*', path: '\t../secret' }], ['Read', { file_path: `  ${join(dir, 'secret', 'a')} ` }], ['Edit', { file_path: '\n~' }]] as const) assert.equal(reachesOut(tool, input, cwd), true, JSON.stringify([tool, input]));
    for (const [tool, input] of [['Read', { file_path: 'src/../src/a' }], ['Grep', { pattern: '../x' }], ['Grep', { pattern: 'x', path: '.' }], ['Glob', { pattern: '**/*.ts' }], ['Read', { file_path: ' src/a ' }], ['Write', { file_path: join(cwd, 'new', 'deep', 'a') }]] as const) assert.equal(reachesOut(tool, input, cwd), false, JSON.stringify([tool, input]));
    if (process.platform === 'win32') return;
    symlinkSync(join(dir, 'secret'), join(cwd, 'link'));
    assert.deepEqual(placesOf('Write', { file_path: 'link/new' }, cwd), [join(cwd, 'link', 'new')]);
    // (the program says where a call goes: where the link leads is nothing new, anything else is)
    for (const leads of [join(dir, 'secret', 'new'), join(cwd, 'link', 'new'), join(cwd, 'x')]) assert.deepEqual(placesOf('Write', { file_path: 'link/new' }, cwd, leads), [join(cwd, 'link', 'new')], leads);
    for (const leads of [join(dir, 'secret'), join(dir, 'other')]) assert.deepEqual(placesOf('Write', { file_path: 'link/new' }, cwd, leads), [join(cwd, 'link', 'new'), leads], leads);
    assert.deepEqual(placesOf('Write', { file_path: '../secret/new' }, cwd, join(dir, 'secret', 'new')), [join(dir, 'secret', 'new')]);
    // (the project itself is reached through a link: its files are inside)
    symlinkSync(cwd, join(dir, 'way'));
    assert.deepEqual(placesOf('Read', { file_path: 'src/a' }, join(dir, 'way')), [join(dir, 'way', 'src', 'a')]);
    assert.deepEqual(placesOf('Read', { file_path: join(cwd, 'src', 'a') }, join(dir, 'way')), [join(dir, 'way', 'src', 'a')]);
    // … and a step names each of them once, as it stands in the project, whichever name the model has for it
    writeFileSync(join(cwd, 'a.txt'), 'one\n');
    const k = kit(join(dir, 'way'));
    const last = (): AcpUpdate => k.said.at(-1)!;
    k.call('e', 'Edit', { file_path: join(cwd, 'a.txt'), old_string: 'one', new_string: 'two' });
    const edit = [[join(dir, 'way', 'a.txt'), 'one\n', 'two\n']];
    const changes = (u: AcpUpdate): string[][] => (u.content as unknown as Array<{ path: string; oldText: string; newText: string }>).filter((c) => c.path).map((c) => [c.path, c.oldText, c.newText]);
    assert.deepEqual([last().title, stepPaths(last()), changes(last())], ['Edit a.txt', [join(dir, 'way', 'a.txt')], edit]);
    writeFileSync(join(cwd, 'a.txt'), 'two\n');
    k.gives('e', 'done');
    assert.deepEqual([stepPaths(last()), changes(last())], [[join(dir, 'way', 'a.txt')], edit]);
    k.call('g', 'Grep', { pattern: 'x', path: join(cwd, 'src') });
    assert.deepEqual([last().title, stepPaths(last())], ['x in src', [join(dir, 'way', 'src')]]);
    // ("link/.." is taken out by the words of the path: what Kurultay judges is where it goes)
    k.call('u', 'Write', { file_path: `${join(dir, 'way')}/link/../new.txt`, content: 'x' });
    assert.deepEqual([last().title, stepPaths(last())], ['Write new.txt', [join(dir, 'way', 'new.txt')]]);
    k.call('o', 'Read', { file_path: 'link/../../secret/a' });
    assert.deepEqual(stepPaths(last()), [join(dir, 'secret', 'a')]);
  });

  it('a pattern that looks in a folder outside, or may: Kurultay is asked, however it is written', () => {
    const cwd = join(tmp(), 'p');
    mkdirSync(join(cwd, 'src'), { recursive: true });
    for (const input of [{ pattern: '/etc/**' }, { pattern: '/etc/passwd' }, { pattern: '../**' }, { pattern: 'src/../../*' }, { pattern: '../../**', path: 'src' }, { pattern: '**/../../x' }, { pattern: '{src,..}/*' }, { pattern: '[.][.]/x' }, { pattern: '.{.,x}/a' }, { pattern: '\\.\\./a' }, { pattern: '~/**' }]) assert.equal(reachesOut('Glob', input, cwd) || mayGoUp('Glob', input), true, JSON.stringify(input));
    for (const input of [{ pattern: '**' }, { pattern: 'src/**/*.{ts,js}' }, { pattern: '*.test.ts', path: 'src' }, { pattern: '.github/**' }, ...(process.platform === 'win32' ? [] : [{ pattern: join(cwd, '**') }])]) assert.equal(reachesOut('Glob', input, cwd) || mayGoUp('Glob', input), false, JSON.stringify(input));
  });
});

describe('what the person reads of a step', () => {
  it('its kind and its words', () => {
    assert.deepEqual(['Bash', 'PowerShell', 'Read', 'Grep', 'Glob', 'Edit', 'Write', 'NotebookEdit', 'Agent', 'Task', 'mcp__x__y', 'Unheard'].map(kindOf), ['execute', 'execute', 'read', 'search', 'search', 'edit', 'edit', 'edit', 'think', 'think', 'other', 'other']);
    const of = (tool: string, input: Record<string, unknown>) => titleOf(tool, input, '/p');
    assert.equal(of('Bash', { command: 'ls -la' }), 'ls -la');
    assert.equal(of('mcp__kurultay__review_comment', {}), 'review_comment (kurultay MCP Server)');
    assert.equal(of('Grep', { pattern: 'x', glob: '*.ts', path: '/p/src' }), 'x (*.ts) in src');
    assert.equal(of('Agent', {}), 'sub-agent');
    assert.deepEqual([of('Skill', { skill: 'pdf' }), of('Skill', { command: 'old' }), of('EnterPlanMode', {}), of('Unheard', { description: 'x' }), of('Bash', {})], ['skill pdf', 'skill old', 'plans before it changes anything', 'Unheard', 'Bash']);
    assert.equal(of('Read', { file_path: '/etc/x' }), `Read ${resolve('/etc/x')}`);
  });
});

describe('how a turn of Claude Code ends', () => {
  const end = (m: Partial<ClaudeMessage>, before?: (k: ReturnType<typeof kit>) => void, command = false) => {
    const k = kit();
    before?.(k);
    return k.t.end({ type: 'result', is_error: true, ...m }, command);
  };
  const talks = (k: ReturnType<typeof kit>): void => { k.start(); k.piece('Words.'); k.stop(); };

  it('with an answer; with none: the model is asked again (Kurultay does that); words before a step are none', () => {
    assert.deepEqual(end({ is_error: false }, talks), { stopReason: 'end_turn' });
    const empty = { error: 'the model sent an empty answer', data: { errorName: 'empty-response' } };
    assert.deepEqual(end({ is_error: false }), empty);
    assert.deepEqual(end({ is_error: false }, (k) => { talks(k); k.call('1', 'Bash', { command: 'x' }); k.gives('1', 'y'); }), empty);
    // (its own command gives its words with the end, or none at all)
    assert.deepEqual(end({ is_error: false }, undefined, true), { stopReason: 'end_turn' });
    const k = kit();
    assert.deepEqual(k.end({ result: 'Compacted.' }), { stopReason: 'end_turn' });
    assert.equal(k.words(), 'Compacted.');
  });

  it('at the longest answer, stopped, too long – in the words the rest of Kurultay knows', () => {
    const failed = (error: string, text: string) => (k: ReturnType<typeof kit>) => k.t.take({ type: 'assistant', is_api_error_message: true, error, message: { model: '<synthetic>', content: [{ type: 'text', text }] } });
    assert.deepEqual(end({}, failed('max_output_tokens', 'API Error: too many')), { stopReason: 'max_tokens' });
    assert.deepEqual(end({ terminal_reason: 'aborted_streaming' }), { stopReason: 'cancelled' });
    assert.deepEqual(end({ terminal_reason: 'prompt_too_long', result: 'Prompt is too long: compacted as far as it can go, but the request is ~40000 tokens (limit 32768)' }), { error: 'prompt is too long: prompt tokens: 40000' });
    assert.deepEqual(end({ result: 'Prompt is too long · the provider said: no room' }), { error: 'prompt is too long: no room' });
    assert.match((end({ terminal_reason: 'rapid_refill_breaker', result: 'Autocompact is thrashing: x' }) as { error: string }).error, /^prompt is too long: the conversation goes round in circles/);
    for (const [terminal_reason, result] of [['blocking_limit', 'automatic compaction failed'], ['blocking_limit', 'no room'], [undefined, 'The automatic compaction failed.'], [undefined, 'Autocompact is thrashing: x']]) assert.deepEqual(end({ terminal_reason, result }), { error: result, data: { errorName: 'compaction.failed' } });
    // (the longest answer of a sub-agent is not the turn's)
    assert.deepEqual(end({ result: 'it ended' }, (k) => k.t.take({ type: 'assistant', parent_tool_use_id: 't1', is_api_error_message: true, error: 'max_output_tokens', message: { model: '<synthetic>', content: [] } })), { error: 'it ended' });
  });

  it('a failure of the server: its own words, without those of Claude Code around them', () => {
    assert.deepEqual(end({ result: 'API Error: 503 No model answered: a: busy' }), { error: 'No model answered: a: busy' });
    assert.deepEqual(end({ result: 'Failed to authenticate. API Error: 401 Unknown key' }), { error: 'Unknown key' });
    assert.deepEqual(end({ subtype: 'error_during_execution', errors: ['first', 'second'] }), { error: 'first\nsecond' });
    assert.deepEqual(end({ terminal_reason: 'something_new' }), { error: 'Claude Code ended the turn (something_new)' });
  });

  it('the conversation is being shortened, was, or could not be', () => {
    const k = kit();
    k.t.take({ type: 'system', subtype: 'status', status: 'compacting' });
    k.t.take({ type: 'system', subtype: 'status', status: null, compact_result: 'success' });
    assert.deepEqual(k.said.map((u) => (u._meta as Record<string, { status: string }>)['kurultay/compaction']!.status), ['started', 'completed']);
    // (a long one it says again and again; the next one is another)
    const l = kit();
    const says = (...m: Array<Record<string, unknown>>): void => { for (const x of m) l.t.take({ type: 'system', subtype: 'status', ...x }); };
    says({ status: 'compacting' }, { status: 'compacting' }, { status: 'compacting' }, { status: null, compact_result: 'success' }, { status: 'compacting' });
    // (stopped in the middle of it: the next turn begins anew)
    l.end();
    l.t.begin();
    says({ status: 'compacting' });
    assert.deepEqual(l.said.map((u) => (u._meta as Record<string, { status: string }>)['kurultay/compaction']!.status), ['started', 'completed', 'started', 'started']);
    const fails = (why?: string, result: string | undefined = 'it ended') => end({ result }, (x) => {
      x.t.take({ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: why });
      assert.deepEqual(x.said.map((u) => (u._meta as Record<string, { status: string }>)['kurultay/compaction']!.status), ['failed']);
    });
    assert.deepEqual(fails('no summary'), { error: 'it ended', data: { errorName: 'compaction.failed' } });
    assert.deepEqual([fails('no summary', ''), fails(undefined, '')], ['no summary', 'failed'].map((error) => ({ error, data: { errorName: 'compaction.failed' } })));
    assert.deepEqual(fails('too_few_groups'), { error: 'it ended' }, 'there was nothing to leave out');
  });
});
