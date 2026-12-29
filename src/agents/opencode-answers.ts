/**
 * What OpenCode 2 expects of an answer, and what small models and the servers people run do not always give it. Two calls
 * with the same id end its turn, one without an id or with another in every piece, too, and an answer that ends for a
 * reason it does not know is asked for again and again. And an
 * answer is the summary of a conversation only with one of its headings on a line of its own, and when it was not cut
 * off: a model that sums up in words of its own ended the turn each time its window was full.
 */

import { randomUUID } from 'node:crypto';

interface Msg { role?: string; content?: unknown }
interface Piece { index?: number; id?: string | null; function?: { name?: string | null } | null }
interface Choice { delta?: { content?: string | null; tool_calls?: Array<Piece | null> | null } | null; finish_reason?: string | null }

/**
 * how OpenCode asks for the summary of a conversation: of a whole one, of one that has a summary already …
 * (at the beginning of a line: for some models it puts what the person said last and this into one message)
 */
const WANTED = /^(?:You MUST summarize the conversation above into a structured summary|Update the existing checkpoint in the conversation above into one consolidated summary)/m;
/** … and once more, when the answer had none of the headings */
const WANTED_AGAIN = /^The previous response did not fill in the required summary template\./m;
const HEADING = /^[^\S\n]*(?:## (?:Objective|Requirements|Decisions|Work State|Next Move|Relevant Files|Important Context)|### (?:Completed|Active|Blocked))[^\S\n]*$/m;

/** the reasons it knows; the others are the ways of a server to say that the answer has ended. ("abort": it has not) */
const REASONS = /^(?:stop|end|length|model_context_window_exceeded|content_filter|sensitive|function_call|tool_calls|error|network_error|abort)?$/;

const textOf = (m: Msg): string => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? String((m.content as Array<{ text?: unknown }>)[0]?.text ?? '') : '');

/** Does a request of OpenCode ask for the summary of the conversation? It has the tools of the work with it, or none. */
export function summaryAsked(messages: unknown[]): 'first' | 'again' | undefined {
  const last = messages.at(-1) as Msg | undefined;
  if (last?.role !== 'user') return undefined;
  const text = textOf(last);
  return WANTED_AGAIN.test(text) ? 'again' : WANTED.test(text) ? 'first' : undefined;
}

/** Is it a conversation OpenCode has shortened? A summary stands at its beginning then, as if the person had written it. */
export function isShortened(messages: unknown[]): boolean {
  const first = (messages as Msg[]).find((m) => m.role === 'user');
  return !!first && textOf(first).startsWith('<conversation-checkpoint>');
}

/** A streamed answer on its way to OpenCode, as it takes it. */
export class ForOpencode {
  private rest: Buffer = Buffer.alloc(0);
  /** by the place of a call: the id the server gave it, and the one OpenCode gets */
  private readonly calls = new Map<number, { id: string; as: string }>();
  private readonly ids = new Set<string>();
  /** the summary so far */
  private text = '';
  private done = false;

  constructor(private readonly summary?: 'first' | 'again') {}

  feed(chunk: Uint8Array): Uint8Array {
    this.rest = Buffer.concat([this.rest, chunk]);
    const whole = this.rest.lastIndexOf(10) + 1;
    const lines = this.rest.subarray(0, whole).toString('utf8');
    this.rest = this.rest.subarray(whole);
    return Buffer.from(lines.split('\n').map((l) => this.line(l)).join('\n'));
  }

  end(): Uint8Array {
    const last = this.line(this.rest.toString('utf8'));
    this.rest = Buffer.alloc(0);
    const more = this.missing();
    return Buffer.from(more ? `${last}\n\n${piece(more)}` : last);
  }

  private line(l: string): string {
    if (!l.startsWith('data:')) return l;
    const json = l.slice(5).trim();
    if (json === '[DONE]') {
      const more = this.missing();
      return more ? `${piece(more)}${l}` : l;
    }
    if (!this.summary && !json.includes('"tool_calls"') && !/"finish_reason"\s*:\s*"/.test(json)) return l;
    let all: { choices?: Choice[] } | null;
    try { all = JSON.parse(json) as typeof all; } catch { return l; }
    // (some proxies send "data: null" when there is nothing to send)
    const c = all?.choices?.[0];
    if (!c) return l;
    for (const call of c.delta?.tool_calls ?? []) if (call && typeof call.index === 'number') call.id = this.idOf(call.index, call.id ?? '', !!call.function?.name);
    if (!REASONS.test(c.finish_reason ?? '')) c.finish_reason = 'stop';
    if (this.summary) {
      this.text += c.delta?.content ?? '';
      if (c.finish_reason) {
        // (one that was cut off is a summary as far as it goes, and with nothing in it OpenCode asks once more)
        if (/^(?:length|model_context_window_exceeded)$/.test(c.finish_reason)) c.finish_reason = 'stop';
        const more = this.missing();
        if (more) c.delta = { ...c.delta, content: `${c.delta?.content ?? ''}${more}` };
      }
    }
    return `data: ${JSON.stringify(all)}`;
  }

  /** (some servers give all calls of an answer the same id, some none, and some every piece of a call one of its own, without the name) */
  private idOf(index: number, id: string, named: boolean): string {
    const had = this.calls.get(index);
    if (had && (!named || !id || had.id === id)) return had.as;
    const as = !id ? `call_${randomUUID()}` : this.ids.has(id) ? `${id}-${index}` : id;
    this.ids.add(as);
    this.calls.set(index, { id, as });
    return as;
  }

  /** what a summary lacks that has no heading the second time either: said once, at its end */
  private missing(): string {
    if (this.done || this.summary !== 'again' || !this.text.trim() || HEADING.test(this.text)) return '';
    this.done = true;
    return '\n\n## Important Context\n- (none)';
  }
}

const piece = (content: string): string => `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`;
