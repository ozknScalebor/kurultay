import assert from 'node:assert/strict';
import child from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { useJiraKit } from '../jira-modes-kit.js';
import { begin, branch, buttons, PLACES } from './flow-kit.js';

/**
 * Every git command is a process, slow to start on Windows (an antivirus looks at each): the Git panel's look, every few
 * seconds, and its buttons start few of them, together where one does not need the other's answer, and none that the
 * whole app waits for.
 */

/** What a call starts: how many commands, how many one after another at most, and the ones the app stands still for. */
async function started<T>(call: () => Promise<T>): Promise<{ r: T; n: number; row: number; still: string[] }> {
  const real = { execFile: child.execFile, execFileSync: child.execFileSync, spawnSync: child.spawnSync };
  let [n, row, ended] = [0, 0, 0];
  const still: string[] = [];
  const execFile = (...a: unknown[]) => {
    n++;
    // (after the ones that ended before it started – however long each takes)
    const at = ended + 1;
    row = Math.max(row, at);
    const done = a.pop() as (...r: unknown[]) => void;
    return (real.execFile as (...x: unknown[]) => unknown)(...a, (...r: unknown[]) => {
      ended = Math.max(ended, at);
      done(...r);
    });
  };
  const sync = (name: 'execFileSync' | 'spawnSync') => (...a: unknown[]) => {
    still.push(`${String(a[0])} ${(a[1] as string[] | undefined)?.join(' ') ?? ''}`);
    return (real[name] as (...x: unknown[]) => unknown)(...a);
  };
  Object.assign(child, { execFile, execFileSync: sync('execFileSync'), spawnSync: sync('spawnSync') });
  syncBuiltinESMExports();
  try {
    return { r: await call(), n, row, still };
  } finally {
    Object.assign(child, real);
    syncBuiltinESMExports();
  }
}

useJiraKit();

describe('the Git panel starts few git commands', () => {
  for (const place of PLACES) {
    it(place, async () => {
      const w = await begin(place);
      const look = await started(() => w.status());
      assert.deepEqual([look.r.files.length, look.still, look.row], [1, [], 3], 'three in a row, whatever the look needs');
      assert.ok(look.n <= (w.jira ? 11 : 9), `a look: ${look.n}`);
      await w.call('git.stage', { paths: ['src/one.js'] });
      const first = await started(() => w.call('git.commit', { message: 'feat: one', name: branch(w, 'few') }));
      assert.deepEqual([first.r.ok, first.still], [true, []]);
      // (some room: less than one more look at the whole work would take)
      assert.ok(first.n <= (w.jira ? 50 : 44) && first.row <= 20, `Commit on a new branch: ${first.n}, ${first.row} in a row`);
      writeFileSync(join(w.root, 'src/two.js'), 'export const TWO = 2;\n');
      await w.call('git.stage', { paths: ['src/two.js'] });
      const next = await started(() => w.call('git.commit', { message: 'feat: two' }));
      assert.deepEqual([next.r.ok, next.still], [true, []]);
      assert.ok(next.n <= (w.jira ? 30 : 25) && next.row <= 11, `the next Commit: ${next.n}, ${next.row} in a row`);
      const push = await started(() => w.call('git.push'));
      assert.deepEqual([push.r.ok, push.still, buttons(push.r.status.flow).push], [true, [], [false, 'Push']]);
    });
  }
});
