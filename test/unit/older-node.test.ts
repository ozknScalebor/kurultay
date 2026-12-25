import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { file } from '../attachment-files.js';

const built = (f: string): string => JSON.stringify(new URL(`../../src/attachments/${f}`, import.meta.url).href);
/** a Node as old as the ones Kurultay runs on: what came later is taken away before anything is read */
const OLDER = `
  const iterator = Object.getPrototypeOf(Object.getPrototypeOf([][Symbol.iterator]()));
  for (const n of Object.getOwnPropertyNames(iterator)) if (n !== 'constructor') delete iterator[n];
  delete globalThis.Iterator;
  delete URL.parse;
  for (const n of ['intersection', 'union', 'difference', 'symmetricDifference', 'isSubsetOf', 'isSupersetOf', 'isDisjointFrom']) delete Set.prototype[n];
  for (const n of ['transfer', 'transferToFixedLength']) delete ArrayBuffer.prototype[n];
  delete process.getBuiltinModule;
  for (const c of [Response, Blob]) delete c.prototype.bytes;
  for (const n of ['withResolvers', 'try']) delete Promise[n];
  for (const n of ['toBase64', 'toHex', 'setFromBase64', 'setFromHex']) delete Uint8Array.prototype[n];
  for (const n of ['fromBase64', 'fromHex']) delete Uint8Array[n];
  delete Math.sumPrecise;
  delete globalThis.Float16Array;
`;
const run = (code: string): unknown => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `${OLDER}\n${code}`], { encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};

describe('an older Node (20)', () => {
  it('reads PDFs: written ones, a form, notes on a page, text whose font is not there; a scan, a broken one and one with a password say so', () => {
    const files = ['three-pages.pdf', 'form.pdf', 'marked.pdf', 'radio.pdf', 'half-japanese.pdf', 'scan.pdf', 'password.pdf'].map((f) => file(f));
    const said = run(`
      const { extract, FileProblem } = await import(${built('extract.js')});
      const out = {};
      for (const f of ${JSON.stringify(files)}) out[f.split(/[\\\\/]/).pop()] = await extract(f, 'pdf', 1e6).then((r) => r.text, (e) => (e instanceof FileProblem ? 'NO: ' : 'ERROR: ') + e.message);
      process.stdout.write(JSON.stringify(out));`) as Record<string, string>;
    assert.match(said['three-pages.pdf'], /--- page 1 ---[^]*--- page 3 ---/);
    assert.match(said['form.pdf'], /Form fields: /);
    assert.match(said['marked.pdf'], /\[comment by /);
    assert.match(said['radio.pdf'], /durum: evli$/);
    assert.match(said['half-japanese.pdf'], /--- page 1 ---/);
    assert.match(said['scan.pdf'], /^NO: there is no text in this PDF/);
    assert.match(said['password.pdf'], /^NO: it is protected with a password/);
  });

  it('what is added does what the language\'s own does, and nothing that is there is changed', () => {
    const said = run(`
      const { forOlderNode } = await import(${built('older-node.js')});
      forOlderNode();
      const m = new Map([[1, 'a'], [2, 'b'], [3, 'c']]);
      const k = () => m.keys();
      const buffer = new Uint8Array([1, 2, 3, 4]).buffer;
      const some = Set.prototype.intersection;
      forOlderNode();
      process.stdout.write(JSON.stringify([
        [...k().map((x, i) => x * 10 + i)], [...k().filter((x) => x !== 2)], [...k().flatMap((x) => [x, x])], [...k().take(2)], [...k().take(0)], [...k().drop(2)],
        k().some((x) => x === 2), k().some((x) => x === 9), k().every((x) => x < 3), k().every((x) => x < 9), k().find((x) => x > 1), k().find((x) => x > 9) ?? null,
        k().reduce((s, x) => s + x), k().reduce((s, x) => s + x, 10), k().toArray(), (() => { let s = 0; k().forEach((x, i) => { s += x * i; }); return s; })(),
        k().filter((x) => x > 1).map((x) => m.get(x)).toArray(), k() instanceof Iterator,
        [...new Set([1, 2, 3]).intersection(new Set([2, 3, 4]))],
        URL.parse('https://a.b/c')?.href, URL.parse('d', 'https://a.b/c')?.href, URL.parse('no address'),
        [...new Uint8Array(buffer.transferToFixedLength(2))], [...await new Response('ab').bytes()], [...await new Blob(['ab']).bytes()], process.getBuiltinModule('node:url').pathToFileURL !== undefined, Set.prototype.intersection === some]));`);
    assert.deepEqual(said, [
      [10, 21, 32], [1, 3], [1, 1, 2, 2, 3, 3], [1, 2], [], [3],
      true, false, false, true, 2, null,
      6, 16, [1, 2, 3], 8,
      ['b', 'c'], true,
      [2, 3],
      'https://a.b/c', 'https://a.b/d', null,
      [1, 2], [97, 98], [97, 98], true, true]);
  });
});
