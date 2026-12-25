import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sessionHistory, type HistoryTurn } from '../../src/desktop/history.js';

const answer = 'clamp is in src/mathutil.js:2. To fix it, return Math.min(Math.max(value, min), max) and add a test for value > max in test.js.';
const turns: HistoryTurn[] = [
  { text: 'Where is clamp defined?', mode: 'question', answer, result: { status: 'answered', files: [] } },
  { text: 'Fix clamp', mode: 'plan', answer: '## Steps\n1. In src/mathutil.js return Math.min(...).\n2. Run node test.js.', result: { status: 'planned', files: [] } },
  { text: 'Implement it', mode: 'task', answer: 'Changed clamp; node test.js passes.', result: { status: 'done', files: [{ path: 'src/mathutil.js', added: 1, removed: 1 }], verify: 'passed', applied: false } },
];

describe('one session history for Ask, Plan and Task', () => {
  it('the files of a message and of an answer to a question of the agent: an agent that takes over is told both, with their places', () => {
    const h = sessionHistory([{ text: 'Şema ekte [[file:aaaaaaaaaaaa sema.pdf]]', answered: ['[[file:bbbbbbbbbbbb logo.png]]'], mode: 'task', answer: 'Done.', result: { status: 'done', files: [] } }], 4000);
    assert.ok(!h.includes('[[file:'), h);
    assert.match(h, /Şema ekte [^\n]*sema\.pdf[^\n]*\nGiven with the answer to a question of the agent: [^\n]*logo\.png[^\n]*\nResult: done/);
  });

  it('the first turn has none', () => {
    assert.equal(sessionHistory([], 4000), '');
    assert.equal(sessionHistory([{ text: 'x', mode: 'task' }], 4000), '', 'a turn still running is not history');
  });

  it('every turn in full: the whole answer, the plan itself, the agent report and whether the change is in the project', () => {
    const h = sessionHistory(turns, 4000);
    assert.match(h, /## 1\. Ask: Where is clamp defined\?\nResult: answered\nAnswer:\n.*add a test for value > max in test\.js\./, 'the answer, not its first 300 characters');
    assert.match(h, /## 2\. Plan: Fix clamp\nResult: planned, not implemented\nThe plan:\n## Steps\n1\. In src\/mathutil\.js/);
    assert.match(h, /## 3\. Task: Implement it\nResult: done; 1 file\(s\) changed: src\/mathutil\.js \+1\/-1 – NOT in the project: the folder does not have this change; build\/tests: passed\nThe agent's report:\nChanged clamp/);
    assert.ok(h.indexOf('## 1.') < h.indexOf('## 2.') && h.indexOf('## 2.') < h.indexOf('## 3.'), 'in the order they happened');
  });

  it('a change that is in the folder, and one the user discarded afterwards: the next turn is told which it is', () => {
    const task = (over: Partial<NonNullable<HistoryTurn['result']>>): HistoryTurn => ({ text: 'Implement it', mode: 'task', answer: 'Changed clamp.', result: { status: 'completed', files: [{ path: 'src/mathutil.js', added: 1, removed: 1 }, { path: 'test.js', added: 2, removed: 0 }], verify: 'passed', ...over } });
    assert.match(sessionHistory([task({ applied: true })], 4000), /Result: completed; 2 file\(s\) changed: src\/mathutil\.js \+1\/-1, test\.js \+2\/-0 – the change is in the project folder; build\/tests: passed/);
    const gone = sessionHistory([task({ applied: false, discarded: { kept: [] } })], 4000);
    assert.match(gone, /– DISCARDED by the user afterwards: these files are back as they were before this turn, the change is NOT in the project\. Do not build on it; if it is wanted again it has to be made again; build\/tests: passed/);
    assert.ok(!gone.includes('is in the project folder'));
    // a file the user had changed since stayed as it is
    const partly = sessionHistory([task({ applied: false, discarded: { kept: ['test.js'] } })], 4000);
    assert.match(partly, /the change is NOT in the project \(except test\.js: the user had edited it and kept it as it is\)\. Do not build on it/);
    // as a line of an older turn too
    const older = sessionHistory([task({ applied: false, discarded: { kept: [] } }), ...Array.from({ length: 6 }, (_, i): HistoryTurn => ({ text: `Q${i}`, mode: 'question', answer: 'a '.repeat(900), result: { status: 'answered', files: [] } }))], 1200);
    assert.match(older, /^- 1\. Task: Implement it → completed; DISCARDED by the user afterwards – not in the project; it had changed src\/mathutil\.js, test\.js$/m);
    // also when the turn changed many files: the line is cut after the part that matters
    const many = task({ applied: false, discarded: { kept: [] }, files: Array.from({ length: 40 }, (_, i) => ({ path: `src/some/long/folder/file-number-${i}.ts`, added: 1, removed: 1 })) });
    assert.match(sessionHistory([many, ...Array.from({ length: 6 }, (_, i): HistoryTurn => ({ text: `Q${i}`, mode: 'question', answer: 'a '.repeat(900), result: { status: 'answered', files: [] } }))], 1200), /^- 1\. Task: Implement it → completed; DISCARDED by the user afterwards – not in the project; it had changed src\/some/m);
  });

  it('a small budget keeps the newest turn in full and shortens the older ones', () => {
    const long = Array.from({ length: 12 }, (_, i): HistoryTurn => ({ text: `Question ${i + 1}\nmore lines`, mode: 'question', answer: `answer ${i + 1} `.repeat(300), result: { status: 'answered', files: [] } }));
    const h = sessionHistory(long, 1500);
    assert.match(h, /## 12\. Ask: Question 12/, 'the turn just before is there in full');
    assert.ok(h.length / 3.6 < 1700, `about the budget: ${Math.round(h.length / 3.6)} tokens`);
    assert.match(h, /^- 1\. Ask: Question 1 → answered$/m, 'an older one as a line');
    // more turns than even their lines fit: the oldest are left out, and it says so
    const many = sessionHistory(Array.from({ length: 300 }, (_, i): HistoryTurn => ({ ...long[0], text: `Question ${i + 1}` })), 1500);
    assert.match(many, /^\(\d+ earlier turn\(s\) not shown\)/);
    assert.match(many, /## 300\. Ask: Question 300/);
    assert.ok(many.length / 3.6 < 1700);
  });

});
