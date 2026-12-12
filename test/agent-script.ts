/**
 * A scripted model for the agent contract tests: it plays the LLM behind a real ready-made agent.
 * The last user message picks what the "model" does (it finds the agent's own tool by its schema):
 *   WRITE_FILE <abs path>   → calls the agent's file-writing tool for that path
 *   RUN_CMD                 → calls the agent's shell tool: `echo ran > ran.txt`
 *   MCP_CALL                → calls the Kurultay MCP tool review_comment
 *   RECALL                  → answers whether an earlier user message said "ping"
 *   SLOW                    → answers after a minute (the test stops the turn first)
 *   anything else           → "PONG"
 * After a tool result it answers "DONE". Requests without tools (titles, summaries) get a short title.
 */
import type { MockModel, MockReply, MockRequest, Msg } from '../src/mock/server.js';

interface Fn { name: string; parameters?: { properties?: Record<string, { type?: string; enum?: string[] }> } }
const fns = (tools: unknown[] | undefined): Fn[] => (tools ?? []).map((t) => ((t as { function?: Fn }).function ?? t) as Fn).filter((f) => f?.name);
const text = (m: Msg | undefined): string => (m ? String(m.content ?? '') : '');
const lastUser = (msgs: Msg[]): string => text([...msgs].reverse().find((m) => m.role === 'user'));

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

function shellCall(tools: Fn[]): MockReply {
  const fn = tools.find((f) => /^(bash|run_shell_command|shell|run_commands|developer__shell)$/i.test(f.name)) ?? tools.find((f) => /shell|bash|command/i.test(f.name));
  if (!fn) return { content: 'NO SHELL TOOL' };
  const props = fn.parameters?.properties ?? {};
  const args: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props)) {
    if (/^(command|cmd)$/.test(k)) args[k] = 'echo ran > ran.txt';
    else if (k === 'commands') args[k] = v.type === 'array' ? ['echo ran > ran.txt'] : 'echo ran > ran.txt';
    else if (k === 'description') args[k] = 'write ran.txt';
  }
  return { toolCall: { name: fn.name, args } };
}

export function agentScript(req: MockRequest): MockReply {
  const msgs = req.messages;
  const tools = fns(req.tools);
  if (!tools.length) return { content: 'Contract test' };
  const last = msgs[msgs.length - 1];
  if (last?.role === 'tool') return { content: 'DONE' };
  const u = lastUser(msgs);
  const w = u.match(/WRITE_FILE (\S+)/);
  if (w) return writeCall(tools, w[1]);
  if (/RUN_CMD/.test(u)) return shellCall(tools);
  if (/MCP_CALL/.test(u)) {
    const fn = tools.find((f) => /review_comment/.test(f.name));
    return fn ? { toolCall: { name: fn.name, args: { file: 'README.md', line: 1, body: 'contract finding' } } } : { content: `NO MCP TOOL: ${tools.map((f) => f.name).join(',')}` };
  }
  if (/RECALL/.test(u)) return { content: msgs.some((m) => m.role === 'user' && /\bping\b/.test(text(m))) ? 'I REMEMBER ping' : 'NO MEMORY' };
  if (/SLOW/.test(u)) return { content: 'slow answer', delayMs: 60_000 };
  return { content: 'PONG' };
}

/** the mock models an agent may ask for: the gateway names, and Cline's built-in default until the gateway maps every name */
export const SCRIPTED_MODELS: MockModel[] = ['auto', 'fast', 'gpt-4o'].map((id) => ({ id, quality: 'good', tools: true, ctx: 200_000, handler: agentScript }));
