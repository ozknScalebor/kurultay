/**
 * AgentRuntime: one running ready-made agent (an ACP process) and its sessions.
 * Turns ACP notifications into a small set of agent events the desktop service and the CLI draw:
 * message text, thoughts, tool steps, plan/todo, usage, permission requests.
 */
import { EventEmitter } from 'node:events';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { tellAgain, tellAgent } from '../attachments/tell.js';
import { kurultayHome } from '../config.js';
import { packInfo, unpackedDir } from './pack.js';
import { AcpClient, AcpError, TREE_MS, contentText, killTree, type AcpFormReply, type AcpFormRequest, type AcpInitResult, type AcpMcpServerStdio, type AcpPermissionOutcome, type AcpPermissionReply, type AcpPermissionRequest, type AcpSessionInfo, type AcpStopReason, type AcpUpdate } from './acp.js';
import { agentEnv } from './fence.js';
import { abortable, sleep } from '../util/async.js';
import { isRunning, readySoon } from '../util/process-tree.js';
import { AGENTS, mayEndTalk, type AgentId, type AgentSpec, type LaunchContext } from './specs.js';
import { unattendedCommandRisk } from './command-guard.js';
import { onlyReads } from './read-command.js';
import type { AskQuestion } from './ask.js';
import { windowOf, type KurultayTool } from './gateway.js';
import type { Asked, RunningTurn } from './summary.js';
import { isTooLong } from '../llm/client.js';
import { tooLongText, saysNoReason } from './window.js';
import { childUpdate, formQuestions, opencodeStep, shortening } from './opencode-acp.js';
import { commandDirs, inOneOf, inProject, isInside, realPlace, searchPlaces } from './places.js';

/** what Qwen Code says of its conversation when it shortens it, in a message of its own beside the answer (a line of warning may follow) */
const SHORTENS = /^\s*IMPORTANT: This conversation [^\n]*\. A compressed context will be sent for future messages \(compressed from: [^\n]*(?:\n[^\n]*)?\s*$/;

/**
 * Lines of its own Qwen Code sends as if the agent had said them: that a command in the background has ended (twice: when
 * it ends, and when the model is told), and – when a conversation is resumed (since 0.36) – what was changed in it.
 */
const ENDED = 'background_task_completed';
const OWN_LINES = new Set<unknown>([ENDED, 'background_notification', 'chat_compression', 'model_change', 'reasoning_effort_change']);

export type ToolKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'think' | 'fetch' | 'other';

export interface ToolStep {
  id: string;
  /** the agent's own name of the tool, when it says it */
  tool?: string;
  title: string;
  kind: ToolKind;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  /** files the step touches, when the agent says so */
  paths: string[];
  input?: unknown;
  output?: string;
  /** file changes the agent reported with the step (ACP diff content) */
  diffs?: Array<{ path: string; oldText?: string | null; newText: string }>;
}

export type AgentEvent =
  | { type: 'text'; text: string }
  | { type: 'thought'; text: string }
  | { type: 'tool'; step: ToolStep }
  | { type: 'plan'; entries: Array<{ content: string; status: string }> }
  | { type: 'usage'; used?: number; size?: number }
  | { type: 'user'; text: string }
  /** the agent shortens the conversation: it became too long for the window of the model (the summary it writes for that is not told) */
  | { type: 'shortened' }
  /** the agent's program says something beside the work (a command in the background has ended); `warn`: something is not as the person set it up */
  | { type: 'note'; text: string; warn?: true }
  /** Kurultay refused a step without asking anyone (a run nobody watches), and why */
  | { type: 'refused'; step: ToolStep; why: string }
  | { type: 'other'; update: AcpUpdate };

/** a permission request as Kurultay shows it: the step and what the user may answer */
export interface PermissionAsk {
  sessionId: string;
  step: ToolStep;
  options: Array<{ id: string; label: string; kind: string }>;
  /** the agent's plan, when it asks to stop planning and start the changes (Qwen Code's exit_plan_mode) – the person decides that, not a permission rule */
  plan?: string;
  /** the agent's own questions to the person (Qwen Code's ask_user_question) – answered, not allowed */
  questions?: AskQuestion[];
}
/** 'allow' | 'always' | 'reject', or a specific option id – with the answers to the agent's questions (one per question, in order) */
export type PermissionAnswer = 'allow' | 'always' | 'reject' | { optionId: string; answers?: string[] };

export interface RuntimeOptions extends LaunchContext {
  agent: AgentId;
  /** tests: a spec of their own instead of the bundled agent's */
  spec?: AgentSpec;
  /** working folder of the agent process (each session names its own folder) */
  cwd: string;
  clientVersion: string;
  /** asks the user; default: reject. Not called for actions the policy already allows. */
  askPermission?: (ask: PermissionAsk) => Promise<PermissionAnswer>;
  /** folders the agent may read without asking (Kurultay's skills for the project) */
  readRoots?: string[];
  /**
   * Kurultay's own folders the agent may also write in without asking, as it may in the project:
   * the skills of the project and of every project (a skill the person asks for is written there)
   */
  writeRoots?: string[];
  /** a folder an unattended run may write in: edits inside it are allowed, anything else is refused without asking */
  unattendedRoot?: string;
  /** the window of the model the next request goes to: the agent is told when it is another one than before (see fitWindow) */
  window?: () => number | undefined;
  /** what the start waits for, when it takes longer (the agent takes over the conversations of its earlier version) */
  say?: (text: string) => void;
  /** a message goes to the agent (`more`: Kurultay's own, it goes on with the task of the one before) */
  onMessage?: (sessionId: string, more: boolean) => void;
  /** a step that is no read was done in a conversation (a sub-agent's is its own, not the session it works for) */
  onDone?: (conversation: string, step: ToolStep) => void;
  /** what the agent does at the gateway: model requests open now, and when it last asked for or got something */
  activity?: () => { open: number; at: number };
  /** why the last request since then did not fit, as the gateway told the agent (undefined: each did) */
  tooLong?: (since: number) => string | undefined;
  /** a turn in which nothing happens this long – no update, no model request, no step running, no question open – is stopped (default 10 min, 0: never) */
  stuckMs?: number;
  /** a step that runs (a command) without an end or any word of the agent this long is taken for hung (default 30 min) */
  commandMs?: number;
  /** how long the agent has to end a turn the person stopped before its process is ended (default STOP_MS; tests set it short) */
  stopMs?: number;
}

/** how long a turn may show no sign of work before Kurultay takes it for stuck */
export const STUCK_MS = 10 * 60_000;
/** how long a running step (a build, the tests) may go on with no word of the agent */
export const COMMAND_MS = 30 * 60_000;

/** how long an agent has to end a turn the person stopped: both take well under a second; one that hangs does not listen at all */
export const STOP_MS = 5000;
/** one that listens has done it by then: from here on Kurultay gets ready to end it */
const ANSWER_MS = 1000;

/** how long Kurultay's part in the agent is waited for once a conversation is open */
const PART_MS = 10_000;

/** how long the program that ran an agent's commands is waited for once the agent is gone (seen: 30 ms on Linux) */
const TERMINAL_MS = 1500;

/** the agent stopped doing anything in a turn: it was stopped and its process ended */
export class AgentStuckError extends Error {}

const KINDS: ToolKind[] = ['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'other'];

/** best-effort tool kind: ACP `kind`, else from the title (Goose reports writes as `other`) */
export function toolKind(u: Pick<AcpUpdate, 'kind' | 'title' | 'name'>): ToolKind {
  // (one that names its tool says what kind it is: a tool of an MCP server called "execute" is no command)
  if (u.kind && KINDS.includes(u.kind as ToolKind) && (u.kind !== 'other' || typeof u.name === 'string')) return u.kind as ToolKind;
  const t = (u.title ?? '').toLowerCase();
  if (/^(write|edit|apply_patch|patch|str_replace|create|writefile|text_editor)\b/.test(t)) return 'edit';
  if (/^(shell|bash|run_commands?|run_shell_command|execute|terminal)\b/.test(t)) return 'execute';
  if (/^(read|read_files?|view|cat)\b/.test(t)) return 'read';
  // looking around (Goose's tree and analyze, a directory listing): read-only, like a search
  if (/^(grep|glob|search|find|list|list_dir|ls|tree|analyze)\b/.test(t)) return 'search';
  return 'other';
}

export function stepPaths(u: AcpUpdate): string[] {
  const out = new Set<string>();
  for (const l of u.locations ?? []) if (l?.path) out.add(l.path);
  const content = Array.isArray(u.content) ? u.content : u.content ? [u.content] : [];
  for (const c of content) if (c?.type === 'diff' && typeof c.path === 'string') out.add(c.path);
  const raw = u.rawInput as Record<string, unknown> | undefined;
  if (raw && typeof raw === 'object') {
    // (one as the model wrote it is not told again beside the whole one)
    const named = out.size > 0;
    for (const k of ['filePath', 'file_path', 'path', 'absolute_path']) if (typeof raw[k] === 'string' && !(named && !isAbsolute(raw[k] as string))) out.add(raw[k] as string);
    // several files at once (Cline's read_files {files: [{path}]}, a list of paths)
    for (const k of ['files', 'paths', 'file_paths']) {
      const list = raw[k];
      if (Array.isArray(list)) for (const f of list) {
        const p = typeof f === 'string' ? f : f && typeof f === 'object' ? (f as Record<string, unknown>).path : undefined;
        if (typeof p === 'string' && p) out.add(p);
      }
    }
    // a patch names its files: "*** Update File: <path>" (apply_patch), "+++ b/<path>" (a unified diff)
    for (const k of ['input', 'patch', 'patchText', 'diff']) {
      const t = raw[k];
      if (typeof t !== 'string') continue;
      for (const m of t.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+?)\s*$/gm)) out.add(m[1]);
      for (const m of t.matchAll(/^\+\+\+ (?:b\/)?(.+?)\s*$/gm)) if (m[1] !== '/dev/null') out.add(m[1]);
    }
  }
  return [...out];
}

