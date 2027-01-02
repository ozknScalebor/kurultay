import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { checkOutMissing, findSubmodules, gitReason, parseGitmodules } from '../analyze/submodules.js';
import { kurultayHome, type GitLabConfig } from '../config.js';
import { abortable, abortLater } from '../util/async.js';
import { gitContents } from '../util/git-contents.js';
import { NO_INDEX_WRITES } from '../util/git-env.js';
import { anew, pastLocks, real } from '../util/git-lock.js';
import { absent, clones, dropLocks, gitDirOf, gitProcess, gitStillIn, lasting, nothingOpen, rewrites, verbOf } from '../util/git-process.js';
import { removeSoon } from '../util/remove.js';
import { brokeOff, readAgain, whole } from '../util/read-again.js';
import { replaceFile } from '../util/replace-file.js';
import { cutAt, unthought } from '../util/text.js';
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
  /** its code says nothing: it was ended (its time limit), or could not be started */
  ended?: boolean;
}

/** the git commands that reach a server */
const NETWORK = new Set(['clone', 'fetch', 'pull', 'push', 'ls-remote', 'submodule']);
/** the git commands that write: a stop lets them come to their end by themselves, for a while */
const WRITES = new Set(['add', 'branch', 'clean', 'commit', 'push', 'reset', 'rm', 'update-ref', 'worktree']);
/** how long that is: as long as an agent has to end a stopped turn */
const WRITE_MS = 5000;
/** how long putting away what a stopped command left may still take */
const CLEAN_MS = 3000;

/** servers that refused SSH and took the token over HTTPS: asked over HTTPS at once from then on (until Kurultay closes) */
const webHosts = new Set<string>();
/** what the person typed for SSH, by user@host – in memory only, until Kurultay closes */
const sshPasses = new Map<string, string>();
const sshName = (url: string) => `${remoteUser(url) ?? ''}@${remoteHost(url)}`;

/** The passphrase of the person's SSH key (or the password of the SSH user): every git command to that server has it from now on. */
export function useSshPass(url: string, pass: string): void {
  sshPasses.set(sshName(url), pass);
}

export class GitError extends Error {
  /** `said`: all that git wrote – the message has its beginning (a server's notice before the sign-in may be all of that) */
  constructor(message: string, readonly said = message) {
    super(message);
  }
}

/** What came of taking in others' commits (GitRepo.takeIn). */
interface TakenIn {
  took?: 'up' | 'merged';
  why?: string;
  files?: string[];
  conflict?: boolean;
  left?: string[];
}

/** The server's branch has commits of others that were never in the work: nothing was pushed. */
export class PushedMeanwhile extends GitError {
  constructor(branch: string, dropped: string[] = []) {
    super(dropped.length
      ? `${branch} here does not have the commits of others any more that the server has (${dropped.join(', ')}). Nothing was pushed, and nothing is lost – run it again: they are taken in first. If one of them is to go, ask for a commit that takes it back (git revert)`
      : `somebody pushed to ${branch}: the server has commits there that this work does not have. Nothing was pushed, and nothing is lost – run it again: their commits are taken in first`);
  }
}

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

/** File names as they are: git writes one with letters beyond ASCII as escapes in quotes ("\303\266.txt"), and no file of that name is found. And no word on a commit's signature before what is asked for (log.showSignature). */
export const PLAIN_NAMES = ['-c', 'core.quotepath=off', '-c', 'log.showSignature=false'];

/** A fetch leaves the submodules alone: what a library needs is fetched when it is checked out, and one whose server is gone does not hold up the others. */
const NO_SUBMODULES = ['-c', 'fetch.recurseSubmodules=false'];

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

const gitConfigCode = async (args: string[]): Promise<number> => (await gitProcess(args, { timeoutMs: 10_000 })).code;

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
  const clone = atHome(shared) || (!!url && isSlugOf(basename(dirname(shared)), url));
  const tree = clone || atHome(dir) || (own !== shared && /[\\/]local[\\/][^\\/]+-[0-9a-f]{8}[\\/][^\\/]+$/.test(resolve(dir)));
  return [...new Set([...(tree ? [own] : []), ...(clone ? [shared] : [])])];
}

export class GitRepo {
  constructor(
    readonly dir: string,
    private readonly cfg: GitLabConfig = {},
    /** a stop ends the git command that runs (a clone, a fetch, a submodule update), with what it started; one that writes has `WRITE_MS` to end by itself */
    private readonly signal?: AbortSignal,
    /** its commands are part of a work that goes on in the folder after a stop (`lasting`): they do not wait for its end */
    private readonly inside = false,
  ) {}

  /** The work on the branch up to this commit was merged: a branch of the server's that stands there still is not gone on from, and a new work takes its place. */
  merged?: string;

  /** The contents of files at a commit, in their order (undefined: not there, or larger than `max`), read by one git process. */
  contents(commit: string, files: string[], max = 8 * 1024 * 1024): AsyncGenerator<Buffer | null | undefined> {
    return gitContents(longPaths(), this.dir, files.map((f) => `${commit}:${f}`), max, this.signal);
  }

