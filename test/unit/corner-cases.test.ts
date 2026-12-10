import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkCommand, commandSegments, destructive, scrubEnv } from '../../src/agent/command-policy.js';
import { Materializer, Overlay, safeRelPath } from '../../src/agent/workspace.js';
import { DEFAULT_CONFIG, parseConfig } from '../../src/config.js';
import { failure, remoteHost, remoteKind, remoteUser } from '../../src/desktop/git-fresh.js';
import { scanProject } from '../../src/index/scanner.js';
import { fromEnvironment, variablesIn } from '../../src/orchestrator/pipeline.js';
import { kindOf, requestKind } from '../../src/orchestrator/request-kind.js';
import { parseYaml } from '../../src/orchestrator/yaml.js';
import { connectionText, errorMessage, httpText, mapLimit, networkHint, runSteps, runStepsYielding, Semaphore, settleQuorum, sleep, withTimeout } from '../../src/util/async.js';
import { fmBool, fmList, fmString, parseFrontmatter } from '../../src/util/frontmatter.js';
import { estimateTokens, extractJson, fnv1a, indent, plural, requestLanguage, slug, stripThinking, truncateMiddle, tryExtractJson } from '../../src/util/text.js';
import { tmpProject } from '../helpers.js';

/**
 * Corner cases of the building blocks: the inputs that are easy to get wrong – empty, very short
 * or very long text, other platforms' spellings, quotes and escapes, abort before start. Each
 * block names what it guards; the cases marked "was:" failed before their fix.
 */

const deny = DEFAULT_CONFIG.tools.denyPatterns;
const denyMode = { denyPatterns: deny };
const allowMode = { denyPatterns: deny, commandPolicy: 'allow' as const };
const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('text: truncation', () => {
  it('leaves a text that fits as it is, at the exact limit too', () => {
    assert.equal(truncateMiddle('', 0), '');
    assert.equal(truncateMiddle('abc', 3), 'abc');
    assert.equal(truncateMiddle('x'.repeat(100), 100), 'x'.repeat(100));
  });

  it('keeps the head and the tail and says how much was cut – the numbers add up', () => {
    const text = Array.from({ length: 500 }, (_, i) => String(i % 10)).join('');
    const out = truncateMiddle(text, 200);
    const m = /^(.*)\n…\[(\d+) characters cut\]…\n(.*)$/s.exec(out);
    assert.ok(m, out);
    assert.equal(m[1].length + Number(m[2]) + m[3].length, text.length);
    assert.ok(text.startsWith(m[1]) && text.endsWith(m[3]));
  });

  it('a limit smaller than the marker keeps only the head', () => {
    const out = truncateMiddle('abcdefghijklmnopqrstuvwxyz'.repeat(4), 10);
    assert.match(out, /^abcdef\n…\[98 characters cut\]…\n$/);
  });

  it('never splits an emoji in halves, at the head or at the tail (was: a broken half at the cut)', () => {
    for (const max of [59, 60, 61, 120, 121, 200, 201]) {
      const out = truncateMiddle('😀'.repeat(200), max);
      assert.ok(!lone.test(out), `max ${max}: ${JSON.stringify(out.slice(0, 40))}`);
      const m = /^(.*)\n…\[(\d+) characters cut\]…\n(.*)$/s.exec(out)!;
      assert.equal(m[1].length + Number(m[2]) + m[3].length, 400);
    }
  });

  it('estimates tokens: none for nothing, rounded up', () => {
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens('a'), 1);
    assert.equal(estimateTokens('a'.repeat(36)), 10);
  });
});

describe('text: thinking blocks', () => {
  it('takes out <think> and <thinking> blocks, several, any case', () => {
    assert.deepEqual(stripThinking('<THINK>a</THINK>x<thinking>b</thinking>y'), { content: 'xy', thinking: 'ab' });
  });

  it('an unterminated block at the start is all thinking', () => {
    assert.deepEqual(stripThinking('  <think>still thinking'), { content: '', thinking: 'still thinking' });
  });

  it('an unterminated block after the answer is thinking too (was: kept in the answer)', () => {
    assert.deepEqual(stripThinking('the answer <think>half a thought'), { content: 'the answer', thinking: 'half a thought' });
  });

  it('text without a block stays as it is (trimmed)', () => {
    assert.deepEqual(stripThinking('  plain  '), { content: 'plain', thinking: '' });
  });
});

