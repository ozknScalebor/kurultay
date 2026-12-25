import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { agentHomeFor } from '../../src/agents/host.js';
import { attachmentsDir, getAttachment, pathIn } from '../../src/attachments/store.js';
import { bytesOf, file } from '../attachment-files.js';
import { asked, bare, ctl, fake, git, handOn, issue, list, lines, localProject, prompts, repoUrl, restartApp, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { conversationOf, fromServer, say, turnsDone, write } from '../jira/jira-scenario-kit.js';

/**
 * Files with a Jira issue's work: in Run's first note, in a note given while it works or before it, in the messages of
 * a Manual work. The agent gets them with nobody there to ask (Auto), nothing of them goes to Jira, the merge request
 * or a commit, and they are gone when the work is: Clean, or its merge request merged – Finish leaves them, the work
 * can be taken up again.
 */
type File = { id: string; mark: string; name: string };
type Goal = { id: string; key: string; text: string; state: string };
const PICTURE = `data:image/png;base64,${bytesOf('picture.png').toString('base64')}`;
const LONG = `${'Bir satır şartname metni.\n'.repeat(900)}LIMIT = 4821\n`;

useJiraKit();

const add = async (name: string, data?: string): Promise<File> => (await svc.call('files.add', data === undefined ? { name, path: file(name) } : { name, data: Buffer.from(data) })) as File;
const there = (f: File): boolean => existsSync(join(attachmentsDir(), f.id));
const place = (f: File): string => pathIn(getAttachment(f.id)!);
const goals = async (key: string): Promise<Goal[]> => ((await svc.call('goals.list', { key })) as { goals: Goal[] }).goals;
const read = (path: string) => ({ content: '', toolCall: { name: 'read_file', args: { path } } });
/** the agent's own records of its conversations in a folder */
const records = (tree: string): string[] => {
  const d = join(agentHomeFor(tree, 'opencode'), 'test-agent', 'sessions');
  return existsSync(d) ? readdirSync(d) : [];
};
/** what the work log says was handed to the agent while it worked */
const handed = (log: Parameters<typeof lines>[0]): string[] => (log?.stages ?? []).flatMap((s) => s.lines).filter((l) => /^handed to the agent now/.test(l.what)).flatMap((l) => l.logs);
/** everything that left for Jira and the server: comments, merge requests, commits */
const sent = (): string => JSON.stringify([fake.comments, fake.mrs, git(bare, 'log', '--all', '--format=%B')]);
const merge = (branch: string): void => {
  const iid = fake.mrs.findIndex((m) => m.source_branch === branch) + 1;
  fake.review.shas.set(iid, git(bare, 'rev-parse', branch));
  fake.review.merged.add(iid);
};

describe('files with a Jira issue', () => {
  it('Auto: Run\'s first note has a picture and a long document, a note while it works another file: the model sees the picture, the agent reads the document with nobody there, other folders stay closed; nothing of them leaves for Jira or the merge request; merged, all of it is gone', async () => {
    fake.issues.push(issue('ABC-301', 'Write the limit', 'The limit is in the attached document.'));
    const [p, d, later] = [await add('picture.png'), await add('şartname.txt', LONG), await add('ek.txt', 'EK = 7')];
    let open = (): void => undefined;
    const held = new Promise<void>((r) => (open = r));
    let limit = '';
    let closed = '';
    ctl.script = (user, step, last) => {
      if (/EK = 7/.test(user)) return step === 0 ? write('ek.txt', 'EK = 7\n') : say('ek.txt is written.');
      if (!/ABC-301: Write the limit/.test(user)) return undefined;
      if (step === 0) return read(place(d));
      if (step === 1) {
        limit = last.trim().split('\n').at(-1)!;
        return read(join(attachmentsDir(), 'other', 'secret.txt'));
      }
      if (step === 2) {
        closed = last || '(nothing)';
        return { ...write('limit.txt', `${limit}\n`), after: held };
      }
      return say('limit.txt is written.');
    };
    const from = asked.length;
    await svc.call('jira.run', { key: 'ABC-301', source: fromServer(repoUrl(), 'main'), mode: 'auto', note: `Limit belgede ${p.mark} ${d.mark}` });
    // (given while the model writes: the turn stops for it before the agent's next request)
    await until(() => closed, 60_000, 'the document read');
    // (the app may die now: the next start deletes what the agent keeps of the files)
    assert.equal((JSON.parse(readFileSync(join(process.env.KURULTAY_HOME!, 'forget.json'), 'utf8')) as unknown[]).length, 1);
    await svc.call('goals.add', { key: 'ABC-301', text: `Bunu da yaz ${later.mark}` });
    open();
    await settled('ABC-301');
    const v = await view('ABC-301');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const first = asked.slice(from).find((a) => /ABC-301: Write the limit/.test(a.user))!;
    assert.deepEqual(first.images, [PICTURE]);
    assert.ok(first.user.includes(place(d)) && first.user.includes('It is too long to stand here'), first.user.slice(-900));
    assert.ok(!/\[\[file:/.test(asked.slice(from).map((a) => a.all).join('\n')), 'no mark reaches a model');
    assert.match(closed, /den|refus|reject|not allowed/i, closed);
    // what is on the server
    const branch = fake.mrs.at(-1)!.source_branch;
    assert.equal(git(bare, 'show', `${branch}:limit.txt`), 'LIMIT = 4821');
    assert.equal(git(bare, 'show', `${branch}:ek.txt`), 'EK = 7');
    assert.deepEqual(git(bare, 'diff', '--name-only', `main...${branch}`).split('\n').sort(), ['ek.txt', 'limit.txt']);
    assert.ok(!sent().includes('[[file:'), sent());
    // what the window shows: the notes keep their files, the log and the lists have words
    assert.deepEqual((await goals('ABC-301')).map((g) => g.state), ['done', 'done']);
    assert.ok((await goals('ABC-301')).every((g) => g.text.includes('[[file:')));
    assert.ok(!lines(v.log).some((l) => l.includes('[[file:')), lines(v.log).filter((l) => l.includes('[[file:')).join('\n'));
    assert.ok([p, d, later].every(there), 'the work can be gone on with');
    const tree = (await session(v.session!)).project;
    // the next run starts a conversation of its own: what the agent kept of this one is of no use to anybody
    await until(() => !records(tree).length, 20_000, 'the agent\'s record of the run gone');
    assert.deepEqual(handed(v.log), ['Bunu da yaz']);
    // merged: the work is over
    merge(branch);
    await list(true);
    await until(async () => (await view('ABC-301')).row.state === 'merged', 30_000, 'merged');
    assert.ok(![p, d, later].some(there));
    assert.deepEqual(records(tree), []);
    assert.deepEqual((await goals('ABC-301')).map((g) => g.text).sort(), ['Bunu da yaz\n\n(attached: ek.txt)', 'Limit belgede\n\n(attached: picture.png)\n\n(attached: şartname.txt)'].sort());
    assert.ok(!existsSync(join(process.env.KURULTAY_HOME!, 'forget.json')), 'nothing waits to be deleted');
  });

  it('Manual: files with the first note and with a message; Finish leaves them – the work can be taken up again; Clean deletes them, a note that waits for the next run keeps its own', async () => {
    fake.issues.push(issue('ABC-302', 'Name the colours', 'As in the picture.'));
    const [p, d] = [await add('picture.png'), await add('renkler.txt', LONG)];
    const local = localProject(bare);
    ctl.script = (user, step, last) => {
      if (/şimdi belgeyi oku/.test(user)) return step === 0 ? read(place(d)) : say(last.trim().split('\n').at(-1)!);
      if (/ABC-302: Name the colours/.test(user)) return step === 0 ? write('colours.txt', 'red\n') : say('colours.txt is written.');
      return undefined;
    };
    const from = asked.length;
    await svc.call('jira.run', { key: 'ABC-302', source: { kind: 'local', dir: local }, mode: 'manual', note: p.mark });
    const sid = await conversationOf('ABC-302');
    const s1 = await turnsDone(sid, 1);
    assert.deepEqual(asked.slice(from).find((a) => /ABC-302/.test(a.user))?.images, [PICTURE]);
    await svc.call('sessions.send', { id: sid, text: `şimdi belgeyi oku\n\n${d.mark}` });
    const s2 = await turnsDone(sid, 2);
    assert.equal(s2.turns[1].answer, 'LIMIT = 4821', JSON.stringify(s2.turns[1].result));
    assert.ok(!s2.ask, 'nobody was asked');
    await handOn('ABC-302', { message: 'feat: name the colours' });
    await svc.call('jira.finish', { key: 'ABC-302' }).catch(() => undefined);
    await until(async () => (await view('ABC-302')).row.state !== 'running', 30_000, 'finished');
    assert.ok(there(p) && there(d), 'Finish leaves them');
    assert.ok(!sent().includes('[[file:'), sent());
    assert.deepEqual(git(local, 'status', '--porcelain').split('\n').map((l) => l.trim()).sort(), ['?? mine.txt', 'M DEV.md'], 'the person\'s folder has nothing of them');
    // a note for the next run, then Clean
    const next = await add('sonraki.txt', 'sonra');
    await svc.call('goals.add', { key: 'ABC-302', text: `sonra bunu ${next.mark}` });
    const tree = s1.project;
    assert.ok(records(tree).length);
    await svc.call('jira.clean', { key: 'ABC-302' });
    assert.ok(!there(p) && !there(d));
    assert.deepEqual(records(tree), []);
    await assert.rejects(() => session(sid), /no such session|not found/i);
    assert.ok(there(next), 'the waiting note has it');
    const g = (await goals('ABC-302')).find((x) => x.state === 'waiting')!;
    assert.ok(g.text.includes(next.mark));
    await svc.call('goals.remove', { id: g.id });
    assert.ok(!there(next), 'a note deleted takes its file with it');
  });

  it('Clean when the work tree was deleted by hand: the files and the agent\'s records of it go all the same', async () => {
    fake.issues.push(issue('ABC-303', 'Write a word', 'One word.'));
    const d = await add('kelime.txt', 'KELIME');
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-303/.test(user) ? (step === 0 ? write('word.txt', 'KELIME\n') : say('Written.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-303', source: { kind: 'local', dir: local }, mode: 'auto', note: d.mark });
    await settled('ABC-303');
    const v = await view('ABC-303');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    assert.ok(prompts.some((x) => /ABC-303/.test(x) && x.includes('KELIME')));
    assert.ok(!sent().includes('[[file:'), sent());
    // the person goes on in its conversation: the agent has a record again
    const sid = v.session!;
    await svc.call('sessions.send', { id: sid, text: `bir daha bak ${d.mark}` });
    await turnsDone(sid, 2);
    const tree = (await session(sid)).project;
    assert.equal(records(tree).length, 1);
    // (Windows deletes no folder an agent stands in)
    await restartApp();
    rmSync(tree, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await svc.call('jira.clean', { key: 'ABC-303' });
    assert.ok(!there(d));
    assert.deepEqual(records(tree), []);
  });

  it('In project, merged: the conversation stays in the folder\'s list, and its files with it; it goes when the session is deleted', async () => {
    fake.issues.push(issue('ABC-304', 'Write a bell', 'src/bell.js'));
    const d = await add('zil.txt', 'ZIL');
    const local = localProject(bare);
    ctl.script = (user, step) => (/ABC-304/.test(user) ? (step === 0 ? write('src/bell.js', 'export const x = 1;\n') : say('Written.')) : undefined);
    await svc.call('jira.run', { key: 'ABC-304', source: { kind: 'local', dir: local, inPlace: true }, mode: 'auto', note: d.mark });
    await settled('ABC-304');
    const v = await view('ABC-304');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const branch = fake.mrs.at(-1)!.source_branch;
    fake.review.shas.set(fake.mrs.length, git(local, 'rev-parse', branch));
    fake.review.merged.add(fake.mrs.length);
    await list(true);
    await until(async () => (await view('ABC-304')).row.state === 'merged', 30_000, 'merged');
    const s = await session(v.session!);
    assert.equal(s.project, local);
    const inIt = s.turns.some((t) => t.text.includes(d.mark));
    assert.equal(there(d), inIt, `the file is there as long as a message names it (${inIt})`);
    await svc.call('sessions.remove', { id: v.session! });
    assert.ok(!there(d));
    await until(() => !records(local).length, 20_000, 'the agent\'s record gone');
  });

  it('eleven files with a note are refused, in Run\'s window and in a note', async () => {
    fake.issues.push(issue('ABC-305', 'Nothing', 'x'));
    const l = await Promise.all(Array.from({ length: 11 }, (_x, i) => add(`${i}.txt`, `${i}`)));
    const text = l.map((f) => f.mark).join(' ');
    await assert.rejects(svc.call('goals.add', { key: 'ABC-305', text }), /11 files are attached, and a message takes 10 at most – remove 1$/);
    await assert.rejects(svc.call('jira.run', { key: 'ABC-305', source: fromServer(repoUrl(), 'main'), mode: 'auto', note: text }), /11 files are attached, and a message takes 10 at most – remove 1$/);
    assert.deepEqual(await goals('ABC-305'), []);
    assert.ok(l.every(there));
  });
});
