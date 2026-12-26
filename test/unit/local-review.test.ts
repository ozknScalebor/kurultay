import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countStatus, defaultTarget, replaceLine, rowsOf } from '../../src/desktop/local-review.js';
import { indented } from '../../src/review/comment.js';
import { parseDiff } from '../../src/review/diff.js';

/** The parts of a local review that need no model: the rows of a diff, a fix put in a file, what git status counts, the branch to compare with. */

describe('local review: the rows of a change', () => {
  const diff = `diff --git a/src/a.js b/src/a.js
index 1111111..2222222 100644
--- a/src/a.js
+++ b/src/a.js
@@ -1,4 +1,5 @@ function a()
 one
-two
+TWO
+two and a half
 three

@@ -10,2 +11,2 @@
 ten
-eleven
\\ No newline at end of file
+eleven
`;
  it('every line with both line numbers, removed ones with the old only, added ones with the new only, the hunks as heads', () => {
    const [f] = parseDiff(diff);
    const { rows, cut } = rowsOf(f!);
    assert.equal(cut, 0);
    assert.deepEqual(rows, [
      { kind: 'hunk', text: '@@ -1,4 +1,5 @@ function a()' },
      { kind: 'ctx', old: 1, line: 1, text: 'one' },
      { kind: 'del', old: 2, text: 'two' },
      { kind: 'add', line: 2, text: 'TWO' },
      { kind: 'add', line: 3, text: 'two and a half' },
      { kind: 'ctx', old: 3, line: 4, text: 'three' },
      { kind: 'ctx', old: 4, line: 5, text: '' },
      { kind: 'hunk', text: '@@ -10,2 +11,2 @@' },
      { kind: 'ctx', old: 10, line: 11, text: 'ten' },
      { kind: 'del', old: 11, text: 'eleven' },
      { kind: 'add', line: 12, text: 'eleven' },
    ]);
  });
  it('a long file is cut, and says how many rows were left out', () => {
    const [f] = parseDiff(diff);
    const { rows, cut } = rowsOf(f!, 4);
    assert.equal(rows.length, 4);
    assert.equal(cut, 7);
  });
  it('a new file: its lines from 1', () => {
    const [f] = parseDiff('diff --git a/n.txt b/n.txt\nnew file mode 100644\nindex 0000000..3333333\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n');
    assert.deepEqual(rowsOf(f!).rows.slice(1), [{ kind: 'add', line: 1, text: 'a' }, { kind: 'add', line: 2, text: 'b' }]);
  });
});

describe('local review: a fix put in a file', () => {
  it('the line is replaced by the fix, while it still reads what was reviewed', () => {
    assert.equal(replaceLine('a\nb\nc\n', 2, 'b', 'B'), 'a\nB\nc\n');
    // spaces at its end do not count
    assert.equal(replaceLine('a\nb   \nc\n', 2, 'b', 'B'), 'a\nB\nc\n');
    assert.equal(replaceLine('a\nb\nc\n', 2, 'b  ', 'B'), 'a\nB\nc\n');
  });
  it('a fix of several lines takes the place of the one line; a last new line of the fix is not an extra line', () => {
    assert.equal(replaceLine('a\nb\nc\n', 2, 'b', 'B1\nB2\n'), 'a\nB1\nB2\nc\n');
    assert.equal(replaceLine('a\nb\nc', 3, 'c', 'C1\r\nC2'), 'a\nb\nC1\nC2');
  });
  it('a line that changed since, or is not there, is not touched', () => {
    assert.equal(replaceLine('a\nX\nc\n', 2, 'b', 'B'), undefined);
    assert.equal(replaceLine('a\nb\n', 0, 'a', 'A'), undefined);
    assert.equal(replaceLine('a\nb\n', 3, '', 'A'), undefined, 'the empty piece after the last new line is not a line');
    assert.equal(replaceLine('a\nb\n', 9, 'b', 'A'), undefined);
  });
  it('a file with CRLF line ends keeps them, also on the lines of the fix', () => {
    assert.equal(replaceLine('a\r\nb\r\nc\r\n', 2, 'b', 'B1\nB2'), 'a\r\nB1\r\nB2\r\nc\r\n');
    assert.equal(replaceLine('a\r\nb\r\nc\r\n', 2, 'b\r', 'B'), 'a\r\nB\r\nc\r\n');
    // LF files get no CR
    assert.equal(replaceLine('a\nb\nc', 2, 'b', 'B1\r\nB2'), 'a\nB1\nB2\nc');
  });
  it('an empty fix takes the line out, as an empty suggestion does in GitLab; a fix of one empty line leaves an empty line', () => {
    assert.equal(replaceLine('a\nb\nc\n', 2, 'b', ''), 'a\nc\n');
    assert.equal(replaceLine('a\nb\nc\n', 2, 'b', '\n'), 'a\n\nc\n');
  });
});

