/**
 * Claude Code speaks the Messages API, the model servers speak OpenAI's chat completions. What stands between the two – the
 * choice of a model, its window, pictures, long reads, limits (gateway.ts) – is the same for every agent and works on the
 * servers' form: a request of Claude Code is put into it as it comes in, and the answer into its own as it goes out.
 *
 * Only what is named here goes on to a server: a strict one refuses a request with a field it does not know, and there are
 * many (thinking, effort, cache marks). Nothing is left out without a word where the model would miss it.
 */
import { randomBytes } from 'node:crypto';
import { withoutImages } from '../llm/images.js';
import { tokensAtMost, truncateMiddle } from '../util/text.js';
import { rulesWhole } from './claude-rules.js';

interface Source { type?: string; media_type?: string; data?: string; url?: string }
interface Block {
  type?: string;
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
  source?: Source;
  title?: string;
}
interface Tool { name?: string; type?: string; description?: string; input_schema?: Record<string, unknown> }

/** a request to /v1/messages, as far as it is read */
export interface MessagesBody {
  model?: string;
  system?: string | Block[];
  messages?: Array<{ role?: string; content?: string | Block[] }>;
  tools?: Tool[];
  tool_choice?: { type?: string; name?: string; disable_parallel_tool_use?: boolean };
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop_sequences?: string[];
  stream?: boolean;
  [k: string]: unknown;
}

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }
interface Chat { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null | Part[]; tool_calls?: ToolCall[]; tool_call_id?: string; reasoning_content?: string }

/** the same request for a model server, and what its answer is read with */
export interface Translated {
  chat: { model?: string; messages: Chat[]; [k: string]: unknown };
  /** the tools the model may call */
  tools: string[];
  /** the ids of the calls in the conversation: an answer must not use one again */
  ids: Set<string>;
}

/** how Claude Code begins a conversation it has shortened: with the summary, as if a person had written it */
const SHORTENED = 'This session is being continued from a previous conversation';
/** … and where the whole of it stands: a file of its own, outside of the folder it works in. It would only be refused */
const TRANSCRIPT = /\n*If you need specific details from before compaction[^\n]*\.jsonl[^\n]*/;
/** the texts Claude Code writes itself as if a person had */
export const CLAUDE_OWN = new RegExp(`^(?:${SHORTENED}|<system-reminder>|\\[Request interrupted by user|Output token limit hit\\. |Your response above was cut off mid-stream|\\[Your previous response had no visible output)`);

const REMINDER = /^\s*<system-reminder>[\s\S]*<\/system-reminder>\s*$/;
const reminder = (text: string): string => (REMINDER.test(text) ? text : `<system-reminder>\n${text}\n</system-reminder>`);
const blocksOf = (content: unknown): Block[] => (typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? (content as Block[]).filter((b) => b && typeof b === 'object') : []);

/** what a model gets of a block that is neither text nor a picture a server takes */
function inWords(b: Block): string {
  if (b.type === 'document') {
    if (b.source?.type === 'text') return [b.title, b.source.data].filter(Boolean).join('\n');
    return `[A document${b.title ? ` (${b.title})` : ''} that cannot be given to this model: get its text with a command, or read its pages as pictures]`;
  }
  if (b.type === 'image') return '[A picture that cannot be given to this model]';
  return b.text ?? (typeof b.content === 'string' ? b.content : `[${b.type ?? 'unknown'}]`);
}

const pictureOf = (b: Block): Part | undefined => (b.type === 'image' && b.source?.type === 'base64' && b.source.data ? { type: 'image_url', image_url: { url: `data:${b.source.media_type ?? 'image/png'};base64,${b.source.data}` } } : undefined);

