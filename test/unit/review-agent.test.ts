import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerIn } from '../../src/desktop/review-flow.js';
import { ClosingWord, findingsInText, NO_FINDINGS, REVIEW_NUDGE, reviewLanguage, reviewNudge, reviewTool, stepLine, toComment } from '../../src/desktop/review-agent.js';

/** How a review by a bundled agent gives its findings: the tool's arguments, or JSON at the end of its message. */

describe('review language', () => {
  it('review.language is Turkish or English: English (in any case, or İngilizce) is English, anything else the default Turkish', () => {
    for (const v of ['English', 'english', ' ENGLISH ', 'İngilizce', 'ingilizce', 'en']) assert.equal(reviewLanguage(v), 'English', v);
    for (const v of ['Turkish', 'turkish', 'Türkçe', '', undefined, 42, 'German', 'enough']) assert.equal(reviewLanguage(v), 'Turkish', String(v));
  });
  it('the nudge and the closing word of a review that found nothing are in its language', () => {
    assert.equal(reviewNudge('English'), `${REVIEW_NUDGE} Write every comment and the closing word in English. Code, identifiers, file names and technical terms stay as they are.`);
    // Turkish sentences, the terms of the trade in English
    assert.match(reviewNudge(), /Write every comment and the closing word in Turkish\. .*do not translate established software terms – null check, race condition/);
    assert.deepEqual(NO_FINDINGS, { Turkish: 'Bulgu yok: değişiklik sağlam görünüyor.', English: 'No findings: the change looks sound.' });
  });
});

