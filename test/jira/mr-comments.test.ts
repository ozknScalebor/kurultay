import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { MR_REVIEW_NOTE } from '../../src/integrations/jira-worker.js';
import { asked, bare, ctl, fake, git, issue, lines, list, repoUrl, restartApp, session, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { conversationOf, finishInfo, fromServer, onServer, say, turnsDone, write } from './jira-scenario-kit.js';

/**
 * A reviewer comments on the merge request Kurultay opened for a Jira issue. Nothing happens by itself: the Review
 * place shows how many comments are not answered (a badge, on the issue's row too); Fix with AI hands them all to the
 * issue's conversation with the code each is on, the agent weighs each one with the developer – changing nothing yet –
 * and does what they decide; Create merge request updates the same merge request and answers each comment as decided:
 * done with the commit, not done with the developer's reason – or nothing, when they gave none (it stays counted).
 */

useJiraKit();

type ReviewItem = { id: string; iid: number; webUrl: string; jira?: { key: string; comments: number } };
type ReviewDetail = { mr: { webUrl: string }; discussions: Array<{ id: string; path?: string; line?: number; notes: Array<{ body: string }> }>; jira?: { key: string; waiting: string[]; inWork: string[] } };
const iidOf = (branch: string) => fake.mrs.findIndex((m) => m.source_branch === branch) + 1;
const rowOf = async (key: string, refresh = false) => (await list(refresh)).issues.find((r) => r.key === key) as { state: string; comments?: number } | undefined;
/** the Jira list read again (Refresh): the comments on Kurultay's merge requests are counted with it */
async function counted(key: string, n: number | undefined) {
  await list(true);
  return until(async () => ((await rowOf(key))?.comments === n ? true : undefined), 20_000, `${key} counted ${n}`).catch(async (e) => {
    throw new Error(`${(e as Error).message}: ${(await rowOf(key))?.comments}`);
  });
}
const reviewItem = async (iid: number) => ((await svc.call('reviews.list', { refresh: true })) as { items: ReviewItem[] }).items.find((m) => m.iid === iid);
const replies = (iid: number) => new Map(fake.review.replies.filter((r) => r.iid === iid).map((r) => [r.discussion, r.body]));
const SIGN = '\n\n— Kurultay';

describe('Jira: a reviewer\'s comments on the merge request – the badge, Fix with AI, the answers', () => {
  it('Auto work, start to answers: the badge after the app is opened again (Review and the issue\'s row); the comments in Review; Fix with AI – the same conversation weighs them first, changing nothing; the developer decides; Create merge request updates the same merge request and answers each; the badge goes', async () => {
    fake.issues.push(issue('ABC-85', 'Add a greeting', 'Write src/greet.js.'));
    let weighed = 0;
    ctl.script = (user, step) => {
      if (user.includes('# Review comments on the merge request')) {
        weighed++;
        // it tries to change the file at once: refused – this turn only reads
        return [write('src/greet.js', 'too early\n')][step] ?? say('Comment 1: const is better – greet is never reassigned; I would change var to const.\nComment 2: not better – the greeting text comes from the product team; I would leave it.');
      }
      if (/Do comment 1\. Not comment 2/.test(user)) return [write('src/greet.js', 'export const greet = (n) => `Hello ${n}`;\n')][step] ?? say('greet is const now.\n\nComment 1: done\nComment 2: not done – the greeting text comes from the product team');
      if (/ABC-85: Add a greeting/.test(user)) return [write('src/greet.js', "export var greet = (n) => 'Hello ' + n;\n")][step] ?? say('src/greet.js is written.');
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-85', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-85');
    const branch = (await view('ABC-85')).row.state === 'mr' ? fake.mrs.find((m) => /ABC-85/.test(m.source_branch))!.source_branch : '';
    assert.ok(branch, 'its merge request');
    const iid = iidOf(branch);
    const sid = (await view('ABC-85')).session;
    assert.ok(sid, 'the Auto work has its conversation');
    const turnsBefore = (await session(sid)).turns.length;
    // a reviewer comments on a line, and on the whole
    const d1 = fake.review.add(iid, 'var → const: greet is never reassigned', { path: 'src/greet.js', line: 1 });
    const d2 = fake.review.add(iid, 'Add a Turkish greeting too');
    // the developer closes the app and opens it again later: nothing was done by itself
    await restartApp();
    await counted('ABC-85', 2);
    assert.equal(fake.review.replies.length, 0);
    assert.equal(onServer(branch, 'main').commits.length, 1, 'nothing more on the branch by itself');
    // Review: the merge request with the badge; its comments (Kurultay's work for ABC-85, which are not answered)
    const item = await reviewItem(iid);
    assert.deepEqual(item?.jira, { key: 'ABC-85', comments: 2 });
    const detail = (await svc.call('reviews.get', { id: item!.id, refresh: true })) as ReviewDetail;
    assert.deepEqual(detail.jira, { key: 'ABC-85', waiting: [d1, d2], inWork: [] });
    assert.deepEqual(detail.discussions.map((d) => [d.id, d.notes[0].body]), [[d1, 'var → const: greet is never reassigned'], [d2, 'Add a Turkish greeting too']]);
    // Fix with AI: the issue's work goes on with the developer, in the same conversation
    const r = (await svc.call('jira.mrFix', { key: 'ABC-85' })) as { comments: number; now: boolean; switched: boolean };
    assert.deepEqual(r, { key: 'ABC-85', comments: 2, now: false, switched: true });
    assert.equal(((await view('ABC-85')) as { mode?: string }).mode, 'manual');
    await until(async () => ((await session(sid)).turns.length > turnsBefore ? true : undefined), 30_000, 'the comments in the conversation');
    assert.equal((await view('ABC-85')).session, sid, 'the same conversation');
    const s1 = await turnsDone(sid, turnsBefore + 1);
    const t = s1.turns[turnsBefore];
    assert.equal((t as { weigh?: boolean }).weigh, true, 'weighed first: in this turn the agent only reads');
    assert.ok(t.text.includes(MR_REVIEW_NOTE), 'the note goes with them');
    assert.match(t.text, /## Comment 1 on src\/greet\.js line 1[^\n]*\n\nThe code it is about:\n```\n» 1 \| export var greet = \(n\) => 'Hello ' \+ n;\n[\s\S]*```\n\nReviewer: var → const: greet is never reassigned/);
    assert.match(t.text, /## Comment 2 on the merge request\n\nReviewer: Add a Turkish greeting too/);
    assert.ok(weighed >= 1);
    assert.equal(t.result?.files.length ?? 0, 0, 'its change was refused');
    assert.match(s1.turns[turnsBefore].answer ?? '', /Comment 1: const is better[\s\S]*Comment 2: not better/);
    assert.equal(readFileSync(join(s1.project, 'src', 'greet.js'), 'utf8'), "export var greet = (n) => 'Hello ' + n;\n", 'nothing changed yet');
    // still counted while they are worked on: not answered yet – Review says they are with the work
    await counted('ABC-85', 2);
    assert.deepEqual(((await svc.call('reviews.get', { id: item!.id })) as ReviewDetail).jira, { key: 'ABC-85', waiting: [d1, d2], inWork: [d1, d2] });
    // a second Fix with AI does not send them again
    await assert.rejects(() => svc.call('jira.mrFix', { key: 'ABC-85' }), /the comments of ABC-85 are with its work already – answer them in its conversation, then Create merge request/);
    // the developer decides
    await svc.call('sessions.send', { id: sid, text: 'Do comment 1. Not comment 2: the greeting text comes from the product team.', mode: 'task' });
    const s2 = await turnsDone(sid, turnsBefore + 2);
    assert.equal(readFileSync(join(s2.project, 'src', 'greet.js'), 'utf8'), 'export const greet = (n) => `Hello ${n}`;\n');
    // Create merge request: each comment as the agent said it, to change
    const info = await finishInfo('ABC-85') as Awaited<ReturnType<typeof finishInfo>> & { comments: Array<{ id: string; n: number; where: string; text: string; done?: boolean; why?: string }> };
    assert.deepEqual(info.comments, [
      { id: d1, n: 1, where: 'src/greet.js:1', text: 'var → const: greet is never reassigned', done: true },
      { id: d2, n: 2, where: 'general', text: 'Add a Turkish greeting too', done: false, why: 'the greeting text comes from the product team' },
    ]);
    assert.equal(info.pushed, true, 'the branch is on the server: its merge request goes on');
    await svc.call('jira.finish', { key: 'ABC-85', files: ['src/greet.js'], message: info.message, answers: info.comments.map((c) => ({ id: c.id, done: c.done!, ...(c.why ? { why: c.why } : {}) })) });
    await settled('ABC-85');
    const v = await view('ABC-85');
    assert.equal(v.row.state, 'mr', lines(v.log).join('\n'));
    // the same merge request, a second commit on its branch
    assert.equal(fake.mrs.filter((m) => m.source_branch === branch).length, 1, 'the same merge request');
    const on = onServer(branch, 'main');
    assert.equal(on.commits.length, 2);
    assert.equal(git(bare, 'show', `${branch}:src/greet.js`), 'export const greet = (n) => `Hello ${n}`;');
    const sha = git(bare, 'rev-parse', '--short=8', branch);
    assert.deepEqual(Object.fromEntries(replies(iid)), { [d1]: `Done in ${sha}: \`src/greet.js\`.${SIGN}`, [d2]: `Not changed: the greeting text comes from the product team${SIGN}` });
    assert.deepEqual(fake.review.resolved, [], 'the reviewer resolves them');
    assert.ok(lines(v.log).some((l) => /the merge request's comments: 1 done, 1 not changed – with your reason/.test(l)), lines(v.log).join('\n'));
    // answered: the badge goes
    await counted('ABC-85', undefined);
    assert.deepEqual((await reviewItem(iid))?.jira, { key: 'ABC-85', comments: 0 });
    assert.deepEqual(((await svc.call('reviews.get', { id: item!.id, refresh: true })) as ReviewDetail).jira, { key: 'ABC-85', waiting: [], inWork: [] });
    await assert.rejects(() => svc.call('jira.mrFix', { key: 'ABC-85' }), /no comment waits on the merge request of ABC-85 – nothing to fix/);
  });

  it('Manual work: nothing done – the developer\'s reason is written, a comment without one is not answered and stays counted; the next Fix with AI hands over only that one, numbered from 1', async () => {
    fake.issues.push(issue('ABC-86', 'Add a farewell', 'Write src/bye.js.'));
    ctl.script = (user, step) => {
      if (user.includes('# Review comments on the merge request')) return step === 0 ? say(/## Comment 2/.test(user) ? 'Comment 1: not better.\nComment 2: not better.' : 'Comment 1: maybe.') : undefined;
      if (/^Neither/.test(user)) return step === 0 ? say('Nothing changed.\nComment 1: not done\nComment 2: not done') : undefined;
      if (/ABC-86: Add a farewell/.test(user)) return [write('src/bye.js', "export var bye = 'Bye';\n")][step] ?? say('src/bye.js is written.');
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-86', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    const sid = await conversationOf('ABC-86');
    await turnsDone(sid, 1);
    const first = await finishInfo('ABC-86');
    await svc.call('jira.finish', { key: 'ABC-86', files: ['src/bye.js'], message: first.message });
    await settled('ABC-86');
    const branch = fake.mrs.find((m) => /ABC-86/.test(m.source_branch))!.source_branch;
    const iid = iidOf(branch);
    const d1 = fake.review.add(iid, 'Use a constant table', { path: 'src/bye.js', line: 1 });
    const d2 = fake.review.add(iid, 'Benchmark it', { path: 'src/bye.js', line: 1 });
    await counted('ABC-86', 2);
    const r = (await svc.call('jira.mrFix', { key: 'ABC-86' })) as { switched: boolean };
    assert.equal(r.switched, false, 'Manual already');
    await turnsDone(sid, 2);
    await svc.call('sessions.send', { id: sid, text: 'Neither, for now.', mode: 'task' });
    await turnsDone(sid, 3);
    const info = (await finishInfo('ABC-86')) as Awaited<ReturnType<typeof finishInfo>> & { comments: Array<{ id: string; done?: boolean; why?: string }>; answers: number };
    assert.equal(info.changes, 0);
    assert.equal(info.answers, 2);
    assert.deepEqual(info.comments.map((c) => [c.id, c.done, c.why]), [[d1, false, undefined], [d2, false, undefined]]);
    // answers that are not of this run, or not answers, are refused – nothing is handed on
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-86', files: [], answers: [{ id: 'nope', done: true }] }), /not among the comments of this run: nope/);
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-86', files: [], answers: [{ id: d1 }] }), /an answer to a comment needs its id and done \(true or false\)/);
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-86', files: [], answers: [null] }), /an answer to a comment needs its id and done/);
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-86', files: [], answers: [{ id: d1, done: false, why: 5 }] }), /the reason of an answer is text/);
    // with no answers, nothing changed and comments of the run: it may still be handed on (nothing is written)
    assert.equal(fake.review.replies.filter((r) => r.iid === iid).length, 0);
    // something changed that is not committed: a comment said to be done needs its commit; with none done the answers go alone, and it stays where it is
    const tree = (await session(sid)).project;
    writeFileSync(join(tree, 'src/bye.js'), "export var bye = 'Bye!'; // tried\n");
    await assert.rejects(() => svc.call('jira.finish', { key: 'ABC-86', files: [], answers: [{ id: d1, done: true }, { id: d2, done: false }] }), /no file is checked/);
    assert.equal(fake.review.replies.filter((r) => r.iid === iid).length, 0);
    // Create merge request still hands on the answers – the developer gives a reason for one
    await svc.call('jira.finish', { key: 'ABC-86', files: [], answers: [{ id: d1, done: false, why: 'a table is overkill for one word' }, { id: d2, done: false }] });
    await settled('ABC-86');
    assert.equal((await view('ABC-86')).row.state, 'mr', 'still its merge request');
    assert.deepEqual(Object.fromEntries(replies(iid)), { [d1]: `Not changed: a table is overkill for one word${SIGN}` });
    assert.equal(onServer(branch, 'main').commits.length, 1, 'no commit');
    assert.match(readFileSync(join(tree, 'src/bye.js'), 'utf8'), /tried/, 'what was not committed is still there');
    writeFileSync(join(tree, 'src/bye.js'), "export var bye = 'Bye';\n");
    await counted('ABC-86', 1);
    // the one not answered: the next Fix with AI hands over only it
    const mark = asked.length;
    await svc.call('jira.mrFix', { key: 'ABC-86' });
    await turnsDone(sid, 4);
    const t = (await session(sid)).turns[3].text;
    assert.match(t, /## Comment 1 on src\/bye\.js line 1[\s\S]*Reviewer: Benchmark it/);
    assert.doesNotMatch(t, /Use a constant table|## Comment 2/);
    assert.ok(asked.slice(mark).length > 0);
    await svc.call('jira.stop', { key: 'ABC-86' });
    await settled('ABC-86');
  });

  it('Manual, its conversation open: Fix with AI reaches it at once – a turn of its own, weighed; the developer commits in the Git panel themselves; Create merge request answers with their commit', async () => {
    fake.issues.push(issue('ABC-89', 'Add a sum', 'Write src/sum.js.'));
    ctl.script = (user, step) => {
      if (user.includes('# Review comments on the merge request')) return [write('src/sum.js', 'too early\n')][step] ?? say('Comment 1: better – reduce reads well; I would use it.');
      if (/Use reduce then/.test(user)) return [write('src/sum.js', 'export const sum = (xs) => xs.reduce((a, b) => a + b, 0);\n')][step] ?? say('Done.\nComment 1: done');
      if (/Also export it as default/.test(user)) return [write('src/sum.js', 'export const sum = (xs) => { let t = 0; for (const x of xs) t += x; return t; };\nexport default sum;\n')][step] ?? say('It is the default export too.');
      if (/ABC-89: Add a sum/.test(user)) return [write('src/sum.js', 'export const sum = (xs) => { let t = 0; for (const x of xs) t += x; return t; };\n')][step] ?? say('src/sum.js is written.');
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-89', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    const sid = await conversationOf('ABC-89');
    await turnsDone(sid, 1);
    await svc.call('jira.finish', { key: 'ABC-89', files: ['src/sum.js'], message: (await finishInfo('ABC-89')).message });
    await settled('ABC-89');
    const branch = fake.mrs.find((m) => /ABC-89/.test(m.source_branch))!.source_branch;
    const iid = iidOf(branch);
    // the developer goes on in the conversation: the work is open again
    await svc.call('sessions.send', { id: sid, text: 'Also export it as default.', mode: 'task' });
    await turnsDone(sid, 2);
    await until(async () => ((await view('ABC-89')) as unknown as { manual?: boolean }).manual || undefined, 30_000, 'ABC-89 open again');
    const d1 = fake.review.add(iid, 'Use reduce', { path: 'src/sum.js', line: 1 });
    await counted('ABC-89', 1);
    const r = (await svc.call('jira.mrFix', { key: 'ABC-89' })) as { now: boolean; switched: boolean };
    assert.deepEqual([r.now, r.switched], [true, false], 'into the open conversation');
    const s3 = await turnsDone(sid, 3);
    assert.equal((s3.turns[2] as { weigh?: boolean }).weigh, true);
    assert.ok(s3.turns[2].text.startsWith(MR_REVIEW_NOTE), 'a message of its own – not "the issue changed"');
    assert.match(s3.turns[2].text, /## Comment 1 on src\/sum\.js line 1[\s\S]*» 1 \| export const sum = \(xs\) => \{ let t = 0;/);
    assert.equal(s3.turns[2].result?.files.length ?? 0, 0, 'nothing changed while it weighed');
    await svc.call('sessions.send', { id: sid, text: 'Use reduce then.', mode: 'task' });
    const s4 = await turnsDone(sid, 4);
    // the developer commits it themselves (the Git panel)
    git(s4.project, 'add', '-A');
    git(s4.project, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', 'commit', '-qm', 'refactor: sum with reduce');
    const info = (await finishInfo('ABC-89')) as Awaited<ReturnType<typeof finishInfo>> & { comments: Array<{ id: string; done?: boolean }> };
    assert.deepEqual(info.comments.map((c) => [c.id, c.done]), [[d1, true]]);
    assert.equal(info.ahead, 1);
    await svc.call('jira.finish', { key: 'ABC-89', files: [], answers: [{ id: d1, done: true }] });
    await settled('ABC-89');
    assert.equal((await view('ABC-89')).row.state, 'mr');
    const on = onServer(branch, 'main');
    assert.equal(on.commits[0], 'refactor: sum with reduce', 'their commit, as it is');
    const sha = git(bare, 'rev-parse', '--short=8', branch);
    assert.deepEqual(Object.fromEntries(replies(iid)), { [d1]: `Done in ${sha}: \`src/sum.js\`.${SIGN}` });
    assert.equal(fake.mrs.filter((m) => m.source_branch === branch).length, 1, 'the same merge request');
    await counted('ABC-89', undefined);
    // the issue moved on in Jira (In Review): the query no longer returns it – a new comment, and Fix with AI still goes on with it
    fake.hidden.add('ABC-89');
    fake.review.add(iid, 'Name it total', { path: 'src/sum.js', line: 1 });
    await list(true);
    assert.equal(((await svc.call('jira.mrFix', { key: 'ABC-89' })) as { comments: number }).comments, 1);
    const s5 = await turnsDone(sid, 5);
    assert.equal((s5.turns[4] as { weigh?: boolean }).weigh, true);
    assert.match(s5.turns[4].text, /## Comment 1 on src\/sum\.js line 1[\s\S]*Reviewer: Name it total/);
    await svc.call('jira.stop', { key: 'ABC-89' });
    await settled('ABC-89');
    fake.hidden.delete('ABC-89');
  });

  it('Stop in the middle, then the app closed: nothing is answered, they stay counted and with the work (not handed over twice); after it is opened again, writing in the conversation goes on with them and Create merge request answers them', async () => {
    fake.issues.push(issue('ABC-90', 'Add a product', 'Write src/prod.js.'));
    ctl.script = (user, step) => {
      if (user.includes('# Review comments on the merge request')) return step === 0 ? say('Comment 1: not better – 1 is the right start.\nComment 2: better – a doc comment helps.') : undefined;
      if (/Only the doc comment/.test(user)) return [write('src/prod.js', '/** the product of xs */\nexport const prod = (xs) => xs.reduce((a, b) => a * b, 1);\n')][step] ?? say('Added.\nComment 1: not done – 1 is the identity of a product\nComment 2: done');
      if (/ABC-90: Add a product/.test(user)) return [write('src/prod.js', 'export const prod = (xs) => xs.reduce((a, b) => a * b, 1);\n')][step] ?? say('src/prod.js is written.');
      return undefined;
    };
    await svc.call('jira.run', { key: 'ABC-90', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    const sid = await conversationOf('ABC-90');
    await turnsDone(sid, 1);
    await svc.call('jira.finish', { key: 'ABC-90', files: ['src/prod.js'], message: (await finishInfo('ABC-90')).message });
    await settled('ABC-90');
    const branch = fake.mrs.find((m) => /ABC-90/.test(m.source_branch))!.source_branch;
    const iid = iidOf(branch);
    const d1 = fake.review.add(iid, 'Start from 0', { path: 'src/prod.js', line: 1 });
    const d2 = fake.review.add(iid, 'Add a doc comment');
    await counted('ABC-90', 2);
    // Stop while the comments are with it: nothing is answered, they stay counted – and with the work
    await svc.call('jira.mrFix', { key: 'ABC-90' });
    const s2 = await turnsDone(sid, 2);
    assert.match(s2.turns[1].text, /## Comment 1 on src\/prod\.js line 1[\s\S]*## Comment 2 on the merge request/);
    await svc.call('jira.stop', { key: 'ABC-90' });
    await settled('ABC-90');
    assert.equal(replies(iid).size, 0);
    await counted('ABC-90', 2);
    await assert.rejects(() => svc.call('jira.mrFix', { key: 'ABC-90' }), /the comments of ABC-90 are with its work already – answer them in its conversation, then Create merge request/);
    assert.equal((await session(sid)).turns.length, 2, 'after Stop');
    // the app is closed and opened again in the middle of it
    await restartApp();
    assert.equal((await session(sid)).turns.length, 2, 'after the restart');
    await counted('ABC-90', 2);
    await assert.rejects(() => finishInfo('ABC-90'), /ABC-90 is not being worked on with you now – Run it \(manual\) first/);
    // writing in the conversation goes on with the work – and with its comments
    await svc.call('sessions.send', { id: sid, text: 'Only the doc comment.', mode: 'task' });
    await until(async () => { const x = await session(sid); return !x.running && x.turns.length === 3 && x.turns[2].result ? true : undefined; }, 60_000, 'the turn after the restart').catch(async (e) => {
      const x = await session(sid);
      throw new Error(`${(e as Error).message}: running ${x.running}; ${x.turns.map((t) => `${t.text.slice(0, 50)} → ${t.result?.status}`).join(' | ')}; ${JSON.stringify((await view('ABC-90')).row)}`);
    });
    const info = (await until(() => finishInfo('ABC-90').catch(() => undefined), 30_000, 'Create merge request')) as Awaited<ReturnType<typeof finishInfo>> & { comments: Array<{ id: string; done?: boolean; why?: string }> };
    assert.deepEqual(info.comments.map((c) => [c.id, c.done, c.why]), [[d1, false, '1 is the identity of a product'], [d2, true, undefined]]);
    await svc.call('jira.finish', { key: 'ABC-90', files: ['src/prod.js'], message: 'docs: say what prod does', answers: [{ id: d1, done: false, why: '1 is the identity of a product' }, { id: d2, done: true }] });
    await settled('ABC-90');
    const sha = git(bare, 'rev-parse', '--short=8', branch);
    assert.deepEqual(Object.fromEntries(replies(iid)), { [d1]: `Not changed: 1 is the identity of a product${SIGN}`, [d2]: `Done in ${sha}: \`src/prod.js\`.${SIGN}` }, lines((await view('ABC-90')).log).join('\n'));
    await counted('ABC-90', undefined);
  });

  it('merged: the badge goes, Fix with AI says there is no open merge request, its comments are no longer read', async () => {
    const branch = fake.mrs.find((m) => /ABC-86/.test(m.source_branch))!.source_branch;
    const iid = iidOf(branch);
    await counted('ABC-86', 1);
    fake.review.merged.add(iid);
    await counted('ABC-86', undefined);
    await assert.rejects(() => svc.call('jira.mrFix', { key: 'ABC-86' }), /ABC-86 has no open merge request of Kurultay's – nothing to fix/);
    const reads = fake.review.reads.filter((x) => x === iid).length;
    fake.review.add(iid, 'after the merge');
    await list(true);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(fake.review.reads.filter((x) => x === iid).length, reads, 'not read any more');
    assert.equal((await reviewItem(iid))?.jira, undefined, 'not in the open list');
  });

  it('what Fix with AI refuses, and says why: an issue with no merge request of Kurultay\'s, one whose comments are all answered, one that works by itself now', async () => {
    fake.issues.push(issue('ABC-87', 'No merge request yet', 'Nothing.'));
    await list(true);
    await assert.rejects(() => svc.call('jira.mrFix', { key: 'ABC-87' }), /^Error: ABC-87 has no open merge request of Kurultay's – nothing to fix$/);
    await assert.rejects(() => svc.call('jira.mrFix', {}), /which issue\?/);
    await assert.rejects(() => svc.call('jira.mrFix', { key: 'ABC-85' }), /no comment waits on the merge request of ABC-85/);
    // a comment on ABC-85 while it works by itself (Auto, after a change of its description): it waits for the end
    fake.issues.push(issue('ABC-88', 'Add a clock', 'Write src/clock.js.'));
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    ctl.script = (user, step) => (/ABC-88: Add a clock/.test(user) ? [{ ...write('src/clock.js', 'export const now = () => 0;\n'), after: held }][step] ?? say('done') : undefined);
    await svc.call('jira.run', { key: 'ABC-88', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await until(async () => ((await view('ABC-88')).row.state === 'running' ? true : undefined), 30_000, 'ABC-88 works');
    release();
    await settled('ABC-88');
    const iid = iidOf(fake.mrs.find((m) => /ABC-88/.test(m.source_branch))!.source_branch);
    fake.review.add(iid, 'name it clock()', { path: 'src/clock.js', line: 1 });
    // it works by itself again
    let again!: () => void;
    const held2 = new Promise<void>((r) => (again = r));
    ctl.script = (user, step) => (/ABC-88/.test(user) ? [{ ...write('src/clock2.js', 'x\n'), after: held2 }][step] ?? say('done') : undefined);
    fake.issues.find((i) => i.key === 'ABC-88')!.fields.description += '\nAlso clock2.';
    await list(true);
    await svc.call('jira.run', { key: 'ABC-88' });
    await until(async () => ((await view('ABC-88')).row.state === 'running' ? true : undefined), 30_000, 'ABC-88 works again');
    await assert.rejects(() => svc.call('jira.mrFix', { key: 'ABC-88' }), /ABC-88 is being worked on by itself now – wait for it to finish, then Fix with AI/);
    again();
    await settled('ABC-88');
  });
  it('a comment made while the merge requests are being read, and Refresh pressed meanwhile: read once more – the badge is not left behind', async () => {
    const iid = iidOf(fake.mrs.find((m) => /ABC-85/.test(m.source_branch))!.source_branch);
    await counted('ABC-85', undefined);
    fake.flags.slowTalk = 600;
    try {
      await list(true);
      await new Promise((r) => setTimeout(r, 150));
      fake.review.add(iid, 'one more thing');
      await list(true);
      // no other Refresh: the read asked for meanwhile comes after the one that was running
      await until(async () => ((await rowOf('ABC-85'))?.comments === 1 ? true : undefined), 20_000, 'the new comment counted');
    } finally {
      fake.flags.slowTalk = 0;
    }
  });
});