function stepDiffs(u: AcpUpdate): ToolStep['diffs'] {
  const content = Array.isArray(u.content) ? u.content : u.content ? [u.content] : [];
  const d: NonNullable<ToolStep['diffs']> = content.filter((c) => c?.type === 'diff' && typeof c.path === 'string' && typeof c.newText === 'string').map((c) => ({ path: c.path as string, oldText: (c.oldText as string | null | undefined) ?? null, newText: c.newText as string }));
  return d.length ? d : undefined;
}

/** the answers to a question, for one that comes without any (the person sees the questions, these only carry the answer) */
const ANSWER_OPTIONS: AcpPermissionRequest['options'] = [
  { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
  { optionId: 'reject', kind: 'reject_once', name: 'Reject' },
];

export class AgentRuntime extends EventEmitter<{ event: [sessionId: string, ev: AgentEvent]; files: [sessionId: string]; exit: [code: number | null]; stderr: [string] }> {
  readonly spec: AgentSpec;
  private client?: AcpClient;
  private steps = new Map<string, ToolStep>();
  private turnsRunning = new Set<string>();
  /** the person's answers to a sub-agent's questions, until its call takes them */
  private personAnswers = new Map<string, string[] | undefined>();
  /** sessions whose running turn was told to stop */
  private stopping = new Set<string>();
  /** sessions whose turn the person stopped: the clock that ends the agent's process when it does not end the turn itself */
  private stops = new Map<string, NodeJS.Timeout>();
  /** the process was ended or is being ended: it is not started any more */
  private readonly over = new AbortController();
  /** the sessions whose last message the agent itself has answered: one whose process ended before that may never have read it */
  readonly answered = new Set<string>();
  /** the agent did not end a stopped turn and its process was ended: the line for the log */
  forced?: string;
  /** … and that is over once everything it had started is gone, too */
  private ending?: Promise<void>;
  /** sessions whose turn now only reads (the person decides before anything changes): their steps as in a review */
  readonly readOnly = new Set<string>();
  /** the conversations that have no tools: they are not told to open a file (`limitLooks` in host.ts) */
  readonly withoutTools = new Set<string>();
  /** the virtual model (one per window) each session was told */
  private toldWindow = new Map<string, string>();
  /** the folder each session works in (permissions are judged against it) */
  private cwds = new Map<string, string>();
  /** per session: when the agent last told something, the steps it has running, the questions open */
  private lastAt = new Map<string, number>();
  private openSteps = new Map<string, Set<string>>();
  /** per open step: when the agent last told about it, and whether it ever ran (a step allowed but never started is not a long command) */
  private stepClock = new Map<string, { at: number; ran: boolean; title: string; kind: string }>();
  private asking = new Map<string, number>();
  /** per turn: the steps that were still open when one was refused (OpenCode ends the turn there, and them with it) */
  private readonly refusals = new Map<string, Set<string>>();
  /** what the person allowed: a step the agent asks about twice (its folder, then itself), and what they always allow, by session */
  private readonly allowed = new Set<string>();
  private readonly always = new Set<string>();
  /** what was asked in each conversation: the messages, with the person's own words in them */
  private readonly holds = new Map<string, Asked[]>();
  /** the turn each conversation is in, or was in last */
  private readonly now = new Map<string, RunningTurn>();
  init?: AcpInitResult;
  /** why the agent could not take over the conversations of its earlier version: one that is not found is still there */
  left?: string;
  /** the file in which Kurultay's part in the agent says that it is there, and in which process */
  private mark?: string;
  /** the programs that ran commands before it was started, another one's; and those since: its own, or of one started later */
  private others: number[] = [];
  private readonly terminals = new Set<number>();

  constructor(readonly opts: RuntimeOptions) {
    super();
    this.spec = opts.spec ?? AGENTS[opts.agent];
  }

  get alive(): boolean {
    return !!this.client?.alive;
  }

  /** start the agent process and run the ACP handshake */
  async start(): Promise<AcpInitResult> {
    this.over.signal.throwIfAborted();
    if (this.spec.ready && existsSync(resolve(this.opts.installDir, this.spec.bin()))) this.left = (await abortable(this.spec.ready({ home: this.opts.home, installDir: this.opts.installDir, ...(this.opts.say ? { say: this.opts.say } : {}) }), this.over.signal)).left;
    if (this.spec.part) this.mark = join(this.opts.home, 'run', `${process.pid}-${randomBytes(4).toString('hex')}`);
    if (this.mark) mkdirSync(dirname(this.mark), { recursive: true });
    this.others = this.spec.terminals?.(this.opts.home) ?? [];
    const launch = this.spec.prepare({ ...this.opts, ...(this.mark ? { mark: this.mark } : {}) });
    if (!existsSync(launch.command)) throw new Error(missingAgentText(this.spec.title, launch.command));
    // the machine's proxy settings are dropped (the fence's take their place); package managers an agent
    // may start on its own keep their caches in the agent's folder, not in the user's home
    const env: NodeJS.ProcessEnv = { ...agentEnv(process.env), npm_config_cache: join(this.opts.home, 'npm-cache'), BUN_INSTALL_CACHE_DIR: join(this.opts.home, 'bun-cache'), ...launch.env };
    const c = new AcpClient({ command: launch.command, args: launch.args, cwd: this.opts.cwd, env, capabilities: this.spec.capabilities });
    c.onPermission = (req, gone) => this.asked(req.sessionId, gone, { outcome: 'cancelled' }, () => this.onPermission(this.normal(req)));
    c.onForm = (req, gone) => this.asked(req.sessionId, gone, { action: 'decline' }, () => this.onForm(req));
    c.on('update', (sid, u) => this.onUpdate(sid, u));
    c.on('notification', (method, params) => {
      const u = childUpdate(method, params);
      if (u) this.onUpdate(u.own, u.update, u.child);
    });
    c.on('stderr', (d) => this.emit('stderr', d));
    c.on('exit', (code) => {
      void this.serverGone().catch(() => undefined);
      this.emit('exit', code);
    });
    c.start();
    this.client = c;
    this.init = await c.initialize(this.opts.clientVersion);
    return this.init;
  }

  /** a request with its step as Kurultay judges it */
  private normal(req: AcpPermissionRequest): AcpPermissionRequest {
    return this.spec.id === 'opencode' ? { ...req, toolCall: opencodeStep(req.toolCall, this.steps.get(req.toolCall.toolCallId ?? ''), true) } : req;
  }

  /** `answer` to what the agent asks; `none`: it took the question back (its turn was stopped) */
  private async asked<T>(sessionId: string, gone: AbortSignal, none: T, answer: () => Promise<T>): Promise<T> {
    // a question waiting for its answer: the turn is not stuck, however long the person takes
    this.asking.set(sessionId, (this.asking.get(sessionId) ?? 0) + 1);
    try {
      return await Promise.race([answer(), new Promise<T>((r) => gone.addEventListener('abort', () => r(none), { once: true }))]);
    } finally {
      this.asking.set(sessionId, (this.asking.get(sessionId) ?? 1) - 1);
      this.lastAt.set(sessionId, Date.now());
    }
  }

  /** the agent's questions, or a sub-agent's, as a form (OpenCode) */
  private async onForm(req: AcpFormRequest): Promise<AcpFormReply> {
    const { questions, reply } = formQuestions(req);
    if (!questions.length || !this.turnsRunning.has(req.sessionId)) return reply(undefined);
    return reply(await this.askPerson(req.sessionId, questions, { id: req.toolCallId ?? 'form', title: questions[0]!.question, kind: 'other', status: 'pending', paths: [] }));
  }

  /**
   * What the person asked in a conversation. Once the agent has shortened it, the summary stands for all but the last
   * steps, also for the message it works on. The model went on by the summary alone (seen: a request for "only a plan"
   * was carried out after it) – the gateway gives it the person's words again, where they are not there any more.
   */
  askedIn(sessionId: string): Asked[] | undefined {
    return this.holds.get(sessionId);
  }

  /** the turns that run now: the agent's requests to the model may not say which conversation they are of */
  running(): RunningTurn[] {
    return [...this.turnsRunning].map((session) => Object.assign(this.now.get(session)!, { asked: this.holds.get(session) ?? [] }));
  }

  private need(): AcpClient {
    if (!this.client?.alive) throw new Error(`${this.spec.title} is not running`);
    return this.client;
  }

  private mcp(servers: AcpMcpServerStdio[]): AcpMcpServerStdio[] {
    return this.spec.acpMcp ? servers : [];
  }

  async newSession(cwd: string, mcpServers: AcpMcpServerStdio[] = []): Promise<AcpSessionInfo> {
    this.listed = false;
    const s = await this.need().newSession(cwd, this.mcp(mcpServers));
    await this.partThere();
    this.cwds.set(s.sessionId, cwd);
    return s;
  }

  /**
   * Kurultay's part in the agent keeps what the agent starts inside the turn: without it a work looks done before it is.
   * It is loaded with the first conversation; one with a fault in it OpenCode leaves out without a word.
   */
  private async partThere(): Promise<void> {
    if (!this.mark) return;
    for (const t0 = Date.now(); !existsSync(this.mark); await sleep(25)) {
      if (Date.now() - t0 > PART_MS) throw new Error(`${this.spec.title} started without Kurultay's part in it (${join(this.opts.home, 'kurultay-plugin')}) – it cannot work safely like that. Its log is in ${join(this.opts.home, 'data')}.`);
    }
  }

  private noteTerminals(): void {
    for (const p of this.spec.terminals?.(this.opts.home) ?? []) if (!this.others.includes(p)) this.terminals.add(p);
  }

  /**
   * The server the agent works in ends a moment after it, and the program that ran its commands a moment after that:
   * until then they hold the folder, and its records. Looked for as soon as the agent is gone, whoever ended it: later
   * their numbers may be another program's.
   */
  private serverGone(): Promise<void> {
    if (this.mark && existsSync(this.mark)) this.gone ??= this.endServer(this.mark);
    return this.gone ?? Promise.resolve();
  }

  private gone?: Promise<void>;

  private async endServer(mark: string): Promise<void> {
    const pid = Number(readFileSync(mark, 'utf8'));
    const wait = async (runs: () => boolean, ms: number): Promise<void> => { for (const t0 = Date.now(); runs() && Date.now() - t0 < ms; ) await sleep(50); };
    const server = (): boolean => !!pid && isRunning(pid);
    this.noteTerminals();
    await wait(server, TREE_MS);
    if (server()) {
      killTree(pid, true);
      await wait(server, 2000);
    }
    // (one that stays is of another agent in the same home)
    await wait(() => [...this.terminals].some(isRunning), TERMINAL_MS);
    rmSync(mark, { force: true });
  }

  /** a session this process opened or resumed */
  has(sessionId: string): boolean {
    return this.cwds.has(sessionId);
  }

  get canLoad(): boolean {
    return !!this.init?.agentCapabilities?.loadSession;
  }

  /** the person's own messages in the conversation that is being resumed, the longest first */
  private readonly said = new Map<string, string[]>();

  /** resume an earlier agent session (its history is replayed as `user`/`text`/`tool` events). `said`: what the person wrote in it: the agent gives each message back with what Kurultay told beside it, the rules of the project */
  async loadSession(sessionId: string, cwd: string, mcpServers: AcpMcpServerStdio[] = [], said: string[] = []): Promise<void> {
    if (!this.canLoad) throw new Error(`${this.spec.title} cannot resume sessions`);
    if (await this.spec.behind?.({ home: this.opts.home, id: sessionId })) throw new Error(`it went on in an earlier version of ${this.spec.title} meanwhile, and this one does not know what was said there`);
    this.cwds.set(sessionId, cwd);
    this.said.set(sessionId, said.filter((x) => x.trim()).toSorted((a, b) => b.length - a.length));
    this.listed = false;
    try {
      await this.need().loadSession(sessionId, cwd, this.mcp(mcpServers));
      await this.partThere();
    } catch (e) {
      // not resumed: the next message must not take it for a session of this process
      this.cwds.delete(sessionId);
      throw e;
    } finally {
      this.said.delete(sessionId);
    }
  }

  /** the commands the agent says it has, and whether one is its own (not the project's): a message may begin with one ("/init") */
  private commands = new Map<string, boolean>();

  /** … which it says for each conversation, a moment after that is open */
  private listed = false;
  private async commandsSaid(): Promise<void> {
    for (let i = 0; !this.listed && i < 40; i++) await sleep(50);
    this.listed = true;
  }

  /** will this message end the agent's conversation, by the commands the agent said it has? (Whether it did, its answer tells: `endedTalk`) */
  async ends(message: string): Promise<boolean> {
    if (!mayEndTalk(this.spec, message)) return false;
    await this.commandsSaid();
    // (the other names of it, as "/new" for "/clear", are not in the list; it has none when the project has a command of its first one)
    const name = /^\/(\S+)/.exec(message)![1];
    return this.commands.get(name) ?? this.commands.get(this.spec.anew!.name) ?? true;
  }

  /** the folders of the files the person attached to what this agent was told: it reads them without asking */
  private readonly given = new Set<string>();
  /** the conversations that were told a file */
  private readonly withFiles = new Set<string>();

  /** the files these messages name may be read without asking: they were said before this process started, or to another agent */
  mayRead(messages: string[]): void {
    for (const m of messages) for (const r of tellAgent(m, { images: false }).roots) this.given.add(r);
  }

  /** was a file of the person in this conversation? */
  hadFiles(sessionId: string): boolean {
    return this.withFiles.has(sessionId);
  }

  /**
   * One turn; events arrive on 'event' while it runs. `signal`: the person's Stop – the turn ends as `cancelled` within
   * `stopMs`, whatever the agent does (see `stop`). The files the text names (attachments/store.ts) go with it. `onSent`: the message went out to the agent (a stop before that: never).
   * `words`: what the person asked with it, without what Kurultay tells beside it – not lost when the conversation is
   * shortened, nor what they asked before; `more`: the agent goes on with the same task (else that one is over).
   */
  async prompt(sessionId: string, message: string, signal?: AbortSignal, onSent?: () => void, words?: string, more = false): Promise<AcpStopReason> {
    // a command of OpenCode ("/init"): over ACP it calls one done as soon as it is sent, so Kurultay's part in it runs it
    // (agents/opencode)
    const [, command, rest] = (this.spec.id === 'opencode' && /^\s*\/(\S+)\s?([\s\S]*)$/.exec(message)) || [];
    if (command) await this.commandsSaid();
    if (signal?.aborted) return 'cancelled';
    this.opts.onMessage?.(sessionId, more && !words);
    if (command && command !== 'compact' && this.commands.has(command)) message = `[Kurultay] Run the command /${command} ${rest}`;
    const { text, images, roots } = tellAgent(message, { images: !!this.init?.agentCapabilities?.promptCapabilities?.image, window: this.opts.window?.(), reads: !this.withoutTools.has(sessionId) });
    for (const r of roots) this.given.add(r);
    if (roots.length && !this.withFiles.has(sessionId)) {
      this.withFiles.add(sessionId);
      this.emit('files', sessionId);
    }
    this.now.set(sessionId, { session: sessionId, sent: text, asked: [] });
    const onAbort = () => this.stop(sessionId);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await this.turn(sessionId, text, images, () => {
        // (to shorten the conversation by hand asks for nothing)
        if (words && command !== 'compact') this.hold(sessionId, { sent: text, words: tellAgain(words) }, !more);
        onSent?.();
      });
    } finally {
      signal?.removeEventListener('abort', onAbort);
      // (a command of the ended agent writes in the folder until it is gone: what the turn changed is looked at after that)
      await this.ending;
    }
  }

  /** `anew`: a message of its own – what was asked before it is over (nobody says it of those of a conversation that is resumed, before the next one) */
  private hold(sessionId: string, asked: Asked, anew = false): void {
    this.holds.set(sessionId, [...(this.holds.get(sessionId) ?? []).map((a) => (anew ? { ...a, over: true } : a)), asked]);
  }

  private async turn(sessionId: string, text: string, images: Parameters<AcpClient['prompt']>[2], onSent?: () => void): Promise<AcpStopReason> {
    const since = Date.now();
    this.turnsRunning.add(sessionId);
    const stuckMs = this.opts.stuckMs ?? STUCK_MS;
    let timer: NodeJS.Timeout | undefined;
    try {
      await this.fitWindow(sessionId);
      // stopped while the agent was told its window: it had no turn to stop then, and would work on this message
      if (this.stopping.has(sessionId)) return 'cancelled';
      this.lastAt.set(sessionId, Date.now());
      this.answered.delete(sessionId);
      this.refusals.delete(sessionId);
      const sent = this.need().prompt(sessionId, text, images);
      onSent?.();
      // (an error it answers with, too – not: its process ended)
      const answer = () => void this.answered.add(sessionId);
      sent.then(answer, (e: unknown) => e instanceof AcpError && e.code !== undefined && answer());
      // a stopped turn is a stopped one, whatever the agent says: OpenCode first ends the sub-agent, and the agent may
      // get a last request in before its own turn is stopped (it then said end_turn). And one that ended at a step that
      // was refused was not stopped by anybody (OpenCode says so)
      const turn = sent.then((r) => ({ ...r, stopReason: this.stopping.has(sessionId) ? 'cancelled' : r.stopReason === 'cancelled' && this.refusals.has(sessionId) ? 'end_turn' : r.stopReason }));
      if (!stuckMs) return (await turn).stopReason;
      turn.catch(() => undefined);
      // an agent can hang in a turn (its own step failed and it never went on): when it shows no sign of
      // work for a long while – nothing told, no model request open or made, no step running, no question
      // waiting for an answer – the turn ends with an error instead of waiting for ever
      const stuck = new Promise<never>((_, reject) => {
        const commandMs = this.opts.commandMs ?? COMMAND_MS;
        timer = setInterval(() => {
          if (this.asking.get(sessionId)) return;
          const gw = this.opts.activity?.();
          if (gw?.open) return;
          const now = Date.now();
          const open = this.openSteps.get(sessionId);
          if (open?.size) {
            // a step allowed (or announced) that never started, or a command that runs on and on with no word
            // of the agent (seen: a step OpenCode aborted and asked again, then never ran; a build that hung)
            for (const id of open) {
              const c = this.stepClock.get(id);
              if (!c) continue;
              const quiet = now - Math.max(c.at, this.lastAt.get(sessionId) ?? 0, gw?.at ?? 0);
              // only a command (or a tool of its own: a sub-task, an MCP tool) may run long; an edit, a read, a
              // search does not take minutes (seen: an OpenCode edit that never ended held W1 for 30 min)
              // a sub-agent's step (kind think) is as long as what the sub-agent runs
              const runs = (k: { ran: boolean; kind: string }): boolean => k.ran && (k.kind === 'execute' || k.kind === 'other');
              const long = runs(c) || (c.kind === 'think' && [...open].some((x) => { const k = this.stepClock.get(x); return !!k && runs(k); }));
              if (quiet < (long ? commandMs : stuckMs)) continue;
              const what = c.title.split('\n')[0].slice(0, 120);
              reject(new AgentStuckError(c.ran
                ? `${this.spec.title} waited ${spanText(quiet)} on a step that did not end (${what}) – no word of the agent, no model request – so Kurultay stopped it. Send the message again to go on.`
                : `${this.spec.title} did not start a step for ${spanText(quiet)} (${what}) – no model request, no question open – so Kurultay stopped it. Send the message again to go on.`));
              return;
            }
            return;
          }
          const quiet = now - Math.max(this.lastAt.get(sessionId) ?? 0, gw?.at ?? 0);
          if (quiet < stuckMs) return;
          reject(new AgentStuckError(`${this.spec.title} did nothing for ${spanText(quiet)} – no model request, no step running, no question open – so Kurultay stopped it. Send the message again to go on.`));
        }, Math.max(20, Math.min(30_000, Math.floor(stuckMs / 4))));
        timer.unref?.();
      });
      return (await Promise.race([turn, stuck])).stopReason;
    } catch (e) {
      // a hung agent may not hear the cancel either: its process ends (the next turn starts it again)
      if (e instanceof AgentStuckError) {
        this.cancel(sessionId);
        await this.close().catch(() => undefined);
      }
      // stopped by the person: how the agent ended it (an error, its process ended) does not matter
      if (this.stops.has(sessionId)) return 'cancelled';
      // what the agent and the model server tell each other about a request that is too long is not for the person
      const limit = stepLimit(e);
      if (limit !== undefined) throw new AcpError(`${this.spec.title} stopped at the limit of ${limit} steps for a message that is set for it (Settings › Agents › Agent Core, model.maxToolCallsPerTurn). Say that it should go on: the conversation is still there.`, (e as AcpError).code, (e as AcpError).data);
      if (isLoop(e)) throw new AcpError(`${this.spec.title} did the same step again and again without anything new, and stopped its turn. Say how it should go on: the conversation is still there.`, (e as AcpError).code, (e as AcpError).data);
      const failed = e instanceof AcpError ? (e.data as { errorName?: unknown } | undefined)?.errorName : undefined;
      // (OpenCode asked for it three times)
      if (failed === 'output-limit') return 'max_tokens';
      if (failed === 'empty-response') throw new AcpError('no answer came – the model sent an empty answer, also when it was asked again. Send the message again, or choose another model.', (e as AcpError).code, (e as AcpError).data);
      if (failed === 'compaction.failed') throw new AcpError(`The conversation became too long for the model's context window, and the model did not write the summary ${this.spec.title} needs to go on. Send the message again, or choose a model with a larger window.`, (e as AcpError).code, (e as AcpError).data);
      if (e instanceof AcpError && isTooLong(e.message)) {
        const why = saysNoReason(e.message) ? this.opts.tooLong?.(since) ?? e.message : e.message;
        throw new AcpError(tooLongText(this.spec.id, this.opts.permissions === 'read-only' ? 'review' : 'session', why, this.opts.window?.()), e.code, e.data);
      }
      throw e;
    } finally {
      clearInterval(timer);
      clearTimeout(this.stops.get(sessionId));
      this.stops.delete(sessionId);
      for (const k of this.allowed) if (k.startsWith(`${sessionId}:`)) this.allowed.delete(k);
      this.turnsRunning.delete(sessionId);
      this.stopping.delete(sessionId);
      for (const id of this.openSteps.get(sessionId) ?? []) this.stepClock.delete(id);
      this.openSteps.delete(sessionId);
    }
  }

  cancel(sessionId: string): void {
    if (this.turnsRunning.has(sessionId)) this.stopping.add(sessionId);
    this.client?.cancel(sessionId);
  }

  /**
   * The person's Stop: the agent is asked to end the turn. One that hangs does not even hear that (the person had to
   * close the app): after `stopMs` its process is ended, with the commands it runs. It is the process of this work alone,
   * and the conversation is on the disk: the next message starts the agent again and goes on with it.
   */
  stop(sessionId: string): void {
    this.cancel(sessionId);
    if (!this.turnsRunning.has(sessionId) || this.stops.has(sessionId)) return;
    const ms = this.opts.stopMs ?? STOP_MS;
    const early = Math.min(ANSWER_MS, ms / 2);
    this.stops.set(sessionId, setTimeout(() => {
      readySoon();
      this.stops.set(sessionId, setTimeout(() => {
        this.forced = `${this.spec.title} did not stop within ${spanText(ms)} – Kurultay ended its process; it starts again when it is needed`;
        this.ending = this.kill().catch(() => undefined);
      }, ms - early));
    }, early));
  }

  /** end the agent's process at once, with everything it started: it does not listen any more */
  async kill(): Promise<void> {
    this.over.abort(new Error(`${this.spec.title} was stopped while it started`));
    this.noteTerminals();
    await this.client?.kill();
    await this.serverGone();
    this.spec.stopHelpers?.(this.opts.home);
  }

  /**
   * The agent shortens its conversation by the window it was told: before a message it is told the one of the model that
   * answers now – the chosen model's, or the one Auto takes –, and again when that changes. Of the windows it was
   * started with the largest that is not larger; without one (the models changed since) it keeps what it has.
   */
  private async fitWindow(sessionId: string): Promise<void> {
    const w = this.opts.window?.();
    if (!w) return;
    const id = this.opts.models.map((m) => m.id).filter((m) => (windowOf(m) ?? Infinity) <= w).sort((a, b) => windowOf(b)! - windowOf(a)!)[0];
    if (!id || this.toldWindow.get(sessionId) === id) return;
    try {
      await this.setModel(sessionId, id);
      this.toldWindow.set(sessionId, id);
    } catch {
      /* it goes on with the window it has: a request that is too long is answered so, and it shortens then */
    }
  }

  /** pin the session to a gateway model (`auto`, `fast` or a model id) */
  async setModel(sessionId: string, modelId: string): Promise<void> {
    await this.need().setConfigOption(sessionId, 'model', this.spec.modelValue(modelId));
  }

  async close(): Promise<void> {
    this.over.abort(new Error(`${this.spec.title} was stopped while it started`));
    this.noteTerminals();
    await this.client?.close();
    await this.serverGone();
    this.spec.stopHelpers?.(this.opts.home);
  }

  private onUpdate(sid: string, said: AcpUpdate, /** a sub-agent's, when it is one */ conversation = sid): void {
    const u = this.spec.id === 'opencode' ? opencodeStep(said, this.steps.get(said.toolCallId ?? '')) : said;
    const emit = (ev: AgentEvent): boolean => this.emit('event', sid, ev);
    this.lastAt.set(sid, Date.now());
    switch (u.sessionUpdate) {
      // what a sub-agent says is for the agent that started it (its result), not a part of the answer
      // (nor is the summary of a conversation it shortens)
      case 'agent_message_chunk': { if (bySubAgent(u)) return; const t = contentText(u.content); const notice = (u._meta as { kurultayNotice?: unknown } | undefined)?.kurultayNotice; if (notice) { this.spec.noticed?.(notice); if (t) emit({ type: 'note', text: t, warn: true }); return; } if (SHORTENS.test(t)) { emit({ type: 'shortened' }); return; } const from = (u._meta as { source?: unknown } | undefined)?.source; if (t && (from === ENDED || !OWN_LINES.has(from))) emit({ type: from === ENDED ? 'note' : 'text', text: t }); return; }
      case 'agent_thought_chunk': { if (bySubAgent(u)) return; const t = contentText(u.content); if (t) emit({ type: 'thought', text: t }); return; }
      case 'user_message_chunk': {
        const t = contentText(u.content);
        // (in a conversation that is resumed its own lines stand as the person's, too)
        if (OWN_LINES.has((u._meta as { source?: unknown } | undefined)?.source)) return;
        // (a conversation that is resumed: what was asked before this process started – not what the agent told itself)
        if (t && !this.turnsRunning.has(sid) && !(u.content as { annotations?: object }).annotations) this.hold(sid, { sent: t, words: this.said.get(sid)?.find((x) => t === x || t.endsWith(`\n${x}`)) ?? t });
        if (t) emit({ type: 'user', text: t });
        return;
      }
      case 'tool_call':
      case 'tool_call_update': {
        const id = u.toolCallId ?? `t${this.steps.size}`;
        const prev = this.steps.get(id);
        const step: ToolStep = {
          id,
          ...(u.name ?? prev?.tool ? { tool: u.name ?? prev?.tool } : {}),
          title: u.title ?? prev?.title ?? 'tool',
          kind: u.kind || u.title ? toolKind({ kind: u.kind ?? prev?.kind, title: u.title ?? prev?.title, name: u.name ?? prev?.tool }) : prev?.kind ?? 'other',
          status: (u.status as ToolStep['status']) ?? prev?.status ?? 'pending',
          paths: [...new Set([...(prev?.paths ?? []), ...stepPaths(u)])],
          input: u.rawInput ?? prev?.input,
          output: u.content ? contentText(u.content) || prev?.output : prev?.output,
          diffs: stepDiffs(u) ?? prev?.diffs,
        };
        this.steps.set(id, step);
        // a step running (or about to): the agent is working even when nothing else happens for a while
        const open = this.openSteps.get(sid) ?? new Set<string>();
        if (step.status === 'completed' || step.status === 'failed') {
          open.delete(id);
          this.stepClock.delete(id);
          if (step.status === 'completed' && step.kind !== 'read') this.opts.onDone?.(conversation, step);
        } else {
          open.add(id);
          this.stepClock.set(id, { at: Date.now(), ran: step.status === 'in_progress' || !!this.stepClock.get(id)?.ran, title: step.title, kind: step.kind });
        }
        this.openSteps.set(sid, open);
        emit({ type: 'tool', step });
        return;
      }
      case 'plan': emit({ type: 'plan', entries: (u.entries ?? []).map((e) => ({ content: e.content, status: e.status })) }); return;
      // (the window is the model's: an agent may have been told another one – qwenWindow)
      case 'usage_update': emit({ type: 'usage', used: Number(u.used ?? NaN) || undefined, size: Number(u.size ?? NaN) ? windowOf(this.toldWindow.get(sid) ?? '') ?? Number(u.size) : undefined }); return;
      case 'available_commands_update': this.commands = new Map(((u.availableCommands as Array<{ name: string; _meta?: { source?: string } }> | undefined) ?? []).map((c) => [c.name, c._meta?.source === 'builtin-command'])); this.listed = true; emit({ type: 'other', update: u }); return;
      default: {
        // OpenCode or Claude Code shortens the conversation (one that is resumed: it did before)
        if (conversation === sid && shortening(u) === 'started' && this.turnsRunning.has(sid)) emit({ type: 'shortened' });
        else emit({ type: 'other', update: u });
      }
    }
  }

  /** the person's answers to an agent's questions; none: nobody to ask, or declined */
  private async askPerson(sessionId: string, questions: AskQuestion[], step: ToolStep): Promise<string[] | undefined> {
    if (!this.opts.askPermission || this.opts.unattendedRoot || this.readOnly.has(sessionId) || this.opts.permissions === 'read-only') return undefined;
    const answer = await this.opts.askPermission({ sessionId, step, options: ANSWER_OPTIONS.map((o) => ({ id: o.optionId, label: o.name, kind: o.kind })), questions });
    return typeof answer === 'object' && answer.answers ? this.answersFor(answer.answers) : undefined;
  }

  /** the answers as the agent gets them: a file in one is named with its place – a picture too, it opens it itself */
  private answersFor(answers: string[]): string[] {
    return answers.map((a) => {
      const { text, roots } = tellAgent(a, { images: false });
      for (const r of roots) this.given.add(r);
      return text;
    });
  }

  /**
   * The tool a sub-agent asks the person with, for an agent that gives its sub-agents none (Qwen Code takes its
   * ask_user_question away from them). The person is asked when the agent asks to allow the call – that waits as long
   * as the person takes, a tool call has a time limit – and the call then gets the answers.
   */
  askPersonTool(): KurultayTool {
    return {
      name: ASK_PERSON,
      description: 'Ask the person who gave the task, when you work as a sub-agent and need a decision or information only they have. They see your questions with the options and answer; their answers are the result. Do not use it to report progress.',
      inputSchema: {
        type: 'object',
        required: ['questions'],
        properties: {
          questions: {
            type: 'array', minItems: 1, maxItems: 4,
            items: {
              type: 'object', required: ['question', 'header', 'options'],
              properties: {
                question: { type: 'string', description: 'the whole question, in the language of the person' },
                header: { type: 'string', description: 'a very short label (1-3 words)' },
                options: { type: 'array', maxItems: 4, description: 'the answers to choose from (the person can also write their own)', items: { type: 'object', required: ['label', 'description'], properties: { label: { type: 'string' }, description: { type: 'string' } } } },
                multiSelect: { type: 'boolean', description: 'more than one option may be chosen' },
              },
            },
          },
        },
      },
      call: (args) => {
        const questions = asQuestions(args.questions);
        if (!questions) return { ok: false, text: 'questions: a list of 1 to 4 questions, each with question, header and options' };
        const key = JSON.stringify(questions);
        const answers = this.personAnswers.get(key);
        this.personAnswers.delete(key);
        return { ok: true, text: answers ? questions.map((q, i) => `${q.question}\n${answers[i] ?? ''}`).join('\n\n') : 'The person gave no answer. Go on with your own best judgement and say what you assumed.' };
      },
    };
  }

  /** the steps of the last turn the agent gave up because another one was refused: they did not run, or not to their end */
  givenUp(sessionId: string): string[] {
    return [...(this.refusals.get(sessionId) ?? [])].map((id) => this.steps.get(id)!).filter((s) => s.status === 'failed').map((s) => commandIn(s.input) ?? s.title);
  }

  private async onPermission(req: AcpPermissionRequest): Promise<AcpPermissionReply> {
    const reply = await this.decide(req);
    const refused = reply.outcome === 'cancelled' || req.options.find((o) => o.optionId === reply.optionId)?.kind.startsWith('reject');
    if (refused) this.refusals.set(req.sessionId, new Set([...(this.openSteps.get(req.sessionId) ?? [])].filter((id) => id !== req.toolCall.toolCallId)));
    return reply;
  }

  /** the folders the command of a step may run in */
  private foldersOf(step: ToolStep, known: ToolStep | undefined, cwd: string, tool?: string): { dirs: string[]; inside: boolean } {
    const input = { ...(known?.input as Record<string, unknown> | undefined), ...(step.input as Record<string, unknown> | undefined) };
    return commandDirs(input, cwd, this.spec.folder, this.spec.tellsFolder?.(tool, input));
  }

  /** a command that only looks at the project, in its folder or one in it (each may have two names, by a link) */
  private looksOnly(step: ToolStep, known: ToolStep | undefined, cwd: string): boolean {
    const cmd = commandIn(step.input) ?? commandIn(known?.input);
    const real = realPlace(cwd) ?? cwd;
    return !!cmd && this.foldersOf(step, known, cwd).dirs.every((dir) => {
      const at = realPlace(dir) ?? dir;
      return isInside(at, real) && [dir, at, ...(at === real ? [cwd] : [])].some((root) => onlyReads(cmd, root));
    });
  }

  private async decide(req: AcpPermissionRequest): Promise<AcpPermissionReply> {
    // (judged as the agent goes to it, which is not always as the model wrote it)
    const asRead = (p: string): string => this.spec.path?.(p) ?? p;
    // the step the request is about, as the agent reported it (Qwen Code titles the request with the arguments only)
    const known = req.toolCall.toolCallId ? this.steps.get(req.toolCall.toolCallId) : undefined;
    const step: ToolStep = { id: req.toolCall.toolCallId ?? 'perm', ...(req.toolCall.name ? { tool: req.toolCall.name } : {}), title: mcpTitle(req) ?? req.toolCall.title ?? known?.title ?? 'tool', kind: req.toolCall.kind || !known ? toolKind(req.toolCall) : known.kind, status: 'pending', paths: [...new Set([...stepPaths(req.toolCall), ...(known?.paths ?? [])].map(asRead))], input: req.toolCall.rawInput ?? known?.input };
    const pick = (kind: string): AcpPermissionOutcome => {
      const o = req.options.find((x) => x.kind === kind) ?? (kind.startsWith('allow') ? req.options.find((x) => x.kind.startsWith('allow')) : req.options.find((x) => x.kind.startsWith('reject')));
      return o ? { outcome: 'selected', optionId: o.optionId } : { outcome: 'cancelled' };
    };
    if (!this.turnsRunning.has(req.sessionId)) return { outcome: 'cancelled' };
    const policy = this.readOnly.has(req.sessionId) ? 'read-only' : this.opts.permissions;
    // one turn of a session that only reads: what is not done is said – the agent ends its turn there, often without a word
    const readsOnly = (): AcpPermissionOutcome => {
      if (policy === 'read-only' && this.opts.permissions !== 'read-only') this.emit('event', req.sessionId, { type: 'refused', step, why: 'not done – in this turn the agent only reads' });
      return pick('reject_once');
    };
    // the agent's plan, to be approved before any change: always the person's decision – never a rule's,
    // whatever was allowed before (unattended, nobody approves it: the agent goes on planning)
    if (isPlanApproval(req, known)) {
      const ask = this.opts.askPermission;
      if (!ask || this.opts.unattendedRoot || policy === 'read-only') return readsOnly();
      const plan = contentText(req.toolCall.content).trim() || (req.toolCall.title ?? '').replace(/^plan:\s*/i, '').trim();
      const answer = await ask({ sessionId: req.sessionId, step, options: req.options.map((o) => ({ id: o.optionId, label: o.name, kind: o.kind })), plan });
      if (typeof answer === 'object') return { outcome: 'selected', optionId: answer.optionId };
      return pick(answer === 'reject' ? 'reject_once' : 'allow_once');
    }
    // the agent's own questions to the person (Qwen Code's ask_user_question comes as a request to allow it, its
    // questions beside it): asked as questions – the answers go back with the request's answer; nobody to ask (a run
    // nobody watches, a review): declined, the agent goes on without them
    const questions = userQuestions(req);
    // a sub-agent's, with Kurultay's own tool: the answers wait for the call (one that is declined is told so there)
    if (questions && isAskPerson(req, known)) {
      this.personAnswers.set(JSON.stringify(questions), await this.askPerson(req.sessionId, questions, step));
      return pick('allow_once');
    }
    if (questions) {
      const ask = this.opts.askPermission;
      if (!ask || this.opts.unattendedRoot || policy === 'read-only') return readsOnly();
      const answer = await ask({ sessionId: req.sessionId, step, options: req.options.map((o) => ({ id: o.optionId, label: o.name, kind: o.kind })), questions });
      if (typeof answer !== 'object' || !answer.answers) return pick('reject_once');
      return { ...pick('allow_once'), answers: Object.fromEntries(this.answersFor(answer.answers).map((a, i) => [String(i), a])) };
    }
    // (a question whose words did not come with it: "allow" would be its first answer)
    if ((req.toolCall._meta as { qwenInteractionKind?: unknown } | undefined)?.qwenInteractionKind === 'user_question') return readsOnly();
    // to plan first changes nothing. (Claude Code goes on planning in the next turn: in a turn that only reads nobody
    // would see the plan, and the next one could change nothing)
    if (req.toolCall.name === 'EnterPlanMode') return policy === 'read-only' ? readsOnly() : pick('allow_once');
    // starting a sub-agent does nothing by itself: what the sub-agent then does is asked step by step, under the same rules
    if (isSubAgentStart(req)) return pick('allow_once');
    // Kurultay's own MCP tools (review findings, Jira) only record things in Kurultay: never asked
    if (isMcpTool(req, 'kurultay') || (toolTitles(req, known).some(isKurultayTool))) return pick('allow_once');
    // a search by file name looks where its pattern says, from the folder it names on. Qwen Code went by that folder alone
    // ("../**" in the project was free), so it asks about every one of them (specs.ts); where it cannot be told, it is outside
    let away = false;
    if (step.kind === 'search' && toolName(req)?.toLowerCase() === 'glob') {
      const root = this.opts.unattendedRoot ?? this.cwds.get(req.sessionId) ?? this.opts.cwd;
      const { pattern, path } = (step.input ?? {}) as { pattern?: unknown; path?: unknown };
      const outside = searchPlaces({ pattern, path: typeof path === 'string' ? asRead(path) : path }, root)?.filter((p) => !inProject(p, root));
      if (outside && !outside.length) return pick('allow_once');
      [step.paths, away] = [outside ?? [], true];
    }
    // reading the skills Kurultay pointed the agent at, and what the agent itself keeps for reading (it does not ask about
    // these where it decides – a sub-agent's reading outside the project comes here whatever it is, see `subAgentHook`)
    if ((step.kind === 'read' || step.kind === 'search') && step.paths.length) {
      const free = [...(this.opts.readRoots ?? []), ...(this.opts.writeRoots ?? []), ...(this.spec.reads?.({ home: this.opts.home, installDir: this.opts.installDir, project: this.opts.cwd, settings: this.opts.settings }) ?? [])];
      if (step.paths.every((p) => inOneOf(p, free))) return pick('allow_once');
    }
    // reading a file the person attached – also OpenCode's question about its folder, which is outside the project
    // (external_directory, a step of kind "other": asked for an edit and a command, too, and those are not answered here)
    const reads = (k: string): boolean => k === 'read' || k === 'search';
    if (this.given.size && (reads(step.kind) || (step.kind === 'other' && !!known && reads(known.kind))) && step.paths.length && step.paths.every((p) => inOneOf(p, [...this.given]))) return pick('allow_once');
    // writing a skill into Kurultay's skills (not in a review or a run nobody watches) – also OpenCode's
    // question about a folder outside the project (external_directory, a step of kind "other")
    if (step.kind !== 'execute' && policy !== 'read-only' && !this.opts.unattendedRoot && step.paths.length && step.paths.every((p) => inOneOf(p, this.opts.writeRoots ?? []))) return pick('allow_once');
    // read only (a review): reading in the session's folder, nothing else – and nobody is asked
    if (policy === 'read-only') {
      const cwd = this.cwds.get(req.sessionId) ?? this.opts.cwd;
      const inside = !away && step.paths.every((p) => inProject(p, cwd));
      if ((step.kind === 'read' || step.kind === 'search' || step.kind === 'think') && inside) return pick('allow_once');
      // (one turn of a session: a command that only looks is allowed as in any other turn)
      if (this.opts.permissions !== 'read-only' && step.kind === 'execute' && this.looksOnly(step, known, cwd)) return pick('allow_once');
      return readsOnly();
    }
    // unattended runs (Jira): edits inside the work folder and its commands are allowed, nothing else
    if (this.opts.unattendedRoot) {
      // the tools of the MCP servers the person set up (Settings › Agents) are there to be used (OpenCode does not ask about them)
      if (isMcpTool(req)) return pick('allow_once');
      const inside = !away && step.paths.every((p) => inProject(p, this.opts.unattendedRoot!));
      if ((step.kind === 'edit' || step.kind === 'delete' || step.kind === 'move' || step.kind === 'read' || step.kind === 'search') && inside) return pick('allow_once');
      // also OpenCode's question about a folder outside that a command names (external_directory): it takes every "cd .."
      // for one, also back from a folder of the project – the command itself is judged, once its step told where it runs
      if (step.kind === 'execute' || (step.kind === 'other' && commandIn(step.input) && commandIn(known?.input))) {
        // the task came from an issue anyone could write: what reaches outside the work tree is refused
        const cmd = commandIn(step.input) ?? commandIn(known?.input) ?? (step.tool ? '' : commandOf(step));
        const { dirs, inside } = this.foldersOf(step, known, this.opts.unattendedRoot, toolName(req));
        const own = [this.opts.unattendedRoot, ...(inside ? dirs : [])];
        const risk = !cmd ? 'is not told' : dirs.map((dir) => unattendedCommandRisk(cmd, own, dir, this.spec.unixShell?.(this.opts.settings))).find(Boolean);
        if (risk) {
          this.emit('event', req.sessionId, { type: 'refused', step, why: `not run – nobody watches this work and the command ${risk}` });
          return pick('reject_once');
        }
        return pick('allow_once');
      }
      this.emit('event', req.sessionId, { type: 'refused', step, why: inside ? 'not done – nobody watches this work and only edits and commands are allowed in it' : 'not done – nobody watches this work and it is outside the work folder' });
      return pick('reject_once');
    }
    if (policy === 'auto') return pick('allow_once');
    // (what the agent has its own settings from counts from the moment it is written: the person sees that one first)
    const sets = step.kind === 'edit' && step.paths.some((p) => this.spec.sets?.test(p));
    if (policy === 'ask-commands' && !sets && (step.kind === 'edit' || step.kind === 'read' || step.kind === 'search') && !away && step.paths.every((p) => inProject(p, this.cwds.get(req.sessionId) ?? this.opts.cwd))) return pick('allow_once');
    // the agents ask about every command (Qwen Code by rule: a project's own settings must not switch that off, specs.ts),
    // also about the ones that only look: `git status` is not worth a question
    if (policy === 'ask-commands' && step.kind === 'execute' && this.looksOnly(step, known, this.cwds.get(req.sessionId) ?? this.opts.cwd)) return pick('allow_once');
    const ask = this.opts.askPermission;
    if (!ask) return pick('reject_once');
    // (the folder OpenCode asks about first is none the step names: a later step on the same file is the same one)
    const named = known?.paths.map(asRead);
    const places = step.paths.filter((p) => !named || named.includes(p) || !named.some((q) => resolve(dirname(q)) === resolve(p)));
    // (a command with the folder it runs in, where that is not the project's: the same one is another one there)
    const cwd = this.cwds.get(req.sessionId) ?? this.opts.cwd;
    const cmd = step.kind === 'execute' ? commandIn(step.input) : undefined;
    const dir = cmd ? resolve(this.foldersOf(step, known, cwd, toolName(req)).dirs[0]!) : cwd;
    const at = (realPlace(dir) ?? dir) === (realPlace(cwd) ?? resolve(cwd)) ? cwd : dir;
    const [once, always] = [[step.id, step.input], [step.kind, cmd ? [cmd, at] : places.length ? places : mcpToolName(req) ?? step.tool ?? step.title]].map((x) => `${req.sessionId}:${JSON.stringify(x)}`);
    if (this.allowed.has(once!) || this.always.has(always!)) return pick('allow_once');
    // what the person allows is the command, and where: OpenCode names no folder, Qwen Code's monitor only what the model says of it
    const title = !cmd || step.title.includes(cmd) ? step.title : `${cmd} (${step.title})`;
    const shown = { ...step, title: at === cwd || title.includes(at) ? title : `${title} [in ${at}]` };
    const answer = await ask({ sessionId: req.sessionId, step: shown, options: req.options.map((o) => ({ id: o.optionId, label: o.name, kind: o.kind })) });
    if (typeof answer === 'object') return { outcome: 'selected', optionId: answer.optionId };
    if (answer !== 'reject') this.allowed.add(once!);
    // (OpenCode would keep it for the project, for every later run: Kurultay remembers it for this session)
    if (answer === 'always') this.always.add(always!);
    return pick(answer === 'allow' ? 'allow_once' : answer === 'always' ? 'allow_always' : 'reject_once');
  }
}

