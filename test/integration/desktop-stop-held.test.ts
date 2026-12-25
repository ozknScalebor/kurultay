import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, afterEach, before, describe, it } from 'node:test';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockReply } from '../../src/mock/server.js';
import { desktopAgentKit, git, nodeCmd, runCmd, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';
import { lasting } from '../../src/util/git-process.js';
import { slowGit } from '../slow-git.js';
import { TREE_WAIT } from '../helpers.js';

/**
 * What comes after a Stop: the message the agent never read is not lost, nothing touches the folder while the stopped
 * turn is still compared, and Discard says what it cannot put back.
 */
const STOP_MS = 700;
const posix = process.platform !== 'win32';
const lines = (s: Session, turn = -1) => (s.turns.at(turn)?.log.stages ?? []).flatMap((x) => x.lines).map((l) => l.what);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('After Stop in a session', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  let slow: ReturnType<typeof slowGit> | undefined;
  before(async () => {
    kit = await desktopAgentKit('k-desktop-stop-held');
    svc = kit.service({ agentStopMs: STOP_MS, compareSayMs: 200, agentIdleMs: 300 });
    if (posix) slow = slowGit();
  });
  afterEach(() => {
    slow?.free();
    delete process.env.TEST_AGENT_DEAF;
  });
  after(async () => {
    slow?.close();
    await kit?.close();
  });
  type View = Session & { unsent?: string };
  const start = async (project: string, text: string) => ((await svc.call('sessions.start', { project, text })) as { id: string }).id;
  const view = (id: string) => kit.session(svc, id) as Promise<View>;
  const stopped = async (id: string, within: number) => {
    const t0 = Date.now();
    await svc.call('sessions.stop', { id });
    const s = await until(async () => { const x = await view(id); return x.running ? undefined : x; }, 30_000, 'the end of the stopped turn');
    assert.ok(Date.now() - t0 < within, `ended ${Date.now() - t0} ms after Stop`);
    return s;
  };
  const held = () => { let open = () => {}; const p = new Promise<void>((r) => (open = r)); return { open, gate: p, reply: (content: string): MockReply => ({ content, after: p }) }; };
  /** what the person said, as the agent has it */
  const heard = () => kit.turns.at(-1)!.messages.filter((m) => m.role === 'user').map((m) => String(m.content));

  it('git does not come back with the old text of a file the agent wrote (its encoding is looked at after each edit): Stop ends the turn all the same, and the list of changes follows', { skip: !posix, timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const more = held();
    kit.script = ({ step }) => [write('a.txt', 'changed\n'), more.reply('done')][step];
    slow!.hold('cat-file');
    const id = await start(root, 'first');
    await until(() => slow!.waits(), 30_000, 'git');
    more.open();
    await wait(300);
    const s = await stopped(id, STOP_MS + 1500);
    assert.deepEqual([s.status, s.turns[0]!.result?.comparing], ['stopped', true]);
    slow!.free();
    const s2 = await until(async () => { const x = await view(id); return x.turns[0]!.result?.comparing ? undefined : x; }, 20_000, 'the list');
    assert.deepEqual(s2.turns[0]!.result?.files.map((f) => f.path), ['a.txt']);
    await svc.call('sessions.discard', { id, mode: 'keep' });
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a\n');
  });

  it('while a stopped turn is still compared nothing else changes the folder: no Discard of an earlier turn, no other branch – what it changed is its own', { skip: !posix, timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    git(root, 'branch', 'other');
    const more = held();
    kit.script = ({ user, step }) => (user.endsWith('second') ? [write('b.txt', 'two\n'), more.reply('done')][step] : [write('a.txt', 'one\n'), say('ok')][step]);
    const id = await start(root, 'first');
    await kit.ended(svc, id);
    await svc.call('sessions.send', { id, text: 'second' });
    await until(() => readFileSync(join(root, 'b.txt'), 'utf8') === 'two\n', 30_000, 'the change');
    slow!.hold('write-tree');
    assert.equal((await stopped(id, STOP_MS + 1500)).turns[1]!.result?.comparing, true);
    const still = /^Error: what the stopped turn changed in this folder is still being compared – try again in a moment$/;
    await assert.rejects(svc.call('sessions.discard', { id, mode: 'keep' }), still);
    await assert.rejects(svc.call('git.stage', { project: root, files: ['a.txt'], on: true }), still);
    const moved = (await svc.call('git.checkout', { project: root, branch: 'other' }).catch((e: Error) => ({ ok: false, error: e.message }))) as { ok?: boolean; error?: string };
    assert.match(moved.error ?? '', /still being compared – try again in a moment/);
    assert.equal(git(root, 'symbolic-ref', '--short', 'HEAD').trim() === 'other', false);
    slow!.free();
    const s = await until(async () => { const x = await view(id); return x.turns[1]!.result?.comparing ? undefined : x; }, 20_000, 'the list');
    assert.deepEqual(s.turns.map((t) => t.result?.files.map((f) => f.path)), [['a.txt'], ['b.txt']]);
    // one press each, the newest first
    await svc.call('sessions.discard', { id, mode: 'keep' });
    assert.deepEqual([readFileSync(join(root, 'a.txt'), 'utf8'), readFileSync(join(root, 'b.txt'), 'utf8')], ['one\n', 'b\n']);
    await svc.call('sessions.discard', { id, mode: 'keep' });
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'a\n');
  });

  it('a message stopped before the agent had it: the agent hears it with the next one – once, and not as something to do', { skip: !posix, timeout: 90_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user }) => say(`ok: ${user.split('\n').at(-1)}`);
    const id = await start(root, 'hello');
    await kit.ended(svc, id);
    // stopped while the folder is recorded
    slow!.hold('write-tree');
    await svc.call('sessions.send', { id, text: 'rename Foo to Bar' });
    await until(() => slow!.waits(), 20_000, 'git');
    await wait(500);
    await stopped(id, 1500);
    slow!.free();
    await svc.call('sessions.send', { id, text: 'go on' });
    let s = await kit.ended(svc, id);
    assert.equal(s.turns.at(-1)!.answer, 'ok: go on');
    assert.match(heard().at(-1)!, /the person had written this and stopped it before it reached you – you do not know it yet, and nothing of it is done:\s+rename Foo to Bar/);
    await svc.call('sessions.send', { id, text: 'and now?' });
    s = await kit.ended(svc, id);
    assert.doesNotMatch(heard().at(-1)!, /rename Foo/);
    // the agent hangs before it reads it, and is ended
    await wait(1000);
    process.env.TEST_AGENT_DEAF = 'session/prompt';
    await svc.call('sessions.send', { id, text: 'delete the old API' });
    await until(async () => lines(await view(id)).some((l) => /^starting |^Test agent .* works on it/.test(l)), 20_000, 'the start');
    await wait(2000);
    delete process.env.TEST_AGENT_DEAF;
    s = await stopped(id, STOP_MS + 5000 + TREE_WAIT);
    assert.equal(s.turns.at(-1)!.result?.status, 'stopped');
    await svc.call('sessions.send', { id, text: 'go on, please' });
    s = await kit.ended(svc, id);
    assert.equal(s.turns.at(-1)!.answer, 'ok: go on, please');
    assert.match(heard().at(-1)!, /nothing of it is done:\s+delete the old API/);
    // it had read it (the model was asked with it) and hangs before it says a word: it is not told a second time
    await wait(1000);
    process.env.TEST_AGENT_DEAF = 'model';
    await svc.call('sessions.send', { id, text: 'remove the third step' });
    await until(() => heard().at(-1)!.endsWith('remove the third step') || undefined, 20_000, 'the model');
    await wait(500);
    delete process.env.TEST_AGENT_DEAF;
    await stopped(id, STOP_MS + 5000 + TREE_WAIT);
    await svc.call('sessions.send', { id, text: 'so?' });
    s = await kit.ended(svc, id);
    assert.equal(s.turns.at(-1)!.answer, 'ok: so?');
    assert.deepEqual([heard().at(-1), heard().filter((m) => m.includes('remove the third step')).length], ['so?', 1]);
  });

  it('what was written and is not sent stays in the box when the app closes and opens', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const app = kit.service({ agentStopMs: STOP_MS });
    kit.script = () => ({ toolCall: { name: 'hang', args: {} } });
    const { id } = (await app.call('sessions.start', { project: root, text: 'go' })) as { id: string };
    await until(async () => (await kit.session(app, id)).turns[0]!.log.stages.some((x) => x.lines.some((l) => /task/.test(l.what))), 30_000, 'the step');
    await app.call('sessions.send', { id, text: 'and then this' });
    await app.call('sessions.stop', { id });
    await until(async () => !(await kit.session(app, id)).running, 20_000, 'the end');
    assert.equal(((await kit.session(app, id)) as View).unsent, 'and then this');
    await app.dispose();
    let again = kit.service({ agentStopMs: STOP_MS });
    assert.equal(((await kit.session(again, id)) as View & { box?: string }).unsent, 'and then this');
    assert.equal(((await kit.session(again, id)) as View & { box?: string }).box, undefined);
    assert.deepEqual(await again.call('sessions.takeUnsent', { id }), { text: 'and then this' });
    // it stands in the window's box now: the app may close before it is sent
    const box = async () => ((await again.call('sessions.takeUnsent', { id, all: true })) as { text: string }).text;
    const reopen = async () => { await again.dispose(); again = kit.service({ agentStopMs: STOP_MS }); return (await kit.session(again, id)) as View & { boxed?: true }; };
    assert.deepEqual([((await kit.session(again, id)) as View).unsent, await box()], [undefined, 'and then this'], 'a screen opened anew gets it, too');
    assert.equal((await reopen()).unsent, 'and then this');
    // changed there; something more comes back meanwhile
    await again.call('sessions.takeUnsent', { id });
    await again.call('sessions.box', { id, text: 'and then that' });
    kit.script = () => ({ toolCall: { name: 'hang', args: {} } });
    await again.call('sessions.send', { id, text: 'go' });
    assert.equal(await box(), '', 'what is sent is not in the box any more');
    await until(async () => (await kit.session(again, id)).turns.at(-1)!.log.stages.some((x) => x.lines.some((l) => /task/.test(l.what))), 30_000, 'the step');
    await again.call('sessions.box', { id, text: 'half written' });
    await again.call('sessions.send', { id, text: 'one more' });
    await again.call('sessions.box', { id, text: 'half written' });
    await again.call('sessions.stop', { id });
    await until(async () => !(await kit.session(again, id)).running, 20_000, 'the end');
    assert.deepEqual([(await kit.session(again, id) as View).unsent, await box()], ['one more', 'half written\n\none more']);
    // sent, or taken out: gone for good
    await again.call('sessions.box', { id, text: '' });
    const v = await reopen();
    assert.deepEqual([v.unsent, v.boxed], [undefined, undefined]);
  });

  it('the app closes and the folder cannot be compared in time: the message that waited is in the box, the turn\'s changes are found when it opens – also of a turn with another one after it', { skip: !posix, timeout: 90_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    let app = kit.service({ agentStopMs: STOP_MS });
    kit.script = ({ step }) => [write('a.txt', 'one\n'), { toolCall: { name: 'hang', args: {} } } as MockReply][step];
    const { id } = (await app.call('sessions.start', { project: root, text: 'go' })) as { id: string };
    const lined = (re: RegExp, turn: number) => until(async () => lines(await kit.session(app, id), turn).some((l) => re.test(l)), 30_000, String(re));
    await until(() => readFileSync(join(root, 'a.txt'), 'utf8') === 'one\n', 30_000, 'the file');
    await lined(/task/, 0);
    await app.call('sessions.send', { id, text: 'and then this' });
    slow!.hold('write-tree');
    const t0 = Date.now();
    const closing = app.dispose();
    await wait(200);
    const now = JSON.parse(readFileSync(join(kit.home, 'sessions', `${id}.json`), 'utf8')) as { box?: string };
    assert.equal(now.box, 'and then this', 'on the disk at once');
    await closing;
    assert.ok(Date.now() - t0 < 12_000, `${Date.now() - t0} ms`);
    slow!.free();
    app = kit.service({ agentStopMs: STOP_MS });
    let s = await until(async () => { const x = (await kit.session(app, id)) as View; return x.turns[0]!.result?.files.length ? x : undefined; }, 20_000, 'what the turn changed');
    assert.deepEqual([s.unsent, s.turns[0]!.result!.status, s.turns[0]!.result!.files.map((f) => f.path)], ['and then this', 'stopped', ['a.txt']]);
    // stopped, still compared, and a turn after it that waits for that; the app closes
    kit.script = ({ step }) => [write('b.txt', 'two\n'), { toolCall: { name: 'hang', args: {} } } as MockReply][step];
    await app.call('sessions.send', { id, text: 'now b' });
    await until(() => readFileSync(join(root, 'b.txt'), 'utf8') === 'two\n', 30_000, 'the file');
    await lined(/task/, 1);
    slow!.hold('write-tree');
    await app.call('sessions.stop', { id });
    await until(async () => !(await kit.session(app, id)).running, 10_000, 'the end');
    await app.call('sessions.send', { id, text: 'and more' });
    await lined(/still being compared/, 2);
    await app.dispose();
    slow!.free();
    app = kit.service({ agentStopMs: STOP_MS });
    s = await until(async () => { const x = (await kit.session(app, id)) as View; return x.turns.some((t) => (t.result as { comparing?: true } | undefined)?.comparing) ? undefined : x; }, 20_000, 'the comparison');
    assert.deepEqual(s.turns.map((t) => t.result?.files.map((f) => f.path)), [['a.txt'], ['b.txt'], []]);
    await app.call('sessions.discard', { id, mode: 'ask' });
    assert.deepEqual([readFileSync(join(root, 'a.txt'), 'utf8'), readFileSync(join(root, 'b.txt'), 'utf8')], ['one\n', 'b\n']);
    await app.dispose();
  });

  it('the first message of a conversation, long, stopped before the agent had it: the agent gets all of it with the next one', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const all = Array.from({ length: 120 }, (_, i) => `Requirement ${i + 1}: the field F${i + 1} must be checked before it is written to the store.`);
    kit.script = ({ user }) => say(`ok: ${user.split('\n').at(-1)}`);
    for (const at of ['session/new', 'session/prompt']) {
      process.env.TEST_AGENT_DEAF = at;
      const id = await start(root, all.join('\n'));
      await until(async () => lines(await view(id)).some((l) => /^starting |^Test agent .* works on it/.test(l)), 20_000, 'the start');
      await wait(2000);
      delete process.env.TEST_AGENT_DEAF;
      await stopped(id, STOP_MS + 5000 + TREE_WAIT);
      await svc.call('sessions.send', { id, text: 'go on' });
      const s = await kit.ended(svc, id);
      assert.equal(s.turns.at(-1)!.answer, 'ok: go on', at);
      const got = heard().join('\n');
      assert.deepEqual([all.filter((x) => got.includes(x)).length, got.split(all[0]!).length - 1], [120, 1], at);
      // (the conversation has it now: it is not told again)
      await svc.call('sessions.send', { id, text: 'and now?' });
      await kit.ended(svc, id);
      assert.equal(heard().at(-1), 'and now?', at);
    }
  });

  it('a file whose content is not kept (binary): it is said that Discard cannot put it back, and Discard names it', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    writeFileSync(join(root, 'logo.bin'), Buffer.from([1, 0, 2, 0]));
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'logo');
    kit.script = ({ user, step }) => (user.endsWith('again') ? [runCmd(nodeCmd("require('fs').unlinkSync('logo.bin')")), say('gone')][step] : [write('a.txt', 'x\n'), runCmd(nodeCmd("require('fs').unlinkSync('logo.bin')")), say('gone')][step]);
    const allow = async (id: string) => { await until(async () => (await view(id)).ask, 30_000, 'the question'); await svc.call('sessions.reply', { id, answers: ['Allow'] }); return kit.ended(svc, id); };
    const id = await start(root, 'clean up');
    let s = await allow(id);
    assert.deepEqual(s.turns[0]!.result?.files.map((f) => [f.path, (f as { unkept?: true }).unkept]), [['a.txt', undefined], ['logo.bin', true]]);
    assert.ok(lines(s).includes('Discard cannot put 1 of them back: binary, or too large to keep'), lines(s).join('\n'));
    assert.deepEqual(await svc.call('sessions.discard', { id, mode: 'ask' }), { ok: true, restored: ['a.txt'], kept: [], lost: ['logo.bin'] });
    assert.equal(existsSync(join(root, 'logo.bin')), false);
    // nothing of a turn can be put back: said, and the turn does not count as discarded
    writeFileSync(join(root, 'logo.bin'), Buffer.from([1, 0, 2, 0]));
    await svc.call('sessions.send', { id, text: 'again' });
    s = await allow(id);
    assert.match(heard().at(-1)!, /DISCARDED[^]*a\.txt is back[^]*logo\.bin could not be put back/);
    await assert.rejects(svc.call('sessions.discard', { id, mode: 'ask' }), /^Error: Discard cannot put logo\.bin back: what was in it is not kept \(binary, or too large\)$/);
    assert.equal((await view(id)).turns[1]!.result?.discarded, undefined);
    if (existsSync(join(root, 'logo.bin'))) unlinkSync(join(root, 'logo.bin'));
    // … and is not in the way of the one before it
    kit.script = ({ user, step }) => (user.endsWith('again') ? [runCmd(nodeCmd("require('fs').writeFileSync('logo.bin', Buffer.from([1, 0, 9]))")), say('made')][step] : [write('a.txt', 'y\n'), say('done')][step]);
    await svc.call('sessions.send', { id, text: 'change a' });
    await kit.ended(svc, id);
    await svc.call('sessions.send', { id, text: 'once again' });
    s = await allow(id);
    assert.deepEqual(s.turns.at(-1)!.result?.files.map((f) => f.path), ['logo.bin']);
    assert.deepEqual(await svc.call('sessions.discard', { id, mode: 'ask' }), { ok: true, restored: ['a.txt'], kept: [] });
    assert.deepEqual([readFileSync(join(root, 'a.txt'), 'utf8'), existsSync(join(root, 'logo.bin'))], ['a\n', true]);
  });

  it('the app closes while the agent does not hear the message, by itself or just after Stop: opened again, the agent is told it with the next one', { timeout: 90_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    kit.script = ({ user }) => say(`ok: ${user.split('\n').at(-1)}`);
    let app = kit.service({ agentStopMs: 5000 });
    const { id } = (await app.call('sessions.start', { project: root, text: 'hello' })) as { id: string };
    await kit.ended(app, id);
    for (const how of ['close', 'stop']) {
      await app.dispose();
      app = kit.service({ agentStopMs: 5000 });
      process.env.TEST_AGENT_DEAF = 'session/prompt';
      await app.call('sessions.send', { id, text: `delete the old API (${how})` });
      await until(async () => lines(await kit.session(app, id)).some((l) => /^starting |^Test agent .* works on it/.test(l)), 20_000, 'the start');
      await wait(2000);
      delete process.env.TEST_AGENT_DEAF;
      if (how === 'stop') { await app.call('sessions.stop', { id }); await wait(500); }
      const t0 = Date.now();
      await app.dispose();
      assert.ok(Date.now() - t0 < 10_000 + TREE_WAIT, `${Date.now() - t0} ms`);
      app = kit.service({ agentStopMs: 5000 });
      await app.call('sessions.send', { id, text: 'go on' });
      const s = await kit.ended(app, id);
      assert.equal(s.turns.at(-1)!.answer, 'ok: go on', how);
      assert.match(heard().at(-1)!, new RegExp(`nothing of it is done:\\s+delete the old API \\(${how}\\)`), how);
    }
    await app.dispose();
  });

  it('stopped while a submodule was written, and what is there of it is still taken away: the next turn says so, waits, and fetches it', { timeout: 60_000 }, async () => {
    const lib = kit.project({ 'lib.c': 'int lib;\n' });
    const root = kit.project({ 'a.txt': 'a\n', '.gitmodules': `[submodule "lib"]\n\tpath = ext/lib\n\turl = ${pathToFileURL(lib).href}\n` });
    git(root, 'update-index', '--add', '--cacheinfo', `160000,${git(lib, 'rev-parse', 'HEAD').trim()},ext/lib`);
    git(root, 'commit', '-qm', 'lib');
    // (half of it is there, without its .git)
    mkdirSync(join(root, 'ext/lib'), { recursive: true });
    writeFileSync(join(root, 'ext/lib/half.c'), 'int');
    const more = held();
    await assert.rejects(lasting(join(root, 'ext/lib'), more.gate, AbortSignal.abort(new Error('stopped by you'))), /stopped by you/);
    kit.script = () => say('ok');
    const env = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'protocol.file.allow', GIT_CONFIG_VALUE_0: 'always' };
    Object.assign(process.env, env);
    try {
      const id = await start(root, 'go on');
      const said = /^git of the work that was stopped is still busy in this folder – this turn goes on when that is done$/;
      await until(async () => lines(await view(id)).some((l) => said.test(l)), 10_000, 'the wait');
      // (Stop is heard in it)
      await stopped(id, 1500);
      await svc.call('sessions.send', { id, text: 'go on now' });
      await until(async () => lines(await view(id)).some((l) => said.test(l)), 10_000, 'the wait');
      unlinkSync(join(root, 'ext/lib/half.c'));
      more.open();
      const s = await kit.ended(svc, id);
      assert.ok(lines(s).some((l) => /^fetching 1 missing submodule: ext\/lib/.test(l)), lines(s).join('\n'));
      assert.deepEqual([s.turns.at(-1)!.answer, readFileSync(join(root, 'ext/lib/lib.c'), 'utf8').trim()], ['ok', 'int lib;']);
    } finally {
      for (const k of Object.keys(env)) delete process.env[k];
    }
  });

  it('what a message carried of one that never arrived is told once – also when that turn fails, or the app is ended in it', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const more = held();
    kit.script = ({ user, step }) => (/go on with that$/.test(user) ? [write('a.txt', 'a\nX\n'), { content: '', toolCall: { name: 'crash', args: {} }, after: more.gate } as MockReply][step] : say(`ok: ${user.split('\n').at(-1)}`));
    const id = await start(root, 'hello');
    await kit.ended(svc, id);
    const agent = process.env.KURULTAY_TEST_AGENT;
    process.env.KURULTAY_TEST_AGENT = join(root, 'none.js');
    await wait(1000);
    await svc.call('sessions.send', { id, text: 'append X to a.txt' });
    await kit.ended(svc, id);
    process.env.KURULTAY_TEST_AGENT = agent;
    const kept = () => (JSON.parse(readFileSync(join(kit.home, 'sessions', `${id}.json`), 'utf8')) as { notes?: string[] }).notes?.length ?? 0;
    assert.equal(kept(), 1);
    // the agent has it, and does it
    await svc.call('sessions.send', { id, text: 'go on with that' });
    await until(() => readFileSync(join(root, 'a.txt'), 'utf8') === 'a\nX\n', 30_000, 'the change');
    assert.equal(kept(), 0, 'kept on the disk while the turn runs');
    more.open();
    assert.equal((await kit.ended(svc, id)).turns.at(-1)!.result?.status, 'failed');
    await svc.call('sessions.send', { id, text: 'write the tests' });
    assert.equal((await kit.ended(svc, id)).turns.at(-1)!.answer, 'ok: write the tests');
    assert.doesNotMatch(heard().at(-1)!, /nothing of it is done/);
  });

  it('a turn that fails before the agent has the message: the agent is told all of it with the next one, once', { timeout: 60_000 }, async () => {
    const root = kit.project({ 'a.txt': 'a\n' });
    const all = Array.from({ length: 120 }, (_, i) => `Requirement ${i + 1}: the field F${i + 1} must be checked before it is written to the store.`);
    const told = (m: string) => all.filter((x) => m.includes(x)).length;
    kit.script = ({ user }) => say(`ok: ${user.split('\n').at(-1)}`);
    const agent = process.env.KURULTAY_TEST_AGENT;
    const failing = async (go: () => Promise<string>) => {
      process.env.KURULTAY_TEST_AGENT = join(root, 'none.js');
      try {
        const id = await go();
        const s = await kit.ended(svc, id);
        assert.equal(s.turns.at(-1)!.result?.status, 'failed');
        return id;
      } finally {
        process.env.KURULTAY_TEST_AGENT = agent;
      }
    };
    const next = async (id: string, text: string) => {
      await svc.call('sessions.send', { id, text });
      const s = await kit.ended(svc, id);
      assert.equal(s.turns.at(-1)!.answer, `ok: ${text.split('\n').at(-1)}`);
      return heard();
    };
    // the first message of a conversation
    const id = await failing(() => start(root, all.join('\n')));
    let got = await next(id, 'try again');
    assert.deepEqual([told(got.join('\n')), got.join('\n').split(all[0]!).length - 1], [120, 1]);
    assert.match(got.at(-1)!, /the person had written this and the turn failed before it reached you/);
    assert.equal((await next(id, 'and now?')).at(-1), 'and now?');
    // a later one; sent once more as it was: only that
    await wait(1000);
    const more = async () => { await svc.call('sessions.send', { id, text: 'rename Foo to Bar' }); return id; };
    await failing(more);
    got = await next(id, 'try again');
    assert.match(got.at(-1)!, /the turn failed before it reached you[^]*rename Foo to Bar\s+try again$/);
    await wait(1000);
    await failing(more);
    assert.equal((await next(id, 'rename Foo to Bar')).at(-1), 'rename Foo to Bar');
  });
});
