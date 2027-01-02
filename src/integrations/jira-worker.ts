import { prepareSubmodules, writeSubmoduleState } from '../analyze/submodules.js';
import { removeSoon, TRASH } from '../util/remove.js';
import { createHash } from 'node:crypto';
import { keepEncoding } from '../agents/encoding-guard.js';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { readHeld, writeFileAtomic } from '../util/replace-file.js';
import { basename, dirname, join, resolve } from 'node:path';
import { Inbox, type WorkSnapshot } from './inbox.js';
import { onlyComments } from './comment-only.js';
import { looksLikeScratch } from './scratch.js';
import { safeRelPath } from '../util/paths.js';
import { createApp } from '../app.js';
import { activeGit, kurultayHome, loadConfig, projectSlug, type GitKind, type GitLabConfig, type JiraConfig } from '../config.js';
import { LlmError } from '../llm/types.js';
import type { VerifyResult } from '../analyze/verify.js';
import { copyTree } from '../util/fs-copy.js';
import { abortable, abortAfter, abortLater, errorMessage, fetchUntil, KeyedQueue, sleep } from '../util/async.js';
import { cutAt, plural } from '../util/text.js';
import { gitNow } from '../util/git-again.js';
import { gitDirOf, nothingOpen, openWork } from '../util/git-process.js';
import { mainRemote } from '../util/git-remote.js';
import { branchName, cloneFolder, commitHeader, COMMIT_TYPES, conventionalMessage, describeWork, GitRepo, headerOf, projectOf, repoSlug, sharedBranch, type MergeRequest } from './gitlab.js';
import { CI_FAILED, CiUnavailable, ciFixRequest, classifyJob, RUNNING } from './gitlab-ci.js';
import { type MrDiscussion } from './gitlab-mr.js';
import { ciApi, mrApi, openRequest, repoPathOf, requestName, serverOf, type CiApi, type MrApi } from './git-host.js';
import { filesIn, markOf, removeAttachment, replaceMarks, spelled, titleOf } from '../attachments/store.js';
import { SkillRegistry, stageGuidance } from '../skills/skills.js';
import { plainLine, type JiraLineKind } from './jira-progress.js';
import { attachmentsOf, filesText, readIssueFiles, withoutFiles, type KeptFiles, type ReadFiles, type SeePicture } from './jira-files.js';
import { descriptionChange, JiraClient, repoFor, requestOf, targetBranchFor, taskOf, type JiraComment, type JiraFile, type JiraIssue } from './jira.js';

/**
 * `kurultay jira`: the issues assigned to the user whose description mentions @kurultay are
 * done one after another – the repository is cloned once, every issue gets a work tree of its
 * own on its branch, the usual Kurultay run, commit, push, merge request, and the merge
 * request link as a comment on the issue. With `watch` it looks again every few minutes.
 *
 * While an issue is being worked on, Jira is asked every jira.pollSeconds whether its
 * description changed or a new comment mentions @kurultay; the change goes to the running
 * agent at once, and so do files attached to it meanwhile. After the merge request, the same two ways ask for more: the work goes on on
 * the issue's branch and the merge request is updated. When no model answers, Kurultay keeps
 * trying for jira.maxWaitMinutes, then comments, moves on and comes back to the issue later –
 * from where it stopped (its work tree, the files written so far and the todo list are kept).
 *
 * After the merge request is opened (with the token), every pass also reads its comments: an
 * unresolved thread – or a plain comment with the mention – is a request for the same branch.
 * The thread is answered afterwards, and resolved when a commit addressed it.
 */

/** What a run gets from the Jira worker. */
export interface IssueRunContext {
  /** the issue worked on */
  key: string;
  signal: AbortSignal;
  /** changes of the issue while the run is going */
  inbox: Inbox;
  /** what is asked for beside the issue itself: what it said since the work last ended, and says while it goes on */
  asked: () => string[];
  /** progress after every agent step */
  onCheckpoint: (s: WorkSnapshot) => void;
  /** the run tells how to find out since when no model has answered */
  watchOutage: (since: () => number | undefined) => void;
  /** keep trying this long when no model answers */
  maxWaitMs: number;
  /** longest pause between two tries */
  retryMs: number;
  /** the repository's shared clone (at the target branch) and its project folder: the analysis is made there */
  project?: { clone: string; dir: string; target: string; local?: boolean };
  /** In project: the folder was on this branch (the person's other work) and was switched to the issue's for this run */
  switchedFrom?: string;
}

/** What a run of an issue's work gives back. */
export interface IssueRunReport {
  status: 'completed' | 'incomplete' | 'failed' | 'dry-run' | 'cancelled';
  /** files the work changed in the work tree */
  changedFiles: string[];
  /** the last build and tests, when the run made them */
  finalVerify?: VerifyResult;
  reportPath: string;
  /** the work found nothing to change: why */
  noChange?: string;
  /** why the work did not end (an agent that stopped before it was done) */
  error?: string;
  /** Manual, handed on: what was asked for and the conversation never had – nobody did it; the next Run has it */
  left?: string[];
  /**
   * Manual, Create merge request: the commits of the work, made by the person, are on this branch (`pushed`: on the
   * server too) – its merge request is opened and written on the issue. `from`: the commit they come after. What is
   * not committed stays in the folder.
   */
  hand?: { branch: string; target?: string; from?: string; pushed?: boolean; /** what the server said to that push: its merge request */ url?: string };
  /** Manual, Finish: the work is closed as it stands (nothing is committed or pushed), with a comment that says where it is */
  close?: {
    /** the commit the work's own come after (none: where the worker saw it begin) */
    from?: string;
    /** its branch, and the one that goes into */
    branch?: string;
    target?: string;
    /** the branch it started from; `stay`: its commits stay there */
    home?: string;
    stay?: boolean;
    /** its merge request that is open (also one somebody opened on the server) */
    mr?: string;
  };
}

export interface JiraRunOptions {
  /** Kurultay config file with the models, jira and gitlab (default: the normal lookup) */
  config?: string;
  watch?: boolean;
  /** minutes between two looks in watch mode (default jira.intervalMinutes, 5) */
  intervalMinutes?: number;
  /** only list what would be done */
  dryRun?: boolean;
  /** only this issue (e.g. ABC-123) */
  issue?: string;
  /**
   * an issue assigned to the user that was never worked on is taken only when it is handed over:
   * asked for (`issue`: the desktop app's Run and queue, `kurultay jira --issue`), or this says so
   * (`kurultay jira --all`: every one)
   */
  handedOver?: (key: string) => boolean;
  /** every line of progress, with its kind (heading, step, warning…) for the display */
  onProgress?: (line: string, kind: JiraLineKind) => void;
  signal?: AbortSignal;
  /**
   * the desktop app: the repository and the target branch are the ones chosen in its window (`readChoice`). What the
   * description says of them, jira.repos, gitlab.repo and gitlab.targetBranch are not used.
   */
  chosenPlace?: boolean;
  /**
   * goals the user adds in the app on top of the issue: `pending` are not handed over yet; `take`
   * marks them handed to the agent; `done` when the issue's work ends (they were worked on – but for these requests:
   * nobody did them, a note among them is pending again)
   */
  goals?: { pending: (key: string) => string[]; take: (key: string) => void; done: (key: string, not: string[]) => void };
  /** for tests */
  fetch?: typeof fetch;
  home?: string;
  /** the run of one issue's work by the chosen agent */
  run: (root: string, task: string, ctx: IssueRunContext) => Promise<IssueRunReport>;
  /** issues a pass leaves alone unless it is for them (`issue`): the ones worked on with the person (manual) */
  skip?: (key: string) => boolean;
  /** makes a picture attached to an issue ready for a model (the app's window; none: it goes as it is) */
  see?: SeePicture;
  /** a merge request's branch was pushed, to this commit */
  pushed?: (mr: string, sha: string) => void;
  /** nobody goes on with the conversation of a work (the command line): the files of the issue go when it ends */
  filesGo?: boolean;
  /** the notes Kurultay wrote on a merge request beside the ones of its issue (Fix with AI in Review): never read as requests */
  answered?: (id: string) => number[];
}

type Status = 'merge-request' | 'no-change' | 'failed' | 'no-repo' | 'working' | 'waiting' | 'cleaned' | 'merged';

/**
 * Where an issue's work is done, as the person chose it when they handed it over (Run): a
 * repository of the git server and its target branch (cloned by Kurultay), or a folder on this
 * computer that is a git repository – the work is done in it, on the issue's branch, and goes to
 * its remote as a merge request.
 */
/** local: in a work tree of the folder's repository (git worktree), or – inPlace – in the folder itself, on its branch */
export type IssueSource = { kind: 'git'; repo: string; target: string } | { kind: 'local'; dir: string; inPlace?: boolean };

/** How the person had it done: by itself to the merge request (auto), or with them in a conversation (manual). */
export type IssueMode = 'auto' | 'manual';

/** an issue's model chosen as Auto: also when the settings name one for the Jira work */
export const AUTO_MODEL = 'auto';

/** the model an issue's work is to run on: the one chosen for it, else the one of the settings; undefined: Auto */
export function modelFor(chosen: string | undefined, setting: string | undefined): string | undefined {
  if (chosen === AUTO_MODEL) return undefined;
  return chosen || setting || undefined;
}

export interface IssueChoice {
  source: IssueSource;
  mode: IssueMode;
  /** manual: the conversation of the work */
  session?: string;
  /** In project: the branch the folder was on when the work was last done there */
  on?: string;
  /** the branch the person gave the work, asked at its first commit: not asked again while the work is on it */
  named?: string;
  /** … a new one: the branch it was made from */
  from?: string;
  /** the person's answer at the first commit: the commits stay on this branch, the one the work started from, and go straight to it – or, with `into`, it is the person's own and its merge request goes there */
  stay?: string;
  /** the branch its merge request goes into, when it is another one than the work started from */
  into?: string;
  /** the app took it from what the issue said when it was worked on: the command line goes on reading the issue */
  said?: true;
  at: string;
}

/** the choices of the issues, kept beside their state (the desktop app writes them when the person hands one over) */
/**
 * The issues' state file. One that cannot be read (cut by a crash of an older version, edited by hand) is kept beside
 * it as jira-state.json.broken-<time> before it is written anew – not lost with everything in it. One that another
 * program has for itself is not such a one: that is an error.
 */
