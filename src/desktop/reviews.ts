import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fixFor, sameLine, type ReviewComment } from '../review/comment.js';
import type { App } from '../app.js';
import { activeGit, kurultayHome, type GitKind, type GitLabConfig, type KurultayConfig, stateDirFor } from '../config.js';
import { addressOf, cloneFolder, GitError, GitRepo } from '../integrations/gitlab.js';
import { GitLabError, type DiffRefs, type MergeRequestInfo, type MrDiscussion, type MrFileDiff, type MrNote, type MrUser } from '../integrations/gitlab-mr.js';
import { hostName, mrApi, repoPathOf, serverOf, type MrApi } from '../integrations/git-host.js';
import { saysDone } from '../integrations/jira-worker.js';
import { anchor, carried, changedRanges, excerpt, hunkExcerpt, ownHunks, parseDiff, type FileDiff, type HunkLine } from '../review/diff.js';
import { detectLanguages, type ChangeLanguage } from '../review/language.js';
import { applicable, chooseSkills, reviewSkills, skillsSection } from '../review/skills.js';
import { SkillRegistry } from '../skills/skills.js';
import { abortable, abortLater, connectionText, errorMessage, KeyedQueue, orKnown, SCREEN_MS, sleep } from '../util/async.js';
import { plural } from '../util/text.js';
import { EventBus, type KEvent } from '../util/events.js';
import type { AgentId } from '../agents/specs.js';
import { reviewLanguage, writeIn, type ReviewLanguage, type ReviewRunner, type ReviewRunRequest } from './review-agent.js';
import { copyAnew, firstCopy } from './first-copy.js';
import { saidThere, type Said } from './review-flow.js';
import type { ReviewNow } from './review-now.js';
import { fileText, goWith, judge, refit, repeated, rulesBudget, sameComment, textBefore, together, withCode, withoutCode, type Gone, type LeftOut } from './review-shared.js';
import { sameRepo } from './same-repo.js';
import { removeSoon } from '../util/remove.js';
import { replaceFile } from '../util/replace-file.js';

/**
 * Merge request reviews of the desktop app: the open merge requests of the GitLab server, what
 * was said on each, and a review by the models – a reviewer agent that reads the change in a
 * work tree of the merge request's branch (it sees the whole project, not only the diff), picks
 * the review skills of the change's languages and standards, and gives its findings line by
 * line. A review started by hand is a draft the user edits and publishes; one from the queue is
 * published as soon as it is done.
 */

export type Severity = ReviewComment['severity'];

/** what was sent to the git server, and is not known to be there */
interface Sent {
  /** word for word */
  body: string;
  /** on the merge request, not on a line */
  general?: true;
  /** what it was made of (it can be changed before it is known that it got there) */
  was: Partial<Pick<Finding, 'severity' | 'body' | 'suggestion'>>;
  /** the discussions with the same words that were there before (none: not known) */
  had?: string[];
  /** when, as long as the server may still be writing it: nobody waited for its answer */
  at?: number;
}

export interface Finding {
  id: string;
  path: string;
  oldPath: string;
  /** line of the new file the comment stands on */
  line: number;
  /** the old file's line beside it (a line the change did not touch) */
  oldLine?: number;
  /** the line the reviewer named, when the comment was moved to the nearest line of the change */
  asked?: number;
  severity: Severity;
  body: string;
  suggestion?: string;
  /** the suggestion is as the person wrote it */
  suggestionEdited?: true;
  /** a second look could not tell whether it is a problem: published as a question */
  unsure?: true;
  /** the lines of the change around it */
  code: Array<{ line: number; kind: 'add' | 'context'; text: string }>;
  state: 'draft' | 'published' | 'failed';
  /** published as a comment on the merge request, not on its line (the server refused the line) */
  general?: boolean;
  /** sent, and the server did not answer: it may be there – looked at before it is sent again */
  sending?: Sent;
  error?: string;
}

export interface ReviewState {
  id: string;
  projectId: number | string;
  iid: number;
  project: string;
  title: string;
  webUrl: string;
  status: 'running' | 'draft' | 'published' | 'failed' | 'stopped';
  /** by hand: a draft to publish; from the queue: published when done */
  mode: 'manual' | 'queue';
  startedAt: string;
  endedAt?: string;
  /** the head commit that was reviewed */
  sha: string;
  refs?: DiffRefs;
  /** the head commit of the review before this one (this one looked at what changed since) */
  since?: string;
  /** … and when what changed since could not be known, as that commit is gone: all of it was looked at */
  sinceGone?: string;
  phase?: string;
  /** what the reviewer did last (while it runs) */
  activity?: string[];
  /** what it waits for now (while it runs) */
  now?: ReviewNow;
  model?: string;
  /** the agent that reviewed (its name and version) */
  agent?: string;
  /** the agent chosen for this one review (none: the one of Settings › Agents) */
  use?: AgentId;
  /** the model chosen for this review (a model name); none: the best one */
  useModel?: string;
  /** the model the person went on with when the first did not answer: the next review of it starts with it */
  movedTo?: string;
  steps?: number;
  languages: ChangeLanguage[];
  skills: Array<{ name: string; builtin: boolean; source: string }>;
  skippedSkills?: string[];
  files: number;
  added: number;
  removed: number;
  findings: Finding[];
  summary?: string;
  /** what was not looked at, and why */
  gaps?: string[];
  /** what the second look took out, and why: for the person, never published */
  leftOut?: LeftOut[];
  /** pictures of the person's notes that the model did not get, and why (stays on this computer) */
  unseen?: string;
  summaryPublished?: boolean;
  /** the closing note: sent, no answer yet (see Finding.sending) */
  closing?: { sending?: Sent };
  /** comments the person took out after they were sent, with no answer yet: looked for as well */
  takenOut?: Finding[];
  /**
   * What the person changed or took out here after it had got to the merge request: to be put right there by hand, with
   * their own words (none: it was taken out). Kept until they say it is done.
   */
  byHand?: Array<{ at: string; text?: string }>;
  error?: string;
  /**
   * The review this one takes the place of: it comes back when this one ends with nothing, or is thrown away. Once this
   * one is done, only the last published one is kept here – what was reviewed last is known by it – and with this one
   * published, none.
   */
  before?: ReviewState;
  /** a newer review ended with nothing, and this one is shown again: what became of that one */
  newer?: string;
}

/** `reviewing`: Kurultay reviews it now (one that waits in the queue is not) */
export type MrGroup = 'reviewing' | 'draft' | 'unreviewed' | 'changed' | 'reviewed';

export interface ReviewsDeps {
  config(): KurultayConfig;
  openProject(root: string, bus: EventBus): Promise<App>;
  /** the review itself: a bundled agent reads the work tree and gives its findings */
  review: ReviewRunner;
  /** `live`: only what it waits for at the moment is another thing – no list shows that */
  changed(topic: string, id?: string, delay?: number, live?: boolean): void;
  track(owner: string, label: string): (e: KEvent) => void;
  endUsage(owner: string): void;
  /** throws while the models are tested */
  notTesting(what: string): void;
  /** folders of the projects open in the app (the first copy of the same repository is made from there, its analysis is used) */
  projects(): string[];
  /** a review ended (the queue goes on) */
  onEnd(id: string, state: ReviewState): void;
  /** the merge requests whose notes have files */
  filesOn?(): string[];
  /** the server says of one of them that it is merged or closed */
  onClosed?(id: string): void;
  /** the work tree of a review was taken away */
  onTreeGone?(dir: string): Promise<void>;
  doFetch?: typeof fetch;
  /** how long a list of merge requests is good for (default 60 s) */
  listTtlMs?: number;
  /** how long a server may still write a comment after a stop (default LATE_MS) */
  lateMs?: number;
  /** takes a work tree away (tests hold it to see that nothing waits for it) */
  removeTree?: (dir: string) => Promise<void>;
}

/** a comment that is being sent when Stop is pressed may still take this long to get there */
const SENT_MS = 5000;
/** a server whose answer nobody waited for may still write the comment for this long */
const LATE_MS = 20_000;
/** what the server said of one merge request is good for this long */
const SIDE_MS = 30_000;
/** a server that did not say what was reviewed is not asked for that again before this */
const ASK_AGAIN_MS = 5 * 60_000;
/** … and of so many the comments are read with every list, where the server gives no number of them */
const NEWEST = 80;

/** the same person: by the id where both answers have one (Azure DevOps names a user with the domain or without), else by the name */
const isUser = (me: MrUser, u: Pick<MrUser, 'username' | 'id'>): boolean => (me.id && u.id ? me.id === u.id : !!me.username && me.username.toLowerCase() === u.username.toLowerCase());
/** a server that does not name the head Kurultay pushed to a merge request after this long will not any more */
const PUSHED_MS = 10 * 60_000;
/** why the work ends when the app does */
const CLOSED = 'Kurultay was closed';
const CLOSED_WHILE = 'Kurultay was closed while the review ran';

/** the same in every language: established terms are not translated */
const SEVERITY_WORDS: Record<Severity, string> = { blocker: 'Blocker', major: 'Major', minor: 'Minor', nit: 'Nit' };
const WORDS: Record<string, { title: string; none: string; comments: (n: number) => string; commit: string; languages: string; skills: string; since: string; notOnLine: string; question: string; questions: (n: number) => string; gaps: string }> = {
  turkish: {
    title: 'Kurultay review',
    none: 'Satır yorumu yok.',
    comments: (n) => `${n} satır yorumu`,
    commit: 'Review edilen commit',
    languages: 'Diller',
    skills: 'Kurallar',
    since: 'Önceki review\'dan sonra değişenlere bakıldı',
    notOnLine: 'satıra eklenemedi',
    question: 'Soru',
    questions: (n) => `${n} soru (emin olunamayanlar)`,
    gaps: 'Review edilemeyenler',
  },
  english: {
    title: 'Kurultay review',
    none: 'No line comments.',
    comments: (n) => `${n} line comment${n === 1 ? '' : 's'}`,
    commit: 'Reviewed commit',
    languages: 'Languages',
    skills: 'Rules',
    since: 'Looked at what changed since the review before',
    notOnLine: 'could not be put on the line',
    question: 'Question',
    questions: (n) => `${n} question${n === 1 ? '' : 's'} (not certain)`,
    gaps: 'Not reviewed',
  },
};
/** the mark at the end of every comment Kurultay writes: how its comments are told from people's */
export const REVIEW_MARK = '— Kurultay';

/** it failed, or was stopped, before it found anything: nothing of it is there to keep or to publish (a summary the person wrote is) */
const isEmpty = (st: ReviewState): boolean => (st.status === 'failed' || (st.status === 'stopped' && !st.summary?.trim())) && !st.findings.length;
/** the last review that is on the merge request: this one, or one before it whose place it did not take yet */
const lastPublished = (st: ReviewState | undefined): ReviewState | undefined => (!st || st.status === 'published' ? st : lastPublished(st.before));
/** the drafts behind each other with this published review as the last one */
const behind = (st: ReviewState, last: ReviewState): ReviewState => ({ ...st, before: st.before && st.before.status !== 'published' ? behind(st.before, last) : last });
/** An older review is the current one again: what is to be put right on the merge request, and what may still get there, is known by the newer one. */
const comeBack = (old: ReviewState, from: ReviewState, newer?: string): ReviewState => {
  const { byHand: _b, takenOut: _t, newer: _n, ...st } = old;
  return { ...st, ...(from.byHand ? { byHand: from.byHand } : {}), ...(from.takenOut ? { takenOut: from.takenOut } : {}), ...(from.movedTo ? { movedTo: from.movedTo } : {}), ...(newer ? { newer } : {}) };
};
/**
 * What a review that ended leaves: itself – or, when it ended with nothing, the draft it was to take the place of, with
 * what the person had written in it. (A published one is not shown in its place: there is nothing in it to go on with.)
 */
