import type { GitLabConfig } from '../config.js';
import { unifiedDiff } from '../util/diff.js';
import { abortAfter, parallel } from '../util/async.js';
import { azureWeb, remoteHost } from '../util/git-remote.js';
import { brokeOff, readAgain, whole } from '../util/read-again.js';
import { CiUnavailable, type FailedJob, type Pipeline } from './gitlab-ci.js';
import { addressOf, GitError, inTrouble, type GitRepo, type MergeRequest, type RequestToOpen } from './gitlab.js';
import { GitLabError, ofEach, said, type DiffRefs, type MergeRequestInfo, type MrDiscussion, type MrFileDiff, type MrNote, type MrUser } from './gitlab-mr.js';
import type { HostRepo } from './git-host.js';

/**
 * Azure DevOps Server (2022 and later, REST api-version 7.0) – and Azure DevOps Services – for the
 * same work as GitLab: the pull requests of a collection for the review (what was said on one, a
 * comment on a line or on the whole), opening the pull request of a Jira issue's branch, its
 * threads followed and answered, and its build (an Azure Pipelines run) followed. Everything is
 * given in the shapes the GitLab clients give, so the review and the Jira work need no second path.
 *
 * The token is a personal access token, sent as Basic with an empty user name; it never goes in a
 * URL. A pull request is `${repositoryId}!${pullRequestId}`; its "project" is Project/Repository.
 */

export const AZURE_API = '7.0';
/**
 * Who the token is: connectionData is a preview resource – the server refuses a released version for it ("The
 * requested version \"7.0\" of the resource is under preview. The -preview flag must be supplied …", HTTP 400)
 */
export const CONNECTION_DATA = `/_apis/connectionData?api-version=${AZURE_API}-preview`;

export class AzureError extends GitLabError {}

/** A repository's place: the collection (https://server/tfs/DefaultCollection, https://dev.azure.com/org), its project and its name. */
export interface AzureRepoRef {
  collection: string;
  project: string;
  repo: string;
}

const strip = (s: string) => s.replace(/\/+$/, '');
const dec = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * Where a repository address points: …/{collection}/{project}/_git/{repo}, by HTTPS or as ssh://host:22/…, and the ways the
 * services have besides (azureWeb). `collection` (the address set in the settings) settles where the collection ends; a
 * repository named as its project may leave the project out (…/{collection}/_git/{repo}). An address in another collection
 * is refused: its projects may have the same names.
 */
export function azureRepoOf(repoUrl: string, collection?: string): AzureRepoRef {
  const url = azureWeb(repoUrl);
  let origin: string;
  let path: string;
  if (/^https?:\/\//i.test(url)) {
    const u = new URL(url);
    origin = `${u.protocol}//${u.host}`;
    path = u.pathname;
  } else {
    const ssh = /^(?:ssh:\/\/)?(?:[^@/]+@)?([^:/]+)(?::\d+)?[:/](.+)$/.exec(url);
    if (!ssh) throw new AzureError(`not an Azure DevOps repository address: ${url}`);
    origin = `https://${ssh[1]}`;
    path = `/${ssh[2]}`;
  }
  const segs = path.split('/').filter(Boolean);
  const at = segs.findIndex((s) => s.toLowerCase() === '_git');
  if (at < 0 || at + 1 >= segs.length) throw new AzureError(`not an Azure DevOps repository address (no /_git/ in it): ${url}`);
  const repo = dec(segs[at + 1].replace(/\.git$/i, ''));
  const before = segs.slice(0, at);
  if (!collection) {
    if (!before.length) throw new AzureError(`the collection of ${url} is not known – enter the collection address (e.g. https://server/tfs/DefaultCollection)`);
    const n = remoteHost(url) === 'dev.azure.com' ? 1 : before.length - 1;
    return { collection: strip(`${origin}/${before.slice(0, n).join('/')}`), project: before[n] ? dec(before[n]) : repo, repo };
  }
  const c = azureWeb(collection);
  const own = new URL(c).pathname.split('/').filter(Boolean);
  const is = (a?: string, b?: string) => dec(a ?? '').toLowerCase() === dec(b ?? '').toLowerCase();
  // (another host is the server's public address: what stands before the collection's name may be another there, too)
  const end = remoteHost(url) === remoteHost(c) ? (own.every((s, i) => is(s, before[i])) ? own.length : 0) : before.findIndex((s) => is(s, own.at(-1))) + 1;
  if (!end) throw new AzureError(`${addressOf(url)} is not in ${strip(collection)}, the collection of Settings › Git › Azure DevOps`);
  return { collection: strip(collection), project: before[end] ? dec(before[end]) : repo, repo };
}

/** The collection address of a configuration: azure.url, else the one of azure.repo. */
export function azureBase(cfg: GitLabConfig): string | undefined {
  if (cfg.url?.trim()) return strip(cfg.url.trim());
  if (!cfg.repo?.trim()) return undefined;
  try {
    return azureRepoOf(cfg.repo.trim()).collection;
  } catch {
    return undefined;
  }
}

