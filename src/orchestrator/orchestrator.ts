import { missingCodeNote, stripArchitectureNote } from '../analyze/submodules.js';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { KurultayConfig, RunMode } from '../config.js';
import { diffStat, unifiedDiff } from '../agent/diff.js';
import { inScratchDir, SCRATCH_DIR } from '../agent/scratch.js';
import { loadProjectRules, renderRules, selectRules, type ProjectRules } from '../agent/rules.js';
import { AgentWorker, type WorkerResult } from '../agent/worker.js';
import { CheckpointRecorder } from '../agent/checkpoint.js';
import { Inbox, type WorkSnapshot } from '../agent/inbox.js';
import type { AskQuestion, ToolContext } from '../agent/tools.js';
import { Overlay, type Materializer, type MergeReport } from '../agent/workspace.js';
import type { ProjectIndex } from '../index/project-index.js';
import type { Router } from '../llm/router.js';
import type { ExternalTools } from '../mcp/manager.js';
import { SkillRegistry, selectSkillsFor, stageGuidance, type SkillDiagnostic } from '../skills/skills.js';
import { errorMessage, settle } from '../util/async.js';
import type { EventBus, KEvent } from '../util/events.js';
import { TimingTracker, renderTiming, type RunTiming } from './timing.js';
import { truncateTokens, plural } from '../util/text.js';
import { crossTest } from './cross-test.js';
import { localize, type Localization } from './localize.js';
import { splitRequirements } from '../agent/tools.js';
import { councilReview, type Candidate, type CouncilVerdict } from './council.js';
import { cleanTitle, consolidatePlan, currentRequest, filesOf, makePlan, withApprovedPlan, type Plan, type SubTask } from './planner.js';
import { isBuildCommand } from './pipeline.js';
import { renderVerify, verifyFailureText, verifyOverlay, type VerifyResult } from './verify.js';

export interface RunOptions {
  mode?: RunMode;
  /** extra requirement text (e.g. contents of a requirements file) */
  requirements?: string;
  /** a plan the user approved (Plan mode): one agent works the task through along it – no planner */
  approvedPlan?: string;
  /** do not write results to the project – keep them in the session folder */
  dryRun?: boolean;
  /** asked before merging when config.orchestrator.confirmMerge is set */
  confirm?: (summary: string) => Promise<boolean>;
  signal?: AbortSignal;
  sessionId?: string;
  /** skills the user selected explicitly (--skill); `$name` in the task text works too */
  skills?: string[];
  /** use this registry instead of discovering skills (tests / embedding) */
  skillRegistry?: SkillRegistry;
  /**
   * Plan approval (Claude Code / Qwen Code "plan mode"): called with the plan
   * before any code is written. true = go, false = cancel, text = feedback that
   * makes the planners revise the plan.
   */
  approvePlan?: (plan: Plan, info: { mode: RunMode; round: number }) => Promise<boolean | string>;
  /** overrides config.orchestrator.maxTokens / maxMinutes for this run */
  budget?: { tokens?: number; minutes?: number };
  /** messages that change the request while the run is going (every agent reads them at its next step) */
  inbox?: Inbox;
  /** the agent may ask the user a question (ask_user) and waits for the answer; none: it decides itself */
  askUser?: (q: { questions: AskQuestion[]; worker: string }) => Promise<string[]>;
  /** called after every agent step with what is done so far (to go on after an interruption) */
  onCheckpoint?: (s: WorkSnapshot) => void;
  /**
   * called before every build/test: may change config.verify (a build skill written while the run
   * was going counts at once)
   */
  beforeVerify?: () => void;
  /**
   * the build failed after the work: may change the build command (true = changed, the build is
   * tried once more); called once per run
   */
  onBuildFailure?: (failure: { command: string; output: string }) => Promise<boolean>;
}

/** Per-model consumption (REPORT.md table, /stats). */
export interface ModelUsage {
  requests: number;
  tokensIn: number;
  tokensOut: number;
  ms: number;
  errors: number;
  truncated: number;
  /** edit_file/write_file calls that failed */
  editFails?: number;
  /** replies without a tool call (prose instead of an action) */
  noToolCalls?: number;
  /** workers stopped by the loop guard */
  loopStops?: number;
}

export interface RunUsage {
  requests: number;
  tokensIn: number;
  tokensOut: number;
  /** wall-clock seconds spent in this run, across resumes */
  seconds: number;
  byModel: Record<string, ModelUsage>;
  /** summed token estimates of the coding requests' prompt parts (system, tools, task, history) */
  prompt?: { requests: number } & Record<string, number>;
}

/** What is written to session.json after every subtask – enough to resume. */
export interface SessionState {
  version: 2;
  /** the build error was looked at once for wrong build values */
  repairTried?: boolean;
  /** it failed the same way: the environment's problem, not this work's */
  envFailure?: string;
  sessionId: string;
  task: string;
  fullTask: string;
  mode: RunMode;
  plan: Plan;
  overlay: ReturnType<Overlay['toJSON']>;
  reports: SubtaskReport[];
  iteration: number;
  /** the current iteration's queue has started (resume continues it instead of starting the next) */
  inProgress: boolean;
  queue: SubTask[];
  doneIds: string[];
  finalVerify?: VerifyResult;
  phase: 'running' | 'stopped' | 'finished';
  stopReason?: string;
  usage: RunUsage;
  options: { dryRun?: boolean; skills?: string[] };
  savedAt?: string;
}

export interface SkillUsage {
  name: string;
  worker: string;
  how: 'preload' | 'tool';
  reason?: string;
}

/** Two review findings about the same problem (word overlap; reviewers rephrase). */
export function sameFinding(a: string, b: string): boolean {
  const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? []);
  const x = words(a);
  const y = words(b);
  if (!x.size || !y.size) return a.trim() === b.trim();
  let common = 0;
  for (const w of x) if (y.has(w)) common++;
  return common / Math.min(x.size, y.size) >= 0.6;
}

