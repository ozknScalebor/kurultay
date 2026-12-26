import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { countStatus, defaultTarget, replaceLine, rowsOf } from '../../src/desktop/local-review.js';
import { sameComment, withCode } from '../../src/desktop/review-shared.js';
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
    // the lines below as they are, however short
    assert.deepEqual(fix(4, 'return cur.fetchone()\nreturn'), without(5));
    assert.deepEqual(fixFor({ path: 'a.yaml', line: 1, severity: 'major', comment: 'x', suggestion: 'cat <<A\nb\nA' }, { line: 1, text: '  cat b' }, () => undefined), { suggestion: '  cat <<A\n  b\n  A' });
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
  it('the code of one that was left out is read in the comment; the same comment once more is known by its words', () => {
    assert.equal(withCode('Never closed.', 'con.close()'), 'Never closed.\n\n```\ncon.close()\n```');
    assert.equal(withCode('A block.', '```js\na\n```'), 'A block.\n\n````\n```js\na\n```\n````');
    assert.equal(withCode('Call `con.close()` first.', 'con.close()'), 'Call `con.close()` first.', 'it is there already');
    for (const code of ['con.close()', 'a\n\nb', '```\na\n```']) assert.equal(sameComment(withCode('Never closed.', code), 'never  closed.'), true, code);
    assert.equal(sameComment('Use this:\n\n```\na\n```', 'Use this:\n\n```\na\n```'), true);
    assert.equal(sameComment(withCode('Never closed.', 'con.close()'), 'Never opened.'), false);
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
