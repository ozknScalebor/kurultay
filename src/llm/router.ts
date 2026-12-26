import { ALL_ROLES, DEFAULT_CONFIG, primaryModelOf, type KurultayConfig, type LlmConfig, type ModelOverride, type Role } from '../config.js';
import { RateLimiter, Semaphore, errorMessage, sleep } from '../util/async.js';
import type { EventBus } from '../util/events.js';
import { OpenAICompatClient, clientFor } from './client.js';
import { IMAGE_TOKENS, NO_EYES, blindReason, chatTokens, imageRefusal, leftOut, serverFailed, serverWords, sight, triedAgain, type ImageRefusal, type PicturesTold } from './images.js';
import { PictureMemory, PictureSearch, pictureId, roomBeside, whyOut, type Out } from './picture-search.js';
import type { ModelStats } from './stats.js';
import { defaultCapabilities, NON_CHAT_MODEL, type ModelCapabilities } from './models.js';
import { knownContextWindow } from './known-windows.js';
import { LlmError, type ChatMessage, type ChatRequest, type ChatResult } from './types.js';
import { presetBody, presetFor, type SamplingPreset } from './presets.js';

interface Health {
  consecutiveFailures: number;
  circuitOpenUntil: number;
  successes: number;
  failures: number;
  /** exponentially-weighted latency per completion token, ms */
  ewmaMsPerToken: number;
  /** timeouts in a row (drives the quarantine length) */
  consecutiveTimeouts: number;
  timeouts: number;
  lastError?: string;
  /** when the last failure counted against it happened (ms) */
  failedAt?: number;
}

/** Roles the main model is preferred for; reviews and judging stay with the other models. */
const PRIMARY_ROLES = new Set<Role>(['coder', 'planner']);
const NO_MODELS: ReadonlySet<string> = new Set();

/** Short structured answers that do not need hidden reasoning (see Router.quickThinking). */
const QUICK_PURPOSE = /^(plan\.(draft|judge)|localize\.|summary\.|analyze\.|condense$|ask\.chair$|toolshim$|commit\.message$|branch\.name$)/;
/** what a model gets for an answer it only thought about until it was cut: enough to come to its end, whatever little was asked for */
const THOUGHT_OUT = 8192;
/** answers of a line or a few: one that is cut is a thought (its start is not marked where the model's template began it) */
const ONE_LINER = /^(commit\.message|branch\.name)$/;

export interface ModelHandle {
  caps: ModelCapabilities;
  client: OpenAICompatClient;
  override: ModelOverride;
  health: Health;
  /** publisher-recommended sampling for this model (undefined = server defaults) */
  preset?: SamplingPreset;
  /** the server rejected the preset's extra sampling fields once */
  presetRejected?: boolean;
  /**
   * Learned output headroom: a model whose structured answers were cut off (typically a
   * reasoning model spending the budget on hidden thinking) starts later requests with
   * this multiple of the requested max_tokens instead of being cut and asked again.
   */
  outputBoost?: number;
  /** the server rejected chat_template_kwargs / reasoning_effort */
  thinkOffRejected?: boolean;
}

export interface RouteOptions {
  role?: Role;
  /** try these model keys first, in order */
  prefer?: string[];
  /** never use these model keys */
  exclude?: string[];
  /** only use exactly these model keys (no other fallback) */
  only?: string[];
  /** fail over to other models when the preferred ones are exhausted (default true) */
  fallback?: boolean;
  /** attempts per model for retryable errors (default 3) */
  attemptsPerModel?: number;
  /** when every model is unreachable, keep waiting up to this long for recovery (default 10 min) */
  recoveryWaitMs?: number;
  /** base delay of the exponential retry backoff (default 1000 ms) */
  retryBaseMs?: number;
  /** first wait between recovery rounds, doubled each round up to 60 s (default 5 s) */
  recoveryIntervalMs?: number;
}

export interface RouterStats {
  key: string;
  active: number;
  queued: number;
  limit: number;
  successes: number;
  failures: number;
  circuitOpen: boolean;
  timeouts: number;
  lastError?: string;
}

const CIRCUIT_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 30_000;

/**
 * Model pool + router: per-endpoint concurrency slots, retry with exponential
 * backoff, circuit breaker, role/load-aware model selection and automatic
 * fallback to other models (or waiting for recovery when all are down).
 */
/** the answer length the speed band measures the difference on (the probe's msPerToken uses it too) */
const TYPICAL_ANSWER_TOKENS = 800;
/** a model is only out of the speed band when it takes this much longer on a typical answer */
const BAND_MIN_GAP_MS = 10_000;

export class Router {
  readonly models = new Map<string, ModelHandle>();
  private readonly endpointSlots = new Map<string, Semaphore>();
  /** requests-per-minute limiters by endpoint name (endpoints behind one key share one) */
  private readonly rpm = new Map<string, RateLimiter>();
  /** endpoints that answered "too many requests": the parallel requests they were set to, and how far back they came */
  private readonly eased = new Map<string, { ceiling: number; at: number; ok: number }>();

  constructor(
    readonly config: KurultayConfig,
    private readonly bus?: EventBus,
  ) {
    this.speedBand = config.orchestrator?.speedBand ?? 3;
  }