const left = (st: ReviewState): ReviewState => {
  const old = st.before;
  if (!isEmpty(st) || !old || old.status === 'published') return st;
  return comeBack(old, st, st.error === CLOSED_WHILE ? 'Kurultay was closed while a new review ran' : st.status === 'stopped' ? 'The new review was stopped before it found anything' : `The new review failed: ${st.error ?? 'it gave no reason'}`);
};

/** what is not published yet offers only fixes that fit their lines (one the person wrote is theirs) */
const refitted = (st: ReviewState): ReviewState => {
  for (const f of st.findings) if (f.state !== 'published' && !f.suggestionEdited) refit(f, f.code?.find((l) => l.line === f.line)?.text);
  if (st.before) refitted(st.before);
  return st;
};

/** is this what was sent? (a server may change the spaces and the line ends of a text) */
const says = (d: MrDiscussion, body: string) => d.notes.some((n) => n.body.replace(/\s+/g, ' ').trim() === body.replace(/\s+/g, ' ').trim());
const langKey = (language: string): string => (/^t(ü|u)rk/i.test(language.trim()) ? 'turkish' : 'english');
const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, '_');

function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}
function writeJson(file: string, v: unknown): void {
  mkdirSync(join(file, '..'), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(v, null, 1));
  replaceFile(tmp, file);
}

export function reviewsDir(): string {
  return join(kurultayHome(), 'reviews');
}

/** the commit Kurultay reviewed last (its first ten characters), as the closing notes on the server say it */
function reviewedLast(notes: MrNote[]): string | undefined {
  const closing = notes.filter((n) => n.body.startsWith('## ') && n.body.includes(REVIEW_MARK)).sort((a, b) => b.id - a.id);
  for (const n of closing) for (const { commit } of Object.values(WORDS)) {
    const sha = n.body.split('\n').findLast((l) => l.startsWith(`${commit}: `))?.slice(commit.length + 2).match(/^[0-9a-f]{7,40}/)?.[0];
    if (sha) return sha;
  }
  return undefined;
}

/**
 * Somebody resolved it, or Kurultay answered that it was done: it says nothing of the code as it is now. (Azure DevOps
 * has a comment on no line closed from its beginning, and one that was refused, too: that is an answer.)
 */
const settled = (d: MrDiscussion): boolean => (d.resolved && !!d.path && !d.refused) || saysDone(d.notes.at(-1));

/** A finding as the comment that goes to the server: severity, text, the suggestion as the server's own block (one click applies it), the mark. */
export function commentBody(f: Pick<Finding, 'severity' | 'body' | 'suggestion' | 'unsure'>, language: string, where?: string, kind: GitKind = 'gitlab'): string {
  const sev = SEVERITY_WORDS[f.severity];
  const fence = f.suggestion?.includes('```') ? '~~~' : '```';
  // the server's own suggestion block (one click applies it): GitLab names the lines it replaces, Azure DevOps takes the commented line
  const block = kind === 'azure' ? 'suggestion' : 'suggestion:-0+0';
  const sug = f.suggestion ? (where ? `\n\n${fence}\n${f.suggestion}\n${fence}` : `\n\n${fence}${block}\n${f.suggestion}\n${fence}`) : '';
  // not certain: asked, not claimed – and nothing to apply with one click
  if (f.unsure) return `${where ? `\`${where}\` – ` : ''}**${WORDS[langKey(language)]!.question}:** ${f.body.trim()}\n\n<sub>${REVIEW_MARK}</sub>`;
  return `${where ? `\`${where}\` – ` : ''}**${sev}:** ${f.body.trim()}${sug}\n\n<sub>${REVIEW_MARK}</sub>`;
}

/** … and what it says, without what commentBody puts around it */
const plainBody = (note: string): string => (!note.includes(REVIEW_MARK) ? note : note.replace(/^(?:`[^`\n]+` – )?\*\*[^*\n]+:\*\* /, '').replace(/\s*<sub>[^<]*<\/sub>\s*$/, '').replace(/\n\n(```|~~~)suggestion[^\n]*\n[^]*\n\1$/, '')).trim();

/** What came of a comment: what was answered last (the last two: a "Thanks!" says nothing), and of one of Kurultay whether it asked there, or was answered – nothing was changed for that. */
function talkOf(d: MrDiscussion): Pick<Said, 'asked' | 'answer'> {
  const [first, ...answers] = d.notes;
  if (!first) return {};
  const answer = [...answers.slice(-2).map((n) => n.body.replace(/\s*<sub>[^<]*<\/sub>\s*$/, '').trim()), d.refused].filter(Boolean).join(' – ');
  const asks = Object.values(WORDS).some((w) => first.body.replace(/^`[^`\n]+` – /, '').startsWith(`**${w.question}:**`));
  return { ...(first.body.includes(REVIEW_MARK) && (asks || answer) && !answers.some(saysDone) ? { asked: true } : {}), ...(answer ? { answer } : {}) };
}

/** The note that closes a review on the merge request. */
export function summaryBody(st: Pick<ReviewState, 'summary' | 'findings' | 'languages' | 'skills' | 'sha' | 'since' | 'model' | 'gaps'>, language: string): string {
  const k = langKey(language);
  const w = WORDS[k]!;
  const sev = SEVERITY_WORDS;
  const placed = st.findings.filter((f) => f.state !== 'failed' && !f.unsure);
  const asked = st.findings.filter((f) => f.state !== 'failed' && f.unsure).length;
  const counts = (['blocker', 'major', 'minor', 'nit'] as Severity[]).map((s) => [s, placed.filter((f) => f.severity === s).length] as const).filter(([, n]) => n);
  // the closing word when there is one (none: no paragraph – "No line comments." was said above one comment)
  const said = (st.summary ?? '').trim();
  const lines = [`## ${w.title}`, '', ...(said ? [said, ''] : [])];
  lines.push(placed.length ? `**${w.comments(placed.length)}:** ${counts.map(([s, n]) => `${n} ${sev[s].toLowerCase()}`).join(', ')}` : `**${w.none}**`);
  if (asked) lines.push(`**${w.questions(asked)}**`);
  if (st.languages.length) lines.push(`${w.languages}: ${st.languages.map((l) => `${l.label}${l.version ? ` ${l.version}` : ''}`).join(', ')}`);
  if (st.skills.length) lines.push(`${w.skills}: ${st.skills.map((s) => s.name).join(', ')}`);
  if (st.gaps?.length) lines.push('', `${w.gaps}:`, ...st.gaps.slice(0, 30).map((g) => `- ${g}`), ...(st.gaps.length > 30 ? [`- … (+${st.gaps.length - 30})`] : []), '');
  lines.push(`${w.commit}: ${st.sha.slice(0, 10)}${st.since ? ` (${w.since}: ${st.since.slice(0, 10)})` : ''}`);
  lines.push('', `<sub>${REVIEW_MARK}${st.model ? ` · ${st.model.split('@')[0]}` : ''}</sub>`);
  return lines.join('\n');
}

const REVIEW_ROLE = (language: ReviewLanguage) => `You review a merge request; you do not change it. You cannot change files, and you do not build or run the project here: you read.

How to work:
1. Read the whole change below.
2. Read the changed methods whole, not only their changed lines. They are given with the change, with the outline of their class and the places that use them; what else you need to know, open – only the lines that answer your question. A diff alone hides most real problems – the caller that passes something the new code does not expect, the second place that needed the same change.
3. Give each real problem as soon as you are sure of it. Line numbers are the numbers in front of the diff's lines (the new file).

Rules:
- Comment only on what this merge request changes, and only on what you have checked in the code. If you are not sure, read on until you are – or leave it out. A wrong comment costs the author more than a missed nit.
- Removed lines count too: a check, a call or a case that is gone and was needed.
- No comments on formatting or on taste, none that only describe the code, no praise.
- Do not repeat what was already said on the merge request (listed below, when there is any).
- A change with nothing wrong gets no line comments; say so in the closing word.
- ${writeIn(language)}`;

/** A merge request's id as the app gives it – `${project}!${iid}`: GitLab's project number, or an Azure DevOps repository's id (a GUID) – or an error. */
export function parseReviewId(id: string): { projectId: number | string; iid: number } {
  const m = /^(\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})!(\d+)$/i.exec(id);
  if (!m) throw new Error(id ? `not a merge request: ${id}` : 'which merge request?');
  return { projectId: /^\d+$/.test(m[1]) ? Number(m[1]) : m[1], iid: Number(m[2]) };
}

/** a merge request as the git server has it, for its screen */
interface MrSide {
  mr: MergeRequestInfo;
  discussions: Array<MrDiscussion & { kurultay: boolean; outdated: boolean; code?: HunkLine[] }>;
  /** why it is not newer */
  error?: string;
  /** its comments are not known yet */
  reading?: true;
}

/** what git says when a repository does not have something its history names, or has it damaged */
const GAP = /unable to read|unable to find|missing (blob|tree|commit|object)|bad (object|tree)|could not (read|parse)( object| commit)? [0-9a-f]{40}|is corrupt|is empty|invalid sha1 pointer|unresolved deltas?|cannot read existing object|data stream error|failed to read (object|delta)|unable to unpack|offset beyond end|invalid parent position|\.(pack|idx) (does not|is )|did not send all necessary objects/i;

export class Reviews {
  private cache?: { at: number; items: MergeRequestInfo[]; more: boolean; missing?: string; me?: MrUser; error?: string };
  private listing?: Promise<void>;
  /** the work trees of closed merge requests being taken away, and the list of the look after it */
  private pruning?: Promise<void>;
  private pruneNext?: MergeRequestInfo[];
  private readonly running = new Map<string, { ctl: AbortController; done: Promise<void>; state: ReviewState }>();
  /** the comments as read last (`error`: the read after it failed) */
  private readonly talk = new Map<string, { at: number; sha: string; items: MrDiscussion[]; error?: string; /** by which read */ n: number }>();
  /** the change of a merge request at a commit, file by file (for the lines a comment stands on): the last few read */
  private readonly changes = new Map<string, Promise<MrFileDiff[]>>();
  private closing = false;

  constructor(private readonly deps: ReviewsDeps) {}

  /** Which git server the reviews are of: GitLab or Azure DevOps (the one set up). */
  private kind(): GitKind {
    return activeGit(this.deps.config()).kind;
  }

  /** The git server's access. Without an address of its own, the server of a repository the Jira work is set up for (jira.repos) is the one meant. */
  private gitlab(): GitLabConfig {
    const { kind, cfg: g } = activeGit(this.deps.config());
    if (serverOf(kind, g)) return g;
    for (const repo of Object.values(this.deps.config().jira?.repos ?? {})) {
      const url = typeof repo === 'string' ? serverOf(kind, { repo }) : undefined;
      if (url) return { ...g, url };
    }
    return g;
  }

