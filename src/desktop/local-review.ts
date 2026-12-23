import { execFile } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { NO_INDEX_WRITES } from '../util/git-env.js';
import type { ReviewComment } from '../review/comment.js';
import type { App } from '../app.js';
import { type KurultayConfig, stateDirFor } from '../config.js';
import { anchor, changedRanges, excerpt, numbered, parseDiff, type FileDiff } from '../review/diff.js';
import { decodeLines, decodeText, encodeText, type TextEncodingName } from '../util/encoding.js';
import { detectLanguages, type ChangeLanguage } from '../review/language.js';
import { applicable, chooseSkills, reviewSkills, skillsSection } from '../review/skills.js';
import { SkillRegistry } from '../skills/skills.js';
import { errorMessage } from '../util/async.js';
import { EventBus, type KEvent } from '../util/events.js';
import type { AgentId } from '../agents/specs.js';
import { reviewLanguage, type ReviewLanguage, type ReviewRunner } from './review-agent.js';
import type { Severity } from './reviews.js';
import { replaceFile } from '../util/replace-file.js';

/**
 * A review of a project open in the app, on this computer – no GitLab: what is not committed yet,
 * or the branch against a target branch. The reviewer reads the project in its folder and cannot
 * change it; its findings stay here, under the lines of the change. A finding with a fix is applied
 * to the file with one click (Apply, or Apply all), and every applied fix can be put back
 * (Discard); one without a fix goes to the agent of a session of the project.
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
  /** open; applied (its fix is in the file); sent (to the agent of a session) */
  state: 'open' | 'applied' | 'sent';
  session?: string;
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
  /** the agent chosen for this one review (none: the one of Settings › Agents) */
  use?: AgentId;
  /** the model chosen for this review (a model name); none: the best one */
  useModel?: string;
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
  error?: string;
  /** what the applied fixes changed, file by file: the content before the first fix and after the last (and the file's encoding) */
  applied?: Record<string, { before: string; after: string; encoding?: TextEncodingName }>;
  /** the session the findings without a fix went to */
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
}

type GitSide = Pick<LocalProject, 'git' | 'branch' | 'changed' | 'branches' | 'target'>;

export interface LocalReviewsDeps {
  config(): KurultayConfig;
  openProject(root: string, bus: EventBus): Promise<App>;
  /** the review itself: a bundled agent reads the project and gives its findings */
  review: ReviewRunner;
  changed(topic: string, id?: string, delay?: number): void;
  track(owner: string, label: string): (e: KEvent) => void;
  endUsage(owner: string): void;
  notTesting(what: string): void;
  /** the projects open in the app */
  projects(): string[];
  /** a session works in this folder now (its agent writes there) */
  busy(root: string): boolean;
  /** a message to the agent: to the session given (when it is still there) or a new one; its id */
  toAgent(root: string, text: string, session?: string): { id: string };
}

/** the tree of an empty repository */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const MAX_ROWS = 6000;

export function git(root: string, args: string[], env: NodeJS.ProcessEnv = {}, signal?: AbortSignal): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) => {
    // the output as bytes: a diff holds lines of files in UTF-8 and of older ones in Windows-1254, each decoded as it is
    execFile('git', ['-c', 'core.quotepath=false', '-c', 'core.autocrlf=false', ...args], { cwd: root, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...NO_INDEX_WRITES, ...env }, maxBuffer: 256 * 1024 * 1024, encoding: 'buffer', signal, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      done({ code, stdout: stdout ? decodeLines(stdout) : '', stderr: stderr?.length ? decodeLines(stderr) : String(err?.message ?? '') });
    });
  });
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
  const put = fix === '' ? [] : fix.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').map((l) => `${l}${eol}`);
  lines.splice(i, 1, ...put);
  return lines.join('\n');
}

const fixLines = (fix: string) => fix === '' ? 0 : fix.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').length;

