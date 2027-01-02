import { randomUUID } from 'node:crypto';
import type { JiraLineKind } from '../integrations/jira-progress.js';
import { describePurpose, describeTool } from '../ui/activity.js';
import { commandIn, commandOf as commandOfStep, type AgentEvent } from '../agents/driver.js';
import type { KEvent } from '../util/events.js';
import { plural } from '../util/text.js';

/** the source of an explore helper (w1.explore2) */
const HELPER = /\.explore\d+$/;

/**
 * The work log of the desktop app: one run told as stages (Prepare, Project, Agent, Build &
 * tests, Apply / Deliver), every stage as steps (search, read, edit, run…) and every step with the
 * detail under it (the command and its output, the lines read, the diff of an edit). It is built
 * from the run's events and, for Jira work, from the Jira worker's progress lines; the app shows
 * the snapshot and saves it with the session or the issue.
 */

/** warn: finished without doing its part (e.g. the build could not run here) */
export type StageState = 'next' | 'running' | 'done' | 'failed' | 'waiting' | 'warn';

export interface LogStep {
  /** time since the start, m:ss */
  t: string;
  /** what kind of step: search, read, edit, write, run, todo, skill, git, info, analysis, plan, model, change, wait, warn, fail, ok, pend, tool */
  k: string;
  what: string;
  /** shown dimmed (pending, waiting) */
  dim?: boolean;
  /** detail lines under the step */
  logs: string[];
  /** a page the step made (the merge request): the app shows a button that opens it */
  link?: string;
}

export interface LogStage {
  id: string;
  name: string;
  st: StageState;
  summary: string;
  /** how long the stage took (or runs), m:ss */
  time: string;
  lines: LogStep[];
}

export interface WorkLogSnapshot {
  kind: 'session' | 'jira';
  startedAt: number;
  endedAt?: number;
  stages: LogStage[];
}

/**
 * What of a log is new since the window last read it: the stages as they are now, each with the numbers of its steps
 * in order, and only the steps that are new or changed. A long turn's log is hundreds of KB, and it changes several
 * times a second – sent whole each time, the window spent its time copying and drawing it instead of scrolling.
 */
export interface WorkLogChanges {
  /** which log this is, and up to where it was read: given back with the next question */
  uid: string;
  rev: number;
  kind: WorkLogSnapshot['kind'];
  startedAt: number;
  endedAt?: number;
  stages: Array<Omit<LogStage, 'lines'> & { ids: number[] }>;
  steps: Array<[id: number, step: LogStep]>;
}

export type StageId = 'prepare' | 'project' | 'agent' | 'verify' | 'apply' | 'deliver';

const MAX_LOG_LINES = 200;
const MAX_LINE = 400;
const MAX_STEPS = 400;

const STAGES: Record<WorkLogSnapshot['kind'], Array<{ id: StageId; name: string; summary: string; pending: string[] }>> = {
  // a project session's turn is its steps as they come (Qwen Code): no stages set out before – a
  // step of the project's analysis, the build or the changes is there only when it happens
  session: [{ id: 'agent', name: '', summary: '', pending: [] }],
  jira: [
    { id: 'prepare', name: 'Prepare', summary: 'fetch · work tree · submodules', pending: [] },
    { id: 'project', name: 'Project', summary: 'skills · rules', pending: ['runs when the work tree is ready'] },
    { id: 'agent', name: 'Agent', summary: '', pending: ['starts when the project is ready'] },
    { id: 'deliver', name: 'Deliver', summary: 'commit · push · merge request · comment on the issue', pending: ['commit and push the branch', 'merge request', 'comment with the link, the build/test result and the files'] },
  ],
};

/** Kind of step for a tool call. */
export function toolKind(tool: string): string {
  if (/^(read_file|skill_file)$/.test(tool)) return 'read';
  if (/^(search_code|grep|find_symbol|list_dir|list_files|repo_map|search)$/.test(tool)) return 'search';
  if (/^(edit_file|replace_lines|rename_symbol|apply_patch|replace_in_file|delete_file)$/.test(tool)) return 'edit';
  if (tool === 'write_file') return 'write';
  if (/^(run_command|shell|run_tests|build)$/.test(tool)) return 'run';
  if (tool === 'todo_write') return 'todo';
  if (tool === 'skill') return 'skill';
  if (tool === 'finish') return 'ok';
  return 'tool';
}

