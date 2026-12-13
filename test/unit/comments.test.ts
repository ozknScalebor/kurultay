import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { diffCommentsMessage, planMessage } from '../../src/desktop/comments.js';
import { commitMessageOf, parseNumstat, parseStatus } from '../../src/desktop/git-panel.js';

describe('comments on a plan\'s steps, as the message to the agent', () => {
  const c = (step: number, text: string, stepText = `step ${step}`) => ({ step, stepText, text });

  it('Revise the plan: the comments in step order, the step quoted, no change asked yet', () => {
    const m = planMessage('revise', [c(3, 'write the tests first', 'Add unit tests'), c(2, 'not an exception: return false', 'Throw in Stock.remove()')]);
    assert.equal(m, 'Revise your plan with my comments on its steps. Change no files yet – answer with the whole revised plan as a numbered list.\n\nStep 2 (“Throw in Stock.remove()”): not an exception: return false\n\nStep 3 (“Add unit tests”): write the tests first');
  });

  it('Revise without a comment is refused; Do it works with or without them', () => {
    assert.throws(() => planMessage('revise', []), /write a comment on a step first/);
    assert.equal(planMessage('do', []), 'Do the plan.');
    assert.match(planMessage('do', [c(1, 'only in Stock.java')]), /^Do the plan, with my comments on its steps:\n\nStep 1 \(“step 1”\): only in Stock\.java$/);
  });

  it('a long step is cut in the quote and its spaces folded; the comment stays whole', () => {
    const long = `Change ${'very '.repeat(60)}much\n  in two lines`;
    const m = planMessage('do', [c(1, 'line one\nline two', long)]);
    const quote = /“([^”]*)”/.exec(m)![1];
    assert.ok(quote.length <= 160 && quote.endsWith('…'), quote);
    assert.doesNotMatch(quote, /\n| {2}/);
    assert.match(m, /: line one\nline two$/);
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
    assert.deepEqual([...m], [['src/a.java', { added: 3, removed: 1 }], ['img.png', { binary: true }], ['new/x.c', { added: 0, removed: 0 }]]);
  });

  it('a model\'s commit message: its thinking, fences, quotes and a label in front are taken off', () => {
    assert.equal(commitMessageOf('<think>hmm</think>\n```\nfix: stock never below zero\n\nReturns false instead.\n```'), 'fix: stock never below zero\n\nReturns false instead.');
    assert.equal(commitMessageOf('Commit message: "feat: order import"'), 'feat: order import');
    assert.equal(commitMessageOf('   '), '');
  });
});
