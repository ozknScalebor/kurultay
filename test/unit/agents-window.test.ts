import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { AGENT_IDS, type AgentId } from '../../src/agents/specs.js';
import { leastWindow, saysNoReason, smallWindow, tooLongText, type AgentWork } from '../../src/agents/window.js';
import { classifyHttp, isTooLong } from '../../src/llm/client.js';

/** What a person reads when a model's context window is too small for an agent: before a run, and when a request did not fit. */

/** the words of a request that does not fit, as they came from the servers and the agents */
const SAID = {
  gateway: '400 This model\'s maximum context length is exceeded: about 23022 tokens, and the largest window of the models is 16384. Shorten the conversation (compact it) and send it again.',
  llama: '400 the request exceeds the available context size, try increasing it',
  llamaCounted: '400 request (23022 tokens) exceeds the available context size (16384 tokens), try increasing it',
  vllm: 'This model\'s maximum context length is 16384 tokens. However, you requested 23000 tokens (18904 in the messages, 4096 in the completion).',
  qwen: 'Context is too large to send safely after automatic compression. Estimated prompt tokens: 23427; hard limit: 16384; compression status: NOOP. Start a new session or reduce the resumed history before continuing.',
  // (its slots share one context)
  llamaFull: '400 This model\'s maximum context length is exceeded: HTTP 500 (qwen3@main): {"error":{"code":500,"message":"Context size has been exceeded.","type":"server_error"}}. Shorten the conversation (compact it) and send it again.',
  tgi: '422 Input validation error: `inputs` tokens + `max_new_tokens` must be <= 16384. Given: 15000 `inputs` tokens and 4096 `max_new_tokens`',
  opencode: 'Session too large to compact - context exceeds model limit even after stripping media',
};

