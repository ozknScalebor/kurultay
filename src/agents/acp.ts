/**
 * Agent Client Protocol (ACP) client: JSON-RPC 2.0 over the stdio of an agent process.
 * https://agentclientprotocol.com – Kurultay is the client, the ready-made agent is the server.
 * No dependencies; one instance per agent process.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { endTree } from '../util/process-tree.js';
import { withoutSecrets } from '../util/text.js';

export const ACP_PROTOCOL_VERSION = 1;

/** how long the end of what an agent started is waited for (the app's own end is waited for 15 s) */
export const TREE_MS = 8000;

export interface AcpContent { type: string; text?: string; [k: string]: unknown }

/** One `session/update` notification body (ACP SessionUpdate, kept loose: agents add fields). */
export interface AcpUpdate {
  sessionUpdate: string;
  content?: AcpContent | AcpContent[];
  toolCallId?: string;
  /** the tool's own name (OpenCode) */
  name?: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  rawOutput?: unknown;
  locations?: Array<{ path: string; line?: number }>;
  entries?: Array<{ content: string; status: string; priority?: string }>;
  [k: string]: unknown;
}

export interface AcpPermissionOption { optionId: string; name: string; kind: 'allow_once' | 'allow_always' | 'reject_once' | 'reject_always' | string }
export interface AcpPermissionRequest { sessionId: string; toolCall: AcpUpdate; options: AcpPermissionOption[] }
/** The client's answer: one of the offered options, or cancelled (the turn was stopped). */
export type AcpPermissionOutcome = { outcome: 'selected'; optionId: string } | { outcome: 'cancelled' };
/** the outcome, with the person's answers when the request was the agent's question (Qwen Code's ask_user_question: answers by question index) */
export type AcpPermissionReply = AcpPermissionOutcome & { answers?: Record<string, string> };

/** the agent asks the person to fill in a form (OpenCode's questions): the fields of `requestedSchema` */
export interface AcpFormRequest { sessionId: string; toolCallId?: string; message?: string; requestedSchema: { properties?: Record<string, Record<string, unknown>> } }
/** what was filled in; without `content`: declined */
export interface AcpFormReply { action: 'accept' | 'decline'; content?: Record<string, unknown> }

export interface AcpConfigOption { id: string; name?: string; category?: string; type?: string; currentValue?: unknown; options?: Array<{ value: string; name?: string }> }
export interface AcpSessionInfo {
  sessionId: string;
  configOptions?: AcpConfigOption[];
  models?: { currentModelId?: string; availableModels?: Array<{ modelId: string; name?: string }> };
  modes?: { currentModeId?: string; availableModes?: Array<{ id: string; name?: string }> };
}
export interface AcpInitResult {
  protocolVersion: number;
  agentCapabilities?: { loadSession?: boolean; mcpCapabilities?: { http?: boolean; sse?: boolean }; promptCapabilities?: Record<string, boolean>; sessionCapabilities?: Record<string, unknown> };
  agentInfo?: { name?: string; title?: string; version?: string };
  authMethods?: Array<{ id: string; name?: string }>;
}
export interface AcpMcpServerStdio { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }
export type AcpStopReason = 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' | string;

/** (its message is shown and logged: without the keys that may stand in it) */
export class AcpError extends Error {
  constructor(message: string, readonly code?: number, readonly data?: unknown) {
    super(withoutSecrets(message));
    this.name = 'AcpError';
  }
}

/**
 * What an agent says went wrong: the message of its error with the reason it sends beside it (`data`). The ACP library
 * makes "Internal error" of every error of an agent's own and puts what happened there – with the message alone neither
 * the person nor Kurultay (a part of a review that is too long is cut in two) knew what to do.
 */
export function acpErrorText(message: string | undefined, data: unknown): string {
  const d = data as { details?: unknown; message?: unknown } | null | undefined;
  const why = [data, d?.details, d?.message].find((x): x is string => typeof x === 'string' && !!x.trim())?.trim().slice(0, 2000);
  // (it may put the same words before what the agent itself says)
  const said = message?.trim().replace(/^internal error: (?=\S)/i, '') ?? '';
  if (!why || said.includes(why)) return said || 'ACP error';
  return !said || /^internal error\.?$/i.test(said) ? why : `${said}: ${why}`;
}

export interface AcpLaunch {
  command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv;
  /** what Kurultay can do for this agent beside asking for permission (told to it at the start) */
  capabilities?: Record<string, unknown>;
}

export interface AcpClientEvents {
  update: [sessionId: string, update: AcpUpdate];
  /** an agent-specific notification (e.g. `qwen/notify/...`) */
  notification: [method: string, params: unknown];
  stderr: [chunk: string];
  exit: [code: number | null, signal: string | null];
}

interface Pending { method: string; resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: NodeJS.Timeout }

