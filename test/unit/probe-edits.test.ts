import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { applyReplacement, closestSnippet, EditError, parseSearchReplace, pathFromLine, stripLineNumbers } from '../../src/probe/edits.js';

/** The edits the probe's edit-format test reads from a model's answer (SEARCH/REPLACE, a tool call). */
describe('probe: edits read from a model answer', () => {
  it('finds the file a SEARCH block is for, however the model writes it', () => {
    assert.equal(pathFromLine('src/a.c'), 'src/a.c');
    assert.equal(pathFromLine('### `src/a.c`:'), 'src/a.c');
    assert.equal(pathFromLine('**lib/b.py**'), 'lib/b.py');
    assert.equal(pathFromLine('Edit `src/x.ts` and `src/y.ts`:'), 'src/y.ts');
    assert.equal(pathFromLine('In file src/main/App.java, change:'), 'src/main/App.java');
    assert.equal(pathFromLine('tools/Makefile'), 'tools/Makefile');
    assert.equal(pathFromLine('```c'), undefined);
    assert.equal(pathFromLine('   '), undefined);
    assert.equal(pathFromLine('version 1.2.3 is out'), undefined);
  });

  it('parses SEARCH/REPLACE blocks and refuses broken ones', () => {
    const text = 'src/a.c\n```c\n<<<<<<< SEARCH\nint a = 1;\n=======\nint a = 2;\n>>>>>>> REPLACE\n```\n<<<<<<< SEARCH\nint b;\n=======\nint b = 0;\n>>>>>>> REPLACE\n';
    assert.deepEqual(parseSearchReplace(text), [
      { path: 'src/a.c', search: 'int a = 1;', replace: 'int a = 2;' },
      { path: 'src/a.c', search: 'int b;', replace: 'int b = 0;' },
    ]);
    assert.equal(parseSearchReplace('<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE', 'def.c')[0].path, 'def.c');
    assert.throws(() => parseSearchReplace('a.c\n<<<<<<< SEARCH\nx\n'), /missing the ======= separator/);
    assert.throws(() => parseSearchReplace('a.c\n<<<<<<< SEARCH\nx\n=======\ny\n'), /REPLACE line is missing/);
    assert.throws(() => parseSearchReplace('<<<<<<< SEARCH\nx\n=======\ny\n>>>>>>> REPLACE'), /no file path/);
  });

  it('applies a replacement exactly, then forgivingly – and says what is wrong when it cannot', () => {
    assert.equal(applyReplacement('a\nb\n', 'b', 'c'), 'a\nc\n');
    assert.equal(applyReplacement('', '', 'new'), 'new');
    assert.equal(applyReplacement('x', '', 'y'), 'x\ny');
    assert.equal(applyReplacement('x\r\ny\r\n', 'y', 'z'), 'x\r\nz\r\n', 'Windows line endings stay');
    assert.equal(applyReplacement('k k', 'k', 'v', { replaceAll: true }), 'v v');
    assert.throws(() => applyReplacement('k k', 'k', 'v', { path: 'f.c' }), (e: unknown) => e instanceof EditError && /f\.c: the search text occurs 2 times/.test(e.message));
    // trailing spaces, indentation, smart quotes, spacing inside lines
    assert.equal(applyReplacement('int a;  \nx\n', 'int a;\nx', 'int b;\nx'), 'int b;\nx\n');
    assert.equal(applyReplacement('    if (x) {\n      y();\n    }\n', 'if (x) {\n  y();\n}', 'if (z) {\n  w();\n}'), '    if (z) {\n      w();\n    }\n');
    assert.equal(applyReplacement('s = "a";\n', 's = “a”;', 's = "b";'), 's = "b";\n');
    assert.equal(applyReplacement('a  =  b;\n', 'a = b;', 'a = c;'), 'a = c;\n');
    // blank lines left out
    assert.equal(applyReplacement('f() {\n\n  g();\n}\n', 'f() {\n  g();\n}', 'f() {\n  h();\n}'), 'f() {\n  h();\n}\n');
    assert.throws(() => applyReplacement('a\n\nb\na\nb\n', 'a\n\n\nb', 'c'), /matches 2 places/);
    assert.equal(applyReplacement('a\n\nb\na\nb\n', 'a\n\n\nb', 'c', { replaceAll: true }), 'c\nc\n');
    assert.throws(() => applyReplacement(' x\n  x\n', 'x  ', 'y'), /matches 2 places/);
    assert.equal(applyReplacement(' x\n  x\n', 'x  ', 'y', { replaceAll: true }), ' y\n  y\n');
    // copied from read_file with its line numbers
    assert.equal(applyReplacement('int a;\nint b;\n', '1│ int a;\n2│ int b;', '1│ int a;\n2│ int c;'), 'int a;\nint c;\n');
    assert.throws(() => applyReplacement('int value = 1;\n', 'int valeu = 1;', 'x'), /not found in the file[\s\S]*Closest match \(line 1/);
    assert.throws(() => applyReplacement('abc\n', 'zzz qqq', 'x'), (e: unknown) => e instanceof EditError && !/Closest match/.test(e.message));
  });

  it('line numbers of read_file only when every line has one and they go up', () => {
    assert.equal(stripLineNumbers(' 9│ a\n10│ b'), 'a\nb');
    assert.equal(stripLineNumbers('2│ a\n1│ b'), undefined);
    assert.equal(stripLineNumbers('a\n1│ b'), undefined);
    assert.equal(stripLineNumbers('\n'), undefined);
    assert.equal(closestSnippet('ab\ncd', 'cd')?.line, 2);
  });
});
