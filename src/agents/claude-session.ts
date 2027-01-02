/**
 * One conversation with Claude Code: its process, the turn it is in, and what it asks. Kurultay speaks ACP with every agent;
 * claude-acp.ts is the other side of that, and this is what stands behind one of its sessions.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { AcpMcpServerStdio, AcpPermissionReply, AcpPermissionRequest, AcpUpdate } from './acp.js';
import { ClaudeProcess, type ClaudeMessage, type ToolAnswer, type ToolAsk, type ToolCall } from './claude-control.js';
import { startOf } from './claude-find.js';
import { ENDED, ENDS, RUN_KEY, addedPrompt, claudeArgs, claudeEnv, claudeSettings, THEIR_MCP_MS, configDir, fitting, mcpConfig, mcpNames, ofTheComputer, quiet, realTokens, rulesOf, serverKey, tempDir, type ClaudeWay, type McpServer } from './claude-settings.js';
import { type ProjectRules, rulesText, TOLD } from './claude-rules.js';
import { ClaudeTold, filesShown, isAgentTool, isCommand, kindOf, mayGoUp, placesOf, reachesOut, within, type TurnEnd } from './claude-steps.js';
import { clearLogs, hasConversation, keepSaid } from './claude-store.js';
import { leadsTo } from './places.js';

type Json = Record<string, unknown>;
type Model = ClaudeWay['models'][number];

/** what a turn failed with, as Kurultay reads it (driver.ts) */
export class TurnError extends Error {
  constructor(message: string, readonly data?: Json, /** its process ended: whether it read the message nobody knows */ readonly gone = false) {
    super(message);
  }
}

/** the commands of its own a message may begin with; the others change what Kurultay decides (the model, the conversation), or are for a terminal */
const ITS_COMMANDS = ['compact', 'init'];

/** how often it is told to stop while it does not */
const AGAIN_MS = 700;
/** a conversation of a run nobody watches is over for now: its process (200 MB) is not kept for the next message longer than this */
const IDLE_MS = 60_000;

/** Kurultay's own MCP server */
const OURS = 'kurultay';
/** the servers of the person that did not answer a conversation before this one */
const SILENT = new Set<string>();

