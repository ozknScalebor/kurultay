import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { AcpFormRequest, AcpUpdate } from '../../src/agents/acp.js';
import { AgentRuntime, toolKind, type AgentEvent, type PermissionAnswer, type PermissionAsk, type RuntimeOptions } from '../../src/agents/driver.js';
import { childUpdate, formQuestions, OPENCODE_CAPABILITIES, opencodeStep, shortening } from '../../src/agents/opencode-acp.js';
import { ForOpencode, isShortened, summaryAsked } from '../../src/agents/opencode-answers.js';
import type { AgentSpec } from '../../src/agents/specs.js';
import { isRunning } from '../../src/util/process-tree.js';

/** OpenCode 2: what it says over ACP in ways of its own, and what it needs an answer of a model to be like. */

const step = (o: Partial<AcpUpdate>): AcpUpdate => ({ sessionUpdate: 'tool_call', ...o });

describe('what OpenCode says over ACP', () => {
  it('a step: named by its tool, with what it is about; a command\'s folder is no file of it', () => {
    assert.equal(opencodeStep(step({ name: 'read', title: 'read', rawInput: { path: 'src/a.c' } })).title, 'src/a.c');
    assert.equal(opencodeStep(step({ name: 'grep', title: 'explore: grep', rawInput: { pattern: 'main' } })).title, 'explore: main', 'a sub-agent\'s');
    assert.equal(opencodeStep(step({ name: 'read', title: 'something else', rawInput: { path: 'a' } })).title, 'something else');
    assert.equal(opencodeStep(step({ name: 'read', title: 'read', rawInput: {} })).title, 'read');
    // the name comes only when the step begins
    assert.equal(opencodeStep({ sessionUpdate: 'tool_call_update', title: 'read', rawInput: { path: 'b' } }, { tool: 'read' }).title, 'b');
    const run = opencodeStep(step({ name: 'shell', title: 'npm test', kind: 'execute', locations: [{ path: '/w/sub' }], rawInput: { command: 'npm test' } }));
    assert.deepEqual([run.title, run.locations], ['npm test', undefined]);
    const other = step({ title: 'x', locations: [{ path: '/a' }] });
    assert.equal(opencodeStep(other), other, 'nothing is known of it: as it is');
    // a tool of an MCP server that is called like a command is none
    assert.deepEqual([toolKind({ kind: 'other', name: 'shell_run', title: 'run' }), toolKind({ kind: 'other', title: 'bash' })], ['other', 'execute']);
  });

  it('the place a step is about: "~/x" is in the home, whatever OpenCode says of it, and a question about a folder outside is about that folder, too', () => {
    const home = homedir();
    const places = (u: Partial<AcpUpdate>): unknown => opencodeStep(step(u)).locations;
    assert.deepEqual(places({ name: 'write', rawInput: { path: '~/a.txt' }, locations: [{ path: '~/a.txt' }, { path: '/w/~/a.txt' }] }), [{ path: join(home, 'a.txt') }]);
    assert.deepEqual(places({ name: 'read', rawInput: { filePath: '~' }, locations: [{ path: '/w/~' }] }), [{ path: home }]);
    for (const path of ['a.txt', './~/a.txt', '~me/a.txt', '/w/a~/b']) assert.deepEqual(places({ name: 'write', rawInput: { path }, locations: [{ path }] }), [{ path }], path);
    const text = (words: string) => ({ type: 'content', content: { type: 'text', text: words } });
    const asks = (action: string, ...resources: string[]) => text(`[Kurultay] ${JSON.stringify({ action, resources })}`);
    const question = (u: Partial<AcpUpdate>): AcpUpdate => opencodeStep(step(u), undefined, true);
    const diff = { type: 'diff', path: '/w/a', newText: 'x' };
    const outside = question({ name: 'write', title: 'write', rawInput: { path: 'link/a' }, locations: [{ path: '/w/link/a' }], content: [asks('external_directory', '/elsewhere/*', '/*'), diff] });
    assert.deepEqual([outside.locations, outside.content], [[{ path: '/w/link/a' }, { path: normalize('/elsewhere') }, { path: normalize('/') }], [diff]]);
    // what it asks about itself is in the step already, and is not shown
    const itself = question({ name: 'write', rawInput: { path: 'a' }, locations: [{ path: '/w/a' }], content: [asks('edit', '/w/a')] });
    assert.deepEqual([itself.locations, itself.content], [[{ path: '/w/a' }], undefined]);
    // the words of a tool or of a file are no question, whatever they look like; nor is one that cannot be read
    for (const words of [text('of a tool'), text('[Kurultay] {not json}'), text('[Kurultay] {"action":"external_directory"}')]) {
      const u = { name: 'write', rawInput: { path: 'a' }, locations: [{ path: '/w/a' }], content: [words] };
      for (const s of [question(u), opencodeStep(step(u))]) assert.deepEqual([s.locations, s.content], [[{ path: '/w/a' }], [words]]);
    }
    const looks = opencodeStep(step({ name: 'read', rawInput: { path: 'a' }, locations: [{ path: '/w/a' }], content: [asks('external_directory', '/elsewhere/*')] }));
    assert.deepEqual([looks.locations, looks.content], [[{ path: '/w/a' }], [asks('external_directory', '/elsewhere/*')]]);
  });

  it('a sub-agent\'s update names the session it works for and its own; anything else is not one', () => {
    const update = step({ title: 'x' });
    assert.deepEqual(childUpdate('opencode/session/child_update', { rootSessionId: 'a', childSessionId: 'c', type: 'update', update }), { own: 'a', child: 'c', update });
    assert.deepEqual(childUpdate('opencode/session/child_update', { rootSessionId: 'a', childSessionId: 'c', type: 'started' })?.update, { sessionUpdate: 'session_info_update' });
    for (const [m, p] of [['x', { rootSessionId: 'a', childSessionId: 'c' }], ['opencode/session/child_update', { rootSessionId: 'a' }], ['opencode/session/child_update', undefined]] as const) assert.equal(childUpdate(m, p), undefined);
  });

  it('it shortens the conversation: said beside an update', () => {
    assert.equal(shortening({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'started' } } }), 'started');
    for (const _meta of [undefined, {}, { 'opencode/compaction': 1 }]) assert.equal(shortening({ sessionUpdate: 'session_info_update', _meta }), undefined);
  });

  it('a form of questions: one, several, yes or no, with an answer of the person\'s own', () => {
    const form = (properties: Record<string, Record<string, unknown>>, message?: string): AcpFormRequest => ({ sessionId: 's', ...(message ? { message } : {}), requestedSchema: { properties } });
    const f = formQuestions(form({
      q0: { type: 'string', title: 'Colour', description: 'Which colour?', oneOf: [{ const: 'g', title: 'Green', description: 'like grass' }, { const: 'r', title: 'Red' }] },
      q0_custom: { type: 'string', title: 'Other' },
      q1: { type: 'array', title: 'Parts', items: { anyOf: [{ const: 'a', title: 'Engine' }, { const: 'b', title: 'Tests, all' }] } },
      q2: { type: 'boolean', description: 'Go on?' },
      q3: { type: 'string', description: 'Its name?' },
    }));
    assert.deepEqual(f.questions, [
      { question: 'Which colour?', header: 'Colour', options: [{ label: 'Green', description: 'like grass' }, { label: 'Red', description: '' }] },
      { question: 'Parts', header: 'Parts', options: [{ label: 'Engine', description: '' }, { label: 'Tests, all', description: '' }], multiSelect: true },
      { question: 'Go on?', header: 'Question 3', options: [{ label: 'Yes', description: '' }, { label: 'No', description: '' }] },
      { question: 'Its name?', header: 'Question 4', options: [] },
    ]);
    assert.deepEqual(f.reply(['Green', 'Tests, all', 'No', 'radio']), { action: 'accept', content: { q0: 'g', q1: ['b'], q2: false, q3: 'radio' } });
    // words of the person's own go into the field for them, where there is one
    assert.deepEqual(f.reply(['Blue ', 'Engine', '', 'x']).content, { q0_custom: 'Blue', q1: ['a'], q3: 'x' });
    // nobody to ask, or declined: OpenCode ends the turn of an agent whose form is declined – so it is filled in without answers
    assert.deepEqual(f.reply(undefined), { action: 'accept', content: {} });
    const several = formQuestions(form({ q: { type: 'array', title: 'P', items: { anyOf: [{ const: 1, title: 'A' }, { const: 2, title: 'B' }] } } }));
    assert.deepEqual([several.reply(['A, B']).content, several.reply(['A, C']).content], [{ q: [1, 2] }, { q: [1, 'C'] }]);
    // (none of them, and no field for the person's own words: a list, as it was asked for)
    assert.deepEqual(several.reply(['neither, really']).content, { q: ['neither, really'] });
    assert.equal(formQuestions(form({ q: { type: 'string' } }, 'Say it')).questions[0].question, 'Say it');
    assert.deepEqual(formQuestions({ sessionId: 's', requestedSchema: {} }).questions, []);
  });
});

