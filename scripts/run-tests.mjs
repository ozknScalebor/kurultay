#!/usr/bin/env node
/**
 * Test runner (Node ≥ 20, no dependencies).
 *   node scripts/run-tests.mjs [unit|integration|cli|package|agents|jira|app|all ...] [--coverage] [--reporter=spec|tap|dot] [--min-lines=N --min-branches=N --min-functions=N]
 *   --shard=1/4: only the first quarter of the files (CI spreads the integration tests over four Windows machines)
 * Coverage thresholds need Node ≥ 22.8; on older Node they are ignored with a warning.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const args = process.argv.slice(2);
const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => {
  const [k, v] = a.slice(2).split('=');
  return [k, v ?? true];
}));
let suites = args.filter((a) => !a.startsWith('--'));
if (!suites.length || suites.includes('all')) suites = ['unit', 'integration', 'cli'];
// 'agents' (the bundled agents' contract tests) runs on its own: it needs scripts/fetch-agents.mjs first
// 'jira' (a Jira issue start to merge request, test/jira) runs on its own too: the jira_test workflow
// 'app' (every path of the app as a scenario, test/app): the app_scenarios workflow

function find(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...find(p));
    else if (name.endsWith('.test.js')) out.push(p);
  }
  return out;
}

const files = suites.flatMap((s) => find(join(root, 'dist', 'test', s))).filter((f) => !flags.file || f.replace(/\\/g, '/').includes(flags.file));
if (!files.length) {
  console.error(`No test files found (${suites.join(', ')}). Run "npm run build" first.`);
  process.exit(1);
}

const [major, minor] = process.versions.node.split('.').map(Number);
const nodeArgs = ['--test', `--test-reporter=${flags.reporter ?? 'spec'}`];
if (flags.concurrency) nodeArgs.push(`--test-concurrency=${flags.concurrency}`);
if (flags.shard) nodeArgs.push(`--test-shard=${flags.shard}`);
// how long a file may take: two minutes – on Windows five (every git command is a process, two to four times as slow
// there); the agents' contract tests drive real agent programs (one waits out its own retries)
const limit = suites.includes('agents') ? 600000 : process.platform === 'win32' ? 300000 : 120000;
if (flags['test-timeout'] ?? true) nodeArgs.push(`--test-timeout=${flags['test-timeout'] && flags['test-timeout'] !== true ? flags['test-timeout'] : limit}`);
if (flags.coverage) {
  nodeArgs.push('--experimental-test-coverage');
  const thresholdsSupported = major > 22 || (major === 22 && minor >= 8);
  if (thresholdsSupported) {
    // PDF.js is copied there as it is published: not our code
    nodeArgs.push('--test-coverage-include=dist/src/**', '--test-coverage-exclude=dist/src/mock/**', '--test-coverage-exclude=dist/src/attachments/pdfjs.mjs');
    for (const k of ['lines', 'branches', 'functions']) if (flags[`min-${k}`]) nodeArgs.push(`--test-coverage-${k}=${flags[`min-${k}`]}`);
  } else if (flags['min-lines'] || flags['min-branches'] || flags['min-functions']) {
    console.warn(`Warning: coverage thresholds are not supported on Node ${process.versions.node} – skipped.`);
  }
}
console.error(`Running: ${suites.join(', ')} – ${files.length} files`);
const r = spawnSync(process.execPath, [...nodeArgs, ...files.map((f) => relative(root, f))], { cwd: root, stdio: 'inherit', env: { ...process.env, KURULTAY_TEST: '1', KURULTAY_ASCII: process.env.KURULTAY_ASCII ?? '0' } });
process.exit(r.status ?? 1);
