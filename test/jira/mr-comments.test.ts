import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, ctl, fake, git, gitOf, handOn, issue, list, localProject, repoUrl, restartApp, session, settled, svc, until, useJiraKit, view, type PanelAnswer } from '../jira-modes-kit.js';
import { conversationOf, fromServer, onServer, say, turnsDone, write } from './jira-scenario-kit.js';

/**
 * A reviewer comments on the merge request Kurultay opened for a Jira issue. Nothing happens by itself: Review and the
 * issue's row show how many comments wait. Fix with AI is the same as on any merge request (test/integration/
 * mr-fix-suite.ts): a work of its own in Review, in a work tree of the branch – the issue's conversation and its work
 * tree stay as they are, and take in what was fixed the next time they are used. What the issue adds: the agent is told
 * of it, and the commits name it.
 */

useJiraKit();

type Row = { id: string; n: number; do?: boolean; why?: string; done?: boolean };
type Fix = { waiting: string[]; work?: { session: string; dir: string; rows: Row[]; running: boolean } };
type ReviewItem = { id: string; iid: number; jira?: { key: string; comments: number } };
type ReviewDetail = { mr: { state?: string }; discussions: Array<{ id: string; notes: Array<{ body: string }> }>; jira?: { key: string }; fix?: Fix };
type Sent = PanelAnswer & { closed?: boolean; answers?: { rows: Row[] } };
const SIGN = '\n\n— Kurultay';
const iidOf = (key: string) => fake.mrs.findIndex((m) => m.source_branch.includes(key)) + 1;
const rowOf = async (key: string) => (await list()).issues.find((r) => r.key === key) as { state: string; comments?: number } | undefined;
/** the Jira list read again (Refresh): the comments on Kurultay's merge requests are counted with it */
async function counted(key: string, n: number | undefined) {
  await list(true);
  return until(async () => ((await rowOf(key))?.comments === n ? true : undefined), 20_000, `${key} counted ${n}`).catch(async (e) => {
    throw new Error(`${(e as Error).message}: ${(await rowOf(key))?.comments}`);
  });
}
const itemOf = async (key: string) => ((await svc.call('reviews.list', { refresh: true })) as { items: ReviewItem[] }).items.find((m) => m.iid === iidOf(key));
const detail = async (id: string) => (await svc.call('reviews.get', { id, refresh: true })) as ReviewDetail;
const replies = (key: string) => Object.fromEntries(fake.review.replies.filter((r) => r.iid === iidOf(key)).map((r) => [r.discussion, r.body]));

/** Fix with AI, from the button to the end: the agent weighs, does what it proposed, the person commits and pushes with the answers */
async function fixed(id: string): Promise<Sent & { told: string }> {
  const { session: sid } = (await svc.call('reviews.fix', { id })) as { session: string };
  const told = (await turnsDone(sid, 1)).turns[0]!.text;
  await svc.call('reviews.fixDo', { id });
  await turnsDone(sid, 2);
  const { dir } = (await detail(id)).fix!.work!;
  git(dir, 'config', 'user.name', 'Dev');
  git(dir, 'config', 'user.email', 'dev@example.com');
  const who = { project: dir, session: sid };
  await svc.call('git.stage', { ...who, paths: ((await svc.call('git.status', who)) as { files: Array<{ path: string }> }).files.map((f) => f.path) });
  const c = (await svc.call('git.commit', { ...who, message: 'refactor: as the review says' })) as PanelAnswer;
  assert.deepEqual([c.ok, c.ask], [true, undefined], c.error);
  const q = (await svc.call('git.push', who)) as Sent;
  assert.ok(q.answers, JSON.stringify(q).slice(0, 600));
  const r = (await svc.call('git.push', { ...who, answers: q.answers.rows.flatMap((x) => (x.done ? [{ id: x.id, done: true }] : x.why ? [{ id: x.id, done: false, why: x.why }] : [])) })) as Sent;
  return { ...r, told };
}
/** the agent: writes `file` for the issue, weighs the comments, does what is chosen */
function agent(key: string, file: string, first: string, better: string): void {
  ctl.script = (user, step) => {
    if (user.includes('# Review comments on the merge request')) return [write(file, 'too early\n')][step] ?? say('Comment 1: do – const is better\nComment 2: skip – the text comes from the product team');
    if (user.includes('# What I chose')) return [write(file, better)][step] ?? say('Done.\n\nComment 1: done');
    if (user.includes(`${key}: `)) return [write(file, first)][step] ?? say('Written.');
    return undefined;
  };
}

