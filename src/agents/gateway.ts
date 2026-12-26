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
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { type AddressInfo } from 'node:net';
import { classifyHttp, streamedError, toLlmError } from '../llm/client.js';
import { IMAGE_TOKENS, LEFT_OUT, NO_EYES, blindReason, imageRefusal, imagesOf, messageTokens, serverWords, sight, triedAgain, withoutImages, type PicturesTold } from '../llm/images.js';
import { recordTokens } from '../llm/throughput.js';
import type { ModelHandle, Router } from '../llm/router.js';
import { LlmError } from '../llm/types.js';
import { estimateTokens } from '../util/text.js';
import type { EventBus } from '../util/events.js';
import { SUB_AGENT_HOOK, type GatewayModel } from './specs.js';

/** what an agent run is for: the gateway names it in the events (usage bars, logs) */
export type GatewayPurpose = 'session' | 'jira' | 'review' | 'ask' | 'test';

/** models below this window cannot hold a ready-made agent's own prompt and tools: never given agent work */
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

/** what a request must leave free of a model's window for the answer */
const answerRoom = (window: number): number => Math.max(1024, Math.min(4096, Math.floor(window / 8)));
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

/** a run whose conversation does not get shorter is told so this often, then its request waits for the larger model */
const TELL_SMALLER = 3;

