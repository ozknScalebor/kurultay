import { NO_INDEX_WRITES } from '../util/git-env.js';
import { anew, pastLocks } from '../util/git-lock.js';
import { gitProcess, rewrites } from '../util/git-process.js';
import { gitSetting, longPaths, ownGitDirs, PLAIN_NAMES, redact, schannelRetry, signInFirst, windowsTls } from '../integrations/gitlab.js';
import { remoteKind, remoteUser, sshPassEnv, sshRefused, type GitSecret } from '../util/git-remote.js';

export { remoteHost, remoteKind, remoteUser, sshAskpass, type GitSecret } from '../util/git-remote.js';

/**
 * Is the project's branch behind its remote? Before a task in a project session Kurultay fetches
 * the branch's upstream (nothing in the work tree changes) and counts the commits on each side.
 * The credentials the user's git has (a credential helper, an SSH agent) are used as they are;
 * when the server asks for more, the caller asks the user and tries again with what they typed –
 * handed to git in its environment only, never written to a file or a URL.
 */

export interface Upstream {
  /** the local branch */
  branch: string;
  /** its remote ("origin") */
  remote: string;
  /** "origin/dev" */
  upstream: string;
  /** the remote's URL */
  url: string;
}

export type FetchResult = { ok: true } | { ok: false; error: string; auth?: 'https' | 'ssh'; hostKey?: boolean };

type Run = { code: number; stdout: string; stderr: string; /** by its time limit, not by itself */ ended?: boolean };

/** (`most`: with more than so many bytes to say it is ended) */
export async function git(root: string, args: string[], env: NodeJS.ProcessEnv = process.env, timeoutMs = 20_000, signal?: AbortSignal, most = 16 * 1024 * 1024): Promise<Run> {
  if (rewrites(args)) timeoutMs = Math.max(timeoutMs, REWRITE_MS);
  const ask = (a: string[]) => pastLocks((again) => gitOnce(root, again ? anew(a) : a, env, timeoutMs, signal, most), () => ownGitDirs(root), { signal });
  const r = await ask(args);
  // the server's certificate refused by git's own list: once more with the Windows store (see schannelRetry)
  const again = r.code ? schannelRetry(args, r.stderr) : undefined;
  return again ? ask(again) : r;
}

async function gitOnce(root: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, signal: AbortSignal | undefined, most: number): Promise<Run> {
  signal?.throwIfAborted();
  // a fast-forward checks files out: long paths on Windows as in the Jira work
  const r = await gitProcess([...longPaths(), ...PLAIN_NAMES, ...args], { cwd: root, env: { ...env, ...NO_INDEX_WRITES }, timeoutMs, maxBuffer: most, signal });
  signal?.throwIfAborted();
  return { code: r.code, stdout: String(r.stdout), stderr: String(r.stderr) + (r.timedOut ? `\ngit took more than ${Math.round(timeoutMs / 1000)} s` : ''), ...(r.ended ? { ended: true } : {}) };
}

/** the least time a command has that changes the files of the person's folder: ended in the middle, it left those of two branches */
const REWRITE_MS = 10 * 60_000;

/** The branch's upstream, or why there is none (not a git repository, a detached HEAD, no upstream). */
export async function upstreamOf(root: string): Promise<Upstream | { none: string }> {
  if ((await git(root, ['rev-parse', '--is-inside-work-tree'])).stdout.trim() !== 'true') return { none: 'not a git repository' };
  const branch = (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim();
  if (!branch) return { none: 'no branch is checked out (a detached HEAD)' };
  const up = await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}']);
  if (up.code || !up.stdout.trim()) return { none: `the branch ${branch} has no upstream branch` };
  const remote = (await git(root, ['config', '--get', `branch.${branch}.remote`])).stdout.trim() || up.stdout.trim().split('/')[0];
  const url = (await git(root, ['remote', 'get-url', remote])).stdout.trim();
  return { branch, remote, upstream: up.stdout.trim(), url };
}

/** Says how a fetch failed: the server wants credentials (and which kind), or an SSH host key is not known. */
export function failure(stderr: string, url: string): FetchResult & { ok: false } {
  const all = stderr.trim().split('\n').map((l) => l.trim()).filter(Boolean);
  // (what git always adds after SSH's own words would push the reason out: "Permission denied (publickey)")
  const said = all.filter((l) => !/^(fatal: Could not read from remote repository\.|Please make sure you have the correct access rights|and the repository exists\.)$/.test(l));
  const text = (said.length ? said : all).slice(-3).join(' ').slice(0, 400) || 'git fetch failed';
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr)) return { ok: false, error: text, hostKey: true };
  const kind = remoteKind(url);
  if (kind === 'https' && /Authentication failed|could not read (Username|Password)|terminal prompts disabled|unable to get password from user|HTTP Basic: Access denied|returned error: 40[13]|Invalid username or password/i.test(stderr)) return { ok: false, error: text, auth: 'https' };
  if (kind === 'ssh' && sshRefused(stderr)) return { ok: false, error: text, auth: 'ssh' };
  return { ok: false, error: text };
}

