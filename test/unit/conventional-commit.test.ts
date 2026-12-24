import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { conventionalMessage, withIssue } from '../../src/integrations/gitlab.js';

describe('an agent\'s commit message, named the Conventional Commits way', () => {
  it('leaves a Conventional Commits message as it is', () => {
    for (const m of ['fix: discount applied to the line total', 'feat(order): rounding to cents\n\nRefs: KUR-1', 'refactor!: drop the old API', 'fix(siparis): x'])
      assert.equal(conventionalMessage(m, 'KUR-1', 'fix'), undefined, m);
  });

  it('the issue key in the header goes to the body; the agent\'s own words stay', () => {
    assert.equal(conventionalMessage('KUR-1: satir indirimi siparis toplamina uygulanmiyordu (tamsayi bolmesi)', 'KUR-1', 'fix'), 'fix: satir indirimi siparis toplamina uygulanmiyordu (tamsayi bolmesi)\n\nRefs: KUR-1');
    assert.equal(conventionalMessage('[KUR-1] Discount fixed', 'KUR-1', 'fix'), 'fix: Discount fixed\n\nRefs: KUR-1');
    assert.equal(conventionalMessage('fix(KUR-1): discount fixed', 'KUR-1', 'feat'), 'fix: discount fixed\n\nRefs: KUR-1', 'the key is no scope');
    assert.equal(conventionalMessage('KUR-1 Fix: discount', 'KUR-1', 'feat'), 'fix: discount\n\nRefs: KUR-1', 'its type, written capitalised');
  });

  it('a plain header gets the type of the work; a word before a colon becomes the scope; the body and its Refs are kept', () => {
    assert.equal(conventionalMessage('Apply the line discount', 'KUR-1', 'fix'), 'fix: Apply the line discount\n\nRefs: KUR-1');
    assert.equal(conventionalMessage('agent: clamp', 'ABC-7', 'feat'), 'feat(agent): clamp\n\nRefs: ABC-7');
    assert.equal(conventionalMessage('Rounding\n\nWhy: cents.\n\nRefs: KUR-1', 'KUR-1', 'feat'), 'feat: Rounding\n\nWhy: cents.\n\nRefs: KUR-1', 'Refs not added twice');
    const long = conventionalMessage(`KUR-1: ${'word '.repeat(30)}`, 'KUR-1', 'fix')!;
    assert.ok(long.split('\n')[0].length <= 72, long);
    assert.equal(conventionalMessage('KUR-1', 'KUR-1', 'fix'), 'fix: KUR-1\n\nRefs: KUR-1', 'only the key: nothing else to say');
  });
});

describe('the person\'s commit message, with the issue it is for', () => {
  it('the issue is a line of its own at the end; a message that names it, and an empty one, stay as they are', () => {
    assert.equal(withIssue('feat: add one', 'ABC-1'), 'feat: add one\n\nRefs: ABC-1');
    assert.equal(withIssue('feat: add one\r\n\r\nWhy: asked.\r\nAnd more.\r\n', 'ABC-1'), 'feat: add one\n\nWhy: asked.\nAnd more.\n\nRefs: ABC-1');
    for (const m of ['feat: add one\n\nRefs: ABC-1', 'ABC-1: add one', 'feat: add one (abc-1)', '']) assert.equal(withIssue(m, 'ABC-1'), m);
    assert.equal(withIssue('fix: as ABC-12 does, not XABC-1', 'ABC-1'), 'fix: as ABC-12 does, not XABC-1\n\nRefs: ABC-1', 'another issue\'s key');
  });

  it('beside the message\'s other trailers, not in a paragraph of its own', () => {
    assert.equal(withIssue('feat: add one\n\nWhy: asked.\n\nCo-authored-by: Ali <ali@example.com>\nReviewed-by: Ayse', 'ABC-1'), 'feat: add one\n\nWhy: asked.\n\nCo-authored-by: Ali <ali@example.com>\nReviewed-by: Ayse\nRefs: ABC-1');
    assert.equal(withIssue('feat: add one', 'ABC-1').split('\n').length, 3, 'a header alone is no trailer');
  });
});