describe('what OpenCode needs an answer to be like', () => {
  const user = (content: unknown) => ({ role: 'user', content });
  it('the request for the summary of a conversation is known by its words, and a conversation that has one', () => {
    const wanted = 'You MUST summarize the conversation above into a structured summary that …';
    assert.equal(summaryAsked([user('hi'), user(wanted)]), 'first');
    assert.equal(summaryAsked([user([{ type: 'text', text: 'Update the existing checkpoint in the conversation above into one consolidated summary.' }])]), 'first');
    assert.equal(summaryAsked([user('The previous response did not fill in the required summary template. Fill it in.')]), 'again');
    // (for some models the person's last words and this are one message: words of the person before it change nothing)
    assert.equal(summaryAsked([user(`Go on.\n\n${wanted}`)]), 'first');
    assert.equal(summaryAsked([user(`${wanted}\n\nThe previous response did not fill in the required summary template.`)]), 'again');
    for (const m of [[], [user('hi')], [user(wanted), { role: 'assistant', content: 'x' }], [user(`I was told: ${wanted}`)], [{ role: 'user' }]]) assert.equal(summaryAsked(m), undefined);
    assert.equal(isShortened([{ role: 'system', content: 's' }, user('<conversation-checkpoint>\n…'), user('go on')]), true);
    assert.equal(isShortened([user('hi'), user('<conversation-checkpoint>')]), false);
    assert.equal(isShortened([{ role: 'system', content: 's' }]), false);
  });

  /** what comes out of an answer in pieces, however they are cut */
  const through = (events: unknown[], summary?: 'first' | 'again', done = true): Array<Record<string, any>> => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const all = Buffer.from(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : ''));
    const outs = [1, 7, 64, all.length].map((size) => {
      const f = new ForOpencode(summary);
      const out: Uint8Array[] = [];
      for (let i = 0; i < all.length; i += size) out.push(f.feed(all.subarray(i, i + size)));
      out.push(f.end());
      return Buffer.concat(out).toString('utf8');
    });
    for (const o of outs) assert.equal(o.replace(/\n+/g, '\n'), outs[0].replace(/\n+/g, '\n'), 'the same however it is cut');
    assert.equal(outs[0].includes('data: [DONE]'), done);
    return outs[0].split('\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
  };
  const chunk = (delta: unknown, finish_reason: string | null = null) => ({ choices: [{ index: 0, delta, finish_reason }] });
  const call = (index: number, id: string | null | undefined, args = '') => chunk({ tool_calls: [{ index, ...(id === undefined ? {} : { id }), function: { arguments: args } }] });

  it('calls with the same id get one of their own: OpenCode ended the turn at the second', () => {
    const ids = through([call(0, 'x', '{'), call(0, undefined, '}'), call(1, 'x'), call(1, 'x', '1'), call(1, null), call(2, 'y'), call(3, 'x')]).map((c) => c.choices[0].delta.tool_calls[0].id);
    assert.deepEqual(ids, ['x', 'x', 'x-1', 'x-1', 'x-1', 'y', 'x-3']);
  });

  it('a call whose pieces have an id each, or none, is one call with one id: OpenCode ended the turn there', () => {
    const say = (id: string | null | undefined, name: string | null | undefined, args = '') => chunk({ tool_calls: [{ index: 0, ...(id === undefined ? {} : { id }), function: { ...(name === undefined ? {} : { name }), arguments: args } }] });
    const ids = (...pieces: unknown[]) => through(pieces).map((c) => c.choices[0].delta.tool_calls[0].id as string);
    assert.deepEqual(ids(say('a', 'read'), say('b', undefined, '{'), say('c', null, '}')), ['a', 'a', 'a']);
    assert.deepEqual(ids(say('a', 'read'), say('b', 'grep')), ['a', 'b'], 'every call is the first one (Ollama)');
    for (const id of ['', null, undefined]) {
      const f = new ForOpencode();
      const out = Buffer.from(f.feed(Buffer.from([say(id, 'read'), say(id, 'read', '{'), say(id, undefined, '}')].map((e) => `data: ${JSON.stringify(e)}\n\n`).join('')))).toString();
      const got = [...out.matchAll(/"id":"([^"]*)"/g)].map((m) => m[1]);
      assert.deepEqual([got.length, new Set(got).size, got[0]!.length > 10], [3, 1, true], String(id));
    }
  });

  it('a reason to end it does not know is "stop": it asked for the same answer again and again', () => {
    const end = (r: string | null) => through([chunk({ content: 'ğ' }, r)])[0].choices[0].finish_reason;
    assert.deepEqual(['stop', 'length', 'tool_calls', 'abort', null, 'eos_token', 'STOP'].map(end), ['stop', 'length', 'tool_calls', 'abort', null, 'stop', 'stop']);
  });

  it('a summary that was cut off is one as far as it goes; one without a heading gets one when it was asked for again', () => {
    const text = (o: Array<Record<string, any>>) => o.map((c) => c.choices[0].delta?.content ?? '').join(''); // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.equal(through([chunk({ content: 'a' }, 'length')], 'first')[0].choices[0].finish_reason, 'stop');
    assert.equal(text(through([chunk({ content: 'In my words.' }), chunk({}, 'stop')], 'first')), 'In my words.', 'OpenCode asks once more by itself');
    assert.equal(text(through([chunk({ content: 'In my words.' }), chunk({}, 'length')], 'again')), 'In my words.\n\n## Important Context\n- (none)');
    assert.equal(text(through([chunk({ content: '## Objective\nx' }), chunk({}, 'stop')], 'again')), '## Objective\nx');
    assert.equal(text(through([chunk({ content: 'the ## Objective of it' }), chunk({}, 'stop')], 'again')).endsWith('- (none)'), true, 'a heading stands on a line of its own');
    // a server that gives no reason, or not even an end
    assert.equal(text(through([chunk({ content: 'x' })], 'again')), 'x\n\n## Important Context\n- (none)');
    assert.equal(text(through([chunk({ content: 'x' })], 'again', false)), 'x\n\n## Important Context\n- (none)');
    // (a proxy with nothing to send)
    const f = new ForOpencode('first');
    assert.equal(Buffer.from(f.feed(Buffer.from('data: null\n\n'))).toString(), 'data: null\n\n');
    // an empty one stays empty: that is a fault of the model, not a summary
    assert.equal(text(through([chunk({ content: ' ' }), chunk({}, 'stop')], 'again')), ' ');
  });

  it('what is not for it goes through as it came', () => {
    const f = new ForOpencode();
    const raw = ': ping\n\ndata: {"choices":[{"delta":{"content":"a"}}]}\n\ndata: not json "finish_reason":"x"\n\ndata: {"usage":{},"x":"tool_calls","choices":[]}\n\ndata: {"choices"';
    assert.equal(Buffer.from(f.feed(Buffer.from(raw))).toString() + Buffer.from(f.end()).toString(), raw);
  });
});

