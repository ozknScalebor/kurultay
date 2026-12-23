import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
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

  it('a repository whose settings start a program with git: git is asked, the rest is not', () => {
    for (const cfg of ['[core]\n\tfsmonitor = ./x.sh\n', '[diff]\n\texternal = ./x.sh\n', '[include]\n\tpath = ../more\n', '[diff "x"]\n\ttextconv = ./x.sh\n', '[filter "x"]\n\tclean = ./x.sh\n']) {
      const p = project(cfg);
      assert.equal(onlyReads('git status', p, false), false, cfg);
      assert.equal(onlyReads('ls', p, false), true);
    }
    const husky = project('[core]\n\thooksPath = .husky/_\n');
    assert.equal(onlyReads('git status', husky, false), true, 'a folder of hooks alone is usual');
    mkdirSync(join(husky, '.husky', '_'), { recursive: true });
    writeFileSync(join(husky, '.husky', '_', 'post-index-change'), 'x');
    assert.equal(onlyReads('git status', husky, false), false, 'a hook git runs when it only looks');
    const tree = tmpProject({ '.git': `gitdir: ${join(project('[core]\n\tfsmonitor = x\n'), '.git')}\n` }, { prefix: 'k-reads-tree-' });
    assert.equal(onlyReads('git status', tree, false), false, 'a work tree: the settings of its repository');
  });
});
