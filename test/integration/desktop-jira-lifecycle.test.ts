/**
 * A Jira issue's life with the person: stopped in the middle and run again, cleaned and started anew, two at
 * once with the same agent and model, followed up after its merge request. After each: what the server got –
 * the branch, its commits, its files – and the merge request.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { asked, bare, ctl, fake, git, issue, lines, repoUrl, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';

useJiraKit();

/** a reply the test lets go when it wants: the agent's request stays open meanwhile (it is "working") */
function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}
const write = (path: string, content: string) => ({ content: '', toolCall: { name: 'write_file', args: { path, content } } });
/** what Create merge request is about: the branch, whether it is on the server, how much there is to hand on */
const pick = (x: unknown) => {
  const { branch, pushed, changes } = x as { branch: string; pushed: boolean; changes: number };
  return { branch, pushed, changes };
};
const gitSource = { kind: 'git', repo: '', target: 'main' };
const src = () => ({ ...gitSource, repo: repoUrl() });
/** what the server's branch has against main: its commits' subjects and its files */
const onServer = (branch: string) => ({
  commits: git(bare, 'log', '--format=%s', `main..${branch}`).split('\n').filter(Boolean),
  bodies: git(bare, 'log', '--format=%B%x00', `main..${branch}`).split('\0').map((b) => b.trim()).filter(Boolean),
  files: git(bare, 'diff', '--name-only', `main...${branch}`).split('\n').filter(Boolean).sort(),
});
const turnsDone = (sid: string, n: number) =>
  until(async () => {
    const x = await session(sid);
    return !x.running && x.turns.length === n && x.turns[n - 1].result ? x : undefined;
  }, 60_000, `turn ${n}`).catch(async (e) => {
    const x = await session(sid);
    throw new Error(`${(e as Error).message}: running ${x.running}; ${x.turns.map((t) => `${t.text.slice(0, 50)} → ${t.result?.status}`).join(' | ')}`);
  });