  /** Register models from probe results (or discovered ids with default caps). */
  register(caps: ModelCapabilities[]): void {
    for (const c of caps) {
      const ep = this.config.endpoints.find((e) => e.name === c.endpoint);
      if (!ep || ep.disabled) continue;
      // capabilities.json may be older than the config: honour the endpoint's model whitelist
      if (ep.models?.length && !ep.models.includes(c.model)) continue;
      const own = this.config.models[c.key] ?? this.config.models[c.model] ?? {};
      // endpoint-wide roles (the helper section) apply unless the model sets its own
      const override: ModelOverride = ep.roles?.length ? { roles: ep.roles, rolesOnly: ep.rolesOnly, ...own } : own;
      if (override.disabled) continue;
      const merged: ModelCapabilities = {
        ...c,
        contextWindow: override.contextWindow ?? c.contextWindow,
        maxOutputTokens: override.maxOutputTokens ?? c.maxOutputTokens,
        nativeTools: override.nativeTools ?? c.nativeTools,
        images: override.images ?? c.images,
        roleScores: override.roles
          ? (Object.fromEntries(ALL_ROLES.map((r) => [r, override.roles!.includes(r) ? 1 : Math.min(0.2, c.roleScores[r])])) as Record<Role, number>)
          : c.roleScores,
      };
      this.models.set(c.key, {
        caps: merged,
        client: clientFor(ep, override),
        override,
        preset: override.preset === false || this.config.llm.samplingPresets === false ? undefined : presetFor(c.model),
        health: { consecutiveFailures: 0, circuitOpenUntil: 0, successes: 0, failures: 0, ewmaMsPerToken: 0, consecutiveTimeouts: 0, timeouts: 0 },
      });
      if (ep.requestsPerMinute && ep.requestsPerMinute > 0 && !this.rpm.has(ep.name)) {
        // one limiter per provider key: a free tier counts every model of the key together
        const same = this.config.endpoints.find((o) => o.name !== ep.name && this.rpm.has(o.name) && o.baseUrl === ep.baseUrl && (o.apiKey ?? '') === (ep.apiKey ?? ''));
        this.rpm.set(ep.name, same ? this.rpm.get(same.name)! : new RateLimiter(ep.requestsPerMinute));
      }
      if (!this.endpointSlots.has(ep.name)) {
        // no limit but the one the settings name: a server queues what it cannot do at once, and knows better what that is
        this.endpointSlots.set(ep.name, new Semaphore(ep.maxConcurrency && ep.maxConcurrency > 0 ? ep.maxConcurrency : Infinity));
      }
    }
  }

  /** Discover models from endpoints when no probe results exist. */
  async discover(signal?: AbortSignal): Promise<ModelCapabilities[]> {
    const out: ModelCapabilities[] = [];
    await Promise.all(
      this.config.endpoints
        .filter((e) => !e.disabled)
        .map(async (ep) => {
          let ids: Array<{ id: string; contextWindow?: number }> = ep.models?.length ? ep.models.map((id) => ({ id })) : [];
          if (!ids.length) {
            try {
              ids = await new OpenAICompatClient(ep).listModels(signal);
            } catch (e) {
              this.bus?.warn('router', `${ep.name}: could not list models – ${(e as Error).message}`);
            }
          }
          for (const m of ids) {
            if (NON_CHAT_MODEL.test(m.id)) continue; // embedding / reranker models cannot chat
            const c = defaultCapabilities(m.id, ep.name);
            if (m.contextWindow) c.contextWindow = m.contextWindow;
            out.push(c);
          }
        }),
    );
    return out;
  }

  list(): ModelHandle[] {
    return [...this.models.values()];
  }

  get size(): number {
    return this.models.size;
  }

  get(key: string): ModelHandle | undefined {
    return this.models.get(key);
  }

  slotsFor(endpoint: string): Semaphore {
    let s = this.endpointSlots.get(endpoint);
    if (!s) {
      s = new Semaphore(Infinity);
      this.endpointSlots.set(endpoint, s);
    }
    return s;
  }

  /** Total parallel capacity across all endpoints. */
  totalCapacity(): number {
    let n = 0;
    for (const s of this.endpointSlots.values()) n += s.limit;
    return Math.max(1, n);
  }

  stats(): RouterStats[] {
    const now = Date.now();
    return this.list().map((h) => {
      const s = this.slotsFor(h.caps.endpoint);
      return {
        key: h.caps.key,
        active: s.inUse,
        queued: s.queued,
        limit: s.limit,
        successes: h.health.successes,
        failures: h.health.failures,
        circuitOpen: h.health.circuitOpenUntil > now,
        timeouts: h.health.timeouts,
        lastError: h.health.lastError,
      };
    });
  }

  private available(h: ModelHandle, now = Date.now(), ignoreReserved = false): boolean {
    return h.caps.reachable && h.health.circuitOpenUntil <= now && (ignoreReserved || !this.reserved().has(h.caps.key));
  }

  /**
   * Models kept for other work: never chosen here while they are in the set (the desktop app keeps
   * the model a Jira issue works on for it). A model that becomes reserved while it is used is left
   * like a failed one – the work goes on on another model; when every allowed model is reserved,
   * chat() waits until one is free again.
   */
  reserved: () => ReadonlySet<string> = () => NO_MODELS;

  /** The model this work runs on, chosen by the user: first for every role, the others only as backups. */
  pinned: string | undefined;

  /**
   * A model that is known not to answer (a test, or other work, found it silent at `since`):
   * paused as after a timeout that happened then, so the work starts on the others and tries it
   * again when the pause is over instead of waiting for it first.
   */
  markSilent(key: string, since = Date.now()): void {
    const h = this.models.get(key);
    const until = since + this.llm.timeoutCooldownMs;
    if (!h || until <= Date.now()) return;
    h.health.circuitOpenUntil = Math.max(h.health.circuitOpenUntil, until);
    this.bus?.info('router', `${key} did not answer a moment ago; not used for ${Math.ceil((until - Date.now()) / 1000)} s, then tried again`);
  }

  /** Score for picking a model for a role, discounted by current load. */
  /** learned per-role quality (set by createApp; tests run without) */
  learned: ModelStats | undefined;

  /** Record how a model did in a role (verified code, usable plan/review …). */
  recordOutcome(key: string, role: Role, ok: boolean | number): void {
    if (!this.models.has(key)) return;
    this.learned?.record(key, role, ok);
    this.bus?.emitEvent('model.outcome', { source: key, data: { role, ok } });
  }

  private score(h: ModelHandle, role: Role | undefined, withLoad = true): number {
    const prior = role ? h.caps.roleScores[role] ?? 0.5 : 0.5;
    // probe score is the prior; real outcomes (stats) move it
    const base = role && this.learned ? this.learned.quality(h.caps.key, role, prior) : prior;
    const s = this.slotsFor(h.caps.endpoint);
    const load = withLoad ? (s.inUse + s.queued) / Math.max(1, s.limit) : 0;
    const reliability = (h.health.successes + 1) / (h.health.successes + h.health.failures + 2);
    const pinned = this.isPinned(h) ? 100 : 1;
    return base * (0.55 + 0.45 * reliability) * (1 / (1 + 0.6 * load)) * (this.isPrimary(h) && role && PRIMARY_ROLES.has(role) ? 1.6 : 1) * pinned;
  }

  /**
   * The main model: the one marked primary, else the first model of the first server – as the app shows it (the
   * screens save a plain list: no model was preferred, and a slightly faster backup that took the agent's small
   * requests got ahead of the one the app calls primary).
   */
  isPrimary(h: ModelHandle): boolean {
    const p = primaryModelOf(this.config);
    return !!h.override.primary || (!!p && (h.caps.key === p || h.caps.model === p));
  }