const fmtClock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
const short = (model: unknown) => String(model ?? '').split('@')[0];
const clip = (s: string) => (s.length > MAX_LINE ? s.slice(0, MAX_LINE - 1) + '…' : s);

export class WorkLog {
  readonly startedAt: number;
  endedAt?: number;
  readonly stages: Array<LogStage & { started?: number; ended?: number; pending: boolean }>;
  private current: StageId | undefined;
  /** the last step of every worker: the tool's output and the diff of an edit go under it */
  private readonly lastOf = new Map<string, LogStep>();
  /** open model requests: model → since */
  private readonly inflight = new Map<string, number>();
  private waitStep: LogStep | undefined;
  private analysisStep: LogStep | undefined;
  private steps = 0;
  /** steps of a flat log (its summary) */
  private flatSteps = 0;
  /** the agents' own steps (model turns); `steps` counts the tool calls */
  private turns = 0;
  private workers = new Set<string>();
  /** the todo list of the agent at work now (each agent – task, candidate, retry – has its own) */
  todos: Array<{ content: string; status: string }> = [];
  /** the agent the shown list belongs to (T1, T1-2, T1r-1…) */
  todoOwner: string | undefined;
  private readonly uid = randomUUID();
  private rev = 0;
  private stepIds = 0;
  /** each step's number, what it said when it was last looked at, and at which look that had changed */
  private readonly seen = new WeakMap<LogStep, { id: number; print: string; rev: number }>();
  private readonly todoBy = new Map<string, Array<{ content: string; status: string }>>();
  /** called after every change (the app throttles what it sends) */
  onChange?: () => void;

  constructor(
    readonly kind: WorkLogSnapshot['kind'],
    private readonly now: () => number = Date.now,
  ) {
    this.startedAt = now();
    this.stages = STAGES[kind].map((s) => ({ id: s.id, name: s.name, st: 'next' as StageState, summary: s.summary, time: '', pending: true, lines: s.pending.map((p) => ({ t: '', k: 'pend', what: p, dim: true, logs: [] })) }));
  }

  /** A saved log, shown again (nothing more is added to it). */
  static from(s: WorkLogSnapshot): WorkLog {
    const w = new WorkLog(s.kind, () => s.endedAt ?? s.startedAt);
    Object.assign(w, { startedAt: s.startedAt, endedAt: s.endedAt });
    w.stages.splice(0, w.stages.length, ...s.stages.map((x) => ({ ...x, pending: false })));
    w.flatSteps = w.stages.reduce((n, x) => n + x.lines.length, 0);
    return w;
  }

  private stage(id: StageId) {
    return this.stages.find((s) => s.id === id) ?? this.stages[this.stages.length - 1];
  }

  private changed(): void {
    this.onChange?.();
  }

  /** a log of steps only (a project session): every stage id is its one list, and its summary counts the steps */
  private get flat(): boolean {
    // a session's log of an earlier version keeps its stages
    return this.kind === 'session' && this.stages.length === 1;
  }

  /** Start a stage: the one before it is done (unless it failed or waits). */
  begin(id: StageId, summary?: string): void {
    if (this.flat && summary !== undefined) summary = undefined;
    const s = this.stage(id);
    if (this.current && this.current !== s.id) {
      const prev = this.stage(this.current);
      if (prev.st === 'running') this.close(prev, 'done');
    }
    // a stage that is skipped over (e.g. no work tree for a session) is not left "next"
    for (const x of this.stages) {
      if (x === s) break;
      if (x.st === 'next' && x.pending) {
        x.lines = [];
        x.pending = false;
      }
    }
    if (s.pending) {
      s.lines = [];
      s.pending = false;
    }
    if (s.st !== 'running') {
      s.st = 'running';
      // a stage opened again (a late line of the agent after the build began) keeps its first start: its time is the whole stage
      if (s.started === undefined) s.started = this.now();
      s.ended = undefined;
    }
    if (summary !== undefined) s.summary = summary;
    this.current = s.id as StageId;
    this.waitStep = undefined;
    this.changed();
  }

  private close(s: (typeof this.stages)[number], st: StageState): void {
    s.st = st;
    s.ended = this.now();
    if (s.started !== undefined) s.time = fmtClock(s.ended - s.started);
  }

