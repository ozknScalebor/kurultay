import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { readCheckpoint, rewindCheckpoint } from '../../src/agent/checkpoint.js';
import { Materializer } from '../../src/agent/workspace.js';
import { ProjectIndex } from '../../src/index/project-index.js';
import type { ChatMessage } from '../../src/llm/types.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { CONVERSATION_INSTRUCTIONS, Orchestrator } from '../../src/orchestrator/orchestrator.js';
import { caps, config, earlierTurns, isAgent, recordingBus, routerFor, tmpProject, toolResults } from '../helpers.js';

/**
 * A turn of a conversation (Orchestrator.converse, Qwen Code): the agent goes on from the
 * messages before – the user's, its own tool calls and their results, its replies – and reads
 * from the newest message whether to answer, to plan or to change. No planner, no localisation,
 * no second model. Its build check: the one it ran itself after its last change, else Kurultay's
 * – and a failure goes back to the same agent in the same conversation.
 */

const servers: MockServerHandle[] = [];
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

type Agent = (turn: number, step: number, q: MockRequest) => MockReply | undefined;
const call = (name: string, args: Record<string, unknown>): MockReply => ({ toolCall: { name, args } });
const finish = (summary: string, status = 'done') => call('finish', { summary, status });

async function setup(agent: Agent, files: Record<string, string>, opts: { cfg?: Record<string, unknown>; other?: (q: MockRequest) => MockReply | undefined; window?: number } = {}) {
  const requests: MockRequest[] = [];
  const others: MockRequest[] = [];
  const s = await startMockServer([
    {
      id: 'm1',
      quality: 'good',
      tools: true,
      ctx: 65536,
      handler: (q) => {
        if (!isAgent(q.messages)) {
          others.push(q);
          return opts.other?.(q);
        }
        requests.push(q);
        return agent(earlierTurns(q.messages), toolResults(q.messages), q) ?? finish('done');
      },
    },
  ]);
  servers.push(s);
  const root = tmpProject(files, { git: true });
  const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }], ...(opts.cfg ?? {}) });
  const bus = recordingBus();
  const router = routerFor(cfg, [caps('m1', 'e', { maxConcurrency: 4, ...(opts.window ? { contextWindow: opts.window } : {}) })], bus);
  const index = new ProjectIndex(root, join(root, cfg.stateDir));
  index.build();
  const turn = (message: string, conversation: ChatMessage[] = [], o: Record<string, unknown> = {}) => new Orchestrator(root, cfg, router, new Materializer(root, join(root, cfg.stateDir)), index, bus).converse(message, { conversation, ...o });
  return { root, bus, turn, requests, others, cfg };
}

const read = (root: string, p: string) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : undefined);
// the user's messages (and Kurultay's notes to the agent), without its reminder to write a todo list
const users = (q: MockRequest) => q.messages.filter((m) => m.role === 'user' && !(m.content ?? '').startsWith('[Kurultay] Write your todo list')).map((m) => m.content ?? '');

