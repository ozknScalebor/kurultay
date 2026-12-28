import { fakeAzure, type FakeAzure } from './fake-azure.js';
import { fakeGitLab, type FakeGitLab } from './fake-gitlab.js';

/**
 * One face for the two git servers of the tests – the fake GitLab and the fake Azure DevOps Server –
 * so that the same review and merge request scenarios run against both: what a test does on the
 * server (a commit, a merge request opened, a comment, a failure) and what it reads back (what
 * Kurultay posted), in the words of the scenario, not of either API.
 */

export type HostKind = 'gitlab' | 'azure';
export const HOST_KINDS: HostKind[] = ['gitlab', 'azure'];

/** what Kurultay wrote on a merge request: a comment on a line, or one on the whole */
export interface Posted {
  iid: number;
  kind: 'line' | 'note';
  body: string;
  path?: string;
  line?: number;
  /** the commits the line comment was made on, where the server takes them (GitLab) */
  head?: string;
  base?: string;
}

export interface OpenRequest {
  iid: number;
  title: string;
  description?: string;
  /** a person by their short name (ali); each server spells it its own way */
  author: string;
  branch: string;
  target?: string;
  reviewers?: string[];
  /** GitLab's; Azure has none – they are asked to review there */
  assignees?: string[];
  draft?: boolean;
}

export interface FakeHost {
  kind: HostKind;
  /** the server's name as Kurultay says it */
  name: 'GitLab' | 'Azure DevOps';
  /** the repository as the reviews name it (team/app, Proj/app), and its folder name */
  path: string;
  dir: string;
  /** the user of the token, as the list gives it */
  me: string;
  /** a person's name on the server */
  user(short: string): string;
  /** the server's address for the settings */
  url: string;
  token: string;
  /** a merge request's id as the app gives it */
  id(iid: number): string;
  webUrl(iid: number): string;
  /** the opening of a suggestion block in a comment */
  suggestion: string;
  /** a ref the review clone keeps of the merge request */
  git(args: string[], cwd?: string): string;
  commit(branch: string, files: Record<string, string | null>, message: string, from?: string): string;
  open(r: OpenRequest): void;
  /** the server's own number of comments stays as it is now (Azure DevOps has none) – `false`: it is right again */
  countStays(iid: number, stays: boolean): void;
  /** the merge request follows its branch (GitLab updates it on a push of its own, the fake does it here) */
  sync(iid: number): void;
  /** merged or closed: no longer open */
  shut(iid: number): void;
  /** its target is changed on the server */
  retarget(iid: number, branch: string): void;
  /** a merge request whose head commit never reached the repository */
  ghost(iid: number, title: string, author: string, sha: string): void;
  head(iid: number): string;
  base(iid: number): string;
  /** a comment of a person: on the whole, or on a line of the head (line), of the target (oldLine), made at a commit (head) */
  say(iid: number, author: string, body: string, at?: { path: string; line?: number; oldLine?: number; head?: string }, replies?: Array<[string, string]>): void;
  /** the comments (whole threads) after the first `keep` are deleted on the server */
  unsay(iid: number, keep: number): void;
  /** the server's own note on it (a push) */
  system(iid: number, body: string): void;
  /** what Kurultay wrote, in order */
  posts(): Posted[];
  /** the answers in the threads of a merge request, by the thread's id */
  replies(iid: number): Map<string, string>;
  /** the repository on disk, and the address it is cloned from */
  bare: string;
  repoUrl: string;
  /** a person answers in a thread */
  reply(iid: number, thread: string, author: string, body: string): void;
  /** a thread is resolved on the server */
  resolve(iid: number, thread: string): void;
  /** the merge request's branch is in a fork: the fork's repository on disk */
  fork(iid: number): string;
  /** open ones the list of the server leaves out */
  unlisted: Set<number>;
  /** lines the server refuses a comment on */
  refuseLines: Set<number>;
  /** every comment Kurultay writes fails with this status */
  failPosts: number | undefined;
  /** what the server fails: a closing note (`times` of them), one merge request, the comments, the change, everything */
  fail(what: { note?: number; times?: number; get?: { iid: number; status: number }; discussions?: number; change?: number; all?: number } | undefined): void;
  /** how often the change of a merge request was read */
  changeReads(iid: number): number;
  hold: Promise<void> | undefined;
  /** the server's part of Settings › Git (an empty token: not set up) */
  access(token?: string): { gitlab: { url: string; token: string }; azure: { url: string; token: string } };
  close(): Promise<void>;
  gl?: FakeGitLab;
  az?: FakeAzure;
}

