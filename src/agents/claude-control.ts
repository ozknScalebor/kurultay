/**
 * One running Claude Code: lines of JSON in both directions (`--input-format stream-json`), the questions it asks the one
 * who started it (may this tool be used, what does the hook say) and what it can be asked (stop the turn, other settings).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { endTree } from '../util/process-tree.js';

type Json = Record<string, unknown>;

/** a message it prints (loose: a new version adds fields and kinds) */
export interface ClaudeMessage {
  type: string;
  subtype?: string;
  message?: { id?: string; model?: string; role?: string; content?: unknown; usage?: Json };
  parent_tool_use_id?: string | null;
  [k: string]: unknown;
}

/** the question whether a tool may be used (`can_use_tool`) */
export interface ToolAsk {
  tool_name: string;
  input: Json;
  tool_use_id: string;
  agent_id?: string;
  /** where a path of the call leads, when that is outside the folder it works in */
  blocked_path?: string;
  [k: string]: unknown;
}
export type ToolAnswer = { behavior: 'allow'; updatedInput: Json } | { behavior: 'deny'; message: string; interrupt?: boolean };

/** a call it is about to make, before any rule is looked at (the hook PreToolUse) */
export interface ToolCall { hook_event_name?: string; tool_name: string; tool_input: Json; tool_use_id: string; agent_id?: string; /** "plan" while it plans */ permission_mode?: string; [k: string]: unknown }

export interface ClaudeHandlers {
  /** `gone`: it took the question back (its turn was stopped) */
  ask(q: ToolAsk, gone: AbortSignal): Promise<ToolAnswer>;
  /** what the hook answers; `gone`: nobody waits for it any more */
  before(call: ToolCall, gone: AbortSignal): Json | Promise<Json>;
}

export interface ClaudeLaunch { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }

/** how long an answer of it is waited for (it answers from memory; its start loads the project's settings first) */
const ANSWER_MS = 90_000;
/** how long it waits for the answer of a hook, in seconds: the person may come back days later (no timer runs longer than 24.8 days) */
const HOOK_S = 2_000_000;

