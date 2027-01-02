/**
 * How long a request is for a model's server before it has counted it (src/agents/request-size.ts): what an answer has
 * room for, and how much of a conversation is cut for its summary, goes by that.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { cutLast } from '../../src/agents/messages-api.js';
import { atMost, countOf, fitted, refusedAt, sizeOf, type Count, type Size } from '../../src/agents/request-size.js';
import { IMAGE_TOKENS } from '../../src/llm/images.js';

/** tokenizers as they are: what a letter takes of a token */
const TOKENIZERS: Record<string, (c: string) => number> = {
  // (Chinese letters, digits one by one, other letters than a to z)
  usual: (c) => (c >= '\u3000' ? 0.75 : /\d/.test(c) ? 1 : c < '\u0080' ? 0.25 : 0.5),
  'an older one': (c) => (c >= '\u3000' ? 1.3 : /\d/.test(c) ? 1 : c < '\u0080' ? 0.29 : 0.9),
  'a new one': (c) => (c >= '\u3000' ? 0.6 : /\d/.test(c) ? 0.4 : c < '\u0080' ? 0.22 : 0.4),
};
const TEXTS: Record<string, (i: number, n: number) => string> = {
  words: (i, n) => `line ${i}: some words that are here to be read by the model. `.repeat(n),
  code: (i, n) => `  if (x.at(${i}) !== undefined) { rows.push({ id: x.id, name: 'a' }); }\n`.repeat(n),
  numbers: (i, n) => `${i * 7919} 104729 48213 99182 71823 `.repeat(n),
  Chinese: (i, n) => `这是文件${i}的内容，里面有一些需要模型阅读的文字和说明内容。`.repeat(n * 2),
  Turkish: (i, n) => `Bu dosyanın ${i}. satırı: çalışmadığı için değiştirildi, şimdi güncel ölçülere göre. `.repeat(n),
};
const picture = { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } };
const tools = JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ type: 'function', function: { name: `Tool${i}`, description: 'What this tool does, and when it is of use. '.repeat(20), parameters: { type: 'object', properties: { path: { type: 'string' } } } } })));
const conversation = (text: (i: number, n: number) => string, steps: number, pictures = 0): unknown[] => [
  { role: 'system', content: 'You are an agent that works in the folder of a project. '.repeat(200) },
  { role: 'user', content: [...Array.from({ length: pictures }, () => picture), { type: 'text', text: 'Read them' }] },
  ...Array.from({ length: steps }, (_, i) => [{ role: 'assistant', content: null, tool_calls: [{ id: `c${i}`, type: 'function', function: { name: 'Tool1', arguments: `{"path":"/f${i}"}` } }] }, { role: 'tool', tool_call_id: `c${i}`, content: text(i, 60) }]).flat(),
];
/** … as a server with this tokenizer counts it, a picture so many tokens */
const real = (messages: unknown[], tokenizer: (c: string) => number, picture = 0): number => {
  const texts = (m: { content?: unknown; tool_calls?: unknown }): string => `${typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p: { text?: string }) => p.text ?? '').join('\n') : ''}${m.tool_calls ? JSON.stringify(m.tool_calls) : ''}`;
  const pictures = messages.flatMap((m) => (Array.isArray((m as { content?: unknown }).content) ? (m as { content: Array<{ type: string }> }).content.filter((p) => p.type === 'image_url') : [])).length;
  return Math.ceil([...messages.map((m) => texts(m as never)).join('') + tools].reduce((n, c) => n + tokenizer(c), 0) + messages.length * 4 + pictures * picture);
};
const WINDOW = 65_536;

