import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { safeRelPath } from '../../src/util/paths.js';
import { tmpProject } from '../helpers.js';

describe('safeRelPath', () => {
  const root = tmpProject({});
  it('normalises and accepts project paths', () => {
    assert.equal(safeRelPath(root, 'src/a.c'), 'src/a.c');
    assert.equal(safeRelPath(root, './src/../src/a.c'), 'src/a.c');
    assert.equal(safeRelPath(root, 'b/src/a.c'), 'src/a.c', 'diff-style b/ prefix');
    assert.equal(safeRelPath(root, '"src/a.c"'), 'src/a.c', 'quoted path');
    assert.equal(safeRelPath(root, join(root, 'x', 'y.txt')), 'x/y.txt', 'absolute path inside the project');
  });
  it('rejects escapes and protected folders', () => {
    assert.throws(() => safeRelPath(root, '../outside.txt'), /outside the project/);
    assert.throws(() => safeRelPath(root, '/etc/passwd'), /outside the project/);
    assert.throws(() => safeRelPath(root, '.git/config'), /protected folder/);
    assert.throws(() => safeRelPath(root, '.kurultay/index/index.json'), /protected folder/);
    assert.throws(() => safeRelPath(root, ''), /empty/);
    assert.throws(() => safeRelPath(root, '.'), /outside the project/);
  });
});