describe('Jira: a reviewer\'s comments on the merge request', () => {
  it('Auto work: the badge after the app is opened again; Fix with AI in Review knows the issue, and its commit names it; the issue\'s own conversation is not touched; answered, the badge goes', async () => {
    fake.issues.push(issue('ABC-85', 'Add a greeting', 'Write src/greet.js. The words come from marketing.'));
    agent('ABC-85', 'src/greet.js', "export var greet = (n) => 'Hello ' + n;\n", 'export const greet = (n) => `Hello ${n}`;\n');
    await svc.call('jira.run', { key: 'ABC-85', source: fromServer(repoUrl(), 'main'), mode: 'auto' });
    await settled('ABC-85');
    assert.equal((await view('ABC-85')).row.state, 'mr');
    const { source_branch: branch } = fake.mrs[iidOf('ABC-85') - 1]!;
    const own = (await view('ABC-85')).session!;
    const before = await session(own);
    const d1 = fake.review.add(iidOf('ABC-85'), 'var → const: greet is never reassigned', { path: 'src/greet.js', line: 1 });
    const d2 = fake.review.add(iidOf('ABC-85'), 'Add a Turkish greeting too');
    // the app closed and opened again later: nothing was done by itself
    await restartApp();
    await counted('ABC-85', 2);
    assert.equal(((await view('ABC-85')).row as { comments?: number }).comments, 2, 'on the issue\'s own screen too');
    assert.deepEqual([fake.review.replies.length, onServer(branch, 'main').commits.length], [0, 1]);
    const item = (await itemOf('ABC-85'))!;
    assert.deepEqual(item.jira, { key: 'ABC-85', comments: 2 });
    assert.deepEqual([(await detail(item.id)).jira, (await detail(item.id)).fix], [{ key: 'ABC-85' }, { waiting: [d1, d2] }]);

    const r = await fixed(item.id);
    assert.deepEqual([r.ok, r.closed], [true, true], r.error);
    assert.match(r.told, /## The Jira issue it is for\nABC-85: Add a greeting\n\nWrite src\/greet\.js\. The words come from marketing\./);
    const sha = git(bare, 'rev-parse', '--short=8', branch);
    assert.deepEqual(replies('ABC-85'), { [d1]: `Yapıldı (${sha}): \`src/greet.js\`.${SIGN}`, [d2]: `Değiştirilmedi: the text comes from the product team${SIGN}` });
    assert.deepEqual(onServer(branch, 'main').bodies[0], 'refactor: as the review says\n\nRefs: ABC-85');
    assert.equal(fake.mrs.filter((m) => m.source_branch === branch).length, 1, 'the same merge request');
    assert.deepEqual([(await rowOf('ABC-85'))?.comments, ((await svc.call('reviews.list')) as { items: ReviewItem[] }).items.find((m) => m.iid === iidOf('ABC-85'))?.jira?.comments], [undefined, 0], 'the badge goes at once, before the server is read again');
    // the issue: still its merge request, its conversation and its work tree as they were
    const v = await view('ABC-85');
    assert.deepEqual([v.row.state, v.session, (await session(own)).turns.length], ['mr', own, before.turns.length]);
    await counted('ABC-85', undefined);
    assert.deepEqual((await itemOf('ABC-85'))?.jira, { key: 'ABC-85', comments: 0 });
    assert.deepEqual((await detail(item.id)).fix, { waiting: [] });
    await assert.rejects(() => svc.call('reviews.fix', { id: item.id }), /no comment waits on the merge request/);
  });

  it('taken up again after it, by the person: the work has the fix in it; Auto made its branch, so Commit asks – staying is chosen already – and the commits go on top', async () => {
    const { source_branch: branch } = fake.mrs[iidOf('ABC-85') - 1]!;
    const fix = git(bare, 'rev-parse', branch);
    await svc.call('jira.run', { key: 'ABC-85', source: fromServer(repoUrl(), 'main'), mode: 'manual' });
    await until(async () => ((await view('ABC-85')).row.state === 'yours' ? true : undefined), 60_000, 'with the person');
    const g = await gitOf('ABC-85');
    assert.equal(readFileSync(join(g.root, 'src/greet.js'), 'utf8').trim(), 'export const greet = (n) => `Hello ${n}`;');
    const st = await g.status();
    assert.deepEqual([st.branch, st.flow.branch, st.flow.asks, st.flow.push.on], [branch, undefined, true, false]);
    await svc.call('sessions.send', { id: (await view('ABC-85')).session, text: 'ABC-85: once more' });
    await until(async () => (!(await session((await view('ABC-85')).session!)).running ? true : undefined), 60_000, 'its turn');
    writeFileSync(join(g.root, 'src/bye.js'), "export const bye = 'Bye';\n");
    git(g.root, 'checkout', '-q', '--', 'src/greet.js');
    const { ask } = await g.commit(['src/bye.js'], 'feat: bye');
    assert.deepEqual([ask?.on, ask?.stays, ask?.onMr], [branch, true, `!${iidOf('ABC-85')}`]);
    assert.equal((await g.commit(['src/bye.js'], 'feat: bye', { stay: true, on: branch })).ok, true);
    const p = await g.push();
    assert.equal(p.ok, true, p.error);
    assert.equal(git(bare, 'rev-parse', `${branch}~1`), fix, 'on top of the fix');
    await svc.call('jira.finish', { key: 'ABC-85' });
    assert.equal((await view('ABC-85')).row.state, 'mr');
  });

  for (const place of ['a clone', 'In project'] as const) {
    it(`${place}: comments fixed in Review while the person works on beside the merge request: nothing of theirs is touched, and their Push has both`, async () => {
      const key = place === 'a clone' ? 'ABC-86' : 'ABC-87';
      const file = `src/${key.toLowerCase()}.js`;
      fake.issues.push(issue(key, 'Add a farewell', `Write ${file}.`));
      agent(key, file, "export var bye = 'Bye';\n", "export const bye = 'Bye';\n");
      let source: Record<string, unknown> = fromServer(repoUrl(), 'main');
      if (place === 'In project') {
        const dir = localProject(bare);
        await svc.call('projects.add', { path: dir });
        source = { kind: 'local', dir, inPlace: true };
      }
      await svc.call('jira.run', { key, source, mode: 'manual' });
      await turnsDone(await conversationOf(key), 1);
      await handOn(key, { files: [file], message: 'feat: bye' });
      const { source_branch: branch } = fake.mrs[iidOf(key) - 1]!;
      // the person goes on beside it: one commit not pushed, one file not committed
      const g = await gitOf(key);
        writeFileSync(join(g.root, 'src/more.js'), '// more\n');
      assert.equal((await g.commit(['src/more.js'], 'feat: more')).ok, true);
      writeFileSync(join(g.root, 'src/half.js'), '// half\n');
      const head = git(g.root, 'rev-parse', 'HEAD');
      const d1 = fake.review.add(iidOf(key), 'const, please', { path: file, line: 1 });
      const d2 = fake.review.add(iidOf(key), 'And in Turkish');
      const item = (await itemOf(key))!;
      const r = await fixed(item.id);
      assert.deepEqual([r.ok, r.closed], [true, true], r.error);
      assert.deepEqual(Object.keys(replies(key)).sort(), [d1, d2].sort());
      assert.deepEqual([git(g.root, 'rev-parse', 'HEAD'), existsSync(join(g.root, 'src/half.js'))], [head, true], 'their folder is as it was');
      const p = await g.push();
      if (place === 'In project') {
        // (their own folder: never merged by a button)
        assert.match(p.error ?? '', /pull first/);
        git(g.root, 'merge', '-q', '--no-edit', `origin/${branch}`);
        assert.equal((await g.push()).ok, true);
      } else assert.equal(p.ok, true, p.error);
      assert.equal(git(bare, 'show', `${branch}:${file}`), "export const bye = 'Bye';");
      assert.equal(git(bare, 'show', `${branch}:src/more.js`), '// more');
      assert.ok(existsSync(join(g.root, 'src/half.js')));
    });
  }

  it('merged: the badge goes, its comments are not read any more, and Fix with AI is not there', async () => {
    const iid = iidOf('ABC-86');
    const { id } = (await itemOf('ABC-86'))!;
    fake.review.add(iid, 'one more');
    await counted('ABC-86', 1);
    fake.review.merged.add(iid);
    await counted('ABC-86', undefined);
    await assert.rejects(() => svc.call('reviews.fix', { id }), /the merge request is merged – nothing more goes to it/);
    assert.equal((await detail(id)).fix, undefined);
    const reads = fake.review.reads.filter((x) => x === iid).length;
    fake.review.add(iid, 'after the merge');
    await list(true);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(fake.review.reads.filter((x) => x === iid).length, reads, 'not read any more');
    assert.equal((await itemOf('ABC-86'))?.jira, undefined, 'not in the open list');
  });

  it('a comment made while the merge requests are being read, and Refresh pressed meanwhile: read once more – the badge is not left behind', async () => {
    await counted('ABC-85', undefined);
    fake.flags.slowTalk = 600;
    try {
      await list(true);
      await new Promise((r) => setTimeout(r, 150));
      fake.review.add(iidOf('ABC-85'), 'one more thing');
      await list(true);
      // no other Refresh: the read asked for meanwhile comes after the one that was running
      await until(async () => ((await rowOf('ABC-85'))?.comments === 1 ? true : undefined), 20_000, 'the new comment counted');
    } finally {
      fake.flags.slowTalk = 0;
    }
  });
});
