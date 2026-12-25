import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { kurultayHome, type GitLabConfig } from '../config.js';
import { gitAgain } from '../util/git-again.js';
import { anew, pastLocks, real } from '../util/git-lock.js';
import { mainRemote, overHttps, remoteHost, remoteKind, remoteUser, sshPassEnv, sshRefused, webRefused } from '../util/git-remote.js';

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
  /** SSH refused the sign-in, and the token of Settings › Git was no way round it: the address the person's passphrase is for */
  sshRefused?: string;
}

/** the git commands that reach a server */
const NETWORK = new Set(['clone', 'fetch', 'pull', 'push', 'ls-remote', 'submodule']);
/** servers that refused SSH and took the token over HTTPS: asked over HTTPS at once from then on (until Kurultay closes) */
const webHosts = new Set<string>();
/** what the person typed for SSH, by user@host – in memory only, until Kurultay closes */
const sshPasses = new Map<string, string>();
const sshName = (url: string) => `${remoteUser(url) ?? ''}@${remoteHost(url)}`;

/** The passphrase of the person's SSH key (or the password of the SSH user): every git command to that server has it from now on. */
export function useSshPass(url: string, pass: string): void {
  sshPasses.set(sshName(url), pass);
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

/**
 * Windows: a path of more than 260 characters – the deep package folders of a Java project under
 * the work folder – is refused by git ("Filename too long") unless core.longpaths is on. Every git
 * command of Kurultay turns it on; a clone keeps it in its own config, so later commands in it (the
 * agent's, the build's, yours) can check such files out too.
 */
export function longPaths(platform: NodeJS.Platform = process.platform): string[] {
  return platform === 'win32' ? ['-c', 'core.longpaths=true'] : [];
}

/** File names as they are: git writes one with letters beyond ASCII as escapes in quotes ("\303\266.txt"), and no file of that name is found. */
export const PLAIN_NAMES = ['-c', 'core.quotepath=off'];

const SCHANNEL = ['-c', 'http.sslBackend=schannel'];
const CERT_TROUBLE = /SSL certificate problem|unable to get local issuer certificate|self[- ]signed certificate|certificate verify failed|server certificate verification failed|SSL peer certificate or SSH remote key was not OK/i;

/**
 * A git command that failed on the server's certificate while git used its own list (a backend the
 * user chose: Git for Windows set up with OpenSSL writes http.sslBackend=openssl, so the Windows store –
 * with the company's certificate – was not asked): the same command with the Windows store. Its
 * arguments, or none when it is not that. From then on every git command of Kurultay uses the store.
 */
export function schannelRetry(args: string[], stderr: string, platform: NodeJS.Platform = process.platform): string[] | undefined {
  if (platform !== 'win32' || process.env.KURULTAY_GIT_SCHANNEL === '0') return undefined;
  if (!CERT_TROUBLE.test(stderr) || args.some((a) => /^http\.sslBackend=/i.test(a))) return undefined;
  tlsArgs = Promise.resolve(SCHANNEL);
  return [...SCHANNEL, ...args];
}

/** what Kurultay itself asks git about its settings */
const ask = (args: string[], cwd?: string): Promise<GitResult> =>
  gitAgain(() => new Promise((resolve) => execFile('git', args, { cwd, timeout: 10_000, windowsHide: true }, (err, stdout, stderr) => resolve({ code: err ? 1 : 0, stdout: String(stdout), stderr: String(stderr) }))));
const gitConfigCode = async (args: string[]): Promise<number> => (await ask(args)).code;
/** what git knows of a repository's settings, in one line ('': nothing) */
const setting = async (args: string[], cwd?: string): Promise<string> => {
  const r = await ask(args, cwd);
  return r.code ? '' : r.stdout.trim();
};

/**
 * The git folders that are Kurultay's own, of the repository or work tree in `dir`: those of its clones, and what git
 * keeps for a work tree Kurultay made – also for one of a folder of the person's, whose own git folder is not among them.
 */
export function ownGitDirs(dir: string): string[] {
  const at = join(dir, '.git');
  const own = statSync(at).isDirectory() ? at : resolve(dir, /^gitdir: (.+)$/m.exec(readFileSync(at, 'utf8'))?.[1]?.trim() ?? '');
  // (the branches and the settings of a work tree are in the repository it is of)
  const common = join(own, 'commondir');
  const shared = existsSync(common) ? resolve(own, readFileSync(common, 'utf8').trim()) : own;
  const atHome = (d: string) => real(d).startsWith(real(kurultayHome()) + sep);
  // outside its home – in the Clone folder of the settings, where the person may keep projects of theirs – by the names
  // Kurultay gives (see issueWorkPaths and localWorkTree)
  const url = /^\s*url = (.+)$/m.exec(readFileSync(join(shared, 'config'), 'utf8'))?.[1];
  const clone = atHome(shared) || (!!url && basename(dirname(shared)) === repoSlug(url));
  const tree = clone || atHome(dir) || (own !== shared && /[\\/]local[\\/][^\\/]+-[0-9a-f]{8}[\\/][^\\/]+$/.test(resolve(dir)));
  return [...new Set([...(tree ? [own] : []), ...(clone ? [shared] : [])])];
}

export class GitRepo {
  constructor(
    readonly dir: string,
    private readonly cfg: GitLabConfig = {},
    /** a stop ends the git command that runs (a clone, a fetch, a submodule update) */
    private readonly signal?: AbortSignal,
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
    signInFirst(env, this.cfg, user, pass);
    // an empty helper first drops the configured ones (Git Credential Manager would ask in a window)
    return { args: ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo "username=$KURULTAY_GIT_USER"; echo "password=$KURULTAY_GIT_PASS"; }; f'], env };
  }

  async git(args: string[], opts: { cwd?: string; allowFail?: boolean; timeoutMs?: number; env?: Record<string, string> } = {}): Promise<GitResult> {
    const { args: pre, env: authEnv } = this.auth();
    const env = opts.env ? { ...authEnv, ...opts.env } : authEnv;
    const tls = await windowsTls();
    this.signal?.throwIfAborted();
    const cwd = opts.cwd ?? this.dir;
    const once = (all: string[], runEnv: NodeJS.ProcessEnv) =>
      pastLocks((again) => gitAgain(() => new Promise<GitResult>((resolve, reject) => {
        execFile('git', again ? anew(all) : all, { cwd, env: runEnv, maxBuffer: 64 * 1024 * 1024, timeout: opts.timeoutMs ?? 10 * 60_000, signal: this.signal }, (err, stdout, stderr) => {
          if (this.signal?.aborted) return reject(this.signal.reason ?? err);
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
          resolve({ code, stdout: String(stdout), stderr: redact(String(stderr), runEnv) });
        });
      })), () => ownGitDirs(cwd), { signal: this.signal });
    const run = async (more: string[] = [], runEnv = env) => {
      const all = [...tls, ...longPaths(), ...PLAIN_NAMES, ...pre, ...more, ...args];
      const r = await once(all, runEnv);
      // the server's certificate refused by git's own list: once more with the Windows store
      const again = r.code ? schannelRetry(all, r.stderr) : undefined;
      return again ? once(again, runEnv) : r;
    };
    const ssh = NETWORK.has(args[0]) ? await this.sshRemote(args, opts.cwd) : undefined;
    const r = ssh ? await this.overSsh(ssh, run, env) : await run();
    if (r.code && !opts.allowFail) throw new GitError(`git ${args[0]} failed (${r.code}): ${r.stderr.trim().slice(0, 600)}`);
    return r;
  }

  private mainRemote?: Promise<string>;
  /** the name of the repository's remote (origin in every clone of Kurultay's; a person's may have another) */
  remote(): Promise<string> {
    return (this.mainRemote ??= this.git(['remote'], { allowFail: true }).then((r) => mainRemote(r.stdout.split('\n').map((x) => x.trim()).filter(Boolean))));
  }

  /** the SSH address a command goes to: the one it names (clone, ls-remote), else the remote's; none: not SSH */
  private async sshRemote(args: string[], cwd = this.dir): Promise<{ url: string; raw: string } | undefined> {
    const named = args[0] === 'clone' || args[0] === 'ls-remote' ? args.slice(1).find((a) => remoteKind(a) !== 'local') : undefined;
    if (named) return remoteKind(named) === 'ssh' ? { url: named, raw: named } : undefined;
    if (args[0] === 'clone') return undefined;
    const at = await this.remote();
    const url = await setting(['remote', 'get-url', at], cwd);
    return remoteKind(url) === 'ssh' ? { url, raw: (await setting(['config', '--get', `remote.${at}.url`], cwd)) || url } : undefined;
  }

  /**
   * A command to a server by SSH. The person's own SSH set-up first; refused, the same repository over HTTPS with the
   * token of Settings › Git; refused there too, `sshRefused` says so and the caller asks the person for the passphrase.
   */
  private async overSsh(ssh: { url: string; raw: string }, run: (more?: string[], env?: NodeJS.ProcessEnv) => Promise<GitResult>, env: NodeJS.ProcessEnv): Promise<GitResult> {
    const host = remoteHost(ssh.url);
    const web = overHttps(ssh.url, this.cfg, ssh.raw);
    if (web && webHosts.has(host)) {
      const r = await run(web.args);
      if (!r.code || !webRefused(r.stderr)) return r;
      webHosts.delete(host);
    }
    const pass = sshPasses.get(sshName(ssh.url));
    let sshEnv = env;
    if (pass !== undefined) {
      const own = await setting(['config', '--get', 'core.sshCommand'], existsSync(this.dir) ? this.dir : undefined);
      sshEnv = { ...env, ...sshPassEnv(env.GIT_SSH_COMMAND || own || 'ssh', pass, join(kurultayHome(), 'bin')) };
    }
    const r = await run([], sshEnv);
    if (!r.code || !sshRefused(r.stderr)) return r;
    // (a wrong one is not tried again)
    if (pass !== undefined && sshPasses.get(sshName(ssh.url)) === pass) sshPasses.delete(sshName(ssh.url));
    if (!web) return { ...r, sshRefused: ssh.url };
    const w = await run(web.args);
    if (!w.code || !webRefused(w.stderr)) {
      webHosts.add(host);
      return w;
    }
    const why = w.stderr.trim().split('\n').filter(Boolean).at(-1) ?? '';
    return { ...r, stderr: `${r.stderr.trim().split('\n')[0]} – and over HTTPS with the token of Settings › Git: ${why}\n${r.stderr}`, sshRefused: ssh.url };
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
    // a failure says the address it used: the one to compare with the server's in Settings › Git
    const from = (e: unknown) => (e instanceof GitError ? new GitError(`${e.message.replace(/^git (\S+) failed/, (_m, verb: string) => `git ${verb} of ${addressOf(url)} failed`)}`) : e);
    if (!existsSync(join(this.dir, '.git'))) {
      mkdirSync(this.dir, { recursive: true });
      await this.git(['clone', '--quiet', ...(longPaths().length ? ['--config', 'core.longpaths=true'] : []), url, '.'], { timeoutMs: 30 * 60_000 }).catch((e: unknown) => {
        throw from(e);
      });
    } else {
      // (written only when it is not so already: on Windows another git command – the Git panel's look, say – cannot read
      // the config while it is written, see gitAgain)
      const has = async (name: string, value: string) => (await this.git(['config', '--local', '--get', name], { allowFail: true })).stdout.trim() === value;
      // a clone of an earlier version: long paths from now on
      if (longPaths().length && !(await has('core.longpaths', 'true'))) await this.git(['config', 'core.longpaths', 'true'], { allowFail: true });
      if (!(await has('remote.origin.url', url))) await this.git(['remote', 'set-url', 'origin', url]);
      await this.git(['fetch', '--quiet', '--prune', 'origin'], { timeoutMs: 30 * 60_000 }).catch((e: unknown) => {
        throw from(e);
      });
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
   * on), otherwise it is reset to where the branch is on the server. `detached`: no branch yet (Manual work – the
   * person is asked for it at the first commit), unless it is there already.
   */
  async issueTree(dir: string, branch: string, keep: boolean, detached = false): Promise<{ tree: GitRepo; target: string; continued: boolean; kept: boolean; submodules: { paths: string[]; error?: string } }> {
    const { target, start, continued } = await this.startOf(branch);
    const tree = new GitRepo(dir, this.cfg, this.signal);
    const noBranch = detached && !continued;
    let kept = false;
    if (existsSync(join(dir, '.git'))) {
      if (keep) {
        kept = true;
        await tree.upTo(branch);
      } else {
        await tree.git(['reset', '--quiet', '--hard']);
        await tree.git(['clean', '-fdq', '-e', '.kurultay']);
        await tree.git(noBranch ? ['checkout', '--quiet', '--detach', start] : ['checkout', '--quiet', '-B', branch, start]);
      }
    } else {
      // the shared clone stays detached so every branch can live in a work tree of its own
      await this.git(['checkout', '--quiet', '--detach'], { allowFail: true });
      await this.git(['worktree', 'prune']);
      mkdirSync(join(dir, '..'), { recursive: true });
      // (Manual: a branch of earlier work that is here goes on as it is, with what was never sent)
      const here = detached && (await this.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true })).code === 0;
      await this.git(here ? ['worktree', 'add', '--quiet', '--force', dir, branch] : noBranch ? ['worktree', 'add', '--quiet', '--force', '--detach', dir, start] : ['worktree', 'add', '--quiet', '--force', '-B', branch, dir, start]);
      if (here) await tree.upTo(branch);
    }
    return { tree, target, continued, kept, submodules: await tree.submodules() };
  }

  /**
   * What others pushed to the branch meanwhile (a merge request's comments fixed in Review), taken into a work tree that
   * is on it: only when nothing here is lost by it (git refuses otherwise, and it stays as it is).
   */
  async upTo(branch: string): Promise<void> {
    const on = (await this.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim();
    if (on === branch) await this.git(['merge', '--quiet', '--ff-only', `refs/remotes/${await this.remote()}/${branch}`], { allowFail: true });
  }

  async defaultBranch(): Promise<string> {
    const at = `refs/remotes/${await this.remote()}/`;
    const head = await this.git(['symbolic-ref', '--quiet', `${at}HEAD`], { allowFail: true });
    const name = head.stdout.trim().slice(at.length);
    if (head.code === 0 && name) return name;
    for (const b of ['main', 'master', 'develop']) if ((await this.git(['rev-parse', '--verify', '--quiet', at + b], { allowFail: true })).code === 0) return b;
    throw new GitError(`cannot find the default branch of ${await this.remote()} – set gitlab.targetBranch`);
  }

  /** Files changed in the work tree (Kurultay's state excluded). */
  async changed(): Promise<string[]> {
    // (-z: the names as they are – letters beyond ASCII come as escapes otherwise, and such a file was left out of the commit)
    const parts = (await this.git(['status', '--porcelain', '--untracked-files=all', '-z'])).stdout.split('\0').filter(Boolean);
    const files: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      files.push(parts[i]!.slice(3));
      if (/^[RC]/.test(parts[i]!)) i++; // a rename's old name
    }
    return files.filter((p) => !p.startsWith('.kurultay/'));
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

  /**
   * The commits after `base` with the messages `reword` gives (undefined: kept as it is): the same
   * trees and authors, the work tree and index untouched. Returns how many were renamed. Commits the
   * server has already are left as they are (the branch would no longer follow the server's), and so
   * is a history with merges in it (it cannot be written again as one line).
   */
  async reword(from: string, reword: (message: string) => string | undefined): Promise<number> {
    if ((await this.git(['rev-list', '--merges', '-n', '1', `${from}..HEAD`])).stdout.trim()) return 0;
    const first = (await this.git(['rev-list', '--reverse', `${from}..HEAD`, '--not', '--remotes'])).stdout.split('\n')[0]?.trim();
    if (!first) return 0;
    const base = (await this.git(['rev-parse', `${first}^`])).stdout.trim();
    const list = (await this.git(['rev-list', '--reverse', `${base}..HEAD`])).stdout.split('\n').filter(Boolean);
    const plan = await Promise.all(list.map(async (c) => ({ c, msg: (await this.git(['log', '-1', '--format=%B', c])).stdout.replace(/\s+$/, '') })));
    const renamed = plan.map((p) => reword(p.msg));
    if (!renamed.some((m) => m !== undefined)) return 0;
    let parent = base;
    for (let i = 0; i < plan.length; i++) {
      const { c, msg } = plan[i];
      const [name, email, date, cname, cemail] = (await this.git(['log', '-1', '--format=%an%x00%ae%x00%aI%x00%cn%x00%ce', c])).stdout.trim().split('\0');
      const tree = (await this.git(['rev-parse', `${c}^{tree}`])).stdout.trim();
      const env = { GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: cname || name, GIT_COMMITTER_EMAIL: cemail || email };
      parent = (await this.git(['commit-tree', tree, '-p', parent, '-m', renamed[i] ?? msg], { env })).stdout.trim();
    }
    await this.git(['reset', '-q', '--soft', parent]);
    return renamed.filter((m) => m !== undefined).length;
  }

  /**
   * The commits made here that are not in `not`, the newest first: not what was merged in, nor what others committed
   * and was pulled into the same line. `sure`: false when none is by this folder's committer – all of the line then
   * (an agent may commit under a name of its own).
   */
  async madeHere(not: string[]): Promise<{ commits: string[]; sure: boolean }> {
    const line = (await this.git(['log', '--first-parent', '--no-merges', '--format=%H %ce', 'HEAD', '--not', ...not], { allowFail: true })).stdout.split('\n').filter(Boolean).map((l) => l.split(' '));
    const me = (await this.git(['config', 'user.email'], { allowFail: true })).stdout.trim() || 'kurultay@localhost';
    const mine = line.filter(([, by]) => by === me);
    return { commits: (mine.length ? mine : line).map(([sha]) => sha!), sure: mine.length > 0 };
  }

  /** Push the branch; `options` are git push options (GitLab creates the merge request from them). */
  async push(branch: string, options: string[] = []): Promise<GitResult> {
    return this.git(['push', '--force-with-lease', ...options.flatMap((o) => ['-o', o]), '-u', await this.remote(), branch], { timeoutMs: 30 * 60_000 });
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

/** What a merge request is opened with. `pushed`: its branch is on the server already; `url`: what the server said to that push. */
export interface RequestToOpen {
  branch: string;
  target: string;
  title: string;
  description: string;
  pushed?: boolean;
  url?: string;
}

/** The push options with which GitLab opens a merge request from the push itself, with no token. (git takes no new line in one: GitLab reads "\n" as one.) */
export function requestOptions(mr: Pick<RequestToOpen, 'target' | 'title' | 'description'>): string[] {
  const line = (s: string) => s.replace(/\r?\n/g, '\\n');
  return ['merge_request.create', `merge_request.target=${mr.target}`, `merge_request.title=${line(mr.title)}`, `merge_request.description=${line(mr.description.slice(0, 2000))}`, 'merge_request.remove_source_branch'];
}

/** The address of a merge request in the server's words to a push: the one it opened (or that is open), else the page that opens one. */
export function requestSaid(out: string): string | undefined {
  return /(https?:\/\/\S+\/-\/merge_requests\/\d+)/.exec(out)?.[1] ?? /(https?:\/\/\S+merge_requests\/new\S*)/.exec(out)?.[1];
}

/** The server's page that opens a merge request from a branch (none: the repository is at no web address). */
function newRequestPage(repoUrl: string, cfg: GitLabConfig, mr: Pick<RequestToOpen, 'branch' | 'target'>): string | undefined {
  if (remoteKind(repoUrl) === 'local') return undefined;
  try {
    const { base, path } = projectOf(repoUrl, cfg.url);
    return `${base}/${path}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(mr.branch)}&merge_request%5Btarget_branch%5D=${encodeURIComponent(mr.target)}`;
  } catch {
    return undefined;
  }
}

/**
 * Open (or find) the merge request of a branch. With a token through the API; without one the branch is pushed with
 * GitLab's push options, which open it on the server – a push that has nothing to send opens none: then it is the page
 * that does.
 */
export async function openMergeRequest(repo: GitRepo, repoUrl: string, cfg: GitLabConfig, mr: RequestToOpen, doFetch: typeof fetch = fetch): Promise<MergeRequest | undefined> {
  if (!cfg.token) {
    const r = mr.pushed ? undefined : await repo.push(mr.branch, requestOptions(mr));
    const url = mr.url ?? (r ? requestSaid(`${r.stdout}\n${r.stderr}`) : undefined) ?? newRequestPage(repoUrl, cfg, mr);
    return url ? { url } : undefined;
  }
  if (!mr.pushed) await repo.push(mr.branch);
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
/**
 * The configured server's address (Settings › Git): where git sends the credentials with its first request. git
 * itself sends them only after a 401, by the strongest way the server offers – Azure DevOps Server (IIS) offers
 * Windows sign-in (Negotiate, NTLM), with which a token is no password: "Authentication failed", while the API,
 * which sends Basic with the token, works. The same Basic sign-in goes with every request to that server
 * (http.<server>.extraHeader, as its documentation says for a token). It is handed to git in the environment
 * (GIT_CONFIG_COUNT: git 2.31 or newer, else the helper alone) – never on the disk, in the URL or the command line.
 */
function signInFirst(env: NodeJS.ProcessEnv, cfg: GitLabConfig, user: string, pass: string): void {
  let origin: string | undefined;
  for (const v of [cfg.url, cfg.repo]) {
    if (origin || !v || !/^https?:\/\//i.test(v.trim())) continue;
    try {
      origin = new URL(v.trim()).origin;
    } catch {
      /* not an address */
    }
  }
  if (!origin || origin === 'null') return;
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  env.KURULTAY_GIT_BASIC = Buffer.from(`${user}:${pass}`).toString('base64');
  env[`GIT_CONFIG_KEY_${n}`] = `http.${origin}/.extraHeader`;
  env[`GIT_CONFIG_VALUE_${n}`] = `Authorization: Basic ${env.KURULTAY_GIT_BASIC}`;
  env.GIT_CONFIG_COUNT = String(n + 1);
}

/** An address as it can be shown: without a user name or password in it. */
export function addressOf(url: string): string {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return url;
    u.username = '';
    u.password = '';
    return u.toString();
  } catch {
    return url;
  }
}

function redact(text: string, env: NodeJS.ProcessEnv): string {
  let out = text;
  for (const v of [env.KURULTAY_GIT_PASS, env.KURULTAY_GIT_BASIC, env.KURULTAY_SSH_PASS]) if (v && v.length > 3) out = out.split(v).join('***');
  return out;
}

/**
 * The branch of an issue: the configured prefix joined with the issue key ("feature/" + ABC-12 →
 * feature/ABC-12; a "{key}" in the prefix marks where the key goes). Names git would refuse
 * are reported before anything is cloned.
 */
export function branchName(key: string, prefix = 'kurultay/', words?: string): string {
  const p = prefix.trim() || 'kurultay/';
  const base = p.includes('{key}') ? p.split('{key}').join(key) : `${p}${key}`;
  const name = words ? `${base}-${words}` : base;
  const why = branchProblem(name);
  if (why) throw new GitError(`Settings › Git › Branch of a Jira issue "${prefix}" gives the branch name "${name}", which git does not accept (${why})`);
  return name;
}

/** why git would refuse a branch name (git check-ref-format), or nothing */
export function branchProblem(name: string): string | undefined {
  if (!name) return 'it is empty';
  if (/[\s~^:?*[\\\x00-\x1f\x7f]/.test(name)) return 'no spaces or ~ ^ : ? * [ \\';
  if (name.includes('..')) return 'no ".."';
  if (name.includes('//')) return 'no "//"';
  if (name.includes('@{') || name === '@') return 'no "@{"';
  if (/^[/.-]|[/.]$|\.lock$|\/\./.test(name)) return 'it may not begin with / . - or end with / . .lock';
  return undefined;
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
 * "fix: show threat id column", no scope (the issue key goes in the commit body). Without the
 * model's words: the type guessed from the summary, and the summary, shortened.
 */
/** a Conventional Commits header: `fix: …`, `feat(ui)!: …` */
const CONVENTIONAL = new RegExp(`^(${COMMIT_TYPES.join('|')})(\\(([^)]*)\\))?!?: \\S`);

/** Branches a commit on which is most likely a slip: the shared ones (main, master, dev, develop) and the merge requests' target. */
export function sharedBranch(branch: string | undefined, target?: string): boolean {
  if (!branch) return false;
  return ['main', 'master', 'dev', 'develop', 'development', ...(target ? [target] : [])].includes(branch);
}

/** The person's commit message with the issue it is for in its body (`Refs: KEY`, as a line of its own at the end) – as it is when it names the issue. */
export function withIssue(message: string, key: string): string {
  const msg = message.replace(/\r\n?/g, '\n').trim();
  if (!msg || new RegExp(`(^|[^A-Za-z0-9])${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9])`, 'i').test(msg)) return msg;
  // (after "Co-authored-by: …": with the other trailers, not in a paragraph of its own)
  const last = msg.split(/\n{2,}/).slice(1).at(-1);
  return `${msg}${last?.split('\n').every((l) => /^[A-Za-z][A-Za-z-]*: \S/.test(l)) ? '\n' : '\n\n'}Refs: ${key}`;
}

/**
 * An agent's commit message named the Conventional Commits way, the issue key in the body
 * (`Refs: KEY`) rather than in the header; undefined when it already is. Its own words stay:
 * "KUR-1: discount applied" → "fix: discount applied".
 */
export function conventionalMessage(message: string, key: string, type: string): string | undefined {
  const [subject, ...rest] = message.split('\n');
  const m = CONVENTIONAL.exec(subject);
  const keyRe = new RegExp(`\\[?\\b${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b\\]?`, 'i');
  if (m && !(m[3] && keyRe.test(m[3]))) return undefined;
  let words = subject.trim();
  let own = type;
  let scope = '';
  if (m) {
    own = m[1];
    words = subject.slice(subject.indexOf(':') + 1);
  } else {
    // "KUR-1: …", "[KUR-1] …", "Fix: …", "fix(KUR-1) …"
    words = words.replace(keyRe, '').replace(/^[\s:/-]+/, '');
    const t = /^([A-Za-z]+)(\([^)]*\))?!?\s*:\s*/.exec(words);
    if (t && (COMMIT_TYPES as readonly string[]).includes(t[1].toLowerCase())) {
      own = t[1].toLowerCase();
      words = words.slice(t[0].length);
    } else if (t && !t[2]) {
      // "parser: handle x": the word before the colon is where the change is – its scope
      scope = t[1].toLowerCase();
      words = words.slice(t[0].length);
    }
  }
  words = words.replace(keyRe, '').replace(/^[\s:/-]+/, '');
  const head = scope ? `${own}(${scope})` : own;
  const header = `${head}: ${shortText(words || subject, 72 - head.length - 2)}`;
  const body = rest.join('\n').trim();
  const refs = new RegExp(`^Refs:.*${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'mi').test(body) ? '' : `Refs: ${key}`;
  return [header, body, refs].filter(Boolean).join('\n\n');
}

export function commitHeader(summary: string, work?: { type: string; words: string }): string {
  const type = work?.type ?? (/\b(fix|bug|crash|error|wrong|broken|hata|düzelt|yanlış|çök|bozuk)/i.test(summary) ? 'fix' : 'feat');
  return `${type}: ${shortText(work ? work.words.split('-').join(' ') : summary, 72 - type.length - 2)}`;
}