/** The error lines of a build/test output, without what changes between runs (paths, times, numbers). */
export function firstErrors(out: string): string[] {
  return out
    .split('\n')
    .filter((l) => /\b(error|ERROR|FAILURE|FAILED|fatal|not recognized|not found|could not|cannot)\b/i.test(l))
    .map((l) => l.replace(/\[[\d:.,\s]+\]|\d+(\.\d+)?\s*(ms|s|sec)\b|[A-Za-z]:\\\S+|\/\S+\/|\b\d+\b/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 8);
}

/** Do two verifications fail in the same step with (mostly) the same errors? */
export function sameFailure(a: VerifyResult, b: VerifyResult): boolean {
  const sa = a.steps.find((x) => !x.ok);
  const sb = b.steps.find((x) => !x.ok);
  if (!sa || !sb || sa.name !== sb.name || sa.command !== sb.command) return false;
  const ea = firstErrors(sa.output);
  const eb = new Set(firstErrors(sb.output));
  if (!ea.length && !eb.size) return sa.code === sb.code;
  const common = ea.filter((l) => eb.has(l)).length;
  return common >= Math.max(1, Math.ceil(Math.min(ea.length, eb.size) / 2));
}

export interface SubtaskReport {
  subtask: SubTask;
  iteration: number;
  candidates: Array<{ worker: string; models: string[]; status: string; files: number; verify?: string; crossTests?: string; summary: string }>;
  verdict?: Pick<CouncilVerdict, 'ranking' | 'winnerIssues'> & { reviewers: string[]; independent: boolean };
  winner?: { worker: string; models: string[] };
  /** race as a cascade: 'first' = the main model passed alone, 'raced' = the others joined */
  cascade?: 'first' | 'raced';
  fixes: number;
  /** re-reviews of fix rounds by a model that did not write the code */
  fixReviews?: Array<{ round: number; reviewers: string[]; blocking: number; independent: boolean }>;
  /** edit locations found by the localisation step */
  localized?: string[];
  /** blocking review findings the fix rounds did not resolve */
  openIssues?: string[];
  /** worker model switches (a model stopped answering) */
  failovers?: Array<{ worker: string; from: string; to: string; step: number; reason: string }>;
  status: 'done' | 'failed';
  /** the agent found nothing to change (already done, or the request does not fit the code): why */
  noChange?: string;
  /** the agent stopped before it finished (every model failed); its changes are kept, unfinished */
  partial?: boolean;
}

export interface RunReport {
  sessionId: string;
  sessionDir: string;
  task: string;
  mode: RunMode;
  plan: Plan;
  subtasks: SubtaskReport[];
  finalVerify?: VerifyResult;
  merge?: MergeReport;
  /** pre-apply snapshot for rewinding (absent when nothing was applied) */
  checkpointPath?: string;
  changedFiles: string[];
  /** changes of a command that Discard / rewind cannot undo (isolation "direct") */
  unrestorable?: Array<{ path: string; why: string }>;
  diffPath: string;
  reportPath: string;
  iterations: number;
  status: 'completed' | 'incomplete' | 'failed' | 'dry-run' | 'cancelled';
  /** nothing was changed because the agent found nothing to change: its reason */
  noChange?: string;
  /** the build/tests fail the same way without the changes (environment, dependencies): what */
  envFailure?: string;
  /** why the run stopped early (budget); continue with `kurultay run --resume <id>` */
  stopReason?: string;
  resumed?: boolean;
  usage?: RunUsage;
  /** where the time went; multi-model work separately */
  timing?: RunTiming;
  modelsUsed: string[];
  skills: { available: number; used: SkillUsage[]; diagnostics: SkillDiagnostic[] };
}

interface Winner {
  overlay: Overlay;
  result: WorkerResult;
}

/** Extract likely identifiers / paths from free text to focus the repo map. */
export function focusTerms(text: string): { identifiers: string[]; files: string[] } {
  const files = [...text.matchAll(/[\w./-]+\.(?:c|h|cc|cpp|hpp|hh|java|kt|py|js|ts|tsx|go|rs|cs|cmake|txt|json|yaml|yml|xml|md)\b/g)].map((m) => m[0]);
  const ids = [...text.matchAll(/\b[A-Za-z_][A-Za-z0-9_]*(?:[A-Z_][A-Za-z0-9]*|_[a-z0-9]+)\b/g)].map((m) => m[0]).filter((w) => w.length > 3);
  return { identifiers: [...new Set(ids)].slice(0, 30), files: [...new Set(files)].slice(0, 20) };
}

export class Orchestrator {
  private rules!: ProjectRules;
  private skills: SkillRegistry = SkillRegistry.empty();
  private explicitSkills: string[] = [];
  private readonly skillUsage: SkillUsage[] = [];
  private readonly used = new Set<string>();
  private sessionDir = '';
  /** MCP tools offered to the workers */
  external?: ExternalTools;

  constructor(
    private readonly root: string,
    private readonly cfg: KurultayConfig,
    private readonly router: Router,
    private readonly materializer: Materializer,
    private readonly index: ProjectIndex | undefined,
    private readonly bus: EventBus,
  ) {}

  private get stateDir(): string {
    return join(this.root, this.cfg.stateDir);
  }

  /**
   * Context budget for the models that will actually read the prompt. Only
   * those models count – a small model elsewhere in the fleet must not shrink
   * the context of the 128K models (it simply is not given this prompt).
   */
  private contextBudget(share: number, models: string[]): number {
    const wins = models.map((k) => this.router.get(k)?.caps.contextWindow).filter((w): w is number => !!w);
    const all = wins.length ? wins : this.router.list().map((h) => h.caps.contextWindow);
    const min = all.length ? Math.min(...all) : 16_384;
    return Math.max(1200, Math.floor(min * share));
  }

  /** Files relevant to a text: BM25 + embeddings (RRF) when an embedding model is available. */
  private async retrieve(text: string, signal?: AbortSignal): Promise<string[]> {
    if (!this.index) return [];
    return [...new Set((await this.index.hybridSearch(text, 6, undefined, signal)).map((h) => h.path))];
  }

  private buildContext(text: string, files: string[] = [], budget = this.contextBudget(0.3, []), retrieved?: string[]): string {
    const parts: string[] = [];
    const archPath = join(this.stateDir, 'ARCHITECTURE.md');
    if (existsSync(archPath)) parts.push(`# PROJECT ARCHITECTURE (abridged)\n${truncateTokens(stripArchitectureNote(readFileSync(archPath, 'utf8')), Math.floor(budget * 0.35))}`);
    // submodules that are not checked out: always in full, the agent must not look for them
    const missing = missingCodeNote(this.stateDir);
    if (missing) parts.push(`# CODE NOT PRESENT HERE\n${missing}`);
    if (this.index) {
      const focus = focusTerms(text);
      const hits = retrieved ?? this.index.search(text, 6).map((h) => h.path);
      const map = this.index.repoMap(Math.floor(budget * 0.35), { files: [...files, ...focus.files, ...hits], identifiers: focus.identifiers });
      parts.push(`# REPO MAP (most relevant files and their definitions)\n${map}`);
      if (hits.length) parts.push(`# FILES MATCHING THE TASK (search)\n${[...new Set(hits)].map((h) => `- ${h}`).join('\n')}`);
      // the whole layout of a small project saves the agent its list_dir steps (Qwen Code sends the folder structure up front)
      if (this.index.files.length <= 300) parts.push(truncateTokens(`# PROJECT FILES\n${this.index.files.map((f) => f.path).join('\n')}`, Math.floor(budget * 0.15)));
    }
    const notes = join(this.stateDir, 'PROJECT_NOTES.md');
    if (existsSync(notes)) parts.push(`# PROJECT NOTES (stack, commands, conventions)\n${truncateTokens(readFileSync(notes, 'utf8'), Math.floor(budget * 0.2))}`);
    const rules = renderRules(selectRules(this.rules.rules, files), 'PROJECT RULES (must follow)');
    if (rules) parts.push(truncateTokens(rules, Math.floor(budget * 0.25)));
    return parts.join('\n\n');
  }

  private resolveMode(requested: RunMode, plan: Plan): RunMode {
    // auto = one agent loop with one model at a time (Qwen Code); the other models only take
    // over when it stops answering. Several models at once (race, council, split) worked worse
    // in the bench and are only used when asked for explicitly.
    if (requested === 'auto') return 'single';
    if (requested !== 'multi') return requested;
    // multi (opt-in): several candidates only pay off when build/tests can tell them apart
    if (this.router.size <= 1) return 'single';
    if (plan.subtasks.length > 1) return 'split';
    return this.hasChecks() ? 'race' : 'single';
  }

  /** Are there build or test commands that can tell candidates apart? */
  private hasChecks(): boolean {
    return !!(this.cfg.verify.build?.trim() || this.cfg.verify.test?.trim());
  }

  /** Coders for a race: distinct models first, then the best ones again (repeated sampling). */
  private pickCoders(width: number): ReturnType<Router['pick']> {
    const distinct = this.router.pick('coder', width);
    if (!distinct.length || distinct.length >= width) return distinct;
    const out = [...distinct];
    for (let i = 0; out.length < width; i++) out.push(distinct[i % distinct.length]);
    return out;
  }

  private widthFor(mode: RunMode, st: SubTask): number {
    const live = this.router.size;
    if (mode === 'race' || mode === 'council') return Math.max(1, this.cfg.orchestrator.repeatModels === false ? Math.min(this.cfg.orchestrator.raceWidth, live) : this.cfg.orchestrator.raceWidth);
    if (mode === 'split') return st.critical && this.hasChecks() ? Math.min(2, live) : 1;
    return 1;
  }

  /**
   * Cascade (FrugalGPT, AutoMix): the fast models go first; once they failed an objective
   * check, the slower models of the speed band join every step for the rest of the run.
   */
  private escalate(why: string): void {
    if (this.router.speedBand === 0) return;
    const slow = this.router.list().filter((h) => this.router.allows(h, 'coder') && !this.router.inSpeedBand(h, 'coder'));
    this.router.speedBand = 0;
    if (slow.length) this.bus.info('orchestrator', `${why}: the slower models join from now on (${slow.map((h) => h.caps.key).join(', ')})`);
  }

  /** Shared start-up of run() and resume(). */
  private begin(sessionId: string, opts: RunOptions, task: string): void {
    this.beforeVerify = opts.beforeVerify;
    this.requestedMode = opts.mode ?? this.cfg.orchestrator.defaultMode;
    this.router.speedBand = this.cfg.orchestrator.speedBand ?? 3;
    const slow = this.router.list().filter((h) => this.router.allows(h, 'coder') && !this.router.inSpeedBand(h, 'coder'));
    if (slow.length) this.bus.info('orchestrator', `much slower than ${this.router.rank('coder')[0]?.caps.key}: ${slow.map((h) => h.caps.key).join(', ')} – kept out of the steps that wait for everyone until the fast models fail`);
    this.sessionDir = join(this.stateDir, 'sessions', sessionId);
    mkdirSync(this.sessionDir, { recursive: true });
    this.bus.attachLog(join(this.sessionDir, 'events.jsonl'));
    const restored = this.materializer.recover();
    if (restored.length) this.bus.warn('orchestrator', `restored ${plural(restored.length, 'file')} from the previous unfinished run`);
    const nested = this.index?.files.map((f) => f.path).filter((p) => /(^|\/)(AGENTS|CLAUDE)\.md$/i.test(p) && p.includes('/')) ?? [];
    this.rules = loadProjectRules(this.root, this.stateDir, nested);
    this.skills =
      opts.skillRegistry ??
      SkillRegistry.discover(this.root, { extraPaths: this.cfg.skills.paths, disabled: this.cfg.skills.disabled, includeUser: this.cfg.skills.includeUser });
    this.explicitSkills = [...(opts.skills ?? []), ...this.skills.mentioned(task).map((s) => s.name)];
    for (const n of opts.skills ?? []) if (!this.skills.get(n)) this.bus.warn('skills', `requested skill not found: ${n}`);
    if (this.skills.size) this.bus.info('skills', `${this.skills.size} skills found${this.explicitSkills.length ? `; selected: ${this.explicitSkills.join(', ')}` : ''}`);
    this.stopReason = undefined;
    // Kurultay's own notes for the agents (what the build without the changes says) come this way too
    this.inbox = opts.inbox ?? new Inbox();
    this.askUser = opts.askUser;
    this.onCheckpoint = opts.onCheckpoint;
  }

  private inbox: Inbox | undefined;
  private askUser: RunOptions['askUser'];

  /** A worker's way to ask the user (one question at a time: parallel workers wait in line). */
  private askUserFor(worker: string): ((q: { questions: AskQuestion[] }) => Promise<string[]>) | undefined {
    const ask = this.askUser;
    if (!ask) return undefined;
    return (q) => {
      const next = this.asking.then(() => ask({ ...q, worker }));
      this.asking = next.catch(() => undefined);
      return next;
    };
  }
  private asking: Promise<unknown> = Promise.resolve();
  private onCheckpoint: ((s: WorkSnapshot) => void) | undefined;

  /**
   * Plan mode: one agent reads the code – it cannot change anything – and writes how the task
   * would be done, step by step. Approved, the plan goes back in as RunOptions.approvedPlan.
   */
  async planOnly(task: string, opts: { signal?: AbortSignal; sessionId?: string; skillRegistry?: SkillRegistry; askUser?: RunOptions['askUser'] } = {}): Promise<{ plan: string; status: WorkerResult['status']; model?: string; error?: string }> {
    this.begin(opts.sessionId ?? `plan-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`, { signal: opts.signal, skillRegistry: opts.skillRegistry }, task);
    this.askUser = opts.askUser;
    const mk = this.pickCoders(1)[0]?.caps.key;
    if (!mk) throw new Error('no model can plan the task');
    const title = cleanTitle(currentRequest(task).split('\n').find((l) => l.trim()) ?? '').slice(0, 90) || 'Task';
    const st: SubTask = { id: 'P1', title, description: task, files: [], dependsOn: [], critical: false };
    const context = this.buildContext(task, [], this.contextBudget(0.3, [mk]), await this.retrieve(task, opts.signal));
    const w = new AgentWorker(
      { id: 'plan', task, context, model: mk, overlay: new Overlay('plan', this.root), readOnly: true, maxSteps: this.cfg.orchestrator.maxStepsPerWorker > 0 ? Math.min(30, this.cfg.orchestrator.maxStepsPerWorker) : 30, roleInstructions: PLAN_ROLE, skills: this.skillsFor(st, task) },
      this.router,
      this.cfg,
      { index: this.index, materializer: this.materializer, root: this.root, bus: this.bus, signal: opts.signal, external: this.external, askUser: this.askUserFor('plan') },
    );
    const r = await w.run();
    return { plan: (r.status === 'done' ? r.summary : r.summary || r.finalText).trim(), status: r.status, model: r.finalModel || r.models[0], error: r.error };
  }

  /**
   * A merge request review: one agent reads the change and the code around it – it cannot change
   * anything – and gives each finding with review_comment as it is sure of it; the summary of its
   * finish is the overall word on the merge request. `role` carries the rules of the review (its
   * skills, the language of the comments).
   */
  async review(
    task: string,
    opts: { role: string; files: string[]; onComment: NonNullable<ToolContext['reviewComment']>; signal?: AbortSignal; sessionId?: string },
  ): Promise<{ summary: string; status: WorkerResult['status']; model?: string; error?: string; steps: number }> {
    this.begin(opts.sessionId ?? `review-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`, { signal: opts.signal }, task);
    const mk = this.pickCoders(1)[0]?.caps.key;
    if (!mk) throw new Error('no model can review the merge request');
    const context = this.buildContext(task, opts.files.slice(0, 40), this.contextBudget(0.25, [mk]), await this.retrieve(task.slice(0, 2000), opts.signal));
    const limit = this.cfg.orchestrator.maxStepsPerWorker;
    const w = new AgentWorker(
      { id: 'review', task, context, model: mk, overlay: new Overlay('review', this.root), readOnly: true, maxSteps: limit > 0 ? Math.min(REVIEW_STEPS, limit) : REVIEW_STEPS, roleInstructions: opts.role },
      this.router,
      this.cfg,
      { index: this.index, materializer: this.materializer, root: this.root, bus: this.bus, signal: opts.signal, external: this.external, reviewComment: opts.onComment },
    );
    const r = await w.run();
    return { summary: (r.status === 'done' ? r.summary : r.summary || r.finalText).trim(), status: r.status, model: r.finalModel || r.models[0], error: r.error, steps: r.steps };
  }

  async run(task: string, opts: RunOptions = {}): Promise<RunReport> {
    // a session of its own, also for two runs in the same second
    let sessionId = opts.sessionId ?? new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    if (!opts.sessionId) for (let n = 2, base = sessionId; existsSync(join(this.stateDir, 'sessions', sessionId)); n++) sessionId = `${base}-${n}`;
    this.begin(sessionId, opts, task);
    const asked = opts.requirements ? `${task}\n\n# REQUIREMENTS DOCUMENT\n${opts.requirements}` : task;
    const fullTask = opts.approvedPlan ? withApprovedPlan(asked, opts.approvedPlan) : asked;
    // the meter listens first, so the run's own start is part of its timing
    const meter = this.startMeter(emptyUsage(), opts);
    this.bus.emitEvent('run.start', { message: task, data: { sessionId, models: this.router.size } });
    this.warnUnverified();
    try {
      const signal = anySignal(opts.signal, meter.signal);
      let planned: { plan: Plan; mode: RunMode } | undefined;
      try {
        planned = await this.planWithApproval(fullTask, opts, signal);
      } catch (e) {
        if (!this.stopReason) throw e;
      }
      const st: SessionState = {
        version: 2,
        sessionId,
        task,
        fullTask,
        mode: planned?.mode ?? 'single',
        plan: planned?.plan ?? { understanding: '', acceptance: [], subtasks: [], authors: [] },
        overlay: new Overlay('integration', this.root).toJSON(),
        reports: [],
        iteration: 0,
        inProgress: false,
        queue: planned?.plan.subtasks ?? [],
        doneIds: [],
        phase: 'running',
        usage: meter.usage,
        options: { dryRun: opts.dryRun, skills: opts.skills },
      };
      if (!planned) {
        // cancelled at plan approval, or the budget ran out while planning
        st.phase = 'finished'; // nothing was started – nothing to resume
        st.stopReason = this.stopReason;
        return this.finish(st, new Overlay('integration', this.root), this.stopReason ? 'incomplete' : 'cancelled', meter);
      }
      writeFileSync(join(this.sessionDir, 'plan.json'), JSON.stringify(planned.plan, null, 2));
      return await this.drive(st, opts, meter);
    } finally {
      meter.dispose();
    }
  }

  /**
   * Continue an interrupted run (Ctrl+C, crash, budget) from session.json:
   * finished subtasks are kept, the current iteration continues with the rest.
   */
  async resume(sessionId: string | undefined, opts: RunOptions = {}): Promise<RunReport> {
    const id = sessionId ?? Orchestrator.resumable(this.root, this.cfg.stateDir)[0]?.id;
    if (!id) throw new Error('No unfinished task to continue.');
    const file = join(this.stateDir, 'sessions', id, 'session.json');
    if (!existsSync(file)) throw new Error(`Session not found: ${id}`);
    const st = JSON.parse(readFileSync(file, 'utf8')) as SessionState;
    if (st.version !== 2) throw new Error(`${id} was saved in an old format and cannot be continued.`);
    if (st.phase === 'finished') throw new Error(`${id} is already finished.`);
    this.begin(id, { ...opts, skills: opts.skills ?? st.options.skills }, st.task);
    st.phase = 'running';
    st.stopReason = undefined;
    const left = st.inProgress ? st.queue.filter((t) => !st.doneIds.includes(t.id)).length : st.queue.length;
    this.bus.info('orchestrator', `continuing ${id}: iteration ${st.iteration}, ${plural(left, 'subtask')} left`);
    const meter = this.startMeter(st.usage ?? emptyUsage(), opts);
    this.bus.emitEvent('run.start', { message: st.task, data: { sessionId: id, models: this.router.size, resumed: true } });
    this.warnUnverified();
    try {
      return await this.drive(st, { ...opts, dryRun: opts.dryRun ?? st.options.dryRun }, meter, true);
    } finally {
      meter.dispose();
    }
  }

  /** Sessions that can be resumed, newest first. */
  static resumable(root: string, stateDir = '.kurultay'): Array<{ id: string; task: string; iteration: number; left: number; stopReason?: string; savedAt?: string }> {
    const dir = join(root, stateDir, 'sessions');
    if (!existsSync(dir)) return [];
    const out: ReturnType<typeof Orchestrator.resumable> = [];
    for (const id of readdirSync(dir).sort().reverse()) {
      try {
        const st = JSON.parse(readFileSync(join(dir, id, 'session.json'), 'utf8')) as SessionState;
        if (st.version !== 2 || st.phase === 'finished') continue;
        out.push({ id, task: st.task, iteration: st.iteration, left: st.inProgress ? st.queue.filter((t) => !st.doneIds.includes(t.id)).length : st.queue.length, stopReason: st.stopReason, savedAt: st.savedAt });
      } catch {
        /* not a resumable session */
      }
    }
    return out;
  }

  private stopReason: string | undefined;
  /** where the run's time went (multi-model work reported separately) */
  private timing = new TimingTracker();
  /** time spent waiting for the user (plan approval, apply confirmation): not part of the run time */
  private waitedMs = 0;

  private async waitForUser<T>(fn: () => Promise<T>): Promise<T> {
    const t = Date.now();
    try {
      return await fn();
    } finally {
      this.waitedMs += Date.now() - t;
    }
  }

  /** Without build/test commands nothing is compiled or tested – say so before the work starts. */
  private warnUnverified(): void {
    const v = this.cfg.verify;
    if (!v.build?.trim() && !v.test?.trim()) {
      this.bus.warn('verify', 'no build/test commands: the code will not be compiled or tested (no CI pipeline with build/test steps found; set "verify" in kurultay.config.json, or run kurultay init)');
    }
  }
  /** winning workers of this run – exported as fine-tuning data when the run is verified */
  private readonly winners: Array<{ subtask: string; worker: string; model: string; verified: boolean; result: WorkerResult }> = [];

  /** Count tokens/time per model and stop the run when the budget is exhausted. */
  private startMeter(usage: RunUsage, opts: RunOptions) {
    const tokens = opts.budget?.tokens ?? this.cfg.orchestrator.maxTokens ?? 0;
    const minutes = opts.budget?.minutes ?? this.cfg.orchestrator.maxMinutes ?? 0;
    const ctrl = new AbortController();
    let timeNoted = false;
    const base = usage.seconds;
    const t0 = Date.now();
    // one orchestrator can run several tasks: each run's timing starts empty
    this.timing = new TimingTracker();
    this.waitedMs = 0;
    const w0 = this.waitedMs;
    const model = (k: string) => (usage.byModel[k] ??= { requests: 0, tokensIn: 0, tokensOut: 0, ms: 0, errors: 0, truncated: 0 });
    const check = () => {
      usage.seconds = Math.round((base + (Date.now() - t0 - (this.waitedMs - w0)) / 1000) * 10) / 10;
      if (this.stopReason) return;
      const used = usage.tokensIn + usage.tokensOut;
      // the agents hear when most of the time is gone: they finish what they have instead of being cut off
      if (minutes > 0 && !timeNoted && usage.seconds >= minutes * 60 * 0.8) {
        timeNoted = true;
        this.inbox?.note(`${(usage.seconds / 60).toFixed(0)} of the ${minutes} minutes of this run are used. Stop exploring: finish what you started, check it, and call finish with your result.`);
        this.bus.info('orchestrator', `80% of the time budget used (${(usage.seconds / 60).toFixed(1)} / ${minutes} min): the agents are told to finish`);
      }
      if (tokens > 0 && used >= tokens) this.stopReason = `token budget used up (${used} / ${tokens})`;
      else if (minutes > 0 && usage.seconds >= minutes * 60) this.stopReason = `time budget used up (${(usage.seconds / 60).toFixed(1)} / ${minutes} min)`;
      if (this.stopReason) {
        this.bus.warn('orchestrator', `${this.stopReason}; stopping the run (continue: kurultay run --resume)`);
        ctrl.abort(new Error(this.stopReason));
      }
    };
    const onEvent = (e: { type: string; source?: string; data?: Record<string, unknown>; ts?: number }) => {
      this.timing.onEvent(e as KEvent);
      if (e.type === 'llm.response') {
        const m = model(e.source ?? '?');
        const i = Number(e.data?.in ?? 0);
        const o = Number(e.data?.out ?? 0);
        usage.requests++;
        usage.tokensIn += i;
        usage.tokensOut += o;
        m.requests++;
        m.tokensIn += i;
        m.tokensOut += o;
        m.ms += Number(e.data?.ms ?? 0);
        check();
      } else if (e.type === 'llm.request' && e.data?.parts && typeof e.data.parts === 'object') {
        const p = (usage.prompt ??= { requests: 0 });
        p.requests++;
        for (const [k, v] of Object.entries(e.data.parts as Record<string, number>)) p[k] = (p[k] ?? 0) + Number(v || 0);
      } else if (e.type === 'llm.error') model(e.source ?? '?').errors++;
      else if (e.type === 'llm.truncated') model(e.source ?? '?').truncated++;
      else if (e.type === 'worker.issue') {
        const m = model(e.source ?? '?');
        const k = e.data?.kind;
        if (k === 'edit_failed') m.editFails = (m.editFails ?? 0) + 1;
        else if (k === 'no_tool_call' || k === 'bad_tool_call') m.noToolCalls = (m.noToolCalls ?? 0) + 1;
        else if (k === 'loop_stop' || k === 'repetition') m.loopStops = (m.loopStops ?? 0) + 1;
      }
    };
    this.bus.on('event', onEvent);
    const timer = minutes > 0 ? setInterval(check, 1000) : undefined;
    timer?.unref();
    return {
      usage,
      signal: ctrl.signal,
      dispose: () => {
        if (timer) clearInterval(timer);
        this.bus.off('event', onEvent);
        usage.seconds = Math.round((base + (Date.now() - t0 - (this.waitedMs - w0)) / 1000) * 10) / 10;
      },
    };
  }

  /** the mode asked for: a race the user forced is not turned into a cascade */
  private requestedMode: RunMode = 'auto';

  /** The requirements of a short task as acceptance criteria (no model call); empty for a one-rule task. */
  private requirementsOf(task: string): string[] {
    // what was done before in the session is context, not something to do again
    const items = splitRequirements(currentRequest(task));
    return items.length >= 3 ? items : [];
  }

  /** models that may code (helpers with rolesOnly do not count) */
  private codingModels(): number {
    return this.router.list().filter((h) => this.router.allows(h, 'coder')).length;
  }

  /** localisation done while triaging the task, reused by the first subtask */
  private preLocalized: { id: string; loc: Localization | undefined; pending?: Promise<Localization | undefined> } | undefined;

  /**
   * Small task → no plan council. A short task whose localisation names one or two files
   * goes straight to the coders as a single subtask (what single-agent tools like Qwen Code
   * or Aider do). Saves the plan drafts and the plan judge: several minutes with reasoning models.
   */
  private async fastPlan(fullTask: string, opts: RunOptions, signal: AbortSignal | undefined): Promise<Plan | undefined> {
    const o = this.cfg.orchestrator;
    if (o.fastPath === false || opts.requirements || (opts.mode ?? o.defaultMode) !== 'multi') return undefined;
    if (fullTask.length > 1500 || !this.index) return undefined;
    const title = cleanTitle(currentRequest(fullTask).split('\n').find((l) => l.trim()) ?? '').slice(0, 90) || 'Task';
    let files: string[] = [];
    if (this.index.files.length >= 8 && o.localize !== false && o.parallelLocalize !== false) {
      // short task: the coders start at once with the repo map and the search hits; the
      // localisation runs alongside and reaches them as a hint a few steps in (25–30 s it no
      // longer waits for – single-agent tools start right away too)
      const coders = this.router.pick('coder', 1).map((h) => h.caps.key);
      const retrieved = await this.retrieve(fullTask, signal);
      const pending = localize(this.index, this.router, fullTask, { retrieved }, { budgetTokens: this.contextBudget(0.15, coders), signal, bus: this.bus, source: 'T1' }).catch(() => undefined);
      this.preLocalized = { id: 'T1', loc: undefined, pending };
      this.bus.info('planner', 'small task: no plan council, the coders start at once (localisation runs alongside)');
      return { understanding: '', acceptance: this.requirementsOf(fullTask), subtasks: [{ id: 'T1', title, description: fullTask, files: [], dependsOn: [], critical: false }], authors: [] };
    }
    if (this.index.files.length >= 8 && o.localize !== false) {
      const coders = this.router.pick('coder', 1).map((h) => h.caps.key);
      const loc = await localize(this.index, this.router, fullTask, { retrieved: await this.retrieve(fullTask, signal) }, { budgetTokens: this.contextBudget(0.15, coders), signal, bus: this.bus, source: 'T1' });
      // kept even when the plan council runs: a one-subtask plan reuses it instead of asking again
      this.preLocalized = { id: 'T1', loc };
      // a medium task is worked through in one agent loop (Qwen Code); splitting it only adds
      // plan requests and a fresh exploration per subtask. With several models the cascade and
      // the race still apply to that one subtask (a plan council cost 1.5 min in the bench).
      const maxFiles = o.fastPathMaxFiles ?? 6;
      if (!loc || !loc.files.length || loc.files.length > maxFiles) return undefined;
      files = loc.files;
    } else if (this.index.files.length >= 8) return undefined;
    else files = [...filesOf({ id: 'T1', title, description: fullTask, files: [], dependsOn: [], critical: false }, this.index.files.map((f) => f.path))].slice(0, 4);
    this.bus.info('planner', `small task${files.length ? ` (${files.join(', ')})` : ''}: no plan council, straight to the coders`);
    return { understanding: '', acceptance: this.requirementsOf(fullTask), subtasks: [{ id: 'T1', title, description: fullTask, files, dependsOn: [], critical: false }], authors: [] };
  }

  /** Plan with the council of planners; with approvePlan the user may revise it before any code is written. */
  private async planWithApproval(fullTask: string, opts: RunOptions, signal: AbortSignal | undefined): Promise<{ plan: Plan; mode: RunMode } | undefined> {
    // an approved plan is the plan: one agent follows it
    const requested = opts.mode ?? (opts.approvedPlan ? 'single' : this.cfg.orchestrator.defaultMode);
    if (opts.approvedPlan || (!opts.approvePlan && (requested === 'auto' || requested === 'single'))) {
      // one agent works the whole task through, keeping its own todo list (Qwen Code): no
      // planner, no localisation request – it explores the code itself
      const title = cleanTitle(currentRequest(fullTask).split('\n').find((l) => l.trim()) ?? '').slice(0, 90) || 'Task';
      const plan: Plan = { understanding: '', acceptance: this.requirementsOf(fullTask), subtasks: [{ id: 'T1', title, description: fullTask, files: [], dependsOn: [], critical: false }], authors: [] };
      this.bus.emitEvent('run.plan', { data: { mode: 'single', subtasks: [title], acceptance: plan.acceptance, round: 1, fast: true } });
      return { plan, mode: 'single' };
    }
    const fast = opts.approvePlan ? undefined : await this.fastPlan(fullTask, opts, signal);
    if (fast) {
      const mode = this.resolveMode(opts.mode ?? this.cfg.orchestrator.defaultMode, fast);
      this.bus.emitEvent('run.plan', { data: { mode, subtasks: fast.subtasks.map((s) => s.title), acceptance: fast.acceptance, round: 1, fast: true } });
      return { plan: fast, mode };
    }
    let feedback = '';
    let prev: Plan | undefined;
    for (let round = 1; round <= 10; round++) {
      const text = prev
        ? `${fullTask}\n\n# USER FEEDBACK ON THE PREVIOUS PLAN (must be followed)\n${feedback}\n\n# PREVIOUS PLAN (revise it)\n${prev.subtasks.map((s) => `- ${s.id} ${s.title}: ${s.description.split('\n')[0]}`).join('\n')}`
        : fullTask;
      // one plan from the main model (Self-MoA: the best model again beats a mix); a council
      // of planners only when asked for (mode "council" or orchestrator.planDrafts) – it cost
      // 2–4 minutes on the long bench task and did not change the result
      const asked = opts.mode === 'council' ? 3 : (this.cfg.orchestrator.planDrafts ?? 1);
      const drafts = Math.max(1, Math.min(asked, this.router.size));
      const planners = [...this.router.pick('planner', drafts), ...this.router.pick('judge', 1)].map((h) => h.caps.key);
      const context = this.buildContext(text, [], this.contextBudget(0.3, planners), await this.retrieve(text, signal));
      const plan = await makePlan(this.router, text, context, {
        drafts,
        contextTokens: this.contextBudget(0.45, planners),
        bus: this.bus,
        signal,
        skillCatalogue: this.skills.catalogue(),
        extra: stageGuidance(this.skills, ['planning']) || undefined,
      });
      plan.authors.forEach((a) => this.used.add(a.replace(/ \(.*$/, '')));
      consolidatePlan(plan, this.index?.files.map((f) => f.path) ?? [], this.bus);
      const mode = this.resolveMode(opts.mode ?? this.cfg.orchestrator.defaultMode, plan);
      this.bus.emitEvent('run.plan', { data: { mode, subtasks: plan.subtasks.map((s) => s.title), acceptance: plan.acceptance, round } });
      if (!opts.approvePlan) return { plan, mode };
      const approve = opts.approvePlan;
      const answer = await this.waitForUser(() => approve(plan, { mode, round }));
      if (answer === false) {
        this.bus.info('orchestrator', 'plan rejected; task cancelled');
        return undefined;
      }
      if (answer === true || !answer.trim()) return { plan, mode };
      feedback = feedback ? `${feedback}\n${answer.trim()}` : answer.trim();
      prev = plan;
      this.bus.emitEvent('run.replan', { message: answer.trim(), data: { round } });
    }
    return undefined;
  }

  private beforeVerify?: () => void;
  /** the build without the changes, per build command (made once, when a build first fails) */
  private readonly baselines = new Map<string, Promise<VerifyResult>>();

  /**
   * Why the build cannot serve as a check here (undefined: it can): without this work's changes
   * it does not build either, or fails the same way – the environment, a dependency, the build
   * command. The errors this work causes are fixed; these are not.
   */
  private async cannotBuild(v: VerifyResult, signal?: AbortSignal): Promise<string | undefined> {
    const step = v.steps.find((x) => !x.ok);
    if (!step) return undefined;
    const key = `${this.cfg.verify.build ?? ''}\n${this.cfg.verify.test ?? ''}`;
    let p = this.baselines.get(key);
    if (!p) this.baselines.set(key, (p = this.verify(new Overlay('baseline', this.root), signal)));
    const base = await p;
    if (base.skipped || base.ok) return undefined;
    const bs = base.steps.find((x) => !x.ok)!;
    const why = firstErrors(bs.output).slice(0, 3).join(' · ');
    if (bs.name === 'build') return `\`${bs.command}\` does not build the project here, also without the changes${why ? `: ${why}` : ''}`;
    if (sameFailure(base, v)) return `\`${bs.command}\` fails the same way without the changes${why ? `: ${why}` : ''}`;
    return undefined;
  }

  /**
   * The build without the changes, started when a build an agent runs fails (verify.earlyBaseline):
   * when it fails too, the agents learn it at their next step – instead of minutes of trying to
   * repair a build that cannot run here (a missing dependency, an SDK of another version). The
   * result is the baseline the build after the work is compared with: no second build then.
   */
  private checkBaseline(signal?: AbortSignal): void {
    const v = this.cfg.verify;
    if (v.earlyBaseline === false || (!v.build && !v.test)) return;
    const key = `${v.build ?? ''}\n${v.test ?? ''}`;
    if (this.baselines.has(key)) return;
    const p = this.verify(new Overlay('baseline', this.root), signal);
    this.baselines.set(key, p);
    const forget = () => {
      if (this.baselines.get(key) === p) this.baselines.delete(key);
    };
    p.then((base) => {
      if (signal?.aborted) return forget();
      if (base.skipped || base.ok) return;
      const bs = base.steps.find((x) => !x.ok);
      if (!bs) return;
      const why = firstErrors(bs.output).slice(0, 4).join('\n');
      const errors = why ? `\n${why}` : '';
      if (bs.name === 'build') {
        this.bus.warn('verify', `\`${bs.command}\` does not build the project here, also without the changes – the agent is told not to repair it`);
        this.inbox?.note(`The project does not build here even WITHOUT any change: Kurultay ran \`${bs.command}\` on the untouched project and it failed:${errors}\nThis is the environment (a dependency, SDK or setting that differs here), not your work. Do not try to repair the build, its dependencies or the environment (no links, no copies from other folders, no new build settings), and do not run the build again. Check your change by reading the code, then finish – say in the summary that the build could not run here.`);
      } else {
        this.bus.warn('verify', `\`${bs.command}\` fails also without the changes – the agent is told those failures are not its own`);
        this.inbox?.note(`The tests already fail WITHOUT any change: Kurultay ran \`${bs.command}\` on the untouched project and it failed:${errors}\nThese failures are not yours and not part of the task: do not try to fix them. Make sure your change adds no new failure.`);
      }
    }, forget);
  }

  /** Build and test an overlay; a switch to other build commands (their build passes) is said once. */
  private async verify(overlay: Overlay, signal?: AbortSignal): Promise<VerifyResult> {
    try {
      this.beforeVerify?.();
    } catch (e) {
      this.bus.warn('verify', `could not look for the build/test commands again: ${errorMessage(e)}`);
    }
    const v = await verifyOverlay(overlay, this.materializer, this.cfg, signal);
    if (v.fallback) this.bus.warn('verify', `the build failed with \`${v.fallback.from}\` – it builds with ${v.fallback.to}, which is used from now on`);
    return v;
  }

  /** execute → verify → requirement-check loop, then merge; persists after every subtask. */
  private async drive(st: SessionState, opts: RunOptions, meter: ReturnType<Orchestrator['startMeter']>, resumed = false): Promise<RunReport> {
    // a build an agent runs fails: the untouched project is built beside it, until the run ends
    const early = new AbortController();
    const earlySignal = anySignal(opts.signal, meter.signal, early.signal);
    const onFailed = (e: KEvent) => {
      const cmd = String(e.message ?? '');
      const own = [this.cfg.verify.build, this.cfg.verify.test].some((c) => c && cmd.includes(c));
      if (own || isBuildCommand(cmd)) this.checkBaseline(earlySignal);
    };
    this.bus.on('tool.command.failed', onFailed);
    try {
      return await this.driveWork(st, opts, meter, resumed);
    } finally {
      this.bus.off('tool.command.failed', onFailed);
      early.abort();
    }
  }

  private async driveWork(st: SessionState, opts: RunOptions, meter: ReturnType<Orchestrator['startMeter']>, resumed: boolean): Promise<RunReport> {
    const integration = Overlay.fromJSON(this.root, st.overlay);
    // the work is done in the project folder itself: one task at a time per folder
    await this.materializer.begin(integration, {
      journal: join(this.sessionDir, 'live.json'),
      resumed,
      signal: anySignal(opts.signal, meter.signal),
      onWait: () => this.bus.info('run', 'another task is working in this folder – this one starts when that one is done'),
    });
    try {
      return await this.driveLoop(st, integration, opts, meter, resumed);
    } finally {
      this.leave(st);
    }
  }

  /**
   * The task ends, however it ends: what it left in the folder is written down (the files as they
   * were before – what Discard and rewind put back – and the diff), and the folder is free again.
   */
  private leave(st: SessionState): void {
    if (!this.materializer.working) return;
    let written = false;
    try {
      this.materializer.dropScratch();
      const left = this.materializer.left();
      const cp = join(this.sessionDir, 'checkpoint.json');
      if (left.length) {
        const recorder = new CheckpointRecorder(this.root);
        for (const f of left) recorder.record(f.path, f.before, f.after);
        recorder.dirs = this.materializer.madeDirs();
        recorder.save(cp, `${st.sessionId}: ${st.task.split('\n')[0].slice(0, 120)}`);
      } else rmSync(cp, { force: true });
      // a task that was cut off wrote no diff of its own
      if (st.phase !== 'finished') writeFileSync(join(this.sessionDir, 'changes.diff'), left.map((f) => unifiedDiff(f.path, f.before ?? undefined, f.after ?? undefined)).filter(Boolean).join(''));
      const lost = this.materializer.unrestorable();
      if (lost.length) this.bus.warn('run', `${plural(lost.length, 'file')} changed by a command cannot be put back by Discard: ${lost.slice(0, 8).map((f) => f.path).join(', ')}${lost.length > 8 ? ' …' : ''}`);
      // the checkpoint has it all now; a task that can be gone on with keeps its journal for that
      written = st.phase === 'finished';
    } catch (e) {
      this.bus.warn('run', `could not write down what the task left in the folder: ${errorMessage(e)}`);
    } finally {
      this.materializer.end(written);
    }
  }

  private async driveLoop(st: SessionState, integration: Overlay, opts: RunOptions, meter: ReturnType<Orchestrator['startMeter']>, resumed: boolean): Promise<RunReport> {
    const signal = anySignal(opts.signal, meter.signal);
    const save = () => this.persist(st, integration);
    try {
      for (;;) {
        if (!st.inProgress) {
          if (!st.queue.length || st.iteration >= this.cfg.orchestrator.maxIterations) break;
          st.iteration++;
          st.doneIds = [];
          st.inProgress = true;
          this.bus.emitEvent('run.iteration', { data: { iteration: st.iteration, subtasks: st.queue.length } });
          save();
        }
        const todo = st.queue.filter((t) => !st.doneIds.includes(t.id));
        await this.executeDag(todo, integration, st.mode, st.plan, st.fullTask, st.iteration, st.reports, signal, (id) => {
          st.doneIds.push(id);
          save();
        });
        if (signal?.aborted) throw signal.reason ?? new Error('cancelled');

        let finalVerify = await this.verify(integration, signal);
        // the build failed with values guessed for the build command (pipeline variables): they are
        // looked at once more with the error, and the build tried again when they change
        const failed = finalVerify.steps.find((x) => !x.ok);
        if (failed?.name === 'build' && opts.onBuildFailure && !st.repairTried) {
          st.repairTried = true;
          const changed = await opts.onBuildFailure({ command: failed.command, output: failed.output }).catch((e: unknown) => {
            if (signal?.aborted) throw e;
            this.bus.warn('verify', `could not look at the build error: ${errorMessage(e)}`);
            return false;
          });
          if (changed) finalVerify = await this.verify(integration, signal);
        }
        st.finalVerify = finalVerify;
        this.bus.emitEvent('run.verify', { data: { ok: finalVerify.ok, skipped: finalVerify.skipped, steps: finalVerify.steps.map((v) => ({ name: v.name, command: v.command, ok: v.ok, ms: v.ms, tail: v.output.trimEnd().split('\n').slice(-12).join('\n') })) } });
        st.inProgress = false;
        // the build and tests decide (Qwen Code has no separate judge either): green → done,
        // red → one coder gets the failures in the next round
        if (finalVerify.skipped || finalVerify.ok) {
          st.queue = [];
          save();
          break;
        }
        // the build cannot run here at all (the same failure, or no build, without this work's
        // changes – after the skill's, the pipeline's and the corrected commands were tried): the
        // build/test step is skipped, not "repaired"
        const cannot = await this.cannotBuild(finalVerify, signal);
        if (cannot) {
          st.envFailure = cannot;
          this.bus.warn('verify', `${cannot} – the build/test step is skipped (a problem of the environment or the build command, not of this work)`);
          finalVerify = { skipped: true, ok: true, score: 0, steps: [], note: cannot };
          st.finalVerify = finalVerify;
          this.bus.emitEvent('run.verify', { data: { ok: true, skipped: true, note: cannot, steps: [] } });
          st.queue = [];
          save();
          break;
        }
        // errors the work causes are fixed in further rounds (verify.fixFailures: false turns them off)
        if (this.cfg.verify.fixFailures === false) {
          const step = finalVerify.steps.find((x) => !x.ok);
          this.bus.warn('verify', `\`${step?.command ?? ''}\` failed after the work – reported, not fixed by further rounds (verify.fixFailures is false)`);
          st.queue = [];
          save();
          break;
        }
        // nothing changed because nothing had to: a red build is not this work's to fix (no loop)
        if (!integration.changedFiles().length && st.reports.some((r) => r.noChange)) {
          this.bus.warn('verify', 'the build/tests fail, but nothing was changed (the agent found nothing to change) – not fixed here');
          st.queue = [];
          save();
          break;
        }
        this.escalate('the build or tests failed');
        st.queue = [
          {
            id: `V${st.iteration}`,
            title: 'Fix the build/test errors',
            description: `The changes fail verification. Fix the failures without reverting the intended functionality:\n${verifyFailureText(finalVerify)}`,
            files: [],
            dependsOn: [],
            critical: true,
          },
        ];
        save();
      }
    } catch (e) {
      st.phase = 'stopped';
      st.stopReason = this.stopReason ?? errorMessage(e);
      meter.dispose();
      save();
      if (!this.stopReason) throw e; // user abort / error: the session stays resumable
      return this.finish(st, integration, 'incomplete', meter, resumed);
    }
    return this.finish(st, integration, undefined, meter, resumed, opts);
  }

  /** Merge (unless stopped/cancelled/dry-run), write REPORT.md and session.json. */
  private async finish(st: SessionState, integration: Overlay, forced: RunReport['status'] | undefined, meter: ReturnType<Orchestrator['startMeter']>, resumed = false, opts: RunOptions = {}): Promise<RunReport> {
    // throwaway checks of the agent stay out of the project (and out of the commit)
    const scratch = integration.changedFiles().filter(inScratchDir);
    for (const p of scratch) integration.reset(p, undefined);
    if (scratch.length) this.bus.info('run', `${scratch.length} throwaway file${scratch.length === 1 ? '' : 's'} under ${SCRATCH_DIR}/ not applied: ${scratch.slice(0, 10).join(', ')}${scratch.length > 10 ? ' …' : ''}`);
    const changedFiles = integration.changedFiles();
    const diff = integration.diff();
    const diffPath = join(this.sessionDir, 'changes.diff');
    writeFileSync(diffPath, diff);
    const finalVerify = st.finalVerify;
    let merge: MergeReport | undefined;
    let checkpointPath: string | undefined;
    const noChange = changedFiles.length ? undefined : st.reports.find((r) => r.noChange)?.noChange;
    // nothing changed because nothing had to change: done, not failed
    // work an agent could not finish is never "completed", whatever the build says
    const unfinished = st.reports.some((r) => r.partial);
    let status: RunReport['status'] = forced ?? (changedFiles.length && !unfinished && (!finalVerify || finalVerify.skipped || finalVerify.ok) ? 'completed' : changedFiles.length ? 'incomplete' : noChange ? 'completed' : 'failed');
    const direct = this.materializer.working;
    if (forced) {
      // stopped or cancelled. In the folder itself: what was done so far stays there (leave() writes it down);
      // otherwise nothing is written to the project
      if (direct && changedFiles.length) {
        const recorder = new CheckpointRecorder(this.root);
        merge = await this.materializer.merge(integration, undefined, recorder);
        if (recorder.size) {
          checkpointPath = join(this.sessionDir, 'checkpoint.json');
          recorder.save(checkpointPath, `${st.sessionId}: ${st.task.split('\n')[0].slice(0, 120)}`);
        }
        this.bus.emitEvent('run.merge', { data: { ...merge, root: this.root } });
      }
    } else if (opts.dryRun) {
      status = 'dry-run';
      this.materializer.revert();
    } else if (changedFiles.length) {
      let go = true;
      if (this.cfg.orchestrator.confirmMerge && opts.confirm) {
        const ds = diffStat(diff);
        const confirm = opts.confirm;
        go = await this.waitForUser(() => confirm(`${changedFiles.length} file${changedFiles.length === 1 ? '' : 's'}, +${ds.added}/-${ds.removed} lines. ${direct ? 'Keep the changes?' : 'Apply to the project?'}`));
      }
      if (go) {
        // everything applied is recorded so it can be rewound later (/rewind, kurultay rewind)
        const recorder = new CheckpointRecorder(this.root);
        merge = await this.materializer.merge(integration, opts.signal, recorder);
        if (recorder.size) {
          checkpointPath = join(this.sessionDir, 'checkpoint.json');
          recorder.save(checkpointPath, `${st.sessionId}: ${st.task.split('\n')[0].slice(0, 120)}`);
        }
        this.bus.emitEvent('run.merge', { data: { ...merge, root: this.root } });
      } else {
        status = 'dry-run';
        this.materializer.revert();
      }
    }
    if (!(forced === 'incomplete' && st.phase === 'stopped')) st.phase = 'finished';
    meter.dispose();
    const report: RunReport = {
      sessionId: st.sessionId,
      sessionDir: this.sessionDir,
      task: st.task,
      mode: st.mode,
      plan: st.plan,
      subtasks: st.reports,
      finalVerify,
      merge,
      checkpointPath,
      changedFiles,
      ...(this.materializer.unrestorable().length ? { unrestorable: this.materializer.unrestorable() } : {}),
      ...(noChange && !forced ? { noChange } : {}),
      ...(st.envFailure ? { envFailure: st.envFailure } : {}),
      diffPath,
      reportPath: join(this.sessionDir, 'REPORT.md'),
      iterations: st.iteration,
      status,
      stopReason: st.stopReason,
      resumed: resumed || undefined,
      usage: st.usage,
      timing: this.timing.result(Date.now(), this.waitedMs),
      modelsUsed: [...this.used],
      skills: { available: this.skills.size, used: [...this.skillUsage], diagnostics: this.skills.diagnostics },
    };
    this.persist(st, integration);
    this.router.learned?.save();
    writeFileSync(report.reportPath, renderReport(report, diff));
    // verified runs become fine-tuning data (SWE-Gym: 491 such trajectories took Qwen2.5-Coder-32B from 7.0% to 20.6%)
    if (status === 'completed' && finalVerify && !finalVerify.skipped && finalVerify.ok && this.cfg.orchestrator.saveTrajectories !== false) {
      const lines = this.winners.filter((w) => w.verified).map((w) => JSON.stringify(trajectoryRecord(st, w)));
      if (lines.length) writeFileSync(join(this.sessionDir, 'trajectories.jsonl'), lines.join('\n') + '\n');
    }
    this.bus.emitEvent('run.end', { data: { status, files: changedFiles.length, stopReason: report.stopReason, timing: report.timing } });
    return report;
  }

  /** Run subtasks respecting depends_on; independent ones run concurrently. */
  private async executeDag(tasks: SubTask[], integration: Overlay, mode: RunMode, plan: Plan, fullTask: string, iteration: number, reports: SubtaskReport[], signal?: AbortSignal, onDone?: (id: string) => void): Promise<void> {
    if (!tasks.length) return;
    const done = new Set<string>();
    const failed = new Set<string>();
    const pending = new Map(tasks.map((t) => [t.id, t]));
    const running = new Map<string, Promise<void>>();
    // how many subtasks may run at once: total capacity / average width
    const avgWidth = Math.max(1, Math.round(tasks.reduce((s, t) => s + this.widthFor(mode, t), 0) / tasks.length));
    const maxParallel = Math.max(1, Math.floor(this.router.totalCapacity() / avgWidth));

    while (pending.size || running.size) {
      if (signal?.aborted) throw new Error('cancelled');
      for (const [id, t] of pending) {
        if (running.size >= maxParallel) break;
        const deps = t.dependsOn;
        if (deps.some((d) => failed.has(d))) {
          pending.delete(id);
          failed.add(id);
          reports.push({ subtask: t, iteration, candidates: [], fixes: 0, status: 'failed' });
          this.bus.warn('orchestrator', `${id} skipped: a dependency failed`);
          onDone?.(id);
          continue;
        }
        if (!deps.every((d) => done.has(d) || !tasks.some((x) => x.id === d))) continue; // deps outside this batch finished before a resume
        pending.delete(id);
        const p = this.runSubtask(t, integration, mode, plan, fullTask, iteration, signal)
          .then((r) => {
            if (signal?.aborted) return; // interrupted: rerun on resume
            reports.push(r);
            (r.status === 'done' ? done : failed).add(id);
            onDone?.(id);
          })
          .catch((e) => {
            failed.add(id);
            if (signal?.aborted) return;
            reports.push({ subtask: t, iteration, candidates: [], fixes: 0, status: 'failed' });
            this.bus.error('orchestrator', `${id} error: ${errorMessage(e)}`);
            onDone?.(id);
          })
          .finally(() => running.delete(id));
        running.set(id, p);
      }
      if (running.size) await Promise.race(running.values());
      else if (pending.size) {
        // unsatisfiable dependencies (should not happen after topo check) – run the rest without deps
        for (const t of pending.values()) t.dependsOn = [];
      }
    }
  }

  /** Skill selection for one subtask: explicit > always > keyword > planner choice; lexical → recommended. */
  private skillsFor(st: SubTask, fullTask: string) {
    const sel = selectSkillsFor(this.skills, {
      text: `${fullTask}\n${st.title}\n${st.description}`,
      files: st.files,
      explicit: this.explicitSkills,
      planned: st.skills,
      maxPreload: this.cfg.skills.maxPreload,
      // the fix-the-build task gets the build and test skills, the others the coding ones
      step: /^V\d/.test(st.id) ? 'fix' : 'coding',
    });
    return { registry: this.skills, preload: sel.preload, recommended: sel.recommended, explicit: new Set(this.explicitSkills), files: st.files.length ? st.files : undefined, reasons: sel.reasons };
  }

  private recordSkills(worker: string, r: WorkerResult, reasons: Record<string, string>): void {
    for (const s of r.skills) this.skillUsage.push({ name: s.name, worker, how: s.how, reason: s.how === 'preload' ? reasons[s.name] : 'requested by the model' });
  }

  private workerTask(st: SubTask, plan: Plan, fullTask: string): string {
    return `Overall goal: ${fullTask}
${plan.understanding ? `\nPlan summary: ${plan.understanding}\n` : ''}
Your subtask (${st.id} – ${st.title}):
${st.description}
${st.files.length ? `\nFiles likely involved: ${st.files.join(', ')}` : ''}
Only implement YOUR subtask; other engineers handle the rest in parallel.${this.cfg.orchestrator.testFirst === false ? '' : `\n\n${testingGuidance(`${fullTask}\n${st.title}\n${st.description}`, this.cfg.verify.test ?? '')}`}`;
  }

  private async runSubtask(st: SubTask, integration: Overlay, mode: RunMode, plan: Plan, fullTask: string, iteration: number, signal?: AbortSignal): Promise<SubtaskReport> {
    const width = this.widthFor(mode, st);
    const models = this.pickCoders(width);
    this.bus.emitEvent('subtask.start', { source: st.id, data: { title: st.title, models: models.map((m) => m.caps.key) } });
    // every worker gets a context sized for ITS model's window
    const contexts = new Map<number, string>();
    const retrieved = await this.retrieve(`${st.title}\n${st.description}`, signal);
    // Agentless-style localisation: files → functions → their code, shared by all candidates
    // the task was already localised while triaging it: a one-subtask plan does not ask again
    const reuse = this.preLocalized?.id === st.id && iteration === 1 && plan.subtasks.length === 1;
    const pre = reuse ? this.preLocalized!.loc : undefined;
    const pending = reuse ? this.preLocalized!.pending : undefined;
    if (reuse) this.preLocalized = undefined;
    const loc = reuse
      ? pre
      : (this.index && this.cfg.orchestrator.localize !== false && this.index.files.length >= 8
        ? await localize(this.index, this.router, `${st.title}\n${st.description}`, { files: st.files, retrieved }, { budgetTokens: this.contextBudget(0.15, models.map((m) => m.caps.key)), signal, bus: this.bus, source: st.id })
        : undefined);
    const contextFor = (mk: string) => {
      const budget = this.contextBudget(0.3, [mk]);
      if (!contexts.has(budget)) contexts.set(budget, [this.buildContext(`${st.title}\n${st.description}`, [...new Set([...st.files, ...(loc?.files ?? [])])], budget, retrieved), loc?.context].filter(Boolean).join('\n\n'));
      return contexts.get(budget)!;
    };
    const workerSkills = this.skillsFor(st, fullTask);
    const located = (l: Localization) => l.locations.map((x) => (x.symbol === '(file)' ? x.path : `${x.path}:${x.symbol}`));
    const report: SubtaskReport = { subtask: st, iteration, candidates: [], fixes: 0, status: 'failed', ...(loc?.locations.length ? { localized: located(loc) } : {}) };
    // localisation still running: every candidate gets it as a hint once it is there
    const lateHint = pending?.then((l) => {
      if (!l?.context) return undefined;
      if (l.locations.length) report.localized = located(l);
      return `${l.context}${l.files.length ? `\nFiles likely involved: ${l.files.join(', ')}` : ''}`;
    });

    // candidates stopped because a faster one was done (not a failure of their model)
    const stopped = new Set<string>();
    /** verification already run while the race was on */
    const early = new Map<string, VerifyResult>();
    const launch = (modelKeys: string[], suffix: string, note = '') => {
      // race: once one candidate is done, the others get a grace period, then they are stopped
      const race = new AbortController();
      const grace = this.cfg.orchestrator.raceGrace ?? 0.5;
      const t0 = Date.now();
      let timer: NodeJS.Timeout | undefined;
      const workerSignal = modelKeys.length > 1 && grace > 0 ? anySignal(signal, race.signal) : signal;
      const firstDone = async (overlay: Overlay) => {
        if (timer || modelKeys.length < 2 || grace <= 0) return;
        // with build/tests the grace period starts only for a candidate that passes them – and
        // is short then: a verified candidate is already a result, the race only bought the
        // fastest of several samples (Trae Agent stops voting early on a unanimous result too)
        let verified = false;
        if (this.hasChecks()) {
          const v = await this.verify(overlay, signal);
          early.set(overlay.id, v);
          if (!v.ok || timer) return;
          verified = true;
        }
        const o = this.cfg.orchestrator;
        const ms = verified
          ? Math.max((o.raceGraceVerifiedMinSeconds ?? 15) * 1000, (Date.now() - t0) * (o.raceGraceVerified ?? 0.15))
          : Math.max((o.raceGraceMinSeconds ?? 90) * 1000, (Date.now() - t0) * grace);
        timer = setTimeout(() => {
          this.bus.info(st.id, `the other candidates had ${Math.round(ms / 1000)} s more; stopping the slower ones`);
          race.abort(new Error('slower candidate stopped'));
        }, ms);
        timer.unref?.();
      };
      return settle(
        modelKeys.map(async (mk, i) => {
          const overlay = integration.fork(`${st.id}${suffix}-${i + 1}`);
          // a repeated model samples more freely so its candidates differ
          const sample = modelKeys.slice(0, i).filter((k) => k === mk).length;
          const w = new AgentWorker(
            { id: overlay.id, task: `${this.workerTask(st, plan, fullTask)}${note}`, acceptance: plan.acceptance, context: contextFor(mk), model: mk, overlay, skills: workerSkills, temperature: sample ? 0.7 : undefined, lateHint },
            this.router,
            this.cfg,
            { index: this.index, materializer: this.materializer, root: this.root, bus: this.bus, signal: workerSignal, external: this.external, inbox: this.inbox, onCheckpoint: this.onCheckpoint, askUser: this.askUserFor(overlay.id) },
          );
          let result: WorkerResult;
          try {
            result = await w.run();
          } catch (e) {
            if (race.signal.aborted && !signal?.aborted) stopped.add(overlay.id);
            throw e;
          }
          if (race.signal.aborted && !signal?.aborted && result.status !== 'done') stopped.add(overlay.id);
          if (result.status === 'done' && projectChanges(overlay).length) await firstDone(overlay);
          result.models.forEach((m) => this.used.add(m));
          for (const f of result.failovers) (report.failovers ??= []).push({ worker: overlay.id, ...f });
          this.recordSkills(overlay.id, result, workerSkills.reasons);
          return { overlay, result } as Winner;
        }),
      ).finally(() => clearTimeout(timer));
    };

    const ok = (rs: Awaited<ReturnType<typeof launch>>) => rs.filter((r): r is { ok: true; value: Winner } => r.ok).map((r) => r.value);
    const changed = (rs: Winner[]) => rs.filter((r) => r.result.status !== 'failed' && projectChanges(r.overlay).length > 0);
    let runs: Winner[];
    // Cascade (FrugalGPT / AutoMix): with build/tests the main model tries alone first; a
    // candidate that passes them is the result, the race only starts when it does not.
    // A successful task then costs what one agent costs; a hard one still gets every model.
    const cascade = mode === 'race' && this.requestedMode === 'multi' && models.length > 1 && this.hasChecks() && this.cfg.orchestrator.cascade !== false;
    if (cascade) {
      const first = ok(await launch([models[0].caps.key], ''));
      const done = changed(first)[0];
      const v = done && (await this.verify(done.overlay, signal));
      if (done && v) early.set(done.overlay.id, v);
      if (done && v?.ok) {
        this.bus.info(st.id, `${models[0].caps.key} passed the build and tests on its own: no race needed`);
        report.cascade = 'first';
        runs = first;
      } else {
        this.bus.info(st.id, `${models[0].caps.key} alone did not pass the build and tests: racing ${models.length - 1} more candidates`);
        this.escalate('the first candidate failed');
        report.cascade = 'raced';
        const rest = this.pickCoders(width).slice(1).map((m) => m.caps.key);
        runs = first.concat(ok(await launch(rest, 'c')));
      }
    } else runs = ok(await launch(models.map((m) => m.caps.key), ''));
    let usable = changed(runs);
    // an agent that checked and found nothing to change (already done, or the request does not fit)
    // is believed: no retry on other models – they would find the same, one after another
    const nothing = runs.find((r) => r.result.status === 'done' && r.result.noChange);
    if (!usable.length && nothing) this.bus.info(st.id, `nothing to change: ${nothing.result.summary.split('\n')[0].slice(0, 200)}`);
    // a stopped run (the person, or its time budget) starts no other agent: it would stop at once
    if (!usable.length && !nothing && !signal?.aborted) {
      // retry on models that were not tried yet
      const tried = new Set(runs.flatMap((r) => r.result.models).concat(models.map((m) => m.caps.key)));
      this.escalate('no fast candidate produced a change');
      // an agent that ran out of steps before it changed the project hands its findings on: the
      // next one starts from them instead of the same investigation (on its model, if no other is left)
      const handoff = runs.filter((r) => r.result.status === 'max_steps' && r.result.summary.trim()).sort((a, b) => b.result.steps - a.result.steps)[0];
      const others = this.router.pick('coder', Math.max(1, Math.min(2, width)), [...tried]).map((o) => o.caps.key);
      const next = others.length ? others : handoff ? [handoff.result.finalModel || handoff.result.models[0] || models[0].caps.key] : [];
      if (next.length) {
        this.bus.warn(st.id, `no candidate produced changes${handoff ? ' (the step limit came first)' : ''}; retrying with ${next.join(', ')}`);
        const note = handoff ? `\n\nAn earlier agent ran out of steps before it changed any project file. Its report is below: start from it – check the cause it found against the code and make the change, do not repeat its whole investigation (its throwaway files under ${SCRATCH_DIR}/ are not kept).\n\n${handoff.result.summary.slice(0, 6000)}` : '';
        const again = ok(await launch(next, 'r', note));
        runs = runs.concat(again);
        usable = changed(again);
      }
    }
    // every model stopped (no answer, no tool calls) after the agent had already changed files:
    // the work is not thrown away – it is offered for the person to check, marked as unfinished
    if (!usable.length && !nothing) {
      const partial = runs.filter((r) => r.result.status === 'failed' && projectChanges(r.overlay).length > 0).sort((a, b) => b.result.steps - a.result.steps);
      if (partial.length) {
        this.bus.warn(st.id, `the agent stopped before it finished (${partial[0].result.summary.split('\n')[0].slice(0, 160)}) – its ${plural(projectChanges(partial[0].overlay).length, 'changed file')} are kept for you to check, not thrown away`);
        report.partial = true;
        usable = [partial[0]];
      }
    }
    for (const r of runs) {
      report.candidates.push({ worker: r.overlay.id, models: r.result.models, status: stopped.has(r.overlay.id) ? 'stopped (slower)' : r.result.status, files: projectChanges(r.overlay).length, summary: r.result.summary.slice(0, 500) });
    }
    if (!usable.length) {
      // a subtask may legitimately need no change (e.g. "verify X") – accept a clean 'done'
      const clean = runs.find((r) => r.result.status === 'done' && r.result.noChange) ?? runs.find((r) => r.result.status === 'done');
      report.status = clean ? 'done' : 'failed';
      if (clean) report.winner = { worker: clean.overlay.id, models: clean.result.models };
      if (clean?.result.noChange) report.noChange = clean.result.summary.slice(0, 1500);
      return report;
    }

    // ---- verify every candidate (objective evidence)
    const verifies = new Map<string, VerifyResult>();
    for (const r of usable) {
      const v = early.get(r.overlay.id) ?? (await this.verify(r.overlay, signal));
      verifies.set(r.overlay.id, v);
      const c = report.candidates.find((x) => x.worker === r.overlay.id);
      if (c) c.verify = v.skipped ? 'none' : v.ok ? 'passed' : `failed (${v.score.toFixed(2)})`;
    }

    // ---- rival tests: every candidate runs the others' reproducing tests (Agentless / CodeMonkeys)
    const cross = this.cfg.orchestrator.crossTest === false || usable.length < 2 ? undefined : await crossTest(usable.slice(0, 4).map((r) => ({ id: r.overlay.id, overlay: r.overlay })), integration, this.materializer, this.cfg, { signal, bus: this.bus, source: st.id });
    for (const [id, s] of cross?.scores ?? []) {
      const c = report.candidates.find((x) => x.worker === id);
      if (c && s.total) c.crossTests = `${s.passed}/${s.total}`;
    }

    // ---- council review (anonymous ranking); single candidates still get a reviewer when possible
    // the review rules of the project and the skills tagged review
    const reviewRules = [...this.rules.review.map((r) => r.body), stageGuidance(this.skills, ['review'])].filter(Boolean).join('\n\n');
    const candidates: Candidate[] = usable.map((r) => {
      const v = verifies.get(r.overlay.id)!;
      return { id: r.overlay.id, author: r.result.models[0] ?? '', authors: [...r.result.models, ...r.result.failovers.map((f) => f.from)], diff: r.overlay.diffAgainstParent(), summary: r.result.summary, verifyScore: v.skipped ? undefined : v.score, verifyOk: v.skipped ? undefined : v.ok, crossTests: cross?.scores.get(r.overlay.id) };
    });
    let winner: Winner = usable[0];
    let verdict: CouncilVerdict | undefined;
    // a cascade whose first candidate passed the build and tests needs no reviewer (as one model alone)
    // one agent (auto/single): no second model reviews its work – the build and tests do (Qwen Code)
    const reviewers = mode === 'single' || (report.cascade === 'first' && !reviewRules) ? 0 : usable.length > 1 || mode === 'council' ? this.cfg.orchestrator.councilSize : this.router.size > 1 || reviewRules ? 1 : 0;
    if (reviewers > 0) {
      try {
        verdict = await councilReview(this.router, {
          // tests passed: they already decide, a much slower reviewer is not waited for
          strictBand: this.hasChecks() && candidates.some((c) => c.verifyOk === true),
          task: `${st.title}\n${st.description}`,
          acceptance: plan.acceptance,
          candidates,
          reviewRules,
          reviewers,
          contextTokens: this.contextBudget(0.5, this.router.pick('reviewer', this.cfg.orchestrator.councilSize).map((h) => h.caps.key)),
          bus: this.bus,
          signal,
        });
        verdict.reviews.forEach((r) => this.used.add(r.reviewer));
        if (verdict.winner) winner = usable.find((u) => u.overlay.id === verdict!.winner!.id) ?? winner;
        report.verdict = { ranking: verdict.ranking, winnerIssues: verdict.winnerIssues, reviewers: verdict.reviews.map((r) => r.reviewer), independent: !!verdict.independent };
      } catch (e) {
        this.bus.warn(st.id, `council review failed: ${errorMessage(e)}`);
      }
    } else if (usable.length > 1) {
      const crossOf = (id: string) => { const s = cross?.scores.get(id); return s?.total ? s.passed / s.total : 0; };
      winner = [...usable].sort((a, b) => (verifies.get(b.overlay.id)?.score ?? 0) - (verifies.get(a.overlay.id)?.score ?? 0) || crossOf(b.overlay.id) - crossOf(a.overlay.id))[0];
    }
    this.bus.emitEvent('subtask.winner', { source: st.id, data: { worker: winner.overlay.id, models: winner.result.models } });
    if (winner.result.transcript?.length) this.winners.push({ subtask: st.id, worker: winner.overlay.id, model: winner.result.finalModel, verified: verifies.get(winner.overlay.id)?.ok === true && !verifies.get(winner.overlay.id)?.skipped, result: winner.result });
    // learn from the outcome: verified code (or, without tests, the council's pick) counts as a coder success
    for (const r of runs) {
      if (stopped.has(r.overlay.id)) continue;
      const v = verifies.get(r.overlay.id);
      const ok = !!v && r.result.status !== 'failed' && (v.skipped ? r === winner : v.ok);
      for (const m of new Set([...r.result.models, ...r.result.failovers.map((f) => f.from)])) this.router.recordOutcome(m, 'coder', r.result.failovers.some((f) => f.from === m) ? false : ok);
    }

    // ---- fix rounds: failing verification or blocking review issues
    let wv = verifies.get(winner.overlay.id)!;
    let blocking = (verdict?.winnerIssues ?? []).filter((i) => i.blocking);
    // the errors the work causes are fixed; a build that cannot run here is not
    const fixBuild = this.cfg.verify.fixFailures !== false && !(!wv.skipped && !wv.ok && (await this.cannotBuild(wv, signal)));
    // an agent that reached its step limit before it checked every requirement of the task: its
    // change passing the build says nothing of those – one round checks them on top of its work
    let unchecked = winner.result.status === 'max_steps' && this.cfg.verify.fixFailures !== false ? (winner.result.openRequirements ?? []) : [];
    if (unchecked.length) this.bus.info(st.id, `the agent reached its step limit with ${plural(unchecked.length, 'requirement')} of the task unchecked: one more round checks ${unchecked.length > 1 ? 'them' : 'it'}`);
    for (let round = 1; round <= 2 && !signal?.aborted && ((fixBuild && !wv.skipped && !wv.ok) || blocking.length || unchecked.length); round++) {
      const before = { blocking: blocking.map((b) => b.text), score: wv.skipped ? undefined : wv.score };
      const fixOverlay = winner.overlay.fork(`${winner.overlay.id}-fix${round}`);
      const problems = [
        !wv.skipped && !wv.ok ? `Verification failures:\n${verifyFailureText(wv)}` : '',
        blocking.length ? `Blocking review findings:\n${blocking.map((b) => `- ${b.text}`).join('\n')}` : '',
        unchecked.length ? `Requirements of the task not checked yet (the step limit came first) – check each one with a test against the code, and change the code where it does not hold:\n${unchecked.map((u) => `- ${u}`).join('\n')}` : '',
      ].filter(Boolean).join('\n\n');
      unchecked = [];
      const fixer = new AgentWorker(
        {
          id: fixOverlay.id,
          task: `${this.workerTask(st, plan, fullTask)}\n\nYour implementation is already applied, but it has problems that must be fixed now:\n${problems}`,
          acceptance: plan.acceptance,
          context: contextFor(winner.result.finalModel || winner.result.models[0] || models[0]?.caps.key || ''),
          // continue on the model that was still answering at the end, not the one that failed over
          model: winner.result.finalModel || winner.result.models[0] || models[0]?.caps.key || '',
          overlay: fixOverlay,
          maxSteps: this.cfg.orchestrator.maxStepsPerWorker > 0 ? Math.ceil(this.cfg.orchestrator.maxStepsPerWorker * 0.6) : undefined,
          skills: workerSkills,
        },
        this.router,
        this.cfg,
        { index: this.index, materializer: this.materializer, root: this.root, bus: this.bus, signal, external: this.external, inbox: this.inbox, onCheckpoint: this.onCheckpoint, askUser: this.askUserFor(fixOverlay.id) },
      );
      const fr = await fixer.run();
      fr.models.forEach((m) => this.used.add(m));
      for (const f of fr.failovers) (report.failovers ??= []).push({ worker: fixOverlay.id, ...f });
      this.recordSkills(fixOverlay.id, fr, workerSkills.reasons);
      report.fixes++;
      if (projectChanges(fixOverlay).length === 0) break;
      const fv = await this.verify(fixOverlay, signal);
      if (!fv.skipped) for (const m of fr.models) this.router.recordOutcome(m, 'coder', fv.ok);
      if (fv.skipped || fv.score >= wv.score) {
        const hadBlocking = blocking.length > 0;
        winner.overlay.absorb(fixOverlay);
        wv = fv;
        blocking = [];
        // the fix must be checked by a model that did not write it, not taken on the author's word
        if (hadBlocking && reviewers > 0) {
          try {
            const authors = [...new Set([...candidates.find((c) => c.id === winner.overlay.id)!.authors!, ...fr.models, ...fr.failovers.map((f) => f.from)])];
            const re = await councilReview(this.router, {
              task: `${st.title}\n${st.description}\n\nThis is the corrected version after review findings:\n${problems}`,
              acceptance: plan.acceptance,
              candidates: [{ id: winner.overlay.id, author: authors[0] ?? '', authors, diff: winner.overlay.diffAgainstParent(), summary: fr.summary, verifyScore: fv.skipped ? undefined : fv.score, verifyOk: fv.skipped ? undefined : fv.ok }],
              reviewRules,
              reviewers: 1,
              contextTokens: this.contextBudget(0.5, this.router.pick('reviewer', this.cfg.orchestrator.councilSize).map((h) => h.caps.key)),
              bus: this.bus,
              signal,
            });
            re.reviews.forEach((r) => this.used.add(r.reviewer));
            blocking = re.winnerIssues.filter((i) => i.blocking);
            (report.fixReviews ??= []).push({ round, reviewers: re.reviews.map((r) => r.reviewer), blocking: blocking.length, independent: !!re.independent });
            if (blocking.length) this.bus.warn(st.id, `fix re-reviewed: ${blocking.length} blocking findings left`);
          } catch (e) {
            this.bus.warn(st.id, `re-review of the fix failed: ${errorMessage(e)}`);
          }
        }
      } else break;
      // another round only when this one got somewhere: a fixer that ran out of steps, or a
      // fix that left as many blocking findings / an equal test score, would just repeat itself
      const repeated = blocking.length > 0 && blocking.every((b) => before.blocking.some((t) => sameFinding(t, b.text)));
      const progressed = (!wv.skipped && !wv.ok ? before.score === undefined || wv.score > before.score : true) && !repeated;
      if (fr.status === 'max_steps' || !progressed) {
        if ((!wv.skipped && !wv.ok) || blocking.length) this.bus.warn(st.id, `fix round ${round} made no progress${fr.status === 'max_steps' ? ' (step limit)' : ''}; no further rounds – the open findings are in the report`);
        break;
      }
    }

    if (blocking.length) report.openIssues = blocking.map((b) => b.text);
    const absorbed = integration.absorb(winner.overlay);
    if (absorbed.conflicts.length) this.bus.warn(st.id, `merge conflict: ${absorbed.conflicts.join(', ')} (conflict markers added)`);
    report.winner = { worker: winner.overlay.id, models: winner.result.models };
    report.status = 'done';
    return report;
  }

  private persist(st: SessionState, integration: Overlay): void {
    st.overlay = integration.toJSON();
    st.savedAt = new Date().toISOString();
    writeFileSync(join(this.sessionDir, 'session.json'), JSON.stringify(st, null, 1));
  }
}

/** the files an agent changed in the project – its throwaway files under SCRATCH_DIR are not a change */
function projectChanges(o: Overlay): string[] {
  return o.ownChanges().filter((p) => !inScratchDir(p));
}

function emptyUsage(): RunUsage {
  return { requests: 0, tokensIn: 0, tokensOut: 0, seconds: 0, byModel: {} };
}


function anySignal(...signals: Array<AbortSignal | undefined>): AbortSignal | undefined {
  const list = signals.filter((x): x is AbortSignal => !!x);
  return list.length > 1 ? AbortSignal.any(list) : list[0];
}

/** what the agent of Plan mode is told */
/** how many steps a review may take: reading the change, the code around it and its callers */
const REVIEW_STEPS = 80;

const PLAN_ROLE = `You plan a change; you do not make it. You cannot change files: search and read the code until you know how the task would be done, then call finish – its summary is the plan the user reads and approves. Write it in Markdown, in the language of the request. When the request asks a question (why something happens, where or how something works, whether something is missing), begin with:
## Finding
The answer: the cause or the facts, with file:line, and how sure you are. Then plan what would fix or complete it.
## Goal
One or two sentences: what is different when the work is done.
## Steps
Numbered, in the order they would be done. Each step: what changes, where (file and function or class) and why. Start at the place that brings in what the task is about, and say what the change leaves unused that goes too.
## Checks
How the change is verified: the build and test commands, the tests to add or run.
## Risks and open questions
Only real ones; leave the section out when there are none.
Name only files and symbols you have seen. Short code excerpts where they make a step clear – no full implementation.`;

const BUG_WORDS = /\b(fix|bug|crash|wrong|incorrect|broken|regression|leak|overflow|race|deadlock|hata|düzelt|yanlış|çök|sızıntı|taşma|bozuk)/i;

/**
 * Test-first guidance for workers (SWE-agent / Aider practice): reproduce bugs
 * before fixing them and leave tests behind, so verification has evidence
 * instead of depending only on LLM judges.
 */
export function testingGuidance(text: string, testCommand: string): string {
  const lines = ['TESTING (required):'];
  if (BUG_WORDS.test(text)) {
    lines.push(`- This looks like a bug fix: FIRST reproduce it with a failing test (or a minimal script in ${SCRATCH_DIR}/), run it and see it fail, THEN fix the code and run it again to see it pass.`);
  }
  if (testCommand.trim()) {
    lines.push(`- Add or extend tests for the behaviour you change, next to the existing tests and in their style. Run the suite with \`${testCommand.trim()}\` and make it pass.`);
  } else {
    lines.push(`- The project has no configured test command: write a small self-check that exercises your change under ${SCRATCH_DIR}/ (a script or a test file), run it with run_command, and mention it in your finish summary.`);
  }
  lines.push(`- Throwaway files (self-checks, reproduction scripts, temporary folders) go under ${SCRATCH_DIR}/ only: that folder is never applied or committed, so the delivered change holds only real project files.`);
  lines.push('- Do not delete or weaken existing tests to make them pass.');
  return lines.join('\n');
}

export function renderReport(r: RunReport, diff: string): string {
  const st = diffStat(diff);
  const lines: string[] = [
    `# Kurultay Run Report`,
    '',
    `- **Session:** ${r.sessionId}`,
    `- **Status:** ${r.status}`,
    `- **Mode:** ${r.mode} · **Iterations:** ${r.iterations}`,
    `- **Changed files:** ${r.changedFiles.length} (+${st.added} / -${st.removed})`,
    `- **Models used:** ${r.modelsUsed.join(', ') || '-'}`,
    ...(r.usage ? [`- **Usage:** ${plural(r.usage.requests, 'request')} · ${fmtTokens(r.usage.tokensIn)} in / ${fmtTokens(r.usage.tokensOut)} out tokens · ${fmtDuration(r.usage.seconds)}${r.resumed ? ' (including the resumed session)' : ''}`] : []),
    ...(r.stopReason ? [`- **Stopped:** ${r.stopReason} – continue with \`kurultay run --resume ${r.sessionId}\``] : []),
    ...(r.status === 'cancelled' ? ['- **Cancelled:** the plan was not approved, no code was written'] : []),
    '',
    '## Task',
    '',
    r.task,
    '',
    '## Plan',
    '',
    r.plan.understanding || '-',
    '',
    `Plan authors: ${r.plan.authors.join(', ') || '-'}`,
    '',
    ...(r.plan.acceptance.length ? ['### Acceptance criteria', '', ...r.plan.acceptance.map((a) => `- ${a}`), ''] : []),
    '## Subtasks',
    '',
  ];
  for (const s of r.subtasks) {
    lines.push(`### ${s.subtask.id} – ${s.subtask.title} (${s.status}, iteration ${s.iteration})`, '');
    if (s.localized?.length) lines.push(`Localised: ${s.localized.map((l) => `\`${l}\``).join(', ')}`, '');
    for (const c of s.candidates) {
      const win = s.winner?.worker === c.worker ? ' 🏆' : '';
      lines.push(`- \`${c.worker}\` [${c.models.join(', ')}] → ${c.status}, ${plural(c.files, 'file')}, verification: ${c.verify ?? '-'}${c.crossTests ? `, rival tests: ${c.crossTests}` : ''}${win}`);
    }
    if (s.verdict) {
      const how = s.verdict.independent
        ? 'independent (no author reviewed its own code)'
        : s.candidates.length > 1 && s.verdict.reviewers.length
          ? 'partly independent (reviewers also wrote candidates; votes for their own candidates were not counted)'
          : '⚠ no independent review (no usable model other than the authors)';
      lines.push('', `Reviewers: ${s.verdict.reviewers.join(', ') || '-'} – ${how}`);
    }
    if (s.verdict?.ranking.length) lines.push('', `Council ranking: ${s.verdict.ranking.map((x) => `${x.id} (${x.points})`).join(' > ')}`);
    if (s.verdict?.winnerIssues.length) lines.push('', 'Review findings:', ...s.verdict.winnerIssues.map((i) => `- ${i.blocking ? '**[blocking]** ' : ''}${i.text} – _${i.reviewer}_`));
    if (s.fixes) lines.push('', `Fix rounds: ${s.fixes}`);
    for (const fr of s.fixReviews ?? []) lines.push(`- fix ${fr.round} re-reviewed (${fr.reviewers.join(', ') || '-'}): ${fr.blocking ? `${fr.blocking} blocking findings left` : 'no blocking findings'}`);
    if (s.failovers?.length) lines.push('', 'Model failovers (a model stopped answering):', ...s.failovers.map((f) => `- \`${f.worker}\` step ${f.step}: ${f.from} → ${f.to} (${f.reason})`));
    lines.push('');
  }
  if (r.finalVerify) lines.push('## Final verification', '', renderVerify(r.finalVerify), '');
  if (r.merge) {
    lines.push('## Applied to the project', '', `Written: ${r.merge.written.length}, deleted: ${r.merge.deleted.length}, 3-way merged: ${r.merge.merged3way.length}, conflicts: ${r.merge.conflicts.length}`);
    if (r.merge.conflicts.length) lines.push('', 'Conflicting files (resolve the markers by hand):', ...r.merge.conflicts.map((c) => `- ${c}`));
    lines.push('');
  }
  if (r.skills && (r.skills.used.length || r.skills.available)) {
    lines.push('## Skills', '', `Found: ${r.skills.available}`);
    if (r.skills.used.length) {
      lines.push('', '| Skill | Worker | How | Why |', '|---|---|---|---|', ...r.skills.used.map((u) => `| ${u.name} | ${u.worker} | ${u.how === 'preload' ? 'preloaded' : 'loaded by the model'} | ${u.reason ?? '-'} |`));
    } else lines.push('', 'No skills were used in this run.');
    if (r.skills.diagnostics.length) lines.push('', 'Warnings:', ...r.skills.diagnostics.map((d) => `- ${d.path}: ${d.message}`));
    lines.push('');
  }
  if (r.usage && Object.keys(r.usage.byModel).length) lines.push('## Model usage', '', ...renderUsageTable(r.usage), '');
  if (r.usage?.prompt?.requests) lines.push(...renderPromptMakeup(r.usage.prompt), '');
  if (r.timing) lines.push(...renderTiming(r.timing), '');
  lines.push('## Changes', '', `Full diff: \`${r.diffPath}\``, '');
  return lines.join('\n');
}

