import type { JiraConfig } from '../config.js';
import { readAgain } from '../util/read-again.js';

/**
 * Minimal Jira REST client (no dependencies): finds the issues assigned to the user that hand
 * work to Kurultay, writes comments and moves issues. Works with Jira Server / Data Center
 * (personal access token as Bearer, or user name + password) and Jira Cloud (e-mail + API
 * token). Uses REST API v2, whose description and comment fields are plain (wiki) text.
 */

export interface JiraIssue {
  key: string;
  project: string;
  summary: string;
  description: string;
  status: string;
  updated: string;
  url: string;
  /** comments, oldest first (Jira returns them with the issue) */
  comments?: JiraComment[];
  /** the files attached to it, oldest first – also those in its comments; none said (attachments are off there): undefined */
  files?: JiraFile[];
}

/** A file attached to an issue, as Jira lists it. */
export interface JiraFile {
  id: string;
  name: string;
  size: number;
  /** its MIME type, as the browser that put it there said */
  type?: string;
  created: string;
  author?: string;
  /** where Jira says its content is: only the path of it is used (see `file`) */
  at?: string;
}

export interface JiraComment {
  id: string;
  body: string;
  created: string;
  author?: string;
}

type RawIssue = {
  key: string;
  fields: {
    summary?: string;
    description?: string | null;
    status?: { name?: string };
    updated?: string;
    project?: { key?: string };
    comment?: { comments?: Array<{ id: string; body?: string; created?: string; author?: { displayName?: string; name?: string } }> };
    attachment?: Array<{ id?: string | number; filename?: string; size?: number; mimeType?: string; created?: string; content?: string; author?: { displayName?: string; name?: string } }>;
  };
};

export class JiraError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

type Fetch = typeof fetch;

/**
 * Said with every request to Jira and Confluence: in the app requests go through Chromium, which calls itself a browser
 * (desktop/network.mjs) – and a write of a browser that does not say from which page it comes is refused as a forged one
 * (HTTP 403, "XSRF check failed"). Jira Cloud goes by the name alone, a server of your own takes the other word, too.
 */
export const AS_PROGRAM = { 'user-agent': 'Kurultay', 'x-atlassian-token': 'no-check' };

const FIELDS = 'summary,description,status,updated,project,comment,attachment';
/** one file of an issue may take this long to come */
const FILE_MS = 5 * 60_000;

export class JiraClient {
  private readonly base: string;

  constructor(
    private readonly cfg: JiraConfig,
    private readonly doFetch: Fetch = fetch,
  ) {
    this.base = cfg.url.replace(/\/+$/, '');
  }

  get mention(): string {
    return this.cfg.mention ?? '@kurultay';
  }

  get isCloud(): boolean {
    return /\.atlassian\.net$/i.test(new URL(this.base).hostname);
  }

