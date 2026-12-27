/**
 * Qwen Code shortens a conversation that became too long for the model: it asks for a summary and goes on with that
 * alone. What the person asked is in it only as far as the model wrote it down, and a small one left it out: the agent
 * asked what it was to do, and the turn ended as if the work were done. So the gateway ends each summary with the order,
 * word for word, and with a name for the conversation – Qwen Code's requests have none. Both stand in the conversation
 * from then on: a sub-agent's, too, and when the summary is summed up in its turn.
 */
import { createHash } from 'node:crypto';
import { truncateTokens } from '../util/text.js';

/** a message the agent was sent, and what the person asked with it */
export interface Asked { sent: string; words: string }

/** a turn that runs: its conversation, the message it was sent, and what the person asked with it and with those before it that hold as well */
export interface RunningTurn { session: string; sent: string; asked: Asked[] }

/** a conversation, as one of its requests shows it: the order it works on, and the turn it is of (else it is a sub-agent's) */
export interface Conversation { id: string; name: string; turn?: RunningTurn; words: string }

interface Msg { role?: string; content?: unknown }

/** the last words of the request for a summary */
const WANTED = /\s*First, reason in your <analysis> block\. Then, produce the <state_snapshot> XML\.\s*$/;
/** what Qwen Code puts behind a summary: where the whole conversation is on the disk … */
const PLACE = /<compaction-transcript-hint>[\s\S]*?<\/compaction-transcript-hint>\s*/;
/** … and to go on */
const GO_ON = '\n\nResume the prior task using the summary above.';
/** what it says in the model's name to a summary */
const TAKEN = 'Got it. Thanks for the additional context!';
const BEGINS = '[Kurultay] The conversation was shortened (';
const ENDING = /^\[Kurultay\] The conversation was shortened \((\w+)\)\.[^\n]*\n\n([\s\S]*)$/;
/** a message longer than this may have been cut for the summary: it is known by its beginning */
const LONG = 400;

const textOf = (m: Msg): string => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? (m.content as Array<{ text?: unknown }>).map((p) => (typeof p?.text === 'string' ? p.text : '')).join('') : '').replace(/\r\n?/g, '\n');
/** a message without what Qwen Code puts beside it (<system-reminder>, <task-notification>) */
const plain = (text: string): string => text.replace(/<([a-z]+(?:-[a-z]+)+)>[\s\S]*?<\/\1>/g, '').trim();
const nameOf = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 10);

/** what stands behind a summary the gateway ended */
function endingOf(text: string): { name: string; words: string } | undefined {
  const at = text.lastIndexOf(BEGINS);
  if (at < 0) return undefined;
  const end = text.indexOf(GO_ON, at);
  const found = ENDING.exec(text.slice(at, end < 0 ? undefined : end).replace(PLACE, '').trimEnd());
  return found ? { name: found[1]!, words: found[2]! } : undefined;
}

/** Which conversation a request of Qwen Code is about, and what is asked in it. */
export function conversationOf(messages: unknown[], turns: RunningTurn[]): Conversation | undefined {
  const all = (messages as Msg[]).filter((m) => m.role !== 'system');
  const said = all.map((m) => (m.role === 'user' ? textOf(m).replace(WANTED, '') : ''));
  const last = said.findLastIndex((t) => t.includes(BEGINS));
  const before = last < 0 ? undefined : endingOf(said[last]!);
  const has = ({ sent }: { sent: string }): boolean => {
    const text = sent.replace(/\r\n?/g, '\n').trim();
    return !!text && said.some((t) => t.includes(text) || (text.length > LONG && t.includes(text.slice(0, LONG))));
  };
  const turn = turns.find((t) => has(t) || t.asked.some(has)) ?? turns.find((t) => before && nameOf(t.session) === before.name);
  if (turn) {
    // (a message that is still to come – the conversation is shortened before it goes – is not told beforehand)
    const holds = has(turn) ? turn.asked : turn.asked.slice(0, turn.asked.findLastIndex(has) + 1);
    const words = holds.map((a) => a.words).join('\n\n') || (has(turn) ? plain(turn.sent) : before?.words ?? '');
    return { id: turn.session, name: nameOf(turn.session), turn, words };
  }
  // (right behind a summary stands what Qwen Code adds to it: the files the agent had open)
  const given = said.map(plain).filter((t, i) => t && i > last && !(before && i === last + 2 && textOf(all[i - 1]!).startsWith(TAKEN)));
  const name = before?.name ?? (given.length ? nameOf(given[0]!) : '');
  return name ? { id: `sub-${name}`, name, words: given.at(-1) ?? before?.words ?? '' } : undefined;
}