const givenBy = (tool: string): string => `[The picture ${tool} gave]`;
const BY_A_TOOL = /^\[The picture .* gave\]$/;
/** the answer of a tool: its text, and its pictures – a tool's message is only text for a server */
function resultOf(b: Block, tool: string): { text: string; pictures: Part[] } {
  const pictures: Part[] = [];
  const text = blocksOf(b.content).map((c) => {
    const picture = pictureOf(c);
    if (!picture) return c.type === 'text' ? c.text ?? '' : inWords(c);
    pictures.push({ type: 'text', text: givenBy(tool || 'the tool') }, picture);
    return '[A picture: it is in the next message]';
  }).join('\n');
  // (a server knows no failed answer: the text says so, and Claude Code's own mostly do)
  const failed = b.is_error && !/^\s*(?:<tool_use_error>|error\b|exit code)/i.test(text) ? `Error: ${text}` : text;
  return { text: failed || '(no output)', pictures };
}

/** A request of Claude Code for a model server. */
export function toChat(body: MessagesBody): Translated {
  const out: Chat[] = [];
  const ids = new Set<string>();
  /** the calls of the last answer that have no result yet, with their tools */
  let open = new Map<string, string>();
  /** something for the model to read, as the person's – in one message with what stands right before: many templates want the roles to take turns */
  const say = (...parts: Part[]): void => {
    if (!parts.length) return;
    const last = out.at(-1);
    if (last?.role === 'user') (last.content as Part[]).push(...parts);
    else out.push({ role: 'user', content: parts });
  };
  /** … of Claude Code itself: after the answer of a tool it stands in that one (some templates take no other message there but the model's) */
  const note = (text: string): void => {
    const last = out.at(-1);
    if (last?.role === 'tool') last.content = `${last.content as string}\n\n${text}`;
    else say({ type: 'text', text });
  };
  /** (a call nobody answered: a server refuses the whole conversation) */
  const answerAll = (): void => {
    for (const id of open.keys()) out.push({ role: 'tool', tool_call_id: id, content: '[No result: it was stopped]' });
    open = new Map();
  };

  const system = blocksOf(body.system).map((b) => b.text ?? '').filter((t) => t && !t.startsWith('x-anthropic-billing-header:')).join('\n\n');
  if (system) out.push({ role: 'system', content: system });

  const all = body.messages ?? [];
  for (let i = 0; i < all.length; i++) {
    if (all[i]!.role === 'assistant') {
      const blocks = blocksOf(all[i]!.content);
      const text = blocks.filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n\n');
      const thought = blocks.filter((b) => b.type === 'thinking' && b.thinking).map((b) => b.thinking).join('\n');
      const calls = blocks.filter((b) => b.type === 'tool_use' && b.id).map((b): ToolCall => ({ id: b.id!, type: 'function', function: { name: b.name ?? '', arguments: JSON.stringify(b.input ?? {}) } }));
      if (!text && !thought && !calls.length) continue;
      answerAll();
      for (const c of calls) {
        ids.add(c.id);
        open.set(c.id, c.function.name);
      }
      out.push({ role: 'assistant', content: text || (thought || !calls.length ? '' : null), ...(thought ? { reasoning_content: thought } : {}), ...(calls.length ? { tool_calls: calls } : {}) });
      continue;
    }
    // all that was said since the model's last answer
    const next = all.findIndex((m, n) => n > i && m.role === 'assistant');
    const blocks = all.slice(i, next < 0 ? all.length : next).flatMap((m) => blocksOf(m.content).map((b) => (m.role === 'system' ? { type: 'text', text: b.text && reminder(b.text) } : b)));
    i += (next < 0 ? all.length : next) - i - 1;
    // the answers of the tools first, in their order: nothing may stand between a call and its answer
    const after: Part[] = [];
    for (const b of blocks.filter((x) => x.type === 'tool_result')) {
      const tool = open.get(b.tool_use_id ?? '');
      const { text, pictures } = resultOf(b, tool ?? '');
      // (the call is not in the conversation any more)
      if (tool === undefined) after.push({ type: 'text', text: `[The answer of an earlier tool call]\n${text}` });
      else out.push({ role: 'tool', tool_call_id: b.tool_use_id!, content: text });
      open.delete(b.tool_use_id ?? '');
      after.push(...pictures);
    }
    answerAll();
    say(...after);
    for (const b of blocks.filter((x) => x.type !== 'tool_result')) {
      const picture = pictureOf(b);
      if (b.type === 'text' && b.text) b.text = rulesWhole(b.text);
      if (picture) say(picture);
      else if (b.type !== 'text') say({ type: 'text', text: inWords(b) });
      else if (b.text && REMINDER.test(b.text)) note(b.text);
      else if (b.text?.trim()) say({ type: 'text', text: b.text.startsWith(SHORTENED) ? b.text.replace(TRANSCRIPT, '') : b.text });
    }
  }

  answerAll();

  // (a tool with a type of its own runs at Anthropic: nobody would answer its call here)
  const tools = (Array.isArray(body.tools) ? body.tools : []).filter((t) => t?.name && t.input_schema && (!t.type || t.type === 'custom'));
  const { type: choice, name: only, disable_parallel_tool_use: single } = body.tool_choice ?? {};
  const wanted = choice === 'any' ? 'required' : choice === 'tool' ? (tools.some((t) => t.name === only) ? { type: 'function', function: { name: only } } : 'auto') : choice === 'auto' || choice === 'none' ? choice : undefined;
  return {
    chat: {
      model: body.model,
      messages: out,
      ...(body.stream === true ? { stream: true } : {}),
      ...(typeof body.max_tokens === 'number' && body.max_tokens > 0 ? { max_tokens: body.max_tokens } : {}),
      // (1 is what Claude Code always says when a model does not think: the server's own setting for its model is the better one)
      ...(typeof body.temperature === 'number' && body.temperature !== 1 ? { temperature: body.temperature } : {}),
      ...(typeof body.top_p === 'number' ? { top_p: body.top_p } : {}),
      ...(body.stop_sequences?.length ? { stop: body.stop_sequences } : {}),
      ...(tools.length ? {
        tools: tools.map(({ name, description, input_schema: schema }) => {
          const { $schema: _, ...parameters } = schema!;
          return { type: 'function', function: { name, description: description ?? '', parameters: { type: 'object', ...parameters } } };
        }),
        ...(wanted ? { tool_choice: wanted } : {}),
        ...(single ? { parallel_tool_calls: false } : {}),
      } : {}),
    },
    tools: tools.map((t) => t.name!),
    ids,
  };
}

