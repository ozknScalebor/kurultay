/**
 * What came back into the box a message is written in: a stopped turn did not send what waited for it. Sent from there, it is
 * sent as it was written – all in one message, but for a command that ends the agent's conversation ("/clear"): with words
 * before it the agent takes it for one of them. Only a line that was such a message is one: in a text about commands, or a
 * pasted one, it is a line like any other. So each line that was written is looked for in what stands in the box now.
 */
import { filesIn, markOf, wordsOf } from '../attachments/store.js';

/** a line that has words; `opens`: nothing stands right above it; `of`: the message it was written in, `command`: as its command */
interface Line { text: string; at: number; end: number; opens: boolean; of: number; command: boolean }

function linesOf(text: string, of = -1, command = false): Line[] {
  const lines: Line[] = [];
  let [at, opens] = [0, true];
  for (const line of text.split('\n')) {
    const words = line.trim();
    if (words) lines.push({ text: words, at, end: at + line.length, opens, of, command: command && !lines.length });
    opens = !words;
    at += line.length + 1;
  }
  return lines;
}

const firstWord = (x: string): string => x.split(/\s/, 1)[0];
/** two texts that differ in more than this (lines of the one times lines of the other) are not laid side by side */
const MANY = 4_000_000;

/** where each line that was written stands now (`now.get(line of wrote) = line of text`) */
function found(wrote: Line[], text: Line[], alone: (line: string) => boolean): Map<number, number> {
  const now = new Map<number, number>();
  const taken = new Set<number>();
  const pair = (x: number, y: number): void => { now.set(x, y); taken.add(y); };
  const same = (x: number, y: number): boolean => wrote[x].text === text[y].text && (!wrote[x].command || text[y].opens);
  // 1. as many as there can be in the order they were written in
  let [from, xs, ys] = [0, wrote.length, text.length];
  for (; from < xs && from < ys && same(from, from); from++) pair(from, from);
  while (xs > from && ys > from && same(xs - 1, ys - 1)) pair(--xs, --ys);
  const wide = ys - from + 1;
  if ((xs - from) * wide <= MANY) {
    /** how many of the lines from x on stand, in order, in those from y on */
    const most = new Uint32Array((xs - from + 1) * wide);
    const cell = (x: number, y: number): number => (x - from) * wide + y - from;
    for (let x = xs - 1; x >= from; x--) for (let y = ys - 1; y >= from; y--) most[cell(x, y)] = same(x, y) ? most[cell(x + 1, y + 1)] + 1 : Math.max(most[cell(x + 1, y)], most[cell(x, y + 1)]);
    for (let [x, y] = [from, from]; x < xs && y < ys;) {
      if (same(x, y)) pair(x++, y++);
      else if (most[cell(x + 1, y)] >= most[cell(x, y + 1)]) x++;
      else y++;
    }
  }
  // 2. the ones that were moved
  const moved = (): void => {
    const left = new Map<string, number[]>();
    text.forEach((l, y) => { if (!taken.has(y)) left.set(l.text, [...left.get(l.text) ?? [], y]); });
    for (const x of wrote.keys()) {
      const y = now.has(x) ? undefined : left.get(wrote[x].text)?.find((i) => !taken.has(i) && same(x, i));
      if (y !== undefined) pair(x, y);
    }
  };
  moved();
  // 3. a "/clear" that stands in a text, too: there it is known by the line above or below it …
  const beside = (x: number, y: number): boolean => [-1, 1].some((d) => wrote[x + d]?.of === wrote[x].of && now.get(x + d) === y + d);
  const commands = wrote.map((_, x) => x).filter((x) => wrote[x].command);
  const others = (x: number): number[] => wrote.map((_, i) => i).filter((i) => !wrote[i].command && wrote[i].text === wrote[x].text);
  for (const x of commands.filter((c) => now.has(c))) {
    const y = now.get(x)!;
    const of = others(x).find((i) => beside(i, y));
    if (of === undefined) continue;
    now.delete(x);
    taken.delete(now.get(of) ?? -1);
    pair(of, y);
  }
  moved();
  // … and without any other line of that text it is the command
  for (const x of commands.filter((c) => !now.has(c))) {
    const gone = (i: number): boolean => !wrote.some((l, z) => l.of === wrote[i].of && l.text !== wrote[i].text && now.has(z));
    const of = others(x).find((i) => now.has(i) && text[now.get(i)!].opens && gone(i));
    if (of === undefined) continue;
    now.set(x, now.get(of)!);
    now.delete(of);
  }
  // 4. a command whose own line was changed: between what stood around it there are as many lines with this command as there
  // were; or, where no text had such a line, any that is there
  // (only one that had more than the command in it: words written behind a plain "/clear" are not told to the agent, so that is a line now)
  const changed = commands.filter((x) => !now.has(x) && /\s/.test(wrote[x].text));
  const named = (lines: Line[], name: string, from: number, to: number): number[] => lines.map((_, i) => i).slice(from, to).filter((i) => firstWord(lines[i].text) === name);
  const free = (name: string, from = 0, to = text.length): number[] => named(text, name, from, to).filter((i) => !taken.has(i) && text[i].opens && alone(text[i].text));
  for (const x of changed) {
    let [a, b] = [x - 1, x + 1];
    while (a >= 0 && !now.has(a)) a--;
    while (b < wrote.length && !now.has(b)) b++;
    const name = firstWord(wrote[x].text);
    const were = named(wrote, name, a + 1, b);
    const are = free(name, (now.get(a) ?? -1) + 1, now.get(b) ?? text.length);
    if (were.length === are.length) pair(x, are[were.indexOf(x)]);
  }
  for (const name of new Set(changed.map((x) => firstWord(wrote[x].text)))) {
    if (!named(wrote, name, 0, wrote.length).every((i) => wrote[i].command)) continue;
    for (const y of free(name)) {
      // (the one it has the most words of)
      const words = new Set(text[y].text.split(/\s+/));
      const alike = (x: number): number => wrote[x].text.split(/\s+/).filter((w) => words.has(w)).length;
      const [x] = changed.filter((c) => !now.has(c) && firstWord(wrote[c].text) === name).sort((c, d) => alike(d) - alike(c));
      if (x !== undefined) pair(x, y);
    }
  }
  return now;
}

