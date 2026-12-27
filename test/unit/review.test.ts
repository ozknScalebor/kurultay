import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { commentBody, REVIEW_MARK, summaryBody } from '../../src/desktop/reviews.js';
import { gitlabBase, GitLabMrs, type GitLabError } from '../../src/integrations/gitlab-mr.js';
import { BUILTIN_REVIEW_SKILLS } from '../../src/review/builtin.js';
import { anchor, carried, changedRanges, excerpt, hunkExcerpt, numbered, ownHunks, parseDiff } from '../../src/review/diff.js';
import { cppStandard, detectLanguages, javaVersion, languageOf, satisfies, versionOf } from '../../src/review/language.js';
import { applicable, chooseSkills, reviewSkills, skillsSection, type ReviewSkill } from '../../src/review/skills.js';
import { SkillRegistry } from '../../src/skills/skills.js';
import { startMockServer } from '../../src/mock/server.js';
import { KeyedQueue } from '../../src/util/async.js';
import { caps, config, routerFor, stateOf, tmpProject } from '../helpers.js';

const DIFF = `diff --git a/src/a.cpp b/src/a.cpp
index 1111111..2222222 100644
--- a/src/a.cpp
+++ b/src/a.cpp
@@ -10,7 +10,8 @@ int total(const std::vector<int>& v) {
   int sum = 0;
-  for (int i = 0; i <= v.size(); i++) {
+  for (size_t i = 0; i < v.size(); i++) {
+    // every element once
     sum += v[i];
   }
   return sum;
 }
@@ -40,3 +41,4 @@ void done() {
   log("done");
+  flush();
 }
\\ No newline at end of file
diff --git a/old/name.h b/new/name.h
similarity index 90%
rename from old/name.h
rename to new/name.h
index 3333333..4444444 100644
--- a/old/name.h
+++ b/new/name.h
@@ -1,3 +1,3 @@
 #pragma once
-int f();
+long f();
 int g();
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 5555555..0000000
--- a/gone.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-one
-two
diff --git a/img.png b/img.png
new file mode 100644
index 0000000..6666666
Binary files /dev/null and b/img.png differ
diff --git a/moved only.txt b/moved to.txt
similarity index 100%
rename from moved only.txt
rename to moved to.txt
diff --git "a/t\\303\\274rk\\303\\247e.txt" "b/t\\303\\274rk\\303\\247e.txt"
new file mode 100644
index 0000000..7777777
--- /dev/null
+++ "b/t\\303\\274rk\\303\\247e.txt"
@@ -0,0 +1,2 @@
+bir
+iki
`;

