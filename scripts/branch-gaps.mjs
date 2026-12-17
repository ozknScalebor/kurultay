#!/usr/bin/env node
/**
 * The branches no test reaches: every suite run with coverage (lcov), then each source file with the lines of
 * its branches never taken – the list app_scenarios works down.
 *   node scripts/branch-gaps.mjs [--suites=unit,integration,cli,jira,app] [--file=part-of-a-path] [--lcov=existing.info]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const flags = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, '').split('=')));
const suites = (flags.suites ?? 'unit,integration,cli,jira,app').split(',');
const find = (dir) => (!existsSync(dir) ? [] : readdirSync(dir).sort().flatMap((n) => (statSync(join(dir, n)).isDirectory() ? find(join(dir, n)) : n.endsWith('.test.js') ? [join(dir, n)] : [])));

let lcov = flags.lcov;
if (!lcov) {
  lcov = join(mkdtempSync(join(tmpdir(), 'k-gaps-')), 'lcov.info');
  const files = suites.flatMap((s) => find(join(root, 'dist', 'test', s)));
  const r = spawnSync(process.execPath, ['--test', '--experimental-test-coverage', '--test-coverage-include=dist/src/**', '--test-coverage-exclude=dist/src/mock/**', '--test-timeout=120000', '--test-reporter=dot', '--test-reporter-destination=stderr', '--test-reporter=lcov', `--test-reporter-destination=${lcov}`, ...files], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, KURULTAY_TEST: '1' } });
  if (r.status !== 0) console.error(`(some tests failed: ${r.status})`);
}
let total = 0;
let hit = 0;
const rows = [];
for (const rec of readFileSync(lcov, 'utf8').split('end_of_record')) {
  const sf = /SF:(.*)/.exec(rec)?.[1];
  if (!sf) continue;
  const brs = [...rec.matchAll(/BRDA:(\d+),\d+,\d+,(-|\d+)/g)];
  const missed = [...new Set(brs.filter((b) => b[2] === '-' || b[2] === '0').map((b) => Number(b[1])))].sort((a, b) => a - b);
  total += brs.length;
  hit += brs.length - brs.filter((b) => b[2] === '-' || b[2] === '0').length;
  const rel = sf.replace(/\\/g, '/').split('/dist/')[1] ?? sf;
  if (missed.length && (!flags.file || rel.includes(flags.file))) rows.push({ rel, sf, missed });
}
console.log(`branches taken: ${hit}/${total} (${((100 * hit) / total).toFixed(1)}%)`);
for (const r of rows.sort((a, b) => b.missed.length - a.missed.length)) {
  console.log(`\n${r.rel} – ${r.missed.length} lines with a branch not taken`);
  if (!flags.file) continue;
  const src = readFileSync(r.sf, 'utf8').split('\n');
  for (const l of r.missed) console.log(`  ${l}: ${src[l - 1]?.trim().slice(0, 180)}`);
}
