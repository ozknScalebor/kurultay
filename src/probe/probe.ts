import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { EndpointConfig, KurultayConfig } from '../config.js';
import { OpenAICompatClient, clientFor } from '../llm/client.js';
import { knownContextWindow } from '../llm/known-windows.js';
import { computeRoleScores, defaultCapabilities, NON_CHAT_MODEL, type CapabilitiesFile, type ModelCapabilities } from '../llm/models.js';
import { imageRefusal, serverWords } from '../llm/images.js';
import { LlmError, type ChatRequest, type ChatResult, type ToolSpec } from '../llm/types.js';
import { TEST_NUMBER, TEST_PICTURE } from './test-picture.js';
import { RateLimiter, abortAfter, errorMessage, mapLimit, sleep } from '../util/async.js';
import type { EventBus } from '../util/events.js';
import { tryExtractJson } from '../util/text.js';
import { CODING_TASKS, EDIT_TASKS, editTaskPrompt, evaluateCodingAnswer, evaluateEditAnswer, evaluateToolEdit, evaluateWholeAnswer, toolTaskPrompt, wholeTaskPrompt, type EditFormat } from './bench.js';
import { presetBody, presetFor } from '../llm/presets.js';
import { withNoThink } from '../llm/router.js';

/** the edit tool the edit-format test offers (the tool call format) */
const EDIT_FILE_SPEC: ToolSpec = {
  type: 'function',
  function: {
    name: 'edit_file',
    description: 'Replace an exact snippet in a file. old_text must match the file (copy it from read_file without line numbers) and be unique unless replace_all=true.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' }, replace_all: { type: 'boolean' } },
      required: ['path', 'old_text', 'new_text'],
    },
  },
};

export interface ProbeOptions {
  /** full measurement: context ladder up to 256k, concurrency up to 16, every benchmark task */
  deep?: boolean;
  /** connectivity + features only (no benchmark) */
  quick?: boolean;
  /**
   * The fewest requests that keep the work safe (about 4 per model): reachability, speed, tool
   * calling and JSON mode. Instruction checks and the context ladder are skipped – the window
   * comes from the server, the model family table or 32k. For a bench, CI, or a first start.
   */
  minimal?: boolean;
  /**
   * With `minimal`: three requests per model – one streamed answer (does it answer, first token, speed), a tool call and
   * a small picture. JSON mode is not measured. For the quick test, which shows no more than that.
   */
  twoSteps?: boolean;
  /** base delay between reachability retries while a model is loading (default 1000 ms) */
  retryDelayMs?: number;
  /** how long one request may take (default 120 s) */
  requestTimeoutMs?: number;
  /**
   * A request that gets no answer in requestTimeoutMs is sent once more; a second one without an
   * answer ends the model's test: it does not answer now, its other steps are skipped (the quick
   * test, which must say so in a minute, not after every step has waited its time). Default:
   * retried like any request, measured on.
   */
  timeoutEndsTest?: boolean;
  /**
   * The most one model's test may take (the quick test): past it the model's test ends where it is and the next
   * model of its server is tested – a model that answers but very slowly, or a server that holds the request, does
   * not hold the test of the others. Not reached: no answer now (red); reached after it answered: slow – the steps
   * not done are not measured.
   */
  modelLimitMs?: number;
  signal?: AbortSignal;
  /** probe only these models (keys "model@endpoint"); others are left out of the result */
  only?: (key: string) => boolean;
  /** called before every step: the console prints one tidy line per model */
  onStep?: (key: string, step: string, index: number, total: number) => void;
  /** apply the publishers' recommended sampling in the benchmarks (default true; config llm.samplingPresets) */
  presets?: boolean;
  /** base wait after a 429 (default 10 s; doubles per attempt, Retry-After wins) */
  rateLimitDelayMs?: number;
  /** requests-per-minute limiter of the endpoint's key (set by probeAll from endpoint.requestsPerMinute) */
  limiter?: RateLimiter;
}

/** Benchmark tasks per level: standard probes keep it short (a few minutes per model at most). */
const STANDARD_TASKS = 2;

const WEATHER_TOOL: ToolSpec = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: 'Get the current weather for a city',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  },
};

class ModelProber {
  constructor(
    private readonly client: OpenAICompatClient,
    private readonly caps: ModelCapabilities,
    private readonly bus: EventBus | undefined,
    private readonly opts: ProbeOptions,
  ) {}

  private steps(): string[] {
    if (this.opts.twoSteps) return ['answer and speed', 'tool calling', 'pictures'];
    if (this.opts.minimal) return ['connect', 'speed', 'tool calling', 'pictures', 'JSON'];
    const s = ['connect', 'speed', 'tool calling', 'pictures', 'JSON', 'instructions', 'context window'];
    if (!this.opts.quick) s.push('coding', 'editing');
    return s;
  }

  /** the request that got no answer in time, when that ends the test (timeoutEndsTest) */
  private silent?: LlmError;

  /** The model answered at first, then not in time: it does not answer now – the other steps are skipped. */
  private stoppedAnswering(): ModelCapabilities {
    const c = this.caps;
    c.reachable = false;
    c.notes.push(`unreachable: ${errorMessage(this.silent)} (asked twice) – it answered the first request, then not in time`);
    this.bus?.warn(`probe:${c.key}`, `stopped answering: ${errorMessage(this.silent)}`);
    return c;
  }

