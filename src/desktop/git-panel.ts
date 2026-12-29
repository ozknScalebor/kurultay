import { createHash } from 'node:crypto';
import { existsSync, rmdirSync, rmSync } from 'node:fs';
import { lstat, readFile, readlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CONVENTIONAL } from '../integrations/gitlab.js';
import { errorMessage } from '../util/async.js';
import { absent, nothingOpen, openWork } from '../util/git-process.js';
import { mainRemote } from '../util/git-remote.js';
import { plural, unthought } from '../util/text.js';
import { failure, git, netGit, remoteHost, remoteUser, type GitSecret } from './git-fresh.js';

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
      /** the address of the remote the works go to (without a password somebody wrote into it) */
      url?: string;
    };

export type NetResult = { ok: true; text: string } | { ok: false; error: string; auth?: 'https' | 'ssh'; host?: string; user?: string; hostKey?: boolean; /** the server's branch has commits that are not here */ behind?: boolean };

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

/** git diff --numstat -z: added and removed lines per path ("-" for a binary file), of a renamed one also its old path. */
export function parseNumstat(out: string): Map<string, { added?: number; removed?: number; binary?: boolean; from?: string }> {
  const m = new Map<string, { added?: number; removed?: number; binary?: boolean; from?: string }>();
  const parts = out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    const x = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(e);
    if (!x) continue;
    // a rename: an empty path, then the old and the new one
    let path = x[3];
    let from: string | undefined;
    if (!path) {
      from = parts[i + 1];
      i += 2;
      path = parts[i] ?? '';
    }
    m.set(path, { ...(x[1] === '-' ? { binary: true } : { added: Number(x[1]), removed: Number(x[2]) }), ...(from ? { from } : {}) });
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
  // (one that git does not open – another user's folder, say – says why)
  if (isInside !== 'true') return { repo: false, why: (inside.code && !/not a git repository/.test(inside.stderr) && short(inside.stderr)) || 'not a git repository' };
  const unborn = head.code !== 0;
  const [st, work, staged, log, remote] = await Promise.all([
    git(root, ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all']),
    // (git diff writes the index too, unless told not to: the panel only looks, every few seconds)
    git(root, ['-c', 'diff.autoRefreshIndex=false', 'diff', '--numstat', '-z']),
    git(root, ['diff', '--cached', '--numstat', '-z', ...(unborn ? ['--root'] : [])]),
    unborn ? undefined : git(root, ['log', ...LOG]),
    git(root, ['remote', '-v']),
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
  const inProgress = openWork(dir || undefined);
  const commits = !s.empty && log ? commitsOf(log.stdout) : [];
  return { repo: true, ...s, ...(inProgress ? { inProgress } : {}), commits, ...remotesOf(remote.stdout) };
}

/** git remote -v: the remotes by name, and the address of the one the works go to */
function remotesOf(out: string): { remotes: string[]; url?: string } {
  const all = new Map<string, string>();
  for (const l of out.split('\n').map((x) => x.trim()).filter(Boolean)) {
    const [name = '', at = ''] = l.split('\t');
    const url = /^(.*) \(fetch\)(?: \[[^\]]*\])?$/.exec(at)?.[1];
    if (url || !all.has(name)) all.set(name, url ?? '');
  }
  const remotes = [...all.keys()];
  const url = all.get(mainRemote(remotes))?.replace(/^([a-z][\w+.-]*:\/\/[^@/:]*):[^@/]*@/i, '$1@');
  return { remotes, ...(url ? { url } : {}) };
}

/**
 * The refs one look at a work needs: is it there, and what does a symbolic one stand for. Asked for together, and each
 * once – every time is a process, slow to start on Windows.
 */
export class Refs {
  private readonly seen = new Map<string, Promise<string | undefined>>();
  private readonly commits = new Map<string, Promise<boolean>>();
  constructor(private readonly root: string) {}

  /** ask git for those that were not asked for yet */
  read(refs: string[]): void {
    const ask = [...new Set(refs)].filter((r) => !this.seen.has(r));
    if (!ask.length) return;
    const got = git(this.root, ['for-each-ref', '--format=%(refname)%09%(symref)', ...ask]).then((r) => new Map(r.stdout.split('\n').map((l) => l.trim().split('\t')).map(([ref = '', to = '']) => [ref, to])));
    for (const ref of ask) this.seen.set(ref, got.then((m) => m.get(ref)));
  }

  /** what a symbolic ref stands for ('' for any other; undefined: it is not there) */
  to(ref: string): Promise<string | undefined> {
    this.read([ref]);
    return this.seen.get(ref)!;
  }

  async has(ref: string): Promise<boolean> {
    return (await this.to(ref)) !== undefined;
  }

  /** is this commit in the repository? */
  knows(sha: string): Promise<boolean> {
    if (!this.commits.has(sha)) this.commits.set(sha, git(this.root, ['rev-parse', '--verify', '-q', `${sha}^{commit}`]).then((r) => r.code === 0));
    return this.commits.get(sha)!;
  }
}

/** the usual names of a branch that works go into */
const USUAL = ['dev', 'develop', 'development', 'main', 'master'];

/** the refs a work may be asked about: its branches, here and on the server – and the ones a new work goes into */
export const refsOf = (remote: string, branches: Array<string | undefined>): string[] => {
  const names = [...USUAL, ...branches.filter((b): b is string => !!b)];
  return [`refs/remotes/${remote}/HEAD`, ...names.map((b) => `refs/remotes/${remote}/${b}`), ...names.map((b) => `refs/heads/${b}`)];
};

/** Is there a local branch of this name? */
export const hasBranch = async (root: string, branch: string): Promise<boolean> => (await git(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).code === 0;

/** Does the server have a branch of this name, as last fetched? */
export const hasRemoteBranch = async (root: string, branch: string, remote = 'origin'): Promise<boolean> => (await git(root, ['rev-parse', '--verify', '-q', `refs/remotes/${remote}/${branch}`])).code === 0;

/**
 * How one branch of the folder stands. The folder is on it: its status, as ever. On another one: the branch's own
 * upstream and commits, and none of the folder's changes – they are of the branch the folder is on.
 */
export async function gitStatusOf(root: string, branch: string, read = gitStatus(root)): Promise<GitStatus> {
  const st = await read;
  // (a rebase of the branch leaves the folder on no branch until it is finished: that is its state)
  if (!st.repo || st.branch === branch || (!st.branch && st.inProgress)) return st;
  const on = st.branch ?? `no branch (${st.detached ?? '?'})`;
  const base = { repo: true as const, branch, ahead: 0, behind: 0, empty: false, files: [], commits: [], remotes: st.remotes, ...(st.url ? { url: st.url } : {}) };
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

/** The branch that keeps one from being made: of that name, under it ("team/x" for "team"), or one it would be under. */
export const inTheWay = (name: string, branches: string[]): string | undefined => branches.find((b) => b === name) ?? branches.find((b) => b.startsWith(`${name}/`) || name.startsWith(`${b}/`));

/** The local branches, the current one first. */
export async function gitBranches(root: string): Promise<{ current?: string; branches: string[] }> {
  const [out, head] = await Promise.all([must(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/'], 'could not list the branches'), git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])]);
  return { current: head.stdout.trim() || undefined, branches: out.split('\n').map((x) => x.trim()).filter(Boolean) };
}

/**
 * A new branch from where the project stands now, switched to at once: the changes not committed
 * go with it. It tracks nothing yet – its first push puts it on the server under its own name (a
 * branch made from origin/dev that tracked origin/dev would push onto dev).
 */
export async function gitCreateBranch(root: string, name: string): Promise<{ branch: string; text: string }> {
  const b = name.trim();
  if (!b) throw new Error('write the name of the new branch');
  const [ok, all, head] = await Promise.all([git(root, ['check-ref-format', '--branch', b]), gitBranches(root), git(root, ['rev-parse', '--verify', '-q', 'HEAD'])]);
  if (ok.code || /\s/.test(b)) throw new Error(`"${b}" cannot be a branch name – no spaces, no ~ ^ : ? * [ \\, no ".." and not ending in "/" or ".lock"`);
  const has = inTheWay(b, all.branches);
  if (has) throw new Error(has === b ? `a branch ${b} is there already – switch to it in the branch list` : `a branch ${has} is there: git cannot have ${b} beside it – give another name`);
  const empty = head.code !== 0;
  await must(root, empty ? ['switch', '--quiet', '--orphan', b] : ['switch', '--quiet', '--no-track', '-c', b], `could not make the branch ${b}`);
  return { branch: b, text: `on the new branch ${b} – it is only here until you push it` };
}

/** Switch to another local branch (git refuses when a change of the work tree would be lost). */
export async function gitCheckout(root: string, branch: string): Promise<void> {
  if (!branch.trim()) throw new Error('which branch?');
  const { branches, current } = await gitBranches(root);
  if (!branches.includes(branch)) throw new Error(`no local branch ${branch}`);
  // (commits made on no branch would be left behind, with nothing that leads back to them)
  // (git cannot say: it is not gone from)
  const loose = current ? 0 : Number(await must(root, ['rev-list', '--count', 'HEAD', '--not', '--branches', '--remotes', '--tags', '--'], 'could not look for commits that are on no branch'));
  if (loose) throw new Error(`${plural(loose, 'commit')} here ${loose === 1 ? 'is' : 'are'} on no branch and would be lost – make a branch for ${loose === 1 ? 'it' : 'them'} (New branch) or push ${loose === 1 ? 'it' : 'them'} first`);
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
  /** with `onto`: where that branch is, a remote's name – or, for a push, an address (none: origin) */
  at?: string;
  /** SSH refused: the same repository over HTTPS (overHttps), signed in to with `secret` */
  web?: { args: string[]; url: string };
  /** push: git push options (GitLab opens a merge request from them); what the server said comes back as `said` */
  options?: string[];
}
type Pushed = NetResult & { url?: string; command?: string; said?: string };

/** git push with its push options – a server that takes none gets the push without them */
async function send(root: string, url: string, args: string[], o: NetOpts) {
  const go = (options: string[]) => reach(root, url, ['push', '--quiet', '--porcelain', ...options.flatMap((x) => ['-o', x]), ...args], o, 180_000);
  const p = await go(o.options ?? []);
  return p.code && o.options?.length && /does not support push options/i.test(p.stderr) ? go([]) : p;
}

/** a command to the server – over HTTPS in place of SSH when that is asked for */
const reach = (root: string, url: string, args: string[], o: NetOpts, timeoutMs = 120_000) => netGit(root, o.web?.url ?? url, [...(o.web?.args ?? []), ...args], { secret: o.secret, askpassDir: o.askpassDir, signal: o.signal, timeoutMs });

async function remoteOf(root: string): Promise<{ remote: string; url: string; upstream?: string; branch?: string; other?: string; gone?: boolean }> {
  const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim() || undefined;
  if (!branch) throw new Error('no branch is checked out (a detached HEAD) – switch to a branch first');
  const read = async (...args: string[]) => (await git(root, args)).stdout.trim();
  // the upstream as configured (`merge`) – also one whose branch is gone from the server (git's @{upstream} does not name it then)
  const [all, follows, merge] = await Promise.all([read('remote'), read('config', '--get', `branch.${branch}.remote`), read('config', '--get', `branch.${branch}.merge`)]);
  const remotes = all.split('\n').map((x) => x.trim()).filter(Boolean);
  // ("." follows a local branch: nothing of it is on a server)
  const remote = follows && follows !== '.' ? follows : remotes.length ? mainRemote(remotes) : '';
  if (!remote) throw new Error('the repository has no remote to pull from or push to');
  const name = follows === '.' ? '' : merge.replace(/^refs\/heads\//, '');
  const [url, there] = await Promise.all([read('remote', 'get-url', remote), name ? read('rev-parse', '--verify', '-q', `refs/remotes/${remote}/${name}`) : '']);
  if (!name) return { remote, url, branch };
  const upstream = `${remote}/${name}`;
  const gone = !there;
  return { remote, url, branch, upstream, ...(name !== branch ? { other: name } : {}), ...(gone ? { gone } : {}) };
}

/**
 * What a refused push says. Azure DevOps gives its reason with the branch ("! <from>:<to> [remote rejected] (TF402455: …)"), and
 * --porcelain puts that on the other output; what a hook says (GitLab's reason) is among git's own errors.
 */
const refusal = (p: { stdout: string; stderr: string }): string => /^!\t.*\[remote rejected\] \(([A-Z]{2}\d+: .+)\)\r?$/m.exec(p.stdout)?.[1] ?? (p.stderr || p.stdout);

function netFailure(stderr: string, url: string, secret?: GitSecret): NetResult {
  const f = failure(stderr, url);
  return { ok: false, error: f.error, ...(f.auth ? { auth: f.auth, host: remoteHost(url), user: secret?.user ?? remoteUser(url) } : {}), ...(f.hostKey ? { hostKey: true } : {}) };
}

/** Fetch the upstream and bring the branch up to it when that only adds commits; a diverged branch is left alone. */
export async function gitPull(root: string, o: NetOpts): Promise<NetResult & { url?: string }> {
  nothingOpen(root);
  const r = await remoteOf(root);
  if (!r.upstream) return { ok: false, error: `the branch ${r.branch} has no upstream branch – push it first`, url: r.url };
  if (r.gone) return { ok: false, error: `${r.upstream} is not on the server any more – push ${r.branch} to put it there again`, url: r.url };
  const f = await reach(root, r.url, ['fetch', '--quiet', '--no-tags', r.remote], o);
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
export async function gitPush(root: string, o: NetOpts): Promise<Pushed> {
  if (o.onto) return pushOnto(root, o.onto, o);
  const r = await remoteOf(root);
  const fresh = !r.upstream || r.gone || !!r.other;
  // force: the server's branch is replaced by this one – only while it is what was last fetched (--force-with-lease),
  // so commits someone else pushed meanwhile are not lost
  const force = o.force ? ['--force-with-lease'] : [];
  const args = [...force, ...(fresh ? ['-u'] : []), r.remote, `HEAD:refs/heads/${r.branch}`];
  const command = `${fresh ? `git push -u ${r.remote} ${r.branch}` : 'git push'}${o.force ? ' --force-with-lease' : ''}`;
  const p = await send(root, r.url, args, o);
  if (p.code) {
    if (o.force && /stale info|\[rejected\]/i.test(p.stderr + p.stdout)) return { ok: false, error: `the server's branch changed since it was last fetched – Update project first, then force push again`, url: r.url, command };
    if (/\[rejected\]|non-fast-forward|fetch first/i.test(p.stderr + p.stdout)) return { ok: false, behind: true, error: `the server has commits your branch does not have – pull first (or force push to replace them)`, url: r.url, command };
    return { ...netFailure(refusal(p), o.web?.url ?? r.url, o.secret), url: r.url, command };
  }
  const why = !r.upstream ? 'it was not on the server' : r.gone ? `${r.upstream} was gone from the server` : `it tracked ${r.upstream}, another branch`;
  return { ok: true, text: fresh ? `pushed ${r.branch} to ${r.remote}/${r.branch} with ${command} (${why}) – its upstream from now on` : `${o.force ? 'force pushed' : 'pushed'} ${r.branch} to ${r.upstream}`, url: r.url, command, ...(o.options ? { said: p.stderr } : {}) };
}

/** The address of a remote by its name; an address is itself ('' when there is no such remote). */
export async function remoteUrl(root: string, at: string): Promise<string> {
  const r = await git(root, ['remote', 'get-url', at]);
  return r.code ? (/[:/\\]/.test(at) ? at : '') : r.stdout.trim();
}

/** What the server has on a branch now (`onto`), as its remote's branch here; nothing in the folder changes. */
export async function gitFetch(root: string, o: NetOpts): Promise<NetResult & { url?: string }> {
  const at = o.at ?? 'origin';
  const url = await remoteUrl(root, at);
  const f = await reach(root, url, ['fetch', '--quiet', '--no-tags', at, `+refs/heads/${o.onto}:refs/remotes/${at}/${o.onto}`], o);
  return f.code ? { ...netFailure(f.stderr, o.web?.url ?? url, o.secret), url } : { ok: true, text: '', url };
}

/** Push the commits here onto a branch of the server – only when that adds commits to it (`force`: in place of what was last fetched of it). */
async function pushOnto(root: string, branch: string, o: NetOpts): Promise<Pushed> {
  const at = o.at ?? 'origin';
  const url = await remoteUrl(root, at);
  if (!url) throw new Error('the repository has no remote to push to');
  const force = o.force ? ['--force-with-lease'] : [];
  const command = ['git push', ...force, at, `HEAD:${branch}`].join(' ');
  const p = await send(root, url, [...force, at, `HEAD:refs/heads/${branch}`], o);
  if (!p.code) return { ok: true, text: `${o.force ? 'force pushed' : 'pushed'} to ${branch}`, url, command, ...(o.options ? { said: p.stderr } : {}) };
  if (o.force && /stale info/i.test(p.stderr + p.stdout)) return { ok: false, error: `${branch} changed on the server since it was last fetched – nothing was pushed. Pull first`, url, command };
  if (/\[rejected\]|non-fast-forward|fetch first/i.test(p.stderr + p.stdout)) return { ok: false, behind: true, error: `${branch} on the server has commits the work does not have – nothing was pushed`, url, command };
  return { ...netFailure(refusal(p), o.web?.url ?? url, o.secret), url, command };
}

/**
 * What the buttons of a work need to know of the repository: how many commits it has against the branch it goes into
 * (as last fetched; from `start` on, when it is known where it began), how many the server does not have yet – a push
 * sends what was there before the work began, too – and whether its branch is there. `branch`: the work's own; `stay`:
 * the commits go to `into` itself; `home`: the branch it began on, which may have them on the server.
 */
export async function workCounts(root: string, st: Extract<GitStatus, { repo: true }>, o: { branch?: string; into?: string; stay?: boolean; start?: string; home?: string }, refs = new Refs(root)): Promise<{ commits: number; unsent: number; pushed: boolean }> {
  if (st.empty) return { commits: 0, unsent: 0, pushed: false };
  const remote = st.remotes.length ? st.remotes.find((r) => st.upstream?.startsWith(`${r}/`)) ?? mainRemote(st.remotes) : undefined;
  const at = (b?: string) => (remote && b ? `refs/remotes/${remote}/${b}` : undefined);
  const here = o.into && o.into !== st.branch ? `refs/heads/${o.into}` : undefined;
  const ask = [at(o.into), at(o.branch), at(o.home), here];
  refs.read(ask.filter((x): x is string => !!x));
  const there = async (ref?: string) => (ref && (await refs.has(ref)) ? ref : undefined);
  const [start, [into, own, home, local]] = await Promise.all([o.start ? refs.knows(o.start).then((yes) => (yes ? o.start : undefined)) : undefined, Promise.all(ask.map(there))]);
  const counts = new Map<string, Promise<number>>();
  const count = (...but: Array<string | undefined>): Promise<number> => {
    const not = [...new Set(but.filter((x): x is string => !!x))];
    const key = not.join(' ');
    if (!counts.has(key)) counts.set(key, git(root, ['rev-list', '--count', 'HEAD', ...(not.length ? ['--not', ...not] : []), '--']).then((r) => Number(r.stdout.trim()) || 0));
    return counts.get(key)!;
  };
  const base = into ?? local;
  // (not known where it began – a work of an earlier version – and no branch yet: what the one it started from has is not its own)
  const before = start ? [start] : o.branch || o.stay ? [] : [home, local];
  const [commits, ahead] = await Promise.all([count(base, ...before), o.stay && into ? count(into) : own ? count(own) : base ?? home ? count(base, home) : undefined]);
  // (a branch that is not there has to go, whatever is on it)
  const unsent = ahead === undefined || (!ahead && o.branch && !own) ? commits : ahead;
  return { commits, unsent, pushed: !!own };
}

/** The branch a new work most likely goes into: the server's default one, as the clone knows it, else a usual name. */
export async function defaultInto(refs: Refs, remote = 'origin'): Promise<string | undefined> {
  const at = `refs/remotes/${remote}/`;
  refs.read([`${at}HEAD`, ...USUAL.map((b) => at + b)]);
  const head = await refs.to(`${at}HEAD`);
  if (head?.startsWith(at)) return head.slice(at.length);
  for (const b of USUAL) if (await refs.has(at + b)) return b;
  return undefined;
}

/** The branches of the server, as last fetched. */
export async function remoteBranches(root: string, remote = 'origin'): Promise<string[]> {
  const at = `refs/remotes/${remote}/`;
  return (await git(root, ['for-each-ref', '--format=%(refname)', at])).stdout.split('\n').map((l) => l.trim()).filter((l) => l.startsWith(at) && l !== `${at}HEAD`).map((l) => l.slice(at.length));
}

/**
 * A work tree that let go of its branch (so that it could be checked out elsewhere) takes it again, with what is not
 * committed in it. False: the branch is checked out in another folder, or has commits of its own – the work tree goes
 * on without it, and its commits are pushed onto it.
 */
export async function takeBranch(root: string, branch: string): Promise<boolean> {
  const [head, tip, on] = await Promise.all([git(root, ['rev-parse', 'HEAD']), git(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]), git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])]);
  if (on.stdout.trim() === branch) return true;
  if (on.stdout.trim()) return false;
  const [at, had] = [head.stdout.trim(), tip.stdout.trim()];
  if (!had) return (await git(root, ['switch', '--quiet', '--no-track', '-c', branch])).code === 0;
  const inside = async (a: string, b: string): Promise<boolean> => (await git(root, ['merge-base', '--is-ancestor', a, b])).code === 0;
  // (the branch stood on this commit once: it was written again elsewhere since, and nothing was committed here)
  const stood = async (): Promise<boolean> => (await git(root, ['rev-list', '-g', `refs/heads/${branch}`])).stdout.split('\n').includes(at);
  if (at !== had && !(await inside(at, had)) && !(await stood())) {
    // commits made here meanwhile: the branch comes along (git refuses while another folder has it)
    if (!(await inside(had, at)) || (await git(root, ['branch', '--quiet', '-f', branch, at])).code) return false;
  }
  return (await git(root, ['switch', '--quiet', branch])).code === 0;
}

/**
 * Commits of others on the branch taken into the work: brought up to them, else merged when nothing is changed in the
 * same place. A merge that does not work out is taken back – the folder is as it was – and what git said is returned.
 * One that is open there already is not touched: that is said (nothingOpen).
 */
export async function takeIn(root: string, ref: string, message?: string): Promise<string | undefined> {
  if ((await git(root, ['merge-base', '--is-ancestor', ref, 'HEAD'])).code === 0) return undefined;
  nothingOpen(root);
  if ((await git(root, ['merge-base', '--is-ancestor', 'HEAD', ref])).code === 0) {
    const up = await git(root, ['merge', '--quiet', '--ff-only', ref], process.env, 120_000);
    return up.code ? short(up.stderr || up.stdout) : undefined;
  }
  const who = (await git(root, ['config', 'user.email'])).stdout.trim() ? [] : ['-c', 'user.name=Kurultay', '-c', 'user.email=kurultay@localhost'];
  const m = await git(root, [...who, 'merge', '--quiet', ...(message ? ['-m', message] : ['--no-edit']), ref], process.env, 120_000);
  if (!m.code) return undefined;
  await git(root, ['merge', '--abort']);
  return /CONFLICT/.test(m.stdout) ? `they change the same lines (${[...m.stdout.matchAll(/CONFLICT[^\n]* in (.+)$/gm)].map((x) => x[1]).slice(0, 3).join(', ') || 'a conflict'})` : short(m.stderr || m.stdout);
}

/** Did this folder stand on a commit before? What the server has then is not somebody else's: it was written again here (amended, rebased). */
export async function stoodOn(root: string, ref: string): Promise<boolean> {
  const at = (await git(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`])).stdout.trim();
  return !!at && (await git(root, ['rev-list', '-g', 'HEAD', '--'])).stdout.split('\n').includes(at);
}

/** The branch of the work under another name (it is not on the server yet). */
export async function gitRenameBranch(root: string, from: string, to: string): Promise<void> {
  await must(root, ['branch', '-m', from, to], `could not name the branch ${to}`);
}

/** How many commits something here has that a branch does not, here or on the server. (Not known, or that branch is nowhere: none.) */
export async function commitsOn(root: string, ref: string | undefined, branch: string, remote: string): Promise<number> {
  const not = (await git(root, ['for-each-ref', '--format=%(refname)', `refs/heads/${branch}`, `refs/remotes/${remote}/${branch}`])).stdout.split('\n').map((l) => l.trim()).filter(Boolean);
  return ref && not.length ? Number((await git(root, ['rev-list', '--count', ref, '--not', ...not])).stdout.trim()) || 0 : 0;
}

/**
 * The commits of a branch that was never pushed go to the branch it was made from: that one is brought up to them and
 * checked out, and the other name goes. A work tree stands on the commits with no branch (`detached`): the branch they
 * go to may be checked out in the person's folder.
 */
export async function gitStayOn(root: string, from: string, onto: string, detached: boolean): Promise<void> {
  if (detached) await must(root, ['switch', '--quiet', '--detach'], `could not leave the branch ${from}`);
  else {
    // (another answer than no: `onto` is not there – the branch it was made from had no commit yet)
    if ((await git(root, ['merge-base', '--is-ancestor', `refs/heads/${onto}`, 'HEAD'])).code === 1) throw new Error(`${onto} has commits ${from} does not have – merge them first, or keep the branch`);
    await must(root, ['branch', '--quiet', '-f', onto, 'HEAD'], `could not bring ${onto} up to ${from}`);
    await must(root, ['switch', '--quiet', onto], `could not switch to ${onto}`);
  }
  await must(root, ['branch', '--quiet', '-D', from], `could not take away the branch ${from}`);
}

/**
 * What is said after a commit, by the status after it: how many commits are only here, and what pushing them takes
 * (`to`: where Push sends the commits of a work tree that is on no branch).
 */
export function afterCommit(st: GitStatus, sha: string, to?: string): { text: string; ahead: number; push: string } {
  const say = (text: string) => ({ text, ahead: 0, push: '' });
  const { branch, upstream, gone, ahead, remotes } = st.repo ? st : { branch: undefined, upstream: undefined, gone: undefined, ahead: 0, remotes: [] as string[] };
  if (!branch && to) return say(`Committed ${sha} – Push sends it ${to}.`);
  if (!remotes.length) return say(`Committed ${sha} on ${branch ?? 'a detached HEAD'} – there is no remote to push it to.`);
  if (!branch) return say(`Committed ${sha} – not on a branch yet, and not on the server.`);
  // (an upstream that is a branch here is on no server)
  const at = remotes.find((r) => upstream?.startsWith(`${r}/`));
  const there = !!at && !gone;
  const push = there && upstream === `${at}/${branch}` ? 'git push' : `git push -u ${at ?? mainRemote(remotes)} ${branch}`;
  const left = there ? `${ahead} commit${ahead === 1 ? '' : 's'} not on the server yet` : `${branch} is not on the server yet`;
  return { text: `Committed ${sha} on ${branch}: ${left} – push to share ${there && ahead === 1 ? 'it' : 'them'} (Push runs ${push}).`, ahead, push };
}

/**
 * A change as the Changes window reads it: the text of its files and, when that is more than is read at once, the files
 * that are only named here (`later`) – the window asks for each when the person comes to it.
 */
export interface Changes {
  diff: string;
  later?: LaterFile[];
}
export interface LaterFile extends OneFile {
  /** (not known of a new file: it was not read) */
  added?: number;
  removed?: number;
  /** its place among the others: so many characters of `diff` come before it */
  at: number;
}
/** A file of a change, as it is asked for by itself. */
export interface OneFile {
  /** from the top of the repository, as git names it: the project may be a folder in it */
  path: string;
  /** a renamed file: its old path */
  from?: string;
  /** a new one git does not have yet (the same path can be there twice: taken out of git, and new) */
  fresh?: boolean;
}

/** So much text is read at once – about 100,000 lines – and so many new files, each of which is opened. */
const AT_ONCE = 5_000_000;
const NEW_AT_ONCE = 2000;
/** A file with more than this is named, not shown. */
const ONE_FILE = 16 * 1024 * 1024;

const PATCH = ['--no-color', '--no-ext-diff', '-M'];
/** written as the window reads it, whatever the person's own git settings say */
const PLAIN = ['diff.noprefix=false', 'diff.mnemonicPrefix=false', 'diff.srcPrefix=a/', 'diff.dstPrefix=b/', 'diff.relative=false', 'diff.submodule=short', 'log.diffMerges=separate', 'log.showRoot=true'].flatMap((c) => ['-c', c]);
/** a commit against its parent; one that merges against the branch it was made on – what came in with it */
const COMMIT = ['-m', '--first-parent', '--format='];
/** a file's name in a diff, as git writes it: one with a quote, a backslash or a tab in it stands in quotes */
const named = (side: 'a' | 'b', path: string) => (/["\\\p{Cc}]/u.test(path) ? `"${side}/${path.replace(/["\\]/g, '\\$&').replace(/\p{Cc}/gu, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`)}"` : `${side}/${path}`);
/** a file that cannot be shown, and why – as git writes what is not a line of it */
const notShown = (path: string, why: string) => `diff --git ${named('a', path)} ${named('b', path)}\n\\ Not shown: ${why}\n`;
const MB = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** What `git diff …` or `git show …` tells, up to `max` characters; the files beyond that by their names and line counts. */
async function changes(root: string, verb: 'diff' | 'show', rest: string[], max: number): Promise<{ diff: string; later: LaterFile[] }> {
  // (some large files are no reason to ask for each of the others by itself; "--": a file can be called HEAD)
  const all = await git(root, [...PLAIN, verb, ...PATCH, ...rest, '--'], process.env, 60_000, undefined, 4 * ONE_FILE);
  // (ended: it is even more than that, or took too long)
  if (all.code && !all.ended) throw new Error(`git ${verb}: ${short(all.stderr || all.stdout) || 'it failed'}`);
  if (!all.code && all.stdout.length <= max) return { diff: all.stdout, later: [] };
  const files = [...parseNumstat(await must(root, [...PLAIN, verb, ...PATCH, '--numstat', '-z', ...rest, '--'], `git ${verb}`))];
  // (no line of a file begins like this: git puts a sign before each; a file that became a link has two such parts)
  const texts = all.code ? [] : all.stdout.split(/(?<=\n)(?=diff --)/);
  const later: LaterFile[] = [];
  let diff = '';
  files.forEach(([path, { from, added, removed }], i) => {
    const text = texts.length === files.length ? texts[i] : undefined;
    if (text !== undefined && diff.length + text.length <= max) diff += text;
    else later.push({ path, from, added, removed, at: diff.length });
  });
  return { diff, later };
}

/** A path as git is asked for it. One that is not UTF-8 came with a U+FFFD for each letter that is not: whatever stands there. */
const spec = (path: string) => (path.includes('\ufffd') ? `:(top,glob)${path.replace(/[*?[\]\\]/g, '\\$&').replace(/\ufffd+/g, '*')}` : `:(top,literal)${path}`);

/** What `git diff …` or `git show …` tells of one file */
async function ofFile(root: string, { path, from }: OneFile, args: string[]): Promise<{ path: string; diff: string }> {
  const r = await git(root, [...PLAIN, args[0], ...PATCH, ...args.slice(1), '--', ...(from ? [spec(from)] : []), spec(path)], process.env, 60_000, undefined, ONE_FILE);
  if (r.ended) return { path, diff: notShown(path, /git took more than .*/.exec(r.stderr)?.[0] ?? `its changes are more than ${MB(ONE_FILE)}`) };
  if (r.code) throw new Error(`git ${args[0]}: ${short(r.stderr || r.stdout) || 'it failed'}`);
  return { path, diff: r.stdout };
}

/**
 * The files asked for, in their order, until they are much together – the first one always; the window asks for the
 * others again. Git reads some at once, each is a process; how large a new file is, nobody said: one after another.
 */
async function upTo(files: OneFile[], read: (f: OneFile) => Promise<{ path: string; diff: string }>): Promise<Array<{ path: string; diff: string }>> {
  const got: Array<{ path: string; diff: string }> = [];
  for (let size = 0; got.length < files.length && size < AT_ONCE; ) {
    const next = files.slice(got.length, got.length + 4);
    const fresh = next.findIndex((f) => f.fresh);
    const some = await Promise.all((fresh < 0 ? next : next.slice(0, fresh || 1)).map(read));
    got.push(...some);
    size += some.reduce((n, f) => n + f.diff.length, 0);
  }
  return got;
}

/** a commit's full id: only a hex id that git resolves to a commit of this repository is read */
async function commitOf(root: string, sha: string): Promise<string> {
  if (!/^[0-9a-f]{4,64}$/i.test(sha)) throw new Error('not a commit id');
  const id = await git(root, ['rev-parse', '--verify', '-q', `${sha}^{commit}`]);
  if (id.code) throw new Error(`no commit ${sha} here`);
  return id.stdout.trim();
}

/**
 * One commit of the Git panel's list as a diff (what it changed against its parent; the first commit: everything it
 * added).
 */
export async function gitCommitDiff(root: string, sha: string, max = AT_ONCE): Promise<Changes & { sha: string; subject: string; author: string; at: string }> {
  const full = await commitOf(root, sha);
  const [head, all] = await Promise.all([must(root, ['show', '-s', '--format=%h%x1f%s%x1f%an%x1f%aI', full], 'git show'), changes(root, 'show', [...COMMIT, full], max)]);
  const [short7, subject, author, at] = head.trim().split('\x1f');
  return { ...all, sha: short7 || full.slice(0, 7), subject: subject ?? '', author: author ?? '', at: at ?? '' };
}

/** Some files of a commit, each as a diff: those gitCommitDiff only named (`upTo` much at once). */
export async function gitCommitFiles(root: string, sha: string, files: OneFile[]): Promise<Array<{ path: string; diff: string }>> {
  const full = await commitOf(root, sha);
  return upTo(files, (f) => ofFile(root, f, ['show', ...COMMIT, full]));
}

/** What is staged, as a diff for the model that writes the commit message (cut to `max` characters). */
export async function stagedDiff(root: string, max = 24_000): Promise<{ diff: string; files: string[] }> {
  const empty = (await git(root, ['rev-parse', '--verify', '-q', 'HEAD'])).code !== 0;
  const names = (await git(root, ['diff', '--cached', '--name-only', ...(empty ? ['--root'] : [])])).stdout.split('\n').filter(Boolean);
  const diff = (await git(root, ['diff', '--cached', '--no-color', '--no-ext-diff', ...(empty ? ['--root'] : [])], process.env, 60_000)).stdout;
  return { diff: diff.length > max ? `${diff.slice(0, max)}\n… (cut: ${diff.length - max} more characters)` : diff, files: names };
}

/** The tree with nothing in it, which git knows without having it (an older git does not say its format: SHA-1). */
const emptyTree = (format?: string) => createHash(format === 'sha256' ? 'sha256' : 'sha1').update('tree 0\0').digest('hex');

/** What git lists as changed, what it is changed against (no commit yet: nothing at all), and the top of the repository */
async function changed(root: string): Promise<{ files: GitFile[]; base: string[]; top: string }> {
  // only the status (a rename shows with both names) and whether there is a commit at all – not the whole panel's
  // seven commands: a click opens the file at once
  const [all, head, up] = await Promise.all([git(root, ['status', '--porcelain=v2', '-z', '--untracked-files=all']), git(root, ['rev-parse', '--verify', '-q', 'HEAD']), git(root, ['rev-parse', '--show-toplevel', '--show-object-format'])]);
  if (all.code) throw new Error(short(all.stderr) || 'not a git repository');
  // (the project can be a link to a folder in the repository: git says where its top is)
  const [top = '', format] = up.stdout.split(/\r?\n/);
  return { files: parseStatus(all.stdout).files, base: [head.code ? emptyTree(format) : 'HEAD'], top: top || root };
}

/**
 * The changed files of the Git panel as a diff against the last commit – what is staged and what is not, together; a
 * new file not yet added as all added lines. The tracked ones first, then each new one.
 */
export async function gitChanges(root: string, max = AT_ONCE): Promise<Changes> {
  const { files, base, top } = await changed(root);
  const fresh = files.filter((f) => f.untracked);
  const { diff, later } = fresh.length < files.length ? await changes(root, 'diff', base, max) : { diff: '', later: [] };
  // the new files are read here, not one git each: thousands of them took minutes and the window never opened
  const parts = [diff];
  let size = diff.length;
  let i = 0;
  for (; i < Math.min(fresh.length, NEW_AT_ONCE) && size < max; i += 32) {
    const some = fresh.slice(i, i + 32);
    const texts = await Promise.all(some.map((f) => newFileDiff(top, f.path, max - size)));
    texts.forEach((text, k) => {
      if (text === undefined || size + text.length > max) return void later.push({ path: some[k].path, fresh: true, at: size });
      parts.push(text);
      size += text.length;
    });
  }
  for (const f of fresh.slice(i)) later.push({ path: f.path, fresh: true, at: size });
  return { diff: parts.join(''), later };
}

/**
 * Some of the changed files, each as such a diff – those gitChanges only named. `diff` is empty when there is no such
 * change (any more): of the folder nothing is read but what git knows, or lists as new. `upTo` much at once.
 */
export async function gitFilesDiff(root: string, files: OneFile[]): Promise<Array<{ path: string; diff: string }>> {
  const { files: all, base, top } = await changed(root);
  const [fresh, tracked] = [true, false].map((is) => new Set(all.filter((f) => f.untracked === is).map((f) => f.path)));
  return upTo(files, async (f) => {
    // (it can have been staged since it was named, or taken back)
    if (fresh.has(f.path) && (f.fresh || !tracked.has(f.path))) return { path: f.path, diff: (await newFileDiff(top, f.path)) ?? notShown(f.path, `the file has more than ${MB(ONE_FILE)}`) };
    return f.fresh && !tracked.has(f.path) ? { path: f.path, diff: '' } : ofFile(root, f, ['diff', ...base]);
  });
}

/** A new file as git shows it (all lines added) – read directly; a binary one is only named. Not read when it has more than `max`. */
async function newFileDiff(top: string, path: string, max = ONE_FILE): Promise<string | undefined> {
  // (git names a new folder only when it is one of its own)
  if (path.endsWith('/')) return notShown(path, 'it is a git repository of its own');
  const at = join(top, path);
  let buf: Buffer;
  let link = false;
  try {
    const st = await lstat(at);
    link = st.isSymbolicLink();
    if (!st.isFile() && !link) return '';
    if (st.size > max) return undefined;
    // (of a link what it names, as git has it: what is there may be outside the project)
    buf = link ? Buffer.from(await readlink(at)) : await readFile(at);
  } catch (e) {
    // (gone since git listed it, or it cannot be opened: another program has it)
    if (!absent(at)) return notShown(path, `it could not be read (${errorMessage(e)})`);
    return path.includes('\ufffd') ? notShown(path, 'its name is not UTF-8') : '';
  }
  const name = named('b', path);
  const head = `diff --git ${named('a', path)} ${name}\nnew file mode ${link ? '120000' : '100644'}\n`;
  if (buf.subarray(0, 8000).includes(0)) return `${head}Binary files /dev/null and ${name} differ\n`;
  const text = buf.toString('utf8');
  if (!text.length) return head;
  const lines = text.replace(/\r?\n$/, '').split(/\r?\n/);
  return `${head}--- /dev/null\n+++ ${name}\n@@ -0,0 +1${lines.length === 1 ? '' : `,${lines.length}`} @@\n${lines.map((l) => `+${l}`).join('\n')}\n${/\r?\n$/.test(text) ? '' : '\\ No newline at end of file\n'}`;
}

/** A model's answer as a commit message: no thinking, fences, quotes or "Commit message:" in front. */
export function commitMessageOf(answer: string): string {
  // (one that begins with its header is no thought: it may speak of the mark)
  let t = (CONVENTIONAL.test(answer.trimStart()) ? answer : unthought(answer)).trim();
  const fence = /```[a-z]*\n([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  t = t.replace(/^(commit message|message)\s*:\s*/i, '').replace(/^["'`]+|["'`]+$/g, '').trim();
  return t;
}
