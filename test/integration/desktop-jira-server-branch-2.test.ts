import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { bare, fake, git, gitOf, list, localProject, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { agent, begun, branchOf, changes, earlier, next, ok, push, run, sourceOf, subjects, THEIRS } from './jira-branch-kit.js';

/**
 * The branch of an issue on the server is not simply gone on from: written again here, merged, deleted, in the way of what
 * is here (desktop-jira-server-branch.test.ts, the rest).
 */
useJiraKit();

describe('the branch of the issue on the server, and what is here, are not one line', () => {
  it('written again here since it was pushed (amended): the server\'s is not taken in as somebody else\'s, the new one takes its place', async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/a.js', 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf('In project', local)));
    git(local, 'commit', '-q', '--amend', '-m', 'feat: a better name');
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    ok(await run(w.key, sourceOf('In project', local)));
    assert.deepEqual(subjects(w.branch), ['feat: a better name', 'feat: Add numbers']);
  });

  it('merged, and still on the server: Run again does not go back to it – the work begins on what the folder\'s branch has now', async () => {
    const w = next();
    const local = localProject(bare);
    earlier(w);
    push('dev', 'chore: after it', { [`${w.key}-after.txt`]: 'after\n' }, w.branch);
    git(local, 'pull', '-q', '--ff-only', 'origin', 'dev');
    const from = git(bare, 'rev-parse', 'dev');
    agent(w.key, ['src/more.js', 'export const more = 1;\n']);
    ok(await run(w.key, sourceOf('Work tree', local)));
    assert.equal(git(bare, 'rev-parse', `${w.branch}~1`), from);
  });

  for (const place of ['Work tree', 'Git'] as const) it(`${place}: squash-merged, as Kurultay saw it, and still on the server: the next wish begins new and takes its place, also when a run failed in between`, async () => {
    const w = next();
    const local = localProject(bare);
    const file = `src/${w.key}.js`;
    agent(w.key, [file, 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf(place, local)));
    const merged = git(bare, 'rev-parse', w.branch);
    const iid = fake.mrs.findIndex((m) => m.source_branch === w.branch) + 1;
    push('dev', `feat: squash of ${w.key}`, { [file]: 'export const a = 1;\n' });
    git(local, 'pull', '-q', '--ff-only', 'origin', 'dev');
    fake.review.shas.set(iid, merged);
    fake.review.merged.add(iid);
    await list(true);
    await until(async () => ((await view(w.key)).row.state === 'merged' ? true : undefined), 30_000, 'the merge to be seen');
    fake.issues.find((i) => i.key === w.key)!.fields.description += '\nOne more.';
    await list(true);
    agent(w.key, ['src/more.js', `export const more = '${w.key}';\n`]);
    const hook = join(bare, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const r = await run(w.key, sourceOf(place, local)).finally(() => rmSync(hook));
    assert.match(`${r.state} ${r.detail}`, /^failed git push failed/);
    agent(w.key);
    ok(await run(w.key, sourceOf(place, local)));
    assert.deepEqual([subjects(w.branch), git(bare, 'rev-parse', `${w.branch}~1`)], [['feat: Add numbers'], git(bare, 'rev-parse', 'dev')]);
  });

  it('begun in Git with nothing committed, and the server\'s has a file of the same name, handed to Auto: it says which one and where, however often it is run – put aside, the work goes on', async () => {
    const w = next();
    agent(w.key, ['src/begun.js', 'export const begun = 1;\n']);
    await run(w.key, sourceOf('Git', ''), 'manual');
    await begun(w.key);
    await svc.call('jira.stop', { key: w.key });
    await settled(w.key);
    const tree = (await gitOf(w.key)).root;
    writeFileSync(join(tree, 'mine.txt'), 'an hour of work\n');
    push(w.branch, 'feat: from the other PC', { 'src/begun.js': 'export const other = 1;\n' }, 'dev');
    // (the state as v0.6.1 left it)
    const state = join(process.env.KURULTAY_HOME!, 'jira-state.json');
    writeFileSync(state, readFileSync(state, 'utf8').replace(/,\s*"unfinished": true/g, ''));
    agent(w.key, ['src/ended.js', 'export const ended = 1;\n']);
    for (let i = 0; i < 2; i++) {
      const r = await run(w.key, sourceOf('Git', ''));
      assert.ok(r.detail.includes('src/begun.js') && r.detail.endsWith(` – commit or put aside what is in the way in ${tree}, then run it again`), r.detail);
      assert.deepEqual(changes(tree), ['?? mine.txt', '?? src/begun.js']);
    }
    git(tree, 'stash', '-q', '-u');
    ok(await run(w.key, sourceOf('Git', '')));
    assert.deepEqual(subjects(w.branch), ['feat: from the other PC', 'feat: Add numbers']);
  });

  it('In project: committed by hand on the folder\'s branch, then handed to Auto – the person\'s commit goes along, the server\'s is taken in', async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/begun.js', 'export const begun = 1;\n']);
    await run(w.key, sourceOf('In project', local), 'manual');
    await begun(w.key);
    const c = await (await gitOf(w.key)).commit(['src/begun.js'], 'feat: by hand', { stay: true });
    assert.equal(c.ok, true, c.error);
    await svc.call('jira.stop', { key: w.key });
    await settled(w.key);
    earlier(w);
    agent(w.key, ['src/ended.js', 'export const ended = 1;\n']);
    ok(await run(w.key, sourceOf('In project', local)));
    assert.deepEqual(subjects(w.branch).sort(), ['feat: Add numbers', 'feat: by hand', 'feat: from the other PC']);
    assert.deepEqual([branchOf(local), changes(local)], [w.branch, THEIRS]);
  });

  it('a branch that is gone from the server and in its way in the folder ("kurultay"): found all the same, and gone on from', async () => {
    const w = next();
    const local = localProject(bare);
    for (const r of git(local, 'for-each-ref', '--format=%(refname)', 'refs/remotes/origin/kurultay/').split('\n').filter(Boolean)) git(local, 'update-ref', '-d', r);
    git(local, 'update-ref', 'refs/remotes/origin/kurultay', 'HEAD');
    earlier(w);
    agent(w.key, ['src/more.js', 'export const more = 1;\n']);
    ok(await run(w.key, sourceOf('In project', local)));
    assert.deepEqual(subjects(w.branch), ['feat: from the other PC', 'feat: Add numbers']);
  });

  it('merged and deleted on the server, still known here: Run again puts the branch there again', async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/a.js', 'export const a = 1;\n']);
    ok(await run(w.key, sourceOf('In project', local)));
    git(bare, 'branch', '-q', '-D', w.branch);
    agent(w.key, ['src/b.js', 'export const b = 1;\n']);
    ok(await run(w.key, sourceOf('In project', local)));
    assert.equal(git(bare, 'rev-parse', w.branch), git(local, 'rev-parse', 'HEAD'));
  });
});
