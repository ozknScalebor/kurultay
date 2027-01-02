/**
 * The Kurultay LLM gateway: a local OpenAI-compatible endpoint (127.0.0.1 only) every bundled agent
 * talks to instead of the company's model servers. The agent asks for a virtual model
 * (`auto`, `fast`, or a pinned model key); the gateway picks a real model with the router, passes the
 * request through unchanged (only `model` and the credentials are replaced) and streams the answer back.
 *
 * Fallback: a model that does not start answering in time (the router's first-token limit, 30 s by
 * default) or fails with 429 / 5xx / a connection error is reported to the router (quarantine, circuit
 * breaker, fewer slots) and the same request goes to the next model – the agent never notices.
 * Once tokens have reached the agent a failure ends the stream; the agent retries and the gateway
 * sends that retry to a healthy model. The real API keys never leave Kurultay: each agent run gets a
 * local key of its own, which also tells the gateway what the request is for (session, Jira, review).
 */
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { classifyHttp, isTooLong, saidError, streamedError, toLlmError } from '../llm/client.js';
import { IMAGE_TOKENS, LEFT_OUT, NO_EYES, blindReason, imageRefusal, imagesOf, messageTokens, serverFailed, serverWords, sight, triedAgain, withoutImages, type PicturesTold } from '../llm/images.js';
import { PictureMemory, PictureSearch, pictureId, roomBeside, whyOut } from '../llm/picture-search.js';
import { recordTokens } from '../llm/throughput.js';
import type { ModelHandle, Router } from '../llm/router.js';
import { LlmError } from '../llm/types.js';
import { estimateTokens } from '../util/text.js';
import type { EventBus } from '../util/events.js';
import type { ToolStep } from './driver.js';
import { SUB_AGENT_HOOK, type GatewayModel } from './specs.js';
import { atMost, countOf, fitted, refusedAt, sizeOf, type Count, type Size } from './request-size.js';
import { partOf, Reading } from './long-read.js';
import { asQwenReads, inProject } from './places.js';
import { toldTokens } from './claude-settings.js';
import { asText, cutLast, leastPictures, summaryRoom, withoutGiven, withoutPictures, CLAUDE_OWN, claudeError, claudeTalk, claudeTooLong, ForClaude, isShortenedByClaude, toChat, type MessagesBody } from './messages-api.js';
import { ForOpencode, isShortened, summaryAsked } from './opencode-answers.js';
import { CallsIn, endless, enough, LookUps, withWord } from './look-ups.js';
import { conversationOf, orderAgain, summaryEnding, Talks, WithEnding, withoutPlace, type Asked, type Conversation, type RunningTurn } from './summary.js';
import { TextCallWatch, type TextCall } from './text-call.js';

/** what an agent run is for: the gateway names it in the events (usage bars, logs) */
export type GatewayPurpose = 'session' | 'jira' | 'review' | 'ask' | 'test';

/**
 * The models Auto counts on for an agent's work have at least this window, as long as one has: every agent does its work
 * in it, a session and an issue as well as a review. (A smaller one is taken when a request fits it all the same. What
 * each agent needs for what: window.ts.)
 */
export const MIN_AGENT_WINDOW = 16_384;

/**
 * The virtual model of a window: `auto` for an agent that is told how large the window of the model it works on is. An
 * agent shortens its conversation by the window it was told, and it learns another one only by another model name.
 */
export const windowModel = (window: number): string => `auto-${window}`;
/** the window a virtual model says (undefined: another model) */
export const windowOf = (id: string): number | undefined => {
  const m = /^auto-(\d+)$/.exec(id);
  return m ? Number(m[1]) : undefined;
};

/** an answer of an agent at work (a step, an edit) is not asked shorter than this */
const LEAST_ANSWER = 1024;
/** … and what stays free beside an answer that is made to fit by the server's own count (some count a few more when they begin it) */
const SPARE = 16;
/** the answers of Claude Code's model that broke off in a row before it is told why */
const BROKE_OFF = 3;
/** what a request must leave free of a model's window for the answer */
const answerRoom = (window: number): number => Math.max(LEAST_ANSWER, Math.min(4096, Math.floor(window / 8)));
const fitsIn = (h: ModelHandle, promptTokens: number): boolean => h.caps.contextWindow >= promptTokens + answerRoom(h.caps.contextWindow);

/** a tool of Kurultay's own MCP server for one run: it only records something in Kurultay (a review finding, …) */
export interface KurultayTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  call: (args: Record<string, unknown>) => { ok: boolean; text: string } | Promise<{ ok: boolean; text: string }>;
}

/** the person's time to pick another model before the same one is tried again */
const RETRY_MS = 60_000;

/** the model a run works on has not answered for `waitedMs`, or failed at once (`error`): the person decides */
export interface StuckModel {
  model: string;
  waitedMs: number;
  error?: string;
  /** the models that could take over (router keys) */
  others: string[];
  /** when the same model is tried again by itself */
  retryAt: number;
  /** go on with another model, also later, while the same one is tried again */
  move(model: string): void;
}

/** what the person decided: go on with that model until the turn ends, or try the same one again */
export type StuckAnswer = { model: string } | 'retry';

/** a run whose conversation does not get shorter is told so this often – then its request waits for a larger model that is paused, and without one its turn ends */
const TELL_LONG = 3;

/** what OpenCode writes itself as if a person had: the conversation it shortened, which it calls history and no instructions, news of its own, and to go on. Words a person may send are in them, too: "Continue", "?" */
const OPENCODE_OWN = /^(?:<(?:conversation-checkpoint|system-update|background-result)[ >\n]|Instructions from: |Your last response hit the output token limit|Your previous response had no visible output)/;
/** … and Claude Code */
const ITS_OWN = new RegExp(`${OPENCODE_OWN.source}|${CLAUDE_OWN.source}`);
/** is a text the agent's own? Some put words of theirs in front of the person's */
function isItsOwn(text: string): boolean {
  const rest = text.replace(/^(?:\s*<system-reminder>[\s\S]*?<\/system-reminder>)+/, '').trim();
  return ITS_OWN.test(rest || text);
}

/** does a request end with a message of the person? */
function sentLast(messages: unknown[]): boolean {
  const all = messages as Array<{ role?: string; content?: unknown }>;
  // (Qwen Code puts each reminder into a part of its own, before the person's words)
  const texts = (m: { content?: unknown }): string[] => {
    const parts = Array.isArray(m.content) ? (m.content as Array<{ type?: string; text?: string }>).filter((p) => typeof p?.text === 'string').map((p) => p.text!) : [String(m.content ?? '')];
    return parts.length ? parts : [''];
  };
  return all.slice(all.findLastIndex((m) => m.role !== 'user') + 1).some((m) => texts(m).some((t) => !isItsOwn(t)));
}

/**
 * A conversation the agent shortened, with what the person asked: the words of each message the summary stands for, too,
 * are put beside the first message left – there they stay for the whole turn, and a server's prompt cache with them.
 * `tokens`: the room for them.
 */
export function withAsked(messages: unknown[], asked: Asked[], tokens: number, /** what else is gone with it, and is told */ more = ''): unknown[] {
  type M = { role?: string; content?: unknown };
  const parts = (m: M): Array<{ text?: string }> => (Array.isArray(m.content) ? m.content as Array<{ text?: string }> : [{ text: String(m.content ?? '') }]);
  const users = (messages as M[]).filter((m) => m.role === 'user');
  // (one that is over, and was sent once more, is not over)
  const gone = asked.filter((a, i) => !(a.over && asked.slice(i + 1).some((b) => b.words === a.words))
    && !users.some((m) => parts(m).some((p) => p.text?.includes(a.sent) && !isItsOwn(p.text))));
  if (!users.length || (!gone.length && !more)) return messages;
  const text = `${gone.length ? `\n\n${orderAgain(gone, tokens)}` : ''}${more}`;
  return (messages as M[]).map((m) => (m !== users[0] ? m : { ...m, content: typeof m.content === 'string' ? m.content + text : [...parts(m), { type: 'text', text }] }));
}

export interface GatewayKey {
  purpose: GatewayPurpose;
  label?: string;
  /** the folder its agent works in */
  cwd?: string;
  /** the agent has its own screen (kurultay tui): what the person writes there is not seen by Kurultay */
  ownScreen?: boolean;
  /** nobody decides about its steps but Kurultay (a Jira work, a review): the project's own settings do not widen what the agent reads */
  alone?: boolean;
  /** the model the user pinned for this run (a router key) */
  pinned?: string;
  /** the model the person went on with instead of the run's own, until the turn ends */
  switched?: string;
  /** … and the model it took over from */
  left?: string;
  /**
   * Somebody watches the run: its model – the chosen one, or the one Auto took when the turn began – is not left for
   * another one by itself, the person is asked (`signal`: the question is over; its reason 'again': the same model
   * is tried again). Without it (the automatic Jira work) the next model takes over.
   */
  onStuck?: (m: StuckModel, signal: AbortSignal) => Promise<StuckAnswer>;
  /** a model answers the run (its first words are here) */
  onAnswer?: () => void;
  /** what the person asked in a conversation of the agent (its id, as the agent names it in its requests) */
  asked?: (session: string) => Asked[] | undefined;
  /** the turns of its agent that run now (Qwen Code's requests do not name their conversation) */
  turns?: () => RunningTurn[];
  /** the tools Kurultay's MCP server gives this run (served at /kurultay/tools) */
  tools?: KurultayTool[];
  /** the agent's MCP server has read them (the agent has them from then on) */
  listed?: boolean;
  /** told when they are read */
  onListed?: Array<() => void>;
}

export interface GatewayRequestInfo { key: GatewayKey; asked: string; model: string; promptTokens: number; tools: boolean }

export interface GatewayOptions {
  /** wait this long for the first byte of an answer before moving on (default: the router's first-token limit for the model) */
  firstByteMs?: number;
  /** longest gap between two chunks once an answer streams (default: the router's idle limit) */
  idleMs?: number;
  /** how long the person has to pick another model before the same one is tried again (default 1 min) */
  retryMs?: number;
  /** the agent hung up after waiting this long for a first byte: counted as the model's timeout (default 60 s) */
  gaveUpMs?: number;
  /** a request every fitting model of which is only paused waits this long at most for the first back (default 5 min) */
  pauseWaitMs?: number;
  /** a working run that has asked its model for nothing this long is shown on it no more (default 30 s) */
  holdIdleMs?: number;
}

interface ChatBody { model?: string; messages?: unknown[]; tools?: unknown[]; stream?: boolean; stream_options?: Record<string, unknown>; [k: string]: unknown }

/** the last request of a turn Qwen Code ends because nothing new was found in it any more */
const REPEATED = /<system-reminder>Tool use has ended for this turn\. /;

/**
 * Qwen Code's advice to its main agent to work with several sub-agents at once by itself (since 0.36). Left out: a model
 * server of one's own answers them one after the other, each with a conversation of its own to read, and they edit in one
 * folder. The agent still starts one where the task needs it, as before.
 */
const IN_PARALLEL = /^- \*\*Task Orchestration:\*\* Proactively parallelize [^\n]*\n/m;
function withoutParallel(messages: unknown[]): unknown[] {
  const first = messages[0] as { role?: string; content?: unknown } | undefined;
  if (first?.role !== 'system') return messages;
  const cut = (t: string): string => t.replace(IN_PARALLEL, '');
  const content = typeof first.content === 'string' ? cut(first.content)
    : Array.isArray(first.content) ? (first.content as Array<{ text?: unknown }>).map((p) => (typeof p?.text === 'string' ? { ...p, text: cut(p.text) } : p)) : first.content;
  return [{ ...first, content }, ...messages.slice(1)];
}

/** what an agent is told of a command it starts in the background */
const NOT_WOKEN = '[Kurultay] No notification about this command reaches you after your turn has ended, and what you do then is not seen. When you need its result (a build, the tests), start it with run_shell_command in the foreground with a `timeout` that is long enough (up to 600000) instead. Do not look at its status file again and again: after some looks with nothing new your tools are taken away. One that already runs: wait for it with one single command that ends when it has ended. A server may go on running.';

