#!/usr/bin/env node
// The change since the last run: two audit.json files of the same catalog part (the last run's and
// this one's) → a Markdown table – solved (hidden tests), verdict and minutes per problem, and the
// problems that were solved before and are not now (regressions) or the other way round.
//
//   node scripts/trend.mjs <previous audit.json> <current audit.json> [previous run name]
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const mark = (r) => (!r ? '–' : r.solved === undefined ? r.verdict : r.solved ? '✅ solved' : '❌ not solved');
const min = (r) => (r?.seconds ? `${Math.round(r.seconds / 60)} min` : '–');

export function trend(prev, now, prevName = 'the last run') {
  const before = new Map((prev?.results ?? []).map((r) => [r.id, r]));
  const ids = [...new Set([...(now?.results ?? []).map((r) => r.id), ...before.keys()])];
  const after = new Map((now?.results ?? []).map((r) => [r.id, r]));
  const solved = (m) => [...m.values()].filter((r) => r.solved).length;
  const graded = (m) => [...m.values()].filter((r) => r.solved !== undefined).length;
  const worse = ids.filter((id) => before.get(id)?.solved && after.get(id) && !after.get(id).solved);
  const better = ids.filter((id) => after.get(id)?.solved && before.get(id) && !before.get(id).solved);
  const time = (m) => [...m.values()].reduce((a, r) => a + (r.seconds ?? 0), 0);
  return [
    `## Since ${prevName}`,
    '',
    `Solved: **${solved(after)}/${graded(after)}** (was ${solved(before)}/${graded(before)}) · time ${Math.round(time(after) / 60)} min (was ${Math.round(time(before) / 60)} min)`,
    '',
    ...(worse.length ? [`**Solved before, not now:** ${worse.join(', ')}`, ''] : []),
    ...(better.length ? [`**Newly solved:** ${better.join(', ')}`, ''] : []),
    '| Problem | Before | Now | Time before | Time now |',
    '|---|---|---|---|---|',
    ...ids.map((id) => `| ${id} | ${mark(before.get(id))} | ${mark(after.get(id))} | ${min(before.get(id))} | ${min(after.get(id))} |`),
    '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [prevFile, nowFile, name] = process.argv.slice(2);
  const read = (f) => JSON.parse(readFileSync(f, 'utf8'));
  process.stdout.write(trend(read(prevFile), read(nowFile), name));
}
