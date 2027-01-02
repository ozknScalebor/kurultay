import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { wordsOf } from '../../src/attachments/store.js';
import { asWritten } from '../../src/desktop/box.js';

describe('what came back into the box is sent as it was written', () => {
  const alone = (x: string): boolean => /^\/(clear|reset|new)(\s|$)/.test(x);
  const [pic, doc, late] = ['[[file:aaaaaaaaaaaa a.png]]', '[[file:bbbbbbbbbbbb b.txt]]', '[[file:cccccccccccc c.txt]]'];
  /** the box as the window makes it: all words, and the files below them */
  const box = (wrote: string[]): string => { const t = wrote.join('\n\n'); return [wordsOf(t).trim(), (t.match(/\[\[file:[^\]]*\]\]/g) ?? []).join(' ')].filter(Boolean).join('\n\n'); };
  const sent = (wrote: string[], change = (x: string) => x) => asWritten(change(box(wrote)), wrote, alone);

  it('a message that is a command stands alone again, with all that was below it; the others stay one message', () => {
    for (const [wrote, now] of [
      [['One', '/clear', 'Two'], ['One', '/clear', 'Two']],
      [['One', 'Two', '/new', '/clear', 'Three', 'Four'], ['One\n\nTwo', '/new', '/clear', 'Three\n\nFour']],
      [['/new Build the login page\n\nIt has two fields.'], ['/new Build the login page\n\nIt has two fields.']],
      [['One', '/clear\nNow do Y'], ['One', '/clear\nNow do Y']],
      [['One', '/clear\n\nNow do Y', 'and Z'], ['One', '/clear\n\nNow do Y', 'and Z']],
      [['/clear', '/clear'], ['/clear', '/clear']],
      [['One', 'Two'], ['One\n\nTwo']],
    ]) assert.deepEqual(sent(wrote), now, JSON.stringify(wrote));
  });

  it('a line that was none stays a line: in a message about commands, also beside a "/clear" of its own', () => {
    const about = 'Add these commands to the help page:\n\n/clear\n\n/export\n\nEach with one line.';
    assert.deepEqual(sent([about]), [about]);
    assert.deepEqual(asWritten('What is\n\n/clear\n\nfor?', [], alone), ['What is\n\n/clear\n\nfor?']);
    assert.deepEqual(sent([about, '/clear', 'Two']), [about, '/clear', 'Two']);
    assert.deepEqual(sent(['say "/clear"\n/clear it', '/clear']), ['say "/clear"\n/clear it', '/clear']);
    // (also when the box has the message a little tidier than it was written, and behind other words in its line)
    assert.deepEqual(asWritten('Explain this:\n\n/clear\n\nIn one line.\n\n/clear\n\nTwo', ['Explain this:\n\n/clear\n\n\n\nIn one line.', '/clear', 'Two'], alone), ['Explain this:\n\n/clear\n\nIn one line.', '/clear', 'Two']);
    assert.deepEqual(sent(['Type it', '/clear', 'Two'], (x) => x.replace('Type it', 'Then type /clear')), ['Then type /clear', '/clear', 'Two']);
    assert.deepEqual(asWritten('  One\n\n\n\nTwo  ', ['One', 'Two'], alone), ['  One\n\n\n\nTwo  '], 'without such a command nothing is changed');
  });

  it('a file goes with the message it came with, one that was added in the box with the last', () => {
    for (const [wrote, now] of [
      [[`What is in it?\n\n${pic}`, '/clear'], [`What is in it?\n\n${pic}`, '/clear']],
      [[`What is in it?\n\n${pic}`, '/clear', `Now do Y\n\n${doc}`], [`What is in it?\n\n${pic}`, '/clear', `Now do Y\n\n${doc}`]],
      [['First', `/clear What is in it?\n\n${pic}`, 'Two'], ['First', `/clear What is in it?\n\n${pic}`, 'Two']],
      // (a picture sent without a word)
      [[pic, '/clear', 'Now do Y'], [pic, '/clear', 'Now do Y']],
      [[pic, '/clear'], [pic, '/clear']],
      [['/clear', pic, '/new', doc], ['/clear', pic, '/new', doc]],
      [[`One\n\n\n\n  two  \n\n${pic} ${doc}`, '/clear'], [`One\n\n  two\n\n${pic} ${doc}`, '/clear']],
    ]) assert.deepEqual(sent(wrote), now, JSON.stringify(wrote));
    assert.deepEqual(sent([`What is in it?\n\n${pic}`, '/clear', 'Now do Y'], (x) => `${x} ${late}`), [`What is in it?\n\n${pic}`, '/clear', `Now do Y\n\n${late}`]);
    // (its words were taken out, or all words)
    assert.deepEqual(sent([`What is in it?\n\n${pic}`, '/clear', 'Now do Y'], (x) => x.replace('What is in it?\n\n', '')), ['/clear', `Now do Y\n\n${pic}`]);
    assert.deepEqual(sent([`What is in it?\n\n${pic}`, '/clear'], () => pic), [pic]);
  });

  it('what was changed in the box is sent as it stands there', () => {
    const wrote = ['One', '/new Build the page\n\nIt has two fields.', 'Two'];
    assert.deepEqual(sent(wrote, (x) => x.replace('One', 'One, and more')), ['One, and more', wrote[1], 'Two']);
    assert.deepEqual(sent(wrote, (x) => x.replace('two fields', 'three fields')), ['One', '/new Build the page\n\nIt has three fields.', 'Two']);
    assert.deepEqual(sent(wrote, (x) => x.replace('two fields', 'three fields').replace('\n\nTwo', '')), ['One', '/new Build the page\n\nIt has three fields.']);
    assert.deepEqual(sent(wrote, (x) => `${x}\n\nand so on`), ['One', wrote[1], 'Two\n\nand so on']);
    assert.deepEqual(sent(['One', '/clear', 'Two'], (x) => x.replace('/clear\n\n', '')), ['One\n\nTwo']);
    assert.deepEqual(sent(['One', '/clear', 'Two'], (x) => x.replace('\n\n/clear\n\n', ' /clear ')), ['One /clear Two']);
    // (in the command's own line)
    assert.deepEqual(sent(wrote, (x) => x.replace('the page', 'the login page')), ['One', '/new Build the login page\n\nIt has two fields.', 'Two']);
    assert.deepEqual(sent(wrote, (x) => x.replace('the page', 'the login page').replace('\n\nTwo', '')), ['One', '/new Build the login page\n\nIt has two fields.']);
    assert.deepEqual(sent(['One', '/new Build it'], (x) => x.replace('Build it', 'Build them')), ['One', '/new Build them']);
    // taken out: a line of another message is not it, and of two that may be it neither is
    const about = 'Fix these two:\n\n/clear the cache fails\n\n/export fails';
    for (const command of ['/clear', '/clear it all']) assert.deepEqual(sent(['One', command, about], (x) => x.replace(`${command}\n\n`, '')), [`One\n\n${about}`], command);
    assert.deepEqual(sent(['One', '/clear', about], (x) => x.replace('/clear\n\n', '').replace('these two', 'them')), [`One\n\n${about.replace('these two', 'them')}`]);
    const two = sent([about, '/clear it all', 'Two'], (x) => x.replace('these two', 'them').replace('it all', 'all of it'));
    assert.deepEqual(two, [`${about.replace('these two', 'them')}\n\n/clear all of it\n\nTwo`]);
    assert.deepEqual(sent(['/clear'], (x) => `Before.\n\n${x}\n\nAfter.`), ['Before.', '/clear', 'After.']);
  });
});
