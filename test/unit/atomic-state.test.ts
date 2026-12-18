import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { readChoice, readStateFile, saveChoice } from '../../src/integrations/jira-worker.js';
import { writeFileAtomic } from '../../src/util/replace-file.js';

/**
 * The state and settings files are written in one step (a crash never leaves half a file), and the issues' state
 * file that cannot be read is kept beside it before it is written anew – it held every issue's merge request,
 * branch and choice, and a cut file was read as empty: the next write lost them all.
 */
const dir = () => mkdtempSync(join(tmpdir(), 'k-unit-atomic-'));

describe('writeFileAtomic', () => {
  it('the whole text, nothing left beside it; an existing file replaced', () => {
    const d = dir();
    const f = join(d, 'state.json');
    writeFileAtomic(f, '{"a":1}');
    writeFileAtomic(f, '{"a":2}');
    assert.equal(readFileSync(f, 'utf8'), '{"a":2}');
    assert.deepEqual(readdirSync(d), ['state.json']);
  });

  it('a write that cannot be done (no folder): the file before stays as it was, nothing left beside it', () => {
    const d = dir();
    const f = join(d, 'state.json');
    writeFileSync(f, 'before');
    assert.throws(() => writeFileAtomic(join(d, 'no', 'such', 'state.json'), 'x'));
    assert.equal(readFileSync(f, 'utf8'), 'before');
    assert.deepEqual(readdirSync(d), ['state.json']);
  });
});

describe('the issues\' state file', () => {
  it('cut by a crash: kept beside it as .broken-<time>, read as empty – the next write keeps the copy', () => {
    const home = dir();
    const f = join(home, 'jira-state.json');
    writeFileSync(f, '{"issues":{"ABC-1":{"mr":"https://gitlab/x/-/merge_requests/1"');
    assert.deepEqual(readStateFile(f), { issues: {} });
    const kept = readdirSync(home).filter((n) => n.startsWith('jira-state.json.broken-'));
    assert.equal(kept.length, 1);
    assert.match(readFileSync(join(home, kept[0]), 'utf8'), /merge_requests\/1/);
    saveChoice('ABC-2', { source: { kind: 'git', repo: 'https://g/x.git', target: 'main' }, mode: 'auto', at: '2026-12-18' } as never, home);
    assert.equal(readChoice('ABC-2', home)?.mode, 'auto');
    assert.ok(readdirSync(home).some((n) => n.startsWith('jira-state.json.broken-')), 'the broken copy stays');
  });

  it('a whole file: read as it is (its issues and choices kept by a choice saved beside them)', () => {
    const home = dir();
    const f = join(home, 'jira-state.json');
    writeFileSync(f, JSON.stringify({ issues: { 'ABC-1': { status: 'merge-request', mr: 'u' } } }));
    saveChoice('ABC-1', { source: { kind: 'git', repo: 'https://g/x.git', target: 'main' }, mode: 'manual', at: '2026-12-18' } as never, home);
    const st = readStateFile(f);
    assert.equal((st.issues['ABC-1'] as { mr?: string }).mr, 'u');
    assert.equal(readChoice('ABC-1', home)?.mode, 'manual');
    assert.deepEqual(readdirSync(home), ['jira-state.json']);
  });

  it('not an object (an array, null, a number): kept beside it, read as empty', () => {
    for (const bad of ['[]', 'null', '7']) {
      const home = dir();
      const f = join(home, 'jira-state.json');
      writeFileSync(f, bad);
      assert.deepEqual(readStateFile(f), { issues: {} }, bad);
      assert.equal(readdirSync(home).filter((n) => n.includes('.broken-')).length, 1, bad);
    }
  });
});
