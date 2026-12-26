import assert from 'node:assert/strict';
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { bare, fake, git, gitOf, home, localProject, repoUrl, restartApp, settled, svc, useJiraKit } from '../jira-modes-kit.js';
import { agent, begun, branchOf, changes, earlier, LOCAL, next, ok, PLACES, run, sourceOf, subjects, THEIRS } from './jira-branch-kit.js';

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
      assert.deepEqual([subjects(w.branch), w.mrs()], [['feat: from the other PC', 'feat: Add numbers'], ['main']], `fetched: ${fetched}`);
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

  it('worked on in Git into main first, with a follow-up, then in the folder, which is on dev: one line of commits, one merge request – also with .kurultay emptied in between (all but config.json)', async () => {
    for (const emptied of [true, false]) {
      const w = next();
      const main = { ...sourceOf('Git', ''), target: 'main' };
      agent(w.key, ['src/git.js', 'export const git = 1;\n']);
      ok(await run(w.key, main));
      await svc.call('goals.add', { key: w.key, text: 'Write more.js too' });
      agent(w.key, ['src/more.js', 'export const more = 1;\n']);
      ok(await run(w.key, main));
      if (emptied) await restartApp(() => { for (const f of readdirSync(home)) if (f !== 'config.json') rmSync(join(home, f), { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
      const local = localProject(bare);
      // (main has no DEV.md: a change in it would be in the way)
      git(local, 'checkout', '-q', 'DEV.md');
      agent(w.key, ['src/local.js', 'export const local = 1;\n']);
      ok(await run(w.key, sourceOf('In project', local)));
      const files = git(bare, 'log', '--reverse', '--format=', '--name-only', `main..${w.branch}`).split('\n').filter((l) => l.startsWith('src/'));
      assert.deepEqual([files, w.mrs()], [['src/git.js', 'src/more.js', 'src/local.js'], ['main']], `.kurultay emptied: ${emptied}`);
    }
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
});
