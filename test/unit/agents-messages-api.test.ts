/**
 * Claude Code's language and the model servers' (src/agents/messages-api.ts): its requests as a server gets them, and a
 * server's answers as it gets them – also those of servers and small models that do not keep to the form. The program
 * itself is driven in test/agents/claude.test.ts.
 */
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { LlmGateway } from '../../src/agents/gateway.js';
import { asText, claudeError, claudeTalk, ForClaude, isShortenedByClaude, toChat, type MessagesBody } from '../../src/agents/messages-api.js';
import { messageTokens } from '../../src/llm/images.js';
import { startMockServer, type MockModel, type MockServerHandle } from '../../src/mock/server.js';
import { caps, config, recordingBus, routerFor } from '../helpers.js';

const text = (t: string) => ({ type: 'text', text: t });
const use = (id: string, name: string, input: unknown) => ({ type: 'tool_use', id, name, input });
const result = (id: string, content: unknown, more: object = {}) => ({ type: 'tool_result', tool_use_id: id, content, ...more });
const picture = (data = 'AAAA') => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data } });
const seen = (data = 'AAAA') => ({ type: 'image_url', image_url: { url: `data:image/png;base64,${data}` } });
/** the messages a server gets for these of Claude Code */
const sent = (messages: unknown[], more: object = {}) => asText(toChat({ messages, ...more } as MessagesBody).chat.messages) as Array<{ role: string; content: unknown; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>; tool_call_id?: string; reasoning_content?: string }>;

interface Block { type: string; text?: string; thinking?: string; signature?: string; id?: string; name?: string; input?: unknown }
interface Message { content: Block[]; stop_reason: string; usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens: number }; error?: string; model: string; starts: number }

/** reads a stream as Claude Code does: a piece out of its order is a fault */
function read(stream: string): Message {
  const out: Message = { content: [], stop_reason: '', usage: { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0 }, model: '', starts: 0 };
  let open: { at: number; json: string } | undefined;
  let over = false;
  for (const part of stream.split('\n\n').filter(Boolean)) {
    const [, name, data] = /^event: (\w+)\ndata: (.*)$/.exec(part) ?? assert.fail(`no event: ${part}`);
    const e = JSON.parse(data!) as { type: string; index: number; message?: Message; content_block?: Block; delta?: Record<string, string>; usage?: Partial<Message['usage']>; error?: { message: string } };
    assert.equal(e.type, name);
    assert.ok(!over, `${name} after the end`);
    if (name === 'error') {
      out.error = e.error!.message;
      over = true;
      continue;
    }
    if (name === 'message_start') {
      out.starts++;
      out.model = e.message!.model;
      Object.assign(out.usage, e.message!.usage);
      continue;
    }
    assert.equal(out.starts, 1, `${name} before the beginning`);
    if (name === 'content_block_start') {
      assert.equal(open, undefined, 'one block at a time');
      assert.equal(e.index, out.content.length);
      open = { at: e.index, json: '' };
      out.content.push({ ...e.content_block! });
    } else if (name === 'content_block_delta') {
      assert.equal(e.index, open?.at);
      const b = out.content[e.index]!;
      const d = e.delta!;
      const kind = { text: 'text_delta', thinking: 'thinking_delta', tool_use: 'input_json_delta' }[b.type];
      if (d.type === 'signature_delta') { assert.equal(b.type, 'thinking'); b.signature = d.signature!; }
      else assert.equal(d.type, kind);
      if (d.type === 'text_delta') b.text += d.text!;
      else if (d.type === 'thinking_delta') b.thinking += d.thinking!;
      else if (d.type === 'input_json_delta') open!.json += d.partial_json!;
    } else if (name === 'content_block_stop') {
      assert.equal(e.index, open?.at);
      const b = out.content[e.index]!;
      if (b.type === 'tool_use') { try { b.input = open!.json ? JSON.parse(open!.json) : {}; } catch { b.input = open!.json; } }
      open = undefined;
    } else if (name === 'message_delta') {
      assert.equal(open, undefined, 'every block is closed');
      out.stop_reason = e.delta!.stop_reason!;
      // (a 0 is no number for it)
      for (const [k, n] of Object.entries(e.usage!)) if (n) out.usage[k as keyof Message['usage']] = n;
    } else if (name === 'message_stop') over = true;
    else assert.fail(name);
  }
  assert.ok(over, 'the end is missing');
  return out;
}

const d = (delta: object, finish: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason: finish }] });
const call = (index: number | undefined, args: string | object | undefined, more: { id?: string | null; name?: string } = {}) => d({ tool_calls: [{ ...(index === undefined ? {} : { index }), ...('id' in more ? { id: more.id } : {}), type: 'function', function: { ...(more.name === undefined ? {} : { name: more.name }), ...(args === undefined ? {} : { arguments: args }) } }] });
const done = '[DONE]';
const sse = (...pieces: Array<object | string>): string => pieces.map((p) => `data: ${typeof p === 'string' ? p : JSON.stringify(p)}\n\n`).join('');
const answer = (o: Partial<ConstructorParameters<typeof ForClaude>[0]> = {}) => new ForClaude({ model: 'auto', stream: true, tokens: 100, tools: ['Read', 'Bash', 'mcp__kurultay__note'], ids: new Set(), ...o });
/** a server's stream as Claude Code gets it */
function given(stream: string, o: Parameters<typeof answer>[0] = {}): Message {
  const a = answer(o);
  return read(Buffer.concat([a.feed(Buffer.from(stream)), a.end()]).toString('utf8'));
}