  /**
   * Rank candidate models for a request.
   * `minContext` filters out models whose window cannot hold the prompt.
   */
  rank(role?: Role, opts: { exclude?: string[]; only?: string[]; minContext?: number; includeUnavailable?: boolean; /** the work the reserved models are kept for asks */ ignoreReserved?: boolean } = {}): ModelHandle[] {
    const now = Date.now();
    const list = this.list()
      .filter((h) => (opts.only ? opts.only.includes(h.caps.key) : true))
      .filter((h) => !opts.exclude?.includes(h.caps.key))
      .filter((h) => opts.includeUnavailable || this.available(h, now, opts.ignoreReserved))
      .filter((h) => !opts.minContext || h.caps.contextWindow >= opts.minContext)
      .sort((a, b) => this.score(b, role) - this.score(a, role));
    // rolesOnly models (helpers) only do their own roles – unless nothing else is left
    if (!role) return list;
    const allowed = list.filter((h) => this.allows(h, role));
    // the proper models were excluded on purpose (e.g. the authors of the code under review):
    // a helper must not step in for them
    if (!allowed.length && opts.exclude?.length && this.list().some((h) => opts.exclude!.includes(h.caps.key) && this.allows(h, role))) return [];
    const ranked = allowed.length ? allowed : list;
    // a model far slower than the role's best only gets work the faster ones failed: work spread
    // over every model still ends when its slowest share is done ("The Tail at Scale")
    if (!this.speedBand) return ranked;
    const ref = this.bandRef(role);
    return [...ranked.filter((h) => this.within(h, ref)), ...ranked.filter((h) => !this.within(h, ref))];
  }

  /**
   * The models for an agent's work, in the order Auto takes them of those as free as each other: the primary one, then
   * the fastest (never measured: after the measured ones, in the order of rank()).
   */
  rankForAgents(): ModelHandle[] {
    const ms = (h: ModelHandle): number => this.msPerToken(h) ?? Number.MAX_VALUE;
    return this.rank('coder', { ignoreReserved: true }).map((h, i) => ({ h, i }))
      .sort((a, b) => Number(this.isPrimary(b.h)) - Number(this.isPrimary(a.h)) || ms(a.h) - ms(b.h) || a.i - b.i).map((x) => x.h);
  }

  /** The role's best model by quality alone (not by its current load): the speed band's measure. */
  private bandRef(role: Role): ModelHandle | undefined {
    const now = Date.now();
    const list = this.list().filter((h) => this.available(h, now));
    const allowed = list.filter((h) => this.allows(h, role));
    return (allowed.length ? allowed : list).sort((a, b) => this.score(b, role, false) - this.score(a, role, false))[0];
  }

  /**
   * Within the band: not `speedBand` times slower than `ref`, or the difference is too small to
   * matter – under BAND_MIN_GAP_MS on a typical answer (milliseconds of jitter on a fast local
   * server make no model slow).
   */
  private within(h: ModelHandle, ref: ModelHandle | undefined): boolean {
    const a = this.msPerToken(h);
    const b = ref && this.msPerToken(ref);
    return !a || !b || a <= this.speedBand * b || (a - b) * TYPICAL_ANSWER_TOKENS < BAND_MIN_GAP_MS;
  }

  /** the model the person chose for this work */
  private isPinned(h: ModelHandle): boolean {
    return !!this.pinned && (h.caps.key === this.pinned || h.caps.model === this.pinned);
  }

  /** May this model take work of this role? (rolesOnly restricts it to its pinned roles) */
  allows(h: ModelHandle, role: Role): boolean {
    return !h.override.rolesOnly || !!h.override.roles?.includes(role);
  }

  /** Pick up to n distinct models for a role, spreading across endpoints first. */
  /**
   * Speed band: a model this many times slower than the best model of the role is left out of
   * the steps that wait for every participant (plan drafts, race, reviews, judges, the analysis'
   * summaries) and comes last in rank() – the slowest member sets the pace of such a step
   * ("The Tail at Scale"). 0 = off. The orchestrator turns it
   * off to escalate to the slower (often stronger) models when the fast ones failed.
   */
  speedBand: number;
  /** how long chat() keeps waiting when every model is unreachable (default 10 min; RouteOptions.recoveryWaitMs wins) */
  recoveryWaitMs = 10 * 60_000;
  /** longest wait between two recovery rounds (default 60 s) */
  recoveryMaxIntervalMs = 60_000;
  /** how often chat() looks again while every allowed model is reserved */
  reservedPollMs = 3000;
  /** since when no model has answered (set when every model failed, cleared by the next answer) */
  outageSince: number | undefined;

  /**
   * Expected milliseconds per output token including the wait for the first token: the live
   * average once a model has answered a few requests, the probe's numbers before that.
   * undefined = unknown (never measured).
   */
  msPerToken(h: ModelHandle): number | undefined {
    if (h.health.successes >= 3 && h.health.ewmaMsPerToken > 0) return h.health.ewmaMsPerToken;
    if (h.caps.tokensPerSec > 0) return (h.caps.ttftMs + (800 * 1000) / h.caps.tokensPerSec) / 800;
    return undefined;
  }

  /** Is the model within the speed band of the role's best model? Unmeasured models are. */
  inSpeedBand(h: ModelHandle, role: Role): boolean {
    return !this.speedBand || this.within(h, this.bandRef(role));
  }

  /**
   * Pick up to n distinct models for a role, spreading across endpoints first. Models outside
   * the speed band are left out; with `strictBand` none of them is used even when that leaves
   * nobody, otherwise the band is ignored when it would leave nobody.
   */
  pick(role: Role, n: number, exclude: string[] = [], opts: { strictBand?: boolean } = {}): ModelHandle[] {
    const all = this.rank(role, { exclude });
    const fast = all.filter((h) => this.inSpeedBand(h, role));
    const ranked = fast.length || opts.strictBand ? fast : all;
    const chosen: ModelHandle[] = [];
    const usedEndpoints = new Set<string>();
    for (const h of ranked) {
      if (chosen.length >= n) break;
      if (!usedEndpoints.has(h.caps.endpoint)) {
        chosen.push(h);
        usedEndpoints.add(h.caps.endpoint);
      }
    }
    for (const h of ranked) {
      if (chosen.length >= n) break;
      if (!chosen.includes(h)) chosen.push(h);
    }
    return chosen;
  }

