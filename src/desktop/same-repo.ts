import type { GitKind } from '../config.js';
import { repoPathOf, webOf } from '../integrations/git-host.js';
import { git } from './git-fresh.js';

/** Which folder on this computer is a repository of the git server: its remotes, compared with the server's addresses. */

/** an address without its credentials, ".git" and case – to compare two of them */
const plain = (url: string): string => {
  let u = url.trim().replace(/^(https?:\/\/)[^/@]*@/i, '$1');
  try {
    // (an address writes a space as %20, a folder's name does not)
    u = decodeURIComponent(u);
  } catch {
    /* a % of its own: compared as it is */
  }
  // file:///D:/a is D:\a, as git keeps it on Windows
  return u.replace(/^file:\/\/(\/(?=[a-z]:))?/i, '').replace(/\\/g, '/').replace(/\/+$/, '').replace(/\.git$/i, '').toLowerCase();
};
const hostOf = (url: string): string | undefined => /^(?:[a-z+]+:\/\/)?(?:[^@/]*@)?([^:/]+)[:/]/i.exec(url.trim())?.[1]?.toLowerCase();

/** is this remote the repository (by its HTTPS or SSH address, or any other address of it on the same server) – `server`: the one of the settings */
export function sameRepo(kind: GitKind, address: string, repo: { path: string; urls: string[] }, server?: string): boolean {
  const remote = webOf(kind, address);
  const urls = repo.urls.filter(Boolean).map((u) => webOf(kind, u));
  if (urls.some((u) => plain(u) === plain(remote))) return true;
  // the same path on another server is another repository (a mirror) – on Azure DevOps in another collection, too
  const near = urls.filter((u) => hostOf(u) && hostOf(u) === hostOf(remote));
  if (!near.length) return false;
  const web = urls.find((u) => /^https?:/i.test(u));
  try {
    const place = (u: string) => {
      const r = repoPathOf(kind, u, server);
      return `${r.base}/${r.path}`.toLowerCase();
    };
    if (kind === 'azure') return near.some((u) => place(u) === place(remote));
    const root = web ? plain(web).slice(0, -repo.path.length - 1) : undefined;
    const at = /^https?:/i.test(remote) && root ? plain(remote).slice(root.length + 1) : repoPathOf(kind, remote).path;
    return at.toLowerCase() === repo.path.toLowerCase();
  } catch {
    return false;
  }
}

/** the remotes of a folder: name and address */
export async function remotesOf(dir: string, signal?: AbortSignal): Promise<Array<{ name: string; url: string }>> {
  const out = (await git(dir, ['config', '--get-regexp', '^remote\\..*\\.url$'], process.env, 20_000, signal)).stdout;
  return out.split('\n').map((l) => /^remote\.(.+)\.url\s+(.+)$/.exec(l.trim())).filter((m): m is RegExpExecArray => !!m).map((m) => ({ name: m[1]!, url: m[2]! }));
}
