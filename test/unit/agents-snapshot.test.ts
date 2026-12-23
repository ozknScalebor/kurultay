import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CheckpointRecorder, modifiedSince, readCheckpoint, rewindCheckpoint } from '../../src/agents/checkpoint.js';
import { FolderSnapshot, SLICE_MS, streamBlobs } from '../../src/agents/snapshot.js';
import { tmpProject } from '../helpers.js';

/** What an agent changed in a turn, from a private record of the folder – the turn's diff and what Discard puts back. */

describe('folder snapshot', () => {
  it('reading the files of a first record gives way to the rest of the app every few milliseconds, also when nothing is ever full', async () => {
    // a slow disk (Windows, an antivirus): 1 ms a file, 400 files; the writer never makes it wait
    const busy = (ms: number) => { const end = performance.now() + ms; while (performance.now() < end); };
    const paths = Array.from({ length: 400 }, (_, i) => `f${i}.txt`);
    const out: string[] = [];
    let last = performance.now();
    let longest = 0;
    let ticks = 0;
    const timer = setInterval(() => { const now = performance.now(); longest = Math.max(longest, now - last); last = now; ticks++; }, 1);
    last = performance.now();
    await streamBlobs(paths, (rel) => {
      busy(1);
      return rel === 'f3.txt' ? undefined : rel === 'f5.txt' ? (() => { throw new Error('gone'); })() : Buffer.from(rel);
    }, async (b) => void out.push(String(b)));
    clearInterval(timer);
    // the timers ran all along: no stretch much longer than a slice (the whole reading takes 400 ms)
    assert.ok(longest < SLICE_MS * 4, `the longest stretch without the event loop: ${Math.round(longest)} ms`);
    assert.ok(ticks >= 10, `${ticks} timer ticks`);
    // every file that could be read, as a blob; the ones that could not are left out
    assert.equal(out.length, 398 * 3);
    assert.deepEqual(out.slice(0, 3), ['blob\ndata 6\n', 'f0.txt', '\n']);
    assert.ok(!out.includes('f3.txt') && !out.includes('f5.txt'));
  });


  it('a checkpoint keeps the bytes of a file that is not UTF-8 (Windows-1254): Discard writes them back as they were; a UTF-8 one stays text', () => {
    const root = tmpProject({}, { prefix: 'k-snap-cp-' });
    const cp1254 = Buffer.from([0x2f, 0x2f, 0x20, 0xd6, 0x64, 0x65, 0xfd, 0x0d, 0x0a]); // "// Ödeı\r\n"
    writeFileSync(join(root, 'tr.java'), 'changed\n');
    writeFileSync(join(root, 'u.txt'), 'new\n');
    const rec = new CheckpointRecorder(root);
    rec.record('tr.java', cp1254, Buffer.from('changed\n'));
    rec.record('u.txt', Buffer.from('ş\n', 'utf8'), 'new\n');
    const file = join(root, '..', `${root.split(/[\\/]/).pop()}-cp.json`);
    const cp = rec.save(file, 'bytes');
    assert.equal(typeof cp.files['tr.java'].beforeBytes, 'string');
    assert.equal(cp.files['u.txt'].beforeBytes, undefined);
    assert.equal(cp.files['u.txt'].before, 'ş\n');
    assert.deepEqual(modifiedSince(root, readCheckpoint(file)!), []);
    const r = rewindCheckpoint(root, file);
    assert.deepEqual(r.restored.sort(), ['tr.java', 'u.txt']);
    assert.deepEqual(readFileSync(join(root, 'tr.java')), cp1254, 'byte for byte');
    assert.equal(readFileSync(join(root, 'u.txt'), 'utf8'), 'ş\n');
  });

  /** the loose object files of a git store (a pack holds the rest) */
  const loose = (store: string) => readdirSync(join(store, 'objects')).filter((d) => /^[0-9a-f]{2}$/.test(d)).reduce((n, d) => n + readdirSync(join(store, 'objects', d)).length, 0);
  const tree = (root: string, store: string) => {
    const env = { ...process.env, GIT_DIR: store, GIT_WORK_TREE: root };
    execFileSync('git', ['init', '-q'], { env });
    execFileSync('git', ['-c', 'core.autocrlf=false', 'add', '-A', '.'], { cwd: root, env });
    return execFileSync('git', ['write-tree'], { cwd: root, env, encoding: 'utf8' }).trim();
  };

  it('many new files at once go into one pack: the same record as git add makes, no object file per file; a later turn and an install of many more too', async () => {
    const files: Record<string, string> = { '.gitignore': 'ignored/\n', 'ignored/x.txt': 'no' };
    for (let i = 0; i < 450; i++) files[`node_modules/p${i % 9}/f${i}.js`] = `module.exports = ${i};\n`;
    files['bin/run.sh'] = '#!/bin/sh\necho hi\n';
    files['ü ş/ğ.txt'] = 'türkçe\n';
    files['empty.txt'] = '';
    // larger than git's input takes at once: the writer has to wait for it, however fast git reads
    files['big.txt'] = 'a line of a big file\n'.repeat(100_000);
    const root = tmpProject(files, { prefix: 'k-snap-bulk-' });
    if (process.platform !== 'win32') {
      chmodSync(join(root, 'bin/run.sh'), 0o755);
      symlinkSync('empty.txt', join(root, 'link'));
    }
    writeFileSync(join(root, 'bin.dat'), Buffer.from([0, 1, 2, 255, 0]));
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const snap = new FolderSnapshot(root, store);
    const first = await snap.take();
    assert.equal(first, tree(root, `${store}-plain`), 'the same record as plain git add');
    assert.ok(loose(store) < 20, `${loose(store)} object files`);
    assert.ok(readdirSync(join(store, 'objects', 'pack')).some((f) => f.endsWith('.pack')), 'one pack');
    // nothing new: the same record; a change of one file: one object more
    assert.equal(await snap.take(), first);
    writeFileSync(join(root, 'node_modules/p0/f0.js'), 'changed\n');
    const d = await snap.since(first);
    assert.deepEqual(d.files, [{ path: 'node_modules/p0/f0.js', status: 'modified' }]);
    // an install in the middle of a turn (hundreds of new files): packed too, and the diff lists them
    const before = await snap.take();
    const was = loose(store);
    for (let i = 0; i < 300; i++) {
      mkdirSync(join(root, 'vendor', `v${i % 5}`), { recursive: true });
      writeFileSync(join(root, 'vendor', `v${i % 5}`, `g${i}.js`), `// ${i}\n`);
    }
    const d2 = await snap.since(before);
    assert.equal(d2.files.length, 300);
    assert.ok(loose(store) - was < 20, `${loose(store) - was} object files for 300 new files`);
    assert.equal(await snap.take(), tree(root, `${store}-plain2`));
  });

  it('a first record with files larger than git takes at once: the reading waits for git, and every byte is in the record', async () => {
    const big = Buffer.alloc(3 * 1024 * 1024, 'a line of a big file\n');
    const root = tmpProject(Object.fromEntries(Array.from({ length: 220 }, (_, i) => [`src/f${i}.txt`, `file ${i}\n`])), { prefix: 'k-snap-big-' });
    // in the middle of the others: what comes after it must not run into it
    writeFileSync(join(root, 'src', 'f100-big.txt'), big);
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const snap = new FolderSnapshot(root, store);
    const rec = await snap.take();
    assert.equal(loose(store) < 20, true, 'the contents went in as one pack, not a file each');
    assert.ok((await snap.raw(rec, 'src/f100-big.txt'))?.equals(big), 'the big file, byte for byte');
    for (const n of [0, 99, 101, 219]) assert.equal(String(await snap.raw(rec, `src/f${n}.txt`)), `file ${n}\n`);
  });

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

  it('records asked for at once (a look at the changes while the turn ends) are made one after the other: none fails on the store\'s lock', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 300; i++) files[`d/f${i}.txt`] = `${i}\n`;
    const root = tmpProject(files);
    try {
      const snap = new FolderSnapshot(root, join(root, '.kurultay', 'snap.git'));
      const before = await snap.take();
      writeFileSync(join(root, 'd', 'f1.txt'), 'changed\n');
      const all = await Promise.all([...Array(8)].map((_, i) => (i % 2 ? snap.take() : snap.preview(before))));
      for (const [i, r] of all.entries()) if (i % 2 === 0) assert.match(r, /^\+changed$/m);
      assert.equal(new Set(all.filter((_, i) => i % 2)).size, 1, 'the same record each time');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
