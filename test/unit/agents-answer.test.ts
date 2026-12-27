import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AnswerText } from '../../src/agents/answer.js';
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
  });
});