/**
 * Is this request the agent asking to stop planning and start the changes? Its step is the agent's
 * exit-plan tool (Qwen Code's exit_plan_mode, reported as ExitPlanMode; OpenCode's plan_exit), or
 * one of its answers is to keep planning.
 */
export function isPlanApproval(req: Pick<AcpPermissionRequest, 'toolCall' | 'options'>, known?: ToolStep): boolean {
  const tool = /^(exit_?plan_?mode|plan_?exit)\b/i;
  // (the title of a sub-agent's start is what the model calls its task)
  const name = toolName(req) ?? req.toolCall.name;
  const names = typeof name === 'string' ? [name] : [known, req.toolCall].flatMap((s) => (s?.title && toolKind(s) !== 'execute' ? [s.title.trim()] : []));
  return names.some((n) => tool.test(n)) || req.options.some((o) => o.kind.startsWith('reject') && /keep planning/i.test(o.name));
}

/** the agent stopped its turn because it went round in circles (Qwen Code); the conversation can go on */
export const isLoop = (e: unknown): boolean => e instanceof AcpError && (e.data as { code?: unknown } | undefined)?.code === 'LOOP_DETECTED' && stepLimit(e) === undefined;
/** … or at the number of steps the person allows it for a message: told the same way */
function stepLimit(e: unknown): number | undefined {
  const d = (e instanceof AcpError ? e.data : undefined) as { loopType?: unknown; toolCallLimit?: unknown } | undefined;
  return d?.loopType === 'turn_tool_call_cap' ? Number(d.toolCallLimit) || 0 : undefined;
}

