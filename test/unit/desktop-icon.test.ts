import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/**
 * The exe's icon: every size Windows asks for, each drawn from the drawing (desktop/scripts/make-ico.mjs) – with one
 * 256 px picture, Windows made the small ones itself and they came out blurred in the list view and the taskbar.
 */
const desktop = fileURLToPath(new URL('../../../desktop/', import.meta.url));

describe('the Windows exe\'s icon', () => {
  const pkg = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8')) as { build: { win: { icon: string }; linux: { icon: string } } };

  it('is build/icon.ico, with every size from 16 to 256 px, each a picture of its own size', () => {
    assert.equal(pkg.build.win.icon, 'build/icon.ico');
    const ico = readFileSync(join(desktop, pkg.build.win.icon));
    assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1], 'an icon file');
    const n = ico.readUInt16LE(4);
    const sizes: number[] = [];
    for (let i = 0; i < n; i++) {
      const e = 6 + i * 16;
      const size = ico.readUInt8(e) || 256;
      const length = ico.readUInt32LE(e + 8);
      const offset = ico.readUInt32LE(e + 12);
      const png = ico.subarray(offset, offset + length);
      assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG', `the ${size} px one is a PNG`);
      assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [size, size], `the ${size} px picture is ${size} px`);
      assert.equal(offset + length <= ico.length, true);
      sizes.push(size);
    }
    assert.deepEqual(sizes, [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]);
  });

  it('is drawn from the same drawing as the window\'s and the AppImage\'s icon (its colours)', () => {
    const svg = readFileSync(join(desktop, 'build', 'icon.svg'), 'utf8');
    assert.match(svg, /fill="#EBE7DC"/);
    assert.match(svg, /stroke="#120F0E"/);
    assert.equal(pkg.build.linux.icon, 'build/icon.png');
    // the script that makes it says the sizes the test wants
    assert.match(readFileSync(join(desktop, 'scripts', 'make-ico.mjs'), 'utf8'), /ICO_SIZES = \[16, 20, 24, 32, 40, 48, 64, 96, 128, 256\]/);
  });
});
