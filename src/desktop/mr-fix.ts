import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { activeGit, kurultayHome, projectSlug, stateDirFor, type GitKind, type GitLabConfig, type KurultayConfig } from '../config.js';
import { hostName, mrApi, repoPathOf, requestName, serverOf, webOf, type MrApi } from '../integrations/git-host.js';
import type { MergeRequestInfo, MrDiscussion } from '../integrations/gitlab-mr.js';
import { GitRepo } from '../integrations/gitlab.js';
import { ANSWER_MARK, codeAt, copySharedState, mrCommentText, mrRequests, mrSays, mrWhere, MR_REVIEW_NOTE, type MrAnswer } from '../integrations/jira-worker.js';
import { abortable, errorMessage, fetchUntil } from '../util/async.js';
import { removeSoon } from '../util/remove.js';
import { writeFileAtomic } from '../util/replace-file.js';
import { plural } from '../util/text.js';
import { git } from './git-fresh.js';
import { takeIn } from './git-panel.js';
import { reviewLanguage, type ReviewLanguage } from './review-agent.js';
import { parseReviewId, REVIEW_MARK } from './reviews.js';

/**
 * Fix with AI on a merge request – anybody's, of any project, of a Jira issue too. The whole work stays in Review: its
 * waiting comments go to an agent in a work tree of the merge request's branch (the person's folder is left alone; a
 * project that is not open here is taken from Review's own clone). The agent weighs them first and changes nothing; the
 * person says Do it or Skip for each; the agent does what they chose. The person commits and pushes in the Git panel:
 * Push goes to the merge request's own branch, never by force, and answers each comment as decided. With everything
 * sent the work closes and its work tree goes. What is done lives in the session (SessionData.mr).
 */

/** a comment the work was given and has not answered yet */
export interface FixComment {
  id: string;
  /** its number in the work: what the agent calls it */
  n: number;
  where: string;
  text: string;
  by: string;
  /** the turn it was handed over in */
  given?: number;
  /** the text of the line it is on, while it has the number the comment knows it by (see lineChanged) */
  line?: string;
  /** the person's choice; `turn`: how many turns the conversation had then (what the agent reports later is newer) */
  pick?: { do: boolean; why?: string; turn: number };
  /** the turn the agent was told to do it in (Do what I chose) */
  asked?: number;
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
  /** the repository its work tree is of: the project's folder, or Review's clone */
  home: string;
  /** the repository its branch is in (a fork's, for a merge request from a fork) */
  url: string;
  /** the branch on the server as last seen: what comes after it is not there yet */
  start: string;
  /** the commit this round's work was last pushed with */
  sent?: string;
  round: FixComment[];
  /** the first turn of this round: what the agent says of the comments is read from there on */
  fromTurn: number;
}

/** what MrFixes needs to know of a session */
export interface FixSession {
  id: string;
  project: string;
  mr?: MrWork;
  /** what the agent said in each turn; `ok`: the turn came to its end */
  turns: FixTurn[];
  running: boolean;
}

export interface FixTurn {
  /** what the agent was told in it */
  text?: string;
  answer: string;
  ok: boolean;
  /** it is not over yet */
  running?: boolean;
  /** what it changed in the work tree, as text (unified); nothing when it was put back */
  diff?: () => string;
}

