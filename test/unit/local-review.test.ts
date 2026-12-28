import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countStatus, defaultTarget, replaceLine, rowsOf } from '../../src/desktop/local-review.js';
import { goWith, refit, sameComment, together, withCode, withoutCode, type Gone } from '../../src/desktop/review-shared.js';
import { covers, fixFor, indented, reach, redoes } from '../../src/review/comment.js';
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
    // its last line has no line end: the fix has none, either
    assert.equal(replaceLine('a\r\nb', 2, 'b', 'B1\nB2'), 'a\r\nB1\r\nB2');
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
  it('a note, a head of several lines, a list: what goes further in under them', () => {
    // a first line that is only a note opens nothing: the others have their indentation
    for (const note of ['# at most (one', '// a, b or', '* the total:', '-- see', '<!-- a -->']) assert.equal(indented(`${note}\n    a = 1`, '    a = 2'), `    ${note}\n    a = 1`);
    assert.equal(indented('a = 1  # of (two\n    b = 2', '    a = 2'), '    a = 1  # of (two\n    b = 2');
    // … a pointer is no note
    assert.equal(indented('*p = add(\n    a, b);', '    *p = a;'), '    *p = add(\n        a, b);');
    // the head goes over two lines: what it holds would stand beside it
    assert.equal(indented('if (a and\n        b):\n    return 1', '    if a:'), '    if (a and\n            b):\n        return 1');
    // else: at the level of its if, and what it holds further in: they had it
    assert.equal(indented('if a:\n        b()\n    else:\n        c()', '    if x:'), '    if a:\n        b()\n    else:\n        c()');
    // YAML: what belongs to an item stands beside its first word
    assert.equal(indented('- name: build\n      run: make', '    - name: test'), '    - name: build\n      run: make');
    assert.equal(indented('- name: build\n  run: make', '    - name: test'), '    - name: build\n      run: make');
    assert.equal(indented('- a\n    - b', '    - c'), '    - a\n    - b');
    assert.equal(indented('- run: |\n    npm ci\n    npm test', '  - run: npm test'), '  - run: |\n      npm ci\n      npm test');
    assert.equal(indented('- project: x\n  file: y', '  - local: a.yml'), '  - project: x\n    file: y');
    assert.equal(indented('a: 1\n    b:\n    - c', '    a: 2'), '    a: 1\n    b:\n    - c');
    // … a key with its value opens nothing, one that a list or a text of several lines follows does; a list may stand at the level of its key
    assert.equal(indented('image: node:20\n  tag: x', '  image: node'), '  image: node:20\n  tag: x');
    assert.equal(indented('path: a/\n  tag: x', '  path: b'), '  path: a/\n  tag: x');
    assert.equal(indented('run: |\n  npm ci', '  run: npm ci'), '  run: |\n    npm ci');
    assert.equal(indented('args: [\n  a]', '  args: a'), '  args: [\n    a]');
    assert.equal(indented('steps:\n  - a\n  - b', '  steps: a'), '  steps:\n  - a\n  - b');
    // … a list of an item's key belongs to it; an item that ends with a sign is whole; a name for a value is none
    assert.equal(indented('- changes:\n    - src/**/*\n    - package.json', '    - changes: [src]'), '    - changes:\n        - src/**/*\n        - package.json');
    assert.equal(indented('- from:\n  - podSelector:\n      a: b', '  - from: []'), '  - from:\n    - podSelector:\n        a: b');
    assert.equal(indented('- rm -rf dist/*\n    - npm run build', '    - rm -r dist'), '    - rm -rf dist/*\n    - npm run build');
    assert.equal(indented('- if: $B =~ /^release/\n      when: manual', '    - if: $B'), '    - if: $B =~ /^release/\n      when: manual');
    assert.equal(indented('web: &web\n  build: .', '  web: {}'), '  web: &web\n    build: .');
    // a sentence ends with a point, a number, too
    assert.equal(indented('x = 1.\n    y = 2', '    x = 1'), '    x = 1.\n    y = 2');
    // lines that stand at the very left whatever is around them – the first of them, too
    assert.equal(indented('#ifdef A\n    b();\n#endif', '    b();'), '#ifdef A\n    b();\n#endif');
    assert.equal(indented('{{ if .a }}\n    b: 1\n{{ end }}', '    b: 1'), '{{ if .a }}\n    b: 1\n{{ end }}');
    assert.equal(indented('ifdef A\n\tb\nendif', '\tb'), 'ifdef A\n\tb\nendif');
    assert.equal(indented('ifeq ($(CC),gcc)\n\t@a\nelse ifeq ($(CC),clang)\n\t@b\nelse # other\n\t@c\nendif  # CC', '\t@d'), 'ifeq ($(CC),gcc)\n\t@a\nelse ifeq ($(CC),clang)\n\t@b\nelse # other\n\t@c\nendif  # CC');
    assert.equal(indented('<% if a %>\n  host: <%= a %>\n<% end %>', '  host: b'), '<% if a %>\n  host: <%= a %>\n<% end %>');
    assert.equal(indented('<%= a %>\n  b', '  c'), '  <%= a %>\n  b');
    // … a tag that is closed holds nothing further, an open one does
    for (const tag of ['<br/>', '<p>a</p>', '</div>', '<img src="a">', '<?php a() ?>']) assert.equal(indented(`${tag}\n    <i>b</i>`, '    <b>'), `    ${tag}\n    <i>b</i>`);
    for (const head of ['<div class="a">', 'x.map((a) =>', 'x.forEach(a ->']) assert.equal(indented(`${head}\n    b`, '    <b>'), `    ${head}\n        b`);
    assert.equal(indented('{{ a }}\nb', '    c'), '    {{ a }}\n    b', 'not when the others have lost it');
    // a note above a line at the head's level
    assert.equal(indented('if a:\n        x = 1\n        # todo:\n    x = 2', '    if b:'), '    if a:\n        x = 1\n        # todo:\n    x = 2');
    // // is a division in Python, an address has one, a note in C ends with it
    assert.equal(indented('if n // 2 == 0:\n    n = 1', '    if n:'), '    if n // 2 == 0:\n        n = 1');
    assert.equal(indented('url = "https://x"\n    timeout = 5', '    url = ""'), '    url = "https://x"\n    timeout = 5');
    assert.equal(indented('if (a) { // when a is set\n    b();', '    if (c) {'), '    if (a) { // when a is set\n        b();');
  });
  it('the text of a heredoc and its end word stay at the left', () => {
    assert.equal(indented('cat > "$f" <<EOF\na: 1\nEOF\nchmod 600 "$f"', '    touch "$f"'), '    cat > "$f" <<EOF\na: 1\nEOF\n    chmod 600 "$f"');
    // … not in YAML, where it is a text of the file like any other
    assert.equal(indented('cat <<EOF > f\na: 1\nEOF', '      touch f', 'ci/a.yml'), '      cat <<EOF > f\n      a: 1\n      EOF');
    // (no heredoc: a shift, a stream)
    assert.equal(indented('x = a << b\ny = x', '    x = a'), '    x = a << b\n    y = x');
  });
  it('one that only moves its line stays as it is, and so does one for a line at the left', () => {
    for (const [fix, line] of [['    return total', '        return total'], ['        a();', '    a();'], ['\ta();', '    a();'], ['a();\n  b();', 'a();'], ['', '    a();'], ['\n', '    a();'], ['return total', '        return total'], ['a();\n', '    a();\r']]) assert.equal(indented(fix!, line!), fix);
    // (spaces at the end of the line are no indentation)
    assert.equal(indented('a();', '    a();   '), '    a();');
    assert.equal(indented('        a();', '    a();   '), '        a();');
  });
  it('one that stands further in or out than its line as a whole is moved by the difference', () => {
    // (as a model gave it on 2026-12-26: put in as it was, the file was no Python any more)
    assert.equal(indented('        import ast\n        return ast.literal_eval(data)', '    return eval(data)', 'a.py'), '    import ast\n    return ast.literal_eval(data)');
    assert.equal(indented('  if (a) {\r\n    b();\r\n\r\n  }', '      c();\r'), '      if (a) {\r\n        b();\r\n\r\n      }');
    assert.equal(indented('    import ast\n    x = 2', 'x = 1'), 'import ast\nx = 2');
    assert.equal(indented('      - name: build\n        run: make', '  - name: test'), '  - name: build\n    run: make');
    assert.equal(indented('      {{ if .a }}\n      b: 1\n      {{ end }}', '  b: 1'), '  {{ if .a }}\n  b: 1\n  {{ end }}');
    // tabs for spaces where the lines all begin alike
    assert.equal(indented('\ta();\n\tb();', '    c();'), '    a();\n    b();');
    assert.equal(indented('    @a\n    @b', '\t@c'), '\t@a\n\t@b');
    // … not what stands at the very left whatever is around it
    assert.equal(indented('        cat <<EOF\na: 1\n  b: 2\nEOF\n        c', '    d'), '    cat <<EOF\na: 1\n  b: 2\nEOF\n    c');
    assert.equal(indented('        a();\n#ifdef B\n        b();\n#endif', '    c();'), '    a();\n#ifdef B\n    b();\n#endif');
    // only its first line stands further in: the others are where they belong
    assert.equal(indented('        import ast\n    return 1', '    return 0'), '    import ast\n    return 1');
    // the first line has it already
    assert.equal(indented('    if a:\n        b()', '    c()'), '    if a:\n        b()');
  });
  it('… and it is not certain how far: the lines do not stand together, or have steps of tabs where the line has spaces', () => {
    for (const [fix, line] of [['        a()\n  b()', '    c()'], ['  a()\nb()', '    c()'], ['        if a:\n    b()', '    c()'], ['\tif a:\n\t\tb()', '    c()'], ['    if a:\n        b()', '\tc()']]) assert.equal(indented(fix!, line!), undefined, JSON.stringify(fix));
  });
});

