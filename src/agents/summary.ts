/**
 * Qwen Code shortens a conversation that became too long for the model: it asks for a summary and goes on with that
 * alone. What the person asked is in it only as far as the model wrote it down, and a small one left it out: the agent
 * asked what it was to do, and the turn ended as if the work were done. So the gateway ends each summary with what was
 * asked, and with a name for the conversation – Qwen Code's requests have none. Both stand in the conversation from then
 * on: a sub-agent's, too, and when the summary is summed up in its turn.
 */
import { createHash } from 'node:crypto';
import { truncateMiddle } from '../util/text.js';

/** a message the agent was sent, and what the person asked with it */
export interface Asked { sent: string; words: string; over?: boolean }

/** a turn that runs: its conversation, the message it was sent, what the person asked in the conversation so far, and whether the agent has begun to work on the message */
export interface RunningTurn { session: string; sent: string; asked: Asked[]; begun?: boolean }

/** a conversation, as one of its requests shows it: what was asked in it, the turn it is of (else it is a sub-agent's), and whether it was shortened before */
export interface Conversation { id: string; name: string; turn?: RunningTurn; asked: Told[]; shortened: boolean }

interface Msg { role?: string; content?: unknown }

/** the last words of the request for a summary */
const WANTED = /\s*First, reason in your <analysis> block\. Then, produce the <state_snapshot> XML\.\s*$/;
/** what Qwen Code puts behind a summary: where the whole conversation is on the disk … */
const PLACE = /<compaction-transcript-hint>[\s\S]*?<\/compaction-transcript-hint>\s*/;
/** … and to go on */
const GO_ON = '\n\nResume the prior task using the summary above.';
/** how the messages begin that it writes itself: what it adds to a summary, and to go on after an answer that broke off */
const OWN = /^(?:The following files were recently accessed|Recently accessed file \(|Recent visual snapshots|The summary above covers only|Output token limit hit\. |The connection dropped mid-response\. |Please continue\.$)/;
/** where it cut a long message for the summary */
const CUT = '\n[...truncated for compaction]';
const BEGINS = '[Kurultay] The conversation was shortened (';
const ENDING = /^\[Kurultay\] The conversation was shortened \((\w+)\)\. ([^\n]*)\n\n([\s\S]*)$/;

const textOf = (m: Msg): string => (typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? (m.content as Array<{ text?: unknown }>).map((p) => (typeof p?.text === 'string' ? p.text : '')).join('') : '').replace(/\r\n?/g, '\n');
/** a message without what Qwen Code puts beside it – only the tags it uses, the person's own text may have others – and in place of a picture in the request for a summary */
const plain = (text: string): string => text.replace(/\r\n?/g, '\n').replace(/<(system-reminder|task-notification|background-tasks|plan-mode-active|qwen:[a-z-]+)>[\s\S]*?<\/\1>|\[(?:image|document): [\w.+-]+\/[\w.+-]+\]/g, '').trim();
/** is a message the one that was sent? The whole of it counts, or all that is left of one that was cut */
const is = (text: string, sent: string): boolean => text === sent || (text.includes(CUT) && sent.startsWith(text.slice(0, text.indexOf(CUT))));
const nameOf = (text: string): string => createHash('sha1').update(text).digest('hex').slice(0, 10);

/** what a message asked. `over`: a later one was sent for something else – it was done, or the person stopped it */
export interface Told { words: string; over?: boolean }

const OVER = 'This was asked before';
const NOW = 'This is what was asked';

/** what stands behind a summary the gateway ended */
function endingOf(text: string): { name: string; asked: Told[] } | undefined {
  const at = text.lastIndexOf(BEGINS);
  if (at < 0) return undefined;
  const end = text.indexOf(GO_ON, at);
  const found = ENDING.exec(text.slice(at, end < 0 ? undefined : end).replace(PLACE, '').trimEnd());
  if (!found) return undefined;
  const [first, ...rest] = found[3]!.split(new RegExp(`\n\n\\[Kurultay\\] ${NOW}[^\n]*\n\n`));
  return { name: found[1]!, asked: [{ words: first!, ...(found[2]!.startsWith(OVER) ? { over: true } : {}) }, ...rest.map((words) => ({ words }))] };
}

/** which of the messages sent a message is made of, and of nothing else: those that got no answer stand in one with the next */
function madeOf(text: string, sent: string[]): string[] {
  const one = sent.find((s) => is(text, s));
  if (one) return [one];
  let left = text;
  const parts = sent.toSorted((a, b) => b.length - a.length).filter((s) => left !== (left = left.replaceAll(s, () => '\0')));
  return /[^\0\s]/.test(left) ? [] : parts;
}

/** Which conversation a request of Qwen Code is about, and what was asked in it so far: what the person asked in the turn's conversation, else what its summary says and each message since. */
export function conversationOf(messages: unknown[], turns: RunningTurn[]): Conversation | undefined {
  const all = messages as Msg[];
  const users = [...all.keys()].filter((i) => all[i]!.role === 'user');
  const said = users.map((i) => textOf(all[i]!).replace(WANTED, ''));
  // (these words alone may be the person's: a summary has Qwen Code's own behind them)
  const last = said.findLastIndex((t) => t.includes(BEGINS) && t.includes(GO_ON));
  const before = last < 0 ? undefined : endingOf(said[last]!);
  const sent = said.map((t, i) => ({ words: plain(t), at: users[i]! })).slice(last + 1).filter((m) => m.words && !OWN.test(m.words));
  const since = sent.map((m) => m.words);
  // (where a person asks, only their own words count; the message of a review is an order as a whole)
  const known = turns.map((turn) => ({ turn, sent: [...new Set([...turn.asked.map((a) => a.sent), turn.sent])].map(plain).filter(Boolean), asked: turn.asked.length ? turn.asked : [{ sent: turn.sent, words: plain(turn.sent) }] }));
  // (one that several turns were sent is no sign of any: it is told as it stands)
  const fits = known.filter(({ sent }) => since.some((m) => madeOf(m, sent).length));
  const found = known.find((t) => said[last]?.includes(`${BEGINS}${nameOf(t.turn.session)})`)) ?? (fits.length === 1 ? fits[0] : undefined);
  const name = found ? nameOf(found.turn.session) : before?.name ?? (since.length ? nameOf(since[0]!) : '');
  if (!name) return undefined;
  const shortened = !!before;
  if (!found) {
    // (in the agent's own screen no turn is known: a message there ends what was asked before it when the agent had
    // answered, or right behind a summary – one that is written while it works belongs to that work)
    const ended = (m?: Msg): boolean => m?.role === 'assistant' || (m?.role === 'user' && OWN.test(plain(textOf(m))));
    const anew = turns.length ? -1 : sent.findLastIndex(({ at }) => ended(all[at - 1]));
    const over = <T extends Told>(a: T): T => ({ ...a, over: true });
    return { id: `sub-${name}`, name, asked: [...(before?.asked ?? []).map((a) => (anew < 0 ? a : over(a))), ...since.map((words, i) => (i < anew ? over({ words }) : { words }))], shortened };
  }
  const { turn, sent: own, asked } = found;
  // (a review: all it is told is one work, as it stands there – but the last message as it was sent)
  if (!turn.asked.length) return { id: turn.session, name, turn, asked: [...before?.asked ?? [], ...since.map((m) => ({ words: own.find((s) => is(m, s)) ?? m }))], shortened };
  // (the agent may shorten the conversation before it takes the new message in: that one is still to come)
  const comes = !turn.begun && asked.at(-1)!.sent === turn.sent && !since.some((m) => madeOf(m, own).includes(plain(turn.sent)));
  return { id: turn.session, name, turn, asked: asked.slice(0, comes ? -1 : undefined).map((a) => ({ words: a.words, ...(a.over ? { over: true } : {}) })), shortened };
}

/**
 * What was asked in a conversation, told again once it was shortened: all of it, for "go on" says nothing alone – but only
 * what is worked on now is an order still. (Told that all of it holds, an agent did what the person had stopped, and what
 * was done once more.) What there is no room for (in tokens) is missing in the oldest messages first, each cut in its
 * middle. `name`: of the conversation.
 */
export function orderAgain(asked: Told[], tokens: number, name = ''): string {
  const all = asked.filter((a, i) => asked.findLastIndex((x) => x.words === a.words) === i);
  let left = Math.floor(tokens * 3.6);
  const tell = (over: boolean, intro: (how: string) => string): string[] => {
    const own = all.filter((a) => !!a.over === over).map((a) => a.words);
    const kept: string[] = [];
    for (const w of own.toReversed()) {
      if (left < 100) break;
      kept.unshift(truncateMiddle(w, left));
      left -= kept[0]!.length + 2;
    }
    const text = kept.join('\n\n');
    const whole = text === own.join('\n\n') && !/…\[\d+ characters cut\]…/.test(text);
    return kept.length ? [`${intro(`${whole ? 'word for word' : 'as far as there was room for it'}, the newest last`)}:\n\n${text}`] : [];
  };
  const now = tell(false, (how) => `${NOW}, ${how} – it still holds, with every limit it sets, unless it is done already or a later message says otherwise`);
  const before = tell(true, (how) => `${OVER}, ${how}. It is over: done, or stopped by the person. Do none of it again, unless the message you work on says to go on with it. The limits it sets still hold`);
  return `[Kurultay] The conversation was shortened${name && ` (${name})`}. ${[...before, ...now].join('\n\n[Kurultay] ')}`;
}

/** What the answer to a request is to end with, when the request asks for the summary of a conversation (`tokens`: the room for what was asked). */
export function summaryEnding(messages: unknown[], turns: RunningTurn[], tokens: number): string | undefined {
  const last = (messages as Msg[]).at(-1);
  if (last?.role !== 'user' || !WANTED.test(textOf(last))) return undefined;
  const c = conversationOf(messages, turns);
  // (Qwen Code takes the empty block out again – and a block before it that the model did not close ends there, too. One in the person's words stays)
  return c?.asked.length ? `\n\n<analysis></analysis>${orderAgain(c.asked, tokens, c.name).replace(/<(?=\/?analysis>)/g, '< ')}` : undefined;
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