describe('review by an agent: its findings', () => {
  it('a finding from the tool\'s arguments: the path made relative, an unknown severity is minor, what is missing is said', () => {
    assert.deepEqual(toComment({ path: './src/a.cpp', line: 4, severity: 'MAJOR', comment: ' Sıfıra bölme. ', suggestion: 'x;  \n' }), { path: 'src/a.cpp', line: 4, severity: 'major', comment: 'Sıfıra bölme.', suggestion: 'x;' });
    assert.deepEqual(toComment({ file: 'src\\b.cpp', line: '7', severity: 'whatever', body: 'b' }), { path: 'src/b.cpp', line: 7, severity: 'minor', comment: 'b' });
    // a suggestion in a block of Markdown: what is in it – in a Markdown file the block may be the fix
    const fix = (suggestion: string, path = 'a.py') => (toComment({ path, line: 1, comment: 'x', suggestion }) as { suggestion?: string }).suggestion;
    for (const [open, close] of [['```python', '```'], ['```', '```\n'], ['~~~ ', '~~~'], ['```suggestion:-0+0\r', '  ```']]) assert.equal(fix(`${open}\n    a = 1\n    b = 2\n${close}`), '    a = 1\n    b = 2');
    // (Windows line ends go with them; a block of nothing is no fix)
    assert.equal(fix('```\r\na = 1\r\nb = 2\r\n```'), 'a = 1\r\nb = 2');
    assert.equal(fix('```suggestion\n```'), undefined);
    for (const s of ['```\na', 'a\n```\nb\n```', '````\n```\na\n```']) assert.equal(fix(s), s);
    assert.equal(fix('```sh\nmake\n```', 'README.md'), '```sh\nmake\n```');
    assert.match(String(toComment({ line: 1, comment: 'x' })), /^path:/);
    assert.match(String(toComment({ path: 'a', line: 0, comment: 'x' })), /^line: give the line number/);
    assert.match(String(toComment({ path: 'a', line: 2.5, comment: 'x' })), /^line:/);
    assert.match(String(toComment({ path: 'a', line: 2 })), /^comment:/);
  });

  it('the tool counts what was taken and says why a finding was not', () => {
    const counted = { n: 0 };
    const t = reviewTool((c) => (c.line === 3 ? { ok: true, message: 'Taken: a:3.' } : { ok: false, message: 'not in the change' }), counted);
    assert.deepEqual(t.call({ path: 'a', line: 3, severity: 'nit', comment: 'x' }), { ok: true, text: 'Taken: a:3.' });
    assert.deepEqual(t.call({ path: 'a', line: 9, severity: 'nit', comment: 'x' }), { ok: false, text: 'not in the change' });
    assert.deepEqual(t.call({ path: 'a', comment: 'x' }), { ok: false, text: 'line: give the line number in the new version of the file (a whole number from 1)' });
    assert.equal(counted.n, 1);
    assert.deepEqual((t.inputSchema as { required: string[] }).required, ['path', 'line', 'severity', 'comment']);
  });

  it('JSON at the end of the last message: the last block that is a list of findings, and the closing word without it', () => {
    const text = 'Örnek: ```json\n{"not": "findings"}\n```\nDeğişiklik doğru, bir sorun var.\n\n```json\n[{"path": "src/a.cpp", "line": 5, "severity": "major", "comment": "Taşma."}]\n```';
    const r = findingsInText(text);
    assert.deepEqual(r.findings, [{ path: 'src/a.cpp', line: 5, severity: 'major', comment: 'Taşma.' }]);
    assert.equal(r.rest, 'Örnek: ```json\n{"not": "findings"}\n```\nDeğişiklik doğru, bir sorun var.');
    assert.deepEqual(findingsInText('Sorun yok.\n```json\n{"findings": []}\n```').findings, []);
    assert.equal(findingsInText('Sorun yok.\n```json\n{"findings": []}\n```').rest, 'Sorun yok.');
    assert.deepEqual(findingsInText('Just words, ```json\nnot json\n```'), { findings: [], rest: 'Just words, ```json\nnot json\n```', listed: false });
    // an empty list alone says: nothing found – a review, not a silence
    assert.deepEqual(findingsInText('```json\n[]\n```'), { findings: [], rest: '', listed: true });
    assert.equal(findingsInText('').listed, false);
  });

  it('a model that says its closing word before the findings and once more after them: the last one is taken, not both', () => {
    const list = '```json\n[]\n```';
    const before = 'Değişikliği inceledim. Yeni sorun yok.';
    const after = 'Özet: Bu değişiklik sadece `tools/average.py` dosyasını ekliyor.';
    assert.equal(findingsInText(`${before}\n\n${list}\n\n${after}`).rest, after);
    assert.equal(answerIn(`${before}\n\n\`\`\`json\n{"callers": []}\n\`\`\`\n\n${after}`).rest, after);
    // only one of them, wherever it stands
    assert.equal(findingsInText(`${list}\n\n${after}`).rest, after);
    assert.equal(findingsInText(`${before}\n\n${list}`).rest, before);
    // a few words after it are no closing word: nothing said is lost
    assert.equal(findingsInText(`${before}\n\n${list}\n\nHepsi bu.`).rest, `${before}\n\nHepsi bu.`);
  });

  it('a step of the reviewer is told with what it is about: the file as the project names it, what it searches for', () => {
    const step = (x: Partial<Parameters<typeof stepLine>[0]>) => stepLine({ title: 'read', kind: 'read', status: 'pending', paths: [], ...x }, '/work/tree');
    // the tool alone: the file comes with a later word of the step; one that ends without it is told as it is
    assert.equal(step({}), undefined);
    assert.equal(step({ paths: ['/work/tree/tools/average.py'], status: 'in_progress' }), 'read tools/average.py');
    assert.equal(step({ status: 'completed' }), 'read');
    // an agent that names the file in the title, one that names nothing but the file
    assert.equal(step({ title: 'ReadFile: /work/tree/a.py', paths: ['/work/tree/a.py'] }), 'read a.py');
    assert.equal(step({ title: 'tools/average.py' }), 'tools/average.py');
    assert.equal(step({ paths: ['/work/tree', '/else/where.h', '/work/tree-2/x.h'] }), 'read ., /else/where.h, /work/tree-2/x.h');
    assert.equal(step({ title: 'grep', kind: 'search' }), undefined);
    assert.equal(step({ title: 'grep', kind: 'search', input: { pattern: 'average\\(' } }), 'search average\\(');
    assert.equal(stepLine({ title: 'read', kind: 'read', status: 'pending', paths: ['c:\\work\\tree\\src\\a.cpp'] }, 'C:\\work\\tree'), 'read src/a.cpp');
  });

  it('the closing word is what came after the last step started: a late update of an earlier step keeps it', () => {
    const w = new ClosingWord();
    assert.equal(w.on({ type: 'text', text: 'Looking. ' }), false);
    assert.equal(w.on({ type: 'tool', step: { id: 'r1' } }), true, 'a new step');
    assert.equal(w.text, '', 'the words before a step are not the closing word');
    w.on({ type: 'text', text: 'Bir sorun ' });
    w.on({ type: 'text', text: 'yok.' });
    assert.equal(w.on({ type: 'tool', step: { id: 'r1' } }), false, 'the same step again: an update');
    assert.equal(w.text, 'Bir sorun yok.');
    assert.equal(w.on({ type: 'tool', step: { id: 'r2' } }), true);
    assert.equal(w.text, '');
    w.on({ type: 'plan' });
    w.on({ type: 'text', text: 'Son söz.' });
    assert.equal(w.text, 'Son söz.');
  });
});
