import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { modelsToRecheck } from '../../src/desktop/service.js';
import type { Blindness } from '../../src/llm/images.js';
import { config } from '../helpers.js';

/** Which models the app tests when it opens: the red ones and the ones never measured – not the green ones. */
describe('the models tested when the app opens', () => {
  const cfg = config({
    endpoints: [
      { name: 'a', baseUrl: 'http://a:1/v1', models: ['m1', 'm2', 'm3'] },
      { name: 'all', baseUrl: 'http://b:1/v1' },
      { name: 'off', baseUrl: 'http://c:1/v1', models: ['x'], disabled: true },
    ],
  });
  const keys = (rows: Array<{ key: string; reachable?: boolean; images?: boolean; blind?: Blindness; sightAt?: string; sightOpen?: true }>) => [...modelsToRecheck(cfg, rows)].sort();

  it('nothing measured: every model (an endpoint without a list as a whole); a switched-off endpoint not', () => {
    assert.deepEqual(keys([]), ['*@all', 'm1@a', 'm2@a', 'm3@a']);
  });

  it('green last time: not tested; red or never measured: tested', () => {
    const green = (key: string) => ({ key, reachable: true, ...(key.startsWith('m1') ? { images: true } : { images: false, blind: { why: 'refused' as const, said: 'no' } }) });
    assert.deepEqual(keys([green('m1@a'), { key: 'm2@a', reachable: false }, green('z@all')]), ['m2@a', 'm3@a']);
    assert.deepEqual(keys([green('m1@a'), green('m2@a'), green('m3@a'), green('z@all'), { key: 'y@all', reachable: false }]), ['*@all'], 'one red model of an endpoint without a list: that endpoint');
    assert.deepEqual(keys([green('m1@a'), green('m2@a'), green('m3@a'), green('z@all')]), [], 'all green: no test at all');
  });

  it('green, but never shown a picture (measured by an older version): tested once; one that left it open, or one the settings know about: not', () => {
    assert.deepEqual(keys([{ key: 'm1@a', reachable: true }, { key: 'm2@a', reachable: true, images: false, blind: { why: 'unread', said: 'a cat' } }, { key: 'm3@a', reachable: true, sightOpen: true }, { key: 'z@all', reachable: true }]), ['*@all', 'm1@a']);
    // … and one whose server took a picture in the work after it had refused them (no proof that it sees); not one that was refused there
    const at = { sightAt: '2026-12-26T10:00:00.000Z' };
    assert.deepEqual(keys([{ key: 'm1@a', reachable: true, images: true, ...at }, { key: 'm2@a', reachable: true, images: false, blind: { why: 'refused', said: 'no' }, ...at }, { key: 'm3@a', reachable: true, images: true }, { key: 'z@all', reachable: true, images: true }]), ['m1@a']);
    // … and one a version before found to see none, without a word why
    assert.deepEqual(keys([{ key: 'm1@a', reachable: true, images: false }, { key: 'm2@a', reachable: true, images: true }, { key: 'm3@a', reachable: true, images: false, blind: { why: 'refused', said: '' } }, { key: 'z@all', reachable: true, images: true }]), ['m1@a']);
    const said = { ...cfg, models: { m1: { images: false }, 'z@all': { images: true } } };
    assert.deepEqual([...modelsToRecheck(said, [{ key: 'm1@a', reachable: true, images: false }, { key: 'm2@a', reachable: true, images: true }, { key: 'm3@a', reachable: true, images: true }, { key: 'z@all', reachable: true }])], []);
  });
});
