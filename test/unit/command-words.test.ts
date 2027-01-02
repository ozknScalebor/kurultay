import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { copiedInto, editsInPlace, filesNamed, filesWritten, givenTo, onlyLooks, placesOf, plainWords, runByFind, runByXargs } from '../../src/agents/command-words.js';

/** The words of a command that are places: the guard of a run nobody watches judges them (command-guard.test.ts has it as a whole) */

/** ('' stands for an empty word, · for a blank in one) */
const words = (line: string): string[] => line.split(' ').map((w) => (w === "''" ? '' : w.replaceAll('·', ' ')));
const each = (of: (words: string[]) => string[], cases: Array<[line: string, ...words: string[]]>): void => {
  for (const [line, ...now] of cases) assert.deepEqual(of(words(line)), now, line);
};

describe('which words of a command are places', () => {
  it('no option, no value of one, and not the pattern or the program a search or a sed begins with', () => {
    each(placesOf, [
      ['ls -la a b', 'a', 'b'], ['cat a', 'a'], ['cat -- -a b', '-a', 'b'], ['cat'],
      ['grep x a b', 'a', 'b'], ['grep -rn x a', 'a'], ['/usr/bin/egrep x a', 'a'], ['git grep x a', 'a'], ['git log a', 'log', 'a'], ['grep x'], ['grep -- -x a', 'a'],
      ['grep -e x a b', 'a', 'b'], ['grep -rex a', 'a'], ['grep -f words a', 'a'], ['grep -A 3 x a', 'a'], ['grep -A3 x a', 'a'], ['grep -m 1 -C 2 x a', 'a'],
      ['grep --regexp=x a', 'a'], ['grep --regexp x a', 'a'], ['grep --file=words a', 'a'], ['grep --include *.ts x a', 'a'], ['grep --include=*.ts x a', 'a'], ['grep --color x a', 'a'],
      ['rg x a', 'a'], ['rg -tcmake x a', 'a'], ['rg -t cmake x a', 'a'], ['rg -g *.ts x a', 'a'], ['rg --glob *.ts x a', 'a'], ['rg --files a', 'a'], ['rg -e x a', 'a'],
      ['sed s/a/b/ f', 'f'], ['sed -n p f', 'f'], ['sed -e p f g', 'f', 'g'], ['sed -n -e p f', 'f'], ['sed -f x.sed f', 'f'], ['sed --expression=p f', 'f'], ['sed -l 5 p f', 'f'],
      ['sed -i s/a/b/ f', 'f'], ['sed -i.bak s/a/b/ f', 'f'], ["sed -i '' s/a/b/ f", 'f'], ['sed -i .bak s/a/b/ f', 'f'], ['sed -i -e s/a/b/ f', 'f'], ['sed -i'],
      ['awk {print} f', 'f'], ['awk -F : {print} f', 'f'], ['awk -F: {print} f', 'f'], ['awk -v a=1 {print} f', 'f'], ['gawk -f x.awk f', 'f'], ['mawk --file=x.awk f', 'f'], ['awk --assign a=1 {print} f', 'f'],
      ['perl -pi -e s/a/b/ f', 'f'], ['perl -i.bak -pe s/a/b/ f', 'f'], ['ruby -ne x f', 'f'], ['perl x.pl f', 'f'],
      ['Get-ChildItem -Filter *.ts a', 'a'], ['gci a -Recurse -Include *.ts', 'a'], ['dir -Depth 2 a', 'a'], ['cat -Filter a', 'a'],
      ['find a b -name x', 'a', 'b'], ['find', '.'], ['find -name x', '.'], ['find ! -name x', '.'], ['find a ( -name x )', 'a'], ['find -L a', 'a'], ['find -O3 -L a', 'a'], ['find -D tree a', 'a'], ['find -E -x a', 'a'], ['find -- a', 'a'],
    ]);
  });

  it('whose files a command names for the next one: not what stands in a file, nor bare names', () => {
    each(filesNamed, [
      ['find a b -name x', 'a', 'b'], ['grep -l x a', 'a'], ['grep -rl x a', 'a'], ['zgrep -L x a', 'a'], ['grep --files-with-matches x a', 'a'], ['grep --files-without-match x a', 'a'], ['grep -n x a'], ['grep x -a'],
      ['rg -l x a', 'a'], ['rg -il x a', 'a'], ['rg --files a', 'a'], ['rg --files-with-matches x a', 'a'], ['rg x a'],
      ['ls a/*', 'a/*'], ['ls a b/?.ts', 'b/?.ts'], ['ls -d a', 'a'], ['ls -1d a b', 'a', 'b'], ['ls a'], ['echo -n a b', 'a', 'b'], ['printf %s a', '%s', 'a'], ['cat a'], ['wc -l a'], [''],
    ]);
  });

  it('what an xargs and a find run, with the file that is given to it', () => {
    each(runByXargs, [['xargs rm -f', 'rm', '-f'], ['xargs -0 -r rm', 'rm'], ['xargs -n 1 -P 4 rm -f', 'rm', '-f'], ['xargs -n1 rm', 'rm'], ['xargs -I {} mv {} a', 'mv', '{}', 'a'], ['xargs -I{} mv {} a', 'mv', '{}', 'a'], ['xargs'], ['xargs -0']]);
    for (const [line, ...runs] of [
      ['find . -exec rm {} ;', 'rm {}'], ['find . -type f -execdir rm {} + -print', 'rm {}'], ['find . -ok rm {} ; -exec ls {} ;', 'rm {}', 'ls {}'], ['find . -exec expr 1 + {} ;', 'expr 1 + {}'], ['find . -name x'], ['find . -exec rm', 'rm'],
    ]) assert.deepEqual(runByFind(words(line!)).map((r) => r.join(' ')), runs, line);
    for (const [by, run, now] of [
      ['xargs', 'rm -f', 'rm -f /f'], ['xargs -I{}', 'mv {} {}.bak', 'mv /f /f.bak'], ['xargs -I {}', 'mv {} a', 'mv /f a'], ['xargs -I%', 'mv % {}', 'mv /f {}'],
      ['xargs', 'sh -c rm·$1 x', 'sh -c rm·/f x /f'], ['xargs', '/bin/bash -c rm·${@} x', '/bin/bash -c rm·/f x /f'], ['xargs', 'bash -c rm·$0', 'bash -c rm·/f /f'], ['xargs', 'node -e $1', 'node -e $1 /f'],
    ]) assert.deepEqual(givenTo(words(run!), '/f', words(by!)), words(now!), `${by} ${run}`);
    assert.deepEqual(givenTo(['mv', '{}'], "$&$'", ['xargs', '-I{}']), ['mv', "$&$'"], 'a name as it is');
  });

  it('the folder a copy is told to write into, and the folders it makes', () => {
    each(copiedInto, [
      ['cp a b'], ['cp -r a b'], ['cp -t out a', 'out'], ['cp -rt out a', 'out'], ['cp -tout a', 'out'], ['cp --target-directory=out a', 'out'], ['cp --target-directory out a', 'out'], ['mv -t out a', 'out'], ['ln -st out a', 'out'], ['install -m 755 -t out a', 'out'], ['cp -t', ''],
      ['install -d a b', 'a', 'b'], ['install --directory a', 'a'], ['cp -d a b'], ['rsync -t a b'],
      ['Copy-Item a -Destination out', 'out'], ['copy-item -Dest out a', 'out'], ['Copy-Item a -Destination:out', 'out'], ['cp a -Destination out', 'out'], ['cp -Path a b'], ['cp -LiteralPath a b'], ['Move-Item a -Destination out'],
    ]);
  });

  it('PowerShell: the files it writes, not the text it puts into them', () => {
    each(plainWords, [['Remove-Item a b', 'a', 'b'], ['ri -Recurse -Force a', 'a'], ['ri a -ErrorAction Ignore', 'a'], ['ni -ItemType File -Value x a', 'a'], ['ri -Exclude *.ts, *.js a', 'a'], ['ri -Exclude *.ts , *.js a', 'a'], ['ri a, b', 'a,', 'b'], ['ri -ea 0 a', 'a']]);
    each(filesWritten, [
      ['Set-Content a x', 'a'], ['Set-Content a, b x', 'a,', 'b'], ['Set-Content a , b x', 'a', ',', 'b'], ['Add-Content -Path a x', 'a'], ['Set-Content -Value x a', 'a'], ['Set-Content x -LiteralPath a', 'a'], ['set-content -Encoding utf8 a x', 'a'],
      ['Out-File a', 'a'], ['New-Item a b', 'a', 'b'],
    ]);
  });

  it('a command that only looks, and one that changes what it looks at', () => {
    const looks = [
      'ls a', 'cat a', '/bin/cat a', 'Get-Content a', 'gc a', 'Select-Object x', '[ -f a ]', 'grep x a', 'rg x a', 'sed -n p a', 'sed p a', 'gsed -e p a', 'awk {print} a', 'find a', 'find a -exec cat {} ;', 'find a -exec grep x {} + -print', 'xargs cat', 'xargs -n 1 wc -l', 'for f in a',
      'unzip -l a.zip', 'unzip -p a.zip x', 'tar -tf a.tar', 'tar tf a.tar', 'tar --list -f a', 'jar tf a.jar', '$_.Name',
    ];
    const does = [
      'rm a', 'make', '', 'lsof', 'catx', 'sed -i p a', 'sed -ni p a', 'sed --in-place p a', 'awk {print>"b"} a', 'awk {system("x")} a', 'awk -i inplace {} a', 'awk {print|"sh"} a', 'find a -delete', 'find a -exec rm {} ;', 'find a -exec cat {} ; -exec rm {} ;', 'find a -ok rm {} ;', 'find a -fprint b', 'find a -fls b',
      'xargs rm', 'unzip a.zip', 'unzip -o a.zip', 'tar -xf a.tar', 'tar xf a.tar', 'jar xf a.jar', 'perl -ne x a',
    ];
    for (const line of looks) assert.equal(onlyLooks(words(line)), true, line);
    for (const line of does) assert.equal(onlyLooks(words(line)), false, line);
    for (const line of ['sed -i p a', 'sed -i.bak p a', 'sed -nEi p a', 'sed --in-place=.b p a', 'perl -pi -e x a', 'perl -i -pe x a', 'ruby -i.bak -pe x a', 'sed p a -i.txt']) assert.equal(editsInPlace(words(line)), true, line);
    for (const line of ['sed p a', 'sed -n p a', 'perl -Mi x', 'perl -pe x a', 'grep -i x a', 'cat -i']) assert.equal(editsInPlace(words(line)), false, line);
  });
});