  best(role: Role, exclude: string[] = []): ModelHandle | undefined {
    return this.rank(role, { exclude })[0];
  }

  private get llm(): LlmConfig {
    return { ...DEFAULT_CONFIG.llm, ...(this.config.llm ?? {}) };
  }

  /**
   * Sampling for one request. Precedence: the model's configured temperature/extraBody >
   * the publisher preset (agentic calls only) > the caller's temperature.
   */
  samplingFor(h: ModelHandle, req: ChatRequest): { temperature?: number; body?: Record<string, unknown>; noThink: boolean } {
    const p = h.preset;
    const usePreset = !!p && !!req.agentic;
    const temperature = h.override.temperature ?? (usePreset && p!.temperature !== undefined ? p!.temperature : req.temperature);
    let body = usePreset && !h.presetRejected ? presetBody(p!) : undefined;
    const quick = this.quickThinking(h, req);
    if (quick) body = { ...body, ...quick };
    return { temperature, body: body && Object.keys(body).length ? body : undefined, noThink: (!!p?.hybridThinking && h.override.thinking !== true) || (!!quick && !!p?.hybridThinking) };
  }

  /**
   * Request fields that switch hidden reasoning off for a short structured answer.
   * `chat_template_kwargs.enable_thinking` is read by the Qwen3 / GLM chat templates in
   * vLLM, SGLang and llama.cpp (llama-server); `thinking.type` by GLM's own API (Z.AI,
   * BigModel); `reasoning_effort` by gpt-oss. Servers or
   * templates that do not know them ignore them; a server that rejects them is
   * remembered and asked without them.
   */
  quickThinking(h: ModelHandle, req: ChatRequest): Record<string, unknown> | undefined {
    if (req.agentic || h.thinkOffRejected || h.override.thinking === true || this.llm.quickStructured === false) return undefined;
    if (!QUICK_PURPOSE.test(req.purpose ?? '')) return undefined;
    const id = h.caps.model.toLowerCase();
    if (/gpt-?oss/.test(id)) return { reasoning_effort: 'low' };
    const glm = /glm-?(4\.[5-9]|[5-9])/.test(id);
    if (!h.caps.thinking && !glm && !/qwen-?3|qwq|deepseek-?(r1|v3\.[1-9])|thinking|reason/.test(id)) return undefined;
    return glm ? { chat_template_kwargs: { enable_thinking: false }, thinking: { type: 'disabled' } } : { chat_template_kwargs: { enable_thinking: false } };
  }

  /** Timeouts for one model: model override > endpoint > llm defaults; first-token grows with the prompt. */
  timeoutsFor(h: ModelHandle, promptTokens: number): { timeoutMs: number; firstTokenTimeoutMs?: number; idleTimeoutMs?: number } {
    const l = this.llm;
    const ep = h.client.endpoint;
    const first = h.override.firstTokenTimeoutMs ?? ep.firstTokenTimeoutMs ?? l.firstTokenTimeoutMs;
    const idle = h.override.idleTimeoutMs ?? ep.idleTimeoutMs ?? l.idleTimeoutMs;
    const total = h.override.timeoutMs ?? ep.timeoutMs ?? l.timeoutMs;
    return {
      timeoutMs: total,
      firstTokenTimeoutMs: first > 0 ? Math.min(total, first + Math.round(promptTokens * l.prefillMsPerToken)) : undefined,
      idleTimeoutMs: idle > 0 ? idle : undefined,
    };
  }

  /**
   * The server said "too many requests": fewer parallel requests to it, not the same number again
   * after a pause. Several endpoints often share one key, and what the probe measured for each
   * alone is more than the key allows for all of them together. One burst of 429s halves it once.
   */
  private fewerSlots(endpoint: string): void {
    const s = this.slotsFor(endpoint);
    const now = Date.now();
    const e = this.eased.get(endpoint) ?? { ceiling: s.limit, at: 0, ok: 0 };
    e.ok = 0;
    this.eased.set(endpoint, e);
    if (s.limit <= 1 || now - e.at < 5000) return;
    e.at = now;
    s.setLimit(Math.max(1, Math.floor(Math.min(s.limit, s.inUse) / 2)));
    this.bus?.info('router', `${endpoint} answers "too many requests": ${s.limit} parallel request${s.limit === 1 ? '' : 's'} to it for now`);
  }

  /** answers in a row bring an endpoint that was told to slow down back up, one request at a time */
  private moreSlots(endpoint: string): void {
    const e = this.eased.get(endpoint);
    const s = this.slotsFor(endpoint);
    if (!e || s.limit >= e.ceiling) return;
    if (++e.ok < 2 * s.limit) return;
    e.ok = 0;
    s.setLimit(s.limit + 1);
  }

  /**
   * A model whose server refused a picture may be given the next one: the server may have been started anew since, with
   * what the model needs to see. Each message to an agent asks for it, and each question; a server that still takes none
   * says so at once, and the request goes on without. (It keeps why it was taken for blind: see triedAgain.) Not a model
   * that answered without seeing, or one the settings speak of.
   */
  tryPicturesAgain(): void {
    for (const h of this.models.values()) if (h.caps.images === false && h.caps.blind?.why === 'refused' && h.override.images === undefined) h.caps.images = undefined;
  }

  /**
   * Does a server's refusal of pictures say that its model sees none? One that refused them before is believed at once; of
   * a model that saw the test's picture it may be this one picture – until it refused all of them (`all`).
   */
  saysBlind(h: ModelHandle, why: ImageRefusal['why'], e: LlmError, all: boolean): boolean {
    if (h.override.images === true) return false;
    // (words that say nothing of pictures: the ones the test's picture was refused with)
    if (why === 'unknown') return triedAgain(h.caps) && h.caps.blind?.said === serverWords(e.message);
    return why === 'blind' && (h.caps.images !== true || all);
  }

  /** a server refused pictures because its model sees none, and nobody knew */
  noteBlind(h: ModelHandle, e: LlmError): void {
    h.caps.images = false;
    h.caps.blind = { why: 'refused', said: serverWords(e.message) };
    this.bus?.emitEvent('llm.blind', { source: h.caps.key, message: `${h.caps.key} does not take pictures`, data: { ...h.caps.blind } });
  }

