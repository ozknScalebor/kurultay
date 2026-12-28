/**
 * The Jira work's merge request scenarios on each git server: GitLab (its CI and merge request API
 * scripted on the fake servers, the repository a local bare one) and Azure DevOps Server (the fake
 * server with its repository over HTTPS, its builds made as the commits come). Each setup gives the
 * same handles, so one scenario runs on both.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { JiraWorker, type IssueRunContext, type IssueRunReport, type JiraRunOptions } from '../../src/integrations/jira-worker.js';
import { fakeAzure, type FakeAzure, type FakeBuild } from '../fake-azure.js';
import type { HostKind } from '../fake-git-host.js';
import { tmpProject } from '../helpers.js';
import { closers, fakeServers, git, ok, remote } from './jira-fixtures.js';

const CALC = 'int add(int a, int b) { return a - b; }\n';

/** the CI of a scenario: the first commit's pipeline runs, then ends as `status`; later commits pass */
export interface CiScenario {
  status: 'failed' | 'success' | 'canceled' | 'running';
  /** the failed jobs: GitLab's failure reason (script_failure, runner_system_failure) – a failed step on Azure */
  jobs?: Array<{ name: string; stage?: string; reason?: string }>;
  trace?: string;
  /** the target branch's last pipeline */
  target?: { status: 'success' | 'failed'; jobs?: string[] };
}

type CiMode = 'error' | 'denied' | 'no-ci' | 'canceled' | 'none' | 'running' | 'success' | 'script';

export interface JiraHost {
  kind: HostKind;
  name: string;
  worker: JiraWorker;
  home: string;
  tasks: string[];
  fake: Awaited<ReturnType<typeof fakeServers>>;
  state: () => ReturnType<typeof JSON.parse>;
  /** the commits whose pipeline was asked for, in order */
  asked: () => string[];
  /** a file on the issue's branch, at a commit */
  show: (sha: string, path: string) => string;
  /** the issue's branch's head, short */
  head: (len?: number) => string;
  /** the repository as the state names it */
  repo: string;
  /** a pipeline's link, as the Jira comment gives it */
  link: (id: number) => RegExp;
  /** the server's answers to the pipeline lookups (Azure: the builds): an error, the token refused everywhere (denied) or for the pipelines (no-ci), nothing, canceled – or the first commit's pipeline started anew (running, success) */
  pipelines: (mode: CiMode) => void;
  /** its merge request is closed on the server */
  shut: () => void;
  /** a person pushes a commit of their own to the issue's branch */
  byHand: () => string;
  /** another worker on the same state (the app has one for each run, and one for its looks) */
  other: (opts: Partial<JiraRunOptions>) => JiraWorker;
  az?: FakeAzure;
}

