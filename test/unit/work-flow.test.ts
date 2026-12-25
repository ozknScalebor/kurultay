import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { branchFor, branchNote, flowOf, mrLabel, noteBranch, type WorkFacts, type WorkFlow } from '../../src/desktop/work-flow.js';
import { tmpProject } from '../helpers.js';

/** The one decision table of Commit, Push, Create merge request and Finish: every situation a work can be in, and what the buttons do in it. */

const base: WorkFacts = { word: 'merge request', remote: true, pushed: false, commits: 0, unsent: 0, into: 'dev' };
const of = (f: Partial<WorkFacts>) => flowOf({ ...base, ...f });
/** what the panel shows: asks for the branch, Change, Push, Create, the reason */
const seen = (f: WorkFlow) => [f.asks ? 'asks' : '', f.change ? 'change' : '', f.push.on ? f.push.text : `(${f.push.text})`, f.create ? (f.create.on ? 'create' : '(create)') : '', f.note];
const mr = { label: '!42', url: 'https://g/x/-/merge_requests/42' };
const review = (answers: number, needsCommit = false, todo = 0) => ({ answers, needsCommit, todo });

describe('work flow: what the buttons do', () => {
  const FIRST = 'Commit first, then Push or Create merge request.';
  const HAS = 'Already has a merge request: Push updates it.';
  const STAYS = 'Commits go straight to dev: no merge request.';
  const table: Array<[string, Partial<WorkFacts>, unknown[]]> = [
    ['nothing committed, no branch yet', {}, ['asks', '', '(Push)', '(create)', FIRST]],
    ['nothing committed, on its own branch', { branch: 'f' }, ['', 'change', '(Push)', '(create)', FIRST]],
    ['nothing committed, its branch on the server', { branch: 'f', pushed: true }, ['', 'change', '(Push)', '(create)', FIRST]],
    ['nothing committed since it began, older commits not sent', { commits: 0, unsent: 2 }, ['asks', '', '(Push)', '(create)', FIRST]],
    ['commits, no branch yet (the agent\'s, a terminal\'s)', { commits: 2, unsent: 2 }, ['asks', '', 'Push 2', 'create', '']],
    ['commits, no branch yet, pushed in a terminal', { commits: 2, unsent: 0 }, ['asks', '', '(Push)', 'create', '']],
    ['commits on its branch, not pushed', { branch: 'f', commits: 2, unsent: 2 }, ['', 'change', 'Push 2', 'create', '']],
    ['pushed whole, no merge request', { branch: 'f', pushed: true, commits: 2 }, ['', 'change', '(Push)', 'create', '']],
    ['pushed, one commit more', { branch: 'f', pushed: true, commits: 3, unsent: 1 }, ['', 'change', 'Push 1', 'create', '']],
    ['its merge request is open, all sent', { branch: 'f', pushed: true, commits: 3, mr }, ['', '', '(Push)', '(create)', HAS]],
    ['its merge request is open, commits to send', { branch: 'f', pushed: true, commits: 3, unsent: 2, mr }, ['', '', 'Push 2', '(create)', HAS]],
    ['its merge request is open, nothing of its own yet', { branch: 'f', pushed: true, mr }, ['', '', '(Push)', '(create)', HAS]],
    ['a merge request is open from the branch it is on, nobody was asked yet', { pushed: true, commits: 3, unsent: 1, mr }, ['asks', '', 'Push 1', '(create)', HAS]],
    ['stays on dev, nothing committed', { stay: 'dev' }, ['', 'change', '(Push)', '(create)', STAYS]],
    ['stays on dev, commits to send', { stay: 'dev', commits: 1, unsent: 1 }, ['', 'change', 'Push 1', '(create)', STAYS]],
    ['stays on dev, all sent', { stay: 'dev', commits: 1 }, ['', 'change', '(Push)', '(create)', STAYS]],
    ['Create merge request is at work', { branch: 'f', commits: 1, unsent: 1, opening: true }, ['', '', '(Push 1)', '(create)', 'The merge request is being opened …']],
    ['no branch checked out in a folder', { nowhere: true }, ['', '', '(Push)', '(create)', 'No branch is checked out: switch to one, or make one, in the branch menu.']],
    ['no branch checked out, and commits made there', { nowhere: true, commits: 1, unsent: 1 }, ['', '', '(Push 1)', '(create)', 'No branch is checked out: make one in the branch menu – the commits here go along.']],
    ['no remote', { remote: false, commits: 1, unsent: 1 }, ['asks', '', '(Push)', '(create)', 'This repository has no remote: there is nowhere to push to.']],
    ['another server than Settings › Git', { branch: 'f', commits: 1, unsent: 1, noServer: 'On github.com.' }, ['', 'change', 'Push 1', '(create)', 'On github.com.']],
    ['Auto, its commits', { auto: true, branch: 'f', commits: 1, unsent: 1 }, ['', 'change', 'Push 1', '(create)', 'Auto opens the merge request when its work is done.']],
    ['Auto, its merge request is open', { auto: true, branch: 'f', pushed: true, commits: 1, mr }, ['', '', '(Push)', '(create)', HAS]],
  ];
  for (const [what, facts, want] of table) it(what, () => assert.deepEqual(seen(of(facts)), want));

  const fix = { branch: 'feature/x', pushed: true, mr };
  const FIX_FIRST = 'Commit first. Push sends to feature/x and answers the comments.';
  const fixes: Array<[string, Partial<WorkFacts>, unknown[]]> = [
    ['weighed, one to do, one skipped with a reason: the answer waits for the commit', { review: review(1, false, 1) }, ['', '', '(Push and answer (1))', '', FIX_FIRST]],
    ['one done and committed, one still to do', { review: review(1, true, 1), commits: 1, unsent: 1 }, ['', '', 'Push and answer (1)', '', '']],
    ['weighed only', { review: review(0, false, 2) }, ['', '', '(Push)', '', 'Commit first. Push sends to feature/x.']],
    ['done, not committed', { review: review(3, true) }, ['', '', '(Push and answer (3))', '', FIX_FIRST]],
    ['committed', { review: review(3), commits: 1, unsent: 1 }, ['', '', 'Push and answer (3)', '', '']],
    ['committed, with what was done in it', { review: review(3, true), commits: 1, unsent: 1 }, ['', '', 'Push and answer (3)', '', '']],
    ['committed, no comment to answer', { review: review(0), commits: 2, unsent: 2 }, ['', '', 'Push 2', '', '']],
    ['only reasons: nothing to commit', { review: review(2) }, ['', '', 'Answer (2)', '', '']],
  ];
  for (const [what, facts, want] of fixes) it(`Fix with AI: ${what}`, () => assert.deepEqual(seen(of({ ...fix, ...facts })), want));

  it('Push says where it goes: to the branch, straight to the shared one, to the merge request – or that it asks first', () => {
    const says = (f: Partial<WorkFacts>) => of({ commits: 2, unsent: 2, ...f }).push.title;
    assert.deepEqual([says({}), says({ mr }), says({ at: 'f' })], Array(3).fill('Push 2 commits – you are asked on which branch'));
    assert.deepEqual([says({ branch: 'f' }), says({ stay: 'dev' }), says({ branch: 'f', mr })], ['Push 2 commits to f', 'Push 2 commits straight to dev', 'Push 2 commits to f: !42 is updated']);
  });

  it('a work tree that let go of its branch before anybody was asked: asked, and the branch is still said', () => {
    const f = of({ at: 'f', commits: 1, unsent: 1 });
    assert.deepEqual([f.at, f.branch, f.asks], ['f', undefined, true]);
  });

  it('Finish is there when the work can be closed – beside every other state – and waits for the merge request being opened', () => {
    for (const [, facts] of table) {
      assert.equal(of(facts).finish, undefined);
      assert.equal(of({ ...facts, finish: true }).finish!.on, !facts.opening);
    }
  });

  it('a button that is off says why: the reason is its tooltip and the line under the buttons', () => {
    for (const [what, facts] of [...table, ...fixes.map(([w, f]) => [w, { ...fix, ...f }] as [string, Partial<WorkFacts>])]) {
      const f = of(facts);
      if (f.create && !f.create.on) assert.equal(f.create.title, f.note, what);
      if (!f.push.on) assert.ok(f.push.title, what);
      if (f.create && !f.create.on) assert.ok(f.note, what);
    }
  });

  it('on Azure DevOps it is a pull request in every text', () => {
    for (const [what, facts] of table) assert.doesNotMatch(JSON.stringify(of({ ...facts, word: 'pull request', noServer: undefined, mr: undefined })), /merge request/, what);
  });
});