export async function fakeHost(kind: HostKind, opts: { files?: Record<string, string>; me?: string } = {}): Promise<FakeHost> {
  return kind === 'gitlab' ? gitlabHost(await fakeGitLab({ files: opts.files, me: opts.me ?? 'ozkan' })) : azureHost(await fakeAzure({ files: opts.files, me: `CORP\\${opts.me ?? 'ozkan'}` }));
}

function gitlabHost(gl: FakeGitLab): FakeHost {
  let failNote: { status: number; times: number } | undefined;
  let rules: Parameters<FakeHost['fail']>[0];
  const h: FakeHost = {
    kind: 'gitlab',
    name: 'GitLab',
    path: 'team/app',
    dir: 'team_app',
    me: 'ozkan',
    user: (u) => u,
    get url() {
      return gl.url;
    },
    get token() {
      return gl.token;
    },
    set token(t) {
      gl.token = t;
    },
    id: (iid) => `${gl.projectId}!${iid}`,
    webUrl: (iid) => `${gl.url}/team/app/-/merge_requests/${iid}`,
    suggestion: '```suggestion:-0+0',
    git: (args, cwd) => gl.git(args, cwd),
    commit: (branch, files, message, from) => gl.commit(branch, files, message, from),
    open(r) {
      gl.open({ iid: r.iid, title: r.title, description: r.description, author: r.author, branch: r.branch, target: r.target, reviewers: r.reviewers, assignees: r.assignees, draft: r.draft });
    },
    countStays(iid, stays) {
      if (stays) gl.countOf.set(iid, (gl.discussions.get(iid) ?? []).reduce((n, d) => n + d.notes.filter((x) => !x.system).length, 0));
      else gl.countOf.delete(iid);
    },
    sync: (iid) => void gl.sync(iid),
    shut: (iid) => gl.shut(iid),
    retarget: (iid, branch) => void (gl.mrs.find((m) => m.iid === iid)!.target = branch),
    ghost(iid, title, author, sha) {
      gl.mrs.push({ iid, title, author, branch: 'lost', target: 'main', sha, base: gl.git(['rev-parse', 'refs/heads/main'], gl.bare) });
    },
    head: (iid) => gl.mrs.find((m) => m.iid === iid)!.sha,
    base: (iid) => gl.mrs.find((m) => m.iid === iid)!.base,
    say(iid, author, body, at, replies) {
      const mr = gl.mrs.find((m) => m.iid === iid)!;
      gl.say(iid, author, body, at ? { new_path: at.path, old_path: at.path, new_line: at.line ?? null, old_line: at.oldLine ?? null, head_sha: at.head ?? mr.sha } : undefined, replies);
    },
    unsay: (iid, keep) => void gl.discussions.set(iid, (gl.discussions.get(iid) ?? []).slice(0, keep)),
    system(iid, body) {
      gl.discussions.set(iid, [...(gl.discussions.get(iid) ?? []), { id: `sys${iid}-${Date.now()}`, notes: [{ id: 1, body, author: 'ozkan', at: '2026-12-01T09:00:00Z', system: true }] }]);
    },
    posts: () => gl.posts.map((p) => ({ iid: p.iid, kind: p.kind, body: p.body, ...(p.position ? { path: String(p.position.new_path), line: Number(p.position.new_line), head: String(p.position.head_sha), base: String(p.position.base_sha) } : {}) })),
    replies: (iid) => new Map(gl.replies.filter((r) => r.iid === iid).map((r) => [r.discussion, r.body])),
    bare: gl.bare,
    repoUrl: gl.bare,
    reply(iid, thread, author, body) {
      const notes = gl.discussions.get(iid)!.find((d) => d.id === thread)!.notes;
      notes.push({ id: 100_000 + notes.length, body, author, at: '2026-12-02T10:00:00Z' });
    },
    resolve(iid, thread) {
      for (const n of gl.discussions.get(iid)!.find((d) => d.id === thread)!.notes) n.resolved = true;
    },
    fork(iid) {
      const bare = `${gl.bare}-fork`;
      gl.git(['clone', '--quiet', '--bare', gl.bare, bare]);
      gl.fork = { id: 99, bare };
      const mr = gl.mrs.find((m) => m.iid === iid)!;
      mr.fork = true;
      gl.git(['branch', '-D', mr.branch], gl.bare);
      return bare;
    },
    unlisted: gl.unlisted,
    get refuseLines() {
      return gl.refuseLines;
    },
    get failPosts() {
      return gl.failPosts;
    },
    set failPosts(v) {
      gl.failPosts = v;
    },
    fail(what) {
      rules = what;
      failNote = what?.note ? { status: what.note, times: what.times ?? Infinity } : undefined;
      gl.fail = what
        ? (m, p) => {
            if (rules?.all) return rules.all;
            if (failNote && m === 'POST' && p.endsWith('/notes') && failNote.times-- > 0) return failNote.status;
            if (rules?.get && m === 'GET' && p.endsWith(`/merge_requests/${rules.get.iid}`)) return rules.get.status;
            if (rules?.discussions && m === 'GET' && p.endsWith('/discussions')) return rules.discussions;
            if (rules?.change && /\/(diffs|versions|changes)/.test(p)) return rules.change;
            return undefined;
          }
        : undefined;
    },
    changeReads: (iid) => gl.hits.filter((x) => new RegExp(`/merge_requests/${iid}/diffs$`).test(x)).length,
    get hold() {
      return gl.hold;
    },
    set hold(v) {
      gl.hold = v;
    },
    access: (token = gl.token) => ({ gitlab: { url: gl.url, token }, azure: { url: '', token: '' } }),
    close: () => gl.close(),
    gl,
  };
  return h;
}

