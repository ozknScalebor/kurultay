import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { attachmentsDir, filesIn, removeAttachment } from '../../src/attachments/store.js';
import { bytesOf } from '../attachment-files.js';
import { bare, ctl, fake, git, gitOf, handOn, issue, list, localProject, prompts, repoUrl, restartApp, session, settled, svc, until, useJiraKit, useModels, view, type Issue } from '../jira-modes-kit.js';
import { conversationOf, fromServer, say, turnsDone, write } from '../jira/jira-scenario-kit.js';

/**
 * What is attached to a Jira issue, and what the person does at that moment: the merge request is asked for, the
 * conversation is deleted, more is asked for with a file, or after the merge.
 */
const TXT = { type: 'text/plain' };
useJiraKit();

const put = (i: Issue): Issue => { fake.issues.push(i); return i; };
const state = (key: string): { files?: Record<string, string>; requests?: string[] } => (JSON.parse(readFileSync(join(process.env.KURULTAY_HOME!, 'jira-state.json'), 'utf8')) as { issues: Record<string, { files?: Record<string, string>; requests?: string[] }> }).issues[key] ?? {};
const onDisk = (): string[] => (existsSync(attachmentsDir()) ? readdirSync(attachmentsDir()) : []);
const over = (key: string): Promise<unknown> => until(async () => !(await view(key)).manual, 30_000, 'the end of the work');
const comment = (i: Issue, id: string, body: string): unknown => i.fields.comment.comments.push({ id, body });
/** a Manual work in its own work tree with one commit in it, ready to be handed on */
async function ready(key: string): Promise<{ i: Issue; sid: string; g: Awaited<ReturnType<typeof gitOf>> }> {
  const i = put(issue(key, 'With me', 'x'));
  ctl.script = (user, step) => (user.includes(key) ? (step === 0 ? write('src/a.js', 'export const a = 1;\n') : say('Written.')) : say('Seen.'));
  await svc.call('jira.run', { key, source: { kind: 'local', dir: localProject(bare) }, mode: 'manual' });
  const sid = await conversationOf(key);
  await turnsDone(sid, 1);
  const g = await gitOf(key);
  const r = await g.commit(['src/a.js'], 'feat: a');
  if (r.ask) await g.commit(['src/a.js'], 'feat: a', { name: r.ask.name });
  return { i, sid, g };
}
beforeEach(() => onDisk().forEach((id) => removeAttachment(id)));