/**
 * git fetch of the upstream's remote. Nothing is asked on a terminal or in a window (Git
 * Credential Manager); with a secret, an HTTPS user name and password go to git through a
 * credential helper that reads them from the environment, an SSH passphrase through SSH_ASKPASS.
 */
export async function fetchUpstream(root: string, up: Upstream, opts: { secret?: GitSecret; askpassDir: string; signal?: AbortSignal; timeoutMs?: number }): Promise<FetchResult> {
  const r = await netGit(root, up.url, ['fetch', '--quiet', '--no-tags', up.remote], { ...opts, timeoutMs: opts.timeoutMs ?? 60_000 });
  return r.code ? failure(r.stderr, up.url) : { ok: true };
}

/**
 * A git command that reaches a server: nothing is asked on a terminal or in a window; the secret, if any, goes to it through a
 * credential helper (HTTPS) or SSH_ASKPASS. To Azure DevOps it goes with the first request (signInFirst). Refused, the server
 * is asked once more as git itself signs in: a password for Windows sign-in is no Basic one, and curl would send both. So it
 * is after a 400, and when git-lfs failed: a header of the person's own git settings (http.extraHeader), or the sign-in the
 * server gave for a large file, goes with it, and a server may take only one.
 */
export async function netGit(root: string, url: string, args: string[], opts: { secret?: GitSecret; askpassDir: string; signal?: AbortSignal; timeoutMs: number }): Promise<Run> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASK_YESNO: 'false' };
  const pre: string[] = [...(await windowsTls())];
  const kind = remoteKind(url);
  const go = async (all: NodeJS.ProcessEnv, more: string[] = []): Promise<Run> => {
    const r = await git(root, [...pre, ...more, ...args], all, opts.timeoutMs, opts.signal);
    return { ...r, stdout: redact(r.stdout, all), stderr: redact(r.stderr, all) };
  };
  if (opts.secret && kind === 'https') {
    env.KURULTAY_GIT_USER = opts.secret.user ?? remoteUser(url) ?? '';
    env.KURULTAY_GIT_PASS = opts.secret.pass;
    // an empty helper drops the configured ones, then comes one that answers from the environment
    pre.push('-c', 'credential.helper=');
    if (/\/_git\//i.test(url)) {
      // (without a helper git would ask by the person's askpass program: not when it is named, but empty)
      const first = { ...env, GIT_ASKPASS: '' };
      signInFirst(first, { url }, env.KURULTAY_GIT_USER, env.KURULTAY_GIT_PASS);
      // (a newer git tries Windows sign-in by itself after a refusal, each time with the refused sign-in beside it: that is for the second try)
      gitSetting(first, `http.${url}.emptyAuth`, 'false');
      const r = await go(first);
      if (!r.code || !(failure(r.stderr, url).auth || /returned error: 400\b|\blfs\b/i.test(r.stderr))) return r;
    }
    return go(env, ['-c', 'credential.helper=!f() { echo "username=$KURULTAY_GIT_USER"; echo "password=$KURULTAY_GIT_PASS"; }; f']);
  }
  if (kind === 'ssh') {
    // the ssh command the user set up (GIT_SSH_COMMAND, core.sshCommand) with: no question on a
    // terminal – with no passphrase ssh gives up at once, with one it takes it from SSH_ASKPASS
    const own = process.env.GIT_SSH_COMMAND || (await git(root, ['config', '--get', 'core.sshCommand'])).stdout.trim() || 'ssh';
    if (opts.secret) Object.assign(env, sshPassEnv(own, opts.secret.pass, opts.askpassDir));
    else env.GIT_SSH_COMMAND = `${own} -o BatchMode=yes`;
  }
  return go(env);
}

/** Commits on each side: the branch's own (ahead) and the upstream's the branch lacks (behind). */
export async function aheadBehind(root: string): Promise<{ ahead: number; behind: number } | undefined> {
  const r = await git(root, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']);
  const m = /^(\d+)\s+(\d+)/.exec(r.stdout.trim());
  return r.code || !m ? undefined : { ahead: Number(m[1]), behind: Number(m[2]) };
}

/** Bring the branch up to its upstream when that only adds commits (no merge); the error when git refuses (e.g. a local change would be overwritten). */
export async function fastForward(root: string): Promise<string | undefined> {
  const r = await git(root, ['merge', '--ff-only', '--quiet', '@{upstream}'], process.env, 120_000);
  return r.code ? r.stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 400) || 'git merge --ff-only failed' : undefined;
}
