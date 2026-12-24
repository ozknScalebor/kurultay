import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { activeGit, kurultayHome, projectSlug, stateDirFor, type GitKind, type GitLabConfig, type KurultayConfig } from '../config.js';
import { hostName, mrApi, repoPathOf, requestName, type MrApi } from '../integrations/git-host.js';
import type { MergeRequestInfo, MrDiscussion } from '../integrations/gitlab-mr.js';
import { GitRepo, repoSlug } from '../integrations/gitlab.js';
import { codeAt, copySharedState, mrCommentText, mrRequests, mrVerdicts, mrWhere, MR_REVIEW_NOTE, type MrAnswer } from '../integrations/jira-worker.js';
import { errorMessage } from '../util/async.js';
import { writeFileAtomic } from '../util/replace-file.js';
import { plural } from '../util/text.js';
import { parseReviewId, REVIEW_MARK } from './reviews.js';

/**
 * Fix with AI on a merge request that is not of a Jira issue – anybody's, of any project. Its comments go to a session
 * of the project: in the folder that is open in Kurultay when it is on the merge request's branch with nothing changed,
 * else in a work tree beside it (the folder is left alone, nothing is asked); when the project is not open here, in a
 * clone made for it. The agent weighs the comments with the person first,
 * as in a Jira issue's work; Update merge request then commits what they chose, pushes it to the merge request's own
 * branch (never by force) and answers each comment as they decided. What is done lives in the session (SessionData.mr).
 */

/** the comments a session was given and has not answered yet */
export interface FixComment {
  id: string;
  n: number;
  where: string;
  text: string;
}

/** the merge request a session works for */
export interface MrWork {
  /** the review's id: `${project}!${iid}` */
  id: string;
  iid: number;
  project: string;
  title: string;
  webUrl: string;
  author: string;
  branch: string;
  target: string;
  /** the project the session is listed under */
  home: string;
  /** the folder of the project itself, or a work tree beside it */
  place: 'project' | 'tree';
  /** the repository its branch is in (a fork's, for a merge request from a fork) */
  url: string;
  /** the branch on the server as last seen: what comes after it is not there yet */
  start: string;
  round: FixComment[];
  /** the first turn of this round: what the agent says of the comments is read from there on */
  fromTurn: number;
}

/** what MrFixes needs to know of a session */
export interface FixSession {
  id: string;
  project: string;
  mr?: MrWork;
  answers: string[];
  running: boolean;
}

export interface MrFixDeps {
  config(): KurultayConfig;
  fetch?: typeof fetch;
  /** the projects open in Kurultay, the last used first */
  projects(): string[];
  sessions(): FixSession[];
  /** is another work in the folder now */
  busy(dir: string): boolean;
  addProject(dir: string): void;
  /** the comments go into a session (none: a new one); its id */
  tell(o: { session?: string; dir: string; title: string; text: string; mr: MrWork }): string;
  /** the merge request of a session changed; `note`: what the agent is told with the next message */
  update(session: string, mr: MrWork, note?: string): void;
  /** what is being done for a merge request changed */
  changed(id: string): void;
  /** the branch a folder is on (a short commit when detached) */
  branch(dir: string): string | undefined;
  /** the changed files of a folder, with git's letter */
  files(dir: string): Promise<Array<{ path: string; status: string }>>;
}

interface Place {
  path: string;
  /** its remote that is the repository of the branch (none: a fork's branch – only a work tree can have it) */
  remote?: string;
  /** on the branch, nothing changed, no other work in it: the work is done in the folder itself */
  ready: boolean;
}

/** the clones made for merge requests whose project is not open here */
export const mrProjectsDir = (): string => join(kurultayHome(), 'mr-projects');
const treesDir = (): string => join(kurultayHome(), 'mr-work');
const answersFile = (): string => join(kurultayHome(), 'mr-answers.json');

