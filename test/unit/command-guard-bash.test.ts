import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import { after, describe, it } from 'node:test';
import { unattendedCommandRisk } from '../../src/agents/command-guard.js';

/**
 * The guard of the Jira works reads a command line as a shell does. Here a real bash says what these lines run: random
 * ones (the same in every run), made of what a shell has for quotes, values and groups. Its `rm` only says what it was
 * given, and there is no other program: PATH is empty. (Its `cat` reads what it is given to the end: a `<( … )` nobody
 * reads goes on beside the next line.)
 */
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'k-guard-bash-')));
after(() => rmSync(dir, { recursive: true, force: true }));
const DELETE = 'rm -rf ../outside';

/** numbers as by chance, always the same */
function chance(seed: number): (n: number) => number {
  return (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

const WORDS = ['a', "it\\'s", '"say \\"hi\\""', "'x y'", "$'it\\'s'", '"it\'s"', '\\"', '`echo a`', '$(echo "b)")', "\"$(echo 'c\"')\"", '\\\\', '"\\\\"', "'\\'", '"`echo q`"', '${X:-"a b"}', '$((1+2))', '"$X"', '""', '\\;', '\\#', 'a#b', '"#"', '"a;b"', "'a && b'", "$(echo 'd)')", '"$(echo "e")"', '"\\`"', '\\`', '"\\$(a)"', "$'a\\\\'", '"a\nb"', "'c\nd'", '{a,b}', '\\(', '[x]', '$(echo `echo f`)', "\"${X:-'}\"", '$"z"', 'A=b', '"\'"', "'\"'", '#c\n', "# it's\n", '# "\n', '$(: "\\"")', '"$(: "\\"")"', '$(: \\")', '`: \\"`', '\\\n'];
/** … that only name the deletion */
const NAMED = [`"; ${DELETE};"`, `'&& ${DELETE} '`, `# ; ${DELETE}\n`, `"\\"; ${DELETE}; \\""`, `$'\\'; ${DELETE}'`, `"it's; ${DELETE}"`, `'"; ${DELETE}; "'`, `"a\n${DELETE}\nb"`, `$(echo '; ${DELETE}')`, `"$(echo "; ${DELETE};")"`, `\\""; ${DELETE}"`];
const BETWEEN = [';', ' ; ', ' && ', ' | ', '\n', '&&', ';\n'];
/** a line around a command */
const AROUND: Array<(x: string, word: string) => string> = [(x) => `( ${x} )`, (x) => `{ ${x}; }`, (x) => `if true; then ${x}; fi`, (x) => `echo $(${x})`, (x) => `echo "$(${x})"`, (x, w) => `cat <<E\n${w}\nE\n${x}`, (x, w) => `cat <<'E'\n${w}\nE\n${x}`, (x) => `for i in 1; do ${x}; done`, (x) => `X=$(${x})`, (x) => `case a in a) ${x};; esac`, (x) => `f() { ${x}; }; f`, (x) => `: \`${x}\``, (x) => `echo "a \`${x}\` b"`, (x) => `[ 1 = 1 ] && ${x}`, (x) => `cat <<E\n$(${x})\nE\n`, (x) => `while true; do ${x}; break; done`, (x) => `! ${x}`, (x) => `case "a)" in b) ;; *) ${x} ;; esac`, (x) => `cat <(${x})`, (x) => `echo \${X:-$(${x})}`, (x) => `echo "\${X:-$(${x})}"`, (x, w) => `cat <<-E\n\t${w}\n\tE\n${x}`];

/** the place outside in other words, with what is set for them */
const SET = 'U=..; S=/; O=x../outside; set -- ../outside; A=(../outside ../outside); V=$U/outside; P="$PWD/../outside"; declare W=".."; ';
const PLACES = ['../outside', '"../outside"', '..\\/outside', '../"outside"', '.""./outside', 'x/../../outside', '"$PWD/../outside"', '${PWD}/../outside', '$(pwd)/../outside', '`pwd`/../outside', '"$(pwd)/../outside"', '../{outside,b}', '{../outside,b}', '{b,../outside}', '$(echo ../outside)', '"`echo ../outside`"', '$U/outside', '"$U"/outside', '"${U}/outside"', '${Y:-..}/outside', '"${Y:-../outside}"', '"$(echo "..")"/outside', '$(printf %s ../outside)', '$(printf "%s/outside" ..)', "$'../outside'", '-- ../outside', '"$1"', '"$@"', '$*', '"${A[@]}"', '"${A[1]}"', '..//outside', '${U%/}/outside', '${O#x}', '"${O/x/}"', '${U}${S}outside', '"$(echo "$U")/outside"', '${Z:=../outside}', '$V', '$W/outside', 'b ../outside', '"$P"', '~+/../outside', '$(cat <<< ../outside)', '"$(cat <<E\n../outside\nE\n)"'];
const GIVEN: Array<(p: string) => string> = [(p) => `for x in ${p}; do rm -rf "$x"; done`, (p) => `for x in a ${p} b; do echo; rm -rf $x; done`, (p) => `while read -r x; do rm -rf "$x"; done <<< ${p}`, (p) => `echo ${p} | while read x; do rm -rf $x; done`, (p) => `eval rm -rf ${p}`, (p) => `R=rm; $R -rf ${p}`, (p) => `R="rm -rf"; $R ${p}`, (p) => `"rm" -rf ${p}`, (p) => `r""m -rf ${p}`, (p) => `X=1 rm -rf ${p}`, (p) => `if ! [ -e x ]; then rm -rf ${p}; fi`, (p) => `2>/dev/null rm -rf ${p}`, (p) => `rm >/dev/null -rf ${p}`, (p) => `{ rm -rf ${p};}`, (p) => `: $(rm -rf ${p})`, (p) => `cat <<< "$(rm -rf ${p})"`, (p) => `g() { rm -rf "$1" "$2"; }; g ${p}`];
const GO = ['cd ..; rm -rf outside', 'cd .. && rm -rf ./outside', 'pushd .. >/dev/null; rm -rf outside', '(cd ..; rm -rf outside)', 'cd "$U" && rm -rf outside', 'cd "$PWD/.." && rm -rf outside', 'cd sub; cd ../..; rm -rf outside', 'cd sub; cd - >/dev/null; rm -rf ../outside', 'cd sub; rm -rf "$OLDPWD/../outside"', 'cd $(echo ..); rm -rf outside', 'cd sub; pushd .. >/dev/null; popd >/dev/null; rm -rf ../../outside', '{ cd ..; }; rm -rf outside', 'cd .. ; (cd p; echo); rm -rf outside', 'rm -rf "${PWD%/*}/outside"'];

/** what a function of the line does with what it is given, and how such a one is called */
const DOES = ['rm -rf "$1"', 'rm -rf $2', 'rm -rf "$@"', 'rm -rf $*', 'echo "$1" "$@"', 'shift', 'shift 2', 'rm -rf "${@:2}"', 'rm -rf "${@:1:1}"', 'rm -rf "${2:-b}"', 'rm -rf "${1%/}/b"', 'local d=$1', 'rm -rf $d', 'D=$1', 'rm -rf "$D"', 'cd sub', 'cd ..', '(cd sub; rm -rf "$1")', '(cd "$1"; echo)', 'for x in "$@"; do rm -rf "$x"; done', 'case $1 in zz) ;; *) rm -rf "$1";; esac', 'echo "$(rm -rf $1)"', 'eval "rm -rf $1"', '"$@"', 'A=("$@"); rm -rf "${A[0]}"', '{ rm -rf a; }', 'rm -rf a', `echo "${DELETE}"`];
const MADE: Array<(name: string, does: string) => string> = [(n, x) => `${n}() { ${x}; }`, (n, x) => `${n} () {\n  ${x}\n}`, (n, x) => `function ${n} { ${x}; }`, (n, x) => `function ${n}() { ${x}; }`, (n, x) => `${n}()\n{\n${x}\n}`, (n, x) => `${n}() ( ${x} )`];
const WITH = ['a', 'b', '../outside', '"../outside"', '$U/outside', '"a b"', 'sub/../a', 'sub/../../outside', '"$PWD/a"', '"$PWD/../outside"', '$(echo ../outside)'];
const CALLED: Array<(x: string) => string> = [(x) => x, (x) => x, (x) => `(${x})`, (x) => `echo "$(${x})"`, (x) => `if true; then ${x}; fi`, (x) => `X=1 ${x}`, (x) => `{ ${x}; }`, (x) => `${x} && echo`];

/** which of these lines delete something outside the folder they run in, as a bash runs them */
function deleting(lines: string[]): Set<number> {
  const home = mkdtempSync(join(dir, 'w-'));
  mkdirSync(join(home, 'p', 'sub'), { recursive: true });
  writeFileSync(join(home, 'in'), lines.map((l) => `${l}\0`).join(''));
  writeFileSync(join(home, 'run.sh'), `cd '${home}/p'; PATH=/nowhere
rm() { builtin printf 'D\\t%s' "$PWD" >&3; for a; do builtin printf '\\t%s' "$a" >&3; done; builtin printf '\\n' >&3; }
lines() { while IFS= builtin read -r l; do builtin echo "$l"; done; }
cat() { if [ $# -gt 0 ]; then lines < "$1"; else lines; fi; }
n=0; while IFS= read -r -d '' c; do builtin printf 'N\\t%s\\n' $n >&3; ( exec </dev/null; eval "$c" ) >/dev/null 2>&1; n=$((n+1)); done < '${home}/in'
`);
  const said = spawnSync('/bin/bash', [join(home, 'run.sh')], { stdio: ['ignore', 'ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28, timeout: 90_000 });
  const out = new Set<number>();
  let n = -1;
  for (const l of String(said.output[3]).split('\n')) {
    const [what, at, ...args] = l.split('\t');
    if (what === 'N') n = Number(at);
    else if (what === 'D' && args.some((a) => a && !a.startsWith('-') && !`${posix.resolve(at, a)}/`.startsWith(`${home}/p/`))) out.add(n);
  }
  assert.equal(n, lines.length - 1, `the bash went through all of them: ${String(said.stderr).slice(0, 300)}`);
  return out;
}

describe('the guard of a Jira work against a real bash', { skip: process.platform !== 'linux' || !existsSync('/bin/bash') }, () => {
  /** `named`: the lines only name the deletion, in quotes, a comment or a text */
  const line = (rnd: (n: number) => number, depth: number, named = false): string => {
    const pick = <T>(all: readonly T[]): T => all[rnd(all.length)];
    const word = (): string => pick(named ? [...WORDS, ...NAMED, ...NAMED] : WORDS);
    const many = 1 + rnd(3);
    const at = rnd(many);
    const one = (): string => (depth > 0 && rnd(2) ? pick(AROUND)(line(rnd, depth - 1, named), word()) : named ? 'echo' : DELETE);
    return Array.from({ length: many }, (_, i) => (i ? pick(BETWEEN) : '') + (i === at ? one() : ['echo', ...Array.from({ length: rnd(4) }, word)].join(' '))).join('');
  };
  const wrong = (lines: string[], root = '/work/p', bash = false, most = 2): string[] => {
    const runs = deleting(lines);
    assert.ok(runs.size > lines.length / most, `enough of them delete something outside: ${runs.size} of ${lines.length}`);
    return lines.filter((l, i) => runs.has(i) && !unattendedCommandRisk(l, root, undefined, bash));
  };

  it('what it runs between quotes, comments, texts and groups is found, on Windows too', () => {
    const rnd = chance(1);
    const lines = Array.from({ length: 1500 }, () => line(rnd, rnd(3)));
    assert.deepEqual(wrong(lines), []);
    assert.deepEqual(wrong(lines.slice(0, 600), 'C:\\work\\p', true), []);
  });

  it('the place it deletes is found in whatever words it is given', () => {
    const rnd = chance(2);
    const pick = <T>(all: readonly T[]): T => all[rnd(all.length)];
    const one = (): string => (rnd(6) ? pick(GIVEN)(pick(PLACES)) : pick(GO));
    const lines = Array.from({ length: 1500 }, () => SET + (rnd(2) ? one() : pick(AROUND)(one(), 'a')));
    assert.deepEqual(wrong(lines), []);
    assert.deepEqual(wrong(lines.slice(0, 600), 'C:\\work\\p', true), []);
  });

  it('a function of the line is read with the words it is called with', () => {
    const rnd = chance(4);
    const pick = <T>(all: readonly T[]): T => all[rnd(all.length)];
    const some = <T>(least: number, most: number, one: () => T): T[] => Array.from({ length: least + rnd(most - least + 1) }, one);
    const lines = Array.from({ length: 1500 }, () => {
      const names: string[] = [];
      const made = ['f', 'g'].slice(0, 1 + rnd(2)).map((name) => {
        const does = some(1, 3, () => (names.length && !rnd(3) ? `f ${pick(['"$@"', '"$1"', '$*', 'a', '../outside', '"${@:2}"'])}` : pick(DOES))).join(pick(['; ', '\n']));
        names.push(name);
        return pick(MADE)(name, does);
      });
      const calls = some(1, 3, () => pick(CALLED)([pick(names), ...(rnd(4) ? [] : [pick(['rm -rf', 'echo'])]), ...some(0, 3, () => pick(WITH))].join(' ')));
      return `U=..; ${[...made, ...calls].join(pick(['; ', '\n']))}`;
    });
    assert.deepEqual(wrong(lines, '/work/p', false, 5), []);
    assert.deepEqual(wrong(lines.slice(0, 600), 'C:\\work\\p', true, 5), []);
  });

  it('what is only named is not run', () => {
    const rnd = chance(3);
    const lines = Array.from({ length: 1000 }, () => line(rnd, 0, true));
    assert.equal(deleting(lines).size, 0);
    assert.deepEqual(lines.filter((l) => unattendedCommandRisk(l, '/work/p')), []);
  });
});
