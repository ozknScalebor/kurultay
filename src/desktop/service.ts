import { findSubmodules, prepareSubmodules, readSubmoduleState, writeSubmoduleState } from '../analyze/submodules.js';
import { AnswerText, REPEATED } from '../agents/answer.js';
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modifiedSince, readCheckpoint, rewindCheckpoint } from '../agents/checkpoint.js';
import { createApp, type App } from '../app.js';
import { activeGit, adoptLegacyState, ConfigError, ensureSettingsFile, interpolateEnv, kurultayHome, loadConfig, projectSlug, type GitKind, type GitLabConfig, type KurultayConfig, stateDirFor, LEGACY_STATE_DIR } from '../config.js';
import { branchName, branchProblem, commitHeader, CONVENTIONAL, conventionalMessage, GitRepo, projectOf, requestOptions, requestSaid, sharedBranch, useSshPass, withIssue } from '../integrations/gitlab.js';
import { hostName, mrApi, openRequest, repoPathOf, requestName, sameServer, serverName, serverOf, signsInTo, webOf } from '../integrations/git-host.js';
import { JiraClient, JiraError, projectRepo, repoFor, requestOf, targetBranchFor, type JiraIssue } from '../integrations/jira.js';
import { release as osRelease, type as osType } from 'node:os';
import { asWritten } from './box.js';
import { BUG_PAGE_TITLE, confluencePlace, reportBug, type BugSent } from './bugs.js';
import { cleanIssueWork, copySharedState, goalText, isIssueTree, issueHash, issueWorkPaths, JiraWorker, localWorkTree, AUTO_MODEL, modelFor, ModelsDownError, projectFolder, readChoice, readModel, readStateFile, remoteOf, saveBegun, saveChoice, saveModel, type IssueChoice, type IssueRunContext, type IssueRunReport, type IssueSource, type MrAnswer, type MrMerged, type MrPending, mrRefOf, NEW_FILES, type RunBegun } from '../integrations/jira-worker.js';
import { tokensPerSecond } from '../llm/throughput.js';
import { loadProfile } from '../probe/profile.js';
import { SKILL_TAGS, type SkillTag } from '../skills/skills.js';
import { loadState, rememberWorkspace, saveState } from './state.js';
import { abortable, abortLater, connectionText, errorMessage, httpText, orKnown, SCREEN_MS, sleep } from '../util/async.js';
import { EventBus, type KEvent } from '../util/events.js';
import { Router, type ModelHandle } from '../llm/router.js';
import { gitNow } from '../util/git-again.js';
import { gitStillIn } from '../util/git-process.js';
import { defaultCapabilities } from '../llm/models.js';
import { plural, stripThinking, tokensAtMost } from '../util/text.js';
import { sessionHistory, withHistory } from './history.js';
import { currentRow, modelRole, modelRows, testAzure, testGitLab, testJira, testModels, testServer, type CheckResult, type ModelRow } from './checks.js';
import { accessPatchOf, readAgentCore, readSettingsView, saveSettings, userConfigPath, writeAgentCore, type AccessForm, type GeneralForm, type Theme, type UiPrefs } from './settings.js';
import { adoptAgentSkills, agentSkillsBefore, deleteSkill, globalSkillsDir, importSkills, listSkills, NEW_SKILL, saveSkill, skillProjects, type SkillProject } from './skills.js';
import { LocalReviews, type LocalScope } from './local-review.js';
import { ForgetTalks, type OverTalk } from './forget.js';
import { MrFixes, type FixRow, type FixSession, type MrWork } from './mr-fix.js';
import { parseReviewId, Reviews, type ReviewState, type Severity } from './reviews.js';
import { WorkLog, type WorkLogSnapshot } from './worklog.js';
import { Updater, type UpdateStatus } from './update.js';
import type { AskQuestion } from '../agents/ask.js';
import { isKurultayTool, spanText, STOP_MS, type AgentEvent, type PermissionAnswer, type PermissionAsk } from '../agents/driver.js';
import { FolderSnapshot } from '../agents/snapshot.js';
import { removeSoon, sweepTrash } from '../util/remove.js';
import { keepEncoding } from '../agents/encoding-guard.js';
import { agentGuidance, tellSkills, turnSkills, usableSkills, WORK_STEPS, type Guidance, type GuidanceOptions } from '../agents/guidance.js';
import type { StuckAnswer } from '../agents/gateway.js';
import { textCallError } from '../agents/text-call.js';
import { AGENT_IDS, AGENTS, behindCommand, endedTalk, isAgentId, mayEndTalk, type AgentId, type PermissionPolicy } from '../agents/specs.js';
import { changedWithStatus, jiraAgentRun, jiraModel, leastUsed, seeingModel } from '../agents/jira-run.js';
import { reviewKey, ReviewNotes } from './review-notes.js';
import { AgentHost, agentAvailable, agentFor, forgetConversation, PKG_ROOT, runnableAgent, specFor, userMcpServers, type McpStdio, type RunHandle, type RunOptions } from '../agents/host.js';
import { agentsUnpacking, ensureAgents } from '../agents/pack.js';
import { applyCore, coreFields, coreLaunch, coreSchema } from '../agents/core.js';
import { ClosingWord, reviewTool, stepLine, type ReviewRunRequest, type ReviewRunResult } from './review-agent.js';
import { ReviewWaits, WAITS } from './review-now.js';
import { reviewFlow, type Talk } from './review-flow.js';
import { leastWindow, smallWindow, type AgentWork, type SmallWindow } from '../agents/window.js';
import { aheadBehind, fastForward, fetchUpstream, remoteHost, remoteKind, remoteUser, upstreamOf, type GitSecret } from './git-fresh.js';
import { mainRemote, overHttps, webRefused } from '../util/git-remote.js';
import { diffCommentsMessage, readsTell, refusedTell, SAME_LANGUAGE, type DiffComment } from './comments.js';
import { afterCommit, commitMessageOf, commitsOn, defaultInto, gitBranches, gitCheckout, gitChanges, gitCommit, gitCommitDiff, gitCommitFiles, gitCreateBranch, gitFetch, gitFilesDiff, gitPull, gitPush, gitDiscard, gitRenameBranch, gitStage, gitStatus, gitStatusOf, gitStayOn, hasRemoteBranch, inTheWay, Refs, refsOf, remoteBranches, remoteUrl, stagedDiff, takeBranch, stoodOn, takeIn, workCounts, type GitStatus, type OneFile } from './git-panel.js';
import { branchFor, branchNote, flowOf, mrLabel, noteBranch, type BranchNote, type BranchPick, type BranchQuestion, type WorkFacts, type WorkFlow } from './work-flow.js';
import { readHeld, replaceFile } from '../util/replace-file.js';
import { addAttachment, attachmentsDir, filesIn, getAttachment, markOf, pathIn, pictureUrl, removeAttachment, replaceMarks, spelled, sweepAttachments, titleOf, wordsOf } from '../attachments/store.js';
import { hasPicture, kindOf, picturesAgain, picturesIn, tellModel, withWords } from '../attachments/tell.js';
import { attachmentOf, attachmentsOf, looksLikePicture, noText, type KeptFiles } from '../integrations/jira-files.js';
import { WindowEyes } from './window-eyes.js';
import { isPicture } from '../attachments/extract.js';
import { LIMITS as FILE_LIMITS } from '../attachments/limits.js';
import { blindReason, IMAGE_TOKENS, sight, unseenText, type Blindness, type PicturesTold } from '../llm/images.js';
import type { PictureMemory } from '../llm/picture-search.js';
import { LlmError, type ChatMessage } from '../llm/types.js';

/**
 * Everything the desktop app does, behind one call(method, params): the Electron window asks,
 * this answers in plain JSON and tells about changes with 'change' events ({ topic, id }), on which
 * the window reads the data again. It runs in the app's main process, next to the window.
 */

export type SessionStatus = 'running' | 'waiting' | 'done' | 'failed' | 'stopped';

export interface FileChange {
  path: string;
  added: number;
  removed: number;
  /** Discard cannot put it back: what was in it is not kept (binary, too large, or too much in one turn) */
  unkept?: true;
}

export interface Turn {
  id: string;
  text: string;
  /** plan: the agent only reads the project and writes how it would do the task (nothing changes) */
  mode: 'task' | 'question' | 'plan';
  at: string;
  /** a task: the plan turn it implements; a plan: whether it was implemented */
  fromPlan?: string;
  implemented?: boolean;
  /** sent as a task, but it asked no change: answered (question) or planned (problem) instead */
  autoMode?: boolean;
  /** a task whose request is being read: does it ask a change? (its stages are not shown yet) */
  deciding?: boolean;
  log: WorkLogSnapshot;
  /** the context of the agent's last request: the prompt's tokens and the model's window */
  context?: { used: number; window: number };
  answer?: string;
  /** the files in the person's answers to the agent's questions (their marks, attachments/store.ts) */
  answered?: string[];
  /** the agent only reads in this turn (it weighs a review's comments with the person before anything changes) */
  weigh?: boolean;
  /** no agent worked in it: what the person did elsewhere is written here (fixes of a local review applied) */
  told?: boolean;
  /** it ended the conversation (a command of the agent, like /clear): the next turn starts a new one, which is told nothing of what was said until here */
  anew?: boolean;
  todos: Array<{ content: string; status: string }>;
  /** the agent the todo list belongs to */
  todoOwner?: string;
  /** the model the agent worked on (the last one, after a change) */
  model?: string;
  /** a model works on it without `n` of the `of` pictures of its message, and why: shown under the message */
  unseen?: { model: string; n: number; of: number; why?: string; blind?: boolean };
  /** the model's answers so far and their tokens (in and out): counted as they come, while the turn runs too */
  spent?: { tokens: number; requests: number };
  result?: {
    status: string;
    files: FileChange[];
    verify?: string;
    /** the changes are in the project folder */
    applied?: boolean;
    /** the turn was stopped and what it changed is still being compared: `files` follow */
    comparing?: boolean;
    error?: string;
    diffPath?: string;
    tokens?: number;
    requests?: number;
    skills?: string[];
    /** Discard put the folder back: when, and the files left as they were because the person had changed them since; `lost`: those it could not put back */
    discarded?: { at: string; restored: number; kept: string[]; lost?: string[] };
  };
  /** where the turn's work is kept (its diff, and what the files were before it) */
  work?: string;
  /** a plan in the answer: the person's comments on its steps, and which button handed them on */
}

/** the mode a session turn asks for (an unknown one is a task) */
/** told to the agent of an issue worked on In project when the folder comes back from the person's other work */
const OTHER_WORK = '[Kurultay] Meanwhile this folder was on the branch ';
const otherWorkNote = (key: string, from: string, to: string) => `${OTHER_WORK}${from}, for other work of the person. It is on ${to} again, where ${key} is worked on. Changes here that are not committed may belong to that other work: leave those as they are, and go on with ${key} only.`;

/** a message the person stopped before the agent had it: the conversation shows it, so the agent hears it with the next one */
const unreadNote = (text: string, how: string) => `[Kurultay] Before the message below the person had written this and ${how} before it reached you – you do not know it yet, and nothing of it is done:\n\n${text.trim()}`;
const UNREAD = ['stopped it', 'the turn failed'] as const;
const isUnread = (note: string, text: string) => UNREAD.some((how) => note === unreadNote(text, how));

/** the connections of the settings: what of the screen's form each is made with */
const CONNECTIONS = {
  server: (a: AccessForm) => [a.baseUrl, a.apiKey],
  helper: (a: AccessForm) => [a.helper.baseUrl],
  jira: (a: AccessForm) => [a.jira.url, a.jira.token, a.jira.username],
  gitlab: (a: AccessForm) => [a.gitlab.url, a.gitlab.token],
  azure: (a: AccessForm) => [a.azure?.url ?? '', a.azure?.token ?? ''],
};
type Connection = keyof typeof CONNECTIONS;

/** something of a review is on its merge request, or on its way there */
const said = (st: ReviewState) => !!st.summaryPublished || !!st.closing?.sending || st.findings.some((f) => f.state === 'published' || f.sending);

/** a model's answer counted on the turn it was for (its tokens, in and out) */
function spend(t: Turn, e: KEvent): void {
  if (e.type !== 'llm.response') return;
  const s = (t.spent ??= { tokens: 0, requests: 0 });
  s.requests++;
  s.tokens += (Number(e.data?.in) || 0) + (Number(e.data?.out) || 0);
}

/** The branch a project folder is on (read from git's HEAD file, no git run): a short commit when detached, none without git. */
export function branchOf(root: string): string | undefined {
  try {
    let git = join(root, '.git');
    if (statSync(git).isFile()) {
      const to = /^gitdir:\s*(.+)$/m.exec(readFileSync(git, 'utf8'))?.[1]?.trim();
      if (!to) return undefined;
      git = resolve(root, to);
    }
    const head = readFileSync(join(git, 'HEAD'), 'utf8').trim();
    const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
    return ref ? ref[1] : /^[0-9a-f]{7,}$/.test(head) ? head.slice(0, 8) : undefined;
  } catch {
    return undefined;
  }
}

/** a new work on an issue: what the person said of the branch of the one before goes (In project it is still the branch the folder goes back to) */
function withoutBranch(c: IssueChoice): IssueChoice {
  const { named: _n, from: _f, stay: _s, into: _i, on, ...rest } = c;
  return { ...rest, ...(on && c.source.kind === 'local' && c.source.inPlace ? { on } : {}) };
}

/** What a session's last turn left, in a word for the list: its changes (+/−) while they are in the folder, or that it answered. */
export function sessionTag(s: Pick<SessionData, 'turns'>): string | undefined {
  const t = [...s.turns].reverse().find((x) => x.result);
  const r = t?.result;
  if (!r) return undefined;
  if (r.files?.length && r.applied && !r.discarded) return `+${r.files.reduce((a, f) => a + f.added, 0)} −${r.files.reduce((a, f) => a + f.removed, 0)}`;
  if (r.discarded) return 'discarded';
  if (t.answer && !r.files?.length) return 'answer';
  return undefined;
}

/** A message, a note or an answer with more files than one may have is not taken. */
function fewFiles(text: string): string {
  const n = filesIn(text).length;
  if (n > FILE_LIMITS.perMessage) throw new Error(`${n} files are attached, and a message takes ${FILE_LIMITS.perMessage} at most – remove ${n - FILE_LIMITS.perMessage}`);
  return text;
}

/** What a local review looks at: what is not committed (the default), or the branch against a target. */
const localScope = (p: Record<string, unknown>): LocalScope => (p.scope === 'branch' ? { kind: 'branch', target: typeof p.target === 'string' ? p.target : '' } : { kind: 'uncommitted' });

/**
 * The messages of a question of Ask: the thread so far (its last six questions with their answers) and the question.
 * A question that got no answer (it failed, was stopped, or none came) is part of the thread too: it goes with the
 * next question, so the model sees everything that was asked. `room`: the tokens there are for the files.
 */
export function askMessages(turns: Array<{ q: string; a?: string }>, room = Infinity): { messages: ChatMessage[]; cut: string[] } {
  // the files of the question asked now come first, the ones asked about before get the room that is left
  const told = new Map<number, ReturnType<typeof tellModel>>();
  let left = room;
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = tellModel(turns[i].q, left);
    if (t.text !== turns[i].q) left = Math.max(0, left - tokensAtMost(t.text).tokens - t.images.length * IMAGE_TOKENS);
    told.set(i, t);
  }
  const user = (at: number[]): ChatMessage => {
    // a question with the ones before it that got no answer
    const qs = at.map((i) => told.get(i)!.text);
    const images = at.flatMap((i) => told.get(i)!.images);
    return { role: 'user', content: [...qs.slice(0, -1).map((q) => `(Asked before, with no answer:)\n${q}`), qs.at(-1)].join('\n\n'), ...(images.length ? { images } : {}) };
  };
  const out: ChatMessage[] = [];
  let waiting: number[] = [];
  turns.forEach((x, i) => {
    waiting.push(i);
    if (!x.a) return;
    out.push(user(waiting), { role: 'assistant', content: x.a });
    waiting = [];
  });
  return {
    messages: [
      { role: 'system', content: 'Answer the question clearly and correctly, in the language it is asked in. Use Markdown; code in fenced blocks. No project is available, and no files but the ones that come with a question: answer from them and from what you know, and say so when you are not sure.' },
      ...out.slice(-12),
      // the question asked now (the last, not answered yet)
      ...(waiting.length ? [user(waiting)] : []),
    ],
    cut: told.get(turns.length - 1)?.cut ?? [],
  };
}

/** the answer of a running turn is sent to the window as it comes – at most this often (ms) */
const STREAM_MS = 80;
/** closing the app: how long the agents have to end their turns by themselves before their processes are ended */
const CLOSE_MS = 2000;
/** what still goes on in a folder after a stopped turn has ended */
const COMPARING = 'what the stopped turn changed in this folder is still being compared';
/** an issue read from Jira for its screen is kept this long: the list (read every minute and by Refresh) or one read of it */
const ISSUE_READ_MS = 30_000;
/** the first look at Jira is waited for this long: there is nothing to show instead of it, but the rest of the window goes on */
const FIRST_READ_MS = 5000;
const modeOf = (m: string): Turn['mode'] => (m === 'question' || m === 'plan' ? m : 'task');

/** whose work the Git panel is asked about: a Jira issue's, a session's (a project's, a merge request's) */
interface WorkOwner {
  issue?: string;
  session?: string;
}
const owner = (p: Record<string, unknown>): WorkOwner => ({ ...(typeof p.issue === 'string' && p.issue ? { issue: p.issue } : {}), ...(typeof p.session === 'string' && p.session ? { session: p.session } : {}) });
/** what the person said in the window that asks for the branch (none: nothing said) */
const branchPick = (p: Record<string, unknown>): BranchPick | undefined => {
  const pick: BranchPick = { ...(typeof p.name === 'string' ? { name: p.name } : {}), ...(p.stay === true ? { stay: true } : {}), ...(typeof p.into === 'string' && p.into ? { into: p.into } : {}) };
  return Object.keys(pick).length ? { ...pick, ...(typeof p.on === 'string' && p.on ? { on: p.on } : {}) } : undefined;
};
const typedSecret = (p: Record<string, unknown>): GitSecret | undefined => (typeof p.pass === 'string' && p.pass ? { user: typeof p.user === 'string' && p.user ? p.user : undefined, pass: p.pass } : undefined);

/** what an action over the network answers (gitNet) */
type NetAnswer = { ok: boolean; text?: string; error?: string; auth?: 'https' | 'ssh'; behind?: boolean; [k: string]: unknown };

/** The state of an issue's work, as the worker keeps it: what the buttons of the work need of it. */
interface IssueRecord {
  status: string;
  mr?: string;
  mrInto?: string;
  pushed?: unknown;
  branch?: string;
  words?: string;
  type?: string;
  target?: string;
  localTarget?: string;
  workStart?: string;
}

/** A work, as its Git panel acts on it. */
interface Work {
  root: string;
  st: Extract<GitStatus, { repo: true }>;
  /** the Jira issue, the session, the merge request being fixed */
  key?: string;
  session?: SessionData;
  fix?: MrWork;
  /** in a work tree Kurultay keeps for it (else: the person's own folder) */
  tree: boolean;
  /** the repository's remote, by name: where its branch and its merge request go */
  remote: string;
  /** its branch; none: the person was not asked yet */
  branch?: string;
  /** the commits stay on this branch, which others work on, too: they go straight to it */
  stay?: string;
  /** the branch the commits can stay on: the one it is on until the person was asked, then the one its branch was made from */
  home?: string;
  /** nobody else works on that branch: staying there makes it the work's own … */
  homeOwn?: boolean;
  /** … and its merge request goes into this one */
  homeInto?: string;
  /** … a Jira issue's: not the one the work started from – an earlier run left it, or it was made since */
  homeMade?: boolean;
  into?: string;
  start?: string;
  /** its merge request that is open; `into`: the branch that goes into, when it is known (`into` of the work: what its commits count against) */
  mr?: { label: string; url: string; id?: string; into?: string };
  commits: number;
  unsent: number;
  pushed: boolean;
  flow: WorkFlow;
}

/** What Push of a merge request being fixed shows before anything is sent: each comment with the answer it gets. */
interface AnswersQuestion {
  label: string;
  branch: string;
  commits: number;
  /** files that are not committed: they stay */
  files: number;
  /** "done" can be said: there is a commit to name */
  canSayDone: boolean;
  rows: FixRow[];
}

const NOTHING_COMMITTED = 'nothing is committed yet – commit first: only commits are sent';
const NO_REMOTE = 'the repository has no remote to push to';

/** the person's word on the comments of a merge request (Push and answer): each an id, done or not, and why */
function answersOf(list: unknown[]): MrAnswer[] {
  return list.map((x) => {
    const a = (x ?? {}) as Record<string, unknown>;
    if (typeof a.id !== 'string' || !a.id || typeof a.done !== 'boolean') throw new Error('an answer to a comment needs its id and done (true or false)');
    if (a.why !== undefined && typeof a.why !== 'string') throw new Error('the reason of an answer is text');
    return { id: a.id, done: a.done, ...(typeof a.why === 'string' && a.why.trim() ? { why: a.why.trim().slice(0, 3000) } : {}) };
  });
}

/** what is new in the task of an issue worked on before: what follows its first "# " heading (a follow-up, a changed description) */
const newPart = (task: string) => {
  const at = task.indexOf('\n\n# ');
  return at >= 0 ? task.slice(at + 2) : '';
};

/** a model that does not answer: what is asked about it, and the models that could take over */
export interface StuckQuestion {
  text: string;
  model: string;
  others: Array<{ key: string; name: string }>;
  /** when the same model is tried again by itself */
  retryAt: number;
  /** it is tried again since then */
  tryingSince?: number;
}

/** A turn that runs: its stop, its log and what it waits for. */
interface LiveTurn {
  ctl: AbortController;
  log: WorkLog;
  answer?: (yes: boolean) => void;
  /** the agent's questions wait: the user's answers, one per question */
  reply?: (answers: string[]) => void;
  /** a git server asks for credentials: what the user typed, or nothing (skipped) */
  credentials?: (v: GitSecret | undefined) => void;
  /** the questions asked so far: an agent that asks again before the last answer waits its turn */
  asking?: Promise<unknown>;
  /** what was written while the turn runs: the next turn (ACP has no way into a running turn); each message as written, shown as waiting */
  next?: { text: string; mode: Turn['mode']; parts: string[]; /** which of them the agent is only to weigh */ weigh?: boolean[] };
  /** what was written after Stop was pressed, while the turn still ends: that is meant to be sent – it is the next turn */
  after?: LiveTurn['next'];
  /** the next turn begins with what stood below the command of this one ("/clear") */
  below?: boolean;
  /** the agent's answer so far (its text) */
  said?: AnswerText;
  /** the step the person rejected last, and how much the agent had said by then */
  refused?: { what: string; done: string; at: number; /** nobody was asked: the agent only reads in this turn */ reads?: boolean; /** it was the plan, to be started */ plan?: boolean; /** the person wrote what to do instead: the next message */ told?: true };
  /** what the turn changed so far, as a diff (View diff while it works) */
  sofar?: () => Promise<string>;
  /** the files the agent's edits wrote as UTF-8, put back in their encoding: its next step waits for it */
  settled?: () => Promise<void>;
  /** the turn has ended, with what it changed compared */
  over?: Promise<void>;
}

export interface SessionData {
  id: string;
  project: string;
  /** what Kurultay tells the agent with the next message (Discard put a turn's files back) */
  notes?: string[];
  /** written and not sent (the turn it waited for was stopped, the app closed): it goes back into the box */
  box?: string;
  /** … the messages that is, each as it was written (see box.ts) */
  wrote?: string[];
  title: string;
  createdAt: string;
  updatedAt: string;
  status: SessionStatus;
  turns: Turn[];
  /** the work waits for an answer to a question (Go on / Stop) */
  question?: { text: string; detail: string[]; yes: string; no: string };
  /** the agent asks the user one to four questions (ask_user) and waits for the answers */
  ask?: { questions: AskQuestion[] };
  /** a git server asks for credentials before the branch is compared with it */
  credentials?: { kind: 'https' | 'ssh'; host: string; remote: string; user?: string; retry: boolean };
  /** the model chosen for this session (a model name); none: the best model */
  model?: string;
  /** the bundled agent this session works with, and its own session (it keeps the conversation); what that session was told: the instructions (a hash) and the skills given in full */
  agent?: { id: AgentId; sessionId?: string; guide?: string; skills?: string[] };
  /** comments on lines of the last changes (View diff), not sent yet */
  diffComments?: DiffComment[];
  /** kinds of steps allowed for the rest of the session ("Allow all commands for this session"): not asked again, whatever the agent remembers */
  allowed?: string[];
  /** the conversation of a Jira issue's work in manual mode */
  jira?: { key: string };
  /** the merge request whose comments this session works on (Fix with AI in Review) */
  mr?: MrWork;
  /** the branch the person gave the commits of this session (asked at the first one), and the one it was made from – none: they stay on the one that was checked out */
  branch?: { name: string; from?: string };
  /** (v0.5.38 and before kept only a branch others share that they stay on) */
  stay?: string;
}

/** assigned: an issue assigned to you that was never handed to Kurultay (Run or the queue does) */
export type JiraRowState = 'assigned' | 'waiting' | 'running' | 'yours' | 'paused' | 'mr' | 'merged' | 'done' | 'failed' | 'nochange';

export interface JiraRow {
  key: string;
  title: string;
  detail: string;
  project: string;
  state: JiraRowState;
  last: string;
  url: string;
  mr?: string;
  /** Manual with its conversation: it goes on by writing in it (no Stop, Pause or Retry of its own) */
  conv?: boolean;
  /** comments on its merge request (one Kurultay opened) that wait to be applied */
  comments?: number;
  /** when Kurultay last worked on it, and the branch it works on */
  at?: string;
  branch?: string;
  /** place in the queue (1 = next) */
  queued?: number;
  /** how it was handed over (Run's window) */
  mode?: 'auto' | 'manual';
  /** Stop was pressed: its work ends now */
  stopping?: boolean;
}

/** an issue's saved progress (what a stopped run goes on from) */
const progressFile = (key: string) => join(kurultayHome(), 'jira-progress', `${key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);

/** … where the model of an issue is chosen: said when the one it is on does not get its pictures */
const BESIDE_RUN = ' – choose another model beside Run';

interface IssueStateFile {
  issues: Record<string, { hash: string; at: string; status: string; files?: KeptFiles; mr?: string; unsaid?: string; error?: string; stopped?: string; lastComment?: string; own?: string[]; branch?: string; ci?: { repo?: string; status?: string; round?: number; failed?: string }; ciFixRound?: number; merged?: { at: string; sha?: string; kept?: string; note?: string } }>;
  choices?: Record<string, IssueChoice>;
  begun?: Record<string, RunBegun>;
}

export interface ModelTestResult {
  at: string;
  rows: ModelRow[];
  error?: string;
}

export interface DesktopOptions {
  /** the core stopped and was started again under an open window: what is attached in its boxes is not swept */
  windowOpen?: boolean;
  fetch?: typeof fetch;
  /** heartbeat of the live logs (default 5 s) */
  heartbeatMs?: number;
  /** a quick test of the models is stopped after this long (default 3 min) */
  quickLimitMs?: number;
  /** how long a merge request opened from a project session is taken for open before it is read again (default 60 s) */
  requestLookMs?: number;
  /** how long a list of merge requests is good for before it is read again (default 60 s) */
  reviewListTtlMs?: number;
  /** tests: how long a git server may still write a comment after a stop, and how long a look of git at a project's local changes may take */
  reviewLateMs?: number;
  localLookMs?: number;
  /** … and its count of what changed there, which reads the whole folder */
  localCountMs?: number;
  /**
   * the app: the git server is read in the background (soon after the start, then this often) so
   * the mark at the foot says whether it answers without the Review screen open; off by default
   */
  gitLookMs?: number;
  /** the operating system the agents are told about (tests that compare the agent's messages: one text on every machine) */
  agentPlatform?: NodeJS.Platform;
  /** tests: how long an agent turn may show no sign of work before it is stopped */
  agentStuckMs?: number;
  /** how long an agent has to end a stopped turn before its process is ended (default 5 s; tests set it short) */
  agentStopMs?: number;
  /** the comparison of the folder at the end of a turn is said when it takes longer than this (default 1.5 s) */
  compareSayMs?: number;
  /** tests: the package whose agents pack is unpacked (default: the app's own) */
  agentsPackage?: string;
  /** a session's agent with no turn this long is ended – the next message starts it again on the same conversation (default 15 min) */
  agentIdleMs?: number;
  /** a running step of an agent with no end or word this long is taken for hung (tests; default 30 min) */
  agentCommandMs?: number;
  /** a working run idle this long lets another run use its model (default 30 s; tests set it short) */
  holdIdleMs?: number;
  /** how long a model may say nothing before the person is asked (or, in the automatic Jira work, the next one takes over) (default 10 min), and their time to pick another one (default 1 min); tests set them short */
  modelSlowMs?: number;
  modelRetryMs?: number;
  /** a note while a Jira issue's agent works waits for its next step this long at most (tests make it short) */
  noteWaitMs?: number;
  /** an issue read from Jira for its screen is kept this long (ISSUE_READ_MS; tests) */
  issueReadMs?: number;
  /** how long the first read of the issues is waited for (FIRST_READ_MS; tests) */
  jiraFirstMs?: number;
  /** takes a merge request's work tree away (tests) */
  reviewRemoveTree?: (dir: string) => Promise<void>;
  /** how long a model may stay silent in the quick test (default 15 s) */
  quickAnswerMs?: number;
  /** the most one model's quick test may take (default 45 s) */
  quickModelMs?: number;
  /** the start-up quick test is repeated this much later when a model did not answer (default 60 s) */
  startupRetryMs?: number;
  /** quiet time before a "still working" step (default 30 s) */
  quietMs?: number;
  /** discovery timeout of a run without a capability profile (default 20 s) */
  discoverTimeoutMs?: number;
  /** how long a project's comparison with its remote holds before a message checks again (default 30 min) */
  upstreamEveryMs?: number;
  /** the exe updates replace (default: the portable exe, PORTABLE_EXECUTABLE_FILE); null = none */
  updateExe?: string | null;
  /** how often the app looks for an update while it runs (default 6 h) */
  updateEveryMs?: number;
}

const short = (m: string) => m.split('@')[0];

/**
 * A request of the agent went to another model than its own – the one the turn named (its window too small for the
 * request, it is paused, it failed): said in the turn, once for each such move. The agent's small requests (a title,
 * `fast`) go where they fit and are not said.
 */
function movedStep(e: KEvent, said: Set<string>, step: (what: string) => void): void {
  const of = typeof e.data?.instead === 'string' ? e.data.instead : '';
  const why = typeof e.data?.why === 'string' ? e.data.why : '';
  if (e.type !== 'llm.request' || !e.source || !of || !why || e.data?.asked === 'fast') return;
  const k = `${of}>${e.source}`;
  if (said.has(k)) return;
  said.add(k);
  step(`works on ${short(e.source)} – not on ${short(of)}: ${why}`);
}

/** A model wrote its tool call as text (agents/text-call.ts) and is asked once more: said in the turn, as nothing was run. */
function textCallStep(e: KEvent, warn: (what: string) => void): void {
  if (e.type === 'llm.textcall' && e.source) warn(`the model wrote its tool call as text (${String(e.data?.tool)}, ${short(e.source)}): nothing was run – it is asked once more`);
}

/** What the agent does before it can start (an update takes over its earlier conversations, for minutes in a large project): once each, how far it is comes every few seconds. */
function startStep(e: KEvent, said: Set<string>, step: (what: string) => void): void {
  if (e.type !== 'log.info' || e.source !== 'agents' || !e.message) return;
  const k = e.message.replace(/\d+/g, '');
  if (said.has(k)) return;
  said.add(k);
  step(e.message);
}

/** an agent that ends a turn in which it only reads at something it may not do there is told to go on without it this often at most */
const READS_TOLD = 3;
/** how long Kurultay's tools are waited for when the agent opens a conversation (an antivirus that reads each program at its start: 1 to 2 s) */
const TOOLS_MS = 2000;

function repeatedStep(e: KEvent, warn: (what: string) => void): void {
  if (e.type === 'llm.repeated') warn(REPEATED);
}

/**
 * What became of the pictures of the requests of a work: the ones its model did not get are said in the log, and the turn
 * keeps it of the pictures of its own message – those no model got in it. (The agent adds the pictures it opens itself
 * after those: the first request of a turn has the message's own ones last.)
 */
function pictureWatch(turn: () => Turn, warn: (what: string) => void): (e: KEvent) => void {
  const said = new Set<string>();
  /** the turn, how many pictures its first request had, and which of its own a model got (counted from the newest) */
  let at: { t: Turn; of: number; got: Set<number> } | undefined;
  return (e) => {
    const d = (e.data ?? {}) as Partial<PicturesTold> & { asked?: string };
    if (e.type !== 'llm.pictures' || !e.source || !d.left || !d.of || d.asked === 'fast') return;
    const t = turn();
    if (at?.t !== t) {
      at = { t, of: d.of, got: new Set() };
      said.clear();
    }
    const what = unseenText(e, said);
    if (what) warn(what);
    const added = d.of - at.of;
    // (the agent shortened its conversation: which pictures are in it is not known)
    if (added < 0) return;
    const left = new Set(d.left.map((i) => i - added));
    const of = picturesIn(t.text);
    const own = Array.from({ length: of }, (_, i) => i);
    if (d.taken) for (const i of own) if (i < d.of && !left.has(i)) at.got.add(i);
    // (of many pictures only the first ones are in the request, the agent may open the others: one that sees none sees none of them)
    const n = own.filter((i) => (d.blind || left.has(i)) && !at!.got.has(i)).length;
    if (n) t.unseen = { model: short(e.source), n, of, ...(d.why ? { why: d.why } : {}), ...(d.blind ? { blind: true } : {}) };
    else delete t.unseen;
  };
}

// one layout with the console and the command line, all in ~/.kurultay:
//   sessions/        the app's sessions (conversations with their work logs)
//   jira-logs/       the work log of every Jira issue (next to jira.log, jira-state.json, jira-progress/)
//   checks.json      the last connection tests (Jira, GitLab, models)
//   jira-state.json  also says whether Jira is watched ("watch")
const sessionsDir = () => join(kurultayHome(), 'sessions');
const jiraLogDir = () => join(kurultayHome(), 'jira-logs');
const checksFile = () => join(kurultayHome(), 'checks.json');
const jiraQueueFile = () => join(kurultayHome(), 'jira-queue.json');

/** Issues handed to Kurultay to do one after another, and what the done ones came to. */
interface JiraQueue {
  /** Jira issues and merge request reviews, in the order they are worked on; a review has `review`: the merge request's id */
  items: Array<{ key: string; title?: string; added: string; review?: string }>;
  /** stopped by you (or a run you stopped): nothing starts until you go on – or until nothing is left in it (`queue`) */
  paused?: boolean;
  history: Array<{ key: string; title?: string; status: string; at: string; mr?: string; error?: string; review?: string }>;
}
const QUEUE_HISTORY = 30;
/** a note given to a working agent, in the log: its last line, its files' names when it has no words of its own (they stand under Kurultay's line about it) */
const noteLine = (text: string): string => {
  const last = wordsOf(text).split('\n').at(-1)!;
  return last.endsWith(':') && filesIn(text).length ? filesIn(text).map((f) => f.name).join(', ') : last;
};
const goalsFile = () => join(kurultayHome(), 'jira-goals.json');
const askDir = () => join(kurultayHome(), 'ask');

/** A question asked with no project: the model answers from what it knows. */
interface AskThread {
  id: string;
  title: string;
  at: string;
  model?: string;
  /** note: what the person should know of the answer (a file that did not fit) */
  turns: Array<{ q: string; a?: string; error?: string; note?: string; model?: string; ms?: number; at: string }>;
}

/** A goal the user adds to a Jira issue on top of its description. */
interface JiraGoal {
  id: string;
  key: string;
  text: string;
  added: string;
  /** waiting: not handed over yet · in-use: the agent has it · done: the work it was in ended */
  state: 'waiting' | 'in-use' | 'done';
  at?: string;
}

/** Versions up to 0.2.4 kept the app's files in ~/.kurultay/desktop: moved to the common places once. */
export function migrateDesktopFolder(home = kurultayHome()): void {
  const old = join(home, 'desktop');
  if (!existsSync(old)) return;
  const move = (from: string, to: string) => {
    if (!existsSync(from)) return;
    try {
      if (statSync(from).isDirectory()) {
        mkdirSync(to, { recursive: true });
        for (const f of readdirSync(from)) if (!existsSync(join(to, f))) renameSync(join(from, f), join(to, f));
        rmSync(from, { recursive: true, force: true });
      } else if (!existsSync(to)) renameSync(from, to);
      else rmSync(from, { force: true });
    } catch {
      /* left where it is */
    }
  };
  move(join(old, 'sessions'), join(home, 'sessions'));
  move(join(old, 'jira'), join(home, 'jira-logs'));
  move(join(old, 'checks.json'), join(home, 'checks.json'));
  const st = readJson<{ jiraWatch?: boolean }>(join(old, 'state.json'));
  if (st?.jiraWatch !== undefined) {
    const js = readJson<Record<string, unknown>>(join(home, 'jira-state.json')) ?? { issues: {} };
    if (js.watch === undefined) writeJson(join(home, 'jira-state.json'), { ...js, watch: st.jiraWatch });
  }
  rmSync(join(old, 'state.json'), { force: true });
  try {
    if (!readdirSync(old).length) rmSync(old, { recursive: true, force: true });
  } catch {
    /* kept */
  }
}
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');

/** The fields of an object that have a value. */
function pickDefined<T extends object>(o: T, keys: string[]): Partial<T> {
  return Object.fromEntries(keys.filter((k) => (o as Record<string, unknown>)[k] !== undefined).map((k) => [k, (o as Record<string, unknown>)[k]])) as Partial<T>;
}

function writeJson(file: string, v: unknown): void {
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(v));
  replaceFile(tmp, file);
}

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readHeld(file) ?? '') as T;
  } catch {
    return undefined;
  }
}

/** Added/removed lines per file of a unified diff. */
/** the folder of a session turn's private record (the folder before it, its changes, its checkpoint) */
export function turnWorkDir(stateDir: string, sessionId: string, turnId: string): string {
  return join(stateDir, 'sessions', `desktop-${safe(sessionId)}-${safe(turnId)}`);
}

export function diffFiles(diff: string): FileChange[] {
  const out: FileChange[] = [];
  let cur: FileChange | undefined;
  for (const l of diff.split('\n')) {
    if (l.startsWith('--- ')) continue;
    if (l.startsWith('+++ ')) {
      const p = l.slice(4).replace(/^b\//, '');
      cur = { path: p, added: 0, removed: 0 };
      out.push(cur);
      continue;
    }
    if (!cur || l.startsWith('@@')) continue;
    if (l.startsWith('+')) cur.added++;
    else if (l.startsWith('-')) cur.removed++;
  }
  // deleted files have +++ /dev/null: name them by their --- line
  const lines = diff.split('\n');
  for (let i = 0; i < lines.length - 1; i++) {
    if (lines[i].startsWith('--- a/') && lines[i + 1] === '+++ /dev/null') {
      const f = out.find((x) => x.path === '/dev/null');
      if (f) f.path = lines[i].slice(6);
    }
  }
  return out;
}

const relTime = (iso: string | undefined, now = Date.now()) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return s < 172_800 ? 'yesterday' : `${Math.floor(s / 86_400)} days ago`;
};

/** `p` is `dir` or inside it */
function isInside(p: string, dir: string): boolean {
  const r = relative(resolve(dir), resolve(p));
  return r === '' || (!!r && !r.startsWith('..') && !isAbsolute(r));
}

/** The git server's credentials from the settings (GitLab's or Azure DevOps'), for a remote on that server over HTTPS. */
function gitlabSecret(cfg: KurultayConfig, url: string): GitSecret | undefined {
  const { kind, cfg: g } = activeGit(cfg);
  const server = serverOf(kind, g);
  if (!server || remoteKind(url) !== 'https' || !signsInTo(kind, url, server)) return undefined;
  const pass = g.password ?? g.token;
  return pass ? { user: g.username ?? (g.token ? 'oauth2' : undefined), pass } : undefined;
}



/**
 * What the agent is told with the next message after Discard: the conversation above still shows
 * the change being made, the project no longer has it.
 */
export function discardNote(n: number, text: string, restored: string[], kept: string[], lost: string[] = []): string {
  const files = (l: string[]) => l.slice(0, 20).join(', ') + (l.length > 20 ? ` and ${l.length - 20} more` : '');
  return `[Kurultay] The user DISCARDED the changes of message ${n} ("${titleOf(text).trim().split('\n')[0].slice(0, 120)}") after it: ${restored.length ? `${files(restored)} ${restored.length === 1 ? 'is' : 'are'} back as before that message` : 'its files are back as before it'}${kept.length ? `; ${files(kept)} ${kept.length === 1 ? 'was' : 'were'} edited by the user afterwards and kept as ${kept.length === 1 ? 'it is' : 'they are'}` : ''}${lost.length ? `; ${files(lost)} could not be put back (binary, or too large) and ${lost.length === 1 ? 'is' : 'are'} as that message left ${lost.length === 1 ? 'it' : 'them'}` : ''}. That change is NOT in the project any more – what the conversation above says about it no longer holds: read the files again and do not build on it.`;
}

/** Where a session's conversation is kept: in the project's state folder, beside the runs of its turns. */
function conversationFile(s: SessionData): string {
  return join(stateDirFor(s.project), 'sessions', `chat-${safe(s.id)}.json`);
}

/** what a Jira run's agent is told on top of the issue: nobody watches, it decides by itself */
/**
 * A folder of Kurultay's, deleted. Git keeps its objects read-only, and on Windows a read-only file
 * may refuse to go: when the first try fails, every file is made writable and it is tried again.
 */
/** delete a folder of Kurultay's without holding the app (see removeSoon) */
export const removeTree = (target: string): Promise<void> => removeSoon(target, kurultayHome());

export class DesktopService extends EventEmitter {
  private readonly running = new Map<string, LiveTurn>();
  /** the sessions whose agent waits for its next turn: ended when none comes in time (session id → its timer) */
  private readonly idleAgents = new Map<string, NodeJS.Timeout>();
  /** the answer so far of a Jira Auto run's turn (its conversation, read-only), by session */
  private readonly autoSaid = new Map<string, AnswerText>();
  private readonly sessions = new Map<string, SessionData>();
  private readonly pendingChange = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly eyes = new WindowEyes({ tell: () => this.changed('picture') });
  private jira?: { ctl: AbortController; key?: string; log?: WorkLog; done: Promise<void>; model?: string; queued?: boolean; result?: { status: string; mr?: string; error?: string }; worker?: JiraWorker; /** the agent chosen for this run (Run's menu); none: Settings › Agent › Jira */ agent?: string; /** manual: the work tree is made and the conversation goes on (until then: it is being made ready) */ ready?: boolean; /** manual: the conversation of the work, and how Create merge request hands it on */ manual?: { session: string; root: string; finish: (end: Pick<IssueRunReport, 'hand' | 'close'>) => Promise<void> } };
  /** requests in flight per owner (a session, the Jira work, a model test) and model: the usage bars */
  private readonly usage = new Map<string, { label: string; kind: 'jira' | 'session' | 'test'; models: Map<string, number> }>();
  /**
   * Whether a model answered the app's last request to it (a session, the analysis, the Jira work):
   * newer than the last test, it is what the model's mark shows – a model that stops answering in
   * the middle of the work turns red there, not only after a test.
   */
  private readonly live = new Map<string, { ok: boolean; at: number; error?: string; slow?: boolean }>();
  /**
   * The models a test of this run of the app finished, and when: only they have a mark. A result
   * of an earlier run says nothing about now – when the app opens, every mark is grey until the
   * start-up test ends.
   */
  private readonly tested = new Map<string, number>();
  /** merge request reviews (the rail's Review) */
  private readonly reviews: Reviews;
  /** Fix with AI on merge requests, in Review */
  private readonly mrFixes: MrFixes;
  /** reviews of the projects open in the app, on this computer (no GitLab) */
  private readonly local: LocalReviews;
  /** work trees whose state folder was hidden from git (once per run of the app) */
  private readonly hidden = new Set<string>();
  /** the person's notes on the reviews (read where the home is now: tests move it) */
  private get reviewNotes(): ReviewNotes {
    return new ReviewNotes();
  }
  /** the review of the queue that runs: the queue waits for it */
  private queuedReview?: string;
  /** tests that wait for the running one to end (a full probe asked during the start-up test): the work waits for them too */
  private testQueued = 0;
  /** how many times the tests were stopped: one that waited meanwhile does not start */
  private testStops = 0;
  /** models just added, waiting for their quick test (router keys), and the run that tests them */
  private readonly addedModels = new Set<string>();
  private addedTest?: Promise<ModelTestResult>;
  /** the app is closing: nothing new starts */
  private closing = false;
  private best?: { at: number; ranked: Array<{ key: string; model: string }> };
  private readonly jiraLogs = new Map<string, WorkLog>();
  /** Runs that ended before the issue had a record of them, and the issues' state could not be written then: why */
  private readonly begun = new Map<string, RunBegun>();
  /** Manual issues made ready again because the person wrote in their conversation: what they wrote is the next turn */
  private readonly reopened = new Map<string, 'written' | 'handed'>();
  /** what was written in a Manual issue's conversation while its work tree is made ready again: it waits (by session) */
  private readonly early = new Map<string, { parts: string[]; weigh: boolean[] }>();
  /** what waited for the next turn of a turn that was stopped: not sent – it goes back into the box it was written in (by session) */
  private readonly unsent = new Map<string, string>();
  /** the issues worked on with the person (Manual): several at once, beside the one running by itself (this.jira) */
  private readonly manualRuns = new Map<string, NonNullable<DesktopService['jira']>>();
  /** the looks into an Auto conversation's snapshots, one after another (by session) */
  private readonly snapLooks = new Map<string, Promise<void>>();
  /** the turn of an Auto Jira issue's conversation that runs now (by session): its steps as in a project session */
  private readonly autoTurns = new Map<string, WorkLog>();
  private jiraIssues: JiraIssue[] = [];
  /** the comments waiting on the merge requests Kurultay opened, by issue (read with the Jira list) */
  private mrWaiting = new Map<string, MrPending>();
  /** when Jira was last asked for it, and answered or failed (0: not yet) */
  private jiraFetchedAt = 0;
  /** a work was stopped: the next look at the list does not wait for Jira – what it says now follows */
  private jiraLater = false;
  /** when the list of the issues was last read from Jira (with each issue's fields): an issue's screen takes it from there */
  private jiraListedAt = 0;
  /**
   * An issue read from Jira for its screen, kept a while: the screen reads it again at every change of the work (a
   * run read it 16–27 times, several a second) – one read serves them, and reads at the same time share it.
   */
  private readonly issueReads = new Map<string, { /** when it had come (none: it is on its way) */ at?: number; p: Promise<JiraIssue>; /** taken from what is known: a read that began before it may still bring a newer one */ known?: true }>();
  /** when Jira last answered a read of the issues (the sidebar mark follows the newer of this and the test) */
  private jiraReadOkAt = 0;
  private jiraError: string | undefined;
  /** the model test that runs: a second request for it waits for the same one */
  private modelTest?: { kind: 'quick' | 'full'; only?: ReadonlySet<string>; ctl: AbortController; done: Promise<ModelTestResult>; step?: string; ended?: Map<string, { reachable: boolean; tps?: number; error?: string }> };
  private disposed = false;
  /** ended conversations with files in them, on their way out of the agents' own records */
  private readonly forgetting = new ForgetTalks(join(kurultayHome(), 'forget.json'), (t) => forgetConversation(t.agent, t.root, t.id));

  constructor(private readonly opts: DesktopOptions = {}) {
    super();
    migrateDesktopFolder();
    this.loadSessions();
    // what an earlier run was deleting when it closed (Clean, a deleted project): gone in the background
    void sweepTrash(kurultayHome());
    // files attached and never sent (the window was closed over them; it is there still when only the core began again)
    if (!this.opts.windowOpen) this.sweepFiles();
    this.forgetting.run();
    this.keepPlaces();
    // the bundled agents of the package: unpacked once into the Kurultay folder (a start of the same ones only looks)
    void this.agentsReady();
    if (this.opts.gitLookMs) {
      const look = () => void this.lookAtGit();
      this.gitLook = setTimeout(look, 3000);
      this.gitLookEvery = setInterval(look, this.opts.gitLookMs);
      this.gitLook.unref?.();
      this.gitLookEvery.unref?.();
    }
    // the usage bars follow the tokens the models produce: refreshed every second while any works
    this.meter = setInterval(() => {
      const busy = [...this.usage.values()].some((u) => u.models.size) || this.knownModels().some((m) => tokensPerSecond(m) > 0);
      if (busy || this.meterBusy) this.changed('usage', '', 0);
      this.meterBusy = busy;
    }, 1000);
    this.meter.unref?.();
    this.reviews = new Reviews({
      config: () => this.userConfig(),
      openProject: (root, bus) => this.openProject(root, bus),
      review: (r) => this.reviewAgentRun(r),
      changed: (topic, id, delay, live) => this.changed(topic, id, delay, live),
      track: (owner, label) => this.track(owner, label, 'session'),
      endUsage: (owner) => this.endUsage(owner),
      notTesting: (what) => this.notTesting(what),
      projects: () => loadState().recent.map((r) => r.path).filter((p) => existsSync(p)),
      onEnd: (id, st) => this.reviewEnded(id, st),
      filesOn: () => this.reviewNotes.withFiles().filter((key) => key.startsWith('review:')).map((key) => key.slice('review:'.length)),
      onClosed: (id) => this.forgetFiles(this.reviewNotes.dropFiles((key) => key === `review:${id}`)),
      // (its agents' folders are not in it, see agentHomeFor)
      onTreeGone: (dir) => this.forgetting.hold(() => removeTree(join(kurultayHome(), 'agent-homes', projectSlug(dir)))),
      listTtlMs: opts.reviewListTtlMs,
      lateMs: opts.reviewLateMs,
      ...(opts.fetch ? { doFetch: opts.fetch } : {}),
      ...(opts.reviewRemoveTree ? { removeTree: opts.reviewRemoveTree } : {}),
    });
    this.local = new LocalReviews({
      config: () => this.userConfig(),
      openProject: (root, bus) => this.openProject(root, bus),
      review: (r) => this.reviewAgentRun(r),
      changed: (topic, id, delay, live) => this.changed(topic, id, delay, live),
      track: (owner, label) => this.track(owner, label, 'session'),
      endUsage: (owner) => this.endUsage(owner),
      notTesting: (what) => this.notTesting(what),
      projects: () => loadState().recent.map((r) => r.path).filter((p) => existsSync(p)),
      busy: (root) => this.worksIn(root) || this.folderBusy.has(resolve(root)),
      requestInto: (root, branch, url, usual) => (this.foreign(url, false) ? undefined : this.openRequestOf(root, url, branch, branchNote(root, branch).into ?? usual, branchNote(root, branch), () => this.changed('local-review', root))?.into),
      lookMs: opts.localLookMs,
      countMs: opts.localCountMs,
      toAgent: (root, text, session) => ({ id: this.weigh(this.sessionIn(root, session) ?? this.newSession(root, text.split('\n').find((l) => l.includes(' – ')) ?? text), text) }),
      tell: (root, o, session) => ({ id: this.told(this.sessionIn(root, session) ?? this.newSession(root, o.title), o) }),
      fixedSince: (id, at) => !!this.sessions.get(id)?.turns.some((t) => !t.weigh && t.at >= at && t.result?.applied && t.result.files.length > 0 && !t.result.discarded),
      madeIn: (root, files, base, last, stop) => this.madeIn(root, files, base, last, stop),
    });
    this.mrFixes = new MrFixes({
      config: () => this.userConfig(),
      fetch: this.opts.fetch,
      projects: () => loadState().recent.map((r) => r.path).filter((p) => existsSync(p)),
      sessions: () => [...this.sessions.values()].filter((s) => s.mr).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((s): FixSession => ({ id: s.id, project: s.project, mr: s.mr, turns: s.turns.map((t, i) => ({ text: t.text, answer: t.answer ?? '', ok: !!t.result && !['failed', 'stopped'].includes(t.result.status), running: this.running.has(s.id) && i === s.turns.length - 1, diff: () => (t.result?.diffPath && !t.result.discarded ? readDiff(t.result.diffPath) : '') })), running: this.running.has(s.id) })),
      issueOf: (url) => this.issueForReview(url),
      tell: (o) => this.tellMrComments(o),
      update: (id, mr) => {
        const s = this.get(id);
        s.mr = mr;
        this.save(s);
        this.changed('session', id);
      },
      end: (id) => this.dropSession(this.get(id)),
      clone: (p, signal) => this.reviews.clone(p, signal),
      alone: (dir, fn, signal) => this.reviews.alone(dir, fn, signal),
      changed: (id) => {
        this.reviews.forget(id);
        this.changed('reviews', id);
      },
      files: (dir) => changedWithStatus(dir),
    });
    this.updater = new Updater({
      current: this.version(),
      exe: this.opts.updateExe === null ? undefined : (this.opts.updateExe ?? (process.env.PORTABLE_EXECUTABLE_FILE || undefined)),
      settings: () => this.updateSettings(),
      fetchImpl: this.opts.fetch,
      onChange: () => this.changed('update'),
    });
  }

  /** updates of the portable exe (Settings › General › Updates) */
  private readonly updater: Updater;
  private updateTimer?: ReturnType<typeof setInterval>;

  private meter: ReturnType<typeof setInterval>;
  private meterBusy = false;

  /** the models of the configuration (short names), for the usage meter */
  private knownModels(): string[] {
    try {
      return this.userConfig().endpoints.flatMap((e) => e.models ?? []);
    } catch {
      return [];
    }
  }

  // ---------- plumbing ----------

  /** One request of the window. */
  async call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const p = params;
    const s = (k: string) => (typeof p[k] === 'string' ? (p[k] as string) : '');
    switch (method) {
      case 'app.info':
        return this.info();
      case 'status.get':
        return this.status();
      case 'models.list':
        return this.modelList();
      case 'models.rows':
        return this.modelTable();
      case 'settings.get':
        return { ...readSettingsView(), checks: this.checks(), profile: this.profileRows() };
      case 'settings.save':
        return this.saveSettings(p);
      case 'test.jira':
        return this.runCheck('jira');
      case 'test.gitlab':
        return this.runCheck('gitlab');
      case 'test.azure':
        return this.runCheck('azure');
      case 'test.server':
        return this.runCheck('server');
      case 'test.helper':
        return this.runCheck('helper');
      case 'agents.list':
        // not waited for: the first start after an install or an update unpacks the agents (seconds) – the list is
        // known from the package meanwhile
        return this.agentsList();
      // one line where the person chooses an agent and its model: the model's context window is too small for that agent
      case 'agents.window':
        return this.windowSays(s('work') === 'review' ? 'review' : 'session', s('agent'), s('model')) ?? {};
      case 'agents.check':
        return this.agentCheck(s('id'));
      case 'agents.core':
        return this.agentCore(this.agentId(s('id')));
      case 'agents.core.save': {
        const id = this.agentId(s('id'));
        const r = applyCore(id, readAgentCore(id), (p.values && typeof p.values === 'object' ? p.values : {}) as Record<string, unknown>);
        const said = writeAgentCore(id, r.values);
        return { ...this.agentCore(id), problems: r.problems, said };
      }
      case 'agents.core.reset': {
        const id = this.agentId(s('id'));
        const said = writeAgentCore(id, {});
        return { ...this.agentCore(id), said };
      }
      case 'agents.core.launch': {
        const id = this.agentId(s('id'));
        return coreLaunch(id, readAgentCore(id));
      }
      case 'test.models':
        return this.testModels(s('kind') === 'full' ? 'full' : 'quick');
      case 'test.added':
        return this.testAdded(Array.isArray(p.models) ? p.models.filter((m): m is string => typeof m === 'string') : []);
      case 'test.wait':
        // the result of the test that runs now (nothing: none runs)
        return this.modelTest?.done;
      case 'test.stop':
        this.addedModels.clear();
        // (a full probe that waits for the quick test does not start either)
        this.testStops++;
        this.modelTest?.ctl.abort(new Error('stopped'));
        return { ok: true };
      case 'test.status':
        // (a test that waits for the running one counts: between the two nothing else may start)
        return { running: !!this.modelTest || this.testQueued > 0, kind: this.modelTest?.kind ?? (this.testQueued ? ('full' as const) : undefined), step: this.modelTest?.step };
      case 'projects.list':
        return this.projects();
      case 'projects.add':
        return this.addProject(s('path'));
      case 'jira.openLocal':
        return this.openLocal(s('path'));
      case 'projects.remove':
        return this.removeProject(named(s('path'), 'project'));
      case 'sessions.start':
        this.windowHolds('session', s('agent'), s('model'));
        return this.startSession(s('project'), fewFiles(s('text')), modeOf(s('mode')), s('model'), s('agent'));
      case 'sessions.send': {
        // (a turn that runs: what waits for it is looked at when it begins)
        if (!this.running.has(s('id'))) this.windowHolds('session', s('agent') || this.get(s('id')).agent?.id || '', typeof p.model === 'string' ? p.model : this.get(s('id')).model);
        const [first, ...later] = asWritten(s('text'), this.get(s('id')).wrote ?? [], (x) => this.mayEndTalk(this.get(s('id')), x));
        [first, ...later].forEach(fewFiles);
        const r = this.sendWritten(s('id'), first, modeOf(s('mode')), typeof p.model === 'string' ? (p.model as string) : undefined, typeof p.agent === 'string' ? (p.agent as string) : undefined);
        for (const text of later) this.sendWritten(s('id'), text, modeOf(s('mode')));
        this.setBox(s('id'), '');
        return r;
      }
      case 'sessions.setAgent':
        return this.setAgent(s('id'), s('agent'));
      case 'sessions.setModel':
        return this.setModel(s('id'), s('model'));
      case 'sessions.get':
        return this.session(s('id'));
      case 'sessions.live':
        return this.sessionLive(s('id'), { uid: p.log, rev: p.rev });
      // a file attached to a message, a note or a question: kept, looked at, taken away before it is sent
      case 'files.add':
        return this.addFile(p);
      case 'files.get':
        return this.fileView(s('id'), { picture: p.picture === true, text: p.text === true });
      case 'files.remove':
        // (not one that was sent)
        if (!this.filesUsed().has(s('id'))) removeAttachment(s('id'));
        return { ok: true };
      // a picture that did not come through the window: it looks at it and makes it ready for a model
      case 'pictures.next':
        return this.eyes.next();
      case 'pictures.seen':
        this.eyes.seen(s('id'), p.view || p.width || p.unseen ? { ...(s('view') ? { view: s('view') } : {}), width: Number(p.width) || undefined, height: Number(p.height) || undefined, unseen: p.unseen === true } : undefined);
        return { ok: true };
      case 'sessions.takeUnsent':
        return this.takeUnsent(s('id'), p.all === true);
      case 'sessions.box':
        return this.setBox(s('id'), s('text'));
      case 'sessions.stream':
        this.get(s('id'));
        return this.streamOf(s('id')) ?? {};
      case 'sessions.stop':
        return this.stopSession(named(s('id'), 'session'));
      case 'sessions.discard':
        return this.discard(s('id'), p.mode === 'keep' || p.mode === 'all' ? p.mode : 'ask');
      case 'sessions.answer':
        return this.answer(s('id'), p.yes !== false);
      case 'models.answer':
        return this.answerStuck(s('run'), s('model') || undefined);
      case 'sessions.reply':
        return this.reply(s('id'), Array.isArray(p.answers) ? (p.answers as unknown[]).map((a) => (Array.isArray(a) ? a.map(String).join(', ') : String(a ?? ''))) : []);
      case 'sessions.credentials':
        return this.giveCredentials(s('id'), p.skip === true ? undefined : { user: typeof p.user === 'string' && p.user ? p.user : undefined, pass: s('pass') });
      case 'sessions.diff':
        return this.diff(s('id'), s('turn'));
      case 'sessions.diffComment':
        return this.diffComment(s('id'), { path: s('path'), line: Number(p.line), side: p.side === 'old' ? 'old' : 'new', code: typeof p.code === 'string' ? p.code : '', text: typeof p.text === 'string' ? p.text : '' });
      case 'sessions.diffComments.send':
        return this.sendDiffComments(s('id'));
      case 'sessions.diffComments.clear':
        return this.clearDiffComments(s('id'));
      case 'git.status': {
        const root = this.gitRoot(s('project'));
        // a Jira issue's work tree keeps Kurultay's state inside: hidden from git before it is read (an older tree too)
        if (!this.hidden.has(root)) {
          this.hidden.add(root);
          stateDirFor(root);
        }
        return this.gitView(root, owner(p));
      }
      case 'git.diff':
        // every changed file (the Changes window), or some of them: those that were only named
        return Array.isArray(p.files) ? { files: await gitFilesDiff(this.gitRoot(s('project')), p.files.map(oneFile)) } : gitChanges(this.gitRoot(s('project')));
      case 'git.show':
        // one commit of the panel's list: what it changed – or some of its files: those that were only named
        return Array.isArray(p.files) ? { files: await gitCommitFiles(this.gitRoot(s('project')), s('sha'), p.files.map(oneFile)) } : gitCommitDiff(this.gitRoot(s('project')), s('sha'));
      case 'git.stage':
        return this.gitDo(s('project'), (root) => gitStage(root, Array.isArray(p.paths) ? (p.paths as unknown[]).map(String) : [], p.on !== false), owner(p));
      case 'git.discard':
        return this.gitDo(s('project'), (root) => gitDiscard(root, Array.isArray(p.paths) ? (p.paths as unknown[]).map(String) : []), owner(p));
      case 'git.commit':
        return this.workCommit(s('project'), s('message'), owner(p), branchPick(p));
      case 'git.branch':
        return this.newBranch(s('project'), s('name'), owner(p));
      case 'git.branches':
        return gitBranches(this.gitRoot(s('project')));
      case 'git.checkout':
        return this.gitDo(s('project'), (root) => gitCheckout(root, s('branch')), owner(p));
      case 'git.pull':
        return this.gitNet('pull', s('project'), typedSecret(p), { who: owner(p) });
      case 'git.push':
        return this.pushed(s('project'), await this.workPush(s('project'), owner(p), { pick: branchPick(p), typed: typedSecret(p), force: p.force === true, ...(Array.isArray(p.answers) ? { answers: answersOf(p.answers) } : {}) }));
      // Create merge request: the work's commits are pushed and it is opened
      case 'git.request':
        return this.pushed(s('project'), await this.workRequest(s('project'), owner(p), { pick: branchPick(p), typed: typedSecret(p) }));
      // Change, under the branch: where the work goes (nothing said: what the window asks)
      case 'git.where':
        return this.workWhere(s('project'), owner(p), branchPick(p));
      case 'git.message':
        return this.gitMessage(s('project'));
      case 'sessions.remove':
        return this.removeSession(s('id'));
      case 'jira.list':
        return this.jiraList(p.refresh === true);
      case 'jira.run':
        this.beginAnew(named(s('key'), 'issue'));
        return this.jiraRun(s('key'), this.agentArg(s('agent')), this.handOver(s('key'), p));
      case 'jira.setModel':
        return this.setIssueModel(named(s('key'), 'issue'), s('model').trim());
      case 'jira.place':
        return this.jiraPlace(s('key'));
      case 'jira.request':
        return this.jiraRequest(s('key'), p.source as IssueSource | undefined);
      case 'jira.repos':
        return this.jiraRepos(s('search'));
      case 'jira.branches':
        return this.jiraBranches(s('repo'), p.typed === true);
      case 'jira.finish':
        return this.jiraFinish(named(s('key'), 'issue'));
      case 'jira.stop':
        return this.jiraStop(s('key') || undefined);
      case 'jira.issue':
        return this.jiraIssue(s('key'), p.own === true);
      case 'jira.file':
        return this.jiraFile(s('key'), s('id'), p.text === true);
      case 'ask.list':
        return this.askList();
      case 'ask.get':
        return this.askGet(s('id'));
      case 'ask.send':
        return this.askSend(s('id') || undefined, fewFiles(s('text')), typeof p.model === 'string' ? (p.model as string) : undefined);
      case 'ask.stream': {
        // the answer of the question being answered, as it comes (no thread: an error, as for ask.get)
        this.askFile(s('id'));
        const so = this.askStreams.get(s('id'));
        return so ? { at: so.at, text: so.text } : {};
      }
      case 'ask.stop':
        return this.askStop(named(s('id'), 'question'));
      case 'ask.remove':
        return this.askRemove(s('id'));
      case 'goals.list':
        return this.goalsView(s('key') || undefined);
      case 'goals.add':
        return this.addGoal(s('key'), fewFiles(s('text')));
      case 'goals.remove':
        return this.removeGoal(s('id'));
      case 'jira.queue':
        return this.queueView();
      case 'jira.queue.add':
        return this.queueAdd(s('key'), s('title') || undefined, p);
      case 'jira.queue.remove':
        return this.queueEdit((q) => void (q.items = q.items.filter((i) => i.key !== s('key'))));
      case 'jira.queue.move':
        return this.queueEdit((q) => {
          const at = q.items.findIndex((i) => i.key === s('key'));
          const to = at + (Number(p.by) < 0 ? -1 : 1);
          // the issue being worked on stays first
          const fixed = (this.jira?.queued && this.jira.key === q.items[0]?.key) || (!!this.queuedReview && q.items[0]?.review === this.queuedReview) ? 1 : 0;
          if (at >= fixed && to >= fixed && to < q.items.length) q.items.splice(to, 0, ...q.items.splice(at, 1));
        });
      case 'jira.queue.pause':
        return this.queueEdit((q) => void (q.paused = p.paused === true));
      case 'jira.queue.clearHistory':
        return this.queueEdit((q) => void (q.history = []));
      case 'jira.clean':
        return this.jiraClean(s('key'));
      // the reviews that run now, of both kinds – the list of all work reads it often, so no server and no git is asked
      case 'reviews.now':
        return { merge: this.reviews.now(), local: this.local.now(), fixes: this.fixesNow() };
      case 'reviews.list': {
        const before = this.reviews.lastRead()?.ok;
        const l = await this.reviews.list(p.refresh === true);
        // the merge requests Kurultay opened for an issue: the issue and the comments waiting (the badge)
        l.items = l.items.map((m) => {
          const k = this.mrOfReview(m.webUrl);
          return k ? { ...m, jira: { key: k.key, comments: k.discussions.length } } : m;
        });
        // the server answered (or stopped answering): the mark at the foot follows
        if (this.reviews.lastRead()?.ok !== before) this.changed('status');
        return l;
      }
      case 'reviews.get': {
        const d = await this.reviews.get(s('id'), p.refresh === true, this.mrFixes.isStarting(s('id')));
        const open = !d.mr.state || d.mr.state === 'opened';
        // its comments, whoever opened it: what waits, and the work on them (Fix with AI)
        const key = this.issueOfMr(d.mr.webUrl);
        return { ...d, ...this.stuckOf(`review:${s('id')}`), ...(key ? { jira: { key } } : {}), ...(open ? { fix: this.mrFixes.view(s('id'), d.discussions, key ? this.notesOnMr(key) : []) } : {}) };
      }
      case 'reviews.fix':
        this.notTesting('press Fix with AI');
        this.fixHolds(s('id'));
        return this.mrFixes.start(named(s('id'), 'merge request'));
      // the person's choice for a comment (Do it, Skip and its reason), then "Do what I chose"
      case 'reviews.fixChoose':
        return this.mrFixes.choose(named(s('id'), 'merge request'), named(s('comment'), 'comment'), { ...(typeof p.do === 'boolean' ? { do: p.do } : {}), ...(typeof p.why === 'string' ? { why: p.why.slice(0, 2000) } : {}) });
      case 'reviews.fixDo': {
        this.notTesting('press Do what I chose');
        this.fixHolds(s('id'));
        const c = this.mrFixes.chosen(named(s('id'), 'merge request'));
        return { ...this.send(c.session, c.text, 'task'), comments: c.comments };
      }
      // Stop while the comments are on their way to the agent: they wait on (a work that is there stays)
      case 'reviews.fixCancel':
        return this.mrFixes.stopStart(named(s('id'), 'merge request'));
      case 'reviews.fixStop':
        return this.stopFix(named(s('id'), 'merge request'), p.force === true);
      case 'reviews.start':
        if (this.queue().items.some((i) => i.review === s('id'))) throw new Error('this merge request is in the queue – it is reviewed when its turn comes (take it off the queue to review it now)');
        this.windowHolds('review', s('agent'), s('model'));
        return this.reviews.start(s('id'), 'manual', this.agentArg(s('agent')), s('model') || undefined);
      case 'reviews.stop':
        return this.reviewStop(named(s('id'), 'merge request'));
      case 'reviews.publish':
        // (the queue may have come to it meanwhile)
        return this.reviews.publish(s('id')).finally(() => this.pumpQueue());
      case 'reviews.edit':
        return this.reviews.edit(s('id'), s('finding'), { ...(typeof p.body === 'string' ? { body: p.body } : {}), ...(typeof p.suggestion === 'string' || p.suggestion === null ? { suggestion: p.suggestion as string | null } : {}), ...(typeof p.severity === 'string' ? { severity: p.severity as Severity } : {}), remove: p.remove === true });
      case 'reviews.byHandDone':
        return this.reviews.byHandDone(s('id'));
      case 'reviews.summary':
        return this.reviews.setSummary(s('id'), s('summary'));
      case 'reviews.discard':
        return this.reviews.discard(s('id'));
      // the person's notes on a review (Git: id, Local: root): given to it when it starts, or when its turn ends
      case 'reviews.notes':
        return this.reviewNotes.list(reviewKey({ id: s('id'), root: s('root') }));
      case 'reviews.addNote': {
        const key = reviewKey({ id: s('id'), root: s('root') });
        const l = this.reviewNotes.add(key, fewFiles(s('text')));
        this.changed('review-notes', key);
        return l;
      }
      case 'reviews.removeNote': {
        const key = reviewKey({ id: s('id'), root: s('root') });
        const had = this.reviewNotes.list(key).filter((n) => n.id === s('note')).map((n) => n.text);
        const l = this.reviewNotes.remove(key, s('note'));
        this.forgetFiles(had);
        this.changed('review-notes', key);
        return l;
      }
      case 'local.list':
        return this.local.list();
      // a local review is named by its project folder: one that is there to read or review; the others (stop, apply,
      // remove…) by the folder of a review that may be gone from the disk since
      case 'local.get': {
        const root = this.gitRoot(s('root'));
        // (its last fix may have been pushed in a terminal: a review that is done goes)
        await orKnown(this.local.settle(root), false, SCREEN_MS, () => undefined);
        return { project: await this.local.project(root), review: this.local.state(root) ?? null, ...this.stuckOf(`local-review:${root}`) };
      }
      case 'local.start':
        this.windowHolds('review', s('agent'), s('model'));
        return this.local.start(this.gitRoot(s('root')), localScope(p), this.agentArg(s('agent')), s('model') || undefined);
      case 'local.stop':
        return this.local.stop(named(s('root'), 'project'));
      case 'local.apply':
        return this.local.apply(named(s('root'), 'project'), s('finding'));
      case 'local.applyAll':
        return this.local.applyAll(named(s('root'), 'project'));
      case 'local.discard':
        return this.local.discard(named(s('root'), 'project'));
      case 'local.toAgent':
        return this.local.toAgent(named(s('root'), 'project'), s('finding'));
      case 'local.skip':
        return this.local.skip(named(s('root'), 'project'), s('finding'), p.on !== false);
      case 'local.remove':
        return this.local.remove(named(s('root'), 'project'));
      case 'reviews.queue':
        return this.queueReview(s('id'), s('label') || undefined, s('title') || undefined);
      case 'skills.list':
        return this.skills(s('scope') === 'global' ? 'global' : 'project', s('project'));
      case 'skills.all':
        return this.allSkills();
      case 'skills.issue':
        return this.issueSkills(s('key'), p.source as Record<string, unknown> | undefined);
      case 'skills.save':
        return this.saveSkill(p);
      case 'skills.new':
        return { body: NEW_SKILL(s('name') || 'new-skill', 'One line: when the agent should open this skill.') };
      case 'skills.delete':
        return this.deleteSkill(s('scope'), s('project'), s('name'));
      case 'skills.import':
        return this.importSkills(s('scope'), s('project'), s('folder'));
      case 'log.text':
        if (!p.log || typeof p.log !== 'object' || !Array.isArray((p.log as WorkLogSnapshot).stages)) throw new Error('no log to copy');
        return { text: WorkLog.text(p.log as WorkLogSnapshot) };
      case 'bugs.where':
        return this.bugPlace();
      case 'bugs.report':
        return this.reportBug(typeof p.title === 'string' ? p.title : '', typeof p.description === 'string' ? p.description : '');
      case 'update.status':
        return this.updateStatus();
      case 'update.check':
        await this.updater.check(this.startupCtl.signal);
        return this.updateStatus();
      case 'update.applied':
        this.updater.applied();
        return this.updateStatus();
      default:
        throw new Error(`unknown request: ${method}`);
    }
  }

  /**
   * Tell the window that something changed (sessions are throttled: the log changes often). `live`: only the work of
   * the running turn went on – the window reads that turn (sessions.live), not the whole session –, or only what a
   * review waits for: the lists are not read anew.
   */
  private changed(topic: string, id = '', delay = 0, live = false): void {
    if (this.disposed) return;
    const k = `${topic}:${id}${live ? ':live' : ''}`;
    const change = { topic, id, ...(live ? { live } : {}) };
    if (!delay) return void this.emit('change', change);
    if (this.pendingChange.has(k)) return;
    this.pendingChange.set(
      k,
      setTimeout(() => {
        this.pendingChange.delete(k);
        if (!this.disposed) this.emit('change', change);
      }, delay),
    );
  }

  /** Stop everything (the window closes). */
  async dispose(): Promise<void> {
    this.closing = true;
    clearInterval(this.meter);
    clearTimeout(this.gitLook);
    clearInterval(this.gitLookEvery);
    // a speed peak waiting for its 10 s is written now
    if (this.peaksTimer) {
      clearTimeout(this.peaksTimer);
      this.peaksTimer = undefined;
      if (this.peaks) writeJson(checksFile(), { ...this.checks(), speedPeaks: this.peaks });
    }
    clearInterval(this.updateTimer);
    for (const t of this.idleAgents.values()) clearTimeout(t);
    this.idleAgents.clear();
    // what waits to be sent is not: it is in the box when the app opens again
    // (at once: the end of the turn it waits for may take longer than the app has to close)
    for (const id of [...this.early.keys()]) this.unwait(id);
    for (const [id, r] of this.running) {
      for (const w of [r.next, r.after]) if (w) this.intoBox(id, w.parts);
      r.next = r.after = undefined;
      r.ctl.abort(new Error('Kurultay was closed'));
    }
    this.jira?.ctl.abort(new Error('Kurultay was closed'));
    this.modelTest?.ctl.abort(new Error('Kurultay was closed'));
    // a folder's analysis and a question with no project stop too (one that waited for the test must not start now)
    for (const c of this.asking.values()) c.abort(new Error('Kurultay was closed'));
    this.startupCtl.abort();
    // an issue's work tree being made ready, or its work handed on: its git and requests end too
    const own = [...this.manualRuns.keys()].flatMap((k) => this.atIt(k) ?? []);
    for (const r of own) r.ctl.abort(new Error('Kurultay was closed'));
    const ended = Promise.all([this.jira?.done, ...[...this.running.values()].map((r) => r.over), ...own.map((r) => r.done), this.reviews.dispose(), this.local.dispose(), this.mrFixes.dispose()].map((x) => Promise.resolve(x).catch(() => undefined)));
    // all of it ends side by side; an agent that does not end its turn in a moment is ended (its conversation is kept)
    await Promise.race([ended, sleep(CLOSE_MS)]);
    await this.host?.close().catch(() => undefined);
    await ended;
    await this.forgetting.close();
    for (const t of this.pendingChange.values()) clearTimeout(t);
    this.disposed = true;
    this.removeAllListeners();
  }

  private userConfig(): KurultayConfig {
    if (!existsSync(userConfigPath())) throw new ConfigError('No settings yet: enter the model server in Settings › Models.');
    return loadConfig(kurultayHome(), userConfigPath()).config;
  }

  /** the running version (package.json) */
  private version(): string {
    return readJson<{ version: string }>(fileURLToPath(new URL('../../../package.json', import.meta.url)))?.version ?? '?';
  }

  /**
   * Where a bug report goes: under the page of bugs.page, else under the page the update file is attached to; whether
   * a token is there to write with (the one of the updates).
   */
  private bugPlace(): { page: string; title: string; token: boolean; error?: string } {
    const v = readSettingsView();
    const field = (path: string) => {
      const x = v.fields.find((f) => f.path === path)?.value;
      return typeof x === 'string' ? String(interpolateEnv(x)).trim() : '';
    };
    // (update.url is never empty on the screen: left empty, it is the download page of Kurultay)
    const page = field('bugs.page') || field('update.url');
    const token = !!this.updateSettings().auth.token;
    try {
      confluencePlace(page);
      return { page, title: BUG_PAGE_TITLE, token, ...(token ? {} : { error: 'no token for Confluence: set the CONFLUENCE_TOKEN environment variable (or "update.token" in Settings › General)' }) };
    } catch (e) {
      return { page, title: BUG_PAGE_TITLE, token, error: errorMessage(e) };
    }
  }

  /** A bug, as the person wrote it, with Kurultay's version and the system: a row of the bug page in Confluence. */
  private async reportBug(title: string, description: string): Promise<BugSent> {
    const where = this.bugPlace();
    if (!title.trim()) throw new Error('write what the bug is (its title)');
    if (where.error) throw new Error(where.error);
    const d = new Date();
    const two = (n: number) => String(n).padStart(2, '0');
    const at = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
    const system = `${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : osType()} ${osRelease()} ${process.arch}`;
    const { auth } = this.updateSettings();
    return reportBug(where.page, auth, { title, description, version: this.version(), system, at }, { ...(this.opts.fetch ? { fetchImpl: this.opts.fetch } : {}) });
  }

  /** where updates come from and the sign-in for them: update.token, else CONFLUENCE_TOKEN; update.user, else the Jira user */
  private updateSettings(): { url: string; auth: { token?: string; user?: string } } {
    const v = readSettingsView();
    const text = (x: unknown) => (typeof x === 'string' ? String(interpolateEnv(x)).trim() : '');
    const field = (path: string) => text(v.fields.find((f) => f.path === path)?.value);
    return {
      url: field('update.url'),
      auth: { token: field('update.token') || text(process.env.CONFLUENCE_TOKEN) || undefined, user: field('update.user') || text(v.access.jira.username) || undefined },
    };
  }

  private updateStatus(): UpdateStatus & { busy: boolean } {
    return { ...this.updater.status(), busy: this.running.size > 0 || !!this.jira || this.reviews.anyRunning() };
  }

  /** look for an update now and then: the portable exe only, unless "update.check" is off */
  private watchUpdates(): Promise<unknown> | undefined {
    if (!this.updater.status().exe || this.disposed) return undefined;
    const on = () => readSettingsView().fields.find((f) => f.path === 'update.check')?.value !== false;
    if (!on()) return undefined;
    clearInterval(this.updateTimer);
    this.updateTimer = setInterval(() => {
      if (on()) void this.updater.check(this.startupCtl.signal);
    }, this.opts.updateEveryMs ?? 6 * 3600_000);
    this.updateTimer.unref?.();
    return this.updater.check(this.startupCtl.signal);
  }

  private info() {
    const v = readSettingsView();
    return { version: this.version(), home: kurultayHome(), configured: v.configured && !v.unfilled.length && !v.error, theme: v.theme, textSize: v.textSize, sendKey: v.sendKey, modelInfo: v.modelInfo, diffText: v.diffText, diffBox: v.diffBox, platform: process.platform };
  }

  // ---------- status and settings ----------

  private peaks?: Record<string, number>;
  private peaksSavedAt = 0;
  /** the peaks as checks.json has them */
  private savedPeaks: Record<string, number> = {};
  private peaksTimer?: ReturnType<typeof setTimeout>;

  private checks(): Partial<Record<Connection, CheckResult>> & { models?: { at: string; rows: ModelRow[] }; speedPeaks?: Record<string, number> } {
    return readJson(checksFile()) ?? {};
  }

  /** how often each connection was asked for its state: only the last one counts */
  private readonly checkAsked: Partial<Record<Connection, number>> = {};

  private saveCheck(kind: Connection | 'models', r: unknown): void {
    writeJson(checksFile(), { ...this.checks(), [kind]: r });
  }

  /** The saved capability profile of the configured models, as rows of the model table. */
  private profileRows(): ModelRow[] {
    let cfg: KurultayConfig;
    try {
      cfg = this.userConfig();
    } catch {
      return [];
    }
    const keys = new Set(cfg.endpoints.filter((e) => !e.disabled).flatMap((e) => (e.models ?? []).map((m) => `${m}@${e.name}`)));
    return modelRows(cfg, (loadProfile()?.models ?? []).filter((m) => keys.has(m.key)));
  }

  private status() {
    const rows = this.profileRows();
    let configured: string[] = [];
    let jira = false;
    let cfg: KurultayConfig | undefined;
    let gitKind: GitKind = 'gitlab';
    try {
      cfg = this.userConfig();
      configured = cfg.endpoints.filter((e) => !e.disabled).flatMap((e) => (e.models ?? []).map((m) => `${m}@${e.name}`));
      jira = !!cfg.jira?.url;
      gitKind = activeGit(cfg).kind;
    } catch {
      /* not configured yet */
    }
    const c = this.checks();
    const git = c[gitKind];
    // set up (an address and a token, from the settings or GITLAB_TOKEN / AZURE_TOKEN): named even before a test
    const gitCfg = cfg ? activeGit(cfg).cfg : undefined;
    const gitName = git?.version ?? (gitCfg?.token && (gitCfg.url || gitCfg.repo) ? (gitKind === 'azure' ? 'Azure DevOps' : 'GitLab') : undefined);
    const jiraModel = this.jiraModel();
    const models = configured.map((key) => {
      const r = currentRow(key, rows, c.models);
      // a mark only from this run of the app: a test that finished (not while one runs – its
      // results show when it is done), or what the work saw since
      const at = this.tested.get(key);
      const live = this.live.get(short(key));
      const seen = live && live.at > (at ?? 0) ? live : undefined;
      const known = at !== undefined && r ? r : undefined;
      // while a test runs: the models whose test ended show their result, the others it asks are grey (a test of
      // only some models – one just added – leaves the marks of the rest)
      const ended = this.modelTest?.ended?.get(key);
      const waits = this.addedModels.has(key) || (this.modelTest ? !this.modelTest.only || this.modelTest.only.has(key) : this.testQueued > 0 && !this.addedTest);
      const ok = ended ? ended.reachable : waits ? undefined : seen ? seen.ok : known ? known.reachable : undefined;
      const error = ended ? ended.error : seen ? seen.error : known && !known.reachable ? known.error : undefined;
      const alias = cfg?.models[key]?.alias?.trim();
      return { name: short(key), key, ...(alias ? { alias } : {}), role: cfg ? modelRole(cfg, key) : 'backup', ok, ...(ok === false && error ? { error } : {}), ...(cfg ? this.sight(cfg, key, r) : {}), tps: ended?.tps ? Math.round(ended.tps) : r?.tokensPerSec ? Math.round(r.tokensPerSec) : undefined, usage: this.usageOf(short(key), cfg), jira: jiraModel === short(key) ? this.jira?.key ?? 'Jira' : undefined };
    });
    return { fileLimits: { bytes: FILE_LIMITS.fileBytes, perMessage: FILE_LIMITS.perMessage }, models, ...(this.modelTest ? { testing: this.modelTest.kind } : this.testQueued ? { testing: 'full' as const } : {}), jiraModel, jiraKey: this.jira?.key, jira: jira ? (c.jira?.version ?? 'Jira') : undefined, jiraOk: this.jiraOk(c.jira), gitKind, git: gitName, gitOk: gitName ? this.gitOk(git) : undefined };
  }

  private saveSettings(p: Record<string, unknown>) {
    const values = p.values && typeof p.values === 'object' && !Array.isArray(p.values) ? (p.values as Record<string, unknown>) : undefined;
    const was = this.jiraSettings();
    const access = p.access === undefined ? undefined : readSettingsView().access;
    const r = saveSettings({ access: p.access === undefined ? undefined : accessPatchOf(p.access), general: p.general as Partial<GeneralForm> | undefined, theme: p.theme === 'light' || p.theme === 'dark' ? (p.theme as Theme) : undefined, textSize: typeof p.textSize === 'number' ? p.textSize : undefined, ui: uiPrefs(p.ui), values });
    // (another Jira, or asked in another way: what is on its way now is not its answer)
    const now = this.jiraSettings();
    if (now.all !== was.all) this.jiraAnew(now.url !== was.url);
    // a connection whose address or key changed: what was known of it was of the other one
    if (access) for (const [kind, of] of Object.entries(CONNECTIONS) as Array<[Connection, (a: AccessForm) => string[]]>) {
      if (of(access).join('\n') === of(r.view.access).join('\n')) continue;
      this.checkAsked[kind] = (this.checkAsked[kind] ?? 0) + 1;
      if (this.checks()[kind]) this.saveCheck(kind, undefined);
    }
    // the models may have changed: Auto's best is ranked again (it named a model of the settings before)
    this.best = undefined;
    void this.host?.follow();
    this.changed('status');
    this.changed('settings');
    return r;
  }

  /**
   * The table of Settings › Models: every model set up now with what is known of it – one just added is there without
   * measurements, a removed one is gone. An endpoint that names no models shows the ones its server reported.
   */
  private modelTable(): { at?: string; rows: Array<Partial<ModelRow> & Pick<ModelRow, 'name' | 'key' | 'role'> & { testing?: boolean; unseeing?: { why: string } }> } {
    let cfg: KurultayConfig;
    try {
      cfg = this.userConfig();
    } catch {
      return { rows: [] };
    }
    const profile = this.profileRows();
    const quick = this.checks().models;
    const t = this.modelTest;
    const keys = cfg.endpoints.filter((e) => !e.disabled).flatMap((e) => (e.models?.length ? e.models.map((m) => `${m}@${e.name}`) : (quick?.rows ?? []).map((r) => r.key).filter((k) => k.endsWith(`@${e.name}`))));
    const rows = [...new Set(keys)].map((key) => {
      const testing = this.addedModels.has(key) || (!!t && !t.ended?.has(key) && (!t.only || t.only.has(key)));
      const row = currentRow(key, profile, quick);
      return { ...row, ...this.sight(cfg, key, row), name: short(key), key, role: modelRole(cfg, key), ...(testing ? { testing } : {}) };
    });
    return { ...(quick?.at ? { at: quick.at } : {}), rows };
  }

  /**
   * The quick test of models just added: only they are asked, the others keep what they have. A test that runs now is
   * waited for, and what is added meanwhile is tested together after it. A name that is not set up is left out.
   */
  private testAdded(names: string[]): Promise<ModelTestResult> {
    const none = (): ModelTestResult => ({ at: new Date().toISOString(), rows: [] });
    const waiting = () => {
      const cfg = this.userConfig();
      return [...this.addedModels].filter((k) => setUp(cfg, k));
    };
    for (const e of this.userConfig().endpoints) for (const m of e.models ?? []) if (!e.disabled && names.includes(m)) this.addedModels.add(`${m}@${e.name}`);
    if (!this.addedModels.size) return Promise.resolve(none());
    return (this.addedTest ??= (async () => {
      let last = none();
      // no work starts between the test that runs and this one
      this.testQueued++;
      try {
        await Promise.resolve();
        while (this.addedModels.size && !this.disposed) {
          while (this.modelTest) await this.modelTest.done;
          const only = new Set(waiting());
          this.addedModels.clear();
          if (only.size) last = await this.testModels('quick', only);
        }
        return last;
      } finally {
        this.testQueued--;
        this.addedTest = undefined;
        this.changed('status');
        this.emit('change', { topic: 'test', id: '' });
        this.pumpQueue();
      }
    })());
  }

  /** The state of a connection of the settings: asked now, and kept for the marks in the sidebar. */
  private async runCheck(kind: Connection): Promise<CheckResult> {
    const mine = (this.checkAsked[kind] = (this.checkAsked[kind] ?? 0) + 1);
    const { asked, ...r } = await this.checked(kind);
    // (its address or token changed meanwhile, or it was asked again: this is not its state any more; and one that
    // could not be asked, because the settings lack something else, says nothing of it)
    if (mine !== this.checkAsked[kind] || asked === false) return r;
    this.saveCheck(kind, r);
    this.changed('status');
    return r;
  }

  private async checked(kind: Connection): Promise<CheckResult & { asked?: false }> {
    const not = (label: string, detail: string) => ({ at: new Date().toISOString(), rows: [{ st: 'fail' as const, label, detail }], asked: false as const });
    const access = readSettingsView().access;
    const server = (kind === 'helper' ? access.helper.baseUrl : access.baseUrl).trim();
    if (!server) return not('Model server', kind === 'server' || kind === 'helper' ? 'not set' : 'not set yet – enter it first (Settings › Models)');
    let cfg: KurultayConfig;
    try {
      cfg = this.userConfig();
    } catch (e) {
      return not('Settings', errorMessage(e));
    }
    // (the helper is the last of the servers: normalizeRawConfig puts it there)
    if (kind === 'server' || kind === 'helper') return testServer(kind === 'server' ? cfg.endpoints[0]! : cfg.endpoints.at(-1)!);
    if (kind === 'jira') return testJira(cfg.jira, { fetch: this.opts.fetch });
    // the screen's test is of the GitLab address and the token: a repository is named by each Jira issue
    return kind === 'azure' ? testAzure(addressOnly(cfg.azure, 'azure'), { fetch: this.opts.fetch }) : testGitLab(addressOnly(cfg.gitlab), { fetch: this.opts.fetch });
  }

  /**
   * While the models are tested no new work starts: the test measures speeds, and work beside it
   * makes them wrong – and the work would start on models nobody knows the state of. What a person
   * asks for is refused with this reason (the window closes its boxes meanwhile); what the app
   * starts by itself (the Jira queue and watch, a folder's analysis, a turn that was queued) waits
   * with whenTested().
   */
  private notTesting(what: string): void {
    if (this.modelTest || this.testQueued) throw new Error(`the models are being tested – ${what} when the test is done (Settings › Models › Stop ends it)`);
  }

  /** What this run knows of a model and since when: the work's last word, or the last test that finished. */
  private known(key: string): { ok: boolean; at: number; slow?: boolean } | undefined {
    const at = this.tested.get(key);
    const live = this.live.get(short(key));
    if (live && live.at > (at ?? 0)) return { ok: live.ok, at: live.at, ...(live.slow ? { slow: true } : {}) };
    if (at === undefined) return undefined;
    const ok = currentRow(key, this.profileRows(), this.checks().models)?.reachable;
    return ok === undefined ? undefined : { ok, at };
  }

  /** Resolves when no model test runs (at once when none does). */
  private async whenTested(): Promise<void> {
    // (a test that waits for this one starts right when it ends: no gap for the work to slip into)
    while (this.modelTest || this.testQueued) await (this.modelTest?.done ?? Promise.resolve());
  }

  /**
   * Quick test or full probe of the models. One runs at a time: pressing the button while one runs
   * (the one of the start-up, say) waits for it – a full probe answers a quick test too; a full
   * probe asked during a quick test starts when that one ends. A quick test is stopped after
   * quickLimitMs (3 min) with a reason, and test.stop stops either. Each model's mark shows as soon as its own test
   * ends – a slow or silent model does not keep the others grey.
   */
  /** a test of the models `has` (none: of every model) answers one who asks for `asked` */
  private covers(has: ReadonlySet<string> | undefined, asked: ReadonlySet<string> | undefined): boolean {
    if (!has) return true;
    const cfg = this.userConfig();
    const keys = asked ?? new Set(cfg.endpoints.filter((e) => !e.disabled).flatMap((e) => (e.models?.length ? e.models.map((m) => `${m}@${e.name}`) : [`*@${e.name}`])));
    return [...keys].every((k) => has.has(k));
  }

  /**
   * `only`: the models to test (router keys) – the others keep the result they have; none: every model.
   */
  private async testModels(kind: 'quick' | 'full', only?: ReadonlySet<string>): Promise<ModelTestResult> {
    for (let i = 0; i < 3 && this.modelTest; i++) {
      const cur = this.modelTest;
      // (a test of only some models – one just added, say – answers only who asks for no more than them)
      if (cur.kind === 'full' || (cur.kind === kind && this.covers(cur.only, only))) return cur.done;
      this.testQueued++;
      const stops = this.testStops;
      try {
        const r = await cur.done;
        if (this.testStops !== stops) return r;
      } finally {
        this.testQueued--;
      }
    }
    if (this.modelTest) return this.modelTest.done;
    const ctl = new AbortController();
    const limit = kind === 'quick' ? (this.opts.quickLimitMs ?? 3 * 60_000) : 0;
    const timer = limit ? setTimeout(() => ctl.abort(new Error(`the quick test took more than ${limit >= 60_000 ? `${Math.round(limit / 6000) / 10} min` : `${Math.round(limit / 1000)} s`} and was stopped – a model or the server answers too slowly (see the rows that are measured)`)), limit) : undefined;
    timer?.unref?.();
    const test = { kind, only, ctl, done: undefined as unknown as Promise<ModelTestResult>, step: undefined as string | undefined, ended: new Map<string, { reachable: boolean; tps?: number; error?: string }>() };
    this.modelTest = test;
    // the marks turn grey and the boxes close for the time of the test
    this.changed('status');
    test.done = (async () => {
      await Promise.resolve();
      try {
        const all = this.userConfig();
        // only some models: each endpoint with just those of its models (one without a list is tested whole)
        const cfg = only ? { ...all, endpoints: all.endpoints.flatMap((e) => {
          if (!e.models?.length) return only.has(`*@${e.name}`) ? [e] : [];
          const models = e.models.filter((m) => only.has(`${m}@${e.name}`));
          return models.length ? [{ ...e, models }] : [];
        }) } : all;
        const bus = new EventBus();
        bus.on('event', this.track('test', 'model test', 'test'));
        // the models whose test ended before a stop: what they showed stands
        const finished = new Set<string>();
        bus.on('event', (e: KEvent) => {
          if (e.type !== 'probe.model' || !e.source || ctl.signal.aborted) return;
          finished.add(e.source);
          this.tested.set(e.source, Date.now());
          // its mark at once: green or red, with its speed or the reason
          const d = (e.data ?? {}) as { reachable?: boolean; tokensPerSec?: number; error?: string };
          test.ended.set(e.source, { reachable: d.reachable === true, ...(d.tokensPerSec ? { tps: d.tokensPerSec } : {}), ...(d.error ? { error: connectionText(d.error) } : {}) });
          this.changed('status');
        });
        const r = await testModels(cfg, kind, bus, {
          signal: ctl.signal,
          answerMs: this.opts.quickAnswerMs,
          modelMs: this.opts.quickModelMs,
          onStep: (key, step, i, n) => {
            test.step = `${short(key)}: ${step} (${i}/${n})`;
            this.emit('change', { topic: 'test', id: test.step });
          },
        });
        if (ctl.signal.aborted) {
          // a stopped test: the models it finished keep their result (their marks turn red or
          // green); the others were not tested – not "not answering"
          const done = r.rows.filter((x) => finished.has(x.key));
          if (done.length) {
            const before = this.checks().models?.rows ?? [];
            // (of the models that are still set up: a row of a removed model is not carried on)
            this.saveCheck('models', { at: r.at, rows: [...before.filter((x) => !finished.has(x.key) && (r.rows.some((y) => y.key === x.key) || (only && setUp(all, x.key)))), ...done] });
          }
          const rows = r.rows.map((x) => (finished.has(x.key) ? { ...x, ...this.sight(all, x.key, x) } : { name: x.name, key: x.key, role: x.role, reachable: false, stopped: true, notes: [] }));
          return { ...r, rows, error: errorMessage(ctl.signal.reason) };
        }
        for (const x of r.rows) this.tested.set(x.key, Date.now());
        if (only) {
          // the models not tested keep their rows (of the models still set up)
          const keep = (this.checks().models?.rows ?? []).filter((x) => !r.rows.some((y) => y.key === x.key) && setUp(all, x.key));
          const merged = { ...r, rows: [...keep, ...r.rows] };
          this.saveCheck('models', merged);
          return merged;
        }
        this.saveCheck('models', r);
        return r;
      } catch (e) {
        return { at: new Date().toISOString(), rows: [], error: ctl.signal.aborted ? errorMessage(ctl.signal.reason ?? e) : connectionText(errorMessage(e)) };
      } finally {
        clearTimeout(timer);
        this.endUsage('test');
        if (this.modelTest === test) this.modelTest = undefined;
        // what the test measured ranks the models again, for the works that go on too
        this.best = undefined;
        if (!this.closing) void this.host?.follow();
        this.changed('status');
        this.emit('change', { topic: 'test', id: '' });
        // the Jira queue waited for the test
        this.pumpQueue();
      }
    })();
    return test.done;
  }

  // ---------- projects and sessions ----------

  private projects() {
    const recent = loadState().recent.filter((r) => existsSync(r.path));
    const all = [...this.sessions.values()];
    return recent.map((r) => ({
      path: r.path,
      name: basename(r.path),
      /** a folder Kurultay made (a Jira repository's): deleting the project deletes it whole */
      managed: isInside(r.path, join(kurultayHome(), 'projects')),
      branch: branchOf(r.path),
      sessions: all
        // (the work on a merge request's comments is in Review)
        .filter((x) => x.project === r.path && !x.mr)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((x) => ({ id: x.id, title: x.title, status: this.running.has(x.id) && x.status !== 'waiting' ? 'running' : x.status, updatedAt: x.updatedAt, ...(sessionTag(x) ? { tag: sessionTag(x) } : {}), ...(x.jira ? { issue: x.jira.key } : {}) })),
    }));
  }

  private addProject(path: string) {
    const p = resolve(path);
    if (!path) throw new Error('which folder?');
    if (!existsSync(p) || !statSync(p).isDirectory()) throw new Error(`not a folder: ${path}`);
    const st = loadState();
    rememberWorkspace(st, p);
    saveState(st);
    this.changed('projects');
    return { path: p };
  }

  /**
   * Run's window, Local: a folder opened there (not yet among the projects). Its repository is the project – a folder
   * inside one stands for it – and it joins the projects (Projects, the next Run), as a folder opened anywhere in the
   * app does; never Kurultay's own copies (an issue's work tree or clone: they go with Clean).
   */
  private openLocal(path: string) {
    if (!path) throw new Error('which folder?');
    const p = resolve(path);
    if (!existsSync(p) || !statSync(p).isDirectory()) throw new Error(`not a folder: ${path}`);
    // the nearest folder with .git, from the one chosen up (spelt as the person chose it – git's own answer resolves links)
    let top: string | undefined = p;
    while (top && !existsSync(join(top, '.git'))) top = dirname(top) === top ? undefined : dirname(top);
    if (!top) throw new Error(`${basename(p) || p} is not in a git repository – Local works on a branch of its own (a work tree of the repository): open the repository's folder`);
    const cfg = this.userConfig();
    const work = resolve(activeGit(cfg).cfg.workDir ?? join(kurultayHome(), 'jira-work'));
    if (isInside(top, work)) throw new Error(`${top} is Kurultay's own copy (an issue's work tree or clone) – open your repository's folder`);
    this.addProject(top);
    const git = existsSync(join(top, '.git'));
    return { path: top, name: basename(top), git, branch: branchOf(top), remote: git ? remoteOf(top) : undefined };
  }

  /**
   * A project leaves Kurultay and its data leaves the disk: its sessions, and Kurultay's folder in
   * it (.kurultay – index, analysis, runs, the project's skills). The project's own files stay; a
   * folder Kurultay made itself (under ~/.kurultay/projects) goes whole.
   */
  private async removeProject(path: string) {
    const p = resolve(path);
    const ours = isInside(p, join(kurultayHome(), 'projects'));
    // (work on a merge request's comments goes on in its own tree – unless the repository it is a tree of goes whole)
    const sessions = [...this.sessions.values()].filter((x) => x.project === p || x.project === path || (ours && x.mr?.home === p));
    if (sessions.some((x) => this.running.has(x.id))) throw new Error('a session of this project is working – stop it first');
    for (const x of sessions.filter((y) => y.mr)) {
      const unsent = await this.mrFixes.unsent(x);
      if (unsent) throw new Error(`the work on the comments of !${x.mr!.iid} was made from this folder and is not on the server yet (${unsent}) – push it in Review, or stop fixing there first`);
    }
    if (ours && this.jira) throw new Error('the Jira work is running – stop it first');
    // a Jira issue worked on in the folder itself (In project): its conversation belongs to the issue, and the records
    // of its turns are in Kurultay's folder of the project – both stay (they went with the project: the issue lost
    // its conversation and its diffs)
    // (a folder Kurultay made goes whole, and its sessions with it)
    const issues = ours ? [] : sessions.filter((x) => x.jira);
    const failed: string[] = [];
    await this.forgetting.hold(async () => {
      for (const x of sessions.filter((y) => !issues.includes(y))) await this.dropSession(x);
      if (!existsSync(p) || issues.length) return;
      const target = ours ? p : stateDirFor(p);
      try {
        if (existsSync(target)) await removeTree(target);
      } catch (e) {
        failed.push(`${target} (${errorMessage(e).split('\n')[0].slice(0, 160)})`);
      }
    });
    // the files of the notes on its own reviews; what the notes say stays, as before
    this.forgetFiles(this.reviewNotes.dropFiles((key) => key === `local-review:${p}`));
    const st = loadState();
    st.recent = st.recent.filter((r) => r.path !== path && r.path !== p);
    saveState(st);
    this.changed('projects');
    this.changed('skills');
    return { ok: !failed.length, sessions: sessions.length - issues.length, failed, ...(issues.length ? { kept: issues.map((x) => x.jira!.key) } : {}) };
  }

  private loadSessions(): void {
    const dir = sessionsDir();
    if (!existsSync(dir)) return;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) {
      const s = readJson<SessionData>(join(dir, f));
      if (!s?.id) continue;
      // a session of an earlier version names files in the project's .kurultay folder: they are in the state folder now
      const old = join(s.project ?? '', LEGACY_STATE_DIR) + sep;
      const now = (p?: string): string | undefined => {
        if (!p || !s.project || !p.startsWith(old)) return p;
        const state = stateDirFor(s.project);
        return state + sep === old ? p : join(state, p.slice(old.length));
      };
      for (const t of s.turns ?? []) {
        t.work = now(t.work);
        if (t.result?.diffPath) t.result.diffPath = now(t.result.diffPath);
      }
      // a run that was going when the app closed did not finish
      if (s.status === 'running' || s.status === 'waiting') {
        s.status = 'stopped';
        s.question = undefined;
        const t = s.turns[s.turns.length - 1];
        if (t && !t.result) t.result = { status: 'stopped', files: [], error: 'Kurultay was closed while it worked' };
        if (t && !t.result?.files.length && !t.result?.comparing) this.leftBy(s, t);
      }
      // (also one with a turn after it, which waited for that – and one of an Auto issue that had ended, and the app was
      // gone before that was known)
      for (const t of s.turns) {
        if (!t.result && t.work && existsSync(join(t.work, 'before.tree'))) t.result = { ...(t === s.turns.at(-1) && s.status !== 'done' ? { status: s.status === 'failed' ? 'failed' : 'stopped', error: 'Kurultay was closed before it was known what it changed' } : { status: 'done' }), files: [], comparing: true };
        if (t.result?.comparing) this.leftBy(s, t);
      }
      if (s.box) this.unsent.set(s.id, s.box);
      this.sessions.set(s.id, s);
    }
  }

  private save(s: SessionData): void {
    // a session deleted while something of it was still finishing (a stopped run's last words, a
    // late answer) is not written back – its file stays deleted
    if (this.sessions.get(s.id) !== s) return;
    s.updatedAt = new Date().toISOString();
    writeJson(join(sessionsDir(), `${safe(s.id)}.json`), s);
  }

  private get(id: string): SessionData {
    const s = this.sessions.get(id);
    if (!s) throw new Error(id ? `no such session: ${id}` : 'which session?');
    return s;
  }

  private session(id: string) {
    const s = this.get(id);
    const live = this.liveLog(id);
    const turns = s.turns.map((t, i) => (live && i === s.turns.length - 1 ? { ...t, log: live.snapshot(), todos: live.todos, todoOwner: live.todoOwner } : t));
    return { ...this.sessionHead(s), turns };
  }

  /** the log of the turn that runs in a session (none runs: undefined) */
  private liveLog(id: string): WorkLog | undefined {
    return this.running.get(id)?.log ?? this.autoTurns.get(id);
  }

  /** where what a session changes is: in a work tree of Kurultay's own (a Jira issue, Fix with AI), or in the person's folder */
  private inTree(s: SessionData): boolean {
    return !!s.mr || (!!s.jira && isIssueTree(s.project, s.jira.key));
  }

  /** what the window shows of a session beside its turns */
  private sessionHead(s: SessionData) {
    const live = this.liveLog(s.id);
    const dt = this.diffTurn(s);
    const so = live ? this.streamOf(s.id) : undefined;
    const pending = this.pendingOf(s.id);
    const unsent = this.unsent.get(s.id);
    // the conversation the findings of a local review are worked on in: how many are left, and the way back to it
    const local = s.mr ? undefined : this.local.of(s.project, s.id);
    const { turns: _turns, box, wrote: _wrote, ...head } = s;
    // no turn runs, and Kurultay is at the issue's work itself: what it does (Stop is there too)
    const own = live ? undefined : this.atIt(s.jira?.key);
    const stopping = own ? own.ctl.signal.aborted : this.running.get(s.id)?.ctl.signal.aborted || (this.autoTurns.has(s.id) && !!this.jira?.ctl.signal.aborted);
    return { ...head, ...(local ? { local } : {}), running: !!live, ...(this.inTree(s) ? { tree: true } : {}), ...(own ? { doing: own.ready ? 'Handing it on' : this.inTree(s) ? 'Getting the work tree ready' : 'Getting your folder ready' } : {}), ...((live || own) && stopping ? { stopping: true } : {}), name: basename(s.project), diffTurn: dt?.id, diffComments: (s.diffComments ?? []).filter((c) => c.turn === dt?.id), ...(so ? { streaming: so.text } : {}), ...(pending.length ? { pending } : {}), ...(unsent ? { unsent } : {}), ...(box ? { boxed: true } : {}), ...this.stuckOf(s.id) };
  }

  /** The running turn of a session, with only what its log has new since the window last read it (none runs: no turn). */
  private sessionLive(id: string, have: { uid?: unknown; rev?: unknown }) {
    const s = this.get(id);
    const live = this.liveLog(id);
    const last = s.turns.at(-1);
    if (!live || !last) return { ...this.sessionHead(s), count: s.turns.length };
    const { log: _log, ...turn } = last;
    return { ...this.sessionHead(s), count: s.turns.length, turn: { ...turn, todos: live.todos, todoOwner: live.todoOwner }, log: live.changes(have) };
  }

  /** What the person wrote that waits: for the running turn to end (it is the next turn), or for the issue's work tree */
  private pendingOf(id: string): string[] {
    const live = this.running.get(id);
    return [...(this.early.get(id)?.parts ?? []), ...(live?.next?.parts ?? []), ...(live?.after?.parts ?? [])];
  }

  /**
   * What waits, as the turns it makes: all of it is one turn – but a command that ends the agent's conversation ("/clear")
   * is one of its own. With a message beside it the agent took that for its words, and it was lost, or nothing ended.
   * A turn only weighs when all of its messages are to be weighed.
   */
  private waiting(s: SessionData, w: Pick<NonNullable<LiveTurn['next']>, 'parts' | 'weigh'>): Array<{ parts: string[]; text: string; weigh: boolean }> {
    const turns: Array<{ parts: string[]; weigh: boolean }> = [];
    for (const [i, part] of w.parts.entries()) {
      const weigh = !!w.weigh?.[i];
      const last = i && !this.mayEndTalk(s, part) && !this.mayEndTalk(s, w.parts[i - 1]) ? turns.at(-1)! : undefined;
      if (last) [last.parts, last.weigh] = [[...last.parts, part], last.weigh && weigh];
      else turns.push({ parts: [part], weigh });
    }
    return turns.map((t) => ({ ...t, text: t.parts.join('\n\n') }));
  }

  /** Is this a command that ends the conversation of the session's agent ("/clear") – or one of the project with that name? */
  private mayEndTalk(s: SessionData, text: string): boolean {
    return mayEndTalk(AGENTS[agentFor(s.agent?.id ?? this.agentChoice('session'))], text);
  }

  /** … with no word behind it */
  private onlyClears(s: SessionData, text: string): boolean {
    return this.mayEndTalk(s, text) && !/\s\S/.test(text);
  }

  /** A message to wait for the turn that runs: the next turn has all that was written, in order (see `waiting`) */
  private static queue(live: LiveTurn, text: string, mode: Turn['mode'], weigh = false) {
    DesktopService.wait(live, live.ctl.signal.aborted ? 'after' : 'next', text, mode, weigh);
  }

  private static wait(live: LiveTurn, at: 'after' | 'next', text: string, mode: Turn['mode'], weigh: boolean) {
    const was = live[at];
    live[at] = { text: was ? `${was.text}\n\n${text}` : text, mode, parts: [...(was?.parts ?? []), text], weigh: [...(was?.parts ?? []).map((_, i) => !!was!.weigh?.[i]), weigh] };
  }

  /** What a stopped turn did not send, taken back into the box (once): the box asks for it. `all`: a box that is new gets what stood in the one before it, too */
  private takeUnsent(id: string, all: boolean) {
    const s = this.get(id);
    const text = (all ? s.box : this.unsent.get(id)) ?? '';
    // (kept with the session until it is sent, or taken out of the box: the app may close before)
    if (this.unsent.delete(id)) this.changed('session', id);
    return { text };
  }

  /** What the box holds now of what came back into it ('': it was sent, or taken out) */
  private setBox(id: string, text: string) {
    const s = this.get(id);
    const box = [text.trim(), this.unsent.get(id)].filter(Boolean).join('\n\n');
    if (box !== (s.box ?? '')) {
      if (box) s.box = box;
      else {
        delete s.box;
        delete s.wrote;
      }
      this.save(s);
    }
    return { ok: true };
  }

  /**
   * The answer of the running turn so far – the agent's text as it comes, shown under the turn while it works (the
   * turn's answer once it ends). None when no turn runs, or the running one has its answer already.
   */
  private streamOf(id: string): { turn: string; text: string } | undefined {
    const s = this.sessions.get(id);
    const t = s?.turns.at(-1);
    if (!s || !t || t.answer) return undefined;
    const said = this.running.has(id) ? this.running.get(id)!.said : this.autoTurns.has(id) ? this.autoSaid.get(id) : undefined;
    const text = said?.text.trim();
    return text ? { turn: t.id, text } : undefined;
  }

  private startSession(project: string, text: string, mode: Turn['mode'], model = '', agent = '') {
    if (!text.trim()) throw new Error('write what to do');
    const use = agent ? this.agentOf(agent) : undefined;
    if (!project || !existsSync(resolve(project))) throw new Error('open a project folder first');
    this.notTesting('write');
    const s = this.newSession(project, text, { ...(model ? { model } : {}), ...(use ? { agent: { id: use } } : {}) });
    this.turn(s, text.trim(), mode);
    this.changed('projects');
    return { id: s.id };
  }

  /** a session of a project with nothing said in it yet */
  private newSession(project: string, title: string, more: Partial<SessionData> = {}): SessionData {
    const root = resolve(project);
    const now = new Date().toISOString();
    const s: SessionData = { id: `${now.replace(/[:.]/g, '-').slice(0, 19)}-${randomUUID().slice(0, 6)}`, project: root, title: titleOf(title).trim().split('\n')[0].slice(0, 80), createdAt: now, updatedAt: now, status: 'running', turns: [], ...more };
    this.sessions.set(s.id, s);
    const st = loadState();
    rememberWorkspace(st, root);
    saveState(st);
    return s;
  }

  /** a session that is there still and works in this folder – one of a Jira issue: while the person works on it */
  private sessionIn(root: string, id: string | undefined): SessionData | undefined {
    const s = id ? this.sessions.get(id) : undefined;
    if (!s || resolve(s.project) !== resolve(root)) return undefined;
    return !s.jira || (readChoice(s.jira.key)?.mode === 'manual' && !this.workOver(s.jira.key)) ? s : undefined;
  }

  /**
   * The conversation the findings of a review of a folder go to: the one its change was made in – the last one whose
   * agent changed one of these files after `base` did (what it made before is in that commit) – else that of the review
   * before (`had`). One of a Jira issue only while the folder is on the issue's branch.
   */
  private async madeIn(root: string, files: string[], base: string, had?: string, stop?: AbortSignal): Promise<string | undefined> {
    const goesOn = async (id?: string): Promise<boolean> => {
      const s = this.sessionIn(root, id);
      return !!s && (!s.jira || [undefined, branchOf(root)].includes(await this.issueBranch(s.jira.key, root)));
    };
    const of = new Set(files);
    const turns = [...this.sessions.values()].filter((s) => !s.mr && resolve(s.project) === resolve(root)).flatMap((s) => s.turns.map((t) => ({ id: s.id, at: t.at, files: t.result?.applied && !t.result.discarded ? t.result.files.map((f) => f.path.replaceAll('\\', '/')).filter((f) => of.has(f)) : [] })));
    for (const t of turns.filter((x) => x.files.length).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 10)) {
      const last = (await new GitRepo(root, {}, stop).git(['log', '-1', '--format=%at', base, '--', ...t.files.slice(0, 200)], { allowFail: true })).stdout.trim();
      if (Date.parse(t.at) >= Number(last) * 1000 && (await goesOn(t.id))) return t.id;
    }
    return (await goesOn(had)) ? had : undefined;
  }

  /** Something for the agent to weigh: it only reads in that turn. While it works, it waits as any message. */
  private weigh(s: SessionData, text: string): string {
    this.notTesting('write');
    this.sendWritten(s.id, text, 'task', undefined, undefined, true);
    this.changed('session', s.id);
    this.changed('projects');
    return s.id;
  }

  /** What was done outside the conversation, written in it as a turn of its own – no model answers it; the agent is told with the next message. */
  private told(s: SessionData, o: { text: string; answer: string; note: string }): string {
    const at = new Date().toISOString();
    s.turns.push({ id: `${at.replace(/[:.]/g, '-').slice(0, 19)}-${s.turns.length + 1}`, text: o.text, mode: 'task', at, log: { kind: 'session', startedAt: Date.now(), endedAt: Date.now(), stages: [] }, todos: [], answer: o.answer, told: true });
    (s.notes ??= []).push(o.note);
    s.status = 'done';
    this.save(s);
    this.changed('session', s.id);
    this.changed('projects');
    return s.id;
  }

  /** `weigh`: the agent only reads in that turn */
  private send(id: string, text: string, mode: Turn['mode'], model?: string, agent?: string, weigh = false) {
    const s = this.get(id);
    if (!text.trim()) throw new Error('write what to do');
    if (agent && agent !== (s.agent?.id ?? agentFor(this.agentChoice('session')))) this.setAgent(id, agent);
    if (model !== undefined) this.setModel(id, model);
    const live = this.running.get(id);
    if (live) {
      // the agent cannot read it in the turn that runs (ACP has no way in): it is the next turn – shown as waiting till then
      DesktopService.queue(live, text.trim(), mode, weigh);
      this.changed('session', id);
      return { queued: true, next: true };
    }
    this.notTesting('write');
    this.turn(s, text.trim(), mode, weigh ? { weigh } : {});
    return { queued: false };
  }

  /**
   * What the person writes in a session. In the conversation of a Manual issue that is not worked on now (the app
   * opened again, a merge request opened or failed): writing in it is how it goes on – its work tree is made ready
   * again (as Run did) and the message is sent then, so Create merge request is there once more.
   */
  private sendWritten(id: string, text: string, mode: Turn['mode'], model?: string, agent?: string, weigh = false) {
    const s = this.get(id);
    const key = s.jira?.key;
    // written again while the work tree is made ready: it waits with the first one (not a turn of its own before it)
    const early = this.early.get(id);
    if (early && text.trim()) {
      early.parts.push(text.trim());
      early.weigh.push(weigh);
      this.changed('session', id);
      return { queued: true, next: false };
    }
    const live = key ? this.manualRuns.get(key) : undefined;
    // (one that was stopped, or is being handed on or closed, is not with the person any more: it is taken up again once it
    // has ended)
    const ending = live && (live.ctl.signal.aborted || live.result || (live.ready && !live.manual)) ? live : undefined;
    if (!key || this.running.has(id) || !text.trim() || readChoice(key)?.mode !== 'manual' || (live && !ending) || this.jira?.key === key) return this.send(id, text, mode, model, agent, weigh);
    if (!ending) this.reopen(key);
    const waiting = { parts: [text.trim()], weigh: [weigh] };
    this.early.set(id, waiting);
    this.changed('session', id);
    void (async () => {
      if (ending) {
        await ending.done;
        if (this.early.get(id) !== waiting) return;
        this.reopen(key);
      }
      const run = this.manualRuns.get(key);
      // until the conversation is with the person again (or the run ended: the message is not lost either way)
      while (run && !run.manual && !run.result && this.early.get(id) === waiting) await sleep(100);
      // stopped meanwhile: it is not sent, it is in the box again (unwait)
      if (this.early.get(id) !== waiting) return;
      // (nothing starts any more while the app closes)
      if (this.closing) return this.unwait(id);
      this.early.delete(id);
      const busy = this.running.get(id);
      if (busy) {
        for (const [i, part] of waiting.parts.entries()) DesktopService.queue(busy, part, mode, waiting.weigh[i]);
        this.changed('session', id);
      } else for (const w of this.waiting(this.get(id), waiting)) this.send(id, w.text, mode, model, agent, w.weigh);
    })().catch(() => {
      // (it could not be sent – the models are being tested, say: what was written is not lost)
      if (this.early.get(id) === waiting) this.early.delete(id);
      this.intoBox(id, waiting.parts);
    });
    return { queued: true, next: false };
  }

  /**
   * The work of a Manual issue is taken up again: its work tree is made ready. The person `written` in it: what is new on
   * the issue goes along – or it is only to be `handed` on: nothing is said in it.
   */
  private reopen(key: string, why: 'written' | 'handed' = 'written'): void {
    this.reopened.set(key, why);
    try {
      this.jiraRun(key);
    } catch (e) {
      this.reopened.delete(key);
      throw e;
    }
  }

  /** What was written and is not sent goes back into the box, as it was written */
  private intoBox(id: string, parts: string[]): void {
    const text = parts.join('\n\n');
    const add = (had: string | undefined) => (had ? `${had}\n\n${text}` : text);
    this.unsent.set(id, add(this.unsent.get(id)));
    // (kept with the session: the app may be closing)
    const s = this.sessions.get(id);
    if (s) {
      s.box = add(s.box);
      s.wrote = [...(s.wrote ?? []), ...parts];
      this.save(s);
    }
    this.changed('session', id);
  }

  /** Stop, while a message waits for the issue's work tree: it is not sent */
  private unwait(id: string): void {
    const waiting = this.early.get(id);
    if (!waiting) return;
    this.early.delete(id);
    this.intoBox(id, waiting.parts);
  }

  /** The run of a Manual issue while Kurultay itself is at it: its work tree is made ready, or the work is handed on */
  private atIt(key: string | undefined): NonNullable<DesktopService['jira']> | undefined {
    const run = key ? this.manualRuns.get(key) : undefined;
    return run && !run.manual && !run.result ? run : undefined;
  }

  /** A bundled agent by its id, one that is in the package. */
  private agentOf(agent: string): AgentId {
    if (!isAgentId(agent)) throw new Error(`no such agent: ${agent} – one of ${AGENT_IDS.join(', ')}`);
    // being unpacked (the first start): the work waits for it – the message is not turned away
    if (!agentAvailable(agent, this.opts.agentsPackage ?? PKG_ROOT)) throw new Error(`${AGENTS[agent].title} is not in the package`);
    return agent;
  }

  /**
   * The agent of a session (from the next turn on): the new one starts its own conversation and is
   * told once what was said before; the old one's process for this session is ended. Not while a
   * turn runs – the agent working on it keeps it to the end.
   */
  private setAgent(id: string, agent: string) {
    const s = this.get(id);
    const next = this.agentOf(agent);
    const now = s.agent?.id ?? agentFor(this.agentChoice('session'));
    if (next === now) return { agent: next };
    if (this.running.has(id)) throw new Error('the agent can be changed when the turn ends – or stop it first');
    // the other agent's process of this session is not needed any more (a different agent: nothing waits for it)
    const over = this.talkOf(s);
    if (s.agent && isAgentId(s.agent.id)) void (this.host?.end(s.agent.id, `session:${s.id}`) ?? Promise.resolve()).catch(() => undefined).then(() => this.forgetTalks(over));
    s.agent = { id: next };
    this.save(s);
    this.changed('session', id);
    return { agent: next };
  }

  /** The model of a session: a model name, or '' for the best model (used from the next turn on). */
  private setModel(id: string, model: string) {
    const s = this.get(id);
    // the conversation of a Jira issue: the issue's model from now on (its panel shows it, Auto goes on with it)
    if (s.jira && (s.model ?? '') !== model) saveModel(s.jira.key, model || AUTO_MODEL);
    if (model) s.model = model;
    else delete s.model;
    this.save(s);
    this.changed('session', id);
    return { model: s.model ?? '' };
  }

  // ---------- models: who uses which (the Jira work's too – works share models) ----------

  /** Count the model requests of one owner (a session, the Jira work, a test) for the usage bars. */
  private track(owner: string, label: string | (() => string), kind: 'jira' | 'session' | 'test'): (e: KEvent) => void {
    return (e) => {
      this.noteSight(e);
      if (!e.source || (e.type !== 'llm.request' && e.type !== 'llm.response' && e.type !== 'llm.error')) return;
      let u = this.usage.get(owner);
      const name = typeof label === 'function' ? label() : label;
      if (!u) this.usage.set(owner, (u = { label: name, kind, models: new Map() }));
      u.label = name;
      const m = short(e.source);
      if (kind !== 'test') this.noteLive(m, e);
      const n = (u.models.get(m) ?? 0) + (e.type === 'llm.request' ? 1 : -1);
      if (n > 0) u.models.set(m, n);
      else u.models.delete(m);
      this.changed('usage', '', 400);
    };
  }

  /**
   * An answer marks the model as answering; a request that failed for a reason of the model or its
   * server (no answer in time, no connection, a refused key, an unknown model, a server error that
   * is not tried again) marks it as not answering. A rate limit is an answer: the model is there.
   */
  private noteLive(model: string, e: KEvent): void {
    const d = (e.data ?? {}) as { kind?: string; retry?: boolean; via?: string };
    let next: { ok: boolean; at: number; error?: string; slow?: boolean } | undefined;
    if (e.type === 'llm.response') next = { ok: true, at: Date.now() };
    else if (e.type === 'llm.error' && (['timeout', 'auth', 'not_found'].includes(d.kind ?? '') || (['network', 'server'].includes(d.kind ?? '') && d.retry === false))) {
      const text = e.message ?? d.kind ?? 'failed';
      const conn = connectionText(text);
      // (an agent's request that waited too long: the server may only be busy – the other works go on using it)
      next = { ok: false, at: Date.now(), error: conn === text ? httpText(text) : conn, ...(d.kind === 'timeout' && d.via === 'gateway' ? { slow: true } : {}) };
    }
    if (!next) return;
    const was = this.live.get(model);
    this.live.set(model, next);
    if (was?.ok !== next.ok) this.changed('status');
  }

  private endUsage(owner: string): void {
    if (this.usage.delete(owner)) this.changed('usage', '', 400);
  }

  /** How busy a model is: requests in flight from every run of the app, of its parallel capacity. */
  private usageOf(model: string, cfg?: KurultayConfig) {
    let active = 0;
    const by: string[] = [];
    for (const u of this.usage.values()) {
      const n = u.models.get(model) ?? 0;
      if (n) {
        active += n;
        by.push(u.label);
      }
    }
    const prof = loadProfile()?.models.find((m) => m.model === model);
    const ep = cfg?.endpoints.find((e) => (e.models ?? []).includes(model));
    const capacity = Math.max(1, prof?.maxConcurrency || ep?.maxConcurrency || 1);
    // the model's highest speed is 100 %: the measured one (the profile, else the last quick test)
    // or a higher one seen since, over every request of the app – how much of it the model gives
    // now; without a measurement, requests in flight
    const live = tokensPerSecond(model);
    const measured = this.peakOf(model, live, prof?.tokensPerSec || this.checks().models?.rows.find((r) => short(r.key) === model)?.tokensPerSec || 0);
    const pct = measured > 0 ? Math.min(100, Math.round((live / measured) * 100)) : Math.min(100, Math.round((active / capacity) * 100));
    return { active, capacity, pct, by, tps: Math.round(live), measured: measured > 0 ? Math.round(measured) : undefined };
  }

  /**
   * The highest speed of a model: its measurement, or the highest the app has seen since (several
   * requests at once give more than the one-stream measurement). Kept in checks.json, written at
   * most every 10 s.
   */
  private peakOf(model: string, live: number, measured: number): number {
    if (!this.peaks) {
      // speedPeaks: kept since answers in one piece are spread over their request (the peaks of before were bursts)
      this.peaks = this.checks().speedPeaks ?? {};
      this.savedPeaks = { ...this.peaks };
    }
    const best = Math.max(this.peaks[model] ?? 0, measured);
    if (live <= best) return best;
    const saved = this.savedPeaks[model] ?? 0;
    this.peaks[model] = live;
    // a clearly higher speed is kept at once; small rises at most every 10 s – and the last one is
    // written when the 10 s are over, so it is not lost when nothing comes after it
    const save = () => {
      this.peaksSavedAt = Date.now();
      this.savedPeaks = { ...this.peaks };
      writeJson(checksFile(), { ...this.checks(), speedPeaks: this.peaks });
    };
    if (live > saved * 1.1 || Date.now() - this.peaksSavedAt > 10_000) save();
    else if (!this.peaksTimer) {
      this.peaksTimer = setTimeout(() => {
        this.peaksTimer = undefined;
        save();
      }, Math.max(0, 10_000 - (Date.now() - this.peaksSavedAt)));
      this.peaksTimer.unref?.();
    }
    return live;
  }

  /** The model the Jira work runs on now: its agent's model, or – before the agent starts – the best one. */
  private jiraModel(): string | undefined {
    if (!this.jira) return undefined;
    // worked on with the person (manual): the conversation takes its model as any session – none is kept
    if (this.jira.key && readChoice(this.jira.key)?.mode === 'manual') return undefined;
    return this.jira.model ?? this.issueModel(this.jira.key) ?? this.bestModel();
  }

  /**
   * What Auto takes now: of the coders of the configuration (best first by the measured profile), the one the fewest
   * other works use (`used`: router key → the works on it).
   */
  private bestModel(used: ReadonlyMap<string, readonly unknown[]> = new Map()): string | undefined {
    return leastUsed(this.rankedModels(), (m) => m.key, used)?.model;
  }

  /** the coders of the configuration, best first by the measured profile */
  private rankedModels(): Array<{ key: string; model: string }> {
    if (this.best && Date.now() - this.best.at < 30_000) return this.best.ranked;
    let ranked: Array<{ key: string; model: string }> = [];
    try {
      const cfg = this.userConfig();
      const router = new Router(cfg);
      const eps = cfg.endpoints.filter((e) => !e.disabled);
      const profile = (loadProfile()?.models ?? []).filter((m) => m.reachable && eps.some((e) => e.name === m.endpoint && (!e.models?.length || e.models.includes(m.model))));
      router.register(profile.length ? profile : eps.flatMap((e) => (e.models ?? []).map((m) => defaultCapabilities(m, e.name))));
      ranked = router.rank('coder').map((h) => ({ key: h.caps.key, model: h.caps.model }));
    } catch {
      /* not configured */
    }
    this.best = { at: Date.now(), ranked };
    return ranked;
  }

  /** Models for the picker of a session: performance, usage, and which one the Jira work keeps. */
  private modelList() {
    let cfg: KurultayConfig;
    try {
      cfg = this.userConfig();
    } catch {
      return { models: [], jiraModel: undefined, best: undefined };
    }
    const rows = this.profileRows();
    const quick = this.checks().models;
    const jm = this.jiraModel();
    const held = this.host?.held() ?? new Map<string, string[]>();
    const models = cfg.endpoints
      .filter((e) => !e.disabled && !e.rolesOnly)
      .flatMap((e) => (e.models ?? []).map((m) => `${m}@${e.name}`))
      .map((key) => {
        const r = currentRow(key, rows, quick);
        const name = short(key);
        return { name, key, role: modelRole(cfg, key), reachable: r?.reachable, ttftMs: r?.ttftMs, tokensPerSec: r?.tokensPerSec, nativeTools: r?.nativeTools, ...this.sight(cfg, key, r), editFormat: r?.editFormat, contextWindow: r?.contextWindow, usage: this.usageOf(name, cfg), jira: jm === name ? this.jira?.key ?? 'Jira' : undefined, ...(held.has(key) ? { works: held.get(key)!.map((w) => this.workName(w)) } : {}) };
      });
    return { models, jiraModel: jm, jiraKey: this.jira?.key, best: this.bestModel(held) };
  }

  /** does a model see pictures: the settings say so, else the test – undefined: nobody knows yet */
  private sees(cfg: KurultayConfig, key: string, row = currentRow(key, this.profileRows(), this.checks().models)): boolean | undefined {
    return (cfg.models[key] ?? cfg.models[short(key)])?.images ?? row?.images;
  }

  /** … with why it does not, in words; `tried`: a picture is given to it all the same (its server may take one now) */
  private sight(cfg: KurultayConfig, key: string, row: ModelRow | undefined): { images?: boolean; unseeing?: { why: string; tried?: boolean } } {
    const images = this.sees(cfg, key, row);
    const told = (cfg.models[key] ?? cfg.models[short(key)])?.images === false;
    const why = images !== false ? '' : told ? 'the settings say so (images)' : blindReason(row?.blind);
    return { images, ...(why ? { unseeing: { why, ...(!told && row?.blind?.why === 'refused' ? { tried: true } : {}) } } : {}) };
  }

  /** what the tests found about seeing, for a router made from the settings and the full test alone */
  private addSight(router: Router): void {
    const [rows, quick] = [this.profileRows(), this.checks().models];
    for (const h of router.list()) {
      const row = currentRow(h.caps.key, rows, quick);
      if (h.override.images !== undefined || row?.images === undefined) continue;
      h.caps.images = row.images;
      h.caps.blind = row.blind;
    }
  }

  /**
   * A model's server refused a picture and nobody knew, or took one after it had refused them: known from now on (the
   * next test looks again).
   */
  private noteSight(e: KEvent): void {
    if (e.type !== 'llm.blind' && e.type !== 'llm.sees') return;
    const c = this.checks();
    const row = c.models?.rows.find((r) => r.key === e.source);
    const sees = e.type === 'llm.sees';
    const blind = sees ? undefined : (e.data as unknown as Blindness);
    if (!row || (row.images === sees && row.blind?.said === blind?.said)) return;
    Object.assign(row, { images: sees, blind, sightAt: new Date().toISOString() });
    writeJson(checksFile(), c);
    this.changed('status');
  }

  private stopSession(id: string) {
    // the conversation of an Auto Jira issue: Stop stops the issue's work
    if (this.autoTurns.has(id)) return this.jiraStop(this.sessions.get(id)?.jira?.key);
    // what waits for the issue's work tree is not sent
    this.unwait(id);
    const live = this.running.get(id);
    if (!live) {
      // the issue's work tree is being made ready again (a message was written, or Run): that stops
      const key = this.sessions.get(id)?.jira?.key;
      return this.atIt(key) ? this.jiraStop(key) : { ok: false };
    }
    if (live.ctl.signal.aborted) return { ok: true };
    live.ctl.abort(new Error('stopped by you'));
    // seen at once: the turn may need a few seconds to end (the agent is given 5 s, what it changed is compared)
    this.changed('session', id);
    this.changed('projects');
    return { ok: true };
  }

  /** The last turn of a session whose changes are still in the folder – one that changed only files that cannot be put back (`unkept`) is not in the way of those before it. */
  private discardable(s: SessionData): Turn | undefined {
    const applied = [...s.turns].reverse().filter((t) => t.result?.applied && t.result.files.length && !t.result.discarded);
    return applied.find((t) => t.result!.files.some((f) => !f.unkept)) ?? applied[0];
  }

  /**
   * Discard: the files the last task changed are put back as they were before it, the ones it made
   * are removed. A file the person changed after the task is not touched without being asked:
   * mode "ask" names them (nothing is done), "keep" leaves them, "all" puts them back too.
   */
  private discard(id: string, mode: 'ask' | 'keep' | 'all') {
    const s = this.get(id);
    if (this.running.has(id)) throw new Error('the session is working – stop it first');
    // (the turn that was stopped last is not known yet: the one before it would go, and be counted as its change)
    this.notCompared(s.project);
    const t = this.discardable(s);
    if (!t?.work) throw new Error('there are no changes to discard');
    const file = this.checkpointOf(t);
    const cp = file ? readCheckpoint(file) : undefined;
    if (!file || !cp) throw new Error('what the files were before this task is no longer kept – it cannot be discarded');
    const lost = t.result!.files.filter((f) => f.unkept).map((f) => f.path);
    if (lost.length && lost.length === t.result!.files.length) throw new Error(`Discard cannot put ${lost.length === 1 ? `${lost[0]} back: what was in it is` : `these ${lost.length} files back: what was in them is`} not kept (binary, or too large)`);
    const changedSince = modifiedSince(s.project, cp);
    if (changedSince.length && mode === 'ask') return { ok: false, changedSince };
    const r = rewindCheckpoint(s.project, file, { force: mode === 'all' });
    // a file that could not be written (open in another program): the turn stays discardable – the next try finishes it
    if (r.failed.length) throw new Error(`${plural(r.restored.length, 'file')} put back, but ${r.failed.map((f) => `${f.path} (${f.why})`).join(', ')} could not be written – close what has ${r.failed.length === 1 ? 'it' : 'them'} open and press Discard again`);
    t.result!.discarded = { at: new Date().toISOString(), restored: r.restored.length, kept: r.skipped, ...(lost.length ? { lost } : {}) };
    // the agent hears of it with the next message: the conversation still shows the change being made
    const n = s.turns.indexOf(t) + 1;
    s.notes = [...(s.notes ?? []), discardNote(n, spelled(t.text), r.restored, r.skipped, lost)];
    t.result!.applied = false;
    const log = WorkLog.from(t.log);
    log.step('warn', `discarded – ${plural(r.restored.length, 'file')} put back as ${r.restored.length === 1 ? 'it was' : 'they were'} before this task`, [...r.restored, ...r.skipped.map((p) => `! ${p} – left as it is: you changed it after the task`), ...lost.slice(0, 200).map((p) => `! ${p} – not put back: what was in it is not kept (binary, or too large)`)], { stage: 'apply' });
    log.end('apply', 'done', 'discarded');
    t.log = log.snapshot();
    this.save(s);
    this.changed('session', s.id);
    this.changed('projects');
    return { ok: true, restored: r.restored, kept: r.skipped, ...(lost.length ? { lost } : {}) };
  }

  /** The checkpoint of a turn's work (none: it changed nothing, or it was cut off before it could write one). */
  private checkpointOf(t: Turn): string | undefined {
    if (!t.work) return undefined;
    const file = join(t.work, 'checkpoint.json');
    return existsSync(file) ? file : undefined;
  }

  /** What a turn that did not come to its end left in the folder (stopped, failed, or the app closed). */
  private leftBy(s: SessionData, t: Turn): void {
    if (!t.work || t.mode !== 'task') return;
    // a ready-made agent's turn: the folder as it was before it is in the private record – compared now
    const tree = join(t.work, 'before.tree');
    if (existsSync(tree) && !existsSync(join(t.work, 'checkpoint.json'))) {
      void this.recoverTurn(s, t, readFileSync(tree, 'utf8').trim());
      return;
    }
    if (t.result?.comparing) delete t.result.comparing;
    const diffPath = join(t.work, 'changes.diff');
    const files = existsSync(diffPath) && existsSync(join(t.work, 'checkpoint.json')) ? diffFiles(readDiff(diffPath)) : [];
    if (!files.length) return;
    t.result = { ...(t.result ?? { status: 'stopped' }), files, applied: true, diffPath };
  }

  // ---------- comments on lines of a change (a plan is answered in the conversation: no buttons of its own) ----------

  /** the turn View diff shows: the last one whose changes were recorded */
  private diffTurn(s: SessionData): Turn | undefined {
    return [...s.turns].reverse().find((x) => x.result?.diffPath);
  }

  /** A comment on a line of the last changes ('' deletes it). */
  private diffComment(id: string, c: Omit<DiffComment, 'turn'>) {
    const s = this.get(id);
    const t = this.diffTurn(s);
    if (!t) throw new Error('there are no changes to comment on');
    if (!c.path.trim()) throw new Error('which file?');
    if (!Number.isInteger(c.line) || c.line < 1) throw new Error('which line?');
    const diff = existsSync(t.result!.diffPath!) ? readFileSync(t.result!.diffPath!, 'utf8') : '';
    const esc = c.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!new RegExp(`^(\\+\\+\\+ (b/)?|--- (a/)?|diff --git a/.* b/)${esc}\\s*$`, 'm').test(diff)) throw new Error(`${c.path} is not in these changes`);
    const body = c.text.trim();
    if (body.length > 4000) throw new Error('the comment is too long (4000 characters at most)');
    const same = (x: DiffComment) => x.turn === t.id && x.path === c.path && x.line === c.line && x.side === c.side;
    // the comments of older changes are of code that changed since: dropped
    const rest = (s.diffComments ?? []).filter((x) => x.turn === t.id && !same(x));
    s.diffComments = body ? [...rest, { turn: t.id, path: c.path, line: c.line, side: c.side, code: c.code.slice(0, 400), text: body }] : rest;
    if (!s.diffComments.length) delete s.diffComments;
    this.save(s);
    this.changed('session', id);
    return { comments: s.diffComments ?? [] };
  }

  /** The comments on the last changes, to the agent as one message (the next turn while it works). */
  private sendDiffComments(id: string) {
    const s = this.get(id);
    const t = this.diffTurn(s);
    const mine = (s.diffComments ?? []).filter((x) => x.turn === t?.id);
    if (!t || !mine.length) throw new Error('no comment to send');
    if (t.result?.discarded || !t.result?.applied) throw new Error('these changes are not in the folder any more (discarded) – the comments are about code that is gone');
    s.notes = [...(s.notes ?? []), SAME_LANGUAGE];
    const r = this.send(id, diffCommentsMessage(mine), 'task');
    delete s.diffComments;
    this.save(s);
    this.changed('session', id);
    return { ...r, sent: mine.length };
  }

  private clearDiffComments(id: string) {
    const s = this.get(id);
    delete s.diffComments;
    this.save(s);
    this.changed('session', id);
    return { ok: true };
  }

  // ---------- the Git panel ----------

  /** a project folder of the app (one the sessions use, or one opened) */
  private gitRoot(project: string): string {
    if (!project.trim()) throw new Error('which project?');
    const root = resolve(project);
    if (!existsSync(root)) throw new Error(`the folder ${root} does not exist`);
    return root;
  }

  /**
   * The branch of an issue worked on In project – in the person's folder, which they switch to other branches for other
   * work: the one the work was last done on, the one they gave it, the issue's own once it is made, else the one it
   * started on. None for a work tree (nobody else's work is in it), and while its agent works (a branch may be made just
   * now).
   */
  private async issueBranch(key: string, root: string, refs = new Refs(root)): Promise<string | undefined> {
    const file = this.issueState();
    const src = file.choices?.[key]?.source;
    if (src?.kind !== 'local' || !src.inPlace || resolve(src.dir) !== resolve(root)) return undefined;
    const manual = this.manualRuns.get(key);
    if (this.jira?.key === key || (manual && (!manual.manual || this.running.has(manual.manual.session)))) return undefined;
    return this.branchOfWork(key, root, refs);
  }

  private async branchOfWork(key: string, root: string, refs = new Refs(root)): Promise<string | undefined> {
    const file = this.issueState();
    const st = file.issues[key] as (IssueStateFile['issues'][string] & { localTarget?: string; pushed?: unknown }) | undefined;
    const choice = file.choices?.[key];
    const here = async (b?: string) => (b && (await refs.has(`refs/heads/${b}`)) ? b : undefined);
    // (the name is planned before the branch is made – a work that ended with a merge request had it, also when it is
    // deleted now; the merge request of an earlier work says nothing of the one that goes on)
    const ended = !!st?.mr && !st.pushed && (st.status === 'merge-request' || st.status === 'merged');
    const [on, given, own] = [await here(choice?.on), await here(choice?.named), ended ? st.branch : await here(st?.branch)];
    if (choice?.mode !== 'manual') return own ?? on ?? st?.localTarget;
    // the folder is on one of them: the work goes on there. Else the last one – the branch it started from, or one others
    // share, only when nothing else is known
    const now = branchOf(root);
    return [on, given, own].find((b) => b && b === now) ?? (sharedBranch(on, st?.localTarget) ? undefined : on) ?? given ?? own ?? on ?? st?.localTarget;
  }

  /** In project: the branch the folder is on now is the one the issue is worked on (an agent or the person made it for it) */
  private keepWorkBranch(key: string, root: string): void {
    const choice = readChoice(key);
    if (choice?.source.kind !== 'local' || !choice.source.inPlace || resolve(choice.source.dir) !== resolve(root)) return;
    const on = branchOf(root);
    if (on && on !== choice.on) saveChoice(key, { ...choice, on });
  }

  /**
   * A message in the conversation of an issue worked on In project, the person's folder on another branch meanwhile (their
   * other work): the folder goes back to the issue's branch first – the agent went on with the other work there. git
   * refuses when a change would be lost: the turn ends with what it says. Returns the branches there are before the
   * turn: one made in it is the issue's from then on.
   */
  private async backToIssue(s: SessionData, root: string, log: WorkLog, signal: AbortSignal): Promise<string[] | undefined> {
    const key = s.jira?.key;
    const src = key ? readChoice(key)?.source : undefined;
    if (!key || src?.kind !== 'local' || !src.inPlace || resolve(src.dir) !== resolve(root)) return undefined;
    const { branches } = await gitBranches(root);
    const want = await this.branchOfWork(key, root);
    const on = branchOf(root);
    if (!want || !on || on === want || !branches.includes(want)) return branches;
    // (the turn was stopped while git was asked: the folder stays as it is)
    signal.throwIfAborted();
    await gitCheckout(root, want);
    log.step('info', `your folder was on ${on} – switched to ${want}, where ${key} is worked on`, [], { stage: 'agent' });
    (s.notes ??= []).push(otherWorkNote(key, on, want));
    this.changed('projects');
    return branches;
  }

  /** a session works in this folder now (its agent writes there) */
  private worksIn(root: string): boolean {
    return [...this.running.keys()].some((id) => resolve(this.sessions.get(id)?.project ?? '') === resolve(root));
  }

  /** Nothing of a stopped turn goes on in the folder: what is changed there meanwhile would be counted as that turn's work. */
  private notCompared(root: string): void {
    const busy = this.folderBusy.get(resolve(root));
    if (busy) throw new Error(`${busy} – try again in a moment`);
  }

  /** nothing changes a repository while a session works in its folder (its agent writes there), or its stopped turn is still compared */
  private folderFree(root: string): void {
    if (this.worksIn(root)) throw new Error('a session works in this folder now – wait until it is done');
    this.notCompared(root);
  }

  /** a change of the repository */
  private async gitRun<T>(project: string, fn: (root: string) => Promise<T>, who: WorkOwner = {}): Promise<T> {
    const root = this.gitRoot(project);
    this.folderFree(root);
    const r = await fn(root);
    // a branch made or chosen beside an issue: the issue is worked on there from now on
    const issue = who.issue ?? this.sessions.get(who.session ?? '')?.jira?.key;
    if (issue) this.keepWorkBranch(issue, root);
    this.changed('projects');
    return r;
  }

  /** a change of the repository, and how the work stands after it */
  private async gitDo<T>(project: string, fn: (root: string) => Promise<T>, who: WorkOwner = {}) {
    const r = await this.gitRun(project, fn, who);
    return { ok: true, ...(r && typeof r === 'object' ? r : {}), status: await this.gitView(project, who) };
  }

  // ---------- one flow for Commit, Push and Create merge request (work-flow.ts) ----------

  /** the Git panel's look: the repository, and what the buttons of the work in it do now */
  private async gitView(project: string, who: WorkOwner): Promise<GitStatus & { flow?: WorkFlow }> {
    const { st, work } = await this.workIn(project, who);
    return work ? { ...st, flow: work.flow } : st;
  }

  /**
   * The work done in a folder – a project session's, a Jira issue's, a merge request's being fixed: its branch, where
   * it goes, what is not on the server, its merge request. None: no repository, or the folder is on another branch now.
   */
  private async workIn(project: string, who: WorkOwner): Promise<{ st: GitStatus; work?: Work }> {
    const root = this.gitRoot(project);
    const s = this.sessions.get(who.session ?? '');
    const key = who.issue ?? s?.jira?.key;
    const refs = s?.mr && !key ? new Refs(root) : this.refsAround(root, key);
    const read = gitStatus(root);
    const other = key ? await this.issueBranch(key, root, refs) : undefined;
    const st = other ? await gitStatusOf(root, other, read) : await read;
    if (!st.repo || st.away) return { st };
    const { kind } = this.gitServer();
    const word = requestName(kind);
    const on = st.branch;
    const remote = mainRemote(st.remotes);
    const from = st.url;
    const noServer = this.foreign(from, !!key);
    // `at`: the branch whose commits count, when the person was not asked yet
    const make = async (w: Omit<Work, 'root' | 'st' | 'remote' | 'flow' | 'commits' | 'unsent' | 'pushed'>, more: Partial<WorkFacts> = {}, at?: string): Promise<{ st: GitStatus; work: Work }> => {
      // (not asked yet, and it can stay on a branch of its own: where the merge request goes comes of the answer, too)
      const either = !w.branch && !w.stay ? w.homeInto : undefined;
      const c = w.fix ? await this.mrFixes.counts(root, w.fix) : await workCounts(root, st, { branch: w.branch ?? at, into: either ?? w.stay ?? w.into, stay: !!w.stay, start: w.start, home: w.home === at ? undefined : w.home }, refs);
      const facts: WorkFacts = {
        word, remote: st.remotes.length > 0, pushed: c.pushed, commits: c.commits, unsent: c.unsent,
        // (a merge request that is open says itself where it goes: nothing is guessed)
        ...(w.branch ? { branch: w.branch } : {}), ...(w.stay ? { stay: w.stay } : {}), ...(w.mr ? { ...(w.mr.into ? { into: w.mr.into } : {}), mr: { label: w.mr.label, url: w.mr.url, ...(w.mr.id ? { id: w.mr.id } : {}) } } : w.into && !either ? { into: w.into } : {}),
        ...(this.handing.has(root) ? { opening: true } : {}), ...(noServer ? { noServer } : {}), ...more,
      };
      return { st, work: { root, st, remote, ...w, commits: c.commits, unsent: c.unsent, pushed: c.pushed, flow: flowOf(facts) } };
    };
    // the branch the open merge request goes into: the commits count against it, not against the one a work here would go
    // into – once it is fetched
    const here = async (mr?: Work['mr']) => (mr?.into && (await refs.has(`refs/remotes/${remote}/${mr.into}`)) ? mr.into : undefined);
    if (s?.mr && !key) {
      const { answers, ...left } = this.mrFixes.decided(s.id);
      const into = this.reviews.openAt(s.mr.webUrl)?.targetBranch ?? s.mr.target;
      return make({ session: s, fix: s.mr, tree: true, branch: s.mr.branch, into, mr: { label: `!${s.mr.iid}`, url: s.mr.webUrl, id: s.mr.id, into } }, { review: { answers: answers.length, ...left } });
    }
    if (key) {
      const is = this.issueRecord(key);
      const choice = readChoice(key);
      const src = choice?.source;
      const tree = !(src?.kind === 'local' && src.inPlace);
      const manual = choice?.mode === 'manual';
      // the branch the work started from
      const began = tree ? is?.target ?? (src?.kind === 'git' ? src.target : undefined) ?? is?.localTarget : is?.localTarget;
      // its merge request is of its branch: a work tree on another one now goes on without it
      const open = this.openMr(key) && (!on || on === is?.branch);
      // where the work is: on the branch checked out – a work tree that let go of its own (its merge request was opened)
      // still has it – else on none yet, at the commit it started from
      const letGo = !on && tree && is?.branch && (open || (!(choice?.stay === began && choice?.named === began) && (await refs.has(`refs/heads/${is.branch}`)))) ? is.branch : undefined;
      const at = on ?? letGo ?? began;
      // the branch it started from, or another one others share: not its own
      const base = !at || at === began || sharedBranch(at);
      // begun on a branch that others do not share: a merge request goes from it, not only into it – In project, where the
      // person has it, staying on it makes it the work's branch
      // (a clone starts from a branch of the server)
      const usual = src?.kind === 'local' && st.remotes.length && [at, began].some((b) => b && !sharedBranch(b)) ? await this.usualTarget(refs, remote) : undefined;
      const beyond = (b?: string) => (b && !sharedBranch(b) && usual !== b ? usual : undefined);
      // (a branch that is not on the server takes no merge request)
      const goes = async (b?: string) => choice?.into ?? (beyond(b) && !(await refs.has(`refs/remotes/${remote}/${b}`)) ? beyond(b) : b);
      const homeOf = async (b?: string): Promise<Pick<Work, 'home' | 'homeOwn' | 'homeInto' | 'homeMade'>> => {
        if (b && b !== began && !sharedBranch(b)) return { home: b, homeOwn: true, homeInto: await goes(began), homeMade: true };
        return { home: b, ...(!tree && beyond(b) ? { homeOwn: true, homeInto: beyond(b) } : {}) };
      };
      // the person was asked: the commits stay where they are, or go on a branch of their own (Auto makes one by itself;
      // v0.5.38 kept the one given to a work tree as `on`)
      const chosen = base ? !!at && choice?.stay === at : !manual || (choice.named ?? (tree ? choice.on : undefined)) === at;
      const home = await homeOf(base || !chosen ? at : choice?.named === at ? choice?.from ?? at : began);
      const stayed = base && !!home.homeOwn && (chosen || (open && is?.branch === at));
      const branch = stayed || (!base && chosen) ? at : undefined;
      const stay = base && chosen && !stayed ? at : undefined;
      const live = this.manualRuns.get(key);
      const begun = manual && (!!live?.manual || (!live && !!is && ['working', 'waiting', 'failed'].includes(is.status)));
      const start = this.workStart(key);
      const wanted = stayed ? choice?.into ?? beyond(at) : await goes(base ? at : began);
      // (also one somebody opened on the server, from the Review list: Finish writes its link on the issue)
      const mr = open ? { label: mrLabel(is!.mr!, word), url: is!.mr!, into: this.reviews.openAt(is!.mr!)?.targetBranch ?? is!.mrInto } : at && !noServer && (branch || home.homeOwn) ? this.openRequestOf(root, from, at, wanted) : undefined;
      const real = await here(mr);
      const into = stay ?? real ?? wanted;
      return make({ key, ...(s ? { session: s } : {}), tree, branch, stay, ...home, ...(real && home.homeInto && home.home === at ? { homeInto: real } : {}), into, ...(start ? { start } : {}), ...(mr ? { mr } : {}) }, {
        ...(!on && !tree ? { nowhere: true } : {}),
        ...(choice?.mode !== 'manual' ? { auto: true } : {}),
        ...(begun ? { finish: true } : {}),
        ...(letGo && !branch ? { at: letGo } : {}),
      }, base ? undefined : at);
    }
    const usual = await this.usualTarget(refs, st.remotes.find((r) => st.upstream?.startsWith(`${r}/`)) ?? remote);
    // a branch others share is nobody's own; on any branch the person is asked at the first commit of the session – on
    // another one again
    const shared = !!on && sharedBranch(on, usual);
    const given = s?.branch ?? (s?.stay ? { name: s.stay } : undefined);
    const chosen = !!on && given?.name === on;
    const note = on && !shared ? branchNote(root, on) : {};
    const wanted = note.into ?? (usual === on ? undefined : usual);
    const mr = on && !shared && !noServer ? this.openRequestOf(root, from, on, wanted, note) : undefined;
    const goes = shared ? on : (await here(mr)) ?? wanted;
    // (the branch it was made from in the window: the commits can go back to it)
    const home = (chosen && !shared && given?.from) || on;
    const homeInto = !home || sharedBranch(home, usual) ? undefined : home === on ? goes : branchNote(root, home).into ?? usual;
    return make({
      ...(s ? { session: s } : {}), tree: false, ...(chosen ? (shared ? { stay: on } : { branch: on }) : {}), ...(home ? { home, ...(sharedBranch(home, usual) ? {} : { homeOwn: true }) } : {}),
      ...(homeInto && homeInto !== home ? { homeInto } : {}), into: goes, ...(mr ? { mr } : {}),
    }, on ? {} : { nowhere: true }, chosen || shared ? undefined : on);
  }

  /**
   * The refs a look at a work may ask for, read at once while its status is – not one after another: each is a process,
   * slow to start on Windows. (A remote is called origin nearly always; of another one they are asked for when it is known.)
   */
  private refsAround(root: string, key?: string): Refs {
    const refs = new Refs(root);
    const on = branchOf(root);
    const is = key ? this.issueRecord(key) : undefined;
    const choice = key ? readChoice(key) : undefined;
    const names = key ? [is?.branch, is?.target, is?.localTarget, choice?.named, choice?.from, choice?.on, choice?.into, choice?.source.kind === 'git' ? choice.source.target : undefined] : [on ? branchNote(root, on).into : undefined];
    refs.read(refsOf('origin', [on, this.gitServer().cfg.targetBranch?.trim(), ...names]));
    const start = key ? this.workStart(key) : undefined;
    if (start) void refs.knows(start);
    return refs;
  }

  /** the commit an issue's work started from (also of one taken up again: what was committed before it was stopped is its work too) */
  private workStart(key: string): string | undefined {
    return this.issueRecord(key)?.workStart;
  }

  /** the branch a new work goes into: the one of Settings › Git, else the server's default one */
  private async usualTarget(refs: Refs, remote: string): Promise<string | undefined> {
    return this.gitServer().cfg.targetBranch?.trim() || (await defaultInto(refs, remote));
  }

  /** the git server of the settings (none can be read: GitLab with nothing set) */
  private gitServer(): { kind: GitKind; cfg: GitLabConfig } {
    try {
      return activeGit(this.userConfig());
    } catch {
      return { kind: 'gitlab', cfg: {} as GitLabConfig };
    }
  }

  /** Why no merge request can be opened for a repository: it is not on the server of Settings › Git, and that server's token goes nowhere else. */
  private foreign(url: string | undefined, issue: boolean): string | undefined {
    if (!url || remoteKind(url) === 'local') return undefined;
    const { kind, cfg } = this.gitServer();
    const server = serverOf(kind, cfg);
    // (an issue's repository was named for it: GitLab opens the merge request from the push there)
    if (!server) return issue ? undefined : `Set the git server in Settings › Git to open a ${requestName(kind)} from here.`;
    if (sameServer(kind, url, server)) return undefined;
    const ours = kind === 'azure' ? webOf(kind, server).replace(/^https?:\/\//i, '') : remoteHost(server);
    return `This repository is on ${serverName(kind, url)}, not on the server of Settings › Git (${ours}): open its ${requestName(kind)} there.`;
  }

  /** the work of a folder, for an action on it */
  private async need(project: string, who: WorkOwner): Promise<Work> {
    const { st, work } = await this.workIn(project, who);
    if (work) return work;
    if (!st.repo) throw new Error(`no git here: ${st.why}`);
    throw new Error(`your folder is on ${st.away!.on} now – ${who.issue ?? this.sessions.get(who.session ?? '')?.jira?.key ?? 'the work'} is worked on on ${st.branch}: switch the folder to it first (Git tab)`);
  }

  /** what is being handed on now (by folder): Create merge request is at work */
  private readonly handing = new Set<string>();
  /** whether a merge request opened from a project session is still open, as last read (by its address) */
  private readonly requestLooks = new Map<string, number>();

  /** The open merge request of a branch of a project: the one Kurultay opened, else one of the Review list from it (`into`: where its work goes). */
  private openRequestOf(root: string, from: string | undefined, branch: string, into: string | undefined, note: BranchNote = {}, tell?: () => void): Work['mr'] {
    const { kind, cfg } = this.gitServer();
    if (note.mr) {
      const { url, iid, path } = note.mr;
      // merged or closed since? Looked at in the background, once a minute at most
      if (cfg.token && Date.now() - (this.requestLooks.get(url) ?? 0) > (this.opts.requestLookMs ?? 60_000)) {
        this.requestLooks.set(url, Date.now());
        void mrApi(kind, cfg, this.opts.fetch).detail(path, iid).then((m) => {
          const now = branchNote(root, branch);
          if (!m.state || m.state === 'opened') {
            if (now.mr?.url === url && m.targetBranch && m.targetBranch !== now.mr.into) noteBranch(root, branch, { ...now, mr: { ...now.mr, into: m.targetBranch } });
            return;
          }
          if (now.mr?.url === url) noteBranch(root, branch, { ...now, mr: undefined });
          // what comes next is a new work: its branch is asked (nothing was done in the conversation: it keeps its place in the list)
          for (const s of [...this.sessions.values()].filter((x) => x.branch?.name === branch && resolve(x.project) === resolve(root))) {
            delete s.branch;
            writeJson(join(sessionsDir(), `${safe(s.id)}.json`), s);
          }
          // (the list of Review, read a while ago, would still have it as open)
          return this.reviews.list(true).catch(() => undefined).then(() => this.changed('projects'));
        }).catch(() => undefined);
      }
      return { label: `!${iid}`, url, into: this.reviews.openAt(url, tell)?.targetBranch ?? note.mr.into };
    }
    if (!from) return undefined;
    let path: string;
    try {
      path = repoPathOf(kind, from, cfg.url).path.toLowerCase();
    } catch {
      return undefined;
    }
    const m = this.reviews.openFrom(path, branch, into, tell);
    return m ? { label: `!${m.iid}`, url: m.webUrl, id: m.id, into: m.targetBranch } : undefined;
  }

  /** a branch name that is free here and on the server, as last fetched */
  private async freeName(root: string, name: string, remote: string): Promise<string> {
    const all = [...(await gitBranches(root)).branches, ...(await remoteBranches(root, remote))];
    // ("fix/total" cannot be made beside a branch named "fix")
    const base = all.some((b) => name.startsWith(`${b}/`)) ? name.replaceAll('/', '-') : name;
    for (let n = 1; ; n++) {
      const free = n === 1 ? base : `${base}-${n}`;
      if (!inTheWay(free, all)) return free;
    }
  }

  /** The question a button asks before it goes on: on which branch? (Change asks the same, any time before the first push.) */
  private async askBranch(w: Work, for_: BranchQuestion['for'], message = ''): Promise<{ ok: false; ask: BranchQuestion; status: GitStatus & { flow?: WorkFlow } }> {
    const { kind, cfg } = this.gitServer();
    const word = requestName(kind);
    const n = w.st.files.filter((f) => f.staged).length;
    const title = { commit: `Commit ${plural(n, 'file')}: on which branch?`, push: `Push ${plural(w.unsent, 'commit')}: on which branch?`, create: `Create ${word}: on which branch?`, change: 'The branch of this work' }[for_];
    // (a work that stays on the branch it is on has no name of its own yet)
    const own = w.branch === w.home ? undefined : w.branch;
    // staying is chosen already on a branch of one's own, and for the first commit of a repository – with Change, what was said before
    const stays = for_ === 'change' && (w.stay || w.branch) ? !own : !!w.homeOwn || w.st.empty;
    const name = own ?? (await this.freeName(w.root, w.key ? this.issueRecord(w.key)?.branch ?? branchName(w.key, cfg.branchPrefix) : branchFor(message || (w.commits ? w.st.commits[0]?.subject ?? '' : ''), w.session?.title), w.remote));
    const local = !w.st.remotes.length;
    const only = for_ === 'create' && !w.homeOwn ? `a ${word} needs a branch of its own` : own && w.pushed ? `${own} is on the server already` : local && w.tree && !w.homeOwn ? NO_REMOTE : undefined;
    // what is on a branch of one's own from before the work goes along to a new one
    const before = !own && w.homeOwn && w.homeInto ? await commitsOn(w.root, w.key ? w.start : 'HEAD', w.homeInto, w.remote) : 0;
    const about = before ? `A new branch starts from ${w.home}, with its ${plural(before, 'commit')}.` : '';
    const targets = for_ === 'change' && !local ? (await remoteBranches(w.root, w.remote)).filter((b) => b !== w.branch) : undefined;
    const ask: BranchQuestion = {
      for: for_, title, name,
      ...(w.home ? { on: w.home } : {}), ...(only ? { onlyNew: only } : {}), ...(w.homeOwn ? { own: true } : {}), ...(w.homeInto ? { onInto: w.homeInto } : {}), ...(w.mr && !own ? { onMr: w.mr.label } : {}), ...(stays ? { stays } : {}),
      ...(about ? { about } : {}), ...(own ? { has: true } : {}), ...(own && w.pushed ? { fixed: true } : {}),
      ...(w.into ? { into: w.into } : {}), ...(targets?.length ? { targets } : {}), ...(local ? { local } : {}),
    };
    return { ok: false, ask, status: { ...w.st, flow: w.flow } };
  }

  /** The person's answer: the branch is made (or renamed), or the commits stay where they are – kept for this work. */
  private async settle(w: Work, pick: BranchPick, who: WorkOwner): Promise<Work> {
    const { root, key } = w;
    // (the branch the work is on keeps its name, and stays where it is: a new one is made from it)
    const own = w.branch === w.home ? undefined : w.branch;
    const name = pick.name?.trim();
    const keep = (branch: string, stays: boolean, into?: string) => {
      const from = stays ? undefined : w.home;
      if (key) {
        const c = readChoice(key);
        // (`stay`: on the one the work started from – one made for it since is its own)
        const stay = stays && !w.homeMade ? branch : undefined;
        if (c) saveChoice(key, { ...c, named: branch, from, stay, into: into ?? (stay ? undefined : c.into) });
      } else if (w.session) {
        w.session.branch = { name: branch, ...(from ? { from } : {}) };
        delete w.session.stay;
        this.save(w.session);
      }
    };
    // (asked again with the same answer – the server wanted a password: made already)
    const same = !pick.stay && (name === undefined || name === w.branch);
    // (the window was open, and the folder went to another branch)
    if (!same && pick.on && pick.on !== w.home) throw new Error(`the work is on ${w.st.branch ?? w.home} now, not on ${pick.on} any more – nothing was done: look at the answer again`);
    if (same) {
      if (pick.into && pick.into !== w.into && w.branch) {
        const c = key ? readChoice(key) : undefined;
        if (key && c) saveChoice(key, { ...c, into: pick.into });
        else if (!key) noteBranch(root, w.branch, { ...branchNote(root, w.branch), into: pick.into });
      }
    } else if (pick.stay || (name === w.home && w.homeOwn && !own)) {
      if (!w.home) throw new Error('the branch the work started from is not known – give the work a branch of its own');
      if (w.tree && !w.st.remotes.length && !w.homeOwn) throw new Error(`${NO_REMOTE} – give the work a branch of its own`);
      if (own) {
        if (w.pushed) throw new Error(`${own} is on the server already – the work stays on it`);
        await this.gitRun(root, (r) => gitStayOn(r, own, w.home!, w.tree && !w.homeOwn), who);
        if (!key) noteBranch(root, own, {});
      }
      const into = pick.into && pick.into !== w.home ? pick.into : undefined;
      if (!key && w.homeOwn && into) noteBranch(root, w.home, { ...branchNote(root, w.home), into });
      keep(w.home, true, into ?? (w.homeMade ? undefined : w.homeInto));
    } else {
      if (own && w.pushed) throw new Error(`${own} is on the server already – its name stays`);
      await this.freeBranch(root, name!, w.remote, own);
      const into = pick.into ?? w.into;
      await this.gitRun(root, async (r) => void (own ? await gitRenameBranch(r, own, name!) : await gitCreateBranch(r, name!)), who);
      if (!key) {
        if (own) noteBranch(root, own, {});
        noteBranch(root, name!, into ? { into } : {});
      }
      // (all of it on the branch it began on already, on the server too: a merge request into that one would be empty)
      keep(name!, false, pick.into ?? (w.homeInto && !w.branch && w.commits && !w.unsent ? w.homeInto : undefined));
    }
    return this.need(root, who);
  }

  /** the person was not asked for the branch of the work yet, and says nothing of it: the button asks */
  private static asks(w: Work, pick?: BranchPick): boolean {
    return w.flow.asks && !(pick?.stay || pick?.name !== undefined);
  }

  /** A new branch of the branch menu. Beside a project session it goes into the branch it is made from: a shared one, or where that one goes. */
  private async newBranch(project: string, name: string, who: WorkOwner) {
    const w = (await this.workIn(project, who)).work;
    const into = w && !w.key && !w.fix ? w.into : undefined;
    return this.gitDo(project, async (root) => {
      const r = await gitCreateBranch(root, name);
      if (into) noteBranch(root, r.branch, { into });
      return r;
    }, who);
  }

  /** Where the work goes, changed: its branch until the first push, the branch its merge request goes into until it is open. */
  private async workWhere(project: string, who: WorkOwner, pick?: BranchPick) {
    const w = await this.need(project, who);
    if (w.fix) throw new Error(`the work goes to ${w.fix.branch}, the branch of !${w.fix.iid}`);
    if (!pick) return this.askBranch(w, 'change');
    if (w.mr) throw new Error(`${w.mr.label} is open already${w.mr.into ? `: ${w.branch ?? w.home} goes into ${w.mr.into}` : ''}`);
    const now = await this.settle(w, pick, who);
    return { ok: true, text: '', status: { ...now.st, flow: now.flow } };
  }

  /** Commit what is staged. The first commit of a work asks on which branch: a new one, or the one the folder is on. */
  private async workCommit(project: string, message: string, who: WorkOwner, pick?: BranchPick) {
    let w = await this.need(project, who);
    // (said before the branch is asked, not after it was answered)
    this.folderFree(w.root);
    if (DesktopService.asks(w, pick)) {
      if (!message.trim()) throw new Error('write the commit message');
      if (!w.st.files.some((f) => f.staged)) throw new Error('nothing is staged – tick the files to commit');
      return this.askBranch(w, 'commit', message);
    }
    if (pick) w = await this.settle(w, pick, who);
    const issue = w.key ?? (w.fix ? this.issueOfMr(w.fix.webUrl) : undefined);
    const { sha } = await this.gitRun(project, async (root) => {
      // (its merge request was opened and the work tree let go of the branch: it takes it again)
      if (w.tree && !w.fix && w.branch && w.st.branch !== w.branch) await takeBranch(root, w.branch);
      return gitCommit(root, issue ? withIssue(message, issue) : message);
    }, who);
    const status = await this.gitView(project, who);
    // (a folder on no branch: neither)
    return { ok: true, sha, ...afterCommit(status, sha, w.stay ? `straight to ${w.stay}` : w.branch && `to ${w.branch}`), status };
  }

  /** Push: the commits of the work go to its branch; an open merge request is updated by it. Nothing is asked once the branch is known. */
  private async workPush(project: string, who: WorkOwner, o: { pick?: BranchPick; typed?: GitSecret; force?: boolean; answers?: MrAnswer[] } = {}) {
    let w = await this.need(project, who);
    if (w.fix) return this.fixPush(w, who, o);
    this.folderFree(w.root);
    if (DesktopService.asks(w, o.pick)) {
      if (!w.unsent || !w.commits) throw new Error(w.commits ? 'everything is on the server already' : NOTHING_COMMITTED);
      return this.askBranch(w, 'push');
    }
    if (o.pick) w = await this.settle(w, o.pick, who);
    const r = await this.sendWork(w, who, o.typed, o.force);
    if (r.ok && w.mr) this.reviews.pushed(w.mr.url, (await new GitRepo(w.root).git(['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim());
    return r;
  }

  /** After a push: a local review of the folder whose every finding is handled and on the server now is done – it goes. */
  private async pushed<T extends object>(project: string, r: T): Promise<T> {
    if ((r as { ok?: boolean }).ok !== true || !existsSync(project) || !(await this.local.settle(resolve(project)).catch(() => false))) return r;
    return { ...r, text: `${(r as { text?: string }).text ?? ''} The local review is done.`.trim() };
  }

  /**
   * Push of a merge request being fixed: its commits go to the merge request's own branch and the comments are answered
   * – shown first, as they will be written. With nothing left to do or to send, the work closes and its work tree goes;
   * the merge request stays in Review with its comments.
   */
  private async fixPush(w: Work, who: WorkOwner, o: { typed?: GitSecret; answers?: MrAnswer[] }) {
    const id = w.session!.id;
    const mr = w.fix!;
    if (this.running.has(id)) throw new Error('the agent is working – wait for it to finish, or stop it, then Push');
    const { rows } = this.mrFixes.rows(id);
    const files = w.st.files.length;
    if (!w.flow.push.on) throw new Error(files || rows.length ? w.flow.note : 'nothing has changed and no comment is answered – there is nothing to send');
    if (rows.length && !o.answers) return { ok: false, answers: { branch: mr.branch, label: `!${mr.iid}`, commits: w.unsent, files, canSayDone: w.unsent > 0 || !!mr.sent, rows } satisfies AnswersQuestion, status: { ...w.st, flow: w.flow } };
    const given = this.mrFixes.given(id, o.answers ?? [], w.unsent > 0);
    let to = { at: '', branch: mr.branch, changed: [] as string[] };
    await this.gitRun(w.root, async () => void (to = await this.mrFixes.ready(id, w.unsent > 0)), who);
    if (w.unsent) {
      const r = (await this.gitNet('push', w.root, o.typed, { onto: to.branch, at: to.at, who })) as NetAnswer;
      if (!r.ok) return r;
      this.reviews.pushed(mr.webUrl, await this.mrFixes.pushed(id));
    }
    const a = await this.mrFixes.answer(id, to.changed, given);
    // the badge of its issue: what was answered does not wait until the server is read again
    const badge = this.mrOfReview(mr.webUrl);
    if (badge && a.answered.length) {
      badge.discussions = badge.discussions.filter((d) => !a.answered.includes(d.id));
      this.changed('jira');
      this.changed('reviews');
    }
    const text = [w.unsent ? `${plural(w.unsent, 'commit')} pushed to ${to.branch}` : '', a.answered.length ? `${plural(a.answered.length, 'comment')} answered` : ''].filter(Boolean).join(', ');
    const unsent = await this.mrFixes.unsent(w.session!);
    if (a.failed.length) return { ok: false, error: `${text ? `${text}, but ` : ''}${plural(a.failed.length, 'answer')} could not be written: ${a.failed[0]} – press it again to try once more`, status: await this.gitView(w.root, who) };
    if (a.open || unsent) return { ok: true, text: `${text || 'Nothing was sent'}. The work stays open: ${a.open ? `${plural(a.open, 'comment')} to go` : unsent}.`, status: await this.gitView(w.root, who) };
    const kept = await this.dropSession(w.session!);
    this.changed('projects');
    return { ok: true, closed: true, text: `${text}. The work is closed${kept ? `; its work tree could not be removed (${kept})` : ''}.` };
  }

  /** Stop fixing: the work on a merge request's comments goes – with what is only in its tree when the person says so. The comments wait on the merge request again. */
  private async stopFix(id: string, force: boolean) {
    // new comments on their way to it: they do not get there any more (the work came back with them)
    const { ok } = await this.mrFixes.stopStart(id);
    const s = [...this.sessions.values()].find((x) => x.mr?.id === id);
    if (!s && ok) return { ok };
    if (!s) throw new Error('nobody works on these comments');
    if (this.running.has(s.id)) throw new Error('the agent is working – stop it first');
    const unsent = await this.mrFixes.unsent(s);
    if (unsent && !force) return { ok: false, unsent };
    const kept = await this.dropSession(s, true);
    this.changed('projects');
    return { ok: true, ...(kept ? { kept } : {}) };
  }

  /** the works on merge requests' comments, for the list of all work */
  private fixesNow() {
    return this.mrFixes.now().map(({ session, ...x }) => {
      const s = this.sessions.get(session)!;
      return { ...x, session, status: this.running.has(session) && s.status !== 'waiting' ? 'running' : s.status, startedAt: s.turns.at(-1)?.at ?? s.createdAt };
    });
  }

  /**
   * The commits on their way: in the same order everywhere – the repository's own address with your git credentials,
   * the same repository over HTTPS with the token of Settings › Git when SSH refuses, then the person is asked in the
   * panel. In a work tree Kurultay keeps, commits others pushed to the branch are taken in when nothing is lost by it.
   */
  private async sendWork(w: Work, who: WorkOwner, typed?: GitSecret, force = false, options?: string[]): Promise<NetAnswer & { said?: string }> {
    const { root, key, branch } = w;
    if (key) await this.nameCommits(w);
    const own = !!branch && (w.st.branch === branch || (w.tree && (await takeBranch(root, branch))));
    const onto = w.stay ? (w.st.branch === w.stay ? undefined : w.stay) : own ? undefined : branch;
    // (the commits of a work tree are put on it: what others have there would go)
    if (force && w.stay && onto) throw new Error(`${w.stay} is a branch others work on too – it is not replaced from a work tree`);
    const at = w.remote;
    const go = async () => (await this.gitNet('push', root, typed, { force, at, ...(onto ? { onto } : {}), ...(options ? { options } : {}), who })) as NetAnswer & { said?: string };
    const r = await go();
    const to = branch ?? w.stay;
    if (r.ok || !r.behind || force || !w.tree || !to) return r;
    const got = (await this.gitNet('fetch', root, typed, { onto: to, at, who })) as NetAnswer;
    if (!got.ok) return got;
    const theirs = `refs/remotes/${at}/${to}`;
    // (taken in, the commits would be there twice)
    if (await stoodOn(root, theirs)) return { ...r, error: `the commits of ${to} on the server were written again here (amended or rebased) – nothing was sent.${branch ? ' Force push, in the branch menu, puts these in their place' : ''}`, behind: undefined };
    const why = await takeIn(root, theirs, `Merge branch '${to}' of ${at}`);
    if (why) return { ...r, error: `${to} has new commits on the server that do not go together with yours: ${why}. Nothing was sent – ask the agent to merge ${at}/${to}, commit, then Push again`, behind: undefined };
    return go();
  }

  /** The commits of a Jira work not on the server yet, named the Conventional Commits way with the issue's key, before they go. */
  private async nameCommits(w: Work): Promise<void> {
    const is = this.issueRecord(w.key!);
    const from = w.start ?? (w.into ? `refs/remotes/${w.remote}/${w.into}` : undefined);
    if (!from) return;
    const repo = new GitRepo(w.root);
    if ((await repo.git(['merge-base', '--is-ancestor', from, 'HEAD'], { allowFail: true })).code) return;
    const type = commitHeader(this.issueTitle(w.key!), is?.words && is.type ? { words: is.words, type: is.type } : undefined).split(':')[0]!;
    await repo.reword(from, (msg) => conventionalMessage(msg, w.key!, type));
  }

  /** an issue's summary, as last read; else its conversation's title ("KEY: summary") */
  private issueTitle(key: string): string {
    return this.jiraIssues.find((i) => i.key === key)?.summary || this.issueSessionOf(key)?.title.replace(`${key}:`, '').trim() || key;
  }

  private issueRecord(key: string): IssueRecord | undefined {
    return this.issueState().issues[key] as IssueRecord | undefined;
  }

  /**
   * Create merge request: the commits of the work are pushed and its merge request is opened – for a Jira issue with
   * its link on the issue. What is not committed stays. Off with no commit, and while one is open (Push updates it).
   */
  private async workRequest(project: string, who: WorkOwner, o: { pick?: BranchPick; typed?: GitSecret } = {}) {
    let w = await this.need(project, who);
    const { kind, cfg } = this.gitServer();
    const word = requestName(kind);
    this.folderFree(w.root);
    if (w.fix || w.mr) throw new Error(`there is a ${word} already (${w.mr?.label ?? `!${w.fix!.iid}`}) – Push updates it`);
    if (this.handing.has(w.root)) throw new Error(`the ${word} is being opened already`);
    if (!w.st.remotes.length) throw new Error(NO_REMOTE);
    if (w.stay && o.pick?.name === undefined) throw new Error(`the commits go straight to ${w.stay} – a ${word} needs a branch of its own: Change gives it one`);
    if (!w.commits) throw new Error(NOTHING_COMMITTED);
    if (w.key && readChoice(w.key)?.mode !== 'manual') throw new Error(`Auto opens the ${word} of ${w.key} when its work is done`);
    const foreign = this.foreign(w.st.url, !!w.key);
    if (foreign) throw new Error(foreign);
    if (DesktopService.asks(w, o.pick)) return this.askBranch(w, 'create');
    if (o.pick?.stay && !w.homeOwn) throw new Error(`a ${word} needs a branch of its own`);
    if (o.pick) w = await this.settle(w, o.pick, who);
    this.handing.add(w.root);
    this.changed('projects');
    try {
      // (GitLab with no token opens it from the push itself)
      const r = await this.sendWork(w, who, o.typed, false, kind === 'gitlab' && !cfg.token && w.into ? requestOptions({ target: w.into, ...(await this.requestWords(w)) }) : undefined);
      if (!r.ok) return r;
      const said = requestSaid(r.said ?? '');
      const text = w.key ? await this.requestOfIssue(w, said) : await this.requestOfProject(w, said);
      this.handing.delete(w.root);
      this.changed('projects');
      return { ok: true, ...text, status: await this.gitView(w.root, who) };
    } finally {
      this.handing.delete(w.root);
    }
  }

  /** the commits of the work, the oldest first: what its merge request is named by (`own`: without those that are on another branch of the server) */
  private async commitsOf(w: Work, own = false): Promise<Array<{ subject: string; body: string }>> {
    const repo = new GitRepo(w.root);
    const into = w.into && (await hasRemoteBranch(w.root, w.into, w.remote)) ? `refs/remotes/${w.remote}/${w.into}` : undefined;
    const not = [into, w.start].filter((x): x is string => !!x);
    const out = (await repo.git(['log', '--reverse', '--no-merges', '-n', '50', '--format=%s%x1f%b%x1e', 'HEAD', '--not', ...not, ...(own && w.branch ? [`--exclude=${w.remote}/${w.branch}`, `--remotes=${w.remote}`] : [])], { allowFail: true })).stdout;
    return out.split('\x1e').map((r) => r.trim().split('\x1f')).filter((r) => r[0]).map(([subject = '', body = '']) => ({ subject, body: body.trim() }));
  }

  /**
   * What a merge request is called: its (first) commit, and all of them in its description – with the issue it is for.
   * A branch that began on the branch of another work has that one's commits before its own: they do not name it.
   */
  private async requestWords(w: Work): Promise<{ title: string; description: string }> {
    const commits = await this.commitsOf(w);
    const said = commits.length > 1 ? commits.map((c) => `- ${c.subject}`).join('\n') : commits[0]?.body ?? '';
    const issue = w.key ? this.jiraIssues.find((i) => i.key === w.key)?.url ?? w.key : '';
    const [first = commits[0]] = commits.length > 1 ? await this.commitsOf(w, true) : [];
    return { title: first?.subject ?? w.branch!, description: [issue, said].filter(Boolean).join('\n\n') };
  }

  /** a project session's merge request, its branch on the server (`said`: the address the server gave to the push); kept with its branch, so Push says that it updates it */
  private async requestOfProject(w: Work, said?: string): Promise<{ text: string; mr?: { label: string; url: string }; open?: string }> {
    const { kind, cfg: set } = this.gitServer();
    // (the token goes to the server of the settings only, whatever the repository's address is)
    const cfg = { ...set, ...(serverOf(kind, set) ? { url: serverOf(kind, set) } : {}) };
    const word = requestName(kind);
    if (!w.into) throw new Error(`which branch does the ${word} go into? Change, under the branch, says it`);
    const url = w.st.url!;
    const mr = await openRequest(kind, new GitRepo(w.root, cfg), url, cfg, { branch: w.branch!, target: w.into, ...(await this.requestWords(w)), pushed: true, ...(said ? { url: said } : {}) }, this.opts.fetch);
    const n = mr?.iid ?? Number(mrLabel(mr?.url ?? '').slice(1));
    if (!mr?.url || !n) return { text: `Pushed ${w.branch} – open its ${word} on the server.`, ...(mr?.url ? { open: mr.url } : {}) };
    // (one that was open already may go into another branch)
    const into = mr.target ?? w.into;
    noteBranch(w.root, w.branch!, { into, mr: { iid: n, url: mr.url, path: repoPathOf(kind, url, cfg.url).path, into } });
    this.requestLooks.set(mr.url, Date.now());
    void this.reviews.list(true).then(() => this.changed('reviews')).catch(() => undefined);
    return { text: mr.existed ? `!${n} was open already: it has your commits now.` : `!${n} opened into ${w.into}.`, mr: { label: `!${n}`, url: mr.url } };
  }

  /** a Jira issue's: opened by its worker, which writes the link on the issue and follows its pipeline and comments */
  private async requestOfIssue(w: Work, said?: string): Promise<{ text: string; mr?: { label: string; url: string }; open?: string }> {
    const key = w.key!;
    const run = await this.awake(key);
    const from = await this.workBegan(w);
    await run.manual!.finish({ hand: { branch: w.branch!, ...(w.into ? { target: w.into } : {}), ...(from ? { from } : {}), pushed: true, ...(said ? { url: said } : {}) } });
    await run.done;
    if (run.result?.status !== 'merge-request') throw new Error(run.result?.error ?? 'the merge request was not opened – the log of the work says why');
    const url = run.result.mr ?? '';
    const word = requestName(this.gitServer().kind);
    const label = mrLabel(url, word);
    // (no token here: at most the page that opens it is known)
    if (!url) return { text: `Pushed ${w.branch} – open its ${word} on the server.` };
    if (/^https?:/i.test(url) && !label.startsWith('!')) return { text: `Pushed ${w.branch} – open its ${word} on the server; the link is on ${key}.`, open: url };
    // (one of the branch that was open already, into another branch: the push updated it)
    const into = this.issueRecord(key)?.target;
    return { text: `${label} ${into && w.into && into !== w.into ? `was open already, into ${into}: it has your commits now` : `opened${w.into ? ` into ${w.into}` : ''}`}; its link is on ${key}.`, ...(url ? { mr: { label, url } } : {}) };
  }

  /**
   * The commit the work's own commits come after (undefined: as the worker knows it): the one it started from – or, with
   * its target taken in since, the target's commit it stands on now: what others did there is not the work's.
   */
  private async workBegan(w: Work): Promise<string | undefined> {
    if (!w.into || w.stay) return w.start;
    const read = async (...args: string[]) => (await new GitRepo(w.root).git(args, { allowFail: true })).stdout.trim();
    const [head, base] = await Promise.all([read('rev-parse', 'HEAD'), read('merge-base', 'HEAD', `refs/remotes/${w.remote}/${w.into}`)]);
    if (!base || (w.start && (base === head || Number(await read('rev-list', '--count', `${base}..${w.start}`))))) return w.start;
    return base;
  }

  /** The conversation of a Manual issue with the person now: one that was closed (the app opened again, handed on before) is made ready again, nothing said in it. */
  private async awake(key: string): Promise<NonNullable<DesktopService['jira']>> {
    const has = this.manualRuns.get(key);
    // (stopped, and still ending: taken up again after it)
    if (has?.ctl.signal.aborted) await has.done;
    if (!this.manualRuns.has(key)) this.reopen(key, 'handed');
    const run = this.manualRuns.get(key);
    while (run && !run.manual && !run.result) await sleep(100);
    if (!run?.manual) throw new Error(run?.result?.status === 'stopped' ? 'stopped by you' : run?.result?.error ?? `the work of ${key} could not be taken up again – its log says why`);
    return run;
  }

  /** Finish: the work of a Jira issue is closed as it stands, with a comment on the issue that says where it is. Nothing is sent by it. */
  private async jiraFinish(key: string) {
    const root = this.manualRuns.get(key)?.manual?.root ?? this.issueSessionOf(key)?.project;
    if (!root) throw new Error(`${key} is not being worked on with you – Run it (manual) first`);
    const w = await this.need(root, { issue: key });
    if ([...this.running.keys()].some((id) => this.sessions.get(id)?.jira?.key === key)) throw new Error('the agent is working – wait for it to finish, or stop it, then Finish');
    if (w.commits && w.unsent && w.st.remotes.length) throw new Error(`${plural(w.unsent, 'commit')} ${w.unsent === 1 ? 'is' : 'are'} not on the server yet – Push first, then Finish`);
    const run = await this.awake(key);
    const from = await this.workBegan(w);
    await run.manual!.finish({ close: { ...(from ? { from } : {}), ...(w.branch ?? w.homeMade ? { branch: w.branch ?? w.home } : {}), ...(w.home ? { home: w.home } : {}), ...(w.stay ? { stay: true } : {}), ...(w.into ? { target: w.into } : {}), ...(w.mr ? { mr: w.mr.url } : {}) } });
    await run.done;
    if (run.result?.status === 'failed') throw new Error(run.result.error ?? `${key} could not be closed – its log says why`);
    return { ok: true, status: await this.gitView(root, { issue: key }) };
  }

  /** Pull or push: the user's git credentials, else GitLab's token on its host, else what the user typed (kept in memory). */
  private async gitNet(kind: 'pull' | 'push' | 'fetch', project: string, typed?: GitSecret, opts: { force?: boolean; /** push: git push options */ options?: string[]; /** push, fetch: this branch of the server */ onto?: string; /** push: where that branch is, a remote's name or address (none: origin) */ at?: string; who?: WorkOwner } = {}) {
    return this.gitDo(project, async (root) => {
      const origin = await remoteUrl(root, opts.at ?? 'origin');
      const url = opts.onto ? { url: origin } : (await upstreamOf(root).catch(() => undefined)) as { url?: string } | undefined;
      let cfg: KurultayConfig | undefined;
      try {
        cfg = this.userConfig();
      } catch {
        cfg = undefined;
      }
      const at = url?.url ?? origin;
      const known = at ? (this.gitSecrets.get(at) ?? (cfg ? gitlabSecret(cfg, at) : undefined)) : undefined;
      const secret = typed ?? known;
      const go = (o: { secret?: GitSecret; web?: { args: string[]; url: string } }) => (kind === 'pull' ? gitPull : kind === 'fetch' ? gitFetch : gitPush)(root, { ...o, askpassDir: join(kurultayHome(), 'bin'), ...(kind === 'push' ? { force: opts.force === true } : {}), ...(opts.onto ? { onto: opts.onto } : {}), ...(opts.at ? { at: opts.at } : {}), ...(opts.options ? { options: opts.options } : {}) });
      const r = await go({ secret });
      // SSH refused: the same repository over HTTPS with the token of Settings › Git, before the person is asked
      if (!r.ok && r.auth === 'ssh' && r.url && cfg) {
        const git = activeGit(cfg).cfg;
        const web = overHttps(r.url, git, (await new GitRepo(root).git(['config', '--get', `remote.${opts.at ?? 'origin'}.url`], { allowFail: true })).stdout.trim() || r.url);
        const w = web ? await go({ web, secret: gitlabSecret(cfg, web.url) }) : undefined;
        if (w && (w.ok || !webRefused(w.error))) {
          const { url: _w, ...out } = w;
          return out;
        }
      }
      if (r.url && typed && (r.ok || !r.auth)) {
        this.gitSecrets.set(r.url, typed);
        // (every other git command of Kurultay to that server has it too: an issue's work tree is brought up to date by it)
        if (r.ok && remoteKind(r.url) === 'ssh') useSshPass(r.url, typed.pass);
      }
      if (r.url && !r.ok && r.auth) this.gitSecrets.delete(r.url);
      const { url: _u, ...out } = r;
      return out;
    }, opts.who);
  }

  /** A commit message for what is staged, written by a model (the fast one). */
  private async gitMessage(project: string) {
    const root = this.gitRoot(project);
    const { diff, files } = await stagedDiff(root);
    if (!files.length) throw new Error('nothing is staged – tick the files to commit');
    const bus = new EventBus();
    bus.on('event', this.track('git:message', 'Commit message', 'session'));
    try {
      const app = await createApp({ root, bus, requireModels: true, discoverTimeoutMs: this.opts.discoverTimeoutMs ?? 20_000, learn: false });
      const r = await app.router.chat(
        {
          messages: [{ role: 'user', content: `Write the git commit message for this staged change, in the Conventional Commits form: a header "type: summary" (type one of feat, fix, refactor, perf, docs, test, build, ci, style, chore; summary in English, imperative, at most 72 characters, no scope), then – only when it helps – a blank line and a short body. Answer with the message only.\n\nFiles: ${files.join(', ')}\n\n${diff}` }],
          temperature: 0.2,
          maxTokens: 600,
          purpose: 'commit.message',
          signal: AbortSignal.timeout(300_000),
        },
        // (a server that only answers errors is not waited for as long as a model may think: then what it says is shown)
        { role: 'fast', attemptsPerModel: 1, recoveryWaitMs: 60_000 },
      );
      const message = commitMessageOf(r.content);
      // (cut all the same: what is no header is a thought)
      if (!message || (r.finishReason === 'length' && !CONVENTIONAL.test(message))) throw new Error('the model gave no message – write it yourself');
      return { message, model: short(r.model) };
    } finally {
      this.endUsage('git:message');
    }
  }

  /** What a session's turn changed (`turn` empty: the one that works now – what it changed so far – or the last one whose changes were recorded). */
  private async diff(id: string, turn?: string): Promise<{ diff: string; live?: true; turn?: string }> {
    const s = this.get(id);
    const sofar = this.running.get(id)?.sofar;
    const asked = turn ? s.turns.find((x) => x.id === turn) : undefined;
    if (sofar && (!turn || (asked && asked === s.turns.at(-1)))) return { diff: await sofar().catch(() => ''), live: true };
    const t = turn ? asked : this.diffTurn(s);
    const file = t?.result?.diffPath;
    return { diff: file && existsSync(file) ? readFileSync(file, 'utf8') : '', ...(t ? { turn: t.id } : {}) };
  }

  private async removeSession(id: string) {
    if (this.running.has(id)) throw new Error('the session is working – stop it first');
    const s = this.get(id);
    const kept = await this.dropSession(s);
    if (s.jira) this.issueFilesGo(s.jira.key);
    this.changed('projects');
    return { ok: true, ...(kept ? { kept } : {}) };
  }

  /** The conversation of an issue's work was deleted: what is attached to the issue goes with it – the next Run asks Jira for it again. */
  private issueFilesGo(key: string): void {
    if (this.jira?.key === key || this.manualRuns.has(key) || this.issueSessionOf(key)) return;
    if (!this.issueState().issues[key]?.files) return;
    const all = this.issueStateToChange();
    const st = all.issues[key] as (IssueStateFile['issues'][string] & { requests?: string[] }) | undefined;
    if (!st?.files) return;
    const ids = attachmentsOf(st.files);
    delete st.files;
    if (st.requests) st.requests = st.requests.map((r) => replaceMarks(r, (id, name) => (ids.includes(id) ? `(attached: ${name})` : markOf({ id, name }))));
    writeJson(join(kurultayHome(), 'jira-state.json'), all);
    this.forgetFiles([], ids);
  }

  /** a session, its agent process and what its turns left on disk (each turn's run folder in the project's state folder) */
  private async dropSession(s: SessionData, force = false): Promise<string | undefined> {
    // its agent ends first: on Windows a process that still runs keeps what it has open
    if (s.agent && isAgentId(s.agent.id)) await this.host?.end(s.agent.id, `session:${s.id}`).catch(() => undefined);
    const over = this.talkOf(s);
    this.sessions.delete(s.id);
    rmSync(join(sessionsDir(), `${safe(s.id)}.json`), { force: true });
    this.forgetting.add(over);
    // (what is in its box still, too)
    const waiting = [this.unsent.get(s.id) ?? '', s.box ?? ''];
    this.unsent.delete(s.id);
    this.forgetFiles([...this.filesOf(s), ...waiting]);
    const state = stateDirFor(s.project);
    rmSync(conversationFile(s), { force: true });
    for (const t of s.turns) {
      // its own turns' folders only (an older turn without one kept: the name it had then)
      for (const dir of [t.work ?? join(state, 'sessions', `desktop-${safe(t.id)}`), t.result?.diffPath ? dirname(t.result.diffPath) : '']) {
        // only a folder inside the project's .kurultay – never anything else a path might point at
        if (dir && isInside(dir, state) && resolve(dir) !== resolve(state)) rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      }
    }
    if (!s.mr) {
      this.forgetting.run();
      return undefined;
    }
    // its work tree of a merge request (kept when it has work that is on no server: its path)
    this.changed('reviews', s.mr.id);
    return this.forgetting.hold(async () => {
      const kept = await this.mrFixes.drop(s, force);
      // (its agents' folders are not in it, see agentHomeFor)
      if (!kept) await removeTree(join(kurultayHome(), 'agent-homes', projectSlug(s.project))).catch(() => undefined);
      return kept;
    });
  }

  /** what the person wrote in a session that can name a file: the messages, and the answers to the agent's questions */
  private filesOf(s: SessionData): string[] {
    return s.turns.flatMap((t) => [t.text, ...(t.answered ?? [])]).filter((t) => filesIn(t).length);
  }

  /** the agent's own conversation of a session, when files were in it */
  private talkOf(s: SessionData): OverTalk[] {
    return s.agent?.sessionId && isAgentId(s.agent.id) && this.filesOf(s).length ? [{ agent: s.agent.id, root: resolve(s.project), id: s.agent.sessionId }] : [];
  }

  /** conversations that are over and had files in them: they go from the agent's own records too (in the background) */
  private forgetTalks(talks: OverTalk[]): void {
    this.forgetting.add(talks);
    this.forgetting.run();
  }

  private turn(s: SessionData, text: string, mode: Turn['mode'], extra: Partial<Turn> = {}): void {
    const log = new WorkLog('session');
    // one kind of turn: the agent reads from the message whether to answer, plan or change – no mode is chosen
    const t: Turn = { id: `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${s.turns.length + 1}`, text, mode: 'task', at: new Date().toISOString(), log: log.snapshot(), todos: [], ...extra };
    s.turns.push(t);
    s.status = 'running';
    const ctl = new AbortController();
    const live: LiveTurn = { ctl, log };
    this.running.set(s.id, live);
    // its agent works again: not ended while it waits for this turn
    clearTimeout(this.idleAgents.get(s.id));
    this.idleAgents.delete(s.id);
    log.onChange = () => this.changed('session', s.id, 150, true);
    this.save(s);
    this.changed('session', s.id);
    this.changed('projects');
    // an issue's conversation: its screen follows (Create merge request waits while the agent works)
    if (s.jira) {
      this.changed('issue', s.jira.key);
      this.changed('jira');
    }
    live.over = this.runTurn(s, t, live).finally(() => {
      const [next, ...later] = live.next && !ctl.signal.aborted ? this.waiting(s, live.next) : [];
      if (next) log.step('info', `${live.below ? 'what stood below the command is the next turn' : 'you wrote while this turn ended – it is the next turn'}: ${titleOf(next.text).split('\n')[0].slice(0, 160)}`);
      // stopped: what waited is not sent – it goes back into the box, as it was written
      else if (live.next) this.intoBox(s.id, live.next.parts);
      t.log = log.snapshot();
      t.todos = log.todos;
      t.todoOwner = log.todoOwner;
      this.running.delete(s.id);
      s.question = undefined;
      this.save(s);
      this.changed('session', s.id);
      this.changed('projects');
      if (s.jira) {
        this.changed('issue', s.jira.key);
        this.changed('jira');
      }
      // a message nothing could read while this turn ran is the next turn (unless it was stopped)
      if (next) {
        const { mode } = live.next!;
        this.turn(s, next.text, mode, next.weigh ? { weigh: true } : {});
        for (const w of later) for (const part of w.parts) DesktopService.queue(this.running.get(s.id)!, part, mode, w.weigh);
        return;
      }
      // written after Stop: a message like any other, now that the turn has ended
      const { after } = live;
      if (after && !this.closing) {
        try {
          for (const w of this.waiting(s, after)) this.sendWritten(s.id, w.text, after.mode, undefined, undefined, w.weigh);
          return;
        } catch (e) {
          log.step('warn', `your message could not be sent: ${errorMessage(e)} – it is in the box again`);
          t.log = log.snapshot();
          this.save(s);
          this.intoBox(s.id, after.parts);
        }
      } else if (after) this.intoBox(s.id, after.parts);
      this.endWhenIdle(s);
    });
  }

  /**
   * A session's agent with no turn for 15 min is ended: its process holds memory (hundreds of MB) while the person
   * does other things. Each session on its own – as many stay open as work in that time. The conversation is the
   * agent's own (saved by it): the next message starts the agent again and it resumes that conversation, all of it,
   * as if it had not been ended (a few seconds to start).
   */
  private endWhenIdle(s: SessionData): void {
    clearTimeout(this.idleAgents.get(s.id));
    const timer = setTimeout(() => {
      this.idleAgents.delete(s.id);
      const agent = s.agent?.id;
      if (this.closing || this.running.has(s.id) || !isAgentId(agent) || !this.host?.alive(agent, `session:${s.id}`)) return;
      void this.host.end(agent, `session:${s.id}`).catch(() => undefined);
    }, this.opts.agentIdleMs ?? 15 * 60_000);
    timer.unref?.();
    this.idleAgents.set(s.id, timer);
  }

  /** the turns that have a folder now, or wait for it: each one's promise ends when it is done – and the ones before it */
  private readonly folderTurns = new Map<string, Promise<void>>();
  /** folders that something of Kurultay's own still works in after its turn was stopped: what */
  private readonly folderBusy = new Map<string, string>();
  /** … and its end */
  private readonly folderHeld = new Map<string, Promise<void>>();

  /**
   * The folder for one turn: when another session works in it, this turn says so and waits until it is
   * done (or this one is stopped). Returns what gives the folder to the next one.
   */
  private async takeFolder(key: string, log: WorkLog, signal: AbortSignal): Promise<() => void> {
    signal.throwIfAborted();
    const held = () => {
      const git = gitStillIn(key, true);
      if (git && !this.folderHeld.has(key)) this.holdFolder(key, 'git still changes the branch in this folder', git);
      return this.folderHeld.get(key);
    };
    void held();
    const before = this.folderTurns.get(key);
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const chain = (before ?? Promise.resolve()).then(() => mine);
    this.folderTurns.set(key, chain);
    const last = () => {
      if (this.folderTurns.get(key) === chain) this.folderTurns.delete(key);
    };
    if (before) {
      const busy = this.folderBusy.get(key);
      log.step('wait', busy ? `${busy} – this turn starts when that is done` : 'another session works in this folder – this turn starts when it is done');
      try {
        await abortable(before, signal);
        // (the turn before was stopped, and something of it goes on in the folder: this one came after it, but before that)
        for (let h = held(); h; h = held()) {
          log.step('wait', `${this.folderBusy.get(key)} – this turn starts when that is done`);
          await abortable(h, signal);
        }
      } catch (e) {
        // it waits no longer – but the folder is free only once the one before it is done: a session started now waits
        // for that one still (it ran beside it)
        release();
        void chain.then(last);
        throw e;
      }
    }
    return () => {
      release();
      last();
    };
  }

  /** Something that goes on in a folder after the turn that began it was stopped: the next turn in it waits for its end. */
  private holdFolder(key: string, what: string, work: Promise<unknown>): void {
    const over: Promise<void> = Promise.all([this.folderHeld.get(key), work.catch(() => undefined)]).then(() => {
      if (this.folderHeld.get(key) !== over) return;
      this.folderHeld.delete(key);
      this.folderBusy.delete(key);
    });
    const chain: Promise<void> = Promise.all([this.folderTurns.get(key), over]).then(() => {
      if (this.folderTurns.get(key) === chain) this.folderTurns.delete(key);
    });
    this.folderTurns.set(key, chain);
    this.folderHeld.set(key, over);
    this.folderBusy.set(key, what);
  }

  private async runTurn(s: SessionData, t: Turn, live: LiveTurn): Promise<void> {
    const { log, ctl } = live;
    // the gateway's events name the run (its key's label): the session's usage bars, model and context
    const usage = this.track(s.id, `${basename(s.project)}: ${s.title}`, 'session');
    const moved = new Set<string>();
    const pictures = pictureWatch(() => t, (what) => log.step('warn', `${what}${s.jira ? BESIDE_RUN : ''}`, [], { stage: 'agent' }));
    this.runEvents.set(s.id, (e) => {
      usage(e);
      pictures(e);
      movedStep(e, moved, (what) => log.step('model', what, [], { stage: 'agent' }));
      startStep(e, moved, (what) => log.step('run', what, [], { stage: 'agent' }));
      textCallStep(e, (what) => log.step('warn', what, [], { stage: 'agent' }));
      repeatedStep(e, (what) => log.step('warn', what, [], { stage: 'agent' }));
      spend(t, e);
      if (e.type === 'llm.request' && e.source) t.model = short(e.source);
      // (it asks the model: it has the message)
      if (e.type === 'llm.request' && sent) hear();
      if (e.type === 'llm.request' || e.type === 'llm.response') {
        const window = Number(e.data?.window) || t.context?.window || 0;
        const used = Number(e.type === 'llm.response' ? e.data?.in : e.data?.prompt) || 0;
        if (window && used) t.context = { used, window };
      }
    });
    const beat = setInterval(() => log.heartbeat(this.opts.quietMs), this.opts.heartbeatMs ?? 5000);
    beat.unref?.();
    const root = s.project;
    const where = this.inTree(s) ? 'the work tree' : 'your folder';
    let h: RunHandle | undefined;
    let sid: string | undefined;
    let onEvent: ((sessionId: string, e: AgentEvent) => void) | undefined;
    let snap: FolderSnapshot | undefined;
    let before: string | undefined;
    let skillsBefore: ReturnType<typeof agentSkillsBefore> | undefined;
    let releaseFolder: (() => void) | undefined;
    /** the agent got the message: before that nothing it was told holds, and nothing in the folder is its work */
    let sent = false;
    /** … and did something with it */
    let heard = false;
    /** how many of the conversation's notes went with it: told, however the turn ends – and the app too, so that is kept at once */
    let carried = 0;
    const notesTold = () => {
      if (!carried) return;
      const rest = s.notes?.slice(carried);
      s.notes = rest?.length ? rest : undefined;
      carried = 0;
      this.save(s);
    };
    const hear = () => {
      heard = true;
      notesTold();
    };
    /** the message is a command that ends the agent's conversation: nothing is told beside it – and it did end it */
    let alone = false;
    let ended = false;
    /** what it would have been told with any other message */
    let untold: string[] = [];
    /** the agent's conversation has the message (that of one which hung and was ended – by Stop, by the app closing – does not) */
    const has = () => heard || (sent && !!sid && !!h?.rt.answered.has(sid));
    let agentWas: SessionData['agent'];
    /** the comparison that goes on after the turn has ended */
    let late: Promise<FileChange[]> | undefined;
    /** what the turn changed. After Stop it is not waited for without end (a slow disk, a huge folder): the turn ends, and the list follows */
    let until: AbortSignal | undefined;
    const lookUntil = () => (until ??= abortLater(ctl.signal, this.opts.agentStopMs ?? STOP_MS));
    const compare = async (): Promise<FileChange[]> => {
      if (!sent || !snap || !before) return [];
      const slow = setTimeout(() => log.step('run', 'comparing the folder with how it was before this turn', [], { stage: 'apply' }), this.opts.compareSayMs ?? 1500);
      const look = this.turnChanges(snap, before, t, log);
      try {
        return await abortable(look, lookUntil());
      } catch (e) {
        if (!ctl.signal.aborted) throw e;
        // (the app closes: a little more time – else it is found from the record when it opens again)
        const files = this.closing ? await Promise.race([look, sleep(STOP_MS).then(() => undefined)]) : undefined;
        if (files) return files;
        late = look.catch(() => []);
        return [];
      } finally {
        clearTimeout(slow);
      }
    };
    let branchesBefore: string[] | undefined;
    try {
      log.begin('agent');
      // a turn that was queued behind another one may start while the models are tested: it waits
      if (this.modelTest || this.testQueued) {
        log.step('wait', 'waiting for the test of the models to end');
        await abortable(this.whenTested(), ctl.signal);
      }
      const cfg = this.userConfig();
      const stateDir = stateDirFor(root);
      const key = resolve(root);
      // what is done once per project while the app runs: whether the branch is behind its remote,
      // the submodules – not before every message (the branch again after a while)
      const first = !this.preparedProjects.has(key);
      // a project of an earlier version: its .kurultay folder moves to Kurultay's own folder once
      if (first) adoptLegacyState(root, stateDir);
      // a Jira issue's conversation: its work tree was fetched, made on its branch and given its submodules by the
      // Jira work just before – not again before its messages
      if (!s.jira && (first || Date.now() - (this.upstreamAt.get(key) ?? 0) >= (this.opts.upstreamEveryMs ?? 30 * 60_000))) {
        await this.upToDate(s, live, cfg);
        ctl.signal.throwIfAborted();
        this.upstreamAt.set(key, Date.now());
      }
      if (first && !s.jira) await this.submodules(s, root, stateDir, live, true);
      ctl.signal.throwIfAborted();
      this.preparedProjects.add(key);
      // one turn at a time in a folder: each turn's changes (and what its Discard puts back) are its own
      releaseFolder = await this.takeFolder(key, log, ctl.signal);
      const back = this.backToIssue(s, root, log, ctl.signal);
      try {
        branchesBefore = await abortable(back, abortLater(ctl.signal, this.opts.agentStopMs ?? STOP_MS));
      } catch (e) {
        // (git is not broken off while it changes the files of the person's folder: the next turn waits for it)
        if (ctl.signal.aborted) this.holdFolder(key, 'git still changes the branch in this folder', back);
        throw e;
      }
      ctl.signal.throwIfAborted();
      // the folder is recorded once while the agent starts (the slow part: new and changed files go into the
      // store); the record the turn counts from is taken again just before its message, and is quick then
      const warm = new FolderSnapshot(root, join(stateDir, 'snapshot.git'));
      // a folder that could not be recorded (git missing, a folder git cannot read): not tried again on each turn –
      // it would cost the same time and say the same; said once in a session
      const unrecorded = this.unrecorded.get(root);
      if (!unrecorded && warm.reads === 'all') log.step('run', 'recording the project folder before the first turn (the next turns are quicker)', [], { stage: 'agent' });
      const warming = unrecorded ? undefined : warm.take().catch(() => undefined);
      const router = this.agentRouter();
      if (!router.size) throw new Error('no model answers – check the model server in Settings › Models and press Quick test');
      // the session's agent: the one chosen when it started (Settings › Agent › Sessions for a new one)
      const chosen = agentFor(s.agent?.id ?? this.agentChoice('session'));
      await this.waitForModel(router, s, log, chosen);
      // the chosen agent's program gone from this computer (an antivirus): the work goes on with another one
      await abortable(this.agentsReady(), ctl.signal);
      const { agent, missing } = this.runnable(chosen);
      if (missing) {
        if (agent === chosen) throw new Error(missing);
        log.step('warn', `${AGENTS[chosen].title} is missing on this computer – this session goes on with ${AGENTS[agent].title}`, [missing]);
      }
      this.windowHolds('session', agent, s.model);
      if (s.agent?.id !== agent) {
        this.forgetTalks(this.talkOf(s));
        s.agent = { id: agent };
      }
      agentWas = { ...s.agent, ...(s.agent.skills ? { skills: [...s.agent.skills] } : {}) };
      const host = await abortable(this.agentHost(), ctl.signal);
      // starting the agent's process takes a few seconds (more on Windows): said, so the screen is not silent
      if (!host.alive(agent, `session:${s.id}`)) log.step('run', `starting ${AGENTS[agent].title}`, [], { stage: 'agent' });
      const scope = `session:${s.id}`;
      h = await host.run(agent, scope, { cwd: root, purpose: 'session', label: s.id, signal: ctl.signal, askPermission: (a) => this.permissionAsk(s, live, a), mcpServers: this.userMcp(), ...this.stuckAsk(s.id, `${basename(s.project)} – ${s.title}`, log, { s, onModel: (m) => this.setModel(s.id, m) }) });
      host.pin(h, this.modelKey(router, s.model));
      host.active(h, true);
      const title = h.rt.spec.title;
      // stopped while the agent opens the conversation: what state it is in is not known, its process ends
      const opened = async <T>(p: Promise<T>): Promise<T> => {
        try {
          return await abortable(p, ctl.signal);
        } catch (e) {
          if (ctl.signal.aborted) void host.end(agent, scope).catch(() => undefined);
          throw e;
        }
      };
      // the conversation the agent has: all turns, or those after the one that ended it (/clear)
      const since = s.turns.slice(s.turns.findLastIndex((x) => x.anew) + 1);
      // (… of which no agent has one that was stopped before it had it – told as it was written, see unreadNote –, or a "/clear" that ended nothing)
      const earlierOnes = () => since.slice(0, -1).filter((x) => !s.notes?.some((n) => isUnread(n, x.text)) && (x.answer || !this.onlyClears(s, x.text)));
      // the agent keeps the conversation: an earlier session of this one is resumed, a new one opened
      sid = s.agent.sessionId;
      const again = !!sid && !h.rt.has(sid);
      // (a conversation it opens now gets Kurultay's tools through a server of its own, which reads them once more)
      if (!sid || again) host.toolsAgain(h);
      if (sid && again) {
        const over = this.talkOf(s);
        if (h.rt.canLoad) await opened(h.rt.loadSession(sid, root, h.mcp, since.flatMap((x) => [x.text, ...(x.answered ?? [])]).map(withWords))).catch((e: unknown) => {
          if (ctl.signal.aborted) throw e;
          log.step('warn', `${title} could not resume the conversation – it starts a new one with what was said before`, [h!.rt.left ? `an update of ${title} could not take over the earlier conversations of this project: ${h!.rt.left}` : errorMessage(e)]); sid = undefined; });
        else sid = undefined;
        if (!sid) {
          // (one that an update of the agent could not take over goes later: its records are not in order now)
          if (h.rt.left) this.forgetting.add(over);
          else this.forgetTalks(over);
          // (and is not gone back to when this turn is stopped before the agent has the message)
          agentWas = { id: agent };
        }
      }
      h.rt.mayRead(this.filesOf(s));
      let earlier = '';
      const told: string[] = [];
      // the skills and rules written in Kurultay: told to a new agent session, readable without asking
      // (a Jira issue's: the project's, as they are now – written, changed or deleted since the last turn – and all of
      // its steps', as in Auto; one written here goes to the project, not into the work tree, which Clean removes)
      const shared = s.jira ? this.issueSkillsPlace(s.jira.key)?.state : undefined;
      if (shared && existsSync(shared)) copySharedState(shared, stateDir, ['rules', 'skills']);
      const ownSkills = join(shared ?? stateDir, 'skills');
      const guide = this.guidance(root, stateDir, agent, { writesSkills: ownSkills, ...(s.jira ? { steps: WORK_STEPS } : {}) });
      h.rt.opts.readRoots = guide.readRoots;
      // a skill the person asks for is written into Kurultay's skills (of this project, or of every project)
      h.rt.opts.writeRoots = [ownSkills, globalSkillsDir()];
      const fresh = !sid;
      if (!sid) {
        sid = (await opened(h.rt.newSession(root, h.mcp))).sessionId;
        s.agent.sessionId = sid;
        // a session that had turns with another agent (or before 0.5): what was said is told once
        earlier = sessionHistory(earlierOnes(), 6000);
        // submodules the person chose to go on without: a new agent session hears it once
        if (guide.text) told.push(guide.text);
        s.agent.guide = textHash(guide.text);
        s.agent.skills = [];
        const gone = readSubmoduleState(stateDir)?.accepted ?? [];
        if (gone.length) told.push(`[Kurultay] The git submodule${gone.length === 1 ? '' : 's'} ${gone.join(', ')} ${gone.length === 1 ? 'is' : 'are'} not in this folder (${gone.length === 1 ? 'it' : 'they'} could not be fetched): that code is not here and the build may not run. Do not recreate ${gone.length === 1 ? 'it' : 'them'}; say what you could not check because of it.`);
      }
      // … and has them before its first message: a sub-agent it starts has only those that are there then, and one without
      // Kurultay's question tool cannot ask the person. Waited for while the folder is recorded, a moment at most
      const tools = fresh || again ? host.toolsReady(h, TOOLS_MS) : undefined;
      // the pictures of earlier messages: an agent new to the conversation never had them, one started again may not have
      // kept them (those of a message it never had are told with that one)
      const pictures = fresh || (again && h.rt.spec.losesPictures) ? picturesAgain(earlierOnes().flatMap((x) => [x.text, ...(x.answered ?? [])]), t.text) : '';
      if (pictures) {
        told.push(pictures);
        log.step('info', 'the pictures of earlier messages are given to the agent again', [], { stage: 'agent' });
      }
      // which agent works on it: said when it is not the one of the session's turn before
      const who = `${title} ${h.rt.init?.agentInfo?.version ?? h.rt.spec.version} works on it`;
      if (this.saidAgent.get(s.id) !== who) log.step('model', who, [], { stage: 'agent' });
      this.saidAgent.set(s.id, who);
      // rules or skills written since the conversation began: told again, as they are now
      if (guide.text && s.agent.guide !== undefined && s.agent.guide !== textHash(guide.text)) {
        told.push(`[Kurultay] The instructions changed since the start of this conversation – these replace them:\n\n${guide.text}`);
        s.agent.guide = textHash(guide.text);
        log.step('info', 'the rules or skills changed – the agent is told them again', [], { stage: 'agent' });
      }
      // the skills this message asks for (named with $, their words or name, its step): given in full, not left to the agent
      const picked = turnSkills(wordsOf(t.text), root, stateDir, this.guidanceOptions(root, agent)).filter((x) => !guide.skills.includes(x.skill.name));
      if (picked.length) {
        const say = tellSkills(picked, (s.agent.skills ??= []));
        told.push(say.text);
        log.step('info', say.log, [], { stage: 'agent' });
      }
      this.save(s);
      // the skills in the agents' own places before the turn (one the agent writes there is moved after it)
      skillsBefore = agentSkillsBefore(root);
      // the folder before the turn: the turn's changes, and what Discard puts back
      // the session's id in the name: two sessions' turns of the same second must not share a folder
      t.work = turnWorkDir(stateDir, s.id, t.id);
      mkdirSync(t.work, { recursive: true });
      // (the record that began while the agent started has done the work: this one only looks again)
      await abortable(warming ?? Promise.resolve(undefined), ctl.signal);
      snap = warm;
      const notRecorded = (why: string, detail: string[]) => {
        if (this.toldUnrecorded.has(`${s.id}\n${root}`)) return;
        this.toldUnrecorded.add(`${s.id}\n${root}`);
        log.step('warn', `${why} – the turn's changes cannot be shown or discarded`, detail);
      };
      before = unrecorded
        ? (notRecorded(unrecorded, []), undefined)
        : await snap.take(ctl.signal).catch((e: unknown) => {
          if (ctl.signal.aborted) throw e;
          const msg = errorMessage(e);
          const why = /ENOENT|not recognized as an internal|spawn git/i.test(msg) ? 'git is not installed here (or not on the PATH)' : 'the project folder could not be recorded';
          this.unrecorded.set(root, why);
          notRecorded(why, [msg]);
          return undefined;
        });
      if (before) {
        writeFileSync(join(t.work, 'before.tree'), before);
        const [sn, b] = [snap, before];
        live.sofar = () => sn.preview(b);
      }
      if (tools) await abortable(tools, ctl.signal);
      ctl.signal.throwIfAborted();
      const said = new AnswerText();
      live.said = said;
      live.refused = undefined;
      const mySid = sid;
      // a Turkish (Windows-1254) file the agent's edit tool wrote back as UTF-8: put back at once, so that the
      // agent goes on with the file as it really is (and does not "repair" letters it never saw)
      let fixing = Promise.resolve();
      let leave = false;
      live.settled = () => fixing;
      const keep = (paths: string[]) => {
        fixing = fixing.then(async () => {
          for (const p of paths) {
            const rel = relative(root, resolve(root, p)).replace(/\\/g, '/');
            if (!rel || rel.startsWith('..') || !before || !snap) continue;
            try {
              const old = leave ? undefined : await snap.raw(before, rel);
              const abs = join(root, rel);
              const k = old && !leave && existsSync(abs) ? keepEncoding(old, readFileSync(abs)) : undefined;
              if (!k) continue;
              writeFileSync(abs, k.buf);
              log.step(k.lost ? 'warn' : 'info', `${rel}: the agent wrote it as UTF-8 – put back in its encoding (${k.encoding})${k.lost ? `; ${plural(k.lost, 'character')} on the lines it changed could not be known again and are "?" – look at them` : ''}`);
            } catch {
              /* as the agent wrote it; the end of the turn looks again */
            }
          }
        });
      };
      onEvent = (id, e) => {
        if (id !== mySid) return;
        // (what it says of itself – its settings, its commands, how full its window is – says nothing of the message)
        if (sent && e.type !== 'other' && e.type !== 'usage' && e.type !== 'note') hear();
        log.onAgentEvent(e, title, root);
        if (e.type === 'refused' && t.weigh) live.refused = { what: e.step.title.split('\n')[0].slice(0, 200), done: 'did not do it', at: live.said?.text.length ?? 0, reads: true };
        // the answer as it comes: the window shows it under the turn (not more often than every STREAM_MS)
        if (said.add(e)) this.changed('stream', s.id, STREAM_MS);
        if (e.type === 'usage' && e.used && e.size) t.context = { used: e.used, window: e.size };
        if (e.type === 'tool' && e.step.status === 'completed' && e.step.kind === 'edit' && e.step.paths.length) keep(e.step.paths);
      };
      h.rt.on('event', onEvent);
      // (sent once more as it was: told once)
      const had = [...(s.notes ?? [])];
      const notes = had.filter((n) => !isUnread(n, t.text));
      const asked = withWords(t.text);
      // (a command that ends the conversation is one only when it stands alone)
      alone = await h.rt.ends(asked);
      if (alone) untold = [...told, ...(earlier ? [withHistory([earlier], '').trim()] : [])];
      const message = alone ? asked : [...told, ...notes, earlier ? withHistory([earlier], asked) : asked].join('\n\n');
      if (t.weigh) h.rt.readOnly.add(sid);
      let stop: string;
      try {
        carried = alone ? 0 : s.notes?.length ?? 0;
        // (a note holds as long as the message does: that the work of an earlier one was discarded)
        stop = await h.rt.prompt(sid, message, ctl.signal, () => (sent = true), [...notes, asked].join('\n\n'));
        // … also at one that is not done because it only reads in this turn: it goes on without it, a few times at most
        for (let i = 0; i < READS_TOLD && stop === 'end_turn' && !ctl.signal.aborted; i++) {
          const no = live.refused as LiveTurn['refused'];
          if (!no?.reads || said.text.slice(no.at).trim()) break;
          live.refused = undefined;
          said.next();
          stop = await h.rt.prompt(sid, readsTell(no.what, h.rt.givenUp(sid)), ctl.signal, undefined, undefined, true);
        }
      } finally {
        h.rt.readOnly.delete(sid);
      }
      // an agent that ends its turn at a rejected step (OpenCode, Qwen Code do) says nothing about it: it is told
      // once to say it itself – in the person's language – and only when it still says nothing, Kurultay does
      const r = live.refused as LiveTurn['refused'];
      const silent = () => !!r && !said.text.slice(r.at).trim();
      if (silent() && !r!.reads && !r!.plan && !r!.told && stop !== 'cancelled' && !ctl.signal.aborted) {
        live.refused = undefined;
        said.next();
        stop = await h.rt.prompt(sid, refusedTell(r!.what, h.rt.givenUp(sid)), ctl.signal, undefined, undefined, true);
      }
      if (said.text.trim()) t.answer = said.text.trim();
      ended = endedTalk(h.rt.spec, asked, said.text);
      if (ended) {
        this.forgetTalks(this.talkOf(s));
        s.agent = { id: agent };
        // (what was to be told of the conversation until here – not what was done in the folder for other work, or came just now)
        s.notes = s.notes?.filter((n) => n.startsWith(OTHER_WORK) || !had.includes(n));
        t.anew = true;
        // what is to be done then stood below it: to the agent all of it was the command. It is the next message, before any written since
        const { command, rest } = behindCommand(t.text) ?? {};
        if (command && rest) {
          t.text = command;
          const { next } = live;
          live.next = undefined;
          live.below = true;
          for (const [i, part] of [rest, ...(next?.parts ?? [])].entries()) DesktopService.wait(live, 'next', part, next?.mode ?? t.mode, i ? !!next?.weigh?.[i - 1] : !!t.weigh);
        }
        log.step('info', 'the conversation starts anew: the agent is told nothing of what was said until here', [], { stage: 'agent' });
      }
      // the model's last word was a tool call written as text: no work that ended (it stays to be read: the person may have asked for just that)
      const written = stop === 'end_turn' && !ctl.signal.aborted ? host.textCall(h) : undefined;
      if (h.rt.forced) log.step('warn', h.rt.forced, [], { stage: 'agent' });
      if (r && stop !== 'cancelled' && !ctl.signal.aborted && silent()) {
        const then = r.told ? 'What you wrote is the next message.' : undefined;
        const note = r.reads ? `The agent wanted to do \`${r.what}\` and stopped there: in this turn it only reads. Say what to do next.`
          : r.plan ? `The plan was not started. ${then ?? 'Write what it should do differently.'}`
            : `You rejected \`${r.what}\`: the agent ${r.done} and stopped there. ${then ?? 'Say what to do instead, or allow it when it asks again.'}`;
        t.answer = t.answer ? `${t.answer}\n\n${note}` : note;
      }
      // (git that does not come back: the comparison does the same once more)
      await abortable(fixing, lookUntil()).catch((e: unknown) => {
        if (!ctl.signal.aborted) throw e;
        leave = true;
      });
      if (sent) this.adoptSkills(s, root, stateDir, skillsBefore, log);
      const files = await compare();
      // (also stopped while the end of the turn was looked at)
      const stopped = stop === 'cancelled' || ctl.signal.aborted;
      t.result = { status: stopped ? 'stopped' : files.length ? 'done' : t.answer ? 'answered' : 'done', files, applied: files.length > 0, ...(files.length ? { diffPath: join(t.work, 'changes.diff') } : {}), ...(t.spent?.tokens ? { tokens: t.spent.tokens, requests: t.spent.requests } : {}), ...(guide.skills.length || picked.length ? { skills: [...guide.skills, ...picked.map((x) => x.skill.name)] } : {}) };
      if (files.length) {
        log.step('change', `${plural(files.length, 'file')} changed in ${where} – Discard puts ${files.length === 1 ? 'it' : 'them'} back`, files.map((f) => `${f.path} +${f.added}/-${f.removed}`));
      }
      if (stopped) {
        log.step('warn', errorMessage(ctl.signal.reason ?? new Error('stopped by you')));
        log.finish('failed');
        t.result.error = errorMessage(ctl.signal.reason ?? new Error('stopped by you'));
        s.status = 'stopped';
      } else if (stop === 'refusal' || stop === 'max_tokens' || stop === 'max_turn_requests') {
        t.result.status = 'failed';
        t.result.error = stop === 'refusal' ? `${title} refused the request` : `${title} stopped: ${stop === 'max_tokens' ? 'its answer was too long for the model' : 'it reached its step limit'}`;
        log.step('fail', t.result.error);
        log.finish('failed');
        s.status = 'failed';
      } else if (written) {
        t.result.status = 'failed';
        t.result.error = textCallError(written);
        log.step('fail', t.result.error);
        log.finish('failed');
        s.status = 'failed';
      } else if (t.model && !t.answer && said.nothing()) {
        t.result.status = 'failed';
        t.result.error = said.nothing(t.model);
        log.step('fail', t.result.error!);
        log.finish('failed');
        s.status = 'failed';
      } else {
        log.finish('done');
        s.status = 'done';
        if (files.length) this.emit('notify', { title: 'Kurultay: the work is done', body: `${basename(root)} – ${s.title}: ${plural(files.length, 'file')} changed in ${where}` });
      }
    } catch (e) {
      const stopped = ctl.signal.aborted;
      const why = stopped ? errorMessage(ctl.signal.reason ?? e) : connectionText(errorMessage(e));
      log.step(stopped ? 'warn' : 'fail', why);
      log.finish('failed');
      t.result = { ...(t.result ?? { files: [] }), status: stopped ? 'stopped' : 'failed', error: why };
      // what the agent had changed by then is in the folder: shown, and Discard puts it back
      if (sent) this.adoptSkills(s, root, stateDirFor(root), skillsBefore, log);
      if (!t.result.files.length) {
        const files = await compare().catch(() => [] as FileChange[]);
        if (files.length) {
          t.result = { ...t.result, files, applied: true, diffPath: join(t.work!, 'changes.diff') };
          log.step('warn', `${plural(files.length, 'file')} changed before it ${stopped ? 'was stopped' : 'failed'} – ${files.length === 1 ? 'it is' : 'they are'} in ${where}; Discard puts ${files.length === 1 ? 'it' : 'them'} back`, files.map((f) => f.path));
        }
      }
      s.status = stopped ? 'stopped' : 'failed';
    } finally {
      // the message never reached the agent: what the conversation was told with it (the rules, the skills, a new
      // conversation of the agent) is told with the next one
      if (!has() && agentWas) s.agent = agentWas;
      if (has()) notesTold();
      // (a "/clear" that ended nothing – it was refused, or the project has a command of that name now: told with the next message)
      if (has() && !ended && untold.length) s.notes = [...untold, ...(s.notes ?? [])];
      // (… and what stood below one that was refused, the agent's answer to it: it heard none of that)
      if ((!has() || (alone && !ended && !heard)) && !this.onlyClears(s, t.text)) s.notes = [...(s.notes ?? []).filter((n) => !isUnread(n, t.text)), unreadNote(t.text, UNREAD[ctl.signal.aborted ? 0 : 1])];
      if (s.jira && branchesBefore && !branchesBefore.includes(branchOf(root) ?? branchesBefore[0])) this.keepWorkBranch(s.jira.key, root);
      if (late && t.result) {
        const [key, release] = [resolve(root), releaseFolder];
        log.step('info', 'what it changed in this folder is compared after the stop – shown below when it is known', [], { stage: 'apply' });
        t.result.comparing = true;
        this.folderBusy.set(key, COMPARING);
        void late.then((files) => {
          this.folderBusy.delete(key);
          this.leftFiles(s, t, files);
          release?.();
        });
      } else releaseFolder?.();
      if (h && onEvent) h.rt.off('event', onEvent);
      // its model is free for other work again
      if (h) this.host?.active(h, false);
      clearInterval(beat);
      this.runEvents.delete(s.id);
      this.endUsage(s.id);
    }
  }

  /** a turn cut off by the app closing: what it left in the folder is found from the record taken before it */
  private async recoverTurn(s: SessionData, t: Turn, before: string): Promise<void> {
    try {
      const look = this.turnChanges(new FolderSnapshot(s.project, join(stateDirFor(s.project), 'snapshot.git')), before, t);
      this.holdFolder(resolve(s.project), COMPARING, look);
      this.leftFiles(s, t, await look);
    } catch {
      // the record is gone: nothing to show
      this.leftFiles(s, t, []);
    }
  }

  /** what a turn that has ended left in the folder, known only now: shown, and Discard puts it back */
  private leftFiles(s: SessionData, t: Turn, files: FileChange[]): void {
    // (the app has closed: found again when it opens)
    if (this.disposed || !this.sessions.has(s.id) || (!files.length && !t.result?.comparing)) return;
    const { comparing: _c, ...result } = t.result ?? { status: 'stopped' as const, files: [] };
    t.result = { ...result, ...(files.length ? { files, applied: true, diffPath: join(t.work!, 'changes.diff') } : {}) };
    this.save(s);
    this.changed('session', s.id);
    this.changed('projects');
  }

  /** the files a turn changed (and its checkpoint and diff for Discard and View diff) */
  private async turnChanges(snap: FolderSnapshot, before: string, t: Turn, log?: WorkLog): Promise<FileChange[]> {
    const d = await snap.since(before, { checkpoint: join(t.work!, 'checkpoint.json'), diff: join(t.work!, 'changes.diff'), label: `${basename(t.work!)}: ${titleOf(t.text).split('\n')[0].slice(0, 120)}` });
    // a Turkish (Windows-1254) file the agent wrote back as UTF-8: put back in its encoding
    for (const r of d.reencoded ?? []) log?.step(r.lost ? 'warn' : 'info', `${r.path}: the agent wrote it as UTF-8 – put back in its encoding (${r.encoding})${r.lost ? `; ${plural(r.lost, 'character')} on the lines it changed could not be known again and are "?" – look at them` : ''}`);
    // another branch, a pull: its files are not the agent's changes, and Discard does not write the old ones over them
    if (d.brought) log?.step('git', `git brought ${plural(d.brought.files, 'file')} of other commits into the folder (${d.brought.how}) – not counted as changes of this turn, and Discard leaves ${d.brought.files === 1 ? 'it' : 'them'} as ${d.brought.files === 1 ? 'it is' : 'they are'}`, [], { stage: 'apply' });
    if (!d.files.length) return [];
    const counted = new Map(diffFiles(d.diff).map((f) => [f.path, f]));
    const unkept = d.files.filter((f) => f.unkept).map((f) => f.path);
    if (unkept.length) log?.step('info', `Discard cannot put ${unkept.length === d.files.length ? (unkept.length === 1 ? 'it' : 'them') : `${unkept.length} of them`} back: binary, or too large to keep`, unkept.slice(0, 200));
    return d.files.map((f) => ({ ...(counted.get(f.path) ?? { path: f.path, added: 0, removed: 0 }), ...(f.unkept ? { unkept: true as const } : {}) }));
  }

  /**
   * The agent asks before an action (a command, an edit outside the folder…): asked in the
   * session like the agent's questions – Allow, Allow all … for this session, Reject.
   */
  private async permissionAsk(s: SessionData, live: LiveTurn, a: PermissionAsk): Promise<PermissionAnswer> {
    // the step it asks for comes after its edits: they are first put back in their encoding (a command must not see the file as the edit tool wrote it)
    await live.settled?.();
    // the agent's own questions (Qwen Code's ask_user_question): asked as the agent's questions, its answers go back
    if (a.questions?.length) {
      const answers = await this.agentAsks(s, live, { questions: a.questions });
      return { optionId: a.options.find((o) => o.kind.startsWith('allow'))?.id ?? 'proceed_once', answers };
    }
    // the agent's plan: the person starts the changes or keeps planning – nothing allowed before answers it,
    // and keeping on planning is no refusal (the agent did what was asked)
    if (a.plan !== undefined) {
      const options = [
        { label: 'Start the changes', description: 'the agent stops planning and makes the changes in the plan' },
        { label: 'Keep planning', description: 'nothing is changed – write what the plan should do differently' },
      ];
      const [pick = ''] = await this.agentAsks(s, live, { questions: [{ question: `The plan is ready – start the changes?${a.plan ? `\n\n${a.plan}` : ''}`, header: 'Plan', options }] });
      if (pick === 'Start the changes') return 'allow';
      live.refused = { what: 'the plan', done: '', at: live.said?.text.length ?? 0, plan: true, ...DesktopService.ownWords(live, pick, options) };
      return 'reject';
    }
    const verb = a.step.kind === 'execute' ? 'run' : a.step.kind === 'edit' || a.step.kind === 'delete' || a.step.kind === 'move' ? 'change files' : a.step.kind === 'fetch' ? 'reach the network' : 'do this';
    // the second answer holds for every step of that kind in this session: an agent remembers it only
    // for the same command (OpenCode, Qwen Code), so the next command would be asked again
    if (s.allowed?.includes(a.step.kind)) return 'always';
    // it opens far more than the step asked about: the button itself says what, and for how long – not only its tooltip
    const [one, all] = ({ execute: ['command', 'commands'], edit: ['edit', 'edits'], delete: ['deletion', 'deletions'], move: ['move', 'moves'], fetch: ['network request', 'network requests'] } as Record<string, [string, string]>)[a.step.kind] ?? ['step like this', 'steps like this'];
    const every = `Allow all ${all} for this session`;
    const options = [
      { label: 'Allow', description: 'this time' },
      { label: every, description: `any ${one}, not only this one – none is asked again in this session` },
      { label: 'Reject', description: 'the agent does not do it' },
    ];
    const [pick = ''] = await this.agentAsks(s, live, { questions: [{ question: `The agent wants to ${verb}: ${a.step.title}${a.step.paths.length ? ` (${a.step.paths.join(', ')})` : ''}`, header: 'Permission', options }] });
    const answer = pick === 'Allow' ? 'allow' : pick === every ? 'always' : 'reject';
    if (answer === 'always') {
      s.allowed = [...new Set([...(s.allowed ?? []), a.step.kind])];
      this.save(s);
    }
    if (answer === 'reject') live.refused = { what: a.step.title.split('\n')[0].slice(0, 200), done: a.step.kind === 'execute' ? 'did not run it' : 'did not do it', at: live.said?.text.length ?? 0, ...DesktopService.ownWords(live, pick, options) };
    return answer;
  }

  /**
   * The person wrote an answer of their own where a step or a plan only takes a yes or a no: the step is not done, and
   * their words are the next message – the agent does not get them with its answer, and most end the turn there.
   */
  private static ownWords(live: LiveTurn, pick: string, options: Array<{ label: string }>): { told?: true } {
    if (!pick || options.some((o) => o.label === pick)) return {};
    DesktopService.queue(live, pick, 'task');
    return { told: true };
  }

  /** the router key of a model chosen by name (the gateway pins it); none: Auto */
  private modelKey(router: Router, model: string | undefined): string | undefined {
    if (!model) return undefined;
    return router.list().find((h) => h.caps.model === model || h.caps.key === model)?.caps.key;
  }

  /** when a project was last compared with its remote (root → time) */
  private readonly upstreamAt = new Map<string, number>();

  /**
   * The project's git submodules: the missing ones are fetched (git submodule update); when that
   * does not work, the person is asked whether to go on without them – the build will not run and
   * what uses them cannot be checked. The answer is kept for the same missing folders (asked again
   * after a day, when fetching is tried again). The analysis and the agent know what is missing.
   */
  private async submodules(s: SessionData, root: string, stateDir: string, live: { ctl: AbortController; log: WorkLog; answer?: (yes: boolean) => void }, ask = true): Promise<void> {
    const { log, ctl } = live;
    // (a turn that was stopped while they were fetched: what is half there is still taken away, and looks like code that is
    // here – or git still changes the branch, for a work of this folder that was stopped)
    const still = gitStillIn(resolve(root), true);
    if (still) {
      log.step('wait', 'git of the work that was stopped is still busy in this folder – this turn goes on when that is done', [], { stage: 'project' });
      await abortable(still, ctl.signal);
    }
    const found = findSubmodules(root);
    if (!found.all.length) {
      writeSubmoduleState(stateDir, undefined);
      return;
    }
    const prev = readSubmoduleState(stateDir);
    const accepted = (paths: string[]) => !!prev?.accepted && paths.length === prev.accepted.length && paths.every((p) => prev.accepted!.includes(p));
    const recent = !!prev && Date.now() - Date.parse(prev.at) < 24 * 3600_000;
    const skip = found.missing.length > 0 && recent && accepted(found.missing.map((m) => m.path));
    const step = found.missing.length && !skip ? log.step('git', `fetching ${plural(found.missing.length, 'missing submodule')}: ${found.missing.map((m) => m.path).join(', ')}`, [], { stage: 'project' }) : undefined;
    const state = await prepareSubmodules(root, stateDir, { fetch: !skip, signal: ctl.signal, error: skip ? prev?.error : undefined });
    if (!state) return;
    const fetched = found.missing.length - state.missing.length;
    if (!state.missing.length) {
      if (step !== undefined) log.add(step, [`fetched – ${plural(state.all.length, 'submodule')}, all here`]);
      else log.step('info', `submodules: ${plural(state.all.length, 'submodule')}, all here`, [], { stage: 'project' });
      return;
    }
    const names = state.missing.map((m) => m.path).join(', ');
    if (step !== undefined) log.add(step, [fetched ? `fetched ${fetched}; not fetched: ${names}` : 'not fetched', ...(state.error ? [`! ${state.error}`] : [])]);
    if (state.accepted || !ask) {
      log.step('info', state.accepted ? `going on without the submodules ${names} (you chose this earlier) – the agent is told their code is not here` : `the submodules ${names} are not here – the answer knows their code is missing`, [], { stage: 'project' });
      return;
    }
    const detail = [
      ...state.missing.map((m) => `${m.path}${m.url ? ` – ${m.url}` : ''}`),
      ...(state.error ? [`git: ${state.error}`] : []),
      'Without them the build will not run here, and the code that uses them cannot be checked by building.',
    ];
    const text = `${plural(state.missing.length, 'submodule')} of the project ${state.missing.length === 1 ? 'is' : 'are'} not here and could not be fetched. Go on without ${state.missing.length === 1 ? 'it' : 'them'}?`;
    log.step('wait', text, detail, { stage: 'project' });
    const yes = await this.askUser(s, live, { text, detail, yes: 'Go on without them', no: 'Stop' }, 'submodules could not be fetched');
    if (!yes) {
      ctl.abort(new Error(`stopped: the submodules ${names} are not here – fetch them (git submodule update --init --recursive) and start again`));
      ctl.signal.throwIfAborted();
    }
    writeSubmoduleState(stateDir, { ...state, accepted: state.missing.map((m) => m.path) });
    log.step('info', `going on without ${names} – the agent is told their code is not here`, [], { stage: 'project' });
  }

  /** Ask the user a question the work waits on (two answers); true for `yes`. Stop rejects. */
  private async askUser(s: SessionData, live: { ctl: AbortController; answer?: (yes: boolean) => void }, q: NonNullable<SessionData['question']>, note: string): Promise<boolean> {
    const { ctl } = live;
    s.status = 'waiting';
    s.question = q;
    this.emit('notify', { title: 'Kurultay: a question', body: `${basename(s.project)} – ${s.title}: ${note}` });
    this.save(s);
    this.changed('session', s.id);
    this.changed('projects');
    return new Promise<boolean>((res, rej) => {
      const stop = () => rej(ctl.signal.reason instanceof Error ? ctl.signal.reason : new Error('stopped by you'));
      if (ctl.signal.aborted) return stop();
      ctl.signal.addEventListener('abort', stop, { once: true });
      live.answer = (v) => {
        ctl.signal.removeEventListener('abort', stop);
        res(v);
      };
    }).finally(() => {
      live.answer = undefined;
      s.question = undefined;
      s.status = 'running';
      this.save(s);
      this.changed('session', s.id);
    });
  }

  /** the questions about a model that does not answer, by the run's name (a session's id, a review's label) */
  private readonly stuckRuns = new Map<string, StuckQuestion & { choose: (model: string | undefined) => void }>();

  /**
   * The model of a run does not answer: the person picks another one – the session's (the review's) from then on – or the
   * same one is tried again, by itself when the time is up. One question on the screen however often it is tried: it
   * stays while the model is tried again (another one can still be picked), and only its time starts anew.
   */
  private stuckAsk(run: string, name: string, log: { step: (kind: 'wait' | 'model', text: string) => void }, o: { s?: SessionData; onModel: (model: string) => void }): Pick<RunOptions, 'onStuck' | 'onAnswer'> {
    const { s } = o;
    this.stuckRuns.delete(run);
    let told = '';
    const show = (): void => {
      if (s) this.changed('session', s.id);
      else this.changed(run.startsWith('local-review:') ? 'local-review' : 'reviews', run.slice(run.indexOf(':') + 1));
      this.changed('projects');
    };
    const drop = (): void => {
      if (this.stuckRuns.delete(run)) show();
    };
    return {
      onAnswer: drop,
      onStuck: (m, signal) => new Promise<StuckAnswer>((resolve) => {
        const model = short(m.model);
        const conn = m.error ? connectionText(m.error) : '';
        const text = m.error ? `${model} does not answer: ${(conn === m.error ? httpText(conn) : conn).replace(/; the next check tries again$/, '')}` : `${model} has not answered for ${spanText(m.waitedMs)}`;
        const names = m.others.map(short);
        // (two servers with a model of one name: by its key)
        const others = m.others.map((key, i) => ({ key, name: names.indexOf(names[i]) === names.lastIndexOf(names[i]) ? names[i] : key }));
        const q: StuckQuestion & { choose: (to: string | undefined) => void } = {
          text, model, others, retryAt: m.retryAt,
          choose: (to) => {
            const next = others.find((x) => x.key === to);
            if (!next) return resolve('retry');
            o.onModel(next.name);
            log.step('model', `you chose ${next.name}: it goes on with it from here`);
            m.move(next.key);
            resolve({ model: next.key });
            drop();
          },
        };
        this.stuckRuns.set(run, q);
        if (told !== m.model) {
          log.step('wait', `${text} – go on with another model, or it is tried again`);
          this.emit('notify', { title: 'Kurultay: a model does not answer', body: `${name}: ${text}` });
        }
        told = m.model;
        if (s?.status === 'running') s.status = 'waiting';
        show();
        signal.addEventListener('abort', () => {
          if (s?.status === 'waiting') s.status = 'running';
          if (this.stuckRuns.get(run) !== q) return;
          if (signal.reason === 'again') q.tryingSince = Date.now();
          else this.stuckRuns.delete(run);
          show();
        }, { once: true });
      }),
    };
  }

  /** the question about a run's model, for its screen (times as spans: the window's clock may be another one) */
  private stuckOf(run: string) {
    const q = this.stuckRuns.get(run);
    return q ? { stuck: { run, text: q.text, model: q.model, others: q.others, leftMs: Math.max(0, q.retryAt - Date.now()), ...(q.tryingSince ? { tryingMs: Date.now() - q.tryingSince } : {}) } } : {};
  }

  private answerStuck(run: string, model: string | undefined) {
    const q = this.stuckRuns.get(run);
    if (!q) throw new Error('the model is not asked about any more');
    if (model && !q.others.some((o) => o.key === model)) throw new Error(`no such model: ${model}`);
    q.choose(model);
    return { ok: true };
  }

  private answer(id: string, yes: boolean) {
    const live = this.running.get(id);
    if (!live?.answer) throw new Error('nothing waits for an answer');
    live.answer(yes);
    return { ok: true };
  }

  private reply(id: string, answers: string[]) {
    const live = this.running.get(id);
    if (!live?.reply) throw new Error('nothing waits for an answer');
    const s = this.get(id);
    const n = s.ask?.questions.length ?? 0;
    if (answers.length !== n || answers.some((a) => !a.trim())) throw new Error(`answer every question (${n})`);
    answers.forEach(fewFiles);
    // (the files in the answers go with the session)
    const files = answers.flatMap((a) => filesIn(a).map(markOf));
    const turn = s.turns.at(-1);
    if (files.length && turn) turn.answered = [...(turn.answered ?? []), ...files];
    live.reply(answers.map((a) => a.trim()));
    return { ok: true };
  }

  /**
   * The agent asks (ask_user, as in Qwen Code): one to four questions with their options in the
   * session; the work waits for the answers (Stop ends it). Questions and answers go into the work log.
   */
  private agentAsks(s: SessionData, live: LiveTurn, q: { questions: AskQuestion[] }): Promise<string[]> {
    // one question at a time: an agent that asks for two steps at once (Goose runs tools in
    // parallel) gets the second one asked once the first is answered – not lost behind it
    const mine = (live.asking ?? Promise.resolve()).catch(() => undefined).then(() => this.askNow(s, live, q));
    live.asking = mine.catch(() => undefined);
    return mine;
  }

  private async askNow(s: SessionData, live: LiveTurn, q: { questions: AskQuestion[] }): Promise<string[]> {
    const { log, ctl } = live;
    for (const x of q.questions) log.step('wait', `the agent asks: ${x.question}`, x.options.map((o) => `${o.recommended ? '(recommended) ' : ''}${o.label} – ${o.description}`), { stage: 'agent' });
    s.status = 'waiting';
    s.ask = { questions: q.questions };
    this.emit('notify', { title: 'Kurultay: the agent asks', body: `${basename(s.project)} – ${q.questions[0].question.slice(0, 120)}${q.questions.length > 1 ? ` (+${q.questions.length - 1})` : ''}` });
    this.save(s);
    this.changed('session', s.id);
    this.changed('projects');
    const answers = await new Promise<string[]>((res, rej) => {
      const stop = () => rej(ctl.signal.reason instanceof Error ? ctl.signal.reason : new Error('stopped by you'));
      if (ctl.signal.aborted) return stop();
      ctl.signal.addEventListener('abort', stop, { once: true });
      live.reply = (v) => {
        ctl.signal.removeEventListener('abort', stop);
        res(v);
      };
    }).finally(() => {
      live.reply = undefined;
      s.ask = undefined;
      s.status = 'running';
      this.save(s);
      this.changed('session', s.id);
    });
    q.questions.forEach((x, i) => log.step('change', `you answered: ${titleOf(answers[i] ?? '').split('\n')[0].slice(0, 160)}`, [x.question], { stage: 'agent' }));
    return answers;
  }

  private giveCredentials(id: string, v: GitSecret | undefined) {
    const live = this.running.get(id);
    if (!live?.credentials) throw new Error('nothing waits for credentials');
    if (v && !v.pass) throw new Error('write the password, token or passphrase – or skip');
    live.credentials(v);
    return { ok: true };
  }

  /** what the user typed for a git server, by remote URL: kept in memory until the app closes, never on disk (the token of the settings is read from there each time: a new one holds at once) */
  private gitSecrets = new Map<string, GitSecret>();

  /**
   * Before a turn in a project session: fetch the branch's upstream (the work tree stays as it is)
   * and say whether the branch is behind it. Behind only: ask to pull (a fast-forward). Diverged:
   * ask to go on as it is or stop. A server that asks for credentials gets what the user types
   * (asked in the session; GitLab's token from the settings is tried first on its host).
   */
  private async upToDate(s: SessionData, live: LiveTurn, cfg: KurultayConfig): Promise<void> {
    const { log, ctl } = live;
    const root = s.project;
    const up = await abortable(upstreamOf(root), ctl.signal);
    if ('none' in up) {
      log.step('info', `git: ${up.none} – not compared with a server`, [], { stage: 'project' });
      return;
    }
    const host = remoteHost(up.url) || up.remote;
    let secret = this.gitSecrets.get(up.url) ?? gitlabSecret(cfg, up.url);
    const step = log.step('run', `git: fetching ${up.upstream} to compare the branch ${up.branch} with it`, [], { stage: 'project' });
    for (let tries = 0; ; tries++) {
      const r = await fetchUpstream(root, up, { secret, askpassDir: join(kurultayHome(), 'bin'), signal: ctl.signal });
      // the server took what was typed (it answered, or failed for another reason): kept for the next turns
      if (secret && tries && (r.ok || !r.auth)) this.gitSecrets.set(up.url, secret);
      if (r.ok) break;
      if (r.hostKey) {
        log.step('warn', `git: the SSH host key of ${host} is not known (or changed) – run git fetch once in a terminal and accept it; going on without comparing`, [r.error], { stage: 'project' });
        return;
      }
      if (!r.auth || tries >= 3) {
        log.step('warn', `git: could not fetch ${up.remote} – going on without comparing`, [r.error], { stage: 'project' });
        return;
      }
      this.gitSecrets.delete(up.url);
      // the user name: the one in the URL, else the one typed last (not GitLab's "oauth2" of its token)
      const typed = tries > 0 ? secret?.user : undefined;
      secret = await this.askCredentials(s, live, { kind: r.auth, host, remote: up.remote, user: remoteUser(up.url) ?? typed, retry: tries > 0 });
      if (!secret) {
        log.step('info', `git: not compared with ${up.upstream} (you skipped the credentials)`, [], { stage: 'project' });
        return;
      }
      log.add(step, [`trying again with what you typed (${r.auth === 'ssh' ? 'the key\'s passphrase' : 'user name and password'})`]);
    }
    const ab = await abortable(aheadBehind(root), ctl.signal);
    if (!ab) return;
    if (!ab.behind) {
      log.step('info', ab.ahead ? `git: ${up.branch} is ${plural(ab.ahead, 'commit')} ahead of ${up.upstream} (not pushed yet)` : `git: ${up.branch} is up to date with ${up.upstream}`, [], { stage: 'project' });
      return;
    }
    if (!ab.ahead) {
      const text = `${up.upstream} has ${plural(ab.behind, 'commit')} your branch ${up.branch} does not have. Pull ${ab.behind === 1 ? 'it' : 'them'} first?`;
      const detail = ['Pull brings your branch up to it (a fast-forward; your uncommitted changes stay as they are).', 'Go on as it is: Kurultay works on the code as it is on your disk.'];
      log.step('wait', text, detail, { stage: 'project' });
      if (!(await this.askUser(s, live, { text, detail, yes: 'Pull', no: 'Go on as it is' }, `${up.branch} is behind ${up.upstream}`))) {
        log.step('info', `goes on with ${up.branch} as it is (your choice)`, [], { stage: 'project' });
        return;
      }
      // (git is not killed while it writes files: a stopped turn ends, and the next one in this folder waits for the pull)
      const pull = fastForward(root);
      const err = await abortable(pull, ctl.signal).catch((e: unknown) => {
        this.holdFolder(resolve(root), `the pull of ${up.upstream} is still going on in this folder`, pull);
        throw e;
      });
      if (err) log.step('warn', `git: could not pull ${up.upstream} – going on as it is`, [err], { stage: 'project' });
      else log.step('ok', `git: pulled ${plural(ab.behind, 'commit')} – ${up.branch} is up to date with ${up.upstream}`, [], { stage: 'project' });
      return;
    }
    const text = `Your branch ${up.branch} and ${up.upstream} have diverged: ${plural(ab.ahead, 'commit')} only on yours, ${plural(ab.behind, 'commit')} only on ${up.upstream}. Kurultay does not merge them – go on with your branch as it is, or stop and bring them together yourself?`;
    log.step('wait', text, [], { stage: 'project' });
    if (!(await this.askUser(s, live, { text, detail: [], yes: 'Go on as it is', no: 'Stop' }, `${up.branch} and ${up.upstream} have diverged`))) ctl.abort(new Error(`stopped: ${up.branch} and ${up.upstream} have diverged – merge or rebase them, then send the request again`));
    else log.step('info', `goes on with ${up.branch} as it is (your choice)`, [], { stage: 'project' });
  }

  /** Ask the user for a git server's credentials in the session; nothing when they skip. Stop rejects. */
  private async askCredentials(s: SessionData, live: LiveTurn, c: NonNullable<SessionData['credentials']>): Promise<GitSecret | undefined> {
    const { ctl } = live;
    s.status = 'waiting';
    s.credentials = c;
    this.emit('notify', { title: 'Kurultay: credentials', body: `${basename(s.project)} – ${c.host} asks for ${c.kind === 'ssh' ? 'your SSH key\'s passphrase' : 'a user name and password'}` });
    this.save(s);
    this.changed('session', s.id);
    this.changed('projects');
    return new Promise<GitSecret | undefined>((res, rej) => {
      const stop = () => rej(ctl.signal.reason instanceof Error ? ctl.signal.reason : new Error('stopped by you'));
      if (ctl.signal.aborted) return stop();
      ctl.signal.addEventListener('abort', stop, { once: true });
      live.credentials = (v) => {
        ctl.signal.removeEventListener('abort', stop);
        res(v);
      };
    }).finally(() => {
      live.credentials = undefined;
      s.credentials = undefined;
      s.status = 'running';
      this.save(s);
      this.changed('session', s.id);
    });
  }

  private async openProject(root: string, bus: EventBus, s?: SessionData): Promise<App> {
    const app = await createApp({ root, bus, requireModels: true, discoverTimeoutMs: this.opts.discoverTimeoutMs ?? 20_000 });
    app.router.pinned = s?.model;
    this.pauseSilent(app.router);
    return app;
  }

  /** What this run knows goes into the work: a model with a red mark is not the one the work waits for first. */
  private pauseSilent(router: Router): void {
    // paused from when it was found silent, not from now: after the pause the work tries it, and
    // its mark follows – a model that is back does not stay red until somebody tests it
    for (const h of router.list()) {
      const k = this.known(h.caps.key);
      if (k && !k.ok && !k.slow) router.markSilent(h.caps.key, k.at);
    }
  }

  /**
   * Say which model the work runs on. Auto takes a model no other work uses; a model chosen by name is used even when
   * the Jira work, another session or a review runs on it – so a session never waits for another work.
   */
  private async waitForModel(router: Router, s: SessionData, log: WorkLog, agent: AgentId): Promise<void> {
    const least = leastWindow(agent, 'session');
    const fits = (h: ModelHandle) => h.caps.nativeTools && h.caps.contextWindow >= least && h.caps.reachable !== false;
    const ready = router.rankForAgents().filter((h) => h.caps.nativeTools && h.caps.contextWindow >= least);
    // every model that fits is paused (one stopped answering a moment ago): the first back, and when
    const next = router.list().filter((h) => fits(h) && h.health.circuitOpenUntil > Date.now()).sort((a, b) => a.health.circuitOpenUntil - b.health.circuitOpenUntil)[0];
    // the other works on a model: Auto takes a free one first; a model chosen by name is shared with them
    const held = this.host?.held() ?? new Map<string, string[]>();
    const auto = leastUsed(ready, (h) => h.caps.key, held);
    const free = auto && !held.has(auto.caps.key) ? auto : undefined;
    const best = auto?.caps.model ?? (next ? `${next.caps.model} once its pause ends (${Math.ceil((next.health.circuitOpenUntil - Date.now()) / 1000)} s)` : 'no model');
    const also = (model: string | undefined): string[] => {
      const by = [...held].filter(([k]) => router.get(k)?.caps.model === model).flatMap(([, w]) => w.map((x) => this.workName(x)));
      return by.length ? [`${model} also works for ${by.join(', ')} – works share a model`] : [];
    };
    // a model an agent cannot use: no native tool calls, or a window too small for an agent's prompt
    const chosen = s.model ? router.list().find((h) => h.caps.model === s.model) : undefined;
    const unfit = s.model && !chosen ? 'it is not among the models of Settings › Models' : chosen && (!chosen.caps.nativeTools ? 'it does not call tools natively' : chosen.caps.contextWindow < least ? `its context window (${chosen.caps.contextWindow} tokens) is too small for ${AGENTS[agent].title}` : '');
    // the model, as each turn's foot names it too: said when it is not the one of the turn before – a model that cannot
    // work, none free or one shared with another work is said every time
    const plain = (what: string) => {
      if (this.saidModel.get(s.id) !== what) log.step('model', what, [], { stage: 'project' });
      this.saidModel.set(s.id, what);
    };
    const always = (what: string, detail: string[]) => {
      log.step('model', what, detail, { stage: 'project' });
      this.saidModel.delete(s.id);
    };
    if (unfit) always(`${s.model} (your choice) cannot work with an agent – ${unfit}; ${best} works on it`, also(auto?.caps.model));
    else if (s.model && !also(s.model).length) plain(`works on ${s.model} (your choice)`);
    else if (s.model) always(`works on ${s.model} (your choice)`, also(s.model));
    else if (!ready.length) always(`no model can take it now – works on ${best}`, []);
    else if (free) plain(`works on ${best} (Auto: the best free model)`);
    else always(`works on ${best} (Auto: every model works for another work now – it shares the one with the fewest works)`, also(best));
  }

  /**
   * What the person is told where they choose an agent and its model, before it starts: the context window of the model
   * the work goes to is too small for this agent, or only just large enough. `stops`: no other model can take the work
   * either – it is not started.
   */
  private windowSays(work: AgentWork, wanted: string, model = ''): SmallWindow | undefined {
    const agent = agentFor(wanted || this.agentChoice(work));
    let router: Router;
    try {
      router = this.agentRouter();
    } catch {
      return undefined; // (what is wrong with the settings is said by the work itself)
    }
    const able = router.list().filter((h) => h.caps.nativeTools && h.caps.reachable !== false).sort((a, b) => b.caps.contextWindow - a.caps.contextWindow);
    const chosen = able.find((h) => h.caps.key === this.modelKey(router, model));
    const hold = able.filter((h) => h.caps.contextWindow >= leastWindow(agent, work));
    // (Auto takes the free one of those that can)
    const auto = leastUsed(router.rankForAgents().filter((h) => hold.includes(h)), (h) => h.caps.key, this.host?.held() ?? new Map<string, string[]>()) ?? hold[0];
    const h = chosen ?? auto ?? able[0];
    const says = h && smallWindow(agent, work, h.caps.contextWindow, `${h.caps.model}'s`);
    if (!says?.stops || !auto) return says;
    return { text: `${says.text} Until then ${auto.caps.model} works on it.`, stops: false };
  }

  /** an agent that cannot do its work in the window of any model is not started: said in the words of windowSays */
  private windowHolds(work: AgentWork, agent: string, model?: string): void {
    const says = this.windowSays(work, agent, model);
    if (says?.stops) throw new Error(says.text);
  }

  /** … and neither is Fix with AI, before anything is made for it: the work there is keeps its agent and model, a new one has those of a session */
  private fixHolds(id: string): void {
    const work = this.mrFixes.now().find((x) => x.id === id);
    const s = work && this.get(work.session);
    this.windowHolds('session', s?.agent?.id ?? '', s?.model);
  }

  /** a work by the label of its run: a session's title, a review, a Jira issue */
  private workName(label: string): string {
    if (/^review:/.test(label)) return `the review of ${label.slice(7)}`;
    if (/^local-review:/.test(label)) return `the review of ${basename(label.slice(13))}`;
    if (/^jira:/.test(label)) return `Jira ${label.slice(5)}`;
    try {
      return `the session "${this.get(label).title}"`;
    } catch {
      return label;
    }
  }

  // ---------- the bundled agents ----------

  /** projects whose once-per-run work (remote, submodules) was done */
  private readonly preparedProjects = new Set<string>();
  /** the gateway's events of a run, by its key's label (a session id) */
  private readonly runEvents = new Map<string, (e: KEvent) => void>();
  private readonly agentBus = new EventBus();
  private host?: AgentHost;
  private routerCache?: { at: number; router: Router; sig: string };

  /** the app's agents (started on first use) */
  private gitLook?: ReturnType<typeof setTimeout>;
  private gitLookEvery?: ReturnType<typeof setInterval>;
  /** one read of the git server (the Review list, kept for the screen); the foot's mark follows what came */
  private async lookAtGit(): Promise<void> {
    if (this.closing) return;
    // the merge requests of the Jira work too: their comments, and whether one was merged (its work tree goes)
    try {
      if (this.userConfig().jira?.url) void this.readMrComments();
      if (this.queuePlaces === 'waits') this.pumpQueue();
    } catch {
      /* no settings that can be read */
    }
    const before = this.reviews.lastRead()?.ok;
    const l = await this.reviews.list().catch(() => undefined);
    if (l?.configured && this.reviews.lastRead()?.ok !== before) this.changed('status');
  }

  /**
   * Skills the agent wrote into the project in its own place (.opencode/skills, .qwen/skills …) during
   * the turn: moved whole into Kurultay's skills of the project, and said. Nothing of them stays in
   * the project; the turn's changes no longer show them.
   */
  private adoptSkills(s: SessionData, root: string, stateDir: string, before: ReturnType<typeof agentSkillsBefore> | undefined, log: WorkLog): void {
    if (!before) return;
    try {
      const tracked = (p: string) => gitNow(root, ['ls-files', '--error-unmatch', '--', p]).code === 0;
      const moved = adoptAgentSkills(root, join((s.jira && this.issueSkillsPlace(s.jira.key)?.state) || stateDir, 'skills'), before, tracked);
      if (!moved.length) return;
      log.step('change', `${plural(moved.length, 'skill')} the agent wrote into the project ${moved.length === 1 ? 'is' : 'are'} in Kurultay's skills of this project now (Skills › Project) – moved whole, with ${moved.length === 1 ? 'its' : 'their'} files`, moved.map((m) => `${m.from} → ${m.name}`), { stage: 'agent' });
      this.changed('skills');
    } catch (e) {
      log.step('warn', `the skills the agent wrote into the project could not be moved to Kurultay's skills: ${errorMessage(e)}`, [], { stage: 'agent' });
    }
  }

  /** why the bundled agents could not be unpacked, said where an agent is missing */
  private agentsError?: string;
  /**
   * The bundled agents ready to start: the package's pack unpacked when it is not (the first start
   * of these agents, or an antivirus took a program away since); nothing when the package has none.
   */
  private async agentsReady(): Promise<void> {
    try {
      await ensureAgents(this.opts.agentsPackage ?? PKG_ROOT, kurultayHome());
      this.agentsError = undefined;
    } catch (e) {
      this.agentsError = `the bundled agents could not be unpacked: ${errorMessage(e)}`;
    }
  }

  private async agentHost(): Promise<AgentHost> {
    await this.agentsReady();
    if (!this.host) {
      this.agentBus.on('event', (e: KEvent) => {
        this.noteSight(e);
        const label = typeof e.data?.label === 'string' ? e.data.label : undefined;
        if (label) this.runEvents.get(label)?.(e);
      });
      this.host = new AgentHost({ router: () => this.agentRouter(), bus: this.agentBus, clientVersion: this.version(), settings: (a) => this.agentSettings(a), permissions: () => this.agentPermissions(), ...(this.opts.agentStuckMs !== undefined ? { stuckMs: this.opts.agentStuckMs } : {}), ...(this.opts.agentCommandMs !== undefined ? { commandMs: this.opts.agentCommandMs } : {}), ...(this.opts.agentStopMs !== undefined ? { stopMs: this.opts.agentStopMs } : {}), ...(this.opts.holdIdleMs !== undefined ? { holdIdleMs: this.opts.holdIdleMs } : {}), ...(this.opts.modelSlowMs !== undefined ? { slowMs: this.opts.modelSlowMs } : {}), ...(this.opts.modelRetryMs !== undefined ? { retryMs: this.opts.modelRetryMs } : {}) });
    }
    return this.host;
  }

  /**
   * The router the gateway picks models with: the configured models with what was measured, the
   * models this run found silent paused, the model the Jira work keeps left out. Rebuilt when the
   * settings or the measurements change.
   */
  private agentRouter(): Router {
    const cfg = this.userConfig();
    const prof = loadProfile();
    const sig = JSON.stringify([cfg.endpoints, cfg.models, cfg.llm, prof?.models.map((m) => [m.key, m.reachable, m.contextWindow, m.nativeTools, m.tokensPerSec]), this.checks().models?.at]);
    const c = this.routerCache;
    if (c && c.sig === sig) {
      this.pauseSilent(c.router);
      return c.router;
    }
    const router = new Router(cfg, this.agentBus);
    const eps = cfg.endpoints.filter((e) => !e.disabled);
    const profile = (prof?.models ?? []).filter((m) => eps.some((e) => e.name === m.endpoint && (!e.models?.length || e.models.includes(m.model))));
    const known = new Set(profile.map((m) => m.key));
    // a model the full probe never measured: what the quick test found (tools, window, speed) over the defaults
    const quick = this.checks().models;
    // an endpoint that lists no models: the ones its server named in the quick test
    const ids = (e: (typeof eps)[number]): string[] => (e.models?.length ? e.models : (quick?.rows ?? []).filter((r) => r.key.endsWith(`@${e.name}`)).map((r) => r.key.slice(0, -(e.name.length + 1))));
    const fresh = eps.flatMap((e) => ids(e).map((m) => defaultCapabilities(m, e.name)).filter((x) => !known.has(x.key))).map((c) => {
      const r = quick?.rows.find((x) => x.key === c.key);
      if (!r?.reachable) return c;
      return { ...c, ...(r.nativeTools !== undefined ? { nativeTools: r.nativeTools } : {}), ...(r.contextWindow ? { contextWindow: r.contextWindow } : {}), ...(r.tokensPerSec ? { tokensPerSec: r.tokensPerSec, ttftMs: r.ttftMs ?? 0 } : {}) };
    });
    router.register([...profile, ...fresh]);
    this.addSight(router);
    this.pauseSilent(router);
    this.routerCache = { at: Date.now(), router, sig };
    return router;
  }

  /** the agent chosen for a kind of work in Settings › Agent */
  private agentChoice(kind: 'session' | 'jira' | 'review' | 'permissions'): string | undefined {
    try {
      const a = (this.userConfig() as KurultayConfig & { agents?: Record<string, unknown> }).agents;
      return typeof a?.[kind] === 'string' ? (a[kind] as string) : undefined;
    } catch {
      return undefined;
    }
  }

  /** runnableAgent, with why the pack could not be unpacked when that is the reason */
  private runnable(wanted: AgentId): { agent: AgentId; missing?: string } {
    const r = runnableAgent(wanted);
    return r.missing && this.agentsError ? { ...r, missing: `${r.missing} (${this.agentsError})` } : r;
  }

  /** the bundled agents (Settings › Agents): name, pinned version, whether it is in the package, what each kind of work uses */
  private agentsList() {
    const use = { session: agentFor(this.agentChoice('session')), jira: agentFor(this.agentChoice('jira')), review: agentFor(this.agentChoice('review')) };
    // being unpacked: an agent of the pack is there in a moment
    const pkg = this.opts.agentsPackage ?? PKG_ROOT;
    const preparing = agentsUnpacking(pkg, kurultayHome());
    return {
      agents: AGENT_IDS.map((id) => ({ id, title: AGENTS[id].title, version: specFor(id).version, installed: agentAvailable(id, pkg), uses: (['session', 'jira', 'review'] as const).filter((k) => use[k] === id) })),
      ...(preparing ? { preparing: true } : {}),
    };
  }

  /** "Check": the agent is started, answers the ACP handshake, and is stopped again – no model is asked */
  private async agentCheck(id: string): Promise<{ ok: boolean; version?: string; ms: number; error?: string }> {
    if (!isAgentId(id)) throw new Error(id ? `no such agent: ${id}` : 'which agent?');
    const t0 = Date.now();
    const host = await this.agentHost();
    const label = `check:${id}`;
    const cwd = join(kurultayHome(), 'agents', id, 'check');
    mkdirSync(cwd, { recursive: true });
    try {
      const h = await host.run(id, label, { cwd, purpose: 'test', label, permissions: 'read-only', home: join(kurultayHome(), 'agents', id) });
      return { ok: true, version: h.rt.init?.agentInfo?.version ?? h.rt.spec.version, ms: Date.now() - t0 };
    } catch (e) {
      return { ok: false, ms: Date.now() - t0, error: errorMessage(e) };
    } finally {
      await host.end(id, label).catch(() => undefined);
    }
  }

  /** an agent the window names */
  private agentId(v: string): AgentId {
    if (!isAgentId(v)) throw new Error(v ? `no such agent: ${v}` : 'which agent?');
    return v;
  }

  /** Settings › Agents › Agent Core of one agent: every setting with its value, what Kurultay locks and why */
  private agentCore(id: AgentId) {
    const schema = coreSchema(id);
    const values = readAgentCore(id);
    return { id, title: AGENTS[id].title, version: schema.version, pinned: AGENTS[id].version, source: schema.source, file: `settings.json: agentCore.${id}`, fields: coreFields(id, values), changed: Object.keys(values).length };
  }

  /** an agent named by the window for one run; empty: the one of the settings */
  private agentArg(v: string): AgentId | undefined {
    if (!v) return undefined;
    if (!isAgentId(v)) throw new Error(`no such agent: ${v}`);
    return v;
  }

  /** what the agent of a project session asks before (Settings › Agents › Ask before) */
  private agentPermissions(): PermissionPolicy {
    const v = this.agentChoice('permissions');
    return v === 'ask-all' || v === 'auto' ? v : 'ask-commands';
  }

  /** the user's own MCP servers (Settings › Agents), for every agent run */
  private userMcp(): McpStdio[] {
    try {
      return userMcpServers(this.userConfig().mcp?.servers);
    } catch {
      return [];
    }
  }

  /** what a new agent session is told about the project: the build commands, rules and skills set in Kurultay */
  private guidance(root: string, stateDir: string, agent: AgentId | undefined, o: { steps?: SkillTag[]; writesSkills?: string }): Guidance {
    return agentGuidance(root, stateDir, { ...this.guidanceOptions(root, agent), ...o });
  }

  private guidanceOptions(root: string, agent?: AgentId): GuidanceOptions {
    let cfg: KurultayConfig;
    try {
      // a project's kurultay.config.json may set its own build and test commands
      cfg = loadConfig(root).config;
    } catch {
      cfg = this.userConfig();
    }
    return { extraPaths: cfg.skills.paths, disabled: cfg.skills.disabled, includeUser: cfg.skills.includeUser !== false, commands: cfg.verify, ...(this.opts.agentPlatform ? { platform: this.opts.agentPlatform } : {}), ...(agent && AGENTS[agent].unixShell?.(this.agentSettings(agent)) ? { unixShell: true } : {}) };
  }

  /** an agent's own settings (Settings › Agents › Agent Core): the setting keys with their values */
  private agentSettings(agent: AgentId): Record<string, unknown> | undefined {
    try {
      const a = (this.userConfig() as KurultayConfig & { agentCore?: Record<string, Record<string, unknown>> }).agentCore;
      return a?.[agent];
    } catch {
      return readAgentCore(agent);
    }
  }

  // ---------- Jira ----------

  private issueState(): IssueStateFile {
    return readJson<IssueStateFile>(join(kurultayHome(), 'jira-state.json')) ?? { issues: {} };
  }

  /** … to write it again: what is in a file that cannot be read now is not written over */
  private issueStateToChange(): IssueStateFile {
    return readStateFile(join(kurultayHome(), 'jira-state.json'));
  }

  /**
   * Where an issue is worked on is chosen in Run's and Queue's window and kept. A work without a kept place was handed
   * over by its description (an earlier version, the command line): the place it has is kept now, once – what the
   * description says is not read again, only where the command line has worked on it since. `listed`: Jira's list, just
   * read; without it only what is sure is kept.
   */
  private keepPlaces(listed?: JiraIssue[]): void {
    try {
      const all = this.issueState();
      const found: Record<string, IssueChoice> = {};
      const waits = listed ? this.queue().items.filter((i) => !i.review).map((i) => i.key) : [];
      for (const key of new Set([...Object.keys(all.issues), ...waits])) {
        const st = all.issues[key] as (IssueStateFile['issues'][string] & Parameters<typeof mrRefOf>[0] & { repo?: string; target?: string; description?: string }) | undefined;
        const had = all.choices?.[key];
        if ((had && !had.said) || st?.status === 'no-repo') continue;
        const own = st?.repo ?? st?.mrRef?.repo ?? st?.mrNotes?.repo ?? st?.ci?.repo;
        if (had) {
          const { source } = had;
          const now = source.kind === 'git' ? { ...source, repo: own ?? source.repo, target: st?.target ?? source.target } : source;
          if (JSON.stringify(now) !== JSON.stringify(source)) found[key] = { ...had, source: now };
          continue;
        }
        const { repos, mention } = this.userConfig().jira ?? {};
        // (its description as the work follows it, before the one of now)
        const description = st?.description ?? listed?.find((i) => i.key === key)?.description;
        const issue = description === undefined ? undefined : { project: key.replace(/-\d+$/, ''), description };
        const repo = own ?? (issue && repoFor(issue, repos, undefined, mention)) ?? (listed && st ? mrRefOf(st)?.repo : undefined);
        if (!repo) continue;
        found[key] = { source: { kind: 'git', repo, target: st?.target ?? (issue && targetBranchFor(issue, mention)) ?? '' }, mode: 'auto', said: true, at: st?.at ?? new Date().toISOString() };
      }
      if (!Object.keys(found).length) return;
      // (one that cannot be read is kept beside it)
      const file = join(kurultayHome(), 'jira-state.json');
      const now = readStateFile(file);
      writeJson(file, { ...now, choices: { ...now.choices, ...found } });
    } catch {
      /* no settings that can be read: the next read of the list */
    }
  }

  /** The server's repository an issue is done in: the one chosen for it, else what the settings name for its Jira project (jira.repos). */
  private repoOf(key: string, cfg: KurultayConfig, src = readChoice(key)?.source): string | undefined {
    return src?.kind === 'git' ? src.repo : src ? undefined : projectRepo(key.replace(/-\d+$/, ''), cfg.jira?.repos);
  }

  private async jiraList(refresh: boolean) {
    let cfg: KurultayConfig;
    try {
      cfg = this.userConfig();
    } catch (e) {
      return { configured: false, error: errorMessage(e), issues: [], running: undefined };
    }
    if (!cfg.jira?.url) return { configured: false, issues: [], running: undefined };
    if (refresh || this.jiraOld() || Date.now() - this.jiraFetchedAt > 60_000) {
      // what runs, and its Stop, are shown at once; what Jira says now (a slow one takes up to a minute) follows
      const works = this.jiraLater || !!this.jira || this.manualRuns.size > 0;
      const first = !this.jiraFetchedAt;
      const read = refresh ? this.readJira(cfg) : this.jiraRead(cfg);
      if (refresh) await read;
      else await orKnown<unknown>(read, { issues: this.jiraIssues, ...(this.jiraError ? { error: this.jiraError } : {}), ...(first ? { first } : {}) }, works ? 0 : first ? (this.opts.jiraFirstMs ?? FIRST_READ_MS) : SCREEN_MS, () => this.changed('jira'));
    }
    const mention = cfg.jira.mention ?? '@kurultay';
    // the state and the notes are read once for the whole list, not again for every issue of it
    const file = this.issueState();
    const st = file.issues;
    const goals = this.goals();
    const stopping = !!this.jira?.ctl.signal.aborted;
    const rows: JiraRow[] = this.jiraIssues.map((i) => this.row(i, st[i.key], mention, cfg, file.choices?.[i.key], goals, file.begun?.[i.key]));
    // an issue being worked on that the query no longer returns is still shown
    if (this.jira?.key && !rows.some((r) => r.key === this.jira!.key)) rows.unshift({ key: this.jira.key, title: '(being worked on)', ...(stopping ? { detail: 'stopping …', stopping } : { detail: this.liveDetail() }), project: this.jira.key.split('-')[0], state: 'running', last: 'now', url: `${cfg.jira.url.replace(/\/+$/, '')}/browse/${this.jira.key}` });
    // nor one whose pipeline failed because of the change: its Run fixes it
    for (const [key, x] of Object.entries(st)) {
      if (rows.some((r) => r.key === key) || x.status !== 'merge-request') continue;
      const failed = this.pipelineSays(x, file.choices?.[key], cfg)?.failed;
      if (failed) rows.push({ key, title: this.issueKnown(key)?.summary ?? '(not in your list any more)', project: key.split('-')[0]!, state: 'waiting', detail: failed, last: relTime(x.at), at: x.at, url: `${cfg.jira.url.replace(/\/+$/, '')}/browse/${key}`, ...(x.mr && /^https?:\/\//i.test(x.mr) ? { mr: x.mr } : {}), ...(x.branch ? { branch: x.branch } : {}), mode: file.choices?.[key]?.mode });
    }
    const queued = this.queuedAt();
    for (const r of rows) if (queued.has(r.key)) r.queued = queued.get(r.key);
    return { configured: true, url: cfg.jira.url, mention, issues: rows, error: this.jiraError, running: this.jira?.key, busy: !!this.jira, ...(stopping ? { stopping } : {}), ...(this.jiraFetchedAt ? { fetchedAt: new Date(this.jiraFetchedAt).toISOString() } : { reading: true }) };
  }

  /** the read of the list that is on its way */
  private jiraReading?: { n: number; p: Promise<{ issues: JiraIssue[]; error?: string }> };

  /** its reads, counted: the answer of an older one does not go over a newer one's */
  private jiraReads = 0;
  /** the newest one whose issues are shown */
  private jiraShown = 0;
  /** … that has ended, also with an error */
  private jiraEnded = 0;
  /** what the reads up to this one say is not so any more (a work wrote on its issue; other settings) */
  private jiraNotAfter = 0;

  /** Whether the list has to be read again, however short ago it was. */
  private jiraOld(): boolean {
    return this.jiraEnded <= this.jiraNotAfter;
  }

  /** The read that is on its way – or a new one, when that began too early. */
  private jiraRead(cfg: KurultayConfig): Promise<{ issues: JiraIssue[]; error?: string }> {
    return this.jiraReading && this.jiraReading.n > this.jiraNotAfter ? this.jiraReading.p : this.readJira(cfg);
  }

  /** Which Jira it is, and how it is asked (its other settings are about the work). */
  private jiraSettings(): { url?: string; all: string } {
    try {
      const { url, token, username, password, jql } = this.userConfig().jira ?? {};
      return { url, all: JSON.stringify([url, token, username, password, jql]) };
    } catch {
      return { all: '' };
    }
  }

  /** The settings of Jira changed: what was asked with the old ones is not its answer; `other`: nor is what is known, it is another server's. */
  private jiraAnew(other: boolean): void {
    this.jiraReading = undefined;
    this.jiraShown = this.jiraNotAfter = ++this.jiraReads;
    this.jiraFetchedAt = this.jiraListedAt = this.jiraReadOkAt = 0;
    this.jiraError = undefined;
    this.issueReads.clear();
    this.issueFails.clear();
    if (other) {
      this.jiraIssues = [];
      this.issuesSeen.clear();
    }
    this.changed('jira');
  }

  /** The list as Jira has it now. */
  private readJira(cfg: KurultayConfig): Promise<{ issues: JiraIssue[]; error?: string }> {
    const n = ++this.jiraReads;
    const began = Date.now();
    const now = () => ({ issues: this.jiraIssues, ...(this.jiraError ? { error: this.jiraError } : {}) });
    const p: Promise<{ issues: JiraIssue[]; error?: string }> = (async () => {
      this.jiraLater = false;
      try {
        const issues = await new JiraClient(cfg.jira!, this.opts.fetch).pending();
        if (n < this.jiraShown) return now();
        this.jiraShown = n;
        // (an issue that was read by itself after this began: that one is the newer)
        this.jiraIssues = issues.map((i) => {
          const seen = this.issuesSeen.get(i.key);
          return seen && seen.at > began ? seen.issue : i;
        });
        this.keepPlaces(issues);
        // the project folder of every issue's repository exists from the first look: its skills (a
        // build skill…) can be written before the issue runs (Skills › Project)
        const choices = this.issueState().choices;
        for (const i of this.jiraIssues) {
          const repo = this.repoOf(i.key, cfg, choices?.[i.key]?.source);
          if (repo) {
            try {
              mkdirSync(join(projectFolder(repo, undefined, activeGit(cfg).cfg), 'skills'), { recursive: true });
            } catch {
              /* best effort */
            }
          }
        }
        this.jiraError = undefined;
        this.jiraReadOkAt = Date.now();
        if (this.queuePlaces === 'waits') this.pumpQueue();
        if (n > this.jiraNotAfter) this.jiraListedAt = Date.now();
        // read again (Refresh): an issue's screen takes the fresh fields too
        this.issueReads.clear();
        this.issueFails.clear();
        // the comments on Kurultay's merge requests: read with the list (one read of each open one), shown when they come
        void this.readMrComments();
      } catch (e) {
        if (n < this.jiraShown) return now();
        this.jiraError = connectionText(errorMessage(e));
      }
      this.jiraEnded = Math.max(this.jiraEnded, n);
      this.jiraFetchedAt = Date.now();
      return now();
    })().finally(() => {
      if (this.jiraReading?.p === p) this.jiraReading = undefined;
    });
    this.jiraReading = { n, p };
    return p;
  }

  private liveDetail(): string {
    const snap = this.jira?.log?.snapshot();
    const stage = snap?.stages.find((x) => x.st === 'running');
    const step = stage?.lines[stage.lines.length - 1];
    return stage ? `${stage.name}${step ? ` · ${step.what}` : ''}` : 'starting';
  }

  /** the places in the queue, by issue */
  private queuedAt(): Map<string, number> {
    return new Map(this.queue().items.map((i, n) => [i.key, n + 1]));
  }

  /** What is known of the pipeline of an issue's merge request: followed for work done by itself (Auto), while the settings say so. */
  private pipelineSays(st: IssueStateFile['issues'][string] | undefined, choice: IssueChoice | undefined, cfg: KurultayConfig): { failed?: string; how: string } | undefined {
    if (!st?.ci || choice?.mode === 'manual' || activeGit(cfg).cfg.followPipeline === false) return undefined;
    const round = st.ci.round ?? 0;
    return { ...(st.ci.failed ? { failed: `its pipeline failed because of the change – Run fixes it (fix round ${round + 1})` } : {}), how: `pipeline ${st.ci.status ?? 'not looked at yet'}${round ? ` (after fix round ${round})` : ''}` };
  }

  private row(i: JiraIssue, st: IssueStateFile['issues'][string] | undefined, mention: string, cfg: KurultayConfig, choice = readChoice(i.key), goals = this.goals(), begun?: RunBegun): JiraRow {
    const src = choice?.source;
    const repo = src?.kind === 'local' ? undefined : (src?.repo ?? projectRepo(i.project, cfg.jira?.repos));
    const waiting = this.mrWaiting.get(i.key)?.discussions.length;
    const base = { key: i.key, title: i.summary, project: src?.kind === 'local' ? basename(src.dir) : (repoName(repo) ?? i.project), ...(src?.kind === 'local' ? { repo: src.dir } : repo ? { repo } : {}), url: i.url, ...(choice ? { mode: choice.mode } : {}), last: relTime(st?.at), at: st?.at, ...(st?.mr && /^https?:\/\//i.test(st.mr) ? { mr: st.mr } : {}), ...(st?.branch ? { branch: st.branch } : {}), ...(choice?.mode === 'manual' && this.issueSessionOf(i.key) ? { conv: true } : {}), ...(waiting ? { comments: waiting } : {}) };
    const man = this.manualRuns.get(i.key);
    if ((this.jira?.key === i.key ? this.jira : man)?.ctl.signal.aborted) return { ...base, state: 'running', detail: 'stopping …', last: 'now', stopping: true };
    if (this.jira?.key === i.key) return { ...base, state: 'running', detail: this.liveDetail(), last: 'now' };
    if (man) {
      // Manual: the agent works now, or it is your turn in the conversation (also when its last turn failed – it says why)
      const sess = man.manual ? this.sessions.get(man.manual.session) : undefined;
      if (!man.manual || !sess || this.running.has(sess.id)) return { ...base, state: 'running', detail: man.manual ? 'the agent works in its conversation' : man.ready ? 'handing it on' : src?.kind === 'local' && src.inPlace ? 'getting your folder ready' : 'getting its work tree ready', last: 'now' };
      const last = sess.turns.at(-1)?.result;
      const why = last?.error && (last.status === 'failed' || last.status === 'stopped') ? `the agent ${last.status === 'stopped' ? 'was stopped' : 'stopped'}: ${last.error.split('\n')[0].slice(0, 200)} – write to it to go on` : 'your turn in its conversation – write to the agent; Commit, Push and Finish are in its Git tab';
      return { ...base, state: 'yours', detail: why, last: relTime(sess.updatedAt), at: sess.updatedAt };
    }
    // the last Run ended before there was anything of it (Jira did not answer it, say): that is said here – nothing else would
    const began = this.begun.get(i.key) ?? begun;
    if (began && (began.error || !st)) return { ...base, state: 'failed', detail: began.error ? `Run ended before the work began: ${began.error}` : 'Kurultay was closed before the work began – Retry starts it', last: relTime(began.at), at: began.at };
    const own = new Set(st?.own ?? []);
    const newer = (id: string) => st?.lastComment === undefined || (/^\d+$/.test(id) && /^\d+$/.test(st.lastComment) ? Number(id) > Number(st.lastComment) : id > st.lastComment);
    const asked = (i.comments ?? []).some((c) => !own.has(c.id) && newer(c.id) && requestOf(c, mention));
    if (!st) return { ...base, state: 'assigned', detail: 'assigned to you – Run hands it to Kurultay and asks where the work is done' };
    if (st.status === 'cleaned') return { ...base, state: 'waiting', detail: 'cleaned – Run starts it again from the start' };
    if (st.status === 'waiting') return { ...base, state: 'paused', detail: st.stopped ?? 'no model answered – Resume goes on with it' };
    if (st.status === 'working' && st.ciFixRound) return { ...base, state: 'paused', detail: `pipeline fix round ${st.ciFixRound} – Resume goes on with it` };
    if (st.status === 'working') return { ...base, state: 'paused', detail: `interrupted${st.stopped ? ` (${st.stopped})` : ''} – goes on from where it stopped` };
    if (st.hash !== issueHash(i)) return { ...base, state: 'waiting', detail: 'the description changed' };
    if (goals.some((g) => g.key === i.key && g.state === 'waiting')) return { ...base, state: 'waiting', detail: 'new note' };
    if (asked) return { ...base, state: 'waiting', detail: `new comment with ${mention}` };
    const pipeline = this.pipelineSays(st, choice, cfg);
    if (st.status === 'merge-request' && pipeline?.failed) return { ...base, state: 'waiting', detail: pipeline.failed };
    if (st.status === 'merged') return { ...base, state: 'merged', detail: st.merged?.kept ? `merged – its work tree is kept: ${st.merged.kept} – Clean removes it` : `merged – ${st.merged?.note ?? 'its work tree was removed'}` };
    // closed without one (pushed straight to a branch, only committed): done – there is no merge request to open
    if (st.status === 'merge-request' && st.mr && !base.mr) return { ...base, state: 'done', detail: st.mr };
    if (st.status === 'merge-request') return { ...base, state: 'mr', detail: `${st.mr ?? 'merge request'}${pipeline ? ` · ${pipeline.how}` : ''}` };
    if (st.status === 'no-change') return { ...base, state: 'nochange', detail: 'no change – edit the description or comment to hand it over again' };
    return { ...base, state: 'failed', detail: st.error ?? (st.status === 'no-repo' ? 'no repository for the project' : 'failed') };
  }

  /**
   * What Run's window says of an issue handed over: where its work is done (a repository of the git
   * server and its target branch, or an open project folder), how (auto or manual), and a first note.
   * Nothing said: the place chosen before.
   */
  private handOver(key: string, p: Record<string, unknown>): { choice?: IssueChoice; note?: string } | undefined {
    const src = p.source as Record<string, unknown> | undefined;
    const note = typeof p.note === 'string' && p.note.trim() ? fewFiles(p.note.trim()) : undefined;
    if (!src && !note && p.mode === undefined) return undefined;
    if (!key) throw new Error('which issue?');
    const mode = p.mode === 'manual' ? 'manual' : p.mode === undefined || p.mode === 'auto' ? 'auto' : undefined;
    if (!mode) throw new Error(`no such mode: ${String(p.mode)} – auto or manual`);
    let source: IssueSource | undefined;
    if (src?.kind === 'git') {
      const repo = typeof src.repo === 'string' ? src.repo.trim() : '';
      const target = typeof src.target === 'string' ? src.target.trim() : '';
      if (!repo) throw new Error('choose a repository');
      if (!target) throw new Error('choose the branch the work goes to');
      source = { kind: 'git', repo, target };
    } else if (src?.kind === 'local') {
      const dir = typeof src.dir === 'string' && src.dir ? resolve(src.dir) : '';
      if (!dir || !existsSync(dir)) throw new Error('choose an open project');
      if (!existsSync(join(dir, '.git'))) throw new Error(`${basename(dir)} is not a git repository – the work goes on a branch of its own there`);
      source = { kind: 'local', dir, ...(src.inPlace === true ? { inPlace: true } : {}) };
    } else if (src) throw new Error('where should the work be done? Local or Git');
    const prev = readChoice(key);
    // no place chosen now: the one chosen before (the mode may change)
    source ??= prev?.source;
    if (!source && mode === 'manual') throw new Error('choose where the work is done (Local or Git) – manual work needs a place');
    // (the same place: with its conversation, and where the person said the commits go)
    const had = prev && source && JSON.stringify(prev.source) === JSON.stringify(source) ? prev : undefined;
    return { ...(source ? { choice: { ...had, source, mode, ...(src ? { said: undefined } : {}), at: new Date().toISOString() } } : {}), ...(note ? { note } : {}) };
  }

  /**
   * Run on an issue whose work is over – closed, merged, cleaned – begins a new work: where its commits go is asked
   * again. A work that was stopped or failed goes on, and so does one whose merge request is open.
   */
  private beginAnew(key: string): void {
    const c = readChoice(key);
    if (c && this.workOver(key)) saveChoice(key, withoutBranch(c));
  }

  /** the work on an issue is over: closed, merged, cleaned – and not begun again */
  private workOver(key: string): boolean {
    const st = this.issueRecord(key)?.status ?? '';
    return !this.manualRuns.has(key) && (['merged', 'cleaned', 'no-change'].includes(st) || (st === 'merge-request' && !this.openMr(key)));
  }

  /** What Run's window starts from: the place chosen before, else what the settings name for the Jira project, else the place of the issue of that Jira project handed over last; the open projects, the git server. */
  private async jiraPlace(key: string) {
    if (!key) throw new Error('which issue?');
    const cfg = this.userConfig();
    if (cfg.jira?.url && !this.jiraIssues.some((i) => i.key === key) && (this.jiraOld() || Date.now() - this.jiraFetchedAt > 60_000)) await this.jiraRead(cfg);
    const issue = this.jiraIssues.find((i) => i.key === key);
    const prefix = key.replace(/-\d+$/, '-');
    const all = (readJson<{ choices?: Record<string, IssueChoice> }>(join(kurultayHome(), 'jira-state.json'))?.choices) ?? {};
    // the newest place chosen for another issue of the same Jira project: likely the same again
    const sibling = Object.entries(all).filter(([k]) => k !== key && k.startsWith(prefix)).sort((a, b) => b[1].at.localeCompare(a[1].at))[0]?.[1];
    const { kind, cfg: git } = activeGit(cfg);
    // (the folder it was done in may be off the list of the projects since: it is still the one to start from)
    const folders = loadState().recent.map((r) => r.path);
    for (const c of [all[key], sibling]) if (c?.source.kind === 'local' && !folders.includes(c.source.dir)) folders.push(c.source.dir);
    const projects = folders.filter((path) => existsSync(path)).map((path) => ({ path, name: basename(path), git: existsSync(join(path, '.git')), branch: branchOf(path), remote: existsSync(join(path, '.git')) ? remoteOf(path) : undefined }));
    return {
      key,
      choice: all[key],
      // the model that works on it ('' or auto: Auto)
      model: readModel(key) || this.jiraModelChoice() || '',
      // pictures attached to it: the window says when that model sees none
      pictures: issue?.files?.filter((f) => looksLikePicture(f) && !noText(f)).length ?? 0,
      sibling,
      configured: projectRepo(key.replace(/-\d+$/, ''), cfg.jira?.repos),
      projects,
      server: { kind, name: hostName(kind), ready: !!(git.token && serverOf(kind, git)) },
    };
  }

  /**
   * The merge request that is open for an issue's branch at a place (Run's window): Run goes on on that branch and updates
   * it, wherever it goes. `known`: it is the one of the issue's work – with another one Manual asks at the first commit.
   */
  private async jiraRequest(key: string, src: IssueSource | undefined): Promise<{ mr?: { label: string; into?: string; known: boolean } }> {
    if (!key) throw new Error('which issue?');
    const repo = src?.kind === 'git' ? src.repo : src?.dir ? this.remoteAt(src.dir) : undefined;
    if (!repo || this.foreign(repo, true)) return {};
    await this.reviews.list();
    const into = src?.kind === 'git' ? src.target : readChoice(key)?.into ?? this.issueRecord(key)?.localTarget ?? branchOf(src!.dir);
    const mr = this.openRequestOf('', repo, this.workBranch(key, this.userConfig()), into);
    return mr ? { mr: { label: mr.label, into: mr.into, known: this.openMr(key) } } : {};
  }

  /** The repositories of the git server (Run's window): a word of the name to look for. */
  private async jiraRepos(search: string) {
    const { kind, cfg: git } = activeGit(this.userConfig());
    const server = serverOf(kind, git);
    if (!git.token || !server) throw new Error(`${hostName(kind)} is not set up – its address and token are in Settings › Git`);
    const repos = await mrApi(kind, git, this.opts.fetch).repos(search);
    for (const r of repos) this.cloneHosts.add(`${server} ${remoteHost(r.url)}`);
    return { repos };
  }

  /** the names each git server (as Settings › Git has it) gives itself in its list of repositories: a public one, say, where Settings has the internal one */
  private readonly cloneHosts = new Set<string>();

  /**
   * An address the person typed – also half of one – is asked for only when it is on the server of Settings › Git: what they
   * sign in with there is sent to no other, and the merge request can be opened on that one alone.
   */
  private refuseOther(repo: string): void {
    const { kind, cfg: git } = activeGit(this.userConfig());
    if (!git.token && !git.password) return;
    const server = serverOf(kind, git);
    if (!server) throw new Error(`the address of ${hostName(kind)} is not set – enter it in Settings › Git first`);
    const listed = this.cloneHosts.has(`${server} ${remoteHost(repo)}`);
    const there = sameServer(kind, repo, server) || (kind === 'gitlab' && listed);
    if (!there || (remoteKind(repo) === 'https' && !listed && !signsInTo(kind, repo, server))) throw new Error(`Kurultay signs in to ${serverName(kind, server)} only – choose a repository of it`);
  }

  /**
   * The branches of a repository (its clone address), the default one first – asked of git, any server. `typed`: an address
   * the person typed.
   */
  private async jiraBranches(repo: string, typed = false) {
    if (!repo.trim()) throw new Error('which repository?');
    if (typed) this.refuseOther(repo.trim());
    const { cfg: git } = activeGit(this.userConfig());
    const r = await new GitRepo(kurultayHome(), git).git(['ls-remote', '--symref', repo.trim(), 'HEAD', 'refs/heads/*'], { allowFail: true, timeoutMs: 60_000 });
    // git's own reason (its fatal line – the last one is often only "and the repository exists.")
    const lines = r.stderr.trim().split('\n').map((l) => l.trim()).filter(Boolean);
    const why = (lines.find((l) => /^(fatal|error):/.test(l)) ?? lines.at(-1) ?? '').replace(/^(fatal|error):\s*/, '');
    if (r.code !== 0) throw new Error(`the branches of ${repo} could not be read: ${why || `git ls-remote failed (${r.code})`}`);
    const def = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(r.stdout)?.[1];
    const names = r.stdout.split('\n').map((l) => /\trefs\/heads\/(.+)$/.exec(l)?.[1]).filter((n): n is string => !!n);
    return { branches: def && names.includes(def) ? [def, ...names.filter((n) => n !== def)] : names, default: def };
  }

  /** a name for a new branch: one git takes, and neither here nor on the server yet */
  private async freeBranch(root: string, name: string, remote: string, renamed?: string): Promise<void> {
    const why = branchProblem(name);
    if (why) throw new Error(`git does not take the branch name "${name}": ${why}`);
    const here = inTheWay(name, (await gitBranches(root)).branches.filter((b) => b !== renamed));
    if (here) throw new Error(here === name ? `a branch ${name} is there already – give another name` : `a branch ${here} is there: git cannot have ${name} beside it – give another name`);
    // (the whole names: "work" alone would find "feature/work" too; a server that cannot be reached does not hold the commit up)
    const names = [...name.split('/').map((_, i, all) => all.slice(0, i + 1).join('/')), `${name}/*`].map((b) => `refs/heads/${b}`);
    const there = await new GitRepo(root, activeGit(this.userConfig()).cfg).git(['ls-remote', '--heads', remote, ...names], { allowFail: true, timeoutMs: 10_000 });
    const taken = there.code ? undefined : inTheWay(name, there.stdout.split('\n').map((l) => l.split('\t')[1]?.trim().slice('refs/heads/'.length) ?? '').filter(Boolean));
    if (taken) throw new Error(taken === name ? `the server has a branch ${name} already – give another name` : `the server has a branch ${taken}: git cannot have ${name} beside it – give another name`);
  }

  /** a worker for what is read of the merge requests only (it runs no work) */
  private mrWorker(): JiraWorker {
    const works = (k: string) => readChoice(k)?.mode === 'manual' || this.manualRuns.has(k) || this.jira?.key === k;
    return new JiraWorker({ config: userConfigPath(), chosenPlace: true, skip: works, fetch: this.opts.fetch, answered: (id) => this.mrFixes.answered(id), run: () => Promise.reject(new Error('no work here')) });
  }

  /** One read of each open merge request Kurultay opened: the comments waiting on it (the badges), whether it was merged, how its pipeline ended. One look at a time. */
  private mrReading?: Promise<void>;
  /** a read asked for while one runs: one more after it (what changed meanwhile is not missed) */
  private mrAgain = false;
  private readMrComments(): Promise<void> {
    if (this.mrReading) {
      this.mrAgain = true;
      return this.mrReading;
    }
    this.mrReading = (async () => {
      do {
        this.mrAgain = false;
        let w: JiraWorker | undefined;
        try {
          w = this.mrWorker();
          const all = await w.mrPending();
          this.mrWaiting = new Map(all.map((p) => [p.key, p]));
        } catch {
          /* no Jira or git server set up: no badge */
        }
        // merged since: the work tree of the issue goes (gitlab.cleanMerged)
        try {
          if (w && activeGit(this.userConfig()).cfg.cleanMerged !== false) for (const m of await w.mergedRequests()) await this.afterMerge(m);
        } catch {
          /* the next look */
        }
        // how their pipelines ended (gitlab.followPipeline); one that failed because of the change waits for the issue's Run
        for (const key of (await w?.lookAtPipelines().catch(() => [])) ?? []) this.emit('notify', { title: `Kurultay: ${key}`, body: 'the pipeline of its merge request failed because of the change – Run fixes it' });
      } while (this.mrAgain);
      this.changed('jira');
      this.changed('reviews');
    })().finally(() => (this.mrReading = undefined));
    return this.mrReading;
  }

  /** folders that could not be recorded this run of the app (git missing, …): why – not tried on each turn again */
  private unrecorded = new Map<string, string>();
  /** a session told that its folder is not recorded (session id and folder) */
  private toldUnrecorded = new Set<string>();
  /** the model and the agent each session's last turn was said to work on */
  private saidModel = new Map<string, string>();
  private saidAgent = new Map<string, string>();

  /** issues whose work tree is being removed after their merge: a Run or Clean of one waits for it */
  private mergeCleaning = new Set<string>();

  /**
   * The merge request of an issue's work was merged: its work tree goes, with its conversation, its saved progress and
   * the agents' folders for it, and the issue's branch in the local repository – only when everything in the work tree
   * is in what was merged (nothing uncommitted, no commit that is not in it); else it is kept and the issue says why.
   * The repository's shared clone and project folder (skills) stay; work done In project is not touched. An issue
   * being worked on now is left to the next look.
   */
  private async afterMerge(m: MrMerged): Promise<void> {
    const key = m.key;
    if (this.closing || this.jira?.key === key || this.manualRuns.has(key) || this.mergeCleaning.has(key)) return;
    if ([...this.sessions.values()].some((x) => x.jira?.key === key && this.running.has(x.id))) return;
    this.mergeCleaning.add(key);
    try {
      const { kind, cfg } = activeGit(this.userConfig());
      const src = readChoice(key)?.source;
      const inPlace = src?.kind === 'local' && src.inPlace === true;
      // the work tree: of the person's repository (Local), else of Kurultay's clone of the server's repository
      const repoUrl = src?.kind === 'git' ? src.repo : m.repo;
      const tree = src?.kind === 'local' ? (inPlace ? undefined : localWorkTree(src.dir, key, cfg)) : issueWorkPaths(repoUrl, key, cfg).tree;
      const home = src?.kind === 'local' ? (inPlace ? undefined : src.dir) : issueWorkPaths(repoUrl, key, cfg).clone;
      // worked on again meanwhile (a Run between the look and now): its state is its new work's
      if (this.issueState().issues[key]?.status !== 'merge-request') return;
      let kept: string | undefined;
      let note = inPlace ? 'the work was done in your folder itself (In project): nothing of it was removed' : undefined;
      if (tree && existsSync(tree)) kept = await this.notMerged(new GitRepo(tree, cfg), m, mrApi(kind, cfg).headRef(m.iid));
      const failed: string[] = [];
      if (!kept && !inPlace) {
        const r = await this.forgetting.hold(async () => {
          // its conversation first (an agent working in the tree keeps it on Windows); one In project stays
          for (const x of [...this.sessions.values()].filter((y) => y.jira?.key === key && tree && resolve(y.project) === resolve(tree))) await this.dropSession(x);
          const choice = readChoice(key);
          if (choice?.session && !this.sessions.has(choice.session)) saveChoice(key, { ...choice, session: undefined });
          return src?.kind === 'local' ? this.cleanLocalTree(src.dir, key) : cleanIssueWork(repoUrl, key, cfg, kurultayHome(), { keepShared: true });
        });
        failed.push(...r.failed);
        // the issue's branch where the work tree was made: everything on it is in what was merged
        if (failed.length) kept = `it could not all be deleted: ${failed.join('; ').slice(0, 300)}`;
        else if (m.branch && home && existsSync(join(home, '.git'))) {
          const b = await this.dropMergedBranch(new GitRepo(home, cfg), m.branch, m.sha);
          if (b) note = `its work tree was removed; ${b}`;
        }
      }
      // its saved progress (Kurultay's own file) goes either way – the work is done
      if (!kept) rmSync(progressFile(key), { force: true });
      const file = join(kurultayHome(), 'jira-state.json');
      const all = this.issueStateToChange();
      const prev = all.issues[key] as (IssueStateFile['issues'][string] & Record<string, unknown>) | undefined;
      const files = prev?.files;
      // worked on again meanwhile: its state is its new work's
      if (!prev || prev.status !== 'merge-request') return;
      // (the files of the issue stay with a work tree that is kept – Clean lets them go – and with a conversation that is)
      const stay = !!kept || !!this.issueSessionOf(key);
      if (!stay) delete prev.files;
      const { mrNotes: _n, ci: _c, ciFixRound: _f, requests: _q, stopped: _s, unfinished: _u, ...rest } = prev;
      if (all.choices?.[key]) all.choices[key] = withoutBranch(all.choices[key]);
      all.issues[key] = { ...rest, status: 'merged', at: new Date().toISOString(), merged: { at: new Date().toISOString(), sha: m.sha, ...(kept ? { kept } : {}), ...(note ? { note } : {}) } };
      writeJson(file, all);
      if (!kept) this.notesOver(key, prev, stay ? undefined : files);
      this.mrWaiting.delete(key);
      this.emit('notify', { title: `Kurultay: ${key} merged`, body: kept ? `its work tree is kept – ${kept}` : (note ?? 'its work tree was removed') });
      this.changed('issue', key);
      this.changed('jira', '');
    } finally {
      this.mergeCleaning.delete(key);
    }
  }

  /** what in an issue's work tree is not in its merged merge request (undefined: nothing – it can go) */
  private async notMerged(tree: GitRepo, m: MrMerged, headRef: string): Promise<string | undefined> {
    const st = await tree.git(['status', '--porcelain', '--untracked-files=all'], { allowFail: true });
    if (st.code) return `git cannot read it (${(st.stderr || st.stdout).trim().split('\n')[0].slice(0, 160)})`;
    const files = st.stdout.split('\n').filter((l) => l.trim());
    if (files.length) return `${plural(files.length, 'change')} in it ${files.length === 1 ? 'is' : 'are'} not committed (${files.slice(0, 3).map((l) => l.slice(3)).join(', ')}${files.length > 3 ? ' …' : ''})`;
    const head = (await tree.git(['rev-parse', 'HEAD'], { allowFail: true })).stdout.trim();
    if (!head) return 'its commit could not be read';
    if (head === m.sha) return undefined;
    if (!m.sha) return 'the server did not say which commit was merged';
    const known = async () => (await tree.git(['cat-file', '-e', `${m.sha}^{commit}`], { allowFail: true })).code === 0;
    // what was merged is fetched when it is not here (someone else pushed to the branch, say); the ref may be gone with the merge
    for (const what of [headRef, m.sha]) if (!(await known())) await tree.git(['fetch', '--quiet', await tree.remote(), what], { allowFail: true, timeoutMs: 120_000 });
    if (!(await known())) return `the merged commit ${m.sha.slice(0, 8)} could not be fetched to compare`;
    return (await tree.git(['merge-base', '--is-ancestor', head, m.sha], { allowFail: true })).code === 0 ? undefined : `it has commits that are not in the merged ${requestName(activeGit(this.userConfig()).kind)} (${head.slice(0, 8)})`;
  }

  /** an issue's branch in a repository, when everything on it is in what was merged and nothing has it out (said else) */
  private async dropMergedBranch(repo: GitRepo, branch: string, sha: string): Promise<string | undefined> {
    const tip = (await repo.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`], { allowFail: true })).stdout.trim();
    if (!tip) return undefined;
    await repo.git(['worktree', 'prune'], { allowFail: true });
    const inMerged = tip === sha || (sha && (await repo.git(['merge-base', '--is-ancestor', tip, sha], { allowFail: true })).code === 0);
    if (!inMerged) return `the branch ${branch} is kept: it has commits that are not in what was merged`;
    const r = await repo.git(['branch', '-D', branch], { allowFail: true });
    return r.code ? `the branch ${branch} is kept: ${(r.stderr || r.stdout).trim().split('\n')[0].slice(0, 160)}` : undefined;
  }

  /** the merge request of a review that Kurultay opened for an issue: its key and the comments waiting */
  private mrOfReview(url: string | undefined): MrPending | undefined {
    if (!url) return undefined;
    const clean = (u: string) => u.replace(/[#?].*$/, '').replace(/\/+$/, '');
    return [...this.mrWaiting.values()].find((p) => p.url && clean(p.url) === clean(url));
  }

  /** the issue whose work opened this merge request (its comments go to that work, also when they are not counted) */
  private issueOfMr(url: string): string | undefined {
    const clean = (u: string) => u.replace(/[#?].*$/, '').replace(/\/+$/, '');
    return url ? Object.entries(this.issueState().issues).find(([, st]) => st.mr && clean(st.mr) === clean(url))?.[0] : undefined;
  }

  /** the notes Kurultay wrote on the merge request of an issue: not a reviewer's */
  private notesOnMr(key: string): number[] {
    return (this.issueState().issues[key] as { mrNotes?: { mine?: number[] } } | undefined)?.mrNotes?.mine ?? [];
  }

  /** the issue a merge request is for, as the agent that fixes its comments is told of it (Jira not reached: what is known here) */
  private async issueForReview(url: string): Promise<{ key: string; summary: string; description: string } | undefined> {
    const key = this.issueOfMr(url);
    if (!key) return undefined;
    const i = this.jiraIssues.find((x) => x.key === key) ?? (await this.readIssue(this.userConfig(), key).catch(() => undefined));
    return { key, summary: i?.summary || this.issueTitle(key), description: i?.description ?? '' };
  }

  /** The comments of a merge request into a session (a new one, or the one that has its work): weighed first, nothing changes in that turn. */
  private tellMrComments(o: { session?: string; dir: string; title: string; text: string; mr: MrWork }): string {
    const had = o.session ? this.sessions.get(o.session) : undefined;
    const now = new Date().toISOString();
    const s: SessionData = had ?? { id: `${now.replace(/[:.]/g, '-').slice(0, 19)}-${randomUUID().slice(0, 6)}`, project: o.dir, title: o.title.slice(0, 80), createdAt: now, updatedAt: now, status: 'running', turns: [] };
    s.mr = o.mr;
    this.sessions.set(s.id, s);
    this.turn(s, o.text, 'task', { weigh: true });
    this.changed('projects');
    return s.id;
  }

  /** the issue's work has a merge request that is open, as last read (one that was merged or closed is not followed any more) */
  private openMr(key: string): boolean {
    const st = this.issueState().issues[key] as { status: string; mr?: string; pushed?: unknown; mrNotes?: unknown } | undefined;
    if (!st?.mr || st.pushed || st.status === 'merged' || !mrLabel(st.mr).startsWith('!')) return false;
    // (comments not followed, or no token: nothing says that it was closed – merged is looked at all the same)
    const { cfg } = this.gitServer();
    return !!st.mrNotes || cfg.followMrComments === false || !cfg.token;
  }

  /**
   * In project: the work is done in the person's folder itself – one issue at a time there, and not while a session of
   * theirs works in it (two would write into the same files).
   */
  private inProjectFree(key: string, source: IssueSource | undefined): void {
    if (source?.kind !== 'local' || !source.inPlace) return;
    const dir = resolve(source.dir);
    const busy = [this.jira?.key, ...this.manualRuns.keys()].filter((k): k is string => !!k && k !== key).find((k) => {
      const o = readChoice(k)?.source;
      return o?.kind === 'local' && o.inPlace === true && resolve(o.dir) === dir;
    });
    if (busy) throw new Error(`${busy} is worked on in ${basename(dir)} itself (In project) now – one issue at a time in a folder: wait for it, or run ${key} in a work tree`);
    const session = [...this.running.keys()].map((id) => this.sessions.get(id)).find((x) => x && !x.jira && resolve(x.project) === dir);
    if (session) throw new Error(`a session works in ${basename(dir)} now – wait until it is done, or run ${key} in a work tree`);
  }

  /** Work on an issue: at the place chosen for it (Run's or Queue's window, now or before). */
  private jiraRun(key: string, agent?: string, hand?: { choice?: IssueChoice; note?: string }) {
    const choice = hand?.choice ?? readChoice(key);
    // an issue worked on with the person (Manual) runs beside the others: several at once, each in its own work tree
    const manual = choice?.mode === 'manual';
    if (this.mergeCleaning.has(key)) throw new Error(`${key}: its merge request was merged – its work tree is being removed; a moment`);
    if (manual && this.manualRuns.has(key)) throw new Error(`${key} is being worked on with you – it is open in its conversation`);
    if (manual && this.jira?.key === key) throw new Error(`${key} is being worked on – wait for it or stop it`);
    if (!manual && this.jira) throw new Error(`${this.jira.key ?? 'a Jira issue'} is being worked on – wait for it or stop it`);
    if (!manual && this.manualRuns.has(key)) throw new Error(`${key} is being worked on with you – stop it first to hand it over to Auto`);
    this.inProjectFree(key, choice?.source);
    this.notTesting('press Run');
    this.userConfig();
    if (!choice) throw new Error(noPlace(key));
    // what Run's window said: kept for this issue (the queue and later runs go on with it), and the first note
    if (hand?.choice) saveChoice(key, hand.choice);
    if (hand?.note) this.addGoal(key, hand.note);
    const at = new Date().toISOString();
    const ctl = new AbortController();
    const run: NonNullable<DesktopService['jira']> = { ctl, key, done: Promise.resolve(), ...(agent ? { agent } : {}) };
    const finishLog = (st: 'done' | 'failed' | 'waiting') => {
      if (!run.log || !run.key) return;
      if (run.log.stages.some((x) => x.st === 'running')) run.log.finish(st);
      try {
        this.saveJiraLog(run.key, run.log);
      } catch {
        /* (its file cannot be written now: the work itself does not fail for it) */
      }
    };
    const trackJira = this.track('jira', () => `Jira ${run.key ?? ''}`.trim(), 'jira');
    const worker = new JiraWorker({
      config: userConfigPath(),
      goals: {
        pending: (k) => this.goals().filter((g) => g.key === k && g.state === 'waiting').map((g) => g.text),
        take: (k) => this.editGoals((gs) => gs.forEach((g) => g.key === k && g.state === 'waiting' && Object.assign(g, { state: 'in-use', at: new Date().toISOString() }))),
        done: (k, not) => this.goalsOver(k, (g) => not.includes(goalText(g.text))),
      },
      chosenPlace: true,
      issue: key,
      // the work itself is done by the bundled agent, unattended – or with the person, in a conversation
      // (manual); the worker keeps the branch, commit, push and merge request
      run: (root, task, rctx) => (manual ? this.jiraManualRun(run, root, task, rctx) : this.jiraAgentRun(run, root, task, rctx, trackJira)),
      see: this.eyes.see,
      pushed: (mr, sha) => this.reviews.pushed(mr, sha),
      signal: ctl.signal,
      fetch: this.opts.fetch,
      onProgress: (line, kind) => {
        if (kind === 'issue') {
          finishLog('done');
          run.key = line.split('\t')[0];
          run.model = undefined;
          run.log = new WorkLog('jira');
          run.log.onChange = () => {
            this.changed('issue', run.key, 150);
            this.changed('jira', '', 500);
          };
          this.jiraLogs.set(run.key, run.log);
          run.log.begin('prepare');
          this.changed('jira');
          return;
        }
        // the pipelines of earlier merge requests are looked at in the same pass: their lines are
        // not this issue's work (the issue's row shows the pipeline, the outcome is a Jira comment)
        if (line.startsWith('pipeline\t') || line.startsWith('mr\t')) return;
        run.log?.onJiraLine(line, kind);
      },
    });
    run.worker = worker;
    // from now until the issue has a record of this run, its state says that one began (one that goes on with a conversation
    // says in it what went wrong)
    const fromHere = !this.reopened.has(key);
    if (fromHere) saveBegun(key, { at });
    this.begun.delete(key);
    /** it ended, and the issue has no record of it: why (none: you stopped it – the issue is as it was) */
    const unbegun = (error?: string): void => {
      try {
        if (!fromHere || this.issueStateToChange().begun?.[key]?.at !== at) return;
        saveBegun(key, error ? { at, error } : undefined);
      } catch {
        // (the file is another program's now: it is known until the app closes)
        if (error) this.begun.set(key, { at, error });
      }
    };
    /** it broke off outside the work itself (what goes wrong in there is on the issue's record, and in `done`) */
    const failed = (why: string): void => {
      run.result = { status: 'failed', error: why };
      // (it ended before its first line: it has a log all the same)
      if (!run.log) {
        run.log = new WorkLog('jira');
        run.log.begin('prepare');
        this.jiraLogs.set(key, run.log);
      }
      run.log.step('fail', why);
      unbegun(why);
      this.emit('notify', { title: `Kurultay: ${key} failed`, body: why.slice(0, 200) });
      finishLog('failed');
    };
    // registered once the worker is made: a settings problem it finds (no Jira section) is said, and the next Run
    // is not refused as if one were running
    if (manual) this.manualRuns.set(key, run);
    else this.jira = run;
    const beat = setInterval(() => run.log?.heartbeat(this.opts.quietMs), this.opts.heartbeatMs ?? 5000);
    beat.unref?.();
    run.done = worker
      .pass()
      .then((r) => {
        const last = r.done.find((d) => d.key === run.key);
        if (!last && ctl.signal.aborted) throw ctl.signal.reason;
        if (!r.seen) return failed(`Jira does not give ${key} among your open issues any more – it is done, or somebody else's`);
        run.result = { status: last?.status ?? 'no-change', mr: last?.mr, error: last?.error };
        if (last?.status === 'merge-request') this.emit('notify', { title: `Kurultay: ${last.key}`, body: last.mr && !/^https?:\/\//i.test(last.mr) ? last.mr : `merge request ${last.mr ?? 'opened'}` });
        else if (last?.status === 'failed') this.emit('notify', { title: `Kurultay: ${last.key} failed`, body: (last.error ?? '').slice(0, 200) });
        finishLog(last?.status === 'waiting' ? 'waiting' : last?.status === 'failed' || last?.status === 'no-repo' ? 'failed' : last?.status === 'working' ? 'waiting' : 'done');
      })
      .catch((e: unknown) => {
        if (!ctl.signal.aborted) {
          const why = connectionText(errorMessage(e));
          this.jiraError = why;
          return failed(why);
        }
        run.result = { status: 'stopped' };
        this.jiraError = undefined;
        run.log?.step('warn', 'stopped by you – the next run goes on from here');
        // (the app is closed: it was not you who stopped it – the state says it when it opens again)
        if (!this.closing) unbegun();
        finishLog('waiting');
      })
      .finally(() => {
        clearInterval(beat);
        if (!manual) this.endUsage('jira');
        if (this.jira === run) this.jira = undefined;
        if (manual && this.manualRuns.get(key) === run) this.manualRuns.delete(key);
        this.changed('usage', '', 0);
        // the run wrote on the issue (its comment): it is read again
        this.jiraNotAfter = this.jiraReads;
        this.jiraLater = ctl.signal.aborted;
        if (run.key && ctl.signal.aborted) this.knownIssue(run.key);
        else if (run.key) {
          this.issueReads.delete(run.key);
          // (the list is from before it, also one that was read a moment ago: what was handed over just then stood there as new)
          this.jiraListedAt = 0;
        }
        this.changed('jira');
        if (run.key) this.changed('issue', run.key);
        const talk = manual ? this.issueSessionOf(key) : undefined;
        if (talk) this.changed('session', talk.id);
        // (its conversation was deleted while the work was the person's turn: its files waited for the end of it)
        if (run.key) this.issueFilesGo(run.key);
        if (!manual) this.queueAfter(run);
      });
    this.changed('jira');
    return { ok: true };
  }

  /**
   * One run of a Jira issue's work by the bundled agent, in the issue's work tree, with nobody
   * watching: it asks nothing – edits in the work tree and commands are allowed, anything else is
   * refused – and is told to decide by itself. The model it works on is kept for it: no session
   * gets it while it runs. The worker before and after it fetches, makes the branch, commits what is
   * left, pushes and opens the merge request.
   */
  private async jiraAgentRun(run: NonNullable<DesktopService['jira']>, root: string, task: string, ctx: IssueRunContext, track: (e: KEvent) => void): Promise<IssueRunReport> {
    await abortable(this.agentsReady(), ctx.signal);
    const agent = this.runnable(agentFor(run.agent ?? this.agentChoice('jira'))).agent;
    const host = await abortable(this.agentHost(), ctx.signal);
    const router = this.agentRouter();
    const chosen = this.issueModel(run.key);
    const taken = jiraModel(router, chosen, host.held(), hasPicture(task));
    // no model answers at all: the issue waits and is taken up again later (jira.maxWaitMinutes)
    if (!router.size) throw new ModelsDownError('no model could be reached');
    if (!taken) throw new Error('no model can work with an agent – check Settings › Models (a model needs native tool calls and a window of 16K tokens)');
    let pick = taken;
    run.model = pick.model;
    this.changed('usage', '', 0);
    const label = `jira:${run.key ?? ''}`;
    // the work as a conversation, as in a project: the issue (or what is new) and the agent's steps and answer
    const { s, first } = this.issueSession(run, root);
    let cur = this.autoTurn(s, first ? task : newPart(task) || task, root, ctx.signal);
    const stateDir = stateDirFor(root);
    // a Jira issue goes through every step: the skills tagged for one are given in full
    const guidance = this.guidance(root, stateDir, agent, { steps: WORK_STEPS });
    cur.skills(guidance.skills);
    // the model chosen cannot do it (not answering, no native tool calls, a small window): said, not passed over
    if (chosen && chosen !== pick.model && chosen !== pick.key) {
      const what = `${chosen} (the model chosen) cannot be used now – it does not answer or cannot work with an agent; ${pick.model} works on it`;
      run.log?.step('warn', what, [], { stage: 'agent' });
      cur.log.step('warn', what, [], { stage: 'agent' });
    }
    const warn = (what: string): void => {
      run.log?.step('warn', what, [], { stage: 'agent' });
      cur.log.step('warn', what, [], { stage: 'agent' });
    };
    const pictures = pictureWatch(() => cur.turn, (what) => warn(`${what}${BESIDE_RUN}`));
    const runStart = cur.before;
    this.changed('issue', run.key);
    const moved = new Set<string>();
    this.runEvents.set(label, (e) => {
      track(e);
      pictures(e);
      spend(cur.turn, e);
      movedStep(e, moved, (what) => {
        run.log?.step('model', what, [], { stage: 'agent' });
        cur.log.step('model', what, [], { stage: 'agent' });
      });
      startStep(e, moved, (what) => {
        run.log?.step('run', what, [], { stage: 'agent' });
        cur.log.step('run', what, [], { stage: 'agent' });
      });
      textCallStep(e, warn);
      repeatedStep(e, warn);
      if (e.type === 'llm.request' && e.source) {
        const m = short(e.source);
        cur.turn.model = m;
        if (m !== run.model) {
          run.model = m;
          this.changed('usage', '', 0);
        }
      }
    });
    try {
      await abortable(runStart, ctx.signal);
      const r = await jiraAgentRun({
        host, agent, root, task, label, model: pick, signal: ctx.signal, mcpServers: this.userMcp(), ...(this.opts.noteWaitMs !== undefined ? { noteWaitMs: this.opts.noteWaitMs } : {}),
        guidance,
        // the ones the issue or a note asks for (+ puts them in a note as $name); one written since the work began too
        skillsFor: (text) => {
          if (ctx.project) copySharedState(ctx.project.dir, stateDir, ['rules', 'skills']);
          return turnSkills(wordsOf(text), root, stateDir, this.guidanceOptions(root, agent));
        },
        // a picture that comes while it works, and Auto took a model that sees none: one that does goes on
        modelFor: (text) => {
          if (!hasPicture(text)) return undefined;
          // (settings that cannot be read now change nothing for it)
          let now = router;
          try { now = this.agentRouter(); } catch { /* as it was */ }
          const other = seeingModel(now, pick, chosen, host.held());
          if (!other) return undefined;
          warn(`${other.model} goes on with it: there is a picture now, and ${pick.model} ${sight(now.get(pick.key)?.caps ?? pick) > 1 ? 'does not see pictures' : 'was not asked yet whether it sees them'}`);
          pick = other;
          run.model = other.model;
          this.changed('usage', '', 0);
          return other;
        },
        onSkills: (names, line) => {
          run.log?.step('info', line, [], { stage: 'agent' });
          cur.skills(names);
          cur.log.step('info', line, [], { stage: 'agent' });
        },
        onSent: () => cur.sent(),
        onForced: (line) => {
          run.log?.step('warn', line, [], { stage: 'agent' });
          cur.log.step('warn', line, [], { stage: 'agent' });
        },
        onStart: (title, version) => {
          run.log?.step('model', `${title} ${version} works on it, on ${pick.model} (kept for this issue)`, [], { stage: 'agent' });
          cur.log.step('model', `${title} ${version} works on it, on ${pick.model} (kept for this issue)`, [], { stage: 'agent' });
        },
        onEvent: (e, title) => {
          run.log?.onAgentEvent(e, title, root);
          cur.event(e, title);
        },
        // a note (or a change of the issue) while it works: the agent gets it now, in the same conversation
        inbox: ctx.inbox,
        onNote: (texts, cut) => {
          run.log?.step('change', `handed to the agent now – it goes on with ${texts.length === 1 ? 'it' : `these ${texts.length}`} in the same conversation`, texts.map((t) => noteLine(t).slice(0, 300)), { stage: 'agent' });
          // in the conversation: the turn so far ends – stopped for the note, its work goes on in the next one (not
          // "no change, done") – and the note is the next message. What the turn changed is looked at before the agent
          // goes on (later, the next turn's edits were counted as its own)
          const ended = cur.end(cut ? 'handed' : 'done');
          cur = this.autoTurn(s, texts.join('\n\n---\n\n'), root, ctx.signal, runStart);
          return ended;
        },
        onFiles: (id) => this.forgetting.begin({ agent, root: resolve(root), id }),
        onOver: (id) => this.forgetting.ended({ agent, root: resolve(root), id }),
      });
      await cur.end(r.status === 'completed' ? 'done' : 'failed', r.status === 'completed' ? undefined : r.error ?? `${AGENTS[agent].title} did not end its work`);
      return r;
    } catch (e) {
      const stopped = ctx.signal.aborted;
      await cur.end(stopped ? 'stopped' : 'failed', stopped ? errorMessage(ctx.signal.reason ?? e) : connectionText(errorMessage(e)));
      throw e;
    } finally {
      this.runEvents.delete(label);
    }
  }

  /**
   * The conversation of an issue's work in its work tree (Auto and Manual alike): the one it had, or a
   * new one. It is shown in the issue's screen as a project session is.
   */
  private issueSession(run: NonNullable<DesktopService['jira']>, root: string): { s: SessionData; first: boolean } {
    const key = run.key!;
    const choice = readChoice(key);
    let s = this.issueSessionOf(key, root);
    const first = !s;
    if (!s) {
      const now = new Date().toISOString();
      const issue = this.jiraIssues.find((i) => i.key === key);
      s = { id: `${now.replace(/[:.]/g, '-').slice(0, 19)}-${randomUUID().slice(0, 6)}`, project: resolve(root), title: `${key}: ${issue?.summary ?? ''}`.trim().slice(0, 80), createdAt: now, updatedAt: now, status: 'done', turns: [], jira: { key }, ...(run.agent && isAgentId(run.agent) ? { agent: { id: run.agent } } : {}) };
      this.sessions.set(s.id, s);
      this.save(s);
    }
    if (choice && choice.session !== s.id) saveChoice(key, { ...choice, session: s.id });
    return { s, first };
  }

  /** an issue's conversation (in this work tree, when one is named): the one its choice names, else the latest of the issue */
  private issueSessionOf(key: string, root?: string): SessionData | undefined {
    const at = (x: SessionData | undefined) => (x && x.jira?.key === key && (!root || resolve(x.project) === resolve(root)) ? x : undefined);
    const named = readChoice(key)?.session;
    return at(named ? this.sessions.get(named) : undefined) ?? [...this.sessions.values()].filter((x) => at(x)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  }

  /**
   * A turn of an Auto issue's conversation: what the agent was told (the issue, a note, a change),
   * its steps and answer as in a project session, and what it changed (View diff). Nobody answers in
   * it: the agent decides by itself; Stop stops the issue's work.
   */
  private autoTurn(s: SessionData, text: string, root: string, signal: AbortSignal, since?: Promise<string | undefined>) {
    const log = new WorkLog('session');
    const t: Turn = { id: `${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}-${s.turns.length + 1}`, text, mode: 'task', at: new Date().toISOString(), log: log.snapshot(), todos: [] };
    s.turns.push(t);
    s.status = 'running';
    s.updatedAt = t.at;
    this.autoTurns.set(s.id, log);
    log.onChange = () => this.changed('session', s.id, 150, true);
    log.begin('agent');
    const said = new AnswerText();
    this.autoSaid.set(s.id, said);
    const stateDir = stateDirFor(root);
    t.work = turnWorkDir(stateDir, s.id, t.id);
    // the folder before the turn: what it changed, and its diff – taken before the agent starts (a slow disk
    // took it after the agent's first edit, and the turn showed no change); a note's turn, which begins while
    // the agent goes on, counts from the run's start. What the turn before it changed is still looked at (it was
    // stopped, in a big folder): first that, or this one's work would be counted as its
    const snap = new FolderSnapshot(root, join(stateDir, 'snapshot.git'));
    mkdirSync(t.work, { recursive: true });
    const before = (since ?? abortable(Promise.all([this.snapLooks.get(s.id), this.folderHeld.get(resolve(root))]), signal).then(() => snap.take(signal)).catch(() => undefined)).then((b) => {
      // the app may close in the middle of the turn: what it changed is found from this then
      try {
        if (b) writeFileSync(join(t.work!, 'before.tree'), b);
      } catch {
        /* its end looks all the same */
      }
      return b;
    });
    this.save(s);
    this.changed('session', s.id);
    // the agent got the message (a note's turn: it works already): before that nothing in the folder is its work
    let sent = !!since;
    let ended: Promise<void> | undefined;
    const skills: string[] = [];
    return {
      log,
      /** skills given in full with this turn (the Session tab's Skills used) */
      skills: (names: string[]) => void skills.push(...names.filter((n) => !skills.includes(n))),
      turn: t,
      before,
      sent: () => void (sent = true),
      event: (e: AgentEvent, title: string) => {
        log.onAgentEvent(e, title, root);
        if (said.add(e) && this.autoSaid.get(s.id) === said) this.changed('stream', s.id, STREAM_MS);
        if (e.type === 'usage' && e.used && e.size) t.context = { used: e.used, window: e.size };
      },
      /** the turn ends: stopped, failed or done – what it changed is shown */
      end: (status: 'done' | 'stopped' | 'failed' | 'handed', error?: string): Promise<void> =>
        (ended ??= (async () => {
          if (said.text.trim()) t.answer = said.text.trim();
          if (error) log.step(status === 'stopped' ? 'warn' : 'fail', error);
          log.finish(status === 'done' || status === 'handed' ? 'done' : 'failed');
          // the log is the turn's from now on: a next turn may run already
          t.log = log.snapshot();
          t.todos = log.todos;
          t.todoOwner = log.todoOwner;
          if (this.autoSaid.get(s.id) === said) this.autoSaid.delete(s.id);
          if (this.autoTurns.get(s.id) === log) {
            this.autoTurns.delete(s.id);
            s.status = status === 'handed' ? 'done' : status;
          }
          this.save(s);
          const b = await before;
          // one look into the folder's snapshots at a time (a note's turn may end while the one before it is still
          // looking: two at once on one snapshot store failed on Windows, and the turn showed no change)
          // (stopped before the folder was recorded: nothing to look at, nothing to wait for)
          const look = !b || !sent ? Promise.resolve([] as FileChange[]) : (this.snapLooks.get(s.id) ?? Promise.resolve()).then(() => this.turnChanges(snap, b, t)).catch(() => [] as FileChange[]);
          if (b && sent) {
            const looked: Promise<void> = look.then(() => {
              if (this.snapLooks.get(s.id) === looked) this.snapLooks.delete(s.id);
            });
            this.snapLooks.set(s.id, looked);
          }
          // after Stop not waited for without end, as in a session: the turn ends, and the list follows
          let late = false;
          const files = await abortable(look, abortLater(signal, this.opts.agentStopMs ?? STOP_MS)).catch(async () => {
            const found = this.closing ? await Promise.race([look, sleep(STOP_MS).then(() => undefined)]) : undefined;
            late = !found;
            return found ?? [];
          });
          t.result = { status: files.length || !t.answer || status === 'handed' ? status : 'answered', files, applied: files.length > 0, ...(files.length ? { diffPath: join(t.work!, 'changes.diff') } : {}), ...(error ? { status, error } : {}), ...(skills.length ? { skills } : {}), ...(late ? { comparing: true } : {}) };
          if (late) {
            // (a conversation that goes on in this folder waits for it too)
            this.holdFolder(resolve(root), COMPARING, look);
            void look.then((found) => this.leftFiles(s, t, found));
          }
          this.save(s);
          this.changed('session', s.id);
        })()),
    };
  }

  /**
   * Manual work on an issue: the worker made its branch (in Kurultay's clone, or in the person's own
   * folder); the work is a conversation of the person with the agent there, as in a project – the
   * agent asks what it needs. Create merge request and Finish hand it on to the worker (the merge request,
   * the comment on the issue); Stop leaves it to go on later, in the same conversation.
   */
  private async jiraManualRun(run: NonNullable<DesktopService['jira']>, root: string, task: string, ctx: IssueRunContext): Promise<IssueRunReport> {
    ctx.signal.throwIfAborted();
    const key = run.key!;
    const { s: sess, first } = this.issueSession(run, root);
    run.ready = true;
    this.changed('session', sess.id);
    run.log?.step('agent', first ? 'you work on it with the agent in the conversation – commit in its Git tab, then Push or Create merge request' : 'the conversation goes on', [], { stage: 'agent' });
    // the conversation works on the issue's model (chosen beside Run, else the one of the settings); one that has its
    // own keeps it (chosen in it, it is the issue's too)
    const model = sess.model ? undefined : this.issueModel(key);
    if (model && this.isModel(model)) {
      sess.model = short(model);
      this.save(sess);
      this.changed('session', sess.id);
    }
    // Run with another agent (Run's menu): the conversation goes on with it
    if (!first && run.agent && isAgentId(run.agent) && sess.agent?.id !== run.agent && !this.running.has(sess.id)) this.setAgent(sess.id, run.agent);
    // the issue first (with its notes); later only what is new (a follow-up, a changed description) – and when
    // nothing is new but the agent's last turn did not end well (stopped, failed, the app closed), Run goes on with it
    const lastTurn = sess.turns.at(-1);
    const broke = !lastTurn || (lastTurn.result && ['failed', 'stopped'].includes(lastTurn.result.status)) || !lastTurn.result;
    const again = this.reopened.get(key);
    this.reopened.delete(key);
    if (ctx.switchedFrom && !first) (sess.notes ??= []).push(otherWorkNote(key, ctx.switchedFrom, branchOf(root) ?? ''));
    const fresh = newPart(task);
    // files of the issue that the conversation never got (attached just before the app was closed)
    const has = new Set([...sess.turns.map((t) => t.text), fresh].flatMap((t) => filesIn(t)).map((f) => f.id));
    const lost = first ? [] : filesIn(task).filter((f) => !has.has(f.id));
    const news = [fresh, ...(lost.length ? [`${NEW_FILES}\n${lost.map(markOf).join(' ')}`] : [])].filter(Boolean).join('\n\n');
    const text = first ? task : again === 'handed' ? '' : news || (!again && !this.running.has(sess.id) && broke ? (lastTurn ? `[Kurultay] Go on with ${key} where you stopped.` : task) : '');
    // what the conversation already has (the run goes on after a Stop or a restart): not said again
    const said = !!text && !first && sess.turns.some((t) => t.text === text);
    if (said) run.log?.step('info', 'the conversation goes on where it was – what it was told is not sent again', [], { stage: 'agent' });
    else if (text && !this.running.has(sess.id)) this.turn(sess, text, 'task');
    else if (text) this.send(sess.id, text, 'task');
    this.changed('jira');
    this.changed('issue', key);
    return new Promise<IssueRunReport>((done, fail) => {
      // a changed description or a new comment while the person works: a message in the conversation
      const look = setInterval(() => {
        const unread = ctx.inbox.unread();
        if (!unread.length) return;
        ctx.inbox.clear();
        const msg = `[Kurultay] The issue changed while we work – take this into account:\n\n${unread.join('\n\n---\n\n')}`;
        if (this.running.has(sess.id)) this.send(sess.id, msg, 'task');
        else this.turn(sess, msg, 'task');
        run.log?.step('change', 'the change went into the conversation', unread.map((u) => (u.startsWith(NEW_FILES) ? noteLine(u) : u.split('\n')[0]).slice(0, 200)), { stage: 'agent' });
      }, 1000);
      look.unref?.();
      const stopLooking = () => {
        clearInterval(look);
        ctx.signal.removeEventListener('abort', stop);
        run.manual = undefined;
        this.changed('issue', key);
      };
      const stop = () => {
        stopLooking();
        // the work is stopping until the agent's turn has ended: its last changes are in the work tree then
        const live = this.running.get(sess.id);
        this.stopSession(sess.id);
        void Promise.resolve(live?.over).catch(() => undefined).then(() => fail(ctx.signal.reason ?? new Error('stopped')));
      };
      ctx.signal.addEventListener('abort', stop, { once: true });
      run.manual = {
        session: sess.id,
        root,
        finish: async (end) => {
          if (this.running.has(sess.id)) throw new Error('the agent is working – wait for it to finish, or stop it');
          stopLooking();
          // what was asked for on the issue and never got into the conversation (it came in this moment, or while the app
          // was closed): not done – it waits for the next Run (as files do)
          const left = ctx.asked().filter((r) => !sess.turns.some((t) => t.text.includes(r.trim())));
          this.changed('session', sess.id);
          done({ status: 'completed', changedFiles: [], finalVerify: { skipped: true, ok: true, score: 1, steps: [], note: 'worked on with you in the conversation' }, reportPath: '', ...(left.length ? { left } : {}), ...end });
        },
      };
      this.changed('issue', key);
    });
  }

  /** the model an issue's work is to run on: chosen for it beside Run, else the one of the settings; none: Auto */
  private issueModel(key: string | undefined): string | undefined {
    return modelFor(key ? readModel(key) : undefined, this.jiraModelChoice());
  }

  /**
   * The model of an issue, chosen beside its Run: '' – the one of the settings; AUTO_MODEL – Auto, whatever they say;
   * else a model by its name. Kept for the issue: every later run (Auto, Manual, the queue) works on it.
   */
  private setIssueModel(key: string, model: string) {
    if (model && model !== AUTO_MODEL && !this.isModel(model)) throw new Error(`no such model: ${model} – the models are in Settings › Models`);
    saveModel(key, model || undefined);
    // its conversation, when it has one, goes on with it (none: Run takes the one of the settings)
    const s = this.issueSessionOf(key);
    if (s) {
      if (model && model !== AUTO_MODEL) s.model = short(model);
      else delete s.model;
      this.save(s);
      this.changed('session', s.id);
    }
    this.changed('issue', key);
    return { model };
  }

  /** a model of the configuration, by its name or key (name@endpoint) */
  private isModel(model: string): boolean {
    return this.userConfig().endpoints.some((e) => !e.disabled && !e.rolesOnly && (e.models ?? []).some((m) => m === model || `${m}@${e.name}` === model));
  }

  /** the model chosen for the Jira work (Settings › Agent › Jira model); none: the best one an agent can use */
  private jiraModelChoice(): string | undefined {
    try {
      const a = (this.userConfig() as KurultayConfig & { agents?: Record<string, unknown> }).agents;
      return typeof a?.jiraModel === 'string' && a.jiraModel ? a.jiraModel : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * A review by the bundled agent (Settings › Agents › Review, or the one chosen for this run): it
   * reads the folder and changes nothing – no edits, no commands, nothing asked – and gives its
   * findings with Kurultay's review_comment tool (or as JSON at the end). The review goes in several
   * conversations of one agent process (review-flow.ts). Models are the gateway's choice; a model kept for the Jira work is not used.
   */
  private async reviewAgentRun(r: ReviewRunRequest): Promise<ReviewRunResult> {
    const waits = new ReviewWaits((now) => r.onNow?.(now));
    waits.set('open', WAITS.start);
    await abortable(this.agentsReady(), r.signal);
    const agent = this.runnable(agentFor(r.agent ?? this.agentChoice('review'))).agent;
    const small = this.windowSays('review', agent, r.model);
    if (small?.stops) return { summary: '', status: 'failed', steps: 0, error: small.text };
    const host = await abortable(this.agentHost(), r.signal);
    let model: string | undefined;
    const unseen = new Set<string>();
    /** the pictures a model got: `model place`, the oldest of a conversation is 0 */
    const got = new Set<string>();
    this.runEvents.set(r.label, (e) => {
      r.onEvent?.(e);
      if (e.type === 'llm.request' && e.source) model = short(e.source);
      // (of a conversation that is told what it waits for: not of the agent's small requests, a title)
      const talk = e.data?.asked === 'fast' ? '' : String(e.data?.talk ?? '');
      if (waits.is(talk) && e.type === 'llm.wait') waits.set(talk, e.data?.why === 'paused' ? WAITS.paused : WAITS.busy);
      if (waits.is(talk) && e.type === 'llm.request') waits.set(talk, WAITS.model, true);
      if (e.type === 'llm.enough') r.onStep?.(`looked things up ${String(e.data?.n)} times – it answers with what it has`);
      repeatedStep(e, (what) => r.onStep?.(what));
      startStep(e, unseen, (what) => r.onStep?.(what));
      if (e.type !== 'llm.pictures' || e.data?.asked === 'fast') return;
      const what = unseenText(e, unseen);
      if (what) r.onStep?.(what);
      // of the notes' pictures only (the first ones of each conversation, the agent opens others after them), and not one
      // that this model got before
      const d = e.data as unknown as PicturesTold;
      const notes = picturesIn(this.reviewNotes.list(r.label).map((n) => n.text).join('\n'));
      const place = (i: number): number => d.of - 1 - i;
      if (d.taken) for (let i = 0; i < d.of; i++) if (!d.left.includes(i)) got.add(`${e.source} ${place(i)}`);
      const left = d.left.filter((i) => place(i) < notes && !got.has(`${e.source} ${place(i)}`));
      r.onUnseen?.(unseenText({ ...e, data: { ...d, left } }, new Set()));
    });
    let h: RunHandle | undefined;
    /** the conversations open in the agent, and what takes their events */
    const talking = new Set<{ rt: RunHandle['rt']; sid: string; onEvent: (id: string, e: AgentEvent) => void }>();
    // a conversation with a file of the person's notes in it is deleted when the review ends – also when the app does not live to see it
    const talkIs = (sid: string): OverTalk => ({ agent, root: resolve(r.root), id: sid });
    const onFiles = (sid: string) => { if ([...talking].some((t) => t.sid === sid)) this.forgetting.begin(talkIs(sid)); };
    let onComment: ReviewRunRequest['onComment'] = r.onComment;
    let steps = 0;
    const tools = [reviewTool((rc) => onComment(rc))];
    const stuck = this.stuckAsk(r.label, this.workName(r.label), { step: (_kind, text) => r.onStep?.(text) }, { onModel: (m) => r.onModel?.(m) });
    /** the agent reads Kurultay's tools again for every conversation (one process of its own each), or keeps those of the first */
    let again = true;
    const open = async (looks: number): Promise<Talk> => {
      r.signal.throwIfAborted();
      waits.set('open', host.alive(agent, r.label) ? WAITS.open : WAITS.start);
      // (an agent that ended meanwhile is started again)
      const run = await host.run(agent, r.label, { cwd: r.root, purpose: 'review', label: r.label, signal: r.signal, permissions: 'read-only', tools, mcpServers: this.userMcp(), ...stuck });
      const first = run !== h;
      h = run;
      if (first) {
        // the model chosen for this review; none: the best one
        host.pin(run, r.model ? this.modelKey(this.agentRouter(), r.model) : undefined);
        host.active(run, true);
        run.rt.on('files', onFiles);
      }
      r.signal.throwIfAborted();
      // (one that only answers from what it is given has no tools, Kurultay's and the person's neither: nothing is waited for)
      const tooled = looks > 0;
      if (!first && again && tooled) host.toolsAgain(run);
      const sid = (await abortable(run.rt.newSession(r.root, tooled ? run.mcp : []), r.signal)).sessionId;
      host.limitLooks(run, sid, looks);
      // its review_comment at hand from its first request: an agent that connects its MCP servers in the background
      // (Qwen Code) sent the first one without it – a model that answered at once had to write its findings as text
      const ready = !tooled || await Promise.race([host.toolsReady(run, first ? undefined : 2000), new Promise<boolean>((res) => r.signal.addEventListener('abort', () => res(true), { once: true }))]);
      if (!ready && first) r.onStep?.('the agent did not get Kurultay\'s review tool in time – its findings are taken from its answer');
      if (!ready && !first) again = false;
      r.signal.throwIfAborted();
      // the closing word: what the agent wrote after the last step it started
      let word = new ClosingWord();
      /** the steps told already, and the calls of Kurultay's own tools */
      const told = new Set<string>();
      /** the steps that go on, Kurultay's own apart, and those that ended */
      const going = new Set<string>();
      const mine = new Set<string>();
      const over = new Set<string>();
      const onEvent = (id: string, e: AgentEvent) => {
        if (id !== sid) return;
        const first = word.on(e);
        // (what comes after the turn's end is waited for by nobody)
        const now = waits.is(sid);
        if (now && e.type === 'thought') waits.set(sid, WAITS.think);
        if (now && e.type === 'text') waits.set(sid, WAITS.write);
        if (e.type !== 'tool') return;
        const own = isKurultayTool(e.step.title) || /review_comment/.test(e.step.title);
        if (e.step.status === 'completed' || e.step.status === 'failed') {
          over.add(e.step.id);
          mine.delete(e.step.id);
          // (its end may be told after the model's next word; a finding of the same answer may be on its way still)
          if (going.delete(e.step.id) && !going.size && now === WAITS.look) waits.set(sid, mine.size ? WAITS.write : WAITS.model);
        } else if (now && !over.has(e.step.id)) {
          (own ? mine : going).add(e.step.id);
          // (a finding it hands over is written by the model, as its words are)
          if (!own || !going.size) waits.set(sid, own ? WAITS.write : WAITS.look);
        }
        if (told.has(e.step.id)) return;
        if (first && !own) steps++;
        const line = own ? undefined : stepLine(e.step, r.root);
        if (own || line) told.add(e.step.id);
        if (line) r.onStep?.(line.slice(0, 160));
      };
      run.rt.on('event', onEvent);
      talking.add({ rt: run.rt, sid, onEvent });
      return {
        say: async (text) => {
          word = new ClosingWord();
          going.clear();
          mine.clear();
          waits.set(sid, WAITS.model, true);
          const stop = await run.rt.prompt(sid, text, r.signal).finally(() => waits.end(sid));
          const said = word.text.trim();
          // (a tool call written as text is no word of a review)
          return { text: host.textCall(run)?.text === said ? '' : said, stop };
        },
      };
    };
    try {
      // one conversation at a time is opened: which of two got the tools could not be told
      let opening: Promise<unknown> = Promise.resolve();
      waits.end('open');
      const result = await reviewFlow(
        {
          root: r.root, role: r.role, intro: r.intro, files: r.files, before: r.before, said: r.said, language: r.language ?? 'Turkish', signal: r.signal,
          onComment: r.onComment, onVerdict: r.onVerdict, onPhase: r.onPhase, onStep: r.onStep,
        },
        {
          open: (looks) => {
            const go = () => open(looks);
            const t = opening.then(go, go).finally(() => waits.end('open'));
            opening = t.catch(() => undefined);
            return t;
          },
          notes: () => this.reviewNotes.list(r.label),
          onComment: (take) => { onComment = take; },
          title: () => h?.rt.spec.title ?? agent,
        },
      );
      const title = h && `${h.rt.spec.title} ${h.rt.init?.agentInfo?.version ?? h.rt.spec.version}`;
      return { ...result, model, steps, ...(title ? { agent: title } : {}) };
    } catch (e) {
      if (r.signal.aborted) return { summary: '', status: 'stopped', model, steps };
      return { summary: '', status: 'failed', model, steps, error: errorMessage(e) };
    } finally {
      waits.close();
      for (const t of talking) t.rt.off('event', t.onEvent).off('files', onFiles);
      if (h) host.active(h, false);
      this.runEvents.delete(r.label);
      // one process per review: it ends with it – waited for: on Windows its work tree cannot be taken away while the
      // agent runs in it (OpenCode ends in a moment)
      await host.end(agent, r.label).catch(() => undefined);
      // its conversations are never taken up again: those with a file of the person's notes in them go
      for (const t of talking) if (t.rt.hadFiles(t.sid)) this.forgetting.ended(talkIs(t.sid));
    }
  }

  // ---------- ask: questions with no project ----------

  private askFile(id: string): string {
    if (!/^[\w-]+$/.test(id)) throw new Error('no such question');
    return join(askDir(), `${id}.json`);
  }

  private readonly asking = new Map<string, AbortController>();
  /** the answer of a question as it comes (by thread): the window shows it under the question */
  private readonly askStreams = new Map<string, { at: string; text: string }>();
  /** what the models' servers did with the pictures of the questions: the next question has another router */
  private readonly askPictures = new Map<string, PictureMemory>();

  private askList() {
    if (!existsSync(askDir())) return { threads: [] };
    const threads = readdirSync(askDir())
      .filter((n) => n.endsWith('.json'))
      .map((n) => readJson<AskThread>(join(askDir(), n)))
      .filter((t): t is AskThread => !!t?.id)
      .map((t) => ({ id: t.id, title: t.title, at: t.turns[t.turns.length - 1]?.at ?? t.at, running: this.asking.has(t.id) }))
      .sort((a, b) => b.at.localeCompare(a.at));
    return { threads };
  }

  private askGet(id: string) {
    const t = readJson<AskThread>(this.askFile(id));
    if (!t) throw new Error('no such question');
    return { ...t, running: this.asking.has(id) };
  }

  /** Stop: the answer being written ends – what came of it stays */
  private askStop(id: string) {
    const ctl = this.asking.get(id);
    if (!ctl) return { ok: false };
    ctl.abort(new Error('stopped by you'));
    return { ok: true };
  }

  private askRemove(id: string) {
    this.asking.get(id)?.abort();
    const had = readJson<AskThread>(this.askFile(id))?.turns.map((t) => t.q) ?? [];
    rmSync(this.askFile(id), { force: true });
    this.forgetFiles(had);
    this.changed('ask');
    return { ok: true };
  }

  /** A question (new, or the next one of a thread): the model answers from what it knows – no project is read. */
  private askSend(id: string | undefined, text: string, model?: string) {
    if (!text.trim()) throw new Error('write the question first');
    this.notTesting('ask');
    const now = new Date().toISOString();
    const t: AskThread = id ? (readJson<AskThread>(this.askFile(id)) ?? (() => { throw new Error('no such question'); })()) : { id: `${now.replace(/[:.]/g, '-').slice(0, 19)}-${Math.random().toString(36).slice(2, 8)}`, title: titleOf(text).trim().split('\n')[0].slice(0, 120), at: now, turns: [] };
    if (this.asking.has(t.id)) throw new Error('the answer to the last question is still coming');
    if (model !== undefined) t.model = model || undefined;
    const turn: AskThread['turns'][number] = { q: text.trim(), at: now };
    t.turns.push(turn);
    mkdirSync(askDir(), { recursive: true });
    writeJson(this.askFile(t.id), t);
    const ctl = new AbortController();
    this.asking.set(t.id, ctl);
    this.changed('ask', t.id);
    void (async () => {
      const started = Date.now();
      try {
        mkdirSync(join(askDir(), 'work'), { recursive: true });
        // its requests count for the usage bars and the models' marks, like a session's
        const bus = new EventBus();
        bus.on('event', this.track(`ask:${t.id}`, `Ask: ${t.title}`, 'session'));
        let unseen: string | undefined;
        bus.on('llm.pictures', (e: KEvent) => {
          const own = (e.data as unknown as PicturesTold).left.some((i) => i < picturesIn(turn.q));
          unseen = own ? unseenText(e, new Set()) : undefined;
        });
        const app = await abortable(createApp({ root: join(askDir(), 'work'), bus, requireModels: true, discoverTimeoutMs: this.opts.discoverTimeoutMs ?? 20_000, learn: false }), ctl.signal);
        app.router.pinned = t.model;
        app.router.pictures = this.askPictures;
        this.pauseSilent(app.router);
        this.addSight(app.router);
        app.router.tryPicturesAgain();
        // as much of the attached files as fits beside the question and the answer
        const windows = app.router.list().filter((h) => (t.model ? h.caps.key === t.model || h.caps.model === t.model : h.caps.reachable !== false)).map((h) => h.caps.contextWindow);
        const talk = t.turns.slice(-7).reduce((n, x) => n + tokensAtMost(wordsOf(x.q)).tokens + tokensAtMost(x.a ?? '').tokens, 0);
        let messages: ChatMessage[] = [];
        const tell = (share: number) => {
          const told = askMessages(t.turns, Math.max(700, (Math.max(8192, ...windows) - 6000 - talk) * share));
          messages = told.messages;
          if (told.cut.length) turn.note = told.cut.join('; ');
        };
        tell(1);
        const ask = (exclude?: string[]) => {
          // what comes is shown as it comes: the answer so far, without the model's thinking
          let raw = '';
          return app.router.chat(
            {
              messages,
              temperature: 0.3,
              maxTokens: 4000,
              purpose: 'ask',
              signal: ctl.signal,
              onToken: (c) => {
                raw += c;
                const text = stripThinking(raw).content;
                if (text) {
                  this.askStreams.set(t.id, { at: turn.at, text });
                  this.changed('ask-stream', t.id, STREAM_MS);
                }
              },
            },
            { role: 'planner', ...(exclude ? { exclude } : {}) },
          );
        };
        let r = await ask().catch((e: unknown) => {
          // (no estimate knows every tokenizer: once more with half of the files)
          if (!(e instanceof LlmError && e.kind === 'context_length' && t.turns.some((x) => filesIn(x.q).length))) throw e;
          tell(0.5);
          return ask();
        });
        ctl.signal.throwIfAborted();
        // no answer – only its thinking, or nothing (a long question; a model that thought until it stopped): another
        // model is asked once; none: it is said, not left as an empty answer
        if (!r.content.trim()) {
          const first = short(r.model);
          this.askStreams.delete(t.id);
          r = await ask([r.model]).catch((e: unknown) => {
            throw new Error(`${first} gave no answer${r.thinking.trim() ? ' (it only thought)' : ''}, and no other model answered: ${errorMessage(e)}`);
          });
          ctl.signal.throwIfAborted();
          if (!r.content.trim()) throw new Error(`no answer came – ${first} and ${short(r.model)} sent ${r.thinking.trim() ? 'only their thinking' : 'nothing'}. Ask again, or pick another model`);
        }
        turn.a = r.content.trim();
        turn.model = short(r.model);
        if (unseen) turn.note = [turn.note, unseen].filter(Boolean).join('; ');
      } catch (e) {
        turn.error = ctl.signal.aborted ? errorMessage(ctl.signal.reason) : connectionText(errorMessage(e));
        // stopped while it was written: what came stays, and is said to be a part of the answer
        const part = ctl.signal.aborted && this.askStreams.get(t.id);
        if (part && part.at === turn.at) turn.a = part.text.trim();
      } finally {
        turn.ms = Date.now() - started;
        this.endUsage(`ask:${t.id}`);
        this.askStreams.delete(t.id);
        this.asking.delete(t.id);
        // deleted meanwhile: it stays deleted
        if (existsSync(this.askFile(t.id))) writeJson(this.askFile(t.id), t);
        this.changed('ask', t.id);
      }
    })();
    return { id: t.id };
  }

  // ---------- files attached to a message, a note, a question (attachments/store.ts) ----------

  /** keep a file the person attached; the window gets what it shows of it */
  private async addFile(p: Record<string, unknown>) {
    const num = (v: unknown): number | undefined => (typeof v === 'number' && v > 0 ? v : undefined);
    const a = await addAttachment({
      name: typeof p.name === 'string' ? p.name : '',
      ...(typeof p.path === 'string' && p.path ? { path: p.path } : {}),
      ...(p.data instanceof Uint8Array ? { data: p.data } : {}),
      ...(typeof p.view === 'string' && p.view ? { view: p.view } : {}),
      width: num(p.width),
      height: num(p.height),
      unseen: p.unseen === true,
      bytes: num(p.bytes),
    });
    return this.fileView(a.id);
  }

  /** what the window shows of an attached file; `picture`: with the picture itself, `text`: with (the beginning of) its text */
  private fileView(id: string, o: { picture?: boolean; text?: boolean } = {}) {
    const a = getAttachment(id);
    if (!a) return { id, gone: true as const };
    const what = [...(a.text?.until ? [`only up to ${a.text.until}`] : []), ...(a.text?.pictures ? [`${plural(a.text.pictures, 'picture')} in it not read`] : []), ...(a.text?.notes ?? [])];
    return {
      id: a.id,
      mark: markOf(a),
      name: a.name,
      kind: a.kind,
      type: a.type,
      bytes: a.bytes,
      about: kindOf(a),
      ...(a.text ? { chars: a.text.chars } : {}),
      ...(what.length ? { missing: what.join('; ') } : {}),
      ...(a.view ? { width: a.view.width, height: a.view.height } : {}),
      ...(o.picture && a.view ? { url: pictureUrl(a) } : {}),
      ...(o.text && a.text ? { text: readFileSync(pathIn(a, a.text.file), 'utf8').slice(0, 200_000) } : {}),
    };
  }

  /** every attached file a message, a note or a question still names */
  private filesUsed(): Set<string> {
    const used = new Set<string>();
    const look = (text: string | undefined): void => { for (const f of filesIn(text ?? '')) used.add(f.id); };
    for (const s of this.sessions.values()) {
      for (const t of s.turns) [t.text, ...(t.answered ?? [])].forEach(look);
      [s.box, ...(s.notes ?? [])].forEach(look);
    }
    for (const t of this.unsent.values()) look(t);
    for (const l of this.early.values()) l.parts.forEach(look);
    for (const r of this.running.values()) [r.next?.text, r.after?.text].forEach(look);
    for (const g of this.goals()) look(g.text);
    this.reviewNotes.texts().forEach(look);
    for (const i of Object.values(this.issueState().issues)) {
      (i as { requests?: string[] }).requests?.forEach(look);
      attachmentsOf(i.files).forEach((id) => used.add(id));
    }
    if (existsSync(askDir())) for (const f of readdirSync(askDir())) if (f.endsWith('.json')) readJson<AskThread>(join(askDir(), f))?.turns?.forEach((t) => look(t.q));
    return used;
  }

  /** the files of texts that are gone go with them – not one that another message names too */
  private forgetFiles(texts: string[], and: string[] = []): void {
    const ids = [...texts.flatMap((t) => filesIn(t).map((f) => f.id)), ...and];
    if (!ids.length) return;
    const used = this.filesUsed();
    for (const id of ids) if (!used.has(id)) removeAttachment(id);
  }

  /** where the texts that name files are kept */
  private textFiles(): string[] {
    const all = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => join(dir, f)) : []);
    return [...all(sessionsDir()), ...all(askDir()), goalsFile(), join(kurultayHome(), 'jira-state.json'), this.reviewNotes.file].filter((f) => existsSync(f));
  }

  private sweepFiles(): void {
    try {
      const old = 3_600_000;
      if (!existsSync(attachmentsDir()) || !sweepAttachments(this.filesUsed(), old, true).length) return;
      // one that cannot be read now (another program holds it, it is damaged) may name them: nothing is swept then, the
      // next start looks again
      for (const f of this.textFiles()) JSON.parse(readFileSync(f, 'utf8'));
      sweepAttachments(this.filesUsed(), old);
    } catch {
      /* the next start looks again */
    }
  }

  // ---------- goals: what the user adds to an issue on top of its description ----------

  private goals(): JiraGoal[] {
    const g = readJson<{ goals?: JiraGoal[] }>(goalsFile())?.goals;
    return Array.isArray(g) ? g.filter((x) => x && typeof x.key === 'string' && typeof x.text === 'string') : [];
  }

  private editGoals(change: (g: JiraGoal[]) => void): void {
    const goals = this.goals();
    change(goals);
    writeJson(goalsFile(), { goals });
    this.changed('goals');
    this.changed('jira', '', 300);
  }

  /** The notes the agent of an issue had are done with its work – or wait again. */
  private goalsOver(key: string, waits: (g: JiraGoal) => boolean): void {
    this.editGoals((gs) => gs.forEach((g) => g.key === key && g.state === 'in-use' && Object.assign(g, { state: waits(g) ? 'waiting' : 'done', at: new Date().toISOString() })));
  }

  private goalsView(key?: string) {
    const title = (k: string) => this.jiraIssues.find((i) => i.key === k)?.summary;
    const goals = this.goals()
      .filter((g) => !key || g.key === key)
      .map((g) => {
        const running = this.jira?.key === g.key || this.manualRuns.has(g.key);
        // (its work was stopped, failed or was cut off: nobody has it now – it waits for the issue's next run)
        return { ...g, title: title(g.key), running, ...(g.state === 'in-use' && !running ? { state: 'waiting' as const } : {}) };
      })
      .sort((a, b) => b.added.localeCompare(a.added));
    return { goals };
  }

  private addGoal(key: string, text: string) {
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) throw new Error(key ? `not a Jira issue key: ${key}` : 'which issue?');
    if (!text.trim()) throw new Error('write the note first');
    this.editGoals((g) => g.push({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, key, text: [wordsOf(text).trim().slice(0, 4000), ...filesIn(text).map(markOf)].filter(Boolean).join('\n\n'), added: new Date().toISOString(), state: 'waiting' }));
    // the issue being worked on takes it at once
    if (this.jira?.key === key) this.jira.worker?.nudge();
    return this.goalsView(key);
  }

  private removeGoal(id: string) {
    const g = this.goals().find((x) => x.id === id);
    if (!g) throw new Error('no such note');
    if (g.state === 'in-use' && this.jira?.key === g.key) throw new Error('the agent is working on this note – it can be deleted when the work ends');
    this.editGoals((gs) => gs.splice(gs.findIndex((x) => x.id === id), 1));
    if (g.state === 'in-use') this.notAskedAgain(g);
    this.forgetFiles([g.text]);
    return this.goalsView();
  }

  /** A note of a work that was stopped is deleted: what the issue's next run goes on with does not have it any more either. */
  private notAskedAgain(g: JiraGoal): void {
    if (this.manualRuns.has(g.key)) return;
    const all = this.issueStateToChange();
    const st = all.issues[g.key] as { requests?: string[] } | undefined;
    const left = st?.requests?.filter((r) => r !== goalText(g.text));
    if (!st || left?.length === st.requests?.length) return;
    st.requests = left;
    writeJson(join(kurultayHome(), 'jira-state.json'), all);
  }

  // ---------- the queue: issues done one after another ----------

  /** The queue as it is kept. With nothing in it it is not paused, whoever paused it: what is added next starts by itself. */
  private queue(): JiraQueue {
    const q = readJson<Partial<JiraQueue>>(jiraQueueFile());
    const items = Array.isArray(q?.items) ? q.items.filter((i) => typeof i?.key === 'string') : [];
    return { items, paused: q?.paused === true && items.length > 0, history: Array.isArray(q?.history) ? q.history : [] };
  }

  private queueEdit(change: (q: JiraQueue) => void) {
    const q = this.queue();
    change(q);
    writeJson(jiraQueueFile(), q);
    this.changed('queue');
    this.pumpQueue();
    return this.queueView();
  }

  /** An issue into the queue: `p` is what Queue's window says of it – where its work is done, and a first note. */
  private queueAdd(key: string, title: string | undefined, p: Record<string, unknown> = {}) {
    if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) throw new Error(key ? `not a Jira issue key: ${key}` : 'which issue?');
    // the queue is done by itself, one after another: an issue worked on with you is not for it
    if (readChoice(key)?.mode === 'manual' || this.manualRuns.has(key)) throw new Error(`${key} is worked on with you (Manual) – Run it; the queue does issues by themselves (Auto), one after another`);
    this.beginAnew(key);
    const hand = this.handOver(key, { source: p.source, note: p.note });
    if (!hand?.choice && !readChoice(key)) throw new Error(noPlace(key));
    if (hand?.choice) saveChoice(key, hand.choice);
    if (hand?.note) this.addGoal(key, hand.note);
    return this.queueEdit((q) => {
      if (!q.items.some((i) => i.key === key)) q.items.push({ key, title: title ?? this.jiraIssues.find((i) => i.key === key)?.summary, added: new Date().toISOString() });
    });
  }

  private queueView() {
    const q = this.queue();
    const running = this.jira?.queued ? this.jira.key : q.items.find((i) => i.review && i.review === this.queuedReview)?.key;
    const waits = !q.paused && this.queuePlaces && this.jiraError ? `waits for Jira: ${this.jiraError}` : undefined;
    return {
      paused: q.paused,
      running,
      items: q.items.map((i, n) => ({ ...i, ...(i.key === running && (i.review ? this.reviews.stopping(i.review) : this.jira?.ctl.signal.aborted) ? { stopping: true } : {}), state: i.key === running ? 'running' : q.paused ? 'paused' : 'queued', position: n + 1, ...(i.key === running ? { detail: i.review ? this.reviews.state(i.review)?.phase : this.liveDetail() } : waits && !n && !running ? { detail: waits } : {}) })),
      history: q.history,
    };
  }

  /** Jira's list is read for an issue in the queue whose place is not known – or could not be: the queue waits for a read that can */
  private queuePlaces?: 'reading' | 'waits';
  /** Start the first issue of the queue when nothing else is worked on. */
  private pumpQueue(): void {
    // a model test: the queue goes on when it ends
    if (this.jira || this.queuedReview || this.modelTest || this.testQueued || this.closing) return;
    const q = this.queue();
    const next = q.items[0];
    if (q.paused || !next) return;
    try {
      if (next.review) {
        // (its comments are being sent by hand: it goes on when they are)
        if (this.reviews.isPublishing(next.review)) return;
        // a review of the queue is published when it is done; one that runs by hand already is taken over as it is
        this.queuedReview = next.review;
        // (Kurultay ended while its comments were sent: it is reviewed already – not anew, and everything said twice)
        const had = this.reviews.isRunning(next.review) ? undefined : this.reviews.state(next.review);
        if (had?.mode === 'queue' && (had.endedAt ?? '') > next.added && said(had)) return this.reviewEnded(next.review, had);
        if (!this.reviews.toQueue(next.review)) this.reviews.start(next.review, 'queue');
      } else if (readChoice(next.key)?.mode === 'manual' || this.manualRuns.has(next.key)) {
        // made Manual after it was queued: it is the person's to run – off the queue, and the next one goes on
        q.items = q.items.filter((i) => i !== next);
        q.history.unshift({ key: next.key, title: next.title, status: 'not started', at: new Date().toISOString(), error: 'worked on with you (Manual) – Run it' });
        q.history = q.history.slice(0, QUEUE_HISTORY);
        writeJson(jiraQueueFile(), q);
        this.changed('queue');
        return this.pumpQueue();
      } else if (!readChoice(next.key) && !this.jiraReadOkAt && this.userConfig().jira?.url) {
        // (queued by a version that took the place from the description: it is kept with the first read of Jira's list)
        if (this.queuePlaces === 'reading') return;
        const read = this.jiraRead(this.userConfig());
        this.queuePlaces = 'reading';
        return void read.then(() => {
          this.queuePlaces = this.jiraReadOkAt ? undefined : 'waits';
          if (this.jiraReadOkAt) this.pumpQueue();
          else this.changed('queue');
        });
      } else {
        this.jiraRun(next.key);
        this.jira!.queued = true;
      }
      this.changed('queue');
    } catch (e) {
      this.queuedReview = undefined;
      // not set up: the queue waits, and says why
      q.paused = true;
      q.history.unshift({ key: next.key, title: next.title, status: 'not started', at: new Date().toISOString(), error: errorMessage(e), ...(next.review ? { review: next.review } : {}) });
      q.history = q.history.slice(0, QUEUE_HISTORY);
      writeJson(jiraQueueFile(), q);
      this.changed('queue');
    }
  }

  /** A merge request into the queue: reviewed when its turn comes, and published at once. */
  private queueReview(id: string, label?: string, title?: string) {
    parseReviewId(id);
    return this.queueEdit((q) => {
      if (q.items.some((i) => i.review === id)) return;
      const st = this.reviews.state(id);
      // shown as group/app!12; two projects' merge requests with the same number stay apart
      let key = label?.trim() || (st?.project ? `${st.project}!${st.iid}` : `MR ${id}`);
      if (q.items.some((i) => i.key === key)) key = `${key} (${id})`;
      q.items.push({ key, title: title ?? st?.title, added: new Date().toISOString(), review: id });
    });
  }

  /** Stop a review. One of the queue: the queue waits for you from now on, also when the app closes before the review has ended. */
  private reviewStop(id: string) {
    const r = this.reviews.stop(id);
    if (r.ok && this.queuedReview === id) this.queueWaits();
    return r;
  }

  private queueWaits(): void {
    writeJson(jiraQueueFile(), { ...this.queue(), paused: true });
    this.changed('queue');
  }

  /** A review ended. One of the queue: off the queue, into its history, and the next one starts (stopped by you: the queue waits, see reviewStop). */
  private reviewEnded(id: string, st: ReviewState): void {
    this.changed('reviews', id);
    // the app closes: it stays in the queue, and goes on when the app opens again (pumpQueue)
    if (this.closing || this.queuedReview !== id) return;
    this.queuedReview = undefined;
    const q = this.queue();
    const item = q.items.find((i) => i.review === id);
    if (item) {
      // (stopped while its comments were sent: the review is done – Publish sends the rest, the queue does not review it anew)
      if (st.status !== 'stopped') {
        q.items = q.items.filter((i) => i.review !== id);
        const n = st.findings.filter((f) => f.state === 'published').length;
        const status = st.status === 'published' ? `reviewed – ${plural(n, 'comment')}` : st.status === 'draft' ? 'reviewed – not all comments sent' : 'failed';
        q.history.unshift({ key: item.key, title: item.title, status, at: new Date().toISOString(), review: id, ...(st.webUrl ? { mr: st.webUrl } : {}), ...(st.error ? { error: st.error.slice(0, 300) } : {}) });
        q.history = q.history.slice(0, QUEUE_HISTORY);
      }
      writeJson(jiraQueueFile(), q);
      this.changed('queue');
    }
    this.pumpQueue();
  }

  /** A queued issue is done: off the queue, into its history; the next one starts (stopped by you: the queue waits, see jiraStop). */
  private queueAfter(run: NonNullable<DesktopService['jira']>): void {
    // the app closes: the queue stays as it is – the issue it worked on is the first one again when the app opens
    if (this.closing) return;
    if (run.queued && run.key) {
      const q = this.queue();
      const r = run.result ?? { status: 'failed' };
      // (its work was done when Stop came: it is done, and not started again)
      if (!run.ctl.signal.aborted || !['stopped', 'working', 'waiting'].includes(r.status)) {
        const item = q.items.find((i) => i.key === run.key);
        q.items = q.items.filter((i) => i.key !== run.key);
        q.history.unshift({ key: run.key, title: item?.title, status: r.status, at: new Date().toISOString(), ...(r.mr ? { mr: r.mr } : {}), ...(r.error ? { error: r.error.slice(0, 300) } : {}) });
        q.history = q.history.slice(0, QUEUE_HISTORY);
      }
      writeJson(jiraQueueFile(), q);
      this.changed('queue');
    }
    this.pumpQueue();
  }

  /** Stop the Jira work: one issue worked on with you (its key), or the one running by itself */
  private jiraStop(key?: string) {
    const run = key && this.manualRuns.has(key) ? this.manualRuns.get(key) : !key || this.jira?.key === key ? this.jira : undefined;
    if (!run) return { ok: false };
    run.ctl.abort(new Error('stopped by you'));
    // the queue waits for you from now on (also when the app closes before the work has ended) – also when the issue was
    // run by hand and waits in the queue: it would be started again at once
    if (run === this.jira && (run.queued || this.queue().items.some((i) => i.key === run.key))) this.queueWaits();
    // a message that waits for its work tree goes back into the box; its conversation shows that it stops
    const talk = run.key ? this.issueSessionOf(run.key) : undefined;
    if (talk) {
      this.unwait(talk.id);
      this.changed('session', talk.id);
    }
    // shown at once: what runs ends in the next seconds
    if (run.key) this.knownIssue(run.key);
    this.changed('jira', '', 0);
    this.changed('queue');
    if (run.key) this.changed('issue', run.key, 0);
    return { ok: true };
  }


  /**
   * When the app opens: Jira, GitLab and the models' quick test run by themselves, one after the
   * other in the background (what is not set up is skipped); the sidebar marks follow the results.
   */
  async startupChecks(): Promise<void> {
    // settings.json has every setting, the new ones of this version too
    ensureSettingsFile();
    // updates do not wait for the settings: a new version may be what fixes them
    const update = this.watchUpdates();
    let cfg: KurultayConfig;
    try {
      cfg = this.userConfig();
    } catch {
      await update;
      return; // not set up yet
    }
    const run = async (method: string, params: Record<string, unknown> = {}) => {
      try {
        await this.call(method, params);
      } catch {
        /* the result (or the error) is shown on the Settings tab and in the sidebar */
      }
    };
    // side by side: a Jira or GitLab that answers slowly does not hold the models' test back
    const models = async () => {
      if (!cfg.endpoints.some((e) => !e.disabled)) return;
      // only the models that did not answer last time (red) or were never measured: a green one stays green – its
      // mark follows the work from now on (a model that stops answering turns red and the work moves on)
      const rows = this.checks().models?.rows ?? [];
      const only = modelsToRecheck(cfg, rows);
      // the ones that answered last time are green at once, as last measured
      for (const r of rows) if (r.reachable && !only.has(r.key) && !this.tested.has(r.key)) this.tested.set(r.key, 1);
      this.changed('status');
      if (!only.size) return;
      const test = () => this.testModels('quick', only);
      const r: ModelTestResult = await test().catch((e: unknown) => ({ at: new Date().toISOString(), rows: [], error: errorMessage(e) }));
      // right after the PC starts, the network (VPN, Wi-Fi) or the model server may not be ready
      // yet: when no model answered, once more a bit later. One silent model among others is that
      // model's trouble – its mark follows the work, and a second test would close the boxes again
      // a minute after the app opened.
      if (r.rows.some((x) => x.reachable) || /^stopped$/.test(r.error ?? '')) return;
      await sleep(this.opts.startupRetryMs ?? 60_000, this.startupCtl.signal).catch(() => undefined);
      if (!this.disposed && !this.startupCtl.signal.aborted) await test().catch(() => undefined);
    };
    await Promise.all([cfg.jira?.url ? run('test.jira') : undefined, serverOf(activeGit(cfg).kind, activeGit(cfg).cfg) ? run(`test.${activeGit(cfg).kind}`) : undefined, models(), update]);
  }

  /** ends the wait of the start-up checks when the app closes */
  private readonly startupCtl = new AbortController();

  /**
   * When the app opens: the queue goes on where it stopped when it closed. (The app does not look at Jira by itself:
   * the issues you queue or Run are worked on – `kurultay jira --watch` on the command line looks every few minutes.)
   */
  resumeWatch(): void {
    this.pumpQueue();
  }

  /**
   * Is Jira reachable: the last connection test, unless Jira answered (or failed) a read of the
   * issues since – a test from before a fix must not keep the mark red.
   */
  /**
   * Is the git server reachable: its last read (the Review list, also in the background) when that is
   * newer than the connection test, else the test – as for Jira.
   */
  private gitOk(test: { at: string; rows: Array<{ st: string }> } | undefined): boolean | undefined {
    const testAt = test ? Date.parse(test.at) || 0 : 0;
    const read = this.reviews.lastRead();
    if (read && read.at >= testAt) return read.ok;
    return test ? !test.rows.some((r) => r.st === 'fail') : undefined;
  }

  private jiraOk(test: { at: string; rows: Array<{ st: string }> } | undefined): boolean | undefined {
    const testAt = test ? Date.parse(test.at) || 0 : 0;
    const read = this.jiraFetchedAt && !this.jiraOld() ? { at: this.jiraFetchedAt, ok: !this.jiraError } : undefined;
    if (read && read.at >= testAt) return read.ok;
    return test ? !test.rows.some((r) => r.st === 'fail') : this.jiraReadOkAt ? true : undefined;
  }

  /** The local copy of an issue's repository (work tree, saved progress, the clone when no other issue uses it). */
  private issueCopy(key: string): { url: string; paths: ReturnType<typeof issueWorkPaths> } | undefined {
    const cfg = this.userConfig();
    const src = readChoice(key)?.source;
    // the work in the person's own folder: Kurultay has no copy of it
    if (src?.kind === 'local') return undefined;
    // (no place kept – the list was not read yet: the repository its merge request is in)
    const st = this.issueState().issues[key] as Parameters<typeof mrRefOf>[0] | undefined;
    const url = src?.repo ?? (st && mrRefOf(st)?.repo) ?? this.repoOf(key, cfg);
    return url ? { url, paths: issueWorkPaths(url, key, activeGit(cfg).cfg) } : undefined;
  }

  private async jiraClean(key: string) {
    if (!key) throw new Error('which issue?');
    if (this.mergeCleaning.has(key)) throw new Error(`${key}: its merge request was merged – its work tree is being removed already`);
    // Manual, with the person: Clean ends it first (not while its agent works – that is stopped in the conversation)
    const man = this.manualRuns.get(key);
    if (man?.manual && !this.running.has(man.manual.session)) {
      this.jiraStop(key);
      await man.done.catch(() => undefined);
      for (let i = 0; i < 100 && this.manualRuns.has(key); i++) await new Promise((r) => setTimeout(r, 50));
    }
    if (this.jira?.key === key || this.manualRuns.has(key)) throw new Error(this.manualRuns.has(key) ? `${key}: the agent is working – stop it in the conversation first` : `${key} is running – pause it first`);
    if (!this.jiraIssues.some((i) => i.key === key)) await this.jiraList(true);
    const copy = this.issueCopy(key);
    const src = readChoice(key)?.source;
    if (!copy && src?.kind !== 'local') throw new Error(`no repository is known for ${key}`);
    // its conversation goes first: its agent ends – on Windows a process that runs in the work tree keeps it
    // from being deleted (Clean after Stop left the tree, and Run could not start again)
    const r = await this.forgetting.hold(async () => {
      for (const x of [...this.sessions.values()].filter((y) => y.jira?.key === key && !this.running.has(y.id))) await this.dropSession(x);
      // a local repository's work tree for the issue: git lets it go, its folder goes; the branch stays in the repository
      return src?.kind === 'local' ? this.cleanLocalTree(src.dir, key) : cleanIssueWork(copy!.url, key, activeGit(this.userConfig()).cfg);
    });
    // its saved progress goes with it (a local folder's too – cleanIssueWork removes the server copy's)
    rmSync(progressFile(key), { force: true });
    // the issue starts again from the start (Run): its branch name and where it went, its merge request and the
    // comments already read are kept; its old work log goes
    const file = join(kurultayHome(), 'jira-state.json');
    const all = this.issueStateToChange();
    const prev = all.issues[key];
    this.begun.delete(key);
    if (!prev) saveBegun(key, undefined);
    else {
      delete all.begun?.[key];
      all.issues[key] = { hash: '', at: new Date().toISOString(), status: 'cleaned', ...pickDefined(prev, ['own', 'lastComment', 'branch', 'words', 'type', 'mr', 'target', 'merged']) } as IssueStateFile['issues'][string];
      writeJson(file, all);
    }
    // (a note Auto had not done yet: the start from the start has it – Manual's had their answer in the conversation)
    this.goalsOver(key, () => readChoice(key)?.mode !== 'manual');
    this.notesOver(key, prev, prev?.files);
    rmSync(join(jiraLogDir(), `${safe(key)}.json`), { force: true });
    const choice = readChoice(key);
    if (choice?.session) saveChoice(key, { ...choice, session: undefined });
    this.changed('issue', key);
    this.changed('jira', '');
    return r;
  }

  /** The work of an issue is over (Clean, its merge request merged): the files of its notes and those attached to it in Jira go, the notes say what they were. A note that waits for the next run keeps its own. */
  private notesOver(key: string, was: object | undefined, files: KeptFiles | undefined): void {
    const had = (was as { requests?: string[] } | undefined)?.requests ?? [];
    const notes = this.goals().filter((g) => g.key === key && g.state !== 'waiting' && filesIn(g.text).length);
    if (notes.length) this.editGoals((gs) => gs.forEach((g) => { if (notes.some((n) => n.id === g.id)) g.text = spelled(g.text); }));
    this.forgetFiles([...had, ...notes.map((g) => g.text)], attachmentsOf(files));
  }

  private async cleanLocalTree(dir: string, key: string): Promise<{ removed: string[]; failed: string[] }> {
    const tree = localWorkTree(dir, key, activeGit(this.userConfig()).cfg);
    if (!existsSync(tree)) {
      // (deleted by hand: the agents' folders for it are still there)
      await removeTree(join(kurultayHome(), 'agent-homes', projectSlug(tree))).catch(() => undefined);
      return { removed: [], failed: [] };
    }
    const repo = new GitRepo(dir);
    await repo.git(['worktree', 'remove', '--force', tree], { allowFail: true });
    try {
      if (existsSync(tree)) await removeTree(tree);
      await repo.git(['worktree', 'prune'], { allowFail: true });
      // the agents' own folders for it (agentHomeFor keeps them outside the work tree)
      await removeTree(join(kurultayHome(), 'agent-homes', projectSlug(tree)));
      return { removed: [tree], failed: [] };
    } catch (e) {
      return { removed: [], failed: [`${tree} (${errorMessage(e).split('\n')[0].slice(0, 160)})`] };
    }
  }

  private saveJiraLog(key: string, log: WorkLog): void {
    writeJson(join(jiraLogDir(), `${safe(key)}.json`), { log: log.snapshot(), todos: log.todos, todoOwner: log.todoOwner });
  }

  /** An issue as Jira has it: from the list read a moment ago, or one read of it kept a while (see `issueReads`) */
  private readIssue(cfg: KurultayConfig, key: string): Promise<JiraIssue> {
    const now = Date.now();
    const fresh = this.opts.issueReadMs ?? ISSUE_READ_MS;
    const listed = this.jiraIssues.find((i) => i.key === key);
    if (listed && now - this.jiraListedAt < fresh) return Promise.resolve(listed);
    const had = this.issueReads.get(key);
    if (had && (had.at === undefined || now - had.at < fresh)) return had.p;
    const settings = this.jiraSettings().all;
    const p = new JiraClient(cfg.jira!, this.opts.fetch).issue(key);
    // (kept from when it has come: one that takes longer than it is kept was old the moment it came)
    const mine: { at?: number; p: Promise<JiraIssue> } = { p };
    this.issueReads.set(key, mine);
    const listedAt = this.jiraListedAt;
    p.then((issue) => {
      mine.at = Date.now();
      if (this.jiraSettings().all !== settings || (this.issuesSeen.get(key)?.at ?? 0) > now) return;
      this.issuesSeen.set(key, { at: now, issue });
      this.issueFails.delete(key);
      if (this.issueReads.get(key)?.known) this.issueReads.set(key, mine);
      // the newest copy is the one everything shows (a list that came meanwhile has its own)
      if (this.jiraListedAt === listedAt) this.jiraIssues = this.jiraIssues.map((i) => (i.key === key ? issue : i));
    }, () => {
      // a read that failed is not kept: the next look asks again
      if (this.issueReads.get(key) === mine) this.issueReads.delete(key);
    });
    return p;
  }

  /** an issue as it was read last by itself, and when that read began */
  private readonly issuesSeen = new Map<string, { at: number; issue: JiraIssue }>();
  /** why the last read of an issue failed (none: it did not) */
  private readonly issueFails = new Map<string, { kind: string; text: string }>();

  /** The newest copy there is of an issue: the list's (a later read of the issue by itself is in it), or its own. */
  private issueKnown(key: string): JiraIssue | undefined {
    return this.jiraIssues.find((i) => i.key === key) ?? this.issuesSeen.get(key)?.issue;
  }

  /** The screens take the issue as it is known for a while (a work was stopped: they do not wait for a slow Jira to say so). */
  private knownIssue(key: string): void {
    const issue = this.issueKnown(key);
    if (issue) this.issueReads.set(key, { at: Date.now(), p: Promise.resolve(issue), known: true });
  }

  /**
   * An issue for its screen: as Jira has it now – or, while that takes long, as it is known (it is worked on: at once,
   * with its Stop), and what Jira says follows. A read that fails: why, beside what is known – but an issue that is not
   * in the list and that Jira does not give any more is not shown from memory. (`reading`: it is worked on, and nothing
   * is known of it yet but that.)
   */
  private async issueShown(cfg: KurultayConfig, key: string): Promise<{ issue: JiraIssue; error?: string; reading?: true }> {
    const works = this.jira?.key === key || this.manualRuns.has(key);
    const bare: JiraIssue | undefined = works ? { key, project: key.split('-')[0]!, summary: '(being worked on)', description: '', status: '', updated: '', url: `${cfg.jira!.url.replace(/\/+$/, '')}/browse/${key}` } : undefined;
    const known = this.issueKnown(key) ?? bare;
    const read: Promise<{ issue?: JiraIssue; error?: string }> = this.readIssue(cfg, key).then((issue) => ({ issue }), (e: unknown) => {
      // (the same failure as before keeps its words: a gateway writes a new time or number into each, and each would be
      // news – the screen asks again when it hears of news)
      const kind = e instanceof JiraError && e.status ? String(e.status) : errorMessage(e).replace(/\d+/g, '');
      const had = this.issueFails.get(key);
      const error = had?.kind === kind ? had.text : connectionText(errorMessage(e));
      this.issueFails.set(key, { kind, text: error });
      const gone = e instanceof JiraError && [401, 403, 404, 410].includes(e.status ?? 0);
      if (gone && !works && !this.jiraIssues.some((i) => i.key === key)) this.issuesSeen.delete(key);
      return { issue: this.issueKnown(key) ?? bare, error };
    });
    const fail = this.issueFails.get(key)?.text;
    const { issue, error } = known ? await orKnown(read, { issue: known, ...(fail ? { error: fail } : {}) }, works ? 0 : SCREEN_MS, () => this.changed('issue', key)) : await read;
    if (!issue) throw new Error(error);
    return { issue, ...(error ? { error } : issue === bare ? { reading: true as const } : {}) };
  }

  private readonly remotes = new Map<string, { at: number; url: string | undefined }>();
  /** the remote of a local repository; kept half a minute – an issue's screen asks at every step of its work, and each ask ran git */
  private remoteAt(dir: string): string | undefined {
    const had = this.remotes.get(dir);
    if (had && Date.now() - had.at < 30_000) return had.url;
    const url = remoteOf(dir);
    this.remotes.set(dir, { at: Date.now(), url });
    return url;
  }

  /**
   * A file attached to an issue, for the window: as the agent got it, or – not worked on yet – from Jira now. A picture
   * comes as it is (`data`, the window opens it), of a document the text Kurultay reads; nothing of it is kept.
   */
  private async jiraFile(key: string, id: string, text = false) {
    const cfg = this.userConfig();
    const own = attachmentOf(this.issueState().issues[key]?.files, id);
    const here = own ? this.fileView(own, { picture: true, text: true }) : undefined;
    if (here && !('gone' in here)) return here;
    if (!cfg.jira?.url) throw new Error('Jira is not configured');
    const f = (this.issueKnown(key) ?? (await this.readIssue(cfg, key))).files?.find((x) => x.id === id);
    if (!f) throw new Error('the file is not attached to the issue any more');
    const no = noText(f);
    if (no) throw new Error(`${f.name}: ${no}`);
    const at = `${cfg.jira.url} ${id}`;
    const data = await (this.fileReads.get(at) ?? this.fileReads.set(at, new JiraClient(cfg.jira, this.opts.fetch).file(f, FILE_LIMITS.fileBytes).finally(() => this.fileReads.delete(at))).get(at)!);
    // (`text`: a drawing the window cannot draw is still a text)
    if (!text && isPicture(data, f.name)) return { name: f.name, bytes: data.length, about: 'picture', data };
    const a = await addAttachment({ name: f.name, data });
    try {
      return { ...this.fileView(a.id, { picture: true, text: true }), id: f.id };
    } finally {
      removeAttachment(a.id);
    }
  }
  /** files of issues that are being read for the window: one that is asked for again meanwhile is the same reading */
  private readonly fileReads = new Map<string, Promise<Uint8Array>>();

  /** the branch of an issue's work, as its screen names it (also before there is one) */
  private workBranch(key: string, cfg: KurultayConfig): string {
    const st = this.issueRecord(key);
    const choice = readChoice(key);
    try {
      // (worked on with the person: the branch they chose, before the merge request says it)
      const own = choice?.mode === 'manual' && !/^https?:/i.test(st?.mr ?? '') ? (choice.stay ?? choice.named ?? (choice.on !== st?.localTarget && !sharedBranch(choice.on) ? choice.on : undefined)) : undefined;
      return own ?? st?.branch ?? `${branchName(key, activeGit(cfg).cfg.branchPrefix)}${cfg.jira?.describeBranch === true ? '-<words of the work>' : ''}`;
    } catch (e) {
      return errorMessage(e);
    }
  }

  /** An issue's screen. `own`: of its log only Kurultay's own steps – the agent's are in the conversation beside them. */
  private async jiraIssue(key: string, own = false) {
    const cfg = this.userConfig();
    if (!cfg.jira?.url) throw new Error('Jira is not configured');
    const { issue, error, reading } = await this.issueShown(cfg, key);
    const mention = cfg.jira.mention ?? '@kurultay';
    const file = this.issueState();
    const st = file.issues[key];
    const live = this.jira?.key === key ? this.jira.log : this.manualRuns.get(key)?.log;
    const saved = live ? undefined : readJson<{ log: WorkLogSnapshot; todos: WorkLog['todos']; todoOwner?: string }>(join(jiraLogDir(), `${safe(key)}.json`));
    const whole = live?.snapshot() ?? saved?.log;
    const log = whole && own ? { ...whole, stages: whole.stages.map((x) => (x.id === 'agent' || x.id === 'project' ? { ...x, lines: [] } : x)) } : whole;
    // where the work is done: as chosen in Run's window
    const choice = file.choices?.[key];
    const src = choice?.source;
    const repo = src?.kind === 'local' ? this.remoteAt(src.dir) : this.repoOf(key, cfg, src);
    const target = src?.kind === 'git' ? src.target || undefined : src?.kind === 'local' ? ((st as { localTarget?: string } | undefined)?.localTarget ?? branchOf(src.dir)) : undefined;
    // (closed without a merge request: what is kept in its place says where the work is)
    const opened = /^https?:/i.test(st?.mr ?? '');
    // (one that is open goes where the server has it: `target` is of the last run, which may have started from another branch)
    const open = this.openMr(key);
    const goes = open ? this.reviews.openAt(st!.mr!, () => this.changed('jira'))?.targetBranch ?? (st as IssueRecord).mrInto : (opened ? (st as IssueRecord).target : undefined) ?? choice?.into ?? target;
    const branch = this.workBranch(key, cfg);
    // (no merge request is known for it, but its branch has one that is open – opened by somebody, or before Clean: the
    // work updates it, whatever branch it goes into)
    const theirs = !st?.mr && goes !== branch && repo && !this.foreign(repo, true) ? this.openRequestOf('', repo, branch, goes, {}, () => this.changed('jira')) : undefined;
    const modelsList = cfg.endpoints.filter((e) => !e.disabled && !e.rolesOnly).flatMap((e) => e.models ?? []);
    return {
      issue: { key: issue.key, summary: issue.summary, description: issue.description, status: issue.status, url: issue.url },
      // the files attached to it; `kept`: here already, the agent gets it – `why`: it does not
      files: (issue.files ?? []).map((f) => {
        const kept = attachmentOf(st?.files, f.id);
        // (the command line keeps none: what it read is gone)
        const here = kept ? getAttachment(kept) : undefined;
        const no = st?.files?.[f.id];
        const why = kept ? undefined : no?.startsWith('!') ? no.slice(1) : noText(f);
        return { id: f.id, name: f.name, size: f.size, at: f.created, ...(f.type ? { type: f.type } : {}), ...(f.author ? { by: f.author } : {}), ...(why ? { why } : looksLikePicture(f) && (!here || here.kind === 'image') ? { picture: true } : {}) };
      }),
      // (Jira did not give it now: what it said before is shown)
      ...(error ? { error } : {}),
      ...(reading ? { reading } : {}),
      // the model chosen for it ('': none), and the one of the settings, which it runs on then
      model: readModel(key) ?? '',
      settingsModel: this.jiraModelChoice() ?? '',
      row: { ...this.row(issue, st, mention, cfg, choice, this.goals(), file.begun?.[key]), queued: this.queuedAt().get(key) },
      log,
      todos: live?.todos ?? saved?.todos ?? [],
      todoOwner: live ? live.todoOwner : saved?.todoOwner,
      running: !!live,
      // how it was handed over: auto or manual, where; manual: whether it is worked on with the person now
      mode: choice?.mode,
      source: src,
      // the conversation of the work (Auto and Manual): shown as a project session is
      session: this.issueSessionOf(key)?.id,
      manual: !!this.manualRuns.get(key)?.manual,
      // its merge request is open already
      hasMr: open,
      // the agent works in the conversation now
      busy: (() => {
        const m = this.manualRuns.get(key)?.manual;
        return !!m && this.running.has(m.session);
      })(),
      // the repository's local copy for this issue (Clean deletes it); none for the work in the person's own folder
      // where the work is, to open in an IDE or a file manager: its work tree, or the person's folder (In project)
      folder: (() => {
        const path = src?.kind === 'local' ? (src.inPlace ? src.dir : localWorkTree(src.dir, key, activeGit(cfg).cfg)) : repo ? issueWorkPaths(repo, key, activeGit(cfg).cfg)?.tree : undefined;
        return path && existsSync(path) ? { path, kind: src?.kind === 'local' && src.inPlace ? 'project' : 'tree' } : undefined;
      })(),
      // In project: the branch of the issue – not the one the folder happens to be on
      workBranch: src?.kind === 'local' && src.inPlace ? ((await this.issueBranch(key, src.dir)) ?? branchOf(src.dir)) : undefined,
      local: (() => {
        if (src?.kind === 'local' && src.inPlace) return undefined;
        if (src?.kind === 'local') {
          const tree = localWorkTree(src.dir, key, activeGit(cfg).cfg);
          return existsSync(tree) ? { tree, shared: true, own: true } : undefined;
        }
        const p = repo ? issueWorkPaths(repo, key, activeGit(cfg).cfg) : undefined;
        if (!p) return undefined;
        const project = projectFolder(repo!, undefined, activeGit(cfg).cfg);
        const has = (f: string) => (existsSync(f) ? f : undefined);
        // the clone and the project folder go only when no other issue has a work tree in the clone
        const others = existsSync(p.trees) ? readdirSync(p.trees).filter((f) => f !== safe(key)).length : 0;
        const out = { tree: has(p.tree), clone: has(p.clone), project: has(project), shared: others > 0 };
        return out.tree || out.clone || out.project ? out : undefined;
      })(),
      details: [
        { k: 'Branch', v: goes === branch ? `${branch} – the commits go straight to it` : open && !goes ? branch : `${branch} → ${theirs?.into ?? goes ?? 'default branch'}` },
        { k: 'Project', v: src?.kind === 'local' ? `${basename(src.dir)} (${src.inPlace ? 'your folder itself – In project' : 'your repository – a work tree of its own'})` : repo ? (repoName(repo) ?? repo) : 'chosen when you press Run' },
        { k: 'Project folder', v: src?.kind === 'local' ? src.dir : repo ? projectFolder(repo, undefined, activeGit(cfg).cfg) : '–' },
        { k: 'Models', v: modelsList.length ? `${modelsList[0]}${modelsList.length > 1 ? ` (backup ${modelsList.slice(1).join(', ')})` : ''}` : 'every model of the server' },
        // the merge request by its number (its address opens from Open merge request)
        { k: 'Merge req.', v: st?.mr ? (/\/merge_requests\/(\d+)|\/pullrequest\/(\d+)/.exec(st.mr)?.slice(1).find(Boolean) ? `!${/\/merge_requests\/(\d+)|\/pullrequest\/(\d+)/.exec(st.mr)!.slice(1).find(Boolean)}` : st.mr) : theirs ? `${theirs.label} is open – updated after build & tests` : 'after build & tests' },
        ...(st?.unsaid ? [{ k: 'Comment', v: `not on the issue: ${connectionText(st.unsaid)}` }] : []),
      ],
    };
  }

  // ---------- skills ----------

  private skillProject(name: string): SkillProject | undefined {
    return skillProjects(loadState().recent.filter((r) => existsSync(r.path)).map((r) => r.path)).find((p) => p.path === name || p.name === name);
  }

  private skills(scope: 'global' | 'project', project: string) {
    const projects = skillProjects(loadState().recent.filter((r) => existsSync(r.path)).map((r) => r.path));
    const p = scope === 'project' ? (projects.find((x) => x.path === project || x.name === project) ?? projects[0]) : undefined;
    return { scope, projects, project: p, dir: scope === 'global' ? globalSkillsDir() : p?.skillsDir, skills: listSkills(scope, p) };
  }

  /**
   * Every skill in one list – the global ones and those of every project – each with where it
   * applies (`target`: 'global' or the project's path), and the places a skill can apply to.
   */
  private allSkills() {
    const projects = skillProjects(loadState().recent.filter((r) => existsSync(r.path)).map((r) => r.path));
    const targets = [{ id: 'global', name: 'Every project', kind: 'global' as const }, ...projects.map((p) => ({ id: p.path, name: p.name, kind: p.kind }))];
    const skills = [
      ...listSkills('global').map((k) => ({ ...k, target: 'global', targetName: 'every project' })),
      ...projects.flatMap((p) => listSkills('project', p).map((k) => ({ ...k, target: p.path, targetName: p.name }))),
    ];
    return { targets, skills };
  }

  /**
   * Where an issue's skills are: the project its work is done in – `source` (what Run's window shows now), else the
   * place chosen for it, else the repository of the settings – and a folder to read the repository's own from.
   */
  private issueSkillsPlace(key: string, source?: Record<string, unknown>): { root: string; state: string; name: string } | undefined {
    const src = source ?? (readChoice(key)?.source as Record<string, unknown> | undefined);
    if (src?.kind === 'local') return typeof src.dir === 'string' && src.dir ? { root: resolve(src.dir), state: stateDirFor(resolve(src.dir)), name: basename(resolve(src.dir)) } : undefined;
    const cfg = this.userConfig();
    const repo = src?.kind === 'git' ? (typeof src.repo === 'string' ? src.repo.trim() : '') : this.repoOf(key, cfg, undefined);
    if (!repo) return undefined;
    const state = projectFolder(repo, undefined, activeGit(cfg).cfg);
    return { root: issueWorkPaths(repo, key, activeGit(cfg).cfg).clone, state, name: basename(state) };
  }

  /** The skills a note of an issue can name (+ beside the note): the ones its agent has – its project's and every project's. */
  private issueSkills(key: string, source?: Record<string, unknown>) {
    const at = this.issueSkillsPlace(key, source);
    // no place known yet: the skills of every project
    const root = at?.root ?? kurultayHome();
    // (as the + of a session: not the ones of the user's own folders, ~/.claude/skills …)
    const list = usableSkills(root, at?.state ?? kurultayHome(), { ...this.guidanceOptions(root), includeUser: false });
    return { skills: list.map((k) => ({ name: k.name, tag: k.tag, description: k.description, ...(at && k.scope === 'project' ? { target: at.state, targetName: at.name } : { target: 'global', targetName: 'every project' }) })) };
  }

  private dirOf(scope: string, project: string): string {
    if (scope === 'global') return globalSkillsDir();
    const p = this.skillProject(project);
    if (!p) throw new Error(project ? `no such project: ${project}` : 'which project?');
    return p.skillsDir;
  }

  private saveSkill(p: Record<string, unknown>) {
    // `target` (global or a project's path) is where it applies; `previousTarget` where it was
    // (a name of the window is text: anything else is no name)
    const text = (v: unknown) => (typeof v === 'string' ? v : '');
    const where = (t: unknown) => (t === 'global' ? this.dirOf('global', '') : this.dirOf('project', text(t)));
    const dir = p.target !== undefined ? where(p.target) : this.dirOf(text(p.scope), text(p.project));
    const previousDir = p.previousTarget !== undefined && p.previousTarget !== '' ? where(p.previousTarget) : undefined;
    const tag = typeof p.tag === 'string' && (SKILL_TAGS as readonly string[]).includes(p.tag) ? (p.tag as SkillTag) : undefined;
    const file = saveSkill({ dir, name: text(p.name), body: text(p.body), enabled: p.enabled !== false, always: p.always === true, keywords: Array.isArray(p.keywords) ? p.keywords.map(String) : [], tag, previous: typeof p.previous === 'string' && p.previous ? p.previous : undefined, previousDir });
    this.changed('skills');
    return { path: file };
  }

  private deleteSkill(scope: string, project: string, name: string) {
    // scope 'global', or a project's path (scope 'project' with project, or the path as scope)
    deleteSkill(scope === 'global' || scope === 'project' ? this.dirOf(scope, project) : this.dirOf('project', scope), name);
    this.changed('skills');
    return { ok: true };
  }

  private importSkills(scope: string, project: string, folder: string) {
    const names = importSkills(folder, this.dirOf(scope, project));
    this.changed('skills');
    return { imported: names };
  }
}

function readDiff(file: string): string {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** "team/gui-client" for a repository address. */
/**
 * A repository as the app names it: its group and name on a server (team/app), the folder's name for a local one or a
 * file: URL (app) – not the address ("///tmp/x/app" was shown). The whole address is in the tooltips.
 */
export function repoName(url: string | undefined): string | undefined {
  if (!url) return undefined;
  if (/^file:/i.test(url) || /^(?:[a-z]:)?[\\/]/i.test(url)) return (url.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '').replace(/\.git$/i, '') || url;
  try {
    return projectOf(url).path.replace(/^\/+/, '').replace(/\.git$/i, '') || url;
  } catch {
    return url;
  }
}

/** The access the connection test uses: the server's address (its url, else the server of its repo) and the token – no repository. */
export function addressOnly(gitlab: GitLabConfig | undefined, kind: GitKind = 'gitlab'): GitLabConfig {
  const rest: GitLabConfig = { ...(gitlab ?? {}) };
  const url = serverOf(kind, rest);
  delete rest.repo;
  delete rest.targetBranch;
  return url ? { ...rest, url } : rest;
}

/** a file of a change the window asks for */
function oneFile(v: unknown): OneFile {
  const f = (v ?? {}) as Record<string, unknown>;
  return { path: String(f.path ?? ''), ...(typeof f.from === 'string' ? { from: f.from } : {}), ...(f.fresh === true ? { fresh: true } : {}) };
}

/** the ui preferences of a settings.save: only what was given, each checked */
function uiPrefs(v: unknown): UiPrefs | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const u = v as Record<string, unknown>;
  const out: UiPrefs = {};
  if (u.sendKey === 'enter' || u.sendKey === 'ctrl-enter') out.sendKey = u.sendKey;
  if (typeof u.modelInfo === 'boolean') out.modelInfo = u.modelInfo;
  if (typeof u.diffText === 'number') out.diffText = u.diffText;
  // (null: the usual size again)
  if (typeof u.diffBox === 'object') out.diffBox = u.diffBox as UiPrefs['diffBox'];
  return Object.keys(out).length ? out : undefined;
}

/** a short hash of a text: whether what an agent was told has changed */
function textHash(text: string): string {
  return createHash('sha1').update(text).digest('hex').slice(0, 12);
}

/** Run and Queue ask where an issue is worked on: nothing else says it */
const noPlace = (key: string) => `choose where the work on ${key} is done: a project on this computer (Local), or a repository and its branch (Git)`;

/** a call's name of a thing it needs (an issue, a project, a session): not empty – which one is asked */
function named(v: string, what: string): string {
  if (!v.trim()) throw new Error(`which ${what}?`);
  return v;
}

/** is this model (router key) still one of the configuration's? */
function setUp(cfg: KurultayConfig, key: string): boolean {
  const at = key.lastIndexOf('@');
  const e = cfg.endpoints.find((x) => !x.disabled && x.name === key.slice(at + 1));
  return !!e && (!e.models?.length || e.models.includes(key.slice(0, at)));
}

/**
 * The models the app tests when it opens: the ones that did not answer at the last test (red) and the ones never
 * measured – or never shown a picture, found to see none without a word why (by the versions before that; Auto would
 * give one to a model that does not see), or taken for one that sees because its server took a picture in the work, which
 * is no proof – the others keep their result. An endpoint without a list of models (every
 * model its server reports) is tested whole ("*@name") when one of its models is to be tested or none was measured yet.
 */
export function modelsToRecheck(cfg: KurultayConfig, rows: ReadonlyArray<{ key: string; reachable?: boolean; images?: boolean; blind?: Blindness; sightAt?: string; sightOpen?: boolean }>): Set<string> {
  const out = new Set<string>();
  const told = (key: string): boolean => (cfg.models[key] ?? cfg.models[key.slice(0, key.lastIndexOf('@'))])?.images !== undefined;
  const open = (r: (typeof rows)[number]): boolean => !r.reachable || (!told(r.key) && (r.images === undefined ? !r.sightOpen : r.images ? !!r.sightAt : !r.blind));
  for (const e of cfg.endpoints.filter((x) => !x.disabled)) {
    const mine = rows.filter((r) => r.key.endsWith(`@${e.name}`));
    if (!e.models?.length) {
      if (!mine.length || mine.some(open)) out.add(`*@${e.name}`);
      continue;
    }
    for (const m of e.models) {
      const row = mine.find((r) => r.key === `${m}@${e.name}`);
      if (!row || open(row)) out.add(`${m}@${e.name}`);
    }
  }
  return out;
}