describe('a suggestion takes the place of one line', () => {
  const file = ['def f(path):', '    con = connect(path)', '    cur = con.execute(q)', '    return cur.fetchone()[0]', '    return'];
  const at = (line: number) => ({ line, text: file[line - 1]! });
  const fix = (line: number, suggestion?: string, asked = line) => fixFor({ path: 'a.py', line: asked, severity: 'major', comment: 'x', suggestion }, at(line), (n) => file[line - 1 + n]);
  const without = (n: number) => ({ without: `it has line ${n} in it, which stays in the file` });
  it('one that does the work of the line below it once more is left out, and why is said: it would be done twice', () => {
    assert.deepEqual(fix(2, 'with connect(path) as con:\n    cur = con.execute(q)\n    return cur.fetchone()'), without(3));
    // the next line, wherever it is; one further down, in its place
    assert.deepEqual(fix(2, 'log(path)\r\ncheck(path)\r\ncur = con.execute(q)'), without(3));
    assert.deepEqual(fix(2, 'with connect(path) as con:\r\n    row = con.one(q2)\r\n    return cur.fetchone()[0]\r\n'), without(4));
    // … also when it gives the same thing another value
    assert.deepEqual(fix(2, 'con = connect(path)\ncur = con.execute(q2)'), without(3));
    // nothing but the lines below, as they are: they only show where it belongs
    assert.deepEqual(fix(4, 'return cur.fetchone()\nreturn'), { suggestion: '    return cur.fetchone()' });
    assert.deepEqual(fix(3, 'cur = con.execute(q, args)\n\nreturn cur.fetchone()[0]\nreturn'), without(4));
    // (with the line ends of Windows, one of them stayed at its end)
    assert.deepEqual(fix(4, 'return cur.fetchone()\r\nreturn'), { suggestion: '    return cur.fetchone()' });
    assert.deepEqual(fixFor({ path: 'a.yaml', line: 1, severity: 'major', comment: 'x', suggestion: 'cat <<A\nb\nA' }, { line: 1, text: '  cat b' }, () => undefined), { suggestion: '  cat <<A\n  b\n  A' });
  });
  it('… nor one that moves its line and the ones below: only the first would move', () => {
    const on = (path: string, lines: string[], line: number, suggestion: string) => fixFor({ path, line, severity: 'major', comment: 'x', suggestion }, { line, text: lines[line - 1]! }, (n) => lines[line - 1 + n]);
    // out of a loop, into a block, under another key
    const mean = ['    for x in xs:', '        total += x', '        avg = total / len(xs)', '        return avg'];
    for (const by of ['', '    ', '        ', '            ']) assert.deepEqual(on('a.py', mean, 3, `${by}avg = total / len(xs)\n${by}return avg`), without(4), JSON.stringify(by));
    assert.deepEqual(on('a.py', ['    with open(p) as f:', '        r = csv.reader(f)', '    head = next(r)', '    return'], 3, '        head = next(r)\n        return'), without(4));
    assert.deepEqual(on('a.yml', ['  test:', '    steps:', '      - run: npm ci', '        timeout-minutes: 10', '        continue-on-error: true'], 4, '    timeout-minutes: 10\n    continue-on-error: true'), without(5));
    // its line is made the head they go under, or is it no longer
    assert.deepEqual(on('a.yml', ['job:', '  resources: {}', '  cpu: 2'], 2, '  resources:\n    cpu: 2'), without(3));
    assert.deepEqual(on('a.yml', ['job:', '  resources:', '    cpu: 2'], 2, '  resources: {}\n  cpu: 2'), without(3));
  });
  it('… nor one that has the lines above its own in it: written for the whole block, the block would be there twice', () => {
    // (as a model gave it on 2026-12-27; Apply all left the loop in the file twice)
    const mean = ['def ortalama(degerler):', '    toplam = 0', '    for i in range(len(degerler)):', '        toplam += degerler[i]', '    return toplam / len(degerler)'];
    const on = (lines: string[], line: number, suggestion: string, path = 'a.py') => fixFor({ path, line, severity: 'major', comment: 'x', suggestion }, { line, text: lines[line - 1]! }, (n) => lines[line - 1 + n]);
    assert.deepEqual(on(mean, 5, 'if not degerler:\n    raise ValueError("bos")\n\ntoplam = 0\nfor i in range(len(degerler)):\n    toplam += degerler[i]\nreturn toplam / len(degerler)'), without(4));
    // it begins with all of them as they are, up to its line: they only show where it belongs, and are taken off it
    assert.deepEqual(on(['if a:', '    b()', 'else:', '    c()'], 4, 'else:\n    c(1)'), { suggestion: '    c(1)' });
    assert.deepEqual(on(['with open(p) as f:', '', '    data = f.read()'], 3, 'with open(p, "rb") as f:\n    data = f.read()'), without(1));
    assert.deepEqual(on(['with open(p) as f:', '', '    data = f.read()'], 3, 'with open(p) as f:\n    data = f.read(100)'), { suggestion: '    data = f.read(100)' });
    assert.deepEqual(on(['if (a) {', '  save(b);', '}', 'use(b);'], 4, 'if (a) {\n  save(b);\n}\nif (b) use(b);', 'a.js'), { suggestion: 'if (b) use(b);' });
    // … also under a head that goes on with what is above it: with the block in it twice, the file was no Python any more
    const load = ['def load(p):', '    try:', '        data = json.load(f)', '', '    except Exception:', '        return None'];
    for (const suggestion of ['    try:\n        data = json.load(f)\n    except ValueError:', 'try:\n    data = json.load(f)\nexcept ValueError:', '        data = json.load(f)\n    except ValueError:\n        return None']) assert.deepEqual(on(load, 5, suggestion), { suggestion: '    except ValueError:' }, suggestion);
    assert.deepEqual(on(['begin', '  JSON.parse(s)', 'rescue StandardError'], 3, 'begin\n  JSON.parse(s)\nrescue JSON::ParserError', 'a.rb'), { suggestion: 'rescue JSON::ParserError' });
    assert.deepEqual(on(['if x:', '    if a:', '        b()', '    c()'], 3, 'if a:\n    b(1)\nelse:\n    d(b)'), { suggestion: '        b(1)\n    else:\n        d(b)' });
    // … also when its line only goes further in under them – but a bracket in front of it is one that the file lacks
    assert.deepEqual(on(['for x in xs:', 'total += x'], 2, 'for x in xs:\n    total += x'), { suggestion: '    total += x' });
    assert.match(on(['  if (x) {', '    for (const y of x) {', '      go(y);', '    }', '  return 1;'], 5, '  }\n  return 1;', 'a.js').without ?? '', /^it does not open and close the same brackets as line 5/);
    // … not when one of them is changed: the block is weighed as a whole
    assert.deepEqual(on(load, 5, 'try:\n    data = json.loads(f.read())\nexcept ValueError:'), without(2));
    assert.deepEqual(on(load, 5, 'log(p)\ntry:\n    data = json.load(f)\nexcept ValueError:'), without(3));
    assert.match(on(load, 5, 'try:\n    data = {}\n    read(data)\nexcept Exception as e:').without ?? '', /^it has line 2 in it/);
    assert.match(on(load, 5, 'log(p)\nexcept Exception as e:').without ?? '', /^it is no Python in place of line 5/);
    // no fix is left out for what may well stand there twice: a way out, the line itself, a bracket – nor for lines that are not known
    const twice = ['if (!a) {', '  return null;', '}', 'b = f(a);'];
    assert.deepEqual(on(twice, 4, 'b = f(a);\nif (!b) {\n  return null;\n}', 'a.js'), { suggestion: 'b = f(a);\nif (!b) {\n  return null;\n}' });
    assert.deepEqual(on(['step(a)', 'step(a)'], 2, 'step(a)\nstep(b)'), { suggestion: 'step(a)\nstep(b)' });
    assert.deepEqual(fixFor({ path: 'a.py', line: 5, severity: 'major', comment: 'x', suggestion: 'toplam += 1\nreturn toplam / n' }, { line: 5, text: '    return toplam / n' }, () => undefined), { suggestion: '    toplam += 1\n    return toplam / n' });
  });
  it('… also when it has them changed in part; what only looks like them is no block written twice', () => {
    const on = (path: string, lines: string[], line: number, suggestion: string) => fixFor({ path, line, severity: 'major', comment: 'x', suggestion }, { line, text: lines[line - 1]! }, (n) => lines[line - 1 + n]);
    const taken = (path: string, lines: string[], line: number, suggestion: string) => assert.deepEqual(on(path, lines, line, suggestion), { suggestion }, suggestion);
    const mean = ['def mean(v):', '    total = 0', '    for x in v:', '        total += x', '    return total / len(v)'];
    assert.deepEqual(on('a.py', mean, 5, '    total = 0\n    for x in v:\n        total += float(x)\n    return total / len(v)'), without(3));
    // (what it makes of its own line cannot be told: the block begins the fix)
    assert.deepEqual(on('a.py', [...mean.slice(0, 4), '    return None'], 5, '    total = 0\n    for x in v:\n        total += float(x)\n    return total / len(v)').suggestion, undefined);
    assert.deepEqual(on('a.js', ['x = f(1);', 'x = g(x);'], 2, 'x = f(1);\nx = h(x);'), { suggestion: 'x = h(x);' });
    assert.deepEqual(on('a.js', ['if (!a) {', '  return null;', '}', 'b = f(a);'], 4, 'if (!a) {\n  return null;\n}\nb = f(a, 1);'), { suggestion: 'b = f(a, 1);' });
    // a line of it changed, the head of the block or what it asks with; two things of one name; the head is not known
    assert.deepEqual(on('a.py', ['        a = f(row)', '        use(a, row)', '    return out'], 3, '    for row in rows or []:\n        a = f(row)\n        use(a, row)\n    return out'), without(2));
    assert.deepEqual(on('a.py', mean, 5, '    for x in v or []:\n        total += x\n    return total / len(v)'), without(4));
    assert.deepEqual(on('a.py', ['def f(rows):', '    out = []', '    n = len(rows)', '    for i in range(n):'], 4, '    out: list = []\n    n = len(rows)\n    for row in rows:'), without(3));
    assert.deepEqual(on('a.js', ['const q = "select * from t where id = " + id;', 'const rows = await db.query(q);'], 2, 'const q = "select * from t where id = ?";\nconst rows = await db.query(q, [id]);'), without(1));
    // the head of its own line, also with a note between them; a key
    assert.deepEqual(on('a.py', ['for u in users:', '    # one mail each', '    send(u)'], 3, 'for u in users:\n    send(u.mail)'), without(1));
    assert.deepEqual(on('a.yml', ['job:', '  timeout: 10', '  retries: 3'], 3, '  timeout: 20\n  retries: 5'), without(2));
    // one more like the line above is no line that was changed: a route, an argument, a value for the query, a filter, an item
    taken('a.js', ["router.get('/users', listUsers);", "router.get('/users/:id', getUser);"], 2, "router.get('/users/me', getMe);\nrouter.get('/users/:id', getUser);");
    taken('a.py', ['p.add_argument("--host", type=str, default="localhost", help="host to bind")', 'p.add_argument("--debug", action="store_true")'], 2, 'p.add_argument("--port", type=int, default=8080, help="port to bind")\np.add_argument("--debug", action="store_true")');
    taken('A.java', ['    ps.setString(1, user.getName());', '    ps.executeUpdate();'], 2, '    ps.setString(2, user.getMail());\n    ps.executeUpdate();');
    taken('a.py', ['    query = query.filter(User.active == True)', '    return query.all()'], 2, '    query = query.filter(User.deleted == False)\n    return query.all()');
    taken('a.yml', ['  - uses: actions/checkout@v4', '  - run: npm ci'], 2, '  - uses: actions/setup-node@v4\n  - run: npm ci');
    // … a check, in the block or after it, also when no more is known of the file; a loop over something else
    taken('a.js', ['  if (order.items) {', '    total += order.items.length;'], 2, '    if (order.items.length > 0) {\n      total += order.items.length;\n    }');
    taken('a.js', ['  if (!req.body.user.name) {', '    errors.push("x");', '  }', '  save(req.body);'], 4, '  if (!req.body.user.mail) {\n    errors.push("x");\n  }\n  save(req.body);');
    taken('a.js', ['for (const x of a.items) {', '  n++;', '}', 'return n;'], 4, 'for (const x of b.items) {\n  n++;\n}\nreturn n;');
    // after its own line: the check of what the line gives, as it stands above for another one; one more of the same kind
    taken('a.go', ['\ta, err := open()', '\tif err != nil {', '\t\treturn nil, err', '\t}', '\tb, _ := parse(a)'], 5, '\tb, err := parse(a)\n\tif err != nil {\n\t\treturn nil, err\n\t}');
    taken('a.c', ['    if (!buf)', '        return -1;', '    n = read(fd, buf, len);'], 3, '    n = read(fd, buf, len);\n    if (n < 0)\n        return -1;');
    taken('a.c', ['    if (!buf)', '        goto out;', '    n = read(fd, buf, len);'], 3, '    n = read(fd, buf, len);\n    if (n < 0)\n        goto out;');
    taken('a.js', ['  if (!a) {', '    return res.status(404).end();', '  }', '  const b = await B.find(a.b);'], 4, '  const b = await B.find(a.b);\n  if (!b) {\n    return res.status(404).end();\n  }');
    taken('A.java', ['    if (a == null) {', '      return Optional.empty();', '    }', '    B b = repo.find(a);'], 4, '    B b = repo.find(a);\n    if (b == null) {\n      return Optional.empty();\n    }');
    taken('A.java', ['    @Column(nullable = false)', '    private String name;'], 2, '    private String name;\n    @Column(nullable = false)\n    private String phone;');
    // before it: the value of another key, the way out of another check, the check of another call, a line that is needed once more
    taken('a.yaml', ['props:', '  name:', '    type: string', '  age:'], 4, '  mail:\n    type: string\n  age:');
    taken('a.go', ['\tif a == nil {', '\t\treturn nil, err', '\t}', '\tuse(b)'], 4, '\tif b == nil {\n\t\treturn nil, err\n\t}\n\tuse(b)');
    taken('a.go', ['\ta, err := open()', '\tif err != nil {', '\t\treturn nil, err', '\t}', '\tuse(a)'], 5, '\terr = a.check()\n\tif err != nil {\n\t\treturn nil, err\n\t}\n\tuse(a)');
    taken('A.java', ['    @Column(nullable = false)', '    private String name;', '    private String mail;'], 3, '    @Column(nullable = false)\n    private String mail;');
    taken('A.java', ['    @NotNull(message = "required")', '    @Size(max = 255)', '    private String name;', '    private String mail;'], 4, '    @NotNull(message = "required")\n    @Size(max = 255)\n    private String mail;');
    taken('a.go', ['\ts.mu.Lock()', '\ts.a = 1', '\ts.mu.Unlock()', '\ts.b = s.c + 2'], 4, '\ts.mu.Lock()\n\tc := s.c\n\ts.b = c + 2\n\ts.mu.Unlock()');
    taken('a.html', ['<div class="row">', '  <input type="text" name="a">', '</div>', '<input type="text" name="b">'], 4, '<div class="row">\n  <input type="text" name="b">\n</div>');
    taken('a.js', ['if (user) {', '  send(user);'], 2, '  if (user.mail) {\n    send(user);\n  }');
    // (all of what is above it, as it is, is only context: the rest is weighed as any other)
    assert.deepEqual(on('A.java', ['    @Column(nullable = false)', '    private String mail;'], 2, '    @Column(nullable = false)\n    private String mail = "";'), { suggestion: '    private String mail = "";' });
  });
  it('… and no other: a line that may well stand there twice, one that is not below it, the lines that are not known', () => {
    assert.deepEqual(fix(2, 'con = connect(1)\nreturn cur.fetchone()[0]'), { suggestion: '    con = connect(1)\n    return cur.fetchone()[0]' });
    assert.deepEqual(fix(4, 'if a: b()\nreturn\nc()'), { suggestion: '    if a: b()\n    return\n    c()' });
    assert.deepEqual(fix(5, 'a.b()\nreturn c.d()'), { suggestion: '    a.b()\n    return c.d()' });
    // a check that the file has further down once more
    const go = ['a, err := f()', 'b, err := g()', 'if err != nil {', '\treturn err', '}'];
    const check = 'a, err := f()\nif err != nil {\n\treturn err\n}';
    assert.deepEqual(fixFor({ path: 'a.go', line: 1, severity: 'major', comment: 'x', suggestion: check }, { line: 1, text: go[0]! }, (n) => go[n]), { suggestion: check });
    // … a call with its check before the line, which is changed; a check of its own before the one that follows
    const req = 'req, err := newRequest(ctx)\nif err != nil {\n\treturn err\n}\nresp, err := do(req)';
    assert.deepEqual(fixFor({ path: 'a.go', line: 1, severity: 'major', comment: 'x', suggestion: req }, { line: 1, text: 'resp, err := get(url)' }, (n) => ['', 'if err != nil {', '\treturn err', '}'][n]), { suggestion: req });
    const valid = 'log(x)\nif err := validate(x); err != nil {\n\treturn err\n}';
    assert.deepEqual(fixFor({ path: 'a.go', line: 1, severity: 'major', comment: 'x', suggestion: valid }, { line: 1, text: 'log(x)' }, (n) => ['', 'if err := save(x); err != nil {', '\treturn err', '}'][n]), { suggestion: valid });
    // … but one that gives its own thing a value twice, or does the next line's work with it, is none of these
    assert.deepEqual(fixFor({ path: 'a.py', line: 1, severity: 'major', comment: 'x', suggestion: 'n = f(a)\nm = g(n)\nn = h(m)' }, { line: 1, text: 'n = f()' }, (k) => ['', 'm = g(n)'][k]), without(2));
    assert.deepEqual(fixFor({ path: 'a.py', line: 1, severity: 'major', comment: 'x', suggestion: 'log()\nn = g(1)' }, { line: 1, text: 'n = f()' }, (k) => ['', 'n = g()'][k]), without(2));
    // the same name on both: the line it is for gives that one its value, too
    const js = ['let n = 1;', 'n = f(n);'];
    assert.deepEqual(fixFor({ path: 'a.js', line: 1, severity: 'major', comment: 'x', suggestion: 'let n = 2;\nn = g();' }, { line: 1, text: js[0]! }, (k) => js[k]), { suggestion: 'let n = 2;\nn = g();' });
  });
  it('does the work of a line: has it, gives the same thing a value, or is much the same line', () => {
    const redo = (l: string, line: string, own = 'x()') => redoes(`${own}\n${l}`, line);
    assert.equal(redo('  a.b()', 'a.b()'), true);
    assert.equal(redo('}', '}'), false);
    for (const [a, b] of [['max = 1', 'max = f(2)'], ['const max: number = 1;', 'const max = 2;'], ['b, err := f()', 'b, err := g(1)'], ['this.a[0] = 1', 'this.a[0] = 2'], ['std::string b = f(a);', 'std::string b = trim(a);'], ['let n: Map<a::b> = f()', 'n = 1']]) assert.equal(redo(a!, b!), true, a);
    for (const [a, b] of [['max == 1', 'max == 2'], ['if (max = f()) {', 'if (max = g()) {'], ['max = 1', 'min = 1'], ['max => 1', 'max => 2'], ['f("a = 1")', 'f("a = 2")'], ['<a href="1">', '<a href="2">'], ['max += 1', 'max -= 2'], ['std::string a = "1";', 'std::string b = "2";'], ['- run: CI=true npm ci', '- run: NODE_ENV=test npm run build'], ['COPY --from=build /a/x.json ./', 'COPY --from=build /b/dist ./dist']]) assert.equal(redo(a!, b!), false, a);
    assert.equal(redo('max = 1', 'max = 2', 'max = 3'), false);
    assert.equal(redo('return row.fetch(name, id)', 'return row.fetch(name)'), true);
    for (const [a, b] of [['return row.fetch(name, id)', 'return col.find(id)'], ['return row.fetch(name, id)', 'if (row && name) return [row, name, other, more]'], ['return d;', 'return d']]) assert.equal(redo(a!, b!), false, a);
    assert.equal(redoes('return row.fetch(name)', 'return row.fetch(name)'), false, 'its first line is the one it is for');
  });
  it('… and of a finding on it: of the line, or of its fix – a way out they share does not count', () => {
    assert.equal(covers('rows = q(a, b)\nres.json(rows);', { text: 'res.send(rows);', suggestion: 'res.json(rows);' }), true);
    assert.equal(covers('rows = q(a, b)\nres.json(rows);', { text: 'res.send(rows);' }), false);
    assert.equal(covers('rows = q(a, b)\nres.json(rows);', { text: 'res.json(rows);', suggestion: 'x();' }), true);
    assert.equal(covers('if a is None:\n    return None', { text: 'c = b.d', suggestion: 'if b is None:\n    return None\nc = b.d' }), false);
  });
  it('a very long line below it, or its own (a packed file) takes no time', () => {
    const long = `${'a'.repeat(200_000)};`;
    const t = performance.now();
    assert.deepEqual(fixFor({ path: 'a.js', line: 1, severity: 'major', comment: 'x', suggestion: 'a(1);\nc();' }, { line: 1, text: 'a();' }, () => long), { suggestion: 'a(1);\nc();' });
    assert.equal(redoes('b();\nc();', long), false);
    assert.ok(performance.now() - t < 2000);
    // (looked at sign by sign: some tenths of a second, not minutes)
    for (const own of [long, `a(${'b,"c",'.repeat(30_000)}d);`, `${'('.repeat(50_000)}${')'.repeat(50_000)}`, `if (${'a && '.repeat(40_000)}b) {`]) fixFor({ path: 'a.js', line: 1, severity: 'major', comment: 'x', suggestion: `${own}\n${own.replace('a', 'b')}` }, { line: 1, text: `${own} ` }, () => long);
    assert.ok(performance.now() - t < 30_000);
  });
  const put = (path: string, text: string, suggestion: string) => fixFor({ path, line: 7, severity: 'major', comment: 'x', suggestion }, { line: 7, text }, () => undefined);
  it('one that is its line as it is, or that without its indentation, is left out: it changes nothing, or breaks the file', () => {
    // (as a model gave them on 2026-12-27, three times)
    assert.deepEqual(put('a.py', '    return json.loads(veri)', 'return json.loads(veri)'), { without: 'it is line 7 as it is already: return json.loads(veri) – give the same comment once more, with that line as it should be in the suggestion, or with none' });
    for (const [text, fix] of [['    return a', '    return a'], ['return a', 'return a\n'], ['\treturn a\r', 'return a'], ['    a = 1', 'a = 1\r\n']]) assert.match(put('a.py', text!, fix!).without ?? 'taken', /^it is line 7 as it is already: /, JSON.stringify(fix));
    // moving it is a fix, and so is what is only taken away at its end; an empty line goes away
    for (const [text, fix] of [['        return a', '    return a'], ['    a();', '        a();'], ['    a();   ', '    a();'], ['\ta();', '    a();'], ['   ', '']]) assert.deepEqual(put('a.js', text!, fix!), fix ? { suggestion: fix } : {}, JSON.stringify(fix));
  });
  it('one that only adds lines is left out: its line would be gone – and the reviewer is told to repeat it', () => {
    // (as a model gave them on 2026-12-26: the return and the load were gone)
    assert.deepEqual(put('a.py', '    return cur.fetchone()[0]', 'con.close()'), { without: 'it takes the place of line 7, and too little of that line is in it: return cur.fetchone()[0] – if that line is to stay, give the same comment once more, with it in the suggestion, too, changed or as it is' });
    assert.match(put('a.py', '        self.store[key] = self.load(key)', 'if len(self.store) > 100:\n    self.store.clear()').without ?? '', /^it takes the place of line 7, /);
    for (const [path, line, fix] of [
      // a check before a way out: it does not always leave
      ['a.py', '    return a / b', '    if not b:\n        return 0'],
      ['a.js', '  return a / b;', 'if (!b) return 0;'],
      ['a.js', '  return a / b;', 'for (const x of a) {\n  if (!x) {\n    log(x);\n    return 0;\n  }\n}'],
      ['a.py', '        raise', 'log("failed")'],
      // … before a value, which is only asked for
      ['a.py', '    path = cfg.path', 'if cfg.path is None:\n    raise ValueError("no path")'],
      ['a.js', '  const path = cfg.path;', 'if (!cfg.path) throw new Error("no path");'],
      ['a.js', '  save(user);', 'if (!user) return;'],
      ['a.go', '\tf, err := os.Open(name)', 'defer f.Close()'],
      ['a.js', '  let count = 0;', 'let total = 0;'],
      ['a.py', '    n += len(x)', 'log(n)'],
      // … a value that it only gets under a condition; a check of what the line uses
      ['a.py', '    mean = sum(xs) / len(xs)', '    if not xs:\n        mean = 0'],
      ['a.cpp', '  int avg = total / n;', '  if (n == 0) {\n    avg = 0;\n  }'],
      ['a.cpp', '  use(items[index]);', '  assert(index < items.size());'],
      // a note, a text or another import only
      ['a.js', 'function save(user) {', '/** Saves the user. */'],
      ['A.java', '  int sum(int a) { return a; }', '  int twice(int b) { return 2 * b; }'],
      ['a.c', '#include <stdio.h>', '#include <string.h>'],
      ['a.py', 'import os', 'import ast'],
      ['A.java', 'import java.util.List;', 'import java.util.Map;'],
      ['a.ts', "import type { A } from './a.js';", "import type { B } from './a.js';"],
      ['a.c', '#include "lib/a.h"', '#include "lib/b.h"'],
      ['a.yml', '      - run: npm test', '      - run: npm ci'],
      ['a.yml', '      - uses: actions/checkout@v4', '      - uses: actions/setup-node@v4'],
      ['a.yml', '  image: node:22', 'timeout-minutes: 10'],
      ['a.css', '  outline: none;', 'border: 1px solid red;'],
      ['a.md', 'Run `npm test` before you push.', 'The tests need Node 22.'],
      ['a.md', '# Install', 'Kurultay needs git.'],
    ]) assert.match(put(path!, line!, fix!).without ?? 'taken', /^it (takes the place of line 7, and too little|does not open and close)/, fix);
  });
  it('… one that does the work of its line another way is taken', () => {
    for (const [path, line, fix] of [
      ['a.py', '    return cur.fetchone()[0]', '    try:\n        return cur.fetchone()[0]\n    finally:\n        con.close()'],
      ['a.py', '    return cur.fetchone()[0]', '    row = cur.fetchone()\n    return row[0] if row else None'],
      ['a.py', '    return a / b', '    if b:\n        return a / b\n    else:\n        return 0'],
      ['a.js', '  return total;', '  if (!total) {\n    return 0;\n  } else {\n    return round(sum);\n  }'],
      ['a.js', '  return a;', '  throw new Error("not here");'],
      ['a.c', 'long v7;', 'short v7;'],
      ['a.py', '        self.store[key] = self.load(key)', '        if len(self.store) > 100:\n            self.store.clear()\n        self.store[key] = self.load(key)'],
      ['a.py', '    f = open(path)', '    with open(path) as f:\n        data = f.read()'],
      ['a.py', '    n += len(x)', '    n = n + size(x)'],
      ['a.js', '  const data = JSON.parse(text);', '  const parsed = JSON.parse(text);'],
      ['a.js', '  items.forEach(async (i) => { await save(i); });', '  for (const i of items) await save(i);'],
      ['a.js', '  save(user);', '  if (user) save(user);'],
      ['a.js', '  save(user);', '  if (user) {\n    save(user, true);\n  }'],
      ['a.js', '  if (a == b) {', '  if (a === b) {'],
      ['a.py', '    for i in range(len(v)):', '    for x in items:'],
      ['a.py', '    except:', '    except ValueError:'],
      ['a.py', '    def stls(self, keyfile=None, certfile=None):', '    def stls(self, context=None):'],
      ['A.java', '  String ad() { return "Odeme"; }', '  String ad() { return "Ödeme"; }'],
      ['a.py', '        pass', '        log.exception("failed")'],
      ['a.py', '    n = parse(x)', '    if x:\n        n = read(x)\n    else:\n        n = 0'],
      ['a.py', '    assert x', '    assert x, "no x"'],
      ['a.py', 'from os.path import join, basename', 'from os.path import join'],
      ['a.ts', "import { a } from './x.js';", "import { a } from './y.js';"],
      ['A.java', 'import java.util.*;', 'import java.util.List;'],
      ['a.yml', '  image: node', '  image: python:3'],
      ['a.yml', '      - uses: actions/checkout@v3', '      - uses: actions/checkout@v4'],
      ['a.json', '  "version": "1.0.0",', '  "version": "2.4.1",'],
      ['a.go', '\tf, _ := os.Open(name)', '\tf, err := os.Open(name)\n\tif err != nil {\n\t\treturn err\n\t}'],
      ['a.html', '<img src="a.png">', '<img src="a.png" alt="The plan">'],
      // nothing is lost with a note or an empty line
      ['a.py', '    # todo: close it', '    con.close()'],
      ['a.js', '  // todo: close it', '  con.close();'],
      ['a.js', '', 'con.close();'],
      ['a.md', '# Instalation of the server', '# Installation of the server'],
      ['a.md', 'Wrong line', 'Right line'],
      ['a.md', '---', 'More of it.'],
    ]) assert.deepEqual(put(path!, line!, fix!), { suggestion: fix }, fix);
  });
  it('one that does not open and close what its line does is left out: the lines around it would not fit', () => {
    for (const [path, line, fix] of [['a.js', '  if (a) {', '  if (a && b) c();'], ['a.js', '}', 'con.close();'], ['a.js', '  run(a,', '  run(a, b);'], ['a.js', '  run(a);', '  run(a).then(() => {']]) assert.match(put(path!, line!, fix!).without ?? 'taken', /^it does not open and close the same brackets as line 7, /, fix);
    // (a bracket of a text or of a note is none; a // in Python is a division, in an address no note)
    for (const [path, line, fix] of [['a.js', '  log(a);', '  log(a, ":(");'], ['a.js', '  log(a);', '  log(a); // (both'], ['a.js', '  } else {', '  } else if (a) {\n    b();\n  } else {'], ['a.py', '    n = (a // 2)', '    n = (a // (2 + b))'], ['a.py', '    a = b  # (one', '    a = b + 1'], ['a.js', '  get("https://x", a);', '  get("https://y", a, 1);']]) assert.deepEqual(put(path!, line!, fix!), { suggestion: fix }, fix);
  });
  it('one that is no Python in place of its line is left out: a head that holds nothing, a line further in under none', () => {
    for (const [line, fix] of [
      ['    con = connect(path)', '    with connect(path) as con:'],
      ['    def average(values):', '    """The average of the values."""'],
      ['    if key in store:', '    key = store.get(key)'],
      ['    a = b(c)', '    a = b\n        a = b(c, d)'],
      ['    a = b(c)', '    if c:\n    a = b(c, d)'],
      ['    a = b(c)', '    if c:\n        a = b(c)\n      d()'],
      ['    a = b(c)', '    if c:\n\t\ta = b(c)'],
      ['    a = b(c)', '    try:\n        a = b(c)'],
      ['    for c in cs:', '    for c in cs:\n        if c:'],
    ]) assert.match(put('a.py', line!, fix!).without ?? 'taken', /^it is no Python in place of line 7, which begins with 4 spaces: /, fix);
    for (const [line, fix] of [
      ['    def get(self, key, store={}):', '    def get(self, key, store=None):\n        if store is None:\n            store = {}'],
      ['    with open(path) as f:', '    with open(\n            path,\n            encoding="utf-8") as f:'],
      ['    if a', '    if a:'],
      ['    a = b(c)', '    try:\n        a = b(c)\n    except E:\n        a = 0'],
      ['    try:', '    a = 0\n    try:'],
      ['    a = b(c)', '    a = {\n        "b": b(c),\n    }'],
      ['    a = b(c)', '    a = """\n  b:\n        c\n"""'],
      ['    a = b(c)', '    a = b(c) + \\\n        d'],
      ['        a = b(c)', '        a = b(c)\n    d()'],
      ['            size=None):', '            size=None,\n            most=9):'],
      ['    "a",', '    "a"\n      "b",'],
    ]) assert.deepEqual(put('a.py', line!, fix!), { suggestion: fix }, fix);
  });
  it('how far its lines go in is not certain: said with what the line begins with', () => {
    assert.match(put('a.py', '\treturn a', '    if a:\n        return a\n    return b').without ?? '', /^line 7 begins with 1 tab, and it is not clear how far in its lines belong there – give the same comment once more, with the suggestion as it is to stand in the file$/);
    assert.match(put('a.py', 'b = a', 'b = a\n  c()').without ?? 'taken', /^it is no Python in place of line 7, which begins with no space/);
  });
  /** … with the file it is for: the line that begins with `>` is the one */
  const inFile = (path: string, marked: string, suggestion: string) => {
    const lines = marked.split('\n');
    const i = lines.findIndex((l) => l.startsWith('>'));
    lines[i] = lines[i]!.slice(1);
    return fixFor({ path, line: i + 1, severity: 'major', comment: 'x', suggestion }, { line: i + 1, text: lines[i]! }, () => undefined, lines.join('\n'));
  };
  it('one that takes a name away which a line below still uses is left out: applied, that line fails', () => {
    const best = '>def best(rows, found=[]):\n    """The best rows (found)."""\n    for r in rows:\n        if r["ber"] < 1e-3:\n            found.append(r)\n    return found';
    // (as a model gave them on 2026-12-27, one in each of two reviews)
    assert.deepEqual(inFile('a.py', best, 'def best(rows):'), { without: 'with it found is gone, and line 5, which stays in the file, needs it: found.append(r) – give the same comment once more, with a suggestion that line 5 still works with (it may have several lines), or with none' });
    assert.deepEqual(inFile('a.py', best, 'def best(rows, found=None):'), { without: 'with it found may be empty, and line 5, which stays in the file, needs it: found.append(r) – give the same comment once more, with a suggestion that line 5 still works with (it may have several lines), or with none' });
    for (const [path, marked, fix, line] of [
      ['a.py', '>def best(rows, found=[]):\n    for r in found:\n        print(r)', 'def best(rows, found: list | None = None):', 2],
      ['a.py', 'class A:\n>    async def get(self, key: str, *, store: dict = {}) -> str:\n        return store[key]', '    async def get(self, key: str) -> str:', 3],
      // the head over several lines, its brackets closed further down
      ['a.py', 'def best(\n    rows: list,\n>    found: list = [],\n) -> list:\n    for r in rows:\n        found.append(r)\n    return found', '    found: list = None,', 6],
      // what a loop, a block or a value gives
      ['a.py', '>for i in range(len(rows)):\n    print(rows[i])', 'for row in rows:', 2],
      ['a.py', '>with open(path) as f:\n    data = f.read()', 'with open(path) as src:', 2],
      ['a.py', 'def f():\n>    con = connect(path)\n    cur = 1\n    return con.execute(q)', '    connection = connect(path)', 4],
      ['a.js', '>  const data = JSON.parse(text);\n  log(1);\n  return data.x;', '  const parsed = JSON.parse(text);', 3],
      ['a.ts', '>  const { data, error } = await load(id);\n  if (error) throw error;\n  return data;', '  const { data } = await load(id);', 2],
      ['a.ts', '>export async function sum(items: Item[], start = 0): Promise<number> {\n  return items.reduce((a, b) => a + b, start);\n}', 'export async function sum(items: Item[]): Promise<number> {', 2],
      ['a.ts', '>rows.map((row, i) => {\n  return row.x + i;\n});', 'rows.map((row) => {', 2],
      ['A.java', 'class A {\n>  int sum(List<Integer> xs, final int start) {\n    int s = start;\n  }\n}', '  int sum(List<Integer> xs) {', 3],
      ['a.cpp', '>int get(const std::vector<int>& v, size_t at) {\n  return v[at];\n}', 'int get(const std::vector<int>& v) {', 2],
      ['a.go', '>func (s *Server) Get(w http.ResponseWriter, r *http.Request) (int, error) {\n\tlog(r.URL)\n}', 'func (s *Server) Get(w http.ResponseWriter, req *http.Request) (int, error) {', 2],
      ['A.java', '    } catch (IOException e) {\n>    } catch (SQLException e) {\n      log(e);\n    }', '    } catch (SQLException error) {', 3],
      // its own name, which the file calls
      ['a.py', '>def parseLog(path, mode, size):\n    return 1\n\nprint(parseLog("a", 1, 2))', 'def parse_log(path, mode, size):', 4],
      ['a.py', 'class A:\n>    def parseLog(self, path, mode):\n        return 1\n    def b(self):\n        return self.parseLog(1, 2)', '    def parse_log(self, path, mode):', 5],
      ['a.c', 'static int\n>count(int a, int b)\n{\n  return a;\n}\nint all(void)\n{\n  return count(1, 2);\n}', 'counted(int a, int b)', 8],
      // nothing in it, whatever its type is, and whatever cannot work with that
      ['a.py', '>def add(item, seen: Dict[str, int] = {}) -> int:\n    return seen[item]', 'def add(item, seen: Optional[Dict[str, int]] = None) -> int:', 2],
      ['a.py', '>def add(item, seen: dict[str, int] = {}):\n    if item in seen:\n        return', 'def add(item, seen: dict[str, int] | None = None):', 2],
      ['a.py', '>def f(xs: Callable[[int], str] = str):\n    return xs(1)', 'def f(xs: Callable[[int], str] | None = None):', 2],
      ['a.ts', '>function f(o: Record<string, string> = {}) {\n  return o.a;\n}', 'function f(o: Record<string, string> | undefined = undefined) {', 2],
      ['a.ts', '>function f(cb: (a: string) => void = noop) {\n  cb("a");\n}', 'function f(cb: ((a: string) => void) | null = null) {', 2],
      ['a.py', '>def f(rows=[]):\n    rows += [1]', 'def f(rows=None):', 2],
      ['a.py', '>def f(rows=[]):\n    return sorted(rows)', 'def f(rows=None):', 2],
      ['a.py', '>def f(opts={}):\n    return g(1, **opts)', 'def f(opts=None):', 2],
      // used in a text that takes values in, behind a division
      ['a.py', '>def greet(name, greeting="Hi"):\n    return f"{greeting} {name}"', 'def greet(name):', 2],
      ['A.cs', 'class A {\n>  void F(string name, int a) {\n    Log($"{a} {name}");\n  }\n}', '  void F(int a) {', 3],
      ['a.py', 'def f(a):\n    return g(a // 2)\n>def h(a, b):\n    return b', 'def h(a):', 4],
      // Python has no blocks for values: to the end of the method
      ['a.py', 'def f(p):\n    try:\n>        data = json.loads(p)\n    except ValueError:\n        return None\n    return data["x"]', '        parsed = json.loads(p)', 6],
      // brought in; a value whose call goes on below; a function that is a value; a name that is a key now
      ['a.py', '>import os, sys\n\nprint(os.environ["A"])', 'import sys', 3],
      ['a.py', '>import numpy as np\nx = np.zeros(3)', 'import numpy', 2],
      ['a.tsx', ">import { Card, Row } from './x.js';\nexport const A = () => <Row />;", "import { Card } from './x.js';", 2],
      ['a.py', '>    rows = db.query(sql, (1, 2),\n                    3)\n    return rows', '    result = db.query(sql, (1, 2),', 3],
      ['a.ts', '>export const load = async (id: string) => {\n  return db.get(id);\n};\nawait load("a");', 'export const loadItem = async (id: string) => {', 4],
      ['a.tsx', '>export const Card = ({ title, body }: Props) => (\n  <div>{title}{body}</div>\n);', 'export const Card = ({ body }: Props) => (', 2],
      ['a.ts', '>  const { data } = await load(id);\n  return data.x;', '  const { data: result } = await load(id);', 2],
      ['a.ts', 'class A {\n>  private async get<T>(path: string): Promise<T> {\n    return go(path);\n  }\n}', '  private async get<T>(url: string): Promise<T> {', 3],
      ['a.go', '>func (s *Server) Get(id int) error {\n\treturn s.db.Get(id)\n}', 'func (srv *Server) Get(id int) error {', 2],
      // names that are words of another language, or have letters of one
      ['a.py', '>for key, val in d.items():\n    print(key, val)', 'for key, value in d.items():', 2],
      ['a.py', '>def f(satır, değer):\n    return satır + değer', 'def f(satır):', 2],
    ] as const) assert.match(inFile(path, marked, fix).without ?? 'taken', new RegExp(`^with it \\S+ (is gone|may be empty), and line ${line}, `), `${marked}\n→ ${fix}`);
  });
  it('… one that no line below needs what is gone of, or that gives it another way, is taken', () => {
    for (const [path, marked, fix] of [
      ['a.py', '>def best(rows, found=[]):\n    found.append(1)', 'def best(rows, found=None):\n    if found is None:\n        found = []'],
      ['a.py', '>def best(rows, found=[]):\n    found.append(1)', 'def best(rows):\n    found = []'],
      ['a.py', '>def best(rows, found=[]):\n    found = found or []\n    found.append(1)', 'def best(rows, found=None):'],
      ['a.py', '>def best(rows, found=[]):\n    if found is None:\n        found = []\n    found.append(1)', 'def best(rows, found=None):'],
      ['a.py', '>def best(rows, found=[]):\n    if rows and not found:\n        return\n    found.append(1)', 'def best(rows, found=None):'],
      ['a.py', '>def best(rows, found=[]):\n    keep(rows, found)', 'def best(rows, found=None):'],
      ['a.py', '>def best(rows, found=[]):\n    found = as_list(found)\n    found.append(1)', 'def best(rows, found=None):'],
      ['a.py', '>def run(cb=print):\n    if callable(cb):\n        cb(1)', 'def run(cb=None):'],
      ['a.js', '>function f(items = []) {\n  if (!Array.isArray(items)) return [];\n  return items.map(g);\n}', 'function f(items = null) {'],
      ['a.php', '<?php\n>function f($a, $opts = []) {\n    if (isset($opts["x"])) return 1;\n}', 'function f($a, ?array $opts = null) {'],
      ['a.js', '>function f(opts = {}) {\n  return { ...D, ...opts };\n}', 'function f(opts = null) {'],
      ['a.js', 'function f(xs) {\n>  let best = xs[0];\n  for (const x of xs) {\n    if (best.n < x.n) stop();\n    best = x;\n  }\n}', '  let best = null;'],
      ['a.py', '>def best(rows, found=None):\n    found.append(1)', 'def best(rows: list, found=None):'],
      // not used, only in a text or a note, of another thing, the name of an argument or of a value
      ['a.py', '>def best(rows, found=[]):\n    # found is gone\n    """found"""\n    self.found = best(rows, found=1)\n    return {"found": 1}', 'def best(rows):'],
      ['a.ts', '>function f(a: A, found: B) {\n  return { found: 1, x: a.found };\n}', 'function f(a: A) {'],
      ['a.py', '>def fetch(url, timeout=5):\n    return get(\n        url,\n        timeout=TIMEOUT,\n    )', 'def fetch(url):'],
      ['a.ts', '>export function make(id: string, status: string) {\n  return {\n    id,\n    status: "new",\n  };\n}', 'export function make(id: string) {'],
      ['a.go', '>func New(addr string, debug bool) *Server {\n\treturn &Server{\n\t\tdebug: false,\n\t\taddr: addr,\n\t}\n}', 'func New(addr string) *Server {'],
      ['a.py', ">def f(name, a):\n    return f\"{a['name']} {{name}} {a:name}\"", 'def f(a):'],
      ['a.ts', ">import { a, b } from './x.js';\nuse(a.b, { b: 1 });", "import { a } from './x.js';"],
      ['a.py', '>def key(self, backend=None):\n    from x import (\n        backend as own,\n    )\n    return own.key(self)', 'def key(self):'],
      ['a.py', '>def f(satır, de):\n    değer = 1\n    return satır + değer', 'def f(satır):'],
      // an attribute, a tag, a word of a text
      ['a.html', '>  <a target="_blank" href="x">X</a>\n  <a href="y" target="_blank">Y</a>', '  <a href="x" rel="noopener">X</a>'],
      ['a.tsx', '>  <Row key={i} item={item} onPick={pick} />\n  <Row item={other} key="x" />', '  <Row item={item} onPick={pick} />'],
      ['a.tsx', '  <input\n>    value={x}\n    type="text"\n  />\n  <p>{value}</p>', '    defaultValue={x}'],
      ['a.jsx', '>const Card = ({ label, onClick }) => {\n  return <label title="x" onClick={onClick}>The label of it</label>;\n};', 'const Card = ({ onClick }) => {'],
      // a line below has its own of that name
      ['a.ts', '>  const err = check();\n  go().catch((err) => log(err));', '  check();'],
      ['a.py', '>def f(rows, row):\n    rows.sort(key=lambda row: row.at)\n    return [row.id for row in rows]', 'def f(rows):'],
      ['a.go', '>\t_, err := w.Write(b)\n\tif err := w.Close(); err != nil {\n\t\treturn err\n\t}', '\tw.Write(b)'],
      ['a.js', 'const x = 1;\n>if (xs.some((x) => x.ok)) {\n  use(x);\n}', 'if (xs.some((y) => y.ok)) {'],
      ['a.py', 'if a:\n>    data = load(1)\nelse:\n    data = 2\nprint(data)', '    result = load(1)'],
      ['a.py', 'def f(p):\n    if p:\n>        data = load(p)\n    return 1\n\ndef g(data):\n    return data', '        load(p)'],
      // a lifetime opens no text
      ['a.rs', '>pub fn boxed(f: Box<dyn Fn(u8) + Send>, n: usize) {\n    f(n as u8);\n}', "pub fn boxed(f: Box<dyn Fn(u8) + Send + 'static>, n: usize) {"],
      // of another method, or it gets its own value first
      ['a.py', '>def best(rows, found=[]):\n    return rows\n\ndef worst(rows, found):\n    return found', 'def best(rows):'],
      ['a.py', '>def best(rows, found=[]):\n    found = []\n    return found', 'def best(rows):'],
      ['a.py', '>for i in range(3):\n    a()\nfor i in range(4):\n    b(i)', 'for _ in range(3):'],
      ['a.js', 'function f() {\n>  const data = JSON.parse(text);\n  return 1;\n}\nfunction g(data) {\n  return data;\n}', '  const parsed = JSON.parse(text);'],
      // its type changes, or that of another one
      ['A.java', 'class A {\n>  int sum(String xs, int start) {\n    String s = xs;\n  }\n}', '  int sum(Object xs, int start) {'],
      ['a.go', '>func Get(a int) (int, error) {\n\tvar err error\n}', 'func Get(a int) int {'],
      // an argument of a call, a condition, a call with a block
      ['a.py', 'get(url,\n>    timeout=seconds,\n    headers=h)\nprint(timeout)', '    timeout_s=seconds,'],
      ['a.js', '>  if (a == b && ok) {\n    use(a, b);\n  }', '  if (a === ok) {'],
      ['a.js', '>describe(name, () => {\n  it(name, run);\n});', 'describe(title(name), () => {'],
      // another name, and no line of the file calls it; another class has one of that name
      ['a.py', '>def parseLog(path, mode, size):\n    return path', 'def parse_log(path, mode, size):'],
      ['a.js', 'class A {\n>  load(a, b, c) {\n    return a;\n  }\n}\nclass B {\n  load(a, b, c) {\n    return other.load(a);\n  }\n}', '  read(a, b, c) {'],
      // … or it is called for another one; it was there before, or is of a class
      ['a.py', 'class A:\n>    def stop(self, a, b):\n        return 1\nclass B:\n    def stop(self, a, b):\n        self.stop(1, 2)', '    def _stop(self, a, b):'],
      // … a function of that name is called, not the method
      ['a.py', 'class A:\n>    def open(self, path, mode):\n        self.f = open(path, mode)', '    def open_file(self, path, mode):'],
      ['a.ts', 'class A {\n>  async fetch(url: string, id: number) {\n    return fetch(url);\n  }\n}', '  async fetchItem(url: string, id: number) {'],
      ['a.go', '>func (s *Server) close(ctx context.Context) error {\n\tclose(s.done)\n\treturn nil\n}', 'func (s *Server) shutdown(ctx context.Context) error {'],
      ['a.c', 'void f(void)\n{\n>\teach(pos, head) {\n\t\tfree(pos);\n\t}\n\teach(pos, other)\n\t\tuse(pos);\n}', '\teach_safe(pos, n, head) {'],
      ['a.py', 'def f(label):\n>    label = add(prefix, label, end)\n    return label', '    full = add(prefix, end)'],
      ['a.py', '>Proxy = make(a, b)\nclass Proxy(Base):\n    pass', 'Base = make(a, b)'],
      ['a.ts', '>  const { n: _n, ...side } = had;\n  return side;', '  const { n: _n, at: _at, ...side } = had;'],
      ['a.md', '>x = 1\ny = x', 'z = 1 x'],
    ] as const) assert.deepEqual(inFile(path, marked, fix), { suggestion: fix }, `${marked}\n→ ${fix}`);
    // the file was changed since, or is not known: nothing is said of it
    const c = { path: 'a.py', line: 1, severity: 'major' as const, comment: 'x', suggestion: 'def best(rows):' };
    for (const file of [undefined, 'x\nfound.append(r)']) assert.deepEqual(fixFor(c, { line: 1, text: 'def best(rows, found=[]):' }, () => undefined, file), { suggestion: 'def best(rows):' });
  });
  it('… a very large file, or a very long line, takes no time', () => {
    const started = Date.now();
    const many = Array.from({ length: 40_000 }, (_, i) => `    a${i} = f(${i})`).join('\n');
    assert.ok(inFile('a.py', `>def best(rows, found=[]):\n${many}\n    return found`, 'def best(rows):').without);
    for (const long of ['x(('.repeat(50_000), `${'data'.repeat(50_000)} a`]) assert.deepEqual(inFile('a.js', `>  const a = load(x);\n  ${long}`, '  const b = load(x);'), { suggestion: '  const b = load(x);' });
    // (two that belong together, in a file that has the name in each of its lines)
    const [file, fixes] = [`def f(rows):\n    n = 1\n    return n\n\n${'def g(rows):\n    for i in rows:\n        print(i)\n\n'.repeat(10_000)}`, ['    i = 1', '    return i']];
    assert.deepEqual(goWith({ path: 'a.py', line: 2, fix: fixes[0]! }, [], Array.from({ length: 50 }, () => ({ path: 'a.py', line: 3, body: 'x', suggestion: fixes[1]! })), file), Array(50).fill(3));
    assert.ok(Date.now() - started < 6000, `${Date.now() - started} ms`);
  });
  it('the code of one that was left out is read in the comment; the same comment once more is known by its words', () => {
    assert.equal(withCode('Never closed.', 'con.close()'), 'Never closed.\n\n```\ncon.close()\n```');
    assert.equal(withCode('A block.', '```js\na\n```'), 'A block.\n\n````\n```js\na\n```\n````');
    assert.equal(withCode('Call `con.close()` first.', 'con.close()'), 'Call `con.close()` first.', 'it is there already');
    for (const code of ['con.close()', 'a\n\nb', '```\na\n```']) assert.equal(sameComment(withCode('Never closed.', code), 'never  closed.'), true, code);
    assert.equal(sameComment('Use this:\n\n```\na\n```', 'Use this:\n\n```\na\n```'), true);
    assert.equal(sameComment(withCode('Never closed.', 'con.close()'), 'Never opened.'), false);
  });
  it('… and goes when the comment is given again without it; code of the comment itself stays', () => {
    for (const code of ['con.close()', 'a\n\nb', '```\na\n```']) assert.equal(withoutCode(withCode('Never closed.', code), 'Never closed.'), 'Never closed.', code);
    const own = 'Use this:\n\n```\na\n```';
    assert.equal(withoutCode(withCode(own, 'b'), own), own);
    for (const [had, again] of [['Never closed.', 'Never closed.'], [own, own], [own, 'Use this:\n\n```\nb\n```']]) assert.equal(withoutCode(had!, again!), undefined, had);
  });
  it('one kept by an earlier Kurultay is looked at again with the file as it is now, where that is known', () => {
    const file = 'def best(rows, found=[]):\n    found.append(1)\n';
    for (const [text, suggestion] of [[file, undefined], [undefined, 'def best(rows):'], [`import a\n${file}`, 'def best(rows):']]) {
      const f: Parameters<typeof refit>[0] = { path: 'a.py', line: 1, body: 'One list for all.', suggestion: 'def best(rows):' };
      refit(f, 'def best(rows, found=[]):', text);
      assert.deepEqual([f.body, f.suggestion], [suggestion ? 'One list for all.' : 'One list for all.\n\n```\ndef best(rows):\n```', suggestion]);
    }
  });
  /** two comments of a review, one after the other: of the second line to change (marked with >) and of the first one (>>), in this order or the other one */
  const both = (path: string, marked: string, first: string, second: string, turned = false) => {
    const lines = marked.split('\n');
    const at = ['>>', '>'].map((mark) => { const i = lines.findIndex((l) => l.startsWith(mark)); lines[i] = lines[i]!.slice(mark.length); return i; });
    const file = lines.join('\n');
    const findings: Array<{ path: string; line: number; body: string; suggestion?: string }> = [];
    const gone: Gone = [];
    const told: string[] = [];
    for (const k of turned ? [1, 0] : [0, 1]) {
      const [line, suggestion] = [at[k]! + 1, [first, second][k]!];
      const fit = fixFor({ path, line, severity: 'major', comment: 'x', suggestion }, { line, text: lines[line - 1]! }, () => undefined, file);
      const is = together(fit, { path, line, fix: suggestion }, gone, findings, file);
      findings.push({ path, line, body: is.without ? withCode('x', suggestion) : 'x', ...(is.suggestion ? { suggestion: is.suggestion } : {}) });
      told.push(is.without ? `${is.without}.${is.also}` : 'taken');
    }
    const of = (k: number) => findings.find((f) => f.line === at[k]! + 1)!;
    return { told, stays: [0, 1].map((k) => of(k).suggestion !== undefined), read: [0, 1].map((k) => of(k).body.includes('```')) };
  };
  it('two that belong together, a name renamed in both its lines: the first cannot be applied by itself, and without it the second one uses a name that is nowhere – whichever came first', () => {
    const id = 'class A:\n>>    def get(self, id):\n>        return self.db.get(id)\n';
    const [head, body] = ['    def get(self, order_id):', '        return self.db.get(order_id)'];
    const again = 'give the same comment once more, with a suggestion that';
    const why = `with it id is gone, and line 3, which stays in the file, needs it: return self.db.get(id) – ${again} line 3 still works with (it may have several lines), or with none.`;
    assert.deepEqual(both('a.py', id, head, body), { told: [why, `it uses order_id, which only the suggestion for line 2 brings in, and that one was left out – ${again} works by itself, or with none.`], stays: [false, false], read: [true, true] });
    assert.deepEqual(both('a.py', id, head, body, true), { told: ['taken', `${why} So was the one for line 3: only this one brings in a name that is used there.`], stays: [false, false], read: [true, true] });
    for (const [path, marked, first, second] of [
      ['a.py', 'def f(rows):\n>>    n = len(rows)\n>    return n\n', '    count = len(rows)', '    return count'],
      // the name is in the file, but not where it is used
      ['a.py', 'def a(count):\n    return count\n\ndef f(rows):\n>>    n = len(rows)\n>    return n\n', '    count = len(rows)', '    return count'],
      ['a.py', '>>def f(rows, found=[]):\n    found.append(1)\n>    return found\n', 'def f(rows, out=None):', '    return out'],
      ['a.ts', '>>export async function load(id: string) {\n>  return db.get(id);\n}\n', 'export async function load(orderId: string) {', '  return db.get(orderId);'],
      ['a.ts', 'function f(text) {\n>>  const data = JSON.parse(text);\n>  return data.x;\n}\n', '  const parsed = JSON.parse(text);', '  return parsed.x;'],
      ['A.java', 'class A {\n>>  int sum(List<Integer> xs) {\n>    return add(xs);\n  }\n}\n', '  int sum(List<Integer> values) {', '    return add(values);'],
      ['a.py', 'def f(rows, out):\n>>    for row in rows:\n>        out.append(row.id)\n', '    for r in rows:', '        out.append(r.id)'],
      ['a.js', 'function f(rows, cache) {\n>>  const row = rows[0];\n>  cache[row] = 1;\n}\n', '  const first = rows[0];', '  cache[first] = 1;'],
      ['a.go', '>>func Get(w http.ResponseWriter, r *http.Request) {\n>\tlog(r.URL)\n}\n', 'func Get(w http.ResponseWriter, req *http.Request) {', '\tlog(req.URL)'],
      // the method's own name, where it is called above it, too
      ['a.py', '>print(parseLog("a"))\n\n>>def parseLog(path):\n    return 1\n', 'def parse_log(path):', 'print(parse_log("a"))'],
      ['v.rb', 'class V\n>>  def +(o)\n>    V.new(x + o.x)\n  end\nend\n', '  def +(other)', '    V.new(x + other.x)'],
    ] as const) for (const turned of [false, true]) assert.deepEqual(both(path, marked, first, second, turned).stays, [false, false], `${marked}${turned}`);
  });
  it('… one that works without the other stays: it has the name itself, the file has it, or it is only a word there', () => {
    for (const [path, marked, first, second] of [
      ['a.py', '>>def f(rows, found=[]):\n    found.append(1)\n>    return rows[0]\n', 'def f(rows):', '    return rows[0] if rows else None'],
      ['a.py', 'def f(rows, count):\n>>    n = len(rows)\n    log(n)\n>    return 1\n', '    count = len(rows)', '    return count'],
      ['a.py', 'def f(rows):\n>>    n = len(rows)\n    log(n)\n>    return 1\n', '    count = len(rows)', '    count = 1\n    return count'],
      ['a.py', 'def f(rows):\n>>    n = len(rows)\n    log(n)\n>    return 1\n', '    count = len(rows)', '    return 1  # the count'],
      ['a.py', 'def f(rows):\n>>    n = len(rows)\n    log(n)\n>    return 1\n', '    count = len(rows)', '    return g(count=1)'],
      ['a.py', 'def f(rows):\n>>    n = len(rows)\n    log(n)\n\ndef g(rows):\n>    return rows\n', '    items = len(rows)', '    return items(rows)'],
      ['a.ts', 'const count = 1;\nfunction f(rows) {\n>>  const n = rows.length;\n  log(n);\n>  return 1;\n}\n', '  const count = rows.length;', '  return count;'],
      ['a.ts', 'class Count {}\nfunction f(rows) {\n>>  const n = rows.length;\n  log(n);\n>  return 1;\n}\n', '  const Count = rows.length;', '  return new Count();'],
      ['a.txt', '>>the id\n>of the id\n', 'the order_id', 'of the order_id'],
      // the file has the name, in one way or another: declared without a value, brought in over several lines, a field
      ['a.ts', 'function f(id) {\n>>  let user;\n  user = load(id);\n  log(user);\n>  return id;\n}\n', '  let user: User;', '  return user;'],
      ['a.c', 'int f(int a)\n{\n>>    int ret;\n    if (a) ret = 1; else ret = 2;\n>    return 0;\n}\n', '    int ret = 0;', '    return ret;'],
      ['a.tsx', "import {\n  sortRows,\n  filterRows,\n} from './rows';\n>>import { a } from './a';\n>export const x = sortRows(a);\n", "import { a } from './a';\nimport { filterRows } from './rows';", 'export const x = sortRows(filterRows(a));'],
      ['a.py', '>>import xml.etree.ElementTree as ET\n\ndef f(p):\n>    return p\n', 'from defusedxml import ElementTree as ET', '    return ET.parse(p)'],
      // an operator is no name
      ['v.rb', 'class V\n>>  def +(o)\n    V.new(x + o.x)\n  end\n\n  def show(io)\n>    io.puts x\n  end\nend\n', '  def +(other)', '    io.puts "V: " + x.to_s'],
      ['A.java', 'class A {\n>>  private int total;\n\n  int sum() {\n>    return 0;\n  }\n}\n', '  private int total = 0;', '    return total;'],
      // the line that stays gives it: the method is there, whatever becomes of the fix for its head
      ['a.py', '>>def parse(text, seen=[]):\n    seen.append(text)\n\ndef load(p):\n>    return json.loads(p)\n', 'def parse(text, seen=None):', '    return parse(p)'],
      ['a.ts', '>>export function round(value: number, digits: number) {\n  return value.toFixed(digits);\n}\n\nfunction show(sum: number) {\n>  return sum;\n}\n', 'export function round(value: number) {', '  return round(sum, 2);'],
      // it brings the name in itself
      ['A.java', 'class A {\n  int f() {\n>>    for (Object o : items) {\n>      if (o instanceof Item) total += ((Item) o).price();\n    }\n  }\n}\n', '    for (Item item : items) {', '      if (o instanceof Item item) total += item.price();'],
      ['a.cs', 'class A {\n  void F() {\n>>    foreach (var o in items) {\n>      if (o.Has(1)) Add(o);\n    }\n  }\n}\n', '    foreach (var price in prices) {', '      if (o.Has(out var price)) Add(price);'],
      ['a.swift', 'func f() {\n>>  let a = opt!\n  log(a)\n>  return 1\n}\n', '  let item = opt!', '  if let item = opt { return item }\n  return 1'],
      ['a.rs', 'fn f() {\n>>  let a = g();\n  log(a);\n>  g()\n}\n', '  let b = g();', '  if let Some(b) = h() { b } else { g() }'],
      ['a.php', '<?php\nfunction f() {\n>>  $a = g();\n  log($a);\n>  return h()[0];\n}\n', '  $key = g();', '  [$key, $value] = h();\n  return $key;'],
      ['a.c', 'int f(int a)\n{\n>>    char b[64];\n    g(b);\n>    return 0;\n}\n', '    char tmp[64];', '    char tmp[64];\n    g(tmp);\n    return 0;'],
      ['a.cpp', 'int f() {\n>>  auto a = g();\n  log(a);\n>  return 0;\n}\n', '  auto s = g();', '  std::vector<int> s; h(s);\n  return 0;'],
      ['a.ts', 'function f(x) {\n>>  const a = x.a;\n  log(a);\n>  return x.b;\n}\n', '  const b = x.a;', '  const {\n    b,\n  } = x;\n  return b;'],
      // Ruby's names of a key
      ['c.rb', 'def show\n>>  o = load\n  log(o)\n>  render text: o\nend\n', '  json = load', '  render json: o'],
      ['c.rb', 'def show\n>>  o = load\n  log(o)\n>  render :text, o\nend\n', '  user = load', '  render :user, o'],
    ] as const) for (const turned of [false, true]) { const r = both(path, marked, first, second, turned); assert.equal(r.stays[1], true, `${marked}${turned} ${r.told.join(' / ')}`); }
  });
  it('… one left out with it takes others along; one for its line that can be taken puts an end to it; those of other files stay', () => {
    const file = 'def f(rows):\n    n = len(rows)\n    m = n\n    return m\n';
    const findings = [[2, 'a.py', '    count = len(rows)'], [3, 'a.py', '    most = count'], [4, 'a.py', '    return most'], [4, 'b.py', '    return most']].map(([line, path, suggestion]) => ({ path: String(path), line: Number(line), body: 'x', suggestion: String(suggestion) }));
    const [first] = findings.splice(0, 1);
    const gone: Gone = [];
    assert.deepEqual(goWith({ path: 'a.py', line: 2, fix: first!.suggestion }, gone, findings, file), [3, 4]);
    assert.deepEqual(findings.map((f) => 'suggestion' in f), [false, false, true]);
    const taken = { suggestion: '    n = count = len(rows)' };
    assert.deepEqual(together(taken, { path: 'a.py', line: 2, fix: taken.suggestion }, gone, findings, file), { ...taken, also: '' });
    assert.deepEqual(gone.map((g) => g.line), [3, 4]);
    // another one that stays gives the name, too: nothing is missing
    const twice = [[1, 'import json\nimport os'], [4, '    return json.loads(p)']].map(([line, suggestion]) => ({ path: 'c.py', line: Number(line), body: 'x', suggestion: String(suggestion) }));
    const text = 'import os\nimport sys\ndef f(p):\n    return eval(p)\n';
    const json: Gone = [];
    assert.deepEqual(goWith({ path: 'c.py', line: 2, fix: 'import json\nimport sys' }, json, twice, text), []);
    assert.deepEqual(together({ suggestion: '    return json.loads(p)' }, { path: 'c.py', line: 4, fix: '' }, json, twice.slice(0, 1), text), { suggestion: '    return json.loads(p)', also: '' });
    assert.deepEqual(goWith({ path: 'c.py', line: 2, fix: 'import json\nimport sys' }, [], twice.slice(1), text), [4]);
    // a file that is shorter by now than the line of one of them
    assert.deepEqual(goWith({ path: 'c.py', line: 9, fix: 'import json' }, [], [{ path: 'c.py', line: 4, body: 'x', suggestion: '    return json.loads(p)' }], text), []);
    // no suggestion at all, or a file that is not known
    assert.deepEqual(together({}, { path: 'a.py', line: 3, fix: '' }, gone, findings, file), { also: '' });
    assert.deepEqual(together({ without: 'no' }, { path: 'b.py', line: 3, fix: '    most = n' }, gone, findings, undefined), { without: 'no', also: '' });
  });
  it('one that ends with its own line adds lines before it; one for another line, and none at all', () => {
    assert.deepEqual(fix(3, 'cur = con.execute(q)\nreturn cur.fetchone()[0]\ncur = con.execute(q)'), { suggestion: '    cur = con.execute(q)\n    return cur.fetchone()[0]\n    cur = con.execute(q)' });
    assert.deepEqual(fix(3, 'x', 9), { without: 'it is for another line' });
    assert.deepEqual([fix(3), fix(3, '')], [{}, {}]);
    assert.deepEqual([reach('', 'a'), reach('b', 'a'), reach('b\r\nc\r\n', 'a'), reach('b\n  a\n', '\ta')], [1, 1, 2, 1]);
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