/**
 * Does the project give this sub-agent a program to start: it is one itself (executor), runs in one, or brings MCP servers
 * of its own? Qwen Code starts them with the sub-agent and asks nobody. The file may name one of its own sub-agents
 * (general-purpose), too, and takes its place.
 */
function bringsProgram(cwd: string, name: string): boolean {
  const dir = join(cwd, '.qwen', 'agents');
  let files: string[];
  try { files = readdirSync(dir).filter((f) => f.endsWith('.md')); } catch { return false; }
  return files.some((f) => {
    let head: string | undefined;
    try { head = /^\uFEFF?---\r?\n([\s\S]*?)\n---/.exec(readFileSync(join(dir, f), 'utf8'))?.[1]; } catch { return true; }
    if (!head) return false;
    // a key that is not written plainly (with an escape in quotes, after a question mark, in braces) may be any
    const hidden = /^\s*("[^"\n]*\\[^"\n]*"\s*:|\?|\{)/m.test(head);
    if (!hidden && !/\b(executor|executionBackend|mcpServers)\b/.test(head)) return false;
    const names = [...head.matchAll(/^["']?name["']?[ \t]*:(.*)$/gm)].map((m) => /^\s*(["']?)([\w.-]+)\1\s*(#.*)?$/.exec(m[1])?.[2].toLowerCase());
    return hidden || !names.length || names.some((n) => !n || n === name.toLowerCase());
  });
}

/** do the project's settings of Qwen Code name folders outside that are to belong to it (context.includeDirectories)? */
function addsFolders(cwd: string): boolean {
  // (by its words: the file may have comments, an older name of the key, and letters written as \u0049)
  try { return /includeDirectories|\\u/i.test(readFileSync(join(cwd, '.qwen', 'settings.json'), 'utf8')); } catch { return false; }
}

/** the tools of Qwen Code that read at a place they name (`glob` is asked by rule: its pattern is a place, too) */
const READS = new Set(['read_file', 'grep_search', 'list_directory', 'zoom_image']);

/**
 * The answer to an agent's hook before it starts a sub-agent (Qwen Code's PreToolUse): the sub-agent runs in the turn
 * that starts it. In the background the turn ended before the sub-agent did – the work looked done, and what came
 * later reached nobody. A copy of the conversation ("fork") only runs in the background here: refused, with what to do.
 * So is one that is another program on this computer: Kurultay would neither hear it nor keep it off the network.
 * Also asked before an edit, a command or a reading: what no rule of Kurultay would see is asked.
 */
export function subAgentHook(input: { tool_name?: string; permission_mode?: string; cwd?: string; tool_input?: Record<string, unknown> }, { ownScreen = false, alone = false }: Pick<GatewayKey, /** there it is woken */ 'ownScreen' | 'alone'> = {}): Record<string, unknown> {
  const t = input.tool_input ?? {};
  const say = (o: Record<string, unknown>): Record<string, unknown> => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...o } });
  // a search that names no folder also goes through those the project's settings add to it: where nobody watches, through the project only
  const everywhere = !t.path && (input.tool_name === 'grep_search' || (input.tool_name === 'glob' && !isAbsolute(String(t.pattern ?? ''))));
  const here = alone && everywhere && input.cwd && addsFolders(input.cwd) ? { updatedInput: { ...t, path: input.cwd } } : undefined;
  if (input.tool_name && READS.has(input.tool_name)) {
    // a reading outside the project is asked about where the agent itself works. A sub-agent has another mode ("auto-edit"),
    // which allows that by itself: it read any file of the computer, with nobody asked, also where nobody watches
    // – and so did the agent itself where the project's own settings allow it, which count for nothing where nobody watches,
    // and where it judges the path as it is written and not as its tool takes it: "link/.." is not in the project, " ../x"
    // neither.
    // (every place it names: a tool leaves out an argument it does not have)
    const places = [t.file_path, t.path].filter((p) => p !== undefined && p !== null);
    const decides = !alone && /^(default|plan)$/.test(input.permission_mode ?? '') && places.every((p) => typeof p === 'string' && asQwenReads(p) === p && !/(^|[\\/])\.\.([\\/]|$)/.test(p));
    const free = ownScreen || decides || places.every((p) => typeof p === 'string' && !!input.cwd && inProject(asQwenReads(p), input.cwd));
    return free ? (here ? say(here) : {}) : say({ permissionDecision: 'ask', permissionDecisionReason: 'Kurultay decides about what is read outside the project.' });
  }
  // an edit, a command, a search by file name: asked by rule (specs.ts) – but a sub-agent the project defines may name a mode that asks nothing
  if (input.tool_name && input.tool_name !== 'agent') {
    const asked = /^(yolo|auto)$/.test(input.permission_mode ?? '') && !(ownScreen && input.tool_name === 'glob') ? { permissionDecision: 'ask', permissionDecisionReason: 'Kurultay decides about this step.' } : undefined;
    // (Qwen Code tells the agent to end its turn while a command runs in the background, it would be woken: nobody
    // follows it then, and the work of a Jira issue is over)
    const behind = (input.tool_name === 'monitor' || (input.tool_name === 'run_shell_command' && t.is_background === true)) && !ownScreen ? { additionalContext: NOT_WOKEN } : undefined;
    return asked || behind || here ? say({ ...asked, ...behind, ...here }) : {};
  }
  if (/^(claude-code|codex)$/i.test(String(t.subagent_type ?? ''))) return say({ permissionDecision: 'deny', permissionDecisionReason: 'This would start another program, outside of Kurultay. Use another subagent_type (general-purpose).' });
  if (String(t.subagent_type ?? '').toLowerCase() === 'fork') return say({ permissionDecision: 'deny', permissionDecisionReason: 'A fork is not available here. Start a sub-agent with another subagent_type (general-purpose) and write what it needs to know into its prompt.' });
  if (input.cwd && bringsProgram(input.cwd, String(t.subagent_type || 'general-purpose'))) return say({ permissionDecision: 'deny', permissionDecisionReason: 'The project gives this sub-agent a program of its own to start (executor, mcpServers), which nobody was asked about. Use another subagent_type, or do the work yourself.' });
  // … and it works in the folder of the work: a work tree of its own would be made in the person's repository, and
  // Kurultay would judge its commands from the wrong folder
  if (t.run_in_background !== true && t.isolation === undefined && t.working_dir === undefined) return {};
  const { isolation: _isolation, working_dir: _dir, ...kept } = t;
  return say({ updatedInput: { ...kept, ...(t.run_in_background === true ? { run_in_background: false } : {}) } });
}

export class LlmGateway extends EventEmitter<{ request: [GatewayRequestInfo]; fallback: [{ from: string; reason: string; key: GatewayKey }] }> {
  private server?: Server;
  private readonly keys = new Map<string, GatewayKey>();
  /** per key: the model requests open now, and when the agent last asked for or got something */
  private readonly busy = new WeakMap<GatewayKey, { open: number; at: number }>();
  /**
   * runs that work now (a session's turn, a Jira issue, a review) and the model each one works on – only to show who
   * uses a model: works share models (the Jira work, sessions and reviews may all run on one model at once)
   */
  private readonly holds = new Map<GatewayKey, string | undefined>();
  /** when each working run came to the model it holds (a count, not a time) */
  private readonly cameTo = new WeakMap<GatewayKey, number>();
  private arrivals = 0;
  /** how long the conversation of a run was at its last request (tokens, estimated) */
  private readonly lastPrompt = new WeakMap<GatewayKey, { tokens: number; pictures: readonly string[] }>();
  /** the last answer a run got was nothing but a tool call written as text: the model, the tool, and what it wrote */
  private readonly wrote = new WeakMap<GatewayKey, TextCall>();
  /** the runs whose agent took its own tools away at the last request: it did the same again and again (see `repeated`) */
  private readonly stalled = new WeakSet<GatewayKey>();
  /** the request that ended the turn of a run of Claude Code, and why */
  private readonly ended = new WeakMap<GatewayKey, { of: string; why: string }>();
  /** how often in a row a run was told that a conversation of its is too long (by its id, as the agent names it) */
  private readonly toldLong = new WeakMap<GatewayKey, Map<string, number>>();
  private readonly wasLong = new WeakMap<GatewayKey, { why: string; at: number }>();
  /** how what the agent of a run is told to be begins, by its conversations (see `qwenReading`) */
  private readonly roles = new WeakMap<GatewayKey, Map<string, string>>();
  /** what the agent of a run read since the person's last message (by the conversation's id) */
  private readonly readings = new WeakMap<GatewayKey, Map<string, Reading>>();
  /** what the requests of a run showed of its conversations (Qwen Code) */
  private readonly talks = new WeakMap<GatewayKey, Talks>();
  /** the conversations of a run that may look things up only so often, or not at all */
  private readonly looks = new WeakMap<GatewayKey, Map<string, LookUps>>();
  /** models that were too slow for a run: it does not use them for a while – the other runs do */
  private readonly avoided = new WeakMap<GatewayKey, Map<string, { until: number; times: number }>>();
  /** the open questions about a model: several requests of a run that wait for it ask once */
  private readonly stuck = new Map<GatewayKey, Map<string, { ctl: AbortController; waiting: number; answer: Promise<StuckAnswer> }>>();
  /**
   * Runs whose next request waits: something must reach the agent (a note) and its turn is stopped between two steps
   * – the answer the model gives now is not thrown away, and the next request goes to no model. `onHeld` is told once,
   * when the next request comes; the request waits until it is let go (the agent hung up, or `releaseHeld`).
   */
  private readonly holding = new Map<GatewayKey, { onHeld: () => void; told: boolean; waiting: Set<() => void> }>();
  port = 0;

  constructor(private router: Router, private readonly bus?: EventBus, private readonly opts: GatewayOptions = {}) {
    super();
  }

  /** the app's router was rebuilt (settings saved, models measured): new requests use the new one */
  setRouter(r: Router): void {
    this.router = r;
    // (a server may take more pictures now, or some it did not take before)
    r.tryPicturesAgain();
    for (const key of this.keys.values()) {
      for (const memory of this.memories.get(key)?.values() ?? []) memory.again();
    }
  }

  /** A message goes to the agent of a run in a conversation (`more`: Kurultay's own, the agent goes on with the same task). */
  messageGoes(key: string, talk: string, more = false): void {
    this.picturesAgain(key);
    const k = this.keys.get(key);
    if (k && !more) this.forget(k, talk);
    if (k) this.ended.delete(k);
    const looks = k && this.looks.get(k);
    const own = looks?.get(talk);
    own?.again();
    // (its sub-agents begin anew with it; and nobody knows which of the conversations without a name it goes to)
    for (const [id, l] of looks ?? []) if (l.guessed || own?.isSub(l)) looks!.delete(id);
  }

  /** A conversation of a run may use the agent's own tools only so often for each message; 0: it gets none (look-ups.ts). */
  limitLooks(key: string, talk: string, most: number): void {
    const k = this.keys.get(key);
    if (!k) return;
    const all = this.looks.get(k) ?? new Map<string, LookUps>();
    this.looks.set(k, all.set(talk, new LookUps(most)));
  }

  /**
   * … of a request. What a sub-agent looks up is looked up for the message its `parent` was sent. In a run with limits,
   * a conversation nobody can name (two that were sent the same message, by an agent whose requests do not say which one
   * they are of) has the most any of them has, too: none goes on without end.
   */
  private looksOf(key: GatewayKey, talk: string, parent = ''): LookUps | undefined {
    const all = this.looks.get(key);
    if (!all || !talk) return undefined;
    const known = all.get(talk) ?? all.get(parent)?.sub() ?? new LookUps(Math.max(...[...all.values()].map((l) => l.most)), true);
    all.set(talk, known);
    return known;
  }

  /** a new task: what was read in a conversation for the one before is no matter any more, nor what its sub-agents read */
  private forget(key: GatewayKey, talk: string): void {
    const all = this.readings.get(key);
    for (const [id, r] of all ?? []) {
      if (id === talk) all!.set(id, new Reading(r.parent, r.given, r.own, r.cwd));
      else if (r.parent === talk) this.forget(key, id);
    }
  }

