import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { primaryModelOf, type EndpointConfig, type GitLabConfig, type JiraConfig, type KurultayConfig } from '../config.js';
import { AzureDevOps, AzureError, azureRepoOf, CONNECTION_DATA, type AzureRepoRef } from '../integrations/azure.js';
import { GitRepo, projectOf } from '../integrations/gitlab.js';
import { GitLabError, GitLabMrs } from '../integrations/gitlab-mr.js';
import { JiraClient } from '../integrations/jira.js';
import { OpenAICompatClient } from '../llm/client.js';
import type { Blindness } from '../llm/images.js';
import type { ModelCapabilities } from '../llm/models.js';
import { probeAll } from '../probe/probe.js';
import { runProbe } from '../probe/profile.js';
import { connectionText, errorMessage, httpText, networkHint } from '../util/async.js';
import type { EventBus } from '../util/events.js';
import { plural } from '../util/text.js';

/**
 * The "Test" buttons of the settings screen. Every check is one row – passed, a warning (works,
 * but something is missing) or failed – with what was found and, when it fails, what to change.
 */

export type CheckState = 'ok' | 'warn' | 'fail';

export interface CheckRow {
  st: CheckState;
  label: string;
  detail: string;
}

export interface CheckResult {
  at: string;
  rows: CheckRow[];
  /** short line for the sidebar ("Jira 8.20", "GitLab 19.2") */
  version?: string;
}

const row = (st: CheckState, label: string, detail: string): CheckRow => ({ st, label, detail });

const why = (e: unknown, timeoutMs: number) => {
  const m = errorMessage(e);
  const text = /abort|timeout/i.test(m) && !/ERR_|E[A-Z]{4,}/.test(m) ? `no answer within ${Math.round(timeoutMs / 1000)} s` : m.replace(/^jira GET \S+: /, '');
  const hint = networkHint(m) ?? (text.startsWith('no answer') ? networkHint('timed out') : undefined);
  return hint ? `${text} – ${hint}` : text;
};

export async function testJira(jira: JiraConfig | undefined, opts: { fetch?: typeof fetch; timeoutMs?: number } = {}): Promise<CheckResult> {
  const at = new Date().toISOString();
  if (!jira?.url) return { at, rows: [row('fail', 'Jira address', 'not set – enter the address and a personal access token')] };
  const timeout = opts.timeoutMs ?? 15_000;
  const doFetch = opts.fetch ?? fetch;
  const client = new JiraClient(jira, (u, init) => doFetch(u, { ...init, signal: AbortSignal.timeout(timeout) }));
  const rows: CheckRow[] = [];
  let version: string | undefined;
  const t0 = Date.now();
  try {
    const info = await client.serverInfo();
    version = `Jira ${(info.version ?? '?').split('.').slice(0, 2).join('.')}`;
    rows.push(row('ok', 'Server answers', `Jira ${info.version ?? '?'}${info.deploymentType ? ` (${info.deploymentType})` : ''} · ${Date.now() - t0} ms`));
  } catch (e) {
    rows.push(row('fail', 'Server answers', why(e, timeout)));
    return { at, rows };
  }
  try {
    const me = await client.myself();
    rows.push(row('ok', 'Signed in', `${me.displayName ?? me.name ?? me.emailAddress ?? 'signed in'} – the ${jira.token ? 'token' : 'password'} is valid`));
  } catch (e) {
    rows.push(row('fail', 'Signed in', why(e, timeout)));
    return { at, rows, version };
  }
  try {
    const n = (await client.pending()).length;
    rows.push(row('ok', 'The query finds your issues', `${plural(n, 'issue')} assigned to you that mention ${client.mention}`));
  } catch (e) {
    rows.push(row('fail', 'The query finds your issues', why(e, timeout)));
  }
  try {
    const p = await client.permissions(['ADD_COMMENTS']);
    rows.push(p.ADD_COMMENTS ? row('ok', 'Kurultay may comment', 'ADD_COMMENTS permission') : row('warn', 'Kurultay may comment', 'no ADD_COMMENTS permission – the merge request link cannot be written on the issue'));
  } catch (e) {
    rows.push(row('warn', 'Kurultay may comment', `could not be checked (${why(e, timeout)})`));
  }
  rows.push(jira.transition ? row('ok', 'Transition after the merge request', `issues move to "${jira.transition}"`) : row('warn', 'Transition after the merge request', 'not set – issues stay in their status'));
  return { at, rows, version };
}

