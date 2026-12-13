import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { failure, git, hide, netEnv, remoteHost, remoteUser, type GitSecret } from './git-fresh.js';

/**
 * The Git panel of a session: the project's branch and how it stands against its upstream, the
 * changed files and what is staged, a commit, pull (fast-forward only) and push, the local
 * branches and the last commits. Everything is the user's own git in the project folder – the
 * credentials the user's git has are used as they are; a server that wants more gets what the
 * user types (handed to git in its environment only, never written down).
 */

export interface GitFile {
  path: string;
  /** a renamed file: its old path */
  from?: string;
  /** git's two letters: the index (staged) and the work tree */
  index: string;
  work: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflict: boolean;
  added?: number;
  removed?: number;
  /** a binary file: no line counts */
  binary?: boolean;
}

export interface GitCommit {
  sha: string;
  subject: string;
  author: string;
  at: string;
}

export type GitStatus =
  | { repo: false; why: string }
  | {
      repo: true;
      /** the branch; none: a detached HEAD (its commit in `detached`) */
      branch?: string;
      detached?: string;
      upstream?: string;
      ahead: number;
      behind: number;
      /** no commit yet */
      empty: boolean;
      /** a merge, rebase, cherry-pick or revert that is not finished */
      inProgress?: string;
      files: GitFile[];
      commits: GitCommit[];
      remotes: string[];
    };

export type NetResult = { ok: true; text: string } | { ok: false; error: string; auth?: 'https' | 'ssh'; host?: string; user?: string; hostKey?: boolean };

const short = (text: string) => text.trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 400);

async function must(root: string, args: string[], what: string): Promise<string> {
  const r = await git(root, args, process.env, 60_000);
  if (r.code) throw new Error(`${what}: ${short(r.stderr || r.stdout) || `git ${args[0]} failed`}`);
  return r.stdout;
}

/** git status --porcelain=v2 -z: the branch lines and one entry per file. */
export function parseStatus(out: string): { branch?: string; detached?: string; upstream?: string; ahead: number; behind: number; empty: boolean; files: GitFile[] } {
  const r = { ahead: 0, behind: 0, empty: false, files: [] as GitFile[] } as ReturnType<typeof parseStatus>;
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    if (e.startsWith('# branch.oid ')) {
      const oid = e.slice(13);
      if (oid === '(initial)') r.empty = true;
      else r.detached = oid.slice(0, 7);
    } else if (e.startsWith('# branch.head ')) {
      const head = e.slice(14);
      if (head !== '(detached)') r.branch = head;
    } else if (e.startsWith('# branch.upstream ')) r.upstream = e.slice(18);
    else if (e.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(e);
      if (m) [r.ahead, r.behind] = [Number(m[1]), Number(m[2])];
    } else if (e.startsWith('1 ') || e.startsWith('2 ')) {
      const f = e.split(' ');
      const xy = f[1];
      // an ordinary entry has 8 fields before the path, a rename 9 (its old path is the next part)
      const path = f.slice(e.startsWith('1 ') ? 8 : 9).join(' ');
      const from = e.startsWith('2 ') ? parts[++i] : undefined;
      r.files.push({ path, ...(from ? { from } : {}), index: xy[0], work: xy[1], staged: xy[0] !== '.', unstaged: xy[1] !== '.', untracked: false, conflict: false });
    } else if (e.startsWith('u ')) {
      const f = e.split(' ');
      r.files.push({ path: f.slice(10).join(' '), index: f[1][0], work: f[1][1], staged: false, unstaged: true, untracked: false, conflict: true });
    } else if (e.startsWith('? ')) r.files.push({ path: e.slice(2), index: '?', work: '?', staged: false, unstaged: true, untracked: true, conflict: false });
  }
  if (r.branch) delete r.detached;
  return r;
}

/** git diff --numstat -z: added and removed lines per path ("-" for a binary file). */
export function parseNumstat(out: string): Map<string, { added?: number; removed?: number; binary?: boolean }> {
  const m = new Map<string, { added?: number; removed?: number; binary?: boolean }>();
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    const x = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(e);
    if (!x) continue;
    // a rename: an empty path, then the old and the new one
    let path = x[3];
    if (!path) {
      i += 2;
      path = parts[i] ?? '';
    }
    m.set(path, x[1] === '-' ? { binary: true } : { added: Number(x[1]), removed: Number(x[2]) });
  }
  return m;
}

