#!/usr/bin/env node
/**
 * What a start of the portable exe costs in unpacking: the exe's embedded app archive unpacked as
 * its launcher does at every start (into a fresh folder, an antivirus scanning what is written),
 * timed, with the number of files and bytes – for each exe given (CI: the one built and the latest
 * release, side by side). Writes a Markdown table (to GITHUB_STEP_SUMMARY when set).
 * Usage: node scripts/unpack-cost.mjs <name=exe> ...
 */
import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const { path7za } = createRequire(import.meta.url)('7zip-bin');
const SIG = Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]);

function walk(dir) {
  let files = 0;
  let bytes = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      const r = walk(p);
      files += r.files;
      bytes += r.bytes;
    } else {
      files++;
      bytes += statSync(p).size;
    }
  }
  return { files, bytes };
}

const rows = [];
for (const arg of process.argv.slice(2)) {
  const [name, exe] = arg.includes('=') ? arg.split(/=(.*)/s) : [arg, arg];
  const data = readFileSync(exe);
  const work = mkdtempSync(join(tmpdir(), 'k-unpack-cost-'));
  // the archive is the last 7z in the exe that opens (the launcher's own resources come first)
  let at = data.indexOf(SIG);
  let ms;
  let out;
  while (at >= 0) {
    const archive = join(work, 'app.7z');
    writeFileSync(archive, data.subarray(at));
    out = join(work, 'out');
    const t0 = process.hrtime.bigint();
    const r = spawnSync(path7za, ['x', '-y', `-o${out}`, archive], { stdio: 'ignore' });
    ms = Number(process.hrtime.bigint() - t0) / 1e6;
    if (r.status === 0) break;
    rmSync(out, { recursive: true, force: true });
    at = data.indexOf(SIG, at + 1);
  }
  if (at < 0) {
    rows.push(`| ${name} | ${(data.length / 1048576).toFixed(0)} MB | – | – | no app archive found |`);
    continue;
  }
  const { files, bytes } = walk(out);
  rows.push(`| ${name} | ${(data.length / 1048576).toFixed(0)} MB | ${files} | ${(bytes / 1048576).toFixed(0)} MB | ${(ms / 1000).toFixed(1)} s |`);
  rmSync(work, { recursive: true, force: true });
}
const table = ['| exe | size | files unpacked at each start | unpacked | time to unpack |', '|---|---|---|---|---|', ...rows].join('\n');
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### What a start unpacks\n\n${table}\n`);