export async function testGitLab(gitlab: GitLabConfig | undefined, opts: { fetch?: typeof fetch; timeoutMs?: number; git?: (args: string[]) => Promise<{ code: number; stderr: string }> } = {}): Promise<CheckResult> {
  const at = new Date().toISOString();
  const gl = gitlab ?? {};
  const rows: CheckRow[] = [];
  const timeout = opts.timeoutMs ?? 15_000;
  const doFetch = opts.fetch ?? fetch;
  const server = gl.url?.trim().replace(/\/+$/, '');
  if (!gl.repo && !server) {
    rows.unshift(row('fail', 'GitLab address', 'not set – enter the GitLab address (the Jira work uses the repository each issue names with @kurultay{repo:<url>,target_branch:<branch>})'));
    return { at, rows };
  }
  let base: string;
  let path = '';
  if (gl.repo) {
    try {
      ({ base, path } = projectOf(gl.repo, gl.url));
    } catch (e) {
      rows.unshift(row('fail', 'Repository', `not a repository address: ${errorMessage(e)}`));
      return { at, rows };
    }
  } else base = server as string;
  const head: CheckRow[] = [];
  let version: string | undefined;
  const api = async (p: string) => {
    const r = await doFetch(`${base}/api/v4${p}`, { headers: { ...(gl.token ? { 'private-token': gl.token } : {}), accept: 'application/json' }, signal: AbortSignal.timeout(timeout) });
    return { status: r.status, ok: r.ok, json: r.ok ? ((await r.json()) as Record<string, unknown>) : undefined };
  };
  const t0 = Date.now();
  try {
    const v = await api('/version');
    if (v.ok) {
      version = `GitLab ${String(v.json?.version ?? '?').split('.').slice(0, 2).join('.')}`;
      head.push(row('ok', 'GitLab answers', `GitLab ${String(v.json?.version ?? '?')} · ${Date.now() - t0} ms`));
    } else head.push(row(v.status === 401 ? 'fail' : 'warn', 'GitLab answers', `HTTP ${v.status}${v.status === 401 ? ' – check the token' : ''}`));
  } catch (e) {
    head.push(row('fail', 'GitLab answers', why(e, timeout)));
    rows.unshift(...head);
    return { at, rows };
  }
  if (gl.token) {
    try {
      const t = await api('/personal_access_tokens/self');
      if (t.ok) {
        const scopes = (t.json?.scopes as string[] | undefined) ?? [];
        const exp = typeof t.json?.expires_at === 'string' ? Math.ceil((Date.parse(t.json.expires_at) - Date.now()) / 86_400_000) : undefined;
        const expires = exp === undefined ? 'does not expire' : exp < 0 ? 'has expired' : `expires in ${plural(exp, 'day')}`;
        const st: CheckState = exp !== undefined && exp < 0 ? 'fail' : scopes.includes('api') ? (exp !== undefined && exp < 14 ? 'warn' : 'ok') : 'warn';
        head.push(row(st, 'Token', `scope ${scopes.join(', ') || '?'} · ${expires}${scopes.includes('api') ? '' : ' – without "api" the merge request is opened with git push options'}`));
      } else head.push(row('warn', 'Token', `could not be read (HTTP ${t.status})`));
    } catch (e) {
      head.push(row('warn', 'Token', `could not be read (${why(e, timeout)})`));
    }
  } else head.push(row('warn', 'Token', 'not set – git asks the system for credentials, merge requests go through git push options'));
  // The very list Review reads (no repository is needed for it), with the time it has there: a smaller question may be
  // answered where that one is not
  const mergeRequests = async (): Promise<void> => {
    if (!gl.token) return;
    const wait = opts.timeoutMs ?? 60_000;
    try {
      const open = await new GitLabMrs({ ...gl, url: base }, doFetch, wait).open();
      const n = plural(open.items.length, 'open merge request');
      head.push(open.missing ? row('warn', 'Merge requests', `${n}; ${open.missing}`) : row('ok', 'Merge requests', `${open.more ? 'more than ' : ''}${n} in your projects – the Review screen shows them`));
    } catch (e) {
      head.push(row('fail', 'Merge requests', `cannot be read: ${e instanceof GitLabError ? e.message : why(e, wait)}`));
    }
  };
  if (!gl.repo) {
    await mergeRequests();
    rows.unshift(...head);
    return { at, rows, version };
  }
  const repo = gl.repo;
  let defaultBranch: string | undefined;
  try {
    const p = await api(`/projects/${encodeURIComponent(path)}`);
    if (p.ok) {
      defaultBranch = typeof p.json?.default_branch === 'string' ? p.json.default_branch : undefined;
      const perm = (p.json?.permissions ?? {}) as { project_access?: { access_level?: number } | null; group_access?: { access_level?: number } | null };
      const level = Math.max(perm.project_access?.access_level ?? 0, perm.group_access?.access_level ?? 0);
      const role = level >= 50 ? 'Owner' : level >= 40 ? 'Maintainer' : level >= 30 ? 'Developer' : level >= 20 ? 'Reporter' : level >= 10 ? 'Guest' : 'no role';
      head.push(row(level >= 30 ? 'ok' : 'fail', 'Repository access', `${path} · ${role}${level >= 30 ? ': may push and open merge requests' : ' – Developer is needed to push'}`));
    } else head.push(row('fail', 'Repository access', `${path}: HTTP ${p.status}${p.status === 404 ? ' – no such project, or the token cannot see it' : ''}`));
  } catch (e) {
    head.push(row('fail', 'Repository access', why(e, timeout)));
  }
  const runGit = opts.git ?? (async (args: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'k-gitcheck-'));
    try {
      return await new GitRepo(dir, gl).git(args, { allowFail: true, timeoutMs: timeout });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  try {
    const r = await runGit(['ls-remote', '--heads', repo]);
    head.push(r.code === 0 ? row('ok', 'git over HTTPS', `ls-remote works${gl.token ? ' with the token (nothing stored on disk)' : ''}`) : row('fail', 'git over HTTPS', gitFailure(r.stderr, r.code)));
  } catch (e) {
    head.push(row('fail', 'git over HTTPS', `${errorMessage(e)} – is git installed?`));
  }
  const target = gl.targetBranch?.trim() || defaultBranch;
  if (target) {
    try {
      const b = await api(`/projects/${encodeURIComponent(path)}/repository/branches/${encodeURIComponent(target)}`);
      head.push(b.ok ? row('ok', 'Target branch', `${target} exists${gl.targetBranch?.trim() ? '' : ' (the default branch)'}`) : row('fail', 'Target branch', `${target}: HTTP ${b.status}${b.status === 404 ? ' – no such branch' : ''}`));
    } catch (e) {
      head.push(row('fail', 'Target branch', why(e, timeout)));
    }
  }
  if (target) {
    try {
      const r = await doFetch(`${base}/api/v4/projects/${encodeURIComponent(path)}/repository/files/.gitmodules/raw?ref=${encodeURIComponent(target)}`, { headers: { ...(gl.token ? { 'private-token': gl.token } : {}) }, signal: AbortSignal.timeout(timeout) });
      if (r.status === 404) head.push(row('ok', 'Submodules', 'none'));
      else if (r.ok) {
        const urls = [...(await r.text()).matchAll(/^\s*url\s*=\s*(.+)$/gm)].map((m) => m[1].trim());
        const bad: string[] = [];
        for (const u of urls) {
          const abs = /^\.\.?\//.test(u) ? new URL(u, `${repo.replace(/\.git$/, '')}/`).href : u;
          const res = await runGit(['ls-remote', '--heads', abs]).catch(() => ({ code: 1, stderr: '' }));
          if (res.code !== 0) bad.push(abs.replace(/^[a-z]+:\/\/[^/]+\//i, ''));
        }
        head.push(bad.length ? row('warn', 'Submodules', `${urls.length - bad.length} of ${urls.length} reachable: ${bad.join(', ')} cannot be fetched`) : row('ok', 'Submodules', `${plural(urls.length, 'submodule')}, all reachable`));
      } else head.push(row('warn', 'Submodules', `could not be read (HTTP ${r.status})`));
    } catch (e) {
      head.push(row('warn', 'Submodules', `could not be read (${why(e, timeout)})`));
    }
  }
  await mergeRequests();
  rows.unshift(...head);
  return { at, rows, version };
}

/**
 * Azure DevOps (Server 2022 and later): the collection answers, whose the token is, the pull
 * requests can be read; with a repository also its access, git over HTTPS and the target branch.
 */
export async function testAzure(azure: GitLabConfig | undefined, opts: { fetch?: typeof fetch; timeoutMs?: number; git?: (args: string[]) => Promise<{ code: number; stderr: string }> } = {}): Promise<CheckResult> {
  const at = new Date().toISOString();
  const az = azure ?? {};
  const rows: CheckRow[] = [];
  const timeout = opts.timeoutMs ?? 15_000;
  let place: AzureRepoRef | undefined;
  if (az.repo) {
    try {
      place = azureRepoOf(az.repo, az.url);
    } catch (e) {
      rows.push(row('fail', 'Repository', errorMessage(e)));
      return { at, rows };
    }
  }
  const collection = az.url?.trim().replace(/\/+$/, '') || place?.collection;
  if (!collection) {
    rows.push(row('fail', 'Collection address', 'not set – enter the collection address, e.g. https://server/tfs/DefaultCollection'));
    return { at, rows };
  }
  if (!az.token) {
    rows.push(row('fail', 'Token', 'not set – Azure DevOps is used through its API, which takes a personal access token (Code: read & write)'));
    return { at, rows };
  }
  const api = new AzureDevOps({ ...az, url: collection }, opts.fetch ?? fetch, timeout);
  let version: string | undefined;
  const t0 = Date.now();
  try {
    const r = await api.request(CONNECTION_DATA);
    const c = (await r.json()) as { deploymentType?: string; authenticatedUser?: { providerDisplayName?: string; properties?: { Account?: { $value?: string } } } };
    version = c.deploymentType === 'hosted' ? 'Azure DevOps Services' : 'Azure DevOps Server';
    rows.push(row('ok', 'Azure DevOps answers', `${version} · ${collection} · ${Date.now() - t0} ms`));
    const who = c.authenticatedUser?.providerDisplayName || c.authenticatedUser?.properties?.Account?.$value;
    rows.push(who ? row('ok', 'Token', `taken – ${who}`) : row('fail', 'Token', 'the server answered as nobody signed in – check the token'));
  } catch (e) {
    rows.push(row('fail', 'Azure DevOps answers', e instanceof AzureError ? e.message : why(e, timeout)));
    // not reached, or the token not taken: nothing else can be read – another answer: the rest is looked at all the same
    if (!(e instanceof AzureError) || e.status === 401) return { at, rows, version };
    rows.push(row('warn', 'Token', 'whose it is could not be read – the rows below say what it can do'));
  }
  try {
    const open = await api.open();
    rows.push(row('ok', 'Pull requests', `${plural(open.items.length, 'active pull request')} in the collection's projects – the Review screen shows them`));
  } catch (e) {
    rows.push(row('fail', 'Pull requests', `cannot be read: ${e instanceof AzureError ? e.message : why(e, timeout)}`));
  }
  if (!place || !az.repo) return { at, rows, version };
  let repoId: string | undefined;
  let defaultBranch: string | undefined;
  try {
    const r = await api.request(`/${encodeURIComponent(place.project)}/_apis/git/repositories/${encodeURIComponent(place.repo)}`);
    const j = (await r.json()) as { id?: string; defaultBranch?: string };
    repoId = j.id;
    defaultBranch = j.defaultBranch?.replace(/^refs\/heads\//, '');
    rows.push(row('ok', 'Repository access', `${place.project}/${place.repo}`));
  } catch (e) {
    rows.push(row('fail', 'Repository access', `${place.project}/${place.repo}: ${e instanceof AzureError ? e.message : why(e, timeout)}`));
  }
  const runGit = opts.git ?? (async (args: string[]) => {
    const dir = mkdtempSync(join(tmpdir(), 'k-gitcheck-'));
    try {
      return await new GitRepo(dir, { ...az, azure: true }).git(args, { allowFail: true, timeoutMs: timeout });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  try {
    const r = await runGit(['ls-remote', '--heads', az.repo]);
    rows.push(r.code === 0 ? row('ok', 'git over HTTPS', 'ls-remote works with the token (nothing stored on disk)') : row('fail', 'git over HTTPS', gitFailure(r.stderr, r.code)));
  } catch (e) {
    rows.push(row('fail', 'git over HTTPS', `${errorMessage(e)} – is git installed?`));
  }
  const target = az.targetBranch?.trim() || defaultBranch;
  if (target && repoId) {
    try {
      const r = await api.request(`/_apis/git/repositories/${repoId}/refs?filter=${encodeURIComponent(`heads/${target}`)}`);
      const refs = ((await r.json()) as { value?: Array<{ name?: string }> }).value ?? [];
      rows.push(refs.some((x) => x.name === `refs/heads/${target}`) ? row('ok', 'Target branch', `${target} exists${az.targetBranch?.trim() ? '' : ' (the default branch)'}`) : row('fail', 'Target branch', `${target}: no such branch`));
    } catch (e) {
      rows.push(row('fail', 'Target branch', e instanceof AzureError ? e.message : why(e, timeout)));
    }
  }
  return { at, rows, version };
}

/** git's whole error (not only its last line), with what usually causes it. */
export function gitFailure(stderr: string, code: number): string {
  const lines = stderr
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const text = lines.join(' · ').slice(0, 700) || `exit code ${code}`;
  let hint = '';
  if (/revocation|CRYPT_E_NO_REVOCATION_CHECK|CRYPT_E_REVOCATION_OFFLINE/i.test(stderr)) hint = ' – the certificate revocation list cannot be reached: git config --global http.schannelCheckRevoke false';
  else if (/SSL|certificate|schannel/i.test(stderr)) hint = ' – git does not trust the server certificate (an SSL-inspecting proxy or antivirus?): git config --global http.sslBackend schannel makes git use the Windows certificate store, like the browser';
  else if (/Authentication failed|HTTP Basic: Access denied|403|401/i.test(stderr)) hint = ' – check the token (scope read_repository / write_repository)';
  else if (/Could not resolve host/i.test(stderr)) hint = ' – the server name cannot be resolved';
  return `${text}${hint}`;
}

export interface ModelRow {
  name: string;
  key: string;
  role: 'primary' | 'backup' | 'helper';
  reachable: boolean;
  /** why it could not be reached, in plain words */
  error?: string;
  /** the error as it came (net::ERR_…, ECONNREFUSED …) – for whoever has to fix it */
  detail?: string;
  ttftMs?: number;
  tokensPerSec?: number;
  nativeTools?: boolean;
  /** it sees pictures (undefined: not tested, or it gave no answer to it) */
  images?: boolean;
  /** … why it is taken for one that does not */
  blind?: Blindness;
  /** when its server took (or refused) a picture in the work, after the test */
  sightAt?: string;
  /** it was shown one, and it is still not known: not asked again at every start */
  sightOpen?: true;
  editFormat?: string;
  contextWindow?: number;
  notes: string[];
  /** when it was measured (a profile row: the full probe) */
  at?: string;
  /** the test was stopped before it reached this model: nothing is known */
  stopped?: boolean;
}

/**
 * A model's row as known now: the full probe's measurements, with whether it answers from the
 * newer of the probe and the last quick test – a model the probe could not reach once is not
 * shown as down after a quick test reached it. Whether it sees pictures: also what the work found since.
 */
export function currentRow(key: string, profile: ModelRow[], quick: { at?: string; rows?: ModelRow[] } | undefined): ModelRow | undefined {
  const p = profile.find((x) => x.key === key);
  const q = quick?.rows?.find((x) => x.key === key);
  if (!p || !q) return p ?? q;
  const probed = Date.parse(p.at ?? '') || 0;
  const newer = Math.max(Date.parse(quick?.at ?? '') || 0, Date.parse(q.sightAt ?? '') || 0) >= probed;
  const { images: _i, blind: _b, ...rest } = p;
  const eyes = newer && q.images !== undefined ? { images: q.images, ...(q.blind ? { blind: q.blind } : {}) } : { ...(p.images === undefined ? {} : { images: p.images }), ...(p.blind ? { blind: p.blind } : {}) };
  if ((Date.parse(quick?.at ?? '') || 0) < probed) return { ...rest, ...eyes };
  // the quick test is newer: it says whether the model answers; the probe's measurements stay
  const { error: _e, detail: _d, ...base } = rest;
  return { ...base, ...(q.reachable ? {} : { error: q.error, detail: q.detail }), reachable: q.reachable, ...(p.reachable ? {} : { ttftMs: q.ttftMs, tokensPerSec: q.tokensPerSec, nativeTools: q.nativeTools, editFormat: q.editFormat, contextWindow: q.contextWindow }), ...eyes };
}

/** The role a model has in the screen: the first model is the primary one, the helper server's are helpers. */
export function modelRole(cfg: KurultayConfig, key: string): ModelRow['role'] {
  const [model, ep] = [key.slice(0, key.lastIndexOf('@')), key.slice(key.lastIndexOf('@') + 1)];
  const endpoint = cfg.endpoints.find((e) => e.name === ep);
  if (endpoint?.rolesOnly) return 'helper';
  // the same rule as the router's
  const primary = primaryModelOf(cfg);
  return primary === key || primary === model ? 'primary' : 'backup';
}

export function modelRows(cfg: KurultayConfig, models: ModelCapabilities[]): ModelRow[] {
  return models.map((m) => ({
    name: m.model,
    key: m.key,
    role: modelRole(cfg, m.key),
    reachable: m.reachable,
    ...(m.reachable ? {} : unreachable(m.notes)),
    // a speed that could not be measured (no answer in time, a rate limit) is not shown as 0
    ...(m.reachable ? { ...(m.streaming === false || !m.tokensPerSec ? {} : { ttftMs: m.ttftMs, tokensPerSec: m.tokensPerSec }), nativeTools: m.nativeTools, ...(m.images === undefined ? { sightOpen: true as const } : { images: m.images, ...(m.blind ? { blind: m.blind } : {}) }), editFormat: m.editFormat, contextWindow: m.contextWindow } : {}),
    notes: m.notes,
    ...(m.probedAt ? { at: m.probedAt } : {}),
  }));
}

/** How long a model may stay silent in the quick test (an answer must begin in it, and not pause longer). */
export const QUICK_ANSWER_MS = 15_000;
/** The most one model's quick test may take: then the next model of its server is tested. */
export const QUICK_MODEL_MS = 45_000;

/** A model server at its address (Settings › Models): does it answer, with this key? Its list of models is asked, nothing else. */
export async function testServer(ep: EndpointConfig, opts: { timeoutMs?: number } = {}): Promise<CheckResult> {
  const at = new Date().toISOString();
  const timeout = opts.timeoutMs ?? 15_000;
  const t0 = Date.now();
  try {
    const list = await new OpenAICompatClient(ep).listModels(AbortSignal.timeout(timeout));
    return { at, rows: [row('ok', 'Server answers', `${plural(list.length, 'model')} · ${Date.now() - t0} ms`)] };
  } catch (e) {
    const said = errorMessage(e);
    // (a server that only answers chats: it is there – its models are named on the screen)
    if (/\bHTTP (404|405|501)\b/.test(said)) return { at, rows: [row('warn', 'Server answers', 'it does not list its models – check that the address ends as the server has it (often /v1)')] };
    const conn = connectionText(said).replace(/^Not connected – /, '');
    return { at, rows: [row('fail', 'Server answers', conn === said ? (/aborted|timeout/i.test(said) ? why(e, timeout) : httpText(said)) : conn)] };
  }
}

/**
 * Quick test (about 15 s a model): every model once – the list, a short streamed answer (first token,
 * speed) and a native tool call; nothing is saved. Full probe (minutes): the capability
 * profile the agent works with, measured again and saved.
 */
export async function testModels(cfg: KurultayConfig, kind: 'quick' | 'full', bus?: EventBus, opts: { signal?: AbortSignal; onStep?: (key: string, step: string, i: number, n: number) => void; answerMs?: number; modelMs?: number } = {}): Promise<{ at: string; rows: ModelRow[] }> {
  const at = new Date().toISOString();
  if (kind === 'quick') {
    // a model the network or the server is not ready for yet gets 1 s and 2 s more; a model that
    // gives no answer in QUICK_ANSWER_MS is asked once more, and after a second silence it does not
    // answer now – its other steps are skipped and the next model of its server is tested (a hung
    // model held the quick test for minutes); and no model takes more than QUICK_MODEL_MS in all
    const file = await probeAll(cfg, bus, { minimal: true, twoSteps: true, signal: opts.signal, onStep: opts.onStep, retryDelayMs: 1000, requestTimeoutMs: opts.answerMs ?? QUICK_ANSWER_MS, timeoutEndsTest: true, modelLimitMs: opts.modelMs ?? QUICK_MODEL_MS });
    return { at, rows: modelRows(cfg, file.models) };
  }
  const run = await runProbe(cfg, bus, { scope: 'all', signal: opts.signal, onStep: opts.onStep });
  return { at, rows: modelRows(cfg, run?.measured.models ?? []) };
}

/** Why a model could not be reached, in plain words ("Not connected – …"); the error itself stays as the detail. */
function unreachable(notes: string[]): { error?: string; detail?: string } {
  const n = notes.find((x) => x.startsWith('unreachable:'));
  if (!n) return {};
  const text = n.replace(/^unreachable:\s*/, '');
  const conn = connectionText(text);
  const plain = conn === text ? httpText(text) : conn;
  return plain === text ? { error: text } : { error: plain, detail: text };
}