describe('text: JSON from model output', () => {
  it('prefers a fenced block, with or without its language, on one line too', () => {
    assert.deepEqual(extractJson('noise {"no":1}\n```json\n{"yes":1}\n```'), { yes: 1 });
    assert.deepEqual(extractJson('```\n[1,2]\n```'), [1, 2]);
    assert.deepEqual(extractJson('```json {"a":1}```'), { a: 1 });
  });

  it('finds the first balanced value: braces and escaped quotes in strings do not count', () => {
    assert.deepEqual(extractJson('x {"a":"}{","b":"say \\"hi\\" {"} y'), { a: '}{', b: 'say "hi" {' });
    assert.deepEqual(extractJson('result: [{"a":[1,{"b":2}]}] done'), [{ a: [1, { b: 2 }] }]);
  });

  it('skips a broken candidate and takes the next valid one', () => {
    assert.deepEqual(extractJson('{broken} then {"ok":true}'), { ok: true });
  });

  it('repairs trailing commas, comments and smart quotes – outside strings only (was: a ", ]" in a string was changed)', () => {
    assert.deepEqual(extractJson('{"a":"x, ]", "b":[1,2,],}'), { a: 'x, ]', b: [1, 2] });
    assert.deepEqual(extractJson('{"u":"http://x", // the address\n"b":2,}'), { u: 'http://x', b: 2 });
    assert.deepEqual(extractJson('{“a”: 1}'), { a: 1 });
    assert.deepEqual(extractJson('{"path":"C:\\\\dir\\\\","n":1,}'), { path: 'C:\\dir\\', n: 1 });
  });

  it('the answer wins over the thinking; only thinking: the thinking is read', () => {
    assert.deepEqual(extractJson('<think>{"no":1}</think>{"yes":1}'), { yes: 1 });
    assert.deepEqual(tryExtractJson('<think>{"only":1}'), { only: 1 });
  });

  it('nothing valid: extractJson throws, tryExtractJson gives undefined', () => {
    assert.throws(() => extractJson('no json here'), /no valid JSON/);
    assert.equal(tryExtractJson("{'single': 1}"), undefined);
    assert.equal(tryExtractJson(''), undefined);
  });
});

describe('text: names, counts, languages', () => {
  it('slug: Turkish letters, accents, emoji, length, dashes at the ends', () => {
    assert.equal(slug(''), 'x');
    assert.equal(slug('🙂🙂'), 'x');
    assert.equal(slug('Çalışma Alanı'), 'calisma-alani');
    assert.equal(slug('İSTANBUL'), 'istanbul');
    assert.equal(slug('--a--'), 'a');
    assert.equal(slug('v1.2_beta'), 'v1.2_beta');
    assert.equal(slug('a'.repeat(100)).length, 80);
  });

  it('plural: 1 is singular, 0 and negative are plural, -y and -s/-x/-z/-ch/-sh nouns (was: "classs", "matchs")', () => {
    assert.equal(plural(1, 'file'), '1 file');
    assert.equal(plural(0, 'file'), '0 files');
    assert.equal(plural(-1, 'file'), '-1 files');
    assert.equal(plural(2, 'dependency'), '2 dependencies');
    assert.equal(plural(2, 'key'), '2 keys');
    assert.equal(plural(2, 'class'), '2 classes');
    assert.equal(plural(2, 'match'), '2 matches');
    assert.equal(plural(2, 'box'), '2 boxes');
    assert.equal(plural(2, 'flash'), '2 flashes');
    assert.equal(plural(2, 'quiz'), '2 quizes');
    assert.equal(plural(3, 'fix round'), '3 fix rounds');
  });

  it('indent: empty lines stay empty, a custom pad', () => {
    assert.equal(indent('a\n\nb'), '  a\n\n  b');
    assert.equal(indent('a', '> '), '> a');
    assert.equal(indent(''), '');
  });

  it('fnv1a: stable, 8 hex digits, different for different text', () => {
    assert.equal(fnv1a(''), '811c9dc5');
    assert.equal(fnv1a('a'), 'e40c292c');
    assert.match(fnv1a('Çalışma'), /^[0-9a-f]{8}$/);
    assert.notEqual(fnv1a('ab'), fnv1a('ba'));
  });

  it('requestLanguage: Turkish by its letters or words, German by umlauts and words, else undefined', () => {
    assert.equal(requestLanguage('Fix the bug in parser.c'), undefined);
    assert.equal(requestLanguage('hatayı düzelt'), 'Turkish');
    assert.equal(requestLanguage('NEDEN ÇALIŞMIYOR'), 'Turkish');
    assert.equal(requestLanguage('bu fonksiyon ne yapar'), 'Turkish');
    assert.equal(requestLanguage('Warum ist das nicht so'), undefined, 'German words without umlauts are not enough');
    assert.equal(requestLanguage('Warum ist die Größe falsch'), 'German');
    assert.equal(requestLanguage(''), undefined);
  });
});