/** Is it a conversation Claude Code has shortened? */
export function isShortenedByClaude(messages: unknown[]): boolean {
  const first = (messages as Chat[]).find((m) => m.role === 'user')?.content;
  return Array.isArray(first) ? first.some((p) => p.type === 'text' && p.text.startsWith(SHORTENED)) : !!first?.startsWith(SHORTENED);
}

/** a file that is given along, as if it had been read just now: what the call was, and the numbered lines of the file */
const GIVEN = /<system-reminder>\nCalled the Read tool with the following input: (\{.*\})\n<\/system-reminder>\s*<system-reminder>\nResult of calling the Read tool:\n[\s\S]*?\n<\/system-reminder>/g;

/**
 * A shortened conversation without the files Claude Code gives along with the summary: up to five of those read last,
 * however small the window is – with them the conversation is as long as before, and the turn is over. (Newer versions
 * only name them, in these words.)
 */
export function withoutGiven(messages: unknown[]): unknown[] {
  const named = (text: string): string => text.replace(GIVEN, (all, input: string) => {
    const path = /"file_path":("(?:[^"\\]|\\.)*")/.exec(input)?.[1];
    return path ? `<system-reminder>\nNote: the file ${path} was read before this conversation was summarized. Its contents are not included here; use the Read tool if you need them.\n</system-reminder>` : all;
  });
  // (the call and the file are two pieces where they stand before the summary)
  const joined = (parts: Part[]): Part[] => parts.reduce<Part[]>((all, p) => {
    const last = all.at(-1);
    return p.type === 'text' && last?.type === 'text' ? [...all.slice(0, -1), { ...last, text: `${last.text}\n\n${p.text}` }] : [...all, p];
  }, []);
  return (messages as Chat[]).map((m) => (typeof m.content === 'string' ? { ...m, content: named(m.content) } : Array.isArray(m.content) ? { ...m, content: joined(m.content).map((p) => (p.type === 'text' ? { ...p, text: named(p.text) } : p)) } : m));
}

