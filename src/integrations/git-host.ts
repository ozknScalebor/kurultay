import type { GitKind, GitLabConfig } from '../config.js';
import { azureWeb, onServer, remoteHost } from '../util/git-remote.js';
import { AzureCi, AzureDevOps, azureBase, azureRepoOf, openPullRequest } from './azure.js';
import { CiUnavailable, GitLabCi, type FailedJob, type Pipeline } from './gitlab-ci.js';
import { openMergeRequest, projectOf, type GitRepo, type MergeRequest, type RequestToOpen } from './gitlab.js';
import { GitLabMrs, gitlabBase, type DiffRefs, type MergeRequestInfo, type MrDiscussion, type MrFileDiff, type MrUser } from './gitlab-mr.js';

/**
 * The git server of the work – GitLab or Azure DevOps – behind one face: its merge (pull) requests
 * for the review and the Jira work, its CI, opening a request for a branch. Both clients give the
 * same shapes, so the review and the Jira work have one path for both.
 */

export interface MrApi {
  me(signal?: AbortSignal): Promise<MrUser>;
  open(signal?: AbortSignal): Promise<{ items: MergeRequestInfo[]; more: boolean; missing?: string }>;
  detail(projectId: number | string, iid: number, signal?: AbortSignal): Promise<MergeRequestInfo & { diffRefs?: DiffRefs }>;
  /** the change file by file; `of`: only these files are needed (Azure DevOps gives no diff: each file is read) */
  diffs(projectId: number | string, iid: number, headSha?: string, signal?: AbortSignal, of?: string[]): Promise<MrFileDiff[]>;
  project(projectId: number | string, signal?: AbortSignal): Promise<{ path: string; httpUrl: string; sshUrl: string }>;
  discussions(projectId: number | string, iid: number, signal?: AbortSignal): Promise<MrDiscussion[]>;
  commentOnLine(projectId: number | string, iid: number, c: { body: string; refs: DiffRefs; path: string; oldPath: string; line: number; oldLine?: number; text?: string }, signal?: AbortSignal): Promise<{ id: string }>;
  comment(projectId: number | string, iid: number, body: string, signal?: AbortSignal): Promise<{ id: string }>;
  reply(projectId: number | string, iid: number, discussionId: string, body: string, signal?: AbortSignal): Promise<{ id: number }>;
  resolve(projectId: number | string, iid: number, discussionId: string, signal?: AbortSignal): Promise<void>;
  /** the ref a request's head is fetched by */
  headRef(iid: number): string;
  /** the repositories the token can reach (the newest work first), with a word of the name or path to look for */
  repos(search?: string, signal?: AbortSignal): Promise<HostRepo[]>;
}

/** a repository of the git server, as the Run window lists it */
export interface HostRepo {
  /** group/project on GitLab, Project/Repository on Azure DevOps */
  path: string;
  /** what it is cloned from (HTTPS) */
  url: string;
  defaultBranch?: string;
}

export interface CiApi {
  pipelineFor(sha: string): Promise<Pipeline | undefined>;
  failedJobs(pipeline: number): Promise<FailedJob[]>;
  trace(job: number): Promise<string>;
  targetFailures(target: string): Promise<Set<string> | undefined>;
}

/** The server's name as people say it. */
export const hostName = (kind: GitKind): string => (kind === 'azure' ? 'Azure DevOps' : 'GitLab');

/** What a request is called on the server. */
export const requestName = (kind: GitKind): string => (kind === 'azure' ? 'pull request' : 'merge request');

/** The server's address of a configuration: GitLab's base, Azure's collection. */
export function serverOf(kind: GitKind, cfg: GitLabConfig): string | undefined {
  return kind === 'azure' ? azureBase(cfg) : gitlabBase(cfg);
}

/** A repository address as the server's address and the repository's path on it (group/project, or Project/Repository). */
export function repoPathOf(kind: GitKind, url: string, base?: string): { base: string; path: string } {
  if (kind === 'azure') {
    const r = azureRepoOf(url, base);
    return { base: r.collection, path: `${r.project}/${r.repo}` };
  }
  return projectOf(url, base);
}

/** An address of the server in the one form they are compared in (see azureWeb). */
export const webOf = (kind: GitKind, url: string): string => (kind === 'azure' ? azureWeb(url) : url);

/**
 * Is a repository on the server of the settings? On Azure DevOps each collection (an organization) is a server of its own:
 * another one has other projects of the same names.
 */
export function sameServer(kind: GitKind, url: string, server: string): boolean {
  try {
    if (kind === 'azure') azureRepoOf(url, server);
  } catch {
    return false;
  }
  return onServer(webOf(kind, url), webOf(kind, server));
}

/**
 * Do the credentials of the settings go to a repository's server? They do to their host, whatever collection of it the
 * repository is in: an account is one of the whole server. (dev.azure.com is no server: an organization there is one.)
 */
export function signsInTo(kind: GitKind, url: string, server: string): boolean {
  const [a, b] = [url, server].map((u) => /^https?:\/\/(?:[^@/]*@)?(dev\.azure\.com\/[^/]+)/i.exec(webOf(kind, u))?.[1]!.toLowerCase() ?? remoteHost(u));
  return a === b;
}

/** The server of a repository as it is named to a person: its host – on Azure DevOps with the collection. */
export function serverName(kind: GitKind, url: string): string {
  try {
    if (kind === 'azure') return azureRepoOf(url).collection.replace(/^https?:\/\//i, '');
  } catch {
    /* no address of Azure DevOps */
  }
  return remoteHost(url);
}

export function mrApi(kind: GitKind, cfg: GitLabConfig, doFetch: typeof fetch = fetch): MrApi {
  return kind === 'azure' ? new AzureDevOps(cfg, doFetch) : new GitLabMrs(cfg, doFetch);
}

export function ciApi(kind: GitKind, repoUrl: string, cfg: GitLabConfig, doFetch: typeof fetch = fetch): CiApi {
  if (kind !== 'azure') return new GitLabCi(repoUrl, cfg, doFetch);
  try {
    return new AzureCi(repoUrl, cfg, doFetch);
  } catch (e) {
    // (another collection is in the settings now: it stays so)
    throw new CiUnavailable((e as Error).message);
  }
}

/** Push the branch and open (or find) its merge request – a pull request on Azure DevOps. */
export function openRequest(kind: GitKind, repo: GitRepo, repoUrl: string, cfg: GitLabConfig, mr: RequestToOpen, doFetch: typeof fetch = fetch): Promise<MergeRequest | undefined> {
  return kind === 'azure' ? openPullRequest(repo, repoUrl, cfg, mr, doFetch) : openMergeRequest(repo, repoUrl, cfg, mr, doFetch);
}