describe('a context window too small for an agent, in words', () => {
  it('a request that did not fit: the window, what the agent needed and what to choose – not what the agent was told', () => {
    const text = 'The model\'s context window is 16K tokens, Qwen Code needs about 23K for this: choose OpenCode, which needs less, or a model with a larger window.';
    for (const said of [SAID.gateway, SAID.llamaCounted, SAID.vllm, SAID.qwen]) assert.equal(tooLongText('qwen', 'review', said, 16_384), text, said);
    // no number in them: what Kurultay knows of the model, and the reason as it was given
    const llama = ' The reason given: “the request exceeds the available context size, try increasing it”';
    assert.equal(tooLongText('qwen', 'review', SAID.llama, 16_384), text.replace('about 23K', 'more') + llama);
    assert.equal(tooLongText('qwen', 'review', SAID.llama), `This is too long for the model's context window: choose a model with a larger window.${llama}`);
    assert.equal(tooLongText('qwen', 'review', SAID.llamaFull, 16_384), `${text.replace('about 23K', 'more')} The reason given: “Context size has been exceeded.”`);
    // OpenCode is named only to somebody who does not work with it, and only when it fits
    assert.equal(tooLongText('opencode', 'review', SAID.opencode, 8192), `The model's context window is 8K tokens, OpenCode needs more for this: choose a model with a larger window. The reason given: “${SAID.opencode}”`);
    assert.doesNotMatch(tooLongText('qwen', 'session', SAID.gateway.replace('16384', '8192'), 8192), /OpenCode/);
    // a request shorter than the window left no room for its answer: what is needed is never said as less than there is
    assert.match(tooLongText('qwen', 'review', SAID.gateway.replace('23022', '15000')), /window is 16K tokens, Qwen Code needs about 17K for this/);
  });

  it('what Claude Code says without the reason is known from what it says with one', () => {
    for (const said of ['prompt is too long:', 'Prompt is too long', 'prompt is too long: this conversation is a single exchange and cannot be compacted — the request size comes mostly from system prompt, tool definitions, or attachments.']) assert.ok(saysNoReason(said), said);
    for (const said of ['prompt is too long: prompt tokens: 40000', 'prompt is too long: the conversation goes round in circles (a.ts)', SAID.gateway, SAID.llama, SAID.vllm]) assert.ok(!saysNoReason(said), said);
  });

  it('an agent that went round in circles in its window: what it read again and again, and what to do', () => {
    const said = 'Internal error: The agent goes round in circles (radio.cpp): the context window is shortened again and again, and nothing new is done';
    assert.equal(tooLongText('opencode', 'session', said, 32_768), 'OpenCode went round in circles, so Kurultay ended the turn: it read radio.cpp again and again, and each time its conversation became too long for the model\'s context window (32K tokens) and was shortened before anything came of it. Ask for the work in smaller parts – some lines or some functions at a time –, or choose a model with a larger window.');
    assert.match(tooLongText('opencode', 'session', said.replace('radio.cpp', '')), /ended the turn: each time its conversation .* context window and was shortened/);
  });

  it('it is known as too long, also in the words for the person (a part of a review is cut in two then); another error is not', () => {
    for (const said of Object.values(SAID)) {
      assert.ok(isTooLong(said), said);
      assert.ok(isTooLong(tooLongText('qwen', 'review', said, 16_384)), said);
      assert.ok(isTooLong(tooLongText('opencode', 'review', said)), said);
    }
    for (const said of ['Internal error', '401 Incorrect API key provided', 'the number of images (5) exceeds the maximum of 4', 'connect ECONNREFUSED 127.0.0.1:8080']) assert.equal(isTooLong(said), false, said);
    // … nor another limit: of tokens in a time, of the answer, the tools, the body
    for (const [status, said] of [
      [429, 'Too many tokens, please wait before trying again.'], [400, 'Rate limit: too many tokens per minute'], [400, 'The requested max_tokens (8192) exceeds the maximum output tokens (4096)'], [400, 'max output tokens (8192) exceeds the maximum'],
      [400, 'number of tools (140) exceeds the maximum of 128'], [413, 'Request body exceeds the maximum size of 10MB'], [400, 'Input image size exceeds the maximum'],
    ] as const) {
      assert.equal(isTooLong(said), false, said);
      assert.equal(isTooLong(`${status} HTTP ${status} (qwen3@main): {"error":{"message":"${said}"}}`), false, said);
      assert.equal(classifyHttp(status, said, 'qwen3@main').kind, status === 429 ? 'rate_limit' : 'bad_request', said);
    }
    // … and a server that says so with a 500 is not one that is broken
    assert.equal(classifyHttp(500, '{"error":{"code":500,"message":"Context size has been exceeded.","type":"server_error"}}', 'qwen3@main').kind, 'context_length');
  });

  it('before a run: nothing where the agent has room, a line where it only just works, and where it cannot it is not started', () => {
    const at = (agent: AgentId, work: AgentWork) => [8192, 10_240, 12_288, 16_384, 24_576, 32_768].map((w) => { const s = smallWindow(agent, work, w); return !s ? 'works' : s.stops ? 'cannot' : 'just'; });
    // (as measured with each agent)
    assert.deepEqual(at('claude', 'review'), ['just', 'just', 'just', 'works', 'works', 'works']);
    assert.deepEqual(at('claude', 'session'), ['cannot', 'cannot', 'cannot', 'just', 'just', 'works']);
    assert.deepEqual(at('qwen', 'review'), ['cannot', 'just', 'just', 'works', 'works', 'works']);
    assert.deepEqual(at('qwen', 'session'), ['cannot', 'cannot', 'cannot', 'just', 'works', 'works']);
    assert.deepEqual(at('opencode', 'review'), ['just', 'just', 'just', 'works', 'works', 'works']);
    assert.deepEqual(at('opencode', 'session'), ['cannot', 'cannot', 'just', 'just', 'works', 'works']);
    for (const agent of AGENT_IDS) for (const work of ['session', 'review'] as const) {
      const w = leastWindow(agent, work);
      assert.equal(smallWindow(agent, work, w - 1)?.stops, true);
      // one line, and never "is 15K, needs 15K"
      const [, has, needs] = /window is (\d+)K tokens, .* needs about (\d+)K for a (?:session|review): choose /.exec(smallWindow(agent, work, w - 1)!.text) ?? [];
      assert.ok(Number(needs) > Number(has), smallWindow(agent, work, w - 1)!.text);
    }
  });
});
