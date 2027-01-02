import type { AgentEvent } from './driver.js';

/** The agent ended a turn whose model did the same again and again (looked up the same things, ran a command that fails the same way): its answer looks like any other, so it is said. */
export const REPEATED = 'the model did the same steps again and again without anything new: it has to answer with what it has';

/**
 * What an agent wrote in a turn, as one text: its messages between the steps are paragraphs of their
 * own (the chunks of one message are joined as they came – "I'll look.Found it." was two messages).
 */
export class AnswerText {
  text = '';
  private afterStep = false;
  private acted = false;
  private thought = false;

  /** takes an event of the turn; returns the text to add ('' when there is none) */
  add(e: AgentEvent): string {
    if (e.type === 'tool' || e.type === 'shortened') {
      this.afterStep = this.acted = true;
      return '';
    }
    if (e.type === 'thought') this.thought = true;
    if (e.type !== 'text' || !e.text) return '';
    const sep = this.afterStep && this.text.trim() && !/\n\s*$/.test(this.text) && !e.text.startsWith('\n') ? '\n\n' : '';
    this.afterStep = false;
    this.text += sep + e.text;
    return sep + e.text;
  }

  /** the agent got another message: what it says to it is a paragraph of its own */
  next(): void {
    this.afterStep = true;
  }

  /**
   * The turn ended and nothing came of it, no word and no step (a small model does that; so does a busy server): that is
   * no work that is done, and what is said of it. Undefined: something came.
   */
  nothing(model = 'the model'): string | undefined {
    if (this.acted || this.text.trim()) return undefined;
    return `no answer came – ${model} sent ${this.thought ? 'only its thinking' : 'an empty answer'}. Send the message again, or choose another model.`;
  }
}

/** said beside a refusal: the steps that ended with the refused one – an agent asks for several at once, and all of them end when one is refused */
export const endedWithIt = (steps: string[]): string => (!steps.length ? '' : ` ${steps.length > 1 ? 'These steps' : 'This step'} of yours ended with it, not done or not to the end: ${steps.map((s) => `\`${s.split('\n')[0]!.slice(0, 200)}\``).join(', ')}.`);
