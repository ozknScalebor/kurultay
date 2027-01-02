import assert from 'node:assert/strict';
import fs, { existsSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { agentHomeFor } from '../../src/agents/host.js';
import { attachmentsDir, getAttachment, pathIn } from '../../src/attachments/store.js';
import type { DesktopService } from '../../src/desktop/service.js';
import type { MockRequest } from '../../src/mock/server.js';
import { bytesOf, file } from '../attachment-files.js';
import { desktopAgentKit, git, say, until, write, type DesktopAgentKit, type Session } from '../desktop-agent.js';

/**
 * Files in a project session, from the box to the model and to their end: what the agent gets, in every state a message
 * can be in (first, waiting, taken back, an answer), after the app was closed and after another agent took over – and
 * that they are gone when the session or its project is, from the agent's own records too.
 */
type File = { id: string; mark: string; name: string; kind: string; about: string; bytes: number; missing?: string; gone?: true; url?: string; text?: string };
const PICTURE = `data:image/png;base64,${bytesOf('picture.png').toString('base64')}`;
const LONG = `${'Bir satır şartname metni.\n'.repeat(900)}LIMIT = 4821\n`;

describe('files in a session', () => {
  let kit: DesktopAgentKit;
  let svc: DesktopService;
  /** every request of the agent, in order */
  const seen: MockRequest[] = [];
  before(async () => {
    kit = await desktopAgentKit('k-int-files', [{ id: 'm1', ctx: 65_536, images: true }]);
    svc = kit.service();
  });
  after(async () => kit?.close());

  const add = async (name: string, data?: string): Promise<File> => (await svc.call('files.add', data === undefined ? { name, path: file(name) } : { name, data: Buffer.from(data) })) as File;
  const start = async (text: string, project = kit.project({ 'a.txt': 'a\n' })): Promise<{ s: Session; project: string }> => {
    const { id } = (await svc.call('sessions.start', { project, text })) as { id: string };
    return { s: await kit.ended(svc, id), project };
  };
  /** attached two hours ago */
  const old = (...l: File[]): void => { for (const f of l) utimesSync(join(attachmentsDir(), f.id), new Date(Date.now() - 2 * 3_600_000), new Date(Date.now() - 2 * 3_600_000)); };
  const there = (f: File): boolean => existsSync(join(attachmentsDir(), f.id));
  /** what the agent keeps of its conversations about a project */
  const records = (project: string, agent: 'opencode' | 'qwen' = 'opencode'): string[] => {
    const d = join(agentHomeFor(project, agent), 'test-agent', 'sessions');
    return existsSync(d) ? readdirSync(d) : [];
  };
  const reads = (name: () => string) => (o: { step: number; user: string; last: string; req: MockRequest }) => {
    seen.push(o.req);
    return o.step === 0 ? { toolCall: { name: 'read_file', args: { path: name() } } } : say(`son satır: ${o.last.trim().split('\n').at(-1)}`);
  };

  it('a picture and a long document: the model sees the one, the agent reads the other to its end and nobody is asked; the project has nothing of them', async () => {
    const [p, d] = [await add('picture.png'), await add('şartname.txt', LONG)];
    assert.deepEqual([p.kind, p.about, d.kind, d.about], ['image', 'picture', 'text', 'text file']);
    seen.length = 0;
    kit.script = reads(() => pathIn(getAttachment(d.id)!));
    const { s, project } = await start(`Limiti bul ve ekrandakiyle karşılaştır\n\n${p.mark} ${d.mark}`);
    assert.equal(s.turns[0].result?.status, 'answered', JSON.stringify(s.turns[0].result));
    assert.equal(s.turns[0].answer, 'son satır: LIMIT = 4821');
    assert.deepEqual(seen[0].images, [PICTURE]);
    assert.ok(String(seen[0].messages.at(-1)!.content).includes('It is too long to stand here'));
    assert.equal(s.title, 'Limiti bul ve ekrandakiyle karşılaştır', 'no mark in the title');
    assert.equal(git(project, 'status', '--porcelain'), '');
    assert.deepEqual(readdirSync(project).sort(), ['.git', 'a.txt']);
  });

  it('files with no word: the session is called after them, the agent is told to look', async () => {
    const [a, b] = [await add('hata.log', 'NullPointerException at Main.java:7'), await add('photo.jpg')];
    let told = '';
    kit.script = ({ user }) => { told = user; return say('Baktım.'); };
    const { s } = await start(`${a.mark} ${b.mark}`);
    assert.equal(s.title, 'hata.log, photo.jpg');
    assert.ok(told.includes('sent this without a word') && told.includes('NullPointerException at Main.java:7'), told);
    const row = ((await svc.call('projects.list')) as Array<{ sessions: Array<{ id: string; title: string }> }>).flatMap((p) => p.sessions).find((x) => x.id === s.id);
    assert.equal(row?.title, 'hata.log, photo.jpg');
  });

  it('ten files go with a message, eleven are refused – in the first one, in a later one, in a waiting one', async () => {
    const files = await Promise.all(Array.from({ length: 11 }, (_, i) => add(`${i}.txt`, `file number ${i}`)));
    let told = '';
    kit.script = ({ user }) => { told = user; return say('Tamam.'); };
    const { s, project } = await start(`hepsi ${files.slice(0, 10).map((f) => f.mark).join(' ')}`);
    for (let i = 0; i < 10; i++) assert.ok(told.includes(`file number ${i}`));
    const eleven = `hepsi ${files.map((f) => f.mark).join(' ')}`;
    await assert.rejects(svc.call('sessions.start', { project, text: eleven }), /^Error: 11 files are attached, and a message takes 10 at most – remove 1$/);
    await assert.rejects(svc.call('sessions.send', { id: s.id, text: eleven }), /^Error: 11 files are attached, and a message takes 10 at most – remove 1$/);
    assert.ok(there(files[10]), 'it is still in the box');
    assert.deepEqual(await svc.call('files.remove', { id: files[10].id }), { ok: true });
    assert.ok(!there(files[10]));
    await svc.call('files.remove', { id: files[0].id });
    assert.ok(there(files[0]), 'one that was sent is not taken away under the conversation');
  });

  it('a message that waits while the agent works keeps its files; taken back by Stop it has them still; sent again they arrive', async () => {
    const [p, d] = [await add('picture.png'), await add('not.txt', 'bekleyen dosya')];
    let open = (): void => undefined;
    const held = new Promise<void>((r) => (open = r));
    kit.script = ({ user }) => (user.includes('uzun iş') ? { content: 'bitti', after: held } : say('ok'));
    const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: 'uzun iş' })) as { id: string };
    await until(() => kit.turns.some((t) => String(t.messages.at(-1)!.content).endsWith('uzun iş')), 60_000, 'the agent at work');
    const text = `sonra buna bak\n\n${p.mark} ${d.mark}`;
    await svc.call('sessions.send', { id, text });
    assert.deepEqual(((await svc.call('sessions.get', { id })) as { pending: string[] }).pending, [text]);
    await svc.call('files.remove', { id: p.id });
    assert.ok(there(p), 'a waiting message has it');
    await svc.call('sessions.stop', { id });
    open();
    await kit.ended(svc, id);
    assert.deepEqual(await svc.call('sessions.takeUnsent', { id }), { text });
    let got: MockRequest | undefined;
    kit.script = ({ req }) => { got = req; return say('ok'); };
    await svc.call('sessions.send', { id, text });
    await until(async () => (await kit.session(svc, id)).turns.length === 2, 60_000, 'the second turn');
    await kit.ended(svc, id);
    assert.deepEqual(got!.images, [PICTURE]);
    assert.ok(String(got!.messages.at(-1)!.content).includes('bekleyen dosya'));
  });

  it('what Stop gave back to the box is kept with its files when the app closes; one taken out of it goes, the others with the session', async () => {
    const files = [await add('picture.png'), await add('bir.txt', 'bir'), await add('iki.txt', 'iki')];
    const [p, one, two] = files;
    let open = (): void => undefined;
    const held = new Promise<void>((r) => (open = r));
    kit.script = () => ({ ...say('bitti'), after: held });
    const n = kit.turns.length;
    const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: 'uzun iş' })) as { id: string };
    await until(() => kit.turns.length > n, 60_000, 'the agent at work');
    await svc.call('sessions.send', { id, text: `sonra buna bak\n\n${p.mark} ${one.mark} ${two.mark}` });
    await svc.call('sessions.stop', { id });
    open();
    await kit.ended(svc, id);
    await svc.dispose();
    old(...files);
    svc = kit.service();
    assert.ok(files.every(there), 'not swept: the box has them');
    const box = async (): Promise<string> => ((await svc.call('sessions.takeUnsent', { id, all: true })) as { text: string }).text;
    assert.equal(await box(), `sonra buna bak\n\n${p.mark} ${one.mark} ${two.mark}`);
    await svc.call('files.remove', { id: one.id });
    assert.ok(there(one), 'the box has it');
    // × on a file of it: the window says what the box has now, and lets it go
    await svc.call('sessions.box', { id, text: `sonra buna bak\n\n${p.mark} ${two.mark}` });
    await svc.call('files.remove', { id: one.id });
    assert.deepEqual(files.map(there), [true, false, true]);
    // another message is sent (a button of the screen): what the window still has in the box is there
    kit.script = () => say('ok');
    await svc.call('sessions.send', { id, text: 'commit et' });
    await kit.ended(svc, id);
    assert.deepEqual([files.map(there), await box()], [[true, false, true], '']);
    await svc.call('sessions.box', { id, text: `sonra buna bak\n\n${p.mark} ${two.mark}` });
    // sent with one of them; the other is in the box only when the session is deleted
    await svc.call('sessions.send', { id, text: `buna bak ${p.mark}` });
    await kit.ended(svc, id);
    await svc.call('sessions.box', { id, text: two.mark });
    await svc.call('sessions.remove', { id });
    assert.ok(!files.some(there));
  });

  it('stopped before the agent had the message: its picture and its document come with the next one – once', async () => {
    const [p, d] = [await add('picture.png'), await add('kural.txt', 'KURAL: yuvarlama iki hane')];
    let got: MockRequest | undefined;
    kit.script = ({ req }) => { got = req; return say('ok'); };
    const { s } = await start('merhaba');
    await svc.dispose();
    svc = kit.service({ agentStopMs: 500 });
    process.env.TEST_AGENT_DEAF = 'session/prompt';
    try {
      await svc.call('sessions.send', { id: s.id, text: `buna göre düzelt\n\n${p.mark} ${d.mark}` });
      await until(async () => JSON.stringify((await kit.session(svc, s.id)).turns.at(-1)).includes('works on it'), 60_000, 'the start');
      await new Promise((r) => setTimeout(r, 1500));
    } finally {
      delete process.env.TEST_AGENT_DEAF;
    }
    await svc.call('sessions.stop', { id: s.id });
    await kit.ended(svc, s.id);
    assert.ok(there(p) && there(d));
    got = undefined;
    await svc.call('sessions.send', { id: s.id, text: 'devam et' });
    const after = await kit.ended(svc, s.id);
    assert.equal(after.turns.at(-1)!.answer, 'ok', JSON.stringify(after.turns.at(-1)));
    const last = String(got!.messages.at(-1)!.content);
    assert.match(last, /before it reached you[^]*buna göre düzelt[^]*KURAL: yuvarlama iki hane/);
    assert.ok(!last.includes('[[file:') && !last.includes('given again'), last);
    assert.deepEqual([got!.images, last.split('KURAL:').length], [[PICTURE], 2]);
    await svc.dispose();
    svc = kit.service();
  });

  it('the agent asks, the answer has a file: it is named with its place, kept with the turn, and read without asking', async () => {
    const f = await add('cevap.txt', LONG);
    let back = '';
    kit.script = ({ step, last }) => {
      if (step === 0) return { toolCall: { name: 'ask_user_question', args: { questions: [{ question: 'Hangi limit?', header: 'Limit', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiSelect: false }] } } };
      if (step === 1) { back = last; return { toolCall: { name: 'read_file', args: { path: pathIn(getAttachment(f.id)!) } } }; }
      return say(last.trim().split('\n').at(-1)!);
    };
    const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: 'sor' })) as { id: string };
    await until(async () => (await kit.session(svc, id)).status === 'waiting', 60_000, 'the question');
    await svc.call('sessions.reply', { id, answers: [`Dosyadaki ${f.mark}`] });
    const s = await kit.ended(svc, id);
    assert.ok(back.includes(pathIn(getAttachment(f.id)!)), back);
    assert.equal(s.turns[0].answer, 'LIMIT = 4821');
    await svc.call('files.remove', { id: f.id });
    assert.ok(there(f), 'the turn has it');
    assert.ok(!JSON.stringify(s.turns[0].log).includes('[[file:'), 'no mark in the work log');
    await svc.call('sessions.remove', { id });
    assert.ok(!there(f), 'the file of an answer goes with the session, too');
  });

  it('after the app was closed: the files are there, and the agent reads them again without asking; what was never sent is gone after a while', async () => {
    const [d, unsent] = [await add('kalıcı.txt', LONG), await add('gönderilmedi.txt', 'x')];
    kit.script = () => say('ok');
    const { s } = await start(`sakla ${d.mark}`);
    await svc.dispose();
    old(d, unsent);
    svc = kit.service();
    assert.ok(there(d) && !there(unsent));
    kit.script = reads(() => pathIn(getAttachment(d.id)!));
    await svc.call('sessions.send', { id: s.id, text: 'şimdi sonunu oku' });
    await until(async () => (await kit.session(svc, s.id)).turns.length === 2, 60_000, 'the second turn');
    const after = await kit.ended(svc, s.id);
    assert.equal(after.turns[1].answer, 'son satır: LIMIT = 4821', JSON.stringify(after.turns[1].result));
    const view = (await svc.call('files.get', { id: d.id, text: true })) as File;
    assert.ok(view.text!.endsWith('LIMIT = 4821\n'));
  });

  it('only the core stopped, the window is open still: what waits in a box is not swept', async () => {
    const waiting = await add('kutuda.txt', 'x');
    old(waiting);
    await svc.dispose();
    svc = kit.service({ windowOpen: true });
    assert.ok(there(waiting));
    await svc.dispose();
    svc = kit.service();
    assert.ok(!there(waiting), 'the app itself was started again');
  });

  it('a session, a note or a question that cannot be read at the start: nothing is swept then – at the next start, when it can be, only what nothing names', async () => {
    kit.script = () => say('ok');
    const [d, nobodys] = [await add('değerli.txt', 'x'), await add('kimsenin.txt', 'y')];
    const { s } = await start(`sakla ${d.mark}`);
    old(d, nobodys);
    await svc.dispose();
    const at = join(kit.home, 'sessions', `${s.id}.json`);
    const whole = readFileSync(at, 'utf8');
    for (const [path, was] of [[at, whole], [join(kit.home, 'reviews', 'notes.json'), undefined], [join(kit.home, 'jira-state.json'), undefined], [join(kit.home, 'ask', 'broken.json'), undefined]] as const) {
      fs.mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, whole.slice(0, 200));
      svc = kit.service();
      assert.ok(there(d) && there(nobodys), path);
      await svc.dispose();
      if (was) writeFileSync(path, was); else fs.rmSync(path);
      old(d, nobodys);
    }
    svc = kit.service();
    assert.ok(there(d) && !there(nobodys));
    assert.equal((await kit.session(svc, s.id)).turns.length, 1);
  });

  it('another agent takes the session over: it is told of the file and reads it; what the first one kept of it is gone', async () => {
    const d = await add('devir.txt', LONG);
    kit.script = () => say('ok');
    const { s, project } = await start(`oku ${d.mark}`);
    assert.equal(records(project).length, 1);
    await svc.call('sessions.setAgent', { id: s.id, agent: 'qwen' });
    await until(() => records(project).length === 0, 20_000, 'the first agent\'s record gone');
    let first = '';
    kit.script = (o) => { if (o.step === 0) first = o.user; return reads(() => pathIn(getAttachment(d.id)!))(o); };
    await svc.call('sessions.send', { id: s.id, text: 'sen devam et' });
    await until(async () => (await kit.session(svc, s.id)).turns.length === 2, 60_000, 'the second turn');
    const after = await kit.ended(svc, s.id);
    assert.ok(first.includes(`[attached: devir.txt – ${pathIn(getAttachment(d.id)!)}]`), first);
    assert.equal(after.turns[1].answer, 'son satır: LIMIT = 4821', JSON.stringify(after.turns[1].result));
    assert.ok(there(d));
    assert.equal(records(project, 'qwen').length, 1);
    await svc.call('sessions.remove', { id: s.id });
    assert.ok(!there(d));
    await until(() => records(project, 'qwen').length === 0, 20_000, 'the second agent\'s record gone');
  });

  it('an agent that keeps no picture of a message (Qwen Code), started again: it is given the earlier ones once more, the last five, said to be earlier – one that keeps them is not; an agent new to the conversation gets them, too', async () => {
    const pics = await Promise.all(Array.from({ length: 6 }, () => add('picture.png')));
    const photo = await add('photo.jpg');
    const answers: MockRequest[] = [];
    kit.script = ({ req }) => { answers.push(req); return say('ok'); };
    const at = async (agent: string) => {
      const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: `bunlar ${pics.map((f) => f.mark).join(' ')}`, agent })) as { id: string };
      await kit.ended(svc, id);
      return id;
    };
    const next = async (id: string, text: string, n: number): Promise<MockRequest> => {
      answers.length = 0;
      await svc.call('sessions.send', { id, text });
      await until(async () => (await kit.session(svc, id)).turns.length === n, 60_000, `turn ${n}`);
      await kit.ended(svc, id);
      return answers[0];
    };
    const [qwen, open] = [await at('qwen'), await at('opencode')];
    // the same process: nothing is said twice
    assert.equal((await next(qwen, 'devam', 2)).images.length, 6);
    await svc.dispose();
    svc = kit.service();
    // (the stand-in keeps the six itself, whatever agent it plays)
    const r = await next(qwen, `ya bu? ${photo.mark}`, 3);
    const words = String(r.messages.at(-1)!.content);
    assert.equal(r.images.length, 6 + 5 + 1);
    assert.match(words, /^\[Kurultay\] Pictures of the person's earlier messages in this conversation, given again because you do not have them any more – not a part of the message below: (\[attached: picture\.png\] ?){5}\n\nya bu\? \[attached: photo\.jpg\]/);
    assert.ok((await kit.session(svc, qwen)).turns[2].log.stages.flatMap((s) => s.lines).some((l) => l.what === 'the pictures of earlier messages are given to the agent again'));
    assert.equal((await kit.session(svc, qwen)).turns[2].text, `ya bu? ${photo.mark}`, 'the message stands as it was written');
    assert.equal((await next(open, 'devam', 2)).images.length, 6, 'nothing again for one that keeps them');
    await svc.call('sessions.setAgent', { id: open, agent: 'qwen' });
    const taken = await next(open, 'sen bak', 3);
    assert.equal(taken.images.length, 5);
    assert.ok(String(taken.messages.at(-1)!.content).includes("Pictures of the person's earlier messages"));
  });

  it('the agent cannot take its conversation up again, or its program is gone from this computer: a new conversation gets the files, and what is left of the old one goes', async () => {
    const [p, d] = [await add('picture.png'), await add('sürer.txt', LONG)];
    kit.script = () => say('ok');
    const { s, project } = await start(`bak ${p.mark} ${d.mark}`);
    const [old] = records(project);
    await svc.dispose();
    svc = kit.service();
    writeFileSync(join(agentHomeFor(project, 'opencode'), 'test-agent', 'sessions', old), 'null');
    const next = async (n: number): Promise<MockRequest> => {
      seen.length = 0;
      kit.script = reads(() => pathIn(getAttachment(d.id)!));
      await svc.call('sessions.send', { id: s.id, text: `devam ${n}` });
      await until(async () => (await kit.session(svc, s.id)).turns.length === n, 60_000, `turn ${n}`);
      const v = await kit.ended(svc, s.id);
      assert.equal(v.turns[n - 1].answer, 'son satır: LIMIT = 4821', JSON.stringify(v.turns[n - 1].result));
      assert.equal(seen[0].images.length, 1, 'the picture of the first message');
      return seen[0];
    };
    await next(2);
    await until(() => !records(project).includes(old), 20_000, 'the conversation that could not be opened gone');
    assert.equal(records(project).length, 1);
    // the program is missing (an antivirus took it): the other agent goes on
    const own = svc as unknown as { runnable?: unknown };
    own.runnable = () => ({ agent: 'qwen', missing: 'OpenCode is missing on this computer' });
    try {
      await next(3);
    } finally {
      delete own.runnable;
    }
    await until(() => records(project).length === 0, 20_000, 'what the missing agent kept gone');
    assert.equal(records(project, 'qwen').length, 1);
    await svc.call('sessions.remove', { id: s.id });
    await until(() => records(project, 'qwen').length === 0, 20_000, 'the last record gone');
  });

  it('the session is deleted: its files go, from the agent\'s records too; those of another session stay', async () => {
    const [mine, both, other] = [await add('picture.png'), await add('ortak.txt', 'her ikisinde'), await add('başka.txt', 'y')];
    kit.script = () => say('ok');
    const { s: a, project } = await start(`bak ${mine.mark} ${both.mark}`);
    const { s: b } = await start(`bak ${both.mark} ${other.mark}`, project);
    const { s: plain } = await start('dosyasız', project);
    assert.equal(records(project).length, 3);
    const has = (needle: string): boolean => records(project).some((f) => readFileSync(join(agentHomeFor(project, 'opencode'), 'test-agent', 'sessions', f), 'utf8').includes(needle));
    assert.ok(has(PICTURE.slice(30, 200)), 'the agent keeps the picture whole');
    await svc.call('sessions.remove', { id: a.id });
    assert.ok(!there(mine) && there(both) && there(other));
    assert.deepEqual(await svc.call('files.get', { id: mine.id }), { id: mine.id, gone: true });
    await until(() => records(project).length === 2, 20_000, 'the record of the first gone');
    assert.ok(!has(PICTURE.slice(30, 200)));
    await svc.call('sessions.remove', { id: b.id });
    assert.ok(!there(both) && !there(other));
    await until(() => records(project).length === 1, 20_000, 'the record of the second gone');
    await svc.call('sessions.remove', { id: plain.id });
    assert.ok(!existsSync(join(kit.home, 'forget.json')), 'nothing waits to be deleted');
  });

  it('an update of the agent could not take over the conversation: the person reads what it does first and why it went wrong, it goes on with what was said before, and the old one goes at a later start', async () => {
    const d = await add('eski.txt', 'ESKI');
    kit.script = () => say('ok');
    const { s, project } = await start(`bak ${d.mark}`);
    await svc.dispose();
    const its = join(agentHomeFor(project, 'opencode'), 'test-agent');
    const [record] = records(project);
    fs.renameSync(join(its, 'sessions', record!), join(its, record!));
    writeFileSync(join(its, 'ready.json'), JSON.stringify({ says: ['it takes over the earlier conversations (1 of 9)', 'it takes over the earlier conversations (5 of 9)'], left: 'the disk is full' }));
    svc = kit.service();
    let told = '';
    kit.script = ({ user }) => { told = user; return say('tamam'); };
    await svc.call('sessions.send', { id: s.id, text: 'devam et' });
    const { turns } = await kit.ended(svc, s.id);
    assert.equal(turns[1].answer, 'tamam');
    assert.match(told, /bak .*eski\.txt/s, 'what was said before');
    const log = JSON.stringify(turns[1].log);
    assert.equal(log.split('it takes over the earlier conversations').length, 2, 'said once');
    assert.match(log, /could not resume the conversation – it starts a new one with what was said before.*could not take over the earlier conversations of this project: the disk is full/);
    assert.deepEqual((JSON.parse(readFileSync(join(kit.home, 'forget.json'), 'utf8')) as Array<{ id: string }>).map((t) => `${t.id}.json`), [record]);
    await svc.dispose();
    rmSync(join(its, 'ready.json'));
    fs.renameSync(join(its, record!), join(its, 'sessions', record!));
    svc = kit.service();
    await until(() => !records(project).includes(record!), 20_000, 'the old conversation gone');
    assert.equal(records(project).length, 1, 'the new one stays');
    await svc.call('sessions.remove', { id: s.id });
  });

  it('deleted while another program holds a file of it: the agent\'s record goes all the same, the file at a later start', async () => {
    const d = await add('tutulan.txt', 'TUTULAN');
    kit.script = () => say('ok');
    const { s, project } = await start(`bak ${d.mark}`);
    assert.equal(records(project).length, 1);
    const real = fs.rmSync;
    fs.rmSync = ((p: string, o: object) => {
      if (String(p).includes(d.id)) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      real(p, o);
    }) as typeof fs.rmSync;
    syncBuiltinESMExports();
    try {
      assert.deepEqual(await svc.call('sessions.remove', { id: s.id }).then(() => 'ok', String), 'ok');
    } finally {
      fs.rmSync = real;
      syncBuiltinESMExports();
    }
    await until(() => records(project).length === 0, 20_000, 'the agent\'s record gone');
    assert.ok(there(d));
    await assert.rejects(kit.session(svc, s.id));
    assert.ok(!existsSync(join(kit.home, 'forget.json')));
    old(d);
    await svc.dispose();
    svc = kit.service();
    assert.ok(!there(d));
  });

  it('deleted with a message that Stop gave back to its box: that one\'s file goes too', async () => {
    const [first, waiting] = [await add('ilk.txt', '1'), await add('bekleyen.txt', '2')];
    let open = (): void => undefined;
    const held = new Promise<void>((r) => (open = r));
    kit.script = () => ({ ...say('ok'), after: held });
    const { id } = (await svc.call('sessions.start', { project: kit.project({ 'a.txt': 'a\n' }), text: `bak ${first.mark}` })) as { id: string };
    const n = kit.turns.length;
    await until(() => kit.turns.length > n || kit.turns.some((r) => JSON.stringify(r.messages).includes('ilk.txt')), 60_000, 'the agent at work');
    await svc.call('sessions.send', { id, text: `sonra ${waiting.mark}` });
    await svc.call('sessions.stop', { id });
    open();
    await kit.ended(svc, id);
    assert.ok(there(waiting), 'it is in the box');
    await svc.call('sessions.remove', { id });
    assert.ok(!there(first) && !there(waiting));
  });

  it('the project leaves Kurultay: the files of all its sessions go, those of other projects stay; the project\'s own files are untouched', async () => {
    const files = [await add('picture.png'), await add('a.txt', 'a'), await add('word.docx')];
    const stay = await add('kalan.txt', 'k');
    kit.script = () => say('ok');
    const { project } = await start(`bir ${files[0].mark} ${files[1].mark}`);
    await start(`iki ${files[2].mark}`, project);
    const { s: other } = await start(`başka proje ${stay.mark}`);
    assert.equal(records(project).length, 2);
    const r = (await svc.call('projects.remove', { path: project })) as { ok: boolean; sessions: number };
    assert.deepEqual([r.ok, r.sessions], [true, 2]);
    assert.ok(files.every((f) => !there(f)) && there(stay));
    assert.ok(!existsSync(agentHomeFor(project, 'opencode')), 'the agents\' folders went whole');
    assert.equal(readFileSync(join(project, 'a.txt'), 'utf8'), 'a\n');
    assert.ok((await kit.session(svc, other.id)).turns.length === 1);
  });

  it('a change made from a file: neither the commit message nor what is committed has a mark of it', async () => {
    const d = await add('istek.txt', 'b.txt dosyasına 5 yaz');
    let asked = '';
    kit.script = ({ step, user, req }) => {
      if (/commit message/i.test(String(req.messages[0]?.content)) || /commit message/i.test(user)) { asked = JSON.stringify(req.messages); return say('feat: write the number'); }
      return step === 0 ? write('b.txt', '5\n') : say('b.txt yazıldı.');
    };
    const { s, project } = await start(`Dosyadakini yap ${d.mark}`);
    assert.equal(s.turns[0].result?.status, 'done', JSON.stringify(s.turns[0].result));
    assert.equal(git(project, 'status', '--porcelain').trim(), '?? b.txt');
    git(project, 'add', '-A');
    const m = JSON.stringify(await svc.call('git.message', { project }));
    assert.ok(asked.includes('b.txt') && !asked.includes('[[file:'), asked);
    assert.ok(!m.includes('[[file:') && !m.includes(d.id), m);
  });

  it('what the window asks about a file: its size, a picture to show, the text as the model reads it, what is missing', async () => {
    const w = await add('word.docx');
    assert.deepEqual([w.about, w.missing], ['Word document', '1 picture in it not read']);
    const x = (await svc.call('files.get', { id: (await add('excel.xlsx')).id, text: true })) as File;
    assert.equal(x.about, 'Excel workbook, 4 sheets');
    assert.ok(x.text!.includes('| 5 | Toplam |'));
    const p = (await svc.call('files.get', { id: (await add('picture.png')).id, picture: true })) as File;
    assert.equal(p.url, PICTURE);
    const limits = ((await svc.call('status.get')) as { fileLimits: unknown }).fileLimits;
    assert.deepEqual(limits, { bytes: 50 * 1024 * 1024, perMessage: 10 });
    await assert.rejects(add('old.ppt'), /^Error: old\.ppt: the old \.ppt format cannot be read – save it as a PowerPoint presentation \(\.pptx\)$/);
  });
});
