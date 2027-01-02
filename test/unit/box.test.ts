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
    assert.deepEqual(sent(['One', '/clear\n\nNow do Y', 'Two'], (x) => x.replace('do Y', 'do Y\nand more')), ['One', '/clear\n\nNow do Y\nand more', 'Two']);
    // (in the command's own line)
    assert.deepEqual(sent(wrote, (x) => x.replace('the page', 'the login page')), ['One', '/new Build the login page\n\nIt has two fields.', 'Two']);
    assert.deepEqual(sent(wrote, (x) => x.replace('the page', 'the login page').replace('\n\nTwo', '')), ['One', '/new Build the login page\n\nIt has two fields.']);
    assert.deepEqual(sent(['One', '/new Build it'], (x) => x.replace('Build it', 'Build them')), ['One', '/new Build them']);
    // taken out: a line of another message is not it, and what stands where it stood is
    const about = 'Fix these two:\n\n/clear the cache fails\n\n/export fails';
    for (const command of ['/clear', '/clear it all']) assert.deepEqual(sent(['One', command, about], (x) => x.replace(`${command}\n\n`, '')), [`One\n\n${about}`], command);
    assert.deepEqual(sent(['One', '/clear', about], (x) => x.replace('/clear\n\n', '').replace('these two', 'them')), [`One\n\n${about.replace('these two', 'them')}`]);
    const two = sent([about, '/clear it all', 'Two'], (x) => x.replace('these two', 'them').replace('it all', 'all of it'));
    assert.deepEqual(two, [about.replace('these two', 'them'), '/clear all of it', 'Two']);
    assert.deepEqual(sent(['/clear'], (x) => `Before.\n\n${x}\n\nAfter.`), ['Before.', '/clear', 'After.']);
    // (words written behind a plain "/clear" would not reach the agent: with them it is a line, and they are told)
    assert.deepEqual(sent(['One', '/clear', 'Two'], (x) => x.replace('/clear', '/clear and begin with the tests')), ['One\n\n/clear and begin with the tests\n\nTwo']);
  });

  it('… also what was moved there, and beside lines that are the same as others', () => {
    const now = (wrote: string[], text: string): string[] => asWritten(text, wrote, alone);
    // the command, or a message with its file, was put elsewhere
    assert.deepEqual(now(['One', 'Two', '/clear', 'Three'], 'One\n\n/clear\n\nTwo\n\nThree'), ['One', '/clear', 'Two\n\nThree']);
    assert.deepEqual(now(['One', '/clear', `Look at this\n\n${pic}`, 'Three'], `One\n\nLook at this\n\n/clear\n\nThree\n\n${pic}`), [`One\n\nLook at this\n\n${pic}`, '/clear', 'Three']);
    // the same words twice: one of them was changed, or taken out
    assert.deepEqual(now(['Review a.ts', '/clear', 'Review a.ts'], 'Review a.ts and b.ts\n\n/clear\n\nReview a.ts'), ['Review a.ts and b.ts', '/clear', 'Review a.ts']);
    assert.deepEqual(now(['Fix the bug', `run the tests\n\n${pic}`, '/clear', 'run the tests'], `Fix the bug\n\n/clear\n\nrun the tests\n\n${pic}`), [`Fix the bug\n\n${pic}`, '/clear', 'run the tests']);
    // the first "/clear" of two was taken out: what stood around it is one message, with the files of both
    assert.deepEqual(now([`One\n\n${pic}`, '/clear', `Two\n\n${doc}`, '/clear', 'Three'], `One\n\nTwo\n\n/clear\n\nThree\n\n${pic} ${doc}`), [`One\n\nTwo\n\n${pic} ${doc}`, '/clear', 'Three']);
    // two commands changed at once are two commands
    assert.deepEqual(now(['One', '/new Build A', '/new Build B'], 'One\n\n/new Build AA\n\n/new Build BB'), ['One', '/new Build AA', '/new Build BB']);
  });

  it('… and a text about commands stays one message, whatever was changed in it or around it', () => {
    const now = (wrote: string[], text: string): string[] => asWritten(text, wrote, alone);
    const about = 'Add these commands to the help page:\n\n/clear\n\n/export\n\nEach with one line.';
    const other = about.replace('help page', 'help pages');
    assert.deepEqual(now([about, '/clear', 'Two'], `${other}\n\n/clear\n\nTwo`), [other, '/clear', 'Two']);
    assert.deepEqual(now([about, '/clear', 'Two'], `${other}\n\nTwo`), [`${other}\n\nTwo`], 'the "/clear" of its own was taken out');
    const list = 'Fix these two:\n\n/new returns 404\n\n/export fails';
    const them = list.replace('these two', 'them');
    assert.deepEqual(now(['One', '/new Build the page', list], `One\n\n${them}`), [`One\n\n${them}`]);
    assert.deepEqual(now([list, '/new Build the page', 'Two'], `${them}\n\nTwo`), [`${them}\n\nTwo`]);
    assert.deepEqual(now(['One', '/new Build the page', list], `One\n\n${list.replace('404', '500')}`), [`One\n\n${list.replace('404', '500')}`]);
  });

  it('whatever messages came back, and whatever is moved, taken out, changed and added among them: the turns are the ones that stand there', () => {
    // (always the same texts: what is random here comes from this number)
    let seed = 1;
    const upTo = (n: number): number => { seed = (seed * 48_271) % 2_147_483_647; return Math.floor((seed / 2_147_483_647) * n); };
    /** the turns some messages make: what stands below a command is the next one, with the messages behind it */
    const turns = (messages: string[]): string[] => {
      const all: string[][] = [];
      let open = false;
      for (const m of messages) {
        const [first, ...below] = m.split('\n');
        const rest = alone(m) ? below.join('\n').trim() : m;
        if (alone(m)) all.push([first!]);
        if (rest && open && !alone(m)) all.at(-1)!.push(rest);
        else if (rest) all.push([rest]);
        open = !!rest || (open && !alone(m));
      }
      return all.map(box);
    };
    for (let i = 0; i < 8000; i++) {
      let n = 0;
      const made = (): string => {
        n++;
        const words = [`Do ${n}`, `Do ${n}\nand ${n}b\n\nthen ${n}c`, `Add ${n}:\n\n/clear\n\n/export\n\nEach ${n}.`, '/clear', '/clear', `/clear\n\nDo ${n}\n\nand ${n}b`, `/new Build ${n}`, `/new Build ${n}\n\nIt has ${n}.`, 'go on'][upTo(9)]!;
        return upTo(4) || words === 'go on' || words === '/clear' ? words : `${words}\n\n[[file:${String(n).padStart(12, 'a')} ${n}.txt]]`;
      };
      const wrote = Array.from({ length: 1 + upTo(5) }, made);
      const now = [...wrote];
      const how: string[] = [];
      for (let k = upTo(3); k > 0 && now.length; k--) {
        const at = upTo(now.length);
        // (one that was moved and changed is not known any more)
        const e = ['out', 'added', how.includes('changed') ? 'out' : 'moved', how.includes('moved') ? 'added' : 'changed'][upTo(4)]!;
        how.push(e);
        if (e === 'moved') now.splice(upTo(now.length), 0, ...now.splice(at, 1));
        else if (e === 'out') now.splice(at, 1);
        else if (e === 'changed') now[at] = now[at]!.replace(/(Do|Add|Build) /, '$1 now ');
        else now.splice(at, 0, `New ${++n}`);
      }
      if (!now.length) continue;
      const got = asWritten(box(now), wrote, alone);
      assert.deepEqual(wrote.some(alone) ? turns(got) : got, wrote.some(alone) ? turns(now) : [box(now)], `${how.join(', ')}: ${JSON.stringify(wrote)}`);
    }
  });

  it('a long text takes no time', () => {
    const long = Array.from({ length: 20_000 }, (_, i) => `line ${i % 700} of it`).join('\n');
    const from = performance.now();
    assert.deepEqual(asWritten(`${long}\n\n/clear\n\nTwo, and more`, [long, '/clear', 'Two'], alone), [long, '/clear', 'Two, and more']);
    assert.equal(asWritten(`First\n${long}\n\n/clear\n\nTwo, and more`, [`${long}\nlast`, '/clear', 'Two'], alone).length, 3);
    assert.ok(performance.now() - from < 3000, `${Math.round(performance.now() - from)} ms`);
  });
});