describe('review: the diff of a merge request', () => {
  const files = parseDiff(DIFF);
  const by = (p: string) => files.find((f) => f.path === p)!;

  it('reads every file: changed, renamed, deleted, binary, renamed without a change, a quoted path', () => {
    assert.deepEqual(
      files.map((f) => [f.path, f.oldPath, f.status, f.binary, f.added, f.removed]),
      [
        ['src/a.cpp', 'src/a.cpp', 'modified', false, 3, 1],
        ['new/name.h', 'old/name.h', 'renamed', false, 1, 1],
        ['gone.txt', 'gone.txt', 'deleted', false, 0, 2],
        ['img.png', 'img.png', 'added', true, 0, 0],
        ['moved to.txt', 'moved only.txt', 'renamed', false, 0, 0],
        ['türkçe.txt', 'türkçe.txt', 'added', false, 2, 0],
      ],
    );
    assert.equal(parseDiff('').length, 0);
    assert.equal(parseDiff('not a diff\nat all').length, 0);
  });

  it('knows the lines of the new file: added ones, and unchanged ones with the old line beside them', () => {
    const a = by('src/a.cpp');
    assert.deepEqual(a.lines.get(11), { line: 11, kind: 'add', text: '  for (size_t i = 0; i < v.size(); i++) {' });
    assert.deepEqual(a.lines.get(12), { line: 12, kind: 'add', text: '    // every element once' });
    // after one removed and two added lines the old file is one line behind
    assert.deepEqual(a.lines.get(13), { line: 13, old: 12, kind: 'context', text: '    sum += v[i];' });
    assert.deepEqual(a.lines.get(10), { line: 10, old: 10, kind: 'context', text: '  int sum = 0;' });
    assert.deepEqual(a.lines.get(42), { line: 42, kind: 'add', text: '  flush();' });
    assert.deepEqual(a.lines.get(43), { line: 43, old: 41, kind: 'context', text: '}' });
    assert.equal(a.lines.get(20), undefined, 'a line between the hunks is not part of the change');
    assert.equal(by('gone.txt').lines.size, 0, 'a deleted file has no new lines');
    assert.equal(changedRanges(a), '10-16, 41-43');
    assert.equal(changedRanges(a, true), '11-12, 42');
    assert.equal(changedRanges(by('img.png')), '');
  });

  it('puts a comment on its line, on the nearest line of the change when it is a little off, and nowhere when it is far', () => {
    const a = by('src/a.cpp');
    assert.equal(anchor(a, 11)?.line, 11);
    assert.equal(anchor(a, 18)?.line, 16, 'two lines after the hunk: its last line');
    assert.equal(anchor(a, 8)?.line, 10);
    assert.equal(anchor(a, 39)?.line, 41);
    assert.equal(anchor(a, 25), undefined);
    assert.equal(anchor(a, 20, 0), undefined);
    assert.equal(anchor(by('gone.txt'), 1), undefined);
    assert.deepEqual(excerpt(a, 12).map((l) => [l.line, l.kind]), [[10, 'context'], [11, 'add'], [12, 'add'], [13, 'context']]);
    assert.deepEqual(excerpt(a, 10).map((l) => l.line), [10, 11], 'nothing before the first line of the hunk');
  });

  it('shows the reviewer the change with the new file\'s line numbers', () => {
    assert.equal(
      numbered(by('src/a.cpp')),
      [
        '### src/a.cpp',
        '@@ line 10 · int total(const std::vector<int>& v) {',
        '    10    int sum = 0;',
        '-         for (int i = 0; i <= v.size(); i++) {',
        '+   11    for (size_t i = 0; i < v.size(); i++) {',
        '+   12      // every element once',
        '    13      sum += v[i];',
        '    14    }',
        '    15    return sum;',
        '    16  }',
        '@@ line 41 · void done() {',
        '    41    log("done");',
        '+   42    flush();',
        '    43  }',
      ].join('\n'),
    );
    assert.match(numbered(by('new/name.h')), /^### new\/name\.h \(renamed from old\/name\.h\)\n@@ line 1\n {5}1 {2}#pragma once\n- {7}int f\(\);\n\+ {4}2 {2}long f\(\);/);
    assert.equal(numbered(by('img.png')), '### img.png (new file)\n(binary file)');
    assert.match(numbered(by('gone.txt')), /^### gone\.txt \(deleted\)\n@@ line 0\n- {7}one\n- {7}two$/);
  });
});

describe('review: where a line of an older commit stands now', () => {
  /** `lines` as they were, and after a change: each line's place now, as text (`gone`: the line with the text that took its place) */
  const now = (was: string[], is: string[], to = 'a.txt') => {
    const dir = tmpProject({ 'a.txt': was.join('\n') + '\n', 'other.txt': 'x\n' }, { git: true, prefix: 'k-carried-' });
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
    git('add', '-A');
    git('commit', '-qm', 'before');
    const before = git('rev-parse', 'HEAD').trim();
    if (to !== 'a.txt') git('mv', 'a.txt', to);
    writeFileSync(join(dir, to), is.join('\n') + '\n');
    git('add', '-A');
    git('commit', '-qm', 'change', '--allow-empty');
    const files = parseDiff(git('diff', '-M', '--unified=3', before, 'HEAD'));
    assert.deepEqual(carried(files, { path: 'other.txt', line: 1 }), { path: 'other.txt', line: 1 });
    return was.map((_, i) => carried(files, { path: 'a.txt', line: i + 1 }));
  };
  const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`);

  it('along with what is added and taken out above it, also in a file with another name; a changed line keeps its place', () => {
    const was = lines(40);
    const is = ['new 1', 'new 2', ...was.slice(0, 9), 'line ten', ...was.slice(10, 20), ...was.slice(23, 38), 'more', 'line 39', 'line 40', 'end'];
    for (const to of ['a.txt', 'b.txt']) {
      const at = now(was, is, to);
      assert.ok(at.every((x) => x?.path === to));
      was.forEach((text, i) => {
        if (is.includes(text)) assert.equal(is[at[i]!.line - 1], text, `${to}: ${text}`);
      });
      assert.equal(is[at[9]!.line - 1], 'line ten');
      // (three lines that are gone: where they were)
      assert.deepEqual(at.slice(20, 23).map((x) => is[x!.line - 1]), ['line 24', 'line 24', 'line 24']);
    }
  });

  it('the file is gone, or its end is', () => {
    const dir = tmpProject({ 'a.txt': 'one\ntwo\n', 'b.txt': 'x\n' }, { git: true, prefix: 'k-carried-' });
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
    git('add', '-A');
    git('commit', '-qm', 'before');
    git('rm', '-q', 'a.txt');
    assert.equal(carried(parseDiff(git('diff', 'HEAD', '-M')), { path: 'a.txt', line: 2 }), undefined);
    assert.deepEqual(now(lines(10), lines(6)).map((x) => x!.line), [1, 2, 3, 4, 5, 6, 6, 6, 6, 6]);
  });
});

describe('review: what the commits since the last review change of the merge request itself', () => {
  const lines = (n: number, change: Record<number, string | null> = {}) => Array.from({ length: n }, (_, i) => (i + 1 in change ? change[i + 1] : `line ${i + 1}`)).filter((l) => l !== null).join('\n') + '\n';
  /** base and head at the last review, base and head now: the hunks that are left of the diff between the two heads */
  const left = (v: { base: string; head: string; base2: string; head2: string }) => {
    const dir = tmpProject({}, { git: true, prefix: 'k-own-' });
    const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: dir, encoding: 'utf8' });
    const at = Object.fromEntries(Object.entries(v).map(([name, text]) => {
      writeFileSync(join(dir, 'a.txt'), text);
      git('add', '-A');
      git('commit', '-qm', name, '--allow-empty');
      return [name, git('rev-parse', 'HEAD').trim()];
    }));
    const diff = (from: string, to: string) => parseDiff(git('diff', '-M', '--unified=3', at[from]!, at[to]!))[0];
    return ownHunks(diff('head', 'head2')!, diff('base2', 'head2'), diff('base', 'head'));
  };
  const own = (v: Parameters<typeof left>[0]): string[] | undefined => {
    const f = left(v);
    if (!f) return undefined;
    assert.equal(f.added, [...f.text.matchAll(/^\+(?!\+\+)/gm)].length);
    return f.text.split('\n').filter((l) => /^[+-](?![+-]{2} )/.test(l));
  };

  it('a hunk that only the target branch brought in is left out, one of the merge request stays', () => {
    const v = { base: lines(60), head: lines(60, { 10: 'mine' }), base2: lines(60, { 40: 'theirs', 5: null }), head2: '' };
    assert.deepEqual(own({ ...v, head2: lines(60, { 10: 'mine, again', 40: 'theirs', 5: null }) }), ['-mine', '+mine, again']);
    assert.deepEqual(own({ ...v, base2: lines(60, { 40: 'theirs' }), head2: lines(60, { 10: 'mine, again', 40: 'theirs' }) }), ['-mine', '+mine, again']);
    assert.equal(own({ ...v, base2: lines(60, { 40: 'theirs' }), head2: lines(60, { 10: 'mine', 40: 'theirs' }) }), undefined);
  });

  it('within a hunk that stays, what others wrote is shown as it is now, unchanged; every line keeps its number, before and after', () => {
    const base = lines(20);
    const text = left({ base, head: lines(20, { 8: 'mine' }), base2: lines(20, { 8: 'theirs', 11: 'theirs, near' }), head2: lines(20, { 8: 'both', 11: 'theirs, near' }) })!;
    assert.deepEqual([text.added, text.removed], [1, 1]);
    assert.match(numbered(text), /\n- {7}mine\n\+ {4}8 {2}both\n {5}9 {2}line 9\n {4}10 {2}line 10\n {4}11 {2}theirs, near\n {4}12 {2}line 12\n/);
    // two lines of theirs in front of one that it removes: its place in the old file is told again
    const more = left({ base, head: lines(20, { 8: 'mine' }), base2: lines(20, { 6: 'line 6\nnew\nnew 2' }), head2: lines(20, { 6: 'line 6\nnew\nnew 2', 8: null }) })!;
    assert.deepEqual(more.text.split('\n').filter((l) => /^(@@|-m| new)/.test(l)), ['@@ -4,8 +4,9 @@ line 3', ' new', ' new 2', '@@ -7 +9 @@', '-mine']);
  });

  it('what the merge request took back since is its own too: a line it had added, one it had removed, one it removes now', () => {
    const theirs = { 40: 'theirs' };
    const base = lines(60);
    const base2 = lines(60, theirs);
    assert.deepEqual(own({ base, head: lines(60, { 10: 'line 10\nadded' }), base2, head2: base2 }), ['-added']);
    assert.deepEqual(own({ base, head: lines(60, { 10: null, 20: 'x' }), base2, head2: lines(60, { ...theirs, 20: 'x' }) }), ['+line 10']);
    assert.deepEqual(own({ base, head: lines(60, { 20: 'x' }), base2, head2: lines(60, { ...theirs, 10: null, 20: 'x' }) }), ['-line 10']);
    // the same text removed by them somewhere else is not taken for it
    assert.deepEqual(own({ base: lines(60, { 50: 'line 10' }), head: lines(60, { 50: 'line 10', 20: 'x' }), base2: lines(60, { 50: null }), head2: lines(60, { 50: null, 10: null, 20: 'x' }) }), ['-line 10']);
  });

  it('a binary file, and one only renamed, are kept: there is nothing to tell apart', () => {
    const f = (t: string) => parseDiff(t)[0]!;
    const png = f('diff --git a/i.png b/i.png\nindex 1..2 100644\nBinary files a/i.png and b/i.png differ\n');
    assert.equal(ownHunks(png, png, undefined), png);
    const moved = f('diff --git a/a.txt b/b.txt\nsimilarity index 100%\nrename from a.txt\nrename to b.txt\n');
    assert.equal(ownHunks(moved, undefined, undefined), moved);
  });
});

describe('review: the lines of a hunk a comment stands on', () => {
  const DIFF = ['@@ -3,6 +3,7 @@ void f() {', ' three', ' four', '-five', '+FIVE', '+five and a half', ' six', ' seven', ' eight', '@@ -40,3 +41,2 @@', ' forty', '-forty-one', ' forty-two', '\\ No newline at end of file', ''].join('\n');
  const show = (r: ReturnType<typeof hunkExcerpt>) => r.map((l) => `${l.old ?? ''}|${l.line ?? ''}|${l.kind[0]}|${l.text}`);

  it('ends at the commented line and starts at most five lines above it, within its hunk', () => {
    assert.deepEqual(show(hunkExcerpt(DIFF, { line: 6 })), ['3|3|c|three', '4|4|c|four', '5||d|five', '|5|a|FIVE', '|6|a|five and a half']);
    assert.deepEqual(show(hunkExcerpt(DIFF, { line: 9 })), ['5||d|five', '|5|a|FIVE', '|6|a|five and a half', '6|7|c|six', '7|8|c|seven', '8|9|c|eight']);
    assert.deepEqual(show(hunkExcerpt(DIFF, { line: 9 }, 1)), ['7|8|c|seven', '8|9|c|eight']);
    // the first line of a hunk: nothing of the hunk before is taken
    assert.deepEqual(show(hunkExcerpt(DIFF, { line: 41 })), ['40|41|c|forty']);
    assert.deepEqual(show(hunkExcerpt(DIFF, { line: 3 })), ['3|3|c|three']);
  });

  it('finds a removed line by its old number, and never takes an added line for it (or the other way round)', () => {
    assert.deepEqual(show(hunkExcerpt(DIFF, { oldLine: 5 })), ['3|3|c|three', '4|4|c|four', '5||d|five']);
    assert.deepEqual(show(hunkExcerpt(DIFF, { oldLine: 41 })), ['40|41|c|forty', '41||d|forty-one']);
    // new line 5 is the added "FIVE", not the removed old line 5
    assert.equal(show(hunkExcerpt(DIFF, { line: 5 })).at(-1), '|5|a|FIVE');
    // an unchanged line can be named by either number
    assert.equal(show(hunkExcerpt(DIFF, { oldLine: 6 })).at(-1), '6|7|c|six');
    // the new number decides when both are given
    assert.equal(show(hunkExcerpt(DIFF, { line: 7, oldLine: 3 })).at(-1), '6|7|c|six');
  });

  it('gives nothing for a line the diff does not show, an empty diff or no line at all', () => {
    assert.deepEqual(hunkExcerpt(DIFF, { line: 20 }), []);
    assert.deepEqual(hunkExcerpt(DIFF, { oldLine: 99 }), []);
    assert.deepEqual(hunkExcerpt('', { line: 1 }), []);
    assert.deepEqual(hunkExcerpt(DIFF, {}), []);
    // "\ No newline at end of file" is not a line of the file
    assert.ok(!show(hunkExcerpt(DIFF, { line: 42 })).some((l) => /No newline/.test(l)));
    assert.equal(show(hunkExcerpt(DIFF, { line: 42 })).at(-1), '42|42|c|forty-two');
  });

  it('reads a diff with its file header and with Windows line ends', () => {
    const full = `diff --git a/x.c b/x.c\nindex 1..2 100644\n--- a/x.c\n+++ b/x.c\n${DIFF}`;
    assert.equal(show(hunkExcerpt(full, { line: 6 })).at(-1), '|6|a|five and a half');
    // "--- a/x.c" and "+++ b/x.c" of the header are not lines of a hunk
    assert.ok(!show(hunkExcerpt(full, { line: 3 })).some((l) => /x\.c/.test(l)));
    assert.deepEqual(show(hunkExcerpt(DIFF.replace(/\n/g, '\r\n'), { line: 5 })).at(-1), '|5|a|FIVE');
    // a line of the file that itself starts with "@@" inside a hunk does not start a new one
    const tricky = ['@@ -1,2 +1,3 @@', ' a', '+@@ not a hunk', ' b'].join('\n');
    assert.deepEqual(show(hunkExcerpt(tricky, { line: 3 })), ['1|1|c|a', '|2|a|@@ not a hunk', '2|3|c|b']);
  });
});

describe('review: languages and the standard the project builds with', () => {
  const project = (files: Record<string, string>) => {
    const root = tmpProject({}, { prefix: 'k-review-lang-' });
    for (const [p, c] of Object.entries(files)) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), c);
    }
    return root;
  };

  it('names a file\'s language by its name', () => {
    assert.deepEqual(languageOf('src/a.cpp'), { lang: 'cpp', label: 'C++' });
    assert.deepEqual(languageOf('include/x.hpp'), { lang: 'cpp', label: 'C++' });
    assert.deepEqual(languageOf('a/B.java'), { lang: 'java', label: 'Java' });
    assert.deepEqual(languageOf('drv/main.c'), { lang: 'c', label: 'C' });
    assert.deepEqual(languageOf('x/CMakeLists.txt'), { lang: 'cmake', label: 'CMake' });
    assert.equal(languageOf('README.md'), undefined);
    assert.equal(languageOf('Makefile'), undefined);
    assert.equal(languageOf('data.JSON'), undefined);
    assert.deepEqual(languageOf('A.JAVA'), { lang: 'java', label: 'Java' });
  });

  it('reads standards as they are written', () => {
    assert.deepEqual(['17', 'c++20', 'gnu++2a', 'cxx_std_14', 'stdcpp17', '1z', '0x', '98', 'c++03', '23', '2b', 'latest'].map(cppStandard), ['17', '20', '20', '14', '17', '17', '11', '98', '03', '23', '23', undefined]);
    assert.deepEqual(['1.8', '8', '17', 'JavaSE-11', '1.7', '21.0.2', 'x', '${java.version}'].map(javaVersion), ['8', '17', '17', '11', '7', '21', undefined, undefined].map((v, i) => (i === 1 ? '8' : v)));
  });

  it('C++: the standard of the build file nearest to the changed files', () => {
    const root = project({
      'CMakeLists.txt': 'cmake_minimum_required(VERSION 3.20)\nset(CMAKE_CXX_STANDARD 17)\nset(CMAKE_C_STANDARD 11)\nadd_subdirectory(mod)\n',
      'mod/CMakeLists.txt': 'add_library(mod m.cpp)\ntarget_compile_features(mod PUBLIC cxx_std_20)\n',
      'mod/m.cpp': '',
      'app/main.cpp': '',
      'legacy/Makefile': 'CXXFLAGS = -Wall -std=c++98 -O2\n',
      'legacy/old.cpp': '',
      'drv/d.c': '',
    });
    assert.deepEqual(versionOf(root, 'cpp', ['app/main.cpp']), { version: '17', from: 'CMakeLists.txt' });
    assert.deepEqual(versionOf(root, 'cpp', ['mod/m.cpp']), { version: '20', from: 'mod/CMakeLists.txt' });
    assert.deepEqual(versionOf(root, 'cpp', ['legacy/old.cpp']), { version: '98', from: 'legacy/Makefile' });
    assert.deepEqual(versionOf(root, 'c', ['drv/d.c']), { version: '11', from: 'CMakeLists.txt' });
    const langs = detectLanguages(root, ['mod/m.cpp', 'mod/m.h', 'app/main.cpp', 'drv/d.c', 'README.md', 'docs/x.png']);
    // mod/m.h stands beside m.cpp: a C++ header, not C
    assert.deepEqual(langs.map((l) => [l.lang, l.files, l.version, l.from]), [['cpp', 3, '20', 'mod/CMakeLists.txt'], ['c', 1, '11', 'CMakeLists.txt']]);
    assert.deepEqual(detectLanguages(root, ['mod/m.h']).map((l) => [l.lang, l.files, l.version]), [['cpp', 1, '20']], 'a header alone, too');
  });

  it('a .h file is a C++ header when its text or its folder says so, and C otherwise', () => {
    const root = project({
      'CMakeLists.txt': 'set(CMAKE_CXX_STANDARD 17)\nset(CMAKE_C_STANDARD 99)\n',
      'api/shape.h': '#pragma once\n#include <vector>\nint total(const std::vector<int>& v);\n',
      'api/klass.h': '// a class\nclass Shape {\n public:\n  int area() const;\n};\n',
      'api/plain.h': '#ifndef PLAIN_H\n#define PLAIN_H\n#include <stdint.h>\n/* class of devices, in the std::sense */\nint32_t plain(void);\n#endif\n',
      'drv/uart.h': 'int uart_init(void);\n',
      'drv/uart.c': '',
      'drv/other.cpp': '',
      'mixed/a.h': 'int a(void);\n',
      'mixed/b.cpp': '',
      'conly/x.h': 'int x(void);\n',
      'conly/y.c': '',
      'alone/z.h': 'int z(void);\n',
    });
    const of = (f: string) => detectLanguages(root, [f]).map((l) => `${l.lang} ${l.version}`)[0];
    assert.equal(of('api/shape.h'), 'cpp 17', 'std:: and a standard header');
    assert.equal(of('api/klass.h'), 'cpp 17', 'a class');
    assert.equal(of('api/plain.h'), 'c 99', 'C++ words only in a comment, <stdint.h> is a C header');
    assert.equal(of('drv/uart.h'), 'c 99', 'the .c file of the same name wins over another C++ file in the folder');
    assert.equal(of('mixed/a.h'), 'cpp 17', 'C++ sources in its folder');
    assert.equal(of('conly/x.h'), 'c 99');
    assert.equal(of('alone/z.h'), 'c 99', 'nothing says: C');
    // nothing says, but the change itself is C++ and has no .c file
    assert.deepEqual(detectLanguages(root, ['alone/z.h', 'mixed/b.cpp']).map((l) => [l.lang, l.files]), [['cpp', 2]]);
    assert.deepEqual(detectLanguages(root, ['alone/z.h', 'mixed/b.cpp', 'conly/y.c']).map((l) => [l.lang, l.files]), [['c', 2], ['cpp', 1]]);
  });

  it('C++: other build systems, and no standard when none says it', () => {
    assert.equal(versionOf(project({ 'meson.build': "project('x', 'cpp', default_options: ['cpp_std=c++20'])", 'a.cpp': '' }), 'cpp', ['a.cpp'])?.version, '20');
    assert.equal(versionOf(project({ 'app.vcxproj': '<LanguageStandard>stdcpp17</LanguageStandard>', 'a.cpp': '' }), 'cpp', ['a.cpp'])?.version, '17');
    assert.equal(versionOf(project({ 'CMakePresets.json': '{"cacheVariables": {"CMAKE_CXX_STANDARD": "23"}}', 'a.cpp': '' }), 'cpp', ['a.cpp'])?.version, '23');
    assert.equal(versionOf(project({ 'CMakeLists.txt': 'add_compile_options(/std:c++14)', 'a.cpp': '' }), 'cpp', ['a.cpp'])?.version, '14');
    assert.equal(versionOf(project({ 'CMakeLists.txt': 'project(x)\nadd_executable(x a.cpp)', 'a.cpp': '' }), 'cpp', ['a.cpp']), undefined);
    assert.equal(versionOf(project({ 'a.cpp': '' }), 'cpp', ['a.cpp']), undefined);
    assert.deepEqual(detectLanguages(project({ 'a.cpp': '' }), ['a.cpp']), [{ lang: 'cpp', label: 'C++', files: 1 }]);
  });

  it('Java: Maven, Gradle and OSGi bundles', () => {
    assert.deepEqual(versionOf(project({ 'pom.xml': '<properties><maven.compiler.release>17</maven.compiler.release></properties>', 'src/A.java': '' }), 'java', ['src/A.java']), { version: '17', from: 'pom.xml' });
    assert.equal(versionOf(project({ 'pom.xml': '<maven.compiler.source>1.8</maven.compiler.source>', 'src/A.java': '' }), 'java', ['src/A.java'])?.version, '8');
    // a module's own pom wins; a property reference is not a version
    const multi = project({ 'pom.xml': '<java.version>11</java.version>', 'mod/pom.xml': '<source>${java.version}</source><maven.compiler.release>21</maven.compiler.release>', 'mod/src/A.java': '', 'other/src/B.java': '' });
    assert.deepEqual(versionOf(multi, 'java', ['mod/src/A.java']), { version: '21', from: 'mod/pom.xml' });
    assert.deepEqual(versionOf(multi, 'java', ['other/src/B.java']), { version: '11', from: 'pom.xml' });
    assert.equal(versionOf(project({ 'build.gradle.kts': 'java { toolchain { languageVersion.set(JavaLanguageVersion.of(21)) } }', 'A.java': '' }), 'java', ['A.java'])?.version, '21');
    assert.equal(versionOf(project({ 'build.gradle': "sourceCompatibility = '1.8'", 'A.java': '' }), 'java', ['A.java'])?.version, '8');
    assert.deepEqual(versionOf(project({ 'bundle/META-INF/MANIFEST.MF': 'Bundle-SymbolicName: x\nBundle-RequiredExecutionEnvironment: JavaSE-11\n', 'bundle/src/x/A.java': '' }), 'java', ['bundle/src/x/A.java']), { version: '11', from: 'bundle/META-INF/MANIFEST.MF' });
    assert.equal(versionOf(project({ 'A.java': '' }), 'java', ['A.java']), undefined);
  });

  it('a skill\'s standard against the project\'s: C++ by year, Java by number, unknown fits everything', () => {
    assert.equal(satisfies('cpp', '17', '>=11'), true);
    assert.equal(satisfies('cpp', '98', '>=11'), false, 'C++98 is older than C++11');
    assert.equal(satisfies('cpp', '03', '<11'), true);
    assert.equal(satisfies('cpp', '11', '<11'), false);
    assert.equal(satisfies('cpp', '20', '11-17'), false);
    assert.equal(satisfies('cpp', '14', '11-17'), true);
    assert.equal(satisfies('cpp', '17', '17'), true);
    assert.equal(satisfies('cpp', '17', 'c++17'), true);
    assert.equal(satisfies('cpp', '20', '17+'), true);
    assert.equal(satisfies('cpp', '14', '>=17'), false);
    assert.equal(satisfies('cpp', '20', '>=17, <23'), true);
    assert.equal(satisfies('cpp', '23', '>=17, <23'), false);
    assert.equal(satisfies('java', '8', '>=8'), true);
    assert.equal(satisfies('java', '7', '>=8'), false);
    assert.equal(satisfies('java', '17', '<8'), false);
    assert.equal(satisfies('java', '8', '1.8'), true);
    assert.equal(satisfies('java', '21', '>=17'), true);
    assert.equal(satisfies('cpp', undefined, '>=17'), true, 'not known: the skill stays a candidate');
    assert.equal(satisfies('cpp', '17', undefined), true);
    assert.equal(satisfies('cpp', '17', 'whatever'), true, 'a constraint that cannot be read is none');
  });
});

describe('review: the skills of a change', () => {
  const names = (s: ReviewSkill[]) => s.map((x) => x.name);
  const lang = (l: string, version?: string) => ({ lang: l, label: l, files: 1, ...(version ? { version } : {}) });

  it('Kurultay\'s own skills: by language and standard', () => {
    const all = reviewSkills();
    assert.deepEqual(names(all), BUILTIN_REVIEW_SKILLS.map((b) => b.name));
    assert.ok(all.every((s) => s.builtin && s.source === 'built-in' && s.body.length > 200 && s.description));
    assert.deepEqual(names(applicable(all, [lang('cpp', '17')])), ['review-general', 'review-cpp', 'review-cpp-modern']);
    assert.deepEqual(names(applicable(all, [lang('cpp', '98')])), ['review-general', 'review-cpp', 'review-cpp-legacy']);
    // the standard is not known: both stay, the reviewer is told not to assume a new one
    assert.deepEqual(names(applicable(all, [lang('cpp')])), ['review-general', 'review-cpp', 'review-cpp-modern', 'review-cpp-legacy']);
    assert.deepEqual(names(applicable(all, [lang('java', '17')])), ['review-general', 'review-java', 'review-java-modern']);
    assert.deepEqual(names(applicable(all, [lang('java', '7')])), ['review-general', 'review-java', 'review-java-legacy']);
    assert.deepEqual(names(applicable(all, [lang('java', '11'), lang('cpp', '20')])), ['review-general', 'review-cpp', 'review-cpp-modern', 'review-java', 'review-java-modern']);
    assert.deepEqual(names(applicable(all, [lang('c', '11')])), ['review-general', 'review-c']);
    assert.deepEqual(names(applicable(all, [lang('python')])), ['review-general']);
    assert.deepEqual(names(applicable(all, [])), ['review-general']);
  });

  it('the user\'s skills: tagged review, with languages and a standard; one with a built-in\'s name takes its place', () => {
    const root = tmpProject(
      {
        '.kurultay/skills/team-cpp/SKILL.md': '---\nname: team-cpp\ndescription: Our C++ rules\ntag: review\nlanguages: [cpp, c]\nstandard: ">=17"\n---\nNo raw new.\n',
        '.kurultay/skills/review-java/SKILL.md': '---\nname: review-java\ndescription: Our Java rules instead of the built-in ones\ntag: review\nlanguages: java\n---\nOSGi first.\n',
        '.kurultay/skills/security/SKILL.md': '---\nname: security\ndescription: Security review\ntag: review\n---\nCheck inputs.\n',
        '.kurultay/skills/build-rules/SKILL.md': '---\nname: build-rules\ndescription: How to build\ntag: build\nlanguages: [cpp]\n---\nmake\n',
        '.kurultay/skills/hidden-review/SKILL.md': '---\nname: hidden-review\ndescription: Only by hand\ntag: review\ndisable-model-invocation: true\n---\nx\n',
      },
      { prefix: 'k-review-skills-' },
    );
    const reg = SkillRegistry.discover(root, { includeUser: false });
    assert.deepEqual(reg.get('team-cpp')?.languages, ['cpp', 'c']);
    assert.equal(reg.get('team-cpp')?.standard, '>=17');
    assert.deepEqual(reg.get('review-java')?.languages, ['java']);
    assert.deepEqual(reg.get('security')?.languages, []);
    const all = reviewSkills(reg);
    const mine = all.filter((s) => !s.builtin);
    assert.deepEqual(names(mine).sort(), ['review-java', 'security', 'team-cpp']);
    assert.equal(all.filter((s) => s.name === 'review-java').length, 1, 'the built-in of that name is not there twice');
    assert.equal(all.find((s) => s.name === 'review-java')?.body, 'OSGi first.');
    assert.ok(!names(all).includes('build-rules') && !names(all).includes('hidden-review'));
    assert.deepEqual(names(applicable(all, [lang('cpp', '20')])).sort(), ['review-cpp', 'review-cpp-modern', 'review-general', 'security', 'team-cpp']);
    assert.ok(!names(applicable(all, [lang('cpp', '14')])).includes('team-cpp'), 'C++14 is below the skill\'s standard');
    assert.deepEqual(names(applicable(all, [lang('java', '17')])).sort(), ['review-general', 'review-java', 'review-java-modern', 'security']);
  });

  it('the model chooses among many candidates; few are simply all used; no answer: all of them', async () => {
    const all = reviewSkills();
    const asked: string[] = [];
    let reply = '{"skills": ["review-general", "review-cpp-modern", "no-such-skill"]}';
    const s = await startMockServer([{ id: 'm', quality: 'good', tools: true, ctx: 32768, handler: (r) => (asked.push(r.messages.at(-1)?.content ?? ''), { content: reply }) }]);
    try {
      const router = routerFor(config({ endpoints: [{ name: 'e', baseUrl: s.url }] }), [caps('m', 'e')]);
      const about = { title: 'Fix the total', languages: [lang('cpp', '17')], files: ['src/a.cpp'] };
      const few = applicable(all, [lang('cpp', '17')]);
      assert.deepEqual(await chooseSkills(router, few, about), { skills: few, skipped: [] });
      assert.equal(asked.length, 0, 'three candidates: nothing to choose');

      const many = applicable(all, [lang('cpp'), lang('java', '17')]);
      assert.equal(many.length, 6);
      const c = await chooseSkills(router, many, about);
      assert.deepEqual(names(c.skills), ['review-general', 'review-cpp-modern']);
      assert.deepEqual(c.skipped, ['review-cpp', 'review-cpp-legacy', 'review-java', 'review-java-modern']);
      assert.equal(c.by, 'm@e');
      assert.match(asked[0], /Merge request: Fix the total/);
      assert.match(asked[0], /- review-cpp-modern \[cpp >=11\]: C\+\+11 and later/);
      assert.match(asked[0], /- review-general \[every language\]/);
      // the model names nothing that exists, or does not answer with JSON: every candidate
      reply = '{"skills": ["nothing"]}';
      assert.deepEqual(names((await chooseSkills(router, many, about)).skills), names(many));
      reply = 'I think all of them.';
      const none = await chooseSkills(router, many, about);
      assert.deepEqual([names(none.skills), none.skipped, none.by], [names(many), [], undefined]);
    } finally {
      await s.close();
    }
  });

  it('the chosen skills as a section of the instructions, within the room there is', () => {
    const a: ReviewSkill = { name: 'a', description: '', body: 'x'.repeat(100), languages: [], builtin: false, source: 's' };
    const b: ReviewSkill = { ...a, name: 'b', body: 'y'.repeat(300) };
    const c: ReviewSkill = { ...a, name: 'c', body: 'z'.repeat(50) };
    assert.equal(skillsSection([], 1000), '');
    const full = skillsSection([a, b, c], 10_000);
    assert.match(full, /^# REVIEW SKILLS[^\n]*\n## a\nx{100}\n\n## b\ny{300}\n\n## c\nz{50}$/);
    // what does not fit is named, and a later, shorter one still gets in
    assert.match(skillsSection([a, b, c], 200), /## a\nx{100}\n\n## c\nz{50}\n\n\(not shown for lack of room: b\)$/);
    assert.equal(skillsSection([b], 100), '');
  });
});

describe('review: what goes to GitLab', () => {
  it('a finding as a comment: severity in the language, GitLab\'s suggestion block, the mark', () => {
    assert.equal(commentBody({ severity: 'major', body: ' Boş listede taşar. ', suggestion: '  if (v.empty()) return 0;' }, 'Turkish'), `**Major:** Boş listede taşar.\n\n\`\`\`suggestion:-0+0\n  if (v.empty()) return 0;\n\`\`\`\n\n<sub>${REVIEW_MARK}</sub>`);
    assert.equal(commentBody({ severity: 'blocker', body: 'x' }, 'Türkçe'), `**Blocker:** x\n\n<sub>${REVIEW_MARK}</sub>`);
    assert.equal(commentBody({ severity: 'nit', body: 'x' }, 'English'), `**Nit:** x\n\n<sub>${REVIEW_MARK}</sub>`);
    assert.match(commentBody({ severity: 'minor', body: 'x' }, 'German'), /^\*\*Minor:\*\* x/, 'another language: English words');
    // not on its line: the place in front, the suggestion as plain code (it cannot be applied by a click there)
    assert.equal(commentBody({ severity: 'minor', body: 'x', suggestion: 'y' }, 'Turkish', 'src/a.cpp:12'), `\`src/a.cpp:12\` – **Minor:** x\n\n\`\`\`\ny\n\`\`\`\n\n<sub>${REVIEW_MARK}</sub>`);
    // a suggestion that has a code fence of its own
    assert.match(commentBody({ severity: 'minor', body: 'x', suggestion: '```\ncode\n```' }, 'Turkish'), /~~~suggestion:-0\+0\n```\ncode\n```\n~~~/);
  });

  it('the closing note: the summary, the counts, the languages, the skills, the commit', () => {
    const f = (severity: 'blocker' | 'major' | 'minor' | 'nit', state: 'draft' | 'published' | 'failed' = 'published') => ({ id: 'f', path: 'a', oldPath: 'a', line: 1, severity, body: 'b', code: [], state });
    const body = summaryBody(
      { summary: 'Değişiklik doğru görünüyor.', findings: [f('major'), f('major'), f('nit'), f('blocker', 'failed')], languages: [{ lang: 'cpp', label: 'C++', files: 2, version: '17' }, { lang: 'cmake', label: 'CMake', files: 1 }], skills: [{ name: 'review-general', builtin: true, source: 'built-in' }, { name: 'team-cpp', builtin: false, source: '.kurultay/skills' }], sha: 'abcdef0123456789', model: 'qwen@main' },
      'Turkish',
    );
    assert.equal(body, `## Kurultay review\n\nDeğişiklik doğru görünüyor.\n\n**3 satır yorumu:** 2 major, 1 nit\nDiller: C++ 17, CMake\nKurallar: review-general, team-cpp\nReview edilen commit: abcdef0123\n\n<sub>${REVIEW_MARK} · qwen</sub>`);
    const none = summaryBody({ summary: '', findings: [], languages: [], skills: [], sha: 'abcdef0123456789', since: '1234567890abcdef' }, 'English');
    assert.equal(none, `## Kurultay review\n\n**No line comments.**\nReviewed commit: abcdef0123 (Looked at what changed since the review before: 1234567890)\n\n<sub>${REVIEW_MARK}</sub>`);
  });
});

