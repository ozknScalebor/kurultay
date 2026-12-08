import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// the desktop window's formatter (plain JS, no DOM): found from the source tree or from dist/
let dir = dirname(fileURLToPath(import.meta.url));
while (!existsSync(join(dir, 'desktop', 'renderer', 'markup.js')) && dirname(dir) !== dir) dir = dirname(dir);
type Tok = { c: string | null; v: string };
type Block = Record<string, unknown> & { k: string };
const M = (await import(pathToFileURL(join(dir, 'desktop', 'renderer', 'markup.js')).href)) as {
  highlight: (code: string, lang: string) => Tok[];
  guessLang: (code: string) => string;
  langOfPath: (p: string) => string;
  normLang: (n: string) => string;
  inline: (t: string) => Array<{ k: string; v: string; href?: string }>;
  parseMarkdown: (t: string) => Block[];
  parseJira: (t: string) => Block[];
};
const kinds = (toks: Tok[], c: string) => toks.filter((t) => t.c === c).map((t) => t.v.trim());

describe('desktop: formatted text and coloured code', () => {
  it('colours C++: keywords, types, strings, comments, numbers, the #include and its header', () => {
    const code = '#include <mutex>\nvoid Logger::rotate(const Record& r) {\n  // the hour\n  auto h = hour_of(r.time); open("x.log", 0644);\n}\n';
    const t = M.highlight(code, 'cpp');
    assert.equal(t.map((x) => x.v).join(''), code, 'nothing is lost or added');
    assert.deepEqual(kinds(t, 'p'), ['#include']);
    assert.ok(kinds(t, 's').includes('<mutex>') && kinds(t, 's').includes('"x.log"'));
    assert.ok(['void', 'const', 'auto'].every((k) => kinds(t, 'k').includes(k)) || kinds(t, 't').includes('void'));
    assert.ok(kinds(t, 't').includes('Logger') && kinds(t, 't').includes('Record'));
    assert.ok(kinds(t, 'f').includes('rotate') && kinds(t, 'f').includes('hour_of'));
    assert.deepEqual(kinds(t, 'c'), ['// the hour']);
    assert.deepEqual(kinds(t, 'n'), ['0644']);
  });

  it('colours Java annotations, Python decorators and triple strings, shell variables, JSON keys and XML', () => {
    const j = M.highlight('@Override\npublic String name() { return "a"; } /* x */', 'java');
    assert.deepEqual(kinds(j, 'p'), ['@Override']);
    assert.ok(kinds(j, 'k').includes('public') && kinds(j, 'k').includes('return'));
    assert.deepEqual(kinds(j, 'c'), ['/* x */']);
    const py = M.highlight('@app.route("/")\ndef f(self):\n    """doc"""\n    return None  # end', 'python');
    assert.deepEqual(kinds(py, 'p'), ['@app.route']);
    assert.ok(kinds(py, 's').includes('"""doc"""') && kinds(py, 'c').includes('# end') && kinds(py, 'k').includes('def'));
    const sh = M.highlight('export JAVA_HOME=/opt/jdk # the JDK\necho "$JAVA_HOME" ${X}', 'shell');
    assert.ok(kinds(sh, 't').includes('${X}') && kinds(sh, 'c').includes('# the JDK') && kinds(sh, 'k').includes('export'));
    const js = M.highlight('{"name": "x", "n": 2, "ok": true}', 'json');
    assert.deepEqual(kinds(js, 't'), ['"name"', '"n"', '"ok"']);
    assert.deepEqual(kinds(js, 's'), ['"x"']);
    const x = M.highlight('<!-- c --><dependency scope="test"><artifactId>junit</artifactId></dependency>', 'xml');
    assert.deepEqual(kinds(x, 'c'), ['<!-- c -->']);
    assert.ok(kinds(x, 'k').includes('dependency') && kinds(x, 't').includes('scope') && kinds(x, 's').includes('"test"'));
  });

  it('an apostrophe in text is not a string to the end of the code; unknown languages stay plain', () => {
    const t = M.highlight("echo it's done\nls -la", 'shell');
    assert.ok(!t.some((x) => x.c === 's'), JSON.stringify(t));
    assert.deepEqual(M.highlight('a b c', ''), [{ c: null, v: 'a b c' }]);
  });

  it('knows a language from its fence name, its file name, or the code itself', () => {
    assert.deepEqual(['C++', 'ts', 'py', 'yml', 'sh', 'kotlin', 'nope'].map(M.normLang), ['cpp', 'js', 'python', 'yaml', 'shell', 'java', '']);
    assert.deepEqual(['src/A.java', 'inc/cfg.hpp', 'x.h', 'CMakeLists.txt', 'pom.xml', 'run.sh', 'README'].map(M.langOfPath), ['java', 'cpp', 'cpp', 'cmake', 'xml', 'shell', '']);
    assert.equal(M.guessLang('#include <stdio.h>\nstd::vector<int> v;'), 'cpp');
    assert.equal(M.guessLang('package com.acme;\npublic class App {}'), 'java');
    assert.equal(M.guessLang('def run(self):\n    return 1'), 'python');
    assert.equal(M.guessLang('{"a": [1, 2]}'), 'json');
    assert.equal(M.guessLang('<project>\n</project>'), 'xml');
    assert.equal(M.guessLang('./mvnw -B verify'), 'shell');
    assert.equal(M.guessLang('just words here'), '');
  });

  it('reads Markdown: headings, lists, code fences, tables, quotes and inline marks', () => {
    const b = M.parseMarkdown('## Where\n\n**a.h** in `rotate()` – see [doc](https://x.io/d).\n\n- one\n  - two\n1. first\n\n```cpp\nint x = 1;\n```\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> said\n\nline one\nline two');
    assert.deepEqual(b.map((x) => x.k), ['h', 'p', 'ul', 'ol', 'code', 'table', 'quote', 'p']);
    assert.deepEqual(b[0], { k: 'h', level: 2, text: 'Where' });
    assert.deepEqual((b[2].items as Array<{ depth: number }>).map((i) => i.depth), [0, 1]);
    assert.deepEqual(b[4], { k: 'code', lang: 'cpp', code: 'int x = 1;' });
    assert.deepEqual(b[5], { k: 'table', head: ['a', 'b'], rows: [['1', '2']] });
    assert.equal(b[7].text, 'line one\nline two', 'line breaks of a paragraph are kept');
    assert.deepEqual(M.inline(b[1].text as string).map((p) => p.k), ['b', 'text', 'code', 'text', 'a', 'text']);
    assert.deepEqual(M.inline('a `**not bold**` b').map((p) => p.k), ['text', 'code', 'text'], 'nothing inside code is formatted');
    assert.equal(M.parseMarkdown('```\nimport os\nprint(os.name)\n```')[0].lang, 'python', 'an unnamed fence guesses its language');
    assert.deepEqual(M.parseMarkdown('---\nname: x\ndescription: y\n---\nbody')[0], { k: 'meta', rows: [['name', 'x'], ['description', 'y']] });
  });

  it('reads Jira markup: {code:java}, h2., *bold*, {{mono}}, lists, tables and links', () => {
    const b = M.parseJira('h2. Steps\n*Do* this with {{mvn}}:\n{code:java}\nint x = 1;\n{code}\n* one\n** two\n# first\n||a||b||\n|1|2|\n[docs|https://x.io]\n{noformat}raw *text*{noformat}');
    assert.deepEqual(b.map((x) => x.k), ['h', 'p', 'code', 'ul', 'ol', 'table', 'p', 'code']);
    assert.deepEqual(b[0], { k: 'h', level: 2, text: 'Steps' });
    assert.deepEqual(M.inline(b[1].text as string).map((p) => p.k), ['b', 'text', 'code', 'text']);
    assert.deepEqual(b[2], { k: 'code', lang: 'java', code: 'int x = 1;' });
    assert.deepEqual((b[3].items as Array<{ depth: number }>).map((i) => i.depth), [0, 1]);
    assert.deepEqual(b[5], { k: 'table', head: ['a', 'b'], rows: [['1', '2']] });
    assert.deepEqual(M.inline(b[6].text as string), [{ k: 'a', v: 'docs', href: 'https://x.io' }]);
    assert.deepEqual(b[7], { k: 'code', lang: '', code: 'raw *text*' });
    assert.deepEqual(M.parseJira('Implement clamp in src/a.js @kurultay{repo:file:///r.git,target_branch:main}').map((x) => x.k), ['p'], 'the mention stays in its paragraph');
  });
});
