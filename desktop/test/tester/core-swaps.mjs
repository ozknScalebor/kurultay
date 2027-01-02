// The places of the repository's core tests that are about the stand-in itself, in the words of the real agent. Each group
// has a file of its own (core-swaps-<group>.mjs: swaps, notFor), gathered here.
//  swaps:  [end of the file's path, text, text in its place (or (agent) => text), why, { agents?, maybe? }]
//  notFor: [end of the file's path, a pattern of the test's name, agents (none: all three), why it cannot be about them]
import { readdirSync } from 'node:fs';

export const swaps = [];
export const notFor = [];
for (const f of readdirSync(new URL('.', import.meta.url)).filter((x) => /^core-swaps-.*\.mjs$/.test(x)).sort()) {
  const m = await import(new URL(f, import.meta.url));
  swaps.push(...(m.swaps ?? []));
  notFor.push(...(m.notFor ?? []));
}
