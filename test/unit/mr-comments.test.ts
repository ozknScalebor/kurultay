import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { MrDiscussion } from '../../src/integrations/gitlab-mr.js';
import { codeAt, MR_REVIEW_NOTE, mrCommentText, mrRequests, mrSays, mrWhere } from '../../src/integrations/jira-worker.js';
import { fixAnswers, fixRows, lineChanged, type FixComment, type FixTurn } from '../../src/desktop/mr-fix.js';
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
    assert.match(mrCommentText(d('d', [note(1, 'x')], { path: 'a.c', line: 9, from: 4 }), new Set(), '@kurultay'), /^## Comment 1 on a\.c lines 4-9\n\nOzkan: x$/, 'one on several lines');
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
    assert.equal(codeAt(dir, { path: 'f.c', line: 5, from: 3, sha }), ['  1 | line 1', '  2 | line 2', '» 3 | line 3', '» 4 | line 4', '» 5 | line 5', '  6 | line 6', '  7 | line 7', '  8 | line 8'].join('\n'), 'all of its lines');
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
  it('"Comment n: do / skip – …" and "done / not done – …" in the ways models write them; the last word on a comment counts; a line without one of the words decides nothing', () => {
    const v = mrSays([[
      'I looked at them.',
      'Comment 1: do – rename it to sum()',
      '- **Comment 2:** skip – the test framework is missing',
      'comment #3 — Skip: it would break the API',
      'Comment 4 - do.',
      'Comment 5: skip',
      '* Comment 6: do',
      'Comment 6: skip: changed my mind',
      'The comment 7 is done', // not the line's form
      'Comment 8: maybe', // its words, no decision
      '**Comment 9: do – use a constant**',
      'Comment 10: double it', // no word of ours, though it begins with one
      'Comment 11: done-ish',
    ].join('\n')]);
    assert.deepEqual([...v.entries()].filter(([, w]) => w.do === undefined).map(([n, w]) => [n, w.says, w.why]), [[8, 'maybe', undefined], [10, 'double it', undefined], [11, 'done-ish', undefined]]);
    assert.deepEqual([...v.entries()].filter(([, w]) => w.do !== undefined).sort((a, b) => a[0] - b[0]).map(([n, w]) => [n, w.do, w.report, w.why]), [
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

  /** number, do, report, why, says */
  const read = (text: string, ...a: [number?, ((n: number, turn: number) => boolean)?]) => [...mrSays([text], ...a).entries()].sort((x, y) => x[0] - y[0]).map(([n, w]) => [n, w.do, w.report, w.why, w.says]);
  const said = (n: number, words: string) => [n, undefined, false, undefined, words];
  const proposed = (n: number, yes: boolean, why?: string, says?: string) => [n, yes, false, why, says];

  it('as a small model answered a weighing: the place in brackets, no "do" and no "skip" – its words on each comment, and no choice made for the person', () => {
    assert.deepEqual(read([
      '**Comment 1 (satır 11):** `eval(data)` kullanımı kritik güvenlik açığıdır. `ast.literal_eval()` kullanılmalı.',
      '',
      '**Comment 2** (satır 15): SQL injection yuvası - `name` doğrudan sorguya ekleniyor.',
      '',
      'Comment 3 (satır 16): `fetchone()` `None` dönerse `[0]` IndexError verir.',
      '',
      'Tüm bu yorumlar doğrudan ve doğru tespitler. Hiçbiri reddedilemez.',
    ].join('\n')), [said(1, '`eval(data)` kullanımı kritik güvenlik açığıdır. `ast.literal_eval()` kullanılmalı.'), said(2, 'SQL injection yuvası - `name` doğrudan sorguya ekleniyor.'), said(3, '`fetchone()` `None` dönerse `[0]` IndexError verir.')]);
    // the last word of the same answer; a sentence that only names comments is said of none
    assert.deepEqual(read('Comment 1 (satır 11): uzun açıklama\n\nComment 1 ve Comment 2\'yi uyguluyorum, Comment 3\'ü atlıyorum.\n\nComment 1: `eval()` güvenli değil.\nComment 2: Do not touch it'), [said(1, '`eval()` güvenli değil.'), said(2, 'Do not touch it')]);
    // words after a decision do not turn it, before it they stay when it has none of its own
    const v = mrSays(['Comment 1 (line 3): the test is there already.\nComment 1: skip', 'Comment 1: I looked again.']);
    assert.deepEqual([...v.values()], [{ do: false, report: false, says: 'I looked again.', turn: 0 }]);
    assert.deepEqual(read('Comment 1 (line 3): the test is there already.\nComment 1: skip'), [proposed(1, false, undefined, 'the test is there already.')]);
  });

  it('bold, headings with the words under them, where the comment is, several comments in one line, tables, lists, Turkish', () => {
    for (const [text, want] of [
      ['**Comment 1 (tools/stats.py:11): do** – use `literal_eval`\nComment 2 – tools/stats.py:15 – skip – not now', [proposed(1, true, 'use `literal_eval`'), proposed(2, false, 'not now')]],
      ['### Comment 1 (line 11)\n\nIt is right.\n\n**Decision:** do – use `literal_eval`\n\n### Comment 2: tools/stats.py:15\n- **Skip** – not now\n\n## Summary\n\nDo: all of it', [proposed(1, true, 'use `literal_eval`'), proposed(2, false, 'not now')]],
      ['## Comment 3 on src/x-y.c line 4 (line numbers as of commit 01234567)\nThe name says nothing.\nMore of it.', [said(3, 'The name says nothing.')]],
      ['**Yorum 1 (satır 11):** yap – `literal_eval`\n2. Yorum: atla – gerek yok\nYorum 3: yapılmadı – dosya üretiliyor\nYorum 4: Yapıldı.', [proposed(1, true, '`literal_eval`'), proposed(2, false, 'gerek yok'), [3, false, true, 'dosya üretiliyor', undefined], [4, true, true, undefined, undefined]]],
      ['1. Comment 4: do it\n2) **Comment 5**: Skip (nobody needs it)\n- [x] Comment 6: ✅ Done!', [proposed(4, true), proposed(5, false, 'nobody needs it'), [6, true, true, undefined, undefined]]],
      ['Comments 1, 2 and 4: do\nComments 5-6: skip because the API is public', [proposed(1, true), proposed(2, true), proposed(4, true), proposed(5, false, 'because the API is public'), proposed(6, false, 'because the API is public')]],
      ['| Comment | Decision | Why |\n|---|---|---|\n| Comment 1 | do | it is safer |\n| **Comment 2** | **skip** | no need |', [proposed(1, true, 'it is safer'), proposed(2, false, 'no need')]],
      ['Comment 1:\r\n- do – it is safer\r\nComment 2:\r\n\r\nThat is all.\r\n', [proposed(1, true, 'it is safer')]],
    ] as const) assert.deepEqual(read(text), want, text);
  });

  it('what is not said of a comment for certain decides nothing: a closing word, what there is to choose from, a number alone, a quote', () => {
    for (const [text, want] of [
      // at the end of the whole work, with an empty line before it or without
      ['**Comment 1:** renamed\n**Comment 2:** moved\n\nDone.\n\nDone – all tests pass.', [said(1, 'renamed'), said(2, 'moved')]],
      ['Comment 1: do – rename\nComment 2: a test is missing.\nDone.', [proposed(1, true, 'rename'), said(2, 'a test is missing.')]],
      ['Yorum 2: test eksik.\nTamamlandı.', [said(2, 'test eksik.')]],
      ['**Comment 2:** moved\n\nNot done: I could not run the tests.', [said(2, 'moved')]],
      ['### Comment 2\nmoved\n\nYapılmadı: testler çalıştırılamadı', [said(2, 'moved')]],
      ['Comment 3:\n1. Do: rewrite the loop\n2. Skip: leave it', [said(3, '1. Do: rewrite the loop')]],
      ['### Comment 3\n- Do: rewrite the loop\n- Skip: leave it', [said(3, 'Do: rewrite the loop')]],
      ['Comment 3: do, or skip if the API is public', [said(3, 'do, or skip if the API is public')]],
      ['What is open:\n1. Not done: the tests\n2. skip – no', []],
      ['| 1 | src/a.js:3 | do | add a check |', []],
      ['### Comment 2 (src/a.js:6)\n> Skip – total is a bad name\n\nI would keep it.\n\n> Comment 2: skip – a bad name', [said(2, 'I would keep it.')]],
    ] as const) assert.deepEqual(read(text), want, text);
  });

  it('"done" and "not done" of a comment it was not told to do decide nothing: its words', () => {
    const told = (n: number) => n === 1;
    assert.deepEqual(read('Comment 1: not done – generated\nComment 2: not done – not wanted\nComment 3: done – moved\nComment 4: not done', 0, told), [[1, false, true, 'generated', undefined], said(2, 'not wanted'), said(3, 'done – moved'), said(4, 'not done')]);
    assert.deepEqual(read('Comment 2: skip – no need\nComment 2: not done', 0, told), [proposed(2, false, 'no need')]);
  });

  it('a line without end (a model that loops) is read in no time', () => {
    const n = 200_000;
    const t0 = performance.now();
    for (const x of ['* ', ' ', '| ', '1', '(', '- ']) assert.ok(mrSays([`Comment 1 ${x.repeat(n)}x\nComment 2: do ${x.repeat(n)}x\n${x.repeat(n)}x`]).size <= 2);
    // (a number without end, too: no comment has it)
    assert.equal(mrSays([`Comment ${'9'.repeat(400)}: do\nComments 1-${'9'.repeat(40)}: do\n${'9'.repeat(40)}. skip`]).size, 0);
    // (read back and forth it took minutes)
    assert.ok(performance.now() - t0 < 20_000);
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

  it('done without being told to with the button – while it weighs, or in the conversation: its words, and it stays to be done; done later than it was told counts; the person can still say Skip after it', () => {
    const rows = fixRows({ round: [c(1), c(2)], fromTurn: 0 }, [weighed, t('Comment 1: done')]);
    assert.deepEqual(rows.map((r) => [r.do, r.done, r.agent]), [[true, undefined, 'done'], [false, undefined, 'nobody needs it']]);
    assert.deepEqual(row([c(1)], [t('Comment 1: done – renamed')]), [[undefined, undefined, undefined]]);
    const asked = { pick: { do: true, turn: 1 }, asked: 1 };
    assert.deepEqual(row([c(1, asked)], [weighed, t('Rena', false), t('Comment 1: done')]), [[true, undefined, true]]);
    assert.deepEqual(row([c(1, { ...asked, pick: { do: false, why: 'taken back', turn: 2 } })], [weighed, t('Comment 1: done')]), [[false, 'taken back', undefined]]);
  });

  it('told to do it, its words begin by saying that it did not: never done – "not done" in capitals and without Turkish letters too', () => {
    const says = (answer: string) => { const [r] = fixRows({ round: [c(1, { pick: { do: true, turn: 1 }, asked: 1 })], fromTurn: 0 }, [weighed, t(answer)]); return [r!.do, r!.done, r!.why, r!.agent]; };
    for (const [answer, why] of [['YORUM 1: YAPILMADI – bu dosya ÜRETİLİYOR', 'bu dosya ÜRETİLİYOR'], ['Yorum 1: yapilmadi - dosya kilitli', 'dosya kilitli'], ['Yorum 1: Yapamadım, dosya kilitli', 'dosya kilitli'], ['Comment 1: could not be done – the file is generated', 'the file is generated']] as const) assert.deepEqual(says(answer), [false, undefined, why, why], answer);
    // not one of the words: nothing is written in the person's name either, they read it and choose
    for (const words of ['not done yet', 'I could not change it, the file is generated', 'Değiştirilmedi: dosya üretiliyor', 'DEĞİŞTİRİLEMEDİ', 'Partly: the test is missing', 'No change needed.']) assert.deepEqual(says(`Comment 1: ${words}`), [true, undefined, undefined, words], words);
    for (const words of ['Notes are updated.', 'renamed, not only here', 'Unutulan null kontrolü eklendi']) assert.deepEqual(says(`Comment 1: ${words}`), [true, true, undefined, words], words);
    // … and what it said before it was told, or takes back later, does not count
    assert.deepEqual(row([c(1, { pick: { do: true, turn: 1 }, asked: 1 })], [t('Comment 1: not needed, I think'), t('Renamed.')]), [[true, undefined, true]]);
    assert.deepEqual(row([c(1, { pick: { do: true, turn: 1 }, asked: 1 })], [weighed, t('Comment 1: not done yet'), t('Comment 1: done')]), [[true, undefined, true]]);
  });

  it('Skip stays the person\'s, with their reason – also with none: what the agent says later of a comment it was to leave is only its word', () => {
    const round = (why: string | undefined) => [c(1, { pick: { do: true, turn: 1 }, asked: 1 }), c(2, { pick: { do: false, ...(why === undefined ? {} : { why }), turn: 1 } })];
    // (nothing was read of its weighing; then it reports on both)
    const turns = [t('Hepsi doğru.'), t('Comment 1: done\nComment 2: not done – İstenmedi.')];
    for (const why of [undefined, '']) {
      const rows = fixRows({ round: round(why), fromTurn: 0 }, turns);
      assert.deepEqual(rows.map((r) => [r.do, r.why || '', r.done, r.agent]), [[true, '', true, undefined], [false, '', undefined, 'İstenmedi.']]);
      assert.deepEqual(fixAnswers(rows), [{ id: 'd1', done: true }], 'nothing is written in the person\'s name');
    }
    assert.deepEqual(row(round('later'), turns)[1], [false, 'later', undefined]);
    // the reason it gave before the choice stood in the box; one it gives after it does not get there
    assert.deepEqual(row(round(undefined), [weighed, t('Comment 1: done\nComment 2: skip – another reason')])[1], [false, undefined, undefined]);
    // not chosen at all: left out of what it was told to do
    assert.deepEqual(row([round('')[0]!, c(2)], turns)[1], [undefined, undefined, undefined]);
    // it says that it did it all the same: Skip stays, and the card says so
    const did = fixRows({ round: round(''), fromTurn: 0 }, [weighed, t('Comment 1: done\nComment 2: done')])[1]!;
    assert.deepEqual([did.do, did.done, did.anyway], [false, undefined, 'said']);
    // turned to Do it by the person: a comment to be done, as any other
    assert.deepEqual(row([c(2, { pick: { do: true, why: '', turn: 2 } })], turns), [[true, undefined, undefined]]);
  });

  it('a comment that was done stays done when another one is asked for and the agent speaks of both', () => {
    const round = [c(1, { pick: { do: true, turn: 3 }, asked: 1 }), c(2, { pick: { do: true, turn: 3 }, asked: 3 })];
    const turns = [weighed, t('Renamed.'), t('OK'), t('Comment 1: not done – it was done before\nComment 2: done')];
    assert.deepEqual(row(round, turns), [[true, undefined, true], [true, undefined, true]]);
  });

  it('told to do it, the agent answers "skip": not done, as with "not done"', () => {
    assert.deepEqual(row([c(1, { pick: { do: true, turn: 1 }, asked: 1 })], [weighed, t('Comment 1: skip – the file is generated')]), [[false, 'the file is generated', undefined]]);
  });

  it('no answer for a comment: said once the turn it was handed over in is over, also of a comment that came later', () => {
    const silent = (round: FixComment[], turns: FixTurn[]) => fixRows({ round, fromTurn: 0 }, turns).map((r) => !!r.silent);
    assert.deepEqual(silent([c(1), c(3)], [{ answer: '', ok: false, running: true }]), [false, false], 'it is weighing them');
    assert.deepEqual(silent([c(1), c(3)], [weighed]), [false, true]);
    assert.deepEqual(silent([c(3)], [t('', false)]), [true], 'it failed or was stopped');
    assert.deepEqual(silent([c(1), c(3), c(4, { given: 1 })], [weighed, { answer: '', ok: false, running: true }]), [false, true, false]);
    assert.deepEqual(silent([c(3, { pick: { do: true, turn: 1 }, asked: 1 })], [weighed, t('Did it.')]), [false], 'done: nothing to say');
  });

  it('a comment on Skip whose very line the agent changed: known from the first change of its file after the choice, and only when the line was as it is known', () => {
    const at = (o: Partial<FixComment> = {}) => c(3, { where: 'tools/stats.py:3', line: '    return cur.fetchone()[0]', given: 0, pick: { do: false, why: '', turn: 1 }, ...o });
    const diff = (rows: string[], path = 'tools/stats.py') => () => ['--- a/README.md', '+++ b/README.md', '@@ -3 +3 @@', '-    return cur.fetchone()[0]', '+x', `--- a/${path}`, `+++ b/${path}`, '@@ -1,4 +1,5 @@', ...rows, ''].join('\n');
    const changed = [' def find(conn):', '-    cur = conn.execute(OLD)', '-    return cur.fetchone()[0]', '+    cur = conn.execute(NEW)', '+    row = cur.fetchone()', '+    return row[0] if row else None', ' '];
    const kept = [' def find(conn):', '-    cur = conn.execute(OLD)', '+    cur = conn.execute(NEW)', '     return cur.fetchone()[0]', ' '];
    const turns = (...d: Array<(() => string) | undefined>): FixTurn[] => [t(''), ...d.map((x) => ({ ...t(''), ...(x ? { diff: x } : {}) }))];
    assert.equal(lineChanged(at(), turns(diff(changed)), 0), true);
    assert.equal(lineChanged(at(), turns(diff(changed.map((x) => `${x}\r`))), 0), true, 'the line ends of Windows');
    assert.equal(lineChanged(at(), turns(diff(kept)), 0), false, 'only the line above it');
    assert.equal(lineChanged(at(), turns(diff(changed, 'tools/other.py')), 0), false);
    assert.equal(lineChanged(at(), turns(undefined), 0), false);
    assert.equal(lineChanged(at({ line: 'something else' }), turns(diff(changed)), 0), false, 'the lines moved since the comment');
    assert.equal(lineChanged(at({ line: undefined }), turns(diff(changed)), 0), false);
    assert.equal(lineChanged(at({ where: 'general' }), turns(diff(changed)), 0), false);
    assert.equal(lineChanged(at({ pick: { do: true, turn: 1 } }), turns(diff(changed)), 0), false);
    assert.equal(lineChanged(at({ pick: { do: false, turn: 2 } }), turns(diff(changed)), 0), false, 'skipped after it: taken back by the person');
    assert.equal(lineChanged(at(), turns(diff([...changed, '+    return cur.fetchone()[0]'])), 0), false, 'only moved');
    assert.equal(lineChanged(at({ pick: { do: false, turn: 2 } }), turns(diff(kept), diff(changed)), 0), false, 'the file was changed before: its lines have other numbers');
  });

  it('the answers: "done" for what was done, the reason for what is skipped, nothing for the rest', () => {
    const rows = fixRows({ round: [c(1, { pick: { do: true, turn: 1 }, asked: 1 }), c(2), c(3, { pick: { do: false, turn: 1 } }), c(4, { pick: { do: true, turn: 1 } }), c(5)], fromTurn: 0 }, [weighed, t('Comment 1: done')]);
    assert.deepEqual(fixAnswers(rows), [{ id: 'd1', done: true }, { id: 'd2', done: false, why: 'nobody needs it' }]);
  });
});
