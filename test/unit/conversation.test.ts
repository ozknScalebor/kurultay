import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { discardNote } from '../../src/desktop/service.js';

/** What the agent is told after Discard, and the index that takes the files a turn changed without a scan. */

describe('conversation: what the agent hears after Discard', () => {
  it('names the message, the files put back and the ones the user kept', () => {
    const n = discardNote(3, 'Implement it\nwith details', ['a.c', 'b.c'], ['c.c']);
    assert.equal(n, '[Kurultay] The user DISCARDED the changes of message 3 ("Implement it") after it: a.c, b.c are back as before that message; c.c was edited by the user afterwards and kept as it is. That change is NOT in the project any more – what the conversation above says about it no longer holds: read the files again and do not build on it.');
    assert.match(discardNote(1, 'x', ['a.c'], []), /: a\.c is back as before that message\. That change/);
    assert.match(discardNote(1, 'x', [], []), /: its files are back as before it\. /);
    // a long list is cut, saying how many more
    assert.match(discardNote(1, 'x', Array.from({ length: 25 }, (_, i) => `f${i}.c`), []), /f19\.c and 5 more are back/);
    assert.match(discardNote(1, 'x'.repeat(300), ['a'], []), /\("x{120}"\)/);
  });
});

