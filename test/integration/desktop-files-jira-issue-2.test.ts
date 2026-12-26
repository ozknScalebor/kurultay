import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, beforeEach, describe, it } from 'node:test';
import { attachmentsDir, filesIn, removeAttachment } from '../../src/attachments/store.js';
import { bytesOf } from '../attachment-files.js';
import { asked, bare, ctl, fake, git, handOn, issue, list, lines, localProject, prompts, repoUrl, restartApp, SECOND, session, settled, svc, until, useJiraKit, useModels, view, type Issue } from '../jira-modes-kit.js';
import { conversationOf, fromServer, say, turnsDone, write } from '../jira/jira-scenario-kit.js';

/**
 * What is attached to a Jira issue, on: which model gets a picture, files of today's and the old Office formats, two of
 * one name, one too large; the places a work is done in, a Stop in the middle, an app that was closed; Jira Cloud.
 */
type Shown = { id: string; name: string; size: number; why?: string };
const BLIND = 'mock-coder-strong';
const CLOUD = 'https://sirket.atlassian.net';
const PICTURE = `data:image/png;base64,${bytesOf('picture.png').toString('base64')}`;
const PNG = { type: 'image/png' };
const TXT = { type: 'text/plain' };

// (a Jira Cloud is known by its name: what it is asked goes to the stand-in)
useJiraKit({ fetch: (u, i) => fetch(String(u instanceof Request ? u.url : u).replace(CLOUD, fake.url), i) }, [BLIND]);

const put = (i: Issue): Issue => { fake.issues.push(i); return i; };
const shown = async (key: string): Promise<Shown[]> => ((await view(key)) as unknown as { files: Shown[] }).files;
const state = (key: string): { files?: Record<string, string>; status?: string } => (JSON.parse(readFileSync(join(process.env.KURULTAY_HOME!, 'jira-state.json'), 'utf8')) as { issues: Record<string, { files?: Record<string, string>; status?: string }> }).issues[key] ?? {};
const kept = (key: string): Record<string, string> => state(key).files ?? {};
const onDisk = (): string[] => (existsSync(attachmentsDir()) ? readdirSync(attachmentsDir()) : []);
const auto = async (key: string): Promise<void> => {
  await svc.call('jira.run', { key, source: fromServer(repoUrl(), 'main'), mode: 'auto' });
  await settled(key);
};
const over = async (key: string): Promise<void> => {
  await svc.call('jira.clean', { key });
  assert.deepEqual([onDisk(), kept(key)], [[], {}]);
};
// (what a test that failed left is not the next one's)
beforeEach(() => onDisk().forEach((id) => removeAttachment(id)));
const warned = (l: string[]): string[] => l.filter((x) => /does not see pictures/.test(x));

