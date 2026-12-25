import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { agentHomeFor } from '../../src/agents/host.js';
import { attachmentsDir, getAttachment, pathIn } from '../../src/attachments/store.js';
import { bytesOf } from '../attachment-files.js';
import { asked, bare, ctl, fake, git, issue, list, lines, localProject, prompts, repoUrl, restartApp, session, settled, svc, until, useJiraKit, view, type Issue } from '../jira-modes-kit.js';
import { conversationOf, fromServer, say, turnsDone, write } from '../jira/jira-scenario-kit.js';

/**
 * What is attached to an issue in Jira goes to the agent that works on it: pictures as pictures, documents as their
 * text, what cannot be read by its name and why. It is fetched once, handed on when it is attached later, and gone when
 * the work is.
 */
type Shown = { id: string; name: string; size: number; type?: string; by?: string; why?: string };
const PICTURE = `data:image/png;base64,${bytesOf('picture.png').toString('base64')}`;
const LONG = `${'Bir satır şartname metni.\n'.repeat(900)}LIMIT = 4821\n`;

useJiraKit();

const put = (i: Issue): Issue => { fake.issues.push(i); return i; };
const shown = async (key: string): Promise<Shown[]> => ((await view(key)) as unknown as { files: Shown[] }).files;
/** the attachments the state of an issue names, by Jira's id */
const kept = (key: string): Record<string, string> => (JSON.parse(readFileSync(join(process.env.KURULTAY_HOME!, 'jira-state.json'), 'utf8')) as { issues: Record<string, { files?: Record<string, string> }> }).issues[key]?.files ?? {};
const onDisk = (): string[] => (existsSync(attachmentsDir()) ? readdirSync(attachmentsDir()) : []);
const place = (key: string, id: string): string => pathIn(getAttachment(kept(key)[id])!);
const read = (path: string) => ({ content: '', toolCall: { name: 'read_file', args: { path } } });
const records = (tree: string): string[] => {
  const d = join(agentHomeFor(tree, 'opencode'), 'test-agent', 'sessions');
  return existsSync(d) ? readdirSync(d) : [];
};
const sent = (): string => JSON.stringify([fake.comments, fake.mrs, git(bare, 'log', '--all', '--format=%B')]);
const merge = async (key: string, branch: string): Promise<void> => {
  const iid = fake.mrs.findIndex((m) => m.source_branch === branch) + 1;
  fake.review.shas.set(iid, git(bare, 'rev-parse', branch));
  fake.review.merged.add(iid);
  await list(true);
  await until(async () => (await view(key)).row.state === 'merged', 30_000, 'merged');
};

