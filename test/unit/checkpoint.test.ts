import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CheckpointRecorder, modifiedSince, readCheckpoint, rewindCheckpoint } from '../../src/agents/checkpoint.js';
import { tmpProject } from '../helpers.js';

/** Undoing an agent's turn: what each file was before it, and whether someone edited it since. */
describe('checkpoints of a turn', () => {
  it('records the changes, says which files were edited since, and puts the rest back', () => {
    const root = tmpProject({ 'a.txt': 'A1', 'b.txt': 'B1', 'gone.txt': 'G' });
    const state = tmpProject({});
    // the agent's turn: a.txt and b.txt changed, new/n.txt made in a new folder, gone.txt deleted
    writeFileSync(join(root, 'a.txt'), 'A2');
    writeFileSync(join(root, 'b.txt'), 'B2');
    mkdirSync(join(root, 'new'));
    writeFileSync(join(root, 'new', 'n.txt'), 'N');
    unlinkSync(join(root, 'gone.txt'));
    const rec = new CheckpointRecorder(root);
    rec.record('a.txt', 'A1', 'A2');
    rec.record('b.txt', 'B1', 'B2');
    rec.record('new/n.txt', null, 'N');
    rec.record('gone.txt', 'G', null);
    rec.dirs = ['new'];
    assert.equal(rec.size, 4);
    const file = join(state, 'turn', 'checkpoint.json');
    const cp = rec.save(file, 'turn 1');
    assert.equal(readCheckpoint(file)?.label, 'turn 1');
    assert.deepEqual(modifiedSince(root, cp), [], 'the folder is as the turn left it');
    // the user edits b.txt afterwards: it is kept unless forced
    writeFileSync(join(root, 'b.txt'), 'B3');
    assert.deepEqual(modifiedSince(root, cp), ['b.txt']);
    const r = rewindCheckpoint(root, file);
    assert.deepEqual(r, { restored: ['a.txt', 'new/n.txt', 'gone.txt'], skipped: ['b.txt'], failed: [] });
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'A1');
    assert.equal(readFileSync(join(root, 'gone.txt'), 'utf8'), 'G');
    assert.equal(existsSync(join(root, 'new')), false, 'the folder made for the new file goes with it');
    assert.equal(readFileSync(join(root, 'b.txt'), 'utf8'), 'B3');
    assert.equal(readCheckpoint(file)?.rewoundAt, undefined, 'not done while a file was kept');
    // forced: everything is back, and the checkpoint says it was undone
    const f = rewindCheckpoint(root, file, { force: true });
    assert.deepEqual(f.skipped, []);
    assert.equal(readFileSync(join(root, 'b.txt'), 'utf8'), 'B1');
    assert.ok(readCheckpoint(file)?.rewoundAt);
    assert.throws(() => rewindCheckpoint(root, file), /already undone/);
  });

  it('a file that cannot be written now does not stop the others; the next try finishes – what was already put back is not the person\'s edit', () => {
    const root = tmpProject({ 'a.txt': 'A1', 'sub/x.txt': 'X1' });
    const state = tmpProject({});
    writeFileSync(join(root, 'a.txt'), 'A2');
    writeFileSync(join(root, 'sub', 'x.txt'), 'X2');
    const rec = new CheckpointRecorder(root);
    rec.record('sub/x.txt', 'X1', 'X2');
    rec.record('a.txt', 'A1', 'A2');
    const file = join(state, 'turn', 'checkpoint.json');
    rec.save(file, 'turn');
    // sub/ cannot hold x.txt now (a file stands where the folder was: as a file held open on Windows, it cannot be written)
    rmSync(join(root, 'sub'), { recursive: true });
    writeFileSync(join(root, 'sub'), 'in the way');
    const r = rewindCheckpoint(root, file, { force: true });
    assert.deepEqual(r.restored, ['a.txt'], 'the other file is back');
    assert.deepEqual(r.failed.map((f) => f.path), ['sub/x.txt']);
    assert.match(r.failed[0].why, /^E[A-Z]+: /);
    assert.equal(readCheckpoint(file)?.rewoundAt, undefined, 'not done: it can be tried again');
    // what is already back is not taken for the person's edit
    assert.deepEqual(modifiedSince(root, readCheckpoint(file)!).includes('a.txt'), false);
    // the program let go of it: the file is as the turn left it again
    rmSync(join(root, 'sub'));
    mkdirSync(join(root, 'sub'));
    writeFileSync(join(root, 'sub', 'x.txt'), 'X2');
    const again = rewindCheckpoint(root, file);
    assert.deepEqual([again.restored.sort(), again.failed], [['a.txt', 'sub/x.txt'], []]);
    assert.equal(readFileSync(join(root, 'sub', 'x.txt'), 'utf8'), 'X1');
    assert.ok(readCheckpoint(file)?.rewoundAt);
  });

  it('a missing or damaged checkpoint is not read', () => {
    const dir = tmpProject({ 'bad.json': '{oops', 'old.json': JSON.stringify({ version: 0, files: {} }) });
    assert.equal(readCheckpoint(join(dir, 'none.json')), undefined);
    assert.equal(readCheckpoint(join(dir, 'bad.json')), undefined);
    assert.equal(readCheckpoint(join(dir, 'old.json')), undefined);
    assert.throws(() => rewindCheckpoint(dir, join(dir, 'bad.json')), /could not read the checkpoint/);
  });
});

