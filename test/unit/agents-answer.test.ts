import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AnswerText, endedWithIt } from '../../src/agents/answer.js';
import { refusedNote } from '../../src/agents/jira-run.js';
import { refusedTell } from '../../src/desktop/comments.js';
import type { AgentEvent } from '../../src/agents/driver.js';

describe('the answer of an agent turn', () => {
  it('its messages between steps are paragraphs; the chunks of one message stay joined (was: "arayayım.İlgili")', () => {
    const a = new AnswerText();
    const text = (t: string) => ({ type: 'text', text: t }) as AgentEvent;
    const step = { type: 'tool', step: { id: '1', title: 'grep', kind: 'search', status: 'completed', paths: [] } } as unknown as AgentEvent;
    assert.equal(a.add(step), '', 'a step before any text adds nothing');
    assert.equal(a.add(text('Önce koda ')), 'Önce koda ');
    assert.equal(a.add(text('bakayım.')), 'bakayım.');
    a.add(step);
    a.add(step);
    assert.equal(a.add(text('İlgili sınıf bu.')), '\n\nİlgili sınıf bu.');
    a.add(step);
    a.add(text('\n'));
    assert.equal(a.add(text('Bitti.')), 'Bitti.', 'a message that ends its line needs no break of its own');
    assert.equal(a.add({ type: 'plan', entries: [] } as unknown as AgentEvent), '');
    assert.equal(a.text, 'Önce koda bakayım.\n\nİlgili sınıf bu.\nBitti.');
    a.add({ type: 'shortened' });
    assert.equal(a.add(text('Devam ediyorum.')), '\n\nDevam ediyorum.', 'it goes on in a shortened conversation: a message of its own');
    a.next();
    assert.equal(a.add(text('Tamam.')), '\n\nTamam.', 'what it says to another message of Kurultay, too');
    const b = new AnswerText();
    b.next();
    assert.equal(b.add(text('Merhaba.')), 'Merhaba.');
  });
});

describe('what an agent is told after a refusal', () => {
  it('that the steps it asked for beside it ended, too: they did not run, and it may do them again', () => {
    assert.equal(endedWithIt([]), '');
    assert.equal(refusedNote('git push', 'it reaches other machines'), refusedNote('git push', 'it reaches other machines', []));
    assert.match(refusedNote('git push', 'it reaches other machines', ['npm test']), /before you finish\. This step of yours ended with it, not done or not to the end: `npm test`\.$/);
    assert.match(refusedTell('rm x', ['npm test\nnpm run lint', 'x'.repeat(300)]), new RegExp(`do instead\\. These steps of yours ended with it, not done or not to the end: \`npm test\`, \`x{200}\`\\.$`));
  });
});
