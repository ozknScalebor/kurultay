import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { checkpointFromJournal, CheckpointRecorder, modifiedSince, readCheckpoint, rewindCheckpoint } from '../../src/agent/checkpoint.js';
import { runShell } from '../../src/agent/tools.js';
import { Materializer, Overlay, readProjectFile } from '../../src/agent/workspace.js';
import { tmpProject } from '../helpers.js';

/**
 * A task that works directly in the project folder (tools.isolation: "direct"): files change on
 * disk as the task writes them, commands run in the folder itself, what a command changes is
 * part of the task's changes, and the folder can be put back as it was before the task.
 */

const read = (root: string, p: string) => (existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : undefined);
const git = (root: string, ...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** a project in a git repository with one commit */
function repo(files: Record<string, string>, prefix = 'k-direct-'): string {
  const root = tmpProject({ '.gitignore': 'build/\n.kurultay/\n', ...files }, { prefix });
  git(root, 'init', '-q');
  git(root, 'config', 'core.autocrlf', 'false');
  git(root, 'add', '-A');
  git(root, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
  return root;
}
const node = (js: string) => `node -e "${js.replace(/"/g, '\\"')}"`;
async function begun(root: string, opts: { journal?: string; resumed?: boolean } = {}) {
  const m = new Materializer(root, join(root, '.kurultay'));
  const o = new Overlay('integration', root);
  await m.begin(o, opts);
  return { m, o };
}
const sh = (m: Materializer, o: Overlay, cmd: string) => m.execute(o, (cwd) => runShell(cmd, cwd, 30_000));

describe('direct work: the files of a task are the files of the folder', () => {
  it('a write, a delete and an undone edit are on disk at once; the task still knows what was there before', async () => {
    const root = repo({ 'a.txt': 'one\n', 'b.txt': 'two\n', 'keep/x.txt': 'x\n' });
    const { m, o } = await begun(root);
    assert.equal(m.working, true);
    o.write('a.txt', 'ONE\n');
    assert.equal(read(root, 'a.txt'), 'ONE\n');
    o.delete('b.txt');
    assert.equal(read(root, 'b.txt'), undefined);
    o.write('new/deep/c.txt', 'three\n');
    assert.equal(read(root, 'new/deep/c.txt'), 'three\n');
    // the task's view of "the project" is the folder as it was before the task
    assert.equal(readProjectFile(root, 'a.txt'), 'one\n');
    assert.equal(readProjectFile(root, 'b.txt'), 'two\n');
    assert.equal(readProjectFile(root, 'new/deep/c.txt'), undefined);
    assert.deepEqual(o.changedFiles(), ['a.txt', 'b.txt', 'new/deep/c.txt']);
    assert.match(o.diff(), /-one\n\+ONE/);
    assert.deepEqual(o.list('').map((e) => e.name).filter((n) => n !== '.git'), ['keep', 'new', '.gitignore', 'a.txt'], 'the deleted file is not listed, the new folder is');
    // an edit that is taken back (a tool that undoes what it wrote)
    const before = o.own('a.txt');
    o.write('a.txt', 'broken\n');
    assert.equal(read(root, 'a.txt'), 'broken\n');
    o.reset('a.txt', before);
    assert.equal(read(root, 'a.txt'), 'ONE\n');
    o.reset('a.txt', undefined);
    assert.equal(read(root, 'a.txt'), 'one\n', 'back to what the project had');
    o.write('a.txt', 'ONE\n');
    assert.deepEqual(m.left(), [
      { path: 'a.txt', before: 'one\n', after: 'ONE\n' },
      { path: 'b.txt', before: 'two\n', after: null },
      { path: 'new/deep/c.txt', before: null, after: 'three\n' },
    ]);
    assert.deepEqual(m.madeDirs().sort(), ['new', 'new/deep']);
    m.end();
    assert.equal(m.working, false);
    // the task is over: the folder is the project, for everyone
    assert.equal(readProjectFile(root, 'a.txt'), 'ONE\n');
    assert.equal(readProjectFile(root, 'b.txt'), undefined);
  });

  it('put back: every file as before the task, new files and the folders made for them gone – a folder that was there stays', async () => {
    const root = repo({ 'a.txt': 'one\n', 'b.txt': 'two\n', 'keep/x.txt': 'x\n' });
    mkdirSync(join(root, 'empty-before'));
    const { m, o } = await begun(root);
    o.write('a.txt', 'ONE\n');
    o.delete('b.txt');
    o.write('new/deep/c.txt', 'three\n');
    o.write('keep/y.txt', 'y\n');
    o.write('empty-before/z.txt', 'z\n');
    m.revert();
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), read(root, 'new/deep/c.txt'), read(root, 'keep/y.txt'), read(root, 'keep/x.txt')], ['one\n', 'two\n', undefined, undefined, 'x\n']);
    assert.ok(!existsSync(join(root, 'new')), 'the folders made for the new file are gone');
    assert.ok(existsSync(join(root, 'keep')) && existsSync(join(root, 'empty-before')), 'folders that were there stay, also an empty one');
    assert.deepEqual(m.left(), []);
    m.end();
    assert.equal(git(root, 'status', '--porcelain'), '', 'git sees no change');
  });

  it('a second view of the task (a fix round): its files are on disk while it works; dropped, the folder shows the first view again; taken, it is the result', async () => {
    const root = repo({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    const { m, o } = await begun(root);
    const first = o.fork('T1-1');
    first.write('a.txt', 'first\n');
    const fix = first.fork('T1-1-fix1');
    fix.write('a.txt', 'fixed\n');
    fix.write('b.txt', 'also\n');
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt')], ['fixed\n', 'also\n']);
    // a command of the first view: the folder shows that view, not the dropped fix
    const out = await sh(m, first, node("const fs=require('fs');console.log(fs.readFileSync('a.txt','utf8').trim()+'|'+fs.readFileSync('b.txt','utf8').trim())"));
    assert.match(out.output, /first\|two/);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt')], ['first\n', 'two\n']);
    // the fix is taken after all
    first.absorb(fix);
    o.absorb(first);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt')], ['fixed\n', 'also\n']);
    // an agent that failed and is not taken: what it wrote does not stay
    const bad = o.fork('T1-2');
    bad.write('a.txt', 'garbage\n');
    bad.write('junk.txt', 'junk\n');
    const rep = await m.merge(o);
    assert.deepEqual([read(root, 'a.txt'), read(root, 'junk.txt')], ['fixed\n', undefined]);
    assert.deepEqual([rep.written, rep.deleted, rep.conflicts], [['a.txt', 'b.txt'], [], []]);
    m.end();
  });
});

describe('direct work: commands run in the folder itself', () => {
  it('git works as in any terminal – also with a path – and shows the task\'s changes beside the uncommitted ones of the user', async () => {
    const root = repo({ 'src/a.txt': 'one\n', 'src/b.txt': 'two\n' });
    writeFileSync(join(root, 'src/b.txt'), 'two, changed by the user\n');
    const { m, o } = await begun(root);
    o.write('src/a.txt', 'ONE\n');
    const cwd = await m.execute(o, async (dir) => dir);
    assert.equal(cwd, root, 'no copy: the folder itself');
    assert.ok(!existsSync(join(root, '.kurultay', 'sandboxes')));
    const status = await sh(m, o, 'git status --porcelain');
    assert.match(status.output, / M src\/a\.txt\n M src\/b\.txt/);
    // the command that printed nothing from a copy of the project
    const one = await sh(m, o, 'git diff -- src/a.txt');
    assert.match(one.output, /^diff --git a\/src\/a\.txt b\/src\/a\.txt[\s\S]*-one\n\+ONE/);
    assert.ok(!one.output.includes('src/b.txt'));
    const dir = await sh(m, o, 'git --no-pager diff --stat -- src');
    assert.match(dir.output, /src\/a\.txt \| 2 \+-\n src\/b\.txt \| 2 \+-\n 2 files changed/);
    const quiet = await sh(m, o, 'git diff --exit-code -- src/a.txt');
    assert.equal(quiet.code, 1, 'git says the file differs');
    // a file a command writes is where the next tool looks for it
    await sh(m, o, 'git diff > full.diff');
    assert.match(o.read('full.diff') ?? '', /\+ONE/);
    assert.match(read(root, 'full.diff') ?? '', /\+two, changed by the user/);
    m.end();
  });

  it('what a command changes becomes part of the task: a formatter over a file the task wrote, a changed, a new and a deleted file – and all of it is put back', async () => {
    const root = repo({ 'a.txt': 'one\n', 'b.txt': 'two\n', 'c.txt': 'three\n', 'dirty.txt': 'committed\n' });
    writeFileSync(join(root, 'dirty.txt'), 'the user is working on this\n');
    writeFileSync(join(root, 'untracked.txt'), 'a note of the user\n');
    const { m, o } = await begun(root);
    o.write('a.txt', 'ONE\n');
    // a "formatter" rewrites the file the task wrote: the task's view follows, and the next command does not undo it
    await sh(m, o, node("const fs=require('fs');fs.writeFileSync('a.txt',fs.readFileSync('a.txt','utf8').toLowerCase()+'formatted\\n')"));
    assert.equal(o.read('a.txt'), 'one\nformatted\n');
    await sh(m, o, 'git status --porcelain');
    assert.equal(read(root, 'a.txt'), 'one\nformatted\n', 'still as the formatter left it');
    // a command changes a file the task never touched, makes one, deletes one, and changes the user's own work
    await sh(m, o, node("const fs=require('fs');fs.writeFileSync('b.txt','TWO\\n');fs.mkdirSync('gen');fs.writeFileSync('gen/made.txt','made\\n');fs.unlinkSync('c.txt');fs.appendFileSync('dirty.txt','and a command added this\\n');fs.appendFileSync('untracked.txt','more\\n')"));
    assert.deepEqual(o.changedFiles(), ['a.txt', 'b.txt', 'c.txt', 'dirty.txt', 'gen/made.txt', 'untracked.txt']);
    assert.deepEqual([o.read('b.txt'), o.read('c.txt'), o.read('gen/made.txt')], ['TWO\n', undefined, 'made\n']);
    assert.match(o.diff(), /-two\n\+TWO/);
    assert.deepEqual(m.unrestorable(), []);
    const left = m.left();
    // the user's uncommitted work is what "before" means for that file – not the last commit
    assert.deepEqual(left.find((f) => f.path === 'dirty.txt'), { path: 'dirty.txt', before: 'the user is working on this\n', after: 'the user is working on this\nand a command added this\n' });
    assert.deepEqual(left.find((f) => f.path === 'untracked.txt')?.before, 'a note of the user\n');
    assert.deepEqual(left.find((f) => f.path === 'b.txt')?.before, 'two\n');
    assert.deepEqual(left.find((f) => f.path === 'c.txt'), { path: 'c.txt', before: 'three\n', after: null });
    assert.deepEqual(left.find((f) => f.path === 'gen/made.txt')?.before, null);
    m.revert();
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), read(root, 'c.txt'), read(root, 'dirty.txt'), read(root, 'untracked.txt'), read(root, 'gen/made.txt')], ['one\n', 'two\n', 'three\n', 'the user is working on this\n', 'a note of the user\n', undefined]);
    m.end();
    assert.equal(git(root, 'status', '--porcelain'), ' M dirty.txt\n?? untracked.txt\n', 'as before the task');
  });

  it('build output (ignored files) is not the task\'s change; a new binary file is not read, but removed when the task is put back', async () => {
    const root = repo({ 'a.txt': 'one\n' });
    const { m, o } = await begun(root);
    await sh(m, o, node("const fs=require('fs');fs.mkdirSync('build');fs.writeFileSync('build/out.o','object code');fs.writeFileSync('picture.bin',Buffer.from([1,2,0,3,0,4]))"));
    assert.deepEqual(o.changedFiles(), []);
    assert.deepEqual(m.left().map((f) => [f.path, f.before]), [['picture.bin', null]]);
    m.revert();
    assert.ok(!existsSync(join(root, 'picture.bin')));
    assert.equal(read(root, 'build/out.o'), 'object code', 'the build folder is left alone');
    m.end();
  });

  it('a folder that is no git repository: the task\'s own writes are put back; commands run all the same', async () => {
    const root = tmpProject({ 'a.txt': 'one\n' }, { prefix: 'k-direct-nogit-' });
    const { m, o } = await begun(root);
    o.write('a.txt', 'ONE\n');
    o.write('b.txt', 'new\n');
    const r = await sh(m, o, node("console.log(require('fs').readFileSync('a.txt','utf8').trim())"));
    assert.match(r.output, /ONE/);
    await sh(m, o, node("require('fs').appendFileSync('a.txt','by a command\\n')"));
    assert.equal(o.read('a.txt'), 'ONE\nby a command\n', 'a file of the task that a command changed is followed here too');
    m.revert();
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt')], ['one\n', undefined]);
    m.end();
  });

  it('the build without the changes: while it runs the folder is the untouched project, afterwards the task\'s files are back', async () => {
    const root = repo({ 'a.txt': 'one\n' });
    const { m, o } = await begun(root);
    const worker = o.fork('T1-1');
    worker.write('a.txt', 'ONE\n');
    worker.write('new.txt', 'new\n');
    await sh(m, worker, 'git status --porcelain');
    const seen = await m.execute(new Overlay('baseline', root), async (cwd) => [read(cwd, 'a.txt'), read(cwd, 'new.txt')]);
    assert.deepEqual(seen, ['one\n', undefined], 'the project as it was');
    assert.deepEqual([read(root, 'a.txt'), read(root, 'new.txt')], ['ONE\n', 'new\n'], 'and the work again');
    assert.deepEqual(worker.changedFiles(), ['a.txt', 'new.txt'], 'the flip is not taken for a change');
    m.end();
  });

  it('the person edits a file of the task in the editor meanwhile: the agent\'s view takes the edit, nothing writes over it', async () => {
    const root = repo({ 'a.txt': 'line 1\nline 2\n', 'b.txt': 'two\n' });
    const { m, o } = await begun(root);
    o.write('a.txt', 'line 1\nline 2 by the agent\n');
    assert.deepEqual(m.refresh(o), [], 'nothing changed behind the agent');
    writeFileSync(join(root, 'a.txt'), 'line 1 by the person\nline 2 by the agent\n');
    assert.deepEqual(m.refresh(o), ['a.txt']);
    assert.equal(o.read('a.txt'), 'line 1 by the person\nline 2 by the agent\n');
    // a command afterwards leaves the edit in place
    await sh(m, o, 'git status --porcelain');
    assert.equal(read(root, 'a.txt'), 'line 1 by the person\nline 2 by the agent\n');
    // an edit made while a command ran
    await sh(m, o, node("require('fs').writeFileSync('a.txt','rewritten while the command ran\\n')"));
    assert.equal(o.read('a.txt'), 'rewritten while the command ran\n');
    // "before the task" stays what it was
    assert.deepEqual(m.left(), [{ path: 'a.txt', before: 'line 1\nline 2\n', after: 'rewritten while the command ran\n' }]);
    m.end();
  });

  it('without a task at work a command sees an overlay only while it runs, as before (a check outside a run)', async () => {
    const root = repo({ 'a.txt': 'one\n' });
    const m = new Materializer(root, join(root, '.kurultay'));
    const o = new Overlay('w', root);
    o.write('a.txt', 'ONE\n');
    assert.equal(read(root, 'a.txt'), 'one\n', 'not written: no task began');
    assert.equal(await m.execute(o, async (cwd) => read(cwd, 'a.txt')), 'ONE\n');
    assert.equal(read(root, 'a.txt'), 'one\n');
    assert.deepEqual(m.refresh(o), []);
    assert.deepEqual(m.left(), []);
  });
});