describe('the work is handed on as something comes to the issue', () => {
  it('Create merge request right after a file was attached, and after a comment: it is opened, no agent starts by itself, the next Run has both', async () => {
    await useModels(['mock-coder-strong'], (cfg) => { (cfg.jira as { pollSeconds: number }).pollSeconds = 30; });
    const { i, sid, g } = await ready('ABC-451');
    const before = fake.mrs.length;
    fake.files.attach(i, 'sonuc.txt', 'SONUC = 3', TXT);
    comment(i, '951', '@kurultay başlığı kısalt');
    assert.match(String((await g.request({})).text), /opened/);
    await over('ABC-451');
    assert.deepEqual([fake.mrs.length - before, (await session(sid)).turns.length], [1, 1]);
    await svc.call('jira.run', { key: 'ABC-451' });
    const s = await turnsDone(sid, 2);
    assert.ok(/başlığı kısalt/.test(s.turns[1].text) && filesIn(s.turns[1].text).some((f) => f.name === 'sonuc.txt'), s.turns[1].text);
    await svc.call('jira.stop', { key: 'ABC-451' });
    await over('ABC-451');
    await svc.call('jira.clean', { key: 'ABC-451' });
  });

  it('Finish while a large file is still coming: it does not wait for it, and nothing of the file is kept', async () => {
    await useModels(['mock-coder-strong'], (cfg) => { (cfg.jira as { pollSeconds: number }).pollSeconds = 0.5; });
    const { i, sid, g } = await ready('ABC-452');
    await g.push();
    let go = (): void => undefined;
    const id = fake.files.attach(i, 'dokum.txt', 'DOKUM', { ...TXT, how: [{ after: new Promise<void>((r) => { go = r; }) }] });
    await until(() => fake.files.asked(id), 60_000, 'the file asked for');
    const at = Date.now();
    await svc.call('jira.finish', { key: 'ABC-452' });
    await over('ABC-452');
    assert.ok(Date.now() - at < 20_000, String(Date.now() - at));
    go();
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual([onDisk(), (await session(sid)).turns.length], [[], 1]);
    await svc.call('jira.clean', { key: 'ABC-452' });
  });

  it('the app was opened again, and a file and a comment came meanwhile: the merge request is opened, no agent starts by itself, the next Run has both', async () => {
    // (the app that is closed here lives on in this process, with its look at the issue: not while the other tests run)
    await useModels(['mock-coder-strong'], (cfg) => { (cfg.jira as { pollSeconds: number }).pollSeconds = 600; });
    const { i, sid } = await ready('ABC-459');
    await restartApp();
    fake.files.attach(i, 'sonuc.txt', 'SONUC = 3', TXT);
    comment(i, '959', '@kurultay başlığı kısalt');
    const [mrs, from, said] = [fake.mrs.length, prompts.length, fake.comments.length];
    assert.match(String((await (await gitOf('ABC-459')).request({})).text), /opened/);
    await over('ABC-459');
    assert.deepEqual([fake.mrs.length - mrs, prompts.length - from, (await session(sid)).turns.length], [1, 0, 1]);
    const words = fake.comments.slice(said).map((c) => c.body).join('\n');
    assert.ok(/opened a merge request/.test(words) && !/kısalt|sonuc/.test(words), `what nobody did is not told as done: ${words}`);
    // (still there after another start of the app)
    await restartApp();
    await svc.call('jira.run', { key: 'ABC-459' });
    const s = await turnsDone(sid, 2);
    assert.ok(/başlığı kısalt/.test(s.turns[1].text), s.turns[1].text);
    assert.deepEqual(filesIn(s.turns[1].text).map((f) => f.name), ['sonuc.txt'], 'told once');
    // done now, and handed on: it is not said again
    await (await gitOf('ABC-459')).push();
    await svc.call('jira.finish', { key: 'ABC-459' });
    await over('ABC-459');
    assert.deepEqual(state('ABC-459').requests, []);
    await svc.call('jira.clean', { key: 'ABC-459' });
  });

  it('a comment that came in the second before is not lost, and not told as done: the next Run has it', async () => {
    await useModels(['mock-coder-strong'], (cfg) => { (cfg.jira as { pollSeconds: number }).pollSeconds = 0.1; });
    const { i, sid, g } = await ready('ABC-453');
    // (the look has it, the conversation takes such words once in a second: the press falls between the two)
    const run = (svc as unknown as { manualRuns: Map<string, { manual: { finish: (end: unknown) => Promise<void> } }> }).manualRuns.get('ABC-453')!;
    const finish = run.manual.finish;
    run.manual.finish = async (end) => {
      comment(i, '953', '@kurultay rengi değiştir');
      await until(() => JSON.stringify(state('ABC-453')).includes('rengi değiştir'), 30_000, 'the comment read');
      return finish(end);
    };
    const said = fake.comments.length;
    assert.match(String((await g.request({})).text), /opened/);
    await over('ABC-453');
    const words = fake.comments.slice(said).map((c) => c.body).join('\n');
    assert.ok(/opened a merge request/.test(words) && !words.includes('rengi'), words);
    assert.equal((await session(sid)).turns.length, 1);
    await svc.call('jira.run', { key: 'ABC-453' });
    const s = await turnsDone(sid, 2);
    assert.ok(s.turns[1].text.includes('rengi değiştir'), s.turns[1].text);
    await svc.call('jira.stop', { key: 'ABC-453' });
    await over('ABC-453');
    await svc.call('jira.clean', { key: 'ABC-453' });
  });
});

