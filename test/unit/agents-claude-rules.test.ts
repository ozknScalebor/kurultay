import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { after, describe, it } from 'node:test';
import { holdsFor, leftOut, ProjectRules, rulesText, TOLD, type Rule } from '../../src/agents/claude-rules.js';
import { filesShown } from '../../src/agents/claude-steps.js';
import { toChat } from '../../src/agents/messages-api.js';
import { ruleHead } from '../../src/agents/rule-head.js';
import { ruleText } from '../../src/agents/rule-text.js';

/**
 * The rules of a project for a Jira work and a review: what a session of Claude Code would read, they are told. What is
 * said here of a session was seen with it (2.1.327 and 2.1.358); claude-own-ways.test.ts compares both with the program.
 */

const made: string[] = [];
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true })));
function put(d: string, files: Record<string, string>): void {
  for (const [f, t] of Object.entries(files)) {
    mkdirSync(dirname(join(d, f)), { recursive: true });
    writeFileSync(join(d, f), t);
  }
}
function project(files: Record<string, string>): string {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), 'k-claude-rules-')));
  made.push(base);
  const d = join(base, 'project');
  put(d, { '.git/HEAD': '', ...files });
  return d;
}
const names = (d: string, rules: Rule[]): string[] => rules.map((r) => relative(d, r.file).replaceAll('\\', '/'));
const start = (d: string, sub = '', settings?: Record<string, unknown>): string[] => names(d, new ProjectRules(join(d, sub), settings).atStart());
const only = (instructionFiles: string, id = 'cc-plugin-agents-md@builtin'): Record<string, unknown> => ({ pluginConfigs: { [id]: { options: { instructionFiles } } } });

