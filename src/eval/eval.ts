import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { copyTree } from '../util/fs-copy.js';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { runShell } from '../agent/tools.js';
import { cliRun } from '../agents/cli.js';
import { changedIn } from '../agents/jira-run.js';
import { createApp } from '../app.js';
import { TimingTracker, type RunTiming } from '../orchestrator/timing.js';
import { errorMessage } from '../util/async.js';
import { EventBus, type KEvent } from '../util/events.js';

/**
 * Evaluation harness: run Kurultay on a fixed set of tasks against a base
 * project and score the result with HIDDEN tests the agents never see
 * (SWE-bench style). Answers "does it work, and is race/council worth the
 * extra cost?" with numbers instead of opinions.
 *
 * Suite layout (directory):
 *   suite.json            { name, project, setup?, check?, tasks: [...] }
 *   <project>/            the starting code (copied fresh for every attempt)
 *   hidden/<task-id>/     files copied in only AFTER the agent finished (tests)
 *   solutions/<task-id>/  optional reference solution (used by --validate)
 */
export interface EvalTask {
  id: string;
  title?: string;
  /** what the agent is asked to do */
  prompt: string;
  /** command that decides pass/fail after hidden files are added (overrides suite.check) */
  check?: string;
  /** directory with hidden files (default hidden/<id>) */
  hidden?: string;
  timeoutSec?: number;
  tags?: string[];
}

export interface EvalSuite {
  name: string;
  /** base project directory, relative to the suite */
  project: string;
  /** run once in every fresh copy before the agent starts (e.g. configure a build dir) */
  setup?: string;
  /** default check command */
  check?: string;
  tasks: EvalTask[];
}

export interface EvalAttempt {
  task: string;
  mode: string;
  /** the bundled agent that did it (its name and version) */
  agent?: string;
  repeat: number;
  /** hidden tests passed after the agent's change */
  passed: boolean;
  /** hidden tests failed on the untouched project (a valid task) */
  baselineFailed: boolean;
  status: string;
  seconds: number;
  requests: number;
  tokensIn: number;
  tokensOut: number;
  llmErrors: number;
  models: string[];
  changedFiles: number;
  iterations: number;
  checkOutput: string;
  error?: string;
  workDir: string;
  /** seconds of multi-model work and its share (see orchestrator/timing.ts) */
  multiModelSeconds?: number;
  multiModelShare?: number;
  rateLimitWait?: number;
  /** where the run's time went (seconds per phase) */
  timing?: RunTiming;
  /** the project's own build/tests at the end of the run */
  ownChecks?: 'passed' | 'failed' | 'none';
  /** what the agents did: tool calls by name, guard warnings and model issues by kind, edits taken back, explore helpers */
  activity?: Record<string, number>;
  /** files the agent changed */
  files?: string[];
}

export interface EvalSummary {
  suite: string;
  startedAt: string;
  finishedAt: string;
  attempts: EvalAttempt[];
  byMode: Record<string, ModeStats>;
  /** Kurultay version that ran the suite */
  version?: string;
}

/**
 * Per mode. With several trials per task (Qwen Code's SWE-bench table):
 *  - passRate: share of all attempts that passed (= the average score)
 *  - passAtK: share of tasks solved in at least one of the k trials
 *  - passHatK: share of tasks solved in EVERY trial – reliability, the number a user feels
 */
export interface ModeStats {
  attempts: number;
  passed: number;
  passRate: number;
  avgSeconds: number;
  avgTokens: number;
  avgRequests: number;
  trials: number;
  passAtK: number;
  passHatK: number;
}

