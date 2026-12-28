import type { GitLabConfig } from '../config.js';
import { projectOf } from './gitlab.js';
import { abortAfter, parallel } from '../util/async.js';
import { plural } from '../util/text.js';
import type { HostRepo } from './git-host.js';

/**
 * The merge requests of a GitLab server, for the review: the open ones (`open`), what
 * was said on one (its discussions, without the server's own notes) and new comments – on a
 * line of the change, or on the merge request as a whole. The token goes in a header only.
 */

export interface MrUser {
  username: string;
  name: string;
  /** Azure DevOps: the identity's id – the same person may have another user name in another answer (with the domain or without) */
  id?: string;
}

export interface MergeRequestInfo {
  /** `${projectId}!${iid}` */
  id: string;
  /** GitLab: the project's number; Azure DevOps: the repository's id */
  projectId: number | string;
  iid: number;
  /** group/project */
  project: string;
  title: string;
  description: string;
  author: MrUser;
  sourceBranch: string;
  targetBranch: string;
  webUrl: string;
  createdAt: string;
  /** (empty: the server does not say it – Azure DevOps) */
  updatedAt: string;
  /** head commit of the source branch */
  sha: string;
  draft: boolean;
  /** comments written by people (the server's own notes – "added 1 commit" – are not counted); Azure DevOps gives no number */
  userNotes?: number;
  reviewers: string[];
  /** … by the ids of their identities (Azure DevOps) */
  reviewerIds?: string[];
  assignees: string[];
  labels: string[];
  /** opened, merged, closed or locked */
  state?: string;
  /** the fork its branch is in (none: the branch is in the project itself) */
  sourceProjectId?: number | string;
}

export interface DiffRefs {
  base_sha: string;
  start_sha: string;
  head_sha: string;
}

export interface MrNote {
  id: number;
  author: MrUser;
  body: string;
  at: string;
}

export interface MrDiscussion {
  id: string;
  /** the comment that opened it, then its replies */
  notes: MrNote[];
  /** where in the change (a comment on a line); none: a comment on the merge request */
  path?: string;
  line?: number;
  oldLine?: number;
  /** a comment on several lines: the first of them (`line`: the last) */
  from?: number;
  /** the commit the comment was made on */
  sha?: string;
  /** the first comment on the server's page (its link) */
  url?: string;
  resolvable: boolean;
  resolved: boolean;
  /** it was closed with a word that says no to it ("Won't fix", "By design": Azure DevOps) */
  refused?: string;
}

/** One file of a merge request's change: its hunks as text. */
export interface MrFileDiff {
  path: string;
  oldPath: string;
  diff: string;
}

export class GitLabError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

interface RawUser {
  username?: string;
  name?: string;
}
interface RawMr {
  iid: number;
  project_id: number;
  source_project_id?: number | null;
  title?: string;
  description?: string | null;
  author?: RawUser;
  source_branch?: string;
  target_branch?: string;
  web_url?: string;
  created_at?: string;
  updated_at?: string;
  sha?: string;
  draft?: boolean;
  work_in_progress?: boolean;
  user_notes_count?: number;
  reviewers?: RawUser[];
  assignees?: RawUser[];
  labels?: Array<string | { name?: string }>;
  references?: { full?: string };
  diff_refs?: DiffRefs;
  state?: string;
}
interface RawNote {
  id: number;
  body?: string;
  author?: RawUser;
  created_at?: string;
  system?: boolean;
  resolvable?: boolean;
  resolved?: boolean;
  position?: { new_path?: string; old_path?: string; new_line?: number | null; old_line?: number | null; head_sha?: string; line_range?: { start?: { new_line?: number | null } } | null };
}

const user = (u?: RawUser): MrUser => ({ username: u?.username ?? '', name: u?.name ?? u?.username ?? '' });