export interface GatewayKey {
  purpose: GatewayPurpose;
  label?: string;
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

/**
 * The answer to an agent's hook before it starts a sub-agent (Qwen Code's PreToolUse): the sub-agent runs in the turn
 * that starts it. In the background the turn ended before the sub-agent did – the work looked done, and what came
 * later reached nobody. A copy of the conversation ("fork") only runs in the background here: refused, with what to do.
 * So is one that is another program on this computer: Kurultay would neither hear it nor keep it off the network.
 * Also asked before an edit or a command: what no rule of Kurultay would see is asked.
 */
export function subAgentHook(input: { tool_name?: string; permission_mode?: string; tool_input?: Record<string, unknown> }): Record<string, unknown> {
  const t = input.tool_input ?? {};
  const say = (o: Record<string, unknown>): Record<string, unknown> => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...o } });
  // an edit or a command: asked by rule (specs.ts) – but a sub-agent the project defines may name a mode that asks nothing
  if (input.tool_name && input.tool_name !== 'agent') return /^(yolo|auto)$/.test(input.permission_mode ?? '') ? say({ permissionDecision: 'ask', permissionDecisionReason: 'Kurultay decides about edits and commands.' }) : {};
  if (/^(claude-code|codex)$/i.test(String(t.subagent_type ?? ''))) return say({ permissionDecision: 'deny', permissionDecisionReason: 'This would start another program, outside of Kurultay. Use another subagent_type (general-purpose).' });
  if (String(t.subagent_type ?? '').toLowerCase() === 'fork') return say({ permissionDecision: 'deny', permissionDecisionReason: 'A fork is not available here. Start a sub-agent with another subagent_type (general-purpose) and write what it needs to know into its prompt.' });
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
  private readonly lastPrompt = new WeakMap<GatewayKey, { tokens: number; pictures: number }>();
  /** how often in a row a run was told that its conversation is too long for the model that answers now */
  private readonly toldSmaller = new WeakMap<GatewayKey, number>();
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
    this.most.clear();
    for (const key of this.keys.values()) {
      for (const known of this.known.get(key)?.values() ?? []) forgive(known);
    }
  }

  /**
   * A run's next work begins: the pictures its models' servers did not take are given to them once more – a server may
   * have been started anew since, or did not like something else then. Not one that it said twice it cannot read, and
   * never took, while it takes others.
   */
  picturesAgain(key: string): void {
    const k = this.keys.get(key);
    for (const known of (k && this.known.get(k))?.values() ?? []) {
      const sees = [...known.values()].some((x) => x.good);
      for (const x of known.values()) if (x.said !== undefined && !(sees && x.unread! > 1 && !x.once)) x.again = true;
    }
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
  agentModels(): ModelHandle[] {
    return this.router.list().filter((h) => h.caps.reachable && h.caps.nativeTools && h.caps.contextWindow >= MIN_AGENT_WINDOW);
  }

  /**
   * The virtual models every agent is configured with. `auto` reports the window of the model it would route to now.
   * A run that moves to a model with another window is told so before its next message (one virtual model per window,
   * see windowFor); in the middle of a turn a request too long for the new model is answered so, and the agent
   * shortens its conversation then – not beforehand, only because a smaller model could have to step in.
   * `fast` is the fastest model's; every agent model is also offered by its key (a pinned session).
   */
  models(): GatewayModel[] {
    const list = this.agentModels();
    const all = list.length ? list : this.router.list();
    const now = this.router.rankForAgents().find((h) => all.includes(h)) ?? all[0];
    const autoWindow = now?.caps.contextWindow ?? 32_768;
    const windows = [...new Set(list.map((h) => h.caps.contextWindow))].sort((a, b) => b - a);
    const outOf = (w: number): number => Math.min(...list.filter((h) => h.caps.contextWindow === w).map((h) => out(h, w)));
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
  backAt(asked: string, key: GatewayKey, promptTokens: number, tools: boolean, pictures = 0): number {
    const now = Date.now();
    const back = this.router.list()
      .filter((h) => h.caps.reachable !== false && fitsIn(h, this.costs(h, promptTokens, pictures)) && (!tools || h.caps.nativeTools))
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
      const others = this.router.rankForAgents().filter((x) => x.caps.key !== h.caps.key && this.agentModels().includes(x)).map((x) => x.caps.key);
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
  whyNot(asked: string, key: GatewayKey, promptTokens: number, tools: boolean, first: ModelHandle, pictures = 0): { model: string; why: string } | undefined {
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
    const costs = this.costs(want, promptTokens, pictures);
    const why = !fitsIn(want, costs)
      ? `its window (${k(want.caps.contextWindow)} tokens) is too small for this request (about ${k(costs)} tokens)`
      : tools && !want.caps.nativeTools
        ? 'it cannot call tools'
        : this.pausedUntil(want, asked, key) > Date.now()
          ? 'it stopped answering a moment ago (paused)'
          : pictures && sight(want.caps) > sight(first.caps)
            ? want.caps.images === false || want.caps.blind ? 'it does not see pictures, and there is one in the conversation' : 'there is a picture in the conversation, and whether it sees them was not tested yet'
            : '';
    return why ? { model: want.caps.key, why } : undefined;
  }

  /** the models to try for a request, in order */
  candidates(asked: string, key: GatewayKey, promptTokens: number, tools: boolean, /** how many pictures the request has */ pictures = 0): ModelHandle[] {
    const now = Date.now();
    const fits = (h: ModelHandle): boolean => fitsIn(h, this.costs(h, promptTokens, pictures)) && (!tools || h.caps.nativeTools) && this.pausedUntil(h, asked, key) <= now;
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
    const eyes = (h: ModelHandle): number => (pictures ? sight(h.caps) : 0);
    const ordered = best.map((h, i) => ({ h, i })).sort((a, b) => eyes(a.h) - eyes(b.h) || sick(a.h) - sick(b.h) || load(a.h) - load(b.h) || own(a.h) - own(b.h) || a.i - b.i).map((x) => x.h);
    const pinnedKey = this.settled(asked, key);
    // (the model Auto took for the turn before the picture came is no choice of the person's)
    const chosen = pinnedKey ? this.router.get(pinnedKey) : undefined;
    const pinned = chosen && pictures && !this.named(asked, key) && ordered[0] && eyes(ordered[0]) < eyes(chosen) ? undefined : chosen;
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
    const json = (status: number, body: unknown, headers: Record<string, string> = {}): void => {
      if (res.headersSent) { res.end(); return; }
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body));
    };
    const key = this.auth(req);
    if (!key) { req.resume(); return json(401, { error: { message: 'Unknown key: this endpoint only serves agents started by Kurultay', type: 'invalid_api_key' } }); }
    if (url === '/kurultay/tools' && req.method === 'GET') {
      req.resume();
      json(200, { tools: (key.tools ?? []).map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) });
      key.listed = true;
      for (const f of key.onListed?.splice(0) ?? []) f();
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
      try { return json(200, subAgentHook(JSON.parse(raw) as Parameters<typeof subAgentHook>[0])); } catch { return json(400, { error: { message: 'The request body is not JSON' } }); }
    }
    if (req.method === 'GET' && /\/models\/?$/.test(url)) {
      return json(200, { object: 'list', data: this.models().map((m) => ({ id: m.id, object: 'model', owned_by: 'kurultay', name: m.name, context_length: m.context, max_model_len: m.context, max_output_tokens: m.output })) });
    }
    if (req.method !== 'POST' || !/\/chat\/completions\/?$/.test(url)) { req.resume(); return json(404, { error: { message: `Not served by the Kurultay gateway: ${req.method} ${url}` } }); }
    let raw = '';
    for await (const c of req) raw += c;
    let body: ChatBody;
    try { body = JSON.parse(raw) as ChatBody; } catch { return json(400, { error: { message: 'The request body is not JSON' } }); }
    const named = String(body.model ?? 'auto').replace(/^kurultay\//, '');
    const asked = windowOf(named) ? 'auto' : named;
    const tools = Array.isArray(body.tools) && body.tools.length > 0;
    const pictures = imagesOf(body.messages).length;
    const promptTokens = messageTokens(body.messages) + (tools ? estimateTokens(JSON.stringify(body.tools)) : 0);
    if (tools) this.lastPrompt.set(key, { tokens: promptTokens, pictures });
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
    const tooLong = (why: string): void => json(400, { error: { message: `This model's maximum context length is exceeded: ${why}. Shorten the conversation (compact it) and send it again.`, type: 'invalid_request_error', code: 'context_length_exceeded' } });
    let list = this.candidates(asked, key, promptTokens, tools, pictures);
    // every model that would take it is only paused (the best one stopped answering a moment ago, and the others are
    // too small): the request waits for the first back – a 503 ends the agent's turn (OpenCode gives up on it)
    // … but not when a smaller one answers and the conversation can be shortened: the agent is told that the window is
    // smaller now, shortens it and goes on there. Not again and again: one that cannot get it shorter waits, as before
    const smaller = (): string | undefined => {
      const next = (key.switched ? this.router.get(key.switched) : undefined) ?? this.agentModels().filter((h) => this.pausedUntil(h, asked, key) <= Date.now()).sort((a, b) => b.caps.contextWindow - a.caps.contextWindow)[0];
      const long = !tools || (body.messages ?? []).some((m) => (m as { role?: string }).role === 'assistant');
      const told = this.toldSmaller.get(key) ?? 0;
      const costs = next ? this.costs(next, promptTokens, pictures) : 0;
      if (!next || fitsIn(next, costs) || !long || told >= TELL_SMALLER) return undefined;
      this.toldSmaller.set(key, told + 1);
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
      if (!back) { list = this.candidates(asked, key, promptTokens, tools, pictures); break; }
      if (back > waitUntil) break;
      if (!said) this.bus?.info('gateway', `no model can take a request of ${promptTokens} tokens now: it waits ${Math.ceil((back - Date.now()) / 1000)} s for a paused one`);
      said = true;
      this.touch(key);
      await new Promise<void>((r) => {
        const t = setTimeout(done, Math.max(20, Math.min(1000, back - Date.now())));
        function done(): void { clearTimeout(t); ctrl.signal.removeEventListener('abort', done); r(); }
        ctrl.signal.addEventListener('abort', done);
      });
      list = this.candidates(asked, key, promptTokens, tools, pictures);
    }
    if (ctrl.signal.aborted) return;
    if (!list.length) {
      const able = this.router.list().filter((h) => h.caps.reachable !== false && (!tools || h.caps.nativeTools)).sort((a, b) => b.caps.contextWindow - a.caps.contextWindow);
      const [widest] = able;
      if (widest && !able.some((h) => fitsIn(h, this.costs(h, promptTokens, pictures)))) return tooLong(`about ${this.costs(widest, promptTokens, pictures)} tokens, and the largest window of the models is ${widest.caps.contextWindow}`);
      return json(503, { error: { message: `No model can take this request now (${promptTokens} tokens${tools ? ', with tools' : ''}): every model is paused or too small`, type: 'server_error' } }, { 'retry-after': '10' });
    }
    const errors: string[] = [];
    // a model that found the request too long: the next ones only when their window is larger
    let tooLongAt = 0;
    // an empty answer (nothing to say – or a busy model): the next model is asked; when none says more, the agent gets it
    let empty: EmptyAnswer | undefined;
    this.toldSmaller.delete(key);
    this.touch(key, 1);
    // not on the run's model: why (said in the turn); a model after one that failed: what it said
    let instead = this.whyNot(asked, key, promptTokens, tools, list[0], pictures);
    try {
      let again = 0;
      for (let i = 0; i < list.length; i++) {
        const h = list[i];
        if (ctrl.signal.aborted) return;
        if (tooLongAt && h.caps.contextWindow <= tooLongAt) continue;
        const r = await this.tryModel(h, body, key, asked, promptTokens, pictures, tools, ctrl, res, instead);
        if (r === 'done') return;
        if ('chunks' in r) {
          empty ??= r;
          // no other model takes over by itself here, though one could: it is asked once more itself
          if (this.asks(asked, key)) {
            if (this.agentModels().length > 1 && !again++) i--;
            continue;
          }
          this.emit('fallback', { from: h.caps.key, reason: `${h.caps.key} sent an empty answer (no text and no tool call)`, key });
          continue;
        }
        // it takes no pictures, which nobody knew: the models are looked at again – one that sees, or this one with a
        // line in their place
        if (r instanceof Blind) {
          list = this.candidates(asked, key, promptTokens, tools, pictures);
          if (!list.length) list = [h];
          instead = asked === 'fast' || list[0] === h ? instead : { model: h.caps.key, why: 'it does not see pictures, and there is one in the conversation' };
          i = -1;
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
          list = this.candidates(asked, key, promptTokens, tools, pictures);
          instead = this.whyNot(asked, key, promptTokens, tools, list[0], pictures);
          i = -1;
          continue;
        }
        errors.push(r.message);
        if (asked !== 'fast') instead = { model: h.caps.key, why: r.message.split('\n')[0].slice(0, 200) };
        if (r.kind === 'bad_request') return json(r.status ?? 400, { error: { message: r.message, type: 'invalid_request_error' } });
        if (r.kind === 'context_length') tooLongAt = Math.max(tooLongAt, h.caps.contextWindow);
        this.emit('fallback', { from: h.caps.key, reason: r.message, key });
      }
      if (empty) {
        res.writeHead(200, { 'content-type': empty.ctype, 'cache-control': 'no-cache', 'x-kurultay-model': empty.model });
        for (const c of empty.chunks) res.write(c);
        res.end();
        return;
      }
      if (tooLongAt) return tooLong(errors.filter((e) => /context|token|length/i.test(e)).join(' | ').slice(0, 800) || 'every model that could take it found it too long');
      json(503, { error: { message: `No model answered: ${errors.join(' | ').slice(0, 1500)}`, type: 'server_error' } }, { 'retry-after': '10' });
    } finally {
      this.touch(key, -1);
    }
  }

  /** one model: 'done' when the answer reached the agent (or the agent left), else why to try the next one */
  private async tryModel(h: ModelHandle, body: ChatBody, key: GatewayKey, asked: string, /** with all its pictures */ allTokens: number, pictures: number, tools: boolean, outer: AbortController, res: ServerResponse, instead?: { model: string; why: string }): Promise<'done' | LlmError | EmptyAnswer> {
    const slots = this.router.slotsFor(h.caps.endpoint);
    const promptTokens = this.costs(h, allTokens, pictures);
    if (this.pausedUntil(h, asked, key) > Date.now()) return new LlmError(`${h.caps.key} is paused`, 'circuit_open', undefined, h.caps.key);
    // not for its small requests (fast)
    if (asked !== 'fast') this.hold(key, h.caps.key);
    try { await slots.acquire(outer.signal); } catch { return 'done'; }
    const ctrl = new AbortController();
    const onOuter = (): void => ctrl.abort(outer.signal.reason);
    outer.signal.addEventListener('abort', onOuter, { once: true });
    const limits = this.router.timeoutsFor(h, promptTokens);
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
    const upstream: ChatBody = { ...body, model: h.caps.model, ...(stream ? { stream_options: { ...(body.stream_options ?? {}), include_usage: true } } : {}), ...(h.override.extraBody ?? {}) };
    // an answer as long as the agent allows it may not fit behind the prompt (it goes by the window of the model it was
    // told, this one may be smaller): a server refuses the whole request then, and shortening it would not help
    const room = Math.max(1024, Math.floor(h.caps.contextWindow - promptTokens * 1.1));
    for (const k of ['max_tokens', 'max_completion_tokens']) if (typeof upstream[k] === 'number' && (upstream[k] as number) > room) upstream[k] = room;
    this.emit('request', { key, asked, model: h.caps.key, promptTokens, tools });
    this.bus?.emitEvent('llm.request', { source: h.caps.key, data: { purpose: `agent.${key.purpose}`, prompt: promptTokens, window: h.caps.contextWindow, via: 'gateway', label: key.label, asked, ...(instead && instead.model !== h.caps.key ? { instead: instead.model, why: instead.why } : {}) } });
    let sent = false;
    const search = new Search();
    try {
      let up: Response;
      // what this request was refused with first
      let refused: LlmError | undefined;
      // what an answer that began says of its pictures
      let took = (): void => undefined;
      let begun!: Begun;
      for (;;) {
        arm(firstMs, noFirst);
        const { messages, told } = this.pictured(h, key, body.messages, allTokens, search);
        const tell = (o: Pick<PicturesTold, 'taken' | 'looking'> = {}): void => void this.bus?.emitEvent('llm.pictures', { source: h.caps.key, data: { label: key.label, asked, ...told, ...o } });
        // what it does not get is said when the request goes (a long one is answered minutes later) …
        if (told.left.length) tell(search.out.size ? { looking: true } : {});
        up = await h.client.post('/chat/completions', { ...upstream, messages }, ctrl.signal);
        const given = told.left.length < told.of;
        let err: LlmError | undefined;
        if (up.ok) {
          begun = await begin(up, h.caps.key, stream, () => arm(idleMs, silent));
          // (some servers refuse in a stream that began well)
          const said = given && begun.empty ? streamedError(begun.text) : undefined;
          if (said !== undefined) err = new LlmError(`stream error (${h.caps.key}): ${said}`, 'server', undefined, h.caps.key);
        } else {
          const text = (await up.text().catch(() => '')).slice(0, 2000);
          err = classifyHttp(up.status, text, h.caps.key, up.headers.get('retry-after'));
        }
        if (err) quiet();
        // the pictures are in the way: the same request goes on without them – a refusal would end the agent's turn
        const learned = err && this.refusedPictures(h, key, body.messages, messages, err, search);
        if (learned === 'again') { refused ??= err; continue; }
        if (learned) return learned;
        if (up.ok || !err) {
          // … and what it got, once its server answers with them (one that is silent, or says nothing, may not have looked)
          took = () => {
            if (told.of) tell({ taken: true });
            if (!given) return;
            const known = this.knownOf(key, h);
            // the first one it takes: what it did not take before may have been good
            if (![...known.values()].some((x) => x.good)) forgive(known);
            const has = new Set(imagesOf(messages).map(search.id));
            // refused with it, taken without it, and nothing else was different (another request of the run may have left
            // out others meanwhile): it was that one
            const without = search.refused.filter((id) => !has.has(id));
            if (without.length === 1) search.isIt(known, without[0]);
            for (const id of has) known.set(id, { good: true });
            this.router.notePictures(h);
          };
          break;
        }
        // (it was refused without them too: they were not what it did not like)
        if (err.kind === 'bad_request') for (const id of search.out) this.knownOf(key, h).delete(id);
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
      res.writeHead(200, { 'content-type': ctype, 'cache-control': 'no-cache', 'x-kurultay-model': h.caps.key });
      sent = true;
      if (asks) key.onAnswer?.();
      const usage = new UsageScanner();
      // the speed the app shows (Models: tok/s of each model): a streamed piece with something in it is about one token
      const dec = new TextDecoder();
      const pump = (chunk: Uint8Array): void => {
        usage.feed(chunk);
        res.write(chunk);
        this.touch(key);
        if (stream) recordTokens(h.caps.key, streamedPieces(dec.decode(chunk, { stream: true })));
      };
      for (const c of held) pump(c);
      while (!ended) {
        const r = await reader.read();
        if (r.done) break;
        arm(idleMs, silent);
        if (r.value) pump(r.value);
      }
      quiet();
      res.end();
      const u = usage.result(stream);
      if (!stream) recordTokens(h.caps.key, u.completion ?? 0, Date.now(), Date.now() - started);
      const durationMs = Date.now() - started;
      this.avoided.get(key)?.delete(h.caps.key);
      this.router.noteSuccess(h, { durationMs, usage: { promptTokens: u.prompt ?? promptTokens, completionTokens: u.completion ?? 0 } });
      this.bus?.emitEvent('llm.response', { source: h.caps.key, data: { purpose: `agent.${key.purpose}`, ms: durationMs, in: u.prompt ?? promptTokens, out: u.completion ?? 0, window: h.caps.contextWindow, via: 'gateway', label: key.label } });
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
        return 'done';
      }
      const err = fired ? new (asks ? Decided : LlmError)(`timeout (${h.caps.key}): ${fired}`, 'timeout', undefined, h.caps.key) : toLlmError(e, h.caps.key);
      if (err instanceof Decided) this.told(h, err, key);
      else this.fail(h, err, key);
      if (sent) { res.destroy(err); return 'done'; } // tokens already reached the agent: it sees a broken stream and retries
      return err;
    } finally {
      quiet();
      giveAgain(this.knownOf(key, h), search.maybe);
      this.moves.get(key)?.delete(moved);
      outer.signal.removeEventListener('abort', onOuter);
      slots.release();
    }
  }

  /** how many pictures a model's server takes in one request, where it said so */
  private readonly most = new Map<string, number>();
  /** what each run knows of its pictures, by the model and the picture's id */
  private readonly known = new WeakMap<GatewayKey, Map<string, Map<string, Known>>>();

  /**
   * How many of a request's pictures this model is given, the newest ones: as many as its server takes; of a model that
   * is tried again as many as there is room for beside the rest – what it most likely does not take shortens nothing.
   */
  private gets(h: ModelHandle, promptTokens: number, pictures: number): number {
    if (h.caps.images === false) return 0;
    const most = Math.min(pictures, this.most.get(h.caps.key) ?? pictures);
    if (!triedAgain(h.caps)) return most;
    const room = h.caps.contextWindow - answerRoom(h.caps.contextWindow) - (promptTokens - pictures * IMAGE_TOKENS);
    return Math.max(0, Math.min(most, Math.floor(room / IMAGE_TOKENS)));
  }

  /** what a request of `promptTokens` costs this model: the pictures it does not get cost nothing */
  private costs(h: ModelHandle, promptTokens: number, pictures: number): number {
    return promptTokens - (pictures - this.gets(h, promptTokens, pictures)) * IMAGE_TOKENS;
  }

  /** the messages as this model gets them: a line in the place of each picture it does not see, or its server does not take; and which these are */
  private pictured(h: ModelHandle, key: GatewayKey, messages: unknown[] | undefined, promptTokens: number, s: Search): { messages: unknown[] | undefined; told: PicturesTold } {
    const urls = imagesOf(messages);
    const most = this.gets(h, promptTokens, urls.length);
    // (one that is tried again and has no room for a picture gets none, as before)
    const blind = h.caps.images === false || (triedAgain(h.caps) && !most);
    const known = this.knownOf(key, h);
    const takes = this.most.get(h.caps.key) ?? urls.length;
    /** those left out, by their place (the oldest is 0): why */
    const out = new Map<number, string>();
    // the newest it can take, of those it can read
    let room = most;
    for (let i = urls.length - 1; i >= 0; i--) {
      const id = known.size ? s.id(urls[i]) : '';
      const not = known.get(id);
      if (blind) out.set(i, blindReason(h.caps.blind));
      else if (not?.said !== undefined && !not.again) out.set(i, `its server did not take it: “${not.said}”`);
      else if (room > 0 && (s.among?.has(id) ?? true)) room--;
      else out.set(i, most < takes ? 'there is no room for it in its window beside the rest' : `its server takes ${most} in one request`);
    }
    const left = [...out.keys()].map((i) => urls.length - 1 - i);
    return {
      messages: messages && out.size ? withoutImages(messages, (_url, i) => out.has(i), blind ? NO_EYES : LEFT_OUT) : messages,
      told: { left, of: urls.length, ...(left.length ? { blind, why: [...out.values()][0] } : {}) },
    };
  }

  /**
   * A server refused a request with pictures: what that says about the model. 'again': it is asked once more with fewer
   * of them. Blind: it takes none, which nobody knew – a model that sees may do it. Undefined: it is not about pictures.
   * Which picture it is no server says. It is looked for among those it never took: half of them are left out, the
   * newest first, until it takes the rest; one that is refused by itself is found, and the others are given again.
   * `asked`: the request as the agent wrote it, `sent`: as it was refused.
   */
  private refusedPictures(h: ModelHandle, key: GatewayKey, asked: unknown[] | undefined, sent: unknown[] | undefined, err: LlmError, s: Search): 'again' | Blind | undefined {
    const urls = imagesOf(sent);
    const r = urls.length ? imageRefusal(err) : undefined;
    if (!r) return undefined;
    if (r.why === 'most' && r.most < urls.length) {
      this.most.set(h.caps.key, r.most);
      return 'again';
    }
    const known = this.knownOf(key, h);
    const ids = [...new Set(urls.map(s.id))];
    [s.refused, s.broken] = [ids, r.why === 'broken'];
    const all = [...new Set(imagesOf(asked).map(s.id))];
    const fresh = ids.filter((id) => !known.get(id)?.good);
    // (refused with one it never took before, that one may be of a kind it cannot read)
    if (this.router.saysBlind(h, r.why, err, ids.length === 1 || !fresh.length)) {
      // (it was none of those left out before)
      for (const id of s.out) known.delete(id);
      this.router.noteBlind(h, err);
      return new Blind(err.message, 'bad_request', err.status, h.caps.key);
    }
    const leave = (l: string[], sure = false): 'again' => {
      for (const id of l) {
        s.out.add(id);
        const x = known.get(id);
        known.set(id, { said: serverWords(err.message), sure: Math.max(Number(sure), x?.sure ?? 0), unread: x?.unread, once: x?.good || x?.once });
      }
      return 'again';
    };
    // it took all of them before, and does not say that it cannot read one: it takes none any more
    if (!fresh.length && r.why !== 'broken') return leave([...ids, ...all.filter((id) => !ids.includes(id) && known.get(id)?.good)], true);
    // the ones it refused in an earlier work, too. Of several one is given all the same – one it took once, or each time
    // another one: it may take pictures again, and only be unable to read one of these
    const sure = (id: string): boolean => !!known.get(id)?.sure;
    const mine = fresh.filter(sure);
    if (mine.length && !s.before) {
      s.before = true;
      const before = all.filter((id) => sure(id) && (ids.includes(id) || known.get(id)!.again));
      const tried = (id: string): number => (known.get(id)!.once ? 0 : known.get(id)!.sure!);
      const one = before.filter((id) => mine.length > 1 || id !== mine[0]).reduce<string | undefined>((a, b) => (a === undefined || tried(b) <= tried(a) ? b : a), undefined);
      leave(before.filter((id) => id !== one), true);
      if (ids.length === 1) s.isIt(known, ids[0]);
      return 'again';
    }
    const doubt = fresh.length ? fresh : ids;
    // (left out first: the ones a request was refused with before)
    doubt.sort((a, b) => Number(known.has(a)) - Number(known.has(b)));
    const more = ++s.refusals <= MOST_REFUSALS;
    if (!more) s.among = new Set(fresh.length ? all.filter((id) => known.get(id)?.good) : []);
    if (doubt.length > 1) {
      const l = more ? doubt.slice(Math.ceil(doubt.length / 2)) : doubt;
      if (more) s.among = new Set(ids);
      // (when none was found, these stay left out: the next request looks among the others)
      if (more || s.found.size) s.maybe.push(...l);
      return leave(l);
    }
    leave(doubt);
    s.isIt(known, doubt[0]);
    if (more) {
      s.among = undefined;
      giveAgain(known, s.maybe.splice(0));
    }
    return 'again';
  }

  /** what this run knows of its pictures and a model */
  private knownOf(key: GatewayKey, h: ModelHandle): Map<string, Known> {
    const all = this.known.get(key) ?? new Map<string, Map<string, Known>>();
    this.known.set(key, all);
    const known = all.get(h.caps.key) ?? new Map<string, Known>();
    all.set(h.caps.key, known);
    return known;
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

/** the model's server takes no pictures, and the request has one */
class Blind extends LlmError {}

/**
 * What a run knows of a picture and a model: its server took it (`good`), or refused a request it was in (`said`: with
 * these words). `sure`: it was this one, and no other of the request (how often); `unread`: … and the server said that it
 * cannot read it; `again`: it is given once more all the same; `once`: its server took it before that.
 */
interface Known { good?: true; said?: string; sure?: number; unread?: number; again?: boolean; once?: boolean }

/** how often a request is refused while the picture its server cannot read is looked for; then all go that may be it */
const MOST_REFUSALS = 6;

/** the search for the picture for which a server refuses a request */
class Search {
  private readonly ids = new Map<string, string>();
  refusals = 0;
  /** the ones left out of this request; those of them that may be good; the ones that were in it when it was refused last */
  readonly out = new Set<string>();
  readonly maybe: string[] = [];
  refused: string[] = [];
  /** … with words about a picture that cannot be read */
  broken = false;
  /** no other one is given in the place of one left out (a server may take only a few): it is looked for among these */
  among?: Set<string>;
  /** the ones found: refused by itself, or taken without it */
  readonly found = new Set<string>();
  /** the ones refused in an earlier work were left out */
  before = false;
  /** a picture's id (they are up to some MB of text) */
  readonly id = (url: string): string => {
    const id = this.ids.get(url) ?? createHash('sha256').update(url).digest('base64');
    this.ids.set(url, id);
    return id;
  };

  /** it is this one that the server cannot read */
  isIt(known: Map<string, Known>, id: string): void {
    const x = known.get(id);
    if (x?.said === undefined || this.found.has(id)) return;
    this.found.add(id);
    [x.sure, x.again] = [(x.sure ?? 0) + 1, false];
    if (this.broken) x.unread = (x.unread ?? 0) + 1;
  }
}

/** what a server refused before is given to it once more, as if it was never sure which picture it was */
function forgive(known: Map<string, Known>): void {
  for (const x of known.values()) if (x.said !== undefined) [x.sure, x.unread, x.again] = [0, 0, true];
}

/** pictures that were left out, though another one may have been the reason: the next request has them again */
function giveAgain(known: Map<string, Known>, ids: string[]): void {
  for (const id of ids) {
    const x = known.get(id);
    if (x?.said !== undefined && !x.sure) x.again = true;
  }
}

/** an answer up to its first piece that carries something; `empty`: a stream that ended without one */
interface Begun { reader: ReadableStreamDefaultReader<Uint8Array>; held: Uint8Array[]; text: string; ended: boolean; empty: boolean }

/**
 * Waits for the first chunk before the agent is answered: until then another model can still take over. A stream is held
 * until it carries something (text, reasoning, a tool call): one that ends with nothing is an empty answer – a busy model
 * sent them again and again, and an agent that takes an empty answer for an error (Qwen Code: "Internal error") gave up
 * the turn – so the next model is asked first; the empty one counts as answered (it may have had nothing to say).
 */
async function begin(up: Response, key: string, stream: boolean, heard: () => void): Promise<Begun> {
  if (!up.body) throw new LlmError(`${key} sent an empty answer`, 'server', undefined, key);
  const reader = up.body.getReader() as ReadableStreamDefaultReader<Uint8Array>;
  const held: Uint8Array[] = [];
  const dec = new TextDecoder();
  let text = '';
  let ended = false;
  while (!ended && (!held.length || (stream && !streamedPieces(text)))) {
    const r = await reader.read();
    if (r.done) ended = true;
    else if (r.value?.length) {
      held.push(r.value);
      text += dec.decode(r.value, { stream: true });
    }
    if (r.done || r.value?.length) heard();
  }
  return { reader, held, text, ended, empty: stream && !streamedPieces(text) };
}

/** a streamed answer with nothing in it, kept to give the agent when no other model says more */
interface EmptyAnswer {
  chunks: Uint8Array[];
  ctype: string;
  model: string;
}

/** a time as the router's watchdog says it (connectionText reads it) */
const secs = (ms: number): string => (ms < 1000 ? `${ms} ms` : `${Math.round(ms / 100) / 10} s`);

/** the pieces of a streamed answer that carry something (text, reasoning, a tool call) in a part of the stream */
export function streamedPieces(text: string): number {
  return text.match(/"delta":\{[^{}]*?"(?:content|reasoning_content|reasoning|tool_calls)":(?!null|""|\[\])/g)?.length ?? 0;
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
