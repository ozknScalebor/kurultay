import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { onlyReads } from '../../src/agents/read-command.js';
import { tmpProject } from '../helpers.js';

/** Commands that run without a question although commands are asked about: only the ones that look at the project. */

const project = (config = '[core]\n\tbare = false\n') => {
  const dir = tmpProject({ 'a.txt': 'x' }, { prefix: 'k-reads-' });
  mkdirSync(join(dir, '.git', 'hooks'), { recursive: true });
  writeFileSync(join(dir, '.git', 'config'), config);
  return dir;
};

describe('commands that only read', () => {
  const root = project();
  // (elsewhere than on Windows C:\work\app is a name in the folder the tests run in, and the settings of its repository count)
  const cwd = process.cwd();
  before(() => process.chdir(tmpdir()));
  after(() => process.chdir(cwd));

  it('looking at the project and its history', () => {
    for (const c of [
      'git status', 'git status --short', 'git diff', 'git diff --stat HEAD~2 -- src/a.ts', 'git log --oneline -20', 'git log main..HEAD', 'git show HEAD:src/a.ts',
      'git blame -L 1,20 a.txt', 'git branch', 'git branch --show-current', 'git rev-parse --show-toplevel', 'ls', 'ls -la src', 'cat a.txt | head -3', 'tail -n 20 a.txt',
      'grep -rn "function main" src', "grep -rnE 'a|b.*(c)$' src | wc -l", 'git status; git log -3', 'git status && ls', 'pwd', ...(process.platform === 'win32' ? [] : [`cat "${root}/a.txt"`]),
    ]) assert.equal(onlyReads(c, root, false), true, c);
  });

  it('what writes, starts something, reaches outside or cannot be read for certain is asked', () => {
    for (const c of [
      'git status > out', 'git diff --output=out', 'git diff --outp out', 'git log --ext-diff', 'git log -p --textconv', 'git diff --no-index a.txt b.txt', 'git -c core.fsmonitor=x status', 'git -C sub status',
      'git --git-dir=sub status', 'git branch new', 'git branch -D main', 'git commit -m x', 'git push', 'git fetch', 'git stash', 'git grep -O x', 'git', 'cd sub && git status',
      'git status; rm a.txt', 'git status && npm test', 'git status & touch b', 'git status\ntouch b', 'git status | sh', 'cat a.txt | tee b', 'find . -delete', 'sort -o b a.txt', 'env git status', 'GIT_PAGER=x git log',
      'echo $(touch b)', 'ls `touch b`', 'cat "$(touch b)"', 'cat $HOME/x', 'cat "a\\"; touch b"', 'cat \\~/x', 'ls (x)', 'ls *', 'ls {a,b}', 'ls "a', '! ls', 'ls #',
      'cat ~/.ssh/id_rsa', 'cat /etc/passwd', 'cat ../x', 'cat src/../../x', 'grep -f/etc/passwd x', 'grep -rf/etc/passwd x', 'grep --file=/etc/passwd x', 'grep --file=../x x', 'git show HEAD:../x', `cat ${root}2/a.txt`,
      'tail -f a.txt', 'tail --follow a.txt', './git status', 'npm test', 'touch b', '', ' ; ',
    ]) assert.equal(onlyReads(c, root, false), false, c);
  });

  it('Windows: its own looking commands; nothing cmd.exe or PowerShell reads in another way', () => {
    const w = 'C:\\work\\app';
    for (const c of ['dir', 'dir /b src', 'type src\\a.txt', 'findstr /s /n "main" src\\a.txt', 'type C:\\work\\app\\a.txt', 'cat src/a.txt', 'type "C:\\work\\app\\my file.txt"', 'type "src\\my file.txt"']) assert.equal(onlyReads(c, w, true), true, c);
    for (const c of ["type 'a & del b'", 'type "a\\" & del b"', 'type %USERPROFILE%\\x', 'type a.txt ^& del b', 'type $env:X', 'type C:\\Windows\\x', 'type D:x', 'type \\\\host\\share\\x', 'type ..\\x', 'type "..\\x"', 'type "C:\\Windows\\x"', 'dir & del b', 'type "%X%"', 'del b'])
      assert.equal(onlyReads(c, w, true), false, c);
    assert.equal(onlyReads('dir', root, false), false, 'not a command there');
  });

  it('Windows: a project on another computer', () => {
    const w = '\\\\srv\\share\\app';
    for (const c of ['type src\\a.txt', `type ${w}\\a.txt`, `dir "${w}\\src"`, `Get-Content "${w}\\src\\a.ts"`, `Get-ChildItem ${w} -Recurse`, 'cat //srv/share/app/a.txt']) assert.equal(onlyReads(c, w, true), true, c);
    for (const c of ['type \\\\srv\\share\\other\\x', `type ${w}2\\x`, `type ${w}\\..\\x`, 'type \\\\other\\share\\app\\x', 'type C:\\x', 'type \\x', 'Get-Content "\\\\?\\C:\\x"', 'type \\\\.\\pipe\\x']) assert.equal(onlyReads(c, w, true), false, c);
  });

  it('PowerShell: its cmdlets that only look, alone and in a pipe of such ones', () => {
    const w = 'C:\\work\\app';
    for (const c of [
      'Get-ChildItem', 'get-childitem -Recurse -File -Filter *.ts', 'Get-ChildItem -Path src -Include *.ts, *.tsx -Recurse', 'Get-ChildItem C:\\work\\app\\src -Force -Depth 2', "Get-ChildItem 'my folder'", 'Get-ChildItem src -Directory', 'dir src -Recurse', 'ls -Name', 'ls *.ts',
      'Get-Content src\\a.ts', 'Get-Content -Path "src\\my file.ts" -TotalCount 20', 'Get-Content a.txt -Tail 5 -Encoding UTF8', 'Get-Content -Raw a.txt', 'Get-Content a.txt,b.txt', 'cat a.txt -Head 3', 'type a.txt -Raw',
      'Get-Content src\\a.ts | Measure-Object -Line', 'cat a.txt | Measure-Object -Line -Word', 'Get-Content a.txt | Select-Object -First 20', 'type a.txt | Select-Object -Skip 5 -First 10',
      'Test-Path src\\a.ts', 'Test-Path -Path src -PathType Container', 'Test-Path a.txt; Test-Path b.txt', 'Test-Path a.txt -ErrorAction SilentlyContinue', 'Get-Item package.json', 'Get-Item a.txt | Format-List', 'Get-Item a.txt | Format-List *',
      'Select-String -Path src\\*.ts -Pattern "main"', "Select-String -Pattern '\\bmain\\(' -Path src\\a.ts -Context 2,3", 'Select-String "function main" src\\a.ts', 'Select-String main a.txt -SimpleMatch', 'Select-String branch a.txt; ls', 'Get-ChildItem -Recurse -Filter *.ts | Select-String -Pattern "a|b" -List', 'cat a.txt | Select-String "C:\\x"',
      'Get-ChildItem | Sort-Object Length -Descending | Select-Object Name, Length -First 5', 'dir | Sort-Object LastWriteTime -Bottom 5 | Select-Object Name,Length | Format-Table -AutoSize', 'Get-ChildItem -Recurse -File | Measure-Object -Property Length -Sum', 'Get-ChildItem | Format-Table -Property Name, Length -Wrap', 'Get-ChildItem | Select-Object -ExpandProperty FullName',
      'Get-ChildItem | Where-Object { $_.Length -gt 10kb }', 'Get-ChildItem -Recurse | Where-Object { $_.Name -like "*.ts" -and -not $_.PSIsContainer } | Select-Object Name', "ls | Where-Object { $_.Extension -in '.ts', '.js' -or !$_.PSIsContainer }", 'cat a.txt | Where-Object { $_ -match "main" }', 'Get-ChildItem | Where-Object Length -gt 100', 'Get-ChildItem | Where-Object Name -Like "*.ts"', 'dir | Where-Object PSIsContainer',
      'Get-Location', 'pwd', 'Resolve-Path src', 'Resolve-Path .\\src -Relative', 'Split-Path -Parent src\\a.ts', 'Split-Path src\\a.ts -Leaf', 'Join-Path src a.ts', 'Join-Path -Path src -ChildPath a.ts',
      'ls -R src', 'ls -lA', 'cat -A a.txt', 'git blame -L 1,20 a.txt',
      // several in one line, by the full path of the project
      'Get-ChildItem -Path C:\\work\\app\\src -Recurse -File; Get-Content C:\\work\\app\\src\\a.ts | Select-Object -First 40', 'Get-Content -Path "C:\\work\\app\\src\\a.ts" -TotalCount 80; Get-Content src\\b.ts | Select-Object -First 80; Select-String -Path "C:\\work\\app\\src\\*.ts" -Pattern "main"', "Get-ChildItem 'my folder'; Select-String -Pattern 'a = b; c' -Path 'my folder\\a.txt'",
      'git log --oneline | Select-Object -First 5', 'git status; Get-ChildItem', 'git diff --stat && Get-ChildItem src', 'git branch && git status', 'git status; git branch', 'git branch -a | Select-Object -First 5', 'git show HEAD:src/a.ts | Select-String main', 'git log --grep="a fix"',
    ]) {
      assert.equal(onlyReads(c, w, true), true, c);
      if (!/^(git|ls|cat|pwd)\b[^|]*$/.test(c)) assert.equal(onlyReads(c, root, false), false, `not a command there: ${c}`);
    }
  });

  it('PowerShell: what writes, runs something, reaches outside or is read in another way by another shell is asked', () => {
    const w = 'C:\\work\\app';
    for (const c of [
      // the short names that are programs in cmd.exe and a bash
      'sls deploy', 'sls remove', 'sls main a.txt', 'gci write .', 'gci', 'gc a.txt', 'gi a.txt', 'gl', 'rvpa src', 'dir | sort Name', 'cat a.txt | sort *', 'cat a.txt | sort', 'cat a.txt | select -First 5', 'cat a.txt | measure -Line', 'dir | ft', 'dir | fl *', 'dir | fw', 'dir | where Name -eq "\\\\evil\\share:x"', 'dir | where { $_.Length -gt 1 }',
      // … and what cmd.exe parts in the others
      'type a.txt=\\Users\\me\\x', "type 'a \\Users\\me\\x '", 'dir a=\\\\evil\\share', "dir 'a \\\\evil\\share '", "cat 'a;\\Users\\me\\x'", "ls -Filter 'a \\Users\\me'", "type 'my file.txt'", 'git log --grep x; head --output=y', 'git log --grep x; wc --ext-diff', 'git branch ; ls -D main', 'git status; git branch; pwd -D main',
      // writes, starts, changes
      'Set-Content a.txt x', 'Get-Content a.txt | Set-Content b.txt', 'Get-Content a.txt | Out-File b.txt', 'Get-Content a.txt | Tee-Object b.txt', 'Get-Content a.txt | tee b.txt', 'Get-ChildItem | Export-Csv b.csv', 'Get-ChildItem | Remove-Item', 'Get-ChildItem | ri', 'Remove-Item a.txt', 'New-Item b.txt', 'Copy-Item a.txt b.txt', 'Clear-Content a.txt', 'Get-ChildItem | Out-Null',
      'Invoke-Expression "del b"', 'iex x', 'Invoke-WebRequest x', 'Invoke-Item a.txt', 'Start-Process a.exe', 'Get-Content a.txt | iex', 'Get-ChildItem; npm test', 'npm test | Select-Object -Last 5', 'Get-ChildItem && del b', 'Get-ChildItem | cmd', 'Set-Location ..; Get-ChildItem', 'cd src; Get-ChildItem', 'Get-Process', 'Get-ItemProperty HKLM:\\x', 'Import-Module x', '.\\Get-ChildItem', 'x\\Get-ChildItem', 'Get-ChildItemx',
      // redirection, call and dot, assignment, variables, subexpressions, .NET, escapes
      'Get-ChildItem > b.txt', 'Get-ChildItem >> b.txt', 'Get-ChildItem 2>$null', 'Get-ChildItem *> b.txt', '& Get-ChildItem', '. .\\a.ps1', 'Get-ChildItem & del b', 'Get-ChildItem & Get-ChildItem', 'Get-ChildItem &', 'Get-ChildItem; & del', '$x = Get-ChildItem', '$env:X = 1', '$env:PATH', 'Get-Content $HOME\\x', 'Get-Content $(del b)', 'Get-Content (del b)', '(Get-ChildItem).Delete()', 'Get-Content "$(del b)"', 'Get-Content "$HOME\\x"', 'Get-Content @(del b)', 'Get-ChildItem @HOME', 'Get-ChildItem @x', 'ls @?', 'cat a.txt,@x', '[IO.File]::Delete("a.txt")', 'Get-Content ([IO.File]::ReadAllText("x"))',
      'Get-Content `$x', 'Get-Content a.txt `\ndel b', 'Get-Content a.txt`;del b', 'Get-Content "a`"; del b"', 'Get-Content a.txt\ndel b', 'Get-Content a.txt # x', 'Get-Content --% a.txt',
      // options that keep something, never end, run something, or are none
      'Get-ChildItem -OutVariable x', 'Get-ChildItem -ov x', 'ls -OutVariable x', 'ls -ov x', 'cat a.txt -OutVariable x', 'cat a.txt -outv x', 'Get-ChildItem -PipelineVariable x', 'ls -pv x', 'ls -pi x', 'Get-ChildItem | Select-Object Name -OutVariable x', 'Get-Content a.txt -Wait', 'cat a.txt -Wait', 'cat a.txt -wait', 'type a.txt -w', 'cat a.txt -wai', 'ls -outva x', 'ls -EV x', 'Get-Content a.txt -Stream x', 'Get-ChildItem -Path:C:\\x', 'Get-ChildItem -Path:Env:', 'ls -Path:Env:', 'Get-ChildItem -Rec', 'Get-ChildItem -FollowSymlink', 'Get-ChildItem \u2013Name', 'Get-ChildItem "-Name"', 'Get-ChildItem -Path', 'Get-ChildItem -Path -Recurse', 'Get-ChildItem -Depth x', 'Get-ChildItem -ErrorAction Inquire', 'Get-ChildItem -', '"Get-ChildItem"',
      'Get-ChildItem | ForEach-Object { del $_ }', 'Get-ChildItem | % { del $_ }', 'Get-ChildItem | foreach { $_.Delete() }', 'Get-ChildItem | Where-Object { $_.Delete() }', 'Get-ChildItem | Where-Object { del b }', 'Get-ChildItem | Where-Object { $_.Name -eq (del b) }', 'Get-ChildItem | Where-Object { $_.Name -eq $x }', 'Get-ChildItem | Where-Object { $_.Name -eq "$(del b)" }', 'Get-ChildItem | Where-Object { $_.Name = 1 }', 'Get-ChildItem | Where-Object { $_.Name; del b }', 'Get-ChildItem | Where-Object { $_.Name | del b }', 'Get-ChildItem | Where-Object { [IO.File]::Delete("a") }', 'Get-ChildItem | Where-Object {}', 'Get-ChildItem | Where-Object { $_.Name -match "a" } { del b }', 'Get-ChildItem | Where-Object { $_.Name -replace "a" }', 'Get-ChildItem | Where-Object { $env:X -eq 1 }', 'Get-ChildItem | Where-Object { $_.Name -eq "a\u201d; del b; \u201c" }', 'Get-ChildItem | Where-Object { $_.Name -eq "a\\" -or $_.Name -eq "; del b; " }', 'Get-ChildItem | Where-Object Name -like $x', 'Get-ChildItem | Where-Object Name -replace x', 'Get-ChildItem | Where-Object Name -like -Not', 'Get-ChildItem | Where-Object Name -eq { x }', 'Where-Object',
      'Get-ChildItem | Select-Object @{n="x";e={ del b }}', 'Get-ChildItem | Sort-Object { del b }', 'Get-ChildItem | Sort-Object -o b.txt', 'Get-ChildItem | sort -bottom 5', 'Get-ChildItem | Sort-Object -Bottom x', 'Get-ChildItem | Sort-Object C:\\x', 'Get-ChildItem | Sort-Object a.txt', 'Get-ChildItem | Select-Object Name x.y', 'Get-ChildItem | Format-Table { del b }', 'Get-ChildItem | Format-Custom', 'Get-ChildItem | Measure-Object { del b }',
      // outside the project
      'Get-Content C:\\Windows\\win.ini', 'Get-Content ..\\x', 'Get-Content src\\..\\..\\x', 'Get-Content -Path ..\\x', 'Get-Content a.txt,C:\\Windows\\win.ini', 'Get-Content a.txt, ..\\x', 'Get-Content a.txt , ..\\x', 'Get-Content "a.txt","..\\x"', 'cat a.txt,C:\\Windows\\win.ini', 'cat a.txt, C:\\Windows\\win.ini', 'type a.txt=C:\\Windows\\win.ini', 'Get-Content D:x', 'Get-Content ~\\x', 'Get-Content a.txt,~\\x', 'Get-Content \\\\host\\share\\x', 'Get-Content \\x', 'Get-Content /x', 'Get-ChildItem /', 'Get-ChildItem C:', 'Get-ChildItem C:\\', 'Get-ChildItem C:\\work\\app2', 'Get-ChildItem ..', 'Get-ChildItem ".. "', 'dir ".. "', 'Get-Content ".. \\x"', 'type "src\\.. \\.. \\x"', 'type src\\...\\x', 'cat C:/work/app/a\\b/../../x', 'type C:\\work\\app\\src\\..\\a.txt', 'cat C:/work/app\\2/x', 'cat C:/work/app/\\.\\./x', 'Get-ChildItem -Filter ..\\*', 'Get-ChildItem -Include ..\\* -Recurse', 'Get-ChildItem -Exclude x C:\\Windows', 'ls -Recurse C:\\Windows',
      'Get-ChildItem Env:', 'dir Env:', 'ls env:\\', 'cat Env:PATH', 'Get-Content Env:\\PATH', 'Get-ChildItem HKLM:\\SOFTWARE', 'Get-ChildItem Function:', 'Get-Content Microsoft.PowerShell.Core\\FileSystem::C:\\x', 'Get-Content a.txt:hidden', 'Test-Path C:\\Windows', 'Test-Path Env:X', 'Select-String -Path C:\\Windows\\win.ini -Pattern x', 'Select-String x C:\\Windows\\win.ini', 'Select-String C:\\Windows\\win.ini -Pattern x', 'Get-Content a.txt | Select-String x -Path ..\\x', 'Resolve-Path ..', 'Join-Path src ..\\..\\x -Resolve', 'Split-Path C:\\x\\y',
      // a file in the project names what is opened
      'Get-Content list.txt | Get-Item', 'Get-Content list.txt | Get-Item | Get-Content', 'cat list.txt | ls', 'cat list.txt | dir', 'Get-Content list.txt | Get-ChildItem -Recurse', 'Get-Content list.txt | Test-Path', 'Get-Content list.txt | Resolve-Path',
      // one shell takes for words what another one runs
      "Get-Content 'a & del b'", "Select-String -Pattern 'a|del b' -Path a.txt", "Get-Content 'a > b'", "Get-Content '%X%'", 'Get-Content "%X%"', 'type "a\u201d; del b; \u201c"', "Get-Content 'a\u2019; del b; \u2018'", 'type "a"C:\\Windows\\win.ini', "Get-Content 'a''..\\x'", "Get-Content \\'a; del b \\'", "Get-Content 'a\\'", 'cat .\\./x', 'cat .*/x', 'cat .?/x', 'cat C\\:/x', 'git diff a , --output=x', 'git diff a,--output=x', 'git diff *', "git log --grep='a'", 'git status & Get-ChildItem',
      'Get-ChildItem | | Select-Object', '| Get-ChildItem', ';',
    ]) {
      assert.equal(onlyReads(c, w, true), false, c);
    }
  });

  it('Windows: a program in the project that has the name of the command is not started unasked', () => {
    const p = project();
    assert.deepEqual(['dir', 'git status', 'Get-ChildItem'].map((c) => onlyReads(c, p, true)), [true, true, true]);
    for (const f of ['git.cmd', 'Get-ChildItem.bat', 'Sort-Object.exe']) writeFileSync(join(p, f), 'x');
    assert.deepEqual(['dir', 'git status', 'Get-ChildItem', 'dir | Sort-Object Name'].map((c) => onlyReads(c, p, true)), [true, false, false, false]);
  });

  it('a repository whose settings start a program with git: git is asked, the rest is not', () => {
    // (as git, an editor and the tools around it leave it)
    const usual = `[core]\n\trepositoryformatversion = 0\n\tfilemode = false\n\tbare = false\n\tlogallrefupdates = true\n\tsymlinks = false\n\tignorecase = true\n\tautocrlf = true ; mine\n[remote "origin"]\n\turl = https://gitlab.com/team/app.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[branch "feature/x"]\r\n\tremote = origin\r\n\tmerge = refs/heads/x\n\tvscode-merge-base = origin/main\n# mine\n[user]\n\tname = Ö\n[lfs]\n\trepositoryformatversion = 0\n[lfs "https://gitlab.com/team/app.git/info/lfs"]\n\taccess = basic\n[submodule "libs/a"]\n\tactive = true\n[credential] helper = store\n[difftool "vs"]\n\tcmd = vs.exe\n[mergetool "vs"]\n\tcmd = vs.exe\n[remote "mine"]\n\tputtykeyfile = C:\\\\keys\\\\me.ppk\n[pull]\n\trebase = true\n`;
    assert.equal(onlyReads('git status', project(usual), false), true, 'the usual settings start nothing');
    for (const cfg of ['[diff "x"]\n\tcommand = ./x.sh\n', '[diff "x"] command = ./x.sh\n', '[user] [diff "x"] command = ./x.sh\n', '[branch "x"] [core] fsmonitor = ./x.sh\n', '[branch.x] [core] fsmonitor = ./x.sh\n', '[user] [core]\n\tfsmonitor = ./x.sh\n', '[merge "x"]\n\tdriver = ./x.sh\n', '[hook "x"]\n\tcommand = ./x.sh\n', '[core]\n\talternateRefsCommand = ./x.sh\n', '[remote "x"]\n\tpromisor = true\n', '[lfs "extension.x"]\n\tclean = ./x.sh\n', '[core]\n\thooksPath = .hooks # mine\n', '[core]\n\thooksPath = :(optional).hooks\n', '[core]\n\teditor = vi \\\n[user]\n\tfsmonitor = ./x.sh\n', '[Core]\n\tFSMonitor = ./x.sh\n', '[core]\n\tfsmonitor = ./x.sh\n', '[diff]\n\texternal = ./x.sh\n', '[include]\n\tpath = ../more\n', '[diff "x"]\n\ttextconv = ./x.sh\n', '[filter "x"]\n\tclean = ./x.sh\n']) {
      const p = project(cfg);
      assert.equal(onlyReads('git status', p, false), false, cfg);
      assert.equal(onlyReads('ls', p, false), true);
    }
    const husky = project('[core]\n\thooksPath = .husky/_\n');
    assert.equal(onlyReads('git status', husky, false), true, 'a folder of hooks alone is usual');
    mkdirSync(join(husky, '.husky', '_'), { recursive: true });
    writeFileSync(join(husky, '.husky', '_', 'post-index-change'), 'x');
    assert.equal(onlyReads('git status', husky, false), false, 'a hook git runs when it only looks');
    // a submodule's, which `git status` reads when it looks into it; a project that is made a repository by files in it
    const own = '[core]\n\tworktree = ../../../../libs/a\n';
    const git = '.git/modules/libs/a';
    const link = 'gitdir: ../../.git/modules/libs/a\n';
    for (const [reads, files] of [
      [true, {}], [false, { [`${git}/config`]: `${own}\tfsmonitor = ./x.sh\n` }],
      // (the files that say where its settings are)
      [false, { 'libs/a/.git': 'gitdir: ../../evil\n' }], [false, { [`${git}/commondir`]: '../../../../evil\n' }],
    ] as const) assert.equal(onlyReads('git status', tmpProject({ '.git/config': '', [`${git}/HEAD`]: 'ref: refs/heads/main\n', [`${git}/config`]: own, 'libs/a/.git': link, 'evil/config': '[core]\n\tfsmonitor = ./x.sh\n', ...files }, { prefix: 'k-reads-sub-' }), false), reads, JSON.stringify(files));
    assert.equal(onlyReads('git log', tmpProject({ HEAD: 'ref: refs/heads/main\n', config: '[core]\n\tbare = true\n' }, { prefix: 'k-reads-bare-' }), false), false);
    const tree = tmpProject({ '.git': `gitdir: ${join(project('[core]\n\tfsmonitor = x\n'), '.git')}\n` }, { prefix: 'k-reads-tree-' });
    assert.equal(onlyReads('git status', tree, false), false, 'a work tree: the settings of its repository');
    // (a folder of a repository that is opened through a link: git goes up from where it really is)
    const [far, here] = [project('[core]\n\tfsmonitor = x\n'), tmpProject({ 'a.txt': '' }, { prefix: 'k-reads-link-' })];
    mkdirSync(join(far, 'sub'));
    symlinkSync(join(far, 'sub'), join(here, 'sub'), 'junction');
    assert.equal(onlyReads('git status', join(here, 'sub'), false), false);
    assert.equal(onlyReads('ls', join(here, 'sub'), false), true);
  });
});
