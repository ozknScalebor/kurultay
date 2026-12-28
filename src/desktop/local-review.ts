import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { NO_INDEX_WRITES } from '../util/git-env.js';
import { gitProcess } from '../util/git-process.js';
import { mainRemote } from '../util/git-remote.js';
import { covers, fixFor, indented, reach, sameLine, type ReviewComment } from '../review/comment.js';
import type { App } from '../app.js';
import { type KurultayConfig, stateDirFor } from '../config.js';
import { anchor, changedRanges, excerpt, parseDiff, type FileDiff } from '../review/diff.js';
import { decodeLines, decodeText, encodeText, type TextEncodingName } from '../util/encoding.js';
import { detectLanguages, type ChangeLanguage } from '../review/language.js';
import { applicable, chooseSkills, reviewSkills, skillsSection } from '../review/skills.js';
import { SkillRegistry } from '../skills/skills.js';
import { abortable, errorMessage, orKnown, SCREEN_MS, sleep } from '../util/async.js';
import { EventBus, type KEvent } from '../util/events.js';
import type { AgentId } from '../agents/specs.js';
import { reviewLanguage, writeIn, type ReviewLanguage, type ReviewRunner, type ReviewRunRequest } from './review-agent.js';
import type { ReviewNow } from './review-now.js';
import { fileText, goWith, judge, refit, repeated, rulesBudget, textBefore, together, withCode, withoutCode, type Gone, type LeftOut } from './review-shared.js';
import type { Severity } from './reviews.js';
import { replaceFile } from '../util/replace-file.js';

/**
 * A review of a project open in the app, on this computer – no GitLab: what is not committed yet,
 * or the branch against a target branch. The reviewer reads the project in its folder and cannot
 * change it; its findings stay here, under the lines of the change. A finding with a fix is applied
 * to the file with one click (Apply, or Apply all), and every applied fix can be put back
 * (Discard); one without a fix goes to the agent, which weighs it first. Both go on in the project, in the
 * conversation that made the change (one of the review's own when the person made it by hand) – the same folder,
 * the same branch – and are committed and pushed there as any work. Once every finding was applied, fixed or
 * skipped and all of it is on the server, the review is done and goes.
 */

export type LocalScope = { kind: 'uncommitted' } | { kind: 'branch'; target: string };

export interface LocalFinding {
  id: string;
  path: string;
  /** the line of the file the finding stands on now (it moves when a fix above it changes the line count) */
  line: number;
  /** the line at the time of the review */
  reviewedLine: number;
  /** the text of that line at the time of the review: a fix is applied only while it is still there */
  text: string;
  severity: Severity;
  body: string;
  suggestion?: string;
  code: Array<{ line: number; kind: 'add' | 'context'; text: string }>;
  /** a second look could not tell whether it is a problem: shown apart, not applied with the others */
  unsure?: true;
  /** open; applied (its fix is in the file); sent (to the agent of a session); skipped (the person leaves it) */
  state: 'open' | 'applied' | 'sent' | 'skipped';
  session?: string;
  /** when it went to the agent: changes the agent made since then are its fix */
  sentAt?: string;
}

/** A line of the change as the screen shows it: both line numbers, or a hunk's head. */
export interface Row {
  kind: 'add' | 'del' | 'ctx' | 'hunk';
  old?: number;
  line?: number;
  text: string;
}

export interface LocalFile {
  path: string;
  oldPath: string;
  status: FileDiff['status'];
  binary: boolean;
  added: number;
  removed: number;
  rows: Row[];
  /** rows left out of a long file */
  cut?: number;
}

export interface LocalReviewState {
  root: string;
  scope: LocalScope;
  /** the branch and the commit reviewed */
  branch: string;
  head: string;
  /** the commit the change is measured from (HEAD, or where the branch left the target) */
  base: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  startedAt: string;
  endedAt?: string;
  phase?: string;
  activity?: string[];
  /** what the reviewer waits for now (while it runs) */
  now?: ReviewNow;
  /** the agent chosen for this one review (none: the one of Settings › Agents) */
  use?: AgentId;
  /** the model chosen for this review (a model name); none: the best one */
  useModel?: string;
  /** the model the person went on with when the first did not answer: the next review of it starts with it */
  movedTo?: string;
  /** the agent that reviewed (its name and version) */
  agent?: string;
  steps?: number;
  model?: string;
  languages: ChangeLanguage[];
  skills: Array<{ name: string; builtin: boolean; source: string }>;
  files: LocalFile[];
  added: number;
  removed: number;
  findings: LocalFinding[];
  summary?: string;
  /** what was not looked at, and why */
  gaps?: string[];
  /** what the second look took out, and why: for the person, never published */
  leftOut?: LeftOut[];
  /** pictures of the person's notes that the model did not get, and why (stays on this computer) */
  unseen?: string;
  error?: string;
  /** what the applied fixes changed, file by file: the content before the first fix and after the last (and the file's encoding) */
  applied?: Record<string, { before: string; after: string; encoding?: TextEncodingName }>;
  /** the conversation its findings are worked on in (what was applied, what went to the agent) */
  session?: string;
}

export interface LocalProject {
  root: string;
  name: string;
  git: boolean;
  branch?: string;
  /** files git lists as changed or new */
  changed: number;
  branches: string[];
  /** the branch a "this branch against …" review compares with first */
  target?: string;
  review?: { status: LocalReviewState['status']; findings: number; open: number; at: string };
  running: boolean;
  /** Stop was pressed: it ends now */
  stopping?: boolean;
  /** git has not said anything of it yet */
  reading?: true;
  /** why what git said is not newer */
  error?: string;
}

/** (`from`: the remote its works go to, by name and address – not for the window) */
type GitSide = Pick<LocalProject, 'git' | 'branch' | 'changed' | 'branches' | 'target' | 'reading' | 'error'> & { from?: { remote: string; url: string } };