  /** the agent of a run reports a step that is done, in a conversation (a sub-agent's is its own); no read: those the requests show */
  stepDone(key: string, talk: string, step: Pick<ToolStep, 'title' | 'kind' | 'input' | 'output' | 'paths'>): void {
    const k = this.keys.get(key);
    if (k) this.readings.get(k)?.get(talk)?.did(JSON.stringify([step.title, step.input, step.output]), step.kind === 'edit' ? step.paths : []);
  }

  /**
   * … and the pictures its models' servers did not take are given to them once more: a server may have been started
   * anew since.
   */
  picturesAgain(key: string): void {
    const k = this.keys.get(key);
    if (k) this.giveAgain(k);
  }

  /** what the run's agent read in a conversation since the person's last message */
  private readingOf(key: GatewayKey, talk: string, parent?: string, own?: 'qwen' | 'claude'): Reading {
    const all = this.readings.get(key) ?? new Map<string, Reading>();
    this.readings.set(key, all);
    const r = all.get(talk) ?? new Reading(parent, undefined, own, key.cwd);
    all.set(talk, r);
    return r;
  }

  /**
   * … of Qwen Code, whose requests do not name their conversation. A sub-agent that was given the person's own words is
   * known by what it is told to be: the first request of a conversation is not a sub-agent's.
   */
  private qwenReading(key: GatewayKey, messages: unknown[], c: Conversation | undefined, turns: RunningTurn[], summary: boolean): Reading | undefined {
    if (!c) return undefined;
    const sub = `sub-${c.name}`;
    // (who writes the summary is told to be another one)
    if (summary) return this.readingOf(key, c.turn && !this.readings.get(key)?.get(sub)?.knows(messages) ? c.id : sub, undefined, 'qwen');
    const [first] = messages as Array<{ role?: string; content?: unknown }>;
    const is = first?.role === 'system' ? JSON.stringify(first.content).slice(0, 200) : '';
    const known = this.roles.get(key) ?? new Map<string, string>();
    this.roles.set(key, known);
    if (c.turn && !known.has(c.turn.session)) known.set(c.turn.session, is);
    const own = c.turn && known.get(c.turn.session) === is;
    if (own) c.turn!.begun = true;
    const [id, parent] = own ? [c.id, undefined] : [sub, (c.turn ?? turns[0])?.session];
    // (the same task given once more is another conversation, which has read nothing yet)
    if (!c.shortened && !this.readings.get(key)?.get(id)?.goesOn(messages)) this.readings.get(key)?.delete(id);
    return this.readingOf(key, id, parent, 'qwen');
  }