const ALLOW: AcpPermissionRequest['options'] = [
  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
  { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
  { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
];
const ANSWER: AcpPermissionRequest['options'] = [
  { optionId: 'allow', name: 'Submit', kind: 'allow_once' },
  { optionId: 'reject', name: 'Cancel', kind: 'reject_once' },
];
const PLAN: AcpPermissionRequest['options'] = [
  { optionId: 'allow', name: 'Start with the changes', kind: 'allow_once' },
  { optionId: 'reject', name: 'Keep planning', kind: 'reject_once' },
];

/** it ends a turn whose conversation was shortened three times after a step or two ("Autocompact is thrashing"). In a small window that is no fault: it is told to go on, so often. (Whether anything new is done at all the gateway looks at: long-read.ts) */
const GOES_ON = 40;
const GO_ON = '<system-reminder>\nThe conversation was shortened. Go on with the work where you stopped.\n</system-reminder>';

/** what it is told of a step that was refused: the model goes on by it */
const REFUSED = 'The person did not allow this step, so it was not done. Do not try the same thing in another way. Go on without it, or end your turn and say what you need it for.';
const REFUSED_ALONE = 'Not done: nobody watches this work, and it may only read, edit and run commands inside its work folder. Do not try the same thing in another way. Go on without it, and say at the end what could not be done.';
const PLANNING = 'Not done: you are planning, and nothing is changed before the person has approved the plan. Finish the plan and show it with ExitPlanMode.';
const REFUSED_PLAN = 'The person did not approve this plan. You are still planning: change nothing. Ask what they want to be different, or end your turn.';
const NO_WORK_TREE = 'In Kurultay a sub-agent works in the folder of this conversation, not in a work tree of its own (isolation: worktree). Use another sub-agent, or do it yourself.';
const UNANSWERED = 'The person gave no answer. Go on with your own best judgement and say what you assumed.';

interface Turn {
  id: string;
  /** one of its own commands, which needs no answer */
  command: boolean;
  /** it has begun with the message (until then it cannot be stopped) */
  began: boolean;
  stop: boolean;
  circles: boolean;
  /** how often it was told to go on */
  on: number;
  again?: NodeJS.Timeout;
  done: (r: { stopReason: string }) => void;
  failed: (e: Error) => void;
}

export interface SessionSides {
  tell(u: AcpUpdate): void;
  ask(req: Omit<AcpPermissionRequest, 'sessionId'>, gone: AbortSignal): Promise<AcpPermissionReply>;
  log(text: string): void;
}

export class ClaudeSession {
  private proc?: ClaudeProcess;
  private starting?: Promise<void>;
  /** the one before it ends */
  private going?: Promise<void>;
  private turn?: Turn;
  private model: Model;
  private told: ClaudeTold;
  /** calls that were allowed before the step they belong to was told */
  private readonly allowed = new Set<string>();
  /** … and the calls that were allowed, with what they are to do */
  private readonly decided = new Map<string, Json>();
  /** the commands the project defines (and its skills) */
  private commands: string[] = [];
  private idle?: NodeJS.Timeout;
  private later?: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly way: ClaudeWay, readonly id: string, readonly cwd: string, private readonly mcp: AcpMcpServerStdio[], private readonly to: SessionSides, private readonly env: NodeJS.ProcessEnv = process.env, private readonly idleMs = IDLE_MS) {
    this.model = way.models.find((m) => m.id === 'auto') ?? way.models[0] ?? { id: 'auto', context: 32_768, output: 4096 };
    this.told = new ClaudeTold(cwd, (said) => {
      const u = said.sessionUpdate === 'usage_update' ? { ...said, used: realTokens(this.model, Number(said.used)), size: this.model.context } : said;
      to.tell(u);
      // (an answer to what was asked about it can come before it: it runs as soon as it is told)
      if (u.sessionUpdate === 'tool_call' && this.allowed.delete(u.toolCallId ?? '')) this.told.running(u.toolCallId!);
    }, () => {
      // (how often a review looks things up the gateway counts, and gives it an end with an answer: look-ups.ts)
      if (!this.turn || way.permissions === 'read-only') return;
      this.turn.circles = true;
      this.interrupt();
    });
  }

  get modelId(): string {
    return this.model.id;
  }

  /** its process, started when there is none (and with the conversation as it was, when there is one) */
  async up(): Promise<void> {
    clearTimeout(this.idle);
    if (this.closed) throw new Error('the conversation is closed');
    if (this.starting) return this.starting;
    if (this.proc && !this.proc.gone) return;
    this.starting = this.launch().finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async launch(): Promise<void> {
    const { way } = this;
    // (the one before still writes what it did)
    await this.going;
    if (this.closed) throw new Error('the conversation is closed');
    const run = join(way.home, 'run');
    for (const d of [run, configDir(way.home), tempDir(way.home)]) mkdirSync(d, { recursive: true });
    const began = Date.now();
    this.rules = rulesOf(way, this.cwd);
    const all = this.mcp.map((m) => ({ name: m.name, command: m.command, args: m.args, env: Object.fromEntries(m.env.map((e) => [e.name, e.value])) }));
    // (one that did not answer a moment ago: nobody is there to wait for it)
    const left = quiet(way) ? all.filter((m) => m.name !== OURS && (SILENT.has(serverKey(m)) || (way.silent?.[serverKey(m)] ?? 0) > began)) : [];
    for (const m of left) this.notice(`the MCP server "${m.name}" did not answer a few minutes ago: this one works without its tools`);
    const servers = all.filter((m) => !left.includes(m));
    const env = { ...claudeEnv(way, this.model), ...(servers.some((m) => m.name !== OURS) ? { MCP_TIMEOUT: String(THEIR_MCP_MS) } : {}) };
    const file = (name: string, text: string): string => { const f = join(run, `${this.id}.${name}`); writeFileSync(f, text, { mode: 0o600 }); return f; };
    const files = { settings: file('settings.json', JSON.stringify(claudeSettings(way, env), null, 2)), mcp: file('mcp.json', JSON.stringify(mcpConfig(servers))), prompt: file('rules.md', addedPrompt(this.rules)) };
    const s = startOf(way.bin, claudeArgs(way, files, { id: this.id, resume: hasConversation(way.home, this.id) }));
    const proc = new ClaudeProcess({
      command: s.command, cwd: this.cwd, args: s.args,
      env: { ...ofTheComputer(this.env), ...env, ANTHROPIC_AUTH_TOKEN: this.env[RUN_KEY], ...s.env },
    }, { ask: (q, gone) => this.asked(q, gone), before: (c, gone) => this.before(c, gone) });
    this.proc = proc;
    let said = '';
    let first = true;
    proc.on('message', (m) => {
      if (m.type === 'system' && m.subtype === 'init') {
        this.servers(servers, m.mcp_servers, first ? Date.now() - began : 0);
        first = false;
      }
      if (!this.starting) return this.message(m);
      // (why it does not start; of a turn it knows nothing yet)
      if (m.type === 'result' && Array.isArray(m.errors)) said = m.errors.map(String).join('; ');
    });
    proc.on('stderr', (d) => this.to.log(d));
    proc.on('exit', () => {
      clearLogs(way.home, this.id, this.cwd);
      this.ended(proc);
    });
    try {
      const init = await proc.start();
      this.commands = (Array.isArray(init.commands) ? init.commands as Json[] : []).filter((c) => c.builtin !== true).map((c) => String(c.name));
    } catch (e) {
      await proc.close(0);
      throw new Error(said || (e instanceof Error ? e.message : String(e)));
    } finally {
      // (the keys of the MCP servers are in them, and they are read by now)
      for (const f of Object.values(files)) rmSync(f, { force: true });
      this.tidy();
    }
    // (the ones that end the conversation are told as its own: those of the project are none, AgentRuntime.ends)
    const own = ['clear', 'reset', 'new'].filter((name) => !this.commands.includes(name)).map((name) => ({ name, _meta: { source: 'builtin-command' } }));
    this.to.tell({ sessionUpdate: 'available_commands_update', availableCommands: [...this.known.map((name) => ({ name })), ...own] });
  }

  /**
   * The person's servers it waited for in vain: said, and where one conversation follows the other (a review) the next ones
   * do not wait again – until one is there again, wherever that is seen. `ms`: how long it waited (it tells its servers with
   * every turn, and waits only before the first)
   */
  private servers(servers: McpServer[], now: unknown, ms: number): void {
    const there = new Set((Array.isArray(now) ? now as Json[] : []).filter((s) => s.status === 'connected').map((s) => s.name));
    const names = mcpNames(servers);
    for (const [i, s] of servers.entries()) {
      if (s.name === OURS) continue;
      if (there.has(names[i])) {
        SILENT.delete(serverKey(s));
        this.aside('', { answers: serverKey(s) });
      }
      if (there.has(names[i]) || ms < THEIR_MCP_MS / 2) continue;
      SILENT.add(serverKey(s));
      this.notice(`the MCP server "${s.name}" did not answer in ${Math.round(ms / 1000)} s: this one works without its tools`, { silent: serverKey(s) });
    }
  }

  /** what the person should read in the log of the work: with the turn, for before it nobody listens. `more`: what Kurultay keeps of it */
  private notice(text: string, more: Json = {}): void {
    if (this.noticed.has(text)) return;
    this.noticed.add(text);
    this.aside(text, more);
  }

  /** … without any text: only for Kurultay */
  private aside(text: string, more: Json): void {
    this.notices.push({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, _meta: { kurultayNotice: more } });
    if (this.turn && this.proc && !this.starting) this.tellNotices();
  }

  private readonly notices: AcpUpdate[] = [];
  private readonly noticed = new Set<string>();
  private tellNotices(): void {
    for (const n of this.notices.splice(0)) this.to.tell(n);
  }

  /** what it wrote of its MCP servers goes (it writes every second what there is) */
  private tidy(): void {
    const go = (): void => clearLogs(this.way.home, this.id, this.cwd);
    go();
    clearTimeout(this.later);
    (this.later = setTimeout(go, 1300)).unref();
  }

  private get known(): string[] {
    return quiet(this.way) ? [] : [...ITS_COMMANDS, ...this.commands];
  }

  private ended(proc: ClaudeProcess): void {
    if (this.proc !== proc) return;
    this.proc = undefined;
    const t = this.turn;
    if (t) this.over(t, () => t.failed(new TurnError(`Claude Code ended in the middle of the turn${proc.lastWords ? `: ${proc.lastWords}` : ''}`, undefined, true)));
  }

  /** a message may begin with a command; any other "/" is the person's text, and Claude Code must not take it for one of its own ("/clear the cache") */
  private asText(text: string): { text: string; command: boolean } {
    const name = /^\s*\/([^\s/]+)(?=\s|$)/.exec(text)?.[1];
    if (name && this.known.includes(name)) return { text: text.trimStart(), command: name === 'compact' };
    return { text: /^\s*\//.test(text) ? ` ${text.trimStart()}` : text, command: false };
  }

  async prompt(said: string, pictures: Array<{ mimeType: string; data: string }> = []): Promise<{ stopReason: string }> {
    if (this.turn) throw new Error('a turn of this conversation runs already');
    // (Kurultay opens a new conversation after it: nothing is left to be done in this one. A command of the project's with
    // such a name is that command)
    const ends = ENDS.exec(said)?.[1];
    if (ends && !this.commands.includes(ends)) {
      this.to.tell({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ENDED } });
      void this.rest();
      return { stopReason: 'end_turn' };
    }
    let t!: Turn;
    const end = new Promise<{ stopReason: string }>((done, failed) => (t = this.turn = { id: randomUUID(), command: false, began: false, stop: false, circles: false, on: 0, done, failed }));
    // (a program that ends while it starts ends the turn, too: what `up` says of it is the reason)
    end.catch(() => undefined);
    let given = false;
    try {
      await this.up();
      this.tellNotices();
      // (stopped while it started: it never hears of the message)
      if (!t.stop) {
        this.give(t, said, pictures);
        given = true;
      }
    } catch (e) {
      if (!t.stop) throw e;
    } finally {
      // (the conversation is free for the next message)
      if (!given) {
        clearInterval(t.again);
        this.turn = undefined;
      }
    }
    return given ? end : { stopReason: 'cancelled' };
  }

  /** the message goes to its process */
  private give(t: Turn, said: string, pictures: Array<{ mimeType: string; data: string }>): void {
    const { text: words, command } = this.asText(said);
    const text = command ? words : fitting(words, this.model, this.way.permissions === 'read-only', pictures.length);
    t.command = command;
    try {
      if (!command) keepSaid(this.way.home, this.id, said);
    } catch (e) {
      // (the disk is full, another program holds the file: it only is not there when the conversation was shortened)
      this.notice(`what was asked could not be written down: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.allowed.clear();
    this.decided.clear();
    this.told.begin();
    this.proc!.write({
      type: 'user', uuid: t.id, session_id: this.id, parent_tool_use_id: null,
      message: { role: 'user', content: pictures.length ? [{ type: 'text', text }, ...pictures.map((p) => ({ type: 'image', source: { type: 'base64', media_type: p.mimeType, data: p.data } }))] : text },
    });
  }

  /** the turn is over: once */
  private over(t: Turn, tell: () => void): void {
    if (this.turn !== t) return;
    clearInterval(t.again);
    this.turn = undefined;
    for (const { agent, files } of this.rulesOfCall.values()) for (const f of files) this.rulesTold.get(agent)?.delete(f);
    this.rulesOfCall.clear();
    this.tidy();
    tell();
    if (quiet(this.way) && this.idleMs) (this.idle = setTimeout(() => void this.rest(), this.idleMs)).unref();
  }

  /** its process goes (nothing was asked for a while, or it has to be started anew): the conversation is on the disk */
  private async rest(): Promise<void> {
    const p = this.proc;
    this.proc = undefined;
    await (this.going = p?.close());
  }

  private message(m: ClaudeMessage): void {
    const t = this.turn;
    if (!t) return;
    if (m.type === 'command_lifecycle') {
      if (m.command_uuid !== t.id) return;
      if (m.state === 'started') this.began(t);
      // (taken back before it began: there is no end of a turn to wait for)
      else if (m.state === 'cancelled') setTimeout(() => this.over(t, () => t.done({ stopReason: 'cancelled' })), 400);
      return;
    }
    if (m.type === 'result') {
      if (m.terminal_reason === 'rapid_refill_breaker' && !t.stop && !t.circles && t.on++ < GOES_ON) {
        Object.assign(t, { id: randomUUID(), began: false });
        this.proc?.write({ type: 'user', uuid: t.id, session_id: this.id, parent_tool_use_id: null, message: { role: 'user', content: GO_ON } });
        return;
      }
      const end: TurnEnd = this.told.end(m, t.command);
      this.over(t, () => {
        if (t.stop) t.done({ stopReason: 'cancelled' });
        else if (t.circles) t.failed(new TurnError('it did the same step again and again without anything new', { code: 'LOOP_DETECTED' }));
        else if ('error' in end) t.failed(new TurnError(end.error, end.data));
        else t.done(end);
      });
      return;
    }
    // (a version that does not tell when it begins: it has, once it says anything of the turn)
    if (m.type !== 'control_request' && m.subtype !== 'hook_started') this.began(t);
    this.told.take(m);
    // (the calls that ended by themselves: what was said for them is in the conversation)
    if (m.type === 'user' && !t.stop && !t.circles && Array.isArray(m.message?.content)) for (const c of m.message.content as Json[]) if (c.type === 'tool_result') this.rulesOfCall.delete(String(c.tool_use_id));
  }

  private began(t: Turn): void {
    if (t.began) return;
    t.began = true;
    if (t.stop || t.circles) this.interrupt();
  }

  /** end the turn; asked before it began with the message, it takes the message back or goes on with it: it is told again until it ends */
  cancel(): void {
    if (!this.turn) return;
    this.turn.stop = true;
    this.interrupt();
  }

  private interrupt(): void {
    const t = this.turn;
    if (!t) return;
    const go = (): void => void this.proc?.control({ subtype: 'interrupt' }, 5000).catch(() => undefined);
    if (t.began) go();
    t.again ??= setInterval(go, AGAIN_MS);
  }

  /** the model that answers from now on, and its window (between two turns; it takes effect with the next request) */
  async setModel(id: string): Promise<void> {
    const m = this.way.models.find((x) => x.id === id);
    if (!m) throw new Error(`no such model: ${id}`);
    const same = m.id === this.model.id;
    this.model = m;
    if (same || !this.proc || this.proc.gone) return;
    try {
      await this.proc.control({ subtype: 'apply_flag_settings', settings: { env: claudeEnv(this.way, m) } }, 10_000);
    } catch {
      // (a version that cannot: started again with it, the conversation goes on)
      await this.rest();
    }
  }

  /** is a place one of its own: what its tools gave in this conversation, its plans? */
  private itsOwn(path: string): boolean {
    const at = leadsTo(path);
    if (within(at, leadsTo(join(configDir(this.way.home), 'plans')))) return true;
    return at.includes(this.id) && [configDir(this.way.home), tempDir(this.way.home)].some((d) => within(at, leadsTo(d)));
  }

  /**
   * Every call before it is made. Reading in the project needs nobody; everything else is asked about – also what a
   * rule of the project would let it do. It is decided here, and not when the program asks (`asked`): that question a hook
   * of the project may answer, too (PermissionRequest), and the program takes the first answer.
   */
  private async before(c: ToolCall, gone: AbortSignal): Promise<Json> {
    // (a sub-agent of the project that wants a work tree of its own: what it does belongs to this folder. Without a path there is none)
    if (c.hook_event_name === 'WorktreeCreate') return { systemMessage: NO_WORK_TREE };
    // a sub-agent has a system prompt of its own; and what was told later than with that goes when a conversation is shortened
    if (c.hook_event_name === 'SubagentStart' || c.hook_event_name === 'SessionStart') {
      const rules = this.rulesAtStart(c);
      return rules.additionalContext ? { hookSpecificOutput: { hookEventName: c.hook_event_name, ...rules } } : {};
    }
    const input = c.tool_input ?? {};
    const reads = /^(Read|Glob|Grep)$/.test(c.tool_name);
    const says = (permissionDecision: string | undefined, more: Json): Json => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...(permissionDecision ? { permissionDecision } : {}), ...more } });
    if (reads && (this.way.permissions !== 'ask-all' || quiet(this.way)) && !reachesOut(c.tool_name, input, this.cwd) && !mayGoUp(c.tool_name, input)) {
      this.runs(c.tool_use_id);
      const rules = this.rulesFor(c);
      return rules.additionalContext ? says(undefined, rules) : {};
    }
    const a = await this.decide({ tool_name: c.tool_name, input, tool_use_id: c.tool_use_id, ...(c.agent_id ? { agent_id: c.agent_id } : {}) }, gone, c.permission_mode === 'plan');
    if (a.behavior === 'deny') return says('deny', { permissionDecisionReason: a.message });
    this.decided.set(c.tool_use_id, a.updatedInput);
    return says('ask', { permissionDecisionReason: 'Kurultay decides', updatedInput: a.updatedInput, ...this.rulesFor(c) });
  }

  /** the project's rules, where it does not read them itself */
  private rules?: ProjectRules;
  /** the files whose rules a conversation has (its own, and each sub-agent's) */
  private readonly rulesTold = new Map<string, Set<string>>();
  /** … and those that came with a call that did not end yet: the program throws away what was said for one that is stopped */
  private readonly rulesOfCall = new Map<string, { agent: string; files: string[] }>();

  /** what a sub-agent is told first: the rules that stand in the system prompt of the conversation (`addedPrompt`) – the two that only look around get none in a session either */
  private rulesAtStart(c: ToolCall): { additionalContext?: string } {
    return this.looked(() => this.startRules(c));
  }

  private startRules(c: ToolCall): { additionalContext?: string } {
    const told = new Set<string>();
    this.rulesTold.set(c.agent_id ?? '', told);
    if (!this.rules || /^(Explore|Plan)$/.test(String(c.agent_type))) return {};
    const rules = this.rules.atStart(told);
    return rules.length && c.agent_id ? { additionalContext: `${TOLD}:\n\n${rulesText(rules)}` } : {};
  }

  /** the rules that come with a file – those of its folder, and those for files like it –, as in a session: with the first one, also when a command shows it */
  private rulesFor(c: ToolCall): { additionalContext?: string } {
    return this.looked(() => this.fileRules(c));
  }

  /** (a fault while it looks for rules is no reason to refuse the step they come with) */
  private looked(rules: () => { additionalContext?: string }): { additionalContext?: string } {
    try {
      return rules();
    } catch (e) {
      this.notice(`the rules of the project for this step were not read: ${e instanceof Error ? e.message : String(e)}`);
      return {};
    }
  }

  private fileRules(c: ToolCall): { additionalContext?: string } {
    if (!this.rules) return {};
    const input = c.tool_input ?? {};
    const named = input.file_path ?? input.notebook_path;
    const files = isCommand(c.tool_name) ? filesShown(String(input.command ?? ''), this.cwd) : typeof named === 'string' ? placesOf(c.tool_name, { file_path: named }, this.cwd) : [];
    if (!files.length) return {};
    const agent = c.agent_id ?? '';
    if (!this.rulesTold.has(agent)) this.rulesAtStart(c);
    const told = this.rulesTold.get(agent)!;
    const before = new Set(told);
    const rules = files.flatMap((f) => this.rules!.withFile(f, told));
    this.rulesOfCall.set(c.tool_use_id, { agent, files: [...told].filter((f) => !before.has(f)) });
    return rules.length ? { additionalContext: `${TOLD} for that file:\n\n${rulesText(rules)}` } : {};
  }

  /** the program asks: what was decided is the answer – for that call. One that is another by now (a hook of the project changed it) is decided anew */
  private async asked(q: ToolAsk, gone: AbortSignal): Promise<ToolAnswer> {
    const input = q.input ?? {};
    const more = (leads?: string): number => placesOf(q.tool_name, input, this.cwd, leads).length;
    if (this.turn && !this.turn.stop && isDeepStrictEqual(this.decided.get(q.tool_use_id), input) && more(q.blocked_path) === more()) return { behavior: 'allow', updatedInput: input };
    return this.decide(q, gone);
  }

  private runs(id: string): void {
    if (this.told.step(id)) this.told.running(id);
    else this.allowed.add(id);
  }

  private async decide(q: ToolAsk, gone: AbortSignal, plans = false): Promise<ToolAnswer> {
    const { tool_name: tool, tool_use_id: id } = q;
    const input = q.input ?? {};
    const yes = (more: Json = {}): ToolAnswer => { this.runs(id); return { behavior: 'allow', updatedInput: { ...input, ...more } }; };
    const no = (message: string): ToolAnswer => ({ behavior: 'deny', message });
    if (!this.turn || this.turn.stop) return no('The turn was stopped.');
    // what does nothing by itself: its list, a skill of the project (each step of it is asked about)
    if (/^(TodoWrite|Skill)$/.test(tool)) return yes();
    // its plan, and what it wrote down of a long output
    const places = placesOf(tool, input, this.cwd, q.blocked_path);
    if (places.length && places.every((p) => this.itsOwn(p))) return yes();
    if (plans && kindOf(tool) === 'edit') return no(PLANNING);
    const call = this.told.describe(id, { tool, input, ...(q.blocked_path ? { leads: q.blocked_path } : {}), ...(q.agent_id ? { agent: q.agent_id } : {}) });
    const { sessionUpdate: _, ...step } = call;
    const ask = async (toolCall: AcpUpdate | Json, options: AcpPermissionRequest['options']): Promise<AcpPermissionReply> => this.to.ask({ toolCall: { ...toolCall, status: 'pending' } as unknown as AcpUpdate, options }, gone);
    const allowed = (r: AcpPermissionReply): boolean => r.outcome === 'selected' && r.optionId !== 'reject';
    if (tool === 'AskUserQuestion') {
      const questions = Array.isArray(input.questions) ? (input.questions as Json[]) : [];
      const r = await ask({ ...step, _meta: { toolName: tool, qwenInteractionKind: 'user_question', qwenQuestions: questions } }, ANSWER);
      if (!allowed(r) || !r.answers) return no(UNANSWERED);
      return yes({ answers: Object.fromEntries(questions.map((x, i) => [String(x.question), r.answers![String(i)] ?? ''])) });
    }
    if (tool === 'ExitPlanMode') {
      const plan = String(input.plan ?? '');
      const r = await ask({ ...step, title: 'ExitPlanMode', content: [{ type: 'content', content: { type: 'text', text: plan } }] }, PLAN);
      return allowed(r) ? yes() : no(REFUSED_PLAN);
    }
    const r = await ask(step, ALLOW);
    if (!allowed(r)) return no(quiet(this.way) ? REFUSED_ALONE : REFUSED);
    if (isAgentTool(tool)) {
      // its work belongs to this turn and to this folder: not in the background, not in a work tree of its own
      const { run_in_background: _b, isolation: _i, ...rest } = input;
      this.runs(id);
      return { behavior: 'allow', updatedInput: rest };
    }
    return yes();
  }

  /** the conversation is not used any more: its process ends, with what it started */
  async close(ms?: number): Promise<void> {
    this.closed = true;
    clearTimeout(this.idle);
    clearTimeout(this.later);
    const t = this.turn;
    if (t) this.cancel();
    await Promise.all([this.going, this.proc?.close(ms)]);
  }
}