  /**
   * The lines of the change a comment stands on – the commented line and a few above it, as the
   * server's page shows them. For a comment made on an earlier commit: the change as it was then.
   * Nothing when the server does not give the change (the comment is shown without its lines).
   */
  private async commented(c: MrApi, projectId: number | string, iid: number, d: MrDiscussion, at: string | undefined, head: string, of: string[]): Promise<HunkLine[]> {
    const key = `${projectId}!${iid}@${at ?? head}${this.kind() === 'azure' ? ` ${of.join(' ')}` : ''}`;
    let files = this.changes.get(key);
    if (!files) {
      files = c.diffs(projectId, iid, at, undefined, of);
      this.changes.set(key, files);
      // a failed read is not kept: the next look tries again
      files.catch(() => this.changes.delete(key));
      for (const old of [...this.changes.keys()].slice(0, Math.max(0, this.changes.size - 12))) this.changes.delete(old);
    }
    try {
      const file = (await files).find((f) => (d.line !== undefined ? f.path === d.path : f.oldPath === d.path || f.path === d.path));
      return file ? hunkExcerpt(file.diff, { line: d.line, oldLine: d.line === undefined ? d.oldLine : undefined }, Math.max(5, Math.min(60, (d.line ?? d.oldLine)! - (d.from ?? Infinity)))) : [];
    } catch {
      return [];
    }
  }

  private client(): MrApi {
    return mrApi(this.kind(), this.gitlab(), this.deps.doFetch);
  }

  private language(): ReviewLanguage {
    return reviewLanguage(this.deps.config().review?.language);
  }

  private file(id: string): string {
    return join(reviewsDir(), 'state', `${safe(id)}.json`);
  }

  /** The review of a merge request: the running one, else the last one kept. */
  state(id: string): ReviewState | undefined {
    const live = this.running.get(id)?.state;
    if (live) return live;
    const st = readJson<ReviewState>(this.file(id));
    // the app closed while it ran
    if (st?.status === 'running') {
      st.status = st.findings.length ? 'stopped' : 'failed';
      st.error = CLOSED_WHILE;
      st.phase = undefined;
    }
    return st && left(refitted(st));
  }

  private save(st: ReviewState): void {
    writeJson(this.file(st.id), st);
    this.deps.changed('reviews', st.id, 150);
  }

  isRunning(id: string): boolean {
    return this.running.has(id);
  }

  /** The reviews that run now, for the list of all work: known here, the git server is not asked. */
  now(): Array<{ id: string; project: string; iid: number; title: string; startedAt: string }> {
    return [...this.running.values()].map(({ state: s }) => ({ id: s.id, project: s.project, iid: s.iid, title: s.title, startedAt: s.startedAt }));
  }

  anyRunning(): boolean {
    return this.running.size > 0 || this.publishing.size > 0;
  }

  isPublishing(id: string): boolean {
    return this.publishing.has(id);
  }

  /** Which group a merge request is in: the review that runs now, what the last one knows, then what people said. */
  private group(mr: MergeRequestInfo, st?: ReviewState): MrGroup {
    // (not by its status: a review of the queue is a draft while it sends its comments)
    if (this.running.has(mr.id)) return 'reviewing';
    const drafts = !!st && (st.findings.some((f) => f.state !== 'published') || (st.status === 'draft' && !st.summaryPublished));
    if (drafts && st.status !== 'failed') return 'draft';
    // (a review of the changes that failed, was stopped or was thrown away changes nothing of that)
    const last = lastPublished(st);
    const head = this.headOf(mr);
    // (Kurultay's own record of it is gone, or a later review is from another computer: its closing note says the commit)
    const of = [last?.sha, this.onServer.get(mr.id)?.sha].filter((s) => !!s) as string[];
    if (head && of.length && !of.some((s) => head.startsWith(s))) return 'changed';
    if (this.comments(mr) > 0 || last) return 'reviewed';
    return 'unreviewed';
  }

  /**
   * What the comments of a merge request said when they were read last: the commit Kurultay's last review is of, and how
   * many there were (`read`), and the number the server's list gave then (`notes`; Azure DevOps gives none). Kept, so a new start asks only for what changed.
   */
  private readonly onServer = new Map(Object.entries(readJson<Record<string, { notes?: number; read?: number; sha?: string }>>(this.onServerFile()) ?? {}));
  private asking?: Promise<void>;
  private askAfter = 0;
  /** those it did not answer for: asked last, they do not hold the others back */
  private readonly silent = new Set<string>();

  private onServerFile(): string {
    return join(reviewsDir(), 'on-server.json');
  }

  /** the reads whose comments were counted last, by their number, and when */
  private readonly counted = new Map<string, { n: number; at: number }>();

  /**
   * The comments of a merge request were read, by the read `n` (`listed`: the number the server's list gives). One that
   * began before a newer one, or before something was written there, says nothing any more.
   */
  private heard(n: number, id: string, notes: MrNote[], listed: number | undefined): void {
    if (n <= Math.max(this.forgotten.get(id) ?? 0, this.counted.get(id)?.n ?? 0)) return;
    this.counted.set(id, { n, at: Date.now() });
    const sha = reviewedLast(notes);
    this.count(id, { ...(listed !== undefined ? { notes: listed } : {}), read: notes.length, ...(sha ? { sha } : {}) });
  }

  private count(id: string, is: { notes?: number; read: number; sha?: string }): void {
    const mr = this.mrOf(id);
    const was = mr && this.comments(mr);
    this.onServer.set(id, is);
    if (mr && this.comments(mr) !== was) this.deps.changed('reviews', id);
  }

  private keepCounts(): void {
    const now = Object.fromEntries(this.onServer);
    if (!this.closing && JSON.stringify(now) !== JSON.stringify(readJson(this.onServerFile()) ?? {})) writeJson(this.onServerFile(), now);
  }

  /**
   * How many comments a merge request has: as many as were read, until the server's list gives another number than it
   * did then. (gitlab.com's own number stays behind what was written, for a quarter of an hour and more.) What was read
   * is out of date for good then, also when the server's number comes back to it (`load`).
   */
  private comments(mr: MergeRequestInfo): number {
    const had = this.onServer.get(mr.id);
    return had?.read !== undefined && had.notes === mr.userNotes ? had.read : mr.userNotes ?? 0;
  }

  /**
   * The comments that have to be read, in the background: where Kurultay knows no review of the head, once; where they
   * were read and the server's number moved since; and where it does not agree with what was read (it is behind, or
   * comments were deleted), every few minutes. A server that gives no number with its list (Azure DevOps) is asked for
   * the newest with every list, for the others once. The first merge request the server does not answer for (it has a
   * limit, it fails) ends that for a while. `complete`: the list has them all, the others are not open any more.
   */
  private askServer(items: MergeRequestInfo[], complete: boolean): Promise<void> {
    return this.asking ??= (async () => {
      const c = this.client();
      const open = new Set(items.map((m) => m.id));
      if (complete) for (const id of this.onServer.keys()) if (!open.has(id)) this.onServer.delete(id);
      const isDue = (m: MergeRequestInfo, i: number): boolean => {
        if (m.userNotes === undefined) return i < NEWEST || !this.counted.has(m.id);
        const had = this.onServer.get(m.id);
        if (!had) return m.userNotes > 0 && lastPublished(this.state(m.id))?.sha !== this.headOf(m);
        return had.notes !== m.userNotes || had.read === undefined || (had.read !== m.userNotes && Date.now() - (this.counted.get(m.id)?.at ?? 0) > ASK_AGAIN_MS);
      };
      const due = (Date.now() > this.askAfter ? items : [])
        .filter(isDue)
        .sort((a, b) => Number(this.silent.has(a.id)) - Number(this.silent.has(b.id)));
      await Promise.all(Array.from({ length: Math.min(4, due.length) }, async () => {
        for (let m = due.shift(); m && !this.closing; m = due.shift()) {
          const { id, projectId, iid, userNotes } = m;
          const group = this.group(m, this.state(id));
          const n = ++this.readCount;
          try {
            this.heard(n, id, (await c.discussions(projectId, iid)).flatMap((d) => d.notes), userNotes);
            this.silent.delete(id);
          } catch (e) {
            this.silent.add(id);
            // (not for this user, or gone since: that says nothing of the others)
            if (e instanceof GitLabError && (e.status === 403 || e.status === 404)) continue;
            this.askAfter = Date.now() + ASK_AGAIN_MS;
            due.length = 0;
          }
          if (this.group(m, this.state(id)) !== group) this.deps.changed('reviews', id);
        }
      }));
      this.keepCounts();
    })().catch(() => undefined).finally(() => (this.asking = undefined));
  }

  /** the merge requests Kurultay pushed to, by their address: their new head, and what was known as their head until then */
  private readonly heads = new Map<string, { sha: string; was: Set<string>; at: number }>();

  /**
   * Kurultay pushed to a merge request: this is its head from now on. The list is good for a while, and a server takes
   * its time to name the new commit – the person sees at once that it changed since the review.
   */
  pushed(webUrl: string, sha: string): void {
    const mine = [...(this.cache?.items ?? []), ...[...this.known.values()].map((k) => k.mr)].filter((m) => m.webUrl === webUrl);
    if (!mine.length) return;
    this.heads.set(webUrl, { sha, was: new Set(mine.map((m) => m.sha)), at: Date.now() });
    this.deps.changed('reviews', mine[0]!.id);
  }

  /** the head commit of a merge request: the server's word, unless it is from before Kurultay's own push */
  private headOf(mr: MergeRequestInfo): string {
    const own = this.heads.get(mr.webUrl);
    return own && own.was.has(mr.sha) && Date.now() - own.at < PUSHED_MS ? own.sha : mr.sha;
  }

  private async load(signal?: AbortSignal): Promise<void> {
    const prev = this.cache;
    try {
      const c = this.client();
      const me = prev?.me ?? (await c.me(signal).catch(() => undefined));
      const r = await c.open(signal);
      for (const mr of r.items) {
        const had = this.onServer.get(mr.id);
        if (had?.read !== undefined && had.notes !== mr.userNotes) delete had.read;
      }
      this.cache = { at: Date.now(), items: r.items, more: r.more, ...(r.missing ? { missing: r.missing } : {}), me };
      // in the background: taking a large work tree away takes seconds, and the list must not wait for it
      this.schedulePrune(r.items);
      const asked = this.askServer(r.items, !r.more && !r.missing);
      // (a list with no numbers is shown with those there are after a moment, not without any and then anew)
      if (r.items.some((m) => m.userNotes === undefined)) await orKnown(asked, undefined, SCREEN_MS, () => undefined);
    } catch (e) {
      const text = errorMessage(e);
      // the list of the last look stays, with why this one failed
      this.cache = { at: Date.now(), items: prev?.items ?? [], more: prev?.more ?? false, me: prev?.me, error: e instanceof GitLabError ? text : connectionText(text) };
    }
  }

  /** how the last read of the server went (when, and whether it answered) – undefined before the first */
  lastRead(): { at: number; ok: boolean } | undefined {
    return this.cache ? { at: this.cache.at, ok: !this.cache.error } : undefined;
  }

