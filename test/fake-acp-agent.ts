/**
 * A fake ACP agent for unit tests: answers initialize/session/new/session/load/session/prompt
 * with scripted updates. The prompt text picks the script:
 *   "hello"       → one text chunk, end_turn
 *   "tool"        → a tool call (edit, with a location) + update + text
 *   "ask <kind>"  → asks permission for a step of that kind (edit|execute|read|read-outside|mcp|mcp-args), reports the chosen option
 *   "ask-step <JSON>" → asks permission for the step given (see below), reports the chosen option
 *   "script <JSON>" → does the things given one after the other, as OpenCode does them, and says what came back:
 *                   { update } | { child: <session>, update } | { ask: [<step>, …], gone?: <ms, then it takes them back> } | { form } | { end: <result> }
 *   "told"        → says what it was told at the start that the client can do
 *   "ask-person <questions JSON>" → asks to allow Kurultay's ask_person tool with these questions
 *   "slow"        → waits until session/cancel, then stopReason cancelled
 *   "late"        → waits until session/cancel, then ends with an error instead of a stop reason
 *   "deaf"        → starts a command (its process id is told) and hears nothing any more – not even the end of its input
 *   with FAKE_DEAF=<method> it stops hearing at that request (initialize, session/new, session/load, session/set_config_option)
 *   with FAKE_PART=<ms> it has a server of its own that says in the file KURULTAY_MARK that it is there, and ends so long after it
 *   "crash"       → writes to stderr and exits with code 3
 *   "fail <JSON>" → ends with this error ({ code, message, data })
 *   "callme"      → sends the client an unknown request and reports the error code it got
 *   "plan"        → a plan update and a usage update
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline';

let nextReq = 1000;
let client: unknown;
const waiting = new Map<number, (m: { result?: unknown; error?: { code: number } }) => void>();
const cancels = new Map<string, () => void>();
const out = (m: unknown): void => { process.stdout.write(JSON.stringify(m) + '\n'); };
const update = (sessionId: string, u: Record<string, unknown>): void => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } });
const ask = (method: string, params: unknown): Promise<{ result?: unknown; error?: { code: number } }> => {
  const id = nextReq++;
  out({ jsonrpc: '2.0', id, method, params });
  return new Promise((r) => waiting.set(id, r));
};
const text = (sid: string, t: string): void => update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t } });

process.stdout.write('not json – agents may print noise\n');
const rl = createInterface({ input: process.stdin });
// (its server goes on for a moment, it does not wait for that)
if (process.env.FAKE_PART) rl.on('close', () => process.exit());
rl.on('line', (line) => {
  const m = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { code: number } };
  if (m.method === undefined && m.id !== undefined) { waiting.get(m.id)?.(m); waiting.delete(m.id); return; }
  void handle(m);
});

/** nothing in this process runs any more */
const hang = (): void => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);

