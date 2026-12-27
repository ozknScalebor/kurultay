import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyReplacement, parseSearchReplace, EditError } from '../../src/probe/edits.js';
import { readStream, classifyHttp } from '../../src/llm/client.js';
import { computeRoleScores } from '../../src/llm/models.js';
import { parseConfig, ConfigError } from '../../src/config.js';
import { evaluateCodingAnswer, CODING_TASKS, EDIT_TASKS, evaluateEditAnswer } from '../../src/probe/bench.js';
import { extractJson, stripThinking } from '../../src/util/text.js';
import { Semaphore, mapLimit } from '../../src/util/async.js';

describe('edits', () => {
  it('applies exact replacement', () => {
    assert.equal(applyReplacement('a\nb\nc', 'b', 'B'), 'a\nB\nc');
  });
  it('tolerates indentation differences and re-indents', () => {
    const file = 'class A {\n    void f() {\n        x = 1;\n    }\n}';
    const out = applyReplacement(file, 'void f() {\n    x = 1;\n}', 'void f() {\n    x = 2;\n}');
    assert.equal(out, 'class A {\n    void f() {\n        x = 2;\n    }\n}');
  });
  it('rejects ambiguous matches and gives a hint for misses', () => {
    assert.throws(() => applyReplacement('x\nx', 'x', 'y'), EditError);
    assert.throws(() => applyReplacement('int read_raw(int ch);', 'int read_raw(int channel);', ''), /Closest match/);
  });
  it('parses SEARCH/REPLACE blocks with file paths', () => {
    const b = parseSearchReplace('src/a.c\n<<<<<<< SEARCH\nold\n=======\nnew\n>>>>>>> REPLACE\n');
    assert.deepEqual(b, [{ path: 'src/a.c', search: 'old', replace: 'new' }]);
  });
});

describe('llm client', () => {
  it('parses SSE content, reasoning, tool call deltas and usage', async () => {
    const chunks = [
      { choices: [{ delta: { reasoning_content: 'hmm' } }] },
      { choices: [{ delta: { content: 'Hel' } }] },
      { choices: [{ delta: { content: 'lo' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'read_', arguments: '{"pa' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'file', arguments: 'th":"x"}' } }] }, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
    ];
    const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
    const stream = new ReadableStream<Uint8Array>({
      start(ctrl) {
        const enc = new TextEncoder().encode(text);
        for (let i = 0; i < enc.length; i += 7) ctrl.enqueue(enc.slice(i, i + 7)); // split mid-line
        ctrl.close();
      },
    });
    const r = await readStream(stream, Date.now(), 'm@e');
    assert.equal(r.content, 'Hello');
    assert.equal(r.thinking, 'hmm');
    assert.equal(r.toolCalls[0].function.name, 'read_file');
    assert.equal(r.toolCalls[0].function.arguments, '{"path":"x"}');
    assert.equal(r.usage.completionTokens, 5);
    assert.equal(r.finishReason, 'tool_calls');
  });
  it('classifies context-length errors', () => {
    assert.equal(classifyHttp(400, "This model's maximum context length is 8192 tokens", 'm').kind, 'context_length');
    // (llama.cpp, its words alone: behind a proxy)
    assert.equal(classifyHttp(400, 'request (40000 tokens) exceeds the available context size (32768 tokens), try increasing it', 'm').kind, 'context_length');
    assert.equal(classifyHttp(503, 'loading', 'm').kind, 'server');
    assert.equal(classifyHttp(401, 'no', 'm').kind, 'auth');
  });
});

describe('probe benchmark', () => {
  it('scores correct and wrong answers', () => {
    const roman = CODING_TASKS.find((t) => t.id === 'roman')!;
    assert.equal(evaluateCodingAnswer(roman, '```js\nfunction toRoman(n){return "I"}\n```') < 0.5, true);
    const crc = CODING_TASKS.find((t) => t.id === 'crc')!;
    const good = 'function crc8(b){let c=0;for(const x of b){c^=x;for(let i=0;i<8;i++)c=c&0x80?((c<<1)^7)&255:(c<<1)&255}return c}';
    assert.equal(evaluateCodingAnswer(crc, good), 1);
    assert.equal(evaluateCodingAnswer(crc, 'while(true){}'), 0);
    const ed = EDIT_TASKS[1];
    assert.equal(evaluateEditAnswer(ed, `${ed.path}\n<<<<<<< SEARCH\nbool Queue::pop(Item &out) {\n=======\nbool Queue::pop(Item &out) {\n    if (count_ == 0) return false;\n>>>>>>> REPLACE`), 1);
  });
  it('computes role scores in range', () => {
    const r = computeRoleScores({ contextWindow: 131072, nativeTools: true, tokensPerSec: 50, codingScore: 0.8, editScore: 0.7, instructionScore: 0.9, thinking: false }, 100);
    for (const v of Object.values(r)) assert.ok(v >= 0 && v <= 1);
  });
});

describe('config, rules, planner, utils', () => {
  it('interpolates env vars and validates', () => {
    process.env.K_TEST_KEY = 'secret';
    const c = parseConfig({ endpoints: [{ name: 'a', baseUrl: 'http://x:1/v1/', apiKey: '${K_TEST_KEY}' }] });
    assert.equal(c.endpoints[0].apiKey, 'secret');
    assert.equal(c.endpoints[0].baseUrl, 'http://x:1/v1');
    assert.equal(c.orchestrator.maxIterations, 4);
    assert.throws(() => parseConfig({ endpoints: [] }), ConfigError);
  });
  it('extracts JSON from messy LLM output', () => {
    assert.deepEqual(extractJson('<think>x</think>Sure:\n```json\n{"a": [1,2,],}\n```'), { a: [1, 2] });
    assert.deepEqual(extractJson('prefix {"k": "v {not} end"} suffix'), { k: 'v {not} end' });
    assert.equal(stripThinking('<think>abc</think>done').content, 'done');
  });
  it('semaphore bounds concurrency', async () => {
    const s = new Semaphore(2);
    let active = 0;
    let peak = 0;
    await mapLimit([1, 2, 3, 4, 5, 6], 6, () =>
      s.run(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
      }),
    );
    assert.equal(peak, 2);
  });
});