describe('Claude Code: the rules of a project', () => {
  it('are those of CLAUDE.md, .claude/CLAUDE.md, .claude/rules with its folders and CLAUDE.local.md, in each folder from the repository down', () => {
    const d = project({ 'CLAUDE.md': 'a', 'CLAUDE.local.md': 'd', '.claude/CLAUDE.md': 'b', '.claude/rules/z.md': 'c2', '.claude/rules/go/a.md': 'c1', '.claude/rules/1/2/3/4/5/6/7/deep.md': 'c0', '.claude/rules/notes.txt': 'no', 'api/CLAUDE.md': 'e', 'web/CLAUDE.md': 'not here' });
    assert.deepEqual(start(d, 'api'), ['CLAUDE.md', '.claude/CLAUDE.md', '.claude/rules/1/2/3/4/5/6/7/deep.md', '.claude/rules/go/a.md', '.claude/rules/z.md', 'CLAUDE.local.md', 'api/CLAUDE.md']);
    const many = project(Object.fromEntries(Array.from({ length: 260 }, (_, i) => [`.claude/rules/${i}.md`, `rule ${i}`])));
    assert.equal(start(many).length, 260);
  });

  it('AGENTS.md counts where there is no file of Claude Code\'s own, here or above – for the whole conversation; the person may have set it otherwise', () => {
    const files = { 'AGENTS.md': 'A', '.claude/AGENTS.md': 'dot', '.claude/rules/a.md': 'rule', 'api/AGENTS.md': 'api', 'api/x.ts': '', 'web/CLAUDE.md': 'web', 'web/AGENTS.md': 'not read', 'web/x.ts': '' };
    const d = project(files);
    const below = (rules: ProjectRules, file: string): string[] => names(d, rules.withFile(join(d, file), new Set()));
    assert.deepEqual(start(d), ['.claude/rules/a.md', 'AGENTS.md', '.claude/AGENTS.md']);
    assert.deepEqual(start(d, 'api'), ['.claude/rules/a.md', 'AGENTS.md', '.claude/AGENTS.md', 'api/AGENTS.md']);
    assert.deepEqual(start(d, 'web'), ['.claude/rules/a.md', 'web/CLAUDE.md'], 'one of its own in the folder it works in: none above counts either');
    assert.deepEqual([below(new ProjectRules(d), 'api/x.ts'), below(new ProjectRules(d), 'web/x.ts')], [['api/AGENTS.md'], ['web/CLAUDE.md']]);
    // (a file with nothing in it but a comment, or one the person leaves out, is none; what a rule brings along neither)
    for (const [own, left] of [['', []], ['<!-- old -->\n', []], ['own', ['**/project/CLAUDE.md']]] as const) {
      put(d, { 'CLAUDE.md': own, '.claude/rules/a.md': '@../../web/CLAUDE.md' });
      assert.deepEqual(start(d, '', { claudeMdExcludes: left }), ['.claude/rules/a.md', 'web/CLAUDE.md', 'AGENTS.md', '.claude/AGENTS.md'], own);
    }
    put(d, { 'CLAUDE.md': 'own' });
    assert.ok(!start(d).includes('AGENTS.md'));
    assert.deepEqual(below(new ProjectRules(d), 'api/x.ts'), []);
    assert.deepEqual(start(d, '', only('claude-md-and-agents-md')).slice(-3), ['web/CLAUDE.md', 'AGENTS.md', '.claude/AGENTS.md']);
    assert.deepEqual(below(new ProjectRules(d, only('claude-md-and-agents-md', 'agents-md@builtin')), 'web/x.ts'), ['web/CLAUDE.md', 'web/AGENTS.md']);
    rmSync(join(d, 'CLAUDE.md'));
    assert.deepEqual(start(d, '', only('claude-md')), ['.claude/rules/a.md', 'web/CLAUDE.md']);
    assert.deepEqual([start(d, '', only('managed-only')), below(new ProjectRules(d, only('managed-only')), 'web/x.ts')], [[], ['web/CLAUDE.md']]);
  });

  it('a rule for some files comes with the first of them, and says for which; what stands above a text is not told', () => {
    const d = project({
      'CLAUDE.md': '---\nkey: NOT-THIS\n---\nRoot.', '.claude/rules/all.md': '---\ndescription: x\n---\nTabs.', '.claude/rules/every.md': '---\npaths: "**"\n---\nEvery.',
      '.claude/rules/ts.md': '---\npaths:\n  - "**/*.{ts,tsx}"\n  - src/**\n---\nNo any. @../../docs/any.md', '.claude/rules/line.md': '---\npaths: web/*.{js,vue}, /*.json\n---\nLine.', 'docs/any.md': '---\nk: v\n---\nWhy.', 'api/.claude/rules/go.md': '---\npaths: "*.go"\n---\nGo.',
    });
    const rules = new ProjectRules(d);
    const told = new Set<string>();
    assert.deepEqual(names(d, rules.atStart(told)), ['CLAUDE.md', '.claude/rules/all.md', '.claude/rules/every.md']);
    assert.match(rulesText(rules.atStart()), /^From [^\n]*CLAUDE\.md:\n\nRoot\.\n\nFrom [^\n]*all\.md:\n\nTabs\.\n\nFrom [^\n]*every\.md:\n\nEvery\.$/);
    const of = (file: string): string[] => names(d, rules.withFile(join(d, file), told));
    assert.deepEqual(['README.md', 'deep/web/a.js', 'web/deep/a.js', 'deep/a.json'].map(of), [[], [], [], []]);
    assert.match(rulesText(rules.withFile(join(d, 'api', 'new.ts'), new Set(told))), /^From [^\n]*ts\.md \(for \*\*\/\*\.\{ts,tsx\}, src\):\n\nNo any\. @\.\.\/\.\.\/docs\/any\.md\n\nFrom [^\n]*any\.md:\n\nWhy\.$/);
    assert.deepEqual(['web/a.vue', 'src/deep/a.c', 'x.tsx', 'package.json', 'api/deep/a.go', 'b.go'].map(of), [['.claude/rules/line.md'], ['.claude/rules/ts.md', 'docs/any.md'], [], [], ['api/.claude/rules/go.md'], []]);
  });

  it('a pattern of such a rule means what it means in a .gitignore', () => {
    for (const [patterns, yes, no] of [
      [['*.ts'], ['a.ts', 'a/b/c.ts', '.x.ts'], ['a.tsx']], [['/*.ts'], ['a.ts'], ['a/b.ts']], [['src'], ['src/a', 'x/src/b/c', 'SRC/a'], ['srcs/a']], [['src/'], ['src/a'], ['x/src']],
      [['src/*.ts'], ['src/a.ts'], ['src/a/b.ts', 'x/src/a.ts']], [['src/**/*.ts'], ['src/a.ts', 'src/a/b.ts'], ['a.ts']], [['**/test/*'], ['test/a', 'x/test/a/b'], ['test']],
      [['*.ts', '!*.test.ts'], ['a.ts'], ['a.test.ts', 'b/a.test.ts']], [['{a,b}/*.[ch]'], ['a/x.c', 'b/y.h'], ['c/x.c', 'a/x.o']], [['{a}/x'], ['a/x'], ['{a}/x']], [['file[!0-9].md', 'photo \\[1\\]'], ['filex.md', 'photo [1]'], ['file1.md', 'photo 1']],
      [['photos [2024/**'], [], ['photos 2/a']], [['a?c'], ['abc'], ['ac', 'a/c']],
      // (an exception counts for what was meant by its own name, not by its folder)
      [['src', '!src/a.ts'], ['src/a.ts', 'src/b.ts'], ['a.ts']], [['src/*', '!src/a.ts'], ['src/b.ts'], ['src/a.ts']], [['!src/a.ts', 'src/*'], ['src/a.ts'], []], [['**/*.ts', '!src/'], ['src/a.ts'], []], [['*', '!*.md'], ['a/b.md'], ['b.md']],
      [['?hale/*.md', '[İI]s/*'], ['İhale/a.md', 'İs/a'], ['ihale/x/a.md']], [['i*/*'], ['IX/a'], ['İhale/a']], [['[[:constructor:]]*', '/'], [], ['a.ts']],
    ] as Array<[string[], string[], string[]]>) assert.deepEqual([...yes, ...no].map((f) => holdsFor(patterns)(f)), [...yes.map(() => true), ...no.map(() => false)], patterns.join(' '));
  });

  it('what a file names with "@" comes behind it, once, as far as there are four in a row – only what is in the project, and no picture or key', () => {
    const chain = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`docs/c${i}.md`, `chain ${i} @c${i + 1}.md`]));
    const d = project({
      'CLAUDE.md': 'See @docs/one.md, and @./docs/with\\ space.md\n@docs/c0.md @nobody @docs @../outside.md @/etc/hostname ali@firma.com @docs/key.pem @docs/a.md#part @docs/a.md\n`@docs/code.md`',
      'docs/one.md': 'one @../CLAUDE.md @two.md', 'docs/two.md': 'two @one.md', 'docs/with space.md': 'space', 'docs/code.md': 'NOT THIS', 'docs/key.pem': 'NOT THIS', 'docs/a.md': 'a', ...chain,
    });
    writeFileSync(join(d, '..', 'outside.md'), 'NOT THIS');
    const all = new ProjectRules(d).atStart();
    assert.deepEqual(names(d, all), ['CLAUDE.md', 'docs/one.md', 'docs/two.md', 'docs/with space.md', 'docs/c0.md', 'docs/c1.md', 'docs/c2.md', 'docs/c3.md', 'docs/a.md']);
    // (the text stays as it was written)
    assert.ok(all[0]!.text.startsWith('See @docs/one.md, and @./docs/with\\ space.md\n@docs/c0.md @nobody'));
    assert.doesNotMatch(rulesText(all), /NOT THIS/);
    // (a link of the project to a file of the computer is no file of the project here: a rule of a repository could name a key)
    symlinkSync(join(d, '..'), join(d, 'out'), 'junction');
    writeFileSync(join(d, 'CLAUDE.md'), '@out/outside.md @out/project/docs/with\\ space.md');
    assert.deepEqual(start(d), ['CLAUDE.md', 'out/project/docs/with space.md']);
  });

  it('files that all name each other are each looked at once for a step: it takes no time, and each comes as deep as it is named first', () => {
    const all = Array.from({ length: 60 }, (_, i) => `d${i}`);
    const d = project({ 'CLAUDE.md': all.map((x) => `@docs/${x}.md`).join(' '), 'src/CLAUDE.md': '@../docs/d0.md', 'src/a.ts': '', ...Object.fromEntries(all.map((x) => [`docs/${x}.md`, `${x}: ${all.map((y) => `@${y}.md`).join(' ')}`])) });
    const began = Date.now();
    const rules = new ProjectRules(d);
    const told = new Set<string>();
    assert.equal(rules.atStart(told).length, 61);
    for (let i = 0; i < 20; i++) assert.deepEqual(names(d, rules.withFile(join(d, 'src/a.ts'), told)), i ? [] : ['src/CLAUDE.md']);
    assert.ok(Date.now() - began < 3000, `${Date.now() - began} ms`);
    // (the fourth in a row brings nothing along – until it is named nearer: by another file, or in the next step)
    const chain = project({ 'CLAUDE.md': '@a.md', 'a.md': '@b.md', 'b.md': '@c.md', 'c.md': '@d.md', 'd.md': '@e.md', 'e.md': 'e', 'src/CLAUDE.md': '@../d.md', 'src/a.ts': '' });
    const known = new Set<string>();
    const again = new ProjectRules(chain);
    assert.deepEqual(names(chain, again.atStart(known)), ['CLAUDE.md', 'a.md', 'b.md', 'c.md', 'd.md']);
    assert.deepEqual(names(chain, again.withFile(join(chain, 'src/a.ts'), known)), ['src/CLAUDE.md', 'e.md']);
    // AGENTS.md names a file itself, and a rule comes to AGENTS.md over three others
    const far = project({ 'AGENTS.md': '@docs/money.md', '.claude/rules/code.md': '@../../docs/code.md', 'docs/code.md': '@../README.md', 'README.md': '@CONTRIBUTING.md', 'CONTRIBUTING.md': '@AGENTS.md', 'docs/money.md': 'half to even' });
    assert.deepEqual(start(far), ['.claude/rules/code.md', 'docs/code.md', 'README.md', 'CONTRIBUTING.md', 'AGENTS.md', 'docs/money.md']);
    // … and a rule for the files of a folder whose own CLAUDE.md names the last of its row
    const both = project({ '.claude/rules/src.md': '---\npaths: src/**\n---\n@../../docs/1.md', 'docs/1.md': '@2.md', 'docs/2.md': '@3.md', 'docs/3.md': '@4.md', 'docs/4.md': '@5.md', 'docs/5.md': 'last', 'src/CLAUDE.md': '@../docs/4.md', 'src/a.ts': '' });
    assert.deepEqual(names(both, new ProjectRules(both).withFile(join(both, 'src/a.ts'), new Set())), ['.claude/rules/src.md', 'docs/1.md', 'docs/2.md', 'docs/3.md', 'docs/4.md', 'src/CLAUDE.md', 'docs/5.md']);
  });

  it('of the files a rule names it reads along what Claude Code does: text by its ending, or with none – no picture that is text, no notebook, no key', () => {
    const [yes, no] = [['a.md', 'b.TXT', 'c.json', 'd.py', 'e.yml', 'f.cs', 'g.log', 'README', '.gitignore', 'h.b.md'], ['a.svg', 'b.drawio', 'c.ipynb', 'd.map', 'e.geojson', 'f.pem', 'g.png', 'h.tf', '.env.local', 'i.']];
    const d = project({ 'CLAUDE.md': [...yes, ...no].map((f) => `@docs/${f}`).join('\n'), ...Object.fromEntries([...yes, ...no].map((f) => [`docs/${f}`, 'x'])) });
    // (Windows keeps no "." at the end of a name)
    assert.deepEqual(start(d), ['CLAUDE.md', ...yes.map((f) => `docs/${f}`)]);
  });

  it('a piece of code goes to its end, whatever a line of it begins with; a tag that has a line to itself begins one of HTML', () => {
    const of = (text: string): string[] => ruleText(text).names.map((ways) => ways.at(-1)!);
    for (const text of ['```\n> npm test\n```\n\n@x.md @y.md', '```\n> a\n<!-- kept -->\n```\n@x.md @y.md', '- Run:\n```\nnpx @no.md\n```\n@x.md @y.md', '- a\n\n  ```\n  > b @no.md\n  ```\n\n@x.md @y.md', '</pre>\n@x.md @y.md', '> ```\n> > @no.md\n> ```\n\n@x.md @y.md', '1. a\n   ```\n   > @no.md\n   ```\n   @x.md @y.md', '<important>\n\n@x.md @y.md\n</important>', 'text\n<important>\n@x.md @y.md', '<important> see @x.md @y.md', '<https://a.b>\n@x.md @y.md', '- a\n\n  <b>\n@x.md @y.md'])
      assert.deepEqual(of(text), ['x.md', 'y.md'], JSON.stringify(text));
    for (const text of ['<important>\n@x.md\n</important>', '# T\n<important>\n@x.md', '<rule id="a>b" x>\n@x.md', '</rule>\n@x.md', '<br/>\n@x.md', '- <important>\n  @x.md', '- <details>\n  @x.md', 'a\n\n- b\n\n  <x_y>\n  @x.md', 'a\n***\n<b>\n@x.md', 'a\n===\n<b>\n@x.md', '- <pre>\n  a\n\n  @x.md\n  </pre>'])
      assert.deepEqual(of(text), [], JSON.stringify(text));
    assert.equal(ruleText('```\n> a\n<!-- kept -->\n```\n@x.md\n\n<!-- gone -->\nb').text, '```\n> a\n<!-- kept -->\n```\n@x.md\n\nb');
  });

  it('which names count in a list, beside a comment in the middle of a text, and where a tag begins nothing (each was tried with Claude Code)', () => {
    // (in a list it follows every name, also one in a piece of code or in a comment)
    for (const [names, texts] of [
      ['', ['![x](@a.md) [y](z "@b.md") <https://x/@c.md>', '- use `a\n  b @a.md` c', '- a\n\n  use `a\n  b @a.md` c', '- use `a\n  b @a.md` c\n\n  x', '> use `a\n> b @a.md` c', '- > use `a\n  > b @a.md` c', '- use `a\n  b @a.md` c\n\n- x', '- a\n  # T\n  use `a\n  b @a.md` c', '- a\n  - b\n  use `a\n  b @a.md` c', 'use `npm @a.md x` c', '* * *\n\n    @a.md', 'a\n===\n<x-y>\n@a.md', '> use `npm @a.md x`', '- > use `npm @a.md x`', '- # use `npm @a.md x`', '- a\n  > use `npm @a.md x`', '- a\n\ntext `npm @a.md x` b', '- a\n  - b\n- c\n\n      @a.md', '- a\n> q\nuse `npm @a.md x`', '-     a\n\n      @a.md', '- a\n# T\nuse `npm @a.md x`']],
      ['a', ['text\n  <!-- d -->\n    @a.md', '- use `npm @a.md x` c', '- use ` @a.md ` c', '- use `npm\n  @a.md x` c', '- a\n\n  use `npm @a.md x` c', '- use `npm @a.md x` c\n\n- y', '- use `a b\n  `x` @a.md `y`', '- use `a b\n  x @a.md `y`', 'c` now\n> quote @a.md\nc` now', '- sub\n---\n+ b\n</div>\n## @a.md', '2) x\n</div>\n<br> @a.md', '`\n<!-- c --> @a.md\na ` b', 'x\n[a]: @a.md', 'a\n<?php\n@a.md', '<!DOCTYPE html>\n@a.md', '===\n<x-y>\n@a.md', '- a\n> b @a.md', '> - use `npm @a.md x`', '\\` x @a.md ` y', '-    a\n\n       @a.md', 'text\n    ```\n@a.md', 'x `a\n<!-- c --> b\nc @a.md ` d', '- a\n<!-- c --> use `npm @a.md x`', '<!-- c --> use `npm @a.md x`\nb `c @b.md d`']],
      ['b', ['see x <!-- @a.md --> and @b.md', 'see x <!-- old\n@a.md\n--> and @b.md', 'text\n  <!-- @a.md -->\n@b.md', 'text\n\n  <!-- @a.md -->\n@b.md', 'text\n<details>\n@a.md\n</details>\n\n@b.md', '- a\n</details>\nc @a.md\n- b @b.md', '<p>@a.md</p>\n\ntext <b>@b.md</b> <i class="@c.md">x</i>', '- x\n  <!-- @a.md -->\n  @b.md', '- x\n\n  <!-- @a.md -->\n  @b.md', '- <!-- @a.md --> x @b.md', '# T <!-- @a.md -->\n@b.md', 'x <!-- a\n@a.md b --> c @b.md', '<?php\n@a.md\n\nb ?>\n@b.md', '```\na\n    ```\n@a.md\n```\n@b.md', '- </b>\n  @a.md\n- c @b.md', '1. a\n\n   ```\n   @a.md\n   ```\n\n   use `npm @b.md x`\n\nuse `npm @c.md x`', '- a\n\n  <!-- @a.md\n\n  x -->\n  @b.md', '- a\n <!-- @a.md -->\n@b.md', 'x\n\n   <!-- @a.md\n\ny -->\n@b.md']],
      ['c', ['- a\n<details>\nc @a.md\n- b @b.md\n\n@c.md', 'use `a b\n`x` @a.md `y`\n`x` @b.md `y`\n@c.md', 'x <!-- it`s @a.md --> and `@b.md` @c.md', '| a <!-- @a.md --> | b |\n|---|---|\n| <!-- @b.md --> | @c.md |', '# T\n[a]: @a.md\n[b]: @b.md\n@c.md', '<![CDATA[\n@a.md\n\n@b.md\n]]>\n@c.md', 'x <!-- it`s --> and `x @b.md x` @c.md', 'text\n<!-- x @a.md\n\n@b.md -->\n@c.md']],
      ['ab', ['text\n  <details>\n@a.md\n</details>\n\n@b.md', '<details>\n\n- a @a.md\n</details>\n- b @b.md', '- x <!-- a\n  @a.md --> c @b.md', 'x `<!--` @a.md `-->` @b.md', '- `x` @a.md `y` @b.md', '- x\n  <b>@a.md</b> <i title="a @b.md c">y</i>', '- x <!-- @a.md --> @b.md', '- x\n  y <!-- @a.md --> @b.md', '- x <!-- a\n  @a.md b --> c @b.md', '- x\n\n  y <!-- @a.md --> @b.md', '- use `a b\n  x` c\n  @a.md `y @b.md z`', '- a\n      ```\n  @a.md\n      ```\n  @b.md', 'x `a\n- i @b.md\n\nc @a.md ` d']],
      ['bc', ['- a\n  <details>\n  c @a.md\n- b @b.md\n\n@c.md', '- a\n\n  <details>\n  c @a.md\n- b @b.md\n\n@c.md', '| a | b |\n|---|---|\n| `x | @a.md |\n| y` | @b.md |\n\n@c.md']],
      ['abc', ['- item\nuse `a b\n`x` @a.md `y`\n`x` @b.md `y`\n@c.md', '- use `a b\n  `x` @a.md `y`\n  `x` @b.md `y`\n  @c.md', 'text\n  <pre>\n@a.md\n\n@b.md\n</pre>\n@c.md', 'x <!-- @a.md\n\n@b.md --> @c.md', '- p `x` @a.md `y` @b.md\n  q ` @c.md `', '- [ ] x `a @a.md b`\n- [ ] y <!-- a @b.md b -->\n- [x] @c.md']],
    ] as Array<[string, string[]]>) for (const text of texts)
      assert.equal(ruleText(text).names.flatMap((ways) => ways.find((w) => /^[abc]\.md$/.test(w))?.[0] ?? []).sort().join(''), names, JSON.stringify(text));
  });

  it('a name ends where its text ends, and in a piece of code, a tag or a comment there is none', () => {
    const of = (text: string): string[] => ruleText(text).names.map((ways) => ways.at(-1)!);
    for (const text of ['See @x.md.', '@x.md, and', '**@x.md**', '_@x.md_', '> @x.md', '>@x.md', '- @x.md:', '1. a\n   @x.md', '[see @x.md](http://a)', '[@x.md](http://a)', '| @x.md |', '# a\t@x.md!', 'a ` b @x.md', '``` x ``` @x.md', '```\ncode\n```\n@x.md', '- a `\n- b @x.md `', '- a\n\n      code\n\n  @x.md', '    code\n@x.md', 'text\n    @x.md', '<b>x</b> @x.md', '<!-- a --> @x.md', '<div>\n\n@x.md', '- ```\n  code\n\n@x.md', '\\`@x.md'.replace('@', ' @')])
      assert.deepEqual(of(text), ['x.md'], JSON.stringify(text));
    // (where a link leads to is no text – and what only begins like it is)
    for (const text of ['[IMPORTANT]: Read @x.md before you begin', '- [MUST]: follow @x.md', '[^1]: See @x.md', '[a]: b "c" and @x.md', '[a]: <b> @x.md', '[a]: b\n@x.md', '[]: @x.md', 'text\n[a]: @x.md', '[a]: b "open @x.md', '[a]: b # note @x.md', '> [a]: see @x.md', '[a]: @a\n[b]: @b\n@x.md'])
      assert.deepEqual(of(text), ['x.md'], JSON.stringify(text));
    for (const text of ['[a]: @x.md', '- [a]: @x.md', '[a]:\n@x.md', '[a]:\n  @x.md', '[a]: b\n"see @x.md c"', "[a]: b\n  'see @x.md c'", '[a]: b "see @x.md c"', '[a]: b (see @x.md c)', '[a]:@x.md', '> [a]: @x.md', '[a]: @x.md "b"', '[a b]: @x.md', '[a\\]b]: @x.md', '[a]: <b @x.md c>'])
      assert.deepEqual(of(text), [], JSON.stringify(text));
    for (const text of ['`@x.md`', '`cat @x.md now`', '``a ` @x.md``', 'a `b\nc @x.md` d', '```\n@x.md\n```', '~~~\n```\n@x.md\n~~~', '````\n```\n@x.md\n````', '```\n@x.md', '- a\n  ```\n  @x.md\n  ```', '> ```\n> @x.md\n> ```', 'a\n\n    @x.md', 'a\n\n\t@x.md', '<div>\n@x.md\n</div>', '<!-- @x.md -->', 'a\n<!--\n\n@x.md\n-->', '<!-- @x.md', '[a]: @x.md', 'ali@x.md', '(@x.md)', '"@x.md"', '~~@x.md~~', '<pre>\n\n@x.md\n</pre>'])
      assert.deepEqual(of(text), [], JSON.stringify(text));
    // (a comment that stands by itself goes; one in a line, or in a piece of code, is text)
    assert.equal(ruleText('A\n\n<!-- old: @x.md\n\nmore -->\n\nB <!-- in a line --> C\n\n```\n<!-- shown -->\n```\n<!-- a --> D').text, 'A\n\n\nB <!-- in a line --> C\n\n```\n<!-- shown -->\n```\n D');
    assert.equal(ruleText('A <b>\n<!-- it does not end').text, 'A <b>\n<!-- it does not end');
  });

  it('the files the person leaves out are left out as in a session, those a rule names, too', () => {
    const d = project({ 'CLAUDE.md': '@docs/x.md', 'docs/x.md': 'x', 'sub/CLAUDE.md': 's', 'sub/AGENTS.md': 'shared', '.claude/rules/r.md': 'r' });
    const read = (...out: string[]): string[] => start(d, 'sub', { claudeMdExcludes: out });
    const all = ['CLAUDE.md', 'docs/x.md', '.claude/rules/r.md', 'sub/CLAUDE.md'];
    assert.deepEqual(read(), all);
    assert.deepEqual(read('**/project/CLAUDE.md'), ['.claude/rules/r.md', 'sub/CLAUDE.md']);
    assert.deepEqual(read(join(d, 'docs', 'x.md')), all.filter((f) => f !== 'docs/x.md'));
    assert.deepEqual(read('**/.claude/rules/**'), all.filter((f) => !f.includes('rules')));
    assert.equal(start(d, 'sub', { claudeMdExcludes: 'no list' }).length, 4);
    // (also by where it leads)
    put(d, { 'shared/s.md': 's' });
    symlinkSync(join(d, 'shared'), join(d, '.claude', 'rules', 'link'), 'junction');
    assert.ok(read().includes('.claude/rules/link/s.md'));
    assert.deepEqual(read('**/shared/**'), all);
  });

  it('what the person leaves out by its full path is left out: with brackets in it, by the name the folder was opened with, and in the work tree a Jira work has of its own', () => {
    const d = project({ 'CLAUDE.md': 'root', 'web/[id]/CLAUDE.md': 'id', 'web/[id]/a.txt': '', 'web/i/CLAUDE.md': 'i', 'web/i/a.txt': '', '.claude/settings.json': '{"claudeMdExcludes":["**/web/i/CLAUDE.md"]}', '.claude/settings.local.json': '{ broken' });
    const of = (at: string, ...out: string[]): string[][] => { const r = new ProjectRules(at, { claudeMdExcludes: out }); const told = new Set<string>(); return [r.atStart(told), r.withFile(join(at, 'web', '[id]', 'a.txt'), told), r.withFile(join(at, 'web', 'i', 'a.txt'), told)].map((x) => x.map((r) => r.text)); };
    // (… those a project leaves out itself, too: of its settings only this is read)
    assert.deepEqual(of(d), [['root'], ['id'], []]);
    for (const out of [join(d, 'web', '[id]', 'CLAUDE.md'), '**/[id]/CLAUDE.md', join(d, 'web', '[id]', '**')]) assert.deepEqual(of(d, out), [['root'], [], []], out);
    for (const name of ['Proje [2024]', 'a+(b)', '@(x) !(y)']) {
      const link = join(d, '..', name);
      symlinkSync(d, link, 'junction');
      for (const out of [join(link, 'CLAUDE.md'), join(d, 'CLAUDE.md')]) assert.deepEqual(of(link, out), [[], ['id'], []], out);
    }
    const git = (...args: string[]): void => void execFileSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@b', ...args], { cwd: d, stdio: 'pipe' });
    rmSync(join(d, '.git'), { recursive: true, force: true });
    git('init', '-q');
    git('add', '.');
    git('commit', '-qm', 'x');
    // (a repository inside of it is none that was made from it)
    put(d, { 'sub/.git': 'gitdir: ../.git/modules/sub\n', 'sub/CLAUDE.md': 'sub' });
    assert.deepEqual(new ProjectRules(join(d, 'sub'), { claudeMdExcludes: [join(d, 'CLAUDE.md')] }).atStart(new Set()).map((r) => r.text), ['sub']);
    const tree = join(d, '..', 'elsewhere', 'ABC-1');
    git('worktree', 'add', '-q', '-b', 'ABC-1', tree);
    for (const [out, left] of [[join(d, 'CLAUDE.md'), [[], ['id'], []]], [join(d, 'web', '**'), [['root'], [], []]], [`**/${basename(d)}/CLAUDE.md`, [[], ['id'], []]], [join(tree, 'CLAUDE.md'), [[], ['id'], []]], [join(d, '..', 'other', 'CLAUDE.md'), [['root'], ['id'], []]]] as Array<[string, string[][]]>) assert.deepEqual(of(tree, out), left, out);
  });

  it('a pattern means what it means to Claude Code (each was tried with it)', () => {
    const at = process.platform === 'win32' ? 'C:\\w\\project\\' : '/w/project/';
    const files = ['CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md', '.claude/rules/r.md', 'sub/CLAUDE.md'].map((f) => at + (process.platform === 'win32' ? f.replaceAll('/', '\\') : f));
    const left = (p: string): number[] => files.flatMap((f, i) => (leftOut([p])(f) ? [i] : []));
    for (const [pattern, out] of [
      [`${at}CLAUDE.md`, [0]], ['**/project/CLAUDE.md', [0]], ['**/CLAUDE.md', [0, 2, 4]], ['CLAUDE.md', []], ['**/project/**', [0, 1, 2, 3, 4]], ['**/project/*.md', [0, 1]],
      ['**/{sub,x}/CLAUDE.md', [4]], ['**/CLAUDE*.md', [0, 1, 2, 4]], ['**/CLAUDE.m?', [0, 2, 4]], [`${at}sub/`, []], [at, []], ['**/oject/CLAUDE.md', []], ['**/[st]ub/*.md', [4]],
      ['!**/sub/CLAUDE.md', [0, 1, 2, 3]], ['../CLAUDE.md', []], ['', []], ['**/[', []], ['**/CLAUDE(md', []], ['**/a,b', []],
      ['**/@(CLAUDE|X).md', [0, 2, 4]], ['**/!(CLAUDE).md', [3]], ['**/CLAUDE.md ', []], ['**/\\CLAUDE.md', []], ['**/+(r|s).md', [3]], ['**/(r|s).md', [3]], ['**/?(x)r.md', [3]], ['!(**/r.md)', [0, 1, 2, 4]], ['**/[^C]*.md', [3]], ['**/[[:upper:]]*.md', process.platform === 'win32' ? [] : [0, 1, 2, 4]],
      ['**/r.md/**', [3]], ['**/{r,{s,CLAUDE}}.md', [0, 2, 3, 4]], ['**/{r}.md', []], ['**/r{,x}.md', [3]], ['**CLAUDE.md', []], ['**/rules', []], ['**/rules/*/*.md', []], ['**/*.local.md', [1]], ['**//CLAUDE.md', []],
    ] as Array<[string, number[]]>) assert.deepEqual(left(pattern), out, pattern);
    assert.ok(leftOut(['/p (x86)/*.md'])('/p (x86)/a.md'), 'a folder may be called so');
  });

  it('those of a folder below come with the first file of it, the outer one first; a file the agent reads itself is not told beside it', () => {
    const d = project({ 'CLAUDE.md': 'root @docs/x.md', 'docs/x.md': 'x', 'api/CLAUDE.md': 'api @../docs/x.md', 'api/.claude/rules/r.md': 'rule', 'api/v1/CLAUDE.local.md': 'v1', 'api/v2/a.txt': '' });
    const rules = new ProjectRules(d);
    const told = new Set<string>();
    rules.atStart(told);
    const of = (file: string, known = told): string[] => names(d, rules.withFile(join(d, file), known));
    assert.deepEqual([of('a.txt'), of('../beside/a.txt')], [[], []]);
    assert.deepEqual(of('api/v1/deep/new.ts'), ['api/CLAUDE.md', 'api/.claude/rules/r.md', 'api/v1/CLAUDE.local.md'], 'what the agent knows already is not told again');
    assert.deepEqual([of('api/v1/deep/new.ts'), of('api/v2/a.txt')], [[], []]);
    // (what it names is another file: the model saw only its name)
    const fresh = new Set<string>();
    assert.deepEqual(of('api/CLAUDE.md', fresh), ['docs/x.md', 'api/.claude/rules/r.md']);
    put(d, { 'api/CLAUDE.md': 'api, as the agent wrote it @../docs/y.md', 'docs/y.md': 'y' });
    assert.deepEqual([of('api/v2/a.txt', fresh), of('api/v2/a.txt', fresh)], [['docs/y.md'], []]);
    assert.deepEqual(names(d, new ProjectRules(d, { claudeMdExcludes: ['**/api/CLAUDE.md', '**/r.md'] }).withFile(join(d, 'api', 'v1', 'x'), new Set())), ['api/v1/CLAUDE.local.md']);
  });

  it('a file outside of the folder it works in brings none; a rule that was changed is told as it is now', () => {
    const d = project({ '.claude/rules/ts.md': '---\npaths: "**/*.ts"\n---\nts', 'api/a.ts': '', 'web/CLAUDE.md': 'web', 'web/a.ts': '', 'api/CLAUDE.md': 'old' });
    const rules = new ProjectRules(join(d, 'api'));
    for (const f of ['web/a.ts', '../elsewhere.ts']) assert.deepEqual(rules.withFile(join(d, f), new Set()), [], f);
    assert.deepEqual(names(d, rules.withFile(join(d, 'api/a.ts'), new Set())), ['.claude/rules/ts.md']);
    assert.deepEqual(rules.atStart().map((r) => r.text), ['old']);
    put(d, { 'api/CLAUDE.md': 'newer' });
    assert.deepEqual(rules.atStart().map((r) => r.text), ['newer']);
  });

  it('a file with two names is told once, and a link that leads nowhere, to itself or round in a circle ends nothing', () => {
    const d = project({ 'CLAUDE.md': 'root @docs/two/one.md @docs/one/one.md', 'docs/one/one.md': 'one', '.claude/rules/a.md': 'a', 'api/CLAUDE.md': 'api', 'api/a.txt': '' });
    const link = (to: string, at: string): void => symlinkSync(join(d, to), join(d, at), 'junction');
    link('docs/one', 'docs/two');
    link('.claude/rules', '.claude/rules/again');
    link('.claude/rules', '.claude/rules/and-again');
    link('.claude/rules/nowhere', '.claude/rules/nowhere');
    link('gone', '.claude/rules/gone');
    link('api', 'alias');
    const rules = new ProjectRules(d);
    const told = new Set<string>();
    assert.deepEqual(names(d, rules.atStart(told)), ['CLAUDE.md', 'docs/two/one.md', '.claude/rules/a.md']);
    assert.deepEqual([rules.withFile(join(d, 'alias', 'a.txt'), told).length, rules.withFile(join(d, 'api', 'a.txt'), told).length], [1, 0]);
    // (opened through a link: the repository it is in is above where that leads)
    symlinkSync(join(d, 'api'), join(d, '..', 'opened'), 'junction');
    assert.deepEqual(names(d, new ProjectRules(join(d, '..', 'opened')).atStart()), ['CLAUDE.md', 'docs/two/one.md', '.claude/rules/a.md', 'api/CLAUDE.md']);
  });

  it('rules a link brings from outside the project are not told, as where nobody was asked about them', () => {
    const d = project({ '.claude/rules/a.md': 'a' });
    put(join(d, '..'), { 'elsewhere/key.md': 'NOT THIS' });
    symlinkSync(join(d, '..', 'elsewhere'), join(d, '.claude', 'rules', 'shared'), 'junction');
    if (process.platform !== 'win32') symlinkSync(join(d, '..', 'elsewhere', 'key.md'), join(d, '.claude', 'rules', 'b.md'));
    assert.deepEqual(start(d), ['.claude/rules/a.md']);
  });

  it('the files of a rule are read as Claude Code reads that YAML (each was tried with it: 113 forms, and more than a thousand heads made by chance)', () => {
    const [src, all] = [['src'], undefined];
    for (const [head, is] of [
      // notes, quotes, lists over several lines
      ['paths:\n  - "src/**"   # backend code', src], ['paths: "src/**" # backend', src], ["paths: 'src/**'  # it's", src], ['paths: src/** # x', src], ['paths: [\n  "src/**",\n  "lib/**"\n]', ['src', 'lib']], ['paths:\n  [\n    "src/**",\n    "lib/**",\n  ]', ['src', 'lib']],
      ['paths:\n  "src/**"', src], ['paths:\n  src/**', src], ['paths:\n- src/**\n- lib/**', ['src', 'lib']], ['paths:\n  - - src/**\n    - lib/**', ['src', 'lib']], ['paths:\n  -\n    src/**', src], ['"paths": src/**', src], ["'paths' : src/**", src], ['paths: [src/**, [lib/**]] # x', ['src', 'lib']],
      ['paths: src/**,\n  lib/**', ['src', 'lib']], ['paths: "src/**,\n  lib/**"', ['src', 'lib']], ['paths: >-\n  src/**,\n  lib/**', ['src', 'lib']], ['paths: |\n  src/**', src], ['paths: &a src/**', src], ['paths: !!str src/**', src], ['paths: "src\\x2f**"', src], ["paths: 'it''s/**'", ["it's"]], ['paths: src/*.{ts,tsx}, lib/**', ['src/*.{ts,tsx}', 'lib']],
      ['description: |\n  paths: lib/**\n\n  x\npaths: src/**', src], ['metadata:\n  paths: lib/**\npaths: src/**', src], ['paths: lib/**\npaths: src/**', src], ['  paths: src/**', src], ['x: 1\n# paths: lib/**\npaths: src/**\n...\n', src],
      // nothing in it, or no text
      ['', all], ['x: y', all], ['paths:', all], ['paths: []', all], ['paths: ~', all], ['paths: true', all], ['paths: 12', all], ['paths: {a: b}', all], ['paths: {}', all], ['paths: [1, null]', all], ['paths: ""', all], ['paths: "**"', all], ['paths: ["**", "**/**"]', all], ['paths: -', all], ['Paths: src/**', all], ['just words', all],
      // a pattern that is no YAML is put in quotes, and the rest of the line with it …
      ['paths: *.ts', ['*.ts']], ['paths: {src,lib}/**', ['{src,lib}']], ['paths: **/*.ts, *.js', ['**/*.ts', '*.js']], ['description: a: b\npaths: src/**', src], ['description: a: b\npaths: src/** # x', ['src/** # x']], ['paths: [*.ts]', ['[*.ts]']], ['paths: "src/**" x', ['"src/**" x']],
      // … but for a list or a quoted text that is right by itself
      ['description: a: b\npaths: ["src/**"]', src], ['description: a: b\npaths: "src/**" # x', src], ['description: a: b\npaths:\n  - src/**', src], ['globs: *.ts\npaths: []', all],
      // what is no YAML either way says nothing: the rule holds for every file
      ['paths: "src/**", "lib/**"', all], ['paths:\n  - *.ts', all], ['paths: a\n b: c', all], ['paths:\n  - src/**\n lib/**', all], ['x: [\npaths: src/**', src], ['paths: src/**\nfoo', all], ['x: "a\npaths: src/**', all], ['x: {a: b} c\n  d: e\npaths: src/**', all],
      // lines, notes and marks in odd places
      ['paths: >\n  src/**\n\n  lib/**', ['src/**\nlib']], ['paths: |\n  src/**\n  lib/**', ['src/**\nlib']], ['paths: >\n  src/**\n  lib/**', ['src/** lib']], ['paths: "src/**,\n\n  lib/**"', ['src', 'lib']], ['paths: [src/**,, lib/**]', ['[src', 'lib/**]']], ['paths: ["src/**" "lib/**"]', ['["src/**" "lib/**"]']], ['x:\npaths: src/**', src], ['paths: !!str 12', ['12']],
      ['paths: &a "src/**" # x', src], ['paths: !foo src/**', src], ['paths: [\n"src/**"\n]', all], ['paths: src/** # x\n  lib/**', all], ['paths: |\n    src/**,\n  lib/**', all], ['  paths: src/**\nx: y', all], ['paths: [a: b, src/**]', src], ['paths: [src/** # x\n  ]', src],
      ['paths: {src/**}', all], ['paths: [\'src/**\', "lib/**" ,]', ['src', 'lib']], ['paths: [src/**, a: ]', src], ['paths: [src/**] x', ['[src/**] x']], ['paths: [src/**]# x', ['[src/**]# x']], ['paths: "src/**"\n  lib/**', all], ['paths:\n  - "src/**"\n    - lib/**', all], ['paths:\n  - a: b\n  - src/**', src],
      ['paths:\n  -   src/**\n  -	lib/**', ['src', 'lib']], ['paths: |2\n    src/**', src], ['paths: >- # x\n  src/**,\n  lib/**', ['src', 'lib']], ['paths: > x\n  src/**', all], ['paths:\n  # x\n  - src/**\n\n  # y\n  - lib/**\n# z', ['src', 'lib']], ['paths:    \n  - src/**', src], ['paths:\n - src/**\nx:\n - lib/**', src], ['"paths" : "src/**"', src],
      ['paths : src/**', src], ['paths: src/**\n\n\nx: y', src], ['paths: src/**:x', ['src/**:x']], ['paths: src/**: x', ['src/**: x']], ['paths:src/**', all], ['paths: "src/**\\\n  /*.ts"', ['src/**/*.ts']], ['paths: \'src/**\n\n  \'', src],
      ['\npaths: # c\n- - "./src/**" # c\n# c\n-  "-x" \n# c\n- src/**#x #c\nglobs: src/**\nalwaysApply: true\nglobs: src/**', ['./src', '-x', 'src/**#x']], ['paths: #src', all], ['name: x # y\npaths: &x src dir/**', ['src dir']], ['paths: |2\n\tC:\\src\\**', all], ['paths: |2\n src/**#x', all],
      // a tab at the beginning is as far in as two blanks, but for a list in brackets and a long text of the outermost map; behind a blank it is none
      ['paths:\n\t- "src/**"\n\t- "lib/**"', ['src', 'lib']], ['paths:\n\t\t- src/**', src], ['paths:\n\t  - src/**\n\t  - lib/**', ['src', 'lib']], ['metadata:\n\ta: b\npaths: src/**', src], ['paths:\n\t- src/**\n  - lib/**', ['src', 'lib']], ['paths:\n  - src/**\n\t- lib/**', ['src', 'lib']], ['m:\n\t- a: b\n\t\tc: d\npaths: src/**', src], ['paths:\n - src/**\n\t- lib/**', ['src/** - lib']],
      ['paths:\n\t- src/**\n- lib/**', all], ['m:\n a: b\n\tc: d\npaths: src/**', all], ['paths:\n  \t- src/**', all], ['paths:\n\tsrc/**,\n\tlib/**', ['src', 'lib']], ['m:\n\ta: |\n\t\tx\n\tc: d\npaths: src/**', src], ['m: |\n\tx\npaths: src/**', all], ['paths: [\n\tsrc/**,\n\tlib/**]', all], ['paths: [\n  src/**\n\t]', src], ['m:\n\tk: [\n\t\ta]\npaths: src/**', src],
    ] as Array<[string, string[] | undefined]>) assert.deepEqual(ruleHead(`---\n${head}\n---\nText.`), { ...(is ? { paths: is } : {}), body: 'Text.' }, JSON.stringify(head));
  });

  it('where the head of a rule ends: at the first "---" behind it, also with nothing between them', () => {
    for (const [whole, paths, body] of [
      ['---\n---\n# Title\n\nfirst\n\n---\n\nsecond', undefined, '# Title\n\nfirst\n\n---\n\nsecond'], ['---\r\npaths: a\r\n---\r\nx\r\ny', ['a'], 'x\ny'], ['\uFEFF---\npaths: a\n---\nx', ['a'], 'x'], ['---   \n\npaths: a\n---   \n\nx', ['a'], 'x'],
      ['---\npaths: a\n--- x\ny', ['a'], 'x\ny'], ['---\npaths: a---b\n---\nx', ['a'], 'b\n---\nx'], ['---\npaths: a\n---', ['a'], ''], ['--- x\npaths: a\n---\nx', undefined, '--- x\npaths: a\n---\nx'], ['text\n---\npaths: a\n---', undefined, 'text\n---\npaths: a\n---'], ['---\npaths: a\n', undefined, '---\npaths: a\n'], ['', undefined, ''],
    ] as Array<[string, string[] | undefined, string]>) assert.deepEqual(ruleHead(whole), { ...(paths ? { paths } : {}), body }, JSON.stringify(whole));
  });

  it('a head made to keep it busy does not', () => {
    const began = Date.now();
    for (const head of ['x: [' + '['.repeat(100_000), `x: "${'\\'.repeat(200_001)}`, `paths: ${'a '.repeat(200_000)}: b`, `${'- '.repeat(20_000)}x`, `paths: ${' '.repeat(300_000)}x: y`, `"${'a'.repeat(200_000)}`, `paths: [${'!a '.repeat(100_000)}]`, `x: ${'&a '.repeat(50_000)}`, `paths: >\n${'  a\n\n'.repeat(100_000)}`, `paths: '${"''".repeat(200_000)}`, `${'a'.repeat(200_000)}\n: x`, `paths: [${'a, '.repeat(100_000)}`, `paths:\n${Array.from({ length: 3000 }, (_, i) => `${' '.repeat(i + 1)}- a: b`).join('\n')}`])
      assert.doesNotThrow(() => ruleHead(`---\n${head}\n---\nx`));
    assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);
  });

  it('a file made to keep it busy does not', () => {
    const blanks = ' '.repeat(300_000);
    const d = project({
      'CLAUDE.md': `---\na: x${blanks}y\nb: >\n${'  z\n'.repeat(200_000)}---\nroot`, '.claude/rules/p.md': `---\npaths: ["${'**/a*'.repeat(300)}b", "${'{a,b}'.repeat(40)}"]\n---\nrule`,
      '.claude/rules/t.md': `${'`'.repeat(1000)} ${'` `` '.repeat(50_000)}\n${'<!-- '.repeat(100_000)}-->\n@${'.'.repeat(200_000)}x\n${'[@'.repeat(50_000)}\n${'- '.repeat(50_000)}\n-${blanks}`, 'a.txt': '',
    });
    const began = Date.now();
    const rules = new ProjectRules(d);
    assert.deepEqual(names(d, rules.atStart()), ['CLAUDE.md', '.claude/rules/t.md']);
    assert.deepEqual(names(d, rules.withFile(join(d, 'a'.repeat(200)), new Set())), []);
    assert.ok(Date.now() - began < 5000, `${Date.now() - began} ms`);
    // (so many patterns hold for every file, and are not tried one by one; those of the other rules are)
    put(d, { '.claude/rules/p.md': '---\npaths: "*.md"\n---\nsmall', '.claude/rules/q.md': `---\npaths:\n${`  - "${'{*a,*e}'.repeat(9)}"\n`.repeat(1500)}---\nmany` });
    const busy = Date.now();
    const many = new ProjectRules(d);
    assert.deepEqual(names(d, many.atStart()), ['CLAUDE.md', '.claude/rules/q.md', '.claude/rules/t.md']);
    for (const f of ['a', 'b', 'c']) assert.deepEqual(names(d, many.withFile(join(d, `${f}.md`), new Set())), ['.claude/rules/p.md']);
    put(d, { '.claude/rules/q.md': '---\npaths: "*.txt"\n---\nfew now' });
    assert.deepEqual(names(d, many.withFile(join(d, 'a.txt'), new Set())), ['.claude/rules/q.md']);
    assert.ok(Date.now() - busy < 5000, `${Date.now() - busy} ms`);
    // (long ones count as several: 20 KB with a few "{a,b}" in front are megabytes, and took all the memory there is)
    const long = Date.now();
    put(d, { '.claude/rules/q.md': `---\npaths: "${'{a,b}'.repeat(9)}${'x'.repeat(150_000)}"\n---\nlong`, '.claude/rules/r.md': `---\npaths: "{${'a,'.repeat(150_000)}a}"\n---\nwide`, '.claude/rules/s.md': `---\npaths: "${'**/'.repeat(3000)}s.txt"\n---\ndeep` });
    assert.deepEqual(names(d, many.withFile(join(d, ...'a'.repeat(100), 's.txt'), new Set())), ['.claude/rules/s.md']);
    assert.ok(Date.now() - long < 2000, `${Date.now() - long} ms`);
    // (… also where each of them is not too long by itself)
    const some = project({ '.claude/rules/q.md': `---\npaths:\n${`  - "${'{a,b}'.repeat(9)}${'x'.repeat(400)}"\n`.repeat(19)}---\nlong` });
    assert.deepEqual(start(some), ['.claude/rules/q.md']);
    put(d, { '.claude/rules/q.md': 'q', '.claude/rules/r.md': 'r', '.claude/rules/s.md': 's' });
    // (and one of many MB is no text anybody wrote)
    put(d, { 'CLAUDE.md': 'x'.repeat(5_000_000) });
    assert.deepEqual(start(d), ['.claude/rules/q.md', '.claude/rules/r.md', '.claude/rules/s.md', '.claude/rules/t.md']);
    put(d, { 'CLAUDE.md': 'a\0b' });
    assert.equal(new ProjectRules(d).atStart()[0]!.text, 'ab');
  });

  it('the files a command shows: of one that only reads, by itself or behind another', () => {
    const d = project({ 'api/a.txt': '', 'b c.txt': '' });
    const [a, b] = [join(d, 'api', 'a.txt'), join(d, 'b c.txt')];
    for (const [command, files] of [
      ['cat api/a.txt', [a]], ['head -5 "api/a.txt"', [a]], ["sed -n '1,3p' api/a.txt", [a]], ["tail -n 3 'b c.txt'", [b]], ['grep -n x api/a.txt "b c.txt"', [a, b]], [`cat ${a}`, [a]],
      ['cat api', []], ['cat nothing', []], ['sed -i s/a/b/ api/a.txt', []], ['cat api/a.txt | head', []], ['cat api/a.txt; cat "b c.txt"', [a, b]], ['echo x && cat api/a.txt && npm test', [a]], ['cat "b c.txt" && cd api && cat a.txt', [b]], ['cat api/a.txt & cat api/a.txt', []], ['cat api/a.txt > x', []], ['cat $F api/a.txt', []], ['rm api/a.txt', []], ['', []],
      // (a word may be longer than a name can be)
      [`grep -E "${'x'.repeat(300)}" api/a.txt`, [a]], [`cat > y <<'E'\nx; type = "${'ş'.repeat(5000)}"\nE`, []],
    ] as Array<[string, string[]]>) assert.deepEqual(filesShown(command, d), files, command);
  });

  it('told by a hook they are whole, also where Claude Code put them into a file and shows how they begin – and nothing else of the computer is', () => {
    const whole = `${TOLD}:\n\n${'- a rule\n'.repeat(2000)}the last one`;
    const d = project({ 'tool-results/hook-1a-SubagentStart-2b-additionalContext.txt': `${whole}\n`, 'tool-results/hook-3c-PreToolUse-4d-additionalContext.txt': 'what a hook of the project said', 'secret.txt': `${TOLD}, they say: the secret` });
    const cut = (file: string): string => `<persisted-output>\nOutput too large (17.6KB). Full output saved to: ${join(d, file)}\n\nPreview (first 2KB):\n${whole.slice(0, 2000)}\n...\n</persisted-output>`;
    const said = (text: string, tool = false): string => JSON.stringify(toChat({ messages: tool
      ? [{ role: 'assistant', content: [{ type: 'tool_use', id: 'c', name: 'Read', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'c', content: text }] }]
      : [{ role: 'user', content: [{ type: 'text', text: `<system-reminder>\nSubagentStart hook additional context: ${text}\n</system-reminder>` }, { type: 'text', text: 'Hello' }] }] }).chat.messages);
    const [mine, its] = ['hook-1a-SubagentStart-2b-additionalContext.txt', 'hook-3c-PreToolUse-4d-additionalContext.txt'].map((f) => cut(`tool-results/${f}`));
    assert.ok(said(mine!).includes(JSON.stringify(whole).slice(1, -1)) && !/persisted-output/.test(said(mine!)));
    assert.equal(said(`${mine} and ${mine}`).split('the last one').length, 3);
    for (const other of [its!, cut('secret.txt'), cut('tool-results/hook-gone-additionalContext.txt')]) assert.ok(said(other).includes(JSON.stringify(other).slice(1, -1)), other.slice(0, 200));
    // (what a file has that the agent reads stays as it is)
    assert.ok(said(mine!, true).includes(JSON.stringify(mine).slice(1, -1)));
  });
});