export interface LocalReviewsDeps {
  config(): KurultayConfig;
  openProject(root: string, bus: EventBus): Promise<App>;
  /** the review itself: a bundled agent reads the project and gives its findings */
  review: ReviewRunner;
  /** `live`: only what it waits for at the moment is another thing – no list shows that */
  changed(topic: string, id?: string, delay?: number, live?: boolean): void;
  track(owner: string, label: string): (e: KEvent) => void;
  endUsage(owner: string): void;
  notTesting(what: string): void;
  /** the projects open in the app */
  projects(): string[];
  /** a session works in this folder now (its agent writes there) */
  busy(root: string): boolean;
  /** a finding for the agent to weigh: to the session given (when it is still there) or a new one; its id */
  toAgent(root: string, text: string, session?: string): { id: string };
  /** what was applied (or put back) is written in the conversation of the review: the session given, or a new one; its id */
  tell(root: string, o: { title: string; text: string; answer: string; note: string }, session?: string): { id: string };
  /** the agent of a session changed files after that time */
  fixedSince(session: string, at: string): boolean;
  /** the branch the open merge request of this branch goes into (none: there is none, or the server has not said it yet); `usual`: where works go here */
  requestInto?(root: string, branch: string, url: string, usual?: string): string | undefined;
  /** how long a look of git at a project may take (default LOOK_MS) */
  lookMs?: number;
  /** … and its count of what changed there (default COUNT_MS) */
  countMs?: number;
  /**
   * the conversation the findings go to: the last one of the folder whose agent changed one of these files after the
   * commit the change is measured from did – made by hand: that of the review before (`had`), when it goes on; its id
   */
  madeIn(root: string, files: string[], base: string, had?: string, stop?: AbortSignal): Promise<string | undefined>;
}

/** the tree of an empty repository */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MAX_ROWS = 6000;

export async function git(root: string, args: string[], env: NodeJS.ProcessEnv = {}, signal?: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
  // (the line ends as the person's own git has them – core.autocrlf –, or a file it writes with CRLF would be changed from
  // its first line to its last; core.safecrlf: that is no reason to refuse a file)
  const r = await gitProcess(['-c', 'core.quotepath=false', '-c', 'core.safecrlf=false', ...args], { cwd: root, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...NO_INDEX_WRITES, ...env }, maxBuffer: 256 * 1024 * 1024, signal });
  // the output as bytes: a diff holds lines of files in UTF-8 and of older ones in Windows-1254, each decoded as it is
  return { code: r.code, stdout: decodeLines(r.stdout), stderr: r.stderr.length ? decodeLines(r.stderr) : String(r.err?.message ?? '') };
}

/** The rows of a file's diff: both line numbers beside every line, the hunks' heads between them. */
export function rowsOf(f: FileDiff, max = MAX_ROWS): { rows: Row[]; cut: number } {
  const rows: Row[] = [];
  let cut = 0;
  let o = 0;
  let n = 0;
  let inHunk = false;
  for (const r of f.text.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(r);
    let row: Row | undefined;
    if (h) {
      o = Number(h[1]);
      n = Number(h[2]);
      inHunk = true;
      row = { kind: 'hunk', text: r };
    } else if (!inHunk || r.startsWith('\\')) continue;
    else if (r.startsWith('+')) row = { kind: 'add', line: n++, text: r.slice(1) };
    else if (r.startsWith('-')) row = { kind: 'del', old: o++, text: r.slice(1) };
    else if (r.startsWith(' ') || r === '') row = { kind: 'ctx', old: o++, line: n++, text: r.slice(1) };
    if (!row) continue;
    if (rows.length >= max) cut++;
    else rows.push(row);
  }
  return { rows, cut };
}

/**
 * A fix put in a file's text: the line `line` (1-based) is replaced by the fix's lines, while that
 * line still reads `expect` (spaces at the end and a CR do not count); an empty fix takes it out.
 * The file's line ends stay as they are. Undefined when the line is not there any more.
 */
export function replaceLine(content: string, line: number, expect: string, fix: string): string | undefined {
  const lines = content.split('\n');
  const i = line - 1;
  if (i < 0 || i >= lines.length || (i === lines.length - 1 && lines[i] === '' && content.endsWith('\n'))) return undefined;
  const norm = (s: string) => s.replace(/\r$/, '').replace(/\s+$/, '');
  if (norm(lines[i]!) !== norm(expect)) return undefined;
  const crlf = lines[i]!.endsWith('\r') || (lines.length > 1 && lines.slice(0, -1).every((l) => l.endsWith('\r')) && lines.length - 1 > 0);
  const eol = crlf ? '\r' : '';
  // an empty fix takes the line out (as GitLab's empty suggestion does)
  // (the last line of a file that ends without a line end has none)
  const last = i === lines.length - 1;
  const put = fix === '' ? [] : fix.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').map((l, k, all) => (last && k === all.length - 1 ? l : `${l}${eol}`));
  lines.splice(i, 1, ...put);
  return lines.join('\n');
}

/** a finding in one line of a list */
const firstLine = (s: string) => {
  const l = s.trim().split('\n')[0]!.trim();
  return l.length > 160 ? `${l.slice(0, 159)}…` : l;
};

const fixLines = (fix: string) => fix === '' ? 0 : fix.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;

const ROLE = (language: ReviewLanguage, what: string) => `You review a change in a project on the user's computer (${what}); you do not change it. You cannot change files, and you do not build or run the project here: you read.

How to work:
1. Read the whole change below.
2. Read the changed methods whole, not only their changed lines. They are given with the change, with the outline of their class and the places that use them; what else you need to know, open – only the lines that answer your question.
3. Give each real problem as soon as you are sure of it. Line numbers are the numbers in front of the diff's lines (the file as it is now). Give a suggestion only when the fix is short and certain: the user can apply it with one click.

Rules:
- Comment only on what this change changes, and only on what you have checked in the code. If you are not sure, read on until you are – or leave it out.
- Removed lines count too: a check, a call or a case that is gone and was needed.
- No comments on formatting or on taste, none that only describe the code, no praise.
- A change with nothing wrong gets no comments; say so in the closing word.
- ${writeIn(language)}`;

