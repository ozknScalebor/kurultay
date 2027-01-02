/**
 * What came back into the box a message is written in: a stopped turn did not send what waited for it. Sent from there, it is
 * sent as it was written – all in one message, but for a command that ends the agent's conversation ("/clear"): with words
 * before it the agent takes it for one of them. Only a line that was such a message is one: in a text about commands, or a
 * pasted one, it is a line like any other.
 */
import { filesIn, markOf, wordsOf } from '../attachments/store.js';

const tidy = (x: string): string => x.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

/** where one of these stands in the text from `from` on, as paragraphs of its own; `open`: more lines may follow it */
function standsAt(text: string, one: string[], from: number, open = false): { at: number; end: number } | undefined {
  for (const words of new Set(one)) {
    if (!words) continue;
    for (let at = text.indexOf(words, from); at >= 0; at = text.indexOf(words, at + 1)) {
      const end = at + words.length;
      if (/(^|\n[ \t]*\n)[ \t]*$/.test(text.slice(0, at)) && (open ? /^[ \t]*(\n|$)/ : /^[ \t]*(\n[ \t]*\n|\n*$)/).test(text.slice(end))) return { at, end };
    }
  }
  return undefined;
}

/** where a command stands whose own line was changed: the one paragraph that begins with it and a blank – of two it may be either */
function changed(text: string, command: string, from: number): { at: number; end: number } | undefined {
  const found = [...text.matchAll(/(?:^|\n[ \t]*\n)[ \t]*(?=(\/\S+)[ \t]+\S.*)/g)].filter((m) => m[1] === command && m.index + m[0].length >= from);
  const at = found.length === 1 ? found[0].index + found[0][0].length : -1;
  return at < 0 ? undefined : { at, end: (text.indexOf('\n', at) + 1 || text.length + 1) - 1 };
}

/**
 * The messages a text from the box is: `wrote` are those that came back into it, in order; `alone`: is this one a command
 * that stands alone? The box keeps files below all words: each goes with the message it came with, a new one with the last.
 */
export function asWritten(text: string, wrote: string[], alone: (message: string) => boolean): [string, ...string[]] {
  if (!wrote.some(alone)) return [text];
  const words = wordsOf(text);
  const pieces: Array<{ text: string; of: string[] }> = [{ text: '', of: [] }];
  /** the end of the last command, and of the last message that was found */
  let [from, seen] = [0, 0];
  for (const [i, message] of wrote.entries()) {
    const own = [wordsOf(message).trim(), tidy(wordsOf(message))];
    const it = standsAt(words, own, seen);
    if (!alone(message)) {
      pieces.at(-1)!.of.push(message);
      seen = it?.end ?? seen;
      continue;
    }
    /** where the next message stands that was not changed */
    const nextAt = (from: number): number | undefined => wrote.slice(i + 1).map((m) => standsAt(words, [wordsOf(m).trim(), tidy(wordsOf(m))], from)?.at).find((at) => at !== undefined);
    // (changed below its first line, or in it where it has more than the command: it goes as far as that one)
    const first = own[0].split('\n')[0].trim();
    const line = it ? undefined : standsAt(words, [first], seen, true) ?? (/\s/.test(first) ? changed(words.slice(0, nextAt(seen)), first.split(/\s/)[0], seen) : undefined);
    if (!it && !line) continue;
    const next = line && nextAt(line.end);
    const [at, end] = it ? [it.at, it.end] : [line!.at, next ?? words.length];
    pieces.at(-1)!.text = words.slice(from, at);
    pieces.push({ text: words.slice(at, end), of: [message] }, { text: '', of: [] });
    from = seen = end;
  }
  pieces.at(-1)!.text = words.slice(from);
  // (a message may be a file without a word; one whose words were taken out is none any more)
  const there = new Set(filesIn(text).map((f) => f.id));
  const said = pieces.filter((p) => p.text.trim() || p.of.some((m) => !wordsOf(m).trim() && filesIn(m).some((f) => there.has(f.id))));
  if (!said.length) return [text];
  const files = said.map((): string[] => []);
  for (const f of filesIn(text)) {
    const whose = said.findIndex((p) => p.of.some((m) => filesIn(m).some((x) => x.id === f.id)));
    files.at(whose)!.push(markOf(f));
  }
  const [first, ...later] = said.map((p, i) => [p.text.trim(), files[i].join(' ')].filter(Boolean).join('\n\n'));
  return [first, ...later];
}