/** Did a sub-agent say this (Qwen Code names the step it works for, OpenCode the sub-agent)? */
function bySubAgent(u: AcpUpdate): boolean {
  const meta = (u._meta ?? {}) as { parentToolCallId?: unknown; 'opencode/child-session'?: unknown };
  return typeof meta.parentToolCallId === 'string' || !!meta['opencode/child-session'];
}

/**
 * The titles that name the tool a request is about, for an agent that says it nowhere else. A command's title is the
 * command itself, a file's its path: the model writes them, and one that began like a tool of Kurultay's passed for it –
 * it ran, with nobody asked.
 */
function toolTitles(req: Pick<AcpPermissionRequest, 'toolCall'>, known?: ToolStep): string[] {
  // (Claude Code says both: a server of the person's may be called "kurultay-db")
  if (toolName(req) !== undefined) return [];
  if (typeof req.toolCall.name === 'string') return [req.toolCall.name];
  const steps = [req.toolCall, ...(known ? [{ title: known.title, kind: known.kind, rawInput: known.input }] : [])];
  return steps.some((s) => (s.kind ?? 'other') !== 'other' || commandIn(s.rawInput) !== undefined) ? [] : steps.flatMap((s) => (s.title ? [s.title] : []));
}

/** the tool a request is about, where the agent names it beside the step (Qwen Code) */
function toolName(req: Pick<AcpPermissionRequest, 'toolCall'>): string | undefined {
  const name = (req.toolCall._meta as { toolName?: unknown } | undefined)?.toolName;
  return typeof name === 'string' ? name : undefined;
}