/** Aggregate attempts of one mode. */
export function modeStats(xs: EvalAttempt[]): ModeStats {
  const avg = (f: (a: EvalAttempt) => number) => (xs.length ? xs.reduce((s, a) => s + f(a), 0) / xs.length : 0);
  const byTask = new Map<string, boolean[]>();
  for (const a of xs) byTask.set(a.task, [...(byTask.get(a.task) ?? []), a.passed]);
  const tasks = [...byTask.values()];
  return {
    attempts: xs.length,
    passed: xs.filter((a) => a.passed).length,
    passRate: xs.length ? xs.filter((a) => a.passed).length / xs.length : 0,
    avgSeconds: avg((a) => a.seconds),
    avgTokens: avg((a) => a.tokensIn + a.tokensOut),
    avgRequests: avg((a) => a.requests),
    trials: tasks.length ? Math.max(...tasks.map((t) => t.length)) : 0,
    passAtK: tasks.length ? tasks.filter((t) => t.some(Boolean)).length / tasks.length : 0,
    passHatK: tasks.length ? tasks.filter((t) => t.every(Boolean)).length / tasks.length : 0,
  };
}

export function loadSuite(dir: string): EvalSuite {
  const file = join(dir, 'suite.json');
  if (!existsSync(file)) throw new Error(`suite.json not found: ${file}`);
  const s = JSON.parse(readFileSync(file, 'utf8')) as EvalSuite;
  if (!s.name || !s.project || !Array.isArray(s.tasks) || !s.tasks.length) throw new Error('suite.json: needs name, project and at least one task');
  if (!existsSync(join(dir, s.project))) throw new Error(`project folder missing: ${join(dir, s.project)}`);
  const ids = new Set<string>();
  for (const t of s.tasks) {
    if (!t.id || !t.prompt) throw new Error('every task needs an id and a prompt');
    if (ids.has(t.id)) throw new Error(`duplicate task id: ${t.id}`);
    ids.add(t.id);
    if (!(t.check ?? s.check)) throw new Error(`${t.id}: no check command (task.check or suite.check)`);
  }
  return s;
}

function copyProject(src: string, dst: string): void {
  mkdirSync(dst, { recursive: true });
  // build outputs are not copied: a CMakeCache.txt with absolute paths breaks the copy, stale classes hide errors.
  // Top-level entries are copied one by one (path-form independent: Windows 8.3 / long names).
  const skipTop = /^(\.build|build|out|target|cmake-build-.*)$/;
  for (const name of readdirSync(src)) {
    if (skipTop.test(name) || name === '.kurultay' || name === 'node_modules') continue;
    copyTree(join(src, name), join(dst, name), (p) => !['.kurultay', 'node_modules'].includes(basename(p)));
  }
}

function addHidden(suiteDir: string, task: EvalTask, work: string): void {
  const dir = join(suiteDir, task.hidden ?? join('hidden', task.id));
  if (existsSync(dir)) copyTree(dir, work);
}

async function check(cmd: string, cwd: string, timeoutSec: number): Promise<{ ok: boolean; output: string }> {
  const r = await runShell(cmd, cwd, timeoutSec * 1000);
  return { ok: r.code === 0 && !r.timedOut, output: r.output.slice(-4000) };
}

export interface EvalOptions {
  suiteDir: string;
  tasks?: string[];
  repeat?: number;
  /** where work copies and reports go (default: a temp folder) */
  outDir?: string;
  /** Kurultay config file for the runs (default: normal lookup → ~/.kurultay/config.json) */
  config?: string;
  /** only check that every task fails on the base project and passes with its reference solution */
  validate?: boolean;
  keepWork?: boolean;
  /** keep the work copy of failed attempts (without build output and sandboxes): the change, REPORT.md and events.jsonl of the session */
  keepFailed?: boolean;
  onProgress?: (line: string) => void;
  signal?: AbortSignal;
  /** the bundled agent that does the tasks (default: agents.session of the settings, else OpenCode) */
  agent?: string;
  /** Kurultay version, recorded with the results */
  version?: string;
  /** JSONL file every run appends its per-mode numbers to (compare versions over time) */
  historyFile?: string;
  /** wall-clock budget of one agent run in seconds (default: the task's timeoutSec, 30 min) – the bench gives every agent the same */
  runTimeoutSec?: number;
}

