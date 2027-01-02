import type { GitLabConfig } from '../config.js';
import { readAgain, whole } from '../util/read-again.js';
import { projectOf } from './gitlab.js';

/**
 * The CI pipeline of a merge request, through the GitLab API (token with scope api or read_api):
 * its state, the jobs that failed and their logs, and the target branch's last pipeline to tell
 * a failure of the change from one that was already there.
 */
export type PipelineStatus = 'created' | 'waiting_for_resource' | 'preparing' | 'pending' | 'running' | 'success' | 'failed' | 'canceled' | 'skipped' | 'manual' | 'scheduled';

export interface Pipeline {
  id: number;
  status: PipelineStatus | string;
  web_url?: string;
  ref?: string;
}

export interface FailedJob {
  id: number;
  name: string;
  stage?: string;
  failure_reason?: string;
  web_url?: string;
}

export class CiUnavailable extends Error {}

/** still to finish */
export const RUNNING = new Set(['created', 'waiting_for_resource', 'preparing', 'pending', 'running', 'scheduled']);

export class GitLabCi {
  private readonly api: string;
  private readonly headers: Record<string, string>;

  constructor(
    repoUrl: string,
    cfg: GitLabConfig,
    private readonly doFetch: typeof fetch = fetch,
  ) {
    const { base, path } = projectOf(repoUrl, cfg.url);
    this.api = `${base}/api/v4/projects/${encodeURIComponent(path)}`;
    this.headers = { 'private-token': cfg.token ?? '', accept: 'application/json' };
  }

  private async get<T>(path: string, text = false): Promise<T> {
    const signal = AbortSignal.timeout(60_000);
    const r = await readAgain('GET', signal, () => whole(this.doFetch(`${this.api}${path}`, { headers: this.headers, signal })));
    // no CI for this project, or the token may not read it
    if (r.status === 401 || r.status === 403 || r.status === 404) throw new CiUnavailable(`GitLab answered HTTP ${r.status} for ${path.split('?')[0]}`);
    if (!r.ok) throw new Error(`GitLab: HTTP ${r.status} for ${path.split('?')[0]}`);
    return (text ? await r.text() : await r.json()) as T;
  }

  /** The newest pipeline of a commit (a merge request pipeline or a branch pipeline). */
  async pipelineFor(sha: string): Promise<Pipeline | undefined> {
    const list = await this.get<Pipeline[]>(`/pipelines?sha=${encodeURIComponent(sha)}&per_page=5&order_by=id&sort=desc`);
    return Array.isArray(list) ? list.sort((a, b) => b.id - a.id)[0] : undefined;
  }

  async failedJobs(pipeline: number): Promise<FailedJob[]> {
    const list = await this.get<FailedJob[]>(`/pipelines/${pipeline}/jobs?scope[]=failed&per_page=50`);
    return Array.isArray(list) ? list : [];
  }

  /** The end of a job's log (what explains a failure is at the end). */
  async trace(job: number): Promise<string> {
    const t = await this.get<string>(`/jobs/${job}/trace`, true);
    return t.length > 200_000 ? t.slice(-200_000) : t;
  }

  /**
   * Names of the jobs that failed in the target branch's last finished pipeline: undefined when
   * it has none (nothing to compare with), an empty set when it passed.
   */
  async targetFailures(target: string): Promise<Set<string> | undefined> {
    const list = await this.get<Pipeline[]>(`/pipelines?ref=${encodeURIComponent(target)}&scope=finished&per_page=5&order_by=id&sort=desc`);
    const last = (Array.isArray(list) ? list : []).filter((p) => p.status === 'success' || p.status === 'failed').sort((a, b) => b.id - a.id)[0];
    if (!last) return undefined;
    if (last.status === 'success') return new Set();
    return new Set((await this.failedJobs(last.id)).map((j) => j.name));
  }
}

/** GitLab's reasons that are never the code's fault (runner, timeouts, the system). */
const ENV_REASONS = new Set([
  'runner_system_failure',
  'stuck_or_timeout_failure',
  'job_execution_timeout',
  'api_failure',
  'scheduler_failure',
  'data_integrity_failure',
  'unmet_prerequisites',
  'runner_unsupported',
  'stale_schedule',
  'archived_failure',
  'unknown_failure',
  'missing_dependency_failure',
  'forward_deployment_failure',
  'user_blocked',
  'project_deleted',
  'insufficient_bridge_permissions',
  'downstream_bridge_project_not_found',
  'invalid_bridge_trigger',
  'bridge_pipeline_is_child_pipeline',
  'environment_creation_failure',
  'deployment_rejected',
  'no_matching_runner',
  'trace_size_exceeded',
  'image_pull_failure',
]);