describe('Orchestrator.converse – a conversation that goes on', () => {
  it('the second message goes on from the first: its request, the tool calls and the reply are there – with the system message of this turn only', async () => {
    const { root, turn, requests } = await setup(
      (t, step) => {
        if (t === 0) return [call('read_file', { path: 'a.txt' }), call('edit_file', { path: 'a.txt', old_text: 'one', new_text: 'ONE' }), finish('a.txt now says ONE')][step];
        return [call('read_file', { path: 'a.txt' }), finish('it says ONE – I changed it in the message before', 'no_change')][step];
      },
      { 'a.txt': 'one\n' },
    );
    const r1 = await turn('Make a.txt loud');
    assert.deepEqual([r1.status, r1.reply, r1.changedFiles], ['completed', 'a.txt now says ONE', ['a.txt']]);
    assert.equal(read(root, 'a.txt'), 'ONE\n');
    assert.ok(!r1.conversation.some((m) => m.role === 'system'));
    // the first message carries the project's context; the request is in it as the task
    assert.match(r1.conversation[0].content ?? '', /# TASK\nMake a\.txt loud$/);
    const before = requests.length;
    const r2 = await turn('What does a.txt say now?', r1.conversation);
    const q = requests[before];
    assert.match(q.messages[0].content ?? '', /You are working with the user in a conversation about this project/);
    assert.equal(q.messages.filter((m) => m.role === 'system').length, 1);
    // the whole first turn is above the new message, in order
    assert.deepEqual(users(q), [r1.conversation[0].content, 'What does a.txt say now?']);
    const names = q.messages.flatMap((m) => (m.tool_calls ?? []).map((c: { function: { name: string } }) => c.function.name));
    assert.deepEqual(names, ['read_file', 'edit_file', 'finish'], 'the earlier steps are there as they were');
    assert.ok(q.messages.some((m) => m.role === 'tool' && /^1│ one/m.test(m.content ?? '')), 'with their results');
    // a question: answered, nothing changes – and that is a result, not a failure
    assert.deepEqual([r2.status, r2.changedFiles, r2.reply], ['completed', [], 'it says ONE – I changed it in the message before']);
    assert.equal(r2.noChange, 'it says ONE – I changed it in the message before');
    // the context of the project is not sent again with the second message
    assert.ok(!(q.messages.at(-1)?.content ?? '').includes('# REPO MAP'));
    assert.equal(r2.conversation.filter((m) => m.role === 'user' && !(m.content ?? '').startsWith('[Kurultay]')).length, 2);
  });

  it('the language of the reply follows the user\'s words; a plan is answered, not done', async () => {
    const { root, turn, requests } = await setup(
      (_t, step) => [call('read_file', { path: 'a.txt' }), finish('## Plan\n1. a.txt büyük harf', 'no_change')][step],
      { 'a.txt': 'one\n' },
    );
    const r = await turn('a.txt için bir plan yap, ama henüz değiştirme');
    assert.match(requests[0].messages[0].content ?? '', /The user wrote the request in Turkish/);
    assert.match(requests[0].messages[0].content ?? '', /A plan \("plan …", "how would you …", "plan yap"/);
    assert.deepEqual([r.status, r.changedFiles, r.reply], ['completed', [], '## Plan\n1. a.txt büyük harf']);
    assert.equal(read(root, 'a.txt'), 'one\n');
    assert.ok(CONVERSATION_INSTRUCTIONS.includes('ask with ask_user'));
  });

  it('the agent ran the build and tests after its last change: they are not run again', async () => {
    const { turn, bus } = await setup(
      (_t, step) => [call('write_file', { path: 'b.txt', content: 'two\n' }), call('run_command', { command: 'node -e "process.exit(0)" && echo built' }), finish('done')][step],
      { 'a.txt': 'one\n' },
      { cfg: { verify: { build: 'node -e "process.exit(0)"' } } },
    );
    const r = await turn('Change a.txt');
    assert.equal(r.verifiedByAgent, true);
    assert.deepEqual([r.finalVerify?.ok, r.finalVerify?.skipped, r.finalVerify?.steps.map((s) => [s.name, s.command])], [true, false, [['build', 'node -e "process.exit(0)"']]]);
    const runs = bus.history.filter((e) => e.type === 'tool.command').map((e) => e.message);
    assert.equal(runs.length, 1, 'the build ran once – by the agent');
    assert.ok(bus.history.some((e) => e.type === 'run.verify' && (e.data as { byAgent?: boolean }).byAgent));
  });

  it('a build the agent ran before its last change does not count: Kurultay runs it; a failure goes back to the same agent in the same conversation', async () => {
    const seen: string[] = [];
    const { root, turn, bus } = await setup(
      (_t, step, q) => {
        const last = users(q).at(-1) ?? '';
        if (/build\/tests fail after your change/.test(last)) {
          // a new run of the same agent: its steps count from 0 again
          if (step === 0) seen.push(last);
          // the fix: the earlier steps are still above it
          assert.ok(q.messages.some((m) => (m.tool_calls ?? []).some((c: { function: { name: string } }) => c.function.name === 'write_file')));
          return [call('write_file', { path: 'ok.txt', content: 'fixed\n' }), finish('fixed the build')][step];
        }
        return [call('run_command', { command: 'node check.js' }), call('write_file', { path: 'b.txt', content: 'two\n' }), finish('done')][step];
      },
      // the build fails once b.txt is there without ok.txt: the change broke it (the project without it builds)
      { 'a.txt': 'one\n', 'check.js': "const fs = require('fs');\nprocess.exit(fs.existsSync('b.txt') && !fs.existsSync('ok.txt') ? 1 : 0)\n" },
      { cfg: { verify: { build: 'node check.js' } } },
    );
    const r = await turn('Change a.txt');
    assert.equal(seen.length, 1, 'one round of fixing');
    assert.match(seen[0], /^\[Kurultay\] The project's build\/tests fail after your change\. Fix what your change broke/);
    assert.match(seen[0], /node check\.js/);
    assert.equal(r.verifiedByAgent, false);
    assert.equal(r.finalVerify?.ok, true);
    assert.equal(r.subtasks[0].fixes, 1);
    assert.deepEqual([...r.changedFiles].sort(), ['b.txt', 'ok.txt']);
    assert.equal(read(root, 'ok.txt'), 'fixed\n');
    assert.equal(r.reply, 'fixed the build');
    // one agent, one conversation: its messages hold both rounds; the user's request is its first message
    assert.equal(r.conversation.filter((m) => m.role === 'user' && /fail after your change/.test(m.content ?? '')).length, 1);
    assert.equal(bus.history.filter((e) => e.type === 'worker.start').length, 2);
    assert.equal(new Set(bus.history.filter((e) => e.type === 'worker.start').map((e) => e.source)).size, 1, 'the same agent');
  });

  it('a build that keeps failing is fixed at most twice; with verify.fixFailures off, not at all', async () => {
    let rounds = 0;
    const agent: Agent = (_t, step, q) => {
      if (/fail after your change/.test(users(q).at(-1) ?? '')) {
        if (step % 2 === 0) rounds++;
        return step % 2 === 0 ? call('write_file', { path: `f${rounds}.txt`, content: 'x\n' }) : finish('tried');
      }
      return [call('write_file', { path: 'b.txt', content: 'two\n' }), finish('done')][step];
    };
    // fails as long as b.txt is there: the change broke the build, and no round fixes it
    const failing = 'node -e "process.exit(require(\'fs\').existsSync(\'b.txt\') ? 1 : 0)"';
    const a = await setup(agent, { 'a.txt': 'one\n' }, { cfg: { verify: { build: failing } } });
    const r = await a.turn('Change a.txt');
    assert.equal(rounds, 2);
    assert.equal(r.subtasks[0].fixes, 2);
    assert.equal(r.finalVerify?.ok, false);
    assert.equal(r.status, 'incomplete');
    rounds = 0;
    const b = await setup(agent, { 'a.txt': 'one\n' }, { cfg: { verify: { build: failing, fixFailures: false } } });
    const r2 = await b.turn('Change a.txt');
    assert.deepEqual([rounds, r2.subtasks[0].fixes, r2.finalVerify?.ok], [0, 0, false]);
  });

  it('nothing changed: no build is run; a failed agent has no reply but an error', async () => {
    const { turn, bus } = await setup(() => ({ content: '' }), { 'a.txt': 'one\n' }, { cfg: { verify: { build: 'node -e "process.exit(1)"' } } });
    const r = await turn('Change a.txt');
    assert.equal(r.status, 'failed');
    assert.equal(r.reply, '');
    assert.match(r.error ?? '', /without calling a tool|no tool/i);
    assert.ok(!bus.history.some((e) => e.type === 'run.verify'), 'no build for a turn that changed nothing');
    // the request is kept in the conversation even so: the next message can go on from it
    assert.ok(r.conversation.some((m) => m.role === 'user' && /Change a\.txt/.test(m.content ?? '')));
  });

  it('works in the folder like a run: Discard (rewind) puts back what one turn changed, the turn before stays', async () => {
    const { root, turn } = await setup(
      (t, step) => [call('read_file', { path: 'a.txt' }), call('write_file', { path: 'a.txt', content: `v${t + 1}\n` }), finish(`v${t + 1}`)][step],
      { 'a.txt': 'v0\n' },
    );
    const r1 = await turn('first');
    const r2 = await turn('second', r1.conversation);
    assert.equal(read(root, 'a.txt'), 'v2\n');
    assert.ok(r1.checkpointPath && r2.checkpointPath && r1.checkpointPath !== r2.checkpointPath);
    assert.deepEqual(Object.keys(readCheckpoint(r2.checkpointPath!)!.files), ['a.txt']);
    rewindCheckpoint(root, r2.checkpointPath!);
    assert.equal(read(root, 'a.txt'), 'v1\n');
  });

  it('no planner, no localisation, no second model: the only model requests are the agent\'s', async () => {
    const { turn, others } = await setup((_t, step) => [call('write_file', { path: 'new.txt', content: 'x\n' }), finish('ok')][step], Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`src/f${i}.js`, `export const f${i} = ${i};\n`])) as Record<string, string>, { cfg: { orchestrator: { localize: true } } });
    await turn('Change a.txt');
    assert.deepEqual(others.map((q) => (q.messages.at(-1)?.content ?? '').slice(0, 60)), []);
  });

  it('a long conversation is compacted inside the turn – the user\'s newest message stays as it was written', async () => {
    const big = 'x'.repeat(3000);
    // an earlier conversation large enough for the small window of this model
    const history: ChatMessage[] = [];
    for (let i = 0; i < 8; i++) {
      history.push({ role: 'user', content: `request ${i} ${big}` });
      history.push({ role: 'assistant', content: null, tool_calls: [{ id: `f${i}`, type: 'function', function: { name: 'finish', arguments: '{"summary":"ok"}' } }] });
      history.push({ role: 'tool', tool_call_id: `f${i}`, content: 'Your reply was given to the user.' });
    }
    let saw = '';
    const { turn } = await setup(
      (_t, _step, q) => {
        saw = q.messages.map((m) => m.content ?? '').join('\n');
        return finish('answered', 'no_change');
      },
      { 'a.txt': 'a\n' },
      // a small window: the earlier conversation does not fit as it is
      { window: 8000, other: () => ({ content: '## Goal\nearlier requests' }) },
    );
    const r = await turn('THE NEWEST QUESTION?', history);
    assert.equal(r.reply, 'answered');
    assert.match(saw, /<progress_notes>\n## Goal\nearlier requests/, 'the earlier turns are summarised');
    assert.ok(!saw.includes('request 3 '), 'the middle of the conversation is gone');
    assert.match(saw, /THE NEWEST QUESTION\?/, 'the newest message is in what the model got');
    // what is kept for the next message is the compacted conversation
    assert.ok(r.conversation.some((m) => /<progress_notes>/.test(m.content ?? '')));
    assert.ok(r.conversation.length < history.length);
  });

  it('compacted in the middle of a long turn: the newest message, already summarised away, is given again as it was written', async () => {
    const seen: string[] = [];
    const { turn } = await setup(
      (_t, _step, q) => {
        // its own count: a compaction takes the earlier steps out of the messages
        const n = seen.push(q.messages.map((m) => m.content ?? '').join('\n')) - 1;
        return n < 10 ? call('write_file', { path: `f${n}.txt`, content: `${n}`.repeat(2000) }) : finish('wrote them');
      },
      { 'a.txt': 'a\n' },
      { window: 8000, cfg: { llm: { compactAt: 0.3, microcompactAt: 0.25 } }, other: () => ({ content: '## Goal\nwrite files' }) },
    );
    const history: ChatMessage[] = [{ role: 'user', content: 'earlier' }, { role: 'assistant', content: null, tool_calls: [{ id: 'f', type: 'function', function: { name: 'finish', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'f', content: 'ok' }];
    const r = await turn('WRITE TEN FILES f0 to f9', history);
    assert.equal(r.reply, 'wrote them');
    const after = seen.findIndex((x) => x.includes('<progress_notes>'));
    assert.ok(after > 0, 'it was compacted');
    // every request has the user's newest message – also once the part of the turn it opened is summarised
    for (const x of seen) assert.match(x, /WRITE TEN FILES f0 to f9/);
    assert.ok(seen.some((x) => /# THE USER'S NEWEST MESSAGE \(what to do now\)\nWRITE TEN FILES f0 to f9/.test(x)), 'given again after it was summarised away');
    // the first message of the conversation stays the head of it
    for (const x of seen.slice(after)) assert.match(x, /^[\s\S]*?\nearlier\n/);
    assert.equal(r.changedFiles.length, 10);
  });

  it('writes nothing of its own into the conversation it was given', async () => {
    const { turn } = await setup((_t, step) => [finish('ok', 'no_change')][step], { 'a.txt': 'a\n' });
    const history: ChatMessage[] = [{ role: 'user', content: 'earlier' }, { role: 'assistant', content: null, tool_calls: [{ id: 'f', type: 'function', function: { name: 'finish', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'f', content: 'ok' }];
    const copy = JSON.parse(JSON.stringify(history));
    const r = await turn('now', history);
    assert.deepEqual(history, copy);
    assert.deepEqual(r.conversation.slice(0, 3), copy);
    writeFileSync(join(tmpProject({}), 'x'), 'y');
  });
});
