import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { replaceFile } from '../../src/util/replace-file.js';
import { tmpProject } from '../helpers.js';

/** A file replaced in one step – also while Windows holds it for a moment (an antivirus, a reader). */

const err = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

describe('replaceFile', () => {
  it('puts the new file in place', () => {
    const dir = tmpProject({ 'a.json': 'old', 'a.json.tmp': 'new' }, { prefix: 'k-replace-' });
    replaceFile(join(dir, 'a.json.tmp'), join(dir, 'a.json'));
    assert.equal(readFileSync(join(dir, 'a.json'), 'utf8'), 'new');
    assert.equal(existsSync(join(dir, 'a.json.tmp')), false);
  });

  it('a file held for a moment (EPERM, EBUSY, EACCES): tried again until it is free', () => {
    for (const code of ['EPERM', 'EBUSY', 'EACCES']) {
      let n = 0;
      replaceFile('t', 'f', { waitMs: 1, rename: () => { if (++n < 4) throw err(code); } });
      assert.equal(n, 4, code);
    }
  });

  it('held too long, or another error: it gives up at once with that error – and the temporary file goes', () => {
    const dir = tmpProject({ 'a.json': 'old', 'a.json.tmp': 'new' }, { prefix: 'k-replace-fail-' });
    const tmp = join(dir, 'a.json.tmp');
    let n = 0;
    assert.throws(() => replaceFile(tmp, join(dir, 'a.json'), { tries: 5, waitMs: 1, rename: () => { n++; throw err('EPERM'); } }), /EPERM/);
    assert.equal(n, 5);
    assert.equal(existsSync(tmp), false);
    writeFileSync(tmp, 'new');
    n = 0;
    assert.throws(() => replaceFile(tmp, join(dir, 'a.json'), { waitMs: 1, rename: () => { n++; throw err('ENOSPC'); } }), /ENOSPC/);
    assert.equal(n, 1, 'not tried again');
    assert.equal(readFileSync(join(dir, 'a.json'), 'utf8'), 'old');
  });

  it('on Windows: a file another program has open is replaced once it lets go', { skip: process.platform !== 'win32' }, async () => {
    const dir = tmpProject({ 'settings.json': 'old', 'settings.json.tmp': 'new' }, { prefix: 'k-replace-win-' });
    const file = join(dir, 'settings.json');
    // open for reading without sharing its deletion (as a reader or a scanner does): a rename onto it fails while it is open
    const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$f = [System.IO.File]::Open('${file.replace(/'/g, "''")}', 'Open', 'Read', 'Read'); Write-Output held; Start-Sleep -Milliseconds 700; $f.Close(); Write-Output free; Start-Sleep -Seconds 5`], { stdio: ['ignore', 'pipe', 'inherit'] });
    try {
      await new Promise<void>((resolve, reject) => {
        holder.stdout.on('data', (d: Buffer) => (/held/.test(String(d)) ? resolve() : undefined));
        holder.once('exit', (c) => reject(new Error(`the holder ended (${c})`)));
      });
      const t0 = Date.now();
      replaceFile(join(dir, 'settings.json.tmp'), file);
      assert.equal(readFileSync(file, 'utf8'), 'new');
      assert.ok(Date.now() - t0 < 2500);
    } finally {
      holder.kill();
    }
  });
});