describe('what is attached to a Jira issue', () => {
  it('Auto: the model sees the picture and has the documents, what cannot be read is told by name and why; what is attached while the agent works is handed over at once; nothing of them leaves; merged, all of it is gone', async () => {
    const i = put(issue('ABC-401', 'Write the limit', 'The limit is in !ekran.png! and in the document.'));
    const pic = fake.files.attach(i, 'ekran.png', bytesOf('picture.png'), { type: 'image/png' });
    const doc = fake.files.attach(i, 'şartname (son).txt', LONG, { type: 'text/plain' });
    const word = fake.files.attach(i, 'word.docx', bytesOf('word.docx'), { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
    const film = fake.files.attach(i, 'ekran kaydı.mp4', Buffer.alloc(5000), { type: 'video/mp4' });
    const lock = fake.files.attach(i, 'gizli.pdf', bytesOf('password.pdf'), { type: 'application/pdf' });
    // before the work: seen in the window, nothing of it is kept
    const before = await shown('ABC-401');
    assert.deepEqual(before.map((f) => [f.id, f.name, f.why]), [[pic, 'ekran.png', undefined], [doc, 'şartname (son).txt', undefined], [word, 'word.docx', undefined], [film, 'ekran kaydı.mp4', 'a video'], [lock, 'gizli.pdf', undefined]]);
    const look = (await svc.call('jira.file', { key: 'ABC-401', id: pic })) as { data: Uint8Array; name: string };
    assert.deepEqual(Buffer.from(look.data), bytesOf('picture.png'));
    assert.match(((await svc.call('jira.file', { key: 'ABC-401', id: doc })) as { text: string }).text, /LIMIT = 4821/);
    await assert.rejects(svc.call('jira.file', { key: 'ABC-401', id: lock }), /gizli\.pdf: it is protected with a password/);
    await assert.rejects(svc.call('jira.file', { key: 'ABC-401', id: '999' }), /not attached to the issue any more/);
    assert.deepEqual(onDisk(), []);

    let late = '';
    let limit = '';
    ctl.script = (user, step, last) => {
      if (/EK = 7/.test(user)) return step === 0 ? write('ek.txt', 'EK = 7\n') : say('ek.txt is written.');
      if (!/ABC-401: Write the limit/.test(user)) return undefined;
      if (step === 0) return read(place('ABC-401', doc));
      if (step === 1) {
        limit = last.trim().split('\n').at(-1)!;
        late ||= fake.files.attach(i, 'ek.txt', 'EK = 7', { type: 'text/plain' });
        return { ...write('limit.txt', `${limit}\n`), after: until(() => kept('ABC-401')[late], 30_000, 'the late file') };
      }
      return say('limit.txt is written.');
    };
    const from = asked.length;
    await svc.call('jira.run', { key: 'ABC-401', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-401');
    const v = await view('ABC-401');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const first = asked.slice(from).find((a) => /ABC-401: Write the limit/.test(a.user))!;
    assert.deepEqual(first.images, [PICTURE]);
    assert.ok(first.user.includes(place('ABC-401', doc)) && first.user.includes('It is too long to stand here'), first.user.slice(-1500));
    assert.match(first.user, /name="word\.docx" kind="Word document/);
    assert.match(first.user, /Not read: gizli\.pdf \(it is protected with a password[^)]*\); ekran kaydı\.mp4 \(a video\)|Not read: ekran kaydı\.mp4 \(a video\); gizli\.pdf \(it is protected/);
    assert.ok(!/\[\[file:/.test(asked.slice(from).map((a) => a.all).join('\n')), 'no mark reaches a model');
    assert.ok(prompts.some((p) => /attached to the issue in Jira that you do not have yet/.test(p) && p.includes('EK = 7')), 'the late one');
    assert.deepEqual([pic, doc, word, late].map((id) => fake.files.asked(id)), [2, 2, 1, 1], 'once for the window, once for the work');
    assert.equal(fake.files.asked(film), 0);
    const branch = fake.mrs.at(-1)!.source_branch;
    assert.equal(git(bare, 'show', `${branch}:limit.txt`), 'LIMIT = 4821');
    assert.equal(git(bare, 'show', `${branch}:ek.txt`), 'EK = 7');
    assert.deepEqual(git(bare, 'diff', '--name-only', `main...${branch}`).split('\n').sort(), ['ek.txt', 'limit.txt']);
    assert.ok(!sent().includes('[[file:'), sent());
    assert.ok(!lines(v.log).some((l) => l.includes('[[file:')), lines(v.log).filter((l) => l.includes('[[file:')).join('\n'));
    // the window: the agent has them, or why not
    assert.deepEqual((await shown('ABC-401')).map((f) => [f.id, f.why]), [[pic, undefined], [doc, undefined], [word, undefined], [film, 'a video'], [lock, 'it is protected with a password – save it without one and attach that'], [late, undefined]]);
    assert.equal(((await svc.call('jira.file', { key: 'ABC-401', id: pic })) as { url: string }).url, PICTURE);
    assert.equal(fake.files.asked(pic), 2, 'what is here is not asked for');
    assert.equal(onDisk().length, 4);
    const tree = (await session(v.session!)).project;
    await until(() => !records(tree).length, 20_000, 'the agent\'s record of the run gone');
    await merge('ABC-401', branch);
    assert.deepEqual(onDisk(), []);
    assert.deepEqual(kept('ABC-401'), {});
  });

  it('Manual: the first message has them, one attached while the person works comes into the conversation, a stopped app keeps them and asks Jira for none of them again; Clean deletes them', async () => {
    const i = put(issue('ABC-402', 'Name the colours', 'As in the picture.'));
    const pic = fake.files.attach(i, 'renkler.png', bytesOf('picture.png'), { type: 'image/png' });
    const local = localProject(bare);
    ctl.script = (user, step) => {
      if (/TON = koyu/.test(user)) return say('koyu.');
      return /ABC-402: Name the colours/.test(user) ? (step === 0 ? write('colours.txt', 'red\n') : say('colours.txt is written.')) : undefined;
    };
    const from = asked.length;
    await svc.call('jira.run', { key: 'ABC-402', source: { kind: 'local', dir: local }, mode: 'manual' });
    const sid = await conversationOf('ABC-402');
    const one = await turnsDone(sid, 1);
    assert.deepEqual(asked.slice(from).find((a) => /ABC-402/.test(a.user))?.images, [PICTURE]);
    assert.match(one.turns[0].text, /Files attached to the issue in Jira:\n\[\[file:[a-z0-9]{12} renkler\.png\]\]/, 'the window shows them in the message');
    const word = fake.files.attach(i, 'ton.txt', 'TON = koyu', { type: 'text/plain' });
    const two = await turnsDone(sid, 2);
    assert.match(two.turns[1].text, /The issue changed while we work[^]*Files attached to the issue in Jira that you do not have yet:\n\[\[file:[a-z0-9]{12} ton\.txt\]\]/);
    assert.ok(prompts.some((p) => /TON = koyu/.test(p)));
    // the app closed and opened: the work goes on in the same conversation, with nothing said twice
    await restartApp();
    assert.equal(onDisk().length, 2);
    await svc.call('jira.run', { key: 'ABC-402' });
    await until(async () => (await view('ABC-402')).manual, 30_000, 'worked on again');
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual((await session(sid)).turns.map((t) => t.text).slice(2), []);
    assert.deepEqual([pic, word].map((id) => fake.files.asked(id)), [1, 1]);
    await svc.call('jira.stop', { key: 'ABC-402' });
    await until(async () => (await view('ABC-402')).row.state !== 'running', 30_000, 'stopped');
    assert.equal(git(local, 'status', '--porcelain').includes('renkler'), false, 'the person\'s folder has nothing of them');
    await svc.call('jira.clean', { key: 'ABC-402' });
    assert.deepEqual(onDisk(), []);
    assert.deepEqual(kept('ABC-402'), {});
  });

  it('after the merge request: a new file with a comment that asks for more is told as new, the others are there again; one deleted in Jira goes from the list', async () => {
    const i = put(issue('ABC-403', 'Write a word', 'One word.'));
    const old = fake.files.attach(i, 'eski.txt', 'ESKI', { type: 'text/plain' });
    const away = fake.files.attach(i, 'silinecek.txt', 'SILINECEK', { type: 'text/plain' });
    ctl.script = (user, step) => {
      if (/# Follow-up/.test(user)) return step === 0 ? write('two.txt', 'two\n') : say('two.txt is written.');
      return /ABC-403/.test(user) ? (step === 0 ? write('one.txt', 'one\n') : say('one.txt is written.')) : undefined;
    };
    await svc.call('jira.run', { key: 'ABC-403', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-403');
    assert.equal((await view('ABC-403')).row.state, 'mr');
    fake.files.detach(i, away);
    const late = fake.files.attach(i, 'yeni.txt', 'YENI', { type: 'text/plain' });
    i.fields.comment.comments.push({ id: '900', body: '@kurultay şimdi yeni dosyadakini yap' });
    const from = prompts.length;
    await svc.call('jira.run', { key: 'ABC-403' });
    await settled('ABC-403');
    const p = prompts.slice(from).find((x) => /# Follow-up/.test(x))!;
    assert.match(p, /Files of the issue that the work so far did not have:\n\[attached: yeni\.txt\]/);
    assert.ok(p.includes('ESKI') && p.includes('YENI') && !p.includes('SILINECEK'), p.slice(-1500));
    assert.deepEqual(Object.keys(kept('ABC-403')).sort(), [old, late].sort());
    assert.equal(fake.files.asked(old), 1);
    // what the conversation of the work shows is what was new
    const s = await session((await view('ABC-403')).session!);
    assert.match(s.turns.at(-1)!.text, /that the work so far did not have/);
    // the one that is gone in Jira stays as long as a message of the conversation names it
    assert.equal(onDisk().length, 3);
    await merge('ABC-403', fake.mrs.at(-1)!.source_branch);
    assert.deepEqual(onDisk(), []);
  });

  it('a Jira that does not give a file: the work goes on without it, the agent and the window are told why, and it is asked for again', async () => {
    const i = put(issue('ABC-404', 'Write a bell', 'x'));
    const never = Array.from({ length: 20 }, () => ({ signIn: true }));
    const login = fake.files.attach(i, 'giriş.png', bytesOf('picture.png'), { type: 'image/png', how: never });
    const denied = fake.files.attach(i, 'yasak.txt', 'YASAK', { type: 'text/plain', how: Array.from({ length: 20 }, () => ({ status: 403 })) });
    const late = fake.files.attach(i, 'sonra.txt', 'SONRA', { type: 'text/plain', how: [{ status: 404 }] });
    let done = false;
    ctl.script = (user, step) => {
      if (/SONRA/.test(user)) { done = true; return say('seen.'); }
      return /ABC-404/.test(user) ? (step === 0 ? { ...write('bell.txt', 'bell\n'), after: until(() => kept('ABC-404')[late], 30_000, 'the file asked for again') } : say('bell.txt is written.')) : undefined;
    };
    const from = prompts.length;
    await svc.call('jira.run', { key: 'ABC-404', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-404');
    const v = await view('ABC-404');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.ok(done, 'handed over when it came');
    const p = prompts.slice(from).find((x) => /ABC-404: Write a bell/.test(x))!;
    assert.match(p, /Files attached to the issue in Jira, not read: [^\n]*giriş\.png \(Jira gave its sign-in page instead of the file – a Jira before 8\.17/);
    assert.match(p, /yasak\.txt \(your account may not read it \(HTTP 403\)\)/);
    const warned = lines(v.log).filter((l) => /is not read:/.test(l));
    assert.equal(warned.length, 3, `each said once: ${warned.join('\n')}`);
    assert.ok(fake.files.asked(login) <= 4 && fake.files.asked(denied) <= 4, 'and not without end');
    // not kept as "cannot be read": the next run asks again
    assert.deepEqual(Object.keys(kept('ABC-404')), [late]);
    assert.deepEqual((await shown('ABC-404')).map((f) => f.why), [undefined, undefined, undefined]);
    await assert.rejects(svc.call('jira.file', { key: 'ABC-404', id: denied }), /your account may not read it/);
    await svc.call('jira.clean', { key: 'ABC-404' });
    assert.deepEqual(onDisk(), []);
  });

  it('pictures no model takes as they are: the window makes them ready – without one they are told by name; the window that does not answer holds nothing up', async () => {
    const i = put(issue('ABC-405', 'Look', 'x'));
    const bmp = fake.files.attach(i, 'eski.bmp', bytesOf('old.bmp'), { type: 'image/bmp' });
    ctl.script = (user, step) => (/ABC-405/.test(user) ? (step === 0 ? write('look.txt', 'look\n') : say('Written.')) : undefined);
    const from = asked.length;
    await svc.call('jira.run', { key: 'ABC-405', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-405');
    assert.match(asked.slice(from).find((a) => /ABC-405/.test(a.user))!.user, /not read: eski\.bmp \(this BMP picture cannot be read – save it as PNG\)/);
    assert.match((await shown('ABC-405'))[0].why!, /BMP/);
    // (the window can show it all the same)
    assert.deepEqual(Buffer.from(((await svc.call('jira.file', { key: 'ABC-405', id: bmp })) as { data: Uint8Array }).data), bytesOf('old.bmp'));
    await svc.call('jira.clean', { key: 'ABC-405' });
    // the window is there: it takes the picture and gives what it made of it
    assert.deepEqual(await svc.call('pictures.next'), {});
    const told: string[] = [];
    const hear = (c: { topic: string }) => void (c.topic === 'picture' && void (async () => {
      const x = (await svc.call('pictures.next')) as { id: string; name: string; data: Uint8Array };
      told.push(x.name);
      assert.deepEqual(Buffer.from(x.data), bytesOf('old.bmp'));
      await svc.call('pictures.seen', { id: x.id, view: PICTURE, width: 160, height: 90 });
    })());
    svc.on('change', hear);
    const then = asked.length;
    await svc.call('jira.run', { key: 'ABC-405', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-405');
    svc.off('change', hear);
    assert.deepEqual(told, ['eski.bmp']);
    const a = asked.slice(then).find((x) => /ABC-405/.test(x.user))!;
    assert.deepEqual(a.images, [PICTURE]);
    assert.match(a.user, /<file name="eski\.bmp" kind="picture"/);
    assert.deepEqual((await shown('ABC-405')).map((f) => f.why), [undefined]);
    await svc.call('jira.clean', { key: 'ABC-405' });
    assert.deepEqual(onDisk(), []);
  });
});