  private step(name: string): void {
    const all = this.steps();
    this.opts.onStep?.(this.caps.key, name, all.indexOf(name) + 1, all.length);
  }

  /** Benchmark calls (`agentic`) use the model's recommended sampling, like the real workers do. */
  /**
   * One request. A provider limit (429) or a busy server (503 overloaded, a gateway 502/504) is
   * waited out and asked again – on a free tier the probe's own requests hit it, and a measurement
   * must not read "too many requests" or "the queue is full" as "cannot do this" (a 32k context test
   * lost to a 429 once left a 256k model at 16k; a 503 during the tool test once marked a model that
   * calls tools as one that does not, so no agent work could move to it). In the quick test
   * (timeoutEndsTest) the waits are short: 1 s and 2 s, then it says so and goes on.
   */
  private async call(req: ChatRequest): Promise<ChatResult> {
    const p = req.agentic && this.opts.presets !== false ? presetFor(this.caps.model) : undefined;
    const temperature = p?.temperature ?? 0;
    const messages = p?.hybridThinking ? withNoThink(req.messages) : req.messages;
    let timeouts = 0;
    for (let attempt = 1; ; attempt++) {
      await this.opts.limiter?.take(this.opts.signal);
      try {
        return await this.client.chat(this.caps.model, { ...this.clocks(req), signal: this.opts.signal, temperature, ...req, messages }, p ? presetBody(p) : undefined);
      } catch (e) {
        if (e instanceof LlmError && e.kind === 'timeout' && this.opts.timeoutEndsTest) {
          if (++timeouts < 2) continue;
          this.silent ??= e;
        }
        if (!busy(e)) throw e;
        if (this.opts.timeoutEndsTest) {
          // the quick test does not wait a limit out: the waits below (10, 20, 40 s, or what the server asks for) took
          // the model's whole time, its reason was lost and the models after it were left waiting, or never tested
          if (attempt >= 3) throw e;
          await sleep((this.opts.retryDelayMs ?? 1000) * 2 ** (attempt - 1), this.opts.signal);
          continue;
        }
        if (attempt >= 4) throw e;
        const base = (this.opts.rateLimitDelayMs ?? 10_000) * 2 ** (attempt - 1);
        await sleep(Math.min(120_000, Math.max(base, e.retryAfterMs ?? 0)), this.opts.signal);
      }
    }
  }

  /**
   * How long a request may take. When a timeout ends the test (the quick test) the limit is on
   * silence, not on the whole answer: a streamed answer must begin within requestTimeoutMs and
   * may not pause longer than that – a slow model that keeps answering (a reasoning model thinking
   * for a minute) is slow, not silent. An answer that comes in one piece has only the limit itself.
   */
  private clocks(req: ChatRequest): Pick<ChatRequest, 'timeoutMs' | 'firstTokenTimeoutMs' | 'idleTimeoutMs'> {
    const limit = this.opts.requestTimeoutMs ?? 120_000;
    if (!this.opts.timeoutEndsTest || req.stream === false) return { timeoutMs: limit };
    return { timeoutMs: limit * 4, firstTokenTimeoutMs: limit, idleTimeoutMs: limit };
  }

  /** Ollama serves its OpenAI-compatible API on port 11434 by default. */
  private isOllama(): boolean {
    return /:11434(\/|$)/.test(this.client.endpoint.baseUrl) || /ollama/i.test(this.client.endpoint.name);
  }

  /** Output budget: reasoning models spend tokens on thinking before they answer. */
  private budget(normal: number): number {
    return this.caps.thinking ? Math.max(normal * 4, 2048) : normal;
  }

  /** The streamed answer that measures the first token and the speed. */
  private async measureSpeed(): Promise<void> {
    const c = this.caps;
    const r = await this.call({
      messages: [{ role: 'user', content: 'Count from 1 to 60, numbers separated by single spaces. Output only the numbers.' }],
      stream: true,
      maxTokens: this.budget(400),
      // its first piece says that the model answers, however long the rest takes (the time of the test may end first)
      ...(this.opts.twoSteps ? { onActivity: () => (c.reachable = true) } : {}),
    });
    c.reachable = true;
    c.streaming = true;
    c.ttftMs = r.ttftMs;
    const genMs = Math.max(1, r.durationMs - r.ttftMs);
    c.tokensPerSec = Math.round((r.usage.completionTokens / genMs) * 1000 * 10) / 10;
    if (r.thinking) c.thinking = true;
  }

  /** A short answer in one piece: does the model answer at all? */
  private async ping(): Promise<void> {
    const c = this.caps;
    const r = await this.call({ messages: [{ role: 'user', content: 'Reply with exactly the word PONG and nothing else.' }], stream: false, maxTokens: 512 });
    c.reachable = true;
    if (r.thinking) c.thinking = true;
    if (!/PONG/i.test(r.content)) c.notes.push('did not follow the PONG instruction');
  }

