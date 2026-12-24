import { existsSync, readFileSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
      /** the upstream branch is not on the server (any more): the next push makes it again */
      gone?: boolean;
      ahead: number;
      behind: number;
      /** no commit yet */
      empty: boolean;
      /** a merge, rebase, cherry-pick or revert that is not finished */
      inProgress?: string;
      /**
       * a branch was asked for that the folder is not on: what is told here is that branch's (its files are not on the
       * disk – none are listed); `on`: what the folder is on, `lost`: the branch is not in the repository any more
       */
      away?: { on: string; lost?: boolean };
      files: GitFile[];
      commits: GitCommit[];
      remotes: string[];
    };

export type NetResult = { ok: true; text: string } | { ok: false; error: string; auth?: 'https' | 'ssh'; host?: string; user?: string; hostKey?: boolean };

/**
 * git's message in one line: its lines trimmed, without its hints and a bare "Aborting"; a short message whole (a pull
 * that would overwrite a change said only "a.txt Please commit…", not why), a long one by its last lines
 */
const short = (text: string) => {
  const lines = text.split('\n').map((l) => l.trim().replace(/^(error|fatal): /, '')).filter((l) => l && !/^hint:/.test(l) && l !== 'Aborting');
  return (lines.length <= 4 ? lines : lines.slice(-3)).join(' ').slice(0, 400);
};

async function must(root: string, args: string[], what: string): Promise<string> {
  const r = await git(root, args, process.env, 60_000);
  if (r.code) throw new Error(`${what}: ${short(r.stderr || r.stdout) || `git ${args[0]} failed`}`);
  return r.stdout;
}