export interface HistoryEntry {
  at: string;
  version?: string;
  suite: string;
  tasks: string[];
  mode: string;
  stats: ModeStats;
}

export function appendHistory(file: string, s: EvalSummary, tasks: string[]): void {
  mkdirSync(dirname(file), { recursive: true });
  const rows = Object.entries(s.byMode).map(([mode, stats]) => JSON.stringify({ at: s.finishedAt, version: s.version, suite: s.suite, tasks, mode, stats } satisfies HistoryEntry));
  appendFileSync(file, rows.join('\n') + '\n');
}

export function readHistory(file: string): HistoryEntry[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .flatMap((l) => {
      try {
        return [JSON.parse(l) as HistoryEntry];
      } catch {
        return [];
      }
    });
}

/** Markdown table of past runs: one row per version, suite and mode (latest run of each). */
export function renderHistory(entries: HistoryEntry[]): string {
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const rows = [...new Map(entries.map((e) => [`${e.version ?? '?'}|${e.suite}|${e.mode}|${e.tasks.join(',')}`, e])).values()];
  if (!rows.length) return 'No evaluation runs recorded yet.';
  return [
    '| Version | Suite | Mode | Tasks | Trials | Avg. score | pass@k | pass^k | Avg. time (s) | Avg. requests |',
    '|---|---|---|---:|---:|---:|---:|---:|---:|---:|',
    ...rows.map((e) => `| ${e.version ?? '?'} | ${e.suite} | ${e.mode} | ${e.tasks.length} | ${e.stats.trials} | ${pct(e.stats.passRate)} | ${pct(e.stats.passAtK)} | ${pct(e.stats.passHatK)} | ${e.stats.avgSeconds.toFixed(0)} | ${e.stats.avgRequests.toFixed(1)} |`),
  ].join('\n');
}

/**
 * Score a folder another agent (or a person) worked on: each task's hidden tests are added to
 * a fresh copy of that folder and the check runs – the same yardstick for Kurultay, Qwen Code,
 * Aider… Tasks are scored one at a time, so a failure is attributed to its task.
 */
export async function scoreFolder(opts: { suiteDir: string; dir: string; tasks?: string[]; outDir?: string; keepWork?: boolean; onProgress?: (l: string) => void }): Promise<Array<{ task: string; passed: boolean; output: string }>> {
  const suite = loadSuite(opts.suiteDir);
  const tasks = suite.tasks.filter((t) => !opts.tasks?.length || opts.tasks.includes(t.id));
  if (!tasks.length) throw new Error('no task selected');
  if (!existsSync(opts.dir)) throw new Error(`folder not found: ${opts.dir}`);
  const root = opts.outDir ?? join(tmpdir(), `kurultay-score-${Date.now()}`);
  const out: Array<{ task: string; passed: boolean; output: string }> = [];
  for (const t of tasks) {
    const work = join(root, t.id);
    rmSync(work, { recursive: true, force: true });
    copyProject(opts.dir, work);
    if (suite.setup) await runShell(suite.setup, work, 600_000);
    addHidden(opts.suiteDir, t, work);
    const c = await check(t.check ?? suite.check!, work, t.timeoutSec ?? 1800);
    out.push({ task: t.id, passed: c.ok, output: c.output });
    opts.onProgress?.(`${c.ok ? '✓' : '✗'} ${t.id}`);
  }
  if (!opts.keepWork) rmSync(root, { recursive: true, force: true });
  return out;
}

