import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { AGENT_IDS } from '../../src/agents/specs.js';
import { isTooLong, leastWindow, smallWindow, tooLongText, type AgentWork } from '../../src/agents/window.js';

/** What a person reads when a model's context window is too small for an agent: before a run, and when a request did not fit. */

/** the words of a request that does not fit, as they came from the servers and the agents */
const SAID = {
  gateway: '400 This model\'s maximum context length is exceeded: about 23022 tokens, and the largest window of the models is 16384. Shorten the conversation (compact it) and send it again.',
  llama: '400 the request exceeds the available context size, try increasing it',
  llamaCounted: '400 request (23022 tokens) exceeds the available context size (16384 tokens), try increasing it',
  vllm: 'This model\'s maximum context length is 16384 tokens. However, you requested 23000 tokens (18904 in the messages, 4096 in the completion).',
  qwen: 'Context is too large to send safely after automatic compression. Estimated prompt tokens: 23427; hard limit: 16384; compression status: NOOP. Start a new session or reduce the resumed history before continuing.',
  opencode: 'Session too large to compact - context exceeds model limit even after stripping media',
};

describe('a context window too small for an agent, in words', () => {
  it('a request that did not fit: the window, what the agent needed and what to choose – not what the agent was told', () => {
    const text = 'The model\'s context window is 16K tokens, Qwen Code needs about 23K for this: choose OpenCode, which needs less, or a model with a larger window.';
    for (const said of [SAID.gateway, SAID.llamaCounted, SAID.vllm, SAID.qwen]) assert.equal(tooLongText('qwen', 'review', said, 16_384), text, said);
    // no number in them: what Kurultay knows of the model
    assert.equal(tooLongText('qwen', 'review', SAID.llama, 16_384), text.replace('about 23K', 'more'));
    assert.equal(tooLongText('qwen', 'review', SAID.llama), 'This is too long for the model\'s context window: choose a model with a larger window.');
    // OpenCode is named only to somebody who does not work with it, and only when it fits
    assert.equal(tooLongText('opencode', 'review', SAID.opencode, 8192), 'The model\'s context window is 8K tokens, OpenCode needs more for this: choose a model with a larger window.');
    assert.doesNotMatch(tooLongText('qwen', 'session', SAID.gateway.replace('16384', '8192'), 8192), /OpenCode/);
    // a request shorter than the window left no room for its answer: what is needed is never said as less than there is
    assert.match(tooLongText('qwen', 'review', SAID.gateway.replace('23022', '15000')), /window is 16K tokens, Qwen Code needs about 17K for this/);
  });

  it('it is known as too long, also in the words for the person (a part of a review is cut in two then); another error is not', () => {
    for (const said of Object.values(SAID)) {
      assert.ok(isTooLong(said), said);
      assert.ok(isTooLong(tooLongText('qwen', 'review', said, 16_384)), said);
      assert.ok(isTooLong(tooLongText('opencode', 'review', said)), said);
    }
    for (const said of ['Internal error', '401 Incorrect API key provided', 'the number of images (5) exceeds the maximum of 4', 'connect ECONNREFUSED 127.0.0.1:8080']) assert.equal(isTooLong(said), false, said);
  });

  it('before a run: nothing where the agent has room, a line where it only just works, and where it cannot it is not started', () => {
    const at = (agent: 'qwen' | 'opencode', work: AgentWork) => [8192, 10_240, 12_288, 16_384, 24_576, 32_768].map((w) => { const s = smallWindow(agent, work, w); return !s ? 'works' : s.stops ? 'cannot' : 'just'; });
    // (as measured with both agents)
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