  /** The open merge requests in their groups. A list older than a minute is read again; `refresh` reads it now. */
  async list(refresh = false, signal?: AbortSignal) {
    let configured = true;
    try {
      this.client();
    } catch (e) {
      configured = false;
      return { configured, error: errorMessage(e), items: [], more: false, running: [] as string[] };
    }
    const stale = !this.cache || Date.now() - this.cache.at > (this.deps.listTtlMs ?? 60_000);
    // a list being read now (Refresh): a look meanwhile waits for it – it drew the list before it, and an answer that
    // came after the fresh one put the old list back on the screen. A refresh meanwhile reads it once more after that:
    // the answer on its way may be from before what the refresh is for (a merge request just opened, or merged)
    if (refresh) await this.listing;
    if (refresh || stale || this.listing) await (this.listing ??= this.load(signal).finally(() => (this.listing = undefined)));
    const c = this.cache!;
    const items = c.items.map((mr) => {
      const st = this.state(mr.id);
      const mine = !!c.me && isUser(c.me, mr.author);
      const forMe = !!c.me && (mr.reviewerIds?.includes(c.me.id ?? '') || [...mr.reviewers, ...mr.assignees].some((username) => isUser(c.me!, { username })));
      return {
        ...mr,
        description: undefined,
        userNotes: this.comments(mr),
        group: this.group(mr, st),
        mine,
        forMe,
        running: this.running.has(mr.id),
        ...(st ? { review: { status: st.status, mode: st.mode, sha: st.sha, findings: st.findings.length, drafts: st.findings.filter((f) => f.state === 'draft').length, at: st.endedAt ?? st.startedAt, phase: st.phase, error: st.error } } : {}),
      };
    });
    return { configured, fetchedAt: new Date(c.at).toISOString(), ...(c.error ? { error: c.error } : {}), ...(c.missing ? { missing: c.missing } : {}), me: c.me?.username, items, more: c.more, running: [...this.running.keys()] };
  }

  /**
   * The open merge request from a branch of a repository, as the list has it (an old list is read again in the
   * background). There are several: the one into `into`, where the work goes, else the first – the one the work updates.
   */
  openFrom(path: string, branch: string, into?: string, tell?: () => void): MergeRequestInfo | undefined {
    return this.listed((m) => m.sourceBranch === branch && m.sourceProjectId === undefined && m.project.toLowerCase() === path, tell, (m) => m.targetBranch === into);
  }

  /** The open merge request at an address, the same way. */
  openAt(url: string, tell?: () => void): MergeRequestInfo | undefined {
    const clean = (u: string) => u.replace(/[#?].*$/, '').replace(/\/+$/, '');
    return this.listed((m) => clean(m.webUrl) === clean(url), tell);
  }

  /** one of the list (`first`: this one of several); `tell`: the list being read in the background says another one, or another target of it */
  private listed(is: (m: MergeRequestInfo) => boolean, tell = () => this.deps.changed('projects'), first: (m: MergeRequestInfo) => boolean = () => true): MergeRequestInfo | undefined {
    try {
      this.client();
    } catch {
      return undefined;
    }
    const now = () => {
      const all = this.cache?.items.filter(is) ?? [];
      return all.find(first) ?? all[0];
    };
    if (!this.cache || this.listing || Date.now() - this.cache.at > (this.deps.listTtlMs ?? 60_000)) {
      const said = (m = now()) => m && `${m.id} ${m.targetBranch}`;
      const before = said();
      void this.list().then(() => {
        if (said() !== before) tell();
      }).catch(() => undefined);
    }
    return now();
  }

  /** Review's own clone of a repository, brought up to the server's (made when there is none). Fix with AI works from it when the project is not open here. */
  async clone(project: { path: string; url: string }, signal?: AbortSignal): Promise<string> {
    const dir = this.cloneDir(project.path, project.url);
    return this.gitQueue.turn(dir, async () => {
      const had = existsSync(dir);
      try {
        await this.bring(new GitRepo(dir, this.gitlab(), signal), { path: project.path, urls: [project.url] }, project.url, signal);
      } catch (e) {
        // (what a clone that failed left behind: this call made the folder)
        if (!had) await removeSoon(dir, kurultayHome()).catch(() => undefined);
        throw e;
      }
      return dir;
    }, signal);
  }

  /**
   * A clone brought up to the server's. The first time it is made from the person's own folder of the repository, when
   * they have it open here: the server then sends only what that does not have yet. Their folder is only read.
   */
  private async bring(clone: GitRepo, repo: { path: string; urls: string[] }, url: string, signal?: AbortSignal, show: (phase: string) => void = () => undefined, own?: string): Promise<void> {
    let here = await clone.cloned(url);
    if (!here) {
      const [kind, server] = [this.kind(), serverOf(this.kind(), this.gitlab())];
      here = await firstCopy({
        dir: clone.dir, url: addressOf(url), folders: this.deps.projects(), signal,
        same: (address) => sameRepo(kind, address, repo, server),
        copies: () => show('copying the project from your folder – only the first time'),
      });
      show(here ? 'fetching the branch' : 'downloading the project – only the first time');
    }
    await clone.sync(url).catch(async (e: unknown) => {
      if (!here) throw e;
      await this.fill(clone, url, e, signal, show, own);
      await clone.sync(url);
    });
    show('fetching the branch');
  }

  /**
   * After a failure: when the copy lacks something – the folder it was made from did not have it either, and nothing had
   * asked for it; a file of it was lost –, the server sends everything once more. That is the copy from now on; or it comes
   * beside what is there, when somebody works on this one now. Any other failure is thrown as it is. `own`: the review's
   * own work tree (it is made anew).
   */
  private async fill(clone: GitRepo, url: string, e: unknown, signal: AbortSignal | undefined, show: (phase: string) => void, own?: string): Promise<void> {
    if (signal?.aborted || !GAP.test(e instanceof GitError ? e.said : errorMessage(e))) throw e;
    show('downloading the project – its copy here is not complete');
    await ((await this.unused(clone, own)) ? copyAnew(clone.dir, url, this.gitlab(), signal) : clone.refill(url)).catch(() => {
      throw signal?.aborted ? signal.reason : e;
    });
    show('fetching the branch');
  }

  /** Is a copy nobody's now: no work tree on it but `own` (another review, Fix with AI), and no branch of somebody's work? */
  private async unused(clone: GitRepo, own?: string): Promise<boolean> {
    const at = join(clone.dir, '.git', 'worktrees');
    try {
      for (const n of existsSync(at) ? readdirSync(at) : []) {
        const tree = dirname(resolve(at, n, readFileSync(join(at, n, 'gitdir'), 'utf8').trim()));
        if (existsSync(tree) && !(own && existsSync(own) && realpathSync.native(tree) === realpathSync.native(own))) return false;
      }
      const usual = (await clone.git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], { allowFail: true })).stdout.trim().replace('refs/remotes/origin/', 'refs/heads/');
      const branches = (await clone.git(['for-each-ref', '--format=%(refname)', 'refs/heads'])).stdout.split('\n').filter(Boolean);
      return branches.every((b) => b === usual);
    } catch {
      return false;
    }
  }

  /** git work on a clone: one after the other */
  alone<T>(dir: string, fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    return this.gitQueue.turn(dir, fn, signal);
  }

  private cloneDir(path: string, url: string): string {
    return cloneFolder(join(reviewsDir(), 'repos'), path, url, (origin) => {
      try {
        return repoPathOf(this.kind(), origin, this.gitlab().url).path.toLowerCase() === path.toLowerCase();
      } catch {
        return false;
      }
    });
  }

  /** One removal at a time; a look while one runs is taken after it (with the newest list). */
  private schedulePrune(open: MergeRequestInfo[]): void {
    this.pruneNext = open;
    if (this.pruning) return;
    this.pruning = (async () => {
      while (this.pruneNext) {
        const n = this.pruneNext;
        this.pruneNext = undefined;
        await this.prune(n);
      }
    })().finally(() => (this.pruning = undefined));
  }

  /**
   * The work trees whose review does not run are taken away: those a review left when it ended (the app closed, a program
   * had a file in it open), and what earlier versions kept until the merge request was closed.
   */
  private async prune(open: MergeRequestInfo[]): Promise<void> {
    await this.closed(new Set(open.map((m) => m.id)));
    let names: string[] = [];
    try {
      names = await readdir(join(reviewsDir(), 'trees'));
    } catch {
      return;
    }
    for (const n of names) if (![...this.running.values()].some((r) => this.treeName(r.state.project, r.state.iid) === n)) await this.dropTree(n);
  }

  /** the work trees that are being taken away: a new review of the same merge request waits for that */
  private readonly leaving = new Map<string, Promise<void>>();

  /** A review's work tree goes with the review: nothing reads its files later, and the clone makes it again in a moment. */
  private dropTree(name: string): Promise<void> {
    const dir = join(reviewsDir(), 'trees', name);
    const going = this.leaving.get(name) ?? (async () => {
      if (!existsSync(dir)) return;
      await (this.deps.removeTree ?? ((d: string) => removeSoon(d, kurultayHome())))(dir);
      await this.deps.onTreeGone?.(dir);
    })().catch(() => undefined /* in use: the next look takes it */).finally(() => this.leaving.delete(name));
    this.leaving.set(name, going);
    return going;
  }

  /**
   * The files of a note go when its merge request is merged or closed – and cannot be brought back. Not in the list is
   * not closed: another git server is set now, the token sees fewer projects, or it moved from one page to the other
   * while they were read. So the server is asked for that one.
   */
  private async closed(open: ReadonlySet<string>): Promise<void> {
    for (const id of this.deps.filesOn?.() ?? []) {
      if (open.has(id) || this.running.has(id)) continue;
      try {
        const { projectId, iid } = Reviews.parse(id);
        const { state } = await this.client().detail(projectId, iid);
        if ((state === 'merged' || state === 'closed') && !this.running.has(id)) this.deps.onClosed?.(id);
      } catch {
        /* not known: the next look asks again */
      }
    }
  }

  private treeName(project: string, iid: number): string {
    return `${safe(project).slice(0, 80)}-${iid}`;
  }

  private mrOf(id: string): MergeRequestInfo | undefined {
    return this.cache?.items.find((m) => m.id === id);
  }

  /** `${project}!${iid}`: GitLab's project number, or an Azure DevOps repository's id (a GUID) */
  private static parse(id: string): { projectId: number | string; iid: number } {
    return parseReviewId(id);
  }

  /** what the server said of a merge request last (`n`: by which read, `mrAt`: when it gave the merge request itself): shown while it is asked again */
  private readonly known = new Map<string, MrSide & { n: number; mrAt: number }>();
  /** the reads, counted: what an older one brings does not go over a newer one, or over what was done meanwhile */
  private readCount = 0;
  private readonly forgotten = new Map<string, number>();
  /** the reads of merge requests that are on their way (one for all who ask meanwhile) */
  private readonly reads = new Map<string, Promise<MrSide>>();

