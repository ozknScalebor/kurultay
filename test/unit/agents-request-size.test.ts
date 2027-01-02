/** How long an agent's request is for a model's server (src/agents/request-size.ts). */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { forItsAnswer, refusedAt } from '../../src/agents/request-size.js';

describe('how long a request is', () => {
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
      ["The input (40001 tokens) is longer than the model's context length (32768 tokens).", 40_001, 32_768],
      // (TGI, llama.cpp)
      ['Input validation error: `inputs` tokens + `max_new_tokens` must be <= 32768. Given: 22419 `inputs` tokens and 16334 `max_new_tokens`', 22_419, 32_768],
      ['{"error":{"code":400,"message":"request (40001 tokens) exceeds the available context size (32768 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":40001,"n_ctx":32768}}', 40_001, 32_768],
    ] as const) assert.deepEqual(refusedAt(`HTTP 400 (m@a): ${words}`), { has, most }, words);
    // (it stopped counting where nothing has room any more: it is that long, or longer)
    for (const [words, has, most] of [
      ["This model's maximum context length is 32768 tokens. However, your prompt contains at least 32769 input tokens, which exceeds this limit even without any output tokens.", 32_769, 32_768],
      ["This model's maximum context length is 32768 tokens. However, you requested 16334 output tokens and your prompt contains at least 16435 input tokens, for a total of at least 32769 tokens. Please reduce the length of the input prompt or the number of requested output tokens.", 16_435, 32_768],
      ["You passed 16435 input tokens and requested 16334 output tokens. However, the model's context length is only 32768 tokens, resulting in a maximum input length of 16434 tokens. Please reduce the length of the input prompt.", 16_435, 32_768],
      // (LM Studio: what it is to keep is a part of it)
      ['Trying to keep the first 33155 tokens when context the overflows. However, the model is loaded with context length of only 32768 tokens, which is not enough.', 33_155, 32_768],
      ['The number of tokens to keep from the initial prompt is greater than the context length (n_keep: 33155 >= n_ctx: 32768).', 33_155, 32_768],
    ] as const) assert.deepEqual(refusedAt(`HTTP 400 (m@a): ${words}`), { has, most, least: true }, words);
    // (no count: it counted letters, or says nothing)
    for (const none of [
      "This model's maximum context length is 32768 tokens. However, your prompt contains 900000 characters (more than 524288 characters, which is the upper bound for 32768 input tokens). Please reduce the length of the input prompt.",
      'Context size has been exceeded.', "This model's maximum context length is 32768 tokens.",
    ]) assert.equal(refusedAt(none), undefined, none);
  });

  it('… and whether a shorter answer would help: only where the words speak of one, and not where the request is too long by itself', () => {
    for (const words of [
      "This model's maximum context length is 32768 tokens. However, you requested 16334 output tokens and your prompt contains at least 16435 input tokens, for a total of at least 32769 tokens.",
      "'max_tokens' or 'max_completion_tokens' is too large: 16334. This model's maximum context length is 32768 tokens and your request has 22419 input tokens (16334 > 32768 - 22419).",
      'Requested token count exceeds the model\'s maximum context length of 32768 tokens. You requested a total of 38753 tokens: 22419 tokens from the input messages and 16334 tokens for the completion.',
      'Input validation error: `inputs` tokens + `max_new_tokens` must be <= 32768. Given: 22419 `inputs` tokens and 16334 `max_new_tokens`',
    ]) assert.equal(forItsAnswer(words), true, words);
    for (const words of [
      "This model's maximum context length is 32768 tokens. However, your prompt contains at least 32769 input tokens, which exceeds this limit even without any output tokens.",
      "The input (40001 tokens) is longer than the model's context length (32768 tokens).", 'Context size has been exceeded.', 'request (40001 tokens) exceeds the available context size (32768 tokens), try increasing it',
    ]) assert.equal(forItsAnswer(words), false, words);
  });
});