/** Check the suite itself: hidden tests must fail on the base project and pass with solutions/<id>. */
export async function validateSuite(opts: EvalOptions): Promise<Array<{ task: string; baselineFails: boolean; solutionPasses: boolean | undefined; output: string }>> {
  const suite = loadSuite(opts.suiteDir);
  const out: Array<{ task: string; baselineFails: boolean; solutionPasses: boolean | undefined; output: string }> = [];
  const root = opts.outDir ?? join(tmpdir(), `kurultay-eval-validate-${Date.now()}`);
  for (const t of suite.tasks.filter((x) => !opts.tasks?.length || opts.tasks.includes(x.id))) {
    const cmd = t.check ?? suite.check!;
    const base = join(root, t.id, 'base');
    copyProject(join(opts.suiteDir, suite.project), base);
    if (suite.setup) await runShell(suite.setup, base, 600_000);
    addHidden(opts.suiteDir, t, base);
    const b = await check(cmd, base, t.timeoutSec ?? 600);
    let solutionPasses: boolean | undefined;
    let output = b.output;
    const sol = join(opts.suiteDir, 'solutions', t.id);
    if (existsSync(sol)) {
      const fixed = join(root, t.id, 'solution');
      copyProject(join(opts.suiteDir, suite.project), fixed);
      if (suite.setup) await runShell(suite.setup, fixed, 600_000);
      copyTree(sol, fixed);
      addHidden(opts.suiteDir, t, fixed);
      const s = await check(cmd, fixed, t.timeoutSec ?? 600);
      solutionPasses = s.ok;
      if (!s.ok) output = s.output;
    }
    out.push({ task: t.id, baselineFails: !b.ok, solutionPasses, output });
    opts.onProgress?.(`${t.id}: baseline ${b.ok ? 'PASSES (invalid task!)' : 'fails ✓'}${solutionPasses === undefined ? '' : solutionPasses ? ' · solution passes ✓' : ' · solution FAILS'}`);
  }
  if (!opts.keepWork) rmSync(root, { recursive: true, force: true });
  return out;
}