  /** Set the state of a stage (done, failed, waiting). */
  end(id: StageId, st: StageState = 'done', summary?: string): void {
    // one list of steps: it ends with the turn (finish), not when a part of the work ends
    if (this.flat) return;
    const s = this.stage(id);
    if (s.pending) {
      s.lines = [];
      s.pending = false;
    }
    if (s.started === undefined) s.started = this.now();
    this.close(s, st);
    if (summary !== undefined) s.summary = summary;
    if (this.current === id) this.current = undefined;
    this.changed();
  }

  summary(id: StageId, text: string): void {
    if (this.flat) return;
    this.stage(id).summary = text;
    this.changed();
  }

  /** Add a step to a stage (default: the running one). */
  step(k: string, what: string, logs: string[] = [], opts: { stage?: StageId; dim?: boolean } = {}): LogStep {
    const id = opts.stage ?? this.current ?? 'agent';
    if (this.stage(id).pending) this.begin(id);
    const s = this.stage(id);
    const step: LogStep = { t: fmtClock(this.now() - this.startedAt), k, what: clip(what), ...(opts.dim ? { dim: true } : {}), logs: [] };
    this.add(step, logs);
    s.lines.push(step);
    if (s.lines.length > MAX_STEPS) s.lines.splice(0, s.lines.length - MAX_STEPS);
    if (this.flat) s.summary = plural(++this.flatSteps, 'step');
    if (k !== 'wait') this.waitStep = undefined;
    this.changed();
    return step;
  }

  /** New text for a step (a progress count that grows). */
  retitle(step: LogStep, what: string): void {
    step.what = clip(what);
    this.changed();
  }

  /** Detail lines under a step (kept to a few hundred). */
  add(step: LogStep, lines: string[]): void {
    for (const l of lines.flatMap((x) => String(x).split('\n'))) {
      if (step.logs.length >= MAX_LOG_LINES) {
        if (!step.logs[step.logs.length - 1].startsWith('…')) step.logs.push('… (more in the session folder)');
        break;
      }
      step.logs.push(clip(l));
    }
    this.changed();
  }

  /** Run finished: running stages end with this state, stages never reached stay as they are. */
  finish(st: StageState = 'done'): void {
    for (const s of this.stages) if (s.st === 'running') this.close(s, st);
    this.current = undefined;
    this.endedAt = this.now();
    this.changed();
  }