describe('an OpenCode that works', () => {
  const FAKE = fileURLToPath(new URL('../fake-acp-agent.js', import.meta.url));
  const cwd = mkdtempSync(join(tmpdir(), 'k-oc-'));

  const start = async (t: TestContext, o: Partial<RuntimeOptions> & { answers?: PermissionAnswer[]; env?: Record<string, string>; terminals?: () => number[] } = {}) => {
    const { answers = [], env = {}, terminals, ...over } = o;
    const asked: PermissionAsk[] = [];
    const evs: Array<[string, AgentEvent]> = [];
    const done: string[] = [];
    const home = mkdtempSync(join(tmpdir(), 'k-oc-home-'));
    const spec: AgentSpec = {
      id: 'opencode', title: 'OpenCode', version: '2.0', acpMcp: true, folder: ['workdir', 'cwd'], capabilities: OPENCODE_CAPABILITIES, part: !!env.FAKE_PART, sets: /(^|[\\/])own\.json$/, bin: () => FAKE, modelValue: (m) => m, ...(terminals ? { terminals } : {}),
      prepare: (ctx) => ({ command: process.execPath, args: [FAKE], env: { ...env, ...(ctx.mark ? { KURULTAY_MARK: ctx.mark } : {}) } }),
    };
    const rt = new AgentRuntime({
      agent: 'opencode', spec, cwd, clientVersion: 'test', installDir: '', home, baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', models: [], fenceEnv: {}, permissions: 'ask-commands',
      askPermission: async (a) => { asked.push(a); return answers.shift() ?? 'reject'; }, onDone: (conversation, s) => done.push(`${conversation} ${s.title}`), ...over,
    });
    t.after(async () => { await rt.close(); rmSync(home, { recursive: true, force: true }); });
    rt.on('event', (sid, e) => evs.push([sid, e]));
    await rt.start();
    const { sessionId } = await rt.newSession(cwd);
    const said = (): string => evs.splice(0).flatMap(([, e]) => (e.type === 'text' ? [e.text] : [])).join(' ');
    return { rt, sid: sessionId, asked, evs, done, said, home, run: (things: unknown[], signal?: AbortSignal) => rt.prompt(sessionId, `script ${JSON.stringify(things)}`, signal) };
  };
  const shell = (id: string, command: string, status = 'pending'): AcpUpdate => step({ toolCallId: id, name: 'shell', title: command, kind: 'execute', status, rawInput: { command } });

  it('is told what Kurultay can do: forms, and the steps of its sub-agents', async (t) => {
    const { rt, sid, said } = await start(t);
    await rt.prompt(sid, 'told');
    assert.deepEqual(JSON.parse(said()), { fs: { readTextFile: false, writeTextFile: false }, terminal: false, elicitation: { form: {} }, _meta: { 'opencode/child-session-updates': true } });
  });

  it('a sub-agent\'s steps are the session\'s, what it says is not; each step that is done is told with the conversation it was done in, a read is not', async (t) => {
    const { sid, evs, done, run, said } = await start(t);
    const write = (id: string, status: string) => ({ sessionUpdate: 'tool_call_update', toolCallId: id, status });
    await run([
      { child: 'c1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'of the sub-agent' }, _meta: { 'opencode/child-session': { id: 'c1' } } } },
      { child: 'c1', update: { ...step({ toolCallId: 'x', name: 'write', title: 'general: write', kind: 'edit', status: 'in_progress', rawInput: { path: 'b.txt' }, locations: [{ path: join(cwd, 'b.txt') }] }) } },
      { child: 'c1', update: write('x', 'completed') },
      { child: 'c1', update: step({ toolCallId: 'r', name: 'read', title: 'read', kind: 'read', status: 'completed', rawInput: { path: 'b.txt' } }) },
      { update: shell('own', 'npm test', 'in_progress') }, { update: write('own', 'failed') },
      { update: step({ toolCallId: 'e', name: 'edit', title: 'edit', kind: 'edit', status: 'completed', rawInput: { path: 'a.txt' } }) },
      { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } },
    ]);
    const steps = evs.flatMap(([s, e]) => (e.type === 'tool' ? [`${s === sid} ${e.step.title} ${e.step.status} ${e.step.paths.map((p) => p.replace(cwd, ''))}`] : []));
    assert.deepEqual(steps.slice(0, 2), [`true general: b.txt in_progress ${join('/', 'b.txt')}`, `true general: b.txt completed ${join('/', 'b.txt')}`]);
    assert.deepEqual(done, ['c1 general: b.txt', `${sid} a.txt`]);
    assert.equal(said(), 'Done.');
  });

  it('a step asked twice – for its folder, then for itself – is one question; "always" holds for this session, and only for the same command', async (t) => {
    const { rt, asked, run, said } = await start(t, { answers: ['allow', 'always', 'reject', 'allow'] });
    const twice = (id: string, command: string) => [{ ...shell(id, command), kind: 'other', name: undefined, title: 'external_directory' }, shell(id, command)];
    await run([{ update: shell('1', 'cat ../x > y') }, ...twice('1', 'cat ../x > y').map((x) => ({ ask: [x] }))]);
    assert.deepEqual([asked.splice(0).length, said()], [1, 'chose:once chose:once']);
    // OpenCode would keep "always" for the project for ever, also for a work nobody watches
    await run([{ ask: [shell('2', 'npm publish')] }, { ask: [shell('3', 'npm publish')] }, { ask: [shell('4', 'npm publish --force')] }]);
    assert.deepEqual([asked.splice(0).map((a) => a.step.title), said()], [['npm publish', 'npm publish --force'], 'chose:always chose:once chose:reject']);
    await run([{ ask: [shell('5', 'npm publish')] }]);
    assert.equal(asked.length, 0, 'in the next turn, too');
    const other = await rt.newSession(tmpdir());
    await rt.prompt(other.sessionId, `script ${JSON.stringify([{ ask: [shell('6', 'npm publish')] }])}`);
    assert.equal(asked.length, 1, 'another session asks');
  });

  it('a question about a command says what runs, and where that is not the project\'s folder; "always" is for the command there', async (t) => {
    const { asked, run, said } = await start(t, { answers: ['always', 'always', 'reject', 'allow', 'allow'] });
    const [sub, other] = [join(cwd, 'packages', 'a'), join(cwd, 'packages', 'b')];
    const at = (id: string, workdir?: string) => ({ ask: [{ ...shell(id, 'npm run clean'), rawInput: { command: 'npm run clean', ...(workdir ? { workdir } : {}) } }] });
    const link = `${cwd}-link`;
    symlinkSync(cwd, link, 'junction');
    await run([at('1'), at('2', sub), at('3', 'packages/a/'), at('4', other), at('5'), at('6', `${cwd}/`), at('7', link)]);
    assert.deepEqual([asked.splice(0).map((a) => a.step.title), said()], [['npm run clean', `npm run clean [in ${sub}]`, `npm run clean [in ${other}]`], 'chose:always chose:always chose:once chose:reject chose:once chose:once chose:once']);
    // a tool that is called after what the model says of it: the command is what the person allows
    await run([{ ask: [step({ toolCallId: '8', name: 'monitor', title: 'Watch the build', kind: 'execute', status: 'pending', rawInput: { command: 'tail -f build.log', description: 'Watch the build' } })] }, { ask: [step({ toolCallId: '9', name: 'monitor', title: 'monitor: tail -f x.log', kind: 'execute', status: 'pending', rawInput: { command: 'tail -f x.log' } })] }]);
    assert.deepEqual(asked.map((a) => a.step.title), ['tail -f build.log (Watch the build)', 'monitor: tail -f x.log']);
  });

  it('"always" for a file outside the project holds for the next change of that file, for its folder and for itself; another file there is asked about', async (t) => {
    const { asked, run, said } = await start(t, { permissions: 'ask-all', answers: ['always', 'reject'] });
    const [dir, file] = [join(tmpdir(), 'k-elsewhere'), (n: string) => join(tmpdir(), 'k-elsewhere', n)];
    const edit = (id: string, path: string) => {
      const u = step({ toolCallId: id, name: 'write', title: 'write', kind: 'edit', status: 'pending', rawInput: { path }, locations: [{ path }] });
      const about = (action: string, what: string) => ({ ask: [{ ...u, content: [{ type: 'content', content: { type: 'text', text: `[Kurultay] ${JSON.stringify({ action, resources: [what] })}` } }] }] });
      return [{ update: u }, about('external_directory', `${dir}/*`), about('edit', path)];
    };
    await run([...edit('1', file('a')), ...edit('2', file('a')), ...edit('3', file('b')).slice(0, 2)]);
    assert.deepEqual([asked.map((a) => a.step.paths), said()], [[[file('a'), dir], [file('b'), dir]], 'chose:always chose:once chose:once chose:once chose:reject']);
  });

  it('"always" for a tool that has neither a command nor a file is for that tool, not for every other one', async (t) => {
    const { asked, run, said } = await start(t, { answers: ['always', 'reject'] });
    const tool = (id: string, name: string) => ({ ask: [step({ toolCallId: id, name, title: name, kind: 'other', status: 'pending', rawInput: { key: id } })] });
    await run([tool('1', 'tracker_read'), tool('2', 'tracker_read'), tool('3', 'tracker_delete')]);
    assert.deepEqual([asked.map((a) => a.step.title), said()], [['tracker_read', 'tracker_delete'], 'chose:always chose:once chose:reject']);
  });

  it('an edit in the project is not asked about, one of what the agent takes its settings from is', async (t) => {
    const { asked, run, said } = await start(t);
    const edit = (id: string, path: string) => ({ ask: [step({ toolCallId: id, name: 'write', title: 'write', kind: 'edit', status: 'pending', rawInput: { path }, locations: [{ path: join(cwd, path) }] })] });
    await run([edit('1', 'a.json'), edit('2', 'sub/own.json'), edit('3', '../a.json')]);
    assert.deepEqual([asked.map((a) => a.step.title), said()], [['sub/own.json', '../a.json'], 'chose:once chose:reject chose:reject']);
  });

  it('a refused step ends the turn, and the ones asked for beside it with it: that is no Stop, and what did not run is known', async (t) => {
    const { rt, sid, run } = await start(t, { answers: ['reject'] });
    const failed = (id: string) => ({ update: { sessionUpdate: 'tool_call_update', toolCallId: id, status: 'failed' } });
    const refused = [{ update: shell('ok', 'npm ci', 'in_progress') }, { update: shell('a', 'npm publish') }, { update: shell('b', 'npm run e2e', 'in_progress') }, { update: { sessionUpdate: 'tool_call_update', toolCallId: 'ok', status: 'completed' } }, { ask: [shell('a', 'npm publish')] }, failed('a'), failed('b'), { end: { stopReason: 'cancelled' } }];
    assert.equal(await run(refused), 'end_turn');
    assert.deepEqual(rt.givenUp(sid), ['npm run e2e']);
    // the person's Stop is one, and the next turn begins without the old ones
    const stop = new AbortController();
    const turn = rt.prompt(sid, 'slow', stop.signal);
    setTimeout(() => stop.abort(), 50);
    assert.equal(await turn, 'cancelled');
    assert.deepEqual(rt.givenUp(sid), []);
    assert.equal(await run([{ end: { stopReason: 'cancelled' } }]), 'cancelled', 'nothing was refused: it says why itself');
  });

  it('a question it takes back is not waited for: the turn goes on', async (t) => {
    const { run, said } = await start(t, { askPermission: () => new Promise(() => undefined) });
    assert.equal(await run([{ ask: [shell('1', 'npm publish')], gone: 100 }]), 'end_turn');
    assert.equal(said(), 'chose:cancelled');
  });

  it('its questions come as a form: asked as questions, the answers go back; where nobody is there it goes on without', async (t) => {
    const form = { message: 'Questions', toolCallId: 'q', requestedSchema: { type: 'object', properties: { q0: { type: 'string', title: 'Colour', description: 'Which?', oneOf: [{ const: 'Green', title: 'Green' }] } } } };
    const watched = await start(t, { answers: [{ optionId: 'once', answers: ['Green'] }, 'reject'] });
    await watched.run([{ form }, { form }]);
    assert.deepEqual(watched.asked.map((a) => a.questions?.[0].question), ['Which?', 'Which?']);
    assert.equal(watched.said(), 'form:{"action":"accept","content":{"q0":"Green"}} form:{"action":"accept","content":{}}');
    for (const o of [{ permissions: 'read-only' as const }, { permissions: 'auto' as const, unattendedRoot: cwd }]) {
      const alone = await start(t, o);
      await alone.run([{ form }]);
      assert.deepEqual([alone.asked.length, alone.said()], [0, 'form:{"action":"accept","content":{}}']);
    }
  });

  it('where nobody watches a command that is not told is refused – judged by its words it was allowed', async (t) => {
    const { evs, run, said } = await start(t, { permissions: 'auto', unattendedRoot: cwd });
    const execute = step({ toolCallId: 'x', name: 'execute', title: 'execute', kind: 'execute', rawInput: { code: 'await tools.shell({ command: "git push" })' } });
    // (it names the folder a command runs in as if that were a file of it)
    const run1 = { ...shell('y', 'npm test'), locations: [{ path: join(cwd, 'sub') }], rawInput: { command: 'npm test', workdir: 'sub' } };
    const out = { ...shell('z', 'npm test'), rawInput: { command: 'npm test', workdir: '/' } };
    await run([execute, run1, out].flatMap((x) => [{ update: x }, { ask: [x] }]));
    assert.deepEqual(evs.flatMap(([, e]) => (e.type === 'refused' ? [e.why.replace(/.*and the command /, '')] : []))[0], 'is not told');
    assert.equal(said(), 'chose:reject chose:once chose:reject');
  });

  it('it says that it shortens the conversation: told once, also not for a sub-agent\'s', async (t) => {
    const { evs, run } = await start(t);
    const info = (status: string) => ({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status } } });
    await run([{ child: 'c', update: info('started') }, { update: info('started') }, { update: info('completed') }]);
    assert.equal(evs.filter(([, e]) => e.type === 'shortened').length, 1);
  });

  it('a command of the person goes to Kurultay\'s part in it; /compact and a path do not', async (t) => {
    const { rt, sid, run, said } = await start(t);
    await run([{ update: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'init' }, { name: 'compact' }] } }]);
    said();
    const words: string[] = [];
    for (const m of ['/init only the build', '/compact', '/etc/hosts is wrong']) { await rt.prompt(sid, m, undefined, undefined, m); words.push(said()); }
    assert.deepEqual(words, ['echo:[Kurultay] Run the command /init only the build', 'echo:/compact', 'echo:/etc/hosts is wrong']);
    assert.deepEqual(rt.askedIn(sid)?.map((a) => a.words), ['/init only the build', '/etc/hosts is wrong'], 'to shorten the conversation asks for nothing');
  });

  it('how a turn failed, in words for the person', async (t) => {
    const { rt, sid } = await start(t);
    const fail = (errorName: string) => rt.prompt(sid, `fail ${JSON.stringify({ code: -32603, message: 'Internal error: x', data: { errorName } })}`);
    assert.equal(await fail('output-limit'), 'max_tokens');
    await assert.rejects(fail('empty-response'), /^AcpError: no answer came – the model sent an empty answer, also when it was asked again\./);
    await assert.rejects(fail('compaction.failed'), /did not write the summary OpenCode needs to go on/);
    await assert.rejects(fail('another'), /^AcpError: x$/, 'said once, without "Internal error"');
  });

  it('Kurultay\'s part in it: a conversation is open once that is there, and it is closed once its server is gone', { timeout: 30_000 }, async (t) => {
    const { rt, home } = await start(t, { env: { FAKE_PART: '700' } });
    const [mark] = readdirSync(join(home, 'run'));
    assert.ok(mark);
    const pid = Number(readFileSync(join(home, 'run', mark), 'utf8'));
    const t0 = Date.now();
    await rt.close();
    // (on Windows it ends with the agent)
    if (process.platform !== 'win32') assert.ok(Date.now() - t0 >= 600, `${Date.now() - t0} ms: its server holds the folder until then`);
    assert.equal(isRunning(pid), false);
    assert.equal(existsSync(join(home, 'run', mark)), false);
  });

  it('… and once the program that ran its commands is gone, too: that works in the project\'s folder; one of another agent stays', { timeout: 30_000 }, async (t) => {
    const program = (ms: number): number => spawn(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`], { stdio: 'ignore' }).pid!;
    const other = program(60_000);
    t.after(() => process.kill(other));
    const all = [other];
    const { rt } = await start(t, { env: { FAKE_PART: '1' }, terminals: () => [...all] });
    const own = program(900);
    all.push(own);
    const t0 = Date.now();
    await rt.close();
    assert.equal(isRunning(own), false);
    assert.ok(Date.now() - t0 < 5000);
    assert.ok(isRunning(other));
  });

  it('… and a server that does not end is ended', { timeout: 40_000, skip: process.platform === 'win32' ? 'its processes end with the agent there' : false }, async (t) => {
    const { rt, home } = await start(t, { env: { FAKE_PART: '60000' } });
    const pid = Number(readFileSync(join(home, 'run', readdirSync(join(home, 'run'))[0]!), 'utf8'));
    await rt.close();
    assert.equal(isRunning(pid), false);
  });

  it('… also of an agent that ended by itself, at once: later its number may be another program\'s', { timeout: 40_000, skip: process.platform === 'win32' ? 'its processes end with the agent there' : false }, async (t) => {
    const { rt, sid, home } = await start(t, { env: { FAKE_PART: '60000' } });
    const run = join(home, 'run');
    const pid = Number(readFileSync(join(run, readdirSync(run)[0]!), 'utf8'));
    await assert.rejects(rt.prompt(sid, 'crash'));
    while (readdirSync(run).length) await sleep(50);
    assert.equal(isRunning(pid), false);
  });

  it('… without it no conversation begins: what it starts would go on after the turn', { timeout: 30_000 }, async (t) => {
    const home = mkdtempSync(join(tmpdir(), 'k-oc-home-'));
    mkdirSync(join(home, 'run'));
    const spec: AgentSpec = { id: 'opencode', title: 'OpenCode', version: '2.0', acpMcp: true, folder: [], part: true, bin: () => FAKE, modelValue: (m) => m, prepare: () => ({ command: process.execPath, args: [FAKE], env: {} }) };
    const rt = new AgentRuntime({ agent: 'opencode', spec, cwd, clientVersion: 'test', installDir: '', home, baseUrl: 'http://127.0.0.1:1/v1', apiKey: 'k', models: [], fenceEnv: {}, permissions: 'ask-commands' });
    t.after(() => rt.close());
    await rt.start();
    await assert.rejects(rt.newSession(cwd), /OpenCode started without Kurultay's part in it .* it cannot work safely like that/);
  });
});
