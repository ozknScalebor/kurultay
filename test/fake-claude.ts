/**
 * A stand-in for the program "claude", for the tests of Kurultay's side of its protocol (claude-acp.ts and what belongs to
 * it): it speaks the same lines of JSON and does what the message tells it – no model and no gateway.
 *
 * A message that begins with "DO " carries a list of steps (JSON), done in order:
 *   {say: text}                    an answer, as it comes in pieces
 *   {line: {...}}                  that message, as it is ("$turn": the id of the person's message)
 *   {call: [id, tool, input]}      a call of a tool: the hook is asked first, then, when the hook says "ask", the one who started
 *                                  it; then its answer ({gives: text}, {fails: text}; `runs: false`: it is asked, and never
 *                                  answered; `early`: asked about before it is told; `leads`: where a path of it leads; `agent`:
 *                                  whose it is; `plans`: it is planning; `changed`: what a hook of the project makes of it)
 *   {shortened: id, type: name}   a conversation was shortened – its own (""), or that sub-agent's (the hook SessionStart)
 *   {tree: name}                   it asks for a work tree of its own (the hook WorktreeCreate)
 *   {begins: id, type: name}       a sub-agent of that kind begins (the hook SubagentStart)
 *   {wait: ms}, {until: "interrupt"}, {deaf: n} (the first n interrupts are not heard)
 *   {starts: true}                 a command that does not listen to being ended
 *   {error: words}                 on the error output
 *   {end: {...}}                   the last message of the turn, with these fields (without it: a good end)
 *   {exit: code}                   the program ends
 *   {after: {...}}                 a message when the turn is over
 * Any other text is answered with "You said: …". What it was started with and what it got is written to
 * fake-claude.jsonl in its folder (CLAUDE_CONFIG_DIR).
 */
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

type Json = Record<string, unknown>;
type Do = { say?: string; line?: Json; call?: [string, string, Json]; gives?: unknown; fails?: string; runs?: boolean; early?: boolean; leads?: string; agent?: string; plans?: boolean; changed?: Json; tree?: string; begins?: string; type?: string; shortened?: string; starts?: boolean; wait?: number; until?: string; deaf?: number; error?: string; end?: Json; exit?: number; after?: Json };

const version = process.env.FAKE_CLAUDE_VERSION ?? '2.1.358';
if (process.argv.includes('--version')) {
  process.stdout.write(`${version} (Claude Code)\n`);
  process.exit(0);
}

const home = process.env.CLAUDE_CONFIG_DIR ?? '.';
mkdirSync(home, { recursive: true });
const keep = (m: Json): void => appendFileSync(join(home, 'fake-claude.jsonl'), `${JSON.stringify(m)}\n`);
const arg = (name: string): string | undefined => process.argv[process.argv.indexOf(name) + 1];
const textOf = (name: string): string | undefined => { try { return readFileSync(arg(name)!, 'utf8'); } catch { return undefined; } };
const read = (name: string): unknown => JSON.parse(textOf(name) ?? 'null') ?? undefined;
const session = arg(process.argv.includes('--resume') ? '--resume' : '--session-id') ?? '';
keep({ started: process.argv.slice(2), pid: process.pid, cwd: process.cwd(), env: process.env, settings: read('--settings'), mcp: read('--mcp-config'), prompt: textOf('--append-system-prompt-file') });