/** What the answer to a request is to end with, when the request asks for the summary of a conversation (`tokens`: the room for the order: a long one is cut in its middle). */
export function summaryEnding(messages: unknown[], turns: RunningTurn[], tokens: number): string | undefined {
  const last = (messages as Msg[]).at(-1);
  if (last?.role !== 'user' || !WANTED.test(textOf(last))) return undefined;
  const c = conversationOf(messages, turns);
  return c?.words ? `\n\n${BEGINS}${c.name}). This is what was asked, word for word – it still holds, with every limit it sets, unless a later message says otherwise:\n\n${truncateTokens(c.words, tokens)}` : undefined;
}

/** A conversation without the place of its file: it is outside the work folder, and the agent asked the person to let it look there. */
export function withoutPlace(messages: unknown[]): unknown[] {
  return (messages as Msg[]).map((m) => (m.role !== 'user' || !textOf(m).includes(GO_ON) ? m
    : { ...m, content: typeof m.content === 'string' ? m.content.replace(PLACE, '') : (m.content as Array<{ text?: string }>).map((p) => (typeof p?.text === 'string' ? { ...p, text: p.text.replace(PLACE, '') } : p)) }));
}

/** An answer on its way to the agent, with a text at its end – also one that was cut off: the agent goes on with it when its window has room. */
export class WithEnding {
  private rest: Buffer = Buffer.alloc(0);
  private done = false;

  constructor(private readonly ending: string, private readonly stream: boolean) {}

  feed(chunk: Uint8Array): Uint8Array {
    this.rest = Buffer.concat([this.rest, chunk]);
    const whole = this.stream ? this.rest.lastIndexOf(10) + 1 : 0;
    const lines = this.rest.subarray(0, whole).toString('utf8');
    this.rest = this.rest.subarray(whole);
    return Buffer.from(lines.split('\n').map((l) => this.line(l)).join('\n'));
  }

  end(): Uint8Array {
    const text = this.rest.toString('utf8');
    this.rest = Buffer.alloc(0);
    return Buffer.from(this.stream ? this.line(text) : this.ended(text));
  }

  private line(l: string): string {
    if (!l.startsWith('data:')) return l;
    const json = l.slice(5).trim();
    // (some servers do not say why the answer ends)
    if (json === '[DONE]' && !this.done) return `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: this.ending }, finish_reason: null }] })}\n\n${l}`;
    const more = this.ended(json);
    return more === json ? l : `data: ${more}`;
  }

  /** a part of the answer; its last one with the ending (some servers send two that say so) */
  private ended(json: string): string {
    if (this.done || !/"finish_reason"\s*:\s*"/.test(json)) return json;
    try {
      const all = JSON.parse(json) as { choices?: Array<{ finish_reason?: string } & Partial<Record<'delta' | 'message', { content?: string | null }>>> };
      const c = all.choices?.find((x) => x.finish_reason);
      if (!c) return json;
      this.done = true;
      const at = this.stream ? 'delta' : 'message';
      c[at] = { ...c[at], content: `${c[at]?.content ?? ''}${this.ending}` };
      return JSON.stringify(all);
    } catch {
      return json;
    }
  }
}
