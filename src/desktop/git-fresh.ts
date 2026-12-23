import { NO_INDEX_WRITES } from '../util/git-env.js';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { longPaths, schannelRetry, windowsTls } from '../integrations/gitlab.js';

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

/** What the user typed for a server that asked: a user name and password (or token) over HTTPS, a key's passphrase over SSH. */
export interface GitSecret {
  user?: string;
  pass: string;
}

export type FetchResult = { ok: true } | { ok: false; error: string; auth?: 'https' | 'ssh'; hostKey?: boolean };

type Run = { code: number; stdout: string; stderr: string };

export async function git(root: string, args: string[], env: NodeJS.ProcessEnv = process.env, timeoutMs = 20_000, signal?: AbortSignal): Promise<Run> {
  const r = await gitOnce(root, args, env, timeoutMs, signal);
  // the server's certificate refused by git's own list: once more with the Windows store (see schannelRetry)
  const again = r.code ? schannelRetry(args, r.stderr) : undefined;
  return again ? gitOnce(root, again, env, timeoutMs, signal) : r;
}

function gitOnce(root: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number, signal?: AbortSignal): Promise<Run> {
  return new Promise((resolve, reject) => {
    // a fast-forward checks files out: long paths on Windows as in the Jira work
    execFile('git', [...longPaths(), ...args], { cwd: root, env: { ...env, ...NO_INDEX_WRITES }, timeout: timeoutMs, windowsHide: true, maxBuffer: 16 * 1024 * 1024, signal }, (err, stdout, stderr) => {
      if (signal?.aborted) return reject(signal.reason ?? err);
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) + (err && (err as { killed?: boolean }).killed ? `\ngit took more than ${Math.round(timeoutMs / 1000)} s` : '') });
    });
  });
}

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

/** git's scp-like address: user@host:path, or host:path with a host of two letters at least (C:\repo is a drive) */
const SCP = /^(?:([^@/\\\s:]+)@([^@/\\\s:]+)|([^@/\\\s:]{2,})):(?!\/\/)/;
const scp = (url: string) => {
  const m = SCP.exec(url);
  return m ? { user: m[1], host: m[2] ?? m[3] } : undefined;
};

