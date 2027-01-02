/**
 * A small but real ACP agent for the desktop tests: it stands in for a bundled agent (KURULTAY_TEST_AGENT).
 * It talks to the Kurultay gateway like the real ones (OpenAI chat with tools, streamed), runs the
 * tool calls the (mock) model makes and reports them over ACP:
 *   write_file {path, content}   – writes in the session folder (kind edit, with the file); stopOnReject: the turn ends when it is refused
 *   run_command {command}        – asks permission (kind execute), then runs it in the session folder
 *   run_parallel {commands}      – several commands as steps of their own, asked at the same time (as Goose does)
 *   todo {items:[{content,status}]} – a plan update
 *   ask_user {question, kind?}   – asks permission with the question as the step's title (the "question" of an agent; kind other unless given)
 *   exit_plan_mode {plan}        – asks to stop planning as Qwen Code does (step ExitPlanMode, the plan as content, its four answers); says the option chosen
 *   ask_user_question {questions} – asks the person as Qwen Code 0.29 does: a request to allow "Ask user N question(s)" (Submit/Cancel) with
 *                                  the questions in _meta.qwenQuestions; says what came back as Qwen does ("User has provided the following answers" …)
 *   read_file {path}             – asks permission (kind read), then reads it (a .png or .jpg: as a picture)
 *   loop {limit?}                – the turn ends with the error of an agent that goes round in circles, or was allowed only so many steps
 *   <server>_<tool> {…}          – a tool of an MCP server the session was given (stdio), asked like any other step
 * Sessions are kept in its home folder, so session/load works after a restart.
 * Environment: TEST_AGENT_BASE_URL, TEST_AGENT_KEY, TEST_AGENT_HOME, TEST_AGENT_MODEL (default auto).
 *   deaf                         – starts a command and hears nothing any more (its process id is in the step's title: "build in 123")
 * TEST_AGENT_DEAF=<method>: from that request on it hears nothing any more (initialize, session/new, session/load, session/prompt) – as the "deaf" step
 * does in a turn; =model: it asked the model, and says nothing of the answer.
 * "/clear", "/reset" and "/new" begin its conversation anew, as in Qwen Code: what follows is kept under another id, which it does not tell.
 *                                Not while something runs in the background (the "background" step, until it has said so), and not when the project
 *                                has a command of that name (.qwen/commands/<name>.md): that one is a message to the model.
 * TEST_AGENT_REFUSE=<words>: no conversation is opened, for that reason.
 * TEST_AGENT_STEPS=<n>: how many requests a turn may have (default 20).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
interface Msg { role: string; content: string | null | Part[]; tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>; tool_call_id?: string }
interface Session { id: string; cwd: string; model: string; messages: Msg[]; always?: string[]; endNow?: boolean; stalled?: boolean; busy?: boolean; /** where it is kept since it began anew */ keptAs?: string }
interface McpServerSpec { name: string; command: string; args: string[]; env: Array<{ name: string; value: string }> }
interface McpTool { full: string; server: McpClient; name: string; description?: string; inputSchema?: unknown }

const BASE = process.env.TEST_AGENT_BASE_URL ?? '';
const KEY = process.env.TEST_AGENT_KEY ?? '';
const HOME = process.env.TEST_AGENT_HOME ?? join(process.cwd(), '.test-agent');
mkdirSync(join(HOME, 'sessions'), { recursive: true });
const sessions = new Map<string, Session>();
const cancels = new Map<string, AbortController>();
const waiting = new Map<number, (r: { result?: unknown; error?: unknown }) => void>();
let nextId = 9000;