  /**
   * Does it see pictures? It is shown a number. A server that refuses the picture, or an answer without the number (some
   * servers drop pictures without a word), is a no, and it is kept why; no answer – busy, too slow, the time over, nothing
   * said – leaves it open, and takes nothing from the model: it did answer the rest.
   */
  private async testPicture(): Promise<void> {
    const c = this.caps;
    this.step('pictures');
    delete c.images;
    delete c.blind;
    try {
      await this.opts.limiter?.take(this.opts.signal);
      const req: ChatRequest = { messages: [{ role: 'user', content: 'Which number is written in this picture? Answer with the number only.', images: [TEST_PICTURE] }], maxTokens: this.budget(300) };
      const r = await this.client.chat(c.model, { ...this.clocks(req), signal: this.opts.signal, temperature: 0, ...req });
      // (one that read it while it was thinking sees, however it answers)
      c.images = [r.content, r.thinking].some((x) => x.replace(/[\s.,]/g, '').includes(TEST_NUMBER)) || undefined;
      // (it said nothing: it was cut while it was still thinking, or had no answer – that is no word about the picture)
      if (!c.images && r.content.trim()) [c.images, c.blind] = [false, { why: 'unread', said: r.content.replace(/\s+/g, ' ').trim().slice(0, 120) }];
    } catch (e) {
      // (the same server has just answered texts: whatever it says of this request, it is the picture it does not take)
      if (e instanceof LlmError && (e.kind === 'bad_request' || imageRefusal(e)?.why === 'blind')) [c.images, c.blind] = [false, { why: 'refused', said: serverWords(e.message) }];
    }
  }