/** how long an agent may take to begin a conversation. With servers of the person's beside Kurultay's (the first one) longer: it waits a minute for one that does not answer, and Claude Code 2.1.327 was seen to try such a one twice */
const beginsIn = (servers: AcpMcpServerStdio[]): number => (servers.length > 1 ? 200_000 : 120_000);

/**
 * Talks to one agent process. Requests the agent sends to us are answered by
 * `onPermission` (session/request_permission) or rejected as "method not found":
 * Kurultay does not offer fs or terminal capabilities, the agent uses its own tools.
 */
export class AcpClient extends EventEmitter<AcpClientEvents> {
  private proc?: ChildProcessWithoutNullStreams;
  private startedAt = 0;
  private buf = '';
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private exited = false;
  private stderrTail = '';
  /** requests of the agent that wait for their answer: it may take one back ($/cancel_request) */
  private readonly asked = new Map<number | string, AbortController>();
  /** answers a permission request (`gone`: the agent took it back); default: refuse (no UI attached) */
  onPermission: (req: AcpPermissionRequest, gone: AbortSignal) => Promise<AcpPermissionReply> = async (req) => {
    const reject = req.options.find((o) => o.kind === 'reject_once');
    return reject ? { outcome: 'selected', optionId: reject.optionId } : { outcome: 'cancelled' };
  };
  /** answers the agent's questions to the person; default: nobody to ask */
  onForm: (req: AcpFormRequest, gone: AbortSignal) => Promise<AcpFormReply> = async () => ({ action: 'accept', content: {} });
  init?: AcpInitResult;

  constructor(private readonly launch: AcpLaunch) {
    super();
  }

  get alive(): boolean {
    return !!this.proc && !this.exited;
  }

  start(): void {
    if (this.proc) throw new Error('ACP client already started');
    this.startedAt = Date.now();
    const p = spawn(this.launch.command, this.launch.args, { cwd: this.launch.cwd, env: this.launch.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc = p;
    p.stdout.setEncoding('utf8');
    p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d: string) => this.onData(d));
    p.stderr.on('data', (d: string) => {
      this.stderrTail = (this.stderrTail + d).slice(-8000);
      this.emit('stderr', d);
    });
    p.stdin.on('error', () => { /* the exit handler reports it */ });
    p.on('error', (e) => this.onExit(null, null, e));
    p.on('exit', (code, signal) => this.onExit(code, signal));
  }