  /** a server answered a request with pictures: one that had refused them before takes them now */
  notePictures(h: ModelHandle): void {
    if (!triedAgain(h.caps)) return;
    h.caps.images = true;
    delete h.caps.blind;
    this.bus?.emitEvent('llm.sees', { source: h.caps.key, message: `${h.caps.key} takes pictures now` });
  }

  /** a request that did not go through callModel (the LLM gateway) succeeded: health, speed, slots */
  noteSuccess(h: ModelHandle, r: Pick<ChatResult, 'durationMs' | 'usage'>): void {
    this.onSuccess(h, r);
    this.learnWindow(h, r.usage.promptTokens + r.usage.completionTokens);
  }

  /**
   * The model failed its last request a moment ago (an error, not a refusal of the request itself) and has not answered
   * since: before its circuit breaker opens, work it does not have yet should go elsewhere first.
   */
  failing(h: ModelHandle, now = Date.now()): boolean {
    return h.health.consecutiveFailures > 0 && now - (h.health.failedAt ?? 0) < CIRCUIT_COOLDOWN_MS;
  }

  /** a request that did not go through callModel failed: quarantine on timeouts, circuit breaker, fewer slots on 429 */
  noteFailure(h: ModelHandle, e: LlmError): void {
    if (e.kind === 'rate_limit') this.fewerSlots(h.caps.endpoint);
    this.onFailure(h, e);
  }

  private onSuccess(h: ModelHandle, r: Pick<ChatResult, 'durationMs' | 'usage'>): void {
    this.moreSlots(h.caps.endpoint);
    h.health.consecutiveFailures = 0;
    h.health.consecutiveTimeouts = 0;
    h.health.successes++;
    const perTok = r.usage.completionTokens > 0 ? r.durationMs / r.usage.completionTokens : r.durationMs;
    h.health.ewmaMsPerToken = h.health.ewmaMsPerToken ? 0.8 * h.health.ewmaMsPerToken + 0.2 * perTok : perTok;
  }

  /**
   * A model that just held more tokens than its window says has a larger window: what the server
   * did beats what a test measured (a model that does not recall a long prompt looks small).
   * A window the user set is kept.
   */
  private learnWindow(h: ModelHandle, used: number): void {
    if (h.override.contextWindow || !(used > h.caps.contextWindow)) return;
    const known = knownContextWindow(h.caps.model) ?? 0;
    const was = h.caps.contextWindow;
    h.caps.contextWindow = Math.max(known, 2 ** Math.ceil(Math.log2(used)));
    h.caps.maxOutputTokens = Math.max(h.caps.maxOutputTokens, Math.min(16_384, Math.floor(h.caps.contextWindow / 4)));
    this.bus?.info('router', `${h.caps.key} held ${used} tokens – its window is larger than ${was}; using ${h.caps.contextWindow}`);
  }

  private onFailure(h: ModelHandle, e: LlmError): void {
    h.health.failures++;
    h.health.lastError = e.message;
    if (e.kind === 'context_length' || e.kind === 'bad_request' || e.kind === 'aborted') return;
    h.health.consecutiveFailures++;
    h.health.failedAt = Date.now();
    if (e.kind === 'timeout') {
      // a model that stops answering is quarantined for every worker (oh-my-openagent runtime fallback)
      h.health.timeouts++;
      h.health.consecutiveTimeouts++;
      const base = this.llm.timeoutCooldownMs;
      if (base > 0) {
        const cooldown = base * Math.min(8, 2 ** (h.health.consecutiveTimeouts - 1));
        h.health.circuitOpenUntil = Math.max(h.health.circuitOpenUntil, Date.now() + cooldown);
        this.bus?.emitEvent('model.quarantine', { source: h.caps.key, message: e.message, data: { ms: cooldown } });
        this.bus?.warn('router', `${h.caps.key} stopped answering; paused for ${Math.round(cooldown / 1000)} s, work moves to the other models`, { error: e.message });
        return;
      }
    }
    if (e.kind === 'auth' || e.kind === 'not_found') {
      h.health.circuitOpenUntil = Date.now() + 10 * 60_000;
      this.bus?.warn('router', `${h.caps.key} disabled for 10 min: ${e.kind}`);
      return;
    }
    if (h.health.consecutiveFailures >= CIRCUIT_THRESHOLD) {
      const cooldown = CIRCUIT_COOLDOWN_MS * Math.min(8, 2 ** (h.health.consecutiveFailures - CIRCUIT_THRESHOLD));
      h.health.circuitOpenUntil = Date.now() + cooldown;
      this.bus?.warn('router', `${h.caps.key} circuit breaker open (${Math.round(cooldown / 1000)} s)`, { error: e.message });
    }
  }

  /**
   * The answer hit max_tokens (finish_reason "length"). Structured answers
   * (JSON, tool calls) or answers that are only reasoning are retried once
   * with a larger budget (one that was only reasoning with room to finish it: a
   * commit message of 600 tokens, thought about by a model that cannot be told not
   * to); plain text is continued up to two times. Without
   * this a cut-off JSON plan looks like a "bad model" and triggers failover.
   */
  private async recoverTruncation(h: ModelHandle, req: ChatRequest, first: ChatResult, maxTokens: number, send: (tokens: number, messages?: ChatRequest['messages']) => Promise<ChatResult>): Promise<ChatResult> {
    const promptTokens = chatTokens(req.messages, true);
    const room = h.caps.contextWindow - promptTokens - 256;
    const ceiling = Math.min(room, Math.max(h.override.maxOutputTokens ?? h.caps.maxOutputTokens, 16_384));
    const onlyThought = !first.toolCalls.length && (!first.content.trim() || ONE_LINER.test(req.purpose ?? ''));
    const structured = !!req.jsonMode || !!req.tools?.length || first.toolCalls.length > 0 || onlyThought;
    this.bus?.emitEvent('llm.truncated', { source: h.caps.key, data: { purpose: req.purpose, maxTokens, structured } });
    const add = (a: ChatResult, b: ChatResult): ChatResult => ({
      ...b,
      content: a.content + b.content,
      thinking: [a.thinking, b.thinking].filter(Boolean).join('\n'),
      usage: { promptTokens: a.usage.promptTokens + b.usage.promptTokens, completionTokens: a.usage.completionTokens + b.usage.completionTokens },
      durationMs: a.durationMs + b.durationMs,
    });
    try {
      if (structured) {
        const twice = Math.min(ceiling, maxTokens * 2);
        const bigger = Math.min(ceiling, Math.max(twice, onlyThought ? Math.min(THOUGHT_OUT, h.override.maxOutputTokens ?? THOUGHT_OUT) : 0));
        if (bigger <= maxTokens * 1.2) return first;
        this.bus?.debug('router', `${h.caps.key} answer was cut at ${maxTokens} tokens; asking again with ${bigger}`);
        h.outputBoost = Math.min(4, (h.outputBoost ?? 1) * 2);
        // (a server that lets no answer be that long says so: twice as much is what it was asked for before)
        const again = await send(bigger).catch((e: unknown) => {
          if (bigger > twice && e instanceof LlmError && (e.kind === 'bad_request' || e.kind === 'context_length')) return send(twice);
          throw e;
        });
        return { ...again, usage: { promptTokens: first.usage.promptTokens + again.usage.promptTokens, completionTokens: first.usage.completionTokens + again.usage.completionTokens } };
      }
      let r = first;
      for (let round = 0; round < 2 && r.finishReason === 'length'; round++) {
        const next = await send(Math.min(maxTokens, Math.max(256, ceiling)), [
          ...req.messages,
          { role: 'assistant', content: r.content },
          { role: 'user', content: 'Continue exactly where you stopped. Do not repeat anything you already wrote.' },
        ]);
        r = add(r, next);
      }
      return r;
    } catch {
      return first; // the partial answer is still better than nothing
    }
  }