describe('a picture attached to a Jira issue, and the model', () => {
  before(() => useModels([BLIND, SECOND]));

  it('Auto takes a model that sees; without a picture it is the better one that works, and one that comes later is given to one that sees', async () => {
    const i = put(issue('ABC-411', 'Draw it', 'As in the picture.'));
    fake.files.attach(i, 'ekran.png', bytesOf('picture.png'), PNG);
    ctl.script = (user, step) => (/ABC-411/.test(user) ? (step === 0 ? write('a.txt', 'a\n') : say('Written.')) : undefined);
    let from = asked.length;
    await auto('ABC-411');
    const mine = asked.slice(from).filter((a) => /ABC-411/.test(a.user));
    assert.deepEqual([[...new Set(mine.map((a) => a.model))], mine[0].images], [[SECOND], [PICTURE]]);
    assert.deepEqual(warned(lines((await view('ABC-411')).log)), []);
    await over('ABC-411');

    const j = put(issue('ABC-412', 'Write it', 'No picture yet.'));
    let late = '';
    ctl.script = (user, step) => {
      if (/that you do not have yet/.test(user)) return step === 0 ? write('b.txt', 'b\n') : say('Seen.');
      if (!/ABC-412/.test(user)) return undefined;
      late ||= fake.files.attach(j, 'sonra.png', bytesOf('picture.png'), PNG);
      return step === 0 ? { ...write('a.txt', 'a\n'), after: until(() => kept('ABC-412')[late], 30_000, 'the late picture') } : say('Written.');
    };
    from = asked.length;
    await auto('ABC-412');
    const all = asked.slice(from).filter((a) => /ABC-412|that you do not have yet/.test(a.user));
    assert.equal(all[0].model, BLIND, 'the better one, while there is no picture');
    const then = all.filter((a) => /that you do not have yet/.test(a.user));
    assert.deepEqual([[...new Set(then.map((a) => a.model))], then[0].images], [[SECOND], [PICTURE]]);
    const v = await view('ABC-412');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.deepEqual(warned(lines(v.log)).map((x) => x.trim()), [`${SECOND} goes on with it: there is a picture now, and ${BLIND} does not see pictures`]);
    await over('ABC-412');
  });

  it('a model chosen by the person stays, and it is said that it does not see: in Run\'s window before, in the log of the work, to the model itself', async () => {
    const i = put(issue('ABC-413', 'Look at it', 'As in the picture.'));
    fake.files.attach(i, 'ekran.png', bytesOf('picture.png'), PNG);
    fake.files.attach(i, 'bozuk.png', Buffer.alloc(0), PNG);
    await list(true);
    assert.equal(((await svc.call('jira.place', { key: 'ABC-413' })) as { pictures: number }).pictures, 1);
    let late = '';
    ctl.script = (user, step) => {
      if (/that you do not have yet/.test(user)) return say('It is there.');
      if (!/ABC-413/.test(user)) return undefined;
      late ||= fake.files.attach(i, 'sonra.png', bytesOf('picture.png'), PNG);
      return step === 0 ? { ...write('a.txt', 'a\n'), after: until(() => kept('ABC-413')[late], 30_000, 'the late picture') } : say('Written.');
    };
    const from = asked.length;
    await svc.call('jira.setModel', { key: 'ABC-413', model: BLIND });
    await auto('ABC-413');
    const all = asked.slice(from).filter((a) => /ABC-413|that you do not have yet/.test(a.user));
    assert.deepEqual([...new Set(all.map((a) => a.model))], [BLIND]);
    assert.ok(all.every((a) => !a.images.length));
    assert.match(all[0].user, /<file name="ekran\.png" kind="picture" path="[^"]+">[^<]*<\/file>\n\[A picture was given here, but you cannot see pictures\./);
    const w = warned(lines((await view('ABC-413')).log));
    // (the one that came while it worked is a message of its own)
    assert.ok(w.length === 2 && w.every((x) => /^BLIND does not see pictures \(it did not read the number in the test's picture – it answered “[^”]+”\): it is told that they are there, not what is on them – choose another model beside Run$/.test(x.trim().replace(BLIND, 'BLIND'))), w.join('\n'));
    await over('ABC-413');
    // worked on with the person: said in the conversation, too
    await svc.call('jira.run', { key: 'ABC-413', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    const s = await turnsDone(await conversationOf('ABC-413'), 1);
    assert.equal(warned(lines((s.turns[0] as unknown as { log?: Parameters<typeof lines>[0] }).log)).length, 1, JSON.stringify(s.turns[0]).slice(0, 3000));
    await svc.call('jira.stop', { key: 'ABC-413' });
    await until(async () => (await view('ABC-413')).row.state !== 'running', 30_000, 'stopped');
    await over('ABC-413');
    await useModels([BLIND]);
  });

  it('its server took no pictures, and is started anew while the agent works: a note gives it the issue\'s picture, too', async () => {
    await useModels([SECOND]);
    const i = put(issue('ABC-414', 'Look at it', 'As in the picture.'));
    fake.files.attach(i, 'ekran.png', bytesOf('picture.png'), PNG);
    let eyes = false;
    let given!: () => void;
    const note = new Promise<void>((r) => { given = r; });
    ctl.script = (user, step) => {
      if (!/ABC-414|look again/.test(user)) return undefined;
      if (asked.at(-1)!.images.length && !eyes) return { status: 500, error: 'image input is not supported' };
      return step === 0 && !/look again/.test(user) ? { ...write('a.txt', 'a\n'), after: note } : say('Done.');
    };
    const from = asked.length;
    const mine = () => asked.slice(from).filter((a) => /ABC-414|look again/.test(a.user));
    await svc.call('jira.run', { key: 'ABC-414', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await until(() => mine().length === 2, 60_000, 'the first request, without the picture');
    eyes = true;
    await svc.call('goals.add', { key: 'ABC-414', text: 'look again' });
    given();
    await settled('ABC-414');
    assert.deepEqual(mine().map((a) => [/look again/.test(a.user), a.images.length]).slice(0, 2), [[false, 1], [false, 0]]);
    assert.deepEqual(mine().find((a) => /look again/.test(a.user))?.images, [PICTURE]);
    assert.equal(warned(lines((await view('ABC-414')).log)).length, 1);
    await over('ABC-414');
    await useModels([BLIND]);
  });
});

describe('the files of a Jira issue, wherever it is worked on', () => {
  it('.docx and .xlsx, the old .doc and .xls: the agent reads what is in them; the old .ppt is told by name and what to do; of two with one name the newest has it; one too large is not fetched', async () => {
    const i = put(issue('ABC-421', 'Read them', 'All that is attached.'));
    const ms = 'application/msword';
    fake.files.attach(i, 'word.docx', bytesOf('word.docx'));
    fake.files.attach(i, 'eski.doc', bytesOf('old.doc'), { type: ms });
    fake.files.attach(i, 'tablo.xls', bytesOf('old.xls'), { type: 'application/vnd.ms-excel' });
    fake.files.attach(i, 'sunum.ppt', bytesOf('old.ppt'));
    fake.files.attach(i, 'log.txt', 'ESKI LOG', { ...TXT, created: '2026-12-01T09:30:00.000+0000' });
    fake.files.attach(i, 'log.txt', 'YENI LOG', TXT);
    const huge = fake.files.attach(i, 'dump.txt', 'x', { ...TXT, size: 80 * 1024 * 1024 });
    ctl.script = (user, step) => (/ABC-421/.test(user) ? (step === 0 ? write('a.txt', 'a\n') : say('Written.')) : undefined);
    const from = asked.length;
    await auto('ABC-421');
    const { user } = asked.slice(from).find((a) => /ABC-421/.test(a.user))!;
    assert.match(user, /name="eski\.doc" kind="Word document" path=/);
    assert.match(user, /name="tablo\.xls" kind="Excel workbook, 4 sheets" path=/);
    for (const x of ['1.250,00 TL', '| 5 | Toplam |', 'YENI LOG', 'ESKI LOG', 'log (older, 2026-12-01 09.30).txt']) assert.ok(user.includes(x), `${x}\n${user}`);
    assert.match(user, /Not read: dump\.txt \(it is too large – 80 MB, and a file may have 50 MB\); sunum\.ppt \(the old \.ppt format cannot be read – save it as a PowerPoint presentation \(\.pptx\)\)/);
    assert.equal(fake.files.asked(huge), 0);
    // the window shows the text of the old one, too
    const doc = (await shown('ABC-421')).find((f) => f.name === 'eski.doc')!;
    assert.match(((await svc.call('jira.file', { key: 'ABC-421', id: doc.id })) as { text: string }).text, /1\.250,00 TL/);
    await over('ABC-421');
  });

  it('merged, but there is more in its work tree: the files stay with it, until Clean', async () => {
    const i = put(issue('ABC-422', 'Keep it', 'x'));
    fake.files.attach(i, 'not.txt', 'NOT', TXT);
    ctl.script = (user, step) => (/ABC-422/.test(user) ? (step === 0 ? write('a.txt', 'a\n') : say('Written.')) : undefined);
    await auto('ABC-422');
    const tree = (await session((await view('ABC-422')).session!)).project;
    writeFileSync(join(tree, 'mine.txt'), 'not committed\n');
    const branch = fake.mrs.at(-1)!.source_branch;
    fake.review.shas.set(fake.mrs.length, git(bare, 'rev-parse', branch));
    fake.review.merged.add(fake.mrs.length);
    await list(true);
    await until(async () => (await view('ABC-422')).row.state === 'merged', 30_000, 'merged');
    assert.match((await view('ABC-422')).row.detail, /its work tree is kept/);
    assert.deepEqual([onDisk().length, Object.keys(kept('ABC-422')).length], [1, 1]);
    // (what nobody names is swept when the app starts)
    await restartApp();
    assert.equal(onDisk().length, 1);
    await over('ABC-422');
  });

  it('In project, worked on with the person: the files are in no folder of theirs, nothing of them is committed; finished, they stay for the next Run – until the conversation is deleted', async () => {
    const i = put(issue('ABC-423', 'In my folder', 'x'));
    fake.files.attach(i, 'not.txt', 'NOT = 1', TXT);
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-423/.test(user) ? (step === 0 ? write('src/a.js', 'export const a = 1;\n') : say('Written.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-423', source: { kind: 'local', dir: local, inPlace: true }, mode: 'manual' });
    const sid = await conversationOf('ABC-423');
    await turnsDone(sid, 1);
    assert.ok(prompts.some((p) => /ABC-423/.test(p) && p.includes('NOT = 1')));
    assert.deepEqual(git(local, 'status', '--porcelain', '-uall').split('\n').map((l) => l.trim()).sort(), ['?? mine.txt', '?? src/a.js', 'M DEV.md']);
    await handOn('ABC-423', { files: ['src/a.js'], stay: true });
    await until(async () => (await view('ABC-423')).row.state !== 'running', 30_000, 'finished');
    assert.equal(onDisk().length, 1);
    await svc.call('sessions.remove', { id: sid });
    assert.deepEqual([onDisk(), kept('ABC-423')], [[], {}]);
    // the next Run asks Jira for them again: they are nothing new
    const from = prompts.length;
    await svc.call('jira.run', { key: 'ABC-423' });
    await turnsDone(await conversationOf('ABC-423'), 1);
    const p = prompts.slice(from).find((x) => /ABC-423/.test(x))!;
    assert.ok(p.includes('NOT = 1') && !/did not have/.test(p), p.slice(-1500));
    await svc.call('jira.stop', { key: 'ABC-423' });
    await until(async () => (await view('ABC-423')).row.state !== 'running', 30_000, 'stopped');
    await over('ABC-423');
  });

  it('Stop while Jira is still giving a file: it ends at once with nothing half left; the next Run asks for it again', async () => {
    const i = put(issue('ABC-424', 'Stop it', 'x'));
    let go = (): void => undefined;
    const slow = fake.files.attach(i, 'yavas.txt', 'YAVAS', { ...TXT, how: [{ after: new Promise<void>((r) => { go = r; }) }] });
    ctl.script = (user, step) => (/ABC-424/.test(user) ? (step === 0 ? write('a.txt', 'a\n') : say('Written.')) : undefined);
    const from = prompts.length;
    await svc.call('jira.run', { key: 'ABC-424', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await until(() => fake.files.asked(slow), 60_000, 'the file asked for');
    const t = Date.now();
    await svc.call('jira.stop', { key: 'ABC-424' });
    await settled('ABC-424');
    assert.ok(Date.now() - t < 10_000, `${Date.now() - t} ms`);
    go();
    assert.deepEqual([onDisk(), prompts.slice(from).filter((p) => /ABC-424/.test(p))], [[], []]);
    await auto('ABC-424');
    assert.ok(prompts.slice(from).some((p) => /ABC-424/.test(p) && p.includes('YAVAS')));
    assert.equal((await view('ABC-424')).row.state, 'mr');
    await over('ABC-424');
  });

  it('attached while the app was closed: the conversation gets it when the work goes on, and only that', async () => {
    const i = put(issue('ABC-425', 'Go on', 'x'));
    fake.files.attach(i, 'bir.txt', 'BIR', TXT);
    ctl.script = (user, step) => (/IKI/.test(user) ? say('Seen.') : /ABC-425/.test(user) ? (step === 0 ? write('a.txt', 'a\n') : say('Written.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-425', source: { kind: 'local', dir: localProject(bare) }, mode: 'manual' });
    const sid = await conversationOf('ABC-425');
    await turnsDone(sid, 1);
    await svc.call('jira.stop', { key: 'ABC-425' });
    await until(async () => (await view('ABC-425')).row.state !== 'running', 30_000, 'stopped');
    fake.files.attach(i, 'iki.txt', 'IKI', TXT);
    await restartApp();
    await svc.call('jira.run', { key: 'ABC-425' });
    const s = await turnsDone(sid, 2);
    assert.deepEqual(filesIn(s.turns[1].text).map((f) => f.name), ['iki.txt'], s.turns[1].text);
    await svc.call('jira.stop', { key: 'ABC-425' });
    await until(async () => (await view('ABC-425')).row.state !== 'running', 30_000, 'stopped');
    await over('ABC-425');
  });
});

describe('Jira Cloud', () => {
  it('the files come from its API with the e-mail and the API token; the window shows them', async () => {
    await useModels([BLIND], (cfg) => (cfg.jira = { url: CLOUD, token: 'api', username: 'a@example.com' }));
    const i = put(issue('ABC-431', 'In the cloud', 'x'));
    const id = fake.files.attach(i, 'bulut.txt', 'BULUT', { ...TXT, cloud: true });
    await list(true);
    assert.equal(((await svc.call('jira.file', { key: 'ABC-431', id })) as { text: string }).text.trim(), 'BULUT');
    ctl.script = (user, step) => (/ABC-431/.test(user) ? (step === 0 ? write('a.txt', 'a\n') : say('Written.')) : undefined);
    const from = prompts.length;
    await auto('ABC-431');
    assert.ok(prompts.slice(from).some((p) => /ABC-431/.test(p) && p.includes('BULUT')));
    const auth = `Basic ${Buffer.from('a@example.com:api').toString('base64')}`;
    assert.deepEqual(fake.files.reads.filter((x) => x.id === id).map((x) => [x.url, x.auth]), Array.from({ length: 2 }, () => [`/rest/api/2/attachment/content/${id}?redirect=false`, auth]));
    await over('ABC-431');
  });
});
