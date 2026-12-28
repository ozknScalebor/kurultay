import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/**
 * A GitLab for the review tests: the merge request API over HTTP (list, one, its project, its
 * discussions, new comments) and a real git repository behind it – a bare one the reviews clone
 * from, with every merge request's head under refs/merge-requests/<iid>/head as GitLab has it.
 */

export interface FakeMr {
  iid: number;
  title: string;
  description?: string;
  author: string;
  branch: string;
  target: string;
  sha: string;
  base: string;
  reviewers?: string[];
  assignees?: string[];
  draft?: boolean;
  /** its branch is in the fork (FakeGitLab.fork) */
  fork?: boolean;
  /** merged: not among the open ones, still answered by its number */
  merged?: boolean;
}

export interface FakeNote {
  id: number;
  body: string;
  author: string;
  at: string;
  system?: boolean;
  resolved?: boolean;
  position?: Record<string, unknown>;
}

export interface FakeGitLab {
  url: string;
  /** the bare repository the server "hosts" */
  bare: string;
  /** a clone to make commits in */
  work: string;
  projectId: number;
  mrs: FakeMr[];
  /** discussions per merge request iid */
  discussions: Map<number, Array<{ id: string; notes: FakeNote[] }>>;
  /** every POST the server took: line comments and notes */
  posts: Array<{ iid: number; kind: 'line' | 'note'; body: string; position?: Record<string, unknown> }>;
  /** the answers in threads */
  replies: Array<{ iid: number; discussion: string; body: string }>;
  /** a fork of the project: its number and its bare repository */
  fork?: { id: number; bare: string };
  /** requests by path, for "was the server asked" */
  hits: string[];
  /** requests that wait for their answer */
  pending: number;
  /** the token the server takes (anything else: 401) */
  token: string;
  /** open merge requests the list leaves out (the token does not see the project in it, it moved between two pages) */
  unlisted: Set<number>;
  /** the server has more open merge requests than are read: 21 pages, all but the first empty here */
  endless?: boolean;
  /** new_line numbers the server refuses a comment on (HTTP 400, as for a line that is not in the diff) */
  refuseLines: Set<number>;
  /** every POST is refused with this status while set */
  failPosts?: number;
  /** a request the server fails: the status to answer with (after the token was checked) */
  fail?: (method: string, path: string) => number | undefined;
  /** the server gives no diff_refs with a merge request (as an old one, or while it prepares them) */
  noDiffRefs?: boolean;
  /** the server has no /diffs for a merge request (a GitLab before 15.7): only the older /changes */
  noDiffs?: boolean;
  /** the versions of each merge request: the commits its change was between, each time its branch moved */
  versions: Map<number, Array<{ id: number; head: string; base: string }>>;
  /** the number of comments a merge request is given with stays at this one (gitlab.com's stays behind for a quarter of an hour and more) */
  countOf: Map<number, number>;
  /** answers are held while this is set (a slow server) */
  hold?: Promise<void>;
  git(args: string[], cwd?: string): string;
  /** write files on a branch (created from `from` when new), commit, push; returns the commit */
  commit(branch: string, files: Record<string, string | null>, message: string, from?: string): string;
  /** open a merge request of a branch (its head is published under refs/merge-requests) */
  open(mr: Omit<FakeMr, 'sha' | 'base' | 'target'> & { target?: string }): FakeMr;
  /** the branch of a merge request moved on: its head follows */
  sync(iid: number): FakeMr;
  /** a merge request is merged or closed: no longer among the open ones */
  shut(iid: number): void;
  /** a person's comment on a merge request */
  say(iid: number, author: string, body: string, position?: Record<string, unknown>, replies?: Array<[string, string]>): void;
  close(): Promise<void>;
}

const body = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let b = '';
    req.on('data', (c) => (b += c));
    req.on('end', () => resolve(b));
  });

/**
 * A list as GitLab gives it: 20 of it unless `per_page` says more, never more than 100, and in the head of the answer
 * where the rest is (docs.gitlab.com/api/rest, "Offset-based pagination").
 */
export function paged<T>(all: T[], q: URLSearchParams): [T[], Record<string, string>] {
  const per = Math.min(Number(q.get('per_page')) || 20, 100);
  const page = Number(q.get('page')) || 1;
  const pages = Math.max(1, Math.ceil(all.length / per));
  return [all.slice((page - 1) * per, page * per), { 'x-page': String(page), 'x-per-page': String(per), 'x-total': String(all.length), 'x-total-pages': String(pages), 'x-next-page': page < pages ? String(page + 1) : '' }];
}

