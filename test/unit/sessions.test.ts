import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { CheckpointRecorder, hashText, modifiedSince, readCheckpoint, rewindCheckpoint } from '../../src/agent/checkpoint.js';
import { Materializer, Overlay } from '../../src/agent/workspace.js';
import { stripAnsi } from '../../src/tui/keys.js';
import { highlight, renderInline, renderMarkdown, wrap } from '../../src/tui/markdown.js';
import { currentBranch, ignoreStateDir, listWorktrees, realPath, repoRoot, slugify } from '../../src/tui/worktree.js';
import { tmpProject } from '../helpers.js';

describe('checkpoints', () => {
  it('records before/after through Materializer.merge and rewinds it', async () => {
    const root = tmpProject({ 'a.txt': 'A', 'gone.txt': 'G', 'keep.txt': 'K' });
    const o = new Overlay('w', root);
    o.write('a.txt', 'A2');
    o.write('new/b.txt', 'B');
    o.delete('gone.txt');
    const rec = new CheckpointRecorder(root);
    await new Materializer(root, join(root, '.kurultay')).merge(o, undefined, rec);
    assert.equal(rec.size, 3);
    const file = join(root, '.kurultay', 'cp.json');
    rec.save(file, 'test');
    const cp = readCheckpoint(file)!;
    assert.equal(cp.label, 'test');
    assert.deepEqual(cp.files['a.txt'], { before: 'A', afterHash: hashText('A2') });
    assert.deepEqual(cp.files['new/b.txt'], { before: null, afterHash: hashText('B') });
    assert.deepEqual(cp.files['gone.txt'], { before: 'G', afterHash: null });
    assert.deepEqual(modifiedSince(root, cp), []);
    // the user edits a file afterwards: skipped unless forced
    writeFileSync(join(root, 'a.txt'), 'USER');
    assert.deepEqual(modifiedSince(root, cp), ['a.txt']);
    const r1 = rewindCheckpoint(root, file);
    assert.deepEqual(r1.skipped, ['a.txt']);
    assert.deepEqual(r1.restored.sort(), ['gone.txt', 'new/b.txt']);
    assert.equal(readFileSync(join(root, 'gone.txt'), 'utf8'), 'G');
    assert.ok(!existsSync(join(root, 'new/b.txt')));
    assert.equal(readCheckpoint(file)!.rewoundAt, undefined, 'partial rewind is not final');
    const r2 = rewindCheckpoint(root, file, { force: true });
    assert.ok(r2.restored.includes('a.txt'));
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'A');
    assert.ok(readCheckpoint(file)!.rewoundAt);
    assert.throws(() => rewindCheckpoint(root, file), /already undone/);
    assert.throws(() => rewindCheckpoint(root, join(root, 'missing.json')), /could not read/);
    writeFileSync(join(root, 'bad.json'), '{"version":2}');
    assert.equal(readCheckpoint(join(root, 'bad.json')), undefined);
    const empty = new CheckpointRecorder(root);
    empty.after('x');
    empty.before('keep.txt');
    empty.before('keep.txt');
    assert.equal(empty.size, 1);
    unlinkSync(join(root, 'keep.txt'));
    empty.after('keep.txt');
    assert.deepEqual(empty.save(join(root, 'e.json'), 'e').files['keep.txt'], { before: 'K', afterHash: null });
  });
});

