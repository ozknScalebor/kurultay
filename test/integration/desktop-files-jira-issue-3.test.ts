import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { attachmentsDir, filesIn, removeAttachment } from '../../src/attachments/store.js';
import { bare, ctl, fake, git, issue, lines, list, localProject, prompts, repoUrl, settled, svc, until, useJiraKit, view, type Issue } from '../jira-modes-kit.js';
import { conversationOf, fromServer, say, turnsDone, write } from '../jira/jira-scenario-kit.js';

/**
 * What is attached to a Jira issue while other things happen: the agent ends as a file is still coming, a comment comes
 * with it, a Stop, more work after a merge, a new version of a file, a script that is attached.
 */
type State = { files?: Record<string, string>; status?: string; requests?: string[] };
const TXT = { type: 'text/plain' };
useJiraKit();

const put = (i: Issue): Issue => { fake.issues.push(i); return i; };
const state = (key: string): State => (JSON.parse(readFileSync(join(process.env.KURULTAY_HOME!, 'jira-state.json'), 'utf8')) as { issues: Record<string, State> }).issues[key] ?? {};
const onDisk = (): string[] => (existsSync(attachmentsDir()) ? readdirSync(attachmentsDir()) : []);
const start = (key: string): Promise<unknown> => svc.call('jira.run', { key, source: fromServer(repoUrl(), 'main'), mode: 'auto' });
const names = (text: string): string[] => filesIn(text).map((f) => f.name);
/** a file Jira gives only when it is told to */
const held = (i: Issue, name: string, text: string): { id: string; go: () => void } => {
  let go = (): void => undefined;
  const id = fake.files.attach(i, name, text, { ...TXT, how: [{ after: new Promise<void>((r) => { go = r; }) }] });
  return { id, go: () => go() };
};
beforeEach(() => onDisk().forEach((id) => removeAttachment(id)));

describe('a file of an issue that is still coming', () => {
  it('the agent ends as Jira gives a file and a comment that came with it: both are handed over, and nothing is written after the end', async () => {
    const i = put(issue('ABC-441', 'End early', 'x'));
    let late: ReturnType<typeof held> | undefined;
    ctl.script = (user, step) => {
      if (/GEC GELEN/.test(user)) return step === 0 ? write('gec.txt', 'gec\n') : say('Done with it.');
      if (/@kurultay ayrıca|ayrıca bunu/.test(user)) return step === 0 ? write('yorum.txt', 'yorum\n') : say('Done, too.');
      if (!/ABC-441/.test(user)) return undefined;
      if (step > 0) return say('Written.');
      late ??= held(i, 'gec.txt', 'GEC GELEN');
      i.fields.comment.comments.push({ id: '910', body: '@kurultay ayrıca bunu yap' });
      // (the look at the issue is waiting for the file when the agent ends)
      return { ...write('a.txt', 'a\n'), after: until(() => fake.files.asked(late!.id), 30_000, 'the file asked for') };
    };
    const from = prompts.length;
    await start('ABC-441');
    await until(() => late && fake.files.asked(late.id), 60_000, 'the file asked for');
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal((await view('ABC-441')).row.state, 'running', 'it does not end without the file');
    late!.go();
    await settled('ABC-441');
    const all = prompts.slice(from);
    assert.ok(all.some((p) => p.includes('GEC GELEN')) && all.some((p) => /ayrıca bunu yap/.test(p)), all.join('\n----\n').slice(-3000));
    const branch = fake.mrs.at(-1)!.source_branch;
    assert.ok(['a.txt', 'gec.txt'].every((f) => git(bare, 'diff', '--name-only', `main...${branch}`).split('\n').includes(f)));
    assert.equal(state('ABC-441').status, 'merge-request');
    await svc.call('jira.clean', { key: 'ABC-441' });
    await new Promise((r) => setTimeout(r, 700));
    assert.deepEqual([onDisk(), state('ABC-441').files ?? {}], [[], {}], 'nothing comes back later');
  });

  it('a changed description does not wait for a file that comes with it; a Stop in the middle is no failed reading', async () => {
    const i = put(issue('ABC-442', 'Do not wait', 'The first text.'));
    let late: ReturnType<typeof held> | undefined;
    ctl.script = (user, step) => {
      if (/ikinci metin/.test(user)) return say('Seen.');
      if (!/ABC-442/.test(user)) return undefined;
      if (step > 0) return say('Written.');
      late ??= held(i, 'yavas.txt', 'YAVAS');
      i.fields.description = 'The first text. Now the ikinci metin, too.';
      return { ...write('a.txt', 'a\n'), after: until(() => fake.files.asked(late!.id), 30_000, 'the file asked for') };
    };
    const from = prompts.length;
    await start('ABC-442');
    await until(() => prompts.slice(from).some((p) => /ikinci metin/.test(p)), 60_000, 'the description');
    assert.equal(fake.files.asked(late!.id), 1, 'the file is still on its way');
    assert.ok(state('ABC-442').requests!.some((r) => /ikinci metin/.test(r)), 'kept for a later Run');
    await svc.call('jira.stop', { key: 'ABC-442' });
    await settled('ABC-442');
    const log = lines((await view('ABC-442')).log);
    assert.deepEqual(log.filter((l) => /could not read the issue|is not read/.test(l)), [], log.join('\n'));
    late!.go();
    await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(onDisk(), []);
    await svc.call('jira.clean', { key: 'ABC-442' });
  });

  it('stopped while its files were fetched the first time: the next Run does not say that something came since then, and has the comment', async () => {
    const i = put(issue('ABC-443', 'From the start', 'x'));
    i.fields.comment.comments.push({ id: '920', body: '@kurultay kısa olsun' });
    const slow = held(i, 'yavas.txt', 'YAVAS');
    ctl.script = (user, step) => (/ABC-443/.test(user) ? (step === 0 ? write('a.txt', 'a\n') : say('Written.')) : undefined);
    await start('ABC-443');
    await until(() => fake.files.asked(slow.id), 60_000, 'the file asked for');
    await svc.call('jira.stop', { key: 'ABC-443' });
    await settled('ABC-443');
    slow.go();
    const from = prompts.length;
    await start('ABC-443');
    await settled('ABC-443');
    const p = prompts.slice(from).find((x) => /ABC-443/.test(x))!;
    assert.ok(p.includes('YAVAS') && p.includes('kısa olsun') && !/since then|did not have/.test(p), p.slice(-2500));
    await svc.call('jira.clean', { key: 'ABC-443' });
  });
});

