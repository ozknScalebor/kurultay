/**
 * A scripted model for the agent contract tests: it plays the LLM behind a real ready-made agent.
 * The last user message picks what the "model" does (it finds the agent's own tool by its schema):
 *   WRITE_FILE <abs path>   → calls the agent's file-writing tool for that path
 *   RUN_CMD                 → calls the agent's shell tool: `echo ran > ran.txt`
 *   RUN_OUTSIDE             → calls the agent's shell tool with a command that deletes outside the project
 *   RUN_SH <command>        → calls the agent's shell tool with that command (the rest of the line)
 *   CALL_TOOL <name> <json> → calls that tool of the agent with these arguments (the rest of the line)
 *   MCP_CALL                → calls the Kurultay MCP tool review_comment
 *   RECALL                  → answers whether an earlier user message said "ping"
 *   ASK_QUESTION            → asks the person with the agent's own question tool (Qwen Code's ask_user_question, OpenCode's question); then says what it got back
 *   SUB_AGENT <text>        → starts one of the agent's own sub-agents with <text> as its task (which picks what the sub-agent does)
 *   SUB_AGENT_BG <text>     → the same, asked to run in the background
 *   SUB_AGENT_FORK <text>   → the same, as a copy of the conversation (Qwen Code's fork)
 *   SLOW                    → answers after a minute (the test stops the turn first)
 *   SLOW_AFTER (with another) → what it says after a tool result takes a minute
 *   TOO_LONG                → every request of that conversation is refused as too long for the model (HTTP 400)
 *   BAD_ARGS                → calls the agent's file-writing tool with arguments that are not JSON (a weak model)
 *   anything else           → "PONG"
 * After a tool result it answers "DONE". Requests without tools (titles, summaries) get a short title.
 */
import type { MockModel, MockReply, MockRequest, Msg } from '../src/mock/server.js';

interface Fn { name: string; parameters?: { properties?: Record<string, { type?: string; enum?: string[] }> } }
const fns = (tools: unknown[] | undefined): Fn[] => (tools ?? []).map((t) => ((t as { function?: Fn }).function ?? t) as Fn).filter((f) => f?.name);
const text = (m: Msg | undefined): string => (m ? String(m.content ?? '') : '');
/** OpenCode tells an agent in a message that a sub-agent of its has ended: that is the answer to its call, not the person's words */
const isResult = (m: Msg | undefined): boolean => m?.role === 'tool' || (m?.role === 'user' && /^<background-result /.test(text(m)));
const lastUser = (msgs: Msg[]): string => text([...msgs].reverse().find((m) => m.role === 'user' && !isResult(m)));

function writeCall(tools: Fn[], path: string): MockReply {
  const order = [/^apply_patch$/i, /^write$/i, /write_file/i, /write_to_file/i, /^write/i, /text_editor/i, /^edit$/i];
  const fn = order.map((re) => tools.find((f) => re.test(f.name))).find(Boolean);
  if (!fn) return { content: `NO WRITE TOOL: ${tools.map((f) => f.name).join(',')}` };
  const props = fn.parameters?.properties ?? {};
  if (fn.name === 'apply_patch') return { toolCall: { name: fn.name, args: { [Object.keys(props)[0] ?? 'input']: `*** Begin Patch\n*** Add File: ${path}\n+hello from the model\n*** End Patch\n` } } };
  const args: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (/^(path|file_path|filePath|absolute_path|filename|file)$/.test(k)) args[k] = path;
    else if (/^(content|file_text|text|contents)$/.test(k)) args[k] = 'hello from the model\n';
    else if (k === 'command' && v.enum) args[k] = v.enum.includes('write') ? 'write' : v.enum.includes('create') ? 'create' : v.enum[0];
  }
  return { toolCall: { name: fn.name, args } };
}

/**
 * A tool the agent keeps behind a search (Qwen Code's tool_search and tool_call): the model looks at it first, then calls
 * it through the bridge – as the agent tells it to. Undefined: the agent has no such bridge, or does not name the tool.
 */
function deferredCall(req: MockRequest, tools: Fn[], name: string, args: Record<string, unknown>): MockReply | undefined {
  if (!tools.some((f) => f.name === 'tool_call') || !tools.some((f) => f.name === 'tool_search')) return undefined;
  const msgs = req.messages;
  if (msgs[msgs.length - 1]?.role === 'tool') return { toolCall: { name: 'tool_call', args: { name, arguments: args } } };
  const named = msgs.some((m) => m.role !== 'assistant' && JSON.stringify(m.content ?? '').replaceAll('\\', '').includes(`- "${name}"`));
  return named ? { toolCall: { name: 'tool_search', args: { query: `select:${name}` } } } : undefined;
}

/** did the model only look a tool up just now (its result is the last message)? */
const lookedUp = (msgs: Msg[]): boolean => {
  const n = msgs.length;
  return msgs[n - 1]?.role === 'tool' && !!msgs[n - 2]?.tool_calls?.some((c) => c.function.name === 'tool_search');
};

function shellCall(tools: Fn[], cmd = 'echo ran > ran.txt'): MockReply {
  const fn = tools.find((f) => /^(bash|run_shell_command|shell|run_commands|developer__shell)$/i.test(f.name)) ?? tools.find((f) => /shell|bash|command/i.test(f.name));
  if (!fn) return { content: 'NO SHELL TOOL' };
  const props = fn.parameters?.properties ?? {};
  const args: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (/^(command|cmd)$/.test(k)) args[k] = cmd;
    else if (k === 'commands') args[k] = v.type === 'array' ? [cmd] : cmd;
    else if (k === 'description') args[k] = 'write ran.txt';
  }
  return { toolCall: { name: fn.name, args } };
}