const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return !!r && !r.startsWith('..') && !resolve(root, r).startsWith(`${resolve(root)}${sep}..`);
};

/** one look of git at a project (`again`: asked for once more while it was open) */
interface Look {
  at: number;
  running: boolean;
  open: boolean;
  /** it was asked for while this look was on its way already: once more after it */
  again?: true;
  git: Promise<GitSide>;
}
/** git that says nothing of a folder for this long is ended: the next look asks it anew (the drive may be back) */
const LOOK_MS = 30_000;
/** … and the count of what changed in it, which reads the whole folder (a large one, a network drive) */
const COUNT_MS = 5 * 60_000;
/** how long a screen waits for the first look, with nothing to show before it */
const FIRST_MS = 5000;

export class LocalReviews {
  private readonly running = new Map<string, { ctl: AbortController; done: Promise<void>; state: LocalReviewState }>();
  private closing = false;

  constructor(private readonly deps: LocalReviewsDeps) {}

  private file(root: string): string {
    return join(stateDirFor(root), 'local-review.json');
  }

  /** what is asked of a review for every look at its conversation, without reading its file: its diff may be megabytes */
  private readonly marks = new Map<string, Pick<LocalReviewState, 'session' | 'status' | 'startedAt' | 'findings'> | undefined>();

  private mark(key: string, st: LocalReviewState | undefined): void {
    this.marks.set(key, st && { session: st.session, status: st.status, startedAt: st.startedAt, findings: st.findings.map((f) => ({ ...f, code: [], body: '' })) });
  }

  private save(st: LocalReviewState): void {
    this.mark(st.root, st);
    const f = this.file(st.root);
    mkdirSync(join(f, '..'), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(st));
    replaceFile(tmp, f);
    this.deps.changed('local-review', st.root, 150);
  }

  /** The review of a project: the running one, else the last one kept. */
  state(root: string): LocalReviewState | undefined {
    const key = resolve(root);
    const live = this.running.get(key)?.state;
    if (live) return live;
    try {
      const st = JSON.parse(readFileSync(this.file(key), 'utf8')) as LocalReviewState;
      if (st.status === 'running') {
        st.status = st.findings.length ? 'stopped' : 'failed';
        st.error = 'Kurultay was closed while the review ran';
        st.phase = undefined;
      }
      const kept = st.findings.filter((f) => f.state !== 'applied');
      for (const f of kept) {
        const fix = f.suggestion;
        const text = fix ? fileText(join(st.root, f.path)) : undefined;
        refit(f, f.text, text);
        if (fix && !f.suggestion) goWith({ path: f.path, line: f.line, fix }, [], kept, text);
      }
      return st;
    } catch {
      return undefined;
    }
  }

  isRunning(root: string): boolean {
    return this.running.has(resolve(root));
  }

  /** The local reviews that run now, for the list of all work: known here, git is not asked. */
  now(): Array<{ root: string; name: string; scope: LocalScope; branch: string; startedAt: string }> {
    return [...this.running.values()].map(({ state: s }) => ({ root: s.root, name: basename(s.root), scope: s.scope, branch: s.branch, startedAt: s.startedAt }));
  }

  /** The projects open in the app, each with its branch and how many files git lists as changed. */
  async list(): Promise<LocalProject[]> {
    const roots = [...new Set(this.deps.projects().map((p) => resolve(p)))];
    return Promise.all(roots.map((root) => this.project(root)));
  }

  async project(root: string): Promise<LocalProject> {
    const key = resolve(root);
    const live = this.running.get(key)?.state;
    const had = this.looks.get(key);
    let look = had;
    // while its review runs the screen reads it several times a second: git is asked every few seconds then (each
    // look starts five git processes and reads the whole work tree)
    if (had && live && had.running && Date.now() - had.at < 5000) look = had;
    // git that does not come back (a network drive, a huge folder): not one more beside it – the next look follows it
    else if (had?.open && Date.now() - had.at > SCREEN_MS) had.again = true;
    else look = this.look(key, !!live);
    const known = this.sides.get(key)?.side;
    const nothing: GitSide = { git: true, ...(live?.branch ? { branch: live.branch } : {}), changed: 0, branches: [], reading: true };
    const { from, ...side } = await orKnown(look!.git, known ?? nothing, known || live ? SCREEN_MS : FIRST_MS, () => this.deps.changed('local-review', key));
    // (its merge request says what the branch is compared with – not the branch works go into here usually)
    const into = from && side.branch ? this.deps.requestInto?.(key, side.branch, from.url, side.target?.replace(`${from.remote}/`, '')) : undefined;
    const target = into && [`${from!.remote}/${into}`, into].find((b) => side.branches.includes(b));
    return { ...side, ...(target ? { target } : {}), ...this.own(key) };
  }

  /** what git said of a project last (and when it was asked): shown while it is asked again */
  private readonly sides = new Map<string, { at: number; side: GitSide }>();
  private readonly looks = new Map<string, Look>();

