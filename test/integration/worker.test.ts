import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { AgentWorker } from '../../src/agent/worker.js';
import { Inbox, type WorkSnapshot } from '../../src/agent/inbox.js';
import { SkillRegistry, selectSkillsFor } from '../../src/skills/skills.js';
import { Materializer, Overlay } from '../../src/agent/workspace.js';
import { ProjectIndex } from '../../src/index/project-index.js';
import { startMockServer, type MockModel, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { caps, config, isAgent, lastUser, recordingBus, routerFor, tmpProject, toolResults } from '../helpers.js';

const servers: MockServerHandle[] = [];
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

type Script = (step: number, q: MockRequest) => MockReply | undefined;

/** Build a worker against a mock model whose agent turns follow `script`. */
async function setup(
  models: Array<Partial<MockModel> & { id: string; script?: Script }>,
  files: Record<string, string> = { 'src/a.c': 'int a = 1;\n' },
  capsOver: Record<string, Partial<ReturnType<typeof caps>>> = {},
  cfgOver: Record<string, unknown> = {},
) {
  const mocks: MockModel[] = models.map((m) => ({
    quality: 'good',
    tools: true,
    ctx: 65536,
    ...m,
    handler: (q) => (m.script && isAgent(q.messages) ? m.script(toolResults(q.messages), q) : m.handler?.(q)),
  }));
  const s = await startMockServer(mocks);
  servers.push(s);
  const root = tmpProject(files);
  const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }], orchestrator: { maxStepsPerWorker: 12 }, ...cfgOver });
  const bus = recordingBus();
  const router = routerFor(cfg, mocks.map((m) => caps(m.id, 'e', { nativeTools: m.tools, ...(capsOver[m.id] ?? {}) })), bus);
  const index = new ProjectIndex(root, join(root, '.kurultay'));
  index.build();
  const materializer = new Materializer(root, join(root, '.kurultay'));
  const make = (model: string, over: Partial<ConstructorParameters<typeof AgentWorker>[0]> = {}, deps: Partial<ConstructorParameters<typeof AgentWorker>[3]> = {}) => {
    const overlay = new Overlay('w1', root);
    const w = new AgentWorker({ id: 'w1', task: 'change a to 2', context: 'ctx', model: `${model}@e`, overlay, ...over }, router, cfg, { index, materializer, root, bus, ...deps });
    return { w, overlay: over.overlay ?? overlay };
  };
  return { s, root, bus, router, make };
}

const call = (name: string, args: Record<string, unknown>): MockReply => ({ toolCall: { name, args } });
const text = (content: string): MockReply => ({ content });

