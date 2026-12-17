import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { MrDiscussion } from '../../src/integrations/gitlab-mr.js';
import { codeAt, MR_REVIEW_NOTE, mrCommentText, mrRequests, mrVerdicts, mrWhere } from '../../src/integrations/jira-worker.js';
import { tmpProject } from '../helpers.js';

/** The comments of a merge request Kurultay opened: which wait, how one goes to the agent, how its answer is read. */

const who = { username: 'oz', name: 'Ozkan' };
const note = (id: number, body: string, author = who) => ({ id, body, author, at: '' });
const d = (id: string, notes: MrDiscussion['notes'], o: Partial<MrDiscussion> = {}): MrDiscussion => ({ id, notes, resolvable: true, resolved: false, ...o });

describe('merge request comments: which wait', () => {
  it('a person\'s newest note after what was taken; not Kurultay\'s own; not a thread resolved before Kurultay had a part in it; a plain comment without the mention too', () => {
    const ds = [
      d('new', [note(1, 'fix it')]),
      d('taken', [note(2, 'fix it')]),
      d('mine', [note(3, 'fix it'), note(4, 'Done in abc')]),
      d('replied', [note(5, 'fix it'), note(6, 'Done in abc'), note(7, 'one more')]),
      d('resolved-before', [note(8, 'fine')], { resolved: true }),
      d('resolved-after-me', [note(9, 'fix'), note(10, 'Done'), note(11, 'and this')], { resolved: true }),
      d('plain', [note(12, 'looks good, rename it')], { resolvable: false, resolved: false }),
      d('empty', []),
    ];
    assert.deepEqual(mrRequests(ds, { seen: { taken: 2, mine: 3, replied: 5 }, mine: [4, 6, 10] }).map((x) => x.id), ['new', 'replied', 'resolved-after-me', 'plain']);
  });
});

describe('merge request comments: the request to the agent', () => {
  it('numbered, where it is (a line, a removed line, the whole), the code it is on, the whole thread with Kurultay\'s part named, the mention taken out', () => {
    const t = mrCommentText(d('a', [note(1, '@kurultay rename it'), note(2, 'Done in 1a2b'), note(3, 'and the test')], { path: 'src/x.c', line: 4, sha: '0123456789abcdef' }), new Set([2]), '@kurultay', 3, '» 4 | int x;');
    assert.equal(t, [
      '## Comment 3 on src/x.c line 4 (line numbers as of commit 01234567)',
      'The code it is about:\n```\n» 4 | int x;\n```',
      'Ozkan: rename it\n\nKurultay: Done in 1a2b\n\nOzkan: and the test',
    ].join('\n\n'));
    assert.match(mrCommentText(d('b', [note(1, 'x')], { path: 'a.c', oldLine: 7 }), new Set(), '@kurultay'), /^## Comment 1 on a\.c \(a removed line, 7 before\)\n\nOzkan: x$/);
    assert.match(mrCommentText(d('c', [note(1, 'x', { username: 'rev', name: '' })]), new Set(), '@kurultay'), /^## Comment 1 on the merge request\n\nrev: x$/);
  });

  it('the code: three lines around the comment\'s line as they were at its commit, its line marked – else the file as it is; nothing for a line past the end, a removed line or a file not there', () => {
    const dir = tmpProject({});
    const git = (...a: string[]) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();
    git('init', '-q');
    writeFileSync(join(dir, 'f.c'), Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
    git('add', '.');
    git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'one');
    const sha = git('rev-parse', 'HEAD');
    // the file changed since the comment: the comment's commit is what it is about
    writeFileSync(join(dir, 'f.c'), 'changed\n');
    assert.equal(codeAt(dir, { path: 'f.c', line: 10, sha }), ['   7 | line 7', '   8 | line 8', '   9 | line 9', '» 10 | line 10', '  11 | line 11', '  12 | line 12', '  13 | '].join('\n'));
    assert.equal(codeAt(dir, { path: 'f.c', line: 1, sha }), ['» 1 | line 1', '  2 | line 2', '  3 | line 3', '  4 | line 4'].join('\n'));
    // a commit that is not here: the file as it is
    assert.equal(codeAt(dir, { path: 'f.c', line: 1, sha: 'feedbeef' }), ['» 1 | changed', '  2 | '].join('\n'));
    assert.equal(codeAt(dir, { path: 'f.c', line: 1 }), ['» 1 | changed', '  2 | '].join('\n'));
    assert.equal(codeAt(dir, { path: 'f.c', line: 40, sha }), undefined);
    assert.equal(codeAt(dir, { path: 'f.c', oldLine: 3, sha }), undefined, 'a removed line: not in the file');
    assert.equal(codeAt(dir, { path: 'gone.c', line: 1 }), undefined);
    assert.equal(codeAt(dir, { line: 1 }), undefined);
  });
});

describe('merge request comments: the note and where', () => {
  it('the note asks to weigh every comment before anything changes, explain the ones that are not better, wait for the person, and say what was done of each', () => {
    assert.match(MR_REVIEW_NOTE, /^# Review comments on the merge request\n/);
    for (const part of [/Do not change any file yet/, /one by one/, /better solution than the code has now/, /if it is not better, or wrong here, explain why/, /wait for my decision\. Do only what I ask\./, /"Comment n: done"/, /"Comment n: not done – <my reason>" with the reason I gave/, /just "Comment n: not done" when I gave none/]) assert.match(MR_REVIEW_NOTE, part);
  });
  it('where: a file and line, a removed line, the merge request', () => {
    assert.deepEqual([mrWhere({ path: 'a.c', line: 3 }), mrWhere({ path: 'a.c', oldLine: 5 }), mrWhere({ path: 'a.c' }), mrWhere({})], ['a.c:3', 'a.c (removed line 5)', 'a.c', 'general']);
  });
});

describe('merge request comments: the agent\'s answer', () => {
  it('"Comment n: done" / "not done – why" in the ways models write it; the last word on a comment counts; nothing else is taken', () => {
    const v = mrVerdicts([
      'I made the change.',
      'Comment 1: done',
      '- **Comment 2:** not done – the test framework is missing',
      '> comment #3 — Not Done: it would break the API',
      'Comment 4 - done.',
      'Comment 5: not done',
      '* Comment 6: done',
      'Comment 6: not done: changed my mind',
      'The comment 7 is done', // not the line's form
      'Comment 8: maybe',
    ].join('\n'));
    assert.deepEqual([...v.entries()].sort((a, b) => a[0] - b[0]), [
      [1, { done: true }],
      [2, { done: false, why: 'the test framework is missing' }],
      [3, { done: false, why: 'it would break the API' }],
      [4, { done: true }],
      [5, { done: false }],
      [6, { done: false, why: 'changed my mind' }],
    ]);
    assert.equal(mrVerdicts(undefined).size, 0);
    assert.equal(mrVerdicts('').size, 0);
  });
});
