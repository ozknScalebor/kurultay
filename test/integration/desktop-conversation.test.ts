import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { WorkLogSnapshot } from '../../src/desktop/worklog.js';
import { desktopAgentKit, git, say, told, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { CLAMP_PROJECT, tmpProject } from '../helpers.js';

/**
 * A project session is one conversation with its bundled agent: every message goes on in the agent's
 * own session (it keeps the history; after a restart Kurultay resumes that session), the agent works
 * out from the message whether to answer, plan or change. What is done once for a project is not
 * done before every message: the comparison with the remote and the submodules. No analysis or
 * index of Kurultay's own: that is the agent's business now.
 */

const steps = (t: { log: WorkLogSnapshot }) => t.log.stages.flatMap((s) => s.lines);
const what = (t: { log: WorkLogSnapshot }) => steps(t).map((l) => `${l.k} ${l.what}`).join(' | ');

describe('desktop: a session is a conversation with its agent, and the project is made ready once', () => {
  let kit: DesktopAgentKit;
  let proj = '';

  before(async () => {
    kit = await desktopAgentKit('k-desktop-conv');
    // the project is a clone of a "server" repository: the branch can be compared with it
    const server = tmpProject({}, { prefix: 'k-desktop-conv-server-' });
    git(server, 'init', '-q', '--bare', '-b', 'dev');
    const seed = tmpProject(CLAMP_PROJECT, { prefix: 'k-desktop-conv-seed-' });
    git(seed, 'init', '-q', '-b', 'dev');
    git(seed, 'add', '.');
    git(seed, 'commit', '-qm', 'one');
    git(seed, 'remote', 'add', 'origin', server);
    git(seed, 'push', '-q', '-u', 'origin', 'dev');
    proj = tmpProject({}, { prefix: 'k-desktop-conv-proj-' });
    git(proj, 'clone', '-q', server, '.');
  });
  after(async () => kit?.close());

  const ended = (svc: DesktopService, id: string, n: number) => until(async () => {
    const s = await kit.session(svc, id);
    return !s.running && s.turns.length === n ? s : undefined;
  }, 120_000, `turn ${n}`);
  const userMsgs = () => kit.turns.at(-1)!.messages.filter((m) => m.role === 'user').map((m) => String(m.content));

  it('the first message compares the branch and starts the agent; the next ones go on in the same agent session at once', async () => {
    const svc = kit.service({ quietMs: 60_000 });
    kit.script = ({ user, step }) => (/Where is clamp/.test(user) ? say('clamp is defined in src/mathutil.js') : /Implement clamp/.test(user) ? [write('src/mathutil.js', 'export function clamp(v, a, b) { return Math.min(Math.max(v, a), b); }\n')][step] : undefined);
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const one = await ended(svc, id, 1);
    const t1 = one.turns[0];
    assert.match(what(t1), /git: fetching origin\/dev to compare the branch dev with it/);
    assert.match(what(t1), /model Test agent \(OpenCode\) 1\.0\.0 works on it/, 'OpenCode is the default agent');
    assert.ok(!steps(t1).some((l) => l.k === 'analysis'), 'no analysis of Kurultay\'s own');
    assert.equal(t1.answer, 'clamp is defined in src/mathutil.js');
    assert.equal(t1.model, 'm1');
    assert.equal(one.agent?.id, 'opencode');
    assert.ok(one.agent?.sessionId, 'the agent\'s own session is kept with the session');
    // the next message: no fetch – the agent goes on with the conversation it has
    await svc.call('sessions.send', { id, text: 'Implement clamp in src/mathutil.js' });
    const two = await ended(svc, id, 2);
    const t2 = two.turns[1];
    assert.ok(!steps(t2).some((l) => /^git: /.test(l.what)), what(t2));
    assert.match(readFileSync(join(proj, 'src/mathutil.js'), 'utf8'), /Math\.min/);
    assert.deepEqual(userMsgs(), [`${told(proj)}Where is clamp defined?`, 'Implement clamp in src/mathutil.js'], 'the agent sent the whole conversation itself');
    assert.equal(two.agent?.sessionId, one.agent?.sessionId);
    // the sidebar's work list: the project's branch, what each session left; the Session card: how full the context was
    const listed = ((await svc.call('projects.list', {})) as Array<{ path: string; branch?: string; sessions: Array<{ id: string; tag?: string }> }>).find((x) => x.path === proj)!;
    assert.equal(listed.branch, 'dev');
    assert.match(listed.sessions.find((x) => x.id === id)!.tag ?? '', /^\+\d+ −\d+$/);
    const ctx = t2.context;
    assert.ok(ctx && ctx.used > 0 && ctx.window >= ctx.used, JSON.stringify(ctx));
    // a new session of the same project in the same run of the app: the project is ready too
    const other = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const three = await ended(svc, other.id, 1);
    assert.ok(!steps(three.turns[0]).some((l) => /^git: /.test(l.what)), what(three.turns[0]));
    assert.notEqual(three.agent?.sessionId, one.agent?.sessionId, 'its own agent session');
    assert.deepEqual(userMsgs(), [`${told(proj)}Where is clamp defined?`]);
  });

  it('the app starts again: the agent\'s session is resumed – it remembers the conversation', async () => {
    const svc = kit.service({ quietMs: 60_000 });
    kit.script = ({ user }) => say(/second/.test(user) ? 'second answer' : 'first answer');
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'The first question' })) as { id: string };
    const one = await ended(svc, id, 1);
    await svc.dispose();
    const again = kit.service({ quietMs: 60_000 });
    await again.call('sessions.send', { id, text: 'The second question' });
    const two = await ended(again, id, 2);
    assert.equal(two.turns[1].answer, 'second answer');
    assert.equal(two.agent?.sessionId, one.agent?.sessionId, 'the same agent session, resumed');
    assert.deepEqual(userMsgs(), [`${told(proj)}The first question`, 'The second question']);
  });

  it('the branch is compared with its remote again after a while (not before every message)', async () => {
    const svc = kit.service({ quietMs: 60_000, upstreamEveryMs: 60_000 });
    kit.script = () => say('ok');
    const { id } = (await svc.call('sessions.start', { project: proj, text: 'Where is clamp defined?' })) as { id: string };
    const one = await ended(svc, id, 1);
    assert.match(what(one.turns[0]), /git: fetching origin\/dev/);
    await svc.call('sessions.send', { id, text: 'Where is clamp defined?' });
    const two = await ended(svc, id, 2);
    assert.ok(!/git: fetching/.test(what(two.turns[1])), 'not before every message');
    // the time passes (made short here, not waited for)
    (svc as unknown as { opts: { upstreamEveryMs: number } }).opts.upstreamEveryMs = 1;
    await new Promise((r) => setTimeout(r, 20));
    await svc.call('sessions.send', { id, text: 'Where is clamp defined?' });
    const three = await ended(svc, id, 3);
    assert.match(what(three.turns[2]), /git: fetching origin\/dev/, 'after the time it is compared again');
  });

  it('a session of an earlier version (no agent session) tells its turns once; the conversation goes on in the agent from there', async () => {
    mkdirSync(join(kit.home, 'sessions'), { recursive: true });
    writeFileSync(
      join(kit.home, 'sessions', 'old-one.json'),
      JSON.stringify({ id: 'old-one', project: proj, title: 'old', createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', status: 'done', turns: [{ id: 't1', text: 'Plan the clamp change', mode: 'plan', at: '2026-12-01T10:00:00.000Z', answer: '## Steps\n1. use Math.min', log: { kind: 'session', startedAt: 0, stages: [] }, todos: [], result: { status: 'planned', files: [] } }] }),
    );
    const again = kit.service({ quietMs: 60_000 });
    kit.script = () => say('ok');
    await again.call('sessions.send', { id: 'old-one', text: 'Where is clamp defined?' });
    await ended(again, 'old-one', 2);
    const first = userMsgs();
    assert.equal(first.length, 1);
    assert.match(first[0], /Earlier in this session:\n## 1\. Plan: Plan the clamp change/);
    assert.match(first[0], /Where is clamp defined\?$/);
    await again.call('sessions.send', { id: 'old-one', text: 'And where is it tested?' });
    await ended(again, 'old-one', 3);
    const next = userMsgs();
    assert.equal(next.filter((m) => m.includes('Earlier in this session')).length, 1, 'the old turns once, in the first message');
    assert.equal(next.at(-1), 'And where is it tested?');
    const s = (await again.call('sessions.get', { id: 'old-one' })) as Session;
    assert.ok(s.agent?.sessionId);
  });
});
