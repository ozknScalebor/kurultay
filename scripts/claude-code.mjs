#!/usr/bin/env node
/**
 * Installs the Claude Code Kurultay was tried with, for the tests: node scripts/claude-code.mjs <folder> [version]
 * It is no part of Kurultay and never lies in its folder (THIRD-PARTY-AGENTS.md): it comes from npm, as a person installs
 * it. In a GitHub workflow the steps after this one find it (KURULTAY_CLAUDE_PATH); elsewhere the last line says how.
 * Needs "npm run build" first.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { CLAUDE_TRIED, claudeVersion, findClaude } from '../dist/src/agents/claude-find.js';

const [folder, version = CLAUDE_TRIED] = process.argv.slice(2);
if (!folder || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Usage: node scripts/claude-code.mjs <folder> [version]');
  process.exit(1);
}
const dir = resolve(folder);
mkdirSync(dir, { recursive: true });
const windows = process.platform === 'win32';
// (npm.cmd needs a shell; the folder is the one it is started in, so no path has to be quoted)
const r = spawnSync(windows ? 'npm.cmd' : 'npm', ['install', '--prefix', '.', '--no-audit', '--no-fund', `@anthropic-ai/claude-code@${version}`], { cwd: dir, stdio: 'inherit', shell: windows });
if (r.status) process.exit(r.status);
const program = findClaude(join(dir, 'node_modules', '@anthropic-ai', 'claude-code'));
const is = program && await claudeVersion(program);
if (is !== version) {
  console.error(`No Claude Code ${version} in ${dir}: ${program ?? 'no program'}${is ? ` is ${is}` : ''}`);
  process.exit(1);
}
if (process.env.GITHUB_ENV) appendFileSync(process.env.GITHUB_ENV, `KURULTAY_CLAUDE_PATH=${program}\n`);
console.log(`Claude Code ${is}\nKURULTAY_CLAUDE_PATH=${program}`);