const azureCi = (az: FakeAzure, first: CiScenario | undefined, asked: string[]) => {
  const seen = new Map<string, number>();
  let next = 10;
  let mode: CiMode = 'script';
  const main = az.git(['rev-parse', 'refs/heads/main'], az.bare);
  if (first?.target) {
    const failedTarget = first.target.status === 'failed';
    az.builds.push({ id: 3, status: 'completed', result: failedTarget ? 'failed' : 'succeeded', sourceBranch: 'refs/heads/main', sourceVersion: main, ...(failedTarget ? { failed: (first.target.jobs ?? []).map((job) => ({ job, step: 'Run', log: 'failed on main\n' })) } : {}) });
  }
  az.onBuilds = () => {
    const pr = az.prs.find((p) => p.branch.startsWith('kurultay/'));
    if (!pr) return;
    const head = az.git(['rev-parse', `refs/heads/${pr.branch}`], az.bare);
    if (!asked.includes(head)) asked.push(head);
    if (mode === 'none') return;
    const n = (seen.get(head) ?? 0) + 1;
    seen.set(head, n);
    let b = az.builds.find((x) => x.sourceVersion === head);
    if (!b) {
      b = { id: next++, status: 'inProgress', sourceBranch: `refs/heads/${pr.branch}`, sourceVersion: head };
      az.builds.push(b);
    }
    const set = (status: CiScenario['status']) => {
      if (status === 'running') return;
      Object.assign<FakeBuild, Partial<FakeBuild>>(b!, { status: 'completed', result: status === 'success' ? 'succeeded' : status === 'canceled' ? 'canceled' : 'failed' });
      if (status === 'failed') b!.failed = (first?.jobs ?? []).map((j) => ({ job: j.name, ...(j.stage ? { stage: j.stage } : {}), step: 'Run', log: first?.trace ?? '' }));
    };
    if (mode === 'running') Object.assign(b, { status: 'inProgress', result: undefined });
    else if (mode === 'canceled' || mode === 'success') set(mode);
    else if (asked.indexOf(head) === 0) {
      if (n > 1) set(first?.status ?? 'success');
    } else set('success');
  };
  return (m: typeof mode) => {
    mode = m;
    if (m === 'denied' || m === 'no-ci') return void (az.fail = (_method, p) => (m === 'denied' || /\/_apis\/build\//.test(p) ? 401 : undefined));
    az.fail = m === 'error' ? (method, p) => (/\/_apis\/build\/builds$/.test(p) ? 500 : undefined) : undefined;
  };
};

const byHand = (at: (...args: string[]) => string, branch: string): string => {
  const sha = at('-c', 'user.name=dev', '-c', 'user.email=dev@x', 'commit-tree', `refs/heads/${branch}^{tree}`, '-p', `refs/heads/${branch}`, '-m', 'fix: by hand').trim();
  at('update-ref', `refs/heads/${branch}`, sha);
  return sha;
};

/** a Jira issue worked on, its merge request's pipeline scripted as `first` */
export async function pipelineSetup(kind: HostKind, first: CiScenario | undefined, extra: Record<string, unknown> = {}, key = 'CI-1', act?: (n: number, root: string) => IssueRunReport | undefined): Promise<JiraHost> {
  const home = tmpProject({});
  const cfgFile = join(home, 'config.json');
  const tasks: string[] = [];
  const run = async (root: string, task: string) => {
    tasks.push(task);
    const own = act?.(tasks.length, root);
    if (own) return own;
    writeFileSync(join(root, 'calc.c'), `int add(int a, int b) { return a + b; }\nint round = ${tasks.length};\n`);
    return ok(['calc.c']);
  };
  const issue = [{ key, summary: 'add() subtracts', description: '@kurultay fix add' }];
  const state = () => JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).issues[key];
  if (kind === 'gitlab') {
    const bare = remote();
    const shas: string[] = [];
    const seen = new Map<string, number>();
    let mode: CiMode = 'script';
    let opened = true;
    const handler = (_method: string, url: string) => {
      if (mode === 'denied' || (mode === 'no-ci' && /\/pipelines/.test(url))) return { code: 401, body: { message: '401 Unauthorized' } };
      const m = /\/pipelines\?sha=([0-9a-f]+)/.exec(url);
      if (/\/merge_requests\/7(\?|$)/.test(url)) return { code: 200, body: { iid: 7, project_id: 1, state: opened ? 'opened' : 'closed', web_url: 'https://gitlab.local/team/app/-/merge_requests/7', sha: git(bare, 'rev-parse', `kurultay/${key}`).trim() } };
      if (m) {
        if (!shas.includes(m[1]!)) shas.push(m[1]!);
        if (mode === 'error') return { code: 500, body: { message: 'boom' } };
        if (mode === 'none') return { code: 200, body: [] };
        if (mode === 'canceled') return { code: 200, body: [{ id: 20, status: 'canceled' }] };
        const n = (seen.get(m[1]!) ?? 0) + 1;
        seen.set(m[1]!, n);
        const id = 10 + shas.indexOf(m[1]!);
        const status = mode !== 'script' ? mode : shas.indexOf(m[1]!) === 0 ? (n === 1 ? 'running' : (first?.status ?? 'success')) : 'success';
        return { code: 200, body: [{ id, status, web_url: `https://gitlab.local/team/app/-/pipelines/${id}` }] };
      }
      if (/\/pipelines\?ref=main/.test(url)) return { code: 200, body: first?.target ? [{ id: 3, status: first.target.status }] : [] };
      if (/\/pipelines\/3\/jobs/.test(url)) return { code: 200, body: (first?.target?.jobs ?? []).map((name, i) => ({ id: 90 + i, name })) };
      if (/\/pipelines\/10\/jobs/.test(url)) return { code: 200, body: (first?.jobs ?? []).map((j, i) => ({ id: 5 + i, name: j.name, ...(j.stage ? { stage: j.stage } : {}), failure_reason: j.reason ?? 'script_failure' })) };
      if (/\/jobs\/\d+\/trace/.test(url)) return { code: 200, body: first?.trace ?? '' };
      return undefined;
    };
    const fake = await fakeServers(issue, handler);
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl-token', workDir: join(home, 'work'), ...extra } }));
    const worker = new JiraWorker({ handedOver: () => true,  config: cfgFile, home, run });
    return {
      kind,
      name: 'GitLab',
      worker,
      home,
      tasks,
      fake,
      state,
      asked: () => shas,
      show: (sha, path) => git(bare, 'show', `${sha}:${path}`),
      head: (len = 8) => git(bare, 'rev-parse', `--short=${len}`, `kurultay/${key}`).trim(),
      repo: pathToFileURL(bare).href,
      link: (id) => new RegExp(`\\[#${id}\\|https://gitlab\\.local/team/app/-/pipelines/${id}\\]`),
      pipelines: (m) => void (mode = m),
      shut: () => void (opened = false),
      byHand: () => byHand((...args) => git(bare, ...args), `kurultay/${key}`),
      other: (opts) => new JiraWorker({ config: cfgFile, home, run, ...opts }),
    };
  }
  const az = await fakeAzure({ files: { 'calc.c': CALC } });
  closers.push(() => void az.close());
  const fake = await fakeServers(issue);
  const asked: string[] = [];
  const pipelines = azureCi(az, first, asked);
  writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, azure: { repo: az.repoUrl, url: az.collection, token: az.token, workDir: join(home, 'work'), ...extra } }));
  const worker = new JiraWorker({ handedOver: () => true,  config: cfgFile, home, run });
  const branch = () => az.prs.find((p) => p.branch.startsWith('kurultay/'))?.branch ?? `kurultay/${key}`;
  return {
    kind,
    name: 'Azure DevOps',
    worker,
    home,
    tasks,
    fake,
    state,
    asked: () => asked,
    show: (sha, path) => az.git(['show', `${sha}:${path}`], az.bare),
    head: (len = 8) => az.git(['rev-parse', `--short=${len}`, `refs/heads/${branch()}`], az.bare),
    repo: az.repoUrl,
    link: (id) => new RegExp(`\\[#${id}\\|[^\\]]*buildId=${id}\\]`),
    pipelines,
    shut: () => void (az.prs.find((p) => p.branch === branch())!.status = 'abandoned'),
    byHand: () => byHand((...args) => az.git(args, az.bare), branch()),
    other: (opts) => new JiraWorker({ config: cfgFile, home, run, ...opts }),
    az,
  };
}