describe('front matter', () => {
  it('reads CRLF, a BOM, quoted values with colons and doubled single quotes', () => {
    assert.deepEqual(parseFrontmatter('\uFEFF---\r\nname: x\r\ndescription: "a: b"\r\nq: \'it\'\'s\'\r\n---\r\nbody').data, { name: 'x', description: 'a: b', q: "it's" });
  });

  it('a block without its closing line is no front matter: everything is the body', () => {
    const r = parseFrontmatter('---\nname: x\nbody');
    assert.equal(r.present, false);
    assert.deepEqual(r.data, {});
    assert.equal(r.body, '---\nname: x\nbody');
  });

  it('lists inline (a quoted comma stays) and as a block; an empty key; booleans; folded text; comments', () => {
    const r = parseFrontmatter('---\nk: [a, "b, c", d]\nl:\n  - x\n  - y\nb: yes\nc: off\nempty:\nd: >\n  line one\n  line two\nn: a # comment\n---\n');
    assert.deepEqual(r.data, { k: ['a', 'b, c', 'd'], l: ['x', 'y'], b: true, c: false, empty: [], d: 'line one line two', n: 'a' });
  });

  it('fmBool, fmString, fmList on every kind of value', () => {
    assert.deepEqual(['true', 'Yes', 'ON', 'false', 'no', 'Off', '1', '0', 'maybe'].map((v) => fmBool(v)), [true, true, true, false, false, false, undefined, undefined, undefined]);
    assert.equal(fmBool(true), true);
    assert.equal(fmBool(undefined), undefined);
    assert.equal(fmString(undefined), undefined);
    assert.equal(fmString(['a', 'b']), 'a, b');
    assert.equal(fmString(3 as never), '3');
    assert.deepEqual(fmList(''), []);
    assert.deepEqual(fmList('a, "b",\n c'), ['a', 'b', 'c']);
    assert.deepEqual(fmList([' a ', '', 'b']), ['a', 'b']);
  });
});

describe('command policy: destructive commands in any spelling', () => {
  const refused = [
    'rm -rf /', 'rm -fr /', 'rm -r -f /', 'rm -Rf /', 'rm -rf /*', 'rm -rf //', 'rm --recursive --force /', 'sudo rm -rf --no-preserve-root /',
    'rm -rf ~', 'rm -rf ~/', 'rm -rf "$HOME"', 'rm -rf ${HOME}/*', 'rm -rf ..', 'rm -rf ../', 'rm -rf ../..', 'rm -rf ../*', 'make && rm -rf /',
    'rd /s /q C:\\', 'rmdir /S /Q c:', 'RD /s "D:\\"', 'del /s /q C:\\*', 'del /f /s /q C:\\*.*', 'rd /s /q %USERPROFILE%', 'erase /s C:\\',
    'Remove-Item -Recurse -Force C:\\', 'Remove-Item -Recurse $env:USERPROFILE', 'format c:', 'FORMAT D: /q',
  ];
  for (const c of refused) {
    it(`refuses: ${c}`, () => {
      assert.ok(destructive(c), c);
      assert.equal(checkCommand(c, denyMode).ok, false);
    });
  }
  const fine = ['rm -rf build', 'cd build && rm -rf *', 'rm -rf ./tmp', 'rm -rf /tmp/kurultay-x', 'rm -f /', 'rm a.txt', 'rd /q build', 'rd /s /q build', 'del /s *.obj', 'clang-format -i a.c', 'git log --format=%h', 'echo rm -rf /x', 'Remove-Item -Recurse .\\out'];
  for (const c of fine) {
    it(`allows: ${c}`, () => {
      assert.equal(destructive(c), undefined, c);
      assert.equal(checkCommand(c, denyMode).ok, true, c);
    });
  }

  it('git push is refused with options before it too (was: git -C dir push went through)', () => {
    for (const c of ['git push', 'git -C repo push origin', 'git -c user.name=x push', 'git --git-dir=.git push', 'git --no-pager push --force']) assert.equal(checkCommand(c, denyMode).ok, false, c);
    for (const c of ['git status', 'git log --oneline', 'git stash push -m x', 'git config push.default simple']) assert.equal(checkCommand(c, denyMode).ok, true, c);
  });

  it('the agent does not reach servers with its own commands; a word inside a command is fine', () => {
    for (const c of ['curl http://x', 'x && wget y', '(ssh host)', 'sudo scp a b', 'Invoke-WebRequest x', 'certutil -urlcache -f http://x a', 'cmd /c curl x']) assert.equal(checkCommand(c, denyMode).ok, false, c);
    for (const c of ['grep ssh notes.txt', 'npm install', 'echo curl', 'mvn -q package']) assert.equal(checkCommand(c, denyMode).ok, true, c);
    assert.equal(checkCommand('curl http://x', { ...denyMode, allowNetworkCommands: true }).ok, true);
  });
});

describe('command policy: allow-list mode keeps writes in the project', () => {
  const refused = ['rm -rf build /', 'rm -rf build/../..', 'cp a.txt /etc/x', 'mv build ../elsewhere', 'mkdir ~/x', 'touch C:\\x.txt', 'ln -s a /usr/bin/a', 'make > /etc/x', 'echo $(id)', 'echo `id`', 'git status && git push', 'sudo make', '../evil.sh'];
  for (const c of refused) it(`refuses: ${c}`, () => assert.equal(checkCommand(c, allowMode).ok, false, c));
  const fine = ['rm -rf build', 'rm -rf ./x', 'mkdir -p build/gen', 'cp a.txt build/', 'touch /tmp/x', 'chmod +x ./gradlew', 'make 2>/dev/null', 'timeout 10 make', 'cd build && make', './gradlew test', 'git status'];
  for (const c of fine) it(`allows: ${c}`, () => assert.equal(checkCommand(c, allowMode).ok, true, c));
});