  /** what the servers did with the pictures of Kurultay's own requests, by the model (the agents': the gateway's) */
  pictures = new Map<string, PictureMemory>();

  /** Call one specific model with retries (no fallback). */
  async callModel(h: ModelHandle, req: ChatRequest, attempts = 3, retryBaseMs = 1000, /** another model may see the pictures of the request */ seeing = false, /** no other one takes over when it fails */ alone = true): Promise<ChatResult> {
    const slots = this.slotsFor(h.caps.endpoint);
    let lastErr: LlmError | undefined;
    const promptEstimate = chatTokens(req.messages, true);
    const limits = this.timeoutsFor(h, promptEstimate);
    let timeouts = 0;
    const urls = req.messages.flatMap((m) => m.images ?? []);
    const count = urls.length;
    // the server did not take all the pictures of this request (too many, one it cannot read), though the model sees
    const memory = this.pictures.get(h.caps.key) ?? new PictureMemory();
    this.pictures.set(h.caps.key, memory);
    memory.again();
    const ids = urls.map(pictureId);
    const search = new PictureSearch(memory, ids);
    let goes: Array<true | Out> = [];
    let first: LlmError | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (h.health.circuitOpenUntil > Date.now()) {
        throw new LlmError(`${h.caps.key} circuit breaker open`, 'circuit_open', undefined, h.caps.key);
      }
      const q0 = Date.now();
      await slots.acquire(req.signal);
      // while this request waited for a slot, the model may have stopped answering (the request
      // before it timed out): the waiting requests move on instead of timing out one after another
      if (h.health.circuitOpenUntil > Date.now()) {
        slots.release();
        throw new LlmError(`${h.caps.key} circuit breaker open`, 'circuit_open', undefined, h.caps.key);
      }
      const queued = Date.now() - q0;
      if (queued > 250) this.bus?.emitEvent('llm.wait', { source: h.caps.key, data: { reason: 'slot', ms: queued, purpose: req.purpose } });
      const limiter = this.rpm.get(h.caps.endpoint);
      if (limiter) {
        let waited = 0;
        try {
          waited = await limiter.take(req.signal);
        } catch (e) {
          slots.release();
          throw new LlmError(errorMessage(e), 'aborted', undefined, h.caps.key);
        }
        if (waited > 0) this.bus?.emitEvent('llm.wait', { source: h.caps.key, data: { reason: 'rate_limit', ms: waited, purpose: req.purpose } });
      }
      // reasoning models spend part of the output budget on thinking – give them more room
      // a small structured budget (3000 for a plan) is consumed by the thinking alone when the
      // model cannot switch it off (Kimi K3) – floor it, bounded by the room left in the window
      const room = Math.max(1024, h.caps.contextWindow - promptEstimate - 256);
      const thinkingFloor = Math.min(room, Math.max(8192, Math.min(h.caps.maxOutputTokens, 32_768)));
      const asked = h.caps.thinking
        ? Math.max(req.maxTokens ?? 0, thinkingFloor)
        : (req.maxTokens ?? Math.min(h.caps.maxOutputTokens, 8192));
      const maxTokens = h.outputBoost && req.maxTokens ? Math.round(Math.min(asked * h.outputBoost, Math.max(asked, h.caps.contextWindow - promptEstimate - 256))) : asked;
      const blind = h.caps.images === false;
      if (blind) memory.without(ids);
      const again = triedAgain(h.caps);
      const costs = promptEstimate - (count - (again ? 0 : memory.sure(ids))) * IMAGE_TOKENS;
      goes = blind ? search.pick(0, true) : search.pick(roomBeside(h.caps.contextWindow, costs, Math.min(1024, h.caps.contextWindow / 8), maxTokens), again);
      try {
        const send = async (tokens: number, messages = req.messages): Promise<ChatResult> => {
          // prompt estimate + window: the console shows how full each model's context is while it works
          const prompt = messages === req.messages ? promptEstimate : chatTokens(messages);
          this.bus?.emitEvent('llm.request', { source: h.caps.key, data: { purpose: req.purpose, attempt, prompt, window: h.caps.contextWindow, maxTokens: tokens, ...(req.promptParts ? { parts: req.promptParts } : {}) } });
          const sampling = this.samplingFor(h, req);
          const res = await h.client.chat(
            h.caps.model,
            {
              ...req,
              messages: shown(sampling.noThink ? withNoThink(messages) : messages, h, goes),
              timeoutMs: req.timeoutMs ?? limits.timeoutMs,
              firstTokenTimeoutMs: req.firstTokenTimeoutMs ?? limits.firstTokenTimeoutMs,
              idleTimeoutMs: req.idleTimeoutMs ?? limits.idleTimeoutMs,
              maxTokens: tokens,
              temperature: sampling.temperature,
              jsonMode: (req.jsonMode || !!req.jsonSchema) && h.caps.jsonMode,
              // constrained decoding unless this server is known not to support it
              jsonSchema: req.jsonSchema && h.caps.jsonSchema !== false ? req.jsonSchema : undefined,
              stream: req.stream ?? h.caps.streaming,
            },
            sampling.body || h.override.extraBody ? { ...sampling.body, ...h.override.extraBody } : undefined,
          );
          if (count) {
            const left = goes.flatMap((ok, k) => (ok === true ? [] : [count - 1 - k])).reverse();
            if (res.content.trim() || res.toolCalls.length) {
              search.took();
              if (left.length < count) this.notePictures(h);
            }
            const blind = h.caps.images === false;
            const newest = goes.findLast((ok) => ok !== true);
            this.bus?.emitEvent('llm.pictures', { source: h.caps.key, data: { taken: true, left, of: count, ...(left.length ? { blind, why: blind ? blindReason(h.caps.blind) : whyOut(newest!, memory.most, left.length > 1) } : {}) } satisfies PicturesTold });
          }
          this.bus?.emitEvent('llm.response', {
            source: h.caps.key,
            data: { purpose: req.purpose, ms: res.durationMs, in: res.usage.promptTokens, out: res.usage.completionTokens, finish: res.finishReason, window: h.caps.contextWindow },
          });
          this.learnWindow(h, res.usage.promptTokens + res.usage.completionTokens);
          return res;
        };
        let r = await send(maxTokens);
        if (r.finishReason === 'length') r = await this.recoverTruncation(h, req, r, maxTokens, send);
        this.onSuccess(h, r);
        return r;
      } catch (e) {
        const err = e instanceof LlmError ? e : new LlmError(String(e), 'network', undefined, h.caps.key);
        // server takes no pictures → remember it; a model that may see them is asked before this one answers without
        const sent = goes.filter((x) => x === true).length;
        const refused = sent ? imageRefusal(err) : undefined;
        if (refused) {
          first ??= err;
          if (this.saysBlind(h, refused.why, err, search.none)) {
            search.forget();
            this.noteBlind(h, err);
            if (seeing) throw new BlindError(err.message, 'bad_request', err.status, h.caps.key);
          } else if (refused.why === 'most' && refused.most < sent) search.limit(refused.most);
          else if (refused.why === 'many' && !search.known) search.half(serverWords(err.message));
          else search.refused(serverWords(err.message));
          attempt--;
          continue;
        }
        // too long with pictures that are only tried: with fewer of them
        if (sent && err.kind === 'context_length' && search.fewer()) {
          attempt--;
          continue;
        }
        // it failed, and does not say why
        if (sent && serverFailed(err) && search.failed(serverWords(err.message), alone)) {
          attempt--;
          continue;
        }
        if (serverFailed(err)) search.forget();
        // (refused without the pictures too: they were not what it did not like)
        if (first && err.kind === 'bad_request') {
          search.forget();
          throw first;
        }
        // server rejected the preset's sampling fields (top_k, min_p…) → drop them and retry
        if (err.kind === 'bad_request' && h.preset && !h.presetRejected && req.agentic && /top_k|top_p|min_p|repetition|repeat_penalty|unrecognized|unknown|extra/i.test(err.message)) {
          h.presetRejected = true;
          this.bus?.info('router', `${h.caps.key} rejects extra sampling fields; using the server defaults`);
          attempt--;
          continue;
        }
        // server rejected the switch that turns thinking off → remember and retry with thinking
        if (err.kind === 'bad_request' && !h.thinkOffRejected && this.quickThinking(h, req) && /chat_template_kwargs|thinking|reasoning_effort|unrecognized|unknown|extra/i.test(err.message)) {
          h.thinkOffRejected = true;
          this.bus?.info('router', `${h.caps.key} rejects chat_template_kwargs; structured answers keep thinking`);
          attempt--;
          continue;
        }
        // server rejected json_schema → remember and retry right away with plain JSON mode
        if (err.kind === 'bad_request' && req.jsonSchema && h.caps.jsonSchema !== false && /response_format|json_schema|schema|guided|grammar/i.test(err.message)) {
          h.caps.jsonSchema = false;
          this.bus?.info('router', `${h.caps.key} does not support json_schema; using JSON mode`);
          attempt--;
          continue;
        }
        lastErr = err;
        if (err.kind === 'rate_limit') this.fewerSlots(h.caps.endpoint);
        this.onFailure(h, err);
        const final = !err.retryable || attempt === attempts || (err.kind === 'timeout' && timeouts + 1 > this.llm.timeoutRetries);
        this.bus?.emitEvent('llm.error', { source: h.caps.key, message: err.message, data: { kind: err.kind, attempt, purpose: req.purpose, retry: !final } });
        if (!err.retryable || attempt === attempts) throw err;
        // a hung model is not retried by default – fail over immediately (llm.timeoutRetries)
        if (err.kind === 'timeout' && ++timeouts > this.llm.timeoutRetries) throw err;
        const backoff = Math.min(30_000, retryBaseMs * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5);
        // honour Retry-After (OpenCode model-retry), but never wait more than 5 minutes per attempt
        // a reused keep-alive connection the server (or a proxy) already closed: retry at once
        const dropped = err.kind === 'network' && attempt === 1 && /ECONNRESET|EPIPE|socket hang up|other side closed|UND_ERR_SOCKET/i.test(err.message);
        const wait = dropped ? 0 : err.retryAfterMs !== undefined ? Math.min(5 * 60_000, Math.max(backoff, err.retryAfterMs)) : err.kind === 'rate_limit' ? Math.max(backoff * 2, retryBaseMs * 5 * 2 ** (attempt - 1)) : backoff;
        if (err.kind === 'rate_limit') this.bus?.emitEvent('llm.wait', { source: h.caps.key, data: { reason: 'rate_limit', ms: Math.round(wait), purpose: req.purpose } });
        await sleep(wait, req.signal);
      } finally {
        slots.release();
      }
    }
    throw lastErr ?? new LlmError('unknown error', 'server', undefined, h.caps.key);
  }

  /**
   * Route a chat request: best model for the role first, then fall back.
   * When every model fails with connection-type errors, wait and retry
   * until `recoveryWaitMs` elapses (wait and retry when the connection drops).
   */
  async chat(req: ChatRequest, opts: RouteOptions = {}): Promise<ChatResult> {
    if (this.models.size === 0) throw new LlmError('No registered model – check the endpoint configuration and the output of "kurultay probe"', 'not_found');
    const promptTokens = chatTokens(req.messages) + 512;
    const deadline = Date.now() + (opts.recoveryWaitMs ?? this.recoveryWaitMs);
    const tried = new Set<string>();
    let lastErr: LlmError | undefined;
    // it takes no pictures, which was not known: asked again, with a line in their place, when no other one answers
    let blind: ModelHandle | undefined;
    let round = 0;

    while (true) {
      const ordered: ModelHandle[] = [];
      const pushKey = (k: string) => {
        const h = this.models.get(k);
        if (h && !ordered.includes(h)) ordered.push(h);
      };
      opts.prefer?.forEach(pushKey);
      const allowFallback = opts.fallback !== false || !opts.prefer?.length;
      if (allowFallback) {
        for (const h of this.rank(opts.role, { exclude: opts.exclude, only: opts.only, minContext: promptTokens })) {
          if (!ordered.includes(h)) ordered.push(h);
        }
        // if nothing fits the context, still try the biggest windows
        if (!ordered.length) {
          for (const h of this.rank(opts.role, { exclude: opts.exclude, only: opts.only }).sort((a, b) => b.caps.contextWindow - a.caps.contextWindow)) {
            ordered.push(h);
          }
        }
      }
      const reserved = this.reserved();
      const held = reserved.size ? [...new Set([...ordered, ...this.rank(opts.role, { exclude: opts.exclude, only: opts.only, includeUnavailable: true })].filter((h) => reserved.has(h.caps.key)).map((h) => h.caps.key))] : [];
      const candidates = ordered.filter((h) => !opts.exclude?.includes(h.caps.key) && (!opts.only || opts.only.includes(h.caps.key)) && !tried.has(h.caps.key) && !reserved.has(h.caps.key));
      // the models asked for are kept for other work: like a model that does not answer
      if (!candidates.length && held.length && !lastErr) lastErr = new LlmError(`${held.join(', ')} ${held.length === 1 ? 'is' : 'are'} kept for other work (a Jira issue) – not used here`, 'circuit_open');
      if (!candidates.length && !lastErr && !this.rank(opts.role, { exclude: opts.exclude, only: opts.only, includeUnavailable: true }).length) {
        throw new LlmError('No model matches the requested constraints', 'not_found');
      }

      // a picture goes to a model that sees; the one the person chose is asked first all the same
      if (req.messages.some((m) => m.images?.length)) {
        const chosen = (h: ModelHandle): number => (this.isPinned(h) || opts.prefer?.includes(h.caps.key) ? 0 : 1);
        candidates.sort((a, b) => chosen(a) - chosen(b) || sight(a.caps) - sight(b.caps));
      }

      for (const h of [...candidates]) {
        if (req.signal?.aborted) throw new LlmError('aborted', 'aborted');
        try {
          const next = candidates.filter((x) => x !== h && !tried.has(x.caps.key));
          const r = await this.callModel(h, req, opts.attemptsPerModel ?? 3, opts.retryBaseMs ?? 1000, !this.isPinned(h) && next.some((x) => sight(x.caps) < 2), !next.length);
          this.outageSince = undefined;
          return r;
        } catch (e) {
          const err = e as LlmError;
          lastErr = err;
          if (err.kind === 'aborted') throw err;
          tried.add(h.caps.key);
          if (err instanceof BlindError) blind ??= h;
          this.bus?.info('router', `${h.caps.key} failed (${err.kind}), trying the next model`);
        }
      }
      if (blind) {
        const h = blind;
        blind = undefined;
        tried.delete(h.caps.key);
        continue;
      }

      const connectionTrouble = !lastErr || ['network', 'timeout', 'server', 'rate_limit', 'circuit_open'].includes(lastErr.kind);
      // every allowed model is reserved: wait for one as long as it takes (not an outage) – unless
      // the caller asked not to wait at all (a worker on one model fails over at once)
      const onlyReserved = !candidates.length && held.length > 0 && tried.size === 0;
      if (onlyReserved && (opts.recoveryWaitMs ?? this.recoveryWaitMs) > 0) {
        this.bus?.info('router', `waiting for a free model: ${held.join(', ')} ${held.length === 1 ? 'works' : 'work'} for a Jira issue`);
        await sleep(this.reservedPollMs, req.signal);
        lastErr = undefined;
        continue;
      }
      if (!connectionTrouble || Date.now() >= deadline) break;
      round++;
      this.outageSince ??= Date.now();
      const wait = Math.min(this.recoveryMaxIntervalMs, (opts.recoveryIntervalMs ?? 5000) * 2 ** Math.min(round - 1, 6), Math.max(0, deadline - Date.now()));
      this.bus?.warn('router', `All models are unreachable; retrying in ${Math.round(wait / 1000)} s`, { round });
      await sleep(wait, req.signal);
      tried.clear();
      // let open circuits be re-tested after waiting
      for (const h of this.models.values()) {
        if (h.health.circuitOpenUntil > Date.now() && h.health.consecutiveFailures < 10) h.health.circuitOpenUntil = 0;
      }
    }
    throw lastErr ?? new LlmError('No suitable model found', 'not_found');
  }
}