describe('review: the GitLab client', () => {
  const server = (routes: Record<string, (url: URL, init: RequestInit) => { status?: number; body?: unknown; headers?: Record<string, string> }>) => {
    const calls: Array<{ method: string; path: string; token: string | null; body?: unknown }> = [];
    const doFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const method = init.method ?? 'GET';
      calls.push({ method, path: url.pathname + url.search, token: new Headers(init.headers).get('private-token'), ...(init.body ? { body: JSON.parse(String(init.body)) } : {}) });
      const key = Object.keys(routes).find((k) => k === `${method} ${url.pathname}`);
      const r = key ? routes[key](url, init) : { status: 404, body: { message: '404 Not found' } };
      return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } });
    }) as typeof fetch;
    return { calls, doFetch };
  };
  const cfg = { url: 'https://git.example/gitlab/', token: 'glpat-secret' };

  it('needs an address and a token, and finds the address in the repository URL', () => {
    assert.equal(gitlabBase({ url: 'https://git.example/gitlab/' }), 'https://git.example/gitlab');
    assert.equal(gitlabBase({ repo: 'https://git.example/team/app.git' }), 'https://git.example');
    assert.equal(gitlabBase({ repo: 'git@git.example:team/app.git' }), 'https://git.example');
    assert.equal(gitlabBase({}), undefined);
    // what is missing is named: the address, or – with the address known – the token
    assert.throws(() => new GitLabMrs({ token: 't' }), /GitLab is not set up: its address is missing/);
    assert.throws(() => new GitLabMrs({ url: 'https://git.example/' }), (e: Error) => /the address is known \(https:\/\/git\.example\) but the access token is missing/.test(e.message) && !/user name and password/.test(e.message));
    assert.throws(() => new GitLabMrs({ repo: 'https://git.example/team/app.git', username: 'oz', password: 'p' }), /known \(https:\/\/git\.example\) but the access token is missing.*the user name and password are for git only/);
  });

  it('lists every page of the open merge requests, with what a review needs of each', async () => {
    const mr = (iid: number, over: Record<string, unknown> = {}) => ({ iid, project_id: 7, title: `MR ${iid}`, description: null, author: { username: 'ali', name: 'Ali Veli' }, source_branch: `f/${iid}`, target_branch: 'main', web_url: `https://git.example/gitlab/team/app/-/merge_requests/${iid}`, updated_at: '2026-12-01T10:00:00Z', created_at: '2026-11-30T10:00:00Z', sha: `sha${iid}`, user_notes_count: 0, reviewers: [], assignees: [], labels: [], references: { full: `team/app!${iid}` }, ...over });
    const s = server({
      'GET /gitlab/api/v4/merge_requests': (url) =>
        url.searchParams.get('page') === '1'
          ? { body: [mr(3, { user_notes_count: 2, reviewers: [{ username: 'ozkan' }], labels: ['bug', { name: 'ui' }], draft: true }), mr(2, { references: undefined })], headers: { 'x-next-page': '2' } }
          : { body: [mr(1, { work_in_progress: true, description: 'text', assignees: [{ username: 'ayse' }] })], headers: { 'x-next-page': '' } },
      'GET /gitlab/api/v4/user': () => ({ body: { id: 5, username: 'ozkan', name: 'Özkan' } }),
    });
    const c = new GitLabMrs(cfg, s.doFetch);
    assert.deepEqual(await c.me(), { username: 'ozkan', name: 'Özkan' });
    const r = await c.open();
    assert.equal(r.more, false);
    assert.deepEqual(r.items.map((m) => [m.id, m.project, m.userNotes, m.draft, m.reviewers, m.assignees, m.labels, m.description]), [
      ['7!3', 'team/app', 2, true, ['ozkan'], [], ['bug', 'ui'], ''],
      // no reference: the project from the address
      ['7!2', 'team/app', 0, false, [], [], [], ''],
      ['7!1', 'team/app', 0, true, [], ['ayse'], [], 'text'],
    ]);
    assert.deepEqual(s.calls.slice(1).map((x) => x.path), ['/gitlab/api/v4/merge_requests?state=opened&scope=all&order_by=updated_at&sort=desc&per_page=100&page=1', '/gitlab/api/v4/merge_requests?state=opened&scope=all&order_by=updated_at&sort=desc&per_page=100&page=2']);
    assert.ok(s.calls.every((x) => x.token === 'glpat-secret'), 'the token goes in the header');
  });

  /** a merge request as the server lists it */
  const raw = (project: number, iid: number, over: Record<string, unknown> = {}) => ({ iid, project_id: project, title: `MR ${iid}`, author: { username: 'ali', name: 'Ali' }, source_branch: `f/${iid}`, target_branch: 'main', updated_at: '2026-12-01T10:00:00Z', sha: `sha${iid}`, references: { full: `p${project}/app!${iid}` }, ...over });

  it('gitlab.com: the merge requests of the user\'s projects and those that are the user\'s – never those of the whole world', async () => {
    const s = server({
      'GET /api/v4/user': () => ({ body: { username: 'özkan.k', name: 'Özkan' } }),
      'GET /api/v4/projects': () => ({ body: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] }),
      'GET /api/v4/merge_requests': (url) => {
        if (url.searchParams.get('scope') === 'created_by_me') return { body: [raw(1, 5, { updated_at: '2026-12-03T10:00:00Z' }), raw(90, 1, { updated_at: '2026-12-02T10:00:00Z' })] };
        if (url.searchParams.get('scope') === 'assigned_to_me') return { body: [raw(91, 2)] };
        if (url.searchParams.get('reviewer_username') === 'özkan.k') return { body: [raw(92, 3)] };
        // (what gitlab.com says after a quarter of a minute)
        return { status: 408, body: { message: { error: 'Request timed out' } } };
      },
      'GET /api/v4/projects/1/merge_requests': (url) => (url.searchParams.get('page') === '1' ? { body: [raw(1, 5, { updated_at: '2026-12-03T10:00:00Z' })], headers: { 'x-next-page': '2' } } : { body: [raw(1, 4, { updated_at: '2026-12-04T10:00:00Z' })] }),
      'GET /api/v4/projects/2/merge_requests': () => ({ body: [] }),
      // a guest there; a project deleted meanwhile
      'GET /api/v4/projects/3/merge_requests': () => ({ status: 403, body: { message: '403 Forbidden' } }),
    });
    const r = await new GitLabMrs({ url: 'https://gitlab.com', token: 't' }, s.doFetch).open();
    assert.deepEqual(r.items.map((m) => [m.id, m.project]), [['1!4', 'p1/app'], ['1!5', 'p1/app'], ['90!1', 'p90/app'], ['91!2', 'p91/app'], ['92!3', 'p92/app']], 'each once, the last changed first');
    assert.deepEqual([r.more, 'missing' in r], [false, false]);
    const asked = s.calls.map((c) => new URL(c.path, 'https://x'));
    assert.ok(asked.filter((u) => u.pathname.endsWith('/merge_requests')).every((u) => u.searchParams.get('state') === 'opened' && u.searchParams.get('order_by') === 'updated_at'));
    assert.ok(!asked.some((u) => u.searchParams.get('scope') === 'all' && !u.searchParams.get('reviewer_username')), 'the whole server is not asked for');
    assert.deepEqual(asked.filter((u) => u.pathname === '/api/v4/projects').map((u) => [u.searchParams.get('membership'), u.searchParams.get('archived')]), [['true', 'false']]);
  });

  it('gitlab.com: a project that does not answer is asked once more, then left out – said as not all; none answering, or a token that is none, is an error; more projects than are read is said', async () => {
    const at = (answers: Record<number, number[]>, projects: number[], next = '') => {
      const s = server({
        'GET /api/v4/user': () => ({ body: { username: 'oz' } }),
        'GET /api/v4/projects': () => ({ body: projects.map((id) => ({ id })), headers: { 'x-next-page': next } }),
        'GET /api/v4/merge_requests': () => ({ body: [] }),
        ...Object.fromEntries(projects.map((id) => [`GET /api/v4/projects/${id}/merge_requests`, () => {
          const status = answers[id]?.shift() ?? 200;
          return { status, body: status === 200 ? [raw(id, 5)] : { message: 'busy' } };
        }])),
      });
      return { open: () => new GitLabMrs({ url: 'https://gitlab.com', token: 't' }, s.doFetch).open(), asked: (id: number) => s.calls.filter((c) => c.path.startsWith(`/api/v4/projects/${id}/`)).length };
    };
    const list = async (o: ReturnType<typeof at>) => { const r = await o.open(); return [r.items.map((m) => m.id).sort(), r.more]; };
    // (one project's own list may be longer than is read, too)
    const long = server({
      'GET /api/v4/user': () => ({ body: { username: 'oz' } }),
      'GET /api/v4/projects': () => ({ body: [{ id: 1 }] }),
      'GET /api/v4/merge_requests': () => ({ body: [] }),
      'GET /api/v4/projects/1/merge_requests': (url) => ({ body: [raw(1, Number(url.searchParams.get('page')))], headers: { 'x-next-page': String(Number(url.searchParams.get('page')) + 1) } }),
    });
    assert.equal((await new GitLabMrs({ url: 'https://gitlab.com', token: 't' }, long.doFetch).open()).more, true);
    for (const status of [500, 408]) {
      const once = at({ 2: [status] }, [1, 2]);
      assert.deepEqual([await list(once), once.asked(1), once.asked(2)], [[['1!5', '2!5'], false], 1, 2]);
    }
    assert.deepEqual(await list(at({ 2: [500, 500] }, [1, 2])), [['1!5'], true]);
    assert.deepEqual(await list(at({ 2: [500, 404] }, [1, 2])), [['1!5'], false], 'gone meanwhile');
    // … said with how many they are and why
    assert.equal((await at({ 2: [500, 500] }, [1, 2]).open()).missing, '1 project could not be read – GitLab: HTTP 500 for /projects/2/merge_requests – busy');
    assert.match((await at({ 2: [500, 500], 3: [429] }, [1, 2, 3, 4]).open()).missing!, /^2 projects could not be read – GitLab: HTTP (500|429) for/);
    assert.equal('missing' in (await at({ 2: [500, 404] }, [1, 2]).open()), false);
    const busy = at({ 2: [429] }, [1, 2]);
    assert.deepEqual([await list(busy), busy.asked(2)], [[['1!5'], true], 1], 'too many requests: not one more');
    await assert.rejects(() => at({ 1: [500, 500], 2: [500, 500] }, [1, 2]).open(), (e: GitLabError) => e.status === 500 && /^GitLab: HTTP 500 for \/projects\/[12]\/merge_requests – busy$/.test(e.message));
    const down = (n: number) => at(Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, [502, 408]])), Array.from({ length: 20 }, (_, i) => i + 1)).open();
    assert.deepEqual(await down(3).then((r) => [r.items.length, r.more]), [17, true]);
    await assert.rejects(() => down(4), (e: GitLabError) => e.status === 408, 'the server is in trouble: no half list');
    const expired = at({ 1: [401, 401] }, [1, 2]);
    await assert.rejects(() => expired.open(), (e: GitLabError) => e.status === 401);
    assert.equal(expired.asked(1), 1);
    assert.deepEqual(await list(at({}, [1], '2')), [['1!5'], true]);
    // no answer within the time is not waited for at each of them
    const slow = server({ 'GET /api/v4/user': () => ({ body: { username: 'oz' } }), 'GET /api/v4/projects': () => ({ body: [{ id: 1 }, { id: 2 }] }), 'GET /api/v4/merge_requests': () => ({ body: [] }), 'GET /api/v4/projects/1/merge_requests': () => ({ body: [] }) });
    const doFetch = ((input: string, init: RequestInit) => (/\/projects\/2\//.test(input) ? Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')) : slow.doFetch(input, init))) as typeof fetch;
    await assert.rejects(() => new GitLabMrs({ url: 'https://gitlab.com', token: 't' }, doFetch).open(), /timeout/);
    // whose the token is is not said: nobody's name is asked for (it would be everybody's merge requests)
    const nobody = server({ 'GET /api/v4/user': () => ({ body: {} }), 'GET /api/v4/projects': () => ({ body: [] }), 'GET /api/v4/merge_requests': () => ({ body: [] }) });
    assert.deepEqual(await new GitLabMrs({ url: 'https://gitlab.com', token: 't' }, nobody.doFetch).open(), { items: [], more: false });
    assert.deepEqual(nobody.calls.filter((c) => c.path.startsWith('/api/v4/merge_requests')).map((c) => new URL(c.path, 'https://x').searchParams.get('scope')), ['created_by_me', 'assigned_to_me']);
  });

  it('gitlab.com: a look that was given up asks for no other project', async () => {
    const ctl = new AbortController();
    const s = server({
      'GET /api/v4/user': () => ({ body: { username: 'oz' } }),
      'GET /api/v4/projects': () => ({ body: Array.from({ length: 50 }, (_, i) => ({ id: i + 1 })) }),
      'GET /api/v4/merge_requests': () => ({ body: [] }),
    });
    const doFetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
      if (/\/projects\/\d+\//.test(String(input))) ctl.abort();
      init.signal?.throwIfAborted();
      return s.doFetch(input as string, init);
    }) as typeof fetch;
    await assert.rejects(() => new GitLabMrs({ url: 'https://gitlab.com', token: 't' }, doFetch).open(ctl.signal));
    assert.ok(s.calls.filter((c) => /\/projects\/\d+\//.test(c.path)).length === 0, 'none went out');
  });

  it('any other server: all the token can see, as one list – and what it answers is its answer', async () => {
    for (const status of [408, 500, 504]) {
      const s = server({ 'GET /api/v4/merge_requests': () => ({ status, body: { message: { error: 'Request timed out' } } }) });
      await assert.rejects(() => new GitLabMrs({ url: 'https://big.example', token: 't' }, s.doFetch).open(), new RegExp(`^Error: GitLab: HTTP ${status} for /merge_requests – Request timed out$`));
      assert.deepEqual(s.calls.map((c) => c.path.split('&order_by')[0]), ['/api/v4/merge_requests?state=opened&scope=all']);
    }
  });

  it('reads what people said: discussions with their replies, without the server\'s own notes', async () => {
    const note = (id: number, body: string, over: Record<string, unknown> = {}) => ({ id, body, author: { username: 'ali', name: 'Ali' }, created_at: `2026-12-01T10:0${id}:00Z`, system: false, ...over });
    const s = server({
      'GET /gitlab/api/v4/projects/7/merge_requests/3/discussions': () => ({
        body: [
          { id: 'd1', notes: [note(1, 'added 1 commit', { system: true })] },
          { id: 'd2', notes: [note(2, 'Bu satır taşar', { resolvable: true, resolved: false, position: { new_path: 'src/a.cpp', old_path: 'src/a.cpp', new_line: 12, old_line: null, head_sha: 'h1' } }), note(3, 'Düzelttim', { resolvable: true, resolved: false, author: { username: 'ayse', name: 'Ayşe' } })] },
          { id: 'd3', notes: [note(4, 'Genel yorum')] },
          { id: 'd4', notes: [note(5, 'eski satır', { resolvable: true, resolved: true, position: { new_path: 'b.h', old_path: 'a.h', new_line: null, old_line: 4, head_sha: 'h0' } })] },
          { id: 'd5', notes: [] },
        ],
      }),
    });
    const d = await new GitLabMrs(cfg, s.doFetch).discussions(7, 3);
    assert.deepEqual(d.map((x) => [x.id, x.path, x.line, x.oldLine, x.sha, x.resolvable, x.resolved, x.notes.map((n) => `${n.author.name}: ${n.body}`)]), [
      ['d2', 'src/a.cpp', 12, undefined, 'h1', true, false, ['Ali: Bu satır taşar', 'Ayşe: Düzelttim']],
      ['d3', undefined, undefined, undefined, undefined, false, false, ['Ali: Genel yorum']],
      ['d4', 'b.h', undefined, 4, 'h0', true, true, ['Ali: eski satır']],
    ]);
  });

  it('writes a comment on a line (with the old line for an unchanged one) and on the merge request', async () => {
    const s = server({
      'POST /gitlab/api/v4/projects/7/merge_requests/3/discussions': () => ({ status: 201, body: { id: 'new-d' } }),
      'POST /gitlab/api/v4/projects/7/merge_requests/3/notes': () => ({ status: 201, body: { id: 99 } }),
      'GET /gitlab/api/v4/projects/7/merge_requests/3': () => ({ body: { iid: 3, project_id: 7, title: 't', sha: 'h', diff_refs: { base_sha: 'b', start_sha: 's', head_sha: 'h' } } }),
      'GET /gitlab/api/v4/projects/7': () => ({ body: { path_with_namespace: 'team/app', http_url_to_repo: 'https://git.example/gitlab/team/app.git', ssh_url_to_repo: 'git@git.example:team/app.git' } }),
    });
    const c = new GitLabMrs(cfg, s.doFetch);
    const refs = (await c.detail(7, 3)).diffRefs!;
    assert.deepEqual(refs, { base_sha: 'b', start_sha: 's', head_sha: 'h' });
    assert.deepEqual(await c.project(7), { path: 'team/app', httpUrl: 'https://git.example/gitlab/team/app.git', sshUrl: 'git@git.example:team/app.git' });
    assert.deepEqual(await c.commentOnLine(7, 3, { body: 'x', refs, path: 'new/name.h', oldPath: 'old/name.h', line: 12 }), { id: 'new-d' });
    assert.deepEqual(await c.commentOnLine(7, 3, { body: 'y', refs, path: 'a.cpp', oldPath: 'a.cpp', line: 13, oldLine: 12 }), { id: 'new-d' });
    assert.deepEqual(await c.comment(7, 3, 'z'), { id: '99' });
    const posts = s.calls.filter((x) => x.method === 'POST').map((x) => x.body);
    assert.deepEqual(posts, [
      { body: 'x', position: { position_type: 'text', base_sha: 'b', start_sha: 's', head_sha: 'h', new_path: 'new/name.h', old_path: 'old/name.h', new_line: 12 } },
      { body: 'y', position: { position_type: 'text', base_sha: 'b', start_sha: 's', head_sha: 'h', new_path: 'a.cpp', old_path: 'a.cpp', new_line: 13, old_line: 12 } },
      { body: 'z' },
    ]);
  });

  it('says what the server refused, in plain words, without the token', async () => {
    const s = server({
      'GET /gitlab/api/v4/user': () => ({ status: 401, body: { message: '401 Unauthorized' } }),
      'GET /gitlab/api/v4/merge_requests': () => ({ status: 403, body: { message: 'insufficient_scope' } }),
      'POST /gitlab/api/v4/projects/7/merge_requests/3/discussions': () => ({ status: 400, body: { message: '400 Bad request - Note {:line_code=>["can\'t be blank"]}' } }),
    });
    const c = new GitLabMrs(cfg, s.doFetch);
    await assert.rejects(c.me(), (e: GitLabError) => e.status === 401 && /did not accept the token/.test(e.message) && !e.message.includes('glpat'));
    await assert.rejects(c.open(), (e: GitLabError) => e.status === 403 && /needs the scope api/.test(e.message));
    await assert.rejects(c.commentOnLine(7, 3, { body: 'x', refs: { base_sha: 'b', start_sha: 's', head_sha: 'h' }, path: 'a', oldPath: 'a', line: 1 }), (e: GitLabError) => e.status === 400 && /line_code/.test(e.message));
    await assert.rejects(c.discussions(7, 9), (e: GitLabError) => e.status === 404);
  });
});