  /** One event of the run (Orchestrator, workers, analyzer). */
  onEvent(e: KEvent): void {
    const d = e.data ?? {};
    const src = e.source ?? '';
    switch (e.type) {
      case 'run.start':
        this.begin('agent', `${plural(Number(d.models ?? 0), 'model')}`);
        break;
      case 'run.plan': {
        const subtasks = (d.subtasks as string[] | undefined) ?? [];
        const acceptance = (d.acceptance as string[] | undefined) ?? [];
        if (subtasks.length > 1 || d.round !== 1 || acceptance.length) {
          this.step('plan', `${String(d.mode ?? 'single')} · ${plural(subtasks.length, 'subtask')}${Number(d.round ?? 1) > 1 ? ` · round ${String(d.round)}` : ''}`, [...subtasks.map((t, i) => `${i + 1}. ${t}`), ...acceptance.map((a) => `✓ ${a}`)], { stage: 'agent' });
        }
        break;
      }
      case 'subtask.start':
        this.step('info', `subtask ${src}: ${String(d.title ?? '')}`, [`models: ${((d.models as string[] | undefined) ?? []).map(short).join(', ')}`], { stage: 'agent' });
        break;
      case 'worker.tool': {
        this.steps++;
        const tool = String(d.tool ?? '');
        const args = (d.args ?? {}) as Record<string, unknown>;
        const written = tool === 'todo_write' && Array.isArray(args.todos) ? (args.todos as Array<Record<string, unknown>>).map((t) => ({ content: String(t.content ?? t.title ?? ''), status: String(t.status ?? 'pending') })) : [];
        const what = tool === 'todo_write' ? plural(written.length || 1, 'item') : describeTool(tool, args);
        const logs = tool === 'todo_write' ? written.map((t) => `${t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[>]' : '[ ]'} ${t.content}`) : /^(run_command|shell)$/.test(tool) ? [`$ ${String(args.command ?? args.cmd ?? '')}`] : [];
        this.lastOf.set(src, this.step(toolKind(tool), `${this.who(src)}${what}`, logs, { stage: 'agent' }));
        break;
      }
      case 'worker.todos': {
        const list = Array.isArray(d.todos) ? (d.todos as Array<Record<string, unknown>>).map((t) => ({ content: String(t.content ?? ''), status: String(t.status ?? 'pending') })) : [];
        this.todoBy.set(src, list);
        this.todos = list;
        this.todoOwner = src;
        this.onChange?.();
        break;
      }
      case 'worker.start': {
        // a helper (explore) answers one question for the agent: it keeps the agent's list
        if (HELPER.test(src)) {
          this.lastOf.set(src, this.step('model', `a helper agent looks into: ${String(d.task ?? '').split('\n')[0].slice(0, 160)}`, [], { stage: 'agent' }));
          break;
        }
        // a new agent (another task, a retry, a fix round) shows its own list once it has one; until
        // then the last list stays (an empty panel says nothing)
        this.workers.add(src);
        this.lastOf.set(src, this.step('model', `${this.who(src)}the agent starts on ${short(d.model)}`, [], { stage: 'agent' }));
        const own = this.todoBy.get(src);
        if (own && this.todoOwner !== src) {
          this.todos = own;
          this.todoOwner = src;
        }
        break;
      }
      case 'worker.tool.done': {
        const step = this.lastOf.get(src);
        const out = String(d.output ?? '');
        // edits and writes get their diff (tool.edit / tool.write); the todo list is shown already
        if (!step || !out || /^(edit_file|replace_lines|write_file|todo_write|apply_patch|replace_in_file)$/.test(String(d.tool)) && !d.error) break;
        this.add(step, d.error ? out.split('\n').map((l) => `! ${l}`) : out.split('\n'));
        break;
      }
      case 'tool.edit':
      case 'tool.write': {
        const step = this.lastOf.get(src);
        if (step && typeof d.diff === 'string' && d.diff) this.add(step, d.diff.split('\n'));
        break;
      }
      case 'worker.failover':
        if (/kept for other work/.test(String(d.reason ?? ''))) this.step('model', `${short(d.from)} works for a Jira issue now – continuing on ${short(d.to)}`, [], { stage: 'agent' });
        else this.step('warn', `${short(d.from)} stopped answering – continuing on ${short(d.to)}`, [], { stage: 'agent' });
        break;
      case 'worker.inbox':
        this.step('change', 'the agent read the change and follows it from now on', [], { stage: 'agent' });
        break;
      case 'worker.progress':
        this.step('info', `${this.who(src)}${String(d.steps)} steps in ${String(d.minutes)} min (${String(d.look)} reads/searches, ${String(d.change)} edits, ${String(d.run)} commands) – told where its steps went`, [], { stage: 'agent' });
        break;
      case 'worker.budget':
        this.step('warn', `${this.who(src)}${String(d.left)} of ${String(d.maxSteps)} steps left – told to stop exploring and finish with its result`, [], { stage: 'agent' });
        break;
      case 'worker.report':
        this.step('info', `${this.who(src)}the step limit is reached – its report: ${e.message ?? ''}`, [], { stage: 'agent' });
        break;
      case 'worker.guard':
        this.step('warn', `${this.who(src)}${e.message ?? 'the agent repeats itself'}`, [], { stage: 'agent' });
        break;
      case 'worker.end': {
        if (HELPER.test(src)) {
          this.step(d.status === 'done' ? 'ok' : 'warn', `the helper ${d.status === 'done' ? 'answered' : `stopped (${String(d.status)})`} after ${plural(Number(d.steps ?? 0), 'step')}`, [], { stage: 'agent' });
          break;
        }
        const files = Number(d.files ?? 0);
        this.turns += Number(d.steps ?? 0);
        // the agent said it is done: its list is done too (an item left open is not shown as current)
        if (d.status === 'done') this.closeTodos(src);
        if (d.noChange) this.step('ok', `${this.who(src)}nothing to change – the agent checked and found the work already done, or not fitting this code`, String(d.summary ?? '').split('\n').filter(Boolean), { stage: 'agent' });
        else this.step(d.status === 'done' ? 'ok' : 'warn', `${this.who(src)}the agent ${d.status === 'done' ? 'is done' : `stopped (${String(d.status)})`}${files ? ` – ${plural(files, 'file')} changed` : ''}`, [], { stage: 'agent' });
        this.summary('agent', `${[...new Set([...this.workers].map((w) => w))].length > 1 ? `${plural(this.workers.size, 'agent')} · ` : ''}${this.turns ? `${plural(this.turns, 'step')} · ${plural(this.steps, 'tool call')}` : plural(this.steps, 'step')}${files ? ` · ${plural(files, 'file')}` : ''}`);
        break;
      }
      case 'skill.load':
        this.step('skill', `${String(d.name ?? '')} (${d.how === 'preload' ? 'loaded for the task' : 'opened by the agent'})`, [], { stage: this.current ?? 'agent' });
        break;
      case 'analyze.start':
        this.analysisStep = this.step('analysis', String(e.message ?? 'summarising files'), [], { stage: 'project' });
        break;
      case 'analyze.progress':
        if (!this.analysisStep) this.analysisStep = this.step('analysis', 'summarising files', [], { stage: 'project' });
        if (d.phase === 'files') {
          this.analysisStep.what = `${Number(d.done ?? 0)}/${Number(d.total ?? 0)} files summarised`;
          this.changed();
        } else if (d.module) this.add(this.analysisStep, [`module ${String(d.module)}`]);
        break;
      case 'analyze.done':
        if (this.analysisStep) this.add(this.analysisStep, [`done${Number(d.failures ?? 0) ? ` – ${plural(Number(d.failures), 'failure')}` : ''}`]);
        this.analysisStep = undefined;
        break;
      case 'run.verify': {
        const steps = (d.steps as Array<{ name: string; command: string; ok: boolean; ms: number; tail?: string }> | undefined) ?? [];
        this.begin('verify', steps.map((s) => s.command).join(' · ') || (d.note ? 'skipped – the build cannot run here' : 'no build/test commands'));
        if (d.skipped) this.step('warn', d.note ? `skipped – ${String(d.note)}` : 'no build/test commands – the changes are not compiled or tested', [], { stage: 'verify' });
        // the agent ran them itself after its last change: that run is the result (not run again)
        if (d.byAgent) {
          this.step('run', `${steps.map((s) => s.command).join(' · ')} – passed when the agent ran ${steps.length === 1 ? 'it' : 'them'} after its last change`, [], { stage: 'verify' });
          this.end('verify', 'done');
          break;
        }
        for (const s of steps) this.step(s.ok ? 'run' : 'fail', `${s.name}: ${s.command} – ${s.ok ? 'passed' : 'FAILED'} in ${Math.round(s.ms / 100) / 10} s`, [`$ ${s.command}`, ...(s.tail ? s.tail.split('\n') : [])], { stage: 'verify' });
        // not built or tested (no commands, or the build cannot run here): orange, not green; a
        // failure stays red unless a later round passes
        this.end('verify', d.skipped ? 'warn' : d.ok ? 'done' : 'failed');
        // a failed build goes back to the agent (next round)
        if (!d.ok && !d.skipped) this.begin('agent');
        break;
      }
      case 'run.merge': {
        const target = this.kind === 'jira' ? 'deliver' : 'apply';
        const files = [...((d.written as string[] | undefined) ?? []), ...((d.deleted as string[] | undefined) ?? []).map((f) => `- ${f}`)];
        this.begin(target);
        // a session's own turn says what changed in the folder at its end (with the lines added and removed)
        if (this.flat) break;
        this.step('ok', this.kind === 'jira' ? 'changes written to the work tree' : `the changes are in ${String(d.root ?? 'the project')} – Discard puts the folder back as it was`, files, { stage: target });
        if (this.kind === 'session') this.end('apply', 'done', `${plural(files.length, 'file')} changed`);
        break;
      }
      case 'run.end':
        // the work is complete: no list is left half ticked
        if (d.status === 'completed') for (const w of [...this.todoBy.keys()]) this.closeTodos(w);
        if (this.stage('verify').pending) {
          this.stage('verify').lines = [];
          this.stage('verify').pending = false;
        }
        break;
      case 'log.warn': {
        const msg = (e.message ?? '').split('\n')[0];
        if (/stopped answering|answers too late|^retrying/i.test(msg)) break;
        this.step('warn', msg);
        break;
      }
      case 'log.error':
        this.step('fail', (e.message ?? '').split('\n')[0]);
        break;
      case 'log.info':
        if (e.source === 'verify' && typeof d.source === 'string') {
          this.step('run', `build/test commands from ${d.source}`, [d.build ? `build: ${String(d.build)}` : '', d.test ? `test: ${String(d.test)}` : ''].filter(Boolean), { stage: 'project' });
        }
        break;
      case 'llm.request':
        if (e.source) this.inflight.set(e.source, this.now());
        break;
      case 'llm.response':
      case 'llm.error':
        if (e.source) this.inflight.delete(e.source);
        break;
    }
  }

