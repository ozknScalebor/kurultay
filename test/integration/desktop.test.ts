import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { DesktopService, type SessionData } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import { DEFAULT_MOCK_MODELS, startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { CLAMP_PROJECT, tmpProject, stateOf } from '../helpers.js';

/**
 * The desktop app's service end to end: settings and their tests, a project session against the
 * mock models (apply, discard, question, stop), and a Jira issue done for real – cloned from a
 * local "GitLab" repository, worked on by the mock models, built and tested, pushed, merge request.
 */

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const home = tmpProject({}, { prefix: 'k-desktop-home-' });
process.env.KURULTAY_HOME = home;

const PROJECT = { ...CLAMP_PROJECT, 'kurultay.config.json': JSON.stringify({ verify: { test: 'node test.js' } }) };
const TODO = CLAMP_PROJECT['src/mathutil.js'];

async function until<T>(fn: () => T | Promise<T>, ms = 60_000, what = 'condition'): Promise<NonNullable<T>> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function fakeServers() {
  const comments: string[] = [];
  const mrs: unknown[] = [];
  const issue = { key: 'ABC-7', fields: { summary: 'Implement clamp', description: 'Implement clamp(value, min, max) in src/mathutil.js @kurultay', status: { name: 'To Do' }, updated: '2026-11-29', project: { key: 'ABC' }, comment: { comments: [] as Array<{ id: string; body: string }> } } };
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
    if (url.startsWith('/rest/api/2/search')) return json(200, { issues: [issue] });
    if (url === '/rest/api/2/serverInfo') return json(200, { version: '8.20.4', deploymentType: 'Server' });
    if (url === '/rest/api/2/myself') return json(200, { name: 'oz', displayName: 'Ozkan E' });
    if (url.startsWith('/rest/api/2/mypermissions')) return json(200, { permissions: { ADD_COMMENTS: { havePermission: true } } });
    if (url.startsWith('/rest/api/2/issue/ABC-7/comment')) {
      comments.push(String(b.body));
      return json(201, { id: String(100 + comments.length) });
    }
    if (url.startsWith('/rest/api/2/issue/ABC-7')) return json(200, issue);
    if (url === '/api/v4/version') return json(200, { version: '19.2.7-ee' });
    if (url === '/api/v4/personal_access_tokens/self') return json(200, { scopes: ['api'], expires_at: null });
    // the list of the open merge requests (the connection test asks for it); a POST opens one
    if (url.startsWith('/api/v4/merge_requests?')) return json(200, []);
    if (url.includes('/merge_requests')) {
      mrs.push(b);
      return json(201, { web_url: 'https://gitlab.local/team/app/-/merge_requests/7', iid: 7 });
    }
    if (url.includes('/repository/branches/')) return json(200, { name: 'main' });
    if (url.includes('/repository/files/')) return json(404, {});
    if (url.startsWith('/api/v4/projects/')) return json(200, { default_branch: 'main', permissions: { project_access: { access_level: 40 } } });
    return json(404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, comments, mrs, issue, close: () => server.close() };
}

/** The "GitLab" repository: a bare one with the clamp project on main. */
function remote(): string {
  const base = tmpProject({});
  const bare = join(base, 'app.git');
  mkdirSync(bare);
  git(bare, 'init', '-q', '--bare', '-b', 'main');
  const seed = tmpProject(PROJECT);
  git(seed, 'init', '-q', '-b', 'main');
  git(seed, 'add', '.');
  git(seed, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  git(seed, 'push', '-q', bare, 'main');
  return bare;
}

let mock: MockServerHandle;
let slow: MockServerHandle;
let fake: Awaited<ReturnType<typeof fakeServers>>;
let svc: DesktopService;
const changes: Array<{ topic: string; id: string }> = [];
const notes: Array<{ title: string; body?: string }> = [];
const project = tmpProject(PROJECT, { git: true, prefix: 'k-desktop-proj-' });

const session = (id: string) => svc.call('sessions.get', { id }) as Promise<SessionData & { running: boolean; turns: Array<SessionData['turns'][number] & { log: WorkLogSnapshot }> }>;
const ended = (id: string, what: string) =>
  until(async () => {
    const x = await session(id);
    return !x.running ? x : undefined;
  }, 120_000, `the end of ${what}`);
// a session's log is one list of steps: every part of the work is in it
const stage = (log: WorkLogSnapshot, id: string) => log.stages.find((s) => s.id === id) ?? log.stages[0];

before(async () => {
  mock = await startMockServer(DEFAULT_MOCK_MODELS);
  slow = await startMockServer([{ id: 'slow-coder', quality: 'good', tools: true, ctx: 65_536, latencyMs: 400 }]);
  fake = await fakeServers();
  // the branch is compared with its remote before every message here (the tests of pulling and credentials)
  svc = new DesktopService({ heartbeatMs: 20, quietMs: 30, upstreamEveryMs: 0 });
  svc.on('change', (c: { topic: string; id: string }) => changes.push(c));
  svc.on('notify', (n: { title: string }) => notes.push(n));
});

after(async () => {
  await svc?.dispose();
  await mock?.close();
  await slow?.close();
  fake?.close();
});

describe('desktop service', () => {
  it('starts without settings and says what is missing', async () => {
    const info = (await svc.call('app.info')) as { configured: boolean; version: string; theme: string };
    assert.equal(info.configured, false);
    assert.match(info.version, /^\d+\.\d+\.\d+/);
    assert.deepEqual(((await svc.call('status.get')) as { models: unknown[] }).models, []);
    const jira = (await svc.call('jira.list')) as { configured: boolean; error?: string };
    assert.equal(jira.configured, false);
    assert.match(jira.error ?? '', /No settings yet/);
    const t = (await svc.call('test.jira')) as { rows: Array<{ st: string; detail: string }> };
    assert.equal(t.rows[0].st, 'fail');
    const m = (await svc.call('test.models', { kind: 'quick' })) as { error?: string };
    assert.match(m.error ?? '', /No settings yet/);
    const view = (await svc.call('settings.get')) as { configured: boolean; profile: unknown[] };
    assert.deepEqual([view.configured, view.profile], [false, []]);
    await assert.rejects(() => svc.call('nope'), /unknown request: nope/);
    await assert.rejects(() => svc.call('projects.add', { path: join(home, 'missing') }), /not a folder/);
    await assert.rejects(() => svc.call('sessions.start', { project, text: '  ' }), /write what to do/);
    await assert.rejects(() => svc.call('sessions.start', { project: '', text: 'x' }), /open a project folder/);
    await assert.rejects(() => svc.call('jira.run'), /No settings yet/);
    await assert.rejects(() => svc.call('jira.issue', { key: 'ABC-7' }), /No settings yet/);
  });

  it('saves the settings, tests the models, Jira and GitLab', async () => {
    const bare = remote();
    // the issue names its repository and target branch (Settings › GitLab is only for the test)
    fake.issue.fields.description = `Implement clamp(value, min, max) in src/mathutil.js @kurultay{repo:${pathToFileURL(bare).href},target_branch:main}`;
    const saved = (await svc.call('settings.save', {
      access: { baseUrl: mock.url, apiKey: '', models: ['mock-coder-strong'], helper: { baseUrl: '', models: [] }, jira: { url: fake.url, token: 'pat', username: '', mention: '' }, gitlab: { repo: pathToFileURL(bare).href, token: 'gl', targetBranch: '' } },
      general: { jiraReadSeconds: 1 },
      theme: 'light',
    })) as { problems: string[]; view: { configPath: string } };
    assert.deepEqual(saved.problems, []);
    // what the screen does not show stays: the GitLab API address, the Jira work folder
    const raw = JSON.parse(readFileSync(saved.view.configPath, 'utf8'));
    raw.gitlab.url = fake.url;
    raw.gitlab.workDir = join(home, 'jira-work');
    writeFileSync(saved.view.configPath, JSON.stringify(raw));
    assert.equal(((await svc.call('app.info')) as { configured: boolean; theme: string }).configured, true);
    assert.equal(((await svc.call('app.info')) as { theme: string }).theme, 'light');
    // the size of the work area's text (Settings › Editor): one of the offered sizes, else the default
    assert.equal(((await svc.call('app.info')) as { textSize: number }).textSize, 100);
    await svc.call('settings.save', { textSize: 125 });
    assert.equal(((await svc.call('app.info')) as { textSize: number }).textSize, 125);
    await svc.call('settings.save', { textSize: 133 });
    assert.equal(((await svc.call('settings.get')) as { textSize: number }).textSize, 100);

    const steps: string[] = [];
    const onTest = (c: { topic: string; id: string }) => c.topic === 'test' && steps.push(c.id);
    svc.on('change', onTest);
    const quick = (await svc.call('test.models', { kind: 'quick' })) as { rows: Array<{ name: string; reachable: boolean; role: string; nativeTools: boolean }>; error?: string };
    assert.equal(quick.error, undefined);
    svc.off('change', onTest);
    assert.deepEqual(quick.rows.map((r) => [r.name, r.reachable, r.role, r.nativeTools]), [['mock-coder-strong', true, 'primary', true]]);
    assert.ok(steps.length >= 2, 'the steps of the test are told as they go');
    const status = (await svc.call('status.get')) as { models: Array<{ name: string; ok: boolean; tps: number }> };
    assert.equal(status.models[0].ok, true);
    assert.ok(status.models[0].tps > 0);

    const jira = (await svc.call('test.jira')) as { rows: Array<{ st: string; label: string }>; version: string };
    assert.equal(jira.version, 'Jira 8.20');
    assert.deepEqual(jira.rows.map((r) => r.st), ['ok', 'ok', 'ok', 'ok', 'warn']);
    const gl = (await svc.call('test.gitlab')) as { rows: Array<{ st: string; label: string; detail: string }> };
    assert.deepEqual(gl.rows.map((r) => [r.label, r.st]), [['GitLab answers', 'ok'], ['Token', 'ok'], ['Repository access', 'ok'], ['git over HTTPS', 'ok'], ['Target branch', 'ok'], ['Submodules', 'ok'], ['Merge requests', 'ok']]);
    const st = (await svc.call('status.get')) as { jira: string; gitlab: string; jiraOk: boolean };
    assert.deepEqual([st.jira, st.gitlab, st.jiraOk], ['Jira 8.20', 'GitLab 19.2', true]);
    const view = (await svc.call('settings.get')) as { checks: { jira: unknown; gitlab: unknown; models: unknown }; access: { models: string[] } };
    assert.ok(view.checks.jira && view.checks.gitlab && view.checks.models, 'the last results are kept for the screen');
    assert.deepEqual(view.access.models, ['mock-coder-strong']);
    // a second press while a test runs waits for the same test (the one of the start-up, say)
    const [first, second] = (await Promise.all([svc.call('test.models', { kind: 'quick' }), svc.call('test.status'), svc.call('test.models', { kind: 'quick' })])) as Array<{ at: string; running?: boolean; kind?: string }>;
    assert.equal(first.at, second.at === undefined ? first.at : second.at);
    assert.deepEqual(await svc.call('test.status'), { running: false, kind: undefined, step: undefined });
    assert.deepEqual(await svc.call('test.stop'), { ok: true });
    // a quick test that takes too long is stopped with the reason
    const slow = (await new DesktopService({ quickLimitMs: 1 }).call('test.models', { kind: 'quick' })) as { error?: string };
    assert.match(slow.error ?? '', /the quick test took more than .* and was stopped/);
  });

  it('does a task in a project – in the folder itself –, discards it on request, answers questions', async () => {
    await svc.call('projects.add', { path: project });
    const projects = (await svc.call('projects.list')) as Array<{ path: string; sessions: unknown[] }>;
    assert.equal(projects[0].path, project);
    const { id } = (await svc.call('sessions.start', { project, text: 'Implement clamp in src/mathutil.js', mode: 'task' })) as { id: string };
    // nothing waits to be applied: the work ends with the change in the folder
    const done = await until(async () => {
      const s = await session(id);
      assert.notEqual(s.status, 'waiting', 'the work waits for nobody');
      return !s.running ? s : undefined;
    }, 90_000, 'the end of the run');
    assert.equal(done.status, 'done');
    assert.match(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), /Math\.min/);
    assert.ok(notes.some((n) => /the work is done/.test(n.title) && /1 file changed in your folder/.test(n.body ?? '')));
    const diff = (await svc.call('sessions.diff', { id })) as { diff: string };
    assert.match(diff.diff, /\+\s+return Math\.min\(Math\.max\(value, min\), max\);/);
    const t = done.turns[0];
    assert.deepEqual(t.result?.files, [{ path: 'src/mathutil.js', added: 1, removed: 1 }]);
    assert.equal(t.result?.applied, true);
    assert.equal(t.result?.discarded, undefined);
    // no copy of the project was made for the commands
    assert.ok(!existsSync(join(stateOf(project), 'sandboxes')), 'no sandbox copies');
    // the agent ran the test command after its change itself: it is not run a second time
    assert.equal(t.result?.verify, 'passed (run by the agent)');
    assert.ok((t.result?.tokens ?? 0) > 0);
    const log = t.log;
    // one list of steps, as they came – no stages set out before
    assert.deepEqual(log.stages.map((s) => [s.name, s.st]), [['', 'done']]);
    const steps = log.stages[0].lines;
    const at = (re: RegExp, k?: string) => steps.findIndex((l) => (!k || l.k === k) && re.test(l.what));
    assert.ok(at(/^analysis: 3 files/, 'analysis') >= 0, 'the first message of the app analyses the project once');
    assert.ok(steps.some((l) => (l.k === 'edit' || l.k === 'write') && l.logs.some((g) => /Math\.min/.test(g))), 'the edit is a step, with the change under it');
    assert.ok(at(/node test\.js/, 'run') > at(/^analysis/), 'the agent ran the tests after the analysis');
    assert.ok(steps.some((l) => l.k === 'change' && /^1 file changed in your folder – Discard puts it back$/.test(l.what) && l.logs.includes('src/mathutil.js +1/-1')));
    assert.equal(log.stages[0].summary, `${steps.length} steps`);
    assert.match(((await svc.call('log.text', { log })) as { text: string }).text, /^## Work – \d+ steps/m);

    // a question in the same session: no mode is chosen – the agent reads it as a question and answers
    await svc.call('sessions.send', { id, text: 'Where is clamp defined?' });
    const answered = await until(async () => {
      const s = await session(id);
      return !s.running && s.turns.length === 2 ? s : undefined;
    }, 60_000, 'the answer');
    const a2 = answered.turns[1];
    assert.match(a2.answer ?? '', /clamp is defined in src\/mathutil\.js/);
    assert.deepEqual([a2.result?.status, a2.result?.files, a2.result?.applied], ['answered', [], false]);
    // the project is not analysed again for the next message (git says nothing changed – it was not even asked)
    assert.ok(!a2.log.stages[0].lines.some((l) => l.k === 'analysis'), a2.log.stages[0].lines.map((l) => l.what).join(' | '));
    // the conversation goes on: the second message came after the first one's steps and reply
    const chat = JSON.parse(readFileSync(join(stateOf(project), 'sessions', `chat-${id}.json`), 'utf8')) as { messages: Array<{ role: string; content: string | null; tool_calls?: Array<{ function: { name: string } }> }> };
    const users = chat.messages.filter((m) => m.role === 'user').map((m) => m.content ?? '');
    assert.match(users[0], /# TASK\nImplement clamp in src\/mathutil\.js/);
    assert.equal(users.at(-1), 'Where is clamp defined?');
    assert.equal(chat.messages.filter((m) => m.tool_calls?.some((c) => c.function.name === 'finish')).length, 2, 'both turns are in it, each with its reply');
    assert.ok(!chat.messages.some((m) => m.role === 'system'), 'the system message is made new for every turn');

    // the next task, then Discard: the folder is as it was before that task
    writeFileSync(join(project, 'src/mathutil.js'), TODO);
    const testBefore = readFileSync(join(project, 'test.js'), 'utf8');
    await svc.call('sessions.send', { id, text: 'Implement clamp again', mode: 'task' });
    await assert.rejects(() => svc.call('sessions.remove', { id }), /stop it first/);
    await assert.rejects(() => svc.call('sessions.discard', { id }), /stop it first/);
    const second = await ended(id, 'the second task');
    assert.deepEqual(second.turns[2].result?.files.map((f) => f.path), ['src/mathutil.js']);
    assert.notEqual(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), TODO, 'the change is in the folder');
    assert.deepEqual(await svc.call('sessions.discard', { id }), { ok: true, restored: ['src/mathutil.js'], kept: [] });
    const discarded = await session(id);
    assert.equal(readFileSync(join(project, 'test.js'), 'utf8'), testBefore, 'the file is as it was before the task');
    assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), TODO);
    assert.equal(discarded.turns[2].result?.applied, false);
    assert.deepEqual([discarded.turns[2].result?.discarded?.restored, discarded.turns[2].result?.discarded?.kept], [1, []]);
    assert.ok(stage(discarded.turns[2].log, 'apply').lines.some((l) => /discarded – 1 file put back as it was before this task/.test(l.what) && l.logs.includes('src/mathutil.js')));
    // the task before it is the one Discard means now – but its file is no longer as it left it
    // (it was written over by hand above): asked first, nothing is touched
    assert.deepEqual(await svc.call('sessions.discard', { id }), { ok: false, changedSince: ['src/mathutil.js'] });
    assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), TODO);
    assert.equal((await session(id)).turns[0].result?.discarded, undefined);
    // "keep my edits": the file stays, the turn is discarded
    assert.deepEqual(await svc.call('sessions.discard', { id, mode: 'keep' }), { ok: true, restored: [], kept: ['src/mathutil.js'] });
    assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), TODO);
    assert.deepEqual((await session(id)).turns[0].result?.discarded?.kept, ['src/mathutil.js']);
    await assert.rejects(() => svc.call('sessions.discard', { id }), /there are no changes to discard/);

    // a plan: asked for in words – the agent reads and writes it, nothing changes
    await svc.call('sessions.send', { id, text: 'Make a plan to fix clamp' });
    const planned = await until(async () => {
      const s = await session(id);
      return !s.running && s.turns.length === 4 ? s : undefined;
    }, 60_000, 'the plan');
    const p = planned.turns[3];
    assert.deepEqual([p.mode, p.result?.status, p.result?.files], ['task', 'answered', []]);
    assert.match(p.answer ?? '', /## Steps\n1\. In /);
    assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), TODO, 'a plan changes nothing');
    await assert.rejects(() => svc.call('sessions.implement', { id, turn: p.id }), /unknown request: sessions\.implement/);
    // "do it": the next message goes on from the plan – the same conversation, now changing the folder
    await svc.call('sessions.send', { id, text: 'Do it' });
    const done2 = await ended(id, 'the task after the plan');
    assert.deepEqual(done2.turns[4].result?.files.map((f) => f.path), ['src/mathutil.js']);
    assert.match(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), /Math\.min/);
    const chat2 = JSON.parse(readFileSync(join(stateOf(project), 'sessions', `chat-${id}.json`), 'utf8')) as { messages: Array<{ role: string; content: string | null }> };
    // (the agent's own reminders between are not messages of the user)
    const said = chat2.messages.filter((m) => m.role === 'user' && !(m.content ?? '').startsWith('[Kurultay] Write your todo list')).map((m) => m.content ?? '');
    // the plan's message came with the notes of the two discards before it; then the go-ahead
    assert.match(said.at(-2) ?? '', /^\[Kurultay\] The user DISCARDED the changes of message 3 [^\n]*\n\n\[Kurultay\] The user DISCARDED the changes of message 1 [^\n]*src\/mathutil\.js was edited by the user afterwards and kept as it is[^\n]*\n\nMake a plan to fix clamp$/);
    assert.equal(said.at(-1), 'Do it');
    await svc.call('sessions.discard', { id });
    assert.equal(readFileSync(join(project, 'src/mathutil.js'), 'utf8'), TODO);
    assert.equal(readFileSync(join(project, 'test.js'), 'utf8'), testBefore);
    // the agent hears of the discard with the next message
    assert.match((await session(id)).notes?.[0] ?? '', /^\[Kurultay\] The user DISCARDED the changes of message 5 \("Do it"\)/);
    assert.deepEqual(await svc.call('sessions.stop', { id }), { ok: false });
    const list = (await svc.call('projects.list')) as Array<{ sessions: Array<{ id: string; status: string }> }>;
    assert.equal(list[0].sessions[0].id, id);
    assert.ok(changes.some((c) => c.topic === 'session' && c.id === id));
  });

  it('a project folder just opened is analysed at once; its sessions wait for it', async () => {
    const proj = tmpProject(PROJECT, { git: true, prefix: 'k-desktop-analyse-' });
    await svc.call('projects.add', { path: proj });
    type A = { running: boolean; pct: number; phase: string; error?: string; at?: string };
    const analysis = async () => ((await svc.call('projects.list')) as Array<{ path: string; analysis?: A }>).find((p) => p.path === proj)?.analysis;
    const first = (await svc.call('projects.analyse', { path: proj })) as A;
    assert.equal(first.running, true);
    // a second press joins it
    assert.equal(((await svc.call('projects.analyse', { path: proj })) as A).running, true);
    await assert.rejects(svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' }), /is being analysed/);
    const seen: number[] = [];
    const done = await until(async () => {
      const a = await analysis();
      if (a?.running) seen.push(a.pct);
      return a && !a.running ? a : undefined;
    }, 90_000, 'the end of the analysis');
    assert.equal(done.error, undefined, done.error);
    assert.equal(done.pct, 100);
    assert.match(done.phase, /^analysed: \d+ files? summarised, \d+ modules?/);
    assert.ok(existsSync(join(stateOf(proj), 'ARCHITECTURE.md')));
    assert.deepEqual([...seen].sort((a, b) => a - b), seen, 'the bar only goes forward');
    // the message after it uses that analysis: nothing is indexed or analysed again, the bar stays as the analysis left it
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const answered = await until(async () => {
      const x = await session(id);
      return x.running ? undefined : x;
    }, 60_000, 'the answer');
    assert.ok(!answered.turns[0].log.stages[0].lines.some((l) => l.k === 'analysis'), 'no analysis step in the turn');
    const after = (await analysis()) as A & { inTurn?: boolean };
    assert.deepEqual([after.inTurn, after.running, after.pct, after.at], [undefined, false, 100, done.at]);
    // while a folder's analysis runs, a session of the project takes no new turn either; git says
    // the project is as it was at the analysis: it ends at once, nothing is read again
    await svc.call('projects.analyse', { path: proj });
    await assert.rejects(svc.call('sessions.send', { id, text: 'Where is clamp defined?' }), /is being analysed/);
    await until(async () => ((await analysis())?.running ? undefined : true), 60_000, 'the second analysis');
    assert.match((await analysis())?.phase ?? '', /^up to date – the project is as it was at its last analysis \(git\)$/);
    // a file changed in the folder: git tells, and the analysis reads it again
    writeFileSync(join(proj, 'src/extra.js'), 'export const extra = 1;\n');
    await svc.call('projects.analyse', { path: proj });
    await until(async () => ((await analysis())?.running ? undefined : true), 60_000, 'the analysis after a change');
    assert.match((await analysis())?.phase ?? '', /^the analysis updated: 1 file summarised again/);
    // stopped: the project takes requests again, and says so
    const again = tmpProject(PROJECT, { git: true, prefix: 'k-desktop-analyse-stop-' });
    await svc.call('projects.add', { path: again });
    await svc.call('projects.analyse', { path: again });
    await svc.call('projects.stopAnalysis', { path: again });
    const stopped = await until(async () => {
      const a = ((await svc.call('projects.list')) as Array<{ path: string; analysis?: A }>).find((p) => p.path === again)?.analysis;
      return a && !a.running ? a : undefined;
    }, 30_000, 'the stopped analysis');
    assert.match(stopped.error ?? '', /stopped – the first task analyses the project/);
  });

  it('a branch behind its server: asks to pull first; a server that wants credentials asks for them', async () => {
    const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const server = tmpProject({}, { prefix: 'k-desktop-fresh-server-' });
    g(server, 'init', '-q', '--bare', '-b', 'dev');
    const seed = tmpProject(PROJECT, { prefix: 'k-desktop-fresh-seed-' });
    g(seed, 'init', '-q', '-b', 'dev');
    g(seed, 'add', '.');
    g(seed, 'commit', '-qm', 'one');
    g(seed, 'remote', 'add', 'origin', server);
    g(seed, 'push', '-q', '-u', 'origin', 'dev');
    const proj = tmpProject({}, { prefix: 'k-desktop-fresh-' });
    g(proj, 'clone', '-q', server, '.');
    writeFileSync(join(seed, 'NOTES.md'), 'from the server\n');
    g(seed, 'add', '.');
    g(seed, 'commit', '-qm', 'two');
    g(seed, 'push', '-q');
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?', mode: 'question' })) as { id: string };
    const q = await until(async () => {
      const x = await session(id);
      return x.question ? x : undefined;
    }, 60_000, 'the question whether to pull');
    assert.match(q.question?.text ?? '', /origin\/dev has 1 commit your branch dev does not have/);
    assert.deepEqual([q.question?.yes, q.question?.no], ['Pull', 'Go on as it is']);
    await svc.call('sessions.answer', { id, yes: true });
    const done = await until(async () => {
      const x = await session(id);
      return x.running ? undefined : x;
    }, 60_000, 'the answer after the pull');
    assert.equal(readFileSync(join(proj, 'NOTES.md'), 'utf8').replace(/\r\n/g, '\n'), 'from the server\n', 'pulled (CRLF on Windows)');
    assert.ok(stage(done.turns[0].log, 'project').lines.some((l) => /git: pulled 1 commit/.test(l.what)));
    // a server that wants a password: asked in the session, sent to git, not kept on disk
    const auths: Array<string | undefined> = [];
    const http = createServer((req, res) => {
      auths.push(req.headers.authorization);
      // like a real server: a wrong (or empty) password is asked for again
      if (req.headers.authorization !== `Basic ${Buffer.from('ozkan:p@ss').toString('base64')}`) return res.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end();
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
    try {
      g(proj, 'remote', 'set-url', 'origin', `http://ozkan@127.0.0.1:${(http.address() as { port: number }).port}/team/app.git`);
      await svc.call('sessions.send', { id, text: 'Where is clamp defined?', mode: 'question' });
      const asked = await until(async () => {
        const x = await session(id);
        return x.credentials ? x : undefined;
      }, 60_000, 'the credentials');
      assert.deepEqual([asked.credentials?.kind, asked.credentials?.host, asked.credentials?.user, asked.status], ['https', '127.0.0.1', 'ozkan', 'waiting']);
      // GitLab's token from the settings was tried first on its host
      assert.ok(auths.includes(`Basic ${Buffer.from('oauth2:gl').toString('base64')}`), auths.join(' | '));
      assert.equal(asked.credentials?.retry, false);
      await assert.rejects(svc.call('sessions.credentials', { id, pass: '' }), /write the password/);
      // a wrong password: asked again, saying so
      await svc.call('sessions.credentials', { id, user: 'ozkan', pass: 'wrong' });
      const again = await until(async () => {
        const x = await session(id);
        return x.credentials?.retry ? x : undefined;
      }, 60_000, 'the credentials asked again');
      assert.equal(again.credentials?.user, 'ozkan');
      await svc.call('sessions.credentials', { id, user: 'ozkan', pass: 'p@ss' });
      const after2 = await until(async () => {
        const x = await session(id);
        return x.running ? undefined : x;
      }, 60_000, 'the answer after the credentials');
      assert.ok(auths.includes(`Basic ${Buffer.from('ozkan:p@ss').toString('base64')}`));
      assert.ok(stage(after2.turns[1].log, 'project').lines.some((l) => /git: could not fetch origin – going on without comparing/.test(l.what)));
      assert.ok(!JSON.stringify(after2).includes('p@ss'), 'the password is in no session file');
      assert.ok(!readdirSync(home, { recursive: true }).some((f) => /\.json$/.test(String(f)) && readFileSync(join(home, String(f)), 'utf8').includes('p@ss')), 'nor in any file of Kurultay');
      assert.equal(after2.turns[1].result?.status, 'answered');
      // the next turn: the server took them, they are not asked again
      await svc.call('sessions.send', { id, text: 'Where is clamp defined?', mode: 'question' });
      const third = await until(async () => {
        const x = await session(id);
        return !x.running && x.turns.length === 3 ? x : undefined;
      }, 60_000, 'the third answer');
      assert.ok(!stage(third.turns[2].log, 'project').lines.some((l) => /credentials/.test(l.what)));
      // another server asks; Skip goes on without comparing
      g(proj, 'remote', 'set-url', 'origin', `http://127.0.0.1:${(http.address() as { port: number }).port}/other/app.git`);
      await svc.call('sessions.send', { id, text: 'Where is clamp defined?', mode: 'question' });
      await until(async () => ((await session(id)).credentials ? true : undefined), 60_000, 'the credentials of the other server');
      await svc.call('sessions.credentials', { id, skip: true });
      const skipped = await until(async () => {
        const x = await session(id);
        return !x.running && x.turns.length === 4 ? x : undefined;
      }, 60_000, 'the answer after Skip');
      assert.ok(stage(skipped.turns[3].log, 'project').lines.some((l) => /git: not compared with origin\/dev \(you skipped the credentials\)/.test(l.what)));
      assert.equal(skipped.turns[3].result?.status, 'answered');
    } finally {
      http.close();
    }
    // diverged: Kurultay does not merge – Stop stops the turn
    g(proj, 'remote', 'set-url', 'origin', server);
    writeFileSync(join(proj, 'MINE.md'), 'mine\n');
    g(proj, 'add', '.');
    g(proj, 'commit', '-qm', 'mine');
    writeFileSync(join(seed, 'THEIRS.md'), 'theirs\n');
    g(seed, 'add', '.');
    g(seed, 'commit', '-qm', 'theirs');
    g(seed, 'push', '-q');
    await svc.call('sessions.send', { id, text: 'Where is clamp defined?', mode: 'question' });
    const dq = await until(async () => {
      const x = await session(id);
      return x.question ? x : undefined;
    }, 60_000, 'the question about the diverged branches');
    assert.match(dq.question?.text ?? '', /Your branch dev and origin\/dev have diverged: 1 commit only on yours, 1 commit only on origin\/dev/);
    assert.deepEqual([dq.question?.yes, dq.question?.no], ['Go on as it is', 'Stop']);
    await svc.call('sessions.answer', { id, yes: false });
    const stopped = await until(async () => {
      const x = await session(id);
      return !x.running && x.turns.length === 5 ? x : undefined;
    }, 60_000, 'the stopped turn');
    assert.match(stopped.turns[4].result?.error ?? '', /have diverged – merge or rebase them/);
    assert.ok(!existsSync(join(proj, 'THEIRS.md')), 'nothing merged');
    // behind only, "Go on as it is": nothing pulled
    g(proj, 'reset', '-q', '--hard', 'origin/dev~1');
    await svc.call('sessions.send', { id, text: 'Where is clamp defined?', mode: 'question' });
    await until(async () => ((await session(id)).question ? true : undefined), 60_000, 'the pull question');
    await svc.call('sessions.answer', { id, yes: false });
    const kept = await until(async () => {
      const x = await session(id);
      return !x.running && x.turns.length === 6 ? x : undefined;
    }, 60_000, 'the answer without the pull');
    assert.ok(!existsSync(join(proj, 'THEIRS.md')));
    assert.ok(stage(kept.turns[5].log, 'project').lines.some((l) => /goes on with dev as it is \(your choice\)/.test(l.what)));
    // ahead only and no upstream: a line each, no question
    g(proj, 'reset', '-q', '--hard', 'origin/dev');
    writeFileSync(join(proj, 'MINE.md'), 'mine\n');
    g(proj, 'add', '.');
    g(proj, 'commit', '-qm', 'mine again');
    await svc.call('sessions.send', { id, text: 'Where is clamp defined?', mode: 'question' });
    const ahead = await until(async () => {
      const x = await session(id);
      return !x.running && x.turns.length === 7 ? x : undefined;
    }, 60_000, 'the answer of a branch ahead');
    assert.ok(stage(ahead.turns[6].log, 'project').lines.some((l) => /git: dev is 1 commit ahead of origin\/dev \(not pushed yet\)/.test(l.what)));
    g(proj, 'branch', '-q', '--unset-upstream');
    await svc.call('sessions.send', { id, text: 'Where is clamp defined?', mode: 'question' });
    const none = await until(async () => {
      const x = await session(id);
      return !x.running && x.turns.length === 8 ? x : undefined;
    }, 60_000, 'the answer of a branch with no upstream');
    assert.ok(stage(none.turns[7].log, 'project').lines.some((l) => /git: the branch dev has no upstream branch – not compared with a server/.test(l.what)));
  });

  it('the agent asks the user when the request leaves a choice open; the work waits for the answer', async () => {
    const proj = tmpProject(PROJECT, { git: true, prefix: 'k-desktop-asks-' });
    const before = mock.log.length;
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Implement clamp in src/mathutil.js. ASK THE USER first.', mode: 'task' })) as { id: string };
    const asked = await until(async () => {
      const x = await session(id);
      return x.ask ? x : undefined;
    }, 90_000, 'the agent\'s questions');
    const qs = asked.ask!.questions;
    assert.deepEqual(qs.map((x) => [x.header, x.question, x.options.map((o) => o.label), !!x.multiSelect]), [
      ['Bounds', 'Should clamp also accept min > max (swap them)?', ['Swap them', 'Keep it as it is'], false],
      ['Tests', 'Which inputs should the tests cover?', ['Below min', 'Above max', 'NaN'], true],
    ]);
    assert.equal(qs[0].options[0].recommended, true);
    assert.equal(asked.status, 'waiting');
    await assert.rejects(svc.call('sessions.reply', { id, answers: ['Swap them'] }), /answer every question \(2\)/);
    await assert.rejects(svc.call('sessions.reply', { id, answers: ['Swap them', ' '] }), /answer every question/);
    await svc.call('sessions.reply', { id, answers: ['Swap them', ['Below min', 'NaN']] });
    const done = await until(async () => {
      const x = await session(id);
      return !x.running ? x : undefined;
    }, 90_000, 'the work after the answers');
    assert.equal(done.ask, undefined);
    const agent = stage(done.turns[0].log, 'agent').lines.map((l) => l.what);
    assert.ok(agent.some((w) => /^the agent asks: Should clamp also accept min > max/.test(w)), agent.join(' | '));
    assert.ok(agent.some((w) => /^you answered: Swap them/.test(w)));
    assert.ok(agent.some((w) => /^you answered: Below min, NaN/.test(w)));
    assert.ok(mock.log.slice(before).some((e) => JSON.stringify(e.body.messages).includes('The user answered:\\n1. Should clamp also accept min > max (swap them)?\\n   → Swap them\\n2. Which inputs should the tests cover?\\n   → Below min, NaN')), 'the answers reached the model');
    // the agent is told it may ask
    assert.ok(mock.log.slice(before).some((e) => JSON.stringify(e.body.messages).includes('Use ask_user when you need clarification')));
    // the next message asks too; Stop while it waits ends the turn
    await svc.call('sessions.send', { id, text: 'Change clamp once more. ASK THE USER first.' });
    await until(async () => ((await session(id)).ask ? true : undefined), 60_000, 'the second question');
    await svc.call('sessions.stop', { id });
    const stopped = await until(async () => {
      const x = await session(id);
      return !x.running && x.turns.length === 2 ? x : undefined;
    }, 60_000, 'the stopped turn');
    assert.equal(stopped.ask, undefined);
    assert.match(stopped.turns[1].result?.status ?? '', /stopped/);
  });

  it('a turn whose agent fails is shown as failed with why – not as an answer', async () => {
    const proj = tmpProject(PROJECT, { git: true, prefix: 'k-desktop-turn-fails-' });
    // the only model replies with nothing (an overloaded server): no model is left to go on with
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Plan the clamp change. SAY NOTHING.' })) as { id: string };
    const failed = await until(async () => {
      const x = await session(id);
      return !x.running && x.turns.length === 1 ? x : undefined;
    }, 60_000, 'the end of the turn');
    const t = failed.turns[0];
    assert.deepEqual([failed.status, t.result?.status, t.answer], ['failed', 'failed', undefined]);
    assert.match(t.result?.error ?? '', /^the agent failed: .*without calling a tool/);
    assert.ok(t.log.stages[0].lines.some((l) => l.k === 'fail' && /^the agent failed/.test(l.what)));
    // the conversation goes on from it: the next message sees what was asked
    const chat = JSON.parse(readFileSync(join(stateOf(proj), 'sessions', `chat-${id}.json`), 'utf8')) as { messages: Array<{ role: string; content: string | null }> };
    assert.ok(chat.messages.some((m) => m.role === 'user' && /Plan the clamp change\. SAY NOTHING\./.test(m.content ?? '')));
  });

  it('what is written while a turn works goes to its agent; after a stop nothing is left waiting', async () => {
    const proj = tmpProject(PROJECT, { git: true, prefix: 'k-desktop-next-' });
    const before = mock.log.length;
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    // at once: the turn's agent reads it at its next step (every turn has one)
    assert.deepEqual(await svc.call('sessions.send', { id, text: 'and say which line', mode: 'task' }), { queued: true });
    const done = await until(async () => {
      const s = await session(id);
      return !s.running ? s : undefined;
    }, 90_000, 'the answer');
    assert.equal(done.turns.length, 1, 'no turn is made of it: the agent had it');
    assert.match(done.turns[0].answer ?? '', /mathutil/);
    assert.ok(done.turns[0].log.stages[0].lines.some((l) => /you wrote: and say which line/.test(l.what)));
    assert.ok(mock.log.slice(before).some((e) => JSON.stringify(e.body.messages).includes('and say which line')), 'the model got it');
    // a stopped turn starts nothing of what was written to it
    const slowProj = tmpProject({ ...PROJECT, 'kurultay.config.json': JSON.stringify({ baseUrl: slow.url, endpointName: 'slow', models: ['slow-coder'], skills: { includeUser: false } }) }, { git: true });
    const { id: id2 } = (await svc.call('sessions.start', { project: slowProj, text: 'Where is clamp defined?' })) as { id: string };
    await svc.call('sessions.send', { id: id2, text: 'Implement clamp' });
    await svc.call('sessions.stop', { id: id2 });
    await until(async () => ((await session(id2)).running ? undefined : true), 30_000, 'the stop');
    await new Promise((r) => setTimeout(r, 300));
    const stopped = await session(id2);
    assert.equal(stopped.turns.length, 1);
    assert.equal(stopped.running, false);
  });

  it('stops a run, takes a message while it works, and continues after a restart', async () => {
    // a project with its own (slow) model server
    const slowProject = tmpProject({ ...PROJECT, 'kurultay.config.json': JSON.stringify({ baseUrl: slow.url, endpointName: 'slow', models: ['slow-coder'], verify: { test: 'node test.js' }, skills: { includeUser: false } }) }, { git: true });
    const { id } = (await svc.call('sessions.start', { project: slowProject, text: 'Implement clamp', mode: 'task' })) as { id: string };
    await until(async () => (await session(id)).turns[0].log.stages[0].lines.some((l) => /the agent starts/.test(l.what)), 90_000, 'the agent');
    assert.deepEqual(await svc.call('sessions.send', { id, text: 'also keep the comment' }), { queued: true });
    assert.deepEqual(await svc.call('sessions.stop', { id }), { ok: true });
    const stopped = await until(async () => {
      const s = await session(id);
      return !s.running ? s : undefined;
    }, 30_000, 'the stop');
    assert.equal(stopped.status, 'stopped');
    assert.match(stopped.turns[0].result?.error ?? '', /stopped by you/);
    assert.ok(stopped.turns[0].log.stages.some((s) => s.lines.some((l) => /you wrote: also keep the comment/.test(l.what))));
    // a run that was going when the app closed: shown as stopped
    const file = join(home, 'sessions', 'crash.json');
    writeFileSync(file, JSON.stringify({ id: 'crash', project: slowProject, title: 't', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', status: 'running', turns: [{ id: '1', text: 't', mode: 'task', at: '', log: { kind: 'session', startedAt: 0, stages: [] }, todos: [] }] }));
    writeFileSync(join(home, 'sessions', 'junk.json'), '{');
    const again = new DesktopService();
    const crashed = (await again.call('sessions.get', { id: 'crash' })) as SessionData;
    assert.equal(crashed.status, 'stopped');
    assert.match(crashed.turns[0].result?.error ?? '', /closed while it worked/);
    // something of it still finishing when it is deleted (a stopped run's last words) does not write it back
    const late = (again as unknown as { sessions: Map<string, SessionData> }).sessions.get('crash')!;
    await again.call('sessions.remove', { id: 'crash' });
    assert.ok(!existsSync(file));
    (again as unknown as { save: (s: SessionData) => void }).save(late);
    assert.ok(!existsSync(file), 'a deleted session is not written back');
    await assert.rejects(() => again.call('sessions.get', { id: 'crash' }), /no such session/);
    await again.dispose();
    assert.ok(existsSync(stateOf(slowProject)));
    const removed = (await svc.call('projects.remove', { path: slowProject })) as { ok: boolean; sessions: number };
    assert.ok(removed.ok && removed.sessions >= 1);
    assert.ok(!((await svc.call('projects.list')) as Array<{ path: string }>).some((p) => p.path === slowProject));
    // its data leaves the disk – the session and Kurultay's folder; the project's own files stay
    await assert.rejects(() => svc.call('sessions.get', { id }), /no such session/);
    assert.ok(!existsSync(stateOf(slowProject)));
    assert.ok(existsSync(join(slowProject, 'src', 'mathutil.js')));
    // a folder Kurultay made itself goes whole
    const ours = join(home, 'projects', 'old_repo');
    mkdirSync(join(ours, 'skills'), { recursive: true });
    await svc.call('projects.add', { path: ours });
    assert.ok(((await svc.call('projects.list')) as Array<{ path: string; managed: boolean }>).find((p) => p.path === ours)?.managed);
    await svc.call('projects.remove', { path: ours });
    assert.ok(!existsSync(ours));
    // a project whose model server does not answer
    const dead = tmpProject({ ...PROJECT, 'kurultay.config.json': JSON.stringify({ baseUrl: 'http://127.0.0.1:9/v1', endpointName: 'dead', models: [], skills: { includeUser: false } }) });
    const quick = new DesktopService({ discoverTimeoutMs: 500 });
    const r = (await quick.call('sessions.start', { project: dead, text: 'x' })) as { id: string };
    const failed = await until(async () => {
      const s = (await quick.call('sessions.get', { id: r.id })) as SessionData & { running: boolean };
      return !s.running ? s : undefined;
    }, 30_000, 'the failure');
    assert.equal(failed.status, 'failed');
    assert.match(failed.turns[0].result?.error ?? '', /no model answers/);
    await quick.dispose();
  });

  it('submodules that cannot be fetched: it asks to go on, the agent knows, the answer is kept', async () => {
    const sub = tmpProject({ ...PROJECT, '.gitmodules': '[submodule "gone"]\n\tpath = ext/gone\n\turl = file:///nowhere/gone.git\n' }, { git: true });
    const asked = async (sid: string) =>
      until(async () => {
        const s = await session(sid);
        return s.question ? s : undefined;
      }, 90_000, 'the question');
    const end = async (sid: string) =>
      until(async () => {
        const s = await session(sid);
        return !s.running ? s : undefined;
      }, 90_000, 'the end');
    // Stop: nothing is done
    const first = (await svc.call('sessions.start', { project: sub, text: 'Implement clamp in src/mathutil.js', mode: 'task' })) as { id: string };
    const q = await asked(first.id);
    assert.equal(q.status, 'waiting');
    assert.match(q.question!.text, /1 submodule of the project is not here and could not be fetched\. Go on without it\?/);
    assert.ok(q.question!.detail.some((d) => d.startsWith('ext/gone – file:///nowhere/gone.git')));
    assert.ok(q.question!.detail.some((d) => /the build will not run here/.test(d)));
    assert.ok(notes.some((n) => /a question/.test(n.title)));
    await svc.call('sessions.answer', { id: first.id, yes: false });
    const stopped = await end(first.id);
    assert.equal(stopped.status, 'stopped');
    assert.match(stopped.turns[0].result?.error ?? '', /submodules ext\/gone are not here/);
    await assert.rejects(() => svc.call('sessions.answer', { id: first.id }), /nothing waits/);
    // Go on: the agent is told the code is not here, the answer is kept for these folders
    const before = mock.log.length;
    const second = (await svc.call('sessions.start', { project: sub, text: 'Implement clamp in src/mathutil.js', mode: 'task' })) as { id: string };
    await asked(second.id);
    await svc.call('sessions.answer', { id: second.id, yes: true });
    await end(second.id);
    const prompts = mock.log.slice(before).map((r) => JSON.stringify(r.body));
    assert.ok(prompts.some((b) => b.includes('# CODE NOT PRESENT HERE') && b.includes('ext/gone')), 'the agent knows');
    assert.deepEqual(JSON.parse(readFileSync(join(stateOf(sub), 'submodules.json'), 'utf8')).accepted, ['ext/gone']);
    await svc.call('sessions.discard', { id: second.id });
    // the next run does not ask again – also when the app starts anew (the project is checked once per run of the app)
    const fresh = new DesktopService({ heartbeatMs: 20, quietMs: 30 });
    const third = (await fresh.call('sessions.start', { project: sub, text: 'Implement clamp in src/mathutil.js' })) as { id: string };
    const waiting = await until(async () => {
      const s = (await fresh.call('sessions.get', { id: third.id })) as Awaited<ReturnType<typeof session>>;
      assert.equal(s.question, undefined, 'asked again');
      return !s.running ? s : undefined;
    }, 90_000, 'the end of the third run');
    assert.ok(stage(waiting.turns[0].log, 'project').lines.some((l) => /going on without the submodules ext\/gone \(you chose this earlier\)/.test(l.what)));
    // within one run of the app the project is checked once: a second message asks nothing and says nothing of them
    await fresh.call('sessions.send', { id: third.id, text: 'Where is clamp defined?' });
    const fourth = await until(async () => {
      const s = (await fresh.call('sessions.get', { id: third.id })) as Awaited<ReturnType<typeof session>>;
      return !s.running && s.turns.length === 2 ? s : undefined;
    }, 90_000, 'the second message');
    assert.ok(!fourth.turns[1].log.stages[0].lines.some((l) => /submodule/.test(l.what)), fourth.turns[1].log.stages[0].lines.map((l) => l.what).join(' | '));
    await fresh.dispose();

  });

  it('does a Jira issue and shows it stage by stage', async () => {
    const list = (await svc.call('jira.list', { refresh: true })) as { configured: boolean; issues: Array<{ key: string; state: string; detail: string; project: string }>; watching: boolean };
    assert.equal(list.configured, true);
    assert.deepEqual(list.issues.map((i) => [i.key, i.state, i.detail]), [['ABC-7', 'waiting', 'new']]);
    const before = (await svc.call('jira.issue', { key: 'ABC-7' })) as { log?: unknown; details: Array<{ k: string; v: string }> };
    assert.equal(before.log, undefined);
    assert.match(before.details[0].v, /^kurultay\/ABC-7-<words of the work> → /, 'before the first run the words are not known yet');
    await svc.call('jira.run', { key: 'ABC-7' });
    await assert.rejects(() => svc.call('jira.run'), /being worked on/);
    const running = (await svc.call('jira.list')) as { issues: Array<{ state: string }>; busy: boolean };
    assert.equal(running.busy, true);
    const done = await until(async () => {
      const l = (await svc.call('jira.list')) as { busy: boolean; issues: Array<{ key: string; state: string; mr?: string }> };
      return !l.busy ? l : undefined;
    }, 180_000, 'the Jira work');
    assert.deepEqual(done.issues.map((i) => [i.key, i.state, i.mr]), [['ABC-7', 'mr', 'https://gitlab.local/team/app/-/merge_requests/7']]);
    assert.equal(fake.mrs.length, 1);
    assert.ok(fake.comments.some((c) => /merge request/.test(c)));
    assert.ok(notes.some((n) => /ABC-7/.test(n.title)));
    const issue = (await svc.call('jira.issue', { key: 'ABC-7' })) as { log: WorkLogSnapshot; row: { state: string }; todos: unknown[]; running: boolean };
    assert.equal(issue.running, false);
    assert.match((issue as unknown as { details: Array<{ v: string }> }).details[0].v, /^kurultay\/ABC-7-implement-clamp-function → /);
    assert.equal(issue.row.state, 'mr');
    assert.deepEqual(issue.log.stages.map((s) => [s.id, s.st]), [['prepare', 'done'], ['project', 'done'], ['agent', 'done'], ['verify', 'done'], ['deliver', 'done']]);
    assert.ok(stage(issue.log, 'prepare').lines.some((l) => /^branch: kurultay\/ABC-7-implement-clamp-function → /.test(l.what)), 'the branch ends with the words of the work');
    assert.equal((fake.mrs[0] as { title: string }).title, 'feat: implement clamp function', 'a Conventional Commits title');
    assert.ok(stage(issue.log, 'agent').lines.some((l) => l.logs.some((g) => /Math\.min/.test(g))));
    assert.ok(stage(issue.log, 'deliver').lines.some((l) => l.logs.includes('https://gitlab.local/team/app/-/merge_requests/7')));
    assert.ok(existsSync(join(home, 'jira-logs', 'ABC-7.json')), 'the log is kept');
    assert.deepEqual(await svc.call('jira.stop'), { ok: false });
    // the issue changes: it waits again
    fake.issue.fields.description += '\nAlso handle min > max.';
    const changed = (await svc.call('jira.list', { refresh: true })) as { issues: Array<{ state: string; detail: string }> };
    assert.deepEqual([changed.issues[0].state, changed.issues[0].detail], ['waiting', 'the description changed']);
    // watching: the setting is kept
    assert.deepEqual(await svc.call('jira.watch', { on: true }), { watching: true });
    assert.equal(JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).watch, true);
    await until(async () => ((await svc.call('jira.list')) as { busy: boolean }).busy, 10_000, 'the watched run');
    await svc.call('jira.stop');
    await until(async () => !((await svc.call('jira.list')) as { busy: boolean }).busy, 60_000, 'the stop');
    assert.deepEqual(await svc.call('jira.watch', { on: false }), { watching: false });
    const second = new DesktopService();
    second.resumeWatch();
    await second.dispose();
  });

  it('a queue of issues: done one after another, into its history; stopped, it waits', async () => {
    type Q = { paused: boolean; running?: string; items: Array<{ key: string; state: string; position: number }>; history: Array<{ key: string; status: string; mr?: string }> };
    await assert.rejects(() => svc.call('jira.queue.add', { key: 'not a key' }), /not a Jira issue key/);
    // queued while paused: nothing starts
    await svc.call('jira.queue.pause', { paused: true });
    let q = (await svc.call('jira.queue.add', { key: 'ABC-7' })) as Q;
    assert.deepEqual(q.items.map((i) => [i.key, i.state, i.position]), [['ABC-7', 'paused', 1]]);
    assert.equal(((await svc.call('jira.list')) as { busy: boolean; issues: Array<{ key: string; queued?: number }> }).issues[0].queued, 1);
    assert.equal(((await svc.call('jira.list')) as { busy: boolean }).busy, false);
    // go on: it runs, then leaves the queue for its history
    q = (await svc.call('jira.queue.pause', { paused: false })) as Q;
    assert.equal(q.running, 'ABC-7');
    assert.equal(q.items[0].state, 'running');
    const done = await until(async () => {
      const x = (await svc.call('jira.queue')) as Q;
      return !x.items.length ? x : undefined;
    }, 180_000, 'the queued issue');
    assert.equal(done.history[0].key, 'ABC-7');
    assert.match(done.history[0].status, /^(merge-request|no-change)$/, 'what the run came to');
    assert.ok(existsSync(join(home, 'jira-queue.json')), 'the queue is kept');
    // stopped by you: the queue waits with the issue first
    fake.issue.fields.description += '\nOne more thing.';
    await svc.call('jira.list', { refresh: true });
    await svc.call('jira.queue.add', { key: 'ABC-7' });
    await until(async () => ((await svc.call('jira.list')) as { busy: boolean }).busy, 10_000, 'the queued run');
    await svc.call('jira.stop');
    q = await until(async () => {
      const x = (await svc.call('jira.queue')) as Q;
      return x.paused && !x.running ? x : undefined;
    }, 60_000, 'the stop');
    assert.deepEqual(q.items.map((i) => [i.key, i.state]), [['ABC-7', 'paused']]);
    q = (await svc.call('jira.queue.remove', { key: 'ABC-7' })) as Q;
    assert.deepEqual(q.items, []);
    await svc.call('jira.queue.pause', { paused: false });
    q = (await svc.call('jira.queue.clearHistory')) as Q;
    assert.deepEqual(q.history, []);
  });

  it('goals on top of an issue: it waits for them, the run takes them, a goal in use cannot be deleted', async () => {
    type G = { goals: Array<{ id: string; key: string; text: string; state: string }> };
    await assert.rejects(() => svc.call('goals.add', { key: 'nope', text: 'x' }), /not a Jira issue key/);
    await assert.rejects(() => svc.call('goals.add', { key: 'ABC-7', text: ' ' }), /write the note/);
    let g = (await svc.call('goals.add', { key: 'ABC-7', text: 'Also clamp NaN to min' })) as G;
    assert.deepEqual(g.goals.map((x) => [x.key, x.state]), [['ABC-7', 'waiting']]);
    const row = ((await svc.call('jira.list')) as { issues: Array<{ key: string; state: string; detail: string }> }).issues.find((i) => i.key === 'ABC-7')!;
    assert.equal(row.state, 'waiting');
    await svc.call('jira.run', { key: 'ABC-7' });
    // handed to the run: in use, and not deleted while it runs
    g = await until(async () => {
      const x = (await svc.call('goals.list')) as G;
      return x.goals[0].state === 'in-use' ? x : undefined;
    }, 30_000, 'the goal handed over');
    await assert.rejects(() => svc.call('goals.remove', { id: g.goals[0].id }), /working on this note/);
    await until(async () => !((await svc.call('jira.list')) as { busy: boolean }).busy, 180_000, 'the run');
    g = (await svc.call('goals.list', { key: 'ABC-7' })) as G;
    assert.equal(g.goals[0].state, 'done');
    const issue = (await svc.call('jira.issue', { key: 'ABC-7' })) as { log: WorkLogSnapshot };
    assert.match(JSON.stringify(issue.log), /Note added by the user in Kurultay/);
    g = (await svc.call('goals.remove', { id: g.goals[0].id })) as G;
    assert.deepEqual(g.goals, []);
  });

  it('shows every state an issue can be in', async () => {
    const issue = { summary: fake.issue.fields.summary, description: fake.issue.fields.description };
    const { issueHash } = await import('../../src/integrations/jira-worker.js');
    const hash = issueHash(issue);
    const states: Array<[Record<string, unknown>, string, RegExp]> = [
      [{ status: 'waiting', stopped: 'no model answered for 2 hours' }, 'paused', /no model answered/],
      [{ status: 'working' }, 'paused', /interrupted – goes on/],
      [{ status: 'failed', error: 'boom' }, 'failed', /boom/],
      [{ status: 'no-repo' }, 'failed', /no repository/],
      [{ status: 'no-change' }, 'nochange', /no change/],
      [{ status: 'merge-request', mr: 'https://x/mr/1' }, 'mr', /https:\/\/x\/mr\/1/],
    ];
    for (const [st, state, detail] of states) {
      writeFileSync(join(home, 'jira-state.json'), JSON.stringify({ issues: { 'ABC-7': { hash, at: new Date().toISOString(), ...st } } }));
      const l = (await svc.call('jira.list')) as { issues: Array<{ state: string; detail: string }> };
      assert.equal(l.issues[0].state, state);
      assert.match(l.issues[0].detail, detail);
    }
    fake.issue.fields.comment.comments.push({ id: '500', body: '@kurultay also add a test' });
    writeFileSync(join(home, 'jira-state.json'), JSON.stringify({ issues: { 'ABC-7': { hash, at: new Date().toISOString(), status: 'merge-request', lastComment: '100' } } }));
    const asked = (await svc.call('jira.list', { refresh: true })) as { issues: Array<{ state: string; detail: string }> };
    assert.deepEqual([asked.issues[0].state, asked.issues[0].detail], ['waiting', 'new comment with @kurultay']);
  });

  it('lists, writes, imports and deletes skills', async () => {
    const empty = (await svc.call('skills.list', { scope: 'global' })) as { skills: unknown[]; dir: string };
    assert.deepEqual(empty.skills, []);
    const { body } = (await svc.call('skills.new', { name: 'commit-style' })) as { body: string };
    assert.match(body, /^name: commit-style$/m);
    await svc.call('skills.save', { scope: 'global', name: 'commit-style', body: body.replace('One line: when the agent should open this skill.', 'Commit messages'), keywords: ['commit'], enabled: true, always: false });
    const g = (await svc.call('skills.list', { scope: 'global' })) as { skills: Array<{ name: string; how: string }> };
    assert.deepEqual(g.skills.map((s) => [s.name, s.how]), [['commit-style', 'keyword']]);
    const p = (await svc.call('skills.list', { scope: 'project', project })) as { project: { path: string }; projects: Array<{ name: string; kind: string }> };
    assert.equal(p.project.path, project);
    assert.ok(p.projects.some((x) => x.kind === 'jira'), 'the Jira repository has a project folder');
    await svc.call('skills.save', { scope: 'project', project, name: 'math-rules', body: '---\ndescription: How math helpers are written\n---\n1. pure functions\n', keywords: [], enabled: true, always: true });
    assert.ok(existsSync(join(stateOf(project), 'skills', 'math-rules', 'SKILL.md')));
    const src = tmpProject({ 'one/SKILL.md': '---\nname: one\ndescription: One\n---\n' });
    assert.deepEqual(await svc.call('skills.import', { scope: 'project', project, folder: src }), { imported: ['one'] });
    const names = ((await svc.call('skills.list', { scope: 'project', project })) as { skills: Array<{ name: string }> }).skills.map((s) => s.name);
    assert.deepEqual(names, ['math-rules', 'one']);
    await svc.call('skills.delete', { scope: 'project', project, name: 'one' });
    await svc.call('skills.delete', { scope: 'global', name: 'commit-style' });
    await assert.rejects(() => svc.call('skills.save', { scope: 'project', project: 'nope', name: 'x', body: '' }), /no such project/);
    // the first project is picked when none is named
    const first = (await svc.call('skills.list', { scope: 'project' })) as { project?: { path: string } };
    assert.ok(first.project);
  });

  it('every skill in one list, with its tag and where it applies; a skill moves to another project', async () => {
    type All = { targets: Array<{ id: string; kind: string }>; skills: Array<{ name: string; tag: string; target: string; targetName: string }> };
    const body = '---\ndescription: How we build offline\n---\nUse the mirror.\n';
    await svc.call('skills.save', { target: 'global', previousTarget: '', name: 'mvn-offline', body, tag: 'build', keywords: [], enabled: true, always: false });
    let all = (await svc.call('skills.all')) as All;
    assert.equal(all.targets[0].id, 'global');
    assert.ok(all.targets.some((t) => t.id === project));
    const k = all.skills.find((x) => x.name === 'mvn-offline')!;
    assert.deepEqual([k.tag, k.target, k.targetName], ['build', 'global', 'every project']);
    assert.match(readFileSync(join(home, 'skills', 'mvn-offline', 'SKILL.md'), 'utf8'), /^tag: build$/m);
    // applies to one project now: the folder moves there; general writes no tag
    await svc.call('skills.save', { target: project, previousTarget: 'global', previous: 'mvn-offline', name: 'mvn-offline', body, tag: 'general', keywords: [], enabled: true, always: false });
    all = (await svc.call('skills.all')) as All;
    assert.deepEqual(all.skills.filter((x) => x.name === 'mvn-offline').map((x) => [x.target, x.tag]), [[project, 'general']]);
    assert.ok(!existsSync(join(home, 'skills', 'mvn-offline')));
    assert.doesNotMatch(readFileSync(join(stateOf(project), 'skills', 'mvn-offline', 'SKILL.md'), 'utf8'), /^tag:/m);
    await svc.call('skills.delete', { scope: project, name: 'mvn-offline' });
    assert.ok(!existsSync(join(stateOf(project), 'skills', 'mvn-offline')));
  });

  it('a question with no project: the model answers, it is kept, and deleted', async () => {
    type T = { id: string; title: string; running: boolean; turns: Array<{ q: string; a?: string; model?: string; error?: string }> };
    await assert.rejects(() => svc.call('ask.send', { text: '  ' }), /write the question/);
    const { id } = (await svc.call('ask.send', { text: 'What is a mutex?' })) as { id: string };
    const t = await until(async () => {
      const x = (await svc.call('ask.get', { id })) as T;
      return !x.running ? x : undefined;
    }, 60_000, 'the answer');
    assert.equal(t.title, 'What is a mutex?');
    assert.ok(t.turns[0].a, JSON.stringify(t.turns[0]));
    assert.ok(t.turns[0].model);
    // the next question of the same thread
    await svc.call('ask.send', { id, text: 'And a semaphore?' });
    const t2 = await until(async () => {
      const x = (await svc.call('ask.get', { id })) as T;
      return !x.running ? x : undefined;
    }, 60_000, 'the second answer');
    assert.equal(t2.turns.length, 2);
    const list = (await svc.call('ask.list')) as { threads: Array<{ id: string }> };
    assert.deepEqual(list.threads.map((x) => x.id), [id]);
    await svc.call('ask.remove', { id });
    assert.deepEqual(((await svc.call('ask.list')) as { threads: unknown[] }).threads, []);
    await assert.rejects(() => svc.call('ask.get', { id }), /no such question/);
  });

  it('Clean deletes the local copy of an issue: work tree, clone, project folder – global skills stay', async () => {
    // Clean: the issue's work tree and the clone go; the next run fetches again
    const copy = (await svc.call('jira.issue', { key: 'ABC-7' })) as { local?: { tree?: string; clone?: string; project?: string; shared: boolean } };
    assert.ok(copy.local?.tree && copy.local.clone && copy.local.project && !copy.local.shared, JSON.stringify(copy.local));
    // a global skill stays
    mkdirSync(join(home, 'skills', 'mine'), { recursive: true });
    writeFileSync(join(home, 'skills', 'mine', 'SKILL.md'), '---\ndescription: mine\n---\n');
    const cleaned = (await svc.call('jira.clean', { key: 'ABC-7' })) as { removed: string[]; failed: string[] };
    assert.deepEqual(cleaned.removed.filter((f) => !f.endsWith('.json')).slice(0, 3), [copy.local.tree, copy.local.clone, copy.local.project]);
    assert.ok(!existsSync(join(home, 'jira-work')), 'the empty jira-work folder goes too');
    assert.ok(!existsSync(copy.local.tree) && !existsSync(copy.local.clone) && !existsSync(copy.local.project));
    assert.ok(existsSync(join(home, 'skills', 'mine', 'SKILL.md')));
    rmSync(join(home, 'skills', 'mine'), { recursive: true });
    assert.equal(((await svc.call('jira.issue', { key: 'ABC-7' })) as { local?: unknown }).local, undefined);
    // it can be run again from the start (not resumed); the watch does not start it by itself
    const row = (((await svc.call('jira.list')) as { issues: Array<{ key: string; state: string; detail: string }> }).issues.find((i) => i.key === 'ABC-7'))!;
    assert.deepEqual([row.state, row.detail], ['waiting', 'cleaned – Run starts it again from the start']);
    assert.equal(JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')).issues['ABC-7'].status, 'cleaned');
    assert.ok(!existsSync(join(home, 'jira-logs', 'ABC-7.json')), 'the old work log is gone');
    assert.deepEqual(await svc.call('jira.clean', { key: 'ABC-7' }), { removed: [], failed: [] });
    await assert.rejects(() => svc.call('jira.clean', { key: '' }), /which issue/);
    await assert.rejects(() => svc.call('jira.clean', { key: 'NOPE-1' }), /no repository is known/);
  });
});

describe('desktop service: the Jira work keeps its model', () => {
  type Internal = { jira?: { ctl: AbortController; key?: string; done: Promise<void>; model?: string } };
  const hold = (model: string | undefined) => {
    (svc as unknown as Internal).jira = model === undefined ? undefined : { ctl: new AbortController(), key: 'ABC-1', done: Promise.resolve(), model };
  };

  it('lists the models with their usage, and lets a session choose one', async () => {
    // when the app opens: Jira, GitLab and the models' quick test run by themselves
    const before = (await svc.call('settings.get')) as { checks: Record<string, { at: string } | undefined> };
    await svc.startupChecks();
    const after = (await svc.call('settings.get')) as typeof before;
    for (const k of ['jira', 'gitlab', 'models']) assert.ok(after.checks[k] && after.checks[k]!.at !== before.checks[k]?.at, k);
    await new DesktopService().startupChecks();
    // both mock models for the project sessions
    const cfgFile = join(home, 'config.json');
    const raw = JSON.parse(readFileSync(cfgFile, 'utf8'));
    raw.models = ['mock-coder-strong', 'mock-coder-weak'];
    writeFileSync(cfgFile, JSON.stringify(raw));
    const list = (await svc.call('models.list')) as { models: Array<{ name: string; usage: { active: number; capacity: number; pct: number }; jira?: string; tokensPerSec?: number }>; best?: string; jiraModel?: string };
    assert.deepEqual(list.models.map((m) => m.name), ['mock-coder-strong', 'mock-coder-weak']);
    assert.ok(list.models.every((m) => m.usage.active === 0 && m.usage.capacity >= 1 && !m.jira));
    assert.equal(list.jiraModel, undefined);
    const { id } = (await svc.call('sessions.start', { project, text: 'Where is clamp defined?', mode: 'question', model: 'mock-coder-weak' })) as { id: string };
    const s = await until(async () => {
      const x = await session(id);
      return !x.running ? x : undefined;
    }, 60_000, 'the answer');
    assert.equal(s.model, 'mock-coder-weak');
    assert.ok(stage(s.turns[0].log, 'project').lines.some((l) => l.k === 'model' && l.what === 'works on mock-coder-weak (your choice)'));
    assert.deepEqual(await svc.call('sessions.setModel', { id, model: '' }), { model: '' });
    assert.equal((await session(id)).model, undefined);
  });

  it('the start-up test runs once more a little later when no model answered', async () => {
    const cfgFile = join(home, 'config.json');
    const saved = readFileSync(cfgFile, 'utf8');
    const raw = JSON.parse(saved);
    raw.models = ['no-such-model', 'nor-this-one'];
    writeFileSync(cfgFile, JSON.stringify(raw));
    try {
      const late = new DesktopService({ startupRetryMs: 20 });
      let tests = 0;
      late.on('change', (c: { topic: string; id: string }) => c.topic === 'test' && c.id === '' && tests++);
      await late.startupChecks();
      assert.equal(tests, 2, 'the quick test and its repeat');
      const rows = ((await late.call('settings.get')) as { checks: { models: { rows: Array<{ name: string; reachable: boolean }> } } }).checks.models.rows;
      assert.deepEqual(rows.map((r) => [r.name, r.reachable]), [['no-such-model', false], ['nor-this-one', false]]);
      await late.dispose();
    } finally {
      writeFileSync(cfgFile, saved);
    }
  });

  it('never gives a project session the model the Jira work runs on', async () => {
    hold('mock-coder-strong');
    try {
      const st = (await svc.call('status.get')) as { jiraModel: string; jiraKey: string; models: Array<{ name: string; jira?: string }> };
      assert.deepEqual([st.jiraModel, st.jiraKey], ['mock-coder-strong', 'ABC-1']);
      assert.equal(st.models.find((m) => m.name === 'mock-coder-strong')?.jira, 'ABC-1');
      const list = (await svc.call('models.list')) as { models: Array<{ name: string; jira?: string }> };
      assert.equal(list.models.find((m) => m.name === 'mock-coder-strong')?.jira, 'ABC-1');
      await assert.rejects(() => svc.call('sessions.start', { project, text: 'x', model: 'mock-coder-strong' }), /works for Jira ABC-1 now – pick another model, or Auto/);
      // Auto: the best free model
      const { id } = (await svc.call('sessions.start', { project, text: 'Where is clamp defined?', mode: 'question' })) as { id: string };
      await assert.rejects(() => svc.call('sessions.setModel', { id, model: 'mock-coder-strong' }), /works for Jira/);
      const s = await until(async () => {
        const x = await session(id);
        return !x.running ? x : undefined;
      }, 60_000, 'the answer');
      const step = stage(s.turns[0].log, 'project').lines.find((l) => l.k === 'model')!;
      assert.equal(step.what, 'works on mock-coder-weak (the best free model)');
      assert.deepEqual(step.logs, ['mock-coder-strong works for Jira ABC-1']);
      assert.match(s.turns[0].answer ?? '', /mock-coder-weak/, 'answered by the free model only');
      // a project with only the Jira model: it waits until the model is free
      const only = tmpProject({ ...PROJECT, 'kurultay.config.json': JSON.stringify({ baseUrl: mock.url, endpointName: 'own', models: ['mock-coder-strong'], skills: { includeUser: false } }) });
      const waiting = new DesktopService({ reservedPollMs: 20 });
      (waiting as unknown as Internal).jira = (svc as unknown as Internal).jira;
      const r = (await waiting.call('sessions.start', { project: only, text: 'Where is clamp?', mode: 'question' })) as { id: string };
      const get = () => waiting.call('sessions.get', { id: r.id }) as Promise<SessionData & { running: boolean; turns: Array<{ log: WorkLogSnapshot; answer?: string }> }>;
      await until(async () => stage((await get()).turns[0].log, 'project').lines.some((l) => l.k === 'wait' && /waiting for a free model – mock-coder-strong works for Jira ABC-1/.test(l.what)), 30_000, 'the wait');
      assert.equal((await get()).running, true);
      (waiting as unknown as Internal).jira = undefined;
      const done = await until(async () => {
        const x = await get();
        return !x.running ? x : undefined;
      }, 60_000, 'the answer after the wait');
      assert.ok(stage(done.turns[0].log, 'project').lines.some((l) => l.logs.includes('a model is free again')));
      assert.match(done.turns[0].answer ?? '', /mock-coder-strong/);
      await waiting.dispose();
    } finally {
      hold(undefined);
    }
  });

  it('counts the requests of every run per model', async () => {
    type Track = { track: (o: string, l: string, k: string) => (e: { type: string; source?: string; ts: number }) => void; endUsage: (o: string) => void };
    const t = svc as unknown as Track;
    const ev = t.track('s1', 'proj: task', 'session');
    ev({ ts: 0, type: 'llm.request', source: 'mock-coder-weak@main' });
    ev({ ts: 0, type: 'llm.request', source: 'mock-coder-weak@main' });
    ev({ ts: 0, type: 'log.info' });
    ev({ ts: 0, type: 'llm.request' });
    let st = (await svc.call('status.get')) as { models: Array<{ name: string; usage: { active: number; pct: number; by: string[] } }> };
    const weak = () => st.models.find((m) => m.name === 'mock-coder-weak')!.usage;
    assert.equal(weak().active, 2);
    assert.deepEqual(weak().by, ['proj: task']);
    // the bar: the tokens the model produces now, of its measured speed (the quick test's)
    const { recordTokens, resetThroughput } = await import('../../src/llm/throughput.js');
    resetThroughput();
    const u0 = weak() as { measured?: number; tps?: number; pct: number };
    assert.ok(u0.measured && u0.measured > 0, JSON.stringify(u0));
    assert.ok(u0.pct >= 0 && u0.pct <= 100);
    recordTokens('mock-coder-weak@main', Math.ceil(u0.measured * 3 * 2));
    st = (await svc.call('status.get')) as typeof st;
    const u1 = weak() as { measured?: number; tps?: number; pct: number };
    assert.equal(u1.pct, 100);
    assert.ok((u1.tps ?? 0) > 0);
    // twice the measured speed: that is the highest now – the bar's 100 % and the shown maximum follow it
    assert.equal(u1.measured, u1.tps, JSON.stringify(u1));
    resetThroughput();
    st = (await svc.call('status.get')) as typeof st;
    const u2 = weak() as { measured?: number; tps?: number; pct: number };
    assert.deepEqual([u2.measured, u2.tps, u2.pct], [u1.measured, 0, 0], 'the highest stays once the model is idle');
    // kept for the next start
    const peaks = (JSON.parse(readFileSync(join(home, 'checks.json'), 'utf8')) as { peaks?: Record<string, number> }).peaks ?? {};
    assert.equal(Math.round(peaks['mock-coder-weak'] ?? 0), u1.measured);
    ev({ ts: 0, type: 'llm.response', source: 'mock-coder-weak@main' });
    ev({ ts: 0, type: 'llm.error', source: 'mock-coder-weak@main' });
    ev({ ts: 0, type: 'llm.error', source: 'mock-coder-weak@main' });
    st = (await svc.call('status.get')) as typeof st;
    assert.equal(weak().active, 0);
    ev({ ts: 0, type: 'llm.request', source: 'mock-coder-weak@main' });
    t.endUsage('s1');
    t.endUsage('nobody');
    st = (await svc.call('status.get')) as typeof st;
    assert.equal(weak().active, 0, 'a run that ends leaves nothing behind');
  });
});