  /** Authorization header: a token alone is a Bearer PAT; with a user name (Cloud e-mail) or a password it is Basic. */
  authHeader(): string {
    const { username, password, token } = this.cfg;
    if (token && !username) return `Bearer ${token}`;
    if (token && username) return this.isCloud ? `Basic ${b64(`${username}:${token}`)}` : `Bearer ${token}`;
    if (username && password) return `Basic ${b64(`${username}:${password}`)}`;
    throw new JiraError('jira: set "token" (personal access token / API token) or "username" and "password"');
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const signal = AbortSignal.timeout(60_000);
    // a read whose connection broke (a kept-alive socket the server had closed, a network of the computer that changed), also in the middle of the answer, is asked again
    const { r, text } = await readAgain(method, signal, async () => {
      const r = await this.doFetch(`${this.base}${path}`, {
        method,
        headers: { ...AS_PROGRAM, authorization: this.authHeader(), accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });
      return { r, text: await r.text() };
    });
    if (!r.ok) {
      const hint = r.status === 401 ? ' (check the user name / password or token)' : r.status === 403 ? ' (the account may lack the permission, or a CAPTCHA blocks password logins – use a personal access token)' : '';
      throw new JiraError(`jira ${method} ${path}: HTTP ${r.status}${hint}: ${text.slice(0, 300)}`, r.status);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  /**
   * The query: every issue assigned to the user that is not done, the latest changed first. An issue
   * is handed to Kurultay in the app (Run, the queue) or by `kurultay jira --issue`; the mention word
   * only marks a request in a comment.
   */
  jql(): string {
    return this.cfg.jql || 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC';
  }

  /** The issues assigned to the user (the query), up to `max`. */
  async pending(max = 100): Promise<JiraIssue[]> {
    const q = `jql=${encodeURIComponent(this.jql())}&fields=${FIELDS}&maxResults=${max}`;
    type Raw = { issues?: RawIssue[] };
    let raw: Raw;
    try {
      // Cloud replaced /search with /search/jql; Server / Data Center only has /search
      raw = await this.call<Raw>('GET', `/rest/api/2/${this.isCloud ? 'search/jql' : 'search'}?${q}`);
    } catch (e) {
      if (!(e instanceof JiraError) || (e.status !== 404 && e.status !== 410)) throw e;
      raw = await this.call<Raw>('GET', `/rest/api/2/${this.isCloud ? 'search' : 'search/jql'}?${q}`);
    }
    return (raw.issues ?? []).map((i) => this.toIssue(i));
  }

  /** One issue as it is now (summary, description, status, comments). */
  async issue(key: string): Promise<JiraIssue> {
    return this.toIssue(await this.call<RawIssue>('GET', `/rest/api/2/issue/${encodeURIComponent(key)}?fields=${FIELDS}`));
  }

  private toIssue(i: RawIssue): JiraIssue {
    return {
      key: i.key,
      project: i.fields.project?.key ?? i.key.split('-')[0],
      summary: i.fields.summary ?? '',
      description: typeof i.fields.description === 'string' ? i.fields.description : '',
      status: i.fields.status?.name ?? '',
      updated: i.fields.updated ?? '',
      url: `${this.base}/browse/${i.key}`,
      comments: (i.fields.comment?.comments ?? []).map((c) => ({ id: String(c.id), body: c.body ?? '', created: c.created ?? '', author: c.author?.displayName ?? c.author?.name })),
      ...(Array.isArray(i.fields.attachment) ? { files: i.fields.attachment.filter((a) => a && a.id !== undefined).map(toFile).sort((a, b) => (Date.parse(a.created) || 0) - (Date.parse(b.created) || 0) || Number(a.id) - Number(b.id)) } : {}),
    };
  }

  /**
   * The content of a file attached to an issue, up to `max` bytes. The address is made from the Jira of the settings:
   * the one Jira gives may name the server as others reach it, and the token goes nowhere else.
   */
  async file(f: JiraFile, max: number, signal?: AbortSignal): Promise<Uint8Array> {
    const path = this.filePath(f);
    const { username, password, token } = this.cfg;
    const basic = !!username && !!password && !token;
    let r = await this.content(f, path, max, signal);
    // (a Jira that asks for its sign-in page although the name and password came along: told that they did)
    if (r === 'sign-in' && basic && !path.includes('?')) r = await this.content(f, `${path}?os_authType=basic`, max, signal);
    if (r !== 'sign-in') return r;
    throw new JiraError(`Jira gave its sign-in page instead of the file${token && !this.isCloud ? ' – a Jira before 8.17 gives no files to a personal access token: use user name and password (Settings › Jira)' : ''}`);
  }

  private filePath(f: JiraFile): string {
    const said = /\/(secure\/attachment\/\d+\/[^?#]*|rest\/api\/[^/]+\/attachment\/content\/\d+)(?:[?#]|$)/.exec(f.at ?? '')?.[1];
    // Cloud sends the reader on to another server with an address that is its own key; asked so, it gives the file itself
    if (this.isCloud || said?.startsWith('rest/')) return `/rest/api/2/attachment/content/${encodeURIComponent(f.id)}?redirect=false`;
    return `/${said ?? `secure/attachment/${encodeURIComponent(f.id)}/${encodeURIComponent(f.name)}`}`;
  }

  private async content(f: JiraFile, path: string, max: number, stop?: AbortSignal): Promise<Uint8Array | 'sign-in'> {
    const signal = AbortSignal.any([AbortSignal.timeout(FILE_MS), ...(stop ? [stop] : [])]);
    const r = await readAgain('GET', signal, () => this.doFetch(`${this.base}${path}`, { headers: { ...AS_PROGRAM, authorization: this.authHeader(), accept: '*/*' }, signal }));
    if (!r.ok) {
      await r.body?.cancel().catch(() => undefined);
      const why = r.status === 401 ? 'Jira did not accept the sign-in' : r.status === 403 ? 'your account may not read it' : r.status === 404 ? 'it is not there any more' : 'Jira did not give it';
      throw new JiraError(`${why} (HTTP ${r.status})`, r.status);
    }
    const parts: Uint8Array[] = [];
    let size = 0;
    const from = r.body?.getReader();
    for (let x = await from?.read(); x && !x.done; x = await from!.read()) {
      size += x.value.length;
      if (size > max) {
        await from!.cancel().catch(() => undefined);
        throw new JiraError(`it is larger than ${Math.round(max / 1024 / 1024)} MB`);
      }
      parts.push(x.value);
    }
    const all = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      all.set(p, at);
      at += p.length;
    }
    if (f.size && size !== f.size && /^text\/html\b/i.test(r.headers.get('content-type') ?? '')) return 'sign-in';
    if (size < f.size) throw new JiraError(`it did not come whole (${size} of ${f.size} bytes)`);
    return all;
  }

  /** Version and kind of the server (works without a login on most servers). */
  serverInfo(): Promise<{ version?: string; deploymentType?: string; serverTitle?: string }> {
    return this.call('GET', '/rest/api/2/serverInfo');
  }

  /** The user the token or password belongs to (fails with 401 when the credentials are wrong). */
  myself(): Promise<{ name?: string; displayName?: string; emailAddress?: string }> {
    return this.call('GET', '/rest/api/2/myself');
  }

  /** Which of these permissions the user has (e.g. ADD_COMMENTS), optionally in one project. */
  async permissions(names: string[], projectKey?: string): Promise<Record<string, boolean>> {
    const r = await this.call<{ permissions?: Record<string, { havePermission?: boolean }> }>('GET', `/rest/api/2/mypermissions?permissions=${encodeURIComponent(names.join(','))}${projectKey ? `&projectKey=${encodeURIComponent(projectKey)}` : ''}`);
    return Object.fromEntries(names.map((n) => [n, !!r.permissions?.[n]?.havePermission]));
  }

  /** Write a comment; returns its id. */
  async comment(key: string, text: string): Promise<string | undefined> {
    const r = await this.call<{ id?: string | number }>('POST', `/rest/api/2/issue/${encodeURIComponent(key)}/comment`, { body: text });
    return r.id === undefined ? undefined : String(r.id);
  }

  /** Move the issue to the status (or transition) with this name; false when the workflow has none. */
  async transition(key: string, name: string): Promise<boolean> {
    const r = await this.call<{ transitions?: Array<{ id: string; name: string; to?: { name?: string } }> }>('GET', `/rest/api/2/issue/${encodeURIComponent(key)}/transitions`);
    const want = name.toLowerCase();
    const t = r.transitions?.find((x) => x.name.toLowerCase() === want || x.to?.name?.toLowerCase() === want);
    if (!t) return false;
    await this.call('POST', `/rest/api/2/issue/${encodeURIComponent(key)}/transitions`, { transition: { id: t.id } });
    return true;
  }
}

const toFile = (a: NonNullable<RawIssue['fields']['attachment']>[number]): JiraFile => {
  const author = a.author?.displayName ?? a.author?.name;
  return { id: String(a.id), name: a.filename || `file-${a.id}`, size: Number(a.size) || 0, created: a.created ?? '', ...(a.mimeType ? { type: a.mimeType } : {}), ...(author ? { author } : {}), ...(a.content ? { at: a.content } : {}) };
};

const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The mention with its optional settings: "@kurultay", "@kurultay{repo: <url>}" or "@kurultay(repo: <url>)". */
function mentionRe(mention: string): RegExp {
  return new RegExp(`${esc(mention)}(?:\\s*(?:\\{((?:\\{\\{[^}]*\\}\\}|[^}])*)\\}|\\(([^)]*)\\)))?`, 'gi');
}

/** Names a setting may be written with, by the name Kurultay uses (case, spaces, - and _ do not matter). */
const KEY_ALIASES: Record<string, string> = {
  repo: 'repo',
  repository: 'repo',
  repourl: 'repo',
  git: 'repo',
  url: 'repo',
  targetbranch: 'targetbranch',
  target: 'targetbranch',
  branch: 'targetbranch',
  basebranch: 'targetbranch',
  base: 'targetbranch',
  mergeto: 'targetbranch',
  into: 'targetbranch',
};

const keyOf = (k: string) => {
  const n = k.toLowerCase().replace(/[\s_-]+/g, '');
  return KEY_ALIASES[n] ?? n;
};

const QUOTES = /^["'`\u201c\u201d\u2018\u2019\u00ab\u00bb]+|["'`\u201c\u201d\u2018\u2019\u00ab\u00bb]+$/g;

/**
 * "key: value" pairs of a settings text, written in any of the usual ways: separated by commas,
 * semicolons, new lines or only spaces; ":" or "="; keys and values in straight or curly quotes,
 * JSON-like ({"repo": "…", "target_branch": "dev"}); a URL's "https:" is not a key.
 */
export function settingPairs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const keyRe = /(^|[\s,;{(])["'\u201c\u201d\u2018\u2019]?([A-Za-z][A-Za-z0-9]*(?:[ _-][A-Za-z0-9]+)?)["'\u201c\u201d\u2018\u2019]?\s*[:=](?!\/\/)/g;
  const keys = [...text.matchAll(keyRe)].map((m) => ({ key: keyOf(m[2]), start: m.index! + m[1].length, end: m.index! + m[0].length }));
  keys.forEach((k, i) => {
    const raw = text.slice(k.end, i + 1 < keys.length ? keys[i + 1].start : text.length);
    const v = raw.trim().replace(/[\s,;]+$/, '').trim();
    if (v && out[k.key] === undefined) out[k.key] = v;
  });
  return out;
}

/**
 * The settings written with the mention: @kurultay{repo:<url>, target_branch:dev} – see
 * settingPairs for the ways of writing them. The first mention that has them counts. Keys come
 * back by Kurultay's name: repo, targetbranch.
 */
export function mentionSettings(text: string, mention = '@kurultay'): Record<string, string> {
  for (const m of text.matchAll(mentionRe(mention))) {
    const inner = m[1] ?? m[2];
    if (!inner) continue;
    const out = settingPairs(inner);
    if (Object.keys(out).length) return out;
  }
  return {};
}

/** A value as written in Jira: plain, in quotes, <…>, {{…}} or a wiki link [url] / [text|url]. A web address with a space in it is given as git takes it (%20). */
export function cleanUrl(v: string): string {
  let u = v.trim();
  for (let i = 0; i < 3; i++) {
    const before = u;
    u = u.replace(QUOTES, '').trim();
    const link = /^\[(?:[^|\]]*\|)?([^\]]+)\]$/.exec(u);
    if (link) u = link[1].trim();
    u = u.replace(/^<(.*)>$/, '$1').replace(/^\{\{(.*)\}\}$/, '$1').trim();
    if (u === before) break;
  }
  return /^https?:\/\/.*\s/i.test(u) ? u.replace(/[^\x21-\x7e]+/g, encodeURIComponent) : u;
}

/** A setting written on a line of its own ("repo: <url>", "Target branch = dev"), outside the mention. */
function lineSetting(description: string, key: 'repo' | 'targetbranch'): string | undefined {
  for (const line of description.split('\n')) {
    const m = /^\s*[*#-]*\s*["'\u201c\u201d]?([A-Za-z][A-Za-z ]*?(?:[_-][A-Za-z]+)?)["'\u201c\u201d]?\s*[:=](?!\/\/)\s*(\S.*)$/.exec(line);
    if (!m || keyOf(m[1]) !== key || !['repo', 'repository', 'targetbranch', 'target'].includes(m[1].toLowerCase().replace(/[\s_-]+/g, ''))) continue;
    // (words may follow an address; one with a space before its /_git/ – a project of Azure DevOps named so – is the whole line)
    const v = cleanUrl(/\s(?:(?!:\/\/).)*\/_git\//.test(m[2]) ? m[2] : m[2].trim().split(/\s+/)[0]);
    if (v) return v;
  }
  return undefined;
}

/** What the settings (jira.repos) name for a Jira project: its own entry, else the one of "*". */
export function projectRepo(project: string, repos: Record<string, string> = {}): string | undefined {
  return repos[project] || repos[project.toUpperCase()] || repos['*'] || undefined;
}

/**
 * The repository an issue names (the command line – in the app it is chosen in a window): @kurultay{repo: <url>} or a
 * "repo: <url>" line in the description, else the project's entry in jira.repos, else its "*" entry, else gitlab.repo.
 */
export function repoFor(issue: Pick<JiraIssue, 'project' | 'description'>, repos: Record<string, string> = {}, fallback?: string, mention = '@kurultay'): string | undefined {
  const set = mentionSettings(issue.description, mention).repo;
  const own = set ? cleanUrl(set) : lineSetting(issue.description, 'repo');
  return own || projectRepo(issue.project, repos) || fallback;
}

/** The target branch: @kurultay{repo:<url>, target_branch:dev} (also target-branch, "Target Branch", target, branch…) or a "target_branch: dev" line. */
export function targetBranchFor(issue: Pick<JiraIssue, 'description'>, mention = '@kurultay'): string | undefined {
  const v = mentionSettings(issue.description, mention).targetbranch;
  const b = v ? cleanUrl(v) : lineSetting(issue.description, 'targetbranch');
  return b ? b.replace(/^refs\/heads\//, '').replace(/^origin\//, '') || undefined : undefined;
}

/** The task Kurultay gets: summary and description, without the mention (and its settings) and the repo line. */
export function taskOf(issue: JiraIssue, mention: string): string {
  // the mention, its settings and the lines that only give the repository or the target branch
  const body = issue.description
    .replace(mentionRe(mention), '')
    .split('\n')
    .filter((l) => !/^\s*[*#-]*\s*["'\u201c\u201d]?(repo|repository|target[ _-]?branch)["'\u201c\u201d]?\s*[:=](?!\/\/)\s*\S+\s*$/i.test(l))
    .join('\n');
  // Jira wiki markup that only gets in the way
  return `${issue.key}: ${issue.summary}\n\n${cleanWiki(body).trim()}`.trim();
}

/** The text of an @kurultay comment without the mention (undefined: not for Kurultay). */
export function requestOf(comment: JiraComment, mention: string): string | undefined {
  if (!comment.body.toLowerCase().includes(mention.toLowerCase())) return undefined;
  return cleanWiki(comment.body.replace(mentionRe(mention), '')).trim() || undefined;
}

/**
 * What changed between two versions of a description, line by line: the lines that are new
 * and the ones that are gone (order kept, Jira wiki markup made plain).
 */
export function descriptionChange(before: string, after: string): { added: string[]; removed: string[] } {
  const lines = (t: string) => cleanWiki(t).split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
  // the lines of xs that ys does not have (as often as they occur)
  const minus = (xs: string[], ys: string[]) => {
    const left = ys.reduce((m, y) => m.set(y, (m.get(y) ?? 0) + 1), new Map<string, number>());
    return xs.filter((x) => {
      const n = left.get(x) ?? 0;
      if (n) left.set(x, n - 1);
      return !n;
    });
  };
  const a = lines(before);
  const b = lines(after);
  return { added: minus(b, a), removed: minus(a, b) };
}

function cleanWiki(t: string): string {
  return t.replace(/\{code(?::[^}]*)?\}/g, '```').replace(/\{noformat\}/g, '```');
}

function b64(s: string): string {
  return Buffer.from(s, 'utf8').toString('base64');
}