function azureHost(az: FakeAzure): FakeHost {
  const corp = (u: string) => (u.includes('\\') ? u : `CORP\\${u}`);
  let failNote: { status: number; times: number } | undefined;
  let rules: Parameters<FakeHost['fail']>[0];
  const pr = (iid: number) => az.prs.find((p) => p.id === iid)!;
  const tip = (iid: number) => az.git(['rev-parse', `refs/heads/${pr(iid).branch}`], az.bare);
  const h: FakeHost = {
    kind: 'azure',
    name: 'Azure DevOps',
    path: 'Proj/app',
    dir: 'Proj_app',
    // (the server gives the account without its domain)
    me: 'ozkan',
    user: corp,
    get url() {
      return az.collection;
    },
    get token() {
      return az.token;
    },
    set token(t) {
      az.token = t;
    },
    id: (iid) => `${az.repoId}!${iid}`,
    webUrl: (iid) => `${az.collection}/Proj/_git/app/pullrequest/${iid}`,
    suggestion: '```suggestion',
    git: (args, cwd) => az.git(args, cwd),
    commit: (branch, files, message, from) => az.commit(branch, files, message, from),
    open(r) {
      az.open({ id: r.iid, title: r.title, description: r.description, author: corp(r.author), branch: r.branch, target: r.target, draft: r.draft, reviewers: [...(r.reviewers ?? []), ...(r.assignees ?? [])].map(corp) });
    },
    // the pull request follows its branch by itself (a new iteration)
    countStays: () => undefined,
    sync: () => undefined,
    shut(iid) {
      pr(iid).status = 'completed';
    },
    retarget: (iid, branch) => void (pr(iid).target = branch),
    ghost(iid, title, author, sha) {
      const main = az.git(['rev-parse', 'refs/heads/main'], az.bare);
      az.prs = az.prs.filter((p) => p.id !== iid);
      az.prs.push({ id: iid, title, author: corp(author), branch: 'lost', target: 'main', sha, base: main, status: 'active', iterations: [{ id: 1, head: sha, base: main }] });
    },
    head: (iid) => tip(iid),
    base: (iid) => az.git(['merge-base', `refs/heads/${pr(iid).target}`, tip(iid)], az.bare),
    say(iid, author, body, at, replies = []) {
      const p = pr(iid);
      const iteration = at?.head ? p.iterations.findIndex((i) => i.head === at.head) + 1 || 99 : undefined;
      az.say(iid, corp(author), body, at ? { path: at.path, line: at.line, oldLine: at.oldLine, ...(iteration ? { iteration } : {}) } : undefined, replies.map(([a, b]) => [corp(a), b]));
    },
    // (what is deleted stays in the server's answer, with a mark)
    unsay: (iid, keep) => void (az.threads.get(iid) ?? []).slice(keep).forEach((t) => (t.isDeleted = true)),
    system: (iid, body) => void az.system(iid, body),
    posts: () =>
      az.posts
        .filter((p) => p.kind === 'thread')
        .map((p) => {
          const b = p.body as { comments: Array<{ content: string }>; threadContext?: { filePath: string; rightFileStart?: { line: number } } };
          return { iid: p.pr, kind: b.threadContext ? ('line' as const) : ('note' as const), body: b.comments[0]?.content ?? '', ...(b.threadContext ? { path: b.threadContext.filePath.replace(/^\//, ''), line: b.threadContext.rightFileStart?.line } : {}) };
        }),
    replies: (iid) => new Map(az.posts.filter((p) => p.pr === iid && p.kind === 'comment').map((p) => [String(p.body.thread), String(p.body.content)])),
    bare: az.bare,
    repoUrl: az.repoUrl,
    reply(iid, thread, author, body) {
      const list = az.threads.get(iid)!.find((t) => String(t.id) === thread)!.comments;
      list.push({ id: list.length + 1, parentCommentId: 1, author: corp(author), content: body, publishedDate: '2026-12-02T10:00:00Z', commentType: 'text' });
    },
    resolve(iid, thread) {
      az.threads.get(iid)!.find((t) => String(t.id) === thread)!.status = 'fixed';
    },
    fork(iid) {
      const bare = `${az.bare}-fork`;
      az.git(['clone', '--quiet', '--bare', az.bare, bare]);
      az.fork = { id: 'fork-of-ali', bare };
      pr(iid).fork = true;
      // (the pull request's head stays: the fake reads it from its branch)
      return bare;
    },
    unlisted: az.unlisted,
    get refuseLines() {
      return az.refuseLines;
    },
    get failPosts() {
      return az.failPosts;
    },
    set failPosts(v) {
      az.failPosts = v;
    },
    fail(what) {
      rules = what;
      failNote = what?.note ? { status: what.note, times: what.times ?? Infinity } : undefined;
      // a comment on the whole: a new thread without a place
      az.failThread = failNote ? (b) => (!b.threadContext && failNote!.times-- > 0 ? failNote!.status : undefined) : undefined;
      az.fail = what
        ? (m, p) => {
            if (rules?.all) return rules.all;
            if (rules?.get && m === 'GET' && p.endsWith(`/pullRequests/${rules.get.iid}`)) return rules.get.status;
            if (rules?.discussions && m === 'GET' && p.endsWith('/threads')) return rules.discussions;
            if (rules?.change && /\/(iterations|items)/.test(p)) return rules.change;
            return undefined;
          }
        : undefined;
    },
    changeReads: (iid) => az.hits.filter((x) => new RegExp(`/pullRequests/${iid}/iterations/\\d+/changes$`, 'i').test(x)).length,
    get hold() {
      return az.hold;
    },
    set hold(v) {
      az.hold = v;
    },
    access: (token = az.token) => ({ gitlab: { url: '', token: '' }, azure: { url: az.collection, token } }),
    close: () => az.close(),
    az,
  };
  return h;
}