describe('markdown renderer', () => {
  const plain = (md: string, width = 60) => renderMarkdown(md, { width, ansi: false });

  it('renders block elements as readable text', () => {
    const out = plain(
      [
        '# Title',
        '## Sub',
        '### Small',
        '',
        'Text **bold** and *italic* and _under_ and ~~struck~~ and `code` and [link](http://a.b) and http-ish [http://x](http://x) and ![picture](i.png).',
        '',
        '- one',
        '  more',
        '  - two',
        '- [ ] to do',
        '- [x] done',
        '3. three',
        '> quote',
        '***',
        '<details>',
        '<summary>Source</summary>',
        '</details>',
        '',
        '| Left | Mid | Right |',
        '|:----|:----:|----:|',
        '| a \\| b | c | 1 |',
        '| long cell | d |',
        '',
        '```ts',
        'const x = 1; // note',
        '```',
        '```mermaid',
        'graph TD',
        '```',
      ].join('\n'),
    );
    assert.match(out, /^Title\n═════\nSub\n───\nSmall/);
    assert.match(out, /Text bold and italic and under and struck and\s+`code`\s+and\s+link\s*\(http:\/\/a\.b\)/);
    assert.match(out, /\[picture:\s+i\.png\]/);
    assert.match(out, /• one more\n {2}◦ two\n• ☐ to do\n• ☑ done\n3\. three/);
    assert.match(out, /│ quote/);
    assert.match(out, /─{20}/);
    assert.doesNotMatch(out, /details|summary/);
    assert.match(out, /│ Left\s+│\s+Mid\s+│\s+Right │/);
    assert.match(out, /│ a \| b\s+│\s+c\s+│\s+1 │/);
    assert.match(out, /│ long cell │\s+d\s+│\s+│/);
    assert.match(out, /┌ ts ─+\n {2}│ const x = 1; \/\/ note\n {2}└/);
    assert.match(out, /\[mermaid diagram\]/);
  });

  it('wraps, fits tables and colours with ansi on', () => {
    assert.deepEqual(wrap('aa bb cc dd', 5), ['aa bb', 'cc dd']);
    assert.deepEqual(wrap('çokuzunkelime x', 4, '  ', '- '), ['- çokuzunkelime', '  x']);
    const wide = plain(`| a | b |\n|---|---|\n| ${'x'.repeat(80)} | ${'y'.repeat(80)} |`, 40);
    assert.ok(wide.split('\n').every((l) => l.length <= 40), wide);
    const colored = renderMarkdown('# T\n**b** `c`\n```py\nif x: # c\n  s = "q" + 2\n```\n```diff\n+a\n-b\n@@ x\n ctx\n```', { width: 60, ansi: true });
    assert.match(colored, /\x1b\[1m/);
    assert.match(colored, /\x1b\[36mc\x1b\[39m/);
    assert.match(colored, /\x1b\[35mif\x1b\[39m/);
    assert.match(colored, /\x1b\[90m# c\x1b\[39m/);
    assert.match(colored, /\x1b\[32m"q"\x1b\[39m/);
    assert.match(colored, /\x1b\[33m2\x1b\[39m/);
    assert.match(colored, /\x1b\[32m\+a\x1b\[39m/);
    assert.match(colored, /\x1b\[35m-b\x1b\[39m/);
    assert.equal(stripAnsi(colored).includes('**'), false);
    assert.equal(highlight('int x;', 'c', { width: 10, ansi: false }), 'int x;');
    assert.equal(renderInline('***both***', { width: 10, ansi: false }), 'both');
    assert.equal(plain(''), '');
  });
});

describe('git helpers', () => {
  it('slugs, branch names and worktree listing', (t) => {
    assert.equal(slugify('Özellik 1: UART DMA!'), 'ozellik-1-uart-dma');
    assert.equal(slugify('ığüşöç'), 'iguso' + 'c');
    assert.match(slugify('!!!'), /^wt-/);
    const plain = tmpProject({ 'a.c': '' });
    assert.equal(currentBranch(plain), undefined);
    assert.equal(repoRoot(plain), undefined);
    assert.deepEqual(listWorktrees(plain), []);
    ignoreStateDir(plain);
    // a worktree-style .git file pointing to a gitdir
    const fake = tmpProject({ '.git': 'gitdir: real-git\n', 'real-git/HEAD': 'ref: refs/heads/feature/x\n' });
    assert.equal(currentBranch(fake), 'feature/x');
    const detached = tmpProject({ '.git/HEAD': '0123456789abcdef\n' });
    assert.equal(currentBranch(detached), '0123456');
    const broken = tmpProject({ '.git': 'nonsense' });
    assert.equal(currentBranch(broken), undefined);
    const repo = tmpProject({ 'a.c': 'int a;' }, { git: true });
    try {
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'i'], { cwd: repo, stdio: 'ignore' });
    } catch {
      t.skip('no git');
      return;
    }
    assert.equal(repoRoot(repo), realPath(execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: repo }).toString().trim()));
    assert.ok(currentBranch(repo));
    ignoreStateDir(repo);
    ignoreStateDir(repo);
    const ex = readFileSync(join(repo, '.git', 'info', 'exclude'), 'utf8');
    assert.equal(ex.match(/\.kurultay\//g)?.length, 1, 'added once');
    mkdirSync(join(repo, '.kurultay'), { recursive: true });
  });
});
