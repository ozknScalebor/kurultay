/**
 * What Claude Code says in its own protocol, as the rest of Kurultay knows it (ACP updates): the words and thoughts of an
 * answer, the steps with what they touch and change, the plan, and how a turn ended.
 */
import { readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { decodeText } from '../util/encoding.js';
import type { AcpContent, AcpUpdate } from './acp.js';
import type { ClaudeMessage } from './claude-control.js';
import { atHome } from './opencode-acp.js';
import { leadsTo } from './places.js';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): Json[] => (Array.isArray(v) ? v.map(obj) : []);

export const isMcp = (tool: string): boolean => tool.startsWith('mcp__');
/** (its name was "Task" before) */
export const isAgentTool = (tool: string): boolean => tool === 'Agent' || tool === 'Task';
export const isCommand = (tool: string): boolean => tool === 'Bash' || tool === 'PowerShell';
const isEdit = (tool: string): boolean => /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tool);

export function kindOf(tool: string): string {
  if (isMcp(tool)) return 'other';
  if (isCommand(tool)) return 'execute';
  if (isEdit(tool)) return 'edit';
  if (tool === 'Read') return 'read';
  if (tool === 'Glob' || tool === 'Grep' || tool === 'LS') return 'search';
  return isAgentTool(tool) || /^(TodoWrite|AskUserQuestion|EnterPlanMode|ExitPlanMode|Skill)$/.test(tool) ? 'think' : 'other';
}