const ROLE = (language: string, what: string) => `You review a change in a project on the user's computer (${what}); you do not change it. You cannot change files, and you do not build or run the project here: you read.

How to work:
1. Read the whole change below.
2. For every changed function, type or configuration: open the file around it, then what calls it and what it calls, until you know whether the change is right.
3. Give each real problem as soon as you are sure of it. Line numbers are the numbers in front of the diff's lines (the file as it is now). Give a suggestion – the corrected text of that one line, or the lines that replace it – only when the fix is short and certain: the user can apply it with one click.

Rules:
- Comment only on what this change changes, and only on what you have checked in the code. If you are not sure, read on until you are – or leave it out.
- No comments on formatting or on taste, none that only describe the code, no praise.
- A change with nothing wrong gets no comments; say so in the closing word.
- Write every comment and the closing word in ${language}. Code, identifiers, file names and technical terms stay as they are.`;

const inside = (root: string, p: string) => {
  const r = relative(root, p);
  return !!r && !r.startsWith('..') && !resolve(root, r).startsWith(`${resolve(root)}${sep}..`);
};

export class LocalReviews {
  private readonly running = new Map<string, { ctl: AbortController; done: Promise<void>; state: LocalReviewState }>();
  private closing = false;

  constructor(private readonly deps: LocalReviewsDeps) {}

  private file(root: string): string {
    return join(stateDirFor(root), 'local-review.json');
  }

  private save(st: LocalReviewState): void {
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
    // while its review runs the screen reads it several times a second: git is asked every few seconds then (each
    // look starts five git processes and reads the whole work tree)
    const had = this.looks.get(key);
    if (this.running.has(key) && had?.running && Date.now() - had.at < 5000) return { ...(await had.git), ...this.own(key) };
    const look = this.gitOf(key);
    this.looks.set(key, { at: Date.now(), running: this.running.has(key), git: look });
    look.catch(() => this.looks.delete(key));
    return { ...(await look), ...this.own(key) };
  }

  private readonly looks = new Map<string, { at: number; running: boolean; git: Promise<GitSide> }>();

  /** what Kurultay itself knows of a project: its review */
  private own(key: string): Omit<LocalProject, keyof GitSide> {
    const st = this.state(key);
    const review = st ? { status: st.status, findings: st.findings.length, open: st.findings.filter((f) => f.state === 'open').length, at: st.endedAt ?? st.startedAt } : undefined;
    return { root: key, name: basename(key), running: this.running.has(key), ...(review ? { review } : {}) };
  }

