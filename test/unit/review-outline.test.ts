import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { maskCode, outline, skeleton } from '../../src/review/outline.js';

/** The classes and methods of a file, read the same way in every language. */

const methods = (text: string) => outline(text).methods.map((m) => `${m.owner ? `${m.owner}.` : ''}${m.name}:${m.start}-${m.end}${m.proto ? ' proto' : ''}`);

describe('outline: the methods of a file', () => {
  it('Java: a class, its constructor, overloads, an annotation with parentheses, an interface\'s method, an anonymous class', () => {
    assert.deepEqual(methods(`package x;
@Service(name = "a(b")
public class Cart extends Base {
  private final Map<String, Integer> items = new HashMap<>();
  public Cart() { this(1); }
  @Test(expected = X.class)
  public int add(String id,
                 int n) throws IOException {
    if (n < 0) { throw new X("}"); }
    return items.merge(id, n, (a, b) -> a + b);
  }
  public int add(String id) { return add(id, 1); }
  Runnable r = new Runnable() {
    public void run() { go(); }
  };
}
interface Store { void save(Cart c); }
`), ['Cart.Cart:5-5', 'Cart.add:6-11', 'Cart.add:12-12', 'Cart.run:14-14', 'Store.save:17-17 proto']);
  });

  it('C++: a method written outside its class, a prototype, a template, an operator, #if around a head, a raw string, a digit separator', () => {
    assert.deepEqual(methods(`#include <vector>
template <typename T, int N = (3 > 2)>
class Pool {
public:
  explicit Pool(int n);
  T* get(int i) const { return at_[i]; }
};
int Total::sum(const std::vector<int>& v) const noexcept {
  const char* s = R"x( } int no() { )x";
  int big = 1'000'000;
  return big;
}
#if defined(WIN32)
void wide(int a) {
#else
void narrow(int a) {
#endif
  go(a);
}
bool operator==(const A& a, const A& b) { return a.x == b.x; }
`).filter((m) => !/wide|narrow/.test(m)), ['Pool.Pool:5-5 proto', 'Pool.get:6-6', 'Total.sum:8-12', 'operator==:20-20']);
  });

  it('TypeScript, Python, Go, Rust and C#: the same rules', () => {
    assert.deepEqual(methods('export class A {\n  async go(x: { a: number }): Promise<void> {\n    const t = `${x.a ? `}` : "{"}`;\n  }\n}\nexport const f = (a: number) => {\n  return a;\n};\n'), ['A.go:2-4', 'f:6-8']);
    assert.deepEqual(methods('class A:\n    # def no():\n    @wraps(f)\n    def go(self, x=(1, 2)):\n        """def no(): { """\n        return x\n\n    def end(self):\n        pass\n\ndef top():\n    return 1\n'), ['A.go:3-6', 'A.end:8-9', 'top:11-12']);
    assert.deepEqual(methods('package a\n\nfunc (c *Client) Send(m string) error {\n\treturn nil\n}\n\nfunc New() *Client {\n\treturn nil\n}\n').map((m) => m.replace(/^\w+\./, '')), ['Send:3-5', 'New:7-9']);
    // an attribute is not the method: #[tokio::test(...)], #[derive(...)], [HttpGet("x")], pub(crate)
    assert.deepEqual(methods('#[derive(Debug, Clone)]\npub struct P {\n    a: i32,\n}\n\n#[tokio::test(flavor = "multi_thread")]\nasync fn sends() {\n    go();\n}\n\npub(crate) fn run_all(a: i32) -> i32 {\n    a\n}\n').map((m) => m.replace(/:.*/, '')), ['sends', 'run_all']);
    assert.deepEqual(methods('public class C {\n  [HttpGet("x")]\n  public int Get(int id) {\n    return id;\n  }\n}\n').map((m) => m.replace(/:.*/, '')), ['C.Get']);
  });

  it('comments and strings are blanked in place: every line keeps its length, a string leaves its mark', () => {
    const text = 'int a = f("x, y"); // f(1)\n/* g(2)\n */ int b;\nauto r = /[(]/.test(s);\n';
    const m = maskCode(text);
    assert.equal(m.length, text.length);
    assert.deepEqual(m.split('\n').map((l) => l.length), text.split('\n').map((l) => l.length));
    assert.equal(m.split('\n')[0]!.trimEnd(), 'int a = f("     );');
    assert.ok(!/g\(2\)/.test(m));
    // Python's strings with a letter in front; a number, a lifetime and the ' of a name open none
    assert.deepEqual(maskCode("x = f'a {(}' + g(1)\ny = Rb'(' + h(2)\n", true).split('\n').map((l) => l.replace(/ +/g, ' ')), ['x = f" + g(1)', 'y = Rb" + h(2)', '']);
    for (const same of ["int n = 1'000'000; f(n);", "fn a<'a>(x: &'a str) {}", "let it = don't(x);", "fn a(f: Box<dyn F + 'static>, n: usize) {}"]) assert.equal(maskCode(same, false), same);
    // what a string takes in is code – its names, not a key, a format or a doubled brace; // divides where blocks have no braces
    assert.equal(maskCode('f"{a} {{b}} {c[\'d\']!r:>10}"', true), 'f" a         c             ');
    assert.equal(maskCode('g($"{a} b");', false), 'g($" a    );');
    assert.equal(maskCode('def f(a):\n    return (a // 2)\n'), 'def f(a):\n    return (a // 2)\n');
    assert.equal(maskCode('x = a // 2').trimEnd(), 'x = a', 'a line that tells nothing');
  });

  it('Python: a division hides no bracket of its line from the methods below', () => {
    assert.deepEqual(methods('def half(a):\n    return int(a // 2)\n\ndef both(a, b=(1 // 1)):\n    return a\n'), ['half:1-2', 'both:4-5']);
  });

  it('a class without the bodies of its methods: its fields and heads, each with its line', () => {
    const o = outline('class A {\n  int count;\n  int get() {\n    int hidden = 1;\n    return count;\n  }\n}\n');
    const s = skeleton(o, o.types[0]!);
    assert.match(s, /2 {2}.*int count;/);
    assert.match(s, /3 {2}.*int get\(\)/);
    assert.ok(!s.includes('hidden'));
  });

  it('a file of a megabyte in one table does not hold the app up', () => {
    const text = `int table[] = {\n${'  0x12, 0x34, 0x56, 0x78,\n'.repeat(40_000)}};\nint last(int a) { return a; }\n`;
    const t = performance.now();
    assert.ok(methods(text).includes('last:40003-40003'));
    assert.ok(performance.now() - t < 5000, `${Math.round(performance.now() - t)} ms`);
  });
});