/** The merge requests a list is asked for: without `state` the merged and closed ones too (docs.gitlab.com/api/merge_requests). */
export function askedFor<T extends { state: string; source_branch: string; target_branch: string }>(all: T[], q: URLSearchParams): T[] {
  const is = (name: string, v: string) => !q.get(name) || q.get(name) === 'all' || q.get(name) === v;
  return all.filter((m) => is('state', m.state) && is('source_branch', m.source_branch) && is('target_branch', m.target_branch));
}

/**
 * Whether GitLab has a line for a comment: a new line by its new number alone, one the change left as it is by both
 * numbers – any other place is refused (docs.gitlab.com/api/discussions, "Create a new thread in the merge request diff").
 */
function lineIn(diff: string, line: number, old: number | undefined): boolean {
  let moved = 0;
  let [was, now] = [0, 0];
  for (const l of diff.split('\n')) {
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(l);
    if (at) {
      [was, now] = [Number(at[1]), Number(at[2])];
      // (a hunk before which the asked line stands: it is one of the lines between)
      if (line < now) break;
      continue;
    }
    if (l[0] === '+') {
      if (now === line) return old === undefined;
      now++;
      moved--;
    } else if (l[0] === '-') {
      was++;
      moved++;
    } else if (l[0] === ' ') {
      if (now === line) return old === was;
      was++;
      now++;
    }
  }
  return old === line + moved;
}

