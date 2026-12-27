import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { GitRepo } from '../../src/integrations/gitlab.js';
import { tmpProject } from '../helpers.js';

/** Kurultay's own commit of a work: only the work is in it, and what the person had staged beside it is as it was. */
describe('the commit of a work', () => {
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = (s: string) => s.split('\n').filter(Boolean);
  const repo = (files: Record<string, string>) => {
    const dir = tmpProject(files);
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.name', 'P');
    git(dir, 'config', 'user.email', 'p@p');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-qm', 'init');
    return dir;
  };
  const inIt = (dir: string) => lines(git(dir, 'show', '--format=', '--name-status', '--no-renames', 'HEAD'));

  it('with something of the person\'s staged beside it, and a hook that formats what is committed and adds it again: nothing of the work is left staged', async () => {
    const dir = repo({ 'a.js': 'let x = 0\n', 'version.txt': '1\n' });
    writeFileSync(join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho "let x = 1;" > a.js\necho 2 > version.txt\ngit add a.js version.txt\n', { mode: 0o755 });
    writeFileSync(join(dir, 'mine.txt'), 'mine\n');
    git(dir, 'add', 'mine.txt');
    writeFileSync(join(dir, 'a.js'), 'let x = 1\n');
    // (git that was ended in the middle of an earlier commit, and could not take its lock away)
    writeFileSync(join(dir, '.git', 'index.kurultay.lock'), '');
    assert.equal(await new GitRepo(dir).commit('feat: x', [], ['a.js']), true);
    assert.deepEqual([inIt(dir), git(dir, 'show', 'HEAD:a.js'), git(dir, 'status', '--porcelain')], [['M\ta.js', 'M\tversion.txt'], 'let x = 1;\n', 'A  mine.txt\n']);
    assert.deepEqual(readdirSync(join(dir, '.git')).filter((f) => f.startsWith('index')).sort(), ['index', 'index.kurultay.lock']);
  });

  it('what is changed is looked at without a write: git holds no lock in the person\'s folder for it', async () => {
    const dir = repo({ 'a.js': 'let x = 0\n' });
    const index = () => readFileSync(join(dir, '.git', 'index')).toString('hex');
    // (written again as it was: git status would put its new time into the index)
    utimesSync(join(dir, 'a.js'), 1e9, 1e9);
    const was = index();
    assert.deepEqual(await new GitRepo(dir).changed(), []);
    assert.equal(index(), was);
  });

  it('a file taken out of git: deleted and made anew, or kept in the folder and ignored from now on', async () => {
    const dir = repo({ 'a.txt': 'a\n', '.env': 'KEY=1\n' });
    git(dir, 'rm', '-q', 'a.txt');
    writeFileSync(join(dir, 'a.txt'), 'anew\n');
    git(dir, 'rm', '-q', '--cached', '.env');
    writeFileSync(join(dir, '.gitignore'), '.env\n');
    const r = new GitRepo(dir);
    assert.equal(await r.commit('feat: x', [], await r.changed()), true);
    assert.deepEqual([inIt(dir), git(dir, 'status', '--porcelain')], [['D\t.env', 'A\t.gitignore', 'M\ta.txt'], '']);
  });
});
