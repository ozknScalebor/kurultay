import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { eachRefusedOnce } from '../git-refused.js';
import { bare, git, useJiraKit } from '../jira-modes-kit.js';
import { begin, branch, mrOf, PLACES, subjects, toAuto } from './flow-kit.js';

/**
 * Windows refuses a repository's config to a git command that starts while another one writes it. Here every git command
 * of the app is refused once like that, wherever the work is done: each is asked again – what the panel shows and what is
 * committed, pushed and opened is what it is without.
 */

useJiraKit();

describe('git refused the config for a moment: asked again', () => {
  it('project session: the panel, Commit on a new branch, Push, Create merge request', async () => {
    const { refused } = await eachRefusedOnce(async () => {
      const w = await begin('project session');
      const st = await w.status();
      assert.deepEqual([st.flow.asks, st.remotes, st.files.map((f) => f.path)], [true, ['origin'], ['src/one.js']]);
      const name = branch(w, `refused-${w.n}`);
      const c = await w.commit('src/one.js', 'feat: one', { name });
      assert.deepEqual([c.ok, c.status?.branch, c.status?.flow.branch], [true, name, name], c.error);
      const p = await w.call('git.push');
      assert.deepEqual([p.ok, p.status?.upstream], [true, `origin/${name}`], p.error);
      const m = await w.call('git.request');
      assert.deepEqual([m.ok, mrOf(name)?.target_branch, subjects(`${w.home}..${name}`)], [true, w.home, ['feat: one']], m.error);
    });
    assert.ok(refused.length > 50, `${refused.length} refused`);
  });

  for (const place of PLACES.slice(1)) {
    it(`${place}: committed in the panel, then handed to Auto: its commit, its push and its merge request; the person's own file in their folder stays theirs`, async () => {
      await eachRefusedOnce(async () => {
        const w = await begin(place);
        const name = branch(w, '');
        assert.equal((await w.commit('src/one.js', 'feat: one', { name })).ok, true);
        if (!w.own) writeFileSync(join(w.root, 'mine.txt'), 'my own\n');
        await (await toAuto(w))();
        assert.deepEqual([mrOf(name)?.target_branch, git(bare, 'diff', '--name-only', `${w.home}...${name}`).split('\n').sort()], [w.home, ['src/auto.js', 'src/one.js']]);
        if (!w.own) assert.equal(git(w.root, 'status', '--porcelain'), '?? mine.txt');
        // (a work tree of the person's folder lets go of the branch: they can have it there)
        if (place === 'work tree') assert.equal(git(w.root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
      });
    });
  }
});
