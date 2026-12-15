import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { DesktopService, type SessionData } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import { DEFAULT_MOCK_MODELS, startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { CLAMP_PROJECT, tmpProject } from '../helpers.js';
import { TEST_AGENT } from '../desktop-agent.js';

/**
 * A Jira issue handed over with Run's window: where the work is done – a repository of the git
 * server and its branch, or an open project folder – and how: Auto (the agent does it unattended,
 * to the merge request) or Manual (a conversation with the person; the agent asks them; Create
 * merge request hands it on). The first note goes into the task; a note added while the agent
 * works reaches it at once, in the same conversation. Every case end to end: the scripted agent
 * on the mock models, a fake Jira and GitLab, real git repositories.
 */

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const home = tmpProject({}, { prefix: 'k-jira-modes-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

async function until<T>(fn: () => T | Promise<T>, ms = 60_000, what = 'condition'): Promise<NonNullable<T>> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

type Issue = { key: string; fields: { summary: string; description: string; status: { name: string }; updated: string; project: { key: string }; comment: { comments: Array<{ id: string; body: string }> } } };
const issue = (key: string, summary: string, description: string): Issue => ({ key, fields: { summary, description, status: { name: 'To Do' }, updated: '2026-12-15', project: { key: 'ABC' }, comment: { comments: [] } } });

/** what the model behind the agent's stand-in does: by the turn's message, the step in it and the last tool result */
type Script = (user: string, step: number, last: string) => MockReply | undefined;
let script: Script = () => undefined;
/** every message a turn of the agent started with (the task, a note, a message of the person) */
const prompts: string[] = [];

async function fakeServers(bare: string) {
  const issues: Issue[] = [];
  const comments: Array<{ key: string; body: string }> = [];
  const mrs: Array<{ source_branch: string; target_branch: string; title: string; description: string }> = [];
  const body = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const t = Buffer.concat(chunks).toString('utf8');
    return t ? (JSON.parse(t) as Record<string, unknown>) : {};
  };
  const server = createServer(async (req, res) => {
    const b = await body(req);
    const url = req.url ?? '';
    const json = (code: number, v: unknown) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(v));
    if (url.startsWith('/rest/api/2/search')) return json(200, { issues });
    if (url === '/rest/api/2/serverInfo') return json(200, { version: '8.20.4', deploymentType: 'Server' });
    if (url === '/rest/api/2/myself') return json(200, { name: 'oz', displayName: 'Ozkan E' });
    if (url.startsWith('/rest/api/2/mypermissions')) return json(200, { permissions: { ADD_COMMENTS: { havePermission: true } } });
    const im = /^\/rest\/api\/2\/issue\/([A-Z]+-\d+)(\/comment)?/.exec(url);
    if (im) {
      const it = issues.find((i) => i.key === im[1]);
      if (!it) return json(404, {});
      if (im[2]) {
        comments.push({ key: it.key, body: String(b.body) });
        return json(201, { id: String(100 + comments.length) });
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
    if (url.startsWith('/api/v4/merge_requests?')) return json(200, []);
    if (url.includes('/merge_requests') && req.method === 'POST') {
      mrs.push(b as (typeof mrs)[number]);
      return json(201, { web_url: `https://gitlab.local/team/app/-/merge_requests/${mrs.length}`, iid: mrs.length });
    }
    if (url.includes('/repository/files/')) return json(404, {});
    if (url.startsWith('/api/v4/projects/')) return json(200, { default_branch: 'main', permissions: { project_access: { access_level: 40 } } });
    return json(404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, issues, comments, mrs, close: () => server.close() };
}

/** the "GitLab" repository: main, and a dev branch a little ahead */
function remote(): string {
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
function localProject(bare: string): string {
  const dir = tmpProject({}, { prefix: 'k-jira-local-' });
  git(dir, 'clone', '-q', '-b', 'dev', pathToFileURL(bare).href, '.');
  git(dir, 'config', 'user.name', 'Person');
  git(dir, 'config', 'user.email', 'p@p');
  writeFileSync(join(dir, 'DEV.md'), 'dev – my own unfinished words\n');
  writeFileSync(join(dir, 'mine.txt'), 'my scratch\n');
  return dir;
}

let mock: MockServerHandle;
let fake: Awaited<ReturnType<typeof fakeServers>>;
let svc: DesktopService;
let bare: string;
const repoUrl = () => pathToFileURL(bare).href;

type Row = { key: string; state: string; detail: string; mr?: string; mode?: string; project: string };
type IssueView = { row: Row; log?: WorkLogSnapshot; mode?: string; session?: string; manual: boolean; source?: { kind: string; repo?: string; dir?: string; target?: string }; details: Array<{ k: string; v: string }>; local?: unknown };
const list = async (refresh = false) => (await svc.call('jira.list', { refresh })) as { busy: boolean; issues: Row[] };
const view = (key: string) => svc.call('jira.issue', { key }) as Promise<IssueView>;
const idle = () => until(async () => !(await list()).busy, 180_000, 'the Jira work');
/** an issue worked on with the person runs beside the rest: its own end */
const settled = (key: string) => until(async () => ((await view(key)).row.state !== 'running' ? true : undefined), 180_000, `the end of ${key}`);
const session = (id: string) => svc.call('sessions.get', { id }) as Promise<SessionData & { running: boolean }>;
const lines = (log?: WorkLogSnapshot) => (log?.stages ?? []).flatMap((s) => s.lines.map((l) => `${l.what} ${l.logs.join(' ')}`));

before(async () => {
  bare = remote();
  mock = await startMockServer(DEFAULT_MOCK_MODELS.map((m) => ({ ...m, handler: (r: MockRequest) => {
    if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
    const at = r.messages.map((x) => x.role).lastIndexOf('user');
    const user = String(r.messages[at]?.content ?? '');
    const step = r.messages.slice(at + 1).filter((x) => x.role === 'tool').length;
    if (step === 0 && !r.messages.slice(at + 1).length) prompts.push(user);
    return script(user, step, String([...r.messages].reverse().find((x) => x.role === 'tool')?.content ?? '')) ?? { content: 'Done.' };
  } })));
  fake = await fakeServers(bare);
  svc = new DesktopService({ heartbeatMs: 20, quietMs: 30, upstreamEveryMs: 0 });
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

describe('Jira: Run\'s window – where the work is done and how', () => {
  it('the window is filled: the open projects with their branch and remote, the repositories of the server, their branches (the default first)', async () => {
    fake.issues.push(issue('ABC-10', 'Look around', 'Nothing in it names a repository'));
    const local = localProject(bare);
    await svc.call('projects.add', { path: local });
    const l = await list(true);
    const row = l.issues.find((i) => i.key === 'ABC-10')!;
    assert.deepEqual([row.state, row.detail], ['assigned', 'assigned to you – Run hands it to Kurultay and asks where the work is done']);
    const place = (await svc.call('jira.place', { key: 'ABC-10' })) as { choice?: unknown; fromIssue?: unknown; projects: Array<{ path: string; git: boolean; branch?: string; remote?: string }>; server: { kind: string; name: string; ready: boolean } };
    assert.equal(place.choice, undefined);
    assert.equal(place.fromIssue, undefined, 'the description names no repository');
    assert.deepEqual(place.server, { kind: 'gitlab', name: 'GitLab', ready: true });
    const p = place.projects.find((x) => x.path === local)!;
    assert.deepEqual([p.git, p.branch, p.remote], [true, 'dev', repoUrl()]);
    const repos = (await svc.call('jira.repos', { search: '' })) as { repos: Array<{ path: string; url: string; defaultBranch?: string }> };
    assert.deepEqual(repos.repos.map((r) => [r.path, r.defaultBranch]), [['team/app', 'main'], ['team/other', 'master']]);
    assert.deepEqual(((await svc.call('jira.repos', { search: 'oth' })) as { repos: Array<{ path: string }> }).repos.map((r) => r.path), ['team/other'], 'looked for by a word');
    const br = (await svc.call('jira.branches', { repo: repoUrl() })) as { branches: string[]; default?: string };
    assert.deepEqual(br, { branches: ['main', 'dev'], default: 'main' });
    await assert.rejects(() => svc.call('jira.branches', { repo: join(home, 'no-such.git') }), /the branches of .* could not be read/);
    // what the window may not send
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-10', mode: 'manual' }), /choose where the work is done/);
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-10', source: { kind: 'git', repo: repoUrl() } }), /choose the branch/);
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-10', source: { kind: 'local', dir: tmpProject({ 'a.txt': 'x' }) } }), /is not a git repository/);
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-10', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'sometimes' }), /no such mode/);
    assert.equal((await list()).busy, false, 'nothing started');
  });
});

describe('Jira: Auto – by itself to the merge request', () => {
  it('Git: the chosen repository and branch; the first note is in the task the agent starts with; the merge request goes to that branch', async () => {
    fake.issues.push(issue('ABC-11', 'Add a greeting', 'Write a greeting function.'));
    prompts.length = 0;
    script = (user, step) => (/Nobody is watching this work/.test(user) && step === 0 ? { content: '', toolCall: { name: 'write_file', args: { path: 'src/greet.js', content: 'export const greet = (n) => `Merhaba ${n}`;\n' } } } : undefined);
    await svc.call('jira.run', { key: 'ABC-11', source: { kind: 'git', repo: repoUrl(), target: 'dev' }, mode: 'auto', note: 'Greet in Turkish: Merhaba' });
    await idle();
    // the task: the issue, then the note – one message, at the start
    const first = prompts.find((p) => /Nobody is watching this work/.test(p))!;
    assert.ok(first, prompts.join('\n---\n'));
    assert.ok(first.indexOf('ABC-11: Add a greeting') < first.indexOf('Note added by the user in Kurultay'), 'the issue, then the note');
    assert.match(first, /Note added by the user in Kurultay[^\n]*\nGreet in Turkish: Merhaba/);
    const v = await view('ABC-11');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.deepEqual([v.mode, v.source?.kind, v.source?.target], ['auto', 'git', 'dev']);
    const mr = fake.mrs.at(-1)!;
    assert.equal(mr.target_branch, 'dev', 'to the branch chosen in the window');
    assert.match(mr.source_branch, /^kurultay\/ABC-11/);
    assert.equal(git(bare, 'show', `${mr.source_branch}:src/greet.js`), 'export const greet = (n) => `Merhaba ${n}`;');
    assert.equal(git(bare, 'show', `${mr.source_branch}:DEV.md`), 'dev', 'the branch starts from dev');
    // the note was worked on
    const goals = (await svc.call('goals.list', { key: 'ABC-11' })) as { goals: Array<{ text: string; state: string }> };
    assert.deepEqual(goals.goals.map((g) => [g.text, g.state]), [['Greet in Turkish: Merhaba', 'done']]);
    assert.ok(v.details.some((d) => d.k === 'Mode' && /^Auto/.test(d.v)));
    // the place is kept: the next Run (or the queue) goes on with it
    const place = (await svc.call('jira.place', { key: 'ABC-11' })) as { choice?: { source: { repo: string; target: string }; mode: string } };
    assert.deepEqual([place.choice?.source.repo, place.choice?.source.target, place.choice?.mode], [repoUrl(), 'dev', 'auto']);
    // another issue of the same Jira project: the window starts from it
    const sib = (await svc.call('jira.place', { key: 'ABC-10' })) as { sibling?: { source: { repo: string } } };
    assert.equal(sib.sibling?.source.repo, repoUrl());
  });

  it('a note added while the agent works reaches it at once: its turn is stopped, it goes on in the same conversation with the note', async () => {
    fake.issues.push(issue('ABC-12', 'Add a farewell', 'Write a farewell function.'));
    prompts.length = 0;
    let started = false;
    script = (user, step) => {
      if (/Nobody is watching this work/.test(user)) {
        if (step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/bye.js', content: 'export const bye = () => "bye";\n' } } };
        // a long step: the note comes while it runs
        if (step === 1) {
          started = true;
          return { content: '', toolCall: { name: 'run_command', args: { command: 'node -e "setTimeout(() => {}, 20000)"' } } };
        }
        return { content: 'Done.' };
      }
      if (/added this while you work/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/bye.js', content: 'export const bye = () => "Hoşça kal";\n' } } };
      return undefined;
    };
    const t0 = Date.now();
    await svc.call('jira.run', { key: 'ABC-12', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'auto' });
    await until(() => started, 60_000, 'the long step');
    await new Promise((r) => setTimeout(r, 300));
    await svc.call('goals.add', { key: 'ABC-12', text: 'Say goodbye in Turkish: Hoşça kal' });
    await idle();
    assert.ok(Date.now() - t0 < 19_000, 'the long step did not run to its end: the note stopped it');
    // the second turn of the same conversation: the note, as the next message
    const note = prompts.find((p) => /added this while you work/.test(p));
    assert.ok(note, prompts.join('\n---\n'));
    assert.match(note!, /^\[Kurultay\] The person who handed this issue over added this while you work – take it into account from now on and go on with the task/);
    assert.match(note!, /Say goodbye in Turkish: Hoşça kal/);
    assert.equal(prompts.filter((p) => /Nobody is watching this work/.test(p)).length, 1, 'not started over: one task, then the note');
    const v = await view('ABC-12');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.ok(lines(v.log).some((l) => /new note while working – Say goodbye in Turkish/.test(l)));
    assert.ok(lines(v.log).some((l) => /handed to the agent now – it goes on with it in the same conversation/.test(l)));
    const mr = fake.mrs.at(-1)!;
    assert.equal(git(bare, 'show', `${mr.source_branch}:src/bye.js`), 'export const bye = () => "Hoşça kal";', 'the note was done');
    const goals = (await svc.call('goals.list', { key: 'ABC-12' })) as { goals: Array<{ state: string }> };
    assert.deepEqual(goals.goals.map((g) => g.state), ['done']);
  });

  it('Local: a work tree of the person\'s repository – their folder, its branch and their own changes stay as they are; the branch from the one it is on, pushed to its origin, the merge request to it; Clean takes the work tree away', async () => {
    fake.issues.push(issue('ABC-13', 'Add a counter', 'Write a counter.'));
    const local = localProject(bare);
    await svc.call('projects.add', { path: local });
    script = (user, step) => (/Nobody is watching this work/.test(user) && step === 0 ? { content: '', toolCall: { name: 'write_file', args: { path: 'src/count.js', content: 'export let n = 0;\n' } } } : undefined);
    await svc.call('jira.run', { key: 'ABC-13', source: { kind: 'local', dir: local }, mode: 'auto' });
    await idle();
    const v = await view('ABC-13');
    assert.equal(v.row.state, 'mr', `${v.row.detail}\n${lines(v.log).join('\n')}`);
    // the person's folder: on its branch, with what they did not commit, nothing of the work in it
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
    assert.equal(readFileSync(join(local, 'DEV.md'), 'utf8'), 'dev – my own unfinished words\n');
    assert.equal(readFileSync(join(local, 'mine.txt'), 'utf8'), 'my scratch\n');
    assert.deepEqual(git(local, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? mine.txt', 'M DEV.md']);
    assert.ok(!existsSync(join(local, 'src', 'count.js')));
    // the work tree of its repository: the issue's branch from dev, one commit with the agent's file only
    const tree = (v.local as { tree: string }).tree;
    assert.ok(tree && existsSync(join(tree, 'src', 'count.js')), JSON.stringify(v.local));
    const branch = git(tree, 'rev-parse', '--abbrev-ref', 'HEAD');
    assert.match(branch, /^kurultay\/ABC-13/);
    assert.equal(git(tree, 'rev-parse', `${branch}~1`), git(bare, 'rev-parse', 'dev'));
    assert.deepEqual(git(tree, 'show', '--name-only', '--format=', 'HEAD').split('\n'), ['src/count.js']);
    assert.equal(git(local, 'rev-parse', branch), git(tree, 'rev-parse', 'HEAD'), 'the branch is in the person\'s repository');
    assert.ok(git(local, 'worktree', 'list').includes(tree.replace(/\\/g, '/')) || git(local, 'worktree', 'list').includes(tree));
    // pushed to its origin; the merge request to dev
    assert.equal(git(bare, 'rev-parse', branch), git(tree, 'rev-parse', 'HEAD'));
    const mr = fake.mrs.at(-1)!;
    assert.deepEqual([mr.source_branch, mr.target_branch], [branch, 'dev']);
    assert.ok(!existsSync(join(home, 'jira-work', 'app.git.issues', 'ABC-13')), 'no clone of Kurultay\'s');
    assert.ok(v.details.some((d) => d.k === 'Project' && /\(your repository – a work tree of its own\)$/.test(d.v)));
    // Clean: the work tree goes, the branch and the person's folder stay
    const c = (await svc.call('jira.clean', { key: 'ABC-13' })) as { removed: string[] };
    assert.deepEqual(c.removed, [tree]);
    assert.ok(!existsSync(tree));
    assert.ok(!git(local, 'worktree', 'list').includes('ABC-13'));
    assert.equal(git(local, 'rev-parse', '--verify', branch).length, 40);
    assert.equal(readFileSync(join(local, 'DEV.md'), 'utf8'), 'dev – my own unfinished words\n');
  });
});

describe('Jira: Manual – a conversation with the person', () => {
  it('Git: the issue and its note open the conversation; the agent asks the person (nothing answers for them); they write more; Create merge request hands it on', async () => {
    fake.issues.push(issue('ABC-14', 'Add a title case helper', 'Write titleCase(s).'));
    prompts.length = 0;
    script = (user, step, last) => {
      if (/ABC-14: Add a title case helper/.test(user)) {
        if (step === 0) return { content: '', toolCall: { name: 'ask_user', args: { question: 'Should titleCase keep the small words lower case?' } } };
        if (step === 1) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/title.js', content: `// answer: ${last.slice(0, 40)}\nexport const titleCase = (s) => s;\n` } } };
        return { content: 'titleCase is written.' };
      }
      if (/^Also add a line about it to README\.md/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'README.md', content: '# app\n\ntitleCase(s) makes a title.\n' } } };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-14', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual', note: 'Keep it short' });
    const sid = await until(async () => (await view('ABC-14')).session, 60_000, 'the conversation');
    let v = await view('ABC-14');
    assert.deepEqual([v.mode, v.row.state, v.manual], ['manual', 'running', true]);
    assert.ok(v.row.detail.length > 0);
    // the first message: the issue, then the note – not the unattended words
    const s0 = await until(async () => {
      const x = await session(sid);
      return x.ask ? x : undefined;
    }, 60_000, 'the agent\'s question').catch(async (e) => {
      throw new Error(`${(e as Error).message}: ${JSON.stringify(await session(sid)).slice(0, 3000)}`);
    });
    assert.match(s0.turns[0].text, /^ABC-14: Add a title case helper/);
    assert.match(s0.turns[0].text, /Note added by the user in Kurultay[^\n]*\nKeep it short/);
    assert.ok(!/Nobody is watching/.test(prompts.join('\n')), 'a person is watching');
    assert.equal(s0.ask!.questions[0].question.includes('Should titleCase keep the small words lower case?'), true);
    assert.equal(s0.jira?.key, 'ABC-14');
    // nobody answers for the person: it still waits
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok((await session(sid)).ask, 'still asked');
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-14' }), /the agent is working – wait for it to finish/);
    await svc.call('sessions.reply', { id: sid, answers: ['Allow'] });
    await until(async () => !(await session(sid)).running, 60_000, 'the first turn');
    // the person writes more – a message of the conversation
    await svc.call('sessions.send', { id: sid, text: 'Also add a line about it to README.md' });
    await until(async () => {
      const x = await session(sid);
      return !x.running && x.turns.length === 2 ? x : undefined;
    }, 60_000, 'the second turn');
    const tree = (await session(sid)).project;
    assert.match(readFileSync(join(tree, 'README.md'), 'utf8'), /titleCase\(s\) makes a title/);
    assert.equal(fake.mrs.filter((m) => /ABC-14/.test(m.source_branch)).length, 0, 'nothing goes to the server before Create merge request');
    await svc.call('jira.finish', { key: 'ABC-14' });
    await settled('ABC-14');
    v = await view('ABC-14');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const mr = fake.mrs.find((m) => /ABC-14/.test(m.source_branch))!;
    assert.equal(mr.target_branch, 'main');
    assert.deepEqual(git(bare, 'show', '--name-only', '--format=', mr.source_branch).split('\n').sort(), ['README.md', 'src/title.js']);
    assert.ok(fake.comments.some((c) => c.key === 'ABC-14' && /opened a merge request/.test(c.body)));
    // the conversation stays with the issue
    assert.equal((await view('ABC-14')).session, sid);
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-14' }), /is not being worked on with you now/);
  });

  it('Local Manual: the person goes on with another job in their folder meanwhile – none of it goes into the issue; the watch and Run all waiting leave it alone; Stop keeps it, and Run goes on in the same conversation', async () => {
    fake.issues.push(issue('ABC-15', 'Add a slug helper', 'Write slug(s).'));
    const local = localProject(bare);
    await svc.call('projects.add', { path: local });
    script = (user, step) => {
      if (/ABC-15: Add a slug helper/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/slug.js', content: 'export const slug = (s) => s.toLowerCase();\n' } } };
      if (/^Use dashes/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/slug.js', content: 'export const slug = (s) => s.toLowerCase().replace(/ /g, "-");\n' } } };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-15', source: { kind: 'local', dir: local }, mode: 'manual' });
    const sid = await until(async () => (await view('ABC-15')).session, 60_000, 'the conversation');
    await until(async () => {
      const x = await session(sid);
      return !x.running && x.turns.length === 1 ? x : undefined;
    }, 60_000, 'the first turn');
    const tree = (await session(sid)).project;
    assert.notEqual(tree, local, 'a work tree of the repository, not the person\'s folder');
    assert.match(git(tree, 'rev-parse', '--abbrev-ref', 'HEAD'), /^kurultay\/ABC-15/);
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
    // meanwhile the person does another job in their folder: a file, a commit on their branch – none of it goes into this issue
    writeFileSync(join(local, 'other-job.txt'), 'another job\n');
    git(local, 'add', 'other-job.txt');
    git(local, 'commit', '-qm', 'another job');
    writeFileSync(join(local, 'half-done.txt'), 'not committed\n');
    // stopped: it waits for its own Run (not the watch, not Run all waiting)
    assert.deepEqual(await svc.call('jira.stop', { key: 'ABC-14' }), { ok: false }, 'not running');
    await svc.call('jira.stop', { key: 'ABC-15' });
    await settled('ABC-15');
    assert.equal((await view('ABC-15')).row.state, 'paused');
    await svc.call('jira.run');
    // a manual issue would wait in its conversation: the pass ends at once without it
    await until(async () => !(await list()).busy, 10_000, 'Run all waiting to pass it by');
    assert.equal((await view('ABC-15')).manual, false);
    assert.equal((await view('ABC-15')).session, sid);
    assert.equal((await session(sid)).turns.length, 1, 'Run all waiting did not take it');
    // Run again (the window keeps the place): the same conversation
    await svc.call('jira.run', { key: 'ABC-15', source: { kind: 'local', dir: local }, mode: 'manual' });
    await until(async () => (await view('ABC-15')).manual, 60_000, 'manual again');
    assert.equal((await view('ABC-15')).session, sid, 'the same conversation');
    await svc.call('sessions.send', { id: sid, text: 'Use dashes for spaces' });
    await until(async () => {
      const x = await session(sid);
      return !x.running && x.turns.length === 2 ? x : undefined;
    }, 60_000, 'the second turn');
    await svc.call('jira.finish', { key: 'ABC-15' });
    await settled('ABC-15');
    const v = await view('ABC-15');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const branch = git(tree, 'rev-parse', '--abbrev-ref', 'HEAD');
    assert.deepEqual(git(tree, 'show', '--name-only', '--format=', 'HEAD').split('\n'), ['src/slug.js'], 'only the issue\'s work');
    assert.match(git(tree, 'show', 'HEAD:src/slug.js'), /replace\(\/ \/g, "-"\)/);
    assert.equal(git(bare, 'rev-parse', `${branch}~1`), git(bare, 'rev-parse', 'dev'), 'from dev as it was – the person\'s commit is not in it');
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev');
    assert.deepEqual(git(local, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? half-done.txt', '?? mine.txt', 'M DEV.md'], 'the person\'s own work stays theirs');
    const mr = fake.mrs.find((m) => m.source_branch === branch)!;
    assert.equal(mr.target_branch, 'dev');
  });
});

describe('Jira: several at once – Manual ones side by side, the queue one after another', () => {
  it('three Manual issues at once in the same repository (two from the server, one from the person\'s folder): each its own work tree and branch, they know of each other; the queue goes on by itself, one after another; every merge request has its own work only', async () => {
    for (const [k, t] of [['ABC-16', 'Add a min helper'], ['ABC-17', 'Add a max helper'], ['ABC-18', 'Add a sum helper'], ['ABC-19', 'Add a first queued file'], ['ABC-20', 'Add a second queued file']]) fake.issues.push(issue(k, t, `${t}.`));
    const local = localProject(bare);
    await svc.call('projects.add', { path: local });
    const file = (k: string) => `src/${k.toLowerCase()}.js`;
    script = (user, step) => {
      const k = /(ABC-1[6-9]|ABC-20)/.exec(user)?.[1];
      if (k && step === 0 && !/^Also /m.test(user)) return { content: '', toolCall: { name: 'write_file', args: { path: file(k), content: `export const name = '${k}';\n` } } };
      const also = /^Also for (ABC-\d+)$/m.exec(user)?.[1];
      if (also && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: file(also).replace('.js', '.test.js'), content: `// ${also}\n` } } };
      return undefined;
    };
    // three conversations at once
    await svc.call('jira.run', { key: 'ABC-16', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual' });
    await svc.call('jira.run', { key: 'ABC-18', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual' });
    await svc.call('jira.run', { key: 'ABC-17', source: { kind: 'local', dir: local }, mode: 'manual' });
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-16', source: { kind: 'git', repo: repoUrl(), target: 'main' }, mode: 'manual' }), /is being worked on with you/);
    await assert.rejects(() => svc.call('jira.queue.add', { key: 'ABC-16' }), /worked on with you \(Manual\) – Run it; the queue does issues by themselves/);
    const keys = ['ABC-16', 'ABC-17', 'ABC-18'];
    const sids = await until(async () => {
      const vs = await Promise.all(keys.map((k) => view(k)));
      return vs.every((v) => v.manual && v.session) ? vs.map((v) => v.session!) : undefined;
    }, 60_000, 'three conversations');
    assert.equal(new Set(sids).size, 3);
    for (const v of await Promise.all(keys.map((k) => view(k)))) assert.equal(v.row.state, 'running');
    // each in a work tree of its own, on a branch of its own
    const trees = await Promise.all(sids.map(async (id) => (await session(id)).project));
    assert.equal(new Set(trees).size, 3);
    assert.ok(!trees.includes(local));
    const branches = trees.map((t) => git(t, 'rev-parse', '--abbrev-ref', 'HEAD'));
    keys.forEach((k, i) => assert.match(branches[i], new RegExp(`^kurultay/${k}`)));
    // they know of each other: the second one in the repository says so
    const logs = (await Promise.all(keys.map((k) => view(k)))).map((v) => lines(v.log).join('\n'));
    assert.ok(logs.some((l) => /(ABC-16|ABC-18) is worked on in this repository now too – this issue has a work tree and a branch of its own/.test(l)), logs.join('\n---\n'));
    // meanwhile the queue does two issues by itself, one after another
    const seen: string[] = [];
    let watching = true;
    const watch = (async () => {
      while (watching) {
        const q = (await svc.call('jira.queue')) as { running?: string };
        if (q.running && seen.at(-1) !== q.running) seen.push(q.running);
        const busy = (await list()).issues.filter((i) => ['ABC-19', 'ABC-20'].includes(i.key) && i.state === 'running').length;
        assert.ok(busy <= 1, 'never two of the queue at once');
        await new Promise((r) => setTimeout(r, 20));
      }
    })();
    for (const k of ['ABC-19', 'ABC-20']) await svc.call('jira.queue.add', { key: k, source: { kind: 'git', repo: repoUrl(), target: 'main' } });
    // the queue takes the place the issue names or was given: these two are given one in Run's window's way (auto)
    const q = await until(async () => {
      const x = (await svc.call('jira.queue')) as { items: unknown[]; history: Array<{ key: string; status: string }> };
      return !x.items.length && x.history.filter((h) => /ABC-19|ABC-20/.test(h.key)).length === 2 ? x : undefined;
    }, 120_000, 'the queue');
    watching = false;
    await watch;
    assert.deepEqual(seen, ['ABC-19', 'ABC-20'], 'one after another, in order');
    assert.deepEqual(q.history.slice(0, 2).map((h) => [h.key, h.status]), [['ABC-20', 'merge-request'], ['ABC-19', 'merge-request']]);
    // the conversations were not disturbed: all three still open; a message to each, at once
    for (const k of keys) assert.equal((await view(k)).manual, true);
    await until(async () => (await Promise.all(sids.map((id) => session(id)))).every((x) => !x.running), 60_000, 'the first turns');
    await Promise.all(keys.map((k, i) => svc.call('sessions.send', { id: sids[i], text: `Also for ${k}` })));
    await until(async () => (await Promise.all(sids.map((id) => session(id)))).every((x) => !x.running && x.turns.length === 2), 60_000, 'the second turns');
    // Create merge request on all three at once: the pushes take turns, each merge request has its own work only
    await Promise.all(keys.map((k) => svc.call('jira.finish', { key: k })));
    await until(async () => (await Promise.all(keys.map((k) => view(k)))).every((v) => v.row.state === 'mr'), 120_000, 'three merge requests');
    for (const [i, k] of keys.entries()) {
      const mr = fake.mrs.find((m) => m.source_branch === branches[i])!;
      assert.ok(mr, `${k}: ${JSON.stringify(fake.mrs.map((m) => m.source_branch))}`);
      assert.equal(mr.target_branch, k === 'ABC-17' ? 'dev' : 'main');
      assert.deepEqual(git(bare, 'diff', '--name-only', `${k === 'ABC-17' ? 'dev' : 'main'}...${branches[i]}`).split('\n').sort(), [file(k), file(k).replace('.js', '.test.js')].sort(), `${k}: its own files only`);
      assert.equal(git(bare, 'rev-list', '--count', `${k === 'ABC-17' ? 'dev' : 'main'}..${branches[i]}`), '1');
    }
    assert.equal(git(local, 'rev-parse', '--abbrev-ref', 'HEAD'), 'dev', 'the person\'s folder stays on its branch');
  });
});