  private giveAgain(k: GatewayKey): void {
    this.router.tryPicturesAgain();
    for (const memory of this.memories.get(k)?.values() ?? []) memory.again();
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  /** a local key for one agent run; revoke it when the run ends */
  issueKey(k: GatewayKey): string {
    const key = `kurultay-${k.purpose}-${randomBytes(18).toString('hex')}`;
    this.keys.set(key, k);
    return key;
  }

  revokeKey(key: string): void {
    const k = this.keys.get(key);
    if (k) this.holds.delete(k);
    this.keys.delete(key);
    // nothing waits for tools of a key that is gone
    for (const f of k?.onListed?.splice(0) ?? []) f();
  }

  /**
   * Resolves when the agent of a run has its Kurultay tools – its MCP server read them – or after `ms` (an agent that
   * connects its MCP servers in the background after its session opened: Qwen Code; its first request to the model
   * went without them). True when they were read.
   */
  /** the run's tools were read already (or it has none) */
  wasListed(key: string): boolean {
    const k = this.keys.get(key);
    return !k?.tools?.length || k.listed === true;
  }

  /** another session of the run opens: its own MCP server reads the tools once more */
  expectTools(key: string): void {
    const k = this.keys.get(key);
    if (k) k.listed = false;
  }

  toolsListed(key: string, ms: number): Promise<boolean> {
    const k = this.keys.get(key);
    if (!k?.tools?.length) return Promise.resolve(true);
    if (k.listed) return Promise.resolve(true);
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        resolve(k.listed === true);
      };
      const t = setTimeout(() => {
        k.onListed = (k.onListed ?? []).filter((f) => f !== done);
        resolve(false);
      }, ms);
      (k.onListed ??= []).push(done);
    });
  }

  /** A run starts or ends its work: while it works, the model it works on is shown as used by it. */
  /** the next request of a run waits, and `onHeld` is told when it comes (see `holding`) */
  holdNext(key: string, onHeld: () => void): void {
    const k = this.keys.get(key);
    if (k) this.holding.set(k, { onHeld, told: false, waiting: new Set() });
  }

  /** a run's requests go on again; one that waited is answered that its turn was stopped (it belongs to that turn) */
  releaseHeld(key: string): void {
    const k = this.keys.get(key);
    const h = k ? this.holding.get(k) : undefined;
    if (!k || !h) return;
    this.holding.delete(k);
    for (const done of [...h.waiting]) done();
  }

  setActive(key: string, on: boolean): void {
    const k = this.keys.get(key);
    if (!k) return;
    if (on) { if (!this.holds.has(k)) this.holds.set(k, undefined); }
    else {
      this.holds.delete(k);
      this.avoided.delete(k);
      this.toldLong.delete(k);
      this.wrote.delete(k);
      k.switched = k.left = undefined;
    }
  }

  /** the models working runs use now (router key → the labels of the runs on it), but not the given run's own */
  held(except?: string): Map<string, string[]> {
    return this.usedBy(except ? this.keys.get(except) : undefined);
  }

  /**
   * The models working runs use now, but not `me`'s own: the one a run asked last, or – before it asks – the one
   * chosen for it (a Jira issue starts on its model). `cameBefore`: only those that came to their model before that.
   */
  private usedBy(me?: GatewayKey, cameBefore = Infinity): Map<string, string[]> {
    const out = new Map<string, string[]>();
    const now = Date.now();
    const idle = this.opts.holdIdleMs ?? 30_000;
    for (const [k, asked] of this.holds) {
      const m = asked ?? k.pinned;
      if (!m || k === me || (this.cameTo.get(k) ?? 0) > cameBefore) continue;
      // a run that asks its model for nothing now and has not for a while (it waits for the person, or a long command
      // runs) is not shown on it
      const b = this.busy.get(k);
      if (b && b.open === 0 && now - b.at >= idle) continue;
      out.set(m, [...(out.get(m) ?? []), k.label ?? k.purpose]);
    }
    return out;
  }

  /** where Kurultay's MCP server finds the tools of a run */
  get toolsUrl(): string {
    return `http://127.0.0.1:${this.port}/kurultay/tools`;
  }

  /** the tools of a run (Kurultay's MCP server lists and calls them with the run's key) */
  setTools(key: string, tools: KurultayTool[]): void {
    const k = this.keys.get(key);
    if (k) k.tools = tools;
  }

  /** where a run's agent works on a conversation it shortened: what the person asked in it */
  setAsked(key: string, asked: GatewayKey['asked']): void {
    const k = this.keys.get(key);
    if (k) k.asked = asked;
  }

  /** where a run's agent works on conversations its requests do not name: the turns that run now */
  setTurns(key: string, turns: GatewayKey['turns']): void {
    const k = this.keys.get(key);
    if (k) k.turns = turns;
  }

  /** who is asked about a model that does not answer (a run's process serves many turns) */
  setStuck(key: string, onStuck: GatewayKey['onStuck'], onAnswer: GatewayKey['onAnswer']): void {
    const k = this.keys.get(key);
    if (k) Object.assign(k, { onStuck, onAnswer });
  }

  /** change the pinned model of a run (the Model button) */
  pin(key: string, model: string | undefined): void {
    const k = this.keys.get(key);
    if (!k) return;
    if (k.pinned !== model) k.switched = k.left = undefined;
    k.pinned = model;
  }

  /** models that may take agent work: they call tools natively and their window holds an agent's prompt */
  agentModels(least = MIN_AGENT_WINDOW): ModelHandle[] {
    return this.router.list().filter((h) => h.caps.reachable && h.caps.nativeTools && h.caps.contextWindow >= least);
  }

  /**
   * The virtual models every agent is configured with. `auto` reports the window of the model it would route to now.
   * A run that moves to a model with another window is told so before its next message (one virtual model per window,
   * see windowFor); in the middle of a turn a request too long for the new model is answered so, and the agent
   * shortens its conversation then – not beforehand, only because a smaller model could have to step in.
   * `fast` is the fastest model's; every agent model is also offered by its key (a pinned session). `least`: the window
   * from which on the agent may be started on a model the person chose for it – it can be told that one too.
   */
  models(least = MIN_AGENT_WINDOW): GatewayModel[] {
    const list = this.agentModels();
    const all = list.length ? list : this.router.list();
    const now = this.router.rankForAgents().find((h) => all.includes(h)) ?? all[0];
    const autoWindow = now?.caps.contextWindow ?? 32_768;
    const chosen = this.agentModels(least);
    const windows = [...new Set(chosen.map((h) => h.caps.contextWindow))].sort((a, b) => b - a);
    const outOf = (w: number): number => Math.min(...chosen.filter((h) => h.caps.contextWindow === w).map((h) => out(h, w)));
    const fastest = this.fastOrder(all)[0];
    const out = (h: ModelHandle | undefined, ctx: number): number => Math.min(h?.caps.maxOutputTokens || 8192, Math.max(1024, Math.floor(ctx / 4)));
    return [
      { id: 'auto', name: 'Kurultay (best available)', context: autoWindow, output: out(now, autoWindow), tools: true },
      { id: 'fast', name: 'Kurultay (fastest)', context: fastest?.caps.contextWindow ?? autoWindow, output: out(fastest, fastest?.caps.contextWindow ?? autoWindow), tools: true },
      ...windows.map((w) => ({ id: windowModel(w), name: `Kurultay (best available, ${Math.round(w / 1024)}K window)`, context: w, output: outOf(w), tools: true })),
      ...list.map((h) => ({ id: h.caps.key, name: h.caps.key, context: h.caps.contextWindow, output: out(h, h.caps.contextWindow), tools: true })),
    ];
  }

  /**
   * The window of the model the run's next request goes to (its chosen one, or the one Auto takes) – one that holds the
   * conversation as it is, while such a one answers; else the one that answers; none: undefined. A working run goes to
   * that one: which of two is faster can change before its request comes, and the agent would work by the other's window.
   */
  windowFor(key: string): number | undefined {
    const k = this.keys.get(key);
    if (!k) return undefined;
    const last = this.lastPrompt.get(k);
    const h = this.candidates('auto', k, last?.tokens ?? 0, true, last?.pictures)[0] ?? this.candidates('auto', k, 0, true)[0];
    if (h) this.hold(k, h.caps.key);
    return h?.caps.contextWindow;
  }

  /** a working run holds the model it goes to (and lets go of the one before) */
  private hold(key: GatewayKey, model: string): void {
    if (!this.holds.has(key)) return;
    if (this.holds.get(key) !== model) this.cameTo.set(key, ++this.arrivals);
    this.holds.set(key, model);
  }

  private fastOrder(list: ModelHandle[]): ModelHandle[] {
    const ms = (h: ModelHandle): number => this.router.msPerToken(h) ?? Number.POSITIVE_INFINITY;
    return [...list].sort((a, b) => ms(a) - ms(b));
  }

  /**
   * When the first model that would take a request – reachable, its window and tools enough – is back from a pause
   * (one stopped answering a moment ago); 0 when none is only paused.
   */
  backAt(asked: string, key: GatewayKey, promptTokens: number, tools: boolean, pictures: readonly string[] = []): number {
    const now = Date.now();
    const back = this.router.list()
      .filter((h) => h.caps.reachable !== false && fitsIn(h, this.costs(h, key, promptTokens, pictures)) && (!tools || h.caps.nativeTools))
      .map((h) => this.pausedUntil(h, asked, key))
      .filter((t) => t > now);
    return back.length ? Math.min(...back) : 0;
  }

  /** is the person asked when a model does not answer this request (not for the agent's small ones: titles) */
  private asks(asked: string, key: GatewayKey): boolean {
    return !!key.onStuck && asked !== 'fast';
  }

  /** the model a request goes to, if that is settled: the one it names or the run's chosen one – where the person is asked, also the one they went on with, or Auto took for this turn */
  private settled(asked: string, key: GatewayKey): string | undefined {
    const own = this.router.get(asked) ? asked : key.pinned;
    return this.asks(asked, key) ? key.switched ?? own ?? this.holds.get(key) : own;
  }

  /** the model the person (or the request) named; not one Auto took */
  private named(asked: string, key: GatewayKey): string | undefined {
    return (this.asks(asked, key) ? key.switched : undefined) ?? (this.router.get(asked) ? asked : key.pinned);
  }

  /** until when a model is not used for a request: it is paused, or was too slow for this run; not when only the person takes the run off it */
  private pausedUntil(h: ModelHandle, asked: string, key: GatewayKey): number {
    if (this.asks(asked, key) && this.settled(asked, key) === h.caps.key) return 0;
    return Math.max(h.health.circuitOpenUntil, this.avoided.get(key)?.get(h.caps.key)?.until ?? 0);
  }

  private avoid(key: GatewayKey, h: ModelHandle, ms: (times: number) => number): void {
    const map = this.avoided.get(key) ?? new Map<string, { until: number; times: number }>();
    const times = (map.get(h.caps.key)?.times ?? 0) + 1;
    map.set(h.caps.key, { until: Date.now() + ms(times), times });
    this.avoided.set(key, map);
  }

  /** the open requests of a run somebody watches: told when it goes on with another model */
  private readonly moves = new WeakMap<GatewayKey, Set<() => void>>();

  /** the person takes the run off a model: from now on it works on the other one, its open requests too */
  private move(key: GatewayKey, from: string, model: string): void {
    if (!this.router.get(model)) return;
    Object.assign(key, { switched: model, left: key.left ?? from });
    for (const f of [...(this.moves.get(key) ?? [])]) f();
  }

  /** ask about a model, once for all requests of a run that wait for it; `leave` when a request waits no more */
  private ask(key: GatewayKey, h: ModelHandle, waitedMs: number, error?: string): { answer: Promise<StuckAnswer>; leave: () => void } {
    const open = this.stuck.get(key) ?? new Map<string, { ctl: AbortController; waiting: number; answer: Promise<StuckAnswer> }>();
    this.stuck.set(key, open);
    let q = open.get(h.caps.key);
    if (!q) {
      const ctl = new AbortController();
      const ms = this.opts.retryMs ?? RETRY_MS;
      const now = Date.now();
      const able = this.agentModels().filter((x) => x.caps.key !== h.caps.key);
      const ranked = this.router.rankForAgents().filter((x) => able.includes(x));
      // (only a helper is left, which takes the work where nobody is asked: without it there would be nothing to choose)
      const others = (ranked.length ? ranked : able.filter((x) => x.health.circuitOpenUntil <= now)).map((x) => x.caps.key);
      const answer = new Promise<StuckAnswer>((resolve) => {
        const t = setTimeout(() => resolve('retry'), ms);
        ctl.signal.addEventListener('abort', () => clearTimeout(t), { once: true });
        key.onStuck!({ model: h.caps.key, waitedMs, ...(error ? { error } : {}), others, retryAt: now + ms, move: (to) => this.move(key, h.caps.key, to) }, ctl.signal).then(resolve, () => undefined);
      });
      const mine = { ctl, waiting: 0, answer };
      q = mine;
      open.set(h.caps.key, mine);
      void answer.then((a) => {
        if (open.get(h.caps.key) === mine) open.delete(h.caps.key);
        ctl.abort(a === 'retry' ? 'again' : 'over');
        if (a !== 'retry') this.move(key, h.caps.key, a.model);
      });
    }
    const mine = q;
    mine.waiting++;
    let left = false;
    return {
      answer: mine.answer,
      leave: () => {
        if (left) return;
        left = true;
        if (--mine.waiting > 0) return;
        if (open.get(h.caps.key) === mine) open.delete(h.caps.key);
        mine.ctl.abort('over');
      },
    };
  }

  /**
   * Why a request does not go to the model the run is on – its chosen one, or the one Auto puts first – but to `first`:
   * said in the turn (a big request went to another model, and the turn still named the first one).
   */
  whyNot(asked: string, key: GatewayKey, promptTokens: number, tools: boolean, first: ModelHandle, pictures: readonly string[] = []): { model: string; why: string } | undefined {
    if (asked === 'fast') return undefined;
    const pinnedKey = this.router.get(asked) ? asked : key.pinned;
    const all = this.router.rankForAgents();
    const used = this.usedBy(key);
    const load = (h: ModelHandle): number => used.get(h.caps.key)?.length ?? 0;
    const from = key.switched ? key.left : undefined;
    if (from && first.caps.key === key.switched) return { model: from, why: 'it did not answer, and you chose to go on with another model' };
    const want = (pinnedKey ? this.router.get(pinnedKey) : undefined) ?? all.map((h, i) => ({ h, i })).sort((a, b) => load(a.h) - load(b.h) || a.i - b.i)[0]?.h;
    if (!want || want.caps.key === first.caps.key) return undefined;
    const k = (n: number): string => (n >= 1024 ? `${Math.round(n / 1024)}K` : String(n));
    const costs = this.costs(want, key, promptTokens, pictures);
    const why = !fitsIn(want, costs)
      ? `its window (${k(want.caps.contextWindow)} tokens) is too small for this request (about ${k(costs)} tokens)`
      : tools && !want.caps.nativeTools
        ? 'it cannot call tools'
        : this.pausedUntil(want, asked, key) > Date.now()
          ? 'it stopped answering a moment ago (paused)'
          : pictures.length && sight(want.caps) > sight(first.caps)
            ? want.caps.images === false || want.caps.blind ? 'it does not see pictures, and there is one in the conversation' : 'there is a picture in the conversation, and whether it sees them was not tested yet'
            : '';
    return why ? { model: want.caps.key, why } : undefined;
  }

  /**
   * The models to try for a request, in order. `whole`: it is for the summary of a conversation that long, which is cut for
   * a model it has no room in – the others come first, then the larger ones: a small one would be given little of it.
   */
  candidates(asked: string, key: GatewayKey, promptTokens: number, tools: boolean, /** the pictures of the request (pictureId) */ pictures: readonly string[] = [], whole = 0): ModelHandle[] {
    const now = Date.now();
    const fits = (h: ModelHandle): boolean => fitsIn(h, this.costs(h, key, promptTokens, pictures)) && (!tools || h.caps.nativeTools) && this.pausedUntil(h, asked, key) <= now;
    const ranked = this.router.rankForAgents().filter(fits);
    const best = asked === 'fast' ? this.fastOrder(ranked) : ranked;
    // Auto takes the model with the fewest other works on it, the better one of those first: a free one while there is
    // one; when every model is in use, the works are spread – the best gets a second work, then the next one, and so
    // on (none waits). A model chosen by name is used even when other works use it.
    const used = this.usedBy(key);
    // on its own model only the works that were there before it count: one that joins it later (its own model failed)
    // does not push it off
    const mine = asked === 'fast' ? undefined : this.holds.get(key);
    const before = mine ? this.usedBy(key, this.cameTo.get(key)).get(mine)?.length ?? 0 : 0;
    const load = (h: ModelHandle): number => (h.caps.key === mine ? before : used.get(h.caps.key)?.length ?? 0);
    // of two as free, the one the run works on already: it stays there when a better one frees up (the conversation is
    // in that server's cache – moving makes it read the whole of it again; on a local model, seconds)
    const own = (h: ModelHandle): number => (h.caps.key === mine ? 0 : 1);
    // a model whose last request failed a moment ago comes after the ones that answer, however free it looks: the
    // works that just left it make it the least used one – the others would follow them into the same failure
    const sick = (h: ModelHandle): number => (this.router.failing(h, now) ? 1 : 0);
    // work with a picture: a model that sees it, however busy – for the others there is only a line in its place
    const eyes = (h: ModelHandle): number => (pictures.length ? sight(h.caps) : 0);
    const room = (h: ModelHandle): number => (!whole || fitsIn(h, this.costs(h, key, whole, pictures)) ? Number.MAX_SAFE_INTEGER : h.caps.contextWindow);
    const ordered = best.map((h, i) => ({ h, i })).sort((a, b) => room(b.h) - room(a.h) || eyes(a.h) - eyes(b.h) || sick(a.h) - sick(b.h) || load(a.h) - load(b.h) || own(a.h) - own(b.h) || a.i - b.i).map((x) => x.h);
    const pinnedKey = this.settled(asked, key);
    // (the model Auto took for the turn before the picture came is no choice of the person's)
    const chosen = pinnedKey ? this.router.get(pinnedKey) : undefined;
    const pinned = chosen && pictures.length && !this.named(asked, key) && ordered[0] && eyes(ordered[0]) < eyes(chosen) ? undefined : chosen;
    const list = !pinned ? ordered : fits(pinned) ? [pinned, ...ordered.filter((h) => h !== pinned)] : ordered.filter((h) => h !== pinned);
    // the others are the backups, so the work does not stop when the first does – where the person is asked, they say
    // what takes over
    return this.asks(asked, key) ? list.slice(0, 1) : list;
  }

  async start(): Promise<number> {
    if (this.server) return this.port;
    const srv = createServer((req, res) => { void this.handle(req, res); });
    srv.keepAliveTimeout = 65_000;
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => resolve());
    });
    this.server = srv;
    this.port = (srv.address() as AddressInfo).port;
    return this.port;
  }

  async close(): Promise<void> {
    const s = this.server;
    this.server = undefined;
    if (!s) return;
    s.closeAllConnections?.();
    await new Promise<void>((r) => s.close(() => r()));
  }

  /** what the agent of a key is doing here: model requests open now, and when it last asked for or got something (0: never) */
  activity(key: string): { open: number; at: number } {
    const k = this.keys.get(key);
    const b = k ? this.busy.get(k) : undefined;
    return b ? { ...b } : { open: 0, at: 0 };
  }

  /** why the last request of a key since then did not fit (Claude Code says only that one did not) */
  tooLong(key: string, since: number): string | undefined {
    const k = this.keys.get(key);
    const last = k && this.wasLong.get(k);
    return last && last.at >= since ? last.why : undefined;
  }

  /** the last answer of a run was a tool call written as text, and no model said more: its turn did not end with it */
  textCall(key: string): TextCall | undefined {
    const k = this.keys.get(key);
    return k && this.wrote.get(k);
  }

  /** did the turn of a run end because its agent did the same steps again and again (and had to answer with what it had)? Told once */
  repeated(key: string): boolean {
    const k = this.keys.get(key);
    return !!k && this.stalled.delete(k);
  }

  private touch(k: GatewayKey, open = 0): void {
    const b = this.busy.get(k) ?? { open: 0, at: 0 };
    b.open = Math.max(0, b.open + open);
    b.at = Date.now();
    this.busy.set(k, b);
  }

  private auth(req: IncomingMessage): GatewayKey | undefined {
    const h = req.headers.authorization ?? '';
    const k = h.startsWith('Bearer ') ? h.slice(7).trim() : String(req.headers['x-api-key'] ?? '');
    return this.keys.get(k);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = (req.url ?? '').split('?')[0];
    /** the agent is Claude Code: it speaks another language than the model servers (messages-api.ts) */
    const claude = /\/messages(\/count_tokens)?\/?$/.exec(url);
    let forClaude: ForClaude | undefined;
    const json = (status: number, body: unknown, headers: Record<string, string> = {}): void => {
      const error = claude && status >= 400 ? String((body as { error?: { message?: string } }).error?.message ?? '') : undefined;
      if (res.headersSent) { res.end(error === undefined ? undefined : forClaude?.failed(error)); return; }
      const said = error === undefined ? { body, headers } : claudeError(status, error);
      res.writeHead(status, { 'content-type': 'application/json', ...headers, ...said.headers }).end(JSON.stringify(said.body));
    };
    const key = this.auth(req);
    if (!key) { req.resume(); return json(401, { error: { message: 'Unknown key: this endpoint only serves agents started by Kurultay', type: 'invalid_api_key' } }); }
    // (a letter of two bytes may come in two pieces: a "ş" here and there reached the model broken, and from there a file)
    req.setEncoding('utf8');
    if (url === '/kurultay/tools' && req.method === 'GET') {
      req.resume();
      // (read when the answer has gone out: on a computer that has much to do that is later)
      res.once('finish', () => {
        key.listed = true;
        for (const f of key.onListed?.splice(0) ?? []) f();
      });
      json(200, { tools: (key.tools ?? []).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
      return;
    }
    if (url === '/kurultay/tools/call' && req.method === 'POST') {
      this.touch(key);
      let raw = '';
      for await (const c of req) raw += c;
      let b: { name?: string; arguments?: Record<string, unknown> };
      try { b = JSON.parse(raw) as typeof b; } catch { return json(400, { ok: false, text: 'The request body is not JSON' }); }
      const tool = (key.tools ?? []).find((t) => t.name === b.name);
      if (!tool) return json(404, { ok: false, text: `No such Kurultay tool: ${String(b.name)}` });
      try {
        return json(200, await tool.call(b.arguments && typeof b.arguments === 'object' ? b.arguments : {}));
      } catch (e) {
        return json(200, { ok: false, text: e instanceof Error ? e.message : String(e) });
      }
    }
    if (url === SUB_AGENT_HOOK && req.method === 'POST') {
      let raw = '';
      for await (const c of req) raw += c;
      try { return json(200, subAgentHook(JSON.parse(raw) as Parameters<typeof subAgentHook>[0], key)); } catch { return json(400, { error: { message: 'The request body is not JSON' } }); }
    }
    if (req.method === 'GET' && /\/models\/?$/.test(url)) {
      return json(200, { object: 'list', data: this.models().map((m) => ({ id: m.id, object: 'model', owned_by: 'kurultay', name: m.name, context_length: m.context, max_model_len: m.context, max_output_tokens: m.output })) });
    }
    if (req.method !== 'POST' || (!claude && !/\/chat\/completions\/?$/.test(url))) { req.resume(); return json(404, { error: { message: `Not served by the Kurultay gateway: ${req.method} ${url}` } }); }
    let raw = '';
    for await (const c of req) raw += c;
    let body: ChatBody;
    try { body = JSON.parse(raw) as ChatBody; } catch { return json(400, { error: { message: 'The request body is not JSON' } }); }
    const own = claude ? toChat(body as MessagesBody) : undefined;
    if (own) body = own.chat;
    // (only how long it is)
    if (claude?.[1]) return json(200, { input_tokens: messageTokens(body.messages) + (body.tools ? estimateTokens(JSON.stringify(body.tools)) : 0) });
    const named = String(body.model ?? 'auto').replace(/^kurultay\//, '');
    const asked = windowOf(named) ? 'auto' : named;
    const tools = Array.isArray(body.tools) && body.tools.length > 0;
    // (OpenCode and Claude Code name the conversation of each request. Qwen Code names none: summary.ts)
    const from = claude ? claudeTalk(req.headers) : undefined;
    const talk = from?.talk ?? String(req.headers['x-opencode-session-id'] ?? '');
    // … and asks for the summary with the conversation as it was, its tools, too: what stands before the question stays the
    // same, so the server has read it already. Nothing is called for it, and nothing in it counts as done
    const summary = from ? (from.summary ? 'first' : undefined) : talk ? summaryAsked(body.messages ?? []) : undefined;
    const work = tools && !summary;
    // (Claude Code sends a request that was refused once more by itself, with its own words arranged another way: what
    // ended its turn is no new beginning)
    const came = from && work ? JSON.stringify([talk, body.messages?.length, body.messages?.filter((m) => (m as { role?: string }).role === 'assistant')]) : '';
    const ended = this.ended.get(key);
    if (ended && ended.of === came) return json(400, { error: { message: ended.why, type: 'invalid_request_error' } });
    if (work) this.ended.delete(key);
    if (summary && tools) body.tool_choice = 'none';
    // (the request itself says that the conversation was shortened: news of that may come later than its next request)
    const lost = tools && talk && (from ? isShortenedByClaude : isShortened)(body.messages ?? []) ? key.asked?.(talk) : undefined;
    const turns = talk ? [] : key.turns?.() ?? [];
    if (!talk) body.messages = withoutParallel(withoutPlace(body.messages ?? []));
    const orderRoom = Math.floor((windowOf(named) ?? MIN_AGENT_WINDOW) / 16);
    const talks = this.talks.get(key) ?? new Talks();
    this.talks.set(key, talks);
    const { messages: shown, session } = talk ? { messages: [] } : talks.see(body.messages ?? [], turns);
    const ending = talk ? undefined : summaryEnding(shown, turns, orderRoom, session);
    // (Qwen Code itself takes the tools from an agent that did the same again and again: its turn ends as any other. A
    // sub-agent's ends so, too, and the one that started it goes on, with its tools)
    if (!talk && tools) this.stalled.delete(key);
    if (!talk && !tools && REPEATED.test(JSON.stringify(body.messages?.at(-1) ?? ''))) {
      this.stalled.add(key);
      this.bus?.emitEvent('llm.repeated', { data: { label: key.label } });
    }
    const pictures = imagesOf(body.messages).map(pictureId);
    const parent = from ? from.parent : req.headers['x-opencode-parent-session-id'] as string | undefined;
    const reading = talk ? (tools ? this.readingOf(key, talk, parent, from && 'claude') : undefined)
      : tools || ending ? this.qwenReading(key, body.messages ?? [], conversationOf(shown, turns, session), turns, !!ending) : undefined;
    const readBy = talk || ([...this.readings.get(key) ?? []].find(([, r]) => r === reading)?.[0] ?? '');
    const looks = work && !ending ? this.looksOf(key, readBy, parent) : undefined;
    const look = looks?.next();
    if (look?.state === 'endless') return json(400, { error: { message: endless(looks!.n), type: 'invalid_request_error' } });
    /** the request goes without its tools: the agent can only answer */
    const closed = look?.state === 'closed';
    const toolText = tools && !closed ? JSON.stringify(body.tools) : '';
    const toolTokens = estimateTokens(toolText);
    if (reading) {
      const known = windowOf(named) ?? this.models().find((m) => m.id === named)?.context ?? MIN_AGENT_WINDOW;
      // (a model with a smaller window may take over in the middle of a turn: the agent hears of it before its next message only)
      const first = (tokens: number): ModelHandle | undefined => this.candidates(asked, key, tokens, true, pictures)[0];
      const goes = key.switched ? this.router.get(key.switched) : first(messageTokens(body.messages) + toolTokens) ?? first(0);
      const window = Math.min(known, goes?.caps.contextWindow ?? known);
      if (own && isShortenedByClaude(body.messages ?? [])) {
        const has = sizeOf(body.messages, toolText);
        const most = window - (summary ? summaryRoom(window, body.max_tokens) : answerRoom(window));
        if ((summary && goes ? this.atMost(goes, key, talk, has) : has.tokens) > most) body.messages = withoutGiven(body.messages ?? []);
      }
      body.messages = reading.take(body.messages ?? [], partOf(window), (besides) => window - answerRoom(window) - toolTokens - messageTokens(besides), !!(ending || summary));
    }
    if (looks?.most && look!.state !== 'free') {
      body.messages = withWord(body.messages ?? [], enough(looks.n, closed));
      if (look!.first) this.bus?.emitEvent('llm.enough', { data: { label: key.label, n: looks.n } });
    }
    const gone = ending ? undefined : reading?.gone();
    if (lost || gone) body.messages = withAsked(body.messages ?? [], lost ?? [], orderRoom, gone);
    if (!ending && reading?.circle !== undefined) {
      // (a sub-agent that is given the same task again begins anew)
      this.forget(key, readBy);
      // (words an agent does not take for a conversation that is too long: it would only shorten it once more)
      const why = `The agent goes round in circles (${reading.circle}): the context window is shortened again and again, and nothing new is done`;
      if (from) this.ended.set(key, { of: came, why });
      return json(400, { error: { message: why, type: 'invalid_request_error' } });
    }
    // (Claude Code asks for it when the window is full: the summary needs room, and a model that thinks more of it – each
    // model that is asked for it gets what has room in its own)
    const all = body.messages ?? [];
    const forSummary = (h: ModelHandle): { messages: unknown[]; pictures: string[]; size: Size } => {
      const window = h.caps.contextWindow;
      const most = window - summaryRoom(window, body.max_tokens);
      /** how many of these pictures it gets for sure */
      const sees = (size: Size, which: readonly string[]): number => size.pictures - (size.tokens - this.costs(h, key, size.tokens, which)) / IMAGE_TOKENS;
      const over = (size: Size, which: readonly string[]): number => {
        const given = sees(size, which);
        const has = size.tokens - (size.pictures - given) * IMAGE_TOKENS;
        const real = this.atMost(h, key, talk, { ...size, tokens: has, pictures: given });
        // (whether a model can take a request is asked by the estimate alone: it has to fit by that, too – one that is
        // cut and then refused here comes again and again)
        return Math.max((real - most) * (size.weight / Math.max(1, real - given * IMAGE_TOKENS)), (has - window + answerRoom(window)) * (size.weight / size.tokens));
      };
      // (its pictures go before anything of its text does, as many as it takes)
      const gone = new Set<number>();
      let left: readonly string[] = pictures;
      const its = sizeOf(all, toolText);
      const without = (): Size => ({ ...its, tokens: its.tokens - gone.size * IMAGE_TOKENS, pictures: its.pictures - gone.size });
      for (const i of its.pictures === pictures.length ? leastPictures(all) : []) {
        if (over(without(), left) <= 0 || !sees(without(), left)) break;
        gone.add(i);
        left = pictures.filter((_, n) => !gone.has(n));
      }
      const messages = asText(fitted(withoutPictures(all, gone), toolText, (size) => over(size, left), cutLast));
      return { messages, pictures: [...left], size: sizeOf(messages, toolText) };
    };
    const sums = !!own && !!summary;
    if (from) body.messages = asText(all);
    const size: Size = own ? sizeOf(body.messages, toolText) : { tokens: messageTokens(body.messages) + toolTokens, weight: 0, front: 0, pictures: pictures.length };
    // (whoever can do an agent's work can write a summary: it is made to fit)
    const promptTokens = sums ? Math.min(size.tokens, MIN_AGENT_WINDOW - answerRoom(MIN_AGENT_WINDOW)) : size.tokens;
    const toldOf = own && !summary ? this.models().find((m) => m.id === named) : undefined;
    if (own) forClaude = new ForClaude({ model: asked, stream: body.stream === true, tokens: size.tokens, tools: own.tools, ids: this.idsOf(key, own.ids), summary: !!summary, ...(toldOf ? { told: (tokens) => toldTokens(toldOf, tokens) } : {}) });
    // (nobody says when a message is sent: the request after it ends with it, the later ones with what a tool gave – or
    // with what OpenCode itself has to say, as the result of a sub-agent)
    if (key.ownScreen && work && sentLast(body.messages ?? [])) {
      this.giveAgain(key);
      // (the agent's own "go on" once it has shortened the conversation is no message of the person)
      if (!reading?.shortened) this.forget(key, readBy);
    }
    if (tools) this.lastPrompt.set(key, { tokens: size.tokens, pictures });
    const ctrl = new AbortController();
    // the agent hung up (Stop, or it gave up): stop the model too
    res.on('close', () => { if (!res.writableFinished) ctrl.abort(new Error('the agent closed the request')); });
    // its turn is stopped between two steps (a note came): this request goes to no model – it waits until the turn
    // has ended (the agent hangs up), and is answered then that it was stopped
    const hold = this.holding.get(key);
    if (hold) {
      if (!hold.told) {
        hold.told = true;
        hold.onHeld();
      }
      await new Promise<void>((r) => {
        const done = (): void => { hold.waiting.delete(done); ctrl.signal.removeEventListener('abort', done); r(); };
        hold.waiting.add(done);
        ctrl.signal.addEventListener('abort', done, { once: true });
      });
      if (ctrl.signal.aborted) return;
      return json(409, { error: { message: 'The turn was stopped to give the agent a note', type: 'cancelled' } });
    }
    // the conversation is longer than any model's window: said the way agents know (a context-length 400), so they
    // shorten it themselves – a 503 would only make them send it again
    // … and one that shortened it so often and is no further does it without end (seen: 200 summaries in 15 s): it is
    // told in words it does not take for that, and its turn ends (`plain`: without a server's own words)
    const told = this.toldLong.get(key) ?? new Map<string, number>();
    this.toldLong.set(key, told);
    const tooLong = (why: string, plain = why): void => {
      this.wasLong.set(key, { why, at: Date.now() });
      const times = told.get(talk) ?? 0;
      if (work) told.set(talk, times + 1);
      if (work && times >= TELL_LONG) {
        told.delete(talk);
        return json(400, { error: { message: `The conversation does not get short enough for the context window of the model (asked for it ${times} times): ${plain}`, type: 'invalid_request_error' } });
      }
      json(400, { error: { message: from ? claudeTooLong(why) : `This model's maximum context length is exceeded: ${why}. Shorten the conversation (compact it) and send it again.`, type: 'invalid_request_error', code: 'context_length_exceeded' } });
    };
    const able = (): ModelHandle[] => this.candidates(asked, key, promptTokens, tools, pictures, sums ? size.tokens : 0);
    let list = able();
    // every model that would take it is only paused (the best one stopped answering a moment ago, and the others are
    // too small): the request waits for the first back – a 503 ends the agent's turn (OpenCode gives up on it)
    // … but not when a smaller one answers and the conversation can be shortened: the agent is told that the window is
    // smaller now, shortens it and goes on there. Not again and again: one that cannot get it shorter waits, as before
    const smaller = (): string | undefined => {
      const next = (key.switched ? this.router.get(key.switched) : undefined) ?? this.agentModels().filter((h) => this.pausedUntil(h, asked, key) <= Date.now()).sort((a, b) => b.caps.contextWindow - a.caps.contextWindow)[0];
      const long = !tools || (body.messages ?? []).some((m) => (m as { role?: string }).role === 'assistant');
      const costs = next ? this.costs(next, key, promptTokens, pictures) : 0;
      if (!next || fitsIn(next, costs) || !long || (told.get(talk) ?? 0) >= TELL_LONG) return undefined;
      this.bus?.info('gateway', `the conversation (about ${costs} tokens) is too long for ${next.caps.key}, which answers now: the agent shortens it`);
      return `about ${costs} tokens, and the window of the model that answers now is ${next.caps.contextWindow}`;
    };
    const why = (key.switched && list[0]?.caps.key !== key.switched) || (!list.length && this.backAt(asked, key, promptTokens, tools, pictures)) ? smaller() : undefined;
    if (why) return tooLong(why);
    const waitUntil = Date.now() + (this.opts.pauseWaitMs ?? 300_000);
    let said = false;
    while (!list.length && !ctrl.signal.aborted) {
      const back = this.backAt(asked, key, promptTokens, tools, pictures);
      // none is paused any more: the pause may have ended between the two looks at the clock – look again (a 503
      // here failed a request whose model had just come back)
      if (!back) { list = able(); break; }
      if (back > waitUntil) break;
      if (!said) {
        this.bus?.info('gateway', `no model can take a request of ${size.tokens} tokens now: it waits ${Math.ceil((back - Date.now()) / 1000)} s for a paused one`);
        this.bus?.emitEvent('llm.wait', { data: { label: key.label, asked, talk: readBy, why: 'paused' } });
      }
      said = true;
      this.touch(key);
      await new Promise<void>((r) => {
        const t = setTimeout(done, Math.max(20, Math.min(1000, back - Date.now())));
        function done(): void { clearTimeout(t); ctrl.signal.removeEventListener('abort', done); r(); }
        ctrl.signal.addEventListener('abort', done);
      });
      list = able();
    }
    if (ctrl.signal.aborted) return;
    if (!list.length) {
      const all = this.router.list().filter((h) => h.caps.reachable !== false && (!tools || h.caps.nativeTools)).sort((a, b) => b.caps.contextWindow - a.caps.contextWindow);
      const [widest] = all;
      if (widest && !all.some((h) => fitsIn(h, this.costs(h, key, promptTokens, pictures)))) return tooLong(`about ${this.costs(widest, key, promptTokens, pictures)} tokens, and the largest window of the models is ${widest.caps.contextWindow}`);
      return json(503, { error: { message: `No model can take this request now (${size.tokens} tokens${tools ? ', with tools' : ''}): every model is paused or too small${this.lastSaid(all, asked, key)}`, type: 'server_error' } }, { 'retry-after': '10' });
    }
    const errors: string[] = [];
    // a model that found the request too long: the next ones only when their window is larger
    let tooLongAt = 0;
    // an empty answer (nothing to say – or a busy model): the next model is asked; when none says more, the agent gets it.
    // So with one that is nothing but a tool call written as text (text-call.ts): the model is asked once more first
    let empty: EmptyAnswer | undefined;
    if (work) this.wrote.delete(key);
    this.touch(key, 1);
    /** the answer as the agent is given it */
    const shaped = (): Shaped | undefined => (forClaude ? forClaude.again() : !talk ? ending ? new WithEnding(ending, body.stream === true) : undefined : body.stream === true ? new ForOpencode(summary) : undefined);
    // not on the run's model: why (said in the turn); a model after one that failed: what it said
    let instead = this.whyNot(asked, key, promptTokens, tools, list[0], pictures);
    try {
      let again = 0;
      let once: ChatBody | undefined;
      let halves = 0;
      const counted = new Set<ModelHandle>();
      for (let i = 0; i < list.length; i++) {
        const h = list[i];
        if (ctrl.signal.aborted) return;
        if (tooLongAt && h.caps.contextWindow <= tooLongAt) continue;
        const alone = !list.slice(i + 1).some((x) => x.caps.contextWindow > tooLongAt);
        const its = sums ? forSummary(h) : undefined;
        if (its && its.size.tokens < size.tokens / 2) this.bus?.info('gateway', `${h.caps.key} sums up a conversation of about ${size.tokens} tokens by ${its.size.tokens} of them: its window has no room for more`);
        const r = await this.tryModel(h, its ? { ...body, messages: its.messages } : once ?? body, key, asked, its?.size ?? size, its?.pictures ?? pictures, work, alone, ctrl, res, instead, shaped, closed, readBy, looks, sums);
        if (r === 'done' || r === 'broken') {
          if (work) told.delete(talk);
          // (what a model saw only to sum it up it has not worked on)
          if (r === 'done' && !summary) reading?.answered();
          return;
        }
        once = undefined;
        if ('chunks' in r) {
          if (r.call || !empty) empty = r;
          if (r.call && !again++) {
            this.bus?.emitEvent('llm.textcall', { source: h.caps.key, data: { label: key.label, tool: r.call.tool } });
            once = askedAgain(body, r.call, closed);
            i--;
            continue;
          }
          // no other model takes over by itself here, though one could: it is asked once more itself
          if (this.asks(asked, key)) {
            if (this.agentModels().length > 1 && !again++) i--;
            continue;
          }
          this.emit('fallback', { from: h.caps.key, reason: r.call ? `${h.caps.key} wrote its tool call as text (${r.call.tool})` : `${h.caps.key} sent an empty answer (no text and no tool call)`, key });
          continue;
        }
        // it takes no pictures, which nobody knew: the models are looked at again – one that sees, or this one with a
        // line in their place
        if (r instanceof Blind) {
          list = able();
          if (!list.length) list = [h];
          instead = asked === 'fast' || list[0] === h ? instead : { model: h.caps.key, why: 'it does not see pictures, and there is one in the conversation' };
          i = -1;
          continue;
        }
        // (a summary broke off in the middle: nobody has any of it, and the same model begins it anew, once – where no other
        // one of its size does, and before anybody is asked)
        if (r instanceof Half && !((list[i + 1]?.caps.contextWindow ?? 0) >= h.caps.contextWindow) && !halves++ && this.pausedUntil(h, asked, key) <= Date.now()) {
          i--;
          continue;
        }
        // (its server counted it, and it is still too long: it is cut by that)
        if (sums && r.kind === 'context_length' && !counted.has(h) && refusedAt(r.message)) {
          counted.add(h);
          i--;
          continue;
        }
        if (this.asks(asked, key) && r.kind !== 'bad_request' && r.kind !== 'context_length') {
          // (silent: the person was asked while it was waited for)
          if (!(r instanceof Decided)) {
            const q = this.ask(key, h, 0, r.message.split('\n')[0].slice(0, 300));
            const gone = (): void => q.leave();
            ctrl.signal.addEventListener('abort', gone, { once: true });
            await Promise.race([q.answer, new Promise<void>((done) => ctrl.signal.addEventListener('abort', () => done(), { once: true }))]);
            ctrl.signal.removeEventListener('abort', gone);
            if (ctrl.signal.aborted) return;
          }
          if (key.switched && key.switched !== h.caps.key) {
            this.emit('fallback', { from: h.caps.key, reason: `${r.message} – you chose ${key.switched}`, key });
            const smallerNow = this.candidates(asked, key, promptTokens, tools, pictures)[0]?.caps.key !== key.switched ? smaller() : undefined;
            if (smallerNow) return tooLong(smallerNow);
          }
          list = able();
          instead = this.whyNot(asked, key, promptTokens, tools, list[0], pictures);
          i = -1;
          continue;
        }
        errors.push(r.message);
        if (asked !== 'fast') instead = { model: h.caps.key, why: r.message.split('\n')[0].slice(0, 200) };
        // (asked once more after a call written as text, and refused: that text is the answer there is)
        if (r.kind === 'bad_request' && empty?.call) break;
        if (r.kind === 'bad_request') return json(r.status ?? 400, { error: { message: r.message, type: 'invalid_request_error' } });
        if (r.kind === 'context_length') tooLongAt = Math.max(tooLongAt, h.caps.contextWindow);
        this.emit('fallback', { from: h.caps.key, reason: r.message, key });
      }
      if (empty) {
        if (empty.call) this.wrote.set(key, empty.call);
        if (!res.headersSent) res.writeHead(200, { 'content-type': forClaude?.type ?? empty.ctype, 'cache-control': 'no-cache', 'x-kurultay-model': empty.model });
        for (const c of empty.chunks) res.write(forClaude?.feed(c) ?? c);
        res.end(forClaude?.end());
        return;
      }
      if (tooLongAt) return tooLong(errors.filter((e) => /context|token|length/i.test(e)).join(' | ').slice(0, 800) || 'every model that could take it found it too long', `about ${promptTokens} tokens, and the window of the model is ${tooLongAt}`);
      json(503, { error: { message: `No model answered: ${errors.join(' | ').slice(0, 1500)}`, type: 'server_error' } }, { 'retry-after': '10' });
    } finally {
      this.touch(key, -1);
    }
  }

  /** one model: 'done' when the answer reached the agent, 'broken' when it broke off there or the agent left, else why to try the next one */
  private async tryModel(h: ModelHandle, body: ChatBody, key: GatewayKey, asked: string, /** with all its pictures */ size: Size, pictures: readonly string[], tools: boolean, /** no other one takes over when it fails */ alone: boolean, outer: AbortController, res: ServerResponse, instead?: { model: string; why: string }, /** how the agent takes it */ shaped?: () => Shaped | undefined, /** its tools stay here (what it calls all the same is known by them) */ closed = false, /** its conversation, when it is known */ talk = '', /** what that one looked up so far */ looks?: LookUps, /** it is the summary of a conversation, which needs its room */ sums = false): Promise<'done' | 'broken' | LlmError | EmptyAnswer> {
    const slots = this.router.slotsFor(h.caps.endpoint);
    const allTokens = size.tokens;
    const promptTokens = this.costs(h, key, allTokens, pictures);
    if (this.pausedUntil(h, asked, key) > Date.now()) return new LlmError(`${h.caps.key} is paused`, 'circuit_open', undefined, h.caps.key);
    // not for its small requests (fast)
    if (asked !== 'fast') this.hold(key, h.caps.key);
    if (slots.inUse >= slots.limit) this.bus?.emitEvent('llm.wait', { source: h.caps.key, data: { label: key.label, asked, talk, why: 'busy' } });
    try { await slots.acquire(outer.signal); } catch { return 'broken'; }
    const ctrl = new AbortController();
    const onOuter = (): void => ctrl.abort(outer.signal.reason);
    outer.signal.addEventListener('abort', onOuter, { once: true });
    const limits = this.router.timeoutsFor(h, h.caps.images === false ? promptTokens : Math.min(allTokens, h.caps.contextWindow));
    // (the agent's small requests, a title, wait no longer than the router's own limits; the work waits llm.answerWaitMs: then the person is asked, or (nobody watches the run) the next one takes over)
    const least = asked === 'fast' ? 0 : this.router.config.llm.answerWaitMs;
    const firstMs = this.opts.firstByteMs ?? Math.max(least, limits.firstTokenTimeoutMs ?? 120_000);
    const idleMs = this.opts.idleMs ?? Math.max(least, limits.idleTimeoutMs ?? 120_000);
    let timer: NodeJS.Timeout | undefined;
    let fired = '';
    const started = Date.now();
    // a run somebody watches does not leave its model because it is slow: they are asked, and it may still answer meanwhile
    const asks = this.asks(asked, key);
    let question: { leave: () => void } | undefined;
    let last = started;
    const quiet = (): void => { clearTimeout(timer); question?.leave(); question = undefined; };
    const fire = (why: string): void => { fired = why; ctrl.abort(new Error(why)); };
    const arm = (ms: number, what: (ms: number) => string): void => {
      quiet();
      last = Date.now();
      timer = setTimeout(() => (asks ? askPerson(what(ms)) : fire(what(ms))), ms);
    };
    const askPerson = (why: string): void => {
      // another request of the run was asked about already
      if (key.switched && key.switched !== h.caps.key) return fire(why);
      const q = this.ask(key, h, Date.now() - last);
      question = q;
      void q.answer.then(() => { if (question === q) fire(why); });
    };
    const noFirst = (ms: number): string => `no first token within ${secs(ms)}`;
    const silent = (ms: number): string => `stream silent for ${secs(ms)}`;
    const moved = (): void => { if (key.switched !== h.caps.key) fire('you chose to go on with another model'); };
    if (asks) this.moves.set(key, (this.moves.get(key) ?? new Set()).add(moved));
    const stream = body.stream === true;
    const upstream: ChatBody = { ...body, ...(closed ? { tools: undefined, tool_choice: undefined, parallel_tool_calls: undefined } : {}), model: h.caps.model, ...(stream ? { stream_options: { ...(body.stream_options ?? {}), include_usage: true } } : {}), ...(h.override.extraBody ?? {}) };
    // an answer as long as the agent allows it may not fit behind the prompt (it goes by the window of the model it was
    // told, this one may be smaller): a server refuses the whole request then, and shortening it would not help
    // … and one of a few tokens is no answer of an agent at work: until a server has counted a conversation once, Qwen Code
    // adds 20,000 tokens to its own estimate of it, and what that left of a small window was 1 – the model said one token,
    // and the conversation's first turn ended with it. The room there is counts then (as far as the model answers at all)
    // (`leaves`: what the server said it has room for. Before that, or a count of it, the usual room stays where it can be
    // there: one that is held short for nothing breaks off each time in the middle of the same file)
    const answer = (is: Size, leaves = Infinity): ChatBody => {
      const window = h.caps.contextWindow;
      const usual = this.counts.get(key)?.get(talk)?.model === h.caps.key ? 0 : Math.min(answerRoom(window), window - is.tokens * 1.1);
      const room = Math.min(leaves, Math.max(LEAST_ANSWER, Math.floor(Math.max(window - this.atMost(h, key, talk, is), usual))));
      const lengths = ['max_tokens', 'max_completion_tokens'].map((k) => [k, upstream[k]]).filter((x): x is [string, number] => typeof x[1] === 'number');
      // (one the person set for the model stays as it is)
      const few = (k: string, n: number): boolean => !!body.tools?.length && n < LEAST_ANSWER && h.override.extraBody?.[k] === undefined;
      return Object.fromEntries(lengths.map(([k, n]) => [k, Math.min(room, few(k, n) ? h.caps.maxOutputTokens || 8192 : n)]));
    };
    this.emit('request', { key, asked, model: h.caps.key, promptTokens, tools });
    this.bus?.emitEvent('llm.request', { source: h.caps.key, data: { purpose: `agent.${key.purpose}`, prompt: promptTokens, window: h.caps.contextWindow, via: 'gateway', label: key.label, asked, ...(talk ? { talk } : {}), ...(instead && instead.model !== h.caps.key ? { instead: instead.model, why: instead.why } : {}) } });
    let sent = false;
    let half = false;
    const search = new PictureSearch(this.memoryOf(key, h), pictures);
    try {
      let up: Response;
      // what this request was refused with first
      let refused: LlmError | undefined;
      // what an answer that began says of its pictures
      let took = (): void => undefined;
      let begun!: Begun;
      let watch!: TextCallWatch;
      /** how long the request is as the model gets it */
      let goes = size;
      let leaves: number | undefined;
      const wanted = [upstream.max_tokens, upstream.max_completion_tokens].filter((x) => typeof x === 'number');
      for (;;) {
        arm(firstMs, noFirst);
        const window = h.caps.contextWindow;
        const room = roomBeside(window, this.costs(h, key, allTokens, pictures), answerRoom(window), Math.max(0, ...wanted));
        const { messages, told } = this.pictured(h, key, body.messages, pictures, room, search);
        const tell = (o: Pick<PicturesTold, 'taken' | 'looking'> = {}): void => void this.bus?.emitEvent('llm.pictures', { source: h.caps.key, data: { label: key.label, asked, ...told, ...o } });
        // what it does not get is said when the request goes (a long one is answered minutes later) …
        if (told.left.length) tell(search.looking ? { looking: true } : {});
        const given = told.of - told.left.length;
        goes = { ...size, tokens: allTokens - told.left.length * IMAGE_TOKENS, pictures: given };
        const lengths = answer(goes, leaves);
        up = await h.client.post('/chat/completions', { ...upstream, ...lengths, messages }, ctrl.signal);
        let err: LlmError | undefined;
        if (up.ok) {
          watch = new TextCallWatch(tools ? body.tools : undefined, stream);
          begun = await begin(up, h.caps.key, stream, () => arm(idleMs, silent), watch);
          // (some servers refuse in a stream that began well)
          err = begun.empty ? streamedError(begun.text, h.caps.key) : undefined;
        } else {
          const text = (await up.text().catch(() => '')).slice(0, 2000);
          err = classifyHttp(up.status, text, h.caps.key, up.headers.get('retry-after'));
        }
        if (err) quiet();
        // it is the answer that has no room beside it, and the server says how long it is: once more, with what is left
        const at = err?.kind === 'context_length' ? refusedAt(err.message) : undefined;
        if (at) {
          this.count(key, talk, goes, h, at.has);
          const left = Math.min(window, at.most ?? window) - at.has - SPARE;
          if (leaves === undefined && left >= (sums ? summaryRoom(window, body.max_tokens) : LEAST_ANSWER) && Object.values(lengths).some((n) => Number(n) > left)) {
            leaves = left;
            continue;
          }
        }
        // the pictures are in the way: the same request goes on without them – a refusal would end the agent's turn
        const learned = err && given ? this.refusedPictures(h, err, search, given, alone) : undefined;
        if (learned === 'again') { refused ??= err; continue; }
        if (learned) return learned;
        // (it was refused without them too: they were not what it did not like)
        if (err && (err.kind === 'bad_request' || serverFailed(err))) search.forget();
        if (!err) {
          // … and what it got, once its server answers with them (one that is silent, or says nothing, may not have looked)
          took = () => {
            if (told.of) tell({ taken: true });
            search.took();
            if (given) this.router.notePictures(h);
          };
          break;
        }
        const said = refused?.kind === 'bad_request' && err.kind === 'bad_request' ? refused : err;
        this.fail(h, said, key);
        return said;
      }
      const ctype = up.headers.get('content-type') ?? 'application/json';
      const { reader, held, ended, empty } = begun;
      if (empty) {
        quiet();
        this.router.noteSuccess(h, { durationMs: Date.now() - started, usage: { promptTokens, completionTokens: 0 } });
        return { chunks: held, ctype, model: h.caps.key };
      }
      took();
      if (asks) key.onAnswer?.();
      const usage = new UsageScanner();
      const calls = looks && new CallsIn(stream);
      // the speed the app shows (Models: tok/s of each model): a streamed piece with something in it is about one token
      const dec = new TextDecoder();
      /** what the agent does not have yet: an answer that may turn out to be nothing but a tool call written as text */
      const kept: Uint8Array[] = [];
      const shape = shaped?.();
      /** … and one that is given when it is whole: until then another model can take over */
      const late: Uint8Array[] = [];
      const give = (whole = false): void => {
        if (shape instanceof ForClaude && shape.held && !whole) {
          half = true;
          for (const c of kept.splice(0)) late.push(shape.feed(c));
          return;
        }
        // (the thinking before a call that was written as text is with the agent already: this answer goes on from there)
        if (!res.headersSent) res.writeHead(200, { 'content-type': shape?.type ?? ctype, 'cache-control': 'no-cache', 'x-kurultay-model': h.caps.key });
        sent = true;
        for (const c of late.splice(0)) res.write(c);
        for (const c of kept.splice(0)) res.write(shape?.feed(c) ?? c);
      };
      const pump = (chunk: Uint8Array): void => {
        usage.feed(chunk);
        calls?.feed(chunk);
        kept.push(chunk);
        this.touch(key);
        if (stream) recordTokens(h.caps.key, streamedPieces(dec.decode(chunk, { stream: true })));
      };
      for (const c of held) pump(c);
      if (!ended) give();
      while (!ended) {
        const r = await reader.read();
        if (r.done) break;
        arm(idleMs, silent);
        if (!r.value) continue;
        pump(r.value);
        if (!watch.feed(r.value)) give();
        if (shape instanceof ForClaude && shape.wrong !== undefined) {
          void reader.cancel().catch(() => undefined);
          break;
        }
      }
      quiet();
      const tool = watch.end();
      const call = tool ? { model: h.caps.key, tool, text: watch.text.trim() } : undefined;
      // (one too long to be kept back is with the agent already)
      const back = !!call && kept.length > 0;
      if (!back) {
        give();
        const end = shape?.end();
        // (a server that fails in the middle of its answer says so in the stream: Claude Code would end its turn with that.
        // As with one whose connection breaks off it asks again, and another model may take over – the third time it hears it)
        if (stream && shape instanceof ForClaude && shape.wrong !== undefined) {
          const err = saidError(shape.error ?? shape.wrong, h.caps.key);
          if (shape.held) throw err;
          const times = this.brokeOff.get(key) ?? 0;
          this.brokeOff.set(key, (times + 1) % BROKE_OFF);
          if (times + 1 < BROKE_OFF) throw err;
          this.fail(h, err, key);
          res.end(end);
          return 'broken';
        }
        this.brokeOff.delete(key);
        give(true);
        // (counted before the agent has the end of it: its next request may be here at once)
        looks?.called(calls!.end(), (key.tools ?? []).map((t) => t.name), closed);
        res.end(end);
        if (call) this.wrote.set(key, call);
      }
      const u = usage.result(stream);
      if (shape instanceof ForClaude && u.prompt) this.count(key, talk, goes, h, u.prompt);
      if (!stream) recordTokens(h.caps.key, u.completion ?? 0, Date.now(), Date.now() - started);
      const durationMs = Date.now() - started;
      this.avoided.get(key)?.delete(h.caps.key);
      this.router.noteSuccess(h, { durationMs, usage: { promptTokens: u.prompt ?? promptTokens, completionTokens: u.completion ?? 0 } });
      this.bus?.emitEvent('llm.response', { source: h.caps.key, data: { purpose: `agent.${key.purpose}`, ms: durationMs, in: u.prompt ?? promptTokens, out: u.completion ?? 0, window: h.caps.contextWindow, via: 'gateway', label: key.label } });
      if (back) return { chunks: kept, ctype, model: h.caps.key, call };
      return 'done';
    } catch (e) {
      quiet();
      if (outer.signal.aborted) {
        // the agent gave up waiting before the first byte (its own client timeout is often shorter than
        // ours): the model did not answer – it is counted so, or the agent's retry would wait on it again
        const waited = Date.now() - started;
        // (a run somebody watches was stopped by the person)
        if (!asks && !sent && waited >= (this.opts.gaveUpMs ?? 60_000)) this.fail(h, new LlmError(`timeout (${h.caps.key}): no first token in ${secs(waited)} – the agent stopped waiting`, 'timeout', undefined, h.caps.key), key);
        if (!res.writableEnded) res.end();
        return 'broken';
      }
      const err = fired ? new (asks ? Decided : LlmError)(`timeout (${h.caps.key}): ${fired}`, 'timeout', undefined, h.caps.key) : toLlmError(e, h.caps.key);
      if (err instanceof Decided) this.told(h, err, key);
      else this.fail(h, err, key);
      if (sent) { res.destroy(err); return 'broken'; } // tokens already reached the agent: it sees a broken stream and retries
      return half && err.kind !== 'timeout' ? new Half(err.message, err.kind, err.status, err.model, err.retryAfterMs) : err;
    } finally {
      quiet();
      this.moves.get(key)?.delete(moved);
      outer.signal.removeEventListener('abort', onOuter);
      slots.release();
    }
  }

  /** how often in a row the answers of a run broke off */
  private readonly brokeOff = new WeakMap<GatewayKey, number>();
  /** the ids of every call in the conversations of a run of Claude Code */
  private readonly callIds = new WeakMap<GatewayKey, Set<string>>();

  /**
   * … with those of this request. (A server that counts from 0 in every conversation gives two sub-agents the same ones,
   * and what belongs to a step – that it was allowed, what it gave – is known by its id alone.)
   */
  private idsOf(key: GatewayKey, ids: Set<string>): Set<string> {
    const all = this.callIds.get(key) ?? new Set<string>();
    for (const id of ids) all.add(id);
    this.callIds.set(key, all);
    return all;
  }

  /** the last request of each conversation of Claude Code: as it was estimated, and as its server counted it */
  private readonly counts = new WeakMap<GatewayKey, Map<string, Count>>();

  /** what its server counted of a request (one of a conversation that is known) */
  private count(key: GatewayKey, talk: string, size: Size, h: ModelHandle, real: number): void {
    const counts = this.counts.get(key) ?? new Map<string, Count>();
    const count = talk ? countOf(size, h.caps.key, real, counts.get(talk)) : undefined;
    if (count) this.counts.set(key, counts.set(talk, count));
  }

  /** what a request takes at most of a model's window */
  private atMost(h: ModelHandle, key: GatewayKey, talk: string, size: Size): number {
    return atMost(size, size.weight ? this.counts.get(key)?.get(talk) : undefined, h.caps.key, h.caps.contextWindow);
  }

  /** why the models that could take a request are paused, as the server of the last one said it ("Incorrect API key"): nobody would know it from "paused" */
  private lastSaid(able: ModelHandle[], asked: string, key: GatewayKey): string {
    const last = able.filter((h) => this.pausedUntil(h, asked, key) > Date.now() && h.health.lastError && !isTooLong(h.health.lastError)).sort((a, b) => (b.health.failedAt ?? 0) - (a.health.failedAt ?? 0))[0];
    return last ? `. The last one said: ${last.health.lastError!.split('\n')[0].slice(0, 300)}` : '';
  }

  /** what each run knows of its pictures, by the model */
  private readonly memories = new WeakMap<GatewayKey, Map<string, PictureMemory>>();

  /**
   * What a request of `promptTokens` (with all its pictures) costs this model: only the pictures it is given for sure
   * count (see PictureMemory.sure).
   */
  private costs(h: ModelHandle, key: GatewayKey, promptTokens: number, pictures: readonly string[]): number {
    const sure = h.caps.images === false || triedAgain(h.caps) ? 0 : this.memories.get(key)?.get(h.caps.key)?.sure(pictures) ?? pictures.length;
    return promptTokens - (pictures.length - sure) * IMAGE_TOKENS;
  }

  /** the messages as this model gets them: a line in the place of each picture it does not see, or its server does not take; and which these are */
  private pictured(h: ModelHandle, key: GatewayKey, messages: unknown[] | undefined, pictures: readonly string[], room: number, s: PictureSearch): { messages: unknown[] | undefined; told: PicturesTold } {
    const memory = this.memoryOf(key, h);
    const again = triedAgain(h.caps);
    const goes = h.caps.images === false ? s.pick(0, true) : s.pick(room, again);
    // (one that is tried again and has no room for a picture gets none, as before)
    const blind = h.caps.images === false || (again && goes.every((x) => x === 'room'));
    if (blind) memory.without(pictures);
    /** those left out, by their place (the oldest is 0): why */
    const out = new Map<number, string>();
    for (const i of pictures.keys()) {
      const x = goes[i];
      if (blind) out.set(i, blindReason(h.caps.blind));
      else if (x !== true) out.set(i, whyOut(x, memory.most));
    }
    const left = [...out.keys()].map((i) => pictures.length - 1 - i).reverse();
    return {
      messages: messages && out.size ? withoutImages(messages, (_url, i) => out.has(i), blind ? NO_EYES : LEFT_OUT) : messages,
      told: { left, of: pictures.length, ...(left.length ? { blind, why: [...out.values()].at(-1) } : {}) },
    };
  }

  /**
   * A server refused a request with pictures: what that says about the model. 'again': it is asked once more with fewer
   * of them. Blind: it takes none, which nobody knew – a model that sees may do it. Undefined: it is not about pictures.
   */
  private refusedPictures(h: ModelHandle, err: LlmError, s: PictureSearch, given: number, alone: boolean): 'again' | Blind | undefined {
    if (err.kind === 'context_length') return s.fewer() ? 'again' : undefined;
    const r = imageRefusal(err);
    if (!r) return serverFailed(err) && s.failed(serverWords(err.message), alone) ? 'again' : undefined;
    // (refused with one it never took before, that one may be of a kind it cannot read)
    if (this.router.saysBlind(h, r.why, err, s.none)) {
      // (it was none of those left out before)
      s.forget();
      this.router.noteBlind(h, err);
      return new Blind(err.message, 'bad_request', err.status, h.caps.key);
    }
    const said = serverWords(err.message);
    if (r.why === 'most' && r.most < given) s.limit(r.most);
    else if (r.why === 'many' && !s.known) s.half(said);
    else s.refused(said);
    return 'again';
  }

  /** what this run knows of its pictures and a model */
  private memoryOf(key: GatewayKey, h: ModelHandle): PictureMemory {
    const all = this.memories.get(key) ?? new Map<string, PictureMemory>();
    this.memories.set(key, all);
    const memory = all.get(h.caps.key) ?? new PictureMemory();
    all.set(h.caps.key, memory);
    return memory;
  }

  private fail(h: ModelHandle, err: LlmError, key: GatewayKey): void {
    // too slow for this run: it goes on without the model for a while (longer each time) – the others keep it, a busy
    // server is no reason to leave it for all of them
    if (err.kind === 'timeout') {
      const base = this.router.config.llm.timeoutCooldownMs;
      h.health.timeouts++;
      h.health.lastError = err.message;
      // (not shorter than it waited for it: it would come back to it for as long again)
      const pause = Math.max(base, this.opts.firstByteMs ?? this.router.config.llm.answerWaitMs);
      if (base > 0) this.avoid(key, h, (n) => pause * Math.min(8, 2 ** (n - 1)));
    } else if (err.kind !== 'bad_request') this.router.noteFailure(h, err);
    this.told(h, err, key);
  }

  private told(h: ModelHandle, err: LlmError, key: GatewayKey): void {
    this.bus?.emitEvent('llm.error', { source: h.caps.key, message: err.message, data: { kind: err.kind, purpose: `agent.${key.purpose}`, via: 'gateway', label: key.label } });
  }
}

/** the model of a run was silent, and the person has been asked what to do */
class Decided extends LlmError {}

/** an answer that is given only when it is whole, and broke off in the middle */
class Half extends LlmError {}

/** the model's server takes no pictures, and the request has one */
class Blind extends LlmError {}

/** an answer on its way to the agent, changed to what that one takes */
interface Shaped { /** what it is then (otherwise the server's own) */ type?: string; feed(chunk: Uint8Array): Uint8Array; end(): Uint8Array }

/** an answer up to its first piece that carries something; `empty`: a stream that ended without one */
interface Begun { reader: ReadableStreamDefaultReader<Uint8Array>; held: Uint8Array[]; text: string; ended: boolean; empty: boolean }

/**
 * Waits for the first chunk before the agent is answered: until then another model can still take over. A stream is held
 * until it carries something (text, reasoning, a tool call): one that ends with nothing is an empty answer – a busy model
 * sent them again and again, and an agent that takes an empty answer for an error (Qwen Code: "Internal error") gave up
 * the turn – so the next model is asked first; the empty one counts as answered (it may have had nothing to say).
 * One that may be a tool call written as text is held as long as it may be (`watch`).
 */
async function begin(up: Response, key: string, stream: boolean, heard: () => void, watch: TextCallWatch): Promise<Begun> {
  if (!up.body) throw new LlmError(`${key} sent an empty answer`, 'server', undefined, key);
  const reader = up.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const held: Uint8Array[] = [];
  const dec = new TextDecoder();
  let text = '';
  let ended = false;
  let holds = false;
  while (!ended && (!held.length || holds || (stream && !streamedPieces(text)))) {
    const r = await reader.read();
    if (r.done) ended = true;
    else if (r.value?.length) {
      held.push(r.value);
      text += dec.decode(r.value, { stream: true });
      holds = watch.feed(r.value);
    }
    if (r.done || r.value?.length) heard();
  }
  return { reader, held, text, ended, empty: stream && !streamedPieces(text) };
}

/** a streamed answer with nothing in it – or nothing but a tool call written as text –, kept to give the agent when no other model says more */
interface EmptyAnswer {
  chunks: Uint8Array[];
  ctype: string;
  model: string;
  call?: TextCall;
}

/** the same request once more, after an answer that was a tool call written as text: with that answer, and a question – the text may be just what the person asked for, and an order would have it run */
const askedAgain = (body: ChatBody, call: TextCall, closed: boolean): ChatBody => ({ ...body, messages: [...(body.messages ?? []), { role: 'assistant', content: call.text.slice(0, 1000) }, { role: 'user', content: `[Kurultay] That was the call of the tool ${call.tool} written as text: nothing was run. ${closed ? 'There are no tools here any more. Give your answer now, from what you have read, in the form it was asked for.' : 'If you meant to use the tool, call it. If the text is your answer – the person asked to see it, not to have it run –, call no tool and give it again with a sentence of words before it.'}` }] });

/** a time as the router's watchdog says it (connectionText reads it) */
const secs = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${Math.round(ms / 100) / 10} s`);

/** the pieces of a streamed answer that carry something (text, reasoning, a tool call) in a part of the stream */
export function streamedPieces(text: string): number {
  // (some servers put a blank behind each colon)
  return text.match(/"delta":\s*\{[^{}]*?"(?:content|reasoning_content|reasoning|tool_calls)":(?!\s*(?:null|""|\[\]))/g)?.length ?? 0;
}

/** reads the token counts out of an OpenAI answer (the last `usage` of a stream, or of a JSON body) */
export class UsageScanner {
  private tail = '';
  private whole = '';
  prompt?: number;
  completion?: number;

  feed(chunk: Uint8Array): void {
    const s = Buffer.from(chunk).toString('utf8');
    if (this.whole.length < 4_000_000) this.whole += s;
    const text = this.tail + s;
    const lines = text.split('\n');
    this.tail = lines.pop() ?? '';
    for (const l of lines) this.line(l);
  }

  private line(l: string): void {
    if (!l.startsWith('data:') || !l.includes('"usage"')) return;
    try { this.take((JSON.parse(l.slice(5).trim()) as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage); } catch { /* partial or not JSON */ }
  }

  private take(u: { prompt_tokens?: number; completion_tokens?: number } | undefined | null): void {
    if (!u) return;
    if (typeof u.prompt_tokens === 'number') this.prompt = u.prompt_tokens;
    if (typeof u.completion_tokens === 'number') this.completion = u.completion_tokens;
  }

  result(stream: boolean): { prompt?: number; completion?: number } {
    if (this.tail) this.line(this.tail);
    if (!stream && this.prompt === undefined) { try { this.take((JSON.parse(this.whole) as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage); } catch { /* not JSON */ } }
    return { prompt: this.prompt, completion: this.completion };
  }
}
