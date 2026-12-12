import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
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
    assert.deepEqual(r, { restored: ['a.txt', 'new/n.txt', 'gone.txt'], skipped: ['b.txt'] });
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

  it('a missing or damaged checkpoint is not read', () => {
    const dir = tmpProject({ 'bad.json': '{oops', 'old.json': JSON.stringify({ version: 0, files: {} }) });
    assert.equal(readCheckpoint(join(dir, 'none.json')), undefined);
    assert.equal(readCheckpoint(join(dir, 'bad.json')), undefined);
    assert.equal(readCheckpoint(join(dir, 'old.json')), undefined);
    assert.throws(() => rewindCheckpoint(dir, join(dir, 'bad.json')), /could not read the checkpoint/);
  });
});

