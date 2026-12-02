import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { GitLabConfig } from '../config.js';

/**
 * Git and GitLab for the Jira work: a clone per repository, a branch per issue, a commit,
 * a push and a merge request. Credentials never touch the disk or the remote URL: git gets
 * them from an inline credential helper that reads two environment variables of the child
 * process, and the API gets the token in a header.
 */

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export class GitError extends Error {}

let tlsArgs: Promise<string[]> | undefined;

/**
 * On Windows git checks server certificates with OpenSSL and its own list by default, which does
 * not have the company's certificate (an SSL-inspecting proxy or antivirus puts its own one in
 * the Windows store): "SSL peer certificate or SSH remote key was not OK". Unless the user chose
 * a backend (http.sslBackend), Kurultay's git commands use the Windows store (schannel), as the
 * browser does. KURULTAY_GIT_SCHANNEL=0 turns it off.
 */
export function windowsTls(platform: NodeJS.Platform = process.platform, run: (args: string[]) => Promise<number> = gitConfigCode): Promise<string[]> {
  if (platform !== 'win32' || process.env.KURULTAY_GIT_SCHANNEL === '0') return Promise.resolve([]);
  if (run !== gitConfigCode) return run(['config', '--get', 'http.sslBackend']).then((c) => (c === 0 ? [] : ['-c', 'http.sslBackend=schannel']));
  tlsArgs ??= run(['config', '--get', 'http.sslBackend']).then((c) => (c === 0 ? [] : ['-c', 'http.sslBackend=schannel']));
  return tlsArgs;
}

function gitConfigCode(args: string[]): Promise<number> {
  return new Promise((resolve) => {
    execFile('git', args, { timeout: 10_000 }, (err) => resolve(err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0));
  });
}

export class GitRepo {
  constructor(
    readonly dir: string,
    private readonly cfg: GitLabConfig = {},
  ) {}