  /** Every open item of an agent's list is done (the agent finished). */
  private closeTodos(worker: string): void {
    const list = this.todoBy.get(worker);
    if (!list?.some((t) => t.status !== 'completed')) return;
    const done = list.map((t) => ({ ...t, status: 'completed' }));
    this.todoBy.set(worker, done);
    if (this.todoOwner === worker) this.todos = done;
    this.changed();
  }

  /** "T1-2 · " when several agents work at once. */
  private who(worker: string): string {
    return this.workers.size > 1 && worker ? `${worker} · ` : '';
  }

  /** Called every few seconds: after a quiet stretch, one "waiting for …" step (updated, not repeated). */
  heartbeat(quietMs = 30_000, purpose?: string): void {
    const s = this.current ? this.stage(this.current) : undefined;
    if (!s || s.st !== 'running') return;
    const last = s.lines[s.lines.length - 1];
    const lastAt = last ? this.startedAt + parseClock(last.t) : this.startedAt;
    if (last !== this.waitStep && this.now() - lastAt < quietMs) return;
    const open = [...this.inflight.entries()].sort((a, b) => a[1] - b[1])[0];
    const text = open ? `still working · waiting for ${short(open[0])} for ${fmtSpan(this.now() - open[1])}${purpose ? ` (${describePurpose(purpose)})` : ''}` : 'still working';
    if (this.waitStep && last === this.waitStep) {
      this.waitStep.what = text;
      this.changed();
    } else this.waitStep = this.step('wait', text, [], { dim: true });
  }