describe('a suggestion in the indentation of its line', () => {
  it('written at the very left for a line that is further in: every line goes in, the ones below the first keep their steps', () => {
    assert.equal(indented('for i in range(len(values)):', '    for i in range(len(values) + 1):'), '    for i in range(len(values)):');
    assert.equal(indented('if not values:\n    raise ValueError("empty")\n\nreturn total / len(values)', '    return total / len(values)'), '    if not values:\n        raise ValueError("empty")\n\n    return total / len(values)');
    assert.equal(indented('with connect(p) as con:\n    cur = con.cursor()\n    return cur', '    con = connect(p)'), '    with connect(p) as con:\n        cur = con.cursor()\n        return cur');
    assert.equal(indented('for x in y:  # every one\n    z(x)', '    for x in w:'), '    for x in y:  # every one\n        z(x)');
    assert.equal(indented('if (a) {\n\tb();\n}', '\tb();'), '\tif (a) {\n\t\tb();\n\t}');
  });
  it('only its first line lost it (the start of the text was cut): the others stay', () => {
    assert.equal(indented('for v in values:\n        total += v', '    for v in value:'), '    for v in values:\n        total += v');
    assert.equal(indented('total = 0\n    count = 0', '    total = 1'), '    total = 0\n    count = 0');
    assert.equal(indented('if (a) {\r\n    b();\r\n  }', '  if (c) {'), '  if (a) {\r\n    b();\r\n  }');
  });
  it('one with an indentation of its own stays as it is (moving the line may be the fix), and so does one for a line at the left', () => {
    for (const [fix, line] of [['    return total', '        return total'], ['        a();', '    a();'], ['\ta();', '    a();'], ['a();\n  b();', 'a();'], ['', '    a();'], ['\n', '    a();']]) assert.equal(indented(fix!, line!), fix);
  });
});

describe('local review: the project in the list', () => {
  it('git status: one file per entry – a rename names two paths and is one', () => {
    assert.equal(countStatus(''), 0);
    assert.equal(countStatus(' M a.js\0?? new.txt\0'), 2);
    assert.equal(countStatus('R  new.js\0old.js\0 M b.js\0'), 2);
    assert.equal(countStatus('C  copy.js\0orig.js\0'), 1);
    assert.equal(countStatus(' R x\0y\0?? z\0'), 2);
  });
  it('the branch to compare with: the remote default, else dev, develop, main, master, else the first', () => {
    assert.equal(defaultTarget(['main', 'origin/main', 'origin/dev'], 'origin/main'), 'origin/main');
    assert.equal(defaultTarget(['main', 'dev'], 'origin/gone'), 'dev');
    assert.equal(defaultTarget(['origin/develop', 'main']), 'origin/develop');
    assert.equal(defaultTarget(['master', 'feature/x']), 'master');
    assert.equal(defaultTarget(['feature/x', 'feature/y']), 'feature/x');
    assert.equal(defaultTarget([]), undefined);
  });
});