/** Average size of each part of a coding request's prompt – what to trim first. */
export function renderPromptMakeup(p: { requests: number } & Record<string, number>): string[] {
  const parts = ['system', 'tools', 'task', 'history'].filter((k) => p[k] !== undefined);
  const total = parts.reduce((a, k) => a + p[k], 0) || 1;
  const label: Record<string, string> = { system: 'System prompt', tools: 'Tool declarations', task: 'Task + project context', history: 'Conversation so far' };
  return [
    `## Prompt makeup (${plural(p.requests, 'coding request')})`,
    '',
    '| Part | Avg. tokens per request | Share |',
    '|---|---:|---:|',
    ...parts.map((k) => `| ${label[k]} | ${Math.round(p[k] / p.requests)} | ${Math.round((p[k] / total) * 100)}% |`),
  ];
}

/** Usage of the last `n` runs from session.json files, newest first. */
export function loadRunUsage(stateDir: string, n = 10): Array<{ id: string; task: string; status: string; usage: RunUsage }> {
  const dir = join(stateDir, 'sessions');
  if (!existsSync(dir)) return [];
  const out: ReturnType<typeof loadRunUsage> = [];
  for (const id of readdirSync(dir).sort().reverse()) {
    if (out.length >= n) break;
    try {
      const st = JSON.parse(readFileSync(join(dir, id, 'session.json'), 'utf8')) as Partial<SessionState>;
      if (!st.usage) continue;
      const rep = existsSync(join(dir, id, 'REPORT.md')) ? readFileSync(join(dir, id, 'REPORT.md'), 'utf8') : '';
      out.push({ id, task: st.task ?? '', status: rep.match(/\*\*(?:Status|Durum):\*\* (\S+)/)?.[1] ?? st.phase ?? '?', usage: st.usage });
    } catch {
      /* not a run session */
    }
  }
  return out;
}