export async function runEval(opts: EvalOptions): Promise<{ summary: EvalSummary; reportPath: string; jsonPath: string }> {
  const suite = loadSuite(opts.suiteDir);
  // one way of working: one agent, one model at a time (the label stays in the history of earlier runs)
  const modes = ['single'];
  const tasks = suite.tasks.filter((t) => !opts.tasks?.length || opts.tasks.includes(t.id));
  if (!tasks.length) throw new Error('no task selected');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = resolve(opts.outDir ?? join(tmpdir(), `kurultay-eval-${suite.name}-${stamp}`));
  mkdirSync(outDir, { recursive: true });
  const attempts: EvalAttempt[] = [];
  const startedAt = new Date().toISOString();
  for (let rep = 1; rep <= (opts.repeat ?? 1); rep++) {
    for (const task of tasks) {
      for (const mode of modes) {
        if (opts.signal?.aborted) break;
        const work = join(outDir, 'work', `${task.id}-${mode}-${rep}`);
        attempts.push(await runAttempt(opts, suite, task, mode, rep, work));
        const a = attempts[attempts.length - 1];
        opts.onProgress?.(`${a.passed ? '✓' : '✗'} ${task.id} [${mode}${(opts.repeat ?? 1) > 1 ? ` #${rep}` : ''}] ${a.status} · ${a.seconds.toFixed(1)} s · ${a.requests} req · ${a.tokensIn + a.tokensOut} tokens${a.error ? ` · ${a.error}` : ''}`);
        if (opts.keepWork) continue;
        if (opts.keepFailed && !a.passed) {
          for (const d of ['build', '.build', 'out', 'target', join('.kurultay', 'sandboxes'), join('.kurultay', 'index')]) rmSync(join(work, d), { recursive: true, force: true });
        } else rmSync(work, { recursive: true, force: true });
      }
    }
  }
  const byMode: EvalSummary['byMode'] = {};
  for (const m of modes) byMode[m] = modeStats(attempts.filter((a) => a.mode === m));
  const summary: EvalSummary = { suite: suite.name, startedAt, finishedAt: new Date().toISOString(), attempts, byMode, version: opts.version };
  const jsonPath = join(outDir, 'results.json');
  writeFileSync(jsonPath, JSON.stringify(summary, null, 1));
  if (opts.historyFile) appendHistory(opts.historyFile, summary, tasks.map((t) => t.id));
  const reportPath = join(outDir, 'EVAL.md');
  writeFileSync(reportPath, renderEval(summary));
  return { summary, reportPath, jsonPath };
}

async function runAttempt(opts: EvalOptions, suite: EvalSuite, task: EvalTask, mode: string, rep: number, work: string): Promise<EvalAttempt> {
  rmSync(work, { recursive: true, force: true });
  copyProject(join(opts.suiteDir, suite.project), work);
  const cmd = task.check ?? suite.check!;
  const timeoutSec = task.timeoutSec ?? 1800;
  const a: EvalAttempt = { task: task.id, mode, repeat: rep, passed: false, baselineFailed: false, status: 'error', seconds: 0, requests: 0, tokensIn: 0, tokensOut: 0, llmErrors: 0, models: [], changedFiles: 0, iterations: 0, checkOutput: '', workDir: work };
  if (suite.setup) await runShell(suite.setup, work, 600_000);
  // baseline: hidden tests must fail on the untouched project, in a throwaway copy
  const baseCopy = `${work}-baseline`;
  copyProject(work, baseCopy);
  addHidden(opts.suiteDir, task, baseCopy);
  a.baselineFailed = !(await check(cmd, baseCopy, timeoutSec)).ok;
  rmSync(baseCopy, { recursive: true, force: true });

  const bus = new EventBus();
  // timing from the event stream: also known when the run is stopped by the time budget
  const timing = new TimingTracker();
  /** models that answered – known also when the run is stopped by the time budget */
  const answered = new Set<string>();
  bus.on('event', (e: KEvent) => {
    timing.onEvent(e);
    if (e.type === 'llm.response') {
      if (e.source) answered.add(e.source);
      a.requests++;
      a.tokensIn += Number(e.data?.in ?? 0);
      a.tokensOut += Number(e.data?.out ?? 0);
    } else if (e.type === 'llm.error') a.llmErrors++;
    const count = (k: string) => ((a.activity ??= {})[k] = (a.activity[k] ?? 0) + 1);
    if (e.type === 'worker.tool') count(`tool:${String(e.data?.tool ?? '?')}`);
    else if (e.type === 'worker.guard') count(`guard:${String(e.data?.kind ?? '?')}`);
    else if (e.type === 'worker.issue') count(`issue:${String(e.data?.kind ?? '?')}`);
    else if (e.type === 'worker.tool.done' && e.data?.error && /^The edit was NOT applied/.test(String(e.data?.output ?? ''))) count('edit:rejected');
    else if (e.type === 'worker.start' && /\.explore\d+$/.test(e.source ?? '')) count('explore:helpers');
    else if (e.type === 'worker.end' && /\.explore\d+$/.test(e.source ?? '')) a.activity!['explore:steps'] = (a.activity!['explore:steps'] ?? 0) + Number(e.data?.steps ?? 0);
  });
  const t0 = Date.now();
  timing.onEvent({ type: 'run.start', ts: t0 } as KEvent);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error('timed out')), (opts.runTimeoutSec ?? timeoutSec) * 1000);
  const onAbort = () => ctrl.abort(opts.signal?.reason);
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const app = await createApp({ root: work, config: opts.config, bus, ownFolder: true, requireModels: true, discoverTimeoutMs: 10_000 });
    if (!app.router.size) throw new Error('no usable model');
    // the bundled agent does the task with nobody watching: it edits and runs commands in the work copy, nothing is asked
    const r = await cliRun(app, task.prompt, { agent: opts.agent, permissions: 'auto', signal: ctrl.signal, write: () => {}, note: () => {} });
    if (ctrl.signal.aborted) throw ctrl.signal.reason ?? new Error('timed out');
    const files = await changedIn(work);
    a.status = r.stop === 'end_turn' ? 'completed' : 'failed';
    a.changedFiles = files.length;
    a.iterations = 1;
    a.ownChecks = 'none';
    a.files = files;
    a.agent = r.agent;
  } catch (e) {
    a.error = errorMessage(e).slice(0, 300);
    a.status = ctrl.signal.aborted ? 'timeout' : 'error';
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
  a.seconds = (Date.now() - t0) / 1000;
  const tm = timing.result(Date.now());
  a.multiModelSeconds = tm.multiModel;
  a.multiModelShare = tm.multiModelShare;
  a.rateLimitWait = tm.rateLimitWait;
  a.timing = tm;
  if (!a.models.length) a.models = [...answered];
  addHidden(opts.suiteDir, task, work);
  const c = await check(cmd, work, timeoutSec);
  a.passed = c.ok;
  a.checkOutput = c.output;
  return a;
}

