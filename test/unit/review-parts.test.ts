/**
 * What the reader of a place is shown of it (src/review/parts.ts): it has nothing else to go by, so the lines the place
 * stands in are there – by their indentation, in every language –, and in a long line the name it is about.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { placeLines, windows } from '../../src/review/parts.js';

/** the lines shown above the window of the last line, without their numbers */
const above = (code: string): string[] => {
  const lines = code.replace(/\n$/, '').split('\n');
  const shown = windows(lines, [{ line: lines.length }], 0, true).split('\n').slice(0, -1);
  return shown.filter((l) => l !== '  …').map((l) => l.replace(/^ +\d+ {2}/, ''));
};
const STEPS = '        step();\n'.repeat(3);

describe('the lines a place stands in', () => {
  it('its loop, its method, its class; a bracket on a line of its own is none and ends none', () => {
    assert.deepEqual(above(`class A\n{\n    void run()\n    {\n${STEPS}        for (;;) {\n            rate(1);`), ['class A', '    void run()', '        for (;;) {']);
    assert.deepEqual(above('class A:\n    def run(self):\n        if x:\n            a()\n        else:\n            b()\n            rate(1)'), ['class A:', '    def run(self):', '        else:']);
    assert.deepEqual(above('func Run() {\n\tif x {\n\t\ta()\n\t} else {\n\t\tb()\n\t\trate(1)'), ['func Run() {', '\t} else {']);
  });

  it('a method\'s head that goes on over some lines is shown to its end, however it is written', () => {
    const java = '    void run(\n            Calc calc,\n            int a\n    ) throws IOException {\n';
    assert.deepEqual(above(`class A {\n${java}${STEPS}        rate(1);`), ['class A {', ...java.trimEnd().split('\n')]);
    const python = 'def run(\n    calc,\n    a,\n) -> int:\n';
    assert.deepEqual(above(`${python}    step()\n    rate(1)`), python.trimEnd().split('\n'));
    const aligned = '    void run(Calc calc,\n             int a) {\n';
    assert.deepEqual(above(`class A {\n${aligned}${STEPS}        rate(1);`), ['class A {', ...aligned.trimEnd().split('\n')]);
    // … a call with a function in it is no such head: only its first line
    assert.deepEqual(above("describe('x', () => {\n  a();\n  b();\n  rate(1);"), ["describe('x', () => {"]);
    // … and one that never ends is cut
    assert.equal(above(`run(\n${'  a,\n'.repeat(30)}  () => {\n    b();\n    rate(1);`).length, 8 + 1);
  });

  it('what stands at the very left and is no code ends no method: a comment, a label, a line for the preprocessor, a text over several lines', () => {
    for (const line of ['// a note', '/* a\nnote */', '#ifdef DEBUG', 'out:', 'public:']) {
      assert.deepEqual(above(`class A {\n    void run() {\n${STEPS}${line}\n${STEPS}        rate(1);`), ['class A {', '    void run() {'], line);
    }
    assert.deepEqual(above('class A {\n  run() {\n    const t = `\nSELECT *\nFROM t`;\n    a();\n    rate(1);'), ['class A {', '  run() {']);
    assert.deepEqual(above('class A:\n    def run(self):\n        """What\nit does"""\n# a note\n        a()\n        rate(1)'), ['class A:', '    def run(self):']);
    // (these are no labels, and JavaScript's private methods are none for the preprocessor)
    for (const own of ['  #load(calc: Calc) {', '  async #load(calc: Calc) {', '  #iffy = (calc: Calc) => {']) {
      assert.deepEqual(above(`class A {\n  run(calc: Other) {\n    a();\n  }\n\n${own}\n    b();\n    rate(1);`), ['class A {', own]);
    }
    assert.deepEqual(above('switch (x) {\n  default:\n    a();\n    rate(1);'), ['switch (x) {', '  default:']);
  });
});

describe('places shown with nothing but their line', () => {
  it('of a long line what stands around the name; how many there was no room for', async () => {
    const long = `return ${'foo.bar(). '.repeat(30)}rate(1)${'.baz()'.repeat(40)};`;
    const files: Record<string, string[]> = { 'a/A.java': ['  x.rate(2);'], 'a/B.java': ['', long], 'a/C.java': [`${'x'.repeat(300)} rate(3);`] };
    const uses = [{ path: 'a/A.java', line: 1 }, { path: 'a/B.java', line: 2 }, { path: 'a/C.java', line: 1 }];
    const r = await placeLines({ read: async (p) => files[p] }, uses, 'a/Calc.java', 'rate');
    assert.deepEqual([r.shown, r.left], [uses, 0]);
    const [a, b, c] = r.text.split('\n');
    assert.equal(a, '    a/A.java:1: x.rate(2);');
    assert.match(b!, /^ {4}a\/B\.java:2: … .*foo\.bar\(\)\. rate\(1\)\.baz\(\).* …$/);
    assert.match(c!, /^ {4}a\/C\.java:1: … x+ rate\(3\);$/);
    assert.ok(b!.length < 200 && c!.length < 200);
    const many = await placeLines({ read: async () => ['rate();'] }, Array.from({ length: 50 }, (_, i) => ({ path: `a/${i}.java`, line: 1 })), 'a/Calc.java', 'rate');
    assert.deepEqual([many.shown.length, many.left], [40, 10]);
  });
});