  /** what git says of it */
  private async gitOf(key: string): Promise<GitSide> {
    const top = await git(key, ['rev-parse', '--show-toplevel']);
    if (top.code !== 0) return { git: false, changed: 0, branches: [] };
    const [branch, status, refs, originHead] = await Promise.all([
      git(key, ['symbolic-ref', '--quiet', '--short', 'HEAD']),
      git(key, ['status', '--porcelain=v1', '-z', '--untracked-files=all']),
      git(key, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']),
      git(key, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']),
    ]);
    const name = branch.code === 0 ? branch.stdout.trim() : '';
    const branches = refs.stdout.split('\n').map((l) => l.trim()).filter((b) => b && b !== name && !/\/HEAD$/.test(b) && b !== 'origin');
    return { git: true, ...(name ? { branch: name } : {}), changed: countStatus(status.stdout), branches, ...(defaultTarget(branches, originHead.stdout.trim()) ? { target: defaultTarget(branches, originHead.stdout.trim()) } : {}) };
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
      rmSync(tmp, { force: true });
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
        st.activity = undefined;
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
    return { ok: true };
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
    const app = await this.deps.openProject(st.root, bus);
    if (!app.router.size) throw new Error('no model answers – check the model server in Settings › Models and press Quick test');
    show('choosing the review skills');
    const reg = SkillRegistry.discover(st.root, { stateDir: app.stateDir, extraPaths: app.config.skills.paths, disabled: app.config.skills.disabled, includeUser: app.config.skills.includeUser });
    const what = st.scope.kind === 'uncommitted' ? 'what is not committed yet' : `the branch ${st.branch || '(detached)'} against ${st.scope.target}, with what is not committed yet`;
    const choice = await chooseSkills(app.router, applicable(reviewSkills(reg), st.languages), { title: `Local change: ${what}`, description: '', languages: st.languages, files: code.map((f) => f.path) }, signal);
    st.skills = choice.skills.map((s) => ({ name: s.name, builtin: s.builtin, source: s.source }));

    const budget = Math.max(8000, Math.min(240_000, Math.floor(Math.min(...app.router.list().filter((h) => h.caps.reachable).map((h) => h.caps.contextWindow || 32_000).concat([32_000 * 8])) * 0.35 * 3.2)));
    let shown = '';
    const left: string[] = [];
    for (const f of files) {
      const r = numbered(f);
      if (shown.length + r.length > budget) left.push(`- ${f.path}: lines ${changedRanges(f) || '(none)'}`);
      else shown += `${shown ? '\n\n' : ''}${r}`;
    }
    const task = [
      `Review this change of the project: ${what}.`,
      st.languages.length ? `Languages: ${st.languages.map((l) => `${l.label}${l.version ? ` ${l.version} (from ${l.from})` : ''}`).join('; ')}` : '',
      `Changed files (${files.length}, +${st.added} −${st.removed}):\n${files.map((f) => `- ${f.path} (+${f.added} −${f.removed}${f.status === 'modified' ? '' : `, ${f.status}`})`).join('\n')}`,
      `The change – every line has the file's line number in front ("+" new, "-" removed, " " unchanged):\n\n${shown}`,
      left.length ? `These files did not fit here – read the lines of their change in the files:\n${left.join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const role = [ROLE(this.language(), what), skillsSection(choice.skills, Math.max(6000, Math.floor(budget * 0.4)))].filter(Boolean).join('\n\n');
    const byPath = new Map(files.map((f) => [f.path, f]));
    const onComment = (rc: ReviewComment): { ok: boolean; message: string } => {
      const f = byPath.get(rc.path) ?? files.find((x) => x.path.endsWith(`/${rc.path}`) || rc.path.endsWith(`/${x.path}`));
      if (!f) return { ok: false, message: `${rc.path} is not a file of this change. Its files: ${files.slice(0, 30).map((x) => x.path).join(', ')}. Put the comment on the changed line that causes the problem and name the other place in the text.` };
      if (f.status === 'deleted' || f.binary) return { ok: false, message: `${f.path} is ${f.binary ? 'a binary file' : 'deleted by this change'}: there is no line to comment on. Say it in the summary.` };
      const at = anchor(f, rc.line);
      if (!at) return { ok: false, message: `Line ${rc.line} of ${f.path} is not part of the change. The lines of the change in this file: ${changedRanges(f) || 'none'}. Put the comment on the changed line that causes the problem, or say it in the summary.` };
      const same = (a: string, b: string) => a.replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase() === b.replace(/\s+/g, ' ').trim().slice(0, 80).toLowerCase();
      if (st.findings.some((x) => x.path === f.path && x.line === at.line && same(x.body, rc.comment))) return { ok: false, message: 'You already gave this comment on this line.' };
      st.findings.push({
        id: `f${st.findings.length + 1}`,
        path: f.path,
        line: at.line,
        reviewedLine: at.line,
        text: at.text,
        severity: rc.severity,
        body: rc.comment,
        ...(rc.suggestion ? { suggestion: rc.suggestion } : {}),
        code: excerpt(f, at.line),
        state: 'open',
      });
      this.save(st);
      return { ok: true, message: `Taken: ${f.path}:${at.line}${at.line !== rc.line ? ` (line ${rc.line} is not in the change; the comment stands on the nearest line of it)` : ''}.` };
    };
    show('reviewing');
    const r = await this.deps.review({
      root: st.root,
      role,
      task,
      label: `local-review:${st.root}`,
      ...(st.use ? { agent: st.use } : {}),
      ...(st.useModel ? { model: st.useModel } : {}),
      language: this.language(),
      onComment,
      signal,
      onEvent: track,
      onStep: (text) => {
        st.activity = [...(st.activity ?? []), text].slice(-6);
        st.steps = (st.steps ?? 0) + 1;
        this.deps.changed('local-review', st.root, 400);
      },
    });
    signal.throwIfAborted();
    st.model = r.model;
    if (r.agent) st.agent = r.agent;
    st.summary = r.summary;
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

  /** Put a finding's fix in its file. */
  apply(root: string, id: string): LocalReviewState {
    const st = this.editable(root);
    if (this.deps.busy(st.root)) throw new Error('a session works in this folder now – apply when it is done');
    const f = st.findings.find((x) => x.id === id);
    if (!f) throw new Error('no such finding');
    this.applyOne(st, f);
    this.save(st);
    return st;
  }

  /** Every open finding with a fix, in its file. The ones whose line changed since the review are named. */
  applyAll(root: string): LocalReviewState & { done: number; skipped: Array<{ id: string; why: string }> } {
    const st = this.editable(root);
    if (this.deps.busy(st.root)) throw new Error('a session works in this folder now – apply when it is done');
    const todo = st.findings.filter((f) => f.state === 'open' && f.suggestion !== undefined);
    if (!todo.length) throw new Error('no open finding has a fix to apply');
    // from the bottom of each file up: a fix never moves the line of the next one
    todo.sort((a, b) => a.path.localeCompare(b.path) || b.line - a.line);
    let done = 0;
    const skipped: Array<{ id: string; why: string }> = [];
    for (const f of todo) {
      try {
        this.applyOne(st, f);
        done++;
      } catch (e) {
        skipped.push({ id: f.id, why: errorMessage(e) });
      }
    }
    this.save(st);
    return { ...st, done, skipped };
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
    const next = replaceLine(content, f.line, f.text, f.suggestion);
    if (next === undefined) throw new Error(`line ${f.line} of ${f.path} changed since the review – review again`);
    writeFileSync(file, encodeText(next, encoding));
    st.applied ??= {};
    const was = st.applied[f.path];
    st.applied[f.path] = { before: was ? was.before : content, after: next, encoding };
    const delta = fixLines(f.suggestion) - 1;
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
    this.save(st);
    return { ...st, restored, kept };
  }

  /** A finding to the agent: the session of this review's findings (or a new one) gets it as a message. */
  toAgent(root: string, id: string): LocalReviewState & { session: string } {
    const st = this.editable(root);
    const f = st.findings.find((x) => x.id === id);
    if (!f) throw new Error('no such finding');
    const what = st.scope.kind === 'uncommitted' ? 'the changes not committed yet' : `the branch ${st.branch} against ${st.scope.target}`;
    const text = [
      `Fix this finding of a review of ${what}:`,
      `${f.path}:${f.line} (${f.severity}) – ${f.body.trim()}`,
      f.suggestion ? `The reviewer suggested for that line:\n\`\`\`\n${f.suggestion}\n\`\`\`` : '',
      // the finding is in the review's language: so is the answer the user reads
      `Write your answer in ${this.language()}.`,
    ]
      .filter(Boolean)
      .join('\n\n');
    const s = this.deps.toAgent(st.root, text, st.session);
    st.session = s.id;
    f.state = 'sent';
    f.session = s.id;
    this.save(st);
    return { ...st, session: s.id };
  }

  /** Forget the review of a project (its applied fixes stay in the files). */
  remove(root: string): { ok: boolean } {
    const st = this.editable(root);
    rmSync(this.file(st.root), { force: true });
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
