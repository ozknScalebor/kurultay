import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import { tmpProject } from '../helpers.js';

process.env.KURULTAY_HOME = tmpProject({}, { prefix: 'k-looks-home-' });

/** Two looks at a project at the same moment: one that rewrote the index made the other miss a changed file. */
describe('desktop service: looking at a project does not write its git index', () => {
  const svc = new DesktopService({});
  after(() => svc.dispose());
  for (const [name, look] of [
    ['Local in Review', () => svc.call('local.list')],
    ['the Git panel', (project: string) => svc.call('git.status', { project })],
  ] as Array<[string, (project: string) => Promise<unknown>]>) {
    it(name, async () => {
      const root = tmpProject({ 'a.txt': 'one\n' }, { prefix: 'k-looks-' });
      for (const args of [['init', '-q'], ['add', '.'], ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one']]) execFileSync('git', args, { cwd: root });
      await svc.call('projects.add', { path: root });
      const index = () => readFileSync(join(root, '.git', 'index'));
      // the same text with another time: what a plain git status writes down in the index
      const touch = (year: number) => utimesSync(join(root, 'a.txt'), new Date(year, 1), new Date(year, 1));
      touch(2020);
      const before = index();
      await look(root);
      assert.ok(index().equals(before), 'the index is as it was');
      execFileSync('git', ['status'], { cwd: root });
      assert.ok(!index().equals(before), 'a plain git status writes it (the check above can fail)');
    });
  }
});