export interface MrFixDeps {
  config(): KurultayConfig;
  fetch?: typeof fetch;
  /** the projects open in Kurultay, the last used first */
  projects(): string[];
  sessions(): FixSession[];
  /** the Jira issue whose work opened a merge request, as the agent is told of it */
  issueOf(webUrl: string): Promise<{ key: string; summary: string; description: string } | undefined>;
  /** the comments go into a session (none: a new one); its id */
  tell(o: { session?: string; dir: string; title: string; text: string; mr: MrWork }): string;
  /** the merge request of a session changed */
  update(session: string, mr: MrWork): void;
  /** the session of a work whose folder is gone leaves with it */
  end(session: string): Promise<unknown>;
  /** what is being done for a merge request changed */
  changed(id: string): void;
  /** Review's own clone of a repository (its folder); `alone`: git work on a clone, one after the other */
  clone(project: { path: string; url: string }, signal?: AbortSignal): Promise<string>;
  alone<T>(dir: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T>;
  /** the changed files of a folder, with git's letter */
  files(dir: string): Promise<Array<{ path: string; status: string }>>;
}

/** a comment of the work as Review shows it: what the agent says of it, and what will be done with it */
export interface FixRow {
  id: string;
  n: number;
  where: string;
  text: string;
  by: string;
  /** the agent's words on it */
  agent?: string;
  /** what holds now: the person's choice, else the agent's proposal (none: not weighed yet) */
  do?: boolean;
  /** Skip: the reason, written on the merge request (empty: nothing is written) */
  why?: string;
  /** the agent says that it is done */
  done?: boolean;
  /** the agent's turn on it is over, and nothing it said could be read as said of this comment */
  silent?: true;
  /** on Skip, and the agent did something there all the same: it says so, or the line of the comment is changed */
  anyway?: 'said' | 'line';
}

interface Place {
  path: string;
  /** its remote that is the repository of the branch (none: a fork's branch) */
  remote?: string;
}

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

/** is this remote the repository (by its HTTPS or SSH address, or any other address of it on the same server) – `server`: the one of the settings */
export function sameRepo(kind: GitKind, address: string, repo: { path: string; urls: string[] }, server?: string): boolean {
  const remote = webOf(kind, address);
  const urls = repo.urls.filter(Boolean).map((u) => webOf(kind, u));
  if (urls.some((u) => plain(u) === plain(remote))) return true;
  // the same path on another server is another repository (a mirror) – on Azure DevOps in another collection, too
  const near = urls.filter((u) => hostOf(u) && hostOf(u) === hostOf(remote));
  if (!near.length) return false;
  const web = urls.find((u) => /^https?:/i.test(u));
  try {
    const place = (u: string) => {
      const r = repoPathOf(kind, u, server);
      return `${r.base}/${r.path}`.toLowerCase();
    };
    if (kind === 'azure') return near.some((u) => place(u) === place(remote));
    const root = web ? plain(web).slice(0, -repo.path.length - 1) : undefined;
    const at = /^https?:/i.test(remote) && root ? plain(remote).slice(root.length + 1) : repoPathOf(kind, remote).path;
    return at.toLowerCase() === repo.path.toLowerCase();
  } catch {
    return false;
  }
}

/** the remotes of a folder: name and address */
async function remotesOf(dir: string): Promise<Array<{ name: string; url: string }>> {
  const out = (await git(dir, ['config', '--get-regexp', '^remote\\..*\\.url$'])).stdout;
  return out.split('\n').map((l) => /^remote\.(.+)\.url\s+(.+)$/.exec(l.trim())).filter((m): m is RegExpExecArray => !!m).map((m) => ({ name: m[1]!, url: m[2]! }));
}

/** others' commits came into the work: a line of a comment may have another number now */
const withoutLine = ({ line: _line, ...c }: FixComment): FixComment => c;

/** the closing note of a Kurultay review: nothing to fix in it (its findings are comments of their own) */
const isSummary = (d: MrDiscussion): boolean => !d.path && d.notes.length === 1 && d.notes[0]!.body.startsWith('## ') && d.notes[0]!.body.includes(REVIEW_MARK);

/** what each comment of a work stands at: the agent's words, and the person's choice, which goes before a proposal */
export function fixRows(mr: Pick<MrWork, 'round' | 'fromTurn'>, turns: FixTurn[]): FixRow[] {
  // it was told to do it (Do what I chose), and the person has not chosen anew since
  const told = (n: number, turn: number) => mr.round.some(({ n: x, asked, pick }) => x === n && asked !== undefined && turn >= asked && !(pick && pick.turn > asked && turn >= pick.turn));
  const said = mrSays(turns.map((t) => t.answer), mr.fromTurn, told);
  return mr.round.map(({ pick, asked, given = mr.fromTurn, line: _line, ...c }) => {
    const a = said.get(c.n);
    // it was told to do it and says that it did not
    const refused = a?.do === false && asked !== undefined && a.turn >= asked && (a.report || a.turn === asked);
    // that is newer than the choice Do it. Skip stays the person's, with their reason – also an empty one –, whatever
    // the agent says of the comment later; so does a choice when a proposal is only repeated
    const mine = pick && !(pick.do && refused && a.turn >= pick.turn) ? pick : undefined;
    const doIt = mine ? mine.do : a?.do;
    const why = mine?.why ?? (a?.do === false && !(mine && a.turn >= mine.turn) ? a.why : undefined);
    /** … that it did it though it was not to; or that it is not done (yet): the person sees its words, and decides */
    const claims = (yes: boolean, since: number) => a?.claims?.done === yes && a.claims.turn >= since;
    // told to do it, and the turn came to its end without another word on it: done, as far as is known
    const done = doIt && asked !== undefined && ((a?.report && a.do) || (turns[asked]?.ok && !refused && !claims(false, asked)));
    const words = a?.says ?? a?.why;
    const heard = a !== undefined || done || !turns[given] || turns[given]!.running;
    return {
      ...c, ...(words ? { agent: words } : {}), ...(doIt === undefined ? {} : { do: doIt }), ...(doIt === false && why !== undefined ? { why } : {}), ...(done ? { done: true } : {}),
      ...(heard ? {} : { silent: true as const }), ...(pick && !pick.do && claims(true, pick.turn) ? { anyway: 'said' as const } : {}),
    };
  });
}

/** what a turn's change took out of a file (by the numbers the lines had) and what it put in; nothing when it left the file alone */
function changeOf(diff: string, path: string): { out: Map<number, string>; put: Set<string> } | undefined {
  const rows = diff.split('\n');
  const from = rows.findIndex((row, i) => row.trimEnd() === `--- a/${path}` && rows[i + 1]?.startsWith('+++ '));
  if (from < 0) return undefined;
  const out = new Map<number, string>();
  const put = new Set<string>();
  let at = 0;
  for (let i = from + 2; i < rows.length; i++) {
    const row = rows[i]!;
    // (the next file)
    if (row.startsWith('--- ') && rows[i + 1]?.startsWith('+++ ')) break;
    const hunk = /^@@ -(\d+)/.exec(row);
    if (hunk) at = Number(hunk[1]);
    else if (row.startsWith('+')) put.add(row.slice(1).trim());
    else if (row.startsWith('-')) out.set(at++, row.slice(1).trim());
    else if (row.startsWith(' ')) at++;
  }
  return { out, put };
}

/**
 * The agent changed the very line a comment on Skip is on. Told only where it is certain: by the first turn that changed
 * the file since the comment was handed over (after it the lines have other numbers), when that turn came after the choice
 * and the line was the one known then – and is not only somewhere else now.
 */
export function lineChanged(c: FixComment, turns: FixTurn[], from: number): boolean {
  const at = /^(.*):(\d+)$/.exec(c.where);
  const line = c.line?.trim();
  if (!at || !line || !c.pick || c.pick.do) return false;
  for (let i = c.given ?? from; i < turns.length; i++) {
    const change = changeOf(turns[i]!.diff?.() ?? '', at[1]!);
    if (change) return i >= c.pick.turn && change.out.get(Number(at[2])) === line && !change.put.has(line);
  }
  return false;
}

/** the answers a push writes: the commit on what was done, the reason on what is skipped; a comment with neither goes on waiting */
export const fixAnswers = (rows: FixRow[]): MrAnswer[] => rows.filter((r) => r.done || (r.do === false && r.why?.trim())).map((r) => ({ id: r.id, done: r.done === true, ...(r.done ? {} : { why: r.why!.trim() }) }));

/** what stands before the commit and before the person's reason, in the language the reviews are written in */
const ANSWER: Record<ReviewLanguage, { done: (commit: string) => string; not: string }> = {
  Turkish: { done: (commit) => `Yapıldı (${commit})`, not: 'Değiştirilmedi' },
  English: { done: (commit) => `Done in ${commit}`, not: 'Not changed' },
};

export class MrFixes {
  /** what is being done now for a merge request (its comments are on their way to a session), and what stops it */
  private readonly starting = new Map<string, { phase: string; ctl: AbortController; done: Promise<unknown> }>();