  /** Environment and -c options that hand the configured credentials to git (nothing else is asked). */
  private auth(): { args: string[]; env: NodeJS.ProcessEnv } {
    const user = this.cfg.username ?? (this.cfg.token ? 'oauth2' : undefined);
    const pass = this.cfg.password ?? this.cfg.token;
    // GIT_ASK_YESNO: git for Windows never waits for an answer ("Unlink of file failed. Should I try again?")
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASK_YESNO: 'false' };
    if (!user || !pass) return { args: [], env };
    env.KURULTAY_GIT_USER = user;
    env.KURULTAY_GIT_PASS = pass;
    // an empty helper first drops the configured ones (Git Credential Manager would ask in a window)
    return { args: ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo "username=$KURULTAY_GIT_USER"; echo "password=$KURULTAY_GIT_PASS"; }; f'], env };
  }

  async git(args: string[], opts: { cwd?: string; allowFail?: boolean; timeoutMs?: number } = {}): Promise<GitResult> {
    const { args: pre, env } = this.auth();
    const tls = await windowsTls();
    return new Promise((resolve, reject) => {
      execFile('git', [...tls, ...pre, ...args], { cwd: opts.cwd ?? this.dir, env, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 10 * 60_000 }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
        const r = { code, stdout: String(stdout), stderr: redact(String(stderr), env) };
        if (code && !opts.allowFail) reject(new GitError(`git ${args[0]} failed (${code}): ${r.stderr.trim().slice(0, 600)}`));
        else resolve(r);
      });
    });
  }

  /** Clone once, then fetch; afterwards the work tree is the issue's branch as on the server, or the target branch for a new one. */
  async prepare(url: string, branch: string): Promise<string> {
    await this.sync(url);
    const { target, start } = await this.startOf(branch);
    await this.git(['reset', '--quiet', '--hard']);
    await this.git(['clean', '-fdq', '-e', '.kurultay']);
    await this.git(['checkout', '--quiet', '-B', branch, start]);
    await this.submodules();
    return target;
  }

  /** Paths of the repository's submodules (from .gitmodules). */
  async submodulePaths(): Promise<string[]> {
    if (!existsSync(join(this.dir, '.gitmodules'))) return [];
    const r = await this.git(['config', '-f', '.gitmodules', '--get-regexp', '^submodule\\..*\\.path$'], { allowFail: true });
    return r.stdout
      .split('\n')
      .map((l) => l.replace(/^\S+\s+/, '').trim())
      .filter(Boolean);
  }

  /**
   * Check out the submodules at the commits the branch wants (recursively; the credentials go to
   * them too, so submodules on the same server need nothing more). A submodule that cannot be
   * fetched – e.g. on a server the offline network does not reach – does not stop the work.
   */
  async submodules(): Promise<{ paths: string[]; error?: string }> {
    const paths = await this.submodulePaths();
    if (!paths.length) return { paths };
    await this.git(['submodule', 'sync', '--recursive', '--quiet'], { allowFail: true });
    const r = await this.git(['submodule', 'update', '--init', '--recursive', '--quiet'], { allowFail: true, timeoutMs: 30 * 60_000 });
    return { paths, error: r.code ? r.stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 400) || `exit ${r.code}` : undefined };
  }

  /** The shared clone of the repository: cloned once, fetched on every later call. */
  async sync(url: string): Promise<void> {
    if (!existsSync(join(this.dir, '.git'))) {
      mkdirSync(this.dir, { recursive: true });
      await this.git(['clone', '--quiet', url, '.'], { timeoutMs: 30 * 60_000 });
    } else {
      await this.git(['remote', 'set-url', 'origin', url]);
      await this.git(['fetch', '--quiet', '--prune', 'origin'], { timeoutMs: 30 * 60_000 });
    }
    // Kurultay's state folder never goes into a commit (info/exclude holds for every work tree)
    const exclude = join(this.dir, '.git', 'info', 'exclude');
    if (!existsSync(exclude) || !readFileSync(exclude, 'utf8').includes('.kurultay')) {
      mkdirSync(join(this.dir, '.git', 'info'), { recursive: true });
      appendFileSync(exclude, '\n.kurultay/\n');
    }
  }

  /** Target branch and the commit an issue's branch starts from: its own branch on the server when it exists (earlier work goes on), else the target. */
  async startOf(branch: string): Promise<{ target: string; start: string; continued: boolean }> {
    // an empty targetBranch (as in config_template.json) means the default branch
    const target = this.cfg.targetBranch?.trim() || (await this.defaultBranch());
    if ((await this.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${target}`], { allowFail: true })).code !== 0) throw new GitError(`the target branch "${target}" does not exist on the server`);
    const continued = (await this.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`], { allowFail: true })).code === 0;
    return { target, start: continued ? `origin/${branch}` : `origin/${target}`, continued };
  }

  /**
   * The work tree of one issue (a git worktree of the shared clone, so objects are shared):
   * created on the issue's branch; `keep` leaves an existing one as it is (interrupted work goes
   * on), otherwise it is reset to where the branch is on the server.
   */
  async issueTree(dir: string, branch: string, keep: boolean): Promise<{ tree: GitRepo; target: string; continued: boolean; kept: boolean; submodules: { paths: string[]; error?: string } }> {
    const { target, start, continued } = await this.startOf(branch);
    const tree = new GitRepo(dir, this.cfg);
    let kept = false;
    if (existsSync(join(dir, '.git'))) {
      if (keep) kept = true;
      else {
        await tree.git(['reset', '--quiet', '--hard']);
        await tree.git(['clean', '-fdq', '-e', '.kurultay']);
        await tree.git(['checkout', '--quiet', '-B', branch, start]);
      }
    } else {
      // the shared clone stays detached so every branch can live in a work tree of its own
      await this.git(['checkout', '--quiet', '--detach'], { allowFail: true });
      await this.git(['worktree', 'prune']);
      mkdirSync(join(dir, '..'), { recursive: true });
      await this.git(['worktree', 'add', '--quiet', '--force', '-B', branch, dir, start]);
    }
    return { tree, target, continued, kept, submodules: await tree.submodules() };
  }

  async defaultBranch(): Promise<string> {
    const head = await this.git(['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'], { allowFail: true });
    const name = head.stdout.trim().replace(/^refs\/remotes\/origin\//, '');
    if (head.code === 0 && name) return name;
    for (const b of ['main', 'master', 'develop']) if ((await this.git(['rev-parse', '--verify', '--quiet', `origin/${b}`], { allowFail: true })).code === 0) return b;
    throw new GitError('cannot find the default branch of origin – set gitlab.targetBranch');
  }

  /** Files changed in the work tree (Kurultay's state excluded). */
  async changed(): Promise<string[]> {
    const r = await this.git(['status', '--porcelain', '--untracked-files=all']);
    return r.stdout
      .split('\n')
      .filter(Boolean)
      .map((l) => l.slice(3).replace(/^"|"$/g, ''))
      .filter((p) => !p.startsWith('.kurultay/'));
  }

  /** Files not tracked by git (new ones; ignored files are not listed). */
  async untracked(): Promise<string[]> {
    const r = await this.git(['ls-files', '--others', '--exclude-standard', '-z']);
    return r.stdout.split('\0').filter(Boolean);
  }

  /**
   * Commit everything but `exclude` (submodules: their commits live in their own repositories);
   * with `only`, just those paths (changed, added or deleted).
   */
  async commit(message: string, exclude: string[] = [], only?: string[]): Promise<boolean> {
    // .kurultay is in info/exclude, so `add -A` skips it; naming it in a pathspec would make git refuse
    if (only) {
      const paths = only.filter((p) => p !== '.kurultay' && !p.startsWith('.kurultay/'));
      for (let i = 0; i < paths.length; i += 200) await this.git(['--literal-pathspecs', 'add', '-A', '--', ...paths.slice(i, i + 200)]);
    } else await this.git(['add', '-A']);
    await this.git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', '.kurultay'], { allowFail: true });
    if (exclude.length) await this.git(['reset', '-q', '--', ...exclude], { allowFail: true });
    if ((await this.git(['diff', '--cached', '--quiet'], { allowFail: true })).code === 0) return false;
    const name = (await this.git(['config', 'user.name'], { allowFail: true })).stdout.trim() || 'Kurultay';
    const email = (await this.git(['config', 'user.email'], { allowFail: true })).stdout.trim() || 'kurultay@localhost';
    await this.git(['-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit', '--quiet', '-m', message]);
    return true;
  }

  /** Push the branch; `options` are git push options (GitLab creates the merge request from them). */
  async push(branch: string, options: string[] = []): Promise<GitResult> {
    return this.git(['push', '--force-with-lease', ...options.flatMap((o) => ['-o', o]), '-u', 'origin', branch], { timeoutMs: 30 * 60_000 });
  }
}