/** the agent's own tool that starts a sub-agent (OpenCode's subagent, Qwen Code's agent) */
function subAgentCall(req: MockRequest, tools: Fn[], prompt: string, background = false, fork = false): MockReply {
  const fn = tools.find((f) => /^(subagent|agent)$/i.test(f.name) && f.parameters?.properties?.prompt);
  if (fn?.name === 'subagent') return { toolCall: { name: fn.name, args: { agent: 'general', description: 'a part of it', prompt, ...(background ? { background: true } : {}) } } };
  const args = { description: 'a part of it', prompt, subagent_type: fork ? 'fork' : 'general-purpose', ...(background ? { run_in_background: true } : {}) };
  if (!fn) return deferredCall(req, tools, 'agent', args) ?? { content: `NO SUB-AGENT TOOL: ${tools.map((f) => f.name).join(',')}` };
  return { toolCall: { name: fn.name, args } };
}

/** a tool call whose arguments are cut off in the middle (not JSON), streamed or not */
function brokenToolCall(name: string, stream: boolean): MockReply {
  const args = '{"path": "/tmp/x.txt", "content": "hel';
  const call = { index: 0, id: 'call_broken', type: 'function', function: { name, arguments: args } };
  if (!stream) return { raw: JSON.stringify({ id: 'b', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 10, completion_tokens: 5 } }), contentType: 'application/json' };
  const sse = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
  return { raw: sse({ id: 'b', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [call] } }] }) + sse({ id: 'b', object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }) + 'data: [DONE]\n\n', contentType: 'text/event-stream' };
}

export function agentScript(req: MockRequest): MockReply {
  const msgs = req.messages;
  const tools = fns(req.tools);
  // the conversation is too long for the model: also its summary (compaction) requests
  if (msgs.some((m) => m.role === 'user' && /TOO_LONG/.test(text(m)))) return { status: 400, error: "This model's maximum context length is 32768 tokens. However, your messages resulted in 41250 tokens. Please reduce the length of the messages." };
  if (!tools.length) return { content: 'Contract test' };
  const last = msgs[msgs.length - 1];
  const looked = lookedUp(msgs);
  if (!looked && isResult(last) && /SLOW_AFTER/.test(lastUser(msgs))) return { content: 'DONE', delayMs: 60_000 };
  if (!looked && isResult(last)) return { content: /ASK_QUESTION/.test(lastUser(msgs)) ? `GOT BACK: ${text(last)}` : 'DONE' };
  if (/BAD_ARGS/.test(lastUser(msgs))) {
    const fn = writeCall(tools, '/x');
    const name = 'toolCall' in fn && fn.toolCall ? fn.toolCall.name : tools[0].name;
    return brokenToolCall(name, req.body.stream === true);
  }
  const u = lastUser(msgs);
  const any = /SUB_AGENT/.test(u) ? null : u.match(/CALL_TOOL (\S+) (\{.*\})/);
  if (any) {
    const args = JSON.parse(any[2]) as Record<string, unknown>;
    return tools.some((f) => f.name === any[1]) ? { toolCall: { name: any[1], args } } : deferredCall(req, tools, any[1], args) ?? { content: `NO TOOL ${any[1]}` };
  }
  const sub = u.match(/SUB_AGENT(_BG|_FORK)? ([\s\S]+)/);
  if (sub) return subAgentCall(req, tools, sub[2].trim(), sub[1] === '_BG', sub[1] === '_FORK');
  const w = u.match(/WRITE_FILE (\S+)/);
  if (w) return writeCall(tools, w[1]);
  const sh = u.match(/RUN_SH (.+)/);
  if (sh) return shellCall(tools, sh[1].trim());
  if (/RUN_OUTSIDE/.test(u)) return shellCall(tools, 'rm -rf ../outside-the-work-folder');
  if (/RUN_CMD/.test(u)) return shellCall(tools);
  if (/MCP_CALL/.test(u)) {
    const fn = tools.find((f) => /review_comment/.test(f.name));
    const args = { file: 'README.md', line: 1, body: 'contract finding' };
    // (Kurultay's own server, or one the person set up, as the agent names it)
    const named = /- \\*"(mcp__\w+__review_comment)/.exec(JSON.stringify(msgs))?.[1] ?? 'mcp__kurultay__review_comment';
    return fn ? { toolCall: { name: fn.name, args } } : deferredCall(req, tools, named, args) ?? { content: `NO MCP TOOL: ${tools.map((f) => f.name).join(',')}` };
  }
  if (/ASK_QUESTION/.test(u)) {
    const fn = tools.find((f) => /^(ask_?user_?question|question|mcp__kurultay__ask_person)$/i.test(f.name));
    const args = { questions: [{ question: 'Which colour should the button be?', header: 'Colour', options: [{ label: 'Blue', description: 'as the others' }, { label: 'Green', description: 'stands out' }], ...(fn?.name === 'question' ? {} : { multiSelect: false }) }] };
    return fn ? { toolCall: { name: fn.name, args } } : deferredCall(req, tools, 'mcp__kurultay__ask_person', args) ?? { content: `NO QUESTION TOOL: ${tools.map((f) => f.name).join(',')}` };
  }
  if (/RECALL/.test(u)) return { content: msgs.some((m) => m.role === 'user' && /\bping\b/.test(text(m))) ? 'I REMEMBER ping' : 'NO MEMORY' };
  if (/SLOW/.test(u)) return { content: 'slow answer', delayMs: 60_000 };
  return { content: 'PONG' };
}

/** two scripted models behind the gateway: the router's pick and the fastest */
export const SCRIPTED_MODELS: MockModel[] = ['m-strong', 'm-quick'].map((id) => ({ id, quality: 'good', tools: true, ctx: 200_000, handler: agentScript }));