  /** Environment and -c options that hand the configured credentials to git (nothing else is asked). */
  private auth(): { args: string[]; env: NodeJS.ProcessEnv } {
    const user = this.cfg.username ?? (this.cfg.token ? 'oauth2' : undefined);
    const pass = this.cfg.password ?? this.cfg.token;
    // GIT_ASK_YESNO: git for Windows never waits for an answer ("Unlink of file failed. Should I try again?")
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASK_YESNO: 'false' };
    if (!user || !pass) return { args: [], env };
    env.KURULTAY_GIT_USER = user;
    env.KURULTAY_GIT_PASS = pass;
    if (this.cfg.azure) signInFirst(env, this.cfg, user, pass);
    // an empty helper first drops the configured ones (Git Credential Manager would ask in a window)
    return { args: ['-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo "username=$KURULTAY_GIT_USER"; echo "password=$KURULTAY_GIT_PASS"; }; f'], env };
  }

  async git(args: string[], opts: { cwd?: string; allowFail?: boolean; timeoutMs?: number; env?: Record<string, string>; input?: string } = {}): Promise<GitResult> {
    const { args: pre, env: authEnv } = this.auth();
    const env = opts.env ? { ...authEnv, ...opts.env } : authEnv;
    const cwd = opts.cwd ?? this.dir;
    const tls = await windowsTls();
    this.signal?.throwIfAborted();
    // a command of a work that was stopped still goes on in this folder
    if (!this.inside) await abortable(gitStillIn(resolve(cwd)) ?? Promise.resolve(), this.signal);
    const once = (asked: string[], runEnv: NodeJS.ProcessEnv): Promise<GitResult> => pastLocks(async (again) => {
      const all = again ? anew(asked) : asked;
      const at = Date.now();
      const writes = WRITES.has(verbOf(args) ?? '');
      const o = { cwd, env: runEnv, timeoutMs: opts.timeoutMs ?? 10 * 60_000, input: opts.input };
      const r = await (rewrites(args) ? lasting(resolve(cwd), gitProcess(all, o), this.signal && abortLater(this.signal, WRITE_MS)) : gitProcess(all, { ...o, signal: this.signal, ...(writes ? { graceMs: WRITE_MS } : {}) }));
      // (the locks in a submodule's store say how far its checkout had come: checkOutMissing looks at them)
      if (r.ended) await this.unlock(cwd, at, !clones(args));
      if (this.signal?.aborted) throw this.signal.reason ?? r.err;
      return { code: r.code, stdout: String(r.stdout), stderr: redact(String(r.stderr), runEnv), ...(r.ended ? { ended: true } : {}) };
    }, () => [...ownGitDirs(cwd), ...this.gitDirs(cwd)], { signal: this.signal });
    const run = async (more: string[] = [], runEnv = env) => {
      const all = [...tls, ...longPaths(), ...PLAIN_NAMES, ...NO_SUBMODULES, ...pre, ...more, ...args];
      const r = await once(all, runEnv);
      // the server's certificate refused by git's own list: once more with the Windows store
      const again = r.code ? schannelRetry(all, r.stderr) : undefined;
      return again ? once(again, runEnv) : r;
    };
    const to = NETWORK.has(args[0]) ? await this.goesTo(args, opts.cwd) : undefined;
    const r = to && remoteKind(to.url) === 'ssh' ? await this.overSsh(to, run, env) : await run([], to ? this.ownSignIn(to, env) : env);
    if (r.code && !opts.allowFail) throw new GitError(`git ${verbOf(args) ?? args[0]} failed (${r.code}): ${r.stderr.trim().slice(0, 600)}`, r.stderr);
    return r;
  }

  /**
   * The lock files of a command that was ended in a repository of Kurultay's own (a clone, a work tree). (The person's own
   * repositories are left alone: a lock there can be their git's.)
   */
  private async unlock(cwd: string, since: number, inner = true): Promise<void> {
    try {
      await dropLocks(this.gitDirs(cwd), since, inner);
    } catch {
      /* git says so when it needs one */
    }
  }

  /** the git folders of a repository, a work tree or a submodule in it, as far as they are Kurultay's */
  private gitDirs(cwd: string): string[] {
    const own = this.ours(cwd) ? gitDirOf(cwd) : undefined;
    if (!own) return [];
    // (a work tree's branches and packed refs are in the repository it is of: that may be the person's)
    const shared = existsSync(join(own, 'commondir')) ? resolve(own, readFileSync(join(own, 'commondir'), 'utf8').trim()) : own;
    return [own, ...(shared !== own && this.ours(dirname(shared)) ? [shared] : [])];
  }

  private mainRemote?: Promise<string>;
  /** the name of the repository's remote (origin in every clone of Kurultay's; a person's may have another) */
  remote(): Promise<string> {
    return (this.mainRemote ??= this.git(['remote'], { allowFail: true }).then((r) => mainRemote(r.stdout.split('\n').map((x) => x.trim()).filter(Boolean))));
  }

  /**
   * A clone or a work tree of Kurultay's own, not a folder of the person's: in Kurultay's home, or in the Clone folder of
   * the settings where Kurultay names it (`url`: what is cloned there) – the person may keep projects of theirs in it.
   */
  private ours(dir: string, url?: string): boolean {
    const under = (base: string) => (resolve(dir).startsWith(resolve(base) + sep) ? relative(resolve(base), resolve(dir)).split(sep) : undefined);
    if (under(kurultayHome())) return true;
    const at = this.cfg.workDir ? under(this.cfg.workDir) : undefined;
    if (!at) return false;
    // (see issueWorkPaths and localWorkTree)
    if (at.length > 1 && at[0]!.endsWith('.issues')) return true;
    if (at.length > 2 && at[0] === 'local' && /-[0-9a-f]{8}$/.test(at[1]!)) return true;
    const of = url ?? originIn(join(this.cfg.workDir!, at[0]!));
    return !!of && isSlugOf(at[0]!, of);
  }

  /** what git says of its settings (none: nothing) */
  private async look(args: string[], cwd: string | undefined): Promise<string> {
    const r = await gitProcess(args, { cwd, timeoutMs: 10_000, signal: this.signal });
    this.signal?.throwIfAborted();
    return r.code ? '' : String(r.stdout).trim();
  }

  /** the address a command goes to, as git reads it (the person's insteadOf): the one it names (clone, ls-remote), else the remote's (`raw`: as it is written there); none: a folder */
  private async goesTo(args: string[], cwd = this.dir): Promise<{ url: string; raw: string } | undefined> {
    const named = args[0] === 'clone' || args[0] === 'ls-remote' ? args.slice(1).find((a) => remoteKind(a) !== 'local') : undefined;
    if (named) return { url: (remoteKind(named) === 'https' && (await this.look(['ls-remote', '--get-url', named], existsSync(cwd) ? cwd : undefined))) || named, raw: named };
    if (args[0] === 'clone') return undefined;
    const at = await this.remote();
    const url = await this.look(['remote', 'get-url', at], cwd);
    return remoteKind(url) !== 'local' ? { url, raw: (await this.look(['config', '--get', `remote.${at}.url`], cwd)) || url } : undefined;
  }

  /** the sign-in in an address of the settings' server ("https://user:password@"): git would use it and ask for no other, also when it is an old token – the settings' own counts */
  private signIn(url: string): string | undefined {
    return remoteHost(url) === remoteHost(this.cfg.url || this.cfg.repo || '') ? /^https?:\/\/[^@/]*:[^@/]*@/i.exec(url)?.[0] : undefined;
  }

  /** … so git goes to the address without it: this one, and others of the server (a submodule beside it) */
  private ownSignIn({ url, raw }: { url: string; raw: string }, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const own = env.KURULTAY_GIT_PASS && this.signIn(url);
    if (!own) return env;
    const all = { ...env };
    const { origin, host } = new URL(url);
    gitSetting(all, `url.${addressOf(url)}.insteadOf`, raw);
    gitSetting(all, `url.${origin}/.insteadOf`, `${own}${host}/`);
    return all;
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
      const own = await this.look(['config', '--get', 'core.sshCommand'], existsSync(this.dir) ? this.dir : undefined);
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
    const [error] = await this.checkOutSubmodules(this.dir);
    return { paths, ...(error ? { error } : {}) };
  }

  /**
   * The submodules of `dir`, and theirs. One that is not here is checked out as a whole or not at all (checkOutMissing).
   * One that is here goes from its commit to the wanted one in two steps: what the server has to give first – a stop ends
   * that –, then its files, which is not broken off: it would have files of both. What did not work is returned.
   */
  private async checkOutSubmodules(dir: string, depth = 0): Promise<string[]> {
    const file = join(dir, '.gitmodules');
    if (depth > 4 || !existsSync(file)) return [];
    const mods = parseGitmodules(readFileSync(file, 'utf8'));
    const failed: string[] = [];
    const run = async (args: string[], cwd = dir) => {
      const r = await this.git(args, { cwd, allowFail: true, timeoutMs: 30 * 60_000 });
      if (r.code) failed.push(gitReason(r.stderr));
      return r;
    };
    // (git knows those it is to have by it: a clone can leave some out, `submodule.active`)
    await run(['submodule', 'init', '--quiet']);
    const known = new Set((await this.git(['config', '--name-only', '--get-regexp', '^submodule\\..*\\.url$'], { cwd: dir, allowFail: true })).stdout.split('\n').map((l) => l.slice('submodule.'.length, -'.url'.length)));
    const st = await this.git(['submodule', 'status'], { cwd: dir, allowFail: true });
    if (st.code) {
      const since = Date.now();
      await run(['submodule', 'update', '--init', '--recursive', '--quiet']).finally(() => this.unlock(dir, since));
      return failed;
    }
    // (" <commit> <path> (<its name>)": "+" another commit than the wanted one is checked out, "U" in conflict)
    const at = new Map(st.stdout.split('\n').map((l) => /^([ +\-U])[0-9a-f]+ (.+?)(?: \([^()]*\))?$/.exec(l)).filter((m) => !!m).map((m) => [m[2]!, m[1]!]));
    const gone = new Set(findSubmodules(dir).missing.map((m) => m.path));
    const wanted = mods.filter((m) => known.has(m.name) && at.has(m.path) && at.get(m.path) !== 'U');
    const missing = wanted.filter((m) => at.get(m.path) === '-' || gone.has(m.path));
    if (missing.length) await checkOutMissing(dir, missing, ([, verb, ...args]) => run(['submodule', verb!, '--quiet', ...args]), this.signal);
    const here = wanted.filter((m) => !missing.includes(m));
    for (const m of here.filter((x) => at.get(x.path) === '+')) {
      const sub = new GitRepo(join(dir, m.path), this.cfg, this.signal);
      const want = /^160000 ([0-9a-f]+) 0\t/.exec((await this.git(['ls-files', '-s', '--', m.path], { cwd: dir, allowFail: true })).stdout)?.[1];
      if (!want) continue;
      // with all its files: a fetch that was broken off leaves the commit, and not what it names
      const has = async () => !(await sub.git(['rev-list', '--objects', '--quiet', want, '--not', '--all'], { allowFail: true })).code;
      if (!(await has())) {
        const from = await sub.remote();
        const got = await sub.git(['fetch', '--quiet', from], { allowFail: true, timeoutMs: 30 * 60_000 });
        // (a commit no branch has: some servers give it all the same)
        const one = (await has()) ? undefined : await sub.git(['fetch', '--quiet', from, want], { allowFail: true, timeoutMs: 30 * 60_000 });
        if (one && !(await has())) {
          failed.push(`${m.path}: ${gitReason((got.code ? got : one).stderr)}`);
          continue;
        }
      }
      await run(['submodule', 'update', '--init', '--no-fetch', '--quiet', '--', m.path]);
    }
    for (const m of here) failed.push(...(await this.checkOutSubmodules(join(dir, m.path), depth + 1)));
    return failed;
  }

  /** Is the repository's clone here? What is left of one that was broken off is taken away: git clones into an empty folder only. */
  async cloned(url: string): Promise<boolean> {
    // broken off (Windows ends git as it is; the computer went down): git writes down what to fetch last. A fetch in such
    // a clone brought no branch, and the repository could not be worked on any more
    const at = join(this.dir, '.git');
    const of = existsSync(at) && !existsSync(join(at, 'worktrees')) ? await this.git(['config', '--get-all', 'remote.origin.fetch'], { allowFail: true }) : undefined;
    // (git says 1 and nothing else when it is not there; another failure says nothing about the clone)
    const half = of?.code === 1 && !of.ended && !of.stdout.trim() && !of.stderr.trim();
    // (or its .git is gone already)
    if (this.ours(this.dir, url) && (half || (absent(at) && existsSync(this.dir) && readdirSync(this.dir).length))) await removeSoon(this.dir, kurultayHome());
    return existsSync(at);
  }

  /** The shared clone of the repository: cloned once, fetched on every later call. */
  async sync(url: string): Promise<void> {
    // (git-lfs would sign in with what is in the address, whatever git is told)
    if (this.auth().env.KURULTAY_GIT_PASS && this.signIn(url)) url = addressOf(url);
    // a failure says the address it used: the one to compare with the server's in Settings › Git
    const from = (e: unknown) => (e instanceof GitError ? new GitError(`${e.message.replace(/^git (\S+) failed/, (_m, verb: string) => `git ${verb} of ${addressOf(url)} failed`)}`, e.said) : e);
    if (!(await this.cloned(url))) {
      mkdirSync(this.dir, { recursive: true });
      await this.git(['clone', '--quiet', ...(longPaths().length ? ['--config', 'core.longpaths=true'] : []), url, '.'], { timeoutMs: 30 * 60_000 }).catch(async (e: unknown) => {
        // stopped: nothing half made stays
        if (this.signal?.aborted && existsSync(this.dir)) await removeSoon(this.dir, kurultayHome()).catch(() => undefined);
        throw from(e);
      });
    } else {
      // (written only when it is not so already: on Windows another git command – the Git panel's look, say – cannot read
      // the config while it is written, see gitAgain)
      const has = async (name: string, value: string) => (await this.git(['config', '--local', '--get', name], { allowFail: true })).stdout.trim() === value;
      // a clone of an earlier version: long paths from now on
      if (longPaths().length && !(await has('core.longpaths', 'true'))) await this.git(['config', 'core.longpaths', 'true'], { allowFail: true });
      if (!(await has('remote.origin.url', url))) await this.git(['remote', 'set-url', 'origin', url]);
      const fetched = (...args: string[]) => this.git(['fetch', '--quiet', '--prune', ...args, 'origin'], { timeoutMs: 30 * 60_000 });
      await fetched().catch(async (e: unknown) => {
        // a tag that is not the server's (any more) stands in the way of a new one ("release", and now "release/1.0"): it goes
        if (e instanceof GitError && /'refs\/tags\/[^']+' exists|some local refs could not be updated/.test(e.said)) return fetched('--prune-tags', '--force');
        throw e;
      }).catch((e: unknown) => {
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

  /**
   * All the server has, brought once more, for a clone that lost something or has it damaged: a clone of its own beside this
   * one, whose packs are moved in here. Nothing of what is here is taken away – work trees of it are read meanwhile –, and
   * git looks into the packs before it looks at a file. (`fetch --refetch` stops at a damaged file, and an older git does not know it.)
   */
  async refill(url: string): Promise<void> {
    if (this.auth().env.KURULTAY_GIT_PASS && this.signIn(url)) url = addressOf(url);
    // (a name no repository's clone has: cloneFolder)
    const whole = `${this.dir}~whole`;
    // (what is left of one that was broken off with the app)
    await removeSoon(whole, kurultayHome());
    try {
      // (as packs, also when there is little of it: git would make a file of each object)
      await this.git(['clone', '--quiet', '--bare', '--no-local', '--config', 'fetch.unpackLimit=1', url, whole], { timeoutMs: 30 * 60_000 });
      const [from, to] = [join(whole, 'objects', 'pack'), join(this.dir, '.git', 'objects', 'pack')];
      mkdirSync(to, { recursive: true });
      // git finds a pack by its index: that one comes last
      const last = (f: string) => Number(f.endsWith('.idx'));
      const files = readdirSync(from).filter((f) => /^pack-.*\.(pack|rev|idx)$/.test(f));
      for (const f of files.sort((a, b) => last(a) - last(b))) {
        // (the same pack, and it is the damaged one: Windows puts no file in the place of a read-only one, as git's packs are)
        if (existsSync(join(to, f))) renameSync(join(to, f), join(whole, f));
        replaceFile(join(from, f), join(to, f));
      }
    } finally {
      await removeSoon(whole, kurultayHome()).catch(() => undefined);
    }
  }

  /** Target branch and the commit an issue's branch starts from: its own branch on the server when it exists (earlier work goes on) and was not merged, else the target. */
  async startOf(branch: string): Promise<{ target: string; start: string; continued: boolean }> {
    // an empty targetBranch (as in config_template.json) means the default branch
    const target = this.cfg.targetBranch?.trim() || (await this.defaultBranch());
    if ((await this.git(['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${target}`], { allowFail: true })).code !== 0) throw new GitError(`the target branch "${target}" does not exist on the server`);
    const there = await this.tip(`refs/remotes/origin/${branch}`);
    const continued = !!there && !(await this.over(there));
    return { target, start: continued ? `origin/${branch}` : `origin/${target}`, continued };
  }

  /**
   * The work tree of one issue (a git worktree of the shared clone, so objects are shared):
   * created on the issue's branch; `keep` leaves an existing one as it is (interrupted work goes
   * on), otherwise it is put where the branch is on the server – unless something was committed on the branch after `sent`
   * (the commit that was last handed on), or it is only behind what others pushed: that is taken in afterwards, as in every other
   * folder. What is not committed goes along; when git refuses that, the tree is gone on from as it is. `detached`: no
   * branch yet (Manual work – the person is asked for it at the first commit), unless it is there already.
   */
  async issueTree(dir: string, branch: string, keep: boolean, detached = false, sent?: string): Promise<{ tree: GitRepo; target: string; continued: boolean; kept: boolean; submodules: { paths: string[]; error?: string } }> {
    const { target, start, continued } = await this.startOf(branch);
    const tree = new GitRepo(dir, this.cfg, this.signal);
    const noBranch = detached && !continued;
    let [kept, made] = [false, false];
    if (await this.hasTree(dir)) {
      kept = keep || (await tree.onTop(branch, sent));
      // (one that is only behind is not checked out: that ends well also when git could not write a file – another program has
      // it open –, and the next commit took back what others had changed in it)
      if (!kept && !(continued && (await tree.behind(branch, start)))) {
        const args = noBranch ? ['checkout', '--quiet', '--detach', start] : ['checkout', '--quiet', '-B', branch, start];
        await tree.git(args).catch(async (e: unknown) => {
          kept = (await tree.changed()).length > 0;
          if (!kept) throw e;
        });
      }
      if (detached) await tree.upTo(branch);
    } else {
      // the shared clone stays detached so every branch can live in a work tree of its own
      await this.git(['checkout', '--quiet', '--detach'], { allowFail: true });
      // (Manual: a branch of earlier work that is here goes on as it is, with what was never sent)
      const here = detached && (await this.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { allowFail: true })).code === 0;
      await this.addTree(dir, here ? ['--force', dir, branch] : noBranch ? ['--force', '--detach', dir, start] : ['--force', '-B', branch, dir, start]);
      made = true;
      if (here) await tree.upTo(branch);
    }
    return { tree, target, continued, kept, submodules: await this.submodulesOf(tree, made) };
  }

  /**
   * There is a work tree in this folder. One that was only half made (Windows ends git as it is; the computer went down)
   * is taken away: in it every file git had not written yet looked deleted. So is what is left of one whose .git is gone,
   * where Kurultay keeps its own: git makes no work tree in a folder that has something in it.
   */
  async hasTree(dir: string): Promise<boolean> {
    if (absent(join(dir, '.git'))) {
      if (this.ours(dir) && existsSync(dir) && readdirSync(dir).length) await this.dropTree(dir);
      return false;
    }
    let at: string | undefined;
    try {
      at = gitDirOf(dir);
    } catch {
      /* it cannot be read now: it is there, with all the work in it */
    }
    // (git locks a work tree while it makes it, and writes its index when every file is there)
    if (!at || absent(join(at, 'locked')) || !absent(join(at, 'index'))) return true;
    await this.dropTree(dir);
    return false;
  }

  /**
   * Make a work tree of this repository (`args`: of git worktree add). Stopped or failed in the middle, nothing of it
   * stays: git refuses a folder that has something in it, so the work could never be started again.
   */
  async addTree(dir: string, args: string[], opts: { allowFail?: boolean } = {}): Promise<GitResult> {
    const had = existsSync(dir) && readdirSync(dir).length > 0;
    // (a work tree that was deleted by hand, or whose making was broken off: git forgets it first)
    if (!had) await this.forgetTree(dir);
    mkdirSync(dirname(dir), { recursive: true });
    try {
      const r = await this.git(['worktree', 'add', '--quiet', ...args], opts);
      if (r.code && !had) await this.dropTree(dir);
      return r;
    } catch (e) {
      if (!had) await this.dropTree(dir).catch(() => undefined);
      throw e;
    }
  }

  /** The submodules of a work tree. Stopped in the middle in one just `made`: a submodule half cloned would never be whole again – the tree goes, the next run makes it anew. */
  async submodulesOf(tree: GitRepo, made: boolean): Promise<{ paths: string[]; error?: string }> {
    try {
      return await tree.submodules();
    } catch (e) {
      if (made) await this.dropTree(tree.dir).catch(() => undefined);
      throw e;
    }
  }

  /** A half-made work tree goes, and what git knows of it. */
  private async dropTree(dir: string): Promise<void> {
    if (existsSync(dir)) await removeSoon(dir, kurultayHome());
    await this.forgetTree(dir);
  }

  /**
   * git forgets a work tree that is not there (one it was still making is locked: `git worktree prune` leaves it). After
   * a stop too, but for a short time only: git may be what does not come back. (It is asked again before the next one is made.)
   */
  async forgetTree(dir: string): Promise<void> {
    if (!this.signal?.aborted) return this.prune(dir, this);
    const until = AbortSignal.timeout(CLEAN_MS);
    await this.prune(dir, new GitRepo(this.dir, this.cfg, until), CLEAN_MS).catch((e: unknown) => {
      if (!until.aborted) throw e;
    });
  }

  private async prune(dir: string, repo: GitRepo, timeoutMs = 60_000): Promise<void> {
    const all = join(resolve(this.dir, (await repo.git(['rev-parse', '--git-common-dir'], { allowFail: true, timeoutMs })).stdout.trim()), 'worktrees');
    const name = (d: string) => (process.platform === 'win32' ? d.toLowerCase() : d);
    const real = (d: string) => {
      try {
        return realpathSync.native(d);
      } catch {
        return resolve(d);
      }
    };
    const at = name(join(real(dirname(dir)), basename(dir), '.git'));
    for (const e of existsSync(all) ? readdirSync(all) : []) {
      try {
        const of = readFileSync(join(all, e, 'gitdir'), 'utf8').trim();
        // (the others are not looked at: one on a drive that is not there holds the app)
        if (name(basename(dirname(of))) !== name(basename(dir))) continue;
        if (name(join(real(dirname(dirname(of))), basename(dirname(of)), '.git')) === at) rmSync(join(all, e, 'locked'), { force: true });
      } catch {
        /* not one of a work tree */
      }
    }
    await repo.git(['worktree', 'prune'], { allowFail: true, timeoutMs });
  }

  /**
   * What others pushed to the branch meanwhile (a merge request's comments fixed in Review), taken into a work tree that
   * is on it: only when nothing here is lost by it (git refuses otherwise, and it stays as it is).
   */
  async upTo(branch: string): Promise<void> {
    if (await this.isOn(branch)) await this.git(['merge', '--quiet', '--ff-only', `refs/remotes/${await this.remote()}/${branch}`], { allowFail: true });
  }

  /** the commit a name stands for here ('': there is none) */
  private async tip(ref: string): Promise<string> {
    return (await this.git(['rev-parse', '--verify', '--quiet', ref], { allowFail: true })).stdout.trim();
  }

  /** all of a commit is in `ref` */
  async within(commit: string, ref: string): Promise<boolean> {
    return (await this.git(['merge-base', '--is-ancestor', commit, ref], { allowFail: true })).code === 0;
  }

  private async isOn(branch: string): Promise<boolean> {
    return (await this.git(['rev-parse', '--abbrev-ref', 'HEAD'], { allowFail: true })).stdout.trim() === branch;
  }

  /** the branch is out here, and others pushed more to it (not: it was set back here – the server's would not be taken in again) */
  private async behind(branch: string, ref: string): Promise<boolean> {
    return (await this.isOn(branch)) && (await this.within('HEAD', ref)) && !(await this.stoodOn(branch, await this.tip(ref)));
  }

  /** the branch is out here, with commits made since this one */
  private async onTop(branch: string, last: string | undefined): Promise<boolean> {
    if (!last || !(await this.isOn(branch))) return false;
    return Number((await this.git(['rev-list', '--count', `${last}..HEAD`], { allowFail: true })).stdout.trim()) > 0;
  }

  /** all of a commit was merged already */
  async over(commit: string): Promise<boolean> {
    return !!this.merged && (commit === this.merged || (await this.within(commit, this.merged)));
  }

  /**
   * A branch as the server has it now, brought here as its remote's branch: its commit – '' when the server has none of
   * that name, undefined when it could not be asked.
   */
  async onServer(branch: string): Promise<string | undefined> {
    const at = await this.remote();
    const [name, ref] = [`refs/heads/${branch}`, `refs/remotes/${at}/${branch}`];
    const r = await this.git(['ls-remote', at, name], { allowFail: true, timeoutMs: 30_000 });
    if (r.code) return undefined;
    const there = r.stdout.split('\n').map((l) => l.trim().split('\t')).find(([, x]) => x === name)?.[0] ?? '';
    if (!there || (await this.tip(ref)) === there) return there;
    const got = await this.git(['fetch', '--quiet', '--no-tags', at, `+${name}:${ref}`], { allowFail: true });
    if (!got.code) return this.tip(ref);
    // (one that is gone from the server is in its way here: "x" for "x/y". The person's repository keeps it – the commits are fetched beside it)
    await this.git(['fetch', '--quiet', '--no-tags', '--refmap=', at, name], { allowFail: true });
    return (await this.tip(`${there}^{commit}`)) || undefined;
  }

  /**
   * What `ref` has and this folder's branch does not, taken into it: brought up to it, or merged with what is only here
   * (`took`). When that does not work out the folder is as it was: `why`, with the `files` in the way – changed on both
   * sides (`conflict`), or changed here and not committed. (`left`: git could not write one of theirs – another program
   * has it open – and these it had written are there now.) A merge that is open there already is not touched: that is an error.
   */
  async takeIn(ref: string, message: string): Promise<TakenIn> {
    nothingOpen(this.dir);
    const up = await this.within('HEAD', ref);
    // (to its end, also when the work is stopped: half a merge is not left in a folder. The stop waits a moment for it – a
    // hook may hang, or a question for the key that signs – and what comes next in the folder waits for its end)
    return lasting(resolve(this.dir), new GitRepo(this.dir, this.cfg, undefined, true).merge(ref, message, up), this.signal && abortLater(this.signal, WRITE_MS));
  }

  private async merge(ref: string, message: string, up: boolean): Promise<TakenIn> {
    const git = (args: string[]) => this.git(args, { allowFail: true });
    const before = new Set(await this.changed());
    const who = (await git(['config', 'user.email'])).stdout.trim() ? [] : ['-c', 'user.name=Kurultay', '-c', 'user.email=kurultay@localhost'];
    const m = await git([...who, '-c', 'merge.autoStash=false', 'merge', '--quiet', ...(up ? ['--ff-only'] : ['--no-ff', '-m', message]), ref]);
    if (!m.code) return { took: up ? 'up' : 'merged' };
    const both = (await git(['diff', '--name-only', '--diff-filter=U', '-z'])).stdout.split('\0').filter(Boolean);
    await git(['merge', '--abort']);
    const said = (m.stderr || m.stdout).trim().split('\n');
    const left = (await this.changed()).filter((f) => !before.has(f));
    // (git names the files it would have to write over on lines of their own, set in)
    return { why: said[0] ?? '', ...(left.length ? { left } : {}), files: both.length ? both : said.slice(1).filter((l) => /^\s/.test(l)).map((l) => l.trim()), conflict: both.length > 0 };
  }

  async defaultBranch(): Promise<string> {
    const at = `refs/remotes/${await this.remote()}/`;
    const head = await this.git(['symbolic-ref', '--quiet', `${at}HEAD`], { allowFail: true });
    const name = head.stdout.trim().slice(at.length);
    if (head.code === 0 && name) return name;
    for (const b of ['main', 'master', 'develop']) if ((await this.git(['rev-parse', '--verify', '--quiet', at + b], { allowFail: true })).code === 0) return b;
    throw new GitError(`cannot find the default branch of ${await this.remote()} – set gitlab.targetBranch`);
  }

  /** Files changed in the work tree (Kurultay's state excluded), one that was moved by both its names. */
  async changed(): Promise<string[]> {
    // (-z: the names as they are – letters beyond ASCII come as escapes otherwise, and such a file was left out of the commit)
    const r = await this.git(['status', '--porcelain', '--no-renames', '--untracked-files=all', '-z'], { env: NO_INDEX_WRITES });
    return r.stdout.split('\0').filter(Boolean).map((l) => l.slice(3)).filter((p) => !p.startsWith('.kurultay/'));
  }

  /** Files not tracked by git (new ones; ignored files are not listed). */
  async untracked(): Promise<string[]> {
    const r = await this.git(['ls-files', '--others', '--exclude-standard', '-z']);
    return r.stdout.split('\0').filter(Boolean);
  }

  /**
   * Commit everything but `exclude` (submodules: their commits live in their own repositories);
   * with `only`, just those paths (changed, added or deleted): what is staged beside them – by the person, by their
   * IDE – is not in it and stays staged.
   */
  async commit(message: string, exclude: string[] = [], only?: string[]): Promise<boolean> {
    const staged = async (...what: string[]) => (await this.git(['diff', '--cached', '--name-only', '--no-renames', '-z', ...what])).stdout.split('\0').filter(Boolean);
    // .kurultay is in info/exclude, so `add -A` skips it; naming it in a pathspec would make git refuse
    if (only) {
      // (a file taken away with git rm or git mv is out of the index already: git add knows none of that name, unless there
      // is one again)
      const out = new Set(await staged('--diff-filter=D'));
      const again = new Set(out.size ? await this.untracked() : []);
      const paths = only.filter((p) => p !== '.kurultay' && !p.startsWith('.kurultay/') && (!out.has(p) || again.has(p)));
      for (let i = 0; i < paths.length; i += 200) await this.git(['--literal-pathspecs', 'add', '-A', '--', ...paths.slice(i, i + 200)]);
    } else await this.git(['add', '-A']);
    await this.git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '--', '.kurultay'], { allowFail: true });
    if (exclude.length) await this.git(['reset', '-q', '--', ...exclude], { allowFail: true });
    const unstage = async (files: string[], o: { env?: Record<string, string>; allowFail?: boolean }) => {
      for (let i = 0; i < files.length; i += 200) await this.git(['--literal-pathspecs', 'reset', '-q', '--', ...files.slice(i, i + 200)], o);
    };
    const all = await staged();
    const beside = only ? all.filter((f) => !only.includes(f) && !f.startsWith('.kurultay/')) : [];
    if (all.length === beside.length) return false;
    // (with something beside the work the commit is made from an index of its own, in a folder of its own: what git leaves
    // there when it is ended is in nobody's way)
    const at = beside.length ? mkdtempSync(join(tmpdir(), 'kurultay-index-')) : undefined;
    const env = at ? { GIT_INDEX_FILE: join(at, 'index') } : undefined;
    try {
      if (env) {
        copyFileSync(join(gitDirOf(this.dir)!, 'index'), env.GIT_INDEX_FILE);
        await unstage(beside, { env });
      }
      const name = (await this.git(['config', 'user.name'], { allowFail: true })).stdout.trim() || 'Kurultay';
      const email = (await this.git(['config', 'user.email'], { allowFail: true })).stdout.trim() || 'kurultay@localhost';
      await this.git(['-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit', '--quiet', '-m', message], { env });
      // (what a hook changed in the commit: the folder's own index still has it as it was before)
      if (env) await unstage((await staged()).filter((f) => !beside.includes(f)), { allowFail: true });
      return true;
    } finally {
      if (at) await rm(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
    }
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
    nothingOpen(this.dir);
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

  /**
   * All of a commit is in the branch, or was merged – or the branch stood on it once: what the server has then was
   * written again here (amended, rebased, taken back), and no commit of others went with that.
   */
  async had(branch: string, commit: string): Promise<boolean> {
    return (await this.within(commit, `refs/heads/${branch}`)) || (await this.over(commit)) || ((await this.stoodOn(branch, commit)) && !(await this.dropped(branch, commit)).length);
  }

  private async stoodOn(branch: string, commit: string): Promise<boolean> {
    return (await this.git(['rev-list', '-g', `refs/heads/${branch}`], { allowFail: true })).stdout.split('\n').includes(commit);
  }

  /**
   * The commits of others in a commit of the server's that the branch does not have (an agent reset it, say): "subject"
   * (author). One written again is there: the same change, or the same author at the same time (amended, rebased).
   */
  private async dropped(branch: string, commit: string): Promise<string[]> {
    const mine = ['kurultay@localhost', (await this.git(['config', 'user.email'], { allowFail: true })).stdout.trim().toLowerCase()];
    const line = (await this.git(['log', '--left-right', '--cherry-pick', '--no-merges', '--format=%m%x1f%ae %at%x1f%ae%x1f%ce%x1f%an%x1f%s', `refs/heads/${branch}...${commit}`], { allowFail: true })).stdout.split('\n').map((l) => l.split('\x1f'));
    const here = new Set(line.filter(([side]) => side === '<').map(([, id]) => id));
    return line.filter(([side, id, author, by]) => side === '>' && !here.has(id) && ![author!, by!].every((x) => mine.includes(x.toLowerCase()))).map(([, , , , name, subject]) => `"${subject}" by ${name}`);
  }

  /**
   * Push the branch; `options` are git push options (GitLab creates the merge request from them). It takes the place of
   * what the server has only while that is a commit this branch had: what somebody else pushed is never replaced, also
   * when it was fetched since (by the person's IDE, say), or taken in and dropped here – PushedMeanwhile then.
   */
  async push(branch: string, options: string[] = []): Promise<GitResult> {
    const at = await this.remote();
    let there: string | undefined = await this.tip(`refs/remotes/${at}/${branch}`);
    // (what was last fetched need not be what the server has: a push it took was broken off before it had answered, the
    // branch was deleted there, somebody pushed. Then it is asked, once)
    for (let asked = false; ; asked = true) {
      if (there !== undefined && (!there || (await this.had(branch, there)))) {
        // (the lease names the commit – none: the server may not have the branch –, so a fetch meanwhile changes nothing)
        const send = (opts: string[]) => this.git(['push', `--force-with-lease=${branch}:${there}`, ...opts.flatMap((o) => ['-o', o]), '-u', at, branch], { allowFail: true, timeoutMs: 30 * 60_000 });
        let r = await send(options);
        // (a server that takes none gets the push without them: the work is there, its request is opened by hand)
        if (r.code && options.length && /does not support push options/i.test(r.stderr)) r = await send([]);
        if (!r.code) return r;
        if (asked || !/stale info/.test(r.stderr)) throw new GitError(`git push failed (${r.code}): ${r.stderr.trim().slice(0, 600)}`);
      } else if (asked) {
        if (there === undefined) throw new GitError(`${branch} on the server is not as it was last fetched, and it could not be read now. Nothing was pushed – "git fetch" in ${this.dir} says why`);
        throw new PushedMeanwhile(branch, (await this.stoodOn(branch, there)) ? await this.dropped(branch, there) : []);
      }
      there = await this.onServer(branch);
    }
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
  /** the branch it goes into, when that is another one than was asked for (it was open already) */
  target?: string;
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

/** An answer that says nothing of what was asked for: the server is busy or down (a time-out, too many requests, an error of its own). */
export const inTrouble = (status: number): boolean => status === 408 || status === 429 || status >= 500;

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
  // one of the branch that is open goes on, whatever branch it goes into: the push updated it. (The server itself refuses
  // – 409 – only a second one into the same branch.) Not one of a fork, whose branch may have the same name
  const open = async (): Promise<MergeRequest | undefined> => {
    const signal = AbortSignal.timeout(60_000);
    const q = await readAgain('GET', signal, () => whole(doFetch(`${api}?state=opened&source_branch=${encodeURIComponent(mr.branch)}`, { headers, signal })));
    // (a server in trouble is not one that has none: a second one would be opened beside the one that is there)
    if (inTrouble(q.status)) throw new GitError(`gitlab: could not open the merge request: HTTP ${q.status} when asked which one of ${mr.branch} is open: ${(await q.text()).slice(0, 300)}`);
    const said = q.ok ? ((await q.json()) as unknown) : [];
    const list = (Array.isArray(said) ? said : []) as Array<{ web_url: string; iid: number; target_branch?: string; source_project_id?: number; target_project_id?: number }>;
    const own = list.filter((m) => m.source_project_id === m.target_project_id);
    const m = own.find((x) => x.target_branch === mr.target) ?? own[0];
    return m && { url: m.web_url, iid: m.iid, existed: true, ...(m.target_branch && m.target_branch !== mr.target ? { target: m.target_branch } : {}) };
  };
  const there = await open();
  if (there) return there;
  const ask = () => whole(doFetch(api, {
    method: 'POST',
    headers,
    body: JSON.stringify({ source_branch: mr.branch, target_branch: mr.target, title: mr.title, description: mr.description, remove_source_branch: true }),
    signal: AbortSignal.timeout(60_000),
  }));
  // a connection that broke says nothing of whether it was opened: asked once more, and the server refuses a second one
  let twice = false;
  const r = await ask().catch((e: unknown) => {
    if (!(twice = brokeOff(e))) throw e;
    return ask();
  });
  if (r.ok) {
    const j = (await r.json()) as { web_url: string; iid: number };
    return { url: j.web_url, iid: j.iid };
  }
  // (opened meanwhile)
  const now = r.status === 409 ? await open() : undefined;
  if (now) return twice ? { ...now, existed: false } : now;
  throw new GitError(`gitlab: could not open the merge request: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
}

/**
 * Azure DevOps: the configured server's address (Settings › Git), where git sends the credentials with its first request.
 * git itself sends them only after a 401, by the strongest way the server offers – Azure DevOps Server (IIS) offers
 * Windows sign-in (Negotiate, NTLM), with which a token is no password: "Authentication failed", while the API,
 * which sends Basic with the token, works. The same Basic sign-in goes with every request to that server
 * (http.<server>.extraHeader, as its documentation says for a token). It is handed to git in the environment
 * (GIT_CONFIG_COUNT: git 2.31 or newer, else the helper alone) – never on the disk, in the URL or the command line.
 * GitLab takes a token git's own way, and must not get it so: git-lfs puts the header beside the sign-in the server gave it
 * for a large file, and a request with two of them is refused.
 */
export function signInFirst(env: NodeJS.ProcessEnv, cfg: Pick<GitLabConfig, 'url' | 'repo'>, user: string, pass: string): void {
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
  env.KURULTAY_GIT_BASIC = Buffer.from(`${user}:${pass}`).toString('base64');
  gitSetting(env, `http.${origin}/.extraHeader`, `Authorization: Basic ${env.KURULTAY_GIT_BASIC}`);
}

/** a setting for one git command, in its environment: a secret is not on the disk or in the command line */
export function gitSetting(env: NodeJS.ProcessEnv, key: string, value: string): void {
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  env[`GIT_CONFIG_KEY_${n}`] = key;
  env[`GIT_CONFIG_VALUE_${n}`] = value;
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

/** Never echo a password or token in an error message, nor one in an address. */
export function redact(text: string, env: NodeJS.ProcessEnv): string {
  let out = text.replace(/(\bhttps?:\/\/)[^\s/@'"]*:[^\s/@'"]*@/gi, '$1');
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

/** An address without how the repository is reached, as whom, and its ".git". */
const bareAddress = (url: string): string => url.replace(/^[a-z]+:\/\//i, '').replace(/^[^@/]+@/, '').replace(/\.git\/?$/, '');
/** … as two of them are compared */
const addressKey = (url: string): string => bareAddress(url).replace(/[:/\\]+/g, '/').toLowerCase();

/**
 * The folder names of a repository, by its address: what the address says, and that with a mark of the whole of it. The first
 * is `clear` when it says everything – a long one is cut, and letters beyond ASCII are all one "_": two repositories have it.
 */
function slugsOf(url: string): { plain: string; marked: string; clear: boolean } {
  const name = bareAddress(url).replace(/[^A-Za-z0-9._-]+/g, '_');
  // (cut shorter with the mark: Windows takes 260 characters for a whole path, and the files need some of them)
  const marked = `${name.slice(0, 80)}-${createHash('sha256').update(addressKey(url)).digest('hex').slice(0, 10)}`;
  return { plain: name.slice(0, 120), marked, clear: name.length <= 120 && !/[^\x00-\x7f]/.test(url) };
}

/** A folder name for a repository URL. */
export function repoSlug(url: string): string {
  const { plain, marked, clear } = slugsOf(url);
  return clear ? plain : marked;
}

const isSlugOf = (name: string, url: string): boolean => [slugsOf(url).plain, slugsOf(url).marked].includes(name);

/** The address a clone is of (none: there is no clone in this folder). */
function originIn(dir: string): string | undefined {
  try {
    return /^\s*url = (.+)$/m.exec(readFileSync(join(dir, '.git', 'config'), 'utf8'))?.[1]?.trim();
  } catch {
    return undefined;
  }
}

/**
 * The folder of a repository's clone in `base`: where it is already, else a new one that no other repository's clone has. (Earlier
 * versions knew the plain names only.) `is`: an address that is another one of the same repository.
 */
export function cloneFolder(base: string, name: string, url = name, is: (origin: string) => boolean = () => false): string {
  const { plain, marked, clear } = slugsOf(name);
  const [first, second] = [plain, marked].map((n) => originIn(join(base, n)));
  const own = (origin?: string) => origin !== undefined && (addressKey(origin) === addressKey(url) || is(origin));
  return join(base, own(first) || (first === undefined && second === undefined && clear) ? plain : marked);
}

export const COMMIT_TYPES = ['feat', 'fix', 'refactor', 'perf', 'docs', 'test', 'build', 'ci', 'style', 'chore'] as const;
export type CommitType = (typeof COMMIT_TYPES)[number];

/**
 * A model's answer "fix/show-threat-id-column" (or "fix: Show the Threat-ID column!") as a
 * Conventional Commits type and branch words. Without a known type: feat, or fix when the words
 * say so. undefined when no words are left.
 */
export function describeWork(answer: string): { type: CommitType; words: string } | undefined {
  const line = unthought(answer)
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
  return (at > max / 2 ? cut.slice(0, at) : cutAt(t, max)).replace(/[\s.:;,(–-]+$/, '');
}

/**
 * The Conventional Commits header of a Jira issue's work – the commit and the merge request title:
 * "fix: show threat id column", no scope (the issue key goes in the commit body). Without the
 * model's words: the type guessed from the summary, and the summary, shortened.
 */
/** a Conventional Commits header: `fix: …`, `feat(ui)!: …` */
export const CONVENTIONAL = new RegExp(`^(${COMMIT_TYPES.join('|')})(\\(([^)]*)\\))?!?: \\S`);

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

/** A line a person wrote as a Conventional Commits header: `type: its words` – with its own type when it names one. The issue key it may begin with is in the commit body. */
export function headerOf(line: string, key: string, type: string): string | undefined {
  const words = line.replace(new RegExp(`^\\s*\\[?${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![0-9])\\]?[\\s:/-]*`, 'i'), '').trim();
  if (!words) return undefined;
  const own = new RegExp(`^(${COMMIT_TYPES.join('|')})((?:\\([^)]*\\))?!?)\\s*:\\s*(?=\\S)`, 'i').exec(words);
  const head = own ? `${own[1].toLowerCase()}${own[2]}: ` : `${type}: `;
  return `${head}${shortText(words.slice(own?.[0].length ?? 0), 72 - head.length)}`;
}
