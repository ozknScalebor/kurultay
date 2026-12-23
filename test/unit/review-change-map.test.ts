import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { generated, mapChange, type ChangeMap } from '../../src/review/change-map.js';
import { parseDiff } from '../../src/review/diff.js';
import { tmpProject } from '../helpers.js';

/** What a change touches and who uses it, in a real repository. */

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' });

/** a repository with `base` committed and `change` on top, not committed */
async function changed(base: Record<string, string>, change: Record<string, string | null>): Promise<ChangeMap> {
  const root = tmpProject(base, { git: true, prefix: 'k-map-' });
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  for (const [p, text] of Object.entries(change)) {
    if (text === null) git(root, 'rm', '-q', p);
    else {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), text);
    }
  }
  git(root, 'add', '-A');
  const files = parseDiff(git(root, 'diff', '--cached', '-M', '--unified=3', 'HEAD'));
  return mapChange({ root, files, before: async (p) => { try { return git(root, 'show', `HEAD:${p}`); } catch { return undefined; } } });
}
const cards = (m: ChangeMap) => m.cards.map((c) => `${c.kind} ${c.owner ? `${c.owner}.` : ''}${c.name}`);
const at = (l: Array<{ path: string; line: number }>) => l.map((u) => `${u.path}:${u.line}`);

const CART = `package x;
public class Cart {
  public int total(int tax) {
    return 1 + tax;
  }
  public int count() {
    return 2;
  }
  void old() { }
}
`;

