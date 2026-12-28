import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { removalsDone, removeSoon, sweepTrash, TRASH } from '../../src/util/remove.js';
import { tmpProject } from '../helpers.js';

/**
 * Clean and deleting a project took Kurultay's folders away in one call: a clone or a project's
 * snapshots of thousands of files held the whole app until the last one was gone (on Windows an
 * antivirus looks at each). The folder is now gone at once – moved aside – and deleted in the background.
 */

const many = (dir: string, n: number) => {
  for (let d = 0; d < n / 100; d++) {
    mkdirSync(join(dir, `d${d}`), { recursive: true });
    for (let f = 0; f < 100; f++) writeFileSync(join(dir, `d${d}`, `f${f}.txt`), 'x');
  }
};

describe('removeSoon: a folder gone at once, deleted in the background', () => {
  it('the folder is gone when the call returns, the app is not held while its files are deleted, and nothing is left', async () => {
    const home = tmpProject({}, { prefix: 'k-remove-home-' });
    const target = join(home, 'jira-work', 'repo.issues', 'ABC-1');
    many(target, 3000);
    let ticks = 0;
    const tick = setInterval(() => ticks++, 1);
    const t0 = Date.now();
    await removeSoon(target, home);
    const took = Date.now() - t0;
    assert.equal(existsSync(target), false, 'gone when the call returns');
    // moved aside, under Kurultay's folder (the same volume): a rename, not the deletion
    assert.ok(took < 500, `took ${took} ms`);
    assert.ok(existsSync(join(home, TRASH)));
    await removalsDone();
    clearInterval(tick);
    assert.ok(ticks > 0, 'the event loop went on while the files were deleted');
    assert.deepEqual(readdirSync(join(home, TRASH)), [], 'everything deleted');
    assert.ok(existsSync(join(home, 'jira-work', 'repo.issues')), 'the folder around it stays');
  });

  it('outside Kurultay\'s folder: aside in its own parent; and what an earlier run left is swept', async () => {
    const home = tmpProject({}, { prefix: 'k-remove-home-' });
    const other = tmpProject({}, { prefix: 'k-remove-work-' });
    const target = join(other, 'tree');
    many(target, 200);
    await removeSoon(target, home);
    assert.equal(existsSync(target), false);
    await removalsDone();
    assert.deepEqual(readdirSync(join(other, TRASH)), []);
    // the app closed while it deleted: the next start sweeps it
    many(join(home, TRASH, 'left-1'), 100);
    await sweepTrash(home);
    assert.equal(existsSync(join(home, TRASH)), false);
    // nothing there: nothing done
    await removeSoon(join(home, 'not-there'), home);
  });

  it('a program has a folder deep in it open: gone, or (Windows) an error after seconds – not after minutes, somebody waits for it', async () => {
    const home = tmpProject({}, { prefix: 'k-remove-home-' });
    const target = join(home, 'mr-work', 'ABC-1');
    const held = join(target, 'repo', 'src');
    many(held, 100);
    const program = spawn(process.execPath, ['-e', 'console.log("here"); setInterval(() => {}, 1000)'], { cwd: held, stdio: ['ignore', 'pipe', 'inherit'] });
    const ended = once(program, 'exit');
    try {
      await once(program.stdout, 'data');
      const t0 = Date.now();
      const error = await removeSoon(target, home).then(() => undefined, (e: Error) => e);
      const took = Date.now() - t0;
      assert.ok(took < 60_000, `took ${took} ms`);
      assert.equal(existsSync(target), !!error, String(error));
    } finally {
      program.kill();
      await ended;
    }
    // it let go: the rest goes, too
    await removeSoon(target, home);
    await removalsDone();
    assert.equal(existsSync(target), false);
  });
});