/** the web address of a pull request */
export const prWebUrl = (collection: string, project: string, repo: string, id: number) => `${collection}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}/pullrequest/${id}`;

const auth = (token: string) => `Basic ${Buffer.from(`:${token}`).toString('base64')}`;
const ref = (branch: string) => (branch.startsWith('refs/') ? branch : `refs/heads/${branch}`);
const unref = (r?: string) => (r ?? '').replace(/^refs\/heads\//, '');
const withVersion = (path: string) => (/[?&]api-version=/.test(path) ? path : `${path}${path.includes('?') ? '&' : '?'}api-version=${AZURE_API}`);

/** a note's id unique within a pull request (a comment's id counts within its thread only) */
const noteId = (thread: number, comment: number) => thread * 1000 + comment;

interface RawIdentity {
  displayName?: string;
  uniqueName?: string;
  id?: string;
}
interface RawPr {
  pullRequestId: number;
  repository?: { id?: string; name?: string; project?: { name?: string } };
  title?: string;
  description?: string;
  createdBy?: RawIdentity;
  creationDate?: string;
  sourceRefName?: string;
  targetRefName?: string;
  lastMergeSourceCommit?: { commitId?: string };
  lastMergeTargetCommit?: { commitId?: string };
  forkSource?: { repository?: { id?: string } };
  isDraft?: boolean;
  status?: string;
  reviewers?: RawIdentity[];
  labels?: Array<{ name?: string }>;
}
interface RawComment {
  id: number;
  parentCommentId?: number;
  author?: RawIdentity;
  content?: string;
  publishedDate?: string;
  commentType?: string | number;
  isDeleted?: boolean;
}
interface RawThread {
  id: number;
  status?: string | number;
  isDeleted?: boolean;
  comments?: RawComment[];
  /** (a span: from a character of a line to one of the same or another line, both counted from 1) */
  threadContext?: { filePath?: string } & Partial<Record<'rightFileStart' | 'rightFileEnd' | 'leftFileStart' | 'leftFileEnd', { line?: number; offset?: number } | null>> | null;
  /** the iteration a comment on a line was made on (secondComparingIteration: the head it saw) */
  pullRequestThreadContext?: { iterationContext?: { firstComparingIteration?: number; secondComparingIteration?: number } } | null;
  /** who the thread speaks of */
  identities?: Record<string, RawIdentity> | null;
}

const user = (u?: RawIdentity): MrUser => ({ username: u?.uniqueName ?? '', name: u?.displayName ?? u?.uniqueName ?? '', ...(u?.id ? { id: u.id } : {}) });
const STATES: Record<string, string> = { active: 'opened', completed: 'merged', abandoned: 'closed' };
const DONE = new Set(['fixed', 'closed', 'wontfix', 'bydesign', '2', '3', '4', '5']);
/** … those that say no to the comment, as the server's page calls them */
const REFUSED: Record<string, string> = { wontfix: 'Won\'t fix', 3: 'Won\'t fix', bydesign: 'By design', 5: 'By design' };
const statusOf = (s: RawThread['status']) => (s === undefined || s === null ? '' : String(s).toLowerCase());
const isText = (c: RawComment) => !c.isDeleted && String(c.commentType ?? 'text').toLowerCase() !== 'system' && String(c.commentType) !== '3' && !!c.content?.trim();
/** what people wrote in a thread (`names`: of the people it may mention – the server has their ids in the text) */
const notesOf = (t: RawThread, names: Map<string, string>): MrNote[] => (t.comments ?? []).filter(isText).sort((a, b) => a.id - b.id).map((n) => ({
  id: noteId(t.id, n.id),
  author: user(n.author),
  body: (n.content ?? '').replace(/@<([0-9a-f-]{36})>/gi, (all, id: string) => (names.has(id.toLowerCase()) ? `@${names.get(id.toLowerCase())}` : all)),
  at: n.publishedDate ?? '',
}));
/** the last line of a span (one that ends before the first character of a line ends on the line before) */
const lastLine = (from?: { line?: number } | null, to?: { line?: number; offset?: number } | null): number | undefined =>
  typeof from?.line !== 'number' ? undefined : typeof to?.line === 'number' && to.line > from.line ? to.line - Number(to.offset === 1) : from.line;

export class AzureDevOps {
  readonly collection: string;
  private readonly repoInfo = new Map<string, Promise<{ name: string; project: string; remoteUrl: string; sshUrl: string }>>();

  constructor(
    private readonly cfg: GitLabConfig,
    private readonly doFetch: typeof fetch = fetch,
    private readonly timeoutMs = 60_000,
  ) {
    const base = azureBase(cfg);
    if (!base) throw new AzureError('Azure DevOps is not set up: its collection address is missing – enter it in Settings › Git › Azure DevOps');
    if (!cfg.token) throw new AzureError(`Azure DevOps is not set up: the address is known (${base}) but the access token is missing – the pull requests are read through its API, which takes a personal access token (Code: read & write). Enter it in Settings › Git › Azure DevOps`);
    this.collection = base;
  }

  async request(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal; accept?: string } = {}): Promise<Response> {
    const signal = abortAfter(init.signal, this.timeoutMs);
    const url = withVersion(/^https?:\/\//i.test(path) ? path : `${this.collection}${path}`);
    const r = await readAgain(init.method, signal, () => whole(this.doFetch(url, {
      method: init.method ?? 'GET',
      headers: { authorization: auth(this.cfg.token ?? ''), accept: init.accept ?? 'application/json', ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal,
    })));
    const what = path.split('?')[0];
    // a sign-in page instead of the answer (203, or 200 at the end of a redirect): the token was not taken
    if (r.status === 401 || (r.ok && /text\/html/i.test(r.headers.get('content-type') ?? ''))) throw new AzureError('Azure DevOps did not accept the token (HTTP 401) – Settings › Git › Azure DevOps', 401);
    if (!r.ok) {
      const text = said(await r.text().catch(() => '')).slice(0, 300);
      if (r.status === 403) throw new AzureError(`Azure DevOps: the token may not do this (HTTP 403 for ${what}) – it needs Code (read & write)${text ? ` – ${text}` : ''}`, 403);
      throw new AzureError(`Azure DevOps: HTTP ${r.status} for ${what}${text ? ` – ${text}` : ''}`, r.status);
    }
    return r;
  }

  private async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    return (await (await this.request(path, { signal })).json()) as T;
  }

  private readonly ids = new Map<string, Promise<string>>();

  /** A repository as the API wants it: its id; "Project/Repository" (how the Jira work knows it) is looked up once. */
  async rid(projectId: number | string, signal?: AbortSignal): Promise<string> {
    const s = String(projectId);
    const slash = s.indexOf('/');
    if (slash < 0) return s;
    let p = this.ids.get(s);
    if (!p) {
      p = this.repoId({ collection: this.collection, project: s.slice(0, slash), repo: s.slice(slash + 1) }, signal);
      this.ids.set(s, p);
      p.catch(() => this.ids.delete(s));
    }
    return p;
  }

  /** a repository by its id: its name, project and where it is cloned from (read once) */
  repository(repoId: string, signal?: AbortSignal): Promise<{ name: string; project: string; remoteUrl: string; sshUrl: string }> {
    let p = this.repoInfo.get(repoId);
    if (!p) {
      p = this.get<{ name?: string; project?: { name?: string }; remoteUrl?: string; sshUrl?: string }>(`/_apis/git/repositories/${encodeURIComponent(repoId)}`, signal).then((r) => ({ name: r.name ?? '', project: r.project?.name ?? '', remoteUrl: r.remoteUrl ?? '', sshUrl: r.sshUrl ?? '' }));
      this.repoInfo.set(repoId, p);
      p.catch(() => this.repoInfo.delete(repoId));
    }
    return p;
  }

  private info(p: RawPr): MergeRequestInfo {
    const repoId = p.repository?.id ?? '';
    const project = p.repository?.project?.name ?? '';
    const repo = p.repository?.name ?? '';
    return {
      id: `${repoId}!${p.pullRequestId}`,
      projectId: repoId,
      iid: p.pullRequestId,
      project: `${project}/${repo}`,
      title: p.title ?? '',
      description: p.description ?? '',
      author: user(p.createdBy),
      sourceBranch: unref(p.sourceRefName),
      targetBranch: unref(p.targetRefName),
      webUrl: prWebUrl(this.collection, project, repo, p.pullRequestId),
      createdAt: p.creationDate ?? '',
      updatedAt: '',
      sha: p.lastMergeSourceCommit?.commitId ?? '',
      draft: p.isDraft === true,
      reviewers: (p.reviewers ?? []).map((u) => u.uniqueName ?? '').filter(Boolean),
      reviewerIds: (p.reviewers ?? []).map((u) => u.id ?? '').filter(Boolean),
      assignees: [],
      labels: (p.labels ?? []).map((l) => l.name ?? '').filter(Boolean),
      ...(p.status ? { state: STATES[p.status] ?? p.status } : {}),
      ...(p.forkSource?.repository?.id && p.forkSource.repository.id !== repoId ? { sourceProjectId: p.forkSource.repository.id } : {}),
    };
  }

  /** The repositories of every project of the collection (a word of the project or repository to look for). */
  async repos(search?: string, signal?: AbortSignal): Promise<HostRepo[]> {
    const list = (await this.get<{ value?: Array<{ name?: string; project?: { name?: string }; remoteUrl?: string; defaultBranch?: string; isDisabled?: boolean }> }>('/_apis/git/repositories', signal)).value ?? [];
    const word = search?.trim().toLowerCase();
    return list
      .filter((r) => r.name && r.remoteUrl && !r.isDisabled)
      .map((r) => ({ path: `${r.project?.name ?? ''}/${r.name}`, url: this.reachable(r.remoteUrl!, r.project?.name, r.name), ...(r.defaultBranch ? { defaultBranch: unref(r.defaultBranch) } : {}) }))
      .filter((r) => !word || r.path.toLowerCase().includes(word))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Who the token belongs to (for "mine" and "for me to review"). */
  async me(signal?: AbortSignal): Promise<MrUser> {
    const c = await this.get<{ authenticatedUser?: { id?: string; providerDisplayName?: string; properties?: { Account?: { $value?: string } } } }>(CONNECTION_DATA, signal);
    const name = c.authenticatedUser?.properties?.Account?.$value ?? '';
    return { username: name, name: c.authenticatedUser?.providerDisplayName ?? name, ...(c.authenticatedUser?.id ? { id: c.authenticatedUser.id } : {}) };
  }

  /** The active pull requests of every project of the collection, the newest first. */
  async open(signal?: AbortSignal): Promise<{ items: MergeRequestInfo[]; more: boolean; missing?: string }> {
    const projects: Array<{ name?: string }> = [];
    for (let next: string | null | undefined = ''; next !== undefined && next !== null; ) {
      const r = await this.request(`/_apis/projects?$top=500&stateFilter=wellFormed${next ? `&continuationToken=${encodeURIComponent(next)}` : ''}`, { signal });
      projects.push(...(((await r.json()) as { value?: typeof projects }).value ?? []));
      const token = r.headers.get('x-ms-continuationtoken');
      next = token === next ? undefined : token;
    }
    const prs: RawPr[] = [];
    let more = false;
    const missing = await ofEach(projects.filter((p) => p.name), async (p) => {
      const list = (await this.get<{ value?: RawPr[] }>(`/${encodeURIComponent(p.name!)}/_apis/git/pullrequests?searchCriteria.status=active&$top=500`, signal)).value ?? [];
      if (list.length >= 500) more = true;
      prs.push(...list);
    });
    prs.sort((a, b) => (b.creationDate ?? '').localeCompare(a.creationDate ?? '') || b.pullRequestId - a.pullRequestId);
    return { items: prs.map((p) => this.info(p)), more: more || !!missing, ...(missing ? { missing } : {}) };
  }

  /**
   * One pull request. Its diff refs: the head of its source branch; the commit it starts from is
   * left to the clone (git merge-base), as Azure gives the target branch's tip, not where they met.
   */
  async detail(repoId: number | string, iid: number, signal?: AbortSignal): Promise<MergeRequestInfo & { diffRefs?: DiffRefs }> {
    const p = await this.get<RawPr>(`/_apis/git/repositories/${encodeURIComponent(await this.rid(repoId, signal))}/pullrequests/${iid}`, signal);
    const head = p.lastMergeSourceCommit?.commitId;
    return { ...this.info(p), ...(head ? { diffRefs: { base_sha: '', start_sha: p.lastMergeTargetCommit?.commitId ?? '', head_sha: head } } : {}) };
  }

  private async iterations(repoId: string, iid: number, signal?: AbortSignal) {
    type It = { id: number; sourceRefCommit?: { commitId?: string }; commonRefCommit?: { commitId?: string }; targetRefCommit?: { commitId?: string } };
    return ((await this.get<{ value?: It[] }>(`/_apis/git/repositories/${encodeURIComponent(repoId)}/pullRequests/${iid}/iterations`, signal)).value ?? []).sort((a, b) => a.id - b.id);
  }

  private async changes(repoId: string, iid: number, iteration: number, signal?: AbortSignal) {
    type Change = { changeTrackingId?: number; changeType?: string | number; item?: { path?: string; isFolder?: boolean; gitObjectType?: string }; originalPath?: string };
    return (await this.get<{ changeEntries?: Change[] }>(`/_apis/git/repositories/${encodeURIComponent(repoId)}/pullRequests/${iid}/iterations/${iteration}/changes?$top=2000&$compareTo=0`, signal)).changeEntries ?? [];
  }

  /** a file's text at a commit; undefined when it is not there (or not text) */
  private async content(repoId: string, path: string, sha: string, signal?: AbortSignal): Promise<string | undefined> {
    try {
      const r = await this.get<{ content?: string }>(`/_apis/git/repositories/${encodeURIComponent(repoId)}/items?path=${encodeURIComponent(path)}&versionDescriptor.version=${sha}&versionDescriptor.versionType=commit&includeContent=true&$format=json`, signal);
      const text = r.content ?? '';
      return text.includes('\0') ? undefined : text;
    } catch (e) {
      if (e instanceof AzureError && e.status === 404) return undefined;
      throw e;
    }
  }

  /**
   * The change of a pull request file by file, as hunks: Azure gives no diff text, so each file is
   * read at the commit the branches met and at the head, and compared here. `headSha`: the change
   * as it was at that commit (an earlier iteration); nothing when no iteration ends there. `of`: only these files.
   */
  async diffs(repoId: number | string, iid: number, headSha?: string, signal?: AbortSignal, of?: string[]): Promise<MrFileDiff[]> {
    const id = await this.rid(repoId, signal);
    const its = await this.iterations(id, iid, signal);
    const it = headSha ? its.find((x) => x.sourceRefCommit?.commitId === headSha) : its[its.length - 1];
    const head = it?.sourceRefCommit?.commitId;
    const base = it?.commonRefCommit?.commitId ?? it?.targetRefCommit?.commitId;
    if (!it || !head || !base) return [];
    const files = (await this.changes(id, iid, it.id, signal)).filter((c) => c.item?.path && !c.item.isFolder && (c.item.gitObjectType ?? 'blob') === 'blob' && (!of || [c.item.path, c.originalPath].some((p) => p && of.includes(p.replace(/^\//, ''))))).slice(0, 300);
    const out: MrFileDiff[] = [];
    await parallel(files, 6, async (c) => {
      const kind = String(c.changeType ?? '').toLowerCase();
      const path = c.item!.path!;
      const oldPath = c.originalPath ?? path;
      const before = kind.includes('add') ? undefined : await this.content(id, oldPath, base, signal);
      const after = kind.includes('delete') ? undefined : await this.content(id, path, head, signal);
      if (before === undefined && after === undefined) return;
      const text = unifiedDiff(path.replace(/^\//, ''), before, after);
      const diff = text.split('\n').filter((l, i) => !(i < 2 && /^(---|\+\+\+) /.test(l))).join('\n');
      // the same text on both sides (only its mode changed, or the server gave no content): nothing to review in it
      if (!diff.trim()) return;
      out.push({ path: path.replace(/^\//, ''), oldPath: oldPath.replace(/^\//, ''), diff });
    });
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Where a repository is cloned from; its path is Project/Repository. */
  async project(repoId: number | string, signal?: AbortSignal): Promise<{ path: string; httpUrl: string; sshUrl: string }> {
    const r = await this.repository(await this.rid(repoId, signal), signal);
    return { path: `${r.project}/${r.name}`, httpUrl: this.reachable(r.remoteUrl, r.project, r.name), sshUrl: r.sshUrl };
  }

  /**
   * A repository's address on the collection as it is set up here. The server gives its own (remoteUrl): on Azure
   * DevOps Server the "public URL" of its settings – another host name, port or scheme than the one this computer
   * reaches it by (a clone of it failed: "Authentication failed", while the branches of the address set up here
   * were read). The same server's repository at the address set up here. `project` and `name`: the repository's
   * own (from the API) – the public URL's path need not hold the project (a repository named as its project) nor
   * the collection's path as set up here.
   */
  reachable(remoteUrl: string, project?: string, name?: string): string {
    if (!remoteUrl) return remoteUrl;
    try {
      const u = new URL(remoteUrl);
      u.username = '';
      u.password = '';
      // (as a URL: a space in the collection's name as git sends it)
      const base = strip(new URL(this.collection).toString());
      if (u.toString().toLowerCase().startsWith(`${base.toLowerCase()}/`)) return remoteUrl;
      const r = project && name ? { project, repo: name } : azureRepoOf(remoteUrl);
      if (!r.project) return remoteUrl;
      return `${base}/${encodeURIComponent(r.project)}/_git/${encodeURIComponent(r.repo)}`;
    } catch {
      return remoteUrl;
    }
  }

  /** The ref the head of a pull request is fetched by (its merge commit has the head as a parent). It is there while the pull request is active and does not conflict. */
  headRef(iid: number): string {
    return `refs/pull/${iid}/merge`;
  }

  /** What people said on a pull request: each thread with its replies (the server's own notes left out). */
  async discussions(repoId: number | string, iid: number, signal?: AbortSignal): Promise<MrDiscussion[]> {
    const id = await this.rid(repoId, signal);
    const threads = ((await this.get<{ value?: RawThread[] }>(`/_apis/git/repositories/${encodeURIComponent(id)}/pullRequests/${iid}/threads`, signal)).value ?? []).filter((t) => !t.isDeleted).sort((a, b) => a.id - b.id);
    const r = await this.repository(id, signal).catch(() => undefined);
    // (a repository the server names no project or name for: no link – one would lead nowhere)
    const web = r?.project && r.name ? prWebUrl(this.collection, r.project, r.name, iid) : undefined;
    // the commit a comment on a line was made on: the head of its iteration (a later push makes it outdated)
    const made = threads.some((t) => t.threadContext?.filePath && t.pullRequestThreadContext?.iterationContext?.secondComparingIteration)
      ? new Map((await this.iterations(id, iid, signal).catch(() => [])).map((x) => [x.id, x.sourceRefCommit?.commitId] as const))
      : new Map<number, string | undefined>();
    const names = new Map(threads.flatMap((t) => [...Object.values(t.identities ?? {}), ...(t.comments ?? []).map((n) => n.author)]).flatMap((u) => (u?.id && u.displayName ? [[u.id.toLowerCase(), u.displayName] as const] : [])));
    const out: MrDiscussion[] = [];
    for (const t of threads) {
      const notes = notesOf(t, names);
      if (!notes.length) continue;
      const c = t.threadContext;
      const status = statusOf(t.status);
      const line = lastLine(c?.rightFileStart, c?.rightFileEnd);
      const oldLine = lastLine(c?.leftFileStart, c?.leftFileEnd);
      const from = line !== undefined ? c!.rightFileStart!.line! : c?.leftFileStart?.line;
      const resolvable = !!status && status !== 'unknown' && status !== '0';
      out.push({
        id: String(t.id),
        notes,
        ...(c?.filePath ? { path: c.filePath.replace(/^\//, '') } : {}),
        ...(line !== undefined ? { line } : {}),
        ...(oldLine !== undefined ? { oldLine } : {}),
        ...(from !== undefined && from < (line ?? oldLine ?? 0) ? { from } : {}),
        ...(c?.filePath && made.get(t.pullRequestThreadContext?.iterationContext?.secondComparingIteration ?? -1) ? { sha: made.get(t.pullRequestThreadContext!.iterationContext!.secondComparingIteration!)! } : {}),
        ...(web ? { url: `${web}?discussionId=${t.id}` } : {}),
        resolvable,
        resolved: resolvable && DONE.has(status),
        ...(REFUSED[status] ? { refused: REFUSED[status] } : {}),
      });
    }
    return out;
  }

  /**
   * A comment on a line of the change (the right side), made on the commit that was reviewed (`refs`): the server follows
   * the line to what was pushed since. It stands on the whole line (`text`, as that commit has it; not given: it is read): what is suggested
   * takes the place of what the comment stands on – on none of the line's characters it was put before the line.
   */
  async commentOnLine(repoId: number | string, iid: number, c: { body: string; refs?: DiffRefs; path: string; oldPath: string; line: number; oldLine?: number; text?: string }, signal?: AbortSignal): Promise<{ id: string }> {
    const id = await this.rid(repoId, signal);
    const its = await this.iterations(id, iid, signal);
    const it = its.findLast((x) => x.sourceRefCommit?.commitId === c.refs?.head_sha) ?? its.at(-1);
    const on = it?.id ?? 1;
    const path = `/${c.path.replace(/^\//, '')}`;
    const head = it?.sourceRefCommit?.commitId;
    const text = c.text ?? (head ? await this.content(id, path, head, signal).catch(() => undefined) : undefined)?.split('\n')[c.line - 1];
    const change = (await this.changes(id, iid, on, signal).catch(() => [])).find((x) => x.item?.path === path);
    const body = {
      comments: [{ parentCommentId: 0, content: c.body, commentType: 1 }],
      status: 1,
      threadContext: { filePath: path, rightFileStart: { line: c.line, offset: 1 }, rightFileEnd: { line: c.line, offset: (text?.replace(/\r$/, '').length ?? 0) + 1 } },
      pullRequestThreadContext: { iterationContext: { firstComparingIteration: 1, secondComparingIteration: on }, ...(change?.changeTrackingId ? { changeTrackingId: change.changeTrackingId } : {}) },
    };
    const r = await this.request(`/_apis/git/repositories/${encodeURIComponent(id)}/pullRequests/${iid}/threads`, { method: 'POST', body, signal });
    return { id: String(((await r.json()) as { id?: number }).id ?? '') };
  }

  /**
   * A comment on the pull request as a whole. Closed at once: Azure makes every comment a thread
   * waiting to be resolved – a note of Kurultay's (a review's summary) asks nothing of anyone.
   */
  async comment(repoId: number | string, iid: number, body: string, signal?: AbortSignal): Promise<{ id: string }> {
    const r = await this.request(`/_apis/git/repositories/${encodeURIComponent(await this.rid(repoId, signal))}/pullRequests/${iid}/threads`, { method: 'POST', body: { comments: [{ parentCommentId: 0, content: body, commentType: 1 }], status: 4 }, signal });
    return { id: String(((await r.json()) as { id?: number }).id ?? '') };
  }

  /** A reply in a thread. */
  async reply(repoId: number | string, iid: number, discussionId: string, body: string, signal?: AbortSignal): Promise<{ id: number }> {
    const r = await this.request(`/_apis/git/repositories/${encodeURIComponent(await this.rid(repoId, signal))}/pullRequests/${iid}/threads/${encodeURIComponent(discussionId)}/comments`, { method: 'POST', body: { parentCommentId: 1, content: body, commentType: 1 }, signal });
    return { id: noteId(Number(discussionId), Number(((await r.json()) as { id?: number }).id ?? 0)) };
  }

  /** Marks a thread resolved ("Resolved" in Azure DevOps: fixed). */
  async resolve(repoId: number | string, iid: number, discussionId: string, signal?: AbortSignal): Promise<void> {
    await this.request(`/_apis/git/repositories/${encodeURIComponent(await this.rid(repoId, signal))}/pullRequests/${iid}/threads/${encodeURIComponent(discussionId)}`, { method: 'PATCH', body: { status: 2 }, signal });
  }

  /** the repository of an address: its id (and that it exists) */
  async repoId(r: AzureRepoRef, signal?: AbortSignal): Promise<string> {
    const j = await this.get<{ id?: string }>(`/${encodeURIComponent(r.project)}/_apis/git/repositories/${encodeURIComponent(r.repo)}`, signal);
    if (!j.id) throw new AzureError(`Azure DevOps gave no id for the repository ${r.project}/${r.repo}`);
    return j.id;
  }
}

/**
 * The builds of a repository's commits (Azure Pipelines), in the shapes of GitLab's pipelines and
 * jobs: a build for the commit (a CI build of the branch, or the pull request's validation build of
 * it), its failed jobs with their logs, and the target branch's last build to compare with.
 */
export class AzureCi {
  private readonly api: AzureDevOps;
  private readonly ref: AzureRepoRef;
  private id?: Promise<string>;
  /** a failed job's log → its build (the log is read by its number within the build) */
  private readonly logs = new Map<number, { build: number; issues: string[] }>();

  constructor(repoUrl: string, cfg: GitLabConfig, doFetch: typeof fetch = fetch) {
    this.ref = azureRepoOf(repoUrl, cfg.url);
    try {
      this.api = new AzureDevOps({ ...cfg, url: this.ref.collection }, doFetch);
    } catch (e) {
      throw new CiUnavailable((e as Error).message);
    }
  }

  private async get<T>(path: string, text = false): Promise<T> {
    try {
      const r = await this.api.request(`/${encodeURIComponent(this.ref.project)}${path}`, text ? { accept: 'text/plain' } : {});
      return (text ? await r.text() : await r.json()) as T;
    } catch (e) {
      // no pipelines in this project, or the token may not read them
      if (e instanceof AzureError && (e.status === 401 || e.status === 403 || e.status === 404)) throw new CiUnavailable(`Azure DevOps answered HTTP ${e.status} for ${path.split('?')[0]}`);
      throw e;
    }
  }

  private repoId(): Promise<string> {
    this.id ??= this.api.repoId(this.ref).catch((e) => {
      this.id = undefined;
      if (e instanceof AzureError && (e.status === 401 || e.status === 403 || e.status === 404)) throw new CiUnavailable(e.message);
      throw e;
    });
    return this.id;
  }

  private static pipeline(b: RawBuild): Pipeline {
    return { id: b.id, status: buildStatus(b), ...(b._links?.web?.href ? { web_url: b._links.web.href } : {}), ...(b.sourceBranch ? { ref: b.sourceBranch } : {}) };
  }

  /** The newest build of a commit: a CI build of the branch, or the pull request's build of it (its merge commit, with the head in its trigger or among its variables). */
  async pipelineFor(sha: string): Promise<Pipeline | undefined> {
    const repo = await this.repoId();
    const list = (await this.get<{ value?: RawBuild[] }>(`/_apis/build/builds?repositoryId=${repo}&repositoryType=TfsGit&queryOrder=queueTimeDescending&$top=50`)).value ?? [];
    const mine = list.filter((b) => b.sourceVersion === sha || b.triggerInfo?.['pr.sourceSha'] === sha || new RegExp(`"system\\.pullRequest\\.sourceCommitId"\\s*:\\s*"${sha}"`, 'i').test(b.parameters ?? '')).sort((a, b) => b.id - a.id);
    return mine[0] ? AzureCi.pipeline(mine[0]) : undefined;
  }

  /** The jobs of a build that failed – each with its failed step's log (and the stage it is in). */
  async failedJobs(build: number): Promise<FailedJob[]> {
    const records = (await this.get<{ records?: RawRecord[] }>(`/_apis/build/builds/${build}/timeline`)).records ?? [];
    const byId = new Map(records.map((r) => [r.id, r]));
    const stageOf = (r: RawRecord): string | undefined => {
      for (let p = r.parentId ? byId.get(r.parentId) : undefined; p; p = p.parentId ? byId.get(p.parentId) : undefined) if (p.type === 'Stage') return p.name;
      return undefined;
    };
    const failed = (r: RawRecord) => r.result === 'failed';
    let jobs = records.filter((r) => r.type === 'Job' && failed(r));
    // a build with failed steps but no job record (an old classic build): each failed step
    if (!jobs.length) jobs = records.filter((r) => r.type === 'Task' && failed(r));
    const out: FailedJob[] = [];
    for (const j of jobs) {
      const task = j.type === 'Job' ? records.filter((r) => r.parentId === j.id && r.type === 'Task' && failed(r)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0))[0] : j;
      const log = task?.log?.id ?? j.log?.id;
      if (!log) continue;
      const issues = [...(j.issues ?? []), ...(task && task !== j ? (task.issues ?? []) : [])].filter((x) => x.type === 'error').map((x) => x.message ?? '').filter(Boolean);
      this.logs.set(log, { build, issues });
      const stage = stageOf(j);
      out.push({ id: log, name: j.name ?? `job ${log}`, ...(stage ? { stage } : {}), ...(task && task !== j && task.name ? { failure_reason: `step ${task.name} failed` } : {}) });
    }
    return out;
  }

  /** The end of a job's log, after the errors the build itself listed for it. */
  async trace(log: number): Promise<string> {
    const at = this.logs.get(log);
    if (!at) return '';
    const t = await this.get<string>(`/_apis/build/builds/${at.build}/logs/${log}`, true);
    const text = (at.issues.length ? `${at.issues.map((m) => `##[error]${m}`).join('\n')}\n` : '') + t;
    return text.length > 200_000 ? text.slice(-200_000) : text;
  }

  /** Names of the jobs that failed in the target branch's last finished build: undefined when it has none, an empty set when it passed. */
  async targetFailures(target: string): Promise<Set<string> | undefined> {
    const repo = await this.repoId();
    const list = (await this.get<{ value?: RawBuild[] }>(`/_apis/build/builds?repositoryId=${repo}&repositoryType=TfsGit&branchName=${encodeURIComponent(ref(target))}&statusFilter=completed&queryOrder=finishTimeDescending&$top=5`)).value ?? [];
    const last = list.map((b) => ({ b, s: buildStatus(b) })).filter((x) => x.s === 'success' || x.s === 'failed').sort((a, b) => b.b.id - a.b.id)[0];
    if (!last) return undefined;
    if (last.s === 'success') return new Set();
    return new Set((await this.failedJobs(last.b.id)).map((j) => j.name));
  }
}

interface RawBuild {
  id: number;
  status?: string;
  result?: string;
  sourceBranch?: string;
  sourceVersion?: string;
  triggerInfo?: Record<string, string>;
  /** (JSON: the variables it was queued with) */
  parameters?: string;
  _links?: { web?: { href?: string } };
}
interface RawRecord {
  id: string;
  parentId?: string | null;
  type?: string;
  name?: string;
  result?: string | null;
  order?: number;
  log?: { id?: number } | null;
  issues?: Array<{ type?: string; message?: string }> | null;
}

/** A build's state in GitLab's words: running ones as such, a finished one by its result (partly succeeded counts as failed). */
export function buildStatus(b: Pick<RawBuild, 'status' | 'result'>): string {
  const s = (b.status ?? '').toLowerCase();
  if (s && s !== 'completed') return s === 'notstarted' || s === 'postponed' ? 'pending' : 'running';
  const r = (b.result ?? '').toLowerCase();
  return r === 'succeeded' ? 'success' : r === 'canceled' ? 'canceled' : 'failed';
}

/**
 * Push a branch and open (or find) its pull request. Without a token the branch is pushed and no
 * pull request is opened (Azure has no push options for it): the link to open one is given.
 */
export async function openPullRequest(
  repo: GitRepo,
  repoUrl: string,
  cfg: GitLabConfig,
  pr: RequestToOpen,
  doFetch: typeof fetch = fetch,
): Promise<MergeRequest | undefined> {
  if (!pr.pushed) await repo.push(pr.branch);
  const at = azureRepoOf(repoUrl, cfg.url);
  if (!cfg.token) return { url: `${at.collection}/${encodeURIComponent(at.project)}/_git/${encodeURIComponent(at.repo)}/pullrequestcreate?sourceRef=${encodeURIComponent(pr.branch)}&targetRef=${encodeURIComponent(pr.target)}` };
  const api = new AzureDevOps({ ...cfg, url: at.collection }, doFetch);
  const id = await api.repoId(at);
  const path = `/${encodeURIComponent(at.project)}/_apis/git/repositories/${id}/pullrequests`;
  const made = (n: number, existed = false): MergeRequest => ({ url: prWebUrl(at.collection, at.project, at.repo, n), iid: n, ...(existed ? { existed } : {}) });
  // one of the branch that is active goes on, whatever branch it goes into: the push updated it. (The server refuses only a
  // second one into the same branch.) Not one of a fork, whose branch may have the same name
  const active = async (): Promise<MergeRequest | undefined> => {
    const q = await api.request(`${path}?searchCriteria.sourceRefName=${encodeURIComponent(ref(pr.branch))}&searchCriteria.status=active`);
    const own = (((await q.json()) as { value?: Array<{ pullRequestId: number; targetRefName?: string; forkSource?: unknown }> }).value ?? []).filter((x) => !x.forkSource);
    const x = own.find((y) => y.targetRefName === ref(pr.target)) ?? own[0];
    const into = unref(x?.targetRefName);
    return x && { ...made(x.pullRequestId, true), ...(into && into !== pr.target ? { target: into } : {}) };
  };
  const there = await active().catch((e: unknown) => {
    // (a server in trouble is not one that has none: a second one would be opened beside the one that is there)
    if (brokeOff(e) || (e instanceof AzureError && inTrouble(e.status ?? 0))) throw new GitError(`azure: could not open the pull request: ${(e as Error).message}`);
    return undefined;
  });
  if (there) return there;
  const ask = () => api.request(path, { method: 'POST', body: { sourceRefName: ref(pr.branch), targetRefName: ref(pr.target), title: pr.title.slice(0, 400), description: pr.description.slice(0, 4000) } });
  // a connection that broke says nothing of whether it was opened: asked once more, and the server refuses a second one
  let twice = false;
  try {
    const r = await ask().catch((e: unknown) => {
      if (!(twice = brokeOff(e))) throw e;
      return ask();
    });
    return made(((await r.json()) as { pullRequestId: number }).pullRequestId);
  } catch (e) {
    // TF401179: opened meanwhile
    if (!(e instanceof AzureError) || (e.status !== 409 && !/TF401179/.test(e.message))) throw new GitError(`azure: could not open the pull request: ${(e as Error).message}`);
    const now = await active();
    if (now) return twice ? { ...now, existed: false } : now;
    throw new GitError(`azure: could not open the pull request: ${e.message}`);
  }
}
