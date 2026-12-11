import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { projectSlug } from '../../src/config.js';
import { DesktopService, type SessionData } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import { DEFAULT_MOCK_MODELS, startMockServer, type MockServerHandle } from '../../src/mock/server.js';
import { CLAMP_PROJECT, tmpProject } from '../helpers.js';

/**
 * A project session is one conversation (Qwen Code): every message goes on from the ones before,
 * the agent decides from it whether to answer, plan or change – and what is done once for a
 * project is not done before every message: the analysis (git says whether the project changed
 * since it), the comparison with the remote, the submodules, the measurement of new models.
 */

const home = tmpProject({}, { prefix: 'k-desktop-conv-home-' });
process.env.KURULTAY_HOME = home;

type Session = SessionData & { running: boolean; turns: Array<SessionData['turns'][number] & { log: WorkLogSnapshot }> };
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const steps = (t: { log: WorkLogSnapshot }) => t.log.stages.flatMap((s) => s.lines);
const what = (t: { log: WorkLogSnapshot }) => steps(t).map((l) => `${l.k} ${l.what}`).join(' | ');

describe('desktop: a session is a conversation, and the project is made ready once', () => {
  let mock: MockServerHandle;
  const services: DesktopService[] = [];
  const app = () => {
    const s = new DesktopService({ heartbeatMs: 20, quietMs: 60_000 });
    services.push(s);
    return s;
  };
  let server = '';
  let proj = '';

  before(async () => {
    mock = await startMockServer(DEFAULT_MOCK_MODELS);
    writeFileSync(join(home, 'config.json'), JSON.stringify({ baseUrl: mock.url, endpointName: 'main', models: ['mock-coder-strong'], skills: { includeUser: false } }));
    // the project is a clone of a "server" repository: the branch can be compared with it
    server = tmpProject({}, { prefix: 'k-desktop-conv-server-' });
    g(server, 'init', '-q', '--bare', '-b', 'dev');
    const seed = tmpProject({ ...CLAMP_PROJECT, 'kurultay.config.json': JSON.stringify({ verify: { test: 'node test.js' } }) }, { prefix: 'k-desktop-conv-seed-' });
    g(seed, 'init', '-q', '-b', 'dev');
    g(seed, 'add', '.');
    g(seed, 'commit', '-qm', 'one');
    g(seed, 'remote', 'add', 'origin', server);
    g(seed, 'push', '-q', '-u', 'origin', 'dev');
    proj = tmpProject({}, { prefix: 'k-desktop-conv-proj-' });
    g(proj, 'clone', '-q', server, '.');
  });
  after(async () => {
    for (const s of services) await s.dispose();
    await mock?.close();
  });

  const ended = (svc: DesktopService, id: string, n: number) =>
    until(async () => {
      const s = (await svc.call('sessions.get', { id })) as Session;
      return !s.running && s.turns.length === n ? s : undefined;
    }, 120_000, `turn ${n}`);

  it('the first message of the app analyses the project and compares the branch; the next ones go on at once', async () => {
    const svc = app();
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const one = await ended(svc, id, 1);
    const t1 = one.turns[0];
    assert.match(what(t1), /analysis analysis: 3 files \(3 new\)/, what(t1));
    assert.match(what(t1), /git: fetching origin\/dev to compare the branch dev with it/);
    assert.match(what(t1), /measuring 1 new model once: mock-coder-strong/);
    assert.match(t1.answer ?? '', /clamp is defined in src\/mathutil\.js/);
    // the next message: no analysis, no fetch, no measuring – the agent starts on the message
    await svc.call('sessions.send', { id, text: 'Implement clamp in src/mathutil.js' });
    const two = await ended(svc, id, 2);
    const t2 = two.turns[1];
    assert.ok(!steps(t2).some((l) => l.k === 'analysis' || /^git: |measuring/.test(l.what)), what(t2));
    assert.match(readFileSync(join(proj, 'src/mathutil.js'), 'utf8'), /Math\.min/);
    // the sidebar's work list: the project's branch, what each session left; the Session card: how full the context was
    const listed = ((await svc.call('projects.list', {})) as Array<{ path: string; branch?: string; sessions: Array<{ id: string; tag?: string }> }>).find((x) => x.path === proj)!;
    assert.equal(listed.branch, 'dev');
    assert.equal(listed.sessions.find((x) => x.id === id)!.tag, '+1 −1');
    const ctx = two.turns[1].context;
    assert.ok(ctx && ctx.used > 0 && ctx.window >= ctx.used, JSON.stringify(ctx));
    // a new session of the same project in the same run of the app: ready too
    const other = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const three = await ended(svc, other.id, 1);
    assert.ok(!steps(three.turns[0]).some((l) => l.k === 'analysis' || /^git: /.test(l.what)), what(three.turns[0]));
    // the index knows what the agent changed, without a scan: the summary waits for the next analysis
    const index = JSON.parse(readFileSync(join(home, 'projects', projectSlug(proj), 'index', 'index.json'), 'utf8')) as { files: Array<{ path: string; hash: string; summaryHash?: string }> };
    const math = index.files.find((f) => f.path === 'src/mathutil.js')!;
    assert.notEqual(math.hash, math.summaryHash, 'read again after the change; summarised again by the next analysis');
  });

  it('the app starts again: git says the project changed since its analysis – only that is read again; unchanged, nothing is', async () => {
    const svc = app();
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const one = await ended(svc, id, 1);
    // the agent's change of the run before: the analysis is brought up to date for it
    // (the index already has the changed file – the agent's turn put it there – only its summary is renewed)
    assert.match(what(one.turns[0]), /analysis analysis: 3 files – the analysis updated: 1 file summarised again/, what(one.turns[0]));
    await svc.dispose();
    // started once more, nothing changed in between: the analysis is used as it is
    const svc2 = app();
    const s2 = (await svc2.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const two = await ended(svc2, s2.id, 1);
    assert.match(what(two.turns[0]), /analysis the project is as it was at its last analysis \(git\) – nothing to read again/);
    assert.ok(!/files summarised|index: /.test(what(two.turns[0])), what(two.turns[0]));
    // a file of the user's, changed while the app was closed
    await svc2.dispose();
    writeFileSync(join(proj, 'NOTES.md'), '# notes\n');
    const svc3 = app();
    const s3 = (await svc3.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const three = await ended(svc3, s3.id, 1);
    assert.match(what(three.turns[0]), /analysis analysis: 4 files \(1 new\)/, what(three.turns[0]));
  });

  it('the branch is compared with its remote again after a while (not before every message)', async () => {
    const svc = new DesktopService({ heartbeatMs: 20, quietMs: 60_000, upstreamEveryMs: 200 });
    services.push(svc);
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const one = await ended(svc, id, 1);
    assert.match(what(one.turns[0]), /git: fetching origin\/dev/);
    await svc.call('sessions.send', { id, text: 'Where is clamp defined?' });
    const two = await ended(svc, id, 2);
    // the second message came within the time: not compared
    if (Date.now() - Date.parse(two.turns[1].at) < 150) assert.ok(!/git: fetching/.test(what(two.turns[1])));
    await new Promise((r) => setTimeout(r, 300));
    await svc.call('sessions.send', { id, text: 'Where is clamp defined?' });
    const three = await ended(svc, id, 3);
    assert.match(what(three.turns[2]), /git: fetching origin\/dev/, 'after the time it is compared again');
    assert.ok(!/analysis/.test(three.turns[2].log.stages[0].lines.map((l) => l.k).join(' ')), 'the analysis is not');
  });

  it('a session of an earlier version (no conversation kept) tells its turns once; the conversation goes on from there – and leaves with the session', async () => {
    // a session as an earlier version kept it: its turns, no conversation
    mkdirSync(join(home, 'sessions'), { recursive: true });
    writeFileSync(
      join(home, 'sessions', 'old-one.json'),
      JSON.stringify({ id: 'old-one', project: proj, title: 'old', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', status: 'done', turns: [{ id: 't1', text: 'Plan the clamp change', mode: 'plan', at: '2026-12-01T10:00:00.000Z', answer: '## Steps\n1. use Math.min', log: { kind: 'session', startedAt: 0, stages: [] }, todos: [], result: { status: 'planned', files: [] } }] }),
    );
    const again = app();
    const before = mock.log.length;
    await again.call('sessions.send', { id: 'old-one', text: 'Where is clamp defined?' });
    await ended(again, 'old-one', 2);
    const sent = mock.log.slice(before).map((e) => JSON.stringify(e.body.messages)).join('\n');
    assert.match(sent, /Earlier in this session:\\n## 1\. Plan: Plan the clamp change/);
    const chat = join(home, 'projects', projectSlug(proj), 'sessions', 'chat-old-one.json');
    assert.ok(existsSync(chat), 'from now on the conversation is kept');
    // the next message goes on from the conversation – the old turns are not told again
    const before2 = mock.log.length;
    await again.call('sessions.send', { id: 'old-one', text: 'And where is it tested?' });
    await ended(again, 'old-one', 3);
    const last = mock.log.slice(before2).find((e) => JSON.stringify(e.body.messages).includes('And where is it tested?'))!;
    const userMsgs = (last.body.messages as Array<{ role: string; content: string }>).filter((m) => m.role === 'user').map((m) => m.content);
    assert.equal(userMsgs.filter((m) => m.includes('Earlier in this session')).length, 1, 'the old turns once, in the first message');
    assert.equal(userMsgs.at(-1), 'And where is it tested?');
    await again.call('sessions.remove', { id: 'old-one' });
    assert.ok(!existsSync(chat), 'the conversation leaves with the session');
  });
});