const firstLine = (r: { stdout: string; stderr: string }): string => {
  const lines = (r.stderr || r.stdout).trim().split('\n').map((l) => l.trim()).filter(Boolean);
  return (lines.find((l) => /^(fatal|error):|rejected|denied/i.test(l)) ?? lines[0] ?? 'git gave no reason').slice(0, 300);
};

/** an address without its credentials, ".git" and case – to compare two of them */
const plain = (url: string): string => {
  let u = url.trim().replace(/^(https?:\/\/)[^/@]*@/i, '$1');
  try {
    // (an address writes a space as %20, a folder's name does not)
    u = decodeURIComponent(u);
  } catch {
    /* a % of its own: compared as it is */
  }
  // file:///D:/a is D:\a, as git keeps it on Windows
  return u.replace(/^file:\/\/(\/(?=[a-z]:))?/i, '').replace(/\\/g, '/').replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
};
const hostOf = (url: string): string | undefined => /^(?:[a-z+]+:\/\/)?(?:[^@/]*@)?([^:/]+)[:/]/i.exec(url.trim())?.[1]?.toLowerCase();

/** is this remote the repository (by its HTTPS or SSH address, or any other address of it on the same server) */
export function sameRepo(kind: GitKind, remote: string, repo: { path: string; urls: string[] }): boolean {
  const urls = repo.urls.filter(Boolean);
  if (urls.some((u) => plain(u) === plain(remote))) return true;
  // the same path on another server is another repository (a mirror)
  if (!urls.some((u) => hostOf(u) && hostOf(u) === hostOf(remote))) return false;
  const web = urls.find((u) => /^https?:/i.test(u));
  try {
    const root = web ? plain(web).slice(0, -repo.path.length - 1) : undefined;
    const at = /^https?:/i.test(remote) && kind === 'gitlab' && root ? plain(remote).slice(root.length + 1) : repoPathOf(kind, remote).path;
    return at.toLowerCase() === repo.path.toLowerCase();
  } catch {
    return false;
  }
}

