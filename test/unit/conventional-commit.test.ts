import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { conventionalMessage, withIssue } from '../../src/integrations/gitlab.js';
import { ciFixRequest } from '../../src/integrations/gitlab-ci.js';
import { followUpHeader } from '../../src/integrations/jira-worker.js';

describe('an agent\'s commit message, named the Conventional Commits way', () => {
  it('leaves a Conventional Commits message as it is', () => {
    for (const m of ['fix: discount applied to the line total', 'feat(order): rounding to cents\n\nRefs: KUR-1', 'refactor!: drop the old API', 'fix(siparis): x'])
      assert.equal(conventionalMessage(m, 'KUR-1', 'fix'), undefined, m);
  });

  it('the issue key in the header goes to the body; the agent\'s own words stay', () => {
    assert.equal(conventionalMessage('KUR-1: satir indirimi siparis toplamina uygulanmiyordu (tamsayi bolmesi)', 'KUR-1', 'fix'), 'fix: satir indirimi siparis toplamina uygulanmiyordu (tamsayi bolmesi)\n\nRefs: KUR-1');
    assert.equal(conventionalMessage('[KUR-1] Discount fixed', 'KUR-1', 'fix'), 'fix: Discount fixed\n\nRefs: KUR-1');
    assert.equal(conventionalMessage('fix(KUR-1): discount fixed', 'KUR-1', 'feat'), 'fix: discount fixed\n\nRefs: KUR-1', 'the key is no scope');
    assert.equal(conventionalMessage('KUR-1 Fix: discount', 'KUR-1', 'feat'), 'fix: discount\n\nRefs: KUR-1', 'its type, written capitalised');
  });

  it('a plain header gets the type of the work; a word before a colon becomes the scope; the body and its Refs are kept', () => {
    assert.equal(conventionalMessage('Apply the line discount', 'KUR-1', 'fix'), 'fix: Apply the line discount\n\nRefs: KUR-1');
    assert.equal(conventionalMessage('agent: clamp', 'ABC-7', 'feat'), 'feat(agent): clamp\n\nRefs: ABC-7');
    assert.equal(conventionalMessage('Rounding\n\nWhy: cents.\n\nRefs: KUR-1', 'KUR-1', 'feat'), 'feat: Rounding\n\nWhy: cents.\n\nRefs: KUR-1', 'Refs not added twice');
    const long = conventionalMessage(`KUR-1: ${'word '.repeat(30)}`, 'KUR-1', 'fix')!;
    assert.ok(long.split('\n')[0].length <= 72, long);
    assert.equal(conventionalMessage('KUR-1', 'KUR-1', 'fix'), 'fix: KUR-1\n\nRefs: KUR-1', 'only the key: nothing else to say');
  });
});

describe('the person\'s commit message, with the issue it is for', () => {
  it('the issue is a line of its own at the end; a message that names it, and an empty one, stay as they are', () => {
    assert.equal(withIssue('feat: add one', 'ABC-1'), 'feat: add one\n\nRefs: ABC-1');
    assert.equal(withIssue('feat: add one\r\n\r\nWhy: asked.\r\nAnd more.\r\n', 'ABC-1'), 'feat: add one\n\nWhy: asked.\nAnd more.\n\nRefs: ABC-1');
    for (const m of ['feat: add one\n\nRefs: ABC-1', 'ABC-1: add one', 'feat: add one (abc-1)', '']) assert.equal(withIssue(m, 'ABC-1'), m);
    assert.equal(withIssue('fix: as ABC-12 does, not XABC-1', 'ABC-1'), 'fix: as ABC-12 does, not XABC-1\n\nRefs: ABC-1', 'another issue\'s key');
  });

  it('beside the message\'s other trailers, not in a paragraph of its own', () => {
    assert.equal(withIssue('feat: add one\n\nWhy: asked.\n\nCo-authored-by: Ali <ali@example.com>\nReviewed-by: Ayse', 'ABC-1'), 'feat: add one\n\nWhy: asked.\n\nCo-authored-by: Ali <ali@example.com>\nReviewed-by: Ayse\nRefs: ABC-1');
    assert.equal(withIssue('feat: add one', 'ABC-1').split('\n').length, 3, 'a header alone is no trailer');
  });
});

describe('the header of a follow-up\'s commit: what was asked, in the person\'s words', () => {
  const named = (r: string) => followUpHeader([r], 'ABC-1', 'feat');
  const note = (t: string) => `Note added by the user in Kurultay – a clarification or an extra goal; follow it on top of the issue:\n${t}`;

  it('a note, a comment, a changed description or summary: its first line, with the prefix of the issue\'s other commits', () => {
    assert.equal(named(note('Başlığı kısalt.\nİki satır olmasın.')), 'feat: Başlığı kısalt');
    assert.equal(named(note('\n- a list')), 'feat: a list');
    assert.equal(named(note('## 1) Move the button')), 'feat: Move the button');
    assert.equal(named(note('2 düğme olsun')), 'feat: 2 düğme olsun');
    assert.equal(named(note('#12 gibi yap')), 'feat: 12 gibi yap', 'no "fix: #12", with which GitLab closes its issue 12');
    assert.equal(named(note('ABC-1: rename it')), 'feat: rename it');
    assert.equal(named(note('ABC-12 gibi olsun')), 'feat: ABC-12 gibi olsun', 'another issue\'s key');
    assert.equal(named(note('Fix: the colour')), 'fix: the colour', 'its own type');
    assert.equal(named(note('Lines of the table are cut')), 'feat: Lines of the table are cut');
    assert.equal(named(note('The description field is too short')), 'feat: The description field is too short');
    assert.equal(named('A comment by Ali Veli asks:\nrengi değiştir'), 'feat: rengi değiştir');
    assert.equal(named('The summary is now: Show the ID'), 'feat: Show the ID');
    assert.equal(named('The description of the issue was changed.\nLines added or changed:\n+ target_branch: dev\n+ - return int64\nLines removed (no longer asked for):\n- return int32'), 'feat: return int64');
    const long = named(note(`${'word '.repeat(40)}`))!;
    assert.ok(long.length <= 72 && long.endsWith(' word'), long);
  });

  it('only what is surely the sign of a list goes: an ordinal, a number below zero, an option and bold words stay whole; the cut goes through no emoji', () => {
    for (const t of ['2. sütunu kaldır', '-1 dönerse hata ver', '--verbose seçeneğini ekle', '**Önemli:** başlığı kısalt', '> 5 ise hata ver']) assert.equal(named(note(`- ${t}`)), `feat: ${t}`);
    assert.equal(named('The description of the issue was changed.\nLines added or changed:\n+ 2. sütun kalksın'), 'feat: 2. sütun kalksın');
    assert.equal(named(note(`a${'😀'.repeat(80)}`)), `feat: a${'😀'.repeat(32)}`);
  });

  it('a failed pipeline is no person\'s words; a file alone and lines only taken out say nothing: the next request, or none', () => {
    assert.equal(named(ciFixRequest({ id: 7, status: 'failed', web_url: 'http://h/7' }, [])), 'fix: the failed CI pipeline');
    const none = [note('[[file:abcdefghijkl a.png]]'), 'Files of the issue that the work so far did not have:\n[[file:abcdefghijkl a.png]]', 'The description of the issue was changed.\nLines removed (no longer asked for):\n- return int32', note('???')];
    for (const r of none) assert.equal(named(r), undefined, r);
    assert.equal(followUpHeader([...none, note('Make it like the picture [[file:abcdefghijkl a.png]]')], 'ABC-1', 'fix'), 'fix: Make it like the picture');
  });
});