export function mergeUsage(into: RunUsage, u: RunUsage): RunUsage {
  into.requests += u.requests;
  into.tokensIn += u.tokensIn;
  into.tokensOut += u.tokensOut;
  into.seconds += u.seconds;
  for (const [k, m] of Object.entries(u.byModel)) {
    const t = (into.byModel[k] ??= { requests: 0, tokensIn: 0, tokensOut: 0, ms: 0, errors: 0, truncated: 0 });
    for (const f of ['requests', 'tokensIn', 'tokensOut', 'ms', 'errors', 'truncated'] as const) t[f] += m[f];
    for (const f of ['editFails', 'noToolCalls', 'loopStops'] as const) if (m[f]) t[f] = (t[f] ?? 0) + m[f]!;
  }
  return into;
}

/** Markdown table of per-model consumption (REPORT.md, /stats). */
export function renderUsageTable(u: RunUsage): string[] {
  const rows = Object.entries(u.byModel).sort((a, b) => b[1].tokensIn + b[1].tokensOut - (a[1].tokensIn + a[1].tokensOut));
  return [
    '| Model | Requests | Tokens in | Tokens out | Avg. response | Errors | Truncated | Failed edits | No tool call | Loops |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...rows.map(([k, m]) => `| ${k} | ${m.requests} | ${fmtTokens(m.tokensIn)} | ${fmtTokens(m.tokensOut)} | ${m.requests ? (m.ms / m.requests / 1000).toFixed(1) + ' s' : '-'} | ${m.errors} | ${m.truncated} | ${m.editFails ?? 0} | ${m.noToolCalls ?? 0} | ${m.loopStops ?? 0} |`),
  ];
}