  private onExit(code: number | null, signal: string | null, err?: Error): void {
    if (this.exited) return;
    this.exited = true;
    const why = err ? err.message : `exited (${signal ?? code})`;
    const tail = this.stderrTail.trim().split('\n').slice(-5).join('\n');
    for (const [, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      p.reject(new AcpError(`The agent ${why} during ${p.method}${tail ? `: ${tail}` : ''}`));
    }
    this.pending.clear();
    this.emit('exit', code, signal);
  }

  private onData(d: string): void {
    this.buf += d;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line) this.onLine(line);
    }
  }

  private onLine(line: string): void {
    let m: { id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string; data?: unknown } };
    try {
      m = JSON.parse(line);
    } catch {
      return; // agents may print stray lines; only JSON-RPC matters
    }
    if (m.method === undefined && m.id !== undefined) {
      const p = this.pending.get(Number(m.id));
      if (!p) return;
      this.pending.delete(Number(m.id));
      if (p.timer) clearTimeout(p.timer);
      if (m.error) p.reject(new AcpError(acpErrorText(m.error.message, m.error.data), m.error.code, m.error.data));
      else p.resolve(m.result);
      return;
    }
    if (!m.method) return;
    if (m.id === undefined) {
      if (m.method === 'session/update') {
        const prm = m.params as { sessionId: string; update: AcpUpdate };
        if (prm?.update) this.emit('update', prm.sessionId, prm.update);
      } else if (m.method === '$/cancel_request') this.asked.get((m.params as { requestId?: number | string } | undefined)?.requestId ?? '')?.abort();
      else this.emit('notification', m.method, m.params);
      return;
    }
    void this.answer(m.id, m.method, m.params);
  }

  private async answer(id: number | string, method: string, params: unknown): Promise<void> {
    const ctl = new AbortController();
    this.asked.set(id, ctl);
    try {
      if (method === 'session/request_permission') {
        const { answers, ...outcome } = await this.onPermission(params as AcpPermissionRequest, ctl.signal).catch((): AcpPermissionReply => ({ outcome: 'cancelled' }));
        this.write({ jsonrpc: '2.0', id, result: { outcome, ...(answers ? { answers } : {}) } });
      } else if (method === 'elicitation/create') {
        // (a form nobody fills in: OpenCode ends the whole turn when one is declined – without answers the agent goes on)
        this.write({ jsonrpc: '2.0', id, result: await this.onForm(params as AcpFormRequest, ctl.signal).catch((): AcpFormReply => ({ action: 'accept', content: {} })) });
      } else this.write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    } finally {
      this.asked.delete(id);
    }
  }

  private write(msg: unknown): void {
    if (!this.proc || this.exited) return;
    this.proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  request<T = unknown>(method: string, params: unknown, timeoutMs = 60_000): Promise<T> {
    if (!this.proc || this.exited) return Promise.reject(new AcpError(`The agent is not running (${method})`));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const p: Pending = { method, resolve: resolve as (v: unknown) => void, reject };
      if (timeoutMs > 0) {
        p.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new AcpError(`The agent did not answer ${method} in ${Math.round(timeoutMs / 1000)} s`));
        }, timeoutMs);
      }
      this.pending.set(id, p);
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  async initialize(clientVersion: string): Promise<AcpInitResult> {
    this.init = await this.request<AcpInitResult>('initialize', {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false, ...this.launch.capabilities },
      clientInfo: { name: 'kurultay', title: 'Kurultay', version: clientVersion },
    }, 60_000);
    return this.init;
  }

  newSession(cwd: string, mcpServers: AcpMcpServerStdio[] = []): Promise<AcpSessionInfo> {
    return this.request<AcpSessionInfo>('session/new', { cwd, mcpServers }, beginsIn(mcpServers));
  }

  /** load an earlier session; the agent replays its history as session/update notifications */
  loadSession(sessionId: string, cwd: string, mcpServers: AcpMcpServerStdio[] = []): Promise<unknown> {
    return this.request('session/load', { sessionId, cwd, mcpServers }, beginsIn(mcpServers));
  }

  /** a turn: resolves when the agent is done (or was cancelled) */
  prompt(sessionId: string, text: string, images: Array<{ mimeType: string; data: string }> = []): Promise<{ stopReason: AcpStopReason }> {
    return this.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }, ...images.map((i) => ({ type: 'image', ...i }))] }, 0);
  }

  cancel(sessionId: string): void {
    this.notify('session/cancel', { sessionId });
  }

  setConfigOption(sessionId: string, configId: string, value: string): Promise<unknown> {
    return this.request('session/set_config_option', { sessionId, configId, value }, 30_000);
  }

  /** it is being ended with what it started: when all of that is gone (reading the list of the processes takes a while on Windows) */
  private tree?: Promise<void>;
  private endAll(pid: number): Promise<void> {
    return (this.tree ??= Promise.race([endTree(pid, this.startedAt).catch(() => undefined), new Promise<void>((r) => void setTimeout(r, TREE_MS).unref())]));
  }

  /** stop the agent process, and – when it does not end by itself – what it started */
  async close(graceMs = 1500): Promise<void> {
    const p = this.proc;
    if (!p || this.exited) return this.tree;
    try { p.stdin.end(); } catch { /* already closed */ }
    const gone = new Promise<void>((r) => p.once('exit', () => r()));
    // it does not end by itself (it hangs): ended, and what it started with it – a build would run on without it
    const t = setTimeout(() => { if (p.pid) void this.endAll(p.pid); }, graceMs);
    let last: NodeJS.Timeout | undefined;
    await Promise.race([gone, new Promise<void>((r) => (last = setTimeout(r, graceMs + 3000)))]);
    clearTimeout(t);
    clearTimeout(last);
    // (the app that closes now could not end them any more)
    await this.tree;
    if (!this.exited) killTree(p.pid, true);
  }

  /**
   * End an agent that does not listen (Stop got no answer): at once, with everything it started – its command writes in
   * the folder until it is gone. Afterwards it counts as ended in any case – also when this computer does not say so
   * within `waitMs`.
   */
  async kill(waitMs = 3000): Promise<void> {
    const p = this.proc;
    if (!p || this.exited) return;
    const gone = new Promise<void>((r) => p.once('exit', () => r()));
    if (p.pid) await this.endAll(p.pid);
    let t: NodeJS.Timeout | undefined;
    await Promise.race([gone, new Promise<void>((r) => (t = setTimeout(r, waitMs)))]);
    clearTimeout(t);
    this.onExit(null, 'SIGKILL');
  }
}

/** kill a process and its children (Windows needs taskkill /T; elsewhere the process group is not ours, so SIGTERM/SIGKILL the pid) */
export function killTree(pid: number | undefined, hard = false): void {
  if (!pid) return;
  try {
    if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
    else process.kill(pid, hard ? 'SIGKILL' : 'SIGTERM');
  } catch { /* already gone */ }
}

/** the text of an agent message / tool content block (or several) */
export function contentText(c: AcpContent | AcpContent[] | undefined): string {
  if (!c) return '';
  const list = Array.isArray(c) ? c : [c];
  return list.map((x) => {
    if (typeof x.text === 'string') return x.text;
    const inner = (x as { content?: AcpContent }).content;
    return inner && typeof inner.text === 'string' ? inner.text : '';
  }).join('');
}