  /** One progress line of the Jira worker. */
  onJiraLine(text: string, kind: JiraLineKind): void {
    const [head, ...rest] = text.split('\t');
    const value = rest.join('\t');
    switch (kind) {
      case 'issue':
      case 'pass':
      case 'step': // the events tell the agent's steps in more detail
        return;
      case 'info': {
        if (!value) return void this.step('info', text, [], /^not committed/.test(text) ? { stage: 'deliver' } : {});
        const key = head.trim();
        if (/^(repo|branch|submods|resume|request)$/.test(key)) {
          this.begin('prepare');
          this.step(key === 'request' ? 'change' : key === 'resume' ? 'info' : 'git', `${key === 'submods' ? 'submodules' : key}: ${value}`, [], { stage: 'prepare' });
        } else {
          this.begin('project');
          this.step(key === 'skills' ? 'skill' : key === 'analysis' ? 'analysis' : /^(build|test|verify)$/.test(key) ? 'run' : key === 'models' ? 'model' : 'info', `${key}: ${value}`, [], { stage: 'project' });
        }
        return;
      }
      case 'change':
        this.step('change', text, [], { stage: 'agent' });
        return;
      case 'warn':
        if (/no change .*nothing to commit/.test(text)) {
          this.begin('deliver');
          this.step('warn', text, [], { stage: 'deliver' });
          this.end('deliver', 'done', 'no change – nothing to commit');
        } else if (/no model answered for .* paused/.test(text)) {
          this.step('warn', text);
          this.finish('waiting');
        } else this.step('warn', text);
        return;
      case 'fail':
        this.step('fail', text);
        this.finish('failed');
        return;
      case 'ok': {
        this.begin('deliver');
        const link = /(https?:\/\/\S+)/.exec(text)?.[1];
        const step = this.step('ok', text.replace(/:\s*https?:\/\/\S+$/, ''), link ? [link] : [], { stage: 'deliver' });
        if (link) step.link = link;
        this.end('deliver', 'done');
        return;
      }
      default:
        this.step('info', text);
    }
  }

  /** steps of a ready-made agent's tool calls, by its call id (an update changes the same step) */
  private readonly agentSteps = new Map<string, { line: LogStep; /** the command its lines begin with */ cmd?: string; ended?: boolean }>();

