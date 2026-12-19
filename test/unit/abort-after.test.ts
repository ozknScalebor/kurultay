import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { abortAfter } from '../../src/util/async.js';

/**
 * A request's time limit together with a stop: it fires even when nothing but the request holds it. Node 20 holds the
 * signals of AbortSignal.any weakly – a timeout collected before it fired left a list of models waiting 30 s, not 1.5 s.
 */
describe('abortAfter', () => {
  it('aborts after its time, or with the signal it follows – whichever first; an aborted signal: at once', async () => {
    const t = abortAfter(undefined, 50);
    assert.equal(t.aborted, false);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(t.aborted, true);
    assert.match(String((t.reason as Error).message), /timeout after 50ms/);
    const stop = new AbortController();
    const s = abortAfter(stop.signal, 10_000);
    stop.abort(new Error('stopped by you'));
    assert.equal(s.aborted, true);
    assert.equal((s.reason as Error).message, 'stopped by you');
    const was = new AbortController();
    was.abort(new Error('before'));
    assert.equal(abortAfter(was.signal, 10_000).aborted, true);
  });

  it('does not keep the program running: a process with only its time left ends at once', () => {
    const mod = pathToFileURL(join(process.cwd(), 'dist', 'src', 'util', 'async.js')).href;
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const { abortAfter } = await import(${JSON.stringify(mod)}); abortAfter(undefined, 20000); abortAfter(new AbortController().signal, 20000); console.log('done');`], { encoding: 'utf8', timeout: 15_000 });
    assert.equal(r.stdout.trim(), 'done', r.stderr);
    assert.ok(Date.now() - t0 < 10_000, `${Date.now() - t0} ms`);
  });

  it('fires after the garbage collector ran – held only by what waits on it', () => {
    const mod = pathToFileURL(join(process.cwd(), 'dist', 'src', 'util', 'async.js')).href;
    const script = `
      const { abortAfter } = await import(${JSON.stringify(mod)});
      const stop = new AbortController();
      let fired = false;
      abortAfter(stop.signal, 300).addEventListener('abort', () => { fired = true; });
      for (let i = 0; i < 20; i++) { globalThis.gc(); await new Promise((r) => setTimeout(r, 30)); }
      await new Promise((r) => setTimeout(r, 300));
      globalThis.gc();
      console.log(fired ? 'fired' : 'never');`;
    const r = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(r.stdout.trim(), 'fired', r.stderr);
  });
});