/** the remotes of a folder: name and address */
function remotesOf(dir: string): Array<{ name: string; url: string }> {
  try {
    const out = execFileSync('git', ['config', '--get-regexp', '^remote\\..*\\.url$'], { cwd: dir, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').map((l) => /^remote\.(.+)\.url\s+(.+)$/.exec(l.trim())).filter((m): m is RegExpExecArray => !!m).map((m) => ({ name: m[1]!, url: m[2]! }));
  } catch {
    return [];
  }
}

/** the closing note of a Kurultay review: nothing to fix in it (its findings are comments of their own) */
const isSummary = (d: MrDiscussion): boolean => !d.path && d.notes.length === 1 && d.notes[0]!.body.startsWith('## ') && d.notes[0]!.body.includes(REVIEW_MARK);

export class MrFixes {
  /** what is being done now for a merge request (its comments are on their way to a session) */
  private readonly starting = new Map<string, string>();
  private readonly finishing = new Set<string>();

  constructor(private readonly deps: MrFixDeps) {}

  private git(): { kind: GitKind; cfg: GitLabConfig } {
    return activeGit(this.deps.config());
  }

  private api(): MrApi {
    const { kind, cfg } = this.git();
    return mrApi(kind, cfg, this.deps.fetch);
  }

  private word(): string {
    return requestName(this.git().kind);
  }

  private answered(id: string): number[] {
    try {
      const all = JSON.parse(readFileSync(answersFile(), 'utf8')) as Record<string, number[]>;
      return Array.isArray(all[id]) ? all[id]! : [];
    } catch {
      return [];
    }
  }

  private keepAnswer(id: string, note: number): void {
    let all: Record<string, number[]> = {};
    try {
      all = JSON.parse(readFileSync(answersFile(), 'utf8')) as Record<string, number[]>;
    } catch {
      /* the first one */
    }
    all[id] = [...(all[id] ?? []), note].slice(-500);
    mkdirSync(kurultayHome(), { recursive: true });
    writeFileAtomic(answersFile(), JSON.stringify(all, null, 2));
  }

  /** the sessions of a merge request, the newest first */
  private of(id: string): FixSession[] {
    return this.deps.sessions().filter((s) => s.mr?.id === id);
  }

  private open(id: string, ds: MrDiscussion[]): MrDiscussion[] {
    return mrRequests(ds, { seen: {}, mine: this.answered(id) }).filter((d) => !(d.resolvable && d.resolved) && !isSummary(d));
  }

  /** What Review shows of a merge request: the comments that wait, the ones with a session, and what is being done. */
  view(id: string, ds: MrDiscussion[]): { waiting: string[]; inWork: string[]; session?: string; phase?: string } {
    const mine = this.of(id);
    const inWork = new Set(mine.flatMap((s) => s.mr!.round.map((r) => r.id)));
    const withWork = mine.find((s) => s.mr!.round.length) ?? mine[0];
    const phase = this.starting.get(id);
    return { waiting: this.open(id, ds).map((d) => d.id).filter((d) => !inWork.has(d)), inWork: [...inWork], ...(withWork ? { session: withWork.id } : {}), ...(phase ? { phase } : {}) };
  }

  /** The merge request, its waiting comments, and the repositories: the one it is in and the one of its branch. */
  private async read(id: string) {
    const { projectId, iid } = parseReviewId(id);
    const c = this.api();
    const { kind, cfg } = this.git();
    const mr = await c.detail(projectId, iid);
    if (mr.state && mr.state !== 'opened') throw new Error(`the ${this.word()} is ${mr.state} – nothing more goes to it`);
    const taken = new Set(this.of(id).flatMap((s) => s.mr!.round.map((r) => r.id)));
    const all = this.open(id, await c.discussions(projectId, iid));
    const ds = all.filter((d) => !taken.has(d.id));
    const target = await c.project(projectId);
    const source = mr.sourceProjectId === undefined ? target : await c.project(mr.sourceProjectId).catch((e: unknown) => {
      throw new Error(`the ${this.word()} comes from a fork your token cannot read (${errorMessage(e).slice(0, 160)}) – its branch can only be changed by who has access to it`);
    });
    // the configured repository's address when it is this one (its protocol and address are the person's choice)
    const urlOf = (p: { path: string; httpUrl: string }) => {
      if (cfg.repo && sameRepo(kind, cfg.repo, { path: p.path, urls: [p.httpUrl] })) return cfg.repo;
      if (!p.httpUrl) throw new Error(`${hostName(kind)} gave no address to clone ${p.path} from`);
      return p.httpUrl;
    };
    return { mr, ds, held: all.length - ds.length, target: { ...target, url: urlOf(target) }, source: { ...source, url: urlOf(source) }, kind, cfg };
  }

  private async places(r: Awaited<ReturnType<MrFixes['read']>>): Promise<Place[]> {
    const out: Place[] = [];
    for (const path of this.deps.projects()) {
      if (!existsSync(join(path, '.git'))) continue;
      const remotes = remotesOf(path);
      const at = (p: { path: string; httpUrl: string; sshUrl: string; url: string }) => remotes.find((x) => sameRepo(r.kind, x.url, { path: p.path, urls: [p.url, p.httpUrl, p.sshUrl] }))?.name;
      const remote = at(r.source);
      if (!remote && !at(r.target)) continue;
      const ready = !!remote && this.deps.branch(path) === r.mr.sourceBranch && !this.deps.busy(path) && !(await this.deps.files(path)).length;
      out.push({ path, ...(remote ? { remote } : {}), ready });
    }
    return out;
  }

  /** Every waiting comment goes to a session: the one that has the work already, else a new one, where it disturbs nothing of the person's. */
  async start(id: string): Promise<{ session: string; comments: number; place: 'project' | 'tree'; cloned: boolean }> {
    if (this.starting.has(id)) throw new Error(`the comments of this ${this.word()} are on their way to a session already`);
    const phase = (text: string) => {
      this.starting.set(id, text);
      this.deps.changed(id);
    };
    phase('Reading the comments');
    try {
      const r = await this.read(id);
      if (!r.ds.length) throw new Error(r.held ? `the comments are with their session already – answer them there, then Update ${this.word()}` : `no comment waits on the ${this.word()}`);
      const projects = await this.places(r);
      const earlier = this.of(id);
      // work begun goes on where it is: its work tree, or the folder still on the branch with comments not answered yet
      const begun = earlier.find((s) => existsSync(join(s.project, '.git')) && existsSync(s.mr!.home) && (s.mr!.place === 'tree' || (s.mr!.round.length > 0 && this.deps.branch(s.project) === r.mr.sourceBranch)));
      if (begun?.running) throw new Error('the agent is working in the session of these comments – wait for it to finish, or stop it, then Fix with AI');
      const ready = projects.find((p) => p.ready);
      let home: string;
      let cloned = false;
      let at: { dir: string; sha: string } | undefined;
      let place: 'project' | 'tree' = 'project';
      const fetching = () => phase(`Fetching ${r.mr.sourceBranch}`);
      if (begun?.mr!.place === 'project') {
        home = begun.mr!.home;
        fetching();
        // (as it is: somebody's new commits are taken in when it is handed on)
        at = { dir: begun.project, sha: await this.fetchBranch(begun.project, r.mr, r.source.url, projects.find((p) => p.path === home)?.remote) };
      } else if (!begun && !projects.length) {
        phase(`Downloading ${r.target.path}`);
        home = await this.clone(r);
        cloned = true;
        fetching();
        at = await this.inClone(r, home);
      } else {
        home = begun?.mr!.home ?? (ready ?? projects.find((p) => p.remote) ?? projects[0]!).path;
        const remote = projects.find((p) => p.path === home)?.remote;
        fetching();
        if (!begun && ready) at = await this.inFolder(r, home, ready.remote!);
        if (!at) {
          at = await this.tree(r, home, remote);
          place = 'tree';
        }
      }
      const { dir, sha } = at;
      const going = begun ?? earlier.find((s) => resolve(s.project) === resolve(dir));
      if (going?.running) throw new Error('the agent is working in the session of these comments – wait for it to finish, or stop it, then Fix with AI');
      const old = going?.mr;
      const round = [...(old?.round ?? [])];
      const from = round.reduce((n, x) => Math.max(n, x.n), 0);
      const mine = new Set(this.answered(id));
      const parts = r.ds.map((d, i) => {
        round.push({ id: d.id, n: from + i + 1, where: mrWhere(d), text: d.notes[0]!.body.replace(/\s+/g, ' ').slice(0, 200) });
        return mrCommentText(d, mine, '', from + i + 1, codeAt(dir, d));
      });
      const about = [`## The ${this.word()}`, `${r.mr.project}!${r.mr.iid}: ${r.mr.title}`, `By ${r.mr.author.name || r.mr.author.username}, ${r.mr.sourceBranch} → ${r.mr.targetBranch}. This folder has its branch. Do not commit or push: Kurultay does it when I say so.`, ...(r.mr.description.trim() ? [r.mr.description.trim().slice(0, 3000)] : [])].join('\n');
      const work: MrWork = {
        id, iid: r.mr.iid, project: r.mr.project, title: r.mr.title, webUrl: r.mr.webUrl, author: r.mr.author.name || r.mr.author.username, branch: r.mr.sourceBranch, target: r.mr.targetBranch,
        home, place, url: r.source.url, start: sha,
        round,
        fromTurn: old?.round.length ? old.fromTurn : (going?.answers.length ?? 0),
      };
      this.deps.addProject(home);
      const session = this.deps.tell({ ...(going ? { session: going.id } : {}), dir, title: `!${r.mr.iid} ${r.mr.title}`, text: [MR_REVIEW_NOTE, about, ...parts].join('\n\n'), mr: work });
      return { session, comments: r.ds.length, place, cloned };
    } finally {
      this.starting.delete(id);
      this.deps.changed(id);
    }
  }

  /**
   * git over the network: at the server's address with the token of Settings › Git first, then – when that is refused –
   * by the folder's own remote with the person's own credentials (an SSH key, a credential manager).
   */
  private async net(dir: string, url: string, remote: string | undefined, args: (where: string) => string[]) {
    const first = await new GitRepo(dir, this.git().cfg).git(args(url), { allowFail: true, timeoutMs: 30 * 60_000 });
    if (!first.code || !remote || /non-fast-forward|fetch first|stale info/i.test(first.stderr)) return first;
    const own = await new GitRepo(dir, {}).git(args(remote), { allowFail: true, timeoutMs: 120_000 });
    return own.code ? first : own;
  }

  /** the branch as the server has it now, in the folder's repository (a ref of Kurultay's own: no branch moves) */
  private async fetchBranch(dir: string, mr: Pick<MergeRequestInfo, 'iid' | 'sourceBranch'>, url: string, remote: string | undefined): Promise<string> {
    const ref = `refs/kurultay/mr-fix/${mr.iid}`;
    const r = await this.net(dir, url, remote, (at) => ['fetch', '--quiet', '--no-tags', at, `+refs/heads/${mr.sourceBranch}:${ref}`]);
    if (r.code) throw new Error(`${mr.sourceBranch} could not be read from the server: ${firstLine(r)}`);
    return (await new GitRepo(dir).git(['rev-parse', ref])).stdout.trim();
  }

  private async clone(r: Awaited<ReturnType<MrFixes['read']>>): Promise<string> {
    const dir = join(mrProjectsDir(), repoSlug(r.target.path), basename(r.target.path) || 'project');
    const had = existsSync(dir);
    const repo = new GitRepo(dir, r.cfg);
    try {
      await repo.sync(r.target.url);
      await repo.submodules();
    } catch (e) {
      // (what a clone that failed left behind: this call made the folder)
      if (!had) rmSync(dir, { recursive: true, force: true });
      throw e;
    }
    return dir;
  }

  private async inside(repo: GitRepo, a: string, b: string): Promise<boolean> {
    return (await repo.git(['merge-base', '--is-ancestor', a, b], { allowFail: true })).code === 0;
  }

  /** The person's folder – on the branch, nothing changed – brought up to the server's. Undefined: it has gone apart from it; the folder stays as it is. */
  private async inFolder(r: Awaited<ReturnType<MrFixes['read']>>, dir: string, remote: string): Promise<{ dir: string; sha: string } | undefined> {
    const repo = new GitRepo(dir);
    const sha = await this.fetchBranch(dir, r.mr, r.source.url, remote);
    if (!(await this.inside(repo, sha, 'HEAD'))) {
      const up = (await this.inside(repo, 'HEAD', sha)) ? await repo.git(['merge', '--quiet', '--ff-only', sha], { allowFail: true }) : undefined;
      if (!up || up.code) return undefined;
    }
    await this.track(repo, remote, r.mr.sourceBranch, sha);
    return { dir, sha };
  }

  /** A clone just made, on the merge request's branch. */
  private async inClone(r: Awaited<ReturnType<MrFixes['read']>>, dir: string): Promise<{ dir: string; sha: string }> {
    const repo = new GitRepo(dir);
    const branch = r.mr.sourceBranch;
    const remote = r.source.url === r.target.url ? 'origin' : undefined;
    const sha = await this.fetchBranch(dir, r.mr, r.source.url, remote);
    const go = await repo.git(['checkout', '--quiet', '--no-track', '-B', branch, sha], { allowFail: true });
    if (go.code) throw new Error(`${basename(dir)} could not be switched to ${branch}: ${firstLine(go)}`);
    if (remote) await this.track(repo, remote, branch, sha, true);
    return { dir, sha };
  }

  /** what the server has, as the folder's own remote shows it (its Git panel counts ahead and behind from it) */
  private async track(repo: GitRepo, remote: string, branch: string, sha: string, upstream = false): Promise<void> {
    await repo.git(['update-ref', `refs/remotes/${remote}/${branch}`, sha], { allowFail: true });
    if (upstream) await repo.git(['branch', '--quiet', `--set-upstream-to=${remote}/${branch}`, branch], { allowFail: true });
  }

  /** A work tree of the project's repository on the branch's commit (no branch of its own: yours can stay checked out). */
  private async tree(r: Awaited<ReturnType<MrFixes['read']>>, home: string, remote: string | undefined): Promise<{ dir: string; sha: string }> {
    const sha = await this.fetchBranch(home, r.mr, r.source.url, remote);
    const slug = projectSlug(home);
    const dir = join(treesDir(), `${slug}-${r.mr.iid}`, basename(home));
    const repo = new GitRepo(home);
    if (existsSync(join(dir, '.git'))) {
      // it goes on as it is; brought up to the server's when nothing of it is lost
      const tree = new GitRepo(dir);
      const head = (await tree.git(['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim();
      if (head && head !== sha && (await this.inside(tree, head, sha))) await tree.git(['merge', '--quiet', '--ff-only', sha], { allowFail: true });
    } else {
      await repo.git(['worktree', 'prune'], { allowFail: true });
      mkdirSync(dirname(dir), { recursive: true });
      const made = await repo.git(['worktree', 'add', '--quiet', '--force', '--detach', dir, sha], { allowFail: true });
      if (made.code) throw new Error(`could not make a work tree of ${basename(home)}: ${firstLine(made)}`);
      await new GitRepo(dir, r.cfg).submodules();
      copySharedState(stateDirFor(home), stateDirFor(dir), ['rules', 'skills']);
    }
    return { dir, sha };
  }

  private session(id: string): FixSession & { mr: MrWork } {
    const s = this.deps.sessions().find((x) => x.id === id);
    if (!s?.mr) throw new Error('this session does not work for a merge request');
    if (!existsSync(join(s.project, '.git'))) throw new Error(`${s.project} is no longer there`);
    return s as FixSession & { mr: MrWork };
  }

  /** What Update merge request asks: the files, the commit message, the word on each comment. */
  async info(session: string) {
    const s = this.session(session);
    const { mr } = s;
    const repo = new GitRepo(s.project);
    const ahead = Number((await repo.git(['rev-list', '--count', `${mr.start}..HEAD`], { allowFail: true })).stdout.trim()) || 0;
    const files = await this.deps.files(s.project);
    const said = mrVerdicts(s.answers.slice(mr.fromTurn).join('\n'));
    const on = this.deps.branch(s.project);
    return {
      iid: mr.iid, project: mr.project, title: mr.title, author: mr.author, branch: mr.branch, place: mr.place,
      ...(mr.place === 'project' && on !== mr.branch ? { elsewhere: on ?? 'no branch' } : {}),
      ahead, files,
      message: `fix: address the review comments of !${mr.iid}`,
      comments: mr.round.map((c) => ({ ...c, ...(said.get(c.n) ?? {}) })),
    };
  }

  /** The chosen files are committed and pushed to the merge request's branch, then each comment is answered as decided. */
  async finish(session: string, o: { files?: string[]; message?: string; answers?: MrAnswer[] }): Promise<{ sha?: string; pushed: boolean; answered: number; left: number; failed: string[] }> {
    if (this.finishing.has(session)) throw new Error(`the ${this.word()} is being updated already`);
    this.finishing.add(session);
    try {
      const s = this.session(session);
      if (s.running) throw new Error(`the agent is working – wait for it to finish, or stop it, then Update ${this.word()}`);
      const mr = { ...s.mr };
      const info = await this.info(session);
      const files = o.files ?? info.files.map((f) => f.path);
      const known = new Set(info.files.map((f) => f.path));
      const odd = files.filter((f) => !known.has(f));
      if (odd.length) throw new Error(`not among the changed files: ${odd.slice(0, 5).join(', ')}`);
      const answers = o.answers ?? [];
      const strange = answers.filter((a) => !mr.round.some((c) => c.id === a.id));
      if (strange.length) throw new Error(`not among the comments of this session: ${strange.map((a) => a.id).slice(0, 5).join(', ')}`);
      const change = files.length > 0 || info.ahead > 0;
      const says = answers.filter((a) => a.done || a.why?.trim());
      if (!change && !says.length) throw new Error(info.files.length ? 'no file is checked – check the files to commit' : 'nothing has changed and no comment is answered – there is nothing to send');
      if (files.length && !(o.message ?? info.message).trim()) throw new Error('the commit message is empty – write one');
      const c = this.api();
      const { projectId, iid } = parseReviewId(mr.id);
      const now = await c.detail(projectId, iid);
      if (now.state && now.state !== 'opened') throw new Error(`the ${this.word()} is ${now.state} – nothing was sent`);

      const cfg = this.git().cfg;
      const repo = new GitRepo(s.project, cfg);
      let changed: string[] = [];
      if (change) {
        if (info.elsewhere) throw new Error(`${basename(s.project)} is on ${info.elsewhere} now, not on ${mr.branch} – switch it back, then Update ${this.word()}`);
        const remote = this.remoteFor(s.project, mr.url);
        const sha = await this.fetchBranch(s.project, { iid, sourceBranch: mr.branch }, mr.url, remote);
        if (!(await this.inside(repo, sha, 'HEAD'))) {
          // somebody pushed meanwhile: taken in when nothing here is lost by it, else the person decides
          const up = (await this.inside(repo, 'HEAD', sha)) ? await repo.git(['merge', '--quiet', '--ff-only', sha], { allowFail: true }) : undefined;
          if (!up || up.code) throw new Error(`${mr.branch} has new commits on the server that ${up ? 'change the same files' : 'your commits do not have'} – nothing was sent. Ask the agent to merge refs/kurultay/mr-fix/${iid} into the work, then Update ${this.word()} again`);
        }
        if (files.length) await this.commit(repo, files, (o.message ?? info.message).trim());
        changed = (await repo.git(['diff', '--name-only', sha, 'HEAD'])).stdout.split('\n').filter(Boolean);
        const pushed = await this.net(s.project, mr.url, remote, (at) => ['push', '--quiet', at, `HEAD:refs/heads/${mr.branch}`]);
        if (pushed.code) throw new Error(`${mr.branch} could not be pushed: ${firstLine(pushed)} – no comment was answered; the commit stays here, Update ${this.word()} tries again`);
        mr.start = (await repo.git(['rev-parse', 'HEAD'])).stdout.trim();
        if (remote) await this.track(repo, remote, mr.branch, mr.start);
        // on the server now: a failed answer below does not send it again
        this.deps.update(session, mr);
      }
      const head = mr.start.slice(0, 8);
      const done = `Done in ${head}${changed.length ? `: ${changed.slice(0, 10).map((f) => `\`${f}\``).join(', ')}${changed.length > 10 ? ` (+${changed.length - 10})` : ''}` : ''}.`;
      const failed: string[] = [];
      const keep = new Set<string>();
      for (const a of says) {
        try {
          const n = await c.reply(projectId, iid, a.id, `${a.done ? done : `Not changed: ${a.why!.trim()}`}\n\n— Kurultay`);
          if (n.id) this.keepAnswer(mr.id, n.id);
        } catch (e) {
          keep.add(a.id);
          failed.push(errorMessage(e).slice(0, 200));
        }
      }
      // what was given no answer waits on the merge request again; one the server did not take stays with the session
      const left = mr.round.length - says.length;
      mr.round = mr.round.filter((r) => keep.has(r.id));
      if (!mr.round.length) mr.fromTurn = s.answers.length;
      this.deps.update(session, mr, change ? `[Kurultay] What was done so far is committed and pushed to ${mr.branch} (${head}).` : undefined);
      this.deps.changed(mr.id);
      return { ...(change ? { sha: mr.start } : {}), pushed: change, answered: says.length - failed.length, left, failed };
    } finally {
      this.finishing.delete(session);
    }
  }

  private remoteFor(dir: string, url: string): string | undefined {
    const { kind, cfg } = this.git();
    let path = '';
    try {
      path = repoPathOf(kind, url, cfg.url).path;
    } catch {
      /* not a server's address: compared as it is */
    }
    return remotesOf(dir).find((x) => sameRepo(kind, x.url, { path, urls: [url] }))?.name;
  }

  /** only the chosen files: what the person staged of others stays staged, and is not in the commit */
  private async commit(repo: GitRepo, files: string[], message: string): Promise<void> {
    // a renamed file: its old name goes with it
    const st = (await repo.git(['status', '--porcelain', '-z', '--untracked-files=no'])).stdout.split('\0');
    const paths = new Set(files);
    for (let i = 0; i < st.length; i++) if (/^[RC]/.test(st[i]!)) {
      if (paths.has(st[i]!.slice(3)) && st[i]![0] === 'R') paths.add(st[i + 1]!);
      i++;
    }
    const list = [...paths];
    const who = async (k: string, or: string) => (await repo.git(['config', k], { allowFail: true })).stdout.trim() || or;
    const as = ['-c', `user.name=${await who('user.name', 'Kurultay')}`, '-c', `user.email=${await who('user.email', 'kurultay@localhost')}`];
    // (new files are made known first: git commits only paths it knows)
    const fresh = list.filter((p) => existsSync(join(repo.dir, p)) && !isDir(join(repo.dir, p)));
    if (fresh.length) await repo.git(['--literal-pathspecs', 'add', '--intent-to-add', '--', ...fresh]);
    const r = await repo.git([...as, '--literal-pathspecs', 'commit', '--quiet', '-m', message, '--only', '--', ...list], { allowFail: true });
    if (r.code) throw new Error(`could not commit: ${firstLine(r)}`);
  }

  /** what a session's work tree has that is not on the server (undefined: nothing – it can go) */
  async unsent(s: { project: string; mr?: MrWork }): Promise<string | undefined> {
    if (s.mr?.place !== 'tree' || !existsSync(join(s.project, '.git'))) return undefined;
    const files = (await this.deps.files(s.project)).length;
    const n = Number((await new GitRepo(s.project).git(['rev-list', '--count', `${s.mr.start}..HEAD`], { allowFail: true })).stdout.trim()) || 0;
    return files || n ? [files ? `${plural(files, 'change')} not committed` : '', n ? `${plural(n, 'commit')} not pushed` : ''].filter(Boolean).join(', ') : undefined;
  }

  /** The work tree of a session that was deleted goes too – unless it has work that is on no server: then its path. */
  async drop(s: { project: string; mr?: MrWork }): Promise<string | undefined> {
    if (s.mr?.place !== 'tree' || !existsSync(s.project)) return undefined;
    if (await this.unsent(s)) return s.project;
    const r = await new GitRepo(s.mr.home).git(['worktree', 'remove', '--force', s.project], { allowFail: true });
    if (r.code && existsSync(s.project)) return s.project;
    rmSync(dirname(s.project), { recursive: true, force: true });
    return undefined;
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}
