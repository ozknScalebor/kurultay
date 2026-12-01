import assert from 'node:assert/strict';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { AgentWorker } from '../../src/agent/worker.js';
import { Materializer, Overlay } from '../../src/agent/workspace.js';
import { ProjectIndex } from '../../src/index/project-index.js';
import { startMockServer, type MockModel, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { caps, config, isAgent, recordingBus, routerFor, tmpProject } from '../helpers.js';

const servers: MockServerHandle[] = [];
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

/** A worker against one mock model; `script` gets the number of agent requests so far (0-based). */
async function worker(script: (n: number, q: MockRequest) => MockReply | undefined, files: Record<string, string> = { 'src/a.c': 'int a = 1;\n' }, cfgOver: Record<string, unknown> = {}, capsOver: Record<string, unknown> = {}) {
  let n = 0;
  const mock: MockModel = { id: 'm', quality: 'good', tools: true, ctx: 65536, handler: (q) => (isAgent(q.messages) ? script(n++, q) : undefined) };
  const s = await startMockServer([mock]);
  servers.push(s);
  const root = tmpProject(files);
  const cfg = config({ endpoints: [{ name: 'e', baseUrl: s.url }], orchestrator: { maxStepsPerWorker: 12 }, ...cfgOver });
  const bus = recordingBus();
  const router = routerFor(cfg, [caps('m', 'e', { nativeTools: true, ...capsOver })], bus);
  const index = new ProjectIndex(root, join(root, '.kurultay'));
  index.build();
  const overlay = new Overlay('w1', root);
  const w = new AgentWorker({ id: 'w1', task: 'change a to 2', context: 'ctx', model: 'm@e', overlay }, router, cfg, { index, materializer: new Materializer(root, join(root, '.kurultay')), root, bus });
  return { w, overlay, bus, root };
}

const call = (name: string, args: Record<string, unknown>): MockReply => ({ toolCall: { name, args } });

describe('v0.3.0 – worker', () => {
  it('a reply that loops is cut, the model is told so, and the work goes on', async () => {
    const seen: string[] = [];
    const { w, overlay } = await worker((n, q) => {
      seen.push(String(q.messages[q.messages.length - 1]?.content ?? ''));
      return [
        { content: 'Let me think. ' + 'I should read the file src/a.c before editing it. '.repeat(300) },
        call('read_file', { path: 'src/a.c' }),
        call('edit_file', { path: 'src/a.c', old_text: 'int a = 1;', new_text: 'int a = 2;' }),
        call('finish', { summary: 'done' }),
      ][n];
    });
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(overlay.read('src/a.c'), 'int a = 2;\n');
    assert.ok(r.interventions.includes('warn:repetition'));
    assert.match(seen[1], /repeating the same text and was cut off/);
    const looped = (r.transcript ?? []).find((m) => m.role === 'assistant' && (m.content ?? '').startsWith('Let me think.'));
    assert.ok(looped && looped.content!.length < 2000, 'the loop is not kept in the context');
  });

  it('three looping replies in a row stop the worker', async () => {
    const { w } = await worker(() => ({ content: 'Hmm, the value could be wrong somewhere here. '.repeat(300) }));
    const r = await w.run();
    assert.equal(r.status, 'failed');
    assert.match(r.summary, /repeated itself 3 times/);
  });
});

describe('v0.3.0 – edit format per model', () => {
  it('a model whose edit_file calls keep missing is offered replace_lines, and it works', async () => {
    const toolsAt: string[][] = [];
    const { w, overlay } = await worker((n, q) => {
      toolsAt.push(((q.body.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name));
      return [
        call('read_file', { path: 'src/a.c' }),
        call('edit_file', { path: 'src/a.c', old_text: 'int a = 01;', new_text: 'int a = 2;' }),
        call('read_file', { path: 'src/a.c' }),
        call('edit_file', { path: 'src/a.c', old_text: 'int  a = 01 ;', new_text: 'int a = 2;' }),
        call('replace_lines', { path: 'src/a.c', start_line: 1, end_line: 1, first_line: 'int a = 1;', new_text: 'int a = 2;' }),
        call('finish', { summary: 'done' }),
      ][n];
    });
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.equal(overlay.read('src/a.c'), 'int a = 2;\n');
    assert.ok(!toolsAt[0].includes('replace_lines'), 'hidden at first');
    assert.ok(toolsAt[4].includes('replace_lines'), 'offered after two misses');
    assert.ok(r.interventions.includes('edit-format:lines'));
  });

  it('a model that edits well never sees replace_lines', async () => {
    const tools: string[][] = [];
    const { w } = await worker((n, q) => {
      tools.push(((q.body.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name));
      return [call('read_file', { path: 'src/a.c' }), call('edit_file', { path: 'src/a.c', old_text: 'int a = 1;', new_text: 'int a = 2;' }), call('finish', { summary: 'done' })][n];
    });
    const r = await w.run();
    assert.equal(r.status, 'done');
    assert.ok(tools.every((t) => !t.includes('replace_lines')));
  });

  it('editFormat "lines" offers replace_lines from the start', async () => {
    const tools: string[][] = [];
    const { w } = await worker(
      (n, q) => {
        tools.push(((q.body.tools ?? []) as Array<{ function: { name: string } }>).map((t) => t.function.name));
        return [call('replace_lines', { path: 'src/a.c', start_line: 1, end_line: 1, first_line: 'int a = 1;', new_text: 'int a = 2;' }), call('finish', { summary: 'done' })][n];
      },
      undefined,
      { tools: { editFormat: 'lines' } },
    );
    assert.equal((await w.run()).status, 'done');
    assert.ok(tools[0].includes('replace_lines') && tools[0].includes('edit_file'));
  });
});
