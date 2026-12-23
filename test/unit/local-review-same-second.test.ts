import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'node:test';
import { LocalReviews, type LocalReviewsDeps } from '../../src/desktop/local-review.js';
import { tmpProject } from '../helpers.js';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('a local review sees a file edited in the second of the commit, to the same size', async () => {
  process.env.KURULTAY_HOME = tmpProject({}, { prefix: 'k-local-second-home-' });
  const root = tmpProject({ 'a.js': 'x = min;\n' }, { prefix: 'k-local-second-' });
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd: root, stdio: 'ignore' });
  git('init', '-q');
  // the file, the commit and the edit within one second; the review looks in a later one
  await wait(1010 - (Date.now() % 1000));
  writeFileSync(join(root, 'a.js'), 'x = min;\n');
  git('add', '.');
  git('commit', '-qm', 'one');
  writeFileSync(join(root, 'a.js'), 'x = max;\n');
  await wait(1100);
  const { diff } = await new LocalReviews({} as LocalReviewsDeps).change(root, { kind: 'uncommitted' });
  assert.match(diff, /^-x = min;$/m);
  assert.match(diff, /^\+x = max;$/m);
});