/** git status --porcelain=v2 -z: the branch lines and one entry per file. */
export function parseStatus(out: string): { branch?: string; detached?: string; upstream?: string; gone?: boolean; ahead: number; behind: number; empty: boolean; files: GitFile[] } {
  const r = { ahead: 0, behind: 0, empty: false, files: [] as GitFile[] } as ReturnType<typeof parseStatus>;
  let counted = false;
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
      counted = true;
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
  // git leaves out the ahead/behind line of an upstream whose branch is gone from the server
  if (r.upstream && !counted) r.gone = true;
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

/** the last commits as git log writes them for commitsOf */
const LOG = ['-n', '8', '--format=%h%x1f%s%x1f%an%x1f%aI%x1e'];

function commitsOf(out: string): GitCommit[] {
  const commits: GitCommit[] = [];
  for (const rec of out.split('\x1e')) {
    const [sha, subject, author, at] = rec.trim().split('\x1f');
    if (sha) commits.push({ sha, subject: subject ?? '', author: author ?? '', at: at ?? '' });
  }
  return commits;
}

/** How the project stands: not a repository, or its branch, files and last commits. */
export async function gitStatus(root: string): Promise<GitStatus> {
  if (!existsSync(root)) return { repo: false, why: 'the folder does not exist' };
  // the git commands of a status at the same time, not one after another: each one is a process, slow
  // to start on Windows (an antivirus looks at every one) – the panel waited for seven in a row
  const [inside, head] = await Promise.all([git(root, ['rev-parse', '--is-inside-work-tree', '--absolute-git-dir']), git(root, ['rev-parse', '--verify', '-q', 'HEAD'])]);
  const [isInside, dir = ''] = inside.stdout.trim().split(/\r?\n/);
  if (isInside !== 'true') return { repo: false, why: 'not a git repository' };
  const unborn = head.code !== 0;
  const [st, work, staged, log, remote] = await Promise.all([
    git(root, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']),
    // (git diff writes the index too, unless told not to: the panel only looks, every few seconds)
    git(root, ['-c', 'diff.autoRefreshIndex=false', 'diff', '--numstat', '-z']),
    git(root, ['diff', '--cached', '--numstat', '-z', ...(unborn ? ['--root'] : [])]),
    unborn ? undefined : git(root, ['log', ...LOG]),
    git(root, ['remote']),
  ]);
  if (st.code) return { repo: false, why: short(st.stderr) || 'git status failed' };
  const s = parseStatus(st.stdout);
  // the line counts of what is staged and of what is not (a file can be in both)
  const counts = new Map<string, { added?: number; removed?: number; binary?: boolean }>();
  for (const out of s.empty ? [work.stdout] : [work.stdout, staged.stdout]) {
    for (const [p, c] of parseNumstat(out)) {
      const was = counts.get(p);
      counts.set(p, c.binary || was?.binary ? { binary: true } : { added: (was?.added ?? 0) + (c.added ?? 0), removed: (was?.removed ?? 0) + (c.removed ?? 0) });
    }
  }
  if (s.empty) for (const [p, c] of parseNumstat(staged.stdout)) counts.set(p, c);
  for (const f of s.files) Object.assign(f, counts.get(f.path) ?? {});
  const inProgress = !dir ? undefined : existsSync(join(dir, 'MERGE_HEAD')) ? 'merge' : existsSync(join(dir, 'rebase-merge')) || existsSync(join(dir, 'rebase-apply')) ? 'rebase' : existsSync(join(dir, 'CHERRY_PICK_HEAD')) ? 'cherry-pick' : existsSync(join(dir, 'REVERT_HEAD')) ? 'revert' : undefined;
  const commits = !s.empty && log ? commitsOf(log.stdout) : [];
  const remotes = remote.stdout.split('\n').map((x) => x.trim()).filter(Boolean);
  return { repo: true, ...s, ...(inProgress ? { inProgress } : {}), commits, remotes };
}

/** Is there a local branch of this name? */
export const hasBranch = async (root: string, branch: string): Promise<boolean> => (await git(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).code === 0;

/** Does origin have a branch of this name, as last fetched? */
export const hasRemoteBranch = async (root: string, branch: string): Promise<boolean> => (await git(root, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`])).code === 0;

/**
 * How one branch of the folder stands. The folder is on it: its status, as ever. On another one: the branch's own
 * upstream and commits, and none of the folder's changes – they are of the branch the folder is on.
 */
export async function gitStatusOf(root: string, branch: string): Promise<GitStatus> {
  const st = await gitStatus(root);
  // (a rebase of the branch leaves the folder on no branch until it is finished: that is its state)
  if (!st.repo || st.branch === branch || (!st.branch && st.inProgress)) return st;
  const on = st.branch ?? `no branch (${st.detached ?? '?'})`;
  const base = { repo: true as const, branch, ahead: 0, behind: 0, empty: false, files: [], commits: [], remotes: st.remotes };
  if (!(await hasBranch(root, branch))) return { ...base, away: { on, lost: true } };
  const ref = `refs/heads/${branch}`;
  const [log, up] = await Promise.all([git(root, ['log', ...LOG, ref, '--']), git(root, ['for-each-ref', '--format=%(upstream:short)%09%(upstream:track,nobracket)', ref])]);
  const [upstream = '', track = ''] = up.stdout.trim().split('\t');
  const n = (word: string) => Number(new RegExp(`${word} (\\d+)`).exec(track)?.[1] ?? 0);
  return { ...base, away: { on }, commits: commitsOf(log.stdout), ...(upstream ? { upstream } : {}), ...(track === 'gone' ? { gone: true } : {}), ahead: n('ahead'), behind: n('behind') };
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

/**
 * Discard the changes of the given files – staged or not: each is put back as it is in the last commit, and one the
 * last commit does not have (new, or the new name of a renamed file) is removed from the index and the disk. A
 * renamed file gets its old name back. Only these files: the others stay as they are.
 */
export async function gitDiscard(root: string, paths: string[]): Promise<{ restored: string[]; removed: string[] }> {
  if (!paths.length) throw new Error('no file given');
  const st = await gitStatus(root);
  if (!st.repo) throw new Error('not a git repository');
  const files = paths.map((p) => {
    const f = st.files.find((x) => x.path === p);
    if (!f) throw new Error(`${p} has no change to discard`);
    if (f.conflict) throw new Error(`${p} has a merge conflict – resolve it first`);
    return f;
  });
  const hasHead = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code === 0;
  const inHead = async (p: string) => hasHead && (await git(root, ['cat-file', '-e', `HEAD:${p}`])).code === 0;
  const restore: string[] = [];
  const remove: string[] = [];
  for (const f of files) {
    if (f.from) restore.push(f.from);
    if (await inHead(f.path)) restore.push(f.path);
    else remove.push(f.path);
  }
  for (let i = 0; i < restore.length; i += 200) await must(root, ['restore', '--source=HEAD', '--staged', '--worktree', '--', ...restore.slice(i, i + 200)], 'could not discard the changes');
  for (let i = 0; i < remove.length; i += 200) {
    const part = remove.slice(i, i + 200);
    // in the index (staged new files): out of it; then off the disk
    const known = (await git(root, ['ls-files', '--', ...part])).stdout.split('\n').map((x) => x.trim()).filter(Boolean);
    if (known.length) await must(root, ['rm', '--cached', '-r', '-q', '-f', '--', ...known], 'could not discard the new files');
    for (const p of part) {
      rmSync(join(root, p), { recursive: true, force: true });
      // a folder it leaves empty goes too (git does not keep empty folders)
      for (let d = dirname(p); d && d !== '.'; d = dirname(d)) {
        try { rmdirSync(join(root, d)); } catch { break; }
      }
    }
  }
  return { restored: restore, removed: remove };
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

/**
 * A new branch from where the project stands now, switched to at once: the changes not committed
 * go with it. It tracks nothing yet – its first push puts it on the server under its own name (a
 * branch made from origin/dev that tracked origin/dev would push onto dev).
 */
export async function gitCreateBranch(root: string, name: string): Promise<{ branch: string; text: string }> {
  const b = name.trim();
  if (!b) throw new Error('write the name of the new branch');
  const ok = await git(root, ['check-ref-format', '--branch', b]);
  if (ok.code || /\s/.test(b)) throw new Error(`"${b}" cannot be a branch name – no spaces, no ~ ^ : ? * [ \\, no ".." and not ending in "/" or ".lock"`);
  const { branches } = await gitBranches(root);
  if (branches.includes(b)) throw new Error(`a branch ${b} is there already – switch to it in the branch list`);
  const empty = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code !== 0;
  await must(root, empty ? ['switch', '--quiet', '--orphan', b] : ['switch', '--quiet', '--no-track', '-c', b], `could not make the branch ${b}`);
  return { branch: b, text: `on the new branch ${b} – it is only here until you push it` };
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
  /** push: replace the server's branch (--force-with-lease) */
  force?: boolean;
  /** push: onto this branch of the server, whatever is checked out (a detached HEAD too); nothing is tracked by it */
  onto?: string;
  /** SSH refused: the same repository over HTTPS (overHttps), signed in to with `secret` */
  web?: { args: string[]; url: string };
}

/** what a command to the server runs with – over HTTPS in place of SSH when that is asked for */
async function reach(root: string, url: string, o: NetOpts): ReturnType<typeof netEnv> {
  const n = await netEnv(root, o.web?.url ?? url, o);
  return o.web ? { env: n.env, pre: [...n.pre, ...o.web.args] } : n;
}

async function remoteOf(root: string): Promise<{ remote: string; url: string; upstream?: string; branch?: string; other?: string; gone?: boolean }> {
  const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim() || undefined;
  if (!branch) throw new Error('no branch is checked out (a detached HEAD) – switch to a branch first');
  const remotes = (await git(root, ['remote'])).stdout.split('\n').map((x) => x.trim()).filter(Boolean);
  const remote = (await git(root, ['config', '--get', `branch.${branch}.remote`])).stdout.trim() || (remotes.includes('origin') ? 'origin' : remotes[0]);
  if (!remote) throw new Error('the repository has no remote to pull from or push to');
  const url = (await git(root, ['remote', 'get-url', remote])).stdout.trim();
  // the upstream as configured – also one whose branch is gone from the server (git's @{upstream} does not name it then)
  const merge = (await git(root, ['config', '--get', `branch.${branch}.merge`])).stdout.trim();
  if (!merge || remote === '.') return { remote, url, branch };
  const name = merge.replace(/^refs\/heads\//, '');
  const upstream = `${remote}/${name}`;
  const gone = (await git(root, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${name}`])).code !== 0;
  return { remote, url, branch, upstream, ...(name !== branch ? { other: name } : {}), ...(gone ? { gone } : {}) };
}

function netFailure(stderr: string, url: string, secret?: GitSecret): NetResult {
  const f = failure(hide(stderr, secret), url);
  return { ok: false, error: f.error, ...(f.auth ? { auth: f.auth, host: remoteHost(url), user: secret?.user ?? remoteUser(url) } : {}), ...(f.hostKey ? { hostKey: true } : {}) };
}

/** Fetch the upstream and bring the branch up to it when that only adds commits; a diverged branch is left alone. */
export async function gitPull(root: string, o: NetOpts): Promise<NetResult & { url?: string }> {
  const r = await remoteOf(root);
  if (!r.upstream) return { ok: false, error: `the branch ${r.branch} has no upstream branch – push it first`, url: r.url };
  if (r.gone) return { ok: false, error: `${r.upstream} is not on the server any more – push ${r.branch} to put it there again`, url: r.url };
  const { env, pre } = await reach(root, r.url, o);
  const f = await git(root, [...pre, 'fetch', '--quiet', '--no-tags', r.remote], env, 120_000, o.signal);
  if (f.code) return { ...netFailure(f.stderr, o.web?.url ?? r.url, o.secret), url: r.url };
  const ab = /^(\d+)\s+(\d+)/.exec((await git(root, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'])).stdout.trim());
  const [ahead, behind] = ab ? [Number(ab[1]), Number(ab[2])] : [0, 0];
  if (!behind) return { ok: true, text: `${r.branch} is up to date with ${r.upstream}`, url: r.url };
  if (ahead) return { ok: false, error: `${r.branch} and ${r.upstream} have diverged (${ahead} commit(s) only here, ${behind} only there) – Kurultay does not merge them; merge or rebase them yourself`, url: r.url };
  const m = await git(root, ['merge', '--ff-only', '--quiet', '@{upstream}'], process.env, 120_000);
  if (m.code) return { ok: false, error: `could not pull: ${short(m.stderr)}`, url: r.url };
  return { ok: true, text: `pulled ${behind} commit(s) – ${r.branch} is up to date with ${r.upstream}`, url: r.url };
}

/**
 * Push the branch. A branch the server does not have yet – no upstream, an upstream that is gone, or
 * one under another name (a branch made from origin/dev tracks dev: a plain push would not go where
 * it should) – needs `git push -u <remote> <branch>`: that is what is run, and it becomes the upstream.
 */
export async function gitPush(root: string, o: NetOpts): Promise<NetResult & { url?: string; command?: string }> {
  if (o.onto) return pushOnto(root, o.onto, o);
  const r = await remoteOf(root);
  const { env, pre } = await reach(root, r.url, o);
  const fresh = !r.upstream || r.gone || !!r.other;
  // force: the server's branch is replaced by this one – only while it is what was last fetched (--force-with-lease),
  // so commits someone else pushed meanwhile are not lost
  const force = o.force ? ['--force-with-lease'] : [];
  const args = fresh ? ['push', '--quiet', '--porcelain', ...force, '-u', r.remote, `HEAD:refs/heads/${r.branch}`] : ['push', '--quiet', '--porcelain', ...force, r.remote, `HEAD:refs/heads/${r.branch}`];
  const command = `${fresh ? `git push -u ${r.remote} ${r.branch}` : 'git push'}${o.force ? ' --force-with-lease' : ''}`;
  const p = await git(root, [...pre, ...args], env, 180_000, o.signal);
  if (p.code) {
    if (o.force && /stale info|\[rejected\]/i.test(p.stderr + p.stdout)) return { ok: false, error: `the server's branch changed since it was last fetched – Update project first, then force push again`, url: r.url, command };
    if (/\[rejected\]|non-fast-forward|fetch first/i.test(p.stderr + p.stdout)) return { ok: false, error: `the server has commits your branch does not have – pull first (or force push to replace them)`, url: r.url, command };
    return { ...netFailure(p.stderr || p.stdout, o.web?.url ?? r.url, o.secret), url: r.url, command };
  }
  const why = !r.upstream ? 'it was not on the server' : r.gone ? `${r.upstream} was gone from the server` : `it tracked ${r.upstream}, another branch`;
  return { ok: true, text: fresh ? `pushed ${r.branch} to ${r.remote}/${r.branch} with ${command} (${why}) – its upstream from now on` : `${o.force ? 'force pushed' : 'pushed'} ${r.branch} to ${r.upstream}`, url: r.url, command };
}

/** Push the commits here onto a branch of the server – only when that adds commits to it. */
async function pushOnto(root: string, branch: string, o: NetOpts): Promise<NetResult & { url?: string; command?: string }> {
  const url = (await git(root, ['remote', 'get-url', 'origin'])).stdout.trim();
  if (!url) throw new Error('the repository has no remote to push to');
  const { env, pre } = await reach(root, url, o);
  const command = `git push origin HEAD:${branch}`;
  const p = await git(root, [...pre, 'push', '--quiet', '--porcelain', 'origin', `HEAD:refs/heads/${branch}`], env, 180_000, o.signal);
  if (!p.code) return { ok: true, text: `pushed to ${branch} – no merge request`, url, command };
  if (/\[rejected\]|non-fast-forward|fetch first/i.test(p.stderr + p.stdout)) return { ok: false, error: `${branch} on the server has commits the work does not have – nothing was pushed; push to a branch of its own, or take them into the work tree first`, url, command };
  return { ...netFailure(p.stderr || p.stdout, o.web?.url ?? url, o.secret), url, command };
}

/** Branches a commit on which is most likely a slip: the shared ones (main, master, dev, develop) and the merge requests' target. */
export function sharedBranch(branch: string | undefined, target?: string): boolean {
  if (!branch) return false;
  return ['main', 'master', 'dev', 'develop', 'development', ...(target ? [target] : [])].includes(branch);
}

/** Where a commit leaves the branch: how many commits only here, and what pushing them takes. */
export async function afterCommit(root: string, sha: string): Promise<{ text: string; ahead: number; push: string }> {
  const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim();
  const st = parseStatus((await git(root, ['status', '--porcelain=v2', '-z', '--branch'])).stdout);
  // no branch is checked out (a Jira work tree before it has one): the remote is there all the same
  if (!branch && (await git(root, ['remote'])).stdout.trim()) return { text: `Committed ${sha} – not on a branch yet, and not on the server.`, ahead: 0, push: '' };
  let push = 'git push';
  try {
    const r = await remoteOf(root);
    if (!r.upstream || r.gone || r.other) push = `git push -u ${r.remote} ${branch}`;
  } catch {
    return { text: `Committed ${sha} on ${branch || 'a detached HEAD'} – there is no remote to push it to.`, ahead: 0, push: '' };
  }
  const ahead = st.upstream && !st.gone ? st.ahead : Number((await git(root, ['rev-list', '--count', 'HEAD'])).stdout.trim()) || 1;
  const onServer = st.upstream && !st.gone ? `${ahead} commit${ahead === 1 ? '' : 's'} not on the server yet` : `${branch} is not on the server yet`;
  return { text: `Committed ${sha} on ${branch}: ${onServer} – push to share ${ahead === 1 && st.upstream && !st.gone ? 'it' : 'them'} (Push runs ${push}).`, ahead, push };
}

/**
 * One commit of the Git panel's list as a diff (what it changed against its parent; the first commit: everything it
 * added). Only a commit of the repository's history is read: a hex id that git resolves to a commit.
 */
export async function gitCommitDiff(root: string, sha: string, max = 400_000): Promise<{ diff: string; sha: string; subject: string; author: string; at: string }> {
  if (!/^[0-9a-f]{4,64}$/i.test(sha)) throw new Error('not a commit id');
  const id = await git(root, ['rev-parse', '--verify', '-q', `${sha}^{commit}`]);
  if (id.code) throw new Error(`no commit ${sha} here`);
  const full = id.stdout.trim();
  const head = (await must(root, ['show', '-s', '--format=%h%x1f%s%x1f%an%x1f%aI', full], 'git show')).trim().split('\x1f');
  const diff = await must(root, ['show', '--no-color', '--no-ext-diff', '-M', '--format=', full], 'git show');
  return { diff: diff.length > max ? `${diff.slice(0, max)}\n… (cut: ${diff.length - max} more characters)` : diff, sha: head[0] ?? full.slice(0, 7), subject: head[1] ?? '', author: head[2] ?? '', at: head[3] ?? '' };
}

/** What is staged, as a diff for the model that writes the commit message (cut to `max` characters). */
export async function stagedDiff(root: string, max = 24_000): Promise<{ diff: string; files: string[] }> {
  const empty = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code !== 0;
  const names = (await git(root, ['diff', '--cached', '--name-only', ...(empty ? ['--root'] : [])])).stdout.split('\n').filter(Boolean);
  const diff = (await git(root, ['diff', '--cached', '--no-color', '--no-ext-diff', ...(empty ? ['--root'] : [])], process.env, 60_000)).stdout;
  return { diff: diff.length > max ? `${diff.slice(0, max)}\n… (cut: ${diff.length - max} more characters)` : diff, files: names };
}

/**
 * One changed file of the Git panel as a diff against the last commit – what is staged and what is
 * not, together; a new file not yet added as all added lines. The path must be one git lists as
 * changed (nothing outside the work tree is read).
 */
export async function gitFileDiff(root: string, path?: string, max = 400_000): Promise<{ diff: string }> {
  // only the status (a rename shows with both names) and whether there is a commit at all – not the whole panel's
  // seven commands: a click opens the file at once
  const [all, head] = await Promise.all([git(root, ['status', '--porcelain=v2', '-z', '--untracked-files=all']), git(root, ['rev-parse', '--verify', '-q', 'HEAD'])]);
  if (all.code) throw new Error(short(all.stderr) || 'not a git repository');
  const st = { empty: head.code !== 0 };
  const cut = (diff: string) => ({ diff: diff.length > max ? `${diff.slice(0, max)}\n… (cut: ${diff.length - max} more characters)` : diff });
  // no path: every changed file – the tracked ones against the last commit, then each new one
  if (path === undefined) {
    const files = parseStatus(all.stdout).files;
    const base = st.empty ? ['--cached', '--root'] : ['HEAD'];
    const parts = [files.some((f) => !f.untracked) ? await must(root, ['diff', '--no-color', '--no-ext-diff', '-M', ...base], 'git diff') : ''];
    // the new files are read here, not one git each: thousands of them took minutes and the window never opened;
    // once the window's text is full, the rest are only named
    let size = parts[0].length;
    const left: string[] = [];
    for (const f of files.filter((x) => x.untracked)) {
      if (size > max) {
        left.push(f.path);
        continue;
      }
      const d = newFileDiff(root, f.path);
      size += d.length;
      parts.push(d);
    }
    const out = cut(parts.join(''));
    if (left.length) out.diff += `\n… ${left.length} more new file${left.length === 1 ? '' : 's'} not shown here (click one in the list): ${left.slice(0, 20).join(', ')}${left.length > 20 ? ', …' : ''}\n`;
    return out;
  }
  const f = parseStatus(all.stdout).files.find((x) => x.path === path);
  if (!f) throw new Error(`${path} has no change`);
  let diff: string;
  if (f.untracked) {
    // git diff --no-index ends with 1 when the files differ: that is its answer, not a failure
    diff = (await git(root, ['diff', '--no-color', '--no-ext-diff', '--no-index', '--', '/dev/null', path], process.env, 60_000)).stdout;
  } else {
    const base = st.empty ? ['--cached', '--root'] : ['HEAD'];
    diff = await must(root, ['diff', '--no-color', '--no-ext-diff', '-M', ...base, '--', ...(f.from ? [f.from] : []), path], 'git diff');
  }
  return cut(diff);
}

/** A new file as git shows it (all lines added) – read directly; a binary or very large one is only named. */
function newFileDiff(root: string, path: string): string {
  const head = `diff --git a/${path} b/${path}\nnew file mode 100644\n`;
  let buf: Buffer;
  try {
    const st = statSync(join(root, path));
    if (!st.isFile()) return '';
    if (st.size > 2_000_000) return `${head}--- /dev/null\n+++ b/${path}\n@@ -0,0 +1 @@\n+(a large file: ${Math.round(st.size / 1024)} KB – not shown)\n`;
    buf = readFileSync(join(root, path));
  } catch {
    return '';
  }
  if (buf.subarray(0, 8000).includes(0)) return `${head}Binary files /dev/null and b/${path} differ\n`;
  const text = buf.toString('utf8');
  if (!text.length) return head;
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
  return `${head}--- /dev/null\n+++ b/${path}\n@@ -0,0 +1${lines.length === 1 ? '' : `,${lines.length}`} @@\n${lines.map((l) => `+${l}`).join('\n')}\n${/\r?\n$/.test(text) ? '' : '\\ No newline at end of file\n'}`;
}

/** A model's answer as a commit message: no fences, quotes or "Commit message:" in front. */
export function commitMessageOf(answer: string): string {
  let t = answer.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const fence = /```[a-z]*\n([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  t = t.replace(/^(commit message|message)\s*:\s*/i, '').replace(/^["'`]+|["'`]+$/g, '').trim();
  return t;
}
