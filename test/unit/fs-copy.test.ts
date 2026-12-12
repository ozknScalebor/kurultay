import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { copyTree } from '../../src/util/fs-copy.js';
import { runShell } from '../../src/util/shell.js';

describe('copyTree', () => {
  it('copies a tree into a folder with spaces and Turkish letters, under the same names', () => {
    const base = mkdtempSync(join(tmpdir(), 'kt-copy-'));
    const src = join(base, 'kaynak');
    mkdirSync(join(src, 'alt klasör'), { recursive: true });
    writeFileSync(join(src, 'stats.js'), 'ş');
    writeFileSync(join(src, 'alt klasör', 'çizim.txt'), 'ğ');
    mkdirSync(join(src, 'node_modules'));
    writeFileSync(join(src, 'node_modules', 'x.js'), '');
    const dst = join(base, 'çalışma alanı', 'kütüphane projesi');
    copyTree(src, dst, (p) => !p.endsWith('node_modules'));
    assert.deepEqual(readdirSync(join(base, 'çalışma alanı')), ['kütüphane projesi']);
    assert.equal(readFileSync(join(dst, 'stats.js'), 'utf8'), 'ş');
    assert.equal(readFileSync(join(dst, 'alt klasör', 'çizim.txt'), 'utf8'), 'ğ');
    assert.ok(!existsSync(join(dst, 'node_modules')), 'the filter skips a folder');
    copyTree(join(src, 'stats.js'), join(base, 'single', 'file.js'));
    assert.equal(readFileSync(join(base, 'single', 'file.js'), 'utf8'), 'ş');
  });
});

describe('runShell output', () => {
  it('keeps Turkish letters, also when a letter is split between two chunks', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kt-sh-'));
    // stdout gets 'ç' (2 bytes) in two separate writes
    const cmd = process.platform === 'win32' ? 'echo çalışma alanı' : `node -e "process.stdout.write(Buffer.from([0xc3]));setTimeout(()=>process.stdout.write(Buffer.from([0xa7,0x61])),50)"`;
    const r = await runShell(cmd, dir, 10_000);
    assert.equal(r.code, 0);
    assert.match(r.output, process.platform === 'win32' ? /çalışma alanı/ : /^ça$/);
  });
});
