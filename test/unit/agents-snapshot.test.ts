import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CheckpointRecorder, modifiedSince, readCheckpoint, rewindCheckpoint } from '../../src/agents/checkpoint.js';
import { FolderSnapshot, SLICE_MS, streamBlobs } from '../../src/agents/snapshot.js';
import { readBatch } from '../../src/util/git-contents.js';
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

  it('a deleted folder with hundreds of files (a build folder): a handful of git processes, not one per file, and Discard puts every one back', async () => {
    const files: Record<string, string> = { 'src/a.txt': 'a\n', 'src/b.txt': 'b\n' };
    for (let i = 0; i < 300; i++) files[`build/d${i % 7}/f${i}.js`] = `var n = ${i};\n`.repeat((i % 40) + 1);
    files['build/empty.js'] = '';
    files['build/no newline at the end.js'] = 'x';
    files['build/ş ğ.js'] = 'ş\n';
    const root = tmpProject(files, { prefix: 'k-snap-gone-' });
    writeFileSync(join(root, 'build', 'logo.png'), Buffer.from([0x89, 0x50, 0, 0x0a, 0, 1]));
    writeFileSync(join(root, 'build', 'tr.txt'), Buffer.from([0xd6, 0x64, 0x65, 0xfd, 0x0a]));
    writeFileSync(join(root, 'build', 'huge.js'), 'y'.repeat(5 * 1024 * 1024));
    const odd = 'build/two\nlines.js';
    if (process.platform !== 'win32') writeFileSync(join(root, odd), 'odd\n');
    const bin = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const snap = new FolderSnapshot(root, bin);
    const before = await snap.take();
    rmSync(join(root, 'build'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.txt'), 'changed\n');
    const trace = `${bin}-trace`;
    process.env.GIT_TRACE = trace;
    let d;
    try {
      d = await snap.since(before, { checkpoint: join(bin, 'cp.json'), diff: join(bin, 'd.diff'), label: 'x' });
    } finally {
      delete process.env.GIT_TRACE;
    }
    const started = readFileSync(trace, 'utf8').split('\n').filter((l) => /trace: built-in: git/.test(l));
    assert.ok(started.length > 0 && started.length < 20, `${started.length} git processes`);
    const gone = Object.keys(files).filter((f) => f.startsWith('build/')).concat('build/logo.png', 'build/tr.txt', 'build/huge.js', ...(process.platform !== 'win32' ? [odd] : []));
    assert.deepEqual(d.files.filter((f) => f.status === 'deleted').map((f) => f.path).sort(), gone.sort());
    assert.deepEqual(d.files.filter((f) => f.status !== 'deleted'), [{ path: 'src/a.txt', status: 'modified' }]);
    const cp = readCheckpoint(join(bin, 'cp.json'))!;
    // a binary file and one that is too large are listed, not kept – and the ones after them are still their own
    assert.deepEqual(gone.filter((f) => !cp.files[f]).sort(), ['build/huge.js', 'build/logo.png']);
    const r = rewindCheckpoint(root, join(bin, 'cp.json'));
    assert.deepEqual([r.skipped, r.failed], [[], []]);
    for (const [f, text] of Object.entries(files)) assert.equal(readFileSync(join(root, f), 'utf8'), text, f);
    assert.deepEqual([...readFileSync(join(root, 'build', 'tr.txt'))], [0xd6, 0x64, 0x65, 0xfd, 0x0a], 'byte for byte');
    if (process.platform !== 'win32') assert.equal(readFileSync(join(root, odd), 'utf8'), 'odd\n');
  });

  it('more content than one text can hold: what fits is kept, the rest is listed, nothing fails', async () => {
    const root = tmpProject({ 'a.txt': 'a'.repeat(400), 'b.txt': 'b'.repeat(400), 'c.txt': 'c'.repeat(400) });
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const snap = new FolderSnapshot(root, store);
    const before = await snap.take();
    for (const f of ['a.txt', 'b.txt', 'c.txt']) rmSync(join(root, f));
    const d = await snap.since(before, { checkpoint: join(store, 'cp.json'), diff: join(store, 'd.diff'), label: 'x' }, 1000);
    assert.deepEqual(d.files.map((f) => [f.path, f.unkept]), [['a.txt', undefined], ['b.txt', undefined], ['c.txt', true]]);
    assert.deepEqual(Object.keys(readCheckpoint(join(store, 'cp.json'))!.files), ['a.txt', 'b.txt']);
  });

  it('a file that is a folder now, and one that cannot be read as a file: listed, the others are compared as always', async () => {
    const root = tmpProject({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const snap = new FolderSnapshot(root, store);
    const before = await snap.take();
    rmSync(join(root, 'a.txt'));
    mkdirSync(join(root, 'a.txt'));
    writeFileSync(join(root, 'a.txt', 'in.txt'), 'in\n');
    writeFileSync(join(root, 'b.txt'), 'b2\n');
    if (process.platform !== 'win32') symlinkSync('a.txt', join(root, 'z'));
    const d = await snap.since(before, { checkpoint: join(store, 'cp.json'), diff: join(store, 'd.diff'), label: 'x' });
    assert.deepEqual(d.files.map((f) => `${f.status} ${f.path}`).sort(), ['added a.txt/in.txt', ...(process.platform !== 'win32' ? ['added z'] : []), 'deleted a.txt', 'modified b.txt']);
    assert.match(d.diff, /^\+b2$/m);
  });

  it('git cat-file --batch is read whatever way its answer is cut: contents, none, one too large, the next one still right', async () => {
    const id = 'a'.repeat(40);
    const whole = Buffer.from(`${id} blob 3\nabc\n${id} missing\n${id} blob 0\n\n${id} blob 9\n123456789\n${id} tree 4\nxxxx\n${id} blob 5\n${id.slice(0, 1)}\n\n\nb\n`);
    for (const step of [1, 2, 7, 50, whole.length]) {
      const out: Array<string | undefined> = [];
      const cut = async function* () { for (let i = 0; i < whole.length; i += step) yield whole.subarray(i, i + step); };
      for await (const b of readBatch(cut(), 8)) out.push(b?.toString());
      assert.deepEqual(out, ['abc', undefined, '', undefined, undefined, 'a\n\n\nb'], `in parts of ${step}`);
    }
  });

  it('git that ends in the middle: what it did not give is not kept, the comparison comes to its end', async () => {
    const root = tmpProject({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const snap = new FolderSnapshot(root, store);
    const before = await snap.take();
    // the content of one file is gone from the store
    const id = execFileSync('git', ['--git-dir', store, 'rev-parse', `${before}:a.txt`], { encoding: 'utf8' }).trim();
    rmSync(join(store, 'objects', id.slice(0, 2), id.slice(2)), { force: true });
    rmSync(join(root, 'a.txt'));
    rmSync(join(root, 'b.txt'));
    const d = await snap.since(before, { checkpoint: join(store, 'cp.json'), diff: join(store, 'd.diff'), label: 'x' });
    assert.equal(d.files.length, 2);
    assert.deepEqual(Object.keys(readCheckpoint(join(store, 'cp.json'))!.files), ['b.txt']);
  });

  it('Stop while the folder is recorded: the caller goes on at once, git is not killed (no lock left behind), and the next record – also by another reader of the store – waits for it and is right', async () => {
    const files: Record<string, string> = {};
    for (let i = 0; i < 1500; i++) files[`d${i % 20}/f${i}.txt`] = `${i}\n`;
    const root = tmpProject(files, { prefix: 'k-snap-stop-' });
    const store = join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const stop = new AbortController();
    const first = new FolderSnapshot(root, store).take(stop.signal);
    setTimeout(() => stop.abort(new Error('Stop')), 5);
    await assert.rejects(first, /^Error: Stop$/);
    assert.equal(existsSync(join(store, 'index')), false, 'it did not wait for the record');
    // (asked for while the stopped one still writes)
    const again = await new FolderSnapshot(root, store).take();
    assert.equal(again, tree(root, `${store}-plain`));
    assert.equal(existsSync(join(store, 'index.lock')), false);
    // stopped before it began: nothing is recorded for it
    await assert.rejects(new FolderSnapshot(root, store).take(stop.signal), /Stop/);
  });

  describe('the files as they are on the disk, whatever the project\'s .gitattributes say', () => {
    const storeOf = (root: string) => join(root, '..', `${root.split(/[\\/]/).pop()}-store`);
    const crlf = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\r\n') + '\r\n';
    const lines = (diff: string) => diff.split('\n').filter((l) => /^[+-](?![+-])/.test(l));

    it('* text=auto and CRLF: a changed line is one line, in the look while it works too, and Discard writes the same bytes back', async () => {
      const root = tmpProject({ '.gitattributes': '* text=auto\n', 'a.ino': crlf }, { prefix: 'k-snap-crlf-' });
      const store = storeOf(root);
      const snap = new FolderSnapshot(root, store);
      const before = await snap.take();
      writeFileSync(join(root, 'a.ino'), crlf.replace('line 5\r\n', 'line 5\r\nnew\r\n'));
      assert.deepEqual(lines(await snap.preview(before)).map((l) => l.trimEnd()), ['+new']);
      const d = await snap.since(before, { checkpoint: join(store, 'cp.json'), diff: join(store, 'd.diff'), label: 'x' });
      assert.deepEqual(lines(d.diff).map((l) => l.trimEnd()), ['+new']);
      assert.deepEqual(rewindCheckpoint(root, join(store, 'cp.json')), { restored: ['a.ino'], skipped: [], failed: [] });
      assert.equal(readFileSync(join(root, 'a.ino'), 'utf8'), crlf);
    });

    it('the look while it works is written as the window reads it, whatever the person set in git: colours, a diff program of their own, no a/ and b/', async () => {
      const root = tmpProject({ 'a.txt': 'one\n', 'b.dat': 'b\0' }, { prefix: 'k-snap-plain-' });
      const store = storeOf(root);
      const snap = new FolderSnapshot(root, store);
      const before = await snap.take();
      writeFileSync(join(root, 'a.txt'), 'two\n');
      writeFileSync(join(root, 'b.dat'), 'c\0');
      const plain = await snap.preview(before);
      assert.deepEqual([...plain.matchAll(/^diff --git (.*)$/gm)].map((m) => m[1]), ['a/a.txt b/a.txt', 'a/b.dat b/b.dat']);
      const was = process.env.GIT_CONFIG_GLOBAL;
      try {
        for (const [k, v] of [['color.ui', 'always'], ['diff.external', 'echo'], ['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true']]) {
          process.env.GIT_CONFIG_GLOBAL = join(store, `${k}.config`);
          execFileSync('git', ['config', '--file', process.env.GIT_CONFIG_GLOBAL, k!, v!]);
          assert.equal(await snap.preview(before), plain, `${k}=${v}`);
        }
      } finally {
        if (was === undefined) delete process.env.GIT_CONFIG_GLOBAL;
        else process.env.GIT_CONFIG_GLOBAL = was;
      }
    });

    it('a file written anew with the other line ends (an agent\'s tool writes LF), where git makes them the same: only the lines whose text changed are shown; Discard has the bytes', async () => {
      const lf = crlf.replaceAll('\r\n', '\n');
      const count = (diff: string) => Object.fromEntries(diff.split(/^(?=--- )/m).filter((x) => x.startsWith('--- ')).map((x) => [/^\+\+\+ b\/(\S+)/m.exec(x)![1], ['+', '-'].map((c) => lines(x).filter((l) => l[0] === c).length).join('/')]));
      const turn = async (files: Record<string, string>, config: string[] = [], had: Record<string, string> = {}, write?: (text: string) => string) => {
        const root = tmpProject(files, { prefix: 'k-snap-ends-' });
        execFileSync('git', ['init', '-q'], { cwd: root });
        // (the text the project's git has of a file)
        for (const [name, text] of Object.entries(had)) execFileSync('git', ['update-index', '--add', '--cacheinfo', `100644,${execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: root, input: text, encoding: 'utf8' }).trim()},${name}`], { cwd: root });
        for (const [k, v] of [['core.autocrlf', 'false'], ...config.map((c) => c.split('='))]) execFileSync('git', ['config', k!, v!], { cwd: root });
        const store = storeOf(root);
        const snap = new FolderSnapshot(root, store);
        const before = await snap.take();
        for (const [name, text] of Object.entries(files)) if (text.includes('line 5')) writeFileSync(join(root, name), (write?.(text) ?? (text.includes('\r') ? lf : crlf)).replace(/line 5\r?\n/, (l) => l + l.replace('line 5', 'new')));
        const look = count(await snap.preview(before));
        const d = await snap.since(before, { checkpoint: join(store, 'cp.json'), diff: join(store, 'd.diff'), label: 'x' });
        rewindCheckpoint(root, join(store, 'cp.json'));
        for (const [name, text] of Object.entries(files)) assert.equal(readFileSync(join(root, name), 'utf8'), text);
        return [look, count(d.diff)];
      };
      const auto = { 'a.ino': '1/0', 'b.ino': '1/0' };
      assert.deepEqual(await turn({ '.gitattributes': '* text=auto\n', 'a.ino': crlf, 'b.ino': lf }), [auto, auto]);
      // … by git's own setting, by an end that is said for them
      assert.deepEqual(await turn({ 'a.ino': crlf }, ['core.autocrlf=true']), [{ 'a.ino': '1/0' }, { 'a.ino': '1/0' }]);
      assert.deepEqual(await turn({ '.gitattributes': '*.bat eol=crlf\n', 'a.bat': crlf }), [{ 'a.bat': '1/0' }, { 'a.bat': '1/0' }]);
      // where git keeps them as they are, every line is another one – as git says
      assert.deepEqual(await turn({ 'a.ino': crlf }), [{ 'a.ino': '41/40' }, { 'a.ino': '41/40' }]);
      const one = { 'a.ino': '1/0', 'b.dat': '41/40' };
      assert.deepEqual(await turn({ '.gitattributes': '*.ino text\n*.dat -text\n', 'a.ino': crlf, 'b.dat': crlf }), [one, one]);
      // … said the old way
      assert.deepEqual(await turn({ '.gitattributes': '*.ino crlf\n*.dat -crlf\n', 'a.ino': crlf, 'b.dat': crlf }), [one, one]);
      assert.deepEqual(await turn({ '.gitattributes': '*.ino crlf=input\n', 'a.ino': crlf }), [{ 'a.ino': '1/0' }, { 'a.ino': '1/0' }]);
      // where git finds out what is a text, it leaves a file alone that it has with CRLF; one that is said to be a text it does not
      const all = { 'a.ino': '41/40' };
      assert.deepEqual(await turn({ '.gitattributes': '* text=auto\n', 'a.ino': crlf }, [], { 'a.ino': crlf }), [all, all]);
      assert.deepEqual(await turn({ 'a.ino': crlf }, ['core.autocrlf=true'], { 'a.ino': crlf }), [all, all]);
      assert.deepEqual(await turn({ '.gitattributes': '* text=auto\n', 'a.ino': crlf, 'b.ino': crlf }, [], { 'a.ino': crlf, 'b.ino': lf }), [{ 'a.ino': '41/40', 'b.ino': '1/0' }, { 'a.ino': '41/40', 'b.ino': '1/0' }]);
      assert.deepEqual(await turn({ '.gitattributes': '*.ino text\n', 'a.ino': crlf }, [], { 'a.ino': crlf }), [{ 'a.ino': '1/0' }, { 'a.ino': '1/0' }]);
      // a file with both, and one that has both now (a tool that puts a block of LF in)
      const both = crlf.replace('line 9\r\n', 'line 9\n');
      const a = { 'a.ino': '1/0' };
      assert.deepEqual(await turn({ '.gitattributes': '* text=auto\n', 'a.ino': both }, [], {}, () => crlf), [a, a]);
      assert.deepEqual(await turn({ '.gitattributes': '* text=auto\n', 'a.ino': crlf }, [], {}, () => both), [a, a]);
      assert.deepEqual(await turn({ '.gitattributes': '* text=auto\n', 'a.ino': both }, [], {}, () => crlf.replace('line 30\r\n', 'line 30\n')), [a, a]);
      assert.deepEqual(await turn({ 'a.ino': crlf }, [], {}, () => both), [{ 'a.ino': '2/1' }, { 'a.ino': '2/1' }]);
      // a name with a space, and one that is not ASCII
      const name = 'a bü.ino';
      assert.deepEqual((await turn({ '.gitattributes': '*.ino text\n', [name]: crlf })).map((x) => Object.values(x)), [['1/0'], ['1/0']]);
    });

    it('git has the file with CRLF, and the turn stages or commits what it wrote with LF: every line is another one, as git says; so in a merge conflict that is resolved', async () => {
      const lf = crlf.replaceAll('\r\n', '\n').replace('line 5', 'new');
      const g = (root: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      const project = (prefix: string) => {
        const root = tmpProject({ 'a.txt': crlf }, { prefix });
        g(root, 'init', '-q', '-b', 'main');
        g(root, 'config', 'core.autocrlf', 'false');
        g(root, 'add', '.');
        g(root, 'commit', '-qm', 'one');
        return root;
      };
      const counts = async (root: string, turn: () => void) => {
        g(root, 'config', 'core.autocrlf', 'true');
        const before = await new FolderSnapshot(root, storeOf(root)).take();
        turn();
        // (another reader of the store: the look at a stopped turn)
        const snap = new FolderSnapshot(root, storeOf(root));
        return [await snap.preview(before), (await snap.since(before)).diff].map((d) => ['+', '-'].map((c) => lines(d).filter((l) => l[0] === c).length).join('/'));
      };
      for (const then of [['add', '.'], ['commit', '-qam', 'two']]) {
        const root = project('k-snap-staged-');
        assert.deepEqual(await counts(root, () => { writeFileSync(join(root, 'a.txt'), lf); g(root, ...then); }), ['40/40', '40/40'], then[0]);
      }
      const root = project('k-snap-conflict-');
      g(root, 'checkout', '-qb', 'other');
      writeFileSync(join(root, 'a.txt'), crlf.replace('line 5', 'theirs'));
      g(root, 'commit', '-qam', 'theirs');
      g(root, 'checkout', '-q', 'main');
      writeFileSync(join(root, 'a.txt'), crlf.replace('line 5', 'ours'));
      g(root, 'commit', '-qam', 'ours');
      assert.throws(() => g(root, 'merge', '-q', 'other'));
      assert.deepEqual(await counts(root, () => writeFileSync(join(root, 'a.txt'), lf)), ['40/44', '40/44']);
    });

    it('the look while the turn works: a name git quotes, git set up to write no a/ and b/, a file that became a link', { skip: process.platform === 'win32' && 'neither such a name nor a link without rights' }, async () => {
      const files = { '.gitattributes': '*.txt text\n', 'a.txt': crlf, 'q"x.txt': crlf, 'z.txt': crlf, 'run.bat': crlf, 'l.md': 'one\ntwo\n' };
      const root = tmpProject(files, { prefix: 'k-snap-names-' });
      execFileSync('git', ['init', '-q'], { cwd: root });
      const snap = new FolderSnapshot(root, storeOf(root));
      const before = await snap.take();
      for (const name of ['a.txt', 'q"x.txt', 'z.txt']) writeFileSync(join(root, name), crlf.replaceAll('\r\n', '\n').replace('line 5', 'new'));
      writeFileSync(join(root, 'run.bat'), crlf.replace('line 5', 'new'));
      rmSync(join(root, 'l.md'));
      symlinkSync('a.txt', join(root, 'l.md'));
      const count = async () => (await snap.preview(before)).split(/^(?=diff --git )/m).map((x) => ['+', '-'].map((c) => lines(x).filter((l) => l[0] === c).length).join('/'));
      const all = ['1/1', '0/2', '1/0', '1/1', '1/1', '1/1'];
      assert.deepEqual(await count(), all);
      execFileSync('git', ['--git-dir', storeOf(root), 'config', 'diff.noprefix', 'true']);
      assert.deepEqual(await count(), all);
    });

    it('only the line ends of a file changed: it is one of the changed files, no line of it is', async () => {
      const root = tmpProject({ '.gitattributes': '* text=auto\n', 'a.ino': crlf }, { prefix: 'k-snap-ends-only-' });
      execFileSync('git', ['init', '-q'], { cwd: root });
      const snap = new FolderSnapshot(root, storeOf(root));
      const before = await snap.take();
      writeFileSync(join(root, 'a.ino'), crlf.replaceAll('\r\n', '\n'));
      assert.deepEqual(lines(await snap.preview(before)), []);
      const d = await snap.since(before);
      assert.deepEqual([d.files, lines(d.diff)], [[{ path: 'a.ino', status: 'modified' }], []]);
    });

    it('a file git shows no lines of (-diff): the look while the turn works has them', async () => {
      const root = tmpProject({ '.gitattributes': '*.lock -diff\n', 'a.lock': 'one\n' }, { prefix: 'k-snap-nodiff-' });
      const snap = new FolderSnapshot(root, storeOf(root));
      const before = await snap.take();
      writeFileSync(join(root, 'a.lock'), 'one\ntwo\n');
      assert.deepEqual(lines(await snap.preview(before)), ['+two']);
    });

    it('a filter (Git LFS), $Id$ and another encoding of the work tree: the file itself is kept, not what git would store of it', async () => {
      const utf16 = Buffer.from('\ufeffone\r\n', 'utf16le');
      const root = tmpProject({ '.gitattributes': '*.dat filter=short\n*.id ident\n*.u16 text working-tree-encoding=UTF-16\n', 'a.dat': 'the whole text\n', 'b.id': '$Id: abc $\n' }, { prefix: 'k-snap-filter-' });
      writeFileSync(join(root, 'c.u16'), utf16);
      const store = storeOf(root);
      const snap = new FolderSnapshot(root, store);
      await snap.take();
      // (as Git LFS is set up: a filter of the user's own settings)
      execFileSync('git', ['--git-dir', store, 'config', 'filter.short.clean', 'echo pointer']);
      writeFileSync(join(root, 'a.dat'), 'the whole text, changed\n');
      const rec = await snap.take();
      assert.equal(String(await snap.raw(rec, 'a.dat')), 'the whole text, changed\n');
      assert.equal(String(await snap.raw(rec, 'b.id')), '$Id: abc $\n');
      assert.ok((await snap.raw(rec, 'c.u16'))!.equals(utf16));
    });

    it('a store of an earlier Kurultay, which had kept LF: its files are read anew with the next record, not between a record and its comparison', async () => {
      const root = tmpProject({ '.gitattributes': '* text=auto\n', 'a.ino': crlf, 'b.ino': crlf }, { prefix: 'k-snap-old-' });
      const store = storeOf(root);
      // (older than the store: git takes what it knows of them for true)
      const past = new Date(Date.now() - 60_000);
      for (const f of ['.gitattributes', 'a.ino', 'b.ino']) utimesSync(join(root, f), past, past);
      const old = tree(root, store);
      assert.equal(execFileSync('git', ['--git-dir', store, 'cat-file', 'blob', `${old}:a.ino`], { encoding: 'utf8' }).includes('\r'), false, 'as it was kept');
      // (Git LFS had put the files aside there)
      mkdirSync(join(store, 'lfs', 'objects'), { recursive: true });
      // the app was updated while a turn had begun: only what the turn changed
      const snap = new FolderSnapshot(root, store);
      assert.equal(snap.reads, 'all', 'said before the next record');
      writeFileSync(join(root, 'a.ino'), `${crlf}new\r\n`);
      assert.deepEqual((await snap.since(old)).files, [{ path: 'a.ino', status: 'modified' }]);
      const before = await snap.take();
      assert.equal(String(await snap.raw(before, 'b.ino')), crlf, 'a file nobody touched since');
      assert.deepEqual([snap.reads, new FolderSnapshot(root, join(store, 'none')).reads], ['changes', 'all']);
      for (let i = 0; i < 100 && existsSync(join(store, 'lfs')); i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(existsSync(join(store, 'lfs')), false);
      writeFileSync(join(root, 'b.ino'), `${crlf}new\r\n`);
      const d = await snap.since(before);
      assert.deepEqual(d.files, [{ path: 'b.ino', status: 'modified' }]);
      assert.deepEqual(lines(d.diff).map((l) => l.trimEnd()), ['+new']);
      // once: the next record goes by what git knows of the files
      execFileSync('git', ['--git-dir', store, '--work-tree', root, 'update-index', '--assume-unchanged', 'b.ino'], { cwd: root });
      writeFileSync(join(root, 'b.ino'), 'other\r\n');
      assert.equal(String(await snap.raw(await snap.take(), 'b.ino')), `${crlf}new\r\n`);
    });
  });

  describe('what the project ignores is not recorded, wherever its rule is', () => {
    const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'ignore' });
    const paths = (d: { files: Array<{ path: string }> }) => d.files.map((f) => f.path).sort();
    const storeOf = (root: string) => join(root, '..', `${root.split(/[\\/]/).pop()}-store`);

    it('ignored after the folder was recorded for the first time: a deleted build folder is not read file by file', async () => {
      const root = tmpProject({ 'src/a.txt': 'one\n', 'build/x.txt': 'x\n', 'build/sub/y ü.txt': 'y\n' }, { prefix: 'k-snap-late-' });
      const snap = new FolderSnapshot(root, storeOf(root));
      await snap.take();
      // …the turn in which it is ignored: what was recorded stays comparable, nothing of it looks deleted
      const first = await snap.take();
      writeFileSync(join(root, '.gitignore'), 'build/\n');
      assert.deepEqual(paths(await snap.since(first)), ['.gitignore']);
      const before = await snap.take();
      rmSync(join(root, 'build'), { recursive: true });
      writeFileSync(join(root, 'src/a.txt'), 'two\n');
      assert.deepEqual(paths(await snap.since(before)), ['src/a.txt']);
      // and not taken up again when it is built anew
      mkdirSync(join(root, 'build'));
      writeFileSync(join(root, 'build/x.txt'), 'again\n');
      assert.deepEqual(paths(await snap.since(before)), ['src/a.txt']);
    });

    it('a folder inside a repository: the rules above it hold there', async () => {
      const repo = tmpProject({ '.gitignore': 'build/\n*.log\n/app/out*/\n!keep.log\n', 'app/src/a.txt': 'one\n', 'app/build/x.txt': 'x\n', 'app/out [1] b/z.txt': 'z\n' }, { prefix: 'k-snap-up-' });
      git(repo, 'init', '-q');
      const root = join(repo, 'app');
      const snap = new FolderSnapshot(root, storeOf(repo));
      const before = await snap.take();
      rmSync(join(root, 'build'), { recursive: true });
      rmSync(join(root, 'out [1] b'), { recursive: true });
      writeFileSync(join(root, 'src/run.log'), 'new\n');
      writeFileSync(join(root, 'src/keep.log'), 'new\n');
      writeFileSync(join(root, 'src/a.txt'), 'two\n');
      assert.deepEqual(paths(await snap.since(before)), ['src/a.txt', 'src/keep.log']);
    });

    it('a folder the repository around it ignores as a whole is recorded all the same; the repository\'s own exclude file holds', async () => {
      const repo = tmpProject({ '.gitignore': 'app/\n', 'app/a.txt': 'one\n' }, { prefix: 'k-snap-all-' });
      git(repo, 'init', '-q');
      const inner = new FolderSnapshot(join(repo, 'app'), storeOf(join(repo, 'app')));
      const before = await inner.take();
      writeFileSync(join(repo, 'app/a.txt'), 'two\n');
      assert.deepEqual(paths(await inner.since(before)), ['a.txt']);

      writeFileSync(join(repo, '.gitignore'), '');
      writeFileSync(join(repo, '.git', 'info', 'exclude'), 'tmp/\n');
      const snap = new FolderSnapshot(repo, storeOf(repo));
      const was = await snap.take();
      mkdirSync(join(repo, 'tmp'));
      writeFileSync(join(repo, 'tmp/t.txt'), 't\n');
      writeFileSync(join(repo, 'b.txt'), 'b\n');
      assert.deepEqual(paths(await snap.since(was)), ['b.txt']);
    });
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
    assert.deepEqual(d.files, [{ path: 'img.bin', status: 'added', unkept: true }]);
    assert.deepEqual(Object.keys(readCheckpoint(join(store, 'w', 'cp.json'))!.files), []);
  });
});
