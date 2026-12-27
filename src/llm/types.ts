import { withoutSecrets } from '../util/text.js';

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface ChatMessage {
  role: ChatRole;
  content: string | null;
  /** pictures that belong to the text, as data URLs (see images.ts) */
  images?: string[];
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
  /** the model's own reasoning, sent back for families that expect it with tool calls (Kimi, DeepSeek, GLM, MiniMax) */
  reasoning_content?: string;
}

export interface ToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatRequest {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  toolChoice?: 'auto' | 'none' | 'required';
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  /** constrain the answer to this JSON schema when the server supports it (falls back to jsonMode) */
  jsonSchema?: { name: string; schema: Record<string, unknown> };
  stop?: string[];
  /** stream tokens (default true) */
  stream?: boolean;
  onToken?: (chunk: string) => void;
  /** the model produced something: text, thinking or a tool call (each piece of a stream; once for a whole answer) */
  onActivity?: () => void;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** abort when no token arrived within this time (streaming only; 0/undefined = off) */
  firstTokenTimeoutMs?: number;
  /** abort when the stream is silent for this long after it started (streaming only) */
  idleTimeoutMs?: number;
  /** free-form label for logs/telemetry ("probe", "summary", "worker-2"...) */
  purpose?: string;
  /**
   * Open-ended generation (agent steps, answers): use the model's recommended sampling
   * (temperature included) instead of `temperature`. Structured calls leave this off.
   */
  agentic?: boolean;
  /**
   * Cut the answer off when the model starts repeating itself (finishReason "repetition").
   * Default: on for agentic requests.
   */
  stopOnRepetition?: boolean;
  /** token estimate of the prompt's parts (system, tools, task, history) – reported, not sent */
  promptParts?: Record<string, number>;
}

export interface Usage {
  promptTokens: number;
  completionTokens: number;
}

export interface ChatResult {
  content: string;
  thinking: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage: Usage;
  /** time to first token (ms) */
  ttftMs: number;
  durationMs: number;
  /** model key "model@endpoint" that actually answered */
  model: string;
}

export type LlmErrorKind = 'network' | 'timeout' | 'rate_limit' | 'server' | 'auth' | 'not_found' | 'context_length' | 'bad_request' | 'aborted' | 'circuit_open';

/** (its message is shown and logged: a server may give back what it was sent, with the keys) */
export class LlmError extends Error {
  constructor(
    message: string,
    readonly kind: LlmErrorKind,
    readonly status?: number,
    readonly model?: string,
    /** server-requested wait (Retry-After header), ms */
    readonly retryAfterMs?: number,
  ) {
    super(withoutSecrets(message));
    this.name = 'LlmError';
  }

  get retryable(): boolean {
    return this.kind === 'network' || this.kind === 'timeout' || this.kind === 'rate_limit' || this.kind === 'server';
  }
}
