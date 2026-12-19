import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fake, issue, list, useJiraKit, view } from '../jira-modes-kit.js';

/**
 * An issue's screen reads the issue at every change of the work (several times a second while it runs): Jira is not
 * asked each time. The list read a moment ago serves it; else one read is kept a while (1.5 s here, 30 s in the app)
 * and reads at the same time share it; Refresh reads again; a read that failed is not kept.
 */

useJiraKit();

const readsOf = (key: string) => fake.issueReads.filter((k) => k === key).length;
const views = (key: string, n: number) => Promise.all(Array.from({ length: n }, () => view(key)));

describe('the issue screen does not ask Jira at every look', () => {
  it('an issue in the list read a moment ago: taken from it – Jira is not asked', async () => {
    fake.issues.push(issue('ABC-96', 'Listed one', 'Its description.'));
    await list(true);
    const before = readsOf('ABC-96');
    const all = await views('ABC-96', 8);
    for (let i = 0; i < 3; i++) all.push(await view('ABC-96'));
    assert.ok(all.every((v) => (v as unknown as { issue: { summary: string } }).issue.summary === 'Listed one'));
    assert.equal(readsOf('ABC-96') - before, 0);
  });

  it('one not in the list: one read serves the looks at the same time and after it, a while; then it is read again; Refresh reads again at once', async () => {
    fake.issues.push(issue('ABC-97', 'Hidden one', 'Not assigned to me any more.'));
    fake.hidden.add('ABC-97');
    await list(true);
    const before = readsOf('ABC-97');
    await views('ABC-97', 6);
    await view('ABC-97');
    assert.equal(readsOf('ABC-97') - before, 1, 'one read for all of them');
    // a change in Jira is seen after the while (1.5 s here)
    fake.issues.find((i) => i.key === 'ABC-97')!.fields.summary = 'Hidden one, renamed';
    assert.equal(((await view('ABC-97')) as unknown as { issue: { summary: string } }).issue.summary, 'Hidden one');
    await new Promise((r) => setTimeout(r, 1700));
    assert.equal(((await view('ABC-97')) as unknown as { issue: { summary: string } }).issue.summary, 'Hidden one, renamed');
    assert.equal(readsOf('ABC-97') - before, 2);
    // Refresh: read again at once
    fake.issues.find((i) => i.key === 'ABC-97')!.fields.summary = 'Hidden one, renamed again';
    await list(true);
    assert.equal(((await view('ABC-97')) as unknown as { issue: { summary: string } }).issue.summary, 'Hidden one, renamed again');
    assert.equal(readsOf('ABC-97') - before, 3);
  });

  it('a read that failed is not kept: the next look asks again', async () => {
    const before = readsOf('ABC-98');
    await assert.rejects(view('ABC-98'));
    await assert.rejects(view('ABC-98'));
    assert.equal(readsOf('ABC-98') - before, 2);
    fake.issues.push(issue('ABC-98', 'Came later', 'Now it is there.'));
    assert.equal(((await view('ABC-98')) as unknown as { issue: { summary: string } }).issue.summary, 'Came later');
  });
});