async function handle(m: { id?: number; method?: string; params?: Record<string, unknown> }): Promise<void> {
  const p = m.params ?? {};
  const reply = (result: unknown): void => out({ jsonrpc: '2.0', id: m.id, result });
  if (m.method && process.env.FAKE_DEAF === m.method) hang();
  switch (m.method) {
    case 'initialize': client = p.clientCapabilities; return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: 'fake', version: '1.0' }, authMethods: [] });
    case 'session/new':
      if (process.env.FAKE_PART && !existsSync(process.env.KURULTAY_MARK!)) spawn(process.execPath, ['-e', `require('node:fs').writeFileSync(process.env.KURULTAY_MARK, String(process.pid)); process.stdin.resume().on('end', () => setTimeout(() => process.exit(), ${process.env.FAKE_PART}))`], { stdio: ['pipe', 'ignore', 'ignore'], detached: process.platform !== 'win32' });
      return reply({ sessionId: `s-${String(p.cwd).length}`, configOptions: [{ id: 'model', category: 'model', currentValue: 'kurultay/auto', options: [{ value: 'kurultay/auto' }, { value: 'kurultay/fast' }] }] });
    case 'session/load': {
      update(String(p.sessionId), { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: `${process.env.FAKE_RULES ?? ''}earlier question` } });
      text(String(p.sessionId), 'earlier answer');
      // (… and a line of Qwen Code's own, which it gives again as the person's)
      update(String(p.sessionId), { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Background shell "npm test" completed.' }, _meta: { source: 'background_notification' } });
      // (a message OpenCode wrote itself, when it shortened the conversation)
      update(String(p.sessionId), { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: 'Continue if you have next steps', annotations: { audience: ['assistant'] } } });
      return reply(null);
    }
    case 'session/set_config_option': return p.value === 'kurultay/fast' ? reply({}) : out({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: `model not found: ${String(p.value)}` } });
    case 'session/cancel': cancels.get(String(p.sessionId))?.(); return;
    case 'session/prompt': {
      const sid = String(p.sessionId);
      const t = ((p.prompt as Array<{ text: string }>)[0]?.text ?? '').trim();
      if (t === 'hello') { text(sid, 'Hi'); text(sid, ' there'); return reply({ stopReason: 'end_turn' }); }
      if (t === 'tool') {
        update(sid, { sessionUpdate: 'tool_call', toolCallId: 'c1', title: 'write', kind: 'edit', status: 'pending', locations: [{ path: '/w/a.txt' }], rawInput: { filePath: '/w/a.txt' } });
        update(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'Wrote file' } }] });
        text(sid, 'done');
        return reply({ stopReason: 'end_turn' });
      }
      // a step of its own making: { report?: the step told before the asking, call: what is asked about }
      if (t.startsWith('ask-step ')) {
        const o = JSON.parse(t.slice(9).split('\n')[0]) as { report?: Record<string, unknown>; call: Record<string, unknown> };
        if (o.report) update(sid, { sessionUpdate: 'tool_call', status: 'pending', ...o.report });
        const r = await ask('session/request_permission', { sessionId: sid, toolCall: o.call, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
        text(sid, `chose:${(r.result as { outcome: { optionId?: string } }).outcome.optionId}`);
        return reply({ stopReason: 'end_turn' });
      }
      if (t.startsWith('ask ')) {
        const kind = t.slice(4);
        const steps: Record<string, { title: string; kind: string; locations: Array<{ path: string }>; rawInput?: Record<string, unknown> }> = {
          edit: { title: 'write · /w/b.txt', kind: 'other', locations: [{ path: '/w/b.txt' }] },
          execute: { title: 'shell · rm -rf x', kind: 'execute', locations: [] },
          // what an issue's text could make an agent run: the home folder deleted
          'execute-outside': { title: 'shell', kind: 'execute', locations: [], rawInput: { command: 'mvn -q test && rm -rf ~/projects' } },
          read: { title: 'read /w/a.txt', kind: 'read', locations: [{ path: '/w/a.txt' }] },
          'read-outside': { title: 'read /etc/passwd', kind: 'read', locations: [{ path: '/etc/passwd' }] },
          mcp: { title: 'kurultay_review_comment', kind: 'other', locations: [] },
          // Qwen Code: the step is reported first, the request is titled with the arguments only
          'mcp-args': { title: '{"line":1}', kind: 'other', locations: [] },
        };
        if (kind === 'mcp-args') update(sid, { sessionUpdate: 'tool_call', toolCallId: `p-${kind}`, title: 'review_comment (kurultay MCP Server)', kind: 'other', status: 'pending' });
        const r = await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: `p-${kind}`, ...(steps[kind] ?? steps.execute) }, options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }] });
        const o = (r.result as { outcome: { outcome: string; optionId?: string } }).outcome;
        text(sid, `chose:${o.optionId ?? o.outcome}`);
        return reply({ stopReason: 'end_turn' });
      }
      if (t === 'told') { text(sid, JSON.stringify(client)); return reply({ stopReason: 'end_turn' }); }
      if (t.startsWith('script ')) {
        for (const o of JSON.parse(t.slice(7)) as Array<{ update?: Record<string, unknown>; child?: string; ask?: unknown[]; gone?: number; form?: object; end?: unknown }>) {
          if (o.child) out({ jsonrpc: '2.0', method: 'opencode/session/child_update', params: { rootSessionId: sid, childSessionId: o.child, type: 'update', update: o.update } });
          else if (o.update) update(sid, o.update);
          if (o.ask) {
            const first = nextReq;
            const all = Promise.all(o.ask.map((toolCall) => ask('session/request_permission', { sessionId: sid, toolCall, options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] })));
            if (o.gone) setTimeout(() => { for (let id = first; id < nextReq; id++) out({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: id } }); }, o.gone);
            text(sid, `chose:${(await all).map((r) => { const { outcome, optionId } = (r.result as { outcome: { outcome: string; optionId?: string } }).outcome; return optionId ?? outcome; }).join()}`);
          }
          if (o.form) text(sid, `form:${JSON.stringify((await ask('elicitation/create', { sessionId: sid, mode: 'form', ...o.form })).result)}`);
          if (o.end) return reply(o.end);
        }
        return reply({ stopReason: 'end_turn' });
      }
      // a sub-agent's question with Kurultay's own tool: the call is asked to be allowed, its arguments beside it
      if (t.startsWith('ask-person ')) {
        const r = await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: 'p1', title: '{"questions":…}', kind: 'other', status: 'pending', rawInput: { questions: JSON.parse(t.slice(11)) as unknown }, _meta: { toolName: 'mcp__kurultay__ask_person' } }, options: [{ optionId: 'proceed_once', name: 'Allow', kind: 'allow_once' }, { optionId: 'cancel', name: 'Reject', kind: 'reject_once' }] });
        const o = (r.result as { outcome: { outcome: string; optionId?: string } }).outcome;
        update(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'the sub-agent says' }, _meta: { parentToolCallId: 'x' } });
        text(sid, `chose:${o.optionId ?? o.outcome}`);
        return reply({ stopReason: 'end_turn' });
      }
      // Qwen Code's ask_user_question: a request to allow "Ask user 1 question" (Submit/Cancel), the questions in its meta
      if (t === 'question' || t === 'question without words') {
        const qs = t !== 'question' ? [] : [{ question: 'Which one?', header: 'Pick', options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] }, { question: 'And why?', options: [] }];
        const r = await ask('session/request_permission', { sessionId: sid, toolCall: { toolCallId: 'q1', title: 'Ask user 2 questions', kind: 'think', status: 'pending', _meta: { toolName: 'ask_user_question', qwenInteractionKind: 'user_question', qwenQuestions: qs } }, options: [{ optionId: 'proceed_once', name: 'Submit', kind: 'allow_once' }, { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' }] });
        const res = r.result as { outcome: { outcome: string; optionId?: string }; answers?: Record<string, string> };
        text(sid, `chose:${res.outcome.optionId ?? res.outcome.outcome} answers:${JSON.stringify(res.answers ?? null)}`);
        return reply({ stopReason: 'end_turn' });
      }
      if (t === 'slow') { await new Promise<void>((r) => cancels.set(sid, r)); return reply({ stopReason: 'cancelled' }); }
      if (t === 'late') { await new Promise<void>((r) => cancels.set(sid, r)); return out({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'aborted' } }); }
      if (t === 'deaf') {
        const c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore', detached: process.platform !== 'win32' });
        text(sid, `pid:${c.pid}`);
        setTimeout(hang, 50);
        return;
      }
      if (t === 'crash') { process.stderr.write('boom: out of memory\n'); process.exit(3); }
      if (t.startsWith('fail ')) return out({ jsonrpc: '2.0', id: m.id, error: JSON.parse(t.slice(5)) as unknown });
      if (t === 'callme') { const r = await ask('fs/read_text_file', { sessionId: sid, path: '/etc/hosts' }); text(sid, `code:${r.error?.code}`); return reply({ stopReason: 'end_turn' }); }
      if (t === 'plan') {
        update(sid, { sessionUpdate: 'plan', entries: [{ content: 'Read', status: 'completed', priority: 'high' }, { content: 'Write', status: 'pending', priority: 'high' }] });
        update(sid, { sessionUpdate: 'usage_update', used: 1200, size: 32768 });
        update(sid, { sessionUpdate: 'available_commands_update', availableCommands: [] });
        return reply({ stopReason: 'end_turn' });
      }
      text(sid, `echo:${t}`);
      return reply({ stopReason: 'end_turn' });
    }
    default:
      if (m.id !== undefined) out({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
  }
}