// (its record of the conversation: what makes it go on with it)
const records = join(home, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
const out = (m: Json): void => void process.stdout.write(`${JSON.stringify({ session_id: session, ...m })}\n`);

if (process.env.FAKE_CLAUDE_LOGS) {
  // (what it says of its MCP servers stands in the person's own folder)
  const own = join(process.env.HOME!, ...(process.platform === 'win32' ? ['claude-cli-nodejs', 'Cache'] : process.platform === 'darwin' ? ['Library', 'Caches', 'claude-cli-nodejs'] : ['claude-cli-nodejs']), process.cwd().replace(/[^a-zA-Z0-9]/g, '-'), 'mcp-logs-tracker');
  mkdirSync(own, { recursive: true });
  appendFileSync(join(own, 'x.jsonl'), `${JSON.stringify({ sessionId: session })}\n`);
  keep({ logs: join(own, 'x.jsonl') });
}
if (!process.argv.includes('-p')) {
  // its own terminal: nothing of the protocol
  process.stdout.write('the terminal of Claude Code\n');
  if (!process.env.FAKE_CLAUDE_STAYS) process.exit(Number(process.env.FAKE_CLAUDE_EXIT ?? 0));
  process.on('SIGINT', () => keep({ heard: 'SIGINT' }));
  process.on('SIGTERM', () => { keep({ heard: 'SIGTERM' }); process.exit(7); });
  await new Promise(() => setInterval(() => undefined, 1000));
}
// (it may say something of its own before it was asked anything)
out({ type: 'system', subtype: 'starting' });
if (process.env.FAKE_CLAUDE_FIRST) process.stdout.write(`${process.env.FAKE_CLAUDE_FIRST}\n`);
if (process.env.FAKE_CLAUDE_BROKEN) {
  process.stderr.write(`${process.env.FAKE_CLAUDE_BROKEN}\n`);
  process.exit(3);
}

let asked = 0;
const waiting = new Map<string, (r: Json) => void>();
const ask = (request: Json): Promise<Json> => new Promise((resolve) => {
  const id = `q${++asked}`;
  waiting.set(id, resolve);
  out({ type: 'control_request', request_id: id, request });
});
let interrupted: (() => void) | undefined;
let stopped = false;
let deaf = 0;
let messages = 0;

const text = (words: string): void => {
  const id = `msg_${++messages}`;
  out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_start', message: { id } } });
  for (const w of words.match(/\S+\s*|\s+/g) ?? []) out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: w } } });
  out({ type: 'assistant', parent_tool_use_id: null, message: { id, role: 'assistant', model: 'auto', content: [{ type: 'text', text: words }] } });
  out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_delta', usage: { input_tokens: 1000, output_tokens: 10 } } });
  out({ type: 'stream_event', parent_tool_use_id: null, event: { type: 'message_stop' } });
};

async function call(s: Do): Promise<void> {
  const [id, tool, given] = s.call!;
  let input = given;
  const told = (): void => out({ type: 'assistant', parent_tool_use_id: null, message: { id: `msg_${++messages}`, role: 'assistant', model: 'auto', content: [{ type: 'tool_use', id, name: tool, input }] } });
  if (!s.early) told();
  const before = await ask({ subtype: 'hook_callback', callback_id: 'kurultay', input: { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, tool_use_id: id, permission_mode: s.plans ? 'plan' : 'default', ...(s.agent ? { agent_id: s.agent } : {}) } });
  const says = (before.hookSpecificOutput ?? {}) as { permissionDecision?: string; permissionDecisionReason?: string; updatedInput?: Json; additionalContext?: string };
  const decides = says.permissionDecision;
  keep({ hook: id, decides: decides ?? (before.error ? 'failed' : 'nothing'), ...(says.additionalContext ? { told: says.additionalContext } : {}) });
  input = s.changed ?? says.updatedInput ?? input;
  // (a hook that fails keeps the call from being made)
  const answer: Json = decides === 'deny' || before.error ? { behavior: 'deny', message: says.permissionDecisionReason ?? String(before.error) } : decides === 'ask' ? await ask({ subtype: 'can_use_tool', tool_name: tool, input, tool_use_id: id, ...(s.leads ? { blocked_path: s.leads } : {}), ...(s.agent ? { agent_id: s.agent } : {}) }) : { behavior: 'allow' };
  keep({ asked: id, answer });
  if (s.early) told();
  if (s.runs === false || stopped) return;
  const no = answer.behavior !== 'allow';
  out({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: no ? String(answer.message) : s.fails ?? s.gives ?? 'done', ...(no || s.fails ? { is_error: true } : {}) }] } });
}