describe('command policy: segments and secrets', () => {
  it('splits on ; && || | & and new lines – never inside quotes or after a backslash', () => {
    assert.deepEqual(commandSegments('echo "a && b" && ls'), ['echo "a && b"', 'ls']);
    assert.deepEqual(commandSegments("echo 'x;y' ; pwd"), ["echo 'x;y'", 'pwd']);
    assert.deepEqual(commandSegments('echo \\; x'), ['echo \\; x']);
    assert.deepEqual(commandSegments('a || b\nc | d & e'), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(commandSegments('echo "say \\"x;y\\"" ; z'), ['echo "say \\"x;y\\""', 'z']);
  });

  it('redirections are not separators: 2>&1, &>file, >&2', () => {
    assert.deepEqual(commandSegments('a 2>&1 | b'), ['a 2>&1', 'b']);
    assert.deepEqual(commandSegments('a &>f'), ['a &>f']);
    assert.deepEqual(commandSegments('a >&2'), ['a >&2']);
  });

  it('leading variable assignments are taken off; an unterminated quote is one segment; empties dropped', () => {
    assert.deepEqual(commandSegments('FOO=1 BAR="x y" make'), ['make']);
    assert.deepEqual(commandSegments('echo "unterminated && x'), ['echo "unterminated && x']);
    assert.deepEqual(commandSegments(' ; ; '), []);
  });

  it('secrets by the parts of their names, any case; words that only contain one stay (was: MONKEY, AUTHOR, SESSIONNAME removed)', () => {
    const env = { API_KEY: '1', api_key: '1', GITHUB_TOKEN: '1', AWS_SECRET_ACCESS_KEY: '1', DB_PASS: '1', MYSQL_PWD: '1', NPM_AUTH_TOKEN: '1', APIKEY: '1', GHTOKEN: '1', 'GITLAB-PAT': '1', SSH_AUTH_SOCK: '1', MONKEY: '1', KEYBOARD_LAYOUT: '1', AUTHOR: '1', SESSIONNAME: '1', PATH: '1', JAVA_HOME: '1', JAVA_HOME_25: '1', PWD: '1', OLDPWD: '1', TOKENIZERS_PARALLELISM: '1', PASSAGE_DIR: '1', XAUTHORITY: '1' };
    const { env: kept, removed } = scrubEnv(env);
    assert.deepEqual(removed.sort(), ['API_KEY', 'APIKEY', 'AWS_SECRET_ACCESS_KEY', 'DB_PASS', 'GHTOKEN', 'GITHUB_TOKEN', 'GITLAB-PAT', 'MYSQL_PWD', 'NPM_AUTH_TOKEN', 'SSH_AUTH_SOCK', 'api_key'].sort());
    for (const k of ['MONKEY', 'KEYBOARD_LAYOUT', 'AUTHOR', 'SESSIONNAME', 'PATH', 'JAVA_HOME', 'JAVA_HOME_25', 'PWD', 'OLDPWD', 'TOKENIZERS_PARALLELISM', 'PASSAGE_DIR', 'XAUTHORITY']) assert.equal(kept[k], '1', k);
    assert.deepEqual(scrubEnv({ API_KEY: 'x' }, ['API_KEY']).removed, []);
  });
});

describe('pipeline variables', () => {
  it('finds every spelling: $X ${X} ${X:-d} $(X) %X% ${{ env.X }} $[[ inputs.X ]]', () => {
    assert.deepEqual(variablesIn('mvn -Dx=$FOO ${BAR:-d} $(BAZ) %WIN% ${{ env.Q }} $[[ inputs.v ]]'), ['FOO', 'BAR', 'BAZ', 'WIN', 'Q', 'v']);
  });

  it('command substitution, $$, positional parameters and percent signs are not variables', () => {
    assert.deepEqual(variablesIn('echo $(date +%s)'), []);
    assert.deepEqual(variablesIn('echo $$ $1 $?'), []);
    assert.deepEqual(variablesIn('100% sure, 50% done'), []);
    assert.deepEqual(variablesIn(''), []);
  });

  it('a variable the machine has is not a pipeline input; an unknown one is', () => {
    assert.equal(fromEnvironment('PATH'), true);
    assert.equal(fromEnvironment('KURULTAY_NO_SUCH_VARIABLE'), false);
    assert.equal(fromEnvironment('X', { X: '' }), true, 'set, even to nothing');
  });
});

describe('YAML (CI pipelines)', () => {
  it('scalars, quotes, comments, block and folded text, flow collections, anchors and merge keys', () => {
    const y = parseYaml('a: 1\nb: "x: y"\nc:\n  - 1\n  - two\nd: |\n  l1\n  l2\ne: >\n  f1\n  f2\nf: &anc\n  k: v\ng:\n  <<: *anc\n  z: 1\nh: [1, 2, "3"]\ni: {x: 1, y: [a, b]}\nj: ~\nk: null\nl: true\nm: 0x10\nn: "#not comment" # comment\no: \'single \'\'q\'\'\'\n');
    assert.deepEqual(y, { a: 1, b: 'x: y', c: [1, 'two'], d: 'l1\nl2\n', e: 'f1 f2\n', f: { k: 'v' }, g: { k: 'v', z: 1 }, h: [1, 2, '3'], i: { x: 1, y: ['a', 'b'] }, j: null, k: null, l: true, m: '0x10', n: '#not comment', o: "single 'q'" });
  });

  it('empty input, only comments, a key without a value, a top-level list, a colon in a value', () => {
    assert.equal(parseYaml(''), null);
    assert.equal(parseYaml('# only a comment\n'), null);
    assert.deepEqual(parseYaml('a:\n'), { a: null });
    assert.deepEqual(parseYaml('- a\n- b\n'), ['a', 'b']);
    assert.deepEqual(parseYaml('key: value with: colon'), { key: 'value with: colon' });
  });

  it('CRLF line ends; several documents read as one', () => {
    assert.deepEqual(parseYaml('a: 1\r\nb:\r\n  - x\r\n'), { a: 1, b: ['x'] });
    assert.deepEqual(parseYaml('a: 1\n---\nb: 2\n'), { a: 1, b: 2 });
  });
});

describe('git remotes', () => {
  it('kinds, hosts and users of every address form', () => {
    const cases: Array<[string, string, string, string | undefined]> = [
      ['git@host:group/repo.git', 'ssh', 'host', 'git'],
      ['host:group/repo.git', 'ssh', 'host', undefined],
      ['ssh://u@h.example:2222/g/r', 'ssh', 'h.example', 'u'],
      ['https://u:p@Gitlab.Example/g/r.git', 'https', 'gitlab.example', 'u'],
      ['http://h/r', 'https', 'h', undefined],
      ['file:///x/r.git', 'local', '', undefined],
      ['/local/path', 'local', '', undefined],
      ['C:\\repo', 'local', '', undefined],
      ['C:/repo', 'local', '', undefined],
      ['./dir:with/colon', 'local', '', undefined],
      ['git://h/r', 'local', 'h', undefined],
    ];
    for (const [url, kind, host, user] of cases) assert.deepEqual([remoteKind(url), remoteHost(url), remoteUser(url)], [kind, host, user], url);
  });

  it('a failed fetch: credentials by the kind of the remote, an unknown host key, anything else as it is', () => {
    assert.equal(failure('fatal: Authentication failed for x', 'https://h/r').auth, 'https');
    assert.equal(failure('fatal: Authentication failed for x', 'git@h:r').auth, undefined, 'an HTTPS message for an SSH remote is no credential question');
    assert.equal(failure('git@h: Permission denied (publickey).', 'git@h:r').auth, 'ssh');
    assert.equal(failure('Load key "/k": incorrect passphrase supplied', 'gitlab:g/r').auth, 'ssh');
    assert.equal(failure('Host key verification failed.', 'git@h:r').hostKey, true);
    assert.equal(failure('', 'https://h/r').error, 'git fetch failed');
    const long = failure('a\nb\nc\nd\ne', 'https://h/r');
    assert.equal(long.error, 'c d e', 'the last three lines');
  });
});

describe('paths in the project', () => {
  it('a path that leaves the project, an empty one and the protected folders are refused', () => {
    const root = '/root/proj';
    for (const p of ['../x', '/etc/passwd', '', '.', 'a/../..', '.git/config', 'a/.git/x', '.kurultay', '.kurultay/state.json']) assert.throws(() => safeRelPath(root, p), p);
    assert.equal(safeRelPath(root, './a/../b'), 'b');
    assert.equal(safeRelPath(root, 'a//b'), 'a/b');
    assert.equal(safeRelPath(root, 'dir/'), 'dir');
    assert.equal(safeRelPath(root, '.gitignore'), '.gitignore');
    assert.equal(safeRelPath(root, '.github/workflows/ci.yml'), '.github/workflows/ci.yml');
  });

  it("a diff's a/ b/ prefix is taken off – not a project folder named a or b (was: a/x.c became x.c)", () => {
    const root = tmpProject({ 'a/x.c': 'int x;', 'src/y.c': 'int y;' });
    assert.equal(safeRelPath(root, 'a/x.c'), 'a/x.c');
    assert.equal(safeRelPath(root, 'b/src/y.c'), 'src/y.c');
    assert.equal(safeRelPath(root, 'a/src/y.c'), 'src/y.c');
    assert.equal(safeRelPath(root, 'a/new.c'), 'a/new.c', 'a new file in the folder a stays there');
    assert.equal(safeRelPath(root, 'b/new.c'), 'new.c', 'no folder b: a diff prefix');
  });
});

const gitAdd = (root: string) => {
  try {
    execFileSync('git', ['add', '-A'], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

describe('folders named like build outputs', () => {
  const files = {
    '.gitignore': 'target/\n/build/\n',
    'src/main/java/com/acme/build/Tool.java': 'class Tool {}',
    'src/main/java/com/acme/out/Writer.java': 'class Writer {}',
    'bin/run.sh': 'echo run',
    'build.sh': 'echo build',
    'scripts/build': 'echo build',
    'target/classes/Tool.class': 'binary',
    'build/generated.c': 'int g;',
    'dist/bundle.js': 'x',
  };

  it('the sandbox copies what git lists in them (a Java package com.acme.build, bin/ scripts), not the ignored outputs (was: left out)', async () => {
    const root = tmpProject(files, { git: true });
    if (!gitAdd(root)) return;
    const m = new Materializer(root, join(root, '.kurultay'), { isolation: 'sandbox', sandbox: { size: 1 } });
    const seen = await m.execute(new Overlay('w', root), async (dir) => Object.fromEntries(Object.keys(files).map((f) => [f, existsSync(join(dir, f))])));
    assert.deepEqual(seen, {
      '.gitignore': true,
      'src/main/java/com/acme/build/Tool.java': true,
      'src/main/java/com/acme/out/Writer.java': true,
      'bin/run.sh': true,
      'build.sh': true,
      'scripts/build': true,
      'target/classes/Tool.class': false,
      'build/generated.c': false,
      'dist/bundle.js': true,
    });
  });

  it('without git: the folders are left out, a file is never left out for its name (was: scripts/build)', async () => {
    const root = tmpProject({ 'scripts/build': 'echo', 'build/out.c': 'x', 'src/a.c': 'int a;' });
    const m = new Materializer(root, join(root, '.kurultay'), { isolation: 'sandbox', sandbox: { size: 1 } });
    const seen = await m.execute(new Overlay('w', root), async (dir) => [existsSync(join(dir, 'scripts/build')), existsSync(join(dir, 'build/out.c')), readFileSync(join(dir, 'src/a.c'), 'utf8')]);
    assert.deepEqual(seen, [true, false, 'int a;']);
  });

  it('the index reads the sources git lists in them; ignored outputs and committed bundles stay out (was: com.acme.build was not indexed)', () => {
    const root = tmpProject(files, { git: true });
    if (!gitAdd(root)) return;
    const paths = scanProject(root).map((f) => f.path);
    assert.ok(paths.includes('src/main/java/com/acme/build/Tool.java'), paths.join(', '));
    assert.ok(paths.includes('src/main/java/com/acme/out/Writer.java'));
    assert.ok(!paths.some((p) => p.startsWith('target/') || p.startsWith('build/') || p.startsWith('dist/')), paths.join(', '));
  });
});

describe('async building blocks', () => {
  it('settleQuorum with a signal stopped before it began: every call starts stopped (was: they ran)', async () => {
    const ac = new AbortController();
    ac.abort(new Error('stopped before'));
    let started = 0;
    const r = await settleQuorum([async (s) => { started++; await sleep(200, s); return 1; }, async (s) => { started++; await sleep(200, s); return 2; }], { signal: ac.signal });
    assert.equal(started, 2);
    assert.deepEqual(r.map((x) => x.ok), [false, false]);
  });

  it('settleQuorum: nothing to run, every call failing', async () => {
    assert.deepEqual(await settleQuorum([]), []);
    const r = await settleQuorum([async () => { throw new Error('a'); }, async () => { throw new Error('b'); }]);
    assert.deepEqual(r.map((x) => (x.ok ? 'ok' : errorMessage(x.error))), ['a', 'b']);
  });

  it('mapLimit: results in order, never more at once than the limit, a limit of 0 is 1, an error ends it', async () => {
    let now = 0;
    let most = 0;
    const out = await mapLimit([30, 5, 20, 1, 10], 2, async (ms, i) => {
      most = Math.max(most, ++now);
      await sleep(ms);
      now--;
      return i;
    });
    assert.deepEqual(out, [0, 1, 2, 3, 4]);
    assert.equal(most, 2);
    assert.deepEqual(await mapLimit([], 3, async (x) => x), []);
    let one = 0;
    let peak = 0;
    await mapLimit([1, 2, 3], 0, async () => { peak = Math.max(peak, ++one); await sleep(1); one--; });
    assert.equal(peak, 1);
    await assert.rejects(mapLimit([1, 2, 3], 2, async (x) => { if (x === 2) throw new Error('boom'); return x; }), /boom/);
  });

  it('Semaphore: a capacity under 1 is 1; a stopped waiter leaves the queue; setLimit lets waiters in; release never goes below 0', async () => {
    const s = new Semaphore(0);
    assert.equal(s.limit, 1);
    assert.equal(s.tryAcquire(), true);
    const ac = new AbortController();
    const waiting = s.acquire(ac.signal);
    assert.equal(s.queued, 1);
    ac.abort(new Error('gone'));
    await assert.rejects(waiting, /gone/);
    assert.equal(s.queued, 0);
    const later = s.acquire();
    s.setLimit(2);
    await later;
    assert.equal(s.inUse, 2);
    s.release();
    s.release();
    s.release();
    assert.equal(s.inUse, 0);
    const pre = new AbortController();
    pre.abort(new Error('before'));
    s.setLimit(1);
    s.tryAcquire();
    await assert.rejects(s.acquire(pre.signal), /before/);
  });

  it('sleep and withTimeout: a signal stopped before, a parent that stops, the timeout itself', async () => {
    const pre = new AbortController();
    pre.abort(new Error('pre'));
    await assert.rejects(sleep(1000, pre.signal), /pre/);
    const t = withTimeout(pre.signal, 1000);
    assert.equal(t.signal.aborted, true);
    t.dispose();
    const parent = new AbortController();
    const c = withTimeout(parent.signal, 1000);
    parent.abort(new Error('parent'));
    assert.equal(c.signal.aborted, true);
    c.dispose();
    const own = withTimeout(undefined, 5);
    await sleep(30);
    assert.match(String((own.signal.reason as Error).message), /timeout after 5ms/);
    own.dispose();
  });

  it('runSteps and runStepsYielding: the value, every step seen, a stop between steps', async () => {
    function* steps(n: number): Generator<number, string> {
      for (let i = 0; i < n; i++) yield i;
      return 'done';
    }
    assert.equal(runSteps(steps(3)), 'done');
    const seen: number[] = [];
    assert.equal(await runStepsYielding(steps(3), (p) => seen.push(p)), 'done');
    assert.deepEqual(seen, [0, 1, 2]);
    const ac = new AbortController();
    await assert.rejects(runStepsYielding(steps(100), (p) => p === 2 && ac.abort(new Error('stop')), ac.signal), /stop/);
  });
});

describe('error texts', () => {
  it('errorMessage: the cause of a fetch, its code, an AggregateError; thrown objects and values (was: "[object Object]")', () => {
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' });
    assert.equal(errorMessage(Object.assign(new Error('fetch failed'), { cause: refused })), 'fetch failed (connect ECONNREFUSED 127.0.0.1:1)');
    assert.equal(errorMessage(Object.assign(new Error('fetch failed'), { cause: new AggregateError([new Error('first')]) })), 'fetch failed (first)');
    assert.equal(errorMessage(Object.assign(new Error('x'), { cause: Object.assign(new Error('boom'), { code: 'EX' }) })), 'x (EX: boom)');
    assert.equal(errorMessage({ code: -32601, message: 'Method not found' }), 'Method not found');
    assert.equal(errorMessage({ code: 1 }), '{"code":1}');
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    assert.equal(errorMessage(loop), '[object Object]');
    assert.equal(errorMessage('plain'), 'plain');
    assert.equal(errorMessage(null), 'null');
    assert.equal(errorMessage(undefined), 'undefined');
  });

  it('networkHint / connectionText / httpText: what a person reads', () => {
    assert.match(networkHint('self signed certificate in certificate chain')!, /certificate/);
    assert.match(networkHint('getaddrinfo ENOTFOUND llm.local')!, /name is not found/);
    assert.match(networkHint('connect ECONNREFUSED')!, /nothing answers/);
    assert.match(networkHint('net::ERR_TUNNEL_CONNECTION_FAILED')!, /proxy/);
    assert.equal(networkHint('HTTP 500'), undefined);
    assert.match(connectionText('net::ERR_INTERNET_DISCONNECTED'), /no network connection/);
    assert.match(connectionText('fetch failed'), /does not answer/);
    assert.equal(connectionText('a parse error'), 'a parse error');
    // Kurultay's own clock is not a network problem: the server took the request, the model was silent
    assert.equal(connectionText('timeout (deepseek@e): no first token within 180 s'), 'No answer in time – the server took the request, but the model did not answer within 180 s (busy or stuck)');
    assert.match(connectionText('timeout (m@e): total time of 45 s exceeded'), /^No answer in time – .*within 45 s/);
    assert.match(connectionText('timeout (m@e): stream silent for 90 s'), /stopped in the middle of its answer for 90 s/);
    assert.match(connectionText('connect ETIMEDOUT 10.0.0.1:443'), /^Not connected – no connection/);
    assert.match(httpText('HTTP 401 Unauthorized'), /API key/);
    assert.match(httpText('HTTP 404'), /\/v1/);
    assert.match(httpText('HTTP 429'), /Rate limited/);
    assert.match(httpText('HTTP 529 overloaded'), /Busy/);
    assert.match(httpText('HTTP 502'), /Server error/);
    assert.equal(httpText('HTTP 200 fine'), 'HTTP 200 fine');
    assert.equal(httpText('HTTP 4040'), 'HTTP 4040', 'not a status');
  });
});

describe('configuration: environment variables in values', () => {
  it('${X} and ${X:-default} as in a shell: the default when X is unset or empty (was: empty stayed empty)', () => {
    const keep = { ...process.env };
    try {
      process.env.K_SET = 'value';
      process.env.K_EMPTY = '';
      delete process.env.K_UNSET;
      const c = parseConfig({ endpoints: [{ name: 'e', baseUrl: 'http://${K_SET}/v1/', apiKey: '${K_EMPTY:-fallback}', headers: { a: '${K_UNSET:-d}', b: '${K_UNSET}', c: 'x-${K_SET}-${K_UNSET:-}' } }] });
      const e = c.endpoints[0];
      assert.equal(e.baseUrl, 'http://value/v1', 'the trailing slash is taken off');
      assert.equal(e.apiKey, 'fallback');
      assert.deepEqual(e.headers, { a: 'd', b: '', c: 'x-value-' });
    } finally {
      process.env = keep;
    }
  });
});

describe('the kind of a request', () => {
  type Call = { maxTokens?: number; exclude?: string[] };
  const fake = (answers: Array<{ model: string; content: string } | Error>) => {
    const calls: Call[] = [];
    const router = {
      chat: async (req: { maxTokens?: number }, opts: { exclude?: string[] }) => {
        calls.push({ maxTokens: req.maxTokens, exclude: [...(opts.exclude ?? [])] });
        const a = answers[calls.length - 1];
        if (!a || a instanceof Error) throw a ?? new Error('no model');
        return { ...a, thinking: '', toolCalls: [], finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 }, ttftMs: 1, durationMs: 1 };
      },
    };
    return { router: router as never, calls };
  };

  it('a reasoning model gets room to think; one that gives no kind (its thinking ran out) – the next model is asked (was: the task ran as a task)', async () => {
    const one = fake([{ model: 'thinker@e', content: '' }, { model: 'other@e', content: 'problem' }]);
    assert.equal(await requestKind(one.router, 'Why is the Pages column empty for a while?'), 'problem');
    assert.deepEqual(one.calls, [{ maxTokens: 4000, exclude: [] }, { maxTokens: 4000, exclude: ['thinker@e'] }]);
    // twice no kind: undefined (the task runs as asked); an error: undefined, no second call
    const none = fake([{ model: 'a@e', content: 'hmm' }, { model: 'b@e', content: 'I cannot tell' }]);
    assert.equal(await requestKind(none.router, 'x'), undefined);
    assert.equal(none.calls.length, 2);
    const err = fake([new Error('down')]);
    assert.equal(await requestKind(err.router, 'x'), undefined);
    assert.equal(err.calls.length, 1);
    // the first answer is enough
    const first = fake([{ model: 'a@e', content: 'change' }]);
    assert.equal(await requestKind(first.router, 'add a button'), 'change');
    assert.equal(first.calls.length, 1);
  });

  it('a stop while it asks is a stop, not "no kind"', async () => {
    const ac = new AbortController();
    const router = { chat: async () => { ac.abort(new Error('stopped')); throw new Error('aborted'); } } as never;
    await assert.rejects(requestKind(router, 'x', ac.signal), /stopped/);
  });

  it('the word the answer starts with, else the last one it names; its thinking is not the answer (was: "change – not a question" read as question)', () => {
    assert.equal(kindOf('change'), 'change');
    assert.equal(kindOf('Change.'), 'change');
    assert.equal(kindOf('**question**'), 'question');
    assert.equal(kindOf('change – it is not a question'), 'change');
    assert.equal(kindOf('It names a problem, so the answer is: problem'), 'problem');
    assert.equal(kindOf('<think>maybe a question, or a change</think>problem'), 'problem');
    assert.equal(kindOf('<think>a question?'), undefined);
    assert.equal(kindOf('I cannot tell'), undefined);
    assert.equal(kindOf(''), undefined);
  });
});

// the desktop window's formatter (plain JS, no DOM)
let dir = dirname(fileURLToPath(import.meta.url));
while (!existsSync(join(dir, 'desktop', 'renderer', 'markup.js')) && dirname(dir) !== dir) dir = dirname(dir);
const M = (await import(pathToFileURL(join(dir, 'desktop', 'renderer', 'markup.js')).href)) as { parseMarkdown: (t: string) => Array<Record<string, unknown>> };

describe('Markdown corner cases', () => {
  it('a | in `code` or written \\| stays in its cell (was: the cell was split)', () => {
    const [t] = M.parseMarkdown('| a | b |\n|---|---|\n| `x|y` | 2 |\n| c \\| d | e |');
    assert.deepEqual(t, { k: 'table', head: ['a', 'b'], rows: [['`x|y`', '2'], ['c | d', 'e']] });
  });

  it('an unclosed code fence runs to the end; seven #s are no heading; nothing is no block', () => {
    assert.deepEqual(M.parseMarkdown('```js\nunclosed\n'), [{ k: 'code', lang: 'js', code: 'unclosed\n' }]);
    assert.deepEqual(M.parseMarkdown('####### h7'), [{ k: 'p', text: '####### h7' }]);
    assert.deepEqual(M.parseMarkdown(''), []);
  });
});