describe('the files of an issue, and what is said of them', () => {
  it('more work after the merge: only the new comment is new, the files are read again', async () => {
    const i = put(issue('ABC-444', 'Merge it', 'x'));
    fake.files.attach(i, 'eski.txt', 'ESKI', TXT);
    ctl.script = (user, step) => (/ABC-444/.test(user) ? (step === 0 ? write(/daha fazla/.test(user) ? 'b.txt' : 'a.txt', 'a\n') : say('Written.')) : undefined);
    await start('ABC-444');
    await settled('ABC-444');
    const iid = fake.mrs.length;
    const branch = fake.mrs.at(-1)!.source_branch;
    fake.review.shas.set(iid, git(bare, 'rev-parse', branch));
    git(bare, 'update-ref', 'refs/heads/main', git(bare, 'rev-parse', branch));
    fake.review.merged.add(iid);
    await list(true);
    await until(async () => (await view('ABC-444')).row.state === 'merged', 30_000, 'merged');
    assert.deepEqual(onDisk(), []);
    i.fields.comment.comments.push({ id: '930', body: '@kurultay daha fazla yap' });
    const from = prompts.length;
    await svc.call('jira.run', { key: 'ABC-444' });
    await settled('ABC-444');
    const p = prompts.slice(from).find((x) => /daha fazla/.test(x))!;
    assert.ok(p.includes('ESKI') && !/since then|did not have/.test(p), p.slice(-2500));
    await svc.call('jira.clean', { key: 'ABC-444' });
  });

  it('a new version of a file while the work goes on: the agent gets it, and the old one says from then on that it is older', async () => {
    const i = put(issue('ABC-445', 'Two versions', 'x'));
    fake.files.attach(i, 'spec.txt', 'SURUM BIR', { ...TXT, created: '2026-12-19T08:01:00.000+0000' });
    ctl.script = (user, step) => (/SURUM IKI/.test(user) ? say('Seen.') : /ABC-445/.test(user) ? (step === 0 ? write('a.txt', 'a\n') : say('Written.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-445', source: { kind: 'local', dir: localProject(bare) }, mode: 'manual' });
    const sid = await conversationOf('ABC-445');
    await turnsDone(sid, 1);
    fake.files.attach(i, 'spec.txt', 'SURUM IKI', TXT);
    const s = await turnsDone(sid, 2);
    assert.deepEqual(names(s.turns[1].text), ['spec.txt']);
    assert.deepEqual(onDisk().map((id) => (JSON.parse(readFileSync(join(attachmentsDir(), id, 'meta.json'), 'utf8')) as { name: string }).name).sort(), ['spec (older, 2026-12-19 08.01).txt', 'spec.txt']);
    await svc.call('jira.stop', { key: 'ABC-445' });
    await until(async () => (await view('ABC-445')).row.state !== 'running', 30_000, 'stopped');
    await svc.call('jira.clean', { key: 'ABC-445' });
  });

  it('a script that is attached to reproduce the bug: the agent\'s own copy of it is a throwaway check and is not committed', async () => {
    const i = put(issue('ABC-446', 'Fix the sum in calc.txt', 'x'));
    fake.files.attach(i, 'repro.py', 'print(1)', TXT);
    ctl.script = (user, step) => (/ABC-446/.test(user) ? (step === 0 ? write('repro.py', 'print(1)\n') : step === 1 ? write('calc.txt', '2\n') : say('Written.')) : undefined);
    await start('ABC-446');
    await settled('ABC-446');
    const branch = fake.mrs.at(-1)!.source_branch;
    assert.deepEqual(git(bare, 'diff', '--name-only', `main...${branch}`).split('\n'), ['calc.txt'], lines((await view('ABC-446')).log).join('\n'));
    await svc.call('jira.clean', { key: 'ABC-446' });
  });
});