/** group/project of a merge request: from its reference ("group/app!12"), else from its address (without the path GitLab itself runs under). */
function projectPath(m: RawMr, base: string): string {
  const full = m.references?.full;
  if (full?.includes('!')) return full.slice(0, full.lastIndexOf('!'));
  const url = m.web_url ?? '';
  const rest = url.toLowerCase().startsWith(`${base.toLowerCase()}/`) ? url.slice(base.length + 1) : url.replace(/^https?:\/\/[^/]+\//, '');
  const u = /^(.+?)\/-\/merge_requests\/\d+/.exec(rest);
  return u?.[1] ?? `project ${m.project_id}`;
}

function info(m: RawMr, base: string): MergeRequestInfo {
  return {
    id: `${m.project_id}!${m.iid}`,
    projectId: m.project_id,
    iid: m.iid,
    project: projectPath(m, base),
    title: m.title ?? '',
    description: m.description ?? '',
    author: user(m.author),
    sourceBranch: m.source_branch ?? '',
    targetBranch: m.target_branch ?? '',
    webUrl: m.web_url ?? '',
    createdAt: m.created_at ?? '',
    updatedAt: m.updated_at ?? '',
    sha: m.sha ?? '',
    draft: m.draft === true || m.work_in_progress === true,
    userNotes: m.user_notes_count ?? 0,
    reviewers: (m.reviewers ?? []).map((u) => u.username ?? '').filter(Boolean),
    assignees: (m.assignees ?? []).map((u) => u.username ?? '').filter(Boolean),
    labels: (m.labels ?? []).map((l) => (typeof l === 'string' ? l : (l.name ?? ''))).filter(Boolean),
    ...(m.state ? { state: m.state } : {}),
    ...(m.source_project_id && m.source_project_id !== m.project_id ? { sourceProjectId: m.source_project_id } : {}),
  };
}

/** The GitLab address of a configuration: gitlab.url, else the server of gitlab.repo. */
/**
 * A read whose connection broke before an answer came ("fetch failed": the server – or a proxy –
 * closed a kept-alive connection just as it was used again) is asked once more; a write is not
 * (it may have been done), and a stop or a time-out is not a broken connection.
 */
export async function readAgain(method: string | undefined, signal: AbortSignal, ask: () => Promise<Response>): Promise<Response> {
  try {
    return await ask();
  } catch (e) {
    if ((method ?? 'GET') !== 'GET' || signal.aborted || !(e instanceof TypeError)) throw e;
    return ask();
  }
}

export function gitlabBase(cfg: GitLabConfig): string | undefined {
  if (cfg.url?.trim()) return cfg.url.trim().replace(/\/+$/, '');
  if (!cfg.repo?.trim()) return undefined;
  try {
    return projectOf(cfg.repo.trim()).base;
  } catch {
    return undefined;
  }
}

/** A project in an API path: its number, or its group/project path (encoded). */
const pid = (project: number | string) => (typeof project === 'number' ? String(project) : encodeURIComponent(project));

/** how many pages of a list are read at the same time */
const PARALLEL_PAGES = 4;

/** the last changed merge requests first */
const NEWEST = 'order_by=updated_at&sort=desc';
/** the projects whose merge requests are read one by one: at most this many pages of 100, the last used ones first */
const PROJECT_PAGES = 2;
/** … so many at a time */
const PARALLEL_PROJECTS = 6;
/** … and so many of them may be left out because the server has an error there */
const MAY_FAIL = 3;

/**
 * The open requests of each of many projects. A server error at one of them does not take the list away: that one is
 * asked once more, then left out (with some more of them the server is in trouble: half a list is not given for the
 * whole). What it gives back: how many could not be read, and why.
 */
export async function ofEach<T>(projects: T[], read: (project: T) => Promise<void>): Promise<string | undefined> {
  let lost = 0;
  let why = '';
  await parallel(projects, PARALLEL_PROJECTS, async (p) => {
    try {
      await read(p).catch((e: unknown) => {
        if (e instanceof GitLabError && (e.status === 408 || (e.status ?? 0) >= 500)) return read(p);
        throw e;
      });
    } catch (e) {
      // not for this user (a guest), or gone since: nothing is missing
      if (e instanceof GitLabError && (e.status === 403 || e.status === 404)) return;
      // (no answer at all would be waited for at each of them)
      if (!(e instanceof GitLabError) || e.status === 401 || ++lost > Math.min(MAY_FAIL, projects.length - 1)) throw e;
      why = e.message;
    }
  });
  return lost ? `${plural(lost, 'project')} could not be read – ${why}` : undefined;
}

/** gitlab.com: "every merge request the token can see" is those of the whole world there – GitLab gives the list up (HTTP 408) */
const isWorld = (base: string): boolean => {
  try {
    return new URL(base).hostname.toLowerCase() === 'gitlab.com';
  } catch {
    return false;
  }
};

/** what a server says of an error, without the JSON around it ({"message":{"error":"Request timed out"}}) */
export const said = (text: string): string => {
  try {
    const j = JSON.parse(text) as { message?: unknown; error?: unknown };
    const m = (typeof j.message === 'object' && j.message ? (j.message as { error?: unknown }).error : j.message) ?? j.error;
    return typeof m === 'string' ? m : text;
  } catch {
    return text;
  }
};

export class GitLabMrs {
  private readonly api: string;
  private readonly base: string;

  constructor(
    private readonly cfg: GitLabConfig,
    private readonly doFetch: typeof fetch = fetch,
    private readonly timeoutMs = 60_000,
  ) {
    const base = gitlabBase(cfg);
    if (!base) throw new GitLabError('GitLab is not set up: its address is missing – enter the GitLab address in Settings › Git › GitLab');
    // the merge requests are read through GitLab's API: a user name and password (git over HTTPS) do not open it
    if (!cfg.token) throw new GitLabError(`GitLab is not set up: the address is known (${base}) but the access token is missing – the merge requests are read through GitLab's API, which takes a personal access token with the scope api${cfg.username || cfg.password ? ' (the user name and password are for git only)' : ''}. Enter it in Settings › Git › GitLab`);
    this.base = base;
    this.api = `${base}/api/v4`;
  }

  private async request(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal } = {}): Promise<Response> {
    const signal = abortAfter(init.signal, this.timeoutMs);
    const r = await readAgain(init.method, signal, () => this.doFetch(`${this.api}${path}`, {
      method: init.method ?? 'GET',
      headers: { 'private-token': this.cfg.token ?? '', accept: 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal,
    }));
    if (!r.ok) {
      const text = said(await r.text().catch(() => '')).slice(0, 300);
      const what = path.split('?')[0];
      if (r.status === 401) throw new GitLabError('GitLab did not accept the token (HTTP 401) – Settings › Git › GitLab', 401);
      if (r.status === 403) throw new GitLabError(`GitLab: the token may not do this (HTTP 403 for ${what}) – it needs the scope api`, 403);
      throw new GitLabError(`GitLab: HTTP ${r.status} for ${what}${text ? ` – ${text}` : ''}`, r.status);
    }
    return r;
  }

  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return (await (await this.request(path, { signal })).json()) as T;
  }

  /**
   * Every page of a list, up to `maxPages`. When the server says how many pages there are, the
   * rest are read a few at a time (a company's GitLab may have hundreds of open merge requests:
   * one page after another took seconds); otherwise each page names the next one.
   */
  private async pages<T>(path: string, signal?: AbortSignal, maxPages = 20): Promise<{ items: T[]; more: boolean }> {
    const url = (page: string | number) => `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`;
    const read = async (page: string | number): Promise<{ list: T[]; r: Response }> => {
      const r = await this.request(url(page), { signal });
      const list = (await r.json()) as T[];
      return { list: Array.isArray(list) ? list : [], r };
    };
    const first = await read(1);
    const items: T[] = [...first.list];
    const total = Number(first.r.headers.get('x-total-pages')?.trim());
    if (Number.isInteger(total) && total > 0) {
      const last = Math.min(total, maxPages);
      for (let from = 2; from <= last; from += PARALLEL_PAGES) {
        const batch = await Promise.all(Array.from({ length: Math.min(PARALLEL_PAGES, last - from + 1) }, (_, i) => read(from + i)));
        for (const b of batch) items.push(...b.list);
      }
      return { items, more: total > maxPages };
    }
    let next = first.r.headers.get('x-next-page')?.trim();
    for (let n = 1; next && n < maxPages; n++) {
      const b = await read(next);
      items.push(...b.list);
      next = b.r.headers.get('x-next-page')?.trim();
    }
    return { items, more: !!next };
  }

  /** The projects the token's user is a member of, the newest work first. */
  async repos(search?: string, signal?: AbortSignal): Promise<HostRepo[]> {
    const q = `/projects?membership=true&simple=true&archived=false&order_by=last_activity_at${search?.trim() ? `&search=${encodeURIComponent(search.trim())}` : ''}`;
    const { items } = await this.pages<{ path_with_namespace?: string; http_url_to_repo?: string; default_branch?: string | null }>(q, signal, 5);
    return items.filter((p) => p.path_with_namespace && p.http_url_to_repo).map((p) => ({ path: p.path_with_namespace!, url: p.http_url_to_repo!, ...(p.default_branch ? { defaultBranch: p.default_branch } : {}) }));
  }

  /** Who the token belongs to (for "mine" and "for me to review"). */
  async me(signal?: AbortSignal): Promise<MrUser> {
    return user(await this.get<RawUser>('/user', signal));
  }

  /**
   * The open merge requests for Review, the last changed first: all the token can see – on gitlab.com, where that is
   * every public project there is, those of the user's projects and those that are the user's. `more`: there are more
   * than were read; `missing`: projects that could not be read, and why.
   */
  async open(signal?: AbortSignal): Promise<{ items: MergeRequestInfo[]; more: boolean; missing?: string }> {
    if (isWorld(this.base)) return this.openOfMine(signal);
    const r = await this.pages<RawMr>(`/merge_requests?state=opened&scope=all&${NEWEST}`, signal);
    return { items: r.items.map((m) => info(m, this.base)), more: r.more };
  }

  /** The open merge requests of the projects the user is a member of, and – of any project – those the user opened or is to look at. */
  private async openOfMine(signal?: AbortSignal): Promise<{ items: MergeRequestInfo[]; more: boolean; missing?: string }> {
    const [projects, me] = await Promise.all([
      this.pages<{ id: number }>('/projects?membership=true&simple=true&archived=false&with_merge_requests_enabled=true&order_by=last_activity_at', signal, PROJECT_PAGES),
      this.me(signal),
    ]);
    let more = projects.more;
    const found = new Map<string, MergeRequestInfo>();
    const read = async (path: string): Promise<void> => {
      const r = await this.pages<RawMr>(`${path}&${NEWEST}`, signal);
      more ||= r.more;
      for (const m of r.items) found.set(`${m.project_id}!${m.iid}`, info(m, this.base));
    };
    const mine = ['scope=created_by_me', 'scope=assigned_to_me', ...(me.username ? [`scope=all&reviewer_username=${encodeURIComponent(me.username)}`] : [])];
    await Promise.all(mine.map((q) => read(`/merge_requests?state=opened&${q}`)));
    const missing = await ofEach(projects.items, (p) => read(`/projects/${p.id}/merge_requests?state=opened`));
    return { items: [...found.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), more: more || !!missing, ...(missing ? { missing } : {}) };
  }

  /** One merge request with the commits its diff is between. */
  async detail(projectId: number | string, iid: number, signal?: AbortSignal): Promise<MergeRequestInfo & { diffRefs?: DiffRefs }> {
    const m = await this.get<RawMr>(`/projects/${pid(projectId)}/merge_requests/${iid}`, signal);
    return { ...info(m, this.base), ...(m.diff_refs?.head_sha ? { diffRefs: m.diff_refs } : {}) };
  }

  /**
   * The change of a merge request file by file, as the server shows it (each file's hunks) – for
   * showing the lines a comment stands on, without a clone. `headSha`: the change as it was at
   * that commit (an earlier version of the merge request); nothing when the server no longer has it.
   */
  async diffs(projectId: number | string, iid: number, headSha?: string, signal?: AbortSignal): Promise<MrFileDiff[]> {
    type Raw = { old_path?: string; new_path?: string; diff?: string };
    const files = (list: Raw[] | undefined): MrFileDiff[] => (list ?? []).map((d) => ({ path: d.new_path ?? d.old_path ?? '', oldPath: d.old_path ?? d.new_path ?? '', diff: d.diff ?? '' }));
    const mr = `/projects/${pid(projectId)}/merge_requests/${iid}`;
    if (headSha) {
      const versions = await this.pages<{ id: number; head_commit_sha?: string }>(`${mr}/versions`, signal);
      const v = versions.items.find((x) => x.head_commit_sha === headSha);
      return v ? files((await this.get<{ diffs?: Raw[] }>(`${mr}/versions/${v.id}`, signal)).diffs) : [];
    }
    try {
      return files((await this.pages<Raw>(`${mr}/diffs`, signal)).items);
    } catch (e) {
      // a GitLab before 15.7 has no /diffs: the older /changes gives the same files
      if (!(e instanceof GitLabError) || e.status !== 404) throw e;
      return files((await this.get<{ changes?: Raw[] }>(`${mr}/changes`, signal)).changes);
    }
  }

  /** Where a project is cloned from. */
  async project(projectId: number | string, signal?: AbortSignal): Promise<{ path: string; httpUrl: string; sshUrl: string }> {
    const p = await this.get<{ path_with_namespace?: string; http_url_to_repo?: string; ssh_url_to_repo?: string }>(`/projects/${pid(projectId)}`, signal);
    return { path: p.path_with_namespace ?? '', httpUrl: p.http_url_to_repo ?? '', sshUrl: p.ssh_url_to_repo ?? '' };
  }

  /** What people said on a merge request: each discussion with its replies, in the order they were opened. */
  async discussions(projectId: number | string, iid: number, signal?: AbortSignal): Promise<MrDiscussion[]> {
    const r = await this.pages<{ id: string; notes?: RawNote[] }>(`/projects/${pid(projectId)}/merge_requests/${iid}/discussions`, signal);
    const out: MrDiscussion[] = [];
    for (const d of r.items) {
      const notes = (d.notes ?? []).filter((n) => !n.system);
      const first = notes[0];
      if (!first) continue;
      const pos = first.position;
      out.push({
        id: d.id,
        notes: notes.map((n) => ({ id: n.id, author: user(n.author), body: n.body ?? '', at: n.created_at ?? '' })),
        ...(pos?.new_path || pos?.old_path ? { path: pos.new_path ?? pos.old_path } : {}),
        ...(typeof pos?.new_line === 'number' ? { line: pos.new_line } : {}),
        ...(typeof pos?.old_line === 'number' ? { oldLine: pos.old_line } : {}),
        ...(typeof pos?.new_line === 'number' && typeof pos.line_range?.start?.new_line === 'number' && pos.line_range.start.new_line < pos.new_line ? { from: pos.line_range.start.new_line } : {}),
        ...(pos?.head_sha ? { sha: pos.head_sha } : {}),
        resolvable: notes.some((n) => n.resolvable === true),
        resolved: notes.some((n) => n.resolvable === true) && notes.filter((n) => n.resolvable === true).every((n) => n.resolved === true),
      });
    }
    return out;
  }

  /** A comment on a line of the change. `oldLine` beside `line` for a line the change did not touch (a context line). */
  async commentOnLine(projectId: number | string, iid: number, c: { body: string; refs: DiffRefs; path: string; oldPath: string; line: number; oldLine?: number }, signal?: AbortSignal): Promise<{ id: string }> {
    const position = { position_type: 'text', base_sha: c.refs.base_sha, start_sha: c.refs.start_sha, head_sha: c.refs.head_sha, new_path: c.path, old_path: c.oldPath, new_line: c.line, ...(c.oldLine !== undefined ? { old_line: c.oldLine } : {}) };
    const r = await this.request(`/projects/${pid(projectId)}/merge_requests/${iid}/discussions`, { method: 'POST', body: { body: c.body, position }, signal });
    return { id: String(((await r.json()) as { id?: string }).id ?? '') };
  }

  /** A comment on the merge request as a whole. */
  async comment(projectId: number | string, iid: number, body: string, signal?: AbortSignal): Promise<{ id: string }> {
    const r = await this.request(`/projects/${pid(projectId)}/merge_requests/${iid}/notes`, { method: 'POST', body: { body }, signal });
    return { id: String(((await r.json()) as { id?: number }).id ?? '') };
  }

  /** A reply in a discussion (a thread, or a single comment it turns into one). */
  async reply(projectId: number | string, iid: number, discussionId: string, body: string, signal?: AbortSignal): Promise<{ id: number }> {
    const r = await this.request(`/projects/${pid(projectId)}/merge_requests/${iid}/discussions/${encodeURIComponent(discussionId)}/notes`, { method: 'POST', body: { body }, signal });
    return { id: Number(((await r.json()) as { id?: number }).id ?? 0) };
  }

  /** The ref the head of a merge request is fetched by. */
  headRef(iid: number): string {
    return `refs/merge-requests/${iid}/head`;
  }

  /** Marks a discussion resolved. */
  async resolve(projectId: number | string, iid: number, discussionId: string, signal?: AbortSignal): Promise<void> {
    await this.request(`/projects/${pid(projectId)}/merge_requests/${iid}/discussions/${encodeURIComponent(discussionId)}?resolved=true`, { method: 'PUT', signal });
  }
}