describe('review: git work on a shared clone', () => {
  it('goes one after the other per clone, also after a failure; other clones do not wait', async () => {
    const q = new KeyedQueue();
    const log: string[] = [];
    let openA1 = () => {};
    const a1 = q.run('a', () => new Promise<string>((r) => ((openA1 = () => r('a1')), log.push('a1 starts'))));
    const a2 = q.run('a', async () => {
      log.push('a2 starts');
      throw new Error('a2 failed');
    });
    const a3 = q.run('a', async () => (log.push('a3 starts'), 'a3'));
    const b1 = q.run('b', async () => (log.push('b1 starts'), 'b1'));
    assert.equal(await b1, 'b1');
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(log, ['a1 starts', 'b1 starts'], 'the second and third wait for the first of their clone');
    assert.equal(q.size, 1);
    openA1();
    assert.equal(await a1, 'a1');
    await assert.rejects(a2, /a2 failed/);
    assert.equal(await a3, 'a3', 'the one after a failed one still runs');
    assert.deepEqual(log, ['a1 starts', 'b1 starts', 'a2 starts', 'a3 starts']);
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(q.size, 0, 'nothing is kept when the work is over');
  });

  it('Stop while it waits: the caller goes on at once and its work is never started; the order of the others stays', async () => {
    const q = new KeyedQueue();
    const log: string[] = [];
    let open = () => {};
    const first = q.run('a', () => new Promise<void>((r) => ((open = r), log.push('first starts'))));
    const stop = new AbortController();
    const second = q.run('a', async () => void log.push('second starts'), stop.signal);
    const third = q.run('a', async () => void log.push('third starts'));
    await new Promise((r) => setTimeout(r, 5));
    stop.abort(new Error('Stop'));
    await assert.rejects(second, /^Error: Stop$/);
    assert.deepEqual(log, ['first starts'], 'the third does not run beside the first');
    open();
    await Promise.all([first, third]);
    assert.deepEqual(log, ['first starts', 'third starts']);
  });

  it('Stop while its work runs: the caller goes on at once, the next one still waits for that work', async () => {
    const q = new KeyedQueue();
    const log: string[] = [];
    let open = () => {};
    const stop = new AbortController();
    const first = q.run('a', () => new Promise<void>((r) => (open = () => (log.push('first ends'), r()))), stop.signal);
    const second = q.run('a', async () => void log.push('second starts'));
    await new Promise((r) => setTimeout(r, 5));
    stop.abort(new Error('Stop'));
    await assert.rejects(first, /^Error: Stop$/);
    await new Promise((r) => setTimeout(r, 5));
    assert.deepEqual(log, []);
    open();
    await second;
    assert.deepEqual(log, ['first ends', 'second starts']);
  });
});