/** Is this request about a tool of an MCP server (Qwen Code names it mcp__<server>__<tool>)? */
function isMcpTool(req: Pick<AcpPermissionRequest, 'toolCall'>, server = ''): boolean {
  return !!toolName(req)?.startsWith(server ? `mcp__${server}__` : 'mcp__');
}

/** the tool of an MCP server a request is about, as Qwen Code names it: mcp__server__tool */
function mcpToolName(req: Pick<AcpPermissionRequest, 'toolCall'>): string | undefined {
  const name = toolName(req);
  return name?.startsWith('mcp__') ? name : undefined;
}

/**
 * What the person reads when a tool of an MCP server is asked for: Qwen Code titles the request with the arguments only,
 * and a tool the model reached through its tool_call bridge has no step yet that names it (the step says "ToolCall").
 */
export function mcpTitle(req: Pick<AcpPermissionRequest, 'toolCall'>): string | undefined {
  const m = /^mcp__(.+?)__(.+)$/.exec(mcpToolName(req) ?? '');
  if (!m) return undefined;
  const title = (req.toolCall.title ?? '').trim();
  const name = `${m[2]} (${m[1]} MCP Server)`;
  return title.startsWith(name) ? title : title ? `${name}: ${title}` : name;
}

/** Is this request the agent asking to start a sub-agent (Qwen Code's agent tool)? */
export function isSubAgentStart(req: Pick<AcpPermissionRequest, 'toolCall'>): boolean {
  return toolName(req) === 'agent';
}