/** How the project stands: not a repository, or its branch, files and last commits. */
export async function gitStatus(root: string): Promise<GitStatus> {
  if (!existsSync(root)) return { repo: false, why: 'the folder does not exist' };
  const inside = await git(root, ['rev-parse', '--is-inside-work-tree']);
  if (inside.stdout.trim() !== 'true') return { repo: false, why: 'not a git repository' };
  const st = await git(root, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']);
  if (st.code) return { repo: false, why: short(st.stderr) || 'git status failed' };
  const s = parseStatus(st.stdout);
  // the line counts of what is staged and of what is not (a file can be in both)
  const counts = new Map<string, { added?: number; removed?: number; binary?: boolean }>();
  for (const args of [['diff', '--numstat', '-z'], ...(s.empty ? [] : [['diff', '--cached', '--numstat', '-z']])]) {
    for (const [p, c] of parseNumstat((await git(root, args)).stdout)) {
      const was = counts.get(p);
      counts.set(p, c.binary || was?.binary ? { binary: true } : { added: (was?.added ?? 0) + (c.added ?? 0), removed: (was?.removed ?? 0) + (c.removed ?? 0) });
    }
  }
  if (s.empty) for (const [p, c] of parseNumstat((await git(root, ['diff', '--cached', '--numstat', '-z', '--root'])).stdout)) counts.set(p, c);
  for (const f of s.files) Object.assign(f, counts.get(f.path) ?? {});
  const dir = (await git(root, ['rev-parse', '--absolute-git-dir'])).stdout.trim();
  const inProgress = !dir ? undefined : existsSync(join(dir, 'MERGE_HEAD')) ? 'merge' : existsSync(join(dir, 'rebase-merge')) || existsSync(join(dir, 'rebase-apply')) ? 'rebase' : existsSync(join(dir, 'CHERRY_PICK_HEAD')) ? 'cherry-pick' : existsSync(join(dir, 'REVERT_HEAD')) ? 'revert' : undefined;
  const commits: GitCommit[] = [];
  if (!s.empty) {
    const log = await git(root, ['log', '-n', '8', '--format=%h%x1f%s%x1f%an%x1f%aI%x1e']);
    for (const rec of log.stdout.split('\x1e')) {
      const [sha, subject, author, at] = rec.trim().split('\x1f');
      if (sha) commits.push({ sha, subject: subject ?? '', author: author ?? '', at: at ?? '' });
    }
  }
  const remotes = (await git(root, ['remote'])).stdout.split('\n').map((x) => x.trim()).filter(Boolean);
  return { repo: true, ...s, ...(inProgress ? { inProgress } : {}), commits, remotes };
}

/** Stage (or unstage) files. */
export async function gitStage(root: string, paths: string[], on: boolean): Promise<void> {
  if (!paths.length) throw new Error('no file given');
  for (let i = 0; i < paths.length; i += 200) {
    const part = paths.slice(i, i + 200);
    if (on) await must(root, ['add', '-A', '--', ...part], 'could not stage');
    else {
      // before the first commit there is no HEAD to put the index back to
      const empty = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code !== 0;
      await must(root, empty ? ['rm', '--cached', '-r', '-q', '--', ...part] : ['restore', '--staged', '--', ...part], 'could not unstage');
    }
  }
}

/** Commit what is staged. */
export async function gitCommit(root: string, message: string): Promise<{ sha: string }> {
  const msg = message.replace(/\r\n?/g, '\n').trim();
  if (!msg) throw new Error('write the commit message');
  const st = parseStatus((await git(root, ['status', '--porcelain=v2', '-z'])).stdout);
  if (st.files.some((f) => f.conflict)) throw new Error('some files have conflicts – resolve them first');
  if (!st.files.some((f) => f.staged)) throw new Error('nothing is staged – tick the files to commit');
  const r = await git(root, ['commit', '-q', '-m', msg], process.env, 120_000);
  if (r.code) {
    const why = r.stderr + r.stdout;
    if (/Please tell me who you are|unable to auto-detect email|empty ident/i.test(why)) throw new Error('git does not know who you are: set your name and e-mail once – git config --global user.name "…" and git config --global user.email "…"');
    throw new Error(`could not commit: ${short(why)}`);
  }
  return { sha: (await git(root, ['rev-parse', '--short', 'HEAD'])).stdout.trim() };
}

/** The local branches, the current one first. */
export async function gitBranches(root: string): Promise<{ current?: string; branches: string[] }> {
  const out = await must(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], 'could not list the branches');
  const current = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim() || undefined;
  return { current, branches: out.split('\n').map((x) => x.trim()).filter(Boolean) };
}

/** Switch to another local branch (git refuses when a change of the work tree would be lost). */
export async function gitCheckout(root: string, branch: string): Promise<void> {
  if (!branch.trim()) throw new Error('which branch?');
  const { branches } = await gitBranches(root);
  if (!branches.includes(branch)) throw new Error(`no local branch ${branch}`);
  await must(root, ['switch', '--quiet', branch], `could not switch to ${branch}`);
}

interface NetOpts {
  secret?: GitSecret;
  askpassDir: string;
  signal?: AbortSignal;
}