export function fmtTokens(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 10_000 ? `${Math.round(n / 1000)}K` : String(n);
}

export function fmtDuration(sec: number): string {
  return sec >= 3600 ? `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min` : sec >= 60 ? `${Math.floor(sec / 60)} min ${Math.round(sec % 60)} s` : `${sec.toFixed(1)} s`;
}

/** Plan as shown for approval (console /plan, run --approve-plan). */
export function renderPlan(plan: Plan, mode: RunMode): string {
  const lines = [`Plan (${mode} mode, ${plural(plan.subtasks.length, 'subtask')}; authors: ${plan.authors.join(', ') || '-'})`];
  if (plan.understanding) lines.push('', plan.understanding);
  for (const s of plan.subtasks) {
    lines.push('', `${s.id}. ${s.title}${s.critical ? ' [critical]' : ''}${s.dependsOn.length ? ` (after: ${s.dependsOn.join(', ')})` : ''}`, ...s.description.split('\n').map((l) => `   ${l}`));
    if (s.files.length) lines.push(`   files: ${s.files.join(', ')}`);
  }
  if (plan.acceptance.length) lines.push('', 'Acceptance criteria:', ...plan.acceptance.map((a) => `  - ${a}`));
  return lines.join('\n');
}

/**
 * One fine-tuning example in the OpenAI chat format ({messages, tools}) that LLaMA-Factory,
 * axolotl, Unsloth and most trainers read; extra fields are ignored by them.
 */
export function trajectoryRecord(st: { sessionId: string; task: string }, w: { subtask: string; worker: string; model: string; result: WorkerResult }): Record<string, unknown> {
  return {
    messages: w.result.transcript,
    ...(w.result.toolSpecs?.length ? { tools: w.result.toolSpecs } : {}),
    meta: { session: st.sessionId, subtask: w.subtask, worker: w.worker, model: w.model, steps: w.result.steps, task: st.task.split('\n')[0].slice(0, 200) },
  };
}
