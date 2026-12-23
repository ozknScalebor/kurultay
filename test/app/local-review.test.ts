import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DesktopService } from '../../src/desktop/service.js';
import type { LocalReviewState } from '../../src/desktop/local-review.js';
import { startMockServer, type MockReply, type MockRequest, type MockServerHandle } from '../../src/mock/server.js';
import { reviewerTurn, TEST_AGENT } from '../desktop-agent.js';
import { tmpProject } from '../helpers.js';

/**
 * A local review, every path: a branch with no commit yet, a branch with no commit in common with its target, a
 * detached HEAD; the reviewer's comments that cannot stand (a file not in the change, a binary or deleted file, a line
 * not changed, the same comment twice) – each answered so it can put it right; a reviewer that stops with findings
 * (kept) and without; Apply of a finding with no fix; Discard while a session works; Fix with the agent of a finding
 * that is not there, and of one with a suggestion.
 */

const home = tmpProject({}, { prefix: 'k-app-local-home-' });
process.env.KURULTAY_HOME = home;
process.env.KURULTAY_TEST_AGENT = TEST_AGENT;
const g = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
async function until<T>(fn: () => T | Promise<T>, ms: number, what: string): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe('a local review, every path', () => {
  let mock: MockServerHandle;
  let script: (step: number, req: MockRequest) => MockReply | undefined = () => undefined;
  /** what the reviewer was told back after each of its comments */
  const answers: string[] = [];
  let held: Promise<void> | undefined;
  let svc: DesktopService;
  const call = (name: string, args: Record<string, unknown>): MockReply => ({ content: '', toolCall: { name, args } });
  const comment = (path: string, line: number, text: string, extra: Record<string, unknown> = {}) => call('review_comment', { path, line, severity: 'minor', comment: text, ...extra });
  const finish = (summary: string) => call('finish', { summary });
  const get = async (root: string) => ((await svc.call('local.get', { root })) as { review: LocalReviewState | null }).review;
  const ended = (root: string) => until(async () => {
    const r = await get(root);
    return r && r.status !== 'running' ? r : undefined;
  }, 120_000, 'the end of the review');
  const project = (files: Record<string, string>, branch = 'main') => {
    const p = tmpProject(files, { prefix: 'k-app-local-' });
    g(p, 'init', '-q', '-b', branch);
    return p;
  };

  before(async () => {
    mock = await startMockServer([{
      id: 'reviewer', quality: 'good', tools: true, ctx: 65_536,
      handler: (r) => {
        const last = [...r.messages].reverse().find((m) => m.role === 'tool');
        if (last && /You review a change in a project/.test(String(r.messages.find((m) => m.role === 'user')?.content ?? ''))) answers.push(String(last.content ?? ''));
        const review = reviewerTurn(r, /You review a change in a project/, script);
        if (review) return review;
        if (held && /You are working with the user in a conversation/.test(String(r.messages[0]?.content ?? ''))) return { content: 'working', after: held };
        return undefined;
      },
    }]);
    svc = new DesktopService({ heartbeatMs: 20, quietMs: 30 });
    await svc.call('settings.save', { access: { baseUrl: mock.url, apiKey: '', models: ['reviewer'], helper: { baseUrl: '', models: [] }, jira: { url: '', token: '', username: '', mention: '' }, gitlab: { url: '', token: '' } } });
  });
  after(async () => {
    await svc?.dispose();
    await mock?.close();
  });

  it('a branch to review against a target: with no commit yet, with no commit in common – each says why; a detached HEAD is reviewed as "(detached)"', async () => {
    // a fresh repository whose server has main (fetched), with no commit of its own yet
    const server = project({ 'a.txt': 'a\n' });
    g(server, 'add', '.');
    g(server, 'commit', '-qm', 'one');
    const fresh = project({ 'b.txt': 'b\n' });
    g(fresh, 'remote', 'add', 'origin', server);
    g(fresh, 'fetch', '-q', 'origin');
    svc.call('local.start', { root: fresh, scope: 'branch', target: 'origin/main' }).catch(() => undefined);
    let r = await ended(fresh);
    assert.deepEqual([r.status, r.error], ['failed', 'the branch has no commit yet – review what is not committed']);
    // two lines of history that never met
    const two = project({ 'a.txt': 'a\n' });
    g(two, 'add', '.');
    g(two, 'commit', '-qm', 'one');
    g(two, 'checkout', '-q', '--orphan', 'other');
    writeFileSync(join(two, 'a.txt'), 'b\n');
    g(two, 'add', '.');
    g(two, 'commit', '-qm', 'two');
    svc.call('local.start', { root: two, scope: 'branch', target: 'main' }).catch(() => undefined);
    r = await ended(two);
    assert.deepEqual([r.status, r.error], ['failed', 'other and main have no commit in common']);
    // detached: the branch is "(detached)" in what the reviewer is told
    const det = project({ 'a.txt': 'a\n' });
    g(det, 'add', '.');
    g(det, 'commit', '-qm', 'one');
    writeFileSync(join(det, 'a.txt'), 'a2\n');
    g(det, 'commit', '-qam', 'two');
    g(det, 'checkout', '-q', '--detach');
    // main a commit behind: the detached commit is the change
    g(det, 'branch', '-f', 'main', 'HEAD~1');
    let brief = '';
    script = (step, req) => {
      brief ||= req.messages.filter((m) => m.role === 'user').map((m) => String(m.content ?? '')).join('\n');
      return step === 0 ? finish('fine') : undefined;
    };
    svc.call('local.start', { root: det, scope: 'branch', target: 'main' }).catch(() => undefined);
    // the list of all work: it runs now, and is gone from there once it ended
    const now = async () => ((await svc.call('reviews.now')) as { local: Array<{ root: string; scope: unknown }> }).local;
    assert.deepEqual((await now()).map((l) => [l.root, l.scope]), [[det, { kind: 'branch', target: 'main' }]]);
    r = await ended(det);
    assert.deepEqual(await now(), []);
    assert.equal(r.status, 'done', r.error);
    assert.match(brief, /the branch \(detached\) against main/);
  });

  it('comments that cannot stand are answered so the reviewer can put them right: a file not in the change, a binary file, a deleted file, a line not changed, the same comment twice – only the good ones are findings', async () => {
    const lines = (b: number) => Array.from({ length: 20 }, (_, i) => `export const v${i + 1} = ${i === 1 ? b : i + 1};`).join('\n') + '\n';
    const p = project({ 'keep.js': lines(2), 'gone.js': 'x\n', 'img.bin': 'P' });
    g(p, 'add', '.');
    g(p, 'commit', '-qm', 'one');
    writeFileSync(join(p, 'keep.js'), lines(20));
    g(p, 'rm', '-q', 'gone.js');
    writeFileSync(join(p, 'img.bin'), Buffer.from([0, 1, 2, 0]));
    answers.length = 0;
    script = (step) => [
      comment('nope.js', 1, 'not here'),
      comment('img.bin', 1, 'binary'),
      comment('gone.js', 1, 'deleted'),
      comment('keep.js', 18, 'line 18 is far from the change'),
      comment('keep.js', 2, 'b is 20 now – was 2'),
      comment('keep.js', 2, 'b is 20   now – was 2'),
      finish('one finding'),
    ][step];
    svc.call('local.start', { root: p }).catch(() => undefined);
    const r = await ended(p);
    assert.equal(r.status, 'done', r.error);
    assert.deepEqual(r.findings.map((f) => [f.path, f.line, f.body]), [['keep.js', 2, 'b is 20 now – was 2']]);
    const said = answers.join('\n---\n');
    assert.match(said, /nope\.js is not a file of this change\. Its files: .*keep\.js/);
    assert.match(said, /img\.bin is a binary file: there is no line to comment on\. Say it in the summary\./);
    assert.match(said, /gone\.js is deleted by this change: there is no line to comment on/);
    assert.match(said, /Line 18 of keep\.js is not part of the change\. The lines of the change in this file: 1-5\./);
    assert.match(said, /You already gave this comment on this line\./);
    // Apply of a finding that has no fix: send it to the agent instead
    await assert.rejects(() => svc.call('local.apply', { root: p, finding: r.findings[0].id }), /^Error: this finding has no fix to apply – send it to the agent$/);
    await assert.rejects(() => svc.call('local.toAgent', { root: p, finding: 'f99' }), /^Error: no such finding$/);
  });

  it('a reviewer whose model stops answering: with findings, they are kept and it says the reviewer did not finish; with none, the review failed and says why', async () => {
    const p = project({ 'a.js': 'export const a = 1;\n' });
    g(p, 'add', '.');
    g(p, 'commit', '-qm', 'one');
    // a change of another size: one of the same size in the same moment as the commit can look unchanged to git (its
    // "racily clean" case) – the review then had nothing to look at
    writeFileSync(join(p, 'a.js'), 'export const a = 22;\n');
    script = (step) => (step === 0 ? comment('a.js', 1, 'a changed to 22') : { status: 400, error: 'the model does not take it' });
    svc.call('local.start', { root: p }).catch(() => undefined);
    let r = await ended(p);
    assert.equal(r.status, 'done');
    assert.equal(r.findings.length, 1, JSON.stringify({ ...r, answers }).slice(0, 3000));
    assert.match(r.error ?? '', /^the reviewer did not finish \(.+\) – the findings so far are kept$/);
    script = () => ({ status: 400, error: 'the model does not take it' });
    svc.call('local.start', { root: p }).catch(() => undefined);
    r = await ended(p);
    assert.equal(r.status, 'failed');
    assert.ok(r.error && !/findings so far/.test(r.error), r.error);
  });

  it('a fix applied, then Discard while a session works in the folder: refused – the fix stays; after the session: put back. Fix with the agent hands the reviewer\'s suggestion on', async () => {
    const p = project({ 'm.js': 'export const max = (a, b) => (a > b ? b : a);\n' });
    g(p, 'add', '.');
    g(p, 'commit', '-qm', 'one');
    writeFileSync(join(p, 'm.js'), 'export const max = (a, b) => (a > b ? b : a);\nexport const min = (a, b) => (a < b ? b : a);\n');
    script = (step) => [comment('m.js', 2, 'min returns the larger one', { suggestion: 'export const min = (a, b) => (a < b ? a : b);' }), finish('one fix')][step];
    await svc.call('projects.add', { path: p });
    svc.call('local.start', { root: p }).catch(() => undefined);
    const r = await ended(p);
    const f = r.findings[0];
    await svc.call('local.apply', { root: p, finding: f.id });
    assert.match(readFileSync(join(p, 'm.js'), 'utf8'), /a < b \? a : b/);
    // a session works in the folder now
    let release!: () => void;
    held = new Promise<void>((res) => (release = res));
    const { id } = (await svc.call('sessions.start', { project: p, text: 'look around', mode: 'question' })) as { id: string };
    await until(async () => ((await svc.call('sessions.get', { id })) as { running: boolean }).running || undefined, 30_000, 'the session works');
    await assert.rejects(() => svc.call('local.discard', { root: p }), /^Error: a session works in this folder now – discard when it is done$/);
    assert.match(readFileSync(join(p, 'm.js'), 'utf8'), /a < b \? a : b/, 'the fix stays');
    release();
    held = undefined;
    await until(async () => !((await svc.call('sessions.get', { id })) as { running: boolean }).running || undefined, 60_000, 'the session ends');
    await svc.call('local.discard', { root: p });
    assert.match(readFileSync(join(p, 'm.js'), 'utf8'), /a < b \? b : a/, 'put back');
    // Fix with the agent: the finding and the reviewer's suggestion go to a session of the project
    const sent = (await svc.call('local.toAgent', { root: p, finding: f.id })) as { session: string };
    const s = await until(async () => {
      const x = (await svc.call('sessions.get', { id: sent.session })) as { turns: Array<{ text: string }> };
      return x.turns.length ? x : undefined;
    }, 30_000, 'the message to the agent');
    assert.match(s.turns.at(-1)!.text, /min returns the larger one/);
    assert.match(s.turns.at(-1)!.text, /The reviewer suggested for that line:\n```\nexport const min = \(a, b\) => \(a < b \? a : b\);\n```/);
  });
});
