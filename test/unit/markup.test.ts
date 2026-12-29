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
  inline: (t: string, own?: boolean) => Array<{ k: string; v: string; href?: string }>;
  parseMarkdown: (t: string) => Block[];
  parseJira: (t: string) => Block[];
  asksPlan: (t: string) => boolean;
  planSteps: (t: string, asked?: boolean) => Array<{ n: number; text: string; block: number; item: number }>;
  parseDiff: (t: string) => Array<{ path: string; oldPath: string; lines: Array<{ kind: string; text: string; old?: number; new?: number }> }>;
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

  it('a simple formula of LaTeX is text one can read; one that is not known stays as it was written, as code', () => {
    const shown = (t: string) => M.inline(t).map((p) => (p.k === 'text' ? p.v : { [p.k]: p.v }));
    const text = (t: string) => { const r = M.inline(t); assert.ok(r.every((p) => p.k === 'text'), JSON.stringify(r)); return r.map((p) => p.v).join(''); };
    for (const [tex, want] of [
      ['$$\\frac{a}{b}$$', 'a/b'],
      ['$$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$$', 'x = (-b ± √(b² - 4ac))/(2a)'],
      ['\\[ E = mc^2 \\]', 'E = mc²'],
      ['\\(\\alpha + \\beta_1\\) ile', 'α + β₁ ile'],
      ['$\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}$', '∑ᵢ₌₁ⁿ i = n(n+1)/2'],
      ['$\\sigma^2 = \\frac{1}{N}\\sum_{i=1}^{N}(x_i-\\mu)^2$', 'σ² = 1/N ∑ᵢ₌₁ᴺ(xᵢ-μ)²'],
      ['$\\frac{\\partial L}{\\partial w}$, $\\frac{a}{b}^2$, $\\sqrt[3]{8} = 2$', '∂L/∂w, (a/b)², ∛8 = 2'],
      ['$\\text{precision} = \\frac{\\text{TP}}{\\text{TP} + \\text{FP}}$', 'precision = TP/(TP + FP)'],
      ['$e^{-x/2}$, $d_{model}$, $a_{ij}$, $10^{-3}$, $90^\\circ$', 'e^(-x/2), d_model, aᵢⱼ, 10⁻³, 90°'],
      ['$2\\pi r$, $2\\sin x$, $a \\cdot b$, $x \\leq 5\\%$', '2πr, 2 sin x, a · b, x ≤ 5%'],
      ['$O(n \\log n)$ with $n > 0$ and \\(x\\)', 'O(n log n) with n > 0 and x'],
      ['$\\left(\\frac{1}{2}\\right)$ and $\\hat{y} = \\bar{x}$', '(1/2) and y\u0302 = x\u0304'],
      ['$1/\\frac{a}{b}$ – $w_1x_1 + b$ ($|x - y|^2$)', '1/(a/b) – w₁x₁ + b (|x - y|²)'],
      ['$n$\'in karesi: $a^2 + 2ab$, $2x + 3$, \\( k \\) “$x$”.', 'n\'in karesi: a² + 2ab, 2x + 3, k “x”.'],
    ]) assert.equal(text(tex), want, tex);
    assert.deepEqual(shown('see $$\\foo{x} + 1$$ and $\\begin{matrix}a\\end{matrix}$'), ['see ', { code: '$$\\foo{x} + 1$$' }, ' and ', { code: '$\\begin{matrix}a\\end{matrix}$' }]);
    assert.deepEqual(shown('**area $x^2$** of *$\\alpha$*, __$\\foo$__'), [{ b: 'area x²' }, ' of ', { i: 'α' }, ', ', { b: '$\\foo$' }]);
  });

  it('what only looks like a formula stays: money, variables of a shell, patterns, brackets, code', () => {
    for (const t of ['It costs $5 and $10.', '$5-$10, US$5/US$6, 10$ - 20$', '\\$5 and \\$6^2', 'echo $$ and $$', 'set $HOME and $PATH, "$a_b/$c"', '$skill_a and ($b_c)', 'the pattern \\(\\d+\\)', '\\[1\\] and \\[x\\] and \\[ \\]', 'from $total_price$ on', '$(".row").on("#a_b")', 'a $ b $ c',
      'the name is ${ID_A}-${ID_B}, the path $A_1/${B_1} or "$A_1"-"$B_1"', '^\\s*$|^#.*$ and ^$|^a_b$', '$$ ya da $$', '$5 ya da 5$, $5 - 10$ or $5 (US$)', '$1/$@', '$_ =~ /x$/', 's/\\(a\\)/\\1/ and \\([a-z]\\)',
      'C:\\(x86\\)\\a and C:\\Program Files \\(x86\\)', 'Linux \\(x86_64\\), \\(my_fn\\), \\[a_b\\]', '$2^10$'])
      assert.deepEqual(M.inline(t), [{ k: 'text', v: t }]);
    assert.deepEqual(M.inline('`$x^2$` is x'), [{ k: 'code', v: '$x^2$' }, { k: 'text', v: ' is x' }]);
    // a person's own words are shown as they were written
    assert.deepEqual(M.inline('$x^2$ in **the $x$ row**', true), [{ k: 'text', v: '$x^2$ in ' }, { k: 'b', v: 'the $x$ row' }]);
    // what is around it is formatted as ever
    assert.deepEqual(M.inline('$5 for **two** and $9'), [{ k: 'text', v: '$5 for ' }, { k: 'b', v: 'two' }, { k: 'text', v: ' and $9' }]);
  });

  it('a formula over several lines is one: a line of it that starts with + or - is no list', () => {
    const b = M.parseMarkdown('So:\n\n$$\ny = a_1\n+ b_2 \\\\\n- c\n$$\n\n- one\n- two');
    assert.deepEqual(b.map((x) => x.k), ['p', 'p', 'ul']);
    assert.deepEqual(M.inline(String(b[1].text)), [{ k: 'text', v: 'y = a₁ + b₂\n- c' }]);
    assert.deepEqual(M.parseMarkdown('$$ is the shell\n- a\n- b\nand $$ again').map((x) => x.k), ['p', 'ul', 'p']);
  });

  it('a long pasted text without a blank, and many lines that only begin like a formula, are read at once', () => {
    const quick = (what: string, read: () => unknown) => { const at = Date.now(); read(); assert.ok(Date.now() - at < 1500, `${what}: ${Date.now() - at} ms`); };
    for (const x of ['4f3a9b', 'aGVsbG8_', '12,abc;', '$a', '\\(']) quick(x, () => [M.asksPlan(x.repeat(60_000 / x.length)), M.planSteps(x.repeat(60_000 / x.length), false)]);
    quick('\\[', () => M.parseMarkdown('\\[\n'.repeat(30_000)));
    quick('a long formula', () => M.inline(`$$${'\\alpha '.repeat(15_000)}$$`));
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

describe('desktop: the steps of a plan in an answer', () => {
  const texts = (t: string) => M.planSteps(t).map((x) => `${x.n}:${x.text}`);

  it('the numbered list, also with blank lines, details under a step and an intro or headings around it', () => {
    const a = '## Plan\n\nI will do it in steps:\n\n1. Read `Stock.java`\n   - and its callers\n\n2) Return **false** below zero\n3. Add tests\n   more text of step 3\n\nThat is all.';
    assert.deepEqual(texts(a), ['1:Read `Stock.java`', '2:Return **false** below zero', '3:Add tests']);
    // each step names its block and item (the window puts the comment beside that list item)
    const blocks = M.parseMarkdown(a);
    for (const st of M.planSteps(a)) assert.equal((blocks[st.block] as unknown as { items: Array<{ text: string }> }).items[st.item].text.split('\n')[0], st.text);
  });

  it('the longest run numbered 1, 2, 3 …: another list after it (Risks) is not part of it; a list that skips is broken', () => {
    assert.deepEqual(texts('1. a\n2. b\n3. c\n\nRisks:\n\n1. x\n2. y'), ['1:a', '2:b', '3:c']);
    assert.deepEqual(texts('1. a\n2. b\n\nRisks:\n\n1. x\n2. y\n3. z'), ['1:x', '2:y', '3:z'], 'the longer one');
    assert.deepEqual(texts('1. a\n3. b\n4. c'), [], 'not 1, 2: no plan of two steps');
  });

  it('no plan: one step, a bullet list, numbers inside code, nested numbering only', () => {
    assert.deepEqual(texts('1. only one'), []);
    assert.deepEqual(texts('- a\n- b\n- c'), []);
    assert.deepEqual(texts('```\n1. not\n2. a plan\n```'), []);
    assert.deepEqual(texts('- a\n  1. x\n  2. y'), [], 'numbered items under a bullet are not top-level steps');
    assert.deepEqual(texts(''), []);
  });

  it('a list is a plan when the message asks for one or the words over it say so – any other list is a list', () => {
    const not = (t: string) => assert.deepEqual(M.planSteps(t, false), [], t);
    const is = (t: string, n = 2) => assert.equal(M.planSteps(t, false).length, n, t);
    // the headings of a README, numbered in an answer
    not('README.md dosyasında toplam **6 başlık** bulunmaktadır:\n\n1. Gateway\n2. 1. Introduction\n3. 2. Hardware\n4. 3. Software\n5. 4. Tutorial\n6. 5. References\n\nIMZA-42');
    not('1. a\n2. b');
    not('The files:\n\n1. a.ts\n2. b.ts\n\nShall I make a plan?');
    not('PLAN.md has two headings:\n1. a\n2. b');
    not('`plan` is used in:\n1. a\n2. b');
    not('## Planned features\n1. a\n2. b');
    not('Planlanan özellikler:\n1. a\n2. b');
    not('The plant needs:\n1. water\n2. light');
    not('The test has 3 steps in all:\n1. a\n2. b');
    is('## Plan\n\nFirst the test, then the code.\n\n1. a\n2. b');
    is('## Steps\n1. a\n2. b');
    is('**Plan:**\n1. a\n2. b');
    is('İşte planım:\n1. a\n2. b');
    is('## UYGULAMA ADIMLARI\n\nPLANLAMA\n\n1. a\n2. b');
    is('## Önerilen adımlar\n1. a\n2. b');
    is('Here is how to do it step by step:\n1. a\n2. b');
    // the plan, not the longer list beside it – also when a plan was asked for
    const two = 'The files:\n1. a.ts\n2. b.ts\n3. c.ts\n\n## Plan\n1. x\n2. y';
    assert.deepEqual(M.planSteps(two, false).map((x) => x.text), ['x', 'y']);
    assert.deepEqual(texts(two), ['1:x', '2:y']);
  });

  it('a message that asks for a plan (Turkish and English), and one that does not', () => {
    for (const t of ['Make a plan to fix clamp', 'tools/stats.py için yalnızca plan yap, dosyayı değiştirme', 'bunu planla', 'PLANLA', 'Planı değiştir: önce testi yaz', 'Nasıl yapacağını planlar mısın?', 'Bunu adım adım nasıl yaparım?', 'ADIM ADIM anlat', 'What are the steps to add a column?', 'Explain step-by-step', 'planning only, no edits']) assert.equal(M.asksPlan(t), true, t);
    for (const t of ['README.md dosyasında kaç başlık var?', '$deneme-imza README.md dosyasında kaç başlık var?', '$plan-check list the files', 'PLAN.md dosyasında kaç başlık var?', 'What is in docs/plan?', 'List the planets', 'benim adım ne?', 'Which tests are planned?', 'plansız yapılan işleri say', 'What does `plan` do?', '']) assert.equal(M.asksPlan(t), false, t);
  });
});

describe('desktop: a diff with the numbers of its lines', () => {
  it('git diff: files, hunks, old and new line numbers; a new file and a deleted one by their real names', () => {
    const d = 'diff --git a/src/a.js b/src/a.js\nindex 1..2 100644\n--- a/src/a.js\n+++ b/src/a.js\n@@ -10,4 +10,5 @@ function f() {\n ctx\n-old\n+new1\n+new2\n ctx2\n \ndiff --git a/n.txt b/n.txt\nnew file mode 100644\n--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+a\n+b\ndiff --git a/gone.txt b/gone.txt\ndeleted file mode 100644\n--- a/gone.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n';
    const f = M.parseDiff(d);
    assert.deepEqual(f.map((x) => [x.path, x.oldPath]), [['src/a.js', 'src/a.js'], ['n.txt', 'n.txt'], ['gone.txt', 'gone.txt']]);
    assert.deepEqual(f[0].lines.map((l) => `${l.kind}:${l.old ?? ''}:${l.new ?? ''}:${l.text}`), ['hunk:::@@ -10,4 +10,5 @@ function f() {', 'ctx:10:10:ctx', 'del:11::old', 'add::11:new1', 'add::12:new2', 'ctx:12:13:ctx2', 'ctx:13:14:']);
    assert.deepEqual(f[1].lines.slice(1).map((l) => `${l.kind}:${l.new}`), ['add:1', 'add:2']);
    assert.deepEqual(f[2].lines.slice(1).map((l) => `${l.kind}:${l.old}`), ['del:1']);
  });

  it('Kurultay\'s own diff (no diff --git line), a renamed file, "\\ No newline", and removed lines that look like headers', () => {
    const d = '--- a/q.sql\n+++ b/q.sql\n@@ -1,2 +1,2 @@\n--- a comment\n+++ not a header\n x\n\\ No newline at end of file\ndiff --git a/old.c b/new.c\nsimilarity index 90%\nrename from old.c\nrename to new.c\n--- a/old.c\n+++ b/new.c\n@@ -3 +3 @@\n-int a;\n+int b;\n';
    const f = M.parseDiff(d);
    assert.deepEqual(f.map((x) => [x.path, x.oldPath]), [['q.sql', 'q.sql'], ['new.c', 'old.c']]);
    assert.deepEqual(f[0].lines.map((l) => l.kind), ['hunk', 'del', 'add', 'ctx', 'note']);
    assert.equal(f[0].lines[1].text, '-- a comment');
    assert.deepEqual(f[1].lines.slice(1).map((l) => `${l.kind}:${l.old ?? l.new}`), ['del:3', 'add:3']);
  });

  it('a CR inside a line is no line of its own: the last lines of the file are there; a hunk that ends too early leaves the next file whole', () => {
    const cr = M.parseDiff('diff --git a/log b/log\nnew file mode 100644\n--- /dev/null\n+++ b/log\n@@ -0,0 +1,3 @@\n+10%\r20%\r30%\n+two\n+three\n');
    assert.deepEqual(cr[0].lines.slice(1).map((l) => `${l.new}:${l.text}`), ['1:10%\r20%\r30%', '2:two', '3:three']);
    const early = M.parseDiff('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,9 +1,9 @@\n x\ndiff --git a/b b/b\n--- a/b\n+++ b/b\n@@ -1 +1 @@\n-1\n+2\n');
    assert.deepEqual(early.map((x) => [x.path, x.lines.length]), [['a', 2], ['b', 3]]);
  });

  it('a name git writes in quotes: as it is, also of a file without lines; the one before it stays', () => {
    const f = M.parseDiff('diff --git a/bin b/bin\nBinary files a/bin and b/bin differ\ndiff --git "a/we\\"ird\\\\n.txt" "b/we\\"ird\\\\n.txt"\n--- "a/we\\"ird\\\\n.txt"\n+++ "b/we\\"ird\\\\n.txt"\n@@ -1 +1 @@\n-1\n+2\ndiff --git a/x b/x "b/tab\\tor\\011.bin"\nBinary files differ\n');
    assert.deepEqual(f.map((x) => [x.path, x.lines.length]), [['bin', 0], ['we"ird\\n.txt', 3], ['tab\tor\t.bin', 0]]);
    assert.equal(f[2].oldPath, 'x b/x');
  });

  it('nothing to read: no files; CRLF line ends are read as LF', () => {
    assert.deepEqual(M.parseDiff(''), []);
    assert.deepEqual(M.parseDiff('--- a/x\r\n+++ b/x\r\n@@ -1 +1 @@\r\n-a\r\n+b\r\n')[0].lines.map((l) => l.text), ['@@ -1 +1 @@', 'a', 'b']);
  });
});