/**
 * The questions of a request that is the agent asking the person (Qwen Code: _meta.qwenInteractionKind "user_question",
 * the questions in _meta.qwenQuestions – or, failing that, in the tool's input), as Kurultay asks them.
 */
export function userQuestions(req: Pick<AcpPermissionRequest, 'toolCall'>): AskQuestion[] | undefined {
  const meta = (req.toolCall._meta ?? {}) as Record<string, unknown>;
  const input = (req.toolCall.rawInput as { questions?: unknown } | undefined)?.questions;
  if (isAskPerson(req)) return asQuestions(input);
  if (meta.qwenInteractionKind !== 'user_question') return undefined;
  return asQuestions(Array.isArray(meta.qwenQuestions) ? meta.qwenQuestions : input);
}

const ASK_PERSON = 'ask_person';
/** Is this the call of Kurultay's own tool for a sub-agent's questions? */
function isAskPerson(req: Pick<AcpPermissionRequest, 'toolCall'>, known?: ToolStep): boolean {
  return toolName(req) === `mcp__kurultay__${ASK_PERSON}` || toolTitles(req, known).some((t) => /^ask_person \(kurultay mcp server\)/i.test(t.trim()));
}

function asQuestions(raw: unknown): AskQuestion[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const qs = raw.map((q, i): AskQuestion | undefined => {
    const x = (q ?? {}) as Record<string, unknown>;
    if (typeof x.question !== 'string' || !x.question.trim()) return undefined;
    const options = (Array.isArray(x.options) ? x.options : []).map((o) => (o ?? {}) as Record<string, unknown>).filter((o) => typeof o.label === 'string' && o.label.trim())
      .map((o) => ({ label: String(o.label), description: typeof o.description === 'string' ? o.description : '', ...(o.recommended === true ? { recommended: true } : {}) }));
    return { question: x.question, header: typeof x.header === 'string' && x.header.trim() ? x.header : `Question ${i + 1}`, options, ...(x.multiSelect === true ? { multiSelect: true } : {}) };
  });
  return qs.every((q): q is AskQuestion => !!q) ? qs : undefined;
}