async function remoteOf(root: string): Promise<{ remote: string; url: string; upstream?: string; branch?: string }> {
  const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim() || undefined;
  if (!branch) throw new Error('no branch is checked out (a detached HEAD) – switch to a branch first');
  const up = await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
  const remotes = (await git(root, ['remote'])).stdout.split('\n').map((x) => x.trim()).filter(Boolean);
  const remote = (await git(root, ['config', '--get', `branch.${branch}.remote`])).stdout.trim() || (remotes.includes('origin') ? 'origin' : remotes[0]);
  if (!remote) throw new Error('the repository has no remote to pull from or push to');
  const url = (await git(root, ['remote', 'get-url', remote])).stdout.trim();
  return { remote, url, branch, ...(up.code ? {} : { upstream: up.stdout.trim() }) };
}

function netFailure(stderr: string, url: string, secret?: GitSecret): NetResult {
  const f = failure(hide(stderr, secret), url);
  return { ok: false, error: f.error, ...(f.auth ? { auth: f.auth, host: remoteHost(url), user: secret?.user ?? remoteUser(url) } : {}), ...(f.hostKey ? { hostKey: true } : {}) };
}

/** Fetch the upstream and bring the branch up to it when that only adds commits; a diverged branch is left alone. */
export async function gitPull(root: string, o: NetOpts): Promise<NetResult & { url?: string }> {
  const r = await remoteOf(root);
  if (!r.upstream) return { ok: false, error: `the branch ${r.branch} has no upstream branch – push it first`, url: r.url };
  const { env, pre } = await netEnv(root, r.url, o);
  const f = await git(root, [...pre, 'fetch', '--quiet', '--no-tags', r.remote], env, 120_000, o.signal);
  if (f.code) return { ...netFailure(f.stderr, r.url, o.secret), url: r.url };
  const ab = /^(\d+)\s+(\d+)/.exec((await git(root, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'])).stdout.trim());
  const [ahead, behind] = ab ? [Number(ab[1]), Number(ab[2])] : [0, 0];
  if (!behind) return { ok: true, text: `${r.branch} is up to date with ${r.upstream}`, url: r.url };
  if (ahead) return { ok: false, error: `${r.branch} and ${r.upstream} have diverged (${ahead} commit(s) only here, ${behind} only there) – Kurultay does not merge them; merge or rebase them yourself`, url: r.url };
  const m = await git(root, ['merge', '--ff-only', '--quiet', '@{upstream}'], process.env, 120_000);
  if (m.code) return { ok: false, error: `could not pull: ${short(m.stderr)}`, url: r.url };
  return { ok: true, text: `pulled ${behind} commit(s) – ${r.branch} is up to date with ${r.upstream}`, url: r.url };
}

/** Push the branch; one without an upstream is pushed to the remote and gets it. */
export async function gitPush(root: string, o: NetOpts): Promise<NetResult & { url?: string }> {
  const r = await remoteOf(root);
  const { env, pre } = await netEnv(root, r.url, o);
  const args = r.upstream ? ['push', '--quiet', '--porcelain'] : ['push', '--quiet', '--porcelain', '-u', r.remote, `HEAD:refs/heads/${r.branch}`];
  const p = await git(root, [...pre, ...args], env, 180_000, o.signal);
  if (p.code) {
    if (/\[rejected\]|non-fast-forward|fetch first/i.test(p.stderr + p.stdout)) return { ok: false, error: `the server has commits your branch does not have – pull first`, url: r.url };
    return { ...netFailure(p.stderr || p.stdout, r.url, o.secret), url: r.url };
  }
  return { ok: true, text: r.upstream ? `pushed ${r.branch} to ${r.upstream}` : `pushed ${r.branch} to ${r.remote}/${r.branch} (its upstream from now on)`, url: r.url };
}

/** What is staged, as a diff for the model that writes the commit message (cut to `max` characters). */
export async function stagedDiff(root: string, max = 24_000): Promise<{ diff: string; files: string[] }> {
  const empty = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code !== 0;
  const names = (await git(root, ['diff', '--cached', '--name-only', ...(empty ? ['--root'] : [])])).stdout.split('\n').filter(Boolean);
  const diff = (await git(root, ['diff', '--cached', '--no-color', '--no-ext-diff', ...(empty ? ['--root'] : [])], process.env, 60_000)).stdout;
  return { diff: diff.length > max ? `${diff.slice(0, max)}\n… (cut: ${diff.length - max} more characters)` : diff, files: names };
}

/** A model's answer as a commit message: no fences, quotes or "Commit message:" in front. */
export function commitMessageOf(answer: string): string {
  let t = answer.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = /```[a-z]*\n([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  t = t.replace(/^(commit message|message)\s*:\s*/i, '').replace(/^["'`]+|["'`]+$/g, '').trim();
  return t;
}