describe('Jira Manual: stopped in the middle, run again', () => {
  it('Stop while the agent works keeps what it did; Run goes on in the same conversation; the merge request has one commit with all of it, on kurultay/<key>', async () => {
    fake.issues.push(issue('ABC-31', 'Two files', 'Write a.txt and b.txt.'));
    const held = gate();
    ctl.script = (user, step) => {
      if (/ABC-31: Two files/.test(user)) return step === 0 ? write('a31.txt', 'one\n') : step === 1 ? { ...write('b31.txt', 'never\n'), after: held.p } : undefined;
      if (/Go on with ABC-31 where you stopped/.test(user)) return step === 0 ? write('b31.txt', 'two\n') : { content: 'Both are written.' };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-31', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-31')).session, 60_000, 'the conversation');
    // the agent wrote a31.txt and works on its next step: Stop
    await until(() => asked.filter((a) => /ABC-31: Two files/.test(a.user)).length >= 2, 60_000, 'the second step').catch((e) => {
      throw new Error(`${(e as Error).message}: ${asked.map((a) => a.user.slice(0, 80)).join(' | ')}`);
    });
    const tree = (await session(sid)).project;
    await until(() => existsSync(join(tree, 'a31.txt')), 30_000, 'a31.txt');
    await svc.call('jira.stop', { key: 'ABC-31' });
    held.open();
    await settled('ABC-31');
    let v = await view('ABC-31');
    assert.notEqual(v.row.state, 'running');
    assert.equal(v.manual, false, 'no longer with you');
    const s1 = await turnsDone(sid, 1);
    assert.equal(s1.turns[0].result?.status, 'stopped');
    assert.ok(existsSync(join(tree, 'a31.txt')) && !existsSync(join(tree, 'b31.txt')), 'what it did stays, what it did not do is not there');
    // nothing went to the server
    assert.throws(() => git(bare, 'rev-parse', '--verify', '-q', 'refs/heads/kurultay/ABC-31'));
    // Run again: the same conversation and work tree; it goes on where it stopped
    await svc.call('jira.run', { key: 'ABC-31', source: src(), mode: 'manual' });
    const s2 = await turnsDone(sid, 2);
    assert.equal((await view('ABC-31')).session, sid, 'the same conversation');
    assert.equal(s2.project, tree, 'the same work tree');
    assert.match(s2.turns[1].text, /Go on with ABC-31 where you stopped/);
    assert.equal(readFileSync(join(tree, 'b31.txt'), 'utf8'), 'two\n');
    v = await view('ABC-31');
    assert.deepEqual([v.row.state, v.manual], ['yours', true]);
    // Create merge request: one commit of the issue with both files, on kurultay/ABC-31, to main
    assert.deepEqual(pick(await svc.call('jira.finishInfo', { key: 'ABC-31' })), { branch: 'kurultay/ABC-31', pushed: false, changes: 2 });
    await svc.call('jira.finish', { key: 'ABC-31' });
    await settled('ABC-31');
    const on = onServer('kurultay/ABC-31');
    assert.deepEqual(on.files, ['a31.txt', 'b31.txt']);
    assert.equal(on.commits.length, 1, on.commits.join(' | '));
    assert.equal(on.commits[0], 'feat: Two files');
    assert.match(on.bodies[0], /^Refs: ABC-31$/m);
    const mr = fake.mrs.filter((m) => m.source_branch === 'kurultay/ABC-31');
    assert.equal(mr.length, 1);
    assert.equal(mr[0].target_branch, 'main');
    assert.equal((await view('ABC-31')).row.state, 'mr');
  });

  it('after its merge request: Run again (Manual) goes on on the same branch – a second commit, the name asked no more, the same merge request', async () => {
    ctl.script = (user, step) => (/^Add a changelog line/.test(user) && step === 0 ? write('CHANGES.md', '- two files\n') : undefined);
    await svc.call('jira.run', { key: 'ABC-31', source: src(), mode: 'manual' });
    await until(async () => (await view('ABC-31')).manual, 60_000, 'with you again');
    const sid = (await view('ABC-31')).session!;
    const n = (await session(sid)).turns.length;
    // nothing new from Jira, and its last turn ended well: it waits for the person
    await new Promise((r) => setTimeout(r, 500));
    assert.equal((await session(sid)).turns.length, n, 'nothing sent by itself');
    // nothing done yet: Create merge request says so before anything is committed or pushed – the person need not commit
    const head = onServer('kurultay/ABC-31').commits;
    assert.deepEqual(pick(await svc.call('jira.finishInfo', { key: 'ABC-31' })), { branch: 'kurultay/ABC-31', pushed: true, changes: 0 });
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-31' }), /nothing has changed in the work tree yet – there is nothing for a merge request\. You do not commit yourself: Kurultay commits what changed/);
    assert.deepEqual([(await view('ABC-31')).manual, (await view('ABC-31')).row.state], [true, 'yours'], 'still with the person, not failed');
    assert.deepEqual(onServer('kurultay/ABC-31').commits, head, 'nothing pushed');
    await svc.call('sessions.send', { id: sid, text: 'Add a changelog line' });
    await turnsDone(sid, n + 1);
    // on the server already: its name is not asked again
    assert.deepEqual(pick(await svc.call('jira.finishInfo', { key: 'ABC-31' })), { branch: 'kurultay/ABC-31', pushed: true, changes: 1 });
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-31', branch: 'other/name' }), /is on the server already/);
    const before = fake.mrs.length;
    await svc.call('jira.finish', { key: 'ABC-31' });
    await settled('ABC-31');
    const on = onServer('kurultay/ABC-31');
    assert.deepEqual(on.files, ['CHANGES.md', 'a31.txt', 'b31.txt']);
    assert.equal(on.commits.length, 2, on.commits.join(' | '));
    assert.ok(fake.mrs.length - before <= 1 && fake.mrs.every((m) => m.source_branch !== 'other/name'));
  });
});