  /** what the git server says of a merge request: itself, and what was said on it */
  private async side(id: string, refresh: boolean): Promise<MrSide> {
    const n = ++this.readCount;
    const { projectId, iid } = Reviews.parse(id);
    const c = this.client();
    let mr = this.mrOf(id);
    let mrAt = mr ? this.cache!.at : 0;
    // (read by itself after the list was: that is how it is now – a push, a merge since)
    const had = this.known.get(id);
    if (had && had.mrAt > mrAt && (mr || Date.now() - had.mrAt < SIDE_MS)) ({ mr, mrAt } = had);
    let error: string | undefined;
    if (!mr || refresh) {
      try {
        const at = Date.now();
        mr = await c.detail(projectId, iid);
        mrAt = at;
      } catch (e) {
        mr ??= this.known.get(id)?.mr;
        if (!mr) throw e;
        error = errorMessage(e);
      }
    }
    const { sha, webUrl } = mr;
    let talk = this.talk.get(id);
    if (!talk || refresh || talk.sha !== sha || Date.now() - talk.at > SIDE_MS) {
      try {
        talk = { at: Date.now(), sha, items: await c.discussions(projectId, iid), n };
      } catch (e) {
        error = e instanceof GitLabError ? errorMessage(e) : connectionText(errorMessage(e));
        // (what is known stays, with why it is not newer; the server is asked again after a while, not by every look)
        talk = { at: Date.now(), sha, items: talk?.items ?? this.known.get(id)?.discussions ?? [], error, n };
      }
      if (Math.max(this.forgotten.get(id) ?? 0, this.talk.get(id)?.n ?? 0) < n) this.talk.set(id, talk);
      if (!talk.error) this.heard(n, id, talk.items.flatMap((d) => d.notes), (this.mrOf(id) ?? mr).userNotes);
      this.keepCounts();
    } else error ??= talk.error;
    const then = (d: MrDiscussion) => (d.sha && sha && d.sha !== sha ? d.sha : undefined);
    const discussions = await Promise.all(talk.items.map(async (d) => {
      const outdated = !!then(d);
      const of = () => [...new Set(talk.items.flatMap((x) => (x.path && then(x) === then(d) ? [x.path] : [])))].sort();
      const code = d.path && (d.line !== undefined || d.oldLine !== undefined) ? await this.commented(c, projectId, iid, d, then(d), sha, of()) : [];
      return { ...d, kurultay: d.notes[0]?.body.includes(REVIEW_MARK) ?? false, outdated, ...(code.length ? { code } : {}), ...(d.url ? { url: d.url } : webUrl && d.notes[0] ? { url: `${webUrl}#note_${d.notes[0].id}` } : {}) };
    }));
    const side = { mr, discussions, ...(error ? { error } : {}) };
    if ((this.known.get(id)?.n ?? 0) < n) this.known.set(id, { ...side, n, mrAt });
    return side;
  }

  /**
   * One merge request: what was said on it, and Kurultay's review of it. `busy`: a work on it runs (Fix with AI begins) –
   * then, as while a review runs, the screen does not wait for the server at all: its Stop has to be there.
   */
  async get(id: string, refresh = false, busy = false) {
    let read = this.reads.get(id);
    if (!read || refresh) {
      const mine: Promise<MrSide> = this.side(id, refresh).finally(() => {
        if (this.reads.get(id) === mine) this.reads.delete(id);
      });
      mine.catch(() => undefined);
      this.reads.set(id, mine);
      read = mine;
    }
    const works = busy || this.running.has(id) || this.publishing.has(id);
    const known = this.knownSide(id, works);
    const { mr, discussions, error, reading } = known ? await orKnown(read, known, works ? 0 : SCREEN_MS, () => this.deps.changed('reviews', id)) : await read;
    const st = this.state(id);
    const since = lastPublished(st)?.sha ?? this.onServer.get(id)?.sha;
    return {
      mr,
      group: this.group({ ...mr, userNotes: Math.max(mr.userNotes ?? 0, discussions.reduce((n, d) => n + d.notes.length, 0)) }, st),
      discussions,
      ...(st ? { review: st } : {}),
      // (what a review now goes on from: without it all of the merge request is read)
      ...(since ? { since } : {}),
      running: this.running.has(id),
      ...(this.publishing.has(id) ? { publishing: true } : {}),
      ...(this.stopping(id) ? { stopping: true } : {}),
      ...(error ? { error } : {}),
      ...(reading ? { reading } : {}),
    };
  }

  /** what is known without asking (a work on it runs: also what only the list says of it) */
  private knownSide(id: string, works: boolean): MrSide | undefined {
    const had = this.known.get(id);
    if (had) {
      const { n: _n, mrAt: _at, ...side } = had;
      return side;
    }
    const mr = works ? this.mrOf(id) : undefined;
    return mr && { mr, discussions: [], reading: true };
  }

  /** the comments of a merge request are read again at the next look (one was answered) */
  forget(id: string): void {
    this.forgotten.set(id, this.readCount);
    this.talk.delete(id);
    this.reads.delete(id);
  }

  /** Start a review. By hand it ends as a draft; from the queue it is published when done. */
  /** a review starts (`agent`: the agent of this one review; none: Settings › Agents › Reviews) */
  start(id: string, mode: 'manual' | 'queue', agent?: AgentId, model?: string): ReviewState {
    const live = this.running.get(id);
    if (live) return live.state;
    this.deps.notTesting('start a review');
    this.notPublishing(id);
    const { projectId, iid } = Reviews.parse(id);
    this.client();
    const known = this.mrOf(id);
    const had = this.state(id);
    const before = had && isEmpty(had) ? had.before : had;
    const st: ReviewState = {
      id,
      projectId,
      iid,
      project: known?.project ?? had?.project ?? '',
      title: known?.title ?? had?.title ?? id,
      webUrl: known?.webUrl ?? had?.webUrl ?? '',
      status: 'running',
      mode,
      startedAt: new Date().toISOString(),
      sha: known?.sha ?? '',
      phase: 'reading the merge request',
      languages: [],
      skills: [],
      files: 0,
      added: 0,
      removed: 0,
      findings: [],
      // (what is still to be put right on the merge request, and what may still get there)
      ...(had?.byHand ? { byHand: had.byHand } : {}),
      ...(had?.takenOut ? { takenOut: had.takenOut } : {}),
      ...(before ? { before } : {}),
      ...(agent ? { use: agent } : {}),
      ...(model ? { useModel: model } : {}),
    };
    const ctl = new AbortController();
    const run = { ctl, state: st, done: Promise.resolve() };
    this.running.set(id, run);
    this.save(st);
    run.done = this.run(st, ctl.signal)
      .catch((e: unknown) => {
        st.status = ctl.signal.aborted ? 'stopped' : 'failed';
        st.error = ctl.signal.aborted ? (errorMessage(ctl.signal.reason) === CLOSED ? CLOSED_WHILE : 'stopped') : e instanceof GitLabError ? errorMessage(e) : connectionText(errorMessage(e));
      })
      .then(async () => {
        // (not waited for: a large one that cannot be moved, on Windows, takes a while)
        void this.dropTree(this.treeName(st.project, st.iid));
        st.phase = undefined;
        st.activity = st.now = undefined;
        st.endedAt = new Date().toISOString();
        // a review of the queue is published at once – also what a stopped one found stays a draft
        if (st.mode === 'queue' && st.status === 'draft' && !this.closing) await this.publishState(st, ctl.signal).catch((e: unknown) => void (st.error = errorMessage(e)));
        if (ctl.signal.aborted) this.saidIsKnown(id);
        this.running.delete(id);
        this.deps.endUsage(`review:${id}`);
        this.save(left(st));
        this.deps.onEnd(id, st);
      });
    return st;
  }

  /** The queue reached a merge request whose review already runs (started by hand): it is the queue's now, and published when done. */
  toQueue(id: string): boolean {
    const r = this.running.get(id);
    if (!r) return false;
    r.state.mode = 'queue';
    this.save(r.state);
    return true;
  }

  stop(id: string): { ok: boolean } {
    const r = this.running.get(id) ?? this.publishing.get(id);
    if (!r) return { ok: false };
    r.ctl.abort(new Error('stopped'));
    this.saidIsKnown(id);
    this.deps.changed('reviews', id);
    return { ok: true };
  }

  /** Stop was pressed, and what runs ends now */
  stopping(id: string): boolean {
    return (this.running.get(id) ?? this.publishing.get(id))?.ctl.signal.aborted === true;
  }

  /** after Stop the screen shows what it knows: a server that answers slowly does not hold it back */
  private saidIsKnown(id: string): void {
    const talk = this.talk.get(id);
    if (talk) talk.at = Date.now();
  }

  /** two reviews of one repository share its clone: their git work on it goes one after the other */
  private readonly gitQueue = new KeyedQueue();

  /** Where a project is cloned from: the configured repository when it is this project (its protocol and address are the user's choice), else the server's HTTPS address. */
  private cloneUrl(project: { path: string; httpUrl: string }): string {
    const cfg = this.gitlab();
    try {
      if (cfg.repo && repoPathOf(this.kind(), cfg.repo, cfg.url).path.toLowerCase() === project.path.toLowerCase()) return cfg.repo;
    } catch {
      /* not a URL: the server's */
    }
    if (!project.httpUrl) throw new Error(`${hostName(this.kind())} gave no address to clone ${project.path} from`);
    return project.httpUrl;
  }

  /** The overview of an earlier analysis, when the same repository is open as a project in the app. */
  private overview(projectPath: string): string {
    for (const root of this.deps.projects()) {
      try {
        // a remote of it is this repository (by any address: HTTPS or SSH, GitLab's group/project, Azure's project/_git/repository)
        const cfg = readFileSync(join(root, '.git', 'config'), 'utf8');
        const remotes = [...cfg.matchAll(/^\s*url\s*=\s*(.+?)\s*$/gm)].map((m) => m[1]!);
        const same = (url: string) => {
          try {
            return repoPathOf(this.kind(), url).path.toLowerCase() === projectPath.toLowerCase();
          } catch {
            return false;
          }
        };
        if (!remotes.some(same)) continue;
        const arch = readFileSync(join(stateDirFor(root), 'ARCHITECTURE.md'), 'utf8').trim();
        if (arch) return arch.slice(0, 6000);
      } catch {
        /* no analysis there */
      }
    }
    return '';
  }