/** the model takes no pictures, which nobody knew, and another one may */
class BlindError extends LlmError {}

/** the messages as a model gets them: a line in the place of the pictures it does not see, or its server did not take */
function shown(messages: ChatMessage[], h: ModelHandle, goes: Array<true | Out>): ChatMessage[] {
  if (goes.every((x) => x === true)) return messages;
  let n = 0;
  return messages.map((m) => {
    if (!m.images?.length) return m;
    const { images, ...rest } = m;
    const went = goes.slice(n, (n += images.length));
    const kept = images.filter((_url, k) => went[k] === true);
    if (kept.length === images.length) return m;
    // (its pictures stand after the text: which one is missing, or the next one is taken for it)
    const lines = went.flatMap((x, k) => (x === true ? [] : [h.caps.images === false ? NO_EYES : leftOut(k + 1, images.length)]));
    return { ...rest, ...(kept.length ? { images: kept } : {}), content: [m.content ?? '', ...lines].filter(Boolean).join('\n\n') };
  });
}

/** Qwen3 hybrid models: the /no_think soft switch at the end of the system prompt turns reasoning off. */
export function withNoThink(messages: ChatMessage[]): ChatMessage[] {
  const i = messages.findIndex((m) => m.role === 'system');
  if (i >= 0) {
    if ((messages[i].content ?? '').includes('/no_think')) return messages;
    return messages.map((m, j) => (j === i ? { ...m, content: `${m.content ?? ''}\n/no_think` } : m));
  }
  return [{ role: 'system', content: '/no_think' }, ...messages];
}