export function renderEval(s: EvalSummary): string {
  const pct = (x: number) => `${Math.round(x * 100)}%`;
  const lines = [
    `# Kurultay evaluation: ${s.suite}`,
    '',
    `${s.startedAt} → ${s.finishedAt}`,
    '',
    '## By mode',
    '',
    '| Mode | Attempts | Passed | Avg. score | pass@k | pass^k | Avg. time (s) | Avg. tokens | Avg. requests |',
    '|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(s.byMode).map(([m, b]) => `| ${m} | ${b.attempts} | ${b.passed} | ${pct(b.passRate)} | ${b.trials > 1 ? pct(b.passAtK) : '-'} | ${b.trials > 1 ? pct(b.passHatK) : '-'} | ${b.avgSeconds.toFixed(1)} | ${Math.round(b.avgTokens)} | ${b.avgRequests.toFixed(1)} |`),
    '',
    'pass@k: tasks solved in at least one of the k trials · pass^k: tasks solved in every trial (reliability).',
    '',
    '## Tasks',
    '',
    '| Task | Mode | Result | Status | Time (s) | Tokens | Requests | Files | Models |',
    '|---|---|---|---|---:|---:|---:|---:|---|',
    ...s.attempts.map(
      (a) =>
        `| ${a.task}${a.repeat > 1 ? ` #${a.repeat}` : ''} | ${a.mode} | ${a.passed ? '✅' : '❌'}${a.baselineFailed ? '' : ' ⚠ (task already passes on the baseline)'} | ${a.status}${a.error ? ` (${a.error.replace(/\|/g, '/')})` : ''} | ${a.seconds.toFixed(1)} | ${a.tokensIn + a.tokensOut} | ${a.requests} | ${a.changedFiles} | ${a.models.join(', ')} |`,
    ),
    '',
  ];
  const failed = s.attempts.filter((a) => !a.passed);
  if (failed.length) {
    lines.push('## Check output of failed attempts (last lines)', '');
    for (const a of failed) lines.push(`### ${a.task} [${a.mode}]`, '', '```', failureLines(a.checkOutput, 15), '```', '');
  }
  return lines.join('\n');
}

/**
 * The lines of a check output that say what failed – failed assertions and compiler errors
 * first (they are often far above the end), then the end of the output.
 */
export function failureLines(output: string, tail = 25): string {
  const lines = output.split('\n').filter((l) => l.trim());
  const bad = /\[(?:HATA|FAIL(?:ED)?|ERROR)\]|^\s*(?:FAIL|FAILED)\b|\berror[:[]|Assertion|AssertionError|expected .* but|beklenen .* ama|Exception in thread|^\s*at .+\(.+:\d+\)$|runtime error:|AddressSanitizer/i;
  const hits = lines.filter((l) => bad.test(l) && !/tests? failed out of|Errors while running CTest|The following tests FAILED/i.test(l)).slice(0, 20);
  const end = lines.slice(-tail).filter((l) => !hits.includes(l));
  return [...hits, ...(hits.length ? ['…'] : []), ...end].join('\n');
}
