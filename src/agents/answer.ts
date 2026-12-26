import type { AgentEvent } from './driver.js';

/**
 * What an agent wrote in a turn, as one text: its messages between the steps are paragraphs of their
 * own (the chunks of one message are joined as they came – "I'll look.Found it." was two messages).
 */
export class AnswerText {
  text = '';
  private afterStep = false;

  /** takes an event of the turn; returns the text to add ('' when there is none) */
  add(e: AgentEvent): string {
    if (e.type === 'tool' || e.type === 'shortened') {
      this.afterStep = true;
      return '';
    }
    if (e.type !== 'text' || !e.text) return '';
    const sep = this.afterStep && this.text.trim() && !/\n\s*$/.test(this.text) && !e.text.startsWith('\n') ? '\n\n' : '';
    this.afterStep = false;
    this.text += sep + e.text;
    return sep + e.text;
  }
}