/** https://… (or http) – else SSH (ssh://…, git@host:path, host:path) or a local path. */
export function remoteKind(url: string): 'https' | 'ssh' | 'local' {
  if (/^https?:\/\//i.test(url)) return 'https';
  if (/^ssh:\/\//i.test(url) || (!/^[a-z][\w+.-]*:\/\//i.test(url) && SCP.test(url))) return 'ssh';
  return 'local';
}

/** The host of a remote URL (https://host/…, ssh://user@host/…, user@host:path). */
export function remoteHost(url: string): string {
  const m = /^[a-z]+:\/\/(?:[^@/]*@)?([^/:]+)/i.exec(url);
  if (m) return m[1].toLowerCase();
  return remoteKind(url) === 'ssh' ? (scp(url)?.host ?? '').toLowerCase() : '';
}

/** The user name in a remote URL (https://user@host/…, git@host:…), if any. */
export function remoteUser(url: string): string | undefined {
  const m = /^[a-z]+:\/\/([^@/:]+)(?::[^@/]*)?@/i.exec(url);
  if (m) return m[1];
  return remoteKind(url) === 'ssh' ? scp(url)?.user : undefined;
}

/** Says how a fetch failed: the server wants credentials (and which kind), or an SSH host key is not known. */
export function failure(stderr: string, url: string): FetchResult & { ok: false } {
  const text = stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 400) || 'git fetch failed';
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(stderr)) return { ok: false, error: text, hostKey: true };
  const kind = remoteKind(url);
  if (kind === 'https' && /Authentication failed|could not read (Username|Password)|terminal prompts disabled|HTTP Basic: Access denied|returned error: 40[13]|Invalid username or password/i.test(stderr)) return { ok: false, error: text, auth: 'https' };
  if (kind === 'ssh' && /Permission denied \(|passphrase|incorrect passphrase|Load key .*: (incorrect|invalid)/i.test(stderr)) return { ok: false, error: text, auth: 'ssh' };
  return { ok: false, error: text };
}

/**
 * The script SSH runs for a key's passphrase (SSH_ASKPASS): it prints the passphrase from the
 * environment of the git command – the passphrase is never in the file. Written once.
 */
export function sshAskpass(dir: string, platform: NodeJS.Platform = process.platform): string {
  mkdirSync(dir, { recursive: true });
  const sh = join(dir, 'ssh-askpass.sh');
  if (!existsSync(sh)) {
    writeFileSync(sh, '#!/bin/sh\nprintf \'%s\\n\' "$KURULTAY_SSH_PASS"\n');
    chmodSync(sh, 0o755);
  }
  if (platform !== 'win32') return sh;
  // Windows' own OpenSSH starts a .cmd; node prints the value as it is (an echo would read % and ^)
  const cmd = join(dir, 'ssh-askpass.cmd');
  if (!existsSync(cmd)) writeFileSync(cmd, '@"%KURULTAY_NODE%" -e "process.stdout.write(process.env.KURULTAY_SSH_PASS + \'\\n\')"\r\n');
  return cmd;
}

/**
 * git fetch of the upstream's remote. Nothing is asked on a terminal or in a window (Git
 * Credential Manager); with a secret, an HTTPS user name and password go to git through a
 * credential helper that reads them from the environment, an SSH passphrase through SSH_ASKPASS.
 */
export async function fetchUpstream(root: string, up: Upstream, opts: { secret?: GitSecret; askpassDir: string; signal?: AbortSignal; timeoutMs?: number }): Promise<FetchResult> {
  const { env, pre } = await netEnv(root, up.url, opts);
  const r = await git(root, [...pre, 'fetch', '--quiet', '--no-tags', up.remote], env, opts.timeoutMs ?? 60_000, opts.signal);
  if (!r.code) return { ok: true };
  return failure(hide(r.stderr, opts.secret), up.url);
}

/**
 * What a git command that reaches a server runs with: nothing is asked on a terminal or in a
 * window; the secret the user typed, if any, through a credential helper (HTTPS) or SSH_ASKPASS.
 */
export async function netEnv(root: string, url: string, opts: { secret?: GitSecret; askpassDir: string }): Promise<{ env: NodeJS.ProcessEnv; pre: string[] }> {
  const up = { url };
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', GIT_ASK_YESNO: 'false' };
  const pre: string[] = [...(await windowsTls())];
  const kind = remoteKind(up.url);
  if (opts.secret && kind === 'https') {
    env.KURULTAY_GIT_USER = opts.secret.user ?? remoteUser(up.url) ?? '';
    env.KURULTAY_GIT_PASS = opts.secret.pass;
    // an empty helper first drops the configured ones, then one that answers from the environment
    pre.push('-c', 'credential.helper=', '-c', 'credential.helper=!f() { echo "username=$KURULTAY_GIT_USER"; echo "password=$KURULTAY_GIT_PASS"; }; f');
  }
  if (kind === 'ssh') {
    // the ssh command the user set up (GIT_SSH_COMMAND, core.sshCommand) with: no question on a
    // terminal – with no passphrase ssh gives up at once, with one it takes it from SSH_ASKPASS
    const own = process.env.GIT_SSH_COMMAND || (await git(root, ['config', '--get', 'core.sshCommand'])).stdout.trim() || 'ssh';
    if (opts.secret) {
      env.KURULTAY_SSH_PASS = opts.secret.pass;
      env.KURULTAY_NODE = process.execPath;
      if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
      env.SSH_ASKPASS = sshAskpass(opts.askpassDir);
      env.SSH_ASKPASS_REQUIRE = 'force';
      env.DISPLAY ??= ':0';
      env.GIT_SSH_COMMAND = `${own} -o BatchMode=no -o NumberOfPasswordPrompts=1`;
    } else env.GIT_SSH_COMMAND = `${own} -o BatchMode=yes`;
  }
  return { env, pre };
}

export function hide(text: string, secret?: GitSecret): string {
  return secret && secret.pass.length > 2 ? text.split(secret.pass).join('***') : text;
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