describe('work flow: a ready branch name', () => {
  for (const [message, title, name] of [
    ['fix: round the total', '', 'fix/round-the-total'],
    ['feat(cart)!: Add a coupon box', '', 'feat/add-a-coupon-box'],
    ['Round the total', '', 'feature/round-the-total'],
    ['', 'Sepet toplamını düzelt', 'feature/sepet-toplamini-duzelt'],
    ['düzeltme: ÇĞİÖŞÜ', '', 'feature/duzeltme-cgiosu'],
    ['fix: ' + 'averyveryverylongword '.repeat(9), '', 'fix/averyveryverylongword'],
    ['fix: ' + 'x'.repeat(90), '', `fix/${'x'.repeat(48)}`],
    ['日本語', '', 'feature/work'],
    ['', '', 'feature/work'],
    ['fix: ../../etc ~^:?*[ .lock', '', 'fix/etc-lock'],
  ] as const) it(`"${message.slice(0, 40)}" / "${title}" → ${name.slice(0, 50)}`, () => assert.equal(branchFor(message, title), name));
});

describe('work flow: what is kept of a branch', () => {
  const had = process.env.KURULTAY_HOME;
  const home = tmpProject({});
  before(() => void (process.env.KURULTAY_HOME = home));
  after(() => void (had === undefined ? delete process.env.KURULTAY_HOME : (process.env.KURULTAY_HOME = had)));

  it('by folder and branch, outside the repository; an empty note is taken out; a broken file is begun again', () => {
    const [a, b] = [tmpProject({}), tmpProject({})];
    noteBranch(a, 'f', { into: 'dev' });
    noteBranch(b, 'f', { into: 'main', mr: { iid: 7, url: 'u', path: 'g/p' } });
    assert.deepEqual([branchNote(a, 'f'), branchNote(b, 'f'), branchNote(a, 'g')], [{ into: 'dev' }, { into: 'main', mr: { iid: 7, url: 'u', path: 'g/p' } }, {}]);
    noteBranch(a, 'f', {});
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(home, 'branches.json'), 'utf8'))), [b]);
    assert.ok(!existsSync(join(a, 'branches.json')));
    for (const broken of ['{', '[]', 'null']) {
      writeFileSync(join(home, 'branches.json'), broken);
      assert.deepEqual(branchNote(b, 'f'), {}, broken);
    }
    noteBranch(b, 'f', { into: 'x' });
    assert.deepEqual(branchNote(b, 'f'), { into: 'x' });
  });

  it('the number of a merge request\'s address', () => {
    assert.deepEqual(['https://g/a/b/-/merge_requests/12', 'https://az/c/p/_git/r/pullrequest/9', 'https://g/a/b'].map((u) => mrLabel(u)), ['!12', '!9', 'Merge request']);
    assert.equal(mrLabel('', 'pull request'), 'Pull request');
  });
});