describe('review: the less common build files and paths', () => {
  const project = (files: Record<string, string>) => {
    const root = tmpProject({}, { prefix: 'k-review-more-' });
    for (const [p, c] of Object.entries(files)) {
      mkdirSync(dirname(join(root, p)), { recursive: true });
      writeFileSync(join(root, p), c);
    }
    return root;
  };
  const java = (files: Record<string, string>, changed = 'src/x/A.java') => versionOf(project({ [changed]: '', ...files }), 'java', [changed]);

  it('Java: the version of Eclipse projects, old execution environments and a version file', () => {
    assert.deepEqual(java({ '.java-version': '17.0.2\n' }), { version: '17', from: '.java-version' });
    assert.deepEqual(java({ '.classpath': '<classpathentry kind="con" path="org.eclipse.jdt.launching.JRE_CONTAINER/org.eclipse.jdt.internal.debug.ui.launcher.StandardVMType/JavaSE-1.8"/>' }), { version: '8', from: '.classpath' });
    assert.deepEqual(java({ '.settings/org.eclipse.jdt.core.prefs': 'org.eclipse.jdt.core.compiler.compliance=11\norg.eclipse.jdt.core.compiler.source=1.7\n' }), { version: '7', from: '.settings/org.eclipse.jdt.core.prefs' });
    assert.equal(java({ '.settings/org.eclipse.jdt.core.prefs': 'org.eclipse.jdt.core.compiler.compliance=1.6\n' })?.version, '6');
    assert.deepEqual(java({ 'META-INF/MANIFEST.MF': 'Bundle-RequiredExecutionEnvironment: J2SE-1.5\n' }), { version: '5', from: 'META-INF/MANIFEST.MF' });
    // files that say nothing about the version: the next one is asked, and none is no version
    assert.deepEqual(java({ 'src/x/pom.xml': '<project/>', 'META-INF/MANIFEST.MF': 'Bundle-Name: x\n', '.classpath': '<classpath/>', '.java-version': 'system\n', 'build.gradle': 'sourceCompatibility = \'21\'' }), { version: '21', from: 'build.gradle' });
    assert.equal(java({ 'pom.xml': '<project/>', '.java-version': 'latest' }), undefined);
    // Kotlin is built by the same files
    assert.equal(versionOf(project({ 'build.gradle.kts': 'kotlin { jvmToolchain(17) }', 'A.kt': '' }), 'kotlin', ['A.kt'])?.version, '17');
    // an old one decides the skills: the legacy rules, not the modern ones
    const names = applicable(reviewSkills(), detectLanguages(project({ 'META-INF/MANIFEST.MF': 'Bundle-RequiredExecutionEnvironment: J2SE-1.5\n', 'src/A.java': '' }), ['src/A.java'])).map((s) => s.name);
    assert.deepEqual(names, ['review-general', 'review-java', 'review-java-legacy']);
  });

  it('Python: the version the project asks for; a language without build files has none', () => {
    const py = (files: Record<string, string>) => versionOf(project({ 'pkg/a.py': '', ...files }), 'python', ['pkg/a.py']);
    assert.deepEqual(py({ 'pyproject.toml': '[project]\nrequires-python = ">=3.9"\n' }), { version: '3.9', from: 'pyproject.toml' });
    assert.deepEqual(py({ 'setup.cfg': '[options]\npython_requires = >=3.8.1\n' }), { version: '3.8', from: 'setup.cfg' });
    assert.deepEqual(py({ '.python-version': '3.11.4\n' }), { version: '3.11', from: '.python-version' });
    // the one beside the changed file before the one at the top
    assert.deepEqual(py({ 'pkg/pyproject.toml': 'requires-python = "~=3.12"', 'pyproject.toml': 'requires-python = ">=3.7"' }), { version: '3.12', from: 'pkg/pyproject.toml' });
    assert.equal(py({ 'pyproject.toml': '[tool.black]\nline-length = 100\n' }), undefined);
    assert.equal(py({}), undefined);
    assert.equal(versionOf(project({ 'a.go': '' }), 'go', ['a.go']), undefined);
    assert.deepEqual(detectLanguages(project({ 'pkg/a.py': '', 'pyproject.toml': 'requires-python = ">=3.10"' }), ['pkg/a.py']), [{ lang: 'python', label: 'Python', files: 1, version: '3.10', from: 'pyproject.toml' }]);
  });

  it('a changed file in a folder the branch no longer has: its build files are looked for above it', () => {
    const root = project({ 'CMakeLists.txt': 'set(CMAKE_CXX_STANDARD 14)\n' });
    assert.deepEqual(versionOf(root, 'cpp', ['gone/dir/a.cpp']), { version: '14', from: 'CMakeLists.txt' });
    assert.deepEqual(detectLanguages(root, ['gone/dir/a.cpp', 'gone/dir/a.h', 'notes.txt']).map((l) => [l.lang, l.files, l.version]), [['cpp', 2, '14']], 'the header beside a C++ file of the change is a C++ header');
  });

  it('a path git wrote in quotes: escapes, a tab, bytes of other alphabets, a space', () => {
    const one = (a: string, b = a) => `diff --git ${a} ${b}\nnew file mode 100644\n--- /dev/null\n+++ ${b}\n@@ -0,0 +1 @@\n+x\n`;
    const paths = parseDiff([one('"a/tab\\there.txt"', '"b/tab\\there.txt"'), one('"a/quote\\"d.txt"', '"b/quote\\"d.txt"'), one('"a/back\\\\slash.txt"', '"b/back\\\\slash.txt"'), one('"a/\\303\\247ay \\304\\261.txt"', '"b/\\303\\247ay \\304\\261.txt"')].join('')).map((f) => [f.path, f.status, f.added]);
    assert.deepEqual(paths, [['tab\there.txt', 'added', 1], ['quote"d.txt', 'added', 1], ['back\\slash.txt', 'added', 1], ['çay ı.txt', 'added', 1]]);
  });

  it('a skill whose file is gone since the skills were listed is left out, the others stay', () => {
    const root = tmpProject({ '.kurultay/skills/review-team/SKILL.md': '---\nname: review-team\ndescription: Team rules\ntag: review\n---\nNo magic numbers.\n', '.kurultay/skills/review-gone/SKILL.md': '---\nname: review-gone\ndescription: Gone\ntag: review\n---\nGone.\n' }, { prefix: 'k-review-gone-' });
    const reg = SkillRegistry.discover(root, { includeUser: false });
    assert.ok(reviewSkills(reg).some((s) => s.name === 'review-gone'));
    rmSync(join(stateOf(root), 'skills', 'review-gone', 'SKILL.md'));
    const names = reviewSkills(reg).map((s) => s.name);
    assert.ok(names.includes('review-team') && !names.includes('review-gone'), names.join(','));
    assert.ok(names.includes('review-general'));
  });

  it('GitLab: a server with more pages than are read says so; an address that is none is no address', async () => {
    let asked = 0;
    const doFetch = (async (input: string | URL | Request) => {
      asked++;
      const page = Number(new URL(String(input)).searchParams.get('page'));
      return new Response(JSON.stringify([{ iid: page, project_id: 7, title: `MR ${page}`, references: { full: `team/app!${page}` } }]), { status: 200, headers: { 'content-type': 'application/json', 'x-next-page': String(page + 1) } });
    }) as typeof fetch;
    const r = await new GitLabMrs({ url: 'https://git.example', token: 't' }, doFetch).open();
    assert.deepEqual([r.more, r.items.length, asked, r.items[0].id, r.items.at(-1)!.title], [true, 20, 20, '7!1', 'MR 20']);
    // a server that says how many pages there are: the rest are read a few at a time, in their order
    let open = 0;
    let most = 0;
    const counted = (async (input: string | URL | Request) => {
      const page = Number(new URL(String(input)).searchParams.get('page'));
      open++;
      most = Math.max(most, open);
      await new Promise((res) => setTimeout(res, 30));
      open--;
      return new Response(JSON.stringify([{ iid: page, project_id: 7, title: `MR ${page}`, references: { full: `team/app!${page}` } }]), { status: 200, headers: { 'content-type': 'application/json', 'x-total-pages': '9', 'x-next-page': page < 9 ? String(page + 1) : '' } });
    }) as typeof fetch;
    const started = Date.now();
    const all = await new GitLabMrs({ url: 'https://git.example', token: 't' }, counted).open();
    assert.deepEqual(all.items.map((m) => m.iid), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.equal(all.more, false);
    assert.equal(most, 4, 'four pages at a time – not one after another, not all at once');
    assert.ok(Date.now() - started < 9 * 30, `${Date.now() - started} ms: faster than one page after another`);
    // more pages than are read: the server has more
    const many = (async (input: string | URL | Request) => {
      const page = Number(new URL(String(input)).searchParams.get('page'));
      return new Response(JSON.stringify([{ iid: page, project_id: 7, title: `MR ${page}` }]), { status: 200, headers: { 'content-type': 'application/json', 'x-total-pages': '30' } });
    }) as typeof fetch;
    const cut = await new GitLabMrs({ url: 'https://git.example', token: 't' }, many).open();
    assert.deepEqual([cut.items.length, cut.more], [20, true]);
    assert.equal(gitlabBase({ repo: 'not a url' }), undefined);
    assert.equal(gitlabBase({ repo: 'git@git.example:team/app.git' }), 'https://git.example');
    assert.equal(gitlabBase({}), undefined);
  });

  it('comments and the closing note in English when the setting says so; a finding without a place', () => {
    assert.equal(commentBody({ severity: 'blocker', body: ' Division by zero. ' }, 'English'), `**Blocker:** Division by zero.\n\n<sub>${REVIEW_MARK}</sub>`);
    assert.equal(commentBody({ severity: 'nit', body: 'x' }, 'türkçe'), `**Nit:** x\n\n<sub>${REVIEW_MARK}</sub>`);
    // a language Kurultay has no words for: the fixed words are English, the reviewer writes the rest
    assert.match(commentBody({ severity: 'minor', body: 'x' }, 'Deutsch'), /^\*\*Minor:\*\* x/);
    // not on its line: the place in front, the suggestion as plain code (GitLab applies a suggestion only on a line)
    assert.equal(commentBody({ severity: 'major', body: 'x', suggestion: 'return 0;' }, 'English', 'a.cpp:3'), `\`a.cpp:3\` – **Major:** x\n\n\`\`\`\nreturn 0;\n\`\`\`\n\n<sub>${REVIEW_MARK}</sub>`);
    // a suggestion that has a code fence itself
    assert.match(commentBody({ severity: 'major', body: 'x', suggestion: '```\ncode\n```' }, 'English'), /~~~suggestion:-0\+0\n```\ncode\n```\n~~~/);
    const note = summaryBody({ summary: 'Fine.', findings: [], languages: [], skills: [], sha: 'abcdef0123456789', model: 'm@main' }, 'English');
    assert.match(note, /^## Kurultay review\n\nFine\.\n\n\*\*No line comments\.\*\*\n/);
    assert.match(note, /Reviewed commit: abcdef0123/);
  });
});
