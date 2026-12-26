import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { bare, fake, git, gitOf, list, localProject, repoUrl, settled, svc, until, useJiraKit, view } from '../jira-modes-kit.js';
import { agent, begun, branchOf, changes, earlier, LOCAL, next, ok, PLACES, push, run, sourceOf, subjects, THEIRS } from './jira-branch-kit.js';

/**
 * The server has the branch of an issue already – from another PC, of a colleague, from a work in Git before: the work
 * goes on from there, in every mode, and its open merge request is updated. No commit of anybody goes.
 */
useJiraKit();

describe('the branch of the issue is on the server already', () => {
  for (const place of LOCAL) it(`Auto, ${place}: the work goes on from it, whether this folder knew it or not, and its open merge request is updated – no second one into the folder's branch`, async () => {
    for (const fetched of [true, false]) {
      const w = next();
      const before = fetched ? undefined : localProject(bare);
      earlier(w);
      const local = before ?? localProject(bare);
      agent(w.key, ['src/more.js', `export const more = 1;\n`]);
      const r = await run(w.key, sourceOf(place, local));
      ok(r);
      assert.deepEqual(subjects(w.branch), ['feat: from the other PC', 'feat: Add numbers'], `fetched: ${fetched}`);
      assert.deepEqual(w.mrs(), ['main']);
      assert.ok(r.log.some((l) => /\(goes on from the server\)/.test(l)) && r.log.some((l) => /merge request updated/.test(l)), r.log.join('\n'));
      assert.ok(!r.log.some((l) => l.includes(`${w.branch} → `)), 'no branch it would go into is named: it is main\'s, as the merge request says');
      assert.match(fake.comments.filter((c) => c.key === w.key).at(-1)!.body, new RegExp(`Branch: \\{\\{${w.branch}\\}\\} → \\{\\{main\\}\\}`), 'the issue is told where it goes');
      assert.deepEqual([branchOf(local), changes(local)], [place === 'In project' ? w.branch : 'dev', THEIRS]);
    }
  });

  for (const place of PLACES) it(`Manual, ${place}: the work is on it from the start – staying there is chosen when Commit asks, Push adds to it, its open merge request is the work's`, async () => {
    const w = next();
    earlier(w);
    const local = localProject(bare);
    agent(w.key, ['src/more.js', `export const more = 1;\n`]);
    await run(w.key, sourceOf(place, local), 'manual');
    await begun(w.key);
    const g = await gitOf(w.key);
    assert.equal(branchOf(g.root), w.branch);
    const c = await g.commit(['src/more.js'], 'feat: by hand');
    assert.deepEqual([c.ask?.on, c.ask?.stays], [w.branch, true], JSON.stringify(c));
    const done = await g.commit(['src/more.js'], 'feat: by hand', { stay: true });
    assert.equal(done.ok, true, done.error);
    const p = await g.push();
    assert.equal(p.ok, true, p.error);
    assert.deepEqual(subjects(w.branch), ['feat: from the other PC', 'feat: by hand']);
    const m = await g.request();
    assert.equal(m.ok, true, m.error);
    assert.deepEqual([w.mrs(), m.text], [['main'], `!${fake.mrs.length} was open already, into main: it has your commits now; its link is on ${w.key}.`]);
  });

  it('worked on in Git first, then in the folder: one line of commits, one merge request', async () => {
    const w = next();
    agent(w.key, ['src/git.js', 'export const git = 1;\n']);
    ok(await run(w.key, sourceOf('Git', '')));
    const local = localProject(bare);
    agent(w.key, ['src/local.js', 'export const local = 1;\n']);
    ok(await run(w.key, sourceOf('In project', local)));
    assert.deepEqual(git(bare, 'log', '--reverse', '--format=%s', '--name-only', `dev..${w.branch}`).split('\n').filter((l) => l.startsWith('src/')), ['src/git.js', 'src/local.js']);
    assert.deepEqual(w.mrs(), ['dev']);
  });

  it('In project, a change of the person\'s in the way: git does not switch the folder – it says which file, and the folder is as it was; put aside, the work goes on', async () => {
    const w = next();
    // (made from main, which has no DEV.md)
    const theirs = earlier(w, 'main');
    const local = localProject(bare);
    agent(w.key, ['src/more.js', 'export const more = 1;\n']);
    const r = await run(w.key, sourceOf('In project', local));
    assert.equal(r.state, 'failed');
    assert.match(r.detail, /^could not switch to kurultay\/ABC-\d+, which the server has in .*DEV\.md – commit or put aside your changes there first$/s);
    assert.deepEqual([branchOf(local), changes(local), git(local, 'for-each-ref', `refs/heads/${w.branch}`), git(bare, 'rev-parse', w.branch)], ['dev', THEIRS, '', theirs]);
    git(local, 'stash', '-q');
    ok(await run(w.key, sourceOf('In project', local)));
    assert.deepEqual(subjects(w.branch, 'main'), ['feat: from the other PC', 'feat: Add numbers']);
  });

  it('begun in Manual in a work tree, nothing committed, then handed to Auto: what was done goes on top of it – the folder\'s branch is not mixed in', async () => {
    const w = next();
    const local = localProject(bare);
    agent(w.key, ['src/begun.js', 'export const begun = 1;\n']);
    await run(w.key, sourceOf('Work tree', local), 'manual');
    await begun(w.key);
    await svc.call('jira.stop', { key: w.key });
    await settled(w.key);
    earlier(w, 'main');
    agent(w.key, ['src/ended.js', 'export const ended = 1;\n']);
    ok(await run(w.key, sourceOf('Work tree', local)));
    assert.deepEqual(subjects(w.branch, 'main'), ['feat: from the other PC', 'feat: Add numbers']);
    assert.deepEqual(git(bare, 'diff', '--name-only', `main...${w.branch}`).split('\n'), [`${w.key}.txt`, 'src/begun.js', 'src/ended.js']);
    assert.deepEqual(w.mrs(), ['main']);
  });

  it('the server cannot be reached when the work begins: it goes on from the branch as last fetched, and the log says so', async () => {
    const w = next();
    const theirs = earlier(w);
    const local = localProject(bare);
    git(local, 'remote', 'set-url', 'origin', pathToFileURL(join(local, 'nowhere.git')).href);
    agent(w.key, ['src/more.js', 'export const more = 1;\n'], () => git(local, 'remote', 'set-url', 'origin', repoUrl()));
    const r = await run(w.key, sourceOf('Work tree', local));
    ok(r);
    assert.ok(r.log.some((l) => l.includes(`the server could not be asked for ${w.branch} – it is taken as it was last fetched`)), r.log.join('\n'));
    assert.equal(git(bare, 'rev-parse', `${w.branch}~1`), theirs);
  });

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
    // (the fake server lists it as open still)
    fake.mrs[iid - 1]!.source_branch = 'was-merged';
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
