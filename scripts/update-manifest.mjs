#!/usr/bin/env node
// Writes Kurultay.json, the update file of the desktop app, for a portable exe:
//   node scripts/update-manifest.mjs <Kurultay.exe> [--version 0.3.12] [--changelog CHANGELOG.md] [--out Kurultay.json]
// The version defaults to package.json's; the notes are the first lines of that version's
// section of the changelog. Put Kurultay.json and the exe (named Kurultay.exe) side by side on the
// download server.
import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** this version's section of the changelog, as a few plain lines */
export function notesOf(changelog, version, maxLines = 12) {
  const lines = changelog.split(/\r?\n/);
  const at = lines.findIndex((l) => l.trim() === `## v${version}` || l.trim() === `## ${version}`);
  if (at < 0) return '';
  const out = [];
  for (const l of lines.slice(at + 1)) {
    if (/^## /.test(l)) break;
    const t = l.trim();
    if (t) out.push(t.replace(/\*\*/g, '').replace(/`/g, ''));
  }
  return out.length > maxLines ? [...out.slice(0, maxLines), '…'].join('\n') : out.join('\n');
}

export function manifestFor(exe, { version, notes = '', published = new Date().toISOString() }) {
  const bytes = readFileSync(exe);
  return {
    version,
    exe: 'Kurultay.exe',
    sha256: createHash('sha256').update(bytes).digest('hex'),
    size: statSync(exe).size,
    ...(notes ? { notes } : {}),
    published,
  };
}

function main(argv) {
  const args = [...argv];
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const version = opt('--version') ?? JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const changelog = opt('--changelog') ?? join(root, 'CHANGELOG.md');
  const out = opt('--out');
  const exe = args[0];
  if (!exe) {
    console.error('usage: node scripts/update-manifest.mjs <Kurultay.exe> [--version X] [--changelog CHANGELOG.md] [--out Kurultay.json]');
    process.exit(2);
  }
  let notes = '';
  try {
    notes = notesOf(readFileSync(changelog, 'utf8'), version);
  } catch {
    /* no changelog: no notes */
  }
  const text = JSON.stringify(manifestFor(exe, { version, notes }), null, 2) + '\n';
  if (out) writeFileSync(out, text);
  else process.stdout.write(text);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