  /**
   * A ready-made agent's event (ACP): every tool call is one step – updated as it runs and ends,
   * with what it touched and printed under it; the agent's plan is the todo list. The agent's
   * text is its answer, shown under the turn, not in the log.
   */
  onAgentEvent(e: AgentEvent, agent: string, root?: string): void {
    if (e.type === 'plan') {
      this.todos = e.entries.map((x) => ({ content: x.content, status: x.status }));
      this.todoOwner = agent;
      this.changed();
      return;
    }
    if (e.type === 'refused') {
      this.begin('agent');
      this.step('warn', e.why, commandOfStep(e.step) ? [`$ ${commandOfStep(e.step)}`] : [], { stage: 'agent' });
      return;
    }
    if (e.type === 'note') {
      this.begin('agent');
      this.step('info', clip(e.text.trim().split('\n')[0]), [], { stage: 'agent' });
      return;
    }
    if (e.type === 'shortened') {
      this.begin('agent');
      this.step('info', `${agent} shortens the conversation: it became too long for the model's window`, [], { stage: 'agent' });
      return;
    }
    if (e.type !== 'tool') return;
    const st = e.step;
    const rel = (p: string): string => {
      if (!root) return p;
      const a = p.replace(/\\/g, '/');
      const r = root.replace(/\\/g, '/').replace(/\/+$/, '');
      return a.startsWith(`${r}/`) ? a.slice(r.length + 1) : a;
    };
    const input = (st.input && typeof st.input === 'object' ? st.input : {}) as Record<string, unknown>;
    // an agent with no ACP plan (OpenCode) writes its todo list with a tool: the list is its input, once the tool took it
    const list = todosIn(input);
    if (list && st.status === 'completed') {
      this.todos = list;
      this.todoOwner = agent;
    }
    const cmd = commandIn(input);
    const files = [...new Set(st.paths.map(rel))];
    const created = st.diffs?.length ? st.diffs.some((d) => d.oldText === null || d.oldText === undefined) : /^(write|create)/i.test(st.title);
    const k = list || TODO_TOOL.test(st.title) ? 'todo' : st.kind === 'edit' ? (created ? 'write' : 'edit') : st.kind === 'execute' ? 'run' : st.kind === 'read' ? 'read' : st.kind === 'search' ? 'search' : st.kind === 'think' ? 'info' : 'tool';
    const title = clip(st.title.split('\n')[0]);
    // the agent's own question tool (Qwen Code's AskUserQuestion): what it asked, not the tool's name
    const asked = questionIn(input);
    const edit = k === 'edit' || k === 'write';
    const failed = st.status === 'failed';
    const doing = asked ? `asked you: ${clip(asked)}` : k === 'todo' ? (list ? plural(list.length, 'todo') : 'todos')
      : k === 'write' && files.length ? `writing ${files.join(', ')}`
        : k === 'edit' && files.length ? `editing ${files.join(', ')}`
          : k === 'run' ? `running \`${clip(cmd ?? title).replace(/`/g, "'")}\``
            : k === 'read' && files.length ? `reading ${files.join(', ')}`
              : k === 'search' ? `searching: ${title}`
                : title;
    const what = edit && failed ? `${doing} – not done` : doing;
    let at = this.agentSteps.get(st.id);
    if (!at) {
      this.begin('agent');
      at = { line: this.step(k, what, [], { stage: 'agent' }) };
      this.agentSteps.set(st.id, at);
    } else if (at.line.what !== what && (st.title || files.length)) {
      at.line.k = k;
      this.retitle(at.line, what);
    }
    // (OpenCode and Qwen Code say the command only after they said that there is one)
    if (k === 'run' && cmd && cmd !== at.cmd && !at.ended) {
      at.cmd = cmd;
      at.line.logs.length = 0;
      this.add(at.line, [`$ ${cmd}`]);
    }
    if ((st.status === 'completed' || failed) && !at.ended) {
      at.ended = true;
      const lines: string[] = [];
      const said = st.output ? st.output.trimEnd().split('\n').slice(0, 60) : [];
      // an edit that was not made changed nothing: why not, in place of what it was to be
      if (edit && failed) lines.push(...(said.length ? said : ['failed']).map((l) => `! ${l}`));
      else {
        for (const d of st.diffs ?? []) lines.push(...diffLines(rel(d.path), d.oldText ?? '', d.newText));
        if (list && !failed) lines.push(...list.map((t) => `${t.status === 'completed' ? '[x]' : t.status === 'in_progress' ? '[>]' : '[ ]'} ${t.content}`));
        else if (!edit) lines.push(...said);
        if (failed) lines.push('! failed');
      }
      if (lines.length) this.add(at.line, lines);
    }
    this.changed();
  }

  /** how long a stage took, or runs by now */
  private timeOf(s: (typeof this.stages)[number]): string {
    return s.st === 'running' && s.started !== undefined ? fmtClock(this.now() - s.started) : s.time;
  }

  snapshot(): WorkLogSnapshot {
    return {
      kind: this.kind,
      startedAt: this.startedAt,
      ...(this.endedAt ? { endedAt: this.endedAt } : {}),
      stages: this.stages.map((s) => ({ id: s.id, name: s.name, st: s.st, summary: s.summary, time: this.timeOf(s), lines: s.lines.map((l) => ({ ...l, logs: [...l.logs] })) })),
    };
  }

  /** What changed since `have` (an earlier answer of this one); all of it for another log, or none given. */
  changes(have?: { uid?: unknown; rev?: unknown }): WorkLogChanges {
    const since = have?.uid === this.uid && typeof have.rev === 'number' ? have.rev : -1;
    const rev = ++this.rev;
    const steps: WorkLogChanges['steps'] = [];
    const stages = this.stages.map((s) => ({
      id: s.id, name: s.name, st: s.st, summary: s.summary, time: this.timeOf(s),
      ids: s.lines.map((l) => {
        // the lines of a step are only ever added to: their number and the last one say whether they changed
        const print = JSON.stringify([l.t, l.k, l.what, l.dim, l.link, l.logs.length, l.logs[l.logs.length - 1]]);
        let had = this.seen.get(l);
        if (!had) this.seen.set(l, (had = { id: ++this.stepIds, print, rev }));
        else if (had.print !== print) Object.assign(had, { print, rev });
        if (had.rev > since) steps.push([had.id, { ...l, logs: [...l.logs] }]);
        return had.id;
      }),
    }));
    return { uid: this.uid, rev, kind: this.kind, startedAt: this.startedAt, ...(this.endedAt ? { endedAt: this.endedAt } : {}), stages, steps };
  }

  /** The whole log as text (Copy log). */
  static text(s: WorkLogSnapshot): string {
    const out: string[] = [];
    for (const st of s.stages) {
      out.push(`## ${st.name || 'Work'}${st.summary ? ` – ${st.summary}` : ''}${st.time ? ` (${st.time})` : ''} [${st.st}]`);
      for (const l of st.lines) {
        out.push(`${l.t ? `${l.t} ` : ''}${l.k.toUpperCase()} ${l.what}`);
        for (const g of l.logs) out.push(`    ${g}`);
      }
      out.push('');
    }
    return out.join('\n').trimEnd() + '\n';
  }
}