export async function fakeGitLab(opts: { project?: string; projectId?: number; token?: string; me?: string; files?: Record<string, string> } = {}): Promise<FakeGitLab> {
  const project = opts.project ?? 'team/app';
  const root = mkdtempSync(join(tmpdir(), 'k-fake-gitlab-'));
  const bare = join(root, 'app.git');
  const work = join(root, 'work');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Dev', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: 'Dev', GIT_COMMITTER_EMAIL: 'dev@example.com', GIT_TERMINAL_PROMPT: '0' };
  const git = (args: string[], cwd = work): string => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  mkdirSync(bare, { recursive: true });
  git(['init', '-q', '--bare', '--initial-branch=main', '.'], bare);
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

  let noteId = 100;
  let discId = 1;
  const g: FakeGitLab = {
    url: '',
    bare,
    work,
    projectId: opts.projectId ?? 7,
    mrs: [],
    discussions: new Map(),
    versions: new Map(),
    posts: [],
    replies: [],
    hits: [],
    pending: 0,
    token: opts.token ?? 'glpat-test',
    unlisted: new Set(),
    countOf: new Map(),
    refuseLines: new Set(),
    git,
    commit(branch, files, message, from = 'main') {
      const exists = git(['branch', '--list', branch]) !== '';
      git(exists ? ['checkout', '-q', branch] : ['checkout', '-q', '-b', branch, from]);
      write(files);
      git(['add', '-A']);
      git(['commit', '-q', '-m', message]);
      git(['push', '-q', 'origin', branch]);
      const sha = git(['rev-parse', 'HEAD']);
      git(['checkout', '-q', 'main']);
      return sha;
    },
    open(mr) {
      const target = mr.target ?? 'main';
      const sha = git(['rev-parse', mr.branch]);
      const base = git(['merge-base', target, mr.branch]);
      git(['update-ref', `refs/merge-requests/${mr.iid}/head`, sha], bare);
      const full: FakeMr = { ...mr, target, sha, base };
      g.mrs.push(full);
      g.versions.set(mr.iid, [{ id: 1, head: sha, base }]);
      return full;
    },
    sync(iid) {
      const mr = g.mrs.find((m) => m.iid === iid)!;
      mr.sha = git(['rev-parse', mr.branch]);
      mr.base = git(['merge-base', mr.target, mr.branch]);
      git(['update-ref', `refs/merge-requests/${iid}/head`, mr.sha], bare);
      const vs = g.versions.get(iid) ?? [];
      if (vs.at(-1)?.head !== mr.sha) g.versions.set(iid, [...vs, { id: vs.length + 1, head: mr.sha, base: mr.base }]);
      return mr;
    },
    shut(iid) {
      const mr = g.mrs.find((m) => m.iid === iid);
      if (mr) mr.merged = true;
    },
    say(iid, author, text, position, replies = []) {
      const list = g.discussions.get(iid) ?? [];
      const at = () => new Date(Date.UTC(2026, 11, 1, 10, noteId % 60)).toISOString();
      list.push({ id: `d${discId++}`, notes: [{ id: noteId++, body: text, author, at: at(), ...(position ? { position } : {}) }, ...replies.map(([a, b]) => ({ id: noteId++, body: b, author: a, at: at() }))] });
      g.discussions.set(iid, list);
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };

  const user = (u: string) => ({ username: u, name: u[0]!.toUpperCase() + u.slice(1) });
  /** the change between two commits, file by file, as the server gives it: paths and the hunks */
  const fileDiffs = (base: string, head: string) =>
    execFileSync('git', ['diff', '--no-color', '--no-ext-diff', '-M', base, head], { cwd: bare, env, encoding: 'utf8' })
      .split(/^diff --git /m)
      .filter(Boolean)
      .map((part) => {
        const from = /^--- (?:a\/(.+)|\/dev\/null)$/m.exec(part)?.[1];
        const to = /^\+\+\+ (?:b\/(.+)|\/dev\/null)$/m.exec(part)?.[1];
        const names = /^a\/(.+?) b\/(.+)$/m.exec(part.split('\n')[0] ?? '');
        const at = part.indexOf('\n@@ ');
        return { old_path: from ?? to ?? names?.[1] ?? '', new_path: to ?? from ?? names?.[2] ?? '', diff: at < 0 ? '' : part.slice(at + 1) };
      });
  const view = (m: FakeMr) => ({
    iid: m.iid,
    project_id: g.projectId,
    source_project_id: m.fork ? g.fork!.id : g.projectId,
    state: m.merged ? 'merged' : 'opened',
    title: m.title,
    description: m.description ?? null,
    author: user(m.author),
    source_branch: m.branch,
    target_branch: m.target,
    web_url: `${g.url}/${project}/-/merge_requests/${m.iid}`,
    created_at: '2026-12-01T09:00:00Z',
    updated_at: '2026-12-01T10:00:00Z',
    sha: m.sha,
    draft: m.draft === true,
    user_notes_count: g.countOf.get(m.iid) ?? (g.discussions.get(m.iid) ?? []).reduce((n, d) => n + d.notes.filter((x) => !x.system).length, 0),
    reviewers: (m.reviewers ?? []).map(user),
    assignees: (m.assignees ?? []).map(user),
    labels: [],
    references: { full: `${project}!${m.iid}` },
    ...(g.noDiffRefs ? {} : { diff_refs: { base_sha: m.base, start_sha: m.base, head_sha: m.sha } }),
  });

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const path = url.pathname;
      g.hits.push(`${req.method} ${path}`);
      g.pending++;
      res.once('close', () => g.pending--);
      await g.hold;
      const q = url.searchParams;
      const send = (status: number, value: unknown, headers: Record<string, string> = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value));
      if (!path.startsWith('/api/v4/')) return send(404, { message: '404 Not Found' });
      if (req.headers['private-token'] !== g.token) return send(401, { message: '401 Unauthorized' });
      const p = path.slice('/api/v4'.length);
      const failed = g.fail?.(req.method ?? 'GET', p);
      if (failed) return send(failed, { message: `${failed} failed` });
      if (p === '/user') return send(200, { id: 5, ...user(opts.me ?? 'ozkan') });
      if (p === '/merge_requests') {
        // (without a scope it is those of the token's user; the commits its change is between come with one alone, not in the list)
        const mine = (x: FakeMr) => q.get('scope') === 'all' || (q.get('scope') === 'assigned_to_me' ? (x.assignees ?? []) : [x.author]).includes(opts.me ?? 'ozkan');
        const [rows, head] = paged(askedFor(g.mrs.filter((x) => mine(x) && !g.unlisted.has(x.iid)).map((x) => ({ ...view(x), diff_refs: undefined })), q), q);
        return send(200, rows, { ...head, ...(g.endless ? { 'x-total-pages': '21' } : {}) });
      }
      if (p === `/projects/${g.projectId}`) return send(200, { path_with_namespace: project, http_url_to_repo: bare, ssh_url_to_repo: bare });
      if (g.fork && p === `/projects/${g.fork.id}`) return send(200, { path_with_namespace: 'ali/app', http_url_to_repo: g.fork.bare, ssh_url_to_repo: g.fork.bare });
      const an = new RegExp(`^/projects/${g.projectId}/merge_requests/(\\d+)/discussions/([^/]+)/notes$`).exec(p);
      if (an && req.method === 'POST') {
        const d = (g.discussions.get(Number(an[1])) ?? []).find((x) => x.id === an[2]);
        if (!d) return send(404, { message: '404 Not found' });
        const said = (JSON.parse((await body(req)) || '{}') as { body?: string }).body ?? '';
        if (g.failPosts) return send(g.failPosts, { message: `${g.failPosts} refused` });
        g.replies.push({ iid: Number(an[1]), discussion: d.id, body: said });
        d.notes.push({ id: noteId++, body: said, author: opts.me ?? 'ozkan', at: new Date().toISOString() });
        return send(201, { id: noteId - 1 });
      }
      const dm = new RegExp(`^/projects/${g.projectId}/merge_requests/(\\d+)/(diffs|changes|versions)(?:/(\\d+))?$`).exec(p);
      if (dm) {
        const of = g.mrs.find((x) => x.iid === Number(dm[1]));
        if (!of) return send(404, { message: '404 Not found' });
        const vs = g.versions.get(of.iid) ?? [];
        if (dm[2] === 'diffs') return g.noDiffs ? send(404, { message: '404 Not Found' }) : send(200, ...paged(fileDiffs(of.base, of.sha), q));
        if (dm[2] === 'changes') return send(200, { ...view(of), changes: fileDiffs(of.base, of.sha) });
        if (!dm[3]) return send(200, ...paged(vs.map((v) => ({ id: v.id, head_commit_sha: v.head, base_commit_sha: v.base })).reverse(), q));
        const v = vs.find((x) => x.id === Number(dm[3]));
        return v ? send(200, { id: v.id, head_commit_sha: v.head, diffs: fileDiffs(v.base, v.head) }) : send(404, { message: '404 Not found' });
      }
      const m = new RegExp(`^/projects/${g.projectId}/merge_requests/(\\d+)(/discussions|/notes)?$`).exec(p);
      const mr = m ? g.mrs.find((x) => x.iid === Number(m[1])) : undefined;
      if (!m || !mr) return send(404, { message: '404 Not found' });
      if (!m[2]) return send(200, view(mr));
      if (req.method === 'GET') {
        const list = g.discussions.get(mr.iid) ?? [];
        return send(200, ...paged(list.map((d) => ({ id: d.id, individual_note: d.notes.length === 1 && !d.notes[0]!.position, notes: d.notes.map((n) => ({ id: n.id, body: n.body, author: user(n.author), created_at: n.at, system: n.system === true, resolvable: !!n.position, resolved: n.resolved === true, ...(n.position ? { position: n.position } : {}) })) })), q));
      }
      const data = JSON.parse((await body(req)) || '{}') as { body?: string; position?: Record<string, unknown> };
      if (g.failPosts) return send(g.failPosts, { message: `${g.failPosts} refused` });
      if (m[2] === '/discussions') {
        const at = data.position as { new_line?: number; old_line?: number; new_path?: string; base_sha?: string; head_sha?: string } | undefined;
        const file = at && fileDiffs(String(at.base_sha), String(at.head_sha)).find((f) => f.new_path === at.new_path);
        if (!at || !file || g.refuseLines.has(Number(at.new_line)) || !lineIn(file.diff, Number(at.new_line), at.old_line)) return send(400, { message: '400 Bad request - Note {:line_code=>["can\'t be blank", "must be a valid line code"]}' });
        g.posts.push({ iid: mr.iid, kind: 'line', body: data.body ?? '', position: data.position! });
        g.say(mr.iid, opts.me ?? 'ozkan', data.body ?? '', data.position);
        return send(201, { id: `d${discId - 1}` });
      }
      g.posts.push({ iid: mr.iid, kind: 'note', body: data.body ?? '' });
      g.say(mr.iid, opts.me ?? 'ozkan', data.body ?? '');
      return send(201, { id: noteId - 1 });
    })();
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  g.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return g;
}