  /** `tell`: nobody waits for it – what it finds is told when it is news */
  private look(key: string, running: boolean, tell = false): Look {
    const [limit, countMs] = [this.deps.lookMs ?? LOOK_MS, this.deps.countMs ?? COUNT_MS];
    const late = (ms: number) => ({ error: `git did not answer in ${Math.round(ms / 1000)} s` });
    const at = Date.now();
    // (what can go wrong is only the time)
    const answer = this.gitOf(key, AbortSignal.timeout(limit)).then(async ({ count, ...side }): Promise<GitSide> => {
      if (!count) return side;
      const known = this.sides.get(key)?.side;
      const had = { ...side, changed: known?.changed ?? 0 };
      const counted = count(AbortSignal.timeout(countMs)).catch(() => undefined);
      // the branches are known at once: a review against one of them does not wait until a large folder is read
      if (!(await Promise.race([counted.then(() => true), sleep(SCREEN_MS).then(() => false)]))) {
        const early: GitSide = { ...had, ...(!known || known.reading ? { reading: true as const } : {}), ...(known?.error ? { error: known.error } : {}) };
        if (JSON.stringify(early) !== JSON.stringify(known)) {
          this.sides.set(key, { at, side: early });
          this.deps.changed('local-review', key);
        }
      }
      const changed = await counted;
      return changed === undefined ? { ...had, ...late(countMs) } : { ...side, changed };
    }).catch((): GitSide => ({ ...(this.sides.get(key)?.side ?? { git: true, changed: 0, branches: [] }), ...late(limit) }));
    const l: Look = { at, running, open: true, git: answer };
    this.looks.set(key, l);
    void answer.then((side) => {
      l.open = false;
      const had = this.sides.get(key);
      if (!had || had.at <= l.at) this.sides.set(key, { at: l.at, side });
      if (l.again) this.look(key, this.running.has(key), true);
      if (tell && JSON.stringify(side) !== JSON.stringify(had?.side)) this.deps.changed('local-review', key);
    });
    return l;
  }

  /** what Kurultay itself knows of a project: its review */
  private own(key: string): Omit<LocalProject, keyof GitSide> {
    const st = this.state(key);
    const review = st ? { status: st.status, findings: st.findings.length, open: st.findings.filter((f) => f.state === 'open').length, at: st.endedAt ?? st.startedAt } : undefined;
    return { root: key, name: basename(key), running: this.running.has(key), ...(this.stopping(key) ? { stopping: true } : {}), ...(review ? { review } : {}) };
  }

  /** what git says of it; `count`: how many files changed (it reads the whole folder) */
  private async gitOf(key: string, signal: AbortSignal): Promise<GitSide & { count?: (until: AbortSignal) => Promise<number> }> {
    const ask = async (args: string[], until = signal) => {
      const r = await git(key, args, {}, until);
      until.throwIfAborted();
      return r;
    };
    const top = await ask(['rev-parse', '--show-toplevel']);
    if (top.code !== 0) return { git: false, changed: 0, branches: [] };
    const [branch, refs, originHead, remotes] = await Promise.all([
      ask(['symbolic-ref', '--quiet', '--short', 'HEAD']),
      ask(['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']),
      ask(['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']),
      ask(['remote', '-v']),
    ]);
    const name = branch.code === 0 ? branch.stdout.trim() : '';
    const urls = new Map([...remotes.stdout.matchAll(/^(\S+)\t(.+) \(fetch\)/gm)].map((m) => [m[1]!, m[2]!]));
    const remote = mainRemote([...urls.keys()]);
    const url = urls.get(remote);
    const branches = refs.stdout.split('\n').map((l) => l.trim()).filter((b) => b && b !== name && !/\/HEAD$/.test(b) && b !== 'origin');
    return { git: true, ...(name ? { branch: name } : {}), ...(url ? { from: { remote, url } } : {}), changed: 0, branches, ...(defaultTarget(branches, originHead.stdout.trim()) ? { target: defaultTarget(branches, originHead.stdout.trim()) } : {}), count: async (until) => countStatus((await ask(['status', '--porcelain=v1', '-z', '--untracked-files=all'], until)).stdout) };
  }