describe('Jira Manual: stopped, cleaned, started anew', () => {
  it('Clean after Stop: a new conversation and a new work tree from the target – nothing of before in the branch', async () => {
    fake.issues.push(issue('ABC-32', 'A fresh start', 'Write c.txt.'));
    let round = 1;
    ctl.script = (user, step) => (/ABC-32: A fresh start/.test(user) && step === 0 ? write(`c32-${round}.txt`, `round ${round}\n`) : undefined);
    await svc.call('jira.run', { key: 'ABC-32', source: src(), mode: 'manual' });
    const sid1 = await until(async () => (await view('ABC-32')).session, 60_000, 'the conversation');
    await turnsDone(sid1, 1);
    const tree1 = (await session(sid1)).project;
    assert.ok(existsSync(join(tree1, 'c32-1.txt')));
    await svc.call('jira.stop', { key: 'ABC-32' });
    await settled('ABC-32');
    const cleaned = (await svc.call('jira.clean', { key: 'ABC-32' })) as { failed: string[] };
    // nothing held (on Windows the conversation's agent, running in the tree, kept it)
    assert.deepEqual(cleaned.failed, []);
    assert.ok(!existsSync(tree1), 'the work tree is gone');
    assert.equal((await view('ABC-32')).session, undefined, 'and its conversation');
    // Run: a new conversation, the issue as its first message, a work tree without the old file
    round = 2;
    await svc.call('jira.run', { key: 'ABC-32', source: src(), mode: 'manual' });
    const sid2 = await until(async () => (await view('ABC-32')).session, 60_000, 'the new conversation');
    assert.notEqual(sid2, sid1);
    const s = await turnsDone(sid2, 1);
    assert.match(s.turns[0].text, /^ABC-32: A fresh start/);
    assert.ok(!existsSync(join(s.project, 'c32-1.txt')) && existsSync(join(s.project, 'c32-2.txt')));
    await svc.call('jira.finish', { key: 'ABC-32' });
    await settled('ABC-32');
    const on = onServer('kurultay/ABC-32');
    assert.deepEqual(on.files, ['c32-2.txt']);
    assert.equal(on.commits.length, 1);
  });
});