  constructor(private readonly deps: MrFixDeps) {}

  private git(): { kind: GitKind; cfg: GitLabConfig } {
    return activeGit(this.deps.config());
  }

  private api(signal?: AbortSignal): MrApi {
    const { kind, cfg } = this.git();
    return mrApi(kind, cfg, signal ? fetchUntil(this.deps.fetch ?? fetch, signal) : this.deps.fetch);
  }

  private word(): string {
    return requestName(this.git().kind);
  }

  /** the notes Kurultay wrote on a merge request here: not a reviewer's */
  answered(id: string): number[] {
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

  /** the work on a merge request, when there is one (`gone`: also one whose folder was taken away meanwhile) */
  private of(id: string, gone = false): (FixSession & { mr: MrWork }) | undefined {
    return this.deps.sessions().find((s): s is FixSession & { mr: MrWork } => s.mr?.id === id && (gone || MrFixes.there(s)));
  }

  private static there(s: FixSession): boolean {
    return !!s.mr && existsSync(join(s.project, '.git')) && existsSync(s.mr.home);
  }

  private open(id: string, ds: MrDiscussion[], mine: number[] = []): MrDiscussion[] {
    return mrRequests(ds, { seen: {}, mine: [...mine, ...this.answered(id)] }).filter((d) => !(d.resolvable && d.resolved) && !isSummary(d));
  }

  /** What Review shows of a merge request: the comments that wait, the work on them, and what is being done. `mine`: notes Kurultay wrote elsewhere. */
  view(id: string, ds: MrDiscussion[], mine: number[] = []): { waiting: string[]; phase?: string; stopping?: true; work?: { session: string; dir: string; rows: FixRow[]; running: boolean; todo: number; sent?: true } } {
    const s = this.of(id);
    const inWork = new Set(s?.mr.round.map((r) => r.id));
    const start = this.starting.get(id);
    const rows = s ? fixRows(s.mr, s.turns).map((r, i) => (r.anyway || !lineChanged(s.mr.round[i]!, s.turns, s.mr.fromTurn) ? r : { ...r, anyway: 'line' as const })) : [];
    return {
      waiting: this.open(id, ds, mine).map((d) => d.id).filter((d) => !inWork.has(d)),
      ...(start ? { phase: start.phase } : {}),
      ...(start?.ctl.signal.aborted ? { stopping: true as const } : {}),
      ...(s ? { work: { session: s.id, dir: s.project, rows, running: s.running, todo: rows.filter((r) => r.do && !r.done).length, ...(s.mr.sent ? { sent: true as const } : {}) } } : {}),
    };
  }

  /** the comments are on their way to the agent (Fix with AI was pressed) */
  isStarting(id: string): boolean {
    return this.starting.has(id);
  }

  /** the works on merge requests now, for the list of all work */
  now(): Array<{ id: string; iid: number; project: string; title: string; session: string }> {
    return this.deps.sessions().filter((s) => MrFixes.there(s)).map((s) => ({ id: s.mr!.id, iid: s.mr!.iid, project: s.mr!.project, title: s.mr!.title, session: s.id }));
  }

  /** what a push of this work answers: the reasons, and what was done – which only a commit can say */
  decided(session: string): { answers: MrAnswer[]; needsCommit: boolean; todo: number } {
    const s = this.session(session);
    const rows = fixRows(s.mr, s.turns);
    const answers = fixAnswers(rows);
    return { answers, needsCommit: !s.mr.sent && answers.some((x) => x.done), todo: rows.filter((r) => (r.do ?? true) && !r.done).length };
  }

  /** the comments of a work and what each stands at */
  rows(session: string): { rows: FixRow[] } {
    const s = this.session(session);
    return { rows: fixRows(s.mr, s.turns) };
  }

  /** the commits of the work: all of them come after what the server had */
  async counts(root: string, mr: MrWork): Promise<{ commits: number; unsent: number; pushed: boolean }> {
    const n = Number((await new GitRepo(root).git(['rev-list', '--count', `${mr.start}..HEAD`], { allowFail: true })).stdout.trim()) || 0;
    return { commits: n, unsent: n, pushed: true };
  }

  /** The merge request, its waiting comments, and the repositories: the one it is in and the one of its branch. */
  private async read(id: string, signal: AbortSignal) {
    const { projectId, iid } = parseReviewId(id);
    const c = this.api(signal);
    const { kind, cfg } = this.git();
    const mr = await c.detail(projectId, iid);
    if (mr.state && mr.state !== 'opened') throw new Error(`the ${this.word()} is ${mr.state} – nothing more goes to it`);
    const taken = new Set(this.of(id)?.mr.round.map((r) => r.id));
    const all = this.open(id, await c.discussions(projectId, iid));
    const ds = all.filter((d) => !taken.has(d.id));
    const target = await c.project(projectId);
    const source = mr.sourceProjectId === undefined ? target : await c.project(mr.sourceProjectId).catch((e: unknown) => {
      signal.throwIfAborted();
      throw new Error(`the ${this.word()} comes from a fork your token cannot read (${errorMessage(e).slice(0, 160)}) – its branch can only be changed by who has access to it`);
    });
    // the configured repository's address when it is this one (its protocol and address are the person's choice)
    const urlOf = (p: { path: string; httpUrl: string }) => {
      if (cfg.repo && sameRepo(kind, cfg.repo, { path: p.path, urls: [p.httpUrl] }, serverOf(kind, cfg))) return cfg.repo;
      if (!p.httpUrl) throw new Error(`${hostName(kind)} gave no address to clone ${p.path} from`);
      return p.httpUrl;
    };
    return { mr, ds, held: all.length - ds.length, target: { ...target, url: urlOf(target) }, source: { ...source, url: urlOf(source) }, kind, cfg };
  }

  /** the project's folder that is open here: one with the branch's own repository before one with only its target's */
  private async place(r: Awaited<ReturnType<MrFixes['read']>>): Promise<Place | undefined> {
    let other: Place | undefined;
    const all = this.deps.projects().filter((path) => existsSync(join(path, '.git')));
    for (const [path, remotes] of await Promise.all(all.map(async (p) => [p, await remotesOf(p)] as const))) {
      const at = (p: { path: string; httpUrl: string; sshUrl: string; url: string }) => remotes.find((x) => sameRepo(r.kind, x.url, { path: p.path, urls: [p.url, p.httpUrl, p.sshUrl] }, serverOf(r.kind, r.cfg)))?.name;
      const remote = at(r.source);
      if (remote) return { path, remote };
      if (at(r.target)) other ??= { path };
    }
    return other;
  }

  /**
   * Every waiting comment goes to the merge request's work: the one there is, else a new one in a work tree of its
   * branch. `stopped`: Stop was pressed before the agent got them – they wait on, and nothing of the start is left.
   */
  async start(id: string): Promise<{ session: string; comments: number } | { stopped: true }> {
    if (this.starting.has(id)) throw new Error(`the comments of this ${this.word()} are on their way to the agent already`);
    const now = { phase: 'Reading the comments', ctl: new AbortController(), done: Promise.resolve() as Promise<unknown> };
    this.starting.set(id, now);
    this.deps.changed(id);
    const { signal } = now.ctl;
    const done = this.handOver(id, signal, (text) => {
      now.phase = text;
      this.deps.changed(id);
    }).catch((e: unknown) => {
      if (signal.aborted) return { stopped: true as const };
      throw e;
    }).finally(() => {
      this.starting.delete(id);
      this.deps.changed(id);
    });
    now.done = done.catch(() => undefined);
    return done;
  }

  /** Stop while the comments are on their way to the agent (nothing on its way: at once). Ends when nothing of it is left. */
  async stopStart(id: string): Promise<{ ok: boolean }> {
    const now = this.starting.get(id);
    if (!now) return { ok: false };
    now.ctl.abort(new Error('stopped by you'));
    this.deps.changed(id);
    await now.done;
    return { ok: true };
  }

  /** the app closes: what is on its way to an agent stops, and a half-made work tree goes */
  async dispose(): Promise<void> {
    const all = [...this.starting.values()];
    for (const x of all) x.ctl.abort(new Error('Kurultay was closed'));
    await Promise.all(all.map((x) => x.done));
  }

  private async handOver(id: string, signal: AbortSignal, phase: (text: string) => void): Promise<{ session: string; comments: number }> {
    /** a work tree made for it, and the repository it is of */
    const made: { dir?: string; home?: string } = {};
    try {
      const r = await this.read(id, signal);
      const had = this.of(id);
      if (!r.ds.length) throw new Error(r.held ? 'the comments are with the agent already – choose what to do with each' : `no comment waits on the ${this.word()}`);
      if (had?.running) throw new Error('the agent is working on this – wait for it to finish, or stop it, then Fix with AI');
      let at: Place | undefined = had ? { path: had.mr.home, ...(await abortable(this.remoteOf(had.mr.home, r.source.url), signal)) } : await abortable(this.place(r), signal);
      if (!at) {
        phase(`Downloading ${r.target.path}`);
        const path = await this.deps.clone({ path: r.target.path || r.mr.project, url: r.target.url }, signal);
        at = { path, ...(r.source.url === r.target.url ? { remote: 'origin' } : {}) };
      }
      phase(`Fetching ${r.mr.sourceBranch}`);
      signal.throwIfAborted();
      // (its folder was taken away: what is left of that work goes, and the comments with it)
      const lost = had ? undefined : this.of(id, true);
      if (lost) await this.deps.end(lost.id);
      const { dir, sha } = await this.deps.alone(at.path, () => this.tree(r, at!.path, at!.remote, signal, made), signal);
      const issue = await abortable(this.deps.issueOf(r.mr.webUrl).catch(() => undefined), signal);
      const old = had?.mr;
      const round = old && old.start !== sha ? old.round.map(withoutLine) : [...(old?.round ?? [])];
      // a number is given once: a comment that was answered is gone from the round, and what the agent said of it is not
      const from = Math.max(0, ...round.map((x) => x.n), ...(had?.turns ?? []).flatMap((t) => [...(t.text ?? '').matchAll(/^## Comment (\d{1,4}) on /gm)].map((m) => Number(m[1]))));
      const mine = new Set(this.answered(id));
      const given = had?.turns.length ?? 0;
      // the files that are as they were when their comment was written: only there its line is the line of that number
      const same = new Set<MrDiscussion>();
      for (const d of r.ds) if (d.path && d.line && d.sha && !(await git(dir, ['--literal-pathspecs', 'diff', '--quiet', d.sha, '--', d.path], undefined, undefined, signal)).code) same.add(d);
      const parts = r.ds.map((d, i) => {
        const note = d.notes[0]!;
        const code = codeAt(dir, d);
        const line = same.has(d) ? /^» *\d+ \| (.*)$/m.exec(code ?? '')?.[1] : undefined;
        round.push({ id: d.id, n: from + i + 1, where: mrWhere(d), text: note.body.replace(/\s+/g, ' ').slice(0, 400), by: note.author.name || note.author.username || 'Reviewer', given, ...(line?.trim() ? { line } : {}) });
        return mrCommentText(d, mine, '', from + i + 1, code);
      });
      const about = [`## The ${this.word()}`, `${r.mr.project}!${r.mr.iid}: ${r.mr.title}`, `By ${r.mr.author.name || r.mr.author.username}, ${r.mr.sourceBranch} → ${r.mr.targetBranch}. This folder has its branch. Do not commit or push: I do it when I have looked at the changes.`, ...(r.mr.description.trim() ? [r.mr.description.trim().slice(0, 3000)] : [])].join('\n');
      const why = issue ? [`## The Jira issue it is for\n${issue.key}: ${issue.summary}${issue.description.trim() ? `\n\n${issue.description.trim().slice(0, 6000)}` : ''}`] : [];
      const work: MrWork = {
        id, iid: r.mr.iid, project: r.mr.project, title: r.mr.title, webUrl: r.mr.webUrl, author: r.mr.author.name || r.mr.author.username, branch: r.mr.sourceBranch, target: r.mr.targetBranch,
        home: at.path, url: r.source.url, start: sha,
        round,
        ...(old?.sent ? { sent: old.sent } : {}),
        fromTurn: old?.round.length ? old.fromTurn : given,
      };
      const session = this.deps.tell({ ...(had ? { session: had.id } : {}), dir, title: `!${r.mr.iid} ${r.mr.title}`, text: [MR_REVIEW_NOTE, about, ...why, ...parts].join('\n\n'), mr: work });
      return { session, comments: r.ds.length };
    } catch (e) {
      // stopped: the work tree made for it goes again (one that was there stays as it is)
      const { dir, home } = made;
      if (signal.aborted && dir && home) await this.deps.alone(home, () => this.away(dir, home, signal)).catch(() => undefined);
      throw e;
    }
  }

  /** The person's choice for a comment: do it, or skip it with the reason that is written on it. */
  choose(id: string, comment: string, o: { do?: boolean; why?: string }): { rows: FixRow[] } {
    const s = this.need(id);
    if (s.running) throw new Error('the agent is working – wait for it to finish, or stop it, then choose');
    const c = s.mr.round.find((x) => x.id === comment);
    if (!c) throw new Error('this comment is not with the agent – Fix with AI hands it over');
    const now = fixRows(s.mr, s.turns).find((x) => x.id === comment)!;
    const why = o.why ?? c.pick?.why;
    const pick = { do: o.do ?? now.do ?? o.why === undefined, ...(why === undefined ? {} : { why: why.trim() }), turn: s.turns.length };
    const put = (p: typeof pick) => ({ ...s.mr, round: s.mr.round.map((x) => (x.id === comment ? { ...x, pick: p } : x)) });
    let mr = put(pick);
    // (Skip with nothing written: the reason the agent gave stands in the box now – this one, or none, is the person's from here on)
    if (!pick.do && why === undefined) mr = put({ ...pick, why: fixRows(mr, s.turns).find((x) => x.id === comment)!.why ?? '' });
    this.deps.update(s.id, mr);
    this.deps.changed(id);
    return { rows: fixRows(mr, s.turns) };
  }

  /** "Do what I chose": what the agent is told – the comments to do, and the ones to leave. The choices are the person's from now on. */
  chosen(id: string): { session: string; text: string; comments: number } {
    const s = this.need(id);
    if (s.running) throw new Error('the agent is working – wait for it to finish, or stop it');
    const rows = fixRows(s.mr, s.turns);
    const todo = rows.filter((r) => r.do && !r.done);
    if (!todo.length) throw new Error('no comment is on Do it – choose what the agent should do');
    const name = (r: FixRow) => `- Comment ${r.n} (${r.where}): ${r.text.slice(0, 160)}`;
    const leave = rows.filter((r) => r.do === false);
    const text = [
      '# What I chose', 'Do these comments, and only these:', ...todo.map(name),
      ...(leave.length ? ['', 'Leave these as they are:', ...leave.map((r) => `${name(r)}${r.why ? ` – my reason: ${r.why}` : ''}`)] : []),
      '', 'Do not commit or push: I do it when I have looked at the changes.',
      'End your answer with one line for each comment you were to do: "Comment n: done", or "Comment n: not done – <why>".',
    ].join('\n');
    const turn = s.turns.length;
    // (a proposal the person let stand is their choice now: what the agent says of it later does not turn it)
    this.deps.update(s.id, { ...s.mr, round: s.mr.round.map((c) => {
      const r = rows.find((x) => x.id === c.id)!;
      if (r.do === undefined) return c;
      return { ...c, pick: { do: r.do, ...(r.do ? {} : { why: r.why ?? '' }), turn }, ...(todo.includes(r) ? { asked: turn } : {}) };
    }) });
    return { session: s.id, text, comments: todo.length };
  }

  private need(id: string): FixSession & { mr: MrWork } {
    const s = this.of(id);
    if (!s) throw new Error(`nobody works on the comments of this ${this.word()} – Fix with AI starts it`);
    return s;
  }

  /**
   * git over the network: at the server's address with the token of Settings › Git first, then – when that is refused –
   * by the folder's own remote with the person's own credentials (an SSH key, a credential manager).
   */
  private async net(dir: string, url: string, remote: string | undefined, args: (where: string) => string[], signal?: AbortSignal) {
    const first = await new GitRepo(dir, this.git().cfg, signal).git(args(url), { allowFail: true, timeoutMs: 30 * 60_000 });
    if (!first.code || !remote) return first;
    const own = await new GitRepo(dir, {}, signal).git(args(remote), { allowFail: true, timeoutMs: 120_000 });
    return own.code ? first : own;
  }

  /** the branch as the server has it now, in the folder's repository (a ref of Kurultay's own: no branch moves) */
  private async fetchBranch(dir: string, mr: Pick<MergeRequestInfo, 'iid' | 'sourceBranch'>, url: string, remote: string | undefined, signal?: AbortSignal): Promise<string> {
    const ref = `refs/kurultay/mr-fix/${mr.iid}`;
    const r = await this.net(dir, url, remote, (at) => ['fetch', '--quiet', '--no-tags', at, `+refs/heads/${mr.sourceBranch}:${ref}`], signal);
    if (r.code) throw new Error(`${mr.sourceBranch} could not be read from the server: ${firstLine(r)}`);
    return (await new GitRepo(dir, {}, signal).git(['rev-parse', ref])).stdout.trim();
  }

  private async inside(repo: GitRepo, a: string, b: string): Promise<boolean> {
    return (await repo.git(['merge-base', '--is-ancestor', a, b], { allowFail: true })).code === 0;
  }

  /** A work tree of the repository on the branch's commit (no branch of its own: yours can stay checked out). */
  private async tree(r: Awaited<ReturnType<MrFixes['read']>>, home: string, remote: string | undefined, signal: AbortSignal, made: { dir?: string; home?: string }): Promise<{ dir: string; sha: string }> {
    const sha = await this.fetchBranch(home, r.mr, r.source.url, remote, signal);
    const { dir, there } = await this.room(home, `${projectSlug(home)}-${r.mr.iid}`, basename(r.target.path) || basename(home), signal);
    const repo = new GitRepo(home, {}, signal);
    if (there) {
      // it goes on as it is; brought up to the server's when nothing of it is lost
      const tree = new GitRepo(dir, {}, signal);
      const head = (await tree.git(['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim();
      if (head && head !== sha && (await this.inside(tree, head, sha))) await tree.git(['merge', '--quiet', '--ff-only', sha], { allowFail: true });
    } else {
      Object.assign(made, { dir, home });
      const add = await repo.addTree(dir, ['--force', '--detach', dir, sha], { allowFail: true });
      if (add.code) throw new Error(`could not make a work tree of ${basename(home)}: ${firstLine(add)}`);
      await new GitRepo(dir, r.cfg, signal).submodules();
      copySharedState(stateDirFor(home), stateDirFor(dir), ['rules', 'skills']);
    }
    return { dir, sha };
  }

  /**
   * The folder of a merge request's work tree: the one there is, else a new one. What an ended work left of it (a
   * program had it open when it was taken away) goes first – or stays, as one git does not know any more, and another
   * folder is taken.
   */
  private async room(home: string, of: string, name: string, signal: AbortSignal): Promise<{ dir: string; there: boolean }> {
    for (let n = 1; ; n++) {
      const dir = join(treesDir(), n > 1 ? `${of}-${n}` : of, name);
      // (one that was cut off in its making is none: every file git had not written yet would look deleted)
      const whole = await new GitRepo(home, {}, signal).hasTree(dir).catch(() => undefined);
      signal.throwIfAborted();
      if (whole) {
        if (!(await new GitRepo(dir, {}, signal).git(['rev-parse', '--verify', '-q', 'HEAD'], { allowFail: true })).code) return { dir, there: true };
      } else if (whole === false && (!existsSync(dir) || (await removeSoon(dirname(dir), kurultayHome()).then(() => true, () => false)))) return { dir, there: false };
    }
  }

  private session(id: string): FixSession & { mr: MrWork } {
    const s = this.deps.sessions().find((x) => x.id === id);
    if (!s?.mr) throw new Error('this session does not work for a merge request');
    if (!existsSync(join(s.project, '.git'))) throw new Error(`${s.project} is no longer there`);
    return s as FixSession & { mr: MrWork };
  }

  /** Before a push: the merge request is open, and commits others pushed meanwhile are in the work. Where the push goes. */
  async ready(session: string, commits: boolean): Promise<{ at: string; branch: string; changed: string[] }> {
    const s = this.session(session);
    const { mr } = s;
    const { projectId, iid } = parseReviewId(mr.id);
    const now = await this.api().detail(projectId, iid);
    if (now.state && now.state !== 'opened') throw new Error(`the ${this.word()} is ${now.state} – nothing was sent`);
    const { remote } = await this.remoteOf(s.project, mr.url);
    const at = remote ?? mr.url;
    if (!commits) return { at, branch: mr.branch, changed: [] };
    const sha = await this.fetchBranch(s.project, { iid, sourceBranch: mr.branch }, mr.url, remote);
    const why = await takeIn(s.project, sha, `Merge branch '${mr.branch}' of origin`);
    if (why) throw new Error(`${mr.branch} has new commits on the server that do not go together with yours: ${why}. Nothing was sent – ask the agent to merge refs/kurultay/mr-fix/${iid} into the work, commit, then Push again`);
    // (what others pushed is on the server: it is no commit of this work)
    this.deps.update(session, { ...mr, start: sha, ...(sha === mr.start ? {} : { round: mr.round.map(withoutLine) }) });
    const changed = (await new GitRepo(s.project).git(['diff', '--name-only', sha, 'HEAD'])).stdout.split('\n').filter(Boolean);
    return { at, branch: mr.branch, changed };
  }

  /** The commits are on the server: a failed answer after it does not send them again. */
  async pushed(session: string): Promise<string> {
    const s = this.session(session);
    const start = (await new GitRepo(s.project).git(['rev-parse', 'HEAD'])).stdout.trim();
    const { remote } = await this.remoteOf(s.project, s.mr.url);
    // (what the server has, as the folder's own remote shows it)
    if (remote) await new GitRepo(s.project).git(['update-ref', `refs/remotes/${remote}/${s.mr.branch}`, start], { allowFail: true });
    this.deps.update(session, { ...s.mr, start, sent: start });
    return start;
  }

  /**
   * Each comment is answered as decided. A comment to be done yet, or not decided, stays with the work, as one the
   * server did not take does; one that is skipped without a reason waits on the merge request again. `open`: what is left.
   */
  async answer(session: string, changed: string[], given?: MrAnswer[]): Promise<{ answered: string[]; open: number; failed: string[] }> {
    const s = this.session(session);
    const mr = { ...s.mr };
    const rows = fixRows(mr, s.turns);
    const says = (given ?? fixAnswers(rows)).filter((a) => a.done || a.why?.trim());
    const { projectId, iid } = parseReviewId(mr.id);
    const c = this.api();
    const words = ANSWER[reviewLanguage(this.deps.config().review?.language)];
    const done = `${words.done((mr.sent ?? mr.start).slice(0, 8))}${changed.length ? `: ${changed.slice(0, 10).map((f) => `\`${f}\``).join(', ')}${changed.length > 10 ? ` (+${changed.length - 10})` : ''}` : ''}.`;
    const failed: string[] = [];
    const answered: string[] = [];
    const keep = new Set(rows.filter((r) => !says.some((a) => a.id === r.id) && (r.do === undefined || r.do)).map((r) => r.id));
    for (const a of says) {
      try {
        const n = await c.reply(projectId, iid, a.id, `${a.done ? done : `${words.not}: ${a.why!.trim()}`}\n\n${ANSWER_MARK}`);
        if (n.id) this.keepAnswer(mr.id, n.id);
        answered.push(a.id);
      } catch (e) {
        keep.add(a.id);
        failed.push(errorMessage(e).slice(0, 200));
      }
    }
    mr.round = mr.round.filter((r) => keep.has(r.id));
    if (!mr.round.length) {
      mr.fromTurn = s.turns.length;
      delete mr.sent;
    }
    this.deps.update(session, mr);
    this.deps.changed(mr.id);
    return { answered, open: mr.round.length, failed };
  }

  /** the answers the person gave in the window, checked against the comments of the work */
  given(session: string, answers: MrAnswer[], commits: boolean): MrAnswer[] {
    const { mr } = this.session(session);
    const odd = answers.filter((a) => !mr.round.some((c) => c.id === a.id));
    if (odd.length) throw new Error(`not among the comments of this work: ${odd.map((a) => a.id).slice(0, 5).join(', ')}`);
    if (!commits && !mr.sent && answers.some((a) => a.done)) throw new Error('"Done" names the commit it was done in – commit the changes first');
    return answers;
  }

  private async remoteOf(dir: string, url: string): Promise<{ remote?: string }> {
    const { kind, cfg } = this.git();
    let path = '';
    try {
      path = repoPathOf(kind, url, cfg.url).path;
    } catch {
      /* not a server's address: compared as it is */
    }
    const remote = (await remotesOf(dir)).find((x) => sameRepo(kind, x.url, { path, urls: [url] }, serverOf(kind, cfg)))?.name;
    return remote ? { remote } : {};
  }

  /** what a work's tree has that is not on the server (undefined: nothing – it can go) */
  async unsent(s: { project: string; mr?: MrWork }): Promise<string | undefined> {
    if (!s.mr || !existsSync(join(s.project, '.git'))) return undefined;
    const files = (await this.deps.files(s.project)).length;
    const n = (await this.counts(s.project, s.mr)).unsent;
    return files || n ? [files ? `${plural(files, 'file')} not committed` : '', n ? `${plural(n, 'commit')} not pushed` : ''].filter(Boolean).join(', ') : undefined;
  }

  /** The work tree of a work that ended (`force`: with what is only in it, the person said so). Its path when it is still there. */
  async drop(s: { project: string; mr?: MrWork }, force = false): Promise<string | undefined> {
    if (!s.mr || !existsSync(s.project)) return undefined;
    if (!force && (await this.unsent(s))) return s.project;
    await this.away(s.project, s.mr.home);
    return existsSync(s.project) ? s.project : undefined;
  }

  /** a work tree goes, and the repository it is of (`home`) forgets it (after a stop: when git comes back in a moment) */
  private async away(dir: string, home: string, signal?: AbortSignal): Promise<void> {
    // (out of the way at once, deleted in the background: Windows takes its time over a large one)
    // (a program has it open: what is left of it is no work tree)
    await removeSoon(dirname(dir), kurultayHome()).catch(() => rm(join(dir, '.git'), { force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined));
    await new GitRepo(home, {}, signal).forgetTree(dir);
  }
}
