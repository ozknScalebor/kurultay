import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A repository's address – HTTPS, SSH or a folder –, how SSH is given what the person typed, and the way
 * round SSH: the same repository over HTTPS, signed in to with what Settings › Git has.
 */

/** What the user typed for a server that asked: a user name and password (or token) over HTTPS, a key's passphrase over SSH. */
export interface GitSecret {
  user?: string;
  pass: string;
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

/** The remote of a repository its works go to, by name: origin, whatever others there are – else the first one. */
export const mainRemote = (remotes: string[]): string => (remotes.includes('origin') ? 'origin' : (remotes[0] ?? 'origin'));

/** The host of a remote URL (https://host/…, ssh://user@host/…, user@host:path). */
export function remoteHost(url: string): string {
  const m = /^[a-z]+:\/\/(?:[^@/]*@)?([^/:]+)/i.exec(url);
  if (m) return m[1].toLowerCase();
  return remoteKind(url) === 'ssh' ? (scp(url)?.host ?? '').toLowerCase() : '';
}

/**
 * Is a repository's address on this server? By SSH it often has a name of its own (ssh.gitlab.company), a short one, or
 * one of the person's SSH settings, which may be any server's: then the server says whether it has the repository.
 */
export function onServer(url: string, server: string): boolean {
  const [a, b] = [remoteHost(url), remoteHost(server)];
  if (!a || !b || a === b) return true;
  const number = (h: string) => /^[\d.]+$/.test(h);
  const [x, y] = [a, b].map((h) => (number(h) ? [h] : h.split('.'))) as [string[], string[]];
  if (x.length === 1 || y.length === 1) return x[0] === y[0] || (remoteKind(url) === 'ssh' && x.length === 1 && !number(a));
  const n = Math.min(x.length, y.length);
  return x.slice(-n).join('.') === y.slice(-n).join('.') || (n > 2 && x.slice(1).join('.') === y.slice(1).join('.'));
}

/** The user name in a remote URL (https://user@host/…, git@host:…), if any. */
export function remoteUser(url: string): string | undefined {
  const m = /^[a-z]+:\/\/([^@/:]+)(?::[^@/]*)?@/i.exec(url);
  if (m) return m[1];
  return remoteKind(url) === 'ssh' ? scp(url)?.user : undefined;
}

/** SSH refused the sign-in: no key the server knows, or one that is locked with a passphrase */
export const sshRefused = (stderr: string): boolean => /Permission denied \(|passphrase|Load key .*: (incorrect|invalid)/i.test(stderr);

/** HTTPS did not get in either: refused there, or not reached – SSH's own answer still stands */
export const webRefused = (stderr: string): boolean => /Authentication failed|could not read (Username|Password)|terminal prompts disabled|Access denied|returned error: \d+|unable to access|repository .*not found|could not be found/i.test(stderr);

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

/** What ssh takes a typed passphrase (or password) with: `own` is the ssh command the user set up. */
export function sshPassEnv(own: string, pass: string, askpassDir: string): NodeJS.ProcessEnv {
  return {
    KURULTAY_SSH_PASS: pass,
    KURULTAY_NODE: process.execPath,
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    SSH_ASKPASS: sshAskpass(askpassDir),
    SSH_ASKPASS_REQUIRE: 'force',
    DISPLAY: process.env.DISPLAY ?? ':0',
    GIT_SSH_COMMAND: `${own} -o BatchMode=no -o NumberOfPasswordPrompts=1`,
  };
}

/**
 * The same repository over HTTPS: the git options that make a command use the address of the server set up in
 * Settings › Git in place of the SSH one (url.….insteadOf – for this command only, the repository's own settings
 * stay). None when the SSH address is on another host, or the settings have no address or nothing to sign in with.
 * `raw`: the address as the repository has it written, when the user's own insteadOf turns it into the SSH one.
 */
export function overHttps(ssh: string, cfg: { url?: string; repo?: string; token?: string; password?: string }, raw = ssh): { args: string[]; url: string } | undefined {
  if (remoteKind(ssh) !== 'ssh' || !(cfg.password ?? cfg.token)) return undefined;
  const server = [cfg.url, cfg.repo].map((x) => x?.trim() ?? '').find((x) => /^https?:\/\//i.test(x));
  if (!server || remoteHost(server) !== remoteHost(ssh)) return undefined;
  let web: URL;
  try {
    web = new URL(server);
  } catch {
    return undefined;
  }
  // what stands before the repository's path
  const head = /^ssh:\/\/[^/]+\//i.exec(ssh)?.[0] ?? ssh.slice(0, ssh.indexOf(':') + 1);
  const path = ssh.slice(head.length).replace(/^\/+/, '');
  // a GitLab under a path of its server (https://host/gitlab) leaves that path out of its SSH addresses; Azure DevOps has it in both
  const under = cfg.url?.trim() === server && !/(^|\/)_git\//i.test(path) ? web.pathname.replace(/\/+$/, '') : '';
  const base = `${web.protocol}//${web.host}${under}/`;
  const user = remoteUser(ssh);
  const host = remoteHost(ssh);
  // (the submodules on the same server too: its usual SSH addresses)
  const heads = [...new Set([head, `${head}/`, ...(user ? [`${user}@${host}:`, `ssh://${user}@${host}/`] : [])])];
  const args = heads.flatMap((h) => ['-c', `url.${base}.insteadOf=${h}`]);
  if (raw !== ssh) args.push('-c', `url.${base}${path}.insteadOf=${raw}`);
  return { args, url: `${base}${path}` };
}