  /**
   * The change of a scope, as git prints it – read without touching the user's index (a copy of it
   * takes the new files): what is not committed is HEAD against the folder; a branch is where it
   * left the target against the folder (its commits and what is not committed yet).
   */
  async change(root: string, scope: LocalScope, signal?: AbortSignal): Promise<{ base: string; head: string; branch: string; diff: string }> {
    const key = resolve(root);
    if ((await git(key, ['rev-parse', '--show-toplevel'], {}, signal)).code !== 0) throw new Error('this folder is not a git repository – a local review compares with git');
    const headR = await git(key, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], {}, signal);
    const head = headR.code === 0 ? headR.stdout.trim() : '';
    const branch = (await git(key, ['symbolic-ref', '--quiet', '--short', 'HEAD'], {}, signal)).stdout.trim();
    let base = head || EMPTY_TREE;
    if (scope.kind === 'branch') {
      if (!scope.target.trim()) throw new Error('choose the branch to compare with');
      const t = await git(key, ['rev-parse', '--verify', '--quiet', `${scope.target}^{commit}`], {}, signal);
      if (t.code !== 0) throw new Error(`there is no branch ${scope.target} here`);
      if (!head) throw new Error('the branch has no commit yet – review what is not committed');
      const mb = await git(key, ['merge-base', t.stdout.trim(), head], {}, signal);
      if (mb.code !== 0) throw new Error(`${branch || 'this branch'} and ${scope.target} have no commit in common`);
      base = mb.stdout.trim();
    }
    // a copy of the index: git add of the new files goes there, the user's own staging stays as it is
    const tmp = join(stateDirFor(key), `local-review.${process.pid}.${Date.now()}.index`);
    mkdirSync(join(tmp, '..'), { recursive: true });
    try {
      const real = (await git(key, ['rev-parse', '--path-format=absolute', '--git-path', 'index'], {}, signal)).stdout.trim();
      if (real && existsSync(real)) {
        const at = statSync(real);
        copyFileSync(real, tmp);
        // with the index's own time: git looks into a file that changed in the second the index was written – with the
        // copy's later time it took an edit of the same size for no change, and the file was missing from the review
        utimesSync(tmp, at.atime, at.mtime);
      }
      const env = { GIT_INDEX_FILE: tmp };
      if (!existsSync(tmp)) await git(key, head ? ['read-tree', head] : ['read-tree', '--empty'], env, signal);
      const add = await git(key, ['add', '-A', '--', '.'], env, signal);
      if (add.code !== 0) throw new Error(`git could not read the folder: ${add.stderr.trim().split('\n').pop()}`);
      const d = await git(key, ['diff', '--cached', '--no-color', '--no-ext-diff', '-M', '--unified=3', base], env, signal);
      if (d.code !== 0) throw new Error(`git diff failed: ${d.stderr.trim().split('\n').pop()}`);
      return { base, head, branch, diff: d.stdout };
    } finally {
      // (git that was ended leaves its lock)
      for (const f of [tmp, `${tmp}.lock`]) rmSync(f, { force: true });
    }
  }

  /** Start a review of a project's change. */
  /** a review starts (`agent`: the agent of this one review; none: Settings › Agents › Reviews) */
  start(root: string, scope: LocalScope, agent?: AgentId, model?: string): LocalReviewState {
    const key = resolve(root);
    const live = this.running.get(key);
    if (live) return live.state;
    this.deps.notTesting('start a review');
    const before = this.state(key);
    if (before?.applied && Object.keys(before.applied).length && before.findings.some((f) => f.state === 'applied')) {
      // fixes of the last review stay in the files; only Discard could put them back, and the new review knows nothing of them
      before.applied = undefined;
    }
    const st: LocalReviewState = { root: key, scope, branch: '', head: '', base: '', status: 'running', startedAt: new Date().toISOString(), phase: 'reading the change', languages: [], skills: [], files: [], added: 0, removed: 0, findings: [], ...(before?.session ? { session: before.session } : {}), ...(agent ? { use: agent } : {}), ...(model ? { useModel: model } : {}) };
    const ctl = new AbortController();
    const run = { ctl, state: st, done: Promise.resolve() };
    this.running.set(key, run);
    this.save(st);
    run.done = this.run(st, ctl.signal)
      .catch((e: unknown) => {
        st.status = ctl.signal.aborted ? 'stopped' : 'failed';
        st.error = ctl.signal.aborted ? 'stopped' : errorMessage(e);
      })
      .then(() => {
        st.phase = undefined;
        st.activity = st.now = undefined;
        st.endedAt = new Date().toISOString();
        this.running.delete(key);
        this.deps.endUsage(`local-review:${key}`);
        if (!this.closing || st.findings.length) this.save(st);
      });
    return st;
  }

  stop(root: string): { ok: boolean } {
    const r = this.running.get(resolve(root));
    if (!r) return { ok: false };
    r.ctl.abort(new Error('stopped'));
    this.deps.changed('local-review', resolve(root));
    return { ok: true };
  }

  /** Stop was pressed, and what runs ends now */
  stopping(root: string): boolean {
    return this.running.get(resolve(root))?.ctl.signal.aborted === true;
  }

  /** wait for a running review (tests) */
  async settled(root: string): Promise<void> {
    await this.running.get(resolve(root))?.done;
  }

  private language(): ReviewLanguage {
    return reviewLanguage(this.deps.config().review?.language);
  }

  private async run(st: LocalReviewState, signal: AbortSignal): Promise<void> {
    const show = (phase: string) => {
      st.phase = phase;
      this.save(st);
    };
    const ch = await this.change(st.root, st.scope, signal);
    Object.assign(st, { base: ch.base, head: ch.head, branch: ch.branch });
    const files = parseDiff(ch.diff);
    st.files = files.map((f) => {
      const { rows, cut } = rowsOf(f);
      return { path: f.path, oldPath: f.oldPath, status: f.status, binary: f.binary, added: f.added, removed: f.removed, rows, ...(cut ? { cut } : {}) };
    });
    st.added = files.reduce((n, f) => n + f.added, 0);
    st.removed = files.reduce((n, f) => n + f.removed, 0);
    st.session = await abortable(this.deps.madeIn(st.root, files.flatMap((f) => [f.path, f.oldPath]), ch.base, st.session, signal), signal);
    if (!files.length) {
      st.status = 'done';
      st.summary = st.scope.kind === 'uncommitted' ? 'Nothing is changed that is not committed.' : `This branch changes nothing against ${st.scope.target}.`;
      return;
    }
    const code = files.filter((f) => f.status !== 'deleted' && !f.binary);
    st.languages = detectLanguages(st.root, code.map((f) => f.path));
    show('opening the project');
    const track = this.deps.track(`local-review:${st.root}`, `Review: ${basename(st.root)}`);
    const bus = new EventBus();
    bus.on('event', track);
    const app = await abortable(this.deps.openProject(st.root, bus), signal);
    if (!app.router.size) throw new Error('no model answers – check the model server in Settings › Models and press Quick test');
    show('choosing the review skills');
    const reg = SkillRegistry.discover(st.root, { stateDir: app.stateDir, extraPaths: app.config.skills.paths, disabled: app.config.skills.disabled, includeUser: app.config.skills.includeUser });
    const what = st.scope.kind === 'uncommitted' ? 'what is not committed yet' : `the branch ${st.branch || '(detached)'} against ${st.scope.target}, with what is not committed yet`;
    const choice = await chooseSkills(app.router, applicable(reviewSkills(reg), st.languages), { title: `Local change: ${what}`, description: '', languages: st.languages, files: code.map((f) => f.path) }, signal);
    st.skills = choice.skills.map((s) => ({ name: s.name, builtin: s.builtin, source: s.source }));

    const budget = rulesBudget(app);
    const intro = [
      `Review this change of the project: ${what}.`,
      st.languages.length ? `Languages: ${st.languages.map((l) => `${l.label}${l.version ? ` ${l.version} (from ${l.from})` : ''}`).join('; ')}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    const role = [ROLE(this.language(), what), skillsSection(choice.skills, budget)].filter(Boolean).join('\n\n');
    const byPath = new Map(files.map((f) => [f.path, f]));
    let ids = 0;
    const gone: Gone = [];
    const onComment = (rc: ReviewComment, own?: boolean): ReturnType<ReviewRunRequest['onComment']> => {
      const f = byPath.get(rc.path) ?? files.find((x) => x.path.endsWith(`/${rc.path}`) || rc.path.endsWith(`/${x.path}`));
      if (!f) return { ok: false, message: `${rc.path} is not a file of this change. Its files: ${files.slice(0, 30).map((x) => x.path).join(', ')}. Put the comment on the changed line that causes the problem and name the other place in the text.` };
      if (f.status === 'deleted' || f.binary) return { ok: false, message: `${f.path} is ${f.binary ? 'a binary file' : 'deleted by this change'}: there is no line to comment on. Say it in the summary.` };
      const at = anchor(f, rc.line);
      if (!at) return { ok: false, message: `Line ${rc.line} of ${f.path} is not part of the change. The lines of the change in this file: ${changedRanges(f) || 'none'}. Put the comment on the changed line that causes the problem, or say it in the summary.` };
      const text = rc.suggestion ? fileText(join(st.root, f.path)) : undefined;
      const { suggestion, without, also } = together(fixFor(rc, at, (n) => f.lines.get(at.line + n)?.text, text), { path: f.path, line: at.line, fix: rc.suggestion ?? '' }, gone, st.findings.filter((x) => x.state === 'open'), text);
      const had = repeated(st.findings, { path: f.path, line: at.line, body: rc.comment }, own);
      // (one that is left out stays in the comment, as code to read – not the line as it is)
      const body = without && rc.suggestion && !sameLine(rc.suggestion, at.text) ? withCode(rc.comment, rc.suggestion) : rc.comment;
      const left = without ? ` Its suggestion was left out: ${without}.${also}` : '';
      // (the same comment once more, after a suggestion that was left out: with one that can be taken, or with none)
      const bare = had && !rc.suggestion ? withoutCode(had.body, rc.comment) : undefined;
      if (had && (suggestion || without || bare) && had.suggestion === undefined && had.state === 'open') {
        had.body = bare ?? body;
        if (suggestion) had.suggestion = suggestion;
        this.save(st);
        if (suggestion || bare) return { ok: true, id: had.id, message: `Taken: ${suggestion ? 'the suggestion for ' : ''}${f.path}:${at.line}${bare ? ', without a suggestion' : ''}.` };
      }
      if (had) return { ok: false, there: true, message: `You already gave this comment on this line.${left}` };
      const id = `f${++ids}`;
      st.findings.push({
        id,
        path: f.path,
        line: at.line,
        reviewedLine: at.line,
        text: at.text,
        severity: rc.severity,
        body,
        ...(suggestion ? { suggestion } : {}),
        code: excerpt(f, at.line),
        state: 'open',
      });
      this.save(st);
      return { ok: true, id, message: `Taken: ${f.path}:${at.line}${at.line !== rc.line ? ` (line ${rc.line} is not in the change; the comment stands on the nearest line of it)` : ''}.${left}` };
    };
    show('reviewing');
    const r = await this.deps.review({
      root: st.root,
      role,
      intro,
      files,
      before: textBefore(st.root, ch.base, signal),
      label: `local-review:${st.root}`,
      ...(st.use ? { agent: st.use } : {}),
      ...(st.useModel ? { model: st.useModel } : {}),
      onModel: (m) => {
        st.useModel = st.movedTo = m;
        this.save(st);
      },
      language: this.language(),
      onComment,
      onVerdict: (id, v) => {
        const out = judge(st, id, v);
        if (out?.suggestion) goWith({ path: out.path, line: out.line, fix: out.suggestion }, gone, st.findings.filter((x) => x.state === 'open'), fileText(join(st.root, out.path)));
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
        this.deps.changed('local-review', st.root, 400);
      },
      onNow: (now) => {
        st.now = now;
        this.deps.changed('local-review', st.root, 400, true);
      },
    });
    signal.throwIfAborted();
    st.model = r.model;
    if (r.agent) st.agent = r.agent;
    st.summary = r.summary;
    if (r.gaps?.length) st.gaps = r.gaps;
    if (r.status === 'done' || st.findings.length) {
      st.status = 'done';
      if (r.status !== 'done') st.error = `the reviewer did not finish (${r.error || r.status}) – the findings so far are kept`;
    } else {
      st.status = 'failed';
      st.error = r.error || `the reviewer ended ${r.status}`;
    }
  }

  private editable(root: string): LocalReviewState {
    const key = resolve(root);
    if (this.running.has(key)) throw new Error('the review still runs – wait for it or stop it');
    const st = this.state(key);
    if (!st) throw new Error('no review of this project');
    return st;
  }

  private finding(st: LocalReviewState, id: string): LocalFinding {
    const f = st.findings.find((x) => x.id === id);
    if (!f) throw new Error('no such finding');
    return f;
  }

  /** Put a finding's fix in its file. The work goes on in the review's conversation (`session`): what was applied is written there. */
  apply(root: string, id: string): LocalReviewState & { session: string } {
    const st = this.editable(root);
    if (this.deps.busy(st.root)) throw new Error('a session works in this folder now – apply when it is done');
    const f = this.finding(st, id);
    this.applyOne(st, f);
    return this.said(st, [f]);
  }

  /** what was applied, in the review's conversation – so the agent and the person go on from there */
  private said(st: LocalReviewState, fixes: LocalFinding[]): LocalReviewState & { session: string } {
    const list = [...fixes].sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line).map((f) => `- \`${f.path}:${f.line}\` ${firstLine(f.body)}`).join('\n');
    const what = fixes.length === 1 ? 'a fix' : `${fixes.length} fixes`;
    const { id } = this.deps.tell(st.root, {
      title: `Local review${st.branch ? ` of ${st.branch}` : ''}`,
      text: `Apply ${what} of the local review`,
      answer: `Applied, in the files of your folder:\n\n${list}\n\nCommit and Push are in the Git panel. What else should change, write here.`,
      note: `[Kurultay] The person applied ${what} of a review of ${this.what(st)}: these files are not as you read them before – read them again:\n${list}`,
    }, st.session);
    st.session = id;
    this.save(st);
    return { ...st, session: id };
  }

  private what(st: LocalReviewState): string {
    return st.scope.kind === 'uncommitted' ? 'the changes not committed yet' : `the branch ${st.branch} against ${st.scope.target}`;
  }

  /** The person leaves a finding as it is – or takes that back. */
  skip(root: string, id: string, on: boolean): LocalReviewState {
    const st = this.editable(root);
    const f = this.finding(st, id);
    if (f.state === 'applied') throw new Error('this fix is applied already – Discard puts it back');
    if (on) f.state = 'skipped';
    else if (f.state === 'skipped') f.state = 'open';
    this.save(st);
    return st;
  }

  /**
   * Every open finding with a fix, in its file – not the unsure ones: those are applied one by one. Named and left open:
   * one whose line changed since the review, and one that rewrites a line another fix changes – both in the file would
   * have the same work in it twice.
   */
  applyAll(root: string): LocalReviewState & { done: number; skipped: Array<{ id: string; why: string }>; session?: string } {
    const st = this.editable(root);
    if (this.deps.busy(st.root)) throw new Error('a session works in this folder now – apply when it is done');
    const todo = st.findings.filter((f) => f.state === 'open' && f.suggestion !== undefined && !f.unsure);
    if (!todo.length) throw new Error('no open finding has a fix to apply');
    // from the bottom of each file up: a fix never moves the line of the next one
    todo.sort((a, b) => a.path.localeCompare(b.path) || b.line - a.line);
    // the findings on the lines below that a fix may be meant for, too: when it does the work of one of them, it was
    // written for all of them (by the lines of the review: those of the file move with every fix)
    const below = (f: LocalFinding) => st.findings.filter((g) => g.path === f.path && g.reviewedLine > f.reviewedLine && g.reviewedLine < f.reviewedLine + reach(f.suggestion ?? '', f.text));
    const covered = new Map(st.findings.map((f) => [f, f.suggestion && below(f).some((g) => covers(f.suggestion!, g)) ? below(f) : []]));
    const over = new Set(todo.filter((f) => covered.get(f)!.length));
    const under = (f: LocalFinding) => st.findings.some((g) => g !== f && g.state === 'applied' && (covered.get(g)!.includes(f) || (g.path === f.path && g.reviewedLine === f.reviewedLine)));
    const done: LocalFinding[] = [];
    const left = new Map<LocalFinding, (line: number) => string>();
    for (const f of todo) {
      if (over.has(f) || under(f)) continue;
      const was = f.line;
      try {
        this.applyOne(st, f);
        done.push(f);
      } catch (e) {
        left.set(f, (line) => errorMessage(e).replace(`line ${was} of `, `line ${line} of `));
      }
    }
    // (said with the lines as they are now)
    const why = (f: LocalFinding) => left.get(f)?.(f.line)
      ?? (over.has(f) ? `line ${f.line} of ${f.path}: its fix has several lines and may do the work of the ones below it once more – look at it before you apply it`
        : `line ${f.line} of ${f.path}: a fix for this line or one above it is in the file and may have done its work – look at it before you apply it`);
    const skipped = todo.filter((f) => f.state !== 'applied').map((f) => ({ id: f.id, why: why(f) }));
    return { ...(done.length ? this.said(st, done) : st), done: done.length, skipped };
  }

  private applyOne(st: LocalReviewState, f: LocalFinding): void {
    if (f.state === 'applied') throw new Error('this fix is applied already');
    if (f.suggestion === undefined) throw new Error('this finding has no fix to apply – send it to the agent');
    const file = resolve(st.root, f.path);
    if (!inside(st.root, file)) throw new Error(`${f.path} is not in the project`);
    let content: string;
    let encoding: TextEncodingName;
    try {
      // the file's own encoding (an older Turkish file may be Windows-1254): its other lines keep their bytes
      ({ text: content, encoding } = decodeText(readFileSync(file)));
    } catch {
      throw new Error(`${f.path} is not there any more`);
    }
    // (a review kept by an earlier Kurultay has the fix as the model wrote it; one that cannot be put in is none: see state)
    const fix = indented(f.suggestion, f.text, f.path) ?? f.suggestion;
    const next = replaceLine(content, f.line, f.text, fix);
    if (next === undefined) throw new Error(`line ${f.line} of ${f.path} changed since the review – review again`);
    writeFileSync(file, encodeText(next, encoding));
    st.applied ??= {};
    const was = st.applied[f.path];
    st.applied[f.path] = { before: was ? was.before : content, after: next, encoding };
    const delta = fixLines(fix) - 1;
    if (delta) for (const g of st.findings) if (g !== f && g.path === f.path && g.line > f.line) g.line += delta;
    f.state = 'applied';
  }

  /** Put the files the applied fixes changed back as they were. A file changed since is left alone and named. */
  discard(root: string): LocalReviewState & { restored: string[]; kept: string[] } {
    const st = this.editable(root);
    if (this.deps.busy(st.root)) throw new Error('a session works in this folder now – discard when it is done');
    const restored: string[] = [];
    const kept: string[] = [];
    for (const [path, { before, after, encoding }] of Object.entries(st.applied ?? {})) {
      const file = resolve(st.root, path);
      let now: string | undefined;
      try {
        now = decodeText(readFileSync(file)).text;
      } catch {
        now = undefined;
      }
      if (now !== after) {
        kept.push(path);
        continue;
      }
      writeFileSync(file, encodeText(before, encoding ?? 'utf8'));
      restored.push(path);
      for (const g of st.findings.filter((x) => x.path === path)) {
        g.line = g.reviewedLine;
        if (g.state === 'applied') g.state = 'open';
      }
    }
    if (!restored.length && !kept.length) throw new Error('no fix of this review is applied');
    // what stays (changed since) is no longer this review's to put back
    st.applied = undefined;
    // (the agent of its conversation was told that they are there)
    if (st.session && restored.length) {
      const files = restored.map((p) => `- \`${p}\``).join('\n');
      st.session = this.deps.tell(st.root, { title: `Local review${st.branch ? ` of ${st.branch}` : ''}`, text: 'Discard the applied fixes of the local review', answer: `Put back as before the first fix:\n\n${files}`, note: `[Kurultay] The person put back the applied fixes of the review – these files are as they were before them:\n${files}` }, st.session).id;
    }
    this.save(st);
    return { ...st, restored, kept };
  }

  /** A finding to the agent, in the review's conversation: it weighs it first and changes nothing; what then happens, the person says there. */
  toAgent(root: string, id: string): LocalReviewState & { session: string } {
    const st = this.editable(root);
    const f = this.finding(st, id);
    if (f.state === 'applied') throw new Error('this fix is applied already');
    const text = [
      `A review of ${this.what(st)} found this:`,
      `${f.path}:${f.line} (${f.severity}) – ${f.body.trim()}`,
      f.suggestion ? `The reviewer suggested for that line:\n\`\`\`\n${f.suggestion}\n\`\`\`` : '',
      'Weigh it first: look at the code and say in a few sentences whether it is right and what you would change – or why nothing should change. Change nothing yet: I say then what to do.',
      // the finding is in the review's language: so is the answer the user reads
      `Write your answer in ${this.language()}.`,
    ]
      .filter(Boolean)
      .join('\n\n');
    const at = new Date().toISOString();
    const s = this.deps.toAgent(st.root, text, st.session);
    st.session = s.id;
    f.state = 'sent';
    f.session = s.id;
    f.sentAt = at;
    this.save(st);
    return { ...st, session: s.id };
  }

  /** what is left to do of a review: the open findings, and those the agent has but nothing was changed for yet */
  left(st: Pick<LocalReviewState, 'findings' | 'startedAt'>): number {
    return st.findings.filter((f) => f.state === 'open' || (f.state === 'sent' && !(f.session && this.deps.fixedSince(f.session, f.sentAt ?? st.startedAt)))).length;
  }

  /** the review whose findings are worked on in this conversation, and what is left of it */
  of(root: string, session: string): { root: string; total: number; left: number } | undefined {
    const key = resolve(root);
    if (!this.marks.has(key)) this.mark(key, this.state(key));
    const st = this.marks.get(key);
    return st?.session === session && st.status !== 'running' && st.findings.length ? { root: key, total: st.findings.length, left: this.left(st) } : undefined;
  }

  /**
   * A review that is done: every finding was applied, fixed or skipped, the files of its fixes are committed and those
   * commits are on the server. It goes (its fixes are commits now). Looked at after a Push and when the review is opened.
   */
  async settle(root: string): Promise<boolean> {
    const key = resolve(root);
    if (this.running.has(key)) return false;
    const st = this.state(key);
    if (!st || !st.findings.length || this.left(st)) return false;
    const head = (await git(key, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).stdout.trim();
    // committed since the review, on top of what it looked at – not another branch the folder is on now
    if (!head || head === st.head || (st.head && (await git(key, ['merge-base', '--is-ancestor', st.head, head])).code !== 0)) return false;
    const files = [...new Set(st.findings.filter((f) => f.state !== 'skipped').map((f) => f.path))];
    if (files.length && (await git(key, ['status', '--porcelain=v1', '--untracked-files=all', '--', ...files.map((f) => `:(literal)${f}`)])).stdout.trim()) return false;
    for (const [path, { after }] of Object.entries(st.applied ?? {})) {
      // the fixes went into those commits: the file is as the last fix left it, or a commit changed it (stashed away: neither)
      const changed = !st.head || (await git(key, ['diff', '--quiet', st.head, head, '--', `:(literal)${path}`])).code !== 0;
      if (!changed && fileText(resolve(key, path)) !== after) return false;
    }
    if (!(await git(key, ['for-each-ref', '--contains', head, '--count=1', '--format=%(refname)', 'refs/remotes'])).stdout.trim()) return false;
    this.remove(key);
    return true;
  }

  /** Forget the review of a project (its applied fixes stay in the files). */
  remove(root: string): { ok: boolean } {
    const st = this.editable(root);
    rmSync(this.file(st.root), { force: true });
    this.mark(st.root, undefined);
    this.deps.changed('local-review', st.root);
    return { ok: true };
  }

  async dispose(): Promise<void> {
    this.closing = true;
    for (const r of this.running.values()) r.ctl.abort(new Error('Kurultay was closed'));
    await Promise.all([...this.running.values()].map((r) => r.done.catch(() => undefined)));
  }
}

/** How many files `git status --porcelain=v1 -z` lists (a rename names two paths, but is one file). */
export function countStatus(z: string): number {
  const parts = z.split('\0');
  let n = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    if (p.length < 4) continue;
    n++;
    if (p[0] === 'R' || p[0] === 'C' || p[1] === 'R' || p[1] === 'C') i++;
  }
  return n;
}

/** The branch a branch review compares with first: the remote's default, else dev, develop, main, master (local or origin's). */
export function defaultTarget(branches: string[], originHead = ''): string | undefined {
  if (originHead && branches.includes(originHead)) return originHead;
  for (const b of ['dev', 'develop', 'main', 'master']) {
    if (branches.includes(b)) return b;
    if (branches.includes(`origin/${b}`)) return `origin/${b}`;
  }
  return branches[0];
}
