import { displayWidth } from '../ui/keys.js';

/** Wrap styled text to `width` columns (ANSI aware), continuing lines with `indent`. */
export function wrap(text: string, width: number, indent = '', first = ''): string[] {
  const words = text.split(/(\s+)/).filter((w) => w.length);
  const lines: string[] = [];
  let line = first;
  let lineW = displayWidth(first);
  const lead = displayWidth(indent);
  for (const w of words) {
    if (/^\s+$/.test(w)) {
      if (lineW > displayWidth(lines.length ? indent : first)) {
        line += ' ';
        lineW += 1;
      }
      continue;
    }
    const ww = displayWidth(w);
    if (lineW + ww > width && lineW > (lines.length ? lead : displayWidth(first))) {
      lines.push(line.trimEnd());
      line = indent;
      lineW = lead;
    }
    line += w;
    lineW += ww;
  }
  lines.push(line.trimEnd());
  return lines;
}