/** GitLab base URL and project path of a repository URL (HTTPS or SSH). */
export function projectOf(repoUrl: string, base?: string): { base: string; path: string } {
  const ssh = /^(?:ssh:\/\/)?(?:[^@/]+@)?([^:/]+)[:/](?:\d+\/)?(.+?)(?:\.git)?\/?$/.exec(repoUrl);
  if (!/^https?:\/\//i.test(repoUrl) && ssh) return { base: (base ?? `https://${ssh[1]}`).replace(/\/+$/, ''), path: ssh[2] };
  const u = new URL(repoUrl);
  const root = (base ?? `${u.protocol}//${u.host}`).replace(/\/+$/, '');
  const full = `${u.protocol}//${u.host}${u.pathname}`.replace(/\.git\/?$/, '').replace(/\/+$/, '');
  const path = full.startsWith(root) ? full.slice(root.length).replace(/^\/+/, '') : u.pathname.replace(/^\/+/, '').replace(/\.git\/?$/, '');
  return { base: root, path };
}

export interface MergeRequest {
  url: string;
  iid?: number;
  existed?: boolean;
}

/**
 * Open (or find) the merge request of a branch. With a token through the API; without one
 * the branch is pushed with GitLab push options, which open the merge request on the server.
 */
export async function openMergeRequest(
  repo: GitRepo,
  repoUrl: string,
  cfg: GitLabConfig,
  mr: { branch: string; target: string; title: string; description: string },
  doFetch: typeof fetch = fetch,
): Promise<MergeRequest | undefined> {
  if (!cfg.token) {
    const r = await repo.push(mr.branch, ['merge_request.create', `merge_request.target=${mr.target}`, `merge_request.title=${mr.title}`, `merge_request.description=${mr.description.slice(0, 2000)}`, 'merge_request.remove_source_branch']);
    const out = `${r.stdout}\n${r.stderr}`;
    const url = /(https?:\/\/\S+\/-\/merge_requests\/\d+)/.exec(out)?.[1] ?? /(https?:\/\/\S+merge_requests\/new\S*)/.exec(out)?.[1];
    return url ? { url } : undefined;
  }
  await repo.push(mr.branch);
  const { base, path } = projectOf(repoUrl, cfg.url);
  const api = `${base}/api/v4/projects/${encodeURIComponent(path)}/merge_requests`;
  const headers = { 'private-token': cfg.token, 'content-type': 'application/json', accept: 'application/json' };
  const r = await doFetch(api, {
    method: 'POST',
    headers,
    body: JSON.stringify({ source_branch: mr.branch, target_branch: mr.target, title: mr.title, description: mr.description, remove_source_branch: true }),
    signal: AbortSignal.timeout(60_000),
  });
  if (r.ok) {
    const j = (await r.json()) as { web_url: string; iid: number };
    return { url: j.web_url, iid: j.iid };
  }
  // 409: a merge request for this branch is already open – the push updated it
  if (r.status === 409) {
    const q = await doFetch(`${api}?state=opened&source_branch=${encodeURIComponent(mr.branch)}`, { headers, signal: AbortSignal.timeout(60_000) });
    const list = q.ok ? ((await q.json()) as Array<{ web_url: string; iid: number }>) : [];
    if (list[0]) return { url: list[0].web_url, iid: list[0].iid, existed: true };
  }
  throw new GitError(`gitlab: could not open the merge request: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
}

/** Never echo the password or token in an error message. */
function redact(text: string, env: NodeJS.ProcessEnv): string {
  let out = text;
  for (const v of [env.KURULTAY_GIT_PASS]) if (v && v.length > 3) out = out.split(v).join('***');
  return out;
}

/**
 * The branch of an issue: the configured prefix joined with the issue key ("feature/" + ABC-12 →
 * feature/ABC-12; a "{key}" in the prefix marks where the key goes). Names git would refuse
 * are reported before anything is cloned.
 */
export function branchName(key: string, prefix = 'kurultay/', words?: string): string {
  const base = prefix.includes('{key}') ? prefix.split('{key}').join(key) : `${prefix}${key}`;
  const name = words ? `${base}-${words}` : base;
  const bad =
    !name ||
    /[\s~^:?*[\\\x00-\x1f\x7f]/.test(name) ||
    name.includes('..') ||
    name.includes('//') ||
    name.includes('@{') ||
    /^[/.-]|[/.]$|\.lock$|\/\./.test(name);
  if (bad) throw new GitError(`gitlab.branchPrefix "${prefix}" gives the branch name "${name}", which git does not accept`);
  return name;
}

/** A folder name for a repository URL. */
export function repoSlug(url: string): string {
  return url
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/^[^@/]+@/, '')
    .replace(/\.git\/?$/, '')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .slice(0, 120);
}

/**
 * A model's short name for the work, as branch words: lowercase English words joined by hyphens,
 * at most 6 words and 48 characters ("Show the Threat-ID column!" → show-the-threat-id-column).
 * undefined when nothing usable is left.
 */
export function branchWords(answer: string): string | undefined {
  return describeWork(answer)?.words;
}

export const COMMIT_TYPES = ['feat', 'fix', 'refactor', 'perf', 'docs', 'test', 'build', 'ci', 'style', 'chore'] as const;
export type CommitType = (typeof COMMIT_TYPES)[number];

/**
 * A model's answer "fix/show-threat-id-column" (or "fix: Show the Threat-ID column!") as a
 * Conventional Commits type and branch words. Without a known type: feat, or fix when the words
 * say so. undefined when no words are left.
 */
export function describeWork(answer: string): { type: CommitType; words: string } | undefined {
  const line = answer
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .split('\n')
    .map((l) => l.trim().replace(/^[`"'*\s-]+|[`"'*\s.]+$/g, ''))
    .find((l) => l && !/^(branch( name)?|name)\s*:?$/i.test(l));
  if (!line) return undefined;
  const typed = new RegExp(`^(${COMMIT_TYPES.join('|')})(\\([^)]*\\))?\\s*[/:]\\s*`, 'i').exec(line.replace(/^(branch( name)?|name)\s*:\s*/i, ''));
  const words = line
    .replace(/^(branch( name)?|name)\s*:\s*/i, '')
    .replace(typed ? typed[0] : /^$/, '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .slice(0, 6);
  let out = '';
  for (const w of words) {
    const next = out ? `${out}-${w}` : w;
    if (next.length > 48) break;
    out = next;
  }
  if (!out) return undefined;
  const type = (typed?.[1].toLowerCase() as CommitType | undefined) ?? (/(^|-)(fix|bug|crash|error|wrong|broken)(-|$)/.test(out) ? 'fix' : 'feat');
  return { type, words: out };
}

/** folders that say nothing about the part of the code (src/, include/, com/ …) */
const GENERIC_DIR = /^(src|source|sources|lib|libs|include|inc|app|apps|main|java|kotlin|scala|com|org|net|io|pkg|internal|cmd|test|tests|spec|packages|modules)$/i;

/** file names that say nothing either (test.js, index.ts, main.c …) */
const GENERIC_FILE = /^(test|tests|index|main|app|util|utils|common|helpers?|mod|lib|init|__init__|setup)$/i;

/**
 * The part of the code a change is in, for the Conventional Commits scope: the deepest folder the
 * changed files share (generic ones like src/ left out), or the name of a single file at the top.
 * undefined when the files are spread out.
 */
export function commitScope(files: string[]): string | undefined {
  if (!files.length) return undefined;
  const dirs = files.map((f) => f.split('/').slice(0, -1).filter((d) => !GENERIC_DIR.test(d)));
  const common: string[] = [];
  for (let i = 0; dirs.every((d) => i < d.length && d[i] === dirs[0][i]); i++) common.push(dirs[0][i]);
  let scope = common[common.length - 1];
  if (!scope) {
    const stems = new Set(files.map((f) => (f.split('/').pop() ?? '').replace(/\.[^.]*$/, '')));
    if (stems.size === 1 && dirs.every((d) => !d.length) && !GENERIC_FILE.test([...stems][0])) scope = [...stems][0];
  }
  scope = scope?.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
  return scope && scope.length <= 24 ? scope : undefined;
}

/** at most `max` characters, cut at a word */
function shortText(text: string, max: number): string {
  const t = text.trim().replace(/\s+/g, ' ').replace(/[.:;,]+$/, '');
  if (t.length <= max) return t;
  const cut = t.slice(0, max + 1);
  const at = cut.lastIndexOf(' ');
  return (at > max / 2 ? cut.slice(0, at) : t.slice(0, max)).replace(/[\s.:;,(-]+$/, '');
}

/**
 * The Conventional Commits header of a Jira issue's work – the commit and the merge request title:
 * "feat(parser): show threat id column" – the scope is the part of the code, never the issue key.
 * Without the model's words: the type guessed from the summary, and the summary, shortened.
 */
export function commitHeader(summary: string, work?: { type: string; words: string }, files: string[] = []): string {
  const scope = commitScope(files);
  const type = work?.type ?? (/\b(fix|bug|crash|error|wrong|broken|hata|düzelt|yanlış|çök|bozuk)/i.test(summary) ? 'fix' : 'feat');
  const head = `${type}${scope ? `(${scope})` : ''}: `;
  return head + shortText(work ? work.words.split('-').join(' ') : summary, Math.max(30, 72 - head.length));
}