/** Log lines that say the environment failed: dependencies, network, disk, credentials, runner. */
const ENV_PATTERNS: RegExp[] = [
  /Could not (?:resolve dependencies|transfer artifact|resolve plugin|find artifact)|Failed to (?:read artifact descriptor|collect dependencies)|Non-resolvable parent POM|PluginResolutionException|DependencyResolutionException/i,
  /Could not (?:GET|HEAD|download)\s|Could not resolve all (?:files|dependencies) for configuration/i,
  /Connection (?:refused|reset|timed out)|Temporary failure in name resolution|Name or service not known|Could not resolve host|Network is unreachable|No route to host|UnknownHostException|SSLHandshakeException|PKIX path building failed/i,
  /No space left on device|Disk quota exceeded|Cannot allocate memory|OutOfMemoryError: (?:Java heap space|GC overhead)|Killed\s*$/im,
  /(?:401 Unauthorized|403 Forbidden|authentication required|Permission denied \(publickey)/i,
  /ERROR: Job failed: (?:execution took longer|system failure|failed to pull image|image pull)|There has been a runner system failure|ERROR: Preparation failed|pull access denied|manifest unknown/i,
  /npm ERR! (?:network|code E(?:TIMEDOUT|CONNRESET|AI_AGAIN|NOTFOUND))|ERR_SOCKET_TIMEOUT/i,
];

export interface JobVerdict {
  job: FailedJob;
  /** "env": not the change's fault – no fix is tried */
  kind: 'env' | 'code';
  reason: string;
  excerpt: string;
}

/** Is this failure the code's (compile errors, failing tests) or the environment's? */
export function classifyJob(job: FailedJob, trace: string): JobVerdict {
  const log = cleanLog(trace);
  const excerpt = logExcerpt(log);
  if (job.failure_reason && ENV_REASONS.has(job.failure_reason)) return { job, kind: 'env', reason: job.failure_reason.replace(/_/g, ' '), excerpt };
  const tail = log.split('\n').slice(-400).join('\n');
  for (const p of ENV_PATTERNS) {
    const m = p.exec(tail);
    if (m) return { job, kind: 'env', reason: m[0].trim().slice(0, 160), excerpt };
  }
  return { job, kind: 'code', reason: job.failure_reason?.replace(/_/g, ' ') ?? 'script failure', excerpt };
}

/** Without colour codes and GitLab's collapsible section markers. */
export function cleanLog(trace: string): string {
  return trace
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/section_(?:start|end):\d+:[\w.-]+(?:\[[^\]]*\])?\r?/g, '')
    .replace(/\r(?!\n)/g, '\n')
    .replace(/\r\n/g, '\n');
}

const ERROR_LINE = /\b(error|errors|failed|failure|fatal|exception|undefined reference|cannot find symbol|BUILD FAILURE|FAILED|Tests run:.*Failures: [1-9]|assert)/i;

/**
 * The part of a job log a model needs: the lines that name errors with a little context, and
 * the end of the log; at most `max` characters.
 */
export function logExcerpt(log: string, max = 8000): string {
  const lines = log.split('\n').filter((l) => l.trim());
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (ERROR_LINE.test(l)) for (let k = Math.max(0, i - 2); k <= Math.min(lines.length - 1, i + 3); k++) keep.add(k);
  });
  const tail = lines.length - 40;
  for (let i = Math.max(0, tail); i < lines.length; i++) keep.add(i);
  const out: string[] = [];
  let last = -2;
  for (const i of [...keep].sort((a, b) => a - b)) {
    if (i !== last + 1 && out.length) out.push('…');
    out.push(lines[i].slice(0, 400));
    last = i;
  }
  let text = out.join('\n');
  // the start of a long excerpt goes first: the end of the log says how it failed
  if (text.length > max) text = '…\n' + text.slice(-max);
  return text;
}

/** how the request for a failed pipeline begins */
export const CI_FAILED = 'The CI pipeline of the merge request failed';

/** The request the agent gets for a failed pipeline. */
export function ciFixRequest(p: Pipeline, jobs: JobVerdict[]): string {
  return [
    `${CI_FAILED} (pipeline #${p.id}${p.web_url ? `, ${p.web_url}` : ''}). Fix the cause in the code so that it passes.`,
    ...jobs.map((j) => `## Job "${j.job.name}"${j.job.stage ? ` (stage ${j.job.stage})` : ''} – ${j.reason}\n\`\`\`\n${j.excerpt}\n\`\`\``),
    'If the failure is not caused by the change (the environment, a dependency that cannot be downloaded, a flaky test), do not change the code: finish with status no_change and say why.',
  ].join('\n\n');
}
