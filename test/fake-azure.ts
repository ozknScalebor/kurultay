import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

/**
 * An Azure DevOps Server for the tests: the REST API Kurultay uses (api-version 7.0) – projects,
 * repositories, pull requests with their iterations, changes, items and threads, builds with their
 * timeline and logs – and the repository itself over git's smart HTTP at
 * {collection}/{project}/_git/{repo}, behind Basic with the token as the password (any user name).
 * A pull request's head follows its branch in the repository (a push makes a new iteration).
 */

export interface FakePr {
  id: number;
  title: string;
  description?: string;
  author: string;
  branch: string;
  target: string;
  sha: string;
  base: string;
  draft?: boolean;
  /** who is asked to review it (Azure has no assignees) */
  reviewers?: string[];
  status: 'active' | 'completed' | 'abandoned';
  /** (completed or abandoned, and its merge ref taken away) */
  over?: boolean;
  /** its branch is in the fork (FakeAzure.fork) */
  fork?: boolean;
  iterations: Array<{ id: number; head: string; base: string }>;
}

export interface FakeComment {
  id: number;
  parentCommentId: number;
  author: string;
  content: string;
  publishedDate: string;
  commentType: 'text' | 'system';
  isDeleted?: boolean;
}

export interface FakeThread {
  id: number;
  status?: string;
  isDeleted?: boolean;
  threadContext?: { filePath: string; rightFileStart?: { line: number; offset: number }; rightFileEnd?: { line: number; offset: number }; leftFileStart?: { line: number; offset: number }; leftFileEnd?: { line: number; offset: number } };
  pullRequestThreadContext?: Record<string, unknown>;
  /** who it speaks of */
  identities?: Record<string, { id: string; displayName: string }>;
  comments: FakeComment[];
}

export interface FakeBuild {
  id: number;
  status: 'notStarted' | 'inProgress' | 'completed';
  result?: 'succeeded' | 'partiallySucceeded' | 'failed' | 'canceled';
  sourceBranch: string;
  sourceVersion: string;
  triggerInfo?: Record<string, string>;
  /** failed jobs: name, stage, the failed step, its log and the errors the build listed */
  failed?: Array<{ job: string; stage?: string; step: string; log: string; errors?: string[] }>;
}

export interface FakeAzure {
  /** the collection's address: http://127.0.0.1:port/Coll */
  collection: string;
  project: string;
  repo: string;
  repoId: string;
  /** the repository's address as Azure gives it: {collection}/{project}/_git/{repo} */
  repoUrl: string;
  bare: string;
  work: string;
  /** a fork of the repository: its id and its bare repository */
  fork?: { id: string; bare: string };
  token: string;
  prs: FakePr[];
  threads: Map<number, FakeThread[]>;
  builds: FakeBuild[];
  /** what the server took: thread and comment posts, thread updates, pull requests opened */
  posts: Array<{ pr: number; kind: 'thread' | 'comment' | 'update' | 'create'; body: Record<string, unknown> }>;
  hits: string[];
  /** requests that wait for their answer */
  pending: number;
  /** more projects of the collection, with no pull request in them */
  others: string[];
  /** active pull requests the list leaves out (the token does not see the project in it) */
  unlisted: Set<number>;
  /** right-side lines the server refuses a thread on (HTTP 400) */
  refuseLines: Set<number>;
  /** every new thread, reply and change of a thread fails with this status */
  failPosts?: number;
  fail?: (method: string, path: string) => number | undefined;
  /** a new thread fails with this status (by what it is: its body) */
  failThread?: (body: { threadContext?: unknown }) => number | undefined;
  /** called before the builds are listed: a test's CI makes them as the commits come */
  onBuilds?: () => void;
  /** every request waits for it (a slow server) */
  hold?: Promise<void>;
  /** every push is refused with this reason, as a branch policy does */
  refusePush?: string;
  /** the sign-ins git's 401 offers (by default Basic; IIS with Windows sign-in: Negotiate, NTLM) */
  challenge?: string[];
  git(args: string[], cwd?: string): string;
  commit(branch: string, files: Record<string, string | null>, message: string, from?: string): string;
  open(pr: { id: number; title: string; author: string; branch: string; target?: string; description?: string; draft?: boolean; reviewers?: string[] }): FakePr;
  /** a person's thread: on a line (path, line) or on the whole */
  /** a thread; `at`: its place – the line of the head (line), of the target (oldLine), made on an iteration (by default the newest) */
  say(pr: number, author: string, content: string, at?: { path: string; line?: number; oldLine?: number; iteration?: number }, replies?: Array<[string, string]>, status?: string): FakeThread;
  /** the server's own note (a push, a vote) */
  /** what "Apply" makes of the suggestion of a comment: the file as the commented commit has it, the suggestion in the place the comment stands on */
  applied(pr: number, thread: FakeThread): string;
  system(pr: number, content: string): FakeThread;
  close(): Promise<void>;
}

