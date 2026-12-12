import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { modifiedSince, readCheckpoint, rewindCheckpoint } from '../../src/agents/checkpoint.js';
import { FolderSnapshot } from '../../src/agents/snapshot.js';
import { tmpProject } from '../helpers.js';

/** What an agent changed in a turn, from a private record of the folder – the turn's diff and what Discard puts back. */

describe('folder snapshot', () => {
  it('finds added, changed and deleted files; .gitignore applies; the project\'s own git is not touched', async () => {
    const root = tmpProject({ 'a.txt': 'one\n', 'b.txt': 'bee\n', '.gitignore': 'build/\n', 'build/out.o': 'x' }, { git: true });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'base'], { cwd: root });
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' });
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const snap = new FolderSnapshot(root, store);
    const before = await snap.take();
    writeFileSync(join(root, 'a.txt'), 'one\ntwo\n');
    rmSync(join(root, 'b.txt'));
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'new.ts'), 'export const x = 1;\n');
    writeFileSync(join(root, 'build', 'out.o'), 'changed');
    const work = join(store, 'turn1');
    mkdirSync(work, { recursive: true });
    const d = await snap.since(before, { checkpoint: join(work, 'checkpoint.json'), diff: join(work, 'changes.diff'), label: 'turn 1' });
    assert.deepEqual(d.files.sort((x, y) => x.path.localeCompare(y.path)), [{ path: 'a.txt', status: 'modified' }, { path: 'b.txt', status: 'deleted' }, { path: 'src/new.ts', status: 'added' }]);
    assert.match(readFileSync(join(work, 'changes.diff'), 'utf8'), /\+two/);
    assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }), head, 'HEAD unchanged');
    assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).includes('.kurultay'), false);
    const cp = readCheckpoint(join(work, 'checkpoint.json'))!;
    assert.deepEqual(Object.keys(cp.files).sort(), ['a.txt', 'b.txt', 'src/new.ts']);
    // the person edits one file afterwards: Discard leaves it and puts the others back
    writeFileSync(join(root, 'src', 'new.ts'), 'mine\n');
    assert.deepEqual(modifiedSince(root, cp), ['src/new.ts']);
    const r = rewindCheckpoint(root, join(work, 'checkpoint.json'));
    assert.deepEqual(r.restored.sort(), ['a.txt', 'b.txt']);
    assert.deepEqual(r.skipped, ['src/new.ts']);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'one\n');
    assert.equal(readFileSync(join(root, 'b.txt'), 'utf8'), 'bee\n');
  });

  it('works in a folder that is not a git repository, and an unchanged folder has no changes', async () => {
    const root = tmpProject({ 'main.c': 'int main(){}\n' });
    const snap = new FolderSnapshot(root, join(root, '..', `${root.split(/[\\/]/).pop()}-store`));
    const t = await snap.take();
    assert.deepEqual(await snap.since(t), { files: [], diff: '' });
    writeFileSync(join(root, 'main.c'), 'int main(){return 0;}\n');
    const d = await snap.since(t);
    assert.deepEqual(d.files, [{ path: 'main.c', status: 'modified' }]);
    assert.ok(!existsSync(join(root, '.git')), 'no .git made in the project');
  });

  it('a binary file is listed but not kept (Discard cannot put it back)', async () => {
    const root = tmpProject({ 'a.txt': 'a\n' });
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const snap = new FolderSnapshot(root, store);
    const t = await snap.take();
    writeFileSync(join(root, 'img.bin'), Buffer.from([0, 1, 2, 0, 255]));
    mkdirSync(join(store, 'w'), { recursive: true });
    const d = await snap.since(t, { checkpoint: join(store, 'w', 'cp.json'), diff: join(store, 'w', 'd.diff'), label: 'x' });
    assert.deepEqual(d.files, [{ path: 'img.bin', status: 'added' }]);
    assert.deepEqual(Object.keys(readCheckpoint(join(store, 'w', 'cp.json'))!.files), []);
  });
});
