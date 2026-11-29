#!/usr/bin/env node
/**
 * The desktop packages: a portable Kurultay.exe on Windows (no setup – start it from anywhere),
 * an AppImage on Linux. They carry Kurultay and everything it needs; the target computer needs no
 * internet and no Node.js. Usage: node scripts/build.mjs [--dir] (--dir: an unpacked folder only).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')).version;
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: here, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};
run(process.execPath, [join(here, 'scripts', 'prepare.mjs')]);
const target = process.argv.includes('--dir') ? ['--dir'] : [];
run(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['electron-builder', process.platform === 'win32' ? '--win' : '--linux', ...target, '--publish', 'never', `-c.extraMetadata.version=${version}`]);