describe('what a change touches', () => {
  it('Java: a new method, another signature, a removed one, one changed inside, a new field – each with the places that use it', async () => {
    const m = await changed(
      {
        'src/Cart.java': CART,
        'src/Shop.java': 'package x;\nclass Shop {\n  Cart cart;\n  int a() { return cart.total(3); }\n  // cart.total(4) in a comment\n  String s = "cart.count()";\n  int b() { cart.old(); return cart.count(); }\n}\n',
        // the same names, nothing of Cart: only listed
        'src/Other.java': 'package x;\nclass Other {\n  int b(Bill bill) { return bill.count(); }\n  int count() { return 9; }\n}\n',
        'notes.md': 'call cart.total(1)\n',
      },
      { 'src/Cart.java': CART.replace('total(int tax)', 'total(int tax, int off)').replace('return 2;', 'return 3;').replace('  void old() { }\n', '  int limit = 5;\n  public void clear() { limit = 0; }\n') },
    );
    assert.deepEqual(cards(m).sort(), ['body Cart.count', 'field Cart.limit', 'new Cart.clear', 'removed Cart.old', 'signature Cart.total']);
    const of = (n: string) => m.cards.find((c) => c.name === n)!;
    // (one argument: the old call is still a call of it)
    assert.deepEqual(at(of('total').uses), ['src/Shop.java:4']);
    assert.match(of('total').oldSignature!, /total\(int tax\)/);
    assert.deepEqual(at(of('old').uses), ['src/Shop.java:7']);
    assert.deepEqual(at(of('count').uses), ['src/Shop.java:7'], 'not the one in a string');
    assert.deepEqual(at(of('count').maybe), ['src/Other.java:3'], 'its own declaration is no use of it');
    assert.deepEqual(at(of('limit').uses), ['src/Cart.java:10']);
    assert.deepEqual(of('clear').uses, []);
  });

  it('something new is used by lines the change adds; code that was there before has another thing of that name, it is only listed', async () => {
    const m = await changed(
      { 'src/errors.h': 'namespace E {\nextern const int LOGIC;\n}\n', 'src/old.cpp': '#include "errors.h"\nint old() {\n  return E::LOGIC;\n}\n', 'src/a.cpp': 'int a() {\n  return 1;\n}\n' },
      { 'src/a.cpp': 'namespace E {\nextern const int LOGIC;\n}\nint a() {\n  return E::LOGIC;\n}\n' },
    );
    const c = m.cards.find((x) => x.name === 'LOGIC')!;
    assert.equal(c.kind, 'field');
    assert.deepEqual(at(c.uses), ['src/a.cpp:5']);
    assert.ok(at(c.maybe).includes('src/old.cpp:3'), at(c.maybe).join());
  });

  it('C++: the header\'s declaration is a place too, the class in the header is shown, overloads are told apart by their arguments', async () => {
    const cpp = '#include "total.h"\nint Total::sum(int a) {\n  return a;\n}\nint Total::sum(int a, int b) {\n  return a + b;\n}\n';
    const m = await changed(
      {
        'inc/total.h': '#pragma once\nclass Total {\npublic:\n  int sum(int a);\n  int sum(int a, int b);\nprivate:\n  int seen_ = 0;\n};\n',
        'src/total.cpp': cpp,
        'src/main.cpp': '#include "total.h"\nint main() {\n  Total t;\n  t.sum(1);\n  return t.sum(1,\n    f(2, 3));\n}\n',
      },
      { 'src/total.cpp': cpp.replace('return a + b;', 'return a - b;') },
    );
    assert.deepEqual(cards(m), ['body Total.sum']);
    assert.deepEqual(at(m.cards[0]!.uses).sort(), ['inc/total.h:5', 'src/main.cpp:5']);
    assert.deepEqual(at(m.cards[0]!.maybe), ['src/main.cpp:4'], 'the other overload is only listed');
    assert.match(m.classes.get('Total')!.text, /seen_/);
  });

  it('a deleted file: its methods are removed ones, their callers are found; a renamed file without a change touches nothing', async () => {
    const m = await changed(
      { 'a/util.py': 'def helper(x):\n    return x\n', 'a/main.py': 'from a.util import helper\n\ndef run():\n    return helper(1)\n', 'a/same.py': 'def keep():\n    return 1\n' + '# line\n'.repeat(10) },
      { 'a/util.py': null, 'a/same.py': null, 'a/moved.py': 'def keep():\n    return 1\n' + '# line\n'.repeat(10) },
    );
    assert.deepEqual(cards(m), ['removed helper']);
    assert.equal(m.cards[0]!.at, undefined);
    assert.deepEqual(at(m.cards[0]!.uses), ['a/main.py:4']);
  });

  it('what the change calls: the heads of methods declared elsewhere, not of a name declared all over', async () => {
    const many = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`src/n${i}.ts`, `export function get(a${i}: number) {\n  return a${i};\n}\n`]));
    const m = await changed(
      { ...many, 'src/price.ts': 'export function priceOf(id: string, day: Date): number | null {\n  return null;\n}\n', 'src/use.ts': 'priceOf("x", d);\n', 'src/a.ts': 'export const a = 1;\n' },
      { 'src/a.ts': 'export const a = 1;\nexport function pay(id: string) {\n  return priceOf(id, new Date()) + get(1);\n}\n' },
    );
    assert.deepEqual([...m.callees.keys()], ['priceOf']);
    assert.match(m.callees.get('priceOf')![0]!, /^src\/price\.ts:1 .*priceOf\(id: string, day: Date\): number \| null/);
  });

  it('a folder that is no repository: the reason is kept, the methods are still known', async () => {
    const root = tmpProject({ 'a.ts': 'export function f() {\n  return 1;\n}\n' }, { prefix: 'k-map-none-' });
    const files = parseDiff('diff --git a/a.ts b/a.ts\nnew file mode 100644\n--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1,3 @@\n+export function f() {\n+  return 1;\n+}\n');
    process.env.GIT_CEILING_DIRECTORIES = dirname(root);
    const m = await mapChange({ root, files, before: async () => undefined });
    delete process.env.GIT_CEILING_DIRECTORIES;
    assert.deepEqual(cards(m), ['new f']);
    // (git grep --untracked works outside a repository too when it is told so; else it says why it did not)
    assert.ok(m.error || m.cards[0]!.uses.length === 0);
  });

  it('files no person wrote', () => {
    assert.equal(generated('web/package-lock.json', ''), 'lock file');
    assert.equal(generated('web/app.min.js', ''), 'generated');
    assert.equal(generated('api/x.go', '// Code generated by protoc-gen-go. DO NOT EDIT.\n'), 'generated');
    assert.equal(generated('src/generator.ts', '// makes the reports\n'), undefined);
  });
});