const TOOLS = [
  { type: 'function', function: { name: 'write_file', description: 'Write a file', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'run_command', description: 'Run a shell command', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'run_parallel', description: 'Run commands at once', parameters: { type: 'object', properties: { commands: { type: 'array', items: { type: 'string' } } }, required: ['commands'] } } },
  { type: 'function', function: { name: 'todo', description: 'Set the plan', parameters: { type: 'object', properties: { items: { type: 'array', items: { type: 'object', properties: { content: { type: 'string' }, status: { type: 'string' } } } } } } } },
  { type: 'function', function: { name: 'exit_plan_mode', description: 'Present the plan', parameters: { type: 'object', properties: { plan: { type: 'string' } } } } },
  { type: 'function', function: { name: 'ask_user', description: 'Ask the user', parameters: { type: 'object', properties: { question: { type: 'string' } } } } },
  { type: 'function', function: { name: 'ask_user_question', description: 'Ask the user questions', parameters: { type: 'object', properties: { questions: { type: 'array' } } } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
];

/** a stdio MCP server of a session (one JSON-RPC message per line) */
class McpClient {
  private p: ChildProcessWithoutNullStreams;
  private n = 1;
  private pending = new Map<number, (m: { result?: unknown; error?: { message?: string } }) => void>();
  constructor(spec: McpServerSpec) {
    this.p = spawn(spec.command, spec.args, { env: { ...process.env, ...Object.fromEntries(spec.env.map((e) => [e.name, e.value])) }, stdio: ['pipe', 'pipe', 'pipe'] });
    createInterface({ input: this.p.stdout }).on('line', (l) => {
      const m = JSON.parse(l) as { id?: number; result?: unknown; error?: { message?: string } };
      if (m.id !== undefined) { this.pending.get(m.id)?.(m); this.pending.delete(m.id); }
    });
  }
  request(method: string, params: unknown): Promise<unknown> {
    const id = this.n++;
    this.p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return new Promise((res, rej) => this.pending.set(id, (m) => (m.error ? rej(new Error(m.error.message ?? 'mcp error')) : res(m.result))));
  }
  close(): void { this.p.kill(); }
}
const mcpTools = new Map<string, McpTool[]>();

async function connectMcp(sessionId: string, specs: unknown, registerMs = 0): Promise<void> {
  for (const t of mcpTools.get(sessionId) ?? []) t.server.close();
  const list: McpTool[] = [];
  for (const spec of Array.isArray(specs) ? (specs as McpServerSpec[]) : []) {
    const c = new McpClient(spec);
    await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test-agent', version: '1' } });
    const r = (await c.request('tools/list', {})) as { tools?: Array<{ name: string; description?: string; inputSchema?: unknown }> };
    for (const t of r.tools ?? []) list.push({ full: `${spec.name}_${t.name}`, server: c, name: t.name, description: t.description, inputSchema: t.inputSchema });
  }
  if (registerMs) await new Promise((res) => setTimeout(res, registerMs));
  mcpTools.set(sessionId, list);
}
const toolsOf = (s: Session) => [...TOOLS, ...(mcpTools.get(s.id) ?? []).map((t) => ({ type: 'function', function: { name: t.full, description: t.description ?? '', parameters: t.inputSchema ?? { type: 'object' } } }))];

const picture = (mime: string, data: string): Part => ({ type: 'image_url', image_url: { url: `data:${mime};base64,${data}` } });
const textOf = (m: Msg): string => (Array.isArray(m.content) ? m.content.map((x) => (x.type === 'text' ? x.text : '')).join('') : m.content ?? '');
const out = (m: unknown): void => { process.stdout.write(JSON.stringify(m) + '\n'); };
const update = (sessionId: string, u: Record<string, unknown>): void => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } });
const ask = (method: string, params: unknown): Promise<{ result?: unknown; error?: unknown }> => { const id = nextId++; out({ jsonrpc: '2.0', id, method, params }); return new Promise((r) => waiting.set(id, r)); };
const save = (s: Session): void => writeFileSync(join(HOME, 'sessions', `${s.keptAs ?? s.id}.json`), JSON.stringify(s));
const load = (id: string): Session | undefined => { const f = join(HOME, 'sessions', `${id}.json`); return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Session) : undefined; };

// --interactive: its own terminal interface (what `kurultay tui` opens): every line typed is one question to the gateway
const INTERACTIVE = process.argv.includes('--interactive');
if (INTERACTIVE) {
  process.stdout.write(`test agent on ${BASE}\n`);
  const lines = createInterface({ input: process.stdin });
  let queue = Promise.resolve();
  lines.on('line', (line) => {
    queue = queue.then(async () => {
      const res = await fetch(`${BASE}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` }, body: JSON.stringify({ model: process.env.TEST_AGENT_MODEL ?? 'auto', messages: [{ role: 'system', content: 'You are the test agent (terminal).' }, { role: 'user', content: line }] }) });
      const j = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      process.stdout.write(`agent> ${res.ok ? (j.choices?.[0]?.message?.content ?? '') : `error ${res.status}`}\n`);
    });
  });
  lines.on('close', () => void queue.then(() => process.exit(0)));
}

