#!/usr/bin/env node
/**
 * build/icon.ico from build/icon.svg: each size Windows asks for drawn from the drawing itself (16 … 256 px), so the
 * small ones – the list view, the taskbar, the title bar – are sharp, not a 256 px picture made smaller by Windows.
 * Run again when icon.svg changes (needs rsvg-convert: librsvg). The exe takes it (package.json build.win.icon).
 *
 *   node desktop/scripts/make-ico.mjs
 */
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
const build = join(dirname(fileURLToPath(import.meta.url)), '..', 'build');

/** an .ico of PNG pictures (Windows Vista and later read them), the smallest first */
export function ico(pngs) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length;
  const dir = pngs.map(({ size, data }) => {
    const e = Buffer.alloc(16);
    e.writeUInt8(size >= 256 ? 0 : size, 0);
    e.writeUInt8(size >= 256 ? 0 : size, 1);
    e.writeUInt8(0, 2);
    e.writeUInt8(0, 3);
    e.writeUInt16LE(1, 4);
    e.writeUInt16LE(32, 6);
    e.writeUInt32LE(data.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += data.length;
    return e;
  });
  return Buffer.concat([head, ...dir, ...pngs.map((p) => p.data)]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const svg = readFileSync(join(build, 'icon.svg'));
  const pngs = ICO_SIZES.map((size) => ({ size, data: execFileSync('rsvg-convert', ['-w', String(size), '-h', String(size), '-f', 'png'], { input: svg }) }));
  writeFileSync(join(build, 'icon.ico'), ico(pngs));
  console.log(`build/icon.ico: ${ICO_SIZES.join(', ')} px`);
}