/** the command line of a step: its raw input (command, cmd, commands) or, failing that, its title */
export function commandOf(step: Pick<ToolStep, 'input' | 'title'>): string {
  return commandIn(step.input) ?? step.title.replace(/^\$\s*/, '');
}

/** the command line in a step's input: command, cmd, script, or commands – a list of texts or of {command} (Cline) */
export function commandIn(input: unknown): string | undefined {
  const raw = input as Record<string, unknown> | undefined;
  const v = raw && typeof raw === 'object' ? raw.command ?? raw.cmd ?? raw.commands ?? raw.script : undefined;
  const one = (x: unknown): string => (typeof x === 'string' ? x : x && typeof x === 'object' ? String((x as Record<string, unknown>).command ?? (x as Record<string, unknown>).cmd ?? JSON.stringify(x)) : String(x));
  if (Array.isArray(v)) return v.length ? v.map(one).join(' && ') : undefined;
  if (typeof v === 'string' && v.trim()) return v;
  return undefined;
}

/** "45 s", "10 min" */
export function spanText(ms: number): string {
  return ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`;
}

/** a step that calls a tool of the Kurultay MCP server (agents name it kurultay_x, kurultay__x, mcp__kurultay__x, "kurultay: x" or "x (kurultay MCP Server)") */
export function isKurultayTool(title: string): boolean {
  return /^(mcp__)?kurultay(_|:|\s|-)/i.test(title.trim()) || /\(kurultay mcp server\)$/i.test(title.trim());
}

/**
 * Why an agent's program is not there. In the app it came in the package and was unpacked with it,
 * so something on this computer took it away afterwards – most often an antivirus, which removes an
 * unsigned program from the folder the app runs in (the portable app runs from %TEMP%).
 */
export function missingAgentText(title: string, path: string, packaged = /[\\/](resources[\\/]app|bundled-agents)[\\/]/.test(path) || !!process.env.KURULTAY_AGENTS_DIR): string {
  return packaged
    ? `${title} is missing on this computer (${path}). It is in Kurultay's package, so something removed it after the app was unpacked – usually an antivirus. Ask for Kurultay's agents to be allowed, or choose another agent (Agent, beside the model).`
    : `${title} is not installed (${path}) – node scripts/fetch-agents.mjs installs it`;
}

/**
 * where the bundled agents are installed: KURULTAY_AGENTS_DIR; else, for a package that carries them
 * as one pack (the desktop app), the folder it is unpacked into (see ensureAgents); else vendor/agents
 * next to the package
 */
export function agentsInstallRoot(pkgRoot: string): string {
  if (process.env.KURULTAY_AGENTS_DIR) return process.env.KURULTAY_AGENTS_DIR;
  const pack = packInfo(pkgRoot);
  return pack ? unpackedDir(kurultayHome(), pack) : join(pkgRoot, 'vendor', 'agents');
}