describe('AgentWorker', () => {
  it('a model measured as a whole-file editor gets no edit_file tool and is told to rewrite files', async () => {
    let tools: string[] = [];
    let system = '';
    const { make } = await setup(
      [
        {
          id: 'whole',
          script: (n, q) => {
            tools = ((q.body.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name);
            system = String(q.messages[0].content);
            return [call('read_file', { path: 'src/a.c' }), call('edit_file', { path: 'src/a.c', old_text: 'int a = 1;', new_text: 'int a = 2;' }), call('write_file', { path: 'src/a.c', content: 'int a = 2;\n' }), call('finish', { summary: 'done' })][n];
          },
        },
      ],
      undefined,
      { whole: { editFormat: 'whole' } },
    );
    const { w, overlay } = make('whole');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.ok(!tools.includes('edit_file') && tools.includes('write_file'));
    assert.match(system, /rewrite files completely with write_file/);
    assert.equal(overlay.read('src/a.c'), 'int a = 2;\n');
  });

  it('text-tool models that edit whole files are not offered SEARCH/REPLACE blocks', async () => {
    let system = '';
    const { make } = await setup([{ id: 'txt', tools: false, script: (n, q) => ((system = String(q.messages[0].content)), [text('<tool_call>{"name":"finish","arguments":{"summary":"x"}}</tool_call>')][n]) }], undefined, { txt: { editFormat: 'whole' } });
    await make('txt').w.run();
    assert.doesNotMatch(system, /<<<<<<< SEARCH/);
    assert.match(system, /write the complete new version with write_file/);
  });

  it('runs a native tool-calling loop: read → edit → finish', async () => {
    const { make, s } = await setup([{ id: 'nat', script: (n) => [call('read_file', { path: 'src/a.c' }), call('edit_file', { path: 'src/a.c', old_text: 'int a = 1;', new_text: 'int a = 2;' }), call('finish', { summary: 'a is 2' })][n] }]);
    const { w, overlay } = make('nat');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(r.summary, 'a is 2');
    assert.deepEqual(r.changedFiles, ['src/a.c']);
    assert.equal(overlay.read('src/a.c'), 'int a = 2;\n');
    assert.deepEqual(r.models, ['nat@e']);
    assert.equal(r.steps, 3);
    assert.ok(r.tokens.in > 0 && r.tokens.out > 0);
    // native protocol: tool results are sent back as role=tool messages with matching ids
    const last = s.log[s.log.length - 1].body.messages as Array<{ role: string; tool_call_id?: string }>;
    assert.ok(last.some((m) => m.role === 'tool' && m.tool_call_id));
    assert.ok(Array.isArray(s.log[0].body.tools));
  });

  it('the step event shortens a long command but keeps a fingerprint of the whole call', async () => {
    const head = 'echo ' + 'x'.repeat(100);
    const { make, bus } = await setup([{ id: 'nat', script: (n) => [call('run_command', { command: `${head}; echo one` }), call('run_command', { command: `${head}; echo two` }), call('run_command', { command: `${head}; echo one` }), call('finish', { summary: 'ok' })][n] }]);
    await make('nat').w.run();
    const steps = bus.ofType('worker.tool').map((e) => e.data as { args: { command: string }; call: string });
    assert.equal(steps.length, 4);
    assert.ok(steps[0].args.command.endsWith('…') && steps[0].args.command === steps[1].args.command, 'the logged command is shortened');
    assert.notEqual(steps[0].call, steps[1].call);
    assert.equal(steps[0].call, steps[2].call);
  });

  it('the todo list first: asked for once when the agent has none after its first step; shown live as the tool takes it', async () => {
    let asked = 0;
    const { make, bus } = await setup([
      {
        id: 'nat',
        script: (n, q) => {
          asked += (q.messages as Array<{ content?: string }>).filter((m) => /Write your todo list now/.test(m.content ?? '')).length > 0 ? 1 : 0;
          return [
            call('read_file', { path: 'src/a.c' }),
            call('todo_write', { todos: [{ id: '1', content: 'change a', status: 'in_progress' }, { id: '2', content: 'check', status: 'pending' }] }),
            call('edit_file', { path: 'src/a.c', old_text: 'int a = 1;', new_text: 'int a = 2;' }),
            call('todo_write', { todos: [{ id: '1', content: 'change a', status: 'completed' }, { id: '2', content: 'check', status: 'completed' }] }),
            call('finish', { summary: 'a is 2' }),
          ][n];
        },
      },
    ]);
    const r = await make('nat').w.run();
    assert.equal(r.status, 'done');
    assert.ok(asked >= 1, 'reminded after the first step without a list');
    const lists = bus.history.filter((e) => e.type === 'worker.todos').map((e) => (e.data as { todos: Array<{ status: string }> }).todos.map((t) => t.status).join(','));
    assert.deepEqual(lists, ['in_progress,pending', 'completed,completed']);
  });

  it('drives models without native tools through <tool_call> text and Qwen3-Coder XML', async () => {
    const { make, s } = await setup([
      {
        id: 'txt', tools: false,
        script: (n) => [
          text('Let me look.\n<tool_call>\n{"name": "read_file", "arguments": {"path": "src/a.c"}}\n</tool_call>'),
          text('<tool_call>\n<function=edit_file>\n<parameter=path>\nsrc/a.c\n</parameter>\n<parameter=old_text>\nint a = 1;\n</parameter>\n<parameter=new_text>\nint a = 3;\n</parameter>\n</function>\n</tool_call>'),
          text('<tool_call>{"name":"finish","arguments":{"summary":"done via text"}}</tool_call>'),
        ][n],
      },
    ]);
    const { w, overlay } = make('txt');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(overlay.read('src/a.c'), 'int a = 3;\n');
    assert.equal(s.log[0].body.tools, undefined, 'no tools field for prompt-tool models');
    const sys = (s.log[0].body.messages as Array<{ content: string }>)[0].content;
    assert.match(sys, /<tool_call>/);
    const second = s.log[1].body.messages as Array<{ role: string; content: string }>;
    assert.match(second[second.length - 1].content, /^<tool_result name="read_file">/);
  });

  it('accepts SEARCH/REPLACE edits from text models', async () => {
    const { make } = await setup([{ id: 'sr', tools: false, script: (n) => [text('src/a.c\n<<<<<<< SEARCH\nint a = 1;\n=======\nint a = 4;\n>>>>>>> REPLACE'), text('<tool_call>{"name":"finish","arguments":{"summary":"ok"}}</tool_call>')][n] }]);
    const { w, overlay } = make('sr');
    assert.equal((await w.run()).status, 'done');
    assert.equal(overlay.read('src/a.c'), 'int a = 4;\n');
  });

  it('switches to prompt-based tools when the server rejects the tools field', async () => {
    const { make, bus } = await setup([{ id: 'strict', tools: false, rejectTools: true, script: (n) => [text('<tool_call>{"name":"finish","arguments":{"summary":"fallback worked"}}</tool_call>')][n] }], undefined, { strict: { nativeTools: true } });
    const { w } = make('strict');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(r.summary, 'fallback worked');
    assert.ok(bus.ofType('log.warn').some((e) => /prompt-based/.test(e.message ?? '')));
  });

  it('nudges idle models and gives up after three turns without tool calls', async () => {
    const { make, s } = await setup([{ id: 'chatty', script: () => text('I think the code looks fine.') }]);
    const { w } = make('chatty');
    const r = await w.run();
    assert.equal(r.status, 'failed');
    assert.match(r.summary, /without calling a tool/);
    assert.equal(s.log.length, 3);
    const msgs = s.log[1].body.messages as Array<{ role: string; content: string }>;
    assert.match(msgs[msgs.length - 1].content, /did not call any tool/);
  });

  it('a model that replies three times without a tool call (an empty reply of an overloaded server) is replaced, and the work goes on', async () => {
    const seen: Array<Array<{ role: string; content: string }>> = [];
    const { make, s } = await setup([
      { id: 'empty', script: () => text('') },
      {
        id: 'backup',
        script: (n, q) => {
          seen.push(q.messages as Array<{ role: string; content: string }>);
          return [call('read_file', { path: 'src/a.c' }), call('edit_file', { path: 'src/a.c', old_text: 'int a = 1;', new_text: 'int a = 2;' }), call('finish', { summary: 'a is 2 now' })][n];
        },
      },
    ]);
    const { w, overlay } = make('empty');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(r.summary, 'a is 2 now');
    assert.equal(overlay.read('src/a.c'), 'int a = 2;\n');
    assert.equal(s.log.filter((q) => q.model === 'empty').length, 3, 'the empty model is not asked again');
    assert.equal(r.failovers.length, 1);
    assert.deepEqual([r.failovers[0].from, r.failovers[0].to], ['empty@e', 'backup@e']);
    assert.match(r.failovers[0].reason, /gave empty replies 3 times without calling a tool/);
    // the new model does not get the empty replies and the nudges about them
    assert.ok(!seen[0].some((m) => /\(empty reply\)|did not call any tool/.test(String(m.content))), JSON.stringify(seen[0].map((m) => m.content)));
  });

  it('stops at the step limit', async () => {
    const { make } = await setup([{ id: 'loop', script: () => call('list_dir', { path: '.' }) }]);
    const { w } = make('loop', { maxSteps: 4 });
    const r = await w.run();
    assert.equal(r.status, 'max_steps');
    assert.equal(r.steps, 4);
  });

  it('keeps the report at the step limit when the model answers with a finish call instead of text', async () => {
    // the report request asks for no tools; this model calls finish anyway – its summary is the report
    const { make } = await setup([{ id: 'loop', script: (n, q) => (/no more tools/.test(lastUser(q.messages)) ? call('finish', { summary: 'Found the table in Pane.java:12' }) : call('list_dir', { path: '.' })) }]);
    const { w } = make('loop', { maxSteps: 4 });
    const r = await w.run();
    assert.equal(r.status, 'max_steps');
    assert.match(r.summary, /Found the table in Pane\.java:12/);
  });

  it('read-only workers cannot modify files', async () => {
    const { make, s } = await setup([{ id: 'ro', script: (n) => [call('write_file', { path: 'src/a.c', content: 'hacked' }), call('finish', { summary: 'reviewed' })][n] }]);
    const { w, overlay } = make('ro', { readOnly: true });
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(overlay.read('src/a.c'), 'int a = 1;\n');
    const toolNames = (s.log[0].body.tools as Array<{ function: { name: string } }>).map((t) => t.function.name);
    assert.ok(!toolNames.includes('write_file') && !toolNames.includes('run_command'));
    const second = s.log[1].body.messages as Array<{ role: string; content: string }>;
    assert.match(second[second.length - 1].content, /not allowed/);
  });

  it('condenses history when the context window fills up', async () => {
    const big = Array.from({ length: 300 }, (_, i) => `int value_${i} = ${i}; // padding padding padding`).join('\n');
    let condensed = 0;
    const { make, bus } = await setup(
      [
        {
          id: 'small',
          script: (n, q) => {
            if (q.messages.some((m) => (m.content ?? '').includes('<progress_notes>'))) return call('finish', { summary: 'after condense' });
            return n < 8 ? call('read_file', { path: 'big.c', start_line: n + 1 }) : call('finish', { summary: 'no condense' });
          },
          handler: undefined,
        },
        {
          id: 'fast',
          handler: (q) => {
            if (!/compacting the work log/.test(q.messages[0]?.content ?? '')) return undefined;
            condensed++;
            // the condenser lists the files the worker touched and asks for the structured sections
            assert.match(lastUser(q.messages), /big\.c/);
            return text('## Goal\nread big.c\n## Progress\n### Done\n- read big.c several times');
          },
        },
      ],
      { 'big.c': big },
      { small: { contextWindow: 6000 }, fast: { roleScores: { planner: 0, coder: 0, summarizer: 0, reviewer: 0, judge: 0, fast: 1 } } },
    );
    const { w } = make('small');
    const r = await w.run();
    assert.equal(r.summary, 'after condense');
    assert.ok(condensed >= 1, 'a condense request was made');
    assert.ok(bus.ofType('log.info').some((e) => /compacted/.test(e.message ?? '')));
  });

  it('clears old tool outputs before it summarises (microcompaction), and re-reads then show the content again', async () => {
    const big = Array.from({ length: 300 }, (_, i) => `int value_${i} = ${i}; // padding padding padding`).join('\n');
    let sawCleared = false;
    let rereadContent = false;
    let summaries = 0;
    const { make } = await setup(
      [
        {
          id: 'small',
          script: (n, q) => {
            if (q.messages.some((m) => /old tool output cleared/.test(m.content ?? ''))) sawCleared = true;
            if (n < 12) return call('read_file', { path: 'big.c', start_line: (n % 6) * 40 + 1, end_line: (n % 6) * 40 + 40 });
            const last = q.messages[q.messages.length - 1]?.content ?? '';
            if (n === 12) rereadContent = /value_0 = 0/.test(last) || /value_/.test(last);
            return call('finish', { summary: 'done' });
          },
        },
        { id: 'fast', handler: (q) => (/compacting the work log/.test(q.messages[0]?.content ?? '') ? (summaries++, text('## Goal\nx')) : undefined) },
      ],
      { 'big.c': big },
      { small: { contextWindow: 12000 }, fast: { roleScores: { planner: 0, coder: 0, summarizer: 0, reviewer: 0, judge: 0, fast: 1 } } },
      { orchestrator: { maxStepsPerWorker: 20 }, llm: { microcompactAt: 0.3, compactAt: 0.95 } },
    );
    const { w } = make('small');
    const r = await w.run();
    assert.equal(r.status, 'done', r.summary);
    assert.ok(sawCleared, 'old outputs were cleared');
    assert.equal(summaries, 0, 'no summary needed');
    assert.ok(rereadContent, 'after clearing, a repeated read returns the content, not the cache note');
  });

  it('toolshim turns prose that names a tool into a real call', async () => {
    let shimAsked = 0;
    const { make, bus } = await setup(
      [
        { id: 'prose', tools: false, script: (n) => [text('I will now use read_file to open {src/a.c}.'), text('<tool_call>{"name":"finish","arguments":{"summary":"read it"}}</tool_call>')][n] },
        {
          id: 'fast',
          handler: (q) => {
            if (!/replied with plain text instead of a tool call/.test(lastUser(q.messages))) return undefined;
            shimAsked++;
            return text('{"calls":[{"name":"read_file","arguments":{"path":"src/a.c"}},{"name":"rm_rf","arguments":{}}]}');
          },
        },
      ],
      undefined,
      { prose: { nativeTools: false }, fast: { roleScores: { planner: 0, coder: 0, summarizer: 0, reviewer: 0, judge: 0, fast: 1 } } },
    );
    const { w } = make('prose');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(shimAsked, 1);
    assert.ok(r.interventions.includes('toolshim'));
    assert.ok(bus.types().includes('worker.toolshim'));
  });

  it('stops a worker stuck repeating the same call with the same result', async () => {
    const { make } = await setup([{ id: 'stuck', script: () => call('list_dir', { path: 'src' }) }]);
    const { w } = make('stuck');
    const r = await w.run();
    assert.equal(r.status, 'failed');
    assert.match(r.summary, /loop/);
    assert.equal(r.steps, 5);
    assert.ok(r.interventions.some((i) => /repeat/.test(i)));
  });

  it('stops after too many consecutive failing tool calls', async () => {
    const { make } = await setup([{ id: 'clumsy', script: (n) => call('read_file', { path: `missing-${n}.c` }) }]);
    const { w } = make('clumsy');
    const r = await w.run();
    assert.equal(r.status, 'failed');
    assert.match(r.summary, /in a row failed/);
  });

  it('preloads selected skills, advertises the rest and loads on demand', async () => {
    const files = {
      'src/a.c': 'int a = 1;\n',
      'src/drivers/uart.c': 'int u;\n',
      '.kurultay/skills/c-style/SKILL.md': '---\nname: c-style\ndescription: C kod stili\nalways: true\n---\nPRELOADED-STYLE-1',
      '.kurultay/skills/driver/SKILL.md': '---\nname: driver\ndescription: Steps for adding a driver\npaths: ["src/drivers/**"]\n---\nDRIVER-BODY-2',
      '.kurultay/skills/review/SKILL.md': '---\nname: review\ndescription: Review checklist\n---\nREVIEW-BODY-3',
    };
    let seen: MockRequest | undefined;
    const { make, root } = await setup(
      [
        {
          id: 'sk',
          script: (n, q) => {
            seen ??= q;
            return [call('read_file', { path: 'src/drivers/uart.c' }), call('skill', { name: 'driver' }), call('finish', { summary: 'ok' })][n];
          },
        },
      ],
      files,
    );
    const registry = SkillRegistry.discover(root, { includeUser: false });
    const sel = selectSkillsFor(registry, { text: 'change a', files: ['src/a.c'] });
    const { w } = make('sk', { skills: { registry, preload: sel.preload, recommended: ['review'], files: ['src/a.c'] } });
    const r = await w.run();
    assert.equal(r.status, 'done');
    const sys = (seen!.messages[0].content ?? '') as string;
    const first = (seen!.messages[1].content ?? '') as string;
    assert.match(first, /# ACTIVE SKILLS[\s\S]*PRELOADED-STYLE-1/);
    assert.match(sys, /<name>review<\/name>/);
    assert.ok(!sys.includes('<name>driver</name>'), 'path-scoped skill not advertised up front');
    assert.ok(!sys.includes('<name>c-style</name>'), 'preloaded skill not listed twice');
    assert.deepEqual(r.skills, [
      { name: 'c-style', how: 'preload' },
      { name: 'driver', how: 'tool' },
    ]);
  });

  it('keeps going with a raw log when the condenser model fails', async () => {
    const big = Array.from({ length: 300 }, (_, i) => `int value_${i} = ${i}; // padding padding padding`).join('\n');
    const { make } = await setup(
      [
        {
          id: 'small2',
          script: (n, q) => {
            if (q.messages.some((m) => (m.content ?? '').includes('<progress_notes>'))) return call('finish', { summary: 'after fallback' });
            return n < 8 ? call('read_file', { path: 'big.c', start_line: n + 1 }) : call('finish', { summary: 'no condense' });
          },
          handler: (q) => (/compacting the work log/.test(q.messages[0]?.content ?? '') ? { status: 400, error: 'nope' } : undefined),
        },
        { id: 'fast', handler: (q) => (/compacting the work log/.test(q.messages[0]?.content ?? '') ? { status: 400, error: 'nope' } : undefined) },
      ],
      { 'big.c': big },
      { small2: { contextWindow: 6000 }, fast: { roleScores: { planner: 0, coder: 0, summarizer: 0, reviewer: 0, judge: 0, fast: 1 } } },
    );
    const { w } = make('small2');
    const r = await w.run();
    assert.equal(r.summary, 'after fallback');
  });

  it('continues on another model when the current one stops answering, and never goes back', async () => {
    const calls: Record<string, number> = { flaky: 0, backup: 0 };
    let backupSaw: MockRequest | undefined;
    const { make, bus } = await setup(
      [
        {
          id: 'flaky',
          script: (n) => {
            calls.flaky++;
            // answers the first step, then hangs forever
            return n === 0 ? call('read_file', { path: 'src/a.c' }) : { hangMs: 3000 };
          },
        },
        {
          id: 'backup',
          tools: false,
          script: (n, q) => {
            calls.backup++;
            backupSaw ??= q;
            return [
              text('<tool_call>{"name":"edit_file","arguments":{"path":"src/a.c","old_text":"int a = 1;","new_text":"int a = 2;"}}</tool_call>'),
              text('<tool_call>{"name":"finish","arguments":{"summary":"done by backup"}}</tool_call>'),
            ][n - 1];
          },
        },
      ],
      undefined,
      { flaky: { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } }, backup: { nativeTools: false } },
      // quarantine off: the worker itself must stick with the replacement
      { llm: { firstTokenTimeoutMs: 200, prefillMsPerToken: 0, timeoutCooldownMs: 0 } },
    );
    const { w, overlay } = make('flaky');
    const t0 = Date.now();
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(r.summary, 'done by backup');
    assert.equal(overlay.read('src/a.c'), 'int a = 2;\n');
    assert.equal(calls.flaky, 2, 'the hung model is not asked again after the failover');
    assert.equal(r.finalModel, 'backup@e');
    assert.equal(r.failovers.length, 1);
    assert.deepEqual([r.failovers[0].from, r.failovers[0].to, r.failovers[0].step], ['flaky@e', 'backup@e', 2]);
    assert.match(r.failovers[0].reason, /first token/);
    assert.ok(r.interventions.includes('failover:flaky@e->backup@e'));
    assert.ok(bus.types().includes('worker.failover'));
    assert.ok(Date.now() - t0 < 2500, 'detected in well under the total timeout');
    // the text-only backup received the history in the text protocol, with tool instructions
    const msgs = backupSaw!.messages as Array<{ role: string; content: string | null; tool_calls?: unknown }>;
    assert.ok(msgs.every((m) => m.role !== 'tool' && !m.tool_calls));
    assert.match(msgs[0].content ?? '', /<tool_call>/);
    assert.ok(msgs.some((m) => /<tool_result name="read_file">/.test(m.content ?? '')));
  });

  it('retries earlier failed models once when every replacement fails too', async () => {
    let flakyHits = 0;
    const { make } = await setup(
      [
        { id: 'first', script: (n) => (flakyHits++, n === 0 ? call('read_file', { path: 'src/a.c' }) : n === 1 && flakyHits === 2 ? { hangMs: 3000 } : call('finish', { summary: 'recovered' })) },
        { id: 'second', script: (n) => (n >= 1 ? { status: 400, error: 'broken' } : undefined) },
      ],
      undefined,
      { first: { roleScores: { planner: 1, coder: 1, summarizer: 1, reviewer: 1, judge: 1, fast: 1 } } },
      { llm: { firstTokenTimeoutMs: 200, prefillMsPerToken: 0, timeoutCooldownMs: 0 } },
    );
    const { w } = make('first');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(r.summary, 'recovered');
  });

  it('falls back to another model when its model dies mid-task and reports both', async () => {
    const { make } = await setup([
      { id: 'dies', script: (n) => (n === 0 ? call('read_file', { path: 'src/a.c' }) : { status: 400, error: 'model crashed' }) },
      { id: 'backup', script: () => call('finish', { summary: 'backup finished' }) },
    ]);
    const { w } = make('dies');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.deepEqual(r.models.sort(), ['backup@e', 'dies@e']);
  });

  it('fails cleanly when no model can answer', async () => {
    const { make } = await setup([{ id: 'dead', script: () => ({ status: 400, error: 'always broken' }) }]);
    const { w } = make('dead');
    const r = await w.run();
    assert.equal(r.status, 'failed');
    assert.match(r.error ?? '', /always broken/);
  });
});

describe('AgentWorker – reasoning models and smaller windows', () => {
  it('sends a Kimi model its reasoning back with the tool calls, and drops it when the server rejects it', async () => {
    const seen: boolean[] = [];
    let rejected = false;
    const { make } = await setup([
      {
        id: 'kimi-k3.1-pro',
        thinks: true,
        script: (n, q) => {
          const back = q.messages.some((m) => m.role === 'assistant' && typeof (m as { reasoning_content?: string }).reasoning_content === 'string');
          seen.push(back);
          if (n === 1 && back && !rejected) {
            rejected = true;
            return { status: 400, error: 'unknown field reasoning_content' };
          }
          const c = [call('read_file', { path: 'src/a.c' }), call('edit_file', { path: 'src/a.c', old_text: 'int a = 1;', new_text: 'int a = 2;' }), call('finish', { summary: 'done' })][n];
          return c && 'toolCall' in c ? { content: 'next step', toolCall: c.toolCall! } : c;
        },
      },
    ]);
    const { w, overlay } = make('kimi-k3.1-pro');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(overlay.read('src/a.c'), 'int a = 2;\n');
    assert.deepEqual(seen.slice(0, 3), [false, true, false], 'sent once, then left out after the 400');
  });

  it('lowers the window and tries again when the prompt does not fit the server', async () => {
    let failed = false;
    const { make, router } = await setup(
      [
        {
          id: 'small',
          script: (n) => {
            if (n === 1 && !failed) {
              failed = true;
              return { status: 400, error: "This model's maximum context length is 8192 tokens" };
            }
            return [call('read_file', { path: 'src/a.c' }), call('edit_file', { path: 'src/a.c', old_text: 'int a = 1;', new_text: 'int a = 2;' }), call('finish', { summary: 'done' })][n];
          },
        },
      ],
      undefined,
      { small: { contextWindow: 262_144 } },
    );
    const { w } = make('small');
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.ok(router.get('small@e')!.caps.contextWindow < 262_144);
  });
});

describe('AgentWorker – hedged requests', () => {
  it('sends a step that takes far longer than usual to another model as well, and moves there after two late answers', async () => {
    const steps = [call('read_file', { path: 'src/a.c' }), call('read_file', { path: 'src/a.c' }), call('edit_file', { path: 'src/a.c', old_text: 'int a = 1;', new_text: 'int a = 2;' }), call('finish', { summary: 'done' })];
    const { make, bus } = await setup(
      [
        // answers the first step at once, then only after 3 s
        { id: 'stuck', script: (n) => (n === 0 ? steps[0] : ({ ...steps[n], delayMs: 3000 } as MockReply)) },
        { id: 'spare', script: (n) => steps[n] },
      ],
      undefined,
      {},
      { llm: { hedgeMinMs: 150 } },
    );
    const { w, overlay } = make('stuck');
    const t0 = Date.now();
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(overlay.read('src/a.c'), 'int a = 2;\n');
    assert.ok(Date.now() - t0 < 2500, 'did not wait for the stuck model');
    assert.ok(r.failovers.some((f) => f.from === 'stuck@e' && f.to === 'spare@e'), 'moved to the spare model');
    assert.ok(bus.ofType('log.warn').some((e) => /answers too late/.test(e.message ?? '')));
  });

  it('a change of the request reaches the running agent at its next step – even while it is finishing – and every step is saved', async () => {
    const inbox = new Inbox();
    const snaps: WorkSnapshot[] = [];
    let seen = '';
    const { make } = await setup([
      {
        id: 'm',
        script: (n, q) => {
          if (n === 2) inbox.post('The description of the issue was changed.\n+ also set b to 3');
          if (n === 3) seen = q.messages.map((m) => m.content ?? '').join('\n');
          return [call('read_file', { path: 'src/a.c' }), call('write_file', { path: 'src/a.c', content: 'int a = 2;\n' }), call('finish', { summary: 'a is 2' }), call('write_file', { path: 'src/a.c', content: 'int a = 2;\nint b = 3;\n' }), call('finish', { summary: 'a is 2, b is 3' })][n];
        },
      },
    ]);
    const { w, overlay } = make('m', {}, { inbox, onCheckpoint: (s) => snaps.push(s) });
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.match(seen, /Not finished yet: the user changed the request/);
    assert.match(seen, /\[Kurultay\] The user changed the request while you were working[\s\S]*\+ also set b to 3/);
    assert.equal(overlay.read('src/a.c'), 'int a = 2;\nint b = 3;\n');
    assert.deepEqual(inbox.unread(), [], 'the agent read the change');
    assert.ok(snaps.length >= 3, 'a snapshot after every step');
    assert.deepEqual(snaps[1].files, { 'src/a.c': 'int a = 2;\n' });
    assert.equal(snaps.at(-1)?.done, true);
    assert.equal(snaps.at(-1)?.files['src/a.c'], 'int a = 2;\nint b = 3;\n');
    assert.ok(r.interventions.includes('inbox'));
  });
});
