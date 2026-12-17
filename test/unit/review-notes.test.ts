import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { laterNotes, notesSection, reviewKey, ReviewNotes } from '../../src/desktop/review-notes.js';

/** The person's notes on a review: kept by the review's run label, given to the agent as text. */

const store = () => {
  const dir = mkdtempSync(join(tmpdir(), 'k-rvnotes-'));
  return { file: join(dir, 'reviews', 'notes.json'), notes: new ReviewNotes(join(dir, 'reviews', 'notes.json')) };
};

describe('review notes', () => {
  it('a review is named by its merge request or its project folder – as its run is', () => {
    assert.equal(reviewKey({ id: '7!1' }), 'review:7!1');
    assert.equal(reviewKey({ root: '/p/app' }), 'local-review:/p/app');
    assert.equal(reviewKey({ id: '7!1', root: '/p/app' }), 'review:7!1', 'the merge request first');
    assert.throws(() => reviewKey({}), /merge request \(id\) or its project folder \(root\)/);
    assert.throws(() => reviewKey({ id: '', root: '' }), /merge request/);
  });

  it('added, listed in order, deleted one by one; each review its own; kept in the file (a new store reads it)', () => {
    const { file, notes } = store();
    assert.deepEqual(notes.list('review:1'), [], 'none yet – and no file needed');
    notes.add('review:1', '  Look at the bounds  ');
    const two = notes.add('review:1', 'Leave the tests');
    notes.add('local-review:/p', 'Only src/');
    assert.deepEqual(two.map((n) => n.text), ['Look at the bounds', 'Leave the tests'], 'trimmed, in order');
    assert.ok(two.every((n) => /^[0-9a-f]{8}$/.test(n.id) && !Number.isNaN(Date.parse(n.at))));
    assert.notEqual(two[0].id, two[1].id);
    assert.deepEqual(new ReviewNotes(file).list('local-review:/p').map((n) => n.text), ['Only src/']);
    assert.deepEqual(notes.remove('review:1', two[0].id).map((n) => n.text), ['Leave the tests']);
    assert.deepEqual(notes.remove('review:1', 'nope').map((n) => n.text), ['Leave the tests'], 'an unknown note: nothing changes');
    assert.deepEqual(notes.remove('review:1', two[1].id), []);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['local-review:/p'], 'a review with no note left is not kept');
  });

  it('an empty note is refused; a file that cannot be read is no notes (and the next note writes it again)', () => {
    const { file, notes } = store();
    assert.throws(() => notes.add('review:1', '   '), /the note is empty/);
    notes.add('review:1', 'x');
    writeFileSync(file, '{ not json');
    assert.deepEqual(notes.list('review:1'), []);
    notes.add('review:1', 'again');
    assert.deepEqual(notes.list('review:1').map((n) => n.text), ['again']);
  });

  it('as the agent reads them: the notes at the start, and the ones written while it worked', () => {
    const n = (text: string) => ({ id: text, text, at: '' });
    assert.equal(notesSection([]), '', 'no notes: nothing in the task');
    assert.equal(notesSection([n('A'), n('B')]), 'Notes from the person who asked for this review – follow them (what to look at, what to leave alone):\n- A\n- B');
    assert.match(laterNotes([n('C')]), /^\[Kurultay\] The person added a note to this review while you worked:\n- C\nReview again with it in mind: record the findings it calls for \(not the ones you already recorded\), and end with your closing word again/);
    assert.match(laterNotes([n('C'), n('D')]), /added notes to this review[\s\S]*- C\n- D\nReview again with them in mind: record the findings they call for/);
  });
});
