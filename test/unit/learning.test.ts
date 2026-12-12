import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { ModelStats, PRIOR_WEIGHT } from '../../src/llm/stats.js';
import { type MockServerHandle } from '../../src/mock/server.js';
import { caps, config, recordingBus, routerFor, tmpProject } from '../helpers.js';

const servers: MockServerHandle[] = [];
after(async () => {
  await Promise.all(servers.map((s) => s.close()));
});

describe('learned model quality', () => {
  it('blends the probe prior with observed outcomes and merges concurrent writers', () => {
    const file = join(tmpProject({}), 'stats.json');
    const a = new ModelStats(file);
    assert.equal(a.quality('m@e', 'coder', 0.8), 0.8, 'no data → prior');
    for (let i = 0; i < 6; i++) a.record('m@e', 'coder', false);
    a.record('m@e', 'coder', 0.5);
    assert.deepEqual(a.get('m@e', 'coder'), { n: 7, ok: 0.5 });
    assert.equal(a.quality('m@e', 'coder', 0.8), (0.8 * PRIOR_WEIGHT + 0.5) / (PRIOR_WEIGHT + 7));
    assert.equal(a.summary('m@e')!.n, 7);
    assert.equal(a.summary('nobody'), undefined);
    // another process saved meanwhile – both contributions survive
    const b = new ModelStats(file);
    b.record('m@e', 'coder', true);
    b.record('x@e', 'reviewer', true);
    b.save();
    a.save();
    const c = new ModelStats(file);
    assert.deepEqual(c.get('m@e', 'coder'), { n: 8, ok: 1.5 });
    assert.deepEqual(c.get('x@e', 'reviewer'), { n: 1, ok: 1 });
    a.save(); // nothing pending → no change
    assert.deepEqual(new ModelStats(file).get('m@e', 'coder'), { n: 8, ok: 1.5 });
    writeFileSync(file, 'broken');
    assert.deepEqual(new ModelStats(file).get('m@e', 'coder'), { n: 0, ok: 0 });
    new ModelStats().save();
    const clamp = new ModelStats();
    clamp.record('q', 'judge', 7);
    assert.deepEqual(clamp.get('q', 'judge'), { n: 1, ok: 1 });
  });

  it('the router ranks a model that keeps failing below an equal one', () => {
    const cfg = config({ endpoints: [{ name: 'e', baseUrl: 'http://127.0.0.1:1/v1' }, { name: 'f', baseUrl: 'http://127.0.0.1:2/v1' }] });
    const bus = recordingBus();
    const r = routerFor(cfg, [caps('a', 'e'), caps('b', 'f')], bus);
    r.learned = new ModelStats();
    const first = r.best('coder')!.caps.key;
    const other = first === 'a@e' ? 'b@f' : 'a@e';
    for (let i = 0; i < 5; i++) r.recordOutcome(first, 'coder', false);
    r.recordOutcome(other, 'coder', true);
    r.recordOutcome('ghost@x', 'coder', true);
    assert.equal(r.best('coder')!.caps.key, other);
    assert.equal(r.best('planner')!.caps.key, first === 'a@e' ? 'a@e' : 'b@f', 'other roles unaffected');
    assert.equal(bus.ofType('model.outcome').length, 6, 'unknown models are ignored');
  });

});