describe('a comment and a file', () => {
  it('a comment written while a large file is fetched reaches the agent at once, the file when it is there', async () => {
    await useModels(['mock-coder-strong'], (cfg) => { (cfg.jira as { pollSeconds: number }).pollSeconds = 0.5; });
    const i = put(issue('ABC-454', 'Do not wait', 'x'));
    let go = (): void => undefined;
    let id = '';
    let let_ = (): void => undefined;
    const held = new Promise<void>((r) => { let_ = r; });
    ctl.script = (user, step) => {
      if (/bunu yapma/.test(user) || /DOKUM/.test(user)) return say('Seen.');
      if (!/ABC-454/.test(user)) return undefined;
      if (step > 0) return say('Written.');
      return { ...write('a.txt', 'a\n'), after: held };
    };
    await svc.call('jira.run', { key: 'ABC-454', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await until(() => prompts.some((p) => /ABC-454/.test(p)), 60_000, 'the agent at work');
    id = fake.files.attach(i, 'dokum.txt', 'DOKUM', { ...TXT, how: [{ after: new Promise<void>((r) => { go = r; }) }] });
    await until(() => fake.files.asked(id), 60_000, 'the file asked for');
    comment(i, '954', '@kurultay bunu yapma');
    await until(() => JSON.stringify(state('ABC-454')).includes('bunu yapma'), 20_000, 'the comment read beside the file');
    assert.equal(fake.files.asked(id), 1, 'and the file is not asked for a second time meanwhile');
    let_();
    await until(() => prompts.some((p) => /bunu yapma/.test(p)), 30_000, 'the comment with the agent');
    go();
    await settled('ABC-454');
    assert.ok(prompts.some((p) => p.includes('DOKUM')));
    assert.equal(fake.files.asked(id), 1);
    await svc.call('jira.clean', { key: 'ABC-454' });
  });

  it('more is asked for in a comment, with a file: the commit says what was asked, not the file\'s name; a file alone is named', async () => {
    const i = put(issue('ABC-455', 'Sum', 'x'));
    ctl.script = (user, step) => (/ABC-455/.test(user) ? (step === 0 ? write(/TEK/.test(user) ? 'c.txt' : /kısalt/.test(user) ? 'b.txt' : 'a.txt', 'a\n') : say('Written.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-455', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-455');
    comment(i, '955', '@kurultay başlığı kısalt');
    fake.files.attach(i, 'yeni.txt', 'YENI', TXT);
    const from = prompts.length;
    await svc.call('jira.run', { key: 'ABC-455' });
    await settled('ABC-455');
    const said = git(bare, 'log', '-1', '--format=%B', fake.mrs.at(-1)!.source_branch);
    assert.match(said, /^Follow-up: .*başlığı kısalt$/m);
    assert.ok(!said.includes('yeni.txt'), said);
    assert.ok(prompts.slice(from).some((p) => /did not have:\n/.test(p) && p.includes('YENI')), 'the agent is told that it is new');
    fake.files.attach(i, 'tek.txt', 'TEK', TXT);
    await svc.call('jira.run', { key: 'ABC-455' });
    await settled('ABC-455');
    assert.match(git(bare, 'log', '-1', '--format=%B', fake.mrs.at(-1)!.source_branch), /^Follow-up: .*tek\.txt/m);
    // asked for in a comment, stopped in the middle, and a file came before it went on: still what was asked
    comment(i, '956', '@kurultay rengi değiştir');
    let go = (): void => undefined;
    const held = new Promise<void>((r) => { go = r; });
    ctl.script = (user, step) => (/ABC-455/.test(user) ? (step === 0 ? { ...write('d.txt', 'a\n'), after: held } : say('Written.')) : undefined);
    const at = prompts.length;
    await svc.call('jira.run', { key: 'ABC-455' });
    await until(() => prompts.slice(at).some((p) => /rengi değiştir/.test(p)), 30_000, 'the agent at work');
    await svc.call('jira.stop', { key: 'ABC-455' });
    go();
    await settled('ABC-455');
    fake.files.attach(i, 'son.txt', 'SON', TXT);
    ctl.script = (user, step) => (/ABC-455/.test(user) ? (step === 0 ? write('e.txt', 'a\n') : say('Written.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-455' });
    await settled('ABC-455');
    assert.match(git(bare, 'log', '-1', '--format=%B', fake.mrs.at(-1)!.source_branch), /^Follow-up: .*rengi değiştir$/m);
    await svc.call('jira.clean', { key: 'ABC-455' });
  });
});

describe('the files of an issue and its conversation', () => {
  it('In project, more work after the merge: the conversation stays and has its files – they are not told as new, a new one is', async () => {
    const i = put(issue('ABC-456', 'In my folder', 'x'));
    fake.files.attach(i, 'not.txt', 'NOT = 1', TXT);
    ctl.script = (user, step) => (/ABC-456/.test(user) ? (step === 0 ? write('src/a.js', 'export const a = 1;\n') : say('Written.')) : say('Seen.'));
    await svc.call('jira.run', { key: 'ABC-456', source: { kind: 'local', dir: localProject(bare), inPlace: true }, mode: 'manual' });
    const sid = await conversationOf('ABC-456');
    await turnsDone(sid, 1);
    await handOn('ABC-456', { files: ['src/a.js'] });
    await settled('ABC-456');
    const iid = fake.mrs.length;
    fake.review.shas.set(iid, git(bare, 'rev-parse', fake.mrs.at(-1)!.source_branch));
    fake.review.merged.add(iid);
    await list(true);
    await until(async () => (await view('ABC-456')).row.state === 'merged', 30_000, 'merged');
    const kept = onDisk();
    assert.equal(kept.length, 1, 'the conversation names it');
    comment(i, '956', '@kurultay biraz daha');
    fake.files.attach(i, 'yeni.txt', 'YENI = 2', TXT);
    await svc.call('jira.run', { key: 'ABC-456' });
    const s = await turnsDone(sid, 2);
    assert.deepEqual(filesIn(s.turns[1].text).map((f) => f.name), ['yeni.txt'], s.turns[1].text);
    assert.ok(onDisk().length === 2 && onDisk().includes(kept[0]));
    await svc.call('jira.stop', { key: 'ABC-456' });
    await over('ABC-456');
    // the conversation is deleted: they go with it
    await svc.call('sessions.remove', { id: sid });
    assert.deepEqual([onDisk(), state('ABC-456').files], [[], undefined]);
    await svc.call('jira.clean', { key: 'ABC-456' });
  });

  it('the conversation is deleted while the work is the person\'s turn: its files go when that work ends', async () => {
    const i = put(issue('ABC-457', 'With me', 'x'));
    fake.files.attach(i, 'not.txt', 'NOT', TXT);
    ctl.script = () => say('Seen.');
    await svc.call('jira.run', { key: 'ABC-457', source: { kind: 'local', dir: localProject(bare) }, mode: 'manual' });
    const sid = await conversationOf('ABC-457');
    await turnsDone(sid, 1);
    await svc.call('sessions.remove', { id: sid });
    await svc.call('jira.stop', { key: 'ABC-457' });
    await over('ABC-457');
    await until(() => !onDisk().length, 10_000, 'the files gone');
    assert.equal(state('ABC-457').files, undefined);
    await svc.call('jira.clean', { key: 'ABC-457' });
  });

  it('worked on by the command line, which keeps no files: the issue\'s page shows its pictures as ever', async () => {
    const i = put(issue('ABC-458', 'Pictures', 'x'));
    fake.files.attach(i, 'ekran.png', bytesOf('picture.png'), { type: 'image/png' });
    ctl.script = (user, step) => (/ABC-458/.test(user) ? (step === 0 ? write('a.txt', 'a\n') : say('Written.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-458', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-458');
    type Files = { files: Array<{ id: string; picture?: boolean }> };
    assert.equal(((await view('ABC-458')) as unknown as Files).files[0].picture, true);
    onDisk().forEach((id) => removeAttachment(id));
    const [f] = ((await view('ABC-458')) as unknown as Files).files;
    assert.equal(f.picture, true);
    assert.ok((await svc.call('jira.file', { key: 'ABC-458', id: f.id }) as { data?: string }).data);
    await svc.call('jira.clean', { key: 'ABC-458' });
  });
});
