import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before } from 'node:test';
import { DesktopService, type SessionData } from '../src/desktop/service.js';
import type { GitStatus } from '../src/desktop/git-panel.js';
import type { BranchPick, BranchQuestion, WorkFlow } from '../src/desktop/work-flow.js';
import type { WorkLogSnapshot } from '../src/desktop/worklog.js';
import { DEFAULT_MOCK_MODELS, startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../src/mock/server.js';
import { CLAMP_PROJECT, tmpProject } from './helpers.js';
import { TEST_AGENT } from './desktop-agent.js';
import { jiraFiles } from './jira-attachments.js';
import { askedFor, paged } from './fake-gitlab.js';

/**
 * The desktop app for the Jira tests of Run's window (Auto / Manual, Local / Git, work trees): the
 * scripted agent on the mock models, a fake Jira and GitLab, a real "server" repository (main and
 * dev) and projects of the person cloned from it.
 */

/** the tests' own git – again when Windows refuses it the config of a repository, which the app may be writing just then */
export const git = (cwd: string, ...args: string[]): string => {
  for (let i = 0; ; i++) {
    try {
      return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    } catch (e) {
      if (i === 5 || !/config': Permission denied/.test(String((e as { stderr?: string }).stderr))) throw e;
    }
  }
};
export const home = tmpProject({}, { prefix: 'k-jira-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

export async function until<T>(fn: () => T | Promise<T>, ms = 60_000, what = 'condition'): Promise<NonNullable<T>> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

export type Issue = { key: string; fields: { summary: string; description: string; status: { name: string }; updated: string; project: { key: string }; comment: { comments: Array<{ id: string; body: string }> } } };
export const issue = (key: string, summary: string, description: string): Issue => ({ key, fields: { summary, description, status: { name: 'To Do' }, updated: '2026-12-15', project: { key: 'ABC' }, comment: { comments: [] } } });

/** what the model behind the agent's stand-in does: by the turn's message, the step in it and the last tool result */
export type Script = (user: string, step: number, last: string, model: string) => MockReply | undefined;
/** what the test sets: the script of the model, by the turn's message */
export const ctl: { script: Script } = { script: () => undefined };
/** every message a turn of the agent started with (the task, a note, a message of the person) */
export const prompts: string[] = [];
/** every request of the agent's stand-in: the model it went to and the turn's message */
export const asked: Array<{ model: string; user: string; /** every message of the request (what the model was given) */ all: string; /** the pictures in it (data URLs) */ images: string[] }> = [];
/** a second model that can use tools (a choice for the Jira work, or a conversation's) */
export const SECOND = 'mock-coder-second';
/** a third one (several works at once, each on a model of its own) */
export const THIRD = 'mock-coder-third';

async function fakeServers(bare: string) {
  const issues: Issue[] = [];
  const comments: Array<{ key: string; body: string }> = [];
  const mrs: Array<{ source_branch: string; target_branch: string; title: string; description: string }> = [];
  /** every merge request asked for – a second one of a branch too (the server answers 409: the open one is updated) */
  const posts: typeof mrs = [];
  /** how the stand-in GitLab answers (a test sets these) */
  const flags = { noMrUrl: false, /** ms the discussions of a merge request take to come */ slowTalk: 0 };
  /** issues the Jira query no longer returns (moved on – In Review, say); still there by their key */
  const hidden = new Set<string>();
  /** every read of one issue (GET /rest/api/2/issue/KEY), by key */
  const issueReads: string[] = [];
  /** what the reviewers say on the merge requests (by iid), Kurultay's replies, the threads resolved, the looks at them */
  type Note = { id: number; body: string; author: { username: string; name: string }; created_at: string; resolvable: boolean; resolved?: boolean; position?: Record<string, unknown> };
  const threads = new Map<number, Array<{ id: string; notes: Note[] }>>();
  const review = {
    next: 900,
    replies: [] as Array<{ iid: number; discussion: string; body: string }>,
    resolved: [] as Array<{ iid: number; discussion: string }>,
    reads: [] as number[],
    /** merge requests merged (no longer open) */
    merged: new Set<number>(),
    /** merge requests closed without a merge */
    closed: new Set<number>(),
    /** merge requests whose own read fails (the server answers 500) */
    broken: new Set<number>(),
    /** every read of a merge request itself (by iid) */
    looks: [] as number[],
    /** the head commit a merge request names (by iid; else its branch's on the server – a made-up one where there is no such branch) */
    shas: new Map<number, string>(),
    /** a reviewer's comment on a line of merge request iid, or on the whole (a thread that can be resolved) */
    add(iid: number, text: string, at?: { path: string; line: number }): string {
      const list = threads.get(iid) ?? [];
      threads.set(iid, list);
      const d = { id: `d${iid}-${list.length + 1}`, notes: [{ id: review.next++, body: text, author: { username: 'rev', name: 'Reviewer' }, created_at: new Date().toISOString(), resolvable: true, resolved: false, ...(at ? { position: { new_path: at.path, old_path: at.path, new_line: at.line, head_sha: 'feedc0de1234' } } : {}) }] };
      list.push(d);
      return d.id;
    },
  };
  const body = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const t = Buffer.concat(chunks).toString('utf8');
    return t ? (JSON.parse(t) as Record<string, unknown>) : {};
  };
  /** a test's own answers, asked first (another fake server behind the same address): undefined – the fake answers; status 0: the connection breaks */
  const hook: { route?: (method: string, url: string, body: Record<string, unknown>) => Promise<{ status: number; json: unknown; headers?: Record<string, string> } | undefined> } = {};
  /** what is attached to the issues */
  const files = jiraFiles();
  const server = createServer(async (req, res) => {
    if (files.answer(req, res)) return;
    const b = await body(req);
    const url = req.url ?? '';
    const json = (code: number, v: unknown, headers: Record<string, string> = {}) => res.writeHead(code, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(v));
    const routed = await hook.route?.(req.method ?? 'GET', url, b);
    if (routed?.status === 0) return void req.socket.destroy();
    if (routed) return json(routed.status, routed.json, routed.headers);
    if (url.startsWith('/rest/api/2/search')) return json(200, { issues: issues.filter((i) => !hidden.has(i.key)) });
    if (url === '/rest/api/2/serverInfo') return json(200, { version: '8.20.4', deploymentType: 'Server' });
    if (url === '/rest/api/2/myself') return json(200, { name: 'oz', displayName: 'Ozkan E' });
    if (url.startsWith('/rest/api/2/mypermissions')) return json(200, { permissions: { ADD_COMMENTS: { havePermission: true } } });
    const im = /^\/rest\/api\/2\/issue\/([A-Z]+-\d+)(\/comment)?/.exec(url);
    if (im) {
      const it = issues.find((i) => i.key === im[1]);
      if (!im[2] && req.method === 'GET') issueReads.push(im[1]);
      if (!it) return json(404, {});
      if (im[2]) {
        comments.push({ key: it.key, body: String(b.body) });
        const id = String(100 + comments.length);
        // (Kurultay writes with the person's token: its comments are on the issue, as the person's, with the next read)
        it.fields.comment.comments.push({ id, body: String(b.body) });
        return json(201, { id });
      }
      return json(200, it);
    }
    if (url === '/api/v4/version') return json(200, { version: '19.2.7-ee' });
    if (url === '/api/v4/personal_access_tokens/self') return json(200, { scopes: ['api'], expires_at: null });
    // the repositories the token reaches (Run's window lists them)
    if (url.startsWith('/api/v4/projects?')) {
      const q = new URL(url, 'http://x').searchParams.get('search') ?? '';
      const all = [{ path_with_namespace: 'team/app', http_url_to_repo: pathToFileURL(bare).href, default_branch: 'main' }, { path_with_namespace: 'team/other', http_url_to_repo: 'https://gitlab.local/team/other.git', default_branch: 'master' }];
      return json(200, all.filter((p) => p.path_with_namespace.includes(q)));
    }
    // the merge requests as GitLab gives them (the Review place lists the open ones)
    const q = new URL(url, 'http://x').searchParams;
    let tips: Map<string, string> | undefined;
    const tip = (branch: string) => (tips ??= new Map(git(bare, 'for-each-ref', '--format=%(refname:lstrip=2)%09%(objectname)', 'refs/heads').split('\n').map((l) => l.split('\t') as [string, string]))).get(branch);
    const raw = (i: number) => ({ id: 1000 + i, iid: i, project_id: 1, source_project_id: 1, target_project_id: 1, title: mrs[i - 1].title, description: mrs[i - 1].description, author: { username: 'kurultay-bot', name: 'Kurultay Bot' }, source_branch: mrs[i - 1].source_branch, target_branch: mrs[i - 1].target_branch, web_url: `https://gitlab.local/team/app/-/merge_requests/${i}`, sha: review.shas.get(i) ?? tip(mrs[i - 1].source_branch) ?? `${i}`.padStart(40, '0'), state: review.merged.has(i) ? 'merged' : review.closed.has(i) ? 'closed' : 'opened', user_notes_count: (threads.get(i) ?? []).reduce((n, d) => n + d.notes.length, 0), references: { full: `team/app!${i}` } });
    // (all of every state, unless it is said which; without scope=all only the token's own – here Kurultay's, by another user)
    if (url.startsWith('/api/v4/merge_requests?')) return json(200, ...paged(q.get('scope') === 'all' ? askedFor(mrs.map((_, i) => raw(i + 1)), q) : [], q));
    if (url === '/api/v4/user') return json(200, { username: 'oz', name: 'Ozkan E' });
    // a merge request's discussions: read, replied to, resolved; the merge request itself (open)
    const dm = /\/merge_requests\/(\d+)(\/discussions)?(?:\/([^/?]+))?(\/notes)?(?:\?(.*))?$/.exec(url);
    if (dm) {
      const iid = Number(dm[1]);
      if (!dm[2]) {
        review.looks.push(iid);
        if (review.broken.has(iid)) return json(500, { message: 'down' });
        return mrs[iid - 1] ? json(200, raw(iid)) : json(404, {});
      }
      const list = threads.get(iid) ?? [];
      if (!dm[3] && req.method === 'GET') {
        review.reads.push(iid);
        // what was said when it was asked (a slow server answers with that)
        const said = JSON.parse(JSON.stringify(list));
        if (flags.slowTalk) await new Promise((r) => setTimeout(r, flags.slowTalk));
        return json(200, ...paged(said, q));
      }
      const d = list.find((x) => x.id === decodeURIComponent(dm[3] ?? ''));
      if (!d) return json(404, {});
      if (dm[4] && req.method === 'POST') {
        const n: Note = { id: review.next++, body: String(b.body), author: { username: 'kurultay', name: 'Kurultay' }, created_at: new Date().toISOString(), resolvable: true };
        d.notes.push(n);
        review.replies.push({ iid, discussion: d.id, body: n.body });
        return json(201, { id: n.id });
      }
      if (req.method === 'PUT' && /resolved=true/.test(dm[5] ?? '')) {
        for (const n of d.notes) n.resolved = true;
        review.resolved.push({ iid, discussion: d.id });
        return json(200, {});
      }
      return json(404, {});
    }
    // those of the project: of a branch, in a state (GitLab answers 409 to a second open one into the same branch – another it opens)
    if (/\/merge_requests\?/.test(url) && req.method === 'GET') return json(200, ...paged(askedFor(mrs.map((_, i) => raw(i + 1)), q), q));
    if (url.includes('/merge_requests') && req.method === 'POST') {
      posts.push(b as (typeof mrs)[number]);
      const there = askedFor(mrs.map((_, i) => raw(i + 1)), new URLSearchParams({ state: 'opened', source_branch: String(b.source_branch), target_branch: String(b.target_branch) }))[0];
      if (there) return json(409, { message: [`Another open merge request already exists for this source branch: !${there.iid}`] });
      mrs.push(b as (typeof mrs)[number]);
      // a server that answers without the request's address (an older or odd GitLab)
      if (flags.noMrUrl) return json(201, {});
      return json(201, { web_url: `https://gitlab.local/team/app/-/merge_requests/${mrs.length}`, iid: mrs.length });
    }
    if (url.includes('/repository/files/')) return json(404, {});
    if (url.startsWith('/api/v4/projects/')) return json(200, { path_with_namespace: 'team/app', http_url_to_repo: pathToFileURL(bare).href, default_branch: 'main', permissions: { project_access: { access_level: 40 } } });
    return json(404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  // (a Manual work looks at its issue every second, until the process ends: its connections must not keep that from ending)
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, files, issues, comments, mrs, posts, flags, review, hidden, issueReads, hook, close };
}

/** the "GitLab" repository: main, and a dev branch a little ahead */
export function remote(): string {
  const base = tmpProject({});
  const bare = join(base, 'app.git');
  mkdirSync(bare);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  const seed = tmpProject(CLAMP_PROJECT);
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  git(seed, 'push', '-q', bare, 'main');
  git(seed, 'checkout', '-qb', 'dev');
  writeFileSync(join(seed, 'DEV.md'), 'dev\n');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'dev');
  git(seed, 'push', '-q', bare, 'dev');
  return bare;
}

/** a project of the person: a clone of the repository, on dev, with changes of their own they did not commit */
export function localProject(bare: string): string {
  const dir = tmpProject({}, { prefix: 'k-jira-local-' });
  git(dir, 'clone', '-q', '-b', 'dev', pathToFileURL(bare).href, '.');
  git(dir, 'config', 'user.name', 'Person');
  git(dir, 'config', 'user.email', 'p@p');
  writeFileSync(join(dir, 'DEV.md'), 'dev – my own unfinished words\n');
  writeFileSync(join(dir, 'mine.txt'), 'my scratch\n');
  return dir;
}

let mock: MockServerHandle;
/** the model requests whose answer the agent's side hung up on (an answer thrown away) */
export const mockAborted = (): number => mock.aborted();
export let fake: Awaited<ReturnType<typeof fakeServers>>;
export let svc: DesktopService;
export let bare: string;
export const repoUrl = () => pathToFileURL(bare).href;

export type Row = { key: string; state: string; detail: string; mr?: string; mode?: string; project: string; conv?: boolean; stopping?: boolean };
export type IssueView = { row: Row; log?: WorkLogSnapshot; mode?: string; session?: string; manual: boolean; source?: { kind: string; repo?: string; dir?: string; target?: string }; details: Array<{ k: string; v: string }>; local?: unknown };
export const list = async (refresh = false) => (await svc.call('jira.list', { refresh })) as { busy: boolean; running?: string; stopping?: boolean; issues: Row[] };
export const view = (key: string) => svc.call('jira.issue', { key }) as Promise<IssueView>;
export const idle = () => until(async () => !(await list()).busy, 180_000, 'the Jira work');
/** an issue worked on with the person runs beside the rest: its own end */
export const settled = (key: string) => until(async () => ((await view(key)).row.state !== 'running' ? true : undefined), 180_000, `the end of ${key}`);
export const session = (id: string) => svc.call('sessions.get', { id }) as Promise<SessionData & { running: boolean; /** what it changes is in a work tree, not in the person's folder */ tree?: boolean; pending?: string[]; unsent?: string; /** what Kurultay does with the issue's work while no turn runs */ doing?: string; stopping?: boolean }>;
export const lines = (log?: WorkLogSnapshot) => (log?.stages ?? []).flatMap((s) => s.lines.map((l) => `${l.what} ${l.logs.join(' ')}`));

/** what the Git panel shows of a work, and what a button of it answers */
export type PanelStatus = Extract<GitStatus, { repo: true }> & { flow: WorkFlow };
export type PanelAnswer = { ok: boolean; ask?: BranchQuestion; text?: string; error?: string; auth?: string; host?: string; sha?: string; behind?: boolean; status: PanelStatus; mr?: { label: string; url: string } };
/** The Git panel beside a Jira work: its buttons, through the calls the window makes. */
export async function gitOf(key: string) {
  const sid = (await view(key)).session;
  if (!sid) throw new Error(`${key} has no conversation`);
  const root = (await session(sid)).project;
  if (!git(root, 'config', '--default', '', 'user.email')) {
    git(root, 'config', 'user.name', 'Dev');
    git(root, 'config', 'user.email', 'dev@example.com');
  }
  const who = { project: root, session: sid, issue: key };
  const call = (method: string, p: Record<string, unknown> = {}) => svc.call(method, { ...who, ...p }) as Promise<PanelAnswer>;
  return {
    root,
    status: () => svc.call('git.status', who) as Promise<PanelStatus>,
    call,
    /** these files staged and committed (`pick`: the answer to "on which branch?") */
    commit: async (files: string[], message: string, pick: BranchPick = {}) => {
      await svc.call('git.stage', { ...who, paths: files });
      return call('git.commit', { message, ...pick });
    },
    push: (p: Record<string, unknown> = {}) => call('git.push', p),
    request: (p: Record<string, unknown> = {}) => call('git.request', p),
  };
}
/**
 * The person hands a work on in its Git panel: what belongs to it committed (`files`; none given: every changed file) on
 * its branch (`name`; none given: the ready name of the window), then Create merge request – or, with `stay`, pushed
 * straight to the branch it started from and finished.
 */
export async function handOn(key: string, o: { files?: string[]; message?: string; name?: string; stay?: boolean } = {}): Promise<PanelAnswer> {
  const g = await gitOf(key);
  const files = o.files ?? (await g.status()).files.map((f) => f.path);
  /** pressed – and pressed again with the answer when it asks for the branch */
  const press = async (go: (pick: BranchPick) => Promise<PanelAnswer>) => {
    const r = await go({});
    const out = r.ask ? await go(o.stay ? { stay: true } : { name: o.name ?? r.ask.name }) : r;
    if (!out.ok) throw new Error(out.error ?? JSON.stringify(out));
    return out;
  };
  if (files.length) await press((pick) => g.commit(files, o.message ?? 'feat: the work', pick));
  if (!o.stay) return press((pick) => g.request({ ...pick }));
  const out = await press((pick) => g.push({ ...pick }));
  await svc.call('jira.finish', { key });
  return out;
}

export const SVC_OPTS: NonNullable<ConstructorParameters<typeof DesktopService>[0]> = { heartbeatMs: 20, quietMs: 30, upstreamEveryMs: 0, holdIdleMs: 300, noteWaitMs: 1000, issueReadMs: 1500 };

/** the app closed and opened again (its settings, state and conversations stay on disk; `closed`: what the person does meanwhile) */
export async function restartApp(closed?: () => void): Promise<void> {
  await svc.dispose();
  closed?.();
  svc = new DesktopService(SVC_OPTS);
  await svc.call('test.models', { kind: 'quick' });
}

/** the models of the settings: the first one, or both (the second one a choice) */
export async function useModels(models: string[], edit?: (cfg: Record<string, unknown>) => void): Promise<void> {
  const r = (await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models, helper: { baseUrl: '', models: [] }, jira: { url: fake.url, token: 'pat', username: '', mention: '' }, gitlab: { url: fake.url, token: 'gl' } } })) as { problems: string[]; view: { configPath: string } };
  assert.deepEqual(r.problems, []);
  const cfg = JSON.parse(readFileSync(r.view.configPath, 'utf8'));
  cfg.gitlab.workDir = join(home, 'jira-work');
  edit?.(cfg);
  writeFileSync(r.view.configPath, JSON.stringify(cfg));
  await svc.call('test.models', { kind: 'quick' });
}

/** the app with its fakes for the tests of one file: made before them, closed after (`opts`: more options of the app; `blind`: models that see no pictures) */
export function useJiraKit(opts: ConstructorParameters<typeof DesktopService>[0] = {}, blind: string[] = []): void {
  before(async () => {
    Object.assign(SVC_OPTS, opts);
    bare = remote();
    mock = await startMockServer([...DEFAULT_MOCK_MODELS, { id: SECOND, quality: 'good' as const, tools: true, ctx: 65_536, latencyMs: 5 }, { id: THIRD, quality: 'good' as const, tools: true, ctx: 65_536, latencyMs: 5 }].map((m) => ({ ...m, images: !blind.includes(m.id), handler: (r: MockRequest) => {
      if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
      const at = r.messages.map((x) => x.role).lastIndexOf('user');
      const user = String(r.messages[at]?.content ?? '');
      asked.push({ model: m.id, user, all: r.messages.map((x) => String(x.content ?? '')).join('\n'), images: r.images });
      const step = r.messages.slice(at + 1).filter((x) => x.role === 'tool').length;
      if (step === 0 && !r.messages.slice(at + 1).length) prompts.push(user);
      return ctl.script(user, step, String([...r.messages].reverse().find((x) => x.role === 'tool')?.content ?? ''), m.id) ?? { content: 'Done.' };
    } })));
    fake = await fakeServers(bare);
    svc = new DesktopService(SVC_OPTS);
    const saved = (await svc.call('settings.save', {
      access: { baseUrl: mock.url, apiKey: '', models: ['mock-coder-strong'], helper: { baseUrl: '', models: [] }, jira: { url: fake.url, token: 'pat', username: '', mention: '' }, gitlab: { url: fake.url, token: 'gl' } },
      general: { jiraReadSeconds: 1 },
    })) as { problems: string[]; view: { configPath: string } };
    assert.deepEqual(saved.problems, []);
    const raw = JSON.parse(readFileSync(saved.view.configPath, 'utf8'));
    raw.gitlab.workDir = join(home, 'jira-work');
    writeFileSync(saved.view.configPath, JSON.stringify(raw));
    await svc.call('test.models', { kind: 'quick' });
  });

  after(async () => {
    await svc?.dispose();
    await mock?.close();
    fake?.close();
  });
}