export class ClaudeProcess extends EventEmitter<{ message: [ClaudeMessage]; stderr: [string]; exit: [code: number | null, signal: string | null] }> {
  private readonly child: ChildProcessWithoutNullStreams;
  private buf = '';
  private next = 1;
  private readonly waiting = new Map<string, { resolve: (v: Json) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private readonly asked = new Map<string, AbortController>();
  private tail = '';
  private readonly at = Date.now();
  private tree?: Promise<void>;
  /** it ended, or could not be started */
  gone = false;

  constructor(launch: ClaudeLaunch, private readonly on_: ClaudeHandlers) {
    super();
    const p = this.child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: launch.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    p.stdout.setEncoding('utf8');
    p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d: string) => this.data(d));
    p.stderr.on('data', (d: string) => {
      // (it says of every model that is not its maker's that it does not know it)
      const said = d.replace(/^\[claude-code:unrecognized_model\].*\n?/gm, '');
      if (!said) return;
      this.tail = (this.tail + said).slice(-4000);
      this.emit('stderr', said);
    });
    p.stdin.on('error', () => { /* its end says it */ });
    p.on('error', (e) => this.ended(null, null, e));
    // (what it printed last is read before its end is told – at most a moment: a program it started may hold its output)
    p.on('exit', (code, signal) => setTimeout(() => this.ended(code, signal), 300));
    p.on('close', (code, signal) => this.ended(code, signal));
  }

  get pid(): number | undefined {
    return this.child.pid;
  }

  /** the last lines it wrote to its error output */
  get lastWords(): string {
    return this.tail.trim().split('\n').slice(-6).join('\n');
  }

  private ended(code: number | null, signal: string | null, err?: Error): void {
    if (this.gone) return;
    this.gone = true;
    if (err) this.tail += `\n${err.message}`;
    const why = new Error(`Claude Code ended (${signal ?? code ?? 'it could not be started'})${this.lastWords ? `: ${this.lastWords}` : ''}`);
    for (const w of this.waiting.values()) {
      clearTimeout(w.timer);
      w.reject(why);
    }
    this.waiting.clear();
    for (const a of this.asked.values()) a.abort();
    this.emit('exit', code, signal);
  }

  private data(d: string): void {
    this.buf += d;
    for (let i; (i = this.buf.indexOf('\n')) >= 0; ) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (line) this.line(line);
    }
  }

  private line(line: string): void {
    let m: ClaudeMessage;
    try {
      m = JSON.parse(line) as ClaudeMessage;
    } catch {
      return; // (a line that is none of the protocol)
    }
    if (!m || typeof m !== 'object') return;
    if (m.type === 'control_response') {
      const r = (m.response ?? {}) as { request_id?: string; subtype?: string; error?: unknown; response?: Json };
      const w = this.waiting.get(r.request_id ?? '');
      if (!w) return;
      this.waiting.delete(r.request_id!);
      clearTimeout(w.timer);
      if (r.subtype === 'error') w.reject(new Error(String(r.error ?? 'refused')));
      else w.resolve(r.response ?? {});
    } else if (m.type === 'control_request') void this.question(String(m.request_id), (m.request ?? {}) as Json);
    else if (m.type === 'control_cancel_request') this.asked.get(String(m.request_id))?.abort();
    else this.emit('message', m);
  }

  private async question(id: string, q: Json): Promise<void> {
    const gone = new AbortController();
    this.asked.set(id, gone);
    const answer = (body: Json): void => this.write({ type: 'control_response', response: { request_id: id, ...body } });
    try {
      if (q.subtype === 'can_use_tool') answer({ subtype: 'success', response: await this.on_.ask(q as unknown as ToolAsk, gone.signal) });
      else if (q.subtype === 'hook_callback') answer({ subtype: 'success', response: await this.on_.before((q.input ?? {}) as ToolCall, gone.signal) });
      else answer({ subtype: 'error', error: `not known here: ${String(q.subtype)}` });
    } catch (e) {
      // (without an answer it would wait for ever; a hook that fails keeps the call from being made)
      answer({ subtype: 'error', error: e instanceof Error ? e.message : String(e) });
    } finally {
      this.asked.delete(id);
    }
  }

  write(m: unknown): void {
    if (!this.gone) this.child.stdin.write(JSON.stringify(m) + '\n');
  }

  /** ask it for something; its answer */
  control(request: Json, ms = ANSWER_MS): Promise<Json> {
    if (this.gone) return Promise.reject(new Error(`Claude Code is not running${this.lastWords ? `: ${this.lastWords}` : ''}`));
    const id = `kurultay-${this.next++}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`Claude Code did not answer ${String(request.subtype)} in ${Math.round(ms / 1000)} s`));
      }, ms);
      this.waiting.set(id, { resolve, reject, timer });
      this.write({ type: 'control_request', request_id: id, request });
    });
  }

  /**
   * The first thing it is told: every call of a tool is asked about before it is made, whatever a rule of the project says –
   * and so is a work tree of its own, which a sub-agent of the project may want. It also says when a sub-agent starts, and
   * when a conversation was shortened (`SessionStart`, for a sub-agent's the only word of it)
   */
  start(): Promise<Json> {
    const ask = [{ matcher: null, hookCallbackIds: ['kurultay'], timeout: HOOK_S, onFailure: 'block' }];
    return this.control({ subtype: 'initialize', hooks: { PreToolUse: ask, WorktreeCreate: ask, SubagentStart: ask, SessionStart: [{ ...ask[0], matcher: 'compact' }] } });
  }

  /** nothing more comes: it ends by itself (within `ms`, else it is ended) */
  async close(ms = 1000): Promise<void> {
    if (this.gone) return this.tree;
    const gone = new Promise<void>((r) => this.once('exit', () => r()));
    try { this.child.stdin.end(); } catch { /* closed */ }
    const t = setTimeout(() => void this.kill(), ms);
    await gone;
    clearTimeout(t);
    await this.tree;
  }

  /** it is ended, with everything it started: a command that does not listen, or a server, would run on without it */
  kill(): Promise<void> {
    return (this.tree ??= this.gone || !this.child.pid ? Promise.resolve() : endTree(this.child.pid, this.at).catch(() => undefined));
  }
}
