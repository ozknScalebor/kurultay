import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

type Harness = {
  analysisName: (p: unknown, key: string) => string | undefined;
  restoreAnalysis: (cache: string, project: string, name: string) => boolean;
  keepAnalysis: (cache: string, project: string, name: string) => boolean;
  suggestedAnswers: (q: Array<{ question: string; multiSelect?: boolean; options?: Array<{ label: string; recommended?: boolean }> }>) => string[];
};
const load = async () => (await import(new URL('../../../scripts/scenarios.mjs', import.meta.url).href)) as Harness;
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'kt-cache-'));
  dirs.push(d);
  return d;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('scenario harness: the analysis kept between runs', () => {
  it('a repository commit keeps its analysis, without the sessions; the next run starts from it', async () => {
    const h = await load();
    assert.equal(h.analysisName({ repo: 'https://x/y.git', commit: 'abc' }, 'yaml cpp'), 'yaml_cpp-abc');
    assert.equal(h.analysisName({ fixture: 'f' }, 'f'), undefined, 'a fixture is analysed each run');
    const cache = tmp();
    const first = tmp();
    assert.equal(h.keepAnalysis(cache, first, 'p-abc'), false, 'nothing analysed, nothing kept');
    mkdirSync(join(first, '.kurultay', 'sessions', 'desktop-1'), { recursive: true });
    mkdirSync(join(first, '.kurultay', 'index'), { recursive: true });
    writeFileSync(join(first, '.kurultay', 'ARCHITECTURE.md'), '# arch');
    writeFileSync(join(first, '.kurultay', 'index', 'files.json'), '{}');
    writeFileSync(join(first, '.kurultay', 'sessions', 'desktop-1', 'events.jsonl'), '{}');
    assert.equal(h.keepAnalysis(cache, first, 'p-abc'), true);
    assert.ok(!existsSync(join(cache, 'p-abc', 'sessions')), "a run's sessions are not kept");

    const next = tmp();
    assert.equal(h.restoreAnalysis(cache, next, 'p-abc'), true);
    assert.equal(readFileSync(join(next, '.kurultay', 'ARCHITECTURE.md'), 'utf8'), '# arch');
    assert.ok(existsSync(join(next, '.kurultay', 'index', 'files.json')));
    // a project that has its own analysis keeps it; another commit has none kept
    writeFileSync(join(next, '.kurultay', 'ARCHITECTURE.md'), '# newer');
    assert.equal(h.restoreAnalysis(cache, next, 'p-abc'), false);
    assert.equal(readFileSync(join(next, '.kurultay', 'ARCHITECTURE.md'), 'utf8'), '# newer');
    assert.equal(h.restoreAnalysis(cache, tmp(), 'p-def'), false);
  });
});

describe('scenario harness: the agent asks and nobody is there', () => {
  it('answers what a user who goes with the suggestion would: the recommended option(s), else the first, else let the agent decide (was: the run waited until its limit)', async () => {
    const h = await load();
    assert.deepEqual(
      h.suggestedAnswers([
        { question: 'one', options: [{ label: 'a' }, { label: 'b', recommended: true }] },
        { question: 'several', multiSelect: true, options: [{ label: 'x', recommended: true }, { label: 'y' }, { label: 'z', recommended: true }] },
        { question: 'one of several recommended', options: [{ label: 'p', recommended: true }, { label: 'q', recommended: true }] },
        { question: 'none recommended', options: [{ label: 'first' }, { label: 'second' }] },
        { question: 'no options', options: [] },
        { question: 'no options at all' },
      ]),
      ['b', 'x, z', 'p', 'first', 'You decide – go with what you think is best.', 'You decide – go with what you think is best.'],
    );
  });
});