/** a path as the model wrote it, in full – read as Claude Code reads it: without the blanks around it (" ~/x" is in the home), and on Windows with the drive as Git Bash writes it ("/c/x") */
const inFull = (p: string, cwd: string): string => { const at = atHome(process.platform === 'win32' ? p.trim().replace(/^\/([a-z])\//i, '$1:\\') : p.trim()); return isAbsolute(at) ? resolve(at) : resolve(cwd, at); };

export const within = (p: string, dir: string): boolean => { const r = relative(dir, p); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)); };

/**
 * A path as it stands in the project: one that is opened through a link has two names, and Claude Code tells its model
 * where the link leads to. (A file would stand twice among what a step touches, once outside the project.)
 */
function inProject(p: string, cwd: string): string {
  const at = inFull(p, cwd);
  if (within(at, cwd)) return at;
  const [root, real] = [leadsTo(cwd), leadsTo(at)];
  return within(real, root) ? join(cwd, relative(root, real)) : at;
}

/** what a tool was called with, its files named so – and without "..": it takes that out by the words of the path ("link/../x" is x), before it follows a link */
function asNamed(tool: string, input: Json, cwd: string): Json {
  if (isCommand(tool) || isMcp(tool) || isAgentTool(tool)) return input;
  const out = { ...input };
  for (const k of ['file_path', 'notebook_path', 'path']) {
    const p = str(input[k]);
    const at = p && inProject(p, cwd);
    if (at && (at !== inFull(p, cwd) || /(^|[\\/])\.\.([\\/]|$)/.test(p))) out[k] = at;
  }
  return out;
}

/**
 * The places a call of a tool touches. One that is inside the project is named as it stands there, also where a link of the
 * project leads out (a shared folder, node_modules): what that leads to belongs to the project, for every agent (places.ts).
 * `leads`: where the program itself says that the call goes.
 */
export function placesOf(tool: string, input: Json, cwd: string, leads?: string): string[] {
  if (isCommand(tool) || isMcp(tool) || isAgentTool(tool)) return [];
  const named = [input.file_path, input.notebook_path, input.path].map(str).filter(Boolean);
  const pattern = tool === 'Glob' ? atHome(str(input.pattern)) : '';
  // (a pattern can name a folder of its own: up to its first wildcard)
  if (isAbsolute(pattern)) named.push(/[*?[{]/.test(pattern) ? dirname(`${pattern.slice(0, pattern.search(/[*?[{]/))}x`) : pattern);
  const root = leadsTo(cwd);
  const real = named.map((p) => leadsTo(inFull(p, cwd)));
  const out = named.map((p, i) => {
    const at = inFull(p, cwd);
    if (within(at, cwd)) return at;
    return within(real[i]!, root) ? join(cwd, relative(root, real[i]!)) : real[i]!;
  });
  const goes = leads && leadsTo(leads);
  if (goes && ![root, ...real].some((r) => within(goes, r))) out.push(leads);
  return [...new Set(out)];
}

const isFile = (f: string): boolean => { try { return statSync(f).isFile(); } catch { return false; } };
/** the files a command shows: those of `cat`, `head` and the like, by themselves or one after the other – what Claude Code takes for reading them, too */
export function filesShown(command: string, cwd: string): string[] {
  const out: string[] = [];
  for (const part of command.match(/(?:"[^"]*"|'[^']*'|[^"';&]|(?<!&)&(?!&))+/g) ?? []) {
    const words: string[] = part.match(/"[^"]*"|'[^']*'|[^\s"']+/g) ?? [];
    const verb = words[0] ?? '';
    // (behind it a name means another file)
    if (/^(cd|pushd|popd|chdir|sl|set-location|push-location)$/i.test(verb)) break;
    if (!/^(cat|nl|bat|batcat|head|tail|sed|grep|egrep|fgrep|rg|type|gc|get-content)$/i.test(verb) || words.some((w) => /^[^"']*[|&<>$`\n]/.test(w))) continue;
    if (/^sed$/i.test(verb) && !words.some((w) => /^-[a-z]*n/.test(w))) continue;
    out.push(...words.slice(1).map((w) => inFull(w.replace(/^(["'])(.*)\1$/s, '$2'), cwd)).filter(isFile));
  }
  return [...new Set(out)];
}

/** does a call reach outside the folder it works in? */
export const reachesOut = (tool: string, input: Json, cwd: string): boolean => placesOf(tool, input, cwd).some((p) => !within(p, cwd));

/** may a search by file name go up from the folder it begins in? Where that stands in the pattern Kurultay looks at it closer (`decide` in driver.ts) */
export const mayGoUp = (tool: string, input: Json): boolean => tool === 'Glob' && /\.\.|\\|[[{(][^\]})]*\./.test(str(input.pattern));

/** what the person reads of a step */
export function titleOf(tool: string, input: Json, cwd: string): string {
  const short = (p: string): string => { const at = inFull(p, cwd); return within(at, cwd) ? relative(cwd, at) || '.' : at; };
  const file = str(input.file_path) || str(input.notebook_path);
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (mcp) return `${mcp[2]} (${mcp[1]} MCP Server)`;
  if (isCommand(tool)) return str(input.command) || tool;
  if (file) return `${tool} ${short(file)}`;
  if (tool === 'Glob' || tool === 'Grep') return `${str(input.pattern)}${str(input.glob) ? ` (${str(input.glob)})` : ''}${str(input.path) ? ` in ${short(str(input.path))}` : ''}`;
  if (isAgentTool(tool)) return str(input.description) || 'sub-agent';
  if (tool === 'Skill') return `skill ${str(input.skill) || str(input.command)}`;
  if (tool === 'EnterPlanMode') return 'plans before it changes anything';
  return tool;
}

/** the whole text of a file, for the difference an edit makes; none: too large to show, or not there */
function textOf(path: string): string | undefined {
  try {
    return statSync(path).size > 2_000_000 ? undefined : decodeText(readFileSync(path)).text;
  } catch {
    return undefined;
  }
}

/** what an edit changes: the file before and after it, whole – the numbers of the lines are those of the file */
export function changeOf(tool: string, input: Json, cwd: string, before?: string): { path: string; oldText: string | null; newText: string } | undefined {
  const named = str(input.file_path) || str(input.notebook_path);
  if (!isEdit(tool) || !named) return undefined;
  const path = inFull(named, cwd);
  if (tool === 'Write') return { path, oldText: before ?? null, newText: str(input.content) };
  const parts = Array.isArray(input.edits) ? list(input.edits) : [input];
  let text = before;
  for (const e of parts) {
    const [a, b] = [str(e.old_string), str(e.new_string)];
    if (text === undefined || (a && !text.includes(a))) {
      text = undefined;
      break;
    }
    text = !a ? b : e.replace_all === true ? text.split(a).join(b) : text.replace(a, () => b);
  }
  if (text !== undefined && tool !== 'NotebookEdit') return { path, oldText: before ?? null, newText: text };
  return { path, oldText: parts.map((e) => str(e.old_string)).join('\n'), newText: parts.map((e) => str(e.new_string) || str(e.new_source)).join('\n') };
}

/** the text of a tool's answer (a picture in it is only named) */
function answerText(content: unknown): string {
  if (typeof content === 'string') return content;
  return list(content).map((c) => (c.type === 'text' ? str(c.text) : c.type === 'image' ? '[picture]' : '')).filter(Boolean).join('\n');
}

const say = (text: string): AcpContent => ({ type: 'text', text });

interface Step { tool: string; input: Json; parent?: string; before?: string; open: boolean; ran: boolean }

/** how a turn ended */
export type TurnEnd = { stopReason: 'end_turn' | 'max_tokens' | 'cancelled' } | { error: string; data?: Json };

/** so often the same step with the same answer, one after the other, before the turn is ended (a command may wait for something) */
const SAME = 10;
const SAME_COMMAND = 30;

/**
 * A conversation that does not fit, in words Kurultay knows (window.ts). Claude Code names two numbers; where the model's
 * server had refused the request without any, they only say that it is too long (claudeTooLong in messages-api.ts).
 */
function tooLong(text: string): string {
  const [, need, limit] = /the request is ~(\d+) tokens \(limit (\d+)\)/.exec(text)?.map(Number) ?? [];
  const why = text.replace(/^Prompt is too long:?( ·)?\s*(the provider said: )?/i, '');
  return `prompt is too long: ${need && limit ? (need > limit + 1 ? `prompt tokens: ${need}` : '') : why}`.trim();
}

/** the words of its own around the reason of a failure */
const cleaned = (text: string): string => text.replace(/^(Failed to authenticate\. )?API Error: (\d{3} )?/, '').trim();

export class ClaudeTold {
  /** the steps of the conversation, by the id of the call */
  private readonly steps = new Map<string, Step>();
  /** the call that started a sub-agent, by the sub-agent */
  private readonly agents = new Map<string, string>();
  /** the message whose words come in pieces now, what of it was told, and the message before it that broke off */
  private live?: { id: string; text: string; over: boolean };
  private broken?: string;
  private held = '';
  /** the messages that came in pieces */
  private readonly streamed = new Set<string>();
  /** was anything said to the person since the last step of this turn? */
  private spoke = false;
  private did = false;
  /** the last reason of a failure it gave itself */
  private failure?: { text: string; kind: string };
  private shortenFailed?: string;
  private shortens = false;
  /** the last call of this turn with its answer, and how often it was made again right after */
  private last = '';
  private same = 0;

  constructor(private readonly cwd: string, private readonly tell: (u: AcpUpdate) => void, /** the turn goes round in circles: it is to be stopped */ private readonly circles: () => void) {}

  /** a message of the person goes to it */
  begin(): void {
    this.steps.clear();
    this.streamed.clear();
    this.spoke = this.did = this.shortens = false;
    this.failure = this.shortenFailed = this.broken = this.live = undefined;
    this.held = '';
    this.last = '';
    this.same = 0;
  }

  step(id: string): Readonly<Step> | undefined {
    return this.steps.get(id);
  }

  /** the call a sub-agent works for */
  parentOf(agent: string | undefined): string | undefined {
    return agent ? this.agents.get(agent) : undefined;
  }

  take(m: ClaudeMessage): void {
    const parent = m.parent_tool_use_id ?? undefined;
    if (m.type === 'stream_event') {
      if (!parent) this.piece(obj(m.event), !!m.abandoned_blocks);
    } else if (m.type === 'assistant') this.said(m, parent);
    else if (m.type === 'user') this.results(m);
    else if (m.type === 'system') this.system(m);
  }

  private text(text: string, parent?: string): void {
    if (!text) return;
    if (!parent) this.spoke ||= !!text.trim();
    this.tell({ sessionUpdate: 'agent_message_chunk', content: say(text), ...(parent ? { _meta: { parentToolCallId: parent } } : {}) });
  }

  /** a piece of an answer as it comes. `broken`: of one that broke off – its end says so, it is asked again */
  private piece(e: Json, broken: boolean): void {
    if (e.type === 'message_start') {
      const id = str(obj(e.message).id);
      // (the one before broke off and is asked again: what was told of it is not told a second time – where that one broke
      // off, too, before it came so far, it is still the first one's)
      if (this.broken === undefined && this.live && !this.live.over && this.live.text) this.broken = this.live.text;
      this.live = { id, text: '', over: false };
      this.held = '';
      this.streamed.add(id);
    } else if (e.type === 'message_stop') {
      if (broken) return;
      this.release();
      if (this.live) this.live.over = true;
      this.broken = undefined;
    } else if (e.type === 'content_block_delta') {
      const d = obj(e.delta);
      if (d.type === 'thinking_delta' && str(d.thinking)) this.tell({ sessionUpdate: 'agent_thought_chunk', content: say(str(d.thinking)) });
      if (d.type === 'text_delta') this.words(str(d.text));
    } else if (e.type === 'message_delta') this.usage(obj(e.usage));
  }

  private words(text: string): void {
    if (!this.live) return;
    this.live.text += text;
    if (this.broken !== undefined) {
      this.held += text;
      // the same words as before the break: they stand there already
      if (this.broken.startsWith(this.held)) return;
      const again = this.held.startsWith(this.broken);
      const rest = again ? this.held.slice(this.broken.length) : `\n\n${this.held}`;
      this.broken = undefined;
      this.held = '';
      this.text(rest);
      return;
    }
    this.text(text);
  }

  /** what is held back of an answer that began as the broken one did, and is over */
  private release(): void {
    if (this.broken !== undefined && this.held) this.spoke = true;
    this.held = '';
  }

  private usage(u: Json): void {
    const used = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'].reduce((a, k) => a + (Number(u[k]) || 0), 0);
    if (Number(u.input_tokens)) this.tell({ sessionUpdate: 'usage_update', used });
  }

  /** a whole message: the calls in it, and words that did not come in pieces */
  private said(m: ClaudeMessage, parent?: string): void {
    const msg = m.message ?? {};
    // (what it says itself in the place of an answer: why there was none)
    if (msg.model === '<synthetic>' || m.is_api_error_message === true) {
      if (!parent && m.is_api_error_message === true) this.failure = { text: answerText(msg.content), kind: str(m.error) };
      return;
    }
    // (one that broke off for good comes once more as far as it was, under such a name)
    const id = str(msg.id).replace(/^msg_cut_/, '');
    for (const c of list(msg.content)) {
      if (c.type === 'text' && (parent || !this.streamed.has(id))) this.text(str(c.text), parent);
      if (c.type === 'tool_use') this.called(str(c.id), str(c.name), obj(c.input), parent);
    }
  }

  private called(id: string, tool: string, input: Json, parent?: string): void {
    if (this.steps.has(id)) return;
    const file = isEdit(tool) ? str(input.file_path) || str(input.notebook_path) : '';
    this.steps.set(id, { tool, input, ...(parent ? { parent } : {}), ...(file ? { before: textOf(inFull(file, this.cwd)) } : {}), open: true, ran: false });
    if (!parent) this.did = true;
    if (tool === 'TodoWrite') {
      if (!parent) this.tell({ sessionUpdate: 'plan', entries: list(input.todos).map((t) => ({ content: str(t.content), status: str(t.status) || 'pending', priority: 'medium' })) });
      return;
    }
    // (what was said before a step is no answer to what it was asked)
    if (!parent) this.spoke = false;
    this.tell({ ...this.describe(id), status: 'pending' });
  }

  /** a step as it is told, and asked about */
  describe(id: string, call?: { tool: string; input: Json; leads?: string; agent?: string }): AcpUpdate & { toolCallId: string } {
    const s = this.steps.get(id);
    const file = call && s && isEdit(call.tool) ? str(call.input.file_path) || str(call.input.notebook_path) : '';
    // (asked about, it is about to run: an edit before it may have changed the file)
    if (file) s!.before = textOf(inFull(file, this.cwd));
    const tool = call?.tool ?? s?.tool ?? 'tool';
    const input = asNamed(tool, call?.input ?? s?.input ?? {}, this.cwd);
    const parent = s?.parent ?? this.parentOf(call?.agent);
    const kind = kindOf(tool);
    const change = kind === 'edit' ? changeOf(tool, input, this.cwd, s?.before) : undefined;
    const places = placesOf(tool, input, this.cwd, call?.leads);
    return {
      sessionUpdate: 'tool_call', toolCallId: id, name: tool, title: titleOf(tool, input, this.cwd), kind, rawInput: input,
      ...(places.length ? { locations: places.map((path) => ({ path })) } : {}),
      ...(change ? { content: [{ type: 'diff', ...change }] } : {}),
      _meta: { toolName: isAgentTool(tool) ? 'agent' : tool, ...(parent ? { parentToolCallId: parent } : {}) },
    };
  }

  /** a call was allowed: it runs from now on */
  running(id: string): void {
    const s = this.steps.get(id);
    if (!s || !s.open || s.ran || s.tool === 'TodoWrite') return;
    s.ran = true;
    this.tell({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'in_progress' });
  }

  private results(m: ClaudeMessage): void {
    for (const c of list(m.message?.content)) {
      const id = str(c.tool_use_id);
      const s = c.type === 'tool_result' ? this.steps.get(id) : undefined;
      if (!s || !s.open) continue;
      s.open = false;
      const failed = c.is_error === true;
      // (of a sub-agent's answer the model is told more: who it was, what it used)
      const text = (!failed && isAgentTool(s.tool) && answerText(obj(m.tool_use_result).content)) || answerText(c.content);
      this.round(s, `${failed} ${text}`);
      if (s.tool === 'TodoWrite') continue;
      const change = failed || kindOf(s.tool) !== 'edit' ? undefined : this.changed(s);
      // (what it was of the file is not needed any more)
      delete s.before;
      this.tell({ sessionUpdate: 'tool_call_update', toolCallId: id, status: failed ? 'failed' : 'completed', content: change ? [{ type: 'diff', ...change }] : [{ type: 'content', content: say(text) }], ...(s.parent ? { _meta: { parentToolCallId: s.parent } } : {}) });
    }
  }

  /** the difference an edit made, by the file as it is now */
  private changed(s: Step): ReturnType<typeof changeOf> {
    const c = changeOf(s.tool, asNamed(s.tool, s.input, this.cwd), this.cwd, s.before);
    const now = c && textOf(c.path);
    return c && now !== undefined ? { path: c.path, oldText: s.before ?? null, newText: now } : c;
  }

  private round(s: Step, answer: string): void {
    // (only one right after the other: what it reads once more later it may have lost, when the conversation was shortened)
    const step = JSON.stringify([s.parent, s.tool, s.input, answer]);
    this.same = step === this.last ? this.same + 1 : 0;
    this.last = step;
    if (this.same === (isCommand(s.tool) ? SAME_COMMAND : SAME) - 1) this.circles();
  }

  private system(m: ClaudeMessage): void {
    if (m.subtype === 'task_started' && m.task_id && m.tool_use_id) this.agents.set(str(m.task_id), str(m.tool_use_id));
    else if (m.subtype === 'status') {
      if (m.status === 'compacting') this.compaction('started');
      else if (m.compact_result === 'failed') {
        this.compaction('failed');
        // (the first look of a short conversation finds nothing to leave out: that is none that failed)
        this.shortenFailed = str(m.compact_error) === 'too_few_groups' ? undefined : str(m.compact_error) || 'failed';
      } else if (m.compact_result) this.compaction('completed');
    }
  }

  private compaction(status: 'started' | 'completed' | 'failed'): void {
    // (it says so again every half a minute while the summary is written)
    if (status === 'started' && this.shortens) return;
    this.shortens = status === 'started';
    this.tell({ sessionUpdate: 'session_info_update', _meta: { 'kurultay/compaction': { status } } });
  }

  /** the turn is over: what was still open did not come to its end */
  private closeSteps(): void {
    for (const [id, s] of this.steps) {
      if (!s.open) continue;
      s.open = false;
      delete s.before;
      if (s.tool !== 'TodoWrite') this.tell({ sessionUpdate: 'tool_call_update', toolCallId: id, status: 'failed' });
    }
  }

  /** how the turn ended, by its last message. `command`: one of its own ("/compact"), which needs no answer */
  end(m: ClaudeMessage, command = false): TurnEnd {
    this.closeSteps();
    const why = str(m.terminal_reason);
    const text = str(m.result) || (Array.isArray(m.errors) ? m.errors.map(String).join('\n') : '');
    if (m.is_error !== true) {
      // (words that came whole with the end, as its own commands give them)
      if (!this.spoke && !this.did && text.trim() && (command || !this.streamed.size)) this.text(text);
      if (command || this.spoke || text.trim()) return { stopReason: 'end_turn' };
      return { error: 'the model sent an empty answer', data: { errorName: 'empty-response' } };
    }
    if (why.startsWith('aborted')) return { stopReason: 'cancelled' };
    const failure = this.failure;
    if (failure?.kind === 'max_output_tokens' || why === 'max_output_tokens') return { stopReason: 'max_tokens' };
    if (why === 'rapid_refill_breaker' || why === 'blocking_limit' || /automatic compaction failed|^Autocompact is thrashing/i.test(text)) {
      // (shortened again and again with nothing done in between – or the summary did not come)
      return why === 'rapid_refill_breaker' ? { error: 'prompt is too long: the conversation goes round in circles ()' } : { error: text, data: { errorName: 'compaction.failed' } };
    }
    if (why === 'prompt_too_long' || /^prompt is too long/i.test(text)) return { error: tooLong(text) };
    if (this.shortenFailed && !this.spoke) return { error: text || this.shortenFailed, data: { errorName: 'compaction.failed' } };
    return { error: cleaned(text || failure?.text || '') || `Claude Code ended the turn (${why || str(m.subtype)})` };
  }
}
