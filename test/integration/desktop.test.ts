import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { DesktopService, type SessionData } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import { DEFAULT_MOCK_MODELS, startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { CLAMP_PROJECT, HOLDS, pausedQueue, tmpProject, stateOf } from '../helpers.js';
import { TEST_AGENT } from '../desktop-agent.js';
import { projectSlug } from '../../src/config.js';

/**
 * The desktop app's service end to end: settings and their tests, a project session against the
 * mock models (apply, discard, question, stop), and a Jira issue done for real – cloned from a
 * local "GitLab" repository, worked on by the mock models, built and tested, pushed, merge request.
 */

const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const home = tmpProject({}, { prefix: 'k-desktop-home-' });
process.env.KURULTAY_HOME = home;
// sessions run on the scripted stand-in of a bundled agent (no real agent in this suite)
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;

const PROJECT = { ...CLAMP_PROJECT, 'kurultay.config.json': JSON.stringify({ verify: { test: 'node test.js' } }) };

async function until<T>(fn: () => T | Promise<T>, ms = 60_000, what = 'condition'): Promise<NonNullable<T>> {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** what the model behind the agent's stand-in does in a Jira run (none: it changes clamp) */
let jiraScript: ((step: number, last: string) => MockReply | undefined) | undefined;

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
    // the merge request opened, and its comments (read with the Jira list for the badge): none
    if (url.includes('/merge_requests') && req.method === 'GET') return json(200, url.includes('/discussions') ? [] : { iid: 7, state: 'opened', web_url: 'https://gitlab.local/team/app/-/merge_requests/7' });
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
/** where the work of the issue is done, as Run's window says it */
let place: { kind: 'git'; repo: string; target: string };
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
  // the model behind the agent's stand-in: a Jira issue's work changes clamp; anything else is answered
  mock = await startMockServer(DEFAULT_MOCK_MODELS.map((m) => ({ ...m, handler: (r: MockRequest) => {
    if (r.messages[0]?.content !== 'You are the test agent.') return undefined;
    const at = r.messages.map((x) => x.role).lastIndexOf('user');
    const user = String(r.messages[at]?.content ?? '');
    const step = r.messages.slice(at + 1).filter((x) => x.role === 'tool').length;
    if (/Nobody is watching this work/.test(user) && jiraScript) return jiraScript(step, String([...r.messages].reverse().find((x) => x.role === 'tool')?.content ?? ''));
    if (/Nobody is watching this work/.test(user) && step === 0) return { content: '', toolCall: { name: 'write_file', args: { path: 'src/mathutil.js', content: '// math utilities\nexport function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\n' } } };
    return { content: `clamp is defined in src/mathutil.js (${r.model})` };
  } })));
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
    await assert.rejects(() => svc.call('jira.run'), /which issue\?/);
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-7' }), /No settings yet/);
    await assert.rejects(() => svc.call('jira.issue', { key: 'ABC-7' }), /No settings yet/);
  });

  it('saves the settings, tests the models, Jira and GitLab', async () => {
    const bare = remote();
    place = { kind: 'git', repo: pathToFileURL(bare).href, target: 'main' };
    // (what the description says of a repository is not read: the work is done where Run's window says)
    fake.issue.fields.description = 'Implement clamp(value, min, max) in src/mathutil.js @kurultay{repo:https://gitlab.local/else/where.git,target_branch:nowhere}';
    const saved = (await svc.call('settings.save', {
      access: { baseUrl: mock.url, apiKey: '', models: ['mock-coder-strong'], helper: { baseUrl: '', models: [] }, jira: { url: fake.url, token: 'pat', username: '', mention: '' }, gitlab: { url: fake.url, token: 'gl' } },
      general: { jiraReadSeconds: 1 },
      theme: 'light',
    })) as { problems: string[]; view: { configPath: string } };
    assert.deepEqual(saved.problems, []);
    // what the screen does not show stays: the Jira work folder
    const raw = JSON.parse(readFileSync(saved.view.configPath, 'utf8'));
    assert.equal(raw.gitlab.url, fake.url);
    raw.gitlab.workDir = join(home, 'jira-work');
    // these tests name the branch after the work (a model's words; off by default: kurultay/<KEY>)
    raw.jira.describeBranch = true;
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
    // the address and the token are tested – no repository (each Jira issue names its own)
    assert.deepEqual(gl.rows.map((r) => [r.label, r.st]), [['GitLab answers', 'ok'], ['Token', 'ok'], ['Merge requests', 'ok']]);
    const st = (await svc.call('status.get')) as { jira: string; git: string; gitKind: string; jiraOk: boolean };
    assert.deepEqual([st.jira, st.git, st.gitKind, st.jiraOk], ['Jira 8.20', 'GitLab 19.2', 'gitlab', true]);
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

  it('a run that was going when the app closed is shown as stopped; removing a project removes what Kurultay kept of it', async () => {
    const slowProject = tmpProject(PROJECT, { git: true });
    const { id } = (await svc.call('sessions.start', { project: slowProject, text: 'Where is clamp defined?' })) as { id: string };
    await ended(id, 'the answer');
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
    assert.ok(prompts.some((b) => b.includes('ext/gone is not in this folder (it could not be fetched)')), 'the agent knows');
    assert.deepEqual(JSON.parse(readFileSync(join(stateOf(sub), 'submodules.json'), 'utf8')).accepted, ['ext/gone']);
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
    // assigned to you, not handed over yet
    assert.deepEqual(list.issues.map((i) => [i.key, i.state, i.detail]), [['ABC-7', 'assigned', 'assigned to you – Run hands it to Kurultay and asks where the work is done']]);
    // a place is asked for: neither Run nor the queue takes it without one, whatever its description says
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-7' }), /choose where the work on ABC-7 is done/);
    await assert.rejects(() => svc.call('jira.queue.add', { key: 'ABC-7' }), /choose where the work on ABC-7 is done/);
    const idle = (await svc.call('jira.list', { refresh: true })) as { issues: Array<{ state: string }> };
    assert.deepEqual([idle.issues[0]!.state, fake.mrs.length], ['assigned', 0]);
    const before = (await svc.call('jira.issue', { key: 'ABC-7' })) as { log?: unknown; details: Array<{ k: string; v: string }> };
    assert.equal(before.log, undefined);
    assert.match(before.details[0].v, /^kurultay\/ABC-7-<words of the work> → /, 'before the first run the words are not known yet');
    await svc.call('jira.run', { key: 'ABC-7', source: place });
    await assert.rejects(() => svc.call('jira.run', { key: 'ABC-8', source: place }), /ABC-7 is being worked on/);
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
    assert.deepEqual(issue.log.stages.map((s) => [s.id, s.st]), [['prepare', 'done'], ['project', 'done'], ['agent', 'done'], ['deliver', 'done']], 'the build and tests are the agent\'s: no stage of their own');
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
    // the app does not look at Jira by itself: no watch – a waiting issue stays waiting until it is Run or queued,
    // also after the app is opened again (a watch that was on before is not started)
    await assert.rejects(() => svc.call('jira.watch', { on: true }), /^Error: unknown request: jira\.watch$/);
    const st = JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8')) as Record<string, unknown>;
    writeFileSync(join(home, 'jira-state.json'), JSON.stringify({ ...st, watch: true }));
    const second = new DesktopService();
    second.resumeWatch();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(((await second.call('jira.list')) as { busy: boolean }).busy, false, 'nothing started by itself');
    assert.equal(((await second.call('jira.list')) as { issues: Array<{ state: string }> }).issues[0].state, 'waiting');
    assert.equal('watching' in ((await second.call('jira.list')) as object), false);
    await second.dispose();
  });

  it('a queue of issues: done one after another, into its history; stopped, it waits – until nothing is left in it: what is added then starts by itself', async () => {
    type Q = { paused: boolean; running?: string; items: Array<{ key: string; state: string; position: number }>; history: Array<{ key: string; status: string; mr?: string }> };
    await assert.rejects(() => svc.call('jira.queue.add', { key: 'not a key' }), /not a Jira issue key/);
    // queued while paused: nothing starts
    pausedQueue(home);
    let q = (await svc.call('jira.queue.add', { key: 'ABC-7', source: place })) as Q;
    assert.deepEqual(q.items.map((i) => [i.key, i.state, i.position]), [[HOLDS, 'paused', 1], ['ABC-7', 'paused', 2]]);
    q = (await svc.call('jira.queue.remove', { key: HOLDS })) as Q;
    assert.deepEqual([q.paused, q.items.map((i) => [i.key, i.state, i.position])], [true, [['ABC-7', 'paused', 1]]], 'one is left: it waits');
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
    // stopped by you: the queue waits with the issue first. Taken off, nothing is left to wait: the queue is not paused,
    // and the issue put in it again starts by itself (it waited there for Go on)
    fake.issue.fields.description += '\nOne more thing.';
    await svc.call('jira.list', { refresh: true });
    // (how far a run came before its Stop is not the same on every machine: its model does not answer until then, and
    // the issue is as it was before for the tests after this one)
    const before = readFileSync(join(home, 'jira-state.json'), 'utf8');
    let free = () => {};
    const gate = new Promise<void>((r) => (free = r));
    jiraScript = () => ({ content: '', after: gate }) as MockReply;
    for (const time of ['first', 'second']) {
      await svc.call('jira.queue.add', { key: 'ABC-7' });
      await until(async () => ((await svc.call('jira.list')) as { busy: boolean }).busy, 10_000, `the queued run, the ${time} time`);
      await svc.call('jira.stop');
      q = await until(async () => {
        const x = (await svc.call('jira.queue')) as Q;
        return x.paused && !x.running ? x : undefined;
      }, 60_000, 'the stop');
      assert.deepEqual(q.items.map((i) => [i.key, i.state]), [['ABC-7', 'paused']]);
      q = (await svc.call('jira.queue.remove', { key: 'ABC-7' })) as Q;
      assert.deepEqual([q.paused, q.items], [false, []]);
    }
    free();
    jiraScript = undefined;
    writeFileSync(join(home, 'jira-state.json'), before);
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
    assert.match(JSON.stringify(issue.log), /request: Also clamp NaN to min/, 'the note itself, not the sentence the agent gets with it');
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
    // (the place chosen for it stays, as in the app)
    const { choices } = JSON.parse(readFileSync(join(home, 'jira-state.json'), 'utf8'));
    for (const [st, state, detail] of states) {
      writeFileSync(join(home, 'jira-state.json'), JSON.stringify({ issues: { 'ABC-7': { hash, at: new Date().toISOString(), ...st } }, choices }));
      const l = (await svc.call('jira.list')) as { issues: Array<{ state: string; detail: string }> };
      assert.equal(l.issues[0].state, state);
      assert.match(l.issues[0].detail, detail);
    }
    fake.issue.fields.comment.comments.push({ id: '500', body: '@kurultay also add a test' });
    writeFileSync(join(home, 'jira-state.json'), JSON.stringify({ issues: { 'ABC-7': { hash, at: new Date().toISOString(), status: 'merge-request', lastComment: '100' } }, choices }));
    const asked = (await svc.call('jira.list', { refresh: true })) as { issues: Array<{ state: string; detail: string }> };
    assert.deepEqual([asked.issues[0].state, asked.issues[0].detail], ['waiting', 'new comment with @kurultay']);
  });

  it('lists, writes, imports and deletes skills', async () => {
    await svc.call('projects.add', { path: project });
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
    assert.deepEqual(cleaned.removed.filter((f) => !f.endsWith('.json') && !f.includes('agent-homes')).slice(0, 3), [copy.local.tree, copy.local.clone, copy.local.project]);
    // the agents' own folder for the work tree (kept outside it) goes too
    assert.ok(cleaned.removed.includes(join(home, 'agent-homes', projectSlug(copy.local.tree))), cleaned.removed.join(', '));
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

  it('a Jira run asks nobody: the agent\'s question is answered by Kurultay, its commands run, its own commits go into the merge request, named the Conventional Commits way', async () => {
    const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
    const answers: string[] = [];
    jiraScript = (step, last) => {
      if (step > 0) answers.push(last);
      return [
        call('ask_user', { question: 'Should clamp swap min and max?' }),
        call('write_file', { path: 'src/mathutil.js', content: '// math utilities\nexport function clamp(value, min, max) {\n  return Math.min(Math.max(value, min), max);\n}\n' }),
        call('run_command', { command: 'git -c user.name=agent -c user.email=agent@x add -A && git -c user.name=agent -c user.email=agent@x commit -qm "agent: clamp"' }),
        call('write_file', { path: 'NOTES.md', content: 'left for Kurultay to commit\n' }),
      ][step] ?? { content: 'Done. I assumed min <= max.' };
    };
    const mrsBefore = fake.mrs.length;
    try {
      await svc.call('jira.run', { key: 'ABC-7', source: place });
      const done = await until(async () => {
        const l = (await svc.call('jira.list')) as { busy: boolean; issues: Array<{ key: string; state: string }> };
        return !l.busy ? l : undefined;
      }, 180_000, 'the Jira work');
      const issue = (await svc.call('jira.issue', { key: 'ABC-7' })) as { log: WorkLogSnapshot };
      const lines = issue.log.stages.flatMap((x) => x.lines.map((l) => `${l.k} ${l.what}`));
      assert.deepEqual(done.issues.map((i) => [i.key, i.state]), [['ABC-7', 'mr']], lines.join(' | '));
      assert.equal(answers[0], 'the user said no', 'the question was refused by Kurultay – nobody was asked');
      assert.ok(answers[2] !== undefined && !/refused/.test(answers[2]), 'the command ran without asking');
      assert.ok(lines.some((l) => /^info the agent committed 1 time on the branch \(src\/mathutil\.js\) – kept; 1 commit message renamed the Conventional Commits way$/.test(l)), lines.join(' | '));
      assert.equal(fake.mrs.length, mrsBefore + 1);
      const tree = ((await svc.call('jira.issue', { key: 'ABC-7' })) as { local?: { tree?: string } }).local!.tree!;
      const log = execFileSync('git', ['log', '--format=%s', '-3'], { cwd: tree, encoding: 'utf8' }).trim().split('\n');
      assert.equal(log[1], 'feat(agent): clamp', 'the agent\'s commit stays on the branch, its header named the Conventional Commits way');
      assert.match(execFileSync('git', ['log', '-1', '--format=%B', 'HEAD~1'], { cwd: tree, encoding: 'utf8' }), /\n\nRefs: ABC-7\s*$/, 'the issue key in its body');
      assert.equal(execFileSync('git', ['log', '-1', '--format=%an', 'HEAD~1'], { cwd: tree, encoding: 'utf8' }).trim(), 'agent', 'its author kept');
      assert.deepEqual(execFileSync('git', ['show', '--name-only', '--format=', 'HEAD~1'], { cwd: tree, encoding: 'utf8' }).trim().split('\n'), ['src/mathutil.js']);
      assert.match(log[0], /^feat: /, 'what it left is Kurultay\'s commit on top');
      // what the agent was told: nobody is watching, the branch is not its to change
      const told = mock.log.filter((x) => (x.body.messages as Array<{ content: string }>)[0]?.content === 'You are the test agent.').map((x) => JSON.stringify(x.body.messages)).join('\n');
      assert.match(told, /Nobody is watching this work: do not ask questions/);
      assert.match(told, /do not create, switch or delete branches/);
      assert.match(told, /You may commit on this branch – name each commit the Conventional Commits way/);
    } finally {
      jiraScript = undefined;
    }
  });

  it('an agent that leaves the issue\'s branch: nothing is committed or pushed, the issue fails and says why', async () => {
    fake.issue.fields.description += '\nAnd once more.';
    jiraScript = (step) => [{ content: '', toolCall: { name: 'run_command', args: { command: 'git checkout -q -b agent-own-branch' } } } as MockReply][step] ?? { content: 'done' };
    const mrsBefore = fake.mrs.length;
    try {
      // this run on another agent than the settings' one
      await assert.rejects(svc.call('jira.run', { key: 'ABC-7', agent: 'openhands' }), /no such agent: openhands/);
      await svc.call('jira.run', { key: 'ABC-7', source: place, agent: 'qwen' });
      const done = await until(async () => {
        const l = (await svc.call('jira.list')) as { busy: boolean; issues: Array<{ key: string; state: string }> };
        return !l.busy ? l : undefined;
      }, 180_000, 'the Jira work');
      assert.match(JSON.stringify(((await svc.call('jira.issue', { key: 'ABC-7' })) as { log?: unknown }).log), /Test agent \(Qwen Code\) 1\.0\.0 works on it/);
      assert.deepEqual(done.issues.map((i) => [i.key, i.state]), [['ABC-7', 'failed']]);
      assert.equal(fake.mrs.length, mrsBefore, 'no merge request');
      // the reason in the app, nothing on the issue
      const commentsNow = fake.comments.length;
      assert.match(JSON.stringify(await svc.call('jira.issue', { key: 'ABC-7' })), /the agent left the branch kurultay\/ABC-7[\w-]* for agent-own-branch/);
      assert.ok(!fake.comments.some((c) => /the agent left the branch/.test(c)), 'not written on the issue');
      assert.equal(fake.comments.length, commentsNow);
    } finally {
      jiraScript = undefined;
    }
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
    // no model measured yet (an earlier test measured them: the app would leave those alone)
    const checks = join(home, 'checks.json');
    if (existsSync(checks)) writeFileSync(checks, JSON.stringify({ ...JSON.parse(readFileSync(checks, 'utf8')), models: undefined }));
    await svc.startupChecks();
    const after = (await svc.call('settings.get')) as typeof before;
    for (const k of ['jira', 'gitlab', 'models']) assert.ok(after.checks[k] && after.checks[k]!.at !== before.checks[k]?.at, k);
    await new DesktopService().startupChecks();
    // both mock models for the project sessions
    const cfgFile = join(home, 'config.json');
    const raw = JSON.parse(readFileSync(cfgFile, 'utf8'));
    raw.models = ['mock-coder-strong', 'mock-coder-weak'];
    writeFileSync(cfgFile, JSON.stringify(raw));
    // measured as the app does when it opens: what each model can do (the weak one calls no tools)
    await svc.call('test.models', { kind: 'quick' });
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
    assert.ok(stage(s.turns[0].log, 'project').lines.some((l) => l.k === 'model' && /^mock-coder-weak \(your choice\) cannot work with an agent/.test(l.what)));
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

  it('gives a project session the model the Jira work runs on: works share a model, the session does not wait', async () => {
    // what the models can do, as the app's quick test found (the test before left other rows)
    await svc.call('test.models', { kind: 'quick' });
    hold('mock-coder-strong');
    try {
      // the Jira work's model is still told (status and the picker), only as information
      const st = (await svc.call('status.get')) as { jiraModel: string; jiraKey: string; models: Array<{ name: string; jira?: string }> };
      assert.deepEqual([st.jiraModel, st.jiraKey], ['mock-coder-strong', 'ABC-1']);
      assert.equal(st.models.find((m) => m.name === 'mock-coder-strong')?.jira, 'ABC-1');
      const list = (await svc.call('models.list')) as { models: Array<{ name: string; jira?: string }> };
      assert.equal(list.models.find((m) => m.name === 'mock-coder-strong')?.jira, 'ABC-1');
      // chosen for a session while the Jira work runs on it: allowed, and the session works on it at once
      const other = new DesktopService();
      (other as unknown as Internal).jira = (svc as unknown as Internal).jira;
      const chosen = (await other.call('sessions.start', { project, text: 'Where is clamp?', mode: 'question', model: 'mock-coder-strong' })) as { id: string };
      const get = (id: string) => other.call('sessions.get', { id }) as Promise<SessionData & { running: boolean; turns: Array<SessionData['turns'][number] & { log: WorkLogSnapshot }> }>;
      const done1 = await until(async () => { const x = await get(chosen.id); return !x.running ? x : undefined; }, 60_000, 'the answer on the Jira model');
      assert.equal(done1.turns[0].model, 'mock-coder-strong');
      const lines1 = stage(done1.turns[0].log, 'project').lines;
      assert.ok(!lines1.some((l) => l.k === 'wait'), lines1.map((l) => l.what).join(' | '));
      assert.ok(lines1.some((l) => l.k === 'model' && l.what === 'works on mock-coder-strong (your choice)'), lines1.map((l) => l.what).join(' | '));
      // Auto: the only model an agent can use is the Jira work's – the session takes it, no wait
      const auto = (await other.call('sessions.start', { project, text: 'Where is clamp?', mode: 'question' })) as { id: string };
      await other.call('sessions.setModel', { id: auto.id, model: 'mock-coder-strong' });
      await other.call('sessions.setModel', { id: auto.id, model: '' });
      const done2 = await until(async () => { const x = await get(auto.id); return !x.running ? x : undefined; }, 60_000, 'the Auto answer');
      assert.equal(done2.turns[0].model, 'mock-coder-strong');
      assert.ok(!stage(done2.turns[0].log, 'project').lines.some((l) => l.k === 'wait'));
      // a model chosen that an agent cannot use: said, and the work goes on with one that can
      const { id } = (await other.call('sessions.start', { project, text: 'Where is clamp?', model: 'mock-coder-weak' })) as { id: string };
      const weak = await until(async () => { const x = await get(id); return !x.running ? x : undefined; }, 60_000, 'the answer');
      assert.ok(weak.turns[0].log.stages[0].lines.some((l) => l.k === 'model' && l.what === 'mock-coder-weak (your choice) cannot work with an agent – it does not call tools natively; mock-coder-strong works on it'), weak.turns[0].log.stages[0].lines.map((l) => l.what).join(' | '));
      (other as unknown as Internal).jira = undefined;
      await other.dispose();
    } finally {
      hold(undefined);
    }
  });

  it('counts the requests of every run per model', async () => {
    type Track = { track: (o: string, l: string, k: string) => (e: { type: string; source?: string; ts: number }) => void; endUsage: (o: string) => void };
    const t = svc as unknown as Track;
    // the speed the bar measures against: the quick test's
    await svc.call('test.models', { kind: 'quick' });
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
    const peaks = (JSON.parse(readFileSync(join(home, 'checks.json'), 'utf8')) as { speedPeaks?: Record<string, number> }).speedPeaks ?? {};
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