const body = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => resolve(b));
  });

export async function fakeAzure(opts: { project?: string; repo?: string; token?: string; me?: string; files?: Record<string, string> } = {}): Promise<FakeAzure> {
  const project = opts.project ?? 'Proj';
  const repo = opts.repo ?? 'app';
  const me = opts.me ?? 'CORP\\ozkan';
  const root = mkdtempSync(join(tmpdir(), 'k-fake-azure-'));
  const bare = join(root, `${repo}.git`);
  const work = join(root, 'work');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.com', GIT_TERMINAL_PROMPT: '0' };
  const git = (args: string[], cwd = work): string => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  mkdirSync(bare, { recursive: true });
  git(['init', '-q', '--bare', '--initial-branch=main', '.'], bare);
  git(['config', 'http.receivepack', 'true'], bare);
  // (as the server: a commit is given by its name, also when its branch is gone)
  git(['config', 'uploadpack.allowAnySHA1InWant', 'true'], bare);
  mkdirSync(work, { recursive: true });
  git(['init', '-q', '--initial-branch=main', '.']);
  git(['config', 'core.autocrlf', 'false']);
  git(['remote', 'add', 'origin', bare]);
  const write = (files: Record<string, string | null>) => {
    for (const [p, c] of Object.entries(files)) {
      if (c === null) git(['rm', '-q', '--', p]);
      else {
        mkdirSync(dirname(join(work, p)), { recursive: true });
        writeFileSync(join(work, p), c);
      }
    }
  };
  write(opts.files ?? { 'README.md': '# app\n' });
  git(['add', '-A']);
  git(['commit', '-q', '-m', 'initial']);
  git(['push', '-q', 'origin', 'main']);

  let threadId = 1;
  let commentAt = 0;
  const when = () => new Date(Date.UTC(2026, 11, 1, 10, commentAt++ % 60)).toISOString();
  const az: FakeAzure = {
    collection: '',
    project,
    repo,
    repoId: '0f2b6c1e-8d3a-4b6e-9a51-7c2d4e8f1a90',
    repoUrl: '',
    bare,
    work,
    token: opts.token ?? 'az-pat',
    prs: [],
    threads: new Map(),
    others: [],
    builds: [],
    posts: [],
    hits: [],
    pending: 0,
    unlisted: new Set(),
    refuseLines: new Set(),
    git,
    commit(branch, files, message, from = 'main') {
      fresh();
      git(['fetch', '-q', 'origin']);
      const remote = git(['ls-remote', '--heads', 'origin', branch]);
      git(remote ? ['checkout', '-q', '-B', branch, `origin/${branch}`] : ['checkout', '-q', '-B', branch, from === 'main' ? 'origin/main' : from]);
      write(files);
      git(['add', '-A']);
      git(['commit', '-q', '-m', message]);
      git(['push', '-q', 'origin', branch]);
      const sha = git(['rev-parse', 'HEAD']);
      git(['checkout', '-q', 'main']);
      fresh();
      return sha;
    },
    open(p) {
      const target = p.target ?? 'main';
      const pr: FakePr = { id: p.id, title: p.title, description: p.description, author: p.author, branch: p.branch, target, draft: p.draft, reviewers: p.reviewers, status: 'active', sha: '', base: '', iterations: [] };
      az.prs.push(pr);
      fresh();
      follow(pr);
      return pr;
    },
    say(pr, author, content, at, replies = [], status = 'active') {
      const list = az.threads.get(pr) ?? [];
      const of = az.prs.find((x) => x.id === pr);
      fresh();
      if (of) follow(of);
      const t: FakeThread = {
        id: threadId++,
        status,
        ...(at
          ? {
              threadContext: {
                filePath: `/${at.path}`,
                ...(at.line !== undefined ? { rightFileStart: { line: at.line, offset: 1 }, rightFileEnd: { line: at.line, offset: 1 } } : {}),
                ...(at.oldLine !== undefined ? { leftFileStart: { line: at.oldLine, offset: 1 }, leftFileEnd: { line: at.oldLine, offset: 1 } } : {}),
              },
              pullRequestThreadContext: { iterationContext: { firstComparingIteration: 1, secondComparingIteration: at.iteration ?? of?.iterations.length ?? 1 } },
            }
          : {}),
        comments: [{ id: 1, parentCommentId: 0, author, content, publishedDate: when(), commentType: 'text' }, ...replies.map(([a, c], i) => ({ id: i + 2, parentCommentId: 1, author: a, content: c, publishedDate: when(), commentType: 'text' as const }))],
      };
      list.push(t);
      az.threads.set(pr, list);
      return t;
    },
    applied(pr, thread) {
      const { filePath, rightFileStart: a, rightFileEnd: b } = thread.threadContext as { filePath: string; rightFileStart: { line: number; offset: number }; rightFileEnd: { line: number; offset: number } };
      const on = (thread.pullRequestThreadContext!.iterationContext as { secondComparingIteration: number }).secondComparingIteration;
      const file = execFileSync('git', ['show', `${az.prs.find((x) => x.id === pr)!.iterations[on - 1]!.head}:${filePath.slice(1)}`], { cwd: bare, env, encoding: 'utf8' });
      const at = (p: { line: number; offset: number }) => file.split('\n').slice(0, p.line - 1).join('\n').length + Number(p.line > 1) + p.offset - 1;
      const text = /```suggestion\n([\s\S]*?)\n?```/.exec(thread.comments[0]!.content)![1]!;
      return file.slice(0, at(a)) + text + file.slice(at(b));
    },
    system(pr, content) {
      const t = az.say(pr, 'Microsoft.VisualStudio.Services.TFS', content, undefined, [], undefined);
      t.comments[0]!.commentType = 'system';
      delete t.status;
      return t;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };

  /** the pull request's head follows its branch: a new head is a new iteration (and its merge ref follows) */
  // the branch tips, read once per request (one git process, not three per pull request: on Windows
  // each process costs tens of milliseconds, and a list asks about every pull request)
  let tipsNow: Map<string, string> | undefined;
  const tip = (branch: string): string | undefined => {
    tipsNow ??= new Map(
      git(['for-each-ref', '--format=%(refname:lstrip=2) %(objectname)', 'refs/heads'], bare)
        .split('\n')
        .filter(Boolean)
        .map((l) => l.split(' ') as [string, string]),
    );
    return tipsNow.get(branch);
  };
  const fresh = () => void (tipsNow = undefined);
  /** a file at a commit (it never changes) */
  const contents = new Map<string, string | null>();

  /** refs/pull/N/merge: a merge commit of the target and the head, while the pull request is active and does not conflict */
  function mergeRef(pr: FakePr): void {
    try {
      const tree = git(['merge-tree', '--write-tree', `refs/heads/${pr.target}`, pr.sha], bare).split('\n')[0]!;
      const merged = git(['commit-tree', tree, '-p', `refs/heads/${pr.target}`, '-p', pr.sha, '-m', `Merge pull request ${pr.id} from ${pr.branch} into ${pr.target}`], bare);
      git(['update-ref', `refs/pull/${pr.id}/merge`, merged], bare);
    } catch {
      git(['update-ref', '-d', `refs/pull/${pr.id}/merge`], bare);
    }
  }

  function follow(pr: FakePr): void {
    if (pr.status !== 'active' && !pr.over) {
      pr.over = true;
      git(['update-ref', '-d', `refs/pull/${pr.id}/merge`], bare);
    }
    const sha = tip(pr.branch);
    if (!sha || sha === pr.sha) return;
    pr.sha = sha;
    pr.base = git(['merge-base', `refs/heads/${pr.target}`, sha], bare);
    mergeRef(pr);
    pr.iterations.push({ id: pr.iterations.length + 1, head: sha, base: pr.base });
  }

  /** The pull requests a list is asked for: the active ones unless a status is said, `$top` of them after `$skip` (learn.microsoft.com, "Pull Requests - Get Pull Requests"). */
  const listed = (all: FakePr[], q: URLSearchParams) => {
    const is = (name: string, v: string) => !q.get(`searchCriteria.${name}`) || q.get(`searchCriteria.${name}`) === v;
    const status = q.get('searchCriteria.status') ?? 'active';
    const from = Number(q.get('$skip')) || 0;
    return all.filter((x) => (status === 'all' || x.status === status) && is('sourceRefName', `refs/heads/${x.branch}`) && is('targetRefName', `refs/heads/${x.target}`)).slice(from, from + (Number(q.get('$top')) || 101)).map(view).map((x) => ({ ...x, ...(x.description ? { description: x.description.slice(0, 400) } : {}) }));
  };
  const identity = (u: string) => ({ displayName: u.split('\\').pop()!.replace(/^./, (c) => c.toUpperCase()), uniqueName: u, id: `id-${u}` });
  const repository = () => ({ id: az.repoId, name: repo, project: { name: project }, remoteUrl: az.repoUrl, sshUrl: `ssh://127.0.0.1:22/Coll/${project}/_git/${repo}`, defaultBranch: 'refs/heads/main' });
  const view = (pr: FakePr) => {
    follow(pr);
    return {
      pullRequestId: pr.id,
      repository: repository(),
      title: pr.title,
      ...(pr.description ? { description: pr.description } : {}),
      createdBy: identity(pr.author),
      creationDate: `2026-12-01T09:0${pr.id % 10}:00Z`,
      sourceRefName: `refs/heads/${pr.branch}`,
      targetRefName: `refs/heads/${pr.target}`,
      lastMergeSourceCommit: { commitId: pr.sha },
      lastMergeTargetCommit: { commitId: tip(pr.target) ?? '' },
      isDraft: pr.draft === true,
      status: pr.status,
      reviewers: (pr.reviewers ?? []).map((u) => ({ ...identity(u), vote: 0 })),
      labels: [],
      ...(pr.fork ? { forkSource: { repository: { id: az.fork!.id } } } : {}),
    };
  };
  const buildView = (b: FakeBuild) => ({ id: b.id, status: b.status, ...(b.result ? { result: b.result } : {}), sourceBranch: b.sourceBranch, sourceVersion: b.sourceVersion, triggerInfo: b.triggerInfo ?? {}, _links: { web: { href: `${az.collection}/${project}/_build/results?buildId=${b.id}` } } });
  const timeline = (b: FakeBuild) => {
    const records: Array<Record<string, unknown>> = [];
    let log = 100;
    (b.failed ?? []).forEach((f, i) => {
      const stage = f.stage ? { id: `s${i}`, type: 'Stage', name: f.stage, parentId: null, result: 'failed' } : undefined;
      if (stage) records.push(stage);
      const phase = { id: `p${i}`, type: 'Phase', name: f.job, parentId: stage?.id ?? null, result: 'failed' };
      const job = { id: `j${i}`, type: 'Job', name: f.job, parentId: phase.id, result: 'failed', log: { id: log++ }, issues: (f.errors ?? []).map((m) => ({ type: 'error', message: m })) };
      const ok = { id: `t${i}a`, type: 'Task', name: 'Checkout', parentId: job.id, result: 'succeeded', order: 1, log: { id: log++ } };
      const bad = { id: `t${i}b`, type: 'Task', name: f.step, parentId: job.id, result: 'failed', order: 2, log: { id: log++ } };
      records.push(phase, job, ok, bad);
    });
    return records;
  };
  const logOf = (b: FakeBuild, id: number): string | undefined => {
    const rec = timeline(b).find((r) => (r.log as { id?: number } | undefined)?.id === id && r.type === 'Task' && r.result === 'failed');
    const i = rec ? Number(String(rec.id).slice(1, -1)) : -1;
    return b.failed?.[i]?.log;
  };
  const changes = (base: string, head: string) =>
    git(['diff', '--name-status', '-M', base, head], bare)
      .split('\n')
      .filter(Boolean)
      .map((l, i) => {
        const [st, a, b] = l.split('\t');
        const kind = st.startsWith('A') ? 'add' : st.startsWith('D') ? 'delete' : st.startsWith('R') ? 'rename' : 'edit';
        return { changeTrackingId: i + 1, changeType: kind, item: { objectId: 'x', path: `/${b ?? a}` }, ...(kind === 'rename' ? { originalPath: `/${a}` } : {}) };
      });

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = decodeURIComponent(url.pathname);
    const q = url.searchParams;
    fresh();
    az.hits.push(`${req.method} ${path}`);
    az.pending++;
    res.once('close', () => az.pending--);
    const send = (status: number, value: unknown) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
    const auth = req.headers.authorization ?? '';
    const pass = auth.startsWith('Basic ') ? Buffer.from(auth.slice(6), 'base64').toString('utf8').split(':').slice(1).join(':') : '';
    if (pass !== az.token) {
      // as Azure DevOps Server: git gets a sign-in request, the API a 401
      res.writeHead(401, { 'WWW-Authenticate': az.challenge ?? 'Basic realm="Azure DevOps"', 'content-type': 'text/plain' }).end('TF400813: not authorized');
      return;
    }
    // git over HTTP: {collection}/{project}/_git/{repo}/... → the bare repository
    const gm = new RegExp(`^/Coll/${project}/_git/${repo}(/.*)$`, 'i').exec(path);
    if (gm?.[1] === '/git-receive-pack' && az.refusePush) return refusal(req, res, az.refusePush);
    if (gm) return gitBackend(req, res, `${repo}.git${gm[1]}`);
    const fm = az.fork && new RegExp(`^/Coll/${project}/_git/${repo}-ali(/.*)$`, 'i').exec(path);
    if (fm) return gitBackend(req, res, `${basename(az.fork!.bare)}${fm[1]}`);
    if (!/^\/Coll\//.test(path)) return send(404, { message: 'no such collection' });
    const p = path.slice('/Coll'.length).replace(/pullrequests/gi, 'pullRequests');
    // as the server: connectionData is a preview resource – a released version is refused for it, as a preview one for the rest
    const preview = p === '/_apis/connectionData';
    if (preview && q.get('api-version') !== '7.0-preview') return send(400, { message: `The requested version "${q.get('api-version')}" of the resource is under preview. The -preview flag must be supplied in the api version for such requests. For example: "7.0-preview"`, typeName: 'Microsoft.VisualStudio.Services.WebApi.VssInvalidPreviewVersionException' });
    if (!preview && q.get('api-version') !== '7.0') return send(400, { message: `api-version ${q.get('api-version')} is not 7.0` });
    await az.hold;
    const failed = az.fail?.(req.method ?? 'GET', p);
    if (failed) return send(failed, { message: `TF: ${failed} failed` });
    if (p === '/_apis/connectionData') return send(200, { deploymentType: 'onPremises', authenticatedUser: { providerDisplayName: identity(me).displayName, properties: { Account: { $type: 'System.String', $value: me.split('\\').pop() } }, id: identity(me).id } });
    if (p === '/_apis/projects') {
      const all = [project, ...az.others];
      const from = Number(q.get('continuationToken')) || 0;
      const top = Number(q.get('$top')) || 100;
      if (all.length > from + top) res.setHeader('x-ms-continuationtoken', String(from + top));
      return send(200, { count: Math.min(top, all.length - from), value: all.slice(from, from + top).map((name) => ({ name })) });
    }
    if (az.others.some((x) => p === `/${x}/_apis/git/pullRequests`)) return send(200, { value: [] });
    if (p === `/${project}/_apis/git/pullRequests`) return send(200, { value: listed(az.prs.filter((x) => !az.unlisted.has(x.id)), q) });
    if (p === '/_apis/git/repositories') return send(200, { count: 1, value: [repository()] });
    if (p === `/_apis/git/repositories/${az.repoId}` || p.toLowerCase() === `/${project}/_apis/git/repositories/${repo}`.toLowerCase()) return send(200, repository());
    if (az.fork && p === `/_apis/git/repositories/${az.fork.id}`) return send(200, { ...repository(), id: az.fork.id, name: `${repo}-ali`, remoteUrl: `${az.repoUrl}-ali`, sshUrl: `ssh://127.0.0.1:22/Coll/${project}/_git/${repo}-ali` });
    if (p === `/_apis/git/repositories/${az.repoId}/refs`) {
      const name = `refs/${q.get('filter')}`;
      const has = git(['for-each-ref', '--format=%(refname)', name], bare);
      return send(200, { value: has ? [{ name: has }] : [] });
    }
    if (p === `/_apis/git/repositories/${az.repoId}/items`) {
      const key = `${q.get('versionDescriptor.version')}:${q.get('path')!.replace(/^\//, '')}`;
      if (!contents.has(key)) {
        try {
          contents.set(key, execFileSync('git', ['show', key], { cwd: bare, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
        } catch {
          contents.set(key, null);
        }
      }
      const text = contents.get(key);
      return text === null || text === undefined ? send(404, { message: 'TF401174: The item could not be found' }) : send(200, { content: text });
    }
    // opening a pull request (the Jira work): one active per source and target branch
    if (p === `/${project}/_apis/git/repositories/${az.repoId}/pullRequests`) {
      if (req.method === 'GET') return send(200, { value: listed(az.prs, q) });
      const data = JSON.parse((await body(req)) || '{}') as { sourceRefName: string; targetRefName: string; title: string; description: string };
      az.posts.push({ pr: 0, kind: 'create', body: data });
      // (what is longer is not cut by the server, the pull request is not opened)
      if (data.title.length > 400 || data.description.length > 4000) return send(400, { message: 'The title (400 characters) or the description (4000 characters) of the pull request is too long.' });
      const [branch, target] = [data.sourceRefName, data.targetRefName].map((x) => x.replace(/^refs\/heads\//, '')) as [string, string];
      if (az.prs.some((x) => x.status === 'active' && x.branch === branch && x.target === target)) return send(409, { message: 'TF401179: An active pull request for the source and target branch already exists.' });
      const pr = az.open({ id: (az.prs.at(-1)?.id ?? 0) + 1, title: data.title, description: data.description, author: me, branch, target });
      return send(201, view(pr));
    }
    const m = new RegExp(`^/_apis/git/repositories/${az.repoId}/pullRequests/(\\d+)(/.*)?$`).exec(p);
    if (m) {
      const pr = az.prs.find((x) => x.id === Number(m[1]));
      if (!pr) return send(404, { message: 'TF401180: The requested pull request was not found.' });
      follow(pr);
      const rest = m[2] ?? '';
      if (!rest) return send(200, view(pr));
      if (rest === '/iterations') return send(200, { value: pr.iterations.map((i) => ({ id: i.id, sourceRefCommit: { commitId: i.head }, commonRefCommit: { commitId: i.base }, targetRefCommit: { commitId: i.base } })) });
      const it = /^\/iterations\/(\d+)\/changes$/.exec(rest);
      if (it) {
        const i = pr.iterations.find((x) => x.id === Number(it[1]));
        if (!i) return send(404, { message: 'no iteration' });
        const all = changes(i.base, i.head);
        const from = Number(q.get('$skip')) || 0;
        const top = Math.min(2000, Number(q.get('$top')) || 100);
        const more = all.length > from + top;
        return send(200, { changeEntries: all.slice(from, from + top), nextSkip: more ? from + top : 0, nextTop: more ? top : 0 });
      }
      const list = az.threads.get(pr.id) ?? [];
      // as Azure gives them: each comment's author an identity
      const threadView = (t: FakeThread) => ({ threadContext: null, pullRequestThreadContext: null, identities: null, isDeleted: false, ...t, comments: t.comments.map((c) => ({ ...c, author: identity(c.author) })) });
      if (rest === '/threads' && req.method === 'GET') return send(200, { value: list.map(threadView) });
      if (az.failPosts && /^\/threads/.test(rest) && req.method !== 'GET') return send(az.failPosts, { message: `TF: ${az.failPosts} refused` });
      if (rest === '/threads') {
        const data = JSON.parse((await body(req)) || '{}') as { comments: Array<{ content: string }>; status?: number | string; threadContext?: FakeThread['threadContext']; pullRequestThreadContext?: Record<string, unknown> };
        const refused = az.failThread?.(data);
        if (refused) return send(refused, { message: `TF: ${refused} refused` });
        const line = data.threadContext?.rightFileStart?.line;
        if (line !== undefined && az.refuseLines.has(line)) return send(400, { message: 'TF401181: The file position is not valid.' });
        az.posts.push({ pr: pr.id, kind: 'thread', body: data as Record<string, unknown> });
        const STATUS = ['unknown', 'active', 'fixed', 'wontFix', 'closed', 'byDesign', 'pending'];
        const t: FakeThread = { id: threadId++, status: typeof data.status === 'number' ? STATUS[data.status] : (data.status ?? 'active'), ...(data.threadContext ? { threadContext: data.threadContext } : {}), ...(data.pullRequestThreadContext ? { pullRequestThreadContext: data.pullRequestThreadContext } : {}), comments: [{ id: 1, parentCommentId: 0, author: me, content: data.comments[0]?.content ?? '', publishedDate: when(), commentType: 'text' }] };
        list.push(t);
        az.threads.set(pr.id, list);
        return send(200, threadView(t));
      }
      const tm = /^\/threads\/(\d+)(\/comments)?$/.exec(rest);
      const t = tm ? list.find((x) => x.id === Number(tm[1])) : undefined;
      if (tm && !t) return send(404, { message: 'no thread' });
      if (tm && tm[2] && req.method === 'POST') {
        const data = JSON.parse((await body(req)) || '{}') as { content: string; parentCommentId?: number };
        az.posts.push({ pr: pr.id, kind: 'comment', body: { thread: t!.id, ...data } });
        const c: FakeComment = { id: t!.comments.length + 1, parentCommentId: data.parentCommentId ?? 1, author: me, content: data.content, publishedDate: when(), commentType: 'text' };
        t!.comments.push(c);
        return send(200, { ...c, author: identity(c.author) });
      }
      if (tm && req.method === 'PATCH') {
        const data = JSON.parse((await body(req)) || '{}') as { status?: number | string };
        az.posts.push({ pr: pr.id, kind: 'update', body: { thread: t!.id, ...data } });
        t!.status = data.status === 2 || data.status === 'fixed' ? 'fixed' : String(data.status);
        return send(200, threadView(t!));
      }
      return send(404, { message: `no route ${rest}` });
    }
    // builds
    if (p === `/${project}/_apis/build/builds`) {
      az.onBuilds?.();
      let list = az.builds.filter(() => q.get('repositoryId') === az.repoId);
      if (q.get('branchName')) list = list.filter((b) => b.sourceBranch === q.get('branchName'));
      if (q.get('statusFilter') === 'completed') list = list.filter((b) => b.status === 'completed');
      return send(200, { value: list.sort((a, b) => b.id - a.id).map(buildView) });
    }
    const bm = new RegExp(`^/${project}/_apis/build/builds/(\\d+)/(timeline|logs/(\\d+))$`).exec(p);
    if (bm) {
      const b = az.builds.find((x) => x.id === Number(bm[1]));
      if (!b) return send(404, { message: 'no build' });
      if (bm[2] === 'timeline') return send(200, { records: timeline(b) });
      const text = logOf(b, Number(bm[3]));
      return text === undefined ? send(404, { message: 'no log' }) : res.writeHead(200, { 'content-type': 'text/plain' }).end(text);
    }
    return send(404, { message: `no route ${req.method} ${p}` });
  };

  /** git's report of a push (gitprotocol-pack, "Report Status"): the branch was not taken, and why */
  const refusal = async (req: IncomingMessage, res: ServerResponse, reason: string) => {
    const ref = /refs\/heads\/[^\0\s]+/.exec(await body(req))?.[0];
    const line = (s: string) => `${(Buffer.byteLength(s) + 4).toString(16).padStart(4, '0')}${s}`;
    res.writeHead(200, { 'content-type': 'application/x-git-receive-pack-result' }).end(`${line(`\x01${line('unpack ok\n')}${line(`ng ${ref} ${reason}\n`)}0000`)}0000`);
  };

  const gitBackend = (req: IncomingMessage, res: ServerResponse, rest: string) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const cgi = spawn('git', ['http-backend'], {
      env: { ...env, GIT_PROJECT_ROOT: root, GIT_HTTP_EXPORT_ALL: '1', REQUEST_METHOD: req.method ?? 'GET', PATH_INFO: `/${rest}`, QUERY_STRING: u.search.slice(1), CONTENT_TYPE: String(req.headers['content-type'] ?? ''), REMOTE_USER: 'kurultay', REMOTE_ADDR: '127.0.0.1', ...(req.headers['content-encoding'] ? { HTTP_CONTENT_ENCODING: String(req.headers['content-encoding']) } : {}) },
    });
    req.pipe(cgi.stdin);
    const chunks: Buffer[] = [];
    cgi.stdout.on('data', (c: Buffer) => chunks.push(c));
    cgi.on('close', () => {
      const all = Buffer.concat(chunks);
      const crlf = all.indexOf('\r\n\r\n');
      const sep = crlf >= 0 ? crlf : all.indexOf('\n\n');
      const head = all.subarray(0, sep).toString('utf8');
      let status = 200;
      const headers: Record<string, string> = {};
      for (const line of head.split(/\r?\n/)) {
        const i = line.indexOf(':');
        if (i < 0) continue;
        const k = line.slice(0, i).trim();
        const v = line.slice(i + 1).trim();
        if (k.toLowerCase() === 'status') status = Number(v.split(' ')[0]) || 200;
        else headers[k] = v;
      }
      res.writeHead(status, headers).end(all.subarray(sep + (crlf >= 0 ? 4 : 2)));
      // a push moved a branch: the pull requests of it follow
      fresh();
      for (const pr of az.prs) follow(pr);
    });
  };

  const server = createServer((req, res) => void handle(req, res));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  az.collection = `http://127.0.0.1:${(server.address() as AddressInfo).port}/Coll`;
  az.repoUrl = `${az.collection}/${project}/_git/${repo}`;
  return az;
}