  async run(): Promise<ModelCapabilities> {
    const c = this.caps;
    c.notes = [];
    const started = Date.now();
    const two = this.opts.twoSteps === true;
    // (until its first piece: the time of the test may be over before)
    if (two) c.reachable = false;
    // 1. basic reachability (non-streaming) – retry a little while the server is loading the model. With two steps
    // the streamed answer that measures the speed tells it: an answer in one piece is silent until its end, and a
    // model that thinks first was called silent (red) while it was writing.
    this.step(two ? 'answer and speed' : 'connect');
    let lastErr: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await (two ? this.measureSpeed() : this.ping());
        lastErr = undefined;
        break;
      } catch (e) {
        lastErr = e;
        // no answer in time: asked twice at most (call() has done that already when a timeout ends the test)
        // (a busy server too)
        if (!(e instanceof LlmError) || !e.retryable || attempt === 3 || (busy(e) && this.opts.timeoutEndsTest) || (e.kind === 'timeout' && (this.opts.timeoutEndsTest || attempt === 2))) break;
        await sleep(Math.min(10_000, (this.opts.retryDelayMs ?? 1000) * 2 ** (attempt - 1)), this.opts.signal);
      }
    }
    // a server that cannot stream may still answer in one piece
    if (two && !busy(lastErr as unknown) && lastErr instanceof LlmError && (lastErr.kind === 'bad_request' || lastErr.kind === 'server')) {
      const why = errorMessage(lastErr);
      try {
        await this.ping();
        lastErr = undefined;
        c.streaming = false;
        c.notes.push(`streaming failed: ${why}`);
      } catch {
        /* the first reason stands */
      }
    }
    // a rate limit is an answer: the server is there and the key works – it is busy now (another job,
    // a shared key). The model stays in use; what could not be measured is said, not taken as 0.
    if (lastErr instanceof LlmError && lastErr.kind === 'rate_limit') {
      c.reachable = true;
      c.notes.push(`rate limited during the test – not measured: ${errorMessage(lastErr)}`);
      this.bus?.warn(`probe:${c.key}`, `rate limited – not measured, kept in use: ${errorMessage(lastErr)}`);
      return c;
    }
    if (two && c.reachable && lastErr && this.opts.signal?.aborted) {
      // the time was over while it was answering: it answers, slowly – what it can do is not known (see busy above)
      c.nativeTools = true;
      return c;
    }
    if (lastErr) {
      c.reachable = false;
      c.notes.push(`unreachable: ${errorMessage(lastErr)}`);
      this.bus?.warn(`probe:${c.key}`, `unreachable: ${errorMessage(lastErr)}`);
      return c;
    }

    // 2. streaming + speed
    if (!two) {
      this.step('speed');
      try {
        await this.measureSpeed();
      } catch (e) {
        c.streaming = false;
        c.notes.push(`streaming failed: ${errorMessage(e)}`);
      }
    }
    if (this.silent) return this.stoppedAnswering();

    // 3. native tool calling
    this.step('tool calling');
    try {
      const r = await this.call({
        messages: [{ role: 'user', content: 'What is the weather in Ankara right now? Use the available tool.' }],
        tools: [WEATHER_TOOL],
        toolChoice: 'auto',
        maxTokens: this.budget(512),
      });
      const tc = r.toolCalls.find((t) => t.function.name === 'get_weather');
      const args = tc ? tryExtractJson<{ city?: string }>(tc.function.arguments) : undefined;
      c.nativeTools = !!tc && /ankara/i.test(args?.city ?? '');
      if (!c.nativeTools) c.notes.push('no working native tool calling → prompt-based tool calls will be used');
    } catch (e) {
      // the server stayed busy (asked again already): not measured – a "no" here would keep every agent
      // work off the model; a model that really cannot call tools answers with an error, not a full queue
      // (the same when the model's time in the test was over first)
      const cut = !!this.opts.signal?.aborted;
      c.nativeTools = busy(e) || cut;
      c.notes.push(cut ? 'tool calling not tested – the time was over; assumed to work, the next full test checks it' : busy(e) ? `tool calling not tested – the server stayed busy (${errorMessage(e)}); assumed to work, the next full test checks it` : `tool calling error: ${errorMessage(e)}`);
    }
    if (this.silent) return this.stoppedAnswering();

    await this.testPicture();

    if (two) {
      this.assumeWindow();
      return this.finishRun(started);
    }

    // 4. JSON mode + constrained decoding (response_format json_schema)
    this.step('JSON');
    let instr = 0;
    try {
      const r = await this.call({
        messages: [{ role: 'user', content: 'Return a JSON object with keys "lang" (value "c++") and "year" (value 2011). JSON only.' }],
        jsonMode: true,
        maxTokens: this.budget(256),
      });
      const j = tryExtractJson<{ lang?: string; year?: number }>(r.content);
      c.jsonMode = !!j && j.lang === 'c++';
      if (c.jsonMode && Number(j?.year) === 2011) instr += 1;
    } catch {
      c.jsonMode = false;
    }
    if (this.silent) return this.stoppedAnswering();
    if (this.opts.minimal) {
      // no instruction checks or context ladder: the JSON answer stands for instruction following
      c.instructionScore = Math.round((instr / 2 + 0.25) * 1000) / 1000;
      this.assumeWindow();
      return this.finishRun(started);
    }
    try {
      const r = await this.call({
        messages: [{ role: 'user', content: 'Return the programming language C++ and the year 2011 as JSON.' }],
        jsonSchema: { name: 'probe', schema: { type: 'object', properties: { lang: { type: 'string', enum: ['c++'] }, year: { type: 'integer' } }, required: ['lang', 'year'] } },
        maxTokens: this.budget(256),
      });
      const j = tryExtractJson<{ lang?: string; year?: number }>(r.content);
      c.jsonSchema = !!j && j.lang === 'c++';
    } catch {
      c.jsonSchema = false;
    }

    // 5. instruction following
    this.step('instructions');
    const instructionChecks: Array<[string, (s: string) => boolean]> = [
      ['What is 17 * 23? Answer with only the number.', (s) => s.trim() === '391'],
      ['Return a JSON array of exactly three lowercase color names. JSON only.', (s) => {
        const a = tryExtractJson<unknown[]>(s);
        return Array.isArray(a) && a.length === 3 && a.every((x) => typeof x === 'string' && x === x.toLowerCase());
      }],
      ['Write the word "kurultay" in uppercase letters, nothing else.', (s) => s.trim().replace(/[."']/g, '') === 'KURULTAY'],
    ];
    const checks = this.opts.deep ? instructionChecks : instructionChecks.slice(0, STANDARD_TASKS);
    for (const [q, ok] of checks) {
      try {
        const r = await this.call({ messages: [{ role: 'user', content: q }], maxTokens: this.budget(256) });
        if (ok(r.content)) instr += 1;
      } catch {
        /* counts as failure */
      }
    }
    c.instructionScore = Math.round((instr / (checks.length + 1)) * 1000) / 1000;

    // 6. context window
    this.step('context window');
    await this.probeContext();

    if (!this.opts.quick) {
      // 7. coding mini benchmark
      this.step('coding');
      const coding = this.opts.deep ? CODING_TASKS : CODING_TASKS.slice(0, STANDARD_TASKS);
      let codeTotal = 0;
      for (const task of coding) {
        try {
          const r = await this.call({
            messages: [
              { role: 'system', content: 'You are an expert programmer. Answer with a single ```javascript code block containing only the function. No explanations.' },
              { role: 'user', content: task.prompt },
            ],
            maxTokens: this.budget(1024),
            agentic: true,
          });
          codeTotal += evaluateCodingAnswer(task, r.content);
        } catch (e) {
          c.notes.push(`benchmark ${task.id}: ${errorMessage(e)}`);
        }
      }
      c.codingScore = Math.round((codeTotal / coding.length) * 1000) / 1000;

      // 8. edit formats: tool call, SEARCH/REPLACE, whole file – the worker uses the best one
      this.step('editing');
      const edits = this.opts.deep ? EDIT_TASKS : EDIT_TASKS.slice(0, STANDARD_TASKS);
      const formats: EditFormat[] = c.nativeTools ? ['tool', 'search_replace', 'whole'] : ['search_replace', 'whole'];
      const scores: Partial<Record<EditFormat, number>> = {};
      const editSpec = [EDIT_FILE_SPEC];
      for (const f of formats) {
        let total = 0;
        for (const t of edits) {
          try {
            if (f === 'tool') {
              const r = await this.call({ messages: [{ role: 'user', content: toolTaskPrompt(t) }], tools: editSpec, maxTokens: this.budget(1024), agentic: true });
              total += evaluateToolEdit(t, r.toolCalls.map((tc) => ({ name: tc.function.name, arguments: tryExtractJson<Record<string, unknown>>(tc.function.arguments) ?? {} })));
            } else {
              const r = await this.call({ messages: [{ role: 'user', content: f === 'whole' ? wholeTaskPrompt(t) : editTaskPrompt(t) }], maxTokens: this.budget(f === 'whole' ? 1536 : 1024), agentic: true });
              total += f === 'whole' ? evaluateWholeAnswer(t, r.content) : evaluateEditAnswer(t, r.content);
            }
          } catch {
            /* zero */
          }
        }
        scores[f] = Math.round((total / edits.length) * 1000) / 1000;
      }
      c.editScores = scores;
      c.editFormat = bestEditFormat(scores);
      c.editScore = scores[c.editFormat] ?? 0;
      if (c.editFormat === 'whole') c.notes.push('edits work best as whole files (search/replace was unreliable)');
    }
    return this.finishRun(started);
  }

  /** The window without a measurement: the server's, the model family's, or 32k. */
  private assumeWindow(): void {
    const c = this.caps;
    c.contextWindow = c.contextWindow > 0 ? c.contextWindow : (knownContextWindow(c.model) ?? 32_768);
    c.maxOutputTokens = this.outputCap(c.contextWindow);
    c.notes.push(`minimal probe: context ${c.contextWindow} ${knownContextWindow(c.model) ? 'from the model family' : 'assumed'}, no instruction or coding benchmark`);
  }

  private finishRun(started: number): ModelCapabilities {
    const c = this.caps;
    c.probedAt = new Date().toISOString();
    c.probeSeconds = Math.round((Date.now() - started) / 100) / 10;
    return c;
  }

  /**
   * Context window. A window the server reports (vLLM max_model_len, llama.cpp n_ctx…)
   * is trusted. Otherwise a short ladder (8k → 32k, 16k if 32k fails) finds it; --deep
   * climbs to 256k.
   */
  private async probeContext(): Promise<void> {
    const c = this.caps;
    const reported = c.contextWindow > 0 ? c.contextWindow : undefined;
    if (reported && !this.opts.deep) {
      c.maxOutputTokens = this.outputCap(reported);
      return;
    }
    const known = reported ? undefined : knownContextWindow(c.model);
    const ladder = this.opts.deep ? [8_192, 16_384, 32_768, 65_536, 131_072, 262_144] : [8_192, 32_768];
    const filler = 'lorem ipsum dolor sit amet consectetur ';
    // calibrate tokens-per-char with the server's own tokenizer (usage.prompt_tokens)
    let tokPerChar = 1 / 3.6;
    try {
      const sample = filler.repeat(60);
      const r = await this.call({ messages: [{ role: 'user', content: `${sample}\nReply OK.` }], maxTokens: 4, stream: false });
      if (r.usage.promptTokens > 50) tokPerChar = r.usage.promptTokens / (sample.length + 12);
    } catch {
      /* keep heuristic */
    }
    // Some servers (Ollama's /v1 endpoint) cut a long prompt silently instead of failing; aider
    // measured Qwen2.5-Coder-32B dropping from 71.4% to 51.9% that way. A code word at the very
    // start of the prompt and the server's own prompt-token count reveal the cut.
    const fits = async (size: number): Promise<boolean | undefined> => {
      const chars = Math.floor((size * 0.88) / tokPerChar);
      const text = filler.repeat(Math.ceil(chars / filler.length)).slice(0, chars);
      const word = `KRL${Math.floor(1000 + Math.random() * 9000)}`;
      try {
        const r = await this.call({
          messages: [{ role: 'user', content: `The code word is ${word}. Remember it.\n\n${text}\n\nWhat is the code word from the first line? Reply with the code word only.` }],
          maxTokens: this.budget(16),
          stream: false,
          timeoutMs: 300_000,
        });
        const expected = size * 0.88;
        const cut = r.usage.promptTokens > 0 && r.usage.promptTokens < expected * 0.6;
        // the server counted the whole prompt and answered: the window holds it, even when the
        // model did not recall the word (weak long-context recall is not a smaller window)
        const whole = r.usage.promptTokens >= expected * 0.6;
        if (!cut && whole && !r.content.toUpperCase().includes(word)) {
          c.notes.push(`did not recall the start of a ${size}-token prompt (weak long-context recall; the window holds it)`);
          return true;
        }
        if (cut || !r.content.toUpperCase().includes(word)) {
          if (cut) this.bus?.warn(`probe:${c.key}`, `the server silently cut a ${size}-token prompt to ${r.usage.promptTokens} tokens${this.isOllama() ? ' – set OLLAMA_CONTEXT_LENGTH=32768 (or a Modelfile "PARAMETER num_ctx") on the Ollama server' : ''}`);
          c.notes.push(
            cut
              ? `the server cut a ${size}-token prompt to ${r.usage.promptTokens} tokens without an error${this.isOllama() ? ' – raise the context with OLLAMA_CONTEXT_LENGTH or a Modelfile "PARAMETER num_ctx"' : ''}`
              : `lost the start of a ${size}-token prompt (silent truncation or weak long-context recall)`,
          );
          return false;
        }
        return true;
      } catch (e) {
        if (e instanceof LlmError && e.kind === 'context_length') return false;
        c.notes.push(`context test ${size}: ${errorMessage(e)}`);
        return undefined;
      }
    };
    let lastOk = 0;
    let failedAt = 0;
    let unknownAt = 0;
    for (const size of ladder) {
      if (reported && size > reported) break;
      const ok = await fits(size);
      if (ok) lastOk = size;
      else if (ok === undefined) {
        // an error that is not "context too long" (timeout, rate limit, network) says nothing
        // about the window: stop climbing, but do not shrink it either
        unknownAt = size;
        break;
      } else {
        failedAt = size;
        break;
      }
    }
    if (unknownAt && !reported && known && known > lastOk) {
      // a test that could not run says nothing about the window: the family's published one stands
      c.contextWindow = known;
      c.notes.push(`context test ${unknownAt} could not run – context ${known} from the model family's published window (set "contextWindow" if the server runs less)`);
      c.maxOutputTokens = this.outputCap(c.contextWindow);
      return;
    }
    if (unknownAt && !reported) {
      lastOk = Math.max(lastOk, unknownAt);
      c.notes.push(`context test ${unknownAt} could not run – assumed ${unknownAt} (set "contextWindow" for the model if it is larger)`);
    }
    // standard ladder skips 16k: try it when 32k did not fit
    if (!this.opts.deep && failedAt === 32_768 && lastOk === 8_192 && (await fits(16_384))) lastOk = 16_384;
    const top = ladder[ladder.length - 1];
    const highestTestable = reported ? Math.max(...ladder.filter((s) => s <= reported), 0) : top;
    if (reported && lastOk >= highestTestable) {
      c.contextWindow = reported; // every rung up to the reported window passed
    } else if (lastOk) {
      c.contextWindow = lastOk; // server is effectively limited below what it reports
      if (!reported && lastOk === top && !this.opts.deep) c.notes.push(`context at least ${top} (kurultay probe --deep measures more)`);
    } else {
      c.contextWindow = reported || 4096;
    }
    // a known family whose 32k rung passed (the standard ladder's top) gets its published window
    if (known && !this.opts.deep && lastOk >= top && known > lastOk) {
      c.contextWindow = known;
      c.notes = c.notes.filter((n) => !/kurultay probe --deep measures more/.test(n));
      c.notes.push(`context ${known} from the model family's published window (${top} measured; set "contextWindow" if the server runs less)`);
    }
    c.maxOutputTokens = this.outputCap(c.contextWindow);
  }

  /** Output budget: a quarter of the window, up to 16k – 32k for reasoning models, whose thinking counts too. */
  private outputCap(window: number): number {
    return Math.max(1024, Math.min(this.caps.thinking ? 32_768 : 16_384, Math.floor(window / 4)));
  }
}

/** a provider limit or a busy server: it says nothing about what the model can do – asked again after a wait */
export function busy(e: unknown): e is LlmError {
  if (!(e instanceof LlmError)) return false;
  return e.kind === 'rate_limit' || (e.kind === 'server' && [502, 503, 504, 529].includes(e.status ?? 0));
}

/** Measure aggregate throughput as parallelism grows; returns best concurrency. */
async function probeConcurrency(
  client: OpenAICompatClient,
  model: string,
  deep: boolean,
  bus?: EventBus,
  signal?: AbortSignal,
): Promise<{ concurrency: number; aggregateTps: number }> {
  const levels = deep ? [1, 2, 4, 8, 16] : [1, 2, 4];
  let best = { concurrency: 1, aggregateTps: 0 };
  for (const n of levels) {
    const started = Date.now();
    try {
      const results = await Promise.all(
        Array.from({ length: n }, (_, i) =>
          client.chat(model, {
            messages: [{ role: 'user', content: `Write ${30 + i} short words about rivers, separated by spaces.` }],
            maxTokens: 96,
            temperature: 0.7,
            signal,
            timeoutMs: 180_000,
          }),
        ),
      );
      const tokens = results.reduce((s, r) => s + r.usage.completionTokens, 0);
      const tps = (tokens / Math.max(1, Date.now() - started)) * 1000;
      bus?.debug(`probe:${model}@${client.endpoint.name}`, `concurrency ${n}: ${tps.toFixed(1)} tok/s in total`);
      if (tps > best.aggregateTps * 1.15) best = { concurrency: n, aggregateTps: Math.round(tps * 10) / 10 };
      else break; // no meaningful gain → saturated
    } catch (e) {
      bus?.warn(`probe:${model}@${client.endpoint.name}`, `concurrency ${n} failed: ${errorMessage(e)}`);
      break;
    }
  }
  // without --deep the ramp stops at 4: a server that still scales gets a bit more headroom
  if (!deep && best.concurrency === 4) best = { ...best, concurrency: 6 };
  return best;
}

/** results of a probe that a stop cut short: what they show was not measured (an aborted rung reads as a small window) */
const cutByStop = new WeakSet<ModelCapabilities>();
/** the probe of this model was stopped before it ended: its numbers must not replace a saved profile */
export function stoppedEarly(c: ModelCapabilities): boolean {
  return cutByStop.has(c);
}

async function probeEndpoint(ep: EndpointConfig, cfg: KurultayConfig, bus: EventBus | undefined, opts: ProbeOptions): Promise<ModelCapabilities[]> {
  const listClient = new OpenAICompatClient(ep);
  let ids: Array<{ id: string; contextWindow?: number }> = [];
  try {
    // the list of the server's models: in a test with a time limit, not waited for longer than an answer
    const listSignal = opts.requestTimeoutMs && opts.timeoutEndsTest ? abortAfter(opts.signal, opts.requestTimeoutMs) : opts.signal;
    const listed = await listClient.listModels(listSignal);
    ids = ep.models?.length ? ep.models.map((id) => listed.find((m) => m.id === id) ?? { id }) : listed;
  } catch (e) {
    if (ep.models?.length) ids = ep.models.map((id) => ({ id }));
    else {
      bus?.error(`probe:${ep.name}`, `cannot list the models and the config names none: ${errorMessage(e)}`);
      return [];
    }
  }
  // skip embedding / reranker models – they cannot chat
  ids = ids.filter((m) => !NON_CHAT_MODEL.test(m.id)).filter((m) => !opts.only || opts.only(`${m.id}@${ep.name}`));
  if (!ids.length) return [];

  const out: ModelCapabilities[] = [];
  // models on the same endpoint are probed one after another (shared GPU → fair timing)
  for (const m of ids) {
    const caps = defaultCapabilities(m.id, ep.name);
    // 0 = unknown: the ladder measures it instead of trusting the 32k default
    caps.contextWindow = m.contextWindow ?? 0;
    const ov = cfg.models[caps.key] ?? cfg.models[m.id];
    if (ov?.contextWindow) caps.contextWindow = ov.contextWindow;
    // the model's own time (modelLimitMs): its requests end with it
    const own = opts.modelLimitMs ? new AbortController() : undefined;
    const timer = own ? setTimeout(() => own.abort(new Error('the model\'s time in the test is over')), opts.modelLimitMs) : undefined;
    const signal = own ? AbortSignal.any([...(opts.signal ? [opts.signal] : []), own.signal]) : opts.signal;
    const started = Date.now();
    let r: ModelCapabilities;
    try {
      r = await new ModelProber(clientFor(ep, ov), caps, bus, { ...opts, signal, presets: opts.presets !== false && cfg.llm.samplingPresets !== false && ov?.preset !== false }).run();
    } catch (e) {
      if (!own?.signal.aborted || opts.signal?.aborted) throw e;
      r = caps;
    } finally {
      clearTimeout(timer);
    }
    if (own?.signal.aborted && !opts.signal?.aborted) {
      const secs = Math.round(opts.modelLimitMs! / 1000);
      // what was measured before the time was over does not stand (an aborted step reads as "cannot")
      cutByStop.add(r);
      r.notes = r.notes.filter((n) => !n.startsWith('unreachable:'));
      if (r.reachable) {
        r.notes.push(`slow: the quick test gives a model ${secs} s – it answered, the rest was not measured`);
        bus?.warn(`probe:${r.key}`, `slow: not all measured in ${secs} s`);
      } else {
        r.notes.push(`unreachable: no answer within ${secs} s (the quick test's time for a model)`);
        bus?.warn(`probe:${r.key}`, `no answer within ${secs} s`);
      }
      r.probeSeconds = Math.round((Date.now() - started) / 100) / 10;
    }
    if (opts.signal?.aborted) cutByStop.add(r);
    const said = r.notes.find((n) => n.startsWith('unreachable:'));
    bus?.emitEvent('probe.model', { source: r.key, data: { reachable: r.reachable, seconds: r.probeSeconds, tokensPerSec: r.tokensPerSec, ...(said ? { error: said.replace(/^unreachable:\s*/, '') } : {}) } });
    out.push(r);
  }
  const reachable = out.filter((c) => c.reachable);
  // a minimal probe sends no parallel requests: the endpoint's setting, or one at a time until a full probe measures it
  if (opts.minimal) {
    for (const c of out) c.maxConcurrency = ep.maxConcurrency && ep.maxConcurrency > 0 ? ep.maxConcurrency : 1;
  } else if (reachable.length) {
    const fastest = [...reachable].sort((a, b) => b.tokensPerSec - a.tokensPerSec)[0];
    const ov = cfg.models[fastest.key] ?? cfg.models[fastest.model];
    const conc = ep.maxConcurrency && ep.maxConcurrency > 0
      ? { concurrency: ep.maxConcurrency, aggregateTps: 0 }
      : await probeConcurrency(clientFor(ep, ov), fastest.model, !!opts.deep, bus, opts.signal);
    for (const c of out) {
      c.maxConcurrency = conc.concurrency;
      c.aggregateTokensPerSec = conc.aggregateTps;
    }
  }
  return out;
}

/** Probe every endpoint in parallel and compute role scores across the fleet. */
export async function probeAll(cfg: KurultayConfig, bus?: EventBus, opts: ProbeOptions = {}): Promise<CapabilitiesFile> {
  const eps = cfg.endpoints.filter((e) => !e.disabled);
  // endpoints of one provider key share its requests-per-minute limit, as in the router
  const limiters = new Map<string, RateLimiter>();
  const limiterOf = (ep: EndpointConfig): RateLimiter | undefined => {
    if (!ep.requestsPerMinute || ep.requestsPerMinute <= 0) return undefined;
    const k = `${ep.baseUrl}\u0000${ep.apiKey ?? ''}`;
    if (!limiters.has(k)) limiters.set(k, new RateLimiter(ep.requestsPerMinute));
    return limiters.get(k);
  };
  const perEndpoint = await mapLimit(eps, eps.length, (ep) =>
    probeEndpoint(ep, cfg, bus, { ...opts, limiter: opts.limiter ?? limiterOf(ep) }).catch((e) => {
      bus?.error(`probe:${ep.name}`, errorMessage(e));
      return [] as ModelCapabilities[];
    }),
  );
  return withRoleScores(perEndpoint.flat());
}

function withRoleScores(models: ModelCapabilities[]): CapabilitiesFile {
  const fleetMaxTps = Math.max(0, ...models.filter((m) => m.reachable).map((m) => m.tokensPerSec));
  for (const m of models) {
    m.roleScores = m.reachable ? computeRoleScores(m, fleetMaxTps) : { planner: 0, coder: 0, summarizer: 0, reviewer: 0, judge: 0, fast: 0 };
  }
  return { version: 1, generatedAt: new Date().toISOString(), models };
}

/**
 * Merge a new probe into a saved profile: re-measured models replace their old
 * entries, the rest are kept, role scores are recomputed for the whole fleet.
 */
export function mergeCapabilities(prev: CapabilitiesFile | undefined, next: CapabilitiesFile): CapabilitiesFile {
  const fresh = new Set(next.models.map((m) => m.key));
  return withRoleScores([...(prev?.models ?? []).filter((m) => !fresh.has(m.key)), ...next.models]);
}

/**
 * Models of the configuration that have no saved profile yet (explicit model lists
 * are compared directly; endpoints without a list are asked for /models).
 */
export async function unprofiledModels(cfg: KurultayConfig, saved: CapabilitiesFile | undefined, signal?: AbortSignal): Promise<string[]> {
  const have = new Set((saved?.models ?? []).map((m) => m.key));
  const out: string[] = [];
  for (const ep of cfg.endpoints.filter((e) => !e.disabled)) {
    let ids = ep.models ?? [];
    if (!ids.length) {
      try {
        ids = (await new OpenAICompatClient(ep).listModels(signal ?? abortAfter(undefined, 10_000))).map((m) => m.id);
      } catch {
        ids = [];
      }
    }
    for (const id of ids) if (!NON_CHAT_MODEL.test(id) && !have.has(`${id}@${ep.name}`)) out.push(`${id}@${ep.name}`);
  }
  return out;
}

export function writeCapabilities(stateDir: string, file: CapabilitiesFile): { json: string; md: string } {
  mkdirSync(stateDir, { recursive: true });
  const json = join(stateDir, 'capabilities.json');
  const md = join(stateDir, 'CAPABILITIES.md');
  writeFileSync(json, JSON.stringify(file, null, 2));
  writeFileSync(md, renderCapabilitiesMarkdown(file));
  return { json, md };
}

export function renderCapabilitiesMarkdown(file: CapabilitiesFile): string {
  const rows = file.models.map((m) => {
    const best = Object.entries(m.roleScores).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([r]) => r).join(', ');
    return `| ${m.key} | ${m.reachable ? 'yes' : 'no'} | ${m.contextWindow.toLocaleString('en')} | ${m.nativeTools ? 'native' : 'prompt'} | ${m.jsonMode ? 'yes' : '-'} | ${m.thinking ? 'yes' : '-'} | ${m.tokensPerSec} | ${m.ttftMs} | ${m.maxConcurrency} | ${m.codingScore} | ${m.editScore} | ${m.editFormat ?? '-'} | ${m.instructionScore} | ${best} |`;
  });
  const notes = file.models.filter((m) => m.notes.length).map((m) => `- **${m.key}**: ${m.notes.join('; ')}`);
  return `# Model Capability Report

Generated: ${file.generatedAt}

| Model | Reachable | Context | Tools | JSON | Thinking | tok/s | TTFT ms | Parallel | Coding | Editing | Edit format | Instructions | Best roles |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
${rows.join('\n')}

## Role scores

| Model | planner | coder | summarizer | reviewer | judge | fast |
|---|---|---|---|---|---|---|
${file.models.map((m) => `| ${m.key} | ${m.roleScores.planner} | ${m.roleScores.coder} | ${m.roleScores.summarizer} | ${m.roleScores.reviewer} | ${m.roleScores.judge} | ${m.roleScores.fast} |`).join('\n')}

${notes.length ? '## Notes\n\n' + notes.join('\n') + '\n' : ''}`;
}

/** Highest score wins; on a tie the cheaper format (tool < search_replace < whole) is used. */
export function bestEditFormat(scores: Partial<Record<EditFormat, number>>): EditFormat {
  const order: EditFormat[] = ['tool', 'search_replace', 'whole'];
  let best: EditFormat = 'tool';
  let top = -1;
  for (const f of order) {
    const v = scores[f];
    if (v !== undefined && v > top + 1e-9) {
      best = f;
      top = v;
    }
  }
  return best;
}