/** the messages of a request as they are sent: what is only text is one text (older servers and templates take no parts) */
export const asText = (messages: unknown[]): unknown[] => (messages as Chat[]).map((m) => (Array.isArray(m.content) && m.content.every((p) => p.type === 'text') ? { ...m, content: m.content.map((p) => (p as { text: string }).text).join('\n\n') } : m));

/** which conversation a request of Claude Code is of, and what it is for: its headers say so */
export function claudeTalk(headers: Record<string, string | string[] | undefined>): { talk: string; parent?: string; summary: boolean } {
  const of = (name: string): string => String(headers[`x-claude-code-${name}`] ?? '');
  const [session, agent] = [of('session-id'), of('agent-id')];
  return { talk: agent || session, ...(agent ? { parent: of('parent-agent-id') || session } : {}), summary: of('request-class') === 'compaction' };
}

const KINDS: Record<number, string> = { 401: 'authentication_error', 404: 'not_found_error', 413: 'request_too_large', 429: 'rate_limit_error' };

/** An error as Claude Code reads it. What would not go better the next time is not sent again (it does so with a 409 and a 401 by itself). */
export function claudeError(status: number, message: string): { body: unknown; headers: Record<string, string> } {
  return {
    body: { type: 'error', error: { type: KINDS[status] ?? (status < 500 ? 'invalid_request_error' : 'api_error'), message } },
    headers: status < 500 && status !== 429 ? { 'x-should-retry': 'false' } : {},
  };
}

/**
 * "Too long" in the words Claude Code knows, without the numbers it looks for ("… tokens > … maximum"): by these it sums
 * up only the beginning that has room in the smaller window, keeps the rest as it is and gives up after the second time.
 * Without them it sums up all but the last step; the summary itself the gateway fits into the window (see `cutLast`).
 */
export const claudeTooLong = (why: string): string => `prompt is too long (${why.replace(/(\d+ tokens) > (?=\d)/g, '$1, over ')})`;

interface Usage { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null }
interface CallPiece { index?: number; id?: string | null; function?: { name?: string | null; arguments?: unknown } | null }
interface Said { content?: string | null; reasoning_content?: string | null; reasoning?: string | null; tool_calls?: Array<CallPiece | null> | null }
interface Answer { choices?: Array<{ delta?: Said | null; message?: Said | null; finish_reason?: string | null } | null> | null; usage?: Usage | null; error?: unknown }

/** the room the summary of a conversation needs in a window; `asked`: no more than this is asked for */
export const summaryRoom = (window: number, asked: unknown): number => Math.min(typeof asked === 'number' ? asked : Infinity, Math.max(2048, Math.min(16_384, Math.floor(window / 8))));

/** what a long text may be cut to where a conversation is summed up, in tokens: the more steps there are, the less */
const LEFT = [300, 80, 20];
/** what stands where a text was cut */
const MARK = 10;
const weightOf = (text: string): number => tokensAtMost(text).tokens;

/** a text, `over` tokens shorter (as tokensAtMost counts them) as far as it goes: its middle is left out, and `left` stays of it at least */
function cutText(text: string, over: number, left: number): string {
  const has = weightOf(text);
  if (over <= 0 || has <= 2 * left) return text;
  const cut = truncateMiddle(text, tokensAtMost(text, Math.max(left, has - over - MARK)).end);
  return cut.length < text.length ? cut : text;
}