if (!INTERACTIVE) createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: unknown };
  if (m.method === undefined && m.id !== undefined) { waiting.get(m.id)?.(m); waiting.delete(m.id); return; }
  // (an error of the agent's own is "Internal error" with the reason beside it: the ACP library of OpenCode and Qwen Code makes that of it)
  void handle(m).catch((e: unknown) => { if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32603, message: 'Internal error', data: (e as { data?: object }).data ?? { details: String((e as Error)?.message ?? e) } } }); });
});

/** nothing runs in this process any more: no message is heard, not even the end of its input */
const goDeaf = (): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);

/** (as OpenCode: a moment after the conversation is open) */
const sayCommands = (s: Session): void => void setTimeout(() => update(s.id, { sessionUpdate: 'available_commands_update', availableCommands: [...['init', 'clear'].filter((name) => !commandsOf(s.cwd).includes(name)).map((name) => ({ name, _meta: { source: 'builtin-command' } })), ...commandsOf(s.cwd).map((name) => ({ name, _meta: { source: 'skill-dir-command' } }))] }), 20);
/** the project's own commands */
function commandsOf(cwd: string): string[] {
  const d = join(cwd, '.qwen', 'commands');
  return existsSync(d) ? readdirSync(d).map((f) => f.replace(/\.md$/, '')) : [];
}

async function handle(m: { id?: number; method?: string; params?: Record<string, unknown> }): Promise<void> {
  const p = m.params ?? {};
  const reply = (result: unknown): void => out({ jsonrpc: '2.0', id: m.id, result });
  if (m.method && process.env.TEST_AGENT_DEAF === m.method) {
    // (what an agent tells of itself beside any message – its commands are known now – says nothing of one it heard)
    if (m.method === 'session/prompt') update(String(p.sessionId), { sessionUpdate: 'available_commands_update', availableCommands: [] });
    goDeaf();
  }
  switch (m.method) {
    case 'initialize': return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: !process.env.TEST_AGENT_NO_IMAGES } }, agentInfo: { name: 'test-agent', version: '1.0.0' }, authMethods: [] });
    case 'session/new': {
      if (process.env.TEST_AGENT_REFUSE) throw new Error(process.env.TEST_AGENT_REFUSE);
      const s: Session = { id: `ts-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, cwd: String(p.cwd), model: process.env.TEST_AGENT_MODEL ?? 'auto', messages: [{ role: 'system', content: 'You are the test agent.' }] };
      sessions.set(s.id, s);
      save(s);
      // TEST_AGENT_MCP_LATE=<ms>: its MCP servers are connected in the background after the session opened, as Qwen
      // Code does – a message sent at once goes to the model without their tools
      const late = Number(process.env.TEST_AGENT_MCP_LATE ?? 0);
      // (and the tools it read reach its list a moment after – their answer was still on its way when Kurultay saw them read)
      if (late > 0) setTimeout(() => void connectMcp(s.id, p.mcpServers, 120), late);
      else await connectMcp(s.id, p.mcpServers);
      sayCommands(s);
      return reply({ sessionId: s.id, configOptions: [{ id: 'model', category: 'model', currentValue: s.model, options: [{ value: s.model }] }] });
    }
    case 'session/load': {
      const s = load(String(p.sessionId));
      if (!s) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32002, message: 'no such session' } });
      s.cwd = String(p.cwd ?? s.cwd);
      sessions.set(s.id, s);
      await connectMcp(s.id, p.mcpServers);
      for (const x of s.messages) {
        if (x.role === 'user') update(s.id, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: textOf(x) } });
        else if (x.role === 'assistant' && x.content) update(s.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: textOf(x) } });
      }
      sayCommands(s);
      return reply(null);
    }
    case 'session/set_config_option': {
      const s = sessions.get(String(p.sessionId));
      if (s && p.configId === 'model') { s.model = String(p.value); save(s); }
      return reply({});
    }
    case 'session/cancel': cancels.get(String(p.sessionId))?.abort(); return;
    case 'session/prompt': {
      const s = sessions.get(String(p.sessionId)) ?? load(String(p.sessionId));
      if (!s) return out({ jsonrpc: '2.0', id: m.id, error: { code: -32002, message: 'no such session' } });
      sessions.set(s.id, s);
      const parts = (p.prompt as Array<{ type?: string; text?: string; mimeType?: string; data?: string }>) ?? [];
      // (as OpenCode with Kurultay's part in it: a command it has comes as a message that names it)
      const text = parts.map((x) => x.text ?? '').join('').replace(/^\[Kurultay\] Run the command \/init\b/, 'Create AGENTS.md.');
      const word = /^\/(clear|reset|new)(\s|$)/.exec(text)?.[1];
      // (the files of the project's commands as they are now; the other names of "clear" are none when the project has that one)
      if (word && !commandsOf(s.cwd).some((name) => name === word || name === 'clear')) {
        if (s.busy) {
          s.busy = false;
          throw new Error("Stop the current session's running background tasks before starting a new session.");
        }
        Object.assign(s, { keptAs: `tc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, messages: s.messages.slice(0, 1) });
        save(s);
        update(s.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Context cleared. Previous messages are no longer in context.' } });
        return reply({ stopReason: 'end_turn' });
      }
      const pictures = parts.filter((x) => x.type === 'image');
      s.messages.push({ role: 'user', content: pictures.length ? [{ type: 'text', text }, ...pictures.map((x) => picture(x.mimeType!, x.data!))] : text });
      // (kept as it comes, as the real ones do: a process that is ended in the middle has it when it is started again)
      save(s);
      const ctl = new AbortController();
      cancels.set(s.id, ctl);
      try {
        const stop = await loop(s, ctl.signal);
        reply({ stopReason: stop });
      } finally {
        cancels.delete(s.id);
        save(s);
      }
      return;
    }
    default:
      if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  }
}