describe('direct work: one task at a time in a folder, and a task that was cut off', () => {
  it('a second task in the same folder waits for the first; one that is stopped while it waits gives up its place', async () => {
    const root = repo({ 'a.txt': 'one\n' });
    const first = await begun(root);
    first.o.write('a.txt', 'first\n');
    const m2 = new Materializer(root, join(root, '.kurultay'));
    const o2 = new Overlay('integration', root);
    let waited = false;
    let started = false;
    const second = m2.begin(o2, { onWait: () => (waited = true) }).then(() => (started = true));
    // a third one is stopped while it waits
    const ctl = new AbortController();
    const m3 = new Materializer(root, join(root, '.kurultay'));
    const third = m3.begin(new Overlay('integration', root), { signal: ctl.signal });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual([waited, started], [true, false]);
    ctl.abort(new Error('stopped by you'));
    await assert.rejects(third, /stopped by you/);
    first.m.end();
    await second;
    assert.equal(started, true);
    // the second task's "before" is the folder as the first one left it
    o2.write('a.txt', 'second\n');
    assert.deepEqual(m2.left(), [{ path: 'a.txt', before: 'first\n', after: 'second\n' }]);
    m2.end();
    // the place of the one that gave up is free: the next begins at once
    const again = await begun(root);
    again.m.end();
  });

  it('a task that was cut off: its journal says what the files were – enough to put them back, and to go on with it', async () => {
    const root = repo({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    const journal = join(root, '.kurultay', 'sessions', 's1', 'live.json');
    const { m, o } = await begun(root, { journal });
    o.write('a.txt', 'ONE\n');
    o.write('made/c.txt', 'three\n');
    await sh(m, o, node("require('fs').writeFileSync('b.txt','TWO by a command\\n')"));
    // the process dies here: nothing is told to end
    const j = JSON.parse(readFileSync(journal, 'utf8')) as { originals: Record<string, string | null>; dirs: string[] };
    assert.deepEqual(j.originals, { 'a.txt': 'one\n', 'made/c.txt': null, 'b.txt': 'two\n' });
    assert.deepEqual(j.dirs, ['made']);
    const cp = join(root, '.kurultay', 'sessions', 's1', 'checkpoint.json');
    const left = checkpointFromJournal(root, journal, cp, 's1: a task');
    assert.deepEqual(left.map((f) => [f.path, f.before, f.after]), [['a.txt', 'one\n', 'ONE\n'], ['made/c.txt', null, 'three\n'], ['b.txt', 'two\n', 'TWO by a command\n']]);
    assert.deepEqual(rewindCheckpoint(root, cp), { restored: ['a.txt', 'made/c.txt', 'b.txt'], skipped: [] });
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), existsSync(join(root, 'made'))], ['one\n', 'two\n', false]);
    assert.deepEqual(checkpointFromJournal(root, join(root, 'nope.json'), cp, 'x'), []);
    m.end();

    // gone on with instead (resume): the folder shows where the task was saved, and "before" is still before the task
    const root2 = repo({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    const journal2 = join(root2, '.kurultay', 'sessions', 's1', 'live.json');
    const run1 = await begun(root2, { journal: journal2 });
    const saved = new Overlay('integration', root2);
    run1.o.write('a.txt', 'saved\n');
    const data = run1.o.toJSON();
    // work that was not saved yet when it was cut off
    const flying = run1.o.fork('T2-1');
    flying.write('b.txt', 'half an edit\n');
    run1.m.end();
    void saved;
    const run2m = new Materializer(root2, join(root2, '.kurultay'));
    const resumed = Overlay.fromJSON(root2, data);
    await run2m.begin(resumed, { journal: journal2, resumed: true });
    assert.deepEqual([read(root2, 'a.txt'), read(root2, 'b.txt')], ['saved\n', 'two\n'], 'the half edit of the work that was cut off is gone, the saved work is there');
    assert.deepEqual(run2m.left(), [{ path: 'a.txt', before: 'one\n', after: 'saved\n' }]);
    run2m.end(true);
    assert.ok(!existsSync(journal2), 'a task that ended needs no journal');
    // a new task never reads the journal of another one
    writeFileSync(journal2, JSON.stringify({ originals: { 'a.txt': 'something old\n' }, created: [], dirs: [] }));
    const fresh = await begun(root2, { journal: journal2 });
    assert.deepEqual(fresh.m.left(), []);
    assert.equal(read(root2, 'a.txt'), 'saved\n');
    fresh.m.end();
  });

  it('the checkpoint of a task: Discard puts the files back, leaves a file the person changed since (unless told otherwise), and works once', async () => {
    const root = repo({ 'a.txt': 'one\n', 'b.txt': 'two\n' });
    const { m, o } = await begun(root);
    o.write('a.txt', 'ONE\n');
    o.write('b.txt', 'TWO\n');
    o.write('dir/new.txt', 'new\n');
    const rec = new CheckpointRecorder(root);
    await m.merge(o, undefined, rec);
    rec.dirs = m.madeDirs();
    m.end();
    const file = join(root, '.kurultay', 'cp.json');
    rec.save(file, 'a task');
    assert.deepEqual(Object.keys(readCheckpoint(file)!.files), ['a.txt', 'b.txt', 'dir/new.txt']);
    assert.deepEqual(modifiedSince(root, readCheckpoint(file)!), []);
    writeFileSync(join(root, 'b.txt'), 'TWO, and the person went on\n');
    assert.deepEqual(modifiedSince(root, readCheckpoint(file)!), ['b.txt']);
    assert.deepEqual(rewindCheckpoint(root, file), { restored: ['a.txt', 'dir/new.txt'], skipped: ['b.txt'] });
    assert.deepEqual([read(root, 'a.txt'), read(root, 'b.txt'), existsSync(join(root, 'dir'))], ['one\n', 'TWO, and the person went on\n', false]);
    // told to put that one back too
    assert.deepEqual(rewindCheckpoint(root, file, { force: true }).restored.sort(), ['a.txt', 'b.txt', 'dir/new.txt']);
    assert.equal(read(root, 'b.txt'), 'two\n');
    assert.throws(() => rewindCheckpoint(root, file), /already undone/);
    assert.deepEqual(readdirSync(root).filter((n) => !n.startsWith('.')).sort(), ['a.txt', 'b.txt']);
    rmSync(root, { recursive: true, force: true });
  });
});