/** … and what a call was given: each long text in it */
function cutCall(args: string, over: number, left: number): string {
  let rest = over;
  const cut = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const text = cutText(v, rest, left);
      if (text !== v) rest -= weightOf(v) - weightOf(text);
      return text;
    }
    return Array.isArray(v) ? v.map(cut) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v;
  };
  const all = cut(JSON.parse(args));
  return rest === over ? args : JSON.stringify(all);
}

/**
 * A conversation that is to be summed up, `over` tokens shorter (as tokensAtMost counts them): what its tools gave is cut, the last one first – what
 * stands before it the server has read already, and Claude Code looks at the files of the last steps anew. Where that is
 * not enough, what the calls were given goes, too (a model that only writes files has nothing else), then what the model
 * said, and of what the person said all but the question for the summary, which ends it.
 */
export function cutLast(messages: unknown[], over: number): unknown[] {
  const out = [...messages] as Chat[];
  const last = out.findLastIndex((m) => m.role === 'user');
  /** one message with what `cut` leaves of it */
  const each = (roles: Chat['role'], cut: (m: Chat, i: number) => Chat): void => {
    for (let i = out.length - 1; i >= 0 && over > 0; i--) {
      if (out[i]!.role === roles) out[i] = cut(out[i]!, i);
    }
  };
  const text = (t: string, left: number): string => {
    const cut = cutText(t, over, left);
    if (cut !== t) over -= weightOf(t) - weightOf(cut);
    return cut;
  };
  const texts = (content: Chat['content'], left: number, /** these stay, at the end */ but = 0): Chat['content'] => (typeof content === 'string' ? (but ? content : text(content, left))
    : content && content.map((p, i) => (p.type === 'text' && i < content.length - but ? { ...p, text: text(p.text, left) } : p)));
  for (const left of LEFT) {
    each('tool', (m) => ({ ...m, content: texts(m.content, left) }));
    each('assistant', (m) => (!m.tool_calls ? m : { ...m, tool_calls: m.tool_calls.map((c) => {
      const args = cutCall(c.function.arguments, over, left);
      over -= args === c.function.arguments ? 0 : weightOf(c.function.arguments) - weightOf(args);
      return { ...c, function: { ...c.function, arguments: args } };
    }) }));
    each('assistant', (m) => ({ ...m, content: texts(m.content, left), ...(m.reasoning_content ? { reasoning_content: text(m.reasoning_content, left) } : {}) }));
    each('user', (m, i) => ({ ...m, content: texts(m.content, left, i === last ? 1 : 0) }));
  }
  return out;
}

/** what stands in the place of a picture a summary has no room for */
const NO_ROOM = '[A picture was here]';
/**
 * … and which of its pictures go first, by their place: those a tool gave, the oldest before the others, then the
 * person's. What was said about a picture tells a summary more than the picture does.
 */
export function leastPictures(messages: unknown[]): number[] {
  const [given, theirs]: [number[], number[]] = [[], []];
  let n = 0;
  for (const m of messages as Chat[]) {
    if (Array.isArray(m.content)) m.content.forEach((p, i, all) => p.type === 'image_url' && (BY_A_TOOL.test((all[i - 1] as { text?: string } | undefined)?.text ?? '') ? given : theirs).push(n++));
  }
  return [...given, ...theirs];
}
export const withoutPictures = (messages: unknown[], which: ReadonlySet<number>): unknown[] => (which.size ? withoutImages(messages, (_url, i) => which.has(i), NO_ROOM) : messages);

/** a call on its way: Claude Code takes one after the other, a server may give pieces of several in turn */
interface Call { server: string; id: string; name: string; args: string; begun: boolean }

/** The summary of a conversation as Claude Code looks for it: a small model leaves the tags away, and it asked for all of it once more. */
function inTags(text: string): string {
  if (!text.trim() || /<summary>/i.test(text)) return text;
  const bare = text.replace(/<(analysis|think)>[\s\S]*?<\/\1>/gi, '').trim();
  return `<summary>\n${bare || text.trim()}\n</summary>`;
}