/**
 * The messages a text from the box is: `wrote` are those that came back into it, in order; `alone`: is this one a command
 * that stands alone? The box keeps files below all words: each goes with the message it came with, a new one with the last.
 */
export function asWritten(text: string, wrote: string[], alone: (message: string) => boolean): [string, ...string[]] {
  if (!wrote.some(alone)) return [text];
  const words = wordsOf(text);
  const lines = linesOf(words);
  const before = wrote.flatMap((m, of) => linesOf(wordsOf(m), of, alone(m)));
  const now = found(before, lines, alone);
  /** the line that was written here */
  const was = new Map([...now].map(([x, y]) => [y, x]));
  const pieces: Array<{ text: string; of: number[]; command: boolean }> = [];
  /** the piece each line is in */
  const inPiece: number[] = [];
  const add = (from: number, to: number, command: boolean): void => {
    for (let y = from; y < to; y++) inPiece.push(pieces.length);
    pieces.push({ text: from < to ? words.slice(lines[from].at, lines[to - 1].end) : '', of: [], command });
  };
  let done = 0;
  for (let y = 0; y < lines.length; y++) {
    const line = before[was.get(y) ?? -1];
    if (!line?.command || y < done) continue;
    add(done, y, false);
    // what was written below it goes with it: to its last line, or (that one was changed) as far as the next message
    const mine = (i: number): boolean => before[was.get(i) ?? -1]?.of === line.of;
    const others = (i: number): boolean => was.has(i) && !mine(i);
    const last = before.findLastIndex((l) => l.of === line.of);
    const stop = before[last] === line ? y : now.get(last) ?? -1;
    let end = y + 1;
    while (end < lines.length && (stop < y ? !others(end) : end <= stop && !before[was.get(end) ?? -1]?.command)) end++;
    // (with what was written right below its last line; a changed line above one of the next message is that one's, where that would begin in the middle of a paragraph, or with a line that is a command there)
    if (stop >= y) while (end < lines.length && !lines[end].opens && !was.has(end)) end++;
    else while (end > y + 1 && end < lines.length && (!lines[end].opens || (!before[was.get(end) ?? -1]?.command && alone(lines[end].text)))) end--;
    add(y, end, true);
    done = end;
  }
  add(done, lines.length, false);
  // each message with the piece its words stand in; without any there, behind the message before it
  for (const of of wrote.keys()) {
    const own = [false, true].map((command) => before.findIndex((l, x) => l.of === of && l.command === command && now.has(x))).find((x) => x >= 0) ?? -1;
    const prior = own < 0 ? before.findLastIndex((l, x) => l.of < of && now.has(x)) : own;
    const at = prior < 0 ? 0 : inPiece[now.get(prior)!];
    pieces[own < 0 && pieces[at].command ? at + 1 : at].of.push(of);
  }
  // (a message may be a file without a word; one whose words were taken out is none any more)
  const there = new Set(filesIn(text).map((f) => f.id));
  const said = pieces.filter((p) => p.text.trim() || p.of.some((i) => !wordsOf(wrote[i]).trim() && filesIn(wrote[i]).some((f) => there.has(f.id))));
  if (!said.length) return [text];
  const files = said.map((): string[] => []);
  for (const f of filesIn(text)) {
    const whose = said.findIndex((p) => p.of.some((i) => filesIn(wrote[i]).some((x) => x.id === f.id)));
    files.at(whose)!.push(markOf(f));
  }
  const [first, ...later] = said.map((p, i) => [p.text.trim(), files[i].join(' ')].filter(Boolean).join('\n\n'));
  return [first, ...later];
}