/** the first question of a question tool's input ({questions: [{question}]}), or none */
function questionIn(input: Record<string, unknown>): string | undefined {
  const q = Array.isArray(input.questions) ? (input.questions[0] as Record<string, unknown> | undefined) : undefined;
  const text = q && typeof q === 'object' && typeof q.question === 'string' ? q.question.trim() : '';
  return text ? text.split('\n')[0] : undefined;
}

/** the tool an agent writes its todo list with, before its list is known (OpenCode: todowrite) */
const TODO_TOOL = /^todo_?write$/i;

/** a todo list given as a tool's input ({todos: [{content, status}]}), or none */
function todosIn(input: Record<string, unknown>): Array<{ content: string; status: string }> | undefined {
  const t = input.todos;
  if (!Array.isArray(t) || !t.length || !t.every((x) => x && typeof x === 'object' && typeof (x as Record<string, unknown>).content === 'string')) return undefined;
  return (t as Array<Record<string, unknown>>).map((x) => ({ content: String(x.content), status: typeof x.status === 'string' ? x.status : 'pending' }));
}

/** a small unified diff of a file change an agent reported (its lines: ---/+++, @@, -old, +new) */
function diffLines(path: string, before: string, after: string): string[] {
  const a = before ? before.split('\n') : [];
  const b = after.split('\n');
  if (a.length && a[a.length - 1] === '') a.pop();
  if (b.length && b[b.length - 1] === '') b.pop();
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < a.length - i && j < b.length - i && a[a.length - 1 - j] === b[b.length - 1 - j]) j++;
  const del = a.slice(i, a.length - j);
  const add = b.slice(i, b.length - j);
  return [`--- a/${path}`, `+++ b/${path}`, `@@ -${i + 1},${del.length} +${i + 1},${add.length} @@`, ...del.map((l) => `-${l}`), ...add.map((l) => `+${l}`)].slice(0, MAX_LOG_LINES + 1);
}

function parseClock(t: string): number {
  const parts = t.split(':').map(Number);
  if (!t || parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((a, b) => a * 60 + b, 0) * 1000;
}

function fmtSpan(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}