/** are the arguments of a call all here? */
function isWhole(args: string): boolean {
  try {
    const all = JSON.parse(args) as unknown;
    return !!all && typeof all === 'object';
  } catch {
    return false;
  }
}

/**
 * An answer of a model server on its way to Claude Code. Small models and the servers people run do not always give what
 * it expects: calls without an id, with one that was there before, with their pieces mixed, "stop" after a call, empty
 * lines between thinking and a call, no count of tokens.
 *
 * One is made for each request, not for each model that is asked: where a second one goes on (the first wrote its call
 * as text), it goes on in the same answer.
 */
export class ForClaude {
  readonly type: string;
  private rest: Buffer = Buffer.alloc(0);
  private out = '';
  private started = false;
  private blocks = 0;
  private open?: 'thinking' | 'text' | Call;
  private calls: Call[] = [];
  /** the call a piece belongs to, by the place the server gives it */
  private at = new Map<number, Call>();
  /** text that waits: nothing but white space so far, or it came in the middle of a call */
  private waits = '';
  /** the words of a summary, until it is all here */
  private summed = '';
  private reason = '';
  private usage?: Usage;
  private pieces = 0;
  /** the server said that it is all */
  private done = false;
  private over = false;
  /** the answer broke off: what the server says of it, or that it did */
  wrong?: string;
  /** … and the error it said */
  error?: unknown;
  /** nobody has anything of it before it is all here: half a summary is of no use to anybody, and another model can still write one */
  readonly held: boolean;

  constructor(private readonly o: { model: string; stream: boolean; /** the request, as far as it is counted here */ tokens: number; tools: string[]; ids: Set<string>; /** it is the summary of a conversation */ summary?: boolean; /** how long the conversation is, as Claude Code is to know it */ told?: (tokens: number) => number }) {
    this.held = o.summary === true;
    this.type = o.stream ? 'text/event-stream; charset=utf-8' : 'application/json';
  }

  /** a model answers from here on (another one may have begun) */
  again(): this {
    this.rest = Buffer.alloc(0);
    this.at = new Map();
    this.reason = '';
    this.done = false;
    this.wrong = this.error = undefined;
    if (this.held) {
      this.started = this.over = false;
      this.blocks = this.pieces = 0;
      this.open = this.usage = undefined;
      this.calls = [];
      this.out = this.waits = this.summed = '';
    }
    return this;
  }

  feed(chunk: Uint8Array): Uint8Array {
    this.rest = Buffer.concat([this.rest, chunk]);
    if (!this.o.stream) return Buffer.alloc(0);
    const whole = this.rest.lastIndexOf(10) + 1;
    const lines = this.rest.subarray(0, whole).toString('utf8');
    this.rest = this.rest.subarray(whole);
    for (const l of lines.split('\n')) this.line(l);
    return this.take();
  }

  end(): Uint8Array {
    if (!this.o.stream) return Buffer.from(JSON.stringify(this.whole(this.rest.toString('utf8'))));
    this.line(this.rest.toString('utf8'));
    this.rest = Buffer.alloc(0);
    if (this.wrong !== undefined) return this.failed(this.wrong);
    if (this.over) return this.take();
    const cut = typeof this.open === 'object' && !!this.open.args && !isWhole(this.open.args);
    if (/^(?:error|network_error|abort)$/.test(this.reason) || (cut && !this.reason && !this.done)) return this.failed('the model server broke the answer off');
    for (const c of this.calls) if (!c.begun && c.name) this.begin(c);
    if (this.summed.trim()) this.write('text', inTags(this.summed));
    if (this.waits.trim()) this.write('text', this.waits);
    this.close();
    this.event('message_delta', { delta: { stop_reason: this.why(), stop_sequence: null }, usage: this.counted() });
    this.event('message_stop', {});
    this.over = true;
    return this.take();
  }

