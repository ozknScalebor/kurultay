import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as comments from '../../src/desktop/comments.js';
import { diffCommentsMessage } from '../../src/desktop/comments.js';
import { commitMessageOf, parseNumstat, parseStatus } from '../../src/desktop/git-panel.js';

describe('a plan takes no comments on its steps', () => {
  it('there is no message of plan comments any more: what should change in a plan is written in the conversation', () => {
    assert.equal('planMessage' in comments, false);
  });
});

describe('comments on lines of a change, as the message to the agent', () => {
  const d = (path: string, line: number, text: string, side: 'new' | 'old' = 'new', code = 'x = 1;') => ({ turn: 't1', path, line, side, code, text });

  it('file by file, line by line (a removed line before a new one of the same number), with the code of the line', () => {
    const m = diffCommentsMessage([d('b.java', 9, 'b9'), d('a.java', 20, 'log the id too', 'new', 'log.warn("x");'), d('a.java', 20, 'why removed?', 'old', 'count -= qty;'), d('a.java', 3, 'a3')]);
    assert.equal(m, 'My comments on your changes (from View diff) – change the code as they ask; where a comment needs no change, say why:\n\nb.java:\n- line 9 `x = 1;`: b9\n\na.java:\n- line 3 `x = 1;`: a3\n- removed line 20 `count -= qty;`: why removed?\n- line 20 `log.warn("x");`: log the id too');
  });

  it('an empty line has no code quoted; backticks in the code do not break the quote; nothing to send is refused', () => {
    assert.match(diffCommentsMessage([d('a.md', 1, 'keep a blank line here', 'new', '   ')]), /- line 1: keep a blank line here$/);
    assert.match(diffCommentsMessage([d('a.md', 2, 'ok', 'new', 'use `x`')]), /- line 2 `use 'x'`: ok$/);
    assert.throws(() => diffCommentsMessage([]), /no comment to send/);
  });
});

describe('the Git panel reads git\'s own output', () => {
  it('porcelain v2: the branch, its upstream and how far apart; changed, staged, renamed, untracked and conflicted files', () => {
    const out = [
      '# branch.oid 1234567890abcdef', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +2 -1',
      '1 .M N... 100644 100644 100644 aaa bbb src/a b.java',
      '1 A. N... 000000 100644 100644 000 ccc new.txt',
      '2 R. N... 100644 100644 100644 ddd eee R100 lib/new name.c', 'lib/old.c',
      'u UU N... 100644 100644 100644 100644 f1 f2 f3 conflict.txt',
      '? notes/ü ş.txt', '',
    ].join('\0');
    const s = parseStatus(out);
    assert.deepEqual([s.branch, s.upstream, s.ahead, s.behind, s.empty, s.detached], ['main', 'origin/main', 2, 1, false, undefined]);
    assert.deepEqual(s.files.map((f) => [f.path, f.from ?? '', f.index + f.work, f.staged, f.unstaged, f.untracked, f.conflict]), [
      ['src/a b.java', '', '.M', false, true, false, false],
      ['new.txt', '', 'A.', true, false, false, false],
      ['lib/new name.c', 'lib/old.c', 'R.', true, false, false, false],
      ['conflict.txt', '', 'UU', false, true, false, true],
      ['notes/ü ş.txt', '', '??', false, true, true, false],
    ]);
  });

  it('a repository with no commit yet, and a detached HEAD', () => {
    assert.deepEqual(parseStatus('# branch.oid (initial)\0# branch.head main\0? a.txt\0'), { ahead: 0, behind: 0, empty: true, branch: 'main', files: [{ path: 'a.txt', index: '?', work: '?', staged: false, unstaged: true, untracked: true, conflict: false }] });
    const d = parseStatus('# branch.oid abcdef1234567\0# branch.head (detached)\0');
    assert.deepEqual([d.branch, d.detached], [undefined, 'abcdef1']);
  });

  it('numstat: lines per file, a binary file, a rename', () => {
    const m = parseNumstat(['3\t1\tsrc/a.java', '-\t-\timg.png', '0\t0\t', 'old/x.c', 'new/x.c', ''].join('\0'));
    assert.deepEqual([...m], [['src/a.java', { added: 3, removed: 1 }], ['img.png', { binary: true }], ['new/x.c', { added: 0, removed: 0, from: 'old/x.c' }]]);
  });

  it('a model\'s commit message: its thinking, fences, quotes and a label in front are taken off', () => {
    assert.equal(commitMessageOf('<think>hmm</think>\n```\nfix: stock never below zero\n\nReturns false instead.\n```'), 'fix: stock never below zero\n\nReturns false instead.');
    assert.equal(commitMessageOf('Commit message: "feat: order import"'), 'feat: order import');
    assert.equal(commitMessageOf('   '), '');
    // the template began the thinking: only its end is in the answer
    assert.equal(commitMessageOf('The stock\ngoes below zero.\n</think>\n\nfix: stock never below zero'), 'fix: stock never below zero');
    for (const m of ['fix: models without an opening tag\n\nOnly the end is marked: </think>\nIt is cut there.', 'feat(llm)!: drop all up to </think>']) assert.equal(commitMessageOf(m), m);
    assert.equal(commitMessageOf('Goal: a message.\nfix: draft\n</think>\n\nfix: the real one'), 'fix: the real one');
    assert.equal(commitMessageOf('Update the </think> parser'), 'Update the </think> parser');
    assert.equal(commitMessageOf('Only a thought.\n</think>'), '');
    assert.equal(commitMessageOf('fix: take the </think> mark out of an answer'), 'fix: take the </think> mark out of an answer');
  });
});