async function loop(s: Session, signal: AbortSignal): Promise<string> {
  for (let step = 0; step < Number(process.env.TEST_AGENT_STEPS ?? 20); step++) {
    if (signal.aborted) return 'cancelled';
    let res: Response;
    try {
      res = await fetch(`${BASE}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` }, body: JSON.stringify({ model: s.model, messages: s.messages, ...(s.stalled ? {} : { tools: toolsOf(s) }), stream: true }), signal });
    } catch {
      if (signal.aborted) return 'cancelled';
      throw new Error('the model server did not answer');
    }
    s.stalled = false;
    if (process.env.TEST_AGENT_DEAF === 'model') goDeaf();
    if (!res.ok) throw new Error(`model error ${res.status}: ${(await res.text()).slice(0, 300)}`);
    let content = '';
    const calls: Array<{ id: string; name: string; args: string }> = [];
    let usage: { prompt_tokens?: number } | undefined;
    try {
      // read as it comes, as a real agent does (OpenCode, Qwen Code): each piece of text is sent to Kurultay at once
      const lines = async function* (): AsyncGenerator<string> {
        const reader = res.body!.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const r = await reader.read();
          if (r.done) break;
          buf += dec.decode(r.value, { stream: true });
          for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
            yield buf.slice(0, i).replace(/\r$/, '');
            buf = buf.slice(i + 1);
          }
        }
        buf += dec.decode();
        if (buf) yield buf;
      };
      for await (const line of lines()) {
        if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
        const j = JSON.parse(line.slice(5)) as { choices?: Array<{ delta?: { content?: string; reasoning_content?: string; tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }> } }>; usage?: { prompt_tokens?: number } };
        if (j.usage) usage = j.usage;
        const d = j.choices?.[0]?.delta;
        if (d?.reasoning_content) update(s.id, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: d.reasoning_content } });
        if (d?.content) { content += d.content; update(s.id, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: d.content } }); }
        for (const tc of d?.tool_calls ?? []) {
          const c = (calls[tc.index] ??= { id: tc.id ?? `c${Date.now()}${tc.index}`, name: '', args: '' });
          if (tc.function?.name) c.name = tc.function.name;
          if (tc.function?.arguments) c.args += tc.function.arguments;
        }
      }
    } catch {
      if (signal.aborted) return 'cancelled';
      throw new Error('the answer broke off');
    }
    if (usage?.prompt_tokens) update(s.id, { sessionUpdate: 'usage_update', used: usage.prompt_tokens, size: 32768 });
    s.messages.push({ role: 'assistant', content: content || null, ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: c.args } })) } : {}) });
    if (!calls.length) return 'end_turn';
    for (const c of calls) {
      if (signal.aborted) return 'cancelled';
      const result = await tool(s, c, signal);
      s.messages.push({ role: 'tool', tool_call_id: c.id, content: result });
    }
    if (s.stalled) s.messages.push({ role: 'user', content: '<system-reminder>Tool use has ended for this turn. The same shell commands keep failing with the same exit codes. Answer the user\'s original request now from the available evidence. State any remaining blocker honestly. Do not call tools.</system-reminder>' });
    if (s.endNow) {
      s.endNow = false;
      return 'end_turn';
    }
  }
  return 'max_turn_requests';
}