describe('a request of Claude Code for a model server', () => {
  it('has only what a server knows', () => {
    const marked = (t: string) => ({ ...text(t), cache_control: { type: 'ephemeral' } });
    const body: MessagesBody = {
      model: 'auto', max_tokens: 4096, stream: true, temperature: 1,
      system: [text('x-anthropic-billing-header: v=1'), text('You are an agent.'), marked('Rules.')],
      messages: [{ role: 'user', content: [marked('hi')] }],
      tools: [{ name: 'Read', description: 'reads', input_schema: { $schema: 'x', type: 'object', properties: { file_path: { type: 'string' } } }, strict: true } as never, { type: 'web_search_20250305', name: 'web_search' }, { type: 'bash_20250124', name: 'bash', input_schema: {} }, { description: 'no name', input_schema: {} }, null as never],
      thinking: { type: 'adaptive' }, output_config: { effort: 'high' }, metadata: { user_id: 'me' }, context_management: {}, betas: ['x'],
    };
    const { chat, tools } = toChat(body);
    assert.deepEqual(chat, {
      model: 'auto', max_tokens: 4096, stream: true,
      messages: [{ role: 'system', content: 'You are an agent.\n\nRules.' }, { role: 'user', content: [{ type: 'text', text: 'hi' }] }],
      tools: [{ type: 'function', function: { name: 'Read', description: 'reads', parameters: { type: 'object', properties: { file_path: { type: 'string' } } } } }],
    });
    assert.deepEqual(tools, ['Read'], 'a tool that runs at Anthropic is none here');
    assert.deepEqual(toChat({ messages: [], temperature: 0.2, top_p: 0.9, stop_sequences: ['X'], max_tokens: 0 }).chat, { model: undefined, messages: [], temperature: 0.2, top_p: 0.9, stop: ['X'] });
  });

  it('the answers of tools stand right after their calls, in their order; then what the person says, and pictures', () => {
    assert.deepEqual(sent([
      { role: 'user', content: 'look' },
      { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm', signature: 's' }, text('I read.'), use('a', 'Read', { file_path: '/x.png' }), use('b', 'Bash', { command: 'ls' })] },
      { role: 'user', content: [text('and quickly'), result('a', [text('the file'), picture()]), result('b', [text('1'), text('2')]), picture('BBBB')] },
    ]), [
      { role: 'user', content: 'look' },
      { role: 'assistant', content: 'I read.', reasoning_content: 'hm', tool_calls: [{ id: 'a', type: 'function', function: { name: 'Read', arguments: '{"file_path":"/x.png"}' } }, { id: 'b', type: 'function', function: { name: 'Bash', arguments: '{"command":"ls"}' } }] },
      { role: 'tool', tool_call_id: 'a', content: 'the file\n[A picture: it is in the next message]' },
      { role: 'tool', tool_call_id: 'b', content: '1\n2' },
      { role: 'user', content: [{ type: 'text', text: '[The picture Read gave]' }, seen(), { type: 'text', text: 'and quickly' }, seen('BBBB')] },
    ]);
    // answers in two messages, and one before the other's call
    const two = sent([{ role: 'assistant', content: [use('a', 'Bash', {}), use('b', 'Bash', {})] }, { role: 'user', content: [result('b', 'B')] }, { role: 'system', content: 'news' }, { role: 'user', content: [result('a', 'A')] }]);
    assert.deepEqual(two.slice(1), [{ role: 'tool', tool_call_id: 'b', content: 'B' }, { role: 'tool', tool_call_id: 'a', content: 'A\n\n<system-reminder>\nnews\n</system-reminder>' }]);
  });

  it('no call is left without an answer, and no answer without its call', () => {
    const got = sent([{ role: 'user', content: 'go' }, { role: 'assistant', content: [use('a', 'Bash', {}), use('b', 'Bash', {})] }, { role: 'user', content: [result('a', 'A')] }, { role: 'assistant', content: [use('c', 'Bash', {})] }]);
    assert.deepEqual(got.slice(2), [{ role: 'tool', tool_call_id: 'a', content: 'A' }, { role: 'tool', tool_call_id: 'b', content: '[No result: it was stopped]' }, { role: 'assistant', content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'Bash', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c', content: '[No result: it was stopped]' }]);
    assert.deepEqual(sent([{ role: 'user', content: [result('gone', 'the text')] }]), [{ role: 'user', content: '[The answer of an earlier tool call]\nthe text' }]);
  });

  it('a failed answer says so, an empty one too', () => {
    const of = (content: unknown, more: object = {}) => sent([{ role: 'assistant', content: [use('a', 'Bash', {})] }, { role: 'user', content: [result('a', content, more)] }])[1]!.content;
    assert.equal(of('no such file', { is_error: true }), 'Error: no such file');
    assert.equal(of('Exit code 1\nbad', { is_error: true }), 'Exit code 1\nbad');
    assert.equal(of('<tool_use_error>x</tool_use_error>', { is_error: true }), '<tool_use_error>x</tool_use_error>');
    assert.equal(of('Error: x', { is_error: true }), 'Error: x');
    assert.equal(of(''), '(no output)');
    assert.equal(of(undefined), '(no output)');
    assert.equal(of([]), '(no output)');
  });

  it('what Claude Code itself says in the middle does not stand there as a system message: many templates take only one, at the beginning', () => {
    const note = '<system-reminder>\nThe date is new.\n</system-reminder>';
    assert.deepEqual(sent([{ role: 'user', content: 'go' }, { role: 'system', content: [text('The date is new.')] }]), [{ role: 'user', content: `go\n\n${note}` }]);
    // after a tool's answer in that one: no other message may follow it in some templates
    assert.deepEqual(sent([{ role: 'assistant', content: [use('a', 'Bash', {})] }, { role: 'user', content: [result('a', 'A'), text(note)] }]).slice(1), [{ role: 'tool', tool_call_id: 'a', content: `A\n\n${note}` }]);
    assert.deepEqual(sent([{ role: 'assistant', content: 'Yes.' }, { role: 'system', content: 'The date is new.' }, { role: 'user', content: 'and now' }]), [{ role: 'assistant', content: 'Yes.' }, { role: 'user', content: `${note}\n\nand now` }]);
    assert.deepEqual(sent([{ role: 'user', content: 'go' }, { role: 'system', content: [] }]), [{ role: 'user', content: 'go' }], 'one without a word is none');
  });

  it('the person and the model take turns', () => {
    assert.deepEqual(sent([{ role: 'user', content: 'one' }, { role: 'user', content: 'two' }, { role: 'assistant', content: [] }, { role: 'user', content: 'three' }]), [{ role: 'user', content: 'one\n\ntwo\n\nthree' }]);
  });

  it('what a model cannot be given is said', () => {
    const [m] = sent([{ role: 'user', content: [{ type: 'document', title: 'plan.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'x' } }, { type: 'document', title: 'a.txt', source: { type: 'text', data: 'words' } }, { type: 'image', source: { type: 'url', url: 'https://x/y.png' } }, { type: 'new_thing' }] }]);
    assert.match(String(m!.content), /^\[A document \(plan\.pdf\) that cannot be given to this model: .*\]\n\na\.txt\nwords\n\n\[A picture that cannot be given to this model\]\n\n\[new_thing\]$/);
  });

  it('pieces that carry nothing are left out', () => {
    assert.deepEqual(sent([{ role: 'user', content: [null, 'x', text('a'), text(' \n'), { type: 'text' }] }, { role: 'assistant', content: [{ type: 'text' }, { type: 'thinking' }, { type: 'tool_use', name: 'Bash' }, text('b')] }]), [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]);
    const of = (...content: unknown[]) => sent([{ role: 'assistant', content: [use('a', 'Bash', {})] }, { role: 'user', content: [result('a', content)] }])[1]!.content;
    assert.equal(of(null, text('1'), { type: 'text' }, { type: 'tool_reference', text: 'named' }, { type: 'document', title: 'a.txt', source: { type: 'text', data: 'words' } }), '1\n\nnamed\na.txt\nwords');
  });

  it('an answer without words: with its thinking, or only its calls', () => {
    const of = (...content: unknown[]) => { const { content: c, reasoning_content: r, tool_calls: t } = sent([{ role: 'assistant', content }])[0]!; return [c, r, t?.length]; };
    const thought = { type: 'thinking', thinking: 'hm', signature: 's' };
    assert.deepEqual(of(use('a', 'Bash', {})), [null, undefined, 1]);
    assert.deepEqual(of(thought, use('a', 'Bash', {})), ['', 'hm', 1]);
    assert.deepEqual(of(thought), ['', 'hm', undefined]);
    assert.deepEqual([...toChat({ messages: [{ role: 'assistant', content: [use('a', 'Bash', {}), use('b', 'Bash', {})] as never }] }).ids], ['a', 'b'], 'the ids that are taken');
  });

  it('the same conversation is the same text each time, also when it has grown: a server reads only what is new', () => {
    const talk = [{ role: 'user', content: 'go' }, { role: 'assistant', content: [use('a', 'Bash', { b: 1, a: 2 })] }, { role: 'user', content: [result('a', 'A')] }, { role: 'system', content: 'news' }, { role: 'assistant', content: 'ok' }];
    const [a, b] = [sent(talk), sent([...talk, { role: 'user', content: 'more' }])];
    assert.equal(JSON.stringify(b.slice(0, a.length)), JSON.stringify(a));
    assert.equal(a[1]!.tool_calls![0]!.function.arguments, '{"b":1,"a":2}');
  });

  it('a conversation it has shortened is known, and does not send the model to a file outside of the folder', () => {
    const short = 'This session is being continued from a previous conversation that ran out of context.\n\nSummary:\nIt went well.\n\nIf you need specific details from before compaction (like exact code snippets), read the full transcript at: /home/x/projects/y/1.jsonl\nContinue the conversation from where it left off.';
    const { chat } = toChat({ messages: [{ role: 'user', content: [text(short)] }, { role: 'user', content: 'The rest' }] });
    assert.ok(isShortenedByClaude(chat.messages));
    assert.ok(isShortenedByClaude(asText(chat.messages)));
    assert.equal((asText(chat.messages)[0] as { content: string }).content, 'This session is being continued from a previous conversation that ran out of context.\n\nSummary:\nIt went well.\nContinue the conversation from where it left off.\n\nThe rest');
    assert.ok(!isShortenedByClaude(toChat({ messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: short }] }).chat.messages));
    assert.ok(!isShortenedByClaude([]));
  });

  it('a tool that must be called, and only one at a time', () => {
    const tools = [{ name: 'Read', type: 'custom', input_schema: {} }];
    const choice = (tool_choice: MessagesBody['tool_choice']) => { const { tool_choice: c, parallel_tool_calls: p } = toChat({ messages: [], tools, tool_choice }).chat; return [c, p]; };
    assert.deepEqual(choice(undefined), [undefined, undefined]);
    assert.deepEqual(choice({ type: 'auto' }), ['auto', undefined]);
    assert.deepEqual(choice({ type: 'any', disable_parallel_tool_use: true }), ['required', false]);
    assert.deepEqual(choice({ type: 'none' }), ['none', undefined]);
    assert.deepEqual(choice({ type: 'tool', name: 'Read' }), [{ type: 'function', function: { name: 'Read' } }, undefined]);
    assert.deepEqual(choice({ type: 'tool', name: 'web_search' }), ['auto', undefined]);
    assert.deepEqual(toChat({ messages: [], tool_choice: { type: 'any' } }).chat, { model: undefined, messages: [] }, 'without tools nothing of it');
  });

  it('whose request it is', () => {
    assert.deepEqual(claudeTalk({ 'x-claude-code-session-id': 's' }), { talk: 's', summary: false });
    assert.deepEqual(claudeTalk({ 'x-claude-code-session-id': 's', 'x-claude-code-agent-id': 'a' }), { talk: 'a', parent: 's', summary: false });
    assert.deepEqual(claudeTalk({ 'x-claude-code-session-id': 's', 'x-claude-code-agent-id': 'b', 'x-claude-code-parent-agent-id': 'a', 'x-claude-code-request-class': 'compaction' }), { talk: 'b', parent: 'a', summary: true });
    assert.deepEqual(claudeTalk({}), { talk: '', summary: false });
  });
});

describe('an answer of a model server for Claude Code', () => {
  it('an error: what would not go better the next time is not sent again', () => {
    const of = (status: number) => { const { body, headers } = claudeError(status, 'why'); return [(body as { error: { type: string } }).error.type, headers['x-should-retry']]; };
    assert.deepEqual([400, 401, 404, 413, 429, 499, 500, 503].map(of), [['invalid_request_error', 'false'], ['authentication_error', 'false'], ['not_found_error', 'false'], ['request_too_large', 'false'], ['rate_limit_error', undefined], ['invalid_request_error', 'false'], ['api_error', undefined], ['api_error', undefined]]);
  });

  it('a summary stands in the tags Claude Code looks for, whoever forgot them', () => {
    const of = (...pieces: string[]) => given(sse(...pieces.map((content) => d({ content })), d({}, 'stop'), done), { summary: true }).content.map((b) => b.text);
    assert.deepEqual(of('It went ', 'well.'), ['<summary>\nIt went well.\n</summary>']);
    assert.deepEqual(of('<analysis>\nhm\n</analysis>\n\nIt went well.'), ['<summary>\nIt went well.\n</summary>']);
    assert.deepEqual(of('<analysis>only this</analysis>'), ['<summary>\n<analysis>only this</analysis>\n</summary>']);
    assert.deepEqual(of('<analysis>x</analysis><Summary>', 'It went well.</Summary>'), ['<analysis>x</analysis><Summary>It went well.</Summary>']);
    assert.deepEqual(of('\n ', '\n'), []);
    const a = answer({ stream: false, summary: true });
    a.feed(Buffer.from(JSON.stringify({ choices: [{ message: { content: 'It went well.' } }] })));
    assert.match(Buffer.from(a.end()).toString('utf8'), /<summary>\\nIt went well\.\\n<\/summary>/);
  });

  it('thinking, text and a call, with the tokens the server counted', () => {
    const m = given(sse(d({ role: 'assistant', content: '' }), d({ reasoning_content: 'I ' }), d({ reasoning: 'think' }), d({ content: '\n\n' }), d({ content: 'Hel' }), d({ content: 'lo' }), call(0, '{"file_', { id: 'c1', name: 'Read' }), call(0, 'path":"/a"}'), d({}, 'tool_calls'), { choices: [], usage: { prompt_tokens: 90, completion_tokens: 7, prompt_tokens_details: { cached_tokens: 60 } } }, done));
    assert.deepEqual(m.content, [{ type: 'thinking', thinking: 'I think', signature: 'kurultay' }, { type: 'text', text: 'Hello' }, { type: 'tool_use', id: 'c1', name: 'Read', input: { file_path: '/a' } }]);
    assert.equal(m.stop_reason, 'tool_use');
    assert.deepEqual(m.usage, { input_tokens: 30, output_tokens: 7, cache_read_input_tokens: 60, cache_creation_input_tokens: 0 });
    assert.equal(m.model, 'auto');
  });

  it('wherever it is cut into pieces, it is the same', () => {
    const whole = Buffer.from(sse(d({ reasoning_content: 'düşünüyor ' }), d({ content: 'Şimdi 😀' }), call(0, '{"a":"ğ"}', { id: 'c1', name: 'Bash' }), d({}, 'tool_calls'), done));
    const want = given(whole.toString('utf8'));
    for (let at = 1; at < whole.length; at++) {
      const a = answer();
      assert.deepEqual(read(Buffer.concat([a.feed(whole.subarray(0, at)), a.feed(whole.subarray(at)), a.end()]).toString('utf8')), want, `cut at ${at}`);
    }
    const a = answer();
    assert.deepEqual(read(Buffer.concat([...[...whole].map((b) => a.feed(Uint8Array.of(b))), a.end()]).toString('utf8')), want, 'byte by byte');
    assert.deepEqual(given(whole.toString('utf8').replaceAll('\n', '\r\n')), want, 'with the line ends of Windows');
  });

  const calls = (stream: string, o?: Parameters<typeof answer>[0]) => { const m = given(stream, o); assert.equal(m.stop_reason, 'tool_use'); return m.content.filter((b) => b.type === 'tool_use').map(({ id, name, input }) => ({ id, name, input })); };

  it('two calls whose pieces come in turn', () => {
    assert.deepEqual(calls(sse(call(0, '{"a"', { id: 'x', name: 'Read' }), call(1, '{"b"', { id: 'y', name: 'Bash' }), call(0, ':1}'), call(1, ':2}'), d({}, 'tool_calls'), done)), [{ id: 'x', name: 'Read', input: { a: 1 } }, { id: 'y', name: 'Bash', input: { b: 2 } }]);
    // … three, the first one the last to be whole
    assert.deepEqual(calls(sse(call(0, '{"a"', { id: 'x', name: 'Read' }), call(1, '{"b":2}', { id: 'y', name: 'Bash' }), call(2, '{"c":3}', { id: 'z', name: 'Bash' }), call(0, ':1}'), d({}, 'stop'), done)).map((c) => c.input), [{ a: 1 }, { b: 2 }, { c: 3 }]);
  });

  it('text in the middle of a call comes after it', () => {
    const m = given(sse(call(0, '{"a"', { id: 'x', name: 'Read' }), d({ content: 'now' }), call(0, ':1}'), d({ content: ' then' }), d({}, 'stop'), done));
    assert.deepEqual(m.content, [{ type: 'tool_use', id: 'x', name: 'Read', input: { a: 1 } }, { type: 'text', text: 'now then' }]);
    assert.equal(m.stop_reason, 'tool_use', 'it calls something, whatever the server says');
    // … also when nothing comes after that
    assert.deepEqual(given(sse(call(0, '{"a"', { id: 'x', name: 'Read' }), d({ content: 'now' }), call(0, ':1}'), d({}, 'stop'), done)).content, [{ type: 'tool_use', id: 'x', name: 'Read', input: { a: 1 } }, { type: 'text', text: 'now' }]);
    assert.equal(given(sse(call(0, '{"a"', { id: 'x', name: 'Read' }), d({ content: '\n' }), call(0, ':1}'), d({}, 'stop'), done)).content.length, 1, 'an empty line is no text');
  });

  it('calls without an id, with the same one, with one in every piece, with one that was there before', () => {
    const ids = new Set(['call_0']);
    const [a, b] = calls(sse(call(0, '{"a":1}', { name: 'Read' }), call(1, '{"b":2}', { id: '', name: 'Bash' }), d({}, 'tool_calls'), done)) as Array<{ id: string }>;
    for (const c of [a, b]) assert.match(c!.id, /^[a-z0-9]{9}$/);
    assert.notEqual(a!.id, b!.id);
    const same = calls(sse(call(0, '{"a":1}', { id: 'x', name: 'Read' }), call(1, '{"b":2}', { id: 'x', name: 'Bash' }), done));
    assert.equal(same[0]!.id, 'x');
    assert.notEqual(same[1]!.id, 'x');
    assert.deepEqual(calls(sse(call(0, '{"a"', { id: 'p1', name: 'Read' }), call(0, ':', { id: 'p2' }), call(0, '1}', { id: 'p3' }), done)), [{ id: 'p1', name: 'Read', input: { a: 1 } }]);
    const again = calls(sse(call(0, '{"a":1}', { id: 'call_0', name: 'Read' }), done), { ids });
    assert.match(again[0]!.id!, /^[a-z0-9]{9}$/);
    assert.ok(ids.has(again[0]!.id!));
  });

  it('calls without a place, or all at the first one', () => {
    const want = [{ id: 'x', name: 'Read', input: { a: 1 } }, { id: 'y', name: 'Bash', input: { b: 2 } }];
    assert.deepEqual(calls(sse(call(undefined, '{"a":', { id: 'x', name: 'Read' }), call(undefined, '1}'), call(undefined, '{"b":2}', { id: 'y', name: 'Bash' }), done)), want);
    assert.deepEqual(calls(sse(call(0, '{"a":1}', { id: 'x', name: 'Read' }), call(0, '{"b":2}', { id: 'y', name: 'Bash' }), done)), want);
    assert.deepEqual(calls(sse(call(0, '{"a":1}', { name: 'Read' }), call(0, '{"a":2}', { name: 'Read' }), done)).map((c) => c.input), [{ a: 1 }, { a: 2 }]);
    assert.deepEqual(calls(sse(call(0, '', { id: 'x', name: 'Read' }), call(0, '', { id: 'y', name: 'Read' }), done)).map((c) => c.id), ['x', 'y']);
    // (named in every piece it is one)
    assert.deepEqual(calls(sse(call(0, '{"a":', { id: 'x', name: 'Read' }), call(0, '1}', { id: 'x', name: 'Read' }), done)), want.slice(0, 1));
    assert.deepEqual(calls(sse(call(0, '{"a":', { name: 'Read' }), call(0, '1}', { name: 'Read' }), done)).map((c) => c.input), [{ a: 1 }]);
  });

  it('a name in other letters, arguments that are no text, none at all, and no JSON', () => {
    assert.deepEqual(calls(sse(call(0, { a: 1 }, { id: 'x', name: 'read' }), call(1, undefined, { id: 'y', name: 'BASH' }), call(2, '{"a":', { id: 'z', name: 'own_tool' }), d({}, 'tool_calls'), done)), [{ id: 'x', name: 'Read', input: { a: 1 } }, { id: 'y', name: 'Bash', input: {} }, { id: 'z', name: 'own_tool', input: '{"a":' }]);
    // (no values: nothing, or the word for it)
    assert.deepEqual(calls(sse(call(0, 'null', { id: 'x', name: 'Read' }), { choices: [{ delta: { tool_calls: [null] } }] }, call(1, 'null', { id: 'y', name: 'Bash' }), call(1, '{"a":', {}), call(1, 'null', {}), call(1, '}', {}), done)).map((c) => c.input), [{}, { a: null }]);
    // the name comes after the first piece, and one never has a name
    assert.deepEqual(calls(sse(call(0, '{"a"', { id: 'x' }), call(0, ':1}', { name: 'Read' }), call(1, '{}', { id: 'n' }), done)), [{ id: 'x', name: 'Read', input: { a: 1 } }]);
  });

  it('why it ended', () => {
    const why = (finish: string | null, pieces: object[] = [d({ content: 'x' })], o?: Parameters<typeof answer>[0]) => given(sse(...pieces, d({}, finish), done), o).stop_reason;
    assert.equal(why('stop'), 'end_turn');
    assert.equal(why('eos'), 'end_turn');
    assert.equal(why(null), 'end_turn');
    assert.equal(why('content_filter'), 'end_turn');
    assert.equal(why('tool_calls'), 'end_turn', 'without a call there is none to run: it would only ask again');
    assert.equal(why('length'), 'max_tokens');
    assert.equal(why('length', undefined, { summary: true }), 'end_turn', 'a summary that was cut off is one');
    assert.equal(why('length', [call(0, '{"a', { id: 'x', name: 'Read' })]), 'max_tokens');
    assert.equal(given(sse(d({ content: 'x' }, 'length'), d({}), { choices: [], usage: { prompt_tokens: 9 } }, done)).stop_reason, 'max_tokens', 'said once, and not again in what comes after it');
  });

  it('a server that broke off is no end; one that says nothing about it has ended', () => {
    assert.equal(given(sse(d({ content: 'half' }), { error: { message: 'out of memory' } })).error, 'out of memory');
    assert.match(given(sse(d({ content: 'half' }), { error: 'bad' })).error!, /bad/);
    assert.equal(given(sse(d({ content: 'half' }), { error: 'bad' }, d({ content: ' more' }), d({}, 'stop'), done)).content[0]!.text, 'half', 'nothing comes after that');
    assert.equal(given(sse(d({ content: 'all' }), d({ content: ' of it' })).trimEnd()).content[0]!.text, 'all of it', 'the last line has no end');
    assert.match(given(sse(d({ content: 'half' }), d({}, 'abort'), done)).error!, /broke the answer off/);
    assert.match(given(sse(call(0, '{"a', { id: 'x', name: 'Read' }))).error!, /broke the answer off/);
    const m = given(sse(d({ content: 'all of it' })));
    assert.deepEqual([m.content[0]!.text, m.stop_reason, m.error], ['all of it', 'end_turn', undefined]);
    const a = answer();
    assert.equal(read(Buffer.concat([a.feed(Buffer.from(sse(d({ content: 'half' })))), a.failed('no model'), a.end(), a.failed('again')]).toString('utf8')).error, 'no model');
    // (who passes it on decides whether Claude Code is told: until its end nothing is said of it)
    const b = answer();
    const so = Buffer.from(b.feed(Buffer.from(sse(d({ content: 'half' }), { error: 'bad' })))).toString();
    assert.deepEqual([b.wrong, /event: error/.test(so)], ['"bad"', false]);
    assert.equal(b.again().wrong, undefined);
  });

  it('no count from the server: what came is counted, and the request stays as it was estimated', () => {
    const m = given(sse(d({ content: 'a' }), d({ content: 'b' }), d({}, 'stop'), done));
    assert.deepEqual(m.usage, { input_tokens: 100, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
    // (counted in the middle, as some do with every piece, and not again at the end)
    assert.equal(given(sse({ ...d({ content: 'a' }), usage: { prompt_tokens: 80, completion_tokens: 5 } }, d({}, 'stop'), done)).usage.output_tokens, 5);
    // (all of it was in the cache: with a 0 it would add the estimate to that)
    assert.equal(given(sse(d({ content: 'a' }), { choices: null, usage: { prompt_tokens: 80, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 80 } } }, done)).usage.input_tokens, 1);
  });

  it('nothing at all, only empty lines, or what is no JSON', () => {
    for (const s of ['', sse(done), sse(d({ content: '\n\n' }), d({}, 'stop'), done), 'data: null\n\ndata: {"choices":\n\n: a comment\n\ndata: {"choices":[null]}\n\n']) {
      const m = given(s);
      assert.deepEqual([m.content, m.stop_reason], [[], 'end_turn'], JSON.stringify(s));
    }
  });

  it('the lines of an answer keep what stands before them', () => {
    assert.equal(given(sse(d({ content: '\n' }), d({ content: '  \n    code' }), d({ content: '\n\n' }), d({ content: 'end' }), done)).content[0]!.text, '    code\n\nend');
  });

  it('another model goes on with an answer the first one began', () => {
    const a = answer();
    const first = a.feed(Buffer.from(`${sse(d({ reasoning_content: 'one' }))}data: {"choi`));
    a.again();
    const m = read(Buffer.concat([first, a.feed(Buffer.from(sse(d({ reasoning_content: ' two' }), d({ content: 'Yes.' }), d({}, 'stop'), done))), a.end()]).toString('utf8'));
    assert.deepEqual(m.content, [{ type: 'thinking', thinking: 'one two', signature: 'kurultay' }, { type: 'text', text: 'Yes.' }]);
  });

  it('one that is no stream', () => {
    const whole = (body: unknown, o?: Parameters<typeof answer>[0]) => { const a = answer({ stream: false, ...o }); assert.equal(a.feed(Buffer.from(JSON.stringify(body, null, 1))).length, 0); return JSON.parse(Buffer.from(a.end()).toString('utf8')) as Message & { type: string }; };
    const m = whole({ choices: [{ message: { reasoning_content: 'hm', content: 'Yes.', tool_calls: [{ id: 'c', function: { name: 'read', arguments: '{"a":1}' } }, { function: { name: 'Bash', arguments: '{"a' } }, null, { function: {} }] }, finish_reason: 'stop' }], usage: { prompt_tokens: 9, completion_tokens: 2 } });
    assert.equal(m.type, 'message');
    assert.deepEqual(m.content.map(({ id: _, ...b }) => b), [{ type: 'thinking', thinking: 'hm', signature: 'kurultay' }, { type: 'text', text: 'Yes.' }, { type: 'tool_use', name: 'Read', input: { a: 1 } }, { type: 'tool_use', name: 'Bash', input: {} }]);
    assert.equal(m.stop_reason, 'tool_use');
    assert.equal(m.usage.input_tokens, 9);
    assert.deepEqual(whole({}).content, []);
  });
});

describe('the gateway for Claude Code', () => {
  const servers: MockServerHandle[] = [];
  const gateways: LlmGateway[] = [];
  after(async () => {
    await Promise.all(gateways.map((g) => g.close()));
    await Promise.all(servers.map((s) => s.close()));
  });
  const setup = (...models: MockModel[]) => setupWith({}, ...models);
  async function setupWith(o: ConstructorParameters<typeof LlmGateway>[2] & { run?: Partial<Parameters<LlmGateway['issueKey']>[0]> }, ...models: MockModel[]) {
    const s = await startMockServer(models);
    servers.push(s);
    const cfg = config({ endpoints: [{ name: 'a', baseUrl: s.url, apiKey: 'REAL' }] });
    const bus = recordingBus();
    const router = routerFor(cfg, models.map((m) => caps(m.id, 'a', { contextWindow: m.ctx, nativeTools: m.tools })), bus);
    router.speedBand = 0;
    const { run, ...gw } = o;
    const g = new LlmGateway(router, bus, gw);
    gateways.push(g);
    await g.start();
    const key = g.issueKey({ purpose: 'session', ...run });
    const ask = async (body: object, o: { headers?: Record<string, string>; path?: string; key?: string } = {}) => {
      const res = await fetch(`http://127.0.0.1:${g.port}${o.path ?? '/v1/messages?beta=true'}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${o.key ?? key}`, 'x-claude-code-session-id': 's1', ...o.headers }, body: JSON.stringify({ model: 'auto', max_tokens: 1000, stream: true, messages: [{ role: 'user', content: 'hi' }], tools, ...body }) });
      const text = await res.text();
      return { status: res.status, text, headers: res.headers, message: () => read(text), error: () => (JSON.parse(text) as { type: string; error: { type: string; message: string } }).error };
    };
    return { g, s, key, ask, bus, router };
  }
  const tools = [{ name: 'Read', description: 'reads', input_schema: { type: 'object', properties: { file_path: { type: 'string' } }, required: ['file_path'] } }];
  /** it thinks, and writes its call as text */
  const written = () => ({ content: '<tool_call>{"name": "Read", "arguments": {"file_path": "/a"}}</tool_call>', thinks: new Promise((r) => setTimeout(r, 60)) });
  const model = (o: Partial<MockModel> = {}): MockModel => ({ id: 'm1', quality: 'good', tools: true, ctx: 32_768, handler: () => ({ content: 'Yes.' }), ...o });

  it('answers in its language, and the model server is asked in its own', async () => {
    const { ask, s } = await setup(model({ handler: (r) => (r.messages.at(-1)!.role === 'tool' ? { content: 'Read.' } : { content: '', toolCall: { name: 'Read', args: { file_path: '/a' } } }) }));
    const first = await ask({ system: 'Be short.', thinking: { type: 'adaptive' } });
    assert.equal(first.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const m = first.message();
    assert.deepEqual([m.stop_reason, m.content[0]!.name, m.content[0]!.input], ['tool_use', 'Read', { file_path: '/a' }]);
    const sentBody = s.log.at(-1)!.body as Record<string, unknown> & { messages: unknown[] };
    assert.deepEqual(sentBody.messages, [{ role: 'system', content: 'Be short.' }, { role: 'user', content: 'hi' }]);
    assert.equal(sentBody.thinking, undefined);
    const next = await ask({ messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: m.content }, { role: 'user', content: [result(m.content[0]!.id!, '1\tx')] }] });
    assert.equal(next.message().content[0]!.text, 'Read.');
    const plain = await ask({ stream: false });
    assert.equal((JSON.parse(plain.text) as Message).stop_reason, 'tool_use');
    assert.equal(plain.headers.get('content-type'), 'application/json');
  });

  it('how long a request is: no model is asked', async () => {
    const { ask, s } = await setup(model());
    const r = await ask({ messages: [{ role: 'user', content: 'x'.repeat(3600) }], max_tokens: undefined, stream: undefined }, { path: '/v1/messages/count_tokens' });
    const n = (JSON.parse(r.text) as { input_tokens: number }).input_tokens;
    assert.ok(n > 900 && n < 1300, String(n));
    assert.equal(s.log.length, 0);
  });

  it('refuses in its words, and says what not to send again', async () => {
    const { ask, g, key } = await setup(model({ handler: (r) => (JSON.stringify(r.messages).includes('bad') ? { status: 400, error: 'no such thing' } : { content: 'Yes.' }) }));
    const no = await ask({}, { key: 'sk-other' });
    assert.deepEqual([no.status, no.error().type, no.headers.get('x-should-retry')], [401, 'authentication_error', 'false']);
    const bad = await ask({ messages: [{ role: 'user', content: 'bad' }] });
    assert.deepEqual([bad.status, bad.error().type, bad.headers.get('x-should-retry')], [400, 'invalid_request_error', 'false']);
    assert.match(bad.error().message, /no such thing/);
    // held for a note: it must not come again by itself
    g.setActive(key, true);
    g.holdNext(key, () => setTimeout(() => g.releaseHeld(key), 20));
    const held = await ask({});
    assert.deepEqual([held.status, held.headers.get('x-should-retry')], [409, 'false']);
  });

  it('too long: it is told so without the numbers that make it sum up only the beginning; after the fourth time its turn ends', async () => {
    const { ask } = await setup(model({ ctx: 16_384 }));
    const long = { messages: [{ role: 'user', content: 'go' }, { role: 'assistant', content: 'x '.repeat(40_000) }, { role: 'user', content: 'on' }] };
    const r = await ask(long);
    assert.equal(r.status, 400);
    assert.match(r.error().message, /^prompt is too long \(about \d+ tokens, and the largest window of the models is 16384\)$/);
    // (a server that says it in Claude's own words, too)
    const says = await setup(model({ ctx: 65_536, handler: () => ({ status: 400, error: 'prompt is too long: 70000 tokens > 65536 maximum' }) }));
    const own = (await says.ask({})).error().message;
    assert.match(own, /^prompt is too long \(.*70000 tokens, over 65536 maximum/);
    assert.doesNotMatch(own, /tokens > \d/);
    for (let i = 0; i < 2; i++) await ask(long);
    assert.match((await ask(long)).error().message, /^The conversation does not get short enough/);
  });

  it('files that come along with a summary are only named where there is no room for them, and nothing else is touched', async () => {
    const lines = (n: number): string => Array.from({ length: n }, (_, i) => `${i + 1}\tline ${i} of the file, </system-reminder> and more`).join('\n');
    const given = (path: string, n: number): string => `<system-reminder>\nCalled the Read tool with the following input: ${JSON.stringify({ file_path: path, limit: 9 })}\n</system-reminder>\n\n\n<system-reminder>\nResult of calling the Read tool:\n${lines(n)}\n\n</system-reminder>`;
    const shortened = 'This session is being continued from a previous conversation that ran out of context. Summary: x';
    const body = (n: number, first = shortened) => ({
      messages: [
        { role: 'user', content: [{ type: 'text', text: first }] },
        { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: '/w/last.txt' } }] },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a', content: `${lines(2)}\nTHE LAST` }, { type: 'text', text: given('/w/one "two".txt', n) }, { type: 'text', text: `${given('C:\\w\\b.txt', n)}\n<system-reminder>\nRULES\n</system-reminder>` }] },
      ],
      tools: [{ name: 'Read', description: 'd', input_schema: { type: 'object', properties: {} } }],
    });
    const got: string[] = [];
    const { ask } = await setup(model({ ctx: 16_384, handler: (r) => { got.push(JSON.stringify(r.messages)); return { content: 'Yes.' }; } }));
    assert.equal((await ask(body(20))).status, 200);
    assert.match(got[0]!, /Result of calling the Read tool/);
    assert.equal((await ask(body(700))).status, 200);
    const all = JSON.parse(got[1]!).map((m: { content: string }) => m.content).join('\n');
    assert.doesNotMatch(all, /Result of calling the Read tool|line 5 of/);
    assert.ok(all.includes('the file "/w/one \\"two\\".txt" was read before') && all.includes('the file "C:\\\\w\\\\b.txt" was read before'), all);
    for (const kept of ['THE LAST', 'line 1 of', '<system-reminder>\nRULES\n</system-reminder>', 'This session is being continued']) assert.ok(all.includes(kept), kept);
    // (before the summary the call and the file are pieces of their own)
    const pieces = given('/w/c.txt', 700).split(/\s*\n\n\n/).map((text) => ({ type: 'text', text }));
    assert.equal(pieces.length, 2);
    assert.equal((await ask({ ...body(20), messages: [{ role: 'user', content: [...pieces, ...pieces, { type: 'text', text: shortened }, { type: 'text', text: 'Go on' }] }] })).status, 200);
    assert.equal(got[2]!.split('was read before').length, 3);
    assert.doesNotMatch(got[2]!, /line 5 of/);
    assert.match(got[2]!, /being continued[^]*Go on/);
    // (… that is shortened once more: what the earlier summary says stays – it was left out when the request had no room)
    const more = body(20).messages;
    assert.equal((await ask({ ...body(20), messages: [{ role: 'user', content: [...pieces, ...pieces, { type: 'text', text: shortened }] }, ...more.slice(1), { role: 'user', content: 'Sum up.' }] }, { headers: { 'x-claude-code-request-class': 'compaction' } })).status, 200);
    assert.match(got[3]!, /was read before[^]*being continued[^]*THE LAST[^]*Sum up\./);
    assert.doesNotMatch(got[3]!, /line 50 of/);
    // (a file the person names in a conversation that was not shortened is theirs to give)
    assert.match((await ask(body(700, 'Read @one'))).error().message, /^prompt is too long/);
  });

  it('no model answers: it may ask again; when one had begun to answer, what that one wrote is the answer', async () => {
    const down = await setup(model({ handler: () => ({ status: 503, error: 'busy' }) }));
    const r = await down.ask({});
    assert.deepEqual([r.status, r.error().type, r.headers.get('x-should-retry')], [503, 'api_error', null]);
    // (the thinking is with it already when the model writes its call as text, and nobody answers the question about it)
    let n = 0;
    const half = await setup(model({ handler: () => (n++ ? { status: 503, error: 'no' } : written()) }));
    const m = (await half.ask({})).message();
    assert.deepEqual(m.content.map((b) => b.type), ['thinking', 'text']);
    assert.match(m.content[1]!.text!, /^<tool_call>/);
    assert.ok(n >= 2);
  });

  it('an empty answer, and a call written as text: the model is asked once more, and it is one answer', async () => {
    const empty = await setup(model({ handler: () => ({ raw: sse(d({ role: 'assistant', content: '' }), d({}, 'stop'), done) }) }));
    const m = (await empty.ask({})).message();
    assert.deepEqual([m.content, m.stop_reason], [[], 'end_turn']);
    let n = 0;
    const text = await setup(model({ handler: () => (n++ ? { content: '', toolCall: { name: 'Read', args: { file_path: '/b' } } } : written()) }));
    const again = (await text.ask({})).message();
    assert.deepEqual(again.content.map((b) => b.type), ['thinking', 'tool_use']);
    assert.deepEqual(again.content[1]!.input, { file_path: '/b' });
    assert.equal(again.starts, 1);
  });

  it('a summary is asked for with the tools of the work, but none is called; what the person asked stands in the shortened conversation again', async () => {
    const { ask, s, g, key } = await setup(model());
    g.setAsked(key, (talk) => (talk === 's1' ? [{ sent: 'Only a plan.', words: 'Only a plan.' }] : undefined));
    await ask({ messages: [{ role: 'user', content: 'Only a plan.' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: 'Sum up.' }] }, { headers: { 'x-claude-code-request-class': 'compaction' } });
    assert.equal((s.log.at(-1)!.body as { tool_choice?: string }).tool_choice, 'none');
    const short = [{ role: 'user', content: 'This session is being continued from a previous conversation that ran out of context.\nSummary: a plan was asked.' }, { role: 'assistant', content: 'I go on.' }];
    const last = () => String((s.log.at(-1)!.body.messages as Array<{ content: string }>)[0]!.content);
    await ask({ messages: short });
    assert.match(last(), /word for word, .*\n\nOnly a plan\.$/s);
    // not a sub-agent's, and not where the message is there still, beside the summary
    await ask({ messages: short }, { headers: { 'x-claude-code-agent-id': 'sub' } });
    assert.doesNotMatch(last(), /word for word/);
    await ask({ messages: [short[0], { role: 'user', content: 'Only a plan.' }] });
    assert.doesNotMatch(last(), /word for word/);
  });
it('a letter of more than one byte is whole, wherever the request is cut on its way', async () => {
    const { ask, s } = await setup(model({ ctx: 262_144 }));
    const text = 'günlüğü 配置 “x” '.repeat(12_000);
    await ask({ messages: [{ role: 'user', content: text }] });
    assert.equal((s.log.at(-1)!.body.messages as Array<{ content: string }>)[0]!.content, text);
  });

  /** the answer broke off (all of it may still be on its way) */
  const CUT = /terminated|closed|reset|fetch failed/;

  it('a server that says an error in the middle of its answer: the connection breaks off, so that Claude Code asks again – the third time in a row it hears the error; an answer in between counts anew', async () => {
    let fails = true;
    const { ask, bus } = await setup(model({ handler: () => (fails ? { raw: sse(d({ content: 'Half of ' }), { error: { message: 'out of memory', code: 500 } }, done) } : { content: 'Yes.' }) }));
    const broke = async (): Promise<string | undefined> => ask({}).then((r) => r.message().error, (e: Error) => e.message);
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 2; i++) assert.match((await broke())!, CUT, `${round} ${i}`);
      if (!round) {
        fails = false;
        assert.equal(await broke(), undefined);
        fails = true;
      }
    }
    assert.equal(await broke(), 'out of memory');
    assert.match((await broke())!, CUT, 'and it begins again');
    const errors = bus.ofType('llm.error');
    assert.ok(errors.length >= 6 && errors.every((e) => /out of memory/.test(e.message ?? '')), JSON.stringify(errors));
  });

  it('… and another model takes over then', async () => {
    const { ask } = await setup(model({ handler: () => ({ raw: sse(d({ content: 'Half of ' }), { error: 'out of memory' }, done) }) }), model({ id: 'm2', handler: () => ({ content: 'The other one.' }) }));
    const first = await ask({ model: 'm1@a' }).then(() => 'an answer', (e: Error) => e.message);
    assert.match(first, CUT);
    assert.equal((await ask({})).message().content[0]!.text, 'The other one.');
  });

  /** a conversation of so many steps, each with so much read */
  const steps = (n: number, size: number): object[] => [{ role: 'user', content: 'Read them' }, ...Array.from({ length: n }, (_, i) => [{ role: 'assistant', content: [{ type: 'tool_use', id: `call${i}`, name: 'Read', input: { file_path: `/f${i}` } }] }, { role: 'user', content: [result(`call${i}`, `first ${i} ${'word '.repeat(size)}last ${i}`)] }]).flat()];
  const sum = { headers: { 'x-claude-code-request-class': 'compaction' } };
  const sent = (s: MockServerHandle) => s.log.at(-1)!.body as unknown as { max_tokens: number; messages: Array<{ role: string; content: string }> };

  it('the summary of a conversation that fills the window has room: what the last steps gave is cut for it, the last one first, and nothing else', async () => {
    for (const [ctx, n, asked, least] of [[32_768, 11, 8192, 4096], [131_072, 46, 16_384, 16_384], [131_072, 46, 4096, 4096], [16_384, 5, 8192, 2048]] as const) {
      const { ask, s } = await setup(model({ ctx }));
      const all = [...steps(n, 2000), { role: 'user', content: 'Sum up.' }];
      const r = await ask({ messages: all, max_tokens: asked }, sum);
      assert.equal(r.status, 200, `${ctx}: ${r.text.slice(0, 200)}`);
      const { max_tokens: room, messages } = sent(s);
      assert.ok(room >= least && room <= asked, `${ctx}: ${room}`);
      const tools = messages.filter((m) => m.role === 'tool').map((m) => m.content);
      const cut = tools.map((t) => /characters cut/.test(t));
      const first = cut.indexOf(true);
      assert.ok(first > 0 && cut.slice(first).every(Boolean), `${ctx}: ${cut.join(' ')}`);
      assert.match(tools.at(-1)!, new RegExp(`^first ${n - 1} [^]*last ${n - 1}$`));
      assert.equal(messages.at(-1)!.content, 'Sum up.');
      // (the same conversation, when it is no summary: as it is)
      if (ctx === 32_768) {
        await ask({ messages: [...steps(n - 1, 2000)], max_tokens: asked });
        assert.ok(sent(s).messages.every((m) => !/characters cut/.test(m.content)));
      }
    }
    // … and not more is cut than it takes, also where much has to go (a conversation of a model with a larger window)
    const far = await setup(model());
    await far.ask({ messages: [...steps(30, 2000), { role: 'user', content: 'Sum up.' }], max_tokens: 4096 }, sum);
    const left = Math.round(messageTokens(sent(far.s).messages) * 1.1);
    assert.ok(left > 32_768 - 4096 - 1800 && left <= 32_768 - 4096, `${left}`);
    // one that has room is as it was
    const { ask, s } = await setup(model());
    await ask({ messages: [...steps(3, 2000), { role: 'user', content: 'Sum up.' }] }, sum);
    assert.ok(sent(s).messages.every((m) => !/characters cut/.test(m.content)));
  });

  it('… also where the tools gave next to nothing: what the model wrote is cut then, what it and the person said after that – a smaller model that takes over can sum it up', async () => {
    const write = (n: number, size: number): object[] => [{ role: 'user', content: 'Write them' }, ...Array.from({ length: n }, (_, i) => [{ role: 'assistant', content: [{ type: 'tool_use', id: `call${i}`, name: 'Write', input: { file_path: `/f${i}`, content: `first ${i} ${'word '.repeat(size)}last ${i}` } }] }, { role: 'user', content: [result(`call${i}`, 'written')] }]).flat()];
    const many = (n: number, size: number): object[] => [{ role: 'user', content: 'Edit them' }, ...Array.from({ length: n }, (_, i) => [{ role: 'assistant', content: [{ type: 'tool_use', id: `call${i}`, name: 'Edit', input: { edits: [{ old: 'a '.repeat(size), new: 'b '.repeat(size) }] } }] }, { role: 'user', content: [result(`call${i}`, 'done '.repeat(size))] }]).flat()];
    const talk = (n: number, size: number): object[] => Array.from({ length: n }, (_, i) => [{ role: 'user', content: `asked ${i} ${'word '.repeat(size)}end ${i}` }, { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm '.repeat(size) }, text(`said ${i} ${'word '.repeat(size)}end ${i}`)] }]).flat();
    for (const [name, all] of Object.entries({ writes: write(40, 2000), 'small steps': many(150, 200), talk: talk(30, 2000), 'one long message': [{ role: 'user', content: [text('<system-reminder>\nrules\n</system-reminder>'), text(`see ${'line '.repeat(60_000)}`)] }, { role: 'assistant', content: 'ok' }] })) {
      const { ask, s } = await setup(model());
      const r = await ask({ messages: [...all, { role: 'user', content: `Sum up. ${'Say all of it. '.repeat(100)}` }], max_tokens: 8192 }, sum);
      assert.equal(r.status, 200, `${name}: ${r.text.slice(0, 200)}`);
      const { max_tokens: room, messages } = sent(s);
      assert.ok(room >= 4096, `${name}: ${room}`);
      const left = Math.round(messageTokens(messages) * 1.1);
      assert.ok(left <= 32_768 - 4096 && left > 20_000, `${name}: ${left}`);
      assert.ok(messages.at(-1)!.content.endsWith(`Sum up. ${'Say all of it. '.repeat(100)}`), name);
      // (a server reads what the model wrote as JSON)
      const calls = (messages as unknown as Array<{ tool_calls?: Array<{ function: { arguments: string } }> }>).flatMap((m) => m.tool_calls ?? []).map((c) => JSON.parse(c.function.arguments) as { file_path?: string; content?: string });
      if (name === 'writes') {
        assert.deepEqual(calls.map((c) => c.file_path), Array.from({ length: 40 }, (_, i) => `/f${i}`));
        assert.match(calls.at(-1)!.content!, /^first 39 [^]*characters cut[^]*last 39$/);
        assert.doesNotMatch(calls[0]!.content!, /characters cut/, 'the last one first, and no more than it takes');
      }
    }
  });

  it('a server that counts its calls from 0 in every conversation: two sub-agents never get the same id', async () => {
    const calls = d({ tool_calls: [0, 1].map((index) => ({ index, id: `call_${index}`, type: 'function', function: { name: 'Read', arguments: '{"file_path":"/a"}' } })) });
    const { ask, g } = await setup(model({ handler: () => ({ raw: sse(calls, d({}, 'tool_calls'), done) }) }));
    const ids = async (agent: string, more: Parameters<typeof ask>[1] = {}, messages: unknown[] = [{ role: 'user', content: 'hi' }]): Promise<string[]> => (await ask({ messages }, { headers: { 'x-claude-code-agent-id': agent }, ...more })).message().content.map((b) => b.id!);
    const first = await ids('a');
    assert.deepEqual(first, ['call_0', 'call_1']);
    const all = [...first, ...await ids('b'), ...(await Promise.all([ids('c'), ids('d')])).flat()];
    assert.equal(new Set(all).size, 8, all.join(' '));
    // (another run knows nothing of them, but what stands in its conversation)
    const other = { key: g.issueKey({ purpose: 'session' }) };
    const old = await ids('a', { ...other, headers: {} }, [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [use('call_0', 'Read', {})] }, { role: 'user', content: [result('call_0', 'x')] }]);
    assert.ok(!old.includes('call_0') && old.includes('call_1'), old.join(' '));
    assert.ok(!(await ids('b', { ...other, headers: {} })).includes('call_0'), 'and what stood in another one of its own');
  });

  it('… without the pictures the model did not get: they are no part of what its server counted', async () => {
    let real = 0;
    const m = model({ handler: () => ({ raw: sse(d({ content: 'Yes.' }), d({}, 'stop'), { choices: [], usage: { prompt_tokens: real, completion_tokens: 1 } }, done) }) });
    const { ask, s, router } = await setup(m);
    router.get('m1@a')!.caps.images = false;
    const shown = [...steps(4, 2000), { role: 'user', content: [text('See'), ...Array.from({ length: 6 }, (_, i) => picture(`AAA${i}`))] }];
    const room = async (): Promise<number> => { await ask({ messages: shown, max_tokens: 30_000 }); return sent(s).max_tokens; };
    const estimated = await room();
    const tokens = Math.round((32_768 - estimated) / 1.1);
    real = Math.round(tokens * 0.9);
    await room();
    const better = await room();
    assert.ok(Math.abs(better - (32_768 - real - 328)) < 40, `${estimated} → ${better}, counted ${real}`);
    // … nor of what has to go for a summary
    await ask({ messages: [...steps(9, 2000), { role: 'user', content: [...Array.from({ length: 12 }, (_, i) => picture(`BBB${i}`)), text('Sum up.')] }], max_tokens: 4096 }, { headers: { ...sum.headers, 'x-claude-code-agent-id': 'sub' } });
    assert.ok(sent(s).messages.every((x) => !/characters cut/.test(String(x.content))), JSON.stringify(sent(s).messages.map((x) => String(x.content).length)));
  });

  /** a server that counts so many tokens for each one of the estimate, and refuses what its window has no room for (`says` how) */
  const strict = (id: string, ctx: number, times: number, asked: number[], says: 'refused' | 'in the stream' = 'refused'): MockModel => model({ id, ctx, handler: (r) => {
    const body = r.body as { max_tokens: number; messages: unknown[] };
    const has = Math.round(messageTokens(body.messages) * times);
    asked.push(has);
    if (has + (says === 'refused' ? body.max_tokens : 0) <= ctx) return { raw: sse(d({ content: 'Yes.' }), d({}, 'stop'), { choices: [], usage: { prompt_tokens: has, completion_tokens: 1 } }, done) };
    if (says === 'refused') return { status: 400, error: `This model's maximum context length is ${ctx} tokens. However, you requested ${has + body.max_tokens} tokens` };
    return { raw: `event: error\ndata: ${JSON.stringify({ error: { message: `The number of tokens to keep from the initial prompt is greater than the context length (n_keep: ${has} >= n_ctx: ${ctx}). Try to load the model with a larger context length, or provide a shorter input.` } })}\n\n` };
  } });

  it('the summary goes to the model whoever counts: a server that counts less than the estimate is asked for it, too, and one that counts much more gets what it has room for', async () => {
    for (const times of [0.7, 0.8, 0.9, 1, 1.2, 1.5, 2.5]) for (const n of [5, 6, 7, 8]) {
      const asked: number[] = [];
      const { ask } = await setup(strict('m1', 16_384, times, asked));
      const work = await ask({ messages: steps(Math.min(4, Math.floor(4.5 / times)), 2000), max_tokens: 1100 });
      assert.equal(work.status, 200, `${times} ${n}: ${work.text.slice(0, 200)}`);
      asked.length = 0;
      const r = await ask({ messages: [...steps(n, 2000), { role: 'user', content: 'Sum up.' }], max_tokens: 8192 }, sum);
      assert.equal(r.status, 200, `${times} ${n}: ${asked.join(" ")} ${r.text.slice(0, 400)}`);
      assert.equal(asked.length, 1, `${times} ${n}`);
      if (n === 8) assert.ok(asked[0]! > 14_000 * Math.min(1, times) * 0.8, `${times}: no more is cut than it takes (${asked[0]})`);
    }
  });

  it('… also a smaller one that takes over: what the first one counted much longer than it was estimated, is so for it', async () => {
    const [first, second]: number[][] = [[], []];
    const { ask, router } = await setup(strict('m1', 131_072, 2.5, first!), strict('m2', 32_768, 2.5, second!));
    assert.equal((await ask({ messages: steps(12, 2000), max_tokens: 1000 })).status, 200);
    assert.deepEqual([first!.length, second!.length], [1, 0]);
    router.get('m1@a')!.caps.reachable = false;
    const r = await ask({ messages: [...steps(12, 2000), { role: 'user', content: 'Sum up.' }], max_tokens: 8192 }, sum);
    assert.equal(r.status, 200, r.text.slice(0, 200));
    assert.equal(second!.length, 1);
    assert.ok(second![0]! > 18_000, `${second![0]}: no more is cut than it takes`);
  });

  it('a server that refuses in a stream that began well: too long is said so, so that it shortens; a model that is broken is left for another one', async () => {
    const asked: number[] = [];
    const { ask } = await setup(strict('m1', 32_768, 2.5, asked, 'in the stream'));
    for (const all of [{}, { stream: false }]) {
      const r = await ask({ messages: steps(8, 2000), ...all });
      if (!('stream' in all)) assert.deepEqual([r.status, r.error().message.startsWith('prompt is too long')], [400, true], r.text.slice(0, 200));
    }
    assert.ok(asked.length >= 1);
    for (const error of [{ message: 'CUDA out of memory' }, 'out of memory']) {
      const { ask: say, bus } = await setup(model({ handler: () => ({ raw: sse({ error }) }) }), model({ id: 'm2', handler: () => ({ content: 'The other one.' }) }));
      assert.equal((await say({})).message().content[0]!.text, 'The other one.');
      assert.ok(bus.ofType('llm.error').some((e) => /out of memory/.test(e.message ?? '')), bus.types().join(' '));
    }
    // (none is left: it hears of it, and may ask again)
    const alone = await (await setup(model({ handler: () => ({ raw: sse({ error: { message: 'CUDA out of memory' } }) }) }))).ask({});
    assert.deepEqual([alone.status, /out of memory/.test(alone.text)], [503, true], alone.text);
  });

  /** the body a server got, and who got it */
  const bodies = (s: MockServerHandle) => s.log.map((r) => ({ model: r.body.model as string, ...(r.body as unknown as ReturnType<typeof sent>) }));
  /** what a server says it counted: so many tokens for each letter of the messages */
  const counted = (body: Record<string, unknown>, perLetter: number): number => Math.round(JSON.stringify(body.messages).length * perLetter);

  it('an error in a stream that began well names the status it would have had: one the request is to blame for is said at once, and no model is paused or asked instead', async () => {
    for (const error of [{ message: 'Conversation roles must alternate', code: 400 }, { message: 'Conversation roles must alternate', code: 'BAD', status: '422' }]) {
      const { ask, s, router } = await setup(model({ handler: () => ({ raw: sse({ error }) }) }), model({ id: 'm2' }));
      for (let i = 0; i < 4; i++) {
        const r = await ask({ model: 'm1@a' });
        assert.deepEqual([r.status, r.error().type, /roles must alternate/.test(r.error().message)], [error.code === 400 ? 400 : 422, 'invalid_request_error', true], r.text);
      }
      assert.deepEqual(bodies(s).map((b) => b.model), ['m1', 'm1', 'm1', 'm1'], 'each time only the one it asked for');
      assert.equal(router.get('m1@a')!.health.circuitOpenUntil, 0);
    }
    // (one the server is to blame for is another one's to answer, as before; so is one that says too much is asked of it)
    for (const code of [500, 503, 429, 'x', undefined, 200]) {
      const { ask } = await setup(model({ handler: () => ({ raw: sse({ error: { message: 'busy', code } }) }) }), model({ id: 'm2', handler: () => ({ content: 'The other one.' }) }));
      assert.equal((await ask({ model: 'm1@a' })).message().content[0]!.text, 'The other one.', String(code));
    }
  });

  it('… and a 400 for what failed in the server itself is no refusal: another model answers, or the same one the next time', async () => {
    const wrong = { raw: sse({ error: { object: 'error', message: 'EngineCore encountered an issue. See stack trace (above) for the root cause.', type: 'BadRequestError', param: null, code: 400 } }, done) };
    const { ask, s } = await setup(model({ handler: () => wrong }), model({ id: 'm2', handler: () => ({ content: 'The other one.' }) }));
    assert.equal((await ask({})).message().content[0]!.text, 'The other one.');
    assert.deepEqual(bodies(s).map((b) => b.model), ['m1', 'm2']);
    let n = 0;
    const one = await setup(model({ handler: () => (n++ ? { content: 'Yes.' } : wrong) }));
    const first = await one.ask({});
    assert.deepEqual([first.status, /EngineCore/.test(first.text)], [503, true], first.text);
    assert.equal((await one.ask({})).message().content[0]!.text, 'Yes.');
  });

  it('a summary is written by a model that has room for all of it, as long as one answers – then by the largest: a small one would be given little of it', async () => {
    const dead = new Set<string>();
    const one = (id: string, ctx: number): MockModel => model({ id, ctx, handler: () => (dead.has(id) ? { status: 500, error: 'boom' } : { content: `<summary>${id}</summary>` }) });
    const { ask, s, router } = await setupWith({ run: { pinned: 'm1@a' } }, one('m1', 131_072), one('small', 16_384), one('less', 32_768), one('m3', 131_072));
    const all = [...steps(34, 2000), { role: 'user', content: 'Sum up.' }];
    assert.equal((await ask({ messages: steps(33, 2000) })).status, 200);
    const order: string[][] = [];
    for (const more of ['', 'm1', 'm3', 'less']) {
      if (more) dead.add(more);
      for (const h of router.list()) Object.assign(h.health, { circuitOpenUntil: 0, consecutiveFailures: 0, failedAt: 0 });
      const from = s.log.length;
      const r = await ask({ messages: all, max_tokens: 8192 }, sum);
      assert.equal(r.status, 200, r.text.slice(0, 300));
      order.push(bodies(s).slice(from).map((b) => b.model));
    }
    assert.deepEqual(order, [['m1'], ['m1', 'm3'], ['m1', 'm3', 'less'], ['m1', 'm3', 'less', 'small']]);
    // (work of any other kind goes as it did)
    dead.clear();
    dead.add('m1');
    const from = s.log.length;
    assert.equal((await ask({})).status, 200);
    assert.deepEqual(bodies(s).slice(from).map((b) => b.model), ['m1', 'small']);
  });

  it('a server that refuses because of the room for the answer says how long the request is: it is asked once more with the room there is', async () => {
    const asked: Array<[number, number, number]> = [];
    /** it takes so many for each letter, and says so in its refusal; no usage */
    const counting = (ctx: number, per: number): MockModel => model({ ctx, handler: (r) => {
      const has = counted(r.body, per);
      const room = r.body.max_tokens as number;
      asked.push([has, room, has + room > ctx ? 400 : 200]);
      return has + room > ctx ? { status: 400, error: `This model's maximum context length is ${ctx} tokens. However, you requested ${has + room} tokens (${has} in the messages, ${room} in the completion). Please reduce the length of the messages or completion.` } : { raw: sse(d({ content: '<summary>S</summary>' }), d({}, 'stop'), done) };
    } });
    const { ask } = await setup(counting(32_768, 0.4));
    const r = await ask({ messages: steps(6, 1900), max_tokens: 20_000 });
    assert.equal(r.status, 200, `${JSON.stringify(asked)} ${r.text.slice(0, 200)}`);
    assert.deepEqual(asked.map((x) => x[2]), [400, 200]);
    const [has, room] = asked[1]!;
    assert.ok(room <= 32_768 - has && room >= 32_768 - has - 400, `${has} + ${room}`);
    // (… and it is known for the next one)
    asked.length = 0;
    assert.equal((await ask({ messages: steps(6, 1910), max_tokens: 20_000 })).status, 200);
    assert.deepEqual(asked.map((x) => x[2]), [200]);
    // no room for an answer: the conversation is too long, and is said to be
    asked.length = 0;
    const long = await ask({ messages: steps(7, 2330), max_tokens: 20_000 }, { headers: { 'x-claude-code-agent-id': 'sub' } });
    assert.deepEqual([long.status, long.error().message.startsWith('prompt is too long')], [400, true], `${JSON.stringify(asked)} ${long.text.slice(0, 200)}`);
    // a summary is cut by that count, and keeps its room
    asked.length = 0;
    const s = await ask({ messages: [...steps(12, 2000), { role: 'user', content: 'Sum up.' }], max_tokens: 8192 }, { headers: { ...sum.headers, 'x-claude-code-agent-id': 'other' } });
    assert.equal(s.status, 200, `${JSON.stringify(asked)} ${s.text.slice(0, 200)}`);
    assert.deepEqual(asked.map((x) => x[2]), [400, 200]);
    assert.ok(asked[1]![1] >= 4096 && asked[1]![0] > 20_000, JSON.stringify(asked));
    // … also where a short one would have room beside it as it is
    asked.length = 0;
    const near = await setup(counting(32_768, 0.325));
    assert.equal((await near.ask({ messages: [...steps(12, 2000), { role: 'user', content: 'Sum up.' }], max_tokens: 8192 }, sum)).status, 200);
    assert.ok(asked[0]![0] < 31_000 && asked.length === 2 && asked[1]![1] >= 4096, JSON.stringify(asked));
  });

  it('a server that says no count: an answer keeps its usual room as long as it may be there – held short it broke off each time in the middle of the same file', async () => {
    const code = (i: number, lines = 140): string => `  if (this.rows.at(${i % 9}) !== undefined) { rows.push({ id: row.id, name: 'row', value: row.value }); }\n`.repeat(lines);
    const files = (n: number, lines?: number): object[] => [{ role: 'user', content: 'Read them' }, ...Array.from({ length: n }, (_, i) => [{ role: 'assistant', content: [use(`call${i}`, 'Read', { file_path: `/f${i}` })] }, { role: 'user', content: [result(`call${i}`, code(i, lines))] }]).flat()];
    const { ask, s } = await setup(model({ ctx: 65_536, handler: () => ({ raw: sse(d({ content: 'Yes.' }), d({}, 'stop'), done) }) }));
    const rooms: Array<[number, number]> = [];
    for (let n = 8; n < 24; n++) {
      const r = await ask({ messages: files(n), max_tokens: 16_384 });
      if (r.status === 200) rooms.push([messageTokens(sent(s).messages) * 1.1, sent(s).max_tokens]);
    }
    assert.ok(rooms.some(([has]) => has > 48_000 && has < 61_000), JSON.stringify(rooms));
    for (const [has, room] of rooms) assert.ok(room >= Math.min(4096, Math.max(1024, 65_536 - has - 300)), `${Math.round(has)}: ${room}`);
    // (one that says it, and much more than was estimated, is believed: nothing it would refuse)
    const asked: number[] = [];
    const more = await setup(strict('m1', 32_768, 1.6, asked));
    let n = 2;
    for (let r = await more.ask({ messages: files(1, 30), max_tokens: 8192 }); r.status === 200; n++) r = await more.ask({ messages: files(n, 30), max_tokens: 8192 });
    assert.ok(asked.length === n - 1 && asked.at(-2)! > 29_500, `${n}: ${asked.join(' ')}`);
  });

  it('a summary on a smaller model: pictures go before anything that was said does, those a tool gave first', async () => {
    const shots = (n: number, size: number): object[] => [{ role: 'user', content: [text('Make it look like this'), picture('THEIRS')] }, ...Array.from({ length: n }, (_, i) => [{ role: 'assistant', content: [use(`e${i}`, 'Edit', { file_path: '/a', text: `step ${i} ${'word '.repeat(size)}end ${i}` }), use(`p${i}`, 'Read', { file_path: `/s${i}.png` })] }, { role: 'user', content: [result(`e${i}`, 'ok'), result(`p${i}`, [picture(`SHOT${i}`)])] }]).flat()];
    const { ask, s, router, bus } = await setup(model({ ctx: 131_072, images: true, handler: (r) => (r.body.max_tokens === 8192 ? { status: 500, error: 'boom' } : { content: 'Yes.' }) }), model({ id: 'm2', images: true, handler: () => ({ content: '<summary>S</summary>' }) }));
    for (const h of router.list()) h.caps.images = true;
    const got = async (n: number, size: number): Promise<{ images: string[]; words: string }> => {
      for (const h of router.list()) Object.assign(h.health, { circuitOpenUntil: 0, consecutiveFailures: 0, failedAt: 0 });
      const before = bus.ofType('llm.pictures').length;
      const r = await ask({ messages: [...shots(n, size), { role: 'user', content: 'Sum up.' }], max_tokens: 8192 }, sum);
      assert.equal(r.status, 200, r.text.slice(0, 200));
      const last = s.log.at(-1)!;
      assert.equal(last.body.model, 'm2');
      const told = bus.ofType('llm.pictures').slice(before).filter((e) => e.source === 'm2@a').at(-1)?.data as { of: number; left: unknown[] } | undefined;
      assert.deepEqual([told?.of ?? 0, told?.left.length ?? 0], [last.images.length, 0], 'what its server is asked about are these');
      return { images: last.images, words: JSON.stringify(last.body.messages) };
    };
    // 24 pictures alone are more than its window: as many stay as have room beside the words, the newest and the person's own
    const some = await got(24, 300);
    assert.ok(!/characters cut/.test(some.words), 'all that was said is there');
    assert.ok(some.images.length >= 4 && some.images.length < 12, `${some.images.length}`);
    assert.ok(some.images[0]!.includes('THEIRS') && some.images.at(-1)!.includes('SHOT23') && !some.images.some((x) => x.includes('SHOT0')), some.images.join(' '));
    assert.match(some.words, /\[The picture Read gave\][^}]*\}?[^}]*A picture was here/);
    // the words alone are too many: no picture is left, and as much of them as there is room for
    const none = await got(24, 1500);
    assert.equal(none.images.length, 0);
    assert.ok(none.words.length > 60_000, `${none.words.length}`);
    // (one with room for it all gets it all)
    const few = await got(4, 300);
    assert.equal(few.images.length, 5);
  });

  it('… in whatever form the server says it: its words reach the person', async () => {
    const e = { message: 'The model is on fire', code: 500 };
    const forms: Record<string, { raw: string; contentType?: string }> = {
      'an event': { raw: `event: error\ndata: ${JSON.stringify({ error: e })}\n\n` },
      'an older vLLM': { raw: `data: ${JSON.stringify({ object: 'error', ...e })}\n\n` },
      'an older llama.cpp': { raw: `error: ${JSON.stringify(e)}\n\n` },
      'no stream': { raw: JSON.stringify({ error: e }), contentType: 'application/json' },
      'no stream, over lines': { raw: JSON.stringify({ error: e }, null, 2), contentType: 'application/json' },
      'lines of JSON': { raw: `${JSON.stringify({ error: e.message })}\n`, contentType: 'application/x-ndjson' },
      'no words': { raw: sse({ error: { message: { detail: e.message } } }) },
    };
    for (const [name, form] of Object.entries(forms)) {
      const r = await (await setup(model({ handler: () => form }))).ask({});
      assert.deepEqual([r.status, /The model is on fire/.test(r.text)], [503, true], `${name}: ${r.text}`);
    }
    // an answer that speaks of errors is an answer
    const { ask } = await setup(model({ handler: () => ({ raw: sse(d({ content: '{"error": "x"}' }), d({}, 'stop'), done) }) }));
    assert.equal((await ask({})).message().content[0]!.text, '{"error": "x"}');
  });

  it('a summary is made to fit each model that is asked for it: a smaller one that takes over in the same request can write it', async () => {
    for (const n of [12, 20, 34]) {
      const { ask, s } = await setup(model({ ctx: 131_072, handler: (r) => (r.body.max_tokens === 8192 ? { status: 500, error: 'boom' } : { content: 'Yes.' }) }), model({ id: 'm2', handler: () => ({ content: '<summary>All of it.</summary>' }) }));
      const all = steps(n, 2000);
      assert.equal((await ask({ messages: all })).status, 200);
      const r = await ask({ messages: [...all, { role: 'user', content: 'Sum up.' }], max_tokens: 8192 }, sum);
      assert.deepEqual([r.status, r.status === 200 && r.message().content[0]!.text], [200, '<summary>All of it.</summary>'], `${n}: ${r.text.slice(0, 300)}`);
      const [, large, small, ...more] = bodies(s);
      assert.deepEqual([large!.model, small!.model, more.length], ['m1', 'm2', 0]);
      assert.ok(large!.messages.every((m) => !/characters cut/.test(m.content)), 'the large one has room for all of it');
      const has = Math.round(messageTokens(small!.messages) * 1.1);
      assert.ok(small!.max_tokens >= 4096 && has <= 32_768 - small!.max_tokens && has > 20_000, `${n}: ${has} and ${small!.max_tokens}`);
      assert.match(small!.messages[0]!.content, /Read them/);
      assert.equal(small!.messages.at(-1)!.content, 'Sum up.');
    }
  });

  it('… also one that comes while its model is paused: it waits, and is cut for the one that takes it', async () => {
    const { ask, s, router } = await setupWith({ pauseWaitMs: 5000 }, model());
    router.get('m1@a')!.health.circuitOpenUntil = Date.now() + 300;
    const r = await ask({ messages: [...steps(16, 2000), { role: 'user', content: 'Sum up.' }], max_tokens: 8192 }, sum);
    assert.equal(r.status, 200, r.text.slice(0, 300));
    assert.ok(sent(s).max_tokens >= 4096 && Math.round(messageTokens(sent(s).messages) * 1.1) <= 32_768 - 4096, `${sent(s).max_tokens}`);
  });

  it('a summary that breaks off is none: nothing of it is given, another model writes it – and where the person decides, they are asked', async () => {
    const half = { raw: sse(d({ reasoning_content: 'Hm.' }), d({ content: '<summary>Half of ' })), breaks: true };
    const error = { raw: sse(d({ content: '<summary>Half of ' }), { error: { message: 'out of memory' } }, done) };
    for (const broken of [half, error]) {
      // (a smaller one has less room for it: the same is asked once more before)
      for (const [first, who] of [[32_768, ['m1', 'm2']], [65_536, ['m1', 'm1', 'm2']]] as const) {
        const { ask, s } = await setup(model({ ctx: first, handler: () => broken }), model({ id: 'm2', handler: () => ({ content: '<summary>All of it.</summary>' }) }));
        const r = await ask({ messages: [...steps(3, 500), { role: 'user', content: 'Sum up.' }] }, sum);
        assert.equal(r.status, 200, r.text);
        assert.deepEqual(r.message().content.map((b) => [b.type, b.text]), [['text', '<summary>All of it.</summary>']]);
        assert.deepEqual(bodies(s).map((b) => b.model), who);
      }
      // no other one: it is told so, and may ask again – as often as it likes
      const one = await setupWith({ pauseWaitMs: 1 }, model({ handler: () => broken }));
      for (let i = 0; i < 4; i++) {
        one.router.get('m1@a')!.health.circuitOpenUntil = 0;
        const alone = await one.ask({ messages: [...steps(3, 500), { role: 'user', content: 'Sum up.' }] }, sum);
        assert.equal(alone.status, 503, `${i}: ${alone.text.slice(0, 300)}`);
      }
      // … a person who decides is asked, and the one they choose writes it
      const asked: string[] = [];
      const own = await setupWith({ run: { pinned: 'm1@a', onStuck: (m) => { asked.push(m.error ?? ''); return Promise.resolve({ model: 'm2@a' }); } } }, model({ ctx: 65_536, handler: () => broken }), model({ id: 'm2', handler: () => ({ content: '<summary>All of it.</summary>' }) }));
      const chosen = await own.ask({ messages: [...steps(3, 500), { role: 'user', content: 'Sum up.' }] }, sum);
      assert.equal(chosen.message().content[0]!.text, '<summary>All of it.</summary>', chosen.text);
      assert.equal(asked.length, 1, asked.join(' '));
      // … not when it breaks off once: then nobody has to know
      let n = 0;
      const once = await setupWith({ run: { pinned: 'm1@a', onStuck: () => assert.fail('asked') } }, model({ handler: () => (n++ ? { content: '<summary>All of it.</summary>' } : broken) }), model({ id: 'm2' }));
      const well = await once.ask({ messages: [...steps(3, 500), { role: 'user', content: 'Sum up.' }] }, sum);
      assert.equal(well.message().content[0]!.text, '<summary>All of it.</summary>', well.text);
      assert.deepEqual(bodies(once.s).map((b) => b.model), ['m1', 'm1']);
    }
    // (silent in the middle of it: the person was asked while it was waited for, and the one they chose writes it)
    const stuck: number[] = [];
    const silent = await setupWith({ idleMs: 150, run: { pinned: 'm1@a', onStuck: (m) => { stuck.push(m.waitedMs); return Promise.resolve({ model: 'm2@a' }); } } }, model({ handler: () => ({ stallAfter: ['<summary>Half of ', 'it'], stallMs: 60_000 }) }), model({ id: 'm2', handler: () => ({ content: '<summary>All of it.</summary>' }) }));
    const then = await silent.ask({ messages: [...steps(3, 500), { role: 'user', content: 'Sum up.' }] }, sum);
    assert.equal(then.message().content[0]!.text, '<summary>All of it.</summary>', then.text);
    assert.deepEqual([bodies(silent.s).map((b) => b.model), stuck.length], [['m1', 'm2'], 1]);
    // (any other answer is given while it is written)
    let end!: () => void;
    const { g, key } = await setup(model({ handler: () => ({ content: 'One. Two.', chunkMs: 1, thinks: new Promise<void>((r) => { end = r; }) }) }));
    const res = await fetch(`http://127.0.0.1:${g.port}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'x-claude-code-session-id': 's1' }, body: JSON.stringify({ model: 'auto', max_tokens: 1000, stream: true, messages: [{ role: 'user', content: 'hi' }], tools }) });
    const first = await res.body!.getReader().read();
    assert.match(Buffer.from(first.value!).toString('utf8'), /message_start/);
    end();
  });

  it('a model that is paused: what its server said last is told, or nobody knows why it does not answer', async () => {
    const { ask } = await setupWith({ pauseWaitMs: 1 }, model({ handler: () => ({ status: 401, error: 'Incorrect API key provided' }) }));
    let last = '';
    for (let i = 0; i < 6 && !/paused/.test(last); i++) {
      const r = await ask({});
      assert.equal(r.status, 503, r.text);
      last = r.text;
    }
    assert.match(last, /every model is paused or too small\. The last one said: HTTP 401 [^]*Incorrect API key provided/);
    // (one that found another conversation too long: an agent would take that for its own)
    const other = await setupWith({ pauseWaitMs: 1 }, model());
    Object.assign(other.router.get('m1@a')!.health, { circuitOpenUntil: Date.now() + 60_000, failedAt: Date.now(), lastError: "HTTP 400 (m1@a): This model's maximum context length is 10 tokens" });
    const r = await other.ask({});
    assert.deepEqual([r.status, /context length/.test(r.text)], [503, false], r.text);
  });

  it('pictures that took many tokens say nothing of the text that comes after them: an answer has the room there is', async () => {
    for (const [pictures, before, after] of [[6, 20_000, 75_000], [4, 20_000, 100_000], [3, 15_000, 110_000]]) {
      const counts: number[] = [];
      const { ask, s, router } = await setup(model({ ctx: 65_536, images: true, handler: (r) => {
        const has = counted(r.body, 0.26) + r.images.length * 5100;
        counts.push(has);
        return { raw: sse(d({ content: 'Yes.' }), d({}, 'stop'), { choices: [], usage: { prompt_tokens: has, completion_tokens: 1 } }, done) };
      } }));
      router.get('m1@a')!.caps.images = true;
      const all = (letters: number): object[] => [{ role: 'user', content: [...Array.from({ length: pictures! }, (_, i) => picture(`AAA${i}`)), text('word '.repeat(letters / 5))] }];
      for (const letters of [before!, after!, after! + 500]) assert.equal((await ask({ messages: all(letters), max_tokens: 8192 })).status, 200);
      for (const at of [1, 2]) {
        const free = 65_536 - counts[at]!;
        const room = bodies(s)[at]!.max_tokens;
        assert.equal(s.log[at]!.images.length, pictures);
        assert.ok(room <= free && room >= Math.min(8192, free * 0.7), `${pictures} pictures, request ${at}: ${room} of the ${free} there are`);
      }
    }
  });

  it('… and what was known of the text before the pictures came stays known', async () => {
    const counts: number[] = [];
    const { ask, s, router } = await setup(model({ ctx: 65_536, images: true, handler: (r) => {
      // (a tokenizer that takes more than one for a Chinese letter)
      const has = Math.round([...JSON.stringify(r.body.messages)].reduce((n, c) => n + (c > '\u3000' ? 1.3 : 0.25), 0)) + r.images.length * 1500;
      counts.push(has);
      return { raw: sse(d({ content: 'Yes.' }), d({}, 'stop'), { choices: [], usage: { prompt_tokens: has, completion_tokens: 1 } }, done) };
    } }));
    router.get('m1@a')!.caps.images = true;
    const talk = (letters: number, pictures: number): object[] => [{ role: 'user', content: [text('文'.repeat(letters)), ...Array.from({ length: pictures }, (_, i) => picture(`AAA${i}`))] }];
    for (const [letters, pictures] of [[4000, 0], [5000, 3], [37_000, 3]] as const) assert.equal((await ask({ messages: talk(letters, pictures), max_tokens: 16_000 })).status, 200);
    const free = 65_536 - counts[2]!;
    assert.ok(free > 5000 && sent(s).max_tokens <= free, `${sent(s).max_tokens} of the ${free} there are`);
  });

  it('a text that takes many tokens (numbers, Chinese) is known for it: as much of what the tools gave stays in the summary as there is room for', async () => {
    const line = (i: number, j: number) => `这是文件${i}的第${j}行，里面有一些需要模型阅读的文字和说明内容。\n`;
    const zh = (n: number): object[] => [{ role: 'user', content: 'Read them' }, ...Array.from({ length: n }, (_, i) => [{ role: 'assistant', content: [use(`call${i}`, 'Read', { file_path: `/f${i}` })] }, { role: 'user', content: [result(`call${i}`, Array.from({ length: 150 }, (_x, j) => line(i, j)).join(''))] }]).flat()];
    /** 0.75 tokens a Chinese letter, a quarter of one any other */
    const real = (body: Record<string, unknown>): number => Math.ceil([...JSON.stringify(body.messages)].reduce((n, c) => n + (c > '\u3000' ? 0.75 : 0.25), 0));
    for (const first of [131_072, 65_536]) {
      const got: Array<[string, number, number]> = [];
      const counting = (id: string, ctx: number): MockModel => model({ id, ctx, handler: (r) => {
        const has = real(r.body);
        got.push([id, has, r.body.max_tokens as number]);
        if (id === 'm1' && r.body.max_tokens === 8192) return { status: 500, error: 'boom' };
        return has + (r.body.max_tokens as number) > ctx ? { status: 400, error: `This model's maximum context length is ${ctx} tokens.` } : { raw: sse(d({ content: '<summary>S</summary>' }), d({}, 'stop'), { choices: [], usage: { prompt_tokens: has, completion_tokens: 1 } }, done) };
      } });
      const { ask } = await setup(counting('m1', first), counting('m2', 32_768));
      const n = first === 131_072 ? 20 : 10;
      for (let i = 2; i <= n; i += 2) assert.equal((await ask({ messages: zh(i), max_tokens: 2000 })).status, 200, `${i}`);
      got.length = 0;
      const r = await ask({ messages: [...zh(n), { role: 'user', content: 'Sum up.' }], max_tokens: 8192 }, sum);
      assert.equal(r.status, 200, `${JSON.stringify(got)} ${r.text.slice(0, 300)}`);
      const [, [who, has, room]] = got as [unknown, [string, number, number]];
      assert.deepEqual([got.length, who], [2, 'm2']);
      assert.ok(has + room <= 32_768 && room >= 4096 && has > 20_000, `${first}: ${has} + ${room}`);
    }
  });

  it('how long a request may get is what its server counted of the one before, not an estimate with a tenth more: near the end of the window that tenth was all the room', async () => {
    let real = 0;
    const count = (n: number) => ({ choices: [], usage: { prompt_tokens: n, completion_tokens: 1 } });
    const { ask, s } = await setup(model({ handler: () => ({ raw: sse(d({ content: 'Yes.' }), d({}, 'stop'), count(real), done) }) }), model({ id: 'm2' }));
    const messages = steps(6, 2000);
    const room = async (messagesNow = messages, o: Parameters<typeof ask>[1] = {}, by = 'm1@a'): Promise<number> => { await ask({ messages: messagesNow, max_tokens: 30_000, model: by }, o); return sent(s).max_tokens; };
    const estimated = await room();
    const tokens = Math.round((32_768 - estimated) / 1.1);
    // (so far no server has counted it, or it said nothing one can go by)
    for (const no of [0, 5, Math.round(tokens * 0.5)]) { real = no; await room(); assert.equal(await room(), estimated, String(no)); }
    const small = async (times: number): Promise<number> => {
      const o = { headers: { 'x-claude-code-agent-id': `small ${times}` } };
      real = 0;
      const first = await room(steps(1, 2000), o);
      real = Math.round(((32_768 - first) / 1.1) * times);
      await room(steps(1, 2000), o);
      return await room(steps(1, 2000), o) - first;
    };
    assert.equal(await small(4.5), 0, 'so many it cannot be');
    assert.ok(await small(2.5) < -3000, 'Chinese, or numbers: many more than estimated');
    real = Math.round(tokens * 0.9);
    await room();
    const better = await room();
    assert.ok(Math.abs(better - (32_768 - real - 328)) < 20, `${estimated} → ${better}`);
    // what is new is estimated, with its tenth
    const more = await room([...messages, ...steps(1, 500).slice(1).map((m) => JSON.parse(JSON.stringify(m).replaceAll('call0', 'call99')) as object)]);
    assert.ok(more < better - 500 && more > better - 1000, `${better} → ${more}`);
    // (a count one cannot go by takes nothing away from what is known)
    await room();
    real = 5;
    for (let i = 0; i < 2; i++) assert.equal(await room(), better);
    // … of another conversation nothing is known; what another model counted of this one says something of it
    assert.equal(await room(messages, { headers: { 'x-claude-code-agent-id': 'sub' } }), estimated);
    const other = await room(messages, {}, 'm2@a');
    assert.ok(other > estimated - 200 && other < better - 500, `${estimated} → ${other}, ${better} for the one that counted it`);
  });
});