  /** nobody goes on with an answer that has begun */
  failed(why: string): Uint8Array {
    this.wrong ??= why;
    if (!this.over && this.o.stream) this.event('error', { error: { type: 'api_error', message: why } });
    this.over = true;
    return this.take();
  }

  private take(): Buffer {
    const out = Buffer.from(this.out);
    this.out = '';
    return out;
  }

  private event(type: string, data: object): void {
    this.out += `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  }

  private start(): void {
    if (this.started) return;
    this.started = true;
    this.event('message_start', { message: { ...this.message(), content: [], stop_reason: null, stop_sequence: null, usage: { ...this.input(this.o.tokens), output_tokens: 0 } } });
  }

  private message(): object {
    return { id: `msg_${randomBytes(12).toString('hex')}`, type: 'message', role: 'assistant', model: this.o.model };
  }

  private line(l: string): void {
    if (!l.startsWith('data:') || this.wrong !== undefined) return;
    const json = l.slice(5).trim();
    this.done ||= json === '[DONE]';
    let all: Answer | null;
    try { all = JSON.parse(json) as Answer | null; } catch { return; }
    if (!all || typeof all !== 'object') return;
    if (all.error) {
      const e = all.error as { message?: unknown };
      this.error = all.error;
      this.wrong = String(e.message ?? JSON.stringify(all.error));
      return;
    }
    if (all.usage) this.usage = all.usage;
    const c = all.choices?.[0];
    if (!c) return;
    const said = c.delta ?? c.message ?? {};
    const thought = said.reasoning_content || said.reasoning;
    if (thought) this.write('thinking', thought);
    if (said.content) this.say(said.content);
    for (const p of said.tool_calls ?? []) if (p) this.call(p);
    if (c.finish_reason) this.reason = c.finish_reason;
  }

  private say(text: string): void {
    if (this.o.summary) {
      this.summed += text;
      return;
    }
    const during = typeof this.open === 'object' && !isWhole(this.open.args);
    if (during || (this.open !== 'text' && !(this.waits + text).trim())) {
      this.waits += text;
      return;
    }
    // (what a thinking model leaves before its answer: empty lines)
    this.write('text', this.open === 'text' ? text : (this.waits + text).replace(/^(?:[ \t]*\r?\n)+/, ''));
    this.waits = '';
  }

  private write(kind: 'thinking' | 'text', text: string): void {
    if (this.open !== kind) {
      this.close();
      this.open = kind;
      this.event('content_block_start', { index: this.blocks, content_block: kind === 'text' ? { type: 'text', text: '' } : { type: 'thinking', thinking: '', signature: '' } });
    }
    this.pieces++;
    this.delta(kind === 'text' ? { type: 'text_delta', text } : { type: 'thinking_delta', thinking: text });
  }

  private delta(delta: object): void {
    this.event('content_block_delta', { index: this.blocks, delta });
  }

  private close(): void {
    this.start();
    if (!this.open) return;
    // (Claude Code gives it back with the conversation: always the same)
    if (this.open === 'thinking') this.delta({ type: 'signature_delta', signature: 'kurultay' });
    this.event('content_block_stop', { index: this.blocks++ });
    this.open = undefined;
  }

  private call(p: CallPiece): void {
    const given = p.function?.arguments;
    const args = typeof given === 'string' ? given : given ? JSON.stringify(given) : '';
    const name = this.named(p.function?.name ?? '');
    const had = typeof p.index === 'number' ? this.at.get(p.index) : this.calls.at(-1);
    // (some servers name a call in every piece of it, some give every piece an id of its own – without the name –, and
    // some call everything the first one: each with its id, or with none)
    const other = had && name && had.name && ((p.id && had.server !== p.id) || name !== had.name || (args && isWhole(had.args)));
    let c = other ? undefined : had;
    if (!c) {
      c = { server: p.id ?? '', id: this.idOf(p.id ?? ''), name: '', args: '', begun: false };
      this.calls.push(c);
    }
    if (typeof p.index === 'number') this.at.set(p.index, c);
    c.name ||= name;
    // (some say with that word that a call has no values)
    const more = !c.args && args === 'null' ? '' : args;
    c.args += more;
    this.pieces++;
    if (this.open === c) {
      if (more) this.delta({ type: 'input_json_delta', partial_json: more });
    } else if (c.name && !c.begun && !(typeof this.open === 'object' && !isWhole(this.open.args))) this.begin(c);
  }

  private begin(c: Call): void {
    this.close();
    this.open = c;
    c.begun = true;
    this.event('content_block_start', { index: this.blocks, content_block: { type: 'tool_use', id: c.id, name: c.name, input: {} } });
    if (c.args) this.delta({ type: 'input_json_delta', partial_json: c.args });
  }

  /** a tool by the name the request has for it: a small model writes "read" for "Read" */
  private named(name: string): string {
    return this.o.tools.includes(name) ? name : this.o.tools.find((t) => t.toLowerCase() === name.toLowerCase()) ?? name;
  }

  /** The server's own id for a call, if it has one that was never there: some count from 0 in every answer. (Nine letters and digits: some models take no other.) */
  private idOf(server: string): string {
    let id = server;
    while (!id || this.o.ids.has(id)) id = randomBytes(8).toString('hex').slice(0, 9);
    this.o.ids.add(id);
    return id;
  }

  private why(): string {
    // (a summary that was cut off is one as far as it goes; what is asked to go on would stand in it)
    if (/^(?:length|model_context_window_exceeded|max_tokens)$/.test(this.reason) && !this.o.summary) return 'max_tokens';
    return this.calls.some((c) => c.begun) ? 'tool_use' : 'end_turn';
  }

  /** (Claude Code adds up what was read from the cache and what was not; a 0 it takes for no number) */
  private counted(): object {
    const { prompt_tokens: all, completion_tokens: said, prompt_tokens_details: d } = this.usage ?? {};
    const cached = Math.min(d?.cached_tokens ?? 0, all ?? 0);
    return { ...this.input(all || this.o.tokens, cached, said), output_tokens: said ?? this.pieces };
  }

  private input(all: number, cached = 0, said = 0): object {
    const more = (this.o.told?.(all + said) ?? all + said) - all - said;
    return { input_tokens: Math.max(1, all - cached) + more, cache_creation_input_tokens: 0, cache_read_input_tokens: cached };
  }

  /** an answer that is no stream */
  private whole(json: string): object {
    let all: Answer = {};
    try { all = (JSON.parse(json) as Answer | null) ?? {}; } catch { /* nothing was said */ }
    const c = all.choices?.[0];
    const said = c?.message ?? {};
    this.usage = all.usage ?? undefined;
    this.reason = c?.finish_reason ?? '';
    const thought = said.reasoning_content || said.reasoning;
    const calls = (said.tool_calls ?? []).flatMap((p) => {
      if (!p?.function?.name) return [];
      const { name, arguments: args } = p.function;
      let input: unknown = args;
      try { input = typeof args === 'string' ? JSON.parse(args) : args; } catch { /* none: the tool says what it lacks */ }
      const call: Call = { server: p.id ?? '', id: this.idOf(p.id ?? ''), name: this.named(name!), args: '', begun: true };
      this.calls.push(call);
      return [{ type: 'tool_use', id: call.id, name: call.name, input: input && typeof input === 'object' ? input : {} }];
    });
    const content = [...(thought ? [{ type: 'thinking', thinking: thought, signature: 'kurultay' }] : []), ...(said.content?.trim() ? [{ type: 'text', text: this.o.summary ? inTags(said.content) : said.content }] : []), ...calls];
    return { ...this.message(), content, stop_reason: this.why(), stop_sequence: null, usage: this.counted() };
  }
}