describe('how long a request is for a model', () => {
  it('of one a server has counted, what comes after it is known well: never less than it takes, and not much more', () => {
    for (const [kind, tokenizer] of Object.entries(TOKENIZERS)) for (const [name, text] of Object.entries(TEXTS)) {
      let last: Count | undefined;
      for (let steps = 1; steps <= 12; steps++) {
        const size = sizeOf(conversation(text, steps), tools);
        const has = real(conversation(text, steps), tokenizer);
        if (last && last.real > 9000) {
          const is = atMost(size, last, 'm', WINDOW);
          assert.ok(is >= has && is <= has * 1.3 + WINDOW / 100, `${kind}, ${name}, ${steps}: ${Math.round(is)} for ${has}`);
        }
        last = countOf(size, 'm', has, last) ?? last;
      }
      assert.ok(last, `${kind}, ${name}`);
      // what is left of it when much goes, too
      const half = conversation(text, 6);
      const is = atMost(sizeOf(half, tools), last, 'm', WINDOW);
      const has = real(half, tokenizer);
      assert.ok(is >= has && is <= has * 1.45 + WINDOW / 100, `${kind}, ${name}, half of it: ${Math.round(is)} for ${has}`);
    }
  });

  it('another model counts in its own way, but what one found dense is that for it, too', () => {
    for (const [name, text] of Object.entries(TEXTS)) {
      const all = conversation(text, 10);
      const size = sizeOf(all, tools);
      let last: Count | undefined;
      for (let steps = 1; steps <= 10; steps++) last = countOf(sizeOf(conversation(text, steps), tools), 'm', real(conversation(text, steps), TOKENIZERS.usual!), last) ?? last;
      const has = real(all, TOKENIZERS.usual!);
      const is = atMost(size, last, 'other', WINDOW);
      assert.ok(is >= has && is <= has * 1.5, `${name}: ${Math.round(is)} for ${has}`);
    }
  });

  it('pictures are not taken for text, nor text for pictures', () => {
    for (const each of [85, 300, 1500, 5100]) {
      const all = (steps: number): unknown[] => conversation(TEXTS.words!, steps, 5);
      let last: Count | undefined;
      for (const steps of [0, 1]) last = countOf(sizeOf(conversation(TEXTS.words!, steps), tools), 'm', real(conversation(TEXTS.words!, steps), TOKENIZERS.usual!), last) ?? last;
      for (const steps of [1, 2]) last = countOf(sizeOf(all(steps), tools), 'm', real(all(steps), TOKENIZERS.usual!, each), last) ?? last;
      for (const steps of [3, 10]) {
        const has = real(all(steps), TOKENIZERS.usual!, each);
        const is = atMost(sizeOf(all(steps), tools), last, 'm', WINDOW);
        assert.ok(is >= has && is <= has * 1.25 + WINDOW / 100, `${each}, ${steps}: ${Math.round(is)} for ${has}`);
      }
      // … and without them: they are gone with what they took at least
      const none = sizeOf(conversation(TEXTS.words!, 2), tools);
      assert.ok(atMost(none, last, 'm', WINDOW) >= real(conversation(TEXTS.words!, 2), TOKENIZERS.usual!));
    }
    assert.equal(sizeOf([{ role: 'user', content: [picture, picture] }]).pictures, 2);
    assert.ok(sizeOf([{ role: 'user', content: [picture, picture] }]).tokens >= 2 * IMAGE_TOKENS);
  });

  it('a count one cannot go by is none: nothing, a few tokens, many times as many – or a request that was not weighed', () => {
    const size = sizeOf(conversation(TEXTS.words!, 3), tools);
    for (const no of [0, 5, size.tokens * 0.5, size.tokens * 4.5]) assert.equal(countOf(size, 'm', no), undefined, String(no));
    for (const yes of [size.tokens * 0.65, size.tokens, size.tokens * 3.9]) assert.equal(countOf(size, 'm', yes)?.real, yes);
    assert.equal(countOf({ ...size, weight: 0 }, 'm', size.tokens), undefined);
    // none: a tenth more than the estimate at least, and what numbers usually take
    assert.ok(atMost(size, undefined, 'm', WINDOW) >= size.tokens * 1.1);
    const numbers = sizeOf(conversation(TEXTS.numbers!, 10), tools);
    assert.ok(atMost(numbers, undefined, 'm', WINDOW) > numbers.tokens * 1.5);
  });

  it('a server that refuses a request says how long it was: in the words of each of them', () => {
    for (const [words, has, most] of [
      // (vLLM, as it was for years, later, and now)
      ["This model's maximum context length is 32768 tokens. However, you requested 38753 tokens (22419 in the messages, 16334 in the completion). Please reduce the length of the messages or completion.", 22_419, 32_768],
      ["'max_tokens' or 'max_completion_tokens' is too large: 16334. This model's maximum context length is 32768 tokens and your request has 22419 input tokens (16334 > 32768 - 22419).", 22_419, 32_768],
      ["This model's maximum context length is 32768 tokens. However, your prompt contains 40001 input tokens, which exceeds this limit even without any output tokens. Please reduce the length of the input prompt.", 40_001, 32_768],
      ["You passed 22419 input tokens and requested 16334 output tokens. However, the model's context length is only 32768 tokens, resulting in a maximum input length of 16434 tokens", 22_419, 32_768],
      ["Input length (40001) exceeds model's maximum context length (32768).", 40_001, 32_768],
      // (OpenAI, with its tools)
      ["This model's maximum context length is 128000 tokens. However, you requested 130000 tokens (120000 in the messages, 1900 in the functions, 8100 in the completion).", 121_900, 128_000],
      // (SGLang)
      ["Requested token count exceeds the model's maximum context length. This model's maximum context length is 32768 tokens on this server. You requested a total of 38753 tokens: 22419 tokens from the input messages and 16334 tokens for the completion.", 22_419, 32_768],
      ["Requested token count exceeds the model's maximum context length of 32768 tokens. You requested a total of 38753 tokens: 22419 tokens from the input messages and 16334 tokens for the completion.", 22_419, 32_768],
      ["Input length (40001 tokens) exceeds the maximum allowed length (32762 tokens). This model's maximum context length is 32762 tokens on this server.", 40_001, 32_762],
      // (TGI, llama.cpp)
      ['Input validation error: `inputs` tokens + `max_new_tokens` must be <= 32768. Given: 22419 `inputs` tokens and 16334 `max_new_tokens`', 22_419, 32_768],
      ['{"error":{"code":400,"message":"request (40001 tokens) exceeds the available context size (32768 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":40001,"n_ctx":32768}}', 40_001, 32_768],
    ] as const) assert.deepEqual(refusedAt(`HTTP 400 (m@a): ${words}`), { has, most }, words);
    // (no count: it stopped counting there, it counted letters, or says nothing)
    for (const none of [
      "This model's maximum context length is 32768 tokens. However, your prompt contains at least 32769 input tokens, which exceeds this limit even without any output tokens.",
      "This model's maximum context length is 32768 tokens. However, your prompt contains 900000 characters (more than 524288 characters, which is the upper bound for 32768 input tokens). Please reduce the length of the input prompt.",
      'Context size has been exceeded.', "This model's maximum context length is 32768 tokens.",
    ]) assert.equal(refusedAt(none), undefined, none);
  });

  it('a conversation is cut until it fits, and not by more than it takes', () => {
    for (const [name, text] of Object.entries(TEXTS)) for (const most of [30_000, 14_000]) {
      const all = conversation(text, 20);
      const over = (size: Size): number => size.weight - most;
      let times = 0;
      const now = fitted(all, tools, over, (messages, by) => { times++; assert.equal(messages, all, 'always the whole ones'); return cutLast(messages, by); });
      const { weight } = sizeOf(now, tools);
      assert.ok(weight <= most && weight > most * 0.96, `${name}: ${weight} of ${most}`);
      assert.ok(times > 0 && times <= 8, `${name}: ${times}`);
    }
    // one that fits stays as it is; one of which nothing can be cut ends, too
    const all = conversation(TEXTS.words!, 3);
    assert.equal(fitted(all, tools, () => -5, () => assert.fail('cut')), all);
    let times = 0;
    assert.equal(fitted(all, tools, () => 5, (messages) => { times++; return messages; }), all);
    assert.ok(times <= 2, String(times));
    // … and of what fits once the last is kept that did
    const short = fitted(all, tools, (size) => size.weight - 6000, (messages, by) => (by > 8000 ? messages : cutLast(messages, by)));
    assert.ok(sizeOf(short, tools).weight <= sizeOf(all, tools).weight);
  });
});