/** a step whose arguments name a file with `until` goes on until that file is there: a test looks at what is said meanwhile */
const held = async (a: Record<string, unknown>, signal: AbortSignal): Promise<void> => {
  while (typeof a.until === 'string' && !existsSync(a.until) && !signal.aborted) await new Promise((r) => setTimeout(r, 20));
};

async function tool(s: Session, c: { id: string; name: string; args: string }, signal: AbortSignal): Promise<string | Part[]> {
  let a: Record<string, unknown> = {};
  try { a = JSON.parse(c.args || '{}') as Record<string, unknown>; } catch { return 'bad arguments'; }
  const abs = (p: string): string => (isAbsolute(p) ? p : join(s.cwd, p));
  if (c.name === 'write_file') {
    const path = abs(String(a.path));
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: `write ${String(a.path)}`, kind: 'edit', status: 'in_progress', locations: [{ path }], rawInput: a });
    const perm = await permission(s, c.id, `write ${String(a.path)}`, 'edit', [path]);
    if (!perm) {
      update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'failed' });
      if (a.stopOnReject) s.endNow = true;
      return 'the user refused';
    }
    const old = existsSync(path) ? readFileSync(path, 'utf8') : null;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, String(a.content ?? ''));
    update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'completed', content: [{ type: 'diff', path, oldText: old, newText: String(a.content ?? '') }] });
    return 'written';
  }
  if (c.name === 'run_command') {
    const cmd = String(a.command);
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: cmd, kind: 'execute', status: 'pending', rawInput: a });
    const perm = await permission(s, c.id, cmd, 'execute', []);
    if (!perm) {
      update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'failed' });
      // OpenCode and Qwen Code end the turn at a rejected step, without a word
      if (a.stopOnReject) s.endNow = true;
      return 'the user refused to run it';
    }
    update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'in_progress' });
    // a stop ends the command with everything it started (as the real agents do): the shell's children too
    const r = await new Promise<string>((resolve) => {
      const child = spawn(cmd, { cwd: s.cwd, shell: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (d: Buffer) => (out += d.toString()));
      child.stderr.on('data', (d: Buffer) => (out += d.toString()));
      const timer = setTimeout(() => stop(), 60_000);
      const stop = () => {
        if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        else {
          try {
            process.kill(-child.pid!, 'SIGKILL');
          } catch {
            child.kill('SIGKILL');
          }
        }
      };
      child.on('close', (code) => {
        clearTimeout(timer);
        resolve(`${code ? `exit ${code}\n` : ''}${out}`);
      });
      signal.addEventListener('abort', stop, { once: true });
    });
    update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: r.slice(0, 2000) } }] });
    return r;
  }
  if (c.name === 'run_parallel') {
    const cmds = Array.isArray(a.commands) ? a.commands.map(String) : [];
    const outs = await Promise.all(cmds.map((cmd, i) => tool(s, { id: `${c.id}-${i}`, name: 'run_command', args: JSON.stringify({ command: cmd }) }, signal)));
    return outs.join('\n---\n');
  }
  if (c.name === 'todo') {
    update(s.id, { sessionUpdate: 'plan', entries: ((a.items as Array<{ content: string; status: string }>) ?? []).map((x) => ({ content: x.content, status: x.status, priority: 'medium' })) });
    return 'ok';
  }
  if (c.name === 'read_file') {
    const path = abs(String(a.path));
    // (OpenCode names only its tool at first: the file comes with the next word of the step)
    if (a.late) update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: 'read', kind: 'read', status: 'pending', locations: [], rawInput: {} });
    update(s.id, { sessionUpdate: a.late ? 'tool_call_update' : 'tool_call', toolCallId: c.id, title: a.late ? 'read' : `read ${String(a.path)}`, kind: 'read', status: a.late ? 'in_progress' : 'pending', locations: [{ path }], rawInput: a });
    // (OpenCode does a step while the model writes the next one: `beside` names the file that one comes with)
    if (a.beside) update(s.id, { sessionUpdate: 'tool_call', toolCallId: `${c.id}-beside`, title: 'kurultay_review_comment', kind: 'other', status: 'pending', rawInput: {} });
    await held(a, signal);
    if (!(await permission(s, c.id, `read ${String(a.path)}`, 'read', [path]))) { update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'failed' }); return 'refused'; }
    // a picture is shown to the model, as the real agents do
    const mime = /\.png$/i.test(path) ? 'image/png' : /\.jpe?g$/i.test(path) ? 'image/jpeg' : undefined;
    if (mime && existsSync(path)) {
      update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'completed' });
      return [{ type: 'text', text: 'the picture:' }, picture(mime, readFileSync(path).toString('base64'))];
    }
    const text = existsSync(path) ? readFileSync(path, 'utf8') : 'no such file';
    update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: text.slice(0, 2000) } }] });
    await held({ until: a.beside }, signal);
    return text;
  }
  const mcp = (mcpTools.get(s.id) ?? []).find((t) => t.full === c.name);
  if (mcp) {
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: c.name, kind: 'other', status: 'pending', rawInput: a });
    await held(a, signal);
    if (!(await permission(s, c.id, c.name, 'other', []))) { update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'failed' }); return 'refused'; }
    const r = (await mcp.server.request('tools/call', { name: mcp.name, arguments: a })) as { content?: Array<{ text?: string }> };
    const text = (r.content ?? []).map((x) => x.text ?? '').join('');
    update(s.id, { sessionUpdate: 'tool_call_update', toolCallId: c.id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text } }] });
    return text;
  }
  // an agent that dies in the middle of the work (out of memory, killed)
  if (c.name === 'crash') {
    process.stderr.write('FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory\n');
    process.exit(134);
  }
  // … and one that stops its turn because it goes round in circles, as Qwen Code 0.31 and later
  if (c.name === 'loop') throw Object.assign(new Error('Tool-call loop protection stopped this turn.'), { data: { code: 'LOOP_DETECTED', ...(a.limit ? { loopType: 'turn_tool_call_cap', toolCallLimit: a.limit } : {}) } });
  // … or takes its own tools away for that: the model has to answer with what it has (Qwen Code's guard of stalled steps)
  if (c.name === 'background') { s.busy = true; return 'it runs'; }
  if (c.name === 'stall') { s.stalled = true; return 'exit 1'; }
  // an agent that hangs: its step fails and it never goes on, not even when asked to stop
  if (c.name === 'hang') {
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: 'task', kind: 'other', status: 'failed', content: [{ type: 'content', content: { type: 'text', text: 'Task cancelled' } }] });
    return new Promise<string>(() => undefined);
  }
  // an agent that hears nothing any more in the middle of a command (its process id is told): only its end stops it
  if (c.name === 'deaf') {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300000)'], { stdio: 'ignore', detached: process.platform !== 'win32' });
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: `build in ${child.pid}`, kind: 'execute', status: 'in_progress' });
    setTimeout(goDeaf, 50);
    return new Promise<string>(() => undefined);
  }
  // a step that is allowed but never starts (OpenCode: a step it aborted, asked again, then never ran)
  if (c.name === 'never_start') {
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: 'dir', kind: 'execute', status: 'pending' });
    await permission(s, c.id, 'dir', 'execute', []);
    return new Promise<string>(() => undefined);
  }
  // an edit that never ends (seen: OpenCode's after an edit outside the folder was allowed)
  if (c.name === 'edit_forever') {
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: 'edit a.txt', kind: 'edit', status: 'in_progress', locations: [{ path: abs('a.txt') }] });
    return new Promise<string>(() => undefined);
  }
  // a command that runs and never ends (a build whose tests hang)
  if (c.name === 'run_forever') {
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: 'mvn test', kind: 'execute', status: 'in_progress' });
    return new Promise<string>(() => undefined);
  }
  if (c.name === 'exit_plan_mode') {
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title: 'ExitPlanMode: Plan:', kind: 'think', status: 'pending' });
    const r = await ask('session/request_permission', { sessionId: s.id, toolCall: { toolCallId: c.id, title: 'Plan:', kind: 'think', content: [{ type: 'content', content: { type: 'text', text: String(a.plan ?? '') } }] }, options: [{ optionId: 'restore_previous', name: 'Yes, restore previous mode (default)', kind: 'allow_once' }, { optionId: 'proceed_always', name: 'Yes, and auto-accept edits', kind: 'allow_always' }, { optionId: 'proceed_once', name: 'Yes, and manually approve edits', kind: 'allow_once' }, { optionId: 'cancel', name: 'No, keep planning (esc)', kind: 'reject_once' }] });
    const o = (r.result as { outcome?: { outcome: string; optionId?: string } } | undefined)?.outcome;
    return `plan answer: ${o?.optionId ?? o?.outcome ?? 'none'}`;
  }
  if (c.name === 'ask_user_question') {
    const qs = (a.questions ?? []) as Array<{ question: string; header?: string }>;
    const title = `Ask user ${qs.length} question${qs.length > 1 ? 's' : ''}`;
    update(s.id, { sessionUpdate: 'tool_call', toolCallId: c.id, title, kind: 'think', status: 'pending', rawInput: a });
    const r = await ask('session/request_permission', { sessionId: s.id, toolCall: { toolCallId: c.id, status: 'pending', title, kind: 'think', content: [], rawInput: a, _meta: { toolName: 'ask_user_question', qwenInteractionKind: 'user_question', qwenQuestions: qs } }, options: [{ optionId: 'proceed_once', name: 'Submit', kind: 'allow_once' }, { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' }] });
    const res = r.result as { outcome?: { outcome: string; optionId?: string }; answers?: Record<string, string> } | undefined;
    if (res?.outcome?.outcome !== 'selected' || res.outcome.optionId !== 'proceed_once') return 'User declined to answer the questions.';
    const lines = Object.entries(res.answers ?? {}).flatMap(([k, v]) => (qs[Number(k)] && String(Number(k)) === k ? [`**${qs[Number(k)].header || `Question ${Number(k) + 1}`}**: ${v}`] : []));
    return `User has provided the following answers:\n\n${lines.length ? lines.join('\n') : 'No valid answers were provided.'}`;
  }
  if (c.name === 'ask_user') {
    const ok = await permission(s, c.id, String(a.question ?? 'a question'), String(a.kind ?? 'other'), []);
    return ok ? 'the user said yes' : 'the user said no';
  }
  return `unknown tool ${c.name}`;
}

async function permission(s: Session, id: string, title: string, kind: string, paths: string[]): Promise<boolean> {
  // "Always allow" holds for the rest of the session – for that command only (OpenCode and Qwen Code keep
  // the command's pattern), for other kinds of step for the kind
  const what = kind === 'execute' ? `${kind}:${title}` : kind;
  if (s.always?.includes(what)) return true;
  const r = await ask('session/request_permission', { sessionId: s.id, toolCall: { toolCallId: id, title, kind, locations: paths.map((path) => ({ path })) }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] });
  const o = (r.result as { outcome?: { outcome: string; optionId?: string } } | undefined)?.outcome;
  if (o?.outcome === 'selected' && o.optionId === 'always') s.always = [...(s.always ?? []), what];
  return o?.outcome === 'selected' && o.optionId !== 'reject';
}