  private async run(st: ReviewState, signal: AbortSignal): Promise<void> {
    const show = (phase: string) => {
      st.phase = phase;
      this.save(st);
    };
    const c = this.client();
    let mr = await c.detail(st.projectId, st.iid, signal);
    // (Kurultay pushed to it a moment ago, and the server does not name that commit yet: the one before it was reviewed)
    for (const end = Date.now() + LATE_MS; this.headOf(mr) !== mr.sha && Date.now() < end;) {
      await sleep(1000, signal);
      mr = await c.detail(st.projectId, st.iid, signal);
    }
    Object.assign(st, { project: mr.project, title: mr.title, webUrl: mr.webUrl, sha: mr.sha, refs: mr.diffRefs });
    if (!mr.sha) throw new Error('the merge request has no commit yet');
    let unread = false;
    const discussions = await c.discussions(st.projectId, st.iid, signal).catch(() => {
      unread = true;
      return [] as MrDiscussion[];
    });
    this.talk.set(st.id, { at: Date.now(), sha: mr.sha, items: discussions, n: ++this.readCount });
    // (its screen, opened now for the first time, does not wait for the server to say the same)
    if (!this.known.has(st.id)) this.known.set(st.id, { mr, discussions: discussions.map((d) => ({ ...d, kurultay: d.notes[0]?.body.includes(REVIEW_MARK) ?? false, outdated: false })), n: 0, mrAt: Date.now() });
    const project = await c.project(st.projectId, signal);

    // the merge request's branch in a work tree of its own: the reviewer reads the project, not only the diff
    show('fetching the branch');
    const url = this.cloneUrl(project);
    const cloneDir = this.cloneDir(project.path || mr.project, url);
    const clone = new GitRepo(cloneDir, this.gitlab(), signal);
    const dir = join(reviewsDir(), 'trees', this.treeName(mr.project, st.iid));
    // a review after a published one of an older commit: what changed since is what is looked at
    const last = lastPublished(st.before);
    let old: Pick<ReviewState, 'sha' | 'refs'> | undefined = last?.sha ? last : undefined;
    const noted = reviewedLast(discussions.flatMap((d) => d.notes));
    // (the last review's of the same merge request is still being taken away)
    await abortable(this.leaving.get(this.treeName(mr.project, st.iid)) ?? Promise.resolve(), signal);
    const diff = (from: string, to: string, allowFail = false) => clone.git(['diff', '--no-color', '--no-ext-diff', '-M', '--unified=3', from, to], { allowFail });
    let files: FileDiff[] = [];
    const layOut = async () => {
      const ref = `refs/kurultay/mr/${st.iid}`;
      const fetched = await clone.git(['fetch', '--quiet', 'origin', `+${c.headRef(st.iid)}:${ref}`], { allowFail: true, timeoutMs: 30 * 60_000 });
      if (fetched.code !== 0) await clone.git(['fetch', '--quiet', 'origin', mr.sha], { allowFail: true, timeoutMs: 30 * 60_000 });
      const has = async (sha: string) => (await clone.git(['cat-file', '-e', `${sha}^{commit}`], { allowFail: true })).code === 0;
      // (Azure DevOps has no ref for the head itself, and none at all when the pull request conflicts: a fork's branch is in the fork)
      if (!(await has(mr.sha)) && mr.sourceProjectId !== undefined) {
        const fork = await c.project(mr.sourceProjectId, signal).catch(() => undefined);
        if (fork?.httpUrl) await clone.git(['fetch', '--quiet', fork.httpUrl, `+refs/heads/${mr.sourceBranch}:${ref}`], { allowFail: true, timeoutMs: 30 * 60_000 });
      }
      if (!(await has(mr.sha))) throw new GitError(`the merge request's commit ${mr.sha.slice(0, 10)} could not be fetched from ${project.path}${fetched.stderr.trim() ? ` (${fetched.stderr.trim().split('\n').pop()!.slice(0, 200)})` : ''}`, fetched.stderr);
      // (reviewed later from another computer, or Kurultay's own record is gone: the closing note names the commit)
      if (noted && !old?.sha.startsWith(noted)) {
        const ask = async (...args: string[]) => {
          const r = await clone.git(args, { allowFail: true });
          return r.code === 0 ? r.stdout.trim() || 'yes' : undefined;
        };
        const sha = await ask('rev-parse', '--quiet', '--verify', `${noted}^{commit}`);
        if (!old || (sha && !(await ask('merge-base', '--is-ancestor', sha, old.sha)))) {
          const from = sha && (await ask('merge-base', `origin/${mr.targetBranch}`, sha));
          old = { sha: sha ?? noted, ...(from ? { refs: { base_sha: from, start_sha: from, head_sha: sha } } : {}) };
        }
      }
      if (old?.sha === mr.sha) old = undefined;
      // (the branch was pushed anew, and the clone is a new one: a server keeps such a commit for a while)
      if (old && !(await has(old.sha))) await clone.git(['fetch', '--quiet', 'origin', old.sha], { allowFail: true, timeoutMs: 30 * 60_000 });
      let from = mr.diffRefs?.base_sha;
      if (!from || !(await has(from))) {
        const mb = await clone.git(['merge-base', `origin/${mr.targetBranch}`, mr.sha], { allowFail: true });
        from = mb.code === 0 ? mb.stdout.trim() : undefined;
      }
      if (!from) throw new Error(`the commit the merge request starts from could not be found (target branch ${mr.targetBranch})`);
      const tree = new GitRepo(dir, this.gitlab(), signal);
      // (one that does not know the commit is of another clone: on another server the same project and number is another request)
      if ((await clone.hasTree(dir)) && !(await tree.git(['cat-file', '-e', `${mr.sha}^{commit}`], { allowFail: true })).code) {
        await tree.git(['reset', '--quiet', '--hard']);
        await tree.git(['clean', '-fdq', '-e', '.kurultay']);
        await tree.git(['checkout', '--quiet', '--detach', mr.sha]);
      } else {
        // what is left of a work tree that was taken away half: git would refuse the folder
        rmSync(dir, { recursive: true, force: true });
        // (a clone that is on no branch already may have no files checked out: git would do that now)
        if (!(await clone.git(['symbolic-ref', '--quiet', 'HEAD'], { allowFail: true })).code) await clone.git(['checkout', '--quiet', '--detach'], { allowFail: true });
        await clone.addTree(dir, ['--force', '--detach', dir, mr.sha]);
      }
      files = parseDiff((await diff(from, mr.sha)).stdout);
      return from;
    };
    // two reviews of one repository share its clone: their git work on it goes one after the other
    const base = await this.gitQueue.turn(cloneDir, async () => {
      await this.bring(clone, { path: project.path || mr.project, urls: [url, project.httpUrl, project.sshUrl] }, url, signal, show, dir);
      try {
        return await layOut();
      } catch (e) {
        await this.fill(clone, url, e, signal, show, dir);
        return await layOut();
      }
    }, signal);
    st.refs = { base_sha: base, start_sha: mr.diffRefs?.start_sha ?? base, head_sha: mr.sha };

    if (!files.length) {
      st.status = 'failed';
      st.error = 'the merge request changes nothing against its target branch';
      return;
    }
    let focus = files;
    /** the target branch was taken in since: what others wrote there is not looked at */
    let moved = false;
    /** what the merge request had changed and the new commits took out again: files that are not in its diff any more */
    let out: string[] = [];
    if (old) {
      const d = await diff(old.sha, mr.sha, true);
      if (d.code === 0) {
        st.since = old.sha;
        moved = old.refs?.base_sha !== base;
        const now = new Map(files.map((f) => [f.path, f]));
        const then = new Map((moved && old.refs ? parseDiff((await diff(old.refs.base_sha, old.sha, true)).stdout) : []).map((f) => [f.path, f]));
        // (with the target branch as it was, all of it is the merge request's own – also what is not in its diff any more)
        focus = parseDiff(d.stdout).flatMap((f) => (!moved ? f : now.has(f.path) || then.has(f.oldPath) ? (ownHunks(f, now.get(f.path), then.get(f.oldPath)) ?? []) : []));
        const shown = new Set(files.flatMap((f) => [f.path, f.oldPath]));
        out = focus.map((f) => f.path).filter((p) => !shown.has(p));
      } else st.sinceGone = old.sha;
    }
    st.files = focus.length;
    st.added = focus.reduce((n, f) => n + f.added, 0);
    st.removed = focus.reduce((n, f) => n + f.removed, 0);
    const code = focus.filter((f) => f.status !== 'deleted' && !f.binary);
    st.languages = detectLanguages(dir, code.map((f) => f.path));
    this.save(st);

    show('opening the project');
    const track = this.deps.track(`review:${st.id}`, `Review: ${mr.title}`);
    const bus = new EventBus();
    bus.on('event', track);
    const app = await abortable(this.deps.openProject(dir, bus), signal);
    if (!app.router.size) throw new Error('no model answers – check the model server in Settings › Models and press Quick test');

    show('choosing the review skills');
    const reg = SkillRegistry.discover(dir, { stateDir: app.stateDir, extraPaths: app.config.skills.paths, disabled: app.config.skills.disabled, includeUser: app.config.skills.includeUser });
    const cands = applicable(reviewSkills(reg), st.languages);
    const choice = await chooseSkills(app.router, cands, { title: mr.title, description: mr.description, languages: st.languages, files: code.map((f) => f.path) }, signal);
    st.skills = choice.skills.map((s) => ({ name: s.name, builtin: s.builtin, source: s.source }));
    st.skippedSkills = choice.skipped;

    // (a closing note has no commit of its own: Kurultay's is of its last review)
    const madeOn = (d: MrDiscussion): string => (d.sha ? (d.sha === mr.sha ? '' : d.sha) : old && d.notes[0]?.body.includes(REVIEW_MARK) ? old.sha : '');
    const said = discussions
      .filter((d) => d.notes.length)
      .map((d) => `- ${d.path ? `${d.path}${d.line ? `:${d.line}` : ''}` : 'general'} – ${d.notes[0]!.author.name || d.notes[0]!.author.username}: ${d.notes[0]!.body.replace(/\s+/g, ' ').slice(0, 240)}${talkOf(d).answer ? ` (answered: ${talkOf(d).answer!.replace(/\s+/g, ' ').slice(0, 160)})` : ''}${settled(d) ? ' (settled since)' : ''}${madeOn(d) ? ` (made on the older commit ${madeOn(d).slice(0, 10)})` : ''}`)
      .slice(0, 60);
    const older = said.some((l) => / \(made on the older commit \w+\)$/.test(l));
    const overview = this.overview(project.path || mr.project);
    const intro = [
      `Review this merge request.`,
      `Title: ${mr.title}`,
      `Author: ${mr.author.name || mr.author.username} · ${mr.sourceBranch} → ${mr.targetBranch} · ${mr.project}`,
      mr.description.trim() ? `Description:\n${mr.description.trim().slice(0, 4000)}` : 'Description: (none)',
      st.languages.length ? `Languages: ${st.languages.map((l) => `${l.label}${l.version ? ` ${l.version} (from ${l.from})` : ' (standard not found in the build files – do not assume a new one)'}`).join('; ')}` : '',
      st.since ? `This merge request was reviewed before, at commit ${st.since.slice(0, 10)}. Review what changed since then: ${focus.length - out.length} of its ${files.length} files${out.length ? ` and ${plural(out.length, 'file')} it no longer changes` : ''}, shown below. The change below goes from that commit to the new one: a "-" line is what that commit had, so a problem in it may be settled now.${moved ? ' What only came in from the target branch is left out.' : ''}${out.length ? ` The new commits took out again what it had changed in ${out.slice(0, 20).join(', ')}${out.length > 20 ? ` and ${out.length - 20} more` : ''}: does the rest still need it? No comment can stand there – put it on the changed line that needs what is gone, or say it in the closing word.` : ''}` : '',
      said.length ? `Already said on this merge request (do not repeat it):\n${said.join('\n')}${older ? '\nWhat was made on an older commit speaks of the code as it was then, its line numbers too, and may be settled since. Do not take it for a problem that is still there, and do not write that it is, unless the code as it is now shows it.' : ''}${discussions.some(settled) ? '\nWhat is settled since was resolved, or answered as done: when the code as it is now still has that problem, give it again.' : ''}` : '',
      overview ? `Project overview (from an analysis of this repository):\n${overview}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const role = [REVIEW_ROLE(this.language()), skillsSection(choice.skills, rulesBudget(app))].filter(Boolean).join('\n\n');

    const byPath = new Map(files.map((f) => [f.path, f]));
    // what stands on the server unanswered is said already; Kurultay's own record counts where the server does not show the comment (on a line)
    const earlier: Said[] = [];
    const since = new Map<string, Promise<FileDiff[] | undefined>>();
    /** (`sha`: the commit it was made on. Where it stands now is not known when that commit is gone: nothing was asked at this place then) */
    const say = async (sha: string | undefined, { path, line, asked, ...s }: Said): Promise<void> => {
      if (sha && !since.has(sha)) since.set(sha, sha === mr.sha ? Promise.resolve([]) : diff(sha, mr.sha, true).then((d) => (d.code === 0 ? parseDiff(d.stdout) : undefined)));
      const diffs = sha ? await since.get(sha) : [];
      const at = diffs && carried(diffs, { path, line });
      earlier.push({ ...(at ?? { path, line }), ...s, ...(at && asked ? { asked } : {}) });
    };
    for (const d of discussions) {
      const talk = talkOf(d);
      if (d.path && d.line !== undefined && d.notes[0] && (!settled(d) || (talk.asked && talk.answer))) await say(d.sha, { path: d.path, line: d.line, body: plainBody(d.notes[0].body), ...talk, ...(settled(d) ? { settled: true } : {}) });
    }
    for (let b = st.before; b; b = b.before) for (const f of b.findings) {
      const its = discussions.filter((d) => d.path === (f.general ? undefined : f.path) && d.notes[0] && sameComment(plainBody(d.notes[0].body), f.body));
      if (f.state === 'published' && (!its.length || (f.general && !its.every(settled)))) await say(b.sha, { path: f.path, line: f.line, body: f.body, ...(its[0] ? talkOf(its[0]) : unread && f.unsure ? { asked: true } : {}) });
    }
    const standing = earlier.filter((x) => !x.settled);
    let ids = 0;
    const gone: Gone = [];
    const onComment = (rc: ReviewComment, own?: boolean): ReturnType<ReviewRunRequest['onComment']> => {
      const f = byPath.get(rc.path) ?? files.find((x) => x.path.endsWith(`/${rc.path}`) || rc.path.endsWith(`/${x.path}`));
      if (!f) return { ok: false, message: `${rc.path} is not a file of this merge request. Its files: ${files.slice(0, 30).map((x) => x.path).join(', ')}. Put the comment on the changed line that causes the problem and name the other place in the text.` };
      if (f.status === 'deleted' || f.binary) return { ok: false, message: `${f.path} is ${f.binary ? 'a binary file' : 'deleted by this merge request'}: there is no line to comment on. Say it in the summary.` };
      const at = anchor(f, rc.line);
      if (!at) return { ok: false, message: `Line ${rc.line} of ${f.path} is not part of the change. The lines the merge request shows in this file: ${changedRanges(f) || 'none'}. Put the comment on the changed line that causes the problem (and name line ${rc.line} in the text), or say it in the summary.` };
      const text = rc.suggestion ? fileText(join(dir, f.path)) : undefined;
      const { suggestion, without, also } = together(fixFor(rc, at, (n) => f.lines.get(at.line + n)?.text, text), { path: f.path, line: at.line, fix: rc.suggestion ?? '' }, gone, st.findings.filter((x) => x.state === 'draft' && !x.suggestionEdited), text);
      const placed = { path: f.path, line: at.line, body: rc.comment };
      const had = repeated(st.findings, placed, own);
      // (one that is left out stays in the comment, as code to read – not the line as it is)
      const body = without && rc.suggestion && !sameLine(rc.suggestion, at.text) ? withCode(rc.comment, rc.suggestion) : rc.comment;
      const left = without ? ` Its suggestion was left out: ${without}.${also}` : '';
      // (the same comment once more, after a suggestion that was left out: with one that can be taken, or with none)
      const bare = had && !rc.suggestion ? withoutCode(had.body, rc.comment) : undefined;
      if (had && (suggestion || without || bare) && had.suggestion === undefined && had.state === 'draft') {
        had.body = bare ?? body;
        if (suggestion) had.suggestion = suggestion;
        this.save(st);
        if (suggestion || bare) return { ok: true, id: had.id, message: `Taken: ${suggestion ? 'the suggestion for ' : ''}${f.path}:${at.line}${bare ? ', without a suggestion' : ''}.` };
      }
      if (had) return { ok: false, there: true, message: `You already gave this comment on this line.${left}` };
      if (repeated(standing, placed, own)) {
        // (not every agent is told: the person sees it under the draft)
        if (!repeated(st.leftOut ?? [], placed, own)) st.leftOut = [...(st.leftOut ?? []), { ...placed, severity: rc.severity, why: saidThere(this.language(), `${f.path}:${at.line}`) }];
        this.save(st);
        return { ok: false, there: `${f.path}:${at.line}`, message: 'This was already said in the review before; it is still on the merge request.' };
      }
      const fid = `f${++ids}`;
      st.findings.push({
        id: fid,
        path: f.path,
        oldPath: f.oldPath,
        line: at.line,
        ...(at.old !== undefined ? { oldLine: at.old } : {}),
        ...(at.line !== rc.line ? { asked: rc.line } : {}),
        severity: rc.severity,
        body,
        ...(suggestion ? { suggestion } : {}),
        code: excerpt(f, at.line),
        state: 'draft',
      });
      this.save(st);
      return { ok: true, id: fid, message: `Taken: ${f.path}:${at.line}${at.line !== rc.line ? ` (line ${rc.line} is not in the change; the comment stands on the nearest line of it)` : ''}.${left}` };
    };

    show('reviewing');
    const r = await this.deps.review({
      root: dir,
      role,
      intro,
      files: focus,
      before: textBefore(dir, st.since ?? base, signal),
      label: `review:${st.id}`,
      ...(st.use ? { agent: st.use } : {}),
      ...(st.useModel ? { model: st.useModel } : {}),
      onModel: (m) => {
        st.useModel = st.movedTo = m;
        this.save(st);
      },
      language: this.language(),
      said: earlier,
      onComment,
      onVerdict: (fid, v) => {
        const out = judge(st, fid, v);
        if (out?.suggestion) goWith({ path: out.path, line: out.line, fix: out.suggestion }, gone, st.findings.filter((x) => x.state === 'draft' && !x.suggestionEdited), fileText(join(dir, out.path)));
        this.save(st);
      },
      onPhase: show,
      signal,
      onEvent: track,
      onUnseen: (text) => {
        if (st.unseen === text) return;
        st.unseen = text;
        this.save(st);
      },
      onStep: (text) => {
        st.activity = [...(st.activity ?? []), text].slice(-6);
        st.steps = (st.steps ?? 0) + 1;
        this.deps.changed('reviews', st.id, 400);
      },
      onNow: (now) => {
        st.now = now;
        this.deps.changed('reviews', st.id, 400, true);
      },
    });
    signal.throwIfAborted();
    st.model = r.model;
    if (r.agent) st.agent = r.agent;
    st.summary = r.summary;
    if (r.gaps?.length) st.gaps = r.gaps;
    if (r.status === 'done') {
      st.status = 'draft';
      st.before = lastPublished(st.before);
    } else if (st.findings.length) {
      // it did not come to its end, but what it found is real
      st.status = 'draft';
      st.error = `the reviewer did not finish (${r.error || r.status}) – the findings so far are kept`;
    } else {
      st.status = 'failed';
      st.error = r.error || `the reviewer ended ${r.status}`;
    }
  }

  /** Change a draft finding, or take it out. */
  edit(id: string, fid: string, change: { body?: string; suggestion?: string | null; severity?: Severity; remove?: boolean }): ReviewState {
    const st = this.editable(id);
    const f = st.findings.find((x) => x.id === fid);
    if (!f) throw new Error('no such finding');
    if (f.state === 'published') throw new Error('this comment is already on the merge request – change it there');
    if (change.remove) {
      st.findings = st.findings.filter((x) => x.id !== fid);
      if (f.sending) st.takenOut = [...(st.takenOut ?? []), f];
    }
    else {
      if (typeof change.body === 'string') {
        if (!change.body.trim()) throw new Error('an empty comment – take it out instead');
        f.body = change.body.trim();
      }
      if (change.suggestion === null || change.suggestion === '') delete f.suggestion;
      else if (typeof change.suggestion === 'string' && change.suggestion.replace(/\s+$/, '') !== f.suggestion) {
        f.suggestion = change.suggestion.replace(/\s+$/, '');
        f.suggestionEdited = true;
      }
      if (change.severity) f.severity = change.severity;
      if (f.state === 'failed') {
        f.state = 'draft';
        delete f.error;
      }
    }
    this.save(st);
    return st;
  }

  /** The closing word of a draft, as the user wants it. */
  setSummary(id: string, summary: string): ReviewState {
    const st = this.editable(id);
    if (st.summaryPublished) throw new Error('the summary is already on the merge request');
    st.summary = summary.trim();
    this.save(st);
    return st;
  }

  /** The person has put right on the merge request what had got there before they changed it here (`byHand`). */
  byHandDone(id: string): ReviewState {
    const st = this.editable(id);
    delete st.byHand;
    this.save(st);
    return st;
  }

  private notPublishing(id: string): void {
    if (this.publishing.has(id)) throw new Error('the comments of this review are being sent – wait for it or stop it');
  }

  private editable(id: string): ReviewState {
    if (this.running.has(id)) throw new Error('the review still runs – wait for it or stop it');
    this.notPublishing(id);
    const st = this.state(id);
    if (!st) throw new Error('no review of this merge request');
    return st;
  }

  /** Throw a draft away (what is already on the merge request stays there): the review before it is the current one again. */
  discard(id: string): { ok: boolean } {
    const st = this.editable(id);
    const kept = st.findings.filter((f) => f.state === 'published');
    if (kept.length || st.summaryPublished) {
      const { before, error: _e, newer: _n, ...rest } = st;
      const there: ReviewState = { ...rest, findings: kept, status: 'published' };
      // (what got to the merge request is the last published review now, also behind the draft that comes back)
      this.save(before && before.status !== 'published' ? comeBack(behind(before, there), st) : there);
    } else if (st.before) {
      this.save(comeBack(st.before, st));
    } else {
      rmSync(this.file(id), { force: true });
      this.deps.changed('reviews', id);
    }
    return { ok: true };
  }

  /** Put a draft on the merge request: each finding on its line, then the closing note. Stop ends it: what is not sent stays in the draft. */
  async publish(id: string): Promise<ReviewState> {
    const st = this.editable(id);
    if (isEmpty(st)) throw new Error('this review found nothing to publish – run it again');
    try {
      await this.publishState(st);
    } finally {
      // also when the server failed in the middle: what was sent, and what was not, is kept
      this.save(st);
    }
    return st;
  }

  private readonly publishing = new Map<string, { ctl: AbortController; done: Promise<void> }>();

  /** `stop`: no further comment is sent once it aborts – the one that is being sent may still get there */
  private async publishState(st: ReviewState, stop?: AbortSignal): Promise<void> {
    const ctl = new AbortController();
    const onStop = () => ctl.abort(stop!.reason);
    if (stop?.aborted) onStop();
    else stop?.addEventListener('abort', onStop, { once: true });
    const done = this.sendAll(st, ctl.signal).finally(() => {
      stop?.removeEventListener('abort', onStop);
      this.publishing.delete(st.id);
    });
    this.publishing.set(st.id, { ctl, done });
    this.deps.changed('reviews', st.id);
    return done;
  }

  /**
   * One request that writes on the merge request. What it writes is kept before (`sending`), and let go once the server
   * has answered: a stop, a time limit or the app's end can come when it has the comment and did not say so yet – the
   * next time what is there is looked at first, and nothing is written twice.
   */
  private async ask(st: ReviewState, of: { sending?: Sent }, what: Sent, send: () => Promise<unknown>, stop: AbortSignal): Promise<void> {
    of.sending = { ...what, at: Date.now() };
    this.save(st);
    try {
      await send();
    } catch (e) {
      const code = e instanceof GitLabError ? (e.status ?? 0) : undefined;
      // (it said no)
      if (code !== undefined && code < 500) delete of.sending;
      // the server itself failed: it does not go on with it. A gateway that gave up on it, a connection that was cut, a
      // time limit say nothing of that: it may write it still, from now on as after a stop
      else if (code === 500 || code === 501) delete of.sending.at;
      else if (!stop.aborted) of.sending.at = Date.now();
      throw e;
    }
    delete of.sending;
  }

  private async sendAll(st: ReviewState, stop: AbortSignal): Promise<void> {
    const c = this.client();
    const until = abortLater(stop, SENT_MS);
    const language = this.language();
    // the commits the comments are placed between: as of now when the server still has the reviewed head
    let refs = st.refs;
    const isOpen = () => !!st.closing?.sending || !!st.takenOut?.length || st.findings.some((f) => f.sending);
    const isSent = () => st.findings.filter((f) => f.state === 'published').length;
    // how many comments there are without Kurultay's of this review: the list follows from that, without a round to the server
    const inList = this.mrOf(st.id);
    const others = (all: number) => all - isSent() - Number(!!st.summaryPublished);
    let comments = inList && others(this.comments(inList));
    const talk = this.talk.get(st.id);
    const [now, read] = await Promise.all([
      c.detail(st.projectId, st.iid, stop).catch(() => undefined),
      isOpen() ? undefined : talk && !talk.error ? talk.items : c.discussions(st.projectId, st.iid, stop).catch(() => undefined),
    ]);
    if (read && read !== talk?.items) comments = others(read.flatMap((d) => d.notes).length);
    if (now?.diffRefs && now.diffRefs.head_sha === st.sha) refs = now.diffRefs;
    if (!refs) throw new Error('the review has no commits to place its comments on – run it again');
    const closing = (st.closing ??= {});
    let there = read;
    let earlier = '';
    if (!stop.aborted && isOpen()) {
      try {
        ({ there, earlier } = await this.lookWhatArrived(st, c, stop));
        // (what arrived after all is among them)
        comments = others(there.flatMap((d) => d.notes).length);
      } catch (e) {
        if (!stop.aborted) throw new Error(`it is not known whether the last comment got to the merge request – nothing is sent before that can be read (${errorMessage(e)})`);
      }
    }
    // (`path`: on a line of that file. What says the same there already is not taken for this one later)
    const sent = (body: string, was: Sent['was'], path?: string): Sent => ({ body, was, ...(path ? {} : { general: true as const }), ...(there ? { had: there.filter((d) => d.path === path && says(d, body)).map((d) => d.id) } : {}) });
    const made = (f: Finding): Sent['was'] => ({ severity: f.severity, body: f.body, suggestion: f.suggestion });
    for (const f of st.findings) {
      if (f.state === 'published') continue;
      if (stop.aborted) break;
      try {
        const body = commentBody(f, language, undefined, this.kind());
        await this.ask(st, f, sent(body, made(f), f.path), () => c.commentOnLine(st.projectId, st.iid, { body, refs, path: f.path, oldPath: f.oldPath, line: f.line, oldLine: f.oldLine, text: f.code?.find((l) => l.line === f.line)?.text }, until), stop);
        f.state = 'published';
        delete f.error;
      } catch (e) {
        f.state = 'failed';
        f.error = e instanceof GitLabError ? errorMessage(e) : connectionText(errorMessage(e));
        // the server does not take the line (the branch moved on, or it folds the line away): the comment still reaches the author
        if (e instanceof GitLabError && (e.status === 400 || e.status === 422 || e.status === 404) && !stop.aborted) {
          const body = commentBody(f, language, `${f.path}:${f.line}`);
          try {
            await this.ask(st, f, sent(body, made(f)), () => c.comment(st.projectId, st.iid, body, until), stop);
            f.state = 'published';
            f.general = true;
            delete f.error;
          } catch (e2) {
            f.error = e2 instanceof GitLabError ? errorMessage(e2) : connectionText(errorMessage(e2));
          }
        }
        // (stopped while it was on its way: it did not fail)
        if (stop.aborted && f.state === 'failed') {
          f.state = 'draft';
          delete f.error;
        }
      }
      // (what was sent is on the disk at once: the app may close before the last one)
      this.save(st);
    }
    let noWord: { e: unknown } | undefined;
    if (!stop.aborted && !st.summaryPublished) {
      const body = summaryBody(st, language);
      try {
        await this.ask(st, closing, sent(body, { body: st.summary }), () => c.comment(st.projectId, st.iid, body, until), stop);
        st.summaryPublished = true;
      } catch (e) {
        if (!stop.aborted) noWord = { e };
      }
    }
    if (!closing.sending) delete st.closing;
    const done = isSent();
    const n = st.findings.length;
    this.forget(st.id);
    const mr = this.mrOf(st.id);
    if (mr && comments !== undefined) {
      this.count(st.id, { ...this.onServer.get(st.id), notes: mr.userNotes, read: comments + done + Number(!!st.summaryPublished) });
      this.keepCounts();
    }
    if (noWord) throw noWord.e;
    const said = (text?: string) => [text, earlier].filter(Boolean).join('; ') || undefined;
    const rest = !st.summaryPublished || done < n;
    if (stop.aborted && (rest || isOpen())) {
      st.status = 'draft';
      const by = errorMessage(stop.reason) === CLOSED ? CLOSED : 'stopped by you';
      st.error = said(!rest ? `${by} – ${plural(st.takenOut!.length, 'comment')} you took out may have got there: look again` : `${by} – ${n && done ? `${done} of ${plural(n, 'comment')} sent` : 'nothing was sent'}${isOpen() ? `, ${done < n ? 'one' : 'the summary'} may have got there` : ''}; Publish ${isOpen() ? 'looks first, and ' : ''}sends ${done || isOpen() ? 'the rest' : n ? 'them' : 'the summary'}`);
      return;
    }
    const failed = st.findings.filter((f) => f.state === 'failed').length;
    st.status = failed ? 'draft' : 'published';
    if (!failed) {
      delete st.before;
      delete st.newer;
    }
    st.error = said(failed ? `${failed} comment(s) could not be sent – Publish tries them again` : undefined);
  }

  /**
   * What was sent and got no answer: what of it is on the merge request after all is published, with the words it has
   * there (`earlier`: it was changed here since). (It cannot be read: an error – nothing is sent twice.)
   */
  private async lookWhatArrived(st: ReviewState, c: MrApi, stop: AbortSignal): Promise<{ there: MrDiscussion[]; earlier: string }> {
    const late = this.deps.lateMs ?? LATE_MS;
    const changed = { comments: 0, summary: 0, removed: 0 };
    const all = () => [st.closing, ...st.findings, ...(st.takenOut ?? [])];
    let there: MrDiscussion[];
    for (;;) {
      there = await c.discussions(st.projectId, st.iid, stop);
      this.arrived(st, there, changed);
      // (a server that is slow goes on when nobody waits any more: not sent again as long as it may still write it)
      const wait = Math.max(0, ...all().map((x) => (x?.sending?.at ?? 0) + late - Date.now()));
      if (!wait) break;
      await sleep(Math.min(wait, late / 10), stop);
    }
    for (const x of all()) delete x?.sending;
    delete st.takenOut;
    this.save(st);
    const what = [...(changed.comments ? [plural(changed.comments, 'comment')] : []), ...(changed.summary ? ['the summary'] : [])].join(' and ');
    const it = changed.comments + changed.summary > 1 ? 'them' : 'it';
    return { there, earlier: [
      what && `${what} got to the merge request before you changed ${it} – change ${it} there (your words are kept here)`,
      changed.removed && `${plural(changed.removed, 'comment')} you took out got to the merge request – delete ${changed.removed > 1 ? 'them' : 'it'} there`,
    ].filter(Boolean).join('; ') };
  }

  /** Which of the comments sent are there. Each discussion is one of them only: those known to be there take theirs first. */
  private arrived(st: ReviewState, there: MrDiscussion[], changed: { comments: number; summary: number; removed: number }): void {
    const language = this.language();
    const taken = new Map<Finding, string>();
    const ours = [...st.findings.filter((f) => f.state === 'published'), ...st.findings.filter((f) => f.state !== 'published' && f.sending), ...(st.takenOut ?? [])];
    const byHand = (at: string, text?: string) => (st.byHand = [...(st.byHand ?? []), { at, ...(text ? { text } : {}) }]);
    // on its own line first; on another one (the branch went on, and the server moved it) only when it is known what was there before
    for (const line of [true, false]) {
      for (const f of ours) {
        const s = f.sending ?? { body: commentBody(f, language, f.general ? `${f.path}:${f.line}` : undefined, this.kind()), general: f.general, had: [] };
        if (taken.has(f) || (!line && !s.had)) continue;
        const ids = [...taken.values(), ...(s.had ?? [])];
        const d = there.find((x) => !ids.includes(x.id) && x.path === (s.general ? undefined : f.path) && (!line || s.general || x.line === f.line) && says(x, s.body));
        if (d) taken.set(f, d.id);
      }
    }
    for (const f of taken.keys()) {
      if (!f.sending) continue;
      const at = `${f.path}:${f.line}`;
      if (st.takenOut?.includes(f)) {
        changed.removed++;
        byHand(at);
        st.takenOut = st.takenOut.filter((x) => x !== f);
        continue;
      }
      const { was, general } = f.sending;
      if (was.body !== f.body || was.severity !== f.severity || was.suggestion !== f.suggestion) {
        changed.comments++;
        byHand(at, commentBody(f, language, general ? at : undefined, this.kind()));
      }
      Object.assign(f, was, { state: 'published' }, general ? { general } : {});
      delete f.sending;
      delete f.error;
    }
    const s = st.closing?.sending;
    if (s && there.some((d) => !d.path && !s.had?.includes(d.id) && says(d, s.body))) {
      if (s.was.body !== st.summary) {
        changed.summary++;
        byHand('the summary', st.summary);
      }
      st.summary = s.was.body;
      st.summaryPublished = true;
      delete st.closing!.sending;
    }
  }

  /** The app closes: running reviews stop, and what is being published; what they found stays a draft. */
  async dispose(): Promise<void> {
    this.closing = true;
    const all = [...this.running.values(), ...this.publishing.values()];
    for (const r of all) r.ctl.abort(new Error(CLOSED));
    await Promise.all(all.map((r) => r.done.catch(() => undefined)));
  }
}

export type { FileDiff };