/** a merge request's discussions as the scenarios see them: comments of a person, Kurultay's replies and resolutions */
export interface MrScript {
  /** a comment of the person: on a line, on the whole (resolvable: false – a plain note), or a reply in a thread (to) */
  add(body: string, o?: { path?: string; line?: number; resolvable?: boolean; to?: string }): string;
  replies(): Array<{ discussion: string; body: string }>;
  resolved(): string[];
  /** how often its discussions were read */
  reads(): number;
  merge(): void;
  /** the server fails every request about the merge request */
  broken(on: boolean): void;
  /** where its notes are as of: the commit a line comment was made on */
  madeOn(): string;
  iid(): number;
}

/** a Jira issue worked on, its merge request's comments followed (no pipeline) */
/** what the stand-in agent does for one run: a report of its own, or nothing (it writes calc.c) */
export type CommentsAct = (root: string, task: string, n: number, ctx: IssueRunContext) => IssueRunReport | undefined | Promise<IssueRunReport | undefined>;

export async function commentsSetup(kind: HostKind, extra: Record<string, unknown> = {}, act?: CommentsAct, key = 'MR-1') {
  const home = tmpProject({});
  const cfgFile = join(home, 'config.json');
  const tasks: string[] = [];
  const run = async (root: string, task: string, ctx: IssueRunContext): Promise<IssueRunReport> => {
    tasks.push(task);
    const r = await act?.(root, task, tasks.length, ctx);
    if (r) return r;
    writeFileSync(join(root, 'calc.c'), `int add(int a, int b) { return a + b; }\nint round = ${tasks.length};\n`);
    return ok(['calc.c']);
  };
  const issue = [{ key, summary: 'add() subtracts', description: '@kurultay fix add' }];
  const state = () => JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).issues[key];
  if (kind === 'gitlab') {
    interface Note { id: number; body: string; author: { username: string; name: string }; created_at: string; resolvable: boolean; resolved?: boolean; position?: Record<string, unknown> }
    const g = { state: 'opened', discussions: [] as Array<{ id: string; notes: Note[] }>, next: 500, broken: false, replies: [] as Array<{ discussion: string; body: string }>, resolved: [] as string[], reads: 0 };
    const person = { username: 'oz', name: 'Ozkan' };
    const handler = (method: string, url: string, body?: unknown) => {
      const m = /\/api\/v4\/projects\/[^/]+\/merge_requests\/7(\/discussions)?(?:\/(d\d+))?(\/notes)?(?:\?(.*))?$/.exec(url.split('&per_page')[0]!);
      if (!m) return undefined;
      if (g.broken) return { code: 500, body: 'down' };
      if (!m[1]) return { code: 200, body: { iid: 7, project_id: 1, state: g.state, web_url: 'https://gitlab.local/team/app/-/merge_requests/7', sha: git(bare, 'rev-parse', `kurultay/${key}`).trim() } };
      if (!m[2] && method === 'GET') {
        g.reads++;
        return { code: 200, body: g.discussions };
      }
      const d = g.discussions.find((x) => x.id === m[2]);
      if (!d) return { code: 404, body: {} };
      if (m[3] && method === 'POST') {
        const n: Note = { id: g.next++, body: (body as { body: string }).body, author: person, created_at: new Date().toISOString(), resolvable: d.notes[0]!.resolvable };
        d.notes.push(n);
        g.replies.push({ discussion: d.id, body: n.body });
        return { code: 201, body: { id: n.id } };
      }
      if (method === 'PUT' && /resolved=true/.test(m[4] ?? '')) {
        for (const n of d.notes) if (n.resolvable) n.resolved = true;
        g.resolved.push(d.id);
        return { code: 200, body: {} };
      }
      return undefined;
    };
    const bare = remote();
    const fake = await fakeServers(issue, handler);
    writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, gitlab: { repo: pathToFileURL(bare).href, url: fake.url, token: 'gl-token', workDir: join(home, 'work'), followPipeline: false, ...extra } }));
    const worker = new JiraWorker({ handedOver: () => true,  config: cfgFile, home, run });
    const mr: MrScript = {
      add(text, o = {}) {
        const n: Note = { id: g.next++, body: text, author: person, created_at: new Date().toISOString(), resolvable: o.resolvable ?? true, ...(o.path ? { position: { new_path: o.path, old_path: o.path, new_line: o.line ?? null, head_sha: 'abc1234def' } } : {}) };
        const d = o.to ? g.discussions.find((x) => x.id === o.to)! : { id: `d${g.discussions.length + 1}`, notes: [] };
        if (!o.to) g.discussions.push(d);
        // a reply in a resolved thread leaves it resolved (as GitLab does)
        if (d.notes.length && d.notes.every((x) => !x.resolvable || x.resolved)) n.resolved = true;
        d.notes.push(n);
        return d.id;
      },
      replies: () => g.replies,
      resolved: () => g.resolved,
      reads: () => g.reads,
      merge: () => void (g.state = 'merged'),
      broken: (on) => void (g.broken = on),
      madeOn: () => 'abc1234def',
      iid: () => 7,
    };
    return { kind, name: 'GitLab', worker, home, tasks, fake, state, mr, key, run, cfgFile, repo: pathToFileURL(bare).href, head: (len = 8) => git(bare, 'rev-parse', `--short=${len}`, `kurultay/${key}`).trim(), show: (rev: string, path: string) => git(bare, 'show', `${rev}:${path}`) };
  }
  const az = await fakeAzure({ files: { 'calc.c': CALC } });
  closers.push(() => void az.close());
  const fake = await fakeServers(issue);
  writeFileSync(cfgFile, JSON.stringify({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }], jira: { url: fake.url, token: 'jira-pat' }, azure: { repo: az.repoUrl, url: az.collection, token: az.token, workDir: join(home, 'work'), followPipeline: false, ...extra } }));
  const worker = new JiraWorker({ handedOver: () => true,  config: cfgFile, home, run });
  const pr = () => az.prs.find((p) => p.branch.startsWith(`kurultay/${key}`))!;
  const person = 'CORP\\ozkan';
  const mr: MrScript = {
    add(text, o = {}) {
      if (o.to) {
        const t = az.threads.get(pr().id)!.find((x) => String(x.id) === o.to)!;
        t.comments.push({ id: t.comments.length + 1, parentCommentId: 1, author: person, content: text, publishedDate: new Date().toISOString(), commentType: 'text' });
        return o.to;
      }
      const t = az.say(pr().id, person, text, o.path ? { path: o.path, line: o.line } : undefined);
      // a comment that is no thread to resolve (Azure: a thread without a status)
      if (o.resolvable === false) delete t.status;
      return String(t.id);
    },
    replies: () => az.posts.filter((p) => p.kind === 'comment' && p.pr === pr().id).map((p) => ({ discussion: String((p.body as { thread: number }).thread), body: String((p.body as { content: string }).content) })),
    resolved: () => az.posts.filter((p) => p.kind === 'update' && p.pr === pr().id && (p.body as { status?: unknown }).status === 2).map((p) => String((p.body as { thread: number }).thread)),
    reads: () => az.hits.filter((h) => new RegExp(`^GET /Coll/_apis/git/repositories/[^/]+/pullRequests/${pr()?.id}/threads$`, 'i').test(h)).length,
    merge: () => void (pr().status = 'completed'),
    broken: (on) => void (az.fail = on ? (_m, p) => (/pullRequests/i.test(p) ? 500 : undefined) : undefined),
    madeOn: () => az.git(['rev-parse', `refs/heads/${pr().branch}`], az.bare),
    iid: () => pr().id,
  };
  return { kind, name: 'Azure DevOps', worker, home, tasks, fake, state, mr, key, run, cfgFile, repo: az.repoUrl, head: (len = 8) => az.git(['rev-parse', `--short=${len}`, `refs/heads/${pr().branch}`], az.bare), show: (rev: string, path: string) => az.git(['show', `${rev}:${path}`], az.bare), az };
}