async function turn(uuid: string, said: string): Promise<void> {
  // (a Stop that comes before it begins with the message is lost)
  if (process.env.FAKE_CLAUDE_LATE) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_CLAUDE_LATE)));
  stopped = false;
  // (an older one does not tell when it begins)
  if (!process.env.FAKE_CLAUDE_QUIET) out({ type: 'command_lifecycle', command_uuid: uuid, state: 'started' });
  let end: Json | undefined;
  const filled = (m: Json): Json => JSON.parse(JSON.stringify(m).replaceAll('$turn', uuid)) as Json;
  const steps: Do[] = /^\s*DO /.test(said) ? JSON.parse(said.trim().slice(3)) as Do[] : [{ say: `You said: ${said}` }];
  for (const s of steps) {
    if (stopped) break;
    if (s.deaf) deaf = s.deaf;
    if (s.say !== undefined) text(s.say);
    if (s.line) out(filled(s.line));
    if (s.call) await call(s);
    if (s.starts) keep({ command: spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], { stdio: 'inherit' }).pid });
    if (s.begins) keep({ began: s.begins, answer: await ask({ subtype: 'hook_callback', callback_id: 'kurultay', input: { hook_event_name: 'SubagentStart', agent_id: s.begins, agent_type: s.type } }) });
    if (s.shortened !== undefined) keep({ shortened: s.shortened, answer: await ask({ subtype: 'hook_callback', callback_id: 'kurultay', input: { hook_event_name: 'SessionStart', source: 'compact', ...(s.shortened ? { agent_id: s.shortened, agent_type: s.type } : {}) } }) });
    if (s.tree) keep({ tree: s.tree, answer: await ask({ subtype: 'hook_callback', callback_id: 'kurultay', input: { hook_event_name: 'WorktreeCreate', name: s.tree } }) });
    if (s.wait) await new Promise((r) => setTimeout(r, s.wait));
    if (s.until && !stopped) await new Promise<void>((r) => (interrupted = r));
    if (s.error) process.stderr.write(`${s.error}\n`);
    if (s.exit !== undefined) process.exit(s.exit);
    if (s.end) end = s.end;
  }
  if (stopped) out({ type: 'result', subtype: 'error_during_execution', is_error: true, terminal_reason: 'aborted_streaming', errors: [] });
  // (however often it is told to go on, it has no room)
  else if (process.env.FAKE_CLAUDE_TIRED) out({ type: 'result', is_error: true, terminal_reason: 'rapid_refill_breaker', result: 'Autocompact is thrashing' });
  else out({ type: 'result', subtype: 'success', is_error: false, result: '', ...end });
  for (const s of steps) if (s.after) out(filled(s.after));
}

let after = Promise.resolve();
const lines = createInterface({ input: process.stdin });
lines.on('line', (line) => {
  const m = JSON.parse(line) as Json;
  keep({ got: m });
  if (m.type === 'control_response') {
    const r = m.response as { request_id: string; response?: Json; subtype?: string; error?: string };
    waiting.get(r.request_id)?.(r.response ?? { error: r.error });
    waiting.delete(r.request_id);
  } else if (m.type === 'control_request') {
    const q = m.request as Json;
    const answer = (body: Json): void => out({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success', ...body } });
    if (q.subtype === 'initialize' && process.env.FAKE_CLAUDE_REFUSES) answer({ subtype: 'error', error: process.env.FAKE_CLAUDE_REFUSES });
    else if (q.subtype === 'initialize') answer({ response: { commands: [{ name: 'compact', builtin: true }, { name: 'clear', builtin: true }, { name: 'deploy' }, ...(process.env.FAKE_CLAUDE_COMMANDS ?? '').split(',').filter(Boolean).map((name) => ({ name }))] } });
    else if (q.subtype === 'interrupt') {
      if (deaf-- > 0) return answer({ response: {} });
      answer({ response: {} });
      stopped = true;
      // (what was asked about it takes back)
      for (const [id, done] of waiting) {
        out({ type: 'control_cancel_request', request_id: id });
        done({});
      }
      waiting.clear();
      interrupted?.();
    } else if (q.subtype === 'apply_flag_settings' && process.env.FAKE_CLAUDE_OLD) answer({ subtype: 'error', error: 'not known' });
    else answer({ response: {} });
  } else if (m.type === 'user') {
    const content = (m.message as { content: unknown }).content;
    const said = typeof content === 'string' ? content : (content as Json[]).filter((c) => c.type === 'text').map((c) => String(c.text)).join('\n');
    mkdirSync(records, { recursive: true });
    appendFileSync(join(records, `${session}.jsonl`), `${JSON.stringify({ type: 'user', message: said })}\n`);
    after = after.then(() => turn(String(m.uuid), said));
  }
});
lines.on('close', () => void after.then(() => setTimeout(() => { keep({ ended: true }); process.exit(0); }, Number(process.env.FAKE_CLAUDE_SLOW ?? 0))));
