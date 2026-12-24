import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { MrDiscussion } from '../../src/integrations/gitlab-mr.js';
import { codeAt, MR_REVIEW_NOTE, mrCommentText, mrRequests, mrSays, mrWhere } from '../../src/integrations/jira-worker.js';
import { fixAnswers, fixRows, type FixComment, type FixTurn } from '../../src/desktop/mr-fix.js';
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
  it('the note asks to weigh every comment before anything changes, explain the ones that are not better, propose do or skip for each, and wait', () => {
    assert.match(MR_REVIEW_NOTE, /^# Review comments on the merge request\n/);
    for (const part of [/Do not change any file yet/, /one by one/, /better solution than the code has now/, /if it is not better, or wrong here, explain why/, /"Comment n: do – </, /"Comment n: skip – </, /Then wait: I choose which ones you do\. Do only what I choose\./]) assert.match(MR_REVIEW_NOTE, part);
  });
  it('where: a file and line, a removed line, the merge request', () => {
    assert.deepEqual([mrWhere({ path: 'a.c', line: 3 }), mrWhere({ path: 'a.c', oldLine: 5 }), mrWhere({ path: 'a.c' }), mrWhere({})], ['a.c:3', 'a.c (removed line 5)', 'a.c', 'general']);
  });
});

describe('merge request comments: the agent\'s answer', () => {
  it('"Comment n: do / skip – …" and "done / not done – …" in the ways models write them; the last word on a comment counts; nothing else is taken', () => {
    const v = mrSays([[
      'I looked at them.',
      'Comment 1: do – rename it to sum()',
      '- **Comment 2:** skip – the test framework is missing',
      '> comment #3 — Skip: it would break the API',
      'Comment 4 - do.',
      'Comment 5: skip',
      '* Comment 6: do',
      'Comment 6: skip: changed my mind',
      'The comment 7 is done', // not the line's form
      'Comment 8: maybe',
      '**Comment 9: do – use a constant**',
      'Comment 10: double it', // no word of ours, though it begins with one
      'Comment 11: done-ish',
    ].join('\n')]);
    assert.deepEqual([...v.entries()].sort((a, b) => a[0] - b[0]).map(([n, w]) => [n, w.do, w.report, w.why]), [
      [1, true, false, 'rename it to sum()'],
      [2, false, false, 'the test framework is missing'],
      [3, false, false, 'it would break the API'],
      [4, true, false, undefined],
      [5, false, false, undefined],
      [6, false, false, 'changed my mind'],
      [9, true, false, 'use a constant'],
    ]);
    const later = mrSays(['Comment 1: do – x\nComment 2: do', 'Comment 1: done\nComment 2: **not done** – no access', ''], 0);
    assert.deepEqual([...later.values()], [{ do: true, report: true, turn: 1 }, { do: false, report: true, why: 'no access', turn: 1 }]);
    assert.equal(mrSays(['Comment 1: do', ''], 1).size, 0, 'an earlier round is not read');
    assert.equal(mrSays([]).size, 0);
  });
});

describe('Fix with AI: what each comment stands at', () => {
  const c = (n: number, o: Partial<FixComment> = {}): FixComment => ({ id: `d${n}`, n, where: 'a.c:1', text: `text ${n}`, by: 'Ayse', ...o });
  const t = (answer: string, ok = true): FixTurn => ({ answer, ok });
  const row = (round: FixComment[], turns: FixTurn[]) => fixRows({ round, fromTurn: 0 }, turns).map((r) => [r.do, r.why, r.done]);
  const weighed = t('Comment 1: do – rename\nComment 2: skip – nobody needs it');

  it('not weighed: nothing is chosen; the agent\'s proposal is the choice until the person says otherwise', () => {
    assert.deepEqual(row([c(1)], []), [[undefined, undefined, undefined]]);
    assert.deepEqual(row([c(1), c(2), c(3)], [weighed]), [[true, undefined, undefined], [false, 'nobody needs it', undefined], [undefined, undefined, undefined]]);
  });

  it('the person\'s choice goes before the proposal, also when the agent repeats it; its reason is theirs', () => {
    const round = [c(1, { pick: { do: false, why: 'later', turn: 1 } }), c(2, { pick: { do: true, turn: 1 } })];
    assert.deepEqual(row(round, [weighed]), [[false, 'later', undefined], [true, undefined, undefined]]);
    assert.deepEqual(row(round, [weighed, t('I would still say:\nComment 1: do – rename\nComment 2: skip – nobody needs it')]), [[false, 'later', undefined], [true, undefined, undefined]]);
    assert.deepEqual(row([c(2, { pick: { do: false, turn: 1 } })], [weighed]), [[false, 'nobody needs it', undefined]], 'Skip with nothing written: the agent\'s reason stands');
    assert.deepEqual(row([c(2, { pick: { do: false, why: '', turn: 1 } })], [weighed]), [[false, '', undefined]], 'taken out by the person: none');
  });

  it('done: said by the agent, or the turn it was told to do it in came to its end; not after a turn that failed or was stopped', () => {
    const asked = [c(1, { pick: { do: true, turn: 1 }, asked: 1 })];
    assert.deepEqual(row(asked, [weighed]), [[true, undefined, undefined]], 'on its way');
    assert.deepEqual(row(asked, [weighed, t('Renamed.\nComment 1: done')]), [[true, undefined, true]]);
    assert.deepEqual(row(asked, [weighed, t('Renamed it everywhere.')]), [[true, undefined, true]], 'the agent forgot the line');
    assert.deepEqual(row(asked, [weighed, t('Rena', false)]), [[true, undefined, undefined]], 'stopped: still to do');
    assert.deepEqual(row(asked, [weighed, t('Comment 1: not done – the file is generated')]), [[false, 'the file is generated', undefined]]);
    // told again after it said that it could not
    assert.deepEqual(row([c(1, { pick: { do: true, turn: 2 }, asked: 1 })], [weighed, t('Comment 1: not done – the file is generated')]), [[true, undefined, undefined]]);
  });

  it('done in the conversation, never asked by the button: the agent\'s report is enough; the person can still say Skip after it', () => {
    assert.deepEqual(row([c(1)], [weighed, t('Comment 1: done')]), [[true, undefined, true]]);
    assert.deepEqual(row([c(1, { pick: { do: false, why: 'taken back', turn: 2 } })], [weighed, t('Comment 1: done')]), [[false, 'taken back', undefined]]);
  });

  it('the answers: "done" for what was done, the reason for what is skipped, nothing for the rest', () => {
    const rows = fixRows({ round: [c(1, { pick: { do: true, turn: 1 }, asked: 1 }), c(2), c(3, { pick: { do: false, turn: 1 } }), c(4, { pick: { do: true, turn: 1 } }), c(5)], fromTurn: 0 }, [weighed, t('Comment 1: done')]);
    assert.deepEqual(fixAnswers(rows), [{ id: 'd1', done: true }, { id: 'd2', done: false, why: 'nobody needs it' }]);
  });
});
