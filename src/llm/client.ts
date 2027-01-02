import { Agent as HttpAgent, request as httpRequest, type IncomingMessage } from 'node:http';
import { Agent as HttpsAgent, request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { recordTokens } from './throughput.js';
import type { EndpointConfig } from '../config.js';
import { errorMessage, withTimeout } from '../util/async.js';
import { wireMessages } from './images.js';
import { keepSecret, stripThinking, withoutSecrets } from '../util/text.js';
import { RepetitionDetector, cutRepetition, findRepetition, type Repetition } from './repetition.js';
import { LlmError, type ChatRequest, type ChatResult, type ToolCall } from './types.js';

/**
 * Dependency-free client for OpenAI-compatible /chat/completions endpoints
 * (vLLM, llama.cpp server, Ollama, LM Studio, TGI, LiteLLM, SGLang ...).
 */
/** Client for one model: its own apiKey (config.models["model@endpoint"].apiKey) wins over the endpoint's. */
export function clientFor(ep: EndpointConfig, override?: { apiKey?: string }): OpenAICompatClient {
  return new OpenAICompatClient(override?.apiKey ? { ...ep, apiKey: override.apiKey } : ep);
}

// (a connection of its own for each request: one kept open that the server closes meanwhile would fail the next)
const plainAgent = new HttpAgent({ keepAlive: false });
const tlsAgent = new HttpsAgent({ keepAlive: false });

/** headers whose value everybody may see */
const OPEN_HEADER = /^(?:accept|content-|user-agent$|(?:http-)?referer$|x-title$)/i;

export class OpenAICompatClient {
  constructor(readonly endpoint: EndpointConfig) {
    keepSecret(endpoint.apiKey, ...Object.entries(endpoint.headers ?? {}).map(([name, v]) => (OPEN_HEADER.test(name) ? undefined : String(v))));
  }

  /**
   * A raw POST to the endpoint (the LLM gateway passes agents' requests through as they are). Only `signal` ends the
   * wait: Node's fetch gives up by itself after five minutes without an answer, and the gateway may wait longer.
   */
  async post(path: string, body: unknown, signal: AbortSignal): Promise<Response> {
    const url = new URL(`${this.endpoint.baseUrl}${path}`);
    const tls = url.protocol === 'https:';
    const data = Buffer.from(JSON.stringify(body));
    const res = await new Promise<IncomingMessage>((resolve, reject) => {
      const o = { method: 'POST', headers: { ...this.headers(), 'content-length': String(data.length) }, signal };
      const req = tls ? httpsRequest(url, { ...o, agent: tlsAgent }, resolve) : httpRequest(url, { ...o, agent: plainAgent }, resolve);
      req.on('error', reject);
      req.end(data);
    });
    const headers = new Headers();
    for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
    const status = res.statusCode ?? 502;
    if (status === 204 || status === 304) res.resume();
    return new Response(status === 204 || status === 304 ? null : (Readable.toWeb(res) as unknown as ConstructorParameters<typeof Response>[0]), { status, headers });
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'content-type': 'application/json', ...(this.endpoint.headers ?? {}) };
    if (this.endpoint.apiKey && this.endpoint.apiKey !== 'none') h.authorization = `Bearer ${this.endpoint.apiKey}`;
    return h;
  }

  async listModels(signal?: AbortSignal): Promise<Array<{ id: string; contextWindow?: number }>> {
    const t = withTimeout(signal, 30_000);
    try {
      const res = await fetch(`${this.endpoint.baseUrl}/models`, { headers: this.headers(), signal: t.signal });
      if (!res.ok) throw classifyHttp(res.status, await safeText(res), `${this.endpoint.name}/models`);
      const body = (await res.json()) as { data?: Array<Record<string, unknown>>; models?: Array<Record<string, unknown>> };
      const items = body.data ?? body.models ?? [];
      return items
        .map((m) => {
          const meta = m.meta as Record<string, unknown> | undefined;
          return {
            id: String(m.id ?? m.name ?? m.model ?? ''),
            // vLLM: max_model_len, LM Studio: max_context_length; llama.cpp: what it was started with (-c) and, in every
            // version, what the model was trained with – that one is often many times larger
            contextWindow: num(m.max_model_len) ?? num(m.context_length) ?? num(m.max_context_length) ?? num(meta?.n_ctx) ?? num(meta?.n_ctx_train),
          };
        })
        .filter((m) => m.id);
    } catch (e) {
      throw toLlmError(e, `${this.endpoint.name}/models`);
    } finally {
      t.dispose();
    }
  }

  /** OpenAI-compatible POST /embeddings (vLLM, llama.cpp --embedding, Ollama, LM Studio, TEI). */
  async embed(model: string, input: string[], signal?: AbortSignal, timeoutMs = 120_000): Promise<number[][]> {
    const t = withTimeout(signal, timeoutMs);
    try {
      const res = await fetch(`${this.endpoint.baseUrl}/embeddings`, { method: 'POST', headers: this.headers(), body: JSON.stringify({ model, input }), signal: t.signal });
      if (!res.ok) throw classifyHttp(res.status, await safeText(res), `${model}@${this.endpoint.name}/embeddings`);
      const body = (await res.json()) as { data?: Array<{ embedding?: number[]; index?: number }> };
      const data = [...(body.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
      if (data.length !== input.length || data.some((d) => !Array.isArray(d.embedding))) throw new LlmError(`unexpected embeddings response (${data.length}/${input.length})`, 'server', undefined, model);
      return data.map((d) => d.embedding!);
    } catch (e) {
      throw toLlmError(e, `${model}@${this.endpoint.name}/embeddings`);
    } finally {
      t.dispose();
    }
  }

  async chat(model: string, req: ChatRequest, extraBody?: Record<string, unknown>): Promise<ChatResult> {
    const modelKey = `${model}@${this.endpoint.name}`;
    const stream = req.stream !== false;
    const body: Record<string, unknown> = {
      model,
      messages: wireMessages(req.messages),
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
      ...(req.stop?.length ? { stop: req.stop } : {}),
      ...(req.tools?.length ? { tools: req.tools, tool_choice: req.toolChoice ?? 'auto' } : {}),
      ...(req.jsonSchema
        ? { response_format: { type: 'json_schema', json_schema: { name: req.jsonSchema.name, schema: req.jsonSchema.schema, strict: false } } }
        : req.jsonMode
          ? { response_format: { type: 'json_object' } }
          : {}),
      ...(extraBody ?? {}),
    };
    const started = Date.now();
    const t = new Watchdog(req.signal, {
      totalMs: req.timeoutMs ?? this.endpoint.timeoutMs ?? 10 * 60_000,
      // first-token / idle watchdogs only make sense for streamed responses
      firstTokenMs: stream ? req.firstTokenTimeoutMs : undefined,
      idleMs: stream ? req.idleTimeoutMs : undefined,
    });
    try {
      const res = await fetch(`${this.endpoint.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: t.signal,
      });
      if (!res.ok) throw classifyHttp(res.status, await safeText(res), modelKey, res.headers.get('retry-after'));
      const ctype = res.headers.get('content-type') ?? '';
      if (stream && ctype.includes('text/event-stream') && res.body) {
        return await readStream(res.body, started, modelKey, req.onToken, () => {
          t.activity();
          req.onActivity?.();
        }, { stopOnRepetition: req.stopOnRepetition ?? req.agentic === true });
      }
      t.activity();
      // non-streaming (or server ignored stream=true)
      const json = (await res.json()) as OpenAIResponse;
      const out = fromNonStream(json, started, modelKey, req.onToken);
      req.onActivity?.();
      recordTokens(modelKey, out.usage.completionTokens, Date.now(), Date.now() - started);
      return (req.stopOnRepetition ?? req.agentic === true) ? markRepetition(out) : out;
    } catch (e) {
      if (req.signal?.aborted) throw new LlmError('aborted', 'aborted', undefined, modelKey);
      if (t.fired) throw new LlmError(`timeout (${modelKey}): ${t.fired}`, 'timeout', undefined, modelKey);
      throw toLlmError(e, modelKey);
    } finally {
      t.dispose();
    }
  }
}

/**
 * Request watchdog with three clocks (Codex stream_idle_timeout, OpenCode chunkTimeout):
 *  - total: hard limit for the whole request
 *  - first token: the model must start answering (any SSE data) within this time
 *  - idle: once streaming, the gap between chunks may not exceed this
 * A hung local model therefore fails in minutes instead of after the total limit.
 */
export class Watchdog {
  private readonly ctrl = new AbortController();
  private readonly timers: { total?: NodeJS.Timeout; first?: NodeJS.Timeout; idle?: NodeJS.Timeout } = {};
  private readonly onAbort: () => void;
  private started = false;
  /** human readable reason when a watchdog clock fired */
  fired = '';

  constructor(
    private readonly parent: AbortSignal | undefined,
    private readonly o: { totalMs: number; firstTokenMs?: number; idleMs?: number },
  ) {
    this.onAbort = () => this.ctrl.abort(parent?.reason ?? new Error('aborted'));
    if (parent) {
      if (parent.aborted) this.ctrl.abort(parent.reason);
      else parent.addEventListener('abort', this.onAbort, { once: true });
    }
    this.timers.total = setTimeout(() => this.fire(`total time of ${secs(o.totalMs)} exceeded`), o.totalMs);
    if (o.firstTokenMs && o.firstTokenMs > 0) this.timers.first = setTimeout(() => this.fire(`no first token within ${secs(o.firstTokenMs!)}`), o.firstTokenMs);
  }

  get signal(): AbortSignal {
    return this.ctrl.signal;
  }

  /** call on every received token (content, reasoning or a tool call) */
  activity(): void {
    if (this.fired) return;
    if (!this.started) {
      this.started = true;
      clearTimeout(this.timers.first);
    }
    if (this.o.idleMs && this.o.idleMs > 0) {
      clearTimeout(this.timers.idle);
      this.timers.idle = setTimeout(() => this.fire(`stream silent for ${secs(this.o.idleMs!)}`), this.o.idleMs);
    }
  }

  private fire(reason: string): void {
    if (this.fired || this.ctrl.signal.aborted) return;
    this.fired = reason;
    this.ctrl.abort(new Error(`timeout: ${reason}`));
  }

  dispose(): void {
    clearTimeout(this.timers.total);
    clearTimeout(this.timers.first);
    clearTimeout(this.timers.idle);
    this.parent?.removeEventListener('abort', this.onAbort);
  }
}

function secs(ms: number): string {
  return ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`;
}

interface OpenAIResponse {
  choices?: Array<{
    message?: { content?: string | null; reasoning_content?: string; reasoning?: string; tool_calls?: ToolCall[] };
    finish_reason?: string;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

function num(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

async function safeText(res: Response): Promise<string> {
  try {
    return (await res.text()).slice(0, 2000);
  } catch {
    return '';
  }
}

/** Parse a Retry-After header (seconds or HTTP date) into ms. */
export function parseRetryAfter(value: string | null | undefined, now = Date.now()): number | undefined {
  if (!value) return undefined;
  const secs = Number(value.trim());
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : undefined;
}

/** a request that does not fit, as servers, agents and Kurultay say it: these name the window itself … */
const WINDOW = /context[ _](?:length|window|size|limit)|maximum context|context exceeds|context is too large|too large to compact|maximum model length|max_model_len|n_ctx|model token limit|prompt is too long|longer than the maximum allowed length|range of input length should be|`inputs` tokens \+ `max_new_tokens` must be/i;
/** … and these say that there are too many tokens of it, or that it is longer than something */
const TOO_MUCH = /too many (?:input |prompt )?tokens|reduce the length|\b(?:prompt|input|sequence|conversation|(?<!(?:output|completion|new) )tokens?)\b[^.\n]{0,60}exceeds? (?:the )?(?:model'?s )?(?:max|available)/i;
/** a server allows only so many tokens in a time … */
const RATE = /^429\b|\bHTTP 429\b|\brate[ _-]?limit|\bper (?:second|minute|hour|day)\b|please wait/i;
/** … or pictures ("the number of input images (5) exceeds the maximum of 4") */
const PICTURES = /(?:image|picture)[^\n]{0,60}exceeds? /i;

/**
 * Is it the model's window that a request did not fit into? Not a limit of tokens in a time, of the answer, of the tools,
 * the pictures or the bytes: a larger window or a shorter conversation helps with none of these.
 */
export const isTooLong = (said: string): boolean => WINDOW.test(said) || (TOO_MUCH.test(said) && !RATE.test(said) && !(PICTURES.test(said) && !/token|prompt/i.test(said)));

export function classifyHttp(status: number, text: string, model: string, retryAfter?: string | null): LlmError {
  const msg = `HTTP ${status} (${model}): ${withoutSecrets(text).slice(0, 400)}`;
  const ra = parseRetryAfter(retryAfter);
  if (status === 429) return new LlmError(msg, 'rate_limit', status, model, ra);
  if (status === 503 && ra !== undefined) return new LlmError(msg, 'server', status, model, ra);
  // (also as a 500: llama.cpp, whose slots share one context – "Context size has been exceeded.")
  if (isTooLong(text)) return new LlmError(msg, 'context_length', status, model);
  if (status === 401 || status === 403) return new LlmError(msg, 'auth', status, model);
  if (status === 404) return new LlmError(msg, 'not_found', status, model);
  if (status === 408 || status >= 500) return new LlmError(msg, 'server', status, model);
  return new LlmError(msg, 'bad_request', status, model);
}

export function toLlmError(e: unknown, model: string): LlmError {
  if (e instanceof LlmError) return e;
  const err = e as Error & { cause?: { code?: string } };
  const m = err?.message ?? String(e);
  if (/timeout/i.test(m) || err?.name === 'TimeoutError') return new LlmError(`timeout (${model}): ${m}`, 'timeout', undefined, model);
  if (err?.name === 'AbortError' && /timeout/i.test(String((err as { cause?: unknown }).cause ?? ''))) {
    return new LlmError(`timeout (${model})`, 'timeout', undefined, model);
  }
  // the cause says why (ECONNREFUSED, ENOTFOUND … – also inside an AggregateError of several addresses)
  return new LlmError(`connection error (${model}): ${errorMessage(e)}`, 'network', undefined, model);
}

function fromNonStream(json: OpenAIResponse, started: number, model: string, onToken?: (s: string) => void): ChatResult {
  const choice = json.choices?.[0];
  const raw = choice?.message?.content ?? '';
  const split = stripThinking(raw);
  const thinking = [choice?.message?.reasoning_content, choice?.message?.reasoning, split.thinking].filter(Boolean).join('\n');
  if (split.content && onToken) onToken(split.content);
  const now = Date.now();
  return {
    content: split.content,
    thinking,
    toolCalls: normalizeToolCalls(choice?.message?.tool_calls ?? []),
    finishReason: choice?.finish_reason ?? 'stop',
    usage: { promptTokens: json.usage?.prompt_tokens ?? 0, completionTokens: json.usage?.completion_tokens ?? 0 },
    ttftMs: now - started,
    durationMs: now - started,
    model,
  };
}

function normalizeToolCalls(calls: Array<Partial<ToolCall>>): ToolCall[] {
  return calls
    .filter((c) => c?.function?.name)
    .map((c, i) => ({
      id: c.id || `call_${i}_${Math.random().toString(36).slice(2, 8)}`,
      type: 'function' as const,
      function: { name: c.function!.name, arguments: c.function!.arguments ?? '{}' },
    }));
}

/** A complete (non-streamed) answer that loops: cut it and mark it like a stopped stream. */
export function markRepetition(out: ChatResult): ChatResult {
  const rep = findRepetition(out.content) ?? findRepetition(out.thinking);
  if (!rep) return out;
  return { ...out, content: cutRepetition(out.content, rep), thinking: cutRepetition(out.thinking, rep), finishReason: 'repetition' };
}

type ServerError = string | { message?: string; code?: unknown; status?: unknown };
const errorWords = (e: ServerError): string => (typeof e === 'string' ? e : e.message ?? 'unknown');

/** words of an error that is about what was asked … */
const ASKED = /\b(?:invalid|unsupported|unrecogni[sz]ed|unexpected|not (?:supported|allowed|valid|a valid)|(?:does ?n[o']t|cannot) support|must (?:be|have|not|alternate|contain)|required|schema|grammar|jinja|templates?|roles?|images?|pictures?|multi-?modal|validation|parameters?|payload)\b|tool_choice|response_format|max_(?:completion_)?tokens/i;
/** … and of one that is about the server, whatever else they say */
const ITS_OWN = /\b(?:engine(?:core)?|cuda|gpu|device|memory|tensors?|internal|worker|process|loop|pointer|index|attribute|object has no|timed? ?out|abort(?:ed)?|connection|unavailable|overloaded|busy|shut(?:ting)? ?down)\b/i;

/**
 * An error a server says in an answer that began well, as the one it is: many name the status it would have had (`code`).
 * A 400 there says nothing by itself: SGLang, and vLLM for many, names it for whatever failed while it wrote. Only where
 * the words are about what was asked the request is to blame – else another model, or the same one a little later, does it.
 */
export function saidError(e: unknown, model: string): LlmError {
  const error = e as ServerError;
  const words = typeof error === 'string' || typeof error.message === 'string' ? errorWords(error) : JSON.stringify(error.message ?? error).slice(0, 2000);
  const status = typeof error === 'string' ? undefined : [error.code, error.status].map(Number).find((n) => n >= 400 && n < 600);
  const { kind } = classifyHttp(status ?? 500, words, model);
  const its = kind === 'bad_request' && (ITS_OWN.test(words) || !ASKED.test(words));
  return new LlmError(`stream error (${model}): ${words}`, its ? 'server' : kind, its ? undefined : status, model);
}

/** the error in a stream that began well (`data: {"error": …}`), or in an answer that is no stream though one was asked for; none: it says nothing of one */
export function streamedError(text: string, model: string): LlmError | undefined {
  for (const piece of [...text.split('\n'), text]) {
    const json = piece.replace(/^(?:data|error):/, '').trim();
    const named = piece.startsWith('error:');
    if (!json.startsWith('{') || !(named || json.includes('"error"'))) continue;
    try {
      const all = JSON.parse(json) as { error?: unknown; object?: unknown };
      // (older servers: `error: {"message": …}`, `data: {"object": "error", "message": …}`)
      if (all.error || named || all.object === 'error') return saidError(all.error || all, model);
    } catch {
      // cut, or no JSON
    }
  }
  return undefined;
}

/** Parse an SSE stream from /chat/completions with stream=true. Exported for tests. */
export async function readStream(
  body: ReadableStream<Uint8Array>,
  started: number,
  model: string,
  onToken?: (s: string) => void,
  onActivity?: () => void,
  opts: { stopOnRepetition?: boolean } = {},
): Promise<ChatResult> {
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let finishReason = '';
  let ttft = -1;
  const usage = { promptTokens: 0, completionTokens: 0 };
  const calls: Array<{ id?: string; name: string; args: string }> = [];
  // a model repeating itself is cut off instead of streaming until max_tokens
  const watch = opts.stopOnRepetition ? { content: new RepetitionDetector(), reasoning: new RepetitionDetector() } : undefined;
  let looping: Repetition | undefined;

  const handle = (data: string) => {
    if (data === '[DONE]') return;
    let chunk: {
      choices?: Array<{
        delta?: {
          content?: string | null;
          reasoning_content?: string | null;
          reasoning?: string | null;
          tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
        };
        finish_reason?: string | null;
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: ServerError;
    };
    try {
      chunk = JSON.parse(data);
    } catch {
      return;
    }
    if (chunk.error) throw new LlmError(`stream error (${model}): ${errorWords(chunk.error)}`, 'server', undefined, model);
    if (chunk.usage) {
      usage.promptTokens = chunk.usage.prompt_tokens ?? usage.promptTokens;
      usage.completionTokens = chunk.usage.completion_tokens ?? usage.completionTokens;
    }
    const choice = chunk.choices?.[0];
    if (!choice) return;
    const d = choice.delta ?? {};
    if (d.content || d.reasoning_content || d.reasoning || d.tool_calls?.length) {
      recordTokens(model);
      // only tokens keep a request alive: a server that holds the stream open with keep-alive
      // comments or empty chunks while the model never answers is cut by the first-token and
      // silence clocks, not left running until the total limit
      onActivity?.();
    }
    const r = d.reasoning_content ?? d.reasoning;
    if (r) {
      if (ttft < 0) ttft = Date.now() - started;
      reasoning += r;
      if (watch?.reasoning.push(r)) looping = watch.reasoning.detected;
    }
    if (d.content) {
      if (ttft < 0) ttft = Date.now() - started;
      content += d.content;
      onToken?.(d.content);
      if (watch?.content.push(d.content)) looping = watch.content.detected;
    }
    if (d.tool_calls) {
      if (ttft < 0) ttft = Date.now() - started;
      for (const tc of d.tool_calls) {
        const idx = tc.index ?? calls.length;
        const slot = (calls[idx] ??= { name: '', args: '' });
        if (tc.id) slot.id = tc.id;
        if (tc.function?.name) slot.name += tc.function.name;
        if (tc.function?.arguments) slot.args += tc.function.arguments;
      }
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  };

  const reader = body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, '');
        buffer = buffer.slice(nl + 1);
        if (line.startsWith('data:')) handle(line.slice(5).trim());
        if (looping) break;
      }
      if (looping) break;
    }
    if (looping) {
      // closing the stream ends the request: the server stops generating
      await reader.cancel().catch(() => undefined);
      content = cutRepetition(content, looping);
      reasoning = cutRepetition(reasoning, looping);
      finishReason = 'repetition';
    } else {
      const tail = buffer.trim();
      if (tail.startsWith('data:')) handle(tail.slice(5).trim());
    }
  } finally {
    reader.releaseLock();
  }

  const split = stripThinking(content);
  const now = Date.now();
  return {
    content: split.content,
    thinking: [reasoning, split.thinking].filter(Boolean).join('\n'),
    toolCalls: normalizeToolCalls(calls.filter(Boolean).map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } }))),
    finishReason: finishReason || 'stop',
    usage: {
      promptTokens: usage.promptTokens,
      // some servers omit usage in streams – estimate from text
      completionTokens: usage.completionTokens || Math.ceil((content.length + reasoning.length) / 3.6),
    },
    ttftMs: ttft < 0 ? now - started : ttft,
    durationMs: now - started,
    model,
  };
}