export function readStateFile(f: string): StateFile {
  const text = readHeld(f);
  if (text === undefined) return { issues: {} };
  try {
    const st = JSON.parse(text) as StateFile;
    if (st && typeof st === 'object' && !Array.isArray(st)) return { ...st, issues: st.issues && typeof st.issues === 'object' ? st.issues : {} };
  } catch {
    /* kept below */
  }
  try {
    copyFileSync(f, `${f}.broken-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  } catch {
    /* nowhere to keep it */
  }
  return { issues: {} };
}

/** the branch of its own the person gave an issue's work (none: not said yet, or its commits stay on the one it started from) */
export const givenBranch = (c: IssueChoice | undefined): string | undefined => (c?.named === c?.stay ? undefined : c?.named);

export function readChoice(key: string, home = kurultayHome()): IssueChoice | undefined {
  try {
    return (JSON.parse(readHeld(join(home, 'jira-state.json')) ?? '{}') as StateFile).choices?.[key];
  } catch {
    return undefined;
  }
}

export function saveChoice(key: string, choice: IssueChoice | undefined, home = kurultayHome()): void {
  const f = join(home, 'jira-state.json');
  const st = readStateFile(f);
  st.choices = { ...(st.choices ?? {}) };
  if (choice) st.choices[key] = choice;
  else delete st.choices[key];
  mkdirSync(home, { recursive: true });
  writeFileAtomic(f, JSON.stringify(st, null, 2));
}

/** the model chosen for an issue – also before it was ever run (no place chosen yet); none: the one of the settings */
export function readModel(key: string, home = kurultayHome()): string | undefined {
  try {
    return (JSON.parse(readHeld(join(home, 'jira-state.json')) ?? '{}') as StateFile).models?.[key];
  } catch {
    return undefined;
  }
}

export function saveModel(key: string, model: string | undefined, home = kurultayHome()): void {
  const f = join(home, 'jira-state.json');
  const st = readStateFile(f);
  st.models = { ...(st.models ?? {}) };
  if (model) st.models[key] = model;
  else delete st.models[key];
  mkdirSync(home, { recursive: true });
  writeFileAtomic(f, JSON.stringify(st, null, 2));
}

/** a Run that has begun, or why it ended before the issue had a record of it (none: it is not one any more) */
export function saveBegun(key: string, begun: RunBegun | undefined, home = kurultayHome()): void {
  const f = join(home, 'jira-state.json');
  const st = readStateFile(f);
  if (!begun && !st.begun?.[key]) return;
  st.begun = { ...(st.begun ?? {}) };
  if (begun) st.begun[key] = begun;
  else delete st.begun[key];
  mkdirSync(home, { recursive: true });
  writeFileAtomic(f, JSON.stringify(st, null, 2));
}

/** the issues worked on now, by their repository (its clone, or the person's folder) */
const working = new Map<string, Set<string>>();
/** what touches a repository itself – a fetch, a new work tree, a push – one at a time per repository */
const repoTurns = new KeyedQueue();

/** Handing the work on (merge request, comment, status) may still take this long after a stop that comes in the middle of it. */
const HAND_ON_MS = 5000;
/** In project: how long the look at what a stopped or failed run left in the folder may take (a large one, a slow disk). */
const LEFT_MS = 30_000;

/** where an issue's work tree of a local repository is: beside Kurultay's other work trees, by the folder's name */
export function localWorkTree(dir: string, key: string, gitlab: Pick<GitLabConfig, 'workDir'> = {}, home = kurultayHome()): string {
  const base = resolve(gitlab.workDir ?? join(home, 'jira-work'));
  const name = `${basename(dir).replace(/[^A-Za-z0-9._-]/g, '_')}-${createHash('sha256').update(resolve(dir)).digest('hex').slice(0, 8)}`;
  return join(base, 'local', name, key.replace(/[^A-Za-z0-9._-]/g, '_'));
}

/** an issue's work tree, by its name (`localWorkTree`, `issueWorkPaths`): also when the Clone folder of the settings is another one now */
export function isIssueTree(dir: string, key: string): boolean {
  const [name, of, local] = [dir, dirname(dir), dirname(dirname(dir))].map((d) => basename(d)) as [string, string, string];
  return name === key.replace(/[^A-Za-z0-9._-]/g, '_') && (of.endsWith('.issues') || (local === 'local' && /-[0-9a-f]{8}$/.test(of)));
}

/** the address of a local repository's remote (origin, else the first one) – where its branch is pushed and its merge request goes */
export function remoteOf(dir: string): string | undefined {
  const read = (...args: string[]): string => {
    const r = gitNow(dir, ['remote', ...args]);
    return r.code ? '' : String(r.stdout).trim();
  };
  const url = read('get-url', 'origin');
  if (url) return url;
  const names = read().split('\n').map((x) => x.trim()).filter(Boolean);
  return names.length ? read('get-url', mainRemote(names)) || undefined : undefined;
}

interface IssueState {
  hash: string;
  at: string;
  status: Status;
  mr?: string;
  error?: string;
  /** the description the work so far follows */
  description?: string;
  summary?: string;
  /** newest comment already handed over */
  lastComment?: string;
  /** the files attached to the issue that the agent got: they stay until the work is over (Clean, merged) */
  files?: KeptFiles;
  /** the issue's branch (kept: follow-ups go on on it) */
  branch?: string;
  /** the model's short English name of the work (branch words, commit and merge request title) */
  words?: string;
  /** its Conventional Commits type (feat, fix…) */
  type?: string;
  /** comments Kurultay wrote (never read as requests) */
  own?: string[];
  /** why the last comment it wanted to write is not on the issue (none: it is) */
  unsaid?: string;
  /** requests of the unfinished work (follow-ups, changes) – kept across interruptions */
  requests?: string[];
  /** why the last attempt stopped (shown when it goes on) */
  stopped?: string;
  /** the work was begun and is not handed on yet, however its last run ended: the next Run goes on from the work tree as it is */
  unfinished?: boolean;
  /** a local folder's work: the branch the issue's branch started from (its merge request goes there) */
  localTarget?: string;
  /** the branch the work goes to (the merge request's target; Manual can push straight to it) */
  target?: string;
  /** … and the repository (none: a local folder with no remote) */
  repo?: string;
  /** the commit the work in the work tree began at; none once it is handed on */
  workStart?: string;
  /**
   * In project, kept as long: what a run of the work left in the person's folder, by its content. All else that is changed
   * there is taken for the person's (also what a run wrote that was cut off: nobody saw it).
   */
  folder?: { dir: string; wrote: Record<string, string> };
  /** the work was pushed straight to the target branch, with no merge request (Manual: the person's choice) */
  pushed?: { target: string; sha: string };
  /** the "no model answers" comment was written for this pause */
  notified?: boolean;
  /** the merge request's pipeline being followed (gitlab.followPipeline) */
  ci?: CiFollow;
  /** the run now is a fix for a failed pipeline: its round */
  ciFixRound?: number;
  /** the merge request whose comments are counted for the app (gitlab.followMrComments): what was handed over or answered */
  mrNotes?: MrFollow;
  /** the merge request of the work (its repository and number): whether it was merged is looked at (gitlab.cleanMerged) */
  mrRef?: { repo: string; iid: number };
  /** the branch that merge request goes into: a later run may start from another one (`target`) while it is open */
  mrInto?: string;
  /** the commit the issue last heard of in its merge request (opened with it, or told of at Finish) */
  told?: string;
  /** its merge request was merged: when, up to which commit, and why its work tree was kept, when it was (else it was removed) – known until a new work of the issue is on the server */
  merged?: { at: string; sha?: string; kept?: string };
}

/** Where an issue is worked on. `fromServer`: its branch was made here just now, from the server's; `switchedFrom`: the branch the person's folder was on */
type Opened = Awaited<ReturnType<GitRepo['issueTree']>> & { fromServer?: boolean; switchedFrom?: string };

/** git's word on why it refused a command, with the files it names under it */
function refusal(r: { stdout: string; stderr: string }): string {
  const [first = '', ...more] = (r.stderr || r.stdout).trim().split('\n');
  const files = more.filter((l) => l.startsWith('\t')).map((l) => l.trim());
  return `${first}${files.length ? ` ${listed(files)}` : ''}`;
}

interface MrFollow {
  repo: string;
  iid: number;
  /** per discussion: the newest note already handed over or answered */
  seen: Record<string, number>;
  /** the notes Kurultay wrote (never read as requests) */
  mine: number[];
}

/** what is answered on a comment of a merge request: done, or not – and why, if the person said */
export interface MrAnswer {
  id: string;
  done: boolean;
  why?: string;
}

/** the comments of a merge request Kurultay opened that wait for the person (the app's badge and Apply) */
/** a merge request Kurultay opened for an issue, merged on the server since */
export interface MrMerged {
  key: string;
  repo: string;
  iid: number;
  /** the head commit of its source branch: what was merged */
  sha: string;
  /** the issue's branch */
  branch?: string;
  url?: string;
}

/**
 * The merge request of an issue's work: as saved when it was opened; for work of an earlier version, the one whose
 * comments are followed, else the one its address names (GitLab …/-/merge_requests/7, Azure DevOps …/pullrequest/7).
 */
export function mrRefOf(st: { mrRef?: { repo: string; iid: number }; mrNotes?: { repo: string; iid: number }; mr?: string }): { repo: string; iid: number } | undefined {
  if (st.mrRef) return st.mrRef;
  if (st.mrNotes) return { repo: st.mrNotes.repo, iid: st.mrNotes.iid };
  const m = st.mr ? (/^(https?:\/\/.+?)\/-\/merge_requests\/(\d+)\/?$/i.exec(st.mr) ?? /^(https?:\/\/.+?)\/pullrequest\/(\d+)\/?$/i.exec(st.mr)) : null;
  return m ? { repo: m[1], iid: Number(m[2]) } : undefined;
}

export interface MrPending {
  key: string;
  repo: string;
  iid: number;
  /** the merge request's address */
  url?: string;
  discussions: MrDiscussion[];
}

interface CiFollow {
  /** the commit pushed */
  sha: string;
  repo: string;
  target: string;
  since: string;
  /** fix rounds done before this commit */
  round: number;
  /** the pipeline and its state seen last */
  pipeline?: number;
  status?: string;
  /** it failed because of the change: what its fix is asked for – the issue's next run begins with it (lookAtPipelines) */
  failed?: string;
}

/** the issue's next run is a fix round for its failed pipeline */
const fixRound = (st: IssueState, request: string): Partial<IssueState> => ({ status: 'working', ci: undefined, ciFixRound: (st.ci?.round ?? 0) + 1, requests: [...(st.requests ?? []), request] });

interface StateFile {
  issues: Record<string, IssueState>;
  /** how each issue was handed over (Run): where its work is done, and how */
  choices?: Record<string, IssueChoice>;
  /** the model chosen for an issue: a name, or AUTO_MODEL; none: the one of the settings (agents.jiraModel) */
  models?: Record<string, string>;
  /** the Runs pressed in the app that have not come to a record in `issues` yet */
  begun?: Record<string, RunBegun>;
}

/** A Run from the moment it is pressed until the issue has a record of it: one that ends before says here why – or nothing, when the app was ended with it. */
export interface RunBegun {
  at: string;
  error?: string;
}

export interface JiraPassResult {
  seen: number;
  done: Array<{ key: string; status: Status; mr?: string; error?: string }>;
}

/** a commit without a pipeline after this long: the project starts none for it */
const NO_PIPELINE_MS = 15 * 60_000;
/** a file of the issue that Jira does not give is asked for this often in one run */
const FILE_TRIES = 3;

/** what an issue says, with its comments: the files it names come first */
const saidIn = (issue: JiraIssue): string => [issue.description, ...(issue.comments ?? []).map((c) => c.body)].join('\n');

/** what stands before the files that came while the agent works, or that its conversation does not have */
export const NEW_FILES = 'Files attached to the issue in Jira that you do not have yet:';
/** the same, in the task of a later run */
const FILES_SINCE = 'Files of the issue that the work so far did not have:';
const CHANGED = 'The description of the issue was changed.';

/** No model answered for jira.maxWaitMinutes. */
export class ModelsDownError extends Error {}

/** What Kurultay compares to see whether an issue changed since it worked on it. */
export const issueHash = (i: Pick<JiraIssue, 'summary' | 'description'>) => createHash('sha256').update(`${i.summary}\n${i.description}`).digest('hex').slice(0, 16);

/** Jira comment ids are numbers that grow; anything else is compared as text. */
const newer = (id: string, than?: string) => (than === undefined ? true : /^\d+$/.test(id) && /^\d+$/.test(than) ? Number(id) > Number(than) : id > than);

/** Errors that mean "the models are not answering" rather than "this issue cannot be done". */
function isOutage(e: unknown): boolean {
  if (e instanceof ModelsDownError) return true;
  if (!(e instanceof LlmError)) return false;
  return ['network', 'timeout', 'server', 'rate_limit', 'circuit_open'].includes(e.kind) || /No registered model|No suitable model/.test(e.message);
}

export class JiraWorker {
  private readonly home: string;
  private readonly statePath: string;
  private readonly logPath: string;
  readonly jira: JiraConfig;
  /** the git server's settings: GitLab's, or Azure DevOps' (the one set up – see activeGit) */
  readonly gitlab: GitLabConfig;
  /** which server that is */
  readonly gitKind: GitKind;
  /** what is read of Jira and the git server ends at once with a stop */
  private readonly client: JiraClient;
  private readonly fetch: typeof fetch;
  /**
   * What is written there – handing the work on – gets a moment: the branch is pushed by then, and a merge request that
   * nobody is told of is worse than a comment more. It ends a little after the stop all the same (a server that hangs).
   */
  private readonly hand: JiraClient;
  private readonly handFetch: typeof fetch;

  constructor(private readonly opts: JiraRunOptions) {
    this.home = opts.home ?? kurultayHome();
    mkdirSync(this.home, { recursive: true });
    this.statePath = join(this.home, 'jira-state.json');
    this.logPath = join(this.home, 'jira.log');
    const { config } = loadConfig(process.cwd(), opts.config);
    if (!config.jira?.url) throw new Error('no "jira" section in the configuration (url, username + password or token)');
    this.jira = config.jira;
    const { kind, cfg: gl } = activeGit(config);
    this.gitKind = kind;
    // the app: the repository and the target are chosen in its window; the branch prefix is the one of Settings › Git. (An
    // address that is known by the repository only stays: the token is for that server, wherever an issue is done)
    this.gitlab = opts.chosenPlace ? { ...gl, url: gl.url || serverOf(kind, gl), repo: undefined, targetBranch: undefined } : gl;
    // without gitlab.repo or jira.repos every issue names its repository: @kurultay{repo: <url>}
    // a branch prefix git would refuse is reported at once, not on every issue
    branchName('ABC-1', this.gitlab.branchPrefix);
    this.fetch = fetchUntil(opts.fetch ?? fetch, opts.signal);
    this.handFetch = fetchUntil(opts.fetch ?? fetch, opts.signal && abortLater(opts.signal, HAND_ON_MS));
    this.client = new JiraClient(this.jira, this.fetch);
    this.hand = new JiraClient(this.jira, this.handFetch);
  }

  /** In its turn: what touches a repository itself, one at a time (a stop ends the wait; what runs hears it itself: its git ends). */
  private inRepo<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return repoTurns.turn(key, fn, this.opts.signal);
  }

  private get maxWaitMs(): number {
    return (this.jira.maxWaitMinutes ?? 120) * 60_000;
  }

  private get retryMs(): number {
    return (this.jira.retryMinutes ?? 5) * 60_000;
  }

  private get pollMs(): number {
    return Math.max(10, (this.jira.pollSeconds ?? 30) * 1000);
  }

  /** the issue being worked on: the log file names it on every line */
  private current: string | undefined;

  private log(line: string, kind: JiraLineKind = 'plain'): void {
    this.opts.onProgress?.(line, kind);
    try {
      appendFileSync(this.logPath, `${new Date().toISOString()} ${this.current && kind !== 'issue' ? `${this.current}: ` : ''}${plainLine(line, kind)}\n`);
    } catch {
      /* logging is best-effort */
    }
  }

  private state(): StateFile {
    return readStateFile(this.statePath);
  }

  private save(key: string, s: IssueState): void {
    const st = this.state();
    st.issues[key] = s;
    delete st.begun?.[key];
    writeFileAtomic(this.statePath, JSON.stringify(st, null, 2));
  }

  private progressPath(key: string): string {
    return join(this.home, 'jira-progress', `${key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  }

  /** The @kurultay comments that came after the last one handed over. */
  private newRequests(issue: JiraIssue, st?: IssueState): JiraComment[] {
    const own = new Set(st?.own ?? []);
    return (issue.comments ?? []).filter((c) => !own.has(c.id) && newer(c.id, st?.lastComment) && requestOf(c, this.client.mention));
  }

  /** The files attached to an issue: those that are not here yet are fetched. */
  private async readFiles(issue: JiraIssue, cur: IssueState): Promise<ReadFiles> {
    // (Jira says nothing of files where attachments are off)
    if (!issue.files) return { kept: cur.files ?? {}, marks: [], fresh: [], unread: [] };
    if (issue.files.length) this.log(`files\t${plural(issue.files.length, 'file')} attached to the issue – reading …`, 'info');
    const r = await readIssueFiles({ client: this.client, files: issue.files, kept: cur.files, again: true, text: saidIn(issue), see: this.opts.see, signal: this.opts.signal });
    this.sayFiles(r, r.marks);
    return r;
  }

  private sayFiles(r: ReadFiles, given: string[]): void {
    if (given.length) this.log(`files\t${filesIn(given.join(' ')).map((f) => f.name).join(', ')} – the agent gets ${given.length === 1 ? 'it' : 'them'} with the issue`, 'info');
    for (const u of r.unread) this.log(`${u.name} (attached to the issue) is not read: ${u.why}`, 'warn');
  }

  /** The files of the issue go with the work – not those a conversation of the desktop app has (it is the same home). */
  private filesGo(prev: IssueState | undefined, cur: IssueState, write: (s: Partial<IssueState>) => void): void {
    const had = attachmentsOf(prev?.files);
    const talks = had.length ? join(this.home, 'sessions') : '';
    const others = new Set<string>();
    if (talks && existsSync(talks)) {
      try {
        for (const f of readdirSync(talks).filter((x) => x.endsWith('.json'))) {
          // (the app writes and deletes them meanwhile: one that is gone names nothing)
          const said = existsSync(join(talks, f)) ? readFileSync(join(talks, f), 'utf8') : '';
          for (const id of had) if (said.includes(`[[file:${id} `)) others.add(id);
        }
      } catch {
        return; // (what it names cannot be known now: the files stay with the issue, the next run or Clean lets them go)
      }
    }
    const gone = new Set(attachmentsOf(cur.files).filter((id) => !others.has(id)));
    if (!gone.size) return;
    if (cur.requests?.length) write({ requests: cur.requests.map((r) => replaceMarks(r, (id, name) => (gone.has(id) ? `(attached: ${name})` : markOf({ id, name })))) });
    for (const id of gone) removeAttachment(id);
  }

  /** Why an issue needs work now (undefined: it does not). */
  private nudgeGoals?: () => void;

  /** an issue this pass leaves alone (it is worked on with the person, and this pass is not for it) */
  private skipped(key: string): boolean {
    return this.opts.issue !== key && !!this.opts.skip?.(key);
  }

  /** A goal was added in the app: the issue being worked on takes it at once. */
  nudge(): void {
    this.nudgeGoals?.();
  }

  private reason(issue: JiraIssue, st?: IssueState): string | undefined {
    // assigned but never handed over: only when it is (Run, the queue, --issue, --all)
    if (!st) return this.opts.handedOver?.(issue.key) ? 'new' : undefined;
    // its local copy was deleted (Clean): starts again when asked (Run, one look of the command line), not by the watch
    if (st.status === 'cleaned') return this.watching ? undefined : 'cleaned – starts again';
    if (st.status === 'working' || st.status === 'waiting') return 'unfinished – goes on from where it stopped';
    if (st.hash !== issueHash(issue)) return 'description changed';
    if (this.newRequests(issue, st).length) return 'new comment';
    if (this.opts.goals?.pending(issue.key).length) return 'new note';
    return undefined;
  }

  /** One look at Jira: every waiting issue, one after another. */
  async pass(): Promise<JiraPassResult> {
    const issues = (await this.client.pending()).filter((i) => !this.opts.issue || i.key === this.opts.issue);
    const state = this.state();
    // an issue Kurultay worked on that left the query (its merge request moved it on, say): Run of it still goes on with it
    if (this.opts.issue && !issues.length && state.issues[this.opts.issue]) issues.push(await this.client.issue(this.opts.issue));
    const todo = issues.map((i) => ({ issue: i, why: this.opts.issue ? 'asked for' : this.skipped(i.key) ? undefined : this.reason(i, state.issues[i.key]) })).filter((x) => x.why);
    const out: JiraPassResult = { seen: issues.length, done: [] };
    if (todo.length) this.log(`${plural(todo.length, 'issue')} to do: ${todo.map((x) => `${x.issue.key} (${x.why})`).join(', ')}`, 'pass');
    for (const { issue } of todo) {
      if (this.opts.signal?.aborted) break;
      if (this.opts.dryRun) {
        this.log(`${issue.key}\t${issue.summary} – in ${repoFor(issue, this.jira.repos, this.gitlab.repo, this.client.mention) ?? '(no repository)'}`, 'info');
        continue;
      }
      this.current = issue.key;
      try {
        const r = await this.doIssue(issue);
        out.done.push({ key: issue.key, ...r });
      } finally {
        this.current = undefined;
      }
    }
    if (!this.opts.dryRun) await this.followPipelines(out);
    return out;
  }

  /**
   * The pipelines of the merge requests opened before: how did they end? Looked at once per pass
   * (no waiting). Passed: said on the issue. Failed: when the change caused it – not the
   * environment, and not a job that fails on the target branch too – one fix round on the same
   * branch (gitlab.pipelineFixRounds, default 2), otherwise it is reported and left to a person.
   */
  private async followPipelines(out: JiraPassResult): Promise<void> {
    for (const [key, st] of Object.entries(this.state().issues)) {
      if ((this.opts.issue && key !== this.opts.issue) || this.skipped(key) || this.opts.signal?.aborted || out.done.some((d) => d.key === key)) continue;
      // a fix round that was interrupted: goes on (the issue may have left the Jira query)
      const interrupted = (st.status === 'working' || st.status === 'waiting') && !!st.ciFixRound;
      if (!interrupted && (!st.ci || st.status !== 'merge-request')) continue;
      this.current = key;
      try {
        const r = interrupted ? await this.doIssue(await this.client.issue(key)) : await this.followPipeline(key, st.ci!);
        if (r) out.done.push({ key, ...r });
      } catch (e) {
        if (this.opts.signal?.aborted) break;
        this.log(`pipeline\tcould not be read (${errorMessage(e).slice(0, 200)}) – the next pass looks again`, 'warn');
      } finally {
        this.current = undefined;
      }
    }
  }

  /**
   * The app's look at them, beside its reads of the Jira list: nothing is worked on for it. A failure the change caused
   * waits on the issue (`ci.failed`) for its next Run, which begins as a fix round. Returned: the issues it is new for.
   */
  async lookAtPipelines(): Promise<string[]> {
    if (this.gitlab.followPipeline === false || !this.gitlab.token) return [];
    const failed: string[] = [];
    for (const [key, st] of Object.entries(this.state().issues)) {
      const ref = mrRefOf(st);
      if (!st.ci || !ref || st.status !== 'merge-request' || this.skipped(key) || this.opts.signal?.aborted) continue;
      this.current = key;
      try {
        const { gl, project } = this.mrApi(ref.repo);
        const mr = await gl.detail(project, ref.iid);
        const said = await this.followPipeline(key, st.ci, { sha: mr.sha, over: !!mr.state && mr.state !== 'opened' });
        if (said === 'failed') failed.push(key);
      } catch (e) {
        this.log(`pipeline\tcould not be read (${errorMessage(e).slice(0, 200)}) – the next look asks again`, 'warn');
      } finally {
        this.current = undefined;
      }
    }
    return failed;
  }

  /** `later`: a failure of the change is not fixed now, it waits for the issue's Run ("failed": it is new) – with the merge request's commit, and whether it was merged or closed */
  private async followPipeline(key: string, ci: CiFollow, later: { sha: string; over: boolean }): Promise<'failed' | undefined>;
  private async followPipeline(key: string, ci: CiFollow): Promise<Pick<IssueState, 'status' | 'mr' | 'error'> | undefined>;
  private async followPipeline(key: string, ci: CiFollow, later?: { sha: string; over: boolean }): Promise<Pick<IssueState, 'status' | 'mr' | 'error'> | 'failed' | undefined> {
    /** kept on the issue – not when its work went on meanwhile (a Run began, another commit is followed) */
    const put = (change: (now: IssueState) => Partial<IssueState>): boolean => {
      const now = this.state().issues[key];
      if (!now || now.status !== 'merge-request' || now.ci?.sha !== ci.sha || this.skipped(key)) return false;
      this.save(key, { ...now, ...change(now) });
      return true;
    };
    /** no longer followed – and that is said on the issue */
    const stop = async (said?: string): Promise<undefined> => {
      if (!put(() => ({ ci: undefined })) || !said || this.jira.comment === false) return;
      try {
        const id = await this.hand.comment(key, said);
        const now = this.state().issues[key];
        if (id && now) this.save(key, { ...now, own: [...(now.own ?? []), id].slice(-50), unsaid: undefined });
      } catch (e) {
        const now = this.state().issues[key];
        if (now) this.save(key, { ...now, unsaid: errorMessage(e).slice(0, 500) });
        this.log(`could not write the comment – ${errorMessage(e)}`, 'warn');
      }
    };
    if (later?.over) {
      this.log('pipeline\tthe merge request was merged or closed – not followed', 'info');
      return stop();
    }
    /** a failure that waits for the issue's Run stays – unless somebody pushed since (a fix by hand, one in Review): then that commit's pipeline counts */
    const stays = (): undefined => {
      if (later!.sha && later!.sha !== ci.sha) put(() => ({ ci: { ...ci, sha: later!.sha, since: new Date().toISOString(), pipeline: undefined, status: undefined, failed: undefined } }));
    };
    const waited = Date.now() - Date.parse(ci.since);
    let gl: CiApi;
    let p;
    try {
      gl = ciApi(this.gitKind, ci.repo, this.gitlab, this.fetch);
      p = await gl.pipelineFor(ci.sha);
    } catch (e) {
      if (!(e instanceof CiUnavailable)) throw e;
      if (later && ci.failed) return stays();
      this.log(`pipeline\tnot followed – ${e.message}`, 'info');
      return stop();
    }
    if (!p) {
      // (Azure DevOps lists its newest builds only)
      if (later && ci.failed) return stays();
      // no pipeline for the commit after a while: the project has no CI for it
      if (waited <= NO_PIPELINE_MS) return undefined;
      this.log('pipeline\tnone was started for the merge request – not followed', 'info');
      return stop();
    }
    const link = p.web_url ? `[#${p.id}|${p.web_url}]` : `#${p.id}`;
    if (RUNNING.has(p.status)) {
      // (it failed, and runs again: somebody started it anew – its time begins now)
      if (ci.failed) {
        put(() => ({ ci: { ...ci, since: new Date().toISOString(), pipeline: p.id, status: p.status, failed: undefined } }));
        return undefined;
      }
      if (waited > (this.gitlab.pipelineWaitMinutes ?? 120) * 60_000) {
        this.log(`pipeline\t#${p.id} still ${p.status} after ${fmtWait(waited)} – no longer followed`, 'warn');
        return stop(`The pipeline ${link} of the merge request has not finished after ${fmtWait(waited)}; Kurultay no longer follows it.`);
      }
      if (ci.pipeline !== p.id || ci.status !== p.status) {
        this.log(`pipeline\t#${p.id} ${p.status}`, 'info');
        put(() => ({ ci: { ...ci, pipeline: p.id, status: p.status } }));
      }
      return undefined;
    }
    if (p.status === 'success') {
      this.log(`pipeline\t#${p.id} passed`, 'ok');
      return stop(`The pipeline ${link} of the merge request passed.`);
    }
    if (p.status !== 'failed') {
      this.log(`pipeline\t#${p.id} ${p.status} – not followed further`, 'info');
      return stop();
    }
    if (later && ci.failed && ci.pipeline === p.id) return stays();
    // failed: whose fault?
    const jobs = await gl.failedJobs(p.id);
    const verdicts = await Promise.all(jobs.slice(0, 5).map(async (j) => classifyJob(j, await gl.trace(j.id).catch(() => ''))));
    const env = verdicts.filter((v) => v.kind === 'env');
    let mine = verdicts.filter((v) => v.kind === 'code');
    const onTarget = mine.length ? await gl.targetFailures(ci.target).catch(() => undefined) : undefined;
    const before = onTarget ? mine.filter((v) => onTarget.has(v.job.name)) : [];
    mine = mine.filter((v) => !before.includes(v));
    const named = (vs: typeof verdicts) => vs.map((v) => `${v.job.name} (${v.reason})`).join(', ');
    this.log(`pipeline\t#${p.id} failed – ${named(verdicts) || 'no failed job listed'}`, 'fail');
    if (!mine.length) {
      const why = [env.length ? `outside the change: ${named(env)}` : '', before.length ? `failing on ${ci.target} too: ${before.map((v) => v.job.name).join(', ')}` : '', !verdicts.length ? 'no failed job could be read' : ''].filter(Boolean).join('; ');
      this.log(`pipeline\tnot caused by the change (${why}) – no fix is tried`, 'warn');
      return stop(`The pipeline ${link} of the merge request failed, but not because of the change (${why}). Kurultay does not change the code for it.`);
    }
    const rounds = this.gitlab.pipelineFixRounds ?? 2;
    if (ci.round >= rounds) {
      this.log(`pipeline\tstill failing after ${plural(ci.round, 'fix round')} – left to a person`, 'warn');
      return stop(`The pipeline ${link} still fails${ci.round ? ` after ${plural(ci.round, 'fix round')}` : ''}: ${named(mine)}. A person needs to look at it.
{noformat}
${mine[0].excerpt.slice(-1500)}
{noformat}`);
    }
    if (later) {
      this.log(`pipeline\tthe failure is the change's – the issue's next Run is fix round ${ci.round + 1} of ${rounds}`, 'warn');
      return put(() => ({ ci: { ...ci, pipeline: p.id, status: p.status, failed: ciFixRequest(p, mine) } })) ? 'failed' : undefined;
    }
    // a fix round on the same branch: the run goes on with the failure as its request
    const issue = await this.client.issue(key);
    if (!put((now) => fixRound(now, ciFixRequest(p, mine)))) return undefined;
    this.log(`pipeline\tthe failure is the change's – fix round ${ci.round + 1} of ${rounds}`, 'warn');
    return this.doIssue(issue);
  }

  /** The merge request API of a repository's server (the token is known). */
  private mrApi(repo: string): { gl: MrApi; project: string } {
    const { base, path } = repoPathOf(this.gitKind, repo, this.gitlab.url);
    return { gl: mrApi(this.gitKind, { ...this.gitlab, url: base }, this.fetch), project: path };
  }

  /**
   * The merge requests Kurultay opened that were merged since (the issue still stands at its merge request): one read
   * of each. Work pushed straight to its branch has none; a server that does not answer only skips that one (said).
   */
  async mergedRequests(keys?: string[]): Promise<MrMerged[]> {
    if (!this.gitlab.token) return [];
    const out: MrMerged[] = [];
    for (const [key, st] of Object.entries(this.state().issues)) {
      if ((keys && !keys.includes(key)) || st.status !== 'merge-request' || st.pushed || this.opts.signal?.aborted) continue;
      const ref = mrRefOf(st);
      if (!ref) continue;
      try {
        const { gl, project } = this.mrApi(ref.repo);
        const mr = await gl.detail(project, ref.iid);
        if (mr.state === 'merged') out.push({ key, repo: ref.repo, iid: ref.iid, sha: mr.sha, ...(st.branch ? { branch: st.branch } : {}), ...(st.mr ? { url: st.mr } : mr.webUrl ? { url: mr.webUrl } : {}) });
      } catch (e) {
        this.log(`mr\t${key}: whether its merge request was merged could not be read (${errorMessage(e).slice(0, 200)})`, 'warn');
      }
    }
    return out;
  }

  /**
   * The comments waiting on the merge requests Kurultay opened (for the app's badge and Apply): one read of each
   * open one – nothing is handed to the agent here. A merged or closed one is no longer counted. `keys`: only these.
   */
  async mrPending(keys?: string[]): Promise<MrPending[]> {
    if (this.gitlab.followMrComments === false || !this.gitlab.token) return [];
    const out: MrPending[] = [];
    for (const [key, st] of Object.entries(this.state().issues)) {
      if ((keys && !keys.includes(key)) || !st.mrNotes || this.opts.signal?.aborted) continue;
      const f = st.mrNotes;
      try {
        const { gl, project } = this.mrApi(f.repo);
        const mr = await gl.detail(project, f.iid);
        if (mr.state && mr.state !== 'opened') {
          this.log(`mr\t${key}: the merge request is ${mr.state} – its comments are no longer counted`, 'info');
          const now = this.state().issues[key];
          if (now) this.save(key, { ...now, mrNotes: undefined });
          continue;
        }
        out.push({ key, repo: f.repo, iid: f.iid, ...(st.mr ? { url: st.mr } : mr.webUrl ? { url: mr.webUrl } : {}), discussions: mrRequests(await gl.discussions(project, f.iid), { ...f, mine: [...f.mine, ...(this.opts.answered?.(`${mr.projectId}!${f.iid}`) ?? [])] }) });
      } catch (e) {
        this.log(`mr\t${key}: the merge request's comments could not be read (${errorMessage(e).slice(0, 200)})`, 'warn');
      }
    }
    return out;
  }

  private async doIssue(issue: JiraIssue): Promise<Pick<IssueState, 'status' | 'mr' | 'error'>> {
    const was = this.state().issues[issue.key];
    const prev = was?.ci?.failed && this.gitlab.followPipeline !== false ? { ...was, ...fixRound(was, was.ci.failed) } : was;
    // (an unfinished one too: the agent stopped before its work was done – the next Run goes on with it)
    const resuming = prev?.status === 'working' || prev?.status === 'waiting' || prev?.unfinished === true;
    const cur: IssueState = {
      ...prev,
      hash: issueHash(issue),
      at: new Date().toISOString(),
      status: 'working',
      own: prev?.own ?? [],
      // (what the work was handed on without, too: `left`)
      requests: [...(prev?.requests ?? [])],
      // (also when this run ends before its agent starts: the server is not reached, say)
      unfinished: resuming || undefined,
    };
    const write = (s: Partial<IssueState>) => {
      Object.assign(cur, s, { at: new Date().toISOString() });
      this.save(issue.key, cur);
    };
    let letGo: (() => void) | undefined;
    let leaves: (() => Promise<void>) | undefined;
    let undone: string[] = [];
    const finish = (s: Pick<IssueState, 'status' | 'mr' | 'error' | 'pushed' | 'told'>) => {
      // a work tree of the person's folder lets go of the branch: they can check it out there (an IDE) – a later
      // run takes it again
      if (letGo && s.status === 'merge-request') letGo();
      const over = s.status !== 'failed' && s.status !== 'no-repo';
      // the goals handed over are done with the work (a failed one gives them again next time)
      if (over) this.opts.goals?.done(issue.key, undone);
      const waits = (r: string) => !!this.opts.goals?.pending(issue.key).some((g) => goalText(g) === r);
      write({ pushed: undefined, ...s, requests: over ? undone.filter((r) => !waits(r)) : cur.requests, stopped: undefined, notified: over ? false : cur.notified, ...(over ? { ciFixRound: undefined } : {}), ...(over ? { unfinished: undefined, workStart: undefined, folder: undefined } : {}), ...(s.status === 'merge-request' ? { merged: undefined } : {}) });
      return s;
    };
    this.log(`${issue.key}\t${issue.summary}`, 'issue');
    // where the work is done: what the person chose when they handed it over (Run, Queue), else – the command line only –
    // what the issue says
    const kept = readChoice(issue.key, this.home);
    const choice = kept?.said && !this.opts.chosenPlace ? undefined : kept;
    const src = choice?.source;
    const local = src?.kind === 'local' ? src.dir : undefined;
    // In project: the work is done in the person's folder itself (their IDE sees it at once), not in a work tree
    const inPlace = src?.kind === 'local' && src.inPlace === true;
    if (local && !existsSync(join(local, '.git'))) {
      this.log(`${local} is not a git repository (any more) – choose the place of the work again (Run)`, 'fail');
      return finish({ status: 'failed', error: `${local} is not a git repository – choose the place of the work again` });
    }
    if (!src && this.opts.chosenPlace) {
      const error = 'no place was chosen for the work – Run asks for it';
      this.log(error, 'fail');
      return finish({ status: 'failed', error });
    }
    const url = src?.kind === 'git' ? src.repo : local ? remoteOf(local) : repoFor(issue, this.jira.repos, this.gitlab.repo, this.client.mention);
    const wanted = src?.kind === 'git' ? src.target : src ? undefined : targetBranchFor(issue, this.client.mention);
    if (!url && !local) {
      this.log(`no repository for project ${issue.project}`, 'fail');
      await this.comment(issue, cur, `Kurultay could not start: no repository is configured for project ${issue.project}. Write it in the description, each on a line of its own – for example:\nrepo: https://gitlab.company.local/group/project.git\ntarget_branch: dev`);
      return finish({ status: 'no-repo' });
    }
    const copy = local ? undefined : issueWorkPaths(url!, issue.key, this.gitlab, this.home);
    const shared = new GitRepo(local ?? copy!.clone, wanted ? { ...this.gitlab, targetBranch: wanted } : this.gitlab, this.opts.signal);
    shared.merged = cur.merged?.sha;
    // a local folder is its own work tree, and its project folder is the one Kurultay keeps for it
    const project = local ? loadConfig(local, this.opts.config).config.stateDir : projectFolder(url!, this.home, this.gitlab);
    // a local folder: the work is done in a work tree of its own repository (git worktree) – the person's folder and its branch stay as they are
    const treeDir = local ? (inPlace ? resolve(local) : localWorkTree(local, issue.key, this.gitlab, this.home)) : copy!.tree;
    // more than one issue in the same repository at once (Manual ones beside the one running by itself): each has
    // its own work tree and branch; what touches the repository itself (fetch, a new work tree, a push) waits its turn
    const repoKey = resolve(local ?? shared.dir).toLowerCase();
    const others = [...(working.get(repoKey) ?? [])].filter((k) => k !== issue.key);
    working.set(repoKey, new Set([...(working.get(repoKey) ?? []), issue.key]));
    if (others.length) this.log(`${others.join(', ')} ${others.length === 1 ? 'is' : 'are'} worked on in this repository now too – this issue has a work tree and a branch of its own; fetching, making work trees and pushing take turns`, 'info');
    // the merge request of the work: whether it is merged is looked at later (its work tree goes then), and its comments
    // are read by the next passes (the same merge request keeps what was taken)
    const follow = (iid: number | undefined) => {
      if (!iid || !url) return;
      const f = cur.mrNotes;
      const read = !!this.gitlab.token && this.gitlab.followMrComments !== false && (f?.iid !== iid || f.repo !== url);
      write({ mrRef: { repo: url, iid }, ...(read ? { mrNotes: { repo: url, iid, seen: {}, mine: [] } } : {}) });
    };
    try {
      // the branch: the one the work was last done on (In project), or the person gave it, else kept from the first run; a
      // new issue gets a few English words from a model (issues worked on before this existed keep their plain kurultay/<KEY>)
      const work = prev?.branch ? (prev.words && prev.type ? { words: prev.words, type: prev.type } : undefined) : prev ? undefined : await this.describe(issue);
      const last = inPlace && choice?.session && choice.on !== cur.localTarget && !sharedBranch(choice.on) ? await this.startedOn(shared, [choice.on]) : undefined;
      let branch = last ?? givenBranch(choice) ?? prev?.branch ?? branchName(issue.key, this.gitlab.branchPrefix, work?.words);
      write({ branch, ...(work ? { words: work.words, type: work.type } : {}) });
      // Manual work makes no branch by itself: the work tree stands on the commit it starts from, and the person is asked
      // for the branch at the first commit (an issue whose branch is there from before goes on on it – unless the person
      // said that the commits stay where the work started: `stays`)
      const manual = readChoice(issue.key, this.home)?.mode === 'manual';
      const stays = manual && !!choice?.stay && choice.stay !== branch;
      // a merge that is open there is the person's: the work's commit would be its end (in Kurultay's own tree a stopped agent
      // may have left it: that one goes on with it)
      if (!manual && (inPlace || !resuming)) nothingOpen(treeDir);
      let opened: Opened;
      // (one that goes on may have a merge request that is open, into any branch: which one is said when it is updated)
      const how = (o: Opened) => (o.fromServer ? ' (goes on from the server)' : o.continued ? ' (goes on)' : ` → ${o.target} (new)`);
      if (local && inPlace) {
        // the branch the person gave the work, or theirs it stays on (the Git panel): Auto goes on there, too
        const given = manual || (await this.startedOn(shared, [branch])) ? undefined : await this.startedOn(shared, [choice?.on !== cur.localTarget && !sharedBranch(choice?.on) ? choice?.on : undefined, choice?.into ? choice.stay : undefined]);
        if (given) write({ branch: (branch = given) });
        opened = await this.inRepo(repoKey, () => this.inProject(shared, branch, cur, write, manual, stays, choice?.session ? [choice.on, cur.localTarget] : []));
        this.log(`repo\t${local}${url ? ` (remote ${url})` : ' (no remote: the work is committed, not pushed)'}`, 'info');
        const on = (await opened.tree.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim();
        const now = readChoice(issue.key, this.home);
        if (manual && now && now.on !== on) saveChoice(issue.key, { ...now, on }, this.home);
        this.log(on === branch ? `branch\t${branch}${how(opened)} – in your folder itself (In project): your IDE sees the work as it is done` : `in project\t${local} – on ${on}, no branch yet: you choose it at the first commit (${branch} is ready); your IDE sees the work as it is done`, 'info');
      } else if (local) {
        opened = await this.inRepo(repoKey, () => this.localTree(shared, treeDir, branch, cur, write, manual, stays));
        this.log(`repo\t${local}${url ? ` (remote ${url})` : ' (no remote: the work is committed, not pushed)'}`, 'info');
        const bare = (await opened.tree.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim() === 'HEAD';
        this.log(bare ? `work tree\t${treeDir} – on ${opened.target}, no branch yet: you choose it at the first commit (${branch} is ready); your folder stays as it is` : `branch\t${branch}${how(opened)} – in a work tree of your repository (${treeDir}); your folder stays as it is`, 'info');
      } else {
        opened = await this.inRepo(repoKey, async () => {
          await shared.sync(url!);
          // (Manual: what the person has there and did not send stays – it is not reset to the server's)
          return shared.issueTree(treeDir, branch, resuming || (manual && !!prev), manual, cur.told);
        });
        this.log(`repo\t${url}`, 'info');
        const bare = (await opened.tree.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim() === 'HEAD';
        this.log(bare ? `work tree\ton ${opened.target}, no branch yet: you choose it at the first commit (${branch} is ready)` : `branch\t${branch}${opened.kept && !resuming ? ' (goes on from its work tree: it has changes that are only there)' : how({ ...opened, fromServer: opened.continued })}`, 'info');
      }
      const { tree, continued } = opened;
      tree.merged = shared.merged;
      let { target, submodules } = opened;
      // the branch was here before this run: the server's may have gone on since
      let older = continued && !opened.fromServer;
      if (cur.target !== target || cur.repo !== url) write({ target, repo: url });
      // the work tree as it was left: on a branch made in it – that is the work's branch now
      const left = inPlace ? undefined : (await tree.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim();
      if (left && left !== 'HEAD' && left !== branch && left !== target && !sharedBranch(left)) {
        this.log(`branch\t${left} – the one made in the work tree is the work's branch (${branch} was planned)`, 'info');
        branch = left;
        write({ branch });
      }
      // Auto taking over a Manual work tree that has no branch yet (or stands on one others share): the branch is made now,
      // on what was done so far
      if (!manual && (left === 'HEAD' || (left !== undefined && left !== branch && (left === target || sharedBranch(left))))) {
        nothingOpen(tree.dir);
        const has = (await tree.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true })).code === 0;
        await this.inRepo(repoKey, async () => {
          const there = has ? undefined : await this.fromServer(tree, branch, 'HEAD');
          // (nothing committed here yet: it goes on from the server's, what was changed goes along – else both come together below)
          const from = there && !Number((await tree.git(['rev-list', '--count', 'HEAD', '--not', '--remotes', '--branches'], { allowFail: true })).stdout.trim() || 1) ? there : undefined;
          const r = await tree.git(has ? ['checkout', '--quiet', branch] : ['checkout', '--quiet', '-b', branch, ...(from ? [from] : [])], { allowFail: true });
          if (r.code) throw new Error(`the branch ${branch} could not be made in the work tree${from ? ' from the one on the server' : ''}: ${refusal(r)} – commit or put aside what is in the way in ${tree.dir}, then run it again`);
          if (from) submodules = await tree.submodules();
          older = has || (!!there && !from);
        });
        this.log(`branch\t${branch} made – Auto goes on with the work tree`, 'info');
      }
      // Auto: what others pushed to the branch since comes in before the agent starts – no push goes over it. (Manual: Push takes it in)
      const took = !manual && url && older ? await this.inRepo(repoKey, () => this.takeTheirs(tree, branch, !local, resuming, cur, write)).catch(async (e: unknown) => {
        // (what is here stays for the next Run; the person's folder goes back to the branch it was on)
        write({ unfinished: true });
        if (opened.switchedFrom) await tree.git(['checkout', '--quiet', opened.switchedFrom, '--'], { allowFail: true });
        throw e;
      }) : false;
      if (took) submodules = await tree.submodules();
      if (local && !inPlace) letGo = () => {
        // (it cannot – a merge is open in it, say –: it stays on the branch)
        if (gitNow(tree.dir, ['switch', '--quiet', '--detach']).code) return;
        this.log(`the work tree let go of ${branch}: you can check it out in your folder (an IDE) – a later run of ${issue.key} takes it again`, 'info');
      };
      // the project folder of the repository: index, analysis, skills and rules – made from the
      // shared clone at the target branch, used by every issue of the repository
      mkdirSync(join(project, 'skills'), { recursive: true });
      // the same folder the agent of this tree will use (createApp reads the configuration the same way)
      const treeState = loadConfig(treeDir, this.opts.config).config.stateDir;
      copySharedState(project, treeState);
      // submodules that could not be fetched: the analysis (the project folder's ARCHITECTURE.md) and
      // the agent (the work tree's state) know their code is not here – a fact, not a warning
      const subs = await prepareSubmodules(treeDir, treeState, { error: submodules.error });
      writeSubmoduleState(project, subs);
      if (subs?.missing.length) this.log(`submods\t${plural(subs.all.length, 'submodule')}; not here: ${subs.missing.map((m) => m.path).join(', ')}${subs.error ? ` (${subs.error})` : ''} – the analysis and the agent know`, 'info');
      else if (subs) this.log(`submods\t${subs.all.join(', ')}`, 'info');
      this.log(`project\t${project}`, 'info');
      // the skills of this repository (its own folders and the project folder); user-wide ones apply too but are not listed
      const skills = SkillRegistry.discover(treeDir, { stateDir: treeState, includeUser: false }).visible();
      if (skills.length) this.log(`skills\t${skills.map((x) => x.name).join(', ')}`, 'info');

      // what to do: the issue, plus what came since Kurultay last worked on it
      const known = prev?.description !== undefined && continued;
      const since = cur.requests!.length;
      if (known && prev.description !== issue.description) cur.requests!.push(changeText(prev.description ?? '', issue.description, this.client.mention));
      else if (known && prev.summary !== issue.summary) cur.requests!.push(`The summary is now: ${issue.summary}`);
      const comments = this.newRequests(issue, prev);
      for (const c of comments) cur.requests!.push(commentText(c, this.client.mention));
      // goals added in the app on top of the description
      const goals = this.opts.goals?.pending(issue.key) ?? [];
      for (const g of goals) cur.requests!.push(goalText(g));
      if (goals.length) this.opts.goals!.take(issue.key);
      if (comments.length) cur.lastComment = comments[comments.length - 1].id;
      else cur.lastComment = (issue.comments ?? []).map((c) => c.id).reduce<string | undefined>((m, id) => (newer(id, m) ? id : m), prev?.lastComment);
      // (kept before its files are fetched: that can take long, and a Stop in it loses none of them. Until here the issue is
      // as the work so far knows it: a run that ended before did not hand on what is new in it)
      write({ description: issue.description, summary: issue.summary });
      const given = await this.readFiles(issue, cur);
      // (no list of them: no agent had this issue with its files, or they went with its merged work – then none is new)
      if (known && prev.files && given.fresh.length) cur.requests!.splice(since, 0, `${FILES_SINCE}\n${given.fresh.join(' ')}`);
      write({ files: given.kept });
      const progress = resuming ? this.restore(issue.key, treeDir) : undefined;
      let task = taskText(issue, this.client.mention, { files: filesText(given), followUp: known, requests: cur.requests!, resume: progress, stopped: prev?.stopped });
      if (resuming && prev?.ciFixRound) this.log(`resume\tfix round ${prev.ciFixRound} for the merge request's failed pipeline`, 'info');
      else if (resuming) this.log(`resume\tthe interrupted work goes on${prev?.stopped ? ` (it stopped: ${prev.stopped})` : ''}`, 'info');
      for (const r of cur.requests!) this.log(`request\t${firstLine(r)}`, 'info');

      // In project: the person's own changes, there before the work began – theirs, not committed with it (unless this run
      // changes such a file further). What an earlier run of the work wrote is the work's, as that left it
      const wrote = resuming && cur.folder?.dir === tree.dir ? cur.folder.wrote : undefined;
      const was = await changedContents(tree.dir, this.opts.signal);
      const before = new Map(inPlace ? [...was].filter(([f, c]) => wrote?.[f] !== c) : []);
      // where the work began: kept until it is handed on – commits made before it was stopped are part of it when it is
      // taken up again (Auto in the person's own folder: the target may have been pulled meanwhile, what came with it is not)
      const headNow = (await tree.git(['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim();
      const within = async (a: string, b: string) => (await tree.git(['merge-base', '--is-ancestor', a, b], { allowFail: true })).code === 0;
      // (a work of an earlier version, which did not keep it: Auto in the person's folder made its own branch and goes on as it
      // did. A fix round begins on what was handed on already: that is not its work)
      const began = resuming && !cur.workStart && !prev?.ciFixRound && (manual || !inPlace) ? await this.beganAt(tree, target, !!local && !inPlace) : undefined;
      let startHead = cur.workStart && (await within(cur.workStart, 'HEAD')) ? cur.workStart : (began ?? headNow);
      if (inPlace && !manual && startHead !== headNow) {
        const base = (await tree.git(['merge-base', 'HEAD', `refs/remotes/${await tree.remote()}/${target}`], { allowFail: true })).stdout.trim();
        if (base && (await within(startHead, base))) startHead = base;
      }
      write({ workStart: startHead, unfinished: true });
      if (inPlace && !manual) {
        leaves = async () => {
          const now = await changedContents(tree.dir, AbortSignal.timeout(LEFT_MS)).catch(() => undefined);
          if (now) write({ folder: { dir: tree.dir, wrote: Object.fromEntries([...now].filter(([f]) => !before.has(f))) } });
        };
      }
      const report = await this.runWatched(issue, cur, tree.dir, task, write, (t) => (task = t), given, { clone: shared.dir, dir: project, target, ...(local ? { local: true } : {}) }, opened.switchedFrom);
      // the agent did not end its work: nothing of it is delivered – no commit, no push, no merge request, nothing on the
      // issue; the work tree stays as it is and the next Run goes on from there (the reason is in the app)
      if (report.status !== 'completed' && report.status !== 'dry-run') {
        const why = report.error ?? `the agent ended its work ${report.status}`;
        this.log(`not handed on – ${why}; nothing was committed, pushed or written on the issue – Run goes on from the work tree as it is`, 'fail');
        return finish({ status: 'failed', error: `the agent did not finish: ${why}` });
      }
      if (report.left?.length) {
        undone = report.left;
        this.log(`not done – ${undone.map(firstLine).join(' · ').slice(0, 300)}: it was asked for after the conversation's last turn, the next Run has it`, 'info');
      }
      // Manual, Finish: closed as it stands, with a comment that says where it is
      if (report.close) {
        rmSync(this.progressPath(issue.key), { force: true });
        if (report.close.mr) follow(mrRefOf({ mr: report.close.mr })?.iid);
        // (a later run goes on there)
        if (report.close.branch) write({ branch: (branch = report.close.branch) });
        return finish(await this.closed(issue, cur, tree, report.close));
      }
      // Manual, Create merge request: the person made the branch and the commits – only its merge request is opened here
      const hand = report.hand;
      if (hand) {
        branch = hand.branch;
        target = hand.target ?? target;
        startHead = hand.from ?? startHead;
        write({ branch, target });
      }
      // the branch is Kurultay's: an agent that left it (or made another) stops the work here
      const onBranch = hand ? branch : (await tree.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim();
      if (onBranch && onBranch !== branch) throw new Error(`the agent left the branch ${branch} for ${onBranch} – nothing is committed or pushed; the branch is Kurultay's to make`);
      // an agent may commit on the branch itself: those commits are part of the work (the merge request has
      // them) – named the Conventional Commits way, the issue key in the body; a header that is not gets renamed
      const agentCommits = startHead ? Number((await tree.git(['rev-list', '--count', `${startHead}..HEAD`], { allowFail: true })).stdout.trim()) || 0 : 0;
      const committed = agentCommits > 0 ? (await tree.git(['diff', '--name-only', `${startHead}..HEAD`], { allowFail: true })).stdout.split('\n').filter(Boolean) : [];
      if (agentCommits > 0) {
        const type = commitHeader(issue.summary, work).split(':')[0];
        const renamed = await tree.reword(startHead, (msg) => conventionalMessage(msg, issue.key, type));
        this.log(`${hand ? `committed in ${inPlace ? 'your folder' : 'the work tree'}` : 'the agent committed'} ${plural(agentCommits, 'time')} on the branch (${listed(committed)}) – kept${renamed ? `; ${plural(renamed, 'commit message')} renamed the Conventional Commits way` : ''}`, 'info');
      }
      // changes inside a submodule belong to its own repository: they are not committed here
      const inSub = (f: string) => submodules.paths.some((p) => f === p || f.startsWith(`${p}/`));
      const all = await tree.changed();
      const subChanged = submodules.paths.filter((p) => all.some((f) => f === p || f.startsWith(`${p}/`)));
      if (subChanged.length) this.log(`changes inside the submodule(s) ${subChanged.join(', ')} are not committed – Kurultay commits to ${repoSlug(url ?? local!)} only`, 'warn');
      // only the work's own files are committed: what build/test commands left in the work tree
      // (build output, test folders) and the agent's throwaway checks (repro scripts, self-checks) are not
      const now = before.size ? await changedContents(tree.dir, this.opts.signal) : new Map<string, string>();
      const own = new Set(hand ? [] : [...report.changedFiles, ...Object.keys(progress?.files ?? {})].filter((f) => !before.has(f) || before.get(f) !== now.get(f)));
      const leftovers = all.filter((f) => !inSub(f) && !own.has(f));
      const untracked = new Set(await tree.untracked());
      const scratch = all.filter((f) => own.has(f) && !inSub(f) && untracked.has(f) && looksLikeScratch(f, withoutFiles(task)));
      const files = all.filter((f) => own.has(f) && !inSub(f) && !scratch.includes(f));
      // a Turkish (Windows-1254) file the agent wrote back as UTF-8: put back in its encoding before it is committed
      let nth = 0;
      for await (const old of startHead ? tree.contents(startHead, files) : []) {
        this.opts.signal?.throwIfAborted();
        const f = files[nth++]!;
        try {
          // (a new file: as the agent wrote it)
          const k = old && existsSync(join(tree.dir, f)) ? keepEncoding(old, readFileSync(join(tree.dir, f))) : undefined;
          if (!k) continue;
          writeFileSync(join(tree.dir, f), k.buf);
          this.log(`${f}: the agent wrote it as UTF-8 – put back in its encoding (${k.encoding})${k.lost ? `; ${plural(k.lost, 'character')} on the lines it changed could not be known again ("?")` : ''}`, k.lost ? 'warn' : 'info');
        } catch {
          /* as the agent wrote it */
        }
      }
      // (In project: what was changed there before this run is no trace of a build – said apart)
      const persons = hand ? [] : leftovers.filter((f) => before.has(f));
      const rest = leftovers.filter((f) => !persons.includes(f));
      if (persons.length) this.log(`not committed – changed before this run began, they stay in your folder: ${listed(persons)}`, 'info');
      if (rest.length) this.log(hand ? `not committed – they stay in ${inPlace ? 'your folder' : 'the work tree'}: ${listed(rest)}` : `not committed – left in ${inPlace ? 'your folder' : 'the work tree'} by the build/test commands: ${listed(rest)}`, 'info');
      if (scratch.length) this.log(`not committed – throwaway checks of the agent: ${listed(scratch)}`, 'info');
      const verify = report.finalVerify ? (report.finalVerify.skipped ? (report.finalVerify.note ? `not run – ${report.finalVerify.note}` : 'not run (no build/test commands)') : report.finalVerify.ok ? 'passed' : 'FAILED') : 'not run';
      const done = cur.requests!.filter((r) => !undone.includes(r));
      const asked = done.length ? done : undefined;
      // (a fix round of a failed pipeline: its merge request is what it was)
      const unchanged = prev?.ciFixRound && cur.mr ? ({ status: 'merge-request', mr: cur.mr } as const) : ({ status: 'no-change' } as const);
      if (!files.length && committed.length) {
        // everything is in the agent's own commits: nothing left to commit, the branch goes to the merge request
        this.log(hand ? `the commits made in ${inPlace ? 'your folder' : 'the work tree'} go to the merge request` : 'nothing left uncommitted – the agent committed its work itself', 'info');
      } else if (!files.length && report.noChange) {
        // the agent checked and found nothing to do: said once, with its reason – not tried again
        this.log(`nothing to change – ${firstLine(report.noChange)}`, 'warn');
        await this.comment(issue, cur, `Kurultay checked this ${asked ? 'request' : 'issue'} and found nothing to change:\n${report.noChange.slice(0, 1500)}\n\nIf something is still missing, say what in the description or in a comment with ${this.client.mention}.`);
        rmSync(this.progressPath(issue.key), { force: true });
        return finish(unchanged);
      }
      if (files.length && !committed.length && !prev?.ciFixRound && (await this.onlyComments(tree, files))) {
        // comments or spacing only: not a fix – no merge request, Jira hears that no problem was found. (For a pipeline that
        // checks the format it is one.) It is taken back, or a later run would hand it on – but not in a file that was changed
        // before this run: git would take that back, too. (When an earlier run is taken up again, what was changed is its
        // work, but for the person's own in their folder)
        const back = files.filter((f) => !(resuming ? before : was).has(f));
        this.log(`no problem found – the change touched only comments (${listed(files)}); no merge request${back.length ? ` – taken back: ${listed(back)}` : ''}`, 'warn');
        await this.comment(issue, cur, `Kurultay checked this ${asked ? 'request' : 'issue'} and found no problem to fix: the code needed no change${report.noChange ? `:\n${report.noChange.slice(0, 1500)}` : '.'}\n\nIf something is still missing, say what in the description or in a comment with ${this.client.mention}.`);
        if (back.length) await tree.git(['--literal-pathspecs', 'checkout', 'HEAD', '--', ...back], { allowFail: true });
        rmSync(this.progressPath(issue.key), { force: true });
        return finish({ status: 'no-change' });
      }
      if (!files.length && !committed.length) {
        this.log(`no change (status ${report.status}) – nothing to commit`, 'warn');
        await this.comment(issue, cur, `Kurultay worked on this ${asked ? 'request' : 'issue'} but produced no change (status: ${report.status}). Edit the description, or write a comment with ${this.client.mention}, to hand it over again.`);
        rmSync(this.progressPath(issue.key), { force: true });
        return finish(unchanged);
      }
      // the person committed it all themselves (Manual): the merge request is named by their (first) commit
      const theirs = hand ? (await tree.git(['log', '--reverse', '--no-merges', '--format=%s', `${startHead}..HEAD`], { allowFail: true })).stdout.split('\n')[0]?.trim() : '';
      const named = theirs || commitHeader(issue.summary, work);
      // more work after the first was handed on (it is on the branch, or merged): its commit says what was asked now
      const more = !!prev?.mr && (continued || !!prev.merged);
      const header = theirs || (more && asked && followUpHeader(asked, issue.key, named.split(':')[0])) || named;
      const words = asked?.filter((r) => !r.startsWith(FILES_SINCE));
      const said = (words?.length ? words : (asked ?? [])).map((r) => askedFor(r) ?? firstLine(r));
      const message = `${header}\n\n${issue.summary}\n\n${issue.url}\n${said.map((l) => `Follow-up: ${l}\n`).join('')}Done by Kurultay (${report.status}); build/tests: ${verify}.\n\nRefs: ${issue.key}`;
      if (files.length) await tree.commit(message, submodules.paths, files);
      const allFiles = [...new Set([...committed, ...files])].sort();
      const description = `${issue.url}\n\n${issue.summary}\n\n${said.length ? `Also asked:\n${said.map((l) => `- ${asCode(l)}`).join('\n')}\n\n` : ''}Done by Kurultay – status: ${report.status}, build/tests: ${verify}.\n\nChanged files:\n${allFiles.map((f) => `- ${f}`).join('\n')}`;
      if (!url) {
        // a local folder with no remote: the work is committed on its branch there, nothing goes anywhere
        rmSync(this.progressPath(issue.key), { force: true });
        this.log(`committed on ${branch} (the branch is in your repository ${local}) – it has no remote: push it and open the merge request yourself`, 'warn');
        await this.comment(issue, cur, `Kurultay committed the work on the branch {{${branch}}} (from {{${target}}}) in a local folder that has no remote; it is not pushed.\nChanged files: ${allFiles.slice(0, 20).map((f) => `{{${f}}}`).join(', ')}`);
        return finish({ status: 'merge-request', mr: `${branch} (local, not pushed)` });
      }
      if (!hand) {
        // Auto: into the branch the person chose in the Git panel, else the one the work began on – not one of their own
        // that is not on the server: no merge request can go into it
        let into = readChoice(issue.key, this.home)?.into ?? target;
        if (local && (await tree.git(['rev-parse', '--verify', '--quiet', `refs/remotes/${await tree.remote()}/${into}`], { allowFail: true })).code) {
          const usual = this.gitlab.targetBranch?.trim() || (await tree.defaultBranch().catch(() => into));
          if (usual !== into) this.log(`target\t${into} is not on the server – the ${requestName(this.gitKind)} goes into ${usual}`, 'info');
          into = usual;
        }
        if (into !== target) write({ target: (target = into) });
      }
      // (read before the push: after it nothing of the work is left to a git command that a stop would end)
      const head = (await tree.git(['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim();
      const mr: MergeRequest | undefined = await this.inRepo(repoKey, () => openRequest(this.gitKind, tree, url, this.gitlab, { branch, target, title: prev?.merged ? header : named, description, ...(hand?.pushed ? { pushed: true } : {}), ...(hand?.url ? { url: hand.url } : {}) }, this.handFetch));
      if (mr?.url && head) this.opts.pushed?.(mr.url, head);
      if (mr?.target) write({ target: (target = mr.target) });
      const what = requestName(this.gitKind);
      const link = mr?.url ?? `branch ${branch} (the server did not return a ${what} link)`;
      // (with no token there may only be the page that opens it)
      const isOpen = !!mr && (!!mr.iid || (this.gitKind === 'gitlab' && !/\/merge_requests\/new\b/.test(mr.url ?? '')));
      rmSync(this.progressPath(issue.key), { force: true });
      this.log(`${mr?.existed ? `${what} updated` : isOpen ? `${what} opened` : `branch pushed – open the ${what}`}: ${link}`, 'ok');
      await this.comment(
        issue,
        cur,
        [
          isOpen ? `Kurultay ${mr?.existed ? `updated the ${what}` : `opened a ${what}`}: ${mr?.url ? `[${mr.url}|${mr.url}]` : link}` : mr?.url ? `Kurultay pushed the branch; open the ${what} here: [${mr.url}|${mr.url}]` : `Kurultay pushed the branch; open its ${what} on the server.`,
          ...(asked ? [`Done on request: ${asked.map((r) => firstLine(r)).join(' · ').slice(0, 400)}`] : []),
          `Branch: {{${branch}}} → {{${target}}}`,
          `Build/tests: ${verify} · status: ${report.status}`,
          `Changed files: ${allFiles.slice(0, 20).map((f) => `{{${f}}}`).join(', ')}${allFiles.length > 20 ? ` (+${allFiles.length - 20})` : ''}`,
        ].join('\n'),
      );
      if (this.jira.transition && mr && !cur.ciFixRound) {
        const name = this.jira.transition;
        const why = await this.hand.transition(issue.key, name).then((moved) => (moved ? '' : `no transition "${name}" in its workflow`), (e: unknown) => `its status is not changed to "${name}" – ${errorMessage(e).slice(0, 300)}`);
        if (why) this.log(why, 'warn');
      }
      // the pipeline of the pushed commit is looked at by the next passes – nothing waits for it
      const followCi = this.gitlab.token && this.gitlab.followPipeline !== false && mr;
      const sha = followCi ? head : '';
      write({ ci: sha ? { sha, repo: url, target, since: new Date().toISOString(), round: cur.ciFixRound ?? 0 } : undefined, ciFixRound: undefined });
      if (sha) this.log(`pipeline\t${!this.opts.chosenPlace ? 'its result is looked at by the next passes' : manual ? 'its result is for you to look at (Manual)' : 'its result is looked at when the list is read, and every 5 minutes'}`, 'info');
      follow(mr?.iid);
      // (`target` is the merge request's own by now, also of one that was open already)
      write({ told: isOpen && !cur.unsaid ? head || undefined : undefined, ...(mr ? { mrInto: target } : {}) });
      return finish({ status: 'merge-request', mr: mr?.url ?? cur.mr });
    } catch (e) {
      const error = errorMessage(e).slice(0, 500);
      if (isOutage(e) && !this.opts.signal?.aborted) {
        const wait = fmtWait(this.maxWaitMs);
        this.log(`no model answered for ${wait} – paused; the next issue goes on, this one continues later from where it stopped`, 'warn');
        if (!cur.notified) await this.comment(issue, cur, `Kurultay paused this issue: no model has answered for ${wait} (${error}). The work so far is kept; Kurultay keeps trying and goes on from where it stopped.`);
        write({ status: 'waiting', error, stopped: `no model answered for ${wait}`, notified: true });
        return { status: 'waiting', error };
      }
      if (this.opts.signal?.aborted) {
        // stopped from outside (Ctrl+C, shutdown): the next start goes on from here
        write({ status: 'working', stopped: 'Kurultay was stopped' });
        return { status: 'working', error };
      }
      // said in the app (the issue's row and log), not on the issue: a failure is the person's to look at, not the issue's readers'
      this.log(`failed – ${error}`, 'fail');
      return finish({ status: 'failed', error });
    } finally {
      working.get(repoKey)?.delete(issue.key);
      if (cur.unfinished) await leaves?.();
      if (this.opts.filesGo) this.filesGo(prev, cur, write);
    }
  }

  /**
   * The run, with Jira watched alongside: every pollSeconds the issue is read again and a
   * changed description or a new @kurultay comment goes to the running agent; a run that ends
   * before an agent could read it is followed by one more run for it. No model answering for
   * maxWaitMinutes stops the run (ModelsDownError).
   */
  /**
   * A local repository's work tree for the issue (git worktree): its own folder on the issue's branch,
   * made from the branch the person's folder is on – their folder, its branch and what they did not
   * commit are not touched, so they can go on working there. Taken up again when it is there. `stays`: the commits stay
   * on the branch the work started from – not on the issue's, also when one is there.
   */
  private async localTree(repo: GitRepo, dir: string, branch: string, cur: IssueState, write: (s: Partial<IssueState>) => void, manual = false, stays = false): Promise<Opened> {
    const tree = new GitRepo(dir, this.gitlab, this.opts.signal);
    const exists = !stays && (await repo.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true })).code === 0;
    let target = cur.localTarget;
    if (!target) {
      const on = (await repo.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim();
      if (!on || on === 'HEAD') throw new Error(`${repo.dir} is not on a branch (detached HEAD) – check out the branch the work should start from`);
      target = on === branch ? await repo.defaultBranch().catch(() => 'main') : on;
    }
    const made = !(await repo.hasTree(dir));
    const there = made && !exists && !stays ? await this.fromServer(repo, branch, target) : undefined;
    if (made) {
      // Manual with no branch yet: the tree stands on the commit it starts from (the branch comes with the first commit)
      const r = await repo.addTree(dir, exists ? [dir, branch] : there ? ['-b', branch, dir, there] : manual ? ['--detach', dir, target] : ['-b', branch, dir, target], { allowFail: true });
      if (r.code !== 0) throw new Error(`could not make a work tree of ${repo.dir} for ${branch}: ${(r.stderr || r.stdout).trim().split('\n')[0]}${/already (checked out|used by worktree)/.test(r.stderr) ? ` – ${branch} is checked out in your folder: switch it to another branch, then run the issue again` : ''}`);
    } else if (exists && !openWork(gitDirOf(dir)) && (await tree.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim() === 'HEAD') {
      // the tree let go of its branch when the work ended (so the person could check it out): it takes it again …
      const said = (r: { stdout: string; stderr: string }) => /^CONFLICT.*$/m.exec(r.stdout)?.[0] ?? (r.stderr || r.stdout).trim().split('\n')[0];
      let r: { code: number; stdout: string; stderr: string } | undefined;
      // … with what was committed here meanwhile: the branch never stood on that (on its own commits it did, also when
      // they were written again since – amended, rebased)
      const at = (await tree.git(['rev-parse', 'HEAD'])).stdout.trim();
      if (!(await tree.git(['rev-list', '-g', `refs/heads/${branch}`], { allowFail: true })).stdout.split('\n').includes(at)) {
        const m = await tree.git(['merge', '--quiet', '-m', `Merge branch '${branch}'`, `refs/heads/${branch}`], { allowFail: true });
        if (m.code !== 0) {
          await tree.git(['merge', '--abort'], { allowFail: true });
          throw new Error(`what was committed in ${dir} while your folder had ${branch} does not go together with it (${said(m)}): run "git merge ${branch}" there, then run ${basename(dir)} again`);
        }
        r = await tree.git(['branch', '--quiet', '-f', branch, 'HEAD'], { allowFail: true });
      }
      if (!r?.code) r = await tree.git(['checkout', '--quiet', branch], { allowFail: true });
      if (r.code !== 0) throw new Error(`${branch} is checked out in your folder – switch it to another branch, then run ${basename(dir)} again (${said(r)})`);
    }
    if (exists && manual) await tree.upTo(branch);
    write({ localTarget: target });
    return { tree, target, continued: exists || !!there, kept: true, submodules: await repo.submodulesOf(tree, made), ...(there ? { fromServer: true } : {}) };
  }

  /**
   * In project: the person's folder itself. Auto works on the issue's branch there (made from the branch the folder is
   * on, their changes not committed go along and stay theirs: only the work's own files are committed); Manual stays on
   * the folder's branch, and the person is asked at the first commit. A follow-up switches the folder to the issue's
   * branch, or, before there is one, to the branch the work was done on (`last`): the person may have gone to another
   * one for other work meanwhile (git refuses when a change of theirs would be lost: then it says so).
   */
  private async inProject(repo: GitRepo, branch: string, cur: IssueState, write: (s: Partial<IssueState>) => void, manual: boolean, stays: boolean, last: Array<string | undefined>): Promise<Opened> {
    const on = (await repo.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim();
    // (a rebase that is not finished leaves the folder on no branch)
    if (!on || on === 'HEAD') nothingOpen(repo.dir);
    if (!on || on === 'HEAD') throw new Error(`${repo.dir} is not on a branch (detached HEAD) – check out the branch the work should start from`);
    const exists = !stays && (await repo.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true })).code === 0;
    // (on the issue's branch still, its work cleaned: into the one it went into before)
    const target = cur.localTarget ?? (on === branch ? cur.target ?? (await repo.defaultBranch().catch(() => 'main')) : on);
    const go = async (args: string[], what: string) => {
      nothingOpen(repo.dir);
      const r = await repo.git(args, { allowFail: true });
      if (r.code !== 0) throw new Error(`${what} in ${repo.dir}: ${refusal(r)}${/would be overwritten|already (checked out|used by worktree)/.test(r.stderr) ? ` – ${/already/.test(r.stderr) ? `${branch} is checked out in a work tree: Clean it, or run the issue in its work tree` : 'commit or put aside your changes there first'}` : ''}`);
    };
    // (a Manual work that was begun already stays where it is: the first commit asks for its branch)
    let there = exists || stays || (manual && last.length) ? undefined : await this.fromServer(repo, branch, 'HEAD');
    // (committed here since the work began – in Manual, on the branch it began on: the work's branch is made from there, and
    // what the server has is taken into it)
    const began = there && cur.workStart ? await this.startedOn(repo, last) : undefined;
    const joins = !!there && !!cur.workStart && !!Number((await repo.git(['rev-list', '--count', began ? `refs/heads/${began}` : 'HEAD', '--not', cur.workStart, '--remotes'], { allowFail: true })).stdout.trim());
    if (joins) there = undefined;
    const work = exists || there ? branch : await this.startedOn(repo, last);
    const switched = !!work && on !== work;
    // (kept before the folder goes to another branch: a stop does not wait for that, and git comes to its end all the
    // same – the next run finds the folder on the issue's branch, and nothing said where it came from)
    this.opts.signal?.throwIfAborted();
    const was = cur.localTarget;
    write({ localTarget: target });
    try {
      if (switched) await go(there ? ['checkout', '--quiet', '-b', branch, there] : ['checkout', '--quiet', work, '--'], `could not switch to ${work}${there ? ', which the server has' : ''}`);
      if (switched) this.log(`branch\tyour folder was on ${on} – switched to ${work}, where the work of this issue is`, 'info');
      if (!exists && !there && !manual) await go(['checkout', '--quiet', '-b', branch], `could not make the branch ${branch}`);
    } catch (e) {
      // (git refused: the person may start it from another branch. A hook of theirs that fails is an error of git's too, and
      // the folder is on the other branch all the same: where it came from is still to be known)
      if (!this.opts.signal?.aborted && (await repo.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim() === on) write({ localTarget: was });
      throw e;
    }
    return { tree: repo, target, continued: exists || joins || !!there, kept: true, submodules: await repo.submodules(), ...(there ? { fromServer: true } : {}), ...(switched ? { switchedFrom: on } : {}) };
  }

  /**
   * The issue's branch on the server, for a work that has none here (another PC had it, a colleague, a work in Git
   * before): it goes on from there. None, or one that was merged (all in `start` already, or as Kurultay saw it): the
   * branch is new, made from that. A server that cannot be reached: as it was last fetched.
   */
  private async fromServer(repo: GitRepo, branch: string, start?: string): Promise<string | undefined> {
    if (!(await repo.git(['remote'], { allowFail: true })).stdout.trim()) return undefined;
    const ref = `refs/remotes/${await repo.remote()}/${branch}`;
    let there = await repo.onServer(branch);
    if (there === undefined) {
      there = (await repo.git(['rev-parse', '--verify', '--quiet', ref], { allowFail: true })).stdout.trim();
      this.log(`branch\tthe server could not be asked for ${branch} – ${there ? 'it is taken as it was last fetched' : 'as last fetched, it is not there'}`, 'warn');
    }
    if (!there || (start && (await repo.within(there, start))) || (await repo.over(there))) return undefined;
    // (by its commit when it could not be kept as the remote's branch here)
    return (await repo.git(['rev-parse', '--verify', '--quiet', ref], { allowFail: true })).stdout.trim() === there ? ref : there;
  }

  /**
   * What others pushed to the issue's branch, taken into the folder that is on it (`fetched`: it was just read). When it
   * does not go together with what is here the run ends, the folder as it was: the push at its end would be refused.
   */
  private async takeTheirs(tree: GitRepo, branch: string, fetched: boolean, resuming: boolean, cur: IssueState, write: (s: Partial<IssueState>) => void): Promise<boolean> {
    const at = await tree.remote();
    const ref = fetched ? `refs/remotes/${at}/${branch}` : await this.fromServer(tree, branch);
    const there = ref && (await tree.git(['rev-parse', '--verify', '--quiet', ref], { allowFail: true })).stdout.trim();
    // (what was written again here – amended, rebased – would be there twice)
    if (!there || (await tree.had(branch, there))) return false;
    const head = (await tree.git(['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim();
    const r = await tree.takeIn(there, `Merge branch '${branch}' of ${at}`);
    if (r.why !== undefined) {
      const what = `${branch} has new commits on the server`;
      // the agent's unfinished work is in the same files: it is finished first, the next Run takes them in
      if (resuming && !r.conflict && r.files?.length && !Number((await tree.git(['rev-list', '--count', 'HEAD', '--not', there], { allowFail: true })).stdout.trim())) {
        this.log(`branch\t${what} that change what is not committed here (${listed(r.files)}) – not taken in yet`, 'warn');
        return false;
      }
      if (r.left) throw new Error(`${what}, and git could not write all of them in ${tree.dir}: ${r.why}. What it had written is there now, not committed: ${listed(r.left)} – put these back (and close what has the other file open), then run it again`);
      throw new Error(r.files?.length && !r.conflict
        ? `${what} that change files with changes of yours in ${tree.dir} (${listed(r.files)}) – commit or put aside your changes there first, then run it again`
        : `${what} that do not go together with the ones here: ${r.conflict ? `both change ${listed(r.files!)}` : r.why}. Nothing was changed – merge ${at}/${branch} into ${branch} in ${tree.dir} (git merge), then run it again`);
    }
    // (the work's own is what the server does not have – brought up to it, only when nothing was committed here: what was
    // sent already, its merge request not opened, is the work's)
    if (cur.workStart && (r.took === 'merged' || cur.workStart === head)) write({ workStart: there });
    this.log(`branch\tthe new commits of ${branch} on the server are taken in`, 'info');
    return true;
  }

  /** In project, no branch of the issue yet: the first of these branches that is (still) there – where the work was done */
  private async startedOn(repo: GitRepo, names: Array<string | undefined>): Promise<string | undefined> {
    for (const n of names) if (n && (await repo.git(['rev-parse', '--verify', '--quiet', `refs/heads/${n}`], { allowFail: true })).code === 0) return n;
    return undefined;
  }

  /**
   * Where the commits of a work began when that was not kept: the last one it shares with the branch it started from. A
   * work tree of the person's folder has that one beside it (`beside`) – else as the server has it, or, when it is not
   * there, the one new works go into.
   */
  private async beganAt(tree: GitRepo, target: string, beside: boolean): Promise<string | undefined> {
    const at = `refs/remotes/${await tree.remote()}/`;
    for (const ref of [...(beside ? [`refs/heads/${target}`] : []), at + target, at + (await tree.defaultBranch().catch(() => target))]) {
      const base = (await tree.git(['merge-base', 'HEAD', ref], { allowFail: true })).stdout.trim();
      if (base) return base;
    }
    return undefined;
  }

  /** Finish: what the comment on the issue says of the work, and how it stands from now on. Nothing its merge request got since the issue heard of it: no comment. */
  private async closed(issue: JiraIssue, cur: IssueState, tree: GitRepo, c: NonNullable<IssueRunReport['close']>): Promise<Pick<IssueState, 'status' | 'mr' | 'mrInto' | 'pushed' | 'told'>> {
    const what = requestName(this.gitKind);
    const git = async (...args: string[]) => (await tree.git(args, { allowFail: true })).stdout.trim();
    const say = async (first: string, commits: string[] = []) => {
      const files = commits.length ? [...new Set((await git('log', '--no-walk', '--format=', '--name-only', ...commits.slice(0, 200))).split('\n').filter(Boolean))].sort() : [];
      this.log(`finished\t${first.replace(/[{}]{2}/g, '')}`, 'ok');
      await this.comment(issue, cur, [first, ...(files.length ? [`Changed files: ${files.slice(0, 20).map((f) => `{{${f}}}`).join(', ')}${files.length > 20 ? ` (+${files.length - 20})` : ''}`] : [])].join('\n'));
    };
    const began = [c.from ?? cur.workStart].filter((x): x is string => !!x);
    if (c.mr) {
      // what the issue has not heard of: the work's own commits since the merge request was opened, or since the last Finish
      const told = cur.told && (await tree.git(['cat-file', '-e', `${cur.told}^{commit}`], { allowFail: true })).code === 0 ? [cur.told] : [];
      const { commits } = await tree.madeHere([...began, ...told]);
      if (commits.length) await say(`Kurultay updated the ${what} with ${plural(commits.length, 'commit')}: [${c.mr}|${c.mr}]`, commits);
      else this.log(`finished\tthe ${what} stands as it was`, 'ok');
      return { status: 'merge-request', mr: c.mr, mrInto: c.mr === cur.mr ? cur.mrInto : undefined, told: cur.unsaid ? cur.told : await git('rev-parse', 'HEAD') };
    }
    const { commits, sure } = await tree.madeHere(began);
    // no branch was chosen: what was committed went to the one the work started from in a terminal – or was pulled, and is others'
    const on = c.branch ?? (c.stay || sure ? c.home : undefined);
    if (!commits.length || !on) {
      await say('The work on this issue was closed in Kurultay: nothing was committed.');
      return { status: 'no-change' };
    }
    const from = c.branch && c.target ? ` (from {{${c.target}}})` : '';
    if (!(await git('remote'))) {
      await say(`Kurultay committed the work on the branch {{${on}}}${from} in a local folder that has no remote; it is not pushed.`, commits);
      return { status: 'merge-request', mr: `${on} (local, not pushed)` };
    }
    if (!c.branch) {
      const sha = commits[0]!;
      await say(`Kurultay pushed the work straight to {{${on}}} (no ${what}): {{${sha.slice(0, 8)}}}`, commits);
      return { status: 'merge-request', mr: `pushed to ${on} – no ${what}`, pushed: { target: on, sha } };
    }
    // (with no token, nothing here knows whether one was opened on the server)
    const knows = !!this.gitlab.token;
    await say(`Kurultay pushed the work on the branch {{${on}}}${from}${knows ? `; it has no ${what} yet` : ''}.`, commits);
    return { status: 'merge-request', mr: `${on}${knows ? ` – no ${what} yet` : ''}` };
  }

  /** every changed file existed before and differs only in comments or spacing */
  private async onlyComments(tree: GitRepo, files: string[]): Promise<boolean> {
    for (const f of files) {
      const before = await tree.git(['show', `HEAD:${f}`], { allowFail: true });
      if (before.code !== 0) return false;
      let after: string;
      try {
        after = readFileSync(join(tree.dir, f), 'utf8');
      } catch {
        return false;
      }
      if (!onlyComments(f, before.stdout, after)) return false;
    }
    return true;
  }

  private async runWatched(issue: JiraIssue, cur: IssueState, root: string, task: string, write: (s: Partial<IssueState>) => void, setTask: (t: string) => void, files: ReadFiles, project?: IssueRunContext['project'], switchedFrom?: string) {
    const inbox = new Inbox();
    const ctl = new AbortController();
    const stop = () => ctl.abort(this.opts.signal?.reason ?? new Error('stopped'));
    this.opts.signal?.addEventListener('abort', stop, { once: true });
    let outage: () => number | undefined = () => undefined;
    // the look at Jira ends with the run: what it still fetches then comes too late
    const over = new AbortController();
    ctl.signal.addEventListener('abort', () => over.abort(ctl.signal.reason), { once: true });
    let looking: Promise<void> | undefined;
    let fetching: Promise<void> | undefined;
    const progressFile = this.progressPath(issue.key);
    /** files Jira did not give, and how often they were asked for */
    const tried = new Map<string, number>();
    const tell = (all: string[]): void => {
      for (const m of all) inbox.post(m);
      this.log(`the issue changed while working – ${all.map(firstLine).join(' · ').slice(0, 200)}`, 'change');
    };
    const look = async (): Promise<void> => {
      try {
        const now = await abortable(this.client.issue(issue.key), over.signal);
        const msgs: string[] = [];
        if (now.description !== cur.description) msgs.push(changeText(cur.description ?? '', now.description, this.client.mention));
        else if (now.summary !== cur.summary) msgs.push(`The summary is now: ${now.summary}`);
        const comments = this.newRequests(now, cur);
        msgs.push(...comments.map((c) => commentText(c, this.client.mention)));
        if (msgs.length) {
          tell(msgs);
          write({ description: now.description, summary: now.summary, hash: issueHash(now), requests: [...(cur.requests ?? []), ...msgs], ...(comments.length ? { lastComment: comments[comments.length - 1].id } : {}) });
        }
        // (its files beside the next looks: a large one may take minutes, and what is written meanwhile does not wait for it)
        if (now.files?.some(wanted)) fetching ??= fetch(now).finally(() => (fetching = undefined));
      } catch (e) {
        if (!over.signal.aborted) this.log(`could not read the issue (${errorMessage(e)}); trying again in ${Math.round(this.pollMs / 1000)} s`, 'warn');
      }
    };
    const wanted = (f: JiraFile): boolean => cur.files?.[f.id] === undefined && (tried.get(f.id) ?? 0) < FILE_TRIES;
    const fetch = async (now: JiraIssue): Promise<void> => {
      try {
        const r = await readIssueFiles({ client: this.client, files: now.files!, kept: cur.files, only: wanted, text: saidIn(now), see: this.opts.see, signal: over.signal });
        for (const u of r.unread) if (u.later) tried.set(u.id, (tried.get(u.id) ?? 0) + 1);
        write({ files: { ...cur.files, ...r.kept } });
        // (said once: the first look may have said it)
        const known = new Set(files.unread.map((u) => u.id));
        this.sayFiles({ ...r, unread: r.unread.filter((u) => !known.has(u.id)) }, r.fresh);
        const seen = new Set([...Object.keys(r.kept), ...r.unread.map((u) => u.id)]);
        files.unread = [...files.unread.filter((u) => !seen.has(u.id)), ...r.unread];
        files.marks = r.marks;
        // (a run that goes on with the work later is told of all of them anyway: it is no request to keep)
        if (r.fresh.length) tell([`${NEW_FILES}\n${r.fresh.join(' ')}`]);
      } catch (e) {
        if (!over.signal.aborted) this.log(`could not read the issue's files (${errorMessage(e)}); trying again in ${Math.round(this.pollMs / 1000)} s`, 'warn');
      }
    };
    const poll = async (): Promise<void> => {
      const since = outage();
      if (since !== undefined && Date.now() - since >= this.maxWaitMs) {
        ctl.abort(new ModelsDownError(`no model has answered since ${new Date(since).toISOString()}`));
        return;
      }
      await (looking ??= look().finally(() => (looking = undefined)));
    };
    // a goal added in the app while the agent works: it reads it at its next step (the app
    // nudges at once; the regular look catches it otherwise)
    const goalCheck = () => {
      const goals = this.opts.goals?.pending(issue.key) ?? [];
      if (!goals.length) return;
      this.opts.goals!.take(issue.key);
      const msgs = goals.map(goalText);
      for (const m of msgs) inbox.post(m);
      this.log(`new note while working – ${goals.map((g) => firstLine(titleOf(g))).join(' · ').slice(0, 200)}`, 'change');
      write({ requests: [...(cur.requests ?? []), ...msgs] });
    };
    this.nudgeGoals = goalCheck;
    const timer = setInterval(() => {
      goalCheck();
      void poll();
    }, this.pollMs);
    timer.unref?.();
    const ctx: IssueRunContext = {
      signal: ctl.signal,
      inbox,
      asked: () => cur.requests ?? [],
      key: issue.key,
      onCheckpoint: (snap) => {
        try {
          mkdirSync(dirname(progressFile), { recursive: true });
          writeFileSync(progressFile, JSON.stringify({ ...snap, at: new Date().toISOString() }));
        } catch {
          /* best effort */
        }
      },
      watchOutage: (fn) => (outage = fn),
      maxWaitMs: this.maxWaitMs,
      retryMs: this.retryMs,
      project,
      ...(switchedFrom ? { switchedFrom } : {}),
    };
    try {
      let report = await this.opts.run(root, task, ctx);
      // changes that came when no agent was running any more: one more run for them (at most 3)
      for (let round = 0; round < 3 && !ctl.signal.aborted; round++) {
        // the person handed the work on: nothing is waited for, and no agent starts – what came since is for the next Run
        if (report.hand || report.close) break;
        // (a look that is under way may have begun before the last word, and what is fetched before the last file)
        await looking;
        await fetching;
        await poll();
        await fetching;
        goalCheck();
        const unread = inbox.unread();
        if (!unread.length) break;
        inbox.clear();
        task = `${taskOf({ ...issue, description: cur.description ?? issue.description, summary: cur.summary ?? issue.summary }, this.client.mention)}${files.marks.length || files.unread.length ? `\n\n${filesText(files)}` : ''}\n\n# New request\nThe work done so far is already in the work tree. The request changed while it was being done – do this now, on top of it:\n\n${unread.join('\n\n---\n\n')}`;
        setTask(task);
        this.log('one more run for the change that came at the end', 'change');
        const before = report.changedFiles;
        report = await this.opts.run(root, task, ctx);
        // the earlier runs' files are in the work tree too: all of them are this work's
        report = { ...report, changedFiles: [...new Set([...before, ...report.changedFiles])].sort() };
      }
      if (ctl.signal.aborted) throw ctl.signal.reason;
      return report;
    } catch (e) {
      throw ctl.signal.aborted ? (ctl.signal.reason ?? e) : e;
    } finally {
      clearInterval(timer);
      over.abort(new Error('the run is over'));
      await looking;
      await fetching;
      this.nudgeGoals = undefined;
      this.opts.signal?.removeEventListener('abort', stop);
    }
  }

  /** Put the files of an interrupted run back into the work tree; returns what it had done. */
  private restore(key: string, root: string): WorkSnapshot | undefined {
    const file = this.progressPath(key);
    if (!existsSync(file)) return undefined;
    try {
      const snap = JSON.parse(readFileSync(file, 'utf8')) as WorkSnapshot;
      for (const [p, content] of Object.entries(snap.files ?? {})) {
        const abs = join(root, safeRelPath(root, p));
        if (content === null) rmSync(abs, { force: true });
        else {
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, content);
        }
      }
      this.log(`resume\t${plural(Object.keys(snap.files ?? {}).length, 'file')} of the interrupted work put back`, 'info');
      return snap;
    } catch (e) {
      this.log(`could not read the saved progress (${errorMessage(e)}); the work tree is used as it is`, 'warn');
      return undefined;
    }
  }

  /**
   * A few English words for the work, from a model (the fast/helper one when there is one): the
   * end of the branch name and the merge request title. No model, or no usable answer: undefined
   * (the branch is the plain kurultay/<KEY>).
   */
  private async describe(issue: JiraIssue): Promise<{ type: string; words: string } | undefined> {
    // only when asked for (Settings › Jira): the branch is as Settings › Git says, the title the issue's summary
    if (this.jira.describeBranch !== true) return undefined;
    try {
      const app = await abortable(createApp({ root: this.home, config: this.opts.config, requireModels: true, discoverTimeoutMs: 15_000, learn: false }), this.opts.signal);
      if (!app.router.size) return undefined;
      const text = taskOf(issue, this.client.mention).slice(0, 2500);
      // the skills tagged deliver say how commits and merge requests are named here
      const deliver = stageGuidance(SkillRegistry.discover(this.home, { stateDir: app.stateDir, extraPaths: app.config.skills.paths, disabled: app.config.skills.disabled, includeUser: app.config.skills.includeUser }), ['deliver'], 2000);
      const r = await app.router.chat(
        {
          messages: [{ role: 'user', content: `Name this piece of work for a git branch and a Conventional Commits message: its type (one of ${COMMIT_TYPES.join(', ')}), a slash, then 2 to 5 simple lowercase English words joined by hyphens that say what changes. Examples: feat/show-threat-id-column, fix/login-timeout. Answer with that one line only.${deliver ? `\n\n${deliver}` : ''}\n\n# BRANCH NAME\n${text}` }],
          temperature: 0,
          maxTokens: 400,
          purpose: 'branch.name',
          signal: abortAfter(this.opts.signal, 90_000),
        },
        { role: 'fast', recoveryWaitMs: 0, attemptsPerModel: 1 },
      );
      const work = describeWork(r.content);
      if (work) branchName(issue.key, this.gitlab.branchPrefix, work.words); // a name git would refuse is not used
      return work;
    } catch (e) {
      if (this.opts.signal?.aborted) throw e;
      this.log(`no model could name the branch (${errorMessage(e).slice(0, 120)}) – it is ${branchName(issue.key, this.gitlab.branchPrefix)}`, 'warn');
      return undefined;
    }
  }

  private async comment(issue: JiraIssue, cur: IssueState, text: string): Promise<void> {
    const before = cur.unsaid;
    let id: string | undefined;
    try {
      if (this.jira.comment !== false) id = await this.hand.comment(issue.key, text);
      if (id) cur.own = [...(cur.own ?? []), id].slice(-50);
      delete cur.unsaid;
    } catch (e) {
      cur.unsaid = errorMessage(e).slice(0, 500);
      this.log(`could not write the comment – ${errorMessage(e)}`, 'warn');
    }
    if (id || cur.unsaid !== before) this.save(issue.key, cur);
  }

  /** Look at Jira every few minutes until stopped; network or server errors only skip one round. */
  private watching = false;

  async watch(): Promise<void> {
    this.watching = true;
    const minutes = this.opts.intervalMinutes ?? this.jira.intervalMinutes ?? 5;
    this.log(`watching ${this.jira.url} every ${minutes} min for the issues handed to Kurultay`, 'pass');
    while (!this.opts.signal?.aborted) {
      try {
        await this.pass();
      } catch (e) {
        this.log(`Jira: ${errorMessage(e)} – trying again in ${minutes} min`, 'warn');
      }
      await sleep(minutes * 60_000, this.opts.signal).catch(() => undefined);
    }
  }
}

/** Where an issue's local copy lives: the repository's shared clone and the issue's work tree. */
export function issueWorkPaths(url: string, key: string, gitlab: Pick<GitLabConfig, 'workDir'> = {}, home = kurultayHome()): { clone: string; tree: string; trees: string; progress: string } {
  const clone = cloneFolder(resolve(gitlab.workDir ?? join(home, 'jira-work')), url);
  const safeKey = key.replace(/[^A-Za-z0-9._-]/g, '_');
  return { clone, trees: `${clone}.issues`, tree: join(`${clone}.issues`, safeKey), progress: join(home, 'jira-progress', `${safeKey}.json`) };
}

/**
 * Delete the local copy of an issue's repository: its work tree and saved progress, and – when no
 * other issue has a work tree in it – the repository's clone and its project folder (index,
 * architecture analysis, the repository's skills and rules). Global skills stay. The branch and
 * merge request on the server stay; the next run fetches and analyses again.
 */
export async function cleanIssueWork(url: string, key: string, gitlab: GitLabConfig = {}, home = kurultayHome(), opts: { keepShared?: boolean } = {}): Promise<{ removed: string[]; failed: string[] }> {
  const p = issueWorkPaths(url, key, gitlab, home);
  const project = projectFolder(url, home, gitlab);
  const removed: string[] = [];
  const failed: string[] = [];
  // Windows: git's read-only pack files and a handle closing late (EBUSY/EPERM) – tried again a few
  // times; what still cannot be deleted (a program has a file open) is reported, not waited for
  // the folder is moved away at once and deleted in the background (a clone of many files took long and held the app)
  const rm = async (f: string) => {
    if (!existsSync(f)) return;
    try {
      await removeSoon(f, home);
      removed.push(f);
    } catch (e) {
      failed.push(`${f} (${errorMessage(e).split('\n')[0].slice(0, 160)})`);
    }
  };
  // a git file-system monitor (core.fsmonitor) keeps the folder open on Windows: stopped first
  for (const dir of [p.tree, p.clone]) if (existsSync(join(dir, '.git'))) await new GitRepo(dir, gitlab).git(['fsmonitor--daemon', 'stop'], { allowFail: true, timeoutMs: 15_000 }).catch(() => undefined);
  // the folders go directly (git worktree remove would ask "try again?" on Windows when a file is held); git forgets the tree after
  await rm(p.tree);
  await rm(p.progress);
  // the agents' own folders for this work tree (their logs, sessions, caches) – kept outside it (agentHomeFor)
  await rm(join(home, 'agent-homes', projectSlug(p.tree)));
  // keepShared (its merge request was merged): the repository's clone and project folder stay – other issues, and
  // the person's skills of the repository, use them
  const others = opts.keepShared ? 1 : existsSync(p.trees) ? readdirSync(p.trees).filter((f) => f !== TRASH).length : 0;
  if (!others) {
    await rm(p.clone);
    if (existsSync(p.trees)) await removeSoon(p.trees, home);
    await rm(project);
  } else if (existsSync(join(p.clone, '.git'))) await new GitRepo(p.clone, gitlab).git(['worktree', 'prune'], { allowFail: true });
  // the folders that held them go when nothing else is left in them (jira-work, jira-progress)
  for (const dir of [dirname(p.clone), dirname(p.progress)]) {
    try {
      if (existsSync(dir) && !readdirSync(dir).filter((f) => f !== TRASH).length) {
        rmSync(dir, { recursive: true, force: true });
        removed.push(dir);
      }
    } catch {
      /* kept */
    }
  }
  return { removed, failed };
}

/**
 * The folder of a repository's shared state – index, architecture analysis, skills, rules – that
 * every issue of the repository uses: ~/.kurultay/projects/<group_project>. A name that is too long
 * is cut, and has the mark of the clone's folder at its end when that has one (see cloneFolder).
 */
export function projectFolder(url: string, home = kurultayHome(), gitlab: Pick<GitLabConfig, 'workDir'> = {}): string {
  let name: string;
  try {
    name = projectOf(url).path.replace(/[\\/]+/g, '_');
  } catch {
    name = repoSlug(url);
  }
  name = name.replace(/[^A-Za-z0-9._-]+/g, '_');
  const slug = repoSlug(url);
  const marked = name.length > 120 && basename(issueWorkPaths(url, '', gitlab, home).clone) === slug;
  return join(home, 'projects', marked ? `${name.slice(0, 80)}${slug.slice(-11)}` : name.slice(0, 120) || slug);
}

const fmtWait = (ms: number) => (ms >= 60_000 ? plural(Math.round(ms / 60_000), 'minute') : plural(Math.round(ms / 1000), 'second'));

/** a few paths for a log line */
const listed = (files: string[]) => `${files.slice(0, 8).join(', ')}${files.length > 8 ? ` (+${files.length - 8})` : ''}`;
/** what Kurultay writes before the words of a request: for the agent alone (goalText, changeText, commentText, FILES_SINCE) */
const LEAD = /^(The description of the issue was changed\.|Lines (added or changed|removed \(no longer asked for\)):|A comment( by .*)? asks:|Files (attached to|of) the issue\b.*:|Note added by the user in Kurultay\b.*:)$/;
/** what a request says in a line (a log, a comment on the issue): its files by their names */
const firstLine = (t: string) => {
  const all = spelled(t).split('\n');
  return cutAt((all.find((l) => l.trim() && !LEAD.test(l)) ?? all[0]).trim(), 120);
};
/** words of a person as the git server shows them as they are: no link, no list of its own, and an "@all" in them notifies nobody */
const asCode = (t: string) => {
  const fence = '`'.repeat(Math.max(0, ...(t.match(/`+/g) ?? []).map((m) => m.length)) + 1);
  return fence.length > 1 ? `${fence} ${t} ${fence}` : `\`${t}\``;
};
/**
 * What a request asks for in a line, in the words it was asked with: without what is surely the sign of a list or a
 * heading ("2. sütun" is the second column, "-1" a number, "--all" an option) and without its files. Nothing when it has
 * no such words – a file alone, lines only taken out of the description.
 */
function askedFor(request: string): string | undefined {
  const lines = spelled(request).replace(/\(attached: [^)\n]*\)/g, ' ').split('\n');
  // (of a changed description only what is new, and not where the work is done)
  const said = lines[0] === CHANGED ? lines.filter((l) => l.startsWith('+ ') && !/^\+\s*[*#-]*\s*(repo|repository|target[ _-]?branch)\s*[:=]/i.test(l)) : lines.filter((l) => !LEAD.test(l));
  const line = said.map((l) => l.replace(/^The summary is now: /, '').replace(/^\s*(?:(?:\*+|[+•–-]|#+|\d+\))\s+)+/, '').replace(/\s+/g, ' ').trim()).find((l) => /\p{L}/u.test(l));
  return line && cutAt(line, 120);
}
/** The header of a follow-up's commit: named by what was asked, so that two commits of an issue do not say the same (none: it was not said in words). */
export function followUpHeader(requests: string[], key: string, type: string): string | undefined {
  for (const r of requests) {
    if (r.startsWith(CI_FAILED)) return 'fix: the failed CI pipeline';
    const words = askedFor(r);
    // (no "fix: #12": GitLab closes its issue 12 with that)
    if (words) return headerOf(words.replace(/^#+(?=\d)/, ''), key, type);
  }
  return undefined;
}

/** A changed description as a request: what is new, what is gone, the whole text. */
function changeText(before: string, after: string, mention: string): string {
  // the mention and its settings ({repo: …}) are not part of the request
  const strip = (t: string) => t.replace(new RegExp(`${mention.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s*(?:\\{(?:\\{\\{[^}]*\\}\\}|[^}])*\\}|\\([^)]*\\)))?`, 'gi'), '');
  const { added, removed } = descriptionChange(strip(before), strip(after));
  return [
    CHANGED,
    ...(added.length ? ['Lines added or changed:', ...added.map((l) => `+ ${l}`)] : []),
    ...(removed.length ? ['Lines removed (no longer asked for):', ...removed.map((l) => `- ${l}`)] : []),
  ].join('\n');
}

function commentText(c: JiraComment, mention: string): string {
  return `A comment${c.author ? ` by ${c.author}` : ''} asks:\n${requestOf(c, mention) ?? ''}`;
}

/** The task of a run: the issue, what was asked since, and where an interrupted attempt stopped. */
/** A goal the user added in the app, as a request to the agent. */
export function goalText(goal: string): string {
  return `Note added by the user in Kurultay – a clarification or an extra goal; follow it on top of the issue:\n${goal.trim()}`;
}

function taskText(issue: JiraIssue, mention: string, o: { files: string; followUp: boolean; requests: string[]; resume?: WorkSnapshot; stopped?: string }): string {
  const parts = [taskOf(issue, mention), ...(o.files ? [o.files] : [])];
  if (o.requests.length) {
    parts.push(
      o.followUp
        ? `# Follow-up\nKurultay already worked on this issue; that work is on this branch (see git log). Do what is asked now, on top of it – keep what is done unless the request changes it:\n\n${o.requests.join('\n\n---\n\n')}`
        : `# Also asked\n${o.requests.join('\n\n---\n\n')}`,
    );
  }
  if (o.resume) {
    const files = Object.keys(o.resume.files ?? {});
    const todos = o.resume.todos?.length ? `\nTodo list at that point:\n${o.resume.todos.map((t) => `- [${t.status === 'completed' ? 'x' : t.status === 'in_progress' ? '~' : ' '}] ${t.content}`).join('\n')}` : '';
    parts.push(
      `# Continue the interrupted work\nAn earlier attempt at this stopped${o.stopped ? ` (${o.stopped})` : ''} after ${o.resume.step} step(s). Its changes are already in the work tree${files.length ? `: ${files.slice(0, 30).join(', ')}` : ''}. Check them, keep what is right and go on from there – do not start over. If the work turns out to be complete, run the checks and finish (status no_change when nothing is left to change).${todos}${o.resume.note ? `\nIts last note: ${o.resume.note.slice(0, 800)}` : ''}`,
    );
  }
  return parts.join('\n\n');
}

/**
 * Start `kurultay jira --watch` when the user logs in: a .cmd in the Windows Startup folder,
 * an autostart entry on Linux desktops. Returns the file written (or removed).
 */
/** Where `kurultay jira startup` puts its entry: the Windows Startup folder, or the Linux autostart folder. */
export function startupFile(opts: { platform?: NodeJS.Platform; appData?: string; home?: string } = {}): string {
  const platform = opts.platform ?? process.platform;
  const home = opts.home ?? process.env.HOME ?? process.env.USERPROFILE ?? '.';
  if (platform === 'win32') return join(opts.appData ?? process.env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'kurultay-jira.cmd');
  return join(home, '.config', 'autostart', 'kurultay-jira.desktop');
}

export function installStartup(opts: { remove?: boolean; node?: string; nodeArgs?: string[]; script?: string; config?: string; platform?: NodeJS.Platform; appData?: string; home?: string } = {}): { file: string; removed?: boolean } {
  const platform = opts.platform ?? process.platform;
  const node = opts.node ?? process.execPath;
  const script = opts.script ?? process.argv[1];
  const cfg = opts.config ? ` --config "${resolve(opts.config)}"` : '';
  // the flags Node was started with go into the start-up line too (e.g. --use-system-ca for a
  // company certificate in the Windows store) – without them the watch could not reach Jira
  const flags = (opts.nodeArgs ?? process.execArgv).filter((a) => a.startsWith('--') && !/^--(inspect|test|eval|print)/.test(a)).map((a) => ` ${a}`).join('');
  const home = opts.home ?? process.env.HOME ?? process.env.USERPROFILE ?? '.';
  const file = startupFile({ platform, appData: opts.appData, home });
  let body: string;
  if (platform === 'win32') {
    body = `@echo off\r\nrem Kurultay: Jira issues that mention @kurultay (log: %USERPROFILE%\\.kurultay\\jira.log)\r\nstart "Kurultay Jira" /min "${node}"${flags} "${script}" jira --watch${cfg}\r\n`;
  } else {
    body = `[Desktop Entry]\nType=Application\nName=Kurultay Jira\nExec="${node}"${flags} "${script}" jira --watch${cfg}\nX-GNOME-Autostart-enabled=true\nNoDisplay=true\n`;
  }
  if (opts.remove) {
    rmSync(file, { force: true });
    return { file, removed: true };
  }
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, body);
  return { file };
}

/** What the work trees of a repository share from its project folder: rules, skills and what was learnt about its build. */
const SHARED_STATE = ['rules', 'skills', 'review_rules.md', 'PROJECT_NOTES.md', 'submodules.json'];

/** Copy the shared state folders/files from one state dir to another (missing ones are skipped). */
export function copySharedState(src: string, dst: string, items: readonly string[] = SHARED_STATE): number {
  // the same folder (In project: the folder's own state): nothing to copy
  if (resolve(src) === resolve(dst)) return 0;
  let n = 0;
  for (const item of items) {
    try {
      if (item === 'skills') dropGoneSkills(join(src, item), join(dst, item));
      if (!existsSync(join(src, item))) continue;
      copyTree(join(src, item), join(dst, item));
      n++;
    } catch {
      /* best effort */
    }
  }
  return n;
}

/** the skills copied from the project folder, by their folder or file name (kept beside the copies) */
const COPIED = '.copied.json';

/**
 * A skill deleted or renamed in the project goes from the copy as well (the agent went on following it). Only what was
 * copied from there: a skill that is only in the work tree's own state stays.
 */
function dropGoneSkills(src: string, dst: string): void {
  const list = join(dst, COPIED);
  const now = existsSync(src) ? readdirSync(src) : [];
  let before: string[] = [];
  try {
    const v: unknown = JSON.parse(readFileSync(list, 'utf8'));
    if (Array.isArray(v)) before = v.filter((n): n is string => typeof n === 'string' && !!n && basename(n) === n && n !== '..' && n !== '.');
  } catch {
    /* none copied yet */
  }
  for (const n of before) if (!now.includes(n)) rmSync(join(dst, n), { recursive: true, force: true });
  if (!now.length && !before.length) return;
  mkdirSync(dst, { recursive: true });
  writeFileSync(list, JSON.stringify(now));
}

/** a comment's text without the mention */
function withoutMention(body: string, mention: string): string {
  const m = mention.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return body.replace(new RegExp(`${m}\\b`, 'gi'), '').trim();
}

/** what stands under an answer Kurultay writes to a comment of a merge request */
export const ANSWER_MARK = '— Kurultay';
/** Kurultay's answer, as the server has it: its own list of them may be gone, or it is from another computer */
const isAnswer = (n: { body: string }): boolean => n.body.trimEnd().endsWith(`\n${ANSWER_MARK}`);
/** … one that says it was done, and in which commit (Fix with AI, in either language) */
export const saysDone = (n: { body: string } | undefined): boolean => !!n && isAnswer(n) && /^(Done in |Yapıldı \()/.test(n.body);

/**
 * The discussions of a merge request Kurultay opened that wait for the person: a thread or a comment whose newest
 * note is a person's and newer than what was already handed over or answered – not a thread resolved before Kurultay
 * had a part in it.
 */
export function mrRequests(ds: MrDiscussion[], f: Pick<MrFollow, 'seen' | 'mine'>): MrDiscussion[] {
  const mine = new Set(f.mine);
  return ds.filter((d) => {
    const last = d.notes[d.notes.length - 1];
    if (!last || mine.has(last.id) || isAnswer(last) || last.id <= (f.seen[d.id] ?? 0)) return false;
    return !d.resolvable || !d.resolved || d.notes.some((n) => mine.has(n.id) || isAnswer(n));
  });
}

/** where a comment of a merge request is: a file and its line, or the merge request as a whole */
export function mrWhere(d: Pick<MrDiscussion, 'path' | 'line' | 'oldLine'>): string {
  return d.path ? `${d.path}${d.line ? `:${d.line}` : d.oldLine ? ` (removed line ${d.oldLine})` : ''}` : 'general';
}

/** what goes with the comments of a merge request handed to the agent (Fix with AI): weigh them with the person first */
export const MR_REVIEW_NOTE = [
  '# Review comments on the merge request',
  'Reviewers commented on the merge request whose branch this folder has. Do not change any file yet.',
  'Go through every comment below, one by one: what does it ask, and is it right here? Read the code it is on and what that code touches. Does the comment give a better solution than the code has now – more correct, safer, simpler, faster, closer to how this project does things?',
  'For each comment say what you think: if it is better, what you would change and how; if it is not better, or wrong here, explain why – plainly, so I can answer the reviewer.',
  'End your answer with one line per comment, in exactly this form: "Comment n: do – <what you would change, in one sentence>" – or "Comment n: skip – <why not, in one sentence the reviewer can read>".',
  'Then wait: I choose which ones you do. Do only what I choose.',
].join('\n');

/** A merge request comment as the agent gets it: its number, where it is, the code it is on and the whole thread. */
export function mrCommentText(d: MrDiscussion, mine: Set<number>, mention: string, n = 1, code?: string): string {
  const where = d.path ? `on ${d.path}${d.line ? (d.from ? ` lines ${d.from}-${d.line}` : ` line ${d.line}`) : d.oldLine ? ` (a removed line, ${d.oldLine} before)` : ''}` : 'on the merge request';
  const thread = d.notes.map((x) => `${mine.has(x.id) || isAnswer(x) ? 'Kurultay' : x.author.name || x.author.username || 'Reviewer'}: ${withoutMention(x.body, mention)}`).join('\n\n');
  return [
    `## Comment ${n} ${where}${d.sha ? ` (line numbers as of commit ${d.sha.slice(0, 8)})` : ''}`,
    ...(code ? [`The code it is about:\n\`\`\`\n${code}\n\`\`\``] : []),
    thread,
  ].join('\n\n');
}

/** the lines around a comment's line (marked »), as they were at the comment's commit – or as they are now */
export function codeAt(dir: string, d: Pick<MrDiscussion, 'path' | 'line' | 'oldLine' | 'from' | 'sha'>): string | undefined {
  const line = d.line ?? d.oldLine;
  if (!d.path || !line) return undefined;
  const then = d.sha && d.line ? gitNow(dir, ['show', `${d.sha}:${d.path}`]) : undefined;
  let text = then?.code === 0 ? String(then.stdout) : undefined;
  // (the commit is not here: the file as it is)
  if (text === undefined && d.line) {
    try {
      text = readFileSync(join(dir, d.path), 'utf8');
    } catch {
      return undefined;
    }
  }
  if (text === undefined) return undefined;
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (line > lines.length) return undefined;
  const first = d.line && d.from ? Math.max(d.from, line - 60) : line;
  const from = Math.max(1, first - 3);
  const to = Math.min(lines.length, line + 3);
  const w = String(to).length;
  const out: string[] = [];
  for (let i = from; i <= to; i++) out.push(`${i >= first && i <= line ? '»' : ' '} ${String(i).padStart(w)} | ${lines[i - 1]}`);
  return out.join('\n');
}

/** the agent's word on a numbered comment: a proposal (do, skip), or a report of its work (done, not done) – or words that decide nothing (no `do`) */
export interface CommentWord {
  do?: boolean;
  report: boolean;
  why?: string;
  /** what it said of the comment without deciding anything (after its proposal or report, when it has one) */
  says?: string;
  /** the turn it said it in */
  turn: number;
  /** what these words say of its work, which decides nothing: it did a comment it was not told to do – or did not (yet) do one it was told to */
  claims?: { done: boolean; turn: number };
}

/** small letters, the Turkish ones without what is on or under them (YAPILMADI, yapilmadi: yapılmadı); the text stays as long as it is */
const plainLetters = (s: string): string => s.replace(/[İIı]/g, 'i').toLowerCase().replace(/[şğüöç]/g, (c) => 'sguoc'['şğüöç'.indexOf(c)]!);
/** what may stand around a word: bold, code, quotation marks, a tick */
const MARKS = String.raw`[\s*_\x60"“”\p{Extended_Pictographic}\uFE0F]*`;
/** the end of a word, also of one with letters \b does not know (yapıldı) */
const WORD_END = String.raw`(?![\p{L}\p{N}_]|-\p{L})`;
/** what comes between a comment's name and what is said of it (a hyphen inside a name is none) */
const GAP = String.raw`(?:[:–—→|]|-+(?=\s|$)|\.(?=\s|$))`;
/** a line that names comments: "Comment 2", "## Comment 2", "- **Comment #2", "1. Yorum 2", "2. yorum", "Comments 1, 2 and 3" */
const COMMENT_LINE = new RegExp(String.raw`^[\s|#*_\x60•+\p{Extended_Pictographic}\uFE0F-]*(?:\[[ x]\]\s*)?(?:\d+[.)]\s+${MARKS})?(?:(?:comments?|yorum(?:lar)?)\s*(#?\d{1,4}(?:(?:\s*(?:,|&|and\b|ve\b)\s*|[-–])#?\d{1,4})*)|(\d{1,4})\.${MARKS}(?:comment|yorum))${WORD_END}(.*)$`, 'iu');
/** after the name: where the comment is (in brackets, a file and its line, "on …"), then what is said – or nothing: it is on the lines below */
const COMMENT_SAID = new RegExp(String.raw`^${MARKS}(?:(?:[:–—|-]${MARKS})?(?:\([^()]*\)|\[[^\]]*\]|(?:on\s+)?[^\s:|]+\.\w+:\d+(?:-\d+)?|on\s+(?:the (?:merge|pull) request|\S+(?:\s+line\s+\d+)?)(?:\s+\([^()]*\))?|(?:satır|lines?)\s*\d+)${MARKS})?(?:${GAP}(.*))?$`, 'iu');
/** the four words, as asked for and as models write them in Turkish (plainLetters); alone or with the reason after them, and none of two ("do, or skip if …") */
const DECISION = new RegExp(String.raw`^${MARKS}((?:my\s+|final\s+)?(?:decision|proposal|recommendation|verdict|status|karar(?:im)?|oneri(?:m)?|durum)${MARKS}:${MARKS})?(?:(not\s+done|could(?:\s+not|n['’]t)\s+be\s+done|skipped|yapilmadi|yapilamadi|yapmadim|yapamadim|uygulanmadi|uygulanamadi|atlandi)|(done|yapildi|uygulandi|tamamlandi)|(skip|atla(?:nsin|nacak)?)|(do(?:\s+(?:it|this))?|yap(?:ilsin|ilacak)?|uygula(?:nsin|nacak)?))${WORD_END}${MARKS}(?:[:–—→.,;!|-]+(?![:–—→.,;!|-]|\s*(?:or|veya|ya\s+da)${WORD_END})(.*)|(\(.*|(?:because|since|cunku)${WORD_END}.*))?$`, 'u');
/** words that begin by saying that it is not so, or not all of it: "not done yet", "I could not …", "değiştirilmedi" */
const NEGATED = new RegExp(String.raw`^${MARKS}(?:(?:i|it|this|that)\s+)?(?:not?|nothing|cannot|unable|failed|unchanged|left|part(?:ial)?ly|hayir|kismen|(?:could|can|did|do|does|was|is|has|have)(?:\s+not|n['’]?t)|\p{L}+m[ae](?:di(?:m|k|l[ae]r)?|mis))${WORD_END}`, 'u');

/** the comments a line names: "1, 2 and 4-6" */
function numbersOf(list: string): number[] {
  const out: number[] = [];
  for (const m of list.matchAll(/(\d+)(?:[-–]#?(\d+))?/g)) {
    const from = Number(m[1]);
    for (let n = from; n <= Math.min(Number(m[2] ?? from), from + 99); n++) out.push(n);
  }
  return out;
}

/** a comment's words without the other half of a mark that was before them ("**Comment 2: skip – no need**") and the end of a table's row */
function wordsOf(text = ''): string {
  let s = text.trim();
  if (s.endsWith('|')) s = s.slice(0, -1).trim();
  for (const mark of ['**', '`']) if ((s.split(mark).length - 1) % 2) s = s.replace(mark, '');
  if ((s.split('*').length - 1) % 2) s = s.replace(/^\*\s+|\*$/, '');
  return s.trim().replace(/^\(([^()]*)\)$/, '$1');
}

type Decision = Required<Pick<CommentWord, 'do' | 'report'>> & Pick<CommentWord, 'why'>;
/** one of the four words at the beginning of a text, and the reason after it; `named`: "Decision: do" */
function decisionOf(text: string): { d: Decision; named: boolean } | undefined {
  const m = DECISION.exec(plainLetters(text));
  if (!m) return undefined;
  const after = (m[6] ?? m[7] ?? '').length;
  const why = after ? wordsOf(text.slice(-after)) : '';
  return { d: { do: !!(m[3] ?? m[5]), report: !!(m[2] ?? m[3]), ...(why ? { why } : {}) }, named: !!m[1] };
}

/**
 * What an answer says of its comments: the words on the line that names one, and the lines under it – under a heading (or
 * a name in bold) to the next one, else to the next empty line. Without code, and without quotes: they are not its words.
 */
function saidOf(answer: string): Array<{ ns: number[]; own: string; below: string[] }> {
  const out: ReturnType<typeof saidOf> = [];
  let heading = false;
  let open: string[] | undefined;
  let code = false;
  for (const line of answer.split(/\r?\n/)) {
    if (/^\s*>/.test(line)) continue;
    const name = COMMENT_LINE.exec(line);
    const said = name && COMMENT_SAID.exec(name[3]!);
    if (said) {
      heading = /^[\s\d.)+•-]*(?:#|\*\*|__)/.test(line);
      out.push({ ns: numbersOf(name[1] ?? name[2]!), own: said[1] ?? '', below: (open = []) });
    } else if (/^\s*(?:```|~~~)/.test(line)) code = !code;
    else if (code || !open) continue;
    else if (/^\s*(?:#{1,6}\s|([-*_])(?:\s*\1){2,}\s*$)/.test(line) || (!line.trim() && !heading)) open = undefined;
    else if (line.trim()) open.push(line.replace(/^\s*(?:[•+-]\s*)*/, ''));
  }
  return out;
}

/**
 * What the agent said of each comment, from a turn on: the last word counts. Asked for is a line "Comment 2: skip – …";
 * models write it their own way (bold, a heading with the words under it, where it is in brackets, a table, in Turkish).
 * What is read goes to a merge request in the person's name, so a decision is only taken where it is said of that comment
 * for certain: one of the four words at the beginning of what stands on its own line or directly under its heading, or a
 * line "Decision: …" there. Everything else – a sentence, what it could choose between, a closing word after the last
 * comment – stays its words, or nothing. `told`: was it told to do that comment then? "Done" and "not done" of another
 * one decide nothing.
 */
export function mrSays(answers: string[], from = 0, told: (n: number, turn: number) => boolean = () => true): Map<number, CommentWord> {
  const out = new Map<number, CommentWord>();
  answers.forEach((answer, turn) => {
    if (turn < from) return;
    /** its words on a comment in this answer: they stay beside a bare "do" that comes after them */
    const now = new Map<number, string>();
    const says = (n: number, text: string, done?: boolean) => {
      const words = wordsOf(text);
      if (!/\p{L}/u.test(words)) return;
      const { claims: _claims, ...was } = out.get(n) ?? { report: false, turn };
      out.set(n, { ...was, says: words, ...(done === undefined ? {} : { claims: { done, turn } }) });
      now.set(n, words);
    };
    for (const { ns, own, below } of saidOf(answer)) {
      const under = below.map(decisionOf);
      const [first, ...more] = wordsOf(own) ? [decisionOf(own)] : under;
      const text = wordsOf(own) ? own : below[0] ?? '';
      // ("Do: …" and "Skip: …" one under the other are what there is to choose from)
      const d = (first && !more.some((x) => x && !x.d.report && x.d.do !== first.d.do) ? first : under.filter((x) => x?.named && !x.d.report).at(-1))?.d;
      for (const n of ns) {
        if (!d || d !== first?.d) says(n, text, told(n, turn) && NEGATED.test(plainLetters(text)) ? false : undefined);
        if (!d) continue;
        if (!d.report || told(n, turn)) out.set(n, { ...d, ...(!d.why && now.has(n) ? { says: now.get(n) } : {}), turn });
        else if (d.do) says(n, text, true);
        else says(n, d.why ?? (out.has(n) ? '' : text));
      }
    }
  });
  return out;
}

/** the changed files of a folder (git's view) with a hash of what each holds now ('' for a deleted one) */
async function changedContents(dir: string, signal?: AbortSignal): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  let slice = performance.now();
  for (const f of await new GitRepo(dir, {}, signal).changed()) {
    // (many files: the rest of the app – and a stop – has its turn in between)
    if (performance.now() - slice > 12) {
      await new Promise<void>((r) => setImmediate(r));
      signal?.throwIfAborted();
      slice = performance.now();
    }
    try {
      out.set(f, createHash('sha256').update(readFileSync(join(dir, f))).digest('hex'));
    } catch {
      out.set(f, '');
    }
  }
  return out;
}