describe('Jira Manual: two issues at once, the same agent and model, the same repository', () => {
  it('one waits for its person: the other works on the same model meanwhile and is handed on; then the first – each merge request with its own branch, commit and file', async () => {
    fake.issues.push(issue('ABC-35', 'Left', 'Write left.txt.'), issue('ABC-36', 'Right', 'Write right.txt.'));
    ctl.script = (user, step) => {
      if (/ABC-35: Left/.test(user)) return step === 0 ? { content: '', toolCall: { name: 'ask_user', args: { question: 'Left of what?' } } } : step === 1 ? write('left.txt', 'ABC-35\n') : undefined;
      if (/ABC-36: Right/.test(user)) return step === 0 ? write('right.txt', 'ABC-36\n') : undefined;
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-35', source: src(), mode: 'manual', agent: 'opencode' });
    const sid35 = await until(async () => (await view('ABC-35')).session, 60_000, 'the first conversation');
    await until(async () => (await session(sid35)).ask, 60_000, 'its question to the person');
    // the first waits for its person (its turn runs, its model idle): the second works on the same model meanwhile
    await svc.call('jira.run', { key: 'ABC-36', source: src(), mode: 'manual', agent: 'opencode' });
    const sid36 = await until(async () => (await view('ABC-36')).session, 60_000, 'the second conversation');
    const s36 = await turnsDone(sid36, 1);
    assert.ok((await session(sid35)).running && (await session(sid35)).ask, 'the first still waits for its person');
    const models = new Set(asked.filter((a) => /ABC-3[56]: (Left|Right)/.test(a.user)).map((a) => a.model));
    assert.equal(models.size, 1, `the same model: ${[...models].join(', ')}`);
    await svc.call('jira.finish', { key: 'ABC-36', branch: 'feature/ABC-36-right' });
    await settled('ABC-36');
    // the person answers the first: it goes on and is handed on too
    await svc.call('sessions.reply', { id: sid35, answers: ['Of the page'] });
    const s35 = await turnsDone(sid35, 1);
    assert.notEqual(s35.project, s36.project, 'a work tree each');
    assert.ok(existsSync(join(s35.project, 'left.txt')) && !existsSync(join(s35.project, 'right.txt')));
    assert.ok(existsSync(join(s36.project, 'right.txt')) && !existsSync(join(s36.project, 'left.txt')));
    await svc.call('jira.finish', { key: 'ABC-35' });
    await settled('ABC-35');
    const l = onServer('kurultay/ABC-35');
    const r = onServer('feature/ABC-36-right');
    assert.deepEqual([l.files, r.files], [['left.txt'], ['right.txt']]);
    assert.equal(l.commits.length, 1);
    assert.equal(r.commits.length, 1);
    assert.match(l.bodies[0], /^Refs: ABC-35$/m);
    assert.doesNotMatch(l.bodies[0], /ABC-36/);
    assert.match(r.bodies[0], /^Refs: ABC-36$/m);
    assert.doesNotMatch(r.bodies[0], /ABC-35/);
    assert.deepEqual(fake.mrs.filter((m) => /ABC-3[56]/.test(m.source_branch)).map((m) => [m.source_branch, m.target_branch]).sort(), [['feature/ABC-36-right', 'main'], ['kurultay/ABC-35', 'main']]);
  });

  it('both handed on at the same moment: two merge requests, nothing of one in the other', async () => {
    fake.issues.push(issue('ABC-39', 'Up', 'Write up.txt.'), issue('ABC-40', 'Down', 'Write down.txt.'));
    ctl.script = (user, step) => {
      const k = /(ABC-39|ABC-40): (?:Up|Down)/.exec(user)?.[1];
      return k && step === 0 ? write(k === 'ABC-39' ? 'up.txt' : 'down.txt', `${k}\n`) : undefined;
    };
    await Promise.all(['ABC-39', 'ABC-40'].map((key) => svc.call('jira.run', { key, source: src(), mode: 'manual' })));
    const sids = await until(async () => {
      const a = (await view('ABC-39')).session;
      const b = (await view('ABC-40')).session;
      return a && b ? [a, b] : undefined;
    }, 60_000, 'both conversations');
    await turnsDone(sids[0], 1);
    await turnsDone(sids[1], 1);
    await Promise.all([svc.call('jira.finish', { key: 'ABC-39' }), svc.call('jira.finish', { key: 'ABC-40' })]);
    await settled('ABC-39');
    await settled('ABC-40');
    assert.deepEqual([onServer('kurultay/ABC-39').files, onServer('kurultay/ABC-40').files], [['up.txt'], ['down.txt']]);
    assert.deepEqual([onServer('kurultay/ABC-39').commits.length, onServer('kurultay/ABC-40').commits.length], [1, 1]);
  });
});

describe('Jira Manual: Create merge request asks what to commit', () => {
  it('the changed files (each to check, or All), the commit message (Auto\'s header to change) and the branch; only the checked files are committed with that message, the rest stay in the work tree', async () => {
    fake.issues.push(issue('ABC-47', 'Fix the parser', 'Fix it.'));
    ctl.script = (user, step) => (/ABC-47: Fix the parser/.test(user) ? (step === 0 ? write('parser.txt', 'fixed\n') : step === 1 ? write('notes-to-self.txt', 'mine\n') : { content: 'Done.' }) : undefined);
    await svc.call('jira.run', { key: 'ABC-47', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-47')).session, 60_000, 'the conversation');
    await turnsDone(sid, 1);
    const tree = (await session(sid)).project;
    type Info = { branch: string; pushed: boolean; changes: number; ahead: number; files: Array<{ path: string; status: string }>; message: string };
    const info = (await svc.call('jira.finishInfo', { key: 'ABC-47' })) as Info;
    assert.deepEqual(info.files, [{ path: 'notes-to-self.txt', status: '?' }, { path: 'parser.txt', status: '?' }], 'the changed files, new ones marked – Kurultay\'s own folder not among them');
    assert.match(info.message, /^(feat|fix|refactor|perf|docs|test|build|ci|style|chore): \S/, 'the Conventional Commits header Auto would write');
    assert.deepEqual([info.branch, info.pushed, info.changes, info.ahead], ['kurultay/ABC-47', false, 2, 0]);
    // what is refused before anything is committed: a file that is not changed, no file checked, an empty message
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-47', files: ['nope.txt'] }), /not among the changed files: nope\.txt/);
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-47', files: [] }), /no file is checked/);
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-47', files: ['parser.txt'], message: '  ' }), /the commit message is empty/);
    assert.equal((await view('ABC-47')).manual, true, 'still with the person');
    assert.throws(() => git(bare, 'rev-parse', '--verify', '-q', 'refs/heads/kurultay/ABC-47'), 'nothing pushed');
    // one file checked, the person's own message and branch
    await svc.call('jira.finish', { key: 'ABC-47', branch: 'fix/ABC-47-parser', files: ['parser.txt'], message: 'fix: parse the empty line\n\nThe parser stopped at an empty line.' });
    await settled('ABC-47');
    const v = await view('ABC-47');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    const on = onServer('fix/ABC-47-parser');
    assert.deepEqual(on.files, ['parser.txt'], 'only the checked file');
    assert.deepEqual(on.commits, ['fix: parse the empty line']);
    assert.match(on.bodies[0], /^The parser stopped at an empty line\.$/m);
    assert.match(on.bodies[0], /^Refs: ABC-47$/m);
    assert.equal(fake.mrs.find((m) => m.source_branch === 'fix/ABC-47-parser')?.title, 'fix: parse the empty line', 'the merge request is named by it too');
    assert.equal(readFileSync(join(tree, 'notes-to-self.txt'), 'utf8'), 'mine\n', 'what was left out stays in the work tree');
    assert.equal(git(tree, 'status', '--porcelain', '--', 'notes-to-self.txt'), '?? notes-to-self.txt', '…not committed');
    assert.ok(lines(v.log).some((l) => /not committed – you left them out: notes-to-self\.txt/.test(l)), lines(v.log).join('\n'));
  });

  it('the person committed themselves: their commits are the work – no file or message asked, a file they did not commit stays; later commits go on the same merge request', async () => {
    fake.issues.push(issue('ABC-48', 'Fix the lexer', 'Fix it.'));
    ctl.script = (user, step) => (/ABC-48: Fix the lexer/.test(user) ? (step === 0 ? write('lexer.txt', 'fixed\n') : step === 1 ? write('scratch.txt', 'mine\n') : { content: 'Done.' }) : undefined);
    await svc.call('jira.run', { key: 'ABC-48', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-48')).session, 60_000, 'the conversation');
    await turnsDone(sid, 1);
    const tree = (await session(sid)).project;
    // the person commits lexer.txt in the work tree (as an IDE does), and leaves scratch.txt
    git(tree, 'add', 'lexer.txt');
    git(tree, '-c', 'user.name=Me', '-c', 'user.email=me@example.com', 'commit', '-q', '-m', 'fix: handle tabs in the lexer');
    type Info = { branch: string; pushed: boolean; changes: number; ahead: number; files: Array<{ path: string; status: string }> };
    let info = (await svc.call('jira.finishInfo', { key: 'ABC-48' })) as Info;
    assert.deepEqual([info.ahead, info.pushed, info.files.map((f) => f.path)], [1, false, ['scratch.txt']], 'one commit of theirs; the file not committed');
    await svc.call('jira.finish', { key: 'ABC-48', branch: 'kurultay/ABC-48', files: [] });
    await settled('ABC-48');
    let v = await view('ABC-48');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    let on = onServer('kurultay/ABC-48');
    assert.deepEqual([on.commits, on.files], [['fix: handle tabs in the lexer'], ['lexer.txt']], 'their commit as it is, nothing more');
    assert.equal(git(tree, 'status', '--porcelain'), '?? scratch.txt', 'the file they did not commit stays');
    assert.ok(lines(v.log).some((l) => /committed in the work tree 1 time on the branch \(lexer\.txt\) – kept/.test(l)), lines(v.log).join('\n'));
    // Run again, another commit of theirs: on the server already – it goes on the same merge request
    await svc.call('jira.run', { key: 'ABC-48', source: src(), mode: 'manual' });
    await until(async () => (await view('ABC-48')).manual, 60_000, 'with you again');
    writeFileSync(join(tree, 'lexer.txt'), 'fixed twice\n');
    git(tree, '-c', 'user.name=Me', '-c', 'user.email=me@example.com', 'commit', '-q', '-am', 'fix: handle tabs at the end');
    info = (await svc.call('jira.finishInfo', { key: 'ABC-48' })) as Info;
    assert.deepEqual([info.ahead, info.pushed], [1, true]);
    const mrs = fake.mrs.length;
    await svc.call('jira.finish', { key: 'ABC-48', files: [] });
    await settled('ABC-48');
    v = await view('ABC-48');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    on = onServer('kurultay/ABC-48');
    assert.deepEqual(on.commits, ['fix: handle tabs at the end', 'fix: handle tabs in the lexer']);
    assert.ok(fake.mrs.length - mrs <= 1, 'the same merge request');
  });
});

describe('Jira Manual goes on in its conversation (no Stop, Pause or Retry of its own)', () => {
  it('writing in the conversation of a Manual issue not worked on now makes it ready again: the message is the next turn – nothing else is sent – and Create merge request is back; an Auto issue is not touched by it', async () => {
    fake.issues.push(issue('ABC-49', 'Add a hint', 'Write hint.txt.'));
    ctl.script = (user, step) => {
      if (/ABC-49: Add a hint/.test(user)) return step === 0 ? write('hint.txt', 'one\n') : { content: 'Written.' };
      if (/^Also a second hint\n\nand it says two$/.test(user)) return step === 0 ? write('hint2.txt', 'two\n') : { content: 'Also written.' };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-49', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-49')).session, 60_000, 'the conversation');
    await turnsDone(sid, 1);
    assert.equal((await view('ABC-49')).row.conv, true, 'Manual with its conversation');
    await svc.call('jira.finish', { key: 'ABC-49', files: ['hint.txt'] });
    await settled('ABC-49');
    let v = await view('ABC-49');
    assert.deepEqual([v.row.state, v.manual, v.row.conv], ['mr', false, true]);
    // the person writes in it: ready again, their message is the next turn – and only that
    await svc.call('sessions.send', { id: sid, text: 'Also a second hint', mode: 'task' });
    // it waits – shown – while the work tree is made ready; written again meanwhile: it waits with it
    assert.deepEqual((await session(sid)).pending, ['Also a second hint']);
    await svc.call('sessions.send', { id: sid, text: 'and it says two', mode: 'task' });
    assert.deepEqual((await session(sid)).pending, ['Also a second hint', 'and it says two']);
    await until(async () => (await view('ABC-49')).manual || undefined, 60_000, 'with the person again');
    const s2 = await turnsDone(sid, 2);
    assert.deepEqual(s2.turns.map((t) => t.text).slice(1), ['Also a second hint\n\nand it says two'], 'no "go on" of its own');
    assert.equal(s2.pending, undefined, 'taken by the turn');
    assert.ok(existsSync(join(s2.project, 'hint2.txt')));
    v = await view('ABC-49');
    assert.deepEqual([v.row.state, v.manual], ['yours', true]);
    await svc.call('jira.finish', { key: 'ABC-49', files: ['hint2.txt'] });
    await settled('ABC-49');
    assert.deepEqual(onServer('kurultay/ABC-49').files, ['hint.txt', 'hint2.txt']);
    // an Auto issue's row has no such conversation
    fake.issues.push(issue('ABC-50', 'Add a tip', 'Write tip.txt.'));
    ctl.script = (user, step) => (/ABC-50: Add a tip/.test(user) && step === 0 ? write('tip.txt', 'tip\n') : undefined);
    await svc.call('jira.run', { key: 'ABC-50', source: src(), mode: 'auto' });
    await settled('ABC-50');
    assert.equal((await view('ABC-50')).row.conv, undefined);
  });

  it('stopped in the middle (the app closed, or its agent was stopped): writing goes on with what was written, without a "go on where you stopped" of its own', async () => {
    fake.issues.push(issue('ABC-51', 'Add a note', 'Write note.txt.'));
    const held = gate();
    ctl.script = (user, step) => {
      if (/ABC-51: Add a note/.test(user)) return step === 0 ? { ...write('note.txt', 'n\n'), after: held.p } : undefined;
      if (/^Make it two lines$/.test(user)) return step === 0 ? write('note.txt', 'n\nn\n') : { content: 'Two lines.' };
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-51', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-51')).session, 60_000, 'the conversation');
    await until(() => asked.some((a) => /ABC-51: Add a note/.test(a.user)) || undefined, 60_000, 'the first request');
    await svc.call('jira.stop', { key: 'ABC-51' });
    held.open();
    await settled('ABC-51');
    await turnsDone(sid, 1);
    await svc.call('sessions.send', { id: sid, text: 'Make it two lines', mode: 'task' });
    const s = await turnsDone(sid, 2);
    assert.deepEqual(s.turns.map((t) => t.text.split('\n')[0]).slice(1), ['Make it two lines']);
    assert.ok(!asked.some((a) => /Go on with ABC-51 where you stopped/.test(a.user)), 'no "go on" was sent');
    assert.equal(readFileSync(join(s.project, 'note.txt'), 'utf8'), 'n\nn\n');
    assert.equal((await view('ABC-51')).manual, true);
  });

  it('Clean of a Manual issue with the person (its agent not working) ends it first – there is no Stop to press before', async () => {
    fake.issues.push(issue('ABC-52', 'Add a mark', 'Write mark.txt.'));
    ctl.script = (user, step) => (/ABC-52: Add a mark/.test(user) ? (step === 0 ? write('mark.txt', 'm\n') : { content: 'Done.' }) : undefined);
    await svc.call('jira.run', { key: 'ABC-52', source: src(), mode: 'manual' });
    const sid = await until(async () => (await view('ABC-52')).session, 60_000, 'the conversation');
    await turnsDone(sid, 1);
    const tree = (await session(sid)).project;
    assert.equal((await view('ABC-52')).manual, true);
    const c = (await svc.call('jira.clean', { key: 'ABC-52' })) as { removed: string[]; failed?: string[] };
    assert.ok(c.removed.includes(tree), JSON.stringify(c));
    assert.ok(!existsSync(tree));
    const v = await view('ABC-52');
    assert.deepEqual([v.manual, v.session], [false, undefined]);
  });
});
