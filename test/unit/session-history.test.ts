import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { sessionHistory, type HistoryTurn } from '../../src/desktop/history.js';
import { currentRequest, withHistory } from '../../src/orchestrator/planner.js';

const answer = 'clamp is in src/mathutil.js:2. To fix it, return Math.min(Math.max(value, min), max) and add a test for value > max in test.js.';
const turns: HistoryTurn[] = [
  { text: 'Where is clamp defined?', mode: 'question', answer, result: { status: 'answered', files: [] } },
  { text: 'Fix clamp', mode: 'plan', answer: '## Steps\n1. In src/mathutil.js return Math.min(...).\n2. Run node test.js.', result: { status: 'planned', files: [] } },
  { text: 'Implement it', mode: 'task', answer: 'Changed clamp; node test.js passes.', result: { status: 'done', files: [{ path: 'src/mathutil.js', added: 1, removed: 1 }], verify: 'passed', applied: false } },
];

describe('one session history for Ask, Plan and Task', () => {
  it('the first turn has none', () => {
    assert.equal(sessionHistory([], 4000), '');
    assert.equal(sessionHistory([{ text: 'x', mode: 'task' }], 4000), '', 'a turn still running is not history');
  });

  it('every turn in full: the whole answer, the plan itself, the agent report and whether the change is in the project', () => {
    const h = sessionHistory(turns, 4000);
    assert.match(h, /## 1\. Ask: Where is clamp defined\?\nResult: answered\nAnswer:\n.*add a test for value > max in test\.js\./, 'the answer, not its first 300 characters');
    assert.match(h, /## 2\. Plan: Fix clamp\nResult: planned, not implemented\nThe plan:\n## Steps\n1\. In src\/mathutil\.js/);
    assert.match(h, /## 3\. Task: Implement it\nResult: done; 1 file\(s\) changed: src\/mathutil\.js \+1\/-1 – NOT applied: the project on disk does not have this change; build\/tests: passed\nThe agent's report:\nChanged clamp/);
    assert.ok(h.indexOf('## 1.') < h.indexOf('## 2.') && h.indexOf('## 2.') < h.indexOf('## 3.'), 'in the order they happened');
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

  it('the request after it is still found, whatever the history holds', () => {
    const tricky: HistoryTurn[] = [{ text: 'q', mode: 'question', answer: 'Steps:\n\nNow:\nrun it', result: { status: 'answered', files: [] } }];
    const task = withHistory([sessionHistory(tricky, 4000)], 'bunu yap');
    assert.equal(currentRequest(task), 'bunu yap');
    assert.match(task, /run it/);
  });
});
